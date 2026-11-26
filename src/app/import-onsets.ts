import { Ensemble, MatrixType, OnsetHit, Pattern } from './model/model';
import { balafon_notes } from './notes';

const STEP_SIXTEENTHS = [1, 2, 3, 4, 5, 6, 7, 8, 12, 16];
const SEED_SIXTEENTHS = [1, 2, 3, 4];
const TEMPO_BLEND = 0.03;

type OnsetFile = {
  source?: string;
  onsets?: Array<{ time?: number; notes?: string[] }>;
  grid?: {
    subdivisions?: number;
    downbeats?: number[];
    cells?: number[];
  };
};

type Hit = OnsetHit;

export function ensembleFromOnsets(payload: OnsetFile, fileName: string): Ensemble {
  const ensemble = Ensemble.create();
  ensemble.title = titleFrom(payload, fileName);
  ensemble.owner = undefined;
  ensemble.dirty = true;

  const pattern = Pattern.create();
  pattern.title = ensemble.title;
  pattern.matrix = {};

  const hits = hitsFrom(payload);
  const fromGrid = snapToGrid(payload.grid, hits);
  if (fromGrid) {
    ensemble.bpm = fromGrid.bpm;
    pattern.cellSeconds = fromGrid.cellSeconds;
    pattern.ticksPerBar = fromGrid.ticksPerBar;
    pattern.onsets = fromGrid.hits;
    applySnap(
      pattern,
      fromGrid.hits,
      fromGrid.hits.map((hit) => hit.tick || 0),
      balafon_notes
    );
  } else {
    const snapped = quantizeHits(hits.map((hit) => hit.time));
    ensemble.bpm = snapped.bpm;
    pattern.cellSeconds = snapped.cellSeconds;
    pattern.onsets = hits;
    applySnap(pattern, hits, snapped.ticks, balafon_notes);
  }
  ensemble.patterns = [pattern];
  return ensemble;
}

export function snapOnsets(
  onsets: OnsetHit[],
  cellSeconds: number,
  ticksPerBar: number,
  noteNames: string[]
): { matrix: MatrixType; nBars: number } {
  const snapped = quantizeHits(
    onsets.map((hit) => hit.time),
    cellSeconds
  );
  const matrix: MatrixType = {};
  let lastTick = 0;
  onsets.forEach((hit, index) => {
    const tick = snapped.ticks[index];
    hit.tick = tick;
    lastTick = Math.max(lastTick, tick);
    for (const name of hit.notes) {
      const col = noteNames.indexOf(name);
      if (col < 0) {
        continue;
      }
      matrix[tick] = matrix[tick] || {};
      matrix[tick][col] = 1;
    }
  });
  return {
    matrix,
    nBars: Math.max(1, Math.ceil((lastTick + 1) / ticksPerBar)),
  };
}

function applySnap(pattern: Pattern, hits: Hit[], ticks: number[], noteNames: string[]) {
  let lastTick = 0;
  hits.forEach((hit, index) => {
    const tick = ticks[index];
    hit.tick = tick;
    lastTick = Math.max(lastTick, tick);
    for (const name of hit.notes) {
      const col = noteNames.indexOf(name);
      if (col < 0) {
        continue;
      }
      pattern.matrix[tick] = pattern.matrix[tick] || {};
      pattern.matrix[tick][col] = 1;
    }
  });
  pattern.nBars = Math.max(1, Math.ceil((lastTick + 1) / pattern.ticksPerBar));
}

