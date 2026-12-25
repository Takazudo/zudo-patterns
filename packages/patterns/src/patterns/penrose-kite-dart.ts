import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 14,
    max: 80,
    step: 1,
    defaultValue: 34,
  },
  {
    // Aspect of the rhombus "kite/dart" pair drawn per cell — fatter vs thinner.
    type: 'slider',
    key: 'thinness',
    label: 'Thinness',
    min: 0.3,
    max: 0.95,
    step: 0.01,
    defaultValue: 0.62,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0,
    max: 4,
    step: 0.25,
    defaultValue: 1,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Penrose kite-and-dart inspired tiling — a deflation-flavoured aperiodic-look
 * lattice of alternating kite and dart rhombi laid on a fivefold-skewed grid.
 * Not a true Penrose deflation (kept deterministic + grid-based for byte stability),
 * but reads as the classic kite/dart interlock with golden-ratio proportions.
 */
// scheme-mode: semantic
export const penroseKiteDart: PatternGenerator = {
  name: 'penrose-kite-dart',
  displayName: 'Penrose Kite & Dart',
  description: 'Aperiodic-look kite and dart rhombi on a fivefold-skewed lattice',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize') / granularity;
    const thinness = getParam(options, paramDefs, 'thinness');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    const phi = (1 + Math.sqrt(5)) / 2;
    const skew = cellSize / phi;

    ctx.lineWidth = lineWidth;
    ctx.lineJoin = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cellSize + (row % 2) * skew * 0.5;
        const cy = row * cellSize * thinness;

        if (cx < -cellSize || cx > width + cellSize || cy < -cellSize || cy > height + cellSize) {
          // Still consume rand() unconditionally for PRNG stability.
          rand();
          continue;
        }

        const pick = Math.floor(rand() * fgColors.length);
        const isDart = (row + col) % 2 === 0;
        const color = fgColors[(pick + colorOffset) % fgColors.length];

        const hw = cellSize * 0.5;
        const hh = cellSize * thinness * 0.5;

        ctx.beginPath();
        if (isDart) {
          // Concave dart (arrowhead) rhombus.
          ctx.moveTo(cx, cy - hh);
          ctx.lineTo(cx + hw, cy);
          ctx.lineTo(cx, cy + hh * 0.4);
          ctx.lineTo(cx - hw, cy);
        } else {
          // Convex kite rhombus.
          ctx.moveTo(cx, cy - hh);
          ctx.lineTo(cx + hw * 0.8, cy);
          ctx.lineTo(cx, cy + hh);
          ctx.lineTo(cx - hw * 0.8, cy);
        }
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
        if (lineWidth > 0) {
          ctx.strokeStyle = fgColors[(pick + colorOffset + 1) % fgColors.length];
          ctx.stroke();
        }
      }
    }
  },
};
