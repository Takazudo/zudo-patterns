import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 6,
    max: 28,
    step: 1,
    defaultValue: 12,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 3,
    step: 0.25,
    defaultValue: 1,
  },
  // Exposed hidden params (pgen#2461): color rotation (seedRandomize) and inner circle ratio.
  colorOffsetParam(),
  // Inner accent circle radius as fraction of outer radius (0 = off). Was hardcoded 0.5.
  { key: 'innerCircleRatio', label: 'Inner Circle', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.5, advanced: true },
];

/**
 * Shippo (seven treasures) — interlocking full circles laid on an offset grid
 * where the spacing equals the radius. The quarter-overlaps carve out the
 * petal / four-pointed-star negative space that defines the motif. Stroke-only
 * circles; distinct from wave-arc patterns (these are complete circles).
 */
// scheme-mode: semantic — bg fill + interlocking circle strokes cycled from fg pool
export const shippo: PatternGenerator = {
  name: 'shippo',
  displayName: 'Shippo',
  description:
    'Overlapping circles in the Japanese seven-treasures motif, their crossings carving out petal and star shapes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const baseCell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const radius = baseCell * 0.85;
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.6, radius * 0.05);

    // colorOffset: seedRandomized select — one rand() draw in randomizeDefaults picks the
    // starting position in the shuffled fg palette.
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    ctx.lineWidth = lw;

    // Shippo grid: circle centers sit at half-radius spacing so each circle
    // overlaps its four diagonal neighbours by a quarter — the seven-treasures
    // construction. step == radius gives the canonical interlock.
    const step = radius;

    // Center the base lattice so granularity scales symmetrically from the canvas
    // center (centeredGridOrigin returns zero offset at granularity=1 — identity-at-1).
    // The per-row half-step offset for the interlock is unchanged.
    const { ox, oy } = centeredGridOrigin(width, height, step);

    const cols = Math.ceil(width / step) + 2;
    const rows = Math.ceil(height / step) + 2;

    let idx = 0;
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        // Offset every other row by half a step for the interlock.
        const cx = col * step + ox + (row % 2 === 0 ? 0 : step / 2);
        const cy = row * step + oy;

        ctx.strokeStyle = pick(idx);
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.stroke();

        // Inner accent circle emphasises the central blossom (0 = off).
        const innerCircleRatio = getParam(options, paramDefs, 'innerCircleRatio');
        if (innerCircleRatio > 0) {
          ctx.strokeStyle = pick(idx + 1);
          ctx.beginPath();
          ctx.arc(cx, cy, radius * innerCircleRatio, 0, Math.PI * 2);
          ctx.stroke();
        }

        idx++;
      }
    }
  },
};
