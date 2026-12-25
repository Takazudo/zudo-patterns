import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createRandom, getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { forkRand, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'numeralSize', label: 'Numeral Size', type: 'slider', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { key: 'lineCount', label: 'Lines', type: 'slider', min: 3, max: 7, step: 1, defaultValue: 5 },
  { key: 'lineGap', label: 'Line Gap', type: 'slider', min: 0.15, max: 0.65, step: 0.05, defaultValue: 0.35 },
  granularityParam({ min: 0.7 }),
];

type Ctx = CanvasRenderingContext2D;

/** The heights at which the ribbon enters and leaves a numeral. */
type Level = 'top' | 'middle' | 'base';
const LEVEL_Y: Record<Level, number> = { top: 0, middle: 0.54, base: 1 };

interface Numeral {
  enter: Level;
  /** Missing when the ribbon ends inside this numeral. */
  leave?: Level;
  width: number;
  /** Corners of the ribbon's centre line, one numeral tall. Corners are rounded when drawn. */
  path: [number, number][];
  /** A short extra stroke, drawn before the main one. */
  branch?: [number, number][];
}

const W = 0.58;
const NUMERALS: Numeral[] = [
  { enter: 'base', leave: 'base', width: W, path: [[W, 1], [W, 0], [0, 0], [0, 1]] }, // 0
  { enter: 'top', leave: 'top', width: W, path: [[W, 0], [W, 1], [0, 1], [0, 0]] }, // 0
  { enter: 'top', leave: 'base', width: 0.3, path: [[0.3, 0], [0.3, 1]] }, // 1
  { enter: 'top', leave: 'base', width: W, path: [[W, 0], [W, 0.5], [0, 0.5], [0, 1]] }, // 2
  { enter: 'top', leave: 'base', width: W, path: [[W, 0], [W, 0.5], [0, 0.5], [0, 1]] }, // 2
  { enter: 'top', width: W, path: [[W, 0], [W, 1], [0, 1]], branch: [[0.08, 0.5], [W, 0.5]] }, // 3
  { enter: 'top', leave: 'middle', width: W, path: [[0, 0], [0, 0.54]], branch: [[W * 0.8, 0], [W * 0.8, 1]] }, // 4
  { enter: 'base', leave: 'top', width: W, path: [[W, 1], [W, 0.45], [0, 0.45], [0, 0]] }, // 5
  { enter: 'base', leave: 'top', width: W, path: [[W, 1], [W, 0.45], [0, 0.45], [0, 0]] }, // 5
  { enter: 'middle', leave: 'top', width: W, path: [[W, 0.54], [W, 1], [0, 1], [0, 0]] }, // 6
  { enter: 'base', leave: 'base', width: W, path: [[W, 1], [W, 0.5], [0, 0.5], [0, 0], [W, 0], [W, 0.5], [0, 0.5], [0, 1]] }, // 8
  { enter: 'top', leave: 'top', width: W, path: [[W, 0], [W, 0.5], [0, 0.5], [0, 1], [W, 1], [W, 0.5], [0, 0.5], [0, 0]] }, // 8
  { enter: 'base', leave: 'middle', width: W, path: [[W, 1], [W, 0], [0, 0], [0, 0.54]] }, // 9
];
const LEVELS: Level[] = ['top', 'middle', 'base'];
const SPACE = 0.34;

/** A straight run or a circular turn of the ribbon's centre line. */
type Piece =
  | { kind: 'line'; from: Point; to: Point }
  | { kind: 'turn'; centre: Point; radius: number; start: number; sweep: number };

