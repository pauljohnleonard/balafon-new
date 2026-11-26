import { Injectable, NgZone } from '@angular/core';
import { Arrangement, Ensemble, isPatternRef } from '../model/model';
import { StorageService } from './storage.service';
import { UidService } from './uid.service';
import { BehaviorSubject, AsyncSubject, Subject } from 'rxjs';
import { BalafonService } from './balafon.service';
import { AuthService } from './auth.service';
import { MatSnackBar } from '@angular/material/snack-bar';
import { Instrument } from '../instrument/instrument';

const metroLookup = { X: 0, x: 1, '.': null, o: 2 };

@Injectable({
  providedIn: 'root',
})
export class EnsembleService {
  list: Ensemble[];
  arrangements: Arrangement[] = [];
  arrangement: Arrangement;
  ensemble: Ensemble;
  ticker$ = new BehaviorSubject<any>(null);
  playing: any;
  count = null;
  paused = false;
  tickNext = 0;
  ready$ = new AsyncSubject<boolean>();
  instrument: Instrument;

  //   subject: BehaviorSubject<TransportService>;

  constructor(
    public storage: StorageService,
    public uuid: UidService,
    public balafonService: BalafonService,
    public auth: AuthService,
    public snack: MatSnackBar,
    public ngZone: NgZone
  ) {
    this.reload();

    window.onbeforeunload = (event) => {
      //   alert(' Before leave');

      const unsaved =
        this.list.find((e) => e.dirty) ||
        (this.arrangements || []).find((item) => item.dirty);
      if (!unsaved) {
        return null;
      }

      const message = 'Unsaved data!  Are you sure you want to lose this?';
      if (typeof event === 'undefined') {
        event = window.event;
      }
      if (event) {
        event.returnValue = message;
      }
      return message;
    };

    this.ticker$.subscribe((x) => {
      if (this.count < 0) {
        const pre = this.ensemble.countIn.length + this.count;
        const pulse = this.ensemble.countIn.charAt(pre);
        const note = metroLookup[pulse];

        if (note !== null && note !== undefined) {
          this.instrument.play(note);
        }
      }
    });
  }

  async reload() {
    // TODO check for unsaved
    this.list = await this.storage.list();
    this.arrangements = this.storage.arrangements || [];
    this.ready$.next(true);
    this.ready$.complete();
    this.loadMetro();
  }

  touchList() {
    this.list = this.list.slice();
  }

  async loadEnsemble(key: any) {
    await this.ready$.toPromise();
    this.ensemble = this.list.find((e) => e.key === key);
    if (!this.ensemble) {
      this.snack.open(` Unable to find ensemble with key ${key}`);
    }
  }

  select(ensemble: Ensemble) {
    this.ensemble = ensemble;
    if (!this.ensemble) {
      return;
    }

    const exists = this.list.find((e) => e === ensemble);
    if (!exists) {
      this.list.push(ensemble);
      this.touchList();
    }
  }

  newEnsemble() {
    this.ensemble = Ensemble.create();
    if (this.auth.user) {
      this.ensemble.owner = this.auth.user.displayName;
    }
    this.list.push(this.ensemble);
    this.touchList();
  }

  newArrangement() {
    this.arrangement = Arrangement.create();
    if (this.auth.user) {
      this.arrangement.owner = this.auth.user.displayName;
    }
    this.arrangements.push(this.arrangement);
    this.arrangements = this.arrangements.slice();
  }

  async deleteArrangement(element: Arrangement) {
    if (!this.auth.user) {
      this.snack.open('Log in to save to Firebase', 'OK', { duration: 3000 });
      return;
    }
    if (!this.auth.canControl(element.owner)) {
      this.snack.open('You cannot change that arrangement', 'OK', { duration: 3000 });
      return;
    }
    element.title = `_/${element.title}`;
    await this.saveArrangement(element);
    this.arrangements = this.arrangements.slice();
  }

  async saveArrangement(arrangement?: Arrangement): Promise<boolean> {
    arrangement = arrangement || this.arrangement;
    if (!this.auth.user) {
      this.snack.open('Log in to save to Firebase', 'OK', { duration: 3000 });
      return false;
    }
    if (!this.auth.canControl(arrangement.owner)) {
      this.snack.open('You cannot change that arrangement', 'OK', { duration: 3000 });
      return false;
    }
    if (!arrangement.key) {
      arrangement.key = this.uuid.generatePushID();
    }
    const existing = this.storage.itemMap[arrangement.key];
    const path =
      existing?.fullPath || `${this.auth.user.uid}/${arrangement.key}.json`;
    if (!arrangement.owner || !this.auth.isSuperUser) {
      arrangement.owner = this.auth.user.displayName;
    }
    arrangement.dirty = false;
    arrangement.updatedAt = new Date();
    await this.storage.upload(arrangement, path);
    return true;
  }

  async deleteItem(element: Ensemble) {
    if (!this.auth.user) {
      this.snack.open('Log in to save to Firebase', 'OK', { duration: 3000 });
      return;
    }
    if (!this.auth.canControl(element.owner)) {
      this.snack.open('You cannot change that song', 'OK', { duration: 3000 });
      return;
    }
    const ii = this.list.indexOf(element);

    element.title = `_/${element.title}`;
    await this.saveItem(element);
    this.touchList();
  }

  async saveItem(ensemble?: Ensemble): Promise<boolean> {
    ensemble = ensemble || this.ensemble;
    if (!this.auth.user) {
      this.snack.open('Log in to save to Firebase', 'OK', { duration: 3000 });
      return false;
    }
    if (!this.auth.canControl(ensemble.owner)) {
      this.snack.open('You cannot change that song', 'OK', { duration: 3000 });
      return false;
    }
    if (!ensemble.key) {
      ensemble.key = this.uuid.generatePushID();
    }
    for (const slot of ensemble.patterns || []) {
      if (!isPatternRef(slot) && !slot.key) {
        slot.key = this.uuid.generatePushID();
      }
    }
    const userId = this.auth.user.uid;
    const existing = this.storage.itemMap[ensemble.key];
    const path = existing?.fullPath || `${userId}/${ensemble.key}.json`;
    if (!ensemble.owner || !this.auth.isSuperUser) {
      ensemble.owner = this.auth.user.displayName;
    }
    ensemble.dirty = false;
    ensemble.updatedAt = new Date();
    await this.storage.upload(ensemble, path);
    return true;
  }

  stop() {
    this.playing = false;
  }

  play() {
    if (this.playing) {
      this.playing = false;
    } else {
      this.balafonService.nudge();
      this.playing = true;

      this.count = -(this.ensemble.countIn.length + 2);

      this.tickNext = this.balafonService.audioContext.currentTime;
      this.ngZone.runOutsideAngular(() => this.tick());
      //   this.tick();
    }
  }

  async loadMetro() {
    this.instrument = await this.balafonService.findInstrument('Metro');
    this.instrument.setPan(0);
    this.instrument.setVolume(0.8);
  }

  tick() {
    this.ticker$.next(this);

    this.count++;

    const now = this.balafonService.audioContext.currentTime;

    this.tickNext = this.tickNext + 60.0 / this.ensemble.bpm / this.ensemble.ticksPerBeat;

    const wait = 1000 * (this.tickNext - now);

    if (this.playing) {
      setTimeout(() => this.tick(), wait);
    }
  }
}
