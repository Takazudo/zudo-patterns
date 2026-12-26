import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bandWidth', label: 'Band Width', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'knotPattern', label: 'Knot Pattern', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'friends', label: 'Friends', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.75 }),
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

/** Clothes for one person. They stand out from the skin and from what lies behind. */
function wearOf(look: Look, rand: Rand, behind: string, colors: readonly string[] = look.brights): Wear {
  const { ink, pale } = look;
  const own = rolls(rand, 13);
  const skin = pick(look.skins, own[0]);
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = [...colors.slice(Math.floor(own[1] * colors.length)), ...colors, pale, ink].filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const top = distinct(skin, [...pool, pale, ink], 85);
  const low = distinct(top, [...pool.slice(Math.floor(own[2] * 3)), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pale, ink], 85);
  const hair = distinct(skin, [own[3] < 0.12 ? lerpColor(ink, pale, 0.72) : pick(look.hairs, own[4]), ...look.hairs, ink], 60);
  return {
    skin,
    hair,
    top,
    low,
    trim: distinct(top, [pick(colors, own[5]), pale, ink], 85),
    shoe: distinct(behind, [distinct(low, [ink, pick(colors, own[6]), pale], 60), ink, pale], 60),
    hat: 'none',
    hatColor: distinct(hair, [pick(colors, own[7]), ...colors, pale], 85),
    style: Math.floor(own[8] * 8),
    cloth: Math.floor(own[9] * 5),
    legs: own[10] < 0.3 ? 'skirt' : own[10] < 0.5 ? 'shorts' : 'trousers',
    sleeve: own[11] < 0.4 ? 0.45 : 0.95,
    build: 0.9 + own[12] ** 2 * 0.42,
    child: false,
  };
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

/** Poses of a person who is one unit tall. The far hand and foot come first; y = 0 is the ground or the seat. */
const STANCES = {
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.46], [0.24, -1.02]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'laugh' },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.48], [0.3, -0.9]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  offer: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.27, -0.6], [0.29, -0.62]], feet: [[-0.09, 0], [0.09, 0]] },
  lift: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.17, -1.03], [0.2, -1.0]], feet: [[-0.09, 0], [0.09, 0]], arms: [-1, -1], nod: -0.15 },
  /** On a seat or an edge, the legs hang down */
  sit: { hip: [0, -0.06], neck: [-0.01, -0.4], hands: [[0.2, -0.22], [0.2, -0.26]], feet: [[0.26, 0.2], [0.2, 0.22]] },
  sitWave: { hip: [0, -0.06], neck: [-0.02, -0.4], hands: [[0.16, -0.12], [0.18, -0.66]], feet: [[0.27, 0.2], [0.19, 0.22]], arms: [1, -1], mood: 'laugh' },
  kneel: { hip: [-0.06, -0.2], neck: [0.04, -0.52], hands: [[0.27, -0.2], [0.3, -0.24]], feet: [[-0.2, -0.02], [-0.25, 0]], nod: 0.18 },
} as const satisfies Record<string, Pose>;

interface Things {
  white: string;
  red: string;
  blue: string;
  gold: string;
  green: string;
  plum: string;
  coral: string;
  coal: string;
  wood: string;
  ground: string;
  chalk: string;
  shade: string;
  yarns: readonly (readonly string[])[];
}

// ── Knots ─────────

/** Which of four colours a knot gets, from its place along the band and across it */
type Weave = (along: number, across: number, count: number) => number;
const fold = (value: number, count: number) => Math.abs(wrap(value, count * 2) - count);

