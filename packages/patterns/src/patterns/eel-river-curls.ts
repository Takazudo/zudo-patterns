import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'eelSize', label: 'Eel Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'eelPlans', label: 'Eel Plans', min: 0, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'riverLife', label: 'River Life', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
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

/** A heart about its middle, one unit to each side */
const heart = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x, y + r * 0.9);
  c.bezierCurveTo(x - r * 1.5, y - r * 0.1, x - r * 0.8, y - r * 1.1, x, y - r * 0.4);
  c.bezierCurveTo(x + r * 0.8, y - r * 1.1, x + r * 1.5, y - r * 0.1, x, y + r * 0.9);
};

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

// ── Eels ─────────

/** Distance of two lanes in the current */
const LANE = 0.37;
const HALF = 0.142;
const LANES = 4;
const WIDE = 2.75;
const HIGH = LANES * LANE + 1.88;

/** The current. All lanes follow the same wave, so the eels nest. */
const current = (x: number) => Math.sin(x * 1.3) * 0.27 + Math.sin(x * 0.57 + 1) * 0.16;

interface Eel {
  base: string;
  mark: string;
  belly: string;
  fin: string;
  line: string;
}

/** A line from the head to the tail with the way along it, resampled evenly */
interface Track {
  spots: readonly Dot[];
  /** Normals, to the left of the way */
  sides: readonly Dot[];
  step: number;
  size: number;
}

function trackOf(points: readonly Dot[], step: number): Track {
  const spots: Dot[] = [points[0]];
  let rest = step;
  for (let i = 1; i < points.length; i++) {
    const b = points[i];
    let a = points[i - 1];
    let far = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (far >= rest && far > 0) {
      a = between(a, b, rest / far);
      spots.push(a);
      far = Math.hypot(b[0] - a[0], b[1] - a[1]);
      rest = step;
    }
    rest -= far;
  }
  const last = spots.length - 1;
  const sides = spots.map((_, i): Dot => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[1] - a[1]) / far, -(b[0] - a[0]) / far];
  });
  return { spots, sides, step, size: last };
}
const smoothTrack = (points: readonly Dot[], step = 0.05) => trackOf(sampleLimb(points, [0], 10).map(([x, y]): Dot => [x, y]), step);

type Mood2 = 'smile' | 'shut' | 'proud' | 'open';

interface Look2 {
  plan: number;
  /** Which side the back is on: 1 left of the way from head to tail, -1 right */
  back: 1 | -1;
  mood: Mood2;
  half?: number;
  /** Parts of the body, drawn one after another, for knots */
  parts?: readonly (readonly [number, number])[];
}

