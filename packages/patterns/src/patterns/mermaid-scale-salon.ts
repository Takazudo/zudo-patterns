import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'scaleSize', label: 'Scale Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'styling', label: 'Styling (half done to dry)', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top' | 'crown' | 'paper';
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
  /** Nothing below the hip, for people with a tail or behind a table */
  legless?: boolean;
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
  } else if (hat === 'crown') {
    pen.poly(color, [[-0.86, -0.5], [-1, -1.5], [-0.5, -1.04], [0, -1.66], [0.5, -1.04], [1, -1.5], [0.86, -0.5]]);
    for (const x of [-1, 0, 1]) pen.disc(light(look, color, 0.6), x, x ? -1.5 : -1.66, 0.14);
  } else if (hat === 'paper') {
    pen.poly(color, [[-1.4, -0.5], [0, -1.8], [1.4, -0.5]]);
    pen.facet(deep(look, color, 0.14), [0, -1.8], [1.4, -0.5], [0.2, -0.5]);
    pen.poly(light(look, color, 0.5), [[-1.4, -0.42], [-1.15, -0.8], [1.15, -0.8], [1.4, -0.42]]);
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
  if (!extra.legless) {
    leg(0);
    leg(1);
  }
  if (wear.legs === 'skirt' && !extra.legless) {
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
  const size = wear.child ? 0.15 : 0.112;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

// ── Stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Half of the picture, in drawing units */
  halfX: number;
  halfY: number;
  /** Line colour with a little of the palette */
  line: string;
  /** Strong colours at one brightness, for clothes and things */
  paints: string[];
}

/** Moves the origin to the middle of the picture and scales to drawing units. The pattern calls `ctx.restore()`. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): Stage {
  const { width, height } = options;
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
  return {
    pen: new Pen(ctx, look, unit, rim),
    look,
    halfX: width / 2 / unit,
    halfY: height / 2 / unit,
    line: lerpColor(look.ink, colors[0], 0.06),
    paints: colors.map((color) => toned(look, color, look.night ? 0.6 : 0.52)),
  };
}

/** A tint of the background: `by` of a colour, a little lighter or darker than the paper itself */
const tint = (look: Look, color: string, by: number, level?: number) => (level === undefined ? lerpColor(look.bg, color, by) : toned(look, lerpColor(look.bg, color, by), level));

// ── Cloth ─────────

const CLOTHS = ['stripes', 'bands', 'dots', 'checks', 'zigzag', 'diamonds', 'scales', 'gingham', 'waves', 'flowers', 'stars', 'triangles', 'slant', 'rings', 'plaid', 'leaves', 'bricks', 'hearts'] as const;
type Cloth = (typeof CLOTHS)[number];

/** Fills an area with a woven or printed pattern. Clip first. `s` is the size of one repeat. */
function drawCloth(pen: Pen, kind: Cloth, [base, mark, extra]: readonly [string, string, string], [x0, y0, x1, y1]: Area, size: number) {
  const { ctx, pixel } = pen;
  const s = Math.max(size, 5 / pixel);
  pen.flat(base, x0, y0, x1 - x0, y1 - y0);
  const [i0, i1, j0, j1] = [Math.floor(x0 / s) - 1, Math.ceil(x1 / s) + 1, Math.floor(y0 / s) - 1, Math.ceil(y1 / s) + 1];
  const each = (color: string, draw: (x: number, y: number, i: number, j: number) => void) => {
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) draw(i * s, j * s, i, j);
    ctx.fillStyle = color;
    ctx.fill();
  };
  const dot = (x: number, y: number, r: number) => {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  };
  const odd = (n: number) => wrap(n, 2) === 1;
  const rows = (color: string, width: number, trace: (y: number) => void) => {
    ctx.beginPath();
    for (let j = j0; j <= j1; j++) trace(j * s);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / pixel);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    ctx.stroke();
  };
  if (kind === 'stripes') for (let i = i0; i <= i1; i++) {
    pen.flat(mark, i * s, y0, s * 0.5, y1 - y0);
    pen.flat(extra, i * s + s * 0.68, y0, s * 0.12, y1 - y0);
  }
  else if (kind === 'bands') for (let j = j0; j <= j1; j++) pen.flat(odd(j) ? mark : extra, x0, j * s, x1 - x0, s * 0.5);
  else if (kind === 'dots') {
    each(mark, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * 0.27));
  } else if (kind === 'checks') each(mark, (x, y, i, j) => {
    if (odd(i + j)) ctx.rect(x, y, s, s);
  });
  else if (kind === 'zigzag') for (const [color, shift] of [[mark, 0], [extra, 0.5]] as const) rows(color, s * 0.26, (y) => {
    for (let i = 0; i <= (i1 - i0) * 2; i++) ctx[i ? 'lineTo' : 'moveTo']((i0 + i / 2) * s, y + shift * s + (odd(i) ? -s * 0.22 : s * 0.22));
  });
  else if (kind === 'diamonds') {
    for (const [color, r] of [[mark, 0.5], [extra, 0.2]] as const) each(color, (x, y) => {
      ctx.moveTo(x, y - s * r);
      ctx.lineTo(x + s * r, y);
      ctx.lineTo(x, y + s * r);
      ctx.lineTo(x - s * r, y);
      ctx.closePath();
    });
  } else if (kind === 'scales') for (let j = j0; j <= j1 * 2; j++) {
    if (j * s * 0.5 > y1 + s) break;
    ctx.beginPath();
    for (let i = i0; i <= i1; i++) dot(i * s + (odd(j) ? s / 2 : 0), y1 - (j - j0) * s * 0.5 + s * 0.2, s * 0.5);
    ctx.fillStyle = odd(j) ? mark : base;
    ctx.fill();
    ctx.strokeStyle = extra;
    ctx.lineWidth = s * 0.09;
    ctx.stroke();
  }
  else if (kind === 'gingham') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.5), i * s, y0, s * 0.5, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.6), x0, j * s, x1 - x0, s * 0.5);
  } else if (kind === 'waves') for (const [color, shift, w] of [[mark, 0, 0.32], [extra, 0.5, 0.12]] as const) rows(color, s * w, (y) => {
    ctx.moveTo(i0 * s, y + shift * s);
    for (let i = i0; i <= i1; i++) ctx.quadraticCurveTo((i + 0.5) * s, y + shift * s + (odd(i) ? -s * 0.42 : s * 0.42), (i + 1) * s, y + shift * s);
  });
  else if (kind === 'flowers') {
    each(mark, (x, y, _, j) => {
      const cx = x + (odd(j) ? s / 2 : 0);
      for (let k = 0; k < 5; k++) dot(...polar(s * 0.2, (k / 5) * TAU, cx, y), s * 0.15);
    });
    each(extra, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * 0.12));
  } else if (kind === 'stars') each(mark, (x, y, _, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    for (let k = 0; k < 10; k++) {
      const [a, b] = polar(s * (k % 2 ? 0.15 : 0.36), (k / 10) * TAU - Math.PI / 2, cx, y);
      if (k) ctx.lineTo(a, b);
      else ctx.moveTo(a, b);
    }
    ctx.closePath();
  });
  else if (kind === 'triangles') for (const [color, turn] of [[mark, 0], [extra, 1]] as const) each(color, (x, y, i, j) => {
    if (turn && odd(i + j)) return;
    const flip = turn ? 1 : 0;
    ctx.moveTo(x + flip * s * 0.5, y + (flip ? 0 : s));
    ctx.lineTo(x + s * 0.5 + flip * s * 0.5, y + (flip ? s : 0));
    ctx.lineTo(x + s + flip * s * 0.5, y + (flip ? 0 : s));
    ctx.closePath();
  });
  else if (kind === 'slant') {
    ctx.beginPath();
    const drop = y1 - y0;
    for (let x = x0 - drop - s; x < x1 + s; x += s) {
      ctx.moveTo(x, y1);
      ctx.lineTo(x + drop, y0);
      ctx.lineTo(x + drop + s * 0.48, y0);
      ctx.lineTo(x + s * 0.48, y1);
      ctx.closePath();
    }
    ctx.fillStyle = mark;
    ctx.fill();
  } else if (kind === 'rings') for (const [color, r] of [[mark, 0.44], [base, 0.3], [extra, 0.17]] as const) each(color, (x, y, _, j) => dot(x + (odd(j) ? s / 2 : 0), y, s * r));
  else if (kind === 'plaid') {
    for (let i = i0; i <= i1; i++) pen.flat(withAlpha(mark, 0.62), i * s, y0, s * 0.42, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(withAlpha(mark, 0.62), x0, j * s, x1 - x0, s * 0.42);
    for (let i = i0; i <= i1; i++) pen.flat(extra, i * s + s * 0.66, y0, s * 0.08, y1 - y0);
    for (let j = j0; j <= j1; j++) pen.flat(extra, x0, j * s + s * 0.66, x1 - x0, s * 0.08);
  } else if (kind === 'leaves') each(mark, (x, y, i, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    const lean = odd(i + j) ? 1 : -1;
    ctx.moveTo(cx - lean * s * 0.32, y + s * 0.32);
    ctx.quadraticCurveTo(cx - lean * s * 0.34, y - s * 0.3, cx + lean * s * 0.32, y - s * 0.32);
    ctx.quadraticCurveTo(cx + lean * s * 0.34, y + s * 0.3, cx - lean * s * 0.32, y + s * 0.32);
  });
  else if (kind === 'bricks') each(mark, (x, y, _, j) => ctx.rect(x + (odd(j) ? s * 0.5 : 0) + s * 0.06, y + s * 0.1, s * 0.88, s * 0.8));
  else each(mark, (x, y, _, j) => {
    const cx = x + (odd(j) ? s / 2 : 0);
    const r = s * 0.3;
    ctx.moveTo(cx, y + r);
    ctx.bezierCurveTo(cx - r * 1.9, y - r * 0.2, cx - r * 0.9, y - r * 1.5, cx, y - r * 0.45);
    ctx.bezierCurveTo(cx + r * 0.9, y - r * 1.5, cx + r * 1.9, y - r * 0.2, cx, y + r);
  });
}

