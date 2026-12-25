import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'maxDenom',
    label: 'Max Denominator',
    type: 'slider',
    min: 2,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'bands',
    label: 'Bands',
    type: 'slider',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * Ford circles. For fractions p/q in lowest terms, each Ford circle has
 * center (p/q, 1/(2q^2)) and radius 1/(2q^2). We tile these across the
 * canvas in horizontal bands, scaling to fit.
 */
// scheme-mode: semantic
export const fordCircles: PatternGenerator = {
  name: 'ford-circles',
  displayName: 'Ford Circle Band',
  description: 'Circles resting on a baseline, one tangent disc per rational fraction sized by its denominator, the Farey number line made into a frieze of kissing bubbles.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const maxDenom = Math.max(2, Math.round(getParam(options, paramDefs, 'maxDenom')));
    const numBands = Math.max(1, Math.round(getParam(options, paramDefs, 'bands')));

    // Consume rand unconditionally
    const colorShift = Math.floor(rand() * fgColors.length);

    // Compute GCD for checking if p/q is in lowest terms
    const gcd = (a: number, b: number): number => {
      while (b > 0) { const t = b; b = a % b; a = t; }
      return a;
    };

    // The Ford circle for p/q has center at (p/q, 1/(2q^2)) and radius 1/(2q^2)
    // in the "unit line" space where x spans [0..1], y spans [0..1].
    // We scale this to fill band height.
    const bandH = height / numBands;
    const scale = bandH * granularity;

    for (let band = 0; band < numBands; band++) {
      const baseY = band * bandH + bandH;

      // Collect all Ford circles for p/q in lowest terms, 0 <= p <= q <= maxDenom
      for (let q = 1; q <= maxDenom; q++) {
        for (let p = 0; p <= q; p++) {
          if (gcd(p, q) !== 1 && !(p === 0 && q === 1) && !(p === 1 && q === 1)) continue;
          if (p > 0 && q > 0 && gcd(p, q) !== 1) continue;

          const r = scale / (2 * q * q);
          if (r < 0.5) continue;

          // x maps p/q across the width, repeated for each unit
          const numRepeats = Math.ceil(width / scale) + 1;
          for (let rep = -1; rep < numRepeats; rep++) {
            const cx = (rep + p / q) * scale;
            const cy = baseY - r;

            if (cx + r < 0 || cx - r > width) continue;

            const colorIdx = ((q % 2 === 0 ? 0 : 1) + colorShift) % fgColors.length;
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.fillStyle = fgColors[colorIdx];
            ctx.fill();
          }
        }
      }
    }
  },
};
