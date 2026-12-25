import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cells',
    label: 'Grid Cells',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * bauhaus-orbit — a Bauhaus / Kandinsky kinetic composition: a grid of cells,
 * each holding a primary-colour disc and bar that revolve around the cell's
 * centre, so the whole geometric vocabulary spins in lockstep like a clockwork
 * abstraction.
 *
 * Motion: each cell's disc orbits its centre at an angle set by phase, and the
 * bar rotates about the centre; phase completes one full revolution over the 4s
 * loop (loopPhase, cycles=1) for seamlessness. Per-cell colour/size are fixed.
 */
// scheme-mode: indexed — each orbiting element picks an fgColor by index
export const bauhausOrbit: PatternGenerator = {
  name: 'bauhaus-orbit',
  displayName: 'Bauhaus Orbit',
  description: 'A grid of Bauhaus cells where a primary-color disc orbits each center while a bar rotates about it, spinning like a clockwork abstraction',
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
    const baseCells = Math.round(getParam(options, paramDefs, 'cells'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity scales the grid resolution (more, smaller cells).
    const cells = Math.max(2, Math.round(baseCells * granularity));
    const cw = width / cells;
    const ch = height / cells;
    const cellMin = Math.min(cw, ch);

    const phase = loopPhase(options.timeSec, 4, 1);
    const palette = fgColors.length > 0 ? fgColors : [bg];

    for (let r = 0; r < cells + 4; r++) {
      for (let c = 0; c < cells + 4; c++) {
        const ccx = c * cw + cw / 2;
        const ccy = r * ch + ch / 2;
        const discColor = palette[Math.floor(rand() * palette.length)];
        const barColor = palette[Math.floor(rand() * palette.length)];
        const dir = rand() < 0.5 ? 1 : -1;
        const orbitR = cellMin * 0.22;

        // Rotating bar through the centre.
        ctx.save();
        ctx.translate(ccx, ccy);
        ctx.rotate(phase * dir);
        ctx.fillStyle = barColor;
        ctx.fillRect(-cellMin * 0.42, -cellMin * 0.06, cellMin * 0.84, cellMin * 0.12);
        ctx.restore();

        // Orbiting disc.
        const a = phase * dir;
        const dx = Math.cos(a) * orbitR;
        const dy = Math.sin(a) * orbitR;
        ctx.fillStyle = discColor;
        ctx.beginPath();
        ctx.arc(ccx + dx, ccy + dy, cellMin * 0.16, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