function snapToGrid(
  grid: OnsetFile['grid'],
  hits: Hit[]
): { hits: Hit[]; bpm: number; cellSeconds: number; ticksPerBar: number } | null {
  if (!grid || !Array.isArray(grid.cells) || grid.cells.length < 2) {
    return null;
  }
  const cells = grid.cells
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);
  if (cells.length < 2) {
    return null;
  }
  let subdivisions = Math.round(Number(grid.subdivisions) || 16);
  if (!Number.isFinite(subdivisions)) {
    subdivisions = 16;
  }
  subdivisions = Math.min(32, Math.max(2, subdivisions));

  const downbeats = Array.isArray(grid.downbeats)
    ? grid.downbeats
        .map((value) => Number(value))
        .filter((value) => Number.isFinite(value))
        .sort((a, b) => a - b)
    : [];
  const origin = downbeats.length ? nearestCell(cells, downbeats[0]) : 0;
  const placed = hits.map((hit) => ({
    time: hit.time,
    notes: hit.notes.slice(),
    cell: nearestCell(cells, hit.time),
  }));
  let earliest = 0;
  for (const hit of placed) {
    earliest = Math.min(earliest, hit.cell - origin);
  }
  const pad = earliest < 0 ? Math.ceil(-earliest / subdivisions) * subdivisions : 0;
  const byTick = new Map<number, Hit>();
  for (const hit of placed) {
    const tick = hit.cell - origin + pad;
    const existing = byTick.get(tick);
    if (!existing) {
      byTick.set(tick, { time: hit.time, notes: hit.notes.slice(), tick });
      continue;
    }
    for (const note of hit.notes) {
      if (existing.notes.indexOf(note) < 0) {
        existing.notes.push(note);
      }
    }
    if (hit.time < existing.time) {
      existing.time = hit.time;
    }
  }
  const merged = Array.from(byTick.values()).sort((a, b) => (a.tick || 0) - (b.tick || 0));
  if (merged.length) {
    const skip = Math.floor((merged[0].tick || 0) / subdivisions) * subdivisions;
    if (skip > 0) {
      for (const hit of merged) {
        hit.tick = (hit.tick || 0) - skip;
      }
    }
  }
  const widths: number[] = [];
  for (let index = 1; index < cells.length; index++) {
    const width = cells[index] - cells[index - 1];
    if (width > 0.02) {
      widths.push(width);
    }
  }
  widths.sort((a, b) => a - b);
  const cellSeconds = widths.length ? widths[Math.floor((widths.length - 1) / 2)] : 0.12;
  return {
    hits: merged,
    bpm: Math.max(1, Math.round(60 / (cellSeconds * 4))),
    cellSeconds,
    ticksPerBar: subdivisions,
  };
}

function nearestCell(cells: number[], time: number): number {
  let best = 0;
  let bestDist = Infinity;
  cells.forEach((cell, index) => {
    const distance = Math.abs(cell - time);
    if (distance < bestDist) {
      bestDist = distance;
      best = index;
    }
  });
  return best;
}

function hitsFrom(payload: OnsetFile): Hit[] {
  const hits: Hit[] = [];
  for (const onset of payload.onsets || []) {
    const time = Number(onset.time);
    if (!Number.isFinite(time)) {
      continue;
    }
    hits.push({ time, notes: (onset.notes || []).slice() });
  }
  hits.sort((a, b) => a.time - b.time);
  return hits;
}

function quantizeHits(
  times: number[],
  cellSeconds?: number
): { ticks: number[]; bpm: number; cellSeconds: number } {
  if (times.length === 0) {
    return { ticks: [], bpm: 120, cellSeconds: cellSeconds || 0.12 };
  }
  const gaps: number[] = [];
  for (let i = 1; i < times.length; i++) {
    gaps.push(times[i] - times[i - 1]);
  }
  const opening = cellSeconds || seedSixteenth(gaps);
  let sixteenth = opening;
  const quarters = [4 * sixteenth];
  const ticks = [Math.max(0, Math.round(times[0] / sixteenth))];

  gaps.forEach((gap) => {
    let step = 0;
    if (gap >= sixteenth * 0.5) {
      let bestCost = Infinity;
      step = STEP_SIXTEENTHS[0];
      for (const candidate of STEP_SIXTEENTHS) {
        const cost = Math.abs(gap / candidate - sixteenth) / sixteenth;
        if (cost < bestCost) {
          bestCost = cost;
          step = candidate;
        }
      }
      const implied = gap / step;
      if (Math.abs(implied - sixteenth) / sixteenth < 0.2) {
        sixteenth = sixteenth * (1 - TEMPO_BLEND) + implied * TEMPO_BLEND;
      }
    }
    ticks.push(ticks[ticks.length - 1] + step);
    quarters.push(4 * sixteenth);
  });

  return { ticks, bpm: bpmFromQuarters(quarters), cellSeconds: opening };
}

function seedSixteenth(gaps: number[]): number {
  let best = 0.12;
  let bestScore = Infinity;
  for (let milli = 80; milli <= 200; milli++) {
    const s = milli / 1000;
    let err = 0;
    let used = 0;
    for (const gap of gaps) {
      if (gap < 0.05 || gap > 1.2) {
        continue;
      }
      used++;
      let fit = Infinity;
      for (const k of SEED_SIXTEENTHS) {
        fit = Math.min(fit, Math.abs(gap - k * s) / (k * s));
      }
      err += fit;
    }
    if (used > 0 && err / used < bestScore) {
      bestScore = err / used;
      best = s;
    }
  }
  return best;
}

function bpmFromQuarters(quarters: number[]): number {
  const sorted = quarters.slice().sort((a, b) => a - b);
  const mid = sorted.length % 2 === 1
    ? sorted[(sorted.length - 1) / 2]
    : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  return Math.max(1, Math.round(60 / mid));
}

function titleFrom(payload: OnsetFile, fileName: string): string {
  const source = payload.source || fileName;
  const base = source.split(/[/\\]/).pop() || 'Imported';
  return base.replace(/\.(json|wav|mp3|mp4)$/i, '') || 'Imported';
}