/** Three colours of one cloth that can be told apart */
function clothColors(look: Look, paints: readonly string[], a: number, b: number, c: number): [string, string, string] {
  const base = pick([...paints, look.pale], a);
  const rest = [...paints.slice(Math.floor(b * paints.length)), ...paints, look.pale, look.ink];
  const mark = distinct(base, rest, 95);
  const third = distinct(mark, [pick([...paints, look.pale], c), look.pale, look.ink, base].filter((color) => color !== base), 80);
  return [base, mark, third];
}

/** A form filled with cloth */
function clothForm(pen: Pen, trace: (ctx: Ctx) => void, kind: Cloth, colors: readonly [string, string, string], area: Area, size: number, rim = pen.rim, edge?: string) {
  pen.form(colors[0], trace, rim, edge);
  if (pen.pixel * size > 1.6) pen.clip(trace, () => drawCloth(pen, kind, colors, area, size));
}

// ── Poses for people ─────────

const STANCES = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.2, -1.04]], feet: [[-0.07, 0], [0.07, 0]], arms: [1, 1], face: 0, mood: 'laugh' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -1.02], [0.2, -1.04]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  shrug: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.26, -0.68], [0.26, -0.68]], feet: [[-0.07, 0], [0.07, 0]], arms: [-1, 1], face: 0, mood: 'open' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.3, -0.88]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  look: { hip: [-0.02, -0.46], neck: [0.03, -0.77], hands: [[0.12, -0.56], [0.17, -0.55]], feet: [[-0.08, 0], [0.06, 0]] },
  walk: { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[0.14, -0.5], [-0.12, -0.5]], feet: [[-0.17, -0.02], [0.14, 0]] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  carry: { hip: [0, -0.45], neck: [-0.02, -0.77], hands: [[0.24, -0.62], [0.27, -0.58]], feet: [[-0.15, -0.01], [0.13, 0]] },
  lift: { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.13, -1.08], [0.13, -1.08]], feet: [[-0.1, 0], [0.1, 0]], face: 0 },
  push: { hip: [-0.08, -0.42], neck: [0.12, -0.68], hands: [[0.38, -0.62], [0.4, -0.54]], feet: [[-0.36, 0], [-0.02, 0]], mood: 'puff' },
  pull: { hip: [-0.14, -0.4], neck: [-0.22, -0.7], hands: [[0.08, -0.58], [0.1, -0.54]], feet: [[0.02, 0], [0.14, 0]], mood: 'puff' },
  reach: { hip: [0, -0.46], neck: [0.04, -0.77], hands: [[0.2, -1.03], [0.28, -0.96]], feet: [[-0.1, 0], [0.08, 0]] },
  bend: { hip: [-0.1, -0.43], neck: [0.14, -0.6], hands: [[0.24, -0.34], [0.32, -0.36]], feet: [[-0.12, 0], [0.04, 0]] },
  kneel: { hip: [-0.06, -0.24], neck: [0.02, -0.55], hands: [[0.24, -0.36], [0.27, -0.32]], feet: [[-0.26, 0], [0.08, 0]] },
  crawl: { hip: [-0.2, -0.26], neck: [0.12, -0.33], hands: [[0.16, -0.02], [0.28, -0.02]], feet: [[-0.42, -0.01], [-0.36, -0.01]], arms: [1, 1], nod: -1.1 },
  /** On a seat at the height of 0.26 */
  sit: { hip: [-0.06, -0.28], neck: [-0.04, -0.6], hands: [[0.14, -0.34], [0.17, -0.32]], feet: [[0.17, 0], [0.22, 0]] },
  sitFront: { hip: [0, -0.28], neck: [0, -0.6], hands: [[-0.12, -0.32], [0.12, -0.32]], feet: [[-0.1, 0], [0.1, 0]], face: 0 },
  floor: { hip: [-0.1, -0.07], neck: [-0.12, -0.39], hands: [[0.1, -0.2], [0.14, -0.18]], feet: [[0.26, 0], [0.32, 0]] },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.16, -1.0], [0.18, -0.8]], feet: [[0.12, -0.14], [0.06, 0]] },
  dance: { hip: [0.02, -0.46], neck: [-0.03, -0.77], hands: [[-0.28, -0.9], [0.26, -0.96]], feet: [[-0.02, 0], [0.28, -0.14]], arms: [1, -1], legs: [1, -1], face: 0, mood: 'laugh' },
} satisfies Record<string, Pose>;

