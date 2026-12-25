import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'hubCount',
    label: 'Hub Count',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'spokeMax',
    label: 'Max Spokes',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
    advanced: true,
  },
  {
    type: 'slider',
    key: 'reach',
    label: 'Reach',
    min: 0.1,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.3,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Dataflow Web — scattered hubs, each radiating a few curved spokes toward other
 * hubs within reach, forming an organic dataflow web of packet routes.
 */
// scheme-mode: semantic — bg + hub/spoke colors from fg pool
export const dataflowWeb: PatternGenerator = {
  name: 'dataflow-web',
  displayName: 'Dataflow Web',
  description: 'Hubs radiating curved spokes to nearby hubs like packet routes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const hubCount = getParam(options, paramDefs, 'hubCount');
    const spokeMax = Math.round(getParam(options, paramDefs, 'spokeMax'));
    const reach = getParam(options, paramDefs, 'reach');
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    // Count-based: more hubs at higher granularity.
    const hubs = Math.max(4, Math.round(hubCount * granularity * granularity));
    const reachDist = minDim * reach;

    const pts: { x: number; y: number; c: string }[] = [];
    for (let i = 0; i < hubs; i++) {
      const x = rand() * width;
      const y = rand() * height;
      const ci = Math.floor(rand() * fgColors.length);
      pts.push({ x, y, c: fgColors[ci % fgColors.length] });
    }

    ctx.lineWidth = Math.max(0.7, minDim * 0.003);
    ctx.lineCap = 'round';

    // Spokes (bounded: hubs * hubs).
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      let drawn = 0;
      for (let j = 0; j < pts.length; j++) {
        const roll = rand();
        if (i === j) continue;
        const b = pts[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const d2 = dx * dx + dy * dy;
        if (drawn < spokeMax && d2 < reachDist * reachDist && roll < 0.7) {
          // Quadratic curve bowing toward the midpoint perpendicular.
          const mx = (a.x + b.x) / 2 - dy * 0.15;
          const my = (a.y + b.y) / 2 + dx * 0.15;
          ctx.strokeStyle = withAlpha(a.c, 0.5);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.quadraticCurveTo(mx, my, b.x, b.y);
          ctx.stroke();
          drawn++;
        }
      }
    }

    const hubR = Math.max(2, minDim * 0.01);
    for (const p of pts) {
      ctx.fillStyle = p.c;
      ctx.beginPath();
      ctx.arc(p.x, p.y, hubR, 0, Math.PI * 2);
      ctx.fill();
    }
  },
};
