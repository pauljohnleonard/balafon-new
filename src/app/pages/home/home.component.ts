import { Component, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import { UidService } from '../../services/uid.service';

import { UntilDestroy, untilDestroyed } from '@ngneat/until-destroy';

import { EnsembleService } from '../../services/ensemble.service';
import { Ensemble, isArrangement } from '../../model/model';
import { StorageService } from '../../services/storage.service';
import { MatSnackBar } from '@angular/material/snack-bar';
import { AuthService } from '../../services/auth.service';
import { ensembleFromOnsets } from '../../import-onsets';

@UntilDestroy()
@Component({
  standalone: false,
  selector: 'balafon-home',
  templateUrl: './home.component.html',
  styleUrls: ['./home.component.scss'],
})
export class HomeComponent {
  isArrangement = isArrangement;
  displayedColumns = ['title', 'owner', 'modified', 'save', 'more'];
  data: Array<any>;
  prefix;
  sortMode: 'name' | 'modified' =
    localStorage.getItem('balafon-project-sort') === 'modified'
      ? 'modified'
      : 'name';
  constructor(
    public router: Router,
    public route: ActivatedRoute,
    public uid: UidService,
    public ensembleService: EnsembleService,
    public storage: StorageService,
    public snack: MatSnackBar,
    public auth: AuthService
  ) {}

  async ngOnInit() {
    this.route.params.pipe(untilDestroyed(this)).subscribe((params) => {
      this.prefix = params['name'] || undefined;
      this.rebuild();
    });
  }

  top() {
    this.prefix = undefined;
    this.rebuild();
  }

  folderPrefix(): string {
    if (!this.prefix) {
      return '';
    }
    return this.prefix.replace(/\/$/, '') + '/';
  }

  crumbs(): string[] {
    const prefix = this.folderPrefix();
    if (!prefix) {
      return [];
    }
    return prefix.slice(0, -1).split('/');
  }

  openCrumb(index: number) {
    const path = this.crumbs().slice(0, index + 1).join('/');
    this.router.navigateByUrl(`/folder/${encodeURIComponent(path)}`);
  }

  levelName(item: any): string {
    const raw = typeof item === 'string' ? item : item.title || '';
    const prefix = this.folderPrefix();
    let rest = prefix && raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
    rest = rest.replace(/\/$/, '');
    if (!rest) {
      const parts = raw.replace(/\/$/, '').split('/');
      return parts[parts.length - 1] || raw;
    }
    const slash = rest.indexOf('/');
    return slash >= 0 ? rest.slice(0, slash) : rest;
  }

  async rebuild() {
    await this.ensembleService.ready$.toPromise();
    this.ensembleService.stop();
    const prefix = this.folderPrefix();
    const seen = new Set<string>();
    const rows = [];
    for (const item of this.catalog()) {
      const title = item.title || '';
      if (!title.startsWith(prefix)) {
        continue;
      }
      const rest = title.slice(prefix.length);
      if (!rest) {
        rows.push(item);
        continue;
      }
      const slash = rest.indexOf('/');
      if (slash >= 0) {
        const folder = prefix + rest.slice(0, slash) + '/';
        if (!seen.has(folder)) {
          seen.add(folder);
          rows.push(folder);
        }
      } else {
        rows.push(item);
      }
    }
    this.data = this.sorted(rows);
  }

  setSort(mode: 'name' | 'modified') {
    this.sortMode = mode;
    localStorage.setItem('balafon-project-sort', mode);
    this.rebuild();
  }

  label(item: any): string {
    return this.levelName(item);
  }

  modifiedLabel(item: any): string {
    const time = this.modified(item);
    if (!time) {
      return '';
    }
    return new Date(time).toLocaleDateString(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  }

  modified(item: any): number {
    if (typeof item === 'string') {
      let latest = 0;
      for (const song of this.catalog()) {
        if (song.title && song.title.startsWith(item)) {
          latest = Math.max(latest, this.modified(song));
        }
      }
      return latest;
    }
    const fromDoc = item.updatedAt ? new Date(item.updatedAt).getTime() : 0;
    const fromFile = item.key ? this.storage.modified.get(item.key) || 0 : 0;
    return Math.max(Number.isFinite(fromDoc) ? fromDoc : 0, fromFile);
  }

  sorted(rows: any[]): any[] {
    const copy = rows.slice();
    if (this.sortMode === 'modified') {
      copy.sort(
        (a, b) =>
          this.modified(b) - this.modified(a) ||
          this.label(a).localeCompare(this.label(b), undefined, {
            sensitivity: 'base',
          })
      );
    } else {
      copy.sort((a, b) =>
        this.label(a).localeCompare(this.label(b), undefined, {
          sensitivity: 'base',
        })
      );
    }
    return copy;
  }

  catalog() {
    return [
      ...(this.ensembleService.list || []),
      ...(this.ensembleService.arrangements || []),
    ];
  }

  addArrangement() {
    this.ensembleService.stop();
    this.ensembleService.ensemble = null;
    this.ensembleService.newArrangement();
    const folder = this.folderPrefix();
    if (folder) {
      this.ensembleService.arrangement.title = folder + 'Arrangement';
    }
    this.router.navigateByUrl('/arrangement');
  }

  addSong() {
    this.ensembleService.select(null);
    this.ensembleService.newEnsemble();
    const folder = this.folderPrefix();
    if (folder) {
      this.ensembleService.ensemble.title = folder + 'Song';
    }
    this.router.navigateByUrl(`/song/`);
  }

  importOnsets(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) {
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const payload = JSON.parse(String(reader.result));
        const ensemble = ensembleFromOnsets(payload, file.name);
        if (this.auth.user) {
          ensemble.owner = this.auth.user.displayName;
        }
        this.ensembleService.select(ensemble);
        this.router.navigateByUrl('/song/');
      } catch (err) {
        this.snack.open('Could not read that onset file', 'OK', {
          duration: 3000,
        });
      }
    };
    reader.readAsText(file);
  }

  select(item: any) {
    if (typeof item !== 'string') {
      if (isArrangement(item)) {
        this.ensembleService.stop();
        this.ensembleService.ensemble = null;
        this.ensembleService.arrangement = item;
        this.router.navigateByUrl(`/arrangement/${item.key}`);
        return;
      }
      this.ensembleService.select(item);
      this.router.navigateByUrl(`/song/${this.ensembleService.ensemble.key}`);
    } else {
      this.prefix = item;
      this.router.navigateByUrl(
        `/folder/${encodeURIComponent(item.substr(0, item.length - 1))}`
      );
      this.rebuild();
    }
  }

  async deleteItem($event, ensemble: Ensemble) {
    $event.stopPropagation();
    if (isArrangement(ensemble)) {
      await this.ensembleService.deleteArrangement(ensemble);
      this.rebuild();
      return;
    }
    await this.ensembleService.deleteItem(ensemble);
  }

  canShare(ensemble: Ensemble) {
    return !!ensemble && typeof ensemble !== 'string' && !ensemble.dirty && !!ensemble.title;
  }

  canDelete(ensemble: Ensemble) {
    return (
      !!ensemble &&
      typeof ensemble !== 'string' &&
      !ensemble.dirty &&
      !!ensemble.title &&
      this.auth.canControl(ensemble.owner)
    );
  }

  canSave(ensemble: Ensemble) {
    return (
      !!ensemble &&
      typeof ensemble !== 'string' &&
      !!ensemble.dirty &&
      !!ensemble.title &&
      this.auth.canControl(ensemble.owner)
    );
  }

  async saveItem($event, ensemble: Ensemble) {
    $event.stopPropagation();
    if (isArrangement(ensemble)) {
      await this.ensembleService.saveArrangement(ensemble);
      return;
    }
    await this.ensembleService.saveItem(ensemble);
  }

  shareLink($event, ensemble: Ensemble) {
    $event.stopPropagation();
    const selBox = document.createElement('textarea');
    selBox.style.position = 'fixed';
    selBox.style.left = '0';
    selBox.style.top = '0';
    selBox.style.opacity = '0';
    const path = isArrangement(ensemble) ? 'arrangement' : 'song';
    selBox.value = `https://balafonix.firebaseapp.com/${path}/${ensemble.key}`;
    document.body.appendChild(selBox);
    selBox.focus();
    selBox.select();
    document.execCommand('copy');
    document.body.removeChild(selBox);
    this.snack.open('Link has been copied to paste buffer', 'OK', {
      duration: 3000,
    });
  }
}
