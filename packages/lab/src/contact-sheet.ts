import { createCanvas, type Canvas } from 'canvas';
import type { ParamDef } from '@takazudo/zudo-patterns-sdk';
import type { LoadedPattern } from './load-pattern.ts';
import { isGranularityParam } from './granularity.ts';
import { DARK, LIGHT, ONE_HUE_PALETTES, SHEET_PALETTES, TWO_COLORS, TWO_COLORS_DARK, type LabPalette } from './palettes.ts';
import { defaultParams, renderPattern } from './render-pattern.ts';

export const SHEET_SEEDS = ['lab-one', 'lab-two', 'lab-three'] as const;

const GAP = 12;
const LABEL = 20;
const WIDE = { width: 1200, height: 630 };
const SQUARE = { width: 600, height: 600 };
const THUMB_WIDTH = 300;

interface Tile {
  label: string;
  image: Canvas;
  /** Displayed width. The height follows the image. */
  width: number;
}
interface Row {
  title: string;
  tiles: Tile[];
}

/** 0.5, 1 and 3 on the standard slider. A relabelled slider has its own range, so scale its default. */
export function granularitySteps(def: ParamDef): number[] {
  if (def.type !== 'slider') return [def.defaultValue];
  const { min, max, defaultValue } = def;
  return [0.5, 1, 3].map((factor) => Math.max(min, Math.min(max, defaultValue * factor)));
}

/**
 * One review sheet for a pattern. The main grid uses default settings; the
 * "as seeded" row shows what the app shows before anyone touches a control.
 */
export function renderContactSheet(loaded: LoadedPattern, neighbours: readonly LoadedPattern[] = []): Canvas {
  const { pattern } = loaded;
  const defaults = defaultParams(pattern.paramDefs);
  const granularity = pattern.paramDefs?.find(isGranularityParam);

  const wide = (target: LoadedPattern, seed: string, palette: LabPalette, params?: Record<string, number>) =>
    renderPattern(target, { ...WIDE, seed, palette: palette.colors, params });
  const square = (seed: string, palette: LabPalette, params?: Record<string, number>) =>
    renderPattern(loaded, { ...SQUARE, seed, palette: palette.colors, params });

  const rows: Row[] = SHEET_SEEDS.map((seed) => ({
    title: `Seed ${seed}, default settings`,
    tiles: SHEET_PALETTES.flatMap((palette) => [
      { label: `${palette.label} 1200x630`, image: wide(loaded, seed, palette, defaults), width: 400 },
      { label: '600x600', image: square(seed, palette, defaults), width: 210 },
    ]),
  }));

  if (granularity) {
    rows.push({
      title: 'Granularity',
      tiles: granularitySteps(granularity).map((value) => ({
        label: `${granularity.key} ${value}`,
        image: wide(loaded, SHEET_SEEDS[0], LIGHT, { ...defaults, [granularity.key]: value }),
        width: 612,
      })),
    });
  }
  rows.push({
    title: 'As seeded (every control set by the seed), and 2 colours on dark',
    tiles: [
      ...SHEET_SEEDS.map((seed) => ({ label: seed, image: wide(loaded, seed, LIGHT), width: 456 })),
      { label: TWO_COLORS_DARK.label, image: wide(loaded, SHEET_SEEDS[0], TWO_COLORS_DARK, defaults), width: 456 },
    ],
  });
  rows.push({
    title: `Thumbnails at ${THUMB_WIDTH} px: the subject has to be recognisable here`,
    tiles: [
      ...SHEET_SEEDS.map((seed) => ({ label: seed, image: wide(loaded, seed, LIGHT, defaults), width: THUMB_WIDTH })),
      { label: `${SHEET_SEEDS[0]} dark`, image: wide(loaded, SHEET_SEEDS[0], DARK, defaults), width: THUMB_WIDTH },
    ],
  });
  if (neighbours.length > 0) {
    rows.push({
      title: 'Compare with existing patterns',
      tiles: [
        { label: pattern.name, image: wide(loaded, SHEET_SEEDS[0], LIGHT, defaults), width: 456 },
        ...neighbours.map((other) => ({
          label: other.pattern.name,
          image: wide(other, SHEET_SEEDS[0], LIGHT, defaultParams(other.pattern.paramDefs)),
          width: 456,
        })),
      ],
    });
  }
  return layOut(`${pattern.displayName} (${pattern.name})`, pattern.description, rows);
}

