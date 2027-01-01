#!/usr/bin/env node
// Stand-in for pactl: sink inputs live in $FAKE_PACTL (JSON: { "<index>": {...} }), calls are appended to $FAKE_PACTL_LOG.
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from 'node:fs';

const file = process.env.FAKE_PACTL;
const args = process.argv.slice(2);
const read = () => JSON.parse(readFileSync(file, 'utf8'));
appendFileSync(process.env.FAKE_PACTL_LOG, `${JSON.stringify(args)}\n`);

if (args[0] === 'subscribe') {
  let last = statSync(file).mtimeMs;
  setInterval(() => {
    const now = statSync(file).mtimeMs;
    if (now !== last) console.log("Event 'change' on sink-input #1");
    last = now;
  }, 30);
} else if (args.join(' ') === '-f json list sink-inputs') {
  const state = read();
  if (state.broken) {
    console.error('Connection failure: Connection refused');
    process.exit(1);
  }
  console.log(JSON.stringify(Object.entries(state).map(([index, s]) => ({
    index: Number(index), corked: s.corked ?? false, mute: s.mute ?? false,
    volume: { 'front-left': { value_percent: `${s.volume}%` }, 'front-right': { value_percent: `${s.volume}%` } },
    properties: { 'application.name': s.name, 'media.name': 'Secret title' },
  }))));
} else {
  // the plugin changes several streams at once; like the real server, no change may get lost
  const lock = `${file}.lock`;
  for (let locked = false; !locked; ) {
    try {
      mkdirSync(lock);
      locked = true;
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  process.on('exit', () => rmdirSync(lock));
  const state = read();
  const s = state[args[1]];
  if (!s) {
    console.error('Failure: No such entity');
    process.exit(1);
  }
  if (args[0] === 'set-sink-input-volume') s.volume = Number.parseInt(args[2], 10);
  if (args[0] === 'set-sink-input-mute') s.mute = args[2] === '1';
  writeFileSync(`${file}.${process.pid}`, JSON.stringify(state));
  renameSync(`${file}.${process.pid}`, file);
}
