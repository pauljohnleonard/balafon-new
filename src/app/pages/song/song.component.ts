import { Component, OnInit, ViewChildren, QueryList } from '@angular/core';
import { StorageService } from '../../services/storage.service';
import {
  Ensemble,
  Pattern,
  PatternSlot,
  isPatternRef,
} from '../../model/model';
import { FormControl } from '@angular/forms';

import { ActivatedRoute, Router } from '@angular/router';

import { EnsembleService } from '../../services/ensemble.service';
import { BalafonComponent } from '../../components/balafon/balafon.component';

type LinkNode = {
  name: string;
  song?: Ensemble;
  index?: number;
  children?: LinkNode[];
};
import { AuthService } from '../../services/auth.service';
import { BalafonService } from '../../services/balafon.service';
import { MatSnackBar } from '@angular/material/snack-bar';
import { downloadBlob, encodeWav, renderParts, wavFileName } from '../../render-wav';

@Component({
  standalone: false,
  selector: 'balafon-ensemble',
  templateUrl: './song.component.html',
  styleUrls: ['./song.component.scss'],
})
export class SongComponent implements OnInit {
  @ViewChildren(BalafonComponent) balafons!: QueryList<BalafonComponent>;
  title = new FormControl();
  countIn = new FormControl();
  copyBuff: {
    balafon: BalafonComponent;
    contextRow: any;
    contextCol: any;
    bar: number;
  };
  //   ensemble: Ensemble;
  showBack;
  rendering = false;
  linkNodes: LinkNode[] = [];

  get dirty() {
    return this.ensemble.dirty;
  }

  set dirty(yes) {
    this.ensemble.dirty = yes;
  }

  constructor(
    public storage: StorageService,
    public ensembleService: EnsembleService,
    public auth: AuthService,
    public router: Router,
    public route: ActivatedRoute,
    public balafonService: BalafonService,
    public snack: MatSnackBar
  ) {}

  setCopyBuffer(copyBuff: {
    balafon: BalafonComponent;
    contextRow: any;
    contextCol: any;
    bar: number;
  }) {
    this.copyBuff = copyBuff;
  }

  getPasteRow(i: number): any {
    if (!this.copyBuff) return undefined;
    return this.copyBuff.balafon.getRowOfBar(i, this.copyBuff.bar);
  }

  async ngOnInit() {
    console.log(' INIT   SONG ');

    const key = this.route.snapshot.params['key'];

    if (key) {
      await this.ensembleService.loadEnsemble(key);
    }

    if (!this.ensemble) {
      this.router.navigateByUrl('/home');
      return;
    }

    this.title.setValue(this.ensemble.title);

    this.title.valueChanges.subscribe((val) => {
      this.ensemble.title = val;
      this.dirty = true;
    });

    if (!this.ensembleService.ensemble.countIn) {
      this.ensemble.countIn = 'X...X...X...X...';
    }

    this.countIn.setValue(this.ensemble.countIn);

    this.countIn.valueChanges.subscribe((val) => {
      this.ensemble.countIn = val;
      this.dirty = true;
    });

    const title = this.ensembleService.ensemble.title;
    this.showBack = title.indexOf('/') > 0;
    this.upgradePatternRefs();
  }

  clone() {
    const template = Object.assign(this.ensemble);
    template.item = undefined;

    const clone: Ensemble = JSON.parse(JSON.stringify(this.ensemble));
    delete clone.key;
    this.ensembleService.select(clone);

    this.title.setValue(this.ensemble.title + ' (copy)');

    this.dirty = true;
  }

  async renderWav() {
    if (this.rendering || !this.ensemble || !this.balafons) {
      return;
    }
    this.rendering = true;
    try {
      const sampleRate = this.balafonService.audioContext.sampleRate;
      const buffer = await renderParts(
        this.balafons.map((part) => ({
          pattern: part.pattern,
          matrix: part.matrix,
          muted: part.muted,
          buffers: part.instrument ? part.instrument.prototype.buffers : [],
        })),
        this.ensemble.bpm,
        this.ensemble.ticksPerBeat,
        sampleRate
      );
      downloadBlob(encodeWav(buffer), wavFileName(this.ensemble.title));
    } catch (err) {
      console.error(err);
      this.snack.open('Could not render that song', 'OK', { duration: 3000 });
    }
    this.rendering = false;
  }

  async saveItem() {
    this.upgradePatternRefs();
    const sources = this.dirtySources();
    if (this.ensemble.dirty && this.owns(this.ensemble)) {
      await this.ensembleService.saveItem(this.ensemble);
    }
    for (const source of sources) {
      if (this.owns(source)) {
        await this.ensembleService.saveItem(source);
      }
    }
  }

  goBack() {
    const title = this.ensembleService.ensemble.title || '';
    const slash = title.lastIndexOf('/');
    if (slash > 0) {
      const folder = title.slice(0, slash);
      this.router.navigateByUrl(`/folder/${encodeURIComponent(folder)}`);
    } else {
      this.router.navigateByUrl(`/home`);
    }
  }
  addBalafon() {
    const firstSlot = this.ensemble.patterns[0];
    let clone: Pattern;
    if (firstSlot && !isPatternRef(firstSlot)) {
      clone = JSON.parse(JSON.stringify(firstSlot));
    } else {
      const resolved = firstSlot ? this.resolve(firstSlot) : null;
      clone = resolved ? JSON.parse(JSON.stringify(resolved)) : Pattern.create();
      delete clone.onsets;
      delete clone.cellSeconds;
    }
    clone.matrix = {};
    clone.key = this.ensembleService.uuid.generatePushID();
    this.ensemble.patterns.push(clone);
  }

