import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  enterVisibleFrame,
  forkPlaces,
  hasWarmth,
  nearestHue,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stickWidth', label: 'Stick Width', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'heap', label: 'Sticks per Heap', min: 12, max: 36, step: 1, defaultValue: 26 },
  { type: 'slider', key: 'toys', label: 'Marbles, Dice and Jacks', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** Distance between two heaps, in shares of the canvas's short side. */
const PITCH = 0.96;
const ROW = PITCH * 0.866;
const MAT = 0.43;
const LENGTH = 0.84;
const WIDTH = 0.0175;
/** Where shadows fall, per unit of height */
const SUN: Dot = [0.62, 0.8];

interface Look {
  bg: string;
  ink: string;
  pale: string;
  metal: string;
  gold: string;
  brights: string[];
  /** Pixels per unit */
  unit: number;
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** A smooth closed line through the points. */
function traceBlob(ctx: Ctx, points: readonly Dot[]) {
  const n = points.length;
  ctx.moveTo(...points[0]);
  for (let i = 0; i < n; i++) {
    const [a, b, c, d] = [points[(i + n - 1) % n], points[i], points[(i + 1) % n], points[(i + 2) % n]];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  ctx.closePath();
}

/** A pen for things drawn about their own origin. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
  ) {}
  form(color: string, trace: (ctx: Ctx) => void, rim = 0.05) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(rim, 1.3 / pixel);
    ctx.strokeStyle = deep(look, color, 0.74);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    this.ctx.roundRect(x, y, w, h, r);
    this.ctx.fill();
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    this.ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
    this.ctx.fill();
  }
  facet(color: string, ...points: Dot[]) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const point of points) ctx.lineTo(...point);
    ctx.fill();
  }
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const point of points) ctx.lineTo(...point);
    ctx.stroke();
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceBlob(ctx, points), rim);
  }
  curve(color: string, width: number, a: Dot, b: Dot, c: Dot, d: Dot) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(...a);
    ctx.bezierCurveTo(...b, ...c, ...d);
    ctx.stroke();
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x, y, r, from, to);
    ctx.stroke();
  }
}

// ── Sticks ──────────────────────────────────────────────────────────────────

interface Stick {
  /** Middle */
  x: number;
  y: number;
  angle: number;
  length: number;
  color: string;
  band: string;
  second: string;
  /** Which set of rings it wears */
  kind: number;
  height: number;
}

function outlineOf(length: number, half: number): Dot[] {
  const [end, tip] = [length / 2, half * 6];
  return [[-end, 0], [-end + tip, -half], [end - tip, -half], [end, 0], [end - tip, half], [-end + tip, half]];
}

function traceStick(ctx: Ctx, { x, y, angle, length }: Stick, half: number, dx = 0, dy = 0) {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  outlineOf(length, half).forEach(([px, py], i) => {
    const [qx, qy] = [x + dx + px * cos - py * sin, y + dy + px * sin + py * cos];
    if (i === 0) ctx.moveTo(qx, qy);
    else ctx.lineTo(qx, qy);
  });
  ctx.closePath();
}

/** Rings from the tip inwards, as [from, to, 0 for the band and 1 for the second colour], in stick widths. */
const RINGS: readonly (readonly (readonly [number, number, 0 | 1])[])[] = [
  [[4.4, 7.2, 0], [8.4, 9.6, 0]],
  [[4.2, 5.6, 1], [6.8, 8.2, 0], [9.4, 10.8, 1]],
  [[2.9, 5, 0], [6.2, 11, 0]],
  [[4.4, 5.4, 0], [6.4, 7.4, 0], [8.4, 9.4, 0], [10.4, 11.4, 0]],
  [[2.9, 5.5, 0], [5.5, 7.5, 1], [8.7, 9.9, 0]],
];

function drawStick(ctx: Ctx, look: Look, stick: Stick, width: number, unit: number) {
  const { x, y, angle, length, color, band, second, kind } = stick;
  const half = width / 2;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  const shape = () => {
    ctx.beginPath();
    for (const point of outlineOf(length, half)) ctx.lineTo(...point);
    ctx.closePath();
  };
  shape();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = deep(look, color, 0.76);
  ctx.lineWidth = Math.max(width * 0.24, 1.3 / unit);
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
  const end = length / 2;
  // The light side turns with the stick, so it always looks up and to the left.
  const up = Math.cos(angle) * 0.8 - Math.sin(angle) * 0.62 > 0 ? -1 : 1;
  if (width * unit > 3) {
    for (const side of [-1, 1]) {
      ctx.fillStyle = band;
      ctx.beginPath();
      ctx.moveTo(side * end, 0);
      ctx.lineTo(side * (end - width * 3), -half);
      ctx.lineTo(side * (end - width * 3), half);
      ctx.fill();
      for (const [from, to, which] of RINGS[kind]) {
        ctx.fillStyle = which ? second : band;
        ctx.fillRect(side > 0 ? end - to * width : -end + from * width, -half, (to - from) * width, width);
      }
    }
    ctx.fillStyle = withAlpha(look.ink, 0.22);
    ctx.fillRect(-end + width * 3, up < 0 ? half * 0.3 : -half, length - width * 6, half * 0.7);
    ctx.fillStyle = withAlpha(look.pale, 0.62);
    ctx.fillRect(-end + width * 3.1, up < 0 ? -half * 0.62 : half * 0.26, length - width * 6.2, half * 0.36);
  }
  ctx.restore();
}

// ── Small toys about (0, 0), one unit across ────────────────────────────────

type Toy = (pen: Pen, color: string, second: string, roll: number) => void;

const marble: Toy = (pen, color, second, roll) => {
  const { ctx, look } = pen;
  pen.ball(light(look, color, 0.5), 0, 0, 0.5, 0.5, 0, 0.07);
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, 0.5, 0, TAU);
  ctx.clip();
  ctx.rotate(roll * TAU);
  for (const [tint, at, w] of [[color, -0.16, 0.3], [second, 0.1, 0.24], [look.pale, 0.02, 0.09]] as const) {
    ctx.fillStyle = tint;
    ctx.beginPath();
    ctx.moveTo(-0.46, 0.1);
    ctx.bezierCurveTo(-0.2, at - w * 1.4, 0.2, at + w * 0.4, 0.46, -0.1);
    ctx.bezierCurveTo(0.2, at + w * 1.9, -0.2, at + w * 0.4, -0.46, 0.1);
    ctx.fill();
  }
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, 0.5, 0, TAU);
  ctx.clip();
  ctx.fillStyle = withAlpha(look.ink, 0.22);
  ctx.beginPath();
  ctx.rect(-0.6, -0.6, 1.2, 1.2);
  ctx.ellipse(-0.08, -0.09, 0.47, 0.47, 0, 0, TAU);
  ctx.fill('evenodd');
  ctx.restore();
  pen.disc(look.pale, -0.19, -0.22, 0.11, 0.075, -0.7);
};

