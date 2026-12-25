import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Disc Density',
    type: 'slider',
    min: 10,
    max: 40,
    step: 1,
    defaultValue: 22,
  },
  {
    key: 'petalCount',
    label: 'Petal Count',
    type: 'slider',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 8,
  },
  {
    // [hardcoded-const] Outer ring stroke width as a fraction of cell size.
    key: 'ringWeight',
    label: 'Ring Weight',
    type: 'slider',
    min: 0.02,
    max: 0.15,
    step: 0.01,
    defaultValue: 0.05,
    advanced: true,
  },
  // [rng-choice] fg palette rotation — shifts which palette color starts the floret cycle.
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Shweshwe discs — South African indigo discharge-print fabric. A dense grid
 * of small intricate floret/disc rosettes (a ring of petals around a hub)
 * over an offset half-step grid, evoking the fine repeat of shweshwe cloth.
 */
// scheme-mode: semantic — indigo ground from bg, fine floret discs from fg pool
export const shweshweDiscs: PatternGenerator = {
  name: 'shweshwe-discs',
  displayName: 'Shweshwe Discs',
  description:
    'A dense grid of finely detailed discs and florets on a deep indigo ground, like printed shweshwe cloth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const cell = Math.max(6, baseCell / granularity);
    const petals = Math.max(4, Math.round(getParam(options, paramDefs, 'petalCount')));
    const ringWeight = getParam(options, paramDefs, 'ringWeight');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];

    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(1, cell * ringWeight);

    // Center the disc lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        // half-step offset on odd rows for a denser tessellation
        const offset = r % 2 === 0 ? 0 : cell / 2;
        const cx = c * cell + offset + cell / 2 + ox;
        const cy = r * cell + cell / 2 + oy;
        const colSel = Math.floor(rand() * fgColors.length);
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) {
          rand();
          continue;
        }
        rand();
        const petalColor = pick(colSel + colorOffset);
        const hubColor = pick(colSel + colorOffset + 2);
        const rad = cell * 0.36;

        // ring of petals
        ctx.fillStyle = petalColor;
        for (let k = 0; k < petals; k++) {
          const a = (k / petals) * Math.PI * 2;
          const px = cx + Math.cos(a) * rad * 0.7;
          const py = cy + Math.sin(a) * rad * 0.7;
          ctx.beginPath();
          ctx.arc(px, py, rad * 0.3, 0, Math.PI * 2);
          ctx.fill();
        }
        // hub
        ctx.fillStyle = hubColor;
        ctx.beginPath();
        ctx.arc(cx, cy, rad * 0.32, 0, Math.PI * 2);
        ctx.fill();

        // outer ring stroke
        ctx.strokeStyle = pick(colSel + colorOffset + 4);
        ctx.beginPath();
        ctx.arc(cx, cy, rad, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  },
};
