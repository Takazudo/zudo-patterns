import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'select', key: 'curveCount', label: 'Curve Count', options: [{ value: 2, label: '2 curves' }, { value: 3, label: '3 curves' }, { value: 4, label: '4 curves' }], defaultValue: 2 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.5, max: 2, step: 0.1, defaultValue: 1.3 },
  { type: 'slider', key: 'penDistance', label: 'Pen Distance', min: 0.2, max: 1.2, step: 0.05, defaultValue: 0.8 },
  // Pattern Granularity Refactor (pgen#2095): B-type — new dedicated granularity slider via M1.
  // Replaces options.zoom: steps *= granularity (denser curves) and lineWidth /= granularity (thinner).
  // granularity: true — skipped BEFORE rand() in randomizeDefaults/getEffectiveParams (zero rand consumption).
  granularityParam(),
  // Crop factor: spirograph extends to this multiple of min canvas dimension.
  // Default 1.5 preserves the hardcoded value. seedRandomize:false.
  { type: 'slider', key: 'cropFactor', label: 'Crop Factor', min: 0.5, max: 3, step: 0.1, defaultValue: 1.5, advanced: true },
  // Curve opacity: base alpha for each curve's stroke (draw adds rand()*0.3).
  // Default 0.5 preserves the hardcoded base. seedRandomize:false.
  { type: 'slider', key: 'curveOpacity', label: 'Curve Opacity', min: 0.1, max: 1, step: 0.05, defaultValue: 0.5, advanced: true },
];

/**
 * Spirograph/guilloche engraving patterns.
 * Draws parametric hypotrochoid curves — the intricate overlapping
 * patterns seen on banknotes and security documents.
 */
// scheme-mode: semantic — bg + spirograph curves from fg pool
export const guilloche: PatternGenerator = {
  name: 'guilloche',
  displayName: 'Guilloche',
  description: 'Spirograph engraving patterns — intricate parametric curves like banknote designs',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    const granularity = getParam(options, paramDefs, 'granularity');
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const cx = width / 2;
    const cy = height / 2;
    // Extend well beyond canvas bounds so the visible area shows a cropped
    // section with dense line crossings, rather than the full tiny spirograph.
    const cropFactor = getParam(options, paramDefs, 'cropFactor');
    const curveOpacity = getParam(options, paramDefs, 'curveOpacity');
    const maxRadius = Math.min(width, height) * cropFactor;

    // Number of overlaid curves
    const numCurves = getParam(options, paramDefs, 'curveCount');

    for (let c = 0; c < numCurves; c++) {
      const color = fgColors[c % fgColors.length];
      const alpha = Math.min(1, curveOpacity + rand() * 0.3);

      // Hypotrochoid parameters: x = (R-r)*cos(t) + d*cos(t*(R-r)/r)
      //                          y = (R-r)*sin(t) - d*sin(t*(R-r)/r)
      const R = maxRadius * (0.6 + rand() * 0.4); // Outer radius
      const rDivisor = 2 + Math.floor(rand() * 8);  // Makes r a rational fraction of R
      const r = R / rDivisor;
      const penDistanceFactor = getParam(options, paramDefs, 'penDistance');
      const d = r * penDistanceFactor; // Pen distance from center of inner circle

      // Number of revolutions needed to complete the pattern
      // For a hypotrochoid, pattern repeats after LCM(R,r)/r revolutions of the inner circle
      const gcdVal = gcd(Math.round(R * 100), Math.round(r * 100));
      const revolutions = Math.round(r * 100) / gcdVal;
      const totalAngle = revolutions * Math.PI * 2;

      // Step size — scale modestly with canvas size, capped to avoid CPU spikes.
      // Base reduced from 8000→3500 and sizeScale cap from 2→1.5 for ~2x speedup.
      const sizeScale = Math.min(Math.min(width, height) / 800, 1.5);
      const steps = Math.min(Math.floor(3500 * sizeScale), Math.max(1000, Math.floor(totalAngle * 20 * granularity)));
      const dt = totalAngle / steps;

      // Pre-compute constants used in the hot loop
      const Rr = R - r;
      const ratio = Rr / r;

      ctx.strokeStyle = withAlpha(color, alpha);
      ctx.lineWidth = Math.max(0.5, getParam(options, paramDefs, 'lineWidth') / granularity);

      // Direct context path (not Path2D) — node-canvas has no Path2D, and the
      // CLI/param-smoke render path runs this generator under Node (pgen#2492).
      ctx.beginPath();

      for (let i = 0; i <= steps; i++) {
        const t = i * dt;
        const x = cx + Rr * Math.cos(t) + d * Math.cos(t * ratio);
        const y = cy + Rr * Math.sin(t) - d * Math.sin(t * ratio);

        if (i === 0) {
          ctx.moveTo(x, y);
        } else {
          ctx.lineTo(x, y);
        }
      }

      ctx.stroke();
    }
  },
};

/** Greatest common divisor (Euclidean algorithm) */
function gcd(a: number, b: number): number {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b) {
    [a, b] = [b, a % b];
  }
  return a;
}
