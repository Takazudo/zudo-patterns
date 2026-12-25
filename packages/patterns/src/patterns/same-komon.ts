import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 8,
    max: 40,
    step: 1,
    defaultValue: 20,
  },
  {
    key: 'dotSize',
    label: 'Dot Size',
    type: 'slider',
    min: 0.4,
    max: 1.6,
    step: 0.1,
    defaultValue: 0.9,
  },
  colorOffsetParam(),
];

// Same-komon (sharkskin small-crest): myriad tiny dots laid in nested
// concentric quarter-arcs that read as the fine speckled hide of a shark.
// scheme-mode: semantic — bg fill + minute dot stipple cycled from fg pool
export const sameKomon: PatternGenerator = {
  name: 'same-komon',
  displayName: 'Same Komon',
  description: 'Sharkskin komon — myriad minute dots ranked along nested fan-arcs, the dense speckled hide that defined samurai formal cloth.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const dotR = Math.max(0.4, cell * 0.045 * getParam(options, paramDefs, 'dotSize'));
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const palette = fgColors.length > 0 ? fgColors : ['#000000'];
    const pick = (i: number): string => palette[wrapIndex(i + colorOffset, palette.length)];

    const block = cell * 3;
    const { ox, oy } = centeredGridOrigin(width, height, block);
    const cols = Math.ceil(width / block) + 2;
    const rows = Math.ceil(height / block) + 2;

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        // Each block hosts a fan whose apex is the block corner; dots ride
        // concentric arcs spreading from that corner.
        const apexX = col * block + ox;
        const apexY = row * block + oy;
        ctx.fillStyle = pick(row + col);
        const rings = 7;
        for (let ring = 1; ring <= rings; ring++) {
          const radius = (ring / rings) * block * 0.95;
          const count = ring * 4;
          for (let k = 0; k < count; k++) {
            const a = (Math.PI / 2) * (k / (count - 1 || 1));
            const x = apexX + Math.cos(a) * radius;
            const y = apexY + Math.sin(a) * radius;
            ctx.beginPath();
            ctx.arc(x, y, dotR, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }
  },
};
