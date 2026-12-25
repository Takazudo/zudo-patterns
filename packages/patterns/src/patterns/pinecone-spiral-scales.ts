import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5)); // ~137.5° — phyllotactic divergence angle

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'scaleCount',
    label: 'Scales Per Cone',
    type: 'slider',
    min: 40,
    max: 200,
    step: 5,
    defaultValue: 110,
  },
  {
    key: 'scaleSize',
    label: 'Scale Size',
    type: 'slider',
    min: 0.6,
    max: 1.6,
    step: 0.05,
    defaultValue: 1,
  },
  {
    key: 'bandScale',
    label: 'Tint Band',
    type: 'slider',
    min: 1,
    max: 7,
    step: 1,
    defaultValue: 3,
  },
  colorOffsetParam(),
];

/**
 * Pinecone Spiral Scales — phyllotactic seed cones: overlapping rhombic scales
 * placed on a Vogel spiral (golden-angle divergence) so the parastichy spirals
 * emerge naturally, exactly as on a pinecone. A grid of cones tiles the canvas,
 * scales drawn inner-to-outer so outer scales overlap inner ones.
 */
// scheme-mode: semantic — bg + golden-spiral scales from fg pool
export const pineconeSpiralScales: PatternGenerator = {
  name: 'pinecone-spiral-scales',
  displayName: 'Pinecone Spiral Scales',
  description: 'Golden-angle phyllotactic cone scales forming natural spirals',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const scaleCount = Math.round(getParam(options, paramDefs, 'scaleCount'));
    const scaleSize = getParam(options, paramDefs, 'scaleSize');
    const bandScale = Math.round(getParam(options, paramDefs, 'bandScale'));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = (Math.min(width, height) / 2.5) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const coneR = cell * 0.46;
    const c = coneR / Math.sqrt(scaleCount); // Vogel spacing constant

    for (let r = -2; r < rows; r++) {
      for (let col = -2; col < cols; col++) {
        const cIdx = Math.floor(rand() * fgColors.length);
        const rot = rand() * Math.PI * 2;
        const cx = col * cell + cell / 2;
        const cy = r * cell + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        for (let i = 0; i < scaleCount; i++) {
          const radius = c * Math.sqrt(i);
          const a = i * GOLDEN_ANGLE + rot;
          const px = cx + Math.cos(a) * radius;
          const py = cy + Math.sin(a) * radius;
          const t = i / scaleCount;
          const sR = coneR * 0.11 * scaleSize * (0.5 + t * 0.7);
          const baseColor = fgColors[(cIdx + (i % bandScale) + colorOffset) % fgColors.length];

          // Rhombic scale oriented along the spiral radius.
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(a);
          ctx.fillStyle = baseColor;
          ctx.beginPath();
          ctx.moveTo(sR, 0);
          ctx.lineTo(0, sR * 0.7);
          ctx.lineTo(-sR, 0);
          ctx.lineTo(0, -sR * 0.7);
          ctx.closePath();
          ctx.fill();
          // Lit upper-left, shaded lower edge for relief.
          ctx.fillStyle = lighten(baseColor, 0.3);
          ctx.beginPath();
          ctx.moveTo(sR, 0);
          ctx.lineTo(0, -sR * 0.7);
          ctx.lineTo(-sR, 0);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = darken(baseColor, 0.5);
          ctx.lineWidth = Math.max(0.3, sR * 0.12);
          ctx.stroke();
          ctx.restore();
        }
      }
    }
  },
};
