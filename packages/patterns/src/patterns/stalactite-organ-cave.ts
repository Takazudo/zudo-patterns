import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'caveSize', label: 'Cave Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dripstone', label: 'Dripstone', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'concert', label: 'Concert', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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
  /** Another head instead of the human one, with a radius of one */
  skull?: (pen: Pen) => void;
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
    if (extra.skull) extra.skull(head);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}
/** Ways to stand and sit. Seats are as high as the hip. */
const STANCES = {
  sit: { hip: [-0.02, -0.02], neck: [0, -0.35], hands: [[0.16, -0.12], [0.2, -0.1]], feet: [[0.27, 0.22], [0.3, 0.24]] },
  hold: { hip: [0, -0.46], neck: [0.01, -0.78], hands: [[0.2, -0.66], [0.24, -0.62]], feet: [[-0.07, 0], [0.09, 0]] },
} satisfies Record<string, Pose>;

// ── Animals dressed like people. The head has a radius of one. ─────────

type BeastKind = 'cat' | 'mouse' | 'hedgehog' | 'badger' | 'mole' | 'fox' | 'owl' | 'rabbit' | 'bear' | 'frog' | 'bat' | 'sheep';

interface Coat {
  base: string;
  /** Stripes, prickles, the back of the head */
  mark: string;
  belly: string;
  pink: string;
}

function coatOf(look: Look, kind: BeastKind): Coat {
  const { ink, pale, single } = look;
  const grey = (level: number) => lerpColor(ink, pale, level);
  const hue = (at: number, level: number, blend = 0) => (single ? grey(level) : lerpColor(near(look, at, level), grey(level), blend));
  const pink = single ? grey(0.5) : near(look, 6, 0.66);
  const coats: Record<BeastKind, readonly [string, string, string]> = {
    cat: [hue(30, 0.66), hue(18, 0.4), pale],
    mouse: [hue(30, 0.68, 0.62), hue(30, 0.5, 0.5), grey(0.94)],
    hedgehog: [lerpColor(hue(36, 0.8), pale, 0.4), hue(26, 0.36, 0.4), pale],
    badger: [grey(0.94), grey(0.16), grey(0.62)],
    mole: [hue(250, 0.4, 0.6), grey(0.2), hue(20, 0.7, 0.4)],
    fox: [hue(18, 0.56), hue(14, 0.32), pale],
    owl: [hue(28, 0.5, 0.25), hue(24, 0.32, 0.2), lerpColor(hue(40, 0.82), pale, 0.4)],
    rabbit: [hue(34, 0.78, 0.55), hue(30, 0.6, 0.4), pale],
    bear: [hue(24, 0.42, 0.25), hue(20, 0.26, 0.2), hue(34, 0.72, 0.2)],
    frog: [hue(125, 0.56), hue(140, 0.36), hue(80, 0.84)],
    bat: [hue(280, 0.36, 0.4), hue(280, 0.22, 0.3), hue(330, 0.6, 0.4)],
    sheep: [grey(0.4), pale, grey(0.5)],
  };
  const [base, mark, belly] = coats[kind];
  return { base, mark, belly, pink };
}

