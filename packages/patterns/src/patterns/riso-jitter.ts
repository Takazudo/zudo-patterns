import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'blobSpacing',
    label: 'Blob Spacing',
    min: 10,
    max: 32,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'jitterCycles',
    label: 'Jitter Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * riso-jitter — two flat risograph ink layers (the same blob grid printed twice in
 * different colors) that drift out of register and back, the classic mis-aligned
 * riso "ghost" wobble. Distinct from the static `riso-misregister` member: the
 * offset breathes continuously instead of being baked at a single fixed shift.
 *
 * Motion: the ghost layer's displacement grows as (1−cos(phase))/2 (max mis-register
 * at the loop midpoint, perfectly registered at t=0 and t=4s) and rides a rotating
 * direction, so the loop is seamless yet the still-frame and mid-loop frame differ.
 */
// scheme-mode: two-tone — layer A is fg[0], the offset ghost layer is fg[1]
export const risoJitter: PatternGenerator = {
  name: 'riso-jitter',
  displayName: 'Riso Jitter',
  description: 'Two risograph ink layers of the same blob grid that drift out of register and snap back, wobbling like a mis-aligned two-pass print run',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = Math.max(6, getParam(options, paramDefs, 'blobSpacing') / granularity);
    const jitterCycles = Math.round(getParam(options, paramDefs, 'jitterCycles'));

    const phase = loopPhase(options.timeSec, 4, jitterCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];
    const inkA = palette[0];
    const inkB = palette[1 % palette.length];

    const amp = spacing * 0.6;
    // Magnitude peaks at the loop midpoint (1−cos), direction rotates one turn.
    const mag = ((1 - Math.cos(phase)) / 2) * amp;
    const offX = Math.cos(phase) * mag;
    const offY = Math.sin(phase) * mag;

    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;
    const r = spacing * 0.4;

    const drawLayer = (ink: string, dx: number, dy: number): void => {
      ctx.fillStyle = ink;
      for (let gy = 0; gy < rows; gy++) {
        for (let gx = 0; gx < cols; gx++) {
          const cx = gx * spacing + spacing / 2 + dx;
          const cy = gy * spacing + spacing / 2 + dy;
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };

    drawLayer(inkA, 0, 0);
    ctx.globalAlpha = 0.7;
    drawLayer(inkB, offX, offY);
    ctx.globalAlpha = 1;
  },
};
