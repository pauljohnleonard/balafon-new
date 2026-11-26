import {
  Component,
  OnInit,
  Input,
  NgZone,
  ViewChildren,
  QueryList,
  ElementRef,
  ViewChild,
  HostListener,
} from '@angular/core';

import { BalafonService } from '../../services/balafon.service';
import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';
import {
  Ensemble,
  MatrixType,
  Pattern,
  PatternSlot,
  isPatternRef,
} from '../../model/model';
import { snapOnsets } from '../../import-onsets';
import { SongComponent } from '../../pages/song/song.component';
import { FormControl, AbstractControl } from '@angular/forms';
import { skipWhile, take } from 'rxjs/operators';
import { EnsembleService } from '../../services/ensemble.service';

import { Instrument } from '../../instrument/instrument';

import { MatDialog } from '@angular/material/dialog';
import { MatMenuTrigger } from '@angular/material/menu';
import { cloneDeep } from 'lodash';

const barmap = {
  '-': 0,
  '1': 1,
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 7,
  '8': 8,
  '9': 9,
  A: 10,
  B: 11,
  C: 12,
  D: 13,
  E: 14,
  F: 15,
  G: 16,
};

type HistoryItem = { thisHistory: any; pattern: {}; bpm?: number };
@UntilDestroy()
@Component({
  standalone: false,
  selector: 'balafon-app',
  templateUrl: './balafon.component.html',
  styleUrls: ['./balafon.component.scss'],
})
export class BalafonComponent implements OnInit {
  @Input() ensembleComponent: SongComponent;
  @Input() pattern: Pattern;
  @Input() slot: PatternSlot;
  @Input() source: Ensemble | null = null;
  @ViewChild('XXXX', { static: true }) cursorrow: ElementRef;
  @ViewChild('XXXXNEXT', { static: true }) cursorrowNext: ElementRef;
  @ViewChildren('ROWS') rowElements: QueryList<ElementRef>;
  @ViewChild('contextMenuTrigger') contextMenu: MatMenuTrigger;

  history = [];

  // Stuff that is OK to restore from  deep clone.
  thisHistoryKeys = ['matrix'];
  patternHistoryKeys = [
    'nBars',
    'ticksPerBar',
    'startAt',
    'metaPattern',
    'instrument',
    'pan',
    'volume',
    'onsets',
    'cellSeconds',
    'barSubdivisions',
  ];

  contextMenuPosition = { x: '0px', y: '0px' };

  rowArray: ElementRef[];
  barLengths = [3, 4, 5, 6, 7, 8, 9, 10, 12, 16];
  nBars = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  tooltip = [];
  ready = false;
  instCtrl = new FormControl();
  metaCtrl = new FormControl();
  muted = false;
  instrument: Instrument;
  rows = [];
  cols = [];
  colors = ['green', 'blue', 'red', '', 'gold'];
  background = ['', 'lightgrey'];
  showpopup = false;
  cursor: any;
  matrix: MatrixType;
  lastCursor: any;
  rowRef: any[];
  cursorNext: number;
  focus: boolean;
  contextRow: any;
  contextCol: any;
  dragging: boolean;
  dragArea: { row1: number; row2: number; col1: number; col2: number };
  dragSelection: boolean;
  areaBuffer: {};
  shiftRow = 0;
  shiftCol = 0;

  constructor(
    public balafonService: BalafonService,
    public ensembleService: EnsembleService,
    public ngZone: NgZone,
    public dialog: MatDialog
  ) {}

  pushHistory() {
    const item: HistoryItem = {
      thisHistory: {},
      pattern: {},
    };
    for (const key of this.thisHistoryKeys) {
      item.thisHistory[key] = cloneDeep(this[key]);
    }

    for (const key of this.patternHistoryKeys) {
      item.pattern[key] = cloneDeep(this.pattern[key]);
    }

    item.bpm = this.ensembleService.ensemble.bpm;
    this.history.push(item);
  }

