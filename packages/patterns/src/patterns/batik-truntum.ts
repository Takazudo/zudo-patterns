import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Star Spacing (Granularity)',
    type: 'slider',
    min: 5,
    max: 22,
    step: 1,
    defaultValue: 9,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 2.5,
    step: 0.25,
    defaultValue: 1,
  },
  colorOffsetParam(),
];

/**
 * Batik Truntum — the Javanese "guiding stars" motif worn at weddings: a regular
 * diamond lattice of small eight-ray star-flowers (kembang randu), each ringed
 * with dots, set against the dark cloth as a sky of constellations.
 */
// scheme-mode: semantic — bg fill + eight-ray star-flowers + dot rings cycled from fg pool
export const batikTruntum: PatternGenerator = {
  name: 'batik-truntum',
  displayName: 'Batik Truntum',
  description: 'The Javanese truntum batik of guiding stars — a diamond lattice of small eight-ray star-flowers ringed with dots, scattered like constellations on dark cloth.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, cell * 0.04);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => palette[wrapIndex(i + colorOffset, palette.length)];

    ctx.lineWidth = lw;
    ctx.lineCap = 'round';

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;
    const rays = 8;
    const rLong = cell * 0.4;
    const rShort = cell * 0.17;

    let idx = 0;
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        // Diamond lattice: alternate rows offset by half a cell.
        const cx = col * cell + (row % 2 === 0 ? 0 : cell / 2) + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        // Eight-ray star-flower.
        ctx.strokeStyle = pick(idx);
        for (let k = 0; k < rays; k++) {
          const a = (Math.PI * 2 * k) / rays;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(a) * rLong, cy + Math.sin(a) * rLong);
          ctx.stroke();
        }

        // Surrounding dot ring (the constellation halo).
        ctx.fillStyle = pick(idx + 1);
        const halo = 8;
        for (let k = 0; k < halo; k++) {
          const a = (Math.PI * 2 * k) / halo + Math.PI / halo;
          ctx.beginPath();
          ctx.arc(cx + Math.cos(a) * rLong * 0.62, cy + Math.sin(a) * rLong * 0.62, Math.max(0.6, cell * 0.04), 0, Math.PI * 2);
          ctx.fill();
        }

        // Centre bud.
        ctx.fillStyle = pick(idx + 2);
        ctx.beginPath();
        ctx.arc(cx, cy, rShort * 0.5, 0, Math.PI * 2);
        ctx.fill();

        idx++;
      }
    }
  },
};
