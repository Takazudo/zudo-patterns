import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellSize', label: 'Cell Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'officeKinds', label: 'Office Kinds', min: 5, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'workers', label: 'Workers', min: 0.5, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Motifs shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels, so they stay readable. The backing scale is taken out here, so the
 * oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  // At least seven tenths of the full size, so that the granularity still works on small pictures
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.7, smallest));
}

// ── Colours ─────────

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : tones([0.98, 0.72, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
  };
}
const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette's colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

// ── Drawing ─────────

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

/** Points along a smooth line, with a width at each of them. */
function sampleLimb(points: readonly Dot[], widths: readonly number[], steps: number): [number, number, number][] {
  const at = <T,>(list: readonly T[], i: number) => list[Math.max(0, Math.min(list.length - 1, i))];
  const result: [number, number, number][] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [at(points, i - 1), at(points, i), at(points, i + 1), at(points, i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const spline = (k: 0 | 1) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      result.push([spline(0), spline(1), mix(at(widths, i), at(widths, i + 1), t)]);
    }
  }
  const last = points.length - 1;
  result.push([points[last][0], points[last][1], at(widths, last)]);
  return result;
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string | CanvasGradient, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string | CanvasGradient, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    this.stroke(color, width, (ctx) => traceSmooth(ctx, points, closed));
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.stroke(color, width, (ctx) => ctx.arc(x, y, r, from, to));
  }
  stroke(color: string, width: number, trace: (ctx: Ctx) => void) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Ornament inside an outline */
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

// ── Palette ─────────

/** Named tones of the palette. With a single foreground colour they are steps between ink and pale. */
interface Paint {
  by: (level: number) => string;
  /** The palette's colour closest to a hue, at a brightness; `mono` is the step for a single colour */
  hue: (hue: number, level: number, mono?: number) => string;
  line: string;
  white: string;
  cream: string;
  bright: string[];
}

function paintOf(look: Look): Paint {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const hue = (h: number, level: number, mono = level) => (single ? by(mono) : near(look, h, level));
  const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
  return {
    by,
    hue,
    line: lerpColor(ink, hue(20, 0.2), 0.3),
    white,
    cream: lerpColor(pale, hue(38, 0.84, 0.94), 0.5),
    bright: single ? [by(0.88), by(0.34), by(0.66), by(0.5), by(0.78), by(0.24)] : [hue(4, 0.52), hue(44, 0.68), hue(208, 0.42), hue(158, 0.46), hue(300, 0.44), hue(20, 0.7)],
  };
}
const from = <T,>(list: readonly T[], i: number): T => list[wrap(Math.floor(i), list.length)];// ── Bees, one unit tall, standing on y = 0 ─────────

interface BeeLook {
  gold: string;
  dark: string;
  wing: string;
  white: string;
  tie: string;
}
type BeeFace = 'smile' | 'shut' | 'open' | 'flat';
interface BeePose {
  /** Left hand, right hand */
  hands: readonly [Dot, Dot];
  face?: BeeFace;
  gaze?: number;
  glasses?: 0 | 1 | 2;
  queen?: boolean;
  /** Hides the legs behind a desk */
  sits?: boolean;
  held?: (pen: Pen) => void;
}

