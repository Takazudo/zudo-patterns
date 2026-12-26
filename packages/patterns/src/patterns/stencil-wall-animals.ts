import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stencilSize', label: 'Stencil Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sprayDust', label: 'Spray Dust', min: 0.1, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'street', label: 'Street Life', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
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
  limb(color: string | CanvasGradient, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string | CanvasGradient, more: number) => {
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
    if (rim > 0) paint(typeof color === 'string' ? deep(look, color, 0.72) : look.ink, Math.max(rim, 1.2 / pixel) / 2);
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
  /** A robe is a skirt down to the ankles */
  legs: 'trousers' | 'shorts' | 'skirt' | 'robe' | 'bare';
  /** Length of the sleeves, 0 to 1 */
  sleeve: number;
  /** 0.85 is slim, 1.4 is stout */
  build: number;
  child: boolean;
  /** An animal in clothes */
  beast?: Coat;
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
  /** Too small to show cuffs, soles and rims inside the figure */
  const tiny = pixel < 34;

  const arm = (i: 0 | 1) => {
    const side = i ? 1 : -1;
    const start = at(0.16, front ? side * 0.074 * build : side * way * 0.026);
    const joint = elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    if (!tiny || sleeve <= 0.6) pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    pen.ball(skin, hands[i][0], hands[i][1], 0.034, 0.034, 0, tiny ? 0 : undefined);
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
    if (tiny) {
      pen.disc(shoe, ankle[0] + (front ? 0 : way * 0.02), ankle[1] - 0.012, 0.05, 0.03);
      return;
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
  if (wear.legs === 'skirt' || wear.legs === 'robe') {
    const robe = wear.legs === 'robe';
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const drop = robe ? Math.max(feet[0][1], feet[1][1]) - 0.02 : Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const [f0, f1] = robe ? [Math.min(feet[0][0], feet[1][0]) - 0.05, Math.max(feet[0][0], feet[1][0]) + 0.05] : [0, 0];
    const [x0, x1] = [Math.min(a[0] - 0.05, hip[0] - 0.13 * build, hip[0] + f0), Math.max(b[0] + 0.05, hip[0] + 0.13 * build, hip[0] + f1)];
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
  pen.limb(skin, [at(0.08, 0), at(-0.16, 0)], [0.038, 0.036]);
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
  const size = wear.beast ? 0.145 : wear.child ? 0.15 : 0.128;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (wear.beast) beastHead(head, wear.beast, face, mood);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

/** Dots on a slanted grid. `full` gives their size from 0 to 0.7, and they never sit closer than some pixels. */
function screenTone(pen: Pen, color: string, [x0, y0, x1, y1]: Area, full: (x: number, y: number) => number, gap = 0.02) {
  const { ctx } = pen;
  const step = Math.max(gap, 4.4 / pen.pixel);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let j = Math.floor(y0 / step); j * step <= y1; j++) for (let i = Math.floor(x0 / step); i * step <= x1; i++) {
    const [x, y] = [(i + (j % 2 ? 0.5 : 0)) * step, j * step];
    const r = Math.min(0.66, full(x, y)) * step;
    if (r < step * 0.1) continue;
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.fill();
}


// ── Stances ─────────

const STANCES = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.48], [0.23, -1.04]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'laugh' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.23, -1.04], [0.23, -1.04]], feet: [[-0.1, 0], [0.1, 0]], face: 0, mood: 'laugh' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.12, -0.48], [0.3, -0.9]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[-0.13, -0.5], [0.2, -0.54]], feet: [[-0.17, -0.03], [0.14, 0]] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  carry: { hip: [0, -0.45], neck: [0.02, -0.77], hands: [[0.06, -1.09], [-0.1, -1.09]], feet: [[-0.15, -0.02], [0.13, 0]], arms: [1, -1], mood: 'puff' },
  push: { hip: [-0.16, -0.42], neck: [0.06, -0.68], hands: [[0.34, -0.72], [0.34, -0.6]], feet: [[-0.42, 0], [-0.08, 0]], mood: 'puff' },
  pull: { hip: [-0.1, -0.42], neck: [-0.22, -0.72], hands: [[0.16, -0.62], [0.1, -0.58]], feet: [[0.18, 0], [0.04, 0]], mood: 'puff' },
  hold: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.22, -0.62], [0.24, -0.58]], feet: [[-0.07, 0], [0.08, 0]] },
  look: { hip: [-0.02, -0.46], neck: [0.02, -0.78], hands: [[0.2, -0.92], [0.24, -0.88]], feet: [[-0.09, 0], [0.09, 0]], arms: [1, 1] },
  sit: { hip: [0, -0.04], neck: [0, -0.36], hands: [[0.16, -0.14], [0.2, -0.1]], feet: [[0.24, 0.26], [0.2, 0.28]] },
  sitFront: { hip: [0, -0.04], neck: [0, -0.36], hands: [[-0.15, -0.12], [0.15, -0.12]], feet: [[-0.09, 0.26], [0.09, 0.26]], face: 0 },
  floor: { hip: [0, -0.06], neck: [-0.03, -0.38], hands: [[0.16, -0.18], [0.2, -0.14]], feet: [[0.34, -0.03], [0.3, 0]], legs: [-1, -1] },
  bend: { hip: [-0.06, -0.44], neck: [0.18, -0.62], hands: [[0.3, -0.34], [0.34, -0.3]], feet: [[-0.09, 0], [0.09, 0]] },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.22, -0.98], [0.24, -0.76]], feet: [[0.05, -0.12], [-0.02, 0]] },
  row: { hip: [0, -0.04], neck: [-0.08, -0.35], hands: [[0.2, -0.28], [0.22, -0.24]], feet: [[0.3, 0.06], [0.28, 0.08]], legs: [-1, -1] },
} satisfies Record<string, Pose>;
type Stance = keyof typeof STANCES;

/** A stance with a few parts changed */
const posed = (stance: Stance, change: Partial<Pose> = {}): Pose => ({ ...STANCES[stance], ...change });

// ── Animals ─────────

type Species = 'bear' | 'fox' | 'cat' | 'rabbit' | 'mouse' | 'pig' | 'lion' | 'goat' | 'sheep' | 'cow' | 'dog' | 'monkey' | 'elephant' | 'frog' | 'badger' | 'penguin' | 'owl' | 'duck' | 'croc' | 'camel' | 'horse' | 'hen' | 'mongoose' | 'mole';

interface Coat {
  species: Species;
  base: string;
  /** Muzzle and belly */
  soft: string;
  /** Mane, horns, stripes */
  mark: string;
  /** Beak, nose, inside of the ears */
  pink: string;
}

const EARS: Partial<Record<Species, 'round' | 'big' | 'point' | 'long' | 'flop' | 'side'>> = {
  bear: 'round', monkey: 'round', badger: 'round', lion: 'round', mongoose: 'round', mouse: 'big', fox: 'point', cat: 'point', pig: 'point', horse: 'point',
  rabbit: 'long', dog: 'flop', goat: 'side', sheep: 'side', cow: 'side', camel: 'side',
};

function beastEars(pen: Pen, { species, base, pink }: Coat, lean: number) {
  const { look } = pen;
  const kind = EARS[species];
  if (species === 'elephant') for (const s of [-1, 1]) pen.blob(deep(look, base, 0.1), [[s * 0.6 + lean, -0.75], [s * 1.35 + lean, -1.05], [s * 1.85 + lean, -0.3], [s * 1.5 + lean, 0.6], [s * 0.8 + lean, 0.5]]);
  if (!kind) return;
  for (const s of [-1, 1]) {
    if (kind === 'round') {
      pen.ball(base, s * 0.72 + lean, -0.68, 0.36);
      pen.disc(pink, s * 0.72 + lean, -0.66, 0.19);
    } else if (kind === 'big') {
      pen.ball(base, s * 0.9 + lean, -0.74, 0.6);
      pen.disc(pink, s * 0.9 + lean, -0.72, 0.38);
    } else if (kind === 'point') {
      const h = species === 'pig' ? 1.1 : 1.38;
      pen.form(base, (c) => {
        c.moveTo(s * 0.98 + lean, -0.1);
        c.quadraticCurveTo(s * 1.12 + lean, -0.8, s * 0.9 + lean, -h);
        c.quadraticCurveTo(s * 0.44 + lean, -1.08, s * 0.14 + lean, -0.74);
        c.closePath();
      });
      pen.facet(pink, [s * 0.8 + lean, -0.6], [s * 0.82 + lean, -h * 0.82], [s * 0.42 + lean, -0.84]);
    } else if (kind === 'long') {
      const tip = s > 0 ? -1.75 : -2.05;
      pen.limb(base, [[s * 0.34 + lean, -0.6], [s * 0.42 + lean, -1.3], [s * 0.56 + lean + (s > 0 ? 0.3 : 0), tip]], [0.24, 0.3, 0.14]);
      pen.limb(pink, [[s * 0.36 + lean, -0.8], [s * 0.43 + lean, -1.3], [s * 0.52 + lean + (s > 0 ? 0.2 : 0), tip + 0.2]], [0.1, 0.14, 0.05], 0);
    } else if (kind === 'side') pen.limb(base, [[s * 0.75 + lean, -0.34], [s * 1.2 + lean, -0.38], [s * 1.52 + lean, -0.16]], [0.17, 0.22, 0.05]);
  }
}