  popHistory() {
    if (this.history.length === 0) {
      return;
    }
    const item = this.history.pop();
    for (const key of this.thisHistoryKeys) {
      this[key] = item.thisHistory[key];
    }

    for (const key of this.patternHistoryKeys) {
      this.pattern[key] = item.pattern[key];
    }

    this.pattern.matrix = this.matrix;
    if (item.bpm != null) {
      this.ensembleService.ensemble.bpm = item.bpm;
    }
    this.makeRowsAndCols();
  }

  resetContext() {
    console.log('resetContext');
    this.contextRow = null;
    this.contextCol = null;
    this.shiftCol = 0;
    this.shiftRow = 0;
  }

  copybar() {
    const bar = Math.floor(this.contextRow / this.pattern.ticksPerBar);

    this.ensembleComponent.setCopyBuffer({
      balafon: this,
      contextRow: this.contextRow,
      contextCol: this.contextCol,
      bar,
    });
  }

  inContextArea(row, col) {
    return this.inArea(row - this.shiftRow, col - this.shiftCol);
  }

  deletebar() {
    this.pushHistory();
    const bar = Math.floor(this.contextRow / this.pattern.ticksPerBar);
    const lastRow = (this.pattern.nBars - 1) * this.pattern.ticksPerBar;

    let row1 = this.pattern.ticksPerBar * bar;

    while (row1 < lastRow) {
      let row2 = this.pattern.ticksPerBar + row1;

      this.matrix[row1] = this.matrix[row2];
      delete this.matrix[row2];
      row1++;
    }
    this.pattern.nBars = this.pattern.nBars - 1;
    this.removeOnsetSpan(bar * this.pattern.ticksPerBar, this.pattern.ticksPerBar);

    this.makeRowsAndCols();
    this.markDirty();
  }

  getRowOfBar(i: number, bar: any): any {
    const rowI = bar * this.pattern.ticksPerBar + i;
    const row = this.matrix[rowI];
    if (!row) return undefined;
    return JSON.parse(JSON.stringify(row));
  }

  private insertEmptyAfter(bar) {
    this.pushHistory();
    this.pattern.nBars = this.pattern.nBars + 1;
    const lastRow = this.pattern.nBars * this.pattern.ticksPerBar - 1;
    const firstRow = (bar + 1) * this.pattern.ticksPerBar;

    for (let i = lastRow; i >= firstRow; i--) {
      const row2 = i;
      const row1 = row2 - this.pattern.ticksPerBar;
      this.matrix[row2] = this.matrix[row1];
      delete this.matrix[row1];
    }
  }

  private pasteAt(bar) {
    const startRow = bar * this.pattern.ticksPerBar;

    for (let i = 0; i < this.pattern.ticksPerBar; i++) {
      const row = this.ensembleComponent.getPasteRow(i);
      this.matrix[i + startRow] = row;
    }
  }

  pasteover() {
    const bar = Math.floor(this.contextRow / this.pattern.ticksPerBar);
    this.pasteAt(bar);
    this.makeRowsAndCols();
  }

  insertafter(paste?) {
    const bar = Math.floor(this.contextRow / this.pattern.ticksPerBar) + 1;
    this.insertEmptyAfter(bar);

    if (paste) {
      this.pasteAt(bar);
    }
    this.makeRowsAndCols();
  }

  insertbefore(paste?) {
    const bar = Math.floor(this.contextRow / this.pattern.ticksPerBar);
    this.insertEmptyAfter(bar);
    if (paste) {
      this.pasteAt(bar);
    }
    this.makeRowsAndCols();
  }

  remove() {
    if (!this.source && !window.confirm(this.deleteWarning())) {
      return;
    }
    const slot = this.slot || this.pattern;
    this.ensembleService.ensemble.patterns =
      this.ensembleService.ensemble.patterns.filter((item) => item !== slot);
    this.ensembleComponent.dirty = true;
  }

