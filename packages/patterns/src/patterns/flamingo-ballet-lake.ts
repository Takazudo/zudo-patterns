import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'flamingoSize', label: 'Flamingo Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'poses', label: 'Poses', min: 0, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'reflections', label: 'Reflections', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;

type Ctx = CanvasRenderingContext2D;

type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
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
}

// ── The plane ─────────

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

// ── Dancers. They stand on y = 0 and look to the right. ─────────

const WIDE = 1.12;
const HIGH = 2.42;

/** The mirror is a little flatter than the bird */
const FLAT = 0.62;

interface Plume {
  base: string;
  wing: string;
  leg: string;
  bill: string;
  tip: string;
  eye: string;
  tutu: string;
  tutu2: string;
  ribbon: string;
  /** No outline: this one is only a reflection */
  soft: boolean;
}

type Limb = readonly [knee: Dot, foot: Dot];

interface Step {
  /** Middle of the body, and its turn */
  body: Dot;
  turn: number;
  legs: readonly [Limb, Limb];
  /** From the chest to the head */
  neck: readonly Dot[];
  /** Turn of the head, looking to the right */
  head: number;
  back?: boolean;
  wings: 'none' | 'up' | 'out' | 'flap' | 'crown';
  mood: 'calm' | 'shock' | 'open';
  effort?: 'whirl' | 'fall' | 'fly';
}
const UP: Limb = [[0.02, -0.36], [0, 0]];
const TUCKED: Limb = [[0.2, -0.42], [0.0, -0.36]];
const TALL: readonly Dot[] = [[0.2, -0.76], [0.36, -0.86], [0.3, -1.06], [0.16, -1.2], [0.22, -1.38]];

const STEPS: readonly Step[] = [
  // On one leg, as it should be
  { body: [0, -0.7], turn: 0, legs: [TUCKED, UP], neck: TALL, head: 0, wings: 'none', mood: 'calm' },
  // Arabesque
  { body: [0, -0.7], turn: 0.12, legs: [[[-0.32, -0.7], [-0.58, -0.86]], UP], neck: [[0.2, -0.74], [0.38, -0.8], [0.4, -1.0], [0.34, -1.14], [0.46, -1.28]], head: -0.1, wings: 'out', mood: 'calm' },
  // The leg goes up in front
  { body: [-0.06, -0.7], turn: -0.2, legs: [[[0.24, -0.78], [0.5, -1.16]], [[-0.04, -0.36], [-0.02, 0]]], neck: [[0.12, -0.8], [0.16, -0.98], [-0.04, -1.1], [-0.12, -1.24], [0, -1.38]], head: 0.05, wings: 'none', mood: 'calm' },
  // On none
  { body: [0, -0.88], turn: -0.05, legs: [[[-0.28, -0.72], [-0.6, -0.78]], [[0.26, -0.7], [0.58, -0.78]]], neck: [[0.2, -0.94], [0.36, -1.04], [0.28, -1.22], [0.16, -1.32], [0.24, -1.46]], head: 0, wings: 'flap', mood: 'shock', effort: 'fly' },
  // Pirouette
  { body: [0, -0.72], turn: -0.5, legs: [[[0.24, -0.46], [0.02, -0.34]], UP], neck: [[0.12, -0.86], [0.24, -1.0], [0.08, -1.1], [-0.04, -1.22], [0.06, -1.38]], head: 0, wings: 'crown', mood: 'calm', effort: 'whirl' },
  // Plié
  { body: [0, -0.54], turn: 0, legs: [[[-0.26, -0.28], [-0.12, 0]], [[0.26, -0.28], [0.12, 0]]], neck: [[0.2, -0.6], [0.36, -0.7], [0.3, -0.9], [0.16, -1.02], [0.22, -1.2]], head: 0, wings: 'out', mood: 'calm' },
  // Not quite
  { body: [0.16, -0.62], turn: 0.55, legs: [[[-0.2, -0.62], [-0.3, -0.98]], [[0.02, -0.34], [-0.12, 0]]], neck: [[0.32, -0.56], [0.5, -0.52], [0.54, -0.7], [0.44, -0.84], [0.56, -0.96]], head: 0.3, wings: 'flap', mood: 'shock', effort: 'fall' },
  // The great bow
  { body: [-0.06, -0.62], turn: 0.4, legs: [[[-0.32, -0.32], [-0.48, 0]], [[0.04, -0.32], [0.02, 0]]], neck: [[0.12, -0.54], [0.32, -0.56], [0.46, -0.44], [0.4, -0.28], [0.32, -0.2]], head: 0.9, wings: 'up', mood: 'calm' },
  // The foot behind the head
  { body: [0, -0.7], turn: -0.15, legs: [[[-0.36, -0.92], [-0.12, -1.3]], UP], neck: [[0.18, -0.78], [0.34, -0.9], [0.22, -1.06], [0.08, -1.16], [0.14, -1.32]], head: -0.1, wings: 'none', mood: 'open' },
  // Once around the own leg
  { body: [0, -0.74], turn: 0.1, legs: [TUCKED, UP], neck: [[0.2, -0.72], [0.36, -0.62], [0.26, -0.46], [0, -0.4], [-0.14, -0.28], [0.02, -0.2], [0.22, -0.22]], head: 0, wings: 'none', mood: 'shock' },
  // Looks who else can do it
  { body: [0, -0.7], turn: 0, legs: [[[-0.24, -0.44], [-0.06, -0.3]], UP], neck: [[0.2, -0.76], [0.34, -0.9], [0.24, -1.1], [0.06, -1.16], [-0.08, -1.24]], head: 0.05, back: true, wings: 'up', mood: 'open' },
];

