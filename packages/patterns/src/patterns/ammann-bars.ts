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
];

/**
 * Ammann Bar Grid — five interleaved families of straight ruling lines at
 * 45-degree increments with Fibonacci-spaced (long/short) gaps.
 * The musical-sequence skeleton that forces octagonal aperiodic order.
 */
// scheme-mode: minimal-2
export const ammannBars: PatternGenerator = {
  name: 'ammann-bars',
  displayName: 'Ammann Bar Grid',
  description:
    'Five interleaved families of straight ruling lines crossing at eight-fold angles, the hidden musical-sequence skeleton that forces an octagonal aperiodic order.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    // Base spacing — Fibonacci ratio (short/long ≈ 1/φ)
    const phi = (1 + Math.sqrt(5)) / 2;
    const baseSpacing = (Math.min(width, height) / 12) / granularity;
    const shortGap = baseSpacing;
    const longGap = baseSpacing * phi;

    const lineColor = fgColors[0];
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = Math.max(0.5, baseSpacing * 0.07);

    // Draw 4 families at 0, 45, 90, 135 deg
    const familyAngles = [0, Math.PI / 4, Math.PI / 2, (3 * Math.PI) / 4];
    const diagonal = Math.sqrt(width * width + height * height);

    for (const angle of familyAngles) {
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const perp_cos = Math.cos(angle + Math.PI / 2);
      const perp_sin = Math.sin(angle + Math.PI / 2);

      // Project canvas extent along perpendicular to determine range
      const extent = diagonal / 2 + Math.max(longGap, shortGap) * 2;
      let offset = -extent;
      let fibStep = 0;
      // Walk along perpendicular direction with Fibonacci spacing
      while (offset <= extent) {
        const gap = fibStep % 2 === 0 ? longGap : shortGap;
        fibStep++;

        // Center the line family on canvas center
        const lx = width / 2 + offset * perp_cos;
        const ly = height / 2 + offset * perp_sin;

        // Draw line across entire canvas
        ctx.beginPath();
        ctx.moveTo(lx - diagonal * cos, ly - diagonal * sin);
        ctx.lineTo(lx + diagonal * cos, ly + diagonal * sin);
        ctx.stroke();

        offset += gap;
      }
    }
  },
};
