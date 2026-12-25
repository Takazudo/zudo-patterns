import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Floret Size (Granularity)',
    type: 'slider',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 7,
  },
  {
    key: 'petals',
    label: 'Petals',
    type: 'slider',
    min: 5,
    max: 12,
    step: 1,
    defaultValue: 8,
  },
  colorOffsetParam(),
];

/**
 * Sanjhi — the Braj papercutting tradition where intricate stencils are scissor-
 * cut from paper. This renders the negative-space lattice of repeating radial
 * florets: each cell is a multi-petal rosette whose petals are pierced (cut) out
 * of a solid tile, leaving the delicate filigree webbing of a sanjhi stencil.
 */
// scheme-mode: semantic — bg fill + pierced-floret papercut tiles cycled from fg pool
export const sanjhiCut: PatternGenerator = {
  name: 'sanjhi-cut',
  displayName: 'Sanjhi Cut',
  description: 'The Braj sanjhi papercut tradition — a lattice of radial florets pierced out of solid tiles, leaving the delicate filigree webbing of a scissor-cut stencil.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const petals = Math.round(getParam(options, paramDefs, 'petals'));

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => palette[wrapIndex(i + colorOffset, palette.length)];

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;

    let idx = 0;
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        // Solid tile "paper".
        ctx.fillStyle = pick(idx);
        ctx.beginPath();
        ctx.arc(cx, cy, cell * 0.46, 0, Math.PI * 2);
        ctx.fill();

        // Pierce the petals out of the paper (cut-away = bg colour holes).
        ctx.fillStyle = bg;
        const rPetal = cell * 0.3;
        const petalR = cell * 0.12;
        for (let k = 0; k < petals; k++) {
          const a = (Math.PI * 2 * k) / petals;
          const px = cx + Math.cos(a) * rPetal;
          const py = cy + Math.sin(a) * rPetal;
          ctx.beginPath();
          ctx.ellipse(px, py, petalR, petalR * 0.55, a, 0, Math.PI * 2);
          ctx.fill();
        }
        // Pierced centre.
        ctx.beginPath();
        ctx.arc(cx, cy, cell * 0.08, 0, Math.PI * 2);
        ctx.fill();

        // A small contrasting seed left in the centre.
        ctx.fillStyle = pick(idx + 1);
        ctx.beginPath();
        ctx.arc(cx, cy, cell * 0.035, 0, Math.PI * 2);
        ctx.fill();

        idx++;
      }
    }
  },
};
