import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'borderPlans', label: 'Border Plans', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'swimmers', label: 'Swimmers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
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
const STAND: Pose = { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.15, -0.45], [0.15, -0.45]], feet: [[-0.06, 0], [0.06, 0]], face: 0 };
const WALK: Pose = { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[-0.16, -0.5], [0.2, -0.52]], feet: [[-0.16, -0.01], [0.15, 0]] };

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

// ── One pool, cut open. Its middle is x = 0, its edge y = 0. ─────────

const HALF = 1.6;
const DEEP = 1.6;
const TILE = 0.32;
const RIM = 0.2;
const WIDE = HALF * 2 + RIM * 2 + 0.36;
const HIGH = DEEP + RIM * 2 + 1.0;
const SURFACE = 0.3;

interface Bath {
  look: Look;
  water: readonly string[];
  air: readonly string[];
  grout: string;
  glint: string;
  hole: string;
  cement: string;
  deck: string;
  deck2: string;
  /** Pairs for the borders */
  borders: readonly (readonly [string, string])[];
  /** Bold tiles */
  bold: readonly string[];
  shirts: readonly string[];
  suits: readonly string[];
  wood: string;
}

/** Eight plans for a row of border tiles, each one unit wide */
function borderTile(pen: Pen, plan: number, a: string, b: string) {
  const s = 1;
  if (plan === 1) pen.facet(b, [0, s], [0.5, 0.08], [1, s]);
  else if (plan === 2) pen.facet(b, [0.5, 0.08], [0.94, 0.5], [0.5, 0.92], [0.06, 0.5]);
  else if (plan === 3) {
    pen.disc(b, 0.5, 0.5, 0.38);
    pen.disc(a, 0.5, 0.5, 0.17);
  } else if (plan === 4) pen.form(b, (c) => {
    // Running waves
    c.moveTo(0, 1);
    c.quadraticCurveTo(0.1, 0.1, 0.62, 0.14);
    c.quadraticCurveTo(0.92, 0.22, 0.8, 0.56);
    c.quadraticCurveTo(0.68, 0.34, 0.54, 0.5);
    c.quadraticCurveTo(0.46, 0.86, 1, 1);
    c.closePath();
  }, 0);
  else if (plan === 5) {
    // A fish
    pen.disc(b, 0.42, 0.5, 0.34, 0.25);
    pen.facet(b, [0.62, 0.5], [0.95, 0.2], [0.95, 0.8]);
    pen.disc(a, 0.28, 0.44, 0.065);
  } else if (plan === 6) {
    pen.flat(b, 0, 0, 0.5, 0.5);
    pen.flat(b, 0.5, 0.5, 0.5, 0.5);
  } else if (plan === 7) pen.form(b, heart(0.5, 0.47, 0.42), 0);
  else pen.flat(b, 0.24, 0, 0.52, 1);
}

function drawBorder(pen: Pen, bath: Bath, plan: number, [a, b]: readonly [string, string]) {
  const [w, h] = [HALF + RIM, DEEP + RIM];
  pen.form(a, (c) => {
    c.roundRect(-w, -RIM, w * 2, h + RIM, 0.05);
  }, 0.05);
  const across = Math.round((w * 2) / RIM);
  const down = Math.round((h + RIM) / RIM) - 2;
  const tile = (x: number, y: number, i: number) => {
    if (plan === 0) {
      if (i % 2) pen.flat(b, x, y, RIM, RIM);
    } else pen.at(x, y, RIM, (p) => borderTile(p, plan, a, b));
  };
  for (let i = 0; i < across; i++) for (const y of [-RIM, DEEP]) tile(-w + i * RIM, y, i + (y > 0 ? 1 : 0));
  for (let j = 0; j < down; j++) for (const x of [-w, HALF]) tile(x, j * RIM, j + (x > 0 ? 0 : 1));
  if (pen.pixel > 30) pen.stroke(withAlpha(bath.grout, 0.55), 0.014, (c) => {
    for (let i = 1; i < across; i++) for (const y of [-RIM, DEEP]) {
      c.moveTo(-w + i * RIM, y);
      c.lineTo(-w + i * RIM, y + RIM);
    }
    for (let j = 0; j <= down; j++) for (const x of [-w, HALF]) {
      c.moveTo(x, j * RIM);
      c.lineTo(x + RIM, j * RIM);
    }
  });
}

type Gap = readonly [col: number, row: number];