function bee(pen: Pen, { gold, dark, wing, white, tie }: BeeLook, { hands, face = 'smile', gaze = 0, glasses = 0, queen = false, sits = false, held }: BeePose) {
  const { ink } = pen.look;
  for (const s of [-1, 1]) {
    pen.ball(wing, s * 0.25, -0.58, 0.21, 0.115, s * -0.55);
    pen.ball(wing, s * 0.21, -0.4, 0.15, 0.08, s * 0.35);
  }
  if (!sits) for (const s of [-1, 1]) {
    pen.limb(dark, [[s * 0.07, -0.16], [s * 0.08, -0.02]], [0.026, 0.024]);
    pen.ball(dark, s * 0.1, -0.02, 0.05, 0.028);
  }
  const body: Dot[] = [[0, -0.56], [0.13, -0.52], [0.19, -0.34], [0.15, -0.16], [0, -0.09], [-0.15, -0.16], [-0.19, -0.34], [-0.13, -0.52]];
  pen.blob(gold, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    for (const y of [-0.375, -0.215]) pen.flat(dark, -0.3, y, 0.6, 0.075);
  });
  if (queen) pen.poly(tie, [[-0.13, -0.5], [0.13, -0.5], [0.3, -0.02], [-0.3, -0.02]]);
  // Collar and tie
  for (const s of [-1, 1]) pen.facet(white, [0, -0.53], [s * 0.11, -0.55], [s * 0.07, -0.46]);
  if (!queen) pen.poly(tie, [[-0.025, -0.52], [0.025, -0.52], [0.045, -0.31], [0, -0.26], [-0.045, -0.31]], 0.01);
  for (const s of [-1, 1]) {
    pen.limb(dark, [[s * 0.03, -0.9], [s * 0.07, -1.02], [s * 0.15, -1.06]], [0.013, 0.012, 0.011], 0);
    pen.disc(dark, s * 0.165, -1.06, 0.035);
  }
  pen.ball(gold, 0, -0.73, 0.215, 0.2);
  for (const s of [-1, 1]) {
    const x = s * 0.085 + gaze * 0.045;
    if (face === 'shut') pen.arc(ink, 0.022, x, -0.76, 0.04, 0.1 * Math.PI, 0.9 * Math.PI);
    else {
      pen.disc(white, x, -0.75, 0.055, 0.064);
      pen.disc(ink, x + gaze * 0.02, -0.745, 0.03, 0.038);
    }
    if (glasses === 1) pen.arc(ink, 0.02, x, -0.75, 0.075, 0, TAU);
    if (glasses === 2) pen.stroke(ink, 0.022, (c) => c.roundRect(x - 0.075, -0.8, 0.15, 0.105, 0.02));
    pen.disc(withAlpha(dark, 0.14), s * 0.15 + gaze * 0.02, -0.67, 0.035, 0.025);
  }
  if (glasses) pen.line(ink, 0.018, [gaze * 0.045 - 0.018, -0.76], [gaze * 0.045 + 0.018, -0.76]);
  const mx = gaze * 0.05;
  if (face === 'open') pen.disc(ink, mx, -0.62, 0.028, 0.036);
  else if (face === 'flat') pen.line(ink, 0.02, [mx - 0.04, -0.625], [mx + 0.04, -0.62]);
  else pen.arc(ink, 0.02, mx, -0.66, 0.055, 0.15 * Math.PI, 0.85 * Math.PI);
  if (queen) {
    pen.poly(white, [[-0.13, -0.9], [-0.17, -1.09], [-0.07, -1], [0, -1.13], [0.07, -1], [0.17, -1.09], [0.13, -0.9]]);
    for (const x of [-0.08, 0, 0.08]) pen.disc(tie, x, -0.94, 0.018);
  }
  for (const [i, s] of [-1, 1].entries()) {
    const start: Dot = [s * 0.12, -0.47];
    const hand = hands[i];
    if (i && held) pen.at(hand[0], hand[1], 1, held);
    pen.limb(dark, [start, elbow(start, hand, 0.16, 0.16, s), hand], [0.026, 0.024, 0.024], 0.006);
    pen.disc(dark, hand[0], hand[1], 0.034);
  }
}

// ── Offices. The middle is at (0, 0), the floor at y = FLOOR, walls about half a unit away ─────────

const FLOOR = 0.36;
interface Office {
  bees: readonly BeeLook[];
  honey: string;
  honeyLight: string;
  wood: string;
  steel: string;
  red: string;
  green: string;
  blue: string;
  line: string;
  white: string;
  cream: string;
  bear: string;
  extra: boolean;
  roll: number;
}

