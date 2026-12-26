import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'loopSize', label: 'Loop Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'owls', label: 'Owls', min: 0.35, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'treeKnots', label: 'Knots per Tree', min: 1, max: 3, step: 1, defaultValue: 2 },
  granularityParam({ min: 0.75 }),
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

// ── People, one unit tall, standing on y = 0 ─────────

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  hat: Hat;
  hatColor: string;
  /** 0 short, 1 long, 2 bun, 3 pony tail, 4 curls, 5 plaits, 6 bald with a beard, 7 bob */
  style: number;
  /** 0 plain, 1 stripes, 2 dots, 3 a band, 4 diamonds */
  cloth: number;
  legs: 'trousers' | 'shorts' | 'skirt' | 'bare';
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
  face?: -1 | 0 | 1;
  /** Turn of the head */
  nod?: number;
  mood?: Mood;
  /** Stretched toes */
  point?: boolean;
}

interface Extras {
  /** Drawn behind the person; the pen stands at the neck and turns with the back */
  back?: (pen: Pen) => void;
  /** On the chest, before the near arm */
  chest?: (pen: Pen) => void;
  /** On the head, with a radius of one */
  head?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

/** Hair and hats behind, face, hair and hats in front. The head has a radius of one. */
function drawHead(pen: Pen, { skin, hair, style, hat, hatColor }: Pick<Wear, 'skin' | 'hair' | 'style' | 'hat' | 'hatColor'>, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => drawHead(other, { skin, hair, style, hat, hatColor }, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const front = face === 0;
  const under = hat === 'baker' || hat === 'helmet' || hat === 'turban';
  // What hangs down behind
  if (hat === 'veil') pen.blob(hatColor, [[0.3, -1.2], [-0.9, -1.05], [-1.35, 0], [-1.45, 1.5], [-0.5, 1.9], [front ? 0.5 : 0, 1.5], [front ? 1.35 : 0.6, 0.6], [front ? 1.3 : 0.8, -0.6]]);
  else if (style === 1) pen.blob(hair, front ? [[0, -1.15], [1.05, -0.7], [1.2, 0.5], [1.05, 1.5], [0, 1.2], [-1.05, 1.5], [-1.2, 0.5], [-1.05, -0.7]] : [[-0.1, -1.12], [-1.05, -0.7], [-1.35, 0.3], [-1.3, 1.4], [-0.55, 1.45], [0, 0.8]]);
  else if (style === 7) pen.blob(hair, front ? [[0, -1.15], [1.1, -0.6], [1.15, 0.6], [0.6, 0.9], [-0.6, 0.9], [-1.15, 0.6], [-1.1, -0.6]] : [[-0.1, -1.12], [-1.1, -0.6], [-1.22, 0.5], [-0.7, 0.95], [0, 0.7]]);
  else if (style === 2 && !under) pen.ball(hair, front ? 0 : -0.62, -1.12, 0.46);
  else if (style === 3) pen.limb(hair, front ? [[0.5, -0.7], [1.25, -0.4], [1.3, 0.6]] : [[-0.7, -0.5], [-1.5, -0.3], [-1.6, 0.7]], [0.3, 0.36, 0.1]);
  else if (style === 5) for (const side of front ? [-1, 1] : [-1]) pen.limb(hair, [[side * 0.75, 0.1], [side * 1.12, 0.7], [side * 1.05, 1.45]], [0.3, 0.27, 0.12]);
  if (style === 4 && !under) for (let i = 0; i < 9; i++) pen.ball(hair, ...polar(0.92, Math.PI * (0.86 + i * 0.16), front ? 0 : -0.14, -0.1), 0.36);
  if (front) for (const side of [-1, 1]) pen.ball(skin, side * 0.98, 0.12, 0.18, 0.24);
  pen.ball(skin, 0, 0, 0.96, 1);
  // Hair over the forehead
  if (style === 6) {
    if (front) pen.form(hair, (c) => {
      c.moveTo(-0.96, 0.05);
      c.bezierCurveTo(-1.05, 1.6, 1.05, 1.6, 0.96, 0.05);
      c.quadraticCurveTo(0.7, 0.5, 0, 0.42);
      c.quadraticCurveTo(-0.7, 0.5, -0.96, 0.05);
    });
    else pen.form(hair, (c) => {
      c.moveTo(-0.5, -0.1);
      c.bezierCurveTo(-0.6, 1.4, 0.7, 1.7, 0.95, 0.5);
      c.quadraticCurveTo(0.5, 0.42, 0.2, 0.44);
      c.quadraticCurveTo(-0.2, 0.4, -0.5, -0.1);
    });
  } else if (front) pen.form(hair, (c) => {
    c.moveTo(-1, 0.16);
    c.bezierCurveTo(-1.32, -1.46, 1.32, -1.46, 1, 0.16);
    c.quadraticCurveTo(0.86, -0.3, 0.5, -0.5);
    c.quadraticCurveTo(-0.1, -0.36, -0.42, -0.56);
    c.quadraticCurveTo(-0.84, -0.3, -1, 0.16);
  });
  else pen.form(hair, (c) => {
    c.moveTo(0.86, -0.5);
    c.quadraticCurveTo(0.2, -0.42, -0.12, -0.3);
    c.quadraticCurveTo(-0.2, 0.05, -0.42, 0.25);
    c.quadraticCurveTo(-0.6, 0.6, -0.78, 0.62);
    c.quadraticCurveTo(-1.2, 0.1, -0.98, -0.5);
    c.quadraticCurveTo(-0.6, -1.2, 0.08, -1.13);
    c.quadraticCurveTo(0.7, -1.05, 0.86, -0.5);
  });
  if (!front) pen.disc(deep(look, skin, 0.12), -0.3, 0.2, 0.17, 0.22);
  // Face
  const feature = distinct(skin, [look.ink, look.pale], 55);
  const [cx, gap] = front ? [0, 0.36] : [0.5, 0.24];
  const cheek = lerpColor(skin, look.single ? look.ink : near(look, 8, 0.5), 0.24);
  for (const side of [-1, 1]) {
    const x = cx + side * gap;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(feature, 0.1, x, mood === 'sleep' ? -0.06 : 0.08, 0.14, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(feature, x, 0, 0.09, 0.125);
    if (front || side < 0) pen.disc(cheek, front ? side * 0.6 : 0.12, 0.36, mood === 'puff' ? 0.28 : 0.19, mood === 'puff' ? 0.24 : 0.13);
  }
  if (style !== 6 || mood !== 'smile') {
    const [mx, my] = [front ? 0 : 0.54, 0.4];
    if (mood === 'laugh') pen.form(feature, (c) => {
      c.moveTo(mx - 0.26, my);
      c.quadraticCurveTo(mx, my + 0.06, mx + 0.26, my);
      c.quadraticCurveTo(mx, my + 0.56, mx - 0.26, my);
    }, 0);
    else if (mood === 'open') pen.disc(feature, mx, my + 0.12, 0.13, 0.17);
    else if (mood === 'puff' || mood === 'sleep') pen.line(feature, 0.09, [mx - 0.08, my + 0.08], [mx + 0.08, my + 0.08]);
    else pen.arc(feature, 0.095, mx, my - 0.1, 0.25, 0.2 * Math.PI, 0.8 * Math.PI);
  }
  drawHat(pen, hat, hatColor, front);
}

function drawHat(pen: Pen, hat: Hat, color: string, front: boolean) {
  const { look } = pen;
  const dome = (low = -0.42, high = -1.5) => (c: Ctx) => {
    c.moveTo(-1.06, low);
    c.bezierCurveTo(-1.1, high, 1.08, high, 1.04, low - 0.06);
    c.quadraticCurveTo(0, low - 0.22, -1.06, low);
  };
  if (hat === 'cap') {
    pen.form(color, dome());
    pen.form(deep(look, color, 0.2), (c) => {
      if (front) {
        c.moveTo(-0.7, -0.56);
        c.quadraticCurveTo(0, -0.2, 0.7, -0.56);
        c.quadraticCurveTo(0, -0.82, -0.7, -0.56);
      } else {
        c.moveTo(0.3, -0.58);
        c.quadraticCurveTo(1.1, -0.72, 1.62, -0.36);
        c.quadraticCurveTo(1, -0.4, 0.3, -0.4);
      }
      c.closePath();
    });
  } else if (hat === 'bobble') {
    pen.form(color, dome(-0.4, -1.7));
    pen.limb(light(look, color, 0.4), [[-1.02, -0.46], [0, -0.62], [1, -0.5]], [0.17, 0.17, 0.17]);
    pen.ball(light(look, color, 0.5), 0, -1.5, 0.3);
  } else if (hat === 'straw') {
    pen.ball(color, 0, -0.55, 1.75, 0.36, front ? 0 : -0.06);
    pen.form(color, (c) => {
      c.moveTo(-0.86, -0.6);
      c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.84, -0.64);
      c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
    });
    pen.stroke(distinct(color, [near(look, 4, 0.42), look.ink, look.pale], 80), 0.16, (c) => {
      c.moveTo(-0.84, -0.72);
      c.quadraticCurveTo(0, -0.52, 0.82, -0.74);
    });
  } else if (hat === 'top') {
    pen.box(color, -0.72, -1.75, 1.44, 1.15, [0.12, 0.12, 0, 0]);
    pen.box(color, -1.3, -0.74, 2.6, 0.2, 0.1);
    pen.flat(distinct(color, [near(look, 4, 0.42), look.pale], 80), -0.7, -0.98, 1.4, 0.22);
  } else if (hat === 'baker') {
    for (const [x, y, r] of [[-0.62, -1.42, 0.52], [0.6, -1.42, 0.5], [0, -1.66, 0.6]]) pen.ball(color, x, y, r);
    pen.box(color, -0.82, -1.36, 1.64, 0.88, 0.1);
    pen.flat(color, -0.7, -1.5, 1.4, 0.4);
    for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(look, color, 0.22), 0.05, [x, -1.24], [x + 0.02, -0.82]);
  } else if (hat === 'scarf' || hat === 'veil') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    if (hat === 'scarf') pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  } else if (hat === 'turban') {
    pen.blob(color, [[-1.12, -0.36], [-1.2, -1], [-0.5, -1.55], [0.4, -1.56], [1.12, -1.04], [1.06, -0.42], [0.1, -0.62]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, color, 0.35), 0.06, [[-1.05 + k * 0.26, -0.52 - k * 0.32], [-0.1 + k * 0.16, -0.74 - k * 0.3], [1 - k * 0.06, -0.66 - k * 0.3]]);
  } else if (hat === 'helmet') {
    pen.form(color, dome(-0.3, -1.62));
    pen.line(light(look, color, 0.5), 0.12, [-0.4, -1.1], [0.36, -1.12]);
  } else if (hat === 'band') pen.stroke(color, 0.24, (c) => {
    c.moveTo(-0.98, -0.36);
    c.quadraticCurveTo(0, -0.74, 0.94, -0.42);
  });
  else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look, pixel } = pen;
  const { hip, neck, hands, feet, face = 1, nod = 0, mood, point = false } = pose;
  const { skin, top, low, trim, shoe, build, cloth, sleeve } = wear;
  const front = face === 0;
  const way = face < 0 ? -1 : 1;
  const arms = pose.arms ?? (front ? [1, -1] : [way, way]);
  const legs = pose.legs ?? (front ? [1, -1] : [-way, -way]);
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  /** A place on the body: along the back from the neck (0) to the hip (1), and across it */
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const thin = 0.86 + (build - 1) * 0.6;

  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start = at(0.16, front ? side * 0.074 * build : side * way * 0.026);
    const joint = elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    pen.ball(skin, hands[i][0], hands[i][1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hands[i][0], hands[i][1], 1, held);
  };
  const leg = (i: 0 | 1) => {
    const start = at(1, (i ? 1 : -1) * (front ? 0.044 * build : 0.022 * way));
    const ankle = feet[i];
    const knee = elbow(start, ankle, 0.228, 0.222, legs[i]);
    const wide = [0.058 * thin, 0.047 * thin, 0.034 * thin];
    if (wear.legs === 'trousers') pen.limb(i || front ? low : deep(look, low, 0.16), [start, knee, between(knee, ankle, 0.96)], wide);
    else {
      pen.limb(skin, [start, knee, ankle], [0.052 * thin, 0.04 * thin, 0.028 * thin]);
      if (wear.legs === 'shorts') pen.limb(low, [start, between(start, knee, 0.8)], [0.062 * thin, 0.056 * thin]);
    }
    const shin = Math.atan2(ankle[1] - knee[1], ankle[0] - knee[0]);
    const toe = front ? (i ? 1 : -1) : way;
    pen.at(ankle[0], ankle[1], 1, (foot) => {
      if (point) foot.limb(shoe, [[-0.012, 0], [0.085, 0]], [0.03, 0.014]);
      else foot.form(shoe, (c) => {
        c.moveTo(-0.02, -0.036);
        c.lineTo(0.03, -0.036);
        c.lineTo(0.034, 0.08);
        c.quadraticCurveTo(0.012, 0.1, 0, 0.07);
        c.quadraticCurveTo(-0.012, 0.03, -0.024, 0.026);
        c.closePath();
      });
    }, point ? shin : shin + (front ? toe * 0.5 : 0), !point && toe > 0 ? false : !point);
  };

  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, axis);
  arm(0);
  leg(0);
  leg(1);
  if (wear.legs === 'skirt') {
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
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
  const size = wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

/** The far half of a figure that is only a few pixels tall needs no fingers. */
function drawTinyPerson(pen: Pen, wear: Wear, { hip, neck, hands, feet }: Pose) {
  const { skin, top, low, hair, hat, hatColor, shoe } = wear;
  for (const foot of feet) pen.line(wear.legs === 'bare' ? skin : low, 0.1, hip, foot);
  for (const foot of feet) pen.disc(shoe, foot[0], foot[1], 0.06, 0.04);
  for (const hand of hands) pen.line(top, 0.075, [neck[0], neck[1] + 0.06], hand);
  pen.line(top, 0.17, [neck[0], neck[1] + 0.08], hip);
  const [x, y] = [neck[0] + (neck[0] - hip[0]) * 0.3, neck[1] - 0.12];
  pen.disc(hair, x, y - 0.02, 0.125);
  pen.disc(skin, x, y + 0.02, 0.1);
  if (hat !== 'none') pen.flat(hatColor, x - 0.13, y - 0.13, 0.26, 0.09, 0.04);
}

const person = (pen: Pen, x: number, y: number, size: number, wear: Wear, pose: Pose, mirror = false, extra?: Extras, turn = 0) =>
  pen.at(x, y, size, (p) => (p.pixel < 17 ? drawTinyPerson(p, wear, pose) : drawPerson(p, wear, pose, extra)), turn, mirror, 0.045);

/** The drawing plane of a pattern: the middle of the canvas is its origin. */
function stage(ctx: Ctx, options: PatternOptions, look: Look, share: number, smallest: number, granularity: number, rim: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Knots. A tree is a few closed lines; every crossing goes over, then under. ─────────

interface Knot {
  lines: Dot[][];
  /** Pieces that lie on top at a crossing: line, first and last point */
  over: [number, number, number][];
  loops: Dot[];
  /** Width of the crown and height of the whole tree */
  wide: number;
  tall: number;
}
const RING = 0.61;
const BAND = 0.085;
const STEP = Math.SQRT2;

function closedLine(points: readonly Dot[], steps: number): Dot[] {
  const n = points.length;
  return points.flatMap((_, i) => sampleLimb([points[(i + n - 1) % n], points[i], points[(i + 1) % n], points[(i + 2) % n]], [0], steps).slice(steps, steps * 2).map(([x, y]) => [x, y] as Dot));
}

/** `rows` are the rings in every row of the crown, from the top. The foot of the trunk is at y = 0. */
function knotTree(rows: readonly number[]): Knot {
  const trunk = 1.25;
  const lines: Dot[][] = [];
  const loops: Dot[] = [];
  const low = -trunk - RING - 0.1;
  rows.forEach((count, r) => {
    for (let i = 0; i < count; i++) loops.push([(i - (count - 1) / 2) * STEP, low - (rows.length - 1 - r) * (STEP / 2)]);
  });
  for (const [x, y] of loops) lines.push(Array.from({ length: 84 }, (_, i) => polar(RING * (1 + 0.05 * Math.cos((i / 84) * TAU * 4)), (i / 84) * TAU, x, y)));
  // A branch runs round the crown through the outer rings
  const widest = Math.max(...rows);
  const middle = low - ((rows.length - 1) / 2) * (STEP / 2);
  const [rx, ry] = [((widest - 1) / 2) * STEP + 0.2, ((rows.length - 1) / 2) * (STEP / 2) + 0.28];
  lines.push(Array.from({ length: 150 }, (_, i) => {
    const a = ((i + 0.5) / 150) * TAU;
    return [Math.sign(Math.cos(a)) * Math.abs(Math.cos(a)) ** 0.86 * rx, middle + Math.sin(a) * ry] as Dot;
  }));
  // Two strands twist into the trunk and spread as roots
  const twist = (side: number): Dot[] => [[side * 0.3, low - 0.1], [side * 0.2, low + 0.42], [side * -0.2, -trunk * 0.72], [side * 0.2, -trunk * 0.36], [side * 0.42, -0.1], [side * 1, 0.02], [side * 1.3, 0.18], [side * 0.96, 0.32], [side * 0.5, 0.16]];
  const [left, right] = [twist(-1), twist(1)];
  lines.push(closedLine([...left, [0, 0.0], ...right.reverse(), [0, low - 0.3]], 11));
  return { lines, over: crossings(lines), loops, wide: widest * STEP + 0.25, tall: -low + (rows.length - 1) * (STEP / 2) + RING };
}

/** Finds where the lines cross and lets each of them alternate between over and under. */
function crossings(lines: readonly Dot[][]): [number, number, number][] {
  interface Cross { at: [number, number][]; up: number }
  const found: Cross[] = [];
  const onLine: { cross: number; end: 0 | 1; at: number }[][] = lines.map(() => []);
  const segments = lines.flatMap((line, l) => line.map((a, i) => ({ l, i, a, b: line[(i + 1) % line.length] })));
  for (let p = 0; p < segments.length; p++) for (let q = p + 1; q < segments.length; q++) {
    const [s, t] = [segments[p], segments[q]];
    if (Math.abs(s.a[0] - t.a[0]) > 0.4 || Math.abs(s.a[1] - t.a[1]) > 0.4) continue;
    if (s.l === t.l && (Math.abs(s.i - t.i) < 2 || Math.abs(s.i - t.i) > lines[s.l].length - 2)) continue;
    const [ux, uy, vx, vy] = [s.b[0] - s.a[0], s.b[1] - s.a[1], t.b[0] - t.a[0], t.b[1] - t.a[1]];
    const det = ux * vy - uy * vx;
    if (Math.abs(det) < 1e-9) continue;
    const [wx, wy] = [t.a[0] - s.a[0], t.a[1] - s.a[1]];
    const [k, m] = [(wx * vy - wy * vx) / det, (wx * uy - wy * ux) / det];
    if (k < 0 || k >= 1 || m < 0 || m >= 1) continue;
    onLine[s.l].push({ cross: found.length, end: 0, at: s.i + k });
    onLine[t.l].push({ cross: found.length, end: 1, at: t.i + m });
    found.push({ at: [[s.l, s.i], [t.l, t.i]], up: -1 });
  }
  for (const list of onLine) list.sort((a, b) => a.at - b.at);
  const waiting: number[] = [];
  const settle = (l: number) => {
    const list = onLine[l];
    const known = list.findIndex(({ cross }) => found[cross].up >= 0);
    const from = Math.max(0, known);
    let top = known < 0 || found[list[known].cross].up === list[known].end;
    for (let k = 0; k < list.length; k++) {
      const { cross, end } = list[(from + k) % list.length];
      if (found[cross].up < 0) {
        found[cross].up = top ? end : 1 - end;
        waiting.push(found[cross].at[1 - end][0]);
      }
      top = !top;
    }
  };
  const done = new Set<number>();
  for (let l = 0; l < lines.length; l++) {
    waiting.push(l);
    while (waiting.length > 0) {
      const next = waiting.shift()!;
      if (done.has(next)) continue;
      done.add(next);
      settle(next);
    }
  }
  return found.map(({ at, up }) => {
    const [l, i] = at[up];
    const line = lines[l];
    // Far enough to cover the band below with both of its edges
    let [from, to] = [i, i + 1];
    const far = (k: number) => Math.hypot(line[wrap(k, line.length)][0] - line[i][0], line[wrap(k, line.length)][1] - line[i][1]);
    while (i - from < 14 && far(from) < BAND * 1.7) from--;
    while (to - i < 15 && far(to) < BAND * 1.9) to++;
    return [l, from, to];
  });
}

function drawKnot(pen: Pen, { lines, over }: Knot, tones: readonly string[]) {
  const { look, pixel, ctx } = pen;
  const run = (l: number, from: number, to: number, closed: boolean, cap: CanvasLineCap) => {
    const tone = tones[l === lines.length - 1 ? 0 : l === lines.length - 2 ? 1 % tones.length : (l * 2 + 2) % tones.length];
    const trace = (c: Ctx) => {
      for (let i = from; i <= to; i++) c.lineTo(...lines[l][wrap(i, lines[l].length)]);
      if (closed) c.closePath();
    };
    const band = (color: string, width: number, end: CanvasLineCap) => {
      ctx.lineCap = end;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      trace(ctx);
      ctx.stroke();
    };
    const edge = Math.max(0.034, 1.3 / pixel);
    band(deep(look, tone, 0.75), BAND * 2 + edge * 2, cap);
    band(tone, BAND * 2, cap);
    if (pixel > 34) {
      band(light(look, tone, 0.38), BAND * 0.7, cap);
      band(deep(look, tone, 0.3), 0.022, cap);
    }
  };
  lines.forEach((line, l) => run(l, 0, line.length - 1, true, 'butt'));
  for (const [l, from, to] of over) run(l, from, to, false, 'butt');
}

// ── Owls, about one unit tall, sitting on y = 0 ─────────

type Trick = 'sit' | 'turned' | 'awake' | 'sleep' | 'tied' | 'pair' | 'wink' | 'read';
interface Plumage {
  body: string;
  belly: string;
  mark: string;
  disc: string;
  beak: string;
  eye: string;
  /** 0 to 7: scales, bars, dots, hearts, zigzags, stripes, diamonds, drops */
  kind: number;
  ears: boolean;
}

function drawOwl(pen: Pen, { body, belly, mark, disc, beak, eye, kind, ears }: Plumage, trick: Trick, band: string) {
  const { look, pixel } = pen;
  const chest = (c: Ctx) => traceSmooth(c, [[0, -0.62], [0.24, -0.48], [0.27, -0.2], [0, -0.03], [-0.27, -0.2], [-0.24, -0.48]]);
  pen.form(body, (c) => {
    c.moveTo(-0.3, -0.72);
    c.bezierCurveTo(-0.52, -0.4, -0.46, 0.02, 0, 0.02);
    c.bezierCurveTo(0.46, 0.02, 0.52, -0.4, 0.3, -0.72);
    c.closePath();
  });
  pen.form(belly, chest, 0);
  if (pixel > 30) pen.clip(chest, () => {
    for (let r = 0; r < 4; r++) for (let i = -2; i <= 2; i++) {
      const [x, y] = [(i + (r % 2 ? 0.5 : 0)) * 0.13, -0.52 + r * 0.14];
      if (kind === 0) pen.arc(mark, 0.035, x, y - 0.02, 0.06, 0.1, Math.PI - 0.1);
      else if (kind === 1) pen.line(mark, 0.05, [x - 0.07, y], [x + 0.07, y]);
      else if (kind === 2) pen.disc(mark, x, y, 0.035);
      else if (kind === 3) pen.form(mark, (c) => {
        c.moveTo(x, y + 0.05);
        c.bezierCurveTo(x - 0.09, y - 0.02, x - 0.04, y - 0.08, x, y - 0.03);
        c.bezierCurveTo(x + 0.04, y - 0.08, x + 0.09, y - 0.02, x, y + 0.05);
      }, 0);
      else if (kind === 4) pen.line(mark, 0.035, [x - 0.065, y + 0.03], [x, y - 0.04], [x + 0.065, y + 0.03]);
      else if (kind === 5) pen.line(mark, 0.045, [i * 0.1, y - 0.08], [i * 0.1, y + 0.08]);
      else if (kind === 6) pen.poly(mark, [[x, y - 0.06], [x + 0.045, y], [x, y + 0.06], [x - 0.045, y]], 0);
      else pen.limb(mark, [[x, y - 0.04], [x, y + 0.03]], [0.008, 0.03], 0);
    }
  });
  for (const s of [-1, 1]) {
    pen.blob(deep(look, body, 0.22), [[s * 0.33, -0.62], [s * 0.45, -0.36], [s * 0.36, -0.06], [s * 0.22, -0.2], [s * 0.25, -0.45]]);
    if (pixel > 40) for (const y of [-0.4, -0.26]) pen.arc(light(look, body, 0.4), 0.025, s * 0.35, y, 0.05, 0.2, Math.PI - 0.2);
  }
  if (trick === 'read') {
    for (const s of [-1, 1]) pen.poly(look.pale, [[0, -0.32], [s * 0.28, -0.4], [s * 0.28, -0.12], [0, -0.04]]);
    for (const s of [-1, 1]) for (const y of [-0.27, -0.2]) pen.line(lerpColor(look.ink, look.pale, 0.5), 0.02, [s * 0.05, y], [s * 0.22, y - 0.05]);
  }
  // Head
  pen.at(0, -0.76, 1, (head) => {
    if (ears) for (const s of [-1, 1]) head.blob(body, [[s * 0.1, -0.2], [s * 0.36, -0.44], [s * 0.38, -0.06]]);
    head.ball(body, 0, 0, 0.38, 0.29);
    for (const s of [-1, 1]) head.disc(disc, s * 0.16, 0.0, 0.19, 0.2);
    for (const s of [-1, 1]) {
      const x = s * 0.16;
      if (trick === 'sleep' || (trick === 'wink' && s > 0)) head.arc(distinct(disc, [look.ink, look.pale], 90), 0.035, x, -0.03, 0.09, 0.25, Math.PI - 0.25);
      else {
        head.disc(eye, x, 0, trick === 'awake' ? 0.145 : 0.12);
        head.disc(distinct(eye, [look.ink, look.pale], 90), x, trick === 'awake' ? 0.02 : 0, trick === 'awake' ? 0.045 : 0.07);
        if (trick !== 'awake') head.disc(eye, x + 0.025, -0.03, 0.02);
      }
    }
    if (trick === 'awake') for (const s of [-1, 1]) head.arc(mark, 0.03, s * 0.16, 0.05, 0.15, 0.5, Math.PI - 0.5);
    head.poly(beak, [[-0.055, 0.04], [0.055, 0.04], [0, 0.17]], 0.018);
    if (trick === 'sleep') {
      head.blob(band, [[-0.36, -0.14], [-0.1, -0.42], [0.3, -0.5], [0.56, -0.26], [0.34, -0.3], [0.36, -0.12], [0, -0.2]]);
      head.ball(look.pale, 0.57, -0.2, 0.06);
    }
  }, trick === 'turned' ? 2.75 : trick === 'sleep' ? 0.18 : 0);
  // Feet
  if (trick === 'tied') {
    for (const r of [0, 1]) pen.stroke(deep(look, band, 0.7), 0.13 - r * 0.045, (c) => c.ellipse(0, -0.02, 0.27, 0.11, 0, 0, TAU));
    pen.stroke(band, 0.07, (c) => c.ellipse(0, -0.02, 0.27, 0.11, 0, 0, TAU));
    for (const s of [-1, 1]) {
      pen.limb(deep(look, band, 0.7), [[0, 0.06], [s * 0.24, 0.2], [s * 0.36, 0.05], [s * 0.1, 0.08]], [0.055, 0.055, 0.055, 0.05], 0);
      pen.limb(band, [[0, 0.06], [s * 0.24, 0.2], [s * 0.36, 0.05], [s * 0.1, 0.08]], [0.035, 0.035, 0.035, 0.03], 0);
    }
  }
  for (const s of [-1, 1]) for (const k of [-0.06, 0, 0.06]) pen.limb(beak, [[s * 0.13 + k, -0.03], [s * 0.13 + k * 1.2, 0.05]], [0.032, 0.026], 0.014);
}

function drawSquirrel(pen: Pen, coat: string, belly: string, nut: string) {
  const { look } = pen;
  pen.blob(deep(look, coat, 0.12), [[-0.1, -0.05], [-0.42, -0.12], [-0.56, -0.5], [-0.36, -0.88], [-0.08, -0.82], [-0.1, -0.62], [-0.28, -0.56], [-0.22, -0.3]]);
  pen.blob(coat, [[0, -0.5], [0.16, -0.34], [0.2, -0.08], [0.1, 0], [-0.14, 0], [-0.18, -0.2]]);
  pen.disc(belly, 0.1, -0.2, 0.08, 0.16);
  pen.blob(coat, [[-0.02, -0.74], [0.1, -0.76], [0.3, -0.6], [0.2, -0.48], [0, -0.46], [-0.08, -0.6]]);
  pen.poly(coat, [[-0.02, -0.72], [0.02, -0.9], [0.1, -0.74]]);
  pen.disc(distinct(coat, [look.ink, look.pale], 90), 0.13, -0.64, 0.032);
  pen.limb(coat, [[0.08, -0.36], [0.28, -0.34]], [0.05, 0.035]);
  pen.ball(nut, 0.36, -0.34, 0.09, 0.11);
  pen.form(deep(look, nut, 0.4), (c) => c.ellipse(0.36, -0.39, 0.1, 0.07, 0, Math.PI, TAU));
}

function drawWoodpecker(pen: Pen, coat: string, cap: string) {
  const { look } = pen;
  pen.limb(look.ink, [[-0.1, 0.1], [-0.28, 0.5]], [0.07, 0.03]);
  pen.blob(coat, [[0.02, -0.3], [0.14, 0], [0.02, 0.26], [-0.16, 0.24], [-0.22, -0.04]]);
  pen.blob(look.pale, [[0.08, -0.12], [0.13, 0.04], [0.04, 0.2], [-0.02, 0]], 0);
  pen.ball(coat, 0.05, -0.34, 0.16, 0.14);
  pen.blob(cap, [[0.14, -0.44], [-0.02, -0.6], [-0.2, -0.52], [-0.1, -0.34]]);
  pen.poly(near(look, 46, 0.75), [[0.18, -0.4], [0.5, -0.33], [0.18, -0.28]], 0.02);
  pen.disc(distinct(coat, [look.pale, look.ink], 90), 0.1, -0.36, 0.035);
  for (const [x, y] of [[0.52, -0.52], [0.6, -0.38], [0.55, -0.18]]) pen.line(near(look, 46, 0.8), 0.035, [x, y], [x + 0.1, y + (y + 0.34) * 0.7]);
}

// scheme-mode: semantic — bg for the evening, foregrounds for bark, leaves and feathers
export const owlTreeKnotwork: PatternGenerator = {
  name: 'owl-tree-knotwork',
  displayName: 'Owl Tree Knotwork',
  description:
    'Old trees made of interlaced branches, with an owl in every loop: one has turned its head too far, one cannot sleep because of a woodpecker, one has tied its feet into the ornament, and a squirrel pays the rent in nuts.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const loopSize = getParam(options, paramDefs, 'loopSize');
    const owls = getParam(options, paramDefs, 'owls');
    const knots = getParam(options, paramDefs, 'treeKnots');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const [slideX, slideY, moonX, firstTrick, firstKind, firstLeaf] = rolls(forkRand(rand), 6);
    const loopAt = forkPlaces(rand);
    const treeAt = forkPlaces(rand);

    ctx.save();
    const { pen, halfX, halfY } = stage(ctx, options, look, 0.27 * loopSize, 40, getParam(options, paramDefs, 'granularity'), 0.026);
    const knot = knotTree([[2, 1], [2, 3, 2], [2, 3, 4, 3]][Math.round(knots) - 1]);
    const across = knot.wide + 0.35;
    const down = knot.tall - 0.35;
    const [ox, oy] = [(slideX - 0.5) * across, 1.75 + (slideY - 0.5) * 0.9 + (Math.round(knots) - 2) * 0.35];

    const sky = night ? toned(look, lerpColor(bg, near(look, 225, 0.2), 0.3), 0.08) : bg;
    const wood = single ? lerpColor(ink, pale, night ? 0.72 : 0.3) : near(look, 26, night ? 0.56 : 0.42);
    const barks = [wood, lerpColor(wood, near(look, 46, 0.6), single ? 0 : 0.4), light(look, wood, 0.16), deep(look, wood, 0.16)];
    const crown = single ? lerpColor(bg, ink, night ? 0.5 : 0.12) : lerpColor(bg, near(look, 140, night ? 0.3 : 0.55), night ? 0.72 : 0.42);
    const crown2 = lerpColor(crown, night ? pale : ink, 0.07);
    const leaves = brights.map((color) => toned(look, color, single ? (night ? 0.5 : 0.45) : night ? 0.5 : 0.46));
    const feathers = brights.map((color) => toned(look, color, single ? (night ? 0.35 : 0.16) : night ? 0.48 : 0.4));
    const land = lerpColor(bg, near(look, 100, night ? 0.24 : 0.6), night ? 0.6 : 0.4);
    const lamp = near(look, 48, 0.86);

    pen.flat(sky, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const rows = [Math.floor((-halfY - oy) / down), Math.ceil((halfY + knot.tall - oy) / down)];
    for (let row = rows[0]; row <= rows[1]; row++) {
      const ground = oy + row * down;
      const shift = ox + (wrap(row, 2) ? across / 2 : 0);
      const [from, to] = [Math.floor((-halfX - shift - across / 2) / across), Math.ceil((halfX - shift + across / 2) / across)];
      pen.form(sky, (c) => {
        const top = ground - down + 0.46;
        c.moveTo(-halfX - 1, ground + 1);
        for (let i = 0; i <= 40; i++) {
          const x = mix(-halfX - 1, halfX + 1, i / 40);
          c.lineTo(x, top + 0.06 * Math.cos(((x - shift) / across) * TAU * 2));
        }
        c.lineTo(halfX + 1, ground + 1);
        c.closePath();
      }, 0.02, deep(look, land, 0.25));
      // Rolling ground, the next row of trees grows in front of it
      pen.form(land, (c) => {
        c.moveTo(-halfX - 1, ground + down);
        for (let i = 0; i <= 40; i++) {
          const x = mix(-halfX - 1, halfX + 1, i / 40);
          c.lineTo(x, ground - 0.16 - 0.1 * Math.cos(((x - shift) / across) * TAU));
        }
        c.lineTo(halfX + 1, ground + down);
        c.closePath();
      }, 0.02, deep(look, land, 0.25));
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        const [kindRoll, lampRoll, squirrelRoll] = rolls(treeAt(row, col), 3);
        pen.at(x, ground, 1, (tree) => {
          // Dense leaves behind the branches
          const middle = -knot.tall + (knot.tall - 1.25) / 2;
          const [cw, ch] = [knot.wide / 2 + 0.02, (knot.tall - 1.05) / 2 + 0.06];
          const puffs = 9 + Math.round(knots) * 3;
          tree.form(crown, (c) => {
            for (let i = 0; i < puffs; i++) {
              const [a, b] = [(i / puffs) * TAU, ((i + 1) / puffs) * TAU];
              const [p, q, m] = [[Math.cos(a) * cw, middle + Math.sin(a) * ch], [Math.cos(b) * cw, middle + Math.sin(b) * ch], [Math.cos((a + b) / 2) * cw * 1.16, middle + Math.sin((a + b) / 2) * ch * 1.18]];
              if (i === 0) c.moveTo(p[0], p[1]);
              c.quadraticCurveTo(m[0], m[1], q[0], q[1]);
            }
            c.closePath();
          }, 0.03, deep(look, crown, 0.3));
          for (const [lx, ly] of knot.loops) tree.disc(crown2, lx, ly, RING - 0.02);
          // Leaves in the gaps between the loops
          const gaps = new Map<string, Dot>();
          for (const [lx, ly] of knot.loops) for (const [dx, dy] of [[STEP / 2, 0], [-STEP / 2, 0], [0, STEP / 2], [0, -STEP / 2]]) gaps.set(`${Math.round((lx + dx) * 10)},${Math.round((ly + dy) * 10)}`, [lx + dx, ly + dy]);
          let g = 0;
          for (const [gx, gy] of gaps.values()) {
            const tone = leaves[wrap(g++ + Math.floor(firstLeaf * 7) + col, leaves.length)];
            const out = Math.atan2(gy - middle, gx);
            for (const k of [-0.75, 0, 0.75]) {
              const [tx, ty] = polar(k ? 0.28 : 0.35, out + k * 1.1, gx, gy);
              const [nx, ny] = polar(0.11, out + k * 1.1 + Math.PI / 2);
              const [mx, my] = [(gx + tx) / 2, (gy + ty) / 2];
              tree.form(k ? tone : light(look, tone, 0.18), (c) => {
                c.moveTo(gx, gy);
                c.quadraticCurveTo(mx + nx, my + ny, tx, ty);
                c.quadraticCurveTo(mx - nx, my - ny, gx, gy);
              }, 0.02);
              if (tree.pixel > 60) tree.line(deep(look, tone, 0.4), 0.014, [gx, gy], [mix(gx, tx, 0.75), mix(gy, ty, 0.75)]);
            }
          }
          drawKnot(tree, knot, barks);
          // One owl to a loop
          const tricks: readonly Trick[] = ['sit', 'turned', 'awake', 'wink', 'tied', 'sit', 'sleep', 'pair', 'read'];
          knot.loops.forEach(([lx, ly], i) => {
            const [there, kind, tint, tint2, ears] = rolls(loopAt(row, col, i), 5);
            const serial = i + (col + row * 3) * 5 + Math.floor(firstTrick * 9);
            const seat = ly + RING - 0.1;
            if (there >= owls && i % 3 !== 0) {
              // An empty loop has a lamp
              tree.line(deep(look, wood, 0.6), 0.03, [lx, ly - RING + 0.08], [lx, ly - 0.2]);
              tree.disc(withAlpha(lamp, 0.28), lx, ly, 0.33);
              tree.ball(lamp, lx, ly, 0.15, 0.2);
              for (const y of [-0.2, 0.2]) tree.box(deep(look, wood, 0.5), lx - 0.1, ly + y - 0.03, 0.2, 0.06, 0.02, 0.015);
              return;
            }
            const trick = tricks[wrap(serial * 2, tricks.length)];
            const at = Math.floor(tint * feathers.length);
            const pickOwl = (more: number): Plumage => {
              const body = feathers[wrap(at + more, feathers.length)];
              const belly = distinct(body, [light(look, body, 0.68), pale, ink], 80);
              const disc = lerpColor(light(look, body, 0.8), pale, 0.4);
              const mark = distinct(belly, [feathers[wrap(at + 1 + Math.floor(tint2 * 3), feathers.length)], body, ink], 80);
              return { body, belly, mark, disc, beak: distinct(body, [near(look, 44, 0.72), pale, ink], 70), eye: distinct(disc, [near(look, 46, 0.78), pale], 40), kind: wrap(serial + Math.floor(firstKind * 8) + more + Math.floor(kind * 2), 8), ears: ears < 0.5 };
            };
            if (trick === 'pair') {
              tree.at(lx - 0.15, seat, 0.6, (owl) => drawOwl(owl, pickOwl(0), 'sit', barks[1]), -0.08);
              tree.at(lx + 0.19, seat - 0.02, 0.46, (owl) => drawOwl(owl, pickOwl(1), 'sleep', leaves[0]), -0.12);
            } else tree.at(lx, seat, trick === 'tied' ? 0.66 : 0.75, (owl) => drawOwl(owl, pickOwl(0), trick, trick === 'sleep' ? leaves[wrap(at + 2, leaves.length)] : barks[1]));
            if (trick === 'awake') tree.at(lx - RING - 0.12, ly - 0.02, 0.56, (bird) => drawWoodpecker(bird, single ? lerpColor(ink, pale, 0.25) : ink === bg ? deep(look, pale, 0.6) : lerpColor(ink, pale, 0.12), near(look, 4, 0.48)));
          });
          // The foot of the tree
          if (squirrelRoll < 0.75) tree.at(kindRoll < 0.5 ? -0.75 : 0.75, 0.0, 0.62, (one) => drawSquirrel(one, near(look, 16, 0.5), light(look, near(look, 16, 0.5), 0.7), near(look, 34, 0.5)), 0, kindRoll >= 0.5);
          if (lampRoll < 0.8) {
            const lx = (kindRoll < 0.5 ? 1 : -1) * (across / 2 - 0.35);
            tree.disc(withAlpha(lamp, night ? 0.2 : 0.4), lx, -0.92, 0.42);
            tree.box(deep(look, wood, 0.55), lx - 0.035, -0.75, 0.07, 0.9, 0.02);
            tree.box(lamp, lx - 0.13, -1.08, 0.26, 0.32, 0.05);
            tree.poly(deep(look, wood, 0.55), [[lx - 0.19, -1.07], [lx + 0.19, -1.07], [lx, -1.25]]);
            for (const s of [-0.42, 0.42]) tree.limb(near(look, 110, 0.46), [[lx + s, 0.02], [lx + s * 1.2, -0.2]], [0.05, 0.01]);
          }
        });
      }
      // Moon between the crowns
      const moon = shift + (Math.floor((moonX - 0.5) * 3) + 0.5) * across;
      if (row === 0) pen.at(moon, ground - knot.tall * 0.42, 0.8, (m) => {
        m.disc(withAlpha(lamp, 0.25), 0, 0, 0.5);
        m.ball(light(look, lamp, 0.4), 0, 0, 0.36, 0.36, 0, 0.02);
        for (const [a, b, r] of [[-0.12, -0.1, 0.07], [0.12, 0.08, 0.09], [-0.08, 0.17, 0.04]]) m.disc(lerpColor(lamp, ink, 0.12), a, b, r);
      });
    }
    ctx.restore();
  },
};
