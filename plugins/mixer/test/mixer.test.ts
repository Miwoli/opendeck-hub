import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type RunResult, silentLogger } from '@miwoli/deck-core';
import { pageCount, roleAt, turnPage } from '../src/layout.ts';
import { Mixer, groupApps, stepVolume } from '../src/mixer.ts';
import { type Stream, appLabel, pactlEnv, parseSinkInputs } from '../src/pactl.ts';
import { appTile, resetTile } from '../src/tiles.ts';

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const stream = (index: number, label: string, volume = 50, extra: Partial<Stream> = {}): Stream => ({ index, label, volume, muted: false, corked: false, ...extra });

describe('pactl parsing', () => {
  const entry = (props: object, extra: object = {}): object => ({
    index: 7, corked: false, mute: false,
    volume: { 'front-left': { value_percent: '40%' }, 'front-right': { value_percent: '60%' } },
    properties: props, ...extra,
  });

  it('reads streams, takes the loudest channel, skips malformed and event streams', () => {
    const out = parseSinkInputs(JSON.stringify([
      entry({ 'application.name': 'Spotify' }, { corked: true, mute: true }),
      entry({ 'application.name': 'Plasma', 'media.role': 'event' }),
      entry({ 'application.name': 'NoVolume' }, { volume: {} }),
      entry({ 'application.name': 'BadIndex' }, { index: '7' }),
      entry({ 'media.name': 'loopback' }),
      null,
    ]));
    assert.deepEqual(out, [{ index: 7, label: 'Spotify', volume: 60, muted: true, corked: true }]);
    assert.deepEqual(parseSinkInputs(''), []);
    assert.throws(() => parseSinkInputs('{}'));
  });

  it('app names', () => {
    const label = (name: string, binary = ''): string | null => appLabel({ 'application.name': name, 'application.process.binary': binary });
    assert.equal(label('vesktop', 'vesktop'), 'Vesktop');
    assert.equal(label('WEBRTC VoiceEngine', 'vesktop.bin'), 'Vesktop');
    assert.equal(label('Chromium', 'spotify'), 'Spotify');
    assert.equal(label('ALSA plug-in [mpv]', 'mpv'), 'mpv');
    assert.equal(label('eldenring.exe', 'wine64-preloader'), 'Eldenring');
    assert.equal(label('audio stream #1', 'Game.exe'), 'Game');
    assert.equal(label('Chromium', 'electron38'), 'Chromium', 'a generic name is better than none');
    assert.equal(label('(null)', 'gra'), 'gra', 'pactl 16 cannot print non-ASCII names');
    assert.equal(label('', ''), null);
  });

  it('forces a locale with a decimal point', () => {
    assert.equal(pactlEnv({ LC_ALL: 'pl_PL.UTF-8', HOME: '/h' })['LC_ALL'], 'C.UTF-8');
  });
});

describe('model', () => {
  it('groups streams of one app', () => {
    const [app, ...rest] = groupApps([stream(1, 'Firefox', 30, { muted: true, corked: true }), stream(2, 'firefox', 80)]);
    assert.deepEqual(app, { key: 'firefox', label: 'Firefox', volume: 80, muted: false, playing: true, indexes: [1, 2] });
    assert.equal(rest.length, 0);
  });

  it('keeps the order and appends new apps', () => {
    const keys = groupApps([stream(1, 'New'), stream(2, 'A'), stream(3, 'B')], ['b', 'gone', 'a']).map((a) => a.key);
    assert.deepEqual(keys, ['b', 'a', 'new']);
  });

  it('steps', () => {
    assert.deepEqual([stepVolume(50, 5), stepVolume(98, 5), stepVolume(3, -5)], [55, 100, 0]);
    assert.deepEqual([stepVolume(130, 5), stepVolume(130, -5)], [130, 125], 'boosted apps are never cut by "up"');
  });

  it('layout and paging', () => {
    assert.deepEqual(roleAt({ column: 2, row: 1 }), { kind: 'up', strip: 2 });
    assert.deepEqual(roleAt({ column: 4, row: 1 }), { kind: 'none' });
    assert.deepEqual(roleAt({ column: 4, row: 2 }), { kind: 'reset' });
    assert.deepEqual(roleAt({ column: -1, row: -1 }), { kind: 'none' });
    assert.deepEqual([0, 4, 5, 9].map(pageCount), [1, 1, 2, 3]);
    assert.deepEqual([turnPage(2, 1, 3), turnPage(0, -1, 3)], [0, 2]);
  });

  it('tiles', () => {
    const app = { label: 'X', volume: 40, muted: false, playing: true };
    assert.equal(appTile(app).status, 'Playing');
    assert.equal(appTile({ ...app, playing: false }).status, 'Paused');
    assert.equal(appTile({ ...app, playing: false, muted: true }).status, 'Muted');
    assert.deepEqual(resetTile({ progress: 0.4 }), { template: 'icon', glyph: 'reset', name: 'Reset', status: 'hold: 100%', holdProgress: 0.4, holdTone: 'warn' });
  });
});

describe('Mixer', () => {
  const setup = (volumes: Record<number, { name: string; volume: number }>, delayMs = 0) => {
    const calls: string[] = [];
    const runner = async (_file: string, args: readonly string[]): Promise<RunResult> => {
      const list = JSON.stringify(Object.entries(volumes).map(([index, s]) => ({
        index: Number(index), corked: false, mute: false, volume: { mono: { value_percent: `${s.volume}%` } }, properties: { 'application.name': s.name },
      })));
      await wait(delayMs);
      if (args[0] === 'set-sink-input-volume') {
        calls.push(args.slice(1).join(' '));
        const s = volumes[Number(args[1])];
        if (s) s.volume = Number.parseInt(args[2] ?? '', 10);
      }
      return { stdout: list, stderr: '', code: 0 };
    };
    const seen: number[] = [];
    const mixer: Mixer = new Mixer({ log: silentLogger, runner, subscribe: () => () => {}, pollMs: 40, lingerMs: 150, onChange: () => seen.push(mixer.apps[0]?.volume ?? -1) });
    return { mixer, calls, seen };
  };

  it('collapses quick presses and never jumps back while writing', async () => {
    const { mixer, calls, seen } = setup({ 1: { name: 'A', volume: 50 } }, 30);
    mixer.start();
    await wait(80);
    for (let i = 0; i < 6; i++) {
      mixer.step('a', 5);
      await wait(8);
    }
    await wait(400);
    mixer.stop();
    assert.equal(mixer.apps[0]?.volume, 80);
    assert.ok(calls.length < 6, `collapsed: ${calls.join(', ')}`);
    assert.equal(calls.at(-1), '1 80%');
    const volumes = seen.filter((v) => v >= 0);
    assert.deepEqual(volumes, [...volumes].sort((a, b) => a - b), 'only rising');
  });

  it('a vanished app lingers, then goes; its place is kept when it returns in time', async () => {
    const volumes: Record<number, { name: string; volume: number }> = { 1: { name: 'A', volume: 50 }, 2: { name: 'B', volume: 50 } };
    const { mixer } = setup(volumes);
    mixer.start();
    await wait(30);
    delete volumes[1];
    await wait(80);
    assert.deepEqual(mixer.apps.map((a) => [a.key, a.playing]), [['a', false], ['b', true]]);
    volumes[9] = { name: 'A', volume: 50 };
    await wait(80);
    assert.deepEqual(mixer.apps.map((a) => [a.key, a.playing]), [['a', true], ['b', true]]);
    delete volumes[9];
    await wait(350);
    mixer.stop();
    assert.deepEqual(mixer.apps.map((a) => a.key), ['b']);
  });
});
