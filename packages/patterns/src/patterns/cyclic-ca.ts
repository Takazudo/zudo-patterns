import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    // Pattern Granularity Refactor (pgen#2107): cellSize slider is now the granularity
    // control (A-type). The former / zoom is dropped; at default cellSize=4 output
    // is byte-identical to old zoom=1.
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 4,
    // pgen#2190 flow-a: A-type granularity-via-relabel (no `granularity:true` flag),
    // so NOT the 'granularity' profile. Int step + key 'cellSize' (excluded from
    // STRUCTURAL_KEY_SUBSTRINGS) → heuristic resolves 'stepped'.
  },
  {
    key: 'states',
    label: 'States',
    type: 'slider',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
    // pgen#2190 flow-a (judgment call): integer COUNT of CA states (the mod-N cycle
    // length). Key 'states' has no STRUCTURAL_KEY_SUBSTRINGS needle (heuristic →
    // 'stepped'), but changing it rebuilds the automaton's state space and
    // re-seeds its dynamics, so pin 'structural' for coarse treatment.
    modulationProfile: 'structural',
  },
  // Generations — hardcoded-const: 24. High visual impact: noise→partial spirals→full spirals.
  // seedRandomize: false so the default look (24 steps) is preserved; cost scales linearly.
  {
    key: 'generations',
    label: 'Generations',
    type: 'slider',
    min: 0,
    max: 64,
    step: 1,
    defaultValue: 24,
    advanced: true,
  },
];

/**
 * Cyclic / Greenberg–Hastings cellular automaton. A cell in state s advances
 * to s+1 (mod N) when at least one von-Neumann neighbour is already in s+1;
 * from a random seed this self-organises into spiral waves. Rendered STATIC
 * after a bounded pre-pass — generation count is a small constant, total work
 * stays proportional to canvas area (cells × generations).
 */
// scheme-mode: semantic — bg as canvas base, fg pool maps cyclically to CA states
export const cyclicCa: PatternGenerator = {
  name: 'cyclic-ca',
  displayName: 'Cyclic CA',
  description: 'Interlocking spirals and rippling waves of color that spontaneously swirl across the canvas, like ripples in a chemical reaction or rolling bands of weather',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(2, getParam(options, paramDefs, 'cellSize'));
    const states = getParam(options, paramDefs, 'states');

    const cols = Math.max(2, Math.ceil(width / cell));
    const rows = Math.max(2, Math.ceil(height / cell));
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Random initial state per cell. rand() consumed unconditionally per cell.
    let grid = new Array<number>(cols * rows);
    for (let i = 0; i < cols * rows; i++) {
      grid[i] = Math.floor(rand() * states) % states;
    }

    // Bounded pre-pass: generations controls CA evolution depth (noise→spirals).
    // Total work is generations × (cols × rows) ∝ canvas area — cost scales linearly.
    const generations = Math.max(0, Math.round(getParam(options, paramDefs, 'generations')));
    for (let g = 0; g < generations; g++) {
      const next = new Array<number>(cols * rows);
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const idx = y * cols + x;
          const cur = grid[idx];
          const succ = (cur + 1) % states;
          // von-Neumann neighbours with wrap-around.
          const up = grid[((y - 1 + rows) % rows) * cols + x];
          const down = grid[((y + 1) % rows) * cols + x];
          const left = grid[y * cols + ((x - 1 + cols) % cols)];
          const right = grid[y * cols + ((x + 1) % cols)];
          const advance = up === succ || down === succ || left === succ || right === succ;
          next[idx] = advance ? succ : cur;
        }
      }
      grid = next;
    }

    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const s = grid[y * cols + x];
        ctx.fillStyle = fgColors[s % fgColors.length];
        ctx.fillRect(x * cell + ox, y * cell + oy, cell + 1, cell + 1);
      }
    }
  },
};
