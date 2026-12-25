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
  { type: 'slider', key: 'boatSize', label: 'Boat Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'paint', label: 'Paint', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'beachLife', label: 'Beach Life', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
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

/** Adds a smooth line through the points, closed or open. */
function traceSmooth(ctx: Ctx, points: readonly Dot[], closed = true) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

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
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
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
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    traceSmooth(ctx, points, closed);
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
  /** Length of a wrapped skirt, instead of the short one */
  gown?: number;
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
    const long = who.gown ?? 0.2;
    const wrap = (c: Ctx) => {
      c.moveTo(...l);
      c.quadraticCurveTo(l[0] - 0.05, l[1] + long * 0.6, l[0] - (who.gown ? 0.045 : 0.09), l[1] + long);
      c.quadraticCurveTo((l[0] + r[0]) / 2, l[1] + long + 0.04, r[0] + (who.gown ? 0.045 : 0.09), r[1] + long);
      c.quadraticCurveTo(r[0] + 0.05, r[1] + long * 0.6, ...r);
      c.closePath();
    };
    pen.form(who.low, wrap, rim);
    if (who.gown && pixel > 60) {
      pen.clip(wrap, () => {
        const print = contrastingColor(who.low, [who.trim, look.pale, look.ink], 1.4);
        for (let y = 0; y < 4; y++) for (let x = -1; x < 3; x++) pen.disc(print, hip[0] - 0.05 + x * 0.075 + (y % 2) * 0.037, hip[1] + 0.05 + y * 0.085, 0.02);
      });
    }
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
      // Head cloth with a knot
      head.ball(who.hat, -0.06, -0.15, 0.062, 0.05, -0.6, rim);
      head.ball(who.hat, 0.05, -0.155, 0.062, 0.05, 0.6, rim);
      head.form(who.hat, (c) => {
        c.moveTo(-0.114, -0.0);
        c.bezierCurveTo(-0.135, -0.19, 0.135, -0.19, 0.114, -0.0);
        c.quadraticCurveTo(0, -0.085, -0.114, -0.0);
      }, rim);
      head.curve(contrastingColor(who.hat, [who.trim, look.ink, look.pale], 1.4), 0.016, [[-0.1, -0.055], [0, -0.115], [0.1, -0.055]]);
    }
  }, lean * 0.35);
}

// ── Boats, one unit long. The keel touches the ground at (0, 0), the bow points right. ─────────

const HULL = 0.142;
const rise = (e: number) => (e > 0 ? 0.13 * e ** 2.7 + 0.07 * Math.max(0, (e - 0.72) / 0.28) ** 2 : 0.1 * (-e) ** 2.5 + 0.035 * Math.max(0, (-e - 0.75) / 0.25) ** 2);
/** Upper edge of the near side */
const edgeOf = (u: number) => -HULL - rise(2 * u - 1);
const deepOf = (u: number) => HULL * (1 - Math.abs(2 * u - 1) ** 3.4) + 0.014;
const farOf = (u: number) => edgeOf(u) - 0.056 * Math.max(0, 1 - (2 * u - 1) ** 2) ** 0.75;
/** Point on the painted side: `u` runs from stern to bow, `v` from the upper edge to the keel */
const sideOf = (u: number, v: number): Dot => [u - 0.5, edgeOf(u) + deepOf(u) * v];

interface Paint {
  /** At least five colours, the same colour never twice in a row */
  coats: string[];
  amount: number;
  rand: Rand;
}

type Motif = (pen: Pen, color: string, other: string, wide: number) => void;

