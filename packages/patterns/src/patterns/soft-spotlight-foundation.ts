import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'spotX',
    label: 'Spotlight X',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.5,
  },
  {
    type: 'slider',
    key: 'spotY',
    label: 'Spotlight Y',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.35,
  },
  {
    type: 'slider',
    key: 'spotSize',
    label: 'Spotlight Size',
    min: 0.2,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.6,
  },
  // Granularity scales the number of glow rings (smoothness of falloff).
  granularityParam({ label: 'Glow Granularity' }),
];

/**
 * Soft spotlight foundation — a single elliptical pool of light blooming from
 * an off-center point against a darker surround, the look of a stage
 * spotlight. Distinct from radial wash: an explicit lit/unlit two-tone with a
 * tight, bright core and broad soft surround.
 */
// scheme-mode: semantic — dark surround + bright lit-core fg tones
export const softSpotlightFoundation: PatternGenerator = {
  name: 'soft-spotlight-foundation',
  displayName: 'Soft Spotlight Foundation',
  description: 'Single soft pool of light against a darker surround',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const spotX = getParam(options, paramDefs, 'spotX');
    const spotY = getParam(options, paramDefs, 'spotY');
    const spotSize = getParam(options, paramDefs, 'spotSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Surround (dark) + light (bright) tones; consume rand() unconditionally.
    const darkIdx = Math.floor(rand() * fgColors.length);
    const lightIdx = Math.floor(rand() * fgColors.length);
    const dark = fgColors[darkIdx % fgColors.length];
    const light = fgColors[(lightIdx + 1) % fgColors.length];

    // Fill the surround unconditionally so the field is never empty.
    ctx.fillStyle = dark;
    ctx.fillRect(0, 0, width, height);

    const cx = spotX * width;
    const cy = spotY * height;
    const minDim = Math.min(width, height);
    const maxR = spotSize * minDim * 1.4 || 1;

    // Concentric rings outer→inner; bright core drawn last.
    const rings = Math.max(16, Math.round(72 * granularity));
    for (let i = rings; i >= 0; i--) {
      const t0 = i / rings;
      // Smooth-ish falloff (ease) so the core is tight and the edge soft.
      const t = t0 * t0;
      ctx.fillStyle = lerpColor(light, dark, t);
      ctx.beginPath();
      ctx.arc(cx, cy, t0 * maxR, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