/** Head of an animal with a radius of one. Looks to the left (-1), to us (0) or to the right (1). */
function beastHead(pen: Pen, coat: Coat, face: number, mood: Mood = 'smile') {
  if (face < 0) {
    pen.at(0, 0, 1, (other) => beastHead(other, coat, 1, mood), 0, true);
    return;
  }
  const { look } = pen;
  const { species, base, soft, mark, pink } = coat;
  const front = face === 0;
  const lean = front ? 0 : -0.16;
  const cx = front ? 0 : 0.34;
  const feature = distinct(base, [look.ink, look.pale], 95);
  const nose = distinct(soft, [look.ink, look.pale], 95);
  if (species === 'lion') {
    for (let i = 0; i < 13; i++) pen.ball(mark, ...polar(1.12, (i / 13) * TAU, lean, 0), 0.42);
    pen.disc(mark, lean, 0, 1.2);
  }
  if (species === 'sheep') for (let i = 0; i < 9; i++) pen.ball(mark, ...polar(0.86, Math.PI * (0.8 + i * 0.175), lean, -0.1), 0.42);
  beastEars(pen, coat, lean);
  if (species === 'goat') for (const s of [-1, 1]) pen.limb(mark, [[s * 0.3 + lean, -0.7], [s * 0.42 + lean - 0.1, -1.35], [s * 0.78 + lean - 0.3, -1.8]], [0.19, 0.15, 0.04]);
  if (species === 'cow') for (const s of [-1, 1]) pen.limb(mark, [[s * 0.5 + lean, -0.72], [s * 0.96 + lean, -0.92], [s * 1.02 + lean, -1.34]], [0.15, 0.13, 0.04]);
  if (species === 'hen') for (const [x, r] of [[-0.3, 0.24], [0.02, 0.32], [0.34, 0.24]]) pen.ball(pink, x, -1, r);
  const long = species === 'horse' || species === 'camel' || species === 'goat' || species === 'cow';
  if (species === 'croc' && !front) pen.blob(base, [[-0.8, -0.3], [-0.3, -0.8], [0.4, -0.6], [1.2, -0.12], [2.1, -0.1], [2.25, 0.25], [1.9, 0.5], [0.6, 0.62], [-0.5, 0.6]]);
  else if (species === 'frog') {
    for (const s of [-1, 1]) pen.ball(base, s * 0.55 + (front ? 0 : 0.1), -0.68, 0.38);
    pen.ball(base, 0, 0.08, 1.12, 0.78);
  } else if (species === 'fox' || species === 'mongoose') pen.blob(base, front ? [[0, -0.86], [0.7, -0.66], [1.02, 0], [0.5, 0.62], [0, 0.98], [-0.5, 0.62], [-1.02, 0], [-0.7, -0.66]] : [[-0.1, -0.86], [0.55, -0.62], [0.8, -0.05], [1.5, 0.42], [0.9, 0.74], [0, 0.84], [-0.86, 0.5], [-1, -0.2], [-0.7, -0.68]]);
  else pen.ball(base, 0, 0, long ? 0.84 : 0.98, long ? 0.88 : 0.93);
  if (species === 'sheep' || species === 'camel') for (const [x, r] of [[-0.42, 0.34], [0, 0.42], [0.4, 0.32]]) pen.ball(mark, x + lean, -0.84, r);
  if (species === 'horse') pen.limb(mark, [[-0.1 + lean, -1.05], [0.05 + lean, -0.6], [0.2 + lean, -0.25]], [0.3, 0.26, 0.05]);
  // Marks and muzzle
  const face2 = (x: number) => (front ? x : 0.34 + x * 0.72);
  if (species === 'badger') {
    pen.clip((c) => c.ellipse(0, 0, 0.98, 0.93, 0, 0, TAU), () => {
      pen.flat(soft, cx - 1.2, -1, 2.4, 2);
      for (const s of [-1, 1]) pen.limb(mark, [[cx + s * 0.62, -1], [cx + s * 0.42, -0.1], [cx + s * 0.3, 0.6]], [0.24, 0.26, 0.1], 0);
    });
  }
  if (species === 'fox' || species === 'mongoose') {
    const trace = (c: Ctx) => traceSmooth(c, front ? [[-1.02, 0.05], [-0.42, 0.08], [0, 0.42], [0.42, 0.08], [1.02, 0.05], [0.5, 0.64], [0, 0.98], [-0.5, 0.64]] : [[-0.9, 0.36], [-0.2, 0.12], [0.6, 0.38], [1.5, 0.44], [0.9, 0.74], [0, 0.84]]);
    pen.form(soft, trace, 0);
    pen.ball(nose, front ? 0 : 1.46, front ? 0.72 : 0.38, 0.17, 0.14, 0, 0);
  } else if (species === 'monkey') {
    for (const s of [-1, 1]) pen.disc(soft, face2(s * 0.34), -0.08, 0.42, 0.44);
    pen.disc(soft, cx, 0.4, 0.62, 0.42);
    for (const s of [-1, 1]) pen.disc(nose, cx + s * 0.09, 0.2, 0.05);
  } else if (species === 'penguin' || species === 'owl' || species === 'duck' || species === 'hen') {
    if (species === 'penguin' || species === 'owl') for (const s of [-1, 1]) pen.disc(soft, face2(s * 0.38), 0, species === 'owl' ? 0.5 : 0.42, species === 'owl' ? 0.5 : 0.56);
    if (species === 'owl') for (const s of [-1, 1]) pen.poly(base, [[s * 0.4 + lean, -0.76], [s * 0.92 + lean, -1.3], [s * 0.92 + lean, -0.4]]);
    const beak = species === 'hen' ? mark : pink;
    if (front) pen.form(beak, (c) => c.ellipse(0, 0.36, species === 'duck' ? 0.52 : 0.24, 0.24, 0, 0, TAU));
    else if (species === 'duck') pen.blob(beak, [[0.7, 0.05], [1.2, 0.22], [1.7, 0.2], [1.66, 0.46], [0.8, 0.56]]);
    else pen.poly(beak, [[0.78, 0.02], [1.5, 0.32], [0.72, 0.5]]);
    if (species === 'hen') pen.ball(pink, front ? 0 : 0.8, 0.82, 0.17, 0.26);
  } else if (species === 'pig') {
    pen.ball(pink, front ? 0 : 0.78, 0.26, front ? 0.42 : 0.34, 0.33);
    for (const s of [-1, 1]) pen.disc(deep(look, pink, 0.55), (front ? 0 : 0.84) + s * 0.13, 0.26, 0.07, 0.11);
  } else if (species === 'elephant') {
    pen.limb(base, front ? [[0, 0.1], [0.04, 0.8], [0.34, 1.3], [0.72, 1.16]] : [[0.62, 0.1], [1.08, 0.7], [1.2, 1.3], [1.62, 1.42]], [0.36, 0.28, 0.2, 0.15]);
    for (let i = 0; i < 3; i++) pen.line(deep(look, base, 0.35), 0.05, front ? [-0.2, 0.5 + i * 0.2] : [0.72 + i * 0.12, 0.6 + i * 0.22], front ? [0.18, 0.5 + i * 0.2] : [1.08 + i * 0.08, 0.5 + i * 0.22]);
  } else if (species === 'croc') {
    if (front) pen.ball(light(look, base, 0.2), 0, 0.45, 0.76, 0.42);
    const [from, to, y] = front ? [-0.6, 0.6, 0.52] : [0.5, 2, 0.3];
    for (let i = 0; i < 6; i++) pen.facet(look.pale, [mix(from, to, i / 6), y], [mix(from, to, (i + 1) / 6), y], [mix(from, to, (i + 0.5) / 6), y + 0.2]);
    pen.line(feature, 0.07, [from, y], [to, y]);
  } else if (species !== 'frog' && species !== 'badger') {
    const [mx, my, rx, ry] = long ? [front ? 0 : 0.62, 0.48, 0.62, 0.46] : species === 'mouse' || species === 'mole' ? [front ? 0 : 0.72, 0.32, 0.36, 0.26] : [front ? 0 : 0.58, 0.34, 0.5, 0.38];
    pen.ball(soft, mx, my, rx, ry, 0, front ? 0 : undefined);
    if (long) for (const s of [-1, 1]) pen.disc(nose, mx + (front ? 0 : 0.2) + s * 0.2, my - 0.1, 0.07, 0.09);
    else pen.disc(species === 'mouse' || species === 'mole' || species === 'rabbit' ? pink : nose, mx + (front ? 0 : rx * 0.66), my - ry * 0.55, 0.19, 0.14);
  } else if (species === 'badger') pen.disc(nose, front ? 0 : 0.72, 0.42, 0.2, 0.15);
  if (species === 'dog') for (const s of [-1, 1]) pen.blob(mark, [[s * 0.5 + lean, -0.86], [s * 1.02 + lean, -0.72], [s * 1.3 + lean, 0], [s * 1.16 + lean, 0.56], [s * 0.86 + lean, 0.3], [s * 0.78 + lean, -0.36]]);
  // Eyes
  const eyeY = species === 'frog' ? -0.72 : -0.12;
  for (const s of [-1, 1]) {
    const x = species === 'frog' ? s * 0.55 + (front ? 0 : 0.1) : species === 'croc' && !front ? 0.02 + s * 0.24 : face2(s * 0.38);
    const y = species === 'croc' && !front ? -0.44 : eyeY;
    const dark = species === 'badger' ? distinct(mark, [look.pale, look.ink], 95) : species === 'penguin' || species === 'owl' || species === 'monkey' ? nose : feature;
    if (species === 'frog') pen.disc(look.pale, x, y, 0.26);
    const tone = species === 'frog' ? distinct(look.pale, [look.ink, base], 95) : dark;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.1, x, mood === 'sleep' ? y - 0.05 : y + 0.08, 0.15, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(tone, x, y, 0.11, 0.14);
  }
  // Mouth
  const lip = species === 'frog' ? feature : nose;
  if (['penguin', 'owl', 'duck', 'hen', 'croc', 'elephant', 'pig'].includes(species)) return;
  const [ux, uy] = species === 'frog' ? [front ? 0 : 0.2, 0.2] : front ? [0, long ? 0.6 : species === 'fox' || species === 'mongoose' ? 0.5 : 0.42] : [long ? 0.7 : species === 'fox' || species === 'mongoose' ? 1 : 0.66, long ? 0.66 : species === 'fox' || species === 'mongoose' ? 0.52 : 0.44];
  if (mood === 'laugh' || mood === 'open') pen.form(lip, (c) => c.ellipse(ux, uy + 0.12, 0.17, mood === 'open' ? 0.14 : 0.18, 0, 0, TAU), 0);
  else pen.arc(lip, 0.075, ux, uy - 0.02, species === 'frog' ? 0.6 : 0.2, 0.15 * Math.PI, 0.85 * Math.PI);
}

/** Fur, feathers and horns of a kind, made from the palette */
function coatOf(look: Look, species: Species, roll = 0): Coat {
  const { ink, pale, single } = look;
  const n = (hue: number, level: number) => near(look, hue, level);
  const pink = single ? lerpColor(pale, ink, 0.4) : n(8, 0.66);
  const beak = single ? lerpColor(ink, pale, 0.5) : n(36, 0.7);
  const cream = single ? pale : lerpColor(pale, n(40, 0.8), 0.25);
  const grey = lerpColor(ink, pale, 0.58);
  const brown = lerpColor(n(24, 0.4), ink, 0.12);
  const make = (base: string, soft: string, mark: string, nose = pink): Coat => ({ species, base, soft, mark, pink: nose });
  switch (species) {
    case 'bear': return roll < 0.5 ? make(brown, light(look, brown, 0.55), ink) : roll < 0.75 ? make(cream, pale, brown) : make(lerpColor(ink, pale, 0.2), light(look, n(30, 0.6), 0.4), ink);
    case 'fox': case 'mongoose': return make(species === 'fox' ? n(18, 0.56) : lerpColor(n(30, 0.52), grey, 0.45), pale, ink);
    case 'cat': return roll < 0.35 ? make(n(28, 0.62), pale, n(20, 0.4)) : roll < 0.7 ? make(lerpColor(ink, pale, 0.16), pale, ink) : make(grey, pale, ink);
    case 'rabbit': return make(roll < 0.5 ? cream : light(look, brown, 0.3), pale, brown);
    case 'mouse': return make(grey, light(look, grey, 0.6), ink);
    case 'mole': return make(lerpColor(ink, pale, 0.25), light(look, grey, 0.4), ink);
    case 'pig': return make(light(look, pink, 0.4), pale, pink);
    case 'lion': return make(n(42, 0.72), cream, n(20, 0.42));
    case 'goat': return make(roll < 0.5 ? pale : light(look, brown, 0.35), cream, lerpColor(ink, n(36, 0.6), 0.55));
    case 'sheep': return make(lerpColor(ink, pale, 0.3), lerpColor(ink, pale, 0.45), pale);
    case 'cow': return make(roll < 0.5 ? pale : brown, light(look, pink, 0.5), cream);
    case 'dog': return make(roll < 0.5 ? cream : n(32, 0.6), pale, roll < 0.5 ? brown : lerpColor(ink, brown, 0.4));
    case 'monkey': return make(brown, light(look, n(30, 0.7), 0.45), ink);
    case 'elephant': return make(single ? grey : lerpColor(grey, n(215, 0.55), 0.35), pale, pale);
    case 'frog': return make(n(110, 0.56), light(look, n(90, 0.7), 0.4), ink);
    case 'croc': return make(n(130, 0.46), pale, ink);
    case 'badger': return make(grey, pale, lerpColor(ink, pale, 0.08));
    case 'penguin': return make(lerpColor(ink, pale, 0.12), pale, ink, beak);
    case 'owl': return make(light(look, brown, 0.15), cream, ink, beak);
    case 'duck': return make(roll < 0.5 ? pale : n(50, 0.8), pale, ink, beak);
    case 'hen': return make(roll < 0.6 ? pale : brown, pale, beak, n(4, 0.5));
    case 'camel': return make(lerpColor(n(36, 0.66), pale, 0.15), cream, lerpColor(brown, n(36, 0.6), 0.3));
    case 'horse': return make(roll < 0.5 ? brown : grey, light(look, roll < 0.5 ? brown : grey, 0.35), lerpColor(ink, pale, 0.1));
  }
}