/** Panel pictures, one unit high and `wide` units wide */
const MOTIFS: readonly Motif[] = [
  // Star
  (pen, color, other) => {
    pen.disc(other, 0, 0, 0.47);
    pen.form(color, (ctx) => {
      for (let i = 0; i < 10; i++) ctx.lineTo(Math.sin((i * TAU) / 10) * (i % 2 ? 0.17 : 0.43), -Math.cos((i * TAU) / 10) * (i % 2 ? 0.17 : 0.43));
      ctx.closePath();
    }, 0);
  },
  // Fish
  (pen, color, other) => {
    pen.form(color, (ctx) => {
      ctx.moveTo(-0.34, 0);
      ctx.quadraticCurveTo(0.1, -0.52, 0.58, 0.02);
      ctx.quadraticCurveTo(0.1, 0.5, -0.34, 0);
      ctx.moveTo(-0.22, 0);
      ctx.lineTo(-0.62, -0.32);
      ctx.quadraticCurveTo(-0.5, 0, -0.62, 0.32);
      ctx.closePath();
    }, 0);
    for (const x of [-0.05, 0.1, 0.25]) pen.arc(other, 0.055, x - 0.16, 0.01, 0.2, -0.75, 0.75);
    pen.disc(other, 0.42, -0.04, 0.055);
  },
  // Waves
  (pen, color, other, wide) => {
    [-0.27, 0.02, 0.31].forEach((y, row) => {
      const n = Math.max(4, Math.round(wide * 6));
      pen.curve(row === 1 ? other : color, 0.13, Array.from({ length: n + 1 }, (_, i): Dot => [mix(-wide / 2 - 0.1, wide / 2 + 0.1, i / n), y + (i % 2 ? 0.09 : -0.09)]));
    });
  },
  // Rising sun
  (pen, color, other) => {
    for (let i = 0; i < 9; i++) {
      const a = Math.PI + (i * Math.PI) / 8;
      pen.facet(i % 2 ? other : color, [0, 0.52], [Math.cos(a - 0.17) * 1.1, 0.52 + Math.sin(a - 0.17) * 1.1], [Math.cos(a + 0.17) * 1.1, 0.52 + Math.sin(a + 0.17) * 1.1]);
    }
    pen.disc(color, 0, 0.52, 0.42);
    pen.disc(other, 0, 0.52, 0.29);
  },
  // Rows of triangles
  (pen, color, other, wide) => {
    const n = Math.max(2, Math.round(wide * 2.4));
    const w = wide / n;
    for (let i = -1; i <= n; i++) {
      const x = -wide / 2 + i * w;
      pen.facet(color, [x, 0.5], [x + w / 2, 0.02], [x + w, 0.5]);
      pen.facet(other, [x + w / 2, -0.5], [x + w, -0.02], [x + w * 1.5, -0.5]);
    }
  },
  // Diamonds
  (pen, color, other, wide) => {
    const n = Math.max(1, Math.round(wide * 1.5));
    const w = wide / n;
    for (let i = 0; i < n; i++) {
      const x = -wide / 2 + (i + 0.5) * w;
      pen.facet(color, [x - w * 0.48, 0], [x, -0.46], [x + w * 0.48, 0], [x, 0.46]);
      pen.facet(other, [x - w * 0.24, 0], [x, -0.23], [x + w * 0.24, 0], [x, 0.23]);
    }
  },
  // Checks
  (pen, color, other, wide) => {
    const n = Math.max(3, Math.round(wide * 4));
    for (let i = 0; i < n; i++) for (let j = 0; j < 4; j++) if ((i + j) % 2) pen.flat(j < 2 ? color : other, -wide / 2 + (i * wide) / n, -0.5 + j / 4, wide / n + 0.01, 0.26);
  },
  // Target
  (pen, color, other) => {
    for (const [r, tone] of [[0.47, color], [0.34, other], [0.21, color]] as const) pen.disc(tone, 0, 0, r);
    pen.disc(other, 0, 0, 0.085);
  },
  // Flower
  (pen, color, other) => {
    for (let i = 0; i < 6; i++) pen.disc(color, Math.cos(i * 1.047) * 0.29, Math.sin(i * 1.047) * 0.29, 0.19, 0.12, i * 1.047);
    pen.disc(other, 0, 0, 0.15);
  },
  // Bird
  (pen, color, other) => {
    pen.form(color, (ctx) => {
      ctx.moveTo(0.56, -0.12);
      ctx.quadraticCurveTo(0.34, -0.3, 0.2, -0.06);
      ctx.quadraticCurveTo(0.06, -0.5, -0.42, -0.42);
      ctx.quadraticCurveTo(-0.12, -0.2, -0.14, 0.0);
      ctx.lineTo(-0.62, 0.14);
      ctx.quadraticCurveTo(-0.1, 0.5, 0.3, 0.12);
      ctx.closePath();
    }, 0);
    pen.disc(other, 0.34, -0.12, 0.05);
    pen.line(other, 0.06, [0.02, -0.04], [-0.24, -0.28]);
  },
];

function drawHullPaint(pen: Pen, { coats, amount, rand }: Paint) {
  const { ctx, look } = pen;
  const n = coats.length;
  const coat = (i: number) => coats[mod(i, n)];
  const patch = (color: string, u0: number, u1: number, v0: number, v1: number) => {
    const steps = Math.max(2, Math.ceil((u1 - u0) / 0.03));
    pen.form(color, () => {
      for (let i = 0; i <= steps; i++) ctx.lineTo(...sideOf(mix(u0, u1, i / steps), v0));
      for (let i = steps; i >= 0; i--) ctx.lineTo(...sideOf(mix(u0, u1, i / steps), v1));
      ctx.closePath();
    }, 0);
  };
  const [bottom, sill, border, mark] = [coat(0), coat(1), coat(2), contrastingColor(coat(2), [coat(4), coat(3), look.pale, look.ink], 1.6)];
  patch(coat(3), 0, 1, 0, 1);
  // Panels between bands
  let u = 0.09 + rand() * 0.03;
  for (let i = 0; i < 9; i++) {
    const [w, kind, tint, band, chance] = rolls(rand, 5);
    const end = Math.min(0.8, u + 0.062 + w * 0.045);
    if (end - u < 0.035) continue;
    const ground = coat(3 + i + Math.floor(tint * 2));
    const [color, other] = [contrastingColor(ground, [coat(5 + i * 2), coat(6 + i), look.pale, look.ink], 1.5), contrastingColor(ground, [coat(4 + i * 3), look.pale, look.ink], 1.4)];
    patch(ground, u, end, 0.18, 0.8);
    if (chance < amount) {
      const [x, y] = sideOf((u + end) / 2, 0.49);
      const [a, b] = [sideOf(u, 0.49), sideOf(end, 0.49)];
      const tall = deepOf((u + end) / 2) * 0.6;
      ctx.save();
      ctx.beginPath();
      const [p, q, r, s] = [sideOf(u, 0.18), sideOf(end, 0.18), sideOf(end, 0.8), sideOf(u, 0.8)];
      for (const dot of [p, q, r, s]) ctx.lineTo(...dot);
      ctx.clip();
      pen.at(x, y, tall, (panel) => MOTIFS[mod(Math.floor(kind * 3) + i * 3, MOTIFS.length)](panel, color, other === color ? contrastingColor(color, [ground, look.pale, look.ink], 1.4) : other, (end - u) / tall), Math.atan2(b[1] - a[1], b[0] - a[0]));
      ctx.restore();
    }
    const stripes = band < 0.6 ? 3 : 1;
    for (let k = 0; k < stripes; k++) patch(coat(i + k * 2 + 1), end + k * 0.0085, end + (k + 1) * 0.0085, 0.18, 0.8);
    u = end + stripes * 0.0085;
  }
  // Bow with its eye, stripes at both tips
  const brow = coat(5);
  patch(brow, 0.8, 0.905, 0, 1);
  patch(coat(4), 0.0, 0.035, 0, 1);
  patch(coat(6), 0.035, 0.06, 0, 1);
  patch(coat(1), 0.06, 0.082, 0, 1);
  for (let k = 0; k < 4; k++) patch(coat(2 + k * 2 + (k % 2)), 0.905 + k * 0.024, 0.905 + (k + 1) * 0.024 + 0.001, 0, 1);
  patch(bottom, 0.03, 0.905, 0.83, 1);
  patch(sill, 0.05, 0.9, 0.77, 0.83);
  // Border below the edge
  patch(border, 0.05, 0.905, 0, 0.19);
  if (amount > 0.35 && pen.pixel > 160) {
    const kind = Math.floor(rand() * 3);
    const many = 44;
    ctx.fillStyle = mark;
    ctx.beginPath();
    for (let i = 0; i < many; i++) {
      const [a, b] = [mix(0.055, 0.9, i / many), mix(0.055, 0.9, (i + 1) / many)];
      if (kind === 0) {
        ctx.moveTo(...sideOf(a, 0.19));
        ctx.lineTo(...sideOf((a + b) / 2, 0.03));
        ctx.lineTo(...sideOf(b, 0.19));
      } else if (kind === 1) {
        if (i % 2) continue;
        ctx.moveTo(...sideOf(a, 0.02));
        for (const dot of [sideOf(b, 0.02), sideOf(b, 0.19), sideOf(a, 0.19)]) ctx.lineTo(...dot);
      } else {
        const [x, y] = sideOf((a + b) / 2, 0.1);
        ctx.moveTo(x + 0.0055, y);
        ctx.arc(x, y, 0.0055, 0, TAU);
      }
    }
    ctx.fill();
  }
  const [ex, ey] = sideOf(0.848, 0.5);
  const [ea, eb] = [sideOf(0.8, 0.5), sideOf(0.9, 0.5)];
  pen.at(ex, ey, 0.082, (eye) => {
    const white = contrastingColor(brow, [look.pale, look.ink], 1.6);
    const dark = white === look.pale ? look.ink : look.pale;
    const almond = (grow: number) => (c: Ctx) => {
      c.moveTo(-0.52 * grow, 0.04);
      c.quadraticCurveTo(0, -0.62 * grow, 0.52 * grow, 0.02);
      c.quadraticCurveTo(0, 0.48 * grow, -0.52 * grow, 0.04);
    };
    eye.form(dark, almond(1.22), 0);
    eye.form(white, almond(1), 0);
    eye.disc(contrastingColor(white, [coat(4), coat(3), dark], 1.6), 0.02, -0.03, 0.22);
    eye.disc(dark, 0.02, -0.03, 0.11);
    eye.disc(white, 0.06, -0.08, 0.04);
  }, Math.atan2(eb[1] - ea[1], eb[0] - ea[0]));
}

