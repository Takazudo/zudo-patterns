import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Arc Width',
    min: 0.08,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.22,
  },
  {
    type: 'slider',
    key: 'flowCycles',
    label: 'Color Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * truchet-color-flow — a Truchet quarter-arc tiling that holds its geometry
 * perfectly still while a diagonal wave of palette colour washes across it. The
 * arcs stay fixed; only their hue migrates, so the maze appears to have colour
 * flowing through its frozen channels.
 *
 * Motion: each tile's colour index is its diagonal position plus a phase that
 * advances an integer number of full palette cycles over the 4s loop, so the
 * colour field returns to its start at t=4s (seamless). rand only fixes the tile
 * orientations; the colour migration is time-driven, never PRNG-driven.
 */
// scheme-mode: indexed — every tile interpolates continuously through the fgColors ring
export const truchetColorFlow: PatternGenerator = {
  name: 'truchet-color-flow',
  displayName: 'Truchet Color Flow',
  description: 'A still Truchet arc maze with a diagonal wave of palette colour washing through its fixed channels',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height, rand } = options;
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const flowCycles = Math.round(getParam(options, paramDefs, 'flowCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const ringLen = palette.length;

    // Granularity scales tile count.
    const cols = Math.max(2, Math.round(7 * granularity));
    const tile = width / cols;
    const rows = Math.ceil(height / tile) + 4;
    const r = tile / 2;
    const lw = tile * lineWidth;

    // Colour phase advances integer palette cycles per loop (seamless).
    const phase = loopPhase(options.timeSec, 4, flowCycles);
    const colorShift = (phase / (2 * Math.PI)) * ringLen;

    ctx.lineCap = 'round';

    // Structural-only per-tile orientation.
    const orient: boolean[] = [];
    for (let i = 0; i < cols * rows; i++) orient.push(rand() < 0.5);

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols + 4; col++) {
        const x = col * tile;
        const y = row * tile;
        // Diagonal colour coordinate + flowing shift, interpolated around the ring.
        const u = (col + row) * 0.6 + colorShift;
        const lo = ((Math.floor(u) % ringLen) + ringLen) % ringLen;
        const frac = u - Math.floor(u);
        ctx.strokeStyle = lerpColor(palette[lo], palette[(lo + 1) % ringLen], frac);
        ctx.lineWidth = lw;
        ctx.beginPath();
        if (orient[(row % rows) * cols + (col % cols)]) {
          ctx.arc(x, y, r, 0, Math.PI / 2);
          ctx.moveTo(x + tile, y + tile);
          ctx.arc(x + tile, y + tile, r, Math.PI, Math.PI * 1.5);
        } else {
          ctx.arc(x + tile, y, r, Math.PI / 2, Math.PI);
          ctx.moveTo(x, y + tile);
          ctx.arc(x, y + tile, r, Math.PI * 1.5, Math.PI * 2);
        }
        ctx.stroke();
      }
    }
  },
};
