import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'veinCount', label: 'Vein Count', type: 'slider', min: 4, max: 60, step: 1, defaultValue: 22 },
  { key: 'veinLength', label: 'Vein Length', type: 'slider', min: 20, max: 200, step: 5, defaultValue: 90 },
  { key: 'wander', label: 'Wander', type: 'slider', min: 0.1, max: 1.5, step: 0.05, defaultValue: 0.6, advanced: true },
  granularityParam(),
];

/**
 * Mineral vein tracery — thin noise-steered filaments creep across the surface,
 * branching into a delicate tracery of mineral veins threading through rock.
 */
// scheme-mode: semantic — bg + vein filament colors from fg pool
export const mineralVeinTracery: PatternGenerator = {
  name: 'mineral-vein-tracery',
  displayName: 'Mineral Vein Tracery',
  description: 'Thin noise-steered filaments branching into a delicate tracery of mineral veins',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const noise = createNoise2D(rand);
    const veinCount = Math.round(getParam(options, paramDefs, 'veinCount'));
    const veinLenParam = getParam(options, paramDefs, 'veinLength');
    const wander = getParam(options, paramDefs, 'wander');
    const granularity = getParam(options, paramDefs, 'granularity');
    // Noise-based: multiply the noise sampling scale by granularity.
    const noiseScale = 0.008 * granularity;

    const count = Math.max(4, veinCount);
    const steps = Math.max(8, Math.round(veinLenParam));
    const stepLen = Math.max(width, height) / 90;

    ctx.lineCap = 'round';
    for (let i = 0; i < count; i++) {
      let x = rand() * width;
      let y = rand() * height;
      let angle = rand() * Math.PI * 2;
      const colorIdx = Math.floor(rand() * fgColors.length);
      const color = fgColors[colorIdx % fgColors.length];
      const lineW = (0.5 + rand() * 1.5) / granularity;

      ctx.strokeStyle = withAlpha(color, 0.8);
      ctx.lineWidth = Math.max(0.4, lineW);
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (let s = 0; s < steps; s++) {
        const n = noise(x * noiseScale, y * noiseScale);
        angle += n * wander;
        x += Math.cos(angle) * stepLen;
        y += Math.sin(angle) * stepLen;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