/** Bold square tiles, three water tones and now and then a printed one. Light runs over them in loops. */
function drawTiles(pen: Pen, bath: Bath, own: readonly number[], gaps: readonly Gap[], air: boolean) {
  const { look, water, grout, glint } = bath;
  const top = air ? SURFACE : 0;
  pen.flat(grout, -HALF, 0, HALF * 2, DEEP);
  const line = Math.max(0.026, 1.1 / pen.pixel);
  for (let row = 0; row < 5; row++) for (let col = 0; col < 10; col++) {
    const roll = own[(row * 10 + col) % own.length];
    const [x, y] = [-HALF + col * TILE, row * TILE];
    if (gaps.some(([a, b]) => a === col && b === row)) {
      pen.flat(bath.hole, x, y, TILE, TILE);
      for (let k = 0; k < 3; k++) pen.line(bath.cement, 0.035, [x + 0.05, y + 0.07 + k * 0.09], [x + 0.13, y + 0.04 + k * 0.09], [x + 0.2, y + 0.09 + k * 0.09], [x + 0.27, y + 0.05 + k * 0.09]);
      continue;
    }
    const tones = air && row === 0 ? bath.air : water;
    const tone = tones[(col + row * 2 + (roll < 0.3 ? 1 : 0)) % tones.length];
    pen.flat(tone, x + line / 2, y + line / 2, TILE - line, TILE - line, 0.03);
    if (roll > 0.88) pen.at(x + TILE / 2, y + TILE / 2, TILE * 0.36, (p) => {
      const mark = light(look, tone, 0.55);
      if (roll > 0.96) p.facet(mark, ...starDots(0, 0, 1));
      else if (roll > 0.92) for (let k = 0; k < 4; k++) p.disc(mark, ...polar(0.5, (k * TAU) / 4), 0.42);
      else p.arc(mark, 0.3, 0, 0, 0.62, 0, TAU);
    });
  }
  pen.clip((c) => c.rect(-HALF, top, HALF * 2, DEEP - top), () => {
    pen.stroke(withAlpha(glint, 0.62), 0.06, (c) => {
      for (let k = 0; k < 7; k++) {
        const [x, y] = [-HALF + 0.24 + k * 0.52, top + 0.22 + (k % 3) * 0.42 + own[k] * 0.14];
        const [w, h] = [0.3 + own[k + 7] * 0.14, 0.13 + own[k + 14] * 0.07];
        traceSmooth(c, [[x - w, y], [x - w * 0.35, y - h], [x + w * 0.3, y - h * 0.5], [x + w, y - h * 0.8], [x + w * 0.8, y + h * 0.5], [x + w * 0.1, y + h * 0.7], [x - w * 0.5, y + h]]);
      }
    });
  });
}

/** Water before the swimmers, with a waving top */
function drawSurface(pen: Pen, bath: Bath, phase: number) {
  const wave: Dot[] = Array.from({ length: 17 }, (_, i) => [-HALF + i * 0.2, SURFACE + Math.sin(i * 1.57 + phase) * 0.03]);
  pen.form(withAlpha(bath.water[0], 0.13), (c) => {
    for (const p of wave) c.lineTo(...p);
    c.lineTo(HALF, DEEP);
    c.lineTo(-HALF, DEEP);
    c.closePath();
  }, 0);
  pen.curve(bath.glint, 0.05, wave);
}

// ── What lies about ─────────

const bubbles = (pen: Pen, bath: Bath, x: number, y: number, count = 4) => {
  for (let k = 0; k < count; k++) pen.arc(bath.glint, 0.024, x + Math.sin(k * 2.2) * 0.05, y - k * 0.13, 0.03 + k * 0.009, 0, TAU);
};
const oneTile = (pen: Pen, bath: Bath, tone: number, x = 0, y = 0, turn = 0, size = 0.26) =>
  pen.at(x, y, 1, (p) => {
    const color = bath.bold[tone % bath.bold.length];
    p.box(color, -size / 2, -size / 2, size, size, 0.03);
    p.disc(light(bath.look, color, 0.6), 0, 0, size * 0.22);
  }, turn);