/** Twelve skin plans, a light belly and a small face. No clip, all marks are placed along the body. */
function drawEel(pen: Pen, eel: Eel, track: Track, { plan, back, mood, half = HALF, parts = [[0, 1]] }: Look2) {
  const { look, pixel } = pen;
  const { spots, sides, step, size } = track;
  const wide = (i: number) => half * Math.min(1, Math.sqrt(Math.max(0, i * step) / 0.1) * 0.4 + 0.62) * (i > size * 0.6 ? 1 - ((i - size * 0.6) / (size * 0.4)) ** 2 * 0.92 : 1);
  /** A place on the body: spots from the head, and across it, 1 is the back */
  const at = (i: number, across: number): Dot => {
    const k = Math.max(0, Math.min(size, i));
    const [a, b, t] = [Math.floor(k), Math.min(size, Math.floor(k) + 1), k - Math.floor(k)];
    const by = across * wide(k) * back;
    return [mix(spots[a][0], spots[b][0], t) + mix(sides[a][0], sides[b][0], t) * by, mix(spots[a][1], spots[b][1], t) + mix(sides[a][1], sides[b][1], t) * by];
  };
  const steps = pixel > 60 ? 1 : 2;
  const rim = Math.max(pen.rim, 1.2 / pixel);
  const dark = deep(look, eel.base, 0.72);
  for (const [from, to] of [...parts].reverse()) {
    const [i0, i1] = [Math.floor(from * size), Math.ceil(to * size)];
    const run: number[] = [];
    for (let i = i0; i < i1; i += steps) run.push(i);
    run.push(i1);
    const strip = (a: number, b: number) => (c: Ctx) => {
      for (const i of run) c.lineTo(...at(i, a));
      for (let k = run.length - 1; k >= 0; k--) c.lineTo(...at(run[k], b));
      c.closePath();
    };
    // The fin along the back
    const fins = run.filter((i) => i * step > 0.42);
    if (fins.length > 2) pen.form(eel.fin, (c) => {
      for (const i of fins) c.lineTo(...at(i, 0.8));
      for (let k = fins.length - 1; k >= 0; k--) c.lineTo(...at(fins[k], k ? 1.34 : 0.8));
      c.closePath();
    }, 0.018);
    pen.stroke(dark, rim, (c) => {
      for (const s of [1, -1]) run.forEach((i, k) => (k ? c.lineTo(...at(i, s)) : c.moveTo(...at(i, s))));
    });
    pen.form(eel.base, strip(1, -1), 0);
    // Marks
    const first = Math.max(i0, 0.3 / step);
    const end = Math.min(i1, size * 0.93);
    const along = (gap: number, draw: (i: number, k: number) => void) => {
      for (let k = Math.ceil(first / (gap / step)); (k * gap) / step < end; k++) draw((k * gap) / step, k);
    };
    const u = 1 / step;
    const big = (i: number) => wide(i) / half;
    if (plan === 0) along(0.14, (i) => pen.facet(eel.mark, at(i, 1), at(i + 0.065 * u, 1), at(i + 0.065 * u, -0.6), at(i, -0.6)));
    else if (plan === 1) along(0.15, (i) => pen.disc(eel.mark, ...at(i, 0.25), 0.05 * big(i)));
    else if (plan === 2) pen.stroke(eel.mark, 0.022, (c) => along(0.085, (i, k) => {
      for (const s of k % 2 ? [0.7, -0.1] : [0.32, -0.45]) {
        c.moveTo(...at(i, s + 0.34));
        c.quadraticCurveTo(...at(i + 0.1 * u, s), ...at(i, s - 0.34));
      }
    }));
    else if (plan === 3) for (const s of [0.62, 0.02]) pen.form(eel.mark, (c) => {
      const list = run.filter((i) => i >= first && i <= end);
      for (const i of list) c.lineTo(...at(i, s + 0.16));
      for (const i of [...list].reverse()) c.lineTo(...at(i, s - 0.16));
      c.closePath();
    }, 0);
    else if (plan === 4) pen.stroke(eel.mark, 0.042, (c) => along(0.08, (i, k) => (i - 0.08 * u < first ? c.moveTo(...at(i, k % 2 ? 0.75 : -0.3)) : c.lineTo(...at(i, k % 2 ? 0.75 : -0.3)))));
    else if (plan === 5) along(0.2, (i) => pen.facet(eel.mark, at(i - 0.085 * u, 0.2), at(i, 0.9), at(i + 0.085 * u, 0.2), at(i, -0.5)));
    else if (plan === 6) along(0.13, (i, k) => pen.disc(eel.mark, ...at(i, k % 2 ? 0.6 : -0.1), 0.036 * big(i)));
    else if (plan === 7) along(0.16, (i) => pen.facet(eel.mark, at(i, 1), at(i + 0.06 * u, 1), at(i + 0.14 * u, 0.15), at(i + 0.06 * u, -0.6), at(i, -0.6), at(i + 0.08 * u, 0.15)));
    else if (plan === 8) along(0.24, (i) => {
      pen.disc(eel.mark, ...at(i, 0.22), 0.082 * big(i));
      pen.disc(eel.base, ...at(i, 0.22), 0.05 * big(i));
      pen.disc(eel.fin, ...at(i, 0.22), 0.028 * big(i));
    });
    else if (plan === 9) along(0.11, (i, k) => {
      const [a, b] = k % 2 ? [1, 0.2] : [0.2, -0.55];
      pen.facet(eel.mark, at(i, a), at(i + 0.11 * u, a), at(i + 0.11 * u, b), at(i, b));
    });
    else if (plan === 10) along(0.17, (i) => {
      pen.facet(eel.mark, at(i, 1), at(i + 0.13 * u, 1), at(i + 0.065 * u, 0.05));
      pen.disc(eel.fin, ...at(i + 0.15 * u, -0.15), 0.026 * big(i));
    });
    else if (plan === 11) along(0.36, (i) => {
      pen.facet(eel.mark, at(i, 1), at(i + 0.18 * u, 1), at(i + 0.18 * u, -1), at(i, -1));
      pen.disc(eel.fin, ...at(i + 0.09 * u, 0.2), 0.04 * big(i));
    });
    if (plan !== 11) pen.form(eel.belly, strip(-0.48, -0.95), 0);
  }
  // The face, seen from the side
  const [hx, hy] = spots[0];
  const angle = Math.atan2(sides[1][0], -sides[1][1]);
  pen.at(hx, hy, half, (p) => {
    // The way of the body goes along +x here, the back is up
    const snout = (c: Ctx) => {
      c.moveTo(0.5, -0.86);
      c.bezierCurveTo(-0.3, -1.1, -1.05, -0.66, -1.12, -0.04);
      c.bezierCurveTo(-1.16, 0.62, -0.3, 1.02, 0.5, 0.9);
    };
    p.stroke(dark, Math.max(0.2, 1.2 / p.pixel), snout);
    p.form(eel.base, snout, 0);
    p.facet(eel.base, [0.4, -0.86], [2.0, -0.9], [2.0, 0.5], [0.4, 0.88]);
    p.form(eel.belly, (c) => {
      c.moveTo(-0.98, 0.34);
      c.quadraticCurveTo(-0.2, 0.5, 0.5, 0.42);
      c.lineTo(0.5, 0.88);
      c.quadraticCurveTo(-0.6, 1.04, -0.98, 0.34);
    }, 0);
    p.limb(eel.fin, [[1.35, 0.16], [2.05, 0.5]], [0.2, 0.34], 0.16);
    p.disc(lerpColor(eel.base, look.single ? look.pale : near(look, 355, 0.6), 0.6), 0.22, 0.22, 0.24, 0.17);
    if (mood === 'shut' || mood === 'proud') p.arc(eel.line, 0.17, -0.3, -0.16, 0.26, mood === 'shut' ? 0.15 : Math.PI + 0.15, mood === 'shut' ? Math.PI - 0.15 : TAU - 0.15);
    else {
      p.ball(look.pale, -0.28, -0.26, 0.36, 0.38, 0, 0.13);
      p.disc(look.ink, -0.36, -0.22, 0.18, 0.21);
    }
    if (mood === 'open') p.disc(eel.line, -0.86, 0.26, 0.16, 0.2);
    else p.curve(eel.line, 0.14, [[-1.02, 0.12], [-0.72, 0.4], [-0.24, 0.32]]);
  }, back > 0 ? angle : angle + Math.PI, back < 0);
}

