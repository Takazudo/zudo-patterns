import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'capybaraSize', label: 'Capybara Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'steam', label: 'Steam', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'friends', label: 'Friends', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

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

/** The palette's colour closest to a hue, with one brightness for light palettes and one for dark ones */
const toner = (look: Look) => (hue: number, day: number, dark = day) => near(look, hue, look.night ? dark : day);

/** Middle of the hole in the vault */
const HOLE = -1.09;

/** The sun is the same for everybody: so far a beam moves aside for each unit it falls */
const SLOPE = 0.46;

/** Where the beam through the hole of a bay has got to at this height */
const along = (y: number) => (y - HOLE) * SLOPE;

interface Spa {
  look: Look;
  water: string;
  ripple: string;
  stones: readonly string[];
  furs: readonly string[];
  orange: string;
  leaf: string;
  towels: readonly string[];
  wood: string;
  gold: string;
  glow: string;
  steam: string;
  blush: string;
}

// ── Capybaras look to the right. The water, or the ground, is at y = 0. ─────────

type Calm = 'calm' | 'shut' | 'bliss' | 'munch';

/** Head with a square muzzle. The middle of the neck is at (0, 0). */
function capyHead(pen: Pen, spa: Spa, fur: string, mood: Calm) {
  const { look, blush } = spa;
  const { ink } = look;
  const dark = deep(look, fur, 0.32);
  pen.ball(deep(look, fur, 0.18), -0.13, -0.56, 0.09, 0.1, -0.4);
  pen.blob(fur, [[-0.34, 0.16], [-0.34, -0.26], [-0.2, -0.5], [0.08, -0.52], [0.34, -0.42], [0.62, -0.38], [0.74, -0.24], [0.74, 0.0], [0.64, 0.14], [0.36, 0.16], [0.1, 0.22]]);
  // Muzzle
  pen.blob(light(look, fur, 0.16), [[0.42, -0.36], [0.62, -0.37], [0.73, -0.24], [0.73, 0.0], [0.62, 0.13], [0.44, 0.12], [0.38, -0.1]], 0);
  pen.blob(dark, [[0.6, -0.37], [0.72, -0.28], [0.74, -0.16], [0.62, -0.17], [0.55, -0.3]], 0);
  pen.disc(ink, 0.67, -0.24, 0.022, 0.03);
  if (mood === 'munch') pen.arc(ink, 0.024, 0.58, -0.02, 0.05, 0.2, Math.PI);
  else pen.curve(ink, 0.024, [[0.73, -0.04], [0.62, 0.0], [0.5, -0.03]]);
  // Half shut
  const [ex, ey] = [0.22, -0.26];
  if (mood === 'calm' || mood === 'munch') {
    pen.form(ink, (c) => { c.moveTo(ex - 0.07, ey); c.quadraticCurveTo(ex, ey + 0.1, ex + 0.07, ey); c.closePath(); }, 0);
    pen.line(ink, 0.028, [ex - 0.085, ey - 0.004], [ex + 0.085, ey + 0.004]);
    pen.disc(look.pale, ex + 0.022, ey + 0.02, 0.012);
  } else pen.arc(ink, 0.028, ex, mood === 'bliss' ? ey + 0.03 : ey - 0.03, 0.07, mood === 'bliss' ? Math.PI + 0.2 : 0.2, mood === 'bliss' ? TAU - 0.2 : Math.PI - 0.2);
  pen.disc(withAlpha(blush, 0.5), 0.27, -0.08, 0.08, 0.05);
  // Ear in front
  pen.ball(fur, -0.02, -0.55, 0.095, 0.11, 0.25);
  pen.disc(dark, 0.0, -0.54, 0.045, 0.06);
  if (pen.pixel > 50) for (const [x, y] of [[-0.18, -0.14], [-0.08, -0.28], [-0.22, 0.02], [0.06, -0.38], [-0.02, 0.02]]) pen.line(dark, 0.018, [x, y], [x - 0.07, y + 0.05]);
}

const hairs = (pen: Pen, dark: string, spots: readonly Dot[]) => {
  if (pen.pixel > 50) for (const [x, y] of spots) pen.line(dark, 0.02, [x, y], [x - 0.09, y + 0.05]);
};

type Rest = 'swim' | 'sit' | 'lie' | 'stand' | 'float';