const PIPS: readonly (readonly Dot[])[] = [
  [[0, 0]],
  [[-0.24, -0.24], [0.24, 0.24]],
  [[-0.26, -0.26], [0, 0], [0.26, 0.26]],
  [[-0.24, -0.24], [0.24, 0.24], [-0.24, 0.24], [0.24, -0.24]],
  [[-0.26, -0.26], [0.26, 0.26], [-0.26, 0.26], [0.26, -0.26], [0, 0]],
  [[-0.24, -0.28], [-0.24, 0], [-0.24, 0.28], [0.24, -0.28], [0.24, 0], [0.24, 0.28]],
];

const die: Toy = (pen, color, _second, roll) => {
  const { ctx, look } = pen;
  const dot = contrastingColor(color, [look.pale, look.ink], 2.2);
  const s = 0.5;
  const [cx, cy] = [Math.cos(TAU / 12), Math.sin(TAU / 12)];
  const first = Math.floor(roll * 6);
  pen.poly(color, [[0, -s], [s * cx, -s * cy], [s * cx, s * cy], [0, s], [-s * cx, s * cy], [-s * cx, -s * cy]], 0.09);
  // Each face is a square, seen askew.
  const faces: readonly (readonly [Dot, Dot, Dot, number, number])[] = [
    [[0, -s / 2], [cx * s, -cy * s], [cx * s, cy * s], -0.32, first],
    [[-s * cx * 0.5, s * 0.25], [cx * s, cy * s], [0, s], 0, first + 2],
    [[s * cx * 0.5, s * 0.25], [cx * s, -cy * s], [0, s], 0.26, first + 4],
  ];
  for (const [[ox, oy], [ax, ay], [bx, by], tone, pips] of faces) {
    ctx.save();
    ctx.transform(ax, ay, bx, by, ox, oy);
    ctx.fillStyle = tone < 0 ? light(look, color, -tone) : deep(look, color, tone);
    ctx.beginPath();
    ctx.roundRect(-0.47, -0.47, 0.94, 0.94, 0.1);
    ctx.fill();
    ctx.fillStyle = dot;
    ctx.beginPath();
    for (const [x, y] of PIPS[pips % 6]) {
      ctx.moveTo(x + 0.105, y);
      ctx.arc(x, y, 0.105, 0, TAU);
    }
    ctx.fill();
    ctx.restore();
  }
};

