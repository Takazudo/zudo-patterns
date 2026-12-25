import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of lattice cells across the shorter canvas axis.
  { type: 'slider', key: 'divisions', label: 'Divisions', min: 6, max: 26, step: 1, defaultValue: 14 },
  // Radius of the node dots at each intersection, as a fraction of cell size.
  { type: 'slider', key: 'nodeSize', label: 'Node Size', min: 0.06, max: 0.28, step: 0.01, defaultValue: 0.14 },
  // Opacity of the faint connecting rule lines under the nodes.
  { type: 'slider', key: 'ruleFade', label: 'Rule Fade', min: 0, max: 0.5, step: 0.05, defaultValue: 0.2 },
  granularityParam({ label: 'Lattice Scale' }),
];

/**
 * Dotted Node Lattice — a dotted grid where round nodes sit at every lattice
 * intersection over faint connecting rules, evoking a pegboard or graph-node
 * mesh. The dots, not lines, carry the grid.
 */
// scheme-mode: semantic — bg field with node dots + faint rules from the fg pool
export const dottedNodeLattice: PatternGenerator = {
  name: 'dotted-node-lattice',
  displayName: 'Dotted Node Lattice',
  description: 'Round nodes at every grid intersection over faint connecting rules',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const divisions = getParam(options, paramDefs, 'divisions');
    const nodeSize = getParam(options, paramDefs, 'nodeSize');
    const ruleFade = getParam(options, paramDefs, 'ruleFade');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.min(width, height) / divisions) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const radius = Math.max(0.8, cell * nodeSize);

    const ruleColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const nodeColor = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Faint connecting rules under the nodes.
    if (ruleFade > 0) {
      ctx.strokeStyle = withAlpha(ruleColor, ruleFade);
      ctx.lineWidth = Math.max(0.5, cell * 0.02);
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        if (x < -cell || x > width + cell) continue;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.stroke();
      }
      for (let row = -2; row < rows; row++) {
        const y = row * cell + oy;
        if (y < -cell || y > height + cell) continue;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }
    }

    // Node dots at each intersection.
    ctx.fillStyle = nodeColor;
    for (let row = -2; row < rows; row++) {
      const cy = row * cell + oy;
      if (cy < -cell || cy > height + cell) continue;
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox;
        if (cx < -cell || cx > width + cell) continue;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
