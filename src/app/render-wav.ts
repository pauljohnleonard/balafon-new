import { MatrixType, Pattern } from './model/model';

export type RenderPart = {
  pattern: Pattern;
  matrix: MatrixType;
  muted: boolean;
  buffers: AudioBuffer[];
};

export function passTicks(pattern: Pattern): number {
  const ticksPerBar = pattern.ticksPerBar || 16;
  if (pattern.metaPattern && pattern.metaPattern.length > 0) {
    return pattern.metaPattern.length * ticksPerBar;
  }
  return Math.max(1, (pattern.nBars || 1) * ticksPerBar);
}

export function gridRow(pattern: Pattern, count: number): number {
  const ticksPerBar = pattern.ticksPerBar || 16;
  if (pattern.metaPattern && pattern.metaPattern.length > 0) {
    const metaCount = Math.floor(count / ticksPerBar) % pattern.metaPattern.length;
    const bar = +pattern.metaPattern.charAt(metaCount) - 1;
    return bar * ticksPerBar + (count % ticksPerBar);
  }
  const cycle = Math.max(1, (pattern.nBars || 1) * ticksPerBar);
  return count % cycle;
}

export async function renderParts(
  parts: RenderPart[],
  bpm: number,
  ticksPerBeat: number,
  sampleRate: number
): Promise<AudioBuffer> {
  const tickSeconds = 60 / bpm / ticksPerBeat;
  let maxTicks = 1;
  let tail = 0.5;
  for (const part of parts) {
    if (part.muted) {
      continue;
    }
    maxTicks = Math.max(maxTicks, passTicks(part.pattern));
    for (const buffer of part.buffers || []) {
      if (buffer) {
        tail = Math.max(tail, buffer.duration);
      }
    }
  }

  const length = Math.ceil((maxTicks * tickSeconds + tail) * sampleRate);
  const context = new OfflineAudioContext(2, Math.max(1, length), sampleRate);

  for (const part of parts) {
    if (part.muted) {
      continue;
    }
    const gain = context.createGain();
    gain.gain.value = part.pattern.volume == null ? 0.8 : part.pattern.volume;
    const panner = context.createStereoPanner();
    panner.pan.value = part.pattern.pan || 0;
    gain.connect(panner);
    panner.connect(context.destination);

    const copies = (part.buffers || []).map((buffer) =>
      buffer ? copyBuffer(context, buffer) : null
    );
    const ticks = passTicks(part.pattern);
    const startAt = part.pattern.startAt || 0;
    for (let count = 0; count < ticks; count++) {
      if (count < startAt) {
        continue;
      }
      const row = part.matrix[gridRow(part.pattern, count)];
      if (!row) {
        continue;
      }
      const when = count * tickSeconds;
      for (const col of Object.keys(row)) {
        const buffer = copies[+col];
        if (!buffer) {
          continue;
        }
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(gain);
        source.start(when);
      }
    }
  }

  return context.startRendering();
}

export function encodeWav(buffer: AudioBuffer): Blob {
  const channels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const frames = buffer.length;
  const blockAlign = channels * 2;
  const dataSize = frames * blockAlign;
  const bytes = new ArrayBuffer(44 + dataSize);
  const view = new DataView(bytes);
  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  const data = [];
  for (let channel = 0; channel < channels; channel++) {
    data.push(buffer.getChannelData(channel));
  }
  let offset = 44;
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channels; channel++) {
      const sample = Math.max(-1, Math.min(1, data[channel][frame]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([bytes], { type: 'audio/wav' });
}

export function wavFileName(title: string): string {
  const base = (title || 'song').split('/').pop() || 'song';
  const safe = base.replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'song';
  return safe.toLowerCase().endsWith('.wav') ? safe : safe + '.wav';
}

export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function copyBuffer(context: BaseAudioContext, buffer: AudioBuffer): AudioBuffer {
  const copy = context.createBuffer(
    buffer.numberOfChannels,
    buffer.length,
    buffer.sampleRate
  );
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    copy.copyToChannel(buffer.getChannelData(channel), channel);
  }
  return copy;
}

function writeString(view: DataView, offset: number, text: string) {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}
