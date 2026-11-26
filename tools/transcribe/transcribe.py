#!/usr/bin/env python3
"""Turn a balafon recording into onset times and bar names.

The grid is the player's 14 bars (C D E G A across three octaves, stopping
at G2). Note length is ignored. tuning.json holds the equal-temperament
frequency of C0 and a cent offset for this instrument, starting a quarter
tone sharp. `tune` replaces that offset with the median error of onsets
already transcribed from the same balafon.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import librosa
import numpy as np

NOTES = [
    "C0",
    "D0",
    "E0",
    "G0",
    "A0",
    "C1",
    "D1",
    "E1",
    "G1",
    "A1",
    "C2",
    "D2",
    "E2",
    "G2",
]
DEGREE = {"C": 0, "D": 2, "E": 4, "G": 7, "A": 9}

SNAP_CENTS = 80
MERGE_SECONDS = 0.04
WINDOW_SECONDS = 0.15
# Long enough for a low bar to show. A 40 ms slice ranks the click above the fundamental.
ATTACK_SECONDS = 0.12
HOP_SECONDS = 0.01
SPECTRAL_TAU = 0.15
FFT_SIZE = 8192
HARMONIC_NUMBERS = (2, 3)
SECOND_NOTE_LEVEL = 0.3

SCRIPT_DIR = Path(__file__).resolve().parent
DEFAULT_TUNING = SCRIPT_DIR / "tuning.json"


def note_semitones(name: str) -> int:
    return int(name[1]) * 12 + DEGREE[name[0]]


def nominal_hz(name: str, root_hz: float) -> float:
    return root_hz * 2 ** (note_semitones(name) / 12)


def load_tuning(path: Path) -> dict:
    with path.open() as handle:
        tuning = json.load(handle)
    if "cents" not in tuning or "root_hz" not in tuning:
        raise SystemExit(f"{path} must contain cents and root_hz")
    return tuning


def save_tuning(path: Path, tuning: dict) -> None:
    path.write_text(json.dumps({"cents": tuning["cents"], "root_hz": tuning["root_hz"]}, indent=2) + "\n")


def pitch_table(root_hz: float, cents: float) -> list[tuple[str, float]]:
    shift = 2 ** (cents / 1200)
    return [(name, nominal_hz(name, root_hz) * shift) for name in NOTES]


def cents_between(hz: float, target: float) -> float:
    return abs(1200 * np.log2(hz / target))


def nearest_bar(hz: float, table: list[tuple[str, float]]) -> tuple[str, float] | None:
    if hz <= 0 or not np.isfinite(hz):
        return None
    name, target = min(table, key=lambda item: cents_between(hz, item[1]))
    if cents_between(hz, target) > SNAP_CENTS:
        return None
    return name, target


def is_harmonic(hz: float, fundamental: float) -> bool:
    if fundamental <= 0 or hz <= 0:
        return False
    ratio = hz / fundamental
    for number in HARMONIC_NUMBERS:
        if abs(ratio - number) / number < 0.03:
            return True
    return False


def peaks_from_spectrum(
    spectrum: np.ndarray, freqs: np.ndarray, fmin: float, fmax: float
) -> list[tuple[float, float]]:
    peaks = []
    for index in range(1, spectrum.size - 1):
        freq = freqs[index]
        if freq < fmin or freq > fmax:
            continue
        if spectrum[index] >= spectrum[index - 1] and spectrum[index] > spectrum[index + 1]:
            peaks.append((float(freq), float(spectrum[index])))
    peaks.sort(key=lambda item: item[1], reverse=True)
    return peaks


def spectral_track(y: np.ndarray, sr: int) -> tuple[list[float], list[np.ndarray], int]:
    """Leaky magnitude baseline. Each state uses only samples up to its end time."""
    frame = max(256, int(round(ATTACK_SECONDS * sr)))
    hop = max(1, int(round(HOP_SECONDS * sr)))
    window = np.hanning(frame)
    alpha = 1 - np.exp(-(hop / sr) / SPECTRAL_TAU)
    ends: list[float] = []
    baselines: list[np.ndarray] = []
    baseline = np.zeros(FFT_SIZE // 2 + 1, dtype=float)
    for start in range(0, y.size - frame + 1, hop):
        clip = y[start : start + frame] * window
        magnitude = np.abs(np.fft.rfft(clip, n=FFT_SIZE))
        baseline = baseline + alpha * (magnitude - baseline)
        ends.append((start + frame) / sr)
        baselines.append(baseline.copy())
    return ends, baselines, frame


def residual_peaks(
    y: np.ndarray,
    sr: int,
    onset: float,
    fmin: float,
    fmax: float,
    ends: list[float],
    baselines: list[np.ndarray],
    frame: int,
) -> list[tuple[float, float]]:
    index = int(np.searchsorted(ends, onset, side="right")) - 1
    baseline = baselines[index] if index >= 0 else None
    start = int(onset * sr)
    end = min(y.size, start + frame)
    if end - start < 256:
        return []
    clip = np.zeros(frame)
    clip[: end - start] = y[start:end]
    attack = np.abs(np.fft.rfft(clip * np.hanning(frame), n=FFT_SIZE))
    residual = attack if baseline is None else np.maximum(0, attack - baseline)
    freqs = np.fft.rfftfreq(FFT_SIZE, d=1 / sr)
    return peaks_from_spectrum(residual, freqs, fmin, fmax)


def fundamental_at(f0: np.ndarray, times: np.ndarray, start: float, end: float) -> float | None:
    mask = (times >= start) & (times < end) & np.isfinite(f0)
    if not np.any(mask):
        return None
    return float(np.median(f0[mask]))


def bars_from_peaks(
    peaks: list[tuple[float, float]], table: list[tuple[str, float]]
) -> list[tuple[str, float]]:
    chosen: list[tuple[str, float]] = []
    if not peaks:
        return chosen
    strongest = peaks[0][1]
    for freq, level in peaks:
        if chosen and level < SECOND_NOTE_LEVEL * strongest:
            break
        if any(is_harmonic(freq, kept) for _, kept in chosen):
            continue
        match = nearest_bar(freq, table)
        if match is None or any(match[0] == name for name, _ in chosen):
            continue
        chosen.append((match[0], freq))
        if len(chosen) == 2:
            break
    return chosen


def classify_onset(
    y: np.ndarray,
    sr: int,
    f0: np.ndarray,
    f0_times: np.ndarray,
    onset: float,
    table: list[tuple[str, float]],
    ends: list[float],
    baselines: list[np.ndarray],
    frame: int,
) -> dict:
    lowest = table[0][1]
    highest = table[-1][1]
    peaks = residual_peaks(
        y, sr, onset, lowest * 0.7, highest * 1.4, ends, baselines, frame
    )

    measured = fundamental_at(f0, f0_times, onset, onset + WINDOW_SECONDS)
    strongest = peaks[0][1] if peaks else 0.0

    def supports_fundamental(freq: float) -> bool:
        if measured is None or measured <= 0:
            return False
        return cents_between(freq, measured) < SNAP_CENTS or is_harmonic(freq, measured)

    related = max((level for freq, level in peaks if supports_fundamental(freq)), default=0.0)
    unrelated = max((level for freq, level in peaks if not supports_fundamental(freq)), default=0.0)
    pyin_agrees = (
        measured is not None
        and related >= SECOND_NOTE_LEVEL * strongest
        and related >= unrelated
    )
    if measured is not None and pyin_agrees and nearest_bar(measured, table) is not None:
        notes = [nearest_bar(measured, table)[0]]
        hz = [measured]
        for freq, _level in peaks:
            if len(notes) >= 2:
                break
            if is_harmonic(freq, measured):
                continue
            match = nearest_bar(freq, table)
            if match is None or match[0] in notes:
                continue
            if _level < SECOND_NOTE_LEVEL * max(level for _freq, level in peaks):
                continue
            notes.append(match[0])
            hz.append(freq)
    else:
        chosen = bars_from_peaks(peaks, table)
        notes = [name for name, _freq in chosen]
        hz = [freq for _name, freq in chosen]
        if not notes and measured is not None and pyin_agrees:
            hz = [measured]

    return {
        "time": round(float(onset), 3),
        "notes": notes,
        "hz": [round(value, 1) for value in hz],
    }


def merge_onsets(onsets: list[dict]) -> list[dict]:
    if not onsets:
        return []
    ordered = sorted(onsets, key=lambda item: item["time"])
    merged = [ordered[0]]
    for onset in ordered[1:]:
        previous = merged[-1]
        if onset["time"] - previous["time"] >= MERGE_SECONDS:
            merged.append(onset)
            continue
        for note, value in zip(onset["notes"], onset["hz"]):
            if note not in previous["notes"] and len(previous["notes"]) < 2:
                previous["notes"].append(note)
                previous["hz"].append(value)
        if not previous["notes"] and onset["notes"]:
            previous["notes"] = list(onset["notes"][:2])
            previous["hz"] = list(onset["hz"][:2])
        elif not previous["hz"] and onset["hz"]:
            previous["hz"] = list(onset["hz"][:1])
    return merged


def rms_envelope(y: np.ndarray, sr: int, seconds: float = 0.008) -> np.ndarray:
    win = max(1, int(round(seconds * sr)))
    kernel = np.ones(win) / win
    return np.sqrt(np.convolve(np.square(y), kernel, mode="same"))


def attack_time(power: np.ndarray, sr: int, guess: float, lo: float, hi: float) -> float:
    """Where the strike's level begins, after the silence and before the loud peak."""
    a = max(0, int(lo * sr))
    b = min(power.size - 1, int(round(hi * sr)))
    if b <= a + 8:
        return float(guess)
    segment = power[a:b]
    peak_at = int(np.argmax(segment))
    peak = float(segment[peak_at])
    trough_at = int(np.argmin(segment[: peak_at + 1]))
    trough = float(segment[trough_at])
    if peak < max(trough * 1.8, trough + 0.03):
        return float(guess)
    level = trough + 0.12 * (peak - trough)
    hint = min(power.size - 1, max(0, int(round(guess * sr))))
    hint_power = float(power[hint])
    above = np.where(segment[trough_at:] >= level)[0]
    if above.size == 0:
        return float(guess)
    start = (a + trough_at + int(above[0])) / sr
    # A hint still before the quiet dip is in the previous sound, or in silence.
    if hint <= a + trough_at:
        return float(start)
    if level * 0.85 <= hint_power <= level * 1.4:
        return float(guess)
    return float(start)