/** `turn` moves the face to one side, from -1 to 1. */
function beastHead(pen: Pen, kind: BeastKind, { base, mark, belly, pink }: Coat, turn = 0, mood: Mood = 'smile') {
  const { look } = pen;
  const s = turn * 0.3;
  const both = (draw: (side: number) => void) => [-1, 1].forEach(draw);
  const eyeAt = (side: number): Dot => [s + side * 0.42, -0.06];
  const eyes = (behind: string, size = 0.13, lift = 0) => both((side) => {
    const [x, y] = eyeAt(side);
    const tone = distinct(behind, [look.ink, look.pale], 90);
    if (mood === 'shut' || mood === 'sleep' || mood === 'laugh') {
      const up = mood === 'laugh';
      pen.arc(tone, 0.11, x, y + lift + (up ? 0.08 : -0.06), 0.17, up ? Math.PI + 0.2 : 0.2, up ? TAU - 0.2 : Math.PI - 0.2);
    } else {
      pen.disc(tone, x, y + lift, size, size * 1.25);
      pen.disc(distinct(tone, [look.pale, look.ink], 90), x + size * 0.3, y + lift - size * 0.45, size * 0.36);
    }
  });
  const mouth = (behind: string, y: number, w = 0.17) => {
    const tone = distinct(behind, [look.ink, look.pale], 90);
    if (mood === 'open' || mood === 'laugh') pen.form(tone, (c) => {
      c.moveTo(s * 1.3 - w * 1.2, y);
      c.quadraticCurveTo(s * 1.3, y + 0.06, s * 1.3 + w * 1.2, y);
      c.quadraticCurveTo(s * 1.3, y + w * 2.8, s * 1.3 - w * 1.2, y);
    }, 0);
    else both((side) => pen.arc(tone, 0.085, s * 1.3 + side * w * 0.8, y - 0.02, w * 0.8, 0.1, Math.PI - 0.1));
  };
  const nose = (color: string, y: number, r = 0.14) => pen.ball(color, s * 1.4, y, r, r * 0.76, 0, 0);
  const whiskers = (behind: string) => both((side) => {
    for (const k of [-0.1, 0.12]) pen.line(distinct(behind, [look.ink, look.pale], 90), 0.05, [s + side * 0.62, 0.42 + k * 0.6], [s + side * 1.22, 0.38 + k * 1.8]);
  });
  const skull = (color: string, rx = 1, ry = 0.94) => pen.blob(color, [[0, -ry], [rx * 0.76, -ry * 0.68], [rx, 0.1], [rx * 0.66, 0.78], [0, 0.98], [-rx * 0.66, 0.78], [-rx, 0.1], [-rx * 0.76, -ry * 0.68]]);
  if (kind === 'cat' || kind === 'fox') {
    const tall = kind === 'fox' ? 1.66 : 1.42;
    both((side) => {
      pen.blob(base, [[side * 0.94, -0.1], [side * 0.92, -tall * 0.8], [side * 0.8, -tall], [side * 0.5, -tall * 0.76], [side * 0.14, -0.7]]);
      pen.facet(kind === 'fox' ? mark : pink, [side * 0.82, -0.5], [side * 0.78, -tall + 0.24], [side * 0.36, -0.76]);
    });
    skull(base);
    if (kind === 'fox') both((side) => pen.blob(belly, [[s * 1.3, 0.34], [s + side * 0.5, 0.2], [side * 0.96, 0.24], [side * 0.62, 0.78], [s * 0.6, 0.95]], 0));
    else {
      for (const k of [-1, 0, 1]) pen.line(mark, 0.12, [s * 0.6 + k * 0.24, -0.84], [s * 0.8 + k * 0.17, -0.5]);
      both((side) => pen.line(mark, 0.12, [side * 0.92, 0.16], [side * 0.66, 0.2]));
      pen.disc(belly, s * 1.2, 0.5, 0.42, 0.32);
    }
    eyes(base);
    nose(kind === 'fox' ? look.ink : pink, 0.32, kind === 'fox' ? 0.17 : 0.12);
    mouth(belly, 0.5);
    if (kind === 'cat') whiskers(base);
  } else if (kind === 'mouse') {
    both((side) => {
      pen.ball(base, side * 0.86, -0.82, 0.62);
      pen.disc(pink, side * 0.86, -0.78, 0.38);
    });
    pen.blob(base, [[0, -0.86], [0.76, -0.56], [0.92, 0.1], [0.5 + s, 0.72], [s * 1.4, 0.98], [-0.5 + s, 0.72], [-0.92, 0.1], [-0.76, -0.56]]);
    pen.disc(belly, s * 1.3, 0.6, 0.36, 0.3);
    eyes(base);
    nose(pink, 0.44, 0.17);
    mouth(belly, 0.62, 0.13);
    whiskers(base);
  } else if (kind === 'hedgehog') {
    pen.form(mark, (c) => {
      for (let i = 0; i <= 30; i++) c.lineTo(...polar(i % 2 ? 1.5 : 1.16, Math.PI * (0.78 + (i / 30) * 1.44), 0, 0));
      c.closePath();
    });
    both((side) => pen.ball(base, side * 0.74, -0.5, 0.24));
    pen.blob(base, [[0, -0.42], [0.5, -0.66], [0.88, -0.1], [0.72, 0.56], [s * 0.8, 0.96], [-0.72, 0.56], [-0.88, -0.1], [-0.5, -0.66]]);
    eyes(base);
    both((side) => pen.disc(pink, s + side * 0.56, 0.34, 0.15, 0.1));
    nose(look.ink, 0.38, 0.19);
    mouth(base, 0.6, 0.14);
  } else if (kind === 'badger') {
    both((side) => {
      pen.ball(mark, side * 0.78, -0.72, 0.32);
      pen.disc(belly, side * 0.78, -0.7, 0.15);
    });
    skull(base);
    both((side) => pen.blob(mark, [[side * 0.3 + s * 0.4, -0.92], [side * 0.72, -0.6], [side * 0.72 + s * 0.8, 0], [side * 0.3 + s * 1.2, 0.46], [side * 0.2 + s, -0.1]], 0));
    eyes(mark, 0.11);
    nose(look.ink, 0.5, 0.2);
    mouth(base, 0.68);
  } else if (kind === 'mole') {
    skull(base, 0.96);
    pen.blob(belly, [[s * 0.8 - 0.3, 0.06], [s * 0.8 + 0.3, 0.06], [s * 1.3 + 0.36, 0.5], [s * 1.2, 0.8], [s * 1.3 - 0.36, 0.5]]);
    pen.ball(pink, s * 1.8, 0.24, 0.3, 0.24);
    eyes(base, 0.09, -0.14);
    mouth(belly, 0.56, 0.12);
  } else if (kind === 'owl') {
    both((side) => pen.blob(base, [[side * 0.3, -0.8], [side * 0.86, -1.4], [side * 1, -0.3]]));
    skull(base, 1.04, 0.96);
    both((side) => pen.ball(belly, s + side * 0.42, -0.02, 0.47, 0.5, 0, 0.07));
    eyes(belly, 0.2);
    pen.poly(look.single ? look.pale : near(look, 42, 0.72), [[s * 1.3 - 0.17, 0.16], [s * 1.3 + 0.17, 0.16], [s * 1.4, 0.56]], 0.07);
    for (const k of [-0.36, 0, 0.36]) pen.arc(mark, 0.08, k + s * 0.5, 0.66, 0.14, 0.2, Math.PI - 0.2);
  } else if (kind === 'rabbit') {
    both((side) => {
      pen.limb(base, [[side * 0.36, -0.6], [side * 0.5, -1.4], [side * 0.66, -2.05]], [0.24, 0.32, 0.2]);
      pen.limb(pink, [[side * 0.4, -0.9], [side * 0.5, -1.4], [side * 0.63, -1.9]], [0.1, 0.15, 0.08], 0);
    });
    skull(base, 0.92);
    pen.disc(belly, s * 1.2, 0.5, 0.4, 0.3);
    eyes(base);
    nose(pink, 0.32, 0.13);
    mouth(belly, 0.48);
  } else if (kind === 'bear') {
    both((side) => {
      pen.ball(base, side * 0.76, -0.76, 0.38);
      pen.disc(belly, side * 0.76, -0.74, 0.2);
    });
    skull(base, 1.02);
    pen.ball(belly, s * 1.2, 0.42, 0.46, 0.36, 0, 0);
    eyes(base);
    nose(look.ink, 0.28, 0.18);
    mouth(belly, 0.5, 0.14);
  } else if (kind === 'frog') {
    both((side) => pen.ball(base, side * 0.56, -0.7, 0.4));
    pen.blob(base, [[0, -0.6], [0.7, -0.5], [1.18, 0.2], [0.7, 0.8], [0, 0.92], [-0.7, 0.8], [-1.18, 0.2], [-0.7, -0.5]]);
    both((side) => {
      const lid = mood === 'shut' || mood === 'sleep';
      pen.disc(lid ? mark : look.pale, side * 0.56 + s * 0.2, -0.72, 0.25);
      if (!lid) pen.disc(look.ink, side * 0.56 + s * 0.5, -0.72, 0.13);
    });
    if (mood === 'open' || mood === 'laugh') pen.form(distinct(base, [look.ink, look.pale], 90), (c) => {
      c.moveTo(-0.74, 0.16);
      c.quadraticCurveTo(0, 0.4, 0.74, 0.16);
      c.quadraticCurveTo(0, 1.16, -0.74, 0.16);
    }, 0);
    else pen.arc(distinct(base, [look.ink, look.pale], 90), 0.1, 0, -0.22, 0.8, 0.2 * Math.PI, 0.8 * Math.PI);
  } else if (kind === 'bat') {
    both((side) => {
      pen.blob(base, [[side * 0.2, -0.7], [side * 0.74, -1.56], [side * 1.16, -1.5], [side * 1.1, -0.5], [side * 0.8, 0]]);
      pen.blob(belly, [[side * 0.5, -0.7], [side * 0.82, -1.26], [side * 0.98, -1.2], [side * 0.88, -0.5]], 0);
    });
    skull(base, 0.92, 0.84);
    eyes(base);
    pen.ball(belly, s * 1.3, 0.34, 0.26, 0.2, 0, 0.06);
    mouth(base, 0.56, 0.16);
    if (mood !== 'shut' && mood !== 'sleep') both((side) => pen.facet(look.pale, [s * 1.3 + side * 0.08, 0.58], [s * 1.3 + side * 0.22, 0.58], [s * 1.3 + side * 0.15, 0.78]));
  } else {
    for (const side of [-1, 1]) pen.limb(base, [[side * 0.7, -0.1], [side * 1.4, 0.16]], [0.2, 0.17]);
    pen.blob(base, [[0, -0.7], [0.7, -0.4], [0.66, 0.4], [0.4 + s, 0.94], [-0.4 + s, 0.94], [-0.66, 0.4], [-0.7, -0.4]]);
    for (let i = 0; i < 7; i++) pen.ball(mark, ...polar(0.76, Math.PI * (1.02 + i * 0.16), 0, -0.3), 0.32);
    pen.disc(mark, 0, -0.7, 0.62, 0.4);
    eyes(base);
    nose(belly, 0.5, 0.16);
    mouth(base, 0.68, 0.14);
  }
}

