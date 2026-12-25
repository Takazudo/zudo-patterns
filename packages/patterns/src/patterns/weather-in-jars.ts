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
  { type: 'slider', key: 'jarSize', label: 'Jar Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'weatherMix', label: 'Weather Mix', min: 0.25, max: 0.75, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'shelves', label: 'Shelves', min: 0, max: 1, step: 0.05, defaultValue: 0.45 },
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

// ── Air: palette colours with a set brightness, so that every sky reads without its hue ───────

interface Air {
  look: Look;
  ink: string;
  pale: string;
  blue: string;
  gold: string;
  red: string;
  green: string;
  violet: string;
  /** Any colour with a brightness between ink (0) and pale (1) */
  toned: (color: string, level: number) => string;
}

function airOf(look: Look): Air {
  const { ink, pale, brights, single } = look;
  const span = Math.log(lightness(pale) / lightness(ink));
  const toned = (color: string, level: number) => {
    if (span < 0.05) return color;
    const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
    return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
  };
  const near = (hue: number) => (single ? brights[0] : nearestHue(brights, hue));
  return { look, ink, pale, toned, blue: near(214), gold: near(45), red: near(10), green: near(145), violet: near(285) };
}

// ── Jars, one unit tall without the lid. The foot stands at (0, 0). ─────────

interface Jar {
  /** Half of the inner width at a height between 0 and 1 */
  half: (height: number) => number;
  /** Where the shoulder ends */
  neck: number;
  /** Half width of the mouth */
  mouth: number;
  tall: number;
  outline: Dot[];
}

function jarOf(tall: number, neck: number, profile: readonly Dot[]): Jar {
  const slopes = profile.slice(1).map(([h, w], i) => (w - profile[i][1]) / (h - profile[i][0]));
  const bend = profile.map((_, i) => {
    const [a, b] = [slopes[i - 1] ?? 0, slopes[i] ?? 0];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  const half = (height: number) => {
    const h = Math.max(0, Math.min(1, height));
    let i = 0;
    while (i < profile.length - 2 && h > profile[i + 1][0]) i++;
    const [[h0, a], [h1, b]] = [profile[i], profile[i + 1]];
    const long = h1 - h0;
    const t = (h - h0) / long;
    return a * (1 + 2 * t) * (1 - t) ** 2 + bend[i] * long * t * (1 - t) ** 2 + b * t * t * (3 - 2 * t) + bend[i + 1] * long * t * t * (t - 1);
  };
  const right = Array.from({ length: 45 }, (_, i): Dot => {
    const h = (i / 44) ** 1.25;
    return [half(h), -h];
  });
  return { half, neck, mouth: half(1), tall, outline: [...right, ...right.map(([x, y]): Dot => [-x, y]).reverse()] };
}

const JARS = [
  jarOf(1, 0.88, [[0, 0.27], [0.05, 0.32], [0.12, 0.33], [0.66, 0.33], [0.78, 0.305], [0.88, 0.235], [1, 0.23]]),
  jarOf(1.08, 0.9, [[0, 0.21], [0.04, 0.245], [0.1, 0.25], [0.76, 0.25], [0.84, 0.235], [0.91, 0.19], [1, 0.19]]),
  jarOf(0.82, 0.88, [[0, 0.36], [0.06, 0.41], [0.14, 0.42], [0.68, 0.42], [0.8, 0.39], [0.9, 0.32], [1, 0.32]]),
  jarOf(0.96, 0.84, [[0, 0.24], [0.05, 0.31], [0.2, 0.375], [0.38, 0.39], [0.56, 0.34], [0.7, 0.22], [0.82, 0.12], [1, 0.115]]),
  jarOf(0.96, 0.88, [[0, 0.21], [0.06, 0.245], [0.32, 0.31], [0.58, 0.355], [0.74, 0.31], [0.88, 0.205], [1, 0.2]]),
  jarOf(1.08, 0.84, [[0, 0.235], [0.05, 0.27], [0.12, 0.275], [0.46, 0.275], [0.64, 0.21], [0.82, 0.13], [1, 0.13]]),
];

function drawCloud(pen: Pen, color: string, shade: string, x: number, y: number, w: number, mirror = false) {
  const way = mirror ? -1 : 1;
  const lumps = [[-0.34, 0.02, 0.15], [-0.17, -0.09, 0.18], [0.07, -0.14, 0.22], [0.3, -0.03, 0.17], [0.02, 0, 0.2]];
  const { ctx } = pen;
  ctx.fillStyle = shade;
  ctx.beginPath();
  ctx.roundRect(x - w * 0.5, y - w * 0.03, w, w * 0.16, w * 0.08);
  for (const [lx, ly, r] of lumps) {
    ctx.moveTo(x + way * lx * w + r * w, y + ly * w);
    ctx.arc(x + way * lx * w, y + ly * w, r * w, 0, TAU);
  }
  ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [lx, ly, r] of lumps) {
    ctx.moveTo(x + way * (lx * 0.98 - 0.015) * w + r * w * 0.8, y + (ly - 0.045) * w);
    ctx.arc(x + way * (lx * 0.98 - 0.015) * w, y + (ly - 0.045) * w, r * w * 0.8, 0, TAU);
  }
  ctx.fill();
}

/** Ground that climbs a little at both sides of the glass */
function drawGround(pen: Pen, color: string, jar: Jar, height: number, waves: readonly number[]) {
  const w = jar.half(height) + 0.02;
  const line = waves.map((lift, i): Dot => [-w + (2 * w * i) / (waves.length - 1), -height - lift]);
  pen.form(color, (ctx) => {
    traceSmooth(ctx, line, false);
    ctx.lineTo(w, 0.02);
    ctx.lineTo(-w, 0.02);
    ctx.closePath();
  }, 0);
}

function drawFir(pen: Pen, color: string, x: number, y: number, s: number, snow?: string) {
  pen.form(color, (ctx) => {
    for (const [top, foot, w] of [[-1, -0.55, 0.22], [-0.78, -0.3, 0.32], [-0.52, 0, 0.42]]) {
      ctx.moveTo(x, y + top * s);
      ctx.lineTo(x + w * s, y + foot * s);
      ctx.quadraticCurveTo(x, y + (foot + 0.09) * s, x - w * s, y + foot * s);
      ctx.closePath();
    }
  }, 0);
  if (snow) for (const [top, foot, w] of [[-1, -0.55, 0.22], [-0.78, -0.3, 0.32], [-0.52, 0, 0.42]]) pen.facet(snow, [x, y + top * s], [x - w * s, y + foot * s], [x - w * s * 0.35, y + (foot - 0.06) * s]);
}

function drawLeaf(pen: Pen, color: string, x: number, y: number, s: number, turn: number) {
  pen.at(x, y, s, (leaf) => {
    leaf.form(color, (ctx) => {
      ctx.moveTo(-0.5, 0);
      ctx.quadraticCurveTo(0, -0.42, 0.5, 0);
      ctx.quadraticCurveTo(0, 0.42, -0.5, 0);
    }, 0);
    leaf.line(deep(leaf.look, color, 0.45), 0.06, [-0.72, 0.04], [0.3, 0]);
  }, turn);
}

function drawFlake(pen: Pen, color: string, x: number, y: number, r: number, turn: number) {
  if (r * pen.pixel < 3.5) return pen.disc(color, x, y, r * 0.7);
  const { ctx } = pen;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(r * 0.2, 0.8 / pen.pixel);
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = turn + (i * TAU) / 6;
    const at = (d: number, by: number): Dot => [x + Math.cos(a + by) * r * d, y + Math.sin(a + by) * r * d];
    ctx.moveTo(x, y);
    ctx.lineTo(...at(1, 0));
    ctx.moveTo(...at(0.86, 0.38));
    ctx.lineTo(...at(0.55, 0));
    ctx.lineTo(...at(0.86, -0.38));
  }
  ctx.stroke();
}

function drawBolt(pen: Pen, color: string, points: readonly Dot[], width: number) {
  const n = points.length - 1;
  const side = (way: number) => points.map(([x, y], i): Dot => [x + way * width * (1 - i / n) * (i % 2 ? 0.75 : 1), y]);
  pen.facet(color, ...side(-1), ...side(1).reverse());
}

function drawBeads(pen: Pen, jar: Jar, air: Air, rand: Rand, count: number, from = 0.75) {
  for (let i = 0; i < count; i++) {
    const [a, b, c] = rolls(rand, 3);
    const h = 0.12 + b * (from - 0.12);
    const x = (a * 2 - 1) * (jar.half(h) - 0.04);
    const r = 0.009 + c * 0.008;
    pen.line(withAlpha(air.pale, 0.45), r * 0.9, [x, -h - 0.05 - c * 0.12], [x, -h]);
    pen.form(air.toned(air.blue, 0.86), (ctx) => {
      ctx.arc(x, -h, r, 0, Math.PI);
      ctx.quadraticCurveTo(x - r * 0.9, -h - r * 1.1, x, -h - r * 2.3);
      ctx.quadraticCurveTo(x + r * 0.9, -h - r * 1.1, x + r, -h);
    }, 0);
  }
}

type Mark = 'sun' | 'moon' | 'cloud' | 'drop' | 'bolt' | 'flake' | 'swirl' | 'wave' | 'bow';

interface Weather {
  mark: Mark;
  sky: (air: Air) => string;
  glow: (air: Air) => string;
  /** How much light the jar gives, 0 to 1 */
  shine: number;
  /** Jars that suit it, by their index in JARS */
  jars: readonly number[];
  draw: (pen: Pen, jar: Jar, air: Air, rand: Rand) => void;
  /** What it does to the outside of its jar */
  outside?: (pen: Pen, jar: Jar, air: Air, rand: Rand) => void;
}

/** From calm to rough */
const WEATHERS: readonly Weather[] = [
  {
    // Sunshine
    mark: 'sun',
    sky: (air) => air.toned(air.gold, 0.82),
    glow: (air) => air.toned(air.gold, 0.8),
    shine: 1,
    jars: [0, 2, 4],
    draw(pen, jar, air) {
      const at: Dot = [0, -0.55];
      const { ctx } = pen;
      ctx.fillStyle = air.toned(air.gold, 0.94);
      ctx.beginPath();
      for (let i = 0; i < 14; i++) {
        const a = (i * TAU) / 14 + 0.1;
        ctx.moveTo(...at);
        ctx.lineTo(at[0] + Math.cos(a - 0.1), at[1] + Math.sin(a - 0.1));
        ctx.lineTo(at[0] + Math.cos(a + 0.1), at[1] + Math.sin(a + 0.1));
      }
      ctx.fill();
      pen.disc(air.toned(air.gold, 0.97), ...at, 0.215);
      pen.disc(air.toned(air.red, 0.6), ...at, 0.17);
      pen.disc(air.toned(air.gold, 0.74), at[0] - 0.014, at[1] - 0.014, 0.145);
      drawGround(pen, air.toned(air.green, 0.5), jar, 0.15, [0.05, 0.02, 0.04, 0.01, 0.05]);
      const stems = [-0.78, -0.42, -0.1, 0.3, 0.7];
      stems.forEach((side, i) => {
        const x = side * jar.half(0.2) * 0.86;
        const tall = [0.13, 0.19, 0.12, 0.17, 0.12][i];
        const head: Dot = [x * 0.86, -0.13 - tall];
        pen.curve(air.toned(air.green, 0.28), 0.014, [[x, -0.08], [x * 1.05, -0.12 - tall * 0.5], head]);
        const petal = air.toned([air.red, air.pale, air.violet][i % 3], [0.45, 0.98, 0.38][i % 3]);
        for (let k = 0; k < 6; k++) pen.disc(petal, head[0] + Math.cos(k * 1.047) * 0.028, head[1] + Math.sin(k * 1.047) * 0.028, 0.02);
        pen.disc(air.toned(air.gold, i % 3 === 1 ? 0.6 : 0.9), ...head, 0.016);
      });
    },
  },
  {
    // Clear night
    mark: 'moon',
    sky: (air) => air.toned(air.blue, 0.13),
    glow: (air) => air.toned(air.gold, 0.9),
    shine: 0.45,
    jars: [0, 1, 3, 4],
    draw(pen, jar, air, rand) {
      const light = air.toned(air.gold, 0.92);
      pen.disc(air.toned(air.blue, 0.2), 0.02, -0.62, 0.27);
      pen.disc(air.toned(air.blue, 0.28), 0.02, -0.62, 0.2);
      pen.form(light, (ctx) => {
        ctx.arc(0, -0.62, 0.14, 0.9, 5.0);
        ctx.quadraticCurveTo(-0.08, -0.6, 0.087, -0.51);
      }, 0);
      const stars: Dot[] = [];
      for (let i = 0; i < 16; i++) {
        const [a, b, c] = rolls(rand, 3);
        const h = 0.3 + b * 0.62;
        const x = (a * 2 - 1) * (jar.half(h) - 0.04);
        if (Math.hypot(x, -h + 0.62) < 0.17) continue;
        stars.push([x, -h]);
        const r = 0.008 + c * 0.016;
        pen.form(light, (ctx) => {
          for (let k = 0; k < 8; k++) {
            const d = k % 2 ? r * 0.35 : r * 1.3;
            ctx.lineTo(x + Math.sin((k * TAU) / 8) * d, -h - Math.cos((k * TAU) / 8) * d);
          }
          ctx.closePath();
        }, 0);
      }
      if (stars.length > 4) pen.line(withAlpha(light, 0.45), 0.004, ...stars.slice(0, 4));
      drawGround(pen, air.toned(air.blue, 0.32), jar, 0.2, [0.09, 0.02, 0, 0.05, 0.1]);
      drawGround(pen, air.toned(air.green, 0.2), jar, 0.12, [0, 0.03, 0.07, 0.03, 0]);
      const [hx, hy] = [0.02, -0.18];
      pen.flat(air.toned(air.red, 0.42), hx - 0.055, hy - 0.05, 0.11, 0.075);
      pen.facet(air.toned(air.red, 0.26), [hx - 0.075, hy - 0.045], [hx, hy - 0.12], [hx + 0.075, hy - 0.045]);
      pen.flat(light, hx - 0.018, hy - 0.03, 0.036, 0.038);
      drawFir(pen, air.toned(air.green, 0.08), -0.15, -0.13, 0.17);
      drawFir(pen, air.toned(air.green, 0.08), 0.17, -0.12, 0.13);
    },
  },
  {
    // Fair-weather clouds, too many for their jar
    mark: 'cloud',
    sky: (air) => air.toned(air.blue, 0.58),
    glow: (air) => air.toned(air.blue, 0.75),
    shine: 0.5,
    jars: [0, 2, 3, 4],
    draw(pen, jar, air) {
      const [white, shade] = [air.toned(air.blue, 0.99), air.toned(air.blue, 0.8)];
      drawCloud(pen, air.toned(air.blue, 0.84), air.toned(air.blue, 0.7), -0.08, -0.84, 0.34);
      drawCloud(pen, white, shade, 0.17, -0.67, 0.42, true);
      drawCloud(pen, air.toned(air.blue, 0.9), air.toned(air.blue, 0.74), -0.24, -0.56, 0.4);
      drawCloud(pen, white, shade, -0.13, -0.2, 0.5);
      drawCloud(pen, white, shade, 0.26, -0.08, 0.44, true);
      // A balloon looks for its way through
      pen.at(0.09, -0.42, 0.15, (balloon) => {
        balloon.ball(air.toned(air.red, 0.45), 0, 0, 0.5, 0.52, 0, 0);
        balloon.disc(air.toned(air.gold, 0.8), 0, 0, 0.27, 0.52);
        balloon.disc(air.toned(air.red, 0.45), 0, 0, 0.1, 0.52);
        for (const side of [-1, 1]) balloon.line(air.ink, 0.03, [side * 0.3, 0.42], [side * 0.12, 0.86]);
        balloon.flat(air.toned(air.red, 0.25), -0.14, 0.82, 0.28, 0.22, 0.05);
      });
    },
    outside(pen, jar, air) {
      drawCloud(pen, air.toned(air.blue, 0.99), air.toned(air.blue, 0.8), jar.mouth + 0.12, -1.02, 0.17);
    },
  },
  {
    // Sunset
    mark: 'sun',
    sky: (air) => air.toned(air.violet, 0.26),
    glow: (air) => air.toned(air.red, 0.6),
    shine: 0.85,
    jars: [0, 1, 2, 5],
    draw(pen, jar, air) {
      const sea = 0.3;
      const bands: [string, number][] = [[air.toned(air.violet, 0.36), 0.8], [air.toned(air.red, 0.42), 0.68], [air.toned(air.red, 0.56), 0.56], [air.toned(air.gold, 0.72), 0.45], [air.toned(air.gold, 0.86), 0.37]];
      for (const [color, h] of bands) {
        pen.form(color, (ctx) => {
          ctx.moveTo(-0.5, 0);
          for (let i = 0; i <= 10; i++) ctx.lineTo(-0.5 + i / 10, -h - Math.sin(i * 0.9 + h * 14) * 0.012);
          ctx.lineTo(0.5, 0);
        }, 0);
      }
      pen.disc(air.toned(air.gold, 0.95), 0, -sea - 0.03, 0.2);
      pen.disc(air.toned(air.red, 0.5), 0, -sea - 0.03, 0.165);
      for (const [x, h, w] of [[-0.16, 0.66, 0.3], [0.14, 0.61, 0.26], [0.02, 0.76, 0.24], [-0.08, 0.5, 0.2]]) pen.flat(air.toned(air.violet, 0.3), x - w / 2, -h, w, 0.022, 0.011);
      pen.flat(air.toned(air.blue, 0.24), -0.5, -sea, 1, 0.5);
      for (let i = 0; i < 8; i++) {
        const w = 0.17 * (1 - i * 0.075) * (i % 2 ? 0.7 : 1);
        pen.flat(i < 2 ? air.toned(air.gold, 0.9) : air.toned(air.red, 0.55), -w + Math.sin(i * 2.3) * 0.02, -sea + 0.014 + i * 0.034, w * 2, 0.016, 0.008);
      }
      for (const [x, y, s] of [[-0.12, -0.86, 0.045], [0.02, -0.9, 0.034]]) pen.curve(air.ink, 0.01, [[x - s, y - s * 0.3], [x - s * 0.4, y - s * 0.55], [x, y], [x + s * 0.4, y - s * 0.55], [x + s, y - s * 0.3]]);
    },
  },
  {
    // Rainbow
    mark: 'bow',
    sky: (air) => air.toned(air.blue, 0.68),
    glow: (air) => air.toned(air.green, 0.7),
    shine: 0.6,
    jars: [0, 2, 4],
    draw(pen, jar, air, rand) {
      const w = jar.half(0.4);
      const bands = [air.toned(air.red, 0.42), air.toned(air.red, 0.62), air.toned(air.gold, 0.84), air.toned(air.green, 0.52), air.toned(air.blue, 0.36), air.toned(air.violet, 0.26)];
      for (let i = 0; i < 12; i++) {
        const [a, b] = rolls(rand, 2);
        const x = (a * 2 - 1) * 0.4;
        pen.line(withAlpha(air.pale, 0.75), 0.007, [x, -0.5 - b * 0.45], [x - 0.012, -0.44 - b * 0.45]);
      }
      const draw = (r: number, tall: number, band: number, colors: readonly string[]) =>
        [...colors, air.toned(air.blue, 0.76)].forEach((color, i) => pen.disc(color, 0, -0.2, r - i * band, (r - i * band) * tall));
      draw(w * 0.93, 1.72, 0.036, bands);
      drawCloud(pen, air.pale, air.toned(air.blue, 0.82), -w * 0.62, -0.13, 0.36);
      drawCloud(pen, air.pale, air.toned(air.blue, 0.82), w * 0.62, -0.12, 0.38, true);
      drawCloud(pen, air.pale, air.toned(air.blue, 0.84), 0, -0.05, 0.46);
      drawCloud(pen, air.pale, air.toned(air.blue, 0.84), 0.03, -0.92, 0.26);
    },
  },
  {
    // Fog
    mark: 'cloud',
    sky: (air) => air.toned(air.blue, 0.4),
    glow: (air) => air.toned(air.blue, 0.9),
    shine: 0.35,
    jars: [0, 1, 2, 4],
    draw(pen, jar, air, rand) {
      pen.disc(air.toned(air.gold, 0.8), 0.07, -0.78, 0.075);
      for (let i = 0; i < 5; i++) {
        const h = 0.72 - i * 0.135;
        const [a, b] = rolls(rand, 2);
        const w = jar.half(h);
        for (const [side, s] of [[-0.62 + a * 0.3, 0.25], [0.1 + b * 0.25, 0.3], [0.72, 0.21]]) drawFir(pen, air.toned(air.blue, 0.46 - i * 0.08), side * w, -h + 0.12, s - 0.03 + i * 0.012);
        const color = lerpColor(air.toned(air.blue, 0.62), air.pale, i / 5);
        pen.form(color, (ctx) => {
          const line = Array.from({ length: 8 }, (_, k): Dot => [-0.5 + k / 7, -h + Math.sin(k * 1.9 + a * 6) * 0.03]);
          traceSmooth(ctx, line, false);
          ctx.lineTo(0.5, 0.05);
          ctx.lineTo(-0.5, 0.05);
          ctx.closePath();
        }, 0);
        for (const side of [a * 2 - 1, b * 2 - 1]) pen.flat(lerpColor(color, air.pale, 0.55), side * w - 0.1, -h + 0.075, 0.2, 0.02, 0.01);
      }
    },
    outside(pen, jar, air) {
      // It creeps out under the lid and down the glass
      const [white, shade] = [air.toned(air.blue, 0.97), air.toned(air.blue, 0.78)];
      const drops = [[0.985, 0.6, 0.05], [0.97, 1, 0.058], [0.89, 1.02, 0.056], [0.81, 1, 0.062], [0.73, 1, 0.05], [0.665, 1, 0.034]];
      for (const [color, dx, dy, by] of [[shade, 0.008, 0.012, 1], [white, 0, -0.006, 0.86]] as const) {
        for (const [h, out, r] of drops) pen.disc(color, jar.half(h) * out + 0.012 + dx, -h + dy, r * by);
      }
    },
  },
  {
    // Northern lights
    mark: 'swirl',
    sky: (air) => air.toned(air.violet, 0.1),
    glow: (air) => air.toned(air.green, 0.65),
    shine: 0.75,
    jars: [0, 1, 4, 5],
    draw(pen, jar, air, rand) {
      for (let i = 0; i < 18; i++) {
        const [a, b, c] = rolls(rand, 3);
        pen.disc(air.pale, (a * 2 - 1) * 0.4, -0.25 - b * 0.7, 0.004 + c * 0.005);
      }
      const { ctx } = pen;
      const curtains: [string, number, number, number][] = [[air.toned(air.violet, 0.42), 0.62, 0.3, 0.4], [air.toned(air.green, 0.6), 0.42, 0.34, 2.2], [air.toned(air.green, 0.8), 0.27, 0.23, 4.1]];
      for (const [color, foot, tall, way] of curtains) {
        const n = 44;
        for (const [alpha, part] of [[0.42, 1], [0.55, 0.62], [0.9, 0.26]]) {
          ctx.fillStyle = withAlpha(color, alpha);
          ctx.beginPath();
          for (let i = 0; i < n; i++) {
            const t = i / n;
            const x = -0.42 + t * 0.84;
            const y = -foot - Math.sin(t * 7 + way) * 0.07 - Math.sin(t * 3 + way) * 0.03;
            const up = tall * part * (0.62 + 0.38 * Math.sin(i * 2.4 + way) * Math.sin(i * 0.9));
            ctx.rect(x, y - up, 0.84 / n + 0.001, up);
          }
          ctx.fill();
        }
      }
      drawGround(pen, air.toned(air.blue, 0.86), jar, 0.14, [0.03, 0.06, 0.01, 0.05, 0.02]);
      drawGround(pen, air.toned(air.blue, 0.68), jar, 0.08, [0.02, 0, 0.03, 0.02, 0.05]);
      for (const [x, s] of [[-0.18, 0.17], [-0.1, 0.12], [0.15, 0.2]]) drawFir(pen, air.toned(air.green, 0.1), x, -0.1, s);
    },
  },
  {
    // Heat haze
    mark: 'sun',
    sky: (air) => air.toned(air.gold, 0.76),
    glow: (air) => air.toned(air.red, 0.62),
    shine: 0.8,
    jars: [0, 1, 2],
    draw(pen, jar, air) {
      pen.disc(air.toned(air.gold, 0.88), 0.05, -0.74, 0.19);
      pen.disc(air.toned(air.gold, 0.99), 0.05, -0.74, 0.13);
      drawGround(pen, air.toned(air.red, 0.6), jar, 0.34, [0.02, 0.09, 0.02, -0.03, 0.05]);
      drawGround(pen, air.toned(air.red, 0.48), jar, 0.22, [0.1, 0.02, 0, 0.06, 0.02]);
      // Everything that stands here shivers
      const shiver = (y: number) => Math.sin(y * 46) * 0.015;
      const stem = (x: number, foot: number, top: number, r: number) => {
        pen.form(air.toned(air.green, 0.26), (ctx) => {
          const n = 12;
          for (let i = 0; i <= n; i++) ctx.lineTo(x - r + shiver(mix(foot, top, i / n)), -mix(foot, top, i / n));
          ctx.arc(x + shiver(top), -top, r, Math.PI, TAU);
          for (let i = n; i >= 0; i--) ctx.lineTo(x + r + shiver(mix(foot, top, i / n)), -mix(foot, top, i / n));
        }, 0);
      };
      stem(-0.06, 0.16, 0.5, 0.042);
      pen.curve(air.toned(air.green, 0.26), 0.052, [[-0.06, -0.3], [-0.15, -0.31], [-0.165, -0.42]]);
      pen.curve(air.toned(air.green, 0.26), 0.052, [[-0.06, -0.25], [0.035, -0.27], [0.05, -0.38]]);
      for (const h of [0.24, 0.32, 0.4, 0.48]) pen.line(air.toned(air.green, 0.6), 0.008, [-0.075 + shiver(h), -h], [-0.045 + shiver(h), -h - 0.012]);
      drawGround(pen, air.toned(air.red, 0.36), jar, 0.1, [0.02, 0.07, 0.08, 0.02, 0.0]);
      for (let i = 0; i < 5; i++) {
        const x = -0.26 + i * 0.13;
        pen.curve(withAlpha(air.pale, 0.72), 0.016, Array.from({ length: 9 }, (_, k): Dot => [x + Math.sin(k * 1.55 + i) * 0.017, -0.42 - (i % 2) * 0.09 - k * 0.032]));
      }
    },
  },
  {
    // Snow
    mark: 'flake',
    sky: (air) => air.toned(air.blue, 0.3),
    glow: (air) => air.toned(air.blue, 0.9),
    shine: 0.45,
    jars: [0, 2, 3, 4],
    draw(pen, jar, air, rand) {
      drawGround(pen, air.toned(air.blue, 0.5), jar, 0.3, [0.13, 0.04, 0.07, 0.01, 0.12]);
      drawFir(pen, air.toned(air.green, 0.16), -0.14, -0.19, 0.36, air.pale);
      drawFir(pen, air.toned(air.green, 0.16), 0.2, -0.17, 0.27, air.pale);
      drawGround(pen, air.toned(air.blue, 0.82), jar, 0.2, [0.16, 0.05, 0.02, 0.05, 0.15]);
      drawGround(pen, air.pale, jar, 0.12, [0.17, 0.03, 0.04, 0.0, 0.13]);
      for (let i = 0; i < 30; i++) {
        const [a, b, c, d] = rolls(rand, 4);
        const h = 0.24 + b * 0.72;
        const x = (a * 2 - 1) * (jar.half(h) - 0.02);
        drawFlake(pen, air.pale, x, -h, i < 7 ? 0.034 + c * 0.018 : 0.007 + c * 0.009, d);
      }
    },
    outside(pen, jar, air) {
      for (const side of [-1, 1]) {
        pen.form(air.pale, (ctx) => {
          const x = side * jar.half(0.03);
          ctx.moveTo(x - side * 0.05, 0.03);
          ctx.quadraticCurveTo(x, -0.09, x + side * 0.05, -0.035);
          ctx.quadraticCurveTo(x + side * 0.12, 0.02, x + side * 0.16, 0.03);
        }, 0);
      }
    },
  },
  {
    // Hard frost
    mark: 'flake',
    sky: (air) => air.toned(air.blue, 0.46),
    glow: (air) => air.toned(air.blue, 0.85),
    shine: 0.5,
    jars: [0, 1, 2, 5],
    draw(pen, jar, air) {
      pen.disc(air.toned(air.blue, 0.6), 0, -0.45, 0.27, 0.36);
      pen.disc(air.toned(air.blue, 0.74), 0, -0.45, 0.16, 0.24);
      const { ctx } = pen;
      const strokes: [number, Dot, Dot][] = [];
      const grow = (x: number, y: number, way: number, long: number, level: number) => {
        const end: Dot = [x + Math.cos(way) * long, y + Math.sin(way) * long];
        strokes.push([level, [x, y], end]);
        if (level >= 2 || long * pen.pixel < 8) return;
        for (let i = 1; i <= 6; i++) {
          const t = i / 6.6;
          for (const side of [-1, 1]) grow(mix(x, end[0], t), mix(y, end[1], t), way + side * 0.95, long * 0.42 * (1 - t * 0.7), level + 1);
        }
      };
      for (const side of [-1, 1]) {
        const w = (h: number) => side * jar.half(h);
        const inward = side < 0 ? 0 : Math.PI;
        grow(w(0.06), -0.03, inward - side * -0.9, 0.42, 0);
        grow(w(0.42), -0.42, inward - side * -0.45, 0.25, 0);
        grow(w(0.7), -0.72, inward + side * -0.35, 0.24, 0);
      }
      for (const [level, width] of [[0, 0.019], [1, 0.011], [2, 0.007]]) {
        ctx.strokeStyle = level === 2 ? air.toned(air.blue, 0.86) : air.pale;
        ctx.lineWidth = Math.max(width, 0.7 / pen.pixel);
        ctx.lineCap = 'round';
        ctx.beginPath();
        for (const [l, a, b] of strokes) {
          if (l !== level) continue;
          ctx.moveTo(...a);
          ctx.lineTo(...b);
        }
        ctx.stroke();
      }
    },
    outside(pen, jar, air) {
      for (let i = 0; i < 7; i++) {
        const x = mix(-jar.mouth - 0.01, jar.mouth + 0.01, i / 6);
        const long = [0.11, 0.07, 0.15, 0.06, 0.1, 0.17, 0.08][i];
        pen.facet(air.toned(air.blue, i % 2 ? 0.8 : 0.96), [x - 0.022, -0.99], [x + 0.022, -0.99], [x, -0.99 + long]);
      }
    },
  },
  {
    // Steady rain
    mark: 'drop',
    sky: (air) => air.toned(air.blue, 0.42),
    glow: (air) => air.toned(air.blue, 0.6),
    shine: 0.3,
    jars: [0, 1, 2, 4],
    draw(pen, jar, air, rand) {
      const { ctx } = pen;
      ctx.strokeStyle = air.toned(air.blue, 0.76);
      ctx.lineWidth = Math.max(0.009, 0.8 / pen.pixel);
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < 46; i++) {
        const [a, b, c] = rolls(rand, 3);
        const x = (a * 2 - 1) * 0.42;
        const y = -0.28 - b * 0.62;
        ctx.moveTo(x, y);
        ctx.lineTo(x - 0.014, y + 0.045 + c * 0.05);
      }
      ctx.stroke();
      drawCloud(pen, air.toned(air.blue, 0.66), air.toned(air.blue, 0.5), -0.17, -0.74, 0.42);
      drawCloud(pen, air.toned(air.blue, 0.72), air.toned(air.blue, 0.54), 0.18, -0.78, 0.42, true);
      drawCloud(pen, air.toned(air.blue, 0.86), air.toned(air.blue, 0.64), 0, -0.9, 0.42);
      // The jar fills up, and a paper boat takes its chance
      const boat: Dot = [0.05, -0.29];
      pen.facet(air.pale, [boat[0] - 0.055, boat[1] - 0.02], [boat[0], boat[1] - 0.13], [boat[0] + 0.055, boat[1] - 0.02]);
      pen.facet(air.toned(air.blue, 0.82), [boat[0], boat[1] - 0.13], [boat[0] + 0.055, boat[1] - 0.02], [boat[0], boat[1] - 0.02]);
      pen.facet(air.pale, [boat[0] - 0.13, boat[1] - 0.045], [boat[0] - 0.07, boat[1] + 0.04], [boat[0] + 0.07, boat[1] + 0.04], [boat[0] + 0.13, boat[1] - 0.045], [boat[0], boat[1] - 0.015]);
      drawGround(pen, air.toned(air.blue, 0.28), jar, 0.26, [0.0, 0.012, 0, 0.012, 0]);
      drawGround(pen, air.toned(air.blue, 0.2), jar, 0.17, [0.012, 0, 0.012, 0, 0.012]);
      for (const [x, h, r] of [[-0.18, 0.21, 0.07], [0.19, 0.22, 0.06], [-0.02, 0.13, 0.08], [0.21, 0.09, 0.05]]) {
        ctx.strokeStyle = air.toned(air.blue, 0.72);
        ctx.lineWidth = Math.max(0.007, 0.7 / pen.pixel);
        ctx.beginPath();
        ctx.ellipse(x, -h, r, r * 0.28, 0, 0, TAU);
        ctx.stroke();
      }
      drawBeads(pen, jar, air, rand, 12);
    },
  },
  {
    // Gale
    mark: 'swirl',
    sky: (air) => air.toned(air.green, 0.7),
    glow: (air) => air.toned(air.green, 0.75),
    shine: 0.35,
    jars: [0, 2, 4],
    draw(pen, jar, air, rand) {
      drawGround(pen, air.toned(air.green, 0.46), jar, 0.17, [0.0, 0.03, 0.05, 0.03, 0.06]);
      // A tree that gives in
      const wood = air.toned(air.red, 0.18);
      pen.curve(wood, 0.036, [[-0.13, -0.14], [-0.13, -0.28], [-0.06, -0.41], [0.08, -0.49]]);
      for (const [a, b, c] of [[[-0.1, -0.35], [0.02, -0.37], [0.14, -0.36]], [[-0.05, -0.42], [0.02, -0.53], [0.15, -0.58]], [[-0.12, -0.29], [-0.03, -0.29], [0.06, -0.26]]] as Dot[][]) pen.curve(wood, 0.018, [a, b, c]);
      for (const [x, y, s] of [[0.14, -0.49, 0.13], [0.18, -0.58, 0.1], [0.2, -0.38, 0.1], [0.07, -0.55, 0.09]]) pen.disc(air.toned(air.gold, 0.6), x, y, s, s * 0.5, -0.2);
      for (const [x, y, s] of [[0.16, -0.5, 0.08], [0.21, -0.595, 0.06]]) pen.disc(air.toned(air.gold, 0.78), x, y, s, s * 0.4, -0.2);
      const gust = (x: number, y: number, long: number, r: number, width: number) => {
        const { ctx } = pen;
        ctx.strokeStyle = air.pale;
        ctx.lineWidth = Math.max(width, 0.8 / pen.pixel);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.bezierCurveTo(x + long * 0.3, y - 0.04, x + long * 0.6, y + 0.04, x + long, y);
        ctx.arc(x + long, y - r, r, Math.PI / 2, -Math.PI * 0.95, true);
        ctx.stroke();
      };
      gust(-0.34, -0.7, 0.4, 0.075, 0.026);
      gust(-0.36, -0.57, 0.24, 0.045, 0.018);
      gust(-0.3, -0.24, 0.42, 0.05, 0.02);
      gust(-0.16, -0.86, 0.22, 0.045, 0.018);
      for (let i = 0; i < 11; i++) {
        const [a, b, c] = rolls(rand, 3);
        const h = 0.22 + b * 0.68;
        drawLeaf(pen, air.toned([air.red, air.gold, air.red][i % 3], [0.4, 0.76, 0.28][i % 3]), (a * 2 - 1) * (jar.half(h) - 0.05), -h, 0.06 + c * 0.03, c * 5);
      }
    },
  },
  {
    // Hail
    mark: 'drop',
    sky: (air) => air.toned(air.violet, 0.36),
    glow: (air) => air.toned(air.violet, 0.7),
    shine: 0.3,
    jars: [0, 1, 2, 4],
    draw(pen, jar, air, rand) {
      const stone = (x: number, y: number, r: number) => {
        pen.disc(air.toned(air.blue, 0.66), x, y, r);
        pen.disc(air.pale, x - r * 0.14, y - r * 0.16, r * 0.78);
      };
      for (let i = 0; i < 13; i++) {
        const [a, b, c] = rolls(rand, 3);
        const h = 0.3 + b * 0.42;
        const x = (a * 2 - 1) * (jar.half(h) - 0.05);
        const r = 0.018 + c * 0.018;
        pen.line(withAlpha(air.pale, 0.4), r * 1.1, [x + 0.02, -h - 0.14], [x, -h]);
        stone(x, -h, r);
      }
      // Stones that jump back up
      for (const [x, way] of [[-0.12, -1], [0.1, 1]]) {
        pen.arc(withAlpha(air.pale, 0.6), 0.009, x + way * 0.07, -0.2, 0.08, Math.PI, TAU);
        stone(x + way * 0.15, -0.23, 0.026);
      }
      drawCloud(pen, air.toned(air.violet, 0.5), air.toned(air.violet, 0.28), -0.18, -0.76, 0.46);
      drawCloud(pen, air.toned(air.violet, 0.56), air.toned(air.violet, 0.3), 0.18, -0.8, 0.44, true);
      drawCloud(pen, air.toned(air.violet, 0.7), air.toned(air.violet, 0.42), 0, -0.93, 0.42);
      for (let row = 0; row < 3; row++) {
        const h = 0.14 - row * 0.055;
        const w = jar.half(h) - 0.03;
        for (let i = 0; i < 9; i++) stone(mix(-w, w, (i + (row % 2) * 0.5) / 8.5), -h - Math.sin(i * 2.7 + row) * 0.014, 0.04 + Math.sin(i * 4.1 + row) * 0.006);
      }
    },
    outside(pen, jar, air) {
      // Two sticking plasters keep the glass together
      const x = jar.half(0.5) - 0.1;
      for (const turn of [0.75, -0.75]) {
        pen.at(x, -0.5, 1, (p) => {
          p.box(air.toned(air.gold, 0.78), -0.075, -0.022, 0.15, 0.044, 0.022, 0.012);
          p.flat(air.toned(air.gold, 0.62), -0.024, -0.022, 0.048, 0.044);
        }, turn);
      }
    },
  },
  {
    // High sea
    mark: 'wave',
    sky: (air) => air.toned(air.blue, 0.74),
    glow: (air) => air.toned(air.blue, 0.7),
    shine: 0.45,
    jars: [0, 2, 4],
    draw(pen, jar, air) {
      const [dark, mid, foam] = [air.toned(air.blue, 0.2), air.toned(air.blue, 0.36), air.pale];
      drawCloud(pen, air.pale, air.toned(air.blue, 0.86), 0.17, -0.88, 0.32);
      drawGround(pen, mid, jar, 0.3, [0.1, 0.0, 0.05, 0.12, 0.1]);
      // The breaker rises along the glass and curls at the shoulder
      pen.form(dark, (ctx) => {
        ctx.moveTo(-0.46, 0.02);
        ctx.lineTo(-0.46, -0.62);
        ctx.bezierCurveTo(-0.32, -0.86, 0.0, -0.86, 0.13, -0.64);
        ctx.bezierCurveTo(0.17, -0.56, 0.12, -0.5, 0.06, -0.52);
        ctx.bezierCurveTo(0.02, -0.62, -0.1, -0.62, -0.13, -0.48);
        ctx.bezierCurveTo(-0.16, -0.3, 0.02, -0.2, 0.46, -0.2);
        ctx.lineTo(0.46, 0.02);
      }, 0);
      for (const [a, b, c, d] of [[[-0.42, -0.5], [-0.3, -0.72], [-0.08, -0.76], [0.06, -0.64]], [[-0.42, -0.36], [-0.28, -0.6], [-0.14, -0.66], [-0.02, -0.64]], [[-0.4, -0.2], [-0.27, -0.42], [-0.22, -0.52], [-0.14, -0.6]], [[-0.36, -0.08], [-0.22, -0.26], [-0.05, -0.17], [0.4, -0.12]]] as Dot[][]) pen.curve(air.toned(air.blue, 0.52), 0.02, [a, b, c, d]);
      for (const [x, y, r] of [[-0.4, -0.67, 0.05], [-0.3, -0.755, 0.05], [-0.18, -0.8, 0.052], [-0.06, -0.79, 0.052], [0.05, -0.735, 0.052], [0.13, -0.65, 0.05], [0.14, -0.56, 0.042], [0.09, -0.505, 0.034]]) pen.disc(foam, x, y, r);
      for (const [x, y, r] of [[0.2, -0.5, 0.017], [0.23, -0.6, 0.014], [0.13, -0.43, 0.014], [0.18, -0.72, 0.012]]) pen.disc(foam, x, y, r);
      pen.at(0.2, -0.27, 0.26, (boat) => {
        boat.facet(air.pale, [0.02, -0.82], [0.02, -0.16], [0.42, -0.16]);
        boat.facet(air.toned(air.gold, 0.78), [-0.04, -0.7], [-0.04, -0.16], [-0.34, -0.16]);
        boat.form(air.toned(air.red, 0.4), (ctx) => {
          ctx.moveTo(-0.5, -0.12);
          ctx.lineTo(0.5, -0.12);
          ctx.quadraticCurveTo(0.36, 0.14, 0.2, 0.14);
          ctx.lineTo(-0.28, 0.14);
          ctx.quadraticCurveTo(-0.44, 0.08, -0.5, -0.12);
        }, 0);
      }, -0.22);
      drawGround(pen, mid, jar, 0.13, [0.06, 0.03, 0.09, 0.04, 0.1]);
      pen.curve(foam, 0.018, [[-0.42, -0.19], [-0.2, -0.155], [0, -0.22], [0.2, -0.17], [0.42, -0.23]]);
      drawGround(pen, dark, jar, 0.05, [0.03, 0.05, 0.02, 0.05, 0.03]);
    },
  },
  {
    // Whirlwind
    mark: 'swirl',
    sky: (air) => air.toned(air.gold, 0.6),
    glow: (air) => air.toned(air.gold, 0.7),
    shine: 0.4,
    jars: [3, 5],
    draw(pen, jar, air, rand) {
      drawGround(pen, air.toned(air.green, 0.4), jar, 0.12, [0.03, 0.01, 0.02, 0.01, 0.04]);
      const n = 26;
      const at = (t: number) => {
        const h = 0.1 + t * 0.92;
        // The neck squeezes the funnel and pushes it to one side
        const r = Math.min(0.035 + 0.27 * t ** 0.85, jar.half(h) * 0.8);
        return { x: Math.sin(t * 6.4) * 0.055 * (1 - t * 0.4), y: -h, r };
      };
      const [dark, mid, light] = [air.toned(air.violet, 0.24), air.toned(air.violet, 0.42), air.toned(air.violet, 0.8)];
      pen.form(mid, (ctx) => {
        for (let i = 0; i <= n; i++) ctx.lineTo(at(i / n).x - at(i / n).r, at(i / n).y);
        for (let i = n; i >= 0; i--) ctx.lineTo(at(i / n).x + at(i / n).r, at(i / n).y);
      }, 0);
      const { ctx } = pen;
      ctx.lineCap = 'round';
      for (let i = 0; i < 17; i++) {
        const { x, y, r } = at(i / 17 + 0.02);
        ctx.strokeStyle = i % 3 === 0 ? light : i % 3 === 1 ? dark : air.pale;
        ctx.lineWidth = Math.max(0.012 + r * 0.05, 0.8 / pen.pixel);
        ctx.beginPath();
        ctx.ellipse(x, y, r * 1.04, r * 0.24, -0.06, (i % 3) * 0.35 - 0.25, Math.PI * (0.8 + (i % 2) * 0.2));
        ctx.stroke();
      }
      for (const [x, r] of [[-0.12, 0.05], [-0.05, 0.065], [0.05, 0.06], [0.12, 0.045]]) pen.disc(air.toned(air.gold, 0.86), x, -0.1, r, r * 0.7);
      // What it has picked up on its way
      for (let i = 0; i < 6; i++) {
        const [a, b, c] = rolls(rand, 3);
        const h = 0.24 + b * 0.32;
        drawLeaf(pen, air.toned(i % 2 ? air.green : air.red, 0.34), (i % 2 ? 1 : -1) * (jar.half(h) * (0.62 + a * 0.24)), -h, 0.07, c * 6);
      }
      pen.at(-0.2, -0.5, 0.15, (brolly) => {
        brolly.form(air.toned(air.red, 0.42), (c) => {
          c.arc(0, 0, 0.5, Math.PI, TAU);
          c.quadraticCurveTo(0.33, -0.12, 0.17, 0);
          c.quadraticCurveTo(0, -0.12, -0.17, 0);
          c.quadraticCurveTo(-0.33, -0.12, -0.5, 0);
        }, 0);
        brolly.line(air.ink, 0.06, [0, -0.5], [0, 0.5]);
        brolly.arc(air.ink, 0.06, 0.09, 0.5, 0.09, 0, Math.PI);
      }, -0.7);
      pen.at(0.2, -0.36, 0.12, (hat) => {
        hat.disc(air.ink, 0, 0, 0.5, 0.13);
        hat.flat(air.ink, -0.27, -0.42, 0.54, 0.42, 0.06);
        hat.flat(air.toned(air.gold, 0.8), -0.27, -0.16, 0.54, 0.1);
      }, 0.6);
    },
  },
  {
    // Thunderstorm
    mark: 'bolt',
    sky: (air) => air.toned(air.violet, 0.2),
    glow: (air) => air.toned(air.gold, 0.86),
    shine: 0.95,
    jars: [0, 1, 2, 4],
    draw(pen, jar, air, rand) {
      const flash = air.toned(air.gold, 0.95);
      pen.facet(air.toned(air.violet, 0.34), [-0.1, -0.7], [0.14, -0.7], [0.36, 0], [-0.3, 0]);
      const { ctx } = pen;
      ctx.strokeStyle = air.toned(air.blue, 0.6);
      ctx.lineWidth = Math.max(0.008, 0.8 / pen.pixel);
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < 26; i++) {
        const [a, b, c] = rolls(rand, 3);
        const [x, y] = [(a * 2 - 1) * 0.44, -0.16 - b * 0.5];
        ctx.moveTo(x, y);
        ctx.lineTo(x - 0.03, y + 0.07 + c * 0.03);
      }
      ctx.stroke();
      drawGround(pen, air.toned(air.blue, 0.1), jar, 0.12, [0.03, 0.0, 0.02, 0.0, 0.03]);
      pen.disc(air.toned(air.gold, 0.6), 0.04, -0.12, 0.17, 0.035);
      pen.disc(flash, 0.04, -0.12, 0.1, 0.02);
      drawBolt(pen, flash, [[0.02, -0.72], [-0.07, -0.54], [0.05, -0.5], [-0.02, -0.34], [0.09, -0.31], [0.04, -0.12]], 0.052);
      drawBolt(pen, flash, [[0.04, -0.49], [0.14, -0.42], [0.13, -0.36], [0.25, -0.27]], 0.022);
      drawBolt(pen, flash, [[-0.05, -0.53], [-0.13, -0.47], [-0.12, -0.42], [-0.21, -0.32]], 0.02);
      for (const [x, y, w, tone, mirror] of [[-0.24, -0.63, 0.46, 0.34, 0], [0.24, -0.66, 0.46, 0.4, 1], [-0.02, -0.74, 0.5, 0.48, 0], [0.12, -0.89, 0.4, 0.38, 1], [-0.13, -0.91, 0.36, 0.56, 0]]) drawCloud(pen, air.toned(air.violet, tone), air.toned(air.violet, tone * 0.5), x, y, w, mirror === 1);
      drawBeads(pen, jar, air, rand, 5, 0.5);
    },
  },
];