/** The same clothes on a child: no beard and no grey hair */
const young = (look: Look, wear: Wear): Wear => ({ ...wear, child: true, style: wear.style === 6 ? 7 : wear.style, hair: look.hairs.includes(wear.hair) ? wear.hair : distinct(wear.skin, look.hairs, 60), build: Math.min(wear.build, 1.1) });

/** Puts a person on the ground at a place, `size` units tall */
const actor = (pen: Pen, wear: Wear, pose: Pose, x: number, y: number, size: number, mirror = false, extra?: Extras, turn = 0) => pen.at(x, y, size, (p) => drawPerson(p, wear, pose, extra), turn, mirror, 0.05);
const starAt = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) {
    const [a, b] = polar(i % 2 ? r * inner : r, (i / points) * Math.PI + turn, x, y);
    if (i) c.lineTo(a, b);
    else c.moveTo(a, b);
  }
  c.closePath();
};
const cloudAt = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x - r * 2.4, y);
  c.arc(x - r * 1.5, y - r * 0.4, r * 0.9, Math.PI * 0.85, Math.PI * 1.6);
  c.arc(x, y - r * 0.9, r * 1.2, Math.PI * 1.1, Math.PI * 1.9);
  c.arc(x + r * 1.6, y - r * 0.4, r * 0.9, Math.PI * 1.4, Math.PI * 0.15);
  c.closePath();
};
/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Tails ─────────

/** Which colour (0 to 2) a scale gets: `i` runs along the tail from the waist, `j` across it from the middle */
interface Coat {
  tone: (i: number, j: number) => number;
  mark?: 'dot' | 'ring' | 'line';
  /** Fixed colours by hue, for tiger and herring; otherwise the palette decides */
  hues?: readonly (readonly [number, number])[];
}

const COATS: readonly Coat[] = [
  { tone: (i, j) => ((i * 3 + Math.abs(j) * 2) % 7 < 2 ? 1 : (i + 4) % 9 === 0 ? 1 : 0), hues: [[30, 0.62], [20, 0.12], [45, 0.85]] }, // tiger
  { tone: (_, j) => (j < -0.6 ? 1 : j > 0.9 ? 2 : 0), mark: 'line', hues: [[205, 0.78], [210, 0.3], [205, 0.95]] }, // herring
  { tone: (i) => (i % 4 < 2 ? 0 : 1) },
  { tone: (i, j) => Math.round(i + j * 2) % 2 },
  { tone: () => 0, mark: 'dot' },
  { tone: (i, j) => Math.floor((i + Math.abs(j) * 2) / 2) % 3 },
  { tone: (_, j) => (Math.round(Math.abs(j) * 2) % 2 ? 1 : 0), mark: 'line' },
  { tone: (i) => i % 3 },
  { tone: (i, j) => (i % 6 === 0 || (i % 6 === 3 && Math.abs(j) < 0.7) ? 1 : 0), mark: 'ring' },
  { tone: (i, j) => ((i % 5) + Math.abs(j) * 2 < 2.2 ? 1 : 0) },
  { tone: (i) => (i < 8 ? 0 : i < 16 ? 2 : 1), mark: 'dot' },
  { tone: (i, j) => ((i * 5 + Math.round(j * 2) * 3) % 11 < 3 ? 1 : 0), mark: 'dot' },
  { tone: (i, j) => (Math.floor(i / 3 + j) % 2 === 0 ? 0 : 1) },
  { tone: (i) => (i % 2 ? 1 : 0), mark: 'ring' },
];

interface TailLook {
  coat: Coat;
  colors: readonly [string, string, string];
  /** Scales without paint */
  bare: string;
  /** Share of the tail that has its colour, 0 to 1 */
  done: number;
  size: number;
  line: string;
}

