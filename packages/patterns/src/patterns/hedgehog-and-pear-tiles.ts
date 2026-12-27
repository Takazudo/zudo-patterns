import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spineDesigns', label: 'Spine Designs', min: 1, max: 7, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'pearDesigns', label: 'Pear Designs', min: 1, max: 6, step: 1, defaultValue: 6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Paint = string | CanvasGradient;
type Trace = (ctx: Ctx) => void;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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
  form(color: Paint, trace: Trace, rim = this.rim, edge?: string) {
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
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim, edge);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
      edge,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim, edge);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim, edge);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim, edge?: string) {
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
    if (rim > 0) paint(edge ?? deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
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
  stroke(color: string, width: number, trace: Trace) {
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
  clip(trace: Trace, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

// ── People, one unit tall, standing on y = 0 ─────────

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

// ── Tones ─────────

/** The colours a scene is painted with: palette colours near a hue, or steps of the single one */
function huesOf(look: Look) {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const tone = (hue: number, level: number, mono: number) => (single ? by(mono) : near(look, hue, level));
  const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
  const brown = single ? by(0.32) : lerpColor(near(look, 24, 0.36), ink, 0.12);
  return {
    white,
    line: lerpColor(ink, tone(20, 0.2, 0.1), 0.25),
    red: tone(4, 0.5, 0.42),
    orange: single ? by(0.66) : lerpColor(near(look, 8, 0.54), near(look, 46, 0.72), 0.5),
    gold: tone(44, 0.7, 0.78),
    green: tone(152, 0.42, 0.36),
    leaf: tone(130, 0.54, 0.54),
    blue: tone(212, 0.4, 0.28),
    sky: lerpColor(tone(205, 0.72, 0.84), white, single ? 0 : 0.2),
    plum: tone(310, 0.42, 0.48),
    rose: tone(352, 0.7, 0.72),
    brown,
    sand: lerpColor(tone(38, 0.8, 0.88), white, single ? 0 : 0.3),
    grey: by(0.56),
    dark: lerpColor(ink, brown, 0.22),
  };
}
type Hues = ReturnType<typeof huesOf>;

// ── Small animals ─────────

/** The places of a row that can show: a thing at `i * step + shift` reaches `before` to the one side and `after` to the other */
function places(half: number, step: number, shift: number, before = step, after = before): number[] {
  const first = Math.ceil((-half - after - shift) / step);
  const count = Math.floor((half + before - shift) / step) - first + 1;
  return Array.from({ length: Math.max(0, count) }, (_, i) => first + i);
}
/** The entry at an index that can be negative or too large */
const ring = <T,>(list: readonly T[], index: number): T => list[wrap(Math.floor(index), list.length)];

// ── The two tiles ─────────
// Pears stand in upright columns, one unit apart, with a hedgehog between each two of them. Three
// lines make every edge: the outline of the pear, the spines of a hedgehog, which are the floor of
// the one above, and the short line from a stem to the next pear, where two hedgehogs touch.

const HIGH = 0.76;
const TOP = -0.32;
const LOW = 0.32;
/** Half of a pear, from the stem down */
const HALF: readonly Dot[] = [[0, TOP], [0.075, -0.3], [0.11, -0.215], [0.13, -0.12], [0.19, -0.02], [0.245, 0.09], [0.24, 0.21], [0.16, 0.295], [0, LOW]];
const pearLine: Trace = (c) => {
  const right = sampleLimb(HALF, [0], 5).map(([x, y]): Dot => [x, y]);
  for (const [x, y] of right) c.lineTo(x, y);
  for (const [x, y] of [...right].reverse()) c.lineTo(-x, y);
  c.closePath();
};
/** Spines from the pear on the left to the one on the right, for the hedgehog with its middle at x = 0 */
const FOOT: Dot = [0.258, 0.1];
const SPINES: Dot[] = Array.from({ length: 15 }, (_, i): Dot => {
  const t = i / 14;
  const x = mix(-FOOT[0], FOOT[0], t);
  const dome = FOOT[1] - 0.2 * Math.sin(Math.PI * t) ** 0.8;
  return [x, dome + (i % 2 ? -0.035 : 0.022) * (i === 0 || i === 14 ? 0 : 1)];
});
/** The whole place of a hedgehog; the pears are laid over its sides */
const spiny: Trace = (c) => {
  for (const [x, y] of SPINES) c.lineTo(x, y - HIGH);
  c.lineTo(0.5, 0.2 - HIGH);
  c.lineTo(0.5, LOW);
  c.lineTo(FOOT[0], FOOT[1]);
  for (const [x, y] of [...SPINES].reverse()) c.lineTo(x, y);
  c.lineTo(-0.5, LOW);
  c.lineTo(-0.5, 0.2 - HIGH);
  c.closePath();
};

// ── Hedgehogs ─────────

interface Prickle {
  coat: string;
  mark: string;
  extra: string;
  skin: string;
  design: number;
  /** Looks to the left, to us or to the right */
  side: -1 | 0 | 1;
  mood: Mood;
}
function hedgehog(pen: Pen, hues: Hues, h: Prickle) {
  const { line, white, rose } = hues;
  const { coat, mark, extra, skin, design, side } = h;
  // The middle of all spines
  const [ox, oy] = [side * 0.05, -0.32];
  pen.form(coat, spiny, 0);
  pen.clip(spiny, () => {
    const ringOf = (r: number, high: number, teeth: number): Dot[] => Array.from({ length: teeth * 2 }, (_, i) => polar(r + (i % 2 ? high : -high), (i / teeth) * Math.PI, ox, oy));
    if (design === 0) for (const [k, r] of [0.62, 0.51, 0.4, 0.3].entries()) pen.poly(k % 2 ? coat : mark, ringOf(r, 0.035, 18 - k * 2), 0);
    else if (design === 1) for (const [k, r] of [0.6, 0.47, 0.35].entries()) {
      pen.poly(k % 2 ? extra : mark, ringOf(r, 0.03, 16 - k), 0);
      pen.poly(coat, ringOf(r - 0.055, 0.03, 16 - k), 0);
    } else if (design === 2) for (let i = 0; i < 26; i++) {
      // Long single spines
      const angle = (i / 26) * TAU;
      pen.facet(i % 2 ? extra : mark, polar(0.2, angle - 0.075, ox, oy), polar(i % 2 ? 0.52 : 0.62, angle, ox, oy), polar(0.2, angle + 0.075, ox, oy));
    } else if (design === 3) for (let k = 0; k < 4; k++) for (let i = 0; i < 18; i++) {
      const angle = ((i + (k % 2) * 0.5) / 18) * TAU;
      const r = 0.27 + k * 0.095;
      const w = 0.032 / r;
      pen.facet(k % 2 ? extra : mark, polar(r, angle - w, ox, oy), polar(r + 0.075, angle, ox, oy), polar(r, angle + w, ox, oy));
    } else if (design === 4) for (const [k, r] of [0.64, 0.56, 0.48, 0.4, 0.32, 0.24].entries()) pen.ball([mark, coat, extra][k % 3], ox, oy, r, r, 0, 0);
    else if (design === 5) for (let i = 0; i < 18; i++) {
      const angle = (i / 18) * TAU;
      if (i % 2) pen.facet(mark, [ox, oy], polar(0.9, angle - 0.175, ox, oy), polar(0.9, angle + 0.175, ox, oy));
      pen.disc(i % 2 ? coat : extra, ...polar(0.43, angle, ox, oy), 0.03);
    } else {
      pen.poly(mark, ringOf(0.45, 0.075, 12), 0);
      pen.poly(extra, ringOf(0.32, 0.055, 12), 0);
      for (let i = 0; i < 12; i++) pen.disc(extra, ...polar(0.53, ((i + 0.5) / 12) * TAU * 1 + 0.13, ox, oy), 0.022);
    }
    // Feet stand on the spines of the one below
    for (const s of [-1, 1]) {
      pen.ball(skin, s * 0.17, 0.0, 0.075, 0.05, s * 0.5, 0.012, line);
      for (const t of [-0.03, 0.01]) pen.line(line, 0.01, [s * 0.18 + t, 0.0], [s * 0.18 + t + s * 0.008, 0.034]);
    }
    // Belly and face are one pale heart
    pen.blob(skin, [[ox, -0.4], [ox + 0.1, -0.47], [ox + 0.19, -0.38], [ox + 0.18, -0.26], [0.16, -0.14], [0.08, -0.06], [-0.08, -0.06], [-0.16, -0.14], [ox - 0.18, -0.26], [ox - 0.19, -0.38], [ox - 0.1, -0.47]], 0.016, line);
    pen.blob(lerpColor(skin, white, 0.55), [[0, -0.215], [0.1, -0.19], [0.1, -0.11], [0, -0.075], [-0.1, -0.11], [-0.1, -0.19]], 0);
    for (const s of [-1, 1]) {
      // Paws on the fruit
      pen.limb(skin, [[s * 0.13, -0.2], [s * 0.24, -0.17], [s * 0.29, -0.22]], [0.04, 0.036, 0.04], 0.013, line);
    }
    const lid = distinct(skin, [line, white], 95);
    const turn = side * 0.05;
    for (const s of [-1, 1]) {
      const [x, y] = [ox + turn + s * 0.08, -0.35];
      if (h.mood === 'shut' || h.mood === 'laugh') pen.arc(lid, 0.016, x, y + 0.01, 0.026, Math.PI + 0.2, TAU - 0.2);
      else if (h.mood === 'sleep') pen.arc(lid, 0.016, x, y - 0.01, 0.026, 0.2, Math.PI - 0.2);
      else {
        pen.disc(white, x, y, 0.032, 0.036);
        pen.disc(line, x + side * 0.01, y + 0.003, 0.021, 0.024);
        pen.disc(white, x + side * 0.01 - 0.006, y - 0.006, 0.007);
      }
      pen.disc(rose, ox + turn * 0.6 + s * 0.125, -0.29, 0.024, 0.016);
    }
    // The snout
    pen.ball(lerpColor(skin, white, 0.35), ox + turn * 1.1, -0.28, 0.05, 0.036, 0, 0);
    pen.ball(line, ox + turn * 1.3, -0.3, 0.028, 0.022, 0, 0);
    if (h.mood === 'open') pen.disc(line, ox + turn * 1.1, -0.25, 0.016, 0.02);
    else pen.arc(lid, 0.014, ox + turn * 1.1, -0.272, 0.028, 0.2, Math.PI - 0.2);
  });
}

// ── Pears ─────────

interface Fruit {
  tone: string;
  mark: string;
  leaf: string;
  design: number;
  /** 0 calm, 1 giggles, 2 has been pricked, 3 has a worm */
  state: number;
}
function pear(pen: Pen, hues: Hues, f: Fruit) {
  const { line, white, rose, leaf, gold } = hues;
  const { tone, mark } = f;
  pen.form(tone, pearLine, 0);
  pen.clip(pearLine, () => {
    pen.limb(lerpColor(tone, line, 0.14), [[0.3, -0.1], [0.25, 0.12], [0.14, 0.32]], [0.06, 0.07, 0.05], 0);
    if (f.design === 1) for (const [x, y] of [[-0.14, 0.02], [0.13, 0.0], [-0.05, 0.24], [0.1, 0.25], [-0.18, 0.18], [0.19, 0.14], [0.02, -0.16]]) pen.disc(mark, x, y, 0.016);
    else if (f.design === 2) for (const y of [0.2, 0.265]) pen.flat(mark, -0.3, y, 0.6, 0.032);
    else if (f.design === 3) pen.poly(mark, [[-0.3, 0.4], [-0.3, 0.2], [-0.22, 0.25], [-0.15, 0.19], [-0.07, 0.25], [0, 0.19], [0.07, 0.25], [0.15, 0.19], [0.22, 0.25], [0.3, 0.2], [0.3, 0.4]], 0);
    else if (f.design === 4) for (const x of [-0.21, -0.13, 0.13, 0.21]) pen.limb(mark, [[x * 0.3, -0.24], [x * 0.8, -0.05], [x, 0.14], [x * 0.7, 0.32]], [0.008, 0.014, 0.018, 0.008], 0);
    else if (f.design === 5) pen.blob(mark, [[-0.3, 0.02], [-0.16, 0.05], [-0.1, 0.18], [0, 0.23], [0.1, 0.18], [0.16, 0.05], [0.3, 0.02], [0.3, 0.4], [-0.3, 0.4]], 0);
    pen.limb(lerpColor(tone, white, 0.6), [[-0.165, 0.15], [-0.155, 0.03], [-0.085, -0.1]], [0.012, 0.022, 0.009], 0);
    // Leaves lie on the shoulders
    for (const s of [-1, 1]) {
      pen.blob(f.leaf, [[0, -0.3], [s * 0.05, -0.27], [s * 0.115, -0.19], [s * 0.09, -0.155], [s * 0.03, -0.2]], 0.012, line);
      pen.line(lerpColor(f.leaf, line, 0.5), 0.008, [s * 0.02, -0.265], [s * 0.085, -0.185]);
    }
    const lid = distinct(tone, [line, white], 95);
    for (const s of [-1, 1]) {
      if (f.state === 1) pen.line(lid, 0.016, [s * 0.09, 0.045], [s * 0.045, 0.062], [s * 0.09, 0.08]);
      else {
        pen.disc(white, s * 0.06, 0.055, 0.03, 0.034);
        pen.disc(line, s * 0.06 + (f.state === 2 ? 0.012 : f.state === 3 ? 0.008 : 0), 0.055 + (f.state === 3 ? 0.012 : 0), 0.018, 0.021);
      }
      pen.disc(lerpColor(tone, rose, 0.7), s * 0.115, 0.105, 0.026, 0.018);
    }
    if (f.state === 1) {
      pen.ball(line, 0, 0.125, 0.045, 0.042, 0, 0);
      pen.flat(tone, -0.06, 0.07, 0.12, 0.045);
      pen.disc(rose, 0, 0.15, 0.024, 0.013);
    } else if (f.state === 2) pen.disc(line, 0, 0.13, 0.018, 0.022);
    else pen.arc(lid, 0.015, 0, 0.105, 0.032, 0.2, Math.PI - 0.2);
    if (f.state === 3) {
      const worm = distinct(tone, [leaf, gold, white], 80);
      pen.disc(line, -0.12, 0.235, 0.05, 0.034);
      pen.limb(worm, [[-0.12, 0.24], [-0.125, 0.18], [-0.165, 0.15], [-0.2, 0.17]], [0.022, 0.022, 0.024, 0.028], 0.01, line);
      for (const [a, b] of [[-0.145, 0.205], [-0.12, 0.155]]) pen.line(lerpColor(worm, line, 0.4), 0.008, [a, b], [a + 0.042, b + 0.004]);
      for (const a of [-0.212, -0.194]) pen.disc(line, a, 0.163, 0.007);
    }
  });
}

// scheme-mode: semantic — foregrounds for spines and pears, the darkest tone for the one line between them
export const hedgehogAndPearTiles: PatternGenerator = {
  name: 'hedgehog-and-pear-tiles',
  displayName: 'Hedgehog and Pear Tiles',
  description:
    'The hedgehogs fit the pears so well that they lean on them without a prick. One spine is in the wrong fruit, a pear giggles, and a worm looks for the neutral corner.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const spineDesigns = Math.round(getParam(options, paramDefs, 'spineDesigns'));
    const pearDesigns = Math.round(getParam(options, paramDefs, 'pearDesigns'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const hues = huesOf(look);
    const { white, line, red, orange, gold, green, leaf, blue, sky, plum, rose, brown, sand } = hues;
    const by = (level: number) => lerpColor(ink, pale, level);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4*tileSize, 76);
    const first = rolls(forkRand(rand), 8);
    const cellAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const coats = single ? [0.3, 0.16, 0.42].map(by) : [brown, lerpColor(blue, ink, 0.35), lerpColor(plum, ink, 0.3), lerpColor(green, ink, 0.35), lerpColor(red, ink, 0.4), lerpColor(brown, orange, 0.4)];
    const marks = single ? [0.66, 0.9, 0.54].map(by) : [sand, orange, lerpColor(rose, white, 0.2), gold, lerpColor(sky, white, 0.2), white];
    const pears = single ? [1, 0.82, 0.92, 0.72].map(by) : [gold, lerpColor(leaf, gold, 0.5), leaf, lerpColor(red, orange, 0.45), lerpColor(sand, white, 0.35), lerpColor(orange, gold, 0.35), lerpColor(rose, white, 0.15)];
    const skin = single ? by(0.86) : lerpColor(sand, orange, 0.14);

    const lean = (first[1] - 0.5) * 0.3;
    ctx.rotate(lean);
    const [cos, sin] = [Math.cos(lean), Math.sin(lean)];
    const [reachX, reachY] = [halfX * cos + halfY * Math.abs(sin), halfY * cos + halfX * Math.abs(sin)];
    const [offX, offY] = [first[2] - 0.5, (first[3] - 0.5) * HIGH];
    const tiles = places(reachX, 1, offX, 0.6, 1.1).flatMap((i) => places(reachY, HIGH, offY, 1.15, 0.5).map((j) => ({ i, j, x: i + offX, y: j * HIGH + offY })))
      .filter(({ x, y }) => Math.abs(x * cos - y * sin) < halfX + 1.05 && Math.abs(x * sin + y * cos) < halfY + 1.05);
    for (const { i, j, x, y } of tiles) {
      const own = rolls(cellAt(j, i), 5);
      const coat = ring(coats, i * 2 + j * 3 + first[4] * 6);
      const mark = distinct(coat, [ring(marks, i + j * 2 + own[0] * 3), ...marks, pale], 95);
      pen.at(x, y, 1, (p) => hedgehog(p, hues, {
        coat,
        mark,
        extra: distinct(mark, [ring(marks, i * 3 + j + own[1] * 4), ...marks, lerpColor(coat, white, 0.4)].filter((tone) => distinct(coat, [tone, mark], 60) === tone), 60),
        skin,
        design: wrap(i * 3 + j * 2 + Math.floor(first[5] * 7), spineDesigns) + (spineDesigns < 7 ? Math.floor(first[5] * (8 - spineDesigns)) : 0),
        side: pick([-1, 0, 1] as const, own[2]),
        mood: pick(['smile', 'shut', 'smile', 'open', 'sleep', 'laugh'] as const, own[3]),
      }));
    }
    for (const { i, j, x, y } of tiles) {
      const own = rolls(cellAt(j, i, 1), 3);
      const tone = ring(pears, i * 3 + j * 2 + own[0] * 2 + first[6] * 7);
      const state = pick([0, 1, 0, 2, 3, 1], wrap(i * 2 + j * 3 + Math.floor(first[7] * 6), 6) / 6 + 0.01);
      const spine = ring(marks, i + j);
      pen.at(x + 0.5, y, 1, (p) => {
        pear(p, hues, {
          tone,
          mark: lerpColor(tone, distinct(tone, [ring([red, green, white], i + j), white, line], 60), single ? 0.35 : 0.5),
          leaf: distinct(tone, [single ? by(0.4) : green, lerpColor(leaf, white, 0.35), ink], 60),
          design: wrap(i + j * 2 + Math.floor(own[1] * 6), pearDesigns) + (pearDesigns < 6 ? Math.floor(first[6] * (7 - pearDesigns)) : 0),
          state,
        });
        // The spine that went into the wrong fruit
        if (state === 2) p.poly(distinct(tone, [spine, line], 70), [[-0.215, 0.15], [-0.1, 0.19], [-0.225, 0.205]], 0.01, line);
      });
    }
    // One line for all, over everything
    for (const { x, y } of tiles) pen.at(x, y, 1, (p) => {
      p.stroke(line, 0.03, (c) => {
        for (const point of SPINES) c.lineTo(...point);
      });
      p.stroke(line, 0.036, (c) => {
        c.moveTo(0.5, LOW);
        c.quadraticCurveTo(0.525, (LOW + TOP + HIGH) / 2, 0.5, TOP + HIGH);
      });
      p.at(0.5, 0, 1, (q) => q.stroke(line, 0.03, pearLine));
    });
    ctx.restore();
  },
};