interface Build {
  /** Length of the body, half its height, length of the legs */
  long: number;
  girth: number;
  leg: number;
  /** From the shoulder to the head */
  neck: Dot;
  head: number;
  thick?: number;
  tail?: 'tuft' | 'up' | 'bush' | 'stub' | 'ring';
  hoof?: string;
}

/** An animal on four legs seen from the side, standing on y = 0 and looking to the right */
function beastWalk(pen: Pen, coat: Coat, { long, girth, leg, neck, head, thick = 0.055, tail = 'tuft', hoof }: Build, step = 0.5, mood: Mood = 'smile', over?: () => void, face = 1) {
  const { look } = pen;
  const { base } = coat;
  const far = deep(look, base, 0.18);
  const back = -leg - girth;
  const [hx, sx] = [-long / 2, long / 2];
  const foot = hoof ?? deep(look, base, 0.45);
  const swing = (step - 0.5) * 0.34;
  const limb = (x: number, dx: number, color: string, hind: boolean) => {
    const knee: Dot = [x + dx * 0.5 + (hind ? 0.045 : 0.02), -leg * 0.52];
    pen.limb(color, [[x, back + girth * 0.5], knee, [x + dx, -0.02]], [thick * (hind ? 1.7 : 1.4), thick, thick * 0.82]);
    pen.limb(foot, [[x + dx, -0.03], [x + dx + 0.03, -0.02]], [thick * 0.95, thick * 0.9]);
  };
  limb(hx + 0.12, swing + 0.06, far, true);
  limb(sx - 0.06, -swing + 0.06, far, false);
  if (tail === 'tuft') {
    pen.limb(base, [[hx, back - girth * 0.4], [hx - 0.14, back], [hx - 0.13, -leg * 0.8]], [0.03, 0.022, 0.018]);
    pen.ball(coat.mark, hx - 0.13, -leg * 0.74, 0.045, 0.07);
  } else if (tail === 'up') pen.limb(base, [[hx, back - girth * 0.5], [hx - 0.15, back - girth], [hx - 0.1, back - girth - 0.26]], [0.045, 0.04, 0.025]);
  else if (tail === 'bush') pen.limb(base, [[hx, back - girth * 0.3], [hx - 0.24, back - 0.06], [hx - 0.46, back + 0.08]], [0.05, 0.12, 0.03]);
  else if (tail === 'ring') pen.arc(base, 0.035, hx - 0.05, back - girth * 0.5, 0.05, 1, 6);
  else pen.limb(base, [[hx, back - girth * 0.6], [hx - 0.09, back - girth * 0.9]], [0.05, 0.03]);
  const at: Dot = [sx + neck[0], back + neck[1]];
  if (neck[1] < -0.05) pen.limb(base, [[sx - 0.05, back], [sx + neck[0] * 0.55, back + neck[1] * 0.42], at], [girth * 0.82, girth * 0.52, head * 0.62]);
  const body: Dot[] = [[hx - 0.03, back - girth * 0.1], [hx + 0.08, back - girth], [0, back - girth * 0.9], [sx - 0.04, back - girth * 1.02], [sx + 0.08, back - girth * 0.1], [sx - 0.02, back + girth * 0.9], [0, back + girth], [hx + 0.08, back + girth * 0.8]];
  pen.blob(base, body);
  if (over) pen.clip((c) => traceSmooth(c, body), over);
  limb(hx + 0.04, -swing, base, true);
  limb(sx - 0.02, swing, base, false);
  pen.at(at[0], at[1], head, (p) => beastHead(p, coat, face, mood), 0, false, 0.09);
}

const BUILDS: Record<'camel' | 'goat' | 'dog' | 'lion' | 'cow' | 'horse' | 'fox' | 'pig' | 'sheep', Build> = {
  camel: { long: 0.66, girth: 0.17, leg: 0.52, neck: [0.34, -0.42], head: 0.13, thick: 0.042 },
  goat: { long: 0.6, girth: 0.17, leg: 0.36, neck: [0.18, -0.26], head: 0.14, thick: 0.036, tail: 'stub' },
  dog: { long: 0.52, girth: 0.14, leg: 0.26, neck: [0.14, -0.2], head: 0.17, thick: 0.045, tail: 'up' },
  lion: { long: 0.72, girth: 0.18, leg: 0.34, neck: [0.14, -0.14], head: 0.18, thick: 0.06 },
  cow: { long: 0.8, girth: 0.24, leg: 0.36, neck: [0.2, -0.12], head: 0.18, thick: 0.05 },
  horse: { long: 0.74, girth: 0.19, leg: 0.5, neck: [0.24, -0.36], head: 0.15, thick: 0.048 },
  fox: { long: 0.52, girth: 0.13, leg: 0.24, neck: [0.15, -0.14], head: 0.16, thick: 0.038, tail: 'bush' },
  pig: { long: 0.5, girth: 0.21, leg: 0.18, neck: [0.16, -0.04], head: 0.19, thick: 0.05, tail: 'ring' },
  sheep: { long: 0.5, girth: 0.2, leg: 0.24, neck: [0.17, -0.1], head: 0.14, thick: 0.035, tail: 'stub' },
};

/** A bird on y = 0 that looks to the right, about one unit high */
function bird(pen: Pen, { base, wing, beak, kind = 'pigeon', mood = 'awake' }: { base: string; wing: string; beak: string; kind?: 'pigeon' | 'gull' | 'hen'; mood?: 'awake' | 'sleep' }) {
  const { look } = pen;
  for (const x of [-0.08, 0.1]) pen.line(beak, 0.05, [x, -0.3], [x, -0.02], [x + 0.12, 0]);
  if (kind === 'hen') pen.blob(wing, [[-0.4, -0.5], [-0.85, -1.02], [-0.6, -1.05], [-0.5, -0.92], [-0.3, -0.96], [-0.1, -0.6]]);
  else pen.poly(wing, [[-0.3, -0.52], [-0.92, -0.34], [-0.86, -0.24], [-0.2, -0.28]]);
  const body: Dot[] = [[0.4, -0.96], [0.56, -0.78], [0.46, -0.46], [0.16, -0.24], [-0.24, -0.26], [-0.5, -0.5], [-0.1, -0.64], [0.12, -0.84], [0.2, -0.95]];
  pen.blob(base, body);
  pen.blob(wing, [[0.1, -0.58], [0.12, -0.4], [-0.2, -0.32], [-0.62, -0.44], [-0.3, -0.58]]);
  pen.poly(beak, [[0.53, -0.88], [0.76, -0.78], [0.52, -0.72]]);
  if (kind === 'hen') {
    for (const x of [0.22, 0.34, 0.46]) pen.ball(near(look, 4, 0.5), x, -0.99, 0.08);
    pen.ball(near(look, 4, 0.5), 0.54, -0.64, 0.06, 0.09);
  }
  const eye = distinct(base, [look.ink, look.pale], 95);
  if (mood === 'sleep') pen.arc(eye, 0.035, 0.4, -0.84, 0.06, 0.1, Math.PI);
  else pen.disc(eye, 0.4, -0.82, 0.045);
}

// ── Cloth, tiles and other ornament ─────────

type Print = 'plain' | 'stripes' | 'bars' | 'checks' | 'dots' | 'zigzag' | 'diamonds' | 'waves' | 'scales' | 'stars' | 'flowers' | 'tartan' | 'crosses' | 'rings';
const PRINTS: readonly Print[] = ['stripes', 'dots', 'zigzag', 'checks', 'diamonds', 'scales', 'bars', 'stars', 'waves', 'flowers', 'rings', 'tartan', 'crosses'];

const starTrace = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) {
    const [px, py] = polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y);
    if (i) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
  c.closePath();
};

const heartTrace = (c: Ctx, x: number, y: number, r: number) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
  c.closePath();
};

/** Fills an area with ornament in one colour. Clip it first. The parts never get finer than some pixels. */
function printArea(pen: Pen, print: Print, [x0, y0, x1, y1]: Area, color: string, size: number, second = color) {
  if (print === 'plain') return;
  const { ctx, pixel } = pen;
  const g = Math.max(size, 6 / pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / g) + 1, Math.ceil((y1 - y0) / g) + 1];
  if (cols * rows > 6000) return;
  const each = (draw: (x: number, y: number, i: number, j: number) => void, fill = color) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) draw(x0 + (i + 0.5) * g, y0 + (j + 0.5) * g, i, j);
    ctx.fill();
  };
  const lines = (width: number, trace: (x: number, y: number, i: number) => void, upright: boolean, tone = color) => pen.stroke(tone, width, () => {
    for (let i = 0; i < (upright ? cols : rows); i++) trace(x0 + (i + 0.5) * g, y0 + (i + 0.5) * g, i);
  });
  if (print === 'stripes') for (let i = 0; i < cols; i++) pen.flat(i % 2 ? second : color, x0 + (i + 0.25) * g, y0, g * 0.5, y1 - y0);
  else if (print === 'bars') for (let j = 0; j < rows; j++) pen.flat(j % 2 ? second : color, x0, y0 + (j + 0.25) * g, x1 - x0, g * 0.5);
  else if (print === 'checks') each((x, y, i, j) => { if ((i + j) % 2) ctx.rect(x - g / 2, y - g / 2, g, g); });
  else if (print === 'dots') each((x, y, i, j) => {
    const cx = x + (j % 2 ? g / 2 : 0);
    ctx.moveTo(cx + g * 0.26, y);
    ctx.arc(cx, y, g * 0.26, 0, TAU);
  });
  else if (print === 'zigzag' || print === 'waves') lines(g * 0.3, (_, y) => {
    ctx.moveTo(x0, y);
    for (let k = 1; k <= cols * 2; k++) {
      const [x, up] = [x0 + (k * g) / 2, k % 2 ? -g * 0.42 : 0];
      if (print === 'zigzag') ctx.lineTo(x, y + up);
      else ctx.quadraticCurveTo(x - g / 4, y + (k % 2 ? -g * 0.34 : g * 0.34), x, y);
    }
  }, false);
  else if (print === 'diamonds') each((x, y, _, j) => {
    const cx = x + (j % 2 ? g / 2 : 0);
    ctx.moveTo(cx, y - g * 0.5);
    ctx.lineTo(cx + g * 0.34, y);
    ctx.lineTo(cx, y + g * 0.5);
    ctx.lineTo(cx - g * 0.34, y);
    ctx.closePath();
  });
  else if (print === 'scales') pen.stroke(color, g * 0.14, () => {
    for (let j = 0; j < rows * 2; j++) for (let i = 0; i <= cols; i++) {
      const [cx, cy] = [x0 + (i + (j % 2) * 0.5) * g, y0 + (j * g) / 2];
      ctx.moveTo(cx + g / 2, cy);
      ctx.arc(cx, cy, g / 2, 0, Math.PI);
    }
  });
  else if (print === 'stars') each((x, y, _, j) => starTrace(ctx, x + (j % 2 ? g / 2 : 0), y, g * 0.42));
  else if (print === 'rings') pen.stroke(color, g * 0.15, () => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [cx, cy] = [x0 + (i + 0.5 + (j % 2) * 0.5) * g, y0 + (j + 0.5) * g];
      ctx.moveTo(cx + g * 0.3, cy);
      ctx.arc(cx, cy, g * 0.3, 0, TAU);
    }
  });
  else if (print === 'flowers') {
    each((x, y, _, j) => {
      const cx = x + (j % 2 ? g / 2 : 0);
      for (let k = 0; k < 5; k++) {
        const [px, py] = polar(g * 0.22, (k / 5) * TAU, cx, y);
        ctx.moveTo(px + g * 0.15, py);
        ctx.arc(px, py, g * 0.15, 0, TAU);
      }
    });
    each((x, y, _, j) => {
      const cx = x + (j % 2 ? g / 2 : 0);
      ctx.moveTo(cx + g * 0.11, y);
      ctx.arc(cx, y, g * 0.11, 0, TAU);
    }, second === color ? pen.look.pale : second);
  } else if (print === 'tartan') {
    for (let i = 0; i < cols; i++) pen.flat(withAlpha(color, 0.55), x0 + (i + 0.2) * g, y0, g * 0.42, y1 - y0);
    for (let j = 0; j < rows; j++) pen.flat(withAlpha(color, 0.55), x0, y0 + (j + 0.2) * g, x1 - x0, g * 0.42);
  } else if (print === 'crosses') pen.stroke(color, g * 0.16, () => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [cx, cy, r] = [x0 + (i + 0.5 + (j % 2) * 0.5) * g, y0 + (j + 0.5) * g, g * 0.22];
      ctx.moveTo(cx - r, cy - r);
      ctx.lineTo(cx + r, cy + r);
      ctx.moveTo(cx + r, cy - r);
      ctx.lineTo(cx - r, cy + r);
    }
  });
}

