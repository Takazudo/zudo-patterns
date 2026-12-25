import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'maxRadius',
    label: 'Max Radius',
    type: 'slider',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0,
    max: 4,
    step: 1,
    defaultValue: 0,
  },
  granularityParam(),
  {
    // Min disc radius as a fraction of maxRadius. hardcoded-const: was maxRadius * 0.06.
    // Governs how many tiny filler circles survive. Lower values = more filler circles.
    key: 'minRadiusFraction',
    label: 'Min Radius Fraction',
    type: 'slider',
    min: 0.02,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.06,
    advanced: true,
  },
];

interface Disc {
  x: number;
  y: number;
  r: number;
  color: string;
}

/**
 * Deterministic grow-until-touch circle packing. Drop seeded candidate points
 * one at a time; for each, the circle radius is the largest that does not
 * overlap any already-placed circle or the canvas edges (clamped to a max).
 * Candidates that cannot fit a minimum radius are discarded. Earlier (larger)
 * circles claim space first, so big discs naturally dominate the layout.
 */
// scheme-mode: semantic — bg backdrop, packed discs filled from fg pool
export const circlePacking: PatternGenerator = {
  name: 'circle-packing',
  displayName: 'Circle Packing',
  description: 'Circles of many sizes nestled tightly together without overlapping, large ones filling open space and small ones squeezing into the gaps, like bubbles or pebbles packed in a tray',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const colors = shuffleArray(fgColors, rand);
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    // Granularity replaces zoom: higher → smaller max radius + more candidates
    // (denser, finer packing).
    const granularity = getParam(options, paramDefs, 'granularity');
    const maxRadius = Math.max(2, getParam(options, paramDefs, 'maxRadius') / granularity);
    const minRadiusFraction = getParam(options, paramDefs, 'minRadiusFraction');
    const minRadius = Math.max(0.75, maxRadius * minRadiusFraction);

    // Candidate count proportional to canvas area (contract #9), scaled by granularity.
    const candidates = Math.max(64, Math.floor((width * height) / 60) * granularity);

    const discs: Disc[] = [];

    // Spatial hash of placed discs (pgen#6624). A disc whose centre is 2·maxRadius
    // or more away leaves a gap of at least maxRadius, which the final
    // min(r, maxRadius) clamp absorbs, so only the 3×3 neighbouring cells of
    // size 2·maxRadius can change a candidate's radius or acceptance.
    const cellSize = maxRadius * 2;
    const gridCols = Math.max(1, Math.ceil(width / cellSize));
    const gridRows = Math.max(1, Math.ceil(height / cellSize));
    const grid: Disc[][] = Array.from({ length: gridCols * gridRows }, () => []);

    for (let i = 0; i < candidates; i++) {
      // Always consume both rand() draws (determinism: branch on value, not call).
      const px = rand() * width;
      const py = rand() * height;
      const colorIdx = discs.length % colors.length;

      // Largest radius before touching a wall.
      let r = Math.min(px, py, width - px, height - py);

      // Shrink to first contact with each nearby disc.
      const gc = Math.min(gridCols - 1, Math.floor(px / cellSize));
      const gr = Math.min(gridRows - 1, Math.floor(py / cellSize));
      search: for (let row = Math.max(0, gr - 1); row <= Math.min(gridRows - 1, gr + 1); row++) {
        for (let col = Math.max(0, gc - 1); col <= Math.min(gridCols - 1, gc + 1); col++) {
          for (const d of grid[row * gridCols + col]) {
            const dx = px - d.x;
            const dy = py - d.y;
            const gap = Math.sqrt(dx * dx + dy * dy) - d.r;
            if (gap < r) r = gap;
            if (r < minRadius) break search;
          }
        }
      }

      if (r >= minRadius) {
        const disc = { x: px, y: py, r: Math.min(r, maxRadius), color: colors[colorIdx] };
        discs.push(disc);
        grid[gr * gridCols + gc].push(disc);
      }
    }

    // The outline is painted as a fill in the outline colour out to
    // r + lineWidth/2, under a disc fill inside r − lineWidth/2: the same
    // rings fill() + a centred stroke() leave, for two fills instead of a fill
    // and a much costlier stroke. Outline discs overlap their neighbours' and
    // keep the per-disc order; inner discs overlap nothing, so they are filled
    // last in short same-colour batched paths.
    const half = lineWidth > 0 ? lineWidth / 2 : 0;
    if (half > 0) {
      for (const d of discs) {
        ctx.beginPath();
        ctx.arc(d.x, d.y, d.r + half, 0, Math.PI * 2);
        ctx.fillStyle = colors[(colors.indexOf(d.color) + 1) % colors.length];
        ctx.fill();
      }
    }
    const FILL_BATCH = 32;
    const byColor = new Map<string, Disc[]>();
    for (const d of discs) {
      if (d.r <= half) continue;
      const group = byColor.get(d.color);
      if (group) group.push(d);
      else byColor.set(d.color, [d]);
    }
    for (const [color, group] of byColor) {
      ctx.fillStyle = color;
      for (let start = 0; start < group.length; start += FILL_BATCH) {
        ctx.beginPath();
        for (const d of group.slice(start, start + FILL_BATCH)) {
          ctx.moveTo(d.x + d.r - half, d.y);
          ctx.arc(d.x, d.y, d.r - half, 0, Math.PI * 2);
        }
        ctx.fill();
      }
    }
  },
};
