import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'eggSize', label: 'Egg Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tadpoles', label: 'Tadpoles', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'nursery', label: 'Nursery', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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

// ── Small helpers ─────────

const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];

// ── Tadpoles. An egg has a radius of about a half, its middle is 0, 0. ─────────

interface Pond {
  look: Look;
  hues: Record<'red' | 'blue' | 'gold' | 'green' | 'pink' | 'plum' | 'teal' | 'orange' | 'leaf', string>;
  white: string;
  dark: string;
  wood: string;
  water: string;
}

interface Skin { body: string; belly: string; fin: string }
type Face = 'sleep' | 'smile' | 'laugh' | 'open' | 'shut';
interface Swim { x?: number; y?: number; size?: number; turn?: number; flip?: boolean; tail?: Dot[]; face?: Face; legs?: boolean }
const TAIL: Dot[] = [[0.1, 0.0], [0.24, 0.05], [0.36, -0.03], [0.46, -0.14]];

function tadpole(pen: Pen, { look, dark, hues }: Pond, { body, belly, fin }: Skin, { x = 0, y = 0, size = 1, turn = 0, flip = false, tail = TAIL, face = 'smile', legs = false }: Swim) {
  pen.at(x, y, size, (p) => {
    p.limb(fin, tail, [0.09, 0.085, 0.075, 0.012]);
    p.limb(body, tail, [0.07, 0.036, 0.022, 0.006], 0);
    if (legs) for (const s of [-1, 1]) p.limb(body, [[0.1, 0.08], [0.18 + s * 0.05, 0.18], [0.1 + s * 0.09, 0.23], [0.16 + s * 0.09, 0.25]], [0.036, 0.024, 0.02, 0.024]);
    p.ball(body, -0.04, 0, 0.185, 0.16);
    p.disc(belly, -0.08, 0.07, 0.1, 0.055);
    for (const [ex, wide] of [[-0.15, 1], [-0.02, 1]] as const) {
      if (face === 'sleep') p.arc(dark, 0.017, ex, -0.045, 0.03 * wide, 0.25, Math.PI - 0.25);
      else if (face === 'shut' || face === 'laugh') p.arc(dark, 0.017, ex, -0.02, 0.03 * wide, Math.PI + 0.25, TAU - 0.25);
      else {
        p.disc(dark, ex, -0.035, 0.025, 0.03);
        p.disc(look.pale, ex - 0.007, -0.046, 0.009);
      }
    }
    for (const cx of [-0.185, 0.03]) p.disc(lerpColor(body, hues.pink, 0.75), cx, 0.025, 0.027, 0.02);
    if (face === 'open') p.disc(dark, -0.087, 0.035, 0.02, 0.025);
    else if (face === 'laugh') p.form(dark, (c) => {
      c.arc(-0.087, 0.012, 0.042, 0, Math.PI);
      c.closePath();
    }, 0);
    else p.arc(dark, 0.015, -0.087, 0.0, 0.036, 0.4, Math.PI - 0.4);
  }, turn, flip);
}

type Life = (pen: Pen, pond: Pond, skin: Skin, bright: string, second: string) => void;
const CURL: Dot[] = [[0.1, 0.04], [0.26, 0.12], [0.24, 0.28], [-0.04, 0.3]];

/** The first ones need nothing but sleep */
const QUIET: readonly Life[] = [
  (pen, pond, skin) => tadpole(pen, pond, skin, { y: -0.06, tail: CURL, face: 'sleep', turn: -0.14 }),
  (pen, pond, skin) => tadpole(pen, pond, skin, { x: -0.03, y: 0.05, face: 'smile', turn: 0.2 }),
  (pen, pond, skin) => tadpole(pen, pond, skin, { x: 0.02, y: 0.02, tail: [[0.1, 0], [0.24, -0.12], [0.16, -0.26], [-0.06, -0.3]], face: 'sleep', turn: 0.24 }),
];