// ── Beside the current ─────────

interface River {
  look: Look;
  water: string;
  pool: string;
  glint: string;
  reed: string;
  leaf: string;
  cattail: string;
  wood: string;
  red: string;
  gold: string;
  paint: readonly string[];
}

interface Party {
  river: River;
  own: readonly number[];
  life: number;
  eel: (k: number) => Eel;
  plan: (k: number) => number;
  coat: (k: number) => Coat;
  wear: () => Wear;
}

function reeds(pen: Pen, river: River, x: number, y: number, count: number, lean = 0) {
  for (let k = 0; k < count; k++) {
    const [a, h] = [x + (k - (count - 1) / 2) * 0.1, 0.62 + ((k * 37) % 11) * 0.035];
    const tip = lean + ((k * 53) % 7) * 0.03 - 0.09;
    if (k % 2) {
      pen.line(river.reed, 0.026, [a, y], [a + tip, y - h]);
      pen.limb(river.cattail, [[a + tip * 0.74, y - h * 0.76], [a + tip, y - h]], [0.04, 0.04], 0.018);
    } else pen.limb(river.leaf, [[a, y], [a + tip * 0.4, y - h * 0.6], [a + tip * 2.4, y - h]], [0.034, 0.03, 0.004], 0.018);
  }
  pen.stroke(river.glint, 0.03, (c) => {
    c.moveTo(x - count * 0.08, y + 0.02);
    c.quadraticCurveTo(x, y + 0.07, x + count * 0.08, y + 0.02);
  });
}

