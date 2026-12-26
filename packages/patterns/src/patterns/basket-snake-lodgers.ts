import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'basketSize', label: 'Basket Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'snakes', label: 'Snakes', min: 0.35, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'market', label: 'Market', min: 0.25, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Snakes ─────────

interface Skin {
  base: string;
  mark: string;
  belly: string;
  kind: 'rings' | 'diamonds' | 'dots' | 'ribbon' | 'pairs';
}

/** A patterned snake along a path. Give the path from the tail to the head. */
function snakeBody(pen: Pen, skin: Skin, path: readonly Dot[], fat: number, taper = true) {
  const n = path.length;
  const widths = path.map((_, i) => (taper ? fat * Math.min(1, 0.22 + (i / Math.max(1, n - 1)) * 2.4) : fat));
  pen.limb(skin.base, path, widths);
  const spots = sampleLimb(path, widths, 8);
  let far = 0;
  let next = fat * 1.6;
  const every = Math.max(fat * (skin.kind === 'rings' ? 2.4 : 2.1), 6 / pen.pixel);
  if (skin.kind === 'ribbon') pen.limb(skin.mark, path, widths.map((w) => w * 0.34), 0);
  for (let i = 1; i < spots.length; i++) {
    const [[x0, y0], [x, y, w]] = [spots[i - 1], spots[i]];
    const long = Math.hypot(x - x0, y - y0);
    while (far + long >= next) {
      const t = (next - far) / long;
      const [px, py] = [mix(x0, x, t), mix(y0, y, t)];
      const a = Math.atan2(y - y0, x - x0);
      const [cos, sin] = [Math.cos(a), Math.sin(a)];
      const at = (along: number, across: number): Dot => [px + cos * along - sin * across, py + sin * along + cos * across];
      if (skin.kind === 'rings') pen.facet(skin.mark, at(-w * 0.42, -w * 0.96), at(w * 0.42, -w * 0.96), at(w * 0.42, w * 0.96), at(-w * 0.42, w * 0.96));
      else if (skin.kind === 'diamonds') pen.facet(skin.mark, at(-w * 0.85, 0), at(0, -w * 0.72), at(w * 0.85, 0), at(0, w * 0.72));
      else if (skin.kind === 'dots') pen.disc(skin.mark, px, py, w * 0.5);
      else if (skin.kind === 'pairs') for (const s of [-1, 1]) pen.disc(skin.mark, ...at(s * w * 0.2, s * w * 0.42), w * 0.32);
      else for (const s of [-1, 1]) pen.disc(skin.belly, ...at(0, s * w * 0.66), w * 0.17);
      next += every;
    }
    far += long;
  }
}

/** A friendly head with a radius of about one; it looks to the right */
function snakeHead(pen: Pen, skin: Skin, x: number, y: number, r: number, turn: number, mirror: boolean, mood: 'smile' | 'shut' | 'kiss' = 'smile') {
  const { look } = pen;
  pen.at(x, y, r, (p) => {
    const eye = distinct(skin.base, [look.ink, look.pale], 95);
    if (mood === 'smile') p.stroke(near(look, 2, 0.5), 0.13, (c) => {
      c.moveTo(1.2, 0.3);
      c.quadraticCurveTo(1.6, 0.36, 1.85, 0.2);
      c.lineTo(2.1, 0.06);
      c.moveTo(1.85, 0.2);
      c.lineTo(2.12, 0.34);
    });
    p.blob(skin.base, [[-0.9, 0.1], [-0.7, -0.66], [0.1, -0.86], [0.95, -0.36], [1.36, 0.14], [0.96, 0.62], [0, 0.72], [-0.7, 0.62]]);
    p.disc(skin.mark, -0.34, -0.42, 0.26, 0.2, 0.3);
    if (mood === 'shut') p.arc(eye, 0.12, 0.34, -0.26, 0.22, 0.1, Math.PI - 0.1);
    else {
      p.disc(look.pale, 0.36, -0.28, 0.3);
      p.disc(look.ink, 0.44, -0.26, 0.16, 0.19);
      p.disc(look.pale, 0.38, -0.35, 0.06);
    }
    p.disc(lerpColor(skin.base, near(look, 4, 0.5), look.single ? 0 : 0.45), 0.06, 0.18, 0.18, 0.13);
    p.curve(eye, 0.09, [[1.16, 0.22], [0.8, 0.36], [0.36, 0.26]]);
  }, turn, mirror, 0.13);
}

