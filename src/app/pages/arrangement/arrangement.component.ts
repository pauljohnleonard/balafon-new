import { Component, NgZone, OnDestroy, OnInit } from '@angular/core';
import { FormControl } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import {
  Arrangement,
  Clip,
  Ensemble,
  Lane,
  Pattern,
  RestClip,
  isPatternRef,
  isRest,
} from '../../model/model';
import { clipAt, clipSpan, laneLength, restSpan } from '../../arrangement-clock';
import { gridRow } from '../../render-wav';
import { EnsembleService } from '../../services/ensemble.service';
import { AuthService } from '../../services/auth.service';
import { BalafonService } from '../../services/balafon.service';
import { Instrument } from '../../instrument/instrument';

type LinkNode = {
  name: string;
  song?: Ensemble;
  index?: number;
  children?: LinkNode[];
};

@Component({
  standalone: false,
  selector: 'balafon-arrangement',
  templateUrl: './arrangement.component.html',
  styleUrls: ['./arrangement.component.scss'],
})
export class ArrangementComponent implements OnInit, OnDestroy {
  title = new FormControl();
  showBack = false;
  playing = false;
  count = 0;
  linkNodes: LinkNode[] = [];
  isRest = isRest;
  mixLane: number | null = null;
  active: number[] = [];
  private tickNext = 0;
  private voices: Array<Map<string, Instrument>> = [];

  constructor(
    public ensembleService: EnsembleService,
    public auth: AuthService,
    public balafon: BalafonService,
    public router: Router,
    public route: ActivatedRoute,
    public ngZone: NgZone
  ) {}

  async ngOnInit() {
    this.ensembleService.stop();
    this.ensembleService.ensemble = null;
    await this.ensembleService.ready$.toPromise();
    const key = this.route.snapshot.params['key'];
    if (key) {
      this.ensembleService.arrangement = this.ensembleService.arrangements.find(
        (item) => item.key === key
      );
    }
    if (!this.arrangement) {
      this.router.navigateByUrl('/home');
      return;
    }
    this.title.setValue(this.arrangement.title);
    this.title.valueChanges.subscribe((value) => {
      this.arrangement.title = value;
      this.arrangement.dirty = true;
    });
    this.showBack = (this.arrangement.title || '').indexOf('/') > 0;
    this.refreshLinks();
  }

  ngOnDestroy() {
    this.playing = false;
  }

  get arrangement(): Arrangement {
    return this.ensembleService.arrangement;
  }

  spans(laneIndex: number): number[] {
    const lane = this.arrangement.lanes[laneIndex];
    return (lane?.clips || []).map((_, index) => this.spanAt(laneIndex, index));
  }

  clipBars(clip: Clip): number {
    if (isRest(clip)) {
      return Math.max(1, Math.floor(Number(clip.bars)) || 1);
    }
    const pattern = this.resolveClip(clip);
    if (!pattern) {
      return 0;
    }
    if (pattern.metaPattern && pattern.metaPattern.length > 0) {
      return pattern.metaPattern.length;
    }
    return Math.max(1, pattern.nBars || 1);
  }

  clipName(clip: Clip): string {
    if (isRest(clip)) {
      return clip.bars === 1 ? '1 bar' : `${clip.bars} bars`;
    }
    const pattern = this.resolveClip(clip);
    if (!pattern) {
      return 'Missing part';
    }
    const song = this.ensembleService.list.find((item) => item.key === clip.ref.key);
    const title = song?.title || pattern.title || 'Part';
    const name = title.split('/').filter((part) => part).pop() || title;
    return name;
  }

  resolveClip(clip: Clip): Pattern | null {
    if (isRest(clip)) {
      return null;
    }
    const source = this.ensembleService.list.find((item) => item.key === clip.ref.key);
    const pattern = source?.patterns?.find(
      (item) => !isPatternRef(item) && item.key === clip.ref.patternKey
    );
    return pattern && !isPatternRef(pattern) ? pattern : null;
  }

  setLoops(clip: Clip, event: Event) {
    if (isRest(clip)) {
      return;
    }
    const value = (event.target as HTMLInputElement).value;
    clip.loops = Math.max(1, Math.floor(Number(value)) || 1);
    this.arrangement.dirty = true;
  }

