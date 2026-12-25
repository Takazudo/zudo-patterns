import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5)); // ~137.5deg

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'scaleCount',
    label: 'Scale Count',
    type: 'slider',
    min: 60,
    max: 220,
    step: 5,
    defaultValue: 130,
  },
  {
    key: 'scaleSize',
    label: 'Scale Size',
    type: 'slider',
    min: 0.6,
    max: 1.4,
    step: 0.05,
    defaultValue: 1,
  },
  {
    key: 'colorCycle',
    label: 'Color Cycle',
    type: 'slider',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 3,
  },
  colorOffsetParam(),
];

/**
 * Pinecone Scales — overlapping phyllotactic scales arranged on a Vogel spiral
 * (golden-angle sunflower lattice) that fills the canvas. Each scale is a small
 * shaded petal drawn outer-to-inner so the overlaps read as a layered cone.
 */
// scheme-mode: semantic — bg + phyllotactic scales from fg pool
export const pineconeScales: PatternGenerator = {
  name: 'pinecone-scales',
  displayName: 'Pinecone Scales',
  description: 'Overlapping woody scales spiraling outward like the surface of a pinecone',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const scaleSize = getParam(options, paramDefs, 'scaleSize');
    const colorCycle = Math.round(getParam(options, paramDefs, 'colorCycle'));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    // Element-count knob scaled by granularity^2 per spec, bounded by area.
    const baseCount = Math.round(getParam(options, paramDefs, 'scaleCount'));
    const maxByArea = Math.max(16, Math.floor((width * height) / 200));
    const count = Math.min(maxByArea, Math.round(baseCount * granularity * granularity));

    const cx = width / 2;
    const cy = height / 2;
    const colorStartRaw = Math.floor(rand() * fgColors.length);
    const colorStart = (colorStartRaw + colorOffset) % fgColors.length;
    const spin = rand() * Math.PI * 2;

    // Spread so the spiral reaches the canvas corners.
    const maxR = Math.hypot(width, height) / 2;
    const spacing = maxR / Math.sqrt(count);
    const scaleR = spacing * 1.2 * scaleSize;

    // Draw outermost-first (largest i) so inner scales overlap on top.
    for (let i = count - 1; i >= 0; i--) {
      const r = spacing * Math.sqrt(i + 0.5);
      const ang = i * GOLDEN_ANGLE + spin;
      const x = cx + Math.cos(ang) * r;
      const y = cy + Math.sin(ang) * r;
      if (x < -scaleR || x > width + scaleR || y < -scaleR || y > height + scaleR) continue;

      const color = fgColors[(colorStart + (i % colorCycle)) % fgColors.length];

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(ang + Math.PI / 2);

      // Scale petal: rounded shield with a shaded base.
      ctx.fillStyle = darken(color, 0.25);
      ctx.beginPath();
      ctx.ellipse(0, scaleR * 0.1, scaleR * 0.62, scaleR * 0.78, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.ellipse(0, -scaleR * 0.08, scaleR * 0.55, scaleR * 0.62, 0, 0, Math.PI * 2);
      ctx.fill();

      // Highlight tip.
      ctx.fillStyle = lighten(color, 0.3);
      ctx.beginPath();
      ctx.ellipse(0, -scaleR * 0.28, scaleR * 0.32, scaleR * 0.28, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }
  },
};
