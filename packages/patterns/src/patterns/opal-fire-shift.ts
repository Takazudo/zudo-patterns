import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'patches',
    label: 'Color Patches',
    min: 5,
    max: 14,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'shiftCycles',
    label: 'Shift Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * opal-fire-shift — irregular opal "play-of-colour" patches whose hue assignment
 * rolls through the palette over the loop, like fire flashing across an opal as
 * the viewing angle turns.
 *
 * Motion: each patch blends between two palette colours by a per-patch phase
 * that advances with the loop; the blend index rolls a whole step over 4s so
 * t=0 ≡ t=4s. Patch shapes are structural; only their colour assignment shifts.
 */
// scheme-mode: indexed — each patch cross-fades between adjacent fgColors as the play-of-colour rolls
export const opalFireShift: PatternGenerator = {
  name: 'opal-fire-shift',
  displayName: 'Opal Fire Shift',
  description: 'Irregular opal play-of-colour patches whose hues roll through the palette, like fire flashing across an opal as the angle turns',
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
    const patches = Math.round(getParam(options, paramDefs, 'patches'));
    const shiftCycles = Math.round(getParam(options, paramDefs, 'shiftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity scales the patch grid resolution.
    const cols = Math.max(2, Math.round(patches * granularity));
    const rows = Math.max(2, Math.round(cols * (height / width)));
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const phase = loopPhase(options.timeSec, 4, shiftCycles);
    const roll = phase / (Math.PI * 2); // full step over the loop

    const cw = width / cols;
    const ch = height / rows;

    for (let r = 0; r < rows + 4; r++) {
      for (let c = 0; c < cols + 4; c++) {
        // Each patch has a fixed phase offset → uneven, opal-like color map.
        const seed = (c * 3.1 + r * 5.7);
        const t = ((roll + seed * 0.13) % 1 + 1) % 1;
        const lo = (Math.floor(seed) % palette.length + palette.length) % palette.length;
        const hi = (lo + 1) % palette.length;
        ctx.fillStyle = lerpColor(palette[lo], palette[hi], t);
        // Slight offset stagger per row for an irregular cobbled look.
        const ox = (r % 2) * cw * 0.5;
        ctx.fillRect(c * cw - ox, r * ch, cw + 1, ch + 1);
      }
    }
  },
};
