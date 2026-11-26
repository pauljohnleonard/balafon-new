#!/usr/bin/env python3
"""Tidy an onset JSON against its recording, then hand the file to the balafon app.

    .venv/bin/python tools/onset-edit/edit.py Sisaala_tune.json

Opens a local page. Play the selected hits, change their bar names, and save
the same JSON the importer already reads.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import shutil
import sys
import threading
import webbrowser
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np
import soundfile as sf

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
NOTE_ORDER = {name: index for index, name in enumerate(NOTES)}
PAGE = Path(__file__).with_name("edit.html")
SAMPLES = Path(__file__).resolve().parents[2] / "src" / "assets" / "balafon"
TRANSCRIBE = Path(__file__).resolve().parents[1] / "transcribe" / "transcribe.py"
ANALYSE = threading.Lock()


def resolve_audio(json_path: Path, payload: dict, explicit: str | None) -> Path:
    candidates: list[Path] = []
    if explicit:
        candidates.append(Path(explicit))
    source = payload.get("source")
    if isinstance(source, str) and source:
        candidates.append(Path(source))
        candidates.append(json_path.parent / source)
    candidates.append(json_path.with_suffix(".wav"))
    candidates.append(Path("WAV") / f"{json_path.stem}.wav")
    candidates.append(json_path.parent / "WAV" / f"{json_path.stem}.wav")
    for candidate in candidates:
        if candidate.is_file():
            return candidate.resolve()
    raise SystemExit(
        "Could not find the recording. Pass the wav path after the JSON file."
    )


def clean_onsets(raw) -> list[dict]:
    if not isinstance(raw, list):
        raise ValueError("onsets must be a list")
    cleaned = []
    for item in raw:
        if not isinstance(item, dict):
            raise ValueError("each onset must be an object")
        time = round(float(item["time"]), 3)
        if time < 0:
            raise ValueError("onset time must be zero or later")
        notes_in = item.get("notes") or []
        if not isinstance(notes_in, list):
            raise ValueError("notes must be a list")
        notes = []
        for note in notes_in:
            if note not in NOTE_ORDER:
                raise ValueError(f"unknown bar name: {note}")
            if note not in notes:
                notes.append(note)
        onset = {"time": time, "notes": notes}
        hz = item.get("hz")
        if (
            isinstance(hz, list)
            and len(hz) == len(notes_in)
            and len(notes) == len(notes_in)
            and all(isinstance(value, (int, float)) for value in hz)
        ):
            onset["hz"] = [round(float(value), 1) for value in hz]
        cleaned.append(onset)
    cleaned.sort(key=lambda onset: onset["time"])
    return cleaned


def clean_grid(raw):
    if not isinstance(raw, dict):
        return None

    def numbers(values, limit):
        if not isinstance(values, list):
            return []
        cleaned = []
        for value in values:
            try:
                number = round(float(value), 3)
            except (TypeError, ValueError):
                continue
            if number < -1 or number > 100000:
                continue
            cleaned.append(number)
            if len(cleaned) >= limit:
                break
        return cleaned

    cells = numbers(raw.get("cells"), 4000)
    if not cells:
        return None
    try:
        subdivisions = int(raw.get("subdivisions") or 16)
    except (TypeError, ValueError):
        subdivisions = 16
    return {
        "subdivisions": min(32, max(2, subdivisions)),
        "downbeats": numbers(raw.get("downbeats"), 500),
        "cells": cells,
        "coarsened": bool(raw.get("coarsened")),
    }


def backup_path(json_path: Path) -> Path:
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    candidate = json_path.with_name(f"{json_path.stem}.{stamp}.json")
    count = 2
    while candidate.exists():
        candidate = json_path.with_name(f"{json_path.stem}.{stamp}-{count}.json")
        count += 1
    return candidate


def transcribe_module():
    """Load the transcriber from disk, so an edit to it is used on the next click."""
    spec = importlib.util.spec_from_file_location("balafon_transcribe", TRANSCRIBE)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Could not load {TRANSCRIBE}")
    module = importlib.util.module_from_spec(spec)
    sys.modules["balafon_transcribe"] = module
    spec.loader.exec_module(module)
    return module


def make_handler(json_path: Path, audio_path: Path):
    audio_cache = {"value": None}

    def recording():
        if audio_cache["value"] is None:
            data, rate = sf.read(audio_path, always_2d=False)
            if getattr(data, "ndim", 1) > 1:
                data = data.mean(axis=1)
            audio_cache["value"] = (np.asarray(data, dtype=np.float64), int(rate))
        return audio_cache["value"]

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            path = self.path.split("?", 1)[0]
            if path == "/":
                self._send_bytes(PAGE.read_bytes(), "text/html; charset=utf-8")
            elif path == "/onsets":
                self._send_bytes(json_path.read_bytes(), "application/json")
            elif path == "/audio":
                self._send_audio()
            elif path.startswith("/samples/"):
                self._send_sample(path.removeprefix("/samples/"))
            else:
                self.send_error(404)

        def do_POST(self):
            path = self.path.split("?", 1)[0]
            if path == "/attack":
                self._place_attacks()
                return
            if path == "/analyse":
                self._analyse()
                return
            if path != "/onsets":
                self.send_error(404)
                return
            length = int(self.headers.get("Content-Length", "0"))
            try:
                payload = json.loads(self.rfile.read(length) or b"{}")
                payload["onsets"] = clean_onsets(payload.get("onsets"))
                grid = clean_grid(payload.get("grid"))
                if grid:
                    payload["grid"] = grid
                else:
                    payload.pop("grid", None)
                if "source" not in payload:
                    payload["source"] = str(audio_path)
            except (ValueError, KeyError, TypeError, json.JSONDecodeError) as exc:
                body = str(exc).encode()
                self.send_response(400)
                self.send_header("Content-Type", "text/plain; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            text = json.dumps(payload, indent=2) + "\n"
            if json_path.is_file():
                backup = backup_path(json_path)
                shutil.copy2(json_path, backup)
                print(f"backup {backup}", file=sys.stderr)
            temporary = json_path.with_suffix(".json.tmp")
            temporary.write_text(text)
            temporary.replace(json_path)
            message = f"Saved {json_path.name}".encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(message)))
            self.end_headers()
            self.wfile.write(message)
            print(f"saved {json_path}", file=sys.stderr)

        def _read_json(self):
            length = int(self.headers.get("Content-Length", "0"))
            return json.loads(self.rfile.read(length) or b"{}")

        def _fail(self, status, message):
            body = str(message).encode()
            self.send_response(status)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _place_attacks(self):
            try:
                payload = self._read_json()
                onsets = payload.get("onsets")
                if not isinstance(onsets, list):
                    raise ValueError("onsets must be a list")
                times = [float(item["time"]) for item in onsets]
                with ANALYSE:
                    module = transcribe_module()
                    y, sr = recording()
                    placed = module.place_attacks(y, sr, times)
                for item, time in zip(onsets, placed):
                    item["time"] = time
            except (Exception, SystemExit) as exc:
                self._fail(400, exc)
                return
            self._send_bytes(json.dumps({"onsets": onsets}).encode(), "application/json")

        def _analyse(self):
            try:
                with ANALYSE:
                    module = transcribe_module()
                    tuning = module.load_tuning(module.DEFAULT_TUNING)
                    result = module.transcribe_file(audio_path, tuning)
                stored = json.loads(json_path.read_text())
                if isinstance(stored.get("source"), str):
                    result["source"] = stored["source"]
            except (Exception, SystemExit) as exc:
                self._fail(500, exc)
                return
            self._send_bytes(json.dumps(result).encode(), "application/json")
            print(f"analysed {audio_path.name}", file=sys.stderr)

        def _send_bytes(self, body: bytes, content_type: str):
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _send_sample(self, name: str):
            sample = (SAMPLES / name).resolve()
            if sample.parent != SAMPLES.resolve() or sample.suffix != ".mp3" or not sample.is_file():
                self.send_error(404)
                return
            self._send_bytes(sample.read_bytes(), "audio/mpeg")

        def _send_audio(self):
            size = audio_path.stat().st_size
            start, end = 0, size - 1
            status = 200
            range_header = self.headers.get("Range")
            if range_header and range_header.startswith("bytes="):
                spec = range_header[6:]
                left, _, right = spec.partition("-")
                if left == "":
                    start = max(0, size - int(right or "0"))
                else:
                    start = int(left)
                    end = int(right) if right else size - 1
                end = min(end, size - 1)
                if start > end or start < 0:
                    self.send_error(416)
                    return
                status = 206
            length = end - start + 1
            self.send_response(status)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(length))
            if status == 206:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.end_headers()
            with audio_path.open("rb") as handle:
                handle.seek(start)
                remaining = length
                while remaining:
                    chunk = handle.read(min(65536, remaining))
                    if not chunk:
                        break
                    try:
                        self.wfile.write(chunk)
                    except BrokenPipeError:
                        return
                    remaining -= len(chunk)

        def log_message(self, fmt, *args):
            if args and str(args[1]).startswith("2"):
                return
            super().log_message(fmt, *args)

    return Handler


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Edit onset JSON against its recording.")
    parser.add_argument("json_path", type=Path, help="onset JSON to edit")
    parser.add_argument("wav", nargs="?", help="recording, if it is not the JSON source")
    parser.add_argument("--no-browser", action="store_true", help="do not open a browser window")
    args = parser.parse_args(argv)

    json_path = args.json_path.resolve()
    if not json_path.is_file():
        raise SystemExit(f"No such onset file: {json_path}")
    payload = json.loads(json_path.read_text())
    audio_path = resolve_audio(json_path, payload, args.wav)

    server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(json_path, audio_path))
    url = f"http://127.0.0.1:{server.server_address[1]}/"
    print(f"{json_path.name}  {audio_path}", flush=True)
    print(url, flush=True)
    if not args.no_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped", file=sys.stderr)


if __name__ == "__main__":
    main()