interface Boat {
  paint: Paint;
  wood: string;
  metal: string;
  /** What lies or sits inside, drawn behind the near side */
  load: (pen: Pen) => void;
}

function drawBoat(pen: Pen, { paint, wood, load }: Boat) {
  const { ctx, look } = pen;
  const n = 34;
  const line = (at: (u: number) => number, from = 0, to = 1): Dot[] => Array.from({ length: n + 1 }, (_, i): Dot => [mix(from, to, i / n) - 0.5, at(mix(from, to, i / n))]);
  const near = line(edgeOf);
  const keel = line((u) => edgeOf(u) + deepOf(u));
  const inside = deep(look, wood, 0.5);
  // Inside: far wall, ribs and benches
  pen.poly(inside, [...line(farOf, 0.03, 0.97), ...line(edgeOf, 0.03, 0.97).reverse()], 0.006);
  const inner = (c: Ctx) => {
    for (const dot of [...line(farOf, 0.03, 0.97), ...line((u) => edgeOf(u) + 0.03, 0.03, 0.97).reverse()]) c.lineTo(...dot);
    c.closePath();
  };
  pen.clip(inner, () => {
    for (let u = 0.12; u < 0.9; u += 0.052) pen.line(deep(look, wood, 0.25), 0.006, [u - 0.5, farOf(u)], [u - 0.505, edgeOf(u) + 0.01]);
    [0.2, 0.36, 0.52, 0.68, 0.8].forEach((u, i) => {
      const color = paint.coats[mod(i * 2 + 1, paint.coats.length)];
      pen.poly(color, [[u - 0.512, farOf(u) + 0.004], [u - 0.484, farOf(u) + 0.004], [u - 0.488, edgeOf(u) + 0.02], [u - 0.516, edgeOf(u) + 0.02]], 0.005);
    });
  });
  pen.curve(paint.coats[mod(4, paint.coats.length)], 0.011, line(farOf, 0.02, 0.98).filter((_, i) => i % 3 === 0 || i === n));
  load(pen);
  const hull = (c: Ctx) => {
    for (const dot of [...near, ...[...keel].reverse()]) c.lineTo(...dot);
    c.closePath();
  };
  pen.form(paint.coats[0], hull, 0.014);
  pen.clip(hull, () => {
    drawHullPaint(pen, paint);
    // The side turns away from the light below
    ctx.fillStyle = withAlpha(look.ink, 0.16);
    ctx.beginPath();
    for (const dot of [...line((u) => edgeOf(u) + deepOf(u) * 0.66), ...[...keel].reverse()]) ctx.lineTo(...dot);
    ctx.fill();
  });
  pen.line(deep(look, wood, 0.55), 0.021, ...near);
  pen.line(contrastingColor(paint.coats[2], [look.pale, wood], 1.3), 0.0125, ...near);
}

// ── Beach things, one unit tall, feet at (0, 0) ─────────

