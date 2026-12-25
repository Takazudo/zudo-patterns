import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'jitter',
    label: 'Seed Jitter',
    type: 'slider',
    min: 0,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.45,
  },
  {
    key: 'crackWidth',
    label: 'Crack Width',
    type: 'slider',
    min: 0.5,
    max: 6,
    step: 0.5,
    defaultValue: 2.5,
  },
  {
    key: 'patchVary',
    label: 'Patch Color Variety',
    type: 'slider',
    min: 1,
    max: 7,
    step: 1,
    defaultValue: 3,
  },
  colorOffsetParam(),
];

/**
 * Giraffe Patch Mosaic — the reticulated coat of a giraffe: irregular polygonal
 * patches separated by thin pale "cracks". Built as a Voronoi-style cell mosaic
 * over jittered grid seeds; each pixel is colored by its nearest patch, with
 * cell borders drawn as the cream channels between patches.
 */
// scheme-mode: semantic — bg cracks + patch fills from fg pool
export const giraffePatchMosaic: PatternGenerator = {
  name: 'giraffe-patch-mosaic',
  displayName: 'Giraffe Patch Mosaic',
  description: 'Reticulated giraffe patches divided by thin pale channels',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const jitter = getParam(options, paramDefs, 'jitter');
    const crackWidth = getParam(options, paramDefs, 'crackWidth');
    const patchVary = Math.round(getParam(options, paramDefs, 'patchVary'));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = (Math.min(width, height) / 7) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    type Seed = { x: number; y: number; color: string };
    const seeds: Seed[] = [];
    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const jx = (rand() * 2 - 1) * jitter * cell;
        const jy = (rand() * 2 - 1) * jitter * cell;
        const ci = Math.floor(rand() * patchVary);
        seeds.push({
          x: c * cell + cell / 2 + jx,
          y: r * cell + cell / 2 + jy,
          color: fgColors[(ci + colorOffset) % fgColors.length],
        });
      }
    }

    // Sample at coarse pixel granularity; nearest-seed assignment with a crack band.
    const sample = 2;
    const search = cell * 1.6;
    const crackColor = lighten(bg, 0.4);
    for (let y = 0; y < height; y += sample) {
      for (let x = 0; x < width; x += sample) {
        let best = Infinity;
        let second = Infinity;
        let bestColor = bg;
        for (const s of seeds) {
          if (Math.abs(s.x - x) > search || Math.abs(s.y - y) > search) continue;
          const dx = s.x - x;
          const dy = s.y - y;
          const d = dx * dx + dy * dy;
          if (d < best) {
            second = best;
            best = d;
            bestColor = s.color;
          } else if (d < second) {
            second = d;
          }
        }
        // Cells boundary: where nearest and second-nearest distances are close.
        const edge = Math.sqrt(second) - Math.sqrt(best);
        ctx.fillStyle = edge < crackWidth ? crackColor : bestColor;
        ctx.fillRect(x, y, sample, sample);
      }
    }
  },
};