// ── Lids, glass and tags ─────────

function drawLid(pen: Pen, jar: Jar, kind: number, air: Air, tint: string, tint2: string, metal: string, wood: string) {
  const m = jar.mouth + 0.012;
  if (kind === 0) {
    // Screw lid
    pen.box(metal, -m - 0.02, -1.085, m * 2 + 0.04, 0.1, 0.018);
    if (pen.pixel > 90) for (let i = 0; i < 9; i++) pen.line(deep(pen.look, metal, 0.35), 0.008, [mix(-m, m, (i + 0.5) / 9), -1.062], [mix(-m, m, (i + 0.5) / 9), -1.008]);
    pen.flat(light(pen.look, metal, 0.55), -m, -1.08, m * 2, 0.014, 0.007);
  } else if (kind === 1) {
    // Cloth, tied with a string
    const w = m + 0.075;
    pen.form(tint, (ctx) => {
      ctx.moveTo(-m - 0.01, -1.0);
      ctx.bezierCurveTo(-m - 0.03, -1.13, m + 0.03, -1.13, m + 0.01, -1.0);
      ctx.lineTo(w, -0.915);
      const n = 6;
      for (let i = 0; i < n; i++) {
        const x = mix(w, -w, (i + 1) / n);
        ctx.quadraticCurveTo(x + w / n, -0.875, x, -0.918);
      }
      ctx.closePath();
    });
    if (pen.pixel > 90) for (const [x, y] of [[-0.6, -1.045], [-0.2, -1.07], [0.2, -1.05], [0.6, -1.04], [0.02, -1.02], [-0.42, -1.0], [0.44, -1.0], [-0.75, -0.94], [-0.3, -0.93], [0.15, -0.94], [0.62, -0.935]]) pen.disc(tint2, x * m, y, 0.014);
    pen.line(tint2, 0.02, [-m - 0.012, -0.995], [m + 0.012, -0.995]);
    pen.curve(tint2, 0.013, [[m * 0.3, -0.99], [m * 0.3 + 0.05, -1.035], [m * 0.3 + 0.07, -1.0], [m * 0.3, -0.99], [m * 0.3 - 0.06, -1.03], [m * 0.3 - 0.07, -0.995], [m * 0.3, -0.99], [m * 0.3 + 0.03, -0.93]]);
  } else if (kind === 2) {
    // Cork
    pen.poly(wood, [[-m + 0.012, -0.985], [-m - 0.004, -1.09], [m + 0.004, -1.09], [m - 0.012, -0.985]]);
    for (const [x, y] of [[-0.5, -1.05], [0.1, -1.03], [0.55, -1.06]]) pen.disc(deep(pen.look, wood, 0.35), x * m, y, 0.011, 0.007);
  } else if (kind === 3) {
    // Glass lid with a clamp
    pen.ball(light(pen.look, metal, 0.5), 0, -1.075, m * 0.75, 0.05);
    pen.box(light(pen.look, metal, 0.35), -m - 0.012, -1.05, m * 2 + 0.024, 0.05, 0.02);
    pen.box(air.toned(air.red, 0.5), -m, -1.006, m * 2, 0.02, 0.01, 0.012);
    pen.curve(metal, 0.016, [[m + 0.01, -0.9], [m + 0.05, -0.98], [m + 0.03, -1.07], [m * 0.6, -1.12], [0, -1.125], [-m * 0.6, -1.12], [-m - 0.03, -1.07], [-m - 0.045, -0.98]]);
    pen.box(metal, m + 0.012, -0.96, 0.03, 0.1, 0.012, 0.012);
  } else {
    // Wooden lid with a knob
    pen.ball(wood, 0, -1.115, 0.038);
    pen.box(wood, -m - 0.025, -1.075, m * 2 + 0.05, 0.075, 0.03);
    pen.line(deep(pen.look, wood, 0.3), 0.009, [-m, -1.04], [m, -1.035]);
  }
}