function drawGoat(pen: Pen, coat: string, patch: string, eating: boolean) {
  const { look } = pen;
  const dark = contrastingColor(coat, [look.ink, look.pale], 2);
  const horn = contrastingColor(coat, [lerpColor(look.ink, look.pale, 0.4), look.ink, look.pale], 1.4);
  for (const x of [-0.27, 0.23]) {
    pen.line(deep(look, coat, 0.45), 0.075, [x + 0.05, -0.36], [x + 0.07, -0.02]);
  }
  for (const x of [-0.33, 0.17]) {
    pen.line(deep(look, coat, 0.72), 0.1, [x, -0.36], [x - 0.01, -0.03]);
    pen.line(coat, 0.065, [x, -0.36], [x - 0.01, -0.07]);
  }
  pen.poly(coat, [[-0.42, -0.6], [-0.58, -0.78], [-0.5, -0.55]], 0.04);
  const head: Dot = eating ? [0.5, -0.2] : [0.42, -0.86];
  pen.form(coat, (ctx) => {
    ctx.moveTo(0.02, -0.66);
    ctx.quadraticCurveTo(0.24, -0.72, head[0] - 0.1, head[1] - 0.06);
    ctx.lineTo(head[0] + 0.06, head[1] + 0.09);
    ctx.quadraticCurveTo(0.36, -0.5, 0.3, -0.36);
    ctx.closePath();
  }, 0.035);
  pen.form(coat, (ctx) => traceSmooth(ctx, [[-0.45, -0.6], [-0.15, -0.67], [0.18, -0.68], [0.34, -0.55], [0.28, -0.36], [0, -0.28], [-0.36, -0.32], [-0.48, -0.44]]), 0.035);
  pen.form(patch, (ctx) => traceSmooth(ctx, [[-0.3, -0.635], [-0.08, -0.66], [0.02, -0.52], [-0.12, -0.4], [-0.3, -0.46]]), 0);
  pen.at(head[0], head[1], 1, (h) => {
    h.form(horn, (ctx) => {
      ctx.moveTo(-0.06, -0.08);
      ctx.quadraticCurveTo(-0.1, -0.3, -0.3, -0.28);
      ctx.quadraticCurveTo(-0.15, -0.2, 0.04, -0.09);
    }, 0.025);
    h.form(coat, (ctx) => traceSmooth(ctx, [[-0.12, -0.08], [0.02, -0.13], [0.2, -0.02], [0.3, 0.05], [0.26, 0.12], [0.08, 0.12], [-0.08, 0.08]]), 0.035);
    h.form(patch, (ctx) => traceSmooth(ctx, [[-0.08, -0.03], [-0.2, 0.0], [-0.27, 0.09], [-0.14, 0.07]]), 0.025);
    h.facet(dark, [0.08, 0.11], [0.17, 0.12], [0.1, 0.27]);
    h.disc(dark, 0.06, -0.02, 0.023);
  }, eating ? 0.75 : 0.05);
}

function drawBasket(pen: Pen, straw: string, stripe: string, silver: string, seed: number) {
  const { look } = pen;
  for (let i = 0; i < 5; i++) {
    const a = -0.9 + i * 0.45 + Math.sin(seed * 9 + i) * 0.1;
    pen.at(Math.sin(a) * 0.3, -0.52 - Math.cos(a) * 0.1, 0.5, (fish) => {
      fish.form(i % 2 ? silver : light(look, silver, 0.4), (ctx) => {
        ctx.ellipse(0, -0.25, 0.14, 0.34, 0, 0, TAU);
        ctx.moveTo(0, -0.52);
        ctx.lineTo(-0.2, -0.8);
        ctx.lineTo(0.2, -0.8);
        ctx.closePath();
      }, 0.05);
    }, a);
  }
  pen.form(straw, (ctx) => {
    ctx.moveTo(-0.5, -0.56);
    ctx.lineTo(0.5, -0.56);
    ctx.quadraticCurveTo(0.46, 0, 0.3, 0);
    ctx.lineTo(-0.3, 0);
    ctx.quadraticCurveTo(-0.46, 0, -0.5, -0.56);
  }, 0.05);
  for (const y of [-0.42, -0.24]) pen.line(stripe, 0.06, [-0.45, y], [0.45, y]);
  pen.line(deep(look, straw, 0.4), 0.06, [-0.5, -0.56], [0.5, -0.56]);
}

function drawNet(pen: Pen, cord: string, float: string, base: string) {
  const heap: Dot[] = [[-0.95, -0.02], [-0.72, -0.3], [-0.4, -0.38], [-0.12, -0.58], [0.25, -0.5], [0.52, -0.3], [0.85, -0.22], [1.0, -0.02], [0.4, 0.06], [-0.4, 0.06]];
  pen.blob(base, heap, 0.04);
  pen.clip((ctx) => traceSmooth(ctx, heap), () => {
    const { ctx } = pen;
    ctx.strokeStyle = cord;
    ctx.lineWidth = Math.max(0.026, 0.7 / pen.pixel);
    ctx.beginPath();
    for (let i = -9; i < 10; i++) {
      ctx.moveTo(i * 0.15 - 0.35, 0.1);
      ctx.quadraticCurveTo(i * 0.15 + 0.1, -0.2, i * 0.13 + 0.3, -0.7);
      ctx.moveTo(i * 0.15 + 0.35, 0.1);
      ctx.quadraticCurveTo(i * 0.15 - 0.1, -0.2, i * 0.13 - 0.3, -0.7);
    }
    ctx.stroke();
  });
  for (const [x, y] of [[-0.78, -0.06], [-0.5, -0.31], [-0.15, -0.5], [0.3, -0.42], [0.66, -0.17], [0.1, -0.05]]) pen.ball(float, x, y, 0.085, 0.07, 0, 0.035);
}

function drawCrab(pen: Pen, color: string) {
  const { look } = pen;
  for (const side of [-1, 1]) {
    for (const k of [0, 1, 2]) pen.line(deep(look, color, 0.3), 0.06, [side * 0.3, -0.28], [side * (0.55 + k * 0.06), -0.32 + k * 0.1], [side * (0.62 + k * 0.05), -0.05 + k * 0.03]);
    pen.line(color, 0.08, [side * 0.28, -0.4], [side * 0.5, -0.6]);
    pen.ball(color, side * 0.52, -0.72, 0.14, 0.12, 0, 0.04);
    pen.line(color, 0.04, [side * 0.12, -0.45], [side * 0.14, -0.62]);
    pen.disc(look.ink, side * 0.14, -0.64, 0.05);
  }
  pen.ball(color, 0, -0.3, 0.4, 0.24, 0, 0.05);
}

