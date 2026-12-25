import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1,
    max: 5,
    step: 0.5,
    defaultValue: 2,
  },
  {
    // Length of the fret arms relative to the cell — controls the manji reach.
    key: 'armReach',
    label: 'Arm Reach',
    type: 'slider',
    min: 0.4,
    max: 0.95,
    step: 0.05,
    defaultValue: 0.7,
    advanced: true,
  },
  // rng-choice: per-render color cycling offset into the fg pool.
  colorOffsetParam(),
];

/**
 * Sayagata — interlocking Buddhist key-fret (manji / 卍) lattice. Each grid cell
 * carries an L-armed fret whose arms link to neighbours, weaving the continuous
 * diagonal key-fret band characteristic of the saya brocade. Stroke-only.
 */
// scheme-mode: semantic — bg fill + interlocking key-fret strokes cycled from fg pool
export const sayagata: PatternGenerator = {
  name: 'sayagata',
  displayName: 'Sayagata',
  description:
    'A traditional Japanese lattice of interlocking key-fret hooks linking into a continuous woven maze',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = (Math.max(width, height) / 9) / granularity;
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, cell * 0.02);
    const armReach = getParam(options, paramDefs, 'armReach');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    ctx.lineWidth = lw;
    ctx.lineCap = 'square';
    ctx.lineJoin = 'miter';

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const a = cell * armReach * 0.5; // half-arm length

    // Anchor grid about the canvas center so granularity scales symmetrically.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;

        if (cx + cell < 0 || cx - cell > width || cy + cell < 0 || cy - cell > height) {
          idx++;
          continue;
        }

        // Manji glyph: a plus with each arm bent 90° clockwise — drawn as a
        // single continuous polyline so neighbouring cells visually link.
        ctx.strokeStyle = fgColors[wrapIndex(idx + colorOffset, fgColors.length)];
        ctx.beginPath();
        // up arm bent right
        ctx.moveTo(cx + a, cy - a);
        ctx.lineTo(cx, cy - a);
        ctx.lineTo(cx, cy);
        // right arm bent down
        ctx.lineTo(cx + a, cy);
        ctx.lineTo(cx + a, cy + a);
        ctx.moveTo(cx, cy);
        // left arm bent up
        ctx.lineTo(cx - a, cy);
        ctx.lineTo(cx - a, cy - a);
        ctx.moveTo(cx, cy);
        // down arm bent left
        ctx.lineTo(cx, cy + a);
        ctx.lineTo(cx - a, cy + a);
        ctx.stroke();

        idx++;
      }
    }
  },
};
