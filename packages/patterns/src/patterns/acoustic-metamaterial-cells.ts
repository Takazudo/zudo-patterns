import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  paletteAt,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const MAX_GRID_DENSITY = 96;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellScale',
    label: 'Resonator Cell Scale',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'neckLength',
    label: 'Neck Length',
    min: 0.2,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.65,
  },
  {
    type: 'slider',
    key: 'cavityTurns',
    label: 'Cavity Turns',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'variation',
    label: 'Cell Variation',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.45,
  },
  granularityParam({ label: 'Resonator Density' }),
];

export interface AcousticCellGrid {
  readonly pitch: number;
  readonly columns: number;
  readonly rows: number;
}

export interface ResonatorPoint {
  readonly x: number;
  readonly y: number;
}

export interface LabyrinthResonatorPath {
  readonly points: readonly ResonatorPoint[];
  readonly orientation: 0 | 1 | 2 | 3;
  readonly chirality: -1 | 1;
  readonly turnCount: number;
  readonly throatLength: number;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

/** Integer hash kept independent from the render PRNG stream for stable cells. */
function cellHash(column: number, row: number, seed: number, salt: number): number {
  let value = Math.imul((column | 0) ^ seed ^ salt, 0x45d9f3b)
    ^ Math.imul((row | 0) + salt, 0x27d4eb2d);
  value = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
  value ^= value >>> 16;
  return (value >>> 0) / 4294967296;
}

/** Higher granularity always means more, smaller resonator cells. */
export function resolveAcousticCellGrid(
  width: number,
  height: number,
  cellScale: number,
  granularity: number,
): AcousticCellGrid {
  const shortEdge = Math.max(1, Math.min(width, height));
  const density = clamp(cellScale * granularity, 2, MAX_GRID_DENSITY);
  const pitch = shortEdge / density;
  return {
    pitch,
    // Density is bounded on the short edge, but aspect coverage is not: a
    // 1200x630 export at high granularity must not stop halfway across.
    columns: Math.ceil(width / pitch) + 4,
    rows: Math.ceil(height / pitch) + 4,
  };
}

/**
 * Build one continuous neck-and-cavity centerline in normalized cell space.
 * The first point is the wall port. The next two points are the narrow neck;
 * every later group of four orthogonal legs completes another inward cavity
 * turn. This is a resonator path, not an independently chosen maze tile.
 */
export function buildLabyrinthResonatorPath(
  column: number,
  row: number,
  seed: number,
  neckLength: number,
  cavityTurns: number,
  variation: number,
): LabyrinthResonatorPath {
  const mix = clamp(variation, 0, 1);
  const orientationHash = cellHash(column, row, seed, 0x13579b);
  const geometryHash = cellHash(column, row, seed, 0x2468ac);
  const handedHash = cellHash(column, row, seed, 0x55aa33);
  const orientation = Math.floor(orientationHash * (1 + 3 * mix)) as 0 | 1 | 2 | 3;
  const chirality: -1 | 1 = handedHash < mix * 0.5 ? -1 : 1;
  const turnCount = Math.max(2, Math.min(7, Math.round(cavityTurns)));
  const boundedNeck = clamp(neckLength, 0.2, 0.9);
  const outer = clamp(0.335 * (1 + (geometryHash - 0.5) * mix * 0.28), 0.27, 0.39);
  const throatLength = 0.105 + boundedNeck * 0.205;
  const neckEndY = -0.49 + throatLength;
  const inset = (outer * 0.78) / turnCount;
  const points: ResonatorPoint[] = [
    { x: 0, y: -0.5 },
    { x: 0, y: neckEndY },
    { x: chirality * outer, y: neckEndY },
    { x: chirality * outer, y: -outer },
  ];

  let left = -outer;
  let right = outer;
  let top = -outer;
  let bottom = outer;
  for (let turn = 0; turn < turnCount; turn++) {
    if (chirality > 0) {
      points.push({ x: right, y: bottom });
      points.push({ x: left, y: bottom });
      top += inset;
      points.push({ x: left, y: top });
      right -= inset;
      points.push({ x: right, y: top });
      bottom -= inset;
      left += inset;
    } else {
      points.push({ x: left, y: bottom });
      points.push({ x: right, y: bottom });
      top += inset;
      points.push({ x: right, y: top });
      left += inset;
      points.push({ x: left, y: top });
      bottom -= inset;
      right -= inset;
    }
  }

  return { points, orientation, chirality, turnCount, throatLength };
}

/** Keep adjacent cavity passes visually separated as the turn count rises. */
export function resolveAcousticPathStrokeWidth(
  pitch: number,
  cavityTurns: number,
): number {
  const turns = Math.max(2, Math.min(7, Math.round(cavityTurns)));
  return Math.max(0.45, pitch * Math.min(0.055, 0.18 / (turns + 1)));
}

function rotatePoint(point: ResonatorPoint, orientation: number): ResonatorPoint {
  switch (orientation & 3) {
    case 1: return { x: -point.y, y: point.x };
    case 2: return { x: -point.x, y: -point.y };
    case 3: return { x: point.y, y: -point.x };
    default: return point;
  }
}

/**
 * Acoustic Metamaterial Cells — an engineered array of sub-wavelength
 * resonators. Every module has one exterior neck feeding a continuous inward
 * labyrinth cavity; seeded geometry changes the module without breaking that
 * neck-to-cavity topology.
 */
// scheme-mode: indexed — substrate, cavities, ports, and terminations use fixed slots
export const acousticMetamaterialCells: PatternGenerator = {
  name: 'acoustic-metamaterial-cells',
  schemeMode: 'indexed',
  displayName: 'Acoustic Metamaterial Cells',
  description:
    'Engineered resonator modules route a narrow wall neck into a continuous multi-turn labyrinth cavity, with controlled cell-to-cell geometry variation.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const cellScale = getParam(options, paramDefs, 'cellScale');
    const neckLength = getParam(options, paramDefs, 'neckLength');
    const cavityTurns = getParam(options, paramDefs, 'cavityTurns');
    const variation = getParam(options, paramDefs, 'variation');
    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const offsetX = (width - logicalWidth) * 0.5;
    const offsetY = (height - logicalHeight) * 0.5;
    const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
    const grid = resolveAcousticCellGrid(
      logicalWidth,
      logicalHeight,
      cellScale,
      granularity,
    );
    const logicalOrigin = centeredGridOrigin(logicalWidth, logicalHeight, grid.pitch);
    const ox = offsetX + logicalOrigin.ox;
    const oy = offsetY + logicalOrigin.oy;
    const seed = Math.floor(rand() * 0x7fffffff);

    ctx.fillStyle = paletteAt(colorScheme, 0);
    ctx.fillRect(0, 0, width, height);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let row = -2; row < grid.rows - 2; row++) {
      for (let column = -2; column < grid.columns - 2; column++) {
        const centerX = ox + (column + 0.5) * grid.pitch;
        const centerY = oy + (row + 0.5) * grid.pitch;
        if (
          centerX < offsetX - grid.pitch
          || centerX > offsetX + logicalWidth + grid.pitch
          || centerY < offsetY - grid.pitch
          || centerY > offsetY + logicalHeight + grid.pitch
        ) continue;

        const path = buildLabyrinthResonatorPath(
          column,
          row,
          seed,
          neckLength,
          cavityTurns,
          variation,
        );
        const panelSlot = 1 + (((column + row) % 3) + 3) % 3;
        ctx.globalAlpha = 0.15;
        ctx.fillStyle = paletteAt(colorScheme, panelSlot);
        ctx.fillRect(
          centerX - grid.pitch * 0.47,
          centerY - grid.pitch * 0.47,
          grid.pitch * 0.94,
          grid.pitch * 0.94,
        );

        ctx.globalAlpha = 0.42;
        ctx.strokeStyle = paletteAt(colorScheme, 6);
        ctx.lineWidth = Math.max(0.45, grid.pitch * 0.035);
        ctx.strokeRect(
          centerX - grid.pitch * 0.47,
          centerY - grid.pitch * 0.47,
          grid.pitch * 0.94,
          grid.pitch * 0.94,
        );

        ctx.globalAlpha = 0.96;
        ctx.strokeStyle = paletteAt(colorScheme, 1 + ((column - row) % 5 + 5) % 5);
        // A turn-aware channel width keeps each inward pass separated. The
        // old fixed heavy stroke merged four and six passes into the same
        // short right-angle glyph at native scale.
        ctx.lineWidth = resolveAcousticPathStrokeWidth(grid.pitch, path.turnCount);
        ctx.beginPath();
        path.points.forEach((point, index) => {
          const rotated = rotatePoint(point, path.orientation);
          const x = centerX + rotated.x * grid.pitch;
          const y = centerY + rotated.y * grid.pitch;
          if (index === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();

        const port = rotatePoint(path.points[0], path.orientation);
        const termination = rotatePoint(path.points[path.points.length - 1], path.orientation);
        ctx.fillStyle = paletteAt(colorScheme, 7);
        ctx.beginPath();
        ctx.arc(
          centerX + port.x * grid.pitch,
          centerY + port.y * grid.pitch,
          Math.max(0.7, grid.pitch * 0.085),
          0,
          Math.PI * 2,
        );
        ctx.fill();
        ctx.fillStyle = paletteAt(colorScheme, 4);
        ctx.beginPath();
        ctx.arc(
          centerX + termination.x * grid.pitch,
          centerY + termination.y * grid.pitch,
          Math.max(0.55, grid.pitch * 0.065),
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  },
};
