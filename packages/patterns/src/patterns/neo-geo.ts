import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 24,
    max: 140,
    step: 1,
    defaultValue: 56,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): multiplies cell size.
  granularityParam(),
  {
    key: 'accentRatio',
    label: 'Accent Ratio',
    type: 'slider',
    min: 0,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.25,
    advanced: true,
  },
  // [hardcoded-const] Dot grid subdivision count was fixed at 3 (3×3 grid). Controls dot density.
  {
    key: 'dotGrid',
    label: 'Dot Grid',
    type: 'slider',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
    advanced: true,
  },
  // [rng-choice] fg palette shuffle offset — rotates which fg colors fill the cells.
  colorOffsetParam(),
];

/**
 * neo-geo — 80s neo-geometric mix: a grid of cells where each holds a filled
 * block, a corner triangle, a grid of dots, or a squiggle accent. Bold,
 * playful, high-contrast geometry colored from the foreground pool.
 */
// scheme-mode: semantic — bg + mixed geo cells and squiggle accents from fg pool
export const neoGeo: PatternGenerator = {
  name: 'neo-geo',
  displayName: 'Neo Geo',
  description: '80s neo-geometric grids, triangles, and squiggle accents',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = getParam(options, paramDefs, 'cellSize') * granularity;
    const accentRatio = getParam(options, paramDefs, 'accentRatio');
    const dotGrid = Math.round(getParam(options, paramDefs, 'dotGrid'));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const accentRoll = rand();
        const kind = Math.floor(rand() * 4); // 0 block, 1 triangle, 2 dots, 3 bars
        const quarter = Math.floor(rand() * 4);
        const colorIdx = Math.floor(rand() * fgColors.length);

        const tx = col * cell;
        const ty = row * cell;

        if (tx > width || ty > height || tx + cell < 0 || ty + cell < 0) continue;

        const color = fgColors[wrapIndex(colorIdx + colorOffset, fgColors.length)];
        ctx.fillStyle = color;
        ctx.strokeStyle = color;

        ctx.save();
        ctx.translate(tx + cell / 2, ty + cell / 2);
        ctx.rotate((quarter * Math.PI) / 2);
        ctx.translate(-cell / 2, -cell / 2);

        // Squiggle accent overrides on a roll, otherwise the rolled geo kind.
        if (accentRoll < accentRatio) {
          ctx.lineWidth = Math.max(1, cell * 0.1);
          ctx.beginPath();
          const segs = 12;
          for (let i = 0; i <= segs; i++) {
            const t = i / segs;
            const x = t * cell;
            const y = cell / 2 + Math.sin(t * Math.PI * 3) * cell * 0.28;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        } else {
          switch (kind) {
            case 0: // filled block inset
              ctx.fillRect(cell * 0.15, cell * 0.15, cell * 0.7, cell * 0.7);
              break;
            case 1: // corner triangle
              ctx.beginPath();
              ctx.moveTo(0, 0);
              ctx.lineTo(cell, 0);
              ctx.lineTo(0, cell);
              ctx.closePath();
              ctx.fill();
              break;
            case 2: { // dot grid
              const n = dotGrid;
              const step = cell / (n + 1);
              const r = step * 0.3;
              for (let dy = 1; dy <= n; dy++) {
                for (let dx = 1; dx <= n; dx++) {
                  ctx.beginPath();
                  ctx.arc(dx * step, dy * step, r, 0, Math.PI * 2);
                  ctx.fill();
                }
              }
              break;
            }
            default: { // stack of bars
              ctx.lineWidth = Math.max(1, cell * 0.08);
              for (let b = 1; b <= 3; b++) {
                const y = (b / 4) * cell;
                ctx.beginPath();
                ctx.moveTo(cell * 0.15, y);
                ctx.lineTo(cell * 0.85, y);
                ctx.stroke();
              }
              break;
            }
          }
        }
        ctx.restore();
      }
    }
  },
};