const stack = (pen: Pen, bath: Bath, x: number, count: number, tone: number) => {
  for (let k = 0; k < count; k++) pen.box(bath.bold[(tone + k) % bath.bold.length], x - 0.16 + (k % 2) * 0.03, -0.075 * (k + 1), 0.32, 0.075, 0.015, 0.022);
};
const bucket = (pen: Pen, bath: Bath, x: number, y = 0, color = bath.bold[1]) => {
  pen.stroke(bath.look.ink, 0.018, (c) => c.arc(x, y - 0.2, 0.1, Math.PI, TAU));
  pen.poly(color, [[x - 0.12, y - 0.22], [x + 0.12, y - 0.22], [x + 0.09, y], [x - 0.09, y]]);
  pen.ball(bath.cement, x, y - 0.22, 0.115, 0.035, 0, 0.02);
};
const trowel = (bath: Bath) => (pen: Pen) => {
  pen.line(bath.wood, 0.045, [0, 0.03], [0, -0.07]);
  pen.poly(lerpColor(bath.look.ink, bath.look.pale, 0.72), [[-0.06, -0.08], [0.06, -0.08], [0, -0.24]], 0.02);
};

/** A thought with a tile in it: here it is, surely */
function thought(pen: Pen, bath: Bath, x: number, y: number, tone: number, side: number) {
  const pale = bath.look.pale;
  pen.ball(pale, x - side * 0.2, y + 0.2, 0.035, 0.035, 0, 0.022);
  pen.ball(pale, x - side * 0.13, y + 0.13, 0.055, 0.045, 0, 0.022);
  pen.blob(pale, [[x - 0.2, y], [x - 0.12, y - 0.13], [x + 0.05, y - 0.16], [x + 0.2, y - 0.07], [x + 0.2, y + 0.06], [x + 0.06, y + 0.13], [x - 0.12, y + 0.11]], 0.026);
  oneTile(pen, bath, tone, x, y - 0.015, 0.15, 0.16);
}

function duck(pen: Pen, bath: Bath, x: number, y: number, size: number, mirror = false) {
  const { look } = bath;
  const body = distinct(bath.water[0], [near(look, 48, 0.8), look.pale], 70);
  pen.at(x, y, size, (p) => {
    p.blob(body, [[-0.5, -0.36], [-0.22, -0.3], [0.1, -0.36], [0.38, -0.3], [0.42, -0.08], [0.2, 0.04], [-0.2, 0.04], [-0.44, -0.1]], 0.05);
    p.poly(near(look, 28, 0.6), [[0.38, -0.62], [0.66, -0.54], [0.38, -0.44]], 0.045);
    p.ball(body, 0.2, -0.56, 0.24, 0.23, 0, 0.05);
    p.flat(body, 0.02, -0.4, 0.34, 0.14, 0.06);
    p.limb(deep(look, body, 0.2), [[-0.24, -0.2], [0, -0.1], [0.16, -0.18]], [0.09, 0.08, 0.02], 0.03);
    p.disc(look.ink, 0.27, -0.6, 0.04, 0.05);
  }, 0, mirror);
}

/** A swim ring in stripes, seen from the side */
const ring = (pen: Pen, bath: Bath, x: number, y: number, tone: number) => {
  const color = bath.bold[tone % bath.bold.length];
  pen.ball(color, x, y, 0.27, 0.085);
  for (const k of [-0.62, 0, 0.62]) pen.line(bath.look.pale, 0.06, [x + k * 0.27, y - 0.06], [x + k * 0.29, y + 0.065]);
};

const goggles = (bath: Bath, front = false) => (head: Pen) => {
  const { look } = bath;
  head.line(look.ink, 0.13, [-0.94, -0.12], [front ? 0.94 : 0.6, -0.05]);
  for (const x of front ? [-0.4, 0.4] : [0.24, 0.76]) head.ball(near(look, 48, 0.78), x, -0.03, front ? 0.32 : 0.25, 0.26, 0, 0.1);
};
const snorkel = (bath: Bath) => (head: Pen) => {
  goggles(bath)(head);
  head.curve(bath.look.ink, 0.36, [[0.6, 0.52], [-0.3, 0.72], [-1.15, 0.4], [-1.3, -0.5], [-1.24, -1.9]]);
  head.curve(distinct(bath.water[0], [near(bath.look, 8, 0.5), bath.look.ink], 80), 0.22, [[0.6, 0.52], [-0.3, 0.72], [-1.15, 0.4], [-1.3, -0.5], [-1.24, -1.9]]);
};

