import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cols',
    label: 'Columns',
    type: 'slider',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 3,
  },
  {
    key: 'poreRows',
    label: 'Pore Rows',
    type: 'slider',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
];

// scheme-mode: semantic
export const diatomFrustule: PatternGenerator = {
  name: 'diatom-frustule',
  displayName: 'Diatom Frustule Grid',
  description: 'Silica diatom shells arranged in rows, each oval frustule patterned with radiating rows of fine pores in the delicate symmetry of phytoplankton glass.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cols = Math.max(1, Math.round(getParam(options, paramDefs, 'cols')));
    const poreRows = Math.max(2, Math.round(getParam(options, paramDefs, 'poreRows')));

    const cellW = (width / cols) / granularity;
    const cellH = cellW * 1.6; // diatoms are oval — taller than wide
    const totalCols = Math.ceil(width / cellW) + 4;
    const totalRows = Math.ceil(height / cellH) + 4;

    const { ox, oy } = centeredGridOrigin(width, height, cellW);

    // Consume rand unconditionally for color offset
    const colorBase = Math.floor(rand() * fgColors.length);

    for (let row = -2; row < totalRows; row++) {
      for (let col = -2; col < totalCols; col++) {
        const cx = col * cellW + ox + cellW / 2;
        const cy = row * cellH + oy + cellH / 2;

        if (cx + cellW < 0 || cx - cellW > width || cy + cellH < 0 || cy - cellH > height) continue;

        const shellColor = fgColors[wrapIndex(colorBase + row * totalCols + col, fgColors.length)];
        const poreColor = bg;

        const rx = cellW * 0.38;
        const ry = cellH * 0.44;

        // Draw shell ellipse
        ctx.fillStyle = shellColor;
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();

        // Draw outline
        ctx.strokeStyle = bg;
        ctx.lineWidth = Math.max(0.5, cellW * 0.04);
        ctx.stroke();

        // Draw radial pore rows inside the ellipse
        ctx.fillStyle = poreColor;
        const poreR = Math.max(0.5, cellW * 0.04);
        for (let pr = 0; pr < poreRows; pr++) {
          // Radial angle from top to bottom
          const angle = (pr / (poreRows - 1)) * Math.PI - Math.PI / 2;
          const rowX = cx + rx * 0.85 * Math.cos(angle);
          const rowY = cy + ry * 0.85 * Math.sin(angle);

          // Number of pores along this row varies with position
          const poreFrac = Math.cos(angle);
          const nPores = Math.max(1, Math.round((1 - Math.abs(poreFrac) * 0.6) * 4));

          for (let p = 0; p < nPores; p++) {
            // Spread pores perpendicular to the radial direction
            const perp = p / Math.max(1, nPores - 1) - 0.5;
            const px = rowX + perp * rx * 0.5 * Math.sin(angle + Math.PI / 2) * 2;
            const py = rowY + perp * ry * 0.5 * Math.cos(angle + Math.PI / 2) * 2;

            // Only draw if inside the ellipse
            const ex = (px - cx) / rx;
            const ey = (py - cy) / ry;
            if (ex * ex + ey * ey < 0.64) {
              ctx.beginPath();
              ctx.arc(px, py, poreR, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }
      }
    }
  },
};
