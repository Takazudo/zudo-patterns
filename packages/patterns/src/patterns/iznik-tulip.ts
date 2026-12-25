import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Tulip Size (Granularity)',
    type: 'slider',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    key: 'lineWidth',
    label: 'Outline Width',
    type: 'slider',
    min: 0.5,
    max: 3,
    step: 0.25,
    defaultValue: 1.25,
  },
  colorOffsetParam(),
];

/**
 * Iznik tulip (lale) — the upright tulip blossom of Ottoman Iznik ceramic
 * panels, built from a bulbous base, three flaring petals (a tall central spear
 * flanked by two recurved side petals) on a slim stem with a leaf pair. Drawn as
 * filled silhouettes on a brick-offset row lattice for the characteristic
 * scattered-bouquet repeat.
 */
// scheme-mode: semantic — bg fill + tulip body fill + petal/stem strokes cycled from fg pool
export const iznikTulip: PatternGenerator = {
  name: 'iznik-tulip',
  displayName: 'Iznik Tulip',
  description: 'The upright tulip of Ottoman Iznik tilework — a bulbous blossom with a tall central spear petal and two recurved flanks rising from a leafed stem, scattered in a brick-offset bouquet repeat.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, cell * 0.02);

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const colW = cell;
    const rowH = cell;
    const { ox } = centeredGridOrigin(width, height, colW);
    const { oy } = centeredGridOrigin(width, height, rowH);
    const cols = Math.ceil(width / colW) + 2;
    const rows = Math.ceil(height / rowH) + 2;

    const s = cell * 0.42; // blossom half-extent

    let idx = 0;
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        // Brick offset on alternate rows for the bouquet stagger.
        const cx = col * colW + ox + colW / 2 + (row % 2 === 0 ? 0 : colW / 2);
        const cy = row * rowH + oy + rowH / 2;

        // Stem.
        ctx.strokeStyle = pick(idx + 2);
        ctx.beginPath();
        ctx.moveTo(cx, cy + s * 0.95);
        ctx.lineTo(cx, cy - s * 0.1);
        ctx.stroke();

        // Leaf pair off the stem.
        ctx.fillStyle = pick(idx + 3);
        for (const dir of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(cx, cy + s * 0.5);
          ctx.quadraticCurveTo(cx + dir * s * 0.55, cy + s * 0.45, cx + dir * s * 0.1, cy + s * 0.95);
          ctx.quadraticCurveTo(cx + dir * s * 0.05, cy + s * 0.55, cx, cy + s * 0.5);
          ctx.closePath();
          ctx.fill();
        }

        // Bulbous blossom base.
        ctx.fillStyle = pick(idx);
        ctx.beginPath();
        ctx.moveTo(cx - s * 0.45, cy - s * 0.05);
        ctx.quadraticCurveTo(cx - s * 0.55, cy - s * 0.45, cx, cy - s * 0.45);
        ctx.quadraticCurveTo(cx + s * 0.55, cy - s * 0.45, cx + s * 0.45, cy - s * 0.05);
        ctx.quadraticCurveTo(cx, cy + s * 0.15, cx - s * 0.45, cy - s * 0.05);
        ctx.closePath();
        ctx.fill();

        // Central spear petal + two recurved flanks.
        ctx.fillStyle = pick(idx + 1);
        ctx.beginPath();
        ctx.moveTo(cx - s * 0.32, cy - s * 0.35);
        ctx.lineTo(cx, cy - s * 0.95);
        ctx.lineTo(cx + s * 0.32, cy - s * 0.35);
        ctx.closePath();
        ctx.fill();
        for (const dir of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(cx + dir * s * 0.18, cy - s * 0.3);
          ctx.quadraticCurveTo(cx + dir * s * 0.7, cy - s * 0.7, cx + dir * s * 0.55, cy - s * 0.2);
          ctx.quadraticCurveTo(cx + dir * s * 0.4, cy - s * 0.25, cx + dir * s * 0.18, cy - s * 0.3);
          ctx.closePath();
          ctx.fill();
        }
        idx++;
      }
    }
  },
};
