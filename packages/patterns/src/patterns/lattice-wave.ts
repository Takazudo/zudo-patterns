import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'waveAmp',
    label: 'Wave Height',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * lattice-wave — a square lattice of dots that bob vertically as a diagonal
 * sine wave travels across the field, the displacement sweeping from the
 * top-left corner toward the bottom-right so the whole grid ripples like cloth.
 *
 * Motion: each dot's y-offset = amp·sin(gridPos − phase); phase advances integer
 * cycles over 4s so the wave front returns to its start at t=4s (seamless).
 */
// scheme-mode: indexed — dots cycle fg[0]/fg[1] by column for a woven look
export const latticeWave: PatternGenerator = {
  name: 'lattice-wave',
  displayName: 'Lattice Wave',
  description: 'A grid of dots that bob up and down as a diagonal sine wave travels from corner to corner, rippling the whole lattice like a sheet of cloth caught in a breeze',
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
    const waveAmp = Math.round(getParam(options, paramDefs, 'waveAmp'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const colorA = fgColors[0] ?? bg;
    const colorB = fgColors[1] ?? colorA;

    const cell = Math.max(8, 20 / granularity);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const phase = loopPhase(options.timeSec, 4, 1);
    const amp = waveAmp * (cell / 6);

    for (let c = -2; c < cols; c++) {
      for (let r = -2; r < rows; r++) {
        const x = c * cell + ox;
        const baseY = r * cell + oy;
        // Diagonal traveling wave: position along the (1,1) direction.
        const along = (c + r) * 0.6;
        const dy = amp * Math.sin(along - phase);
        ctx.fillStyle = withAlpha((c + r) % 2 === 0 ? colorA : colorB, 0.85);
        ctx.beginPath();
        ctx.arc(x, baseY + dy, Math.max(1.2, cell * 0.16), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
