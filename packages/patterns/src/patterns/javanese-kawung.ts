import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Grid Divisions',
    min: 4,
    max: 22,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'ovalRatio',
    label: 'Oval Elongation',
    min: 0.35,
    max: 0.75,
    step: 0.02,
    defaultValue: 0.55,
  },
  {
    type: 'slider',
    key: 'coreDot',
    label: 'Core Dot Size',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.18,
  },
  granularityParam(),
];

/**
 * Javanese Kawung — classic batik motif of four ellipses (sugar-palm fruit)
 * arranged around each lattice point, interlocking into a quatrefoil grid.
 * Each cell draws the four petals plus a small center dot.
 */
// scheme-mode: semantic — petal colors from fg pool
export const javaneseKawung: PatternGenerator = {
  name: 'javanese-kawung',
  displayName: 'Javanese Kawung',
  description: 'Interlocking quatrefoil of four ellipses per lattice cell',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const ovalRatio = getParam(options, paramDefs, 'ovalRatio');
    const coreDot = getParam(options, paramDefs, 'coreDot');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const rx = cell * 0.5 * ovalRatio;
    const ry = cell * 0.32 * ovalRatio;
    const off = cell * 0.28;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        const jitter = rand() * 0.0; // consume rand for stability; no visual jitter
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const colA = fgColors[((row + col) % fgColors.length + fgColors.length) % fgColors.length];
        const colB = fgColors[((row + col + 1) % fgColors.length + fgColors.length) % fgColors.length];

        // Four ellipses: left/right are horizontal, top/bottom vertical.
        ctx.fillStyle = withAlpha(colA, 0.9);
        ctx.beginPath();
        ctx.ellipse(cx - off + jitter, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.ellipse(cx + off, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = withAlpha(colB, 0.9);
        ctx.beginPath();
        ctx.ellipse(cx, cy - off, ry, rx, 0, 0, Math.PI * 2);
        ctx.ellipse(cx, cy + off, ry, rx, 0, 0, Math.PI * 2);
        ctx.fill();

        if (coreDot > 0) {
          ctx.fillStyle = fgColors[((row + col + 2) % fgColors.length + fgColors.length) % fgColors.length];
          ctx.beginPath();
          ctx.arc(cx, cy, cell * 0.5 * coreDot, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
