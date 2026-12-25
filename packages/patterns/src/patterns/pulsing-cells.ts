import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'density',
    label: 'Cell Density',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
    // Structural motion-rate choice — kept deterministic so the loop phase is stable.
  },
  granularityParam(),
];

/**
 * pulsing-cells — a microscope-slide field of round biological cells, each with
 * a nucleus, packed on a jittered lattice. Cells swell and shrink out of phase
 * like a living tissue under a lens; the nucleus pulses on its own slower beat.
 *
 * Motion: per-cell radius = base·(1 + 0.3·sin(phase + cellPhase)) where the
 * cellPhase is derived from lattice index (deterministic), so the tissue
 * shimmers rather than pulsing as one; the nucleus beats at double rate on an
 * integer phase multiple so the loop stays seamless at t=4s. rand fixes the
 * jittered cell centres only.
 */
// scheme-mode: indexed — membrane + nucleus take rotating fgColors per cell
export const pulsingCells: PatternGenerator = {
  name: 'pulsing-cells',
  displayName: 'Pulsing Cells',
  description: 'A microscope field of round cells with nuclei on a jittered lattice, each membrane swelling and shrinking out of phase like living tissue',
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
    const density = Math.round(getParam(options, paramDefs, 'density'));
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, pulseCycles);

    // Granularity sets the cell size — coarser knob = bigger, fewer cells.
    const cell = (width / density) * Math.min(1.5, granularity);
    const colsN = Math.max(1, Math.ceil(width / cell) + 1);
    const rowsN = Math.max(1, Math.ceil(height / cell) + 1);
    const base = cell * 0.42;

    let idx = 0;
    for (let r = -1; r < rowsN + 4; r++) {
      if (r >= rowsN) break;
      for (let c = -1; c < colsN + 4; c++) {
        if (c >= colsN) break;
        // Structural jitter (rand only) so the lattice looks organic, not gridded.
        const jx = (options.rand() - 0.5) * cell * 0.5;
        const jy = (options.rand() - 0.5) * cell * 0.5;
        const cx = c * cell + cell * 0.5 + jx;
        const cy = r * cell + cell * 0.5 + jy;
        const cellPhase = c * 1.3 + r * 0.7;
        const radius = base * (1 + 0.32 * Math.sin(phase + cellPhase));
        const color = palette[idx % palette.length];

        // Membrane.
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();

        // Nucleus — pulses on a double-rate beat and drifts within the cell.
        // Integer phase multiple keeps the nucleus loop-seamless.
        const nucPhase = phase * 2 + cellPhase;
        const nr = radius * 0.32 * (1 + 0.3 * Math.sin(nucPhase));
        const ndx = Math.cos(nucPhase) * radius * 0.18;
        const ndy = Math.sin(nucPhase) * radius * 0.18;
        ctx.fillStyle = palette[(idx + 3) % palette.length];
        ctx.beginPath();
        ctx.arc(cx + ndx, cy + ndy, nr, 0, Math.PI * 2);
        ctx.fill();
        idx++;
      }
    }
  },
};