// ── Baskets ─────────

interface Form {
  /** Height, and half the width from the top (0) to the bottom (1) */
  high: number;
  wide: (t: number) => number;
}
const FORMS = {
  bowl: { high: 0.44, wide: (t) => 0.5 - t * t * 0.17 },
  jar: { high: 0.72, wide: (t) => 0.27 + Math.sin(t * Math.PI * 0.86 + 0.14) * 0.15 },
  hamper: { high: 0.62, wide: (t) => 0.4 - t * 0.06 },
  egg: { high: 0.54, wide: (t) => 0.3 + Math.sin(0.35 + t * 2.4) * 0.17 },
  creel: { high: 0.5, wide: (t) => 0.3 + t * 0.17 - t ** 5 * 0.06 },
  box: { high: 0.36, wide: () => 0.45 },
  gourd: { high: 0.74, wide: (t) => (t < 0.42 ? 0.17 + Math.sin((t / 0.42) * Math.PI) * 0.08 : 0.17 + Math.sin(((t - 0.42) / 0.58) * Math.PI * 0.84) * 0.25) },
  pail: { high: 0.56, wide: (t) => 0.42 - t * 0.14 },
} satisfies Record<string, Form>;

/** Whether the strand that runs across lies on top at a crossing */
const WEAVES: readonly ((i: number, j: number) => boolean)[] = [
  (i, j) => wrap(i + j, 2) === 0,
  (i, j) => wrap(i + j, 4) < 2,
  (i, j) => wrap(Math.floor(i / 2) + j, 2) === 0,
  (i, j) => wrap(wrap(i, 8) < 4 ? i + j : i - j + 7, 4) < 2,
  (i, j) => wrap(i + j * 2, 3) !== 0,
  (i, j) => wrap(i * 2 + j, 5) !== 0,
  (i, j) => wrap(i + Math.floor(j / 2), 2) === 0,
  (i, j) => wrap(i + (wrap(j, 2) ? 0 : 2), 4) !== 0,
];

interface Lodger {
  /** Row of the weave it runs through */
  row: number;
  skin: Skin;
  /** Comes out on the right (1) or on the left (-1) */
  side: 1 | -1;
  /** 0 looks down, 1 looks far up */
  rise: number;
  mood: 'smile' | 'shut';
}

interface Straw {
  /** Colours of the strands that run across, and of those that stand */
  across: readonly string[];
  standing: string;
  gap: string;
  rim: string;
}

const ROW = 0.082;

