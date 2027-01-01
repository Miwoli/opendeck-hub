// What each key of a 5x3 deck does. Columns 0-3 are app strips (app, louder, quieter); column 4 is More, a free key
// for the Starter Pack "Switch Profile" that leads back, and Reset.

export const STRIPS = 4;

export type Role =
  | { kind: 'app' | 'up' | 'down'; strip: number }
  | { kind: 'more' }
  | { kind: 'reset' }
  | { kind: 'none' };

export function roleAt({ column, row }: { column: number; row: number }): Role {
  if (column >= 0 && column < STRIPS) {
    if (row === 0) return { kind: 'app', strip: column };
    if (row === 1) return { kind: 'up', strip: column };
    if (row === 2) return { kind: 'down', strip: column };
  }
  if (column === STRIPS && row === 0) return { kind: 'more' };
  if (column === STRIPS && row === 2) return { kind: 'reset' };
  return { kind: 'none' };
}

export const pageCount = (apps: number): number => Math.max(1, Math.ceil(apps / STRIPS));

/** Wraps in both directions. */
export const turnPage = (page: number, by: number, pages: number): number => (((page + by) % pages) + pages) % pages;
