import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Carnation Size (Granularity)',
    type: 'slider',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    key: 'fringe',
    label: 'Petal Fringe',
    type: 'slider',
    min: 5,
    max: 13,
    step: 2,
    defaultValue: 9,
  },
  {
    key: 'lineWidth',
    label: 'Outline Width',
    type: 'slider',
    min: 0.5,
    max: 3,
    step: 0.25,
    defaultValue: 1,
  },
  colorOffsetParam(),
];

/**
 * Iznik carnation (karanfil) — the fan-shaped serrated carnation of Ottoman
 * tilework, splaying a ring of jagged fringe petals from a cupped calyx atop a
 * curved stem. The blossom is a half-fan of triangular teeth (the diagnostic
 * carnation serration) over a layered sepal. Tiled brick-offset.
 */
// scheme-mode: semantic — bg fill + serrated fan blossom + calyx/stem strokes cycled from fg pool
export const iznikCarnation: PatternGenerator = {
  name: 'iznik-carnation',
  displayName: 'Iznik Carnation',
  description: 'The fan-shaped carnation of Ottoman Iznik panels — a splaying half-fan of jagged serrated petals rising from a cupped calyx on a curved stem, repeated in a staggered brick lattice.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const fringe = Math.round(getParam(options, paramDefs, 'fringe'));
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, cell * 0.02);

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const { ox } = centeredGridOrigin(width, height, cell);
    const { oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;

    const s = cell * 0.44;

    let idx = 0;
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cell + ox + cell / 2 + (row % 2 === 0 ? 0 : cell / 2);
        const cy = row * cell + oy + cell / 2;

        // Curved stem.
        ctx.strokeStyle = pick(idx + 2);
        ctx.beginPath();
        ctx.moveTo(cx, cy + s);
        ctx.quadraticCurveTo(cx - s * 0.3, cy + s * 0.3, cx, cy + s * 0.1);
        ctx.stroke();

        // Serrated fan blossom: a half-circle of triangular teeth.
        const baseY = cy - s * 0.05;
        const span = Math.PI * 0.95; // fan arc
        const a0 = -Math.PI / 2 - span / 2;
        ctx.fillStyle = pick(idx);
        ctx.beginPath();
        ctx.moveTo(cx, baseY);
        for (let k = 0; k <= fringe; k++) {
          const a = a0 + (span * k) / fringe;
          // Tip then notch — the jagged carnation edge.
          ctx.lineTo(cx + s * 0.92 * Math.cos(a), baseY + s * 0.92 * Math.sin(a));
          if (k < fringe) {
            const am = a + span / (fringe * 2);
            ctx.lineTo(cx + s * 0.62 * Math.cos(am), baseY + s * 0.62 * Math.sin(am));
          }
        }
        ctx.closePath();
        ctx.fill();

        // Inner blossom layer for depth.
        ctx.fillStyle = pick(idx + 1);
        ctx.beginPath();
        ctx.moveTo(cx, baseY);
        for (let k = 0; k <= fringe; k++) {
          const a = a0 + (span * k) / fringe;
          ctx.lineTo(cx + s * 0.5 * Math.cos(a), baseY + s * 0.5 * Math.sin(a));
        }
        ctx.closePath();
        ctx.fill();

        // Cupped calyx at the base of the fan.
        ctx.fillStyle = pick(idx + 3);
        ctx.beginPath();
        ctx.moveTo(cx - s * 0.22, baseY);
        ctx.quadraticCurveTo(cx, baseY + s * 0.4, cx + s * 0.22, baseY);
        ctx.quadraticCurveTo(cx, baseY + s * 0.18, cx - s * 0.22, baseY);
        ctx.closePath();
        ctx.fill();
        idx++;
      }
    }
  },
};
