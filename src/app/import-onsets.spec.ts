import { ensembleFromOnsets } from './import-onsets';

describe('ensembleFromOnsets', () => {
  it('keeps the saved grid, subdivision count, and downbeat', () => {
    const cells = [];
    for (let index = 0; index < 24; index += 1) {
      cells.push(index * 0.12);
    }
    const ensemble = ensembleFromOnsets(
      {
        source: 'tune.wav',
        onsets: [
          { time: 0.01, notes: ['E0'] },
          { time: 0.25, notes: ['C1'] },
          { time: 0.26, notes: ['G0'] },
          { time: 1.44, notes: ['D1'] },
        ],
        grid: { subdivisions: 12, downbeats: [0, 1.44], cells },
      },
      'tune.json'
    );
    const pattern = ensemble.patterns[0];
    expect(pattern.ticksPerBar).toBe(12);
    expect(pattern.cellSeconds).toBeCloseTo(0.12, 5);
    expect(ensemble.bpm).toBe(125);
    expect(pattern.onsets.map((hit) => hit.tick)).toEqual([0, 2, 12]);
    expect(pattern.onsets[1].notes).toEqual(['C1', 'G0']);
    expect(pattern.matrix[0][2]).toBe(1);
    expect(pattern.nBars).toBe(2);
  });

  it('starts the part on the bar that holds the first note', () => {
    const cells = [];
    for (let index = 0; index < 24; index += 1) {
      cells.push(index * 0.12);
    }
    const ensemble = ensembleFromOnsets(
      {
        onsets: [
          { time: 1.44, notes: ['E0'] },
          { time: 1.56, notes: ['C1'] },
        ],
        grid: { subdivisions: 12, downbeats: [0, 1.44], cells },
      },
      'late.json'
    );
    const pattern = ensemble.patterns[0];
    expect(pattern.onsets.map((hit) => hit.tick)).toEqual([0, 1]);
    expect(pattern.nBars).toBe(1);
  });

  it('lines a pickup up so the downbeat stays on a bar line', () => {
    const cells = [0, 0.1, 0.2, 0.3, 0.4];
    const ensemble = ensembleFromOnsets(
      {
        onsets: [
          { time: 0, notes: ['E0'] },
          { time: 0.2, notes: ['C1'] },
        ],
        grid: { subdivisions: 4, downbeats: [0.2], cells },
      },
      'pickup.json'
    );
    const pattern = ensemble.patterns[0];
    expect(pattern.onsets.map((hit) => hit.tick)).toEqual([2, 4]);
    expect(pattern.ticksPerBar).toBe(4);
    expect((pattern.onsets[1].tick || 0) % pattern.ticksPerBar).toBe(0);
  });

  it('builds a grid from the note times when none was saved', () => {
    const ensemble = ensembleFromOnsets(
      {
        onsets: [
          { time: 0, notes: ['E0'] },
          { time: 0.24, notes: ['C1'] },
        ],
      },
      'plain.json'
    );
    expect(ensemble.patterns[0].ticksPerBar).toBe(16);
    expect(ensemble.patterns[0].onsets[0].tick).toBe(0);
    expect(ensemble.patterns[0].onsets[1].tick).toBeGreaterThan(0);
  });
});
