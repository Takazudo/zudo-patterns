import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Motif Size (Granularity)',
    type: 'slider',
    min: 6,
    max: 26,
    step: 1,
    defaultValue: 11,
  },
  {
    key: 'dotDensity',
    label: 'Dot Density',
    type: 'slider',
    min: 4,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  colorOffsetParam(),
];

/**
 * Gond dotwork — the Pradhan Gond tribal style where every form is filled with
 * dense rows of fine dots and dashes. A grid of leaf/petal cells is outlined and
 * then stippled with concentric dotted contours, the signature Gond infill.
 */
// scheme-mode: semantic — bg fill + dotted-contour leaf cells cycled from fg pool
export const gondDotwork: PatternGenerator = {
  name: 'gond-dotwork',
  displayName: 'Gond Dotwork',
  description: 'Pradhan Gond tribal dotwork — a grid of leaf-shaped cells filled with concentric rows of fine stippled dots, the signature dense-dot infill of Gond art.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    // Clamp AFTER the getParam draw so PRNG draw count is unchanged (per-seed
    // byte-stability). Floor matches the paramDef `dotDensity` min (pgen#3357): at
    // density < 4 the concentric dot rings get too sparse and the cell reads as
    // near-empty on a full-size canvas.
    const density = Math.max(4, Math.round(getParam(options, paramDefs, 'dotDensity')));

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => palette[wrapIndex(i + colorOffset, palette.length)];

    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;
    const dotR = Math.max(0.6, cell * 0.035);

    let idx = 0;
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        // Brick-offset alternate rows for an organic Gond cluster look.
        const cx = col * cell + (row % 2 === 0 ? 0 : cell / 2) + cell / 2;
        const cy = row * cell + cell / 2;

        // Concentric dotted rings — the petal/leaf body.
        for (let ring = 1; ring <= density; ring++) {
          const rr = (ring / density) * cell * 0.42;
          const dots = Math.max(4, Math.round(ring * 4));
          ctx.fillStyle = pick(idx + ring);
          for (let k = 0; k < dots; k++) {
            const a = (Math.PI * 2 * k) / dots + ring * 0.4;
            // Slight elongation along x to read as a leaf rather than a circle.
            const dx = cx + Math.cos(a) * rr * 1.15;
            const dy = cy + Math.sin(a) * rr * 0.85;
            ctx.beginPath();
            ctx.arc(dx, dy, dotR, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // Centre seed dot.
        ctx.fillStyle = pick(idx);
        ctx.beginPath();
        ctx.arc(cx, cy, dotR * 1.6, 0, Math.PI * 2);
        ctx.fill();

        idx++;
      }
    }
  },
};
