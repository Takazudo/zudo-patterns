import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size',
    type: 'slider',
    min: 24,
    max: 90,
    step: 1,
    defaultValue: 48,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales cell size / site spacing.
  granularityParam(),
  {
    key: 'leading',
    label: 'Leading Width',
    type: 'slider',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 2.5,
  },
  {
    key: 'irregularity',
    label: 'Irregularity',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
    advanced: true,
  },
];

/**
 * Stained Glass — irregular Voronoi-like glass cells separated by thick dark
 * leading. Sites are scattered on a jittered grid (seed-bounded), each pixel of
 * a sampling grid assigned to its nearest site; cells are filled with translucent
 * fg colors and outlined in heavy "came" leading.
 */
// scheme-mode: semantic — leading from darkened bg, glass cells from fg pool
export const stainedGlass: PatternGenerator = {
  name: 'stained-glass',
  displayName: 'Stained Glass',
  description: 'Irregular stained-glass cells with thick dark leading',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const leading = getParam(options, paramDefs, 'leading');
    const irregularity = getParam(options, paramDefs, 'irregularity');

    const spacing = cellSize * granularity;
    const leadColor = darken(bg, 0.6);
    ctx.fillStyle = leadColor;
    ctx.fillRect(0, 0, width, height);

    // Scatter seed-bounded sites on a jittered grid.
    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;
    const sites: { x: number; y: number; color: string }[] = [];

    // Center the site lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, spacing);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const jx = (rand() - 0.5) * spacing * irregularity;
        const jy = (rand() - 0.5) * spacing * irregularity;
        const colorIdx = Math.floor(rand() * fgColors.length);
        sites.push({
          x: col * spacing + spacing / 2 + jx + ox,
          y: row * spacing + spacing / 2 + jy + oy,
          color: fgColors[Math.min(colorIdx, fgColors.length - 1)],
        });
      }
    }

    // Sample on a coarse grid (bounded by width*height), assign nearest site.
    const step = Math.max(2, Math.floor(spacing / 12));
    for (let py = 0; py < height; py += step) {
      for (let px = 0; px < width; px += step) {
        let best = -1;
        let bestD = Infinity;
        for (let i = 0; i < sites.length; i++) {
          const dx = sites[i].x - px;
          const dy = sites[i].y - py;
          // Skip clearly-distant sites cheaply.
          if (Math.abs(dx) > spacing * 2 || Math.abs(dy) > spacing * 2) continue;
          const d = dx * dx + dy * dy;
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        }
        if (best < 0) continue;
        ctx.fillStyle = sites[best].color;
        ctx.fillRect(px, py, step, step);
      }
    }

    // Draw the leading: stroke each cell boundary by tracing site Voronoi edges
    // approximately via a tile-inset outline grid. Cheap approximation: overlay
    // a thin dark border by re-sampling boundaries between differing cells.
    ctx.fillStyle = leadColor;
    for (let py = 0; py < height; py += step) {
      for (let px = 0; px < width; px += step) {
        // Determine nearest site at this and the right/bottom neighbor.
        const here = nearestSite(sites, px, py, spacing);
        const right = nearestSite(sites, px + step, py, spacing);
        const down = nearestSite(sites, px, py + step, spacing);
        if (here !== right || here !== down) {
          ctx.fillRect(px, py, leading, leading);
        }
      }
    }

    // Glassy translucent sheen overlay for depth.
    const sheen = ctx.createLinearGradient(0, 0, width, height);
    sheen.addColorStop(0, withAlpha(lighten(bg, 0.6), 0.06));
    sheen.addColorStop(1, withAlpha(darken(bg, 0.6), 0.06));
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, width, height);
  },
};

function nearestSite(
  sites: { x: number; y: number }[],
  px: number,
  py: number,
  spacing: number,
): number {
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < sites.length; i++) {
    const dx = sites[i].x - px;
    const dy = sites[i].y - py;
    if (Math.abs(dx) > spacing * 2 || Math.abs(dy) > spacing * 2) continue;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}