const LIFE: Record<'carry' | 'run' | 'mend' | 'push' | 'wave' | 'stroll' | 'paddle', Pose> = {
  carry: { hip: [0, -0.42], lean: 0.02, hands: [[-0.2, -0.38], [0.09, -0.99]], feet: [[-0.08, 0], [0.08, -0.01]], elbows: [-1, -1], gaze: 1 },
  run: { hip: [0, -0.41], lean: 0.26, hands: [[-0.2, -0.56], [0.36, -0.72]], feet: [[-0.3, -0.14], [0.18, 0]], elbows: [1, -1], gaze: 1 },
  mend: { hip: [-0.06, -0.09], lean: 0.12, hands: [[0.13, -0.18], [0.2, -0.2]], feet: [[0.32, 0], [0.38, -0.02]], elbows: [1, 1], knees: [-1, -1], gaze: 1 },
  push: { hip: [-0.05, -0.38], lean: 0.6, hands: [[0.37, -0.52], [0.4, -0.6]], feet: [[-0.34, 0], [-0.02, 0]], elbows: [1, 1], gaze: 1 },
  wave: { hip: [0, -0.42], lean: -0.05, hands: [[-0.2, -0.9], [0.2, -0.94]], feet: [[-0.08, 0], [0.1, 0]], elbows: [1, -1], gaze: 1 },
  stroll: { hip: [0, -0.42], lean: 0.05, hands: [[-0.16, -0.42], [0.18, -0.45]], feet: [[-0.13, 0], [0.12, 0]], elbows: [-1, -1], gaze: 1 },
  paddle: { hip: [0, -0.1], lean: 0.2, hands: [[0.22, -0.5], [0.1, -0.24]], feet: [[0.16, 0], [0.2, 0]], elbows: [1, 1], gaze: 1 },
};