function drawTail(pen: Pen, path: readonly Dot[], widths: readonly number[], { coat, colors, bare, done, size, line }: TailLook) {
  const { ctx, look, pixel } = pen;
  const spots = sampleLimb(path, widths, 14);
  const lengths = [0];
  for (let i = 1; i < spots.length; i++) lengths.push(lengths[i - 1] + Math.hypot(spots[i][0] - spots[i - 1][0], spots[i][1] - spots[i - 1][1]));
  const total = lengths[lengths.length - 1];
  const at = (distance: number) => {
    let i = 1;
    while (i < spots.length - 1 && lengths[i] < distance) i++;
    const [a, b] = [spots[i - 1], spots[i]];
    const t = Math.max(0, Math.min(1, (distance - lengths[i - 1]) / (lengths[i] - lengths[i - 1] || 1)));
    return { x: mix(a[0], b[0], t), y: mix(a[1], b[1], t), w: mix(a[2], b[2], t), turn: Math.atan2(b[1] - a[1], b[0] - a[0]) };
  };
  const paint = (color: string) => (done > 0.55 ? color : bare);

  // The fin at the end, with rays
  const end = at(total);
  pen.at(end.x, end.y, 1, (p) => {
    for (const s of [-1, 1]) {
      const lobe: Dot[] = [[-0.04, 0], [0.08, s * 0.07], [0.17, s * 0.22], [0.36, s * 0.33], [0.33, s * 0.16], [0.24, s * 0.03], [0.1, 0]];
      p.blob(paint(colors[1]), lobe, 0.018);
      for (const k of [0.3, 0.55, 0.8]) p.curve(withAlpha(line, 0.5), 0.008, [[0.04, s * 0.02], [0.15, s * (0.04 + k * 0.1)], [0.24 + k * 0.08, s * (0.06 + k * 0.24)]]);
    }
  }, end.turn);

  const outline = (c: Ctx) => {
    spots.forEach(([x, y, w], i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
      const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
      c.lineTo(x + Math.sin(turn) * w, y - Math.cos(turn) * w);
    });
    for (let i = spots.length - 1; i >= 0; i--) {
      const [x, y, w] = spots[i];
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
      const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
      c.lineTo(x - Math.sin(turn) * w, y + Math.cos(turn) * w);
    }
    c.closePath();
  };
  pen.form(paint(colors[0]), outline, 0.032, line);
  pen.clip(outline, () => {
    // From the fin up, so that each row lies over the one below
    const r = Math.max(0.058, 4.6 / pixel) * size;
    const step = r * 0.98;
    for (let i = Math.floor(total / step); i >= 0; i--) {
      const { x, y, w, turn } = at(i * step);
      const wide = Math.ceil(w / (r * 1.7)) + 1;
      const odd = i % 2 ? 0.5 : 0;
      const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
      for (let k = -wide; k <= wide; k++) {
        const across = (k + odd) * r * 1.75;
        if (Math.abs(across) > w + r) continue;
        const coloured = i * step < total * done + (((k * 7 + i * 3) % 5) - 2) * step * 0.3;
        const tone = coloured ? colors[Math.abs(coat.tone(i, (k + odd) * 0.5)) % 3] : bare;
        const [px, py] = [x - sin * across, y + cos * across];
        ctx.beginPath();
        ctx.ellipse(px, py, r * 1.12, r * 0.98, turn, 0, TAU);
        ctx.fillStyle = tone;
        ctx.fill();
        ctx.strokeStyle = coloured ? line : withAlpha(line, 0.45);
        ctx.lineWidth = Math.max(0.011, 0.7 / pixel);
        ctx.stroke();
        if (!coloured || !coat.mark || pixel < 60) continue;
        const [mx, my] = [px + cos * r * 0.62, py + sin * r * 0.62];
        const spot = tone === colors[2] ? colors[1] : colors[2];
        if (coat.mark === 'line') pen.line(spot, 0.012, [px + cos * r * 0.2, py + sin * r * 0.2], [px + cos * r * 0.85, py + sin * r * 0.85]);
        else {
          pen.disc(spot, mx, my, r * 0.3);
          if (coat.mark === 'ring') pen.disc(tone, mx, my, r * 0.14);
        }
      }
    }
    // Light above, shade below
    pen.limb(withAlpha(look.pale, 0.2), spots.map(([x, y, w]): Dot => [x, y - w * 0.62]), spots.map(([, , w]) => w * 0.16), 0);
  });
  // A frill at the waist
  const [x0, y0, w0] = spots[0];
  const turn0 = Math.atan2(spots[2][1] - y0, spots[2][0] - x0);
  pen.at(x0, y0, 1, (p) => p.form(paint(colors[1]), (c) => {
    c.moveTo(-0.03, -w0 * 1.1);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.1, -w0 * 1.1 + (i + 0.5) * w0 * 0.55, 0.025, -w0 * 1.1 + (i + 1) * w0 * 0.55);
    c.lineTo(-0.03, w0 * 1.1);
    c.closePath();
  }, 0.018), turn0);
}

// ── The salon. Scenes stand on y = 0. ─────────

interface Salon {
  pen: Pen;
  look: Look;
  line: string;
  paints: readonly string[];
  guests: number;
  tail: (k: number, coat?: number, done?: number) => TailLook;
  wear: (k: number, change?: Partial<Wear>) => Wear;
}

const WIDE: readonly number[] = [0.105, 0.17, 0.175, 0.15, 0.11, 0.07, 0.035];

/** Person and tail in one plane; the hip of the pose is where the tail begins. */
function merperson(salon: Salon, k: number, x: number, y: number, size: number, pose: Pose, path: readonly Dot[], { mirror = false, coat, done, change, extra, fat = 1 }: { mirror?: boolean; coat?: number; done?: number; change?: Partial<Wear>; extra?: Extras; fat?: number } = {}) {
  salon.pen.at(x, y, size, (p) => {
    const wear = salon.wear(k, change);
    const emblem = distinct(wear.top, [salon.look.pale, salon.line], 90);
    drawPerson(p, wear, pose, {
      legless: true,
      chest: (c) => {
        if (wear.cloth !== 0 || pose.face !== 0) return;
        c.form(emblem, (g) => {
          g.moveTo(0, 0.17);
          for (let i = 0; i < 5; i++) g.quadraticCurveTo(...polar(0.082, Math.PI * (1.02 + (i + 0.5) * 0.19), 0, 0.15), ...polar(0.066, Math.PI * (1.02 + (i + 1) * 0.19), 0, 0.15));
          g.closePath();
        }, 0.01);
      },
      ...extra,
    });
    const tail = salon.tail(k, coat, done);
    drawTail(p, path, WIDE.map((w) => w * fat * (wear.build > 1.15 ? 1.12 : 1)), tail);
    // Hands that lie in front of the tail
    for (const [hx, hy] of pose.hands) if (hy > pose.hip[1] - 0.12) p.ball(wear.skin, hx, hy, 0.033);
  }, 0, mirror, 0.034);
}

function stool({ pen, line, look }: Salon, x: number, h: number, color: string, w = 0.36) {
  pen.box(deep(look, color, 0.4), x - 0.035, -h + 0.04, 0.07, h - 0.06, 0);
  pen.ball(deep(look, color, 0.3), x, -0.015, w * 0.42, 0.035);
  pen.form(color, (c) => {
    c.moveTo(x - w * 0.56, -h);
    for (let i = 0; i < 5; i++) c.quadraticCurveTo(x - w * 0.56 + (i + 0.5) * w * 0.224, -h + 0.17, x - w * 0.56 + (i + 1) * w * 0.224, -h + 0.07 * (i === 4 ? 0 : 1));
    c.closePath();
  });
  pen.ball(light(look, color, 0.3), x, -h, w * 0.58, 0.045, 0, 0.014);
  pen.line(withAlpha(line, 0.3), 0.01, [x - w * 0.3, -h + 0.005], [x + w * 0.3, -h + 0.005]);
}