/** Round every corner of a polyline as far as its neighbours allow. */
function roundCorners(points: Point[], radius: number): Piece[] {
  const pieces: Piece[] = [];
  let from = points[0];
  for (let i = 1; i < points.length; i++) {
    const corner = points[i];
    const next = points[i + 1];
    if (!next) {
      pieces.push({ kind: 'line', from, to: corner });
      break;
    }
    const before = Math.hypot(corner.x - points[i - 1].x, corner.y - points[i - 1].y);
    const after = Math.hypot(next.x - corner.x, next.y - corner.y);
    const ax = (corner.x - points[i - 1].x) / before;
    const ay = (corner.y - points[i - 1].y) / before;
    const bx = (next.x - corner.x) / after;
    const by = (next.y - corner.y) / after;
    const angle = Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
    if (Math.abs(angle) < 0.001) continue;
    const tangent = Math.tan(Math.abs(angle) / 2);
    const cut = Math.min(radius * tangent, before / 2, after / 2);
    const r = cut / tangent;
    const start = { x: corner.x - ax * cut, y: corner.y - ay * cut };
    const side = Math.sign(angle);
    const centre = { x: start.x - ay * r * side, y: start.y + ax * r * side };
    pieces.push({ kind: 'line', from, to: start });
    pieces.push({ kind: 'turn', centre, radius: r, start: Math.atan2(start.y - centre.y, start.x - centre.x), sweep: angle });
    from = { x: corner.x + bx * cut, y: corner.y + by * cut };
  }
  return pieces;
}

/** Trace the piece moved sideways by `offset`, with a small overrun so neighbours leave no seam. */
function tracePiece(ctx: Ctx, piece: Piece, offset: number, overrun: number): void {
  ctx.beginPath();
  if (piece.kind === 'line') {
    const length = Math.hypot(piece.to.x - piece.from.x, piece.to.y - piece.from.y);
    if (length < 0.0001) return;
    const tx = (piece.to.x - piece.from.x) / length;
    const ty = (piece.to.y - piece.from.y) / length;
    ctx.moveTo(piece.from.x - ty * offset - tx * overrun, piece.from.y + tx * offset - ty * overrun);
    ctx.lineTo(piece.to.x - ty * offset + tx * overrun, piece.to.y + tx * offset + ty * overrun);
  } else {
    const side = Math.sign(piece.sweep);
    const radius = Math.max(0.001, piece.radius - offset * side);
    ctx.arc(piece.centre.x, piece.centre.y, radius, piece.start, piece.start + piece.sweep, side < 0);
  }
}

interface Ribbon {
  colors: string[];
  bg: string;
  lineWidth: number;
  pitch: number;
}

function drawRibbon(ctx: Ctx, points: Point[], ribbon: Ribbon, pixel: number): void {
  const { colors, bg, lineWidth, pitch } = ribbon;
  const half = ((colors.length - 1) / 2) * pitch;
  // A corner tighter than the ribbon would fold the inner lines over each other.
  for (const piece of roundCorners(points, Math.max(0.2, half + lineWidth))) {
    ctx.strokeStyle = bg;
    ctx.lineWidth = half * 2 + lineWidth + (pitch - lineWidth) * 2;
    tracePiece(ctx, piece, 0, 0);
    ctx.stroke();
    ctx.lineWidth = lineWidth;
    colors.forEach((color, i) => {
      ctx.strokeStyle = color;
      tracePiece(ctx, piece, i * pitch - half, pixel * 0.6);
      ctx.stroke();
    });
  }
}

interface Placed {
  x: number;
  numeral: Numeral;
}

const pick = <T>(random: Rand, values: readonly T[]) => values[Math.floor(random() * values.length)];

/** Chain numerals both ways from the row's middle, so a wider canvas only adds more of them. */
function fillRow(random: Rand, reach: number): Placed[] {
  const forward = createRandom(Math.floor(random() * 4294967296));
  const backward = createRandom(Math.floor(random() * 4294967296));
  const start = random() * 0.8 - 0.4;
  let level: Level = pick(random, LEVELS);
  const firstLevel = level;
  const placed: Placed[] = [];
  const step = (n: Numeral) => n.width + SPACE;
  for (let x = start; x < reach; ) {
    const numeral = pick(forward, NUMERALS.filter((n) => n.enter === level));
    placed.push({ x, numeral });
    x += step(numeral) + (numeral.leave ? 0 : 0.3);
    level = numeral.leave ?? pick(forward, LEVELS);
  }
  level = firstLevel;
  for (let x = start; x > -reach; ) {
    const numeral = pick(backward, NUMERALS.filter((n) => n.leave === level || (!n.leave && level !== 'middle')));
    x -= step(numeral) + (numeral.leave ? 0 : 0.3);
    placed.unshift({ x, numeral });
    level = numeral.enter;
  }
  return placed;
}

