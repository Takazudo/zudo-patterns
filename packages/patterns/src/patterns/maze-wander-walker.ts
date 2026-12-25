import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'trailWidth',
    label: 'Trail Width',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.28,
  },
  granularityParam(),
];

/**
 * maze-wander-walker — a faint static maze grid through whose corridors a glowing
 * walker wanders, leaving a fading luminous trail that dissolves behind it. The
 * walker follows a fixed closed circuit (Lissajous-style) so it never leaves the
 * board and always returns to its start.
 *
 * Motion: the walker's position along its closed circuit advances exactly one
 * full lap over the 4s loop, so t=0 ≡ t=4s (seamless). The trail is sampled as a
 * comet behind the head. rand only seeds the faint maze backdrop; the walk is
 * time-driven.
 */
// scheme-mode: indexed — maze backdrop, trail, and bright walker head use distinct fgColors
export const mazeWanderWalker: PatternGenerator = {
  name: 'maze-wander-walker',
  displayName: 'Maze Wander Walker',
  description: 'A glowing walker wanders a faint maze, trailing a luminous comet tail that dissolves behind it on a closed loop',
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
    const trailWidth = getParam(options, paramDefs, 'trailWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const mazeColor = palette[0];
    const trailColor = palette[palette.length > 1 ? 1 : 0];
    const headColor = palette[palette.length > 2 ? 2 : palette.length - 1];

    // Granularity scales maze cell count.
    const cols = Math.max(2, Math.round(8 * granularity));
    const cell = width / cols;
    const rows = Math.ceil(height / cell) + 4;
    const lw = Math.max(1, cell * 0.1);

    // Faint static maze backdrop — structural rand only.
    ctx.strokeStyle = lerpColor(bg, mazeColor, 0.4);
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols + 4; col++) {
        const x = col * cell;
        const y = row * cell;
        ctx.beginPath();
        if (rand() < 0.5) {
          ctx.moveTo(x, y);
          ctx.lineTo(x + cell, y + cell);
        } else {
          ctx.moveTo(x + cell, y);
          ctx.lineTo(x, y + cell);
        }
        ctx.stroke();
      }
    }

    // Closed circuit (a 2:3 Lissajous loop) that the walker laps once per loop.
    const phase = loopPhase(options.timeSec, 4, 1);
    const mx = width * 0.42;
    const my = height * 0.42;
    const cx = width / 2;
    const cy = height / 2;
    const walkRadius = trailWidth * cell + cell * 0.5;

    const walkerAt = (t: number) => ({
      x: cx + mx * Math.sin(2 * t),
      y: cy + my * Math.sin(3 * t),
    });

    // Comet trail behind the head, fading to the backdrop.
    const tailSteps = 28;
    const tailSpan = Math.PI * 0.9;
    for (let s = tailSteps; s >= 0; s--) {
      const t = phase - (s / tailSteps) * tailSpan;
      const pt = walkerAt(t);
      const fade = 1 - s / tailSteps;
      ctx.fillStyle = lerpColor(bg, trailColor, fade * 0.85);
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, walkRadius * (0.4 + 0.6 * fade), 0, Math.PI * 2);
      ctx.fill();
    }

    // Bright walker head.
    const head = walkerAt(phase);
    ctx.fillStyle = headColor;
    ctx.beginPath();
    ctx.arc(head.x, head.y, walkRadius, 0, Math.PI * 2);
    ctx.fill();
  },
};
