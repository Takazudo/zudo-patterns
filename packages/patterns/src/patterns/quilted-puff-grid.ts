import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 4, max: 22, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'puffSteps', label: 'Puff Smoothness', min: 4, max: 16, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'puffStrength', label: 'Puff Strength', min: 0.1, max: 0.6, step: 0.05, defaultValue: 0.35 },
  { type: 'slider', key: 'seamDark', label: 'Seam Darkness', min: 0.2, max: 0.7, step: 0.05, defaultValue: 0.45 },
  colorOffsetParam(),
];

/**
 * Quilted puff grid — a padded quilt: each diamond cell bulges as a soft puff,
 * faked with concentric inset rings shaded from a dark seam (cell edge) up to a
 * bright center, giving each tuft a pillowed relief. Rings are drawn outer→inner
 * (back-to-front in depth) so the lit center lands on top. Cell-grid iteration
 * on a diamond lattice; offscreen cells skipped.
 */
// scheme-mode: semantic — bg + per-cell puff color with seam/highlight shades
export const quiltedPuffGrid: PatternGenerator = {
  name: 'quilted-puff-grid',
  displayName: 'Quilted Puff Grid',
  description: 'Padded quilt of diamond puffs shaded from seam to highlight',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset')) % fgColors.length;
    const rotatedFg = [...fgColors.slice(colorOffset), ...fgColors.slice(0, colorOffset)];

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const puffSteps = getParam(options, paramDefs, 'puffSteps');
    const puffStrength = getParam(options, paramDefs, 'puffStrength');
    const seamDark = getParam(options, paramDefs, 'seamDark');

    const cell = Math.max(width, height) / gridDivisions;
    const half = cell / 2;
    const { ox } = centeredGridOrigin(width, height, cell);
    const { oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const colors: string[][] = [];
    for (let row = 0; row < rows + 4; row++) {
      const line: string[] = [];
      for (let col = 0; col < cols + 4; col++) {
        line.push(rotatedFg[Math.floor(rand() * rotatedFg.length)]);
      }
      colors.push(line);
    }

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + half;
        const cy = row * cell + oy + half;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const color = colors[(row + 2) % colors.length][(col + 2) % colors[0].length];
        // Outer→inner concentric diamonds: dark seam outside, lit center inside.
        for (let k = 0; k < puffSteps; k++) {
          const t = k / (puffSteps - 1); // 0 = edge, 1 = center
          const r = half * (1 - t);
          const shade = (t - 0.5) * 2 * puffStrength;
          const edgeFloor = (1 - t) * seamDark; // strongest at the seam
          const lit = shade - edgeFloor;
          ctx.fillStyle = lit >= 0 ? lighten(color, lit) : darken(color, -lit);
          ctx.beginPath();
          ctx.moveTo(cx, cy - r);
          ctx.lineTo(cx + r, cy);
          ctx.lineTo(cx, cy + r);
          ctx.lineTo(cx - r, cy);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
