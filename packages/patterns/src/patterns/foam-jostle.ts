import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bubbleRows',
    label: 'Bubble Rows',
    min: 4,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'jostle',
    label: 'Jostle Amount',
    min: 0.05,
    max: 0.35,
    step: 0.01,
    defaultValue: 0.16,
  },
  granularityParam(),
];

/**
 * foam-jostle — a packed raft of soap-bubble discs that jostle in place, each
 * bubble nudging along its own tiny looped path while its radius gently
 * throbs. The packing stays roughly intact but the whole foam quivers and
 * settles, like the surface of agitated suds.
 *
 * Motion: each bubble offset = (cos,sin)(phase + bubblePhase)·amp and radius
 * throbs with sin(phase·2 + bubblePhase). phase loops a whole number of cycles
 * per 4s (seamless). Bubble grid + phases are fixed (rand only).
 */
// scheme-mode: indexed — each bubble cycles through fgColors with a lighter rim
export const foamJostle: PatternGenerator = {
  name: 'foam-jostle',
  displayName: 'Foam Jostle',
  description: 'A packed raft of soap-bubble discs that quiver in place, each bubble nudging along a tiny loop while its radius throbs, like the surface of agitated suds settling',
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

    const { width, height, rand } = options;
    const bubbleRows = Math.round(getParam(options, paramDefs, 'bubbleRows'));
    const jostle = getParam(options, paramDefs, 'jostle');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the cell size: higher granularity = smaller, denser bubbles.
    const cell = (Math.min(width, height) / bubbleRows) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rowCount = Math.ceil(height / cell) + 4;
    const baseR = cell * 0.52;
    const amp = jostle * cell;

    let ci = 0;
    for (let row = -2; row < rowCount; row++) {
      const offset = (row & 1) ? cell * 0.5 : 0;
      for (let col = -2; col < cols; col++) {
        const homeX = col * cell + offset + cell * 0.5;
        const homeY = row * cell + cell * 0.5;
        // Fixed per-bubble phase (rand only) — motion is time-driven below.
        const ph = rand() * Math.PI * 2;
        const ox = Math.cos(phase + ph) * amp;
        const oy = Math.sin(phase + ph) * amp;
        const r = baseR * (1 + 0.18 * Math.sin(phase * 2 + ph));
        const color = palette[ci % palette.length];
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(homeX + ox, homeY + oy, r, 0, Math.PI * 2);
        ctx.fill();
        // Bright rim highlight to read as a soap film.
        ctx.strokeStyle = 'rgba(255,255,255,0.45)';
        ctx.lineWidth = Math.max(0.5, r * 0.08);
        ctx.beginPath();
        ctx.arc(homeX + ox, homeY + oy, r * 0.85, 0, Math.PI * 2);
        ctx.stroke();
        ci++;
      }
    }
  },
};