/** A woven basket on y = 0. Lodgers are strands like all others: over and under in turn. */
function basket(pen: Pen, form: Form, weave: number, straw: Straw, lodgers: readonly Lodger[]) {
  const { high, wide } = form;
  const over = WEAVES[wrap(weave, WEAVES.length)];
  const rows = Math.round(high / ROW);
  const cols = 2 * Math.round((wide(0.5) * 2) / 0.088 / 2);
  const place = (u: number, t: number): Dot => [Math.sin(u * 1.28) / Math.sin(1.28) * wide(Math.max(0, Math.min(1, t))), -high + t * high + (1 - u * u) * 0.035 * (0.3 + t)];
  const outline = (c: Ctx) => {
    const points: Dot[] = [];
    for (let k = 0; k <= 8; k++) points.push(place(1, k / 8));
    for (let k = 1; k < 6; k++) points.push(place(1 - k / 3, 1));
    for (let k = 8; k >= 0; k--) points.push(place(-1, k / 8));
    for (const point of points) c.lineTo(...point);
    c.closePath();
  };
  pen.disc(withAlpha(pen.look.ink, 0.25), 0.03, 0.015, wide(1) + 0.08, 0.05);
  pen.form(straw.gap, outline, 0.03);
  const cell = (i: number, j: number, across: boolean) => {
    const [u0, u1] = [(i / cols) * 2 - 1, ((i + 1) / cols) * 2 - 1];
    const [t0, t1] = [j / rows, (j + 1) / rows];
    const [du, dt] = [(u1 - u0) * (across ? -0.1 : 0.13), (t1 - t0) * (across ? 0.1 : -0.16)];
    const color = across ? straw.across[wrap(j, straw.across.length)] : straw.standing;
    const [a, b, c, d] = [place(u0 + du, t0 + dt), place(u1 - du, t0 + dt), place(u1 - du, t1 - dt), place(u0 + du, t1 - dt)];
    pen.poly(color, [a, b, c, d], 0.008);
    if (pen.pixel > 110) {
      if (across) pen.line(light(pen.look, color, 0.4), 0.009, between(between(a, d, 0.28), between(b, c, 0.28), 0.12), between(between(a, d, 0.28), between(b, c, 0.28), 0.88));
      else pen.line(light(pen.look, color, 0.4), 0.009, between(between(a, b, 0.3), between(d, c, 0.3), 0.14), between(between(a, b, 0.3), between(d, c, 0.3), 0.86));
    }
  };
  const taken = new Map(lodgers.map((lodger) => [wrap(lodger.row, rows), lodger]));
  for (let j = 0; j < rows; j++) if (!taken.has(j)) for (let i = 0; i < cols; i++) cell(i, j, over(i, j));
  // The side turned away from the light
  pen.clip(outline, () => pen.facet(withAlpha(pen.look.ink, 0.16), [wide(0) * 0.5, -high - 0.1], [1, -high - 0.1], [1, 0.1], [wide(1) * 0.36, 0.1]));
  for (const [j, { skin, side, rise, mood }] of taken) {
    const t = (j + 0.5) / rows;
    const inside: Dot[] = Array.from({ length: 9 }, (_, k) => place(((k / 8) * 2 - 1) * side * 0.96, t));
    const [ex, ey] = inside[8];
    const [bx, by] = inside[0];
    const tail: Dot[] = [[bx - side * 0.13, by - 0.09], [bx - side * 0.12, by + 0.01], [bx - side * 0.05, by + 0.02]];
    const up = 0.1 + rise * 0.24;
    const neck: Dot[] = [[ex + side * 0.08, ey + 0.015], [ex + side * 0.16, ey - up * 0.35], [ex + side * 0.12, ey - up * 0.8], [ex + side * 0.15, ey - up * 1.12]];
    snakeBody(pen, skin, [...tail, ...inside, ...neck], 0.043);
    for (let i = 0; i < cols; i++) if (!over(i, j)) cell(i, j, false);
    snakeHead(pen, skin, ex + side * 0.18, ey - up * 1.2, 0.078, -0.12 - rise * 0.2, side < 0, mood);
  }
  // Plaited rim
  const count = Math.round(wide(0) / 0.045);
  for (let k = 0; k <= count; k++) {
    const [x, y] = place((k / count) * 2 - 1, 0);
    pen.at(x, y, 1, (p) => p.ball(straw.rim, 0, 0, 0.052, 0.03, 0, 0.012), -0.5);
  }
}

// ── What stands on the mats ─────────

interface Stall {
  pen: Pen;
  look: Look;
  form: Form;
  skins: readonly Skin[];
  straw: Straw;
  fruit: (x: number, y: number, r: number, k: number) => void;
}

