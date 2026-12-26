import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'insectSize', label: 'Insect Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'legWork', label: 'Leg Work (stiff to dancing)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'meeting', label: 'Meeting', min: 0.6, max: 1.25, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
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
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';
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
/** Bold ornament over an area, for cloth, shells and tiles. Clip first. */
function ornament(pen: Pen, kind: number, color: string, second: string, [x0, y0, x1, y1]: readonly [number, number, number, number], step: number) {
  const gap = Math.max(step, 3.2 / pen.pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / gap), Math.ceil((y1 - y0) / gap)];
  const way = wrap(kind, 8);
  if (way === 0) for (let i = 0; i <= rows; i++) pen.flat(i % 4 === 2 ? second : color, x0, y0 + i * gap, x1 - x0, gap * 0.45);
  else if (way === 1) for (let i = 0; i <= cols; i++) pen.flat(i % 4 === 2 ? second : color, x0 + i * gap, y0, gap * 0.45, y1 - y0);
  else if (way === 3) for (let j = 0; j <= rows; j++) pen.stroke(j % 2 ? color : second, gap * 0.3, (c) => {
    for (let i = 0; i <= cols * 2; i++) c.lineTo(x0 + i * gap * 0.5, y0 + (j + (i % 2 ? 0 : 0.5)) * gap);
  });
  else for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
    const [x, y] = [x0 + (i + (j % 2 ? 0.5 : 0)) * gap, y0 + (j + 0.3) * gap];
    const tone = (i + j) % 3 ? color : second;
    if (way === 2) pen.disc(tone, x, y, gap * 0.27);
    else if (way === 4) { if ((i + j) % 2) pen.flat(color, x0 + i * gap, y0 + j * gap, gap, gap); }
    else if (way === 5) pen.facet(tone, [x, y - gap * 0.42], [x + gap * 0.32, y], [x, y + gap * 0.42], [x - gap * 0.32, y]);
    else if (way === 6) {
      for (let k = 0; k < 5; k++) pen.disc(color, ...polar(gap * 0.22, (k / 5) * TAU - 1.57, x, y), gap * 0.13);
      pen.disc(second, x, y, gap * 0.11);
    } else {
      pen.arc(color, gap * 0.13, x, y, gap * 0.42, 0, Math.PI);
      pen.arc(second, gap * 0.1, x, y, gap * 0.18, 0, Math.PI);
    }
  }
}

