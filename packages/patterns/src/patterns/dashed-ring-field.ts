import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellDivisions',
    label: 'Cell Divisions',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'ringsPerCell',
    label: 'Rings Per Cell',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'dashLength',
    label: 'Dash Length',
    min: 2,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    // Per-ring dash phase rotation, seed-varied so each field looks distinct.
    type: 'slider',
    key: 'phaseJitter',
    label: 'Phase Jitter',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Dashed Ring Field — a grid of concentric dashed-outline circles.
 *
 * Each cell stacks several nested rings, every ring stroked with a dashed
 * line whose phase is offset per seed, giving a stitched, broken-circle
 * texture distinct from solid concentric bands.
 */
// scheme-mode: semantic — bg + dashed ring strokes from fg pool
export const dashedRingField: PatternGenerator = {
  name: 'dashed-ring-field',
  displayName: 'Dashed Ring Field',
  description:
    'Grid of concentric circles drawn as dashed outlines, each ring stitched with phase-offset dashes for a broken-ring texture',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const ringsPerCell = getParam(options, paramDefs, 'ringsPerCell');
    const dashLength = getParam(options, paramDefs, 'dashLength');
    const phaseJitter = getParam(options, paramDefs, 'phaseJitter');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / cellDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'butt';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        // PRNG consumed unconditionally for stability, then offscreen-skip.
        const colorPick = Math.floor(rand() * fgColors.length);
        const phaseRand = rand();

        if (
          cx < -cell ||
          cx > width + cell ||
          cy < -cell ||
          cy > height + cell
        )
          continue;

        const maxR = (cell / 2) * 0.92;

        for (let r = 0; r < ringsPerCell; r++) {
          const radius = maxR * ((r + 1) / ringsPerCell);
          if (radius < 0.5) continue;

          ctx.strokeStyle = fgColors[(colorPick + r) % fgColors.length];
          ctx.lineWidth = Math.max(0.6, radius * 0.12);
          ctx.setLineDash([dashLength, dashLength * 0.7]);
          ctx.lineDashOffset =
            phaseRand * dashLength * 2 * phaseJitter + r * dashLength * 0.5;

          ctx.beginPath();
          ctx.arc(cx, cy, radius, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }

    ctx.setLineDash([]);
  },
};