/** Things on top of a basket. `back` is drawn before the basket. */
const TOPS: readonly { form: keyof typeof FORMS; back?: (stall: Stall) => void; front?: (stall: Stall) => void }[] = [
  { // The handle has eyes
    form: 'bowl',
    back: ({ pen, form, skins }) => {
      const [w, h] = [form.wide(0) * 0.92, form.high];
      snakeBody(pen, skins[2], [[-w * 0.7, -h * 0.4], [-w, -h * 0.9], [-w * 0.96, -h - 0.26], [-w * 0.45, -h - 0.48], [w * 0.3, -h - 0.5], [w * 0.86, -h - 0.32], [w * 0.98, -h - 0.02]], 0.05);
      snakeHead(pen, skins[2], w * 1.02, -h + 0.04, 0.088, 0.9, false, 'smile');
    },
    front: ({ form, fruit }) => { for (let k = 0; k < 6; k++) fruit(-0.3 + k * 0.12, -form.high - 0.03 - (k % 2) * 0.06, 0.075, k); },
  },
  { // The lid is asleep
    form: 'jar',
    front: ({ pen, form, skins }) => {
      const h = form.high;
      const path: Dot[] = [];
      for (let i = 0; i <= 26; i++) {
        const a = (i / 26) * TAU * 2.6;
        const r = 1 - i / 34;
        path.push([Math.cos(a) * 0.3 * r, -h - 0.02 - (i / 26) * 0.13 + Math.sin(a) * 0.075 * r]);
      }
      snakeBody(pen, skins[2], path, 0.048);
      snakeHead(pen, skins[2], 0.05, -h - 0.19, 0.09, 0, false, 'shut');
    },
  },
  { form: 'hamper', back: ({ pen, form, look, straw }) => { // Cloth hangs over the edge
    pen.blob(look.pale, [[-0.32, -form.high + 0.1], [-0.3, -form.high - 0.14], [0, -form.high - 0.2], [0.3, -form.high - 0.12], [0.32, -form.high + 0.1]]);
    void straw;
  }, front: ({ pen, form, look, skins }) => {
    const y = -form.high;
    const trace = (c: Ctx) => { c.moveTo(-0.3, y - 0.05); c.lineTo(0.04, y - 0.05); c.lineTo(0, y + 0.2); c.quadraticCurveTo(-0.14, y + 0.26, -0.26, y + 0.18); c.closePath(); };
    printed(pen, look.pale, trace, [-0.32, y - 0.06, 0.08, y + 0.28], 'checks', skins[1].base, 0.07);
  } },
  { // Breakfast has been found
    form: 'egg',
    back: ({ pen, form, look }) => { for (let k = 0; k < 5; k++) pen.ball(k % 2 ? look.pale : lerpColor(look.pale, near(look, 30, 0.6), 0.3), -0.2 + k * 0.1, -form.high - 0.03 - (k % 2) * 0.03, 0.065, 0.08); },
  },
  { // A strap for the shoulder
    form: 'creel',
    back: ({ pen, form, skins }) => {
      const h = form.high;
      snakeBody(pen, skins[2], [[0.34, -h * 0.35], [0.4, -h - 0.1], [0.2, -h - 0.4], [-0.16, -h - 0.42], [-0.36, -h - 0.12]], 0.042);
      snakeHead(pen, skins[2], -0.38, -h - 0.02, 0.08, 0.5, true, 'smile');
    },
    front: ({ pen, form, look }) => { for (const [x, s] of [[-0.1, 1], [0.12, -1]]) pen.at(x, -form.high - 0.02, 0.2, (p) => { p.blob(lerpColor(near(look, 205, 0.55), look.pale, 0.3), [[-0.2, 0.3], [-0.26, -0.3], [-0.1, -0.6], [-0.4, -0.95], [0, -0.82], [0.4, -0.95], [0.1, -0.6], [0.26, -0.3], [0.2, 0.3]]); }, s * 0.3, false, 0.06); },
  },
  { // The lunch box. Its lid would like to know who is asking
    form: 'box',
    front: ({ pen, form, skins, straw }) => {
      const h = form.high;
      pen.box(straw.across[0], -0.49, -h - 0.075, 0.98, 0.1, 0.03);
      for (let k = 0; k < 11; k++) pen.line(deep(pen.look, straw.across[0], 0.4), 0.012, [-0.44 + k * 0.085, -h - 0.06], [-0.41 + k * 0.085, -h + 0.01]);
      snakeBody(pen, skins[2], [[-0.42, -h - 0.1], [-0.2, -h - 0.12], [-0.12, -h - 0.27], [0.1, -h - 0.28], [0.16, -h - 0.12], [0.34, -h - 0.13], [0.38, -h - 0.3], [0.3, -h - 0.42]], 0.045);
      snakeHead(pen, skins[2], 0.34, -h - 0.46, 0.09, 0.05, false, 'smile');
    },
  },
  { form: 'gourd', front: ({ pen, form, straw }) => {
    pen.blob(straw.rim, [[-0.18, -form.high - 0.01], [-0.12, -form.high - 0.12], [0, -form.high - 0.16], [0.12, -form.high - 0.12], [0.18, -form.high - 0.01]]);
    pen.ball(straw.across[0], 0, -form.high - 0.18, 0.045);
  } },
  { // Two of them share the washing-up basket
    form: 'pail',
    back: ({ form, fruit }) => { for (let k = 0; k < 5; k++) fruit(-0.26 + k * 0.13, -form.high - 0.03 - (k % 2) * 0.05, 0.085, k + 2); },
  },
];

