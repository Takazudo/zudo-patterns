import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shipSize', label: 'Ship Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'building', label: 'Building (bare ribs to finished)', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'crew', label: 'Crew', min: 0.25, max: 1, step: 0.05, defaultValue: 0.85 },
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'bow' | 'top' | 'iron' | 'wreath' | 'cone' | 'hood';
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
  /** A tunic hangs over trousers, a chiton over bare legs */
  legs: 'trousers' | 'shorts' | 'skirt' | 'tunic' | 'chiton';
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
  const under = hat === 'baker' || hat === 'helmet' || hat === 'turban' || hat === 'iron' || hat === 'cone' || hat === 'hood';
  // What hangs down behind
  if (style === 1) pen.blob(hair, front ? [[0, -1.15], [1.05, -0.7], [1.2, 0.5], [1.05, 1.5], [0, 1.2], [-1.05, 1.5], [-1.2, 0.5], [-1.05, -0.7]] : [[-0.1, -1.12], [-1.05, -0.7], [-1.35, 0.3], [-1.3, 1.4], [-0.55, 1.45], [0, 0.8]]);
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
  } else if (hat === 'scarf' || hat === 'hood') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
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
  else if (hat === 'iron') {
    // A round helmet with a brow band and a nose guard
    pen.form(color, dome(-0.34, -1.66));
    pen.limb(light(look, color, 0.45), [[-1.04, -0.42], [0, -0.58], [1.02, -0.46]], [0.13, 0.13, 0.13]);
    pen.limb(light(look, color, 0.45), front ? [[0, -0.6], [0, -0.02]] : [[0.72, -0.56], [0.84, -0.06]], [0.11, 0.07]);
    pen.line(light(look, color, 0.45), 0.13, [0.02, -0.6], [0.02, -1.42]);
  } else if (hat === 'wreath') for (let i = 0; i < 9; i++) {
    const t = i / 8 - 0.5;
    pen.ball(color, t * 2.1, -0.62 + Math.cos(t * 2.6) * -0.14, 0.24, 0.12, t < 0 ? -0.9 : 0.9);
  } else if (hat === 'cone') {
    pen.form(color, (c) => {
      c.moveTo(-1.75, -0.32);
      c.quadraticCurveTo(-0.7, -0.86, 0, -1.6);
      c.quadraticCurveTo(0.7, -0.86, 1.75, -0.36);
      c.quadraticCurveTo(0, -0.08, -1.75, -0.32);
    });
    for (const k of [-0.9, -0.3, 0.3, 0.9]) pen.line(deep(look, color, 0.3), 0.05, [k * 0.12, -1.38], [k * 1.3, -0.3]);
  } else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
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
    if (wear.legs === 'trousers' || wear.legs === 'tunic') pen.limb(i || front ? low : deep(look, low, 0.16), [start, knee, between(knee, ankle, 0.96)], wide);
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
  const short = wear.legs === 'tunic' || wear.legs === 'chiton';
  if (wear.legs === 'skirt' || short) {
    // The hem swings with the knees
    const knees = ([0, 1] as const).map((i) => elbow(hip, feet[i], 0.228, 0.222, legs[i]));
    const [a, b] = knees[0][0] < knees[1][0] ? [knees[0], knees[1]] : [knees[1], knees[0]];
    const long = Math.max(a[1], b[1], hip[1] + 0.1) + 0.02;
    const drop = short ? mix(hip[1], long, 0.72) : long;
    const [x0, x1] = [Math.min(a[0] - 0.05, hip[0] - 0.13 * build), Math.max(b[0] + 0.05, hip[0] + 0.13 * build)];
    const skirt = (c: Ctx) => {
      c.moveTo(...at(0.72, -0.062 * build));
      c.quadraticCurveTo(hip[0] - 0.11 * build, hip[1] + 0.02, x0, drop);
      c.quadraticCurveTo((x0 + x1) / 2, drop + 0.05, x1, drop);
      c.quadraticCurveTo(hip[0] + 0.11 * build, hip[1] + 0.02, ...at(0.72, 0.062 * build));
      c.closePath();
    };
    pen.form(short ? top : low, skirt);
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
  if (short) pen.line(trim, 0.03, at(0.8, -0.078 * build * w), at(0.8, 0.078 * build * w));
  if (extra.chest) pen.at(neck[0], neck[1], 1, extra.chest, axis);
  const size = wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear.child && wear.style === 6 ? { ...wear, style: 7 } : wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Stances ─────────

const STANCES = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -0.98], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  hello: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.47], [0.2, -1.04]], feet: [[-0.07, 0], [0.07, 0]], face: 0, mood: 'laugh' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.28, -0.96]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  wonder: { hip: [-0.02, -0.46], neck: [-0.04, -0.78], hands: [[0.12, -0.55], [0.1, -0.74]], feet: [[-0.09, 0], [0.08, 0]], arms: [-1, -1], nod: -0.16, mood: 'open' },
  walk: { hip: [0, -0.45], neck: [0.02, -0.78], hands: [[0.18, -0.52], [-0.16, -0.5]], feet: [[-0.17, -0.03], [0.15, 0]] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  carry: { hip: [0, -0.45], neck: [0, -0.78], hands: [[0.24, -0.62], [0.28, -0.58]], feet: [[-0.13, 0], [0.13, 0]], arms: [-1, -1] },
  push: { hip: [-0.1, -0.42], neck: [0.1, -0.68], hands: [[0.36, -0.64], [0.38, -0.56]], feet: [[-0.34, 0], [0.04, 0]], arms: [-1, -1], mood: 'puff' },
  pull: { hip: [-0.12, -0.4], neck: [-0.24, -0.7], hands: [[0.14, -0.6], [0.06, -0.56]], feet: [[0.12, 0], [0.22, 0]], arms: [-1, -1], mood: 'puff' },
  reach: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.2, -1.04], [0.26, -0.98]], feet: [[-0.09, 0], [0.09, 0]], arms: [-1, -1], nod: -0.1 },
  hammer: { hip: [-0.02, -0.44], neck: [0.1, -0.74], hands: [[0.32, -0.5], [0.22, -1.0]], feet: [[-0.14, 0], [0.12, 0]], arms: [-1, 1], nod: 0.14 },
  kneel: { hip: [-0.06, -0.25], neck: [0.08, -0.55], hands: [[0.3, -0.28], [0.34, -0.36]], feet: [[-0.3, -0.02], [0.1, 0]], arms: [-1, -1], nod: 0.2 },
  crouch: { hip: [-0.06, -0.2], neck: [0.08, -0.5], hands: [[0.28, -0.2], [0.34, -0.3]], feet: [[-0.02, 0], [0.1, 0]], arms: [-1, -1], nod: 0.16 },
  sit: { hip: [0, -0.07], neck: [-0.02, -0.4], hands: [[0.2, -0.24], [0.24, -0.22]], feet: [[0.36, 0], [0.42, 0]], arms: [-1, -1] },
  perch: { hip: [0, -0.05], neck: [0.01, -0.38], hands: [[0.14, -0.1], [0.2, -0.14]], feet: [[0.17, 0.34], [0.25, 0.32]], arms: [-1, -1] },
  lie: { hip: [0, -0.07], neck: [-0.3, -0.14], hands: [[-0.44, -0.04], [-0.12, -0.16]], feet: [[0.42, -0.03], [0.44, -0.05]], arms: [1, 1], nod: 0.5, mood: 'sleep' },
  slide: { hip: [-0.08, -0.08], neck: [-0.14, -0.4], hands: [[-0.28, -0.66], [0.04, -0.7]], feet: [[0.32, -0.06], [0.33, -0.02]], arms: [-1, -1], mood: 'laugh' },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.24, -0.92], [0.26, -0.7]], feet: [[0.12, -0.16], [0.08, 0]], arms: [-1, -1] },
  jump: { hip: [0, -0.62], neck: [0.03, -0.94], hands: [[-0.22, -1.12], [0.26, -1.16]], feet: [[-0.2, -0.3], [0.16, -0.26]], mood: 'laugh' },
} satisfies Record<string, Pose>;
type Stance = keyof typeof STANCES;

