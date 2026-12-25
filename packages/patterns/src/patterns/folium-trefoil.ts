import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.5,
    max: 5,
    step: 0.25,
    defaultValue: 1.5,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

// scheme-mode: semantic
export const foliumTrefoil: PatternGenerator = {
  name: 'folium-trefoil',
  displayName: 'Folium Trefoil',
  description:
    'Looping folium-of-Descartes leaves rotated into threefold trefoils, each lobe a self-crossing cubic noose curling back through a shared central knot.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const cellSize = (Math.min(width, height) / 3) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);
    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';

    const steps = 300;
    // Folium of Descartes parametric: x = 3at/(1+t^3), y = 3at^2/(1+t^3)
    // a controls leaf size. We draw using t from -large to large to get the full loop
    const tRange = 8;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cellSize + cellSize / 2 + ox;
        const cy = row * cellSize + cellSize / 2 + oy;

        if (cx < -cellSize || cx > width + cellSize || cy < -cellSize || cy > height + cellSize) continue;

        const a = cellSize * 0.3;

        // Draw 3 rotated copies of the folium leaf
        for (let lobe = 0; lobe < 3; lobe++) {
          const lobeAngle = (lobe / 3) * Math.PI * 2;
          const colorIdx = (Math.abs(row * (cols + 4) + col) + lobe) % fgColors.length;
          ctx.strokeStyle = fgColors[colorIdx];

          ctx.beginPath();
          let first = true;
          for (let i = 0; i <= steps; i++) {
            const t = -tRange + (i / steps) * tRange * 2;
            const denom = 1 + t * t * t;
            if (Math.abs(denom) < 0.001) continue;
            const lx = (3 * a * t) / denom;
            const ly = (3 * a * t * t) / denom;
            // Rotate by lobeAngle
            const rx = lx * Math.cos(lobeAngle) - ly * Math.sin(lobeAngle);
            const ry = lx * Math.sin(lobeAngle) + ly * Math.cos(lobeAngle);
            const px = cx + rx;
            const py = cy + ry;
            if (first) {
              ctx.moveTo(px, py);
              first = false;
            } else {
              ctx.lineTo(px, py);
            }
          }
          ctx.stroke();
        }
      }
    }
  },
};
