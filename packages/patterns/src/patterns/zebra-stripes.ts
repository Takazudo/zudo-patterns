import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'waviness',
    label: 'Waviness',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  {
    // Stripe thickness as a fraction of band width (hardcoded-const was 0.6).
    type: 'slider',
    key: 'stripeThickness',
    label: 'Stripe Thickness',
    min: 0.1,
    max: 0.95,
    step: 0.05,
    defaultValue: 0.6,
  },
  colorOffsetParam(),
];

/**
 * Zebra Stripes — organic wavy animal stripes drawn with palette colors,
 * tapering at their ends. Each stripe is a noise-undulated vertical band whose
 * thickness pinches toward the top and bottom, mimicking a zebra coat.
 */
// scheme-mode: semantic
export const zebraStripes: PatternGenerator = {
  name: 'zebra-stripes',
  displayName: 'Zebra Stripes',
  description: 'Organic wavy tapering animal stripes from the palette',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const { width, height, rand } = options;

    const g = getParam(options, paramDefs, 'granularity');
    const waviness = getParam(options, paramDefs, 'waviness');
    const stripeThickness = getParam(options, paramDefs, 'stripeThickness');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const noise = createNoise2D(rand);
    const band = 30 / g;
    const baseThickness = band * stripeThickness;
    // HYBRID: the column grid is centered via centeredGridOrigin below, but the
    // wobble noise field folds granularity into its frequency (was 0.012 * g) at
    // a top-left-rooted coord. Route only the noise SAMPLE coord through
    // centeredCoord so the field zoom anchors at the canvas center too.
    // baseScale = 0.012 * minDim so (baseX/minDim)*baseScale === baseX*0.012 at g=1.
    const minDim = Math.min(width, height);
    const baseNoiseScale = 0.012 * minDim;
    const waveAmp = band * 0.9 * waviness;

    const colCount = Math.ceil(width / band) + 4;
    const step = Math.max(2, Math.min(6, 4 / g));

    // Anchor column grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, band);

    for (let i = -2; i < colCount; i++) {
      const idx = wrapIndex(i + colorOffset, fgColors.length);
      ctx.fillStyle = fgColors[idx];
      const baseX = i * band + ox;
      // Phase offset per stripe so waves don't align.
      const phase = rand() * 1000;

      for (let y = -step; y < height + step; y += step) {
        // Horizontal wobble from noise.
        const { wx, wy } = centeredCoord(baseX, y, width, height, minDim, baseNoiseScale, g);
        const wobble = noise(wx, wy + phase) * waveAmp;
        // Taper thickness toward top/bottom of canvas.
        const ty = y / height;
        const taper = Math.sin(Math.max(0, Math.min(1, ty)) * Math.PI);
        const thickness = baseThickness * (0.35 + 0.65 * taper);
        ctx.fillRect(baseX + wobble, y, thickness, step + 1);
      }
    }
  },
};