// ── Animals, about one unit long, feet at y = 0, turned to the right ─────────

function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk' | 'reach') {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => {
    h.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
    h.ball(fur, 0, 0, 1.02, 0.86);
    h.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
    if (shut) for (const side of [-1, 1]) h.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else for (const side of [-1, 1]) h.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    h.facet(near(look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
    if (h.pixel > 16) for (const side of [-1, 1]) for (const dy of [0.22, 0.42]) h.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  }, 0, false, 0.1);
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

function drawDog(pen: Pen, fur: string, dark: string, collar: string, sits = false) {
  const { look } = pen;
  if (sits) {
    pen.limb(fur, [[-0.26, -0.1], [-0.46, -0.16], [-0.54, -0.36]], [0.05, 0.05, 0.03]);
    pen.form(fur, (c) => {
      c.moveTo(-0.34, 0);
      c.bezierCurveTo(-0.42, -0.4, -0.06, -0.46, 0, -0.74);
      c.lineTo(0.24, -0.74);
      c.quadraticCurveTo(0.3, -0.36, 0.24, 0);
      c.closePath();
    });
  } else {
    pen.limb(fur, [[-0.42, -0.5], [-0.6, -0.66], [-0.62, -0.84]], [0.05, 0.045, 0.025]);
    for (const [x, to] of [[-0.34, -0.46], [0.24, 0.36]]) pen.limb(deep(look, fur, 0.22), [[x, -0.36], [to, 0]], [0.08, 0.05]);
    pen.blob(fur, [[-0.46, -0.56], [0, -0.56], [0.36, -0.66], [0.4, -0.36], [0.02, -0.28], [-0.42, -0.28]]);
    for (const [x, to] of [[-0.32, -0.24], [0.28, 0.18]]) pen.limb(fur, [[x, -0.38], [to, 0]], [0.085, 0.05]);
  }
  const [hx, hy] = sits ? [0.14, -0.86] : [0.46, -0.82];
  pen.line(collar, 0.07, [hx - 0.16, hy + 0.18], [hx + 0.06, hy + 0.2]);
  pen.blob(fur, [[hx - 0.2, hy - 0.12], [hx, hy - 0.22], [hx + 0.16, hy - 0.1], [hx + 0.42, hy - 0.02], [hx + 0.42, hy + 0.1], [hx + 0.1, hy + 0.18], [hx - 0.18, hy + 0.12]]);
  pen.ball(dark, hx + 0.42, hy, 0.05, 0.04, 0, 0);
  pen.disc(dark, hx + 0.1, hy - 0.06, 0.028, 0.036);
  pen.limb(deep(look, fur, 0.4), [[hx - 0.1, hy - 0.14], [hx - 0.2, hy + 0.04], [hx - 0.16, hy + 0.2]], [0.05, 0.075, 0.05]);
}

function drawGoat(pen: Pen, fur: string, dark: string, horn: string) {
  const { look } = pen;
  pen.limb(fur, [[-0.42, -0.58], [-0.56, -0.7], [-0.54, -0.84]], [0.05, 0.05, 0.02]);
  for (const x of [-0.3, 0.22]) pen.limb(deep(look, fur, 0.24), [[x, -0.42], [x + 0.02, -0.2], [x + 0.08, -0.02]], [0.08, 0.045, 0.035]);
  pen.blob(fur, [[-0.48, -0.58], [-0.1, -0.64], [0.3, -0.7], [0.44, -0.52], [0.3, -0.32], [-0.1, -0.25], [-0.42, -0.34]]);
  if (pen.pixel > 24) for (const x of [-0.28, -0.1, 0.08]) pen.curve(deep(look, fur, 0.2), 0.022, [[x, -0.42], [x + 0.04, -0.34], [x + 0.02, -0.29]]);
  for (const x of [-0.36, 0.3]) {
    pen.limb(fur, [[x, -0.44], [x - 0.02, -0.2], [x, -0.03]], [0.09, 0.05, 0.038]);
    pen.box(dark, x - 0.05, -0.05, 0.11, 0.055, 0.015);
  }
  pen.limb(fur, [[0.3, -0.5], [0.44, -0.76], [0.5, -0.9]], [0.15, 0.1, 0.09]);
  pen.limb(horn, [[0.46, -1.02], [0.4, -1.2], [0.22, -1.26]], [0.045, 0.038, 0.012]);
  pen.blob(fur, [[0.62, -0.8], [0.66, -0.66], [0.72, -0.8]]);
  pen.blob(fur, [[0.4, -1.0], [0.54, -1.08], [0.74, -0.92], [0.82, -0.82], [0.74, -0.76], [0.56, -0.8], [0.42, -0.86]]);
  pen.limb(horn, [[0.53, -1.05], [0.5, -1.24], [0.32, -1.32]], [0.05, 0.042, 0.014]);
  pen.limb(deep(look, fur, 0.2), [[0.44, -0.97], [0.3, -0.94], [0.24, -0.86]], [0.03, 0.05, 0.02]);
  pen.disc(dark, 0.58, -0.96, 0.026, 0.034);
  pen.disc(dark, 0.79, -0.83, 0.018);
  pen.curve(dark, 0.018, [[0.78, -0.78], [0.7, -0.78], [0.66, -0.81]]);
}

// ── Carving ─────────

/** A rolled up line, from the outside to the middle */
const scroll = (pen: Pen, color: string, width: number, x: number, y: number, r: number, from: number, turns = 1.6, way = 1) =>
  pen.stroke(color, width, (c) => {
    const steps = Math.ceil(turns * 12);
    for (let i = 0; i <= steps; i++) c.lineTo(...polar(r * (1 - (i / steps) * 0.86), from + (way * i * turns * TAU) / steps, x, y));
  });

interface Timber {
  /** Two tones of the planks, by turns */
  planks: readonly [string, string];
  frame: string;
  inside: string;
  carved: string;
  line: string;
  gold: string;
}

