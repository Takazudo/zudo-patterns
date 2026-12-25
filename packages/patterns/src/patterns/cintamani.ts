import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Motif Size (Granularity)',
    type: 'slider',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'lineWidth',
    label: 'Stroke Width',
    type: 'slider',
    min: 0.5,
    max: 3,
    step: 0.25,
    defaultValue: 1,
  },
  colorOffsetParam(),
];

/**
 * Çintamani — the Ottoman "three pearls and tiger stripes" motif: a triangle of
 * three filled discs (the buddhist wish-granting pearls) paired with two wavy
 * double-stripe bands (the "tiger" / lip stripes). Discs sit on a square
 * lattice; the wavy stripe pairs are offset into the gaps, producing the
 * signature alternating dot-and-wave repeat of imperial Ottoman textiles.
 */
// scheme-mode: semantic — bg fill + three-pearl discs + tiger-stripe wave bands cycled from fg pool
export const cintamani: PatternGenerator = {
  name: 'cintamani',
  displayName: 'Cintamani',
  description: 'The Ottoman çintamani — a triangle of three pearl discs paired with rippling double "tiger-stripe" bands, alternating dot-cluster and wave across the field in the imperial textile repeat.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, cell * 0.04);

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const { ox } = centeredGridOrigin(width, height, cell);
    const { oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;

    const pearl = cell * 0.14;

    let idx = 0;
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        const cluster = (row + col) % 2 === 0;

        if (cluster) {
          // Three pearls in an upward triangle.
          ctx.fillStyle = pick(idx);
          const centers: Array<[number, number]> = [
            [cx, cy - pearl * 1.5],
            [cx - pearl * 1.4, cy + pearl * 1.1],
            [cx + pearl * 1.4, cy + pearl * 1.1],
          ];
          for (const [px, py] of centers) {
            ctx.beginPath();
            ctx.arc(px, py, pearl, 0, Math.PI * 2);
            ctx.fill();
          }
          // Pearl highlight rings.
          ctx.strokeStyle = pick(idx + 1);
          for (const [px, py] of centers) {
            ctx.beginPath();
            ctx.arc(px, py, pearl * 0.55, 0, Math.PI * 2);
            ctx.stroke();
          }
        } else {
          // Two tiger-stripe wavy bands.
          ctx.strokeStyle = pick(idx + 2);
          ctx.lineWidth = lw * 1.6;
          for (const off of [-cell * 0.16, cell * 0.16]) {
            ctx.beginPath();
            const x0 = cx - cell * 0.42;
            const x1 = cx + cell * 0.42;
            const steps = 10;
            for (let k = 0; k <= steps; k++) {
              const t = k / steps;
              const x = x0 + (x1 - x0) * t;
              const y = cy + off + Math.sin(t * Math.PI * 2) * cell * 0.08;
              if (k === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }
            ctx.stroke();
          }
          ctx.lineWidth = lw;
        }
        idx++;
      }
    }
  },
};
