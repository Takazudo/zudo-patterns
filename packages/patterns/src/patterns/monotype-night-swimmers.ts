import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'swimmerSize', label: 'Swimmer Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'inkWipe', label: 'Ink Wipe', min: 0.25, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'moonlight', label: 'Moonlight', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37', '#b5764e'] : tones([0.98, 0.72, 0.86, 0.6, 0.92]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e', '#cfc6ba'] : tones([0.1, 0.32, 0.03, 0.42, 0.8]),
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
    /** Everything in this one colour, for shadows and lit edges */
    readonly ghost?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, ghost } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, ghost));
    ctx.restore();
  }
  /** The same place, but everything in one colour */
  shade(color: string, draw: (pen: Pen) => void) {
    draw(new Pen(this.ctx, this.look, this.pixel, this.rim, color));
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, ghost } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = ghost ?? edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = ghost ?? color;
    ctx.fill();
  }
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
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
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, ghost } = this;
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
    if (rim > 0) paint(ghost ?? deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    if (!ghost || rim <= 0) paint(ghost ?? color, 0);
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
    ctx.strokeStyle = this.ghost ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Ornament inside an outline */
  clip(trace: (ctx: Ctx) => void, draw: () => void) {
    if (this.ghost) return;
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

// ── People, one unit tall, standing on y = 0 ─────────

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'calm' | 'sour' | 'sleep';

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  /** 0 short, 1 long, 2 bun, 3 pony tail, 4 curls, 5 plaits, 6 bald, 7 bob */
  style: number;
  /** 0 none, 1 a moustache, 2 a full beard */
  beard: number;
  /** Colour of the glasses */
  specs?: string;
  /** Sits on the head, which has a radius of one */
  hat?: (head: Pen) => void;
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds */
  cloth: number;
  legs: 'trousers' | 'shorts' | 'skirt' | 'gown';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
}

/** The same clothes on a child */
const young = (wear: Wear): Wear => ({ ...wear, child: true, beard: 0, style: wear.style === 6 ? 0 : wear.style });

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The far one first; from the front, the one on the left first */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Looks to the left (-1), to us (0) or to the right (1) */
  face?: number;
  /** Seen from behind */
  back?: boolean;
  /** Turn of the head */
  nod?: number;
  mood?: Mood;
}

const STAND: Pose = { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.47], [0.13, -0.47]], feet: [[-0.05, 0], [0.05, 0]], face: 0 };
const posed = (change: Partial<Pose>, base: Pose = STAND): Pose => ({ ...base, ...change });

