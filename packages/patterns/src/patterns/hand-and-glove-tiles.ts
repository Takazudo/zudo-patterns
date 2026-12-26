import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'gloves', label: 'Glove Patterns', min: 0.2, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'gestures', label: 'Gestures', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── The tiling: hands point up, gloves point down, and all edges are shared. One unit is a finger wide. ─────────

/** From one hand to the next, and from one row of hands to the next */
const WIDE = 8;
const HIGH = 15.7;
/** Each row of hands stands three fingers further to the left than the row below */
const STEP = -3;
const TIPS = [3.5, 4.6, 4.8, 4.1] as const;
const GAPS = [0.15, -0.1, 0.05, 0.5] as const;

const moved = (points: readonly Dot[], x: number, y = 0) => points.map(([a, b]): Dot => [a + x, b + y]);

/** The edge between fingers of a hand and of a glove, for the four fingers of the hand at x = 0 */
const FINGERS: readonly (readonly Dot[])[] = TIPS.map((tip, k) => {
  const x = -3 + k * 2;
  return [[x - 0.56, 1.1], [x - 0.52, tip - 1], [x - 0.36, tip - 0.3], [x, tip], [x + 0.36, tip - 0.3], [x + 0.52, tip - 1], [x + 0.56, 1.1], [x + 0.68, GAPS[k] + 0.28], [x + 1, GAPS[k]], [x + 1.32, GAPS[k] + 0.28]];
});
const TEETH = FINGERS.flat();
/** Between two hands: the thumb of the left one lies in the palm of the right one */
const HAND_SIDE: readonly Dot[] = [[4.08, -0.3], [4.4, -0.72], [5.1, -0.8], [5.85, -0.62], [6.2, -1.1], [5.9, -1.75], [5.0, -2.05], [4.25, -2.7], [4, -3.4]];
const GLOVE_SIDE: readonly Dot[] = [[5.06, 4.5], [5.3, 5.12], [6.0, 5.3], [6.8, 5.12], [7.15, 5.65], [6.8, 6.3], [5.9, 6.65], [5.2, 7.3], [5, 8.1]];
/** The wrist of a hand between the cuffs of two gloves, from right to left */
const WRIST: readonly Dot[] = [[4, -4], [2.5, -4], [2.12, -4.25], [2.05, -6.6], [1.7, -7], [-1.7, -7], [-2.05, -6.6], [-2.12, -4.25], [-2.5, -4], [-4, -4]];

const HAND: readonly Dot[] = [...TEETH.slice(0, -1), ...HAND_SIDE, ...WRIST, ...moved(HAND_SIDE, -WIDE).reverse(), [-4, GAPS[3]], [-3.68, GAPS[3] + 0.28]];
const GLOVE: readonly Dot[] = [
  ...TEETH.slice(3),
  ...moved(TEETH.slice(0, 4), WIDE),
  ...GLOVE_SIDE,
  // The cuff lies between the wrists of the hands above
  [5, 8.7], [3.3, 8.7], [2.95, 9.1], [2.88, 11.45], [2.5, 11.7], [-0.5, 11.7], [-0.88, 11.45], [-0.95, 9.1], [-1.3, 8.7], [-3, 8.7],
  ...moved(GLOVE_SIDE, -WIDE).reverse(),
];

const trace = (points: readonly Dot[]) => (c: Ctx) => {
  // Halfway points keep the curve inside its corners, so that neighbours fit
  const last = points.length - 1;
  c.moveTo(...between(points[last], points[0], 0.5));
  points.forEach((point, i) => c.quadraticCurveTo(...point, ...between(point, points[i === last ? 0 : i + 1], 0.5)));
  c.closePath();
};

interface Tile {
  pen: Pen;
  look: Look;
  base: string;
  /** Two more colours that stand out from the base */
  one: string;
  two: string;
  colors: readonly string[];
}