const bigBrush = (look: Look, color: string) => (p: Pen) => {
  p.limb(near(look, 30, 0.6), [[-0.13, -0.09], [0.1, 0.07]], [0.018, 0.022], 0.014);
  p.at(0.1, 0.07, 1, (b) => {
    b.box(lerpColor(look.ink, look.pale, 0.6), 0, -0.035, 0.05, 0.07, 0, 0.012);
    b.blob(color, [[0.05, -0.04], [0.13, -0.035], [0.19, 0.01], [0.12, 0.04], [0.05, 0.04]], 0.012);
  }, 0.6);
};

const combIn = (look: Look, color: string) => (p: Pen) => {
  p.box(color, -0.02, -0.16, 0.045, 0.24, 0.01, 0.014);
  for (let i = 0; i < 7; i++) p.line(deep(look, color, 0.3), 0.012, [0.025, -0.145 + i * 0.032], [0.085, -0.145 + i * 0.032]);
};

function urchin(pen: Pen, color: string, x: number, y: number, r: number) {
  for (let i = 0; i < 13; i++) pen.line(color, r * 0.13, [x, y], polar(r, Math.PI + (i / 12) * Math.PI, x, y));
  pen.form(color, (c) => c.arc(x, y, r * 0.62, Math.PI, TAU), 0.012);
}

function paintPot({ pen, look }: Salon, x: number, color: string) {
  pen.ball(color, x, -0.14, 0.09, 0.025, 0, 0.012);
  pen.form(light(look, near(look, 205, 0.7), 0.5), (c) => {
    c.moveTo(x - 0.09, -0.13);
    c.lineTo(x - 0.075, 0);
    c.lineTo(x + 0.075, 0);
    c.lineTo(x + 0.09, -0.13);
    c.quadraticCurveTo(x, -0.09, x - 0.09, -0.13);
  });
  pen.blob(color, [[x - 0.03, -0.12], [x + 0.05, -0.12], [x + 0.045, -0.05], [x + 0.02, -0.03], [x, -0.07]], 0.008);
}

