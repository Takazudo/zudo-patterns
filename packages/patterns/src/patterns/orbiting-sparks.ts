import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Hub Columns',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'sparks',
    label: 'Sparks per Hub',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'orbitCycles',
    label: 'Orbit Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

function drawSpark(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
): void {
  // Tiny four-point star spark.
  ctx.beginPath();
  for (let p = 0; p < 8; p++) {
    const rr = p % 2 === 0 ? r : r * 0.35;
    const a = (p / 8) * Math.PI * 2 - Math.PI / 2;
    const x = cx + Math.cos(a) * rr;
    const y = cy + Math.sin(a) * rr;
    if (p === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();
}

/**
 * orbiting-sparks — a grid of hub centers, each ringed by several small star
 * sparks that orbit their hub like electrons around a nucleus. Sparks are evenly
 * spaced around each ring (structural count) and revolve together; their size
 * breathes slightly as they sweep, and a faint cross marks each hub.
 *
 * Motion: orbit angle = loopPhase + per-spark spacing; integer cycles over 4s
 * make t=0 ≡ t=4s (seamless revolution).
 */
// scheme-mode: indexed — each spark ring draws a foreground color per hub
export const orbitingSparks: PatternGenerator = {
  name: 'orbiting-sparks',
  displayName: 'Orbiting Sparks',
  description: 'A grid of hubs each ringed by small star sparks that revolve around their center like electrons, breathing in size as they sweep, with a faint cross at each hub',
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
    const cols = Math.round(getParam(options, paramDefs, 'cols'));
    const sparks = Math.round(getParam(options, paramDefs, 'sparks'));
    const cycles = Math.round(getParam(options, paramDefs, 'orbitCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const effCols = Math.max(2, Math.round(cols * granularity));
    const cell = width / effCols;
    const rows = Math.ceil(height / cell) + 4;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const phase = loopPhase(options.timeSec, 4, cycles);
    const orbitR = cell * 0.32;
    const sparkR = cell * 0.1;
    const hubArm = cell * 0.12;
    const hubThick = cell * 0.04;

    for (let gy = -2; gy < rows; gy++) {
      for (let gx = -2; gx < effCols + 2; gx++) {
        const hx = gx * cell + cell / 2;
        const hy = gy * cell + cell / 2;
        // Faint hub cross.
        ctx.fillStyle = palette[0];
        ctx.globalAlpha = 0.4;
        ctx.fillRect(hx - hubArm, hy - hubThick / 2, hubArm * 2, hubThick);
        ctx.fillRect(hx - hubThick / 2, hy - hubArm, hubThick, hubArm * 2);
        ctx.globalAlpha = 1;

        ctx.fillStyle = palette[((gx + gy * 2 + 5) % palette.length + palette.length) % palette.length];
        for (let k = 0; k < sparks; k++) {
          const a = phase + (k / sparks) * Math.PI * 2;
          const sx = hx + Math.cos(a) * orbitR;
          const sy = hy + Math.sin(a) * orbitR;
          const breathe = 0.7 + 0.3 * Math.sin(phase * 2 + k);
          drawSpark(ctx, sx, sy, sparkR * breathe);
        }
      }
    }
  },
};