function office(pen: Pen, kind: number, o: Office) {
  const { bees, honey, honeyLight, wood, steel, red, green, blue, line, white, cream, extra, roll } = o;
  const worker = (x: number, y: number, size: number, which: number, pose: BeePose, mirror = false) => pen.at(x, y, size, (p) => bee(p, from(bees, which), pose), 0, mirror, 0.022);
  const desk = (x: number, w: number, h = 0.2) => {
    pen.box(wood, x - w / 2 + 0.02, FLOOR - h, w - 0.04, h);
    for (const k of [0.3, 0.7]) {
      pen.flat(deep(pen.look, wood, 0.24), x - w / 2 + w * k - w * 0.15, FLOOR - h + 0.05, w * 0.3, h - 0.08, 0.01);
      pen.disc(honeyLight, x - w / 2 + w * k, FLOOR - h + 0.085, 0.014);
    }
    pen.box(light(pen.look, wood, 0.25), x - w / 2 - 0.02, FLOOR - h - 0.035, w + 0.04, 0.045, 0.01);
  };
  const lamp = (x: number, y: number, tone: string) => {
    pen.line(line, 0.016, [x, y], [x + 0.03, y - 0.1], [x - 0.035, y - 0.17]);
    pen.disc(line, x, y, 0.035, 0.012);
    pen.poly(tone, [[x - 0.05, y - 0.2], [x + 0.01, y - 0.18], [x - 0.02, y - 0.11], [x - 0.12, y - 0.14]]);
  };
  const hanging = (x: number, tone: string, long = 0.12) => {
    pen.line(line, 0.012, [x, -0.5], [x, -0.48 + long]);
    pen.form(tone, (c) => {
      c.arc(x, -0.4 + long, 0.08, Math.PI, TAU);
      c.closePath();
    });
    pen.disc(honeyLight, x, -0.39 + long, 0.03, 0.02);
  };
  const cup = (p: Pen, tone: string) => {
    p.box(tone, -0.05, -0.05, 0.1, 0.1, [0.01, 0.01, 0.03, 0.03]);
    p.flat(honey, -0.045, -0.045, 0.09, 0.022);
    p.arc(tone, 0.018, 0.065, 0, 0.025, -1.5, 1.5);
  };
  const paper = (x: number, y: number, w: number, h: number, rows: number, turn = 0) => pen.at(x, y, 1, (p) => {
    p.box(white, -w / 2, -h / 2, w, h, 0.006, 0.008);
    for (let i = 0; i < rows; i++) p.line(line, 0.01, [-w * 0.32, -h * 0.28 + (i * h * 0.56) / Math.max(1, rows - 1)], [w * (i % 2 ? 0.16 : 0.32), -h * 0.28 + (i * h * 0.56) / Math.max(1, rows - 1)]);
  }, turn);

  if (kind === 0) {
    // The one with the plant, and the others
    if (extra) for (const [i, x] of [-0.36, -0.17].entries()) worker(x, FLOOR - 0.02, 0.48, i + 1, { hands: [[-0.1, -0.3], [0.16, -0.5]], face: 'open', gaze: 1, glasses: (i * 2) as 0 | 2 });
    worker(0.38, FLOOR - 0.06, 0.5, 0, { hands: [[-0.24, -0.4], [0.16, -0.3]], face: 'shut', sits: true });
    pen.poly(red, [[0.02, FLOOR - 0.17], [0.22, FLOOR - 0.17], [0.19, FLOOR], [0.05, FLOOR]]);
    pen.limb(green, [[0.12, FLOOR - 0.17], [0.1, 0], [0.13, -0.28]], [0.018, 0.016, 0.012]);
    for (const [y, a, l] of [[0.1, -2.7, 0.18], [0.05, -0.4, 0.17], [-0.06, -2.6, 0.22], [-0.1, -0.55, 0.2], [-0.2, -2.3, 0.2], [-0.24, -0.9, 0.18]]) pen.at(0.115, y, 1, (p) => {
      p.blob(green, [[0, 0], [l * 0.4, -0.07], [l, 0], [l * 0.4, 0.07]]);
      p.line(deep(p.look, green, 0.35), 0.01, [0.02, 0], [l * 0.8, 0]);
    }, a);
    for (let i = 0; i < 5; i++) pen.ball(white, ...polar(0.055, i * 1.257, 0.13, -0.32), 0.042);
    pen.disc(honey, 0.13, -0.32, 0.03);
  } else if (kind === 1) {
    // The coffee is honey
    pen.box(steel, -0.4, -0.28, 0.42, 0.46, 0.04);
    pen.box(blue, -0.36, -0.24, 0.34, 0.13, 0.03);
    for (const [i, x] of [-0.3, -0.2, -0.1].entries()) pen.ball([red, green, honey][i], x, -0.175, 0.03);
    pen.flat(line, -0.34, -0.08, 0.3, 0.24, 0.02);
    pen.limb(honey, [[-0.19, -0.08], [-0.19, 0.08]], [0.02, 0.026], 0);
    pen.at(-0.19, 0.11, 1.1, (p) => cup(p, white));
    desk(-0.16, 0.56, 0.17);
    pen.form(honey, (c) => {
      c.moveTo(-0.06, FLOOR - 0.2);
      c.lineTo(0.1, FLOOR - 0.2);
      c.quadraticCurveTo(0.1, FLOOR - 0.05, 0.06, FLOOR - 0.06);
      c.quadraticCurveTo(0.03, FLOOR - 0.15, 0, FLOOR - 0.1);
      c.quadraticCurveTo(-0.05, FLOOR - 0.02, -0.06, FLOOR - 0.2);
    }, 0.008);
    worker(0.27, FLOOR, 0.56, 0, { hands: [[-0.2, -0.52], [0.2, -0.34]], glasses: 1, gaze: -1 });
    pen.at(0.13, 0.05, 1, (p) => cup(p, red), 0, true);
    hanging(0.18, red, 0.05);
  } else if (kind === 2) {
    // A bear has a meeting at three
    pen.ball(white, -0.24, -0.33, 0.11);
    for (let i = 0; i < 4; i++) pen.disc(line, ...polar(0.085, i * 1.571, -0.24, -0.33), 0.01);
    pen.line(line, 0.02, [-0.24, -0.4], [-0.24, -0.33], [-0.18, -0.33]);
    const { bear } = o;
    pen.at(0.17, FLOOR, 1, (p) => {
      p.blob(bear, [[-0.28, 0], [-0.27, -0.28], [-0.12, -0.38], [0.14, -0.38], [0.27, -0.26], [0.27, 0]]);
      p.facet(white, [-0.08, -0.38], [0.1, -0.38], [0.01, -0.2]);
      p.poly(blue, [[-0.02, -0.35], [0.04, -0.35], [0.05, -0.16], [0.01, -0.12], [-0.03, -0.16]], 0.008);
      for (const s of [-1, 1]) {
        p.ball(bear, s * 0.17, -0.71, 0.075);
        p.disc(cream, s * 0.17, -0.71, 0.036);
      }
      p.ball(bear, 0, -0.55, 0.23, 0.21);
      p.ball(cream, 0, -0.48, 0.115, 0.09);
      for (const s of [-1, 1]) p.disc(line, s * 0.09, -0.59, 0.024, 0.03);
      p.ball(line, 0, -0.52, 0.045, 0.032);
      p.arc(line, 0.014, 0, -0.48, 0.045, 0.1 * Math.PI, 0.9 * Math.PI);
    });
    worker(-0.31, FLOOR - 0.03, 0.5, 0, { hands: [[-0.14, -0.4], [0.2, -0.36]], face: 'open', gaze: 1, glasses: 1, sits: true });
    desk(-0.02, 0.76, 0.13);
    pen.limb(bear, [[0.34, 0.12], [0.22, 0.2]], [0.055, 0.06]);
    paper(-0.12, 0.175, 0.14, 0.05, 1);
    pen.box(honeyLight, 0.0, 0.07, 0.11, 0.12, 0.03);
    pen.flat(honey, 0.012, 0.11, 0.086, 0.07, 0.02);
  } else if (kind === 3) {
    // The queen reads the figures upside down
    pen.box(red, -0.2, -0.3, 0.4, FLOOR + 0.3, [0.18, 0.18, 0, 0]);
    for (const s of [-1, 1]) pen.ball(honey, s * 0.2, -0.13, 0.045);
    worker(0, FLOOR, 0.72, 0, { hands: [[-0.23, -0.46], [0.23, -0.46]], queen: true, glasses: 1, gaze: 0, face: 'flat' });
    pen.box(white, -0.19, 0.02, 0.38, 0.2, 0.01);
    for (const [i, h] of [0.05, 0.09, 0.07, 0.15].entries()) pen.flat([blue, red, green, honey][i], -0.15 + i * 0.08, 0.035, 0.055, h);
    pen.line(line, 0.012, [-0.17, 0.035], [0.17, 0.035]);
    if (extra) for (const s of [-1, 1]) worker(s * 0.37, FLOOR, 0.42, s + 2, { hands: [[-0.12, -0.34], [0.2, -0.9]], gaze: 1, glasses: s > 0 ? 2 : 0 }, s > 0);
  } else if (kind === 4) {
    // Types all day
    hanging(-0.26, blue);
    paper(0.3, -0.26, 0.17, 0.2, 4, 0.05);
    paper(0.08, -0.3, 0.14, 0.17, 3, -0.06);
    worker(-0.17, FLOOR - 0.05, 0.6, 0, { hands: [[0.02, -0.34], [0.26, -0.36]], glasses: 2, gaze: 1, sits: true, face: roll < 0.5 ? 'smile' : 'flat' });
    desk(0.04, 0.78);
    pen.box(steel, 0.1, -0.12, 0.27, 0.2, 0.02);
    pen.flat(honeyLight, 0.125, -0.095, 0.22, 0.15, 0.01);
    for (const [i, w] of [0.16, 0.1, 0.13].entries()) pen.line(wood, 0.014, [0.15, -0.06 + i * 0.04], [0.15 + w, -0.06 + i * 0.04]);
    pen.flat(line, 0.2, 0.08, 0.07, 0.05);
    pen.at(-0.3, 0.075, 0.9, (p) => cup(p, red));
  } else if (kind === 5) {
    // The archive of honey
    for (const [k, y] of [-0.26, -0.02, 0.22].entries()) {
      const half = 0.36 + (k === 1 ? 0.06 : 0);
      for (let i = 0; i < 5; i++) {
        const x = -half + 0.09 + i * (half - 0.09) * 0.5;
        if ((i + k) % 3 === 0) for (const j of [0, 1]) pen.box([red, blue, green][(i + j + k) % 3], x - 0.055 + j * 0.055, y - 0.15, 0.05, 0.15, 0.006, 0.008);
        else {
          pen.box(honey, x - 0.05, y - 0.11, 0.1, 0.11, 0.022);
          pen.flat(cream, x - 0.034, y - 0.08, 0.068, 0.045);
          pen.box(red, x - 0.043, y - 0.135, 0.086, 0.03, 0.006, 0.008);
        }
      }
      pen.box(wood, -half, y, half * 2, 0.035);
    }
    for (const s of [-1, 1]) pen.line(line, 0.02, [0.1 + s * 0.07, FLOOR], [0.14 + s * 0.06, -0.28]);
    for (let i = 0; i < 6; i++) pen.line(line, 0.016, [0.035 + i * 0.008, FLOOR - 0.07 - i * 0.1], [0.17 + i * 0.006, FLOOR - 0.07 - i * 0.1]);
    worker(0.13, 0.17, 0.52, 0, { hands: [[-0.3, -0.62], [0.2, -0.5]], glasses: 1, gaze: -1 });
    if (extra) worker(-0.24, FLOOR, 0.46, 1, { hands: [[-0.12, -0.34], [0.2, -0.9]], gaze: 1 });
  } else if (kind === 6) {
    // A meeting about a line that goes up
    pen.box(white, -0.13, -0.38, 0.44, 0.32, 0.015);
    pen.line(line, 0.012, [-0.09, -0.34], [-0.09, -0.1], [0.27, -0.1]);
    pen.line(red, 0.024, [-0.07, -0.13], [0.02, -0.19], [0.1, -0.16], [0.24, -0.32]);
    worker(-0.3, FLOOR, 0.6, 0, { hands: [[-0.16, -0.34], [0.26, -0.76]], gaze: 1, glasses: 2, face: 'open', held: (p) => p.line(p.look.ink, 0.02, [0, 0], [0.2, -0.1]) });
    pen.box(wood, -0.02, 0.2, 0.44, 0.045, 0.02);
    pen.box(wood, 0.16, 0.24, 0.05, 0.12);
    for (const [i, x] of (extra ? [0.06, 0.32] : [0.2]).entries()) worker(x, FLOOR - 0.02, 0.46, i + 1, { hands: [[-0.14, -0.38], [0.14, -0.38]], face: i ? 'shut' : 'smile', gaze: -1, glasses: i ? 0 : 1, sits: true });
    pen.box(wood, -0.02, 0.2, 0.46, 0.045, 0.02);
  } else if (kind === 7) {
    // The copier has its own mind
    for (const [x, y, a] of [[0.24, -0.34, 0.3], [0.05, -0.28, -0.5], [0.36, -0.14, 0.9], [-0.08, -0.4, 0.2]]) paper(x, y, 0.12, 0.15, 3, a);
    pen.box(steel, -0.08, -0.06, 0.48, FLOOR + 0.06, 0.03);
    pen.box(cream, -0.11, -0.12, 0.54, 0.07, 0.02);
    pen.flat(line, 0, 0.05, 0.32, 0.03);
    pen.ball(red, 0.32, -0.02, 0.02, 0.02, 0, 0.006);
    for (const k of [0, 1]) pen.flat(deep(pen.look, steel, 0.25), -0.03, 0.14 + k * 0.1, 0.38, 0.07, 0.01);
    worker(-0.27, FLOOR, 0.6, 0, { hands: [[-0.24, -0.98], [0.24, -0.98]], face: 'open', gaze: 1, glasses: 1 });
  } else if (kind === 8) {
    // Overtime
    pen.box(blue, 0.12, -0.38, 0.24, 0.25, 0.02);
    pen.disc(honeyLight, 0.25, -0.27, 0.07);
    pen.disc(blue, 0.285, -0.29, 0.06);
    lamp(-0.3, 0.13, green);
    worker(-0.03, FLOOR - 0.07, 0.6, 0, { hands: [[-0.2, -0.4], [0.2, -0.4]], face: 'shut', sits: true, glasses: 0 });
    for (let i = 0; i < 6; i++) paper(0.29 + (i % 2) * 0.02, 0.105 - i * 0.032, 0.17, 0.028, 0);
    desk(0.02, 0.8);
    for (const [i, x] of [0.13, 0.17, 0.22].entries()) pen.line(line, 0.014 + i * 0.003, [x - 0.02 - i * 0.004, -0.06 - i * 0.045], [x + 0.02 + i * 0.004, -0.06 - i * 0.045], [x - 0.02 - i * 0.004, -0.02 - i * 0.045], [x + 0.02 + i * 0.004, -0.02 - i * 0.045]);
  } else if (kind === 9) {
    // Everybody wants to speak to somebody
    pen.box(wood, 0.02, -0.34, 0.38, 0.4, 0.02);
    for (let i = 0; i < 9; i++) pen.disc(i % 4 === 1 ? honeyLight : line, 0.09 + (i % 3) * 0.12, -0.27 + Math.floor(i / 3) * 0.12, 0.03);
    for (const [a, b, c] of [[0, 4, red], [2, 3, green], [5, 7, blue]] as const) {
      const spot = (i: number): Dot => [0.09 + (i % 3) * 0.12, -0.27 + Math.floor(i / 3) * 0.12];
      const [p, q] = [spot(a), spot(b)];
      pen.curve(c, 0.018, [p, [(p[0] + q[0]) / 2, Math.max(p[1], q[1]) + 0.1], q]);
    }
    desk(0.2, 0.42, 0.17);
    worker(-0.18, FLOOR, 0.62, 0, { hands: [[-0.21, -0.7], [0.36, -0.68]], gaze: 1, face: 'open' });
    pen.arc(line, 0.022, -0.18, FLOOR - 0.45, 0.14, Math.PI * 1.02, Math.PI * 1.98);
    pen.ball(red, -0.315, FLOOR - 0.43, 0.035, 0.045);
  } else if (kind === 10) {
    // The nursery next to accounting
    for (const [i, x] of [-0.27, 0.05].entries()) {
      pen.box(i ? blue : red, x - 0.13, 0.13, 0.27, 0.16, [0.02, 0.02, 0.08, 0.08]);
      pen.arc(line, 0.018, x, 0.2, 0.17, 0.25 * Math.PI, 0.75 * Math.PI);
      pen.ball(cream, x, 0.09, 0.085, 0.075);
      for (const s of [-1, 1]) pen.arc(line, 0.012, x + s * 0.03, 0.08, 0.016, 0.1 * Math.PI, 0.9 * Math.PI);
      pen.ball(red, x, 0.118, 0.018, 0.018, 0, 0.005);
      pen.flat(white, x - 0.115, 0.14, 0.24, 0.05, 0.02);
    }
    worker(0.31, FLOOR, 0.6, 0, { hands: [[-0.28, -0.44], [0.12, -0.32]], gaze: -1, face: 'shut', glasses: 0 });
    pen.line(line, 0.012, [-0.1, -0.5], [-0.1, -0.36], [-0.27, -0.3]);
    pen.line(line, 0.012, [-0.1, -0.36], [0.06, -0.34]);
    for (const [x, y, c] of [[-0.27, -0.24, honey], [-0.1, -0.27, green], [0.06, -0.28, red]] as const) {
      pen.line(line, 0.01, [x, y - 0.08], [x, y]);
      pen.poly(c, Array.from({ length: 6 }, (_, i) => polar(0.05, i * 1.047, x, y)));
    }
  } else {
    // Lunch break in the store
    pen.flat(honey, -0.7, 0.02, 1.4, 0.8);
    pen.curve(honeyLight, 0.03, Array.from({ length: 9 }, (_, i): Dot => [-0.6 + i * 0.15, 0.02 + (i % 2 ? 0.02 : -0.02)]));
    pen.ball(red, 0.02, 0.05, 0.26, 0.085);
    worker(0.02, 0.24, 0.56, 0, { hands: [[-0.3, -0.42], [0.26, -0.56]], face: 'shut', glasses: 1, sits: true, held: (p) => {
      cup(p, p.look.pale);
      p.line(p.look.ink, 0.014, [0, -0.04], [0.05, -0.16]);
    } });
    pen.form(red, (c) => {
      c.ellipse(0.02, 0.05, 0.26, 0.085, 0, 0, Math.PI);
      c.quadraticCurveTo(0.02, 0.13, 0.28, 0.05);
    });
    for (const [x, y, r] of [[-0.3, 0.16, 0.035], [0.25, 0.2, 0.045], [-0.12, 0.3, 0.03], [0.1, 0.36, 0.035]]) pen.disc(honeyLight, x, y, r);
  }
}