// scheme-mode: background colour tints the sand, boats take turns through all strong colours
export const paintedPirogueBeach: PatternGenerator = {
  name: 'painted-pirogue-beach',
  displayName: 'Painted Pirogue Beach',
  description:
    'Long wooden fishing boats rest side by side on a slanting beach, painted from stern to bow with bands, stars, fish, suns, waves and a watchful eye, among nets, baskets of fish, playing children, goats and surf. West African coast, fishing village.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boatSize = getParam(options, paramDefs, 'boatSize');
    const paint = getParam(options, paramDefs, 'paint');
    const beachLife = getParam(options, paramDefs, 'beachLife');
    const unit = Math.min(width, height) / getParam(options, paramDefs, 'granularity');

    const look = lookOf(bg, fgColors);
    const { ink, pale, brights, night, warm, single } = look;
    if (warm) look.skins = ['#6f452f', '#8a5a3c', '#5a3826', '#7b4d33'];
    look.hairs = [ink, lerpColor(ink, warm ? '#4a2f22' : pale, 0.25)];
    const gold = single ? pale : nearestHue(brights, 42);
    const blue = single ? brights[0] : nearestHue(brights, 210);
    const sand = night ? lerpColor(lerpColor(ink, pale, 0.2), gold, 0.18) : lerpColor(lerpColor(pale, ink, 0.1), gold, single ? 0 : 0.2);
    const wet = lerpColor(sand, blue, 0.3);
    const water = night ? lerpColor(blue, ink, 0.45) : lerpColor(blue, pale, single ? 0.05 : 0.12);
    const wood = warm ? '#9a6238' : lerpColor(ink, pale, 0.45);
    const shade = (alpha: number) => withAlpha(ink, night ? alpha + 0.15 : alpha);
    const coatsOf = (first: number) => {
      const strong = single ? [ink, ...brights] : brights;
      const all = [...strong, pale, ...(strong.length < 4 ? [lerpColor(strong[0], ink, 0.45), lerpColor(strong[strong.length - 1], pale, 0.5)] : []), ...(strong.includes(ink) ? [] : [ink])];
      const step = [2, 3, 5, 1].find((by) => all.length % by !== 0 || by === 1) ?? 1;
      return all.map((_, i) => all[mod(first + i * step, all.length)]);
    };

    const place = forkPlaces(rand);
    const [shiftX, shiftY, tiltRoll, flipRoll, firstCoat] = rolls(place(0), 5);
    const visible = pictureTest({ width, height }, { unit });
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    /** The whole shore slants */
    const slope = 0.13 + tiltRoll * 0.08;
    const flip = flipRoll < 0.5 ? 1 : -1;
    const tilt = Math.atan(slope);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(flip * unit, unit);
    const lift = (s: number, t: number) => t - s * slope;

    const LONG = 1.02 * boatSize;
    const [COL, ROW] = [1.1, 0.305];
    const SEA = 0.4;
    const PERIOD = ROW * 3 + SEA;
    const reach = halfY + halfX * slope;

    const boxed = (x: number, y: number, s: number, draw: (pen: Pen) => void, mirror = false, turn = 0, rim?: number) => {
      ctx.save();
      ctx.translate(x, y);
      if (turn) ctx.rotate(turn);
      ctx.scale(mirror ? -s : s, s);
      draw(new Pen(ctx, look, s * unit, rim));
      ctx.restore();
    };
    const shadow = (x: number, y: number, rx: number, ry: number) => {
      ctx.fillStyle = shade(0.22);
      ctx.beginPath();
      ctx.ellipse(x + rx * 0.35, y, rx, ry, -tilt, 0, TAU);
      ctx.fill();
    };
    /** A slanting ribbon between two wavy lines */
    const ribbon = (color: string, upper: (s: number) => number, lower: (s: number) => number) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      const step = Math.max(0.03, 3 / unit);
      for (let s = -halfX - step; s <= halfX + step; s += step) ctx.lineTo(s, lift(s, upper(s)));
      for (let s = halfX + step; s >= -halfX - step; s -= step) ctx.lineTo(s, lift(s, lower(s)));
      ctx.fill();
    };
    const crew = (i: number, j: number, k: number, floor: string) => {
      const who = dress(look, place(20, i, j, k), floor);
      return { ...who, shoe: who.skin };
    };

    for (let b = Math.floor(-reach / PERIOD) - 1; (b - 1) * PERIOD < reach; b++) {
      const top = (b + shiftY) * PERIOD;
      const sea = top + ROW * 3 + 0.02;
      const [wave1, wave2, wave3] = rolls(place(1, b), 3).map((v) => v * TAU);
      const crest = (s: number) => top - 0.03 + Math.sin(s * 2.1 + wave1) * 0.035 + Math.sin(s * 5.3 + wave2) * 0.014;
      const shore = (s: number) => sea + Math.sin(s * 3.1 + wave2) * 0.02 + Math.abs(Math.sin(s * 4.6 + wave3)) * 0.04;

      // Dune edge and sand
      ribbon(shade(0.2), (s) => crest(s) - 0.014, crest);
      ribbon(sand, crest, () => top + PERIOD * 1.05);
      ribbon(withAlpha(night ? ink : pale, 0.28), crest, (s) => crest(s) + 0.035 + Math.sin(s * 7 + wave3) * 0.012);
      // Ripples, shells and footprints
      for (let j = 0; j < 14; j++) {
        for (let i = Math.floor((-halfX - shiftX) / 0.13) - 1; (i + shiftX - 1) * 0.13 < halfX; i++) {
          const [dx, dy, kind, size] = rolls(place(2, b, i, j), 4);
          const [x, t] = [(i + shiftX + dx) * 0.13, top + 0.05 + ((j + dy) / 14) * ROW * 3];
          const y = lift(x, t);
          if (!visible(x * flip, y, 0.03)) continue;
          if (kind < 0.55) {
            ctx.fillStyle = shade(0.2);
            ctx.fillRect(x, y, 0.004 + size * 0.004, 0.003 + size * 0.002);
          } else if (kind < 0.9) {
            ctx.strokeStyle = shade(0.13);
            ctx.lineWidth = Math.max(0.0035, 0.8 / unit);
            ctx.lineCap = 'round';
            ctx.beginPath();
            const w = 0.025 + size * 0.03;
            ctx.moveTo(x - w, y + w * slope);
            ctx.quadraticCurveTo(x, y - 0.008, x + w, y - w * slope);
            ctx.stroke();
          } else if (kind < 0.95) {
            boxed(x, y, 0.018 + size * 0.008, (pen) => {
              pen.form(kind < 0.925 ? pale : lerpColor(brights[0], pale, 0.45), (c) => {
                c.moveTo(0, 0.5);
                c.quadraticCurveTo(-0.7, 0.1, -0.5, -0.3);
                c.quadraticCurveTo(0, -0.75, 0.5, -0.3);
                c.quadraticCurveTo(0.7, 0.1, 0, 0.5);
              }, 0.12);
              for (const side of [-0.3, 0, 0.3]) pen.line(shade(0.45), 0.07, [0, 0.4], [side, -0.35]);
            }, false, size * 5);
          } else {
            ctx.fillStyle = shade(0.16);
            for (let k = 0; k < 6; k++) {
              ctx.beginPath();
              ctx.ellipse(x + k * 0.03, lift(x + k * 0.03, t) + (k % 2) * 0.016, 0.009, 0.005, -tilt, 0, TAU);
              ctx.fill();
            }
          }
        }
      }
      // ── Surf
      ribbon(wet, (s) => shore(s) - 0.035, (s) => shore(s) + 0.1);
      ribbon(water, (s) => shore(s) + 0.012, () => top + PERIOD * 1.05);
      ribbon(pale, shore, (s) => shore(s) + 0.024 + Math.sin(s * 9 + wave1) * 0.008);
      const swell = lerpColor(water, pale, 0.3);
      const dark = lerpColor(water, ink, 0.22);
      for (let k = 0; k < 5; k++) {
        const at = (s: number) => sea + 0.095 + k * 0.075 + Math.abs(Math.sin(s * (5.4 + k * 0.7) + wave1 * (k + 1))) * 0.03;
        ribbon(k % 2 ? dark : swell, at, (s) => at(s) + 0.01 + 0.012 * Math.sin(s * 3.3 + k * 2 + wave2));
        if (k === 1) ribbon(pale, (s) => at(s) - 0.006, (s) => at(s) + 0.004 + 0.012 * Math.max(0, Math.sin(s * 4.1 + wave3)));
      }
      // Beach grass on the dune edge
      for (let i = Math.floor((-halfX - shiftX) / 0.16) - 1; (i + shiftX - 1) * 0.16 < halfX; i++) {
        const [dx, size, lean, chance] = rolls(place(3, b, i), 4);
        const x = (i + shiftX + dx) * 0.16;
        const y = lift(x, crest(x));
        if (chance > 0.62 || !visible(x * flip, y, 0.09)) continue;
        const green = single ? lerpColor(ink, pale, 0.25) : lerpColor(nearestHue(brights, 130), ink, 0.15);
        boxed(x, y + 0.012, 0.055 + size * 0.035, (pen) => {
          for (let k = 0; k < 7; k++) {
            const a = -1.1 + k * 0.36 + (lean - 0.5) * 0.5;
            pen.form(k % 2 ? green : lerpColor(green, pale, 0.25), (c) => {
              c.moveTo(-0.05 + k * 0.012, 0);
              c.quadraticCurveTo(Math.sin(a) * 0.3 - 0.05, -0.6, Math.sin(a), -Math.cos(a) * 1.0 + 0.1);
              c.quadraticCurveTo(Math.sin(a) * 0.3 + 0.08, -0.55, 0.05 + k * 0.012, 0);
            }, 0);
          }
        });
      }

      // ── Boats and life, from back to front
      const things: { t: number; draw: () => void }[] = [];
      for (let r = 0; r < 3; r++) {
        const base = top + (r + 0.86) * ROW;
        for (let i = Math.floor(-halfX / COL) - 2; (i - 1) * COL < halfX + COL; i++) {
          const roll = rolls(place(4, b, i, r), 8);
          const s = (i + shiftX + r * 0.17 + mod(b, 2) * 0.5) * COL + (roll[0] - 0.5) * 0.07;
          const t = base + (roll[1] - 0.5) * 0.03;
          const y = lift(s, t);
          if (!visible(s * flip, y - 0.15, 0.72)) continue;
          const coats = coatsOf(Math.floor(firstCoat * 7) + i * 2 + r * 3 + b);
          const hull: Paint = { coats, amount: paint, rand: place(5, b, i, r) };
          const long = LONG * (0.95 + roll[2] * 0.08);
          const cargo = roll[3];
          things.push({
            t,
            draw: () => {
              // Shadow on the sand, with the bow and stern clear of the ground
              ctx.save();
              ctx.translate(s, y);
              ctx.rotate(-tilt);
              ctx.scale(long, long);
              ctx.fillStyle = shade(0.26);
              ctx.beginPath();
              traceSmooth(ctx, [[-0.36, -0.02], [-0.1, 0.022], [0.2, 0.026], [0.46, 0.0], [0.56, -0.05], [0.42, -0.06], [0.2, -0.05], [-0.2, -0.05]]);
              ctx.fill();
              const pen = new Pen(ctx, look, long * unit, 0.008);
              for (const x of [-0.24, 0.23]) {
                pen.box(deep(look, wood, 0.15), x - 0.05, -0.028, 0.1, 0.04, 0.018);
                pen.ball(light(look, wood, 0.35), x + 0.045, -0.008, 0.016, 0.02);
              }
              drawBoat(pen, {
                paint: hull,
                wood,
                metal: pale,
                load: (inside) => {
                  if (cargo < 0.3) inside.at(-0.06, edgeOf(0.44) + 0.012, 0.11, (net) => drawNet(net, contrastingColor(blue, [pale, ink], 1.5), coats[1], blue), 0, false, 0.05);
                  else if (cargo < 0.5) inside.at(0.12, edgeOf(0.62) + 0.03, 0.085, (basket) => drawBasket(basket, gold, brights[0], lerpColor(blue, pale, 0.55), roll[4]), 0, false, 0.05);
                  if (roll[5] < 0.6) for (const k of [0, 1]) {
                    // Paddles rest on the benches
                    inside.line(deep(look, wood, 0.7), 0.017, [-0.3 + k * 0.05, edgeOf(0.2) - 0.005], [-0.02 + k * 0.05, edgeOf(0.5) - 0.07]);
                    inside.line(light(look, wood, 0.25), 0.009, [-0.3 + k * 0.05, edgeOf(0.2) - 0.005], [-0.02 + k * 0.05, edgeOf(0.5) - 0.07]);
                    inside.ball(coats[2 + k], 0.005 + k * 0.05, edgeOf(0.5) - 0.077, 0.034, 0.015, -0.28, 0.006);
                  }
                  if (roll[6] < 0.55) {
                    // Pennant at the stern
                    const [x, y0] = [-0.42, edgeOf(0.08)];
                    inside.line(deep(look, wood, 0.3), 0.009, [x, y0 + 0.02], [x + 0.015, y0 - 0.15]);
                    inside.poly(coats[3], [[x + 0.015, y0 - 0.15], [x - 0.1, y0 - 0.125], [x + 0.01, y0 - 0.095]], 0.006);
                  }
                  if (roll[7] < beachLife * 0.22) inside.at(0.02, edgeOf(0.52) + 0.015, 0.15, (goat) => drawGoat(goat, pale, lerpColor(wood, ink, 0.2), false), 0, false, 0.03);
                },
              });
              if (roll[4] < 0.3 + beachLife * 0.2) {
                // A gull on the bow
                pen.at(0.475, sideOf(0.975, 0)[1], 0.075, (gull) => {
                  for (const x of [-0.05, 0.08]) gull.line(gold, 0.05, [x, 0], [x, -0.2]);
                  gull.form(pale, (c) => {
                    c.moveTo(-0.6, -0.2);
                    c.quadraticCurveTo(0.1, 0.0, 0.32, -0.42);
                    c.quadraticCurveTo(0.6, -0.76, 0.32, -0.86);
                    c.quadraticCurveTo(0.08, -0.86, 0.04, -0.58);
                    c.quadraticCurveTo(-0.2, -0.56, -0.6, -0.2);
                  }, 0.05);
                  gull.facet(lerpColor(ink, pale, 0.5), [-0.62, -0.2], [0.02, -0.46], [0.08, -0.24]);
                  gull.facet(gold, [0.44, -0.78], [0.72, -0.66], [0.44, -0.62]);
                  gull.disc(ink, 0.32, -0.72, 0.04);
                }, tilt);
              }
              ctx.restore();
            },
          });
        }
      }
      // People, goats and gear stand between the boats
      const STEP = COL / 4;
      for (let r = 0; r < 3; r++) {
        for (let i = Math.floor((-halfX - shiftX) / STEP) - 2; (i + shiftX - 2) * STEP < halfX; i++) {
          const [dx, dy, chance, kind, look1, size, tint, way] = rolls(place(6, b, i, r), 8);
          if (chance > beachLife * 0.88) continue;
          const s = (i + shiftX + 0.2 + dx * 0.6) * STEP;
          const t = top + (r + 0.86) * ROW + 0.055 + dy * 0.05;
          const y = lift(s, t);
          if (!visible(s * flip, y - 0.1, 0.2)) continue;
          const mirror = way < 0.5;
          const bright = brights[Math.floor(tint * brights.length)];
          const straw = lerpColor(gold, pale, 0.15);
          things.push({
            t,
            draw: () => {
              if (kind < 0.5) {
                const who = crew(b, i, r, sand);
                const child = kind >= 0.32;
                const tall = child ? 0.15 + size * 0.02 : 0.225;
                shadow(s, y, tall * 0.24, tall * 0.06);
                boxed(s, y, tall, (pen) => {
                  if (kind < 0.16) {
                    drawFolk(pen, { ...who, gown: 0.35, kind: 6 * Math.floor(look1 * 9) + 1 }, LIFE.carry);
                    pen.at(0.005, -0.92, 0.3, (bowl) => drawBasket(bowl, bright, pale, lerpColor(blue, pale, 0.55), look1), 0, false, 0.05);
                  } else if (kind < 0.25) {
                    pen.at(0.3, 0.02, 0.36, (net) => drawNet(net, contrastingColor(blue, [pale, ink], 1.5), bright, blue), 0, false, 0.05);
                    drawFolk(pen, who, LIFE.mend);
                  } else if (kind < 0.32) drawFolk(pen, who, LIFE.stroll);
                  else if (kind < 0.42) {
                    drawFolk(pen, who, LIFE.run);
                    if (look1 < 0.5) {
                      // Hoop and stick
                      pen.arc(contrastingColor(sand, [bright, ink], 1.6), 0.035, 0.66, -0.23, 0.2, 0, TAU);
                      pen.line(wood, 0.03, [0.34, -0.72], [0.56, -0.44]);
                    } else {
                      pen.ball(pale, 0.52, -0.12, 0.115);
                      pen.disc(ink, 0.52, -0.12, 0.045);
                      for (const a of [0.4, 1.7, 2.9, 4.2, 5.4]) pen.disc(ink, 0.52 + Math.cos(a) * 0.09, -0.12 + Math.sin(a) * 0.09, 0.025);
                    }
                  } else drawFolk(pen, who, LIFE.wave);
                }, mirror);
              } else if (kind < 0.72) {
                shadow(s, y, 0.07, 0.013);
                boxed(s, y, 0.135 + size * 0.03, (pen) => {
                  const coat = [pale, lerpColor(wood, pale, 0.25), ink, lerpColor(pale, wood, 0.3)][Math.floor(tint * 4)];
                  drawGoat(pen, coat, contrastingColor(coat, [wood, pale, ink], 1.5), look1 < 0.4);
                }, mirror);
              } else if (kind < 0.84) {
                shadow(s, y, 0.055, 0.012);
                boxed(s, y, 0.085 + size * 0.02, (pen) => drawBasket(pen, straw, bright, lerpColor(blue, pale, 0.55), look1));
              } else if (kind < 0.94) {
                shadow(s, y + 0.004, 0.09, 0.014);
                boxed(s, y, 0.09, (pen) => drawNet(pen, contrastingColor(blue, [pale, ink], 1.5), bright, lerpColor(blue, ink, 0.1)), mirror);
              } else {
                shadow(s, y, 0.035, 0.008);
                boxed(s, y, 0.06, (pen) => drawCrab(pen, contrastingColor(sand, [single ? ink : nearestHue(brights, 10)], 1.4)));
              }
            },
          });
        }
      }
      things.sort((p, q) => p.t - q.t);
      for (const { draw } of things) draw();

      for (let i = Math.floor(-halfX / COL) - 2; (i - 1) * COL < halfX + COL; i++) {
        const roll = rolls(place(7, b, i), 4);
        const s = (i + shiftX + 0.4 + roll[0] * 0.3) * COL;
        const y = lift(s, sea + 0.23 + roll[1] * 0.02);
        if (roll[2] > 0.72 || !visible(s * flip, y - 0.1, 0.6)) continue;
        const coats = coatsOf(Math.floor(firstCoat * 7) + i * 2 + b * 3 + 4);
        const long = LONG * 0.72;
        // A crew comes home through the surf
        ctx.save();
        ctx.translate(s, y);
        ctx.rotate(-tilt - 0.07);
        ctx.scale(long, long);
        const pen = new Pen(ctx, look, long * unit, 0.009);
        drawBoat(pen, {
          paint: { coats, amount: paint, rand: place(8, b, i) },
          wood,
          metal: pale,
          load: (inside) => {
            for (let k = 0; k < 4; k++) {
              const u = 0.24 + k * 0.155;
              const who = crew(b, i, 10 + k, water);
              inside.at(u - 0.5, edgeOf(u) + 0.012, 0.25, (seat) => {
                drawFolk(seat, who, LIFE.paddle, (hands) => {
                  const [a, c] = [hands[0], hands[1]];
                  const way = Math.atan2(c[1] - a[1], c[0] - a[0]);
                  seat.line(light(look, wood, 0.2), 0.035, a, [a[0] + Math.cos(way) * 0.62, a[1] + Math.sin(way) * 0.62]);
                });
              }, 0, false, 0.022);
            }
          },
        });
        ctx.fillStyle = water;
        ctx.beginPath();
        traceSmooth(ctx, [[-0.52, -0.025], [-0.34, -0.045], [-0.1, -0.02], [0.1, -0.045], [0.32, -0.02], [0.52, -0.045], [0.5, 0.05], [0, 0.06], [-0.5, 0.05]]);
        ctx.fill();
        for (const [x, foam, r] of [[0.33, -0.06, 0.028], [0.38, -0.045, 0.034], [0.44, -0.04, 0.026], [0.29, -0.035, 0.024], [-0.36, -0.04, 0.02], [-0.42, -0.035, 0.024]]) pen.disc(pale, x, foam, r, r * 0.8);
        pen.curve(pale, 0.012, [[-0.5, -0.03], [-0.3, -0.045], [-0.08, -0.02], [0.12, -0.045], [0.3, -0.03]]);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
