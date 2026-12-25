import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'n',
    label: 'Root Order',
    min: 5,
    max: 12,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'maxCoeff',
    label: 'Max Coefficient',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Cyclotomic Lattice Dust — points placed at integer sums of N-th roots of unity,
 * freezing the diffraction spots of a quasicrystal into a starry constellation.
 */
// scheme-mode: semantic
export const cyclotomicDust: PatternGenerator = {
  name: 'cyclotomic-dust',
  displayName: 'Cyclotomic Lattice Dust',
  description:
    'A scattering of points placed at sums of roots of unity, freezing the diffraction spots of a quasicrystal into a starry aperiodic constellation.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const n = Math.round(getParam(options, paramDefs, 'n'));
    const maxCoeff = Math.round(getParam(options, paramDefs, 'maxCoeff'));

    const cx = width / 2;
    const cy = height / 2;
    // Scale: fit the lattice to the canvas
    const scale = (Math.min(width, height) * 0.35) / granularity;
    const dotRadius = Math.max(1.5, scale * 0.04 / granularity);

    // Generate lattice points as integer combinations of n-th roots of unity
    // a0*w^0 + a1*w^1 + ... + a(n-1)*w^(n-1) where w = e^(2πi/n)
    // For efficiency, only use coefficients in range [-maxCoeff, maxCoeff]
    // and restrict to 2 basis roots

    const points: Array<{ x: number; y: number; amp: number }> = [];

    for (let a = -maxCoeff; a <= maxCoeff; a++) {
      for (let b = -maxCoeff; b <= maxCoeff; b++) {
        // Sum of two roots: a * w^0 + b * w^1
        const rx = a * Math.cos(0) + b * Math.cos(2 * Math.PI / n);
        const ry = a * Math.sin(0) + b * Math.sin(2 * Math.PI / n);
        const amp = Math.sqrt(a * a + b * b);
        points.push({ x: rx, y: ry, amp });
      }
    }

    // Also add combinations with more roots for richer pattern
    for (let a = -maxCoeff; a <= maxCoeff; a++) {
      for (let k = 1; k < Math.min(n, 4); k++) {
        const rx = a * Math.cos(2 * Math.PI * k / n);
        const ry = a * Math.sin(2 * Math.PI * k / n);
        const amp = Math.abs(a);
        points.push({ x: rx, y: ry, amp });
      }
    }

    // Draw points
    const maxAmp = maxCoeff * 2 || 1;
    for (const pt of points) {
      const px = cx + pt.x * scale;
      const py = cy + pt.y * scale;

      if (px < -dotRadius * 2 || px > width + dotRadius * 2 ||
          py < -dotRadius * 2 || py > height + dotRadius * 2) continue;

      const t = Math.min(1, pt.amp / maxAmp);
      const colorIdx = Math.floor(t * (fgColors.length - 1));
      ctx.fillStyle = fgColors[colorIdx % fgColors.length];

      const r = dotRadius * (1.5 - t * 0.8);
      ctx.beginPath();
      ctx.arc(px, py, Math.max(0.8, r), 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
