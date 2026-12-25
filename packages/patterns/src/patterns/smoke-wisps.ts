import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'wispCount', label: 'Wisp Count', type: 'slider', min: 10, max: 80, step: 1, defaultValue: 40 },
  { key: 'curl', label: 'Curl Strength', type: 'slider', min: 0.2, max: 3, step: 0.1, defaultValue: 1.5 },
  { key: 'wispLength', label: 'Wisp Length', type: 'slider', min: 20, max: 200, step: 5, defaultValue: 90 },
  granularityParam({ label: 'Flow Scale' }),
];

/**
 * Smoke Wisps — curling smoke wisp streaks from noise flow.
 *
 * Seeds streamlines that follow a noise flow field, tracing curling translucent
 * strokes that overlap into soft smoke wisps. Step count is bounded so total
 * work stays under width*height.
 */
// scheme-mode: semantic — bg + translucent smoke streak colors from fg pool
export const smokeWisps: PatternGenerator = {
  name: 'smoke-wisps',
  displayName: 'Smoke Wisps',
  description: 'Curling smoke wisp streaks traced from a noise flow field',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const wispCount = getParam(options, paramDefs, 'wispCount');
    const curl = getParam(options, paramDefs, 'curl');
    const wispLength = getParam(options, paramDefs, 'wispLength');
    const granularity = getParam(options, paramDefs, 'granularity');

    const baseFlowScale = 0.004;
    const flowScale = baseFlowScale / granularity;
    const cx = width / 2;
    const cy = height / 2;
    const steps = Math.max(4, Math.round(wispLength));
    // Bound total segment work to width*height.
    const safeWispCount = Math.min(wispCount, Math.max(1, Math.floor((width * height) / (steps + 1))));

    ctx.lineCap = 'round';

    for (let i = 0; i < safeWispCount; i++) {
      let px = rand() * width;
      let py = rand() * height;
      const ci = Math.floor(rand() * fgColors.length) % fgColors.length;
      const baseColor = fgColors[ci];
      const lineW = (0.8 + rand() * 2) * granularity;

      ctx.strokeStyle = withAlpha(baseColor, 0.12);
      ctx.lineWidth = lineW;
      ctx.beginPath();
      ctx.moveTo(px, py);
      for (let s = 0; s < steps; s++) {
        // Anchor granularity about the canvas center (identity at granularity=1).
        const ang =
          fbm(
            noise,
            (px - cx) * flowScale + cx * baseFlowScale,
            (py - cy) * flowScale + cy * baseFlowScale,
            3,
            2,
            0.5,
          ) *
          Math.PI *
          2 *
          curl;
        px += Math.cos(ang) * 2;
        py += Math.sin(ang) * 2;
        ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
  },
};