const heart = (pen: Pen, color: string, x: number, y: number, r: number, rim = 0) => pen.form(color, (c) => {
  c.moveTo(x, y - r * 0.9);
  c.bezierCurveTo(x - r * 1.5, y + r * 0.1, x - r * 0.8, y + r * 1.15, x, y + r * 0.45);
  c.bezierCurveTo(x + r * 0.8, y + r * 1.15, x + r * 1.5, y + r * 0.1, x, y - r * 0.9);
}, rim);

const zigzag = (pen: Pen, color: string, width: number, y: number, size: number, high: number) =>
  pen.line(color, width, ...Array.from({ length: Math.ceil(12 / size) + 1 }, (_, i): Dot => [-4 + i * size, y + (i % 2 ? high : 0)]));

/** What the gloves are made of. The glove hangs from y = 11.7 down to its finger tips at 0. */
const KNITS: readonly ((tile: Tile) => void)[] = [
  ({ pen, one }) => { for (let y = 0.4; y < 9; y += 1.5) pen.flat(one, -4, y, 12, 0.7); },
  ({ pen, one, two }) => {
    for (const y of [0.9, 4.4, 7.9]) zigzag(pen, one, 0.34, y, 0.62, 0.8);
    for (const y of [2.6, 6.1]) for (let x = -3; x < 8; x += 1) pen.disc(two, x, y + 0.4, 0.2);
  },
  ({ pen, one }) => { for (let j = 0; j < 8; j++) for (let i = 0; i < 9; i++) pen.disc(one, -3.4 + i * 1.25 + (j % 2) * 0.62, 0.7 + j * 1.15, 0.3); },
  ({ pen, look, base }) => { // Leather with seams and a button
    const seam = light(look, base, 0.55);
    for (const x of [-1, 1, 3]) for (let y = 4.9; y < 7.2; y += 0.42) pen.line(seam, 0.1, [x, y], [x, y + 0.2]);
    for (const x of [-2, 0, 2, 4]) for (let y = 0.8; y < 4; y += 0.42) pen.line(seam, 0.08, [x + 0.3, y], [x + 0.3, y + 0.2]);
    pen.ball(near(look, 45, 0.7), 1, 8.4, 0.42, 0.42, 0, 0.09);
    for (const [a, b] of [[-0.12, 0], [0.12, 0]]) pen.disc(look.ink, 1 + a, 8.4 + b, 0.06);
  },
  ({ pen, look, base }) => { // Lace
    const thread = distinct(base, [look.pale, look.ink], 80);
    for (let i = -12; i < 14; i++) {
      pen.line(thread, 0.09, [i * 0.9, 0], [i * 0.9 + 9, 9]);
      pen.line(thread, 0.09, [i * 0.9, 0], [i * 0.9 - 9, 9]);
    }
    for (const [x, y] of [[1, 6.4], [-1.2, 7.2], [3.2, 7.2]]) for (let i = 0; i < 6; i++) pen.disc(thread, ...polar(0.42, (i / 6) * TAU, x, y), 0.26);
  },
  ({ pen, one }) => { for (let j = 0; j < 10; j++) for (let i = 0; i < 13; i++) if ((i + j) % 2) pen.flat(one, -4 + i * 0.95, j * 0.95, 0.95, 0.95); },
  ({ pen, one, two }) => {
    for (let j = 0; j < 4; j++) for (let i = 0; i < 5; i++) heart(pen, (i + j) % 2 ? one : two, -3 + i * 2 + (j % 2), 1.2 + j * 2.1, 0.55);
  },
  ({ pen, look, base }) => { // Cables
    const cord = light(look, base, 0.34);
    for (const x of [-2, 0, 2, 4]) for (let y = 0.2; y < 9; y += 1.1) for (const s of [-1, 1]) pen.curve(cord, 0.2, [[x - s * 0.3, y], [x + s * 0.12, y + 0.5], [x + s * 0.3, y + 1.1]]);
  },
  ({ pen, one, two }) => { // Diamonds
    for (let j = 0; j < 5; j++) for (let i = 0; i < 5; i++) {
      const [x, y] = [-3 + i * 2 + (j % 2), 0.6 + j * 2];
      pen.facet((i + j) % 2 ? one : two, [x, y - 1], [x + 0.8, y], [x, y + 1], [x - 0.8, y]);
    }
  },
  ({ pen, one, two }) => { // Snow
    for (const [x, y, r] of [[1, 6.6, 1.15], [-2.1, 6.4, 0.6], [4, 6.5, 0.6], [-2, 1.6, 0.4], [0, 2.6, 0.4], [2, 1.6, 0.4], [4, 2.6, 0.4]]) for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI + 0.52;
      pen.line(one, r * 0.18, polar(r, a, x, y), polar(-r, a, x, y));
      for (const s of [-1, 1]) if (r > 0.5) pen.disc(two, ...polar(s * r * 0.75, a, x, y), r * 0.15);
    }
    for (const y of [4.7, 8.5]) for (let x = -3.6; x < 7; x += 0.7) pen.flat(two, x, y, 0.34, 0.24);
  },
];

