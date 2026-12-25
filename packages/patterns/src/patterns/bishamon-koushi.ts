import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 5,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    // Inner hexagon scale that creates the lattice "frame" thickness. was 0.62.
    key: 'innerScale',
    label: 'Inner Scale',
    type: 'slider',
    min: 0.3,
    max: 0.85,
    step: 0.05,
    defaultValue: 0.62,
  },
  colorOffsetParam(),
];

/**
 * Bishamon-koushi — the Bishamon lattice (the armour-scale crest expressed as a
 * trellis): a honeycomb of flat-top hexagons each filled with a smaller nested
 * hexagon, so the negative space reads as the interlocking three-tile weave of
 * the Bishamonten kikkō armour pattern.
 */
// scheme-mode: semantic — bg fill + nested-hexagon lattice cycled from fg pool
export const bishamonKoushi: PatternGenerator = {
  name: 'bishamon-koushi',
  displayName: 'Bishamon Koushi',
  description: 'The Bishamon armour-lattice — a honeycomb of flat-top hexagons each holding a nested hexagon, the negative space weaving into interlocking armour scales.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const baseCell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const innerScale = getParam(options, paramDefs, 'innerScale');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    const r = baseCell * 0.62;
    // Flat-top hex lattice spacing.
    const colW = r * Math.sqrt(3);
    const rowH = r * 1.5;

    const { ox } = centeredGridOrigin(width, height, colW);
    const { oy } = centeredGridOrigin(width, height, rowH);
    const cols = Math.ceil(width / colW) + 4;
    const rows = Math.ceil(height / rowH) + 4;

    const hexPath = (cx: number, cy: number, rad: number): void => {
      ctx.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = (Math.PI / 3) * k + Math.PI / 6;
        const x = cx + Math.cos(a) * rad;
        const y = cy + Math.sin(a) * rad;
        if (k === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    };

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * colW + (row % 2 === 0 ? 0 : colW / 2) + ox;
        const cy = row * rowH + oy;
        const tint = rand() * 0.001; // unconditional rand() for PRNG stability
        if (cx < -baseCell || cx > width + baseCell || cy < -baseCell || cy > height + baseCell) {
          idx++;
          continue;
        }
        // Outer filled hex (lattice frame).
        ctx.fillStyle = pick(idx);
        hexPath(cx, cy, r + tint);
        ctx.fill();
        // Inner hex punched in bg-adjacent tone via a second fg color.
        ctx.fillStyle = pick(idx + 1);
        hexPath(cx, cy, r * innerScale);
        ctx.fill();
        idx++;
      }
    }
  },
};