  deleteWarning(): string {
    const ensemble = this.ensembleService.ensemble;
    const index = ensemble.patterns.indexOf(this.slot || this.pattern);
    let same = false;
    let later = false;
    if (ensemble?.key && index >= 0) {
      for (const song of this.ensembleService.list || []) {
        if (!song || song === ensemble || song.key === ensemble.key) {
          continue;
        }
        for (const slot of song.patterns || []) {
          if (!isPatternRef(slot) || slot.ref.key !== ensemble.key) {
            continue;
          }
          if (slot.ref.patternKey) {
            if (slot.ref.patternKey === this.pattern.key) {
              same = true;
            }
            continue;
          }
          if (slot.ref.index === index) {
            same = true;
          } else if (slot.ref.index > index) {
            later = true;
          }
        }
      }
    }
    if (same) {
      return 'Delete this part? Other songs use it, and they will lose it.';
    }
    if (later) {
      return 'Delete this part? Other songs point at later parts in this song, and those links will move.';
    }
    return 'Delete this part? The notes will be removed from this song.';
  }

  markDirty() {
    if (this.source) {
      this.source.dirty = true;
      return;
    }
    this.ensembleComponent.dirty = true;
  }

  setBarlength(len) {
    this.pattern.ticksPerBar = len;
    const parts = this.pattern.barSubdivisions || 1;
    if (parts >= len || len % parts !== 0) {
      this.pattern.barSubdivisions = 1;
    }
    this.makeRowsAndCols();
    this.markDirty();
  }

  setSubdivisions(count: number) {
    this.pattern.barSubdivisions = count;
    this.markDirty();
  }

  get subdivisionChoices(): number[] {
    const pulses = this.pattern?.ticksPerBar || 1;
    const choices: number[] = [];
    for (let count = 1; count < pulses; count += 1) {
      if (pulses % count === 0) {
        choices.push(count);
      }
    }
    return choices;
  }

  isSubdivision(row: number): boolean {
    const pulses = this.pattern.ticksPerBar;
    const parts = this.pattern.barSubdivisions || 1;
    if (parts <= 1 || parts >= pulses || pulses % parts !== 0) {
      return false;
    }
    return row % pulses !== 0 && row % (pulses / parts) === 0;
  }

  setNBars(len) {
    this.pattern.nBars = len;
    this.makeRowsAndCols();
    this.markDirty();
  }

  setStartTick() {
    this.pattern.startAt = this.contextRow;
    this.markDirty();
  }

  async loadInstrument(val) {
    this.instrument = await this.balafonService.findInstrument(val);

    this.pattern.instrument = val;
    this.pattern.pan = this.pattern.pan || 0;
    this.pattern.volume = this.pattern.volume || 0.8;

    this.instrument.setPan(this.pattern.pan);
    this.instrument.setVolume(this.pattern.volume);
    this.makeRowsAndCols();
  }

  async ngOnInit() {
    this.balafonService.nudge();
    this.matrix = this.pattern.matrix;

    this.ensembleService.ticker$.pipe(untilDestroyed(this)).subscribe(() => {
      this.tick();
    });

    this.cursorrow.nativeElement.style.opacity = 0;

    await this.balafonService.ready$
      .pipe(
        skipWhile((yes) => !yes),
        take(1)
      )
      .toPromise();

    if (this.pattern.metaPattern)
      this.metaCtrl.setValue(this.pattern.metaPattern);

    if (!this.pattern.instrument) {
      this.pattern.instrument = 'balafon';
    }
    this.instCtrl.setValue(this.pattern.instrument);
    await this.loadInstrument(this.pattern.instrument);

    this.instCtrl.valueChanges.subscribe(async (val) => {
      this.markDirty();
      await this.loadInstrument(val);
      this.ready = true;
    });

    this.metaCtrl.valueChanges.subscribe(async (val) => {
      console.log('metaCtrl', val);
      this.setMetaPattern(val);
      this.markDirty();
    });

    this.setMetaPattern(this.pattern.metaPattern);

    this.ready = true;
  }