/** Eyes, mouth and cheeks on a palm. `up` is 1 for hands and -1 for the gloves, which hang head down. */
function face(pen: Pen, look: Look, base: string, x: number, y: number, mood: 'glad' | 'shy' | 'sleep') {
  const mark = contrastingColor(base, [look.ink, look.pale]);
  const blush = look.single ? lerpColor(base, mark, 0.25) : lerpColor(base, near(look, 4, 0.6), 0.6);
  for (const s of [-1, 1]) {
    pen.disc(blush, x + s * 1.05, y + 0.42, 0.34, 0.22);
    if (mood === 'glad') pen.disc(mark, x + s * 0.55, y - 0.05, 0.17, 0.24);
    else pen.arc(mark, 0.16, x + s * 0.55, y - 0.1, 0.24, 0.25, Math.PI - 0.25);
  }
  if (mood === 'shy') pen.arc(mark, 0.15, x, y + 0.85, 0.28, Math.PI + 0.3, TAU - 0.3);
  else pen.arc(mark, 0.16, x, y + 0.3, 0.36, 0.3, Math.PI - 0.3);
}

const across = (pen: Pen, color: string, finger: number, y: number, high = 0.42) => {
  const x = -3 + finger * 2;
  pen.box(color, x - 0.64, y, 1.28, high, 0.1, 0.09);
};