const LIVES: readonly Life[] = [
  (pen, pond, skin, bright, second) => { // Night cap
    tadpole(pen, pond, skin, { y: 0.03, tail: CURL, face: 'sleep' });
    pen.blob(bright, [[-0.21, -0.08], [-0.16, -0.24], [0.02, -0.34], [0.22, -0.24], [0.27, -0.1], [0.16, -0.18], [0.1, -0.09], [-0.05, -0.13]]);
    pen.limb(second, [[-0.21, -0.07], [-0.05, -0.12], [0.11, -0.08]], [0.03, 0.03, 0.03]);
    pen.ball(second, 0.27, -0.08, 0.045, 0.045);
  },
  (pen, pond, skin) => { // Somersault
    tadpole(pen, pond, skin, { x: 0.02, y: 0.08, turn: 2.7, face: 'laugh', tail: [[0.1, 0], [0.24, -0.06], [0.34, 0.06], [0.42, 0.18]] });
    for (const [r, from] of [[0.35, 3.5], [0.35, 0.7]]) {
      pen.arc(pond.water, 0.02, 0, 0, r, from, from + 0.9);
      const [x, y] = polar(r, from + 0.98);
      pen.facet(pond.water, polar(0.05, from + 2.5, x, y), polar(0.05, from - 1.7 + Math.PI * 1.3, x, y), polar(0.05, from + 0.4, x, y));
    }
  },
  (pen, pond, skin, bright, second) => { // Reads
    tadpole(pen, pond, skin, { x: 0.02, y: -0.08, tail: [[0.1, 0.03], [0.26, 0.1], [0.32, 0.24], [0.2, 0.36]], face: 'smile' });
    pen.poly(bright, [[-0.33, 0.08], [-0.09, 0.13], [0.15, 0.08], [0.15, 0.27], [-0.09, 0.32], [-0.33, 0.27]]);
    for (const s of [-1, 1]) pen.facet(pond.white, [-0.09 + s * 0.015, 0.1], [-0.09 + s * 0.21, 0.055], [-0.09 + s * 0.21, 0.225], [-0.09 + s * 0.015, 0.28]);
    pen.disc(second, -0.2, 0.15, 0.036);
    for (const y of [0.12, 0.16, 0.2]) pen.line(pond.dark, 0.01, [-0.05, y + 0.02], [0.08, y - 0.01]);
  },
  (pen, pond, skin) => { // Far too big already
    pen.limb(skin.fin, [[0.12, 0.12], [0.4, 0.14], [0.36, -0.22], [0.04, -0.38], [-0.28, -0.28]], [0.13, 0.11, 0.1, 0.08, 0.02]);
    pen.limb(skin.body, [[0.12, 0.12], [0.38, 0.12], [0.34, -0.2], [0.04, -0.36], [-0.26, -0.27]], [0.09, 0.05, 0.036, 0.026, 0.01], 0);
    tadpole(pen, pond, skin, { x: 0.02, y: 0.08, size: 1.72, tail: [[0, 0], [0.02, 0], [0.04, 0], [0.05, 0]], face: 'open' });
  },
  (pen, pond, skin, bright, second) => { // Twins
    tadpole(pen, pond, skin, { x: -0.1, y: -0.12, size: 0.78, turn: 0.1, tail: [[0.1, 0], [0.24, -0.06], [0.36, 0.02], [0.44, 0.12]], face: 'laugh' });
    tadpole(pen, pond, { body: lerpColor(bright, pond.dark, 0.1), belly: pond.white, fin: second }, { x: 0.12, y: 0.17, size: 0.78, flip: true, face: 'laugh' });
  },
  (pen, pond, skin, bright) => { // New legs, new boots
    tadpole(pen, pond, skin, { x: 0.0, y: -0.1, tail: [[0.1, 0], [0.24, -0.06], [0.34, 0.04], [0.42, 0.16]], face: 'laugh' });
    for (const x of [-0.12, 0.08]) {
      pen.limb(skin.body, [[x * 0.7, 0.04], [x, 0.18], [x, 0.24]], [0.03, 0.026, 0.026]);
      pen.blob(bright, [[x + 0.045, 0.18], [x + 0.045, 0.34], [x - 0.12, 0.34], [x - 0.11, 0.27], [x - 0.045, 0.25], [x - 0.045, 0.18]]);
    }
  },
  (pen, pond, skin, _bright, second) => { // Plays the horn
    tadpole(pen, pond, skin, { x: 0.12, y: 0.04, tail: [[0.1, 0.02], [0.2, 0.12], [0.16, 0.26], [0.0, 0.3]], face: 'shut' });
    pen.line(pond.hues.gold, 0.04, [0.02, 0.09], [-0.2, 0.03]);
    pen.poly(pond.hues.gold, [[-0.18, 0.0], [-0.36, -0.1], [-0.36, 0.14], [-0.18, 0.07]]);
    for (const [x, y] of [[-0.24, -0.24], [-0.02, -0.3]]) {
      pen.disc(second, x, y, 0.036, 0.028);
      pen.line(second, 0.016, [x + 0.03, y], [x + 0.03, y - 0.11], [x + 0.08, y - 0.08]);
    }
  },
  (pen, pond, skin, bright, second) => { // A sock for the tail
    tadpole(pen, pond, skin, { x: -0.12, y: -0.04, tail: [[0.1, 0.02], [0.24, 0.12], [0.36, 0.06], [0.48, -0.04]], face: 'shut' });
    pen.limb(bright, [[0.12, 0.09], [0.22, 0.04], [0.36, -0.1]], [0.08, 0.075, 0.05]);
    for (const [x, y] of [[0.13, 0.08], [0.23, 0.03], [0.31, -0.05]]) pen.line(second, 0.028, [x - 0.04, y - 0.07], [x + 0.04, y + 0.06]);
    pen.ball(second, -0.06, 0.28, 0.075, 0.07);
    pen.curve(second, 0.016, [[-0.0, 0.26], [0.1, 0.3], [0.14, 0.16]]);
  },
  (pen, pond, skin, bright) => { // Blows bubbles
    tadpole(pen, pond, skin, { x: 0.1, y: 0.12, face: 'open', tail: CURL.map(([x, y]): Dot => [x, y * 0.7]) });
    for (const [x, y, r] of [[-0.14, -0.02, 0.05], [-0.26, -0.12, 0.075], [-0.08, -0.22, 0.1], [0.14, -0.26, 0.07]]) {
      pen.disc(withAlpha(bright, 0.34), x, y, r);
      pen.arc(bright, 0.018, x, y, r, 0, TAU);
      pen.disc(pond.white, x - r * 0.35, y - r * 0.4, r * 0.2);
    }
  },
  (pen, pond, skin, bright, second) => { // With a cloth fish
    tadpole(pen, pond, skin, { x: 0.06, y: -0.06, face: 'sleep', tail: CURL });
    pen.poly(bright, [[-0.34, 0.12], [-0.2, 0.03], [-0.04, 0.09], [0.06, 0.02], [0.06, 0.22], [-0.04, 0.16], [-0.2, 0.23]]);
    pen.disc(pond.dark, -0.25, 0.11, 0.015);
    for (const x of [-0.17, -0.1]) pen.line(second, 0.016, [x, 0.07], [x, 0.19]);
  },
  (pen, pond, skin, bright) => { // Tea and a biscuit
    tadpole(pen, pond, skin, { x: 0.06, y: -0.04, face: 'smile', tail: [[0.1, 0.02], [0.24, 0.02], [0.3, -0.12], [0.24, -0.26]] });
    pen.box(pond.white, -0.32, 0.1, 0.17, 0.13, 0.03);
    pen.arc(pond.white, 0.024, -0.33, 0.16, 0.035, 1.4, 4.9);
    pen.line(bright, 0.026, [-0.31, 0.15], [-0.16, 0.15]);
    for (const x of [-0.27, -0.2]) pen.curve(pond.water, 0.014, [[x, 0.06], [x - 0.02, 0.01], [x + 0.01, -0.04]]);
    pen.ball(pond.hues.gold, 0.14, 0.24, 0.08, 0.07);
    for (const [x, y] of [[0.11, 0.22], [0.17, 0.25], [0.14, 0.2]]) pen.disc(pond.wood, x, y, 0.013);
  },
  (pen, pond, skin, bright, second) => { // Paints a window on the wall
    pen.box(pond.white, -0.33, -0.27, 0.29, 0.29, 0.02);
    pen.flat(lerpColor(pond.hues.blue, pond.white, 0.6), -0.31, -0.25, 0.25, 0.25);
    pen.disc(pond.hues.gold, -0.13, -0.17, 0.045);
    pen.facet(pond.hues.leaf, [-0.31, 0.0], [-0.31, -0.08], [-0.2, -0.12], [-0.06, -0.04], [-0.06, 0.0]);
    tadpole(pen, pond, skin, { x: 0.1, y: 0.13, face: 'laugh', tail: [[0.1, 0], [0.22, -0.06], [0.24, -0.2], [0.18, -0.32]] });
    pen.line(pond.wood, 0.02, [-0.07, 0.1], [-0.17, 0.0]);
    pen.ball(bright, -0.19, -0.02, 0.032, 0.032);
    for (const [i, x] of [-0.2, -0.12, -0.04].entries()) pen.disc([bright, second, pond.hues.gold][i], x, 0.31, 0.03);
  },
  (pen, pond, skin) => { // Spectacles and a long word
    tadpole(pen, pond, skin, { y: 0.0, size: 1.16, face: 'open', tail: CURL.map(([x, y]): Dot => [x * 0.9, y * 0.8]) });
    for (const x of [-0.174, -0.023]) {
      pen.disc(withAlpha(pond.hues.gold, 0.4), x, -0.04, 0.068);
      pen.arc(pond.dark, 0.018, x, -0.04, 0.068, 0, TAU);
      pen.disc(pond.dark, x, -0.04, 0.026);
    }
    pen.line(pond.dark, 0.018, [-0.107, -0.05], [-0.09, -0.05]);
  },
  (pen, pond, skin, bright) => { // King of the egg
    tadpole(pen, pond, skin, { y: 0.09, size: 1.05, face: 'shut', tail: [[0.1, 0.04], [0.26, 0.08], [0.34, -0.06], [0.36, -0.2]] });
    pen.poly(pond.hues.gold, [[-0.17, -0.06], [-0.21, -0.27], [-0.11, -0.18], [-0.04, -0.31], [0.03, -0.18], [0.13, -0.27], [0.09, -0.06]]);
    for (const x of [-0.11, -0.04, 0.03]) pen.disc(bright, x, -0.11, 0.021);
  },
  (pen, pond, skin, bright, second) => { // Juggles
    tadpole(pen, pond, skin, { y: 0.14, face: 'laugh', tail: CURL.map(([x, y]): Dot => [x, y * 0.6]) });
    for (let i = 0; i < 5; i++) pen.ball([bright, second, pond.hues.gold][i % 3], ...polar(0.3, -2.75 + i * 0.6, -0.03, 0.03), 0.048, 0.048);
  },
  (pen, pond, skin, bright) => { // Ready for the big water
    tadpole(pen, pond, skin, { x: 0.02, y: 0.06, size: 1.05, face: 'smile', tail: TAIL });
    pen.box(bright, -0.235, -0.045, 0.31, 0.12, 0.05);
    pen.box(lerpColor(pond.hues.blue, pond.white, 0.62), -0.205, -0.022, 0.25, 0.072, 0.03, 0);
    for (const x of [-0.14, -0.015]) pen.disc(pond.dark, x, 0.016, 0.022);
    pen.curve(bright, 0.04, [[0.09, 0.1], [0.14, -0.05], [0.13, -0.33]]);
  },
  (pen, pond, skin, bright, second) => { // It rains in here
    tadpole(pen, pond, skin, { y: 0.15, face: 'smile', tail: CURL.map(([x, y]): Dot => [x, y * 0.5]) });
    pen.line(pond.wood, 0.022, [0.06, 0.16], [-0.02, -0.28]);
    pen.form(bright, (c) => {
      c.moveTo(-0.33, -0.07);
      c.bezierCurveTo(-0.28, -0.36, 0.2, -0.42, 0.28, -0.14);
      c.quadraticCurveTo(0.18, -0.17, 0.09, -0.1);
      c.quadraticCurveTo(-0.02, -0.16, -0.12, -0.08);
      c.quadraticCurveTo(-0.22, -0.13, -0.33, -0.07);
    });
    for (const [x, y] of [[-0.18, -0.2], [0.0, -0.24], [0.15, -0.22]]) pen.disc(second, x, y, 0.03);
  },
  (pen, pond, skin, bright) => { // Looks out with a big eye
    tadpole(pen, pond, skin, { x: 0.05, y: 0.02, size: 1.1, face: 'smile', tail: TAIL });
    pen.disc(lerpColor(pond.white, pond.hues.blue, 0.24), -0.14, -0.04, 0.13);
    pen.disc(skin.body, -0.14, -0.04, 0.11);
    pen.disc(pond.dark, -0.14, -0.03, 0.062, 0.072);
    pen.disc(pond.white, -0.162, -0.058, 0.021);
    pen.arc(bright, 0.034, -0.14, -0.04, 0.128, 0, TAU);
    pen.line(pond.wood, 0.045, [-0.19, 0.09], [-0.25, 0.24]);
  },
];