function lily(pen: Pen, river: River, x: number, y: number, r: number, flower = false) {
  pen.form(river.leaf, (c) => {
    c.ellipse(x, y, r, r * 0.42, 0, -0.5, TAU - 0.95);
    c.lineTo(x, y);
    c.closePath();
  }, 0.02);
  if (flower) for (const s of [-1, 0, 1]) pen.limb(river.paint[1], [[x - r * 0.4, y], [x - r * 0.4 + s * 0.09, y - 0.14 + Math.abs(s) * 0.03]], [0.035, 0.012], 0.016);
}

/** An animal on a leaf, or up to the belly in the water */
function guest(pen: Pen, party: Party, k: number, x: number, y: number, size: number, pose: BeastPose, gear: Gear = {}) {
  lily(pen, party.river, x, y, size * 0.44);
  pen.at(x, y + 0.02, size, (p) => drawBeast(p, party.coat(k), pose, gear));
}
const CLAP: BeastPose = { hands: [[-0.05, -0.5], [0.05, -0.5]], mood: 'laugh' };
const CHEER: BeastPose = { hands: [[-0.3, -0.76], [0.3, -0.76]], mood: 'laugh' };
const POINT: BeastPose = { hands: [[-0.36, -0.52], [0.16, -0.3]], mood: 'open', turn: -0.4 };

function boat(pen: Pen, river: River, x: number, y: number, w: number, color: string) {
  pen.form(color, (c) => {
    c.moveTo(x - w, y - 0.26);
    c.quadraticCurveTo(x, y - 0.12, x + w, y - 0.26);
    c.quadraticCurveTo(x + w * 0.86, y + 0.13, x + w * 0.56, y + 0.14);
    c.lineTo(x - w * 0.56, y + 0.14);
    c.quadraticCurveTo(x - w * 0.86, y + 0.13, x - w, y - 0.26);
  }, 0.03);
  pen.stroke(light(river.look, color, 0.6), 0.045, (c) => {
    c.moveTo(x - w * 0.9, y - 0.14);
    c.quadraticCurveTo(x, y - 0.01, x + w * 0.9, y - 0.14);
  });
  for (const s of [-1, 1]) pen.curve(river.glint, 0.03, [[x + s * w * 0.4, y + 0.19], [x + s * w * 0.75, y + 0.17], [x + s * w * 1.1, y + 0.21]]);
}
const flag = (pen: Pen, x: number, y: number, color: string, pole: string, side = 1) => {
  pen.line(pole, 0.022, [x, y], [x, y - 0.4]);
  pen.facet(color, [x, y - 0.4], [x + side * 0.2, y - 0.32], [x, y - 0.24]);
};
const spiral = (x: number, y: number, inner: number, outer: number, turns: number, from: number, way: 1 | -1): Dot[] =>
  Array.from({ length: Math.ceil(turns * 26) + 1 }, (_, i) => {
    const t = i / Math.ceil(turns * 26);
    // From the head at the rim to the tail in the middle
    return polar(mix(outer, inner, t), from + way * t * turns * TAU, x, y);
  });
