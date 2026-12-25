import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'swirlSize',
    label: 'Swirl Size (Granularity)',
    type: 'slider',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 7,
  },
  {
    // How many concentric arcs spiral into each swirl. was 4.
    key: 'rings',
    label: 'Rings',
    type: 'slider',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.25,
    defaultValue: 1.5,
  },
  colorOffsetParam(),
];

/**
 * Kanze-mizu — the Kanze stylized whirlpool: the heraldic swirling-water motif
 * of concentric comma-spiral arcs (a near-closed nautilus of nested rings with a
 * gap "tail"), tiled so the eddies interlock like a current of whirlpools.
 */
// scheme-mode: semantic — bg fill + spiral whirlpool arcs cycled from fg pool
export const kanzeMizu: PatternGenerator = {
  name: 'kanze-mizu',
  displayName: 'Kanze Mizu',
  description: 'The Kanze whirlpool — nested comma-spiral arcs forming a stylized eddy, tiled so the swirling-water motifs interlock into a flowing current.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'swirlSize');
    const rings = Math.max(2, Math.round(getParam(options, paramDefs, 'rings')));
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, cell * 0.04);
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const maxR = cell * 0.46;

    ctx.lineWidth = lw;
    ctx.lineCap = 'round';

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + (row % 2 === 0 ? 0 : cell / 2) + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;
        // Per-swirl rotation of the gap-tail (rand consumed unconditionally).
        const spin = rand() * Math.PI * 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) {
          idx++;
          continue;
        }
        ctx.strokeStyle = pick(idx);
        for (let k = 0; k < rings; k++) {
          const rr = maxR * (1 - k / (rings + 0.5));
          // near-closed arc with a tail gap that rotates inward per ring.
          const start = spin + k * 0.7;
          ctx.beginPath();
          ctx.arc(cx, cy, rr, start, start + Math.PI * 1.78);
          ctx.stroke();
        }
        // Center dot.
        ctx.fillStyle = pick(idx + 1);
        ctx.beginPath();
        ctx.arc(cx, cy, maxR * 0.1, 0, Math.PI * 2);
        ctx.fill();
        idx++;
      }
    }
  },
};
