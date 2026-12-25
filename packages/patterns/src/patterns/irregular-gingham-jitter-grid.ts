import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'columns',
    label: 'Check Columns',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'jitter',
    label: 'Cell Jitter',
    min: 0,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.35,
  },
  {
    type: 'slider',
    key: 'crossAlpha',
    label: 'Weave Opacity',
    min: 0.4,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.6,
  },
];

/**
 * Irregular Gingham (Jitter Grid) — a two-tone gingham check laid on an
 * irregular grid whose row and column edges are jittered, so cells vary in
 * size like hand-loomed cloth. Single bands paint at half weave-opacity; where
 * a tinted column crosses a tinted row the overlap reinforces into the classic
 * solid gingham square, leaving the light bg checks between.
 */
// scheme-mode: semantic — bg + two translucent gingham tones from fg pool
export const irregularGinghamJitterGrid: PatternGenerator = {
  name: 'irregular-gingham-jitter-grid',
  displayName: 'Irregular Gingham (Jitter Grid)',
  description:
    'Two-tone gingham check on an irregular jittered grid; crossing translucent warp and weft bands reinforce into solid squares, with hand-loomed cell-size variation.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const columns = Math.max(4, Math.round(getParam(options, paramDefs, 'columns')));
    const jitter = getParam(options, paramDefs, 'jitter');
    const crossAlpha = getParam(options, paramDefs, 'crossAlpha');

    // Gingham uses one tinted tone for the bands; pick from the shuffled pool.
    const toneA = fgColors[0 % fgColors.length];
    const toneB = fgColors[1 % fgColors.length];

    // Base cell size; granularity scales the repeat (tiling: divide).
    const baseCell = Math.max(width, height) / columns / granularity;

    // Build jittered edge positions for X and Y. Each band gets an irregular
    // width derived from a rand() draw (consumed unconditionally per band).
    const buildEdges = (extent: number): number[] => {
      const edges: number[] = [];
      let pos = -baseCell * 2;
      while (pos < extent + baseCell * 2) {
        edges.push(pos);
        const wobble = 1 + (rand() * 2 - 1) * jitter;
        pos += baseCell * Math.max(0.2, wobble);
      }
      edges.push(pos);
      return edges;
    };

    const xEdges = buildEdges(width);
    const yEdges = buildEdges(height);

    // First pass: alternating translucent vertical bands (gingham warp).
    for (let c = 0; c < xEdges.length - 1; c++) {
      const x0 = xEdges[c];
      const x1 = xEdges[c + 1];
      if (x1 < 0 || x0 > width) continue;
      // Every other column is tinted; alternate tone for a checked rhythm.
      if (c % 2 === 0) {
        ctx.fillStyle = withAlpha(c % 4 === 0 ? toneA : toneB, crossAlpha * 0.5);
        ctx.fillRect(x0, 0, x1 - x0 + 0.5, height);
      }
    }

    // Second pass: alternating translucent horizontal bands (gingham weft).
    // Overlap with the warp bands reinforces into the solid check squares.
    for (let r = 0; r < yEdges.length - 1; r++) {
      const y0 = yEdges[r];
      const y1 = yEdges[r + 1];
      if (y1 < 0 || y0 > height) continue;
      if (r % 2 === 0) {
        ctx.fillStyle = withAlpha(r % 4 === 0 ? toneA : toneB, crossAlpha * 0.5);
        ctx.fillRect(0, y0, width, y1 - y0 + 0.5);
      }
    }
  },
};
