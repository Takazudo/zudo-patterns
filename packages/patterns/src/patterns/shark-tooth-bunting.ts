import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'toothRows', label: 'Tooth Rows', min: 1, max: 3, step: 1, defaultValue: 2 },
  { type: 'slider', key: 'sharkSize', label: 'Shark Size', min: 0.85, max: 1.12, step: 0.03, defaultValue: 1 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** The strong tones of a picture, with a grey step for each when there is one colour only */
interface Tones {
  line: string;
  white: string;
  red: string;
  gold: string;
  blue: string;
  green: string;
  plum: string;
  coral: string;
  bright: readonly string[];
}
function tonesOf(look: Look): Tones {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const [red, gold, blue, green, plum, coral] = single
    ? [by(0.45), by(0.86), by(0.3), by(0.6), by(0.38), by(0.74)]
    : [near(look, 4, 0.5), near(look, 44, 0.7), near(look, 210, 0.42), near(look, 155, 0.48), near(look, 300, 0.44), near(look, 18, 0.66)];
  return {
    line: lerpColor(ink, single ? ink : near(look, 230, 0.2), 0.25),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    red, gold, blue, green, plum, coral,
    bright: [red, gold, blue, coral, green, plum],
  };
}
/** A person or an animal at a place of the plane */
const put = (pen: Pen, x: number, y: number, size: number, draw: (pen: Pen) => void, mirror = false, turn = 0) => pen.at(x, y, size, draw, turn, mirror, 0.024);

// ── Sharks, one unit tall, seen from the front ─────────

type SharkKind = 'plain' | 'tiger' | 'spots' | 'dots' | 'hammer' | 'mask' | 'bands' | 'patch';
interface Hide {
  kind: SharkKind;
  back: string;
  mark: string;
  belly: string;
}
type Smile = 'gaps' | 'few' | 'borrowed' | 'shut' | 'one';

/** Teeth along the upper edge of a mouth */
function sharkMouth(pen: Pen, x: number, y: number, w: number, smile: Smile, on: string) {
  const { look } = pen;
  const dark = look.single ? lerpColor(look.ink, look.pale, 0.04) : deep(look, near(look, 0, 0.3), 0.4);
  if (smile === 'shut') {
    pen.curve(distinct(on, [look.ink, look.pale], 90), 0.02, [[x - w * 0.7, y + 0.01], [x, y + w * 0.36], [x + w * 0.7, y + 0.01]]);
    return;
  }
  const open = (c: Ctx) => {
    c.moveTo(x - w, y - 0.01);
    c.quadraticCurveTo(x, y + w * 0.34, x + w, y - 0.01);
    c.quadraticCurveTo(x + w * 0.62, y + w * 0.98, x, y + w * 0.98);
    c.quadraticCurveTo(x - w * 0.62, y + w * 0.98, x - w, y - 0.01);
  };
  pen.form(dark, open);
  pen.clip(open, () => {
    pen.disc(look.single ? lerpColor(look.ink, look.pale, 0.5) : near(look, 355, 0.6), x, y + w * 0.98, w * 0.5, w * 0.24);
    const edge = (u: number): Dot => [x + u * w, y - 0.01 + (1 - u * u) * w * 0.17];
    if (smile === 'borrowed') {
      // Somebody else's teeth, straight and very white
      for (let i = 0; i < 6; i++) {
        const [tx, ty] = edge(-0.71 + i * 0.285);
        pen.box(look.pale, tx - w * 0.135, ty - 0.02, w * 0.27, w * 0.34, 0.012, 0.01);
      }
      return;
    }
    const count = 7;
    for (let i = 0; i < count; i++) {
      if (smile === 'gaps' && (i === 2 || i === 5)) continue;
      if (smile === 'few' && i !== 1 && i !== 4) continue;
      if (smile === 'one' && i !== 3) continue;
      const u = -0.86 + (i / (count - 1)) * 1.72;
      pen.facet(look.pale, edge(u - 0.15), edge(u + 0.15), [edge(u)[0], edge(u)[1] + w * 0.34]);
    }
  });
}

const BODY: readonly Dot[] = [[0, -1], [0.24, -0.93], [0.4, -0.7], [0.43, -0.42], [0.34, -0.14], [0.14, 0], [-0.14, 0], [-0.34, -0.14], [-0.43, -0.42], [-0.4, -0.7], [-0.24, -0.93]];
function shark(pen: Pen, { kind, back, mark, belly }: Hide, smile: Smile, glad: boolean, hands: readonly [Dot, Dot], held: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null]) {
  const { look } = pen;
  const dark = deep(look, back, 0.22);
  const line = distinct(back, [look.ink, look.pale], 90);
  // Tail and back fin show behind the round body
  pen.blob(dark, [[0.2, -0.12], [0.48, -0.1], [0.56, -0.34], [0.72, -0.44], [0.68, -0.14], [0.76, 0.08], [0.54, 0], [0.2, 0]]);
  pen.form(dark, (c) => {
    c.moveTo(0.1, -0.86);
    c.quadraticCurveTo(0.3, -1.02, 0.5, -1.16);
    c.quadraticCurveTo(0.5, -0.86, 0.38, -0.62);
    c.closePath();
  });
  const body = (c: Ctx) => traceSmooth(c, BODY);
  if (kind === 'hammer') pen.box(back, -0.66, -0.92, 1.32, 0.27, 0.12);
  pen.form(back, body);
  pen.clip(body, () => {
    if (kind === 'tiger') for (const s of [-1, 1]) for (let i = 0; i < 5; i++) pen.facet(mark, [s * 0.5, -0.92 + i * 0.17], [s * 0.2, -0.82 + i * 0.17], [s * 0.5, -0.83 + i * 0.17]);
    if (kind === 'spots') for (const [x, y, r] of [[-0.3, -0.78, 0.06], [0.3, -0.76, 0.065], [0, -0.92, 0.055], [-0.38, -0.5, 0.05], [0.4, -0.46, 0.055], [-0.32, -0.24, 0.05], [0.34, -0.2, 0.045]]) pen.stroke(mark, 0.035, (c) => c.arc(x, y, r * 0.8, 0, TAU));
    if (kind === 'dots') for (let i = 0; i < 40; i++) pen.disc(mark, -0.42 + (i % 8) * 0.12, -0.96 + Math.floor(i / 8) * 0.2 + (i % 2) * 0.1, 0.026);
    if (kind === 'mask') pen.blob(mark, [[-0.5, -1.05], [0.5, -1.05], [0.5, -0.66], [0.16, -0.62], [0, -0.74], [-0.16, -0.62], [-0.5, -0.66]], 0);
    if (kind === 'bands') for (const y of [-0.99, -0.45, -0.2]) pen.flat(mark, -0.5, y, 1, 0.11);
    if (kind === 'patch') for (const [x, y] of [[0.3, -0.86], [-0.42, -0.34]]) pen.disc(mark, x, y, 0.2, 0.17, 0.4);
    pen.blob(belly, [[0, -0.6], [0.24, -0.52], [0.27, -0.26], [0.18, 0.1], [-0.18, 0.1], [-0.27, -0.26], [-0.24, -0.52]], 0);
  });
  if (kind === 'hammer') pen.flat(back, -0.36, -0.86, 0.72, 0.2);
  // Gills
  for (const s of [-1, 1]) for (const k of [0, 1]) pen.line(deep(look, back, 0.5), 0.015, [s * (0.33 + k * 0.045), -0.5], [s * (0.33 + k * 0.045), -0.42]);
  const [ex, ey] = kind === 'hammer' ? [0.55, -0.78] : [0.2, -0.76];
  const under = kind === 'mask' ? mark : back;
  const eye = distinct(under, [look.ink, look.pale], 90);
  for (const s of [-1, 1]) {
    if (glad) pen.arc(kind === 'mask' ? eye : line, 0.028, s * ex, ey + 0.025, 0.045, Math.PI * 1.1, TAU - 0.3);
    else {
      pen.disc(kind === 'mask' ? eye : line, s * ex, ey, 0.036, 0.046);
      pen.disc(distinct(eye, [look.pale, look.ink], 90), s * ex - 0.012, ey - 0.016, 0.013);
    }
  }
  for (const s of [-1, 1]) pen.disc(line, s * 0.045, -0.68, 0.012, 0.009);
  sharkMouth(pen, 0, -0.55, 0.225, smile, belly);
  for (const i of [0, 1] as const) {
    const s = i ? 1 : -1;
    const [x, y] = hands[i];
    held[i] && pen.at(x, y, 1, held[i]!);
    pen.limb(back, [[s * 0.35, -0.36], [mix(s * 0.35, x, 0.5) + s * 0.05, mix(-0.36, y, 0.5) + 0.04], [x, y]], [0.085, 0.09, 0.05]);
  }
}

