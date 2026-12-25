import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Talbot's curve params: a = ellipse stretch, b = eccentricity term, c = focal offset.
  // Larger a fattens the central loop; larger b sharpens the trailing cusps.
  { type: 'slider', key: 'stretch', label: 'Loop Stretch', min: 1.05, max: 2.4, step: 0.05, defaultValue: 1.5 },
  { type: 'slider', key: 'eccentric', label: 'Cusp Sharpness', min: 0.4, max: 1.6, step: 0.05, defaultValue: 0.9 },
  // Phyllotaxis-style rotation between stacked copies, building a rosette of loop-curves.
  { type: 'slider', key: 'copies', label: 'Rosette Copies', min: 3, max: 14, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.5, max: 4, step: 0.25, defaultValue: 1.5 },
  // granularity (pgen#2095, B-type) scales the curve radius about the canvas center.
  granularityParam({ label: 'Scale' }),
  colorOffsetParam(),
];

/**
 * Talbot's Curve Loops — Talbot's curve is the pedal-style curve
 * x = (a² + e²·sin²t)·cos t / a, y = (a² − 2e² + e²·sin²t)·sin t / b, with a self-
 * crossing central loop and two trailing cusps. This pattern fans several rotated
 * copies into a rosette of overlapping loop-curves — a teardrop knotwork distinct
 * from the smooth lobes of rose/rhodonea or trochoid traces.
 */
// scheme-mode: semantic — bg + rosette of Talbot loop-curves from fg pool
export const talbotCurveLoops: PatternGenerator = {
  name: 'talbot-curve-loops',
  displayName: 'Talbot Curve Loops',
  description: 'Rosette of Talbot pedal-curves with a central loop and trailing cusps fanned around center',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const stretch = getParam(options, paramDefs, 'stretch');
    const eccentric = getParam(options, paramDefs, 'eccentric');
    const copies = Math.round(getParam(options, paramDefs, 'copies'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const scale = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const cx = width / 2;
    const cy = height / 2;
    const R = (Math.min(width, height) / 2) * 0.46 * scale;
    const baseColorIdx = colorOffset % fgColors.length;

    const a = stretch;
    const e2 = eccentric * eccentric;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(0.3, lineWidth * Math.sqrt(scale));

    const steps = 480;
    for (let k = 0; k < copies; k++) {
      const rot = (k / copies) * Math.PI * 2;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const color = fgColors[(baseColorIdx + (k % fgColors.length)) % fgColors.length];
      const alpha = Math.min(1, 0.55 + rand() * 0.35);
      ctx.strokeStyle = withAlpha(color, alpha);

      ctx.beginPath();
      for (let s = 0; s <= steps; s++) {
        const t = (s / steps) * Math.PI * 2;
        const sin2 = Math.sin(t) * Math.sin(t);
        // Talbot's curve (normalized; a²=stretch², e²=eccentric²).
        const px = ((a * a + e2 * sin2) * Math.cos(t)) / a;
        const py = ((a * a - 2 * e2 + e2 * sin2) * Math.sin(t)) / a;
        const sx = px * R;
        const sy = py * R;
        const x = cx + sx * cosR - sy * sinR;
        const y = cy + sx * sinR + sy * cosR;
        if (s === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.stroke();
    }
  },
};
