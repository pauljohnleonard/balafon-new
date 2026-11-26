import { DataRowOutlet } from '@angular/cdk/table';
import { createPushId } from '../services/uid.service';

export type MatrixType = { [row: number]: { [col: number]: number } };

export type OnsetHit = { time: number; notes: string[]; tick?: number };

export class Pattern {
  key?: string;
  title: string;
  instrument: string;
  matrix: MatrixType;
  ticksPerBar: number;
  nBars: number;
  volume: number;
  pan: number;
  metaPattern: string;
  startAt;
  onsets?: OnsetHit[];
  cellSeconds?: number;
  barSubdivisions?: number;

  static create(): Pattern {
    return {
      key: createPushId(),
      title: 'Part',
      matrix: {},
      ticksPerBar: 16,
      nBars: 2,
      instrument: 'balafon',
      volume: 0.8,
      pan: 0.0,
      metaPattern: '',
      startAt: 0,
      barSubdivisions: 1,
    };
  }
}

export type PatternRef = {
  ref: { key: string; patternKey?: string; index?: number };
};

export type PatternSlot = Pattern | PatternRef;

export function isPatternRef(slot: PatternSlot): slot is PatternRef {
  const ref = slot && (slot as PatternRef).ref;
  return (
    !!ref &&
    typeof ref.key === 'string' &&
    (typeof ref.patternKey === 'string' || Number.isInteger(ref.index))
  );
}

export class Ensemble {
  owner?: string;
  title: string;
  bpm: number;
  ticksPerBeat: number;
  patterns: Array<PatternSlot>;
  key: any;
  dirty: boolean;
  createAt: Date;
  updatedAt: Date;
  countIn: string;

  static create(key?: string): Ensemble {
    return {
      title: 'Song',
      key,
      bpm: 120,
      ticksPerBeat: 4,
      patterns: [Pattern.create()],
      dirty: true,
      createAt: new Date(),
      updatedAt: new Date(),
      countIn: 'X...X...X...X...',
    };
  }
}

export type PartClip = {
  ref: { key: string; patternKey: string };
  loops: number;
};

export type RestClip = {
  rest: true;
  bars: number;
};

export type Clip = PartClip | RestClip;

export function isRest(clip: Clip): clip is RestClip {
  return !!clip && (clip as RestClip).rest === true;
}

export type Lane = {
  clips: Clip[];
  instrument?: string;
  volume?: number;
  pan?: number;
};

export class Arrangement {
  kind: 'arrangement';
  key?: string;
  title: string;
  owner?: string;
  bpm: number;
  ticksPerBeat: number;
  lanes: Lane[];
  dirty: boolean;
  createAt: Date;
  updatedAt: Date;

  static create(): Arrangement {
    return {
      kind: 'arrangement',
      title: 'Arrangement',
      bpm: 120,
      ticksPerBeat: 4,
      lanes: [{ clips: [] }, { clips: [] }],
      dirty: true,
      createAt: new Date(),
      updatedAt: new Date(),
    };
  }
}

export function isArrangement(item: any): item is Arrangement {
  return !!item && item.kind === 'arrangement';
}