type Person = (k: number, x: number, y: number, pose: Pose, change?: Partial<Wear>, extra?: Extras, size?: number) => void;
interface Guest {
  pen: Pen;
  look: Look;
  folk: Person;
  skins: readonly Skin[];
  straw: Straw;
}

const small = (pen: Pen, form: Form, size: number, weave: number, straw: Straw, lodgers: readonly Lodger[]) => pen.at(0, 0, size, (p) => basket(p, form, weave, straw, lodgers));

/** People between the baskets. A grown person is about 0.7 tall. */
const GUESTS: readonly ((guest: Guest) => void)[] = [
  ({ pen, folk, skins, straw }) => { // Sold, and waves goodbye
    folk(0, 0, 0, posed('carry', { feet: [[-0.15, -0.02], [0.13, 0]], mood: 'smile' }), { legs: 'robe' });
    pen.at(0.01, -0.735, 1, (p) => {
      small(p, FORMS.pail, 0.52, 1, straw, []);
      snakeBody(p, skins[0], [[-0.1, -0.24], [-0.13, -0.32], [-0.22, -0.37], [-0.27, -0.46]], 0.026);
      p.blob(p.look.pale, [[-0.27, -0.46], [-0.4, -0.5], [-0.36, -0.58], [-0.42, -0.66], [-0.28, -0.58]]);
      snakeBody(p, skins[0], [[0.06, -0.24], [0.08, -0.34], [0.04, -0.42]], 0.026, false);
      snakeHead(p, skins[0], 0.06, -0.45, 0.056, -0.1, false);
    });
  },
  ({ folk, look, pen, skins }) => { // The mongoose came for a lunch box and has changed its mind
    folk(0, 0, 0, posed('stand', { hip: [-0.04, -0.45], neck: [-0.1, -0.75], hands: [[-0.26, -0.98], [0.16, -0.98]], feet: [[-0.14, 0], [0.12, -0.03]], face: 1, mood: 'open' }), { beast: coatOf(look, 'mongoose'), skin: coatOf(look, 'mongoose').base, hat: 'none' });
    pen.disc(near(look, 46, 0.76), 0.2, -0.86, 0.035);
    void skins;
  },
  ({ pen, folk, straw, skins }) => { // The basket maker, with help
    folk(0, -0.1, -0.02, posed('floor', { hands: [[0.24, -0.3], [0.3, -0.22]], mood: 'smile' }), { style: 6, hat: 'turban' });
    pen.at(0.2, 0.02, 1, (p) => {
      small(p, FORMS.bowl, 0.42, 0, straw, []);
      for (let k = 0; k < 6; k++) p.limb(straw.standing, [[-0.17 + k * 0.068, -0.18], [-0.2 + k * 0.08, -0.3 - (k % 2) * 0.05]], [0.012, 0.008]);
      snakeBody(p, skins[1], [[0.22, 0.02], [0.3, -0.06], [0.2, -0.13], [0.26, -0.24], [0.12, -0.28]], 0.024);
      snakeHead(p, skins[1], 0.1, -0.3, 0.05, 0.1, true);
    });
  },
  ({ folk }) => { // Grandmother knows them all by name
    folk(0, 0, 0, posed('point', { hip: [-0.03, -0.44], neck: [0.05, -0.73], hands: [[0.2, -0.46], [0.33, -0.7]], mood: 'laugh' }), { style: 2, legs: 'robe', hair: 'grey' }, { held: [(p) => p.limb(p.look.ink, [[0, -0.03], [0.02, 0.46]], [0.014, 0.012]), null] });
  },
  ({ pen, folk, straw, skins }) => { // Carried on the back
    pen.at(-0.13, -0.24, 1, (p) => small(p, FORMS.creel, 0.44, 2, straw, []));
    folk(0, 0, 0, STANCES.walk, { child: true, hat: 'straw' }, {}, 0.56);
    pen.at(-0.13, -0.24, 1, (p) => {
      snakeBody(p, skins[2], [[-0.05, -0.2], [-0.12, -0.3], [-0.04, -0.4]], 0.024);
      snakeHead(p, skins[2], -0.01, -0.42, 0.052, -0.2, false);
    });
  },
  ({ folk, pen, look }) => { // Two friends compare
    folk(0, -0.14, 0, posed('hold', { mood: 'laugh' }), { legs: 'skirt' }, { held: [null, (p) => { p.ball(near(look, 8, 0.52), 0.02, -0.05, 0.05); p.blob(near(look, 130, 0.45), [[0.02, -0.1], [0.08, -0.16], [0.1, -0.1]]); }] });
    folk(1, 0.18, 0.01, posed('hold', { face: -1, hands: [[-0.2, -0.86], [-0.12, -0.5]], mood: 'open' }), { hat: 'cap' });
    void pen;
  },
  ({ folk, look, pen }) => { // A melon on the head
    folk(0, 0, 0, posed('carry', { mood: 'smile' }), { legs: 'robe', hat: 'scarf' });
    const green = near(look, 130, 0.46);
    pen.ball(green, 0.01, -0.87, 0.17, 0.12);
    for (const k of [-0.1, 0, 0.1]) pen.curve(light(look, green, 0.5), 0.016, [[k, -0.98 + Math.abs(k) * 0.15], [k * 1.35 + 0.01, -0.87], [k, -0.765 - Math.abs(k) * 0.15]]);
  },
];

