import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'shapes',
    label: 'Shape Count',
    min: 8,
    max: 36,
    step: 1,
    defaultValue: 18,
  },
  granularityParam(),
];

/**
 * memphis-slide — 1980s Memphis-Milano confetti of circles, triangles and
 * squiggle bars that all slide diagonally across the canvas and wrap around,
 * giving the playful postmodern motif a continuous conveyor-belt drift.
 *
 * Motion: every shape's position is advanced by phase along a fixed diagonal
 * and wrapped modulo the canvas, with phase completing one loop over 4s so the
 * wrap is seamless. Shape kinds/sizes/colors are fixed by `rand` (structural).
 */
// scheme-mode: indexed — each Memphis shape picks an fgColor by index
export const memphisSlide: PatternGenerator = {
  name: 'memphis-slide',
  displayName: 'Memphis Slide',
  description: 'Memphis-Milano circles, triangles and squiggle bars sliding diagonally across the canvas on a wrapping conveyor drift',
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
    const rand = options.rand;

    const { width, height } = options;
    const shapes = Math.round(getParam(options, paramDefs, 'shapes'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales shape size. Shapes drift one full canvas span over the
    // loop and are drawn as a 2×2 wrap so they re-enter as they leave.
    const baseSize = (Math.min(width, height) / 8) * granularity;
    const drift = phase / (Math.PI * 2);

    type S = { x: number; y: number; kind: number; scale: number; color: string };
    const list: S[] = [];
    for (let i = 0; i < shapes; i++) {
      list.push({
        x: rand(),
        y: rand(),
        kind: Math.floor(rand() * 3),
        scale: 0.5 + rand() * 0.9,
        color: palette[Math.floor(rand() * palette.length)],
      });
    }

    for (const s of list) {
      const wrapX = ((s.x + drift) % 1) * width;
      const wrapY = ((s.y + drift * 0.6) % 1) * height;
      for (const ox of [0, -width]) {
        for (const oy of [0, -height]) {
          drawShape(ctx, s.kind, wrapX + ox, wrapY + oy, baseSize * s.scale, s.color);
        }
      }
    }
  },
};

function drawShape(
  ctx: CanvasRenderingContext2D,
  kind: number,
  cx: number,
  cy: number,
  size: number,
  color: string,
): void {
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  if (kind === 0) {
    ctx.beginPath();
    ctx.arc(cx, cy, size / 2, 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === 1) {
    ctx.beginPath();
    ctx.moveTo(cx, cy - size / 2);
    ctx.lineTo(cx + size / 2, cy + size / 2);
    ctx.lineTo(cx - size / 2, cy + size / 2);
    ctx.closePath();
    ctx.fill();
  } else {
    ctx.lineWidth = Math.max(2, size / 6);
    ctx.beginPath();
    const seg = size / 3;
    ctx.moveTo(cx - size / 2, cy);
    ctx.lineTo(cx - size / 2 + seg, cy - seg);
    ctx.lineTo(cx - size / 2 + seg * 2, cy + seg);
    ctx.lineTo(cx + size / 2, cy);
    ctx.stroke();
  }
}