interface Extras {
  /** Drawn behind the person; the pen stands at the neck and turns with the back */
  back?: (pen: Pen) => void;
  /** On the chest, before the near arm */
  chest?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

/** The head has a radius of one. `face` goes from -1, to the left, to 1, to the right. */
function drawHead(pen: Pen, { skin, hair, style, beard, specs, hat }: Pick<Wear, 'skin' | 'hair' | 'style' | 'beard' | 'specs' | 'hat'>, face = 0, mood: Mood = 'smile', back = false) {
  const { look } = pen;
  const way = face < 0 ? -1 : 1;
  const s = face * 0.34;
  // What hangs down behind
  if (style === 2) pen.ball(hair, -face * 0.5, -1.14, 0.46, 0.42);
  if (style === 3) pen.limb(hair, face ? [[-way * 0.7, -0.6], [-way * 1.5, -0.4], [-way * 1.62, 0.7]] : [[0.5, -0.8], [1.3, -0.5], [1.36, 0.6]], [0.3, 0.36, 0.1]);
  if (style === 5) for (const side of face ? [-way] : [-1, 1]) pen.limb(hair, [[side * 0.78, 0.1], [side * 1.18, 0.75], [side * 1.1, 1.5]], [0.3, 0.28, 0.14]);
  if (!back) {
    if (style === 1) pen.blob(hair, [[-s, -1.12], [1.04 - s, -0.6], [1.18 - s, 0.5], [1.02 - s, 1.42], [-s, 1.2], [-1.02 - s, 1.42], [-1.18 - s, 0.5], [-1.04 - s, -0.6]]);
    if (style === 7) pen.blob(hair, [[0, -1.12], [1.06, -0.6], [1.2, 0.2], [1, 0.8], [-1, 0.8], [-1.2, 0.2], [-1.06, -0.6]]);
    if (style === 4) for (let i = 0; i < 10; i++) pen.ball(hair, ...polar(0.92, 2.7 + i * 0.44, 0, -0.14), 0.38, 0.38, 0, pen.rim * 0.8);
  }
  for (const side of [-1, 1]) if (Math.abs(face) < 0.3 || side !== way) pen.ball(skin, side * 0.96 - face * 0.2, 0.12, 0.17, 0.22);
  pen.blob(skin, [[0, -1], [0.78, -0.68], [0.96, 0.06], [0.66, 0.76], [s * 0.3, 1.02], [-0.66, 0.76], [-0.96, 0.06], [-0.78, -0.68]]);
  if (back) {
    const drop = style === 1 ? 1.4 : style === 7 ? 0.86 : style === 6 ? 0.5 : 0.62;
    if (style === 6) pen.blob(hair, [[-1, -0.1], [-0.6, 0.12], [0.6, 0.12], [1, -0.1], [0.86, 0.5], [0, 0.66], [-0.86, 0.5]]);
    else if (style === 4) for (const [x, y, r] of [[-0.6, -0.6, 0.5], [0, -0.82, 0.52], [0.6, -0.6, 0.5], [-0.84, 0, 0.42], [0.84, 0, 0.42], [-0.5, 0.42, 0.44], [0.5, 0.42, 0.44], [0, 0.1, 0.7]]) pen.ball(hair, x, y, r, r, 0, pen.rim * 0.8);
    else pen.blob(hair, [[0, -1.12], [0.86, -0.74], [1.05, 0], [0.9, drop * 0.8], [0, drop], [-0.9, drop * 0.8], [-1.05, 0], [-0.86, -0.74]]);
    hat?.(pen);
    return;
  }
  if (style === 6) for (const side of [-1, 1]) {
    if (Math.abs(face) < 0.3 || side !== way) pen.blob(hair, [[side * 0.84 - s * 0.2, -0.42], [side * 1.12 - s * 0.3, 0], [side - s * 0.3, 0.36], [side * 0.8 - s * 0.3, 0.06]]);
  }
  else pen.form(hair, (c) => {
    c.moveTo(-1.02, face > 0.3 ? 0.42 : 0.1);
    c.bezierCurveTo(-1.24, -1.4, 1.24, -1.4, 1.02, face < -0.3 ? 0.42 : 0.1);
    if (face < -0.3) c.quadraticCurveTo(0.66, 0.42, 0.62, 0);
    if (style === 7 || style === 5) {
      c.quadraticCurveTo(0.86, -0.32, 0.6 + s * 0.6, -0.36);
      c.quadraticCurveTo(s, -0.2, -0.6 + s * 0.6, -0.36);
    } else {
      c.quadraticCurveTo(0.84, -0.34, 0.42 + s, -0.5);
      c.quadraticCurveTo(-0.4 + s, -0.5, -0.72 + s * 0.6, -0.26);
    }
    if (face > 0.3) c.quadraticCurveTo(-0.6, 0.42, -1.02, 0.42);
    else c.quadraticCurveTo(-0.94, -0.12, -1.02, 0.1);
  });
  const line = distinct(skin, [look.ink, look.pale], 55);
  const blush = lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.26);
  const closer = 1 - Math.abs(face) * 0.22;
  for (const side of [-1, 1]) {
    const x = s * 1.2 + side * 0.35 * closer;
    pen.disc(blush, x + side * 0.18 * closer, 0.36, 0.18, 0.13);
    if (mood === 'laugh' || mood === 'shut' || mood === 'sleep') pen.arc(line, 0.1, x, mood === 'sleep' ? -0.05 : 0.09, 0.15, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(line, x, 0.02, 0.1, 0.135);
    if (specs) pen.form(withAlpha(near(look, 200, 0.75), 0.4), (c) => c.arc(x, 0.03, 0.27, 0, TAU), 0.1, specs);
  }
  if (specs) pen.line(specs, 0.09, [s * 1.2 - 0.1, 0.02], [s * 1.2 + 0.1, 0.02]);
  pen.disc(lerpColor(skin, look.ink, 0.2), s * 1.75, 0.24, 0.11, 0.08);
  const [mx, my] = [s * 1.3, beard ? 0.72 : 0.56];
  if (beard === 2) {
    pen.blob(hair, [[-0.96, 0.1], [-0.6 + s, 0.48], [s * 1.3, 0.4], [0.6 + s, 0.48], [0.96, 0.1], [0.82, 0.96], [s, 1.42], [-0.82, 0.96]]);
    pen.disc(skin, mx, 0.7, 0.28, 0.16);
  }
  if (beard === 1) for (const side of [-1, 1]) pen.limb(hair, [[mx + side * 0.06, 0.42], [mx + side * 0.32, 0.48], [mx + side * 0.56, 0.3]], [0.12, 0.12, 0.04], 0.05);
  if (mood === 'open') pen.disc(line, mx, my + 0.04, 0.14, 0.17);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(mx - 0.28, my - 0.1);
    c.quadraticCurveTo(mx, my - 0.02, mx + 0.28, my - 0.1);
    c.quadraticCurveTo(mx, my + 0.42, mx - 0.28, my - 0.1);
  }, 0);
  else if (mood === 'sour') pen.arc(line, 0.1, mx, my + 0.2, 0.22, 1.2 * Math.PI, 1.8 * Math.PI);
  else if (mood === 'calm' || mood === 'sleep') pen.line(line, 0.1, [mx - 0.13, my], [mx + 0.13, my]);
  else pen.arc(line, 0.1, mx, my - 0.18, 0.25, 0.18 * Math.PI, 0.82 * Math.PI);
  hat?.(pen);
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look, pixel } = pen;
  const { hip, neck, hands, feet, face = 1, nod = 0, mood, back = false } = pose;
  const { skin, top, low, trim, shoe, build, cloth, sleeve } = wear;
  const front = Math.abs(face) < 0.6;
  const way = face < 0 ? -1 : 1;
  const arms = pose.arms ?? (front ? [1, -1] : [way, way]);
  const legs = pose.legs ?? (front ? [1, -1] : [-way, -way]);
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  /** A place on the body: along the back from the neck (0) to the hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const thin = (wear.child ? 1.12 : 0.86) + (build - 1) * 0.6;

  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start = at(0.16, front ? side * 0.078 * build : side * way * 0.026);
    const joint = elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    pen.ball(skin, hands[i][0], hands[i][1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hands[i][0], hands[i][1], 1, held);
  };
  const leg = (i: 0 | 1) => {
    const start = at(1, (i ? 1 : -1) * (front ? 0.046 * build : 0.022 * way));
    const ankle = feet[i];
    const knee = elbow(start, ankle, 0.228, 0.222, legs[i]);
    const wide = [0.058 * thin, 0.047 * thin, 0.036 * thin];
    if (wear.legs === 'trousers') pen.limb(i || front ? low : deep(look, low, 0.16), [start, knee, between(knee, ankle, 0.96)], wide);
    else {
      pen.limb(skin, [start, knee, ankle], [0.052 * thin, 0.04 * thin, 0.028 * thin]);
      if (wear.legs === 'shorts') pen.limb(low, [start, between(start, knee, 0.8)], [0.062 * thin, 0.056 * thin]);
    }
    const shin = Math.atan2(ankle[1] - knee[1], ankle[0] - knee[0]);
    const toe = front ? (i ? 1 : -1) : way;
    pen.at(ankle[0], ankle[1], 1, (foot) => foot.form(shoe, (c) => {
      c.moveTo(-0.02, -0.036);
      c.lineTo(0.03, -0.036);
      c.lineTo(0.034, 0.08);
      c.quadraticCurveTo(0.012, 0.1, 0, 0.07);
      c.quadraticCurveTo(-0.012, 0.03, -0.024, 0.026);
      c.closePath();
    }), shin + (front ? toe * 0.5 : 0), toe > 0);
  };

  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, axis);
  arm(0);
  leg(0);
  leg(1);
  const long = wear.legs === 'gown';
  if (long || wear.legs === 'skirt') {
    // The hem swings with the knees, that of a gown with the feet
    const knees = ([0, 1] as const).map((i) => {
      const knee = elbow(hip, feet[i], 0.228, 0.222, legs[i]);
      return long ? between(knee, feet[i], 0.78) : knee;
    });
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const drop = Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const [x0, x1] = [Math.min(a[0] - 0.05, hip[0] - 0.13 * build), Math.max(b[0] + 0.05, hip[0] + 0.13 * build)];
    const skirt = (c: Ctx) => {
      c.moveTo(...at(0.72, -0.062 * build));
      c.quadraticCurveTo(hip[0] - 0.11 * build, hip[1] + 0.02, x0, drop);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.05, x1, drop);
      c.quadraticCurveTo(hip[0] + 0.11 * build, hip[1] + 0.02, ...at(0.72, 0.062 * build));
      c.closePath();
    };
    pen.form(low, skirt);
    if (pixel > 60) pen.clip(skirt, () => pen.stroke(trim, 0.022, (c) => {
      c.moveTo(x0, drop - 0.034);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.016, x1, drop - 0.034);
    }));
  }
  pen.limb(skin, [at(0.08, 0), at(-0.16, 0)], [0.034, 0.032]);
  const w = front ? 1 : 0.88;
  const body = [at(0.02, -0.045 * w), at(0.12, -0.094 * build * w), at(0.45, -0.076 * build * w), at(0.78, -0.074 * build ** 1.5 * w), at(1.06, -0.08 * build * w), at(1.14, 0), at(1.06, 0.08 * build * w), at(0.78, 0.074 * build ** 1.5 * w), at(0.45, 0.076 * build * w), at(0.12, 0.094 * build * w), at(0.02, 0.045 * w), at(0.07, 0)];
  const shape = (c: Ctx) => traceSmooth(c, body);
  if (wear.legs === 'trousers' || wear.legs === 'shorts') {
    pen.form(low, shape);
    pen.clip(shape, () => pen.facet(top, at(-0.2, -0.3), at(-0.2, 0.3), at(0.9, 0.3), at(0.9, -0.3)));
  } else pen.form(top, shape);
  if (pixel > 46 && cloth > 0) pen.clip(shape, () => {
    if (cloth === 1) for (const a of [0.2, 0.42, 0.64, 0.86]) pen.line(trim, 0.03, at(a, -0.2), at(a, 0.2));
    if (cloth === 2) for (let i = 0; i < 15; i++) pen.disc(trim, ...at(0.14 + Math.floor(i / 3) * 0.18, ((i % 3) - 1) * 0.062 + (Math.floor(i / 3) % 2) * 0.03), 0.014);
    if (cloth === 3) pen.facet(trim, at(0.3, -0.2), at(0.3, 0.2), at(0.56, 0.2), at(0.56, -0.2));
    if (cloth === 4) for (let i = 0; i < 9; i++) {
      const [a, b] = [0.2 + Math.floor(i / 3) * 0.28, ((i % 3) - 1) * 0.07 + (Math.floor(i / 3) % 2) * 0.035];
      pen.facet(trim, at(a - 0.11, b), at(a, b + 0.03), at(a + 0.11, b), at(a, b - 0.03));
    }
  });
  if (extra.chest) pen.at(neck[0], neck[1], 1, extra.chest, axis);
  const size = wear.child ? 0.132 : 0.108;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => drawHead(head, wear, face, mood, back), lean, false, 0.13);
  arm(1);
}

// ── The plate ─────────

/** Half the size of a plate */
const HALF: Dot = [0.8, 0.47];

