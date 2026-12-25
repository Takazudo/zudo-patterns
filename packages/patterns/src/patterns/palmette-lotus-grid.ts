import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions', min: 3, max: 12, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'petals', label: 'Palmette Petals', min: 5, max: 13, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'spread', label: 'Fan Spread', min: 0.5, max: 1.4, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.5, max: 4, step: 0.25, defaultValue: 1.5, advanced: true },
  granularityParam(),
];

/**
 * Palmette-and-lotus grid — the alternating Egyptian/Greek motif laid out as a
 * tiled lattice: upright fan palmettes and pendant lotus blossoms swapping in a
 * checkerboard, the staple of classical decorative borders rendered as a field.
 */
// scheme-mode: semantic — bg + palmette/lotus motifs from fg pool
export const palmetteLotusGrid: PatternGenerator = {
  name: 'palmette-lotus-grid',
  displayName: 'Palmette and Lotus Grid',
  description: 'Checkerboard lattice of upright fan palmettes alternating with lotus blossoms',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const petals = Math.max(5, Math.round(getParam(options, paramDefs, 'petals')));
    const spread = getParam(options, paramDefs, 'spread');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const cell = (Math.max(width, height) / gridDivisions) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const rows = Math.ceil(height / cell) + 4;
    const cols = Math.ceil(width / cell) + 4;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(0.5, lineWidth / granularity);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        const wobble = rand() * 0.2 - 0.1; // unconditional draw per cell
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        const cx = x + cell / 2;
        const cy = y + cell / 2;
        const motifColor = fgColors[((row + col) % fgColors.length + fgColors.length) % fgColors.length];
        ctx.strokeStyle = motifColor;
        const upright = (row + col) % 2 === 0;
        const size = cell * 0.4 * (1 + wobble);

        if (upright) {
          drawPalmette(ctx, cx, cy + cell * 0.25, size, petals, spread);
        } else {
          drawLotus(ctx, cx, cy - cell * 0.25, size, spread);
        }
      }
    }
  },
};

function drawPalmette(
  ctx: CanvasRenderingContext2D,
  cx: number,
  baseY: number,
  size: number,
  petals: number,
  spread: number,
): void {
  const halfArc = (Math.PI / 2) * spread;
  for (let p = 0; p < petals; p++) {
    const t = petals === 1 ? 0.5 : p / (petals - 1);
    const angle = -Math.PI / 2 + (t - 0.5) * 2 * halfArc;
    const len = size * (0.6 + 0.4 * Math.sin(t * Math.PI));
    const tipX = cx + Math.cos(angle) * len;
    const tipY = baseY + Math.sin(angle) * len;
    ctx.beginPath();
    ctx.moveTo(cx, baseY);
    ctx.quadraticCurveTo(
      cx + Math.cos(angle) * len * 0.5 - Math.sin(angle) * len * 0.16,
      baseY + Math.sin(angle) * len * 0.5,
      tipX,
      tipY,
    );
    ctx.stroke();
  }
}

function drawLotus(
  ctx: CanvasRenderingContext2D,
  cx: number,
  baseY: number,
  size: number,
  spread: number,
): void {
  const w = size * spread;
  // central upright bud
  ctx.beginPath();
  ctx.moveTo(cx, baseY + size);
  ctx.lineTo(cx, baseY - size * 0.6);
  ctx.stroke();
  // two outward-curling sepals
  ctx.beginPath();
  ctx.moveTo(cx, baseY + size);
  ctx.quadraticCurveTo(cx - w, baseY + size * 0.3, cx - w * 0.55, baseY - size * 0.5);
  ctx.moveTo(cx, baseY + size);
  ctx.quadraticCurveTo(cx + w, baseY + size * 0.3, cx + w * 0.55, baseY - size * 0.5);
  ctx.stroke();
}
