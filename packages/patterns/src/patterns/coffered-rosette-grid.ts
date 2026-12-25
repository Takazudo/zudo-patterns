import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions', min: 3, max: 12, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'cofferInset', label: 'Coffer Inset', min: 0.05, max: 0.35, step: 0.01, defaultValue: 0.15 },
  { type: 'slider', key: 'rosettePetals', label: 'Rosette Petals', min: 4, max: 12, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'frameWidth', label: 'Frame Width', min: 0.04, max: 0.2, step: 0.01, defaultValue: 0.1, advanced: true },
  granularityParam(),
];

/**
 * Coffered rosette grid — the sunken coffer panels of a Roman vault ceiling
 * (as in the Pantheon), a square grid of recessed boxes each carrying a
 * central carved rosette, with beveled frames for depth.
 */
// scheme-mode: semantic — bg + coffer panels + rosettes from fg pool
export const cofferedRosetteGrid: PatternGenerator = {
  name: 'coffered-rosette-grid',
  displayName: 'Coffered Rosette Grid',
  description: 'Sunken coffer ceiling panels each with a carved central rosette',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const cofferInset = getParam(options, paramDefs, 'cofferInset');
    const rosettePetals = Math.max(4, Math.round(getParam(options, paramDefs, 'rosettePetals')));
    const frameWidth = getParam(options, paramDefs, 'frameWidth');

    const cell = (Math.max(width, height) / gridDivisions) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const inset = cell * cofferInset;
    const fw = cell * frameWidth;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        const tint = rand(); // unconditional
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        const frameColor = fgColors[((row + col) % fgColors.length + fgColors.length) % fgColors.length];
        const panelColor = fgColors[((row + col + 2) % fgColors.length + fgColors.length) % fgColors.length];
        const rosetteColor = fgColors[((row + col + 4) % fgColors.length + fgColors.length) % fgColors.length];

        // outer frame (raised)
        ctx.fillStyle = frameColor;
        ctx.fillRect(x + fw * 0.3, y + fw * 0.3, cell - fw * 0.6, cell - fw * 0.6);
        // bevel highlight / shadow
        ctx.fillStyle = withAlpha(lighten(frameColor, 0.3), 0.5);
        ctx.fillRect(x + fw * 0.3, y + fw * 0.3, cell - fw * 0.6, fw);
        ctx.fillStyle = withAlpha(darken(frameColor, 0.4), 0.5);
        ctx.fillRect(x + fw * 0.3, y + cell - fw * 1.3, cell - fw * 0.6, fw);

        // recessed panel
        ctx.fillStyle = withAlpha(darken(panelColor, 0.2 + tint * 0.15), 0.95);
        ctx.fillRect(x + inset + fw, y + inset + fw, cell - 2 * (inset + fw), cell - 2 * (inset + fw));

        // central rosette
        const rcx = x + cell / 2;
        const rcy = y + cell / 2;
        const rr = (cell / 2 - inset - fw) * 0.7;
        if (rr > 0.5) {
          ctx.strokeStyle = rosetteColor;
          ctx.lineWidth = Math.max(0.5, cell * 0.02 / granularity);
          for (let p = 0; p < rosettePetals; p++) {
            const a = (p / rosettePetals) * Math.PI * 2;
            ctx.beginPath();
            ctx.moveTo(rcx, rcy);
            ctx.quadraticCurveTo(
              rcx + Math.cos(a - 0.3) * rr,
              rcy + Math.sin(a - 0.3) * rr,
              rcx + Math.cos(a) * rr,
              rcy + Math.sin(a) * rr,
            );
            ctx.quadraticCurveTo(
              rcx + Math.cos(a + 0.3) * rr,
              rcy + Math.sin(a + 0.3) * rr,
              rcx,
              rcy,
            );
            ctx.stroke();
          }
          ctx.fillStyle = rosetteColor;
          ctx.beginPath();
          ctx.arc(rcx, rcy, rr * 0.18, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