/** The whole animal, about 1.7 long. Gives back nothing, but the top of the head is at (0.52, -1) when it swims. */
function capy(pen: Pen, spa: Spa, fur: string, rest: Rest, mood: Calm) {
  const { look } = spa;
  const [far, dark] = [deep(look, fur, 0.18), deep(look, fur, 0.32)];
  const foot = (x: number, y: number, h: number, color: string) => {
    pen.limb(color, [[x, y - h], [x, y - 0.05]], [0.13, 0.09]);
    pen.blob(dark, [[x - 0.09, y - 0.07], [x + 0.06, y - 0.08], [x + 0.17, y - 0.01], [x - 0.08, y + 0.01]]);
  };
  if (rest === 'swim') {
    pen.blob(fur, [[-1.08, 0.12], [-1.02, -0.26], [-0.66, -0.52], [-0.1, -0.5], [0.4, -0.34], [0.56, 0.12]]);
    hairs(pen, dark, [[-0.7, -0.34], [-0.42, -0.38], [-0.82, -0.12], [-0.3, -0.18], [-0.54, -0.18]]);
    pen.at(0.44, -0.3, 0.98, (p) => capyHead(p, spa, fur, mood));
  } else if (rest === 'float') { // On the back
    pen.blob(fur, [[-0.94, 0.1], [-0.86, -0.22], [-0.4, -0.4], [0.2, -0.34], [0.5, 0.1]]);
    pen.disc(light(look, fur, 0.3), -0.26, -0.2, 0.44, 0.14);
    for (const [x, d] of [[-0.8, -0.1], [-0.58, -0.02]]) { pen.limb(fur, [[x, -0.12], [x + d, -0.42]], [0.1, 0.085]); pen.ball(dark, x + d, -0.46, 0.09, 0.07); }
    for (const x of [-0.08, 0.1]) pen.limb(fur, [[x + 0.12, -0.22], [x, -0.42], [x - 0.08, -0.36]], [0.08, 0.07, 0.05]);
    pen.at(0.5, -0.12, 0.94, (p) => capyHead(p, spa, fur, mood), -0.62);
  } else if (rest === 'sit') {
    foot(0.3, 0, 0.4, far);
    pen.blob(fur, [[-0.72, 0], [-0.8, -0.4], [-0.56, -0.84], [-0.1, -1.12], [0.24, -1.02], [0.36, -0.6], [0.26, -0.1], [0, 0]]);
    pen.blob(far, [[-0.7, 0], [-0.62, -0.36], [-0.32, -0.42], [-0.12, -0.16], [-0.1, 0.02]], 0.014);
    foot(0.16, 0.02, 0.46, fur);
    foot(-0.24, 0.02, 0.1, dark);
    hairs(pen, dark, [[-0.4, -0.7], [-0.16, -0.86], [-0.5, -0.5], [-0.14, -0.6]]);
    pen.at(0.14, -1.06, 0.98, (p) => capyHead(p, spa, fur, mood));
  } else if (rest === 'lie') {
    pen.blob(fur, [[-1.04, 0], [-1.04, -0.36], [-0.7, -0.6], [-0.1, -0.58], [0.36, -0.42], [0.5, -0.02]]);
    for (const x of [-0.7, 0.42]) pen.blob(dark, [[x - 0.12, -0.05], [x + 0.08, -0.1], [x + 0.24, -0.02], [x - 0.1, 0.02]]);
    hairs(pen, dark, [[-0.7, -0.4], [-0.42, -0.44], [-0.82, -0.2], [-0.3, -0.24]]);
    pen.at(0.44, -0.22, 0.98, (p) => capyHead(p, spa, fur, mood), 0.06);
  } else {
    for (const x of [-0.74, 0.26]) foot(x, -0.02, 0.4, far);
    pen.blob(fur, [[-1.04, -0.46], [-0.96, -0.84], [-0.5, -1.0], [0.1, -0.96], [0.42, -0.74], [0.4, -0.38], [0.0, -0.24], [-0.7, -0.24]]);
    for (const x of [-0.6, 0.12]) foot(x, 0.02, 0.4, fur);
    hairs(pen, dark, [[-0.7, -0.74], [-0.36, -0.8], [-0.82, -0.5], [-0.3, -0.52], [0, -0.66]]);
    pen.at(0.44, -0.86, 0.96, (p) => capyHead(p, spa, fur, mood));
  }
}

