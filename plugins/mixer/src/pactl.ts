// Playback streams ("sink inputs") through `pactl`, which talks to PulseAudio and to PipeWire's pipewire-pulse.
// pactl is always run with LC_ALL=C.UTF-8: in a locale with a decimal comma its JSON can contain `0,00` (invalid),
// and `subscribe` translates its messages.
// Privacy: media.name holds song and page titles; it is never read into the model or logged.

import { type ChildProcess, spawn } from 'node:child_process';
import { type RunOptions, type RunResult, isObject, run } from '@miwoli/deck-core';

export interface Stream {
  index: number;
  /** app name shown on the key; streams with the same label are one app */
  label: string;
  /** loudest channel, percent; can be above 100 */
  volume: number;
  muted: boolean;
  /** paused by the app */
  corked: boolean;
}

export type Runner = (file: string, args: readonly string[], options?: RunOptions) => Promise<RunResult>;

const TIMEOUT_MS = 3000;

export function pactlBinary(env: NodeJS.ProcessEnv = process.env): string {
  return env['OPENDECK_PACTL'] || 'pactl';
}

export function pactlEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...env, LC_ALL: 'C.UTF-8' };
}

// Names that describe a toolkit or audio library rather than the app.
const GENERIC_NAME = /^(chromium( input)?|electron|webrtc voiceengine|sdl application|audio stream.*|playback( stream)?|audiostream|java|python[\d.]*|wine.*|openal soft|fmod.*|pipewire-alsa.*|n\/a|unknown)$/i;
const GENERIC_BINARY = /^(electron\d*|wine.*|java|python[\d.]*|node|bwrap|chrome_crashpad.*)$/i;

function cleanBinary(binary: string): string {
  const base = binary.split(/[\\/]/).pop() ?? '';
  return base.replace(/\.(exe|bin)$/i, '').replace(/-(bin|wrapped)$/i, '').trim();
}

const capitalize = (s: string): string => (s === s.toLowerCase() && s.length > 3 ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** App name from stream properties, or null when the stream belongs to no app (loopbacks, effects). */
export function appLabel(props: Record<string, unknown>): string | null {
  // pactl 16 prints "(null)" for values with non-ASCII characters
  const str = (key: string): string => (typeof props[key] === 'string' && props[key] !== '(null)' ? props[key].trim() : '');
  // "ALSA plug-in [mpv]" and "PipeWire ALSA [mpv]": the app is in the brackets
  const name = (/^(?:ALSA plug-in|PipeWire ALSA) \[(.+)\]$/i.exec(str('application.name'))?.[1] ?? str('application.name')).replace(/\.exe$/i, '');
  const binary = cleanBinary(str('application.process.binary'));
  if (name && !GENERIC_NAME.test(name)) return capitalize(name);
  if (binary && !GENERIC_BINARY.test(binary)) return capitalize(binary);
  return capitalize(name || binary) || null;
}

function parseVolume(raw: unknown): number | null {
  if (!isObject(raw)) return null;
  let max: number | null = null;
  for (const channel of Object.values(raw)) {
    const text = isObject(channel) ? channel['value_percent'] : undefined;
    const percent = typeof text === 'string' ? Number.parseInt(text, 10) : Number.NaN;
    if (Number.isFinite(percent)) max = Math.max(max ?? 0, percent);
  }
  return max;
}

/** Parses `pactl -f json list sink-inputs`. Throws when the output is not a JSON array; skips malformed entries. */
export function parseSinkInputs(stdout: string): Stream[] {
  const json: unknown = JSON.parse(stdout.trim() === '' ? '[]' : stdout);
  if (!Array.isArray(json)) throw new Error('pactl: expected a JSON array of sink inputs');
  const streams: Stream[] = [];
  for (const e of json as unknown[]) {
    if (!isObject(e)) continue;
    const index = e['index'];
    const volume = parseVolume(e['volume']);
    const props = isObject(e['properties']) ? e['properties'] : {};
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || volume === null) continue;
    // notification sounds last a second and would only make the columns jump
    if (props['media.role'] === 'event') continue;
    const label = appLabel(props);
    if (label === null) continue;
    streams.push({ index, label, volume, muted: e['mute'] === true, corked: e['corked'] === true });
  }
  return streams;
}

export async function listStreams(runner: Runner = run): Promise<Stream[]> {
  const res = await runner(pactlBinary(), ['-f', 'json', 'list', 'sink-inputs'], { timeoutMs: TIMEOUT_MS, env: pactlEnv() });
  return parseSinkInputs(res.stdout);
}

export async function setVolume(index: number, percent: number, runner: Runner = run): Promise<void> {
  await runner(pactlBinary(), ['set-sink-input-volume', String(index), `${Math.round(percent)}%`], { timeoutMs: TIMEOUT_MS, env: pactlEnv() });
}

export async function setMute(index: number, muted: boolean, runner: Runner = run): Promise<void> {
  await runner(pactlBinary(), ['set-sink-input-mute', String(index), muted ? '1' : '0'], { timeoutMs: TIMEOUT_MS, env: pactlEnv() });
}

/**
 * `pactl subscribe` for as long as the mixer is visible. It runs until stopped, so it is the one child process without
 * a timeout (core's run() requires one and buffers all output). `onEnd` fires only when it ends by itself.
 */
export function subscribe(onChange: () => void, onEnd: (reason: string) => void): () => void {
  let stopped = false;
  const end = (reason: string): void => {
    if (stopped) return;
    stopped = true;
    onEnd(reason);
  };
  const child: ChildProcess = spawn(pactlBinary(), ['subscribe'], { shell: false, stdio: ['ignore', 'pipe', 'ignore'], env: pactlEnv() });
  let tail = '';
  child.stdout?.on('data', (data: Buffer) => {
    const lines = (tail + data.toString()).split('\n');
    tail = lines.pop() ?? '';
    if (!stopped && lines.some((l) => l.includes(' on sink-input '))) onChange();
  });
  child.once('error', (err) => end(err.message));
  child.once('exit', (code) => end(`exit code ${code}`));
  return () => {
    stopped = true;
    child.kill('SIGTERM');
  };
}
