import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'beadSize', label: 'Bead Size', min: 0.8, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pictures', label: 'Pictures', min: 0.6, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'passers', label: 'Passers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.9 },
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

type Tone = 'k' | 'w' | 'r' | 'o' | 'y' | 'g' | 'd' | 'c' | 'n' | 'p' | 'v' | 't';
type Tones = Record<Tone, string>;
interface Kit {
  look: Look;
  ink: string;
  wood: string;
  steel: string;
  tones: Tones;
  clothes: readonly string[];
}

// ── Pictures in beads, on a field of 10 by 16 ─────────

type Shape = readonly [Tone, (x: number, y: number) => boolean];
const round = (tone: Tone, x: number, y: number, rx: number, ry = rx): Shape => [tone, (u, v) => ((u - x) / rx) ** 2 + ((v - y) / ry) ** 2 <= 1];
const block = (tone: Tone, x: number, y: number, w: number, h: number): Shape => [tone, (u, v) => u >= x && u <= x + w && v >= y && v <= y + h];
const patch = (tone: Tone, ...dots: Dot[]): Shape => [tone, (u, v) => {
  let inside = false;
  dots.forEach(([x1, y1], i) => {
    const [x0, y0] = dots[wrap(i - 1, dots.length)];
    if (y1 > v !== y0 > v && u < ((x0 - x1) * (v - y1)) / (y0 - y1) + x1) inside = !inside;
  });
  return inside;
}];
const band = (tone: Tone, r: number, ...dots: Dot[]): Shape => [tone, (u, v) => dots.some(([x1, y1], i) => {
  if (!i) return false;
  const [x0, y0] = dots[i - 1];
  const t = Math.max(0, Math.min(1, ((u - x0) * (x1 - x0) + (v - y0) * (y1 - y0)) / ((x1 - x0) ** 2 + (y1 - y0) ** 2)));
  return Math.hypot(u - mix(x0, x1, t), v - mix(y0, y1, t)) <= r;
})];
const both = (make: (side: number) => Shape): Shape[] => [make(-1), make(1)];

