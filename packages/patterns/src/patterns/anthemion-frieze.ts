import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bandDivisions', label: 'Band Divisions', min: 3, max: 14, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'petalCount', label: 'Palmette Petals', min: 3, max: 11, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'fanSpread', label: 'Fan Spread', min: 0.4, max: 1.4, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.5, max: 4, step: 0.25, defaultValue: 1.5, advanced: true },
  granularityParam(),
];

/**
 * Anthemion frieze — the classical Greek palmette-and-lotus band, alternating
 * upright fan-shaped palmettes with pendant lotus buds connected by sweeping
 * tendrils. Rendered as horizontal repeating courses.
 */
// scheme-mode: semantic — bg + anthemion motifs from fg pool
export const anthemionFrieze: PatternGenerator = {
  name: 'anthemion-frieze',
  displayName: 'Anthemion Frieze',
  description: 'Greek palmette-and-lotus frieze with alternating fans and pendant buds',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandDivisions = getParam(options, paramDefs, 'bandDivisions');
    const petalCount = Math.max(3, Math.round(getParam(options, paramDefs, 'petalCount')));
    const fanSpread = getParam(options, paramDefs, 'fanSpread');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const bandHeight = (Math.max(width, height) / bandDivisions) / granularity;
    const cell = bandHeight;
    const rows = Math.ceil(height / bandHeight) + 4;
    const cols = Math.ceil(width / cell) + 4;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(0.5, lineWidth / granularity);

    for (let row = -2; row < rows; row++) {
      const by = row * bandHeight;
      if (by < -bandHeight || by > height + bandHeight) {
        // consume rand unconditionally for stability
        rand();
        continue;
      }
      const rowColor = fgColors[((row % fgColors.length) + fgColors.length) % fgColors.length];
      const tendrilColor = fgColors[((row + 3) % fgColors.length + fgColors.length) % fgColors.length];
      const rowJitter = rand();

      // baseline tendril running through the band
      ctx.strokeStyle = withAlpha(tendrilColor, 0.7);
      ctx.beginPath();
      const baseY = by + bandHeight * 0.55;
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2;
        const dir = col % 2 === 0 ? 1 : -1;
        ctx.moveTo(cx - cell / 2, baseY);
        ctx.quadraticCurveTo(cx, baseY - dir * bandHeight * 0.25, cx + cell / 2, baseY);
      }
      ctx.stroke();

      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2;
        if (cx < -cell || cx > width + cell) continue;
        const upright = (col + row) % 2 === 0;
        ctx.strokeStyle = rowColor;
        if (upright) {
          drawPalmette(ctx, cx, baseY, bandHeight * 0.42, petalCount, fanSpread, -1);
        } else {
          drawLotusBud(ctx, cx, baseY, bandHeight * 0.34, fanSpread);
        }
      }
      void rowJitter;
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
  dir: number,
): void {
  const halfArc = (Math.PI / 2) * spread;
  for (let p = 0; p < petals; p++) {
    const t = petals === 1 ? 0.5 : p / (petals - 1);
    const angle = -Math.PI / 2 + (t - 0.5) * 2 * halfArc;
    const len = size * (0.6 + 0.4 * Math.sin(t * Math.PI));
    const tipX = cx + Math.cos(angle) * len;
    const tipY = baseY + dir * Math.sin(angle + Math.PI / 2) * len - Math.abs(Math.sin(angle)) * 0;
    ctx.beginPath();
    ctx.moveTo(cx, baseY);
    ctx.quadraticCurveTo(
      cx + Math.cos(angle) * len * 0.5 - Math.sin(angle) * len * 0.18,
      baseY + dir * (len * 0.5) * Math.sin(angle + Math.PI / 2),
      tipX,
      tipY,
    );
    ctx.stroke();
  }
}

function drawLotusBud(
  ctx: CanvasRenderingContext2D,
  cx: number,
  baseY: number,
  size: number,
  spread: number,
): void {
  ctx.beginPath();
  ctx.moveTo(cx, baseY);
  ctx.lineTo(cx, baseY + size);
  ctx.stroke();
  const w = size * spread;
  ctx.beginPath();
  ctx.moveTo(cx, baseY + size);
  ctx.quadraticCurveTo(cx - w, baseY + size * 0.4, cx - w * 0.5, baseY - size * 0.2);
  ctx.moveTo(cx, baseY + size);
  ctx.quadraticCurveTo(cx + w, baseY + size * 0.4, cx + w * 0.5, baseY - size * 0.2);
  ctx.moveTo(cx, baseY + size);
  ctx.lineTo(cx, baseY - size * 0.4);
  ctx.stroke();
}
