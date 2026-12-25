import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'colonyCount',
    label: 'Colony Count',
    type: 'slider',
    min: 2,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'ringCount',
    label: 'Ring Count',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

// scheme-mode: semantic
export const bacterialColony: PatternGenerator = {
  name: 'bacterial-colony',
  displayName: 'Bacterial Colony Spots',
  description: 'Petri-dish colonies blooming as soft concentric-ringed blots, each circular growth front rippling outward from an inoculation point across the agar.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const colonyCount = Math.max(2, Math.round(getParam(options, paramDefs, 'colonyCount') / granularity));
    const ringCount = Math.max(2, Math.round(getParam(options, paramDefs, 'ringCount')));

    const minDim = Math.min(width, height);
    const baseRadius = (minDim / Math.sqrt(colonyCount)) * 0.42;

    // Draw each colony
    for (let i = 0; i < colonyCount; i++) {
      const cx = rand() * width;
      const cy = rand() * height;
      const r = baseRadius * (0.5 + rand() * 0.8);
      const colorIdx = Math.floor(rand() * fgColors.length);
      const color = fgColors[colorIdx % fgColors.length];

      // Draw concentric rings from outer to inner
      for (let ring = ringCount; ring >= 0; ring--) {
        const frac = ring / ringCount;
        const ringR = r * (frac + 0.05);
        const alpha = 0.15 + (1 - frac) * 0.55;
        ctx.fillStyle = withAlpha(color, alpha);
        ctx.beginPath();
        ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
        ctx.fill();
      }

      // Bright center inoculation point
      ctx.fillStyle = withAlpha(color, 0.9);
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(1, r * 0.08), 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