const PICTURES: readonly (readonly [Tone, ...Shape[]])[] = [
  ['c', // A parrot
    round('g', 0.6, 2, 2.2, 1.5), round('g', 9.6, 14.6, 2.4, 1.6),
    patch('n', [3.4, 10], [5.8, 10], [5.1, 15.6], [4, 15.6]), patch('r', [4.6, 10], [6.4, 10], [6.3, 14.6], [5.4, 14.6]),
    round('r', 5, 7.6, 2.5, 3.7), round('r', 5.3, 3.8, 2.1, 2.1),
    patch('y', [2.4, 6], [4.6, 5.4], [4.9, 8], [3.6, 9]), patch('g', [2.5, 7.6], [4.8, 7.4], [4.4, 9.8], [3.4, 10.4]), patch('n', [2.9, 9.4], [4.6, 9], [4, 12.4], [3.3, 12]),
    round('w', 6.2, 3.7, 1.15, 1.0), round('k', 6.1, 3.5, 0.45), patch('k', [6.9, 3.1], [8.8, 3.7], [8.4, 5.8], [7, 4.9]),
    band('t', 0.5, [0, 11.6], [10, 10.9])],
  ['o', // A bay with a palm
    round('y', 6.6, 6.2, 2.3), block('n', 0, 8.6, 10, 3.6), block('y', 5.2, 9.2, 2.8, 0.6), block('y', 5.8, 10.6, 1.8, 0.6),
    patch('w', [7.6, 6.9], [7.6, 9], [9.4, 9]), block('r', 7, 9, 2.6, 0.6),
    round('w', 2.4, 15.4, 7, 3.2), band('t', 0.55, [2.6, 14], [2.9, 9], [3.9, 4.4]),
    band('d', 0.55, [3.9, 4], [1.6, 3.6], [0.4, 5.6]), band('d', 0.55, [3.9, 4], [2.6, 1.8], [1, 1.4]), band('d', 0.55, [3.9, 4], [5.8, 1.6], [7.6, 2]), band('d', 0.55, [3.9, 4], [6, 3.8], [7, 5.6]),
    round('t', 3.4, 4.9, 0.6), round('t', 4.4, 5, 0.6)],
  ['d', // A tiger
    ...both((s) => round('o', 5 + s * 2.9, 4.2, 1.5)), ...both((s) => round('p', 5 + s * 2.9, 4.3, 0.75)),
    round('o', 5, 8, 4.2, 4.3), ...both((s) => round('w', 5 + s * 1.5, 10.2, 1.8, 1.6)), round('w', 5, 11.6, 1.5, 1.2),
    ...both((s) => round('y', 5 + s * 1.85, 7.3, 1.3, 1.1)), ...both((s) => round('k', 5 + s * 1.65, 7.4, 0.62)),
    block('k', 4.65, 3.6, 0.7, 2.2), ...both((s) => band('k', 0.32, [5 + s * 1.5, 4.4], [5 + s * 1.3, 5.6])),
    ...both((s) => band('k', 0.34, [5 + s * 4.3, 7.2], [5 + s * 3.2, 7.5])), ...both((s) => band('k', 0.34, [5 + s * 4.2, 9.2], [5 + s * 3.3, 9.1])),
    patch('p', [4.1, 8.8], [5.9, 8.8], [5, 10]), band('k', 0.3, [5, 9.8], [5, 10.7]), ...both((s) => band('k', 0.3, [5, 10.9], [5 + s * 1.2, 11.2])),
    ...both((s) => band('g', 0.5, [5 + s * 4.6, 16], [5 + s * 3.4, 13.4])), band('g', 0.5, [4.2, 16], [5.2, 14])],
  ['w', // Fruit
    block('r', 0, 13.8, 10, 2.2), ...[0.6, 2.6, 4.6, 6.6, 8.6].map((x) => block('w', x, 14.6, 1, 0.9)),
    band('d', 0.45, [5.1, 4], [4.2, 1.2]), band('d', 0.45, [5.1, 4], [6.2, 1.3]), band('d', 0.45, [5.2, 4], [5.2, 0.8]), round('o', 5.2, 6, 1.8, 2.6),
    ...[4.4, 6, 5.2, 4.4, 6].map((x, i) => round('t', x, 4.6 + Math.floor((i + 1) / 2) * 1.0, 0.33)),
    band('y', 0.75, [9, 5.4], [8.6, 7.6], [6.8, 9]), round('r', 2.7, 7.8, 1.9), band('t', 0.25, [2.7, 6.4], [3, 5.2]), round('g', 7.2, 9, 1.5), ...[4, 5, 6, 4.5, 5.5].map((x, i) => round('v', x, i < 3 ? 8.6 : 9.6, 0.72)),
    patch('n', [0.6, 9.6], [9.4, 9.6], [7.6, 13], [2.4, 13]), block('n', 3.4, 12.8, 3.2, 1.1), band('y', 0.35, [1.8, 10.9], [3.4, 11.7], [5, 10.9], [6.6, 11.7], [8.2, 10.9])],
  ['n', // A goldfish
    band('g', 0.5, [1.2, 16], [0.8, 13], [1.8, 11]), band('g', 0.5, [8.6, 16], [9.2, 12.6], [8.4, 10]), band('d', 0.5, [7, 16], [7.2, 13.6]),
    patch('o', [6.2, 7.4], [9.6, 3.6], [8.6, 7.4], [9.8, 11.4]), patch('r', [3, 5.4], [5, 2.6], [6.8, 5.6]), round('o', 4.2, 7.4, 3.3, 2.7), round('w', 4.4, 9, 2, 0.85),
    band('r', 0.3, [5, 5.4], [5.6, 7.2], [5, 9.2]), round('w', 2.7, 6.6, 0.95), round('k', 2.6, 6.7, 0.48), patch('r', [4, 7.6], [5.4, 8.6], [4.2, 9.8]),
    round('c', 1, 4, 0.65), round('c', 2, 2, 0.75), round('c', 1.1, 0.9, 0.4), block('t', 0, 15.2, 10, 1)],
  ['c', // A sunflower
    round('w', 1.6, 1.4, 1.8, 0.8), band('d', 0.5, [5, 8], [5.2, 16]), round('g', 3, 12.4, 1.9, 1), round('g', 7.3, 13.4, 1.9, 1),
    ...Array.from({ length: 10 }, (_, k): Shape => round(k % 2 ? 'o' : 'y', 5 + Math.cos(k * 0.6283) * 3.1, 6 + Math.sin(k * 0.6283) * 3.1, 1.25)),
    round('t', 5, 6, 2.2), round('k', 5, 6, 1.1), block('g', 0, 15, 10, 1)],
  ['v', // A mountain in the night
    round('y', 7, 3.4, 1.9), round('v', 6, 2.8, 1.6), ...([[1.4, 1.6], [3.6, 3.6], [4.4, 0.9], [9.2, 6.4], [1, 5.6]] as const).map(([x, y]) => round('w', x, y, 0.42)),
    patch('n', [-1, 11.4], [3.6, 4.8], [8, 11.4]), patch('w', [2.1, 7], [3.6, 4.8], [5.1, 7], [4.3, 6.8], [3.6, 7.8], [2.9, 6.8]), patch('d', [4, 11.4], [7.8, 7.4], [11, 11.4]),
    block('c', 0, 11.2, 10, 4.8), block('w', 5.8, 12.2, 2.6, 0.5), block('w', 6.4, 13.6, 1.6, 0.5), patch('r', [1.2, 13.2], [4.4, 13.2], [3.8, 14.4], [1.8, 14.4]), patch('w', [2.8, 9.8], [2.8, 12.9], [4.4, 12.9])],
  ['g', // A flamingo
    round('y', 2, 2.4, 1.3), block('c', 0, 13, 10, 3), block('w', 1, 14.4, 2.4, 0.5), block('w', 6.6, 15, 2.4, 0.5),
    band('r', 0.27, [5.2, 9], [5.3, 14.4]), band('r', 0.27, [6.2, 9], [7.8, 11], [5.6, 12]),
    round('p', 5.8, 8, 2.9, 2), patch('p', [7.6, 6.8], [9.6, 7.4], [8, 9.4]), patch('r', [5, 7.4], [8.6, 7.6], [6.6, 9.2]),
    band('p', 0.55, [3.4, 7.6], [2.8, 6], [4.6, 4.6], [4.4, 3], [3.4, 2.8]), round('p', 3.7, 3, 1.05), round('k', 3.5, 2.8, 0.36), patch('w', [2.8, 2.9], [3, 4], [2, 4.4]), patch('k', [2.5, 3.8], [2.2, 5.2], [1.5, 4.2]),
    ...both((s) => band('d', 0.4, [5 + s * 4.4, 13.4], [5 + s * 4.3, 9.6]))],
];