/** From easy to rich, as a beginner learns them */
const WEAVES: readonly Weave[] = [
  // Slanting stripes, arrows, stairs, zigzag
  (i, j) => Math.floor(wrap(i + j, 12) / 3),
  (i, j, n) => Math.floor(wrap(i + Math.abs(j - (n - 1) / 2), 12) / 3),
  (i, j) => wrap(Math.floor(i / 3) + Math.floor(j / 2), 4),
  (i, j, n) => Math.floor(wrap(j - fold(i, n - 1) + 40, 8) / 2),
  // Diamonds
  (i, j, n) => {
    const d = Math.abs(wrap(i, 12) - 6) + Math.abs(j - (n - 1) / 2) * 1.5;
    return d < 1.6 ? 3 : d < 3.4 ? 2 : d < 5.2 ? 1 : 0;
  },
  // Waves
  (i, j, n) => {
    const y = (n - 1) / 2 + Math.sin(i * 0.52) * (n / 2 - 1.4);
    return Math.abs(j - y) < 0.9 ? 3 : j > y ? 1 : 0;
  },
  // Hearts
  (i, j, n) => {
    const [x, y] = [wrap(i, 11) - 4, Math.abs(j - (n - 1) / 2)];
    const heart = (x >= 0 && x <= 4 && y <= 4.2 - x * 0.98 + 0.2 && !(x < 1 && y < 0.6)) || (x === -1 && y > 0.6 && y < 3);
    return heart ? 3 : j === 0 || j === n - 1 ? 1 : 0;
  },
  // Two bands that cross
  (i, j, n) => {
    const [a, b] = [fold(i, n - 1), n - 1 - fold(i, n - 1)];
    return Math.abs(j - a) < 1 ? 3 : Math.abs(j - b) < 1 ? 2 : (j > Math.min(a, b) && j < Math.max(a, b)) ? 1 : 0;
  },
  // Arrows with tails
  (i, j, n) => {
    const x = wrap(i, 14);
    const y = Math.abs(j - (n - 1) / 2);
    return (x < 8 && y < 0.8) || (x >= 5 && x < 11 && y <= 10 - x) ? 3 : (x > 11 || j === 0 || j === n - 1) ? 1 : 0;
  },
  // Steps with a core
  (i, j, n) => {
    const x = Math.abs(wrap(i, 12) - 6);
    const y = Math.abs(j - (n - 1) / 2);
    return Math.max(Math.ceil(x / 2), Math.ceil(y)) <= 1 ? 2 : x / 2 + y < 3.6 ? 3 : x / 2 + y < 4.8 ? 1 : 0;
  },
  // Flowers
  (i, j, n) => {
    const [x, y] = [wrap(i, 10) - 4.5, j - (n - 1) / 2];
    const r = Math.hypot(x, y);
    return r < 1.2 ? 2 : r < 3.4 && Math.abs(Math.abs(x) - Math.abs(y)) > 0.7 ? 3 : r < 3.4 ? 1 : 0;
  },
  // Checks inside a rail
  (i, j, n) => (j === 0 || j === n - 1 ? 3 : (Math.floor(i / 2) + Math.floor((j - 1) / 2)) % 2 ? 1 : wrap(i, 8) < 4 ? 0 : 2),
];

interface Strand {
  dots: Dot[];
  /** Length along the line, counted from its fixed point */
  at: number[];
}

/** Length is counted from the dot with the given number, so it stays the same on a wider canvas */
function measure(dots: Dot[], fixed = 0): Strand {
  const at = [0];
  for (let i = 1; i < dots.length; i++) at.push(at[i - 1] + Math.hypot(dots[i][0] - dots[i - 1][0], dots[i][1] - dots[i - 1][1]));
  const zero = at[Math.max(0, Math.min(at.length - 1, fixed))];
  return { dots, at: at.map((value) => value - zero) };
}

interface Style {
  weave: Weave;
  colors: readonly string[];
}

const COUNT = 8;