  setBars(clip: RestClip, event: Event) {
    const value = (event.target as HTMLInputElement).value;
    clip.bars = Math.max(1, Math.floor(Number(value)) || 1);
    this.arrangement.dirty = true;
  }

  addRest(laneIndex: number) {
    this.arrangement.lanes[laneIndex].clips.push({ rest: true, bars: 1 });
    this.arrangement.dirty = true;
  }

  removeClip(laneIndex: number, clipIndex: number) {
    this.arrangement.lanes[laneIndex].clips.splice(clipIndex, 1);
    this.arrangement.dirty = true;
  }

  addLane() {
    if (this.arrangement.lanes.length >= 3) {
      return;
    }
    this.arrangement.lanes.push({ clips: [] });
    this.arrangement.dirty = true;
  }

  removeLane(index: number) {
    if (this.arrangement.lanes.length <= 2) {
      return;
    }
    this.arrangement.lanes.splice(index, 1);
    this.arrangement.dirty = true;
  }

  setBpm(value: number) {
    this.arrangement.bpm = value;
    this.arrangement.dirty = true;
  }

  laneVolume(lane: Lane): number {
    if (typeof lane.volume === 'number') {
      return lane.volume;
    }
    const pattern = this.firstPattern(lane);
    return pattern && pattern.volume != null ? pattern.volume : 0.8;
  }

  lanePan(lane: Lane): number {
    if (typeof lane.pan === 'number') {
      return lane.pan;
    }
    const pattern = this.firstPattern(lane);
    return pattern && typeof pattern.pan === 'number' ? pattern.pan : 0;
  }

  get instruments() {
    return this.balafon.instList;
  }

  setLaneInstrument(lane: Lane, event: Event) {
    const value = (event.target as HTMLSelectElement).value;
    if (!value) {
      if (!lane.instrument) {
        return;
      }
      delete lane.instrument;
    } else if (lane.instrument !== value) {
      lane.instrument = value;
    } else {
      return;
    }
    this.arrangement.dirty = true;
    if (this.playing) {
      this.prepareVoices();
    }
  }

  setLaneVolume(lane: Lane, value: number) {
    if (typeof value !== 'number' || Math.abs(value - this.laneVolume(lane)) < 0.001) {
      return;
    }
    lane.volume = value;
    this.arrangement.dirty = true;
  }

  setLanePan(lane: Lane, value: number) {
    if (typeof value !== 'number' || Math.abs(value - this.lanePan(lane)) < 0.001) {
      return;
    }
    lane.pan = value;
    this.arrangement.dirty = true;
  }

  refreshLinks() {
    this.linkNodes = this.buildLinkTree();
  }

  chooseLink(laneIndex: number, node: LinkNode) {
    if (!node.song || typeof node.index !== 'number') {
      return;
    }
    const pattern = node.song.patterns[node.index];
    if (!pattern || isPatternRef(pattern)) {
      return;
    }
    if (!pattern.key) {
      pattern.key = this.ensembleService.uuid.generatePushID();
      node.song.dirty = true;
    }
    this.arrangement.lanes[laneIndex].clips.push({
      ref: { key: node.song.key, patternKey: pattern.key },
      loops: 1,
    });
    this.arrangement.dirty = true;
  }

  toggleMix(index: number) {
    this.mixLane = this.mixLane === index ? null : index;
  }

  async play() {
    if (this.playing) {
      this.playing = false;
      this.active = [];
      return;
    }
    await this.balafon.nudge();
    await this.prepareVoices();
    this.wakeAudio();
    this.playing = true;
    const step = 60 / this.arrangement.bpm / this.arrangement.ticksPerBeat;
    this.count = -Math.max(2, Math.round(0.8 / step));
    this.tickNext = this.balafon.audioContext.currentTime;
    this.active = [];
    this.ngZone.runOutsideAngular(() => this.tick());
  }

  async saveItem() {
    const sources = this.dirtySources();
    if (this.arrangement.dirty && this.auth.canControl(this.arrangement.owner)) {
      await this.ensembleService.saveArrangement(this.arrangement);
    }
    for (const source of sources) {
      if (this.auth.canControl(source.owner)) {
        await this.ensembleService.saveItem(source);
      }
    }
  }

