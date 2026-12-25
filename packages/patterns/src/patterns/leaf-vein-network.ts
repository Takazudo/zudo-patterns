import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'sideVeins',
    label: 'Side Veins',
    type: 'slider',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 9,
  },
  {
    key: 'curve',
    label: 'Vein Curve',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.45,
  },
  {
    key: 'tertiary',
    label: 'Tertiary Density',
    type: 'slider',
    min: 0,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  colorOffsetParam(),
];

/**
 * Leaf Vein Network — a midrib running down each tiled "leaf" cell with
 * pinnate secondary veins branching off at an angle, and short tertiary
 * cross-veins between them. Tiles alternate orientation so the canvas reads as
 * a packed sheet of leaf venation.
 */
// scheme-mode: semantic — bg blade + vein strokes from fg pool
export const leafVeinNetwork: PatternGenerator = {
  name: 'leaf-vein-network',
  displayName: 'Leaf Vein Network',
  description: 'Pinnate leaf veins — midrib, secondary and tertiary cross-veins',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const sideVeins = Math.round(getParam(options, paramDefs, 'sideVeins'));
    const curve = getParam(options, paramDefs, 'curve');
    const tertiary = Math.round(getParam(options, paramDefs, 'tertiary'));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cellW = (Math.min(width, height) / 2.4) / granularity;
    const cellH = cellW * 1.5;
    const cols = Math.ceil(width / cellW) + 4;
    const rows = Math.ceil(height / cellH) + 4;

    ctx.lineCap = 'round';

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const cIdx = Math.floor(rand() * fgColors.length);
        const flip = rand() < 0.5 ? 1 : -1;
        const x0 = c * cellW;
        const y0 = r * cellH;
        if (x0 < -cellW || x0 > width + cellW || y0 < -cellH || y0 > height + cellH) continue;

        const midColor = fgColors[(cIdx + colorOffset) % fgColors.length];
        const veinColor = darken(midColor, 0.7);
        const top = { x: x0 + cellW * 0.5, y: y0 + cellH * 0.08 };
        const tip = { x: x0 + cellW * 0.5, y: y0 + cellH * 0.92 };

        // Midrib.
        ctx.strokeStyle = midColor;
        ctx.lineWidth = Math.max(0.8, cellW * 0.04);
        ctx.beginPath();
        ctx.moveTo(top.x, top.y);
        ctx.lineTo(tip.x, tip.y);
        ctx.stroke();

        // Secondary pinnate veins, both sides, curving toward the tip.
        ctx.lineWidth = Math.max(0.5, cellW * 0.022);
        for (let v = 1; v <= sideVeins; v++) {
          const t = v / (sideVeins + 1);
          const baseY = top.y + (tip.y - top.y) * t;
          const len = cellW * 0.46 * (1 - t * 0.5);
          for (const dir of [-1, 1]) {
            const ex = top.x + dir * len;
            const ey = baseY - len * curve * flip;
            ctx.strokeStyle = veinColor;
            ctx.beginPath();
            ctx.moveTo(top.x, baseY);
            ctx.quadraticCurveTo(top.x + dir * len * 0.5, baseY - len * curve * 0.4, ex, ey);
            ctx.stroke();

            // Tertiary cross-veins between adjacent secondaries.
            for (let q = 1; q <= tertiary; q++) {
              const tt = q / (tertiary + 1);
              const mx = top.x + dir * len * tt;
              const my = baseY - len * curve * 0.4 * tt * flip;
              ctx.lineWidth = Math.max(0.3, cellW * 0.01);
              ctx.beginPath();
              ctx.moveTo(mx, my);
              ctx.lineTo(mx + dir * len * 0.18, my + cellH * 0.04);
              ctx.stroke();
              ctx.lineWidth = Math.max(0.5, cellW * 0.022);
            }
          }
        }
      }
    }
  },
};