const SCENES: readonly ((salon: Salon) => void)[] = [
  (salon) => { // She takes tiger
    const { pen, look, guests } = salon;
    const orange = near(look, 30, 0.62);
    stool(salon, -0.62, 0.44, salon.paints[1 % salon.paints.length]);
    merperson(salon, 0, -0.62, 0, 1, { hip: [0, -0.54], neck: [-0.05, -0.88], hands: [[0.02, -0.62], [0.2, -0.68]], feet: [[0, 0], [0, 0]], face: 1, mood: 'shut' }, [[0, -0.52], [0.22, -0.47], [0.38, -0.26], [0.6, -0.17], [0.92, -0.22], [1.14, -0.4], [1.2, -0.62]], { coat: 0 });
    paintPot(salon, 0.12, orange);
    if (guests > 0.35) {
      stool(salon, 0.88, 0.3, salon.paints[0], 0.3);
      merperson(salon, 1, 0.9, 0, 0.94, { hip: [0, -0.4], neck: [-0.06, -0.73], hands: [[-0.26, -0.62], [-0.34, -0.5]], feet: [[0, 0], [0, 0]], face: -1, nod: -0.2, mood: 'smile' }, [[0, -0.38], [0.16, -0.32], [0.24, -0.16], [0.14, -0.07], [-0.1, -0.05], [-0.26, -0.08], [-0.36, -0.16]], { extra: { held: [null, (p) => p.at(0, 0, 1, bigBrush(look, orange), 1.9)] }, change: { hat: 'band' }, fat: 0.8 });
    }
  },
  (salon) => { // One day as a herring, in front of the mirror
    const { pen, look, line, guests } = salon;
    const gold = near(look, 44, 0.72);
    pen.ball(gold, 0.52, -0.72, 0.37, 0.52);
    for (let i = 0; i < 14; i++) pen.ball(light(look, gold, 0.35), ...((a: number): Dot => [0.52 + Math.cos(a) * 0.36, -0.72 + Math.sin(a) * 0.51])((i / 14) * TAU), 0.055, 0.055, 0, 0.012);
    const glass = light(look, near(look, 195, 0.75), 0.4);
    pen.ball(glass, 0.52, -0.72, 0.3, 0.45);
    pen.clip((c) => c.ellipse(0.52, -0.72, 0.3, 0.45, 0, 0, TAU), () => {
      pen.at(0.56, -0.19, 1.06, (p) => {
        const wear = salon.wear(0);
        drawPerson(p, wear, { hip: [0, 0], neck: [0, -0.33], hands: [[-0.2, -0.16], [0.14, -0.5]], feet: [[0, 0], [0, 0]], arms: [1, 1], face: -1, mood: 'laugh' }, { legless: true });
      }, 0, false, 0.03);
      pen.facet(withAlpha(look.pale, 0.35), [0.2, -0.9], [0.46, -1.2], [0.6, -1.2], [0.2, -0.72]);
    });
    for (const s of [-1, 1]) pen.limb(gold, [[0.52 + s * 0.14, -0.24], [0.52 + s * 0.24, 0]], [0.03, 0.036]);
    merperson(salon, 0, -0.26, 0, 1, { hip: [0, -0.62], neck: [0.03, -0.95], hands: [[-0.16, -0.7], [0.18, -1.12]], feet: [[0, 0], [0, 0]], arms: [-1, 1], face: 1, mood: 'laugh' }, [[0, -0.6], [-0.05, -0.4], [0, -0.2], [-0.2, -0.13], [-0.48, -0.15], [-0.7, -0.3], [-0.76, -0.5]], { coat: 1 });
    if (guests > 0.6) {
      pen.limb(near(look, 200, 0.6), [[0.96, -0.06], [1.04, -0.18], [0.98, -0.3]], [0.05, 0.055, 0.04]);
      pen.blob(near(look, 200, 0.6), [[0.9, -0.36], [1.02, -0.4], [1.08, -0.3], [0.98, -0.26]]);
      pen.poly(near(look, 200, 0.6), [[0.92, -0.35], [0.8, -0.32], [0.92, -0.3]]);
      pen.disc(line, 0.98, -0.34, 0.014);
    }
  },
  (salon) => { // The sea lion holds the dryer
    const { pen, look, line, guests } = salon;
    const fur = deep(look, near(look, 22, 0.42), 0.1);
    const pink = near(look, 345, 0.62);
    stool(salon, 0.5, 0.42, salon.paints[2 % salon.paints.length]);
    merperson(salon, 0, 0.5, 0, 1, { hip: [0, -0.52], neck: [0.03, -0.86], hands: [[-0.12, -0.6], [0.14, -0.56]], feet: [[0, 0], [0, 0]], face: 0, mood: 'smile' }, [[0, -0.5], [-0.2, -0.46], [-0.34, -0.28], [-0.5, -0.17], [-0.68, -0.26], [-0.7, -0.5], [-0.58, -0.68]], { extra: { head: (h) => {
      for (const [x, y] of [[-0.8, -0.7], [0, -1.15], [0.8, -0.7]]) urchin(h, near(look, 290, 0.5), x, y, 0.5);
    } }, change: { hat: 'none', style: 0 } });
    pen.blob(fur, [[-0.72, 0], [-0.9, -0.03], [-1.16, 0.0], [-1.28, -0.08], [-1.12, -0.2], [-1.05, -0.44], [-1.06, -0.72], [-0.95, -0.92], [-0.76, -0.9], [-0.7, -0.78], [-0.76, -0.56], [-0.68, -0.3], [-0.64, -0.08]]);
    pen.limb(deep(look, fur, 0.18), [[-0.9, -0.3], [-0.98, -0.12], [-1.1, -0.02]], [0.075, 0.06, 0.03]);
    pen.disc(light(look, fur, 0.3), -0.77, -0.79, 0.075, 0.06);
    pen.disc(look.ink, -0.71, -0.83, 0.024);
    pen.disc(look.ink, -0.86, -0.85, 0.02);
    for (const k of [-1, 0, 1]) pen.line(look.pale, 0.007, [-0.74, -0.77], [-0.6, -0.76 + k * 0.05]);
    // The dryer in the other flipper, and its warm air
    pen.limb(fur, [[-0.8, -0.52], [-0.62, -0.66], [-0.52, -0.84]], [0.07, 0.05, 0.036]);
    pen.box(pink, -0.56, -0.92, 0.07, 0.17, 0.02);
    pen.ball(pink, -0.5, -0.95, 0.1, 0.085);
    pen.poly(pink, [[-0.46, -1.02], [-0.3, -1.0], [-0.3, -0.9], [-0.46, -0.88]]);
    pen.disc(look.pale, -0.52, -0.95, 0.04);
    for (const k of [-1, 0, 1]) pen.curve(withAlpha(line, 0.6), 0.012, [[-0.27, -0.95 + k * 0.045], [-0.16, -0.97 + k * 0.08], [-0.06, -0.92 + k * 0.1], [0.05, -0.95 + k * 0.12]]);
    if (guests > 0.7) paintPot(salon, 0.94, salon.paints[0]);
  },
  (salon) => { // Grandmother tells of a ship
    const { pen, look, line, guests } = salon;
    const bubble = light(look, look.pale, 0.4);
    pen.form(bubble, cloudAt(0.4, -0.84, 0.21));
    for (const [x, y, r] of [[-0.16, -0.94, 0.035], [-0.25, -0.91, 0.022]]) pen.ball(bubble, x, y, r, r, 0, 0.012);
    pen.at(0.42, -0.94, 1, (p) => {
      p.line(line, 0.014, [0, 0], [0, -0.26]);
      const { colors } = salon.tail(5);
      clothForm(p, (c) => {
        c.moveTo(0.015, -0.25);
        c.quadraticCurveTo(0.17, -0.17, 0.15, -0.04);
        c.lineTo(0.015, -0.04);
        c.closePath();
      }, 'bands', [look.pale, colors[0], colors[1]], [0, -0.26, 0.17, -0.03], 0.07);
      p.poly(colors[1], [[-0.015, -0.2], [-0.13, -0.05], [-0.015, -0.04]], 0.012);
      p.poly(near(look, 24, 0.4), [[-0.2, -0.02], [0.2, -0.02], [0.13, 0.08], [-0.13, 0.08]], 0.014);
      p.curve(near(look, 205, 0.5), 0.02, [[-0.26, 0.1], [-0.13, 0.07], [0, 0.11], [0.13, 0.07], [0.26, 0.1]]);
    });
    stool(salon, -0.58, 0.44, near(look, 24, 0.42), 0.42);
    merperson(salon, 0, -0.58, 0, 1.02, { hip: [0, -0.52], neck: [0.04, -0.84], hands: [[0.16, -0.62], [0.36, -0.88]], feet: [[0, 0], [0, 0]], arms: [1, -1], face: 1, mood: 'open' }, [[0, -0.5], [0.12, -0.36], [0.1, -0.18], [-0.08, -0.1], [-0.3, -0.12], [-0.46, -0.26], [-0.46, -0.42]], { change: { hair: lerpColor(look.ink, look.pale, 0.78), style: 2, build: 1.3, hat: 'none', cloth: 4 } });
    for (const [k, x, mood] of [[1, 0.28, 'laugh'], [2, 0.72, 'open']] as const) if (guests > k * 0.36) merperson(salon, k, x, 0, 0.72, { hip: [0, -0.2], neck: [-0.02, -0.52], hands: k === 1 ? [[-0.14, -0.28], [-0.17, -0.25]] : [[-0.2, -0.74], [0.2, -0.72]], feet: [[0, 0], [0, 0]], face: -1, mood }, [[0, -0.2], [0.1, -0.13], [0.26, -0.1], [0.42, -0.12], [0.55, -0.22], [0.6, -0.36], [0.58, -0.48]], { change: young(look, salon.wear(k)), done: 1, fat: 0.85 });
  },
  (salon) => { // The sailor waits at the window with a wet hat
    const { pen, look, line, guests } = salon;
    const frame = near(look, 30, 0.5);
    const water = light(look, near(look, 205, 0.7), 0.4);
    pen.form(frame, (c) => c.roundRect(0.08, -1.16, 0.72, 1.16, [0.36, 0.36, 0, 0]));
    pen.form(lerpColor(near(look, 205, 0.66), look.bg, 0.3), (c) => c.roundRect(0.15, -1.09, 0.58, 1.09, [0.29, 0.29, 0, 0]));
    for (let i = 0; i < 9; i++) pen.line(withAlpha(look.pale, 0.7), 0.01, [0.2 + ((i * 5) % 9) * 0.055, -0.94 + (i % 3) * 0.16], [0.18 + ((i * 5) % 9) * 0.055, -0.84 + (i % 3) * 0.16]);
    const cap = lerpColor(look.pale, near(look, 205, 0.6), 0.12);
    actor(pen, salon.wear(0, { hat: 'none', style: 6, legs: 'trousers', top: near(look, 215, 0.32), trim: look.pale, cloth: 1, low: look.pale, shoe: line, sleeve: 0.95 }), { ...STANCES.look, hands: [[0.12, -0.6], [0.16, -0.58]], mood: 'smile' }, 0.44, 0.02, 0.92, true, {
      head: (h) => {
        h.ball(cap, 0, -0.95, 1.05, 0.4);
        h.box(cap, -0.72, -0.92, 1.44, 0.4, 0.1);
        for (const [x, y] of [[-1.1, -0.5], [1.05, -0.35], [-1.2, 0.2], [1.1, 0.45]]) h.blob(water, [[x, y - 0.26], [x + 0.13, y], [x, y + 0.13], [x - 0.13, y]], 0.05);
      },
      held: [null, (p) => {
        for (const [i, [x, y]] of ([[-0.05, -0.17], [0.04, -0.2], [0.11, -0.13]] as const).entries()) {
          p.line(near(look, 130, 0.42), 0.016, [0.02, 0.04], [x, y]);
          p.form([near(look, 350, 0.58), near(look, 46, 0.8), look.pale][i], starAt(x, y, 0.065, 6, 0.6), 0.012);
        }
      }],
    });
    pen.ball(withAlpha(water, 0.8), 0.44, 0.03, 0.26, 0.035, 0, 0.008);
    if (guests > 0.4) merperson(salon, 1, -0.5, 0, 0.98, { hip: [0, -0.56], neck: [0.02, -0.9], hands: [[-0.2, -1.02], [0.14, -0.62]], feet: [[0, 0], [0, 0]], arms: [1, 1], face: 1, mood: 'smile' }, [[0, -0.54], [-0.1, -0.36], [-0.04, -0.18], [-0.2, -0.1], [-0.42, -0.12], [-0.58, -0.26], [-0.6, -0.44]], { extra: { held: [combIn(look, near(look, 44, 0.75)), null] }, change: { style: 1, hat: 'none' } });
  },
  (salon) => { // The octopus does everything at once
    const { pen, look, guests } = salon;
    const skin = near(look, 300, 0.56);
    // A long couch
    const couch = salon.paints[0];
    pen.limb(couch, [[-1.0, -0.72], [-0.9, -0.36], [-0.5, -0.26], [0.7, -0.26]], [0.05, 0.085, 0.08, 0.075]);
    for (const x of [-0.7, 0.5]) pen.poly(deep(look, couch, 0.45), [[x - 0.05, -0.2], [x + 0.05, -0.2], [x + 0.03, 0], [x - 0.03, 0]]);
    merperson(salon, 0, -0.66, 0, 1, { hip: [0.12, -0.46], neck: [-0.13, -0.68], hands: [[-0.14, -0.4], [0.02, -0.46]], feet: [[0, 0], [0, 0]], face: 1, nod: 0.1, mood: 'sleep' }, [[0.1, -0.46], [0.32, -0.44], [0.6, -0.46], [0.9, -0.44], [1.2, -0.42], [1.42, -0.5], [1.52, -0.68]], { change: { build: 1.32 }, extra: { head: (h) => {
      for (const x of [-0.02, 0.95]) h.disc(near(look, 130, 0.62), x * 0.6 + 0.2, 0, 0.24);
    } } });
    if (guests > 0.35) {
      pen.at(0.12, -0.86, 1, (p) => {
        const tools = [[-0.46, 0.1], [-0.28, 0.25], [0.0, 0.24], [0.28, 0.24], [0.5, 0.06]] as const;
        for (const [k, [x, y]] of tools.entries()) {
          if (k === 0 || k === 3) p.at(x, y - 0.02, 0.9, combIn(look, near(look, 44, 0.75)), k ? 0.4 : -0.6);
          else p.at(x, y, 0.8, bigBrush(look, salon.paints[k % salon.paints.length]), 0.7);
          p.limb(skin, [[Math.sign(x) * 0.1, 0.02], [x * 0.72, y * 0.3 - 0.04], [x, y]], [0.045, 0.034, 0.02], 0.016);
        }
        p.blob(skin, [[0, -0.4], [0.18, -0.32], [0.19, -0.12], [0.12, 0.05], [-0.12, 0.05], [-0.19, -0.12], [-0.18, -0.32]], 0.02);
        for (const s of [-1, 1]) {
          p.ball(look.pale, s * 0.07, -0.13, 0.046, 0.046, 0, 0.012);
          p.disc(look.ink, s * 0.07, -0.115, 0.024);
        }
        p.arc(look.ink, 0.014, 0, -0.06, 0.045, 0.3, 2.8);
        for (const [x, y] of [[-0.09, -0.29], [0.02, -0.33], [0.1, -0.27]]) p.disc(light(look, skin, 0.4), x, y, 0.02);
      });
    }
  },
];

