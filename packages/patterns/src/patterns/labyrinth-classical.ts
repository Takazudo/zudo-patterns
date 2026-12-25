import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'circuits', label: 'Circuits', min: 4, max: 12, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 1, max: 8, step: 0.5, defaultValue: 3 },
  { type: 'slider', key: 'gapAngle', label: 'Gap Angle', min: 0.1, max: 0.9, step: 0.05, defaultValue: 0.35 },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Classical labyrinth — concentric meander walls forming a single winding
 * path inward (the 7-circuit Cretan style). A grid of concentric ring arcs is
 * drawn, with the granularity control sizing each tiled labyrinth unit so
 * multiple labyrinths can fill the canvas.
 */
// scheme-mode: semantic — bg as floor, fg colors stroke the meander walls
export const labyrinthClassical: PatternGenerator = {
  name: 'labyrinth-classical',
  displayName: 'Classical Labyrinth',
  description: 'A classical labyrinth of concentric circular walls forming one long winding path to the center, like an ancient maze carving',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const circuits = Math.max(3, Math.round(getParam(options, paramDefs, 'circuits')));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const gapAngle = getParam(options, paramDefs, 'gapAngle');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Tile size: one labyrinth unit. Granularity scales the unit (larger = fewer).
    const unit = (Math.min(width, height) / 1.4) / granularity;
    const cols = Math.ceil(width / unit) + 4;
    const rows = Math.ceil(height / unit) + 4;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(0.8, lineWidth);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = (col + 0.5) * unit;
        const cy = (row + 0.5) * unit;
        if (cx < -unit || cx > width + unit || cy < -unit || cy > height + unit) {
          // Still consume one rand() per tile to keep PRNG positions stable.
          rand();
          continue;
        }

        const colorIdx = Math.floor(rand() * fgColors.length);
        ctx.strokeStyle = fgColors[(colorIdx + colorOffset) % fgColors.length];

        const ringStep = (unit * 0.5) / (circuits + 1);
        // Draw nested ring arcs leaving a gap at the bottom to suggest a path.
        for (let k = 1; k <= circuits; k++) {
          const r = ringStep * k;
          if (r < 0.5) continue;
          // Alternate the gap side per ring so the meander reads as one route.
          const gap = (k % 2 === 0) ? Math.PI * 0.5 : Math.PI * 1.5;
          ctx.beginPath();
          ctx.arc(cx, cy, r, gap + gapAngle, gap - gapAngle + Math.PI * 2);
          ctx.stroke();
        }
        // Central seed cross.
        ctx.beginPath();
        ctx.moveTo(cx, cy - ringStep * 0.6);
        ctx.lineTo(cx, cy + ringStep * 0.6);
        ctx.moveTo(cx - ringStep * 0.6, cy);
        ctx.lineTo(cx + ringStep * 0.6, cy);
        ctx.stroke();
      }
    }
  },
};