  addReference(song: Ensemble, index: number) {
    const pattern = song.patterns[index];
    if (!pattern || isPatternRef(pattern)) {
      return;
    }
    if (!pattern.key) {
      pattern.key = this.ensembleService.uuid.generatePushID();
      song.dirty = true;
    }
    this.ensemble.patterns.push({
      ref: { key: song.key, patternKey: pattern.key },
    });
    this.dirty = true;
  }

  removeSlot(slot: PatternSlot) {
    this.ensemble.patterns = this.ensemble.patterns.filter((item) => item !== slot);
    this.dirty = true;
  }

  resolve(slot: PatternSlot): Pattern | null {
    if (!slot) {
      return null;
    }
    if (!isPatternRef(slot)) {
      return slot;
    }
    const source = this.sourceOf(slot);
    if (!source) {
      return null;
    }
    if (slot.ref.patternKey) {
      const found = source.patterns.find(
        (item) => !isPatternRef(item) && item.key === slot.ref.patternKey
      );
      return found && !isPatternRef(found) ? found : null;
    }
    if (!Number.isInteger(slot.ref.index)) {
      return null;
    }
    const found = source.patterns[slot.ref.index];
    if (!found || isPatternRef(found)) {
      return null;
    }
    return found;
  }

  upgradePatternRefs() {
    let changed = false;
    for (const slot of this.ensemble?.patterns || []) {
      if (
        !isPatternRef(slot) ||
        slot.ref.patternKey ||
        !Number.isInteger(slot.ref.index)
      ) {
        continue;
      }
      const source = this.sourceOf(slot);
      const pattern = source?.patterns?.[slot.ref.index];
      if (!pattern || isPatternRef(pattern) || !pattern.key) {
        continue;
      }
      slot.ref.patternKey = pattern.key;
      delete slot.ref.index;
      changed = true;
    }
    if (changed) {
      this.dirty = true;
    }
  }

  sourceOf(slot: PatternSlot): Ensemble | null {
    if (!slot || !isPatternRef(slot)) {
      return null;
    }
    return (
      this.ensembleService.list.find((item) => item.key === slot.ref.key) || null
    );
  }

  refreshLinks() {
    this.linkNodes = this.buildLinkTree();
  }

  chooseLink(node: LinkNode) {
    if (node.song && typeof node.index === 'number') {
      this.addReference(node.song, node.index);
    }
  }

  buildLinkTree(): LinkNode[] {
    const byTitle = new Map<string, Ensemble[]>();
    for (const song of this.ensembleService.list || []) {
      if (!song?.key || !song.title || song.title.startsWith('_/')) {
        continue;
      }
      if (song.key === this.ensemble?.key) {
        continue;
      }
      if (!this.realPatterns(song).length) {
        continue;
      }
      const group = byTitle.get(song.title) || [];
      group.push(song);
      byTitle.set(song.title, group);
    }

    const root: LinkNode[] = [];
    for (const [title, songs] of byTitle) {
      const segments = title.split('/').filter((segment) => segment);
      if (!segments.length) {
        continue;
      }
      let level = root;
      let node: LinkNode;
      segments.forEach((name) => {
        node = level.find((item) => item.name === name && item.children);
        if (!node) {
          node = { name, children: [] };
          level.push(node);
        }
        level = node.children || [];
      });
      songs.forEach((song) => {
        const suffix = songs.length > 1 ? ` (${song.owner || 'another'})` : '';
        for (const part of this.realPatterns(song)) {
          node.children.push({
            name: part.label + suffix,
            song,
            index: part.index,
          });
        }
      });
    }
    this.sortLinkNodes(root);
    return root;
  }

  sortLinkNodes(nodes: LinkNode[]) {
    nodes.sort((a, b) => {
      const aFolder = a.children ? 0 : 1;
      const bFolder = b.children ? 0 : 1;
      if (aFolder !== bFolder) {
        return aFolder - bFolder;
      }
      return a.name.localeCompare(b.name, undefined, {
        sensitivity: 'base',
        numeric: true,
      });
    });
    for (const node of nodes) {
      if (node.children) {
        this.sortLinkNodes(node.children);
      }
    }
  }

  realPatterns(song: Ensemble): { index: number; label: string }[] {
    const parts = [];
    (song.patterns || []).forEach((slot, index) => {
      if (isPatternRef(slot)) {
        return;
      }
      parts.push({
        index,
        label: `${index + 1} · ${slot.instrument || 'balafon'}`,
      });
    });
    return parts;
  }

  dirtySources(): Ensemble[] {
    const seen = new Set<string>();
    const sources = [];
    for (const slot of this.ensemble?.patterns || []) {
      const source = this.sourceOf(slot);
      if (source?.dirty && source.key && !seen.has(source.key)) {
        seen.add(source.key);
        sources.push(source);
      }
    }
    return sources;
  }

  owns(ensemble: Ensemble): boolean {
    return !!ensemble && this.auth.canControl(ensemble.owner);
  }

  get ensemble() {
    return this.ensembleService.ensemble;
  }

  canSave() {
    if (!this.auth.user || !this.ensemble) {
      return false;
    }
    if (this.ensemble.dirty && this.owns(this.ensemble)) {
      return true;
    }
    return this.dirtySources().some((source) => this.owns(source));
  }
}
