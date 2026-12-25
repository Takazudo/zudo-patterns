import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shardCount', label: 'Shard Count (Granularity)', min: 12, max: 120, step: 1, defaultValue: 46 },
  { type: 'slider', key: 'parallax', label: 'Stereo Offset', min: 2, max: 24, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'sizeSpread', label: 'Size Spread', min: 0.3, max: 1.4, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'ghostAlpha', label: 'Ghost Opacity', min: 0.2, max: 0.7, step: 0.05, defaultValue: 0.45 },
  colorOffsetParam(),
];

/**
 * Anaglyph depth shards — scattered triangular shards each rendered as a
 * red/cyan stereo pair: a shard's two ghost copies are split apart along x by a
 * parallax offset scaled by the shard's depth, mimicking a 3D anaglyph. Shards
 * are drawn back-to-front (deepest = smallest, dimmest first) so foreground
 * shards with larger parallax sit on top. Each ghost is alpha-blended so the
 * overlapping region reads as the solid (in-focus) core.
 */
// scheme-mode: minimal-2 — red/cyan-style stereo pair from two fg colors
export const anaglyphDepthShards: PatternGenerator = {
  name: 'anaglyph-depth-shards',
  displayName: 'Anaglyph Depth Shards',
  description: 'Red/cyan stereo-pair triangular shards with depth parallax',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset')) % fgColors.length;
    const left = fgColors[colorOffset % fgColors.length];
    const right = fgColors[(colorOffset + 1) % fgColors.length];

    const shardCount = Math.round(getParam(options, paramDefs, 'shardCount'));
    const parallax = getParam(options, paramDefs, 'parallax');
    const sizeSpread = getParam(options, paramDefs, 'sizeSpread');
    const ghostAlpha = getParam(options, paramDefs, 'ghostAlpha');

    const baseSize = (Math.min(width, height) / 9) * sizeSpread;

    type Shard = { x: number; y: number; depth: number; r: number; a1: number; a2: number; a3: number };
    const shards: Shard[] = [];
    for (let i = 0; i < shardCount; i++) {
      shards.push({
        x: rand() * width,
        y: rand() * height,
        depth: rand(),
        r: baseSize * (0.4 + rand()),
        a1: rand() * Math.PI * 2,
        a2: rand() * Math.PI * 2,
        a3: rand() * Math.PI * 2,
      });
    }

    // Painter's algorithm: deepest (depth→0) drawn first.
    shards.sort((a, b) => a.depth - b.depth);

    for (const s of shards) {
      const off = parallax * (0.3 + s.depth);
      if (s.x + s.r + off < 0 || s.x - s.r - off > width || s.y + s.r < 0 || s.y - s.r > height) continue;

      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = withAlpha(left, ghostAlpha);
      triangle(ctx, s.x - off, s.y, s.r, s.a1, s.a2, s.a3);
      ctx.fillStyle = withAlpha(right, ghostAlpha);
      triangle(ctx, s.x + off, s.y, s.r, s.a1, s.a2, s.a3);
    }
    ctx.globalCompositeOperation = 'source-over';
  },
};

function triangle(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  a1: number,
  a2: number,
  a3: number,
): void {
  ctx.beginPath();
  ctx.moveTo(cx + Math.cos(a1) * r, cy + Math.sin(a1) * r);
  ctx.lineTo(cx + Math.cos(a2) * r, cy + Math.sin(a2) * r);
  ctx.lineTo(cx + Math.cos(a3) * r, cy + Math.sin(a3) * r);
  ctx.closePath();
  ctx.fill();
}
