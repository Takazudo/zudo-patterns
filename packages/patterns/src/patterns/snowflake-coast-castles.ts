import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'castleSize', label: 'Castle Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'folding', label: 'Folding (flat bays to deep ones)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'garrison', label: 'Garrison (quiet to busy)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.85 },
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

const TALL = 0.23;
/** The ground is seen at a slant */
const SLANT = 0.74;

interface Corner {
  at: Dot;
  /** Step of the rule that made this corner, 0 for a corner of the first plan */
  step: number;
}

/** The rule of the snowflake: the middle third of every wall becomes a bay, again and again */
function fold(corners: readonly Corner[], step: number, steps: number, lift: number): Corner[] {
  if (step > steps) return [...corners];
  const next = corners.flatMap((corner, i): Corner[] => {
    const [a, b] = [corner.at, corners[(i + 1) % corners.length].at];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const middle = between(a, b, 0.5);
    return [
      corner,
      { at: between(a, b, 1 / 3), step: 9 },
      { at: [middle[0] + dy * 0.2887 * lift, middle[1] - dx * 0.2887 * lift], step },
      { at: between(a, b, 2 / 3), step: 9 },
    ];
  });
  return fold(next, step + 1, steps, lift);
}

/** A plan of radius one, already seen at a slant */
function planOf(sides: number, turn: number, steps: number, lift: number): Corner[] {
  const start = Array.from({ length: sides }, (_, i): Corner => ({ at: polar(1, turn + (i * TAU) / sides), step: 0 }));
  const folded = fold(start, 1, steps, lift);
  const far = Math.max(...folded.map(({ at }) => Math.hypot(...at)));
  return folded.map(({ at: [x, y], step }) => ({ at: [x / far, (y / far) * SLANT], step }));
}

const trail = (plan: readonly Corner[], size: number, dy = 0) => (c: Ctx) => {
  for (const { at } of plan) c.lineTo(at[0] * size, at[1] * size + dy);
  c.closePath();
};

interface Stone {
  wall: string;
  sunny: string;
  shady: string;
  roof: string;
  snow: string;
  walk: string;
  glow: string;
}

