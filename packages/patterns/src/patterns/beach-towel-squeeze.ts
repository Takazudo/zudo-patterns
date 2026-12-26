import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'towelSize', label: 'Towel Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bathers', label: 'Bathers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'towelPlans', label: 'Towel Plans', min: 0, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Animals on two legs, one unit tall, standing on y = 0 ─────────

type Kind = 'mouse' | 'cat' | 'bear' | 'rabbit' | 'fox' | 'frog' | 'wombat' | 'beaver' | 'otter' | 'dog' | 'pig' | 'mole' | 'goat' | 'sheep' | 'kangaroo' | 'lion' | 'monkey' | 'penguin' | 'duck' | 'elephant' | 'hedgehog' | 'owl' | 'raccoon' | 'koala';

interface Coat {
  kind: Kind;
  base: string;
  mark: string;
  muzzle: string;
  nose: string;
  inner: string;
  /** For eyes and mouth on the fur, and on the muzzle */
  line: string;
  lip: string;
}
const FURS: Record<Kind, readonly [hue: number, level: number]> = {
  mouse: [-1, 0.66], cat: [32, 0.6], bear: [24, 0.38], rabbit: [-1, 0.86], fox: [18, 0.52], frog: [120, 0.55], wombat: [24, 0.44], beaver: [22, 0.36],
  otter: [24, 0.4], dog: [36, 0.72], pig: [350, 0.72], mole: [250, 0.46], goat: [-1, 0.9], sheep: [-1, 0.94], kangaroo: [22, 0.56], lion: [42, 0.68],
  monkey: [24, 0.4], penguin: [220, 0.2], duck: [48, 0.8], elephant: [215, 0.58], hedgehog: [28, 0.42], owl: [30, 0.46], raccoon: [-1, 0.52], koala: [-1, 0.6],
};

/** The natural colour as far as the palette has it, and clear of what lies behind */
function coatOf(look: Look, kind: Kind, behind: string, shift = 0): Coat {
  const [hue, level] = FURS[kind];
  const wanted = hue < 0 ? lerpColor(look.ink, look.pale, level) : near(look, hue, Math.max(0.12, Math.min(0.95, level + shift)));
  // A pale fur has its dark outline on a pale ground
  let base = level > 0.8 && !look.night ? wanted : distinct(behind, [wanted, light(look, wanted, 0.35), deep(look, wanted, 0.4), look.pale, look.ink], 58);
  // Fur is never so dark that eyes would have to be pale
  if (kind !== 'penguin') for (let k = 0; k < 7 && distinct(base, [look.ink, look.pale], 90) !== look.ink; k++) base = lerpColor(base, look.pale, 0.1);
  const muzzle = distinct(base, [kind === 'sheep' || kind === 'goat' ? deep(look, base, 0.24) : light(look, base, 0.62), deep(look, base, 0.35)], 34);
  const line = distinct(base, [look.ink, look.pale], 90);
  return { kind, base, mark: distinct(base, [deep(look, base, 0.45), light(look, base, 0.5)], 40), muzzle, nose: kind === 'pig' ? deep(look, base, 0.2) : line, inner: lerpColor(base, look.single ? look.pale : near(look, 355, 0.68), 0.6), line, lip: distinct(muzzle, [look.ink, look.pale], 90) };
}

/** The bend of an arm or a leg that points out and down */
function bent(from: Dot, to: Dot, upper: number, lower: number, side: number, way?: number): Dot {
  if (way) return elbow(from, to, upper, lower, way);
  const [a, b] = [elbow(from, to, upper, lower, 1), elbow(from, to, upper, lower, -1)];
  return a[0] * side + a[1] * 0.8 > b[0] * side + b[1] * 0.8 ? a : b;
}

/** Which animals have which ears */
const EARS: Partial<Record<Kind, 'round' | 'point' | 'long' | 'flop' | 'wide'>> = {
  mouse: 'wide', cat: 'point', bear: 'round', rabbit: 'long', fox: 'point', wombat: 'round', beaver: 'round', otter: 'round', dog: 'flop', pig: 'point', goat: 'flop', sheep: 'flop',
  kangaroo: 'long', lion: 'round', monkey: 'round', hedgehog: 'round', raccoon: 'point', koala: 'wide',
};

