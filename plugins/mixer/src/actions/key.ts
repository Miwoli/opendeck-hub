// com.miwoli.mixer.key - one action for every mixer key; its position decides what it does (layout.ts).
//   app      press = mute / unmute
//   + / -    press = one step, hold = keeps stepping
//   More     press = next page, hold >= 0.5 s = previous page
//   Reset    hold 1 s = every app to 100 %; a short press does nothing
// Streams are watched only while at least one key is visible.

import type { ActionHandler, InstanceEvent, Logger, OpenActionClient, TileSpec } from '@miwoli/deck-core';
import { type Role, STRIPS, pageCount, roleAt, turnPage } from '../layout.ts';
import { type App, Mixer, type MixerOptions } from '../mixer.ts';
import { STEP, appTile, keyImage, moreTile, noAudioTile, resetTile, silentTile, stepTile } from '../tiles.ts';

export const ACTION = 'com.miwoli.mixer.key';

const REPEAT_DELAY_MS = 400;
const REPEAT_MS = 150;
const PREVIOUS_HOLD_MS = 500;
const RESET_HOLD_MS = 1000;
/** Each frame is a setImage (= a profile write), so the progress is coarse. */
const RESET_FRAME_MS = 200;
const DONE_MS = 1200;

export interface KeyDeps {
  client: OpenActionClient;
  log: Logger;
  mixer?: Partial<MixerOptions>;
}

export function keyAction({ client, log, mixer: overrides }: KeyDeps): ActionHandler & { dispose(): void } {
  let page = 0;
  let reset: 'idle' | 'done' | { progress: number } = 'idle';
  let doneTimer: NodeJS.Timeout | null = null;
  /** running hold per pressed key: call to stop it, `held` = the hold action already ran */
  const presses = new Map<string, { stop: () => void; held: boolean }>();

  const mixer = new Mixer({ ...overrides, log, onChange: () => drawAll() });

  const appAt = (strip: number): App | undefined => mixer.apps[page * STRIPS + strip];

  function specFor(role: Role): TileSpec | null {
    if (!mixer.available) return role.kind === 'app' && role.strip === 0 ? noAudioTile : null;
    if (mixer.apps.length === 0) return role.kind === 'app' && role.strip === 0 ? silentTile : null;
    switch (role.kind) {
      case 'app': {
        const app = appAt(role.strip);
        return app ? appTile(app) : null;
      }
      case 'up':
      case 'down': {
        const app = appAt(role.strip);
        return app ? stepTile(role.kind, app.label) : null;
      }
      case 'more': {
        const pages = pageCount(mixer.apps.length);
        return pages > 1 ? moreTile(page, pages) : null;
      }
      case 'reset':
        return resetTile(reset);
      case 'none':
        return null;
    }
  }

  function drawAll(): void {
    if (!mixer.ready) return;
    page = Math.min(page, pageCount(mixer.apps.length) - 1);
    for (const v of client.visibleInstances(ACTION)) client.setImage(v.context, keyImage(specFor(roleAt(v.coordinates))));
  }

  function setReset(next: typeof reset): void {
    if (doneTimer) clearTimeout(doneTimer);
    doneTimer = null;
    reset = next;
    drawAll();
  }

  function turn(by: number): void {
    page = turnPage(page, by, pageCount(mixer.apps.length));
    drawAll();
  }

  function startPress(role: Role): { stop: () => void; held: boolean } {
    const press = { stop: (): void => {}, held: false };
    switch (role.kind) {
      case 'app': {
        const app = appAt(role.strip);
        if (app) mixer.toggleMute(app.key);
        break;
      }
      case 'up':
      case 'down': {
        // bound to the app under the finger: a hold must not move to another app when the columns change
        const key = appAt(role.strip)?.key;
        if (key === undefined) break;
        const delta = role.kind === 'up' ? STEP : -STEP;
        mixer.step(key, delta);
        let timer = setTimeout(function repeat() {
          mixer.step(key, delta);
          timer = setTimeout(repeat, REPEAT_MS);
        }, REPEAT_DELAY_MS);
        press.stop = () => clearTimeout(timer);
        break;
      }
      case 'more': {
        const timer = setTimeout(() => {
          press.held = true;
          turn(-1);
        }, PREVIOUS_HOLD_MS);
        press.stop = () => clearTimeout(timer);
        break;
      }
      case 'reset': {
        if (mixer.apps.length === 0) break;
        const startedAt = Date.now();
        setReset({ progress: 0 });
        const timer = setInterval(() => {
          const progress = (Date.now() - startedAt) / RESET_HOLD_MS;
          if (progress < 1) return setReset({ progress });
          clearInterval(timer);
          press.held = true;
          log.info('reset: all apps to 100%');
          mixer.resetAll();
          setReset('done');
          doneTimer = setTimeout(() => setReset('idle'), DONE_MS);
        }, RESET_FRAME_MS);
        press.stop = () => {
          clearInterval(timer);
          if (!press.held) setReset('idle');
        };
        break;
      }
      case 'none':
        break;
    }
    return press;
  }

  function endPress(context: string): { held: boolean } | undefined {
    const press = presses.get(context);
    presses.delete(context);
    press?.stop();
    return press;
  }

  const roleOf = (ev: InstanceEvent): Role => (ev.payload.isInMultiAction ? { kind: 'none' } : roleAt(ev.payload.coordinates));

  function stop(): void {
    for (const context of [...presses.keys()]) endPress(context);
    if (doneTimer) clearTimeout(doneTimer);
    doneTimer = null;
    reset = 'idle';
    mixer.stop();
  }

  return {
    uuid: ACTION,
    willAppear: () => {
      if (client.visibleInstances(ACTION).length === 1) page = 0;
      mixer.start();
      drawAll();
    },
    willDisappear: (ev) => {
      endPress(ev.context);
      if (client.visibleInstances(ACTION).length === 0) stop();
    },
    keyDown: (ev) => {
      endPress(ev.context);
      presses.set(ev.context, startPress(roleOf(ev)));
    },
    keyUp: (ev) => {
      const press = endPress(ev.context);
      if (press && !press.held && roleOf(ev).kind === 'more') turn(1);
    },
    dispose: stop,
  };
}
