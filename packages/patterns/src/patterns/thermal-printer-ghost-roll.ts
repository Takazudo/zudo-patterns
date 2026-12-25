import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  paletteAt,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

type Rgb = [number, number, number];

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'feedSpacing',
    label: 'Feed Spacing',
    min: 5,
    max: 20,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'dropoutRate',
    label: 'Head Dropout Rate',
    min: 0,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.14,
  },
  {
    type: 'slider',
    key: 'ghostOffset',
    label: 'Ghost Feed Offset',
    min: 6,
    max: 36,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'heatSpread',
    label: 'Heat Spread',
    min: 0.2,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
  },
  granularityParam({ label: 'Feed Granularity' }),
];

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge0 === edge1) return value < edge0 ? 0 : 1;
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function mixRgb(a: Rgb, b: Rgb, amount: number): Rgb {
  const t = clamp01(amount);
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

/** Stable integer-cell hash used for commanded head segments and dropouts. */
function cellHash(x: number, y: number, seed: number): number {
  let value = Math.imul((x | 0) ^ seed, 0x45d9f3b)
    ^ Math.imul((y | 0) + seed, 0x27d4eb2d);
  value = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
  value ^= value >>> 16;
  return (value >>> 0) / 4294967296;
}

interface HeatSample {
  strength: number;
  row: number;
  localFeed: number;
}

/**
 * A print command is assembled from long head segments inside one feed row.
 * Randomness chooses which segments receive heat, but never changes their
 * feed alignment; this is deliberately structured printer data, not grunge.
 */
function sampleHeatCommand(
  x: number,
  y: number,
  pitch: number,
  heatSpread: number,
  seed: number,
): HeatSample {
  const feedCoordinate = y / pitch + 0.37;
  const row = Math.floor(feedCoordinate);
  const localFeed = Math.abs(feedCoordinate - row - 0.5);
  const halfBand = 0.09 + heatSpread * 0.27;
  const band = 1 - smoothstep(halfBand, Math.min(0.5, halfBand + 0.12), localFeed);

  const segmentWidth = pitch * (1.15 + 0.35 * cellHash(row, 11, seed));
  const segment = Math.floor(x / Math.max(0.5, segmentWidth));
  const command = cellHash(segment, row, seed + 0x13579b);
  const rowPulse = ((row % 5) + 5) % 5 === 0 ? 0.68 : 1;
  const commanded = command > 0.24 + (((row % 3) + 3) % 3) * 0.055 ? 1 : 0.08;
  return { strength: band * commanded * rowPulse, row, localFeed };
}

/**
 * Thermal Printer Ghost Roll — head-addressed heat commands are locked to
 * horizontal paper-feed rows. Broken head elements punch persistent vertical
 * pinholes while row-specific dropouts remove compact specks. A second pass of
 * the exact same command field is shifted down the feed direction and printed
 * faintly, reproducing retained head heat rather than adding unrelated noise.
 * No letterforms or text-like glyph layout are used.
 */
// scheme-mode: indexed — paper, live heat, hot edge, and ghost use fixed slots
export const thermalPrinterGhostRoll: PatternGenerator = {
  name: 'thermal-printer-ghost-roll',
  schemeMode: 'indexed',
  displayName: 'Thermal Printer Ghost Roll',
  description:
    'Feed-aligned heat bands carry persistent head-element pinholes, compact dropout gaps, and a faint delayed impression left by retained thermal energy.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const feedSpacing = getParam(options, paramDefs, 'feedSpacing');
    const dropoutRate = getParam(options, paramDefs, 'dropoutRate');
    const ghostOffset = getParam(options, paramDefs, 'ghostOffset');
    const heatSpread = getParam(options, paramDefs, 'heatSpread');
    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const offsetX = (width - logicalWidth) * 0.5;
    const offsetY = (height - logicalHeight) * 0.5;
    const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
    const shortEdge = Math.max(1, Math.min(logicalWidth, logicalHeight));
    const pitch = shortEdge / Math.max(0.001, feedSpacing * granularity);
    const ghostOffsetPx = shortEdge * ghostOffset / 100;
    const headElementPitch = Math.max(0.55, pitch * 0.18);
    const seed = Math.floor(rand() * 0x7fffffff);

    const paper = hexToRgb(paletteAt(colorScheme, 0)) as Rgb;
    const ink = hexToRgb(paletteAt(colorScheme, 1)) as Rgb;
    const hotEdge = hexToRgb(paletteAt(colorScheme, 2)) as Rgb;
    const ghostInk = hexToRgb(paletteAt(colorScheme, 3)) as Rgb;
    const image = ctx.createImageData(width, height);
    const data = image.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const logicalX = x + 0.5 - offsetX;
        const logicalY = y + 0.5 - offsetY;
        const live = sampleHeatCommand(logicalX, logicalY, pitch, heatSpread, seed);
        const retained = sampleHeatCommand(
          logicalX,
          logicalY - ghostOffsetPx,
          pitch,
          heatSpread,
          seed,
        );

        const headElement = Math.floor(logicalX / headElementPitch);
        // A worn element stays dead for the full roll. The second predicate is
        // a row-local rectangular dropout, so defects remove ink rather than
        // appearing as additive free-floating noise.
        const permanentDead = cellHash(headElement, 0, seed + 0x2468ac) < dropoutRate * 0.38;
        const localSpeck = cellHash(headElement, live.row, seed + 0x55aa33) < dropoutRate;
        const inSpeckCore = live.localFeed < 0.18 + heatSpread * 0.07;
        const dropped = permanentDead || (localSpeck && inSpeckCore);
        const liveStrength = dropped ? live.strength * 0.045 : live.strength;

        // The delayed impression is always subordinate. Its exact shifted
        // command topology is preserved even when the live element has failed.
        const ghostStrength = retained.strength * (0.11 + heatSpread * 0.09);
        let color = mixRgb(paper, ghostInk, ghostStrength);
        const thermalColor = mixRgb(hotEdge, ink, 0.55 + liveStrength * 0.35);
        color = mixRgb(color, thermalColor, liveStrength * (0.58 + heatSpread * 0.35));

        const index = (y * width + x) * 4;
        data[index] = clampByte(color[0]);
        data[index + 1] = clampByte(color[1]);
        data[index + 2] = clampByte(color[2]);
        data[index + 3] = 255;
      }
    }

    ctx.putImageData(image, 0, 0);
  },
};
