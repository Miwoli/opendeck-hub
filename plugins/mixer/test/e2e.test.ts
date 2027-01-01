// Built bundle against a fake OpenDeck and a fake pactl.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type WebSocket, WebSocketServer } from 'ws';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundle = path.join(root, 'com.miwoli.mixer.sdPlugin', 'bin', 'plugin.cjs');
const dir = mkdtempSync(path.join(tmpdir(), 'mixer-e2e-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Retries the assertions until they hold, so a slow machine does not fail the test. */
async function eventually(check: () => void, timeoutMs = 8000): Promise<void> {
  for (const end = Date.now() + timeoutMs; ; await wait(25)) {
    try {
      return check();
    } catch (err) {
      if (Date.now() > end) throw err;
    }
  }
}

it('strips, steps, hold, mute, pages, reset and cleanup', { skip: !existsSync(bundle) && 'run the build first', timeout: 60_000 }, async () => {
  const statePath = path.join(dir, 'pactl.json');
  const logPath = path.join(dir, 'calls.log');
  type FakeStream = { name: string; volume: number; mute?: boolean; corked?: boolean };
  const write = (state: object): void => writeFileSync(statePath, JSON.stringify(state));
  const state = (): Record<string, FakeStream> => JSON.parse(readFileSync(statePath, 'utf8')) as Record<string, FakeStream>;
  const calls = (): string[] => readFileSync(logPath, 'utf8').split('\n').filter(Boolean);
  writeFileSync(logPath, '');
  write({
    1: { name: 'Spotify', volume: 65 }, 2: { name: 'Firefox', volume: 40 }, 3: { name: 'Firefox', volume: 30 }, 4: { name: 'vesktop', volume: 80 },
    5: { name: 'Game', volume: 55, mute: true }, 6: { name: 'mpv', volume: 90, corked: true },
  });

  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((r) => wss.once('listening', () => r()));
  const images = new Map<string, string>();
  let deck: WebSocket | undefined;
  wss.on('connection', (ws) => {
    deck = ws;
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString()) as { event: string; context?: string; payload?: { image?: string } };
      if (m.event === 'setImage' && m.context && m.payload?.image) images.set(m.context, Buffer.from(m.payload.image.split(',')[1] ?? '', 'base64').toString('utf8'));
    });
  });
  const send = (event: string, column: number, row: number): void => {
    deck?.send(JSON.stringify({ event, action: 'com.miwoli.mixer.key', context: `${column}.${row}`, device: 'sd', payload: { settings: {}, coordinates: { row, column }, controller: 'Keypad', state: 0, isInMultiAction: false } }));
  };
  const press = async (column: number, row: number, ms = 20): Promise<void> => {
    send('keyDown', column, row);
    await wait(ms);
    send('keyUp', column, row);
  };
  const text = (column: number, row: number): string => [...(images.get(`${column}.${row}`) ?? '').matchAll(/<text[^>]*>(.*?)<\/text>/g)].map((m) => m[1]).join(' / ');
  const each = (event: string): void => {
    for (let row = 0; row < 3; row++) for (let column = 0; column < 5; column++) if (column !== 4 || row !== 1) send(event, column, row);
  };

  let stdout = '';
  const child = spawn(process.execPath, [bundle, '-port', String((wss.address() as AddressInfo).port), '-pluginUUID', 'com.miwoli.mixer.sdPlugin', '-registerEvent', 'registerPlugin', '-info', '{}'], {
    env: { ...process.env, OPENDECK_PACTL: path.join(root, 'test', 'fake-pactl.mjs'), FAKE_PACTL: statePath, FAKE_PACTL_LOG: logPath },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
  try {
    await eventually(() => assert.ok(stdout.includes('connected to OpenDeck')));
    assert.deepEqual(calls(), [], 'nothing runs before the mixer is shown');
    each('willAppear');
    await eventually(() => {
      assert.deepEqual([0, 1, 2, 3].map((c) => text(c, 0)), ['65% / Spotify / Playing', '40% / Firefox / Playing', '80% / Vesktop / Playing', '55% / Game / Muted']);
      assert.deepEqual([text(0, 1), text(0, 2), text(4, 0), text(4, 2)], ['+5% / Spotify', '\u22125% / Spotify', 'More / 1 / 2', 'Reset / hold: 100%']);
    });

    await press(0, 1);
    await press(1, 2);
    await eventually(() => {
      assert.equal(text(0, 0), '70% / Spotify / Playing');
      assert.deepEqual([state()['1']?.volume, state()['2']?.volume, state()['3']?.volume], [70, 35, 35], 'all streams of an app follow');
    });

    await press(2, 2, 900);
    await wait(1000);
    const held = state()['4']?.volume ?? 0;
    assert.ok(held <= 70, `hold keeps stepping: ${held}`);
    await wait(600);
    assert.equal(state()['4']?.volume, held, 'and stops on release');

    await press(3, 0);
    await eventually(() => {
      assert.equal(text(3, 0), '55% / Game / Playing');
      assert.equal(state()['5']?.mute, false);
    });

    await press(4, 0);
    await eventually(() => assert.deepEqual([text(0, 0), text(1, 0), text(1, 1), text(4, 0)], ['90% / mpv / Paused', '', '', 'More / 2 / 2']));
    await press(4, 0, 900);
    await wait(300);
    await eventually(() => assert.equal(text(4, 0), 'More / 1 / 2', 'hold = back, without also going forward'));

    await press(4, 2, 300);
    await wait(300);
    assert.equal(state()['1']?.volume, 70, 'a short press on Reset changes nothing');
    send('keyDown', 4, 2);
    await eventually(() => assert.ok(images.get('4.2')?.includes('fill="#FFB547" fill-opacity=".3"'), 'progress shown'));
    await eventually(() => assert.deepEqual(Object.values(state()).map((s) => s.volume), [100, 100, 100, 100, 100, 100], 'every page'));
    send('keyUp', 4, 2);
    await wait(300);

    write({ 1: { name: 'Spotify', volume: 20 } });
    await eventually(() => assert.equal(text(0, 0), '20% / Spotify / Playing', 'outside changes show up'));
    write({ broken: true });
    await eventually(() => assert.equal(text(0, 0), '! / No audio / See log'));
    write({});
    await eventually(() => assert.equal(text(0, 0), 'No apps / Silent'), 12_000);

    each('willDisappear');
    await wait(600);
    const before = calls().length;
    write({ 1: { name: 'Spotify', volume: 30 } });
    await wait(1000);
    assert.equal(calls().length, before, 'hidden = idle');
    assert.ok(!stdout.includes('Secret title'), 'titles never logged');
  } finally {
    child.kill('SIGTERM');
    wss.close();
  }
});
