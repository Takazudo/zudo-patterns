import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, darken } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellDivisions',
    label: 'Cell Divisions',
    type: 'slider',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1.5,
    max: 9,
    step: 0.5,
    defaultValue: 4,
  },
  {
    // Floret terminal size at the rod ends, as fraction of cell.
    key: 'floretSize',
    label: 'Floret Size',
    type: 'slider',
    min: 0,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.09,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Pictish Z-rod — the enigmatic Z-shaped "rod" symbol that crosses Pictish
 * double-disc and crescent stones, terminating in floral/arrow finials. Each
 * cell pairs a double-disc with a Z-rod struck diagonally through it; the rod
 * ends flare into florets. Tiled into a field of Pictish symbol-stone glyphs.
 */
// scheme-mode: semantic — bg + disc + Z-rod glyphs from fg pool
export const pictsZRod: PatternGenerator = {
  name: 'picts-z-rod',
  displayName: 'Pictish Z-Rod',
  description: 'Pictish double-disc and Z-rod symbol glyphs tiled in a field',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(width, height) / cellDivisions / granularity;
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const floretSize = getParam(options, paramDefs, 'floretSize');

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const discR = cell * 0.16;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // Unconditional rand: glyph color.
        const colorIdx = (Math.abs(row + col) + Math.floor(rand() * fgColors.length)) % fgColors.length;
        const color = fgColors[colorIdx];

        const dx = cell * 0.26;
        // Two discs of the double-disc symbol.
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        for (const sx of [cx - dx, cx + dx]) {
          ctx.beginPath();
          ctx.arc(sx, cy, discR, 0, Math.PI * 2);
          ctx.stroke();
          ctx.fillStyle = withAlpha(color, 0.25);
          ctx.fill();
        }

        // Z-rod struck diagonally: vertical-zig-vertical strokes.
        ctx.strokeStyle = darken(color, 0.15);
        ctx.beginPath();
        const zh = cell * 0.3;
        ctx.moveTo(cx - dx * 1.4, cy - zh);
        ctx.lineTo(cx + dx * 0.6, cy - zh);
        ctx.lineTo(cx - dx * 0.6, cy + zh);
        ctx.lineTo(cx + dx * 1.4, cy + zh);
        ctx.stroke();

        // Florets flaring the rod ends.
        if (floretSize > 0) {
          ctx.fillStyle = color;
          for (const [fx, fy] of [
            [cx - dx * 1.4, cy - zh],
            [cx + dx * 1.4, cy + zh],
          ]) {
            ctx.beginPath();
            ctx.arc(fx, fy, cell * floretSize, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }
  },
};
