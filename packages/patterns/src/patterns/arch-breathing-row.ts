import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'arches',
    label: 'Arches In Row',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'rows',
    label: 'Arcade Rows',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'breathDepth',
    label: 'Breath Depth',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.18,
  },
  granularityParam(),
];

/**
 * arch-breathing-row — a tiled arcade of round-topped arches arranged in rows,
 * where each arch height pulses out of phase with its neighbours so a travelling
 * breathing wave sweeps along every row.
 *
 * Motion: arch height is scaled by 1 + breathDepth·sin(phase − col·k + row·j);
 * `phase` runs an integer number of cycles over the 4s loop (seamless). rand only
 * sets arch colours.
 */
// scheme-mode: indexed — arches cycle through fgColors by column index
export const archBreathingRow: PatternGenerator = {
  name: 'arch-breathing-row',
  displayName: 'Arch Breathing Row',
  description: 'A tiled arcade of round-topped arches whose heights pulse out of phase so a travelling breathing wave sweeps along each row',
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
    const arches = Math.round(getParam(options, paramDefs, 'arches'));
    const rows = Math.round(getParam(options, paramDefs, 'rows'));
    const breathDepth = getParam(options, paramDefs, 'breathDepth');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity packs more (smaller) arches into the same area.
    const nCols = Math.max(2, Math.round(arches * granularity));
    const nRows = Math.max(2, Math.round(rows * granularity));
    const phase = loopPhase(options.timeSec, 4, 1);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cellW = width / nCols;
    const rowH = height / nRows;
    const baseR = cellW * 0.62;

    for (let row = 0; row < nRows; row++) {
      const cy = (row + 1) * rowH;
      for (let col = 0; col < nCols; col++) {
        const breath = 1 + breathDepth * Math.sin(phase - col * 0.7 + row * 1.1);
        const r = baseR * breath;
        const cx = col * cellW + cellW / 2;
        ctx.fillStyle = palette[col % palette.length];
        ctx.beginPath();
        ctx.moveTo(cx - r, cy);
        ctx.arc(cx, cy, r, Math.PI, Math.PI * 2);
        ctx.lineTo(cx + r, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