/** A dragon that could not frighten a duck. The neck ends at the origin, the head looks to the right. */
function dragonHead(pen: Pen, color: string, trim: string, wood: Timber, ready = true) {
  const { look } = pen;
  const dark = distinct(color, [look.ink, look.pale], 90);
  for (const [x, y, r] of [[-0.3, 0.02, 0.17], [-0.42, -0.26, 0.2], [-0.32, -0.56, 0.2]]) {
    pen.ball(ready ? trim : color, x, y, r);
    scroll(pen, dark, 0.035, x, y, r * 0.72, 2.4, 1.3);
  }
  pen.limb(trim, [[0.44, -0.02], [0.6, 0.08], [0.64, 0.24], [0.76, 0.26]], [0.05, 0.05, 0.05, 0.02]);
  pen.blob(color, [[-0.2, 0.1], [0.16, 0.14], [0.56, 0.06], [0.64, -0.08], [0.2, -0.16], [-0.2, -0.16]]);
  pen.limb(ready ? trim : color, [[-0.12, -0.6], [-0.2, -0.86], [-0.06, -0.98]], [0.07, 0.06, 0.02]);
  pen.blob(color, [[-0.3, -0.12], [-0.3, -0.52], [0.0, -0.7], [0.26, -0.5], [0.58, -0.52], [0.86, -0.4], [0.84, -0.16], [0.5, -0.1], [0.1, -0.02]]);
  pen.limb(ready ? trim : color, [[0.06, -0.62], [0.04, -0.92], [0.2, -1.02]], [0.08, 0.06, 0.02]);
  scroll(pen, dark, 0.04, 0.7, -0.34, 0.1, 0.4, 1.2, -1);
  // The broad smile, the cheek and the lashes
  pen.curve(dark, 0.045, [[0.82, -0.14], [0.5, -0.06], [0.14, -0.03], [-0.02, -0.16]]);
  pen.disc(withAlpha(trim, ready ? 0.7 : 0.3), 0.02, -0.26, 0.1, 0.075);
  pen.arc(dark, 0.05, 0.16, -0.4, 0.12, Math.PI * 1.05, Math.PI * 1.95);
  if (pen.pixel > 40) for (const a of [1.2, 1.5, 1.8]) pen.line(dark, 0.03, polar(0.12, Math.PI * a, 0.16, -0.4), polar(0.19, Math.PI * a, 0.16, -0.4));
  void wood;
}

// ── Ships, seen from the side. The keel lies on y = 0. ─────────

const HALF = 0.95;
const STRAKES = 6;
/** A place on the hull: from stern (-1) to bow (1), and from the keel (0) to the rail (1) */
const hullAt = (t: number, v: number): Dot => [t * mix(HALF - 0.2, HALF, v), -mix(0.16 * Math.abs(t) ** 3, 0.34 + 0.3 * Math.abs(t) ** 2.4, v)];
const stations = Array.from({ length: 25 }, (_, i) => i / 12 - 1);

interface Ship {
  /** Rows of planks that are in place, 0 to 6 */
  built: number;
  dragon: 'none' | 'raw' | 'painted';
  shields: boolean;
  coat: string;
  trim: string;
  /** Drawn behind the near side */
  aboard?: (pen: Pen) => void;
}

function drawShip(pen: Pen, wood: Timber, { built, dragon, shields, coat, trim, aboard }: Ship, colors: readonly string[]) {
  const { look } = pen;
  const { frame, line } = wood;
  const fine = pen.pixel > 90;
  const farRail = (t: number): Dot => [hullAt(t, 1)[0], hullAt(t, 1)[1] - 0.12 * (1 - t * t)];
  // Logs and props
  for (const t of [-0.62, -0.2, 0.2, 0.62]) pen.ball(deep(look, frame, 0.12), t * HALF, 0.05, 0.055);
  for (const s of [-1, 1]) for (const t of [0.34, 0.74]) pen.limb(deep(look, frame, 0.25), [[s * t * HALF + s * 0.12, 0.09], [s * t * HALF, -0.24]], [0.018, 0.018]);
  const ribs = [-0.8, -0.62, -0.44, -0.26, -0.08, 0.1, 0.28, 0.46, 0.64, 0.82];
  if (built > 3) pen.form(wood.inside, (c) => {
    for (const t of stations) c.lineTo(...farRail(t));
    for (const t of [...stations].reverse()) c.lineTo(...hullAt(t, 0.6));
    c.closePath();
  });
  for (const t of ribs) {
    const [x, y] = farRail(t);
    pen.limb(deep(look, frame, built > 3 ? 0.1 : 0.34), [hullAt(t, 0), [x * 1.0, mix(0, y, 0.6)], [x * 0.97, y - 0.05]], [0.022, 0.02, 0.016]);
  }
  if (built <= 3) pen.curve(deep(look, frame, 0.34), 0.026, stations.filter((_, i) => i % 3 === 0).map(farRail));
  aboard?.(pen);
  for (const t of ribs) {
    const [x, y] = hullAt(t, 1);
    if (built < STRAKES) pen.limb(light(look, frame, 0.3), [hullAt(t, 0), hullAt(t, 0.4), hullAt(t, 0.8), [x * 0.96, y - 0.1]], [0.034, 0.032, 0.028, 0.02]);
  }
  for (let i = 0; i < built; i++) {
    const tone = dragon === 'painted' && (i === built - 1 || i === 2) ? (i === 2 ? trim : coat) : wood.planks[i % 2];
    // A plank ends short while the row is still being built
    const row = i === built - 1 && built < STRAKES ? stations.filter((t) => t < 0.36) : stations;
    pen.form(tone, (c) => {
      for (const t of row) c.lineTo(...hullAt(t, (i + 1.08) / STRAKES));
      for (const t of [...row].reverse()) c.lineTo(...hullAt(t, i / STRAKES));
      c.closePath();
    }, 0.013, line);
    if (!fine) continue;
    const nail = distinct(tone, [wood.gold, look.pale, look.ink], 70);
    for (const t of row) pen.disc(nail, ...hullAt(t * 0.94, (i + 0.22) / STRAKES), 0.0075);
  }
  if (built < STRAKES) pen.curve(light(look, frame, 0.15), 0.03, stations.filter((_, i) => i % 3 === 0).map((t) => hullAt(t, 0.98)));
  // Keel, stem and stern
  const post = dragon === 'painted' ? coat : wood.carved;
  pen.limb(post, [[-HALF + 0.24, -0.05], [-HALF + 0.05, -0.3], [-HALF - 0.05, -0.7], [-HALF + 0.03, -1.0], [-HALF + 0.17, -1.0], [-HALF + 0.17, -0.88], [-HALF + 0.09, -0.88]], [0.045, 0.05, 0.045, 0.036, 0.03, 0.022, 0.014]);
  pen.limb(post, [[HALF - 0.24, -0.05], [HALF - 0.05, -0.3], [HALF + 0.05, -0.68], [HALF + 0.05, -0.98]], [0.045, 0.05, 0.046, 0.05]);
  pen.limb(deep(look, wood.carved, 0.15), [[-HALF + 0.24, -0.02], [0, 0.0], [HALF - 0.24, -0.02]], [0.026, 0.03, 0.026]);
  if (dragon !== 'none') {
    pen.at(HALF + 0.05, -1.0, 0.4, (head) => dragonHead(head, dragon === 'painted' ? coat : light(look, wood.carved, 0.2), dragon === 'painted' ? trim : wood.carved, wood, dragon === 'painted'), 0, false, 0.034);
  }
  if (built === STRAKES) {
    // A carved panel at each end
    const cut = distinct(dragon === 'painted' ? coat : wood.planks[1], [wood.gold, look.pale, look.ink], 80);
    for (const s of [-1, 1]) {
      const [x, y] = hullAt(s * 0.8, 0.68);
      scroll(pen, cut, 0.014, x, y, 0.075, s > 0 ? 2.8 : 0.3, 1.5, s);
      scroll(pen, cut, 0.012, x - s * 0.13, y + 0.045, 0.05, s > 0 ? -0.4 : 3.6, 1.3, -s);
    }
  }
  if (shields) for (let i = 0; i < 6; i++) {
    const [x, y] = hullAt(-0.55 + i * 0.2, 0.94);
    const face = colors[i % colors.length];
    const mark = distinct(face, [look.pale, look.ink], 90);
    pen.ball(face, x, y, 0.085, 0.085, 0, 0.014);
    if (i % 3 === 0) for (const a of [0, 2.1, 4.2]) scroll(pen, mark, 0.012, ...polar(0.04, a, x, y), 0.032, a + 3.1, 1);
    else if (i % 3 === 1) for (let k = 0; k < 4; k++) pen.form(mark, (c) => {
      c.moveTo(x, y);
      c.arc(x, y, 0.08, k * 1.571, k * 1.571 + 0.785);
      c.closePath();
    }, 0);
    else pen.arc(mark, 0.018, x, y, 0.052, 0, TAU);
    pen.disc(wood.gold, x, y, 0.02);
  }
}