interface Plate {
  pen: Pen;
  /** Full ink, half wiped ink, bare paper */
  ink: string;
  haze: string;
  bare: string;
  /** One or two colours rolled on by hand */
  accents: readonly string[];
  skins: readonly string[];
  wipe: number;
  moon: number;
  size: number;
  rand: Rand;
  look: Look;
  serial: number;
}

/** A patch rubbed clean with a rag: strokes side by side, and streaks that stayed */
function rub(plate: Plate, x: number, y: number, rx: number, ry: number, turn = 0, color = plate.bare) {
  const own = forkRand(plate.rand);
  const { ctx } = plate.pen;
  const count = Math.max(5, Math.round(ry / 0.013));
  const thick = (ry * 2) / count;
  // Each stroke is pointed at both ends, first some that only took half of the ink
  const strokes = Array.from({ length: count }, (_, i) => {
    const v = ((i + 0.5) / count) * 2 - 1;
    const w = rx * Math.sqrt(1 - v * v * 0.9);
    return [-w * (0.74 + own() * 0.46), v * ry, w * (0.74 + own() * 0.46), own(), own()] as const;
  });
  const lens = (a: number, at: number, b: number, t: number) => {
    const long = Math.min(0.11, (b - a) * 0.3);
    ctx.moveTo(a, at + t * 0.3);
    ctx.quadraticCurveTo(a + long * 0.4, at - t, a + long, at - t);
    ctx.lineTo(b - long, at - t);
    ctx.quadraticCurveTo(b - long * 0.4, at - t, b, at - t * 0.2);
    ctx.quadraticCurveTo(b - long * 0.6, at + t, b - long * 1.3, at + t);
    ctx.lineTo(a + long * 1.2, at + t);
    ctx.quadraticCurveTo(a + long * 0.5, at + t, a, at + t * 0.3);
  };
  plate.pen.at(x, y, 1, (pen) => {
    ctx.fillStyle = withAlpha(color, 0.3);
    ctx.beginPath();
    for (const [a, at, b, roll] of strokes) if (roll < 0.6) lens(a * (1.16 + roll * 0.3), at * 1.12, b * (1.4 - roll * 0.3), thick * 0.7);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const [a, at, b] of strokes) lens(a, at, b, thick * 0.62);
    ctx.fill();
    for (const [a, at, b, roll, dark] of strokes) if (dark < 0.4) pen.line(withAlpha(plate.ink, 0.14 + dark * 0.4), 0.0045, [mix(a, b, 0.05 + roll * 0.4), at + thick * 0.5], [mix(a, b, 0.4 + roll * 0.5), at + thick * 0.5]);
  }, turn);
}