// ── Friends ─────────

const mandarin = (pen: Pen, { orange, leaf, look }: Spa, x: number, y: number, r: number) => {
  pen.ball(orange, x, y, r, r * 0.88);
  pen.disc(light(look, orange, 0.4), x - r * 0.36, y - r * 0.34, r * 0.18);
  pen.blob(leaf, [[x, y - r * 0.8], [x + r * 0.4, y - r * 1.4], [x + r * 1.0, y - r * 1.25], [x + r * 0.5, y - r * 0.85]], 0.012);
};
const folded = (pen: Pen, { towels, look }: Spa, x: number, y: number, k: number) => {
  const color = towels[wrap(k, towels.length)];
  pen.box(color, x - 0.19, y - 0.1, 0.38, 0.12, 0.04);
  pen.box(light(look, color, 0.35), x - 0.16, y - 0.2, 0.32, 0.11, 0.04);
};
function duck(pen: Pen, spa: Spa, x: number, y: number, s: number, asleep: boolean, k: number) {
  const { look, gold, orange } = spa;
  pen.at(x, y, s, (p) => {
    p.blob(look.pale, [[-0.4, -0.2], [-0.2, -0.24], [0.14, -0.26], [0.26, -0.06], [0.1, 0.06], [-0.2, 0.06]]);
    p.blob(lerpColor(look.pale, look.ink, 0.16), [[-0.28, -0.14], [0.0, -0.2], [0.1, -0.08], [-0.1, 0]], 0.02);
    p.ball(k % 2 ? look.pale : gold, 0.2, -0.36, 0.17);
    p.poly(orange, [[0.33, -0.4], [0.56, -0.33], [0.34, -0.28]]);
    if (asleep) p.arc(look.ink, 0.032, 0.24, -0.4, 0.045, 0.1, Math.PI - 0.1);
    else p.disc(look.ink, 0.24, -0.39, 0.03);
  }, 0, false, 0.03);
}
function bird(pen: Pen, { look, orange }: Spa, x: number, y: number, s: number, color: string) {
  pen.at(x, y, s, (p) => {
    p.poly(deep(look, color, 0.25), [[-0.16, -0.14], [-0.44, -0.2], [-0.4, -0.06]]);
    p.ball(color, 0, -0.18, 0.22, 0.19);
    p.disc(look.pale, 0.05, -0.1, 0.12, 0.08);
    p.poly(orange, [[0.2, -0.24], [0.34, -0.19], [0.2, -0.15]]);
    p.disc(look.ink, 0.09, -0.24, 0.026);
  }, 0, false, 0.035);
}
function lantern(pen: Pen, { wood, glow, look, stones }: Spa, x: number, y: number, s: number) {
  pen.at(x, y, s, (p) => {
    const stone = stones[0];
    p.disc(withAlpha(glow, 0.34), 0, -0.68, 0.5);
    p.box(stone, -0.24, -0.1, 0.48, 0.12, 0.03);
    p.box(stone, -0.09, -0.44, 0.18, 0.36, 0.02);
    p.box(stone, -0.24, -0.54, 0.48, 0.12, 0.03);
    p.box(glow, -0.18, -0.84, 0.36, 0.32, 0.02);
    for (const lx of [-0.18, 0, 0.18]) p.line(wood, 0.04, [lx, -0.84], [lx, -0.53]);
    p.poly(deep(look, stone, 0.2), [[-0.4, -0.8], [0, -1.08], [0.4, -0.8]]);
    p.ball(stone, 0, -1.1, 0.06);
  });
}

// ── Pools. The water surface is around (0, 0); `back` is behind, `front` before the animals. ─────────

interface Pool {
  spa: Spa;
  k: number;
  own: readonly number[];
  size: number;
  who: (i: number) => Wear;
  /** Is friend number i here? */
  here: (i: number) => boolean;
}