// ── Ships, seen from above at a slant ─────────

function drawOpenShip(pen: Pen, wood: Timber, { built, coat, trim }: Pick<Ship, 'built' | 'coat' | 'trim'>, aboard?: (pen: Pen) => void) {
  const { look } = pen;
  const rail = (t: number, side: number, grow = 1): Dot => [t * 0.98, side * 0.27 * (1 - Math.abs(t) ** 2.3) * grow - 0.12 * Math.abs(t) ** 3];
  const under = (t: number, v: number): Dot => [t * mix(0.98, 0.72, v), mix(rail(t, 1)[1], 0.44 - 0.2 * Math.abs(t) ** 2, v)];
  const planked = built > 2;
  if (planked) for (let i = 2; i >= 0; i--) pen.form(i === 0 ? coat : wood.planks[i % 2], (c) => {
    for (const t of stations) c.lineTo(...under(t, i / 3));
    for (const t of [...stations].reverse()) c.lineTo(...under(t, (i + 1.06) / 3));
    c.closePath();
  }, 0.014, wood.line);
  const plan = (c: Ctx) => {
    for (const t of stations) c.lineTo(...rail(t, -1));
    for (const t of [...stations].reverse()) c.lineTo(...rail(t, 1));
    c.closePath();
  };
  if (planked) {
    pen.form(wood.inside, plan);
    pen.clip(plan, () => {
      for (const k of [-0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75]) pen.curve(light(look, wood.inside, k < -0.4 ? 0.42 : 0.2), 0.05, stations.filter((_, i) => i % 4 === 0).map((t): Dot => [t * 0.98, rail(t, k)[1] + 0.05]));
      for (const k of [-0.62, -0.37, -0.12, 0.12, 0.37, 0.62]) pen.curve(wood.line, 0.009, stations.filter((_, i) => i % 4 === 0).map((t): Dot => [t * 0.98, rail(t, k)[1] + 0.05]));
    });
  } else {
    for (const s of [-1, 1]) pen.limb(deep(look, wood.frame, 0.2), [[s * 0.4, 0.42], [s * 0.4, 0.1]], [0.03, 0.03]);
    pen.limb(wood.carved, [[-0.96, -0.1], [-0.6, 0.16], [0, 0.24], [0.6, 0.16], [0.96, -0.1]], [0.03, 0.04, 0.045, 0.04, 0.03]);
  }
  for (const t of [-0.76, -0.56, -0.36, -0.16, 0.04, 0.24, 0.44, 0.64, 0.82]) {
    const [a, b] = [rail(t, -1), rail(t, 1)];
    const low = planked ? 0.1 : 0.2;
    pen.limb(light(look, wood.frame, planked ? 0.1 : 0.28), [a, [t * 0.96, mix(a[1], b[1], 0.35) + low * 0.8], [t * 0.96, mix(a[1], b[1], 0.75) + low * 0.8], b], [0.018, 0.024, 0.024, 0.018]);
  }
  if (planked) for (const t of [-0.46, 0.34]) pen.limb(light(look, wood.frame, 0.45), [rail(t, -0.98), rail(t, 0.98)], [0.036, 0.036]);
  aboard?.(pen);
  for (const s of [-1, 1]) pen.curve(planked ? trim : light(look, wood.frame, 0.2), 0.034, stations.filter((_, i) => i % 3 === 0).map((t) => rail(t, s)));
  for (const s of [-1, 1]) {
    pen.limb(planked ? coat : wood.carved, [[s * 0.9, 0.02], [s * 1.02, -0.2], [s * 1.06, -0.4], [s * 0.96, -0.46], [s * 0.93, -0.38]], [0.04, 0.045, 0.035, 0.028, 0.014]);
  }
}

// ── The yard ─────────

interface Folk {
  mirror?: boolean;
  size?: number;
  child?: boolean;
  woman?: boolean;
  hat?: Hat;
  /** Changes to the stance */
  pose?: Partial<Pose>;
  held?: Extras['held'];
  back?: Extras['back'];
  chest?: Extras['chest'];
}

interface Yard {
  pen: Pen;
  look: Look;
  wood: Timber;
  colors: readonly string[];
  steel: string;
  shade: string;
  /** Someone of the crew. The numbers from 10 on stay away when the crew is small. */
  person: (x: number, y: number, k: number, stance: Stance, how?: Folk) => void;
}
const TALL = 0.335;

const steam = (pen: Pen, color: string, x: number, y: number, size: number) => {
  for (const [dx, dy, r] of [[0, 0, 0.05], [0.05, -0.1, 0.07], [-0.02, -0.22, 0.085], [0.08, -0.34, 0.06]]) {
    pen.ball(color, x + dx * size, y + dy * size, r * size, r * size * 0.86, 0, 0);
    scroll(pen, withAlpha(pen.look.ink, 0.35), 0.008, x + dx * size, y + dy * size, r * size * 0.6, 2, 1.1);
  }
};

function fire(pen: Pen, x: number, y: number, size: number) {
  const { look } = pen;
  for (const s of [-1, 1]) pen.limb(look.single ? deep(look, look.brights[0], 0.5) : near(look, 22, 0.24), [[x - s * 0.1 * size, y], [x + s * 0.1 * size, y - 0.03 * size]], [0.02 * size, 0.02 * size]);
  for (const [hue, level, k] of [[10, 0.5, 1], [40, 0.74, 0.62]]) pen.blob(near(look, hue, level), [[x - 0.09 * k * size, y - 0.03 * size], [x - 0.07 * k * size, y - 0.12 * k * size], [x - 0.02 * k * size, y - 0.1 * k * size], [x + 0.01 * k * size, y - 0.24 * k * size], [x + 0.05 * k * size, y - 0.12 * k * size], [x + 0.09 * k * size, y - 0.1 * k * size], [x + 0.08 * k * size, y - 0.03 * size]], k === 1 ? 0.012 : 0);
}

const shavings = (yard: Yard, x: number, y: number, count: number, wide = 0.3) => {
  for (let i = 0; i < count; i++) scroll(yard.pen, light(yard.look, yard.wood.planks[0], 0.4), 0.013, x + Math.sin(i * 2.4) * wide, y + Math.cos(i * 3.7) * 0.05, 0.02 + (i % 3) * 0.006, i * 1.3, 1.2);
};

