import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Block Columns',
    min: 6,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'rows',
    label: 'Block Rows',
    min: 6,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  granularityParam(),
];

/**
 * glitch-flicker-blocks — a retro digital-glitch field: a grid of solid blocks
 * where each cell's brightness gate opens and closes on its own phase offset,
 * so blocks flicker on and off like a corrupting video signal, with a few rows
 * tearing sideways as the gate crosses its threshold.
 *
 * Motion: each cell's visibility is gated by sin(cellPhase + loopPhase); the
 * carrier loops three times over 4s so the flicker pattern repeats seamlessly.
 * Cell color and per-cell phase offsets are fixed by `rand` (structural).
 */
// scheme-mode: indexed — visible blocks use fgColors over a dark bg
export const glitchFlickerBlocks: PatternGenerator = {
  name: 'glitch-flicker-blocks',
  displayName: 'Glitch Flicker Blocks',
  description: 'A grid of retro digital-glitch blocks that flicker on and off on per-cell phase offsets while tearing rows slide sideways',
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
    const rand = options.rand;

    const { width, height } = options;
    const baseCols = Math.round(getParam(options, paramDefs, 'cols'));
    const baseRows = Math.round(getParam(options, paramDefs, 'rows'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity multiplies grid density (more, smaller blocks at higher values).
    const cols = Math.max(4, Math.round(baseCols * granularity));
    const rows = Math.max(4, Math.round(baseRows * granularity));
    const cw = width / cols;
    const ch = height / rows;

    const phase = loopPhase(options.timeSec, 4, 3);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    for (let r = 0; r < rows + 4; r++) {
      for (let c = 0; c < cols + 4; c++) {
        const cellPhase = rand() * Math.PI * 2;
        const colorIdx = Math.floor(rand() * palette.length);
        const tearMag = rand();
        const gate = Math.sin(cellPhase + phase);
        if (gate <= 0) continue;
        // Cells near gate-crossing tear horizontally for a glitch displacement.
        const tear = gate < 0.25 ? (tearMag - 0.5) * cw * 1.5 : 0;
        ctx.fillStyle = palette[colorIdx];
        ctx.globalAlpha = 0.4 + gate * 0.6;
        ctx.fillRect(c * cw + tear, r * ch, cw + 1, ch + 1);
      }
    }
    ctx.globalAlpha = 1;
  },
};
