import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    // Spacing between consecutive rule lines (the weave cell pitch), pre-granularity.
    type: 'slider',
    key: 'pitch',
    label: 'Line Pitch',
    min: 14,
    max: 64,
    step: 1,
    defaultValue: 28,
  },
  {
    // Stroke thickness of each rule line as a fraction of the pitch.
    type: 'slider',
    key: 'lineRatio',
    label: 'Line Thickness',
    min: 0.08,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.22,
  },
  {
    // Length of the over-segment at each crossing as a fraction of the pitch.
    // Larger = the top thread covers more of the junction, deepening the weave.
    type: 'slider',
    key: 'overspan',
    label: 'Weave Bite',
    min: 0.3,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  {
    // Per-seed rotation of which axis sits on top at the origin crossing.
    type: 'slider',
    key: 'parity',
    label: 'Weave Phase',
    min: 0,
    max: 1,
    step: 1,
    defaultValue: 0,
    advanced: true,
  },
];

/**
 * Interlaced Rule Weave — two perpendicular rule-line grids basket-woven together.
 *
 * Unlike a plain crosshatch, the horizontal and vertical threads alternate which
 * one passes ON TOP at every crossing (checkerboard over/under parity), so the
 * field reads as a tactile interlaced weave of fine lines rather than a flat grid.
 * The top thread paints last and bites over the junction by an adjustable span.
 */
// scheme-mode: semantic — bg + woven thread colors from fg pool
export const interlacedRuleWeave: PatternGenerator = {
  name: 'interlaced-rule-weave',
  displayName: 'Interlaced Rule Weave',
  description:
    'Two perpendicular rule-line grids basket-woven so threads alternate over and under at every crossing',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const pitch = getParam(options, paramDefs, 'pitch') / granularity;
    const lineRatio = getParam(options, paramDefs, 'lineRatio');
    const overspan = getParam(options, paramDefs, 'overspan');
    const parity = Math.round(getParam(options, paramDefs, 'parity')) & 1;

    const lineW = Math.max(1, pitch * lineRatio);
    const half = pitch / 2;
    const bite = (pitch * overspan) / 2;

    const hColor = fgColors[0 % fgColors.length];
    const vColor = fgColors[1 % fgColors.length];

    const { ox, oy } = centeredGridOrigin(width, height, pitch);

    const cols = Math.ceil(width / pitch) + 4;
    const rows = Math.ceil(height / pitch) + 4;

    // Crossing center for cell (col,row): the lines run along the cell centers.
    const cx = (col: number): number => col * pitch + ox + half;
    const cy = (row: number): number => row * pitch + oy + half;

    // PASS 1 — draw every line in full, both axes, as the "under" layer.
    ctx.fillStyle = hColor;
    for (let row = -2; row < rows; row++) {
      const y = cy(row) - lineW / 2;
      if (y > height + lineW || y < -pitch) continue;
      ctx.fillRect(-pitch, y, width + 2 * pitch, lineW);
    }
    ctx.fillStyle = vColor;
    for (let col = -2; col < cols; col++) {
      const x = cx(col) - lineW / 2;
      if (x > width + lineW || x < -pitch) continue;
      ctx.fillRect(x, -pitch, lineW, height + 2 * pitch);
    }

    // PASS 2 — at each crossing, repaint the "over" thread's junction segment so it
    // sits on top. Over/under parity flips like a checkerboard: (col+row+parity) even
    // => vertical thread is on top here; odd => horizontal thread is on top.
    for (let row = -2; row < rows; row++) {
      const ycen = cy(row);
      if (ycen > height + pitch || ycen < -pitch) continue;
      for (let col = -2; col < cols; col++) {
        const xcen = cx(col);
        if (xcen > width + pitch || xcen < -pitch) continue;

        const verticalOnTop = ((col + row + parity) & 1) === 0;
        if (verticalOnTop) {
          ctx.fillStyle = vColor;
          ctx.fillRect(xcen - lineW / 2, ycen - bite, lineW, bite * 2);
        } else {
          ctx.fillStyle = hColor;
          ctx.fillRect(xcen - bite, ycen - lineW / 2, bite * 2, lineW);
        }
      }
    }
  },
};