/** What the mirror shows instead, for those who make a mistake */
const CORRECT: Record<number, number> = { 3: 0, 6: 1, 9: 0 };

function scallops(ctx: Ctx, rx: number, ry: number, count: number, y = 0) {
  for (let i = 0; i < count; i++) {
    const [a, b] = [(i / count) * TAU, ((i + 1) / count) * TAU];
    const mid = (a + b) / 2;
    if (i === 0) ctx.moveTo(rx, y);
    ctx.quadraticCurveTo(Math.cos(mid) * rx * 1.4, y + Math.sin(mid) * ry * 1.4, Math.cos(b) * rx, y + Math.sin(b) * ry);
  }
  ctx.closePath();
}

function drawWing(pen: Pen, plume: Plume, x: number, y: number, turn: number, size: number, mirror = false) {
  pen.at(x, y, size, (p) => {
    p.blob(plume.wing, [[0, 0.06], [-0.1, -0.12], [-0.06, -0.4], [0.06, -0.6], [0.12, -0.36], [0.12, -0.08]]);
    if (!plume.soft && p.pixel > 40) for (const k of [0, 1]) p.curve(plume.base, 0.022, [[0.06, -0.12 - k * 0.14], [0.0, -0.2 - k * 0.14], [0.0, -0.32 - k * 0.12]]);
  }, turn, mirror);
}

