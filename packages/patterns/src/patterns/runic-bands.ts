import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Glyph Size (Granularity)' }),
  {
    key: 'strokeWidth',
    label: 'Stroke Width',
    type: 'slider',
    min: 0.05,
    max: 0.22,
    step: 0.01,
    defaultValue: 0.1,
  },
  {
    key: 'bandGap',
    label: 'Band Gap',
    type: 'slider',
    min: 0.1,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.3,
  },
];

/**
 * Runic Bands — horizontal bands of angular rune-like glyphs.
 * Each cell renders a glyph built from a vertical stave plus a seeded
 * set of angular branch strokes, evoking Elder Futhark runes.
 */
// scheme-mode: semantic — bg + rune strokes from fg pool
export const runicBands: PatternGenerator = {
  name: 'runic-bands',
  displayName: 'Runic Bands',
  description:
    'Horizontal bands filled with rows of angular rune-like glyphs, like carved inscriptions running across the canvas',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const strokeFactor = getParam(options, paramDefs, 'strokeWidth');
    const bandGap = getParam(options, paramDefs, 'bandGap');

    const cellW = (Math.max(width, height) / 14) / granularity;
    const glyphH = cellW * 1.8;
    const rowH = glyphH * (1 + bandGap);
    const lineWidth = Math.max(1, cellW * strokeFactor);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = lineWidth;

    const cols = Math.ceil(width / cellW) + 4;
    const rows = Math.ceil(height / rowH) + 4;

    // Anchor grid about the canvas center — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, cellW);
    const { oy } = centeredGridOrigin(width, height, rowH);

    for (let row = -2; row < rows; row++) {
      const cy = row * rowH + oy + rowH / 2;
      for (let col = -2; col < cols; col++) {
        const cx = col * cellW + ox + cellW / 2;
        // seeded glyph variant + color
        const variant = Math.floor(rand() * 8);
        const colorIdx = Math.floor(rand() * fgColors.length);
        if (cx < -cellW || cx > width + cellW || cy < -rowH || cy > height + rowH) continue;

        ctx.strokeStyle = fgColors[wrapIndex(colorIdx, fgColors.length)];
        const top = cy - glyphH / 2;
        const bot = cy + glyphH / 2;
        const left = cx - cellW * 0.35;
        const right = cx + cellW * 0.35;

        // vertical stave
        ctx.beginPath();
        ctx.moveTo(cx, top);
        ctx.lineTo(cx, bot);
        ctx.stroke();

        // angular branches selected by variant bits
        ctx.beginPath();
        if (variant & 1) { ctx.moveTo(cx, top); ctx.lineTo(right, top + glyphH * 0.3); }
        if (variant & 2) { ctx.moveTo(cx, top); ctx.lineTo(left, top + glyphH * 0.3); }
        if (variant & 4) { ctx.moveTo(cx, cy); ctx.lineTo(right, cy + glyphH * 0.25); }
        if (variant & 8 || variant === 0) { ctx.moveTo(cx, cy - glyphH * 0.15); ctx.lineTo(left, cy + glyphH * 0.15); }
        ctx.stroke();
      }
    }
  },
};
