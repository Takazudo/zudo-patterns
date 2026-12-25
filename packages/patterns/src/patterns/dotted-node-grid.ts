import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'divisions',
    label: 'Divisions',
    min: 6,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Node Radius',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 2.5,
  },
  {
    type: 'slider',
    key: 'connectorAlpha',
    label: 'Connector Opacity',
    min: 0,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.25,
    advanced: true,
  },
];

/**
 * Dotted node grid — a dot at every lattice intersection with faint connecting rules
 * between adjacent nodes, the dotted-grid / pegboard look. Nodes drawn unconditionally.
 */
// scheme-mode: semantic
export const dottedNodeGrid: PatternGenerator = {
  name: 'dotted-node-grid',
  displayName: 'Dotted Node Grid',
  description: 'Dots at every lattice intersection joined by faint connector rules',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const divisions = Math.round(getParam(options, paramDefs, 'divisions'));
    const dotRadius = getParam(options, paramDefs, 'dotRadius');
    const connectorAlpha = getParam(options, paramDefs, 'connectorAlpha');

    const cell = Math.max(width, height) / (divisions * granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Unconditional seed pick for node vs connector color.
    const pick = Math.floor(rand() * fgColors.length);
    const nodeColor = fgColors[pick % fgColors.length];
    const connectorColor = withAlpha(fgColors[(pick + 1) % fgColors.length] ?? nodeColor, connectorAlpha);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.setLineDash([]);

    // Faint connector rules (always drawn so 64×64 is non-empty).
    ctx.strokeStyle = connectorColor;
    ctx.lineWidth = 1;
    for (let c = -2; c < cols; c++) {
      const x = c * cell + ox;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let r = -2; r < rows; r++) {
      const y = r * cell + oy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    // Nodes.
    ctx.fillStyle = nodeColor;
    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const x = c * cell + ox;
        const y = r * cell + oy;
        if (x < -dotRadius || x > width + dotRadius || y < -dotRadius || y > height + dotRadius) continue;
        ctx.beginPath();
        ctx.arc(x, y, dotRadius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