function drawFlamingo(pen: Pen, plume: Plume, step: Step, dress: number) {
  const { body, turn, legs, neck, head, back = false, wings, mood, effort } = step;
  const rim = plume.soft ? 0 : 0.026;
  const leg = ([knee, foot]: Limb, hip: Dot, width: number) => {
    const line: Dot[] = [hip, knee, foot];
    const run = (color: string, w: number) => pen.line(color, w, ...line);
    if (!plume.soft) run(pen.look.ink, width + Math.max(0.03, 1.6 / pen.pixel));
    run(plume.leg, width);
    pen.disc(plume.leg, ...knee, width * 0.85);
    // Ballet shoes with ribbons
    const angle = Math.atan2(foot[1] - knee[1], foot[0] - knee[0]);
    const ankle = polar(-0.09, angle, ...foot);
    pen.limb(plume.ribbon, [ankle, foot], [0.034, 0.02], rim);
    if (pen.pixel > 40) pen.line(plume.ribbon, 0.022, polar(-0.17, angle - 0.16, ...foot), polar(-0.13, angle + 0.2, ...foot));
  };
  const local = (x: number, y: number): Dot => [body[0] + Math.cos(turn) * x - Math.sin(turn) * y, body[1] + Math.sin(turn) * x + Math.cos(turn) * y];
  if (wings === 'crown') for (const s of [-1, 1]) drawWing(pen, plume, body[0] + s * 0.12, body[1] - 0.1, s * 0.62, 1.05, s > 0);
  if (wings === 'flap' || wings === 'out') drawWing(pen, plume, ...local(0.06, -0.1), wings === 'flap' ? 0.75 : 1.15, 0.8, true);
  leg(legs[0], local(-0.02, 0.08), 0.045);
  leg(legs[1], local(0.02, 0.1), 0.05);
  pen.at(body[0], body[1], 1, (p) => {
    if (dress > 0) {
      p.form(plume.tutu, (c) => scallops(c, 0.27, 0.11, 11, 0.07), rim);
      p.form(plume.tutu2, (c) => scallops(c, 0.2, 0.08, 9, 0.03), rim * 0.7);
    }
    p.blob(plume.base, [[0.26, -0.06], [0.2, 0.06], [0.02, 0.12], [-0.18, 0.08], [-0.38, -0.04], [-0.24, -0.1], [-0.08, -0.17], [0.14, -0.17]], rim);
    if (wings === 'none' || wings === 'crown') p.blob(plume.wing, [[0.1, -0.08], [-0.02, 0.04], [-0.22, 0.03], [-0.34, -0.03], [-0.16, -0.12], [0.02, -0.14]], rim * 0.8);
  }, turn);
  if (wings === 'flap' || wings === 'out' || wings === 'up') drawWing(pen, plume, ...local(-0.06, -0.06), wings === 'up' ? -0.5 : wings === 'out' ? -1.0 : -0.85, wings === 'up' ? 0.75 : 0.95);
  // The neck, bold and round
  const [hx, hy] = neck[neck.length - 1];
  pen.limb(plume.base, neck, [0.095, 0.062, 0.05, 0.048, 0.048, 0.048, 0.048].slice(0, neck.length), rim);
  if (!plume.soft) pen.disc(plume.base, ...between(neck[0], neck[1], 0.02), 0.08);
  if (dress === 2) pen.limb(plume.ribbon, [between(neck[1], neck[2], 0.2), between(neck[1], neck[2], 0.55)], [0.068, 0.064], rim * 0.7);
  pen.at(hx, hy, 1, (p) => {
    p.form(plume.bill, (c) => {
      c.moveTo(0.04, -0.055);
      c.quadraticCurveTo(0.19, -0.05, 0.2, 0.09);
      c.quadraticCurveTo(0.1, 0.06, 0.04, 0.05);
      c.closePath();
    }, rim);
    p.facet(plume.tip, [0.15, -0.015], [0.195, 0.03], [0.2, 0.1], [0.12, 0.05]);
    p.ball(plume.base, 0, -0.01, 0.085, 0.077, 0, rim);
    if (mood === 'calm') p.arc(plume.eye, 0.021, 0.02, -0.03, 0.026, 0.1, Math.PI - 0.1);
    else if (mood === 'shock') {
      p.disc(plume.tutu, 0.022, -0.025, 0.036);
      p.disc(plume.eye, 0.026, -0.022, 0.017);
    } else p.disc(plume.eye, 0.024, -0.022, 0.019, 0.023);
    if (dress === 1) for (const [x, y] of [[-0.06, -0.09], [0, -0.11], [0.055, -0.09]]) p.ball(plume.ribbon, x, y, 0.034, 0.034, 0, rim * 0.6);
  }, head * (back ? -1 : 1), back);
  if (plume.soft || !effort) return;
  if (effort === 'whirl') for (const [y, r] of [[-0.3, 0.32], [-0.14, 0.24]]) for (const s of [0, Math.PI]) pen.stroke(plume.tutu, 0.026, (c) => c.ellipse(0, y, r, r * 0.26, 0, s + 0.4, s + 2.3));
  else if (effort === 'fly') for (const x of [-0.24, 0, 0.24]) pen.line(plume.tutu, 0.028, [x, -0.42], [x * 1.1, -0.2]);
  else for (const s of [0, 1, 2]) pen.arc(plume.tutu, 0.026, 0.3, -1.12, 0.2 + s * 0.08, -0.9, 0.05);
}

