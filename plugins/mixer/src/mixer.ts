// Mixer model: playback streams grouped into apps in a stable order, kept fresh while watched.
// Presses change the model at once and are then written with pactl; while an app has unwritten or in-flight changes,
// its values from pactl are ignored so the key does not jump back.

import type { Logger } from '@miwoli/deck-core';
import { type Runner, type Stream, listStreams, setMute, setVolume, subscribe } from './pactl.ts';

export interface App {
  /** lower-cased label */
  key: string;
  label: string;
  volume: number;
  muted: boolean;
  /** at least one stream is not paused */
  playing: boolean;
  indexes: number[];
}

/** Groups streams by app. The order of `previous` is kept and new apps are added at the end, so columns do not move. */
export function groupApps(streams: readonly Stream[], previous: readonly string[] = []): App[] {
  const apps = new Map<string, App>();
  for (const s of streams) {
    const key = s.label.toLowerCase();
    const app = apps.get(key);
    if (!app) {
      apps.set(key, { key, label: s.label, volume: s.volume, muted: s.muted, playing: !s.corked, indexes: [s.index] });
      continue;
    }
    app.volume = Math.max(app.volume, s.volume);
    app.muted &&= s.muted;
    app.playing ||= !s.corked;
    app.indexes.push(s.index);
  }
  const known = previous.flatMap((key) => apps.get(key) ?? []);
  const fresh = [...apps.values()].filter((a) => !previous.includes(a.key));
  return [...known, ...fresh];
}

/** Steps stay within 0-100 %. An app already boosted above 100 % elsewhere is never changed by "up", only lowered. */
export function stepVolume(volume: number, delta: number): number {
  return delta > 0 ? Math.max(volume, Math.min(100, volume + delta)) : Math.max(0, volume + delta);
}

interface Pending {
  volume?: number;
  muted?: boolean;
}

export interface MixerOptions {
  log: Logger;
  onChange: () => void;
  runner?: Runner;
  subscribe?: typeof subscribe;
  /** safety net next to `pactl subscribe` */
  pollMs?: number;
  /** keep a vanished app this long: players close and reopen their stream between tracks */
  lingerMs?: number;
}

const DEBOUNCE_MS = 120;
const RESUBSCRIBE_MS = 3000;

export class Mixer {
  apps: App[] = [];
  /** false = pactl or the sound server does not work */
  available = true;
  /** false until the first read after start() */
  ready = false;

  private readonly opts: MixerOptions;
  private readonly pollMs: number;
  private readonly lingerMs: number;
  private running = false;
  private order: string[] = [];
  private readonly lastSeen = new Map<string, number>();
  private readonly pending = new Map<string, Pending>();
  private readonly writing = new Set<string>();
  private stopSubscription: (() => void) | null = null;
  private resubscribeTimer: NodeJS.Timeout | null = null;
  private refreshTimer: NodeJS.Timeout | null = null;
  private refreshing = false;
  private refreshAgain = false;
  private summary = '';

  constructor(opts: MixerOptions) {
    this.opts = opts;
    this.pollMs = opts.pollMs ?? 5000;
    this.lingerMs = opts.lingerMs ?? 3000;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.ready = false;
    this.listen();
    void this.refresh();
  }

  stop(): void {
    this.running = false;
    this.stopSubscription?.();
    this.stopSubscription = null;
    if (this.resubscribeTimer) clearTimeout(this.resubscribeTimer);
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.resubscribeTimer = null;
    this.refreshTimer = null;
    this.lastSeen.clear();
  }

  find(key: string): App | undefined {
    return this.apps.find((a) => a.key === key);
  }

  step(key: string, delta: number): void {
    const app = this.find(key);
    if (!app) return;
    const volume = stepVolume(app.volume, delta);
    if (volume !== app.volume) this.change(app, { volume });
  }

  toggleMute(key: string): void {
    const app = this.find(key);
    if (app) this.change(app, { muted: !app.muted });
  }

  /** Every app on every page to 100 %; mute is left alone. */
  resetAll(): void {
    for (const app of this.apps) this.change(app, { volume: 100 });
  }

  private change(app: App, patch: Pending): void {
    Object.assign(app, patch);
    this.pending.set(app.key, { ...this.pending.get(app.key), ...patch });
    this.opts.onChange();
    void this.flush(app.key);
  }

