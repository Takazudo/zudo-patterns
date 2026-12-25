import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha, createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // How strongly the soft fog bands tint the base — higher = denser haze.
  { type: 'slider', key: 'haze', label: 'Haze', min: 0.05, max: 0.5, step: 0.05, defaultValue: 0.22 },
  // Number of stacked horizontal mist layers building the atmospheric depth.
  { type: 'slider', key: 'layers', label: 'Mist Layers', min: 3, max: 14, step: 1, defaultValue: 7 },
  // Granularity scales the horizontal noise frequency of each mist band's edge.
  granularityParam({ label: 'Mist Detail' }),
];

/**
 * Misty Depth Wash — a calm base veiled by stacked horizontal fog bands whose
 * upper edges undulate with low-frequency noise, fading front-to-back to evoke
 * atmospheric depth. A quiet, foggy backdrop for centered content.
 */
// scheme-mode: semantic — bg base with translucent fog bands drawn from the fg pool
export const mistyDepthWash: PatternGenerator = {
  name: 'misty-depth-wash',
  displayName: 'Misty Depth Wash',
  description: 'Stacked horizontal fog bands with undulating edges fading into atmospheric depth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const haze = getParam(options, paramDefs, 'haze');
    const layerCount = getParam(options, paramDefs, 'layers');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    // Granularity drives the horizontal noise frequency of the wavy band edges.
    const freq = (3.5 / Math.max(width, height)) * granularity;

    // Pre-pick a per-layer color and noise phase (consume rand() unconditionally).
    type Band = { color: string; phase: number; baseY: number; amp: number };
    const bands: Band[] = [];
    for (let i = 0; i < layerCount; i++) {
      const colorIdx = Math.floor(rand() * fgColors.length);
      const color = fgColors[colorIdx % fgColors.length];
      const phase = rand() * 1000;
      const amp = (0.04 + rand() * 0.06) * height;
      const baseY = (height * (i + 0.5)) / layerCount;
      bands.push({ color, phase, baseY, amp });
    }

    // Draw back-to-front (top bands faintest) so nearer fog reads as denser.
    for (let i = 0; i < bands.length; i++) {
      const band = bands[i];
      const depthFade = (i + 1) / bands.length;
      ctx.fillStyle = withAlpha(band.color, haze * (0.4 + depthFade * 0.6));
      ctx.beginPath();
      ctx.moveTo(0, height);
      for (let x = 0; x <= width; x += 2) {
        const n = noise(x * freq + band.phase, band.phase);
        const y = band.baseY + n * band.amp;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(width, height);
      ctx.closePath();
      ctx.fill();
    }
  },
};
