import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'circleSize', label: 'Circle Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'relatives', label: 'Relatives', min: 0, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'rooms', label: 'Rooms', min: 1, max: 8, step: 1, defaultValue: 8 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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
  /** Darker tones that were mixed already: every rim needs one */
  mixed: Map<string, string>;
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
    mixed: new Map(),
  };
}

function deep({ ink, mixed }: Look, color: string, by = 0.3): string {
  const key = `${color}${by}`;
  const known = mixed.get(key);
  if (known) return known;
  const tone = lerpColor(color, ink, by);
  mixed.set(key, tone);
  return tone;
}

/** The first colour that is easy to tell from `base`, by hue or by brightness */
function distinct(base: string, candidates: readonly string[], far = 105): string {
  const [r, g, b] = hexToRgb(base);
  const distance = (color: string) => {
    const [r2, g2, b2] = hexToRgb(color);
    return Math.hypot(r - r2, g - g2, b - b2);
  };
  return candidates.find((color) => distance(color) >= far) ?? contrastingColor(base, candidates);
}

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
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string, more: number) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      spots.forEach(([x, y, w], i) => ctx.lineTo(x + Math.sin(heading[i]) * (w + more), y - Math.cos(heading[i]) * (w + more)));
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1 + more, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * (w + more), y + Math.cos(heading[i]) * (w + more));
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0 + more, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
      ctx.fill();
    };
    if (rim > 0) paint(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    paint(color, 0);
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
  /** A form with a darker crescent on the side away from the light */
  solid(color: string, trace: (ctx: Ctx) => void, dx: number, dy: number, dark = deep(this.look, color, 0.2), rim = this.rim) {
    const { ctx } = this;
    this.form(color, trace, rim);
    if (this.pixel * Math.max(Math.abs(dx), Math.abs(dy)) < 1) return;
    this.clip(trace, () => {
      ctx.beginPath();
      ctx.rect(-50, -50, 100, 100);
      ctx.translate(-dx, -dy);
      trace(ctx);
      ctx.fillStyle = dark;
      ctx.fill('evenodd');
    });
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

/** The plane around the middle of the picture, in drawing units. The caller ends it with `ctx.restore()`. */
function stageOf(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number, rim: number) {
  const { width, height } = options;
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { unit, pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── The family. Flat forms only, no outlines. ─────────

interface Home {
  look: Look;
  ink: string;
  white: string;
  wall: string;
  floor: string;
  /** Furniture: two tones that stand out from the wall */
  wood: string;
  soft: string;
  accent: string;
  paints: readonly string[];
}
type Top = 'none' | 'bowler' | 'bow' | 'curls' | 'cap' | 'bun' | 'nightcap' | 'party';
type Feel = 'smile' | 'laugh' | 'wow' | 'sleep' | 'calm';
interface Round {
  r: number;
  color: string;
  top?: Top;
  feel?: Feel;
  /** Where the eyes look, -1 to 1 */
  gaze?: Dot;
  /** Where the hands are, seen from the middle, in radii */
  hands?: readonly [Dot, Dot];
  legs?: 'stand' | 'sit' | 'none';
  extra?: 'glasses' | 'moustache' | 'none';
  hat?: string;
}

const inkOn = (home: Home, color: string) => distinct(color, [home.ink, home.white], 100);

function face(pen: Pen, home: Home, me: Pick<Round, 'feel' | 'gaze' | 'extra'>, color: string) {
  const ink = inkOn(home, color);
  const [gx, gy] = me.gaze ?? [0, 0];
  const [x0, y0] = [gx * 0.26, gy * 0.24];
  for (const s of [-1, 1]) {
    const [x, y] = [x0 + s * 0.27, y0 - 0.1];
    if (me.feel === 'sleep') pen.arc(ink, 0.07, x, y - 0.03, 0.11, 0.1 * Math.PI, 0.9 * Math.PI);
    else if (me.feel === 'laugh') pen.arc(ink, 0.07, x, y + 0.05, 0.11, 1.1 * Math.PI, 1.9 * Math.PI);
    else {
      pen.disc(home.white, x, y, 0.165);
      pen.disc(home.ink, x + gx * 0.07, y + gy * 0.07, 0.085);
    }
    if (me.extra === 'glasses') pen.stroke(ink, 0.06, (c) => c.rect(x - 0.22, y - 0.19, 0.44, 0.38));
    pen.disc(lerpColor(color, home.accent, 0.5), x0 + s * 0.5, y0 + 0.18, 0.1, 0.075);
  }
  if (me.extra === 'glasses') pen.line(ink, 0.06, [x0 - 0.05, y0 - 0.1], [x0 + 0.05, y0 - 0.1]);
  if (me.feel === 'wow') pen.disc(ink, x0, y0 + 0.3, 0.09, 0.11);
  else if (me.feel === 'laugh') pen.form(ink, (c) => {
    c.arc(x0, y0 + 0.2, 0.2, 0, Math.PI);
    c.closePath();
  }, 0);
  else pen.arc(ink, 0.07, x0, y0 + (me.feel === 'calm' ? 0.1 : 0.14), 0.17, 0.2 * Math.PI, 0.8 * Math.PI);
  if (me.extra === 'moustache') for (const s of [-1, 1]) pen.form(ink, (c) => {
    c.moveTo(x0, y0 + 0.12);
    c.quadraticCurveTo(x0 + s * 0.3, y0 + 0.06, x0 + s * 0.42, y0 + 0.18);
    c.quadraticCurveTo(x0 + s * 0.2, y0 + 0.36, x0, y0 + 0.22);
  }, 0);
}

function topOf(pen: Pen, home: Home, top: Top, color: string) {
  if (top === 'bowler') {
    pen.form(color, (c) => {
      c.arc(0, -0.86, 0.48, Math.PI, 0);
      c.closePath();
    }, 0);
    pen.box(color, -0.74, -0.92, 1.48, 0.13, 0.06, 0);
    pen.flat(home.white, -0.48, -1.03, 0.96, 0.11);
  } else if (top === 'bow') {
    for (const s of [-1, 1]) pen.poly(color, [[0, -1], [s * 0.42, -1.26], [s * 0.42, -0.78]], 0);
    pen.disc(home.white, 0, -1.01, 0.11);
  } else if (top === 'curls') for (const a of [-2.5, -2.05, -1.57, -1.1, -0.64]) pen.disc(color, Math.cos(a) * 0.98, Math.sin(a) * 0.98, 0.27);
  else if (top === 'cap') {
    pen.form(color, (c) => {
      c.arc(0, -0.42, 0.76, Math.PI * 1.06, Math.PI * 1.94);
      c.closePath();
    }, 0);
    pen.box(color, 0.3, -0.68, 0.86, 0.13, 0.06, 0);
  } else if (top === 'bun') {
    pen.disc(color, 0, -1.2, 0.32);
    pen.form(color, (c) => {
      c.arc(0, 0, 1.0, Math.PI * 1.2, Math.PI * 1.8);
      c.closePath();
    }, 0);
  } else if (top === 'nightcap') {
    pen.poly(color, [[-0.72, -0.66], [0.72, -0.66], [1.0, -1.5]], 0);
    pen.box(home.white, -0.82, -0.78, 1.64, 0.2, 0.1, 0);
    pen.disc(home.white, 1.0, -1.48, 0.17);
  } else if (top === 'party') {
    pen.poly(color, [[-0.4, -0.84], [0.4, -0.84], [0, -1.66]], 0);
    pen.disc(home.white, 0, -1.66, 0.14);
  }
}

/** Stands with its feet on (x, y), or sits there */
function person(pen: Pen, home: Home, x: number, y: number, me: Round, turn = 0) {
  const { r, color, legs = 'stand' } = me;
  const leg = legs === 'stand' ? 0.42 : 0;
  const limb = deep(home.look, color, 0.45);
  pen.at(x, y - r * (1 + leg), r, (p) => {
    if (legs !== 'none') for (const s of [-1, 1]) {
      const foot: Dot = legs === 'stand' ? [s * 0.34, 1.36] : [s * 0.42, 1.34];
      p.limb(limb, [[s * 0.3, 0.8], foot], [0.075, 0.075], 0);
      p.form(limb, (c) => {
        c.arc(foot[0] + s * 0.07, foot[1] + 0.06, 0.18, Math.PI, 0);
        c.closePath();
      }, 0);
    }
    const hands = me.hands ?? [[-1.28, 0.4], [1.28, 0.4]];
    for (const [i, [hx, hy]] of hands.entries()) {
      const s = i ? 1 : -1;
      p.limb(limb, [[s * 0.86, 0.12], [mix(s * 0.86, hx, 0.5) + s * 0.1, mix(0.12, hy, 0.5) + 0.12], [hx, hy]], [0.075, 0.075, 0.075], 0);
      p.disc(limb, hx, hy, 0.14);
    }
    p.disc(color, 0, 0, 1);
    p.at(0, 0, 1, (q) => {
      face(q, home, me, color);
      topOf(q, home, me.top ?? 'none', me.hat ?? home.ink);
    }, turn);
  });
}

/** Nobody sees it. It waves all the same. */
function dot(pen: Pen, home: Home, x: number, y: number, color: string) {
  pen.at(x, y - 0.095, 1, (p) => {
    for (const s of [-1, 1]) {
      p.line(color, 0.022, [s * 0.05, -0.02], [s * 0.13, -0.13]);
      p.line(color, 0.022, [s * 0.03, 0.05], [s * 0.035, 0.095]);
    }
    p.disc(color, 0, 0, 0.075);
    const ink = inkOn(home, color);
    for (const s of [-1, 1]) p.disc(ink, s * 0.026, -0.012, 0.013);
    p.arc(ink, 0.012, 0, 0.01, 0.028, 0.2, Math.PI - 0.2);
  });
}

// ── Rooms: from -1 to 1 across, the floor is y = 0, the ceiling y = -1.62 ─────────

interface Visit {
  home: Home;
  /** Is this relative at home? */
  here: (k: number) => boolean;
  color: (k: number) => string;
  size: number;
}
type Room = (pen: Pen, visit: Visit) => void;

const table = (pen: Pen, color: string, x: number, w: number, h: number) => {
  pen.flat(color, x - w / 2, -h, w, 0.1);
  for (const s of [-1, 1]) pen.flat(color, x + s * (w / 2 - 0.12) - 0.045, -h, 0.09, h);
};
const picture = (pen: Pen, { white, wood }: Home, x: number, y: number, draw: (pen: Pen) => void, w = 0.42, h = 0.42) => {
  pen.flat(wood, x - w / 2 - 0.04, y - h / 2 - 0.04, w + 0.08, h + 0.08);
  pen.flat(white, x - w / 2, y - h / 2, w, h);
  draw(pen);
};

const ROOMS: readonly Room[] = [
  // The father rolls out of bed
  (pen, { home, here, color, size }) => {
    pen.flat(home.wood, -1.0, -0.86, 0.12, 0.86);
    pen.flat(home.wood, 0.14, -0.5, 0.1, 0.5);
    pen.flat(home.white, -0.9, -0.44, 1.06, 0.2);
    pen.flat(home.soft, -0.56, -0.5, 0.72, 0.3);
    pen.flat(home.wood, -0.9, -0.24, 1.06, 0.1);
    pen.box(home.white, -0.88, -0.58, 0.36, 0.15, 0, 0);
    if (here(0)) person(pen, home, -0.5, -0.38, { r: 0.24 * size, color: color(1), feel: 'sleep', top: 'nightcap', hat: home.accent, legs: 'none', hands: [[-0.7, 0.7], [0.7, 0.7]] }, -0.3);
    for (const [r, a] of [[0.56, 0.08], [0.72, 0.05]]) pen.arc(home.white, 0.03, 0.62, -0.42, r * size, Math.PI * 1.3, Math.PI * (1.62 + a));
    person(pen, home, 0.62, 0.0, { r: 0.4 * size, color: color(0), feel: 'wow', extra: 'moustache', legs: 'none', gaze: [0.5, 0.4], hands: [[-1.05, -0.75], [0.7, -1.15]] }, 0.75);
    picture(pen, home, -0.2, -1.2, (p) => p.poly(color(2), [[-0.32, -1.06], [-0.08, -1.06], [-0.2, -1.32]], 0));
  },
  // A square comes for tea, and is stared at kindly
  (pen, { home, here, color, size }) => {
    table(pen, home.wood, 0, 0.8, 0.5);
    pen.flat(home.white, -0.15, -0.64, 0.24, 0.15);
    pen.arc(home.white, 0.035, 0.11, -0.57, 0.05, -1.4, 1.4);
    for (const x of [-0.3, 0.24]) pen.flat(home.accent, x, -0.58, 0.1, 0.09);
    // The guest
    pen.at(0.72, -0.44, 0.58 * size, (p) => {
      const limb = deep(home.look, home.accent, 0.45);
      for (const s of [-1, 1]) {
        p.flat(limb, s * 0.22 - 0.05, 0.4, 0.1, 0.42);
        p.flat(limb, s * 0.22 - 0.05, 0.7, 0.2, 0.1);
      }
      p.limb(limb, [[-0.4, 0.05], [-0.66, 0.12], [-0.76, -0.1]], [0.05, 0.05, 0.05], 0);
      p.limb(limb, [[0.4, 0.05], [0.64, 0.24], [0.46, 0.34]], [0.05, 0.05, 0.05], 0);
      p.flat(home.accent, -0.48, -0.48, 0.96, 0.96);
      p.at(0, 0, 0.56, (q) => face(q, { ...home, accent: home.white }, { feel: 'calm', gaze: [-0.5, 0] }, home.accent));
      p.flat(home.ink, -0.3, -0.84, 0.6, 0.38);
      p.flat(home.ink, -0.5, -0.54, 1.0, 0.09);
    });
    person(pen, home, -0.68, 0, { r: 0.33 * size, color: color(0), feel: 'smile', top: 'bun', hat: deep(home.look, color(0), 0.5), gaze: [1, 0], hands: [[-1.2, 0.5], [1.15, 0.1]] });
    if (here(1)) person(pen, home, -0.2, -0.5, { r: 0.14 * size, color: color(1), feel: 'wow', gaze: [1, 0], legs: 'none' });
    if (here(2)) person(pen, home, 0.13, 0, { r: 0.15 * size, color: color(2), feel: 'wow', gaze: [1, -0.6] });
    pen.line(home.ink, 0.024, [0, -1.62], [0, -1.3]);
    pen.poly(home.accent, [[-0.3, -1.06], [0.3, -1.06], [0.14, -1.32], [-0.14, -1.32]], 0);
  },
  // In the bath
  (pen, { home, here, color, size }) => {
    person(pen, home, -0.18, -0.12, { r: 0.4 * size, color: color(0), feel: 'laugh', legs: 'none', hands: [[-1.0, -0.8], [1.1, -0.7]], top: 'curls', hat: home.white });
    pen.flat(home.soft, -0.86, -0.42, 1.36, 0.36);
    pen.flat(home.white, -0.92, -0.48, 1.48, 0.1);
    for (const x of [-0.76, 0.32]) pen.flat(home.wood, x, -0.08, 0.1, 0.08);
    for (const [x, y, r] of [[-0.66, -0.55, 0.1], [-0.5, -0.6, 0.12], [0.24, -0.56, 0.11], [0.4, -0.52, 0.07], [0.36, -1.0, 0.07], [0.52, -1.24, 0.1], [-0.72, -1.1, 0.06]]) pen.disc(home.white, x, y, r);
    pen.flat(home.wood, 0.58, -0.88, 0.06, 0.88);
    pen.flat(home.wood, 0.42, -0.88, 0.22, 0.06);
    if (here(0)) {
      person(pen, home, 0.82, 0, { r: 0.15 * size, color: color(1), feel: 'wow', gaze: [-1, -0.5], hands: [[-1.1, -0.6], [1.1, -0.6]] });
    }
    for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) if ((i + j) % 2) pen.flat(home.wood, -0.95 + i * 0.16, -1.52 + j * 0.16, 0.16, 0.16);
  },
  // The stairs are quicker if one is round
  (pen, { home, here, color, size }) => {
    for (let i = 0; i < 5; i++) pen.flat(i % 2 ? home.wood : home.soft, -1.0 + i * 0.32, -(5 - i) * 0.19, 0.34, (5 - i) * 0.19);
    person(pen, home, -0.8, -0.95, { r: 0.18 * size, color: color(0), feel: 'laugh', top: 'party', hat: home.accent, hands: [[-1.0, -0.9], [1.0, -0.9]] });
    if (here(0)) person(pen, home, -0.28, -0.66, { r: 0.17 * size, color: color(1), feel: 'laugh', legs: 'none', hands: [[-0.9, -0.9], [1, 0.8]] }, 0.9);
    if (here(1)) person(pen, home, 0.16, -0.44, { r: 0.16 * size, color: color(2), feel: 'wow', legs: 'none', hands: [[-0.8, 1.0], [1.1, -0.8]] }, 2.3);
    person(pen, home, 0.72, 0, { r: 0.29 * size, color: color(3), feel: 'smile', gaze: [-0.8, -0.8], top: 'bow', hat: home.accent, hands: [[-1.2, -0.7], [1.0, -1.0]] });
  },
  // The family picture. One is missing, and it is right here
  (pen, { home, here, color, size }) => {
    pen.flat(home.wood, -0.96, -0.66, 1.92, 0.5);
    pen.flat(home.soft, -0.96, -0.34, 1.92, 0.22);
    for (const x of [-0.98, 0.84]) pen.flat(home.soft, x, -0.48, 0.16, 0.4);
    for (const x of [-0.86, 0.76]) pen.flat(home.ink, x, -0.1, 0.09, 0.1);
    person(pen, home, -0.5, -0.32, { r: 0.33 * size, color: color(0), feel: 'smile', top: 'bowler', legs: 'sit', extra: 'moustache', hands: [[-1.0, 0.5], [0.8, 0.8]] });
    person(pen, home, 0.12, -0.32, { r: 0.27 * size, color: color(1), feel: 'laugh', top: 'curls', hat: home.white, legs: 'sit', extra: 'none', hands: [[-0.8, 0.8], [0.8, 0.8]] });
    if (here(0)) person(pen, home, 0.58, -0.32, { r: 0.18 * size, color: color(2), feel: 'wow', top: 'cap', hat: home.accent, legs: 'sit' });
    if (here(1)) person(pen, home, 0.1, -0.31, { r: 0.1 * size, color: color(3), feel: 'smile', legs: 'none', hands: [[-0.9, -0.5], [0.9, -0.5]] });
    dot(pen, home, 0.62, 0.01, home.white);
    picture(pen, home, 0.52, -1.24, (p) => {
      for (const [x, y, r, k] of [[0.42, -1.2, 0.11, 0], [0.6, -1.18, 0.09, 1], [0.52, -1.33, 0.055, 2]]) p.disc(color(k), x, y, r);
    }, 0.48);
  },
  // The cook: dough is always round
  (pen, { home, here, color, size }) => {
    pen.flat(home.wood, 0.12, -0.62, 0.88, 0.62);
    pen.flat(home.ink, 0.22, -0.44, 0.4, 0.32);
    pen.flat(home.accent, 0.27, -0.26, 0.3, 0.1);
    for (const y of [-0.42, -0.28, -0.14]) pen.flat(home.white, 0.76, y, 0.14, 0.05);
    pen.flat(home.white, 0.08, -0.68, 0.94, 0.08);
    pen.flat(home.ink, 0.46, -0.82, 0.4, 0.15);
    pen.flat(home.ink, 0.36, -0.79, 0.1, 0.045);
    if (here(0)) person(pen, home, 0.66, -0.8, { r: 0.13 * size, color: color(1), feel: 'laugh', legs: 'none', gaze: [-1, 0], hands: [[-0.9, -0.8], [0.9, -0.8]] });
    person(pen, home, -0.42, 0, { r: 0.37 * size, color: color(0), feel: 'calm', gaze: [0.9, 0], hands: [[-1.2, 0.3], [1.3, -0.3]], extra: 'glasses' });
    pen.flat(home.white, -0.62, -0.42 * size, 0.42, 0.34);
    pen.flat(home.accent, -0.54, -0.34 * size, 0.12, 0.1);
    pen.line(home.white, 0.04, [0.05, -0.62], [0.12, -1.0]);
    pen.box(home.white, -0.66, -1.24 * size, 0.48, 0.22, 0, 0);
    pen.flat(home.white, -0.6, -1.06 * size, 0.36, 0.18);
    for (const [x, w] of [[0.2, 0.2], [0.52, 0.14], [0.76, 0.18]]) pen.flat(home.soft, x, -1.36, w, 0.2);
    pen.flat(home.wood, 0.12, -1.16, 0.88, 0.06);
  },
  // They stand on one another, and the lamp still will not do it
  (pen, { home, here, color, size }) => {
    const [a, b, c] = [0.36 * size, 0.23 * size, 0.14 * size];
    person(pen, home, -0.3, 0, { r: a, color: color(0), feel: 'calm', hands: [[-1.2, -0.6], [1.2, -0.6]], extra: 'moustache' });
    const y1 = -a * 2.38;
    person(pen, home, -0.3, y1, { r: b, color: color(1), feel: 'wow', legs: 'none', hands: [[-1.3, -0.4], [1.3, -0.4]] });
    person(pen, home, -0.28, y1 - b * 1.96, { r: c, color: color(2), feel: 'smile', legs: 'none', gaze: [0.8, -0.7], hands: [[-1, 0.2], [1.5, -0.7]] });
    pen.line(home.ink, 0.024, [0.2, -1.62], [0.2, -1.42]);
    pen.flat(home.white, 0.11, -1.42, 0.18, 0.2);
    pen.flat(home.wood, 0.46, -1.1, 0.5, 1.1);
    for (const y of [-1.02, -0.68, -0.34]) pen.flat(home.soft, 0.51, y, 0.4, 0.27);
    if (here(0)) person(pen, home, 0.72, -1.1, { r: 0.14 * size, color: color(3), feel: 'sleep', legs: 'none', hands: [[-0.8, 0.8], [0.8, 0.8]] }, 0.1);
    dot(pen, home, 0.24, 0.01, home.white);
  },
  // The piano lesson
  (pen, { home, here, color, size }) => {
    pen.flat(home.ink, 0.22, -0.98, 0.72, 0.98);
    pen.flat(home.ink, -0.02, -0.56, 0.3, 0.14);
    for (let i = 0; i < 4; i++) pen.flat(home.white, 0.0 + i * 0.06, -0.6, 0.045, 0.07);
    pen.flat(home.accent, 0.36, -0.82, 0.44, 0.26);
    pen.flat(home.soft, -0.72, -0.2, 0.5, 0.09);
    for (const x of [-0.68, -0.33]) pen.flat(home.soft, x, -0.2, 0.07, 0.2);
    person(pen, home, -0.46, -0.2, { r: 0.33 * size, color: color(0), feel: 'laugh', legs: 'none', gaze: [0.6, -0.2], hands: [[1.0, 0.36], [1.35, -0.12]], top: 'bow', hat: home.accent });
    if (here(0)) person(pen, home, 0.58, -0.98, { r: 0.15 * size, color: color(1), feel: 'sleep', legs: 'none', hands: [[-1, 0.6], [1, 0.6]] });
    for (const [x, y] of [[-0.02, -1.26], [0.22, -1.42], [-0.3, -1.46]]) {
      pen.disc(home.ink, x, y, 0.055, 0.045);
      pen.flat(home.ink, x + 0.03, y - 0.19, 0.022, 0.19);
      pen.flat(home.ink, x + 0.03, y - 0.19, 0.1, 0.045);
    }
  },
];

const BAY = 2.24;
const FLOOR = 1.8;

// scheme-mode: semantic — bg only tints the walls between rooms, every room takes flat colours from the foregrounds
export const circleFamilyHouse: PatternGenerator = {
  name: 'circle-family-house',
  displayName: 'Circle Family House',
  description:
    'In this house everybody is a circle, and the furniture is not. Father rolls out of bed, the smallest is a dot and gets overlooked, and a square comes for tea and is stared at very kindly.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const circleSize = getParam(options, paramDefs, 'circleSize');
    const relatives = getParam(options, paramDefs, 'relatives');
    const rooms = getParam(options, paramDefs, 'rooms');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const { pen, halfX, halfY } = stageOf(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.25, 105, 0);
    const [slideX, slideY, firstRoom, firstPaint] = rolls(forkRand(rand), 4);
    const roomAt = forkPlaces(rand);

    const by = (level: number) => lerpColor(ink, pale, level);
    const paints = single ? [by(0.94), by(0.34), by(0.66), by(0.8), by(0.5)] : look.brights;
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const beam = lerpColor(bg, night ? ink : white, night ? 0.5 : 0.7);
    pen.flat(beam, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [offX, offY] = [(slideX - 0.5) * BAY, (slideY - 0.5) * FLOOR + 0.8];

    for (let row = Math.floor((-halfY - offY) / FLOOR); (row - 1) * FLOOR + offY < halfY; row++) {
      const y0 = row * FLOOR + offY;
      const shift = offX + wrap(row, 2) * BAY * 0.5;
      for (let col = Math.floor((-halfX - shift) / BAY) - 1; (col - 0.5) * BAY + shift < halfX; col++) {
        const own = rolls(roomAt(row, col), 7);
        const serial = col + row * 3;
        const first = serial * 2 + row + Math.floor(firstPaint * paints.length);
        // A strong wall, or its pale or its dark sister
        const hue = paints[wrap(first, paints.length)];
        const shade = wrap(col + row * 2, 3);
        const wall = shade === 0 ? hue : shade === 1 ? lerpColor(hue, white, single ? 0.5 : 0.62) : lerpColor(hue, ink, 0.45);
        const others = paints.filter((color) => distinct(wall, [color, white, ink], 110) === color);
        const cast = others.length ? others : [distinct(wall, [white, ink], 100)];
        const wood = distinct(wall, [lerpColor(wall, ink, 0.45), lerpColor(wall, white, 0.4)], 70);
        const home: Home = {
          look,
          ink,
          white,
          wall,
          floor: lerpColor(wall, ink, 0.3),
          wood,
          soft: lerpColor(wall, white, shade === 1 ? 0.7 : 0.34),
          accent: distinct(wall, [cast[wrap(first, cast.length)], white, ink], 90),
          paints,
        };
        const x = shift + col * BAY;
        const [w, h] = [BAY - 0.1, FLOOR - 0.1];
        if (x + BAY < -halfX || x - BAY > halfX) continue;
        pen.flat(wall, x - w / 2, y0 - h, w, h);
        // A bright field of light from a window that is not there
        pen.facet(lerpColor(wall, white, 0.14), [x - w / 2, y0 - h], [x - w / 2 + 0.8, y0 - h], [x + w / 2 - 0.3, y0], [x - w / 2 + 0.3, y0]);
        pen.flat(home.floor, x - w / 2, y0 - 0.1, w, 0.1);
        const mirror = own[0] < 0.5;
        const visit: Visit = {
          home,
          here: (k) => own[1 + k] < relatives,
          color: (k) => cast[wrap(k + Math.floor(own[5] * cast.length), cast.length)],
          size: circleSize,
        };
        pen.at(x, y0 - 0.1, 1, (p) => {
          p.clip((c) => c.rect(-w / 2, -h + 0.1, w, h - 0.1), () => ROOMS[wrap(serial + Math.floor(firstRoom * ROOMS.length), rooms)](p, visit));
        }, 0, mirror, 0);
      }
    }
    ctx.restore();
  },
};
