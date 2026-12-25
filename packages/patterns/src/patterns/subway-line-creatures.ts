import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  hslToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHex,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'creatureSize', label: 'Creature Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stations', label: 'Stations', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const modulo = (value: number, by: number) => ((value % by) + by) % by;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

// ── Shapes ──────────────────────────────────────────────────────────────────

function shape(ctx: Ctx, color: string | CanvasGradient, trace: () => void) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace();
  ctx.fill();
}

function disc(ctx: Ctx, color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
  shape(ctx, color, () => ctx.ellipse(x, y, rx, ry, turn, 0, TAU));
}

function box(ctx: Ctx, color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
  shape(ctx, color, () => ctx.roundRect(x, y, w, h, r));
}

function poly(ctx: Ctx, color: string | CanvasGradient, points: readonly Dot[]) {
  shape(ctx, color, () => points.forEach(([x, y]) => ctx.lineTo(x, y)));
}

function line(ctx: Ctx, color: string | CanvasGradient, width: number, trace: () => void, cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace();
  ctx.stroke();
}

function placed(ctx: Ctx, x: number, y: number, scale: number, draw: () => void, turn = 0, flip = 1) {
  ctx.save();
  ctx.translate(x, y);
  if (turn !== 0) ctx.rotate(turn);
  ctx.scale(scale * flip, scale);
  draw();
  ctx.restore();
}

// ── Railway lines: only steps of 45 degrees, written as compass moves ────────

const COMPASS: Record<string, Dot> = { n: [0, -1], ne: [1, -1], e: [1, 0], se: [1, 1], s: [0, 1], sw: [-1, 1], w: [-1, 0], nw: [-1, -1] };

/** '3,-4 s6 se1 e2' starts at (3, -4), goes 6 down, 1 down to the right and 2 to the right. */
function route(moves: string): Dot[] {
  const [start, ...steps] = moves.split(' ');
  const [x, y] = start.split(',').map(Number);
  const points: Dot[] = [[x, y]];
  for (const step of steps) {
    const [, way, by] = /^([nsew]+)([\d.]+)$/.exec(step)!;
    const [px, py] = points[points.length - 1];
    points.push([px + COMPASS[way][0] * Number(by), py + COMPASS[way][1] * Number(by)]);
  }
  return points;
}

/** The same way beside itself, `by` to the right of the direction of travel. */
function beside(points: readonly Dot[], by: number, closed: boolean): Dot[] {
  const n = closed ? points.length : points.length - 1;
  let sides = Array.from({ length: n }, (_, i) => {
    const [[ax, ay], [bx, by2]] = [points[i], points[(i + 1) % points.length]];
    const long = Math.hypot(bx - ax, by2 - ay) || 1;
    const [ux, uy] = [(bx - ax) / long, (by2 - ay) / long];
    return { x: ax - uy * by, y: ay + ux * by, ux, uy };
  });
  const meet = (p: (typeof sides)[number], q: (typeof sides)[number]): Dot => {
    const cross = p.ux * q.uy - p.uy * q.ux;
    if (Math.abs(cross) < 1e-6) return [q.x, q.y];
    const t = ((q.x - p.x) * q.uy - (q.y - p.y) * q.ux) / cross;
    return [p.x + p.ux * t, p.y + p.uy * t];
  };
  // A side that turned round has no room any more: its neighbours meet instead
  for (let round = 0; closed && round < 6 && sides.length > 4; round++) {
    const corners = sides.map((side, i) => meet(sides[(i + sides.length - 1) % sides.length], side));
    const kept = sides.filter((side, i) => {
      const [[ax, ay], [bx, by2]] = [corners[i], corners[(i + 1) % sides.length]];
      return (bx - ax) * side.ux + (by2 - ay) * side.uy > 1e-6;
    });
    if (kept.length === sides.length || kept.length < 3) break;
    sides = kept;
  }
  if (closed) return sides.map((side, i) => meet(sides[(i + sides.length - 1) % sides.length], side));
  const last = points[points.length - 1];
  const end = sides[sides.length - 1];
  return [[sides[0].x, sides[0].y], ...sides.slice(1).map((side, i) => meet(sides[i], side)), [last[0] - end.uy * by, last[1] + end.ux * by]];
}

