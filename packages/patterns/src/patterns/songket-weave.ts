import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'divisions',
    label: 'Divisions',
    type: 'slider',
    min: 4,
    max: 20,
    step: 1,
    defaultValue: 10,
  },
  {
    key: 'weftSpacing',
    label: 'Weft Thread Spacing',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Songket weave — supplementary-weft diamond brocade. A woven ground of fine
 * horizontal weft lines overlaid with a diamond grid of gold-thread brocade
 * motifs (filled diamonds with a small center boss), the songket float-weave.
 */
// scheme-mode: semantic — bg + ground/brocade-thread colors from fg pool
export const songketWeave: PatternGenerator = {
  name: 'songket-weave',
  displayName: 'Songket Weave',
  description:
    'A richly woven brocade grid of repeating diamond motifs, evoking gold-thread songket cloth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const divisions = Math.max(2, Math.round(getParam(options, paramDefs, 'divisions')));
    const weftSpacing = Math.max(1, Math.round(getParam(options, paramDefs, 'weftSpacing')));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = Math.max(width, height) / divisions / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const base = Math.floor(rand() * fgColors.length);
    const ground = fgColors[(base + colorOffset) % fgColors.length];
    const brocade = fgColors[(base + colorOffset + 3) % fgColors.length];
    const boss = fgColors[(base + colorOffset + 5) % fgColors.length];

    // Woven ground: full sheet then fine weft float lines for cloth texture.
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = withAlpha(boss, 0.12);
    ctx.lineWidth = 1;
    for (let y = 0; y < height; y += weftSpacing) {
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(width, y + 0.5);
      ctx.stroke();
    }

    const diamond = (cx: number, cy: number, r: number): void => {
      ctx.beginPath();
      ctx.moveTo(cx, cy - r);
      ctx.lineTo(cx + r, cy);
      ctx.lineTo(cx, cy + r);
      ctx.lineTo(cx - r, cy);
      ctx.closePath();
      ctx.fill();
    };

    // Diamond brocade lattice on a half-drop grid.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + (row % 2 === 0 ? 0 : cell / 2) + ox;
        const cy = row * cell + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        ctx.fillStyle = brocade;
        diamond(cx, cy, cell * 0.4);
        ctx.fillStyle = ground;
        diamond(cx, cy, cell * 0.22);
        ctx.fillStyle = boss;
        ctx.beginPath();
        ctx.arc(cx, cy, cell * 0.08, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