const ring = (pen: Pen, { ripple }: Spa, x: number, y: number, rx: number) => {
  for (const [f, w] of [[1, 0.035], [1.26, 0.024]] as const) pen.stroke(ripple, w, (c) => c.ellipse(x, y, rx * f, rx * f * 0.26, 0, 0, TAU));
};
/** An animal up to the back in water, with the rings it makes */
const bathe = (pen: Pen, p: Pool, x: number, y: number, s: number, mirror: boolean, rest: Rest, mood: Calm, i: number, with_?: (pen: Pen) => void) => {
  const { spa } = p;
  const fur = spa.furs[wrap(p.k + i, spa.furs.length)];
  ring(pen, spa, x - (mirror ? -0.2 : 0.2) * s, y + 0.02, 1.06 * s);
  pen.at(x, y, s * p.size, (q) => {
    q.clip((c) => c.rect(-4, -6, 8, 6.1), () => { capy(q, spa, fur, rest, mood); with_?.(q); });
    const [a, b] = rest === 'float' ? [-1.02, 0.78] : [-1.16, 0.7];
    q.form(spa.water, (c) => { c.moveTo(a, 0.02); for (let n = 0; n < 6; n++) c.quadraticCurveTo(mix(a, b, (n + 0.5) / 6), n % 2 ? -0.03 : 0.08, mix(a, b, (n + 1) / 6), 0.02); c.lineTo(b, 0.13); c.lineTo(a, 0.13); c.closePath(); }, 0);
    q.stroke(spa.ripple, 0.036, (c) => { c.moveTo(a, 0.02); for (let n = 0; n < 6; n++) c.quadraticCurveTo(mix(a, b, (n + 0.5) / 6), n % 2 ? -0.03 : 0.08, mix(a, b, (n + 1) / 6), 0.02); });
  }, 0, mirror, 0.02);
};
/** Somebody else, cut off by the water */
const dip = (pen: Pen, p: Pool, x: number, y: number, w: number, draw: (pen: Pen) => void, mirror = false) => {
  ring(pen, p.spa, x, y, w);
  pen.at(x, y, 1, (q) => {
    q.clip((c) => c.rect(-4, -6, 8, 6.02), () => draw(q));
    q.curve(p.spa.ripple, 0.034, [[-w * 0.9, 0.0], [-w * 0.3, 0.05], [w * 0.3, 0], [w * 0.9, 0.03]]);
  }, 0, mirror, 0.018);
};
const beast = (pen: Pen, { spa }: Pool, species: Species, face: -1 | 0 | 1, mood: Mood, hands: readonly [Dot, Dot], roll = 0.3) => bear(pen, coatOf(spa.look, species, roll), { hands, feet: [[-0.1, 0], [0.1, 0]], face, mood, head: [face * 0.05, -0.5], sunk: false }, true);