function partyHat(pen: Pen, color: string, second: string, style: number) {
  const cone = (c: Ctx) => {
    c.moveTo(-0.17, 0);
    c.quadraticCurveTo(0, 0.05, 0.17, 0);
    c.lineTo(0, -0.42);
    c.closePath();
  };
  pen.form(color, cone);
  pen.clip(cone, () => {
    if (wrap(style, 3) === 0) for (const y of [-0.05, -0.17, -0.29]) pen.line(second, 0.05, [-0.2, y + 0.03], [0.2, y - 0.03]);
    else if (wrap(style, 3) === 1) for (const [x, y] of [[-0.07, -0.05], [0.07, -0.08], [0, -0.17], [-0.04, -0.27]]) pen.disc(second, x, y, 0.03);
    else for (const x of [-0.12, 0, 0.12]) pen.facet(second, [x - 0.035, 0.05], [x + 0.035, 0.05], [0, -0.42]);
  });
  pen.ball(second, 0, -0.43, 0.055);
}

/** One tooth with a flat shade on one side; its root is centred on (0, 0) and it points down */
function tooth(pen: Pen, color: string, shade: string, w: number, h: number, rim: number) {
  const outline = (c: Ctx) => {
    c.moveTo(-w / 2, 0);
    c.lineTo(w / 2, 0);
    c.quadraticCurveTo(w * 0.24, h * 0.5, 0, h);
    c.quadraticCurveTo(-w * 0.24, h * 0.5, -w / 2, 0);
  };
  pen.form(color, outline, rim);
  pen.form(shade, (c) => {
    c.moveTo(w * 0.1, 0);
    c.lineTo(w / 2, 0);
    c.quadraticCurveTo(w * 0.24, h * 0.5, 0, h);
    c.closePath();
  }, 0);
}

