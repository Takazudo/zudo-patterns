import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions (Granularity)',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    // Number of fading echo copies drawn behind each shard head.
    key: 'echoCount',
    label: 'Echo Count',
    type: 'slider',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  {
    // Max trail length as a multiple of cell size — the differential trail length
    // (scaled per-shard by a seeded depth) is the parallax depth cue.
    key: 'maxTrail',
    label: 'Max Trail Length',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.1,
    defaultValue: 2,
  },
  {
    // How fast each successive echo fades toward the background.
    key: 'fadeRate',
    label: 'Echo Fade Rate',
    type: 'slider',
    min: 0.3,
    max: 0.95,
    step: 0.05,
    defaultValue: 0.6,
  },
];

/**
 * Echo Trail Shards — a field of angular shards, each repeated as a fading echo
 * trail offset by a depth-proportional distance. Nearer shards (larger seeded
 * depth) leave longer, more-offset trails; farther ones barely smear — a frozen
 * snapshot of parallax motion where the differential trail length encodes depth.
 * Faint far echoes are painted first, the crisp head last.
 */
// scheme-mode: semantic — bg + shard/echo colors from fg pool
export const echoTrailShards: PatternGenerator = {
  name: 'echo-trail-shards',
  displayName: 'Echo Trail Shards',
  description: 'Angular shards each smeared into a fading echo trail whose length encodes depth — frozen parallax motion',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = Math.max(2, Math.round(getParam(options, paramDefs, 'gridDivisions')));
    const echoCount = Math.max(1, Math.round(getParam(options, paramDefs, 'echoCount')));
    const maxTrail = getParam(options, paramDefs, 'maxTrail');
    const fadeRate = getParam(options, paramDefs, 'fadeRate');

    const cell = Math.max(width, height) / gridDivisions;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const shardSize = cell * 0.5;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2;
        const cy = row * cell + cell / 2;

        // Consume rand() UNCONDITIONALLY — per-shard depth, direction, color, jitter.
        const depth = rand(); // 0 = far/slow, 1 = near/fast
        const angle = rand() * Math.PI * 2;
        const colorIdx = Math.floor(rand() * fgColors.length);
        const jitterX = (rand() - 0.5) * cell * 0.3;
        const jitterY = (rand() - 0.5) * cell * 0.3;

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const color = fgColors[colorIdx % fgColors.length];
        // Differential trail length: nearer (high depth) shards travel farther.
        const trailLen = cell * maxTrail * depth;
        const dx = Math.cos(angle);
        const dy = Math.sin(angle);
        const ax = cx + jitterX;
        const ay = cy + jitterY;

        // Draw faint far echoes first, crisp head last (back-to-front).
        for (let e = echoCount; e >= 0; e--) {
          const frac = echoCount === 0 ? 0 : e / echoCount;
          const ex = ax - dx * trailLen * frac;
          const ey = ay - dy * trailLen * frac;
          const alpha = Math.pow(fadeRate, e);
          ctx.fillStyle = withAlpha(color, alpha);
          drawShard(ctx, ex, ey, shardSize, angle);
        }
      }
    }
  },
};

function drawShard(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  angle: number,
): void {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  // Perpendicular for the shard's width.
  const px = -dy;
  const py = dx;
  const half = size * 0.4;
  ctx.beginPath();
  ctx.moveTo(cx + dx * size, cy + dy * size);
  ctx.lineTo(cx + px * half, cy + py * half);
  ctx.lineTo(cx - dx * size * 0.5, cy - dy * size * 0.5);
  ctx.lineTo(cx - px * half, cy - py * half);
  ctx.closePath();
  ctx.fill();
}