def place_attacks(y: np.ndarray, sr: int, times) -> list[float]:
    """Move each hint to the start of its own rise. Hits stay in order."""
    power = rms_envelope(np.asarray(y, dtype=np.float64), sr)
    length = float(power.size / sr) if sr else 0.0
    hints = [float(time) for time in times]
    placed: list[float] = []
    for index, guess in enumerate(hints):
        previous = placed[-1] if placed else 0.0
        following = hints[index + 1] if index + 1 < len(hints) else length
        lo = max(previous + 0.012, guess - 0.03)
        hi = min(following - 0.012, guess + 0.11, length)
        if hi <= lo + 0.008:
            placed.append(round(guess, 3))
            continue
        placed.append(round(attack_time(power, sr, guess, lo, hi), 3))
    for index in range(1, len(placed)):
        if placed[index] <= placed[index - 1]:
            placed[index] = round(placed[index - 1] + 0.001, 3)
    return placed


def transcribe_file(audio_path: Path, tuning: dict) -> dict:
    y, sr = librosa.load(audio_path, sr=None, mono=True)
    if y.size == 0:
        raise SystemExit(f"{audio_path} is empty")

    table = pitch_table(tuning["root_hz"], tuning["cents"])
    fmin = max(50.0, table[0][1] * 0.8)
    fmax = min(sr / 2 - 1, table[-1][1] * 1.5)
    f0, _, _ = librosa.pyin(y, fmin=fmin, fmax=fmax, sr=sr)
    f0_times = librosa.times_like(f0, sr=sr)

    detected = librosa.onset.onset_detect(y=y, sr=sr, units="time", backtrack=False)
    onset_times = place_attacks(y, sr, detected)
    ends, baselines, frame = spectral_track(y, sr)
    onsets = [
        classify_onset(y, sr, f0, f0_times, float(time), table, ends, baselines, frame)
        for time in onset_times
    ]
    return {"source": str(audio_path), "onsets": merge_onsets(onsets)}


