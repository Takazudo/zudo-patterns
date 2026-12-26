import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'towerSize', label: 'Tower Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stripes', label: 'Stripes', min: 0.6, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'coast', label: 'Coast Life', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

type Area = readonly [number, number, number, number];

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

// ── Ornament ─────────

type Print = 'plain' | 'stripes' | 'bars' | 'checks' | 'dots' | 'zigzag' | 'diamonds' | 'waves' | 'scales' | 'stars' | 'flowers' | 'tartan' | 'crosses' | 'rings';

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

interface Town {
  look: Look;
  line: string;
  walls: readonly string[];
  roofs: readonly string[];
  cloths: readonly string[];
  water: string;
  deepWater: string;
  shine: string;
  stone: string;
  glow: string;
  wood: string;
}

function hull(pen: Pen, town: Town, cloth: string, trim: string, print: Print) {
  const { look, line } = town;
  const dark = lerpColor(line, cloth, 0.12);
  const trace = (c: Ctx) => {
    c.moveTo(-0.52, -0.25);
    c.quadraticCurveTo(-0.44, -0.07, -0.26, -0.07);
    c.lineTo(0.28, -0.07);
    c.quadraticCurveTo(0.46, -0.08, 0.54, -0.3);
    c.quadraticCurveTo(0.56, 0.02, 0.3, 0.04);
    c.lineTo(-0.28, 0.04);
    c.quadraticCurveTo(-0.5, 0.02, -0.52, -0.25);
  };
  pen.form(dark, trace, 0.014, look.pale);
  pen.line(near(look, 44, 0.74), 0.014, [-0.36, -0.03], [0.38, -0.03]);
  // Comb at the bow
  pen.curve(near(look, 44, 0.8), 0.024, [[0.53, -0.26], [0.57, -0.36], [0.51, -0.42]]);
  for (const k of [0, 1, 2]) pen.line(near(look, 44, 0.8), 0.016, [0.54, -0.2 - k * 0.045], [0.6, -0.2 - k * 0.045]);
  // Cloth over the side
  const side = (c: Ctx) => {
    c.moveTo(-0.18, -0.085);
    c.lineTo(0.2, -0.085);
    c.lineTo(0.18, 0.02);
    for (let i = 0; i < 6; i++) c.quadraticCurveTo(0.15 - i * 0.057, 0.055, 0.12 - i * 0.057, 0.02);
    c.closePath();
  };
  printed(pen, cloth, side, [-0.2, -0.09, 0.22, 0.05], print, trim, 0.075);
}

/** The palette's colour closest to a hue, with one brightness for light palettes and one for dark ones */
const toner = (look: Look) => (hue: number, day: number, dark = day) => near(look, hue, look.night ? dark : day);