/** A head with a radius of one. `turn` from -1 to 1 looks to a side. */
function beastHead(pen: Pen, coat: Coat, mood: Mood = 'smile', turn = 0) {
  const { look } = pen;
  const { kind, base, mark, muzzle, nose, inner, line, lip } = coat;
  const ears = EARS[kind];
  const dx = turn * 0.3;
  if (kind === 'lion') pen.form(mark, (c) => {
    for (let i = 0; i < 14; i++) c.arc(...polar(1.12, (i / 14) * TAU, 0, 0.02), 0.34, (i / 14) * TAU - 1.3, (i / 14) * TAU + 1.3);
    c.closePath();
  });
  if (kind === 'hedgehog') pen.poly(mark, Array.from({ length: 34 }, (_, i): Dot => polar(i % 2 ? 1.08 : 1.48, (i / 34) * TAU, -dx * 0.6, -0.12)));
  if (kind === 'sheep') pen.form(base, (c) => {
    for (let i = 0; i < 10; i++) c.arc(...polar(0.92, (i / 10) * TAU, 0, -0.16), 0.4, (i / 10) * TAU - 1.2, (i / 10) * TAU + 1.2);
    c.closePath();
  });
  if (kind === 'goat') for (const s of [-1, 1]) pen.limb(light(look, nose, 0.35), [[s * 0.3, -0.7], [s * 0.5, -1.4], [s * 0.95, -1.66]], [0.17, 0.14, 0.04]);
  if (kind === 'elephant') for (const s of [-1, 1]) {
    const ear: Dot[] = [[s * 0.6, -0.72], [s * 1.35, -0.95], [s * 1.9, -0.35], [s * 1.7, 0.5], [s * 1.1, 0.75], [s * 0.7, 0.4]];
    pen.blob(base, ear);
    pen.blob(inner, ear.map(([x, y]): Dot => [s * 1.15 + (x - s * 1.15) * 0.66, y * 0.66 - 0.03]), 0);
  }
  if (ears) for (const s of [-1, 1]) {
    if (kind === 'otter') pen.ball(base, s * 0.9 + dx * 0.4, -0.5, 0.22);
    else if (ears === 'round') {
      pen.ball(base, s * 0.7 + dx * 0.4, -0.66, 0.34);
      pen.disc(inner, s * 0.7 + dx * 0.4, -0.64, 0.18);
    } else if (ears === 'wide') {
      pen.ball(base, s * 0.92 + dx * 0.4, -0.62, 0.55);
      pen.disc(inner, s * 0.92 + dx * 0.4, -0.6, 0.35);
    } else if (ears === 'point') {
      const up = kind === 'pig' ? 0.24 : 0;
      pen.poly(base, [[s * 0.2, -0.72], [s * 0.86, -1.36 + up], [s * 1.0, -0.2]]);
      pen.facet(inner, [s * 0.44, -0.74], [s * 0.8, -1.1 + up], [s * 0.84, -0.5]);
    } else if (ears === 'long') {
      pen.limb(base, [[s * 0.36, -0.6], [s * 0.48, -1.35], [s * (kind === 'rabbit' ? 0.62 : 0.86), -1.95]], [0.2, 0.3, 0.12]);
      pen.limb(inner, [[s * 0.4, -0.85], [s * 0.49, -1.35], [s * (kind === 'rabbit' ? 0.58 : 0.76), -1.76]], [0.08, 0.15, 0.05], 0);
    } else pen.limb(kind === 'dog' ? mark : muzzle, [[s * 0.66, -0.56], [s * 1.18, -0.3], [s * 1.2, 0.35]], [0.2, 0.3, 0.2]);
  }
  if (kind === 'frog') for (const s of [-1, 1]) pen.ball(base, s * 0.5 + dx, -0.72, 0.38);
  const wide = kind === 'frog' || kind === 'otter' ? 1.14 : kind === 'wombat' || kind === 'beaver' ? 1.08 : kind === 'goat' || kind === 'kangaroo' || kind === 'sheep' ? 0.8 : 1;
  const face = kind === 'sheep' ? muzzle : base;
  const skull: Dot[] = [[0, -0.92], [0.62 * wide, -0.76], [0.98 * wide, -0.12], [0.9 * wide, 0.5], [0.42 * wide, 0.9], [0, 0.96], [-0.42 * wide, 0.9], [-0.9 * wide, 0.5], [-0.98 * wide, -0.12], [-0.62 * wide, -0.76]];
  const outline = (c: Ctx) => traceSmooth(c, skull);
  pen.form(face, outline);
  pen.clip(outline, () => {
    if (kind === 'cat') for (const x of [-0.3, 0, 0.3]) pen.limb(mark, [[x * 1.2 + dx, -1], [x * 0.8 + dx, -0.5]], [0.11, 0.03], 0);
    if (kind === 'fox') for (const s of [-1, 1]) pen.disc(muzzle, s * 0.72 + dx, 0.62, 0.62, 0.5);
    if (kind === 'raccoon') for (const s of [-1, 1]) pen.disc(mark, s * 0.46 + dx, -0.05, 0.42, 0.27, s * 0.35);
    if (kind === 'penguin' || kind === 'owl' || kind === 'monkey') for (const s of [-1, 1]) pen.disc(muzzle, s * 0.38 + dx, 0.05, 0.5, 0.52);
    if (kind === 'monkey') pen.disc(muzzle, dx, 0.5, 0.68, 0.48);
    if (kind === 'hedgehog') pen.disc(muzzle, dx, 0.3, 0.78, 0.72);
    if (kind === 'dog') pen.disc(mark, 0.5 + dx, -0.2, 0.42, 0.5, 0.2);
  });
  const patched = kind === 'penguin' || kind === 'owl' || kind === 'monkey' || kind === 'hedgehog' || kind === 'sheep';
  const [ey, gap] = kind === 'frog' ? [-0.74, 0.5] : [-0.08, kind === 'goat' || kind === 'kangaroo' || kind === 'sheep' ? 0.4 : 0.44];
  for (const s of [-1, 1]) {
    const tone = kind === 'raccoon' ? distinct(mark, [look.pale, look.ink], 90) : kind === 'dog' && s > 0 ? distinct(mark, [look.ink, look.pale], 90) : patched ? lip : line;
    const x = s * gap + dx;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.11, x, mood === 'sleep' ? ey - 0.08 : ey + 0.1, 0.17, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else {
      pen.disc(tone, x, ey, 0.13, 0.17);
      pen.disc(distinct(tone, [look.pale, look.ink], 90), x - 0.04, ey - 0.06, 0.045);
    }
    if (kind !== 'frog' && kind !== 'raccoon') pen.disc(withAlpha(inner, 0.7), s * 0.68 + dx, 0.24, 0.18, 0.12);
  }
  const mx = dx * 1.7;
  if (kind === 'duck' || kind === 'penguin' || kind === 'owl') {
    const bill = distinct(muzzle, [look.single ? look.ink : near(look, 34, 0.62), look.ink, look.pale], 60);
    if (kind === 'duck') {
      if (mood === 'open' || mood === 'laugh') pen.ball(deep(look, bill, 0.35), mx, 0.52, 0.4, 0.26);
      pen.ball(bill, mx, 0.34, 0.6, 0.24);
      for (const s of [-1, 1]) pen.disc(deep(look, bill, 0.6), mx + s * 0.14, 0.27, 0.05, 0.03);
    } else pen.poly(bill, [[mx - 0.2, 0.12], [mx + 0.2, 0.12], [mx, 0.56]]);
    return;
  }
  if (kind === 'elephant') {
    pen.limb(base, [[mx, 0.1], [mx * 1.2, 0.7], [mx * 1.4 + 0.1, 1.25], [mx * 1.4 + 0.42, 1.42]], [0.32, 0.27, 0.2, 0.16]);
    for (const y of [0.45, 0.72, 0.98]) pen.arc(mark, 0.05, mx * 1.2, y - 0.1, 0.24, 0.8, 2.34);
    for (const s of [-1, 1]) pen.limb(look.pale, [[mx * 0.6 + s * 0.42, 0.55], [mx * 0.6 + s * 0.62, 0.85]], [0.1, 0.05]);
    return;
  }
  if (kind === 'pig') {
    pen.ball(nose, mx, 0.28, 0.42, 0.3);
    for (const s of [-1, 1]) pen.disc(deep(look, nose, 0.7), mx + s * 0.15, 0.28, 0.07, 0.11);
  } else if (kind !== 'frog' && kind !== 'sheep' && kind !== 'monkey' && kind !== 'hedgehog') {
    const big = kind === 'goat' || kind === 'kangaroo' ? 1.1 : 1;
    pen.disc(muzzle, mx, 0.42 * big, 0.5, 0.38 * big);
  }
  const my = kind === 'frog' ? 0.14 : 0.44;
  const mouth = kind === 'frog' ? line : lip;
  // The nose
  if (kind === 'mole') pen.ball(inner, mx, 0.16, 0.26, 0.2);
  else if (kind === 'koala') pen.ball(nose, mx, 0.12, 0.22, 0.34);
  else if (kind === 'wombat') pen.ball(nose, mx, 0.16, 0.34, 0.2);
  else if (kind === 'frog') for (const s of [-1, 1]) pen.disc(line, mx + s * 0.12, -0.18, 0.04);
  else if (kind === 'monkey') for (const s of [-1, 1]) pen.disc(lip, mx + s * 0.09, 0.26, 0.05);
  else if (kind !== 'pig') pen.form(kind === 'mouse' || kind === 'rabbit' || kind === 'cat' ? deep(look, inner, 0.25) : lip, (c) => {
    c.moveTo(mx - 0.2, 0.12);
    c.quadraticCurveTo(mx, 0.04, mx + 0.2, 0.12);
    c.quadraticCurveTo(mx + 0.12, 0.33, mx, 0.35);
    c.quadraticCurveTo(mx - 0.12, 0.33, mx - 0.2, 0.12);
  }, 0);
  if (kind === 'beaver') {
    for (const s of [-1, 1]) pen.box(look.pale, mx + (s < 0 ? -0.17 : 0), 0.58, 0.17, 0.32, [0, 0, 0.05, 0.05], 0.06);
  }
  if (mood === 'open' || mood === 'laugh') pen.form(deep(look, near(look, 5, 0.35), 0.3), (c) => {
    const [w, h] = mood === 'open' ? [0.17, 0.4] : [0.3, 0.46];
    c.moveTo(mx - w, my + 0.1);
    c.quadraticCurveTo(mx, my + 0.16, mx + w, my + 0.1);
    c.bezierCurveTo(mx + w, my + h, mx - w, my + h, mx - w, my + 0.1);
  }, 0);
  else if (kind === 'frog') pen.arc(mouth, 0.09, mx, -0.25, 0.7, 0.2 * Math.PI, 0.8 * Math.PI);
  else if (mood === 'puff') pen.line(mouth, 0.09, [mx - 0.14, my + 0.2], [mx + 0.14, my + 0.2]);
  else for (const s of [-1, 1]) pen.arc(mouth, 0.075, mx + s * 0.15, my + 0.02, 0.15, s < 0 ? 0.1 : 0.15 * Math.PI, s < 0 ? 0.85 * Math.PI : Math.PI - 0.1);
  if (kind === 'goat') pen.poly(base, [[mx - 0.2, 0.86], [mx + 0.2, 0.86], [mx + 0.05, 1.35]]);
  if ((kind === 'mouse' || kind === 'cat' || kind === 'otter' || kind === 'rabbit') && pen.pixel > 9) for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(withAlpha(line, 0.8), 0.035, [mx + s * 0.42, 0.38 + k * 0.07], [mx + s * 1.12, 0.36 + k * 0.17]);
  if (kind === 'sheep') pen.form(base, (c) => {
    for (const x of [-0.34, 0, 0.34]) c.ellipse(x + dx, -0.78, 0.27, 0.27, 0, 0, TAU);
  }, 0);
}

