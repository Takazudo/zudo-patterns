import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const BOARD_WIDTH = 10;
const BOARD_HEIGHT = 6;
const PIECE_IDS = ['F', 'I', 'L', 'P', 'N', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z'] as const;
export type PentominoId = (typeof PIECE_IDS)[number];

export interface PentominoCover {
  name: string;
  rows: readonly string[];
}

/**
 * Three solver-verified 6×10 exact covers. Each letter is one of the twelve
 * free pentominoes and occupies exactly five edge-connected cells. Rendering
 * applies only whole-board reflections, never independent piece rotation.
 */
export const PENTOMINO_COVERS: readonly PentominoCover[] = [
  {
    name: 'Crossing River',
    rows: [
      'FIIIIITUUU',
      'FFFWTTTUXU',
      'LFWWNNTXXX',
      'LWWZZNNNXV',
      'LPPPZYYYYV',
      'LLPPZZYVVV',
    ],
  },
  {
    name: 'Stepped Court',
    rows: [
      'FIIIIIZVVV',
      'FFFNNNZZZV',
      'LFNNYYYYZV',
      'LPPPWTYXUU',
      'LPPWWTXXXU',
      'LLWWTTTXUU',
    ],
  },
  {
    name: 'Braided Gate',
    rows: [
      'FIIIIIXUUL',
      'FFFYWXXXUL',
      'PFYYWWXUUL',
      'PPVYTWWZLL',
      'PPVYTNNZZZ',
      'VVVTTTNNNZ',
    ],
  },
];

interface Cell {
  x: number;
  y: number;
}

const PIECE_INDEX = new Map<string, number>(PIECE_IDS.map((id, index) => [id, index]));

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'boardScale',
    label: 'Board Scale',
    min: 0.7,
    max: 1.45,
    step: 0.05,
    defaultValue: 1,
  },
  {
    type: 'select',
    key: 'pieceSet',
    label: 'Exact Cover',
    options: PENTOMINO_COVERS.map((cover, value) => ({ value, label: cover.name })),
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'seams',
    label: 'Piece Seams',
    min: 0.015,
    max: 0.16,
    step: 0.005,
    defaultValue: 0.075,
  },
  {
    type: 'select',
    key: 'orientationVariety',
    label: 'Board Reflections',
    options: [
      { value: 0, label: 'Aligned' },
      { value: 1, label: 'Mirrored rows' },
      { value: 2, label: 'Four-way weave' },
    ],
    defaultValue: 2,
  },
  {
    type: 'select',
    key: 'coloring',
    label: 'Piece Coloring',
    options: [
      { value: 0, label: 'Identity cadence' },
      { value: 1, label: 'Board rhythm' },
      { value: 2, label: 'Shape direction' },
    ],
    defaultValue: 0,
  },
  granularityParam(),
];

function cellsByPiece(cover: PentominoCover): Map<PentominoId, Cell[]> {
  const pieces = new Map<PentominoId, Cell[]>(PIECE_IDS.map((id) => [id, []]));
  for (let y = 0; y < cover.rows.length; y++) {
    for (let x = 0; x < cover.rows[y].length; x++) {
      const id = cover.rows[y][x] as PentominoId;
      pieces.get(id)?.push({ x, y });
    }
  }
  return pieces;
}

function transformCell(cell: Cell, mode: number): Cell {
  switch (mode) {
    case 1:
      return { x: BOARD_WIDTH - 1 - cell.x, y: cell.y };
    case 2:
      return { x: cell.x, y: BOARD_HEIGHT - 1 - cell.y };
    case 3:
      return { x: BOARD_WIDTH - 1 - cell.x, y: BOARD_HEIGHT - 1 - cell.y };
    default:
      return cell;
  }
}

function transformedMode(
  variety: number,
  boardCol: number,
  boardRow: number,
  orientationRoll: number,
): number {
  if (variety <= 0) return 0;
  if (variety === 1) return (boardCol + boardRow) & 1;
  return (Math.floor(orientationRoll * 4) + boardCol + boardRow * 2) & 3;
}