/** Every corner becomes an arc, as wide as its two sides allow. */
function rounded(ctx: Ctx, points: readonly Dot[], radius: number, closed: boolean) {
  const n = points.length;
  const at = (i: number) => points[modulo(i, n)];
  if (closed) ctx.moveTo((at(-1)[0] + at(0)[0]) / 2, (at(-1)[1] + at(0)[1]) / 2);
  else ctx.moveTo(...at(0));
  for (let i = closed ? 0 : 1; i < (closed ? n : n - 1); i++) {
    const [[px, py], [x, y], [qx, qy]] = [at(i - 1), at(i), at(i + 1)];
    const [a, b] = [Math.hypot(px - x, py - y), Math.hypot(qx - x, qy - y)];
    if (a < 1e-6 || b < 1e-6) continue;
    const [ax, ay, bx, by] = [(px - x) / a, (py - y) / a, (qx - x) / b, (qy - y) / b];
    // Half of the angle by which the line turns here
    const half = (Math.PI - Math.acos(Math.max(-1, Math.min(1, ax * bx + ay * by)))) / 2;
    if (half < 0.01) continue;
    // Ears, fins and beaks keep their point
    const room = Math.min(radius * Math.tan(half) * (half > 1.1 ? 0.3 : 1), a / 2, b / 2);
    const pull = room * (1 - ((4 / 3) * Math.tan(half / 2)) / Math.tan(half));
    ctx.lineTo(x + ax * room, y + ay * room);
    ctx.bezierCurveTo(x + ax * pull, y + ay * pull, x + bx * pull, y + by * pull, x + bx * room, y + by * room);
  }
  if (closed) ctx.closePath();
  else ctx.lineTo(...at(n - 1));
}

interface Creature {
  /** Clockwise */
  outline: string;
  /** Lines inside or outside with the number of their colour */
  lines: readonly (readonly [number, string])[];
  eyes: readonly Dot[];
  /** Where the network joins: left, right, below, above */
  ports: readonly [Dot, Dot, Dot, Dot];
  fit?: number;
  /** A second area with the number of its colour */
  patch?: readonly [number, string];
}