/** A band of knots along a line. `styleOf` tells the look at a place along it. */
function drawBand(pen: Pen, { dots, at }: Strand, half: number, styleOf: (length: number) => Style, seen: (x: number, y: number) => boolean = () => true) {
  const { ctx, look, pixel } = pen;
  const base = deep(look, styleOf(0).colors[0], 0.62);
  const line = (c: Ctx) => dots.forEach((dot, i) => (i ? c.lineTo(...dot) : c.moveTo(...dot)));
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  for (const [color, wide] of [[withAlpha(look.ink, 0.2), half * 2 + 0.16], [base, half * 2 + 0.05]] as const) {
    ctx.save();
    if (wide > half * 2 + 0.1) ctx.translate(0.05, 0.1);
    ctx.strokeStyle = color;
    ctx.lineWidth = wide;
    ctx.beginPath();
    line(ctx);
    ctx.stroke();
    ctx.restore();
  }
  const step = (half * 2) / COUNT;
  const heaps = new Map<string, number[]>();
  let k = 0;
  for (let i = Math.ceil(at[0] / step); i < at[at.length - 1] / step; i++) {
    const s = i * step;
    while (k < at.length - 2 && at[k + 1] < s) k++;
    const t = (s - at[k]) / Math.max(1e-6, at[k + 1] - at[k]);
    const [x, y] = between(dots[k], dots[k + 1], t);
    if (!seen(x, y)) continue;
    const a = Math.atan2(dots[k + 1][1] - dots[k][1], dots[k + 1][0] - dots[k][0]);
    const [c, n] = [Math.cos(a), Math.sin(a)];
    const { weave, colors } = styleOf(s);
    for (let j = 0; j < COUNT; j++) {
      const color = colors[weave(i, j, COUNT) % colors.length];
      const v = (j + 0.5) * step - half;
      const u = j % 2 ? step * 0.5 : 0;
      let heap = heaps.get(color);
      if (!heap) heaps.set(color, (heap = []));
      heap.push(x + u * c - v * n, y + u * n + v * c, c, n);
    }
  }
  // Every knot is a small slanting bead. Tiny ones close up.
  const r = step * (pixel * step < 5 ? 0.62 : 0.54);
  const shape = [[-1, -0.35], [-0.35, -0.95], [0.75, -0.75], [1, 0.35], [0.35, 0.95], [-0.75, 0.75]].map(([u, v]) => [u * r, v * r]);
  // In a fixed order, whichever knot is the first one in the frame
  for (const [color, heap] of [...heaps].sort(([a], [b]) => (a < b ? -1 : 1))) {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < heap.length; i += 4) {
      const [x, y, c, n] = [heap[i], heap[i + 1], heap[i + 2], heap[i + 3]];
      shape.forEach(([u, v], m) => (m ? ctx.lineTo(x + u * c - v * n, y + u * n + v * c) : ctx.moveTo(x + u * c - v * n, y + u * n + v * c)));
      ctx.closePath();
    }
    ctx.fill();
  }
}

/** Loose ends in all colours, with beads */
function tassel(pen: Pen, x: number, y: number, turn: number, half: number, colors: readonly string[]) {
  pen.at(x, y, 1, (p) => {
    p.ball(colors[1 % colors.length], 0.06, 0, 0.1, half * 0.8);
    for (let i = 0; i < 5; i++) {
      const v = (i - 2) / 2;
      const end: Dot = [0.7 + (i % 2) * 0.16, v * half * 1.3 + 0.08];
      p.curve(deep(p.look, colors[i % colors.length], 0.5), 0.085, [[0.1, v * half * 0.5], [0.4, v * half * 0.9 - 0.06], end]);
      p.curve(colors[i % colors.length], 0.055, [[0.1, v * half * 0.5], [0.4, v * half * 0.9 - 0.06], end]);
    }
    p.ball(colors[3 % colors.length], 0.4, 0.02, 0.09);
  }, turn);
}

function pin(pen: Pen, things: Things, x: number, y: number, turn: number) {
  pen.at(x, y, 1, (p) => {
    const steel = lerpColor(things.white, things.coal, 0.28);
    for (const [color, wide] of [[things.coal, 0.075], [steel, 0.045]] as const) p.stroke(color, wide, (c) => {
      c.moveTo(-0.26, -0.07);
      c.lineTo(0.24, -0.07);
      c.arc(0.26, 0, 0.07, -Math.PI / 2, Math.PI / 2);
      c.lineTo(-0.26, 0.07);
    });
    p.box(things.gold, -0.4, -0.12, 0.18, 0.24, 0.06);
  }, turn);
}

// ── Scenes. The upper edge of the band is y = 0 ─────────

interface Stage {
  things: Things;
  wears: readonly Wear[];
  half: number;
  styles: readonly Style[];
  /** Who has come */
  here: readonly boolean[];
}
type Scene = (pen: Pen, stage: Stage) => void;

const KID = 1.8;
const strip = (pen: Pen, points: readonly Dot[], half: number, style: Style) => drawBand(pen, measure(sampleLimb(points, [1], 10).map(([x, y]): Dot => [x, y])), half, () => style);
const kid = (pen: Pen, wear: Wear, x: number, y: number, pose: Pose, extra: Extras = {}, mirror = false) => pen.at(x, y, KID, (p) => drawPerson(p, wear, pose, extra), 0, mirror);

