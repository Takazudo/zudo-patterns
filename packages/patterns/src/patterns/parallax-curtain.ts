import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    // Slat width (px at granularity 1) of the nearest plane.
    type: 'slider',
    key: 'slatWidth',
    label: 'Slat Width',
    min: 8,
    max: 60,
    step: 2,
    defaultValue: 26,
  },
  {
    // Number of parallax planes (2–3 typical for curtain depth).
    type: 'slider',
    key: 'planes',
    label: 'Parallax Planes',
    min: 2,
    max: 4,
    step: 1,
    defaultValue: 3,
  },
  {
    // Horizontal phase offset (px at granularity 1) applied per plane — each
    // plane shifts by a different multiple, producing the parallax separation.
    type: 'slider',
    key: 'planeShift',
    label: 'Plane Shift',
    min: 2,
    max: 40,
    step: 1,
    defaultValue: 14,
  },
  {
    // Fraction of each slat's width that is filled (gap between slats).
    type: 'slider',
    key: 'fillRatio',
    label: 'Fill Ratio',
    min: 0.3,
    max: 0.95,
    step: 0.05,
    defaultValue: 0.6,
  },
  {
    // Per-plane darkening toward the back.
    type: 'slider',
    key: 'planeDarken',
    label: 'Plane Darken',
    min: 0.05,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.22,
  },
  granularityParam(),
];

/**
 * Parallax Curtain — vertical ribbons/slats arranged in 2–4 overlapping
 * parallax planes. Far planes are narrower, darker and shifted least; the near
 * plane is wider, brighter and shifted most. The differential horizontal shift
 * between identical slat planes reads as a layered hanging curtain with depth.
 * Drawn back-to-front (far/dim plane first, near/bright plane last).
 */
// scheme-mode: semantic — bg + per-plane slat color (depth-shaded planes) from fg pool
export const parallaxCurtain: PatternGenerator = {
  name: 'parallax-curtain',
  displayName: 'Parallax Curtain',
  description: 'Vertical slats in overlapping parallax planes, each plane offset differently for curtain-like depth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const slatWidth = getParam(options, paramDefs, 'slatWidth') / granularity;
    const planes = Math.max(2, Math.round(getParam(options, paramDefs, 'planes')));
    const planeShift = getParam(options, paramDefs, 'planeShift') / granularity;
    const fillRatio = getParam(options, paramDefs, 'fillRatio');
    const planeDarken = getParam(options, paramDefs, 'planeDarken');

    // Back-to-front: deepest plane (p = planes-1) first.
    for (let p = planes - 1; p >= 0; p--) {
      // Depth 0 = nearest. Far planes are narrower and shifted less.
      const depthT = p / Math.max(1, planes - 1); // 0 near .. 1 far
      const sw = slatWidth * (1 - depthT * 0.45);
      const shift = planeShift * (planes - p);

      // Per-plane color + vertical wave amplitude (unconditional rand).
      const colorIdx = Math.floor(rand() * fgColors.length);
      const waveAmp = rand() * sw * 0.4;
      const wavePhase = rand() * Math.PI * 2;

      const base = fgColors[colorIdx % fgColors.length];
      const color = p === 0 ? lighten(base, 0.1) : darken(base, Math.min(0.8, planeDarken * p));
      ctx.fillStyle = color;

      const fillW = sw * fillRatio;
      const cols = Math.ceil(width / sw) + 4;
      for (let i = -2; i < cols; i++) {
        // Gentle horizontal wobble down the slat gives the cloth-fold feel.
        const x = i * sw + shift;
        if (x < -sw || x > width + sw) continue;
        const wobble = Math.sin(i * 0.9 + wavePhase) * waveAmp;
        ctx.fillRect(x + wobble, -2, fillW, height + 4);
      }
    }
  },
};