/** The moon: a rag turned once around, with a tail where it left the plate */
function wipeMoon(plate: Plate, x: number, y: number, r: number) {
  const { pen, bare, ink, haze } = plate;
  const own = forkRand(plate.rand);
  const big = r * (0.62 + plate.moon * 0.52);
  for (let i = 0; i < 3; i++) pen.disc(withAlpha(bare, 0.07), x, y, big * (1.32 + i * 0.3));
  for (let i = 0; i < 6; i++) pen.arc(haze, 0.016, x, y, big * (1.12 + i * 0.045), 0.1 + own() * 0.4, 0.8 + own() * 0.9);
  pen.disc(bare, x, y, big);
  for (let i = 0; i < 9; i++) {
    const from = own() * TAU;
    pen.arc(withAlpha(ink, 0.12 + own() * 0.2), 0.005 + own() * 0.005, x, y, big * (0.2 + i * 0.09), from, from + 0.7 + own() * 1.9);
  }
}

/** One finger drawn through the ink pushes a dark ridge to its lower side. */
function finger(plate: Plate, points: readonly Dot[], width: number) {
  plate.pen.curve(plate.look.ink, width * 1.02, points.map(([x, y]): Dot => [x + width * 0.08, y + width * 0.22]));
  plate.pen.curve(plate.bare, width, points);
}

function moonPath(plate: Plate, x: number, top: number) {
  const own = forkRand(plate.rand);
  let y = top + 0.018;
  for (let i = 0; y < HALF[1] - 0.01; i++) {
    const t = (y - top) / (HALF[1] - top);
    const [lean, long, bend] = rolls(own, 3);
    const half = (0.035 + t * 0.15) * (0.45 + plate.moon * 0.8) * (0.7 + long * 0.6);
    const at = x + (lean - 0.5) * 0.07 * (1 + t);
    const w = 0.014 + t * 0.017;
    finger(plate, [[at - half, y], [at - half * 0.3, y + (bend - 0.5) * 0.02 + w * 0.4], [at + half * 0.4, y - (bend - 0.5) * 0.02], [at + half, y + w * 0.3]], w);
    y += w * (1.75 + bend * 0.4);
  }
}

/** The teeth of a comb leave waves that run side by side. */
function comb(plate: Plate, x: number, y: number, long: number, teeth: number, phase: number, color = plate.bare) {
  for (let j = 0; j < teeth; j++) {
    const points: Dot[] = [];
    for (let i = 0; i <= 12; i++) {
      const t = i / 12;
      points.push([x + (t - 0.5) * long, y + j * 0.017 + Math.sin(t * 9 + phase) * 0.012 + Math.sin(t * Math.PI) * 0.012]);
    }
    plate.pen.curve(color, 0.0065, points);
  }
}

/** Ink that a wet brush put back: the surface of the water in front of somebody */
function surface(plate: Plate, x: number, y: number, half: number, deepness: number) {
  const own = forkRand(plate.rand);
  const { pen, ink, bare } = plate;
  for (let i = 0; i * 0.02 < deepness; i++) {
    const [a, b] = rolls(own, 2);
    pen.line(ink, 0.024, [x - half * (0.92 + a * 0.2), y + 0.008 + i * 0.02], [x + half * (0.92 + b * 0.2), y + 0.008 + i * 0.02]);
  }
  for (const [k, w] of [[0, 1.12], [1, 0.7], [2, 0.36]]) {
    const [a, b] = rolls(own, 2);
    const at = y + k * 0.026;
    pen.curve(bare, 0.0085 - k * 0.0015, [[x - half * w * (0.9 + a * 0.25), at + 0.004], [x - half * w * 0.3, at - 0.004], [x + half * w * 0.35, at + 0.005], [x + half * w * (0.9 + b * 0.25), at]]);
  }
}

// ── The swimmers ─────────

/** A bathing suit from the days of long legs; the body is ink. */
function suitOf(plate: Plate, k: number, change: Partial<Wear> = {}): Wear {
  const { accents, bare, ink, skins, look } = plate;
  const own = rolls(forkRand(plate.rand), 9);
  const skin = pick(skins, own[0]);
  const suit = accents[wrap(k + plate.serial, accents.length)];
  const cap = accents[wrap(k + plate.serial + 1, accents.length)];
  const wear: Wear = {
    skin,
    hair: lerpColor(look.ink, bare, own[1] < 0.18 ? 0.7 : 0.1),
    top: suit,
    low: suit,
    trim: distinct(suit, [bare, ink], 60),
    shoe: skin,
    style: Math.floor(own[2] * 8),
    beard: own[3] < 0.2 ? 1 : 0,
    cloth: pick([1, 1, 0, 2, 3], own[4]),
    legs: 'shorts',
    sleeve: own[5] < 0.4 ? 0.3 : 0,
    build: 0.92 + own[6] * 0.5,
    child: false,
    hat: own[7] < 0.6 ? (head) => {
      // A bathing cap
      head.form(cap, (c) => {
        c.moveTo(-1.04, 0.02);
        c.bezierCurveTo(-1.2, -1.42, 1.2, -1.42, 1.04, 0.02);
        c.quadraticCurveTo(0, -0.62, -1.04, 0.02);
      });
      if (own[8] < 0.5) for (const [x, y] of [[-0.5, -0.72], [0, -0.92], [0.5, -0.72]]) head.disc(bare, x, y, 0.16);
      else head.arc(bare, 0.12, 0, 0.5, 1.42, -2.2, -0.94);
    } : undefined,
    ...change,
  };
  return wear.hat ? { ...wear, style: 0 } : wear;
}

type Act = (plate: Plate, x: number, y: number, k: number) => void;
const HIGH = 0.46;

/** Draws somebody on a clean patch, standing on (x, y) */
function body(plate: Plate, x: number, y: number, wear: Wear, pose: Partial<Pose>, { size = 1, turn = 0, extra }: { size?: number; turn?: number; extra?: Extras } = {}) {
  plate.pen.at(x, y, HIGH * plate.size * size, (p) => drawPerson(p, size < 0.8 ? young(wear) : wear, posed({ mood: 'shut', ...pose }), extra), turn, false, 0.022);
}

/** Only what is above the surface at `y` */
function above(plate: Plate, x: number, y: number, draw: () => void) {
  plate.pen.clip((c) => c.rect(x - 0.6, y - 1.2, 1.2, 1.2), draw);
}