/** An animal in clothes: the hands and legs get the colour of its coat. */
function drawBeast(pen: Pen, kind: BeastKind, wear: Wear, pose: Pose, extra: Extras = {}, head?: (pen: Pen) => void) {
  const coat = coatOf(pen.look, kind);
  const skin = kind === 'badger' || kind === 'sheep' ? (kind === 'sheep' ? coat.base : coat.mark) : coat.base;
  drawPerson(pen, { ...wear, skin, child: true }, pose, {
    ...extra,
    skull: (skull) => {
      beastHead(skull, kind, coat, pose.face ?? 1, pose.mood);
      head?.(skull);
    },
  });
}

// ── The stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Strong colours, or tones when the palette has one colour only */
  colors: string[];
  halfX: number;
  halfY: number;
}

/** Fills the ground and puts the origin into the middle. The pattern calls `ctx.restore()` at its end. */
function openStage(ctx: Ctx, options: PatternOptions, granularity: number, share: number, smallest: number, rim: number): Stage {
  const { bg, fgColors } = setupPatternRender(ctx, options);
  const look = lookOf(bg, fgColors);
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), look, colors: look.brights, halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

/** Light around a lamp, in clear steps */
function halo(pen: Pen, color: string, x: number, y: number, r: number, strength = 0.2, steps = 3) {
  for (let k = 0; k < steps; k++) pen.disc(withAlpha(color, strength), x, y, r * (1 - k / (steps + 0.6)));
}

/** A small animal that sits upright, one unit tall with its feet on y = 0 */
function sittingBeast(pen: Pen, kind: BeastKind, mood: Mood = 'smile', turn = 0.5, extra?: (pen: Pen) => void) {
  const coat = coatOf(pen.look, kind);
  if (kind === 'cat' || kind === 'fox') pen.limb(kind === 'fox' ? coat.base : coat.mark, [[-0.2, -0.08], [-0.5, -0.06], [-0.62, -0.3], [-0.5, -0.5]], kind === 'fox' ? [0.08, 0.13, 0.14, 0.05] : [0.06, 0.07, 0.07, 0.05]);
  if (kind === 'mouse') pen.limb(coat.pink, [[-0.2, -0.04], [-0.5, -0.02], [-0.66, -0.2]], [0.035, 0.03, 0.015]);
  pen.blob(kind === 'hedgehog' ? coat.mark : coat.base, [[0, -0.66], [0.2, -0.5], [0.3, -0.16], [0.22, 0], [-0.22, 0], [-0.32, -0.18], [-0.2, -0.5]]);
  pen.disc(coat.belly, 0.05, -0.22, 0.15, 0.2);
  for (const side of [-1, 1]) pen.ball(coat.base, 0.06 + side * 0.13, -0.035, 0.1, 0.055);
  extra?.(pen);
  pen.at(0.02, -0.7, 0.26, (head) => beastHead(head, kind, coat, turn, mood), 0, false, 0.12);
}