// scheme-mode: semantic — bg for the wall, foregrounds for straw, snakes, mats and clothes
export const basketSnakeLodgers: PatternGenerator = {
  name: 'basket-snake-lodgers',
  displayName: 'Basket Snake Lodgers',
  description:
    'Market baskets in eight weaves with patterned snakes among the strands, over and under in turn: one is a handle, one a sleeping lid, one is sold and waves goodbye, and a mongoose changes its mind about the lunch box.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const basketSize = getParam(options, paramDefs, 'basketSize');
    const snakes = getParam(options, paramDefs, 'snakes');
    const market = getParam(options, paramDefs, 'market');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.375, 64);
    const [slideX, slideY, firstTop, topStep, firstGuest, firstWeave, firstSkin] = rolls(forkRand(rand), 7);
    const stride = pick([1, 3, 5, 7], topStep);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.013);

    const colors = look.brights;
    const line = lerpColor(ink, colors[0], 0.06);
    const straws = single ? [0.72, 0.6, 0.82].map((level) => toned(look, colors[0], level)) : [lerpColor(near(look, 40, 0.74), pale, 0.3), lerpColor(near(look, 30, 0.6), pale, 0.16), lerpColor(near(look, 44, 0.84), pale, 0.42)];
    const kinds: readonly Skin['kind'][] = ['rings', 'diamonds', 'dots', 'ribbon', 'pairs'];
    const skinAt = (k: number): Skin => {
      const base = toned(look, colors[wrap(k, colors.length)], single ? [0.32, 0.5, 0.2][wrap(k, 3)] : night ? 0.54 : 0.48);
      return { base, mark: distinct(base, k % 2 ? [pale, toned(look, colors[wrap(k + 1, colors.length)], 0.76), ink] : [toned(look, colors[wrap(k + 2, colors.length)], 0.78), pale, ink], 120), belly: pale, kind: kinds[wrap(k, kinds.length)] };
    };
    const across = 1.34;
    const down = 1.34;
    const [offX, offY] = [(slideX - 0.5) * across, 0.5 + (slideY - 0.5) * 0.24];
    const edge = halfX + 0.1;

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      const top = base + 0.2 - down;
      if (top > halfY || base + 0.4 < -halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = colors[wrap(row + Math.floor(firstWeave * 7), colors.length)];
      const wall = night ? toned(look, lerpColor(bg, hue, 0.35), 0.14) : lerpColor(bg, hue, single ? 0.14 : 0.28);
      const floor = night ? toned(look, lerpColor(bg, hue, 0.4), 0.26) : lerpColor(bg, single ? hue : near(look, 36, 0.66), single ? 0.3 : 0.4);
      pen.flat(wall, -edge, top, edge * 2, down);
      // Shelves of rolled mats far behind
      const [m0, m1] = span(halfX, shift, 0.2);
      for (let i = m0; i <= m1; i++) {
        const [tint, tall] = rolls(cellAt(row, i, 1), 2);
        const color = lerpColor(wall, toned(look, colors[Math.floor(tint * colors.length)], 0.5), 0.26);
        const [x, h] = [shift + i * 0.2, 0.34 + tall * 0.22];
        pen.box(color, x, base - 0.14 - h, 0.17, h + 0.1, 0.02, 0);
        pen.disc(deep(look, color, 0.2), x + 0.085, base - 0.14 - h, 0.085, 0.035);
        pen.disc(lerpColor(wall, color, 0.3), x + 0.085, base - 0.14 - h, 0.045, 0.018);
      }
      // Awnings of the row, with scalloped ends
      const [a0, a1] = span(halfX, shift, 0.17);
      const cloth = toned(look, hue, single ? 0.36 : 0.46);
      for (let i = a0; i <= a1; i++) pen.form(wrap(i, 2) ? pale : cloth, (c) => {
        const x = shift + i * 0.17;
        c.moveTo(x, top);
        c.lineTo(x + 0.17, top);
        c.lineTo(x + 0.17, top + 0.13);
        c.arc(x + 0.085, top + 0.13, 0.085, 0, Math.PI);
        c.closePath();
      });
      pen.box(deep(look, cloth, 0.35), -edge, top - 0.015, edge * 2, 0.035);
      pen.box(floor, -edge, base - 0.12, edge * 2, 0.6);
      // Mats with a border
      const [c0, c1] = span(halfX, shift, across);
      for (let col = c0; col <= c1; col++) {
        const x = shift + col * across;
        const [tint] = rolls(cellAt(row, col, 2), 1);
        const mat = toned(look, colors[Math.floor(tint * colors.length)], single ? 0.44 : night ? 0.36 : 0.62);
        const trace = (c: Ctx) => {
          c.moveTo(x - 0.56, base - 0.07);
          c.lineTo(x + 0.56, base - 0.07);
          c.lineTo(x + 0.62, base + 0.13);
          c.lineTo(x - 0.62, base + 0.13);
          c.closePath();
        };
        printed(pen, mat, trace, [x - 0.64, base - 0.07, x + 0.64, base + 0.14], PRINTS[Math.floor(tint * 97) % PRINTS.length], light(look, mat, 0.55), 0.1);
        for (const s of [-1, 1]) for (let k = 0; k < 5; k++) pen.line(light(look, mat, 0.5), 0.012, [x + s * (0.565 + k * 0.012), base - 0.05 + k * 0.042], [x + s * (0.6 + k * 0.012), base - 0.045 + k * 0.042]);
      }

      for (let col = c0; col <= c1; col++) {
        const x = shift + col * across;
        const [there, turn, weaveRoll, l0, l1, l2, l3, r0, r1, sizeRoll] = rolls(cellAt(row, col), 10);
        const serial = col + row * 3;
        const straw: Straw = {
          across: [straws[wrap(serial, 3)], straws[wrap(serial, 3)], toned(look, colors[wrap(serial + Math.floor(weaveRoll * 5), colors.length)], single ? 0.4 : 0.44), straws[wrap(serial, 3)], pick([straws[wrap(serial + 1, 3)], toned(look, colors[wrap(serial + 1, colors.length)], single ? 0.5 : 0.52)], weaveRoll)],
          standing: light(look, straws[wrap(serial + 1, 3)], 0.12),
          gap: lerpColor(deep(look, straws[1], 0.7), ink, 0.3),
          rim: light(look, straws[wrap(serial, 3)], 0.3),
        };
        const skinNo = serial * 2 + Math.floor(firstSkin * 9);
        const skins = [skinAt(skinNo), skinAt(skinNo + 1), skinAt(skinNo + 3)];

        // Somebody between this basket and the next
        const guest = GUESTS[wrap(serial * 3 + Math.floor(firstGuest * GUESTS.length), GUESTS.length)];
        if (there < market) pen.at(x + across / 2, base - 0.02, 1, (p) => guest({
          pen: p,
          look,
          skins: [skinAt(skinNo + 5), skinAt(skinNo + 6), skinAt(skinNo + 7)],
          straw,
          folk: (k, px, py, pose, change = {}, extra = {}, size = 0.68) => {
            const wear = wearOf(look, crowdAt(row, col, k), wall);
            const full = { ...wear, ...change, ...(change.hair ? { hair: lerpColor(ink, pale, 0.72) } : {}) };
            if (change.legs === 'robe') full.low = full.top;
            p.at(px, py, size, (q) => drawPerson(q, full, pose, extra), 0, false, 0.018);
          },
        }), 0, turn < 0.5);

        const thing = TOPS[wrap(serial * stride + Math.floor(firstTop * TOPS.length), TOPS.length)];
        const form: Form = FORMS[thing.form];
        const rows = Math.round(form.high / ROW);
        const lodgers: Lodger[] = [];
        if (l0 < snakes * 1.15) lodgers.push({ row: 1 + Math.floor(l1 * 1.99), skin: skins[0], side: r0 < 0.5 ? 1 : -1, rise: 0.35 + l2 * 0.65, mood: 'smile' });
        if (l3 < snakes - 0.05 && rows > 4) lodgers.push({ row: rows - 2, skin: skins[1], side: r0 < 0.5 ? -1 : 1, rise: r1 * 0.6, mood: r1 > 0.75 ? 'shut' : 'smile' });
        const size = basketSize * (0.95 + sizeRoll * 0.1);
        pen.at(x, base + 0.05, size, (p) => {
          const stall: Stall = {
            pen: p,
            look,
            form,
            skins,
            straw,
            fruit: (fx, fy, r, k) => {
              const color = near(look, [8, 32, 50, 110, 4, 290][wrap(k + serial, 6)], 0.56);
              p.ball(color, fx, fy, r);
              p.arc(light(look, color, 0.6), r * 0.16, fx, fy, r * 0.6, Math.PI * 1.05, Math.PI * 1.45);
              p.line(line, r * 0.18, [fx, fy - r * 0.8], [fx + r * 0.2, fy - r * 1.25]);
            },
          };
          thing.back?.(stall);
          basket(p, form, serial + Math.floor(firstWeave * 8), straw, lodgers);
          thing.front?.(stall);
        });
      }
    }
    ctx.restore();
  },
};
