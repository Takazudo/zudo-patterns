import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDensity',
    label: 'Weave Density',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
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

/**
 * strapwork-weave-glow — a basket-weave of over/under interlaced bands forming
 * a square knot grid, lit by a single warm glow that orbits the canvas on a
 * circular path, brightening whichever crossings it currently passes over.
 *
 * Motion: the glow's center = a point on a circle at angle = phase, orbiting once
 * per cycle, so the lit region returns to its t=0 location at t=4s.
 */
// scheme-mode: indexed — warp/weft bands take two fgColors; glow lerps brighter
export const strapworkWeaveGlow: PatternGenerator = {
  name: 'strapwork-weave-glow',
  displayName: 'Strapwork Weave Glow',
  description: 'An over-and-under basket weave of interlaced strapwork bands lit by a warm glow that orbits the canvas, brightening the crossings it passes',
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
    const gridDensity = Math.round(getParam(options, paramDefs, 'gridDensity'));
    const orbitCycles = Math.round(getParam(options, paramDefs, 'orbitCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, orbitCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cell = Math.max(14, (Math.min(width, height) / gridDensity) / granularity);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const bandW = cell * 0.32;

    const cx = width / 2;
    const cy = height / 2;
    const orbitR = Math.min(width, height) * 0.32;
    const gx = cx + Math.cos(phase) * orbitR;
    const gy = cy + Math.sin(phase) * orbitR;
    const glowR = Math.min(width, height) * 0.32;

    const warp = palette[0];
    const weft = palette[1 % palette.length];
    const hot = palette[2 % palette.length];

    ctx.lineCap = 'round';

    function glowAt(x: number, y: number): number {
      const d = Math.hypot(x - gx, y - gy);
      return Math.max(0, 1 - d / glowR);
    }

    // horizontal weft bands
    for (let r = -2; r < rows; r++) {
      const y = r * cell + cell / 2;
      for (let c = -2; c < cols; c++) {
        const x = c * cell;
        // weave: draw only where weft is "over" (even cells)
        if ((r + c) % 2 === 0) {
          const g = glowAt(x + cell / 2, y);
          ctx.strokeStyle = lerpColor(weft, hot, g);
          ctx.lineWidth = bandW * (1 + g * 0.5);
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + cell, y);
          ctx.stroke();
        }
      }
    }
    // vertical warp bands
    for (let c = -2; c < cols; c++) {
      const x = c * cell + cell / 2;
      for (let r = -2; r < rows; r++) {
        const y = r * cell;
        if ((r + c) % 2 === 1) {
          const g = glowAt(x, y + cell / 2);
          ctx.strokeStyle = lerpColor(warp, hot, g);
          ctx.lineWidth = bandW * (1 + g * 0.5);
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x, y + cell);
          ctx.stroke();
        }
      }
    }
  },
};