/** One row per pattern, to judge a whole set side by side. */
export function renderOverview(patterns: readonly LoadedPattern[]): Canvas {
  const [one, two, three] = SHEET_SEEDS;
  const rows = patterns.map((loaded) => {
    const { pattern } = loaded;
    const defaults = defaultParams(pattern.paramDefs);
    const granularity = pattern.paramDefs?.find(isGranularityParam);
    const lowest = granularity?.type === 'slider' ? { [granularity.key]: granularity.min } : {};
    const tile = (label: string, seed: string, palette: LabPalette, params?: Record<string, number>): Tile => ({
      label,
      // Shrunk at once: the large canvases of 50 patterns would need a gigabyte.
      image: shrink(renderPattern(loaded, { ...WIDE, seed, palette: palette.colors, params }), THUMB_WIDTH),
      width: THUMB_WIDTH,
    });
    return {
      title: `${pattern.displayName} (${pattern.name})`,
      tiles: [
        tile(LIGHT.label, one, LIGHT, defaults),
        tile(DARK.label, two, DARK, defaults),
        tile(TWO_COLORS.label, three, TWO_COLORS, defaults),
        tile('As seeded', one, LIGHT),
        tile('As seeded, dark', two, DARK),
        tile('As seeded', three, LIGHT),
        tile('Lowest granularity', one, TWO_COLORS_DARK, { ...defaults, ...lowest }),
      ],
    };
  });
  return layOut(`${patterns.length} patterns`, 'Which ones are weaker than the rest, or too much like another?', rows);
}

function shrink(image: Canvas, width: number): Canvas {
  const small = createCanvas(width, Math.round((width * image.height) / image.width));
  small.getContext('2d').drawImage(image, 0, 0, small.width, small.height);
  return small;
}

/** The default look with one-hue palettes, to judge by eye what the `mono` check measures. */
export function renderMonoSheet(loaded: LoadedPattern): Canvas {
  const { pattern } = loaded;
  const params = defaultParams(pattern.paramDefs);
  const rows = ONE_HUE_PALETTES.map(({ label, colors }) => ({
    title: label,
    tiles: SHEET_SEEDS.map((seed) => ({
      label: seed,
      image: renderPattern(loaded, { ...WIDE, seed, palette: colors, params }),
      width: 612,
    })),
  }));
  return layOut(`${pattern.displayName} (${pattern.name})`, 'Nothing here may have a foreign colour.', rows);
}

function layOut(title: string, description: string, rows: Row[]): Canvas {
  const tileHeight = (tile: Tile) => Math.round((tile.width * tile.image.height) / tile.image.width);
  const rowWidth = (row: Row) => row.tiles.reduce((sum, tile) => sum + tile.width + GAP, GAP);
  const rowHeight = (row: Row) => LABEL * 2 + Math.max(...row.tiles.map(tileHeight)) + GAP;
  const header = 56;
  const canvas = createCanvas(
    Math.max(...rows.map(rowWidth)),
    header + rows.reduce((sum, row) => sum + rowHeight(row), 0),
  );
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#111111';
  ctx.font = 'bold 20px sans-serif';
  ctx.fillText(title, GAP, 8);
  ctx.font = '13px sans-serif';
  ctx.fillText(description, GAP, 34);

  let y = header;
  for (const row of rows) {
    ctx.fillStyle = '#111111';
    ctx.font = 'bold 13px sans-serif';
    ctx.fillText(row.title, GAP, y);
    let x = GAP;
    for (const tile of row.tiles) {
      ctx.fillStyle = '#555555';
      ctx.font = '12px sans-serif';
      ctx.fillText(tile.label, x, y + LABEL);
      ctx.drawImage(tile.image, x, y + LABEL * 2, tile.width, tileHeight(tile));
      x += tile.width + GAP;
    }
    y += rowHeight(row);
  }
  return canvas;
}
