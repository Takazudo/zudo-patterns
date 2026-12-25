import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'count',
    label: 'Sparkle Density',
    min: 12,
    max: 60,
    step: 1,
    defaultValue: 28,
  },
  {
    type: 'slider',
    key: 'driftCycles',
    label: 'Drift Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

function drawSparkle(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
): void {
  // Four-point sparkle: thin diagonals + a bright center cross.
  ctx.beginPath();
  ctx.moveTo(cx, cy - r);
  ctx.lineTo(cx + r * 0.18, cy - r * 0.18);
  ctx.lineTo(cx + r, cy);
  ctx.lineTo(cx + r * 0.18, cy + r * 0.18);
  ctx.lineTo(cx, cy + r);
  ctx.lineTo(cx - r * 0.18, cy + r * 0.18);
  ctx.lineTo(cx - r, cy);
  ctx.lineTo(cx - r * 0.18, cy - r * 0.18);
  ctx.closePath();
  ctx.fill();
}

/**
 * drifting-sparkle — a loose scatter of four-point sparkle glyphs that drift
 * steadily across the canvas and wrap around the edges, each also gently
 * twinkling in size. The seeded scatter positions are structural; the drift
 * and twinkle are time-driven, so the sparkles glide like dust in a light beam.
 *
 * Motion: a shared drift vector advances by whole canvas widths over the loop
 * (toroidal wrap) and each sparkle's size follows a phased sine — t=0 ≡ t=4s.
 */
// scheme-mode: indexed — each sparkle is tinted by a foreground color
export const driftingSparkle: PatternGenerator = {
  name: 'drifting-sparkle',
  displayName: 'Drifting Sparkle',
  description: 'A loose scatter of four-point sparkles that drift across the canvas and wrap at the edges while twinkling, like dust glinting in a light beam',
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
    const count = Math.round(getParam(options, paramDefs, 'count'));
    const cycles = Math.round(getParam(options, paramDefs, 'driftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const effCount = Math.max(8, Math.round(count * granularity));
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const phase = loopPhase(options.timeSec, 4, cycles);
    // Drift advances by whole widths/heights over the loop for seamless wrap.
    const driftX = (phase / (Math.PI * 2)) * width;
    const driftY = (phase / (Math.PI * 2)) * height * 0.4;

    // Structural scatter: positions + per-sparkle phase fixed by rand.
    for (let i = 0; i < effCount; i++) {
      const baseX = rand() * width;
      const baseY = rand() * height;
      const ph = rand() * Math.PI * 2;
      const sizeSeed = 0.4 + rand() * 0.6;
      const colorIdx = Math.floor(rand() * palette.length);

      const x = ((baseX + driftX) % width + width) % width;
      const y = ((baseY + driftY) % height + height) % height;
      const twinkle = 0.5 + 0.5 * Math.sin(phase + ph);
      const r = (4 + 7 * sizeSeed) * (0.5 + 0.5 * twinkle) * granularity;

      ctx.fillStyle = palette[colorIdx];
      ctx.globalAlpha = 0.4 + 0.6 * twinkle;
      drawSparkle(ctx, x, y, r);
    }
    ctx.globalAlpha = 1;
  },
};