interface Gear {
  /** Cloth on the body */
  top?: string;
  /** Ornament on the cloth */
  cloth?: number;
  trim?: string;
  apron?: string;
  scarf?: string;
  hat?: Hat;
  hatColor?: string;
  glasses?: string;
}

interface BeastPose {
  hands: readonly [Dot, Dot];
  hip?: Dot;
  neck?: Dot;
  feet?: readonly [Dot, Dot];
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  turn?: number;
  nod?: number;
  mood?: Mood;
  /** Shown before everything, about the hand */
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  tail?: boolean;
}

/** Tinted glass in a coloured frame, on a head with a radius of one */
function spectacles(pen: Pen, color: string, dx = 0, y = -0.08, gap = 0.44, r = 0.3) {
  for (const s of [-1, 1]) {
    pen.disc(withAlpha(near(pen.look, 200, 0.75), 0.35), dx + s * gap, y, r);
    pen.arc(color, 0.09, dx + s * gap, y, r, 0, TAU);
  }
  pen.line(color, 0.09, [dx - gap + r, y], [dx + gap - r, y]);
}

function drawBeast(pen: Pen, coat: Coat, pose: BeastPose, gear: Gear = {}) {
  const { look, pixel } = pen;
  const { kind, base, mark, muzzle } = coat;
  const { hands, hip = [0, -0.2], neck = [0, -0.58], feet = [[-0.09, 0], [0.09, 0]], arms, legs, turn = 0, nod = 0, mood = 'smile', held, tail = true } = pose;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const bird = kind === 'penguin' || kind === 'duck' || kind === 'owl';
  if (tail) {
    const side = turn > 0 ? -1 : 1;
    const start = at(1, side * 0.1);
    const end = (x: number, y: number): Dot => [start[0] + side * x, start[1] + y];
    if (kind === 'beaver') {
      pen.at(...start, 1, (t) => {
        const flat: Dot[] = [[-0.02, -0.04], [0.14, -0.07], [0.3, -0.04], [0.36, 0.04], [0.3, 0.13], [0.14, 0.13], [-0.02, 0.05]];
        t.blob(deep(look, base, 0.35), flat);
        if (pixel > 40) t.clip((c) => traceSmooth(c, flat), () => {
          for (let i = 0; i < 9; i++) for (const s of [-1, 1]) t.line(withAlpha(look.pale, 0.35), 0.008, [i * 0.06 - 0.1, -0.1], [i * 0.06 - 0.1 + s * 0.2, 0.16]);
        });
      }, 0, side < 0);
    } else if (kind === 'fox' || kind === 'raccoon') {
      pen.limb(base, [start, end(0.18, 0.02), end(0.28, -0.16), end(0.22, -0.32)], [0.04, 0.08, 0.1, 0.02]);
      pen.limb(kind === 'fox' ? muzzle : mark, [end(0.28, -0.19), end(0.22, -0.32)], [0.085, 0.02], 0);
    } else if (kind === 'kangaroo' || kind === 'otter') pen.limb(base, [start, end(0.16, 0.12), end(0.38, 0.16)], [0.09, 0.06, 0.02]);
    else if (kind === 'cat' || kind === 'lion' || kind === 'monkey' || kind === 'mouse' || kind === 'dog') {
      const w = kind === 'mouse' ? 0.014 : 0.026;
      pen.limb(kind === 'mouse' ? coat.inner : base, [start, end(0.16, 0.04), end(0.24, -0.12), end(0.16, -0.24)], [w, w, w, w * 0.7]);
      if (kind === 'lion') pen.ball(mark, ...end(0.16, -0.25), 0.05);
    }
  }
  const leg = (i: 0 | 1) => {
    const start = at(0.96, (i ? 1 : -1) * 0.085);
    const knee = bent(start, feet[i], 0.13, 0.13, i ? 1 : -1, legs?.[i]);
    const tone = bird ? distinct(base, [near(look, 34, 0.62), look.ink], 50) : base;
    pen.limb(tone, [start, knee, feet[i]], bird ? [0.03, 0.026, 0.024] : [0.075, 0.066, 0.05]);
    pen.ball(bird ? tone : kind === 'wombat' || kind === 'beaver' || kind === 'mole' ? deep(look, base, 0.25) : muzzle, feet[i][0] + (turn > 0 ? 0.03 : turn < 0 ? -0.03 : (i ? 1 : -1) * 0.02), feet[i][1] - 0.028, 0.078, 0.036);
  };
  leg(0);
  leg(1);
  const body = [at(-0.06, 0), at(0.02, 0.09), at(0.35, 0.145), at(0.78, 0.19), at(1.08, 0.15), at(1.2, 0), at(1.08, -0.15), at(0.78, -0.19), at(0.35, -0.145), at(0.02, -0.09)];
  const shape = (c: Ctx) => traceSmooth(c, body);
  pen.form(kind === 'hedgehog' ? mark : base, shape);
  pen.clip(shape, () => {
    pen.at(neck[0], neck[1], 1, (b) => {
      b.disc(muzzle, turn * 0.04, spine * 0.72, 0.13, spine * 0.52);
      if (gear.top) {
        b.flat(gear.top, -0.3, -0.1, 0.6, spine * 1.02 + 0.1);
        if (gear.cloth !== undefined && pixel > 30) ornament(b, gear.cloth, gear.trim ?? look.pale, gear.trim ?? look.pale, [-0.24, 0, 0.24, spine], 0.075);
        b.line(deep(look, gear.top, 0.5), 0.014, [-0.3, spine * 1.02], [0.3, spine * 1.02]);
      }
      if (gear.apron) {
        b.form(gear.apron, (c) => {
          c.moveTo(turn * 0.05 - 0.075, 0.06);
          c.lineTo(turn * 0.05 + 0.075, 0.06);
          c.lineTo(turn * 0.05 + 0.1, spine * 0.5);
          c.lineTo(0.2, spine * 0.56);
          c.lineTo(0.17, spine * 1.12);
          c.lineTo(-0.17, spine * 1.12);
          c.lineTo(-0.2, spine * 0.56);
          c.lineTo(turn * 0.05 - 0.1, spine * 0.5);
          c.closePath();
        });
        b.line(deep(look, gear.apron, 0.5), 0.014, [turn * 0.05 - 0.07, spine * 0.72], [turn * 0.05 - 0.05, spine * 0.86], [turn * 0.05 + 0.05, spine * 0.86], [turn * 0.05 + 0.07, spine * 0.72]);
      }
    }, axis);
  });
  const lean = axis * 0.6 + nod;
  pen.at(neck[0] + Math.sin(lean) * 0.17, neck[1] - Math.cos(lean) * 0.17, 0.205, (head) => {
    beastHead(head, coat, mood, turn);
    if (gear.glasses) spectacles(head, gear.glasses, turn * 0.3, kind === 'frog' ? -0.74 : -0.08);
    if (gear.hat && gear.hat !== 'none') head.at(0, kind === 'frog' ? -0.5 : -0.12, 1, (h) => drawHat(h, gear.hat as Hat, gear.hatColor ?? look.pale, true));
  }, lean, false, 0.13);
  if (gear.scarf) {
    pen.limb(gear.scarf, [at(0.02, -0.12), at(0.1, 0), at(0.02, 0.12)], [0.035, 0.042, 0.035]);
    pen.limb(gear.scarf, [at(0.08, 0.06), at(0.42, 0.1)], [0.034, 0.04]);
  }
  for (const i of [0, 1] as const) {
    const start = at(0.2, (i ? 1 : -1) * 0.12);
    const joint = bent(start, hands[i], 0.16, 0.15, i ? 1 : -1, arms?.[i]);
    pen.limb(base, [start, joint, hands[i]], bird ? [0.05, 0.06, 0.02] : [0.05, 0.044, 0.04]);
    if (gear.top) pen.limb(gear.top, [start, joint], [0.058, 0.052]);
    const thing = held?.[i];
    if (thing) pen.at(...hands[i], 1, thing);
    if (!bird) pen.ball(kind === 'wombat' || kind === 'beaver' || kind === 'mole' ? deep(look, base, 0.25) : base, ...hands[i], 0.043);
  }
}

