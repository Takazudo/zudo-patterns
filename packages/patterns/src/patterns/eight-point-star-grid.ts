import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of eight-point stars across the canvas at granularity 1.
  { type: 'slider', key: 'starCount', label: 'Star Count', min: 4, max: 14, step: 1, defaultValue: 7 },
  // Inner-radius ratio controlling how pointed the star is.
  { type: 'slider', key: 'pointiness', label: 'Pointiness', min: 0.35, max: 0.7, step: 0.01, defaultValue: 0.52 },
  // Granularity scales the star cell size (tiling).
  granularityParam({ label: 'Star Size' }),
];

/**
 * Eight Point Star Grid — a grid of eight-pointed (Rub el Hizb) stars, the
 * doubled-square star common in Islamic and heraldic ornament.
 */
// scheme-mode: minimal-2 — one fg star color over open bg
export const eightPointStarGrid: PatternGenerator = {
  name: 'eight-point-star-grid',
  displayName: 'Eight Point Star Grid',
  description: 'A grid of eight-pointed stars centered in each cell',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const starCount = Math.round(getParam(options, paramDefs, 'starCount'));
    const pointiness = getParam(options, paramDefs, 'pointiness');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);
    const color = fgColors[pick % fgColors.length];

    const cell = (Math.max(width, height) / starCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const outer = cell * 0.46;
    const inner = outer * pointiness;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    ctx.fillStyle = color;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell * 0.5;
        const cy = row * cell + oy + cell * 0.5;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        ctx.beginPath();
        for (let p = 0; p < 16; p++) {
          const r = p % 2 === 0 ? outer : inner;
          const a = -Math.PI / 2 + (p * Math.PI) / 8;
          const px = cx + Math.cos(a) * r;
          const py = cy + Math.sin(a) * r;
          if (p === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