  setMetaPattern(val: string) {
    val = val || '';
    const max = this.pattern.nBars;
    let str = '';

    for (let i = 0; i < val.length; i++) {
      const c = val.charAt(i);
      const ii = barmap[c];
      if (!(ii > 0 && ii <= max)) {
        str += '1';
      } else {
        str += c;
      }
    }

    if (str !== val) {
      this.metaCtrl.setValue(str, { emitEvent: false });
    }

    this.pattern.metaPattern = str;

    if (str.length > 0) {
      this.cursorrowNext.nativeElement.style.opacity = 1;
    } else {
      this.cursorrowNext.nativeElement.style.opacity = 0;
    }
    console.log('setMetaPattern', str);
  }

  @HostListener('window:keydown', ['$event'])
  keyboardInput(event: any) {
    if (!this.focus) return;
    console.log('key', event);

    if (event.metaKey) {
      if (event.code === 'KeyZ') {
        this.popHistory();
        event.stopPropagation();
      }
      return;
    }

    if (this._scrollAll(event)) return;
    this._scrollArea(event);
    console.log('key', event.code);
  }

  _scrollArea(event) {
    if (!this.dragArea) return;

    switch (event.code) {
      case 'ArrowUp':
        this.cutContextArea();
        this.contextRow--;
        break;
      case 'ArrowDown':
        this.cutContextArea();
        this.contextRow++;
        break;
      case 'ArrowLeft':
        this.cutContextArea();
        this.contextCol--;
        break;
      case 'ArrowRight':
        this.cutContextArea();
        this.contextCol++;
        break;
      default:
        return;
    }
    this.pushHistory();

    this.pasteArea();
  }

  _scrollAll(event) {
    let inc = 0;
    const newMatrix = {};
    if (event.code === 'KeyU') {
      inc = 1;
    }

    if (event.code === 'KeyD') {
      inc = -1;
    }

    if (!inc) return false;
    this.pushHistory();
    const n = this.pattern.nBars * this.pattern.ticksPerBar;
    for (let i = 0; i < n; i++) {
      newMatrix[i] = this.matrix[(i + inc + n) % n];
    }
    this.matrix = newMatrix;
    this.pattern.matrix = newMatrix;
    event.stopPropagation();
    this.markDirty();
    return true;
  }

  private makeRowsAndCols() {
    this.rows = [];

    for (let i = 0; i < this.pattern.nBars * this.pattern.ticksPerBar; i++) {
      this.rows[i] = i;
    }

    this.cols = [];
    this.tooltip = [];
    for (let i = 0; i < this.instrument.notes.length; i++) {
      this.cols[i] = i;
      this.tooltip[i] = this.instrument.notes[i];
    }
    setTimeout(() => {
      this.rowRef = this.rowElements
        .toArray()
        .map((x) => x.nativeElement.offsetTop);
      this.setHomeState();
    });
  }

  onRightClick(event, row, col) {
    event.preventDefault();
    this.contextMenuPosition.x = event.clientX + 'px';
    this.contextMenuPosition.y = event.clientY + 'px';

    this.contextMenu.menu.focusFirstItem('mouse');
    this.contextMenu.openMenu();
    event.preventDefault();
    this.contextRow = row;
    this.contextCol = col;
  }

  onDragStart(evt, row, col) {
    if (evt.button !== 0) return;
    console.log('dragstart', row, col, evt);
    this.dragging = true;
    this.dragArea = { row1: row, row2: row, col1: col, col2: col };
  }

  onDragEnd(evt, row, col) {
    if (evt.button !== 0) return;
    this.dragArea.row2 = row;
    this.dragArea.col2 = col;
    console.log('dragend', row, col);
    this.dragging = false;
    this._copyArea();
  }

  onDrag(evt, row, col) {
    if (!this.dragging) return;

    this.dragArea.row2 = row;
    this.dragArea.col2 = col;
    if (row !== this.dragArea.row1 || col !== this.dragArea.col1) {
      this.dragSelection = true;
    }

    console.log('drag', row, col);
  }