/** A bat. It flies with open wings, or hangs from (0, 0) with its head down. */
function drawBat(pen: Pen, hanging: boolean, mood: Mood, turn = 0, reach?: Dot) {
  const { look } = pen;
  const coat = coatOf(look, 'bat');
  const skin = lerpColor(coat.base, coat.belly, 0.3);
  const wing = (side: number) => {
    pen.form(skin, (c) => {
      c.moveTo(side * 0.12, -0.16);
      c.quadraticCurveTo(side * 0.5, -0.62, side * 1.12, -0.5);
      c.quadraticCurveTo(side * 1.06, -0.18, side * 1.16, 0.12);
      c.quadraticCurveTo(side * 0.94, -0.06, side * 0.78, 0.18);
      c.quadraticCurveTo(side * 0.6, 0, side * 0.42, 0.24);
      c.quadraticCurveTo(side * 0.3, 0.1, side * 0.1, 0.22);
      c.closePath();
    });
    for (const [x, y] of [[0.78, 0.18], [0.42, 0.24]]) pen.line(coat.mark, 0.03, [side * 0.5, -0.4], [side * x, y - 0.03]);
  };
  if (!hanging) {
    wing(-1);
    wing(1);
    pen.blob(coat.base, [[0, -0.34], [0.2, -0.1], [0.16, 0.26], [0, 0.4], [-0.16, 0.26], [-0.2, -0.1]]);
    pen.disc(coat.belly, 0, 0.1, 0.1, 0.17);
    for (const side of [-1, 1]) pen.line(coat.mark, 0.04, [side * 0.07, 0.36], [side * 0.09, 0.48]);
    pen.at(0, -0.36, 0.25, (head) => beastHead(head, 'bat', coat, turn, mood), 0, false, 0.13);
    return;
  }
  for (const side of [-1, 1]) pen.line(coat.mark, 0.045, [side * 0.07, 0], [side * 0.07, 0.16]);
  if (reach) pen.limb(coat.base, [[0.16, 0.46], [reach[0] * 0.6 + 0.1, reach[1] * 0.5 + 0.34], reach], [0.05, 0.04, 0.04]);
  pen.blob(coat.base, [[0, 0.1], [0.18, 0.22], [0.2, 0.52], [0, 0.74], [-0.2, 0.52], [-0.18, 0.22]]);
  for (const side of [-1, 1]) if (!reach || side < 0) pen.blob(skin, [[side * 0.06, 0.12], [side * 0.26, 0.24], [side * 0.3, 0.56], [side * 0.1, 0.8], [side * 0.03, 0.5]]);
  pen.at(0, 0.84, 0.25, (head) => beastHead(head, 'bat', coat, turn, mood), Math.PI, false, 0.13);
}

// ── Dripstone ─────────

interface Stone {
  pen: Pen;
  look: Look;
  line: string;
  /** From dark to light */
  tones: readonly string[];
  wet: string;
  deepest: string;
}

/**
 * A stone that hangs down from (x, y), or grows up when `way` is -1. It has rings
 * like years, a wet light edge and the mouth of an organ pipe.
 */
function dripstone({ pen, line, tones, wet, deepest }: Stone, x: number, y: number, long: number, w: number, way: number, hue: number, mouth: boolean) {
  const rings = Math.max(3, Math.min(9, Math.round(long / (w * 0.85))));
  /** Half the width at a share of the length */
  const half = (t: number) => (w / 2) * (way > 0 ? 1.12 - 0.5 * t : 1.16 - 0.44 * t);
  const side = (s: number, from: number, to: number, c: Ctx) => {
    const step = from < to ? 1 : -1;
    for (let k = from; k !== to; k += step) {
      const [a, b] = [k / rings, (k + step) / rings];
      const mid = (a + b) / 2;
      c.quadraticCurveTo(x + s * half(mid) * 1.17, y + way * long * mid, x + s * half(b) * 0.94, y + way * long * b);
    }
  };
  const last = rings - 1;
  const tip = last / rings;
  const outline = (c: Ctx) => {
    c.moveTo(x - half(0) * 0.96, y - way * 0.02);
    side(-1, 0, last, c);
    if (way > 0) {
      c.quadraticCurveTo(x - half(1) * 0.9, y + long * (tip + 0.05), x, y + long * 1.02);
      c.quadraticCurveTo(x + half(1) * 0.9, y + long * (tip + 0.05), x + half(tip) * 0.94, y + long * tip);
    } else c.bezierCurveTo(x - half(1), y - long * 1.05, x + half(1), y - long * 1.05, x + half(tip) * 0.94, y - long * tip);
    side(1, last, 0, c);
    c.lineTo(x + half(0) * 0.96, y - way * 0.02);
    c.closePath();
  };
  pen.form(tones[1], outline, 0.012, line);
  pen.clip(outline, () => {
    for (let k = 0; k < rings; k++) {
      const t = k / rings;
      const [y0, y1] = [y + way * long * t, y + way * long * (t + 1 / rings)];
      const tone = tones[[1, 2, 1, 3, 2, 1, 2][(k + hue) % 7]];
      pen.form(tone, (c) => {
        c.moveTo(x - w, y0);
        c.quadraticCurveTo(x, y0 + 0.03, x + w, y0);
        c.lineTo(x + w, y1);
        c.quadraticCurveTo(x, y1 + 0.03, x - w, y1);
        c.closePath();
      }, 0);
      pen.stroke(lerpColor(tone, deepest, 0.42), 0.01, (c) => {
        c.moveTo(x - w, y1);
        c.quadraticCurveTo(x, y1 + 0.03, x + w, y1);
      });
    }
    pen.flat(withAlpha(deepest, 0.26), x + half(0.5) * 0.4, Math.min(y, y + way * long) - 0.1, w, long + 0.2);
    pen.stroke(wet, Math.max(0.012, w * 0.1), (c) => {
      c.moveTo(x - half(0.06) * 0.7, y + way * long * 0.06);
      c.quadraticCurveTo(x - half(0.4) * 0.76, y + way * long * 0.4, x - half(0.75) * 0.62, y + way * long * 0.72);
    });
  });
  if (mouth && w * pen.pixel > 11) {
    const my = y + way * long * (way > 0 ? 0.6 : 0.42);
    const mw = half(0.5) * 0.56;
    pen.form(deepest, (c) => {
      c.moveTo(x - mw, my);
      c.quadraticCurveTo(x, my + mw * 0.36, x + mw, my);
      c.quadraticCurveTo(x + mw * 0.6, my - mw * 1.3, x, my - mw * 1.5);
      c.quadraticCurveTo(x - mw * 0.6, my - mw * 1.3, x - mw, my);
    }, 0);
    pen.arc(wet, w * 0.07, x, my - mw * 0.24, mw * 1.05, 0.5, Math.PI - 0.5);
  }
}

