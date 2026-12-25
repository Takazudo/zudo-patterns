import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'seedDensity',
    label: 'Seed Density',
    min: 2,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'lobeCount',
    label: 'Lobe Count',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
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

// scheme-mode: semantic
export const lichenSpread: PatternGenerator = {
  name: 'lichen-spread',
  displayName: 'Lichen Spread',
  description: 'Crustose lichen patches grown by diffusion-limited branching, ragged lobes creeping outward from scattered seed points into pale rosettes on a stone ground.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const seedDensity = Math.round(getParam(options, paramDefs, 'seedDensity'));
    const lobeCount = Math.round(getParam(options, paramDefs, 'lobeCount'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);

    // Place seed points across the canvas
    const numSeeds = Math.max(2, Math.floor(seedDensity * granularity));
    const baseRadius = Math.max(8, Math.min(width, height) * 0.1 / granularity);

    const seeds: Array<{ x: number; y: number; color: string; radius: number }> = [];
    for (let i = 0; i < numSeeds; i++) {
      const sx = rand() * width;
      const sy = rand() * height;
      const colorIdx = Math.floor(rand() * fgColors.length);
      const rvar = 0.6 + rand() * 0.8;
      seeds.push({
        x: sx,
        y: sy,
        color: fgColors[colorIdx],
        radius: baseRadius * rvar,
      });
    }

    // Draw each lichen patch as a radial noise-modulated lobed disc
    for (const seed of seeds) {
      const { x: sx, y: sy, color, radius } = seed;
      const noiseFreq = 3.5 / radius;

      ctx.fillStyle = withAlpha(color, 0.75);
      ctx.beginPath();

      const numPoints = lobeCount * 4;
      let firstPoint = true;
      for (let pi = 0; pi <= numPoints; pi++) {
        const theta = (pi / numPoints) * Math.PI * 2;
        // Radial noise modulation creates lobed/ragged outline
        const n = noise(
          sx * noiseFreq + Math.cos(theta) * 1.5,
          sy * noiseFreq + Math.sin(theta) * 1.5,
        );
        const r = radius * (0.55 + 0.45 * n);
        const px = sx + Math.cos(theta) * r;
        const py = sy + Math.sin(theta) * r;
        if (firstPoint) {
          ctx.moveTo(px, py);
          firstPoint = false;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.closePath();
      ctx.fill();

      // Inner lighter highlight
      ctx.fillStyle = withAlpha(color, 0.25);
      ctx.beginPath();
      ctx.arc(sx, sy, radius * 0.3, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
