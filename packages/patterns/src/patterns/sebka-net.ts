import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'netDivisions',
    label: 'Net Divisions',
    type: 'slider',
    min: 6,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  granularityParam(),
  {
    // Strap width of the sebka net lines as fraction of the lozenge cell.
    key: 'strapWidth',
    label: 'Strap Width',
    type: 'slider',
    min: 0.04,
    max: 0.22,
    step: 0.01,
    defaultValue: 0.1,
  },
  {
    // Vertical stretch of the lozenges (sebka rhombi are taller than wide).
    key: 'stretch',
    label: 'Lozenge Stretch',
    type: 'slider',
    min: 1,
    max: 2.2,
    step: 0.05,
    defaultValue: 1.5,
  },
  {
    // Opacity of the small filled node at each lozenge crossing.
    key: 'nodeAlpha',
    label: 'Node Opacity',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.7,
    advanced: true,
  },
];

/**
 * Sebka Net — the Almohad "sebka" interlocking lozenge net: a diagonal diamond
 * mesh of straps with a filled node at every crossing, rendered as continuous
 * strokes so the rhombi read as a woven screen. STATIC.
 */
// scheme-mode: semantic — bg + net strap/node colors from fg pool
export const sebkaNet: PatternGenerator = {
  name: 'sebka-net',
  displayName: 'Sebka Net',
  description: 'Interlocking diagonal lozenge net of straps with filled crossing nodes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const netDivisions = getParam(options, paramDefs, 'netDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const strapWidth = getParam(options, paramDefs, 'strapWidth');
    const stretch = getParam(options, paramDefs, 'stretch');
    const nodeAlpha = getParam(options, paramDefs, 'nodeAlpha');

    const cellW = Math.max(width, height) / netDivisions / granularity;
    const cellH = cellW * stretch;
    const { ox, oy } = centeredGridOrigin(width, height, cellW);

    const cols = Math.ceil(width / cellW) + 4;
    const rows = Math.ceil(height / cellH) + 4;

    // Choose a strap color and node color for the whole net (consume rand()).
    const strapPick = Math.floor(rand() * fgColors.length);
    const nodePick = Math.floor(rand() * fgColors.length);
    const strapColor = fgColors[strapPick];
    const nodeColor = fgColors[(nodePick + 2) % fgColors.length];

    ctx.strokeStyle = strapColor;
    ctx.lineWidth = Math.max(1, cellW * strapWidth);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // Draw the diamond mesh: each cell gets an X-shaped pair of diagonals that
    // tessellate into continuous diagonal straps across the net.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cellW + ox;
        const y = row * cellH + oy;
        if (x < -cellW || x > width + cellW || y < -cellH || y > height + cellH) continue;

        const cx = x + cellW / 2;
        const cy = y + cellH / 2;

        // Lozenge (rotated rectangle) per cell.
        ctx.beginPath();
        ctx.moveTo(cx, y);
        ctx.lineTo(x + cellW, cy);
        ctx.lineTo(cx, y + cellH);
        ctx.lineTo(x, cy);
        ctx.closePath();
        ctx.stroke();
      }
    }

    // Node dots at lozenge vertices (grid intersections).
    if (nodeAlpha > 0) {
      ctx.fillStyle = withAlpha(nodeColor, nodeAlpha);
      const nodeR = Math.max(1, cellW * strapWidth * 0.9);
      for (let row = -2; row < rows; row++) {
        for (let col = -2; col < cols; col++) {
          const cx = col * cellW + ox + cellW / 2;
          const cy = row * cellH + oy;
          if (cx < -cellW || cx > width + cellW || cy < -cellH || cy > height + cellH) continue;
          ctx.beginPath();
          ctx.arc(cx, cy, nodeR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      // Subtle highlight ring overlay on the straps.
      ctx.strokeStyle = withAlpha(lighten(strapColor, 0.4), 0.25);
      ctx.lineWidth = Math.max(0.5, cellW * strapWidth * 0.3);
    }
  },
};
