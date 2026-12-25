import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  hasWarmth,
  nearestHue,
  pictureTest,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'treeSize', label: 'Tree Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'levels', label: 'Levels of Branches', min: 3, max: 6, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'houses', label: 'Houses', min: 0.45, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const lightness = (color: string) => contrastRatio(color, '#000000');

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
  /** Natural skin tones fit the palette */
  warm: boolean;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = new Set(fgColors).size === 1 || strong.length === 0;
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.5, 0.2, 0.68]) : strong,
    single,
    night: contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000'),
    warm,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86'] : tones([0.9, 0.66, 0.78]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.03,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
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
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const point of points) ctx.lineTo(...point);
    ctx.stroke();
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x, y, r, from, to);
    ctx.stroke();
  }
  clip(trace: (ctx: Ctx) => void, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

// ── People, one unit tall when upright. Their feet stand at (0, 0). ─────────

/** Joint of a two-part limb that reaches from `a` to `b`. `side` says to which side it bends. */
function joint(a: Dot, b: Dot, first: number, second: number, side: number): { joint: Dot; end: Dot } {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const real = Math.hypot(dx, dy) || 0.001;
  const far = Math.min(real, (first + second) * 0.995);
  const [ux, uy] = [dx / real, dy / real];
  const along = (first * first - second * second + far * far) / (2 * far);
  const out = Math.sqrt(Math.max(0, first * first - along * along)) * side;
  return { joint: [a[0] + ux * along - uy * out, a[1] + uy * along + ux * out], end: [a[0] + ux * far, a[1] + uy * far] };
}

/** Two circles and the skin around them */
function traceCapsule(ctx: Ctx, a: Dot, ra: number, b: Dot, rb: number) {
  const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 0.001;
  const way = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const open = Math.acos(Math.max(-1, Math.min(1, (ra - rb) / far)));
  ctx.moveTo(a[0] + Math.cos(way + open) * ra, a[1] + Math.sin(way + open) * ra);
  ctx.arc(a[0], a[1], ra, way + open, way + TAU - open);
  ctx.arc(b[0], b[1], rb, way - open, way + open);
  ctx.closePath();
}

interface Who {
  skin: string;
  hair: string;
  top: string;
  trim: string;
  low: string;
  shoe: string;
  hat: string;
  kind: number;
}

interface Pose {
  hip: Dot;
  lean: number;
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  elbows?: readonly [number, number];
  knees?: readonly [number, number];
  /** -1 looks left, 1 looks right, 0 looks at us */
  gaze: number;
}

function dress(look: Look, rand: Rand, floor: string): Who {
  const [a, b, c, d, e, f, g] = rolls(rand, 7);
  const { ink, pale, brights } = look;
  const skin = pick(look.skins, a);
  const top = contrastingColor(skin, [pick(withoutColor(brights, floor), b), pick(brights, c), pale, ink], 1.45);
  const low = contrastingColor(top, [pick([...withoutColor(withoutColor(brights, top), floor), ink, pale], c), ink, pale], 1.4);
  return {
    skin,
    hair: contrastingColor(skin, [pick(look.hairs, d), ink, pale], 1.4),
    top,
    trim: contrastingColor(top, [pale, ink], 1.4),
    low,
    shoe: contrastingColor(low, [pick(brights, e), pale, ink], 1.4),
    hat: contrastingColor(skin, [pick(withoutColor(brights, top), f), ink, pale], 1.4),
    kind: Math.floor(g * 60),
  };
}

function drawFolk(pen: Pen, who: Who, pose: Pose, front?: (hands: readonly Dot[]) => void) {
  const { look, pixel } = pen;
  const rim = pixel > 40 ? 0.022 : 0;
  const { hip, lean, gaze: g } = pose;
  const [cos, sin] = [Math.cos(lean), Math.sin(lean)];
  const at = (up: number, side: number): Dot => [hip[0] + up * sin + side * cos, hip[1] - up * cos + side * sin];
  const bone = (color: string, a: Dot, ra: number, b: Dot, rb: number, edge = rim) => pen.form(color, (c) => traceCapsule(c, a, ra, b, rb), edge);
  const skirt = who.kind % 3 === 1;
  const long = who.kind % 2 === 0;
  for (const i of [0, 1]) {
    const side = i ? 1 : -1;
    const from = at(0, side * 0.05);
    const { joint: knee, end } = joint(from, pose.feet[i], 0.215, 0.215, pose.knees?.[i] ?? -(g || side));
    const bare = skirt || !long;
    bone(bare ? who.skin : who.low, knee, bare ? 0.04 : 0.054, between(knee, end, 0.9), bare ? 0.032 : 0.046);
    const way = g || side;
    bone(who.shoe, [end[0] - way * 0.01, end[1] - 0.03], 0.035, [end[0] + way * 0.055, end[1] - 0.024], 0.027);
    bone(skirt ? who.skin : who.low, from, skirt ? 0.05 : 0.072, knee, skirt ? 0.04 : 0.057);
    if (!bare) bone(who.low, between(knee, from, 0.25), 0.057, between(knee, end, 0.3), 0.052, 0);
  }
  const T = 0.27;
  if (skirt) {
    const [l, r] = [at(-0.02, -0.1), at(-0.02, 0.1)];
    pen.form(who.low, (c) => {
      c.moveTo(...l);
      c.quadraticCurveTo(l[0] - 0.05, l[1] + 0.12, l[0] - 0.09, l[1] + 0.2);
      c.quadraticCurveTo((l[0] + r[0]) / 2, l[1] + 0.25, r[0] + 0.09, r[1] + 0.2);
      c.quadraticCurveTo(r[0] + 0.05, r[1] + 0.12, ...r);
      c.closePath();
    }, rim);
  } else pen.form(who.low, (c) => traceCapsule(c, at(0.01, -0.035), 0.075, at(0.01, 0.035), 0.075), rim);
  bone(who.skin, at(T - 0.02, 0), 0.042, at(T + 0.06, 0), 0.038);
  const shirt = (c: Ctx) => {
    c.moveTo(...at(T + 0.015, -0.055));
    c.quadraticCurveTo(...at(T + 0.01, -0.125), ...at(T - 0.04, -0.13));
    c.quadraticCurveTo(...at(0.1, -0.115), ...at(-0.01, -0.115));
    c.quadraticCurveTo(...at(-0.04, 0), ...at(-0.01, 0.115));
    c.quadraticCurveTo(...at(0.1, 0.115), ...at(T - 0.04, 0.13));
    c.quadraticCurveTo(...at(T + 0.01, 0.125), ...at(T + 0.015, 0.055));
    c.quadraticCurveTo(...at(T - 0.03, 0), ...at(T + 0.015, -0.055));
  };
  pen.form(who.top, shirt, rim);
  if (pixel > 30) {
    pen.clip(shirt, () => {
      if (who.kind % 4 === 0) for (const up of [0.05, 0.12, 0.19]) pen.line(who.trim, 0.028, at(up, -0.15), at(up, 0.15));
      else if (who.kind % 4 === 1) pen.line(who.trim, 0.07, at(0.13, -0.15), at(0.13, 0.15));
      else if (who.kind % 4 === 2) for (const [up, side] of [[0.05, -0.06], [0.05, 0.06], [0.13, 0], [0.21, -0.06], [0.21, 0.06]]) pen.disc(who.trim, ...at(up, side), 0.02);
      else {
        pen.line(who.trim, 0.02, at(0.27, 0), at(-0.03, 0));
        pen.line(who.trim, 0.03, at(0.0, -0.13), at(0.0, 0.13));
      }
    });
  }
  const sleeve = who.kind % 5 < 3;
  const hands = [0, 1].map((i): Dot => {
    const side = i ? 1 : -1;
    const from = at(T - 0.035, side * 0.096);
    const { joint: elbow, end } = joint(from, pose.hands[i], 0.165, 0.165, pose.elbows?.[i] ?? (pose.hands[i][1] < from[1] ? -side : side));
    bone(sleeve ? who.top : who.skin, elbow, sleeve ? 0.042 : 0.034, between(elbow, end, 0.9), sleeve ? 0.035 : 0.027);
    pen.ball(who.skin, ...end, 0.038, 0.034, 0, rim);
    bone(who.top, from, 0.052, sleeve ? elbow : between(from, elbow, 0.65), sleeve ? 0.042 : 0.05);
    bone(sleeve ? who.top : who.skin, sleeve ? between(elbow, from, 0.25) : between(from, elbow, 0.9), sleeve ? 0.041 : 0.034, between(elbow, end, 0.3), sleeve ? 0.039 : 0.031, 0);
    return end;
  });
  front?.(hands);

  const [hx, hy] = at(T + 0.135, g * 0.01);
  pen.at(hx, hy, 1, (head) => {
    const style = who.kind % 6;
    if (style === 1 || style === 3) for (const side of [-1, 1]) head.box(who.hair, side * 0.09 - 0.034, -0.06, 0.068, style === 1 ? 0.21 : 0.15, 0.034, rim);
    head.ball(who.skin, 0, 0, 0.1, 0.105, 0, rim);
    if (g !== 0) head.ball(who.skin, -g * 0.095, 0.015, 0.02, 0.024, 0, rim * 0.7);
    const f = g * 0.032;
    if (pixel > 26) for (const x of [-0.036, 0.036]) head.disc(look.ink, f + x, 0.012, 0.012, 0.017);
    if (pixel > 55) head.arc(deep(look, who.skin, 0.62), 0.011, f + g * 0.006, 0.034, 0.028, 0.15 * Math.PI, 0.85 * Math.PI);
    if (style === 5) head.ball(who.hair, -g * 0.05, -0.13, 0.05, 0.045, 0, rim);
    if (style !== 4 && style !== 2) {
      head.form(who.hair, (c) => {
        c.moveTo(-0.108, 0.02);
        c.bezierCurveTo(-0.125, -0.15, 0.125, -0.15, 0.108, 0.02);
        c.quadraticCurveTo(0.08, -0.05, g * 0.05, -0.052);
        c.quadraticCurveTo(-0.07, -0.05, -0.108, 0.02);
      }, rim);
    } else if (style === 4) {
      // Straw hat
      head.form(who.hat, (c) => c.ellipse(0, -0.045, 0.175, 0.042, 0, 0, TAU), rim);
      head.form(who.hat, (c) => {
        c.moveTo(-0.096, -0.05);
        c.bezierCurveTo(-0.1, -0.165, 0.1, -0.165, 0.096, -0.05);
        c.quadraticCurveTo(0, -0.02, -0.096, -0.05);
      }, rim);
      head.line(contrastingColor(who.hat, [who.trim, look.ink, look.pale], 1.4), 0.02, [-0.088, -0.062], [0, -0.05], [0.088, -0.062]);
    } else {
      // Knitted hat with a bobble
      head.form(who.hat, (c) => {
        c.moveTo(-0.112, -0.02);
        c.bezierCurveTo(-0.125, -0.18, 0.125, -0.18, 0.112, -0.02);
        c.closePath();
      }, rim);
      head.line(light(look, who.hat, 0.5), 0.034, [-0.104, -0.03], [0.104, -0.03]);
      head.ball(light(look, who.hat, 0.5), 0, -0.155, 0.034, 0.034, 0, rim);
    }
  }, lean * 0.35);
}

const STAND: Pose = { hip: [0, -0.42], lean: 0, hands: [[-0.17, -0.42], [0.18, -0.43]], feet: [[-0.06, 0], [0.06, 0]], gaze: 0 };
const WAVE: Pose = { hip: [0, -0.42], lean: -0.05, hands: [[-0.17, -0.42], [0.25, -0.92]], feet: [[-0.06, 0], [0.07, 0]], elbows: [-1, 1], gaze: 1 };
const WALK: Pose = { hip: [0, -0.41], lean: 0.08, hands: [[-0.16, -0.46], [0.2, -0.47]], feet: [[-0.15, -0.01], [0.14, 0]], elbows: [-1, -1], gaze: 1 };
const CLIMB: Pose = { hip: [0, -0.42], lean: 0.1, hands: [[0.02, -0.92], [0.2, -0.78]], feet: [[-0.05, 0], [0.08, -0.16]], elbows: [-1, 1], knees: [-1, -1], gaze: 1 };
const SWING: Pose = { hip: [0, 0], lean: -0.28, hands: [[-0.13, -0.42], [0.1, -0.42]], feet: [[0.3, 0.12], [0.34, 0.06]], elbows: [1, -1], knees: [-1, -1], gaze: 1 };

// ── Houses, one unit wide. The middle of the floor is at (0, 0). ────────────

interface Paint {
  wall: string;
  roof: string;
  door: string;
  lamp: string;
  wood: string;
  seed: number;
}

/** Door, window and what hangs on the wall. Small houses keep only what stays a clean mark. */
function drawFront(pen: Pen, paint: Paint, doorX: number, windowX: number, windowY: number, round: boolean) {
  const { look, pixel } = pen;
  const dark = deep(look, paint.wall, 0.8);
  if (pixel < 15) {
    pen.flat(dark, doorX - 0.13, -0.34, 0.26, 0.34, [0.13, 0.13, 0, 0]);
    return;
  }
  pen.box(paint.door, doorX - 0.115, -0.38, 0.23, 0.38, round ? [0.115, 0.115, 0, 0] : [0.03, 0.03, 0, 0], pixel > 30 ? 0.03 : 0);
  if (pixel > 45) {
    pen.disc(paint.lamp, doorX + 0.06, -0.17, 0.02);
    pen.line(deep(look, paint.door, 0.35), 0.014, [doorX, -0.35], [doorX, -0.02]);
  }
  const r = 0.1;
  pen.box(paint.lamp, windowX - r, windowY - r, r * 2, r * 2, round ? r : 0.025, pixel > 24 ? 0.035 : 0);
  if (pixel > 30) {
    pen.line(dark, 0.022, [windowX - r, windowY], [windowX + r, windowY]);
    pen.line(dark, 0.022, [windowX, windowY - r], [windowX, windowY + r]);
  }
  if (pixel > 45 && !round) {
    pen.box(paint.roof, windowX - 0.14, windowY + 0.115, 0.28, 0.06, 0.015, 0.022);
    for (const i of [-1, 0, 1]) pen.disc(pick(look.brights, mod(paint.seed * 7 + i * 0.37, 1)), windowX + i * 0.085, windowY + 0.1, 0.038);
  }
}

/** Rows of shingles inside a roof */
function shingle(pen: Pen, color: string, top: number, bottom: number, half: number) {
  if (pen.pixel < 40) return;
  const step = 0.11;
  let row = 0;
  for (let y = top + step * 0.6; y < bottom; y += step, row++) {
    for (let x = -half + (row % 2) * step * 0.6; x < half + step; x += step * 1.2) pen.arc(color, 0.016, x, y - 0.03, step * 0.55, 0.12 * Math.PI, 0.88 * Math.PI);
  }
}

type House = (pen: Pen, paint: Paint) => void;

const chimney = (pen: Pen, paint: Paint, x: number, y: number) => {
  if (pen.pixel < 14) return;
  pen.box(deep(pen.look, paint.roof, 0.35), x - 0.055, y, 0.11, 0.24, 0, pen.pixel > 24 ? undefined : 0);
  if (pen.pixel > 24) pen.box(deep(pen.look, paint.roof, 0.15), x - 0.08, y - 0.03, 0.16, 0.055, 0.015);
};

const HOUSES: readonly House[] = [
  // Steep gable
  (pen, paint) => {
    chimney(pen, paint, 0.24, -1.02);
    pen.box(paint.wall, -0.39, -0.6, 0.78, 0.6);
    const roof = (c: Ctx) => {
      c.moveTo(-0.52, -0.5);
      c.quadraticCurveTo(-0.2, -0.72, 0, -1.12);
      c.quadraticCurveTo(0.2, -0.72, 0.52, -0.5);
      c.quadraticCurveTo(0, -0.62, -0.52, -0.5);
    };
    pen.form(paint.roof, roof);
    pen.clip(roof, () => shingle(pen, deep(pen.look, paint.roof, 0.4), -1.05, -0.5, 0.5));
    if (pen.pixel > 34) pen.ball(paint.lamp, 0, -0.76, 0.065);
    drawFront(pen, paint, -0.16, 0.18, -0.29, false);
  },
  // Round house with a cap
  (pen, paint) => {
    chimney(pen, paint, -0.22, -1.0);
    pen.form(paint.wall, (c) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.5, -0.18, -0.46, -0.6, -0.26, -0.66);
      c.lineTo(0.26, -0.66);
      c.bezierCurveTo(0.46, -0.6, 0.5, -0.18, 0.3, 0);
      c.closePath();
    });
    pen.form(paint.roof, (c) => {
      c.moveTo(-0.56, -0.56);
      c.bezierCurveTo(-0.52, -1.16, 0.52, -1.16, 0.56, -0.56);
      c.quadraticCurveTo(0, -0.42, -0.56, -0.56);
    });
    if (pen.pixel > 22) for (const [x, y, r] of [[-0.28, -0.72, 0.07], [0.02, -0.88, 0.085], [0.3, -0.7, 0.065], [0.02, -0.62, 0.05]]) pen.disc(light(pen.look, paint.roof, 0.7), x, y, r, r * 0.85);
    drawFront(pen, paint, 0.14, -0.19, -0.29, true);
  },
  // Tower
  (pen, paint) => {
    pen.box(paint.wall, -0.29, -0.78, 0.58, 0.78);
    if (pen.pixel > 24) pen.box(light(pen.look, paint.wall, 0.4), -0.33, -0.5, 0.66, 0.06, 0.01);
    const roof = (c: Ctx) => {
      c.moveTo(-0.44, -0.7);
      c.quadraticCurveTo(-0.12, -0.92, 0, -1.34);
      c.quadraticCurveTo(0.12, -0.92, 0.44, -0.7);
      c.quadraticCurveTo(0, -0.62, -0.44, -0.7);
    };
    pen.form(paint.roof, roof);
    pen.clip(roof, () => shingle(pen, deep(pen.look, paint.roof, 0.4), -1.3, -0.62, 0.45));
    if (pen.pixel > 24) {
      pen.line(paint.wood, 0.03, [0, -1.34], [0, -1.52]);
      pen.poly(paint.door, [[0.01, -1.52], [0.2, -1.46], [0.01, -1.4]], 0.02);
    }
    drawFront(pen, paint, 0, 0, -0.6, true);
  },
  // Tent-shaped house
  (pen, paint) => {
    chimney(pen, paint, 0.27, -0.86);
    pen.poly(paint.roof, [[-0.56, 0], [-0.04, -1.16], [0.04, -1.16], [0.56, 0]]);
    pen.poly(paint.wall, [[-0.38, 0], [0, -0.9], [0.38, 0]]);
    if (pen.pixel > 40) for (const y of [-0.18, -0.36, -0.54, -0.7]) pen.line(deep(pen.look, paint.wall, 0.22), 0.012, [-0.36 * (1 + y / 0.92), y], [0.36 * (1 + y / 0.92), y]);
    drawFront(pen, paint, 0, 0, -0.55, true);
  },
  // Leaning house with a bent hat of a roof
  (pen, paint) => {
    pen.poly(paint.wall, [[-0.3, 0], [-0.42, -0.62], [0.42, -0.58], [0.34, 0]]);
    const roof = (c: Ctx) => {
      c.moveTo(-0.58, -0.54);
      c.quadraticCurveTo(-0.26, -0.7, -0.16, -1.02);
      c.quadraticCurveTo(-0.08, -1.24, 0.2, -1.2);
      c.quadraticCurveTo(0.12, -1.02, 0.22, -0.8);
      c.quadraticCurveTo(0.34, -0.6, 0.58, -0.52);
      c.quadraticCurveTo(0, -0.62, -0.58, -0.54);
    };
    pen.form(paint.roof, roof);
    pen.clip(roof, () => shingle(pen, light(pen.look, paint.roof, 0.35), -1.2, -0.5, 0.56));
    drawFront(pen, paint, 0.16, -0.17, -0.3, false);
  },
];