/** An outline with ornament inside */
function printed(pen: Pen, base: string, trace: (c: Ctx) => void, area: Area, print: Print, color: string, size: number, second = color) {
  pen.form(base, trace);
  pen.clip(trace, () => printArea(pen, print, area, color, size, second));
}

/** Speed or wonder strokes around a place */
function sparks(pen: Pen, color: string, x: number, y: number, r: number, count: number, from = 0, to = TAU, width = 0.02) {
  for (let i = 0; i < count; i++) {
    const a = mix(from, to, count > 1 ? i / (count - (to - from >= TAU ? 0 : 1)) : 0.5);
    pen.line(color, width, polar(r, a, x, y), polar(r * 1.35, a, x, y));
  }
}

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── Bears without clothes, about one unit tall, on y = 0 ─────────

interface BearPose {
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  head?: Dot;
  face?: -1 | 0 | 1;
  mood?: Mood;
  nod?: number;
  /** Leaves out legs and lower body, for bears that stand in something */
  sunk?: boolean;
}

function bear(pen: Pen, coat: Coat, pose: BearPose, seated = false) {
  const { look } = pen;
  const { base, soft } = coat;
  const { hands, feet, face = 0, mood, nod = 0, sunk = false } = pose;
  const drop = seated ? 0 : -0.14;
  const head = pose.head ?? [face * 0.05, -0.74 + drop];
  if (!seated && !sunk) for (const [i, [x, y]] of feet.entries()) {
    pen.limb(base, [[(i ? 0.1 : -0.1), drop - 0.1], [x, y - 0.05]], [0.11, 0.088]);
    pen.ball(base, x + (face || (i ? 1 : -1)) * 0.03, y - 0.035, 0.1, 0.06);
  }
  if (!sunk) pen.ball(base, -0.25 * (face || 0), drop - 0.12, 0.06);
  pen.blob(base, [[-0.13, drop - 0.58], [0.13, drop - 0.58], [0.25, drop - 0.3], [0.26, drop - 0.06], [0, drop + 0.02], [-0.26, drop - 0.06], [-0.25, drop - 0.3]]);
  pen.disc(soft, face * 0.06, drop - 0.24, 0.155, 0.2);
  if (seated) for (const [i, [x, y]] of feet.entries()) {
    pen.limb(base, [[(i ? 0.14 : -0.14), -0.08], [x, y - 0.02]], [0.1, 0.085]);
    pen.ball(base, x, y - 0.03, 0.085, 0.1);
    pen.disc(soft, x, y - 0.03, 0.045, 0.055);
  }
  for (const [i, [x, y]] of hands.entries()) {
    const from: Dot = [(i ? 0.17 : -0.17) * (face ? 0.6 : 1), drop - 0.46];
    const mid: Dot = [mix(from[0], x, 0.5) + (i ? 0.045 : -0.045) * (face ? 0 : 1), mix(from[1], y, 0.5) + 0.03];
    pen.limb(i || !face ? base : deep(look, base, 0.14), [from, mid, [x, y]], [0.08, 0.072, 0.062]);
  }
  pen.at(head[0], head[1], 0.24, (p) => beastHead(p, coat, face, mood), nod, false, 0.09);
}

// ── Stencils. One animal is about a unit high, stands on y = 0 and looks to the right. ─────────

interface Inks {
  /** The first sheet of paper, the second and the last */
  main: string;
  dark: string;
  pale: string;
}

interface Sheet {
  draw: (cut: Cutter, inks: Inks) => void;
  /** Small bridges that hold the paper together, as lines across the picture */
  bridges: readonly (readonly [number, number, number, number])[];
  /** Where most of the paint went: middle and radius */
  mist: readonly (readonly [number, number, number])[];
  /** Where wet paint runs down */
  drips?: readonly Dot[];
}

/** Flat shapes without any outline */
class Cutter {
  constructor(readonly pen: Pen) {}
  blob(color: string, ...points: Dot[]) { this.pen.blob(color, points, 0); }
  poly(color: string, ...points: Dot[]) { this.pen.poly(color, points, 0); }
  limb(color: string, points: readonly Dot[], widths: readonly number[]) { this.pen.limb(color, points, widths, 0); }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) { this.pen.disc(color, x, y, rx, ry, turn); }
  eye(inks: Inks, x: number, y: number, r = 0.032) {
    this.disc(inks.pale, x, y, r);
    this.disc(inks.dark, x + r * 0.2, y, r * 0.55);
  }
}

