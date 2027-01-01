// Mixer tiles, built from the shared templates.

import { type TileSpec, type ValueTileSpec, color, errorTile, svgToDataUri, tileImage } from '@miwoli/deck-core';
import type { App } from './mixer.ts';

export const STEP = 5;

export function appTile(app: Pick<App, 'label' | 'volume' | 'muted' | 'playing'>): ValueTileSpec {
  const base = {
    template: 'value',
    value: `${app.volume}%`,
    name: app.label,
    ...(app.playing ? {} : { valueColor: color.label }),
  } as const;
  const fraction = app.volume / 100;
  if (app.muted) return { ...base, tone: 'alert', status: 'Muted', bar: { fraction, color: color.alert } };
  if (!app.playing) return { ...base, status: 'Paused', statusTone: 'dim', bar: { fraction, color: color.label } };
  return { ...base, status: 'Playing', statusTone: 'ok', bar: { fraction, color: color.mint } };
}

export function stepTile(direction: 'up' | 'down', label: string): TileSpec {
  return direction === 'up'
    ? { template: 'icon', glyph: 'plus', name: `+${STEP}%`, status: label }
    : { template: 'icon', glyph: 'minus', name: `\u2212${STEP}%`, status: label };
}

export function moreTile(page: number, pages: number): TileSpec {
  return { template: 'icon', tone: 'nav', glyph: 'next', name: 'More', status: `${page + 1} / ${pages}` };
}

export function resetTile(state: 'idle' | 'done' | { progress: number }): TileSpec {
  if (state === 'done') return { template: 'icon', tone: 'success', glyph: 'check', name: 'Reset', status: 'All 100%' };
  const idle = { template: 'icon', glyph: 'reset', name: 'Reset', status: 'hold: 100%' } as const;
  return state === 'idle' ? idle : { ...idle, holdProgress: state.progress, holdTone: 'warn' };
}

export const silentTile: TileSpec = { template: 'icon', tone: 'idle', glyph: 'sliders', name: 'No apps', status: 'Silent' };
export const noAudioTile: TileSpec = errorTile({ name: 'No audio', status: 'See log' });

const BLANK = svgToDataUri('<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 72 72"><rect width="72" height="72" fill="#000"/></svg>');

/** null = an unused key: plain black. */
export const keyImage = (spec: TileSpec | null): string => (spec ? tileImage(spec) : BLANK);