// ── The staff, and the parents ─────────

interface Shift { pond: Pond; own: readonly number[]; k: number }
type Helper = (pen: Pen, shift: Shift) => void;

function lantern(pen: Pen, { hues, dark, look }: Pond, glow: boolean) {
  if (glow) {
    pen.disc(withAlpha(light(look, hues.gold, 0.3), 0.22), 0, 0.1, 0.5);
    pen.disc(withAlpha(light(look, hues.gold, 0.3), 0.3), 0, 0.1, 0.3);
  }
  pen.arc(dark, 0.022, 0, -0.04, 0.06, Math.PI, TAU);
  pen.box(light(look, hues.gold, 0.3), -0.08, -0.02, 0.16, 0.22, 0.04);
  pen.blob(hues.orange, [[0, 0.03], [0.04, 0.11], [0, 0.17], [-0.04, 0.11]], 0);
  for (const y of [-0.045, 0.185]) pen.box(dark, -0.1, y, 0.2, 0.04, 0.015);
}

function frog(pen: Pen, { hues, look, white, dark }: Pond, coat: string, mother: boolean, mood: Face) {
  const pale = lerpColor(coat, white, 0.6);
  const shade = deep(look, coat, 0.18);
  for (const s of [-1, 1]) {
    pen.limb(shade, [[s * 0.24, 0.22], [s * 0.5, 0.12], [s * 0.42, 0.38]], [0.13, 0.1, 0.06]);
    for (const a of [-0.1, 0.02, 0.14]) pen.limb(shade, [[s * 0.4, 0.38], [s * (0.5 + a * 0.6), 0.44]], [0.03, 0.026]);
  }
  pen.blob(coat, [[-0.24, -0.2], [0.24, -0.2], [0.33, 0.14], [0.24, 0.4], [-0.24, 0.4], [-0.33, 0.14]]);
  pen.disc(pale, 0, 0.16, 0.21, 0.23);
  for (const s of [-1, 1]) pen.ball(coat, s * 0.2, -0.56, 0.115, 0.11);
  pen.ball(coat, 0, -0.35, 0.36, 0.235);
  pen.disc(pale, 0, -0.24, 0.27, 0.11);
  for (const s of [-1, 1]) {
    if (mood === 'shut') pen.arc(dark, 0.022, s * 0.2, -0.55, 0.056, Math.PI + 0.2, TAU - 0.2);
    else {
      pen.disc(light(look, hues.gold, 0.35), s * 0.2, -0.57, 0.075);
      pen.disc(dark, s * 0.2, -0.565, 0.05, 0.034);
    }
    pen.disc(lerpColor(coat, hues.pink, 0.75), s * 0.26, -0.33, 0.046, 0.034);
    pen.disc(dark, s * 0.035, -0.4, 0.011);
  }
  pen.curve(dark, 0.02, [[-0.24, -0.33], [-0.13, -0.265], [0, -0.245], [0.13, -0.265], [0.24, -0.33]]);
  if (mother) {
    pen.poly(hues.red, [[0.02, -0.6], [0.14, -0.7], [0.15, -0.53]], 0.016);
    pen.poly(hues.red, [[0.02, -0.6], [-0.1, -0.7], [-0.11, -0.53]], 0.016);
    pen.ball(hues.gold, 0.02, -0.6, 0.036, 0.036);
    for (let i = 0; i < 7; i++) pen.disc(white, -0.15 + i * 0.05, -0.105 + Math.sin((i / 6) * Math.PI) * 0.05, 0.026);
  } else {
    pen.box(hues.plum, -0.2, -0.64, 0.4, 0.055, 0.02);
    pen.box(hues.plum, -0.13, -0.87, 0.26, 0.25, 0.02);
    pen.flat(hues.gold, -0.128, -0.7, 0.256, 0.045);
    pen.poly(hues.red, [[0, -0.09], [-0.12, -0.15], [-0.12, -0.02]], 0.014);
    pen.poly(hues.red, [[0, -0.09], [0.12, -0.15], [0.12, -0.02]], 0.014);
  }
  // Proud arms
  for (const s of [-1, 1]) pen.limb(coat, [[s * 0.25, -0.08], [s * 0.35, 0.12], [s * 0.1, 0.17]], [0.056, 0.046, 0.036]);
}

