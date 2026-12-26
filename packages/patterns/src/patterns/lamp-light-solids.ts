import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'solidSize', label: 'Solid Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lightAngle', label: 'Light Angle', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'shadows', label: 'Shadows', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Animals, about one unit long, feet at y = 0, turned to the right ─────────

/** A cat's head with a radius of one */
function drawCatHead(pen: Pen, fur: string, dark: string, mood: 'open' | 'shut' | 'back' = 'open') {
  pen.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
  pen.ball(fur, 0, 0, 1.02, 0.86);
  pen.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
  if (mood === 'back') return;
  for (const side of [-1, 1]) {
    if (mood === 'shut') pen.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else pen.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    if (pen.pixel > 16) for (const dy of [0.22, 0.42]) pen.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  }
  pen.facet(near(pen.look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
}

function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk' | 'reach', nod = 0) {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => drawCatHead(h, fur, dark, shut ? 'shut' : 'open'), nod, false, 0.1);
  if (pose === 'sleep') {
    pen.ball(fur, 0, -0.24, 0.52, 0.25);
    for (const x of [-0.14, 0.04, 0.22]) pen.curve(dark, 0.04, [[x, -0.47 + Math.abs(x) * 0.05], [x + 0.05, -0.38], [x + 0.03, -0.3]]);
    pen.limb(fur, [[-0.42, -0.14], [-0.4, -0.03], [0.05, -0.02], [0.26, -0.05]], [0.06, 0.07, 0.065, 0.05]);
    head(0.4, -0.24, true);
  } else if (pose === 'sit') {
    pen.limb(fur, [[-0.24, -0.08], [-0.5, -0.06], [-0.56, -0.3], [-0.46, -0.42]], [0.06, 0.06, 0.055, 0.04]);
    pen.form(fur, (c) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.46, -0.4, -0.12, -0.5, -0.04, -0.78);
      c.lineTo(0.22, -0.78);
      c.quadraticCurveTo(0.3, -0.4, 0.26, 0);
      c.closePath();
    });
    pen.line(dark, 0.02, [0.12, 0], [0.12, -0.26]);
    head(0.1, -0.88);
  } else if (pose === 'walk') {
    pen.limb(fur, [[-0.4, -0.42], [-0.62, -0.56], [-0.6, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.035]);
    for (const [x, to] of [[-0.3, -0.38], [0.22, 0.32]]) pen.limb(deep(look, fur, 0.2), [[x, -0.34], [to, 0]], [0.07, 0.05]);
    pen.blob(fur, [[-0.42, -0.5], [0, -0.52], [0.36, -0.56], [0.36, -0.3], [0, -0.24], [-0.4, -0.26]]);
    for (const [x, to] of [[-0.28, -0.2], [0.26, 0.18]]) pen.limb(fur, [[x, -0.34], [to, 0]], [0.075, 0.05]);
    for (const x of [-0.2, -0.02, 0.16]) pen.line(dark, 0.04, [x, -0.52], [x + 0.02, -0.4]);
    head(0.46, -0.68);
  } else {
    // Stands on its hind legs with a paw up
    pen.limb(fur, [[-0.1, -0.12], [-0.4, -0.04], [-0.6, -0.16], [-0.58, -0.36]], [0.05, 0.05, 0.05, 0.035]);
    pen.limb(fur, [[-0.04, -0.2], [0, 0]], [0.11, 0.06]);
    pen.limb(fur, [[0.08, -0.7], [0.32, -0.98], [0.36, -1.18]], [0.06, 0.05, 0.055]);
    pen.limb(fur, [[-0.06, -0.24], [0.02, -0.52], [0.06, -0.78]], [0.17, 0.14, 0.11]);
    pen.limb(fur, [[0.06, -0.7], [0.24, -0.6], [0.32, -0.7]], [0.06, 0.05, 0.05]);
    head(0.02, -0.98);
  }
}

// ── The solids: about 0.36 wide, with their foot at the origin ─────────

interface Tones {
  light: string;
  middle: string;
  dark: string;
}

type Solid = 'cube' | 'ball' | 'cone' | 'cylinder' | 'pyramid' | 'dome' | 'post';

const block = (w: number, h: number) => (pen: Pen, { light: high, middle, dark }: Tones) => {
  const [dx, dy] = [w * 0.36, -w * 0.3];
  pen.facet(middle, [-w * 0.65, 0.02], [w * 0.35, 0.02], [w * 0.35, 0.02 - h], [-w * 0.65, 0.02 - h]);
  pen.facet(dark, [w * 0.35, 0.02], [w * 0.35 + dx, 0.02 + dy], [w * 0.35 + dx, 0.02 + dy - h], [w * 0.35, 0.02 - h]);
  pen.facet(high, [-w * 0.65, 0.02 - h], [w * 0.35, 0.02 - h], [w * 0.35 + dx, 0.02 + dy - h], [-w * 0.65 + dx, 0.02 + dy - h]);
};