// ── Those who do not dance ─────────

/** The ballet master counts with claws */
function crab(pen: Pen, color: string, pale: string, stick: string) {
  const { look } = pen;
  pen.blob(lerpColor(look.ink, look.pale, 0.5), [[-0.42, 0.04], [-0.36, -0.14], [-0.1, -0.2], [0.24, -0.18], [0.42, -0.06], [0.44, 0.05]]);
  for (const s of [-1, 1]) {
    for (const k of [0, 1, 2]) pen.line(deep(look, color, 0.3), 0.034, [s * 0.16, -0.28 + k * 0.03], [s * (0.3 + k * 0.02), -0.32 + k * 0.07], [s * (0.34 - k * 0.02), -0.18 + k * 0.03]);
    pen.line(color, 0.05, [s * 0.18, -0.36], [s * 0.34, -0.5]);
    pen.at(s * 0.36, -0.6, 1, (p) => p.form(color, (c) => {
      c.arc(0, 0, 0.12, -1.0, TAU - 1.9);
      c.lineTo(0, 0);
      c.closePath();
    }), s * 0.3);
    pen.line(color, 0.03, [s * 0.07, -0.46], [s * 0.08, -0.6]);
    pen.ball(pale, s * 0.08, -0.62, 0.05, 0.05, 0, 0.02);
    pen.disc(look.ink, s * 0.08 + 0.012, -0.62, 0.022);
  }
  pen.line(stick, 0.034, [0.4, -0.52], [0.46, 0.02]);
  pen.ball(color, 0, -0.34, 0.25, 0.17);
  pen.arc(look.ink, 0.024, 0, -0.35, 0.09, 0.3, Math.PI - 0.3);
  pen.curve(look.ink, 0.03, [[-0.1, -0.36], [-0.03, -0.39], [0.03, -0.39], [0.1, -0.36]]);
  // A bow tie
  for (const s of [-1, 1]) pen.poly(stick, [[0, -0.21], [s * 0.1, -0.26], [s * 0.1, -0.15]], 0.02);
}

/** Grey still, but he has found the paint */
function painter(pen: Pen, grey: Plume, pink: Plume) {
  const step: Step = { ...STEPS[0], legs: [[[-0.1, -0.3], [-0.1, 0]], [[0.08, -0.3], [0.08, 0]]], body: [0, -0.56], neck: [[0.18, -0.62], [0.32, -0.72], [0.26, -0.9], [0.14, -1.0], [0.2, -1.14]], mood: 'open' };
  drawFlamingo(pen, grey, step, 0);
  // So far he has got
  pen.blob(pink.base, [[-0.36, -0.6], [-0.2, -0.67], [-0.02, -0.72], [0.02, -0.6], [-0.05, -0.54], [-0.02, -0.46], [-0.18, -0.48]], 0);
  pen.limb(pink.base, [[0.31, -0.74], [0.27, -0.88]], [0.046, 0.044], 0);
  for (const [x, y] of [[0.1, -0.5], [0.06, -0.66], [-0.1, -0.24]]) pen.disc(pink.base, x, y, 0.03);
  drawWing(pen, grey, 0.02, -0.6, 1.25, 0.66, true);
  pen.line(pink.leg, 0.036, [0.36, -0.62], [0.5, -0.86]);
  pen.limb(pink.base, [[0.49, -0.84], [0.54, -0.94]], [0.045, 0.02], 0.02);
  const { look } = pen;
  pen.stroke(look.ink, 0.02, (c) => c.arc(0.46, -0.2, 0.12, Math.PI, TAU));
  pen.poly(look.pale, [[0.32, -0.22], [0.6, -0.22], [0.56, 0.02], [0.36, 0.02]]);
  pen.ball(pink.base, 0.46, -0.22, 0.135, 0.04, 0, 0.02);
  pen.limb(pink.base, [[0.4, -0.2], [0.4, -0.08]], [0.024, 0.024], 0);
}