/** What the hands wear and do. Their finger tips are at y = 4.8, the wrist at -7. */
const GESTURES: readonly ((tile: Tile) => void)[] = [
  ({ pen, look, colors }) => { // Six rings
    const gold = near(look, 45, 0.72);
    [[0, 1.5], [1, 1.4], [1, 2.3], [2, 1.5], [3, 1.6], [3, 2.4]].forEach(([k, y], i) => {
      across(pen, gold, k, y, 0.32);
      if (i % 2) pen.poly(colors[i % colors.length], [[-3 + k * 2, y + 0.62], [-2.62 + k * 2, y + 0.18], [-3 + k * 2, y - 0.24], [-3.38 + k * 2, y + 0.18]], 0.08);
      else pen.ball(colors[i % colors.length], -3 + k * 2, y + 0.16, 0.3, 0.3, 0, 0.08);
    });
  },
  ({ pen, look, colors }) => { // A watch and a plaster
    pen.box(colors[0], -2.4, -4.1, 4.8, 0.8, 0.1, 0.1);
    pen.ball(look.pale, 0, -3.7, 0.95, 0.95, 0, 0.16);
    pen.line(look.ink, 0.14, [0, -3.15], [0, -3.7], [0.42, -3.9]);
    pen.box(light(look, near(look, 30, 0.7), 0.3), -1.62, 1.9, 1.26, 0.8, 0.2, 0.09);
    for (const x of [-1.15, -0.85]) pen.disc(look.ink, x, 2.3, 0.06);
  },
  ({ pen, colors, base, look }) => { // Finger puppets
    [0, 1, 2, 3].forEach((k) => {
      const [x, y] = [-3 + k * 2, TIPS[k] - 1.5];
      const mark = contrastingColor(base, [look.ink, look.pale]);
      for (const s of [-1, 1]) pen.disc(mark, x + s * 0.2, y + 0.55, 0.075, 0.11);
      pen.at(x, y + 0.32, 1, (p) => p.arc(mark, 0.08, 0, 0, 0.17, Math.PI + 0.4, TAU - 0.4));
      across(pen, colors[k % colors.length], k, y - 0.85, 0.6);
      pen.facet(colors[(k + 1) % colors.length], [x - 0.42, y + 1.05], [x + 0.42, y + 1.05], [x, y + 1.85]);
    });
  },
  ({ pen, look, base }) => { // Painted with flowers and dots
    const dye = distinct(base, [near(look, 10, 0.32), look.ink, look.pale], 90);
    for (let i = 0; i < 8; i++) pen.disc(dye, ...polar(0.85, (i / 8) * TAU, 0, -1.6), 0.27);
    pen.arc(dye, 0.13, 0, -1.6, 0.5, 0, TAU);
    pen.disc(dye, 0, -1.6, 0.2);
    for (let i = 0; i < 12; i++) pen.disc(dye, ...polar(1.45, (i / 12) * TAU, 0, -1.6), 0.11);
    for (const k of [0, 1, 2, 3]) for (const y of [1.2, 1.75, 2.3]) pen.disc(dye, -3 + k * 2, y, 0.13);
  },
  ({ pen, look, base }) => face2(pen, look, base),
  ({ pen, look, colors }) => { // Threads and bracelets
    for (const [i, y] of [-4.0, -3.45, -2.95].entries()) {
      pen.box(colors[i % colors.length], -3.1, y, 6.2, 0.36, 0.1, 0.08);
      for (let x = -2.6; x < 3; x += 0.65) pen.disc(look.pale, x, y + 0.18, 0.09);
    }
    heart(pen, colors[1 % colors.length], 0, -1.2, 0.75, 0.09);
  },
];

function face2(pen: Pen, look: Look, base: string) {
  pen.at(0, -1.3, 1, (p) => {
    p.ctx.scale(1, -1);
    face(p, look, base, 0, 0, 'glad');
  });
}