const SOLIDS: Record<Solid, (pen: Pen, tones: Tones) => void> = {
  cube: block(0.33, 0.31),
  post: block(0.22, 0.52),
  ball: (pen, { light: high, middle, dark }) => {
    const [y, r] = [-0.17, 0.2];
    pen.disc(dark, 0, y, r);
    pen.clip((c) => c.arc(0, y, r, 0, TAU), () => {
      pen.disc(middle, -0.05, y - 0.045, r * 0.98);
      pen.disc(high, -0.085, y - 0.08, r * 0.55);
    });
  },
  dome: (pen, { light: high, middle, dark }) => {
    const trace = (c: Ctx) => {
      c.moveTo(-0.23, -0.02);
      c.arc(0, -0.02, 0.23, Math.PI, TAU);
      c.ellipse(0, -0.02, 0.23, 0.06, 0, 0, Math.PI);
    };
    pen.form(dark, trace, 0);
    pen.clip(trace, () => {
      pen.disc(middle, -0.07, -0.06, 0.225);
      pen.disc(high, -0.1, -0.12, 0.11);
    });
  },
  cone: (pen, { light: high, middle, dark }) => {
    const [r, h] = [0.2, 0.48];
    const trace = (c: Ctx) => {
      c.moveTo(-r, -0.02);
      c.lineTo(0, -h);
      c.lineTo(r, -0.02);
      c.ellipse(0, -0.02, r, 0.055, 0, 0, Math.PI);
    };
    pen.form(middle, trace, 0);
    pen.clip(trace, () => {
      pen.facet(high, [0, -h], [-0.24, 0.06], [-0.1, 0.06]);
      pen.facet(dark, [0, -h], [0.06, 0.06], [0.3, 0.06]);
    });
  },
  cylinder: (pen, { light: high, middle, dark }) => {
    const [r, h] = [0.165, 0.4];
    const trace = (c: Ctx) => {
      c.moveTo(-r, -h);
      c.lineTo(-r, -0.02);
      c.ellipse(0, -0.02, r, 0.05, 0, Math.PI, 0, true);
      c.lineTo(r, -h);
    };
    pen.form(middle, trace, 0);
    pen.clip(trace, () => pen.flat(dark, 0.055, -h, 0.2, h + 0.1));
    pen.disc(high, 0, -h, r, 0.05);
  },
  pyramid: (pen, { middle, dark, light: high }) => {
    pen.facet(middle, [-0.24, -0.02], [0.02, -0.4], [0.08, 0.05]);
    pen.facet(dark, [0.08, 0.05], [0.02, -0.4], [0.25, -0.05]);
    pen.facet(high, [-0.24, -0.02], [0.02, -0.4], [-0.17, -0.006]);
  },
};

// ── What the shadows make of it: one unit tall, upright, before they lie down ─────────

interface Shade {
  pen: Pen;
  /** The shadow, and the lit ground that shows through it */
  dark: string;
  lit: string;
}

type Story = (shade: Shade) => void;

/** What a well-behaved solid would throw */
const HONEST: Record<Solid, Story> = {
  cube: ({ pen, dark }) => pen.flat(dark, -0.24, -0.62, 0.5, 0.66),
  post: ({ pen, dark }) => pen.flat(dark, -0.16, -0.95, 0.34, 1),
  ball: ({ pen, dark }) => pen.disc(dark, 0, -0.32, 0.25, 0.34),
  dome: ({ pen, dark }) => pen.form(dark, (c) => {
    c.ellipse(0, -0.03, 0.29, 0.44, 0, Math.PI, TAU);
    c.ellipse(0, -0.03, 0.29, 0.07, 0, 0, Math.PI);
  }, 0),
  cone: ({ pen, dark }) => pen.facet(dark, [-0.25, 0.03], [0, -0.92], [0.25, 0.03]),
  cylinder: ({ pen, dark }) => pen.box(dark, -0.2, -0.8, 0.4, 0.84, [0.2, 0.2, 0.04, 0.04], 0),
  pyramid: ({ pen, dark }) => pen.facet(dark, [-0.3, 0.03], [0, -0.78], [0.3, 0.03]),
};

const eye = ({ pen, lit }: Shade, x: number, y: number, r = 0.022) => pen.disc(lit, x, y, r);

const duck = (shade: Shade) => {
  const { pen, dark, lit } = shade;
  pen.blob(dark, [[-0.42, -0.44], [-0.24, -0.34], [0.1, -0.36], [0.3, -0.26], [0.26, -0.04], [0, 0.03], [-0.24, 0], [-0.36, -0.2]], 0);
  pen.limb(dark, [[0.16, -0.26], [0.2, -0.46], [0.18, -0.62]], [0.13, 0.08, 0.08], 0);
  pen.disc(dark, 0.2, -0.66, 0.15);
  pen.limb(dark, [[0.3, -0.64], [0.46, -0.6]], [0.06, 0.03], 0);
  eye(shade, 0.23, -0.7, 0.026);
  pen.curve(lit, 0.022, [[-0.2, -0.24], [-0.06, -0.14], [0.1, -0.2]]);
};