// scheme-mode: semantic — pink birds on a green-blue lake with low hills
export const flamingoBalletLake: PatternGenerator = {
  name: 'flamingo-ballet-lake',
  displayName: 'Flamingo Ballet Lake',
  description:
    'The flamingos practise standing on one leg, and it is harder than it looks. One stands on none, one has its neck around the leg, a grey young one paints himself pink, a crab is the ballet master, and the reflection makes fewer mistakes.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const flamingoSize = getParam(options, paramDefs, 'flamingoSize');
    const poses = getParam(options, paramDefs, 'poses');
    const reflections = getParam(options, paramDefs, 'reflections');
    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.19, 34) * flamingoSize;
    const [slideX, slideY, order] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, STEPS.length);

    const few = fewHues(look);
    const tone = (hue: number, level: number, plain: number) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
    const water = lerpColor(tone(172, 0.66, 0.42), tone(200, 0.62, 0.4), 0.3);
    const stripe = lerpColor(water, pale, 0.42);
    const hills = [lerpColor(tone(150, 0.36, 0.22), water, 0.12), lerpColor(tone(140, 0.44, 0.3), water, 0.3)];
    const pinks = [tone(352, 0.66, 0.8), tone(8, 0.6, 0.7), light(look, tone(355, 0.68, 0.84), 0.42), tone(18, 0.72, 0.86)];
    const tutus = [pale, tone(48, 0.84, 0.95), light(look, pinks[2], 0.55), pale];
    const ribbons = [tone(5, 0.44, 0.16), tone(280, 0.4, 0.24), tone(215, 0.36, 0.12), tone(48, 0.78, 0.6)];
    const plumeOf = (k: number, dress: number, base = pinks[k]): Plume => ({
      base, wing: deep(look, base, 0.22), leg: light(look, tone(8, 0.6, 0.75), 0.25), bill: lerpColor(pale, tone(40, 0.86, 0.9), 0.4), tip: toned(look, ink, 0.04), eye: toned(look, ink, 0.03),
      tutu: distinct(base, [tutus[dress], pale], 60), tutu2: distinct(base, [light(look, tutus[(dress + 1) % 4], 0.3), pale], 40), ribbon: distinct(base, [ribbons[(k + dress) % 4], ink], 70), soft: false,
    });
    const seen = 0.18 + reflections * 0.62;
    const inWater = (plume: Plume): Plume => {
      const fade = (color: string) => lerpColor(water, color, seen);
      return { base: fade(plume.base), wing: fade(plume.wing), leg: fade(plume.leg), bill: fade(plume.bill), tip: fade(plume.tip), eye: fade(plume.eye), tutu: fade(plume.tutu), tutu2: fade(plume.tutu2), ribbon: fade(plume.ribbon), soft: true };
    };
    const grey = lerpColor(ink, pale, 0.68);

    ctx.fillStyle = water;
    ctx.fillRect(0, 0, options.width, options.height);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.028);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * 0.9 + 0.35];
    const start = Math.floor(order * 40);
    for (const row of repeats(offY, HIGH, hy, HIGH)) {
      const y0 = offY + row * HIGH;
      if (y0 - 1.6 > hy || y0 + 1.2 < -hy) continue;
      // Low hills behind, and the light on the water
      for (const [k, color] of hills.entries()) {
        const base = -0.52;
        const step = 0.3;
        const from = Math.floor((-hx - 1) / step);
        const until = Math.ceil((hx + 1) / step);
        const ridge = (i: number) => {
          const x = i * step + row * 1.7 + k * 2.3;
          return (k ? 0.2 : 0.42) + Math.sin(x * 1.35) * (k ? 0.1 : 0.16) + Math.sin(x * 2.9 + k) * 0.045;
        };
        const list = Array.from({ length: until - from + 1 }, (_, i) => from + i);
        pen.form(lerpColor(water, color, 0.4), (c) => {
          c.moveTo(from * step, y0 + base);
          for (const i of list) c.lineTo(i * step, y0 + base + ridge(i) * 0.5);
          c.lineTo(until * step, y0 + base);
        }, 0);
        pen.form(color, (c) => traceSmooth(c, [[from * step, y0 + base], ...list.map((i): Dot => [i * step, y0 + base - ridge(i)]), [until * step, y0 + base]]), 0.03);
      }
      pen.line(stripe, 0.035, [-hx - 1, y0 - 0.51], [hx + 1, y0 - 0.51]);
      const cells = repeats(offX, WIDE, hx, WIDE * 1.2).map((col) => ({ col, x: offX + (col + wrap(row, 2) / 2) * WIDE, own: rolls(place(row, col), 14) }));
      const drawAll = (below: boolean) => {
        for (const { col, x, own } of cells) {
          if (!see(x, y0, 1.7)) continue;
          const turn = wrap(col * 5 + row * 3 + start, 17);
          const [k, dress] = [Math.floor(own[0] * 4), Math.floor(own[1] * 4)];
          const mirror = own[2] < 0.36;
          const at = own[3] * 0.98 < poses ? dealt(deck, col + row * 4 + start) : 0;
          const plume = plumeOf(k, dress);
          const cloth = own[4] < 0.8 ? 1 + Math.floor(own[5] * 2) : 0;
          const act = (p: Pen) => {
            if (turn === 4) {
              if (below) p.disc(lerpColor(water, tone(8, 0.5, 0.3), seen * 0.7), 0, -0.34, 0.26, 0.24);
              else crab(p, tone(8, 0.5, 0.3), pale, tone(280, 0.36, 0.9));
            } else if (turn === 11) {
              // In the mirror he is pink already
              if (below) drawFlamingo(p, inWater(plumeOf(0, 0)), STEPS[0], 0);
              else painter(p, { ...plume, base: grey, wing: deep(look, grey, 0.25), leg: deep(look, grey, 0.2), ribbon: deep(look, grey, 0.4) }, plumeOf(0, 0));
            } else drawFlamingo(p, below ? inWater(plume) : plume, STEPS[below ? CORRECT[at] ?? at : at], cloth);
          };
          if (!below) pen.at(x, y0, 1, act, 0, mirror);
          else {
            ctx.save();
            ctx.translate(x, y0 + 0.04);
            ctx.scale(1, -FLAT);
            pen.at(0, 0, 1, act, 0, mirror);
            ctx.restore();
          }
        }
      };
      drawAll(true);
      // Flat water: light stripes over every reflection
      pen.stroke(stripe, 0.032, (c) => {
        for (const { x, own } of cells) for (let i = 0; i < 6; i++) {
          const [sx, sy] = [x + (own[i + 6] - 0.5) * 1.1, y0 + 0.14 + i * 0.145];
          const half = 0.14 + own[(i + 3) % 6 + 6] * 0.24;
          c.moveTo(sx - half, sy);
          c.lineTo(sx + half, sy);
        }
      });
      pen.stroke(lerpColor(stripe, pale, 0.5), 0.034, (c) => {
        for (const { x } of cells) for (const r of [0.17, 0.32]) {
          c.moveTo(x + r, y0);
          c.ellipse(x, y0, r, r * 0.2, 0, 0, TAU);
        }
      });
      // Reeds between the dancers
      for (const { x, own } of cells) if (own[12] < 0.62) pen.at(x + WIDE / 2, y0 + 0.1, 0.9 + own[13] * 0.3, (p) => {
        const reed = hills[1];
        for (const [a, lean, h] of [[-0.08, -0.12, 0.62], [0, 0.05, 0.84], [0.07, 0.16, 0.56]]) {
          p.curve(deep(look, reed, 0.45), 0.045, [[a, 0], [a + lean * 0.4, -h * 0.5], [a + lean, -h]]);
          p.limb(deep(look, tone(25, 0.4, 0.3), 0.15), [[a + lean * 0.9, -h * 0.86], [a + lean * 1.15, -h * 1.12]], [0.036, 0.036], 0.02);
        }
        p.curve(light(look, reed, 0.25), 0.045, [[0.02, 0], [-0.1, -0.24], [-0.26, -0.36]]);
        p.curve(light(look, reed, 0.25), 0.045, [[0.04, 0], [0.16, -0.2], [0.3, -0.26]]);
      });
      drawAll(false);
    }
    ctx.restore();
  },
};