const SHEETS = {
  elephant: {
    draw: (c, k) => {
      c.limb(k.dark, [[-0.27, -0.36], [-0.27, -0.05]], [0.1, 0.09]);
      c.limb(k.dark, [[0.24, -0.4], [0.27, -0.05]], [0.1, 0.09]);
      c.limb(k.dark, [[-0.56, -0.56], [-0.64, -0.4], [-0.62, -0.26]], [0.02, 0.016, 0.03]);
      c.blob(k.main, [-0.52, -0.7], [-0.12, -0.88], [0.24, -0.8], [0.3, -0.45], [0.1, -0.26], [-0.44, -0.24], [-0.6, -0.48]);
      c.limb(k.main, [[-0.46, -0.36], [-0.46, -0.05]], [0.12, 0.1]);
      c.limb(k.main, [[0.07, -0.36], [0.07, -0.05]], [0.12, 0.1]);
      c.disc(k.main, 0.4, -0.72, 0.2, 0.22);
      c.limb(k.main, [[0.5, -0.68], [0.62, -0.48], [0.72, -0.62], [0.7, -0.86]], [0.11, 0.075, 0.055, 0.045]);
      c.blob(k.dark, [0.32, -0.92], [0.1, -0.88], [0.04, -0.62], [0.18, -0.44], [0.32, -0.58]);
      c.blob(k.main, [0.28, -0.84], [0.15, -0.8], [0.12, -0.64], [0.2, -0.55], [0.27, -0.64]);
      c.limb(k.pale, [[0.5, -0.56], [0.58, -0.4]], [0.03, 0.012]);
      for (const x of [-0.46, 0.07]) for (const d of [-0.05, 0.01, 0.07]) c.disc(k.pale, x + d, -0.0, 0.022, 0.028);
      c.eye(k, 0.46, -0.77);
      c.limb(k.dark, [[-0.44, -0.62], [-0.38, -0.44], [-0.4, -0.34]], [0.008, 0.02, 0.006]);
    },
    bridges: [[-0.6, -0.2, 0.4, -0.2], [-0.2, -1, -0.16, -0.22], [0.52, -0.5, 0.8, -0.44]],
    mist: [[-0.1, -0.5, 0.52], [0.45, -0.7, 0.24]],
    drips: [[-0.5, 0.02], [0.03, 0.02], [0.3, 0]],
  },
  hen: {
    draw: (c, k) => {
      for (const x of [-0.08, 0.12]) {
        c.limb(k.dark, [[x, -0.3], [x + 0.02, -0.04]], [0.022, 0.018]);
        c.limb(k.dark, [[x - 0.06, -0.02], [x + 0.13, -0.02]], [0.014, 0.012]);
      }
      c.blob(k.main, [0.26, -0.86], [0.4, -0.8], [0.4, -0.5], [0.2, -0.24], [-0.16, -0.24], [-0.42, -0.5], [-0.6, -0.82], [-0.4, -0.8], [-0.2, -0.62], [0.06, -0.62]);
      for (const [x, y, t] of [[-0.55, -0.84, 0.5], [-0.42, -0.86, 0.75], [-0.3, -0.8, 1]]) c.limb(k.dark, [[-0.3, -0.56], [x, y]], [0.025, 0.04 * t]);
      c.blob(k.dark, [0.08, -0.54], [0.1, -0.36], [-0.12, -0.3], [-0.34, -0.42], [-0.16, -0.54]);
      for (const x of [-0.04, -0.14, -0.24]) c.limb(k.pale, [[x + 0.06, -0.48], [x, -0.4]], [0.016, 0.01]);
      for (const [x, y] of [[0.26, -0.9], [0.33, -0.94], [0.41, -0.9]]) c.disc(k.pale, x, y, 0.05, 0.06);
      c.poly(k.pale, [0.4, -0.8], [0.53, -0.74], [0.4, -0.7]);
      c.disc(k.pale, 0.42, -0.62, 0.035, 0.055);
      c.eye(k, 0.34, -0.77, 0.026);
      for (const [x, y] of [[0.28, -0.56], [0.2, -0.48], [0.3, -0.44], [0.2, -0.36]]) c.disc(k.dark, x, y, 0.02, 0.028);
    },
    bridges: [[-0.7, -0.63, 0.18, -0.6], [0.16, -0.66, 0.5, -0.65], [-0.3, -0.19, 0.4, -0.2]],
    mist: [[-0.05, -0.45, 0.36], [0.32, -0.75, 0.16]],
  },
  cat: {
    draw: (c, k) => {
      c.limb(k.main, [[-0.2, -0.06], [-0.44, -0.08], [-0.5, -0.3], [-0.4, -0.42]], [0.06, 0.055, 0.045, 0.035]);
      c.blob(k.main, [0.06, -0.68], [0.2, -0.5], [0.22, 0], [-0.24, 0.01], [-0.3, -0.24], [-0.14, -0.54]);
      c.disc(k.main, 0.12, -0.78, 0.2, 0.17);
      c.poly(k.main, [-0.06, -0.84], [-0.08, -1.08], [0.08, -0.92]);
      c.poly(k.main, [0.16, -0.94], [0.28, -1.08], [0.3, -0.82]);
      c.poly(k.pale, [-0.03, -0.9], [-0.05, -1.01], [0.04, -0.93]);
      c.poly(k.pale, [0.2, -0.93], [0.26, -1.01], [0.27, -0.88]);
      for (const [y, w] of [[-0.46, 0.13], [-0.34, 0.15], [-0.22, 0.13]]) c.limb(k.dark, [[-0.24, y + 0.06], [-0.24 + w, y]], [0.022, 0.006]);
      for (const x of [0.05, 0.12, 0.19]) c.limb(k.dark, [[x, -0.95], [x, -0.87]], [0.014, 0.005]);
      c.limb(k.dark, [[0.02, -0.26], [0.03, -0.02]], [0.012, 0.012]);
      c.blob(k.pale, [0.1, -0.56], [0.17, -0.46], [0.14, -0.3], [0.08, -0.4]);
      for (const x of [0.07, 0.22]) c.eye(k, x, -0.8, 0.036);
      c.poly(k.dark, [0.125, -0.74], [0.185, -0.74], [0.155, -0.7]);
      for (const s of [-1, 1]) for (const d of [0, 0.03]) c.limb(k.dark, [[0.155 + s * 0.07, -0.71 + d], [0.155 + s * 0.24, -0.73 + d * 2]], [0.006, 0.005]);
    },
    bridges: [[-0.3, -0.6, 0.4, -0.6], [-0.32, -0.12, -0.3, 0.1], [-0.6, -0.34, -0.3, -0.36]],
    mist: [[-0.02, -0.3, 0.26], [0.12, -0.8, 0.2]],
    drips: [[-0.16, -0.02], [0.14, -0.02]],
  },
  penguin: {
    draw: (c, k) => {
      c.blob(k.dark, [0, -1.02], [0.2, -0.88], [0.25, -0.4], [0.16, -0.06], [-0.16, -0.06], [-0.25, -0.4], [-0.2, -0.88]);
      c.blob(k.pale, [0, -0.72], [0.15, -0.6], [0.17, -0.3], [0, -0.12], [-0.17, -0.3], [-0.15, -0.6]);
      for (const s of [-1, 1]) {
        c.limb(k.main, [[s * 0.22, -0.66], [s * 0.38, -0.5], [s * 0.42, -0.3]], [0.05, 0.05, 0.015]);
        c.disc(k.pale, s * 0.085, -0.84, 0.06, 0.07);
        c.disc(k.dark, s * 0.075, -0.835, 0.026, 0.032);
        c.limb(k.dark, [[s * 0.15, -0.93], [s * 0.05, -0.89]], [0.016, 0.016]);
        c.disc(k.main, s * 0.1, -0.03, 0.09, 0.04);
      }
      c.poly(k.main, [-0.05, -0.77], [0.05, -0.77], [0, -0.68]);
      for (const y of [-0.5, -0.38, -0.27]) c.disc(k.main, 0, y, 0.026);
    },
    bridges: [[-0.5, -0.565, 0.5, -0.555], [-0.006, -1.1, -0.006, -0.92]],
    mist: [[0, -0.7, 0.24], [0, -0.35, 0.28]],
  },
  bear: {
    draw: (c, k) => {
      c.blob(k.main, [-0.5, -0.62], [-0.2, -0.74], [0.16, -0.76], [0.3, -0.5], [0.14, -0.22], [-0.46, -0.22], [-0.58, -0.4]);
      c.limb(k.dark, [[-0.26, -0.3], [-0.24, -0.05]], [0.085, 0.075]);
      c.limb(k.dark, [[0.16, -0.34], [0.24, -0.05]], [0.085, 0.075]);
      c.limb(k.main, [[-0.44, -0.36], [-0.46, -0.05]], [0.12, 0.085]);
      c.limb(k.main, [[0.04, -0.36], [0.04, -0.05]], [0.11, 0.085]);
      c.disc(k.main, 0.4, -0.7, 0.2, 0.18);
      c.disc(k.main, 0.28, -0.87, 0.075);
      c.disc(k.main, 0.47, -0.88, 0.07);
      c.disc(k.dark, 0.28, -0.87, 0.036);
      c.disc(k.dark, 0.47, -0.88, 0.032);
      c.disc(k.pale, 0.54, -0.63, 0.12, 0.09);
      c.disc(k.dark, 0.63, -0.67, 0.04, 0.032);
      c.eye(k, 0.42, -0.75, 0.028);
      c.limb(k.dark, [[0.5, -0.59], [0.58, -0.57]], [0.012, 0.008]);
      for (const [x, y] of [[-0.4, -0.5], [-0.24, -0.58], [-0.06, -0.62], [-0.3, -0.36], [-0.1, -0.44]]) c.limb(k.dark, [[x, y], [x - 0.05, y + 0.08]], [0.02, 0.006]);
    },
    bridges: [[-0.62, -0.2, 0.4, -0.2], [0.21, -0.84, 0.24, -0.44], [-0.18, -0.9, -0.16, -0.62]],
    mist: [[-0.14, -0.46, 0.42], [0.42, -0.72, 0.2]],
    drips: [[-0.46, 0], [0.06, 0]],
  },
  hare: {
    draw: (c, k) => {
      c.limb(k.dark, [[0.2, -0.36], [0.42, -0.2], [0.58, -0.24]], [0.055, 0.04, 0.03]);
      c.limb(k.dark, [[-0.3, -0.36], [-0.52, -0.16], [-0.72, -0.12]], [0.08, 0.05, 0.03]);
      c.blob(k.main, [-0.42, -0.5], [-0.14, -0.64], [0.2, -0.56], [0.28, -0.38], [0.02, -0.3], [-0.3, -0.26], [-0.46, -0.36]);
      c.limb(k.main, [[-0.32, -0.36], [-0.42, -0.14], [-0.64, 0]], [0.13, 0.06, 0.035]);
      c.limb(k.main, [[0.2, -0.4], [0.46, -0.32], [0.64, -0.4]], [0.07, 0.045, 0.032]);
      c.disc(k.main, 0.38, -0.66, 0.15, 0.13, 0.3);
      c.limb(k.main, [[0.32, -0.76], [0.14, -0.92], [-0.1, -0.98]], [0.05, 0.055, 0.015]);
      c.limb(k.dark, [[0.36, -0.78], [0.26, -1.0], [0.08, -1.1]], [0.05, 0.05, 0.014]);
      c.limb(k.pale, [[0.26, -0.81], [0.12, -0.92], [-0.02, -0.965]], [0.02, 0.024, 0.006]);
      c.disc(k.pale, -0.5, -0.5, 0.075);
      c.disc(k.pale, 0.46, -0.61, 0.06, 0.05);
      c.disc(k.dark, 0.52, -0.65, 0.024, 0.02);
      c.eye(k, 0.4, -0.7, 0.03);
      for (const [x, y] of [[-0.24, -0.5], [-0.12, -0.55], [-0.02, -0.46], [0.08, -0.52], [-0.16, -0.4]]) c.disc(k.dark, x, y, 0.024, 0.016);
    },
    bridges: [[0.16, -0.7, 0.32, -0.46], [-0.28, -0.7, -0.22, -0.2], [-0.6, -0.2, -0.3, -0.06]],
    mist: [[-0.1, -0.44, 0.36], [0.36, -0.68, 0.17]],
  },
  giraffe: {
    draw: (c, k) => {
      c.limb(k.dark, [[-0.2, -0.4], [-0.16, -0.02]], [0.045, 0.03]);
      c.limb(k.dark, [[0.12, -0.42], [0.18, -0.02]], [0.045, 0.03]);
      c.blob(k.main, [-0.32, -0.56], [0.02, -0.64], [0.2, -0.62], [0.2, -0.42], [-0.02, -0.34], [-0.3, -0.36], [-0.38, -0.46]);
      c.limb(k.main, [[-0.29, -0.42], [-0.3, -0.02]], [0.06, 0.035]);
      c.limb(k.main, [[0.08, -0.42], [0.06, -0.02]], [0.06, 0.035]);
      c.limb(k.main, [[0.08, -0.52], [0.24, -0.86], [0.34, -1.2]], [0.12, 0.07, 0.055]);
      c.limb(k.main, [[0.33, -1.22], [0.42, -1.2], [0.54, -1.13]], [0.085, 0.08, 0.055]);
      c.limb(k.dark, [[0.28, -1.28], [0.18, -1.31]], [0.03, 0.01]);
      for (const x of [0.33, 0.39]) {
        c.limb(k.dark, [[x, -1.28], [x + 0.005, -1.38]], [0.012, 0.012]);
        c.disc(k.dark, x + 0.005, -1.39, 0.024);
      }
      c.limb(k.dark, [[-0.37, -0.48], [-0.46, -0.36], [-0.44, -0.24]], [0.014, 0.012, 0.028]);
      for (const [x, y, r] of [[-0.26, -0.5, 0.05], [-0.13, -0.55, 0.048], [-0.18, -0.42, 0.05], [-0.05, -0.45, 0.046], [0.0, -0.57, 0.04], [0.1, -0.48, 0.046], [0.13, -0.63, 0.04], [0.19, -0.75, 0.036], [0.24, -0.86, 0.032], [0.28, -0.98, 0.029], [0.31, -1.09, 0.026]]) {
        c.poly(k.dark, ...[0, 1, 2, 3, 4].map((i) => polar(r * (i % 2 ? 1.05 : 0.82), i * 1.257 + x * 9, x, y)));
      }
      c.disc(k.pale, 0.54, -1.12, 0.05, 0.042);
      c.eye(k, 0.42, -1.23, 0.026);
    },
    bridges: [[-0.4, -0.3, 0.3, -0.29], [0.02, -0.68, 0.32, -0.71], [0.2, -1.03, 0.42, -1.02]],
    mist: [[-0.06, -0.48, 0.28], [0.24, -0.9, 0.12], [0.42, -1.2, 0.13]],
  },
  fox: {
    draw: (c, k) => {
      c.limb(k.dark, [[-0.22, -0.32], [-0.14, -0.02]], [0.045, 0.028]);
      c.limb(k.dark, [[0.14, -0.32], [0.24, -0.02]], [0.045, 0.028]);
      c.blob(k.main, [-0.34, -0.5], [0, -0.52], [0.2, -0.56], [0.24, -0.36], [0.04, -0.28], [-0.32, -0.28]);
      c.limb(k.main, [[-0.3, -0.34], [-0.34, -0.03]], [0.065, 0.03]);
      c.limb(k.main, [[0.12, -0.34], [0.1, -0.03]], [0.055, 0.03]);
      c.limb(k.main, [[-0.32, -0.42], [-0.52, -0.36], [-0.72, -0.5]], [0.04, 0.12, 0.05]);
      c.limb(k.pale, [[-0.64, -0.46], [-0.74, -0.53], [-0.8, -0.62]], [0.075, 0.05, 0.01]);
      c.blob(k.main, [0.2, -0.82], [0.4, -0.8], [0.48, -0.68], [0.66, -0.56], [0.42, -0.48], [0.2, -0.56], [0.14, -0.7]);
      c.poly(k.main, [0.16, -0.74], [0.14, -1.0], [0.3, -0.8]);
      c.poly(k.main, [0.28, -0.8], [0.36, -0.99], [0.44, -0.74]);
      c.poly(k.dark, [0.185, -0.82], [0.17, -0.94], [0.25, -0.82]);
      c.blob(k.pale, [0.26, -0.56], [0.44, -0.6], [0.63, -0.56], [0.42, -0.485]);
      c.disc(k.dark, 0.645, -0.57, 0.03, 0.024);
      c.eye(k, 0.39, -0.69, 0.027);
      c.blob(k.pale, [0.2, -0.5], [0.24, -0.4], [0.16, -0.3], [0.12, -0.4]);
    },
    bridges: [[-0.42, -0.24, 0.4, -0.24], [0.1, -0.55, 0.34, -0.51], [-0.45, -0.6, -0.42, -0.2]],
    mist: [[-0.08, -0.4, 0.3], [0.34, -0.68, 0.18], [-0.56, -0.44, 0.13]],
  },
  croc: {
    draw: (c, k) => {
      c.limb(k.dark, [[-0.2, -0.22], [-0.12, -0.03]], [0.06, 0.04]);
      c.limb(k.dark, [[0.14, -0.22], [0.24, -0.03]], [0.055, 0.04]);
      for (let i = 0; i < 9; i++) c.poly(k.dark, [-0.62 + i * 0.09, -0.3 - Math.sin((i / 8) * Math.PI) * 0.08], [-0.575 + i * 0.09, -0.42 - Math.sin((i / 8) * Math.PI) * 0.09], [-0.53 + i * 0.09, -0.3 - Math.sin((i / 8) * Math.PI) * 0.08]);
      c.limb(k.main, [[-0.86, -0.06], [-0.6, -0.2], [-0.2, -0.28], [0.18, -0.28]], [0.015, 0.09, 0.14, 0.13]);
      c.limb(k.main, [[-0.3, -0.2], [-0.36, -0.03]], [0.07, 0.045]);
      c.limb(k.main, [[0.06, -0.2], [0.06, -0.03]], [0.06, 0.045]);
      c.limb(k.main, [[0.16, -0.26], [0.36, -0.24], [0.74, -0.22]], [0.1, 0.06, 0.035]);
      c.limb(k.main, [[0.16, -0.32], [0.38, -0.46], [0.72, -0.66]], [0.11, 0.07, 0.04]);
      c.disc(k.main, 0.27, -0.45, 0.075);
      c.poly(k.pale, [0.28, -0.27], [0.7, -0.6], [0.72, -0.25]);
      for (let i = 0; i < 5; i++) {
        c.poly(k.main, [0.36 + i * 0.075, -0.385 - i * 0.045], [0.43 + i * 0.075, -0.43 - i * 0.045], [0.415 + i * 0.075, -0.36 - i * 0.035]);
        c.poly(k.main, [0.38 + i * 0.075, -0.28], [0.45 + i * 0.075, -0.275], [0.41 + i * 0.075, -0.34]);
      }
      c.eye(k, 0.28, -0.465, 0.03);
      for (let i = 0; i < 6; i++) c.disc(k.pale, -0.5 + i * 0.12, -0.17, 0.03, 0.018);
    },
    bridges: [[-0.52, -0.6, -0.5, 0], [-0.04, -0.6, -0.03, 0], [0.5, -0.7, 0.55, -0.43]],
    mist: [[-0.42, -0.22, 0.18], [-0.05, -0.28, 0.2], [0.45, -0.38, 0.2]],
  },
  monkey: {
    draw: (c, k) => {
      c.limb(k.dark, [[0.02, -0.42], [0.2, -0.22], [0.12, -0.02]], [0.06, 0.05, 0.04]);
      c.limb(k.main, [[-0.12, -0.36], [-0.4, -0.3], [-0.46, -0.06], [-0.3, 0.02]], [0.035, 0.032, 0.028, 0.024]);
      c.limb(k.main, [[-0.1, -0.62], [-0.18, -0.9], [-0.06, -1.24]], [0.055, 0.048, 0.042]);
      c.blob(k.main, [-0.14, -0.72], [0.1, -0.72], [0.16, -0.5], [0.06, -0.32], [-0.14, -0.32], [-0.2, -0.5]);
      c.limb(k.main, [[-0.08, -0.38], [-0.02, -0.16], [-0.14, 0]], [0.065, 0.05, 0.04]);
      c.limb(k.dark, [[0.1, -0.66], [0.32, -0.62], [0.42, -0.8]], [0.05, 0.042, 0.034]);
      for (const s of [-1, 1]) {
        c.disc(k.main, 0.12 + s * 0.19, -0.86, 0.065);
        c.disc(k.pale, 0.12 + s * 0.19, -0.86, 0.034);
      }
      c.disc(k.main, 0.12, -0.88, 0.18, 0.17);
      for (const s of [-1, 1]) c.disc(k.pale, 0.12 + s * 0.06, -0.89, 0.08, 0.08);
      c.disc(k.pale, 0.12, -0.8, 0.12, 0.08);
      for (const s of [-1, 1]) c.disc(k.dark, 0.12 + s * 0.055, -0.89, 0.026, 0.032);
      c.limb(k.dark, [[0.06, -0.79], [0.12, -0.765], [0.18, -0.79]], [0.01, 0.014, 0.01]);
      c.blob(k.pale, [-0.04, -0.64], [0.06, -0.6], [0.04, -0.42], [-0.06, -0.42]);
    },
    bridges: [[-0.3, -0.72, 0.5, -0.71], [-0.28, -1.0, -0.02, -0.99], [-0.22, -0.3, 0.3, -0.3]],
    mist: [[-0.02, -0.5, 0.2], [0.12, -0.86, 0.19], [-0.12, -1.0, 0.08]],
  },
  owl: {
    draw: (c, k) => {
      c.blob(k.main, [0, -0.92], [0.22, -0.84], [0.3, -0.5], [0.2, -0.1], [0, -0.02], [-0.2, -0.1], [-0.3, -0.5], [-0.22, -0.84]);
      for (const s of [-1, 1]) {
        c.poly(k.main, [s * 0.08, -0.88], [s * 0.26, -1.04], [s * 0.25, -0.76]);
        c.blob(k.dark, [s * 0.24, -0.62], [s * 0.36, -0.36], [s * 0.24, -0.06], [s * 0.16, -0.26]);
        c.disc(k.pale, s * 0.105, -0.72, 0.105, 0.11);
        c.disc(k.dark, s * 0.095, -0.72, 0.05);
        c.disc(k.pale, s * 0.095 + 0.014, -0.735, 0.015);
        for (const d of [-0.03, 0.03]) c.limb(k.dark, [[s * 0.07 + d, -0.03], [s * 0.07 + d, 0.03]], [0.014, 0.012]);
      }
      c.poly(k.dark, [-0.035, -0.66], [0.035, -0.66], [0, -0.58]);
      for (let j = 0; j < 4; j++) for (let i = 0; i < 3 - (j % 2); i++) c.blob(k.pale, [-0.1 + i * 0.1 + (j % 2) * 0.05, -0.5 + j * 0.095], [-0.065 + i * 0.1 + (j % 2) * 0.05, -0.47 + j * 0.095], [-0.1 + i * 0.1 + (j % 2) * 0.05, -0.43 + j * 0.095], [-0.135 + i * 0.1 + (j % 2) * 0.05, -0.47 + j * 0.095]);
    },
    bridges: [[-0.4, -0.55, 0.4, -0.55], [0, -1.1, 0, -0.84]],
    mist: [[0, -0.7, 0.26], [0, -0.32, 0.27]],
  },
  stag: {
    draw: (c, k) => {
      c.limb(k.dark, [[-0.22, -0.4], [-0.16, -0.02]], [0.05, 0.026]);
      c.limb(k.dark, [[0.14, -0.42], [0.24, -0.24], [0.2, -0.02]], [0.05, 0.034, 0.024]);
      c.blob(k.main, [-0.36, -0.62], [0, -0.62], [0.22, -0.66], [0.24, -0.44], [0.02, -0.36], [-0.32, -0.36]);
      c.limb(k.main, [[-0.3, -0.44], [-0.36, -0.24], [-0.32, -0.02]], [0.08, 0.036, 0.026]);
      c.limb(k.main, [[0.1, -0.44], [0.08, -0.02]], [0.06, 0.026]);
      c.limb(k.main, [[0.14, -0.54], [0.28, -0.74], [0.3, -0.9]], [0.12, 0.08, 0.07]);
      c.limb(k.main, [[0.28, -0.92], [0.4, -0.9], [0.52, -0.84]], [0.075, 0.066, 0.042]);
      c.limb(k.main, [[0.24, -0.94], [0.1, -0.96]], [0.04, 0.012]);
      for (const s of [-1, 1]) {
        c.limb(k.dark, [[0.29 + s * 0.02, -0.98], [0.29 + s * 0.17, -1.12], [0.29 + s * 0.24, -1.34]], [0.022, 0.018, 0.01]);
        c.limb(k.dark, [[0.29 + s * 0.12, -1.07], [0.29 + s * 0.08, -1.24]], [0.016, 0.008]);
        c.limb(k.dark, [[0.29 + s * 0.19, -1.17], [0.29 + s * 0.34, -1.24]], [0.016, 0.008]);
      }
      c.disc(k.dark, 0.54, -0.85, 0.028, 0.024);
      c.eye(k, 0.37, -0.93, 0.026);
      c.disc(k.pale, -0.38, -0.54, 0.045, 0.065);
      for (const [x, y] of [[-0.24, -0.55], [-0.12, -0.5], [-0.02, -0.56], [-0.18, -0.44], [0.06, -0.48], [-0.04, -0.42]]) c.disc(k.pale, x, y, 0.022, 0.018);
    },
    bridges: [[-0.42, -0.31, 0.32, -0.31], [0.12, -0.7, 0.4, -0.75], [-0.08, -0.7, -0.07, -0.3]],
    mist: [[-0.08, -0.5, 0.28], [0.34, -0.9, 0.15], [0.29, -1.16, 0.2]],
  },
  snail: {
    draw: (c, k) => {
      c.limb(k.main, [[-0.62, -0.04], [-0.1, -0.07], [0.36, -0.1], [0.5, -0.32], [0.52, -0.46]], [0.015, 0.07, 0.09, 0.075, 0.07]);
      for (const x of [0.48, 0.58]) {
        c.limb(k.dark, [[x, -0.5], [x + (x - 0.5) * 0.7, -0.68]], [0.014, 0.012]);
        c.disc(k.dark, x + (x - 0.5) * 0.7, -0.7, 0.028);
      }
      c.disc(k.main, -0.06, -0.42, 0.36, 0.35);
      
      coil(c, 0.27, 0.03, 0.036, k.dark);
      for (let i = 0; i < 8; i++) c.disc(k.pale, ...polar(0.315, (i / 8) * TAU + 0.2, -0.06, -0.42), 0.022);
      c.eye(k, 0.53, -0.43, 0.024);
      c.limb(k.dark, [[0.52, -0.35], [0.57, -0.35]], [0.01, 0.01]);
    },
    bridges: [[-0.5, -0.12, 0.36, -0.13], [-0.06, -0.9, -0.05, -0.62], [0.4, -0.24, 0.7, -0.22]],
    mist: [[-0.06, -0.4, 0.34], [0.4, -0.22, 0.14]],
  },
} satisfies Record<string, Sheet>;