function heart(pen: Pen, color: string, x: number, y: number, r: number) {
  for (const s of [-1, 1]) pen.disc(color, x + s * r * 0.46, y - r * 0.2, r * 0.54);
  pen.facet(color, [x - r * 0.94, y + r * 0.04], [x + r * 0.94, y + r * 0.04], [x, y + r]);
}

function newt(pen: Pen, { pond, own, k }: Shift, held: (pen: Pen) => void) {
  const { hues, look, white, dark } = pond;
  const coat = nth([hues.orange, hues.gold, hues.teal, hues.pink], k);
  const spot = distinct(coat, [lerpColor(coat, dark, 0.35), dark], 45);
  // Tail with a comb
  pen.limb(lerpColor(coat, hues.red, 0.4), [[0.3, 0.02], [0.68, 0.16], [0.98, -0.02], [1.2, -0.22]], [0.18, 0.15, 0.11, 0.02]);
  pen.limb(coat, [[0.2, 0.02], [0.68, 0.16], [0.98, -0.02], [1.18, -0.2]], [0.15, 0.08, 0.05, 0.012]);
  for (const [x, y, tx, ty] of [[0.34, 0.12, 0.44, 0.46], [-0.2, 0.12, -0.16, 0.46]]) {
    pen.limb(coat, [[x, y], [(x + tx) / 2 + 0.08, (y + ty) / 2], [tx, ty]], [0.07, 0.05, 0.04]);
    for (const a of [-0.07, 0, 0.07]) pen.limb(coat, [[tx, ty], [tx + a - 0.04, ty + 0.06]], [0.024, 0.02]);
  }
  pen.blob(coat, [[-0.42, -0.14], [-0.1, -0.2], [0.24, -0.16], [0.42, 0.04], [0.24, 0.2], [-0.12, 0.22], [-0.42, 0.14]]);
  for (const [x, y] of [[0.3, -0.03], [0.5, 0.08], [0.16, -0.1], [0.7, 0.13], [0.86, 0.08]]) pen.disc(spot, x, y, 0.036);
  // Apron
  pen.blob(white, [[-0.36, -0.02], [-0.02, -0.07], [0.12, 0.08], [0.06, 0.27], [-0.2, 0.3], [-0.36, 0.18]]);
  pen.line(white, 0.034, [-0.02, -0.06], [0.02, -0.18]);
  heart(pen, hues.red, -0.16, 0.11, 0.075);
  // Near arm
  pen.limb(coat, [[-0.34, 0.04], [-0.5, 0.2], [-0.74, 0.12]], [0.07, 0.05, 0.04]);
  pen.at(-0.76, 0.1, 1, held);
  pen.ball(coat, -0.75, 0.12, 0.05, 0.045);
  // Head and cap
  pen.blob(coat, [[-0.4, -0.2], [-0.42, -0.42], [-0.62, -0.5], [-0.84, -0.4], [-0.9, -0.26], [-0.76, -0.16], [-0.56, -0.12]]);
  pen.curve(dark, 0.02, [[-0.86, -0.24], [-0.74, -0.2], [-0.6, -0.24]]);
  if (own[1] < 0.5) pen.arc(dark, 0.021, -0.66, -0.34, 0.044, Math.PI + 0.2, TAU - 0.2);
  else {
    pen.disc(dark, -0.66, -0.35, 0.032, 0.038);
    pen.disc(look.pale, -0.67, -0.364, 0.011);
  }
  pen.disc(lerpColor(coat, hues.red, 0.45), -0.57, -0.26, 0.045, 0.034);
  pen.blob(white, [[-0.72, -0.46], [-0.74, -0.62], [-0.56, -0.68], [-0.38, -0.56], [-0.42, -0.42], [-0.56, -0.5]]);
  heart(pen, hues.red, -0.57, -0.58, 0.055);
}