  _copyArea() {
    this.areaBuffer = {};
    const areaBounds = this.getAreaBounds();

    for (let row = areaBounds.row1; row <= areaBounds.row2; row++) {
      const newRow = {};
      for (let col = areaBounds.col1; col <= areaBounds.col2; col++) {
        if (this.matrix[row] && this.matrix[row][col]) {
          newRow[col] = this.matrix[row][col];
        }
      }
      this.areaBuffer[row] = newRow;
    }
    this.contextRow = areaBounds.row1;
    this.contextCol = areaBounds.col1;
  }

  cutRows() {
    const total = this.pattern.nBars * this.pattern.ticksPerBar;
    let row1: number;
    let row2: number;
    if (this.dragSelection && this.dragArea) {
      row1 = Math.min(this.dragArea.row1, this.dragArea.row2);
      row2 = Math.max(this.dragArea.row1, this.dragArea.row2);
    } else {
      row1 = this.contextRow;
      row2 = this.contextRow;
    }
    if (row1 == null || row2 == null) {
      return;
    }
    row1 = Math.max(0, row1);
    row2 = Math.min(total - 1, row2);
    const count = row2 - row1 + 1;
    if (count <= 0 || count >= total) {
      return;
    }

    this.pushHistory();
    this.removeOnsetSpan(row1, count);

    for (let row = row1; row < total - count; row++) {
      const source = row + count;
      if (this.matrix[source]) {
        this.matrix[row] = this.matrix[source];
      } else {
        delete this.matrix[row];
      }
    }
    for (let row = total - count; row < total; row++) {
      delete this.matrix[row];
    }

    if (typeof this.pattern.startAt === 'number') {
      if (this.pattern.startAt > row2) {
        this.pattern.startAt -= count;
      } else if (this.pattern.startAt >= row1) {
        this.pattern.startAt = row1;
      }
    }

    this.pattern.nBars = Math.max(
      1,
      Math.ceil((total - count) / this.pattern.ticksPerBar)
    );
    if (this.pattern.startAt >= this.pattern.nBars * this.pattern.ticksPerBar) {
      this.pattern.startAt = 0;
    }

    this.dragSelection = false;
    this.makeRowsAndCols();
    this.markDirty();
  }

  cutArea(bounds?: { row1: number; row2: number; col1: number; col2: number }) {
    this.pushHistory();
    const areaBounds = bounds || this.getAreaBounds();
    for (let row = areaBounds.row1; row <= areaBounds.row2; row++) {
      for (let col = areaBounds.col1; col <= areaBounds.col2; col++) {
        if (this.matrix[row] && this.matrix[row][col]) {
          delete this.matrix[row][col];
          this.removeOnsetNote(row, col);
        }
      }
    }
    this.makeRowsAndCols();
    this.markDirty();
  }

  cutContextArea() {
    this.pushHistory();
    const areaBounds = this.getAreaBounds();
    const shiftRow = this.contextRow - areaBounds.row1;
    const shiftCol = this.contextCol - areaBounds.col1;

    for (let row = areaBounds.row1; row <= areaBounds.row2; row++) {
      const dstRow = row + shiftRow;
      if (
        dstRow < 0 ||
        dstRow >= this.pattern.nBars * this.pattern.ticksPerBar
      ) {
        continue;
      }

      for (let col = areaBounds.col1; col <= areaBounds.col2; col++) {
        const dstCol = col + shiftCol;
        if (dstCol < 0 || dstCol >= this.instrument.notes.length) {
          continue;
        }
        if (this.matrix[dstRow]) {
          delete this.matrix[dstRow][dstCol];
        }
      }
    }
    this.makeRowsAndCols();
    this.markDirty();
  }