/** Two stones that met during a pause */
function pillar(stone: Stone, x: number, top: number, floor: number, w: number, hue: number) {
  const { pen, look, tones, line } = stone;
  const middle = mix(top, floor, 0.56);
  dripstone(stone, x, floor + 0.03, floor - middle + 0.12, w * 0.92, -1, hue + 2, false);
  dripstone(stone, x, top, middle - top + 0.14, w, 1, hue, false);
  pen.ball(tones[3], x, middle + 0.02, w * 0.42, w * 0.2, 0, 0.012);
  pen.disc(lerpColor(tones[3], look.pale, 0.4), x - w * 0.1, middle, w * 0.2, w * 0.07);
  pen.line(line, 0.008, [x - w * 0.3, middle + 0.045], [x + w * 0.3, middle + 0.045]);
}

/** Pale fish without eyes that listen */
function blindFish(pen: Pen, look: Look, color: string, line: string) {
  pen.blob(lerpColor(color, line, 0.2), [[-0.36, 0], [-0.66, -0.26], [-0.6, 0], [-0.68, 0.22]]);
  pen.blob(lerpColor(color, line, 0.2), [[0, -0.18], [-0.16, -0.38], [-0.24, -0.12]]);
  pen.blob(color, [[0.5, 0.02], [0.3, -0.2], [-0.06, -0.24], [-0.42, 0], [-0.06, 0.22], [0.32, 0.18]]);
  pen.arc(line, 0.035, 0.2, 0, 0.17, -1, 1);
  // A smile and long feelers instead of eyes
  pen.arc(line, 0.035, 0.42, 0, 0.09, 0.3, 1.9);
  for (const k of [-1, 1]) pen.curve(lerpColor(color, look.pale, 0.3), 0.03, [[0.46, 0.06 * k], [0.6, 0.16 * k], [0.76, 0.12 * k]]);
}

function lantern(pen: Pen, light: string, metal: string, x: number, y: number, size: number) {
  halo(pen, light, x, y - size * 0.6, size * 4.4, 0.08, 3);
  pen.arc(metal, size * 0.1, x, y - size * 1.24, size * 0.22, Math.PI, TAU);
  pen.poly(metal, [[x - size * 0.36, y - size * 1], [x, y - size * 1.3], [x + size * 0.36, y - size * 1]]);
  pen.box(light, x - size * 0.27, y - size * 1, size * 0.54, size * 0.84, size * 0.06);
  pen.line(metal, size * 0.08, [x, y - size], [x, y - size * 0.2]);
  pen.box(metal, x - size * 0.36, y - size * 0.18, size * 0.72, size * 0.18, size * 0.04);
}

interface Pipe {
  x: number;
  long: number;
  w: number;
}
/** Long pipes are wide. The row is centred on x = 0. */
const rowOf = (lengths: readonly number[]): Pipe[] => {
  const widths = lengths.map((long) => 0.062 + long * 0.17);
  let x = -widths.reduce((sum, w) => sum + w, 0) / 2;
  return lengths.map((long, i) => {
    x += widths[i];
    return { x: x - widths[i] / 2, long, w: widths[i] };
  });
};
const FRONTS = [
  [0.44, 0.94, 0.72, 0.52, 0.38, 0.29, 0.24, 0.2, 0.24, 0.29, 0.38, 0.52, 0.72, 0.94, 0.44],
  [0.6, 0.78, 1, 0.74, 0.5, 0.34, 0.25, 0.21, 0.27, 0.36, 0.3, 0.42, 0.62, 0.8, 0.5],
  [1, 0.86, 0.72, 0.6, 0.5, 0.41, 0.34, 0.28, 0.23, 0.2, 0.24, 0.36, 0.56, 0.84],
].map(rowOf);
const PLAYING: readonly Pose[] = [
  { ...STANCES.sit, neck: [0.02, -0.34], hands: [[0.3, -0.34], [0.36, -0.22]], arms: [1, 1], mood: 'laugh' },
  { ...STANCES.sit, neck: [-0.04, -0.34], hands: [[0.2, -0.56], [0.34, -0.23]], arms: [-1, 1], nod: -0.2, mood: 'shut' },
];