function normalizedBounds(cells: readonly Cell[]): { width: number; height: number } {
  const xs = cells.map((cell) => cell.x);
  const ys = cells.map((cell) => cell.y);
  return {
    width: Math.max(...xs) - Math.min(...xs) + 1,
    height: Math.max(...ys) - Math.min(...ys) + 1,
  };
}

function pieceColor(
  id: PentominoId,
  cells: readonly Cell[],
  coloring: number,
  boardCol: number,
  boardRow: number,
  colorOffset: number,
  toneRoll: number,
  fgColors: readonly string[],
): string {
  const idIndex = PIECE_INDEX.get(id) ?? 0;
  const bounds = normalizedBounds(cells);
  let colorIndex = idIndex + colorOffset;
  if (coloring === 1) {
    colorIndex = idIndex + boardCol * 2 + boardRow * 3 + colorOffset;
  } else if (coloring === 2) {
    const direction = bounds.width === bounds.height ? 2 : bounds.width > bounds.height ? 0 : 1;
    // Do not multiply direction by two: that would make this mode collapse
    // back onto identity cadence under the required two-foreground scheme.
    colorIndex = direction + Math.floor(idIndex / 3) + colorOffset;
  }

  const base = fgColors[((colorIndex % fgColors.length) + fgColors.length) % fgColors.length];
  if (fgColors.length > 1) {
    return toneRoll < 0.5
      ? lighten(base, 0.04 + toneRoll * 0.1)
      : darken(base, 0.98 - (toneRoll - 0.5) * 0.12);
  }
  // A one-foreground palette still needs twelve separable piece silhouettes.
  const cadenceIndex = ((colorIndex * 5 % PIECE_IDS.length) + PIECE_IDS.length) % PIECE_IDS.length;
  const cadence = cadenceIndex / (PIECE_IDS.length - 1);
  return lerpColor(darken(base, 0.44), lighten(base, 0.48), cadence);
}

const MAX_BOARD_AXIS = 36;

/**
 * Pentomino Exact Cover — complete 6×10 boards tiled by all twelve free
 * pentominoes. A source-local solution bank removes runtime search entirely;
 * seams trace five-cell silhouettes rather than ordinary rectangular patches.
 */
