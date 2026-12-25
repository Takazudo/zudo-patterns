import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size',
    type: 'slider',
    min: 30,
    max: 110,
    step: 1,
    defaultValue: 62,
  },
  {
    key: 'spokes',
    label: 'Spokes',
    type: 'slider',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'rimWidth',
    label: 'Rim Width',
    type: 'slider',
    min: 0.04,
    max: 0.16,
    step: 0.01,
    defaultValue: 0.08,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Radial Spoke Wheel Grid — a lattice of wagon wheels. Each cell is a stroked
 * rim ring with radial spokes from a central hub dot.
 */
// scheme-mode: semantic — bg + wheel strokes/hub from fg pool
export const radialSpokeWheelGrid: PatternGenerator = {
  name: 'radial-spoke-wheel-grid',
  displayName: 'Radial Spoke Wheel Grid',
  description: 'Lattice of wagon wheels with rim, radial spokes and a hub dot',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = getParam(options, paramDefs, 'cellSize');
    const spokes = Math.max(4, Math.round(getParam(options, paramDefs, 'spokes')));
    const rimWidth = getParam(options, paramDefs, 'rimWidth');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));
    const cell = baseCell / granularity;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const radius = cell * 0.42;
    const lineWidth = Math.max(1, radius * rimWidth);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2;
        const cy = row * cell + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const offset = (Math.floor(rand() * fgColors.length) + colorOffset) % fgColors.length;
        const spin = rand() * Math.PI * 2;
        const color = fgColors[offset % fgColors.length];

        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;

        // Rim.
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.stroke();

        // Spokes.
        ctx.beginPath();
        for (let s = 0; s < spokes; s++) {
          const a = spin + (s * Math.PI * 2) / spokes;
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius);
        }
        ctx.stroke();

        // Hub dot.
        ctx.fillStyle = fgColors[(offset + 1) % fgColors.length];
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(1, radius * 0.16), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