const POOLS: readonly ((pen: Pen, p: Pool) => void)[] = [
  // A duck sleeps on one
  (pen, p) => {
    const { spa, k, here } = p;
    if (here(1)) dip(pen, p, 1.16, -0.34, 0.3, (q) => q.at(0, 0.36, 0.94, (r) => beast(r, p, 'frog', 0, 'shut', [[-0.26, -0.2], [0.26, -0.2]])));
    bathe(pen, p, -0.12, 0.26, 1.06, false, 'swim', 'shut', 0, (q) => { if (here(0)) duck(q, spa, -0.46, -0.52, 0.86, true, k); mandarin(q, spa, 0.44, -0.94, 0.12); });
  },
  // A monkey washes another one
  (pen, p) => {
    const { spa, here } = p;
    bathe(pen, p, -0.06, 0.1, 1.02, false, 'swim', 'bliss', 1, (q) => {
      if (here(0)) q.at(-0.62, -0.42, 1.0, (r) => {
        bear(r, coatOf(spa.look, 'monkey', 0.4), { hands: [[0.3, -0.26], [0.34, -0.38]], feet: [[0.22, 0], [0.1, 0.02]], face: 1, mood: 'smile' }, true);
      });
      for (const [x, y, r] of [[-0.2, -0.6, 0.12], [-0.04, -0.7, 0.14], [0.12, -0.62, 0.1], [-0.12, -0.78, 0.09]]) q.ball(spa.look.pale, x, y, r, undefined, 0, 0.014);
    });
    if (here(1)) dip(pen, p, 1.2, 0.34, 0.26, (q) => q.at(0, 0.3, 0.8, (r) => beast(r, p, 'rabbit', -1, 'shut', [[-0.2, -0.24], [0.2, -0.2]])));
    folded(pen, spa, -1.44, -0.44, p.k);
  },
  // An orange rides on each head
  (pen, p) => {
    const { spa } = p;
    bathe(pen, p, 0.56, -0.18, 0.74, true, 'swim', 'calm', 0, (q) => { for (const [i, y] of [-0.94, -1.17, -1.38].entries()) mandarin(q, spa, 0.42 + (i % 2) * 0.03, y, 0.13 - i * 0.012); });
    bathe(pen, p, -0.42, 0.36, 0.88, false, 'swim', 'shut', 1, (q) => mandarin(q, spa, 0.42, -0.95, 0.16));
    for (const [x, y] of [[1.16, 0.36], [-1.1, -0.3], [0.7, 0.52]]) { ring(pen, spa, x, y, 0.15); mandarin(pen, spa, x, y - 0.04, 0.11); }
  },
  // Came for one hour and stays
  (pen, p) => {
    const { spa, k, here, who } = p;
    const { look } = spa;
    bathe(pen, p, -0.52, 0.2, 0.96, false, 'swim', 'calm', 2, (q) => folded(q, spa, 0.4, -0.8, k));
    if (here(0)) {
      const suit = lerpColor(look.ink, look.single ? look.brights[0] : near(look, 215, 0.4), 0.4);
      const wear: Wear = { ...who(0), top: suit, trim: look.pale, cloth: 0, legs: 'trousers', low: suit, sleeve: 0.95, hat: 'none', style: 0 };
      dip(pen, p, 0.92, 0.28, 0.36, (q) => q.at(0, 0.44, 1.2, (r) => drawPerson(r, wear, posed('stand', { face: 0, mood: 'shut', hands: [[-0.24, -0.36], [0.24, -0.36]] }), {
        chest: (h) => { h.poly(look.pale, [[-0.05, -0.02], [0.05, -0.02], [0, 0.14]], 0.008); h.poly(spa.towels[wrap(k, spa.towels.length)], [[-0.016, 0], [0.016, 0], [0.024, 0.13], [0, 0.17], [-0.024, 0.13]], 0.006); },
        head: (h) => { folded(h, spa, 0, -0.86, k + 1); },
      })));
      // The bag floats
      pen.box(spa.wood, 1.32, 0.3, 0.3, 0.2, 0.03);
      pen.stroke(look.ink, 0.024, (c) => c.arc(1.47, 0.3, 0.06, Math.PI, TAU));
      ring(pen, spa, 1.47, 0.52, 0.2);
    }
  },
  // Floats on the back, with a row of birds
  (pen, p) => {
    const { spa, k, here } = p;
    bathe(pen, p, 0.1, 0.16, 1.12, false, 'float', 'bliss', 3, (q) => { for (let i = 0; i < 3; i++) if (here(i)) bird(q, spa, -0.44 + i * 0.22, -0.38 + Math.abs(i - 1) * 0.02, 0.44, spa.towels[wrap(k + i, spa.towels.length)]); });
    if (here(3)) dip(pen, p, -1.18, -0.28, 0.26, (q) => q.at(0, 0.32, 0.86, (r) => beast(r, p, 'cat', 1, 'shut', [[-0.2, -0.22], [0.2, -0.22]], 0.6)));
  },
  // Family: nobody says a word
  (pen, p) => {
    const { spa } = p;
    bathe(pen, p, 0.7, -0.24, 0.66, true, 'swim', 'shut', 1, (q) => folded(q, spa, 0.42, -0.8, p.k));
    bathe(pen, p, -0.2, 0.1, 0.92, false, 'swim', 'calm', 0, (q) => q.at(-0.5, -0.46, 0.44, (r) => capy(r, spa, spa.furs[wrap(p.k + 2, spa.furs.length)], 'lie', 'shut'), 0, false, 0.034));
    bathe(pen, p, 0.98, 0.42, 0.42, true, 'swim', 'bliss', 3);
    bathe(pen, p, -1.0, 0.46, 0.38, false, 'swim', 'calm', 2);
  },
  // Under the warm fall
  (pen, p) => {
    const { spa, here } = p;
    const { look, wood } = spa;
    bathe(pen, p, 0.26, 0.24, 1.02, false, 'swim', 'bliss', 4);
    pen.limb(wood, [[-1.6, -1.36], [-0.1, -1.16]], [0.12, 0.11]);
    pen.disc(look.ink, -0.06, -1.15, 0.05, 0.085);
    const fall = light(look, spa.water, 0.5);
    pen.form(fall, (c) => { c.moveTo(-0.1, -1.2); c.quadraticCurveTo(0.24, -1.14, 0.22, -0.4); c.lineTo(-0.1, -0.32); c.quadraticCurveTo(-0.02, -0.9, -0.12, -1.02); c.closePath(); });
    pen.curve(look.pale, 0.03, [[0.0, -1.1], [0.12, -0.9], [0.1, -0.46]]);
    for (const [x, y, r] of [[-0.2, -0.36, 0.08], [0.0, -0.32, 0.1], [0.2, -0.36, 0.09], [0.36, -0.42, 0.06]]) pen.ball(look.pale, x, y, r, undefined, 0, 0.012);
    if (here(0)) dip(pen, p, -1.14, 0.26, 0.28, (q) => q.at(0, 0.34, 0.9, (r) => { beast(r, p, 'badger', 1, 'shut', [[-0.2, -0.24], [0.2, -0.22]]); folded(r, spa, 0.02, -0.7, p.k + 1); }));
  },
  // Eats melon and thinks of nothing
  (pen, p) => {
    const { spa, here } = p;
    const { look, leaf } = spa;
    const flesh = look.single ? toned(look, look.brights[0], 0.5) : near(look, 0, 0.6);
    const melon = (q: Pen, x: number, y: number, s: number) => q.at(x, y, s, (r) => {
      r.form(leaf, (c) => { c.arc(0, 0, 0.3, 0, Math.PI); c.closePath(); });
      r.form(flesh, (c) => { c.arc(0, 0, 0.24, 0, Math.PI); c.closePath(); }, 0);
      for (const sx of [-0.12, 0, 0.12]) r.disc(look.ink, sx, 0.09, 0.02, 0.03);
    }, -0.2);
    bathe(pen, p, -0.3, 0.24, 1.0, false, 'swim', 'munch', 5, (q) => { q.limb(deep(look, spa.furs[wrap(p.k + 5, spa.furs.length)], 0.16), [[0.36, 0.1], [0.7, -0.02]], [0.1, 0.08]); melon(q, 0.98, -0.14, 0.9); if (here(1)) bird(q, spa, -0.4, -0.5, 0.56, spa.towels[wrap(p.k, spa.towels.length)]); });
    if (here(0)) dip(pen, p, 1.22, 0.04, 0.26, (q) => q.at(0, 0.32, 0.88, (r) => { beast(r, p, 'monkey', -1, 'open', [[-0.24, -0.34], [-0.28, -0.4]]); melon(r, -0.36, -0.42, 0.6); }));
  },
];