/** Planks with two struts and, on big ones, a railing at the sides */
function drawDeck(pen: Pen, paint: Paint, rail: boolean) {
  const { look, pixel } = pen;
  if (pixel > 18) for (const side of [-1, 1]) pen.line(deep(look, paint.wood, 0.45), 0.06, [side * 0.46, 0.05], [side * 0.08, 0.38]);
  if (rail && pixel > 40) {
    for (const side of [-1, 1]) {
      for (const x of [0.52, 0.68]) pen.line(deep(look, paint.wood, 0.2), 0.035, [side * x, 0], [side * x, -0.24]);
      pen.line(paint.wood, 0.04, [side * 0.48, -0.24], [side * 0.72, -0.24]);
    }
  }
  pen.box(paint.wood, -0.72, -0.01, 1.44, 0.1, 0.03, pixel > 16 ? undefined : 0);
  if (pixel > 45) for (let x = -0.54; x < 0.7; x += 0.18) pen.line(deep(look, paint.wood, 0.45), 0.014, [x, 0.01], [x, 0.07]);
}

function drawLadder(pen: Pen, color: string, from: Dot, to: Dot, half: number) {
  const far = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const [nx, ny] = [(-(to[1] - from[1]) / far) * half, ((to[0] - from[0]) / far) * half];
  const edge = deep(pen.look, color, 0.7);
  const steps = Math.max(3, Math.round(far / (half * 1.25)));
  for (const [shade, extra] of pen.pixel * half > 3 ? [[edge, half * 0.36], [color, 0]] as const : [[color, 0]] as const) {
    for (let i = 1; i < steps; i++) {
      const [x, y] = between(from, to, i / steps);
      pen.line(shade, half * 0.3 + extra, [x - nx, y - ny], [x + nx, y + ny]);
    }
    for (const side of [-1, 1]) pen.line(shade, half * 0.34 + extra, [from[0] + nx * side, from[1] + ny * side], [to[0] + nx * side, to[1] + ny * side]);
  }
}