  pasteArea(merge: boolean = false) {
    this.pushHistory();
    console.log('pasteArea', this.areaBuffer);
    console.log('context', this.contextRow, this.contextCol);
    const areaBounds = this.getAreaBounds();

    this.shiftRow = this.contextRow - areaBounds.row1;
    this.shiftCol = this.contextCol - areaBounds.col1;

    for (let row = areaBounds.row1; row <= areaBounds.row2; row++) {
      const dstRow = row + this.shiftRow;
      if (
        dstRow < 0 ||
        dstRow >= this.pattern.nBars * this.pattern.ticksPerBar
      ) {
        continue;
      }

      for (let col = areaBounds.col1; col <= areaBounds.col2; col++) {
        const dstCol = col + this.shiftCol;
        if (dstCol < 0 || dstCol >= this.instrument.notes.length) {
          continue;
        }

        if (this.areaBuffer[row] && this.areaBuffer[row][col]) {
          this.matrix[dstRow] = this.matrix[dstRow] || {};
          this.matrix[dstRow][dstCol] = this.areaBuffer[row][col];
        } else if (!merge) {
          if (this.matrix[dstRow]) {
            delete this.matrix[dstRow][dstCol];
          }
        }
      }
    }
    this.makeRowsAndCols();
    this.markDirty();
  }

  inArea(row, col) {
    return (
      this.dragSelection &&
      row >= Math.min(this.dragArea.row1, this.dragArea.row2) &&
      row <= Math.max(this.dragArea.row1, this.dragArea.row2) &&
      col >= Math.min(this.dragArea.col1, this.dragArea.col2) &&
      col <= Math.max(this.dragArea.col1, this.dragArea.col2)
    );
  }

  getAreaBounds() {
    return {
      row1: Math.min(this.dragArea.row1, this.dragArea.row2),
      row2: Math.max(this.dragArea.row1, this.dragArea.row2),
      col1: Math.min(this.dragArea.col1, this.dragArea.col2),
      col2: Math.max(this.dragArea.col1, this.dragArea.col2),
    };
  }

  getBackground(row, col) {
    if (this.inArea(row - this.shiftRow, col - this.shiftCol)) {
      return 'pink';
    }

    if (!(this.matrix[row] && this.matrix[row][col])) {
      return '';
    }

    return this.background[this.matrix[row][col]];
  }

  doubleGrid() {
    if (!this.pattern.onsets || !this.pattern.cellSeconds) {
      return;
    }
    this.pushHistory();
    this.pattern.cellSeconds *= 2;
    const snapped = snapOnsets(
      this.pattern.onsets,
      this.pattern.cellSeconds,
      this.pattern.ticksPerBar,
      this.instrument ? this.instrument.notes : []
    );
    this.pattern.matrix = snapped.matrix;
    this.matrix = snapped.matrix;
    this.pattern.nBars = snapped.nBars;
    this.ensembleService.ensemble.bpm = Math.max(
      1,
      Math.round(this.ensembleService.ensemble.bpm / 2)
    );
    this.makeRowsAndCols();
    this.markDirty();
  }

  private noteAt(col: number): string | null {
    if (!this.instrument || !this.instrument.notes) {
      return null;
    }
    return this.instrument.notes[col] || null;
  }

  private removeOnsetNote(row: number, col: number) {
    const name = this.noteAt(col);
    if (!this.pattern.onsets || !name) {
      return;
    }
    this.pattern.onsets = this.pattern.onsets.filter((hit) => {
      if (hit.tick !== row) {
        return true;
      }
      hit.notes = hit.notes.filter((note) => note !== name);
      return hit.notes.length > 0;
    });
  }

  private addOnsetNote(row: number, col: number) {
    const name = this.noteAt(col);
    if (!this.pattern.onsets || !this.pattern.cellSeconds || !name) {
      return;
    }
    const existing = this.pattern.onsets.filter((hit) => hit.tick === row);
    if (existing.some((hit) => hit.notes.indexOf(name) >= 0)) {
      return;
    }
    if (existing.length) {
      existing[0].notes.push(name);
      return;
    }
    this.pattern.onsets.push({
      time: row * this.pattern.cellSeconds,
      notes: [name],
      tick: row,
    });
  }