const ACTS = {
  /** On the back, all of the sea as a bed */
  float: (plate, x, y, k) => {
    rub(plate, x, y, 0.33 * plate.size, 0.15 * plate.size, -0.04);
    body(plate, x + 0.2 * plate.size, y + 0.01, suitOf(plate, k), { hands: [[-0.34, -0.72], [0.32, -0.86]], feet: [[-0.13, -0.03], [0.12, 0]], arms: [-1, 1], face: 0, mood: 'sleep' }, { turn: -Math.PI / 2 - 0.05 });
    for (const side of [-1, 1]) plate.pen.curve(plate.haze, 0.007, [[x - 0.2, y + side * 0.13], [x, y + side * 0.155], [x + 0.2, y + side * 0.13]]);
  },
  /** Two who drift hand in hand */
  pair: (plate, x, y, k) => {
    const s = plate.size;
    rub(plate, x, y, 0.35 * s, 0.2 * s, 0.06);
    body(plate, x + 0.2 * s, y - 0.078 * s, suitOf(plate, k), { hands: [[-0.3, -0.8], [0.19, -0.56]], feet: [[-0.09, 0], [0.07, -0.02]], arms: [-1, -1], mood: 'sleep' }, { turn: -Math.PI / 2 + 0.05, size: 0.92 });
    body(plate, x + 0.2 * s, y + 0.082 * s, suitOf(plate, k + 1), { hands: [[-0.18, -0.56], [0.3, -0.78]], feet: [[-0.07, -0.02], [0.1, 0]], arms: [1, 1], mood: 'shut' }, { turn: -Math.PI / 2 - 0.03, size: 0.92 });
  },
  /** Crawl, with the wake of the comb behind */
  crawl: (plate, x, y, k) => {
    const s = plate.size;
    rub(plate, x + 0.02, y - 0.06 * s, 0.33 * s, 0.1 * s);
    comb(plate, x - 0.42 * s, y - 0.02, 0.34, 4, 1, plate.bare);
    above(plate, x, y + 0.012, () => body(plate, x - 0.24 * s, y - 0.01, suitOf(plate, k), { hands: [[-0.16, -0.98], [-0.2, -0.5]], feet: [[0.03, 0], [-0.05, 0.04]], neck: [-0.03, -0.78], face: 0.55, arms: [-1, -1], nod: -0.24, mood: 'shut' }, { turn: Math.PI / 2 - 0.1 }));
    surface(plate, x, y, 0.27 * s, 0.09);
    for (const [dx, dy, r] of [[0.27, -0.09, 0.012], [0.31, -0.05, 0.009], [0.23, -0.13, 0.008]]) plate.pen.disc(plate.bare, x + dx * s, y + dy * s, r);
  },
  /** Head and shoulders, in no hurry */
  breast: (plate, x, y, k) => {
    const s = plate.size;
    rub(plate, x, y - 0.075 * s, 0.17 * s, 0.11 * s);
    above(plate, x, y, () => body(plate, x, y + 0.3 * s, suitOf(plate, k), { hands: [[-0.24, -0.62], [0.24, -0.62]], arms: [-1, 1], face: k % 2 ? 0.3 : -0.3 }, { size: 1.12 }));
    surface(plate, x, y, 0.2 * s, 0.08);
  },
  /** A child in a ring */
  ring: (plate, x, y, k) => {
    const s = plate.size;
    rub(plate, x, y - 0.08 * s, 0.17 * s, 0.14 * s);
    const [a, b] = [plate.accents[wrap(k + plate.serial + 1, plate.accents.length)], plate.bare];
    const tube = (from: number, to: number) => {
      const steps = 12;
      for (let i = 0; i < steps; i++) {
        const [p, q] = [mix(from, to, i / steps), mix(from, to, (i + 1.04) / steps)];
        plate.pen.stroke(i % 2 ? a : b, 0.05 * s, (c) => c.ellipse(x, y - 0.005, 0.125 * s, 0.04 * s, 0, p, q));
      }
    };
    tube(Math.PI, TAU);
    above(plate, x, y, () => body(plate, x, y + 0.13 * s, suitOf(plate, k), { hands: [[-0.36, -0.86], [0.36, -0.86]], arms: [1, -1], mood: 'laugh' }, { size: 0.78 }));
    tube(0, Math.PI);
    plate.pen.stroke(plate.look.ink, 0.006, (c) => c.ellipse(x, y + 0.02, 0.15 * s, 0.052 * s, 0, 0.2, Math.PI - 0.2));
    surface(plate, x, y + 0.055 * s, 0.17 * s, 0.05);
  },
  /** Up to the waist, very pleased */
  stand: (plate, x, y, k) => {
    const s = plate.size;
    rub(plate, x, y - 0.15 * s, 0.18 * s, 0.19 * s);
    above(plate, x, y, () => body(plate, x, y + 0.17 * s, suitOf(plate, k, { build: 1.42, cloth: 1, sleeve: 0.3, beard: 1 }), { hands: [[-0.12, -0.5], [0.12, -0.5]], arms: [1, -1], face: 0.2 }, { size: 1.06 }));
    surface(plate, x, y, 0.16 * s, 0.08);
  },
  /** The best place is on somebody's shoulders */
  shoulders: (plate, x, y, k) => {
    const s = plate.size;
    rub(plate, x, y - 0.22 * s, 0.18 * s, 0.27 * s);
    above(plate, x, y, () => {
      body(plate, x, y + 0.17 * s, suitOf(plate, k), { hands: [[-0.09, -0.86], [0.09, -0.86]], arms: [-1, 1], face: 0 });
      body(plate, x, y - 0.045 * s, suitOf(plate, k + 1), { hands: [[-0.34, -0.96], [0.32, -1.02]], feet: [[-0.1, -0.2], [0.1, -0.2]], hip: [0, -0.42], neck: [0, -0.74], arms: [1, -1], mood: 'laugh' }, { size: 0.76 });
    });
    surface(plate, x, y, 0.16 * s, 0.08);
  },
  /** In the air, before the water knows */
  jump: (plate, x, y, k) => {
    const s = plate.size;
    rub(plate, x, y - 0.22 * s, 0.2 * s, 0.24 * s, 0.1);
    body(plate, x, y, suitOf(plate, k), { neck: [0.05, -0.77], hands: [[-0.26, -1.0], [0.32, -0.98]], feet: [[-0.2, -0.14], [0.2, -0.2]], arms: [1, -1], legs: [1, -1], face: 0.4, mood: 'laugh' });
    for (const dx of [-0.07, 0, 0.07]) plate.pen.line(plate.bare, 0.007, [x - 0.16 * s + dx, y - 0.32 * s - dx * 0.5], [x - 0.24 * s + dx, y - 0.42 * s - dx * 0.5]);
  },
  /** Head first */
  dive: (plate, x, y, k) => {
    const s = plate.size;
    rub(plate, x, y, 0.16 * s, 0.27 * s, 0.62);
    body(plate, x - 0.15 * s, y - 0.18 * s, suitOf(plate, k), { neck: [-0.02, -0.78], hands: [[-0.03, -1.1], [0.05, -1.1]], feet: [[-0.03, 0], [0.04, 0.02]], face: 0.5, arms: [-1, 1], nod: -0.1 }, { turn: Math.PI - 0.7 });
  },
  /** Where the dive ended */
  splash: (plate, x, y) => {
    const own = rolls(forkRand(plate.rand), 11);
    rub(plate, x, y, 0.13, 0.03);
    own.forEach((roll, i) => {
      const angle = -Math.PI / 2 + (i - 5) * 0.2;
      finger(plate, [polar(0.05, angle, x, y), polar(0.1 + roll * 0.05, angle + (i - 5) * 0.02, x, y - 0.01)], 0.017);
      plate.pen.disc(plate.bare, ...polar(0.2 + roll * 0.05, angle + (i - 5) * 0.03, x, y), 0.009);
    });
    plate.pen.stroke(plate.bare, 0.009, (c) => c.ellipse(x, y + 0.01, 0.2, 0.036, 0, 0, TAU));
  },
  /** The dog has seen the stick */
  dog: (plate, x, y, k) => {
    const s = plate.size;
    const fur = plate.skins[wrap(k, plate.skins.length)];
    const { pen, bare, look } = plate;
    rub(plate, x + 0.05 * s, y - 0.07 * s, 0.26 * s, 0.1 * s);
    above(plate, x, y, () => pen.at(x - 0.03 * s, y + 0.15 * s, 0.3 * s, (d) => {
      d.blob(fur, [[-0.56, -0.62], [-0.2, -0.64], [0.1, -0.72], [0.24, -0.5], [0.2, -0.2], [-0.5, -0.2]], 0.03);
      d.limb(fur, [[-0.5, -0.55], [-0.72, -0.72], [-0.82, -0.94]], [0.07, 0.055, 0.03], 0.03);
      d.blob(fur, [[0.02, -0.92], [0.22, -1.02], [0.42, -0.92], [0.74, -0.8], [0.74, -0.66], [0.4, -0.58], [0.12, -0.6]], 0.03);
      d.disc(look.ink, 0.75, -0.76, 0.055, 0.045);
      d.arc(distinct(fur, [bare, look.ink], 60), 0.028, 0.36, -0.82, 0.05, Math.PI, TAU);
      d.limb(deep(look, fur, 0.5), [[0.12, -0.94], [-0.02, -0.78], [0.04, -0.58]], [0.07, 0.1, 0.06], 0.03);
    }));
    surface(plate, x, y, 0.22 * s, 0.07);
    pen.line(look.ink, 0.024, [x + 0.3 * s, y - 0.02], [x + 0.45 * s, y - 0.035]);
    pen.line(plate.accents[wrap(k, plate.accents.length)], 0.016, [x + 0.3 * s, y - 0.02], [x + 0.45 * s, y - 0.035]);
    pen.line(plate.accents[wrap(k, plate.accents.length)], 0.012, [x + 0.38 * s, y - 0.03], [x + 0.4 * s, y - 0.06]);
    pen.curve(bare, 0.007, [[x + 0.27 * s, y + 0.012], [x + 0.37 * s, y + 0.003], [x + 0.48 * s, y + 0.01]]);
  },
} satisfies Record<string, Act>;