const FILLERS: readonly ((salon: Salon) => void)[] = [
  ({ pen, look, paints }) => { // Shelf with bottles
    pen.box(near(look, 30, 0.46), -0.24, -0.62, 0.48, 0.045);
    for (const [i, x] of [-0.17, -0.05, 0.07, 0.18].entries()) {
      const [h, color] = [[0.13, 0.19, 0.11, 0.16][i], paints[i % paints.length]];
      pen.box(color, x - 0.042, -0.62 - h, 0.084, h, 0.02);
      pen.box(look.pale, x - 0.02, -0.65 - h, 0.04, 0.035, 0.005, 0.01);
      pen.flat(light(look, color, 0.55), x - 0.042, -0.62 - h * 0.6, 0.084, h * 0.24);
    }
    urchin(pen, near(look, 290, 0.45), -0.12, 0, 0.13);
    urchin(pen, near(look, 20, 0.45), 0.1, 0.02, 0.09);
  },
  ({ pen, look }) => { // Hand mirror and combs on hooks
    const gold = near(look, 44, 0.72);
    pen.at(-0.08, -0.72, 1, (p) => {
      p.limb(gold, [[0, 0.08], [0, 0.26]], [0.024, 0.03]);
      p.ball(gold, 0, 0, 0.13, 0.15);
      p.ball(light(look, near(look, 195, 0.75), 0.4), 0, 0, 0.09, 0.11);
      p.facet(withAlpha(look.pale, 0.6), [-0.06, 0.02], [0.02, -0.08], [0.05, -0.06], [-0.04, 0.06]);
    }, 0.15);
    pen.at(0.17, -0.66, 1.2, combIn(look, near(look, 350, 0.6)), 0.1);
    pen.form(near(look, 20, 0.66), starAt(0.02, -0.07, 0.15, 5, 0.5, -1.2), 0.03);
    for (let i = 0; i < 5; i++) pen.disc(light(look, near(look, 20, 0.66), 0.5), ...polar(0.07, (i / 5) * TAU - 1.2, 0.02, -0.07), 0.013);
  },
];