interface Star {
  look: Look;
  ground: string;
  body: string;
  mark: string;
  shoe: string;
  tones: readonly string[];
  own: readonly number[];
  /** Six, or eight for the spider */
  legs: number;
  bend: number;
  mood: Mood;
}
/** The end of leg `i` and the direction it points to */
function legEnd({ legs, bend, own }: Star, i: number): { knee: Dot; foot: Dot; angle: number } {
  const straight = (i / legs) * TAU - Math.PI / 2 + (legs === 8 ? TAU / 16 : 0);
  const swing = Math.sin(own[0] * 20 + i * 2.6) * bend;
  const angle = straight + swing * 0.27;
  return { knee: polar(0.56, straight - swing * 0.16), foot: polar(1 - Math.abs(swing) * 0.06, angle), angle: angle + swing * 0.5 };
}
/** The bold star: strokes that cross in the middle */
function star(pen: Pen, me: Star, wide = 0.165, dress?: (pen: Pen, i: number) => void, bare = false) {
  for (let i = 0; i < me.legs; i++) {
    const { knee, foot, angle } = legEnd(me, i);
    pen.limb(me.body, [[0, 0], knee, foot], [wide, wide * 0.94, wide * 0.88], 0);
    if (dress) pen.at(...foot, 1, (p) => dress(p, i), angle);
    else if (!bare) pen.at(...foot, 1, (p) => shoe(p, me.shoe, wide), angle);
  }
}
/** A shoe or a sock on the end of a leg that points to the right */
function shoe(pen: Pen, color: string, wide: number) {
  pen.form(color, (c) => c.roundRect(-0.12, -wide * 1.06, 0.12 + wide * 1.05, wide * 2.12, [wide * 0.3, wide * 1.05, wide * 1.05, wide * 0.3]), 0);
}
function sock(pen: Pen, color: string, second: string, kind: number, wide: number) {
  const trace = (c: Ctx) => c.roundRect(-0.34, -wide * 1.06, 0.34 + wide * 1.05, wide * 2.12, [0.03, wide * 1.05, wide * 1.05, 0.03]);
  pen.form(color, trace, 0);
  pen.clip(trace, () => {
    if (kind % 4 === 0) for (const x of [-0.27, -0.12, 0.03]) pen.flat(second, x, -0.4, 0.07, 0.8);
    else if (kind % 4 === 1) for (const [x, y] of [[-0.22, -0.09], [-0.1, 0.08], [0.02, -0.07], [-0.26, 0.1], [0.12, 0.06]]) pen.disc(second, x, y, 0.045);
    else if (kind % 4 === 2) {
      pen.disc(second, 0.16, 0, 0.14, 0.4);
      pen.flat(second, -0.34, -0.4, 0.09, 0.8);
    } else pen.stroke(second, 0.06, (c) => {
      for (let i = 0; i < 6; i++) c.lineTo(i % 2 ? -0.16 : -0.04, -0.24 + i * 0.1);
    });
  });
}
function face(pen: Pen, me: Star, r = 0.36, wanted = me.body) {
  const { look } = pen;
  // A dark insect gets a light face, so that its eyes are never white
  const color = lightness(wanted) < 6 ? toned(look, wanted, 0.86) : wanted;
  const line = distinct(color, [look.ink, look.pale], 95);
  const shine = distinct(line, [look.pale, look.ink], 95);
  if (color !== me.body) pen.disc(color, 0, 0, r);
  const { mood } = me;
  for (const s of [-1, 1]) {
    const [x, y] = [s * r * 0.4, -r * 0.1];
    if (mood === 'sleep' || mood === 'laugh' || mood === 'shut') pen.arc(line, r * 0.14, x, mood === 'sleep' ? y - r * 0.05 : y + r * 0.1, r * 0.19, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else {
      pen.disc(line, x, y, r * 0.18, r * 0.23);
      pen.disc(shine, x - r * 0.05, y - r * 0.08, r * 0.065);
    }
    if (pen.pixel > 30) pen.disc(withAlpha(near(look, 5, 0.58), 0.55), s * r * 0.72, r * 0.26, r * 0.17, r * 0.11);
  }
  if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(-r * 0.32, r * 0.3);
    c.quadraticCurveTo(0, r * 0.38, r * 0.32, r * 0.3);
    c.bezierCurveTo(r * 0.24, r * 0.86, -r * 0.24, r * 0.86, -r * 0.32, r * 0.3);
  }, 0);
  else if (mood === 'open') pen.disc(line, 0, r * 0.44, r * 0.13, r * 0.18);
  else if (mood === 'puff' || mood === 'sleep') pen.line(line, r * 0.11, [-r * 0.14, r * 0.4], [r * 0.14, r * 0.4]);
  else pen.arc(line, r * 0.11, 0, r * 0.14, r * 0.32, 0.2 * Math.PI, 0.8 * Math.PI);
}
/** Two feelers between the upper legs */
function feelers(pen: Pen, color: string) {
  for (const s of [-1, 1]) {
    pen.curve(color, 0.055, [[s * 0.12, -0.25], [s * 0.2, -0.48], [s * 0.38, -0.6]]);
    pen.disc(color, s * 0.38, -0.6, 0.07);
  }
}
const hold = (pen: Pen, me: Star, i: number, draw: (pen: Pen) => void) => pen.at(...legEnd(me, i).foot, 1, draw);
/** Every kind draws one insect whose legs are one unit long */
type Kind6 = (pen: Pen, me: Star) => void;
const KINDS6: readonly Kind6[] = [
  (pen, me) => { // Carries a lamp
    star(pen, me);
    face(pen, me);
    hold(pen, me, 1, (p) => {
      const glow = near(me.look, 48, 0.82);
      p.disc(withAlpha(glow, 0.28), 0.12, 0.42, 0.52);
      p.disc(withAlpha(glow, 0.35), 0.12, 0.42, 0.36);
      p.arc(me.mark, 0.05, 0.12, 0.14, 0.12, Math.PI, TAU);
      p.flat(me.mark, -0.05, 0.14, 0.34, 0.09, 0.03);
      p.flat(glow, -0.02, 0.23, 0.28, 0.34, 0.03);
      p.flat(me.mark, 0.095, 0.23, 0.05, 0.34);
      p.flat(me.mark, -0.05, 0.57, 0.34, 0.08, 0.03);
    });
  },
  (pen, me) => { // Odd socks on all feet
    star(pen, me, 0.165, (p, i) => sock(p, me.tones[i % me.tones.length], distinct(me.tones[i % me.tones.length], [me.look.pale, me.look.ink], 80), i, 0.165));
    face(pen, me);
  },
  (pen, me) => { // The spider with two too many
    const spider = { ...me, legs: 8 };
    star(pen, spider, 0.13);
    pen.disc(me.body, 0, 0, 0.42);
    face(pen, me, 0.38);
    pen.flat(me.mark, -0.4, -0.44, 0.8, 0.09, 0.04);
    pen.flat(me.mark, -0.24, -0.76, 0.48, 0.36, 0.05);
  },
  (pen, me) => { // Dots
    for (const s of [-1, 1]) pen.form(me.body, (c) => c.arc(s * 0.04, 0.02, 0.56, s < 0 ? Math.PI / 2 : -Math.PI / 2, s < 0 ? Math.PI * 1.5 : Math.PI / 2), 0);
    star(pen, me, 0.16);
    for (const [x, y] of [[-0.42, 0.1], [0.42, 0.1], [-0.24, 0.42], [0.24, 0.42], [-0.34, -0.26], [0.34, -0.26]]) pen.disc(me.mark, x, y, 0.09);
    face(pen, me, 0.33, light(me.look, me.body, 0.55));
    feelers(pen, me.mark);
  },
  (pen, me) => { // Stripes and wings
    for (const s of [-1, 1]) {
      pen.disc(lerpColor(me.ground, me.look.pale, 0.6), s * 0.62, -0.3, 0.44, 0.24, s * -0.5);
      pen.disc(lerpColor(me.ground, me.look.pale, 0.42), s * 0.58, 0.12, 0.32, 0.17, s * 0.35);
    }
    star(pen, me, 0.17);
    const trace = (c: Ctx) => c.ellipse(0, 0.12, 0.4, 0.55, 0, 0, TAU);
    pen.form(me.body, trace, 0);
    pen.clip(trace, () => {
      for (const y of [0.24, 0.46]) pen.flat(me.mark, -0.5, y, 1, 0.12);
    });
    pen.at(0, -0.12, 1, (p) => face(p, me, 0.34));
    feelers(pen, me.mark);
  },
  (pen, me) => { // In evening dress
    star(pen, me, 0.165, (p) => {
      shoe(p, me.look.ink, 0.165);
      p.flat(me.look.pale, -0.2, -0.2, 0.09, 0.4);
    });
    face(pen, me);
    pen.flat(me.look.ink, -0.42, -0.42, 0.84, 0.1, 0.04);
    pen.flat(me.look.ink, -0.27, -0.88, 0.54, 0.48, 0.04);
    pen.flat(me.mark, -0.27, -0.55, 0.54, 0.1);
    for (const s of [-1, 1]) pen.facet(me.mark, [0, 0.42], [s * 0.2, 0.31], [s * 0.2, 0.53]);
  },
  (pen, me) => { // Fluffy
    for (let i = 0; i < me.legs; i++) {
      const { knee, foot } = legEnd(me, i);
      for (const [x, y, w] of sampleLimb([[0, 0], knee, foot], [0.24, 0.22, 0.18], 4)) pen.poly(me.body, Array.from({ length: 14 }, (_, k): Dot => polar(k % 2 ? w * 0.86 : w * 1.3, (k / 14) * TAU, x, y)), 0);
      pen.disc(me.shoe, ...foot, 0.12);
    }
    face(pen, me, 0.38);
  },
  (pen, me) => { // Sleeps under a blanket
    star(pen, { ...me, bend: 0 });
    face(pen, { ...me, mood: 'sleep' });
    const cloth: Dot[] = [[-1, 0.3], [-0.5, 0.36], [0, 0.3], [0.5, 0.36], [1, 0.3], [1.04, 1.05], [0.5, 0.98], [0, 1.06], [-0.5, 0.98], [-1.04, 1.05]];
    pen.blob(me.mark, cloth, 0);
    pen.clip((c) => traceSmooth(c, cloth), () => ornament(pen, 4, me.tones[0], me.tones[0], [-1.2, 0.2, 1.2, 1.2], 0.2));
    for (const [x, y, r] of [[0.42, -0.42, 0.05], [0.56, -0.6, 0.075], [0.74, -0.82, 0.1]]) pen.arc(me.look.pale, 0.04, x, y, r, 0, TAU);
  },
  (pen, me) => { // Blows the horn
    star(pen, me);
    face(pen, { ...me, mood: 'open' });
    pen.at(0.02, 0.17, 1, (p) => {
      const brass = distinct(me.body, [near(me.look, 45, 0.7), me.look.pale, me.look.ink], 80);
      p.limb(brass, [[0.06, 0], [0.7, 0]], [0.045, 0.06], 0);
      p.form(brass, (c) => {
        c.moveTo(0.62, -0.06);
        c.quadraticCurveTo(0.86, -0.08, 0.98, -0.32);
        c.lineTo(0.98, 0.32);
        c.quadraticCurveTo(0.86, 0.08, 0.62, 0.06);
      }, 0);
      p.disc(deep(me.look, brass, 0.45), 0.98, 0, 0.08, 0.32);
    }, 0.32);
  },
  (pen, me) => { // On roller skates
    star(pen, me, 0.17, (p) => {
      shoe(p, me.shoe, 0.17);
      for (const y of [-0.11, 0.11]) {
        p.disc(me.look.ink, 0.27, y, 0.085);
        p.disc(me.look.pale, 0.27, y, 0.032);
      }
    });
    face(pen, { ...me, mood: 'laugh' });
    pen.form(me.mark, (c) => {
      c.moveTo(-0.37, -0.16);
      c.bezierCurveTo(-0.38, -0.62, 0.38, -0.62, 0.37, -0.16);
      c.quadraticCurveTo(0, -0.34, -0.37, -0.16);
    }, 0);
  },
  (pen, me) => { // With an umbrella
    star(pen, me);
    face(pen, me);
    hold(pen, me, 0, (p) => {
      p.line(me.mark, 0.06, [0, 0.12], [0, -0.44]);
      for (let i = 0; i < 6; i++) p.form(i % 2 ? me.look.pale : me.tones[1], (c) => {
        const [a, b] = [-0.6 + i * 0.2, -0.4 + i * 0.2];
        c.moveTo(0, -0.62);
        c.quadraticCurveTo(a * 1.1, -0.56, a, -0.2);
        c.quadraticCurveTo((a + b) / 2, -0.3, b, -0.2);
        c.quadraticCurveTo(b * 1.1, -0.56, 0, -0.62);
      }, 0);
    });
  },
  (pen, me) => { // Waves all its gloves
    star(pen, me, 0.17, (p) => {
      p.flat(me.mark, -0.16, -0.2, 0.09, 0.4, 0.02);
      p.disc(me.look.pale, 0.08, 0, 0.2);
      for (const k of [-0.55, 0, 0.55]) p.limb(me.look.pale, [[0.08, 0], polar(0.32, k, 0.08, 0)], [0.07, 0.06], 0);
      p.limb(me.look.pale, [[0.02, 0], [0.0, 0.26]], [0.07, 0.055], 0);
    });
    face(pen, { ...me, mood: 'laugh' });
    feelers(pen, me.body);
  },
  (pen, me) => { // Painted half and half, with spectacles
    star(pen, me);
    pen.clip((c) => c.rect(-1.6, -1.6, 1.6, 3.2), () => star(pen, { ...me, body: me.tones[0], shoe: me.mark }));
    pen.disc(light(me.look, me.body, 0.6), 0, 0, 0.36);
    face(pen, me, 0.35, light(me.look, me.body, 0.6));
    for (const s of [-1, 1]) pen.arc(me.mark, 0.05, s * 0.15, -0.035, 0.13, 0, TAU);
  },
  (pen, me) => { // With a child on its head
    star(pen, me);
    face(pen, me);
    pen.at(0, -0.78, 0.42, (p) => {
      const child = { ...me, body: me.tones[0], shoe: me.mark, mood: 'laugh' as const, own: [me.own[0] + 0.3, ...me.own] };
      star(p, child, 0.22);
      face(p, child, 0.42);
    });
  },
  (pen, me) => { // Shows a card with nothing on it
    star(pen, me);
    face(pen, me);
    for (const i of [5, 1]) hold(pen, me, i, () => undefined);
    pen.flat(me.look.pale, -0.6, -1.12, 1.2, 0.5, 0.06);
    pen.flat(me.tones[0], -0.52, -1.04, 1.04, 0.05, 0.02);
    for (const [x, k] of [[-0.34, 0], [0, 1], [0.34, 2]]) for (let i = 0; i < 3; i++) pen.line(me.tones[k % me.tones.length], 0.06, polar(0.11, (i / 3) * Math.PI + 0.5, x, -0.8), polar(-0.11, (i / 3) * Math.PI + 0.5, x, -0.8));
  },
  (pen, me) => { // Knits a scarf that is long enough for all
    pen.limb(me.mark, [[-0.3, 0.42], [0, 0.5], [0.3, 0.42], [0.55, 0.6], [0.5, 1], [0.8, 1.25]], [0.1, 0.11, 0.1, 0.11, 0.11, 0.11], 0);
    star(pen, me);
    pen.limb(me.mark, [[-0.36, 0.3], [0, 0.44], [0.36, 0.3]], [0.09, 0.11, 0.09], 0);
    face(pen, me, 0.34);
    for (const [a, b] of [[[-0.7, -0.2], [-0.2, 0.02]], [[0.7, -0.2], [0.2, 0.02]]] as const) pen.line(me.look.pale, 0.03, a as Dot, b as Dot);
  },
];
// scheme-mode: semantic
export const asteriskInsects: PatternGenerator = {
  name: 'asterisk-insects',
  displayName: 'Asterisk Insects',
  description: 'Look closely at the little stars: they are insects with six legs who leave their strict rows to meet. One carries a lamp, one has odd socks on all feet, and a spider with two legs too many is let in anyway.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const look = lookOf(bg, fgColors);
    const size = getParam(options, paramDefs, 'insectSize');
    const work = getParam(options, paramDefs, 'legWork');
    const meeting = getParam(options, paramDefs, 'meeting');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 66);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, KINDS6.length);
    const [shiftX, shiftY, tint] = rolls(forkRand(rand), 3);

    const strong = pick(look.brights, tint);
    const ground = look.night ? lerpColor(strong, look.ink, 0.66) : lerpColor(strong, look.pale, look.single ? 0.72 : 0.6);
    const other = pick(withoutColor(look.brights, strong), 1 - tint);
    const floor = look.night ? lerpColor(other, look.pale, 0.2) : lerpColor(other, look.ink, look.single ? 0.55 : 0.12);
    ctx.fillStyle = ground;
    ctx.fillRect(-hx, -hy, hx * 2, hy * 2);

    // Meeting places on a wide lattice; everything between them stands in rows
    const [wideX, wideY] = [4.3, 2.62];
    const reach = 1.02 * (0.55 + meeting * 0.45);
    const meetAt = (i: number, j: number): Dot => {
      const own = rolls(place(i, j, 1), 2);
      return [(i + wrap(j, 2) * 0.5 + shiftX + (own[0] - 0.5) * 0.12) * wideX, (j + shiftY + (own[1] - 0.5) * 0.16) * wideY];
    };
    const near2 = (x: number, y: number) => {
      const j0 = Math.round(y / wideY - shiftY);
      let best = Infinity;
      for (let j = j0 - 1; j <= j0 + 1; j++) {
        const i0 = Math.round(x / wideX - shiftX - wrap(j, 2) * 0.5);
        for (let i = i0 - 1; i <= i0 + 1; i++) {
          const [mx, my] = meetAt(i, j);
          best = Math.min(best, Math.hypot((x - mx) / 1.3, y - my));
        }
      }
      return best;
    };
    const starOf = (own: readonly number[], behind: string, bend: number): Star => {
      const start = Math.floor(own[1] * look.brights.length);
      const tones = [0, 1, 2, 3].map((k) => distinct(behind, [look.brights[(start + k) % look.brights.length], look.pale, look.ink], 100));
      const body = tones[0];
      const mark = distinct(body, [tones[1], look.ink, look.pale], 90);
      return { look, ground: behind, body, mark, shoe: distinct(body, [distinct(behind, [own[2] < 0.5 ? look.ink : look.pale, look.pale, look.ink], 70), mark], 70), tones: [tones[1], tones[2], tones[3], look.pale].map((tone) => distinct(body, [tone, look.pale, look.ink], 70)), own, legs: 6, bend, mood: pick(['smile', 'laugh', 'smile', 'shut', 'open'] as const, own[3]) };
    };

    // Strict rows
    const grid = 0.45;
    const line = distinct(ground, [look.night ? light(look, strong, 0.3) : look.ink, look.pale, look.ink], 100);
    for (let j = Math.floor(-hy / grid) - 1; j * grid < hy + grid; j++) for (let i = Math.floor(-hx / grid) - 1; i * grid < hx + grid; i++) {
      const [x, y] = [(i + 0.5) * grid, (j + 0.5) * grid];
      const far = near2(x, y);
      if (far < reach + 0.16) continue;
      const own = rolls(place(i, j, 2), 6);
      // The closer to the party, the less order
      const loose = Math.max(0, 1 - (far - reach - 0.16) / 0.55) * (0.35 + work * 0.65);
      const plain: Star = { ...starOf(own, ground, loose), body: line, shoe: distinct(ground, [wrap(j, 3) ? line : strong, line], 60), mood: own[4] < 0.25 ? 'sleep' : own[4] < 0.5 ? 'shut' : 'smile' };
      const shown = own[5] < 0.12 + loose * 0.4 ? { ...plain, body: distinct(ground, [plain.tones[0], line], 90) } : plain;
      pen.at(x + (own[0] - 0.5) * loose * 0.1, y + (own[2] - 0.5) * loose * 0.1, 0.185 * (0.7 + size * 0.3), (p) => {
        star(p, shown, 0.2, undefined, shown.shoe === shown.body);
        p.disc(shown.body, 0, 0, 0.4);
        face(p, shown, 0.4);
      }, (own[1] - 0.5) * loose * 0.9);
    }

    // The parties
    for (let j = Math.floor(-hy / wideY - shiftY) - 1; j <= hy / wideY - shiftY + 1.5; j++) for (let i = Math.floor(-hx / wideX - shiftX) - 2; i <= hx / wideX - shiftX + 1.5; i++) {
      const [mx, my] = meetAt(i, j);
      if (!see(mx, my, reach * 1.6)) continue;
      const stream = place(i, j, 3);
      const own = rolls(stream, 4);
      pen.at(mx, my, 1, (p) => {
        const rim = (grow: number): Dot[] => Array.from({ length: 14 }, (_, k): Dot => {
          const [x, y] = polar(reach * (1 + Math.sin(k * 2.7 + own[0] * 9) * 0.07) + grow, (k / 14) * TAU);
          return [x * 1.3, y];
        });
        p.blob(lerpColor(floor, look.pale, 0.45), rim(0.075), 0);
        p.blob(floor, rim(0), 0);
        // Confetti
        for (let k = 0; k < 34; k++) {
          const a = k * 2.399 + own[1] * 6;
          const [x, y] = polar(Math.sqrt((k + 0.5) / 34) * reach * 0.95, a);
          const tone = distinct(floor, [look.brights[k % look.brights.length], look.pale], 80);
          if (k % 3) p.disc(tone, x * 1.3, y, 0.022);
          else p.line(tone, 0.026, [x * 1.3 - 0.03, y - 0.02], [x * 1.3 + 0.03, y + 0.02]);
        }
      });
      const guests = 6;
      for (let k = 0; k <= guests; k++) {
        const mine = rolls(stream, 6);
        const a = (k / guests) * TAU + own[2] * 1.05;
        const [dx, dy] = k === guests ? [0, 0] : polar(reach * 0.72, a);
        const [x, y] = [mx + dx * 1.32, my + dy];
        const big = (k === guests ? 0.4 : 0.27 + mine[4] * 0.04) * size;
        if (!see(x, y, big * 1.6)) continue;
        pen.at(x, y, big, (p) => KINDS6[dealt(deck, k + i * 7 + j * 3)](p, starOf(mine, floor, 0.12 + work * 0.88)), (mine[5] - 0.5) * 0.5 * work);
      }
    }
    ctx.restore();
  },
};
