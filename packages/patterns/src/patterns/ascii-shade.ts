import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import {
  setupPatternRender,
  granularityParam,
  centeredGridOrigin,
  centeredCoord,
} from '@takazudo/zudo-patterns-sdk/setup';

// ASCII ramp from lightest to darkest
const ASCII_RAMP = [' ', '.', ':', '-', '=', '+', '*', '#', '@'];

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 6,
    max: 20,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'noiseScale',
    label: 'Noise Scale',
    min: 0.003,
    max: 0.02,
    step: 0.001,
    defaultValue: 0.008,
  },
  {
    type: 'slider',
    key: 'noiseOctaves',
    label: 'Noise Octaves',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

// scheme-mode: minimal-2
export const asciiShade: PatternGenerator = {
  name: 'ascii-shade',
  displayName: 'ASCII Shade Grid',
  description: 'An ASCII-art rendering of tone, a grid of typewriter glyphs chosen by local brightness so dense characters shade the darks and spaces leave the lights.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSizeBase = getParam(options, paramDefs, 'cellSize');
    const noiseScaleBase = getParam(options, paramDefs, 'noiseScale');
    const noiseOctaves = getParam(options, paramDefs, 'noiseOctaves');

    const cellSize = cellSizeBase / granularity;
    const noiseScale = noiseScaleBase * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);

    // Center-root the granularity-folded noise lattice (anchor the zoom about
    // the canvas center, not the top-left). centeredCoord works in normalised
    // (x/minDim) space, so the pre-granularity scale is noiseScaleBase*minDim;
    // its output equals cx*noiseScaleBase (=cx*noiseScale at granularity=1).
    const minDim = Math.min(width, height);
    const noiseBaseScale = noiseScaleBase * minDim;

    const noise = createNoise2D(rand);
    const ink = fgColors[0];

    const fontSize = Math.max(4, cellSize * 0.9);
    ctx.font = `${fontSize}px monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = ink;

    const cols = Math.ceil(width / cellSize) + 2;
    const rows = Math.ceil(height / cellSize) + 2;

    for (let row = -1; row <= rows; row++) {
      for (let col = -1; col <= cols; col++) {
        const cx = col * cellSize + cellSize / 2 + ox;
        const cy = row * cellSize + cellSize / 2 + oy;

        if (cx < -cellSize || cx > width + cellSize ||
            cy < -cellSize || cy > height + cellSize) continue;

        const { wx, wy } = centeredCoord(cx, cy, width, height, minDim, noiseBaseScale, granularity);
        const noiseVal = fbm(noise, wx, wy, noiseOctaves);
        const tone = (noiseVal + 1) / 2;

        // Map tone to ASCII ramp index
        const charIdx = Math.min(
          ASCII_RAMP.length - 1,
          Math.floor(tone * ASCII_RAMP.length),
        );
        const ch = ASCII_RAMP[charIdx];

        // Skip spaces (lightest shade = background showing through)
        if (ch === ' ') continue;

        ctx.fillText(ch, cx, cy);
      }
    }
  },
};