function drawMark(pen: Pen, mark: Mark, color: string) {
  const { ctx } = pen;
  switch (mark) {
    case 'sun':
      pen.disc(color, 0, 0, 0.22);
      for (let i = 0; i < 8; i++) pen.line(color, 0.09, [Math.cos(i * 0.785) * 0.33, Math.sin(i * 0.785) * 0.33], [Math.cos(i * 0.785) * 0.45, Math.sin(i * 0.785) * 0.45]);
      break;
    case 'moon':
      pen.form(color, () => {
        ctx.arc(0, 0, 0.4, 0.9, 5.0);
        ctx.quadraticCurveTo(-0.22, 0.05, 0.25, 0.31);
      }, 0);
      break;
    case 'cloud':
      drawCloud(pen, color, color, 0, 0.13, 0.95);
      break;
    case 'drop':
      pen.form(color, () => {
        ctx.arc(0, 0.12, 0.28, 0, Math.PI);
        ctx.quadraticCurveTo(-0.26, -0.12, 0, -0.45);
        ctx.quadraticCurveTo(0.26, -0.12, 0.28, 0.12);
      }, 0);
      break;
    case 'bolt':
      pen.facet(color, [0.12, -0.48], [-0.28, 0.08], [-0.03, 0.08], [-0.12, 0.48], [0.28, -0.1], [0.03, -0.1]);
      break;
    case 'flake':
      for (let i = 0; i < 3; i++) pen.line(color, 0.09, [Math.cos(i * 1.047) * 0.42, Math.sin(i * 1.047) * 0.42], [-Math.cos(i * 1.047) * 0.42, -Math.sin(i * 1.047) * 0.42]);
      break;
    case 'swirl':
      pen.curve(color, 0.1, [[-0.42, 0.28], [0.15, 0.3], [0.36, 0.02], [0.12, -0.24], [-0.14, -0.08], [0.02, 0.08]]);
      break;
    case 'wave':
      for (const y of [-0.16, 0.16]) pen.curve(color, 0.1, [[-0.42, y + 0.06], [-0.2, y - 0.1], [0, y + 0.06], [0.2, y - 0.1], [0.42, y + 0.06]]);
      break;
    case 'bow':
      for (const r of [0.42, 0.24]) pen.arc(color, 0.11, 0, 0.22, r, Math.PI, TAU);
      break;
  }
}