  /** One writer per app; presses during a write collapse into the latest value. */
  private async flush(key: string): Promise<void> {
    if (this.writing.has(key)) return;
    this.writing.add(key);
    try {
      for (let next = this.pending.get(key); next; next = this.pending.get(key)) {
        this.pending.delete(key);
        const { volume, muted } = next;
        const jobs = (this.find(key)?.indexes ?? []).flatMap((i) => [
          ...(volume !== undefined ? [setVolume(i, volume, this.opts.runner)] : []),
          ...(muted !== undefined ? [setMute(i, muted, this.opts.runner)] : []),
        ]);
        for (const r of await Promise.allSettled(jobs)) {
          // usually a stream that ended meanwhile; the refresh below shows the real state
          if (r.status === 'rejected') this.opts.log.warn('changing a stream failed', r.reason);
        }
      }
    } finally {
      this.writing.delete(key);
      this.scheduleRefresh(DEBOUNCE_MS);
    }
  }

  private listen(): void {
    this.stopSubscription = (this.opts.subscribe ?? subscribe)(
      () => this.scheduleRefresh(DEBOUNCE_MS),
      (reason) => {
        this.stopSubscription = null;
        if (!this.running) return;
        this.opts.log.warn(`pactl subscribe ended (${reason}), retrying in ${RESUBSCRIBE_MS} ms`);
        this.resubscribeTimer = setTimeout(() => {
          this.resubscribeTimer = null;
          this.listen();
        }, RESUBSCRIBE_MS);
      },
    );
  }

  private nextRefreshAt = 0;

  /** Keeps the earliest requested refresh. */
  private scheduleRefresh(ms: number): void {
    if (!this.running) return;
    const at = Date.now() + ms;
    if (this.refreshTimer) {
      if (this.nextRefreshAt <= at) return;
      clearTimeout(this.refreshTimer);
    }
    this.nextRefreshAt = at;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      void this.refresh();
    }, ms);
  }

  private async refresh(): Promise<void> {
    if (this.refreshing) {
      this.refreshAgain = true;
      return;
    }
    this.refreshing = true;
    // an app changed or written at any time during this read may be reported with its old values
    const busy = new Set([...this.writing, ...this.pending.keys()]);
    const before = new Map(this.apps.map((a) => [a.key, `${a.volume}/${a.muted}`]));
    try {
      const streams = await listStreams(this.opts.runner);
      if (this.running) this.apply(streams, (a) => busy.has(a.key) || this.writing.has(a.key) || before.get(a.key) !== `${a.volume}/${a.muted}`);
      this.available = true;
    } catch (err) {
      if (this.available) this.opts.log.error('reading streams with pactl failed', err);
      this.available = false;
      this.apps = [];
    } finally {
      this.refreshing = false;
    }
    if (!this.running) return;
    this.ready = true;
    this.opts.onChange();
    this.scheduleRefresh(this.refreshAgain ? DEBOUNCE_MS : this.pollMs);
    this.refreshAgain = false;
  }

  private apply(streams: readonly Stream[], isStale: (app: App) => boolean): void {
    const now = Date.now();
    const old = new Map(this.apps.map((a) => [a.key, a]));
    const apps = groupApps(streams, this.order).map((app) => {
      this.lastSeen.set(app.key, now);
      const current = old.get(app.key);
      return current && isStale(current) ? { ...app, volume: current.volume, muted: current.muted } : app;
    });
    for (const app of this.apps) {
      if (apps.some((a) => a.key === app.key)) continue;
      const left = (this.lastSeen.get(app.key) ?? 0) + this.lingerMs - now;
      if (left <= 0) continue;
      apps.push({ ...app, playing: false, indexes: [] });
      this.scheduleRefresh(left + 10);
    }
    this.apps = apps.sort((a, b) => this.rank(a.key) - this.rank(b.key));
    this.order = this.apps.map((a) => a.key);

    const summary = this.apps.map((a) => a.label).join(', ');
    if (summary !== this.summary) this.opts.log.info(`apps: ${summary || 'none'}`);
    this.summary = summary;
  }

  /** Position in the previous order; new apps (not in it) go last, in the order pactl lists them. */
  private rank(key: string): number {
    const i = this.order.indexOf(key);
    return i < 0 ? this.order.length : i;
  }
}