function coil(c: Cutter, r0: number, r1: number, w: number, color: string) {
  const points: Dot[] = [];
  for (let i = 0; i <= 22; i++) points.push(polar(mix(r0, r1, i / 22), (i / 22) * TAU * 2.1 + 0.7, -0.06, -0.42));
  c.limb(color, points, points.map((_, i) => w * mix(1, 0.6, i / 22)));
}
type Beast = keyof typeof SHEETS;

/** Paint that went past the paper, then the animal without its bridges, then what ran down */
function spray(pen: Pen, name: Beast, inks: Inks, dust: number, drip: number) {
  const { draw, bridges, mist, drips = [] }: Sheet = SHEETS[name];
  const outside = (x: number, y: number) => {
    let best = 9;
    for (const [mx, my, r] of mist) best = Math.min(best, Math.hypot(x - mx, y - my) - r);
    return best;
  };
  const reach = 0.1 + dust * 0.2;
  const box: Area = [Math.min(...mist.map(([x, , r]) => x - r)) - reach, Math.min(...mist.map(([, y, r]) => y - r)) - reach, Math.max(...mist.map(([x, , r]) => x + r)) + reach, Math.max(...mist.map(([, y, r]) => y + r)) + reach];
  screenTone(pen, withAlpha(inks.main, 0.8), box, (x, y) => (0.18 + dust * 0.4) * Math.min(1, 1 - outside(x, y) / reach), 0.034);
  pen.clip((c) => {
    c.rect(-2, -2, 4, 4);
    const w = Math.max(0.013, 1.1 / pen.pixel);
    for (const [x0, y0, x1, y1] of bridges) {
      const a = Math.atan2(y1 - y0, x1 - x0) + Math.PI / 2;
      const [dx, dy] = [Math.cos(a) * w, Math.sin(a) * w];
      // The other way round than the frame, so that they stay open
      c.moveTo(x0 + dx, y0 + dy);
      c.lineTo(x1 + dx, y1 + dy);
      c.lineTo(x1 - dx, y1 - dy);
      c.lineTo(x0 - dx, y0 - dy);
      c.closePath();
    }
  }, () => draw(new Cutter(pen), inks));
  for (const [k, [x, y]] of drips.entries()) pen.limb(inks.main, [[x, y], [x, y + 0.05 + ((drip * (k + 3) * 7) % 1) * 0.12]], [0.012, 0.014], 0);
}