const STORIES = {
  rabbit: (shade) => {
    const { pen, dark, lit } = shade;
    pen.disc(dark, 0.03, -0.2, 0.25, 0.23);
    pen.disc(dark, 0, -0.5, 0.18, 0.165);
    pen.limb(dark, [[-0.06, -0.6], [-0.1, -0.8], [-0.09, -1.02]], [0.045, 0.062, 0.03], 0);
    pen.limb(dark, [[0.07, -0.6], [0.13, -0.82], [0.24, -0.9], [0.31, -0.8]], [0.045, 0.06, 0.055, 0.03], 0);
    pen.disc(dark, 0.29, -0.13, 0.085);
    for (const x of [-0.1, 0.12]) pen.disc(dark, x, 0, 0.1, 0.05);
    for (const x of [-0.065, 0.065]) eye(shade, x, -0.53);
    pen.facet(lit, [-0.022, -0.46], [0.022, -0.46], [0, -0.43]);
  },
  ship: ({ pen, dark, lit }) => {
    pen.facet(dark, [-0.46, -0.27], [0.5, -0.27], [0.33, 0], [-0.3, 0]);
    pen.line(dark, 0.03, [0, -0.2], [0, -1]);
    pen.form(dark, (c) => {
      c.moveTo(0.04, -0.93);
      c.quadraticCurveTo(0.34, -0.62, 0.42, -0.33);
      c.lineTo(0.04, -0.33);
    }, 0);
    pen.form(dark, (c) => {
      c.moveTo(-0.04, -0.82);
      c.quadraticCurveTo(-0.24, -0.6, -0.34, -0.33);
      c.lineTo(-0.04, -0.33);
    }, 0);
    pen.facet(dark, [0, -1.06], [0.17, -1.01], [0, -0.96]);
    for (const x of [-0.18, 0.02, 0.22]) pen.disc(lit, x, -0.17, 0.034);
    pen.curve(dark, 0.034, [[-0.56, 0.02], [-0.42, -0.03], [-0.28, 0.03], [-0.1, -0.02], [0.1, 0.03], [0.3, -0.02], [0.45, 0.03], [0.58, -0.02]]);
  },
  door: ({ pen, dark, lit }) => {
    pen.box(dark, -0.31, -1.02, 0.62, 1.05, [0.05, 0.05, 0, 0], 0);
    pen.flat(lit, -0.235, -0.94, 0.47, 0.97);
    // Somebody is just coming in
    pen.shade(dark, (ghost) => ghost.at(-0.1, 0.01, 0.74, (p) => drawPerson(p, SHAPE, posed({ hands: [[-0.16, -0.5], [0.2, -0.66]], face: 0.8, neck: [0.03, -0.78] }), {}), 0, false, 0));
    pen.facet(dark, [0.235, -0.94], [0.03, -0.87], [0.03, 0.09], [0.235, 0.03]);
    pen.disc(lit, 0.07, -0.42, 0.024);
  },
  plait: ({ pen, dark, lit }) => {
    pen.facet(dark, [-0.19, 0.03], [-0.16, -0.74], [0.16, -0.74], [0.19, 0.03]);
    pen.flat(dark, -0.22, -0.84, 0.44, 0.13);
    pen.facet(dark, [-0.2, -0.82], [0, -1.12], [0.2, -0.82]);
    pen.box(lit, -0.08, -0.68, 0.17, 0.24, [0.085, 0.085, 0, 0], 0);
    pen.disc(dark, 0.01, -0.54, 0.055);
    pen.disc(dark, 0.01, -0.45, 0.07, 0.05);
    pen.limb(dark, [[0.05, -0.55], [0.2, -0.5], [0.27, -0.34], [0.27, -0.12]], [0.03, 0.036, 0.036, 0.03], 0);
    for (const y of [-0.38, -0.3, -0.22, -0.14]) pen.line(lit, 0.012, [0.245, y - 0.02], [0.295, y + 0.01]);
    pen.facet(dark, [0.27, -0.13], [0.22, 0], [0.33, 0]);
    for (const [x, y] of [[-0.09, -0.3], [0.05, -0.2], [-0.05, -0.1]]) pen.flat(lit, x, y, 0.07, 0.02);
  },
  camel: (shade) => {
    const { pen, dark } = shade;
    pen.blob(dark, [[-0.34, -0.46], [-0.2, -0.56], [-0.1, -0.82], [0.02, -0.84], [0.1, -0.56], [0.24, -0.5], [0.26, -0.32], [0, -0.26], [-0.3, -0.3]], 0);
    pen.limb(dark, [[0.18, -0.42], [0.36, -0.44], [0.42, -0.66], [0.42, -0.84]], [0.11, 0.075, 0.055, 0.05], 0);
    pen.limb(dark, [[0.4, -0.86], [0.56, -0.8]], [0.065, 0.045], 0);
    pen.facet(dark, [0.36, -0.88], [0.34, -0.98], [0.42, -0.9]);
    for (const [x, b] of [[-0.29, -0.02], [-0.18, 0.02], [0.11, -0.01], [0.21, 0.02]]) pen.limb(dark, [[x, -0.36], [x + b, -0.18], [x, 0.02]], [0.05, 0.026, 0.026], 0);
    pen.limb(dark, [[-0.33, -0.44], [-0.42, -0.24]], [0.016, 0.022], 0);
    eye(shade, 0.45, -0.85, 0.016);
  },
  tortoise: (shade) => {
    const { pen, dark, lit } = shade;
    for (const x of [-0.26, 0.2]) pen.limb(dark, [[x, -0.14], [x, 0.01]], [0.075, 0.075], 0);
    pen.limb(dark, [[0.26, -0.18], [0.42, -0.24], [0.52, -0.4]], [0.07, 0.055, 0.05], 0);
    pen.disc(dark, 0.55, -0.44, 0.09, 0.08);
    eye(shade, 0.58, -0.46, 0.016);
    pen.facet(dark, [-0.34, -0.12], [-0.5, -0.03], [-0.34, -0.06]);
    pen.form(dark, (c) => {
      c.moveTo(-0.42, -0.1);
      c.bezierCurveTo(-0.38, -0.74, 0.32, -0.74, 0.38, -0.1);
      c.closePath();
    }, 0);
    pen.line(lit, 0.022, [-0.4, -0.14], [0.36, -0.14]);
    pen.poly(lit, [[-0.13, -0.24], [-0.17, -0.37], [-0.02, -0.48], [0.13, -0.37], [0.09, -0.24]], 0);
    pen.poly(dark, [[-0.1, -0.262], [-0.13, -0.36], [-0.02, -0.445], [0.09, -0.36], [0.06, -0.262]], 0);
    for (const s of [-1, 1]) pen.line(lit, 0.022, [-0.02 + s * 0.15, -0.37], [-0.02 + s * 0.27, -0.42]);
    for (const s of [-1, 1]) pen.line(lit, 0.022, [-0.02 + s * 0.11, -0.24], [-0.02 + s * 0.17, -0.15]);
  },
  giraffe: (shade) => {
    const { pen, dark, lit } = shade;
    pen.blob(dark, [[-0.26, -0.44], [0.08, -0.5], [0.16, -0.38], [0.08, -0.27], [-0.22, -0.27]], 0);
    pen.limb(dark, [[0.06, -0.4], [0.14, -0.68], [0.17, -1]], [0.1, 0.06, 0.045], 0);
    pen.limb(dark, [[0.16, -1.02], [0.33, -0.95]], [0.062, 0.042], 0);
    for (const x of [0.12, 0.18]) pen.limb(dark, [[x, -1.05], [x - 0.01, -1.14]], [0.012, 0.02], 0);
    pen.facet(dark, [0.12, -1.04], [0.0, -1.08], [0.08, -0.98]);
    for (const [x, b] of [[-0.21, -0.015], [-0.12, 0.01], [0.02, -0.01], [0.1, 0.015]]) pen.limb(dark, [[x, -0.34], [x + b, -0.17], [x, 0.02]], [0.045, 0.025, 0.026], 0);
    pen.curve(dark, 0.02, [[-0.24, -0.4], [-0.33, -0.28], [-0.31, -0.16]]);
    eye(shade, 0.2, -1.035, 0.015);
    for (const [x, y, r] of [[-0.17, -0.38, 0.034], [-0.07, -0.34, 0.03], [-0.06, -0.43, 0.026], [0.03, -0.4, 0.032], [0.1, -0.52, 0.026], [0.09, -0.62, 0.022], [0.14, -0.72, 0.022], [0.14, -0.83, 0.018]]) pen.disc(lit, x, y, r, r * 0.85, 0.5);
  },
  elephant: (shade) => {
    const { pen, dark, lit } = shade;
    for (const x of [-0.3, -0.14, 0.08, 0.22]) pen.box(dark, x - 0.065, -0.4, 0.13, 0.42, 0.03, 0);
    pen.blob(dark, [[-0.4, -0.5], [-0.2, -0.72], [0.12, -0.7], [0.28, -0.5], [0.24, -0.26], [-0.32, -0.26]], 0);
    pen.disc(dark, 0.3, -0.62, 0.2, 0.19);
    pen.limb(dark, [[0.42, -0.6], [0.56, -0.5], [0.68, -0.62], [0.64, -0.84], [0.54, -0.9]], [0.09, 0.066, 0.055, 0.045, 0.035], 0);
    pen.curve(dark, 0.024, [[-0.4, -0.5], [-0.47, -0.36], [-0.45, -0.22]]);
    pen.curve(lit, 0.024, [[0.24, -0.76], [0.08, -0.74], [0.04, -0.56], [0.14, -0.42], [0.24, -0.48]]);
    eye(shade, 0.36, -0.65);
    pen.limb(lit, [[0.4, -0.5], [0.5, -0.41]], [0.022, 0.008], 0);
  },
  cat: (shade) => {
    const { pen, dark } = shade;
    pen.limb(dark, [[-0.16, -0.06], [-0.4, -0.06], [-0.46, -0.3], [-0.34, -0.46], [-0.4, -0.62]], [0.05, 0.05, 0.046, 0.04, 0.03], 0);
    pen.shade(dark, (ghost) => ghost.at(0, 0.02, 0.86, (p) => drawCat(p, dark, dark, 'sit'), 0, false, 0.002));
    for (const x of [0.005, 0.165]) eye(shade, x, -0.755, 0.026);
  },
  fir: (shade) => {
    const { pen, dark } = shade;
    pen.flat(dark, -0.05, -0.16, 0.1, 0.19);
    for (const [y, w, h] of [[-0.12, 0.35, 0.32], [-0.34, 0.27, 0.28], [-0.54, 0.19, 0.26]]) pen.facet(dark, [-w, y], [0, y - h], [w, y], [w * 0.4, y - 0.03], [0, y + 0.02], [-w * 0.4, y - 0.03]);
    // An owl on the top
    pen.disc(dark, 0, -0.92, 0.13, 0.155);
    for (const s of [-1, 1]) pen.facet(dark, [s * 0.03, -1.02], [s * 0.13, -1.13], [s * 0.12, -0.96]);
    for (const s of [-1, 1]) eye(shade, s * 0.05, -0.97, 0.034);
    for (const s of [-1, 1]) pen.disc(dark, s * 0.05, -0.97, 0.014);
  },
  duck,
  lighthouse: ({ pen, dark, lit }) => {
    pen.blob(dark, [[-0.42, 0.03], [-0.3, -0.1], [-0.1, -0.15], [0.14, -0.13], [0.34, -0.08], [0.44, 0.03]], 0);
    pen.facet(dark, [-0.17, -0.08], [-0.1, -0.76], [0.1, -0.76], [0.17, -0.08]);
    for (const [y, w] of [[-0.62, 0.118], [-0.4, 0.14], [-0.18, 0.162]]) pen.facet(lit, [-w + 0.008, y + 0.1], [-w + 0.02, y], [w - 0.02, y], [w - 0.008, y + 0.1]);
    pen.flat(dark, -0.16, -0.8, 0.32, 0.05);
    pen.flat(dark, -0.085, -0.94, 0.17, 0.16);
    pen.flat(lit, -0.05, -0.915, 0.1, 0.1);
    pen.disc(dark, 0, -0.865, 0.026);
    pen.facet(dark, [-0.12, -0.93], [0, -1.07], [0.12, -0.93]);
    for (const [x, y, s] of [[0.34, -0.72, 1], [-0.32, -0.56, 0.8]]) pen.curve(dark, 0.024, [[x - 0.1 * s, y - 0.05 * s], [x - 0.04 * s, y - 0.06 * s], [x, y], [x + 0.04 * s, y - 0.06 * s], [x + 0.1 * s, y - 0.05 * s]]);
  },
  whale: (shade) => {
    const { pen, dark, lit } = shade;
    pen.blob(dark, [[0.42, -0.12], [0.36, -0.36], [0.12, -0.46], [-0.14, -0.38], [-0.32, -0.2], [-0.42, -0.34], [-0.5, -0.3], [-0.42, -0.06], [-0.1, 0.04], [0.28, 0.03]], 0);
    pen.blob(dark, [[-0.44, -0.3], [-0.64, -0.36], [-0.66, -0.52], [-0.5, -0.5], [-0.42, -0.42], [-0.32, -0.54], [-0.22, -0.52], [-0.3, -0.36]], 0);
    for (const s of [-1, 1]) pen.limb(dark, [[0.12, -0.48], [0.12 + s * 0.05, -0.74], [0.12 + s * 0.19, -0.76], [0.12 + s * 0.23, -0.62]], [0.022, 0.034, 0.034, 0.018], 0);
    eye(shade, 0.26, -0.2);
    pen.curve(lit, 0.02, [[0.41, -0.12], [0.28, -0.07], [0.12, -0.09]]);
  },
  balloon: ({ pen, dark, lit }) => {
    pen.form(dark, (c) => {
      c.moveTo(-0.06, -0.36);
      c.bezierCurveTo(-0.52, -0.66, -0.36, -1.12, 0, -1.12);
      c.bezierCurveTo(0.36, -1.12, 0.52, -0.66, 0.06, -0.36);
    }, 0);
    for (const s of [-1, 1]) pen.curve(lit, 0.022, [[s * 0.03, -1.1], [s * 0.15, -0.8], [s * 0.035, -0.38]]);
    for (const x of [-0.08, 0.08]) pen.line(dark, 0.016, [x * 0.8, -0.38], [x, -0.16]);
    pen.box(dark, -0.11, -0.17, 0.22, 0.15, [0, 0, 0.04, 0.04], 0);
    for (const x of [-0.045, 0.05]) pen.disc(dark, x, -0.22, 0.036);
    pen.limb(dark, [[0.08, -0.18], [0.18, -0.26]], [0.016, 0.018], 0);
    pen.curve(dark, 0.014, [[-0.1, -0.04], [-0.17, 0], [-0.13, 0.05]]);
  },
  wizard: ({ pen, dark, lit }) => {
    pen.blob(dark, [[-0.28, 0.03], [-0.14, -0.34], [-0.1, -0.52], [0.1, -0.52], [0.14, -0.34], [0.28, 0.03], [0, 0.05]], 0);
    pen.disc(dark, 0, -0.6, 0.11);
    pen.disc(dark, 0, -0.68, 0.25, 0.045, -0.06);
    pen.blob(dark, [[-0.13, -0.69], [-0.05, -0.95], [0.12, -1.13], [0.08, -0.94], [0.13, -0.69]], 0);
    pen.facet(lit, [-0.075, -0.56], [0.075, -0.56], [0.02, -0.26]);
    pen.limb(dark, [[0.08, -0.45], [0.24, -0.38], [0.33, -0.48]], [0.06, 0.055, 0.035], 0);
    pen.line(dark, 0.032, [0.34, 0.02], [0.34, -0.72]);
    pen.poly(dark, Array.from({ length: 10 }, (_, i): Dot => polar(i % 2 ? 0.05 : 0.12, (i / 10) * TAU - Math.PI / 2, 0.34, -0.82)), 0);
    for (const [x, y] of [[-0.12, -0.16], [0.1, -0.13], [0, -0.04]]) pen.disc(lit, x, y, 0.02);
  },
  house: ({ pen, dark, lit }) => {
    pen.flat(dark, -0.27, -0.5, 0.54, 0.53);
    pen.facet(dark, [-0.36, -0.48], [0, -0.84], [0.36, -0.48]);
    pen.flat(dark, 0.13, -0.86, 0.1, 0.26);
    for (const [x, y, r] of [[0.2, -0.95, 0.04], [0.26, -1.03, 0.055], [0.36, -1.11, 0.075]]) pen.disc(dark, x, y, r);
    for (const x of [-0.18, 0.06]) {
      pen.flat(lit, x, -0.4, 0.13, 0.14);
      pen.line(dark, 0.016, [x + 0.065, -0.4], [x + 0.065, -0.26]);
      pen.line(dark, 0.016, [x, -0.33], [x + 0.13, -0.33]);
    }
    pen.box(lit, -0.06, -0.19, 0.13, 0.22, [0.06, 0.06, 0, 0], 0);
  },
  bear: (shade) => {
    const { pen, dark, lit } = shade;
    pen.disc(dark, 0, -0.32, 0.23, 0.27);
    pen.limb(dark, [[-0.1, -0.14], [-0.13, 0]], [0.09, 0.08], 0);
    pen.limb(dark, [[0.1, -0.16], [0.22, -0.08], [0.32, -0.14]], [0.09, 0.08, 0.075], 0);
    pen.disc(dark, 0, -0.7, 0.2, 0.18);
    for (const s of [-1, 1]) {
      pen.disc(dark, s * 0.16, -0.85, 0.075);
      pen.limb(dark, [[s * 0.15, -0.46], [s * 0.34, -0.56], [s * 0.39, -0.76]], [0.075, 0.066, 0.066], 0);
      eye(shade, s * 0.075, -0.74, 0.02);
    }
    pen.disc(lit, 0, -0.645, 0.07, 0.05);
    pen.disc(dark, 0, -0.66, 0.026, 0.018);
  },
  umbrella: ({ pen, dark, lit }) => {
    pen.shade(dark, (ghost) => ghost.at(-0.04, 0.02, 0.8, (p) => drawPerson(p, SHAPE, posed({ hands: [[-0.12, -0.44], [0.14, -0.7]], feet: [[-0.15, -0.02], [0.13, 0]], face: 0.8, legs: [-1, -1] }), {}), 0, false, 0));
    pen.line(dark, 0.026, [0.075, -0.5], [0.05, -1.02]);
    pen.form(dark, (c) => {
      c.moveTo(-0.38, -0.74);
      c.bezierCurveTo(-0.34, -1.16, 0.4, -1.16, 0.46, -0.72);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.36 - i * 0.21, -0.8, 0.25 - i * 0.21, -0.73);
      c.closePath();
    }, 0);
    for (const x of [-0.12, 0.2]) pen.curve(lit, 0.018, [[0.05, -1.04], [mix(0.05, x, 0.75), -0.94], [x, -0.78]]);
  },
} satisfies Record<string, Story>;

