import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'pitSize',
    label: 'Pit Size',
    type: 'slider',
    min: 6,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    // Max number of beads drawn inside each carved pit.
    key: 'maxBeads',
    label: 'Beads Per Pit',
    type: 'slider',
    min: 0,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    // [hardcoded-const] Depth of the inner socket hole as a fraction of pit radius.
    // Smaller = deeper/narrower hole; larger = shallower/wider visible socket.
    key: 'pitDepth',
    label: 'Pit Depth',
    type: 'slider',
    min: 0.4,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.74,
    advanced: true,
  },
  // [rng-choice] fg palette rotation — shifts which colors form the carved rim and socket.
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Mancala rows — carved game-board pits. Rows of round sockets carved into a
 * wooden ground, each holding a seeded count of small beads, with concentric
 * carve rings around every pit. Rows offset slightly like a real Bao/Oware board.
 */
// scheme-mode: semantic — wood ground from bg, carved pits + beads from fg pool
export const mancalaRows: PatternGenerator = {
  name: 'mancala-rows',
  displayName: 'Mancala Rows',
  description: 'Rows of carved pit-and-bead circles like a mancala game board',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = Math.max(width, height) / getParam(options, paramDefs, 'pitSize');
    const cell = Math.max(8, baseCell / granularity);
    const maxBeads = getParam(options, paramDefs, 'maxBeads');
    const pitDepth = getParam(options, paramDefs, 'pitDepth');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];
    const pitR = cell * 0.4;

    for (let r = -2; r < rows; r++) {
      const rimColor = pick(r * 2 + 1 + colorOffset);
      const holeColor = pick(r * 2 + 2 + colorOffset);
      for (let c = -2; c < cols; c++) {
        const cx = c * cell + cell / 2 + ox;
        const cy = r * cell + cell / 2 + oy;
        // bead count selector consumed unconditionally
        const beadCount = Math.floor(rand() * (maxBeads + 1));
        const beadColSel = Math.floor(rand() * fgColors.length);
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // carved rim ring
        ctx.fillStyle = rimColor;
        ctx.beginPath();
        ctx.arc(cx, cy, pitR, 0, Math.PI * 2);
        ctx.fill();
        // inner socket hole
        ctx.fillStyle = holeColor;
        ctx.beginPath();
        ctx.arc(cx, cy, pitR * pitDepth, 0, Math.PI * 2);
        ctx.fill();

        // beads arranged in a small ring inside the pit
        if (beadCount > 0) {
          ctx.fillStyle = pick(beadColSel + colorOffset + 4);
          const beadR = Math.max(1, pitR * 0.15);
          if (beadCount === 1) {
            ctx.beginPath();
            ctx.arc(cx, cy, beadR, 0, Math.PI * 2);
            ctx.fill();
          } else {
            for (let k = 0; k < beadCount; k++) {
              const a = (k / beadCount) * Math.PI * 2;
              const bx = cx + Math.cos(a) * pitR * 0.38;
              const by = cy + Math.sin(a) * pitR * 0.38;
              ctx.beginPath();
              ctx.arc(bx, by, beadR, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }
      }
    }
  },
};