/** Walls along a plan, with a snowy walk and battlements on top */
function drawWalls(pen: Pen, plan: readonly Corner[], size: number, high: number, stone: Stone) {
  const { look, ctx } = pen;
  const fronts = plan.map(({ at }, i) => ({ a: at, b: plan[(i + 1) % plan.length].at })).filter(({ a, b }) => b[0] < a[0] - 1e-6).sort((p, q) => p.a[1] + p.b[1] - q.a[1] - q.b[1]);
  for (const { a, b } of fronts) {
    const [ax, ay, bx, by] = [a[0] * size, a[1] * size, b[0] * size, b[1] * size];
    const slope = (by - ay) / (ax - bx);
    const tone = slope > 0.2 ? stone.shady : slope < -0.2 ? stone.sunny : stone.wall;
    pen.poly(tone, [[ax, ay], [bx, by], [bx, by - high], [ax, ay - high]], 0.01);
    const long = ax - bx;
    if (long * pen.pixel > 7 && high > 0.12) {
      const [mx, my] = [(ax + bx) / 2, (ay + by) / 2 - high * 0.42];
      const w = Math.min(0.022, long * 0.2);
      pen.form(deep(look, stone.shady, 0.55), (c) => {
        c.moveTo(mx - w, my + 0.03);
        c.lineTo(mx - w, my - 0.015);
        c.arc(mx, my - 0.015, w, Math.PI, 0);
        c.lineTo(mx + w, my + 0.03);
        c.closePath();
      }, 0);
    }
  }
  pen.form(stone.snow, trail(plan, size, -high), 0.036);
  pen.form(stone.walk, trail(plan, size * 0.92, -high - 0.004), 0.014);
  if (pen.pixel > 60 && size > 0.6) {
    ctx.save();
    ctx.setLineDash([0.018, 0.03]);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    for (const [color, w, dy] of [[stone.wall, 0.02, 0]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = w;
      ctx.beginPath();
      trail(plan, size * 0.99, -high + dy)(ctx);
      ctx.stroke();
    }
    ctx.restore();
  }
}

function drawTower(pen: Pen, x: number, y: number, r: number, high: number, stone: Stone, flag: string) {
  pen.form(stone.wall, (c) => {
    c.moveTo(x - r, y - high);
    c.lineTo(x - r, y);
    c.ellipse(x, y, r, r * SLANT, 0, Math.PI, 0, true);
    c.lineTo(x + r, y - high);
    c.closePath();
  });
  pen.form(stone.shady, (c) => {
    c.moveTo(x + r * 0.3, y - high);
    c.lineTo(x + r * 0.3, y + r * 0.56);
    c.quadraticCurveTo(x + r * 0.9, y + r * 0.4, x + r, y);
    c.lineTo(x + r, y - high);
    c.closePath();
  }, 0);
  pen.box(stone.glow, x - r * 0.3, y - high * 0.8, r * 0.46, r * 0.8, [r * 0.23, r * 0.23, 0, 0], 0.01);
  const top = y - high;
  const peak = top - r * 2.5;
  pen.line(pen.look.ink, 0.01, [x, peak], [x, peak - r * 1.3]);
  pen.poly(flag, [[x, peak - r * 1.3], [x + r * 1.2, peak - r], [x, peak - r * 0.6]], 0.01);
  pen.form(stone.roof, (c) => {
    c.moveTo(x, peak);
    c.lineTo(x + r * 1.3, top);
    c.quadraticCurveTo(x, top + r * 0.8, x - r * 1.3, top);
    c.closePath();
  });
  // Snow slips from the roof
  pen.form(stone.snow, (c) => {
    c.moveTo(x, peak);
    c.lineTo(x + r * 0.7, peak + r * 1.35);
    c.quadraticCurveTo(x + r * 0.4, peak + r * 1.8, x + r * 0.2, peak + r * 1.3);
    c.quadraticCurveTo(x - r * 0.1, peak + r * 2.1, x - r * 0.3, peak + r * 1.45);
    c.quadraticCurveTo(x - r * 0.5, peak + r * 1.75, x - r * 0.7, peak + r * 1.35);
    c.closePath();
  }, 0);
}

/** The smallest bay holds a sentry box */
function drawBox(pen: Pen, x: number, y: number, s: number, color: string, stone: Stone) {
  pen.box(color, x - s * 0.5, y - s * 1.5, s, s * 1.5, 0, 0.008);
  pen.flat(stone.snow, x - s * 0.5, y - s * 0.95, s, s * 0.28);
  pen.form(pen.look.ink, (c) => c.roundRect(x - s * 0.22, y - s * 1.05, s * 0.44, s * 1.05, [s * 0.22, s * 0.22, 0, 0]), 0);
  pen.poly(stone.snow, [[x - s * 0.72, y - s * 1.42], [x, y - s * 2.2], [x + s * 0.72, y - s * 1.42]], 0.008);
}

function drawSwan(pen: Pen, white: string, bill: string, x: number, y: number, size: number, mirror: boolean) {
  pen.at(x, y, size, (s) => {
    s.line(white, 0.04, [-0.7, 0.1], [0.55, 0.12]);
    s.limb(white, [[0.26, -0.08], [0.46, -0.3], [0.32, -0.55], [0.4, -0.72], [0.54, -0.7]], [0.12, 0.08, 0.065, 0.075, 0.07]);
    s.poly(bill, [[0.58, -0.75], [0.8, -0.65], [0.58, -0.62]]);
    s.blob(white, [[-0.62, -0.34], [-0.3, -0.36], [0.1, -0.32], [0.42, -0.12], [0.3, 0.06], [-0.2, 0.1], [-0.48, 0]]);
    s.curve(deep(s.look, white, 0.35), 0.035, [[-0.4, -0.18], [-0.1, -0.12], [0.16, -0.16]]);
    s.disc(s.look.ink, 0.53, -0.73, 0.022);
  }, 0, mirror, 0.05);
}

function drawPine(pen: Pen, green: string, bark: string, snow: string, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    p.box(bark, -0.05, -0.16, 0.1, 0.18);
    for (const [w, b, t] of [[0.32, -0.12, -0.52], [0.26, -0.36, -0.74], [0.18, -0.6, -1]]) {
      p.poly(green, [[-w, b], [0, t], [w, b], [w * 0.4, b + 0.05], [-w * 0.4, b + 0.05]]);
      p.facet(snow, [-w * 0.62, b - (b - t) * 0.38], [0, t], [w * 0.62, b - (b - t) * 0.38], [w * 0.2, b - (b - t) * 0.5], [-w * 0.1, b - (b - t) * 0.3]);
    }
  });
}

