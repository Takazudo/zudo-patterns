import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellSize', label: 'Sample Cell', min: 2, max: 10, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'regions', label: 'Region Count', min: 2, max: 6, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'tripleJitter', label: 'Boundary Jitter', min: 0, max: 0.6, step: 0.05, defaultValue: 0.25, advanced: true },
  { type: 'slider', key: 'boundaryWidth', label: 'Boundary Width', min: 0.5, max: 4, step: 0.25, defaultValue: 1.5 },
  granularityParam(),
];

/**
 * Phase Diagram Regions — pressure/temperature style regions split by phase boundaries.
 *
 * A noise field is bucketed into N solid-filled phase regions; cell edges where the
 * bucket changes are stroked as phase boundary lines (reminiscent of a P-T diagram).
 */
// scheme-mode: semantic — bg + region fills/boundaries from fg pool
export const phaseDiagramRegions: PatternGenerator = {
  name: 'phase-diagram-regions',
  displayName: 'Phase Diagram Regions',
  description: 'Phase-field regions divided by jittered phase boundary lines',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellSize = getParam(options, paramDefs, 'cellSize');
    const regions = getParam(options, paramDefs, 'regions');
    const tripleJitter = getParam(options, paramDefs, 'tripleJitter');
    const boundaryWidth = getParam(options, paramDefs, 'boundaryWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = cellSize / 1; // sampling resolution (px)
    const baseScale = 0.01;
    const scale = baseScale * granularity;
    const gcx = width / 2;
    const gcy = height / 2;
    const phase = (rand() * 100) | 0;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const bucket = (gx: number, gy: number): number => {
      const px = gx * cell;
      const py = gy * cell;
      const nx = (px - gcx) * scale + gcx * baseScale + phase;
      const ny = (py - gcy) * scale + gcy * baseScale;
      // skew the field so regions read like P-T zones
      const v = noise(nx, ny) * 0.5 + 0.5 + (px / width - 0.5) * tripleJitter;
      const c = Math.min(0.9999, Math.max(0, v));
      return Math.floor(c * regions) % regions;
    };

    const grid: number[][] = [];
    for (let gy = -2; gy < rows; gy++) {
      const rowArr: number[] = [];
      for (let gx = -2; gx < cols; gx++) rowArr.push(bucket(gx, gy));
      grid.push(rowArr);
    }
    const at = (gx: number, gy: number) => grid[gy + 2][gx + 2];

    // region fills
    for (let gy = -2; gy < rows; gy++) {
      for (let gx = -2; gx < cols; gx++) {
        const b = at(gx, gy);
        ctx.fillStyle = withAlpha(fgColors[b % fgColors.length], 0.85);
        ctx.fillRect(gx * cell, gy * cell, cell + 1, cell + 1);
      }
    }

    // boundary lines
    ctx.strokeStyle = fgColors[(regions) % fgColors.length];
    ctx.lineWidth = boundaryWidth;
    ctx.beginPath();
    for (let gy = -2; gy < rows - 1; gy++) {
      for (let gx = -2; gx < cols - 1; gx++) {
        const b = at(gx, gy);
        if (at(gx + 1, gy) !== b) {
          ctx.moveTo((gx + 1) * cell, gy * cell);
          ctx.lineTo((gx + 1) * cell, (gy + 1) * cell);
        }
        if (at(gx, gy + 1) !== b) {
          ctx.moveTo(gx * cell, (gy + 1) * cell);
          ctx.lineTo((gx + 1) * cell, (gy + 1) * cell);
        }
      }
    }
    ctx.stroke();
  },
};