/** Somebody of whom only the outline is needed */
const SHAPE: Wear = { skin: '#000000', hair: '#000000', top: '#000000', low: '#000000', trim: '#000000', shoe: '#000000', style: 2, beard: 0, cloth: 0, legs: 'skirt', sleeve: 0.9, build: 1, child: false };

interface Place {
  solid: Solid;
  story: keyof typeof STORIES;
  x: number;
  y: number;
  size?: number;
}

/** Each lamp has its own company. The lamp stands on the left. */
const GROUPS: readonly (readonly Place[])[] = [
  [
    { solid: 'ball', story: 'rabbit', x: -0.56, y: 0.24 },
    { solid: 'cone', story: 'ship', x: 0.06, y: 0.36 },
    { solid: 'cube', story: 'door', x: 0.8, y: 0.2 },
  ],
  [
    { solid: 'post', story: 'giraffe', x: -0.56, y: 0.22 },
    { solid: 'cube', story: 'elephant', x: 0.04, y: 0.38, size: 0.92 },
    { solid: 'ball', story: 'cat', x: 0.8, y: 0.2, size: 0.94 },
  ],
  [
    { solid: 'dome', story: 'duck', x: 0.6, y: 0.2, size: 1.15 },
    { solid: 'ball', story: 'duck', x: 0.16, y: 0.36, size: 0.5 },
    { solid: 'ball', story: 'duck', x: -0.2, y: 0.42, size: 0.46 },
    { solid: 'ball', story: 'duck', x: -0.56, y: 0.3, size: 0.46 },
  ],
  [
    { solid: 'cylinder', story: 'lighthouse', x: -0.54, y: 0.24 },
    { solid: 'dome', story: 'whale', x: 0.1, y: 0.37 },
    { solid: 'ball', story: 'balloon', x: 0.74, y: 0.2 },
  ],
  [
    { solid: 'cone', story: 'wizard', x: -0.56, y: 0.24 },
    { solid: 'cube', story: 'house', x: 0.12, y: 0.36 },
    { solid: 'ball', story: 'bear', x: 0.8, y: 0.2 },
  ],
  [
    { solid: 'cylinder', story: 'plait', x: -0.56, y: 0.22 },
    { solid: 'pyramid', story: 'camel', x: 0.02, y: 0.36 },
    { solid: 'dome', story: 'umbrella', x: 0.84, y: 0.2 },
  ],
  [
    { solid: 'cone', story: 'fir', x: -0.54, y: 0.22 },
    { solid: 'dome', story: 'tortoise', x: 0.1, y: 0.37 },
    { solid: 'ball', story: 'rabbit', x: 0.74, y: 0.2 },
  ],
];

