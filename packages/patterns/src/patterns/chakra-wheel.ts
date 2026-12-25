import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Wheel Size (Granularity)',
    type: 'slider',
    min: 5,
    max: 22,
    step: 1,
    defaultValue: 9,
  },
  {
    // 24 is the canonical spoke count of the Ashoka Chakra on the Indian flag;
    // the slider lets it vary but the default honours the source motif.
    key: 'spokes',
    label: 'Spokes',
    type: 'slider',
    min: 6,
    max: 24,
    step: 1,
    defaultValue: 24,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 3,
    step: 0.25,
    defaultValue: 1,
  },
  colorOffsetParam(),
];

/**
 * Chakra wheel — a tiled grid of Ashoka-style spoked dharma wheels: an outer
 * rim, an inner hub ring, and radiating spokes, echoing the 24-spoke chakra at
 * the centre of the Indian flag.
 */
// scheme-mode: semantic — bg fill + spoked wheel strokes cycled from fg pool
export const chakraWheel: PatternGenerator = {
  name: 'chakra-wheel',
  displayName: 'Chakra Wheel',
  description: 'A tiled grid of Ashoka-style dharma wheels with an outer rim, hub ring and radiating spokes, recalling the 24-spoke chakra of the Indian flag.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const spokes = Math.round(getParam(options, paramDefs, 'spokes'));
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.6, cell * 0.04);

    const palette = fgColors.length > 0 ? fgColors : ['#000000'];
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => palette[wrapIndex(i + colorOffset, palette.length)];

    ctx.lineWidth = lw;
    ctx.lineCap = 'round';

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;
    const rOuter = cell * 0.44;
    const rHub = cell * 0.16;

    let idx = 0;
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        // Spokes from hub to rim.
        ctx.strokeStyle = pick(idx);
        for (let k = 0; k < spokes; k++) {
          const a = (Math.PI * 2 * k) / spokes;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a) * rHub, cy + Math.sin(a) * rHub);
          ctx.lineTo(cx + Math.cos(a) * rOuter, cy + Math.sin(a) * rOuter);
          ctx.stroke();
        }

        // Outer rim.
        ctx.strokeStyle = pick(idx + 1);
        ctx.beginPath();
        ctx.arc(cx, cy, rOuter, 0, Math.PI * 2);
        ctx.stroke();

        // Hub ring.
        ctx.strokeStyle = pick(idx + 2);
        ctx.beginPath();
        ctx.arc(cx, cy, rHub, 0, Math.PI * 2);
        ctx.stroke();

        idx++;
      }
    }
  },
};
