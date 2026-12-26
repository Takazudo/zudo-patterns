import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dragonSize', label: 'Dragon Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'steam', label: 'Steam (thin to thick)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'bathHouse', label: 'Bath House (plain to splendid)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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
  /** Another head instead of a human one, with a radius of one */
  skull?: (pen: Pen) => void;
  /** Size of that head */
  skullSize?: number;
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
  const size = extra.skullSize ?? (wear.child ? 0.128 : 0.106);
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (extra.skull) extra.skull(head);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Woven, printed and painted patterns. The caller clips them to a shape. ─────────

type Motif = (c: Ctx, x: number, y: number, r: number, i: number, j: number) => void;
const rhomb: Motif = (c, x, y, r) => {
  c.moveTo(x, y - r);
  c.lineTo(x + r * 0.8, y);
  c.lineTo(x, y + r);
  c.lineTo(x - r * 0.8, y);
  c.closePath();
};
const spot: Motif = (c, x, y, r) => {
  c.moveTo(x + r, y);
  c.arc(x, y, r, 0, TAU);
};
const MOTIFS: Record<string, Motif> = {
  dots: (c, x, y, r) => spot(c, x, y, r * 0.62, 0, 0),
  diamonds: rhomb,
  checks: (c, x, y, r, i, j) => {
    if (wrap(i + j, 2) === 0) c.rect(x - r, y - r, r * 2, r * 2);
  },
  triangles: (c, x, y, r) => {
    c.moveTo(x, y - r * 0.8);
    c.lineTo(x + r * 0.86, y + r * 0.72);
    c.lineTo(x - r * 0.86, y + r * 0.72);
    c.closePath();
  },
  stars: (c, x, y, r) => {
    for (let k = 0; k < 16; k++) {
      const [a, q] = [(k / 16) * TAU - Math.PI / 2, k % 2 ? r * 0.44 : r * 0.96];
      if (k) c.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
      else c.moveTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
    }
    c.closePath();
  },
  flowers: (c, x, y, r) => {
    for (let k = 0; k < 5; k++) spot(c, x + Math.cos((k / 5) * TAU - 1.57) * r * 0.56, y + Math.sin((k / 5) * TAU - 1.57) * r * 0.56, r * 0.36, 0, 0);
  },
  hearts: (c, x, y, r) => {
    c.moveTo(x, y + r * 0.8);
    c.bezierCurveTo(x - r * 1.5, y - r * 0.3, x - r * 0.6, y - r * 1.1, x, y - r * 0.35);
    c.bezierCurveTo(x + r * 0.6, y - r * 1.1, x + r * 1.5, y - r * 0.3, x, y + r * 0.8);
  },
  leaves: (c, x, y, r, i) => {
    const s = wrap(i, 2) ? 1 : -1;
    c.moveTo(x - r * 0.7 * s, y + r * 0.8);
    c.quadraticCurveTo(x - r * 0.9 * s, y - r * 0.6, x + r * 0.7 * s, y - r * 0.8);
    c.quadraticCurveTo(x + r * 0.9 * s, y + r * 0.6, x - r * 0.7 * s, y + r * 0.8);
  },
};
const WEAVES = ['bands', 'dots', 'zigzag', 'diamonds', 'stripes', 'checks', 'waves', 'stars', 'scales', 'triangles', 'slant', 'flowers', 'tartan', 'rings', 'nordic', 'hearts', 'argyle', 'leaves'] as const;
type Weave = (typeof WEAVES)[number];

