import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ringCount',
    label: 'Ring Count',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.1,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.34,
  },
  granularityParam(),
];

/**
 * Cretan labyrinth coil — concentric arc rings broken with a turning gap on
 * alternating sides, producing the single-path classical labyrinth coil tiled
 * across the canvas. No maze generation; purely deterministic geometry.
 */
// scheme-mode: semantic — bg + coil colors from fg pool
export const labyrinthCretanCoil: PatternGenerator = {
  name: 'labyrinth-cretan-coil',
  displayName: 'Labyrinth Cretan Coil',
  description: 'Concentric classical labyrinth coils with turning gaps',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const ringCount = getParam(options, paramDefs, 'ringCount');
    const lineWidthFrac = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const tile = Math.max(width, height) / (granularity * 2.2);
    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;
    const maxR = tile * 0.46;
    const ringGap = maxR / ringCount;
    ctx.lineWidth = Math.max(1, ringGap * lineWidthFrac);
    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const ccx = col * tile + tile / 2;
        const ccy = row * tile + tile / 2;
        const phase = rand() < 0.5 ? 0 : Math.PI;
        const color = fgColors[((row + col) % fgColors.length + fgColors.length) % fgColors.length];
        if (ccx < -tile || ccx > width + tile || ccy < -tile || ccy > height + tile) continue;

        ctx.strokeStyle = color;
        for (let ring = 1; ring <= ringCount; ring++) {
          const r = ring * ringGap;
          // Each ring is a 3/4 arc; the open quadrant alternates per ring to
          // form a continuous coil seam, the classical labyrinth turn.
          const start = (ring % 2 === 0 ? Math.PI / 2 : -Math.PI / 2) + phase;
          ctx.beginPath();
          ctx.arc(ccx, ccy, r, start, start + Math.PI * 1.5);
          ctx.stroke();
        }
      }
    }
  },
};