// ── The rule: a limb, a fork with a house, two smaller limbs ────────────────

interface Limb {
  from: Dot;
  to: Dot;
  /** Lean from upright */
  angle: number;
  level: number;
  id: number;
  roll: number[];
}

const TRUNK = 0.25;
const REACH = [TRUNK, 0.205, 0.15, 0.108, 0.078, 0.056, 0.04];
const THICK = [0.066, 0.04, 0.027, 0.018, 0.0125, 0.009, 0.007];
/** Width of the house at the end of a limb */
const HOUSE = [0.15, 0.108, 0.077, 0.054, 0.038, 0.027, 0.019];
const OPEN = [0, 0.7, 0.6, 0.56, 0.56, 0.55, 0.55];

function growTree(place: (...at: number[]) => Rand, at: readonly number[], levels: number): Limb[] {
  const limbs: Limb[] = [];
  const grow = (from: Dot, angle: number, level: number, id: number) => {
    const roll = rolls(place(...at, id), 12);
    const reach = REACH[level] * (0.94 + roll[0] * 0.12);
    const to: Dot = [from[0] + Math.sin(angle) * reach, from[1] - Math.cos(angle) * reach];
    limbs.push({ from, to, angle, level, id, roll });
    if (level >= levels) return;
    for (const side of [-1, 1]) grow(to, angle * 0.88 + side * OPEN[level + 1] * (0.92 + roll[side < 0 ? 1 : 2] * 0.16), level + 1, id * 2 + (side < 0 ? 0 : 1));
  };
  const [lean] = rolls(place(...at, 0), 1);
  grow([0, 0.02], (lean - 0.5) * 0.08, 0, 1);
  return limbs;
}

