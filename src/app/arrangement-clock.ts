import { Pattern } from './model/model';
import { passTicks } from './render-wav';

export function restSpan(bars: number, ticksPerBar: number): number {
  const count = Math.max(1, Math.floor(Number(bars)) || 1);
  const ticks = Math.max(1, Math.floor(Number(ticksPerBar)) || 16);
  return count * ticks;
}

export function clipSpan(pattern: Pattern | null, loops: number): number {
  const times = Math.max(1, Math.floor(Number(loops)) || 1);
  if (!pattern) {
    return 16 * times;
  }
  return passTicks(pattern) * times;
}

export function clipAt(
  spans: number[],
  count: number
): { index: number; local: number } | null {
  let start = 0;
  for (let index = 0; index < spans.length; index++) {
    const end = start + spans[index];
    if (count >= start && count < end) {
      return { index, local: count - start };
    }
    start = end;
  }
  return null;
}

export function laneLength(spans: number[]): number {
  return spans.reduce((sum, span) => sum + span, 0);
}