// scheme-mode: semantic
export const stalactiteOrganCave: PatternGenerator = {
  name: 'stalactite-organ-cave',
  displayName: 'Stalactite Organ Cave',
  description:
    'Dripstone has grown into the pipes of an organ. A badger plays, bats pull the stops, a drop keeps the beat, two stones have met in a pause, animals listen by lantern light and pale blind fish hear it in the still lake.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const caveSize = getParam(options, paramDefs, 'caveSize');
    const dripping = getParam(options, paramDefs, 'dripstone');
    const concert = getParam(options, paramDefs, 'concert');
    const { pen, look, colors, halfX, halfY } = openStage(ctx, options, getParam(options, paramDefs, 'granularity'), 0.5 * caveSize, 120, 0.012);
    const { bg, ink, pale, single } = look;
    const [slideX, slideY, firstHue, firstFront, warmRoll] = rolls(forkRand(rand), 5);
    const hallAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);

    const line = ink;
    const [wide, high] = [2.36, 1.74];
    const [offX, offY] = [(slideX - 0.5) * wide, 0.55 + (slideY - 0.5) * 0.3];
    const gold = single ? lerpColor(ink, pale, 0.86) : lerpColor(near(look, 46, 0.84), pale, 0.25);
    const metal = single ? lerpColor(ink, pale, 0.4) : near(look, 36, 0.4);
    const reach = halfX + 0.1;

    for (let row = Math.floor((-halfY - offY) / high); row <= Math.ceil((halfY - offY) / high) + 1; row++) {
      const floor = offY + row * high;
      const top = floor - 1.36;
      if (top - 0.2 > halfY || floor + 0.5 < -halfY) continue;
      const shift = offX + wrap(row, 2) * wide * 0.5;
      const cool = single ? ink : lerpColor(near(look, 235, 0.2), toned(look, colors[wrap(row + Math.floor(firstHue * 7), colors.length)], 0.2), 0.4);
      const air = lerpColor(toned(look, cool, single ? 0.1 : 0.16), bg, look.night ? 0.2 : 0);
      const haze = (level: number) => lerpColor(air, single ? pale : toned(look, cool, 0.6), level);
      const warm = single ? pale : near(look, [22, 34, 12][Math.floor(warmRoll * 3)], 0.5);
      const other = colors[wrap(row * 2 + Math.floor(firstHue * 5), colors.length)];
      const tones = (single ? [0.24, 0.4, 0.54, 0.7] : [0.26, 0.46, 0.58, 0.76]).map((level, k) => toned(look, k === 2 ? lerpColor(warm, other, 0.4) : warm, level));
      const stone: Stone = { pen, look, line, tones, wet: lerpColor(tones[3], pale, 0.7), deepest: lerpColor(tones[0], ink, 0.66) };
      const shine = single ? lerpColor(ink, pale, 0.62) : lerpColor(toned(look, cool, 0.62), gold, 0.3);
      const console = single ? lerpColor(ink, pale, 0.34) : toned(look, distinct(warm, [other, ...colors], 120), 0.42);
      const water = single ? lerpColor(ink, pale, 0.3) : lerpColor(near(look, 200, 0.34), air, 0.3);

      // The hall goes back in two steps
      pen.flat(air, -reach, top, reach * 2, high + 0.2);
      for (const [k, level] of [0.1, 0.2].entries()) pen.form(haze(level), (c) => {
        const pitch = 0.4 - k * 0.12;
        c.moveTo(-reach, top);
        for (let i = Math.floor((-reach - shift) / pitch) - 1; i * pitch + shift < reach + pitch; i++) {
          const [long, up] = rolls(hallAt(row, i, 20 + k), 2);
          const x = shift + i * pitch;
          c.lineTo(x, top + 0.1);
          c.quadraticCurveTo(x + pitch * 0.4, top + 0.2, x + pitch * 0.5, top + 0.34 + long * (0.5 - k * 0.16));
          c.quadraticCurveTo(x + pitch * 0.6, top + 0.2, x + pitch, top + 0.1);
          if (k && up < 0.5) c.lineTo(x + pitch, top + 0.1);
        }
        c.lineTo(reach, top);
        for (let i = Math.ceil((reach - shift) / pitch) + 1; i * pitch + shift > -reach - pitch; i--) {
          const [, up] = rolls(hallAt(row, i, 20 + k), 2);
          const x = shift + i * pitch;
          c.moveTo(x, floor + 0.1);
          c.quadraticCurveTo(x - pitch * 0.4, floor - 0.1, x - pitch * 0.5, floor - 0.2 - up * (0.4 - k * 0.16));
          c.quadraticCurveTo(x - pitch * 0.6, floor - 0.1, x - pitch, floor + 0.1);
        }
      }, 0);

      const [from, to] = [Math.floor((-halfX - shift) / wide - 0.5), Math.ceil((halfX - shift) / wide + 0.5)];
      // Calm light behind every organ
      for (let col = from; col <= to; col++) for (const k of [1, 0.74, 0.5]) pen.disc(withAlpha(shine, 0.2), shift + col * wide, floor - 0.42, 0.92 * k, 0.72 * k);

      // The bank by the lake
      const bank = (dy: number, color: string) => pen.form(color, (c) => {
        c.moveTo(-reach, floor + 0.12);
        for (let x = Math.floor((-reach - shift) / 0.12) * 0.12 + shift; x < reach + 0.12; x += 0.12) c.lineTo(x, floor + dy + Math.sin((x - shift) * 5.3) * 0.012);
        c.lineTo(reach, floor + 0.12);
      }, 0.011, line);
      bank(-0.03, tones[2]);
      bank(0.03, tones[0]);

      // The still lake shows it all once more
      pen.flat(water, -reach, floor + 0.09, reach * 2, 0.34);
      for (let col = from; col <= to; col++) {
        const front = FRONTS[wrap(col + row + Math.floor(firstFront * 3), 3)];
        const mirror = wrap(col, 2) === 1 ? -1 : 1;
        for (const [i, { x: dx, long, w }] of front.entries()) {
          const x = shift + col * wide + mirror * dx;
          pen.facet(lerpColor(water, tones[i % 2 ? 2 : 3], 0.4), [x - w * 0.42, floor + 0.44], [x + w * 0.42, floor + 0.44], [x, floor + 0.42 - long * 0.27]);
        }
        pen.disc(withAlpha(shine, 0.3), shift + col * wide, floor + 0.2, 0.7, 0.09);
      }
      for (let i = Math.floor((-halfX - shift) / 0.37) - 1; i * 0.37 + shift < reach; i++) {
        const [a, b, w] = rolls(hallAt(row, i, 30), 3);
        const [x, y] = [shift + (i + a) * 0.37, floor + 0.14 + b * 0.22];
        pen.line(lerpColor(water, pale, 0.42), 0.011, [x, y], [x + 0.08 + w * 0.16, y]);
      }

      // Stones on the ground of the next hall's roof
      const roof = floor + 0.42;
      pen.form(tones[1], (c) => {
        c.moveTo(-reach, roof + 0.2);
        for (let i = Math.floor((-reach - shift) / 0.3) - 1; i * 0.3 + shift < reach + 0.3; i++) c.quadraticCurveTo(shift + (i + 0.5) * 0.3, roof - 0.055, shift + (i + 1) * 0.3, roof);
        c.lineTo(reach, roof + 0.2);
      }, 0.011, line);

      // The roof with its bands
      const ceiling = (dy: number, color: string, swing: number, rim: number) => pen.form(color, (c) => {
        c.moveTo(-reach, top - 0.01);
        for (let i = Math.floor((-reach - shift) / 0.27) - 1; i * 0.27 + shift < reach + 0.27; i++) {
          const x = shift + i * 0.27;
          c.quadraticCurveTo(x + 0.135, top + dy + swing, x + 0.27, top + dy + Math.sin(i * 1.9) * 0.014);
        }
        c.lineTo(reach, top - 0.01);
      }, rim, line);
      ceiling(0.17, tones[0], 0.07, 0.011);

      for (let col = from; col <= to; col++) {
        const own = rolls(hallAt(row, col), 14);
        const middle = shift + col * wide;
        const flip = wrap(col, 2) === 1;
        const mirror = flip ? -1 : 1;
        const front = FRONTS[wrap(col + row + Math.floor(firstFront * 3), 3)];
        const hue = Math.floor(own[0] * 7);
        // The pillar between two halls
        pillar(stone, middle + wide / 2, top + 0.1, floor + 0.02, 0.24 + own[1] * 0.06, hue);
        if (dripping > 0.45) dripstone(stone, middle + wide / 2 - 0.2, top + 0.12, 0.2 + own[2] * 0.3, 0.09, 1, hue + 3, false);
        if (dripping > 0.3) dripstone(stone, middle + wide / 2 + 0.21, top + 0.12, 0.24 + own[3] * 0.34, 0.1, 1, hue + 1, false);
        // Pipes that grow up beside the player
        for (const [k, tall] of [0.2, 0.3, 0.42, 0.34].entries()) {
          if (k / 4 > dripping + 0.05) continue;
          dripstone(stone, middle - mirror * (0.86 - k * 0.115), floor + 0.02, tall * (0.75 + dripping * 0.4), 0.115, -1, hue + k, true);
          dripstone(stone, middle + mirror * (0.97 - k * 0.1), floor + 0.02, tall * (0.4 + dripping * 0.4), 0.1, -1, hue + k + 2, k > 1);
        }
        // The front of the organ hangs from the roof
        const order = front.map((_, i) => i).sort((a, b) => (a % 2) - (b % 2) || a - b);
        const stretch = 0.72 + dripping * 0.32;
        for (const i of order.reverse()) dripstone(stone, middle + mirror * front[i].x, top + 0.12, front[i].long * stretch, front[i].w, 1, hue + i * 3, true);
        // Drops
        for (const i of [1, 4, 9]) {
          const [x, y] = [middle + mirror * front[i].x, top + 0.14 + front[i].long * stretch];
          const drop = lerpColor(pale, near(look, 200, 0.7), single ? 0 : 0.35);
          const fall = i === 1 ? 0.1 : 0.05;
          pen.form(drop, (c) => {
            c.moveTo(x, y + fall - 0.04);
            c.quadraticCurveTo(x + 0.035, y + fall + 0.02, x, y + fall + 0.032);
            c.quadraticCurveTo(x - 0.035, y + fall + 0.02, x, y + fall - 0.04);
          }, 0.008);
        }

        pen.at(middle, floor, 1, (hall) => {
          const inside: Stone = { ...stone, pen: hall };
          const dress = (k: number) => {
            const wear = wearOf(look, guestAt(row, col, k), haze(0.2), colors.map((color) => toned(look, color, single ? 0.62 : 0.56)));
            return { ...wear, sleeve: 0.95 };
          };
          const there = (k: number) => own[k] < concert;
          if (wrap(col + row + Math.floor(warmRoll * 97), 2) === 0) {
            hall.at(0.02, 0.02, 1.24, (play) => {
              // Console with two rows of keys and stops
              play.form(console, (c) => {
                c.moveTo(0.06, 0.01);
                c.lineTo(0.08, -0.22);
                c.quadraticCurveTo(0.1, -0.27, 0.2, -0.26);
                c.lineTo(0.21, -0.38);
                c.quadraticCurveTo(0.3, -0.5, 0.5, -0.46);
                c.quadraticCurveTo(0.58, -0.3, 0.55, 0.01);
                c.closePath();
              }, 0.014, line);
              for (const [x, y, w] of [[0.05, -0.27, 0.22], [0.13, -0.345, 0.18]]) {
                play.box(lerpColor(console, ink, 0.35), x - 0.015, y + 0.02, w + 0.03, 0.04, 0.01, 0.009);
                play.box(pale, x, y, w, 0.034, 0.008, 0.009);
                for (let k = 1; k < 6; k++) play.line(ink, 0.007, [x + (k * w) / 6, y + 0.002], [x + (k * w) / 6, y + 0.03]);
              }
              for (const [x, y] of [[0.36, -0.39], [0.43, -0.37], [0.37, -0.32], [0.44, -0.3]]) play.ball(gold, x, y, 0.018, 0.018, 0, 0.008);
              for (const y of [-0.2, -0.13, -0.06]) play.line(lerpColor(console, ink, 0.4), 0.01, [0.13, y], [0.5, y + 0.008]);
              // The badger
              play.ball(tones[2], -0.1, -0.04, 0.12, 0.07);
              play.box(tones[3], -0.2, -0.15, 0.2, 0.05, 0.02);
              const tail = dress(0);
              play.at(-0.1, -0.15, 0.52, (p) => drawBeast(p, 'badger', { ...tail, top: distinct(haze(0.2), [toned(look, tail.top, 0.44), tail.top], 60), low: ink, legs: 'trousers', cloth: 0 }, pick(PLAYING, own[4]), {
                back: (q) => q.blob(toned(look, tail.top, 0.44), [[-0.02, 0.26], [-0.1, 0.34], [-0.17, 0.62], [-0.08, 0.6], [0.02, 0.4]]),
                chest: (q) => q.poly(pale, [[0, 0.05], [0.07, 0.02], [0.07, 0.1], [0, 0.06], [-0.05, 0.1], [-0.05, 0.02]], 0.02),
              }), 0, false, 0.036);
            });
  
            // Bats pull the stops
            if (there(5)) hall.at(0.66, -1.02, 0.29, (p) => {
              drawBat(p, true, 'laugh', 0.4, [-0.46, 1.02]);
              p.line(gold, 0.04, [-0.46, 1.02], [-0.52, 1.66]);
              p.ball(gold, -0.46, 1.02, 0.075, 0.075, 0, 0.04);
            }, 0, false, 0.05);
            if (there(6)) hall.at(-0.52, -0.62 - own[7] * 0.1, 0.24, (p) => drawBat(p, false, 'smile', 0.6), (own[7] - 0.5) * 0.4, false, 0.05);
            // The mole holds the notes, made of waves only
            if (there(8)) {
              hall.at(0.86, 0.02, 0.48, (p) => drawBeast(p, 'mole', dress(1), { ...STANCES.hold, face: -1, hands: [[-0.2, -0.56], [-0.26, -0.5]], mood: 'open' }, {
                held: [null, (q) => {
                  q.poly(pale, [[-0.2, -0.2], [0.03, -0.14], [0.05, 0.1], [-0.18, 0.05]]);
                  for (const y of [-0.1, -0.03]) q.curve(line, 0.02, [[-0.15, y], [-0.08, y - 0.02], [-0.03, y + 0.05]]);
                }],
              }), 0, false, 0.045);
            }
          } else {
            // Stones of all sizes ring under two mallets
            for (const [k, tall] of [0.5, 0.43, 0.36, 0.3, 0.25, 0.21].entries()) dripstone(inside, 0.62 - k * 0.118, 0.05, tall, 0.125, -1, hue + k * 2, false);
            const bells = dress(0);
            hall.at(-0.12, 0.04, 0.66, (p) => drawBeast(p, 'fox', { ...bells, legs: 'trousers' }, {
              ...STANCES.hold,
              hands: own[4] < 0.5 ? [[0.3, -0.84], [0.32, -0.56]] : [[0.3, -0.56], [0.32, -0.86]],
              arms: [-1, -1],
              mood: 'laugh',
            }, {
              held: [0, 1].map((k) => (q: Pen) => {
                const up = (k === 0) === own[4] < 0.5;
                const end: Dot = up ? [0.13, -0.16] : [0.17, 0.04];
                q.line(metal, 0.024, [0, 0], end);
                q.ball(gold, end[0], end[1], 0.044, 0.044, 0, 0.02);
              }) as [(q: Pen) => void, (q: Pen) => void],
              back: (q) => q.limb(coatOf(look, 'fox').base, [[0, 0.32], [-0.18, 0.5], [-0.34, 0.42], [-0.42, 0.24]], [0.04, 0.07, 0.08, 0.02]),
            }), 0, false, 0.036);
            // A choir hangs from the roof
            for (const [k, x] of [0.1, 0.36, 0.62].entries()) if (there(5 + k)) hall.at(x, -1.12 + Math.abs(k - 1) * 0.06, 0.27, (p) => drawBat(p, true, k === 1 ? 'open' : 'laugh', k - 1), 0, false, 0.05);
            if (there(8)) hall.at(0.92, 0.03, 0.36, (p) => sittingBeast(p, 'bear', 'open', -0.7), 0, false, 0.05);
          }
          // Listeners on the bank
          const seats: readonly [BeastKind, number, number][] = [['hedgehog', -0.42, 0.33], ['mouse', -0.64, 0.27], ['frog', 1.06, 0.25], ['fox', -0.88, 0.42]];
          for (const [k, [kind, x, size]] of seats.entries()) {
            if (!there(9 + k)) continue;
            const kindOf = own[13] < 0.4 && k === 3 ? 'rabbit' : own[13] > 0.7 && k === 2 ? 'cat' : kind;
            hall.at(x, 0.035, size, (p) => sittingBeast(p, kindOf, (own[k] * 9) % 1 < 0.4 ? 'shut' : 'smile', x < 0 ? 0.6 : -0.6, (q) => {
              const scarf = dress(2 + k).top;
              q.blob(scarf, [[-0.2, -0.52], [0.02, -0.46], [0.22, -0.52], [0.2, -0.42], [0.02, -0.36], [-0.2, -0.42]]);
            }), 0, false, 0.05);
          }
          lantern(hall, gold, metal, -0.26, 0.03, 0.1);
          lantern(hall, gold, metal, 0.68, 0.06, 0.1);
          // The drop that has kept the beat for a thousand years
          const [bx, by] = [-1.05, 0.05];
          inside.pen.ball(tones[3], bx, by, 0.1, 0.035);
          inside.pen.disc(lerpColor(water, pale, 0.4), bx, by - 0.008, 0.075, 0.02);
          for (const y of [-0.1, -0.52, -0.66]) hall.form(pale, (c) => {
            c.moveTo(bx, by + y - 0.05);
            c.quadraticCurveTo(bx + 0.036, by + y + 0.015, bx, by + y + 0.028);
            c.quadraticCurveTo(bx - 0.036, by + y + 0.015, bx, by + y - 0.05);
          }, 0.008);
        }, 0, flip);

        // Blind fish
        for (const [k, x] of [-0.62, 0.1, 0.74].entries()) {
          const [a, b] = rolls(hallAt(row, col, 40 + k), 2);
          pen.at(middle + x + (a - 0.5) * 0.3, floor + 0.23 + b * 0.08, 0.17, (p) => blindFish(p, look, lerpColor(pale, near(look, 350, 0.7), single ? 0.04 : 0.3), line), -0.3 + b * 0.2, a < 0.5, 0.07);
        }
      }
      // The bands of the roof hide where the pipes begin
      ceiling(0.06, tones[2], 0.05, 0.008);
      ceiling(0.0, tones[3], 0.04, 0.008);
    }
    ctx.restore();
  },
};
