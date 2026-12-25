import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Stamp Size',
    type: 'slider',
    min: 6,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    key: 'strokeWeight',
    label: 'Ink Weight',
    type: 'slider',
    min: 0.04,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.08,
    advanced: true,
  },
  {
    // [hardcoded-const] Number of distinct Adinkra motif types drawn from the table.
    // Higher values mix more symbol types per layout.
    key: 'motifVariety',
    label: 'Motif Variety',
    type: 'slider',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 5,
  },
  // [rng-choice] fg palette rotation — shifts which ink color starts the cycle.
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Adinkra stamp — Ghanaian symbol cloth. A grid of stamped geometric
 * Adinkra-style symbols (spirals, crosses, rings, fans) inked on a ground,
 * each cell choosing a seeded glyph from a small motif table.
 */
// scheme-mode: semantic — ground from bg, stamped symbols from fg pool
export const adinkraStamp: PatternGenerator = {
  name: 'adinkra-stamp',
  displayName: 'Adinkra Stamp',
  description: 'A neat grid of small hand-stamped emblems — rings, crosses, spirals and other simple geometric symbols inspired by West African Adinkra cloth, repeating like a printed sheet of ink stamps.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const cell = Math.max(6, baseCell / granularity);
    const strokeWeight = getParam(options, paramDefs, 'strokeWeight');
    const motifVariety = Math.max(1, Math.round(getParam(options, paramDefs, 'motifVariety')));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1, cell * strokeWeight);

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const x = c * cell + ox;
        const y = r * cell + oy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) {
          rand();
          rand();
          continue;
        }
        const m = Math.floor(rand() * motifVariety);
        const colSel = Math.floor(rand() * fgColors.length);
        const col = pick(colSel + colorOffset + r + c);
        ctx.strokeStyle = col;
        ctx.fillStyle = col;

        const cx = x + cell / 2;
        const cy = y + cell / 2;
        const s = cell * 0.34;

        switch (m) {
          case 0: { // ring with center dot (Gye Nyame-ish)
            ctx.beginPath();
            ctx.arc(cx, cy, s, 0, Math.PI * 2);
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(cx, cy, s * 0.35, 0, Math.PI * 2);
            ctx.fill();
            break;
          }
          case 1: { // cross / nkyimkyim
            ctx.beginPath();
            ctx.moveTo(cx - s, cy);
            ctx.lineTo(cx + s, cy);
            ctx.moveTo(cx, cy - s);
            ctx.lineTo(cx, cy + s);
            ctx.stroke();
            break;
          }
          case 2: { // double-spiral / sankofa hooks
            ctx.beginPath();
            ctx.arc(cx - s * 0.4, cy, s * 0.5, Math.PI * 0.5, Math.PI * 2);
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(cx + s * 0.4, cy, s * 0.5, -Math.PI * 0.5, Math.PI);
            ctx.stroke();
            break;
          }
          case 3: { // diamond outline
            ctx.beginPath();
            ctx.moveTo(cx, cy - s);
            ctx.lineTo(cx + s, cy);
            ctx.lineTo(cx, cy + s);
            ctx.lineTo(cx - s, cy);
            ctx.closePath();
            ctx.stroke();
            break;
          }
          default: { // fan / rays
            const rays = 6;
            for (let k = 0; k < rays; k++) {
              const a = (k / rays) * Math.PI * 2;
              ctx.beginPath();
              ctx.moveTo(cx, cy);
              ctx.lineTo(cx + Math.cos(a) * s, cy + Math.sin(a) * s);
              ctx.stroke();
            }
            break;
          }
        }
      }
    }
  },
};
