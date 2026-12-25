import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'mirrors',
    label: 'Mirror Sectors',
    min: 6,
    max: 16,
    step: 2,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'spinCycles',
    label: 'Spin Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * kaleido-octagram-spin — a single octagram motif mirrored into an N-fold
 * kaleidoscope around the canvas center, with the whole symmetric field rotating
 * so reflected rays chase each other around the eight-point star.
 *
 * Motion: the global rotation of the mirrored sectors = loopPhase; an integer
 * number of turns per loop lands frame 0 ≡ frame at t=4s.
 */
// scheme-mode: indexed — each mirror sector pulls a successive fgColor
export const kaleidoOctagramSpin: PatternGenerator = {
  name: 'kaleido-octagram-spin',
  displayName: 'Kaleido Octagram Spin',
  description: 'An eight-point octagram mirrored into a kaleidoscope of sectors around the center, the whole symmetric field spinning so reflected rays chase each other',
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
    const mirrors = Math.round(getParam(options, paramDefs, 'mirrors'));
    const spinCycles = Math.round(getParam(options, paramDefs, 'spinCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, spinCycles);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(width, height) / 2;
    const rings = Math.max(3, Math.floor(5 * granularity));
    const sectorAngle = (Math.PI * 2) / mirrors;

    ctx.lineWidth = Math.max(1, maxR * 0.012);
    ctx.lineJoin = 'round';

    for (let m = 0; m < mirrors; m++) {
      const flip = m % 2 === 0 ? 1 : -1;
      const baseA = phase + m * sectorAngle;
      const color = palette[m % palette.length];
      ctx.strokeStyle = color;
      ctx.fillStyle = palette[(m + 2) % palette.length];

      for (let ring = 1; ring <= rings; ring++) {
        const rOuter = (ring / rings) * maxR;
        const rInner = ((ring - 0.5) / rings) * maxR;
        // an octagram wedge: alternating points within the sector
        ctx.beginPath();
        for (let p = 0; p <= 4; p++) {
          const localA = (p / 4) * sectorAngle * flip;
          const rad = p % 2 === 0 ? rOuter : rInner;
          const a = baseA + localA;
          const x = cx + Math.cos(a) * rad;
          const y = cy + Math.sin(a) * rad;
          if (p === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        if (ring % 2 === 0) ctx.fill();
        ctx.stroke();
      }
    }
  },
};