// ── The curtain ─────────

const [HALF, HIGH] = [0.45, 1.44];
interface Gap {
  c: number;
  /** Room to the left and to the right */
  left: number;
  right: number;
  /** Where it starts to open, and where it closes again if it does */
  from: number;
  to?: number;
  /** The strings fly after someone */
  fly?: number;
}
function curtain(p: Pen, kit: Kit, picture: number, plain: boolean, beads: number, gap: Gap | null, sway: number) {
  const { ctx } = p;
  const cols = Math.round((HALF * 2) / (0.044 * beads));
  const pitch = (HALF * 2) / cols;
  const rows = Math.floor(HIGH / pitch);
  const [ground, ...shapes] = PICTURES[wrap(picture, PICTURES.length)];
  const place = (x: number, t: number): number => {
    let at = x + Math.sin(t * 3 + sway) * 0.008 * t;
    if (!gap) return at;
    const y = t * HIGH;
    const open = gap.to === undefined ? Math.max(0, Math.min(1, (y - gap.from) / 0.24)) : Math.max(0, 1 - Math.abs(y - (gap.from + gap.to) / 2) / ((gap.to - gap.from) / 2));
    const ease = open * open * (3 - 2 * open);
    if (gap.fly) at += gap.fly * t * t * (0.7 + 0.5 * Math.sin((x + HALF) * 7));
    const edge = HALF + 0.01;
    if (x < gap.c) return mix(at, -edge + ((x + edge) * (gap.c - gap.left + edge)) / (gap.c + edge), ease);
    return mix(at, edge - ((edge - x) * (edge - gap.c - gap.right)) / (edge - gap.c), ease);
  };
  const spots = new Map<Tone, Dot[]>();
  ctx.strokeStyle = kit.ink;
  ctx.lineWidth = 0.008;
  ctx.beginPath();
  for (let i = 0; i < cols; i++) {
    const x = -HALF + (i + 0.5) * pitch;
    const count = rows - (i % 2);
    for (let j = 0; j < count; j++) {
      const t = (j + 0.5 + (i % 2) * 0.5) / rows;
      const [u, v] = [((x + HALF) / (HALF * 2)) * 10, t * 16];
      let tone: Tone = ground;
      if (plain) tone = (['r', 'w', 'n', 'y', 'g', 'w'] as const)[wrap(Math.floor((v + Math.abs(wrap(u + 1.25, 5) - 2.5) * 1.1 + picture) / 1.9), 6)];
      else for (const [color, inside] of shapes) if (inside(u, v)) tone = color;
      const spot: Dot = [place(x, t), -HIGH + t * HIGH];
      if (j) ctx.lineTo(...spot);
      else ctx.moveTo(...spot);
      const list = spots.get(tone);
      if (list) list.push(spot);
      else spots.set(tone, [spot]);
    }
  }
  ctx.stroke();
  // Round beads, barrels and cut stones
  const FORMS: Record<Tone, number> = { k: 0, w: 0, r: 0, o: 0, y: 2, g: 1, d: 1, c: 1, n: 1, p: 0, v: 2, t: 1 };
  const trace = (tone: Tone, [x, y]: Dot, more: number) => {
    const r = pitch * 0.48 + more;
    if (FORMS[tone] === 0) {
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    } else if (FORMS[tone] === 1) ctx.roundRect(x - r * 0.88, y - r, r * 1.76, r * 2, r * 0.35);
    else {
      const [a, b] = [r * 1.08, r * 0.45];
      ctx.moveTo(x - b, y - a);
      for (const [dx, dy] of [[b, -a], [a, -b], [a, b], [b, a], [-b, a], [-a, b], [-a, -b]] as const) ctx.lineTo(x + dx, y + dy);
      ctx.closePath();
    }
  };
  if (pitch * p.pixel > 5) {
    ctx.fillStyle = lerpColor(kit.ink, kit.look.pale, 0.06);
    ctx.beginPath();
    for (const [tone, list] of spots) for (const spot of list) trace(tone, spot, pitch * 0.1);
    ctx.fill();
  }
  for (const [tone, list] of spots) {
    ctx.fillStyle = kit.tones[tone];
    ctx.beginPath();
    for (const spot of list) trace(tone, spot, 0);
    ctx.fill();
  }
  if (pitch * p.pixel > 8) {
    ctx.fillStyle = withAlpha(kit.look.pale, 0.42);
    ctx.beginPath();
    for (const list of spots.values()) for (const [x, y] of list) ctx.rect(x - pitch * 0.26, y - pitch * 0.26, pitch * 0.18, pitch * 0.18);
    ctx.fill();
  }
}

