import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1.5,
  },
  colorOffsetParam(),
];

// Manji-tsunagi (linked manji): the auspicious manji (left-facing Buddhist
// whirlwind) repeated and joined arm-to-arm into a continuous interlocking
// fretwork — the sayagata's parent motif, here as freestanding linked glyphs.
// scheme-mode: semantic — bg fill + linked manji fretwork strokes from fg pool
export const manjiTsunagi: PatternGenerator = {
  name: 'manji-tsunagi',
  displayName: 'Manji Tsunagi',
  description: 'Linked manji — the auspicious Buddhist whirlwind glyph repeated and joined arm-to-arm into an endless interlocking fretwork of good fortune.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, cell * 0.05);
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const palette = fgColors.length > 0 ? fgColors : ['#000000'];
    const pick = (i: number): string => palette[wrapIndex(i + colorOffset, palette.length)];

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;

    ctx.lineWidth = lw;
    ctx.lineJoin = 'miter';
    ctx.lineCap = 'butt';

    const u = cell * 0.25; // arm unit length

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cell + ox;
        const cy = row * cell + oy;
        ctx.strokeStyle = pick(row + col);
        // Manji: a plus whose four arms each turn a right angle, all bending
        // the same rotational sense. Drawn as four identical L-arms rotated 90°.
        for (let k = 0; k < 4; k++) {
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate((k * Math.PI) / 2);
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(2 * u, 0); // out along the arm
          ctx.lineTo(2 * u, u); // turn (gives the swastika hook)
          ctx.stroke();
          ctx.restore();
        }
      }
    }
  },
};