/** Corners of a star, or of a cog with a high `inner` */
const starDots = (x: number, y: number, r: number, inner = 0.45, points = 5, turn = -Math.PI / 2): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

// ── A beach without gaps: 28 places on eight by six cells ─────────

const CELL = 0.76;
const COLS = 8;
const ROWS = 6;

/** The same letter is the same towel. Nothing crosses the upper edge, so the blocks can shift against each other. */
const PLAN = ['aabccdde', 'fgbcchie', 'fgjjkhil', 'mmnoppql', 'mmnoppqr', 'sstuuvvr'];

interface Place {
  col: number;
  row: number;
  w: number;
  h: number;
}
const PLACES: readonly Place[] = [...new Set(PLAN.join(''))].map((letter) => {
  const row = PLAN.findIndex((line) => line.includes(letter));
  const col = PLAN[row].indexOf(letter);
  return { col, row, w: PLAN[row].split(letter).length - 1, h: PLAN.filter((line) => line.includes(letter)).length };
});

interface Beach {
  look: Look;
  sand: string;
  wet: string;
  /** Base, second and third colour of a towel */
  cloths: readonly (readonly [string, string, string])[];
  shades: readonly (readonly [string, string])[];
  shade: string;
  wood: string;
  red: string;
  sun: string;
}

/** Fourteen bold plans over a towel of 2 w by 2 h. Clip first. */
function drawCloth(pen: Pen, plan: number, w: number, h: number, [, b, c]: readonly [string, string, string]) {
  const long = h > w;
  const [s, l] = long ? [w, h] : [h, w];
  /** Along the towel first, then across it */
  const bar = (color: string, along: number, across: number, dl: number, ds: number) => (long ? pen.flat(color, across, along, ds, dl) : pen.flat(color, along, across, dl, ds));
  const spot = (along: number, across: number): Dot => (long ? [across, along] : [along, across]);
  if (plan === 0) for (let i = -9; i < 9; i++) bar(i % 3 ? b : c, i * 0.17, -s, 0.085, s * 2);
  else if (plan === 1) for (let i = -4; i < 4; i++) bar(i % 2 ? b : c, -l, i * 0.2 + 0.05, l * 2, 0.1);
  else if (plan === 2) for (let i = -9; i < 9; i++) for (let j = -5; j < 5; j++) wrap(i + j, 2) && bar(b, i * 0.16, j * 0.16, 0.16, 0.16);
  else if (plan === 3) for (let i = -7; i < 8; i++) for (let j = -4; j < 5; j++) pen.disc(wrap(i, 3) ? b : c, ...spot(i * 0.16, j * 0.18 + wrap(i, 2) * 0.09), 0.05);
  else if (plan === 4) for (let i = -8; i < 9; i++) pen.line(i % 2 ? b : c, 0.05, ...Array.from({ length: 13 }, (_, k) => spot(i * 0.16 + (k % 2) * 0.1, (k - 6) * 0.12)));
  else if (plan === 5) {
    for (const [inset, color] of [[0.05, b], [0.11, c]] as const) pen.stroke(color, 0.045, (t) => t.rect(-w + inset, -h + inset, (w - inset) * 2, (h - inset) * 2));
    for (let i = -3; i < 4; i++) pen.facet(b, spot(i * 0.28 - 0.12, 0), spot(i * 0.28, s * 0.5), spot(i * 0.28 + 0.12, 0), spot(i * 0.28, -s * 0.5));
  } else if (plan === 6) {
    // The sun comes up at one end
    const [x, y] = spot(l, 0);
    for (let i = 0; i < 24; i += 2) pen.facet(b, [x, y], polar(3, (i / 24) * TAU, x, y), polar(3, ((i + 1) / 24) * TAU, x, y));
    pen.disc(c, x, y, s * 0.62);
  } else if (plan === 7) {
    // A slice of melon
    pen.stroke(b, 0.2, (t) => t.rect(-w, -h, w * 2, h * 2));
    pen.stroke(pen.look.pale, 0.05, (t) => t.rect(-w + 0.12, -h + 0.12, w * 2 - 0.24, h * 2 - 0.24));
    for (let i = -5; i < 6; i++) for (let j = -2; j < 3; j++) pen.disc(pen.look.ink, ...spot(i * 0.2, j * 0.2 + wrap(i, 2) * 0.1), 0.02, 0.034);
  } else if (plan === 8) for (let i = -4; i < 5; i++) for (let j = -2; j < 3; j++) {
    const [x, y] = spot(i * 0.24, j * 0.26 + wrap(i, 2) * 0.13);
    pen.disc(j % 2 ? b : c, x, y, 0.075, 0.045);
    pen.facet(j % 2 ? b : c, [x + 0.05, y], [x + 0.12, y - 0.05], [x + 0.12, y + 0.05]);
  } else if (plan === 9) pen.stroke(b, 0.035, (t) => {
    for (let j = -8; j < 8; j++) for (let i = -5; i < 6; i++) {
      t.moveTo(i * 0.2 + (j % 2) * 0.1 + 0.1, j * 0.11);
      t.arc(i * 0.2 + (j % 2) * 0.1, j * 0.11, 0.1, 0, Math.PI);
    }
  });
  else if (plan === 10) for (let i = -10; i < 10; i++) pen.line(i % 3 ? b : c, 0.07, [i * 0.2 - 0.8, -0.8], [i * 0.2 + 0.8, 0.8]);
  else if (plan === 11) for (let i = -3; i < 4; i++) for (let j = -1; j < 2; j++) {
    const [x, y] = spot(i * 0.3, j * 0.32 + wrap(i, 2) * 0.16);
    for (let k = 0; k < 5; k++) pen.disc(b, ...polar(0.06, (k / 5) * TAU, x, y), 0.045);
    pen.disc(c, x, y, 0.036);
  }
  else if (plan === 12) for (const [k, r] of [1.15, 0.9, 0.65, 0.4].entries()) pen.disc([b, c, b, pen.look.pale][k], 0, 0, w * r, h * r);
  else {
    bar(b, -l, -s, l * 0.5, s * 2);
    bar(b, l * 0.5, -s, l * 0.5, s * 2);
    for (const k of [-0.74, 0.74]) pen.facet(c, ...starDots(...spot(k * l, 0), s * 0.5));
  }
}

