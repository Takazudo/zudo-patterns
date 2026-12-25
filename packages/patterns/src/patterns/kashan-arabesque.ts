import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Scroll Size (Granularity)',
    type: 'slider',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'lineWidth',
    label: 'Vine Width',
    type: 'slider',
    min: 0.5,
    max: 3,
    step: 0.25,
    defaultValue: 1.25,
  },
  colorOffsetParam(),
];

/**
 * Kashan arabesque — the split-palmette (rumi) spiral scroll of Kashan
 * lustreware and tile. Each cell carries an S-shaped islimi vine that scrolls
 * into opposed volute spirals, each spiral terminating in a split half-palmette
 * leaf, with a small bud at the cell center. Mirrored by row so the vines hook
 * into a continuous undulating scroll across the field.
 */
// scheme-mode: semantic — bg fill + spiral islimi vine + split-palmette leaves cycled from fg pool
export const kashanArabesque: PatternGenerator = {
  name: 'kashan-arabesque',
  displayName: 'Kashan Arabesque',
  description: 'The split-palmette islimi scroll of Kashan lustreware — an S-curved vine coiling into opposed volute spirals that each unfurl a half-palmette leaf, mirrored row to row into a continuous arabesque.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, cell * 0.022);

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const { ox } = centeredGridOrigin(width, height, cell);
    const { oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;

    const s = cell * 0.46;

    // A volute spiral arm centred at (px,py) with a given rotation and chirality.
    const volute = (px: number, py: number, rot: number, chir: number, rmax: number): void => {
      ctx.beginPath();
      const turns = 1.4;
      const steps = 28;
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const a = rot + chir * t * turns * Math.PI * 2;
        const rr = rmax * (1 - t * 0.85);
        const x = px + rr * Math.cos(a);
        const y = py + rr * Math.sin(a);
        if (k === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };

    let idx = 0;
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        const flip = row % 2 === 0 ? 1 : -1;

        // S-shaped backbone vine across the cell.
        ctx.strokeStyle = pick(idx);
        ctx.beginPath();
        ctx.moveTo(cx - s * 0.9, cy + flip * s * 0.5);
        ctx.bezierCurveTo(
          cx - s * 0.3, cy - flip * s * 0.6,
          cx + s * 0.3, cy + flip * s * 0.6,
          cx + s * 0.9, cy - flip * s * 0.5,
        );
        ctx.stroke();

        // Opposed volute spirals at each end of the S.
        ctx.strokeStyle = pick(idx + 1);
        volute(cx - s * 0.7, cy + flip * s * 0.45, Math.PI * 0.2, flip, s * 0.42);
        volute(cx + s * 0.7, cy - flip * s * 0.45, Math.PI * 1.2, -flip, s * 0.42);

        // Split half-palmette leaves off the spiral hearts.
        ctx.fillStyle = pick(idx + 2);
        for (const [lx, ly, dir] of [
          [cx - s * 0.45, cy + flip * s * 0.2, 1],
          [cx + s * 0.45, cy - flip * s * 0.2, -1],
        ] as Array<[number, number, number]>) {
          ctx.beginPath();
          ctx.moveTo(lx, ly);
          ctx.quadraticCurveTo(lx + dir * s * 0.3, ly - flip * s * 0.35, lx + dir * s * 0.05, ly - flip * s * 0.45);
          ctx.quadraticCurveTo(lx - dir * s * 0.12, ly - flip * s * 0.2, lx, ly);
          ctx.closePath();
          ctx.fill();
        }

        // Central bud.
        ctx.fillStyle = pick(idx + 3);
        ctx.beginPath();
        ctx.arc(cx, cy, s * 0.08, 0, Math.PI * 2);
        ctx.fill();
        idx++;
      }
    }
  },
};