const HEART: readonly Dot[] = [[0.17, -0.34], [0.26, -0.6], [0.56, -0.74], [0.86, -0.5], [0.84, -0.08], [0.5, 0.34], [0.1, 0.68], [-0.22, 0.84]];

const SCENES: readonly ((pen: Pen, party: Party) => void)[] = [
  (pen, party) => {
    // Two draw a heart. It was the current.
    const { river, eel, plan, life } = party;
    drawEel(pen, eel(0), smoothTrack(HEART), { plan: plan(0), back: -1, mood: 'shut' });
    drawEel(pen, eel(1), smoothTrack(HEART.map(([x, y]): Dot => [-x, y])), { plan: plan(1), back: 1, mood: 'smile' });
    for (const [x, y, r] of [[0, 0.12, 0.11], [0.3, 0.0, 0.06], [-0.3, -0.02, 0.06]]) pen.form(river.red, heart(x, y, r), 0.02);
    if (life > 0.2) guest(pen, party, 0, 1.14, 0.62, 0.56, CLAP);
    if (life > 0.5) reeds(pen, river, -1.14, 0.78, 5, 0.03);
  },
  (pen, party) => {
    // Tied, and proud of it
    const { river, eel, plan, life } = party;
    const knot = smoothTrack([[-0.92, -0.62], [-0.55, -0.5], [-0.1, -0.12], [0.42, 0.34], [0.84, 0.22], [0.78, -0.34], [0.34, -0.62], [-0.16, -0.56], [-0.66, -0.16], [-0.72, 0.3], [-0.32, 0.46], [0.12, 0.06], [0.56, -0.12], [1.06, 0.1], [1.16, 0.46]]);
    drawEel(pen, eel(0), knot, { plan: plan(0), back: -1, mood: 'proud', parts: [[0, 0.14], [0.34, 0.5], [0.14, 0.34], [0.72, 1], [0.5, 0.72]] });
    // The first prize
    pen.facet(river.red, [-0.66, -0.36], [-0.5, -0.36], [-0.5, -0.1], [-0.58, -0.17], [-0.66, -0.1]);
    pen.ball(river.gold, -0.58, -0.4, 0.13, 0.13, 0, 0.026);
    pen.facet(river.look.pale, ...starDots(-0.58, -0.4, 0.08));
    if (life > 0.3) guest(pen, party, 1, -1.12, 0.72, 0.54, CHEER);
    if (life > 0.6) flag(pen, 1.3, -0.2, river.paint[2], river.wood, -1);
  },
  (pen, party) => {
    // It bites! It is the own scarf
    const { river, life } = party;
    const loop: Dot[] = [[-0.36, -0.42], [-0.86, -0.28], [-1.12, 0.12], [-0.82, 0.56], [-0.2, 0.68], [0.42, 0.62], [0.9, 0.36], [0.96, -0.2], [0.62, -0.62], [0.24, -0.56]];
    const wool = (points: readonly Dot[]) => {
      pen.limb(river.red, points, [0.075, 0.075], 0.03);
      const track = smoothTrack(points, 0.09);
      track.spots.forEach(([x, y], i) => i % 2 && pen.line(river.look.pale, 0.04, [x - track.sides[i][0] * 0.05, y - track.sides[i][1] * 0.05], [x + track.sides[i][0] * 0.05, y + track.sides[i][1] * 0.05]));
    };
    wool(loop.slice(1));
    pen.at(0.14, 0.12, 0.98, (p) => drawPerson(p, party.wear(), { hip: [0.12, -0.42], neck: [0.06, -0.74], hands: [[-0.46, -0.52], [-0.36, -0.62]], feet: [[-0.12, 0], [0.24, 0]], face: -1, mood: 'open', nod: 0.06 }));
    wool([[0.12, -0.575], [0.2, -0.55], [0.29, -0.57]]);
    wool(loop.slice(0, 2));
    boat(pen, river, 0.06, 0.2, 0.74, river.paint[0]);
    if (life > 0.4) drawEel(pen, party.eel(2), smoothTrack([[-1.0, 0.72], [-0.6, 0.86], [-0.1, 0.84], [0.3, 0.92]]), { plan: party.plan(2), back: -1, mood: 'smile', half: 0.09 });
    if (life > 0.2) guest(pen, party, 3, 1.2, 0.76, 0.46, POINT);
  },
  (pen, party) => {
    // A great curl, and a very short one that may join
    const { river, eel, plan, life } = party;
    drawEel(pen, eel(0), trackOf(spiral(-0.42, 0.02, 0.1, 0.8, 2.05, -0.5, 1), 0.05), { plan: plan(0), back: -1, mood: 'smile' });
    drawEel(pen, eel(1), smoothTrack([[0.72, 0.28], [0.94, 0.38], [1.2, 0.3]]), { plan: plan(1), back: -1, mood: 'open' });
    pen.poly(river.paint[2], [[0.66, 0.12], [0.82, 0.14], [0.78, -0.12]], 0.022);
    pen.disc(river.gold, 0.785, -0.13, 0.036);
    if (life > 0.4) guest(pen, party, 2, 0.98, -0.18, 0.46, CLAP);
    if (life > 0.7) lily(pen, river, 0.72, 0.8, 0.2, true);
  },
  (pen, party) => {
    // Two wound into one another, on the way to a record
    const { river, eel, plan, life } = party;
    for (const k of [0, 1]) drawEel(pen, eel(k), trackOf(spiral(0, 0.03, 0.14, 0.84, 1.04, k * Math.PI - 0.2, -1), 0.05), { plan: plan(k), back: 1, mood: k ? 'shut' : 'smile' });
    if (life > 0.3) guest(pen, party, 1, 1.18, 0.78, 0.54, POINT);
    if (life > 0.5) reeds(pen, river, -1.2, 0.74, 5, -0.02);
    if (life > 0.7) flag(pen, 1.22, -0.3, river.paint[3], river.wood);
  },
  (pen, party) => {
    // Visitors with a lamp, in a boat that is too small
    const { river, life, coat } = party;
    if (life > 0.1) {
      pen.at(-0.32, 0.18, 0.86, (p) => drawBeast(p, coat(0), { ...CHEER }, { top: river.paint[2], cloth: 0 }));
      pen.at(0.3, 0.18, 0.8, (p) => drawBeast(p, coat(2), { ...POINT, turn: 0.2 }, { scarf: river.paint[3] }));
    }
    pen.line(river.wood, 0.035, [0.68, 0.06], [0.74, -0.7], [0.92, -0.72]);
    pen.line(river.look.ink, 0.016, [0.9, -0.7], [0.9, -0.6]);
    pen.ball(river.gold, 0.9, -0.48, 0.12, 0.14, 0, 0.024);
    for (const y of [-0.55, -0.42]) pen.line(deep(river.look, river.gold, 0.4), 0.016, [0.8, y], [1.0, y]);
    boat(pen, river, 0.02, 0.2, 0.86, river.paint[1]);
    drawEel(pen, party.eel(1), smoothTrack([[-1.06, 0.38], [-1.18, 0.62], [-0.8, 0.78], [-0.3, 0.68], [0.2, 0.62], [0.7, 0.78], [1.1, 0.6]]), { plan: party.plan(1), back: -1, mood: 'open' });
    if (life > 0.6) reeds(pen, river, 1.24, 0.3, 3);
  },
  (pen, party) => {
    // The eight
    const { river, eel, plan, life } = party;
    const eight = smoothTrack([[0.02, -0.72], [-0.32, -0.62], [-0.84, -0.4], [-0.98, 0.06], [-0.66, 0.42], [-0.24, 0.3], [0.2, -0.12], [0.6, -0.4], [0.98, -0.1], [0.86, 0.34], [0.44, 0.44], [0.06, 0.12], [-0.28, -0.18], [-0.5, -0.06]]);
    drawEel(pen, eel(0), eight, { plan: plan(0), back: 1, mood: 'proud', parts: [[0, 0.62], [0.62, 1]] });
    if (life > 0.3) guest(pen, party, 3, 0.66, 0.92, 0.5, CLAP);
    if (life > 0.5) guest(pen, party, 0, -1.2, 0.86, 0.46, CHEER);
    if (life > 0.7) reeds(pen, river, 1.26, 0.6, 3, 0.02);
  },
];
const GUESTS: readonly Kind[] = ['frog', 'otter', 'duck', 'cat', 'beaver', 'rabbit', 'penguin', 'pig'];