// ── The lamp ─────────

interface Bow {
  knee: Dot;
  neck: Dot;
  /** Where the shade points, 0 is down, positive is to the left */
  turn: number;
}

/** Most of them would rather not look. */
const BOWS: readonly Bow[] = [
  { knee: [-0.2, -0.42], neck: [0.02, -0.82], turn: 1.35 },
  { knee: [-0.14, -0.46], neck: [-0.06, -0.92], turn: 2.1 },
  { knee: [0.16, -0.42], neck: [-0.08, -0.76], turn: 0.75 },
  { knee: [-0.22, -0.42], neck: [0.06, -0.8], turn: -0.75 },
];

function drawLamp(pen: Pen, bow: Bow, tones: Tones, metal: string, glow: string) {
  const { light: high, middle, dark } = tones;
  pen.disc(dark, 0.01, 0.03, 0.2, 0.066);
  pen.disc(middle, 0, 0, 0.2, 0.066);
  pen.disc(high, -0.03, -0.012, 0.11, 0.032);
  pen.line(metal, 0.036, [0, -0.02], bow.knee, bow.neck);
  pen.disc(dark, ...bow.knee, 0.042);
  pen.at(bow.neck[0], bow.neck[1], 1, (p) => {
    p.disc(glow, 0, 0.255, 0.105);
    p.facet(middle, [-0.07, -0.05], [0.07, -0.05], [0.205, 0.235], [-0.205, 0.235]);
    p.facet(high, [-0.07, -0.05], [-0.02, -0.05], [-0.1, 0.235], [-0.205, 0.235]);
    p.facet(dark, [0.03, -0.05], [0.07, -0.05], [0.205, 0.235], [0.09, 0.235]);
    p.disc(dark, 0, -0.06, 0.072, 0.05);
  }, bow.turn);
}

