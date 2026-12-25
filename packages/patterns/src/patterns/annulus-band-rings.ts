import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandWidth',
    label: 'Band Width',
    min: 6,
    max: 44,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'segments',
    label: 'Segments',
    min: 1,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'gapAngle',
    label: 'Gap Angle',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.08,
  },
  granularityParam(),
];

/**
 * Annulus band rings — concentric annular bands centered on the canvas, each band
 * split into colored arc segments with small angular gaps, like a stack of split
 * washers or a color wheel built from rings. Radial, center-rooted.
 */
// scheme-mode: indexed — bg + per-segment arc colors cycled from fg pool
export const annulusBandRings: PatternGenerator = {
  name: 'annulus-band-rings',
  displayName: 'Annulus Band Rings',
  description: 'Concentric annular bands split into colored arc segments',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandWidth = getParam(options, paramDefs, 'bandWidth') / granularity;
    const segments = Math.max(1, Math.round(getParam(options, paramDefs, 'segments')));
    const gapAngle = getParam(options, paramDefs, 'gapAngle');

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2;
    const ringCount = Math.ceil(maxR / bandWidth) + 2;
    const segAngle = (Math.PI * 2) / segments;

    for (let i = ringCount; i >= 1; i--) {
      const rOuter = i * bandWidth;
      const rInner = (i - 1) * bandWidth;
      const startPhase = rand() * Math.PI * 2;
      const colorBase = Math.floor(rand() * fgColors.length);

      for (let s = 0; s < segments; s++) {
        const a0 = startPhase + s * segAngle + gapAngle / 2;
        const a1 = startPhase + (s + 1) * segAngle - gapAngle / 2;
        ctx.fillStyle = fgColors[(colorBase + s) % fgColors.length];
        ctx.beginPath();
        ctx.arc(cx, cy, rOuter, a0, a1);
        ctx.arc(cx, cy, rInner, a1, a0, true);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