function drawJar(pen: Pen, jar: Jar, weather: Weather, air: Air, rand: Rand, trim: { lid: number; tint: string; tint2: string; metal: string; wood: string; tag: number }) {
  const { ctx, pixel } = pen;
  const { pale } = air;
  const glass = (c: Ctx) => {
    for (const point of jar.outline) c.lineTo(...point);
    c.closePath();
  };
  const sky = weather.sky(air);
  pen.form(sky, glass, 0.034, air.toned(air.blue, 0.9));
  pen.clip(glass, () => weather.draw(pen, jar, air, rand));
  pen.clip(glass, () => {
    // Thick foot and shine
    ctx.fillStyle = withAlpha(pale, 0.35);
    ctx.fillRect(-0.5, -0.028, 1, 0.04);
    const shine = (side: number, from: number, to: number, width: number, alpha: number) => {
      ctx.strokeStyle = withAlpha(pale, alpha);
      ctx.lineWidth = Math.max(width, 0.8 / pixel);
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i <= 10; i++) {
        const h = mix(from, to, i / 10);
        ctx.lineTo(side * (jar.half(h) - 0.045), -h);
      }
      ctx.stroke();
    };
    shine(-1, 0.3, 0.68, 0.026, 0.62);
    shine(-1, 0.2, 0.225, 0.026, 0.62);
    shine(1, 0.12, 0.5, 0.012, 0.42);
  });
  ctx.strokeStyle = air.toned(air.blue, 0.93);
  ctx.lineWidth = Math.max(0.017, 1 / pixel);
  ctx.beginPath();
  glass(ctx);
  ctx.stroke();
  if (weather.mark !== 'flake' || trim.lid !== 1) weather.outside?.(pen, jar, air, rand);
  drawLid(pen, jar, trim.lid, air, trim.tint, trim.tint2, trim.metal, trim.wood);
  if (trim.lid === 1 && weather.mark === 'flake') weather.outside?.(pen, jar, air, rand);

  // Paper tag on a string
  const side = trim.tag < 0.5 ? -1 : 1;
  const knot: Dot = [side * jar.half(0.95) * 0.86, -0.94];
  const tag: Dot = [side * (jar.half(0.72) * 0.78), -0.7];
  if (trim.lid !== 1) pen.line(trim.tint, 0.014, [-jar.half(0.94) - 0.01, -0.945], [jar.half(0.94) + 0.01, -0.945]);
  pen.line(trim.tint, 0.01, knot, tag);
  pen.at(...tag, 0.15, (paper) => {
    paper.poly(pale, [[-0.42, 0.05], [-0.18, -0.12], [0.18, -0.12], [0.42, 0.05], [0.42, 0.98], [-0.42, 0.98]], 0.09);
    paper.disc(air.ink, 0, 0.0, 0.055);
    paper.at(0, 0.53, 0.64, (icon) => drawMark(icon, weather.mark, air.toned(weather.mark === 'sun' || weather.mark === 'bolt' ? air.red : air.blue, 0.3)));
  }, side * -0.1);
}

