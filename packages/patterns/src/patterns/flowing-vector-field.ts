import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'swirl',
    label: 'Swirl Strength',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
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

/**
 * flowing-vector-field — a grid of little arrow glyphs sampling a continuous
 * vector field. Each arrow points along the local flow direction; the field
 * itself rotates and advects over the loop so the whole arrow lattice appears
 * to sweep like a weather chart in motion.
 *
 * Motion: the field's phase advances by a whole number of turns across the 4s
 * loop (loopPhase), so t=0 and t=4s land on the same field orientation.
 */
// scheme-mode: indexed — each arrow column is tinted by an fgColor by row band
export const flowingVectorField: PatternGenerator = {
  name: 'flowing-vector-field',
  displayName: 'Flowing Vector Field',
  description: 'A lattice of arrow glyphs that swing to track a rotating, advecting flow field, sweeping across the canvas like an animated weather chart',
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
    const swirl = Math.round(getParam(options, paramDefs, 'swirl'));
    const driftCycles = Math.round(getParam(options, paramDefs, 'driftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, driftCycles);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cell = Math.max(8, (Math.min(width, height) / 9) / granularity);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const arrowLen = cell * 0.42;

    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(1, cell * 0.07);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const px = (col + 0.5) * cell;
        const py = (row + 0.5) * cell;
        const nx = px / width;
        const ny = py / height;
        // Continuous flow angle: two superposed sinusoids plus the loop phase
        // make the field rotate and advect together.
        const angle =
          Math.sin(nx * Math.PI * swirl + phase) * 1.3 +
          Math.cos(ny * Math.PI * swirl - phase) * 1.3 +
          phase;
        const dx = Math.cos(angle) * arrowLen;
        const dy = Math.sin(angle) * arrowLen;
        const color = palette[((row % palette.length) + palette.length) % palette.length];
        ctx.strokeStyle = color;
        ctx.fillStyle = color;

        const tipX = px + dx;
        const tipY = py + dy;
        ctx.beginPath();
        ctx.moveTo(px - dx, py - dy);
        ctx.lineTo(tipX, tipY);
        ctx.stroke();

        // Arrowhead
        const head = arrowLen * 0.5;
        const a1 = angle + 2.5;
        const a2 = angle - 2.5;
        ctx.beginPath();
        ctx.moveTo(tipX, tipY);
        ctx.lineTo(tipX + Math.cos(a1) * head, tipY + Math.sin(a1) * head);
        ctx.lineTo(tipX + Math.cos(a2) * head, tipY + Math.sin(a2) * head);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