// ── The street ─────────

type Wall = 'bricks' | 'plaster' | 'shutters' | 'planks' | 'tiles';

interface Street {
  /** The cell: x from -HALF to HALF, y = 0 is the pavement */
  pen: Pen;
  beast: (name: Beast, x: number, y: number, size?: number, turn?: number, mirror?: boolean, which?: number) => void;
  guest: (key: number, x: number, y: number, size: number, pose: Pose, change?: Partial<Wear>, extra?: Extras, mirror?: boolean) => void;
  tone: (k: number) => string;
  steel: string;
  wood: string;
  glow: string;
  dark: string;
}

const HALF = 0.72;

function sprayCan(pen: Pen, color: string) {
  pen.box(color, -0.032, -0.03, 0.064, 0.12, 0.014);
  pen.box(pen.look.pale, -0.02, -0.055, 0.04, 0.03, 0.008);
}

function pipe(pen: Pen, steel: string, x: number, y0: number, y1: number) {
  pen.box(steel, x - 0.032, y0, 0.064, y1 - y0);
  pen.flat(light(pen.look, steel, 0.4), x - 0.018, y0, 0.014, y1 - y0);
  for (let y = y1 - 0.42; y > y0; y -= 0.46) pen.box(deep(pen.look, steel, 0.2), x - 0.045, y, 0.09, 0.04, 0.008);
}

interface Spot { wall: Wall; scene: (street: Street) => void }

const SPOTS: readonly Spot[] = [
  { wall: 'bricks', scene: ({ pen, beast, steel }) => { // Drinks from the drainpipe
    beast('elephant', -0.12, -0.1, 1);
    pipe(pen, steel, 0.6, -1.4, -1.06);
    pen.limb(steel, [[0.6, -1.08], [0.6, -1.02], [0.55, -0.97]], [0.034, 0.038, 0.042]);
    const wet = near(pen.look, 205, 0.66);
    for (const [x, y, r] of [[0.48, -0.88, 0.024], [0.45, -0.78, 0.018], [0.64, -0.86, 0.018], [0.66, -0.74, 0.014]]) pen.form(wet, (c) => { c.moveTo(x, y - r * 2); c.quadraticCurveTo(x + r * 1.4, y + r, x, y + r); c.quadraticCurveTo(x - r * 1.4, y + r, x, y - r * 2); }, 0);
  } },
  { wall: 'shutters', scene: ({ beast }) => { // Crosses the shutters with the children
    beast('hen', 0.16, -0.12, 0.98);
    beast('hen', -0.38, -0.12, 0.34, 0, false, 1);
    beast('hen', -0.6, -0.12, 0.3, 0, false, 1);
  } },
  { wall: 'plaster', scene: ({ pen, beast, tone, steel, dark, glow }) => { // Waits at a real fish shop
    const x0 = 0.02;
    pen.box(tone(2), x0 - 0.04, -1.02, 0.68, 1.02, 0.01);
    pen.box(glow, x0, -0.86, 0.6, 0.5, 0.01);
    pen.box(steel, x0 - 0.03, -0.38, 0.66, 0.06, 0.01);
    for (const [k, x] of [0.1, 0.26, 0.42, 0.55].entries()) {
      const fish = k % 2 ? tone(1) : light(pen.look, steel, 0.3);
      pen.line(dark, 0.01, [x0 + x, -0.86], [x0 + x, -0.79]);
      pen.blob(fish, [[x0 + x, -0.8], [x0 + x + 0.052, -0.68], [x0 + x + 0.012, -0.55], [x0 + x + 0.05, -0.48], [x0 + x - 0.05, -0.48], [x0 + x - 0.012, -0.55], [x0 + x - 0.052, -0.68]]);
      pen.disc(dark, x0 + x + 0.012, -0.74, 0.012);
      for (const y of [-0.68, -0.63]) pen.arc(deep(pen.look, fish, 0.4), 0.01, x0 + x, y, 0.024, 0.2, Math.PI - 0.2);
    }
    for (let k = 0; k < 6; k++) pen.form(k % 2 ? pen.look.pale : tone(0), (c) => { const [a, b] = [x0 - 0.08 + k * 0.127, x0 - 0.08 + (k + 1) * 0.127]; c.moveTo(a, -1.12); c.lineTo(b, -1.12); c.lineTo(b, -0.95); c.arc((a + b) / 2, -0.95, (b - a) / 2, 0, Math.PI); c.closePath(); });
    beast('cat', -0.38, -0.1, 0.82);
  } },
  { wall: 'tiles', scene: ({ pen, beast }) => { // Sprayed upside down, and complains
    beast('penguin', 0, -1.2, 1.04, Math.PI);
    sparks(pen, pen.look.pale, 0, -0.36, 0.33, 5, Math.PI * 0.14, Math.PI * 0.4, 0.022);
    sparks(pen, pen.look.pale, 0, -0.36, 0.33, 5, Math.PI * 0.6, Math.PI * 0.86, 0.022);
  } },
  { wall: 'bricks', scene: ({ pen, beast }) => { // Two that overlap are friends
    beast('bear', -0.08, -0.12, 0.98);
    beast('hare', 0.28, -0.05, 0.6, -0.06, true, 1);
    pen.form(near(pen.look, 6, 0.56), (c) => heartTrace(c, 0.06, -1.1, 0.055), 0);
  } },
  { wall: 'plaster', scene: ({ pen, beast, tone, wood, dark, glow }) => { // Eats the real flowers
    pen.box(pen.look.pale, 0.22, -1.3, 0.44, 0.42, 0.01);
    pen.box(glow, 0.26, -1.26, 0.36, 0.36);
    pen.box(pen.look.pale, 0.43, -1.26, 0.025, 0.36);
    beast('giraffe', -0.16, -0.08, 0.86);
    pen.box(wood, 0.22, -0.92, 0.46, 0.12, 0.015);
    for (let k = 0; k < 6; k++) {
      const [x, y] = [0.27 + k * 0.072, -0.98 - (k % 2) * 0.05];
      pen.line(near(pen.look, 130, 0.42), 0.014, [x, -0.92], [x, y]);
      for (let i = 0; i < 5; i++) pen.disc(tone(k), ...polar(0.024, i * 1.257, x, y), 0.018);
      pen.disc(dark, x, y, 0.012);
    }
  } },
  { wall: 'planks', scene: ({ pen, beast, steel, wood }) => { // Looks through the bins
    beast('fox', -0.16, -0.1, 1);
    pen.box(steel, 0.42, -0.42, 0.26, 0.42, [0.01, 0.01, 0.03, 0.03]);
    for (const x of [0.48, 0.55, 0.62]) pen.line(deep(pen.look, steel, 0.35), 0.014, [x, -0.36], [x, -0.05]);
    pen.at(0.56, -0.5, 1, (p) => { p.ball(steel, 0, 0, 0.16, 0.045); p.box(steel, -0.03, -0.07, 0.06, 0.03, 0.01); }, 0.25);
    pen.limb(near(pen.look, 50, 0.7), [[0.46, -0.44], [0.4, -0.5], [0.36, -0.44]], [0.02, 0.026, 0.01]);
    pen.poly(wood, [[0.6, -0.44], [0.66, -0.56], [0.69, -0.46]]);
  } },
  { wall: 'bricks', scene: ({ pen, beast, steel }) => { // A real pigeon is its dentist
    beast('croc', -0.02, -0.16, 0.92);
    const grey = lerpColor(steel, pen.look.pale, 0.35);
    pen.limb(pen.look.pale, [[0.3, -1.02], [0.72, -1.0]], [0.018, 0.018]);
    for (const [x, m] of [[0.42, false], [0.6, true]] as const) pen.at(x, -1.03, 0.2, (p) => bird(p, { base: grey, wing: deep(pen.look, grey, 0.35), beak: near(pen.look, 32, 0.6) }), 0, m, 0.05);
  } },
  { wall: 'plaster', scene: ({ pen, beast, tone, wood }) => { // Hangs on a real washing line
    pen.curve(wood, 0.018, [[-HALF, -1.24], [0, -1.13], [HALF, -1.24]]);
    for (const [k, x] of [-0.56, 0.22, 0.48].entries()) printed(pen, tone(k + 1), (c) => {
      const y = -1.17 - (Math.abs(x) > 0.3 ? 0.02 : -0.01);
      if (k === 1) { c.moveTo(x - 0.1, y); c.lineTo(x + 0.1, y); c.lineTo(x + 0.17, y + 0.12); c.lineTo(x + 0.1, y + 0.13); c.lineTo(x + 0.1, y + 0.32); c.lineTo(x - 0.1, y + 0.32); c.lineTo(x - 0.1, y + 0.13); c.lineTo(x - 0.17, y + 0.12); } else c.rect(x - 0.1, y, 0.2, 0.34);
      c.closePath();
    }, [x - 0.2, -1.25, x + 0.2, -0.8], pick(PRINTS, (k * 0.31 + 0.05) % 1), pen.look.pale, 0.07);
    beast('monkey', -0.14, -0.16, 0.8);
  } },
  { wall: 'planks', scene: ({ pen, beast, steel, glow }) => { // Sits on the arm of a real lamp
    beast('owl', -0.16, -0.62, 0.72);
    pen.limb(steel, [[-0.72, -0.6], [0.3, -0.6], [0.44, -0.54]], [0.022, 0.022, 0.018]);
    pen.limb(steel, [[-0.7, -0.36], [-0.42, -0.6]], [0.014, 0.014]);
    pen.facet(withAlpha(glow, 0.32), [0.36, -0.42], [0.52, -0.42], [0.76, 0], [0.12, 0]);
    pen.form(steel, (c) => { c.moveTo(0.3, -0.42); c.quadraticCurveTo(0.44, -0.6, 0.58, -0.42); c.closePath(); });
    pen.ball(glow, 0.44, -0.41, 0.05, 0.035);
  } },
  { wall: 'tiles', scene: ({ pen, beast, tone, steel }) => { // Jumps over a real bicycle
    beast('hare', 0, -0.52, 0.86, -0.12);
    for (const x of [-0.26, 0.26]) {
      pen.arc(pen.look.ink, 0.03, x, -0.18, 0.165, 0, TAU);
      for (let k = 0; k < 4; k++) pen.line(steel, 0.008, polar(0.15, k * 0.785, x, -0.18), polar(-0.15, k * 0.785, x, -0.18));
    }
    for (const [a, b] of [[[-0.26, -0.18], [-0.1, -0.4]], [[-0.1, -0.4], [0.18, -0.42]], [[0.26, -0.18], [0.16, -0.5]], [[-0.02, -0.18], [0.18, -0.42]], [[-0.02, -0.18], [-0.12, -0.48]], [[-0.26, -0.18], [-0.02, -0.18]]] as const) pen.limb(tone(0), [a, b], [0.015, 0.015]);
    pen.limb(pen.look.ink, [[-0.2, -0.5], [-0.06, -0.49]], [0.024, 0.016]);
    pen.limb(steel, [[0.16, -0.5], [0.08, -0.53]], [0.014, 0.014]);
  } },
  { wall: 'bricks', scene: ({ pen, beast, tone }) => { // Birds have moved into the antlers
    beast('stag', -0.08, -0.1, 0.9);
    for (const [x, y, k, m] of [[-0.06, -1.27, 0, false], [0.4, -1.29, 1, true]] as const) pen.at(x, y, 0.17, (p) => bird(p, { base: toned(pen.look, tone(k), 0.6), wing: toned(pen.look, tone(k), 0.4), beak: near(pen.look, 40, 0.7) }), 0, m, 0.05);
  } },
  { wall: 'plaster', scene: ({ pen, beast, guest, tone, wood }) => { // The painter with the paper
    const paper = lerpColor(pen.look.pale, wood, 0.22);
    pen.at(-0.24, -0.34, 1, (p) => {
      p.box(paper, -0.45, -0.72, 0.9, 0.8, 0.01);
      for (const [x, y] of [[-0.45, -0.72], [0.45, -0.72], [-0.45, 0.08], [0.45, 0.08]]) p.at(x, y, 1, (q) => q.flat(withAlpha(tone(1), 0.85), -0.06, -0.018, 0.12, 0.036), x * y > 0 ? -0.7 : 0.7);
    });
    beast('snail', -0.24, -0.38, 0.72);
    guest(0, 0.46, 0, 0.7, posed('point', { hands: [[-0.1, -0.5], [0.24, -0.78]], mood: 'smile' }), { hat: 'cap', child: false }, { held: [(p) => sprayCan(p, tone(3)), (p) => {
      sprayCan(p, tone(1));
      screenTone(p, withAlpha(tone(1), 0.75), [0.02, -0.22, 0.42, 0.14], (x, y) => (Math.abs(y + 0.045) < x * 0.42 ? 0.5 - x * 0.9 : 0), 0.03);
    }] }, true);
  } },
];