function lily(pen: Pen, { hues, look }: Pond, x: number, y: number, r: number, turn: number) {
  const pad = (c: Ctx) => {
    c.moveTo(x, y);
    c.ellipse(x, y, r, r * 0.62, 0, turn + 0.2, turn + TAU - 0.2);
    c.closePath();
  };
  pen.form(hues.green, pad);
  pen.clip(pad, () => {
    pen.disc(light(look, hues.green, 0.16), x - r * 0.1, y - r * 0.1, r * 0.8, r * 0.46);
    for (let i = 0; i < 9; i++) pen.line(deep(look, hues.green, 0.18), 0.018, [x, y], [x + Math.cos(turn + 0.5 + i * 0.66) * r, y + Math.sin(turn + 0.5 + i * 0.66) * r * 0.62]);
  });
}

const HELPERS: readonly Helper[] = [
  (pen, { pond, own, k }) => { // Mother and father
    const { hues, look } = pond;
    lily(pen, pond, 0, 0.46, 1.2, own[0] * 6);
    pen.at(-0.42, 0.18, 0.92, (p) => frog(p, pond, hues.leaf, true, own[1] < 0.5 ? 'shut' : 'smile'));
    pen.at(0.44, 0.14, 1.02, (p) => frog(p, pond, nth([hues.teal, lerpColor(hues.green, hues.gold, 0.4)], k), false, 'shut'));
    pen.at(0.94, 0.5, 0.8, (p) => {
      for (const s of [-1, 1]) for (const a of [0.2, 0.7]) p.blob(light(look, hues.pink, 0.2 + a * 0.3), [[0, 0.1], [s * (0.1 + a * 0.12), 0.02], [s * (0.05 + a * 0.12), -0.18 + a * 0.08], [0, -0.05]]);
      p.blob(light(look, hues.pink, 0.5), [[0, 0.1], [0.08, -0.04], [0, -0.24], [-0.08, -0.04]]);
    });
  },
  (pen, shift) => newt(pen, shift, (p) => { // Warm milk
    const { white, hues } = shift.pond;
    p.box(white, -0.075, -0.24, 0.15, 0.26, 0.04);
    p.flat(hues.gold, -0.06, -0.12, 0.12, 0.12);
    p.box(hues.red, -0.05, -0.31, 0.1, 0.08, 0.02);
  }),
  (pen, { pond, k }) => { // The water beetle has a lamp
    const { hues, look, dark, white } = pond;
    const shell = lerpColor(nth([hues.plum, hues.blue, hues.red], k), dark, 0.25);
    const limb = lerpColor(dark, shell, 0.25);
    for (const [x, tx, ty] of [[-0.12, -0.3, 0.52], [0.1, 0.12, 0.56], [0.32, 0.56, 0.5]]) pen.limb(limb, [[x, 0.14], [(x + tx) / 2 - 0.05, 0.36], [tx, ty]], [0.036, 0.03, 0.024]);
    pen.limb(limb, [[-0.36, 0.02], [-0.62, -0.02], [-0.8, -0.18]], [0.036, 0.03, 0.026]);
    pen.at(-0.82, -0.12, 1.15, (p) => lantern(p, pond, true));
    pen.ball(shell, 0.14, 0, 0.56, 0.3);
    const back = (c: Ctx) => c.ellipse(0.14, 0, 0.56, 0.3, 0, 0, TAU);
    pen.clip(back, () => {
      pen.disc(light(look, shell, 0.22), 0.1, -0.16, 0.44, 0.12);
      for (const y of [-0.06, 0.05, 0.15]) pen.curve(light(look, shell, 0.36), 0.018, [[-0.2, y], [0.2, y + 0.02], [0.66, y * 0.4]]);
      pen.line(hues.gold, 0.034, [-0.2, -0.3], [-0.2, 0.3]);
    });
    pen.ball(shell, -0.44, -0.04, 0.2, 0.18);
    for (const s of [0, 1]) pen.curve(limb, 0.018, [[-0.5 + s * 0.08, -0.2], [-0.58 + s * 0.14, -0.36], [-0.7 + s * 0.16, -0.4]]);
    pen.disc(white, -0.5, -0.05, 0.062);
    pen.disc(dark, -0.515, -0.045, 0.034);
    pen.arc(white, 0.018, -0.52, 0.02, 0.06, 0.6, 2.4);
    pen.box(hues.gold, -0.56, -0.25, 0.26, 0.05, 0.015);
    pen.box(hues.gold, -0.5, -0.36, 0.16, 0.13, 0.03);
  },
  (pen, shift) => newt(pen, shift, (p) => { // Clean blankets
    const { hues, white } = shift.pond;
    for (let i = 0; i < 4; i++) p.box(nth([hues.red, white, hues.blue, hues.gold], i + shift.k), -0.2, -0.02 - i * 0.08, 0.34, 0.076, 0.03);
  }),
  (pen, { pond, k }) => { // The snail brings what grandmother knitted
    const { hues, look, white, dark } = pond;
    const foot = lerpColor(hues.gold, white, 0.35);
    lily(pen, pond, 0.0, 0.44, 0.96, k);
    pen.blob(foot, [[-0.72, 0.1], [-0.6, -0.2], [-0.44, -0.06], [-0.2, 0.2], [0.56, 0.28], [0.8, 0.38], [-0.44, 0.4], [-0.68, 0.34]]);
    for (const x of [-0.66, -0.54]) {
      pen.line(foot, 0.04, [x, -0.1], [x - 0.04, -0.38]);
      pen.ball(foot, x - 0.04, -0.4, 0.046, 0.046);
      pen.disc(dark, x - 0.05, -0.4, 0.022);
    }
    pen.arc(dark, 0.018, -0.64, 0.06, 0.06, 0.5, 2.4);
    const shell = nth([hues.red, hues.teal, hues.plum], k);
    pen.ball(shell, 0.12, -0.1, 0.46, 0.42);
    pen.curve(light(look, shell, 0.5), 0.05, Array.from({ length: 22 }, (_, i): Dot => polar(0.36 * (1 - i / 24), 2.4 + i * 0.55, 0.12, -0.1)));
    pen.line(hues.gold, 0.06, [-0.5, 0.2], [-0.42, 0.34]);
    for (let i = 0; i < 3; i++) pen.box(nth([white, hues.pink, hues.gold], i), -0.1 + i * 0.02, -0.58 - i * 0.085, 0.42 - i * 0.04, 0.08, 0.03);
  },
];