/** Six-pointed throwing jack */
const jack: Toy = (pen, color, _second, roll) => {
  const { ctx, look } = pen;
  ctx.save();
  ctx.rotate(roll * TAU);
  const arms: readonly (readonly [Dot, boolean])[] = [[[0.44, 0.1], true], [[-0.18, 0.42], true], [[0.26, 0.33], false]];
  const dark = deep(look, color, 0.76);
  for (const [[x, y], knob] of arms) {
    pen.line(dark, 0.21, [-x, -y], [x, y]);
    if (knob) for (const side of [-1, 1]) pen.disc(dark, side * x, side * y, 0.165);
  }
  for (const [[x, y], knob] of arms) {
    pen.line(color, 0.11, [-x, -y], [x, y]);
    pen.line(light(look, color, 0.55), 0.035, [-x - 0.02, -y - 0.02], [x - 0.02, y - 0.02]);
    if (knob) {
      for (const side of [-1, 1]) {
        pen.disc(color, side * x, side * y, 0.115);
        pen.disc(light(look, color, 0.7), side * x - 0.035, side * y - 0.035, 0.04);
      }
    }
  }
  ctx.restore();
};

// ── A hand that lifts one stick. It pinches at (0, 0); the arm leaves to the right. ─

type Finger = readonly [width: number, ...points: Dot[]];
const FAR_FINGERS: readonly Finger[] = [
  [0.12, [0.72, -0.18], [0.6, -0.5], [0.42, -0.6]],
  [0.135, [0.62, -0.18], [0.47, -0.48], [0.26, -0.5]],
  [0.14, [0.54, -0.14], [0.34, -0.38], [0.13, -0.33]],
];
const THUMB: Finger = [0.155, [0.55, 0.16], [0.26, 0.2], [0.04, 0.055]];
const INDEX: Finger = [0.14, [0.47, -0.08], [0.22, -0.2], [0.035, -0.05]];
const PALM: readonly Dot[] = [[0.38, -0.08], [0.5, -0.24], [0.74, -0.26], [0.98, -0.15], [1.06, 0.04], [0.92, 0.2], [0.66, 0.26], [0.44, 0.17]];

function traceFinger(ctx: Ctx, [, a, b, c]: Finger) {
  ctx.moveTo(...a);
  ctx.quadraticCurveTo(b[0] + (a[0] - b[0]) * 0.1, b[1] + (a[1] - b[1]) * 0.1, (b[0] * 2 + c[0]) / 3, (b[1] * 2 + c[1]) / 3);
  ctx.lineTo(...c);
}

function handShape(ctx: Ctx, color: string, grow: number, fingers: readonly Finger[], palm: boolean) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  for (const finger of fingers) {
    ctx.lineWidth = finger[0] + grow;
    ctx.beginPath();
    traceFinger(ctx, finger);
    ctx.stroke();
  }
  if (!palm) return;
  ctx.beginPath();
  traceBlob(ctx, PALM);
  ctx.lineWidth = Math.max(grow, 0.001);
  ctx.stroke();
  ctx.fill();
  ctx.lineWidth = 0.27 + grow;
  ctx.beginPath();
  ctx.moveTo(0.9, 0.02);
  ctx.lineTo(1.5, 0.06);
  ctx.stroke();
}

