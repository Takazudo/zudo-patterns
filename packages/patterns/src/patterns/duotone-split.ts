import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Angle of the dividing line, in degrees.
  { type: 'slider', key: 'splitAngle', label: 'Split Angle', min: 0, max: 180, step: 5, defaultValue: 35 },
  // Fractional position of the split along the diagonal (0 = top-left, 1 = bottom-right).
  { type: 'slider', key: 'splitPosition', label: 'Split Position', min: 0.2, max: 0.8, step: 0.02, defaultValue: 0.5 },
  // Granularity controls the blend-band resolution (number of ramp slabs across the seam).
  granularityParam({ label: 'Seam Resolution' }),
];

/**
 * Duotone Split — the canvas is divided into two flat color fields by a single
 * tilted line, with a narrow soft-blend band along the seam. A bold two-tone
 * base background reminiscent of duotone print and split-complementary posters.
 */
// scheme-mode: minimal-2 — exactly two fields (bg + one fg) plus a blend seam
export const duotoneSplit: PatternGenerator = {
  name: 'duotone-split',
  displayName: 'Duotone Split',
  description: 'Two flat color fields divided by a tilted line with a soft blend seam — a bold two-tone base',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const splitAngleDeg = getParam(options, paramDefs, 'splitAngle');
    const splitPosition = getParam(options, paramDefs, 'splitPosition');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Two tones: the bg fill stays as field A; pick a contrasting fg as field B.
    const colorA = bg;
    const pickIdx = Math.floor(rand() * fgColors.length);
    const colorB = fgColors[pickIdx % fgColors.length];

    const rad = (splitAngleDeg * Math.PI) / 180;
    // Unit normal of the dividing line (the axis the gradient runs along).
    const nx = Math.cos(rad);
    const ny = Math.sin(rad);
    // Tangent direction of the line (perpendicular to the normal).
    const tx = -ny;
    const ty = nx;

    const cx = width / 2;
    const cy = height / 2;
    const diag = Math.sqrt(width * width + height * height);
    // Signed-distance from canvas center to the seam along the normal.
    const seamOffset = (splitPosition - 0.5) * diag;

    // Paint colorA over the whole field (already filled by setupPatternRender via bg,
    // but re-assert in case colorA differs from the literal bg fill region needs).
    ctx.fillStyle = colorA;
    ctx.fillRect(0, 0, width, height);

    // Blend band half-width and slab count — granularity scales the resolution.
    const bandWidth = diag * 0.06;
    const slabCount = Math.max(8, Math.round(40 * granularity));
    const slabLen = diag; // each slab spans well beyond the canvas along the tangent

    // 1) Solid colorB half: a big quad covering everything past the seam + band.
    {
      const baseD = seamOffset + bandWidth;
      const bx = cx + nx * baseD;
      const by = cy + ny * baseD;
      ctx.fillStyle = colorB;
      ctx.beginPath();
      ctx.moveTo(bx - tx * slabLen, by - ty * slabLen);
      ctx.lineTo(bx + tx * slabLen, by + ty * slabLen);
      ctx.lineTo(bx + tx * slabLen + nx * diag, by + ty * slabLen + ny * diag);
      ctx.lineTo(bx - tx * slabLen + nx * diag, by - ty * slabLen + ny * diag);
      ctx.closePath();
      ctx.fill();
    }

    // 2) Soft blend band: thin slabs ramping colorA → colorB across the seam.
    const slabThickness = (2 * bandWidth) / slabCount + 1;
    for (let i = 0; i < slabCount; i++) {
      const t = i / (slabCount - 1);
      const d = seamOffset - bandWidth + t * (2 * bandWidth);
      const color = lerpColor(colorA, colorB, t);
      const mx = cx + nx * d;
      const my = cy + ny * d;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(mx - tx * slabLen, my - ty * slabLen);
      ctx.lineTo(mx + tx * slabLen, my + ty * slabLen);
      ctx.lineTo(mx + tx * slabLen + nx * slabThickness, my + ty * slabLen + ny * slabThickness);
      ctx.lineTo(mx - tx * slabLen + nx * slabThickness, my - ty * slabLen + ny * slabThickness);
      ctx.closePath();
      ctx.fill();
    }
  },
};