const SCENES: readonly Scene[] = [
  // The tree has got one too: the long band runs around its trunk
  (pen, { things, wears, half, styles, here }) => {
    const { wood, green } = things;
    pen.limb(wood, [[0.1, 0.1], [0.0, -1.4], [0.1, -2.6]], [0.36, 0.27, 0.22]);
    pen.limb(wood, [[0.02, -1.9], [0.7, -2.6], [0.9, -3.0]], [0.15, 0.1, 0.07]);
    for (const [x, y, r] of [[-0.75, -2.9, 0.72], [0.9, -2.95, 0.7], [0.1, -3.4, 0.86]]) pen.ball(green, x, y, r, r * 0.86);
    pen.blob(green, [[-1.0, -2.7], [-0.4, -3.6], [0.7, -3.6], [1.1, -2.8], [0.2, -2.4]], 0);
    for (const [x, y] of [[-0.8, -2.9], [0.2, -3.6], [0.9, -3.0], [0.0, -2.9]]) pen.curve(light(pen.look, green, 0.3), 0.06, [[x - 0.2, y], [x, y - 0.12], [x + 0.2, y]]);
    for (const [y, k] of [[-0.72, 0], [-1.36, 1]] as const) strip(pen, [[-0.42, y + 0.1], [-0.1, y + 0.18], [0.36, y - 0.04]], half * 0.42, styles[k]);
    if (here[0]) kid(pen, wears[0], 1.3, 0.05, { ...STANCES.lift, hands: [[0.28, -0.82], [0.32, -0.76]], mood: 'laugh' }, {}, true);
    if (here[1]) kid(pen, wears[1], -1.24, 0.05, { ...STANCES.sit, hands: [[0.16, -0.3], [0.2, -0.28]], mood: 'smile' });
    strip(pen, [[0.86, -1.3], [0.6, -1.1], [0.3, -1.38]], half * 0.42, styles[1]);
  },
  // Two sit together, one long band between them
  (pen, { things, wears, half, styles, here }) => {
    const [a, b] = [-1.0, 1.0];
    if (here[0]) kid(pen, wears[0], a, 0.02, { ...STANCES.sit, hands: [[0.26, -0.3], [0.28, -0.24]] });
    if (here[1]) kid(pen, wears[1], b, 0.02, { ...STANCES.sit, hands: [[0.26, -0.3], [0.28, -0.24]], mood: 'laugh' }, {}, true);
    strip(pen, [[a + 0.5, -0.5], [0, -0.32], [b - 0.5, -0.5]], half * 0.44, styles[0]);
    for (const [s, k] of [[-1, 0], [1, 1]]) if (here[k]) pen.ball(wears[k].skin, s * 0.5, -0.46, 0.075);
    pin(pen, things, 0, -0.36, 0);
  },
  // One holds a tent
  (pen, { things, wears, half, styles, here }) => {
    pen.poly(deep(pen.look, things.gold, 0.2), [[-0.1, -1.95], [1.4, -1.75], [1.9, 0.08], [1.0, 0.08]]);
    pen.poly(things.gold, [[-0.1, -1.95], [1.0, 0.1], [-1.2, 0.1]]);
    pen.poly(things.coal, [[-0.1, -1.7], [0.44, 0.1], [-0.6, 0.1]]);
    pen.poly(things.coral, [[-0.1, -1.7], [-0.6, 0.1], [-0.86, 0.1]]);
    if (here[0]) kid(pen, wears[0], -0.06, 0.08, { hip: [0, -0.06], neck: [0, -0.4], hands: [[-0.14, -0.5], [0.14, -0.3]], feet: [[-0.16, 0.04], [0.16, 0.04]], legs: [-1, 1], face: 0, mood: 'laugh' });
    strip(pen, [[-0.1, -1.96], [-1.0, -0.86], [-1.7, 0.1]], half * 0.4, styles[0]);
    strip(pen, [[1.4, -1.76], [1.8, -0.9], [2.1, 0.1]], half * 0.4, styles[1]);
    pen.ball(things.red, -0.1, -2.02, 0.12);
  },
  // A lizard wears one
  (pen, { things, wears, half, styles, here }) => {
    const skin = things.green;
    pen.at(-0.1, 0.0, 1, (p) => {
      p.limb(skin, [[0.7, -0.34], [-0.2, -0.36], [-0.9, -0.2], [-1.4, -0.36], [-1.66, -0.8]], [0.22, 0.27, 0.17, 0.1, 0.03]);
      for (const [x, d] of [[0.5, 0.2], [-0.4, -0.2]]) p.limb(skin, [[x, -0.24], [x + d, -0.12], [x + d * 1.5, 0]], [0.09, 0.07, 0.06]);
      p.limb(skin, [[0.6, -0.4], [0.9, -0.66]], [0.2, 0.17]);
      p.blob(skin, [[0.76, -0.82], [1.0, -0.98], [1.44, -0.74], [1.4, -0.56], [0.9, -0.5]]);
      p.disc(p.look.pale, 1.06, -0.8, 0.075);
      p.disc(p.look.ink, 1.08, -0.8, 0.04);
      p.curve(p.look.ink, 0.032, [[1.4, -0.64], [1.2, -0.62], [1.04, -0.66]]);
      for (const [x, y] of [[0.4, -0.46], [0.1, -0.42], [-0.62, -0.32], [-0.9, -0.24]]) p.disc(things.gold, x, y, 0.06);
      strip(p, [[-0.16, -0.68], [-0.26, -0.36], [-0.16, -0.06]], half * 0.42, styles[0]);
    });
    if (here[0]) kid(pen, wears[0], 1.86, 0.02, { ...STANCES.kneel, hands: [[0.2, -0.36], [0.3, -0.42]], mood: 'open', nod: 0.05 }, {}, true);
  },
  // Over the wall and further
  (pen, { things, wears, half, styles, here }) => {
    const brick = things.coral;
    pen.box(brick, -1.0, -1.5, 2.0, 1.6, 0.03);
    for (let row = 0; row < 5; row++) {
      if (row) pen.line(deep(pen.look, brick, 0.28), 0.03, [-0.98, -1.5 + row * 0.32], [0.98, -1.5 + row * 0.32]);
      for (let i = 0; i < 4; i++) pen.line(deep(pen.look, brick, 0.28), 0.03, [-0.8 + i * 0.5 + (row % 2) * 0.24, -1.5 + row * 0.32], [-0.8 + i * 0.5 + (row % 2) * 0.24, -1.18 + row * 0.32]);
    }
    pen.box(things.white, -1.12, -1.64, 2.24, 0.18, 0.04);
    if (here[0]) kid(pen, wears[0], 0.36, -1.64, { ...STANCES.sitWave, mood: 'laugh' });
    strip(pen, [[-1.8, 0.0], [-1.4, -0.9], [-0.9, -1.68], [-0.42, -1.72], [-0.3, -1.2], [-0.36, -0.5]], half * 0.5, styles[0]);
    tassel(pen, -0.36, -0.46, Math.PI / 2, half * 0.5, styles[0].colors);
    if (here[1]) kid(pen, wears[1], 1.66, 0.05, { ...STANCES.point, mood: 'open' }, {}, true);
  },
  // They have quarrelled and knot from both ends. In the middle they meet.
  (pen, { wears, half, styles, here, things }) => {
    const [a, b] = [-1.42, 1.42];
    const back: Pose = { hip: [0, -0.06], neck: [0.0, -0.4], hands: [[-0.12, -0.24], [-0.24, -0.16]], feet: [[0.26, 0.2], [0.2, 0.22]], arms: [1, 1], mood: 'puff', nod: 0.12 };
    // Back to back, noses in the air, but the hands go on
    if (here[0]) kid(pen, wears[0], a, 0.02, back, {}, true);
    if (here[1]) kid(pen, wears[1], b, 0.02, back);
    const sag = (t: number): Dot => [mix(a + 0.42, b - 0.42, t), -0.32 + Math.sin(t * Math.PI) * 0.16];
    const part = (from: number, to: number) => Array.from({ length: 6 }, (_, i) => sag(mix(from, to, i / 5)));
    strip(pen, part(0, 0.5), half * 0.44, styles[0]);
    strip(pen, part(0.5, 1), half * 0.44, styles[1]);
    for (const [s, k] of [[-1, 0], [1, 1]]) if (here[k]) pen.ball(wears[k].skin, s * 0.98, -0.3, 0.075);
    pen.at(0, -0.62, 0.42, (p) => p.form(things.red, (c) => {
      c.moveTo(0, 0.5);
      c.bezierCurveTo(-1.1, -0.2, -0.5, -0.9, 0, -0.34);
      c.bezierCurveTo(0.5, -0.9, 1.1, -0.2, 0, 0.5);
    }));
  },
  // To the other school, at a run
  (pen, { things, wears, half, styles, here }) => {
    pen.box(things.white, 0.0, -1.5, 1.7, 1.6, 0.03);
    pen.poly(things.red, [[-0.2, -1.46], [0.85, -2.3], [1.9, -1.46]]);
    pen.ball(things.gold, 0.85, -1.76, 0.17);
    pen.form(things.blue, (c) => {
      c.moveTo(0.6, 0.1);
      c.lineTo(0.6, -0.6);
      c.arc(0.85, -0.6, 0.25, Math.PI, TAU);
      c.lineTo(1.1, 0.1);
      c.closePath();
    });
    for (const x of [0.16, 1.22]) {
      pen.box(things.gold, x, -1.12, 0.32, 0.42, 0.03);
      pen.line(things.wood, 0.03, [x + 0.16, -1.12], [x + 0.16, -0.7]);
    }
    if (here[0]) {
      strip(pen, [[-2.1, -1.2], [-1.6, -1.4], [-1.2, -1.14], [-0.66, -1.2]], half * 0.42, styles[0]);
      kid(pen, wears[0], -1.24, 0.03, { ...STANCES.run, mood: 'laugh' });
    }
    if (here[1]) kid(pen, wears[1], 1.84, 0.05, { ...STANCES.wave });
  },
  // Wrists in close view: three on each, and one more has to fit
  (pen, { things, wears, half, styles }) => {
    pen.ball(things.white, 0, -1.5, 1.42);
    pen.clip((c) => c.arc(0, -1.5, 1.4, 0, TAU), () => {
      const arm = (p: Pen, wear: Wear, first: Style, second: Style) => {
        p.limb(wear.top, [[-2.0, -0.36], [-1.15, -0.62]], [0.42, 0.4]);
        p.limb(wear.skin, [[-1.2, -0.62], [-0.5, -1.0]], [0.25, 0.23]);
        p.blob(wear.skin, [[-0.64, -1.2], [-0.2, -1.42], [0.16, -1.4], [0.14, -1.1], [-0.16, -0.84], [-0.5, -0.78]]);
        for (const k of [0, 1, 2]) p.limb(wear.skin, [[-0.02, -1.36 + k * 0.17], [0.3, -1.36 + k * 0.17]], [0.095, 0.085]);
        p.limb(wear.skin, [[-0.34, -1.24], [-0.14, -1.6], [0.0, -1.62]], [0.1, 0.09, 0.08]);
        strip(p, [[-1.0, -1.0], [-0.92, -0.76], [-0.84, -0.52]], half * 0.34, first);
        strip(p, [[-0.72, -1.14], [-0.64, -0.9], [-0.56, -0.66]], half * 0.34, second);
      };
      arm(pen, wears[0], styles[0], styles[1]);
      pen.at(0.1, -0.52, 1, (p) => arm(p, wears[1], styles[2], styles[0]), 0, true);
    });
    pen.stroke(things.red, 0.09, (c) => c.arc(0, -1.5, 1.42, 0, TAU));
  },
  // A rope to jump over
  (pen, { wears, half, styles, here }) => {
    strip(pen, [[-1.42, -0.9], [-0.9, -0.3], [0, -0.12], [0.9, -0.3], [1.42, -0.9]], half * 0.34, styles[0]);
    if (here[0]) kid(pen, wears[0], -1.7, 0.03, { ...STANCES.offer, hands: [[0.12, -0.46], [0.17, -0.52]], mood: 'laugh' });
    if (here[1]) kid(pen, wears[1], 1.7, 0.03, { ...STANCES.offer, hands: [[0.12, -0.46], [0.17, -0.52]] }, {}, true);
    if (here[2]) kid(pen, wears[2], 0, -0.36, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.24, -0.94], [0.24, -0.96]], feet: [[-0.13, -0.1], [0.13, -0.1]], legs: [-1, 1], face: 0, mood: 'laugh' });
  },
];