/** Fills an area with one of the patterns. `step` is the size of one repeat. */
function weave(pen: Pen, kind: Weave, mark: string, second: string, [x0, y0, x1, y1]: readonly [number, number, number, number], wanted: number) {
  const { ctx, pixel } = pen;
  const step = Math.max(wanted, 5 / pixel);
  const [i0, i1, j0, j1] = [Math.floor(x0 / step) - 1, Math.ceil(x1 / step) + 1, Math.floor(y0 / step) - 1, Math.ceil(y1 / step) + 1];
  const grid = (motif: Motif, color: string, size = 0.5, brick = true) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) motif(ctx, (i + (brick && wrap(j, 2) ? 0.5 : 0)) * step, j * step, step * size, i, j);
    ctx.fill();
  };
  const rows = (color: string, width: number, trace: (c: Ctx, y: number, j: number) => void) => pen.stroke(color, width, (c) => {
    for (let j = j0; j <= j1; j++) trace(c, j * step, j);
  });
  const zig = (lift: number, half = 0.5) => (c: Ctx, y: number) => {
    for (let i = i0; i <= i1; i++) {
      const [px, py] = [i * step, y + (wrap(i, 2) ? lift : -lift) * step];
      if (i === i0) c.moveTo(px * half * 2, py);
      else c.lineTo(px * half * 2, py);
    }
  };
  if (kind === 'bands') for (let j = j0; j <= j1; j++) pen.flat(wrap(j, 3) === 2 ? second : mark, x0, j * step, x1 - x0, step * (wrap(j, 3) === 2 ? 0.24 : 0.5));
  else if (kind === 'stripes') for (let i = i0; i <= i1; i++) pen.flat(wrap(i, 3) === 2 ? second : mark, i * step, y0, step * (wrap(i, 3) === 2 ? 0.24 : 0.5), y1 - y0);
  else if (kind === 'zigzag') rows(mark, step * 0.36, zig(0.3));
  else if (kind === 'waves') rows(mark, step * 0.34, (c, y) => {
    c.moveTo(i0 * step, y);
    for (let i = i0; i <= i1; i++) c.quadraticCurveTo((i + 0.5) * step, y + (wrap(i, 2) ? 0.6 : -0.6) * step, (i + 1) * step, y);
  });
  else if (kind === 'scales') rows(mark, step * 0.17, (c, y, j) => {
    for (let i = i0; i <= i1; i++) {
      const x = (i + (wrap(j, 2) ? 0.5 : 0)) * step;
      c.moveTo(x + step * 0.5, y);
      c.arc(x, y, step * 0.5, 0, Math.PI);
    }
  });
  else if (kind === 'slant') pen.stroke(mark, step * 0.4, (c) => {
    const h = y1 - y0;
    for (let i = i0 - Math.ceil(h / step); i <= i1; i++) {
      c.moveTo(i * step, y0);
      c.lineTo(i * step + h, y1);
    }
  });
  else if (kind === 'tartan') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.55), i * step * 1.4, y0, step * 0.6, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.55), x0, j * step * 1.4, x1 - x0, step * 0.6);
    for (let i = i0; i <= i1; i++) pen.flat(second, i * step * 1.4 + step * 0.95, y0, step * 0.12, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(second, x0, j * step * 1.4 + step * 0.95, x1 - x0, step * 0.12);
  } else if (kind === 'rings') {
    grid(MOTIFS.dots, mark, 0.7);
    grid(MOTIFS.dots, second, 0.34);
  } else if (kind === 'nordic') for (let j = j0; j <= j1; j++) {
    const y = j * step;
    const row = wrap(j, 4);
    if (row === 0) pen.flat(mark, x0, y - step * 0.16, x1 - x0, step * 0.32);
    else {
      ctx.fillStyle = row === 2 ? second : mark;
      ctx.beginPath();
      for (let i = i0; i <= i1; i++) (row === 2 ? rhomb : MOTIFS.triangles)(ctx, i * step, y, step * (row === 2 ? 0.46 : 0.4), i, j);
      ctx.fill();
    }
  } else if (kind === 'argyle') {
    ctx.fillStyle = mark;
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (wrap(i + j, 2) === 0) rhomb(ctx, i * step, j * step * 1.25, step * 1.25, i, j);
    ctx.fill();
    pen.stroke(second, step * 0.09, (c) => {
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (wrap(i + j, 2) === 0) rhomb(c, i * step, j * step * 1.25 + step * 1.25, step * 1.25, i, j);
    });
  } else {
    grid(MOTIFS[kind], mark, 0.5, kind !== 'checks');
    if (kind === 'flowers') grid(MOTIFS.dots, second, 0.22);
  }
}

const SCENES = ['hum', 'scrub', 'rings', 'towels', 'knight', 'steps', 'tea', 'brush'] as const;
type Scene = (typeof SCENES)[number];
const ACROSS = 1.56;
const DOWN = 1.08;

/** Neck from the water up to the head, and how the head is held */
interface Hold {
  neck: readonly Dot[];
  tilt: number;
}
const HOLDS = {
  tall: { neck: [[-0.06, 0.16], [-0.16, -0.14], [-0.03, -0.36], [0.02, -0.52]], tilt: -0.1 },
  soak: { neck: [[-0.1, 0.16], [-0.24, -0.08], [-0.16, -0.28], [0.0, -0.36]], tilt: 0.08 },
  bend: { neck: [[-0.12, 0.16], [-0.26, -0.16], [-0.12, -0.4], [0.08, -0.42]], tilt: 0.3 },
  up: { neck: [[-0.02, 0.16], [-0.14, -0.1], [-0.13, -0.32], [-0.02, -0.5]], tilt: -0.42 },
} satisfies Record<string, Hold>;

const HEAD = 0.125;
const NOSE: Dot = [2.05, -0.2];