const BIG: readonly Creature[] = [
  // Whale
  { outline: '-10,-6 se2 ne2 s3 se2 ne3 e6 se3 s3 sw2 w9 nw5 nw2 n3', lines: [[1, '8,1 w3 sw2 w7'], [2, '3,-4 n2 nw1.5 w1 sw1'], [2, '3,-4 n2 ne1.5 e1 se1'], [2, '-1,-1 se2 s1 sw1']], eyes: [[5, -1.4]], ports: [[-10, -4.5], [8, 0], [1, 4], [0, -4]] },
  // Fox
  { outline: '-11,1 ne4 e2 se3 e5 ne2 n5 se2 e2 ne2 s4 se3 w3 sw3 s4 w2 n3 w5 s3 w2 n3 nw1 sw2 w3 nw4', lines: [[2, '-7,-3 se1 sw1 se1 sw1 se1 sw1 se1 sw1'], [1, '5,-2 e2 se3']], eyes: [[8.2, -2.7]], ports: [[-11, 1], [14, 0], [7, 7], [0, 0]], fit: 1.06 },
  // Snail
  { outline: '-10,5 ne2 e12 ne2 n3 ne1 e2 se1 s3 sw4 w16', lines: [[0, '7,-3 n3'], [0, '9,-3 n2 ne1'], [1, '-4,-7 e4 se3 s4 sw3 w4 nw3 n4 ne3 e0.5'], [2, '3,-1 sw2 w4 nw2 n2 ne2 e2 se2 s1 sw1 w2 nw1 n1 e2']], eyes: [[7, -6], [10, -6]], ports: [[-10, 5], [10, -1], [-2, 5], [-2, -7]], patch: [2, '-4,-7 e4 se3 s4 sw3 w4 nw3 n4'] },
  // Heron
  { outline: '-8,3 ne4 e3 ne2 n5 ne1 e2 se1 s1 sw1 w1 s6 sw3 w8', lines: [[3, '-1,3 s6 e2'], [3, '-4,3 s2 se2'], [2, '5,-7.5 e6'], [1, '2,-9 w2 nw1'], [1, '1,-1 sw2 w3 sw1.5']], eyes: [[3.4, -7.6]], ports: [[-8, 3], [11, -7.5], [-1, 9], [3, -9]], fit: 1.14 },
  // Cat
  { outline: '-1,-9 se2 e2 ne2 s5 sw1 s8 w8 nw2 n3 ne5 n4', lines: [[1, '-4,5 w4 nw2 n4 ne2 e1'], [2, '1,5 n4 ne3'], [3, '5,-5 e2.2'], [3, '4.8,-4 e2.2'], [3, '-1,-5 w2.2'], [3, '-1.4,-4 w2']], eyes: [[0.8, -5.6], [3.4, -5.6]], ports: [[-10, 1], [4, 2], [0, 5], [2, -7]], fit: 1.1 },
  // Elephant
  { outline: '-8,-2 ne3 e8 ne1 e4 se2 s6 se1 e2 s2 w3 nw2 n3 sw1 s6 w3 n4 w8 s4 w3 n4 nw1 n4', lines: [[1, '3,-4 e2 se1 s2 sw2 nw2 n2 ne1 e0.4'], [2, '-8,-1 sw2 s2'], [2, '8,0 nw0.6 n1.4']], eyes: [[8, -2.8]], ports: [[-10, 3], [13, 4], [5.5, 7], [-1, -5]] },
  // Rabbit
  { outline: '-6,1 ne3 e2 ne2 n5 ne1 se1 s4 ne3 e1 s1 sw2 e1 se2 s1 sw3 s3 se1 w10 nw2 n2', lines: [[1, '-2,5 n2 ne2 e1 se1 s3'], [2, '8,-2 e2'], [2, '7,-1.3 e2.4']], eyes: [[5.6, -3], [-6.3, 2.4]], ports: [[-6, 2.4], [8, -2.6], [1, 5], [2, -10]], fit: 1.08 },
  // Turtle
  { outline: '-7,1 ne5 e4 se5 ne2 e2 se1 s1 sw2 w3 s2 w3 n2 w7 s2 w3 n2 w3 ne2', lines: [[1, '-7,1 e14'], [2, '-2,-3 e4 se1.5 sw1.5 w4 nw1.5 ne1.5'], [2, '-3.5,-1.5 w0.9'], [2, '3.5,-1.5 e0.9'], [2, '-2,0 s1'], [2, '2,0 s1']], eyes: [[10, 0.5]], ports: [[-9, 3], [12, 0.5], [5.5, 5], [0, -4]], fit: 1.05, patch: [2, '-7,1 ne5 e4 se5'] },
  // Octopus
  { outline: '-4,-1 n3 ne3 e2 se3 s3 sw1 w6 nw1', lines: [[1, '-3.4,-0.5 sw2 w2 nw1 n2'], [2, '-2.4,0 s1 sw3 w3'], [0, '-1,0 s4 sw2 w1 nw1'], [0, '1,0 s4 se2 e1 ne1'], [2, '2.4,0 s1 se3 e3'], [1, '3.4,-0.5 se2 e2 ne1 n2']], eyes: [[-1.6, -3], [1.6, -3]], ports: [[-8.4, 4], [8.4, 4], [1, 4], [0, -7]], fit: 1.05 },
  // Long-necked dinosaur
  { outline: '-13,3 e3 ne5 e6 ne5 e4 se1 s1 w3 sw5 s6 w2 n3 w5 s3 w2 n3 w1 sw2 w2 nw2', lines: [[1, '-10,3 e1 ne4 e5 ne5 e1'], [2, '-5,0.4 e4 se1 e2']], eyes: [[9, -6]], ports: [[-13, 3], [11, -5.5], [2, 6], [-3, -2]] },
  // Owl
  { outline: '-4,-7 se2 e4 ne2 s11 sw3 w2 nw3 n11', lines: [[1, '-4,0 se1.5 s2.5 sw1.5'], [1, '4,0 sw1.5 s2.5 se1.5'], [2, '-1,2.2 se1 ne1'], [2, '-1,4 se1 ne1'], [3, '0,-1.4 s1']], eyes: [[-1.8, -2.9], [1.8, -2.9]], ports: [[-4, 1], [4, 1], [0, 7], [0, -5]], fit: 1.12 },
];