// scheme-mode: semantic — bg tints the ground, foregrounds for yarn, clothes and trees
export const friendshipBraceletLoom: PatternGenerator = {
  name: 'friendship-bracelet-loom',
  displayName: 'Friendship Bracelet Loom',
  description:
    'Friends knot bracelets, and the bands grow too long: they run over a wall, around a tree and to the other school, one holds a tent, a lizard wears one, and two who have quarrelled knot from both ends and meet in the middle.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const knotPattern = getParam(options, paramDefs, 'knotPattern');
    const friends = getParam(options, paramDefs, 'friends');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.094, 18);
    const [slideX, slideY, flip, sceneRoll, groundRoll, strideRoll, waveRoll] = rolls(forkRand(rand), 7);
    const place = forkPlaces(rand);

    const day = (hue: number, level: number, after: number) => near(look, hue, night ? after : level);
    const tone = (level: number) => toned(look, look.brights[0], level);
    const things: Things = {
      white: toned(look, pale, night ? 0.92 : 0.99),
      red: single ? tone(night ? 0.56 : 0.4) : day(6, 0.5, 0.58),
      blue: single ? tone(night ? 0.3 : 0.2) : day(212, 0.34, 0.5),
      gold: single ? tone(night ? 0.86 : 0.72) : day(45, 0.78, 0.78),
      green: single ? tone(night ? 0.42 : 0.5) : day(150, 0.46, 0.52),
      plum: single ? tone(night ? 0.24 : 0.28) : day(305, 0.4, 0.54),
      coral: single ? tone(0.68) : lerpColor(day(14, 0.66, 0.68), pale, 0.08),
      coal: toned(look, ink, night ? 0.06 : 0.08),
      wood: day(28, 0.42, 0.42),
      ground: '',
      chalk: '',
      shade: '',
      yarns: [],
    };
    things.ground = single ? toned(look, bg, night ? 0.16 : 0.84) : lerpColor(day(pick([165, 205, 42, 350], groundRoll), 0.82, 0.2), night ? ink : pale, night ? 0.1 : 0.24);
    things.chalk = lerpColor(things.ground, pale, night ? 0.2 : 0.6);
    things.shade = deep(look, things.ground, night ? 0.4 : 0.18);
    const { white, red, blue, gold, green, plum, coral, coal } = things;
    things.yarns = single
      ? [[blue, gold, white, white], [white, coral, blue, blue], [gold, blue, white, blue], [plum, white, gold, gold]]
      : [[blue, coral, gold, white], [red, plum, white, gold], [gold, green, white, red], [white, coral, gold, blue], [plum, coral, gold, white], [green, white, gold, coral], [coral, white, gold, plum], [coal, red, blue, gold]];
    const clothes = single ? [white, coal, gold] : [red, gold, blue, plum, white, green];

    ctx.fillStyle = things.ground;
    ctx.fillRect(0, 0, width, height);
    const [CELL, ROW] = [4.3, 5.1];
    const half = 0.52 * bandWidth;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit * (flip < 0.5 ? 1 : -1), unit);
    const root = new Pen(ctx, look, unit, 0.022);
    const base = (row: number) => (row + slideY) * ROW;
    const line = (x: number, row: number) => base(row) + Math.sin(x * 0.5 + row * 2.3 + waveRoll * 6) * 0.42 + Math.sin(x * 0.23 + row) * 0.3;
    const styleFrom = (rand2: Rand): Style => {
      const [weave, yarn] = rolls(rand2, 2);
      return { weave: WEAVES[Math.min(WEAVES.length - 1, Math.floor(weave * (2 + knotPattern * 10)))], colors: pick(things.yarns, yarn) };
    };
    const [firstRow, lastRow] = [Math.floor(-halfY / ROW - slideY) - 1, Math.ceil(halfY / ROW - slideY) + 1];
    const seen = (x: number, y: number) => Math.abs(x) < halfX + 1 && Math.abs(y) < halfY + 1;

    // Chalk drawings on the ground
    for (let row = firstRow; row <= lastRow; row++) for (let i = Math.floor(-halfX / 2.6) - 1; i <= halfX / 2.6 + 1; i++) {
      const [a, b, c] = rolls(place(i, row + 5000), 3);
      const [x, y] = [(i + a) * 2.6, line(i * 2.6, row) - 1.0 - b * 2.6];
      if (c < 0.3) for (let k = 0; k < 8; k++) root.line(things.chalk, 0.06, polar(0.2, k * 0.785, x, y), polar(0.34, k * 0.785, x, y));
      else if (c < 0.6) root.curve(things.chalk, 0.06, [[x, y + 0.26], [x - 0.28, y - 0.04], [x - 0.13, y - 0.24], [x, y - 0.08], [x + 0.13, y - 0.24], [x + 0.28, y - 0.04]], true);
      else root.stroke(things.chalk, 0.06, (p) => {
        for (let k = 0; k < 16; k++) p.lineTo(...polar(0.3 * (1 - k / 20), k * 0.7, x, y));
      });
    }

    const cycle = SCENES.length;
    const stride = pick([2, 4, 5], strideRoll);
    const SECTION = 6.4;
    for (let row = firstRow; row <= lastRow; row++) {
      // The band that lost its way loops through the air behind everybody
      const step = 0.16;
      const reach = Math.ceil((halfX + 5) / step);
      const turnAt = (t: number) => (t * TAU) / 10.6 + row * 2 + waveRoll * 9;
      const loop = (t: number): Dot => {
        const a = turnAt(t);
        return [t - Math.sin(a) * 3.6, line(t, row) - 2.6 + Math.cos(a) * 1.2];
      };
      const wander: Dot[] = [];
      const ground: Dot[] = [];
      for (let i = -reach; i <= reach; i++) {
        wander.push(loop(i * step));
        ground.push([i * step, line(i * step, row)]);
      }
      const styles = (salt: number) => {
        const known = new Map<number, Style>();
        return (length: number) => {
          const no = Math.floor(length / SECTION);
          let style = known.get(no);
          if (!style) known.set(no, (style = styleFrom(place(no, row * 2 + salt))));
          return style;
        };
      };
      const high = styles(20001);
      // In pieces from loop to loop, so that the band passes over itself
      const long = measure(wander, reach);
      let from = 0;
      for (let i = 1; i < wander.length; i++) {
        if (i < wander.length - 1 && Math.floor(turnAt((i - reach) * step) / TAU) === Math.floor(turnAt((i - 1 - reach) * step) / TAU)) continue;
        drawBand(root, { dots: long.dots.slice(from, i + 1), at: long.at.slice(from, i + 1) }, half * 0.74, high, seen);
        from = i;
      }

      const strand = measure(ground, reach);
      const low = styles(30000);
      const offset = (slideX + wrap(row, 2) * 0.5) * CELL;
      const cells = Array.from({ length: Math.ceil((halfX * 2) / CELL) + 4 }, (_, i) => Math.floor((-halfX - offset) / CELL) - 1 + i);
      // Shadows of everybody, then the long band as their bench
      drawBand(root, strand, half, low, seen);
      // Pins and wraps where one pattern ends
      strand.at.forEach((s, i) => {
        if (i === 0 || Math.floor(s / SECTION) === Math.floor(strand.at[i - 1] / SECTION)) return;
        const [x, y] = strand.dots[i];
        const a = Math.atan2(y - strand.dots[i - 1][1], x - strand.dots[i - 1][0]);
        const colors = low(s + 0.1).colors;
        root.at(x, y, 1, (p) => {
          for (const k of [-0.13, 0, 0.13]) p.box(colors[k === 0 ? 1 : 3], k - 0.065, -half - 0.05, 0.13, half * 2 + 0.1, 0.05);
          tassel(p, 0.1, half * 0.9, Math.PI * 0.42, half * 0.4, colors);
          pin(p, things, 0.42, -half * 0.1, 0.5);
        }, a);
      });
      for (const col of cells) {
        const own = place(col, row);
        const [mirror, ...come] = rolls(own, 5);
        const x = (col + 0.5) * CELL + offset;
        const slope = (line(x + 0.3, row) - line(x - 0.3, row)) / 0.6;
        const life = [0, 1, 2].map(() => forkRand(own));
        const wears = life.map((stream) => {
          const wear = wearOf(look, stream, things.ground, clothes);
          const hair = distinct(wear.skin, [pick(look.hairs, stream()), ...look.hairs, ink], 60);
          return { ...wear, hair, child: true, style: wear.style === 6 ? 4 : wear.style, hat: pick(['none', 'none', 'none', 'cap', 'band', 'bobble', 'scarf'] as const, stream()) };
        });
        const stage: Stage = {
          things,
          wears,
          half,
          styles: [0, 1, 2].map(() => styleFrom(forkRand(own))),
          here: come.map((roll, i) => roll < (i ? 0.05 : 0.3) + friends * 0.96),
        };
        const scene = SCENES[wrap(col + row * stride + Math.floor(sceneRoll * cycle), cycle)];
        root.at(x, line(x, row) - half + 0.02, 1, (p) => scene(p, stage), Math.atan(slope) * 0.6, mirror < 0.5);
      }
    }
    ctx.restore();
  },
};