const ACROSS = 2.72;
const DOWN = 1.42;

// scheme-mode: semantic — table, light and shadow are three steps of one hue, the solids take the others
export const lampLightSolids: PatternGenerator = {
  name: 'lamp-light-solids',
  displayName: 'Lamp Light Solids',
  description:
    'Cubes, balls, cones and cylinders stand in the light of table lamps, and their shadows do as they like: the ball has ears, the cone sails as a ship, the cube is a door left ajar, and the lamp turns its head so as not to look.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const solidSize = getParam(options, paramDefs, 'solidSize');
    const lightAngle = getParam(options, paramDefs, 'lightAngle');
    const shadows = getParam(options, paramDefs, 'shadows');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.47, 84);
    const [slideX, slideY, hue, first, step] = rolls(forkRand(rand), 5);
    const stride = pick([1, 2, 3, 4], step);
    const cellAt = forkPlaces(rand);
    const lightAt = forkPlaces(rand);

    const colors = look.brights;
    const start = Math.floor(hue * colors.length);
    const main = colors[start];
    const others = colors.length > 1 ? [...colors.slice(start + 1), ...colors.slice(0, start)] : colors;
    const table = night ? lerpColor(toned(look, main, 0.2), bg, 0.35) : toned(look, main, single ? 0.5 : 0.46);
    const lit = lerpColor(night ? toned(look, main, 0.86) : pale, near(look, 44, 0.85), single ? 0.1 : 0.22);
    const cool = lerpColor(lit, near(look, 200, 0.8), night ? 0.4 : 0.3);
    const half = lerpColor(table, lit, 0.3);
    const dark = night ? deep(look, table, 0.25) : toned(look, main, 0.2);
    const tonesOf = (color: string): Tones => {
      const base = toned(look, color, 0.5);
      return { light: lerpColor(base, pale, 0.5), middle: base, dark: deep(look, base, 0.45) };
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(slideX - 0.5) * ACROSS, (slideY - 0.5) * 0.5];
    pen.flat(table, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const [top, bottom] = [Math.floor((-halfY - offY - 0.8) / DOWN), Math.ceil((halfY - offY + 1.1) / DOWN)];
    const slant = mix(0.12, 0.78, lightAngle);
    const long = mix(0.8, 0.94, lightAngle);
    for (const layer of ['light', 'things'] as const) for (let row = top; row <= bottom; row++) {
      const y = offY + row * DOWN;
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      for (let col = Math.floor((-halfX - shift) / ACROSS) - 1; col <= Math.ceil((halfX - shift) / ACROSS) + 1; col++) {
        const own = rolls(cellAt(row, col), 9);
        const [warm, tilt, lean] = rolls(lightAt(row, col), 3);
        const glow = warm < 0.5 ? lit : cool;
        const mirror = wrap(row + (hue < 0.5 ? 1 : 0), 2) === 0;
        pen.at(shift + col * ACROSS, y, 1, (scene) => {
          if (layer === 'light') {
            const turn = (tilt - 0.6) * 0.14;
            scene.disc(half, 0.14, -0.08, 1.31, 0.71, turn);
            scene.disc(glow, 0.16, -0.07, 1.19, 0.62, turn);
            return;
          }
          const serial = (col + row * 3) * stride + Math.floor(first * GROUPS.length);
          const group = GROUPS[wrap(serial, GROUPS.length)];
          group.forEach(({ solid, story, x, y: foot, size = 1 }, i) => {
            const honest = own[2 + i] > shadows + 0.2;
            const s = size * solidSize;
            ctx.save();
            ctx.translate(x + 0.02, foot - 0.02);
            // The shadow lies on the table, away from the lamp
            ctx.transform(s * 0.9, 0, -(slant + (lean - 0.5) * 0.24) * s * 0.9, long * s * 0.9, 0, 0);
            const flat = new Pen(ctx, look, unit * s * 0.9, 0);
            (honest ? HONEST[solid] : STORIES[story])({ pen: flat, dark, lit: glow });
            ctx.restore();
          });
          group.forEach(({ solid, x, y: foot, size = 1 }, i) => {
            const color = others[wrap(serial + Math.min(i, 2), others.length)];
            scene.at(x, foot, size * solidSize * 0.86, (p) => SOLIDS[solid](p, tonesOf(color)));
          });
          const bow = BOWS[Math.floor(own[1] * BOWS.length)];
          scene.disc(dark, -0.98, 0.42, 0.24, 0.07);
          scene.at(-1.02, 0.38, 0.95, (p) => drawLamp(p, bow, tonesOf(others[wrap(serial + 2, others.length)]), lerpColor(ink, pale, night ? 0.55 : 0.12), lerpColor(pale, near(look, 48, 0.85), single ? 0 : 0.5)));
        }, 0, mirror);
      }
    }
    ctx.restore();
  },
};