// scheme-mode: semantic — dark tiled walls and pale steam from the palette, foregrounds for the dragons
export const steamBathDragons: PatternGenerator = {
  name: 'steam-bath-dragons',
  displayName: 'Steam Bath Dragons',
  description:
    'In the steam bath the dragons make their own steam. One hums and fogs the window, two scrub each other with a tree, a small one can only do smoke rings, an attendant brings the towels in armour, and a knight has come only for his back.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dragonSize = getParam(options, paramDefs, 'dragonSize');
    const steam = getParam(options, paramDefs, 'steam');
    const bathHouse = getParam(options, paramDefs, 'bathHouse');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.365, 122);
    const seed = rolls(forkRand(rand), 9);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const steamAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(seed[0] - 0.5) * ACROSS, -0.5 + (seed[1] - 0.5) * 0.16];
    const white = lerpColor(pale, '#ffffff', 0.5);
    const cool = single ? brights[0] : near(look, 200, 0.5);
    const wall = lerpColor(toned(look, cool, night ? 0.22 : 0.4), ink, night ? 0 : 0.08);
    const floor = lerpColor(toned(look, cool, night ? 0.34 : 0.62), pale, night ? 0.04 : 0.16);
    const water = single ? toned(look, brights[0], night ? 0.5 : 0.7) : toned(look, near(look, 190, 0.5), night ? 0.5 : 0.7);
    const stone = lerpColor(pale, cool, 0.14);
    const mist = [lerpColor(white, cool, 0.36), white, lerpColor(white, cool, 0.18), white];
    const brass = single ? toned(look, brights[0], 0.74) : near(look, 44, 0.66);
    const glow = single ? toned(look, brights[0], 0.95) : near(look, 46, 0.86);
    const metal = lerpColor(ink, pale, 0.66);
    const wood = single ? toned(look, brights[0], 0.4) : near(look, 26, 0.42);
    const leaf = single ? toned(look, brights[0], 0.5) : near(look, 130, 0.42);
    const rose = single ? toned(look, brights[0], 0.8) : near(look, 355, 0.64);
    const pool = brights.map((color) => toned(look, color, 0.6));
    const loud = pool.filter((color) => contrastRatio(color, wall) >= 1.45);
    const hides = loud.length > 0 ? loud : [lerpColor(wall, pale, 0.5), lerpColor(wall, pale, 0.7)];
    const sceneShift = Math.floor(seed[2] * SCENES.length);
    const order = pick([1, 3, 5, 7], seed[3]);
    // The same scene comes back three or more places further in the next row
    const stride = order * (seed[4] < 0.5 ? 3 : 4);
    const hideShift = Math.floor(seed[5] * 20);

    const rows = [Math.floor((-halfY - offY) / DOWN) - 1, Math.ceil((halfY - offY) / DOWN) + 1] as const;
    const cols = [Math.floor((-halfX - offX) / ACROSS) - 1, Math.ceil((halfX - offX) / ACROSS) + 1] as const;
    const base = (row: number) => offY + row * DOWN;

    // ── Dragons
    const outline = (spots: [number, number, number][]) => (c: Ctx) => {
      const last = spots.length - 1;
      const edge = spots.map(([x, y, w], i): [Dot, Dot] => {
        const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
        const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const [nx, ny] = [((b[1] - a[1]) / far) * w, (-(b[0] - a[0]) / far) * w];
        return [[x + nx, y + ny], [x - nx, y - ny]];
      });
      for (const [a] of edge) c.lineTo(...a);
      for (const [, b] of edge.reverse()) c.lineTo(...b);
      c.closePath();
    };
    interface Hide {
      color: string;
      mark: string;
      belly: string;
      kind: Weave;
    }
    const hideOf = (k: number): Hide => {
      const color = hides[wrap(k, hides.length)];
      return {
        color,
        mark: distinct(color, [lerpColor(color, white, 0.5), lerpColor(color, ink, 0.45)], 60),
        belly: distinct(color, [lerpColor(glow, white, 0.4), white, ink], 70),
        kind: (['scales', 'diamonds', 'zigzag', 'scales', 'dots', 'triangles', 'flowers', 'waves'] as const)[wrap(k, 8)],
      };
    };
    /** Part of a body with its pattern, a row of spikes on one side and a belly on the other */
    const coil = (p: Pen, hide: Hide, points: readonly Dot[], widths: readonly number[], side: 1 | -1, belly = false) => {
      const spots = sampleLimb(points, widths, p.pixel > 90 ? 8 : p.pixel > 56 ? 5 : 3);
      const spike = distinct(hide.color, [hides[wrap(hides.indexOf(hide.color) + 1, hides.length)], glow, white], 80);
      const gap = p.pixel > 90 ? 3 : p.pixel > 56 ? 2 : 1;
      for (let i = 1; i < spots.length - 1; i += gap) {
        const [[ax, ay], [x, y, w], [bx, by]] = [spots[i - 1], spots[i], spots[i + 1]];
        const far = Math.hypot(bx - ax, by - ay) || 1;
        const [tx, ty] = [(bx - ax) / far, (by - ay) / far];
        const [nx, ny] = [ty * side, -tx * side];
        p.poly(spike, [[x + nx * w * 0.8 - tx * 0.042, y + ny * w * 0.8 - ty * 0.042], [x + nx * (w + 0.062), y + ny * (w + 0.062)], [x + nx * w * 0.8 + tx * 0.042, y + ny * w * 0.8 + ty * 0.042]]);
      }
      const trace = outline(spots);
      p.form(hide.color, trace);
      p.clip(trace, () => {
        const [xs, ys] = [spots.map((s) => s[0]), spots.map((s) => s[1])];
        weave(p, hide.kind, hide.mark, hide.belly, [Math.min(...xs) - 0.12, Math.min(...ys) - 0.12, Math.max(...xs) + 0.12, Math.max(...ys) + 0.12], p.pixel > 56 ? 0.062 : 0.11);
        if (belly) {
          const strip = spots.map(([x, y, w], i): [number, number, number] => {
            const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
            const far = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
            return [x - ((b[1] - a[1]) / far) * side * w * 0.75, y + ((b[0] - a[0]) / far) * side * w * 0.75, w * 0.52];
          });
          p.form(hide.belly, outline(strip), 0.008);
          if (p.pixel > 56) for (let i = 1; i < strip.length; i += 2) p.disc(lerpColor(hide.belly, hide.color, 0.5), strip[i][0], strip[i][1], strip[i][2], 0.008);
        }
      });
    };
    const head = (p: Pen, hide: Hide, x: number, y: number, size: number, tilt: number, mood: 'happy' | 'shut' | 'open', towel: number) => p.at(x, y, size, (h) => {
      const horn = distinct(hide.color, [glow, white, ink], 80);
      const fin = distinct(hide.color, [hides[wrap(hides.indexOf(hide.color) + 1, hides.length)], glow, white], 80);
      for (const [a, b, c] of [[-1.9, -0.6, -0.2], [-1.95, 0.05, 0.3], [-1.6, 0.6, 0.6]]) h.poly(fin, [[-0.4, c - 0.5], [a, b], [-0.3, c + 0.2]]);
      h.limb(horn, [[-0.1, -0.7], [-0.5, -1.35], [-1.15, -1.6]], [0.2, 0.15, 0.04]);
      h.blob(hide.color, [[-0.95, 0], [-0.62, -0.76], [0.2, -0.86], [0.86, -0.42], [1.6, -0.5], [2.2, -0.26], [2.28, 0.18], [1.8, 0.5], [0.9, 0.66], [-0.1, 0.86], [-0.8, 0.6]]);
      h.limb(horn, [[0.2, -0.76], [0.06, -1.5], [-0.5, -1.95]], [0.2, 0.15, 0.04]);
      h.blob(lerpColor(hide.color, hide.belly, 0.6), [[1.0, 0.24], [1.7, 0.2], [2.2, 0.12], [1.8, 0.5], [0.9, 0.66], [0.3, 0.7]], 0);
      const dark = distinct(hide.color, [ink, pale], 90);
      h.curve(dark, 0.1, [[2.1, 0.2], [1.5, 0.3], [0.9, 0.24], [0.62, 0.02]]);
      h.disc(dark, 1.95, -0.2, 0.13, 0.09, -0.3);
      if (mood === 'open') h.disc(dark, 0.5, -0.3, 0.15, 0.19);
      else h.arc(dark, 0.12, 0.5, mood === 'happy' ? -0.2 : -0.36, 0.23, mood === 'happy' ? Math.PI + 0.1 : 0.1, mood === 'happy' ? TAU - 0.1 : Math.PI - 0.1);
      h.disc(rose, 0.42, 0.24, 0.24, 0.15);
      if (towel < 0.4) {
        // A folded towel, as one does
        h.box(white, -0.62, -1.3, 1.15, 0.5, 0.14);
        h.flat(rose, -0.62, -1.12, 1.15, 0.12);
      }
    }, tilt, false, 0.085);
    /** The place of the nostril when the head is at (x, y) */
    const nose = (x: number, y: number, size: number, tilt: number): Dot => [x + (NOSE[0] * Math.cos(tilt) - NOSE[1] * Math.sin(tilt)) * size, y + (NOSE[0] * Math.sin(tilt) + NOSE[1] * Math.cos(tilt)) * size];
    interface Beast {
      x: number;
      y: number;
      size: number;
      hold: Hold;
      turned: boolean;
      hide: Hide;
      mood: 'happy' | 'shut' | 'open';
      towel: number;
      arm?: Dot;
      held?: (p: Pen) => void;
      rings?: boolean;
      back?: boolean;
    }
    const nostril = (b: Beast): Dot => {
      const end = b.hold.neck[b.hold.neck.length - 1];
      const [nx, ny] = nose(end[0] + 0.03, end[1] - 0.05, HEAD, b.hold.tilt);
      return [b.x + (b.turned ? -nx : nx) * b.size, b.y + ny * b.size];
    };
    const dragon = (b: Beast) => pen.at(b.x, b.y, b.size, (p) => {
      p.ctx.beginPath();
      p.ctx.rect(-3, -3, 6, 3);
      p.ctx.clip();
      if (b.back !== false) {
        coil(p, b.hide, [[-0.72, 0.14], [-0.76, -0.1], [-0.66, -0.24], [-0.6, -0.3]], [0.06, 0.05, 0.03, 0.008], -1);
        coil(p, b.hide, [[-0.58, 0.16], [-0.5, -0.06], [-0.34, -0.13], [-0.18, -0.02], [-0.12, 0.16]], [0.1, 0.11, 0.12, 0.12, 0.12], 1);
      }
      coil(p, b.hide, b.hold.neck, [0.135, 0.115, 0.085, 0.07], -1, true);
      const end = b.hold.neck[b.hold.neck.length - 1];
      head(p, b.hide, end[0] + 0.03, end[1] - 0.05, HEAD, b.hold.tilt, b.mood, b.towel);
      const reach = b.arm ?? [0.26, -0.03];
      const root: Dot = [-0.1, -0.08];
      p.limb(lerpColor(b.hide.color, ink, 0.08), [root, elbow(root, reach, 0.2, 0.2, -1), reach], [0.05, 0.042, 0.03]);
      for (const a of [-0.5, 0, 0.5]) p.limb(b.hide.belly, [reach, polar(0.05, a, reach[0], reach[1])], [0.016, 0.008], 0.008);
      if (b.held) p.at(reach[0], reach[1], 1, b.held);
    }, 0, b.turned);

    // ── Who bathes where. First the plan, because the steam lies behind everybody.
    interface Bath {
      x: number;
      y: number;
      row: number;
      col: number;
      scene: Scene;
      own: number[];
      way: 1 | -1;
      beasts: Beast[];
    }
    const baths: Bath[] = [];
    for (let row = rows[0]; row <= rows[1]; row++) for (let col = cols[0]; col <= cols[1]; col++) {
      const [x, y] = [offX + (col + (wrap(row, 2) ? 0.5 : 0)) * ACROSS, base(row)];
      if (Math.abs(x) - 1.5 > halfX || y - 1.3 > halfY || y + 0.5 < -halfY) continue;
      const own = rolls(cellAt(row, col), 8);
      const scene = SCENES[wrap(col * order + row * stride + sceneShift, SCENES.length)];
      const way = own[0] < 0.5 ? 1 : -1;
      const hide = hideOf(col + row * 3 + hideShift);
      const D = 0.94 * dragonSize;
      const beast = (dx: number, size: number, hold: Hold, turned = false, more: Partial<Beast> = {}): Beast => ({ x: x + dx * way, y, size: D * size, hold, turned: turned !== way < 0, hide, mood: own[1] < 0.5 ? 'happy' : 'shut', towel: own[2], ...more });
      const beasts: Beast[] = [];
      if (scene === 'hum') beasts.push(beast(-0.04, 1, HOLDS.up, false, { mood: 'happy', towel: 1 }));
      else if (scene === 'scrub') beasts.push(
        beast(0.3, 0.86, HOLDS.soak, false, { mood: 'shut' }),
        beast(-0.4, 0.86, HOLDS.tall, false, { back: false, hide: hideOf(col + row * 3 + hideShift + 2), arm: [0.3, -0.24], mood: 'happy', towel: 1, held: (p) => p.at(0, 0, 1, (t) => {
          // The whole tree, with its trunk for a handle
          t.line(wood, 0.035, [-0.05, 0], [0.12, 0]);
          for (const [dx, h] of [[0.08, 0.15], [0.15, 0.12], [0.22, 0.09]]) t.poly(leaf, [[dx, -h], [dx + 0.16, 0], [dx, h]]);
        }, 0.5) }),
      );
      else if (scene === 'rings') beasts.push(beast(-0.24, 0.96, HOLDS.soak), beast(0.34, 0.6, HOLDS.up, false, { hide: hideOf(col + row * 3 + hideShift + 1), mood: 'open', towel: 1, rings: true, back: false }));
      else if (scene === 'towels') beasts.push(beast(-0.02, 1, HOLDS.tall));
      else if (scene === 'knight') beasts.push(beast(-0.18, 0.98, HOLDS.bend, false, { mood: 'happy', arm: [0.12, -0.03] }));
      else if (scene === 'steps') beasts.push(beast(0.02, 1, HOLDS.soak, false, { mood: 'shut', towel: 0 }));
      else if (scene === 'tea') beasts.push(beast(-0.12, 1, HOLDS.soak, false, { mood: 'happy' }));
      else beasts.push(beast(0.06, 1, HOLDS.tall, false, { mood: 'happy' }));
      baths.push({ x, y, row, col, scene, own, way, beasts });
    }

    // ── Bath house: tiled walls with columns, windows, taps and lamps
    pen.flat(wall, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const tiles = ['checks', 'diamonds', 'scales', 'stars', 'zigzag', 'rings', 'triangles', 'waves'] as const;
    for (let row = rows[0]; row <= rows[1]; row++) {
      const y = base(row);
      if (y - DOWN > halfY || y + 0.3 < -halfY) continue;
      const kind = tiles[wrap(row * 3 + Math.floor(seed[6] * 8), tiles.length)];
      const step = unit > 90 ? 0.13 : 0.26;
      const from = offX + Math.floor((-halfX - offX) / ACROSS - 1) * ACROSS;
      pen.clip((c) => c.rect(-halfX - 0.1, y - DOWN + 0.14, halfX * 2 + 0.2, DOWN - 0.3), () => pen.at(from, y - DOWN, 1, (p) => {
        weave(p, bathHouse > 0.35 ? kind : 'checks', lerpColor(wall, pale, 0.05 + bathHouse * 0.09), lerpColor(wall, glow, 0.2), [0, 0, halfX - from + 0.2, DOWN], step);
      }));
      pen.flat(floor, -halfX - 1, y - 0.18, halfX * 2 + 2, 0.36);
      const cell = 0.13;
      pen.form(lerpColor(floor, white, 0.42), (c) => {
        for (let i = Math.floor((-halfX - offX) / cell) - 1; i * cell + offX < halfX + 0.1; i++) for (const j of [0, 1, 2]) if (wrap(i + j, 2)) c.rect(offX + i * cell, y - 0.18 + j * 0.12, cell, 0.12);
      }, 0);
      pen.flat(deep(look, wall, 0.4), -halfX - 1, y + 0.18, halfX * 2 + 2, 0.035);
      pen.flat(brass, -halfX - 1, y - 0.2, halfX * 2 + 2, 0.022);
    }
    for (const { x, y, col, row, own } of baths) {
      const cx = x - ACROSS / 2;
      // A column between two baths
      const stripe = hides[wrap(col + row, hides.length)];
      if (own[3] < bathHouse + 0.1) {
        pen.box(stone, cx - 0.06, y - DOWN + 0.2, 0.12, DOWN - 0.36, 0.01);
        pen.clip((c) => c.rect(cx - 0.06, y - DOWN + 0.2, 0.12, DOWN - 0.36), () => weave(pen, 'slant', stripe, white, [cx - 0.06, y - DOWN + 0.2, cx + 0.06, y - 0.16], 0.1));
        pen.box(brass, cx - 0.09, y - 0.22, 0.18, 0.06, 0.01);
      }
    }

    // ── Steam: broad bands through the hall. Breath and curls run into them.
    const thick = 0.45 + steam * 0.6;
    const band = (row: number) => (x: number) => base(row) - 0.79 + Math.sin(x * 1.45 + row * 2.1 + seed[7] * TAU) * 0.075 + Math.sin(x * 3.1 + row + seed[8] * TAU) * 0.028;
    const flows: { points: Dot[]; w: number }[] = [];
    const left = Math.floor((-halfX - 0.4) / 0.14) * 0.14;
    for (let row = rows[0]; row <= rows[1]; row++) {
      const line = band(row);
      if (line(0) - 0.5 > halfY || line(0) + 0.5 < -halfY) continue;
      const points: Dot[] = [];
      for (let x = left; x < halfX + 0.5; x += 0.14) points.push([x, line(x)]);
      flows.push({ points, w: 0.23 * thick });
      const gap = 0.52;
      for (let i = Math.floor((-halfX - offX) / gap) - 2; i * gap + offX < halfX + 1; i++) {
        const own = rolls(steamAt(row, i), 5);
        if (own[0] > 0.25 + steam * 0.65) continue;
        const x = offX + (i + own[1] * 0.5) * gap;
        const R = 0.12 + own[2] * 0.06;
        const down = own[3] < 0.35 ? -1 : 1;
        const go = own[4] < 0.5 ? 1 : -1;
        const curl: Dot[] = [[x - go * 0.3, line(x - go * 0.3)], [x - go * 0.15, line(x - go * 0.15)]];
        const turns = unit > 90 ? 17 : 11;
        for (let s = 0; s <= turns; s++) {
          const t = s / turns;
          const r = R * (1 - t * 0.74);
          const a = Math.PI / 2 - t * TAU * 1.35;
          curl.push([x + Math.cos(a) * r * go, line(x) - R * down + Math.sin(a) * r * down]);
        }
        flows.push({ points: curl, w: 0.085 * thick });
      }
    }
    for (const { beasts, y, row, own } of baths) for (const b of beasts) if (!b.rings) {
      const [nx, ny] = nostril(b);
      const go = b.turned ? -1 : 1;
      const line = band(row);
      const lift = line(nx + go * 0.42) - ny;
      flows.push({ points: [[nx - go * 0.02, ny], [nx + go * 0.12, ny + 0.015], [nx + go * 0.22, ny + lift * 0.28], [nx + go * 0.25, ny + lift * 0.66], [nx + go * 0.4, line(nx + go * 0.4)], [nx + go * 0.62, line(nx + go * 0.62)]], w: 0.1 * thick });
      if (own[4] < steam) flows.push({ points: [[nx - go * 0.02, ny], [nx + go * 0.12, ny + 0.02], ...Array.from({ length: 13 }, (_, s): Dot => {
        const r = 0.085 * (1 - (s / 12) * 0.7);
        const a = -Math.PI / 2 + (s / 12) * TAU * 1.2;
        return [nx + go * (0.2 + Math.cos(a) * r), Math.min(ny + 0.105, y - 0.09) + Math.sin(a) * r];
      })], w: 0.055 * thick });
    }
    for (const [share, color, more] of [[1, deep(look, cool, 0.5), 0.022], [1, mist[1], 0], [0.7, mist[0], 0], [0.44, mist[1], 0], [0.16, mist[0], 0]] as const) for (const flow of flows) {
      pen.curve(color, flow.w * share + more, flow.points);
    }
    for (const { x, y, way, scene } of baths) {
      if (scene === 'hum') {
        // The window which is all fog, with a face somebody drew
        const wx = x + 0.44 * way;
        pen.ball(brass, wx, y - 0.56, 0.25);
        pen.disc(lerpColor(white, cool, 0.24), wx, y - 0.56, 0.21);
        pen.arc(lerpColor(cool, ink, 0.3), 0.022, wx, y - 0.55, 0.1, 0.4, Math.PI - 0.4);
        for (const s of [-1, 1]) pen.line(lerpColor(cool, ink, 0.3), 0.024, [wx + s * 0.05, y - 0.63], [wx + s * 0.05, y - 0.59]);
      }
    }
    // Lamps hang into the steam
    for (const { x, y, own, col } of baths) if (own[5] < bathHouse) {
      const lx = x + ACROSS * 0.5;
      pen.line(ink, 0.01, [lx, y - DOWN + 0.2], [lx, y - 0.72]);
      pen.disc(withAlpha(glow, 0.32), lx, y - 0.63, 0.17);
      pen.ball(glow, lx, y - 0.63, 0.075, 0.09);
      for (const s of [-0.034, 0, 0.034]) pen.line(hides[wrap(col, hides.length)], 0.011, [lx + s, y - 0.7], [lx + s, y - 0.56]);
      pen.box(brass, lx - 0.045, y - 0.735, 0.09, 0.025, 0.008);
      pen.box(brass, lx - 0.04, y - 0.55, 0.08, 0.022, 0.008);
    }

    const person = (x: number, y: number, size: number, k: number, row: number, pose: Pose, mirror: boolean, more: Partial<Wear> = {}, extra: Extras = {}) => {
      const wear = { ...wearOf(look, wearAt(row, k), wall, brights.map((color) => toned(look, color, 0.72))), hat: 'none' as Hat, ...more };
      pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), 0, mirror, 0.024);
    };
    const armour: Partial<Wear> = { top: metal, low: lerpColor(metal, ink, 0.22), trim: white, cloth: 1, sleeve: 1, legs: 'trousers', shoe: lerpColor(ink, pale, 0.3), hat: 'helmet', hatColor: metal, style: 0 };
    const feather = (h: Pen) => h.limb(rose, [[-0.1, -1.1], [-0.5, -1.7], [-1.35, -1.5]], [0.2, 0.32, 0.08]);

    // ── The baths
    const [RX, RY] = [0.68, 0.17];
    for (const { x, y, row, col, scene, own, way, beasts } of baths) {
      const rim = hides[wrap(col * 2 + row, hides.length)];
      // Pool with a step and a rim of tiles
      pen.ball(deep(look, stone, 0.3), x, y + 0.13, RX + 0.12, RY + 0.05);
      pen.ball(stone, x, y + 0.075, RX + 0.09, RY + 0.045);
      const count = unit > 90 ? 40 : 24;
      for (let i = 0; i < count; i += 2) {
        const [a, b] = [(i / count) * TAU, ((i + 1) / count) * TAU];
        pen.form(rim, (c) => {
          c.ellipse(x, y + 0.055, RX + 0.075, RY + 0.035, 0, a, b);
          c.ellipse(x, y + 0.055, RX + 0.01, RY, 0, b, a, true);
          c.closePath();
        }, 0);
      }
      pen.ball(water, x, y + 0.055, RX, RY - 0.015);
      pen.clip((c) => c.ellipse(x, y + 0.055, RX, RY - 0.015, 0, 0, TAU), () => {
        for (let j = 0; j < (unit > 90 ? 4 : 2); j++) pen.stroke(j % 2 ? lerpColor(water, white, 0.6) : lerpColor(water, cool, 0.45), 0.014, (c) => {
          const wy = y - 0.055 + j * 0.07;
          c.moveTo(x - RX, wy);
          for (let i = 0; i < 9; i++) c.quadraticCurveTo(x - RX + (i + 0.5) * 0.16, wy + (i % 2 ? 0.028 : -0.028), x - RX + (i + 1) * 0.16, wy);
        });
      });
      // A tap in the shape of a swan's neck
      if (own[6] < bathHouse && scene !== 'towels' && scene !== 'steps') {
        const tx = x - 0.62 * way;
        pen.line(lerpColor(white, water, 0.35), 0.035, [tx + 0.13 * way, y - 0.3], [tx + 0.13 * way, y + 0.02]);
        pen.limb(brass, [[tx, y - 0.06], [tx, y - 0.3], [tx + 0.07 * way, y - 0.38], [tx + 0.13 * way, y - 0.3]], [0.028, 0.024, 0.024, 0.026]);
        pen.ball(rose, tx - 0.03 * way, y - 0.22, 0.03);
      }
      const swim = (dx: number, k: number, pose: Partial<Pose>, mirror: boolean, extra: Extras = {}, size = 0.4) => pen.clip((c) => c.rect(x - 2, y - 2, 4, 2.045), () => person(x + dx * way, y + 0.045 + size * 0.5, size, col * 9 + k, row, { hip: [0, -0.44], neck: [0, -0.76], hands: [[-0.2, -0.56], [0.2, -0.56]], feet: [[-0.06, 0], [0.06, 0]], face: 1, mood: 'smile', ...pose }, mirror, {}, extra));
      const flip = way < 0;
      const W = 0.44;

      if (scene === 'knight') {
        // The bench stands in front, he lies on his belly
        for (const b of beasts) dragon(b);
        const [bx, by] = [x + 0.36 * way, y - 0.02];
        pen.box(wood, bx - 0.29, by, 0.58, 0.045, 0.012);
        for (const s of [-1, 1]) pen.line(wood, 0.035, [bx + s * 0.23, by + 0.05], [bx + s * 0.23, by + 0.2]);
        pen.at(bx, by, 1, (p) => {
          p.limb(metal, [[-0.24, -0.035], [-0.05, -0.045]], [0.028, 0.036]);
          p.limb(wearOf(look, wearAt(row, col * 9 + 6), wall).skin, [[-0.05, -0.055], [0.14, -0.055]], [0.05, 0.052]);
          p.limb(white, [[-0.09, -0.058], [0.0, -0.06]], [0.054, 0.056]);
          p.limb(metal, [[0.13, -0.05], [0.19, 0.03]], [0.026, 0.022]);
          p.at(0.215, -0.07, 0.06, (h) => {
            h.ball(metal, 0, 0, 1);
            h.poly(lerpColor(metal, pale, 0.4), [[0.1, -0.35], [1.2, 0.0], [0.4, 0.75], [0, 0.4]]);
            for (const s of [-0.05, 0.22]) h.line(ink, 0.1, [0.35, s], [0.8, s + 0.02]);
            feather(h);
          }, 0.25, false, 0.13);
        }, 0, flip);
        // The claw on his back
        const [px, py] = [bx - 0.0 * way, by - 0.13];
        const b = beasts[0];
        pen.limb(lerpColor(b.hide.color, ink, 0.08), [[b.x + 0.02 * way, y - 0.2], [x + 0.12 * way, y - 0.3], [px, py]], [0.05, 0.045, 0.034]);
        for (const a of [0.9, 1.6, 2.3]) pen.limb(b.hide.belly, [[px, py], polar(0.055, a, px, py)], [0.017, 0.01], 0.008);
      } else for (const b of beasts) dragon(b);

      if (scene === 'rings') {
        const b = beasts[1];
        const [nx, ny] = nostril(b);
        const go = b.turned ? -1 : 1;
        for (const [i, r] of [0.045, 0.065, 0.085].entries()) for (const [w, color] of [[0.042, deep(look, cool, 0.4)], [0.026, white]] as const) pen.stroke(color, w, (c) => c.ellipse(nx + go * (0.05 + i * 0.1), ny - 0.05 - i * 0.14, r * 0.75, r, go * 0.5, 0, TAU));
      } else if (scene === 'hum') {
        for (const [dx, dy] of [[-0.42, -0.5], [-0.3, -0.62]]) {
          const [nx, ny] = [x + dx * way, y + dy];
          pen.disc(glow, nx, ny, 0.03, 0.022, -0.3);
          pen.line(glow, 0.012, [nx + 0.026, ny], [nx + 0.026, ny - 0.1], [nx + 0.06, ny - 0.075]);
        }
        swim(0.47, 0, { hands: [[-0.14, -0.6], [0.05, -0.98]], mood: 'laugh' }, flip);
      } else if (scene === 'towels') {
        person(x + 0.6 * way, y + 0.19, W, col * 9 + 1, row, { hip: [0, -0.45], neck: [0, -0.77], hands: [[0.2, -0.58], [0.22, -0.56]], feet: [[-0.1, 0], [0.1, 0]], face: 1, mood: 'smile' }, !flip, armour, { head: feather, held: [null, (h) => {
          for (let i = 0; i < 5; i++) h.box([white, rose, glow, white, brass][i], -0.09 + (i % 2) * 0.012, -0.075 - i * 0.065, 0.25, 0.065, 0.025);
        }] });
      } else if (scene === 'steps') {
        person(x + 0.6 * way, y + 0.17, W, col * 9 + 2, row, { hip: [0, -0.45], neck: [-0.02, -0.77], hands: [[0.22, -0.86], [0.26, -0.8]], feet: [[-0.1, 0], [0.08, 0]], face: 1, mood: 'laugh' }, !flip, {}, { held: [null, (h) => h.at(0.04, 0, 1, (q) => {
          q.poly(wood, [[-0.09, -0.08], [0.09, -0.08], [0.07, 0.08], [-0.07, 0.08]]);
          q.line(brass, 0.02, [-0.08, 0], [0.08, 0]);
          q.limb(lerpColor(white, water, 0.4), [[0.02, -0.08], [0.16, -0.06], [0.22, 0.14]], [0.05, 0.05, 0.02], 0);
        }, 0.9)] });
      } else if (scene === 'tea') {
        swim(0.3, 3, { hands: [[-0.1, -0.52], [0.2, -0.66]], mood: 'laugh' }, false, { held: [null, (h) => h.box(white, -0.03, -0.09, 0.09, 0.09, 0.02)] });
        swim(0.55, 4, { hands: [[-0.1, -0.52], [0.2, -0.62]] }, true, { held: [null, (h) => h.box(glow, -0.03, -0.09, 0.09, 0.09, 0.02)] });
        // The tray swims, too
        pen.ball(wood, x + 0.43 * way, y + 0.085, 0.13, 0.03);
        pen.ball(rose, x + 0.43 * way, y + 0.035, 0.05, 0.045);
        pen.line(rose, 0.018, [x + 0.47 * way, y + 0.04], [x + 0.52 * way, y + 0.01]);
      } else if (scene === 'brush') {
        // Somebody has the long brush for the back
        person(x - 0.62 * way, y + 0.17, W, col * 9 + 5, row, { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[0.22, -0.7], [0.16, -0.58]], feet: [[-0.12, 0], [0.1, 0]], face: 1, mood: 'puff' }, flip, {}, { held: [(h) => {
          h.line(wood, 0.03, [-0.1, 0.16], [0.24, -0.1]);
          h.at(0.27, -0.1, 1, (q) => {
            q.box(brass, -0.1, -0.03, 0.2, 0.045, 0.01);
            for (let i = 0; i < 6; i++) q.line(white, 0.018, [-0.08 + i * 0.032, 0.02], [-0.08 + i * 0.032, 0.07]);
          }, 0.4);
          for (const [bx, by, r] of [[0.32, 0.02, 0.045], [0.4, -0.03, 0.035], [0.24, 0.03, 0.03]]) h.ball(white, bx, by, r, r, 0, 0.01);
        }, null] });
        swim(0.52, 7, { hands: [[-0.2, -0.56], [0.24, -0.6]], mood: 'sleep' }, !flip);
      }
      // Small waves around all that stands in the water
      for (const b of beasts) pen.stroke(white, 0.014, (c) => {
        const s = b.turned ? -1 : 1;
        for (const [dx, w] of [[-0.12, 0.17], [-0.5, 0.13]]) if (b.back !== false || dx > -0.3) {
          const cx = b.x + s * dx * b.size;
          c.moveTo(cx - w, y);
          c.quadraticCurveTo(cx, y + 0.045, cx + w, y);
        }
      });
    }
    ctx.restore();
  },
};