const SMALL: readonly Creature[] = [
  // Fish
  { outline: '-6,-3 se2 ne2 e3 se3 sw3 w3 nw2 sw2 n6', lines: [[1, '-1,-3 s6']], eyes: [[1.4, -0.6]], ports: [[-6, 0], [4, 0], [0, 3], [0, -3]] },
  // Butterfly
  { outline: '0,-2 ne3 e2 se1 s2 sw2 se1 s2 sw1 w1 nw3 sw3 w1 nw1 n2 ne1 nw2 n2 ne1 e2 se3', lines: [[3, '0,-3 s5.4'], [3, '0,-3 nw2'], [3, '0,-3 ne2']], eyes: [[4, -3.2], [-4, -3.2]], ports: [[-6, -3], [6, -3], [0, 2.4], [0, -3]] },
  // Duck
  { outline: '-6,-2 se1 e4 ne1 n1 ne1 e2 se1 s1 sw1 s2 sw2 w4 nw3 n2', lines: [[1, '1,0 sw1 w2 nw1'], [2, '4,-2.4 e1.6']], eyes: [[2, -2.6]], ports: [[-6, -1], [3, 0], [-1, 3], [2, -4]] },
  // Crab
  { outline: '-3,-1 ne2 e2 se2 s1 sw2 w2 nw2 n1', lines: [[0, '3,-1 e1 ne1 n2 nw0.8'], [0, '5,-3 ne0.9'], [0, '-3,-1 w1 nw1 n2 ne0.8'], [0, '-5,-3 nw0.9'], [1, '2,1 e1.6 se1'], [1, '-2,1 w1.6 sw1'], [1, '1.2,2 se1.4'], [1, '-1.2,2 sw1.4']], eyes: [[-0.9, -1.2], [0.9, -1.2]], ports: [[-3, 0], [3, 0], [0, 2], [0, -3]] },
  // Mouse
  { outline: '-4,3 n2 ne3 e3 se4 sw1 w9', lines: [[1, '-4,2 w2 nw2 w1'], [2, '-0.6,-2 s1.6 se1 e0.4']], eyes: [[2.6, -0.1]], ports: [[-9, 0], [6, 2], [0, 3], [1, -2]] },
];

const SHAPES = [BIG, SMALL].map((list) => list.map((creature) => {
  const outline = route(creature.outline).slice(0, -1);
  const lines = creature.lines.map(([color, moves]) => ({ color, points: route(moves) }));
  const patch = creature.patch && { color: creature.patch[0], points: route(creature.patch[1]) };
  const all = [outline, ...lines.map(({ points }) => points)].flat();
  const [xs, ys] = [all.map(([x]) => x), all.map(([, y]) => y)];
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return { ...creature, outline, lines, patch, middle: [(left + right) / 2, (top + bottom) / 2] as Dot, wide: right - left, high: bottom - top };
}));

// ── Layout in grid steps ────────────────────────────────────────────────────

const ROW = 20;
const BIG_CELL = 25;
const SMALL_CELL = 14;
const PERIOD = BIG_CELL + SMALL_CELL;
/** Grid steps on the short side of the picture */
const STEPS = 43;