const mallet = (yard: Yard) => (p: Pen) => p.at(0, 0, 1, (tool) => {
  tool.line(yard.wood.frame, 0.03, [0, 0.08], [0, -0.2]);
  tool.box(light(yard.look, yard.wood.frame, 0.3), -0.1, -0.29, 0.2, 0.12, 0.02);
}, 0.35);
const chisel = (yard: Yard) => (p: Pen) => p.line(yard.steel, 0.035, [-0.02, 0.02], [0.13, -0.05]);

/** What happens beside or on a ship that stands on the beach */
type Work = (yard: Yard, rail: number) => void;
const WORK: readonly { built: number; dragon: Ship['dragon']; shields: boolean; aboard?: Work; around: Work }[] = [
  { // Ribs like a whale
    built: 1,
    dragon: 'none',
    shields: false,
    aboard: ({ person }) => person(-0.22, -0.06, 11, 'hammer'),
    around: (yard) => {
      const { person, wood, pen } = yard;
      person(-0.62, 0.14, 0, 'hammer', { held: [chisel(yard), mallet(yard)] });
      person(0.52, 0.15, 1, 'wonder', { woman: true });
      person(0.78, 0.16, 12, 'point', { child: true, mirror: true });
      pen.limb(wood.planks[0], [[-0.3, 0.17], [0.28, 0.17]], [0.03, 0.03]);
      shavings(yard, -0.5, 0.17, 7);
    },
  },
  { // Half of the planks are on
    built: 3,
    dragon: 'none',
    shields: false,
    aboard: ({ person }) => {
      person(-0.3, -0.12, 2, 'reach', { mirror: true });
      person(0.34, -0.12, 13, 'carry', { woman: true });
    },
    around: (yard) => {
      const { person, wood, pen } = yard;
      pen.limb(wood.planks[1], [[0.0, -0.34], [0.52, -0.3], [0.98, -0.42]], [0.034, 0.036, 0.034]);
      person(0.12, 0.13, 3, 'reach', { pose: { hands: [[0.14, -1.0], [0.3, -1.0]] } });
      person(0.76, 0.13, 4, 'reach', { woman: true, pose: { hands: [[-0.06, -1.0], [0.18, -1.06]] } });
      person(-0.66, 0.15, 14, 'hammer', { mirror: true, held: [chisel(yard), mallet(yard)] });
      shavings(yard, 0.4, 0.17, 6);
    },
  },
  { // The goat tests the mast
    built: 6,
    dragon: 'raw',
    shields: false,
    aboard: ({ pen, wood, person, look, colors }) => {
      pen.limb(wood.frame, [[0, -0.1], [0, -1.22]], [0.032, 0.024]);
      pen.ball(wood.carved, 0, -1.24, 0.13, 0.028);
      pen.at(0, -1.25, 0.27, (goat) => drawGoat(goat, light(look, look.single ? look.pale : near(look, 40, 0.86), 0.3), look.ink, near(look, 30, 0.6)), 0, false, 0.034);
      for (const s of [-1, 1]) pen.curve(wood.line, 0.012, [[s * 0.03, -1.16], [s * 0.36, -0.78], [s * 0.82, -0.62]]);
      pen.form(colors[1 % colors.length], (c) => {
        c.moveTo(-0.02, -1.12);
        c.quadraticCurveTo(-0.16, -1.1, -0.28, -1.18);
        c.quadraticCurveTo(-0.2, -1.05, -0.3, -0.98);
        c.quadraticCurveTo(-0.14, -0.94, -0.02, -1.0);
        c.closePath();
      }, 0.012);
      person(-0.4, -0.14, 15, 'reach');
      person(0.42, -0.14, 5, 'wave', { woman: true });
    },
    around: ({ person }) => {
      person(-0.72, 0.15, 6, 'point');
      person(0.66, 0.16, 16, 'wonder', { mirror: true, hat: 'iron' });
      person(0.88, 0.17, 17, 'wave', { child: true });
    },
  },
  { // The painters are almost done
    built: 6,
    dragon: 'painted',
    shields: true,
    aboard: ({ person }) => {
      person(-0.1, -0.14, 18, 'hello', { hat: 'iron' });
      person(0.24, -0.14, 7, 'wave', { woman: true });
    },
    around: (yard) => {
      const { person, pen, wood, look, colors } = yard;
      for (const dx of [0, 0.15]) pen.limb(wood.frame, [[0.72 + dx, 0.18], [0.84 + dx, -0.62]], [0.014, 0.014]);
      for (let i = 0; i < 6; i++) pen.line(wood.frame, 0.018, [0.735 + i * 0.018, 0.08 - i * 0.12], [0.885 + i * 0.018, 0.08 - i * 0.12]);
      person(0.82, -0.26, 8, 'climb', { pose: { hands: [[0.22, -0.7], [0.32, -1.02]] }, held: [null, (p) => {
        p.line(wood.frame, 0.026, [-0.04, 0.05], [0.08, -0.1]);
        p.ball(colors[0], 0.1, -0.13, 0.045, 0.05);
      }] });
      person(-0.6, 0.16, 9, 'kneel', { mirror: true, woman: true, held: [null, (p) => p.ball(colors[1 % colors.length], 0.03, -0.02, 0.06, 0.05)] });
      for (const [i, x] of [-0.86, -0.32].entries()) {
        pen.box(wood.planks[0], x, 0.08, 0.1, 0.09, 0.012);
        pen.ball(colors[i % colors.length], x + 0.05, 0.08, 0.05, 0.018);
      }
      void look;
    },
  },
  { // A sail for a blanket, and a dog with the mallet
    built: 5,
    dragon: 'raw',
    shields: false,
    aboard: ({ person }) => person(-0.02, -0.1, 19, 'hammer'),
    around: (yard) => {
      const { person, pen, look, wood } = yard;
      person(-0.44, 0.15, 1, 'hammer', { woman: true, held: [chisel(yard), null], pose: { hands: [[0.24, -0.8], [0.3, -0.9]] } });
      person(0.42, 0.16, 2, 'run', { mirror: true });
      pen.at(0.04, 0.17, 0.2, (p) => {
        drawDog(p, light(look, near(look, 34, 0.7), 0.2), look.ink, yard.colors[0]);
        p.line(wood.frame, 0.07, [0.86, -0.5], [0.86, -0.98]);
        p.box(light(look, wood.frame, 0.3), 0.72, -1.2, 0.3, 0.24, 0.03);
      }, 0, true, 0.045);
      person(0.84, 0.13, 20, 'wave', { child: true });
    },
  },
];

