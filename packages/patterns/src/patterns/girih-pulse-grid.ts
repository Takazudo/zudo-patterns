import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'sides',
    label: 'Knot Sides',
    min: 5,
    max: 12,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'waveCycles',
    label: 'Wave Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * girih-pulse-grid — a regular grid of polygonal girih knots that scale up and
 * down in a radial ripple emanating from the canvas center, so knots near the
 * middle swell first and the pulse spreads outward across the lattice.
 *
 * Motion: each knot's scale = 1 + sin(phase − distance·k); the travelling ripple
 * is driven by phase and repeats exactly at t=4s.
 */
// scheme-mode: indexed — knots take fgColors by grid position
export const girihPulseGrid: PatternGenerator = {
  name: 'girih-pulse-grid',
  displayName: 'Girih Pulse Grid',
  description: 'A lattice of polygonal girih knots that swell and shrink in a radial ripple spreading outward from the center across the tiling',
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
    const sides = Math.round(getParam(options, paramDefs, 'sides'));
    const waveCycles = Math.round(getParam(options, paramDefs, 'waveCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, waveCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cell = Math.max(16, (Math.min(width, height) / 4) / granularity);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const cx = width / 2;
    const cy = height / 2;
    const ripple = (Math.PI * 4) / Math.hypot(width, height);
    const n = palette.length;
    const pick = (i: number): string => palette[((i % n) + n) % n];

    ctx.lineWidth = Math.max(1, cell * 0.045);
    ctx.lineJoin = 'round';

    for (let gy = -2; gy < rows; gy++) {
      for (let gx = -2; gx < cols; gx++) {
        const px = gx * cell + cell / 2;
        const py = gy * cell + cell / 2;
        const dist = Math.hypot(px - cx, py - cy);
        const scale = 0.55 + 0.4 * (0.5 + 0.5 * Math.sin(phase - dist * ripple));
        const r = cell * 0.46 * scale;
        ctx.fillStyle = pick(gx + gy * cols);
        ctx.strokeStyle = pick(gx + gy * cols + 1);

        // a regular polygonal girih knot with a concentric inner ring
        ctx.beginPath();
        for (let s = 0; s <= sides; s++) {
          const a = (s / sides) * Math.PI * 2 - Math.PI / 2;
          const x = px + Math.cos(a) * r;
          const y = py + Math.sin(a) * r;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        for (let s = 0; s <= sides; s++) {
          const a = (s / sides) * Math.PI * 2 - Math.PI / 2 + Math.PI / sides;
          const x = px + Math.cos(a) * r * 0.55;
          const y = py + Math.sin(a) * r * 0.55;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.stroke();
      }
    }
  },
};