const SWIM: Pose = { hip: [0, -0.42], neck: [0.02, -0.74], hands: [[-0.06, -1.12], [0.24, -0.92]], feet: [[-0.09, 0], [0.05, 0.04]], legs: [-1, -1], arms: [1, 1], nod: -0.85, point: true };
const LOOK: Pose = { ...STAND, hands: [[-0.17, -0.6], [0.17, -0.44]] };

interface Crew {
  bath: Bath;
  tiler: (k: number) => Wear;
  swimmer: (k: number) => Wear;
  own: readonly number[];
  /** How much is going on, 0 to 1 */
  busy: number;
  tone: number;
}

interface Scene2 {
  gaps: readonly Gap[];
  /** Under water, drawn before the water */
  wet: (pen: Pen, crew: Crew) => void;
  /** On the edge and on the water */
  dry: (pen: Pen, crew: Crew) => void;
}
const swim = (pen: Pen, crew: Crew, k: number, x: number, y: number, turn: number, size = 0.92, mirror = false, pose: Pose = SWIM) =>
  pen.at(x, y, size, (p) => drawPerson(p, crew.swimmer(k), pose, { head: goggles(crew.bath) }), turn, mirror);

const SCENES: readonly Scene2[] = [
  { // The tiler with the snorkel
    gaps: [[6, 2], [7, 2], [7, 3]],
    wet: (pen, crew) => {
      const { bath } = crew;
      pen.at(0.08, 1.56, 0.96, (p) => drawPerson(p, crew.tiler(0), { hip: [-0.06, -0.3], neck: [0.02, -0.6], hands: [[0.5, -0.6], [0.34, -0.42]], feet: [[-0.3, 0], [0.16, 0]], legs: [-1, -1], mood: 'smile' }, { head: snorkel(bath), held: [(h) => oneTile(h, bath, crew.tone, 0.1, -0.02, 0.1), trowel(bath)] }));
      bubbles(pen, bath, 0.4, 0.85, 3);
      bucket(pen, bath, -0.62, 1.58);
      if (crew.busy > 0.3) swim(pen, crew, 1, -1.45, 0.86, Math.PI / 2 + 0.05, 0.9);
    },
    dry: (pen, crew) => {
      pen.at(0.98, -0.1, 0.95, (p) => drawPerson(p, crew.tiler(2), { ...LOOK, hip: [0, -0.45], hands: [[-0.22, -0.4], [0.02, -0.98]], face: -1, mood: 'open', neck: [-0.05, -0.76] }));
      stack(pen, crew.bath, 0.44, 4, crew.tone);
      if (crew.busy > 0.5) duck(pen, crew.bath, -0.86, SURFACE + 0.02, 0.6);
    },
  },
  { // One tile is missing, and everybody has an idea where it is
    gaps: [[4, 2]],
    wet: (pen, crew) => {
      swim(pen, crew, 1, -1.35, 1.12, Math.PI / 2 - 0.12, 0.92, false, { ...SWIM, mood: 'open' });
      if (crew.busy > 0.5) swim(pen, crew, 2, 1.42, 1.3, -Math.PI / 2 + 0.2, 0.9, true);
      bubbles(pen, crew.bath, -0.28, 0.66, 3);
    },
    dry: (pen, crew) => {
      const { bath } = crew;
      const poses: readonly Pose[] = [
        { ...STAND, hands: [[-0.44, -0.86], [0.14, -0.46]], face: -1, mood: 'laugh' },
        { ...STAND, hands: [[-0.13, -0.44], [0.17, -1.12]], face: 0, mood: 'smile', arms: [1, 1] },
        { ...STAND, hands: [[-0.14, -0.46], [0.44, -0.52]], face: 1, mood: 'open' },
      ];
      for (const [k, x] of [-0.92, 0, 0.84].entries()) {
        pen.at(x, -0.1, 0.93, (p) => drawPerson(p, k === 1 ? crew.swimmer(5) : crew.tiler(k), poses[k]));
      }
      thought(pen, bath, -0.52, -1.0, crew.tone, 1);
      thought(pen, bath, 1.28, -1.02, crew.tone, 1);
    },
  },
  { // The duck sits on the last free place
    gaps: [[2, 1], [7, 4]],
    wet: (pen, crew) => {
      swim(pen, crew, 1, 0.1, 1.2, Math.PI / 2 - 0.05, 0.92);
      if (crew.busy > 0.4) pen.at(-0.98, 1.5, 0.94, (p) => drawPerson(p, crew.swimmer(3), { ...STAND, hands: [[-0.3, -1.0], [0.3, -0.98]], feet: [[-0.13, 0], [0.13, -0.02]], arms: [-1, 1], mood: 'puff' }, { head: goggles(crew.bath, true) }));
    },
    dry: (pen, crew) => {
      const { bath } = crew;
      pen.flat(bath.hole, -0.16, -RIM, 0.62, RIM);
      for (const x of [-0.1, 0.08, 0.26]) pen.line(bath.cement, 0.035, [x, -0.14], [x + 0.06, -0.06], [x + 0.12, -0.14]);
      duck(pen, bath, 0.14, -0.1, 0.95, true);
      pen.at(-0.72, -0.1, 0.96, (p) => drawPerson(p, crew.tiler(0), { ...STAND, hands: [[0.24, -0.6], [0.3, -0.55]], face: 1, mood: 'puff', nod: 0.12 }, { held: [null, (h) => oneTile(h, bath, crew.tone, 0.05, -0.02)] }));
      pen.at(0.98, -0.1, 0.96, (p) => drawPerson(p, crew.tiler(2), { ...STAND, hip: [0.02, -0.44], neck: [-0.06, -0.74], hands: [[-0.34, -0.66], [0.12, -0.86]], arms: [-1, -1], face: -1, mood: 'open' }));
    },
  },
  { // Down the ladder with the swim ring
    gaps: [],
    wet: (pen, crew) => {
      const { bath, busy } = crew;
      const metal = lerpColor(bath.look.ink, bath.look.pale, 0.86);
      for (const y of [0.42, 0.74, 1.06, 1.38]) pen.line(bath.look.ink, 0.085, [-1.32, y], [-0.92, y]);
      for (const y of [0.42, 0.74, 1.06, 1.38]) pen.line(metal, 0.05, [-1.32, y], [-0.92, y]);
      swim(pen, crew, 1, 0.1, 0.92, Math.PI / 2 - 0.06, 0.94);
      if (busy > 0.4) swim(pen, crew, 2, 1.3, 1.4, -Math.PI / 2 + 0.04, 0.9, true);
      pen.at(-1.12, 1.1, 0.92, (p) => drawPerson(p, crew.swimmer(4), { ...STAND, hip: [0.02, -0.5], neck: [0, -0.82], feet: [[-0.09, -0.04], [0.13, -0.36]], hands: [[-0.2, -1.12], [0.2, -1.12]], face: 0, mood: 'open' }));
    },
    dry: (pen, crew) => {
      const { bath } = crew;
      const metal = lerpColor(bath.look.ink, bath.look.pale, 0.86);
      for (const x of [-1.36, -0.88]) for (const [tone, w] of [[bath.look.ink, 0.1], [metal, 0.06]] as const) pen.stroke(tone, w, (c) => {
        c.moveTo(x, 0.5);
        c.lineTo(x, -0.28);
        c.quadraticCurveTo(x, -0.44, x + 0.13, -0.42);
        c.lineTo(x + 0.18, -0.14);
      });
      ring(pen, bath, -1.1, 0.42, crew.tone);
      pen.at(0.2, -0.1, 0.96, (p) => drawPerson(p, crew.tiler(0), { ...WALK, hands: [[0.2, -0.56], [0.24, -0.52]], mood: 'smile', neck: [0.05, -0.77] }, { held: [null, (h) => { for (let k = 0; k < 4; k++) h.box(bath.bold[k % bath.bold.length], -0.08, -0.02 - k * 0.075, 0.3, 0.075, 0.015, 0.022); }] }));
      stack(pen, bath, 1.0, 5, crew.tone + 1);
      if (crew.busy > 0.6) duck(pen, bath, 1.03, -0.36, 0.55, true);
    },
  },
  { // The lost tile makes a good tray
    gaps: [[8, 1]],
    wet: (pen, crew) => {
      const { bath } = crew;
      pen.at(-0.86, 1.56, 0.96, (p) => drawPerson(p, crew.tiler(0), { hip: [0, -0.3], neck: [0.0, -0.6], hands: [[-0.3, -0.36], [0.3, -0.72]], feet: [[-0.24, 0], [0.2, 0]], face: 0, legs: [1, -1], mood: 'open' }, { held: [trowel(bath), null], head: goggles(bath, true) }));
      bubbles(pen, bath, -0.72, 0.8, 3);
      if (crew.busy > 0.5) swim(pen, crew, 2, 0.24, 1.3, Math.PI / 2 - 0.04, 0.92);
    },
    dry: (pen, crew) => {
      const { bath } = crew;
      const mat = bath.bold[(crew.tone + 2) % bath.bold.length];
      pen.at(0.42, SURFACE - 0.04, 0.95, (p) => {
        p.box(mat, -0.72, -0.06, 1.5, 0.13, 0.06);
        for (let k = 0; k < 5; k++) p.line(light(bath.look, mat, 0.5), 0.045, [-0.5 + k * 0.27, -0.03], [-0.5 + k * 0.27, 0.04]);
        drawPerson(p, crew.swimmer(4), { hip: [0.08, -0.12], neck: [-0.24, -0.25], hands: [[-0.02, -0.4], [0.26, -0.36]], feet: [[0.62, -0.1], [0.66, -0.12]], legs: [-1, -1], mood: 'shut', nod: -0.24, point: true }, { held: [null, (h) => {
          oneTile(h, bath, crew.tone, 0.08, -0.04, 1.5, 0.05);
          h.box(bath.bold[crew.tone % bath.bold.length], -0.08, -0.05, 0.32, 0.05, 0.01, 0.02);
          h.poly(near(bath.look, 340, 0.6), [[0.02, -0.2], [0.13, -0.2], [0.11, -0.05], [0.04, -0.05]], 0.02);
          h.line(bath.look.pale, 0.022, [0.08, -0.16], [0.15, -0.3]);
        }] });
      });
      pen.at(-1.0, -0.1, 0.94, (p) => drawPerson(p, crew.tiler(2), { ...STAND, hands: [[0.12, -0.9], [0.4, -0.7]], face: 1, mood: 'open', arms: [-1, 1] }));
      bucket(pen, bath, 1.2, -0.1);
    },
  },
  { // A dive, right over fresh work
    gaps: [[3, 4], [4, 4]],
    wet: (pen, crew) => {
      const { bath, busy } = crew;
      pen.at(-0.6, 1.58, 0.94, (p) => drawPerson(p, crew.tiler(0), { hip: [-0.16, -0.24], neck: [0.02, -0.5], hands: [[0.32, -0.06], [0.42, -0.12]], feet: [[-0.38, 0], [-0.06, 0]], legs: [-1, -1], mood: 'smile', nod: 0.1 }, { head: snorkel(bath), held: [null, trowel(bath)] }));
      bubbles(pen, bath, -0.34, 0.84, 3);
      if (busy > 0.4) swim(pen, crew, 2, 1.44, 1.24, -Math.PI / 2 + 0.05, 0.92, true);
    },
    dry: (pen, crew) => {
      pen.at(0.3, -0.98, 0.95, (p) => drawPerson(p, crew.swimmer(4), { hip: [0, -0.42], neck: [0, -0.74], hands: [[-0.03, -1.16], [0.04, -1.16]], feet: [[-0.03, 0], [0.03, 0]], nod: 0.05, point: true, mood: 'shut' }, { head: goggles(crew.bath) }), Math.PI * 0.8);
      pen.at(-0.92, -0.1, 0.96, (p) => drawPerson(p, crew.tiler(1), { ...STAND, hands: [[0.14, -1.06], [0.36, -0.98]], face: 1, mood: 'open', arms: [-1, 1] }));
      stack(pen, crew.bath, 1.2, 3, crew.tone);
    },
  },
  { // Legs in a row, and a level that wants quiet water
    gaps: [[9, 2]],
    wet: (pen, crew) => {
      for (const [k, x] of [-1.0, -0.42].entries()) pen.at(x, 0.42, 0.9, (p) => drawPerson(p, crew.swimmer(k + 1), { ...STAND, hands: [[-0.3, -0.62], [0.3, -0.62]], feet: [[-0.05, 0.4], [0.05, 0.4]], hip: [0, -0.02], neck: [0, -0.34], mood: k ? 'puff' : 'shut' }), Math.PI);
      bubbles(pen, crew.bath, -0.7, 1.5, 3);
      pen.at(0.78, 1.56, 0.96, (p) => drawPerson(p, crew.tiler(0), { ...STAND, hands: [[0.28, -0.66], [0.36, -0.62]], face: 1, feet: [[-0.1, 0], [0.12, 0]], mood: 'smile' }, { head: snorkel(crew.bath), held: [null, (h) => {
        h.box(near(crew.bath.look, 48, 0.78), -0.18, -0.06, 0.46, 0.1, 0.02, 0.024);
        h.flat(crew.bath.water[2], -0.02, -0.04, 0.14, 0.055, 0.02);
      }] }));
    },
    dry: (pen, crew) => {
      pen.at(0.5, -0.1, 0.96, (p) => drawPerson(p, crew.tiler(2), { ...STAND, hands: [[-0.16, -0.46], [0.08, -0.86]], face: -1, mood: 'open', arms: [1, -1] }));
      bucket(pen, crew.bath, 0.92, -0.1, crew.bath.bold[2 % crew.bath.bold.length]);
      if (crew.busy > 0.6) duck(pen, crew.bath, 1.2, SURFACE + 0.02, 0.6, true);
    },
  },
  { // He slept too long, now he is part of the floor
    gaps: [[1, 3], [2, 3]],
    wet: (pen, crew) => {
      swim(pen, crew, 1, -1.35, 1.02, Math.PI / 2 - 0.05, 0.92);
      pen.at(0.78, 1.56, 0.96, (p) => drawPerson(p, crew.tiler(0), { hip: [0.02, -0.3], neck: [-0.06, -0.6], hands: [[-0.36, -0.42], [-0.3, -0.72]], feet: [[-0.14, 0], [0.26, 0]], face: -1, legs: [1, 1], mood: 'smile' }, { head: goggles(crew.bath), held: [trowel(crew.bath), null] }));
      bubbles(pen, crew.bath, 0.5, 0.84, 3);
    },
    dry: (pen, crew) => {
      const { bath } = crew;
      pen.at(-0.72, -0.14, 0.96, (p) => {
        drawPerson(p, crew.swimmer(3), { hip: [0.34, -0.07], neck: [0.02, -0.09], hands: [[-0.2, -0.2], [0.3, -0.18]], feet: [[0.8, -0.03], [0.82, -0.05]], legs: [-1, -1], mood: 'sleep', nod: 0.1, point: true });
        for (let k = 0; k < 6; k++) oneTile(p, bath, crew.tone + k, 0.1 + k * 0.125, -0.17 + (k % 2) * 0.02, (k % 3) * 0.1 - 0.1, 0.13);
      });
      pen.at(0.78, -0.1, 0.96, (p) => drawPerson(p, crew.tiler(2), { ...STAND, hip: [0.04, -0.42], neck: [-0.12, -0.7], hands: [[-0.4, -0.42], [-0.3, -0.34]], face: -1, mood: 'laugh' }, { held: [(h) => oneTile(h, bath, crew.tone, -0.05, 0, 0.2, 0.16), null] }));
      stack(pen, bath, 1.24, 3, crew.tone + 2);
    },
  },
];

