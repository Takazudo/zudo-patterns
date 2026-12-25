import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    // min 3: a 2-wedge fan is geometrically degenerate — both wedge triangles
    // collapse onto the diamond's horizontal axis (a0=0/a1=π and a0=π/a1=2π are
    // collinear through the centre) and nothing is drawn. Seed-randomize-all
    // (pgen#3469) can now reach this value, so the floor must exclude it.
    key: 'wedgeCount',
    label: 'Wedge Count',
    type: 'slider',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  colorOffsetParam(),
];

const BASE_TILE = 70;

/**
 * deco-diamond-fan — diamonds split into radiating fan wedges.
 * A diamond (rhombus) grid where each diamond is subdivided into triangular
 * wedges fanning out from its center in alternating palette colours.
 */
// scheme-mode: semantic — bg from palette[0]; diamond wedges from fg pool
export const decoDiamondFan: PatternGenerator = {
  name: 'deco-diamond-fan',
  displayName: 'Deco Diamond Fan',
  description: 'Diamond grid with each rhombus split into radiating fan wedges',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tile = Math.max(16, BASE_TILE * granularity);
    const wedgeCount = Math.max(3, Math.round(getParam(options, paramDefs, 'wedgeCount')));
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const baseShift = Math.floor(rand() * fgColors.length);

    const halfW = tile / 2;
    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, tile);

    // Diamond corners relative to center: top, right, bottom, left.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * tile + halfW + ox;
        const cy = row * tile + halfW + oy;
        if (cx + halfW < 0 || cx - halfW > width || cy + halfW < 0 || cy - halfW > height) continue;
        // Trace the diamond outline as a polygon and split into wedges by angle.
        const perWedge = (2 * Math.PI) / wedgeCount;
        for (let w = 0; w < wedgeCount; w++) {
          const a0 = w * perWedge;
          const a1 = a0 + perWedge;
          const ci = wrapIndex(w + colorOffset + baseShift + row + col, fgColors.length);
          ctx.fillStyle = fgColors[ci];
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + diamondReach(a0) * Math.cos(a0) * halfW, cy + diamondReach(a0) * Math.sin(a0) * halfW);
          ctx.lineTo(cx + diamondReach(a1) * Math.cos(a1) * halfW, cy + diamondReach(a1) * Math.sin(a1) * halfW);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};

// Reach factor so the wedge edges land on the diamond boundary (|x|+|y| = 1).
function diamondReach(angle: number): number {
  const c = Math.abs(Math.cos(angle));
  const s = Math.abs(Math.sin(angle));
  return 1 / (c + s);
}
