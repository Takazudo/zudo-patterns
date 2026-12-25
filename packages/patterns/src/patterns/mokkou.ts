import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Medallion Size (Granularity)',
    type: 'slider',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 8,
  },
  {
    // Number of rounded lobes around the medallion. Mokkou crests are 4-lobed;
    // exposing it lets the motif vary toward 5/6-lobe quince variants. was 4.
    key: 'lobes',
    label: 'Lobes',
    type: 'slider',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1.25,
  },
  colorOffsetParam(),
];

/**
 * Mokkou — the quince/gourd crest motif: a rounded-lobed medallion (a ring of
 * fat petal-circles surrounding a central circle) tiled across the field, with a
 * smaller concentric medallion nested inside each for the heraldic double ring.
 */
// scheme-mode: semantic — bg fill + lobed medallions cycled from fg pool
export const mokkou: PatternGenerator = {
  name: 'mokkou',
  displayName: 'Mokkou',
  description: 'The quince-crest medallion — a ring of fat rounded lobes around a central circle, nested in a double ring and tiled into a heraldic field.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const lobes = Math.max(3, Math.round(getParam(options, paramDefs, 'lobes')));
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, cell * 0.04);
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const ringR = cell * 0.34; // radius of the lobe ring
    const lobeR = (Math.PI * ringR) / lobes * 0.62; // fat lobe radius

    ctx.lineWidth = lw;

    const drawMedallion = (cx: number, cy: number, scale: number, c: string): void => {
      ctx.strokeStyle = c;
      // Central circle.
      ctx.beginPath();
      ctx.arc(cx, cy, lobeR * scale, 0, Math.PI * 2);
      ctx.stroke();
      // Ring of lobes.
      for (let k = 0; k < lobes; k++) {
        const a = (Math.PI * 2 * k) / lobes - Math.PI / 2;
        const lx = cx + Math.cos(a) * ringR * scale;
        const ly = cy + Math.sin(a) * ringR * scale;
        ctx.beginPath();
        ctx.arc(lx, ly, lobeR * scale, 0, Math.PI * 2);
        ctx.stroke();
      }
    };

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) {
          idx++;
          continue;
        }
        drawMedallion(cx, cy, 1, pick(idx));
        drawMedallion(cx, cy, 0.55, pick(idx + 1));
        idx++;
      }
    }
  },
};