// scheme-mode: semantic — bg for the walls, foregrounds for scales, jumpers and tools
export const mermaidScaleSalon: PatternGenerator = {
  name: 'mermaid-scale-salon',
  displayName: 'Mermaid Scale Salon',
  description:
    'At the salon the mermaids have their long tails done, scale by scale: one takes tiger, one wants to be a herring for a day, a sea lion holds the dryer, a grandmother tells of a ship, and a sailor waits with a wet hat.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const scaleSize = getParam(options, paramDefs, 'scaleSize');
    const styling = getParam(options, paramDefs, 'styling');
    const guests = getParam(options, paramDefs, 'guests');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 66);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.013);
    const [slideX, slideY, first, step, hueRoll, coatRoll] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const [across, down] = [2.42, 1.46];
    const [offX, offY] = [(slideX - 0.5) * across, 0.42 + (slideY - 0.5) * 0.3];
    const stride = pick([1, 5], step);
    const reach = halfX + 0.1;
    const bare = night ? lerpColor(pale, near(look, 200, 0.6), 0.25) : lerpColor(pale, near(look, 180, 0.7), 0.16);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const top = ground + 0.26 - down;
      const hue = lerpColor(near(look, 190, 0.5), paints[wrap(row + Math.floor(hueRoll * 7), paints.length)], 0.5);
      const wall = tint(look, hue, night ? 0.3 : 0.34, night ? 0.16 : undefined);
      const wave = tint(look, hue, night ? 0.42 : 0.44, night ? 0.21 : undefined);
      const [tileA, tileB] = [night ? toned(look, lerpColor(bg, pale, 0.3), 0.36) : pale, night ? toned(look, lerpColor(bg, hue, 0.6), 0.24) : lerpColor(bg, hue, 0.6)];
      pen.flat(wall, -reach, top, reach * 2, down);
      // Calm waves on the wall
      for (let j = 0; j < 5; j++) pen.stroke(wave, 0.03, (c) => {
        const y = top + 0.2 + j * 0.24;
        const start = Math.floor((-reach - shift) / 0.4) - 1;
        c.moveTo(shift + start * 0.4, y);
        for (let i = start; i * 0.4 + shift < reach + 0.4; i++) c.quadraticCurveTo(shift + (i + 0.5) * 0.4, y + (wrap(i + j, 2) ? 0.09 : -0.09), shift + (i + 1) * 0.4, y);
      });
      pen.box(tileB, -reach, ground - 0.1, reach * 2, 0.36, 0, 0.012);
      for (let i = Math.floor((-halfX - shift) / 0.18) - 2; i * 0.18 + shift < reach + 0.2; i++) for (const j of [0, 1]) if (wrap(i + j, 2)) {
        const x = shift + i * 0.18;
        pen.facet(tileA, [x + j * 0.05, ground - 0.08 + j * 0.12], [x + 0.18 + j * 0.05, ground - 0.08 + j * 0.12], [x + 0.23 + j * 0.05, ground + 0.04 + j * 0.12], [x + 0.05 + j * 0.05, ground + 0.04 + j * 0.12]);
      }
      // Garland of shells along the ceiling
      pen.box(deep(look, hue, 0.35), -reach, top, reach * 2, 0.05, 0, 0.012);
      for (let i = Math.floor((-halfX - shift) / 0.262) - 1; i * 0.262 + shift < reach + 0.2; i++) {
        const x = shift + i * 0.262;
        const color = paints[wrap(i, paints.length)];
        pen.form(wrap(i, 2) ? light(look, color, 0.3) : pale, (c) => {
          c.moveTo(x - 0.11, top + 0.05);
          c.bezierCurveTo(x - 0.11, top + 0.19, x + 0.11, top + 0.19, x + 0.11, top + 0.05);
          c.closePath();
        }, 0.011, line);
        for (const k of [-1, 0, 1]) pen.line(withAlpha(line, 0.35), 0.007, [x + k * 0.025, top + 0.055], [x + k * 0.055, top + 0.13]);
      }

      const salonOf = (spot: Pen, col: number): Salon => {
        const serial = col + row * 3;
        return {
          pen: spot,
          look,
          line,
          paints,
          guests,
          tail: (k, coat, done) => {
            const [a, b, c, d] = rolls(placeAt(row, col, k), 4);
            const which = COATS[coat ?? 2 + wrap(serial * 3 + k * 5 + Math.floor(coatRoll * 12), COATS.length - 2)];
            const [x, y, z] = clothColors(look, paints, a, b, c);
            const [h0, h1, h2] = (which.hues ?? []).map(([hueOf, level]) => near(look, hueOf, level));
            return {
              coat: which,
              colors: h0 ? [h0, h1, h2] : [x, y, z],
              bare,
              done: done ?? Math.min(1.2, 0.25 + styling * 0.75 + (d - 0.5) * 0.7 * (1 - styling * 0.4)),
              size: scaleSize,
              line,
            };
          },
          wear: (k, change = {}) => {
            const own = crowdAt(row, col, k);
            const wear = wearOf(look, own, wall, paints);
            const [hat] = rolls(own, 1);
            return { ...wear, hat: hat < 0.2 ? 'bow' : hat < 0.34 ? 'band' : 'none', sleeve: 0.95, ...change };
          },
        };
      };
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let col = from; col <= to; col++) {
        const x = shift + (col + 0.5) * across;
        const [kind] = rolls(placeAt(row, col, 30), 1);
        if (Math.abs(x) < halfX + 0.4) pen.at(x, ground, 1, (spot) => pick(FILLERS, kind)(salonOf(spot, col)));
      }
      for (let col = from; col <= to; col++) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + 1.4) continue;
        const [turn, ...bubbles] = rolls(placeAt(row, col, 31), 10);
        pen.disc(withAlpha(ink, 0.1), x, ground + 0.02, 0.95, 0.05);
        pen.at(x, ground, 1, (spot) => cycle(SCENES, (col + row * 2) * stride, first)(salonOf(spot, col)), 0, turn < 0.35);
        for (let i = 0; i < 3; i++) {
          const [bx, by, r] = [x - 1.2 + bubbles[i * 3] * 2.4, ground - 1.12 + bubbles[i * 3 + 1] * 0.3, 0.02 + bubbles[i * 3 + 2] * 0.03];
          pen.arc(night ? wave : pale, 0.014, bx, by, r, 0, TAU);
        }
      }
    }
    ctx.restore();
  },
};