// ── Who walks through. They walk to the right, the feet at y = 0 ─────────

interface Scene {
  p: Pen;
  kit: Kit;
  wear: Wear;
  n: number;
}
const TALL = 1.12;
const WALK: Pose = { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.2, -0.56], [0.16, -0.5]], feet: [[-0.17, -0.02], [0.17, 0]], face: 1 };
const person = ({ p, wear }: Scene, pose: Pose, extra: Extras = {}, x = 0) => p.at(x, 0, wear.child ? 0.8 : TALL, (q) => drawPerson(q, wear, { mood: 'smile', ...pose }, extra), 0, false, 0.017);
function runner(scene: Scene) {
  person(scene, { hip: [-0.02, -0.44], neck: [0.06, -0.74], hands: [[0.3, -0.72], [-0.22, -0.74]], feet: [[-0.3, -0.2], [0.27, -0.03]], arms: [-1, 1], legs: [-1, -1], face: 1, mood: 'laugh' }, {
    held: [(q) => { // A paper windmill
      q.line(scene.kit.wood, 0.02, [0, 0.05], [0.03, -0.16]);
      for (let k = 0; k < 4; k++) q.poly(scene.kit.tones[(['r', 'y', 'c', 'w'] as const)[k]], [[0.03, -0.18], polar(0.13, k * 1.571 + 0.2, 0.03, -0.18), polar(0.1, k * 1.571 + 0.95, 0.03, -0.18)]);
      q.disc(scene.kit.ink, 0.03, -0.18, 0.016);
    }, null],
  });
}
interface Act {
  gap: Gap;
  /** Half of them is still behind the beads */
  half: boolean;
  child?: boolean;
  wear?: Partial<Wear>;
  draw: (scene: Scene) => void;
}
const upright = (right = 0.17): Gap => ({ c: 0, left: 0.0, right, from: 0.22 });
const ACTS: readonly (Act | null)[] = [
  { // Half a trumpet player
    gap: upright(0.2),
    half: true,
    wear: { hat: 'cap' },
    draw: (scene) => person(scene, { ...WALK, hands: [[0.24, -0.81], [0.17, -0.82]], arms: [-1, -1], mood: 'puff' }, {
      held: [null, (q) => {
        const { y } = scene.kit.tones;
        q.line(scene.kit.ink, 0.05, [-0.06, -0.05], [0.24, -0.09]);
        q.stroke(scene.kit.ink, 0.046, (c) => c.roundRect(-0.01, -0.075, 0.16, 0.08, 0.035));
        q.stroke(y, 0.024, (c) => c.roundRect(-0.01, -0.075, 0.16, 0.08, 0.035));
        q.line(y, 0.028, [-0.06, -0.05], [0.24, -0.09]);
        q.form(y, (c) => {
          c.moveTo(0.18, -0.1);
          c.quadraticCurveTo(0.29, -0.11, 0.33, -0.2);
          c.lineTo(0.36, 0.0);
          c.quadraticCurveTo(0.3, -0.07, 0.18, -0.062);
          c.closePath();
        });
        for (const x of [0.04, 0.075, 0.11]) q.line(scene.kit.ink, 0.016, [x, -0.08], [x, -0.13]);
      }],
    }),
  },
  { gap: { c: 0, left: 0.02, right: 0.02, from: 0.5, fly: 0.26 }, half: false, child: true, draw: (scene) => scene.p.at(0.12, 0, 1, (p) => runner({ ...scene, p })) },
  { // A goat
    gap: { c: -0.17, left: 0, right: 0.34, from: 0.56 },
    half: true,
    draw: ({ p, kit }) => {
      const { look, tones, ink } = kit;
      const fur = look.pale;
      const shade = deep(look, fur, 0.16);
      p.limb(shade, [[0.1, -0.38], [0.17, -0.2], [0.14, -0.03]], [0.05, 0.034, 0.026]);
      p.blob(fur, [[-0.4, -0.6], [-0.1, -0.66], [0.15, -0.64], [0.2, -0.48], [0.13, -0.32], [-0.1, -0.29], [-0.4, -0.32]]);
      p.limb(fur, [[0.05, -0.38], [0.06, -0.2], [0.05, -0.03]], [0.055, 0.036, 0.027]);
      for (const x of [0.05, 0.14]) p.box(ink, x - 0.032, -0.045, 0.075, 0.045, 0.012);
      p.limb(fur, [[0.1, -0.54], [0.18, -0.7], [0.22, -0.82]], [0.1, 0.07, 0.06]);
      p.limb(tones.r, [[0.1, -0.64], [0.2, -0.61], [0.255, -0.65]], [0.018, 0.018, 0.018]);
      p.ball(tones.y, 0.22, -0.575, 0.036);
      for (const [x, by] of [[0.2, 0.2], [0.245, 0]] as const) p.limb(light(look, kit.wood, by), [[x, -0.91], [x - 0.06, -1.03], [x - 0.17, -1.06]], [0.028, 0.022, 0.006]);
      p.blob(shade, [[0.17, -0.88], [0.07, -0.89], [0.03, -0.82], [0.14, -0.83]]);
      p.blob(fur, [[0.16, -0.89], [0.24, -0.93], [0.33, -0.85], [0.43, -0.75], [0.4, -0.7], [0.29, -0.72], [0.18, -0.78]]);
      p.limb(fur, [[0.33, -0.71], [0.33, -0.63]], [0.032, 0.006]);
      p.ball(tones.y, 0.27, -0.855, 0.024, 0.022);
      p.disc(ink, 0.272, -0.855, 0.014, 0.007);
      p.arc(ink, 0.011, 0.38, -0.755, 0.035, 0.7, 2.3);
      // It has found a flower
      p.curve(tones.d, 0.014, [[0.4, -0.72], [0.45, -0.7], [0.49, -0.74]]);
      for (let k = 0; k < 5; k++) p.disc(tones.r, ...polar(0.026, k * 1.257, 0.5, -0.76), 0.021);
      p.disc(tones.y, 0.5, -0.76, 0.016);
    },
  },
  { // Somebody peeks
    gap: { c: 0, left: 0.13, right: 0.13, from: 0.2, to: 0.86 },
    half: false,
    draw: ({ p, wear }) => {
      p.at(0, -0.93, 0.125, (q) => drawHead(q, wear, 0, 'open'), 0.12, false, 0.13);
      for (const s of [-1, 1]) {
        p.limb(wear.top, [[s * 0.05, -0.7], [s * 0.11, -0.71]], [0.04, 0.036], 0.017);
        p.ball(wear.skin, s * 0.15, -0.72, 0.042, 0.036, 0, 0.017);
        for (const k of [0, 1, 2]) p.line(deep(p.look, wear.skin, 0.5), 0.008, [s * 0.15, -0.735 + k * 0.016], [s * 0.18, -0.735 + k * 0.016]);
      }
    },
  },
  { // A waiter
    gap: upright(0.2),
    half: true,
    wear: { hat: 'none' },
    draw: (scene) => person(scene, { ...WALK, hands: [[0.24, -0.62], [0.24, -0.88]], arms: [-1, -1] }, {
      held: [null, (q) => {
        const { look, tones, steel } = scene.kit;
        q.ball(steel, 0.03, -0.04, 0.17, 0.024);
        q.poly(tones.c, [[-0.09, -0.2], [0.0, -0.2], [-0.015, -0.06], [-0.075, -0.06]]);
        q.box(tones.r, 0.04, -0.13, 0.09, 0.07, 0.015);
        q.ball(look.pale, 0.085, -0.15, 0.05, 0.03);
        q.line(tones.y, 0.014, [-0.05, -0.18], [-0.01, -0.28]);
      }],
    }),
  },
  null,
  { // Just an arm
    gap: { c: 0, left: 0.05, right: 0.05, from: 0.5, to: 0.94 },
    half: false,
    draw: ({ p, kit, wear }) => {
      const { tones, look } = kit;
      p.limb(wear.top, [[-0.02, -0.72], [0.1, -0.715], [0.22, -0.74]], [0.06, 0.055, 0.052], 0.017);
      p.limb(wear.skin, [[0.23, -0.74], [0.33, -0.77]], [0.034, 0.03], 0.017);
      p.ball(tones.w, 0.4, -0.83, 0.13, 0.026);
      for (const [x, color] of [[0.33, tones.o], [0.47, tones.p], [0.4, tones.y]] as const) {
        p.blob(color, [[x - 0.05, -0.84], [x - 0.045, -0.9], [x, -0.93], [x + 0.045, -0.9], [x + 0.05, -0.84]]);
        p.disc(light(look, color, 0.7), x, -0.905, 0.03, 0.014);
      }
      p.ball(wear.skin, 0.36, -0.785, 0.045, 0.036, 0, 0.017);
      for (const k of [0, 1, 2]) p.limb(wear.skin, [[0.37 + k * 0.03, -0.785], [0.41 + k * 0.025, -0.805]], [0.015, 0.013], 0.013);
    },
  },
  { // A dog in a hurry, with sausages
    gap: { c: -0.17, left: 0, right: 0.34, from: 0.82 },
    half: true,
    draw: ({ p, kit }) => {
      const { tones, look, ink } = kit;
      const fur = tones.t;
      const dark = deep(look, fur, 0.35);
      p.limb(dark, [[0.06, -0.26], [0.18, -0.16], [0.28, -0.1]], [0.05, 0.032, 0.024]);
      p.blob(fur, [[-0.4, -0.4], [-0.1, -0.44], [0.14, -0.46], [0.18, -0.34], [0.08, -0.2], [-0.4, -0.2]]);
      p.limb(fur, [[0.05, -0.27], [0.09, -0.14], [0.2, -0.03]], [0.055, 0.034, 0.026]);
      p.limb(fur, [[0.1, -0.38], [0.2, -0.5]], [0.08, 0.06]);
      p.line(tones.r, 0.035, [0.1, -0.52], [0.21, -0.41]);
      p.blob(fur, [[0.14, -0.6], [0.23, -0.64], [0.32, -0.56], [0.42, -0.53], [0.42, -0.46], [0.3, -0.44], [0.18, -0.47]]);
      p.limb(dark, [[0.17, -0.61], [0.08, -0.58], [0.0, -0.61]], [0.03, 0.042, 0.02]);
      p.ball(ink, 0.43, -0.525, 0.024);
      p.disc(ink, 0.275, -0.565, 0.016, 0.02);
      const chain: Dot[] = [[0.36, -0.42], [0.31, -0.32], [0.34, -0.22], [0.41, -0.14], [0.47, -0.06]];
      chain.forEach((spot, k) => k && p.limb(tones.r, [between(chain[k - 1], spot, 0.12), between(chain[k - 1], spot, 0.88)], [0.026, 0.026], 0.014));
    },
  },
  { // Home from the market
    gap: upright(0.2),
    half: true,
    wear: { hat: 'scarf', legs: 'skirt' },
    draw: (scene) => person(scene, { ...WALK, hands: [[0.2, -0.6], [0.2, -0.46]] }, {
      held: [null, (q) => {
        const { tones, wood } = scene.kit;
        for (const [x, tone] of [[-0.06, 'g'], [0.0, 'd'], [0.06, 'g']] as const) {
          q.limb(tones[tone], [[x, 0.1], [x + 0.02, -0.06], [x * 2.2 + 0.03, -0.17]], [0.02, 0.022, 0.01]);
        }
        q.ball(tones.r, 0.09, 0.07, 0.045);
        q.ball(tones.o, -0.07, 0.08, 0.045);
        q.arc(wood, 0.022, 0, 0.1, 0.12, Math.PI, TAU);
        q.poly(wood, [[-0.15, 0.1], [0.15, 0.1], [0.11, 0.26], [-0.11, 0.26]]);
        for (const y of [0.15, 0.205]) q.line(light(scene.kit.look, wood, 0.4), 0.014, [-0.12, y], [0.12, y]);
      }],
    }),
  },
  { // The post
    gap: upright(0.22),
    half: true,
    wear: { hat: 'cap' },
    draw: (scene) => person(scene, { ...WALK, hands: [[0.24, -0.6], [0.22, -0.54]] }, {
      held: [null, (q) => {
        const { tones, wood, look } = scene.kit;
        for (const [k, w] of [0.26, 0.21, 0.15].entries()) {
          const y = -0.02 - k * 0.12;
          q.box([light(look, wood, 0.35), tones.y, tones.p][k], 0.05 - w / 2, y - 0.1, w, 0.115, 0.01);
          q.line(tones.r, 0.016, [0.05, y - 0.095], [0.05, y + 0.01]);
        }
        q.ball(scene.wear.skin, 0, 0, 0.032);
      }],
    }),
  },
  { gap: { c: 0, left: 0.02, right: 0.02, from: 0.5, fly: 0.26 }, half: false, child: true, draw: (scene) => scene.p.at(0.12, 0, 1, (p) => runner({ ...scene, p })) },
  { // The cook
    gap: upright(0.2),
    half: true,
    wear: { hat: 'baker', build: 1.3 },
    draw: (scene) => person(scene, { ...WALK, hands: [[0.26, -0.58], [0.18, -0.56]] }, {
      held: [null, (q) => {
        const { tones, steel, look } = scene.kit;
        q.box(steel, -0.06, -0.1, 0.27, 0.19, [0.01, 0.01, 0.05, 0.05]);
        q.ball(tones.o, 0.075, -0.1, 0.14, 0.03);
        for (const [x, tone] of [[0.03, 'r'], [0.12, 'g']] as const) q.disc(tones[tone], x, -0.1, 0.026, 0.013);
        for (const x of [0.03, 0.12]) q.curve(withAlpha(look.pale, 0.9), 0.022, [[x, -0.17], [x + 0.025, -0.23], [x - 0.01, -0.29], [x + 0.02, -0.35]]);
        q.ball(scene.wear.skin, 0, 0, 0.032);
      }],
    }),
  },
  { // With a broom
    gap: upright(0.2),
    half: true,
    wear: { hat: 'none', style: 2 },
    draw: (scene) => person(scene, { ...WALK, hip: [-0.02, -0.45], neck: [0.05, -0.76], hands: [[0.26, -0.44], [0.2, -0.62]] }, {
      held: [null, (q) => {
        const { tones, wood } = scene.kit;
        q.line(scene.kit.ink, 0.045, [-0.06, -0.18], [0.16, 0.48]);
        q.line(wood, 0.026, [-0.06, -0.18], [0.16, 0.48]);
        q.poly(tones.y, [[0.1, 0.46], [0.2, 0.43], [0.3, 0.6], [0.1, 0.62]]);
        q.line(tones.r, 0.02, [0.115, 0.49], [0.215, 0.46]);
        q.ball(scene.wear.skin, 0, 0, 0.032);
      }],
    }),
  },
];

