import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ringSpacing',
    label: 'Ring Spacing',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'dotSize',
    label: 'Dot Size',
    min: 1.5,
    max: 8,
    step: 0.5,
    defaultValue: 3.5,
  },
  {
    type: 'slider',
    key: 'arcDensity',
    label: 'Arc Density',
    min: 0.3,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.8,
  },
  {
    type: 'slider',
    key: 'phaseJitter',
    label: 'Ring Phase Jitter',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Concentric Dot Halo — rings of evenly-spaced dots expanding from the canvas
 * center, each ring rotated by a per-ring phase, forming a radar-like halo.
 */
// scheme-mode: semantic — bg + ring dots cycling fg pool
export const concentricDotHalo: PatternGenerator = {
  name: 'concentric-dot-halo',
  displayName: 'Concentric Dot Halo',
  description: 'Concentric rings of dots radiating from the canvas center',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const ringSpacing = getParam(options, paramDefs, 'ringSpacing') / getParam(options, paramDefs, 'granularity');
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const arcDensity = getParam(options, paramDefs, 'arcDensity');
    const phaseJitter = getParam(options, paramDefs, 'phaseJitter');

    const cx = width / 2;
    const cy = height / 2;
    const maxRadius = Math.hypot(width, height) / 2 + ringSpacing;
    const ringCount = Math.ceil(maxRadius / ringSpacing) + 1;

    // Always draw a central dot so output is never empty.
    ctx.fillStyle = fgColors[0];
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(1, dotSize), 0, Math.PI * 2);
    ctx.fill();

    for (let ring = 1; ring <= ringCount; ring++) {
      const radius = ring * ringSpacing;
      const circumference = 2 * Math.PI * radius;
      const dotsOnRing = Math.max(1, Math.floor((circumference / (ringSpacing)) * arcDensity));
      const phase = (rand() * 2 - 1) * phaseJitter * Math.PI;
      const color = fgColors[ring % fgColors.length];
      ctx.fillStyle = color;

      for (let d = 0; d < dotsOnRing; d++) {
        const angle = phase + (d / dotsOnRing) * Math.PI * 2;
        const x = cx + Math.cos(angle) * radius;
        const y = cy + Math.sin(angle) * radius;
        if (x < -dotSize || x > width + dotSize || y < -dotSize || y > height + dotSize) continue;
        ctx.beginPath();
        ctx.arc(x, y, Math.max(0.75, dotSize), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