/** Dots of an even size along a line */
function dotted(pen: Pen, color: string, points: readonly Dot[], size: number, gap: number) {
  const spots = sampleLimb(points, [0], 14);
  let left = 0;
  pen.ctx.fillStyle = color;
  pen.ctx.beginPath();
  for (let i = 1; i < spots.length; i++) {
    const [a, b] = [spots[i - 1], spots[i]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (; left < long; left += gap) {
      const [x, y] = [mix(a[0], b[0], left / long), mix(a[1], b[1], left / long)];
      pen.ctx.moveTo(x + size, y);
      pen.ctx.arc(x, y, size, 0, TAU);
    }
    left -= long;
  }
  pen.ctx.fill();
}

/** Clothes on an animal: the paws take the colour of the fur */
function dressBeast(look: Look, wear: Wear, coat: Coat): Wear {
  const top = distinct(coat.base, [wear.top, wear.trim, ...look.brights, look.pale, look.ink], 70);
  return { ...wear, beast: coat, skin: coat.base, top, trim: distinct(top, [wear.trim, look.pale, look.ink], 80), shoe: deep(look, coat.base, 0.35), hat: 'none' };
}

/** Speed or wonder strokes around a place */
function sparks(pen: Pen, color: string, x: number, y: number, r: number, count: number, from = 0, to = TAU, width = 0.02) {
  for (let i = 0; i < count; i++) {
    const a = mix(from, to, count > 1 ? i / (count - (to - from >= TAU ? 0 : 1)) : 0.5);
    pen.line(color, width, polar(r, a, x, y), polar(r * 1.35, a, x, y));
  }
}

/** Middle of the hole in the vault */
const HOLE = -1.09;

/** The sun is the same for everybody: so far a beam moves aside for each unit it falls */
const SLOPE = 0.46;

/** Where the beam through the hole of a bay has got to at this height */
const along = (y: number) => (y - HOLE) * SLOPE;

// ── A tower of sugar. `angle` goes round it from -90° at the left edge to 90°, `v` up from 0 to 1. ─────────

interface Trunk {
  at: (angle: number, v: number) => Dot;
  top: Dot;
  tilt: number;
  outline: (c: Ctx) => void;
}

function trunkOf(high: number, foot: number, neck: number, bend: number): Trunk {
  const middle = (v: number): Dot => [bend * v ** 2.4, -high * (v - Math.abs(bend) * 0.16 * v ** 3)];
  const heading = (v: number) => {
    const [a, b] = [middle(Math.max(0, v - 0.02)), middle(v + 0.02)];
    return Math.atan2(b[1] - a[1], b[0] - a[0]) + Math.PI / 2;
  };
  const at = (angle: number, v: number): Dot => {
    const [x, y] = middle(v);
    const r = mix(foot, neck, v ** 0.8);
    const turn = heading(v);
    const [across, down] = [Math.sin(angle) * r, Math.cos(angle) * r * 0.24];
    return [x + Math.cos(turn) * across - Math.sin(turn) * down, y + Math.sin(turn) * across + Math.cos(turn) * down];
  };
  const steps = Array.from({ length: 9 }, (_, i) => i / 8);
  const round = Array.from({ length: 7 }, (_, i) => -Math.PI / 2 + (i / 6) * Math.PI);
  const edge = [...steps.map((v) => at(-Math.PI / 2, v)), ...[...steps].reverse().map((v) => at(Math.PI / 2, v)), ...[...round].reverse().map((a) => at(a, 0))];
  return {
    at,
    top: middle(1),
    tilt: heading(1),
    outline: (c) => {
      for (const p of edge) c.lineTo(...p);
      c.closePath();
    },
  };
}

interface Plan {
  /** Rings, straight or climbing round the tower: how many, how steep, how thick, and their waves */
  rings?: readonly { count: number; climb: number; thick: number; wave?: number; beat?: number; sharp?: boolean; second?: boolean }[];
  /** Stripes from the foot to the top */
  posts?: { count: number; wave: number };
  checks?: number;
}
const PLANS: readonly Plan[] = [
  { rings: [{ count: 6, climb: 0.3, thick: 0.5 }] },
  { rings: [{ count: 5, climb: 0, thick: 0.5 }] },
  { rings: [{ count: 5, climb: 0, thick: 0.46, wave: 0.045, beat: 3 }] },
  { posts: { count: 5, wave: 0 } },
  { rings: [{ count: 5, climb: -0.36, thick: 0.4 }, { count: 5, climb: -0.36, thick: 0.12, second: true }] },
  { rings: [{ count: 6, climb: 0, thick: 0.44, wave: 0.055, beat: 2.5, sharp: true }] },
  { checks: 7 },
  { rings: [{ count: 4, climb: 0.5, thick: 0.34 }, { count: 4, climb: -0.5, thick: 0.16, second: true }] },
  { posts: { count: 5, wave: 0.42 } },
  { rings: [{ count: 9, climb: 0.12, thick: 0.36 }] },
  { rings: [{ count: 4, climb: 0, thick: 0.55 }, { count: 4, climb: 0, thick: 0.13, second: true }] },
  { rings: [{ count: 5, climb: 0.42, thick: 0.44, wave: 0.03, beat: 5 }] },
];

function stripe(pen: Pen, trunk: Trunk, plan: Plan, first: string, second: string, many: number, from = 0, to = 1) {
  const steps = pen.pixel > 70 ? 12 : 7;
  const angles = Array.from({ length: steps + 1 }, (_, i) => -Math.PI / 2 + (i / steps) * Math.PI);
  const inside = (v: number) => Math.max(from, Math.min(to, v));
  for (const ring of plan.rings ?? []) {
    const count = Math.max(2, Math.round(ring.count * many));
    const reach = Math.ceil(Math.abs(ring.climb) * count) + 1;
    pen.ctx.fillStyle = ring.second ? second : first;
    pen.ctx.beginPath();
    for (let k = -reach; k < count + reach; k++) {
      const low = (k + (ring.second ? 0.62 : 0.1)) / count;
      const v = (angle: number) => {
        const beat = angle * (ring.beat ?? 0);
        const wave = ring.sharp ? Math.asin(Math.sin(beat)) * 0.8 : Math.sin(beat);
        return low + (ring.climb * angle) / Math.PI + (wave * (ring.wave ?? 0)) / many;
      };
      const high = ring.thick / count;
      if (angles.every((a) => v(a) > to) || angles.every((a) => v(a) + high < from)) continue;
      for (const [i, a] of angles.entries()) pen.ctx[i ? 'lineTo' : 'moveTo'](...trunk.at(a, inside(v(a))));
      for (const a of [...angles].reverse()) pen.ctx.lineTo(...trunk.at(a, inside(v(a) + high)));
      pen.ctx.closePath();
    }
    pen.ctx.fill();
  }
  const rise = Array.from({ length: 13 }, (_, i) => mix(from, to, i / 12));
  if (plan.posts) {
    const count = Math.max(3, Math.round(plan.posts.count * many));
    const wide = Math.PI / count;
    const edge = (angle: number) => Math.max(-Math.PI / 2, Math.min(Math.PI / 2, angle));
    pen.ctx.fillStyle = first;
    pen.ctx.beginPath();
    for (let k = -2; k < count + 2; k++) {
      const start = -Math.PI / 2 + (k + 0.25) * wide;
      const sway = (v: number) => Math.sin(v * 13) * plan.posts!.wave;
      for (const [i, v] of rise.entries()) pen.ctx[i ? 'lineTo' : 'moveTo'](...trunk.at(edge(start + sway(v)), v));
      for (const v of [...rise].reverse()) pen.ctx.lineTo(...trunk.at(edge(start + sway(v) + wide * 0.5), v));
      pen.ctx.closePath();
    }
    pen.ctx.fill();
  }
  if (plan.checks) {
    const rows = Math.round(plan.checks * many);
    for (let j = 0; j < rows; j++) for (let i = 0; i < 4; i++) {
      if ((i + j) % 2) continue;
      const [a0, a1] = [-Math.PI / 2 + (i / 4) * Math.PI, -Math.PI / 2 + ((i + 1) / 4) * Math.PI];
      const [v0, v1] = [inside(j / rows), inside((j + 1) / rows)];
      const m = (a0 + a1) / 2;
      pen.facet(j % 4 < 2 ? first : second, trunk.at(a0, v0), trunk.at(m, v0), trunk.at(a1, v0), trunk.at(a1, v1), trunk.at(m, v1), trunk.at(a0, v1));
    }
  }
}

// ── The coast ─────────

interface Coast {
  look: Look;
  sugar: string;
  glow: string;
  biscuit: string;
  choc: string;
  icing: readonly string[];
  sweets: readonly string[];
  many: number;
}

function gull(pen: Pen, { look }: Coast, pose: 'lick' | 'stand' | 'fly', beat = 0) {
  const grey = lerpColor(look.pale, look.ink, 0.36);
  const [bill, tongue] = [look.single ? grey : near(look, 36, 0.66), look.single ? look.ink : near(look, 350, 0.6)];
  const feather = look.pale;
  const wing = (s: number) => pen.blob(s < 0 ? deep(look, grey, 0.12) : grey, [[-0.12, -0.06], [-0.05 + s * 0.05, -0.3 - beat * 0.16], [-0.34 + s * 0.12, -0.52 - beat * 0.1], [-0.5 + s * 0.08, -0.42], [-0.3, -0.16], [-0.16, 0.04]]);
  if (pose !== 'stand') wing(-1);
  else for (const x of [-0.05, 0.05]) pen.limb(bill, [[x, 0.1], [x, 0.24], [x + 0.06, 0.25]], [0.014]);
  pen.blob(feather, [[-0.42, -0.02], [-0.2, -0.12], [0.08, -0.13], [0.24, -0.02], [0.12, 0.13], [-0.12, 0.14]]);
  pen.ball(feather, 0.24, -0.14, 0.13);
  if (pose === 'lick') {
    pen.poly(bill, [[0.33, -0.22], [0.52, -0.2], [0.35, -0.13]]);
    pen.limb(tongue, [[0.34, -0.1], [0.5, -0.1], [0.6, -0.15]], [0.026, 0.036, 0.026]);
    pen.poly(bill, [[0.32, -0.1], [0.46, -0.04], [0.3, -0.04]]);
    pen.arc(look.ink, 0.026, 0.27, -0.16, 0.035, Math.PI, TAU);
  } else {
    pen.poly(bill, [[0.34, -0.19], [0.55, -0.12], [0.34, -0.08]]);
    pen.disc(look.ink, 0.27, -0.17, 0.024);
  }
  if (pose === 'stand') pen.blob(grey, [[-0.5, 0], [-0.24, -0.1], [0.04, -0.08], [-0.06, 0.07], [-0.26, 0.08]]);
  else wing(1);
}

/** Biscuits on top of each other, with cream in between. The top is y = 0. */
function cliff(pen: Pen, coast: Coast, own: readonly number[]) {
  const { look, biscuit, choc, sugar, sweets } = coast;
  let y = 0.52;
  for (let i = 2; i >= 0; i--) {
    const w = 0.52 + i * 0.09 + own[i] * 0.07;
    const x = (own[i + 3] - 0.5) * 0.12;
    const kind = wrap(Math.floor(own[1] * 9) + i, 3);
    const color = kind === 0 ? biscuit : kind === 1 ? choc : light(look, biscuit, 0.25);
    if (i < 2) pen.box(i ? sugar : sweets[wrap(Math.floor(own[2] * 7), sweets.length)], x - w * 0.94, y - 0.02, w * 1.88, 0.07, 0.035);
    pen.box(color, x - w, y - 0.17, w * 2, 0.17, kind === 1 ? 0.03 : 0.085);
    if (pen.pixel > 40) {
      if (kind === 0) for (let k = 0; k < 6; k++) pen.disc(deep(look, color, 0.42), x + (k - 2.5) * w * 0.3, y - 0.085, 0.017);
      else if (kind === 1) for (let k = 0; k < 9; k++) pen.line(light(look, color, 0.22), 0.016, [x + (k - 4) * w * 0.21, y - 0.15], [x + (k - 4) * w * 0.21, y - 0.03]);
      else for (let k = 0; k < 6; k++) pen.disc(choc, x + (k - 2.4 + wrap(k * 0.4, 0.5)) * w * 0.29, y - 0.05 - wrap(k * 0.37, 0.09), 0.032, 0.024);
    }
    y -= 0.18;
  }
}

/** Waves of icing, each with a curl */
function icing(pen: Pen, color: string, edge: string, x0: number, x1: number, y: number, step: number, offset: number, floor: number) {
  const [i0, i1] = [Math.floor((x0 - offset) / step) - 1, Math.ceil((x1 - offset) / step) + 1];
  pen.form(color, (c) => {
    c.moveTo(offset + i0 * step, floor);
    c.lineTo(offset + i0 * step, y);
    for (let i = i0; i < i1; i++) {
      const x = offset + i * step;
      c.bezierCurveTo(x + step * 0.2, y + 0.02, x + step * 0.36, y - 0.05, x + step * 0.42, y - 0.15);
      c.bezierCurveTo(x + step * 0.5, y - 0.25, x + step * 0.84, y - 0.24, x + step * 0.8, y - 0.1);
      c.bezierCurveTo(x + step * 0.78, y - 0.03, x + step * 0.9, y, x + step, y);
    }
    c.lineTo(offset + i1 * step, floor);
    c.closePath();
  });
  if (pen.pixel > 36) for (let i = i0; i < i1; i++) {
    const x = offset + i * step;
    pen.curve(edge, 0.022, [[x + step * 0.46, y - 0.06], [x + step * 0.56, y - 0.17], [x + step * 0.7, y - 0.15], [x + step * 0.68, y - 0.08], [x + step * 0.61, y - 0.09]]);
    pen.curve(edge, 0.018, [[x + step * 0.1, y + 0.09], [x + step * 0.3, y + 0.05], [x + step * 0.5, y + 0.09]]);
  }
}

/** The lamp, on a macaroon and below a sweet */
function lantern(pen: Pen, { look, sugar, glow, sweets }: Coast, r: number, k: number, keeper: ((pen: Pen) => void) | null) {
  const [cap, plate] = [sweets[wrap(k, sweets.length)], sweets[wrap(k + 1, sweets.length)]];
  const w = r * 1.62;
  pen.box(plate, -w, -0.03, w * 2, 0.085, 0.042);
  pen.box(sugar, -w * 0.94, -0.065, w * 1.88, 0.05, 0.02);
  pen.box(plate, -w, -0.135, w * 2, 0.08, 0.04);
  pen.box(glow, -r * 0.72, -0.5, r * 1.44, 0.37, 0.02);
  pen.disc(look.pale, 0, -0.32, r * 0.36, 0.12);
  for (const x of [-0.72, -0.3, 0.3, 0.72]) pen.limb(cap, [[x * r, -0.5], [x * r, -0.14]], [0.012]);
  pen.form(cap, (c) => {
    c.moveTo(-r * 1.02, -0.48);
    c.bezierCurveTo(-r * 0.98, -0.72, -r * 0.3, -0.78, 0, -0.86);
    c.bezierCurveTo(r * 0.3, -0.78, r * 0.98, -0.72, r * 1.02, -0.48);
    c.closePath();
  });
  pen.curve(light(look, cap, 0.55), 0.024, [[-r * 0.7, -0.56], [-r * 0.5, -0.66], [-r * 0.2, -0.72]]);
  pen.ball(sugar, 0, -0.9, 0.05);
  keeper?.(pen);
  const rail = distinct(plate, [sugar, look.ink], 70);
  for (let i = 0; i <= 6; i++) pen.line(rail, 0.014, [-w * 0.93 + (i * w * 1.86) / 6, -0.13], [-w * 0.93 + (i * w * 1.86) / 6, -0.29]);
  pen.limb(rail, [[-w * 0.95, -0.3], [w * 0.95, -0.3]], [0.014]);
}

function boat(pen: Pen, coast: Coast, wear: (k: number) => Wear, k: number, sniff: boolean) {
  const { look, biscuit, sugar, sweets } = coast;
  const [hull, sail] = [sweets[wrap(k + 1, sweets.length)], sweets[wrap(k, sweets.length)]];
  pen.limb(biscuit, [[-0.06, 0], [-0.06, -0.86]], [0.02]);
  const trace = (c: Ctx) => traceSmooth(c, [[-0.02, -0.84], [0.3, -0.62], [0.36, -0.3], [-0.02, -0.26], [0.06, -0.55]]);
  printed(pen, sail, trace, [-0.1, -0.9, 0.42, -0.2], 'bars', sugar, 0.13);
  // The captain steers with his nose
  pen.at(-0.24, -0.04, 0.62, (p) => {
    const w = wear(9);
    drawPerson(p, { ...w, hat: 'cap', hatColor: distinct(w.hair, [...sweets, sugar], 80) }, posed('stand', { hands: [[-0.18, -0.5], [-0.22, -0.66]], face: -1, mood: 'shut', nod: 0.5 }), {
      head: (h) => h.ball(deep(look, w.skin, 0.12), -1.12, 0.14, 0.34, 0.26, 0.3),
    });
  }, 0, false, 0.018);
  pen.form(hull, (c) => {
    c.moveTo(-0.62, -0.24);
    c.quadraticCurveTo(0, -0.1, 0.5, -0.2);
    c.quadraticCurveTo(0.46, 0.12, 0.24, 0.18);
    c.lineTo(-0.36, 0.18);
    c.quadraticCurveTo(-0.58, 0.04, -0.62, -0.24);
  });
  pen.curve(sugar, 0.035, [[-0.57, -0.13], [0, -0.01], [0.47, -0.1]]);
  if (!sniff) return;
  // What he smells
  pen.curve(withAlpha(sweets[0], 0.8), 0.045, [[-0.62, -0.72], [-0.84, -0.86], [-1.02, -0.7], [-1.2, -0.86], [-1.36, -0.78]]);
  pen.curve(withAlpha(sugar, 0.85), 0.03, [[-0.6, -0.62], [-0.84, -0.76], [-1.02, -0.6], [-1.2, -0.76], [-1.34, -0.7]]);
}

// scheme-mode: semantic — sweets take the bright colours, sugar is the palest one
export const candyStripeLighthouses: PatternGenerator = {
  name: 'candy-stripe-lighthouses',
  displayName: 'Candy Stripe Lighthouses',
  description:
    'Lighthouses of sugar on biscuit cliffs shrink a little each summer: gulls lick them, a painter does a stripe and eats one, a ship is led by the smell, one has a bend from a hot day, and the keepers knock on each other.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const towerSize = getParam(options, paramDefs, 'towerSize');
    const stripes = getParam(options, paramDefs, 'stripes');
    const coastLife = getParam(options, paramDefs, 'coast');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.235, 42) * towerSize;
    const [slideX, slideY, firstKind, firstPlan, firstSky] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.018);
    const tone = toner(look);

    const sweets = single ? [0.34, 0.56, 0.26, 0.46].map((level) => toned(look, brights[0], level)) : [near(look, 355, 0.54), near(look, 175, 0.5), near(look, 330, 0.58), near(look, 28, 0.62), near(look, 215, 0.46), near(look, 110, 0.5)];
    const coast: Coast = {
      look,
      sugar: single ? pale : lerpColor(pale, near(look, 340, 0.8), 0.06),
      glow: single ? toned(look, brights[0], 0.88) : near(look, 46, 0.84),
      biscuit: single ? toned(look, brights[0], 0.6) : near(look, 36, 0.62),
      choc: single ? toned(look, brights[0], 0.24) : lerpColor(near(look, 24, 0.32), ink, 0.2),
      icing: single ? [0.7, 0.58].map((level) => toned(look, brights[0], night ? level - 0.24 : level + 0.08)) : [tone(190, 0.78, 0.5), tone(175, 0.68, 0.42), tone(210, 0.72, 0.46)],
      sweets,
      many: stripes,
    };
    const skies = single ? [0.9, 0.84].map((level) => toned(look, brights[0], night ? level - 0.72 : level)) : [tone(345, 0.82, 0.2), tone(200, 0.8, 0.22), tone(280, 0.82, 0.2)];

    const [wide, high] = [1.34, 2.96];
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * high + 1.1];
    const r0 = Math.floor((-halfY - offY) / high);
    const r1 = Math.ceil((halfY - offY + 3) / high);
    for (let row = r0; row <= r1; row++) {
      const base = offY + row * high;
      if (base + 1 < -halfY || base - high - 0.6 > halfY) continue;
      const sky = skies[wrap(row + Math.floor(firstSky * 9), skies.length)];
      pen.flat(sky, -halfX, base - high + 0.74, halfX * 2, high);
      const shift = offX + wrap(row, 2) * wide * 0.5;
      const [c0, c1] = span(halfX, shift, wide, 2);
      const cells = Array.from({ length: c1 - c0 + 1 }, (_, i) => {
        const col = c0 + i;
        const own = rolls(cellAt(col, row), 16);
        const serial = col + row * 3;
        const kind = wrap(serial + Math.floor(firstKind * 7), 7);
        const small = kind === 3;
        const tall = small ? 0.95 : 1.5 + own[6] * 0.42;
        const bend = kind === 2 ? 0.52 * (own[7] < 0.5 ? 1 : -1) : (own[7] - 0.5) * 0.06;
        const neck = small ? 0.17 : 0.2;
        const trunk = trunkOf(tall, small ? 0.26 : 0.32, neck, bend);
        return { col, own, serial, kind, small, tall, trunk, neck, x: shift + col * wide + (own[8] - 0.5) * 0.1 };
      });
      // Clouds of cotton candy
      const fluff = lerpColor(sky, single ? pale : near(look, 340, night ? 0.5 : 0.8), night ? 0.4 : 0.6);
      for (const { x, own } of cells) if (own[9] < 0.55) pen.at(x + wide * 0.5, base - 1.35 - own[10] * 0.55, 0.9, (p) => {
        for (const [cx, cy, r] of [[-0.26, 0, 0.15], [-0.06, -0.09, 0.2], [0.18, -0.02, 0.17]]) p.disc(fluff, cx, cy, r);
        p.curve(lerpColor(fluff, pale, 0.4), 0.022, [[-0.14, -0.03], [-0.04, -0.15], [0.06, -0.05], [-0.02, -0.01]]);
      });
      // Light, flat and wide, that gets lost on its way
      ctx.save();
      ctx.beginPath();
      ctx.rect(-halfX, base - high + 0.7, halfX * 2, high);
      ctx.clip();
      const shine = lerpColor(sky, coast.glow, night ? 0.75 : 0.9);
      for (const { x, own, trunk } of cells) {
        const [tx, ty] = trunk.top;
        const [lx, ly] = [x + tx + Math.sin(trunk.tilt) * 0.32, base + ty - Math.cos(trunk.tilt) * 0.32];
        for (const way of [-1, 1]) {
          const [ex, ey] = [lx + way * 3.2, ly + way * mix(-0.3, 0.75, own[11])];
          const fade = ctx.createLinearGradient(lx, ly, ex, ey);
          fade.addColorStop(0, withAlpha(shine, 0.95));
          fade.addColorStop(0.35, withAlpha(shine, 0.6));
          fade.addColorStop(1, withAlpha(shine, 0));
          pen.facet(fade, [lx, ly], [ex, ey - 0.36], [ex, ey + 0.36]);
        }
      }
      ctx.restore();
      icing(pen, coast.icing[wrap(row + 1, coast.icing.length)], lerpColor(coast.icing[wrap(row + 1, coast.icing.length)], pale, 0.6), -halfX, halfX, base + 0.12, 0.5, shift + 0.2, base + 0.9);

      const drawTower = ({ col, own, serial, kind, small, tall, trunk, neck, x }: (typeof cells)[number]) => {
        if (x < -halfX - 1.6 || x > halfX + 1.6) return;
        const wearOfCell = (k: number): Wear => {
          const roll = wearAt(col * 11 + k, row);
          return { ...wearOf(look, roll, sky, sweets), hat: 'none' };
        };
        const keeperWear = (k: number): Wear => {
          const wear = wearOfCell(k);
          return { ...wear, cloth: 1, trim: distinct(wear.top, [coast.sugar, ink], 80), hat: 'cap', hatColor: distinct(wear.hair, [sweets[wrap(serial + k, sweets.length)], coast.sugar], 80) };
        };
        const [first, second] = [sweets[wrap(serial, sweets.length)], sweets[wrap(serial + 2, sweets.length)]];
        const plan = PLANS[wrap(serial * 5 + Math.floor(firstPlan * PLANS.length), PLANS.length)];
        pen.at(x, base, 1, (p) => {
          cliff(p, coast, own);
          p.at(0, -0.02, 1, (t) => {
            t.form(coast.sugar, trunk.outline);
            t.clip(trunk.outline, () => {
              stripe(t, trunk, plan, first, second, stripes * (small ? 0.7 : 1), 0, kind === 1 ? 0.58 : 1);
              // Round: a shadow on one side, a shine on the other
              const rise = Array.from({ length: 7 }, (_, i) => i / 6);
              const strip = (a: number, b: number): Dot[] => [...rise.map((v) => trunk.at(a, v)), ...[...rise].reverse().map((v) => trunk.at(b, v))];
              t.facet(withAlpha(ink, 0.16), ...strip(0.62, 1.6));
              t.facet(withAlpha(pale, 0.55), ...strip(-0.95, -0.72).slice(1, -1));
              if (kind === 0) for (const [a, v] of [[-1.2, 0.62], [1.1, 0.36]]) {
                const [lx, ly] = trunk.at(a, v);
                t.disc(coast.sugar, lx, ly, 0.13, 0.17);
              }
            });
            // Door and window
            const [dx, dy] = trunk.at(0.1, 0.0);
            t.form(coast.choc, (c) => { c.moveTo(dx - 0.09, dy - 0.01); c.lineTo(dx - 0.09, dy - 0.2); c.arc(dx, dy - 0.2, 0.09, Math.PI, TAU); c.lineTo(dx + 0.09, dy - 0.01); c.closePath(); });
            t.disc(coast.glow, dx + 0.045, dy - 0.13, 0.016);
            const window = (v: number, lit = true) => {
              const [wx, wy] = trunk.at(0, v);
              t.form(coast.sugar, (c) => c.ellipse(wx, wy, 0.1, 0.12, 0, 0, TAU));
              t.disc(lit ? coast.glow : coast.choc, wx, wy, 0.068, 0.088);
              return [wx, wy] as const;
            };
            const [wx, wy] = window(small ? 0.66 : 0.6, kind !== 5);
            if (kind === 5) t.at(wx, wy + 0.06, 0.5, (q) => { // Who is there?
              const wear = wearOfCell(5);
              q.clip((c) => c.rect(-0.4, -0.9, 0.8, 0.9), () => {
                q.limb(wear.top, [[-0.05, 0], [0, -0.14]], [0.14, 0.09]);
                q.at(0, -0.26, 0.15, (h) => drawHead(h, wear, own[13] < 0.5 ? -1 : 1, 'open'), 0, false, 0.12);
              });
            });
            const [tx, ty] = trunk.top;
            t.at(tx, ty, 1, (l) => {
              const keeper = coastLife < 0.35 && own[14] < 0.5 ? null : (q: Pen) => {
                const side = own[13] < 0.5 ? -1 : 1;
                if (kind === 4) q.at(side * 0.24, -0.08, 0.6, (m) => { // Knocks next door
                  drawPerson(m, keeperWear(1), posed('stand', { hip: [0.02, -0.46], neck: [0.16, -0.74], hands: [[-0.12, -0.52], [0.44, -0.6]], mood: 'laugh', face: 1 }), {
                    held: [null, (h) => {
                      h.limb(coast.sugar, [[-0.12, 0], [0.82, 0.12], [0.96, 0.1], [0.98, 0.0], [0.9, -0.06]], [0.032]);
                      for (let i = 0; i < 6; i++) h.line(sweets[0], 0.034, [0.0 + i * 0.15, -0.01 + i * 0.02], [0.05 + i * 0.15, 0.05 + i * 0.02]);
                      sparks(h, coast.glow, 1.0, 0.04, 0.12, 4, -1, 1, 0.026);
                    }],
                  });
                }, 0, side < 0, 0.026);
                else q.at(side * 0.21, -0.08, 0.6, (m) => {
                  const pose = kind === 0 ? posed('point', { face: 1, mood: 'open' }) : kind === 6 ? posed('look', { mood: 'smile' }) : kind === 2 ? posed('hold', { face: 0, hands: [[-0.14, -0.5], [0.12, -0.9]], mood: 'puff' }) : own[4] < 0.5 ? posed('wave') : posed('cheer');
                  drawPerson(m, keeperWear(1), pose, {
                    held: [null, kind === 6 ? (h) => { h.limb(coast.choc, [[-0.08, 0.03], [0.24, -0.07]], [0.03, 0.045]); h.disc(coast.glow, 0.25, -0.07, 0.03, 0.045, -0.3); }
                      : kind === 2 ? (h) => { // A parasol, too late
                        h.limb(coast.choc, [[0, 0.1], [0, -0.52]], [0.016]);
                        const trace = (c: Ctx) => { c.moveTo(-0.5, -0.42); c.bezierCurveTo(-0.4, -0.86, 0.4, -0.86, 0.5, -0.42); c.closePath(); };
                        printed(h, coast.sugar, trace, [-0.5, -0.9, 0.5, -0.4], 'stripes', sweets[0], 0.17);
                      } : null],
                  });
                }, 0, side < 0, 0.026);
              };
              lantern(l, coast, neck, serial + 1, keeper);
            }, trunk.tilt);
            if (coastLife <= own[14] * 0.7) return;
            if (kind === 0) {
              for (const [a, v, side, beat] of [[-1.57, 0.6, 1, 0.4], [1.57, 0.34, -1, 0]] as const) {
                const [gx, gy] = trunk.at(a, v);
                t.at(gx - side * 0.33, gy + 0.08, 0.6, (g) => gull(g, coast, 'lick', beat), 0, side < 0, 0.03);
              }
            } else if (kind === 1) { // Paints a stripe, eats a stripe
              const side = own[13] < 0.5 ? -1 : 1;
              const [px, py] = trunk.at(side * 1.57, 0.36);
              for (const x of [0.02, 0.46]) t.line(coast.choc, 0.016, [px + side * x, py], [px + side * 0.02, -tall - 0.06]);
              t.box(coast.biscuit, px + (side < 0 ? -0.52 : -0.02), py, 0.54, 0.05, 0.015);
              t.box(sweets[wrap(serial, sweets.length)], px + side * 0.4 - 0.06, py - 0.12, 0.12, 0.12, 0.015);
              t.at(px + side * 0.24, py, 0.62, (q) => drawPerson(q, { ...wearOfCell(2), hat: 'band', hatColor: second }, posed('hold', { hands: [[0.12, -0.72], [0.34, -0.96]], mood: 'puff', arms: [-1, 1] }), {
                held: [(h) => { h.limb(coast.sugar, [[-0.02, 0.04], [0.07, -0.13]], [0.028]); h.line(first, 0.04, [0.02, -0.03], [0.06, -0.01]); h.line(first, 0.04, [0.04, -0.09], [0.08, -0.07]); }, (h) => { h.limb(coast.choc, [[-0.06, 0.06], [0.05, -0.04]], [0.016]); h.poly(first, [[0.03, -0.07], [0.08, -0.01], [0.16, -0.08], [0.1, -0.13]]); }],
              }), 0, side > 0, 0.026);
            } else if (kind === 2) { // It was very hot
              for (const [a, v, l] of [[1.3, 0.72, 0.18], [0.6, 0.8, 0.14], [-0.9, 0.5, 0.15]]) {
                const [mx, my] = trunk.at(a, v);
                t.limb(first, [[mx, my], [mx, my + l]], [0.026, 0.042]);
              }
            } else if (kind === 3) { // Last summer it reached up to there
              const side = own[13] < 0.5 ? -1 : 1;
              const ghost = trunkOf(1.72, 0.31, 0.2, 0);
              const mark = distinct(sky, [lerpColor(sky, pale, 0.7), lerpColor(sky, ink, 0.4)], 60);
              dotted(t, mark, [ghost.at(-1.57, 0.55), ghost.at(-1.57, 0.8), ghost.at(-1.57, 1)], 0.016, 0.07);
              dotted(t, mark, [ghost.at(1.57, 0.55), ghost.at(1.57, 0.8), ghost.at(1.57, 1)], 0.016, 0.07);
              dotted(t, mark, [ghost.at(-1.57, 1), [-0.12, -2.0], [0.12, -2.0], ghost.at(1.57, 1)], 0.016, 0.07);
              const rod = side * 0.44;
              t.box(coast.glow, rod - 0.035, -1.9, 0.07, 1.95, 0.01);
              for (let i = 0; i < 12; i++) t.line(coast.choc, 0.016, [rod - 0.03, -0.12 - i * 0.15], [rod + (i % 3 ? 0 : 0.03), -0.12 - i * 0.15]);
              t.at(side * 0.66, 0.04, 0.62, (q) => drawPerson(q, wearOfCell(3), posed('point', { hands: [[-0.14, -0.48], [0.22, -0.98]], mood: 'open' })), 0, side > 0, 0.026);
            } else if (kind === 6) { // Only one lick
              const side = own[13] < 0.5 ? -1 : 1;
              t.at(side * 0.57, 0.04, 0.62, (q) => drawPerson(q, { ...dressBeast(look, wearOfCell(4), coatOf(look, own[15] < 0.5 ? 'bear' : 'fox', own[4])) }, posed('stand', { neck: [0.07, -0.76], hands: [[0.24, -0.6], [0.28, -0.72]], face: 1, mood: 'shut' }), {
                head: (h) => h.limb(near(look, 350, 0.6), [[0.95, 0.5], [1.4, 0.42], [1.8, 0.1]], [0.14, 0.2, 0.14]),
              }), 0, side > 0, 0.026);
            } else if (kind === 5) t.at(own[13] < 0.5 ? -0.48 : 0.5, -0.16, 0.66, (g) => gull(g, coast, 'stand'), 0, own[13] < 0.5, 0.028);
          });
        }, 0, false);
      };
      for (const cell of cells) drawTower(cell);

      // Sea, boats and birds in front
      const near1 = coast.icing[wrap(row, coast.icing.length)];
      for (const { col, x, own, serial } of cells) if (own[15] < coastLife * 0.62 && wrap(serial, 2) === 0) {
        const wear = (k: number) => wearOf(look, wearAt(col * 11 + k, row), sky, sweets);
        pen.at(x + wide * 0.5, base + 0.38, 0.74, (p) => boat(p, coast, wear, serial, own[3] < 0.7), (own[2] - 0.5) * 0.14, own[5] < 0.35, 0.022);
      }
      icing(pen, near1, lerpColor(near1, pale, 0.62), -halfX, halfX, base + 0.56, 0.62, shift, base + 0.9);
      for (const { x, own } of cells) if (own[0] < coastLife * 0.55) pen.at(x + wide * 0.5, base - 0.72 - own[1] * 0.5, 0.52, (p) => gull(p, coast, 'fly', own[2]), -0.1, own[3] < 0.5, 0.032);
    }
    ctx.restore();
  },
};
