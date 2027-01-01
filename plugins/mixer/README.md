# Mixer

<a href="https://github.com/Miwoli/opendeck-hub/releases?q=mixer&expanded=true"><img alt="release" src="https://img.shields.io/github/v/release/Miwoli/opendeck-hub?filter=mixer-v*&label=release&color=FFB547"></a>
<a href="https://github.com/Miwoli/opendeck-hub/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Miwoli/opendeck-hub/ci.yml?branch=main&label=CI&logo=githubactions&logoColor=white"></a>
<img alt="Platform: Linux" src="https://img.shields.io/badge/platform-Linux-FCC624?logo=linux&logoColor=black">
<a href="../../LICENSE"><img alt="License" src="https://img.shields.io/github/license/Miwoli/opendeck-hub"></a>

Per-app volume on the whole deck: every program that plays sound gets a column with its volume, louder and quieter keys,
so you can turn a game down under your music without leaving it.

<img src="../../docs/images/mixer.png" width="392" alt="Mixer tiles: an app playing at 65%, a muted app, a paused app, the louder key and the reset key">

`com.miwoli.mixer` · part of [opendeck-hub](../../README.md)

## Actions

One action, `com.miwoli.mixer.key` ("Mixer key"), goes on 14 keys; its position decides what each key does:

| | Columns 1-4 (one app each) | Column 5 |
|---|---|---|
| Row 1 | Volume and state. Press = mute / unmute | **More**: press = next page, hold 0.5 s = previous page. Shown only with more than 4 apps |
| Row 2 | **+5%**, hold = keeps going | free for the way back (see Setup) |
| Row 3 | **−5%**, hold = keeps going | **Reset**: hold 1 s = every app to 100% (all pages; muted apps stay muted). A short press does nothing |

## Install

Download `com.miwoli.mixer.sdPlugin-<version>.streamDeckPlugin` from the
[latest Mixer release](https://github.com/Miwoli/opendeck-hub/releases?q=mixer&expanded=true) and follow the
[install steps](../../README.md#install). Needs `pactl` (package `libpulse` on Arch, `pulseaudio-utils` on Debian / Ubuntu) and
PulseAudio or PipeWire with `pipewire-pulse`. The action is in the "Mixer" category.

## Setup

1. In OpenDeck create a profile, for example `Mixer`.
2. Put **Mixer → Mixer key** on every key except the middle one in the last column (place it once, then copy and paste).
3. On that free key (column 5, row 2) put **OpenDeck → Switch Profile** back to the profile you come from. Plugins cannot switch
   profiles, so this key always leads to the one profile chosen here.
4. On that profile add **OpenDeck → Switch Profile** to `Mixer`.

## How it works

- Streams come from `pactl -f json list sink-inputs`; `pactl subscribe` reports changes, with a re-read every 5 s as a safety
  net. Both run only while the mixer is visible.
- **One column per app:** streams with the same app name (browser tabs, Discord voice and notifications) are changed together;
  the column shows the loudest. Generic names such as "Chromium" or "WEBRTC VoiceEngine" are replaced by the program name.
- **Order:** apps keep their column and new ones are added at the end. An app that stops stays for 3 s, because players reopen
  their stream between tracks. Short notification sounds are hidden.
- **Range:** 0-100%. An app boosted above 100% elsewhere shows its real value and can only be lowered.
- Only running streams are listed: an app that is open but has not played anything does not appear.

## Security and secrets

- **Secrets:** none. **Network:** none. **Access needed:** the user's sound server through `pactl`; no root.
- **Logs:** app names only, never song or page titles.

## Troubleshooting

- **Logs:** `~/.local/share/opendeck/logs/plugins/com.miwoli.mixer.sdPlugin.log` (`apps: Spotify, Firefox, …`).
- **"No audio":** `pactl` is missing or cannot reach the sound server. Check `pactl info` in a terminal.
- **A program has an odd name:** see `application.name` in `pactl list sink-inputs`. pactl 16 cannot print non-ASCII names in
  JSON; the program name is used instead.

## Development

```bash
npm test -w plugins/mixer             # build + tests (parser, model, e2e against a fake pactl) + bundle smoke test
npm run install-plugin -w plugins/mixer
npm run pack -w plugins/mixer
```
