import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createRandom,
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { forkRand, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pieceSize', label: 'Piece Size', min: 10, max: 40, step: 1, defaultValue: 23 },
  { type: 'slider', key: 'tabShape', label: 'Tab Roundness', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'missingRatio', label: 'Missing & Lifted', min: 0, max: 0.6, step: 0.05, defaultValue: 0.2 },
  granularityParam({ min: 0.6 }),
];

const TAU = Math.PI * 2;

function placeRandom(seed: number, a: number, b: number): Rand {
  let hash = seed ^ Math.imul(a + 1033, 0x9e3779b1) ^ Math.imul(b + 2053, 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
  return createRandom((hash ^ (hash >>> 13)) >>> 0);
}

/** One cut from corner to corner, with one tab in between. */
interface Edge {
  from: Point;
  curves: readonly (readonly [Point, Point, Point])[];
  to: Point;
}

function cutEdge(from: Point, to: Point, tabShape: number, rand: Rand): Edge {
  const [sideRoll, shiftRoll, sizeRoll, leanRoll, bowRoll] = Array.from({ length: 5 }, rand);
  const side = sideRoll < 0.5 ? -1 : 1;
  const mid = 0.5 + (shiftRoll - 0.5) * 0.16;
  const size = 0.88 + sizeRoll * 0.3;
  const lean = (leanRoll - 0.5) * 0.05;
  const bow = (bowRoll - 0.5) * 0.08;
  // Pointed wedge at 0, bulb with a narrow neck at 1.
  const neck = (0.105 - 0.045 * tabShape) * size;
  const bulb = (0.045 + 0.095 * tabShape) * size;
  const tall = (0.2 + 0.05 * tabShape) * size;
  const at = (t: number, up: number): Point => ({
    x: from.x + (to.x - from.x) * t - (to.y - from.y) * up * side,
    y: from.y + (to.y - from.y) * t + (to.x - from.x) * up * side,
  });
  const tip = mid + lean;
  return {
    from,
    to,
    curves: [
      [at(mid * 0.4, bow), at(mid - neck * 1.1, bow - 0.02), at(mid - neck, 0.035)],
      [at(mid - neck * 0.85, 0.08), at(tip - bulb, tall * 0.42), at(tip - bulb, tall * 0.68)],
      [at(tip - bulb, tall * (0.75 + 0.25 * tabShape)), at(tip - bulb * 0.55, tall), at(tip, tall)],
      [at(tip + bulb * 0.55, tall), at(tip + bulb, tall * (0.75 + 0.25 * tabShape)), at(tip + bulb, tall * 0.68)],
      [at(tip + bulb, tall * 0.42), at(mid + neck * 0.85, 0.08), at(mid + neck, 0.035)],
      [at(mid + neck * 1.1, bow - 0.02), at(1 - (1 - mid) * 0.4, bow), to],
    ],
  };
}

function follow(ctx: CanvasRenderingContext2D, edge: Edge, backwards: boolean) {
  if (!backwards) {
    for (const [a, b, end] of edge.curves) ctx.bezierCurveTo(a.x, a.y, b.x, b.y, end.x, end.y);
    return;
  }
  for (let i = edge.curves.length - 1; i >= 0; i--) {
    const [a, b] = edge.curves[i];
    const end = i > 0 ? edge.curves[i - 1][2] : edge.from;
    ctx.bezierCurveTo(b.x, b.y, a.x, a.y, end.x, end.y);
  }
}

// scheme-mode: semantic — bg table and cut lines, foreground colours for the printed picture
export const jigsawPuzzlePieces: PatternGenerator = {
  name: 'jigsaw-puzzle-pieces',
  displayName: 'Jigsaw Puzzle Pieces',
  description:
    'An unfinished jigsaw puzzle: uneven interlocking pieces with varied tabs carry one big landscape of sun and hills, while some pieces are missing, lifted or turned over the gaps.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pieceSize = getParam(options, paramDefs, 'pieceSize') / 100;
    const tabShape = getParam(options, paramDefs, 'tabShape');
    const missingRatio = getParam(options, paramDefs, 'missingRatio');
    const granularity = getParam(options, paramDefs, 'granularity');
    const oversample = getOversampleScale(options);
    const scene = forkRand(rand);
    const seed = Math.floor(rand() * 4294967296);

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.35);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const inks = pool.length > 2 ? pool : [pool[0], lerpColor(bg, pool[0], 0.72), pool[pool.length - 1], lerpColor(bg, pool[0], 0.45)];

    // The printed picture belongs to the frame. Only the cutting follows granularity.
    const frameW = width / oversample;
    const frameH = height / oversample;
    const sunX = width / 2 + (scene() - 0.5) * frameW * 0.6;
    const sunY = height / 2 - frameH * (0.12 + scene() * 0.12);
    const sunR = frameH * (0.2 + scene() * 0.07);
    const hills = Array.from({ length: 4 }, (_, i) => ({
      base: height / 2 + frameH * (-0.02 + i * 0.145),
      high: frameH * (0.07 + scene() * 0.07),
      length: frameW * (0.4 + scene() * 0.4),
      phase: scene() * TAU,
    }));
    const paintPicture = () => {
      ctx.fillStyle = inks[0];
      ctx.fillRect(-width, -height, width * 3, height * 3);
      for (const [scale, color] of [[1.45, inks[1 % inks.length]], [1, inks[2 % inks.length]]] as const) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(sunX, sunY, sunR * scale, 0, TAU);
        ctx.fill();
      }
      hills.forEach(({ base, high, length, phase }, i) => {
        ctx.fillStyle = inks[(i + 3) % inks.length];
        ctx.beginPath();
        ctx.moveTo(-width, height * 2);
        const step = frameW / 48;
        for (let x = -width * 0.5; x <= width * 1.5; x += step) {
          ctx.lineTo(x, base - Math.sin(((x - width / 2) / length) * TAU + phase) * high);
        }
        ctx.lineTo(width * 2, height * 2);
        ctx.closePath();
        ctx.fill();
      });
    };
    paintPicture();

    const cell = (pieceSize * Math.min(width, height)) / granularity;
    const cols = Math.ceil(width / 2 / cell) + 2;
    const rows = Math.ceil(height / 2 / cell) + 2;
    // Every cut line bends a little, so columns and rows are uneven.
    const lineAt = (index: number, axis: number) => (index + (placeRandom(seed, index, 900 + axis)() - 0.5) * 0.36) * cell;
    const corner = (col: number, row: number): Point => {
      const random = placeRandom(seed, col, row * 8);
      return {
        x: width / 2 + lineAt(col, 0) + (random() - 0.5) * cell * 0.16,
        y: height / 2 + lineAt(row, 1) + (random() - 0.5) * cell * 0.16,
      };
    };
    const across = (col: number, row: number) =>
      cutEdge(corner(col, row), corner(col + 1, row), tabShape, placeRandom(seed, col, row * 8 + 1));
    const down = (col: number, row: number) =>
      cutEdge(corner(col, row), corner(col, row + 1), tabShape, placeRandom(seed, col, row * 8 + 2));
    const tracePiece = (col: number, row: number) => {
      const top = across(col, row);
      ctx.moveTo(top.from.x, top.from.y);
      follow(ctx, top, false);
      follow(ctx, down(col + 1, row), false);
      follow(ctx, across(col, row + 1), true);
      follow(ctx, down(col, row), true);
      ctx.closePath();
    };

    // Holes first: the table shows through, with a shadow along the upper left rim.
    const seam = cell * 0.035;
    const shadow = lerpColor(bg, contrastRatio(bg, '#000000') > 4 ? ink : '#000000', 0.34);
    const holes: { col: number; row: number; rand: Rand; lifted: boolean }[] = [];
    for (let row = -rows; row < rows; row++) {
      for (let col = -cols; col < cols; col++) {
        const random = placeRandom(seed, col, row * 8 + 3);
        const [roll, kind] = [random(), random()];
        if (roll < missingRatio) holes.push({ col, row, rand: random, lifted: kind < 0.62 });
      }
    }
    for (const { col, row } of holes) {
      ctx.save();
      ctx.beginPath();
      tracePiece(col, row);
      ctx.clip();
      ctx.fillStyle = shadow;
      ctx.fillRect(0, 0, width, height);
      ctx.translate(cell * 0.055, cell * 0.07);
      ctx.beginPath();
      tracePiece(col, row);
      ctx.fillStyle = bg;
      ctx.fill();
      ctx.restore();
    }

    ctx.strokeStyle = bg;
    ctx.lineWidth = seam;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        for (const edge of [across(col, row), down(col, row)]) {
          ctx.moveTo(edge.from.x, edge.from.y);
          follow(ctx, edge, false);
        }
      }
    }
    ctx.stroke();

    // Lifted pieces float beside their hole, turned, with a flat shadow.
    for (const { col, row, rand: random, lifted } of holes) {
      const [turnRoll, dx, dy, sizeRoll] = [random(), random(), random(), random()];
      if (!lifted) continue;
      const a = corner(col, row);
      const b = corner(col + 1, row + 1);
      const [cx, cy] = [(a.x + b.x) / 2, (a.y + b.y) / 2];
      if (cx < -cell * 1.5 || cx > width + cell * 1.5 || cy < -cell * 1.5 || cy > height + cell * 1.5) continue;
      const turn = (turnRoll < 0.5 ? -1 : 1) * (0.18 + turnRoll * 0.5);
      const scale = 0.96 + sizeRoll * 0.16;
      const pose = (offset: number) => {
        ctx.translate(cx + (dx - 0.5) * cell * 0.5 + offset, cy + (dy - 0.5) * cell * 0.5 + offset * 1.2);
        ctx.rotate(turn);
        ctx.scale(scale, scale);
        ctx.translate(-cx, -cy);
      };
      ctx.save();
      pose(cell * 0.075);
      ctx.beginPath();
      tracePiece(col, row);
      ctx.fillStyle = shadow;
      ctx.fill();
      ctx.restore();
      ctx.save();
      pose(0);
      ctx.beginPath();
      tracePiece(col, row);
      ctx.save();
      ctx.clip();
      paintPicture();
      ctx.restore();
      ctx.beginPath();
      tracePiece(col, row);
      ctx.strokeStyle = bg;
      ctx.lineWidth = seam * 1.6;
      ctx.stroke();
      ctx.restore();
    }
  },
};