function cake(pen: Pen, color: string, cream: string, berry: string, tall: boolean) {
  const soft = (y: number, w: number, h: number) => {
    pen.box(color, -w, y - h, w * 2, h, 0.05);
    pen.form(cream, (c) => {
      c.moveTo(-w - 0.01, y - h + 0.02);
      for (let i = 0; i < 5; i++) c.arc(-w + ((i + 0.5) / 5) * w * 2, y - h + 0.05, w / 5, Math.PI, 0, true);
      c.lineTo(w + 0.01, y - h - 0.02);
      c.quadraticCurveTo(0, y - h - 0.07, -w - 0.01, y - h - 0.02);
      c.closePath();
    }, 0.012);
  };
  soft(0, 0.24, 0.17);
  if (tall) soft(-0.17, 0.15, 0.14);
  pen.ball(berry, 0, tall ? -0.36 : -0.22, 0.045);
}

// scheme-mode: semantic — bg tints the water, foregrounds for sharks, hats and garlands
export const sharkToothBunting: PatternGenerator = {
  name: 'shark-tooth-bunting',
  displayName: 'Shark Tooth Bunting',
  description:
    'Sharks lose so many teeth that they decorate with them. A small one brings its first milk tooth on a cushion, the dentist is the guest of honour, one smiles with a borrowed row, and the cake is served soft.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const toothRows = getParam(options, paramDefs, 'toothRows');
    const sharkSize = getParam(options, paramDefs, 'sharkSize');
    const guests = getParam(options, paramDefs, 'guests');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const tones = tonesOf(look);
    const { line, white, red, gold, blue, green, plum, coral, bright } = tones;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.375, 98);
    const own = forkRand(rand);
    const [slideX, slideY, firstSkin, firstGag, firstFlag] = rolls(own, 5);
    const cellAt = forkPlaces(rand);
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.013);
    const by = (level: number) => lerpColor(ink, pale, level);

    const waters = single
      ? [by(night ? 0.22 : 0.84), by(night ? 0.3 : 0.74)]
      : [near(look, 195, night ? 0.32 : 0.72), near(look, 205, night ? 0.4 : 0.62)].map((tone) => lerpColor(tone, bg, night ? 0.3 : 0.18));
    const hides: Hide[] = (single
      ? ([['plain', 0.36], ['tiger', 0.6], ['spots', 0.28], ['dots', 0.2], ['hammer', 0.5], ['mask', 0.66], ['bands', 0.4], ['patch', 0.9]] as const).map(([kind, level]) => ({ kind, back: by(level), mark: by(level > 0.55 ? 0.3 : level + 0.4), belly: white }))
      : ([
          ['plain', near(look, 215, 0.46), white],
          ['tiger', near(look, 26, 0.64), near(look, 20, 0.34)],
          ['spots', near(look, 46, 0.76), near(look, 28, 0.4)],
          ['dots', near(look, 225, 0.32), white],
          ['hammer', near(look, 160, 0.52), near(look, 160, 0.36)],
          ['mask', near(look, 350, 0.68), near(look, 300, 0.42)],
          ['bands', near(look, 285, 0.5), near(look, 290, 0.7)],
          ['patch', white, near(look, 215, 0.4)],
        ] as const).map(([kind, back, mark]) => ({ kind, back, mark, belly: kind === 'patch' ? white : lerpColor(back, white, 0.82) }))
    );

    const [colW, rowH] = [0.68, 1.4];
    const [offX, offY] = [(slideX - 0.5) * colW, (slideY - 0.5) * 0.7 + 0.5];
    const swag = colW * 1.6;

    for (const row of repeats(offY, rowH, hy, 1.4)) {
      const y0 = row * rowH + offY;
      const top = y0 - rowH + 0.08;
      const slide = offX + wrap(row, 2) * colW * 0.5;
      const water = waters[wrap(row, 2)];
      // Water in bands with a wavy edge
      for (const [k, tone] of [water, lerpColor(water, waters[wrap(row + 1, 2)], 0.45), lerpColor(water, night ? ink : blue, 0.2)].entries()) {
        const edge = k === 0 ? top : y0 - 0.52 + (k - 1) * 0.34;
        pen.form(tone, (c) => {
          c.moveTo(-hx - 0.3, y0 + 0.4);
          for (let i = Math.floor((-hx - 0.3) / 0.17); i * 0.17 <= hx + 0.4; i++) c.quadraticCurveTo((i - 0.5) * 0.17, edge + (i % 2 ? 0.045 : -0.045), i * 0.17, edge);
          c.lineTo(hx + 0.4, y0 + 0.4);
          c.closePath();
        }, 0);
      }
      const spots = repeats(slide, colW, hx, 0.8);
      for (const col of spots) for (const k of [0, 1, 2]) {
        const roll = rolls(cellAt(row, col, 5 + k), 3);
        pen.stroke(withAlpha(white, 0.6), 0.013, (c) => c.arc(slide + (col + roll[0]) * colW, y0 - 0.2 - roll[1] * 0.7, 0.018 + roll[2] * 0.025, 0, TAU));
      }

      // ── The party ─────────
      for (const col of spots) {
        const x = slide + col * colW;
        const place = col + row * 5;
        const roll = rolls(cellAt(row, col), 7);
        const gag = wrap(place + Math.floor(firstGag * 12), 12);
        const hide = hides[wrap(place + Math.floor(place / 8) + Math.floor(firstSkin * 8), 8)];
        const clear = { ...hide, back: distinct(water, [hide.back, lerpColor(hide.back, white, 0.35), lerpColor(hide.back, ink, 0.4)], 50) };
        const hat = distinct(clear.back, [bright[wrap(place, 6)], bright[wrap(place + 1, 6)], bright[wrap(place + 2, 6)], white], 100);
        const trim = distinct(hat, [white, gold, line], 90);
        const float = (roll[0] - 0.5) * 0.07;
        const mirror = roll[1] < 0.5;
        const flavour = distinct(waters[0], [coral, gold, red], 60);
        const plate = (what: number) => (h: Pen) => {
          h.ball(white, 0, 0.0, 0.17, 0.04);
          h.at(0, -0.01, 0.62, (q) => cake(q, [flavour, lerpColor(gold, white, 0.3), plum][wrap(what, 3)], white, red, false));
        };
        if (gag === 4) {
          // The dentist is the guest of honour
          put(pen, x, y0 - 0.03, 0.7 * sharkSize, (p) => {
            p.box(red, -0.3, -1.02, 0.6, 1.0, [0.24, 0.24, 0.04, 0.04]);
            p.box(gold, -0.36, -0.38, 0.72, 0.1, 0.05);
            p.box(red, -0.33, -0.3, 0.66, 0.3, 0.05);
            const wear: Wear = { ...wearOf(look, cellAt(row, col, 1), red), top: white, low: blue, trim: gold, cloth: 0, legs: 'trousers', sleeve: 0.95, hat: 'none', build: 1.05 };
            drawPerson(p, wear, { hip: [0, -0.34], neck: [0, -0.66], hands: [[-0.2, -0.36], [0.27, -0.78]], feet: [[-0.1, 0], [0.1, 0]], face: 0, mood: 'laugh' }, {
              chest: (q) => {
                q.poly(gold, [[-0.1, 0.02], [-0.05, 0], [0.09, 0.28], [0.04, 0.3]]);
                q.ball(gold, 0.05, 0.2, 0.035);
              },
              held: [null, (q) => {
                q.line(line, 0.022, [0, 0.03], [0.05, -0.18]);
                q.ball(lerpColor(white, blue, 0.3), 0.06, -0.22, 0.05);
              }],
            });
            // A glass bell to breathe in
            p.ball(withAlpha(white, 0.24), 0, -0.79, 0.19, 0.19, 0, 0.018);
            p.arc(white, 0.022, 0, -0.79, 0.15, Math.PI * 1.05, Math.PI * 1.4);
          });
        } else if (gag === 8) {
          // Cake, served soft
          put(pen, x, y0 - 0.02, 0.8 * sharkSize, (p) => {
            p.box(white, -0.04, -0.3, 0.08, 0.3, 0.02);
            p.ball(white, 0, 0, 0.18, 0.04);
            p.ball(white, 0, -0.3, 0.36, 0.06);
            p.at(0, -0.32, 1.28, (q) => cake(q, flavour, white, red, true));
          });
        } else if (gag === 1) {
          // The first milk tooth
          put(pen, x, y0 - 0.06 + float, 0.55 * sharkSize, (p) => {
            shark(p, clear, 'one', true, [[-0.24, -0.26], [0.24, -0.26]], [null, null]);
            p.at(0, -0.97, 1.05, (q) => partyHat(q, hat, trim, place), -0.12);
            p.box(red, -0.27, -0.3, 0.54, 0.14, 0.07);
            for (const s of [-1, 1]) p.ball(gold, s * 0.28, -0.17, 0.035);
            p.at(0, -0.29, 1, (q) => tooth(q, white, lerpColor(white, blue, 0.24), 0.17, -0.18, 0.02));
          }, mirror);
        } else {
          const smile: Smile = gag === 6 ? 'borrowed' : pick(['gaps', 'few', 'gaps', 'shut', 'one'] as const, roll[2]);
          const pose = wrap(place, 4);
          const hands: readonly [Dot, Dot] = pose === 0 ? [[-0.46, -0.3], [0.42, -0.24]] : pose === 1 ? [[-0.6, -0.72], [0.6, -0.74]] : pose === 2 ? [[-0.2, -0.26], [0.56, -0.68]] : [[-0.52, -0.16], [0.5, -0.14]];
          const flute = (h: Pen) => {
            h.line(gold, 0.05, [0, 0.02], [0.02, -0.12]);
            h.poly(gold, [[-0.03, -0.12], [0.08, -0.12], [0.16, -0.3], [-0.1, -0.3]]);
          };
          put(pen, x, y0 - 0.05 + float, (0.76 + roll[3] * 0.05) * sharkSize, (p) => {
            shark(p, clear, smile, roll[4] < 0.45, hands, [null, pose === 2 ? flute : pose === 0 ? plate(place) : null]);
            p.at(-0.04, -0.96, 1, (q) => partyHat(q, hat, trim, place), -0.14 + (roll[5] - 0.5) * 0.2);
          }, mirror, (roll[6] - 0.5) * 0.1);
        }
        // Fish come with their own plates
        const mine = rolls(cellAt(row, col, 2), 4);
        if (mine[0] < guests) {
          const fx = x + colW / 2 + (mine[1] - 0.5) * 0.05;
          const fy = y0 - 0.02;
          const skin = distinct(waters[1], [bright[wrap(place + 3, 6)], bright[wrap(place + 4, 6)], white, ink], 70);
          const fin = distinct(skin, [bright[wrap(place + 1, 6)], white, line], 80);
          put(pen, fx, fy, 0.25, (p) => {
            p.poly(fin, [[-0.42, 0], [-0.8, -0.34], [-0.72, 0], [-0.8, 0.34]], 0.05);
            p.poly(fin, [[-0.2, -0.34], [0.02, -0.62], [0.26, -0.34]], 0.05);
            const body = (c: Ctx) => c.ellipse(0, 0, 0.55, 0.42, 0, 0, TAU);
            p.form(skin, body, 0.05);
            p.clip(body, () => {
              if (wrap(place, 3) === 0) for (const u of [-0.3, -0.05]) p.flat(fin, u - 0.06, -0.5, 0.12, 1);
              else for (const [u, v] of [[-0.3, -0.12], [-0.1, 0.12], [-0.3, 0.2], [-0.08, -0.2]]) p.disc(fin, u, v, 0.06);
            });
            const dark = distinct(skin, [ink, pale], 90);
            p.disc(dark, 0.28, -0.08, 0.06, 0.08);
            p.arc(dark, 0.045, 0.36, 0.08, 0.1, 0.4, 2.2);
            p.ball(white, 0.5, 0.3, 0.32, 0.08, 0, 0.04);
            if (mine[2] < 0.7) p.at(0.5, 0.28, 0.9, (q) => cake(q, flavour, white, red, false), 0, false, 0.05);
          }, mine[3] < 0.5);
        }
      }

      // ── Garlands, over the next row's sharks ─────────
      const hang = offX + wrap(row, 2) * swag * 0.4;
      const flag = wrap(row + Math.floor(firstFlag * 5), 5);
      const count = 6;
      for (const i of repeats(hang, swag, hx, swag)) {
        const [x0, yTop] = [hang + i * swag, top + 0.03];
        const at = (u: number): Dot => [x0 + u * swag, yTop + 0.42 * u * (1 - u)];
        const slope = (u: number) => Math.atan((0.42 * (1 - 2 * u)) / swag);
        for (let layer = toothRows - 1; layer >= 0; layer--) {
          const long = 0.2 + layer * 0.075;
          for (let k = 0; k < count; k++) {
            const u = (k + 0.5 + (layer % 2) * 0.5) / count;
            if (u > 1) continue;
            const color = layer === 0 ? white : [red, gold, coral, green, plum][wrap(flag + (layer === 2 ? 2 : 0), 5)];
            const shade = layer === 0 ? lerpColor(white, single ? ink : blue, 0.26) : deep(look, color, 0.25);
            pen.at(...at(u), 1, (p) => tooth(p, color, shade, (swag / count) * 1.06, long, 0.018), slope(u));
          }
        }
        pen.stroke(line, 0.04, (c) => {
          for (let k = 0; k <= 12; k++) c.lineTo(...at(k / 12));
        });
        pen.ball(gold, x0, yTop, 0.055);
      }
    }
    ctx.restore();
  },
};
