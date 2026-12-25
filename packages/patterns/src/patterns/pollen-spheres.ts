import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'grainCount',
    label: 'Grain Count',
    type: 'slider',
    min: 3,
    max: 30,
    step: 1,
    defaultValue: 10,
  },
  {
    key: 'spikeCount',
    label: 'Spike Count',
    type: 'slider',
    min: 8,
    max: 24,
    step: 1,
    defaultValue: 14,
  },
  {
    key: 'spikeLength',
    label: 'Spike Length',
    type: 'slider',
    min: 0.1,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.25,
  },
  granularityParam(),
];

// scheme-mode: semantic
export const pollenSpheres: PatternGenerator = {
  name: 'pollen-spheres',
  displayName: 'Pollen Spike Spheres',
  description: 'Spiky pollen grains scattered like a palynology slide, round bodies bristling with short echinate spines, each microscopic burr a shaded textured ball.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const grainCount = Math.max(2, Math.round(getParam(options, paramDefs, 'grainCount') / granularity));
    const spikeCount = Math.max(6, Math.round(getParam(options, paramDefs, 'spikeCount')));
    const spikeLength = getParam(options, paramDefs, 'spikeLength');

    const minDim = Math.min(width, height);
    const baseRadius = (minDim / Math.sqrt(grainCount)) * 0.28;

    // Scatter grain positions
    const grains: { x: number; y: number; r: number; colorIdx: number }[] = [];
    for (let i = 0; i < grainCount; i++) {
      grains.push({
        x: rand() * width,
        y: rand() * height,
        r: baseRadius * (0.7 + rand() * 0.6),
        colorIdx: Math.floor(rand() * fgColors.length),
      });
    }

    // Draw each grain
    for (const grain of grains) {
      const { x, y, r, colorIdx } = grain;
      const color = fgColors[colorIdx % fgColors.length];
      const darkColor = darken(color, 0.4);
      const lightColor = lighten(color, 0.3);
      const spikeR = r * spikeLength;

      // Draw spikes first (behind the sphere body)
      ctx.strokeStyle = darkColor;
      ctx.lineWidth = Math.max(0.5, r * 0.06);
      ctx.lineCap = 'round';
      for (let s = 0; s < spikeCount; s++) {
        const angle = (s / spikeCount) * Math.PI * 2;
        const sx = x + Math.cos(angle) * r;
        const sy = y + Math.sin(angle) * r;
        const ex = x + Math.cos(angle) * (r + spikeR);
        const ey = y + Math.sin(angle) * (r + spikeR);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();
      }

      // Draw sphere body with simple shading (fill + highlight arc)
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();

      // Dark shading arc (bottom-right)
      ctx.fillStyle = darkColor;
      ctx.globalAlpha = 0.35;
      ctx.beginPath();
      ctx.arc(x + r * 0.15, y + r * 0.15, r * 0.85, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;

      // Highlight spot (top-left)
      ctx.fillStyle = lightColor;
      ctx.globalAlpha = 0.5;
      ctx.beginPath();
      ctx.arc(x - r * 0.25, y - r * 0.25, r * 0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  },
};