function sleeve(pen: Pen, color: string, trim: string, reach: number) {
  const { ctx, look } = pen;
  pen.poly(color, [[1.32, -0.16], [2.1, -0.24], [reach, -0.34], [reach, 0.5], [2.1, 0.36], [1.3, 0.27]], 0.05);
  pen.facet(deep(look, color, 0.2), [1.4, 0.14], [2.1, 0.17], [reach, 0.22], [reach, 0.5], [2.1, 0.36], [1.3, 0.27]);
  ctx.save();
  ctx.beginPath();
  for (const point of [[1.32, -0.16], [2.1, -0.24], [reach, -0.34], [reach, 0.5], [2.1, 0.36], [1.3, 0.27]]) ctx.lineTo(point[0], point[1]);
  ctx.clip();
  for (let x = 1.75; x < reach; x += 0.42) pen.line(trim, 0.11, [x, -0.6], [x - 0.04, 0.8]);
  ctx.restore();
  pen.box(trim, 1.24, -0.2, 0.2, 0.51, 0.07, 0.05);
  for (const y of [-0.1, 0.03, 0.16]) pen.line(deep(look, trim, 0.25), 0.02, [1.28, y], [1.4, y]);
}

function drawHand(pen: Pen, skin: string, color: string, trim: string, reach: number, stick: () => void) {
  const { ctx, look } = pen;
  const dark = deep(look, skin, 0.72);
  const rim = Math.max(0.055, 2.6 / pen.pixel);
  handShape(ctx, dark, rim, [THUMB], false);
  handShape(ctx, skin, 0, [THUMB], false);
  stick();
  handShape(ctx, dark, rim, FAR_FINGERS, true);
  for (const finger of FAR_FINGERS) {
    handShape(ctx, dark, rim, [finger], false);
    handShape(ctx, lerpColor(skin, look.ink, 0.09), 0, [finger], false);
  }
  handShape(ctx, dark, rim, [INDEX], false);
  handShape(ctx, skin, 0, [INDEX], true);
  // Nails, knuckles, base of the thumb
  const nail = light(look, skin, 0.6);
  pen.disc(nail, 0.085, -0.105, 0.05, 0.032, -0.75);
  for (const [x, y, turn] of [[0.18, -0.36, 0.2], [0.31, -0.525, 0.1], [0.46, -0.6, 0.4]]) pen.disc(nail, x, y, 0.038, 0.024, turn);
  const line = lerpColor(skin, look.ink, 0.34);
  pen.curve(line, 0.024, [0.42, 0.12], [0.52, 0.1], [0.6, 0.14], [0.68, 0.06]);
  for (const [x, y] of [[0.5, -0.13], [0.6, -0.17], [0.7, -0.18]]) pen.curve(line, 0.02, [x, y], [x + 0.03, y + 0.01], [x + 0.04, y + 0.03], [x + 0.03, y + 0.06]);
  sleeve(pen, color, trim, reach);
}

