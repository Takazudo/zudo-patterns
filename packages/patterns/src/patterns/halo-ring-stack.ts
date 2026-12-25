import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'haloSize',
    label: 'Halo Size',
    min: 40,
    max: 200,
    step: 4,
    defaultValue: 90,
  },
  {
    type: 'slider',
    key: 'haloLayers',
    label: 'Halo Layers',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'glowFalloff',
    label: 'Glow Falloff',
    min: 0.2,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
  },
  granularityParam(),
];

/**
 * Halo ring stack — a single large centered halo built from a stack of soft
 * translucent ring outlines whose alpha falls off outward, giving a glowing
 * halo / aura effect. Radial, center-rooted.
 */
// scheme-mode: semantic — bg + halo glow colors from fg pool
export const haloRingStack: PatternGenerator = {
  name: 'halo-ring-stack',
  displayName: 'Halo Ring Stack',
  description: 'Centered glowing halo built from stacked translucent ring outlines',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const haloSize = getParam(options, paramDefs, 'haloSize') / granularity;
    const haloLayers = Math.max(3, Math.round(getParam(options, paramDefs, 'haloLayers')));
    const glowFalloff = getParam(options, paramDefs, 'glowFalloff');

    const cx = width / 2;
    const cy = height / 2;
    const step = haloSize / haloLayers;

    // Draw outermost halo layer first (faintest), inner layers brighter on top.
    for (let i = haloLayers; i >= 1; i--) {
      const colorPick = Math.floor(rand() * fgColors.length);
      const radius = i * step;
      const alpha = Math.max(0.04, 1 - (i / haloLayers) * glowFalloff);
      ctx.lineWidth = Math.max(1, step * (1.2 - i / haloLayers));
      ctx.strokeStyle = withAlpha(fgColors[colorPick % fgColors.length], alpha);
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.stroke();
    }
  },
};
