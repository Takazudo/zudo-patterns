import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellCount',
    label: 'Cell Count',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'jumboRatio',
    label: 'Jumbo Dot Ratio',
    min: 0.3,
    max: 0.8,
    step: 0.02,
    defaultValue: 0.5,
  },
  {
    type: 'slider',
    key: 'microCount',
    label: 'Micro Dots Per Cell',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'microRatio',
    label: 'Micro Dot Ratio',
    min: 0.04,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.1,
  },
  granularityParam(),
];

/**
 * Jumbo + Micro Dot Blend — each grid cell pairs one large jumbo dot with a
 * scatter of tiny micro dots, blending two dot scales in the same field.
 */
// scheme-mode: semantic — bg + jumbo/micro dots from fg pool
export const jumboMicroDotBlend: PatternGenerator = {
  name: 'jumbo-micro-dot-blend',
  displayName: 'Jumbo Micro Dot Blend',
  description: 'Grid pairing a large jumbo dot with a scatter of micro dots per cell',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cellCount = getParam(options, paramDefs, 'cellCount');
    const jumboRatio = getParam(options, paramDefs, 'jumboRatio');
    const microCount = Math.round(getParam(options, paramDefs, 'microCount'));
    const microRatio = getParam(options, paramDefs, 'microRatio');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / cellCount / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const jumboR = (cell * jumboRatio) / 2;
    const microR = Math.max(0.5, (cell * microRatio) / 2);

    // Guaranteed central jumbo dot.
    ctx.fillStyle = fgColors[0];
    ctx.beginPath();
    ctx.arc(width / 2, height / 2, Math.max(1, jumboR), 0, Math.PI * 2);
    ctx.fill();

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        const jumboPick = rand();

        // Always advance the PRNG for the micro scatter offsets, even if offscreen.
        const microOffsets: number[] = [];
        for (let m = 0; m < microCount; m++) {
          microOffsets.push(rand(), rand(), rand());
        }
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const jIdx = Math.floor(jumboPick * fgColors.length) % fgColors.length;
        ctx.fillStyle = fgColors[jIdx];
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(0.75, jumboR), 0, Math.PI * 2);
        ctx.fill();

        for (let m = 0; m < microCount; m++) {
          const a = microOffsets[m * 3] * Math.PI * 2;
          const dist = (jumboRatio / 2 + 0.15 + microOffsets[m * 3 + 1] * 0.35) * cell;
          const mx = cx + Math.cos(a) * dist;
          const my = cy + Math.sin(a) * dist;
          const mIdx = Math.floor(microOffsets[m * 3 + 2] * fgColors.length) % fgColors.length;
          ctx.fillStyle = fgColors[mIdx];
          ctx.beginPath();
          ctx.arc(mx, my, microR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
