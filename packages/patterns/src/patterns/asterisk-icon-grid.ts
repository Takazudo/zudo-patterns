import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of asterisk cells across the canvas at granularity 1.
  { type: 'slider', key: 'iconCount', label: 'Icon Count', min: 4, max: 18, step: 1, defaultValue: 9 },
  // Number of radiating strokes per asterisk.
  { type: 'slider', key: 'arms', label: 'Arms', min: 3, max: 8, step: 1, defaultValue: 6 },
  // Stroke width of each arm in px.
  { type: 'slider', key: 'strokeWidth', label: 'Stroke Width', min: 1, max: 7, step: 0.5, defaultValue: 3 },
  // Granularity scales the asterisk cell size (tiling).
  granularityParam({ label: 'Icon Size' }),
];

/**
 * Asterisk Icon Grid — a grid of asterisk (*) icons, each a set of strokes
 * radiating through a common center, the typographic asterisk repeated.
 */
// scheme-mode: minimal-2 — one fg icon color over open bg
export const asteriskIconGrid: PatternGenerator = {
  name: 'asterisk-icon-grid',
  displayName: 'Asterisk Icon Grid',
  description: 'A grid of asterisk icons with strokes radiating through a center',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const iconCount = Math.round(getParam(options, paramDefs, 'iconCount'));
    const arms = Math.round(getParam(options, paramDefs, 'arms'));
    const strokeWidth = getParam(options, paramDefs, 'strokeWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const pick = Math.floor(rand() * fgColors.length);
    const color = fgColors[pick % fgColors.length];

    const cell = (Math.max(width, height) / iconCount) * granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const r = cell * 0.42;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    ctx.strokeStyle = color;
    ctx.lineWidth = strokeWidth;
    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell * 0.5;
        const cy = row * cell + oy + cell * 0.5;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
        ctx.beginPath();
        for (let a = 0; a < arms; a++) {
          const ang = (a / arms) * Math.PI * 2;
          ctx.moveTo(cx - Math.cos(ang) * r, cy - Math.sin(ang) * r);
          ctx.lineTo(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r);
        }
        ctx.stroke();
      }
    }
  },
};