const LANTERN = (glow: string) => (pen: Pen) => {
  pen.line(pen.look.ink, 0.025, [0, 0], [0, 0.08]);
  pen.box(glow, -0.05, 0.08, 0.1, 0.13, 0.02);
};

// scheme-mode: semantic — bg for snow and ice, foregrounds for sea, walls, roofs and coats
export const snowflakeCoastCastles: PatternGenerator = {
  name: 'snowflake-coast-castles',
  displayName: 'Castles on the Snowflake Coast',
  description:
    'Castles whose walls grow like snowflakes: every wall has a bay, the bay has a smaller bay, and that one has a sentry box, so the guard walks for ever. Swans swim in the moat, the cook is lost and nobody has found one of the gates.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const castleSize = getParam(options, paramDefs, 'castleSize');
    const folding = getParam(options, paramDefs, 'folding');
    const garrison = getParam(options, paramDefs, 'garrison');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 86);
    const [slideX, slideY, firstPlan, firstHue, firstScene] = rolls(forkRand(rand), 5);
    const castleAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);
    const iceAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Colours
    const flat = (onLight: number, onDark: number) => toned(look, look.brights[0], night ? onDark : onLight);
    const sea = single ? flat(0.62, 0.26) : near(look, 208, night ? 0.3 : 0.46);
    const snow = night ? toned(look, lerpColor(pale, sea, 0.24), 0.82) : lerpColor(pale, sea, 0.04);
    const bank = night ? toned(look, lerpColor(pale, sea, 0.4), 0.62) : lerpColor(pale, sea, 0.14);
    const floe = lerpColor(sea, snow, night ? 0.42 : 0.6);
    const moat = lerpColor(sea, ink, 0.16);
    const colors = (single ? [flat(0.3, 0.72), flat(0.56, 0.5), flat(0.42, 0.6)] : look.brights).map((color) => toned(look, color, night ? 0.54 : single ? 0.36 : 0.48));
    const green = single ? flat(0.24, 0.4) : near(look, 150, 0.36);
    const bark = lerpColor(single ? flat(0.2, 0.4) : near(look, 24, 0.36), ink, 0.1);
    const glow = single ? pale : near(look, 46, 0.78);
    const shade = withAlpha(ink, night ? 0.4 : 0.16);

    const [stepX, stepY] = [2.36, 1.62];
    const [offX, offY] = [(slideX - 0.5) * 1.5 - 0.5, (slideY - 0.5) * 0.5 - 0.5];
    const things: { y: number; draw: () => void }[] = [];
    const person = (row: number, col: number, x: number, y: number, k: number, stance: Stance, { mirror = false, child = false, hat, pose, held, behind = snow }: { mirror?: boolean; child?: boolean; hat?: Hat; pose?: Partial<Pose>; held?: Extras['held']; behind?: string } = {}) => {
      const own = guestAt(row, col, k);
      const there = own();
      if (k >= 10 && there > garrison) return;
      const wear = wearOf(look, own, behind, colors);
      wear.child = child;
      wear.sleeve = 0.95;
      wear.hat = hat ?? (there * 7 % 1 < 0.5 ? 'bobble' : 'hood');
      pen.disc(shade, x, y + 0.004, 0.07, 0.014);
      pen.at(x, y, TALL * (child ? 0.78 : 1), (p) => drawPerson(p, wear, { ...STANCES[stance], ...pose }, { held }), 0, mirror, 0.045);
    };

    // The sea with ice
    pen.flat(sea, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const cell = 0.34;
    for (let j = Math.floor(-halfY / cell) - 1; j * cell < halfY + cell; j++) for (let i = Math.floor(-halfX / cell) - 1; i * cell < halfX + cell; i++) {
      const [dx, dy, kind, size, turn] = rolls(iceAt(i, j), 5);
      const [x, y] = [(i + dx) * cell, (j + dy) * cell];
      if (kind < 0.55) {
        const r = 0.05 + size * 0.09;
        const shape = Array.from({ length: 6 }, (_, k): Dot => {
          const [px, py] = polar(r * (0.75 + ((k * 7 + Math.floor(turn * 9)) % 5) * 0.09), turn + (k * TAU) / 6);
          return [x + px, y + py * SLANT];
        });
        pen.facet(lerpColor(sea, ink, 0.2), ...shape.map(([px, py]): Dot => [px, py + 0.025]));
        pen.facet(floe, ...shape);
      } else for (const k of [0, 1]) pen.curve(lerpColor(sea, pale, 0.3), 0.012, [[x + k * 0.05, y + k * 0.03], [x + 0.04 + k * 0.05, y - 0.012 + k * 0.03], [x + 0.08 + k * 0.05, y + k * 0.03], [x + 0.12 + k * 0.05, y - 0.012 + k * 0.03]]);
    }

    const castles: { x: number; y: number; row: number; col: number }[] = [];
    const spot = (row: number, col: number): Dot => {
      const [dx, dy] = rolls(castleAt(row, col, 0), 2);
      return [offX + (col + (wrap(row, 2) ? 0.5 : 0)) * stepX + (dx - 0.5) * 0.12, offY + row * stepY + (dy - 0.5) * 0.08];
    };
    for (let row = Math.floor((-halfY - offY) / stepY) - 1; row <= Math.ceil((halfY - offY) / stepY) + 1; row++) for (let col = Math.floor((-halfX - offX) / stepX) - 2; col <= Math.ceil((halfX - offX) / stepX) + 1; col++) {
      const [x, y] = spot(row, col);
      castles.push({ x, y, row, col });
    }
    const buildings = castles.map((castle) => {
      const { row, col } = castle;
      const sides = [3, 4, 3, 6, 3][wrap(col + row * 2 + Math.floor(firstPlan * 5), 5)];
      const turn = Math.PI / 2 + (sides === 4 ? Math.PI / 4 : sides === 6 ? Math.PI / 6 : wrap(col, 2) ? Math.PI : 0);
      const steps = unit > 60 ? 3 : 2;
      const size = 0.84 * castleSize;
      return { ...castle, sides, size, plan: planOf(sides, turn, steps, mix(0.3, 1.12, folding)), coast: planOf(sides, turn, 2, mix(0.3, 1.12, folding)) };
    });

    // Banks of snow, moats and causeways
    for (const { x, y, size, coast } of buildings) pen.at(x, y, 1, (p) => {
      p.form(lerpColor(sea, ink, 0.24), trail(coast, size * 1.36, 0.07), 0.1, lerpColor(sea, ink, 0.24));
      p.form(bank, trail(coast, size * 1.36, 0.045), 0.1, bank);
      p.form(snow, trail(coast, size * 1.36), 0.1, snow);
      p.form(moat, trail(coast, size * 1.2), 0.03, bank);
    });
    const crossing: { from: Dot; to: Dot; row: number; col: number; k: number }[] = [];
    for (const { x, y, row, col } of castles) {
      const odd = wrap(row, 2);
      for (const [k, [r, c]] of ([[row, col + 1], [row + 1, col + odd]] as const).entries()) crossing.push({ from: [x, y], to: spot(r, c), row, col, k });
    }
    for (const { from, to } of crossing) {
      const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
      const long = Math.hypot(dx, dy);
      const [nx, ny] = [(-dy / long) * 0.095, (dx / long) * 0.095 * (Math.abs(dx) > Math.abs(dy) * 2 ? SLANT : 0.9)];
      const side: Dot[] = [[from[0] + nx, from[1] + ny], [to[0] + nx, to[1] + ny]];
      const [low, high] = ny > 0 ? [side[0], side[1]] : [[from[0] - nx, from[1] - ny] as Dot, [to[0] - nx, to[1] - ny] as Dot];
      pen.poly(colors.length > 1 ? lerpColor(bank, ink, 0.3) : bank, [low, high, [high[0], high[1] + 0.1], [low[0], low[1] + 0.1]]);
      for (let i = 1; i < 16; i++) {
        const [ax, ay] = between(low, high, i / 16);
        pen.form(moat, (c) => {
          c.moveTo(ax - 0.035, ay + 0.1);
          c.arc(ax, ay + 0.06, 0.035, Math.PI, 0);
          c.lineTo(ax + 0.035, ay + 0.1);
          c.closePath();
        }, 0);
      }
      pen.poly(bank, [[from[0] + nx, from[1] + ny], [to[0] + nx, to[1] + ny], [to[0] - nx, to[1] - ny], [from[0] - nx, from[1] - ny]]);
      for (const s of [-1, 1]) pen.line(snow, 0.022, [from[0] + s * nx * 0.86, from[1] + s * ny * 0.86], [to[0] + s * nx * 0.86, to[1] + s * ny * 0.86]);
    }

    for (const { x, y, row, col, size, plan, coast, sides } of buildings) {
      if (Math.abs(x) > halfX + 1.5 || Math.abs(y) > halfY + 1.6) continue;
      const serial = col * 2 + row * 3;
      const index = wrap(serial + Math.floor(firstHue * 9), colors.length);
      const wall = single ? flat(night ? 0.4 : 0.56, 0.46) : lerpColor(colors[index], pale, night ? 0.06 : 0.3);
      const roof = distinct(wall, [colors[(index + 2) % colors.length], colors[(index + 1) % colors.length], ink], 80);
      const stone: Stone = { wall, sunny: lerpColor(wall, pale, 0.24), shady: lerpColor(wall, ink, 0.26), roof, snow, walk: lerpColor(wall, snow, 0.45), glow };
      const high = 0.2;
      const flag = colors[(index + 3) % colors.length];
      things.push({ y: y + size * 0.36, draw: () => {
        pen.at(x, y, 1, (p) => {
          drawWalls(p, plan, size, high, stone);
          // Every finest bay on the far side is drawn before the keep, the others after it
          const boxes = plan.filter(({ step }) => step === 2);
          const corners = plan.filter(({ step }) => step === 0 || (sides < 5 && step === 1));
          const small = (front: boolean) => {
            for (const { at } of [...boxes].sort((a, b) => a.at[1] - b.at[1])) if (at[1] > 0 === front) drawBox(p, at[0] * size * 0.9, at[1] * size * 0.9 - high, 0.05, roof, stone);
            for (const { at } of [...corners].sort((a, b) => a.at[1] - b.at[1])) if (at[1] > 0 === front) drawTower(p, at[0] * size * 0.95, at[1] * size * 0.95, 0.062, high + 0.08, stone, flag);
          };
          small(false);
          // The keep follows the same plan, smaller and higher
          p.at(0, -high, 1, (keep) => {
            drawWalls(keep, coast, size * 0.4, 0.15, stone);
            drawTower(keep, 0, -0.15, 0.1, 0.22, stone, flag);
          });
          small(true);
        });
        // The guard walks along the wall, round and round
        const walkers = plan.filter(({ step }) => step === 1);
        for (const [i, { at }] of walkers.entries()) if (at[1] > 0.02 && Math.abs(at[0]) > 0.12) {
          person(row, col, x + at[0] * size * 0.66, y + at[1] * size * 0.74 - high + 0.02, i % 3 ? 10 + i : i, i % 2 ? 'walk' : 'stand', { mirror: at[0] > 0, hat: 'cap', behind: stone.walk, held: [null, LANTERN(glow)] });
        }
        // A gate below, or one that nobody has found
        const gate = wrap(serial, 3);
        const yard = (dx: number, dy: number, k: number, stance: Stance, more: Parameters<typeof person>[6] = {}) => person(row, col, x + dx * size, y + dy * size - high, k, stance, { behind: stone.walk, ...more });
        if (gate === 0) {
          // A snowball fight
          yard(-0.52, 0.08, 1, 'hello', { child: true, held: [null, (p) => p.ball(snow, 0, -0.05, 0.08)] });
          yard(0.56, 0.1, 13, 'jump', { child: true, mirror: true });
          yard(0.36, 0.36, 14, 'wave', { child: true });
          pen.ball(snow, x + 0.1 * size, y + 0.34 * size - high - 0.14, 0.02);
        } else if (gate === 1) {
          // The yard is swept, and swept again
          yard(-0.5, 0.12, 1, 'push', { held: [(p) => {
            p.line(bark, 0.05, [-0.2, -0.22], [0.12, 0.5]);
            p.poly(glow, [[0.08, 0.44], [0.18, 0.42], [0.28, 0.62], [0.06, 0.64]]);
          }, null] });
          pen.blob(snow, [[x - 0.3 * size, y + 0.12 * size - high], [x - 0.24 * size, y + 0.05 * size - high], [x - 0.14 * size, y + 0.08 * size - high], [x - 0.1 * size, y + 0.13 * size - high]].map(([px, py]): Dot => [px, py + 0.2 * size]));
          yard(0.54, 0.12, 13, 'point', { mirror: true, hat: 'top' });
        } else {
          // Soup for everybody
          yard(-0.56, 0.1, 1, 'carry', { hat: 'baker', held: [null, (p) => p.box(lerpColor(ink, pale, 0.5), -0.1, -0.1, 0.24, 0.16, [0, 0, 0.05, 0.05])] });
          yard(0.5, 0.08, 13, 'walk', { mirror: true });
          yard(0.32, 0.38, 14, 'hello', { mirror: true });
        }
        // The gate that nobody has found is below, behind a branch
        const lowest = plan.reduce((low, corner) => (corner.at[1] > low.at[1] ? corner : low));
        const [gx, gy] = [x + lowest.at[0] * size, y + lowest.at[1] * size + 0.13];
        if (gate !== 1) {
          pen.form(bark, (c) => c.roundRect(gx - 0.05, gy - 0.16, 0.1, 0.14, [0.05, 0.05, 0, 0]));
          pen.disc(glow, gx + 0.025, gy - 0.08, 0.009);
          for (const s of [-1, 0, 1]) pen.ball(green, gx - 0.04 + s * 0.03, gy - 0.07 - s * 0.03, 0.03, 0.018, s + 0.6, 0.007);
        }
        person(row, col, gx + 0.2, gy + 0.04, 15, 'crouch', { hat: 'cap', held: [null, LANTERN(glow)] });
        person(row, col, gx - 0.24, gy + 0.02, 16, 'wonder', { mirror: true });
      } });
      // Swans and people around the castle
      const [a1, a2, a3, treeRoll] = rolls(castleAt(row, col, 1), 4);
      for (const [i, a] of [a1 * 1.2 + 0.3, a2 * 1.2 + 1.7].entries()) {
        const [sx, sy] = polar(size * 1.08, a, x, 0);
        things.push({ y: y + sy * SLANT + 0.04, draw: () => drawSwan(pen, snow, near(look, 24, 0.6), sx, y + sy * SLANT + 0.1, 0.15, i === 1) });
      }
      for (let i = 0; i < 4; i++) {
        const a = [0.6, 1.15, 1.95, 2.42][i] + a3 * 0.2;
        const [tx, ty] = [x + Math.cos(a) * size * 1.32, y + Math.sin(a) * size * 1.32 * SLANT];
        things.push({ y: ty, draw: () => drawPine(pen, green, bark, snow, tx, ty, 0.26 + ((treeRoll * (i + 3)) % 1) * 0.12) });
      }
    }

    // On the causeways: the cook is lost, a sledge, a letter, a snowman, a horse made of two people
    for (const { from, to, row, col, k } of crossing) {
      const scene = wrap(col * 2 + row * 3 + k * 4 + Math.floor(firstScene * 6), 6);
      const [x, y] = between(from, to, 0.5);
      if (Math.abs(x) > halfX + 0.6 || Math.abs(y) > halfY + 0.4) continue;
      const own = 100 + k * 40;
      const at = (dx: number): Dot => [x + dx * (k ? 0.5 : 1), y + (k ? dx * 0.5 * ((to[1] - from[1]) / (to[0] - from[0])) : 0) + 0.02];
      const who = (dx: number, n: number, stance: Stance, more: Parameters<typeof person>[6] = {}) => person(row, col + own, ...at(dx), n, stance, { behind: bank, ...more });
      things.push({ y: y + 0.02, draw: () => {
        if (scene === 0) {
          who(-0.02, 0, 'wonder', { hat: 'baker', held: [null, (p) => p.poly(pale, [[-0.12, -0.1], [0.1, -0.14], [0.14, 0.1], [-0.08, 0.14]])] });
          pen.at(...at(-0.17), 1, (pot) => {
            pot.box(lerpColor(ink, pale, 0.5), -0.05, -0.07, 0.1, 0.07, [0, 0, 0.03, 0.03]);
            pot.line(lerpColor(ink, pale, 0.4), 0.014, [-0.06, -0.075], [0.06, -0.075]);
          });
          who(0.2, 10, 'point', { mirror: true, hat: 'cap' });
        } else if (scene === 1) {
          pen.at(...at(-0.14), 1, (sledge) => {
            sledge.curve(bark, 0.016, [[-0.12, -0.02], [0.08, -0.02], [0.13, -0.06]]);
            sledge.box(colors[0], -0.11, -0.07, 0.2, 0.03, 0.01);
          });
          who(-0.15, 0, 'sit', { child: true, pose: { mood: 'laugh' } });
          pen.line(ink, 0.008, at(-0.02), [at(0.1)[0], at(0.1)[1] - 0.12]);
          who(0.14, 10, 'walk');
        } else if (scene === 2) {
          for (const [r, up] of [[0.065, 0.055], [0.048, 0.145], [0.034, 0.215]]) pen.ball(snow, x, y + 0.03 - up, r);
          pen.facet(near(look, 24, 0.56), [x, y - 0.19], [x + 0.06, y - 0.178], [x, y - 0.175]);
          pen.limb(colors[0], [[x - 0.035, y - 0.15], [x + 0.035, y - 0.15]], [0.013, 0.013], 0.008);
          who(-0.18, 0, 'reach', { child: true });
          who(0.18, 11, 'hello', { child: true });
        } else if (scene === 3) {
          who(-0.1, 0, 'carry', { held: [null, (p) => p.box(glow, -0.08, -0.14, 0.24, 0.17, 0.02)] });
          who(0.14, 10, 'carry', { mirror: true });
        } else if (scene === 4) {
          who(-0.1, 0, 'jump', { child: true });
          who(0.08, 10, 'jump', { child: true, mirror: true });
          who(0.26, 11, 'stand', { hat: 'scarf' });
        } else {
          who(-0.12, 0, 'walk', { hat: 'top', held: [null, LANTERN(glow)] });
          pen.at(...at(0.12), 0.2, (dog) => drawDog(dog, bark, ink, glow), 0, false, 0.05);
          who(0.3, 10, 'run', { child: true });
        }
      } });
    }
    things.sort((a, b) => a.y - b.y);
    for (const { draw } of things) draw();
    ctx.restore();
  },
};