// ── Things between the jars, one unit tall ─────────

const CLUTTER: readonly ((pen: Pen, a: string, b: string, metal: string, wood: string) => void)[] = [
  // Watering can
  (pen, a, b) => {
    pen.curve(a, 0.05, [[0.2, -0.5], [0.42, -0.5], [0.42, -0.16], [0.24, -0.1]]);
    pen.poly(a, [[-0.22, -0.2], [-0.5, -0.56], [-0.42, -0.6], [-0.16, -0.36]]);
    pen.poly(b, [[-0.56, -0.5], [-0.42, -0.68], [-0.38, -0.62], [-0.5, -0.47]]);
    pen.box(a, -0.25, -0.55, 0.5, 0.55, 0.05);
    pen.flat(b, -0.25, -0.38, 0.5, 0.09);
    pen.arc(a, 0.05, 0, -0.55, 0.19, Math.PI, TAU);
  },
  // Rolled umbrella in a pot
  (pen, a, b, metal) => {
    pen.line(metal, 0.05, [0.02, -0.2], [0.1, -0.9]);
    pen.arc(metal, 0.05, 0.03, -0.9, 0.07, Math.PI, TAU);
    pen.poly(a, [[-0.06, -0.18], [0.02, -0.78], [0.16, -0.76], [0.14, -0.18]]);
    pen.line(b, 0.022, [0.08, -0.74], [0.05, -0.2]);
    pen.poly(b, [[-0.2, -0.36], [0.2, -0.36], [0.16, 0], [-0.16, 0]]);
    pen.flat(a, -0.19, -0.27, 0.38, 0.07);
  },
  // Pile of spare lids
  (pen, a, b, metal, wood) => {
    pen.box(metal, -0.26, -0.13, 0.52, 0.13, 0.03);
    pen.box(a, -0.22, -0.25, 0.46, 0.12, 0.03);
    pen.box(b, -0.24, -0.38, 0.48, 0.13, 0.03);
    pen.poly(wood, [[-0.13, -0.38], [-0.16, -0.58], [0.16, -0.58], [0.13, -0.38]]);
  },
  // Weathercock
  (pen, a, b, metal, wood) => {
    pen.box(wood, -0.2, -0.12, 0.4, 0.12, 0.03);
    pen.line(metal, 0.045, [0, -0.12], [0, -0.62]);
    pen.line(metal, 0.035, [-0.3, -0.42], [0.3, -0.42]);
    pen.facet(metal, [-0.4, -0.42], [-0.27, -0.49], [-0.27, -0.35]);
    pen.form(a, (ctx) => {
      ctx.moveTo(-0.26, -0.84);
      ctx.quadraticCurveTo(-0.13, -0.7, -0.02, -0.78);
      ctx.quadraticCurveTo(0.05, -0.98, 0.17, -0.94);
      ctx.lineTo(0.28, -0.86);
      ctx.quadraticCurveTo(0.18, -0.84, 0.18, -0.76);
      ctx.quadraticCurveTo(0.12, -0.58, -0.06, -0.6);
      ctx.quadraticCurveTo(-0.26, -0.62, -0.26, -0.84);
    });
    pen.disc(b, 0.16, -0.97, 0.045);
  },
  // Funnel with a hose
  (pen, a, b, metal) => {
    pen.curve(b, 0.075, [[0, -0.42], [0.02, -0.2], [0.16, -0.06], [0.32, -0.12], [0.26, -0.26], [0.1, -0.2], [-0.05, -0.05], [-0.3, -0.05]]);
    pen.poly(metal, [[-0.28, -0.86], [0.28, -0.86], [0.06, -0.55], [0.05, -0.36], [-0.05, -0.36], [-0.06, -0.55]]);
    pen.box(a, -0.31, -0.9, 0.62, 0.08, 0.04);
  },
];