function traceLimb(ctx: Ctx, { from, to, angle, level, roll }: Limb, extra: number) {
  const [a, b] = [THICK[level] / 2 + extra, THICK[level + 1] * 0.62 + extra];
  const [nx, ny] = [Math.cos(angle), Math.sin(angle)];
  const bend = (roll[3] - 0.5) * 0.12 * REACH[level];
  const mid: Dot = [(from[0] + to[0]) / 2 + nx * bend, (from[1] + to[1]) / 2 + ny * bend];
  const half = (a + b) / 2;
  const flare = level === 0 ? 1.7 : 1;
  ctx.moveTo(from[0] - nx * a * flare, from[1] - ny * a * flare);
  ctx.quadraticCurveTo(mid[0] - nx * half * 0.86, mid[1] - ny * half * 0.86, to[0] - nx * b, to[1] - ny * b);
  ctx.arc(to[0], to[1], b, angle + Math.PI, angle);
  ctx.quadraticCurveTo(mid[0] + nx * half * 0.86, mid[1] + ny * half * 0.86, from[0] + nx * a * flare, from[1] + ny * a * flare);
  ctx.closePath();
}

interface Season {
  crown: string;
  bark: string;
  wood: string;
  sky: string;
}

/** Leaves behind the branches: round clumps at the outer forks, lighter towards the light */
function drawCrown(pen: Pen, limbs: readonly Limb[], season: Season) {
  const { ctx, look, pixel } = pen;
  const clumps = limbs.filter(({ level }) => level === 2 || level === 3 || level === 4);
  const radius = [0, 0, 0.115, 0.092, 0.07];
  const mass = (color: string, grow: number, dx: number, dy: number, keep: (limb: Limb) => boolean) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const limb of clumps) {
      if (!keep(limb)) continue;
      const r = radius[limb.level] * (0.88 + limb.roll[4] * 0.28) * grow;
      const [x, y] = [limb.to[0] + dx * r, limb.to[1] - 0.012 + dy * r];
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.fill();
  };
  mass(deep(look, season.crown, 0.34), 1.14, 0.03, 0.08, () => true);
  mass(season.crown, 1.02, -0.02, -0.03, () => true);
  mass(light(look, season.crown, 0.16), 0.66, -0.2, -0.24, ({ level }) => level > 2);
  if (pixel < 200) return;
  // Leaf marks
  ctx.strokeStyle = deep(look, season.crown, 0.3);
  ctx.lineWidth = Math.max(0.0035, 1 / pixel);
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const { to, level, roll } of clumps) {
    if (level < 3) continue;
    for (let k = 0; k < 5; k++) {
      const a = roll[5] * TAU + k * 2.4;
      const d = radius[level] * (0.35 + 0.55 * mod(roll[6] + k * 0.37, 1));
      const [x, y] = [to[0] + Math.cos(a) * d, to[1] + Math.sin(a) * d];
      ctx.moveTo(x - 0.01, y);
      ctx.quadraticCurveTo(x - 0.004, y + 0.009, x + 0.004, y + 0.001);
      ctx.quadraticCurveTo(x + 0.01, y + 0.009, x + 0.016, y);
    }
  }
  ctx.stroke();
}

