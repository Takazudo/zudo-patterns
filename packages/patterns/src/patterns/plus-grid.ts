import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'armWidth',
    label: 'Arm Width',
    type: 'slider',
    min: 0.1,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.25,
  },
  {
    // Seed-picks which shuffled fg color paints all plus marks — the seed
    // effectively selects one of the 7 fg palette colors.
    key: 'fgColorIndex',
    label: 'Color',
    type: 'select',
    options: [
      { value: 0, label: '1' },
      { value: 1, label: '2' },
      { value: 2, label: '3' },
      { value: 3, label: '4' },
      { value: 4, label: '5' },
      { value: 5, label: '6' },
      { value: 6, label: '7' },
    ],
    defaultValue: 0,
  },
  {
    // Plus arm half-length as a fraction of cell size — controls how far the arms reach.
    key: 'armLength',
    label: 'Arm Length',
    type: 'slider',
    min: 0.2,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.4,
    advanced: true,
  },
];

/**
 * Plus-grid — a regular grid of thin plus signs on a solid background.
 * Each plus is drawn as two crossing strokes, sized by the granularity slider.
 */
// scheme-mode: semantic
export const plusGrid: PatternGenerator = {
  name: 'plus-grid',
  displayName: 'Plus Grid',
  description: 'Regular grid of thin plus signs on a solid background',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const g = getParam(options, paramDefs, 'granularity');
    const armWidthFrac = getParam(options, paramDefs, 'armWidth');
    const fgColorIndex = Math.round(getParam(options, paramDefs, 'fgColorIndex'));
    const armLengthFrac = getParam(options, paramDefs, 'armLength');

    // Cell size: ~12 tiles across the long edge at g=1; coarser as g rises
    const cell = (Math.max(width, height) / 12) * g;
    const armLen = cell * armLengthFrac;
    const strokeW = Math.max(1, cell * armWidthFrac * 0.3);

    // Anchor the grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const color = fgColors[wrapIndex(fgColorIndex, fgColors.length)];
    ctx.strokeStyle = color;
    ctx.lineWidth = strokeW;
    ctx.lineCap = 'round';

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        // Horizontal arm
        ctx.beginPath();
        ctx.moveTo(cx - armLen, cy);
        ctx.lineTo(cx + armLen, cy);
        ctx.stroke();

        // Vertical arm
        ctx.beginPath();
        ctx.moveTo(cx, cy - armLen);
        ctx.lineTo(cx, cy + armLen);
        ctx.stroke();
      }
    }
  },
};
