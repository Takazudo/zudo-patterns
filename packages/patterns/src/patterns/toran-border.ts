import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'unitSize',
    label: 'Festoon Size (Granularity)',
    type: 'slider',
    min: 6,
    max: 28,
    step: 1,
    defaultValue: 12,
  },
  {
    key: 'rowGap',
    label: 'Row Gap',
    type: 'slider',
    min: 1,
    max: 2.5,
    step: 0.1,
    defaultValue: 1.5,
  },
  colorOffsetParam(),
];

/**
 * Toran border — the hanging doorway garland (bandhanwar) of Indian thresholds:
 * stacked rows of swagged arcs each carrying a dangling leaf/mango pendant,
 * row after row of auspicious festoons strung across the door head.
 */
// scheme-mode: semantic — bg fill + swag arcs + hanging pendants cycled from fg pool
export const toranBorder: PatternGenerator = {
  name: 'toran-border',
  displayName: 'Toran Border',
  description: 'The hanging doorway garland of Indian thresholds — stacked rows of swagged arcs with dangling mango-leaf pendants, strung as auspicious festoons.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const unit = Math.max(width, height) / getParam(options, paramDefs, 'unitSize');
    const rowGap = getParam(options, paramDefs, 'rowGap');
    const rowH = unit * rowGap;

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => palette[wrapIndex(i + colorOffset, palette.length)];

    ctx.lineWidth = Math.max(0.8, unit * 0.06);
    ctx.lineCap = 'round';

    const cols = Math.ceil(width / unit) + 2;
    const rows = Math.ceil(height / rowH) + 2;
    const sag = unit * 0.55;

    let idx = 0;
    for (let row = -1; row < rows; row++) {
      const y = row * rowH;
      for (let col = -1; col < cols; col++) {
        const x0 = col * unit;
        const x1 = x0 + unit;
        const xm = x0 + unit / 2;

        // Swag arc dipping between two hang points.
        ctx.strokeStyle = pick(idx);
        ctx.beginPath();
        ctx.moveTo(x0, y);
        ctx.quadraticCurveTo(xm, y + sag, x1, y);
        ctx.stroke();

        // Dangling pendant (mango leaf) from the dip.
        const py = y + sag;
        ctx.fillStyle = pick(idx + 1);
        ctx.beginPath();
        ctx.moveTo(xm, py);
        ctx.quadraticCurveTo(xm - unit * 0.16, py + unit * 0.28, xm, py + unit * 0.55);
        ctx.quadraticCurveTo(xm + unit * 0.16, py + unit * 0.28, xm, py);
        ctx.closePath();
        ctx.fill();

        // Bead at each hang point.
        ctx.fillStyle = pick(idx + 2);
        ctx.beginPath();
        ctx.arc(x0, y, unit * 0.07, 0, Math.PI * 2);
        ctx.fill();

        idx++;
      }
    }
  },
};
