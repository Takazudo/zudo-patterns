import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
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
  {
    type: 'slider',
    key: 'tracePitch',
    label: 'Trace Pitch',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'bundleCount',
    label: 'Bundle Count',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
];

// scheme-mode: minimal-2
export const busTrace: PatternGenerator = {
  name: 'bus-trace',
  displayName: 'Bus Trace Manhattan',
  description: 'Parallel signal buses routed in strict Manhattan right angles, ribbons of traces bending in tidy 90-degree jogs around vias like a PCB autoroute.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const pitch = getParam(options, paramDefs, 'tracePitch') * granularity;
    const bundleCount = Math.round(getParam(options, paramDefs, 'bundleCount'));
    const traceColor = fgColors[0];
    const viaColor = fgColors[1 % fgColors.length];

    ctx.strokeStyle = traceColor;
    ctx.lineCap = 'square';
    ctx.lineWidth = Math.max(1, pitch * 0.25);

    // Draw horizontal bus bundles
    const bundleSpacingV = height / (bundleCount + 1);
    for (let b = 0; b < bundleCount; b++) {
      const baseY = bundleSpacingV * (b + 1);
      // Consume rand unconditionally for jog parameters
      const jogX = rand() * width * 0.3 + width * 0.2;
      const jogDir = rand() < 0.5 ? 1 : -1;
      const numTraces = Math.round(rand() * 3) + 2;
      const jogSize = (rand() * 2 + 1) * pitch * 2;

      for (let t = 0; t < numTraces; t++) {
        const y = baseY + (t - numTraces / 2) * pitch;
        const yAfterJog = y + jogDir * jogSize;

        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(jogX, y);
        ctx.lineTo(jogX, yAfterJog);
        ctx.lineTo(width, yAfterJog);
        ctx.stroke();

        // Via dot at jog point
        ctx.fillStyle = viaColor;
        const viaR = Math.max(2, pitch * 0.4);
        ctx.beginPath();
        ctx.arc(jogX, y, viaR, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(jogX, yAfterJog, viaR, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Draw vertical bus bundles
    const bundleSpacingH = width / (bundleCount + 1);
    for (let b = 0; b < bundleCount; b++) {
      const baseX = bundleSpacingH * (b + 1);
      const jogY = rand() * height * 0.3 + height * 0.2;
      const jogDir = rand() < 0.5 ? 1 : -1;
      const numTraces = Math.round(rand() * 2) + 2;
      const jogSize = (rand() * 2 + 1) * pitch * 2;

      for (let t = 0; t < numTraces; t++) {
        const x = baseX + (t - numTraces / 2) * pitch;
        const xAfterJog = x + jogDir * jogSize;

        ctx.strokeStyle = traceColor;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, jogY);
        ctx.lineTo(xAfterJog, jogY);
        ctx.lineTo(xAfterJog, height);
        ctx.stroke();

        ctx.fillStyle = viaColor;
        const viaR = Math.max(2, pitch * 0.4);
        ctx.beginPath();
        ctx.arc(x, jogY, viaR, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(xAfterJog, jogY, viaR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