// Hangs on the wall, one unit wide, centred on (0, 0)
const WALLPIECES: readonly ((pen: Pen, a: string, metal: string, wood: string, roll: number) => void)[] = [
  // Barometer
  (pen, a, metal, wood, roll) => {
    pen.form(wood, (ctx) => {
      ctx.moveTo(-0.1, -0.86);
      ctx.quadraticCurveTo(0, -1.0, 0.1, -0.86);
      ctx.quadraticCurveTo(0.12, -0.5, 0.17, -0.34);
      ctx.arc(0, 0, 0.38, -1.1, Math.PI + 1.1);
      ctx.quadraticCurveTo(-0.12, -0.5, -0.1, -0.86);
    });
    pen.flat(pen.look.pale, -0.035, -0.82, 0.07, 0.38, 0.035);
    pen.flat(a, -0.02, -0.66, 0.04, 0.2, 0.02);
    pen.ball(pen.look.pale, 0, 0, 0.28, 0.28, 0, 0.05);
    for (let i = 0; i < 9; i++) pen.line(pen.look.ink, 0.02, [Math.cos(i * 0.5 + 2.7) * 0.2, Math.sin(i * 0.5 + 2.7) * 0.2], [Math.cos(i * 0.5 + 2.7) * 0.24, Math.sin(i * 0.5 + 2.7) * 0.24]);
    pen.line(a, 0.045, [0, 0], [Math.cos(roll * 3 + 3.2) * 0.2, Math.sin(roll * 3 + 3.2) * 0.2]);
    pen.disc(metal, 0, 0, 0.045);
  },
  // Weather chart
  (pen, a, metal, wood, roll) => {
    pen.poly(pen.look.pale, [[-0.5, -0.36], [0.5, -0.36], [0.5, 0.36], [-0.5, 0.36]]);
    for (const s of [0.34, 0.25, 0.16, 0.07]) pen.curve(a, 0.022, Array.from({ length: 8 }, (_, i): Dot => [-0.14 + Math.cos(i * 0.785) * s * (1 + Math.sin(i * 2 + roll * 6) * 0.14), 0.02 + Math.sin(i * 0.785) * s * 0.9]), true);
    pen.curve(pen.look.ink, 0.025, [[0.44, -0.28], [0.27, -0.12], [0.24, 0.08], [0.36, 0.3]]);
    for (const [x, y] of [[0.31, -0.17], [0.24, 0.0], [0.28, 0.17]]) pen.facet(pen.look.ink, [x - 0.02, y - 0.06], [x + 0.08, y], [x, y + 0.06]);
    for (const y of [-0.38, 0.36]) pen.box(wood, -0.56, y - 0.03, 1.12, 0.07, 0.03);
    pen.disc(metal, 0, -0.38, 0.04);
  },
];