// scheme-mode: semantic — sticks in all strong colours on round mats tinted from the background
export const pickUpSticksScatter: PatternGenerator = {
  name: 'pick-up-sticks-scatter',
  displayName: 'Pick-Up Sticks Scatter',
  description:
    'Heaps of thin painted sticks with ringed, sharp ends have fallen like a burst on round play mats, one over the other with real shadows, while a careful hand lifts one out and marbles, dice and jacks lie around. Spillikins, mikado, tabletop game.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stickWidth = getParam(options, paramDefs, 'stickWidth');
    const toys = getParam(options, paramDefs, 'toys');
    const granularity = getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
    const single = strong.length === 0 || (strong.length === 1 && fgColors.length === 1);
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const brights = single ? [0.1, 0.62, 0.36, 0.84].map((by) => lerpColor(ink, pale, night ? by * 0.8 + 0.2 : by)) : strong;
    const warm = hasWarmth(fgColors) && !single;
    const look: Look = {
      bg,
      ink,
      pale,
      metal: lerpColor(ink, pale, 0.7),
      gold: single ? brights[1] : nearestHue(brights, 45),
      brights,
      unit: 1,
    };
    const skins = warm ? ['#f0c4a2', '#c78a5f', '#8a573a', '#e2ab82'] : [0.88, 0.7, 0.78].map((by) => lerpColor(ink, pale, by));
    const place = forkPlaces(rand);
    const [shiftX, shiftY, plankRoll, firstColour, firstMat, firstToy] = rolls(place(0), 6);

    const { width: W, height: H } = enterVisibleFrame(ctx, options);
    const unit = Math.min(W, H) / granularity;
    look.unit = unit;
    // Small heaps get fewer sticks, so single sticks stay visible.
    const count = Math.round(getParam(options, paramDefs, 'heap') * Math.max(0.5, Math.min(1, unit / 340)));
    const [halfX, halfY] = [W / 2 / unit, H / 2 / unit];
    const [outX, outY] = [options.width / 2 / unit, options.height / 2 / unit];
    ctx.translate(W / 2, H / 2);
    ctx.scale(unit, unit);
    const visible = (x: number, y: number, r: number) => Math.abs(x) < outX + r && Math.abs(y) < outY + r;
    const width = Math.max(WIDTH * stickWidth, 1.7 / unit);
    const boxed = (x: number, y: number, size: number, turn: number, mirror: boolean, draw: (pen: Pen) => void) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(size, mirror ? -size : size);
      draw(new Pen(ctx, look, size * unit));
      ctx.restore();
    };

    // ── Floor boards
    const board = 0.17;
    for (let j = -Math.ceil(outY / board) - 1; j <= Math.ceil(outY / board); j++) {
      const [tone, seam] = rolls(place(1, j), 2);
      ctx.fillStyle = lerpColor(bg, night ? pale : ink, 0.015 + tone * 0.04);
      ctx.fillRect(-outX, (j + plankRoll) * board, outX * 2, board + 0.5 / unit);
      ctx.fillStyle = lerpColor(bg, ink, night ? 0.5 : 0.17);
      ctx.fillRect(-outX, (j + plankRoll) * board, outX * 2, Math.max(0.004, 0.8 / unit));
      for (let i = Math.floor(-outX / 1.3) - 1; i * 1.3 < outX; i++) ctx.fillRect((i + seam) * 1.3, (j + plankRoll) * board, Math.max(0.004, 0.8 / unit), board);
    }

    const [rows, cols] = [Math.ceil(outY / ROW) + 1, Math.ceil(outX / PITCH) + 1];
    const heaps: { gx: number; gy: number; x: number; y: number }[] = [];
    for (let gy = -rows; gy <= rows; gy++) {
      for (let gx = -cols; gx <= cols; gx++) {
        const [dx, dy] = rolls(place(2, gx, gy), 2);
        const x = (gx + (shiftX - 0.5) * 0.8 + mod(gy, 2) * 0.5) * PITCH + (dx - 0.5) * 0.05;
        const y = (gy + (shiftY - 0.5) * 0.5) * ROW + (dy - 0.5) * 0.05;
        if (visible(x, y, 0.75)) heaps.push({ gx, gy, x, y });
      }
    }

    // ── Round mats
    for (const { gx, gy, x, y } of heaps) {
      const dye = brights[mod(Math.floor(firstMat * 7) + gx * 2 + gy, brights.length)];
      const ring = (r: number, color: string) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.fill();
      };
      ctx.fillStyle = withAlpha(ink, night ? 0.4 : 0.16);
      ctx.beginPath();
      ctx.arc(x + 0.01, y + 0.014, MAT + 0.004, 0, TAU);
      ctx.fill();
      ring(MAT, lerpColor(bg, dye, night ? 0.6 : 0.72));
      ring(MAT - 0.022, lerpColor(bg, dye, night ? 0.18 : 0.16));
      ring(MAT - 0.05, lerpColor(bg, dye, night ? 0.34 : 0.38));
      ring(MAT - 0.058, lerpColor(bg, dye, night ? 0.24 : 0.24));
      ring(0.2, lerpColor(bg, dye, night ? 0.32 : 0.33));
    }

    // ── Toys in the gaps between three mats
    const kinds: readonly Toy[] = [marble, die, jack];
    const drawToy = (x: number, y: number, size: number, kind: number, stream: Rand) => {
      const [tint, tint2, roll] = rolls(stream, 3);
      if (!visible(x, y, size)) return;
      const color = kind === 2 && tint < 0.6 ? look.metal : pick(brights, tint2);
      ctx.fillStyle = withAlpha(ink, night ? 0.45 : 0.24);
      ctx.beginPath();
      ctx.ellipse(x + size * 0.2, y + size * 0.26, size * 0.47, size * 0.42, 0, 0, TAU);
      ctx.fill();
      boxed(x, y, size, 0, false, (pen) => kinds[kind](pen, color, pick(withoutColor(brights, color), tint), roll));
    };
    for (let gy = -rows; gy <= rows; gy++) {
      for (let gx = -cols; gx <= cols; gx++) {
        for (const [k, dy] of [ROW / 3, (ROW * 2) / 3].entries()) {
          const x = (gx + (shiftX - 0.5) * 0.8 + mod(gy, 2) * 0.5 + (k === 0 ? 0.5 : 0)) * PITCH;
          const y = (gy + (shiftY - 0.5) * 0.5) * ROW + dy;
          if (!visible(x, y, 0.2)) continue;
          const [turn, many] = rolls(place(3, gx, gy, k), 2);
          const members = 1 + Math.floor((0.3 + many * 0.7) * toys * 4.2);
          for (let n = 0; n < members; n++) {
            const angle = (turn + n / members) * TAU;
            const out = members === 1 ? 0 : 0.062;
            const kind = mod(Math.floor(firstToy * 3) + gx + gy * 2 + k + (n === 2 ? 1 : 0), 3);
            const size = [0.075, 0.09, 0.085][kind] * (0.85 + mod(n * 0.37 + turn, 1) * 0.3);
            drawToy(x + Math.cos(angle) * out, y + Math.sin(angle) * out, size, kind, place(4, gx, gy, k * 8 + n));
          }
        }
      }
    }

    // ── Heaps
    const lift = 0.0022;
    interface Lifted {
      x: number;
      y: number;
      way: number;
      stick: Stick;
      mirror: boolean;
      skin: number;
      colour: number;
    }
    const lifted: Lifted[] = [];
    let nearest: Lifted | undefined;
    let nearestGap = Infinity;
    for (const { gx, gy, x, y } of heaps) {
      const [a0, spread, lean, handRoll, mirror, skin, colour, slack] = rolls(place(5, gx, gy), 8);
      const paint = (roll: number): Pick<Stick, 'color' | 'band' | 'second'> => {
        const color = brights[mod(Math.floor(firstColour * 17) + Math.floor(roll * brights.length * 3), brights.length)];
        const band = contrastingColor(color, [pick(withoutColor([...brights, pale], color), mod(roll * 7.3, 1)), pale, ink], 1.5);
        return { color, band, second: contrastingColor(band, [pick(withoutColor(brights, band), mod(roll * 3.7, 1)), ink], 1.4) };
      };
      // Three main directions, and a few that go their own way
      const sticks: Stick[] = [];
      for (let n = 0; n < count; n++) {
        const [side, along, jitter, tint, kind, long, odd] = rolls(place(6, gx, gy, n), 7);
        const main = a0 * Math.PI + (n % 3) * (Math.PI / 3) * (0.86 + spread * 0.28);
        const angle = odd < 0.2 ? side * Math.PI + jitter : main + (jitter - 0.5) * 0.5;
        const off = (side - 0.5) * (side - 0.5) * Math.sign(side - 0.5) * 1.05;
        const slide = (along - 0.5) * 0.2;
        sticks.push({
          x: x - Math.sin(angle) * off + Math.cos(angle) * slide,
          y: y + Math.cos(angle) * off + Math.sin(angle) * slide,
          angle,
          length: LENGTH * (0.94 + long * 0.1),
          ...paint(tint),
          kind: Math.floor(kind * RINGS.length),
          height: n + 1,
        });
      }
      ctx.fillStyle = withAlpha(ink, night ? 0.42 : 0.2);
      for (const stick of sticks) {
        const drop = 0.006 + stick.height * lift * (26 / Math.max(12, count)) * 0.5;
        ctx.beginPath();
        traceStick(ctx, stick, width / 2, SUN[0] * drop, SUN[1] * drop);
        ctx.fill();
      }
      for (const stick of sticks) {
        ctx.fillStyle = withAlpha(ink, night ? 0.5 : 0.32);
        ctx.beginPath();
        traceStick(ctx, stick, width * 0.52, SUN[0] * width * 0.5, SUN[1] * width * 0.5);
        ctx.fill();
        drawStick(ctx, look, stick, width, unit);
      }

      // Players sit round the picture; a hand comes in from the nearest side.
      const gaps = [halfX - x, halfY - y, halfX + x, halfY + y];
      const roomy = gaps.filter((gap) => gap > 0.6);
      const side = gaps.indexOf(roomy.length > 0 ? Math.min(...roomy) : Math.max(...gaps));
      const inside = Math.abs(x) < halfX + 0.12 && Math.abs(y) < halfY + 0.12;
      if (!inside) continue;
      const way = side * (TAU / 4) + (lean - 0.5) * 0.7;
      const grip: Dot = [x + Math.cos(way) * (0.24 + slack * 0.06), y + Math.sin(way) * (0.24 + slack * 0.06)];
      const turn = way + (mirror < 0.5 ? 1 : -1) * (0.42 + slack * 0.3);
      const length = LENGTH;
      const one: Lifted = {
        x: grip[0],
        y: grip[1],
        way: way + (mirror < 0.5 ? -0.12 : 0.12),
        mirror: mirror < 0.5,
        skin,
        colour,
        stick: {
          x: grip[0] - Math.cos(turn) * length * 0.36,
          y: grip[1] - Math.sin(turn) * length * 0.36,
          angle: turn,
          length,
          ...paint(colour),
          kind: Math.floor(skin * RINGS.length),
          height: 0,
        },
      };
      const middle = Math.hypot(x, y);
      if (gaps[side] < 1.15 && handRoll < 0.5) lifted.push(one);
      if (middle < nearestGap) {
        nearestGap = middle;
        nearest = one;
      }
    }
    if (nearest && !lifted.some(({ x, y }) => Math.abs(x) < halfX * 0.8 && Math.abs(y) < halfY * 0.8)) lifted.push(nearest);

    for (const { x, y, way, stick, mirror, skin, colour } of lifted) {
      const size = 0.25;
      const reach = Math.max(3, (outX + outY + 1) / size);
      const color = brights[mod(Math.floor(colour * 23) + 1, brights.length)];
      const trim = contrastingColor(color, [pale, look.gold, ink], 1.4);
      const drop = 0.055;
      // Shadow of the raised stick and the hand
      ctx.fillStyle = withAlpha(ink, night ? 0.4 : 0.2);
      ctx.beginPath();
      traceStick(ctx, stick, width * 0.56, SUN[0] * drop, SUN[1] * drop);
      ctx.fill();
      ctx.save();
      ctx.globalAlpha = night ? 0.4 : 0.2;
      boxed(x + SUN[0] * drop, y + SUN[1] * drop, size, way, mirror, (pen) => {
        pen.ctx.beginPath();
        traceBlob(pen.ctx, [[0.1, 0.05], [0.24, -0.36], [0.5, -0.56], [0.8, -0.24], [1.3, -0.2], [2.1, -0.28], [reach, -0.36], [reach, 0.5], [2.1, 0.4], [1.3, 0.3], [0.5, 0.28]]);
        pen.ctx.fillStyle = ink;
        pen.ctx.fill();
      });
      ctx.restore();
      boxed(x, y, size, way, mirror, (pen) => {
        drawHand(pen, pick(skins, skin), color, trim, reach, () => {
          // Back to the picture's own axes for the stick between thumb and finger
          ctx.save();
          ctx.scale(1 / size, (mirror ? -1 : 1) / size);
          ctx.rotate(-way);
          ctx.translate(-x, -y);
          drawStick(ctx, look, stick, width * 1.08, unit);
          ctx.restore();
        });
      });
    }
    ctx.restore();
  },
};
