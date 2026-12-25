import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'groupSize',
    label: 'Group Size',
    min: 2,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * basket-weave-pulse — a basket weave of grouped horizontal and vertical thread
 * blocks (the classic 2×2 over-under) whose blocks breathe: a radial wave of
 * brightness pulses outward from the centre, lifting and settling each woven
 * block in turn so the basket looks like it is gently inhaling.
 *
 * Motion: the radial pulse phase advances an integer number of full breaths over
 * the 4s loop, so the brightness field returns to its start at t=4s (seamless).
 * The block layout is static; rand only shuffles the palette. The pulse is
 * time-driven, never PRNG-driven.
 */
// scheme-mode: indexed — horizontal vs vertical blocks take two fgColors; the radial pulse lerps toward bg
export const basketWeavePulse: PatternGenerator = {
  name: 'basket-weave-pulse',
  displayName: 'Basket Weave Pulse',
  description: 'A basket weave of grouped thread blocks that breathes, with a radial wave of brightness pulsing outward from the centre so the woven blocks seem to gently inhale',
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

    const { width, height } = options;
    const groupSize = Math.round(getParam(options, paramDefs, 'groupSize'));
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const horiz = palette[0];
    const vert = palette[1 % palette.length];

    // Granularity scales the cell count.
    const cells = Math.max(6, Math.round(16 * granularity));
    const cw = width / cells;
    const ch = height / cells;
    const cx = (cells + 4) / 2;
    const cy = (cells + 4) / 2;
    const maxR = Math.hypot(cx, cy);

    const phase = loopPhase(options.timeSec, 4, pulseCycles);

    for (let row = 0; row < cells + 4; row++) {
      for (let col = 0; col < cells + 4; col++) {
        // Which grouped block, and is this block laid horizontally or vertically?
        const blockR = Math.floor(row / groupSize);
        const blockC = Math.floor(col / groupSize);
        const isHoriz = (blockR + blockC) % 2 === 0;
        const base = isHoriz ? horiz : vert;
        // Radial pulse: brightness ring expanding outward from centre.
        const dr = Math.hypot(col - cx, row - cy) / maxR;
        const wave = 0.5 + 0.5 * Math.sin(dr * Math.PI * 4 - phase);
        ctx.fillStyle = lerpColor(base, bg, 0.45 * wave);
        ctx.fillRect(col * cw, row * ch, cw + 0.5, ch + 0.5);
      }
    }
  },
};
