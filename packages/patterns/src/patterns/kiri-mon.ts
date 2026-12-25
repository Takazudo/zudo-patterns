import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  colorOffsetParam(),
];

// Kiri-mon (paulownia crest): the formal go-shichi-no-kiri crest — three
// upright flower-spikes rising from a fan of paulownia leaves. Drawn as a
// repeating mon emblem.
// scheme-mode: semantic — bg fill + paulownia crest glyphs from fg pool
export const kiriMon: PatternGenerator = {
  name: 'kiri-mon',
  displayName: 'Kiri Mon',
  description: 'Paulownia crest — three upright blossom-spikes crowning a fan of broad leaves, the noble kiri emblem of imperial and governmental rank.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const palette = fgColors.length > 0 ? fgColors : ['#000000'];
    const pick = (i: number): string => palette[wrapIndex(i + colorOffset, palette.length)];

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;
    const s = cell * 0.42;

    // A single spike of blossoms: stem + three stacked buds.
    const spike = (cx: number, cy: number, h: number, color: string): void => {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.5, s * 0.06);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx, cy - h);
      ctx.stroke();
      ctx.fillStyle = color;
      const buds = 3;
      for (let b = 0; b < buds; b++) {
        const by = cy - h * (0.45 + b * 0.27);
        const br = s * (0.12 - b * 0.02);
        ctx.beginPath();
        ctx.arc(cx, by, br, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    // A paulownia leaf: a rounded heart drawn as a filled bezier blob.
    const leaf = (cx: number, cy: number, w: number, color: string): void => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.bezierCurveTo(cx - w, cy - w * 0.4, cx - w * 0.5, cy - w * 1.3, cx, cy - w * 1.0);
      ctx.bezierCurveTo(cx + w * 0.5, cy - w * 1.3, cx + w, cy - w * 0.4, cx, cy);
      ctx.closePath();
      ctx.fill();
    };

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cell + (row % 2 === 0 ? 0 : cell / 2) + ox;
        const cy = row * cell + oy + s * 0.5;
        const color = pick(row + col);
        // Three fan leaves.
        leaf(cx, cy, s * 0.55, color);
        leaf(cx - s * 0.55, cy, s * 0.42, color);
        leaf(cx + s * 0.55, cy, s * 0.42, color);
        // Three blossom spikes rising above (center tallest).
        spike(cx, cy - s * 0.7, s * 0.95, color);
        spike(cx - s * 0.4, cy - s * 0.6, s * 0.7, color);
        spike(cx + s * 0.4, cy - s * 0.6, s * 0.7, color);
      }
    }
  },
};