// scheme-mode: semantic — bg tints the rooms, foregrounds for bees, honey and furniture
export const beehiveOfficeWorkers: PatternGenerator = {
  name: 'beehive-office-workers',
  displayName: 'Beehive Office Workers',
  description:
    'In the hive everybody works in a six sided office: one has a plant and is envied, the coffee is honey and so is everything else, a bear has a meeting at three, and the queen reads the figures upside down.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const officeKinds = Math.round(getParam(options, paramDefs, 'officeKinds'));
    const workers = getParam(options, paramDefs, 'workers');

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const { by, hue, line, white, cream } = paintOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.345, 82) * cellSize;
    const [slideX, slideY, firstKind, firstTone] = rolls(forkRand(rand), 4);
    const at = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const radius = 0.62;
    const [across, down] = [radius * 1.5, radius * Math.sqrt(3)];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];

    const honey = hue(42, 0.66, 0.72);
    const honeyLight = hue(48, 0.84, 0.95);
    const wax = night ? hue(34, 0.5, 0.5) : hue(36, 0.6, 0.56);
    const rooms = single ? (night ? [by(0.16), by(0.24), by(0.1)] : [by(0.96), by(0.88), by(0.8)]) : night ? [hue(210, 0.24, 0.2), hue(270, 0.26, 0.2), hue(160, 0.26, 0.2), hue(20, 0.26, 0.2)] : [hue(200, 0.84, 0.9), hue(46, 0.9, 0.96), hue(345, 0.84, 0.9), hue(140, 0.84, 0.9)];
    const ties = [hue(4, 0.48, 0.45), hue(210, 0.42, 0.35), hue(150, 0.42, 0.4), hue(300, 0.44, 0.4)];
    const beeLook = (key: number): BeeLook => ({ gold: from([hue(46, 0.76, 0.9), hue(40, 0.7, 0.8), hue(50, 0.82, 0.94)], key), dark: night ? lerpColor(ink, hue(24, 0.3, 0.2), 0.5) : line, wing: withAlpha(white, 0.82), white, tie: from(ties, key) });
    const hex = (r: number) => (c: Ctx) => {
      for (let i = 0; i < 6; i++) c.lineTo(...polar(r, (i * Math.PI) / 3));
      c.closePath();
    };

    pen.flat(wax, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let col = Math.floor((-halfX - offX) / across) - 1; col * across + offX < halfX + radius; col++) {
      const shift = offY + wrap(col, 2) * down * 0.5;
      for (let row = Math.floor((-halfY - shift) / down) - 1; row * down + shift < halfY + down * 0.6; row++) {
        const [x, y] = [col * across + offX, row * down + shift];
        const own = rolls(at(row, col), 4);
        const place = wrap(col * 5 + row * 3 + Math.floor(firstKind * 12), 12);
        // The four famous rooms are always there
        const kind = place < 4 ? place : 4 + Math.floor(((place - 4) * (officeKinds - 4)) / 8);
        const room = from(rooms, col + row * 2 + Math.floor(firstTone * 4));
        const roomy = radius - 0.055;
        pen.at(x, y, 1, (p) => {
          p.form(room, hex(roomy), 0.035, deep(look, wax, 0.45));
          p.clip(hex(roomy - 0.01), () => {
            const second = lerpColor(room, wax, 0.2);
            if (kind % 3 === 0) for (let i = -4; i < 5; i++) p.flat(second, i * 0.16 - 0.03, -0.7, 0.05, 1.2);
            else if (kind % 3 === 1) for (let i = 0; i < 30; i++) p.disc(second, ((i % 6) - 2.5) * 0.2 + (Math.floor(i / 6) % 2) * 0.1, -0.44 + Math.floor(i / 6) * 0.17, 0.022);
            else p.flat(second, -0.7, 0.02, 1.4, 0.4);
            p.flat(lerpColor(hue(26, 0.46, 0.4), wax, 0.3), -0.7, FLOOR - 0.01, 1.4, 0.3);
            office(p, kind, { bees: [0, 1, 2, 3].map((i) => beeLook(col * 3 + row * 5 + i)), honey, honeyLight, wood: hue(24, 0.42, 0.44), steel: hue(210, 0.62, 0.7), red: hue(4, 0.52, 0.5), green: hue(140, 0.46, 0.4), blue: hue(210, 0.46, 0.4), line, white, cream, bear: hue(20, 0.36, 0.36), extra: own[0] < workers, roll: own[1] });
          });
          if (own[2] < 0.42) p.form(honey, (c) => {
            // Honey runs down from the ceiling
            const w = radius * 0.46;
            const s = own[3] < 0.5 ? -1 : 1;
            const top = -roomy * 0.866;
            c.moveTo(-w * s, top);
            c.lineTo(w * s, top);
            c.quadraticCurveTo(w * s, top + 0.07, w * 0.72 * s, top + 0.05);
            c.quadraticCurveTo(w * 0.5 * s, top + 0.04, w * 0.45 * s, top + 0.13);
            c.quadraticCurveTo(w * 0.34 * s, top + 0.2, w * 0.24 * s, top + 0.12);
            c.quadraticCurveTo(w * 0.14 * s, top + 0.03, -w * 0.16 * s, top + 0.05);
            c.quadraticCurveTo(-w * 0.3 * s, top + 0.13, -w * 0.46 * s, top + 0.06);
            c.quadraticCurveTo(-w * 0.9 * s, top + 0.06, -w * s, top);
          }, 0.008);
        });
      }
    }
    ctx.restore();
  },
};
