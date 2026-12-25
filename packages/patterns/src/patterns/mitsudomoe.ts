import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'spin',
    label: 'Spin Phase',
    type: 'slider',
    min: 0,
    max: 6.28,
    step: 0.1,
    defaultValue: 0,
  },
  colorOffsetParam(),
];

// Mitsudomoe (three-comma tomoe): the threefold swirling-comma crest, an
// emblem of thunder and water tiled across the field. Each comma is a teardrop
// spiral chasing the next around a common hub.
// scheme-mode: semantic — bg fill + three-comma swirl glyphs from fg pool
export const mitsudomoe: PatternGenerator = {
  name: 'tomoe-mitsudomoe',
  displayName: 'Mitsudomoe',
  description: 'Three-comma tomoe crest — a trio of swirling teardrops chasing each other around a hub, the ancient emblem of thunder, water, and the war drum.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const spin = getParam(options, paramDefs, 'spin');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const palette = fgColors.length > 0 ? fgColors : ['#000000'];
    const pick = (i: number): string => palette[wrapIndex(i + colorOffset, palette.length)];

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;
    const R = cell * 0.46;

    const comma = (cx: number, cy: number, baseAngle: number, color: string): void => {
      // Teardrop: a fat head circle tapering along a curved tail into the hub.
      ctx.fillStyle = color;
      ctx.beginPath();
      const headX = cx + Math.cos(baseAngle) * R * 0.5;
      const headY = cy + Math.sin(baseAngle) * R * 0.5;
      const headR = R * 0.42;
      // Head bulb.
      ctx.arc(headX, headY, headR, 0, Math.PI * 2);
      ctx.fill();
      // Curved tail sweeping from the bulb edge back into the hub.
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      const tan = baseAngle + Math.PI / 2;
      const cpX = cx + Math.cos(baseAngle) * R;
      const cpY = cy + Math.sin(baseAngle) * R;
      ctx.quadraticCurveTo(cpX, cpY, headX + Math.cos(tan) * headR, headY + Math.sin(tan) * headR);
      ctx.quadraticCurveTo(headX, headY, cx, cy);
      ctx.closePath();
      ctx.fill();
    };

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cell + ox;
        const cy = row * cell + oy;
        const color = pick(row + col);
        for (let k = 0; k < 3; k++) {
          comma(cx, cy, spin + (k * 2 * Math.PI) / 3, color);
        }
      }
    }
  },
};