/** A landing stage on the left. Somebody may sit on it. */
function stage(plate: Plate, to: number, y: number, sitter: number | null) {
  const { pen, bare, haze, look } = plate;
  const s = plate.size;
  if (sitter !== null) rub(plate, to - 0.09, y - 0.13 * s, 0.17 * s, 0.17 * s);
  for (const x of [to - 0.36, to - 0.05]) {
    pen.flat(look.ink, x - 0.018, y, 0.036, 0.24);
    pen.line(bare, 0.007, [x - 0.018, y + 0.03], [x - 0.018, y + 0.19]);
    for (let i = 0; i < 3; i++) pen.line(haze, 0.008, [x - 0.04 + i * 0.006, y + 0.25 + i * 0.026], [x + 0.045 - i * 0.008, y + 0.25 + i * 0.026]);
  }
  pen.poly(look.ink, [[-1, y - 0.012], [to, y - 0.012], [to, y + 0.03], [-1, y + 0.03]], 0);
  pen.line(bare, 0.011, [-1, y - 0.014], [to, y - 0.014]);
  for (let x = to - 0.06; x > -0.9; x -= 0.075) pen.line(withAlpha(bare, 0.7), 0.0055, [x, y - 0.004], [x, y + 0.026]);
  if (sitter !== null) body(plate, to - 0.1, y - 0.014 + 0.235 * s, suitOf(plate, sitter), { hip: [0, -0.52], neck: [-0.05, -0.85], hands: [[-0.14, -0.55], [-0.12, -0.53]], feet: [[0.22, -0.12], [0.27, -0.2]], legs: [-1, -1], arms: [-1, -1], face: 0.6 });
}

interface Picture {
  /** The moon: place and size */
  moon: readonly [number, number, number];
  horizon: number;
  acts: (plate: Plate) => void;
  combs: readonly (readonly [number, number, number, number])[];
}