const KEEPER: Record<'polish' | 'listen' | 'catch' | 'note', Pose> = {
  polish: { hip: [0.0, -0.42], lean: -0.14, hands: [[-0.33, -0.78], [0.16, -0.46]], feet: [[-0.09, 0], [0.08, 0]], elbows: [1, 1], gaze: -1 },
  listen: { hip: [0.02, -0.4], lean: -0.32, hands: [[-0.38, -0.6], [0.14, -0.48]], feet: [[-0.1, 0], [0.09, 0]], elbows: [-1, 1], gaze: -1 },
  catch: { hip: [0, -0.42], lean: -0.05, hands: [[-0.24, -0.86], [-0.06, -0.92]], feet: [[-0.07, 0], [0.07, 0]], elbows: [1, 1], gaze: -1 },
  note: { hip: [0, -0.42], lean: 0.03, hands: [[-0.14, -0.55], [0.02, -0.53]], feet: [[-0.07, 0], [0.07, 0]], elbows: [-1, 1], gaze: -1 },
};

// scheme-mode: background colour paints the cabinet, every sky is mixed from the palette to a set brightness
export const weatherInJars: PatternGenerator = {
  name: 'weather-in-jars',
  displayName: 'Weather in Jars',
  description:
    'A cabinet where all the weather is kept in glass jars: a thunderstorm, a rainbow, snow that settles on the shelf, fog that creeps out, a whirlwind squeezed by the neck, a sunset and a high sea, with lids, tags, tubes and a careful keeper. Larder, collection, sky.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const jarSize = getParam(options, paramDefs, 'jarSize');
    const weatherMix = getParam(options, paramDefs, 'weatherMix');
    const shelves = getParam(options, paramDefs, 'shelves');
    const unit = Math.min(width, height) / getParam(options, paramDefs, 'granularity');

    const look = lookOf(bg, fgColors);
    const { ink, pale, brights, night, warm, single } = look;
    const air = airOf(look);
    const { toned } = air;
    const board = night ? lerpColor(bg, warm ? '#a8733f' : pale, 0.42) : bg;
    const [boardTop, boardLow] = night ? [lerpColor(board, pale, 0.28), lerpColor(board, ink, 0.45)] : [lerpColor(board, ink, 0.12), lerpColor(board, ink, 0.3)];
    const wood = warm ? '#c08a55' : toned(brights[0], 0.62);
    const metal = toned(warm ? air.gold : air.blue, 0.66);
    const walls = single ? [lerpColor(ink, pale, 0.12), lerpColor(ink, pale, 0.2)] : [toned(air.blue, 0.13), toned(air.violet, 0.15), toned(air.green, 0.13), toned(air.red, 0.13)];

    const place = forkPlaces(rand);
    const [shiftX, shiftY, first, wallRoll, tintRoll] = rolls(place(0), 5);
    const visible = pictureTest({ width, height }, { unit });
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    const [COL, ROW] = [0.72, 0.6];
    const [POST, SHELF] = [0.034, 0.038];
    const BIG = 0.41 * jarSize;
    const SMALL = 0.196 * jarSize;
    // Each upright leans off the grid a little, the same for both bays beside it
    const upright = (i: number, j: number) => (i + shiftX + mod(j, 2) * 0.5) * COL + (place(1, i, j)() - 0.5) * 0.07;

    const boxed = (x: number, y: number, s: number, draw: (pen: Pen) => void, mirror = false, turn = 0, rim?: number) => {
      ctx.save();
      ctx.translate(x, y);
      if (turn) ctx.rotate(turn);
      ctx.scale(mirror ? -s : s, s);
      draw(new Pen(ctx, look, s * unit, rim));
      ctx.restore();
    };
    const plank = (x: number, y: number, w: number) => {
      ctx.fillStyle = boardTop;
      ctx.fillRect(x, y - 0.03, w, 0.034);
      ctx.fillStyle = board;
      ctx.fillRect(x, y, w, SHELF);
      ctx.fillStyle = boardLow;
      ctx.fillRect(x, y + SHELF - 0.007, w, 0.007);
    };

    for (let j = Math.floor(-halfY / ROW) - 2; (j - 1) * ROW < halfY + ROW; j++) {
      const top = (j + shiftY - 0.5) * ROW;
      const floor = top + ROW - SHELF;
      for (let i = Math.floor(-halfX / COL) - 2; (i - 1) * COL < halfX + COL; i++) {
        const [left, right] = [upright(i, j) + POST / 2, upright(i + 1, j) - POST / 2];
        const [middle, wide] = [(left + right) / 2, right - left];
        if (!visible(middle, floor - ROW / 2, wide * 0.75)) continue;
        const [split, order, keeperRoll, act, tubeRoll, swapRoll, extra] = rolls(place(2, i, j), 7);
        const low = split < shelves;
        const wall = walls[mod(Math.floor(wallRoll * 4) + i + j * 2, walls.length)];
        ctx.fillStyle = wall;
        ctx.fillRect(left - 0.01, top, wide + 0.02, ROW);
        ctx.fillStyle = withAlpha(ink, 0.35);
        for (let k = 1; k < 5; k++) ctx.fillRect(left + (wide * k) / 5, top, 0.0035, ROW);
        ctx.fillRect(left, top, wide, 0.035);

        const index = mod(Math.floor(first * 16) + i * 5 + j * 11, 16);
        // Steps that never repeat a kind in this bay or the bay beside it
        const step = low ? (order < 0.5 ? 3 : 13) : [3, 7, 9, 13][Math.floor(order * 4)];
        const kindOf = (k: number) => {
          const p = mod(index + k * step, 16) / 16;
          const span = 1 - Math.abs(weatherMix - 0.5) * 2;
          return Math.floor((weatherMix < 0.5 ? p * span : 1 - span + p * span) * 16 + 0.001);
        };
        interface Stand {
          k: number;
          x: number;
          y: number;
          size: number;
          room: Dot;
        }
        const stands: Stand[] = [];
        const keeper = !low && keeperRoll < 0.34;
        const swap = swapRoll < 0.5;
        if (low) {
          for (const row of [0, 1]) {
            const y = row ? floor : floor - ROW / 2 + 0.004;
            for (let k = 0; k < 3; k++) stands.push({ k: row * 3 + k, x: left + (wide * (k + 0.5)) / 3, y, size: SMALL, room: [y - ROW / 2 + SHELF, y] });
          }
        } else {
          stands.push({ k: 0, x: left + wide * (keeper ? (swap ? 0.7 : 0.3) : 0.27), y: floor, size: BIG, room: [top, floor] });
          if (!keeper) stands.push({ k: 1, x: left + wide * 0.745, y: floor, size: BIG, room: [top, floor] });
        }

        const jars = stands.map((stand) => {
          const weather = WEATHERS[kindOf(stand.k)];
          const mine = place(3, i, j, stand.k);
          const [shape, lid, tint, tag, nudge, bulk] = rolls(mine, 6);
          const jar = JARS[pick(weather.jars, shape)];
          return { ...stand, x: stand.x + (nudge - 0.5) * 0.015, weather, jar, mine, size: stand.size * jar.tall * (0.96 + bulk * 0.07), lid: Math.floor(lid * 5), tint: Math.floor((tint + tintRoll) * 9), tag };
        });

        // Light on the wall and on the shelf
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, top, wide, ROW);
        ctx.clip();
        for (const { weather, x, y, size, jar, room } of jars) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(left, room[0], wide, room[1] - room[0] + SHELF);
          ctx.clip();
          const glow = weather.glow(air);
          for (const [r, alpha] of [[0.78, 0.1], [0.62, 0.13], [0.5, 0.16]]) {
            ctx.fillStyle = withAlpha(glow, alpha * (0.35 + weather.shine));
            ctx.beginPath();
            ctx.ellipse(x, y - size * 0.5, size * r * (0.62 + jar.half(0.5)), size * r * 1.08, 0, 0, TAU);
            ctx.fill();
          }
          ctx.restore();
        }
        if (low) plank(left, floor - ROW / 2 + 0.004, wide);
        plank(left, floor, wide);
        ctx.fillStyle = withAlpha(ink, 0.25);
        for (const { x, y, size, jar } of jars) {
          ctx.beginPath();
          ctx.ellipse(x, y - 0.004, size * (jar.half(0) + 0.06), 0.014, 0, 0, TAU);
          ctx.fill();
        }
        for (const { weather, x, y, size, jar } of jars) {
          const w = size * jar.half(0.05);
          ctx.fillStyle = withAlpha(weather.glow(air), 0.3 + weather.shine * 0.5);
          ctx.beginPath();
          ctx.moveTo(x - w * 0.8, y - 0.002);
          ctx.lineTo(x + w * 0.8, y - 0.002);
          ctx.lineTo(x + w * 1.05, y + SHELF - 0.007);
          ctx.lineTo(x - w * 1.05, y + SHELF - 0.007);
          ctx.fill();
        }

        const n = brights.length;
        const paint = (at: number) => toned(brights[mod(at, n)], 0.3 + mod(at, 3) * 0.17);
        // Rubber tube from lid to lid
        if (!low && !keeper && tubeRoll < 0.55) {
          const [a, b] = jars;
          const [ya, yb] = [a.y - a.size * 1.08, b.y - b.size * 1.08];
          const up = top + 0.035;
          const pen = new Pen(ctx, look, unit);
          const line: Dot[] = [[a.x, ya], [a.x + 0.01, mix(ya, up, 0.6)], [a.x + 0.07, up], [(a.x + b.x) / 2, up + 0.012], [b.x - 0.07, up], [b.x - 0.01, mix(yb, up, 0.6)], [b.x, yb]];
          pen.curve(deep(look, paint(index), 0.6), 0.022, line);
          pen.curve(light(look, paint(index), 0.15), 0.014, line);
          for (const [x, y] of [[a.x, ya], [b.x, yb]]) pen.box(metal, x - 0.017, y - 0.014, 0.034, 0.024, 0.005, 0.005);
          pen.ball(metal, (a.x + b.x) / 2, up + 0.012, 0.024, 0.016, 0, 0.005);
        }
        for (const { weather, jar, x, y, size, mine, lid, tint, tag } of jars) {
          boxed(x, y - 0.012, size, (pen) => drawJar(pen, jar, weather, air, mine, { lid, tint: paint(tint), tint2: contrastingColor(paint(tint), [pale, ink], 1.6), metal, wood, tag }), false, 0, 0.016);
        }

        if (keeper) {
          const target = jars[0];
          const way = swap ? 1 : -1;
          const doing = act < 0.3 ? 'polish' : act < 0.55 ? 'listen' : act < 0.8 ? 'catch' : 'note';
          const steps = doing === 'catch' ? 3 : doing === 'note' ? 0 : 1;
          const rise = 0.052 * steps;
          const x = target.x - way * (target.size * target.jar.half(0.4) + (doing === 'note' ? 0.13 : 0.115));
          const y = floor - 0.006;
          ctx.fillStyle = withAlpha(ink, 0.3);
          ctx.beginPath();
          ctx.ellipse(x, y + 0.002, 0.075, 0.012, 0, 0, TAU);
          ctx.fill();
          boxed(x, y, 0.1, (pen) => {
            for (let k = 0; k < steps; k++) {
              const wideStep = 1.05 + (steps - 1 - k) * 0.28;
              pen.box(k % 2 ? light(look, wood, 0.18) : wood, -wideStep / 2, -(k + 1) * 0.52, wideStep, 0.52, 0.03, 0.05);
              pen.flat(deep(look, wood, 0.25), -wideStep / 2 + 0.08, -(k + 1) * 0.52 + 0.16, wideStep - 0.16, 0.06);
            }
          });
          const who = dress(look, place(4, i, j), wall);
          // The figure faces left; it is mirrored to face its jar
          boxed(x, y - rise, 0.3, (pen) => {
            const { hands } = KEEPER[doing];
            if (doing === 'listen') {
              const wallX = -(Math.abs(x - target.x) - target.size * target.jar.half(0.42)) / 0.3;
              pen.curve(ink, 0.022, [[-0.12, -0.74], [-0.16, -0.6], [-0.28, -0.56], [wallX - 0.01, -0.6]]);
              pen.disc(metal, wallX, -0.6, 0.035, 0.05);
            }
            if (doing === 'catch') {
              pen.line(wood, 0.03, [0.14, -0.62], [-0.62, -1.22]);
              pen.form(withAlpha(pale, 0.5), (c) => c.ellipse(-0.7, -1.2, 0.16, 0.13, 0.5, 0, TAU), 0.02, metal);
              drawCloud(pen, pale, toned(air.blue, 0.8), -0.71, -1.17, 0.24);
              pen.arc(metal, 0.026, -0.7, -1.24, 0.14, 0.4, Math.PI + 0.9);
            }
            drawFolk(pen, { ...who, kind: who.kind - (who.kind % 4) + 3 }, KEEPER[doing], () => {
              if (doing === 'polish') pen.blob(toned(air.gold, 0.85), [[hands[0][0] - 0.05, hands[0][1] - 0.07], [hands[0][0] + 0.05, hands[0][1] - 0.05], [hands[0][0] + 0.06, hands[0][1] + 0.07], [hands[0][0] - 0.02, hands[0][1] + 0.1], [hands[0][0] - 0.07, hands[0][1] + 0.03]], 0.018);
              if (doing === 'note') {
                pen.at(-0.12, -0.6, 1, (p) => {
                  p.box(wood, -0.1, -0.12, 0.17, 0.23, 0.015, 0.018);
                  p.flat(pale, -0.085, -0.095, 0.14, 0.19);
                  for (const line of [-0.06, -0.02, 0.02, 0.06]) p.line(ink, 0.01, [-0.065, line], [0.035, line]);
                }, 0.25);
              }
            });
          }, way < 0 ? false : true);
          // Their corner: something on the wall and something on the floor
          const corner = swap ? left : right;
          const free = Math.abs(corner - x);
          if (free > 0.12) {
            const at = mix(x, corner, 0.55);
            boxed(at, top + (extra < 0.5 ? 0.21 : 0.17), Math.min(0.17, free * 0.8), (pen) => WALLPIECES[extra < 0.5 ? 0 : 1](pen, paint(index + 1), metal, wood, tubeRoll));
            if (free > 0.15) boxed(corner + way * 0.065, floor + 0.002, 0.14, (pen) => CLUTTER[Math.floor(tubeRoll * 5)](pen, paint(index + 1), paint(index + 2), metal, wood), swap);
          }
        } else if (!low && extra < 0.8) {
          // Small things in the gap between two big jars
          const [a, b] = jars;
          const gap = [a.x + a.size * a.jar.half(0.1), b.x - b.size * b.jar.half(0.1)];
          const room = gap[1] - gap[0];
          if (room > 0.075) boxed((gap[0] + gap[1]) / 2, floor + 0.002, Math.min(0.17, room * 1.15), (pen) => CLUTTER[Math.floor(extra * 6.2)](pen, paint(index + 1), paint(index + 2), metal, wood), swap);
        }
        ctx.restore();

        // Upright at the right side
        ctx.fillStyle = board;
        ctx.fillRect(right, top - SHELF, POST, ROW);
        ctx.fillStyle = boardLow;
        ctx.fillRect(right, top, 0.006, ROW - SHELF);
        ctx.fillStyle = boardTop;
        ctx.fillRect(right + POST - 0.006, top, 0.006, ROW - SHELF);
        ctx.fillStyle = board;
        ctx.fillRect(right, floor, POST, SHELF);
        const pen = new Pen(ctx, look, unit);
        for (const y of [floor + SHELF * 0.45]) pen.ball(metal, right + POST / 2, y, 0.0095, 0.0095, 0, 0.004);
      }
    }
    ctx.restore();
  },
};
