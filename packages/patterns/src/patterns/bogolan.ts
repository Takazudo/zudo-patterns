import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  {
    key: 'jitter',
    label: 'Hand Jitter',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.16,
  },
  {
    // Stroke weight as a fraction of cell size. hardcoded-const: was cell * 0.07.
    key: 'strokeWeight',
    label: 'Stroke Weight',
    type: 'slider',
    min: 0.02,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.07,
    advanced: true,
  },
  {
    // Motif inset fraction within cell (padding). hardcoded-const: was 0.12.
    key: 'motifInset',
    label: 'Motif Inset',
    type: 'slider',
    min: 0.02,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.12,
    advanced: true,
  },
];

/**
 * Bogolan — Malian mud-cloth. A grid of hand-drawn-look geometric motif cells
 * (zigzags, dots, ladders, arrows) painted in negative-space outlines on a
 * dark ground. Stroke endpoints are jittered per-point for the painted feel.
 */
// scheme-mode: semantic — dark ground from bg, hand-drawn motif strokes from fg pool
export const bogolan: PatternGenerator = {
  name: 'bogolan',
  displayName: 'Bogolan',
  description: 'African mud-cloth: hand-drawn motif grid in negative space on dark ground',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const baseCell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const cell = Math.max(6, baseCell);
    const jitter = getParam(options, paramDefs, 'jitter');

    const cols = Math.ceil(width / cell) + 3;
    const rows = Math.ceil(height / cell) + 3;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];

    const strokeWeight = getParam(options, paramDefs, 'strokeWeight');
    const motifInset = getParam(options, paramDefs, 'motifInset');

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1, cell * strokeWeight);

    // jittered point helper — always consumes two rand() draws
    const jx = (v: number) => v + (rand() * 2 - 1) * jitter * cell;
    const jy = (v: number) => v + (rand() * 2 - 1) * jitter * cell;

    for (let r = -1; r < rows - 1; r++) {
      for (let c = -1; c < cols - 1; c++) {
        const x = c * cell + ox;
        const y = r * cell + oy;
        const m = Math.floor(rand() * 4);
        const col = pick(r * cols + c);
        ctx.strokeStyle = col;
        ctx.fillStyle = col;

        const ix = x + cell * motifInset;
        const iy = y + cell * motifInset;
        const s = cell * (1 - 2 * motifInset);

        switch (m) {
          case 0: { // zigzag rows
            const steps = 4;
            for (let row = 0; row < 3; row++) {
              ctx.beginPath();
              const yy = iy + (row * s) / 2;
              for (let k = 0; k <= steps; k++) {
                const px = jx(ix + (k * s) / steps);
                const py = jy(yy + (k % 2 === 0 ? 0 : s / 4));
                if (k === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
              }
              ctx.stroke();
            }
            break;
          }
          case 1: { // dot cluster
            const n = 3;
            const rad = Math.max(1, s / 8);
            for (let a = 0; a < n; a++) {
              for (let b = 0; b < n; b++) {
                ctx.beginPath();
                ctx.arc(jx(ix + (a * s) / (n - 1)), jy(iy + (b * s) / (n - 1)), rad, 0, Math.PI * 2);
                ctx.fill();
              }
            }
            break;
          }
          case 2: { // ladder
            ctx.beginPath();
            ctx.moveTo(jx(ix), jy(iy));
            ctx.lineTo(jx(ix), jy(iy + s));
            ctx.moveTo(jx(ix + s), jy(iy));
            ctx.lineTo(jx(ix + s), jy(iy + s));
            ctx.stroke();
            const rungs = 4;
            for (let k = 0; k <= rungs; k++) {
              ctx.beginPath();
              const yy = iy + (k * s) / rungs;
              ctx.moveTo(jx(ix), jy(yy));
              ctx.lineTo(jx(ix + s), jy(yy));
              ctx.stroke();
            }
            break;
          }
          default: { // arrow / chevron stack
            const n = 3;
            for (let k = 0; k < n; k++) {
              ctx.beginPath();
              const yy = iy + (k * s) / n;
              ctx.moveTo(jx(ix), jy(yy + s / 4));
              ctx.lineTo(jx(ix + s / 2), jy(yy));
              ctx.lineTo(jx(ix + s), jy(yy + s / 4));
              ctx.stroke();
            }
            break;
          }
        }
      }
    }
  },
};