// scheme-mode: semantic — water stays blue or green, the deck and the clothes take the warm colours
export const swimmingPoolTilers: PatternGenerator = {
  name: 'swimming-pool-tilers',
  displayName: 'Swimming Pool Tilers',
  description:
    'They are still tiling the pools, and the first guests are already in. One tiler works with a snorkel, one tile is missing and everybody has another idea where it is, somebody uses it as a tray, and a duck sits on the last free place.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const borderPlans = getParam(options, paramDefs, 'borderPlans');
    const swimmers = getParam(options, paramDefs, 'swimmers');
    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.134, 25) * tileSize;
    const [slideX, slideY, order] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const people = forkPlaces(rand);
    const sceneDeck = deckOf(rand, SCENES.length);
    const planDeck = deckOf(rand, 8);

    const few = fewHues(look);
    const tone = (hue: number, level: number, plain: number) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
    const water = [tone(195, 0.7, 0.7), tone(198, 0.6, 0.6), tone(165, 0.8, 0.79)];
    const bold = [tone(8, 0.52, 0.34), tone(46, 0.8, 0.9), tone(165, 0.46, 0.22), tone(330, 0.62, 0.5)];
    const bath: Bath = {
      look, water, bold,
      air: water.map((color) => lerpColor(color, pale, 0.5)),
      grout: lerpColor(pale, water[0], 0.15),
      glint: lerpColor(pale, water[0], 0.04),
      hole: lerpColor(tone(30, 0.4, 0.34), lerpColor(ink, pale, 0.4), 0.5),
      cement: lerpColor(ink, pale, 0.68),
      deck: lerpColor(tone(28, 0.76, 0.56), pale, 0.5),
      deck2: lerpColor(tone(28, 0.7, 0.48), pale, 0.36),
      borders: [
        [pale, tone(215, 0.36, 0.2)], [tone(8, 0.5, 0.3), pale], [tone(215, 0.32, 0.16), tone(46, 0.8, 0.88)],
        [tone(46, 0.8, 0.88), tone(8, 0.48, 0.28)], [tone(165, 0.4, 0.24), pale], [pale, tone(330, 0.5, 0.36)],
      ],
      shirts: [tone(46, 0.82, 0.92), tone(8, 0.52, 0.36), pale, tone(150, 0.46, 0.24)],
      suits: [tone(8, 0.5, 0.3), tone(48, 0.8, 0.92), tone(300, 0.42, 0.24), tone(340, 0.6, 0.5), tone(225, 0.3, 0.14)],
      wood: tone(28, 0.42, 0.4),
    };

    ctx.fillStyle = bath.deck;
    ctx.fillRect(0, 0, options.width, options.height);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.03);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * 0.9 - 0.3];
    // Large slabs on the deck
    const slab = 0.6;
    for (const row of repeats(offY, slab, hy)) for (const col of repeats(offX, slab, hx)) if (wrap(row + col, 2)) pen.flat(bath.deck2, offX + col * slab, offY + row * slab, slab, slab);

    const start = Math.floor(order * 40);
    for (const row of repeats(offY, HIGH, hy)) for (const col of repeats(offX, WIDE, hx)) {
      const [x, y] = [offX + (col + wrap(row, 2) / 2) * WIDE, offY + row * HIGH];
      const own = rolls(place(row, col), 40);
      const person = people(row, col);
      const seeds = rolls(person, 8);
      if (!see(x, y + 0.3, 2.2) && !see(x + 0.9, y + 0.3, 2) && !see(x - 0.9, y + 0.3, 2)) continue;
      const at = dealt(sceneDeck, col + row * 3 + start);
      const scene = SCENES[at];
      const dress = (k: number, colors: readonly string[], behind: string) => {
        let state = Math.floor(seeds[k] * 233280);
        // Small rolls of its own for each guest, so that nobody changes when a neighbour goes
        return wearOf(look, () => (state = (state * 9301 + 49297) % 233280) / 233280, behind, colors);
      };
      const crew: Crew = {
        bath, own, tone: Math.floor(own[38] * 4), busy: swimmers >= own[39] * 0.6 + 0.2 ? 1 : swimmers * 0.4,
        tiler: (k) => {
          const wear = dress(k, bath.shirts, water[1]);
          return { ...wear, legs: 'trousers', hat: k === 1 ? 'straw' : k === 2 ? 'cap' : 'band', hatColor: distinct(wear.hair, [bold[k % bold.length], bold[1]], 70), low: distinct(wear.top, [tone(218, 0.36, 0.16), tone(30, 0.4, 0.3), pale], 80), sleeve: 0.45, cloth: k === 0 ? 1 : 3 };
        },
        swimmer: (k) => {
          const wear = dress(k, bath.suits, water[1]);
          return { ...wear, legs: k % 2 ? 'bare' : 'shorts', low: wear.top, hat: k % 3 === 0 ? 'none' : 'helmet', hatColor: distinct(wear.skin, [bold[(k + 1) % bold.length], bold[1], pale], 80), sleeve: 0, cloth: 1 + (k % 3), style: wear.style === 6 ? 0 : wear.style };
        },
      };
      pen.at(x, y, 1, (p) => {
        p.flat(withAlpha(ink, 0.18), -HALF - RIM + 0.06, -RIM + 0.1, (HALF + RIM) * 2, DEEP + RIM * 2);
        const plan = own[36] < borderPlans ? dealt(planDeck, col + row * 3 + start) : 0;
        drawBorder(p, bath, plan, bath.borders[borderPlans > 0.1 ? Math.floor(own[37] * 6) : 0]);
        drawTiles(p, bath, own, scene.gaps, true);
        p.clip((c) => c.rect(-HALF, 0, HALF * 2, DEEP), () => scene.wet(p, crew));
        drawSurface(p, bath, own[35] * 6);
        p.box('rgba(0,0,0,0)', -HALF, 0, HALF * 2, DEEP, 0.02, 0.036);
        scene.dry(p, crew);
      });
    }
    ctx.restore();
  },
};