// ── What people bring ─────────

function parasol(pen: Pen, beach: Beach, x: number, y: number, r: number, k: number, turn: number) {
  const [a, b] = beach.shades[k % beach.shades.length];
  pen.disc(beach.shade, x + r * 0.2, y + r * 0.24, r * 0.98);
  pen.at(x, y, r, (p) => {
    const parts = k % 2 ? 10 : 8;
    const rim = (c: Ctx) => {
      for (let i = 0; i < parts; i++) {
        const [p0, p1, mid] = [polar(1, (i / parts) * TAU), polar(1, ((i + 1) / parts) * TAU), polar(1.03, ((i + 0.5) / parts) * TAU)];
        if (!i) c.moveTo(...p0);
        c.quadraticCurveTo(...mid, ...p1);
      }
      c.closePath();
    };
    p.form(a, rim, 0.07);
    if (k % 3 === 2) for (const s of [0.74, 0.36]) p.arc(b, 0.17, 0, 0, s, 0, TAU);
    else for (let i = 0; i < parts; i += 2) p.facet(b, [0, 0], polar(0.985, (i / parts) * TAU), polar(1.0, ((i + 0.5) / parts) * TAU), polar(0.985, ((i + 1) / parts) * TAU));
    p.stroke(withAlpha(beach.look.ink, 0.3), 0.025, (c) => {
      for (let i = 0; i < parts; i++) {
        c.moveTo(0, 0);
        c.lineTo(...polar(0.98, (i / parts) * TAU));
      }
    });
    p.ball(beach.look.pale, 0, 0, 0.08, 0.08, 0, 0.05);
  }, turn);
}
const book = (beach: Beach, color: string) => (pen: Pen) => {
  pen.poly(color, [[-0.15, -0.1], [0.15, -0.1], [0.15, 0.09], [-0.15, 0.09]], 0.022);
  for (const s of [-1, 1]) {
    pen.flat(beach.look.pale, s < 0 ? -0.135 : 0.006, -0.085, 0.13, 0.155);
    for (let k = 0; k < 3; k++) pen.line(lerpColor(beach.look.ink, beach.look.pale, 0.55), 0.012, [s * 0.07 - 0.04, -0.05 + k * 0.04], [s * 0.07 + 0.04, -0.05 + k * 0.04]);
  }
};
const cone = (beach: Beach) => (pen: Pen) => {
  pen.poly(near(beach.look, 32, 0.6), [[-0.045, -0.02], [0.045, -0.02], [0, 0.11]], 0.018);
  pen.ball(near(beach.look, 345, 0.7), 0, -0.055, 0.062, 0.06, 0, 0.018);
};
const shades = (beach: Beach) => (head: Pen) => {
  head.line(beach.look.ink, 0.12, [-0.92, -0.08], [0.92, -0.08]);
  for (const s of [-1, 1]) {
    head.ball(lerpColor(beach.look.ink, beach.look.pale, 0.2), s * 0.4, 0, 0.32, 0.26, 0, 0.1);
    head.line(beach.look.pale, 0.07, [s * 0.4 - 0.12, -0.02], [s * 0.4 - 0.02, -0.12]);
  }
};

/** The back of a head: only hair */
const backHead = (hair: string, look: Look) => (head: Pen) => {
  head.ball(hair, 0, -0.04, 1, 1.02, 0, 0.13);
  head.curve(deep(look, hair, 0.3), 0.1, [[0.1, -0.7], [-0.2, -0.2], [0, 0.25]]);
};

function crab(pen: Pen, beach: Beach, x: number, y: number, size: number, turn = 0) {
  const { look, red } = beach;
  pen.at(x, y, size, (p) => {
    for (const s of [-1, 1]) {
      for (const k of [0, 1, 2]) p.line(deep(look, red, 0.35), 0.06, [s * 0.2, 0.02 + k * 0.08], [s * 0.46, -0.06 + k * 0.13], [s * 0.5, 0.08 + k * 0.13]);
      p.limb(red, [[s * 0.24, -0.08], [s * 0.42, -0.2], [s * 0.34, -0.38]], [0.05, 0.05, 0.05], 0.04);
      p.form(red, (c) => {
        c.moveTo(s * 0.36, -0.44);
        c.arc(s * 0.36, -0.46, 0.13, s > 0 ? -1.2 : -1.6, s > 0 ? 4.4 : 4);
        c.closePath();
      }, 0.04);
    }
    p.ball(red, 0, 0, 0.32, 0.23, 0, 0.045);
    for (const s of [-1, 1]) {
      p.ball(look.pale, s * 0.11, -0.15, 0.075, 0.075, 0, 0.035);
      p.disc(look.ink, s * 0.1, -0.16, 0.035);
    }
    p.arc(look.ink, 0.035, 0, -0.01, 0.09, 0.2, Math.PI - 0.2);
  }, turn);
}
const bag = (pen: Pen, beach: Beach, x: number, y: number, color: string) => {
  pen.box(color, x - 0.13, y - 0.09, 0.26, 0.19, 0.04, 0.022);
  pen.arc(deep(beach.look, color, 0.5), 0.022, x, y - 0.06, 0.07, Math.PI, TAU);
  pen.flat(beach.look.pale, x - 0.13, y - 0.01, 0.26, 0.035);
};

interface Guest {
  beach: Beach;
  own: readonly number[];
  wear: (k: number, change?: Partial<Wear>) => Wear;
  coat: (k: number) => Coat;
  tone: (k: number) => string;
}

/** Lies on the back, the head up. One unit long about the middle. */
const ON_BACK: readonly Pose[] = [
  { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.2, -0.4], [0.2, -0.4]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'sleep' },
  { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.12, -0.98], [0.12, -0.98]], feet: [[-0.05, 0], [0.12, -0.02]], face: 0, mood: 'smile', arms: [-1, 1] },
  { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.06, -0.6], [0.24, -0.56]], feet: [[-0.03, -0.04], [0.06, 0]], face: 0, mood: 'smile' },
  { hip: [0.01, -0.45], neck: [-0.02, -0.77], hands: [[-0.25, -0.62], [0.24, -0.98]], feet: [[-0.13, 0], [0.12, -0.03]], face: 0, mood: 'open', nod: -0.12 },
];
const FLAT: Pose = { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.13, -1.04], [0.13, -1.04]], feet: [[-0.07, 0], [0.09, -0.02]], face: 0, arms: [-1, 1] };