// scheme-mode: semantic — the river stays blue or green, reeds are green, and the eels take all bright colours
export const eelRiverCurls: PatternGenerator = {
  name: 'eel-river-curls',
  displayName: 'Eel River Curls',
  description:
    'The eels have a festival of curls, and the whole river flows with them. One is tied and proud of it, two draw a heart and pretend it was the current, a very short one is allowed to join, and a fisherman pulls with all his strength at his own scarf.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const eelSize = getParam(options, paramDefs, 'eelSize');
    const eelPlans = getParam(options, paramDefs, 'eelPlans');
    const riverLife = getParam(options, paramDefs, 'riverLife');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.186, 30) * eelSize;
    const [slideX, slideY, order] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const lanes = forkPlaces(rand);
    const sceneDeck = deckOf(rand, SCENES.length);
    const planDeck = deckOf(rand, 12);
    const skinDeck = deckOf(rand, 9);

    const few = fewHues(look);
    const tone = (hue: number, level: number, plain: number) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
    const water = night ? deep(look, tone(200, 0.3, 0.2), 0.45) : tone(195, 0.72, 0.72);
    const river: River = {
      look,
      water,
      pool: night ? lerpColor(water, tone(200, 0.4, 0.3), 0.4) : lerpColor(water, pale, 0.3),
      glint: night ? lerpColor(water, pale, 0.42) : lerpColor(water, pale, 0.85),
      reed: tone(120, 0.4, 0.3),
      leaf: distinct(water, [tone(130, 0.52, 0.46), tone(130, 0.35, 0.28)], 40),
      cattail: tone(24, 0.36, 0.2),
      wood: tone(28, 0.42, 0.34),
      red: tone(6, 0.5, 0.3),
      gold: tone(46, 0.82, 0.92),
      paint: [tone(6, 0.5, 0.36), tone(340, 0.66, 0.6), tone(46, 0.8, 0.86), tone(300, 0.42, 0.24)],
    };
    type Hue = readonly [hue: number, level: number, plain: number];
    const skins = ([
      [[6, 0.52, 0.34], [48, 0.86, 0.9]], [[48, 0.8, 0.86], [215, 0.3, 0.12]], [[215, 0.32, 0.12], [48, 0.84, 0.9]], [[160, 0.44, 0.24], [60, 0.9, 0.96]], [[340, 0.7, 0.64], [340, 0.4, 0.22]],
      [[300, 0.42, 0.2], [345, 0.8, 0.8]], [[26, 0.6, 0.5], [18, 0.3, 0.14]], [[60, 0.94, 0.97], [6, 0.5, 0.3]], [[24, 0.34, 0.16], [40, 0.8, 0.7]],
    ] as readonly (readonly [Hue, Hue])[]).map(([body, mark], k): Eel => {
      const base = distinct(water, [k === 7 ? pale : tone(...body), k === 7 ? pale : light(look, tone(...body), 0.3), deep(look, tone(...body), 0.35)], 55);
      const line = distinct(base, [toned(look, ink, 0.04), pale], 95);
      return { base, mark: distinct(base, [k === 3 ? pale : tone(...mark), ink, pale], 80), belly: k === 7 ? tone(345, 0.8, 0.8) : light(look, base, 0.68), fin: distinct(base, [river.gold, river.red, tone(160, 0.5, 0.4), pale], 80), line };
    });
    const suits = [river.gold, tone(160, 0.46, 0.24), tone(215, 0.36, 0.14)];

    ctx.fillStyle = river.pool;
    ctx.fillRect(0, 0, options.width, options.height);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.03);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    const drift = order * 20;
    const wave = (x: number) => current(x + drift);
    const start = Math.floor(order * 84);
    const grid = 0.22;
    const xs = Array.from({ length: Math.ceil((hx * 2 + 1) / grid) + 1 }, (_, i) => -hx - 0.5 + i * grid);
    for (const row of repeats(offY, HIGH, hy, HIGH * 1.2)) {
      const y0 = offY + row * HIGH;
      // The current, a deeper band with light lines
      const [top, low] = [y0 - (LANES / 2) * LANE - 0.09, y0 + (LANES / 2) * LANE + 0.09];
      pen.form(river.water, (c) => {
        for (const x of xs) c.lineTo(x, top + wave(x));
        for (const x of [...xs].reverse()) c.lineTo(x, low + wave(x));
        c.closePath();
      }, 0);
      pen.stroke(river.glint, 0.035, (c) => {
        for (const y of [top - 0.1, low + 0.1]) xs.forEach((x, i) => (i ? c.lineTo(x, y + wave(x)) : c.moveTo(x, y + wave(x))));
      });
      for (let lane = 0; lane < LANES; lane++) {
        const long = 3.3;
        const from = (lane * 1.37 + row * 0.83) % long;
        for (const k of repeats(from + offX, long, hx, long)) {
          const own = rolls(lanes(row * 5 + lane, k), 6);
          const [x0, x1] = [from + offX + k * long, from + offX + (k + 1) * long - 0.2 - own[0] * 0.16];
          const y = y0 + (lane - (LANES - 1) / 2) * LANE;
          if (!see(x0 + long / 2, y, long / 2 + 0.6)) continue;
          const left = wrap(lane + row, 2) === 0;
          const count = Math.ceil((x1 - x0) / 0.14);
          const points = Array.from({ length: count + 1 }, (_, i): Dot => {
            const x = left ? mix(x0, x1, i / count) : mix(x1, x0, i / count);
            return [x, y + wave(x)];
          });
          const n = k * 2 + lane * 4 + row * 5 + start;
          drawEel(pen, skins[dealt(skinDeck, n)], trackOf(points, 0.07), { plan: own[1] < eelPlans ? dealt(planDeck, n + k) : 3, back: left ? 1 : -1, mood: own[2] < 0.5 ? 'smile' : own[2] < 0.7 ? 'shut' : own[2] < 0.86 ? 'open' : 'proud' });
        }
      }
    }
    for (const row of repeats(offY, HIGH, hy, HIGH * 1.2)) for (const col of repeats(offX, WIDE, hx, WIDE)) {
      const x = offX + (col + wrap(row, 2) / 2) * WIDE;
      const y = offY + (row + 0.5) * HIGH + wave(x);
      if (!see(x, y, 1.5)) continue;
      const own = rolls(place(row, col), 8);
      const n = col + row * 3 + start;
      const party: Party = {
        river,
        own,
        life: riverLife * (0.75 + own[0] * 0.25),
        eel: (k) => skins[dealt(skinDeck, n * 2 + k + 3)],
        plan: (k) => (own[1 + k] < eelPlans ? dealt(planDeck, n * 5 + k * 3 + 1) : 3),
        coat: (k) => coatOf(look, GUESTS[(Math.floor(own[5] * 8) + k * 3) % 8], river.pool),
        wear: () => {
          let state = Math.floor(own[6] * 233280);
          const wear = wearOf(look, () => (state = (state * 9301 + 49297) % 233280) / 233280, river.pool, suits);
          return { ...wear, legs: 'trousers', hat: 'straw', hatColor: river.gold, sleeve: 0.95 };
        },
      };
      pen.at(x, y, 1, (p) => SCENES[dealt(sceneDeck, n)](p, party), Math.cos((x + drift) * 1.3) * 0.12);
    }
    ctx.restore();
  },
};