def write_json(payload: dict, destination: Path) -> None:
    destination.write_text(json.dumps(payload, indent=2) + "\n")


def collect_errors(paths: list[Path], root_hz: float) -> list[float]:
    errors = []
    for path in paths:
        with path.open() as handle:
            payload = json.load(handle)
        for onset in payload.get("onsets", []):
            for name, hz in zip(onset.get("notes", []), onset.get("hz", [])):
                if name not in NOTES or hz <= 0:
                    continue
                errors.append(1200 * np.log2(hz / nominal_hz(name, root_hz)))
    return errors


def tune_files(paths: list[Path], tuning_path: Path) -> None:
    tuning = load_tuning(tuning_path)
    errors = collect_errors(paths, tuning["root_hz"])
    if not errors:
        raise SystemExit("No matched onsets to measure. Leave the tuning unchanged.")
    tuning["cents"] = round(float(np.median(errors)), 1)
    save_tuning(tuning_path, tuning)
    print(f"{tuning_path}: cents set to {tuning['cents']} from {len(errors)} hits")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Detect balafon note onsets. Pass an audio file, or 'tune' and onset JSON files."
    )
    parser.add_argument("path", nargs="+", help="audio file, or 'tune' followed by JSON files")
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        help="onset JSON path (default: the audio file's base name with .json)",
    )
    parser.add_argument("--tuning", type=Path, default=DEFAULT_TUNING, help="tuning.json to read and update")
    parser.add_argument("--root-hz", type=float, help="equal-temperament Hz of C0 for this run")
    parser.add_argument("--cents", type=float, help="cent offset for this run, without saving it")
    return parser


def main(argv: list[str] | None = None) -> None:
    args = build_parser().parse_args(argv)
    if args.path[0] == "tune":
        json_paths = [Path(path) for path in args.path[1:]]
        if not json_paths:
            raise SystemExit("Name the onset JSON files to measure.")
        tune_files(json_paths, args.tuning)
        return

    audio_path = Path(args.path[0])
    if not audio_path.is_file():
        raise SystemExit(f"No such audio file: {audio_path}")
    tuning = load_tuning(args.tuning)
    if args.root_hz is not None:
        tuning["root_hz"] = args.root_hz
    if args.cents is not None:
        tuning["cents"] = args.cents

    payload = transcribe_file(audio_path, tuning)
    destination = args.output or Path(audio_path.stem + ".json")
    write_json(payload, destination)
    unmatched = sum(1 for onset in payload["onsets"] if not onset["notes"])
    print(
        f"{destination}: {len(payload['onsets'])} onsets, {unmatched} unmatched",
        file=sys.stderr,
    )


if __name__ == "__main__":
    main()