/** What stands between the doors */
const STREET: readonly ((p: Pen, kit: Kit, n: number) => void)[] = [
  (p, kit) => { // A big plant
    const { tones, look } = kit;
    for (const [k, a] of [-2.5, -2.05, -1.57, -1.1, -0.65].entries()) {
      const tip = polar(0.42 + (k % 2) * 0.08, a, 0, -0.2);
      p.limb(k % 2 ? tones.g : tones.d, [[0, -0.2], between([0, -0.2], tip, 0.6), tip], [0.02, 0.06, 0.008]);
    }
    p.poly(tones.o, [[-0.13, -0.24], [0.13, -0.24], [0.09, 0], [-0.09, 0]]);
    p.box(light(look, tones.o, 0.25), -0.15, -0.28, 0.3, 0.06, 0.015);
  },
  (p, kit, n) => { // A cat on a stool
    const { tones, look, ink, wood } = kit;
    for (const s of [-1, 1]) p.limb(wood, [[s * 0.07, -0.26], [s * 0.12, -0.01]], [0.018, 0.014]);
    p.box(wood, -0.15, -0.3, 0.3, 0.05, 0.02);
    const fur = [tones.o, look.pale, lerpColor(ink, look.pale, 0.35)][wrap(n, 3)];
    p.limb(fur, [[0.07, -0.33], [0.16, -0.26], [0.13, -0.14]], [0.024, 0.022, 0.018]);
    p.blob(fur, [[-0.09, -0.3], [-0.08, -0.42], [0, -0.52], [0.08, -0.42], [0.1, -0.3]]);
    for (const s of [-1, 1]) p.poly(fur, [[s * 0.02, -0.6], [s * 0.075, -0.68], [s * 0.085, -0.57]]);
    p.ball(fur, 0, -0.55, 0.09, 0.075);
    for (const s of [-1, 1]) p.disc(ink, s * 0.035, -0.56, 0.012, 0.016);
    p.facet(tones.r, [-0.013, -0.538], [0.013, -0.538], [0, -0.523]);
  },
  (p, kit) => { // Pots on the wall
    const { tones } = kit;
    for (const [k, y] of [-0.86, -0.42].entries()) {
      for (const [i, x] of [-0.1, 0, 0.1].entries()) {
        p.line(tones.d, 0.014, [x * 0.6, y], [x, y - 0.13]);
        p.ball(tones[(['r', 'y', 'p', 'w'] as const)[(k + i) % 4]], x, y - 0.14, 0.044, 0.044, 0, 0.012);
      }
      p.poly(tones[k ? 'n' : 'r'], [[-0.1, y - 0.03], [0.1, y - 0.03], [0.065, y + 0.12], [-0.065, y + 0.12]]);
    }
  },
];