/** What happens on a towel for one. The pen is at the middle, the head end is up. */
const SINGLES: readonly ((pen: Pen, guest: Guest) => void)[] = [
  (pen, { beach, wear, own }) => drawPerson(pen, wear(0), ON_BACK[own[8] < 0.5 ? 0 : 1], { head: shades(beach) }),
  (pen, { beach, wear, tone }) => {
    // Reads, and the back is red already
    const w = wear(1, { hat: 'none' });
    const burnt = lerpColor(w.skin, beach.look.single ? beach.look.ink : beach.red, 0.42);
    pen.at(0, -1.12, 1, book(beach, tone(1)));
    drawPerson(pen, { ...w, top: w.legs === 'shorts' ? burnt : w.top }, FLAT, { head: backHead(w.hair, beach.look) });
  },
  (pen, { beach, wear, tone }) => {
    // Sleeps under a hat
    drawPerson(pen, wear(2, { hat: 'none' }), ON_BACK[0], { head: (h) => {
      h.ball(near(beach.look, 46, 0.76), 0, -0.05, 1.45, 1.4, 0, 0.13);
      h.ball(near(beach.look, 46, 0.76), 0, -0.05, 0.72, 0.7, 0, 0.1);
      h.arc(tone(2), 0.2, 0, -0.05, 0.84, 0, TAU);
    } });
  },
  (pen, { beach, wear }) => drawPerson(pen, wear(3), ON_BACK[3], { held: [null, cone(beach)], head: shades(beach) }),
  (pen, { beach, wear, tone }) => {
    // Builds a castle on somebody else's towel
    for (const [x, y, r] of [[0.02, -0.98, 0.19], [-0.2, -0.86, 0.1], [0.22, -0.84, 0.1]]) {
      pen.ball(beach.wet, x, y, r, r, 0, 0.022);
      pen.disc(beach.sand, x, y, r * 0.62);
    }
    pen.line(beach.wood, 0.02, [0.02, -0.98], [0.02, -1.2]);
    pen.facet(beach.red, [0.02, -1.2], [0.15, -1.15], [0.02, -1.1]);
    drawPerson(pen, wear(4, { child: true, hat: 'straw' }), { hip: [0, -0.24], neck: [0, -0.48], hands: [[-0.22, -0.62], [0.22, -0.6]], feet: [[-0.24, 0], [0.24, 0]], face: 0, mood: 'laugh' });
    pen.ball(tone(3), 0.27, -0.2, 0.075, 0.075, 0, 0.022);
    pen.disc(beach.wet, 0.27, -0.2, 0.045);
  },
  (pen, { beach }) => {
    // Reserved with a stone
    pen.ball(lerpColor(beach.look.ink, beach.look.pale, 0.56), 0.02, -0.4, 0.17, 0.13, 0.2);
    pen.disc(lerpColor(beach.look.ink, beach.look.pale, 0.74), -0.03, -0.44, 0.07, 0.04, 0.2);
    crab(pen, beach, 0.04, -0.74, 0.56);
  },
  (pen, { coat, beach, tone }) => drawBeast(pen, coat(0), { hands: [[-0.26, -0.3], [0.26, -0.3]], feet: [[-0.14, 0.02], [0.14, 0.02]], mood: 'sleep' }, { top: tone(1), cloth: 0, trim: beach.look.pale }),
  (pen, { coat, beach }) => drawBeast(pen, coat(1), { hands: [[-0.3, -0.58], [0.26, -0.72]], feet: [[-0.12, 0.02], [0.13, 0.02]], mood: 'smile' }, { glasses: beach.red, scarf: undefined }),
  (pen, { wear, beach }) => {
    // Two on one towel, one of them small
    drawPerson(pen, wear(5), { ...ON_BACK[0], hip: [-0.12, -0.45], neck: [-0.12, -0.77], hands: [[-0.27, -0.42], [0.07, -0.5]], feet: [[-0.19, 0], [-0.07, 0]] }, { head: shades(beach) });
    pen.at(0.17, -0.02, 0.62, (p) => drawPerson(p, wear(6, { child: true, hat: 'none' }), { ...ON_BACK[1], hands: [[-0.2, -0.92], [0.22, -0.94]], mood: 'laugh' }));
  },
  (pen, { wear, beach, own }) => {
    const w = wear(7, { hat: 'none' });
    drawPerson(pen, w, { ...FLAT, hands: [[-0.24, -0.86], [0.22, -0.52]], arms: [-1, 1] }, { head: backHead(w.hair, beach.look) });
    if (own[9] < 0.5) crab(pen, beach, 0.02, -0.46, 0.42);
  },
];