// scheme-mode: semantic — palette piece fills, palette ground seams, and palette-derived relief
export const pentominoExactCover: PatternGenerator = {
  name: 'pentomino-exact-cover',
  displayName: 'Pentomino Exact Cover',
  description:
    'Validated rectangular exact covers tiled by all twelve irregular five-square pentominoes, with true piece outlines and whole-board reflected variants',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const boardScale = getParam(options, paramDefs, 'boardScale');
    const pieceSet = Math.round(getParam(options, paramDefs, 'pieceSet'));
    const seams = getParam(options, paramDefs, 'seams');
    const orientationVariety = Math.round(getParam(options, paramDefs, 'orientationVariety'));
    const coloring = Math.round(getParam(options, paramDefs, 'coloring'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.max(1, Math.min(width, height));
    const requestedUnit = (minDim / 18) * boardScale / granularity;
    const coverageFloor = Math.max(
      width / (BOARD_WIDTH * (MAX_BOARD_AXIS - 4)),
      height / (BOARD_HEIGHT * (MAX_BOARD_AXIS - 4)),
    );
    const unit = Math.max(2, coverageFloor, requestedUnit);
    const boardWidth = BOARD_WIDTH * unit;
    const boardHeight = BOARD_HEIGHT * unit;
    const ox = width / 2 - Math.round(width / 2 / boardWidth) * boardWidth;
    const oy = height / 2 - Math.round(height / 2 / boardHeight) * boardHeight;
    const cols = Math.min(MAX_BOARD_AXIS, Math.ceil(width / boardWidth) + 4);
    const rows = Math.min(MAX_BOARD_AXIS, Math.ceil(height / boardHeight) + 4);
    const cover = PENTOMINO_COVERS[
      ((pieceSet % PENTOMINO_COVERS.length) + PENTOMINO_COVERS.length) % PENTOMINO_COVERS.length
    ];
    const sourcePieces = cellsByPiece(cover);

    for (let boardRow = -2; boardRow < rows - 2; boardRow++) {
      for (let boardCol = -2; boardCol < cols - 2; boardCol++) {
        // Pre-sample the complete board before viewport clipping. There is no
        // seed-dependent search or branch-dependent draw count.
        const orientationRoll = rand();
        const colorOffsetRoll = rand();
        const toneRolls = PIECE_IDS.map(() => rand());

        const boardX = boardCol * boardWidth + ox;
        const boardY = boardRow * boardHeight + oy;
        if (
          boardX + boardWidth < -boardWidth || boardX > width + boardWidth ||
          boardY + boardHeight < -boardHeight || boardY > height + boardHeight
        ) continue;

        const mode = transformedMode(
          orientationVariety,
          boardCol,
          boardRow,
          orientationRoll,
        );
        const colorOffset = Math.floor(colorOffsetRoll * fgColors.length);

        ctx.fillStyle = withAlpha(darken(bg, 0.72), 0.78);
        ctx.fillRect(boardX, boardY, boardWidth, boardHeight);

        for (let pieceIndex = 0; pieceIndex < PIECE_IDS.length; pieceIndex++) {
          const id = PIECE_IDS[pieceIndex];
          const cells = (sourcePieces.get(id) ?? []).map((cell) => transformCell(cell, mode));
          const occupied = new Set(cells.map((cell) => `${cell.x},${cell.y}`));
          const fill = pieceColor(
            id,
            cells,
            coloring,
            boardCol,
            boardRow,
            colorOffset,
            toneRolls[pieceIndex],
            fgColors,
          );

          ctx.fillStyle = fill;
          ctx.beginPath();
          for (const cell of cells) {
            ctx.rect(boardX + cell.x * unit, boardY + cell.y * unit, unit, unit);
          }
          ctx.fill();

          const lineWidth = Math.max(0.35, unit * seams);
          ctx.lineWidth = lineWidth;
          ctx.lineJoin = 'round';
          ctx.lineCap = 'square';
          ctx.strokeStyle = darken(fill, 0.42);
          ctx.beginPath();
          for (const cell of cells) {
            const x = boardX + cell.x * unit;
            const y = boardY + cell.y * unit;
            if (!occupied.has(`${cell.x},${cell.y - 1}`)) {
              ctx.moveTo(x, y);
              ctx.lineTo(x + unit, y);
            }
            if (!occupied.has(`${cell.x + 1},${cell.y}`)) {
              ctx.moveTo(x + unit, y);
              ctx.lineTo(x + unit, y + unit);
            }
            if (!occupied.has(`${cell.x},${cell.y + 1}`)) {
              ctx.moveTo(x + unit, y + unit);
              ctx.lineTo(x, y + unit);
            }
            if (!occupied.has(`${cell.x - 1},${cell.y}`)) {
              ctx.moveTo(x, y + unit);
              ctx.lineTo(x, y);
            }
          }
          ctx.stroke();

          // Lit top/left boundary accents follow the same true silhouette and
          // make five-cell pieces read as units without exposing cell grids.
          ctx.strokeStyle = withAlpha(lighten(fill, 0.58), 0.62);
          ctx.lineWidth = Math.max(0.25, lineWidth * 0.42);
          ctx.beginPath();
          for (const cell of cells) {
            const x = boardX + cell.x * unit;
            const y = boardY + cell.y * unit;
            if (!occupied.has(`${cell.x},${cell.y - 1}`)) {
              ctx.moveTo(x, y);
              ctx.lineTo(x + unit, y);
            }
            if (!occupied.has(`${cell.x - 1},${cell.y}`)) {
              ctx.moveTo(x, y + unit);
              ctx.lineTo(x, y);
            }
          }
          ctx.stroke();
        }

        ctx.strokeStyle = darken(fgColors[colorOffset % fgColors.length], 0.46);
        ctx.lineWidth = Math.max(0.45, unit * seams * 1.35);
        ctx.strokeRect(boardX, boardY, boardWidth, boardHeight);
      }
    }
  },
};
