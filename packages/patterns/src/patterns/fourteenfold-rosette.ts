import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha, darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellDivisions',
    label: 'Cell Divisions',
    type: 'slider',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  granularityParam(),
  {
    // Number of rosette points. Default 14 (the fourteenfold motif), tweakable.
    key: 'points',
    label: 'Rosette Points',
    type: 'slider',
    min: 8,
    max: 20,
    step: 1,
    defaultValue: 14,
  },
  {
    // Petal depth — how far the rosette notches dip toward the center.
    key: 'petalDepth',
    label: 'Petal Depth',
    type: 'slider',
    min: 0.3,
    max: 0.85,
    step: 0.02,
    defaultValue: 0.55,
  },
  {
    // Center hub radius as fraction of rosette radius.
    key: 'hubRatio',
    label: 'Hub Ratio',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.18,
  },
];

/**
 * Fourteenfold Rosette — a tiling of filled fourteen-point rosettes (a notched
 * star polygon) on a square grid, each with a contrasting center hub and a thin
 * outline ring. STATIC.
 */
// scheme-mode: semantic — bg + rosette petal/hub colors from fg pool
export const fourteenfoldRosette: PatternGenerator = {
  name: 'fourteenfold-rosette',
  displayName: 'Fourteenfold Rosette',
  description: 'Tiling of filled fourteen-point rosettes with contrasting center hubs',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const points = Math.max(3, Math.round(getParam(options, paramDefs, 'points')));
    const petalDepth = getParam(options, paramDefs, 'petalDepth');
    const hubRatio = getParam(options, paramDefs, 'hubRatio');

    const cell = Math.max(width, height) / cellDivisions / granularity;
    const radius = cell * 0.5;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const pick = Math.floor(rand() * fgColors.length);
        const petalColor = fgColors[pick];
        const hubColor = fgColors[(pick + 3) % fgColors.length];

        // Notched rosette: alternate outer (full radius) and inner (notched) vertices.
        ctx.beginPath();
        for (let i = 0; i < points * 2; i++) {
          const a = (Math.PI * i) / points - Math.PI / 2;
          const r = i % 2 === 0 ? radius : radius * petalDepth;
          const px = cx + Math.cos(a) * r;
          const py = cy + Math.sin(a) * r;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fillStyle = petalColor;
        ctx.fill();

        // Thin outline ring.
        ctx.strokeStyle = withAlpha(darken(petalColor, 0.4), 0.5);
        ctx.lineWidth = Math.max(0.5, cell * 0.01);
        ctx.stroke();

        // Center hub.
        if (hubRatio > 0) {
          ctx.beginPath();
          ctx.arc(cx, cy, radius * hubRatio, 0, Math.PI * 2);
          ctx.fillStyle = hubColor;
          ctx.fill();
        }
      }
    }
  },
};
