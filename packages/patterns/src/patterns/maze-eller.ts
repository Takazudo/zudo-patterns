import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    // Pattern Granularity Refactor (pgen#2107): cellSize slider is now the granularity
    // control (A-type). The former / zoom is dropped; at default cellSize=12 output
    // is byte-identical to old zoom=1.
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 6,
    max: 32,
    step: 1,
    defaultValue: 12,
    // A-type granularity (no granularity:true flag); dimension key misses the
    // needle list → heuristic 'stepped'.
  },
  {
    key: 'wallWidth',
    label: 'Wall Width',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 2,
  },
  // Exposed hidden constants (pgen#2459, hardcoded-const → seedRandomize:false so default preserves current look):
  // Horizontal join probability — classic Eller bias knob; 0 = all vertical, 1 = all horizontal corridors.
  // Default 0.5 preserves current look (maze-eller.ts:73).
  {
    key: 'hJoinProb',
    label: 'H Join Probability',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
  // Vertical carry probability — the vertical-bias knob.
  // Default 0.5 preserves current look (maze-eller.ts:97).
  {
    key: 'vCarryProb',
    label: 'V Carry Probability',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
];

/**
 * Eller's algorithm: builds a perfect maze one row at a time using a
 * disjoint-set merge, deciding horizontal joins and vertical carries per row.
 * Produces a more uniform, woven grain than DFS. Single pass over rows ×
 * cols → area-bounded.
 */
// scheme-mode: semantic — bg as floor, one fg color strokes the maze walls
export const mazeEller: PatternGenerator = {
  name: 'maze-eller',
  displayName: 'Maze (Eller)',
  description: 'A maze of winding corridors and walls with an even, woven-looking grain spread evenly across the grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(4, getParam(options, paramDefs, 'cellSize'));
    const wallWidth = getParam(options, paramDefs, 'wallWidth');
    const hJoinProb = getParam(options, paramDefs, 'hJoinProb');
    const vCarryProb = getParam(options, paramDefs, 'vCarryProb');

    const cols = Math.max(2, Math.ceil(width / cell));
    const rows = Math.max(2, Math.ceil(height / cell));
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    // Wall presence per cell: right wall and bottom wall (true = wall there).
    const rightWall: boolean[][] = [];
    const bottomWall: boolean[][] = [];

    let setOf = new Array<number>(cols);
    let nextSetId = 1;
    for (let x = 0; x < cols; x++) setOf[x] = nextSetId++;

    for (let y = 0; y < rows; y++) {
      const rWall = new Array<boolean>(cols).fill(true);
      const bWall = new Array<boolean>(cols).fill(true);
      const lastRow = y === rows - 1;

      // 1. Randomly merge adjacent cells in different sets (join horizontally).
      for (let x = 0; x < cols - 1; x++) {
        const join = rand() < hJoinProb;
        if ((join || lastRow) && setOf[x] !== setOf[x + 1]) {
          // merge: relabel all cells of right set to left set
          const from = setOf[x + 1];
          const to = setOf[x];
          for (let k = 0; k < cols; k++) if (setOf[k] === from) setOf[k] = to;
          rWall[x] = false;
        }
      }

      if (!lastRow) {
        // 2. For each set, carve at least one vertical passage downward.
        // Group columns by set, then drop random subset (≥1) each.
        const bySet = new Map<number, number[]>();
        for (let x = 0; x < cols; x++) {
          const arr = bySet.get(setOf[x]);
          if (arr) arr.push(x);
          else bySet.set(setOf[x], [x]);
        }
        const nextSetOf = new Array<number>(cols).fill(0);
        for (const [, members] of bySet) {
          // Decide carries: rand() per member, but ensure at least one.
          let anyCarry = false;
          const carry = members.map(() => {
            const c = rand() < vCarryProb;
            if (c) anyCarry = true;
            return c;
          });
          if (!anyCarry) {
            carry[Math.floor(rand() * members.length)] = true;
          }
          members.forEach((x, i) => {
            if (carry[i]) {
              bWall[x] = false; // passage down
            }
          });
        }
        // 3. Next row: cells with a carry keep their set; others get fresh sets.
        for (let x = 0; x < cols; x++) {
          if (!bWall[x]) nextSetOf[x] = setOf[x];
          else nextSetOf[x] = nextSetId++;
        }
        setOf = nextSetOf;
      }

      rightWall.push(rWall);
      bottomWall.push(bWall);
    }

    // Stroke walls.
    ctx.strokeStyle = fgColors[0];
    ctx.lineWidth = Math.max(1, wallWidth);
    ctx.lineCap = 'square';
    ctx.beginPath();
    // Outer border top + left.
    ctx.moveTo(ox, oy);
    ctx.lineTo(cols * cell + ox, oy);
    ctx.moveTo(ox, oy);
    ctx.lineTo(ox, rows * cell + oy);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const px = x * cell + ox;
        const py = y * cell + oy;
        if (rightWall[y][x]) {
          ctx.moveTo(px + cell, py);
          ctx.lineTo(px + cell, py + cell);
        }
        if (bottomWall[y][x]) {
          ctx.moveTo(px, py + cell);
          ctx.lineTo(px + cell, py + cell);
        }
      }
    }
    ctx.stroke();
  },
};
