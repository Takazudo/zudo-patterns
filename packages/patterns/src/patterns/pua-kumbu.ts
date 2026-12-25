import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Motif Size (Granularity)',
    type: 'slider',
    min: 5,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'hookDepth',
    label: 'Hook Depth',
    type: 'slider',
    min: 0.1,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.26,
  },
  colorOffsetParam(),
];

/**
 * Pua kumbu — the Iban ikat weaving of Borneo, dominated by hooked, antler-like
 * rhombi (the "kara" hook motif). A diamond lattice of stepped, hook-armed
 * rhombuses interlocks, each filled and outlined from the woven palette.
 */
// scheme-mode: semantic — bg fill + hooked rhombus lattice cycled from fg pool
export const puaKumbu: PatternGenerator = {
  name: 'pua-kumbu',
  displayName: 'Pua Kumbu',
  description: 'Iban pua kumbu ikat weaving of Borneo — a lattice of hooked, antler-like rhombi (kara motifs) interlocking and filled from the woven palette.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const hook = getParam(options, paramDefs, 'hookDepth') * cell;

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => palette[wrapIndex(i + colorOffset, palette.length)];

    ctx.lineWidth = Math.max(0.6, cell * 0.05);
    ctx.lineJoin = 'miter';

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;
    const h = cell * 0.42; // half-diagonal

    let idx = 0;
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cell + (row % 2 === 0 ? 0 : cell / 2) + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        // Hooked rhombus: each of the four arms steps outward then hooks back,
        // tracing the antler silhouette characteristic of kara motifs.
        ctx.fillStyle = pick(idx);
        ctx.strokeStyle = pick(idx + 1);
        ctx.beginPath();
        // top → right → bottom → left, with a hook notch on each edge midpoint.
        ctx.moveTo(cx, cy - h);
        ctx.lineTo(cx + hook, cy - h + hook);
        ctx.lineTo(cx + h - hook, cy - hook);
        ctx.lineTo(cx + h, cy);
        ctx.lineTo(cx + h - hook, cy + hook);
        ctx.lineTo(cx + hook, cy + h - hook);
        ctx.lineTo(cx, cy + h);
        ctx.lineTo(cx - hook, cy + h - hook);
        ctx.lineTo(cx - h + hook, cy + hook);
        ctx.lineTo(cx - h, cy);
        ctx.lineTo(cx - h + hook, cy - hook);
        ctx.lineTo(cx - hook, cy - h + hook);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // Centre eye.
        ctx.fillStyle = pick(idx + 2);
        ctx.beginPath();
        ctx.arc(cx, cy, cell * 0.07, 0, Math.PI * 2);
        ctx.fill();

        idx++;
      }
    }
  },
};
