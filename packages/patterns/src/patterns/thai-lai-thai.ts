import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'curls',
    label: 'Flame Curl Turns',
    min: 1.5,
    max: 4.5,
    step: 0.1,
    defaultValue: 2.6,
  },
  {
    type: 'slider',
    key: 'flameWidth',
    label: 'Flame Width',
    min: 0.04,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.1,
  },
  granularityParam(),
];

/**
 * Thai Lai Thai — Thai "lai kranok" flame ornament: a grid of curling
 * tongue-of-flame tendrils, each a logarithmic spiral tapering to a point,
 * with rotation alternating per cell as in temple gilt-stencil borders.
 */
// scheme-mode: semantic — flame colors from fg pool
export const thaiLaiThai: PatternGenerator = {
  name: 'thai-lai-thai',
  displayName: 'Thai Lai Thai',
  description: 'Grid of curling flame (kranok) tendrils spiraling to a point',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const curls = getParam(options, paramDefs, 'curls');
    const flameWidth = getParam(options, paramDefs, 'flameWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const turns = curls * Math.PI;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        const baseRot = (((row + col) % 4) + 4) % 4 * (Math.PI / 2) + rand() * 0.3;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const color = fgColors[((row * 2 + col) % fgColors.length + fgColors.length) % fgColors.length];
        const maxR = cell * 0.46;
        const a0 = 0.16;

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(baseRot);
        ctx.fillStyle = color;

        // Tapered logarithmic-spiral flame body via outward + inward edge.
        ctx.beginPath();
        const steps = 40;
        const pts: [number, number, number][] = [];
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const ang = t * turns;
          const r = maxR * Math.exp(a0 * (ang - turns)); // grows toward outer end
          const w = cell * flameWidth * (1 - t * 0.9);
          pts.push([Math.cos(ang) * r, Math.sin(ang) * r, w]);
        }
        // Outer edge
        for (let i = 0; i <= steps; i++) {
          const [x, y, w] = pts[i];
          const nrm = i < steps ? pts[i + 1] : pts[i];
          const dx = nrm[0] - x;
          const dy = nrm[1] - y;
          const len = Math.hypot(dx, dy) || 1;
          const px = (-dy / len) * w;
          const py = (dx / len) * w;
          if (i === 0) ctx.moveTo(x + px, y + py);
          else ctx.lineTo(x + px, y + py);
        }
        // Inner edge back
        for (let i = steps; i >= 0; i--) {
          const [x, y, w] = pts[i];
          const nrm = i < steps ? pts[i + 1] : pts[i];
          const dx = nrm[0] - x;
          const dy = nrm[1] - y;
          const len = Math.hypot(dx, dy) || 1;
          const px = (-dy / len) * w;
          const py = (dx / len) * w;
          ctx.lineTo(x - px, y - py);
        }
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }
  },
};
