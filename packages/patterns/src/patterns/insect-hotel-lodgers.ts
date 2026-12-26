import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'roomSize', label: 'Room Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lodgers', label: 'Lodgers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'materials', label: 'Kinds of Material', min: 2, max: 8, step: 1, defaultValue: 8 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Things shrink more slowly than the granularity grows and hardly below `smallest`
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

/** How far two colours lie from each other, 0 to 441 */
function apart(one: string, other: string): number {
  const [a, b] = [hexToRgb(one), hexToRgb(other)];
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** The first colour that is easy to tell from `base`, by hue or by brightness */
const distinct = (base: string, candidates: readonly string[], far = 105): string => candidates.find((color) => apart(base, color) >= far) ?? contrastingColor(base, candidates);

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

// ── Insects, one unit tall, feet at y = 0 ─────────

interface Bug {
  body: string;
  /** Stripes, dots and the edge of the wings */
  mark: string;
  face: string;
  limbs: string;
  coat: 'stripes' | 'dots' | 'shell' | 'plain' | 'glow';
  wings?: 'clear' | 'moth' | 'fancy';
  feelers: 'balls' | 'feather' | 'long' | 'jaws';
  /** Pincers at the end of the body */
  tail?: boolean;
  slim?: number;
}

interface Stance {
  /** Both upper hands, the left one first */
  hands: readonly [Dot, Dot];
  /** Both lower hands */
  low?: readonly [Dot, Dot];
  face?: number;
  mood?: 'smile' | 'shut' | 'open' | 'cross';
  lean?: number;
  sits?: boolean;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  hat?: (pen: Pen) => void;
}

/** Eyes and mouth on a head of radius one */
function bugFace(pen: Pen, face: string, turn: number, mood: Stance['mood'] = 'smile') {
  const { look } = pen;
  const line = distinct(face, [look.ink, look.pale], 90);
  const s = turn * 0.34;
  for (const side of [-1, 1]) {
    const x = s + side * 0.4;
    if (mood === 'shut') pen.arc(line, 0.12, x, -0.12, 0.2, 0.1 * Math.PI, 0.9 * Math.PI);
    else {
      pen.disc(line, x, -0.1, 0.18, 0.25);
      pen.disc(light(look, face, 0.75), x - 0.05, -0.2, 0.06, 0.08);
    }
    if (mood === 'cross') pen.line(line, 0.12, [x - side * 0.22, -0.4], [x + side * 0.2, -0.58]);
    pen.disc(lerpColor(face, look.single ? look.ink : near(look, 4, 0.5), 0.28), s * 1.1 + side * 0.66, 0.3, 0.15, 0.11);
  }
  if (mood === 'open') pen.disc(line, s, 0.46, 0.16, 0.2);
  else if (mood === 'cross') pen.arc(line, 0.12, s, 0.68, 0.24, 1.2 * Math.PI, 1.8 * Math.PI);
  else pen.arc(line, 0.12, s, 0.24, 0.28, 0.15 * Math.PI, 0.85 * Math.PI);
}

function feelers(pen: Pen, bug: Bug, turn: number) {
  for (const side of [-1, 1]) {
    const x = side * 0.42 + turn * 0.2;
    if (bug.feelers === 'long') pen.curve(bug.limbs, 0.12, [[x, -0.7], [x + side * 0.4, -1.6], [x + side * 1.3, -2]]);
    else if (bug.feelers === 'jaws') pen.limb(bug.limbs, [[x * 0.9, -0.75], [x + side * 0.5, -1.3], [x + side * 0.2, -1.95]], [0.2, 0.17, 0.05]);
    else {
      const tip: Dot = [x + side * 0.5, -1.7];
      pen.curve(bug.limbs, 0.12, [[x, -0.75], [x + side * 0.1, -1.3], tip]);
      if (bug.feelers === 'balls') pen.disc(bug.limbs, tip[0], tip[1], 0.17);
      else for (const t of [0.25, 0.5, 0.75, 1]) pen.line(bug.limbs, 0.1, [mix(x, tip[0], t) - 0.26, mix(-0.75, tip[1], t) - 0.2], [mix(x, tip[0], t), mix(-0.75, tip[1], t)], [mix(x, tip[0], t) + 0.26, mix(-0.75, tip[1], t) - 0.2]);
    }
  }
}

function drawBug(pen: Pen, bug: Bug, { hands, low, face = 0, mood, lean = 0, sits = false, held, hat }: Stance) {
  const { look } = pen;
  const slim = bug.slim ?? 1;
  const { body, mark, limbs } = bug;
  if (bug.wings === 'clear') for (const side of [-1, 1]) for (const [turn, long] of [[0.95, 0.32], [1.75, 0.24]] as const) {
    pen.at(side * 0.08, -0.6, 1, (w) => w.ball(withAlpha(lerpColor(look.pale, near(look, 200, 0.8), 0.3), 0.85), 0, -long * 0.75, long * 0.38, long * 0.75, 0, 0.012), side * turn);
  }
  if (bug.wings === 'moth' || bug.wings === 'fancy') for (const side of [-1, 1]) {
    const wide = bug.wings === 'fancy' ? 1.12 : 1;
    pen.at(0, 0, 1, (w) => {
      w.blob(deep(look, mark, 0.12), [[0.04, -0.5], [0.3 * wide, -0.44], [0.4 * wide, -0.2], [0.26, -0.06], [0.08, -0.24]]);
      w.blob(mark, [[0.04, -0.66], [0.3, -0.86 * wide], [0.52 * wide, -0.84], [0.48 * wide, -0.52], [0.26, -0.38], [0.06, -0.44]]);
      w.disc(body, 0.35 * wide, -0.66, 0.09, 0.1);
      w.disc(limbs, 0.35 * wide, -0.66, 0.045, 0.05);
      w.disc(body, 0.24, -0.23, 0.055);
      for (const k of [0, 1, 2]) w.disc(light(look, mark, 0.6), 0.47 * wide - k * 0.045, -0.51 + k * 0.05, 0.02);
    }, 0, side < 0);
  }
  for (const side of [-1, 1]) {
    const foot: Dot = sits ? [side * 0.13 + face * 0.2, -0.06] : [side * 0.1, -0.03];
    pen.curve(limbs, 0.05, sits ? [[side * 0.06, -0.24], [side * 0.14 + face * 0.2, -0.26], foot] : [[side * 0.06, -0.26], [side * 0.11, -0.14], foot]);
    pen.ball(limbs, foot[0] + face * 0.02, foot[1] + 0.004, 0.06, 0.035, 0, 0.012);
  }
  if (bug.tail) for (const side of [-1, 1]) pen.curve(limbs, 0.045, [[side * 0.05, -0.2], [side * 0.15, -0.1], [side * 0.05, -0.01]]);
  pen.at(0, -0.24, 1, (torso) => {
    const belly = (c: Ctx) => c.ellipse(0, -0.17, 0.17 * slim, 0.24, 0, 0, TAU);
    for (const side of [-1, 1]) if (low) torso.curve(limbs, 0.04, [[side * 0.08, -0.26], [(side * 0.24 + low[side < 0 ? 0 : 1][0]) / 2, -0.16], [low[side < 0 ? 0 : 1][0], low[side < 0 ? 0 : 1][1] + 0.24]]);
    torso.form(body, belly);
    torso.clip(belly, () => {
      if (bug.coat === 'stripes') for (const y of [-0.33, -0.19, -0.05]) torso.flat(mark, -0.3, y, 0.6, 0.068);
      if (bug.coat === 'dots' || bug.coat === 'shell') {
        torso.line(deep(look, body, 0.6), 0.018, [0, -0.42], [0, 0.1]);
        if (bug.coat === 'dots') for (const [x, y, r] of [[-0.08, -0.28, 0.035], [0.08, -0.28, 0.035], [-0.09, -0.12, 0.04], [0.09, -0.12, 0.04], [-0.04, 0.01, 0.025], [0.04, 0.01, 0.025]]) torso.disc(mark, x * slim, y, r);
        else for (const side of [-1, 1]) torso.curve(light(look, body, 0.45), 0.024, [[side * 0.09, -0.32], [side * 0.12, -0.2], [side * 0.1, -0.06]]);
      }
      if (bug.coat === 'glow') torso.flat(mark, -0.3, -0.16, 0.6, 0.3);
      if (bug.coat === 'plain') for (const y of [-0.28, -0.16, -0.04]) torso.line(deep(look, body, 0.35), 0.014, [-0.2, y], [0.2, y]);
      torso.disc(withAlpha(look.ink, 0.13), 0.13 * slim, -0.12, 0.09, 0.26);
    });
    torso.ball(bug.wings === 'clear' && bug.coat === 'stripes' ? light(look, body, 0.4) : deep(look, body, 0.14), 0, -0.4, 0.115 * slim, 0.09);
    for (const i of [0, 1] as const) {
      const side = i ? 1 : -1;
      const hand: Dot = [hands[i][0], hands[i][1] + 0.24];
      const from: Dot = [side * 0.09 * slim, -0.4];
      torso.limb(limbs, [from, elbow(from, hand, 0.19, 0.19, side), hand], [0.026, 0.023, 0.022], 0);
      torso.disc(limbs, hand[0], hand[1], 0.036);
      const thing = held?.[i];
      if (thing) torso.at(hand[0], hand[1], 1, thing);
    }
    torso.at(face * 0.03, -0.59, 0.155, (head) => {
      feelers(head, bug, face);
      head.ball(bug.face, 0, 0, 1.06, 0.98, 0, 0.14);
      bugFace(head, bug.face, face, mood);
      hat?.(head);
    }, 0, false, 0.14);
  }, lean);
}

// ── Luggage and furniture ─────────

function suitcase(pen: Pen, color: string, x: number, y: number, w: number, h: number, kind = 0, turn = 0) {
  const { look } = pen;
  pen.at(x, y, 1, (p) => {
    p.stroke(deep(look, color, 0.6), 0.02, (c) => c.roundRect(-w * 0.17, -h - 0.032, w * 0.34, 0.06, 0.02));
    p.box(color, -w / 2, -h, w, h, h * 0.16);
    const trim = distinct(color, [light(look, color, 0.6), look.ink], 70);
    if (kind % 3 === 0) for (const side of [-1, 1]) p.flat(trim, side * w * 0.26 - w * 0.04, -h, w * 0.08, h);
    else if (kind % 3 === 1) {
      p.disc(trim, -w * 0.2, -h * 0.55, h * 0.18);
      p.at(w * 0.2, -h * 0.5, h * 0.24, (s) => s.facet(trim, [0, -1], [0.9, 0.7], [-0.9, 0.7]), 0.3);
    } else for (const k of [0.3, 0.6]) p.flat(trim, -w / 2, -h * k - h * 0.07, w, h * 0.13);
    p.flat(deep(look, color, 0.55), -w * 0.05, -h * 1.0, w * 0.1, h * 0.14);
  }, turn);
}

const bubble = (pen: Pen, color: string, x: number, y: number, rx: number, ry: number, tip: Dot) => pen.form(color, (c) => {
  const to = Math.atan2(tip[1] - y, tip[0] - x);
  c.ellipse(x, y, rx, ry, 0, to + 0.24, to - 0.24 + TAU);
  c.lineTo(...tip);
  c.closePath();
});

const bulb = (pen: Pen, x: number, y: number, r: number, color: string) => {
  pen.ball(color, x, y, r);
  pen.box(pen.look.ink, x - r * 0.45, y + r * 0.85, r * 0.9, r * 0.7, r * 0.15, 0);
};

function lamp(pen: Pen, x: number, y: number, color: string, glow: string) {
  pen.line(pen.look.ink, 0.01, [x, -0.8], [x, y]);
  pen.disc(withAlpha(glow, 0.35), x, y + 0.08, 0.17, 0.13);
  pen.form(color, (c) => {
    c.moveTo(x - 0.028, y);
    c.lineTo(x + 0.028, y);
    c.lineTo(x + 0.09, y + 0.075);
    c.lineTo(x - 0.09, y + 0.075);
    c.closePath();
  });
  pen.disc(glow, x, y + 0.082, 0.034, 0.024);
}

// ── Rooms. The floor is at y = 0, the ceiling at -0.74, the middle at x = 0. ─────────

interface Room {
  look: Look;
  /** Half of the width of the room */
  half: number;
  wall: string;
  wood: string;
  glow: string;
  /** A strong colour that stands out from the wall */
  any: (k: number) => string;
  tone: (hue: number, level: number) => string;
  bug: (kind: keyof ReturnType<typeof speciesOf>) => Bug;
}
type Scene = (pen: Pen, room: Room) => void;

/** The kinds of insects in the colours of the palette */
function speciesOf(look: Look) {
  const { ink, pale, night } = look;
  const dark = lerpColor(ink, near(look, 260, 0.2), 0.2);
  const limbs = night ? lerpColor(ink, near(look, 260, 0.3), 0.35) : dark;
  const [gold, red, green, blue, plum, rust] = [near(look, 46, 0.74), near(look, 6, 0.46), near(look, 140, 0.42), near(look, 210, 0.42), near(look, 310, 0.42), near(look, 22, 0.5)];
  const fair = (color: string, by = 0.72) => (look.single ? lerpColor(color, pale, by) : toned(look, color, 0.5 + by * 0.4));
  const bugs = {
    bee: { body: gold, mark: dark, face: fair(gold, 0.45), limbs, coat: 'stripes', wings: 'clear', feelers: 'balls' },
    bumble: { body: lerpColor(rust, gold, 0.3), mark: fair(gold, 0.8), face: fair(gold, 0.4), limbs, coat: 'stripes', wings: 'clear', feelers: 'balls', slim: 1.24 },
    beetle: { body: green, mark: fair(green), face: fair(green, 0.62), limbs, coat: 'shell', feelers: 'jaws', slim: 1.18 },
    earwig: { body: rust, mark: dark, face: fair(rust, 0.6), limbs, coat: 'plain', feelers: 'long', tail: true, slim: 0.78 },
    moth: { body: fair(plum, 0.5), mark: lerpColor(plum, pale, 0.3), face: fair(plum, 0.75), limbs, coat: 'plain', wings: 'moth', feelers: 'feather' },
    lady: { body: red, mark: dark, face: fair(red, 0.7), limbs, coat: 'dots', feelers: 'balls', slim: 1.22 },
    butterfly: { body: blue, mark: lerpColor(red, gold, 0.45), face: fair(blue, 0.75), limbs, coat: 'plain', wings: 'fancy', feelers: 'balls', slim: 0.7 },
    firefly: { body: dark, mark: near(look, 56, 0.9), face: fair(red, 0.6), limbs, coat: 'glow', feelers: 'long', slim: 0.95 },
    ant: { body: lerpColor(red, ink, 0.35), mark: dark, face: fair(rust, 0.45), limbs, coat: 'plain', feelers: 'balls', slim: 0.82 },
    hopper: { body: lerpColor(green, gold, 0.35), mark: fair(green), face: fair(green, 0.45), limbs, coat: 'plain', feelers: 'long', slim: 0.72 },
    weevil: { body: blue, mark: fair(gold), face: fair(blue, 0.62), limbs, coat: 'dots', feelers: 'balls', slim: 1.1 },
  } satisfies Record<string, Bug>;
  return bugs as Record<keyof typeof bugs, Bug>;
}

const BUG = 0.58;
const bugAt = (pen: Pen, bug: Bug, x: number, stance: Stance, size = BUG, y = 0) => pen.at(x, y, size, (p) => drawBug(p, bug, stance), 0, false, 0.022);

/** A line through a long body with many feet: centipede and caterpillar */
function longBody(pen: Pen, color: string, mark: string, points: readonly Dot[], r: number, feet?: (x: number, y: number, i: number) => void) {
  const spots = sampleLimb(points, [r], 8);
  let gone = 0;
  let last = spots[0];
  let i = 0;
  const balls: [number, number, number][] = [];
  for (const spot of spots) {
    gone += Math.hypot(spot[0] - last[0], spot[1] - last[1]);
    last = spot;
    if (gone < r * 1.05 && i > 0) continue;
    gone = 0;
    balls.push([spot[0], spot[1], i++]);
  }
  for (const [x, y, k] of balls) feet?.(x, y, k);
  for (const [x, y, k] of balls) pen.ball(k % 2 ? mark : color, x, y, r, r * 1.04);
}

function spider(pen: Pen, room: Room, x: number, y: number) {
  const { look, tone } = room;
  const body = distinct(room.wall, [lerpColor(near(look, 280, 0.24), look.ink, 0.3), tone(280, 0.6)], 90);
  const face = light(look, near(look, 280, 0.5), 0.6);
  pen.at(x, y, 1, (p) => {
    p.ball(body, 0, 0.03, 0.15, 0.13);
    p.ball(face, 0, -0.13, 0.105, 0.095);
    p.at(0, -0.12, 0.1, (head) => {
      bugFace(head, face, -0.3);
      for (const side of [-1, 1]) head.disc(distinct(face, [look.ink, look.pale], 90), side * 0.24 - 0.1, -0.56, 0.09, 0.11);
      head.box(tone(6, 0.46), -0.62, -1.46, 1.24, 0.62, 0.1);
      head.flat(tone(46, 0.75), -0.62, -1.02, 1.24, 0.18);
      head.disc(tone(46, 0.75), 0, -1.46, 0.16);
    });
    p.facet(tone(6, 0.46), [0, -0.02], [-0.07, -0.06], [-0.07, 0.02]);
    p.facet(tone(6, 0.46), [0, -0.02], [0.07, -0.06], [0.07, 0.02]);
  });
  return body;
}

const LOBBY: Scene = (pen, room) => {
  // The spider runs the desk with all its arms, and a moth asks for a room without a lamp
  const { look, tone, any, wood } = room;
  const gold = tone(46, 0.72);
  pen.box(deep(look, wood, 0.3), 0.06, -0.62, 0.5, 0.3, 0.02);
  for (let i = 0; i < 12; i++) {
    const [x, y] = [0.12 + (i % 6) * 0.076, -0.57 + Math.floor(i / 6) * 0.13];
    pen.disc(gold, x, y, 0.013);
    if (i !== 4 && i !== 7) {
      pen.line(gold, 0.011, [x, y + 0.02], [x, y + 0.07]);
      pen.arc(gold, 0.011, x, y + 0.03, 0.016, 0, TAU);
    }
  }
  const body = spider(pen, room, 0.3, -0.36);
  for (const [a, b, c] of [[[0.18, -0.4], [0.02, -0.52], [0.0, -0.33]], [[0.42, -0.4], [0.62, -0.54], [0.6, -0.4]], [[0.42, -0.36], [0.56, -0.42], [0.5, -0.29]], [[0.2, -0.36], [0.1, -0.42], [0.14, -0.3]]] as readonly Dot[][]) pen.curve(body, 0.026, [a, b, c]);
  pen.box(wood, 0.02, -0.29, 0.64, 0.29, 0.015);
  pen.box(light(look, wood, 0.3), -0.02, -0.32, 0.72, 0.045, 0.012);
  for (const x of [0.1, 0.31, 0.52]) pen.box(deep(look, wood, 0.16), x - 0.02, -0.23, 0.14, 0.18, 0.01, 0.01);
  pen.form(gold, (c) => c.arc(0.17, -0.32, 0.045, Math.PI, TAU));
  pen.disc(gold, 0.17, -0.375, 0.012);
  pen.poly(look.pale, [[0.33, -0.335], [0.52, -0.335], [0.5, -0.355], [0.35, -0.355]], 0.01);
  pen.arc(gold, 0.016, 0.62, -0.36, 0.022, 0, TAU);
  pen.line(gold, 0.016, [0.62, -0.34], [0.62, -0.27]);
  const moth = room.bug('moth');
  bugAt(pen, moth, -0.34, { hands: [[-0.3, -0.3], [0.3, -0.56]], face: 1, mood: 'open' }, 0.62);
  suitcase(pen, any(1), -0.53, 0, 0.19, 0.17, 1);
  suitcase(pen, any(3), -0.1, 0, 0.14, 0.12, 0);
  bubble(pen, look.pale, -0.12, -0.6, 0.14, 0.095, [-0.24, -0.47]);
  bulb(pen, -0.12, -0.625, 0.04, tone(50, 0.8));
  pen.line(near(look, 4, 0.44), 0.024, [-0.21, -0.55], [-0.03, -0.65]);
};

const PORTERS: Scene = (pen, room) => {
  // Two ants move a mountain of luggage
  const { any, tone } = room;
  const ant = room.bug('ant');
  const cap = (pen2: Pen) => {
    pen2.box(tone(6, 0.46), -0.66, -1.5, 1.32, 0.62, 0.12);
    pen2.flat(tone(46, 0.75), -0.66, -1.08, 1.32, 0.18);
  };
  pen.box(tone(46, 0.7), -0.34, -0.12, 0.66, 0.035, 0.015);
  pen.stroke(tone(46, 0.7), 0.024, (c) => {
    c.moveTo(-0.33, -0.12);
    c.lineTo(-0.33, -0.5);
    c.quadraticCurveTo(-0.33, -0.68, -0.01, -0.68);
    c.quadraticCurveTo(0.31, -0.68, 0.31, -0.5);
    c.lineTo(0.31, -0.12);
  });
  for (const x of [-0.24, 0.22]) pen.ball(pen.look.ink, x, -0.045, 0.045);
  suitcase(pen, any(0), -0.14, -0.12, 0.32, 0.2, 0);
  suitcase(pen, any(2), 0.17, -0.12, 0.22, 0.15, 2);
  suitcase(pen, any(3), -0.12, -0.33, 0.24, 0.14, 1);
  suitcase(pen, any(4), 0.16, -0.28, 0.2, 0.18, 1, 0.04);
  pen.ball(any(1), -0.08, -0.53, 0.075, 0.055);
  pen.line(any(4), 0.02, [0.05, -0.62], [0.24, -0.44]);
  bugAt(pen, ant, -0.52, { hands: [[-0.02, -0.52], [0.26, -0.56]], face: 1, hat: cap, lean: 0.14 });
  bugAt(pen, ant, 0.51, { hands: [[-0.28, -0.5], [-0.02, -0.74]], face: -1, mood: 'open', hat: cap });
};

const bedOf = (pen: Pen, room: Room, x: number, w: number, blanket: string, dots: string) => {
  const { look, wood } = room;
  pen.box(wood, x - w / 2 - 0.03, -0.38, 0.05, 0.38, 0.02);
  pen.box(wood, x + w / 2 - 0.02, -0.25, 0.05, 0.25, 0.02);
  pen.box(wood, x - w / 2, -0.13, w, 0.06, 0.01);
  pen.box(look.pale, x - w / 2 + 0.02, -0.2, w - 0.04, 0.08, 0.03);
  pen.box(look.pale, x - w / 2 + 0.03, -0.27, 0.2, 0.09, 0.04);
  return () => {
    const trace = (c: Ctx) => {
      c.moveTo(x - w * 0.2, -0.1);
      c.bezierCurveTo(x - w * 0.24, -0.4, x + w * 0.2, -0.36, x + w * 0.46, -0.22);
      c.lineTo(x + w * 0.46, -0.08);
      c.closePath();
    };
    pen.form(blanket, trace);
    pen.clip(trace, () => {
      for (let i = 0; i < 12; i++) pen.disc(dots, x - w * 0.16 + (i % 6) * 0.11 + (i > 5 ? 0.05 : 0), -0.27 + Math.floor(i / 6) * 0.11, 0.026);
    });
  };
};

const ROOMS: readonly Scene[] = [
  (pen, room) => { // A bee unpacks its jumpers, all with the same stripes
    const { any, tone, wood, look } = room;
    pen.line(wood, 0.022, [0.08, -0.58], [0.46, -0.58]);
    for (const [i, x] of [0.15, 0.27, 0.39].entries()) {
      const cloth = [tone(46, 0.72), tone(200, 0.5), tone(6, 0.5)][i];
      pen.arc(wood, 0.01, x, -0.585, 0.016, Math.PI, TAU);
      pen.poly(cloth, [[x - 0.025, -0.56], [x + 0.025, -0.56], [x + 0.07, -0.5], [x + 0.045, -0.46], [x + 0.04, -0.34], [x - 0.04, -0.34], [x - 0.045, -0.46], [x - 0.07, -0.5]], 0.012);
      for (const y of [-0.47, -0.41]) pen.line(look.ink, 0.018, [x - 0.036, y], [x + 0.036, y]);
    }
    for (const side of [-1, 1]) pen.line(wood, 0.024, [0.27 - side * 0.15, 0], [0.27 + side * 0.15, -0.16]);
    pen.box(any(1), 0.08, -0.25, 0.38, 0.1, 0.02);
    pen.form(any(1), (c) => {
      c.moveTo(0.44, -0.25);
      c.lineTo(0.55, -0.44);
      c.lineTo(0.5, -0.47);
      c.lineTo(0.4, -0.25);
      c.closePath();
    });
    for (const [i, x] of [0.14, 0.23, 0.32].entries()) pen.box([look.pale, tone(6, 0.5), tone(46, 0.72)][i], x, -0.29, 0.085, 0.05, 0.02, 0.012);
    bugAt(pen, room.bug('bee'), -0.2, {
      hands: [[-0.26, -0.44], [0.28, -0.6]], face: 0.8, held: [null, (p) => {
        p.poly(look.pale, [[-0.04, -0.02], [0.14, -0.02], [0.22, 0.09], [0.15, 0.14], [0.14, 0.3], [-0.04, 0.3], [-0.05, 0.14], [-0.12, 0.09]]);
        for (const y of [0.1, 0.18, 0.26]) p.line(look.ink, 0.03, [-0.02, y], [0.12, y]);
      }],
    }, 0.62);
  },
  (pen, room) => { // A beetle takes a shower
    const { look, tone, any } = room;
    const steel = lerpColor(look.pale, look.ink, 0.3);
    const water = tone(205, 0.6);
    for (let j = 0; j < 5; j++) for (let i = 0; i < 6; i++) if ((i + j) % 2 === 0) pen.flat(withAlpha(water, 0.35), -0.36 + i * 0.13, -0.7 + j * 0.13, 0.13, 0.13);
    pen.stroke(steel, 0.024, (c) => {
      c.moveTo(-0.34, -0.1);
      c.lineTo(-0.34, -0.6);
      c.quadraticCurveTo(-0.34, -0.68, -0.22, -0.68);
      c.lineTo(-0.1, -0.68);
    });
    pen.form(steel, (c) => {
      c.moveTo(-0.13, -0.68);
      c.lineTo(-0.07, -0.68);
      c.lineTo(-0.0, -0.62);
      c.lineTo(-0.2, -0.62);
      c.closePath();
    });
    bugAt(pen, room.bug('beetle'), -0.08, {
      hands: [[-0.2, -0.94], [0.24, -0.88]], low: [[-0.2, -0.42], [0.22, -0.42]], mood: 'shut',
      hat: (h) => { for (const [x, y, r] of [[-0.6, -0.8, 0.4], [0, -1.05, 0.5], [0.6, -0.8, 0.4], [0.2, -1.5, 0.3]]) h.ball(look.pale, x, y, r, r, 0, 0.08); },
    });
    for (let i = 0; i < 14; i++) pen.line(water, 0.012, [-0.2 + (i % 7) * 0.033, -0.6 + (i * 37 % 11) * 0.03], [-0.21 + (i % 7) * 0.034, -0.56 + (i * 37 % 11) * 0.03]);
    pen.form(look.pale, (c) => {
      c.moveTo(-0.4, -0.18);
      c.lineTo(0.28, -0.18);
      c.quadraticCurveTo(0.26, -0.02, 0.16, -0.02);
      c.lineTo(-0.28, -0.02);
      c.quadraticCurveTo(-0.38, -0.02, -0.4, -0.18);
    });
    for (const [x, r] of [[-0.3, 0.04], [-0.2, 0.05], [0.14, 0.045], [0.22, 0.034]]) pen.ball(look.pale, x, -0.2, r, r, 0, 0.012);
    pen.blob(tone(48, 0.76), [[0.02, -0.2], [0.01, -0.26], [0.06, -0.25], [0.08, -0.29], [0.13, -0.27], [0.11, -0.22], [0.09, -0.19]]);
    const cloth = (c: Ctx) => {
      c.moveTo(0.25, -0.7);
      c.lineTo(0.46, -0.7);
      c.quadraticCurveTo(0.44, -0.3, 0.48, -0.06);
      c.lineTo(0.3, -0.06);
      c.quadraticCurveTo(0.33, -0.3, 0.25, -0.7);
    };
    pen.form(any(0), cloth);
    pen.clip(cloth, () => { for (const x of [0.3, 0.38, 0.46]) pen.line(light(look, any(0), 0.6), 0.03, [x - 0.02, -0.72], [x + 0.02, -0.04]); });
    pen.line(steel, 0.02, [-0.42, -0.7], [0.48, -0.7]);
  },
  (pen, room) => { // Two earwigs argue about one key
    const { look, tone, wood } = room;
    const gold = tone(46, 0.72);
    pen.box(tone(150, 0.36), -0.13, -0.6, 0.26, 0.6, [0.13, 0.13, 0, 0]);
    pen.box(deep(look, tone(150, 0.36), 0.25), -0.08, -0.26, 0.16, 0.2, 0.01, 0.01);
    pen.disc(gold, 0.08, -0.3, 0.018);
    pen.flat(wood, -0.18, -0.025, 0.36, 0.025);
    const bug = room.bug('earwig');
    bugAt(pen, bug, -0.29, { hands: [[-0.2, -0.88], [0.4, -0.62]], low: [[-0.24, -0.36], [0.2, -0.4]], face: 1, mood: 'cross', lean: -0.1 }, 0.6);
    bugAt(pen, { ...bug, body: tone(330, 0.4), face: light(look, tone(330, 0.4), 0.6) }, 0.29, { hands: [[-0.4, -0.62], [0.24, -0.9]], low: [[-0.2, -0.4], [0.24, -0.36]], face: -1, mood: 'cross', lean: 0.1 }, 0.6);
    pen.arc(gold, 0.026, -0.045, -0.37, 0.04, 0, TAU);
    pen.line(gold, 0.026, [-0.005, -0.37], [0.12, -0.37]);
    pen.line(gold, 0.022, [0.08, -0.37], [0.08, -0.325]);
    pen.line(gold, 0.022, [0.11, -0.37], [0.11, -0.335]);
    bubble(pen, look.pale, 0, -0.66, 0.13, 0.07, [-0.17, -0.55]);
    pen.line(look.ink, 0.02, [-0.08, -0.65], [-0.045, -0.69], [-0.02, -0.64], [0.02, -0.69], [0.045, -0.64], [0.08, -0.68]);
    suitcase(pen, tone(210, 0.44), -0.42, 0, 0.13, 0.13, 0);
    suitcase(pen, tone(20, 0.5), 0.43, 0, 0.13, 0.15, 2);
  },
  (pen, room) => { // A ladybird sleeps under a blanket that looks like its back
    const { look, tone, any } = room;
    pen.ball(lerpColor(look.ink, near(look, 220, 0.3), 0.5), 0.2, -0.52, 0.12);
    pen.disc(near(look, 50, 0.88), 0.22, -0.53, 0.05);
    pen.line(look.pale, 0.012, [0.2, -0.64], [0.2, -0.4]);
    const cover = bedOf(pen, room, 0, 0.86, tone(6, 0.46), look.ink);
    const lady = room.bug('lady');
    pen.at(-0.26, -0.3, 0.1, (head) => {
      feelers(head, lady, 0);
      head.ball(lady.face, 0, 0, 1.06, 0.98, 0, 0.14);
      bugFace(head, lady.face, 0, 'shut');
      head.form(tone(210, 0.5), (c) => {
        c.moveTo(-0.95, -0.5);
        c.quadraticCurveTo(0, -1.1, 0.95, -0.5);
        c.quadraticCurveTo(1.2, -1.7, 2.1, -1.3);
        c.quadraticCurveTo(0.6, -2.4, -0.95, -0.5);
      });
      head.ball(look.pale, 2.1, -1.24, 0.26);
    }, -0.1, false, 0.14);
    cover();
    suitcase(pen, any(2), 0.1, 0, 0.2, 0.09, 0);
    for (const [x, y, s] of [[-0.1, -0.44, 0.03], [-0.03, -0.54, 0.04], [0.04, -0.66, 0.05]]) pen.arc(look.pale, 0.012, x, y, s * 0.5, 0, TAU);
  },
  (pen, room) => { // A butterfly tries on hats
    const { look, tone, any, wood } = room;
    pen.box(tone(46, 0.72), -0.44, -0.66, 0.34, 0.62, 0.16);
    pen.box(lerpColor(look.pale, near(look, 200, 0.7), 0.35), -0.41, -0.63, 0.28, 0.56, 0.13, 0.01);
    pen.facet(withAlpha(look.pale, 0.6), [-0.38, -0.2], [-0.18, -0.52], [-0.18, -0.44], [-0.38, -0.12]);
    const flower = (p: Pen) => {
      p.ball(tone(330, 0.55), 0, -0.86, 1.5, 0.3);
      p.ball(tone(330, 0.55), 0, -1.2, 0.8, 0.5);
      for (let i = 0; i < 5; i++) p.disc(look.pale, ...polar(0.22, i * 1.256, 0.5, -1.2), 0.17);
      p.disc(tone(46, 0.75), 0.5, -1.2, 0.14);
    };
    bugAt(pen, room.bug('butterfly'), 0.1, { hands: [[-0.2, -1.02], [0.2, -1.02]], face: -0.8, hat: flower }, 0.6);
    pen.box(wood, 0.28, -0.14, 0.2, 0.14, 0.02);
    pen.ball(any(0), 0.38, -0.19, 0.12, 0.028);
    pen.ball(any(0), 0.38, -0.22, 0.06, 0.05);
    pen.ball(any(3), 0.4, -0.29, 0.11, 0.026);
    pen.ball(any(3), 0.4, -0.33, 0.055, 0.052);
  },
  (pen, room) => { // A firefly reads by its own light
    const { look, tone, any, glow } = room;
    pen.disc(withAlpha(glow, 0.42), 0.02, -0.28, 0.42, 0.36);
    pen.box(tone(150, 0.4), -0.34, -0.5, 0.16, 0.44, 0.07);
    pen.box(tone(150, 0.4), -0.32, -0.24, 0.42, 0.2, 0.06);
    for (const x of [-0.26, 0.04]) pen.line(look.ink, 0.026, [x, -0.03], [x, 0]);
    bugAt(pen, room.bug('firefly'), -0.08, {
      hands: [[0.04, -0.54], [0.28, -0.54]], face: 0.9, sits: true, held: [null, (p) => {
        p.poly(any(0), [[-0.02, 0.06], [0.0, -0.24], [0.13, -0.2], [0.13, 0.1]]);
        p.poly(look.pale, [[-0.02, 0.06], [0.0, -0.24], [-0.15, -0.2], [-0.16, 0.08]]);
        for (const y of [-0.12, -0.06, 0]) p.line(lerpColor(look.pale, look.ink, 0.5), 0.012, [-0.12, y + 0.01], [-0.04, y]);
      }],
    }, 0.6, -0.17);
    pen.line(look.ink, 0.02, [0.36, 0], [0.36, -0.2]);
    pen.box(room.wood, 0.24, -0.22, 0.24, 0.03, 0.01);
    pen.box(look.pale, 0.3, -0.29, 0.07, 0.07, [0, 0, 0.03, 0.03]);
    for (const x of [0.32, 0.35]) pen.curve(withAlpha(look.pale, 0.8), 0.01, [[x, -0.31], [x + 0.015, -0.35], [x, -0.39]]);
  },
  (pen, room) => { // A grasshopper plays at night, and the neighbours knock
    const { look, tone, any, wood } = room;
    const green = room.bug('hopper');
    for (const side of [-1, 1]) pen.limb(green.body, [[side * 0.07 - 0.06, -0.2], [side * 0.27 - 0.06, -0.48], [side * 0.24 - 0.06, -0.01]], [0.05, 0.036, 0.018]);
    bugAt(pen, green, -0.06, {
      hands: [[-0.26, -0.66], [0.06, -0.62]], face: -0.5, mood: 'shut', held: [(p) => {
        p.at(0.06, -0.02, 1, (v) => {
          v.blob(tone(22, 0.42), [[-0.02, -0.08], [0.12, -0.07], [0.14, 0], [0.12, 0.07], [-0.02, 0.08], [-0.03, 0], [-0.16, 0.08], [-0.24, 0], [-0.16, -0.08]].map(([x, y]) => [x * 1.25 + 0.12, y * 1.25] as Dot));
          v.line(look.ink, 0.03, [-0.14, 0], [-0.32, 0.0]);
        }, 0.35);
      }, (p) => p.line(look.ink, 0.02, [0.16, -0.24], [-0.22, 0.22])],
    }, 0.64);
    for (const [x, y, k] of [[0.24, -0.5, 0], [0.36, -0.62, 1], [0.4, -0.4, 0]]) {
      pen.disc(any(k), x, y, 0.03, 0.023, -0.3);
      pen.line(any(k), 0.014, [x + 0.026, y], [x + 0.026, y - 0.1], [x + 0.065, y - 0.08]);
    }
    for (const [x, y, s] of [[-0.43, -0.42, 1], [-0.43, -0.32, 0.8]]) pen.line(look.pale, 0.014, [x, y], [x + 0.06 * s, y + 0.02]);
    pen.line(wood, 0.018, [0.36, 0], [0.36, -0.28]);
    pen.poly(look.pale, [[0.27, -0.24], [0.45, -0.24], [0.45, -0.34], [0.27, -0.34]], 0.012);
    for (const y of [-0.31, -0.27]) pen.line(look.ink, 0.008, [0.29, y], [0.43, y]);
    suitcase(pen, tone(22, 0.42), -0.38, 0, 0.12, 0.25, 0);
  },
  (pen, room) => { // A snail has brought its own house
    const { look, tone, any } = room;
    const skin = light(look, tone(30, 0.6), 0.35);
    pen.blob(skin, [[-0.44, -0.02], [-0.3, -0.08], [0.1, -0.1], [0.2, -0.3], [0.3, -0.34], [0.36, -0.24], [0.3, -0.04], [0.1, 0]]);
    const shell = tone(12, 0.48);
    pen.ball(shell, -0.08, -0.27, 0.235);
    pen.stroke(light(look, shell, 0.6), 0.034, (c) => {
      for (let i = 0; i <= 40; i++) c.lineTo(...polar(0.02 + i * 0.0048, i * 0.36 + 0.6, -0.08, -0.27));
    });
    pen.box(tone(46, 0.72), -0.14, -0.15, 0.1, 0.14, [0.05, 0.05, 0, 0]);
    pen.disc(look.ink, -0.06, -0.07, 0.01);
    pen.ball(lerpColor(look.pale, near(look, 50, 0.85), 0.5), 0.04, -0.33, 0.04);
    for (const x of [0.27, 0.35]) {
      pen.line(skin, 0.022, [x, -0.3], [x + (x - 0.3) * 0.7, -0.46]);
      pen.disc(look.ink, x + (x - 0.3) * 0.7, -0.47, 0.022);
    }
    pen.arc(look.ink, 0.014, 0.31, -0.2, 0.04, 0.1 * Math.PI, 0.8 * Math.PI);
    suitcase(pen, any(1), -0.1, -0.5, 0.2, 0.12, 0);
    pen.line(look.ink, 0.012, [-0.2, -0.5], [-0.3, -0.3]);
    pen.line(look.ink, 0.012, [0, -0.5], [0.13, -0.3]);
    pen.box(room.wood, 0.2, -0.64, 0.2, 0.15, 0.01);
    pen.flat(look.pale, 0.22, -0.62, 0.16, 0.11);
    pen.disc(shell, 0.3, -0.555, 0.035);
  },
  (pen, room) => { // A caterpillar has gone to bed for some weeks
    const { look, tone, any } = room;
    const silk = lerpColor(look.pale, tone(150, 0.6), 0.22);
    pen.line(room.wood, 0.04, [-0.4, -0.7], [0.3, -0.66]);
    pen.line(silk, 0.03, [-0.1, -0.68], [-0.1, -0.58]);
    const bag = (c: Ctx) => traceSmooth(c, [[-0.1, -0.62], [0.06, -0.48], [0.08, -0.26], [-0.02, -0.08], [-0.1, -0.05], [-0.18, -0.08], [-0.28, -0.26], [-0.26, -0.48]]);
    pen.form(silk, bag);
    pen.clip(bag, () => { for (let i = 0; i < 7; i++) pen.curve(deep(look, silk, 0.2), 0.013, [[-0.32, -0.16 - i * 0.07], [-0.1, -0.1 - i * 0.07], [0.12, -0.2 - i * 0.07]]); });
    const face = light(look, tone(110, 0.55), 0.35);
    pen.ball(face, -0.1, -0.42, 0.1, 0.095);
    pen.at(-0.1, -0.42, 0.09, (head) => {
      bugFace(head, face, 0, 'shut');
      head.form(tone(6, 0.48), (c) => {
        c.moveTo(-1.05, -0.5);
        c.quadraticCurveTo(0, -1.05, 1.05, -0.5);
        c.quadraticCurveTo(1.4, -1.3, 2, -0.6);
        c.quadraticCurveTo(1.2, -2.4, -1.05, -0.5);
      });
      head.ball(look.pale, 2.0, -0.5, 0.26);
    }, 0, false, 0.14);
    pen.box(tone(46, 0.7), 0.19, -0.2, 0.2, 0.2, 0.02);
    pen.ball(look.pale, 0.29, -0.29, 0.075);
    pen.line(look.ink, 0.012, [0.29, -0.34], [0.29, -0.29], [0.32, -0.28]);
    for (const s of [-1, 1]) pen.ball(any(1), 0.29 + s * 0.05, -0.37, 0.03, 0.022, s * 0.5);
    suitcase(pen, any(2), -0.36, 0, 0.16, 0.12, 2);
  },
  (pen, room) => { // A stick insect hides from the bill as a coat stand
    const { look, tone, any, wood } = room;
    const twig = distinct(room.wall, [lerpColor(wood, tone(90, 0.4), 0.4), wood], 70);
    pen.line(twig, 0.034, [-0.1, 0], [-0.1, -0.6]);
    for (const [y, s] of [[-0.02, 0.13], [-0.36, 0.16], [-0.5, 0.17]]) for (const side of [-1, 1]) pen.line(twig, 0.02, [-0.1, y - 0.03], [-0.1 + side * s * 0.6, y - (y < -0.1 ? 0.08 : 0)], [-0.1 + side * s, y - (y < -0.1 ? 0.04 : -0.02)]);
    pen.ball(light(look, twig, 0.2), -0.1, -0.62, 0.05, 0.06);
    pen.disc(look.ink, -0.12, -0.63, 0.011, 0.014);
    pen.disc(look.ink, -0.08, -0.63, 0.011, 0.014);
    pen.poly(any(0), [[0.02, -0.57], [0.1, -0.55], [0.12, -0.24], [-0.02, -0.24]], 0.015);
    pen.ball(tone(6, 0.46), -0.27, -0.58, 0.1, 0.024);
    pen.ball(tone(6, 0.46), -0.27, -0.61, 0.055, 0.045);
    pen.curve(any(2), 0.035, [[-0.25, -0.41], [-0.27, -0.26], [-0.23, -0.14]]);
    bugAt(pen, room.bug('ant'), 0.28, { hands: [[-0.24, -0.7], [0.18, -0.42]], face: -0.8, mood: 'open', held: [null, (p) => {
      p.poly(look.pale, [[-0.08, -0.06], [0.14, -0.1], [0.18, 0.24], [-0.04, 0.28]]);
      for (const y of [0.02, 0.09, 0.16]) p.line(look.ink, 0.014, [-0.02, y], [0.11, y - 0.02]);
    }] }, 0.52);
    suitcase(pen, any(3), -0.35, 0, 0.15, 0.15, 0);
  },
  (pen, room) => { // The dung beetle would not leave its ball outside
    const { look, tone, any } = room;
    const ball = tone(28, 0.36);
    pen.ball(ball, 0.16, -0.3, 0.29);
    pen.clip((c) => c.arc(0.16, -0.3, 0.29, 0, TAU), () => {
      for (const [x, y] of [[0.05, -0.45], [0.28, -0.4], [0.1, -0.2], [0.32, -0.16], [0.18, -0.52], [-0.05, -0.32]]) pen.curve(light(look, ball, 0.26), 0.018, [[x - 0.05, y], [x, y - 0.024], [x + 0.05, y]]);
      pen.disc(withAlpha(look.ink, 0.2), 0.34, -0.16, 0.2, 0.3, 0.6);
    });
    pen.at(0.13, -0.33, 1, (s) => {
      s.poly(any(1), [[-0.07, -0.045], [0.07, -0.045], [0.07, 0.045], [-0.07, 0.045]], 0.012);
      s.disc(look.pale, 0, 0, 0.026);
    }, -0.2);
    pen.disc(any(0), 0.27, -0.43, 0.04);
    bugAt(pen, room.bug('weevil'), -0.27, { hands: [[-0.02, -0.52], [0.34, -0.74]], face: 0.9, lean: 0.2, mood: 'smile' });
    pen.line(look.ink, 0.012, [-0.42, -0.6], [-0.36, -0.56]);
    suitcase(pen, any(2), -0.42, 0, 0.13, 0.12, 0);
  },
  (pen, room) => { // Breakfast with a very long straw
    const { look, tone, any, wood } = room;
    const cloth = (c: Ctx) => {
      c.moveTo(0.02, -0.28);
      c.lineTo(0.44, -0.28);
      c.lineTo(0.47, -0.08);
      c.lineTo(-0.01, -0.08);
      c.closePath();
    };
    pen.line(wood, 0.03, [0.23, 0], [0.23, -0.1]);
    pen.box(tone(20, 0.44), -0.36, -0.2, 0.22, 0.04, 0.01);
    for (const x of [-0.34, -0.17]) pen.line(tone(20, 0.44), 0.02, [x, 0], [x, -0.18]);
    pen.box(tone(20, 0.44), -0.38, -0.46, 0.03, 0.28, 0.01);
    pen.form(look.pale, cloth);
    pen.clip(cloth, () => { for (let i = 0; i < 6; i++) for (let j = 0; j < 3; j++) if ((i + j) % 2) pen.flat(tone(6, 0.5), i * 0.08, -0.28 + j * 0.07, 0.08, 0.07); });
    bugAt(pen, { ...room.bug('bee'), body: tone(260, 0.44), mark: light(look, tone(260, 0.44), 0.5), face: light(look, tone(260, 0.44), 0.65), slim: 0.72 }, -0.24, { hands: [[-0.1, -0.44], [0.3, -0.56]], face: 0.9, sits: true, mood: 'shut' }, 0.6, -0.14);
    pen.line(look.ink, 0.014, [-0.15, -0.5], [0.16, -0.38]);
    pen.form(tone(20, 0.6), (c) => {
      c.moveTo(0.11, -0.4);
      c.lineTo(0.21, -0.4);
      c.lineTo(0.19, -0.29);
      c.lineTo(0.13, -0.29);
      c.closePath();
    });
    pen.ball(look.pale, 0.34, -0.3, 0.075, 0.02);
    pen.ball(tone(46, 0.72), 0.34, -0.33, 0.045, 0.032);
    pen.box(any(1), 0.2, -0.62, 0.22, 0.16, 0.01);
    pen.disc(light(look, any(1), 0.6), 0.31, -0.54, 0.04);
  },
  (pen, room) => { // A woodlouse does its exercises
    const { look, tone, any } = room;
    const grey = lerpColor(look.pale, look.ink, 0.45);
    pen.box(any(1), -0.42, -0.025, 0.84, 0.025, 0.01);
    pen.ball(grey, -0.2, -0.2, 0.17);
    for (let i = 0; i < 7; i++) pen.line(deep(look, grey, 0.45), 0.014, polar(0.08, i * 0.6 + 1.6, -0.2, -0.2), polar(0.165, i * 0.6 + 1.6, -0.2, -0.2));
    pen.disc(light(look, grey, 0.5), -0.09, -0.13, 0.06);
    pen.disc(look.ink, -0.1, -0.14, 0.012);
    pen.disc(look.ink, -0.065, -0.13, 0.012);
    for (const [a, b] of [[2.6, 3.5], [2.8, 3.4]]) pen.arc(look.pale, 0.014, -0.2, -0.2, a > 2.7 ? 0.25 : 0.21, a, b);
    bugAt(pen, { ...room.bug('weevil'), body: grey, mark: deep(look, grey, 0.4), face: light(look, grey, 0.6), coat: 'plain', feelers: 'balls' }, 0.22, {
      hands: [[-0.3, -0.98], [0.3, -0.98]], low: [[-0.24, -0.5], [0.24, -0.5]], mood: 'open',
      hat: (h) => h.limb(tone(6, 0.5), [[-0.98, -0.42], [0, -0.62], [0.98, -0.42]], [0.14, 0.14, 0.14]),
    }, 0.55);
    for (const side of [-1, 1]) pen.ball(tone(210, 0.44), 0.22 + side * 0.17, -0.58, 0.035);
    suitcase(pen, any(3), 0.42, 0, 0.12, 0.13, 2);
  },
];

/** Scenes that need a room of more than one unit */
const SUITES: readonly Scene[] = [
  (pen, room) => { // The centipede takes off its shoes
    const { look, any, tone } = room;
    const colors = [tone(330, 0.5), light(look, tone(330, 0.5), 0.3)];
    const boot = (x: number, y: number, k: number, size = 1) => pen.form(any(k), (c) => {
      c.moveTo(x - 0.022 * size, y - 0.06 * size);
      c.lineTo(x + 0.016 * size, y - 0.06 * size);
      c.lineTo(x + 0.018 * size, y - 0.03 * size);
      c.quadraticCurveTo(x + 0.055 * size, y - 0.03 * size, x + 0.05 * size, y);
      c.lineTo(x - 0.022 * size, y);
      c.closePath();
    }, 0.012);
    pen.box(room.wood, 0.12, -0.6, 0.5, 0.02, 0.005);
    pen.box(room.wood, 0.12, -0.46, 0.5, 0.02, 0.005);
    for (let i = 0; i < 12; i++) boot(0.16 + (i % 6) * 0.08, i < 6 ? -0.6 : -0.46, 0);
    longBody(pen, colors[0], colors[1], [[0.62, -0.13], [0.4, -0.12], [0.16, -0.17], [-0.08, -0.12], [-0.28, -0.16], [-0.4, -0.36]], 0.07, (x, y, i) => {
      if (y < -0.24) return;
      pen.line(look.ink, 0.018, [x, y], [x + 0.015, -0.03]);
      if (i < 9) boot(x + 0.012, 0, 0);
    });
    const face = light(look, colors[0], 0.65);
    pen.at(-0.41, -0.46, 0.105, (head) => {
      feelers(head, { ...room.bug('bee') }, 0);
      head.ball(face, 0, 0, 1.06, 0.98, 0, 0.14);
      bugFace(head, face, 0.6);
    }, 0, false, 0.14);
    for (const side of [-1, 1]) pen.curve(look.ink, 0.02, [[-0.38, -0.3], [-0.38 + side * 0.1, -0.32], [-0.36 + side * 0.16, -0.24]]);
    boot(-0.2, -0.17, 0);
    for (const x of [-0.42, -0.35]) boot(x, 0, 0);
    suitcase(pen, any(2), -0.55, 0, 0.17, 0.18, 0);
  },
  (pen, room) => { // A dragonfly in a bed that is far too short
    const { look, any, tone } = room;
    pen.box(lerpColor(near(look, 210, 0.5), look.pale, 0.4), 0.38, -0.56, 0.24, 0.3, 0.02);
    const cover = bedOf(pen, room, -0.14, 0.76, tone(205, 0.46), look.pale);
    const body = tone(170, 0.44);
    longBody(pen, body, light(look, body, 0.4), [[0.16, -0.26], [0.32, -0.36], [0.5, -0.42], [0.64, -0.4]], 0.03);
    pen.line(room.wood, 0.03, [0.36, -0.25], [0.64, -0.25]);
    pen.line(room.wood, 0.02, [0.5, -0.56], [0.5, -0.45]);
    for (const [turn, k] of [[-0.95, 0.4], [-0.5, 0.44], [0.3, 0.44], [0.75, 0.38]]) pen.at(-0.2, -0.3, 1, (w) => w.ball(withAlpha(lerpColor(look.pale, near(look, 180, 0.7), 0.35), 0.85), 0, -k * 0.55, 0.055, k * 0.48, 0, 0.01), turn);
    cover();
    const face = light(look, body, 0.55);
    pen.at(-0.42, -0.31, 0.1, (head) => {
      for (const side of [-1, 1]) head.ball(tone(6, 0.5), side * 0.7, -0.42, 0.56, 0.6, 0, 0.12);
      head.ball(face, 0, 0.12, 0.94, 0.86, 0, 0.12);
      bugFace(head, face, 0, 'open');
    }, 0, false, 0.14);
    suitcase(pen, any(3), -0.12, 0, 0.3, 0.1, 0);
    lamp(pen, 0.16, -0.62, any(1), room.glow);
  },
  (pen, room) => { // Ants play cards on a trunk
    const { look, any, tone } = room;
    const ant = room.bug('ant');
    lamp(pen, 0, -0.62, tone(150, 0.42), room.glow);
    const card = (p: Pen) => {
      for (const k of [-1, 0, 1]) p.at(k * 0.05, -0.04, 1, (q) => q.box(look.pale, -0.045, -0.15, 0.09, 0.15, 0.012, 0.012), k * 0.3);
    };
    bugAt(pen, ant, -0.4, { hands: [[0.1, -0.52], [0.24, -0.54]], face: 1, sits: true, held: [null, card] }, 0.6, -0.1);
    bugAt(pen, { ...ant, body: tone(210, 0.4) }, 0.4, { hands: [[-0.24, -0.54], [0.3, -0.9]], face: -1, sits: true, mood: 'open', held: [card, null] }, 0.6, -0.1);
    suitcase(pen, any(0), -0.42, 0, 0.26, 0.14, 0);
    suitcase(pen, any(2), 0.42, 0, 0.26, 0.14, 2);
    pen.box(room.wood, -0.2, -0.24, 0.4, 0.24, 0.02);
    for (const x of [-0.12, 0.1]) pen.flat(tone(46, 0.7), x, -0.24, 0.026, 0.24);
    for (const [x, t] of [[-0.08, 0.2], [0.02, -0.1], [0.11, 0.3]]) pen.at(x, -0.25, 1, (p) => p.poly(look.pale, [[-0.04, 0], [0.04, 0], [0.05, -0.02], [-0.03, -0.02]], 0.01), t * 0.2);
  },
];

// ── Building materials ─────────

interface Stuff {
  look: Look;
  wood: string;
  /** What the holes are filled with: darkness */
  hole: string;
  rand: Rand;
  /** Heads that look out of the tubes, 0 to 1 */
  guests: number;
  bugs: Bug[];
}
type Material = (pen: Pen, box: readonly [x: number, y: number, w: number, h: number], stuff: Stuff) => void;

/** Somebody looks out of a hole, sticks in it or has curtains */
function tenant(pen: Pen, x: number, y: number, r: number, stuff: Stuff) {
  const { look, rand, guests, bugs, hole } = stuff;
  const [there, who, what, turn] = rolls(rand, 4);
  if (there > guests || r * pen.pixel < 7) return;
  const bug = pick(bugs, who);
  if (what < 0.62) pen.at(x, y + r * 0.12, r * 0.7, (head) => {
    feelers(head, { ...bug, feelers: bug.feelers === 'jaws' ? 'balls' : bug.feelers, limbs: light(look, hole, 0.45) }, 0);
    head.ball(bug.face, 0, 0, 1.06, 0.98, 0, 0.14);
    bugFace(head, bug.face, turn * 2 - 1, what < 0.16 ? 'shut' : what < 0.3 ? 'open' : 'smile');
  }, 0, false, 0.14);
  else if (what < 0.8) {
    // Too much breakfast
    pen.ball(bug.body, x, y, r * 0.86, r * 0.8);
    pen.clip((c) => c.ellipse(x, y, r * 0.86, r * 0.8, 0, 0, TAU), () => { for (const k of [-0.5, 0.05, 0.55]) pen.flat(bug.mark, x - r, y + k * r, r * 2, r * 0.26); });
    for (const side of [-1, 1]) pen.line(bug.limbs, r * 0.13, [x + side * r * 0.4, y + r * 0.6], [x + side * r * 0.62, y + r * 1.15]);
  } else {
    const cloth = pick([bug.body, bug.mark], turn);
    for (const side of [-1, 1]) pen.form(cloth, (c) => {
      c.moveTo(x, y - r * 0.92);
      c.quadraticCurveTo(x + side * r * 0.36, y - r * 0.2, x + side * r * 0.86, y + r * 0.42);
      c.arc(x, y, r * 0.95, side > 0 ? 0.45 : Math.PI - 0.45, -Math.PI / 2, side > 0);
    }, r * 0.08);
    pen.disc(near(look, 50, 0.86), x, y + r * 0.1, r * 0.2);
  }
}

/** Round things stacked like logs, uneven but tight */
function stack(box: readonly [number, number, number, number], r: number, rand: Rand, draw: (x: number, y: number, r: number, rand: Rand) => void) {
  const [x0, y0, w, h] = box;
  const cols = Math.max(1, Math.round(w / (r * 2)));
  const step = w / cols;
  const rows = Math.ceil(h / (step * 0.88)) + 1;
  for (let j = 0; j < rows; j++) for (let i = 0; i <= cols; i++) {
    const own = forkRand(rand);
    const [grow, dx, dy] = rolls(own, 3);
    draw(x0 + (i + (j % 2 ? 0 : 0.5)) * step + (dx - 0.5) * step * 0.1, y0 + h - step * 0.48 - j * step * 0.88 + (dy - 0.5) * step * 0.08, step * (0.44 + grow * 0.075), own);
  }
}

const tubes = (r: number, hue: number, level: number): Material => (pen, box, stuff) => {
  const { look, wood, hole, rand } = stuff;
  const tone = lerpColor(near(look, hue, level), wood, 0.35);
  stack(box, r, rand, (x, y, size, own) => {
    const [shade, open] = rolls(own, 2);
    const color = lerpColor(tone, shade < 0.5 ? look.pale : look.ink, Math.abs(shade - 0.5) * 0.5);
    pen.ball(color, x, y, size, size, 0, 0.014);
    if (open < 0.12) {
      pen.disc(deep(look, color, 0.16), x, y, size * 0.72);
      pen.arc(deep(look, color, 0.4), 0.008, x, y, size * 0.4, 0, TAU);
      return;
    }
    pen.disc(hole, x, y, size * 0.72);
    pen.arc(light(look, color, 0.4), size * 0.1, x, y, size * 0.84, Math.PI * 0.95, Math.PI * 1.6);
    tenant(pen, x, y, size * 0.7, { ...stuff, rand: own, guests: r > 0.06 ? stuff.guests : 0 });
  });
};

const MATERIALS: readonly Material[] = [
  tubes(0.125, 52, 0.62),
  (pen, box, stuff) => { // Logs with drilled holes
    const { look, wood, hole, rand } = stuff;
    const [, , w, h] = box;
    const bark = deep(look, wood, 0.34);
    const cut = light(look, wood, 0.42);
    stack(box, Math.min(w / 2, h / 2) * 0.98, rand, (x, y, size, own) => {
      pen.ball(bark, x, y, size * 1.03, size * 1.03, 0, 0.018);
      pen.disc(cut, x, y, size * 0.88);
      for (const k of [0.3, 0.52, 0.72]) pen.arc(deep(look, cut, 0.24), 0.01, x, y, size * k, 0, TAU);
      const turn = own() * TAU;
      pen.line(deep(look, cut, 0.4), 0.014, polar(size * 0.1, turn, x, y), polar(size * 0.84, turn, x, y));
      for (let i = 0; i < 9; i++) {
        const [dx, dy] = i ? polar(size * (i % 2 ? 0.62 : 0.56), turn + 0.4 + i * 0.7, x, y) : [x, y];
        const r = size * (i ? 0.1 + (i % 3) * 0.035 : 0.24);
        pen.ball(hole, dx, dy, r, r, 0, 0.01);
        tenant(pen, dx, dy, r, { ...stuff, rand: forkRand(own), guests: i ? stuff.guests * 0.4 : stuff.guests * 1.4 });
      }
    });
  },
  (pen, box, stuff) => { // Pine cones
    const { look, rand } = stuff;
    const cone = lerpColor(near(look, 20, 0.34), stuff.wood, 0.3);
    stack(box, 0.135, rand, (x, y, size, own) => {
      const turn = (own() - 0.5) * 0.9;
      pen.at(x, y, size * 1.12, (p) => {
        p.blob(deep(look, cone, 0.4), [[0, -1.05], [0.62, -0.5], [0.8, 0.24], [0.4, 0.86], [-0.4, 0.86], [-0.8, 0.24], [-0.62, -0.5]], 0.1);
        for (let j = 0; j < 5; j++) {
          const wide = [0.5, 0.74, 0.76, 0.6, 0.34][j];
          const many = [2, 3, 3, 3, 2][j];
          for (let i = 0; i < many; i++) p.ball(light(look, cone, 0.12 + (i % 2) * 0.12), many === 1 ? 0 : (i / (many - 1) - 0.5) * wide * 1.6, 0.66 - j * 0.36, 0.3, 0.22, 0, 0.07);
        }
      }, turn);
    });
  },
  (pen, box, stuff) => { // Bricks with holes
    const { look, hole, rand } = stuff;
    const [x0, y0, w, h] = box;
    const rows = Math.max(2, Math.round(h / 0.19));
    const tall = h / rows;
    const long = w / Math.max(1, Math.round(w / 0.4));
    for (let j = 0; j < rows; j++) for (let i = -1; i * long + (j % 2) * long * 0.5 < w; i++) {
      const own = forkRand(rand);
      const shade = own();
      const color = lerpColor(near(look, 12, 0.44), shade < 0.5 ? look.pale : look.ink, Math.abs(shade - 0.5) * 0.36);
      const x = x0 + i * long + (j % 2) * long * 0.5;
      pen.box(color, x + 0.008, y0 + j * tall + 0.008, long - 0.016, tall - 0.016, 0.012, 0.012);
      const r = Math.min(tall * 0.3, long * 0.12);
      for (const k of [0.2, 0.5, 0.8]) {
        pen.disc(hole, x + long * k, y0 + (j + 0.5) * tall, r);
        tenant(pen, x + long * k, y0 + (j + 0.5) * tall, r, { ...stuff, rand: forkRand(own), guests: stuff.guests * 0.6 });
      }
    }
  },
  tubes(0.05, 40, 0.7),
  (pen, box, stuff) => { // Bark in layers
    const { look, wood, rand } = stuff;
    const [x0, y0, w, h] = box;
    const layers = 7;
    for (let j = 0; j < layers; j++) {
      const own = forkRand(rand);
      const [cut, shade, bend] = rolls(own, 3);
      const y = y0 + ((j + 0.5) / layers) * h;
      const color = lerpColor(lerpColor(wood, near(look, 25, 0.35), 0.4), shade < 0.5 ? look.pale : look.ink, Math.abs(shade - 0.5) * 0.8);
      const split = x0 + w * (0.25 + cut * 0.5);
      for (const [a, b] of [[x0 - 0.02, split - 0.015], [split + 0.015, x0 + w + 0.02]]) {
        pen.limb(color, [[a, y], [(a + b) / 2, y + (bend - 0.5) * 0.05], [b, y]], [h / layers * 0.4, h / layers * 0.46, h / layers * 0.38], 0.012);
        pen.curve(deep(look, color, 0.3), 0.009, [[a + 0.03, y], [(a + b) / 2, y + (bend - 0.5) * 0.05], [b - 0.03, y + 0.01]]);
      }
    }
  },
  (pen, box, stuff) => { // Empty snail shells
    const { look, rand } = stuff;
    const hues = [30, 12, 48, 340];
    stack(box, 0.13, rand, (x, y, size, own) => {
      const [turn, hue, way] = rolls(own, 3);
      const color = lerpColor(near(look, pick(hues, hue), 0.6), look.pale, 0.24);
      pen.at(x, y, size * 1.04, (p) => {
        p.blob(color, [[-0.96, 0], [-0.6, -0.8], [0.2, -1], [0.92, -0.4], [1, 0.5], [0.7, 0.92], [0, 0.96], [-0.7, 0.7]], 0.1);
        p.stroke(deep(look, color, 0.5), 0.11, (c) => {
          for (let i = 0; i <= 26; i++) c.lineTo(...polar(0.06 + i * 0.029, i * 0.42, -0.02, 0));
        });
      }, turn * TAU, way < 0.5);
    });
  },
  (pen, box, stuff) => { // Split firewood
    const { look, wood, rand } = stuff;
    const [x0, y0, w, h] = box;
    const n = Math.max(2, Math.round(w / 0.3));
    const m = Math.max(2, Math.round(h / 0.26));
    const [cw, ch] = [w / n, h / m];
    for (let j = 0; j < m; j++) for (let i = 0; i < n; i++) {
      const own = forkRand(rand);
      const [shade, a] = rolls(own, 2);
      const color = lerpColor(light(look, wood, 0.3), shade < 0.5 ? look.pale : look.ink, Math.abs(shade - 0.5) * 0.4);
      const [x, y] = [x0 + i * cw, y0 + j * ch];
      const g = 0.012;
      const flip = (i + j) % 2 === 0;
      const one: Dot[] = flip ? [[x + g, y + g], [x + cw - g * 2, y + g], [x + g, y + ch - g * 2]] : [[x + g * 2, y + g], [x + cw - g, y + g], [x + cw - g, y + ch - g * 2]];
      const two: Dot[] = flip ? [[x + cw - g, y + g * 2], [x + cw - g, y + ch - g], [x + g * 2, y + ch - g]] : [[x + g, y + g * 2], [x + cw - g * 2, y + ch - g], [x + g, y + ch - g]];
      pen.poly(color, one, 0.014);
      pen.poly(deep(look, color, 0.12 + a * 0.14), two, 0.014);
      for (const [points, tone] of [[one, color], [two, deep(look, color, 0.14)]] as const) {
        const mid: Dot = [(points[0][0] + points[1][0] + points[2][0]) / 3, (points[0][1] + points[1][1] + points[2][1]) / 3];
        for (const k of [0.3, 0.6]) pen.stroke(deep(look, tone, 0.26), 0.008, (c) => {
          for (const p of points) c.lineTo(...between(mid, p, k));
          c.closePath();
        });
      }
    }
  },
];

// ── The garden ─────────

function flower(pen: Pen, x: number, ground: number, tall: number, kind: number, color: string, green: string) {
  const { look } = pen;
  const lean = Math.sin(kind * 2.4) * 0.1;
  const top: Dot = [x + lean, ground - tall];
  pen.curve(green, 0.045, [[x, ground], [x - lean * 0.6, ground - tall * 0.5], top]);
  for (const [t, side] of [[0.3, 1], [0.48, -1], [0.66, 1]] as const) pen.at(x + lean * t * 0.6, ground - tall * t, 1, (p) => {
    p.blob(green, [[0, 0], [0.09, -0.08], [0.26, -0.1], [0.36, -0.02], [0.2, 0.03]]);
    p.curve(light(look, green, 0.3), 0.01, [[0.02, -0.01], [0.16, -0.05], [0.32, -0.03]]);
  }, 0, side < 0);
  if (kind % 3 === 0) {
    for (let i = 0; i < 12; i++) pen.at(top[0], top[1], 1, (p) => p.ball(color, 0, -0.17, 0.06, 0.13), (i / 12) * TAU);
    pen.ball(near(look, 46, 0.7), top[0], top[1], 0.1);
    for (let i = 0; i < 7; i++) pen.disc(near(look, 30, 0.42), ...polar(0.055, i * 0.9, ...top), 0.014);
  } else if (kind % 3 === 1) {
    for (let i = 6; i >= 0; i--) pen.at(top[0] - lean * i * 0.1, top[1] + i * 0.15 - 0.12, 0.6 + i * 0.09, (p) => {
      for (const side of i % 2 ? [-1, 1] : [1, -1]) p.at(0, 0, 1, (b) => {
        b.form(color, (c) => {
          c.moveTo(0, -0.04);
          c.quadraticCurveTo(0.12, -0.06, 0.15, 0.06);
          c.lineTo(0.2, 0.11);
          c.quadraticCurveTo(0.1, 0.17, 0.03, 0.12);
          c.closePath();
        }, 0.016);
        b.disc(light(look, color, 0.6), 0.12, 0.11, 0.05, 0.022, -0.2);
      }, 0, side < 0);
    });
  } else {
    pen.form(color, (c) => {
      c.moveTo(top[0] - 0.16, top[1] - 0.14);
      c.quadraticCurveTo(top[0] - 0.2, top[1] + 0.12, top[0], top[1] + 0.12);
      c.quadraticCurveTo(top[0] + 0.2, top[1] + 0.12, top[0] + 0.16, top[1] - 0.14);
      c.lineTo(top[0] + 0.08, top[1] - 0.05);
      c.lineTo(top[0], top[1] - 0.2);
      c.lineTo(top[0] - 0.08, top[1] - 0.05);
      c.closePath();
    });
    pen.curve(light(look, color, 0.4), 0.02, [[top[0] - 0.1, top[1] - 0.04], [top[0] - 0.09, top[1] + 0.04], [top[0] - 0.04, top[1] + 0.08]]);
  }
}

/** A guest arrives by air */
const flyer = (pen: Pen, bug: Bug, bag: string, x: number, y: number, size: number, mirror: boolean) => pen.at(x, y, size, (p) => {
  const { look } = p;
  for (const [turn, k] of [[-0.5, 0.34], [0.2, 0.4]]) p.at(-0.02, -0.14, 1, (w) => w.ball(withAlpha(lerpColor(look.pale, near(look, 200, 0.8), 0.3), 0.88), 0, -k * 0.6, 0.1, k * 0.6, 0, 0.014), turn);
  const belly = (c: Ctx) => c.ellipse(-0.12, 0, 0.27, 0.17, 0.12, 0, TAU);
  p.form(bug.body, belly, 0.026);
  p.clip(belly, () => { for (const px of [-0.32, -0.16, 0]) p.flat(bug.mark, px, -0.3, 0.075, 0.6); });
  p.at(0.23, -0.07, 0.15, (head) => {
    feelers(head, bug, 0.6);
    head.ball(bug.face, 0, 0, 1.06, 0.98, 0, 0.15);
    bugFace(head, bug.face, 0.7);
  }, 0, false, 0.15);
  p.curve(bug.limbs, 0.026, [[0.04, 0.14], [0.08, 0.22], [0.04, 0.28]]);
  suitcase(p, bag, 0.04, 0.5, 0.27, 0.2, 0, 0.1);
}, -0.1, mirror, 0.024);

/** Widths of the rooms of one storey: `wide` for suites, whole rooms and narrow stores of material */
const PLANS: readonly (readonly ('suite' | 'room' | 'store' | 'slot')[])[] = [
  ['room', 'store', 'suite', 'store'],
  ['store', 'room', 'slot', 'room', 'store'],
  ['slot', 'suite', 'store', 'room'],
  ['room', 'slot', 'store', 'room', 'slot'],
  ['store', 'suite', 'room', 'slot'],
  ['room', 'store', 'room', 'store'],
];
const WIDTHS = { suite: 1.42, room: 1.02, store: 0.74, slot: 0.46 };

// scheme-mode: semantic — bg for the sky, foregrounds for walls, wood, insects and flowers
export const insectHotelLodgers: PatternGenerator = {
  name: 'insect-hotel-lodgers',
  displayName: 'Insect Hotel Lodgers',
  description:
    'Tall insect hotels with bamboo tubes, drilled logs, pine cones and bricks: a bee unpacks, a beetle showers, earwigs argue about a key, a moth asks for a room without a lamp and a spider runs the front desk.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const roomSize = getParam(options, paramDefs, 'roomSize');
    const lodgers = getParam(options, paramDefs, 'lodgers');
    const kinds = Math.round(getParam(options, paramDefs, 'materials'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.325 * roomSize, 74);
    const [slideX, slideY, firstRoom, firstSuite, firstStuff, firstPlan, firstHue, stepRoll] = rolls(forkRand(rand), 8);
    const placeAt = forkPlaces(rand);
    const gardenAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const wood = look.single ? lerpColor(ink, pale, night ? 0.4 : 0.5) : lerpColor(near(look, 34, night ? 0.42 : 0.5), near(look, 22, 0.4), 0.4);
    const beam = lerpColor(wood, night ? pale : ink, night ? 0.08 : 0.16);
    const hole = lerpColor(ink, wood, night ? 0.1 : 0.16);
    const glow = lerpColor(near(look, 50, 0.9), pale, 0.4);
    const species = speciesOf(look);
    const bugs = [species.bee, species.lady, species.beetle, species.bumble, species.weevil, species.moth];
    const walls = (look.single ? [0.86, 0.72, 0.94, 0.78] : [0, 1, 2, 3, 4, 5]).map((k) => (look.single ? lerpColor(ink, pale, k) : lerpColor(toned(look, colors[k % colors.length], night ? 0.62 : 0.74), glow, night ? 0.16 : 0.12)));
    const green = look.single ? toned(look, colors[0], night ? 0.5 : 0.4) : near(look, 130, night ? 0.44 : 0.4);
    const [storey, storeys, roof, floor] = [0.86, 3, 0.86, 0.36];
    const down = storey * storeys + roof + floor;
    const [wide, gap] = [4.02, 0.72];
    const across = wide + gap;
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.3 + down * 0.36];
    const roomStep = pick([1, 5, 3, 9], stepRoll);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const top = ground + floor - down;
      if (top > halfY + 0.5 || ground + floor < -halfY - 0.5) continue;
      const hue = colors[wrap(row + Math.floor(firstHue * 7), colors.length)];
      const sky = night ? toned(look, lerpColor(bg, hue, 0.35), 0.12) : lerpColor(bg, hue, look.single ? 0.1 : 0.2);
      const shift = offX + wrap(row, 2) * across * 0.5;
      const reach = halfX + 0.2;
      pen.flat(sky, -reach, top - 0.02, reach * 2, down + 0.02);
      // Leaves of the far garden
      const far = lerpColor(sky, green, night ? 0.4 : 0.34);
      for (let i = Math.floor((-reach - shift) / 0.62) - 1; i * 0.62 + shift < reach + 1; i++) {
        const [tall, turn] = rolls(gardenAt(row, i, 5), 2);
        pen.at(shift + i * 0.62, ground + 0.1, 1, (p) => p.form(far, (c) => {
          const h = 0.9 + tall * 1.5;
          c.moveTo(-0.16, 0);
          c.quadraticCurveTo(-0.3, -h * 0.6, 0, -h);
          c.quadraticCurveTo(0.3, -h * 0.6, 0.16, 0);
          c.closePath();
        }, 0), (turn - 0.5) * 0.4);
      }
      for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift < halfX + across; col++) {
        const mid = shift + col * across;
        const serial = col + row * 3;
        // Flowers beside the hotel
        for (const k of [0, 1, 2]) {
          const [dx, tall, kind, tint] = rolls(gardenAt(row, col, k), 4);
          const x = mid + across / 2 + (k - 1) * 0.3 + (dx - 0.5) * 0.12;
          flower(pen, x, ground + 0.12, 0.9 + tall * 0.8 + (k === 1 ? 0.8 : 0), Math.floor(kind * 9), distinct(sky, [colors[Math.floor(tint * colors.length)], ...colors, pale], 90), green);
        }
        if (mid + wide / 2 + 0.6 < -halfX || mid - wide / 2 - 0.6 > halfX) continue;

        const [left, base] = [mid - wide / 2, ground];
        const frame = 0.075;
        const upper = base - storey * storeys;
        // Legs and the back of the hotel
        for (const x of [left + 0.3, mid, left + wide - 0.3]) pen.box(deep(look, beam, 0.2), x - 0.07, base - 0.05, 0.14, 0.24, 0.02);
        pen.box(hole, left, upper, wide, storey * storeys, 0.02);

        const seen = { room: 0, suite: 0, stuff: 0 };
        for (let level = 0; level < storeys; level++) {
          const plan = PLANS[wrap(serial * 3 + level * 2 + Math.floor(firstPlan * 6), PLANS.length)];
          const total = plan.reduce((sum, kind) => sum + WIDTHS[kind], 0);
          const flipped = placeAt(row, col, level, 99)() < 0.5;
          let x = left + frame;
          const bottom = base - level * storey;
          const parts = flipped ? [...plan].reverse() : plan;
          for (const [index, kind] of parts.entries()) {
            const w = (WIDTHS[kind] / total) * (wide - frame);
            const [l, t, r, b] = [x, bottom - storey + frame, x + w - frame, bottom - frame * 0.4];
            x += w;
            const own = placeAt(row, col, level, index);
            const [present, tint, paper, turn] = rolls(own, 4);
            const lobby = level === 0 && kind === 'suite';
            const people = lobby || ((kind === 'room' || kind === 'suite') && present < lodgers);
            const stuffIndex = wrap(serial * 5 + seen.stuff * 3 + Math.floor(firstStuff * kinds), kinds);
            const roomIndex = wrap((serial * 7 + seen.room) * roomStep + Math.floor(firstRoom * ROOMS.length), ROOMS.length);
            const suiteIndex = wrap(serial * 2 + seen.suite + Math.floor(firstSuite * SUITES.length), SUITES.length);
            if (kind === 'suite') seen.suite++;
            else if (kind === 'room') seen.room++;
            if (!people) seen.stuff++;
            if (r < -halfX - 0.05 || l > halfX + 0.05 || b < -halfY - 0.05 || t > halfY + 0.05) continue;
            pen.clip((c) => c.rect(l, t, r - l, b - t), () => {
              if (!people) {
                pen.flat(hole, l, t, r - l, b - t);
                MATERIALS[stuffIndex](pen, [l, t, r - l, b - t], { look, wood, hole, rand: forkRand(own), guests: 0.1 + lodgers * 0.34, bugs });
                pen.flat(withAlpha(ink, 0.3), l, t, r - l, 0.04);
                return;
              }
              const wall = walls[Math.floor(tint * walls.length)];
              pen.flat(wall, l, t, r - l, b - t);
              const print = lerpColor(wall, pale, 0.28);
              if (paper < 0.35) for (let k = 0; l + k * 0.12 < r; k++) pen.flat(print, l + k * 0.12, t, 0.05, b - t);
              else if (paper < 0.75) for (let j = 0; j < 7; j++) for (let i = 0; l + i * 0.13 < r + 0.1; i++) pen.disc(print, l + i * 0.13 + (j % 2) * 0.065, t + 0.05 + j * 0.11, 0.018);
              pen.flat(withAlpha(ink, 0.2), l, t, r - l, 0.05);
              pen.flat(withAlpha(ink, 0.14), l, t, 0.04, b - t);
              pen.flat(lerpColor(wood, pale, 0.2), l, b - 0.09, r - l, 0.09);
              pen.flat(lerpColor(wood, ink, 0.24), l, b - 0.095, r - l, 0.012);
              const fit = colors.map((color) => toned(look, color, night ? 0.4 : 0.42));
              const start = Math.floor(turn * fit.length);
              const room: Room = {
                look,
                half: (r - l) / 2,
                wall,
                wood: distinct(wall, [wood, deep(look, wood, 0.4)], 50),
                glow,
                any: (k) => distinct(wall, [fit[(start + k) % fit.length], fit[(start + k + 1) % fit.length], ink], 84),
                tone: (h, level2) => distinct(wall, [near(look, h, level2), near(look, h, level2 > 0.55 ? level2 - 0.24 : level2 + 0.24), ink, pale], 62),
                bug: (name) => species[name],
              };
              const scene = lobby ? (wrap(serial, 3) === 2 ? PORTERS : LOBBY) : kind === 'suite' ? SUITES[suiteIndex] : ROOMS[roomIndex];
              pen.at((l + r) / 2, b - 0.045, 1, (p) => scene(p, room), 0, !lobby && turn < 0.4);
            });
          }
          // Posts and floors in front
          let edge = left;
          for (const kind of [...parts, null]) {
            pen.box(beam, edge, bottom - storey, frame, storey, 0.008, 0.014);
            pen.line(light(look, beam, 0.3), 0.01, [edge + 0.016, bottom - storey + 0.02], [edge + 0.016, bottom - 0.02]);
            if (kind) edge += (WIDTHS[kind] / total) * (wide - frame);
          }
          pen.box(beam, left - 0.05, bottom - storey - 0.005, wide + 0.1, frame, 0.01, 0.014);
          pen.line(light(look, beam, 0.3), 0.01, [left - 0.02, bottom - storey + 0.012], [left + wide + 0.02, bottom - storey + 0.012]);
        }
        pen.box(beam, left - 0.08, base - 0.045, wide + 0.16, 0.1, 0.01, 0.014);

        // The gable is stuffed with reeds and has a round window
        const [ridge, eaves] = [upper - roof + 0.16, upper + 0.02];
        const gable = (c: Ctx) => {
          c.moveTo(left, upper + 0.01);
          c.lineTo(mid, ridge);
          c.lineTo(left + wide, upper + 0.01);
          c.closePath();
        };
        if (eaves > -halfY - 0.1) {
          pen.form(hole, gable);
          pen.clip(gable, () => MATERIALS[4](pen, [left, ridge, wide, upper - ridge], { look, wood, hole, rand: placeAt(row, col, 50), guests: 0, bugs }));
          pen.ball(beam, mid, upper - 0.27, 0.23);
          pen.ball(glow, mid, upper - 0.27, 0.18, 0.18, 0, 0.01);
          const own = placeAt(row, col, 51);
          const guest = pick(bugs, own());
          pen.clip((c) => c.arc(mid, upper - 0.27, 0.18, 0, TAU), () => bugAt(pen, guest, mid, { hands: [[-0.26, -0.56], [0.28, -0.96]], mood: 'open' }, 0.5, upper + 0.06));
          // Shingles along both slopes
          const tile = toned(look, look.single ? colors[0] : colors[wrap(serial * 2 + Math.floor(firstHue * 9), colors.length)], night ? 0.42 : 0.44);
          const slope = Math.atan2(upper - ridge, wide / 2);
          const long = Math.hypot(upper - ridge, wide / 2) + 0.26;
          for (const side of [-1, 1]) pen.at(mid, ridge - 0.02, 1, (p) => p.at(0, 0, 1, (q) => {
            const step = long / 13;
            for (let j = 1; j >= 0; j--) for (let i = 0; i < 13; i++) q.box((i + j) % 3 ? tile : lerpColor(tile, pale, 0.16), i * step - (j ? step / 2 : 0) - 0.01, -0.15 + j * 0.075, step + 0.02, 0.13, [0.01, 0.01, step * 0.45, step * 0.45], 0.012);
            q.limb(green, [[0, -0.15], [long * 0.3, -0.18], [long * 0.55, -0.155]], [0.045, 0.05, 0.012]);
          }, slope), 0, side < 0);
          // A sign with a bed on it
          pen.at(mid + (own() < 0.5 ? -0.9 : 0.9), ridge + 0.02 + 0.9 * ((upper - ridge) / (wide / 2)), 1, (p) => {
            for (const x of [-0.2, 0.2]) p.line(deep(look, beam, 0.2), 0.04, [x, -0.28], [x, -0.12]);
            p.box(tile, -0.32, -0.42, 0.64, 0.28, 0.05);
            p.box(pale, -0.28, -0.385, 0.56, 0.21, 0.03, 0.008);
            const mark = distinct(pale, [lerpColor(tile, ink, 0.3), ink], 110);
            p.box(mark, -0.2, -0.27, 0.36, 0.035, 0.01, 0);
            p.disc(mark, -0.12, -0.3, 0.035);
            p.box(mark, -0.07, -0.325, 0.23, 0.06, [0.05, 0.02, 0, 0], 0);
            for (const x of [-0.205, 0.145]) p.flat(mark, x, x < 0 ? -0.345 : -0.29, 0.022, x < 0 ? 0.145 : 0.09);
          });
        }
        // New guests arrive
        for (const k of [0, 1]) {
          const own = gardenAt(row, col, 20 + k);
          const [there, who, tint, dx, dy] = rolls(own, 5);
          if (there > lodgers) continue;
          flyer(pen, k ? species.bumble : pick([species.bee, species.lady, species.weevil], who), distinct(sky, [colors[Math.floor(tint * colors.length)], ...colors], 80), mid + (k ? 1 : -1) * (across / 2 - 0.5 - dx * 0.5), upper - 0.12 - dy * 0.34, 0.6, k > 0);
        }
      }

      // Grass, soil and those who come on foot
      const soil = night ? toned(look, lerpColor(wood, ink, 0.4), 0.2) : lerpColor(wood, ink, 0.28);
      pen.form(green, (c) => {
        const step = 0.09;
        const first = Math.floor((-reach - shift) / step) - 1;
        c.moveTo(shift + first * step, ground + floor);
        for (let i = first; i * step + shift < reach + step; i++) {
          const tall = 0.05 + gardenAt(row, i, 30)() * 0.11;
          c.lineTo(shift + i * step, ground + 0.16);
          c.quadraticCurveTo(shift + (i + 0.3) * step, ground + 0.1, shift + (i + 0.5) * step, ground + 0.13 - tall);
          c.quadraticCurveTo(shift + (i + 0.6) * step, ground + 0.1, shift + (i + 1) * step, ground + 0.16);
        }
        c.lineTo(reach + 0.5, ground + floor);
        c.closePath();
      }, 0.014);
      pen.flat(soil, -reach, ground + 0.27, reach * 2, floor - 0.27 + 0.02);
      for (let i = Math.floor((-reach - shift) / 0.95) - 1; i * 0.95 + shift < reach + 1; i++) {
        const own = gardenAt(row, i, 40);
        const [there, who, tint, dx] = rolls(own, 4);
        const x = shift + i * 0.95 + dx * 0.4;
        if (there < lodgers * 0.85) {
          const bug = pick([species.ant, species.weevil, species.lady, species.beetle], who);
          bugAt(pen, bug, x, { hands: [[-0.26, -0.36], [0.24, -0.36]], face: dx < 0.5 ? 0.8 : -0.8 }, 0.44, ground + 0.27);
          suitcase(pen, distinct(green, [colors[Math.floor(tint * colors.length)], ...colors, pale], 80), x + (dx < 0.5 ? -0.13 : 0.13), ground + 0.27, 0.15, 0.13, Math.floor(who * 3));
        } else {
          const cap = distinct(green, [near(look, 6, 0.48), pale], 80);
          for (const [mx, s] of [[0, 1], [0.13, 0.66]]) {
            pen.box(pale, x + mx - 0.03 * s, ground + 0.27 - 0.17 * s, 0.06 * s, 0.17 * s, 0.02);
            pen.form(cap, (c) => {
              c.moveTo(x + mx - 0.13 * s, ground + 0.27 - 0.14 * s);
              c.quadraticCurveTo(x + mx, ground + 0.27 - 0.42 * s, x + mx + 0.13 * s, ground + 0.27 - 0.14 * s);
              c.closePath();
            });
            pen.disc(pale, x + mx - 0.02 * s, ground + 0.27 - 0.21 * s, 0.02 * s);
          }
        }
      }
    }
    ctx.restore();
  },
};