const PICTURES: readonly Picture[] = [
  {
    moon: [0.17, -0.29, 0.125],
    horizon: -0.12,
    combs: [[0.62, 0.36, 0.4, 5], [-0.62, 0.38, 0.4, 4], [0.5, -0.04, 0.4, 3]],
    acts: (plate) => {
      stage(plate, -0.44, -0.02, 3);
      ACTS.jump(plate, -0.15, 0.06, 0);
      ACTS.dog(plate, 0.49, 0.14, 1);
      ACTS.float(plate, -0.24, 0.31, 2);
    },
  },
  {
    moon: [-0.5, -0.3, 0.11],
    horizon: -0.14,
    combs: [[0.5, -0.07, 0.5, 4], [0.64, 0.38, 0.36, 5], [-0.2, 0.42, 0.4, 3]],
    acts: (plate) => {
      ACTS.crawl(plate, 0.04, 0.05, 0);
      ACTS.ring(plate, 0.56, 0.15, 1);
      ACTS.breast(plate, -0.15, 0.27, 2);
      ACTS.breast(plate, 0.26, 0.35, 3);
    },
  },
  {
    moon: [0.06, -0.28, 0.14],
    horizon: -0.1,
    combs: [[-0.5, 0.42, 0.4, 3], [0.62, 0.36, 0.34, 4], [-0.24, 0.12, 0.3, 3]],
    acts: (plate) => {
      ACTS.dog(plate, -0.56, 0.03, 1);
      ACTS.pair(plate, -0.42, 0.25, 0);
      ACTS.stand(plate, 0.5, 0.24, 2);
    },
  },
  {
    moon: [0.57, -0.31, 0.1],
    horizon: -0.13,
    combs: [[0.22, -0.05, 0.4, 4], [-0.3, 0.42, 0.4, 3], [0.02, 0.4, 0.3, 4]],
    acts: (plate) => {
      stage(plate, -0.5, -0.12, null);
      ACTS.dive(plate, -0.26, -0.1, 0);
      ACTS.splash(plate, -0.06, 0.16);
      ACTS.shoulders(plate, 0.26, 0.27, 1);
      ACTS.breast(plate, -0.54, 0.3, 3);
    },
  },
  {
    moon: [-0.05, -0.29, 0.12],
    horizon: -0.13,
    combs: [[-0.55, 0.0, 0.36, 5], [-0.5, 0.4, 0.4, 4], [0.6, 0.42, 0.4, 3]],
    acts: (plate) => {
      ACTS.breast(plate, 0.66, 0.06, 3);
      ACTS.float(plate, -0.5, 0.2, 0);
      ACTS.crawl(plate, 0.44, 0.32, 1);
      ACTS.ring(plate, 0.3, 0.06, 2);
    },
  },
];

/** The ground of a print: a rolled plate with a rough edge */
function drawPrint(plate: Plate, picture: Picture) {
  const { pen, ink, haze, bare } = plate;
  const own = forkRand(plate.rand);
  const [w, h] = HALF;
  const jag = rolls(own, 72);
  const edge: Dot[] = jag.map((roll, i) => {
    const t = (i % 24) / 24;
    const off = (roll - 0.4) * 0.018 + (roll > 0.9 ? 0.016 : 0);
    if (i < 24) return [mix(-w, w, t), -h + off];
    if (i < 36) return [w - off, mix(-h, h, (i - 24) / 12)];
    if (i < 60) return [mix(w, -w, (i - 36) / 24), h - off];
    return [-w + off, mix(h, -h, (i - 60) / 12)];
  });
  const outline = (c: Ctx) => {
    for (const point of edge) c.lineTo(...point);
    c.closePath();
  };
  pen.form(haze, outline, 0);
  pen.clip(outline, () => {
    // Sky: half wiped, with the long streaks of the roller
    const { horizon, moon } = picture;
    for (let i = 0; i < 9; i++) {
      const [a, b, thick, tone] = rolls(own, 4);
      const y = mix(-h, horizon, (i + 0.5) / 9);
      pen.line(withAlpha(tone < 0.5 ? ink : bare, tone < 0.5 ? 0.35 : 0.12 + plate.wipe * 0.12), 0.012 + thick * 0.022, [-w - 0.1 + a * 0.7, y], [w + 0.1 - b * 0.7, y - 0.006]);
    }
    wipeMoon(plate, ...moon);
    // Hills on the other shore
    const lumps = rolls(own, 7);
    pen.form(ink, (c) => {
      c.moveTo(-w - 0.1, horizon + 0.02);
      lumps.forEach((roll, i) => c.quadraticCurveTo(-w + (i + 0.5) * 0.24, horizon - 0.03 - roll * 0.09, -w + (i + 1) * 0.24, horizon - 0.012));
      c.lineTo(w + 0.1, horizon + 0.02);
      c.closePath();
    }, 0);
    // The water: full ink
    pen.flat(ink, -w - 0.1, horizon, w * 2 + 0.2, h - horizon + 0.1);
    pen.line(bare, 0.006, [-w, horizon + 0.001], [w, horizon - 0.002]);
    for (let i = 0; i < 26; i++) {
      const [a, long, tone] = rolls(own, 3);
      const y = mix(horizon + 0.02, h, (i + 0.5) / 26);
      pen.line(withAlpha(bare, 0.05 + tone * 0.13 * plate.wipe), 0.005 + tone * 0.006, [mix(-w, w, a) - 0.1 - long * 0.2, y], [mix(-w, w, a) + 0.1 + long * 0.2, y]);
    }
    moonPath(plate, moon[0], horizon);
    picture.combs.forEach(([x, y, long, teeth], i) => {
      const phase = own() * 6;
      if (i < 1 + plate.wipe * 2.4) comb(plate, x, y, long * (0.6 + plate.wipe * 0.6), teeth, phase);
    });
    picture.acts(plate);
  });
}

// ── Tools on the table ─────────

const TOOLS: readonly ((pen: Pen, look: Look, colors: readonly string[], ink: string) => void)[] = [
  // The roller
  (pen, look, colors, ink) => {
    pen.box(ink, -0.17, -0.055, 0.34, 0.11, 0.02, 0.012);
    pen.flat(withAlpha(look.pale, 0.3), -0.15, -0.035, 0.3, 0.018, 0.009);
    pen.stroke(lerpColor(look.ink, look.pale, 0.55), 0.018, (c) => {
      c.moveTo(-0.19, 0);
      c.lineTo(-0.21, 0);
      c.lineTo(-0.21, 0.12);
      c.lineTo(0, 0.13);
      c.lineTo(0, 0.18);
    });
    pen.limb(colors[0], [[0, 0.19], [0, 0.27], [0, 0.36]], [0.028, 0.038, 0.03], 0.012);
  },
  // The comb
  (pen, look, colors) => {
    pen.form(colors[1 % colors.length], (c) => {
      c.moveTo(-0.17, -0.05);
      c.quadraticCurveTo(0, -0.085, 0.17, -0.05);
      c.lineTo(0.17, 0.06);
      for (let i = 0; i < 14; i++) {
        c.lineTo(0.158 - i * 0.0243, 0.06);
        c.lineTo(0.156 - i * 0.0243, -0.01);
        c.lineTo(0.148 - i * 0.0243, -0.01);
        c.lineTo(0.146 - i * 0.0243, 0.06);
      }
      c.lineTo(-0.17, 0.06);
      c.closePath();
    }, 0.01);
    pen.curve(light(look, colors[1 % colors.length], 0.5), 0.01, [[-0.14, -0.045], [0, -0.066], [0.14, -0.045]]);
  },
  // The rag that made the moon
  (pen, look, colors, ink) => {
    const cloth = lerpColor(look.pale, colors[0], 0.25);
    const shape: Dot[] = [[-0.19, -0.03], [-0.1, -0.1], [-0.02, -0.07], [0.08, -0.12], [0.19, -0.06], [0.15, 0.03], [0.2, 0.1], [0.06, 0.1], [-0.03, 0.14], [-0.1, 0.07], [-0.18, 0.09]];
    pen.blob(cloth, shape, 0.012);
    pen.clip((c) => traceSmooth(c, shape), () => {
      for (const x of [-0.15, -0.11, 0.14]) pen.line(colors[0], 0.014, [x, -0.16], [x + 0.03, 0.16]);
      for (let i = 0; i < 5; i++) pen.curve(withAlpha(ink, 0.7), 0.013, [[-0.05 + i * 0.012, -0.03 + i * 0.02], [0.03, -0.045 + i * 0.022], [0.11 - i * 0.01, -0.02 + i * 0.02]]);
    });
  },
];