// scheme-mode: semantic — every house takes its paint from the palette, beads are mixed towards named hues
export const beadCurtainDoorways: PatternGenerator = {
  name: 'bead-curtain-doorways',
  displayName: 'Bead Curtain Doorways',
  description:
    'Curtains of beads hang in the doors and make pictures: a parrot, a palm bay, a tiger, a bowl of fruit. They break up when somebody walks through: an arm, half a trumpet player, a goat, and a child who runs through all day.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const beadSize = getParam(options, paramDefs, 'beadSize');
    const pictures = getParam(options, paramDefs, 'pictures');
    const passers = getParam(options, paramDefs, 'passers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.315, 112);
    const [slideX, slideY, firstAct, firstPicture, firstWall] = rolls(forkRand(rand), 5);
    const doorAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const childRand = forkRand(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const hued = (hue: number, level: number) => (single ? toned(look, brights[0], level) : near(look, hue, level));
    const kit: Kit = {
      look,
      ink,
      wood: hued(28, 0.46),
      steel: lerpColor(ink, pale, 0.62),
      tones: {
        k: lerpColor(ink, pale, 0.05), w: lerpColor(pale, ink, 0.03), r: hued(6, 0.52), o: hued(26, 0.68), y: hued(46, 0.82), g: hued(125, 0.62), d: hued(150, 0.4),
        c: hued(200, 0.76), n: hued(222, 0.36), p: hued(345, 0.76), v: hued(275, 0.44), t: hued(24, 0.36),
      },
      clothes: brights,
    };
    const { tones, wood } = kit;
    const paints = single ? [0.7, 0.5, 0.82, 0.6].map((level) => toned(look, brights[0], night ? level * 0.62 : level)) : [355, 200, 45, 150, 275, 22].map((hue) => (night ? hued(hue, 0.42) : lerpColor(pale, hued(hue, 0.66), 0.72)));

    const [STEP, DOWN] = [1.46, 1.98];
    const offY = 0.86 + (slideY - 0.5) * 0.5;
    const kid: Wear = { ...wearOf(look, childRand, paints[0]), child: true, legs: 'shorts', sleeve: 0.45, hat: 'none', build: 1 };
    const lane = lerpColor(ink, pale, night ? 0.34 : 0.6);
    for (let row = Math.floor((-halfY - offY) / DOWN); offY + row * DOWN - 1.9 < halfY; row++) {
      const floor = offY + row * DOWN;
      if (floor + 0.3 < -halfY) continue;
      const offX = slideX * STEP * 6 + row * STEP * 0.5;
      const [first, last] = [Math.floor((-halfX - offX) / STEP) - 1, Math.ceil((halfX - offX) / STEP) + 1];
      const houses = Array.from({ length: last - first + 1 }, (_, k) => first + k).map((i) => ({ i, x: offX + i * STEP, n: i * 5 + row * 3 + Math.floor(firstAct * ACTS.length), own: rolls(doorAt(row, i), 5) }));
      for (const { i, x } of houses) {
        const paint = paints[wrap(i + row * 2 + Math.floor(firstWall * paints.length), paints.length)];
        pen.flat(paint, x - STEP / 2 - 0.004, floor - 1.84, STEP + 0.008, 1.85);
        pen.flat(deep(look, paint, 0.2), x - STEP / 2 - 0.004, floor - 0.16, STEP + 0.008, 0.17);
        pen.line(deep(look, paint, 0.45), 0.014, [x - STEP / 2, floor - 1.84], [x - STEP / 2, floor]);
        // Bricks that show
        for (const [bx, by] of [[-0.62, -1.3], [0.56, -0.5], [0.6, -1.42]]) for (const [dx, dy] of [[0, 0], [0.09, 0], [0.045, 0.05]]) pen.flat(deep(look, paint, 0.14), x + bx + dx - 0.04, floor + by + dy, 0.075, 0.036, 0.008);
      }
      // Roof tiles
      pen.flat(deep(look, tones.r, 0.4), -halfX - 0.1, floor - 1.9, halfX * 2 + 0.2, 0.08);
      for (let k = Math.floor((-halfX - offX) / 0.146) - 1; offX + k * 0.146 < halfX + 0.2; k++) pen.box(wrap(k, 2) ? tones.r : light(look, tones.r, 0.2), offX + k * 0.146, floor - 1.93, 0.146, 0.14, [0, 0, 0.07, 0.07], 0.012);
      // The lane
      pen.flat(lane, -halfX - 0.1, floor, halfX * 2 + 0.2, 0.2);
      for (let k = Math.floor((-halfX - offX) / 0.24) - 1; offX + k * 0.24 < halfX + 0.3; k++) for (const [j, y] of [0.02, 0.09].entries()) pen.flat(light(look, lane, 0.28), offX + (k + j * 0.5) * 0.24, floor + y, 0.22, 0.055, 0.02);

      for (const { i, x, n, own } of houses) {
        if (Math.abs(x) > halfX + 1.3) continue;
        const act = own[0] <= passers ? ACTS[wrap(n, ACTS.length)] : null;
        const mirror = wrap(i + row, 3) === 0;
        const beads = beadSize * (0.96 + own[1] * 0.08);
        pen.at(x, floor, 1, (p) => {
          const frame = wrap(i, 2) ? wood : lerpColor(pale, wood, 0.18);
          p.box(frame, -HALF - 0.1, -HIGH - 0.12, HALF * 2 + 0.2, HIGH + 0.12, [0.06, 0.06, 0, 0]);
          p.box(lerpColor(ink, wood, 0.28), -HALF - 0.01, -HIGH - 0.03, HALF * 2 + 0.02, HIGH + 0.03, 0.02);
          p.flat(lerpColor(ink, wood, 0.5), -HALF, -0.18, HALF * 2, 0.17);
          p.box(lerpColor(pale, ink, 0.24), -HALF - 0.14, -0.035, HALF * 2 + 0.28, 0.075, 0.015);
          const gap = act ? (mirror ? { ...act.gap, c: -act.gap.c, left: act.gap.right, right: act.gap.left, fly: act.gap.fly && -act.gap.fly } : act.gap) : null;
          const wear = act?.child ? kid : { ...wearOf(look, wearAt(row, i), lerpColor(ink, wood, 0.3), kit.clothes), ...act?.wear };
          if (act?.wear?.hat === 'baker') wear.hatColor = pale;
          const play = () => act && p.at(0, 0.03, 1, (q) => act.draw({ p: q, kit, wear, n }), 0, mirror);
          if (act?.half) play();
          curtain(p, kit, i * 3 + row * 2 + Math.floor(firstPicture * 8), own[2] > pictures, beads, gap, own[3] * 6);
          if (act?.half) p.clip((c) => (mirror ? c.rect(-1.5, -2, 1.5 - act.gap.c + 0.01, 2.3) : c.rect(act.gap.c - 0.01, -2, 1.5, 2.3)), play);
          else play();
          p.box(frame, -HALF - 0.04, -HIGH - 0.05, HALF * 2 + 0.08, 0.055, 0.02);
        });
        // Between the doors
        pen.at(x + STEP / 2, floor + 0.05, 0.92, (p) => STREET[wrap(i + row, 3)](p, kit, i));
      }
      pen.flat(deep(look, lane, 0.5), -halfX - 0.1, floor + 0.17, halfX * 2 + 0.2, 0.04);
    }
    ctx.restore();
  },
};
