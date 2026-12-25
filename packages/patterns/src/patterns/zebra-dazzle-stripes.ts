import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'waviness',
    label: 'Stripe Waviness',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  {
    key: 'flowScale',
    label: 'Flow Scale',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.1,
    defaultValue: 1.6,
  },
  {
    key: 'thickVary',
    label: 'Thickness Variation',
    type: 'slider',
    min: 0,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.4,
  },
  colorOffsetParam(),
];

/**
 * Zebra Dazzle Stripes — wavy black-and-light zebra banding where each row of
 * pixels picks its stripe phase from a smooth noise field, so the stripes flow,
 * pinch, and fork like a real zebra's flank (the "dazzle" disruptive pattern).
 */
// scheme-mode: minimal-2 — alternating two-tone zebra bands from fg pool
export const zebraDazzleStripes: PatternGenerator = {
  name: 'zebra-dazzle-stripes',
  displayName: 'Zebra Dazzle Stripes',
  description: 'Flowing wavy zebra bands that pinch and fork across the canvas',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const waviness = getParam(options, paramDefs, 'waviness');
    const flowScale = getParam(options, paramDefs, 'flowScale');
    const thickVary = getParam(options, paramDefs, 'thickVary');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const noise = createNoise2D(rand);
    // Consume rand() unconditionally for stability regardless of branch use.
    const phase = rand() * 1000;

    const stripeWidth = (Math.min(width, height) / 18) / granularity;
    const noiseScale = (flowScale * granularity) / Math.max(width, height);

    const darkBand = fgColors[colorOffset % fgColors.length];
    const lightBand = fgColors[(colorOffset + 2) % fgColors.length];

    // Vertical strips: each x-column gets a noise-warped horizontal stripe phase.
    const step = 2;
    for (let x = 0; x < width; x += step) {
      for (let y = 0; y < height; y += step) {
        const warp = noise((x + phase) * noiseScale * 6, y * noiseScale * 2) * waviness;
        const thick = 1 + noise(x * noiseScale * 3, (y + phase) * noiseScale * 3) * thickVary;
        const band = Math.floor((x / (stripeWidth * thick)) + warp * 4);
        ctx.fillStyle = band % 2 === 0 ? darkBand : lightBand;
        ctx.fillRect(x, y, step, step);
      }
    }
  },
};
