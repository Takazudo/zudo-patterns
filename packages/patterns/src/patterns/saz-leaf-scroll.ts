import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Leaf Size (Granularity)',
    type: 'slider',
    min: 2,
    max: 9,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'serrations',
    label: 'Leaf Serrations',
    type: 'slider',
    min: 4,
    max: 10,
    step: 1,
    defaultValue: 7,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 3,
    step: 0.25,
    defaultValue: 1.25,
  },
  colorOffsetParam(),
];

/**
 * Saz leaf scroll — the long, serrated, sickle-curved saz leaf of Ottoman
 * court (saz-style) ornament. Each cell carries a sweeping crescent leaf with a
 * toothed outer edge and a central rib, alternating its sweep direction by
 * column so the leaves chase one another into a continuous undulating scroll.
 */
// scheme-mode: semantic — bg fill + sickle-leaf silhouette + central rib stroke cycled from fg pool
export const sazLeafScroll: PatternGenerator = {
  name: 'saz-leaf-scroll',
  displayName: 'Saz Leaf Scroll',
  description: 'The long sickle-curved saz leaf of Ottoman court ornament — a serrated crescent blade with a sweeping central rib, leaves alternating direction to chase one another into a rolling foliate scroll.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const teeth = Math.round(getParam(options, paramDefs, 'serrations'));
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, cell * 0.02);

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const { ox } = centeredGridOrigin(width, height, cell);
    const { oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;

    const s = cell * 0.5;

    let idx = 0;
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        const flip = (col % 2 === 0 ? 1 : -1) * (row % 2 === 0 ? 1 : -1);

        // Sickle leaf: a crescent from base (left) to tip (right), the upper
        // edge serrated, the lower edge a smooth concave sweep.
        const x0 = cx - s * 0.92;
        const x1 = cx + s * 0.92;
        const baseY = cy + flip * s * 0.35;
        const tipY = cy - flip * s * 0.35;

        ctx.fillStyle = pick(idx);
        ctx.beginPath();
        ctx.moveTo(x0, baseY);
        // Serrated upper edge sweeping toward the tip.
        for (let k = 1; k <= teeth; k++) {
          const t = k / teeth;
          const x = x0 + (x1 - x0) * t;
          const arc = Math.sin(Math.PI * t); // crescent fullness
          const y = baseY + (tipY - baseY) * t - flip * s * 0.85 * arc;
          const notch = k % 2 === 0 ? 0 : -flip * s * 0.14;
          ctx.lineTo(x, y + notch);
        }
        // Smooth concave lower return to the base.
        ctx.quadraticCurveTo(cx, cy + flip * s * 0.15, x0, baseY);
        ctx.closePath();
        ctx.fill();

        // Central rib.
        ctx.strokeStyle = pick(idx + 1);
        ctx.beginPath();
        ctx.moveTo(x0, baseY);
        ctx.quadraticCurveTo(cx, cy - flip * s * 0.35, x1, tipY);
        ctx.stroke();
        idx++;
      }
    }
  },
};