  canSave(): boolean {
    if (!this.auth.user || !this.arrangement) {
      return false;
    }
    if (this.arrangement.dirty && this.auth.canControl(this.arrangement.owner)) {
      return true;
    }
    return this.dirtySources().some((source) => this.auth.canControl(source.owner));
  }

  goBack() {
    const title = this.arrangement?.title || '';
    const slash = title.lastIndexOf('/');
    if (slash > 0) {
      this.router.navigateByUrl(
        `/folder/${encodeURIComponent(title.slice(0, slash))}`
      );
    } else {
      this.router.navigateByUrl('/home');
    }
  }

  private dirtySources(): Ensemble[] {
    const seen = new Set<string>();
    const sources = [];
    for (const lane of this.arrangement?.lanes || []) {
      for (const clip of lane.clips) {
        if (isRest(clip)) {
          continue;
        }
        const source = this.ensembleService.list.find((item) => item.key === clip.ref.key);
        if (source?.dirty && source.key && !seen.has(source.key)) {
          seen.add(source.key);
          sources.push(source);
        }
      }
    }
    return sources;
  }

  private async prepareVoices() {
    this.voices = [];
    for (const lane of this.arrangement.lanes) {
      const map = new Map<string, Instrument>();
      for (const clip of lane.clips) {
        if (isRest(clip)) {
          continue;
        }
        const pattern = this.resolveClip(clip);
        const name = this.laneVoiceName(lane, pattern);
        if (!map.has(name)) {
          map.set(name, await this.balafon.findInstrument(name));
        }
      }
      this.voices.push(map);
    }
  }

  private wakeAudio() {
    const context = this.balafon.audioContext;
    const buffer = context.createBuffer(
      1,
      Math.max(1, Math.floor(context.sampleRate * 0.05)),
      context.sampleRate
    );
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.start(0);
  }

  private tick() {
    if (!this.playing) {
      return;
    }
    if (this.count < 0) {
      this.count++;
      if (this.count === 0) {
        this.tickNext = this.balafon.audioContext.currentTime;
      }
      const leadNow = this.balafon.audioContext.currentTime;
      this.tickNext += 60 / this.arrangement.bpm / this.arrangement.ticksPerBeat;
      if (this.playing) {
        setTimeout(() => this.tick(), 1000 * (this.tickNext - leadNow));
      }
      return;
    }
    const count = this.count;
    const limit = Math.max(
      ...this.arrangement.lanes.map((_, index) => laneLength(this.spans(index))),
      0
    );
    if (count >= limit) {
      this.ngZone.run(() => {
        this.playing = false;
        this.active = [];
      });
      return;
    }
    this.arrangement.lanes.forEach((lane, laneIndex) => {
      const place = clipAt(this.spans(laneIndex), count);
      if (!place) {
        return;
      }
      const clip = lane.clips[place.index];
      if (isRest(clip)) {
        return;
      }
      const pattern = this.resolveClip(clip);
      if (!pattern) {
        return;
      }
      if (place.local < (pattern.startAt || 0)) {
        return;
      }
      const row = pattern.matrix?.[gridRow(pattern, place.local)];
      if (!row) {
        return;
      }
      const voice = this.voices[laneIndex]?.get(this.laneVoiceName(lane, pattern));
      if (!voice) {
        return;
      }
      const laneMix = this.arrangement.lanes[laneIndex];
      voice.setVolume(
        typeof laneMix.volume === 'number'
          ? laneMix.volume
          : pattern.volume == null
            ? 0.8
            : pattern.volume
      );
      voice.setPan(typeof laneMix.pan === 'number' ? laneMix.pan : pattern.pan || 0);
      for (const col of Object.keys(row)) {
        const note = +col;
        if (!voice.prototype.buffers[note]) {
          continue;
        }
        voice.play(note);
      }
    });
    this.showPlace(count);
    this.count++;
    const now = this.balafon.audioContext.currentTime;
    this.tickNext =
      this.tickNext + 60 / this.arrangement.bpm / this.arrangement.ticksPerBeat;
    if (this.playing) {
      setTimeout(() => this.tick(), 1000 * (this.tickNext - now));
    }
  }