/** What happens between the ships */
const PLACES: readonly ((yard: Yard, size: number, built: number) => void)[] = [
  ({ pen, wood, person, shade, colors }, size) => { // Only the frame, with a sleeper in it
    pen.ball(shade, 0, 0.12, 0.8 * size, 0.2, 0, 0);
    pen.at(0, -0.08, 0.8 * size, (p) => drawOpenShip(p, wood, { built: 0, coat: colors[0], trim: colors[1 % colors.length] }), -0.06);
    person(0.34, 0.0, 0, 'hammer', { mirror: true });
    person(-0.5, 0.26, 11, 'carry', { woman: true });
  },
  (yard) => { // Planks bend over the steam
    const { pen, wood, person, look } = yard;
    const cloud = lerpColor(look.pale, wood.planks[0], look.night ? 0.24 : 0.06);
    steam(pen, cloud, -0.3, -0.22, 1.2);
    steam(pen, cloud, 0.2, -0.24, 1.4);
    for (const x of [-0.36, 0.3]) pen.limb(wood.frame, [[x - 0.05, 0.2], [x, -0.08], [x + 0.05, 0.2]], [0.018, 0.02, 0.018]);
    fire(pen, -0.12, 0.2, 1);
    fire(pen, 0.12, 0.21, 0.9);
    pen.limb(wood.planks[1], [[-0.72, -0.34], [-0.42, -0.14], [0, -0.08], [0.42, -0.14], [0.74, -0.36]], [0.036, 0.042, 0.042, 0.042, 0.036]);
    pen.box(wood.carved, -0.34, -0.12, 0.68, 0.13, 0.02);
    for (const x of [-0.2, 0, 0.2]) pen.line(wood.line, 0.01, [x, -0.11], [x, 0.0]);
    person(-0.78, 0.18, 1, 'pull', { pose: { hands: [[0.16, -1.2], [0.24, -1.12]], mood: 'puff' } });
    person(0.8, 0.18, 2, 'pull', { woman: true, mirror: true, pose: { hands: [[0.14, -1.24], [0.22, -1.16]], mood: 'puff' } });
  },
  ({ pen, wood, person, look, colors, steel }) => { // Porridge in a helmet
    for (const s of [-1, 1]) pen.line(wood.frame, 0.024, [s * 0.2, 0.2], [0, -0.42]);
    pen.line(look.ink, 0.012, [0, -0.4], [0, -0.16]);
    fire(pen, 0, 0.21, 1);
    pen.blob(lerpColor(look.ink, look.pale, 0.2), [[-0.17, -0.14], [0.17, -0.14], [0.17, 0.0], [0.08, 0.09], [-0.08, 0.09], [-0.17, 0.0]]);
    pen.ball(light(look, near(look, 44, 0.8), 0.4), 0, -0.14, 0.17, 0.04);
    for (const [x, r] of [[-0.06, 0.02], [0.05, 0.026]]) pen.arc(near(look, 40, 0.6), 0.01, x, -0.14, r, Math.PI, TAU);
    person(-0.36, 0.2, 3, 'carry', { hat: 'scarf', woman: true, pose: { hands: [[0.2, -0.86], [0.4, -0.76]], mood: 'laugh' }, held: [(p) => {
      p.line(wood.frame, 0.03, [0, 0], [0.28, 0.16]);
      p.ball(wood.frame, 0.32, 0.18, 0.06, 0.05);
    }, null] });
    const bowl = (p: Pen) => p.at(0.02, 0.0, 1, (h) => {
      h.form(steel, (c) => {
        c.moveTo(-0.13, -0.04);
        c.bezierCurveTo(-0.13, 0.16, 0.13, 0.16, 0.13, -0.04);
        c.closePath();
      });
      h.ball(light(look, near(look, 44, 0.8), 0.4), 0, -0.05, 0.13, 0.045);
      h.limb(light(look, steel, 0.4), [[0.13, -0.05], [0.24, -0.1]], [0.024, 0.016]);
    });
    person(0.38, 0.2, 4, 'carry', { mirror: true, held: [null, bowl], pose: { mood: 'laugh' } });
    person(0.62, 0.22, 12, 'carry', { mirror: true, hat: 'iron', held: [null, (p) => p.line(wood.frame, 0.03, [-0.04, 0.05], [0.1, -0.16])] });
    person(0.84, 0.2, 13, 'wonder', { mirror: true, woman: true });
    void colors;
  },
  ({ pen, wood, person, shade, colors }, size) => { // From above, planks and benches
    pen.ball(shade, 0, 0.2, 0.84 * size, 0.2, 0, 0);
    pen.at(0, -0.06, 0.82 * size, (p) => drawOpenShip(p, wood, { built: 6, coat: colors[2 % colors.length], trim: wood.gold }, () => undefined), 0.07);
    person(0.02, 0.0, 5, 'lie', { size: 1.05 });
    person(-0.62, 0.3, 14, 'point', { woman: true });
  },
  (yard) => { // The dragon is far too friendly
    const { pen, wood, person, look } = yard;
    for (const x of [-0.24, 0.16]) {
      pen.limb(wood.frame, [[x - 0.1, 0.2], [x, -0.06], [x + 0.1, 0.2]], [0.02, 0.024, 0.02]);
    }
    pen.limb(wood.carved, [[-0.56, -0.06], [-0.2, -0.1], [0.06, -0.12], [0.12, -0.3]], [0.06, 0.07, 0.08, 0.075]);
    pen.at(0.12, -0.34, 0.56, (head) => dragonHead(head, light(look, wood.carved, 0.24), wood.planks[1], wood, false), 0, false, 0.03);
    person(0.82, 0.2, 6, 'hammer', { mirror: true, held: [chisel(yard), mallet(yard)] });
    person(-0.42, 0.24, 7, 'wonder', { woman: true });
    shavings(yard, 0.4, 0.22, 10, 0.4);
  },
  ({ pen, wood, person, look, colors, shade }) => { // The best boat of all was made by a child
    pen.ball(shade, 0.02, 0.2, 0.44, 0.06, 0, 0);
    pen.at(0, 0.14, 0.42, (p) => {
      drawShip(p, { ...wood, line: wood.line }, {
        built: 6,
        dragon: 'painted',
        shields: true,
        coat: colors[0],
        trim: wood.gold,
        aboard: (deck) => {
          deck.limb(wood.frame, [[0, -0.1], [0, -1.86]], [0.035, 0.028]);
          const sail = (c: Ctx) => {
            c.moveTo(-0.7, -1.72);
            c.quadraticCurveTo(0, -1.62, 0.7, -1.72);
            c.quadraticCurveTo(0.86, -1.1, 0.66, -0.68);
            c.quadraticCurveTo(0, -0.5, -0.66, -0.68);
            c.quadraticCurveTo(-0.86, -1.1, -0.7, -1.72);
          };
          deck.form(look.pale, sail, 0.03);
          deck.clip(sail, () => {
            for (const x of [-0.72, -0.24, 0.24, 0.72]) deck.flat(colors[1 % colors.length], x - 0.12, -1.8, 0.24, 1.4);
          });
          deck.limb(wood.frame, [[-0.78, -1.74], [0.78, -1.74]], [0.032, 0.032]);
        },
      }, colors);
    }, 0, false, 0.034);
    person(-0.6, 0.2, 8, 'hello', { child: true, size: 0.9 });
    person(0.62, 0.2, 9, 'wonder', { mirror: true });
    person(0.84, 0.22, 15, 'wonder', { mirror: true, woman: true });
    person(-0.82, 0.18, 16, 'wonder');
  },
  (yard) => { // An axe makes a plank
    const { pen, wood, person, steel } = yard;
    pen.limb(wood.carved, [[-0.44, 0.1], [0.5, 0.08]], [0.085, 0.085]);
    pen.ball(light(yard.look, wood.carved, 0.5), 0.52, 0.08, 0.05, 0.085);
    pen.arc(wood.carved, 0.012, 0.52, 0.08, 0.03, 0, TAU);
    pen.flat(light(yard.look, wood.planks[0], 0.35), -0.4, 0.01, 0.8, 0.045, 0.02);
    person(-0.12, 0.02, 0, 'hammer', { held: [null, (p) => p.at(0, 0, 1, (axe) => {
      axe.line(wood.frame, 0.035, [-0.02, 0.1], [0.06, -0.34]);
      axe.form(steel, (c) => {
        c.moveTo(0.03, -0.36);
        c.quadraticCurveTo(0.16, -0.4, 0.24, -0.48);
        c.quadraticCurveTo(0.3, -0.32, 0.24, -0.18);
        c.quadraticCurveTo(0.16, -0.26, 0.04, -0.26);
        c.closePath();
      });
    }, 0.2)] });
    person(0.66, 0.22, 1, 'sit', { mirror: true, woman: true, held: [null, (p) => {
      for (let i = 0; i < 3; i++) p.arc(wood.gold, 0.028, 0.06, 0.02, 0.05 + i * 0.045, 0, TAU);
    }] });
    shavings(yard, 0, 0.22, 11, 0.45);
  },
  ({ pen, wood, person, shade, colors, look }, size) => { // From above, painted, a cat has moved in
    pen.ball(shade, 0, 0.2, 0.84 * size, 0.2, 0, 0);
    pen.at(0, -0.06, 0.82 * size, (p) => drawOpenShip(p, wood, { built: 6, coat: colors[0], trim: look.pale }, (deck) => {
      deck.at(0.02, 0.16, 0.34, (cat) => drawCat(cat, light(look, near(look, 26, 0.62), 0.1), deep(look, near(look, 20, 0.4), 0.5), 'sleep'), 0, false, 0.04);
    }), -0.05, true);
    person(0.68, 0.3, 2, 'kneel', { mirror: true, woman: true });
    person(-0.76, 0.12, 17, 'walk');
  },
  ({ pen, wood, person, look }) => { // A long plank and its passenger
    person(-0.46, 0.18, 3, 'walk', { pose: { hands: [[0.08, -0.98], [0.02, -0.96]] } });
    person(0.44, 0.18, 4, 'walk', { woman: true, pose: { hands: [[0.08, -0.98], [0.02, -0.96]] } });
    pen.limb(wood.planks[0], [[-0.86, -0.13], [0, -0.1], [0.86, -0.14]], [0.034, 0.036, 0.034]);
    pen.at(-0.02, -0.13, 0.21, (cat) => drawCat(cat, look.night ? light(look, look.ink, 0.72) : deep(look, look.pale, 0.72), look.night ? look.ink : look.pale, 'sit'), 0, false, 0.05);
  },
];