function drawLantern(pen: Pen, x: number, y: number, size: number, lamp: string) {
  const { look } = pen;
  pen.line(look.night ? light(look, look.ink, 0.45) : look.ink, size * 0.12, [x, y], [x, y + size * 0.5]);
  if (pen.pixel * size > 7) pen.disc(withAlpha(lamp, 0.28), x, y + size, size * 1.05);
  pen.at(x, y + size * 0.5, size, (p) => {
    p.box(lamp, -0.28, 0.14, 0.56, 0.7, 0.2, 0.12);
    p.flat(look.ink, -0.32, 0.04, 0.64, 0.16, 0.05);
    p.flat(look.ink, -0.24, 0.78, 0.48, 0.13, 0.05);
  });
}

// scheme-mode: overlay — crowns, houses and people use the palette; sky and hills are tints of the background
export const fractalTreeVillage: PatternGenerator = {
  name: 'fractal-tree-village',
  displayName: 'Fractal Tree Village',
  description:
    'A tree that splits again and again with a house at every fork, each level smaller than the last: ladders, lanterns, swings and tiny villagers up to the twigs, in spring blossom, summer green, autumn and snow. Fractal, L-system, treehouse.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const treeSize = getParam(options, paramDefs, 'treeSize');
    const levels = Math.round(getParam(options, paramDefs, 'levels'));
    const houses = getParam(options, paramDefs, 'houses');
    const unit = Math.min(width, height) / getParam(options, paramDefs, 'granularity');

    const look = lookOf(bg, fgColors);
    const { ink, pale, brights, single, night, warm } = look;
    const lamp = single ? (night ? pale : light(look, ink, 0.9)) : lerpColor(nearestHue(brights, 46), pale, 0.25);
    const wood = warm ? lerpColor('#b98350', brights[0], 0.08) : lerpColor(ink, pale, 0.62);
    const bark = warm ? lerpColor('#6d4a34', ink, night ? 0.05 : 0.2) : lerpColor(ink, pale, night ? 0.34 : 0.24);
    const cool = single ? brights[0] : nearestHue(brights, 215);
    const rosy = single ? brights[2] : nearestHue(brights, 12);
    const green = single ? brights[0] : nearestHue(brights, 130);
    const place = forkPlaces(rand);
    const [shift, firstSeason, firstTime, firstStyle] = rolls(place(0), 4);
    const visible = pictureTest({ width, height }, { unit });
    const seasons = [
      green,
      single ? brights[2] : lerpColor(nearestHue(brights, 345), pale, night ? 0.1 : 0.3),
      single ? brights[1] : nearestHue(brights, 38),
      lerpColor(cool, pale, night ? 0.55 : 0.8),
    ];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    /** Rows of trees: distance between grounds, and between trunks */
    const [ROW, COL] = [1.05, 0.97];
    const GROUND = 0.4;
    const slices = 0.04;

    for (let row = Math.floor((-halfY - GROUND) / ROW) - 1; row * ROW + GROUND - 0.9 < halfY + 0.1; row++) {
      const base = row * ROW + GROUND;
      const top = base - 0.9;
      if (base + 0.2 < -halfY) continue;
      const [a, b, slide, moon, clouds] = rolls(place(1, row), 5);
      const time = mod(Math.floor(firstTime * 3) + row, 3);
      const darkest = night ? bg : lerpColor(ink, cool, single ? 0.12 : 0.3);
      const sky = [
        lerpColor(bg, cool, night ? 0.3 : 0.2),
        lerpColor(bg, rosy, night ? 0.3 : 0.32),
        night ? lerpColor(bg, cool, 0.1) : lerpColor(darkest, cool, 0.18),
      ][time];
      const dark = contrastRatio(sky, '#ffffff') > contrastRatio(sky, '#000000');
      ctx.fillStyle = sky;
      ctx.fillRect(-halfX - 0.1, top, halfX * 2 + 0.2, ROW);
      const ground = (x: number) => base + Math.sin(x * 2.1 + a * TAU) * 0.018 + Math.sin(x * 4.7 + b * TAU) * 0.007;
      const phase = shift + mod(row, 2) * 0.5 + (slide - 0.5) * 0.12;

      // Sun or moon, clouds and stars
      const period = COL * 2;
      for (let i = Math.floor(-halfX / period) - 1; (i - 1) * period < halfX; i++) {
        const [mx, my] = [(i + moon) * period, top + 0.27];
        if (visible(mx, my, 0.3)) {
          pen.disc(lerpColor(sky, dark ? pale : lamp, dark ? 0.16 : 0.3), mx, my, 0.21);
          pen.disc(lerpColor(sky, dark ? lerpColor(lamp, pale, 0.4) : lamp, dark ? 0.85 : 0.75), mx, my, 0.155);
        }
        for (let k = 0; k < 3; k++) {
          const [u, v, w] = rolls(place(2, row, i, k), 3);
          const [x, y, s] = [(i + (k + u) / 3 + clouds) * period, top + 0.08 + v * 0.36, 0.09 + w * 0.09];
          if (!visible(x, y, 0.2)) continue;
          ctx.fillStyle = lerpColor(sky, pale, dark ? 0.13 : 0.5);
          ctx.beginPath();
          ctx.roundRect(x - s, y, s * 2, s * 0.26, s * 0.13);
          ctx.roundRect(x - s * 0.55, y - s * 0.2, s * 1.2, s * 0.28, s * 0.14);
          ctx.fill();
        }
        if (dark && unit > 150) {
          for (let k = 0; k < 22; k++) {
            const [u, v, w] = rolls(place(3, row, i, k), 3);
            pen.disc(lerpColor(sky, lamp, 0.75), (i + u) * period, top + 0.03 + v * 0.75, 0.0018 + w * 0.0026);
          }
        }
      }

      const hill = (color: string, trace: (x: number) => number) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(-halfX - 0.1, base + 0.36);
        for (let i = Math.floor(-halfX / slices) - 2; i * slices < halfX + 0.1; i++) ctx.lineTo(i * slices, trace(i * slices));
        ctx.lineTo(halfX + 0.1, base + 0.36);
        ctx.fill();
      };

      // Far hills with the same tree again, small and pale
      const far = lerpColor(sky, green, dark ? 0.2 : 0.3);
      const farLine = (x: number) => base - 0.1 + Math.sin(x * 1.7 + b * TAU) * 0.045;
      hill(far, farLine);
      for (let i = Math.floor(-halfX / (COL / 2)) - 2; i * (COL / 2) < halfX + COL; i++) {
        const [u, size, keep] = rolls(place(4, row, i), 3);
        const x = (i + 0.25 + phase * 2 + (u - 0.5) * 0.3) * (COL / 2);
        if (keep < 0.2 || !visible(x, base - 0.3, 0.3)) continue;
        const scale = 0.3 + size * 0.14;
        const shade = lerpColor(sky, seasons[mod(i + Math.floor(firstSeason * 4), 4)], dark ? 0.32 : 0.45);
        const limbs = growTree(place, [5, row, i], unit * scale > 130 ? 4 : 3);
        pen.at(x, farLine(x) + 0.01, scale, (p) => {
          p.ctx.fillStyle = shade;
          p.ctx.beginPath();
          for (const { to, level, roll } of limbs) {
            if (level < 2) continue;
            const r = [0, 0, 0.13, 0.1, 0.075][level] * (0.9 + roll[4] * 0.2);
            p.ctx.moveTo(to[0] + r, to[1]);
            p.ctx.arc(to[0], to[1], r, 0, TAU);
          }
          p.ctx.fill();
          const stem = lerpColor(shade, dark ? pale : ink, dark ? 0.18 : 0.38);
          p.ctx.fillStyle = stem;
          p.ctx.beginPath();
          for (const limb of limbs) traceLimb(p.ctx, limb, 0.004);
          p.ctx.fill();
          for (const { to, level } of limbs) {
            if (level > 2) continue;
            const w = HOUSE[level] * 1.05;
            p.facet(stem, [to[0] - w * 0.4, to[1]], [to[0] - w * 0.4, to[1] - w * 0.55], [to[0] - w * 0.55, to[1] - w * 0.55], [to[0], to[1] - w * 1.1], [to[0] + w * 0.55, to[1] - w * 0.55], [to[0] + w * 0.4, to[1] - w * 0.55], [to[0] + w * 0.4, to[1]]);
            if (p.pixel * w > 7) p.flat(lerpColor(shade, lamp, 0.8), to[0] - w * 0.13, to[1] - w * 0.46, w * 0.26, w * 0.26);
          }
        });
      }

      // The meadow in front
      const meadow = lerpColor(lerpColor(sky, green, dark ? 0.34 : 0.55), ink, night ? 0.1 : 0.04);
      hill(meadow, ground);
      const blade = 0.05;
      ctx.strokeStyle = lerpColor(meadow, dark ? pale : ink, 0.2);
      ctx.lineWidth = Math.max(0.004, 1 / unit);
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = Math.floor(-halfX / blade) - 1; i * blade < halfX + blade; i++) {
        const [u, v, w] = rolls(place(6, row, i), 3);
        const [x, y] = [(i + u) * blade, 0];
        const gy = ground(x) + 0.02 + v * 0.13 + y;
        for (const lean of [-1, 0, 1]) {
          ctx.moveTo(x + lean * 0.004, gy);
          ctx.lineTo(x + lean * 0.009, gy - 0.011 - w * 0.008);
        }
      }
      ctx.stroke();

      // Trees
      for (let i = Math.floor(-halfX / COL) - 2; (i - 1) * COL < halfX; i++) {
        const x = (i + phase) * COL;
        if (!visible(x, base - 0.4, 0.62)) continue;
        const [styleRoll, sizeRoll, walkerRoll, w1, w2, bushRoll] = rolls(place(7, row, i), 6);
        const seasonAt = mod(Math.floor(firstSeason * 4) + i + row * 2, 4);
        let crown = seasons[seasonAt];
        if (contrastRatio(crown, sky) < 1.25) crown = lerpColor(crown, dark ? pale : ink, dark ? 0.28 : 0.2);
        const season: Season = { crown, bark, wood, sky };
        const scale = treeSize * (0.98 + sizeRoll * 0.08);
        const pixel = unit * scale;
        const depth = Math.max(3, Math.min(levels, pixel * HOUSE[4] > 8.5 ? 6 : 3, pixel * HOUSE[5] > 7.5 ? 6 : 4, pixel * HOUSE[6] > 7 ? 6 : 5));
        const limbs = growTree(place, [8, row, i], depth);
        // Small trees get fewer levels and larger houses.
        const swell = pixel < 260 ? 1.22 : 1;
        const family = mod(Math.floor(firstStyle * 5) + i * 2 + row, 5);
        const y = ground(x) + 0.006;
        const paintOf = (roll: readonly number[]): Paint => {
          const wall = contrastingColor(crown, [pick(withoutColor([...brights, pale], crown), roll[5]), pale, ink], 1.3);
          const roof = contrastingColor(wall, [pick(withoutColor(withoutColor(brights, wall), crown), roll[6]), ink, pale], 1.45);
          return { wall, roof, door: contrastingColor(wall, [pick(withoutColor(brights, roof), roll[7]), ink, pale], 1.5), lamp: contrastingColor(wall, [lamp, pale, ink], 1.25), wood, seed: roll[8] };
        };
        ctx.fillStyle = withAlpha(ink, night ? 0.4 : 0.2);
        ctx.beginPath();
        ctx.ellipse(x + 0.05, y + 0.018, 0.3 * scale, 0.026, 0, 0, TAU);
        ctx.fill();

        pen.at(x, y, scale, (tree) => {
          drawCrown(tree, limbs, season);
          // Leaves around the outer twigs
          ctx.fillStyle = light(look, crown, 0.2);
          ctx.beginPath();
          for (const { to, level, roll } of limbs) {
            if (level !== depth) continue;
            const r = HOUSE[level] * (0.42 + roll[5] * 0.2);
            for (const [dx, dy] of [[-1.3, -0.1], [0, 0.75], [1.3, -0.2]]) {
              ctx.moveTo(to[0] + dx * r + r, to[1] + dy * r);
              ctx.arc(to[0] + dx * r, to[1] + dy * r, r, 0, TAU);
            }
          }
          ctx.fill();
          // Wood
          const rim = Math.max(0.005, 1.1 / tree.pixel);
          const passes: [string, number][] = [[deep(look, bark, night ? 0.85 : 0.6), rim], [bark, 0]];
          for (const [color, extra] of passes) {
            ctx.fillStyle = color;
            ctx.beginPath();
            for (const limb of limbs) traceLimb(ctx, limb, extra);
            ctx.fill();
          }
          if (tree.pixel > 200) {
            for (const limb of limbs) {
              if (limb.level > 2) continue;
              const [nx, ny] = [Math.cos(limb.angle), Math.sin(limb.angle)];
              for (const [side, t0, t1] of [[-0.24, 0.12, 0.62], [0.05, 0.35, 0.86], [0.27, 0.05, 0.45]]) {
                const [p0, p1] = [between(limb.from, limb.to, t0), between(limb.from, limb.to, t1)];
                const w = THICK[limb.level] * side;
                tree.line(lerpColor(bark, side < 0 ? pale : ink, 0.24), 0.004, [p0[0] + nx * w, p0[1] + ny * w], [p1[0] + nx * w * 0.6, p1[1] + ny * w * 0.6]);
              }
            }
          }
          // What hangs on the limbs, and how people get up
          for (const limb of limbs) {
            const { from, to, level, roll, angle } = limb;
            const size = HOUSE[level];
            if (size * tree.pixel < 15 && level > 0) continue;
            const kind = level === 0 ? 0 : roll[9];
            if (kind < 0.42) {
              const side = angle >= 0 ? 1 : -1;
              const off = THICK[level] * (level === 0 ? 0.2 : 0.75) * -side;
              const [nx, ny] = [Math.cos(angle) * off, Math.sin(angle) * off];
              const foot: Dot = level === 0 ? [side * 0.055, 0.012] : [from[0] + nx, from[1] + ny - size * 0.1];
              const head: Dot = level === 0 ? [to[0] + side * 0.012, to[1] + 0.02] : [to[0] + nx, to[1] + ny + size * 0.05];
              drawLadder(tree, wood, foot, head, size * (level === 0 ? 0.1 : 0.15));
              if (level === 0 || roll[10] < 0.5) {
                const [cx, cy] = between(foot, head, 0.22 + roll[11] * 0.3);
                tree.at(cx - side * size * 0.1, cy, size * 0.52, (p) => drawFolk(p, dress(look, place(9, row, i, limb.id), crown), CLIMB), 0, side < 0);
              }
            } else if (kind < 0.62 && Math.abs(angle) > 0.5) {
              // Swing
              const [sx, sy] = between(from, to, 0.6);
              const rope = size * (0.95 + roll[10] * 0.35);
              const sway = (roll[11] - 0.5) * 0.9;
              tree.at(sx, sy, 1, (p) => {
                const cord = contrastingColor(crown, [pale, ink], 1.5);
                for (const dx of [-0.13, 0.13]) p.line(cord, size * 0.035, [dx * size * 0.75, 0], [dx * size, rope]);
                p.box(wood, -0.2 * size, rope, 0.4 * size, 0.07 * size, 0, size * 0.03);
                p.at(0, rope, size * 0.55, (q) => drawFolk(q, dress(look, place(9, row, i, limb.id), crown), SWING), 0, sway < 0);
              }, sway * 0.5);
            } else if (kind < 0.88) {
              const [lx, ly] = between(from, to, 0.55);
              drawLantern(tree, lx, ly + THICK[level] * 0.3, size * 0.42, lamp);
            } else {
              // Basket on a rope
              const [bx, by] = between(from, to, 0.62);
              const rope = size * (0.7 + roll[10] * 0.5);
              tree.line(contrastingColor(crown, [pale, ink], 1.5), size * 0.035, [bx, by], [bx, by + rope]);
              tree.at(bx, by + rope, size * 0.36, (p) => {
                p.box(wood, -0.4, 0, 0.8, 0.55, [0.05, 0.05, 0.2, 0.2], 0.07);
                p.line(deep(look, wood, 0.4), 0.06, [-0.36, 0.2], [0.36, 0.2]);
                for (const k of [-1, 0, 1]) p.ball(pick(brights, mod(roll[11] + k * 0.3, 1)), k * 0.22, -0.04, 0.16, 0.16, 0, 0.05);
              });
            }
          }
          // Houses, the small ones first
          for (const limb of [...limbs].sort((p, q) => q.level - p.level || p.to[1] - q.to[1])) {
            const { to, level, roll } = limb;
            const size = HOUSE[level] * (0.94 + roll[4] * 0.12) * swell;
            const paint = paintOf(roll);
            // The tree keeps its first houses, so it stays a village.
            const built = level < 2 || roll[10] * 0.55 + roll[2] * 0.45 < houses;
            tree.at(to[0], to[1], size, (p) => {
              if (built || p.pixel > 20) drawDeck(p, paint, true);
              if (built) {
                const style = roll[1] < 0.24 ? Math.floor(roll[8] * 5) : family;
                HOUSES[style](p, paint);
              }
              if (p.pixel > 26 && (roll[11] > 0.45 || !built)) {
                const pose = [STAND, WAVE, WALK][Math.floor(roll[3] * 3)];
                p.at(built ? 0.56 : 0, 0, 0.46, (q) => drawFolk(q, dress(look, place(9, row, i, limb.id, 1), crown), pose), 0, roll[8] < 0.4);
              }
            }, 0, roll[7] < 0.5, 0.034);
          }
        });

        // Villagers, bushes and toadstools on the meadow
        const walkers = 1 + Math.floor(walkerRoll * 2.4);
        for (let k = 0; k < walkers; k++) {
          const wx = x + [0.24, -0.3, 0.42][k] + (k === 0 ? w1 : w2) * 0.08;
          const wy = ground(wx) + 0.035 + k * 0.018;
          pen.at(wx, wy, 0.085 * treeSize, (p) => {
            p.disc(withAlpha(ink, 0.2), 0.04, 0, 0.2, 0.045);
            drawFolk(p, dress(look, place(10, row, i, k), meadow), k === 1 ? WAVE : WALK);
          }, 0, k === 1 || w1 < 0.4);
        }
        const bx = x + COL * 0.5 + (bushRoll - 0.5) * 0.12;
        const by = ground(bx) + 0.05;
        pen.at(bx, by, 0.09, (p) => {
          const cap = contrastingColor(meadow, [pick(brights, bushRoll), rosy, pale], 1.4);
          for (const [mx, s] of [[-0.42, 0.7], [0.05, 1], [0.46, 0.55]]) {
            p.at(mx, 0, s, (q) => {
              q.form(pale, (c) => c.roundRect(-0.1, -0.42, 0.2, 0.42, 0.06), 0.035);
              q.form(cap, (c) => {
                c.moveTo(-0.36, -0.36);
                c.bezierCurveTo(-0.32, -0.84, 0.32, -0.84, 0.36, -0.36);
                c.quadraticCurveTo(0, -0.27, -0.36, -0.36);
              }, 0.035);
              for (const [dx, dy, r] of [[-0.16, -0.5, 0.05], [0.04, -0.62, 0.055], [0.19, -0.46, 0.045]]) q.disc(light(look, cap, 0.85), dx, dy, r);
            });
          }
        });
      }
    }
    ctx.restore();
  },
};
