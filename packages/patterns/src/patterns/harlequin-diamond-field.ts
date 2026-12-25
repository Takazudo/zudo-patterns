import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of diamond columns across the canvas at granularity 1.
  { type: 'slider', key: 'diamondCount', label: 'Diamond Count', min: 3, max: 12, step: 1, defaultValue: 6 },
  // Vertical stretch of each diamond (height = width * aspect).
  { type: 'slider', key: 'aspect', label: 'Diamond Aspect', min: 1, max: 2.5, step: 0.1, defaultValue: 1.6 },
  // Granularity scales the diamond size (tiling).
  granularityParam({ label: 'Diamond Size' }),
];

/**
 * Harlequin Diamond Field — the tall two-color diamond lozenges of harlequin /
 * jester costume, a rhombus tiling alternating between two foreground colors.
 */
// scheme-mode: minimal-2 — fg diamonds over bg in a checker of two tones
export const harlequinDiamondField: PatternGenerator = {
  name: 'harlequin-diamond-field',
  displayName: 'Harlequin Diamond Field',
  description: 'Tall alternating-color diamond lozenges in a harlequin rhombus tiling',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const diamondCount = Math.round(getParam(options, paramDefs, 'diamondCount'));
    const aspect = getParam(options, paramDefs, 'aspect');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Two seeded diamond colors (consume rand() unconditionally).
    const rot = Math.floor(rand() * fgColors.length);
    const colA = fgColors[rot % fgColors.length];
    const colB = fgColors[(rot + 1) % fgColors.length];

    const w = (Math.max(width, height) / diamondCount) * granularity;
    const h = w * aspect;
    // Anchor on the smaller cell metric so the central diamond stays put.
    const { ox, oy } = centeredGridOrigin(width, height, w);

    const cols = Math.ceil(width / w) + 4;
    const rows = Math.ceil(height / h) + 4;
    const hw = w / 2;
    const hh = h / 2;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * w + ox + hw;
        const cy = row * h + oy + hh;
        if (cx < -w || cx > width + w || cy < -h || cy > height + h) continue;
        ctx.fillStyle = ((row + col) % 2 === 0) ? colA : colB;
        ctx.beginPath();
        ctx.moveTo(cx, cy - hh);
        ctx.lineTo(cx + hw, cy);
        ctx.lineTo(cx, cy + hh);
        ctx.lineTo(cx - hw, cy);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