  private removeOnsetSpan(row1: number, count: number) {
    if (!this.pattern.onsets || !this.pattern.cellSeconds || count <= 0) {
      return;
    }
    const row2 = row1 + count - 1;
    const shift = count * this.pattern.cellSeconds;
    this.pattern.onsets = this.pattern.onsets.filter((hit) => {
      if (hit.tick == null || hit.tick < row1) {
        return true;
      }
      if (hit.tick <= row2) {
        return false;
      }
      hit.tick -= count;
      hit.time = Math.max(0, hit.time - shift);
      return true;
    });
  }

  toggle(evt, row, col): void {
    evt.stopPropagation(); // Stop the propagation of the click event

    this.markDirty();
    if (this.matrix[row] && this.matrix[row][col]) {
      if (evt.shiftKey) {
        delete this.matrix[row][col];
        this.removeOnsetNote(row, col);
        if (this.matrix[row] && Object.keys(this.matrix[row]).length === 0) {
          delete this.matrix[row];
        }
      } else {
        this.matrix[row][col]++;
        if (this.matrix[row][col] === 3) {
          this.matrix[row][col] = 1;
        }
      }
    } else if (!evt.shiftKey) {
      if (this.matrix[row] === undefined) {
        this.matrix[row] = {};
      }
      this.matrix[row][col] = 1;
      this.addOnsetNote(row, col);

      this.playNote(col);
    }
  }

  volumeChange(evt) {
    this.pattern.volume = evt.value;
    this.instrument.setVolume(evt.value);
    this.markDirty();
  }

  panChange(evt) {
    this.pattern.pan = evt.value;
    this.instrument.setPan(evt.value);
    this.markDirty();
  }

  playNote(col) {
    if (!this.instrument) {
      return;
    }

    this.instrument.play(col);
  }

  private setHomeState() {
    this.cursor = undefined;
    this.cursorrow.nativeElement.style.opacity = 0;
    if (
      this.pattern.metaPattern &&
      this.pattern.metaPattern.length > 0 &&
      this.rowRef
    ) {
      this.cursorNext =
        (+this.pattern.metaPattern[0] - 1) * this.pattern.ticksPerBar;
      this.cursorrowNext.nativeElement.style.top =
        this.rowRef[this.cursorNext] + 1 + 'px';
      this.cursorrowNext.nativeElement.style.opacity = 1;
    } else {
      this.cursorrowNext.nativeElement.style.opacity = 0;
    }
    return;
  }

  private tick() {
    if (!this.ensembleService.playing) {
      this.setHomeState();
      return;
    }

    const count = Math.max(0, this.ensembleService.count);

    if (this.pattern.metaPattern && this.pattern.metaPattern.length > 0) {
      let metaCount = Math.floor(count / this.pattern.ticksPerBar);
      metaCount = metaCount % this.pattern.metaPattern.length;
      const nextMetaCount = (metaCount + 1) % this.pattern.metaPattern.length;

      const metaPattern = +this.pattern.metaPattern[metaCount] - 1;
      const nextMetaPattern = +this.pattern.metaPattern[nextMetaCount] - 1;

      this.cursor =
        metaPattern * this.pattern.ticksPerBar +
        (count % this.pattern.ticksPerBar);

      this.cursorNext = nextMetaPattern * this.pattern.ticksPerBar;
      this.cursorrowNext.nativeElement.style.top =
        this.rowRef[this.cursorNext] + 1 + 'px';
    } else {
      this.cursor = count % (this.pattern.nBars * this.pattern.ticksPerBar);
    }

    this.cursorrow.nativeElement.style.opacity = 1;
    this.cursorrow.nativeElement.style.top =
      this.rowRef[this.cursor] + 1 + 'px';

    if (count < this.pattern.startAt) return;
    if (
      this.ensembleService.count >= 0 &&
      !this.muted &&
      this.matrix[this.cursor]
    ) {
      for (const col of Object.keys(this.matrix[this.cursor])) {
        this.playNote(+col);
      }
    }
  }
}
