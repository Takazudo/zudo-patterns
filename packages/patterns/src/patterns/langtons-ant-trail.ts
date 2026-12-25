import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

// Modulation audit (pgen#2185/pgen#2190): all sliders modulatable (expose-all).
// cellSize → stepped (int; A-type granularity LABEL but no `granularity` flag,
// so NOT the 'granularity' profile). ants → explicit 'structural': it is an entity
// COUNT that re-seeds the simulation layout, but the key "ants" carries no
// STRUCTURAL_KEY_SUBSTRINGS needle, so the heuristic would mis-classify it as 'stepped'.
const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    // Pattern Granularity Refactor (pgen#2107): cellSize slider is now the granularity
    // control (A-type). The former / zoom is dropped; at default cellSize=4 output
    // is byte-identical to old zoom=1.
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'ants',
    label: 'Ants',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
    modulationProfile: 'structural',
  },
  {
    // Simulation length factor: totalSteps = area * stepsPerAreaFactor.
    // Controls trail density from sparse (low) to dense highways (high).
    // Hardcoded at 6 (langtons-ant-trail.ts:87).
    key: 'stepsPerAreaFactor',
    label: 'Steps Per Area',
    type: 'slider',
    min: 1,
    max: 20,
    step: 1,
    defaultValue: 6,
    advanced: true,
  },
];

/**
 * Langton's ant. Each ant turns right on a "white" cell and left on a
 * "black" cell, flipping the cell as it goes; multiple ants weave the
 * familiar highways and chaotic cores. Rendered STATIC after a bounded
 * pre-pass — total steps scale with canvas area (≈ cells × a small factor),
 * never a fixed huge constant.
 */
// scheme-mode: semantic — bg for untouched cells, fg pool colors the trail by visit count
export const langtonsAntTrail: PatternGenerator = {
  name: 'langtons-ant-trail',
  displayName: "Langton's Ant Trail",
  description: "Multi-ant Langton's ant simulation rendered as a static trail",
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(2, getParam(options, paramDefs, 'cellSize'));
    const antCount = getParam(options, paramDefs, 'ants');
    const stepsPerAreaFactor = getParam(options, paramDefs, 'stepsPerAreaFactor');

    const cols = Math.max(2, Math.ceil(width / cell));
    const rows = Math.max(2, Math.ceil(height / cell));
    const area = cols * rows;

    // Cell state: 0 = unflipped, otherwise a visit counter used for coloring.
    const state = new Int32Array(area);

    // Direction vectors: 0=N,1=E,2=S,3=W.
    const dx = [0, 1, 0, -1];
    const dy = [-1, 0, 1, 0];

    interface Ant {
      x: number;
      y: number;
      dir: number;
    }
    const ants: Ant[] = [];
    for (let i = 0; i < antCount; i++) {
      ants.push({
        x: Math.floor(rand() * cols),
        y: Math.floor(rand() * rows),
        dir: Math.floor(rand() * 4) % 4,
      });
    }

    // Bounded pre-pass: total steps ∝ area. Factor controls trail density.
    const totalSteps = area * stepsPerAreaFactor;
    const stepsPerAnt = Math.max(1, Math.floor(totalSteps / antCount));

    for (const ant of ants) {
      for (let s = 0; s < stepsPerAnt; s++) {
        const idx = ant.y * cols + ant.x;
        const cur = state[idx];
        // Cell color toggles every visit; parity gives the current color.
        // Even (white) → turn right, odd (black) → turn left. The visit
        // count is retained for trail coloring.
        if (cur % 2 === 0) {
          ant.dir = (ant.dir + 1) % 4;
        } else {
          ant.dir = (ant.dir + 3) % 4;
        }
        state[idx] = cur + 1;
        ant.x = (ant.x + dx[ant.dir] + cols) % cols;
        ant.y = (ant.y + dy[ant.dir] + rows) % rows;
      }
    }

    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const v = state[y * cols + x];
        if (v === 0) continue; // leave background showing for untouched cells
        ctx.fillStyle = fgColors[(v - 1) % fgColors.length];
        ctx.fillRect(x * cell, y * cell, cell + 1, cell + 1);
      }
    }
  },
};