// scheme-mode: semantic — bg tints the walls, foregrounds for paint, shops and clothes
export const stencilWallAnimals: PatternGenerator = {
  name: 'stencil-wall-animals',
  displayName: 'Stencil Wall Animals',
  description:
    'Someone sprays animals through paper at night, and in the morning they have moved: an elephant drinks from the drainpipe, a hen crosses the shutters, a cat waits at a real fish shop, and one that hangs upside down complains.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stencilSize = getParam(options, paramDefs, 'stencilSize');
    const dust = getParam(options, paramDefs, 'sprayDust');
    const life = getParam(options, paramDefs, 'street');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.35, 62);
    const [slideX, slideY, firstSpot, spotStep, firstTone] = rolls(forkRand(rand), 5);
    const stride = pick([1, 5, 7, 11], spotStep);
    const cellAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.012);

    const colors = look.brights;
    const down = 1.62;
    const across = HALF * 2;
    const [offX, offY] = [(slideX - 0.5) * across, 0.66 + (slideY - 0.5) * 0.3];
    const steel = single ? lerpColor(ink, pale, 0.45) : lerpColor(lerpColor(ink, pale, 0.45), near(look, 210, 0.5), 0.2);
    const glow = near(look, 46, 0.84);
    const wood = single ? toned(look, colors[0], 0.3) : lerpColor(near(look, 26, 0.42), steel, 0.2);
    const wallTone = (color: string, level: number) => night ? lerpColor(bg, toned(look, color, 0.3), 0.4 + level * 0.3) : lerpColor(bg, toned(look, color, 0.62), 0.3 + level * 0.3);

    const drawWall = (p: Pen, kind: Wall, color: string, more: number) => {
      const base = wallTone(color, more);
      const line = lerpColor(base, ink, night ? 0.4 : 0.16);
      const other = lerpColor(base, night ? pale : bg, night ? 0.05 : 0.3);
      p.flat(base, -HALF - 0.002, -1.42, across + 0.004, 1.44);
      if (kind === 'bricks') {
        const h = Math.max(0.088, 5 / unit);
        const rows = Math.ceil(1.4 / h - 0.4);
        p.form(other, (c) => { for (let j = 0; j < rows; j++) for (let i = 0; i < 5; i++) if (wrap(i * 3 + j * 5, 7) < 2) c.rect(-HALF + (i + (j % 2) * 0.5) * (across / 5), -(j + 1) * h, across / 5 - (i === 4 && j % 2 ? across / 10 : 0), h); }, 0);
        p.stroke(line, 0.01, (c) => {
          for (let j = 0; j < rows; j++) {
            c.moveTo(-HALF, -j * h);
            c.lineTo(HALF, -j * h);
            for (let i = 0; i < 5; i++) { const x = -HALF + (i + (j % 2) * 0.5) * (across / 5); c.moveTo(x, -j * h); c.lineTo(x, -(j + 1) * h); }
          }
        });
      } else if (kind === 'shutters') for (let j = 0; j < 14; j++) {
        p.flat(j % 2 ? other : base, -HALF, -1.4 + j * 0.1, across, 0.1);
        p.flat(line, -HALF, -1.4 + j * 0.1, across, 0.014);
      }
      else if (kind === 'planks') for (let i = 0; i < 7; i++) {
        p.flat(i % 2 ? other : base, -HALF + (i * across) / 7, -1.4, across / 7, 1.4);
        p.flat(line, -HALF + (i * across) / 7, -1.4, 0.014, 1.4);
        p.disc(line, -HALF + ((i + 0.5) * across) / 7, -1.22, 0.012);
        p.disc(line, -HALF + ((i + 0.5) * across) / 7, -0.2, 0.012);
      }
      else if (kind === 'tiles') p.form(other, (c) => { for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) if ((i + j) % 2) c.rect(-HALF + (i * across) / 8, -1.44 + j * 0.18, across / 8, 0.18); }, 0);
      else for (const [x, y, w] of [[-0.5, -1.1, 0.2], [0.36, -0.3, 0.24], [-0.3, -0.24, 0.16], [0.5, -1.24, 0.14]]) p.blob(other, [[x - w, y], [x - w * 0.2, y - 0.09], [x + w, y - 0.03], [x + w * 0.7, y + 0.08], [x - w * 0.5, y + 0.07]], 0);
    };

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [c0, c1] = span(halfX, shift, across);
      const cells = Array.from({ length: c1 - c0 + 1 }, (_, i) => {
        const col = c0 + i;
        const seed = rolls(cellAt(row, col), 7);
        return { col, seed, x: shift + (col + 0.5) * across, spot: SPOTS[wrap((col + row * 3) * stride + Math.floor(firstSpot * SPOTS.length), SPOTS.length)] };
      });
      const toneOf = (k: number) => colors[wrap(k, colors.length)];
      for (const { col, seed, x, spot } of cells) pen.at(x, base, 1, (p) => {
        const wallColor = toneOf(col + row * 2 + Math.floor(firstTone * colors.length));
        drawWall(p, spot.wall, spot.wall === 'bricks' && !single ? near(look, 14, 0.5) : wallColor, seed[0]);
      });
      // Gutter and pavement
      const curb = night ? lerpColor(bg, steel, 0.45) : lerpColor(steel, bg, 0.45);
      pen.box(steel, -halfX - 0.1, base - 1.46, halfX * 2 + 0.2, 0.06, 0);
      pen.flat(curb, -halfX - 0.1, base - 0.002, halfX * 2 + 0.2, 0.17);
      pen.flat(lerpColor(curb, ink, 0.45), -halfX - 0.1, base + 0.13, halfX * 2 + 0.2, 0.05);
      const [s0, s1] = span(halfX, shift, 0.36);
      for (let i = s0; i <= s1; i++) pen.line(lerpColor(curb, ink, 0.28), 0.012, [shift + i * 0.36, base], [shift + i * 0.36 - 0.05, base + 0.13]);

      for (const { col, seed, x, spot } of cells) pen.at(x, base, 1, (p) => {
        const wallColor = toneOf(col + row * 2 + Math.floor(firstTone * colors.length));
        const back = wallTone(spot.wall === 'bricks' && !single ? near(look, 14, 0.5) : wallColor, seed[0]);
        if (col !== c0) pipe(p, steel, -HALF, -1.4, 0);
        const inksOf = (which: number): Inks => {
          const wanted = toneOf(Math.floor(seed[1] * colors.length) + which);
          const clear = night ? 0.66 : 0.44;
          const main = distinct(back, [wanted, ...colors.slice(which % colors.length), ...colors].map((color) => toned(look, color, clear)), 95);
          return { main, dark: night ? lerpColor(bg, ink, 0.6) : lerpColor(ink, main, 0.1), pale: lerpColor(pale, main, 0.06) };
        };
        const guest: Street['guest'] = (key, gx, gy, size, pose, change = {}, extra = {}, mirror = false) => {
          const wear = wearOf(look, guestAt(row, col, key), back, colors.map((color) => toned(look, color, night ? 0.62 : 0.48)));
          p.disc(withAlpha(ink, 0.2), gx, gy + 0.01, 0.2 * size, 0.022);
          p.at(gx, gy, size, (q) => drawPerson(q, { ...wear, ...change }, pose, extra), 0, mirror, 0.02);
        };
        spot.scene({
          pen: p,
          steel,
          wood,
          glow,
          dark: lerpColor(ink, wood, 0.12),
          tone: (k) => toned(look, toneOf(Math.floor(seed[2] * colors.length) + k), night ? 0.6 : 0.52),
          beast: (name, bx, by, size = 1, turn = 0, mirror = false, which = 0) => p.at(bx, by, size * (turn > 3 ? 1 : stencilSize), (q) => spray(q, name, inksOf(which), dust, seed[3]), turn, mirror),
          guest,
        });
        // Who walks by in the morning, or should have looked at night
        const [, , , , who, there, side] = seed;
        if (spot === SPOTS[12] || there > life * 0.62) return;
        const gx = side < 0.5 ? -0.5 + side * 0.4 : 0.22 + side * 0.24;
        const y = 0.09;
        if (who < 0.2) { // The guard, and nobody has seen anything
          p.box(wood, gx - 0.13, y - 0.24, 0.26, 0.03, 0.008);
          p.box(wood, gx - 0.15, y - 0.52, 0.03, 0.52, 0.008);
          p.box(wood, gx + 0.09, y - 0.22, 0.03, 0.22, 0.008);
          guest(1, gx, y - 0.23, 0.56, posed('sit', { neck: [-0.03, -0.35], mood: 'sleep', nod: 0.28, hands: [[0.12, -0.1], [0.14, -0.08]], feet: [[0.26, 0.38], [0.2, 0.4]] }), { hat: 'cap', style: 6, legs: 'trousers', child: false });
          p.ball(pale, gx + 0.17, y - 0.5, 0.022);
          p.ball(pale, gx + 0.22, y - 0.57, 0.032);
        } else if (who < 0.4) { // With a torch
          p.facet(withAlpha(glow, 0.34), [gx + 0.16, y - 0.36], [gx + 0.62, y - 0.72], [gx + 0.66, y - 0.3]);
          guest(2, gx, y, 0.58, posed('hold', { hands: [[-0.1, -0.5], [0.24, -0.62]], mood: 'open' }), {}, { held: [null, (q) => { q.box(ink, -0.03, -0.03, 0.11, 0.05, 0.01); q.box(glow, 0.07, -0.04, 0.03, 0.07, 0.01); }] });
        } else if (who < 0.6) guest(3, gx, y, 0.46, posed('cheer'), { child: true });
        else if (who < 0.8) guest(4, gx, y, 0.6, posed('point'), {}, {}, side > 0.5);
        else {
          guest(5, gx - 0.16, y, 0.58, posed('walk', { hands: [[-0.13, -0.5], [0.24, -0.56]] }));
          p.line(wood, 0.012, [gx - 0.02, y - 0.32], [gx + 0.16, y - 0.2]);
          p.at(gx + 0.22, y, 0.34, (q) => beastWalk(q, coatOf(look, 'dog', side), BUILDS.dog, who * 3 % 1, 'open'), 0, false, 0.03);
        }
      });
    }
    ctx.restore();
  },
};
