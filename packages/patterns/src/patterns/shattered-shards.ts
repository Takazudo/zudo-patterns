import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'shardScale',
    label: 'Shard Scale',
    type: 'slider',
    min: 30,
    max: 120,
    step: 2,
    defaultValue: 60,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales shard cluster size.
  granularityParam(),
  {
    key: 'shardCount',
    label: 'Shards Per Burst',
    type: 'slider',
    min: 6,
    max: 20,
    step: 1,
    defaultValue: 12,
  },
  {
    key: 'sharpness',
    label: 'Sharpness',
    type: 'slider',
    min: 0.1,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
];

/**
 * Shattered Shards — angular glass shard fragments radiating out from impact
 * points scattered across the canvas. Each impact point fires a fan of thin
 * triangular shards at random angles, evoking shattered glass.
 */
// scheme-mode: semantic — dark backing from darkened bg, shards from fg pool
export const shatteredShards: PatternGenerator = {
  name: 'shattered-shards',
  displayName: 'Shattered Shards',
  description: 'Angular shard fragments radiating from impact points',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const shardScale = getParam(options, paramDefs, 'shardScale');
    const shardCount = Math.round(getParam(options, paramDefs, 'shardCount'));
    const sharpness = getParam(options, paramDefs, 'sharpness');

    const burstSpacing = shardScale * granularity;
    ctx.fillStyle = darken(bg, 0.55);
    ctx.fillRect(0, 0, width, height);

    const cols = Math.ceil(width / burstSpacing) + 4;
    const rows = Math.ceil(height / burstSpacing) + 4;

    // Center the shard burst lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, burstSpacing);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const jx = (rand() - 0.5) * burstSpacing;
        const jy = (rand() - 0.5) * burstSpacing;
        const cx = col * burstSpacing + burstSpacing / 2 + jx + ox;
        const cy = row * burstSpacing + burstSpacing / 2 + jy + oy;
        const baseAngle = rand() * Math.PI * 2;
        const reach = burstSpacing * (0.7 + rand() * 0.6);

        // Pre-draw all shard randoms unconditionally for PRNG stability.
        const angOffsets: number[] = [];
        const lengths: number[] = [];
        const colorIdxs: number[] = [];
        for (let s = 0; s < shardCount; s++) {
          angOffsets.push(rand() * (1 - sharpness) * 0.5);
          lengths.push(0.5 + rand() * 0.5);
          colorIdxs.push(Math.floor(rand() * fgColors.length));
        }

        if (cx < -burstSpacing * 2 || cx > width + burstSpacing * 2 ||
            cy < -burstSpacing * 2 || cy > height + burstSpacing * 2) continue;

        const sliceAng = (Math.PI * 2) / shardCount;
        for (let s = 0; s < shardCount; s++) {
          const a0 = baseAngle + s * sliceAng;
          const a1 = a0 + sliceAng * (0.4 + sharpness * 0.5);
          const len = reach * lengths[s];
          const off = angOffsets[s];
          const base = fgColors[Math.min(colorIdxs[s], fgColors.length - 1)];

          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(a0 + off) * len, cy + Math.sin(a0 + off) * len);
          ctx.lineTo(cx + Math.cos(a1 + off) * len * 0.85, cy + Math.sin(a1 + off) * len * 0.85);
          ctx.closePath();

          const grad = ctx.createLinearGradient(
            cx, cy,
            cx + Math.cos(a0) * len, cy + Math.sin(a0) * len,
          );
          grad.addColorStop(0, lighten(base, 0.3));
          grad.addColorStop(1, darken(base, 0.3));
          ctx.fillStyle = grad;
          ctx.fill();

          // Glint highlight on one edge
          ctx.strokeStyle = withAlpha(lighten(base, 0.6), 0.4);
          ctx.lineWidth = 0.6;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(a0 + off) * len, cy + Math.sin(a0 + off) * len);
          ctx.stroke();
        }
      }
    }
  },
};