/** What happens on the large places. The pen is at the middle. */
const LARGE: readonly ((pen: Pen, guest: Guest) => void)[] = [
  (pen, { beach, wear, tone, coat }) => {
    // The whole living room
    const cover = tone(0);
    const dark = deep(beach.look, cover, 0.25);
    pen.flat(beach.shade, -0.6, -0.44, 1.32, 0.98, 0.1);
    pen.box(cover, -0.66, -0.52, 1.32, 0.44, 0.1);
    pen.box(dark, -0.52, -0.16, 1.04, 0.5, 0.05);
    for (const k of [0, 1, 2]) pen.box(light(beach.look, cover, 0.22), -0.5 + k * 0.335, -0.14, 0.33, 0.44, 0.06, 0.022);
    for (const [k, x] of [-0.33, 0.01, 0.34].entries()) {
      if (k === 1) pen.at(x, 0.52, 0.62, (p) => drawPerson(p, wear(1, { child: true }), { hip: [0, -0.5], neck: [0, -0.74], hands: [[-0.1, -0.58], [0.1, -0.58]], feet: [[-0.08, -0.02], [0.08, -0.02]], face: 0, mood: 'laugh' }, { held: [null, cone(beach)] }));
      else pen.at(x, 0.62, 0.86, (p) => drawPerson(p, wear(k), { hip: [0, -0.46], neck: [0, -0.74], hands: [[-0.16, -0.5], [0.16, -0.5]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: k ? 'smile' : 'shut' }, { head: k ? shades(beach) : undefined }));
    }
    for (const s of [-1, 1]) pen.box(cover, s * 0.6 - 0.09, -0.34, 0.18, 0.72, 0.08);
    // The lamp came too
    pen.line(beach.wood, 0.035, [-0.6, 0.62], [-0.6, 0.46]);
    pen.poly(beach.sun, [[-0.7, 0.48], [-0.5, 0.48], [-0.54, 0.34], [-0.66, 0.34]], 0.022);
    pen.at(0.6, 0.68, 0.32, (p) => drawBeast(p, coat(0), { hands: [[-0.16, -0.3], [0.16, -0.3]], mood: 'smile' }));
  },
  (pen, { beach, wear, own }) => {
    // A long man and three small shades
    const w = wear(1, { legs: 'shorts', hat: 'none' });
    pen.at(-0.5, 0.52, 1.52, (p) => drawPerson(p, { ...w, top: w.skin, cloth: 0 }, { ...ON_BACK[0], hands: [[-0.15, -0.36], [0.15, -0.36]], feet: [[-0.05, 0.02], [0.05, 0.02]] }, { head: shades(beach) }), Math.PI / 4);
    for (const [k, [x, y]] of ([[0.5, -0.02], [-0.08, 0.52], [-0.56, -0.1]] as const).entries()) {
      parasol(pen, beach, x, y, 0.23, k + Math.floor(own[9] * 5), k);
    }
    const shadow = withAlpha(beach.look.ink, 0.26);
    for (const [x, y] of [[0.44, -0.5], [0.0, 0.02], [-0.44, 0.46]]) pen.disc(shadow, x, y, 0.23);
  },
  (pen, { beach, wear, tone }) => {
    // The castle has a moat and takes more room than the family
    pen.ball(beach.wet, 0, 0.0, 0.52, 0.5, 0, 0.022);
    pen.ball(tone(4), 0, 0.0, 0.45, 0.43, 0, 0.016);
    pen.box(beach.sand, -0.28, -0.26, 0.56, 0.52, 0.05);
    pen.box(beach.wet, -0.15, -0.13, 0.3, 0.26, 0.03, 0.016);
    for (const [x, y] of [[-0.28, -0.26], [0.28, -0.26], [-0.28, 0.26], [0.28, 0.26], [0, 0]]) {
      pen.ball(beach.sand, x, y, 0.12, 0.12, 0, 0.022);
      pen.ball(beach.wet, x, y, 0.065, 0.065, 0, 0.012);
    }
    pen.line(beach.wood, 0.022, [0, 0], [0, -0.26]);
    pen.facet(beach.red, [0, -0.27], [0.17, -0.2], [0, -0.13]);
    pen.box(beach.wood, -0.06, 0.24, 0.12, 0.24, 0.01, 0.018);
    for (const [k, x, y, turn] of [[4, -0.52, 0.3, 0.5], [5, 0.52, -0.3, Math.PI + 0.5]] as const) pen.at(x, y, 0.62, (p) => drawPerson(p, wear(k, { child: true, hat: k === 4 ? 'straw' : 'cap' }), { hip: [0, 0.1], neck: [0, -0.14], hands: [[-0.14, -0.42], [0.18, -0.4]], feet: [[-0.2, 0.42], [0.2, 0.42]], face: 0, mood: 'laugh', arms: [-1, 1] }), turn);
  },
  (pen, { beach, wear, own, tone }) => {
    // Somebody has all the shade
    pen.at(-0.36, 0.62, 1.12, (p) => drawPerson(p, wear(2), ON_BACK[1], {}));
    pen.at(0.32, 0.6, 1.12, (p) => {
      const w = wear(3, { hat: 'none' });
      drawPerson(p, w, FLAT, { head: backHead(w.hair, beach.look) });
    });
    parasol(pen, beach, 0.02, -0.12, 0.47, Math.floor(own[9] * 6), own[10] * 2);
    bag(pen, beach, 0.02, 0.56, tone(2));
  },
  (pen, { beach, wear, coat, own, tone }) => {
    // A picnic, half of it for the dog
    pen.box(beach.wood, -0.22, -0.2, 0.44, 0.34, 0.05);
    for (const y of [-0.12, -0.03, 0.06]) pen.line(deep(beach.look, beach.wood, 0.4), 0.016, [-0.2, y], [0.2, y]);
    for (const [k, x, y] of [[0, 0.36, -0.42], [1, -0.4, -0.5], [2, 0.02, 0.36]] as const) {
      pen.ball(beach.look.pale, x, y, 0.14, 0.14, 0, 0.022);
      if (k === 0) pen.form(beach.red, (c) => c.arc(x, y - 0.03, 0.1, 0.1, Math.PI - 0.1), 0.02);
      else if (k === 1) pen.ball(beach.sun, x, y, 0.075, 0.07, 0, 0.016);
      else for (const [a, b] of [[-0.04, 0], [0.05, -0.03], [0.02, 0.05]]) pen.ball(tone(4), x + a, y + b, 0.034, 0.034, 0, 0.014);
    }
    pen.at(-0.46, 0.6, 0.84, (p) => drawPerson(p, wear(1), { hip: [0, -0.2], neck: [0, -0.5], hands: [[-0.2, -0.3], [0.24, -0.44]], feet: [[-0.2, 0], [0.24, 0]], face: 0, mood: 'open' }, { held: [null, cone(beach)] }));
    pen.at(0.44, 0.62, 0.8, (p) => drawBeast(p, { ...coat(2) }, { hands: [[-0.3, -0.42], [0.22, -0.3]], turn: -0.4, mood: 'laugh' }, { scarf: tone(3) }));
    parasol(pen, beach, 0.44, -0.62 + own[9] * 0.05, 0.2, Math.floor(own[10] * 6), 0.3);
  },
];

/** The small places */
const SMALL: readonly ((pen: Pen, guest: Guest) => void)[] = [
  (pen, { wear, tone }) => {
    // The free place, and everybody has seen it
    pen.box(tone(1), -0.1, -0.3, 0.2, 0.14, 0.02, 0.022);
    pen.line(tone(2), 0.03, [-0.1, -0.23], [0.1, -0.23]);
    for (const [k, [x, y, turn]] of ([[-0.25, 0.0, 0.7], [0.25, -0.02, -0.7], [0, 0.22, 0]] as const).entries()) pen.at(x, y, 1, (p) => {
      const w = wear(k + 1, { hat: k === 1 ? 'band' : 'none', hatColor: tone(k) });
      p.at(0, 0, 0.115, (head) => drawHead(head, w, 0, k === 2 ? 'open' : 'smile'), 0, false, 0.13);
      for (const s of [-1, 1]) for (let f = 0; f < 4; f++) p.limb(w.skin, [[s * (0.165 + f * 0.03), 0.1], [s * (0.16 + f * 0.031), 0.035 + Math.abs(f - 1.5) * 0.01]], [0.015, 0.014], 0.018);
    }, turn);
  },
  (pen, { beach, wear }) => {
    // Folded to a stamp, and still for one
    pen.at(0, 0.3, 0.72, (p) => drawPerson(p, wear(1, { build: 1.35 }), { hip: [0, -0.2], neck: [0, -0.5], hands: [[-0.12, -0.24], [0.12, -0.24]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'puff' }, { head: shades(beach) }));
  },
  (pen, { beach }) => {
    pen.ball(lerpColor(beach.look.ink, beach.look.pale, 0.56), 0.0, 0.12, 0.17, 0.12, 0.2);
    crab(pen, beach, 0, -0.1, 0.5);
  },
  (pen, { wear }) => {
    // Stands on one leg, there is no room for two
    pen.at(0, 0.34, 0.8, (p) => drawPerson(p, wear(2), { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.34, -0.8], [0.34, -0.82]], feet: [[0.0, 0], [0.12, -0.2]], face: 0, mood: 'open', arms: [1, -1] }));
  },
];
const BEASTS: readonly Kind[] = ['pig', 'dog', 'bear', 'cat', 'penguin', 'frog', 'otter', 'rabbit'];

