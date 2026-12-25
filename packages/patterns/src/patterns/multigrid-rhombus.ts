import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridCount',
    label: 'Grid Families',
    min: 3,
    max: 7,
    step: 1,
    defaultValue: 5,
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

/**
 * Multigrid Rhombus Mosaic — De Bruijn's pentagrid made visible.
 * Five rotated rulings whose crossings dualize into a rhombic Penrose-like field,
 * each rhombus colored by its line-pair parents.
 */
// scheme-mode: indexed
export const multigridRhombus: PatternGenerator = {
  name: 'multigrid-rhombus',
  displayName: 'Multigrid Rhombus Mosaic',
  description:
    'De Bruijn\'s pentagrid made visible — five rotated rulings whose crossings dualize into a rhombic Penrose-like field, each rhombus colored by its line-pair parents.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridCount = Math.round(getParam(options, paramDefs, 'gridCount'));

    const cx = width / 2;
    const cy = height / 2;
    const spacing = (Math.min(width, height) / 6) / granularity;
    const diagonal = Math.sqrt(width * width + height * height) / 2 + spacing * 2;

    // For each pair of grid families, draw rhombi at their intersections
    // Grid family k has lines at angle k*PI/N
    for (let gi = 0; gi < gridCount; gi++) {
      for (let gj = gi + 1; gj < gridCount; gj++) {
        const angleI = (gi * Math.PI) / gridCount;
        const angleJ = (gj * Math.PI) / gridCount;

        const cosI = Math.cos(angleI);
        const sinI = Math.sin(angleI);
        const cosJ = Math.cos(angleJ);
        const sinJ = Math.sin(angleJ);

        const colorIdx = ((gi * gridCount + gj) * 2) % fgColors.length;

        // Find intersections of lines from family i and family j
        const linesI = Math.ceil(diagonal / spacing) * 2 + 1;
        const linesJ = Math.ceil(diagonal / spacing) * 2 + 1;

        for (let li = -Math.floor(linesI / 2); li <= Math.floor(linesI / 2); li++) {
          for (let lj = -Math.floor(linesJ / 2); lj <= Math.floor(linesJ / 2); lj++) {
            // Line i: perpendicular offset li*spacing from center
            // Line j: perpendicular offset lj*spacing from center
            const perpI_cos = -sinI, perpI_sin = cosI;
            const perpJ_cos = -sinJ, perpJ_sin = cosJ;

            const ox_i = cx + li * spacing * perpI_cos;
            const oy_i = cy + li * spacing * perpI_sin;
            const ox_j = cx + lj * spacing * perpJ_cos;
            const oy_j = cy + lj * spacing * perpJ_sin;

            // Intersection of line through (ox_i, oy_i) with direction (cosI, sinI)
            // and line through (ox_j, oy_j) with direction (cosJ, sinJ)
            const denom = cosI * sinJ - sinI * cosJ;
            if (Math.abs(denom) < 1e-6) continue;

            const dx = ox_j - ox_i;
            const dy = oy_j - oy_i;
            const t = (dx * sinJ - dy * cosJ) / denom;

            const ix = ox_i + t * cosI;
            const iy = oy_i + t * sinI;

            if (ix < -spacing * 2 || ix > width + spacing * 2 ||
                iy < -spacing * 2 || iy > height + spacing * 2) continue;

            // Draw rhombus centered at intersection
            const hs = spacing * 0.45;
            const v1x = cosI * hs, v1y = sinI * hs;
            const v2x = cosJ * hs, v2y = sinJ * hs;

            ctx.fillStyle = fgColors[colorIdx];
            ctx.beginPath();
            ctx.moveTo(ix + v1x, iy + v1y);
            ctx.lineTo(ix + v2x, iy + v2y);
            ctx.lineTo(ix - v1x, iy - v1y);
            ctx.lineTo(ix - v2x, iy - v2y);
            ctx.closePath();
            ctx.fill();

            ctx.strokeStyle = fgColors[(colorIdx + 1) % fgColors.length];
            ctx.lineWidth = Math.max(0.3, spacing * 0.04);
            ctx.stroke();
          }
        }
      }
    }
  },
};