const ACROSS = 1.86;
const DOWN = 1.2;

// scheme-mode: semantic — the darkest colour as printing ink, one or two foreground colours for the suits
export const monotypeNightSwimmers: PatternGenerator = {
  name: 'monotype-night-swimmers',
  displayName: 'Monotype Night Swimmers',
  description:
    'Night swimmers in single prints from an inked plate: a rag has wiped the moon, a finger the path of light, a comb the waves. People float, dive and drift hand in hand, a dog is after its stick, and every print comes out paler.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const swimmerSize = getParam(options, paramDefs, 'swimmerSize');
    const inkWipe = getParam(options, paramDefs, 'inkWipe');
    const moonlight = getParam(options, paramDefs, 'moonlight');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.56, 104);
    const [slideX, slideY, firstPicture, firstHue, firstTurn, step] = rolls(forkRand(rand), 6);
    const stride = pick([1, 2, 3, 4], step);
    const plateAt = forkPlaces(rand);
    const tableAt = forkPlaces(rand);

    const blue = single ? look.brights[0] : nearestHue(look.brights, 225);
    const black = single ? ink : lerpColor(ink, toned(look, blue, 0.22), 0.62);
    const colors = single ? [toned(look, look.brights[0], 0.5), toned(look, look.brights[0], 0.7)] : withoutColor(look.brights, blue);
    const table = night ? lerpColor(bg, blue, single ? 0.16 : 0.24) : lerpColor(bg, blue, single ? 0.26 : 0.3);
    const paper = night ? lerpColor(pale, bg, single ? 0 : 0.06) : pale;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.01);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(slideX - 0.5) * 0.9, (slideY - 0.5) * 0.7];
    pen.flat(table, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const [top, bottom] = [Math.floor((-halfY - offY) / DOWN - 0.5), Math.ceil((halfY - offY) / DOWN + 0.5)];
    for (let row = top; row <= bottom; row++) {
      const y = offY + row * DOWN;
      const shift = offX + wrap(row, 2) * ACROSS * 0.5 + (tableAt(row)() - 0.5) * 0.3;
      const [from, to] = [Math.floor((-halfX - shift) / ACROSS - 0.5), Math.ceil((halfX - shift) / ACROSS + 0.5)];
      for (let col = from; col <= to; col++) {
        const x = shift + col * ACROSS;
        const own = rolls(plateAt(row, col), 6);
        const serial = col + row * 2;
        // The plate gives its ink away: full, then paler, then a ghost
        const print = wrap(col + row + Math.floor(firstTurn * 3), 3);
        const strength = [1, 0.84, 0.68][print];
        const picture = PICTURES[wrap(serial * stride + Math.floor(firstPicture * PICTURES.length), PICTURES.length)];
        const mirror = own[1] < 0.5;
        const washed = (color: string) => lerpColor(paper, color, strength);
        const tone = serial + Math.floor(firstHue * 7);
        const accents = [0, 1].map((k) => {
          const color = colors[wrap(tone + k * 2, colors.length)];
          return lerpColor(paper, single ? color : toned(look, color, 0.58), 0.55 + strength * 0.45);
        });
        pen.at(x, y, 1, (sheet) => {
          sheet.flat(withAlpha(ink, night ? 0.5 : 0.2), -0.87 + 0.018, -0.54 + 0.026, 1.74, 1.08);
          sheet.box(paper, -0.87, -0.54, 1.74, 1.08, 0.004, 0.006);
          sheet.flat(lerpColor(paper, ink, 0.07), -0.825, -0.495, 1.65, 0.99, 0.01);
          sheet.at(0, 0, 1, (p) => drawPrint({
            pen: p,
            look: { ...look, ink: washed(black) },
            ink: washed(black),
            haze: washed(lerpColor(lerpColor(black, paper, 0.26), single ? black : toned(look, blue, 0.46), 0.4)),
            bare: lerpColor(paper, accents[0], 0.05),
            accents,
            skins: [0.02, 0.16, 0.3, 0.42].map((by) => washed(lerpColor(black, paper, by))),
            wipe: inkWipe,
            moon: moonlight,
            size: swimmerSize,
            rand: plateAt(row, col, 1),
            serial,
          }, picture), 0, mirror);
        }, (own[0] - 0.5) * 0.035);
      }
      // What the printer left on the table
      for (let col = from; col <= to; col++) {
        const own = rolls(tableAt(row, col, 1), 5);
        if (own[0] > 0.62) continue;
        pen.at(shift + (col + 0.5) * ACROSS + (own[1] - 0.5) * 0.12, y + (own[2] < 0.5 ? -0.46 : 0.46), 0.82, (tool) => {
          tool.shade(withAlpha(ink, 0.22), (p) => p.at(0.014, 0.024, 1, (q) => TOOLS[Math.floor(own[3] * 3)](q, look, colors, black)));
          TOOLS[Math.floor(own[3] * 3)](tool, look, colors.map((color) => toned(look, color, 0.55)), black);
        }, own[4] * TAU);
      }
    }
    ctx.restore();
  },
};