// scheme-mode: semantic — sand stays warm and pale, or the darkest tone at night, and the towels take all bright colours
export const beachTowelSqueeze: PatternGenerator = {
  name: 'beach-towel-squeeze',
  displayName: 'Beach Towel Squeeze',
  description:
    'There is one free place on the beach, and everybody has seen it. Towels lie edge to edge with only a little sand between them: one is folded to a stamp, a tall man lies in three pieces of shade, a crab has reserved with a stone, and one family has brought the sofa.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const towelSize = getParam(options, paramDefs, 'towelSize');
    const bathers = getParam(options, paramDefs, 'bathers');
    const towelPlans = getParam(options, paramDefs, 'towelPlans');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.222, 38) * towelSize;
    const [slideX, slideY, order, phase] = rolls(forkRand(rand), 4);
    const place = forkPlaces(rand);
    const people = forkPlaces(rand);
    const singleDeck = deckOf(rand, SINGLES.length);
    const largeDeck = deckOf(rand, LARGE.length - 2);
    const planDeck = deckOf(rand, 14);
    const clothDeck = deckOf(rand, 9);

    const few = fewHues(look);
    const tone = (hue: number, level: number, plain: number) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
    const sand = night ? lerpColor(ink, tone(38, 0.6, 0.5), 0.22) : lerpColor(tone(40, 0.86, 0.86), pale, 0.3);
    const beach: Beach = {
      look,
      sand,
      wet: night ? lerpColor(sand, pale, 0.2) : deep(look, sand, 0.22),
      cloths: [
        [pale, tone(6, 0.5, 0.3), tone(212, 0.4, 0.14)], [tone(200, 0.56, 0.44), pale, tone(46, 0.8, 0.8)], [tone(46, 0.8, 0.84), tone(6, 0.52, 0.3), pale],
        [tone(6, 0.52, 0.3), pale, tone(46, 0.82, 0.8)], [tone(165, 0.5, 0.26), pale, tone(46, 0.82, 0.8)], [tone(212, 0.32, 0.12), tone(46, 0.8, 0.8), pale],
        [tone(345, 0.72, 0.68), tone(300, 0.4, 0.2), pale], [tone(300, 0.42, 0.2), tone(345, 0.76, 0.74), tone(46, 0.82, 0.86)], [tone(165, 0.8, 0.82), tone(165, 0.42, 0.2), tone(6, 0.52, 0.4)],
      ],
      shades: [[pale, tone(6, 0.5, 0.3)], [tone(46, 0.82, 0.86), tone(212, 0.38, 0.14)], [tone(165, 0.46, 0.24), pale], [tone(345, 0.72, 0.7), pale], [pale, tone(212, 0.42, 0.2)]],
      shade: withAlpha(ink, 0.24),
      wood: tone(28, 0.46, 0.44),
      red: tone(6, 0.5, 0.4),
      sun: tone(48, 0.84, 0.92),
    };
    const suits = [tone(6, 0.5, 0.3), tone(48, 0.82, 0.92), tone(212, 0.36, 0.14), tone(165, 0.44, 0.24), tone(300, 0.42, 0.2), tone(345, 0.68, 0.66)];

    ctx.fillStyle = sand;
    ctx.fillRect(0, 0, options.width, options.height);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.026);
    const [bw, bh] = [COLS * CELL, ROWS * CELL];
    const [offX, offY] = [(slideX - 0.5) * bw, (slideY - 0.5) * CELL * 2 - bh / 2];
    const start = Math.floor(order * 210);
    /** A slow wave through the whole beach: nobody lies quite straight, and neighbours still fit */
    const waved = (x: number, y: number): Dot => [x + Math.sin(y * 1.05 + phase * TAU) * 0.17, y + Math.sin(x * 0.92 + phase * 4) * 0.17];
    const tasks: { layer: () => void }[] = [];
    for (const row of repeats(offY, bh, hy, bh)) for (const col of repeats(offX, bw, hx, bw * 1.5)) PLACES.forEach((spot, i) => {
      const [x0, y0] = [offX + (col * COLS + wrap(row * 3, COLS) + spot.col) * CELL, offY + row * bh + spot.row * CELL];
      const [w, h] = [(spot.w * CELL) / 2, (spot.h * CELL) / 2];
      const [mx, my] = [x0 + w, y0 + h];
      const [x, y] = waved(mx, my);
      if (!see(x, y, Math.max(w, h) + 0.45)) return;
      const own = rolls(place(row * 40 + i, col), 14);
      const seeds = rolls(people(row * 40 + i, col), 9);
      const count = col * PLACES.length + row * 11 + i + start;
      const kind = spot.w * spot.h;
      // The towel, a little smaller than its place
      const gap = 0.032;
      const [e, f] = [w - gap, h - gap];
      const round = kind === 4 && own[0] < 0.34;
      const corners: Dot[] = [[-e, -f], [0, -f], [e, -f], [e, 0], [e, f], [0, f], [-e, f], [-e, 0]].map(([a, b]) => waved(mx + a, my + b));
      const [left, right] = [waved(mx - w, my), waved(mx + w, my)];
      const [up, down] = [waved(mx, my - h), waved(mx, my + h)];
      const turn = (Math.atan2(right[1] - left[1], right[0] - left[0]) + Math.atan2(down[1] - up[1], down[0] - up[0]) - Math.PI / 2) / 2;
      const nth = PLACES.slice(0, i).filter(({ w: a, h: b }) => a * b === 4).length;
      // The sofa and the long man come with every block
      const scene = kind === 4 ? (nth < 2 ? nth : 2 + dealt(largeDeck, col + row * 2)) : kind === 2 ? dealt(singleDeck, count) : wrap(count + i, SMALL.length);
      const free = kind === 1 && i === PLACES.findIndex(({ w: a, h: b }) => a * b === 1);
      const cloth = beach.cloths[dealt(clothDeck, count * 2 + Math.floor(own[1] * 2))];
      const plan = own[2] < towelPlans ? dealt(planDeck, count * 3 + 1) : 1;
      const outline = (c: Ctx) => {
        if (round) c.ellipse(x, y, e, f, 0, 0, TAU);
        else for (const p of corners) c.lineTo(...p);
        c.closePath();
      };
      if (!free) {
        // Fringe at the short ends
        if (!round && own[3] < 0.5 && pen.pixel > 40) pen.at(x, y, 1, (p) => p.stroke(cloth[1], 0.016, (c) => {
          const [long, short] = h > w ? [f, e] : [e, f];
          for (let k = -9; k <= 9; k++) for (const s of [-1, 1]) {
            const [a, b, d] = [s * (long - 0.01), s * (long + 0.035), (k / 9.6) * short];
            c.moveTo(...((h > w ? [d, a] : [a, d]) as [number, number]));
            c.lineTo(...((h > w ? [d, b] : [b, d]) as [number, number]));
          }
        }), turn);
        pen.form(cloth[0], outline, 0.03);
        pen.clip(outline, () => pen.at(x, y, 1, (p) => {
          drawCloth(p, plan, e, f, cloth);
          if (kind === 1) for (const k of [-0.5, 0.5]) p.line(deep(look, cloth[0], 0.4), 0.02, [-e, k * f], [e, k * f]);
        }, turn));
      }
      const here = own[4] < bathers;
      const guest: Guest = {
        beach,
        own,
        tone: (k) => distinct(cloth[0], [suits[(k + Math.floor(own[5] * 6)) % 6], ...suits, pale], 100),
        coat: (k) => coatOf(look, BEASTS[(Math.floor(own[6] * 8) + k * 3) % 8], cloth[0]),
        wear: (k, change) => {
          let state = Math.floor(seeds[k] * 233280);
          // Small rolls of its own for each guest, so that nobody changes when a neighbour goes
          const wear = wearOf(look, () => (state = (state * 9301 + 49297) % 233280) / 233280, cloth[0], suits);
          const trunks = state % 5 < 2;
          return { ...wear, shoe: wear.skin, legs: trunks ? 'shorts' : 'bare', low: distinct(wear.skin, [wear.top, ...suits], 90), top: trunks ? wear.skin : wear.top, cloth: trunks ? 0 : 1 + (state % 4), sleeve: 0, hat: state % 7 < 2 ? 'straw' : 'none', hatColor: beach.sun, build: wear.build * (state % 3 ? 1 : 1.12), style: wear.style === 6 && !trunks ? 2 : wear.style, ...change };
        },
      };
      const flip = own[7] < 0.42;
      tasks.push({ layer: () => {
        if (kind === 4) {
          if (here) pen.at(x, y, 0.97, (p) => LARGE[scene](p, guest), turn);
        } else if (kind === 2) {
          const lying = turn + (w > h ? -Math.PI / 2 : 0) + (flip && scene !== 5 ? Math.PI : 0);
          if (here) pen.at(x, y, 1.13, (p) => p.at(0, scene === 1 || scene === 4 || scene === 9 ? 0.58 : 0.53, 1, (q) => SINGLES[scene](q, guest)), w > h && (scene === 5 || scene === 6 || scene === 7) ? turn - Math.PI / 2 + (flip ? Math.PI : 0) : lying);
          else bag(pen, beach, x, y, guest.tone(2));
        } else if (free) pen.clip(outline, () => pen.at(x, y, 1, (p) => SMALL[0](p, guest), turn));
        else if (here) pen.at(x, y, 1, (p) => SMALL[1 + (scene % 3)](p, guest), turn);
      } });
    });
    for (const { layer } of tasks) layer();
    ctx.restore();
  },
};