  private laneVoiceName(lane: Lane, pattern: Pattern): string {
    if (lane.instrument && this.balafon.instList.some((inst) => inst.name === lane.instrument)) {
      return lane.instrument;
    }
    if (pattern?.instrument && this.balafon.instList.some((inst) => inst.name === pattern.instrument)) {
      return pattern.instrument;
    }
    return 'balafon';
  }

  private firstPattern(lane: Lane): Pattern | null {
    for (const clip of lane.clips || []) {
      const pattern = this.resolveClip(clip);
      if (pattern) {
        return pattern;
      }
    }
    return null;
  }

  private spanAt(laneIndex: number, clipIndex: number): number {
    const clip = this.arrangement.lanes[laneIndex]?.clips?.[clipIndex];
    if (!clip) {
      return 0;
    }
    if (isRest(clip)) {
      return restSpan(clip.bars, this.restTicks(laneIndex, clipIndex));
    }
    return clipSpan(this.resolveClip(clip), clip.loops);
  }

  private restTicks(laneIndex: number, clipIndex: number): number {
    const clips = this.arrangement.lanes[laneIndex]?.clips || [];
    const following = this.partTicks(clips, clipIndex + 1, clips.length, 1);
    if (following) {
      return following;
    }
    const previous = this.partTicks(clips, clipIndex - 1, -1, -1);
    return previous || 16;
  }

  private partTicks(clips: Clip[], start: number, end: number, step: number): number {
    for (let index = start; step > 0 ? index < end : index > end; index += step) {
      const clip = clips[index];
      if (!clip || isRest(clip)) {
        continue;
      }
      const pattern = this.resolveClip(clip);
      if (pattern?.ticksPerBar) {
        return pattern.ticksPerBar;
      }
    }
    return 0;
  }

  private showPlace(count: number) {
    const next = this.arrangement.lanes.map((_, index) => {
      const place = clipAt(this.spans(index), count);
      return place ? place.index : -1;
    });
    if (
      next.length === this.active.length &&
      next.every((value, index) => value === this.active[index])
    ) {
      return;
    }
    this.ngZone.run(() => {
      this.active = next;
    });
  }

  private partLabel(slot: Pattern, index: number, suffix: string): string {
    const title = (slot.title || '').trim();
    const name = title && title !== 'Part' ? title : `Part ${index + 1}`;
    return `${name}${suffix}`;
  }

  private buildLinkTree(): LinkNode[] {
    const byTitle = new Map<string, Ensemble[]>();
    for (const song of this.ensembleService.list || []) {
      if (!song?.key || !song.title || song.title.startsWith('_/')) {
        continue;
      }
      const parts = (song.patterns || []).filter((slot) => !isPatternRef(slot));
      if (!parts.length) {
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
      let node: LinkNode = { name: segments[0], children: [] };
      for (const name of segments) {
        const found = level.find((item) => item.name === name && item.children);
        node = found || { name, children: [] };
        if (!found) {
          level.push(node);
        }
        level = node.children || [];
      }
      const children = node.children || [];
      node.children = children;
      const parts: LinkNode[] = [];
      songs.forEach((song) => {
        const suffix = songs.length > 1 && song.owner ? ` (${song.owner})` : '';
        (song.patterns || []).forEach((slot, index) => {
          if (isPatternRef(slot) || !song.key) {
            return;
          }
          parts.push({
            name: this.partLabel(slot, index, suffix),
            song,
            index,
          });
        });
      });
      if (parts.length === 1 && !children.length) {
        node.song = parts[0].song;
        node.index = parts[0].index;
        node.children = undefined;
      } else {
        children.push(...parts);
      }
    }
    const sortNodes = (nodes: LinkNode[]) => {
      nodes.sort((a, b) => {
        const folder = (a.children ? 0 : 1) - (b.children ? 0 : 1);
        if (folder) {
          return folder;
        }
        return a.name.localeCompare(b.name, undefined, {
          sensitivity: 'base',
          numeric: true,
        });
      });
      nodes.forEach((item) => item.children && sortNodes(item.children));
    };
    sortNodes(root);
    return root;
  }
}