// ── Who is on duty ─────────

// scheme-mode: semantic
export const frogspawnNursery: PatternGenerator = {
  name: 'frogspawn-nursery',
  displayName: 'Frogspawn Nursery',
  description:
    'The nursery in the pond is full: clear eggs lie side by side, and in each a small tadpole sleeps, reads, turns somersaults or is far too big already. Newts work as nurses, a water beetle comes with a lamp, and the parents are proud.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const eggSize = getParam(options, paramDefs, 'eggSize');
    const tadpoles = getParam(options, paramDefs, 'tadpoles');
    const nursery = getParam(options, paramDefs, 'nursery');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.27, 62);
    const scene = rolls(forkRand(rand), 10);
    const deck = forkRand(rand);
    const eggAt = forkPlaces(rand);
    const helperAt = forkPlaces(rand);
    const weedAt = forkPlaces(rand);
    const shuffle = <T,>(list: readonly T[]): T[] => list.map((item) => ({ item, roll: deck() })).sort((a, b) => a.roll - b.roll).map(({ item }) => item);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const at = (hue: number, level: number) => near(look, hue, level);

    const dim = night ? 0.9 : 1;
    const hues = {
      red: at(8, 0.52 * dim), blue: at(212, 0.44 * dim), gold: at(44, 0.76 * dim), green: at(150, 0.42 * dim), pink: at(345, 0.7 * dim),
      plum: at(285, 0.42 * dim), teal: at(180, 0.52 * dim), orange: at(24, 0.62 * dim), leaf: at(110, 0.6 * dim),
    };
    const white = night ? lerpColor(pale, ink, 0.06) : pale;
    const dark = night ? lerpColor(bg, ink, 0.25) : lerpColor(ink, at(220, 0.12), 0.4);
    const water = night ? toned(look, at(195, 0.3), 0.15) : at(196, single ? 0.24 : 0.3);
    const pond: Pond = { look, hues, white, dark, water, wood: lerpColor(lerpColor(hues.gold, hues.red, 0.45), dark, 0.3) };
    const jellies = [hues.teal, hues.leaf, hues.blue, hues.gold].map((hue, i) => lerpColor(night ? lerpColor(white, water, 0.2) : white, hue, i === 3 ? 0.16 : 0.24));
    const skins: Skin[] = ([
      [hues.leaf, hues.green], [hues.orange, hues.red], [hues.teal, hues.blue], [lerpColor(hues.gold, hues.orange, 0.3), hues.orange], [lerpColor(hues.plum, pale, 0.3), hues.plum], [lerpColor(hues.green, pale, 0.22), hues.teal],
    ] as const).map(([body, fin], i) => {
      const own = single ? lerpColor(ink, pale, 0.3 + i * 0.07) : body;
      return { body: own, belly: lerpColor(own, white, 0.55), fin: lerpColor(fin, white, 0.4) };
    });
    const lives = shuffle(LIVES);
    const helpers = shuffle(HELPERS);
    pen.flat(water, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

        const [ACROSS, DOWN] = [3.7, 2.5];
    const [slideX, slideY] = [(scene[0] - 0.5) * ACROSS, (scene[1] - 0.5) * DOWN];
    interface Duty { x: number; y: number; draw: Helper; shift: Shift; flip: boolean }
    const duties: Duty[] = [];
    for (let row = Math.floor((-halfY - slideY) / DOWN) - 1; (row - 1) * DOWN + slideY < halfY; row++) for (let col = Math.floor((-halfX - slideX) / ACROSS) - 2; (col - 1) * ACROSS + slideX < halfX; col++) {
      const own = rolls(helperAt(row, col), 7);
      if (own[4] > nursery * 1.1) continue;
      const k = col + row * 2 + Math.floor(scene[2] * 5);
      duties.push({
        x: (col + wrapIndex(row, 2) * 0.5) * ACROSS + slideX + (own[2] - 0.5) * 0.4, y: row * DOWN + slideY + (own[3] - 0.5) * 0.3,
        draw: nth(helpers, k), shift: { pond, own, k: col * 2 + row * 3 + Math.floor(scene[3] * 6) }, flip: own[5] < 0.5,
      });
    }

    // ── Eggs press against each other ─────────
    interface Egg { x: number; y: number; r: number; i: number; j: number }
    const pitch = 0.98 * eggSize;
    const lineUp = pitch * 0.87;
    const eggs = new Map<string, Egg>();
    const [ni, nj] = [Math.ceil(halfX / pitch) + 3, Math.ceil(halfY / lineUp) + 3];
    for (let j = -nj; j <= nj; j++) for (let i = -ni; i <= ni; i++) {
      const own = rolls(eggAt(i, j), 3);
      const x = (i + wrapIndex(j, 2) * 0.5 + (own[0] - 0.5) * 0.2 + scene[4]) * pitch;
      const y = j * lineUp + (own[1] - 0.5) * 0.16 * pitch + scene[5] * lineUp;
      if (duties.some((duty) => Math.hypot((duty.x - x) / 1.12, (duty.y - y) / 0.72) < 0.94)) continue;
      eggs.set(`${i},${j}`, { x, y, r: (0.51 + own[2] * 0.1) * pitch, i, j });
    }
    // Weeds wave where there is room
    const weed = (x: number, y: number, tall: number, roll: number) => {
      const color = roll < 0.5 ? hues.green : lerpColor(hues.leaf, water, 0.25);
      const sway = (t: number) => x + Math.sin(t * 5 + roll * 9) * 0.09;
      pen.curve(color, 0.036, Array.from({ length: 9 }, (_, i): Dot => [sway(i / 8), y - (i / 8) * tall]));
      for (let i = 1; i < 9; i++) for (const s of [-1, 1]) {
        const [px, py] = [sway(i / 8), y - (i / 8) * tall];
        pen.limb(color, [[px, py], [px + s * 0.11, py - 0.07], [px + s * 0.17, py - 0.18]], [0.02, 0.034, 0.006], 0);
      }
    };
    for (const { x, y, shift } of duties) for (let i = 0; i < 7; i++) weed(x - 1.2 + i * 0.4 + (shift.own[i % 6] - 0.5) * 0.2, y + 0.95, 1.5 + shift.own[(i + 2) % 6] * 0.5, shift.own[(i + 1) % 6]);

    const near_: Dot[] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1], [2, 0], [-2, 0]];
    for (const { x, y, r, i, j } of eggs.values()) {
      if (Math.abs(x) > halfX + r || Math.abs(y) > halfY + r) continue;
      const own = rolls(eggAt(i, j, 5), 6);
      const walls = near_.flatMap(([di, dj]) => {
        const other = eggs.get(`${i + di},${j + dj}`);
        if (!other) return [];
        const [dx, dy] = [other.x - x, other.y - y];
        const d = Math.hypot(dx, dy);
        return [{ nx: dx / d, ny: dy / d, far: (d * d + r * r - other.r * other.r) / (2 * d) - 0.012 }];
      });
      const N = 72;
      const reach = Array.from({ length: N }, (_, a) => {
        const [cx, cy] = [Math.cos((a / N) * TAU), Math.sin((a / N) * TAU)];
        return walls.reduce((least, { nx, ny, far }) => {
          const facing = cx * nx + cy * ny;
          return facing > 0.05 ? Math.min(least, far / facing) : least;
        }, r);
      });
      // Jelly has no corners
      const shape = reach.map((_, a): Dot => {
        const soft = [-6, -4, -2, 0, 2, 4, 6].reduce((sum, o) => sum + nth(reach, a + o), 0) / 7;
        return polar(Math.min(soft, reach[a] * 0.4 + soft * 0.6), (a / N) * TAU, x, y);
      });
      const jelly = nth(jellies, i + j * 2 + (own[0] < 0.3 ? 1 : 0));
      const trace = (c: Ctx) => {
        for (const point of shape) c.lineTo(...point);
        c.closePath();
      };
      const smaller = (k: number, dy = 0): Dot[] => shape.map(([px, py]): Dot => [x + (px - x) * k, y + (py - y) * k + dy]);
      pen.form(light(look, jelly, 0.6), trace, 0);
      pen.facet(lerpColor(jelly, hues.teal, 0.26), ...smaller(0.94));
      pen.facet(jelly, ...smaller(0.9, -0.012 * pitch));
      pen.disc(light(look, jelly, 0.45), x, y - 0.02, Math.min(...reach) * 0.78);
      const awake = own[1] < 0.12 + tadpoles * 0.86;
      const k = i + j * 5 + Math.floor(scene[6] * 18);
      const skin = nth(skins, i * 2 + j + Math.floor(own[2] * 2));
      const bright = distinct(skin.body, [nth([hues.red, hues.gold, hues.blue, hues.plum], i + j * 3), hues.red, hues.gold], 80);
      const second = distinct(bright, [nth([hues.gold, white, hues.pink, hues.teal], i * 3 + j), white, hues.gold], 80);
      const room = Math.min(...reach) * 2.02;
      pen.at(x, y + 0.01, room, (p) => (awake ? nth(lives, k) : nth(QUIET, k))(p, pond, skin, bright, second), (own[3] - 0.5) * 0.3, own[4] < 0.42);
      // One glint
      const g = Math.min(...reach);
      pen.curve(withAlpha(night ? white : lerpColor(white, pale, 0.5), 0.95), 0.045 * pitch, [polar(g * 0.84, -2.7, x, y), polar(g * 0.86, -2.42, x, y), polar(g * 0.84, -2.14, x, y)]);
      pen.disc(white, ...polar(g * 0.84, -1.9, x, y), 0.02 * pitch);
    }

    for (const { x, y, draw, shift, flip } of duties) {
      if (Math.abs(x) > halfX + 1.6 || Math.abs(y) > halfY + 1.4) continue;
      pen.at(x, y, 0.98, (p) => draw(p, shift), 0, flip);
    }

    // ── Light falls into the pond ─────────
    const wide = 2.1;
    for (let i = Math.floor(-(halfX + halfY) / wide) - 1; i * wide < halfX + halfY; i++) {
      const own = rolls(weedAt(i, 900), 3);
      const x0 = (i + own[0] * 0.6) * wide;
      const w = 0.26 + own[1] * 0.4;
      const lean = 0.42;
      pen.facet(withAlpha(light(look, hues.gold, 0.6), night ? 0.07 : 0.15), [x0 + halfY * lean, -halfY], [x0 + w + halfY * (lean - 0.06), -halfY], [x0 + w - halfY * (lean - 0.06), halfY], [x0 - halfY * lean, halfY]);
    }
    ctx.restore();
  },
};
