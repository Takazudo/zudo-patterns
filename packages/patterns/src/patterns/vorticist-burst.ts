import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'shardCount',
    label: 'Shard Count',
    type: 'slider',
    min: 4,
    max: 32,
    step: 1,
    defaultValue: 12,
  },
  {
    key: 'focusOffset',
    label: 'Vortex Offset',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.2,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales shard count.
  granularityParam(),
];

// scheme-mode: indexed
export const vorticistBurst: PatternGenerator = {
  name: 'vorticist-burst',
  displayName: 'Vorticist Burst',
  description: 'Angular machine-age shards radiating from an off-centre vortex, hard-edged planes interlocking in the jagged energy of a Wyndham Lewis Vorticist canvas.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const shardCount = Math.max(4, Math.round(getParam(options, paramDefs, 'shardCount') * granularity));
    const focusOffset = getParam(options, paramDefs, 'focusOffset');

    // Off-center focus
    const fx = width * (0.5 + (rand() * 2 - 1) * focusOffset);
    const fy = height * (0.5 + (rand() * 2 - 1) * focusOffset);

    const diag = Math.hypot(width, height) * 1.5;
    const angleStep = (Math.PI * 2) / shardCount;
    const startAngle = rand() * Math.PI * 2;

    // Per-shard angular jitter to create jagged irregular shards
    const jitters: number[] = [];
    for (let i = 0; i < shardCount; i++) {
      jitters.push((rand() - 0.5) * angleStep * 0.4);
    }

    for (let i = 0; i < shardCount; i++) {
      const a0 = startAngle + i * angleStep + jitters[i];
      const a1 = startAngle + (i + 1) * angleStep + jitters[(i + 1) % shardCount];

      const colorIdx = i % fgColors.length;
      ctx.fillStyle = fgColors[colorIdx];

      ctx.beginPath();
      ctx.moveTo(fx, fy);
      ctx.lineTo(fx + Math.cos(a0) * diag, fy + Math.sin(a0) * diag);
      // Straight line across far edge (hard-edged, no arc)
      ctx.lineTo(fx + Math.cos((a0 + a1) / 2) * diag * 1.1, fy + Math.sin((a0 + a1) / 2) * diag * 1.1);
      ctx.lineTo(fx + Math.cos(a1) * diag, fy + Math.sin(a1) * diag);
      ctx.closePath();
      ctx.fill();
    }
  },
};
