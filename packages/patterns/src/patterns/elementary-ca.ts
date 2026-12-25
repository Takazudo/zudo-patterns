import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'rule',
    label: 'Rule',
    type: 'slider',
    min: 0,
    max: 255,
    step: 1,
    defaultValue: 90,
    // pgen#2190 flow-a: the 8-bit Wolfram rule number is an enum-like discrete
    // selector (each integer is a distinct valid rule, not a count/density), so
    // the int-step → 'stepped' heuristic is the right fit; no override.
  },
  {
    key: 'cellSize',
    // Pattern Granularity Refactor (pgen#2107): cellSize slider is now the granularity
    // control (A-type). The former / zoom is dropped; at default cellSize=7 output
    // is byte-identical to old zoom=1.
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 7,
    // pgen#2190 flow-a: A-type granularity-via-relabel (no `granularity:true` flag),
    // so NOT the 'granularity' profile. Int step + key 'cellSize' (excluded from
    // STRUCTURAL_KEY_SUBSTRINGS) → heuristic resolves 'stepped'.
  },
  // Initial row density — hardcoded-const: 0.5. Fraction of top-row cells that
  // start alive. Low values → sparse/single-seed Sierpinski; high → dense noise.
  {
    key: 'initialDensity',
    label: 'Initial Density',
    type: 'slider',
    min: 0.01,
    max: 0.99,
    step: 0.01,
    defaultValue: 0.5,
    advanced: true,
  },
];

/**
 * 1D elementary cellular automaton (Wolfram). A seeded top row evolves
 * downward by applying an 8-bit rule to each cell's 3-neighbourhood,
 * producing the triangular / fractal textures (rule 90 → Sierpinski).
 */
// scheme-mode: semantic — bg for dead cells, fg pool for live cells (banded by row)
export const elementaryCa: PatternGenerator = {
  name: 'elementary-ca',
  displayName: 'Elementary CA',
  description: 'Self-building rows of cells grow downward into nested triangles and Sierpinski-like fractal grids of crisp pixels',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const rule = getParam(options, paramDefs, 'rule');
    const cell = Math.max(2, getParam(options, paramDefs, 'cellSize'));
    // Initial density — exposed slider (seedRandomize: false, default 0.5).
    const initialDensity = getParam(options, paramDefs, 'initialDensity');

    const cols = Math.max(2, Math.ceil(width / cell));
    const rows = Math.max(2, Math.ceil(height / cell));
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Decode the 8-bit rule into an output bit per neighbourhood index (0..7).
    const ruleBits: number[] = [];
    for (let i = 0; i < 8; i++) ruleBits.push((rule >> i) & 1);

    // Seed the first row. Consume rand() unconditionally per cell so the PRNG
    // stream stays deterministic regardless of the live/dead outcome.
    let prev: number[] = [];
    for (let c = 0; c < cols; c++) {
      const r = rand();
      prev.push(r < initialDensity ? 1 : 0);
    }
    // Guarantee at least one live cell so the automaton is non-trivial.
    prev[Math.floor(cols / 2)] = 1;

    for (let row = 0; row < rows; row++) {
      const color = fgColors[row % fgColors.length];
      ctx.fillStyle = color;
      for (let c = 0; c < cols; c++) {
        if (prev[c]) {
          ctx.fillRect(c * cell + ox, row * cell + oy, cell + 1, cell + 1);
        }
      }

      // Compute next row via the rule (wrap-around edges).
      const next: number[] = new Array(cols);
      for (let c = 0; c < cols; c++) {
        const left = prev[(c - 1 + cols) % cols];
        const mid = prev[c];
        const right = prev[(c + 1) % cols];
        const idx = (left << 2) | (mid << 1) | right;
        next[c] = ruleBits[idx];
      }
      prev = next;
    }
  },
};