// scheme-mode: semantic — bg for sleeves and joints, foregrounds for gloves and rings, natural tones for hands
export const handAndGloveTiles: PatternGenerator = {
  name: 'hand-and-glove-tiles',
  displayName: 'Hand and Glove Tiles',
  description:
    'Every hand finds its glove, and together they leave no gap: a hand wears six rings, a glove has a hole and is ashamed, one hugs all fingers, two left ones have married, one gives a flower over the edge, and a paw is there too.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const gloves = getParam(options, paramDefs, 'gloves');
    const gestures = getParam(options, paramDefs, 'gestures');
    const look = lookOf(bg, fgColors);
    const { brights, ink, pale, night, single, skins } = look;
    const [slideX, slideY, firstKnit, firstGesture] = rolls(forkRand(rand), 4);
    const handAt = forkPlaces(rand);
    const gloveAt = forkPlaces(rand);

    ctx.save();
    const { pen, halfX, halfY } = stage(ctx, options, look, 0.041 * tileSize, 8.6 * tileSize, getParam(options, paramDefs, 'granularity'), 0.15);
    pen.flat(ink, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const yarns = brights.map((color) => toned(look, color, single ? (night ? 0.2 : 0.34) : 0.42));
    const colors = brights.map((color) => toned(look, color, 0.62));
    const [ox, oy] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    const extras: (() => void)[] = [];

    // The picture looks down on y, the tiles count upwards
    pen.ctx.scale(1, -1);
    for (let row = Math.floor((-halfY - oy) / HIGH) - 1; row * HIGH + oy < halfY + 8; row++) {
      const start = ox + row * STEP;
      const y = oy + row * HIGH;
      for (let col = Math.floor((-halfX - start) / WIDE) - 1; col * WIDE + start < halfX + 5; col++) {
        const x = start + col * WIDE;
        const [skin, sleeve, there, varnish] = rolls(handAt(row, col), 4);
        const [yarn, plain, second, third, event] = rolls(gloveAt(row, col), 5);
        const serial = col * 2 + row * 3;

        // A hand, or once in a while a paw
        if (y - 7.2 < halfY && y + 5 > -halfY) pen.at(x, y, 1, (p) => {
          const paw = wrap(serial + Math.floor(firstGesture * 11), 11) === 4;
          const base = paw ? near(look, 32, 0.6) : skins[Math.floor(skin * skins.length)];
          const cloth = colors[Math.floor(sleeve * colors.length)];
          const line = deep(look, base, 0.42);
          p.form(base, trace(HAND));
          p.clip(trace(HAND), () => {
            p.box(cloth, -2.6, -7.4, 5.2, 2.6, 0, 0.13);
            for (const sx of [-1.4, 0, 1.4]) p.line(deep(look, cloth, 0.4), 0.1, [sx, -7], [sx, -5.4]);
            if (!paw) {
              for (const k of [0, 1, 2, 3]) {
                const fx = -3 + k * 2;
                const nail = varnish < 0.45 ? colors[Math.floor(varnish * 2.2 * colors.length)] : lerpColor(base, pale, 0.6);
                p.box(nail, fx - 0.3, TIPS[k] - 0.98, 0.6, 0.74, [0.12, 0.12, 0.3, 0.3], 0.07);
                for (const ky of [1.9, 2.2]) if (ky < TIPS[k] - 1.3) p.line(line, 0.08, [fx - 0.24, ky], [fx + 0.24, ky]);
                p.arc(line, 0.1, fx * 0.94, 0.0, 0.42, 0.5, Math.PI - 0.5);
              }
              p.box(lerpColor(base, pale, 0.6), 5.35, -1.42, 0.62, 0.5, 0.2, 0.07);
              p.curve(line, 0.1, [[3.4, -0.8], [3.0, -1.7], [3.3, -2.7]]);
            }
          });
          const tile: Tile = { pen: p, look, base, one: colors[0], two: pale, colors: colors.map((_, i) => colors[(i + Math.floor(sleeve * colors.length) + 1) % colors.length]) };
          if (paw) {
            const pad = distinct(base, [near(look, 5, 0.66), pale, ink], 70);
            for (const k of [0, 1, 2, 3]) p.disc(pad, -3 + k * 2, TIPS[k] - 1.2, 0.34, 0.5);
            p.blob(pad, [[0, -0.4], [1.3, -1.0], [1.7, -2.4], [0.7, -2.6], [0, -2.3], [-0.7, -2.6], [-1.7, -2.4], [-1.3, -1.0]], 0);
            for (const [a, b] of [[-3, -2.6], [2.9, -3], [-2.8, -1], [3, -1.2]]) p.line(deep(look, base, 0.3), 0.12, [a - 0.2, b + 0.3], [a, b], [a + 0.2, b + 0.3]);
          } else if (there < gestures) {
            const kind = wrap(serial + Math.floor(firstGesture * 7), GESTURES.length + 1);
            if (kind < GESTURES.length) GESTURES[kind](tile);
            else extras.push(() => pen.at(x, y, 1, (q) => { // A flower over the edge
              const petal = tile.colors[0];
              q.curve(deep(look, near(look, 125, 0.42), 0.3), 0.34, [[2.4, -3.4], [3.2, -0.6], [4.3, 2.4], [5.2, 5.4]]);
              q.curve(near(look, 125, 0.5), 0.2, [[2.4, -3.4], [3.2, -0.6], [4.3, 2.4], [5.2, 5.4]]);
              q.blob(near(look, 125, 0.5), [[3.5, 0], [4.3, -0.1], [5.1, 0.7], [4.2, 0.8]], 0.1);
              for (let i = 0; i < 7; i++) q.ball(petal, ...polar(0.98, (i / 7) * TAU, 5.3, 5.9), 0.62, 0.62, 0, 0.13);
              q.ball(near(look, 48, 0.75), 5.3, 5.9, 0.62, 0.62, 0, 0.1);
            }));
          }
        });

        // The glove above it
        if (y < halfY && y + 11.9 > -halfY) pen.at(x, y, 1, (p) => {
          const base = yarns[Math.floor(yarn * yarns.length)];
          const one = distinct(base, [colors[Math.floor(second * colors.length)], ...colors, pale, ink], 88);
          const two = distinct(base, [third < 0.6 ? pale : colors[Math.floor(third * colors.length)], pale, ink], 88);
          const tile: Tile = { pen: p, look, base, one, two, colors };
          const kind = wrap(serial + Math.floor(firstKnit * KNITS.length), KNITS.length);
          const story = plain < gloves ? wrap(serial * 3 + Math.floor(event * 2) + Math.floor(firstKnit * 13), 13) : 12;
          const quiet = story < 3;
          p.form(base, trace(GLOVE));
          p.clip(trace(GLOVE), () => {
            if (plain < gloves && !quiet) KNITS[kind](tile);
            else for (const gx of [-2, 0, 2, 4]) p.line(light(look, base, 0.24), 0.16, [gx, 1], [gx, 4]);
            // A ribbed cuff
            const cuff = quiet || plain >= gloves ? light(look, base, 0.25) : one;
            p.box(cuff, -1.4, 9.2, 4.8, 2.8, 0, 0.13);
            for (let gx = -0.6; gx < 3; gx += 0.55) p.line(deep(look, cuff, 0.4), 0.11, [gx, 9.4], [gx, 11.6]);
          });
          p.at(1, 6.7, 1, (q) => {
            q.ctx.scale(1, -1);
            if (story === 0) { // Hugs all fingers
              face(q, look, base, 0, 0.2, 'sleep');
              for (const s of [-1, 1]) q.curve(light(look, base, 0.45), 0.34, [[s * 2.9, 0.3], [s * 2.6, 2.0], [s * 0.5, 2.6]]);
              heart(q, one, 0, -1.6, -0.5);
            } else if (story === 1) { // Ashamed of the hole
              face(q, look, base, 0, -0.5, 'shy');
              const skinTone = skins[Math.floor(third * skins.length)];
              q.blob(skinTone, [[-1.1, 1.6], [-0.3, 1.25], [0.7, 1.5], [1.2, 2.1], [0.5, 2.7], [-0.6, 2.6]], 0.14);
              for (const [a, b, c, d] of [[-1.1, 1.6, -1.6, 1.2], [1.2, 2.1, 1.9, 2.1], [-0.6, 2.6, -1.0, 3.1]]) q.curve(light(look, base, 0.5), 0.13, [[a, b], [(a + c) / 2 + 0.1, (b + d) / 2], [c, d]]);
            } else if (story === 2) { // Married to the one next door
              face(q, look, base, 0, 0.1, 'glad');
              q.box(near(look, 45, 0.72), 0.36, 3.1, 1.28, 0.34, 0.1, 0.09);
              extras.push(() => {
                heart(pen, near(look, 4, 0.52), x + 5, y + 8.0, 0.95, 0.15);
              });
            }
          });
        });
      }
    }
    for (const draw of extras) draw();
    ctx.restore();
  },
};