// scheme-mode: semantic — each row of numerals mixes two or three shuffled foregrounds
export const stripedNumeralLines: PatternGenerator = {
  name: 'striped-numeral-lines',
  displayName: 'Striped Numeral Lines',
  description:
    'Numbers drawn as one ribbon of parallel racing stripes that loops through each digit and runs on into the next, like retro seventies multi-line numerals',
  paramDefs,
  generate(ctx: Ctx, options: PatternOptions) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const numeralSize = getParam(options, paramDefs, 'numeralSize');
    const lineCount = Math.round(getParam(options, paramDefs, 'lineCount'));
    const lineGap = getParam(options, paramDefs, 'lineGap');
    const granularity = getParam(options, paramDefs, 'granularity');

    const random = forkRand(rand);
    const layoutSeed = Math.floor(random() * 4294967296);
    const tilt = (random() < 0.5 ? -1 : 1) * (0.07 + random() * 0.13);
    const shift = random();
    const unit = (Math.min(width, height) / granularity) * numeralSize;
    const reachX = (Math.hypot(width, height) / 2 / unit) * 1.05;

    // Tall, small and middle rows take turns, so the picture has three sizes.
    const rowHeights = [0.5, 0.17, 0.32];
    const rowGap = 0.13;
    const cycle = rowHeights.reduce((sum, h) => sum + h + rowGap, 0);
    const cycles = Math.ceil(reachX / cycle) + 1;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(tilt);
    ctx.scale(unit, unit);
    ctx.lineCap = 'butt';
    for (let c = -cycles; c <= cycles; c++) {
      let y = (c - shift) * cycle;
      rowHeights.forEach((size, r) => {
        const row = createRandom((layoutSeed + Math.imul(c * 3 + r, 0x9e3779b1)) >>> 0);
        const top = y;
        y += size + rowGap;
        if (top > reachX || y < -reachX) return;
        const band = 0.25;
        const pitch = band / (lineCount - 1 + (1 - lineGap));
        const first = Math.floor(row() * fgColors.length);
        const mainLines = 1 + Math.floor(row() * 2);
        const colors = Array.from({ length: lineCount }, (_, i) => {
          const group = i < mainLines ? 0 : i < lineCount - 1 ? 1 : 2;
          return fgColors[(first + group) % fgColors.length];
        });
        const ribbon: Ribbon = { colors, bg, pitch, lineWidth: pitch * (1 - lineGap) };
        ctx.save();
        ctx.translate(0, top);
        ctx.scale(size, size);
        const placed = fillRow(row, reachX / size + 1);
        const pixel = 1 / (unit * size);
        // Join neighbours into runs. A run ends where the ribbon stops.
        let run: Point[] = [];
        const flush = () => {
          if (run.length > 1) drawRibbon(ctx, run, ribbon, pixel);
          run = [];
        };
        for (const { x, numeral } of placed) {
          if (run.length === 0) run.push({ x: x - SPACE / 2, y: LEVEL_Y[numeral.enter] });
          if (numeral.branch) {
            const branch = numeral.branch.map(([px, py]) => ({ x: x + px, y: py }));
            drawRibbon(ctx, branch, ribbon, pixel);
          }
          run.push(...numeral.path.map(([px, py]) => ({ x: x + px, y: py })));
          if (numeral.leave) run.push({ x: x + numeral.width + SPACE / 2, y: LEVEL_Y[numeral.leave] });
          else flush();
        }
        flush();
        ctx.restore();
      });
    }
    ctx.restore();
  },
};