// scheme-mode: semantic — the palest and the darkest colour make paper and ink, a blue is the river, a green the parks, all others are lines
export const subwayLineCreatures: PatternGenerator = {
  name: 'subway-line-creatures',
  displayName: 'Subway Line Creatures',
  description:
    'City railway maps whose coloured lines form animals: a whale, a fox, a snail, a heron, an elephant and more, with station rings, change points, a river, parks and tiny trains. Metro, transit, network.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const creatureSize = getParam(options, paramDefs, 'creatureSize');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const stations = getParam(options, paramDefs, 'stations');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.min(width, height) / granularity / STEPS;
    const place = forkPlaces(rand);
    const scene = rolls(place(90), 8);
    const inPicture = pictureTest({ width, height }, { unit });

    // ── Colours ──
    const light = (color: string) => contrastRatio(color, '#000000');
    const byLight = [bg, ...fgColors].sort((p, q) => light(q) - light(p));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = byLight.filter((color) => color !== pale && color !== ink);
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const colors = found.length > 0 ? found : (night ? [0.95, 0.72, 0.5] : [0.05, 0.3, 0.52]).map((t) => lerpColor(ink, pale, t));
    /** The palette's hue as clear as a printed map needs it. */
    const fresh = (color: string, lightness: number) => {
      const { h, s: sat } = rgbToHsl(...hexToRgb(color));
      return rgbToHex(...hslToRgb(h, sat < 8 ? sat : mix(sat, 45, 0.6), lightness));
    };
    const blue = nearestHue(colors, 215);
    const green = nearestHue(colors, 130);
    const paper = night ? lerpColor(ink, blue, 0.07) : lerpColor(pale, bg, 0.3);
    const plain = found.length === 0;
    const ring = night ? pale : ink;
    const core = night ? ink : pale;
    const water = plain ? lerpColor(paper, ring, night ? 0.2 : 0.24) : fresh(blue, night ? 27 : 80);
    const meadow = plain ? lerpColor(paper, ring, night ? 0.12 : 0.15) : lerpColor(fresh(green, night ? 24 : 78), paper, night ? 0.35 : 0.4);
    const clear = colors.filter((color) => contrastRatio(color, paper) >= 1.55);
    const tones = clear.length > 0 ? clear : [contrastingColor(paper, [ink, pale], 1.5)];
    const tone = (index: number) => tones[modulo(Math.floor(index), tones.length)];

    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const px = 1 / unit;
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const wide = Math.max(0.6 * lineWidth, px * 1.1);
    const pitch = wide * 1.02 + 0.1;
    const track = (color: string, points: readonly Dot[], closed = false, radius = 1.5, w = wide) => line(ctx, color, w, () => rounded(ctx, points, radius, closed), closed ? 'butt' : 'round');
    const station = (x: number, y: number, size = 1) => { disc(ctx, ring, x, y, wide * 0.78 * size); disc(ctx, core, x, y, wide * 0.78 * size - Math.max(0.15 * Math.sqrt(size), px * 0.7)); };
    const change = (x: number, y: number, size = 1) => { disc(ctx, paper, x, y, wide * 1.42 * size); disc(ctx, ring, x, y, wide * 1.24 * size); disc(ctx, core, x, y, wide * 0.84 * size); };

    const [offX, offY] = [(scene[0] - 0.5) * PERIOD, (scene[1] - 0.5) * ROW * 0.5 + ROW / 2];
    const rowsFrom = Math.floor((-halfH - offY) / ROW) - 1;
    const rowsTo = Math.ceil((halfH - offY) / ROW) + 1;
    const shift = (row: number) => offX + modulo(row, 2) * PERIOD * 0.5 + (place(1, row)() - 0.5) * 5;
    const colsOf = (row: number) => [Math.floor((-halfW - shift(row)) / PERIOD) - 1, Math.ceil((halfW - shift(row)) / PERIOD) + 1];

    // Map squares
    line(ctx, withAlpha(ring, 0.055), Math.max(0.07, px * 0.6), () => {
      const cell = 6;
      for (let x = Math.ceil(-halfW / cell); x * cell <= halfW; x++) { ctx.moveTo(x * cell, -halfH); ctx.lineTo(x * cell, halfH); }
      for (let y = Math.ceil(-halfH / cell); y * cell <= halfH; y++) { ctx.moveTo(-halfW, y * cell); ctx.lineTo(halfW, y * cell); }
    }, 'butt');

    // ── Parks and the river ──
    const tree = (x: number, y: number, r: number, roll: number) => { disc(ctx, lerpColor(meadow, plain ? ring : green, roll < 0.5 ? 0.5 : 0.75), x, y, r); disc(ctx, lerpColor(meadow, plain ? ring : green, 0.3), x - r * 0.25, y - r * 0.3, r * 0.45); };
    for (let row = rowsFrom; row <= rowsTo; row++) {
      const [from, to] = colsOf(row);
      for (let col = from; col <= to; col++) {
        const own = rolls(place(2, row, col), 24);
        const x = col * PERIOD + shift(row) + BIG_CELL / 2 + SMALL_CELL / 2 + (own[0] - 0.5) * 3;
        const y = row * ROW + offY + (own[1] < 0.5 ? -4 : 4);
        if (!inPicture(x, y, 13)) continue;
        const [a, b] = [5 + Math.floor(own[2] * 3), 4 + Math.floor(own[3] * 2.5)];
        const cut = 2;
        const patch: Dot[] = [[x - a + cut, y - b], [x + a - cut, y - b], [x + a, y - b + cut], [x + a, y + b - cut], [x + a - cut, y + b], [x - a + cut + 2, y + b], [x - a, y + b - cut - 2], [x - a, y - b + cut]];
        shape(ctx, meadow, () => rounded(ctx, patch, 1.6, true));
        for (let k = 0; k < 10; k++) tree(x + (((k % 5) + 0.5 + (own[4 + k] - 0.5) * 0.7) / 5 - 0.5) * (a * 2 - 1.5), y + ((Math.floor(k / 5) + 0.5 + (own[14 + k] - 0.5) * 0.75) / 2 - 0.5) * (b * 2 - 1), 0.5 + own[(5 + k) % 20] * 0.55, own[(7 + k) % 20]);
      }
    }
    const RIVERS = PERIOD * 1.7;
    for (let m = Math.floor(-halfW / RIVERS) - 1; m <= Math.ceil(halfW / RIVERS) + 1; m++) {
      const at = (row: number) => m * RIVERS + scene[2] * RIVERS + (place(3, m, row)() - 0.5) * 20;
      const course: Dot[] = [];
      for (let row = rowsFrom - 1; row <= rowsTo + 1; row++) {
        const [x, next, y] = [at(row), at(row + 1), row * ROW + offY];
        const bend = Math.min(Math.abs(next - x), ROW * 0.75);
        course.push([x, y], [x, y + (ROW - bend) / 2], [x + Math.sign(next - x) * bend, y + (ROW + bend) / 2]);
        if (Math.abs(next - x) > bend) course.push([next, y + (ROW + bend) / 2]);
      }
      track(lerpColor(water, ring, 0.1), course, false, 4, 5.3);
      track(water, course, false, 4, 4.7);
      const foam = lerpColor(water, night ? pale : '#ffffff', night ? 0.25 : 0.6);
      for (let row = rowsFrom - 1; row <= rowsTo; row++) for (let k = 0; k < 9; k++) {
        const [t, side] = rolls(place(10, m, row, k), 2);
        const y = (k + t * 0.6) / 9;
        const [x0, x1] = [at(row), at(row + 1)];
        const bend = Math.min(Math.abs(x1 - x0), ROW * 0.75);
        const [x, gy] = [x0 + Math.sign(x1 - x0) * Math.max(0, Math.min(bend, (y - 0.5) * ROW + bend / 2)) + (side - 0.5) * 2.4, (row + y) * ROW + offY];
        if (inPicture(x, gy, 2)) line(ctx, foam, 0.24, () => { ctx.moveTo(x - 0.9, gy); ctx.quadraticCurveTo(x - 0.45, gy - 0.55, x, gy); ctx.quadraticCurveTo(x + 0.45, gy + 0.55, x + 0.9, gy); });
      }
      // Boats
      for (let row = rowsFrom; row <= rowsTo; row++) {
        const [x, y, way] = [at(row), row * ROW + offY, place(4, m, row)()];
        if (!inPicture(x, y, 3)) continue;
        placed(ctx, x, y + 1, 1, () => {
          shape(ctx, ring, () => { ctx.moveTo(-1.5, -0.1); ctx.lineTo(1.5, -0.1); ctx.quadraticCurveTo(1.1, 0.8, 0.8, 0.8); ctx.lineTo(-0.9, 0.8); });
          poly(ctx, tone(way * 9), [[0.1, -0.35], [0.1, -2.4], [1.4, -0.35]]);
          poly(ctx, core, [[-0.15, -0.35], [-0.15, -1.9], [-1.1, -0.35]]);
        }, 0, way < 0.5 ? 1 : -1);
      }
    }

    // ── Where every creature is and how it is coloured ──
    interface Spot { x: number; y: number; scale: number; flip: number; shape: (typeof SHAPES)[number][number]; hues: string[]; big: boolean; own: number[]; }
    const startBig = Math.floor(scene[3] * SHAPES[0].length);
    const startSmall = Math.floor(scene[4] * SHAPES[1].length);
    const spots = new Map<string, Spot>();
    const spotAt = (row: number, slot: number): Spot => {
      const key = `${row}/${slot}`;
      const known = spots.get(key);
      if (known) return known;
      const col = Math.floor(slot / 2);
      const big = modulo(slot, 2) === 0;
      const own = rolls(place(5, row, slot), 10);
      const list = SHAPES[big ? 0 : 1];
      const chosen = list[modulo(big ? col * 3 + row + startBig : col * 2 + row + startSmall, list.length)];
      const [boxW, boxH] = big ? [20.5, 14.2] : [8.6, 6.4];
      const scale = Math.min(boxW / chosen.wide, boxH / chosen.high, 1.2) * (chosen.fit ?? 1) * creatureSize;
      const first = Math.floor(own[1] * 0.99 + 0) + col * 2 + row * 3 + Math.floor(scene[5] * 7) + (big ? 0 : 1);
      const hues = [0, 1, 2].map((k) => tone(first + k * (tones.length > 4 ? 2 : 1)));
      hues.push(ring);
      const x = col * PERIOD + shift(row) + (big ? 0 : BIG_CELL / 2 + SMALL_CELL / 2 + (own[2] - 0.5) * 1.5);
      const y = row * ROW + offY + (big ? (own[3] - 0.5) * 1.6 : (own[3] < 0.5 ? -1 : 1) * mix(2.6, 4.4, own[4]));
      const spot = { x, y, scale, flip: own[5] < 0.5 ? 1 : -1, shape: chosen, hues, big, own };
      spots.set(key, spot);
      return spot;
    };
    const port = (spot: Spot, which: number): Dot => {
      const [px2, py] = spot.shape.ports[which < 2 && spot.flip < 0 ? 1 - which : which];
      return [spot.x + (px2 - spot.shape.middle[0]) * spot.scale * spot.flip, spot.y + (py - spot.shape.middle[1]) * spot.scale];
    };

    /** Trains and small stations on a long straight piece. */
    const train = (x: number, y: number, angle: number, color: string) => placed(ctx, x, y, 1, () => {
      const [long, high] = [2.1, Math.max(1.15, wide * 1.7)];
      for (let k = -1; k <= 1; k++) {
        box(ctx, ring, k * (long + 0.18) - long / 2 - 0.16, -high / 2 - 0.16, long + 0.32, high + 0.32, k === 1 ? [0.3, 0.75, 0.75, 0.3] : 0.3);
        box(ctx, color, k * (long + 0.18) - long / 2, -high / 2, long, high, k === 1 ? [0.2, 0.6, 0.6, 0.2] : 0.2);
        for (const wx of [-0.62, 0.02]) box(ctx, core, k * (long + 0.18) + wx, -high * 0.27, 0.44, high * 0.54, 0.1);
      }
      box(ctx, core, long * 1.5 - 0.3, -high * 0.3, 0.26, high * 0.6, 0.08);
    }, angle);

    // ── Trunk lines between the rows ──
    const trains: { x: number; y: number; draw: () => void }[] = [];
    const crowded: Dot[] = [];
    const changes: (() => void)[] = [];
    const LANE = 13;
    const trunkOf = (row: number) => {
      const own = rolls(place(6, row), 6);
      const count = own[0] < 0.4 ? 2 : 3;
      const level = (k: number) => row * ROW + offY + ROW / 2 + (Math.floor(place(7, row, k)() * 3) - 1) * 1.1;
      const at = (x: number) => {
        const k = Math.floor((x - own[1] * LANE) / LANE);
        const [left, a, b] = [k * LANE + own[1] * LANE, level(k), level(k + 1)];
        const turn = left + LANE * 0.5;
        return x < turn ? a : x < turn + Math.abs(b - a) ? a + Math.sign(b - a) * (x - turn) : b;
      };
      return { count, level, at, own };
    };
    for (let row = rowsFrom; row <= rowsTo; row++) {
      const { count, level, own } = trunkOf(row);
      const points: Dot[] = [];
      const first = Math.floor((-halfW - own[1] * LANE) / LANE) - 2;
      const last = Math.ceil((halfW - own[1] * LANE) / LANE) + 1;
      if (Math.abs(row * ROW + offY + ROW / 2) > halfH + 5) continue;
      for (let k = first; k <= last; k++) {
        const [turn, a, b] = [k * LANE + own[1] * LANE + LANE * 0.5, level(k), level(k + 1)];
        if (k === first) points.push([turn - LANE, a]);
        if (a !== b) points.push([turn, a], [turn + Math.abs(b - a), b]);
        const roll = rolls(place(8, row, k), 4);
        const lane = Math.floor(roll[1] * count);
        const [tx, ty] = [turn - LANE * 0.28, a + (lane - (count - 1) / 2) * pitch];
        const color = tone(Math.floor(own[2] * 7) + lane * 2);
        if (roll[0] < 0.5) trains.push({ x: tx, y: ty, draw: () => train(tx, ty, roll[2] < 0.5 ? 0 : Math.PI, color) });
        else if (roll[0] < 0.5 + stations * 0.45) changes.push(() => { for (const step of [-2.2, 0, 2.2]) if (roll[3] > 0.4 || step === 0) station(tx + step, ty, 0.86); });
      }
      points.push([last * LANE + own[1] * LANE + LANE, level(last + 1)]);
      for (let k = 0; k < count; k++) track(tone(Math.floor(own[2] * 7) + k * 2), beside(points, (k - (count - 1) / 2) * pitch, false), false, 1.8);
    }

    // ── Lines from creature to creature ──
    for (let row = rowsFrom; row <= rowsTo; row++) {
      const [from, to] = colsOf(row);
      const [above, below] = [trunkOf(row - 1), trunkOf(row)];
      for (let slot = from * 2 - 1; slot <= to * 2 + 1; slot++) {
        const [spot, next] = [spotAt(row, slot), spotAt(row, slot + 1)];
        if (!inPicture(spot.x + 10, spot.y, 34)) continue;
        const [[ax, ay], [bx, by]] = [port(spot, 1), port(next, 0)];
        const [middle, bend] = [mix(ax, bx, 0.5), Math.min(1.6, Math.abs(by - ay) / 2)];
        const down = Math.sign(by - ay);
        const way: Dot[] = Math.abs(by - ay) < 0.05 ? [[ax, ay], [bx, by]]
          : bx - ax > Math.abs(by - ay) + 1 ? [[ax, ay], [middle - Math.abs(by - ay) / 2, ay], [middle + Math.abs(by - ay) / 2, by], [bx, by]]
          : [[ax, ay], [middle - bend, ay], [middle, ay + down * bend], [middle, by - down * bend], [middle + bend, by], [bx, by]];
        const big = spot.big ? spot : next;
        for (const side of [-0.5, 0.5]) track(big.hues[side < 0 ? 0 : 1], beside(way, side * pitch, false), false, 1.4);
        changes.push(() => { change(ax, ay); change(bx, by); if (Math.abs(by - ay) > 5 && bx - ax <= Math.abs(by - ay) + 1) station(middle, mix(ay, by, 0.5), 1.15); });
        // Down and up to the trunk lines
        const [dx, dy] = port(spot, 2);
        const deep = below.at(dx);
        if (spot.big || spot.y > row * ROW + offY) { crowded.push([dx, deep]); track(spot.hues[1], [[dx, dy], [dx, deep]]); changes.push(() => { change(dx, dy, 0.86); change(dx, deep, 1.12); }); }
        const [ux, uy] = port(spot, 3);
        const high = above.at(ux);
        if (spot.big ? spot.own[6] < 0.6 : spot.y < row * ROW + offY) { crowded.push([ux, high]); track(spot.hues[spot.big ? 2 : 0], [[ux, uy], [ux, high]]); changes.push(() => { change(ux, uy, 0.86); change(ux, high, 1.12); }); }
      }
    }

    // ── The creatures ──
    const drawCreature = (spot: Spot) => {
      const { shape: body, scale, hues, own } = spot;
      const local = (points: readonly Dot[]): Dot[] => points.map(([x, y]) => [(x - body.middle[0]) * scale, (y - body.middle[1]) * scale]);
      const outline = local(body.outline);
      const zone = lerpColor(paper, hues[0], night ? 0.34 : 0.34);
      shape(ctx, paper, () => rounded(ctx, beside(outline, -wide * 0.95, true), 1.8, true));
      shape(ctx, zone, () => rounded(ctx, outline, 1.5, true));
      if (spot.big) shape(ctx, lerpColor(paper, hues[0], night ? 0.22 : 0.2), () => rounded(ctx, beside(outline, pitch * 2.6, true), 0.8, true));
      if (body.patch) for (const [by, t] of [[0, 0.42], [pitch * 1.6, 0.28]] as const) shape(ctx, lerpColor(paper, hues[body.patch.color], t), () => rounded(ctx, beside(local(body.patch!.points), by, true), 1.4, true));
      if (spot.big) track(hues[1], beside(outline, pitch, true), true, 0.9);
      for (const { color, points } of body.lines) track(hues[color], local(points), false, 1.2, color === 3 ? wide * 0.8 : wide);
      track(hues[0], outline, true, 1.5);
      // Stations sit in the middle of the longer stretches
      const seat = place(9, Math.round(own[0] * 1e6));
      outline.forEach(([x, y], i) => {
        const [nx, ny] = outline[(i + 1) % outline.length];
        const long = Math.hypot(nx - x, ny - y);
        const roll = seat();
        if (long < (spot.big ? 1.7 : 2.4) || roll > stations) return;
        const count = Math.max(1, Math.floor(long / 3));
        for (let k = 0; k < count; k++) station(mix(x, nx, (k + 0.5) / count), mix(y, ny, (k + 0.5) / count), spot.big ? 1 : 0.85);
      });
      for (const { color, points } of body.lines) {
        const [x, y] = local(points)[points.length - 1];
        if (color !== 3 && points.length > 2) station(x, y, 0.95);
      }
      for (const [x, y] of local(body.eyes)) {
        const r = spot.big ? 1.25 * Math.min(1.15, scale * 1.05) : 0.85;
        disc(ctx, ring, x, y, r);
        disc(ctx, core, x, y, r * 0.74);
        disc(ctx, ring, x + r * 0.12, y, r * 0.4);
        disc(ctx, core, x + r * 0.26, y - r * 0.15, r * 0.13);
      }
    };
    for (let row = rowsFrom; row <= rowsTo; row++) {
      const [from, to] = colsOf(row);
      for (let slot = from * 2 - 1; slot <= to * 2 + 2; slot++) {
        const spot = spotAt(row, slot);
        if (inPicture(spot.x, spot.y, spot.big ? 15 : 8)) placed(ctx, spot.x, spot.y, 1, () => drawCreature(spot), 0, spot.flip);
      }
    }
    changes.forEach((draw) => draw());
    // A train never covers a change point
    for (const { x, y, draw } of trains) if (!crowded.some(([cx, cy]) => Math.abs(cy - y) < 3 && Math.abs(cx - x) < 4.6)) draw();
    ctx.restore();
  },
};