const steamCloud = (pen: Pen, color: string, x: number, y: number, w: number, k: number) => {
  pen.form(color, (c) => {
    const r = w * 0.13;
    for (const [dx, dy, s] of [[-0.3, 0, 1], [0, -0.05, 1.3], [0.3, 0.01, 0.9]]) { c.moveTo(x + dx * w + r * s, y + dy * w); c.arc(x + dx * w, y + dy * w, r * s, 0, TAU); }
    c.rect(x - w * 0.32, y + r * 0.1, w * 0.62, r * 0.86);
    c.moveTo(x + w * (0.2 + (k % 2) * 0.1), y + r * 2.2);
    c.roundRect(x - w * 0.5 + (k % 3) * w * 0.1, y + r * 1.4, w * 0.76, r * 0.8, r * 0.4);
  }, 0);
};

// scheme-mode: semantic — fur takes the browns, pools the blue or green, towels and fruit the bright colours
export const capybaraSpaFriends: PatternGenerator = {
  name: 'capybara-spa-friends',
  displayName: 'Capybara Spa Friends',
  description:
    'Capybaras in the warm spring let all things happen: a duck sleeps on one, a monkey washes another, an orange rides on a head, a businessman came for one hour and stays, and nobody says a word until evening.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const capybaraSize = getParam(options, paramDefs, 'capybaraSize');
    const steam = getParam(options, paramDefs, 'steam');
    const friends = getParam(options, paramDefs, 'friends');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.205, 36);
    const [slideX, slideY, firstPool, firstFur] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.02);
    const tone = toner(look);
    const solo = (level: number) => toned(look, brights[0], level);

    const water = single ? solo(night ? 0.24 : 0.8) : tone(185, 0.68, 0.42);
    const stone = single ? solo(night ? 0.4 : 0.68) : lerpColor(lerpColor(ink, pale, night ? 0.42 : 0.66), near(look, 250, 0.6), 0.2);
    const ground = single ? solo(night ? 0.14 : 0.93) : night ? tone(145, 0.7, 0.25) : lerpColor(tone(110, 0.8, 0.3), pale, 0.25);
    const spa: Spa = {
      look,
      water,
      ripple: light(look, water, night ? 0.44 : 0.6),
      stones: [stone, light(look, stone, 0.22), deep(look, stone, 0.14)],
      furs: single ? (night ? [0.72, 0.62, 0.8, 0.66] : [0.46, 0.38, 0.55, 0.42]).map(solo) : [[0.36, 0.1], [0.52, 0.26], [0.62, 0], [0.24, 0.16]].map(([t, dark]) => lerpColor(lerpColor(near(look, 16, 0.5), near(look, 42, 0.62), t), ink, dark + 0.06)),
      orange: single ? solo(night ? 0.84 : 0.7) : near(look, 30, 0.7),
      leaf: single ? solo(0.36) : near(look, 130, 0.46),
      towels: single ? [0.86, 0.4, 0.72].map(solo) : [near(look, 5, 0.6), near(look, 210, 0.58), near(look, 48, 0.8), near(look, 330, 0.7)],
      wood: single ? solo(0.34) : lerpColor(near(look, 60, 0.6), near(look, 28, 0.5), 0.5),
      gold: single ? solo(0.82) : near(look, 46, 0.78),
      glow: single ? solo(0.93) : near(look, 50, 0.86),
      steam: withAlpha(pale, night ? 0.3 : 0.62),
      blush: single ? solo(0.7) : near(look, 0, 0.62),
    };
    const [wide, high] = [4.86, 2.16];
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * high + 0.3];
    pen.flat(ground, -halfX, -halfY, halfX * 2, halfY * 2);
    const [r0, r1] = [Math.floor((-halfY - offY) / high) - 1, Math.ceil((halfY - offY + 1.6) / high)];
    const cells: { x: number; y: number; own: number[]; k: number; col: number; row: number }[] = [];
    for (let row = r0; row <= r1; row++) {
      const shift = offX + wrap(row, 2) * wide * 0.5;
      const [c0, c1] = span(halfX, shift, wide);
      for (let col = c0; col <= c1; col++) {
        const x = shift + col * wide;
        if (x > -halfX - 2.6 && x < halfX + 2.6) cells.push({ x, y: offY + row * high, own: rolls(cellAt(col, row), 12), k: col + row * 3, col, row });
      }
    }
    // Ground with moss and stepping stones
    const moss = [light(look, ground, night ? 0.1 : 0.24), deep(look, ground, night ? 0.16 : 0.08)];
    for (const { x, y, own } of cells) {
      pen.disc(moss[0], x + wide * 0.5, y + own[0] * 0.3, 1.1, 0.5);
      pen.disc(moss[1], x + wide * 0.4, y - 0.7 + own[1] * 0.3, 0.7, 0.26);
    }
    for (const { x, y, own, k, col, row } of cells) {
      const size = 0.4 + capybaraSize * 0.6;
      const pool: Pool = { spa, k: k + Math.floor(firstFur * 12), own, size: capybaraSize, who: (i) => wearOf(look, wearAt(col * 5 + i, row), water, spa.towels), here: (i) => wrap(own[2] + i * 0.39, 1) < friends };
      const [rx, ry] = [1.8, 0.8];
      // Behind the pool, on the rim of the next one
      const px = x + wide * 0.5;
      const pose = wrap(col + row * 2, 6);
      const fur = spa.furs[wrap(pool.k + 3, spa.furs.length)];
      const s = 0.72 * size;
      if (pose === 0) pen.at(px, y + 0.34, s, (p) => { capy(p, spa, fur, 'sit', 'shut'); folded(p, spa, 0.14, -1.6, k); }, 0, own[4] < 0.5, 0.026);
      else if (pose === 1) lantern(pen, spa, px, y + 0.36, 1.0);
      else if (pose === 2) pen.at(px - 0.06, y + 0.3, s, (p) => { capy(p, spa, fur, 'lie', 'bliss'); if (pool.here(4)) bird(p, spa, -0.5, -0.58, 0.6, spa.towels[wrap(k + 1, spa.towels.length)]); }, 0, own[4] < 0.5, 0.026);
      else if (pose === 3) pen.at(px, y + 0.36, s, (p) => { capy(p, spa, fur, 'stand', 'calm'); if (pool.here(5)) { p.at(-0.42, -0.96, 0.9, (q) => bear(q, coatOf(look, 'penguin', 0.3), { hands: [[-0.3, -0.24], [0.3, -0.24]], feet: [[-0.2, 0], [0.2, 0]], face: 0, mood: 'smile' }, true)); } }, 0, own[4] < 0.5, 0.026);
      else if (pose === 4 && pool.here(6)) {
        const wear = { ...pool.who(2), legs: 'robe' as const, cloth: 1 + (k & 3) };
        pen.at(px, y + 0.36, 1.12, (p) => drawPerson(p, wear, posed('hold', { mood: 'shut' }), { held: [null, (h) => { folded(h, spa, 0.08, -0.02, k); mandarin(h, spa, 0.08, -0.26, 0.06); }], head: (h) => folded(h, spa, 0, -0.82, k + 1) }), 0, own[4] < 0.5, 0.017);
      } else {
        const tub = spa.wood;
        pen.poly(tub, [[px - 0.36, y - 0.06], [px + 0.36, y - 0.06], [px + 0.28, y + 0.36], [px - 0.28, y + 0.36]]);
        for (const ty of [0.04, 0.24]) pen.line(deep(look, tub, 0.4), 0.034, [px - 0.32, y + ty], [px + 0.32, y + ty]);
        for (const [dx, dy] of [[-0.2, -0.1], [0.02, -0.12], [0.22, -0.1], [-0.08, -0.26], [0.13, -0.27]]) mandarin(pen, spa, px + dx, y + dy, 0.12);
      }
      // Rocks at the back, water, animals, rocks in front
      const rocks = 21;
      const rock = (i: number) => {
        const a = (i / rocks) * TAU + own[5];
        const [cx, cy] = [x + Math.cos(a) * rx, y + Math.sin(a) * ry];
        const w = 0.215 + wrap(own[6] * 5 + i * 0.37, 1) * 0.12;
        const h = w * (0.62 + wrap(own[7] * 3 + i * 0.23, 1) * 0.24);
        const color = spa.stones[wrap(i * 2 + k, 3)];
        pen.blob(color, [[cx - w, cy + h * 0.5], [cx - w * 0.8, cy - h * 0.5], [cx - w * 0.1, cy - h * 0.95], [cx + w * 0.75, cy - h * 0.55], [cx + w, cy + h * 0.45], [cx, cy + h * 0.75]]);
        pen.disc(light(look, color, 0.3), cx - w * 0.2, cy - h * 0.5, w * 0.36, h * 0.18);
      };
      const order = Array.from({ length: rocks }, (_, i) => i).sort((a, b) => Math.sin((a / rocks) * TAU + own[5]) - Math.sin((b / rocks) * TAU + own[5]));
      pen.ball(water, x, y, rx, ry);
      pen.stroke(deep(look, water, 0.16), 0.1, (c) => c.ellipse(x, y, rx * 0.93, ry * 0.9, 0, 0, TAU));
      for (const i of order) if (Math.sin((i / rocks) * TAU + own[5]) < 0.12) rock(i);
      for (const [i, [dx, dy]] of ([[-1.3, -0.9], [1.24, -0.84], [0.1, -1.26]] as const).entries()) if (wrap(own[9] + i * 0.31, 1) < steam) steamCloud(pen, spa.steam, x + dx + (own[10] - 0.5) * 0.4, y + dy - 0.16, 0.9 + own[11] * 0.3, k + i);
      const kind = wrap(k * 3 + Math.floor(firstPool * POOLS.length), POOLS.length);
      pen.at(x, y, 1, (p) => POOLS[kind](p, pool), 0, own[8] < 0.4);
      for (const i of order) if (Math.sin((i / rocks) * TAU + own[5]) >= 0.12) rock(i);
    }
    ctx.restore();
  },
};
