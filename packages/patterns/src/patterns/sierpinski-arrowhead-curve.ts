import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'maxDepth',
    label: 'Recursion Depth',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 6,
    modulationProfile: 'structural',
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.5,
    defaultValue: 1.5,
  },
  granularityParam(),
];

/**
 * Sierpinski arrowhead curve: an L-system whose single continuous, non-self-
 * crossing path converges to the outline of the Sierpinski triangle. Production
 * rules A → B-A-B, B → A+B+A with 60° turns; odd depths are emitted via A, even
 * via B. Tiled in a grid so the canvas fills even at small sizes.
 */
// scheme-mode: semantic — bg + one arrowhead path per grid cell from the fg pool
export const sierpinskiArrowheadCurve: PatternGenerator = {
  name: 'sierpinski-arrowhead-curve',
  displayName: 'Sierpinski Arrowhead Curve',
  description: 'A single continuous L-system path that turns at sixty degrees and folds into the outline of the Sierpinski triangle, tiled across the canvas as nested arrowheads',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const maxDepth = getParam(options, paramDefs, 'maxDepth');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colors = shuffleArray(fgColors, rand);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Granularity scales tile count: higher => more, smaller arrowheads.
    const tiles = Math.max(1, Math.round(2 * granularity));
    const cellW = width / tiles;
    const cellH = height / tiles;

    // Bound recursion (segment count ~3^depth) against canvas area so 64x64
    // terminates cheaply and always renders something non-empty.
    const budget = Math.floor(Math.log(Math.max(8, width * height)) / Math.log(3));
    const depth = Math.max(1, Math.min(maxDepth, budget));

    const turn = Math.PI / 3; // 60° — the arrowhead's fixed turn angle

    const cell = Math.min(cellW, cellH) * 0.78;
    const step = Math.max(0.6, cell / Math.pow(2, depth));

    for (let ty = 0; ty < tiles; ty++) {
      for (let tx = 0; tx < tiles; tx++) {
        const idx = ty * tiles + tx;
        const color = colors[idx % colors.length];
        ctx.strokeStyle = lighten(color, 0.05);
        ctx.lineWidth = lineWidth;

        // Origin near bottom-left of the cell so the curve climbs into it.
        const ox = tx * cellW + (cellW - cell) / 2;
        const oy = ty * cellH + cellH - (cellH - cell) / 2;
        const state = { x: ox, y: oy, dir: 0 };

        ctx.beginPath();
        ctx.moveTo(state.x, state.y);

        const forward = (): void => {
          state.x += Math.cos(state.dir) * step;
          state.y -= Math.sin(state.dir) * step;
          ctx.lineTo(state.x, state.y);
        };

        // A → B - A - B ;  B → A + B + A  (− right, + left)
        const drawA = (d: number): void => {
          if (d <= 0) { forward(); return; }
          drawB(d - 1);
          state.dir -= turn;
          drawA(d - 1);
          state.dir -= turn;
          drawB(d - 1);
        };
        const drawB = (d: number): void => {
          if (d <= 0) { forward(); return; }
          drawA(d - 1);
          state.dir += turn;
          drawB(d - 1);
          state.dir += turn;
          drawA(d - 1);
        };

        if (depth % 2 === 0) drawB(depth);
        else drawA(depth);

        ctx.stroke();
      }
    }
  },
};