function fir(pen: Pen, green: string, trunk: string, x: number, y: number, size: number) {
  const { look } = pen;
  pen.at(x, y, size, (p) => {
    p.box(trunk, -0.035, -0.12, 0.07, 0.14, 0.01);
    for (let i = 0; i < 4; i++) {
      const [w, top, low] = [0.25 - i * 0.05, -0.34 - i * 0.17, -0.09 - i * 0.16];
      const tone = lerpColor(green, i % 2 ? look.pale : look.ink, 0.13);
      p.form(tone, (c) => {
        c.moveTo(0, top - 0.06);
        c.quadraticCurveTo(w * 0.42, low - 0.09, w, low);
        c.quadraticCurveTo(w * 0.72, low + 0.045, w * 0.42, low + 0.008);
        c.quadraticCurveTo(0, low + 0.07, -w * 0.42, low + 0.008);
        c.quadraticCurveTo(-w * 0.72, low + 0.045, -w, low);
        c.quadraticCurveTo(-w * 0.42, low - 0.09, 0, top - 0.06);
      });
    }
  });
}

// scheme-mode: semantic — bg for the beach, foregrounds for wood, water, firs and tunics
export const vikingShipBuilders: PatternGenerator = {
  name: 'viking-ship-builders',
  displayName: 'Viking Ship Builders',
  description:
    'A shipyard in the fjord: ribs stand on the beach like whales, planks bend over steam, a goat tests the mast, the dragon turns out too friendly, porridge is served in a helmet and a child has built the best boat.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shipSize = getParam(options, paramDefs, 'shipSize');
    const building = getParam(options, paramDefs, 'building');
    const crew = getParam(options, paramDefs, 'crew');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.335, 70);
    const [slideX, slideY, firstShip, firstPlace, firstHue, waveRoll] = rolls(forkRand(rand), 6);
    const shipAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);
    const treeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Colours
    const flat = (onLight: number, onDark: number) => toned(look, look.brights[0], night ? onDark : onLight);
    const sand = single ? (night ? toned(look, bg, 0.13) : lerpColor(bg, look.brights[0], 0.1)) : night ? toned(look, lerpColor(bg, near(look, 36, 0.5), 0.45), 0.17) : lerpColor(bg, near(look, 40, 0.76), 0.34);
    const water = single ? flat(0.56, 0.34) : near(look, 208, night ? 0.34 : 0.4);
    const foam = lerpColor(water, pale, 0.78);
    const oak = single ? flat(0.42, 0.62) : lerpColor(near(look, 12, 0.5), near(look, 42, 0.62), 0.55);
    const wood: Timber = {
      planks: [lerpColor(oak, pale, night ? 0.16 : 0.26), lerpColor(oak, ink, night ? 0.1 : 0.12)],
      frame: lerpColor(oak, ink, night ? 0.16 : 0.24),
      inside: lerpColor(oak, ink, 0.48),
      carved: lerpColor(oak, ink, 0.04),
      line: lerpColor(ink, oak, 0.12),
      gold: single ? pale : near(look, 46, 0.76),
    };
    const colors = (single ? [flat(0.24, 0.8), flat(0.66, 0.46), flat(0.4, 0.62)] : look.brights).map((color) => toned(look, color, night ? 0.56 : single ? 0.36 : 0.46));
    const cloth = colors.map((color, i) => toned(look, color, i % 2 ? 0.66 : night ? 0.52 : 0.42));
    const green = single ? flat(0.34, 0.5) : near(look, 150, night ? 0.46 : 0.4);
    const steel = lerpColor(lerpColor(ink, pale, 0.62), water, 0.22);
    const shade = withAlpha(ink, night ? 0.5 : 0.2);

    const period = 2.56;
    const [offX, offY] = [(slideX - 0.5) * 2.4, (slideY - 0.5) * 0.5 - 1.42];
    const shore = (x: number, row: number, side: number) => offY + row * period + side * 0.2 + Math.sin(x * 1.15 + row * 2.1 + waveRoll * 6) * 0.1 + Math.sin(x * 2.7 + side + row) * 0.02;
    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / period) - 1, Math.ceil((halfY - offY) / period)];
    const reach = halfX + 0.1;

    // The beach has darker bands of wet sand and ripples
    pen.flat(sand, -reach, -halfY - 0.1, reach * 2, halfY * 2 + 0.2);
    const things: { y: number; draw: () => void }[] = [];
    const yardAt = (row: number, col: number, spot: Pen): Yard => ({
      pen: spot,
      look,
      wood,
      colors,
      steel,
      shade,
      person: (x, y, k, stance, { mirror = false, size = 1, child = false, woman = false, hat, pose, held, back, chest } = {}) => {
        const own = crewAt(row, col, k);
        const [there, beard, hatRoll, brooch] = rolls(own, 4);
        const wear = wearOf(look, own, sand, cloth);
        if (k >= 10 && there > crew) return;
        wear.legs = woman ? 'skirt' : 'tunic';
        wear.sleeve = 0.95;
        wear.child = child;
        wear.hat = hat ?? (woman && hatRoll < 0.45 ? 'scarf' : !woman && hatRoll < 0.2 ? 'band' : 'none');
        if (hat === 'iron') wear.hatColor = steel;
        if (woman && !child) wear.style = [1, 2, 5, 3][Math.floor(beard * 4)];
        else if (!child) wear.style = beard < 0.5 ? 6 : beard < 0.75 ? 0 : 1;
        wear.cloth = 1 + Math.floor(brooch * 4);
        const apron = (p: Pen) => {
          for (const s of [-1, 1]) {
            p.line(wear.low, 0.03, [s * 0.05, 0.02], [s * 0.055, 0.16]);
            p.ball(wood.gold, s * 0.05, 0.1, 0.02, 0.026);
          }
          p.curve(wood.gold, 0.012, [[-0.05, 0.11], [0, 0.15], [0.05, 0.11]]);
        };
        spot.disc(shade, x, y, 0.07 * size, 0.014);
        spot.at(x, y, TALL * size * (child ? 0.78 : 1), (p) => drawPerson(p, wear, { ...STANCES[stance], ...pose }, { held, back, chest: chest ?? (woman ? apron : undefined) }), 0, mirror, 0.045);
      },
    });

    for (let row = firstRow; row <= lastRow; row++) {
      const base = offY + row * period;
      const lap = (side: number, more: number) => (c: Ctx) => {
        for (let x = -reach; x <= reach + 0.1; x += 0.1) c.lineTo(x, shore(x, row, -1) - side - more);
        for (let x = reach + 0.1; x >= -reach; x -= 0.1) c.lineTo(x, shore(x, row, 1) + side + more);
        c.closePath();
      };
      pen.form(lerpColor(sand, ink, night ? 0.28 : 0.1), lap(0.06, 0.035), 0);
      pen.form(foam, lap(0.03, 0), 0);
      pen.form(water, lap(0, 0), 0);
      // Rolled waves
      const pitch = 0.42;
      for (let i = Math.floor((-reach - offX) / pitch) - 1; i * pitch + offX < reach + 0.3; i++) {
        const x = offX + i * pitch;
        const y = shore(x, row, 0) + (wrap(i, 2) ? 0.07 : -0.03);
        const tone = wrap(i, 2) ? lerpColor(water, pale, 0.34) : foam;
        scroll(pen, tone, 0.018, x, y, 0.075, Math.PI * 0.9, 1.5);
        pen.curve(tone, 0.018, [polar(0.075, Math.PI * 0.9, x, y), [x - 0.13, y + 0.1], [x - 0.3, y + 0.07]]);
      }
      // Firs along the shore
      for (let i = Math.floor((-reach - offX) / 0.17) - 2; i * 0.17 + offX < reach + 0.4; i++) {
        const [there, size, dy, side] = rolls(treeAt(row, i), 4);
        const clump = Math.sin(i * 0.52 + row * 1.7 + firstHue * 6);
        const x = offX + (i + side) * 0.17;
        if (clump > 0.2 && there < 0.8) {
          const y = shore(x, row, 1) + 0.13 + dy * 0.12;
          things.push({ y, draw: () => fir(pen, lerpColor(green, ink, dy * 0.2), wood.frame, x, y, 0.62 + size * 0.42) });
        } else if (there < 0.5) {
          // Stones and grass of the beach
          const [gx, gy] = [x + side * 0.3, shore(x, row, 1) + 0.12 + (dy * 7 % 1) * (period - 0.75)];
          things.push({ y: gy - 0.3, draw: () => {
            if (size < 0.45) for (const [ox, r] of [[0, 0.036], [0.06, 0.024]]) pen.ball(lerpColor(sand, ink, 0.24 + side * 0.12), gx + ox, gy + ox * 0.2, r, r * 0.66);
            else for (const k of [-1, 0, 1]) pen.curve(lerpColor(green, sand, 0.3), 0.012, [[gx, gy], [gx + k * 0.02, gy - 0.05], [gx + k * 0.05, gy - 0.08 - (k ? 0 : 0.02)]]);
          } });
        }
      }

      // Ships from the side
      const stepA = 2.62;
      const shiftA = offX + wrap(row, 2) * 1.31;
      for (let col = Math.floor((-reach - shiftA) / stepA) - 1; col * stepA + shiftA < reach + 1.4; col++) {
        const [dx, dy, lean, hue] = rolls(shipAt(row, col, 0), 4);
        const x = shiftA + col * stepA + (dx - 0.5) * 0.24;
        const y = base + 1.36 + (dy - 0.5) * 0.12;
        const work = WORK[wrap(col * 2 + row * 3 + Math.floor(firstShip * WORK.length), WORK.length)];
        const built = Math.max(0, Math.min(STRAKES, work.built + Math.round((building - 0.5) * 9)));
        const dragon = work.dragon === 'none' ? (built === STRAKES ? 'raw' : 'none') : building > 0.8 ? 'painted' : building < 0.2 ? 'none' : work.dragon;
        const at = Math.floor(hue * colors.length);
        things.push({ y, draw: () => pen.at(x, y, 1, (spot) => {
          spot.disc(shade, 0, 0.09, 0.95 * shipSize, 0.09);
          const yard = yardAt(row, col, spot);
          spot.at(0, 0, shipSize, (hull) => {
            drawShip(hull, wood, {
              built,
              dragon,
              shields: work.shields || (building > 0.7 && built === STRAKES),
              coat: colors[at],
              trim: distinct(colors[at], [colors[(at + 1) % colors.length], wood.gold, pale], 80),
              aboard: (deck) => work.aboard?.({ ...yardAt(row, col, deck) }, 0),
            }, colors);
          }, (lean - 0.5) * 0.05);
          work.around(yard, 0);
        }, 0, wrap(col + row, 2) === 1) });
      }

      // Work places and ships from above
      const stepB = 1.94;
      const shiftB = offX * 0.7 + wrap(row, 2) * 0.9 + 0.4;
      for (let col = Math.floor((-reach - shiftB) / stepB) - 1; col * stepB + shiftB < reach + 1.2; col++) {
        const [dx, dy, turn] = rolls(shipAt(row, col, 1), 3);
        const x = shiftB + col * stepB + (dx - 0.5) * 0.12;
        const y = base + 2.0 + (dy - 0.5) * 0.08;
        const place = PLACES[wrap(col * 4 + row * 2 + Math.floor(firstPlace * PLACES.length), PLACES.length)];
        const [near1, near2, near3] = rolls(shipAt(row, col, 2), 3);
        const gap = x + stepB * 0.5;
        for (const [fx, fy, size] of [[gap - 0.04, y - 0.12, 0.62 + near1 * 0.22], [gap + 0.12, y - 0.02, 0.44 + near2 * 0.16]]) {
          if (near3 < 0.55) things.push({ y: fy, draw: () => fir(pen, lerpColor(green, ink, near2 * 0.2), wood.frame, fx, fy, size) });
        }
        things.push({ y, draw: () => pen.at(x, y, 0.98, (spot) => place(yardAt(row, col + 500, spot), shipSize, building), 0, turn < 0.5) });
      }
    }
    things.sort((a, b) => a.y - b.y);
    for (const { draw } of things) draw();
    ctx.restore();
  },
};
