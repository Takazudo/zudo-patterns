import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { forkRand, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'figureSize', label: 'Figure Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pieceGap', label: 'Piece Gap', min: 0.03, max: 0.2, step: 0.01, defaultValue: 0.08 },
  { type: 'slider', key: 'figureMix', label: 'Figure Mix (loose pieces to figures)', min: 0.5, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
const R = Math.SQRT2;
type Ctx = CanvasRenderingContext2D;

/**
 * Figures made from one real tangram set. Each uses the seven pieces once, in
 * this order: two large triangles, the medium one, two small ones, the square
 * and the parallelogram. Numbers are x, y pairs.
 *
 * `slanted` figures sit on a grid where the square stands on its corner and is
 * 2 wide, the others on one where its side is 1. Every piece keeps its true size.
 */
interface Figure {
  slanted: boolean;
  pieces: readonly (readonly number[])[];
}

export const TANGRAM_FIGURES: Record<string, Figure> = {
  cat: {
    slanted: true,
    pieces: [[0, 3, 0, 7, 2, 5], [0, 7, 4, 7, 2, 5], [0, 3, 2, 3, 2, 5], [0, 0, 1, 1, 0, 2], [2, 0, 1, 1, 2, 2], [1, 1, 2, 2, 1, 3, 0, 2], [3, 6, 4, 7, 6, 7, 5, 6]],
  },
  swan: {
    slanted: true,
    pieces: [[1, 6, 5, 6, 3, 4], [3, 4, 7, 4, 5, 6], [5, 4, 7, 4, 7, 2], [0, 3, 1, 4, -1, 4], [3, 4, 5, 4, 4, 3], [1, 4, 2, 3, 1, 2, 0, 3], [1, 6, 2, 5, 2, 3, 1, 4]],
  },
  house: {
    slanted: false,
    pieces: [[0, 0, 2, 0, 0, 2], [2, 0, 2, 2, 0, 2], [0, 0, 2, 0, 1, -1], [2, 1, 3, 1, 2, 0], [0, 2, -1, 2, 0, 1], [2, 1, 3, 1, 3, 2, 2, 2], [1, -1, 2, 0, 2, -1, 1, -2]],
  },
  fish: {
    slanted: true,
    pieces: [[0, 2, 2, 0, 2, 4], [2, 0, 2, 4, 4, 2], [2, 0, 4, 2, 4, 0], [5, 1, 6, 2, 6, 0], [5, 3, 6, 2, 6, 4], [4, 2, 5, 1, 6, 2, 5, 3], [3, 3, 5, 3, 4, 4, 2, 4]],
  },
  boat: {
    slanted: false,
    pieces: [[0, -2, 0, 0, 2, 0], [0, -2, 0, 0, -2, 0], [-2.5, 0, -0.5, 0, -1.5, 1], [-0.5, 0, -0.5, 1, -1.5, 1], [0.5, 0, 1.5, 0, 0.5, 1], [-0.5, 0, 0.5, 0, 0.5, 1, -0.5, 1], [1.5, 0, 2.5, 0, 1.5, 1, 0.5, 1]],
  },
  runner: {
    slanted: false,
    pieces: [[0, 0, 2, 0, 0, 2], [0, 2, 0, 4, -2, 4], [0, 2, 1, 1, 2, 2], [0, 0, 0, 1, -1, 0], [2, 2, 2, 3, 1, 2], [1, -1, 2, -1, 2, 0, 1, 0], [2, 0, 1, 1, 2, 1, 3, 0]],
  },
  rabbit: {
    slanted: true,
    pieces: [[0, 3, 0, 7, 2, 5], [0, 7, 4, 7, 2, 5], [0, 3, 2, 3, 2, 5], [0, 0, 1, 1, 0, 2], [4, 7, 3, 6, 5, 6], [1, 1, 2, 2, 1, 3, 0, 2], [1, 1, 2, 2, 2, 0, 1, -1]],
  },
  hare: {
    slanted: true,
    pieces: [[2, 4, 2, 8, 4, 6], [2, 8, 4, 6, 6, 8], [2, 4, 4, 4, 4, 6], [2, 6, 2, 8, 1, 7], [5, 7, 6, 8, 7, 7], [1, 3, 2, 4, 1, 5, 0, 4], [1, 3, 2, 4, 4, 4, 3, 3]],
  },
  goose: {
    slanted: true,
    pieces: [[2, 4, 6, 4, 4, 6], [4, 4, 4, 0, 2, 2], [4, 4, 6, 4, 6, 2], [0, 4, 2, 4, 1, 3], [8, 2, 7, 3, 9, 3], [6, 2, 7, 1, 8, 2, 7, 3], [0, 4, 2, 4, 3, 5, 1, 5]],
  },
  whale: {
    slanted: true,
    pieces: [[0, 5, 4, 5, 2, 3], [2, 3, 6, 3, 4, 5], [0, 5, 2, 3, 0, 3], [8, 3, 9, 2, 7, 2], [1, 1, 0, 0, 2, 0], [1, 3, 2, 2, 1, 1, 0, 2], [5, 4, 6, 3, 8, 3, 7, 4]],
  },
  tree: {
    slanted: false,
    pieces: [
      [-R, 1 + R, R, 1 + R, 0, 1], [-R, 1 + 2 * R, R, 1 + 2 * R, 0, 1 + R], [-1, 1, 1, 1, 0, 0], [0, 0, -1, 0, 0, -1], [0, 0, 1, 0, 0, -1],
      [-0.5, 1 + 2 * R, 0.5, 1 + 2 * R, 0.5, 2 + 2 * R, -0.5, 2 + 2 * R], [-0.5, 2 + 2 * R, 0.5, 2 + 2 * R, 1.5, 3 + 2 * R, 0.5, 3 + 2 * R],
    ],
  },
  square: {
    slanted: true,
    pieces: [[0, 0, 4, 0, 2, 2], [0, 0, 2, 2, 0, 4], [4, 2, 4, 4, 2, 4], [4, 0, 4, 2, 3, 1], [2, 2, 3, 3, 1, 3], [2, 2, 3, 1, 4, 2, 3, 3], [0, 4, 1, 3, 3, 3, 2, 4]],
  },
};

interface Shape {
  /** Corners around the figure's middle, in units of the small triangle's short side. */
  pieces: Point[][];
  /** Circles that cover the pieces: x, y and radius. */
  cover: (readonly [number, number, number])[];
}

function readFigure({ slanted, pieces }: Figure): Shape {
  const unit = slanted ? Math.SQRT1_2 : 1;
  const all = pieces.flat();
  const middle = (values: number[]) => (Math.min(...values) + Math.max(...values)) / 2;
  const cx = middle(all.filter((_, i) => i % 2 === 0));
  const cy = middle(all.filter((_, i) => i % 2 === 1));
  const placed = pieces.map((flat) =>
    Array.from({ length: flat.length / 2 }, (_, i): Point => ({ x: (flat[i * 2] - cx) * unit, y: (flat[i * 2 + 1] - cy) * unit })),
  );
  const cover = placed.flatMap((points) => {
    const x = points.reduce((sum, p) => sum + p.x, 0) / points.length;
    const y = points.reduce((sum, p) => sum + p.y, 0) / points.length;
    // One circle in the middle and a smaller one towards each corner.
    return [
      [x, y, Math.min(...points.map((p) => Math.hypot(p.x - x, p.y - y))) * 0.95] as const,
      ...points.map((p) => [x + (p.x - x) * 0.72, y + (p.y - y) * 0.72, 0.2] as const),
    ];
  });
  return { pieces: placed, cover };
}

const SQUARE = readFigure(TANGRAM_FIGURES.square);
const FIGURES = Object.entries(TANGRAM_FIGURES).filter(([name]) => name !== 'square').map(([, figure]) => readFigure(figure));
/** The set's pieces one by one. */
const LOOSE = TANGRAM_FIGURES.square.pieces.map((piece) => readFigure({ slanted: true, pieces: [piece] }));

/** Living things may face either way but stay upright, more or less. */
const TILT = 0.12;

/** Move every edge inwards by `inset`. The piece has to be convex. */
function shrink(points: readonly Point[], inset: number): Point[] {
  const count = points.length;
  const area = points.reduce((sum, p, i) => sum + p.x * points[(i + 1) % count].y - points[(i + 1) % count].x * p.y, 0);
  const turn = area > 0 ? 1 : -1;
  return points.map((p, i) => {
    const before = points[(i + count - 1) % count];
    const after = points[(i + 1) % count];
    const a = Math.hypot(p.x - before.x, p.y - before.y);
    const b = Math.hypot(after.x - p.x, after.y - p.y);
    const [ax, ay] = [(p.x - before.x) / a, (p.y - before.y) / a];
    const [bx, by] = [(after.x - p.x) / b, (after.y - p.y) / b];
    const reach = (inset * turn) / (ax * by - ay * bx);
    return { x: p.x + (bx - ax) * reach, y: p.y + (by - ay) * reach };
  });
}

interface Item {
  shape: Shape;
  /** Index of the first piece, which gives a loose piece its colour. */
  piece: number;
  x: number;
  y: number;
  scale: number;
  angle: number;
  flip: 1 | -1;
}

/** The arrangement repeats after `x` sideways and after `y` down, each row of repeats moved on by `shift`. */
const REPEAT = { x: 4.4, y: 2.4, shift: 1.62 };

/** Fit figures of all sizes together on a patch that repeats without a seam. */
function packFigures(rand: Rand, figureSize: number, figureMix: number): Item[] {
  const random = forkRand(rand);
  const placed: { item: Item; circles: [number, number, number][] }[] = [];
  const circlesOf = ({ shape, x, y, scale, angle, flip }: Item): [number, number, number][] => {
    const [cos, sin] = [Math.cos(angle) * scale, Math.sin(angle) * scale];
    return shape.cover.map(([px, py, r]) => [x + px * flip * cos - py * sin, y + px * flip * sin + py * cos, r * scale]);
  };
  /** The shortest way between two points, repeats included. */
  const wrap = (dx: number, dy: number): [number, number] => {
    const rows = Math.round(dy / REPEAT.y);
    const x = dx - rows * REPEAT.shift;
    return [x - REPEAT.x * Math.round(x / REPEAT.x), dy - rows * REPEAT.y];
  };
  const fits = (item: Item, circles: [number, number, number][], gap: number) => {
    const reach = item.scale * 4.6;
    return placed.every((other) => {
      const near = reach + other.item.scale * 4.6 + gap;
      const [dx, dy] = wrap(item.x - other.item.x, item.y - other.item.y);
      if (dx * dx + dy * dy > near * near) return true;
      const [ox, oy] = [dx - item.x + other.item.x, dy - item.y + other.item.y];
      return other.circles.every((b) =>
        circles.every((a) => {
          const [ax, ay, clear] = [a[0] - b[0] + ox, a[1] - b[1] + oy, a[2] + b[2] + gap];
          return ax * ax + ay * ay >= clear * clear;
        }),
      );
    });
  };
  // Heroes, supporting figures, small figures and finished squares, then single pieces.
  const rounds = [
    { unit: 0.094, tries: 480 },
    { unit: 0.06, tries: 1250 },
    { unit: 0.037, tries: 1700 },
    { unit: 0.034, tries: 600 },
  ];
  let last = -1;
  rounds.forEach(({ unit, tries }, round) => {
    for (let i = 0; i < tries; i++) {
      const [x, y, kind, which, turn, mirror, vary] = Array.from({ length: 7 }, random);
      const isFigure = round < 3 && kind < (round === 0 ? 0.35 + figureMix * 0.65 : figureMix);
      let index = Math.floor(which * FIGURES.length);
      if (isFigure && index === last) index = (index + 1) % FIGURES.length;
      const whole = !isFigure && round < 3 && round > 0;
      const loose = Math.floor(which * 7);
      const shape = isFigure ? FIGURES[index] : whole || round === 0 ? SQUARE : LOOSE[loose];
      const item: Item = {
        shape,
        piece: shape === LOOSE[loose] ? loose : 0,
        x: x * REPEAT.x,
        y: y * REPEAT.y,
        scale: unit * figureSize * (0.92 + vary * 0.16),
        angle: isFigure ? (turn * 2 - 1) * TILT : round < 3 ? (turn * 2 - 1) * 0.3 : turn * TAU,
        flip: mirror < 0.5 ? 1 : -1,
      };
      // Far wider than the gap inside a figure, so it stays clear what belongs together.
      const gap = 0.036;
      const circles = circlesOf(item);
      if (!fits(item, circles, gap)) continue;
      if (isFigure) last = index;
      placed.push({ item, circles });
    }
  });
  return placed.map(({ item }) => item);
}

function drawPiece(ctx: Ctx, points: readonly Point[], color: string) {
  ctx.beginPath();
  for (const { x, y } of points) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

// scheme-mode: semantic — each of the seven pieces keeps one foreground colour in every figure
export const tangramFigures: PatternGenerator = {
  name: 'tangram-figures',
  displayName: 'Tangram Figures',
  description:
    'Swans, cats, rabbits, runners, houses, boats, fish and more, each built from the same seven tangram pieces, with loose pieces and finished squares between them. Geometric puzzle, toy.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const figureSize = getParam(options, paramDefs, 'figureSize');
    const pieceGap = getParam(options, paramDefs, 'pieceGap');
    const figureMix = getParam(options, paramDefs, 'figureMix');
    const granularity = getParam(options, paramDefs, 'granularity');

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = visible.length > 0 ? visible : fgColors;
    const colorOf = (piece: number) => pool[piece % pool.length];

    const unit = Math.min(width, height) / granularity;
    const items = packFigures(rand, figureSize, figureMix);
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    for (const { shape, piece, x, y, scale, angle, flip } of items) {
      const margin = scale * 4.6;
      const single = shape.pieces.length === 1;
      const shapes = shape.pieces.map((points) => shrink(points, single ? 0 : pieceGap / 2));
      for (let row = Math.ceil((-reachY - margin - y) / REPEAT.y); y + row * REPEAT.y < reachY + margin; row++) {
        const x0 = x + row * REPEAT.shift;
        for (let col = Math.ceil((-reachX - margin - x0) / REPEAT.x); x0 + col * REPEAT.x < reachX + margin; col++) {
          ctx.save();
          ctx.translate(x0 + col * REPEAT.x, y + row * REPEAT.y);
          ctx.rotate(angle);
          ctx.scale(scale * flip, scale);
          shapes.forEach((points, i) => drawPiece(ctx, points, colorOf(piece + i)));
          ctx.restore();
        }
      }
    }
    ctx.restore();
  },
};
