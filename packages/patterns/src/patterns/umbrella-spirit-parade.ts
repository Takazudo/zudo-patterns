import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'spiritSize', label: 'Spirit Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'parade', label: 'Parade (gaps to crowd)', min: 0.6, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'nightStreet', label: 'Night Street (bare to lively)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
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

const POSES = {
  bow: { hip: [-0.04, -0.46], neck: [0.16, -0.72], hands: [[0.34, -0.62], [0.3, -0.5]], feet: [[-0.1, 0], [0.1, 0]], arms: [1, 1], mood: 'laugh' },
  greet: { hip: [0, -0.46], neck: [-0.05, -0.77], hands: [[-0.26, -0.56], [0.22, -1.0]], feet: [[-0.16, 0], [0.12, 0]], arms: [1, -1], nod: -0.12, mood: 'laugh' },
  peep: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.08, -0.96], [0.12, -0.94]], feet: [[-0.07, 0], [0.07, 0]], mood: 'open' },
} satisfies Record<string, Pose>;

/** The colours of one spirit */
interface Tones {
  main: string;
  second: string;
  trim: string;
  skin: string;
  iris: string;
  tongue: string;
  wood: string;
  weave: Weave;
  /** 0 to 1, where it is in its step */
  step: number;
  roll: number;
}
type Spirit = (p: Pen, t: Tones) => void;

function eye(p: Pen, { iris }: Tones, x: number, y: number, r: number, turn = 0.25, lid = 0.25) {
  const { look } = p;
  p.ball(lerpColor(look.pale, '#ffffff', 0.4), x, y, r, r * 1.05);
  p.disc(iris, x + r * turn, y + r * 0.1, r * 0.62);
  p.disc(look.ink, x + r * turn, y + r * 0.1, r * 0.36);
  p.disc('#ffffff', x + r * (turn - 0.18), y - r * 0.14, r * 0.15);
  if (lid > 0) p.stroke(look.ink, 0.022, (c) => c.arc(x, y, r * 1.03, Math.PI + lid, TAU - lid));
}
function mouth(p: Pen, { tongue }: Tones, x: number, y: number, w: number, long = 0) {
  const { look } = p;
  p.form(look.ink, (c) => {
    c.moveTo(x - w, y);
    c.quadraticCurveTo(x, y + w * 0.25, x + w, y);
    c.quadraticCurveTo(x + w * 0.7, y + w * 0.95, x, y + w);
    c.quadraticCurveTo(x - w * 0.7, y + w * 0.95, x - w, y);
  }, 0);
  if (long > 0) {
    p.limb(tongue, [[x + w * 0.1, y + w * 0.6], [x + w * 0.25, y + w * 0.7 + long * 0.55], [x + w * 0.1 + long * 0.3, y + w * 0.7 + long]], [w * 0.36, w * 0.42, w * 0.34], 0.018);
    p.line(deep(look, tongue, 0.3), 0.012, [x + w * 0.12, y + w * 0.7], [x + w * 0.25, y + w * 0.6 + long * 0.55]);
  } else p.disc(tongue, x, y + w * 0.74, w * 0.44, w * 0.2);
}
/** Bare legs in wooden sandals */
function legs(p: Pen, { skin, wood, step }: Tones, x: number, top: number, wide = 0.13) {
  const s = Math.sin(step * TAU) * 0.1;
  for (const side of [-1, 1]) {
    const fx = x + side * wide + s * side;
    const lift = side * s > 0.04 ? 0.06 : 0;
    p.limb(skin, [[x + side * wide * 0.8, top], [x + side * wide + s * side * 0.8, (top - 0.05) / 2 - lift], [fx, -0.09 - lift]], [0.045, 0.036, 0.03]);
    p.limb(skin, [[fx - 0.01, -0.08 - lift], [fx + 0.09, -0.075 - lift]], [0.032, 0.026]);
    p.box(wood, fx - 0.07, -0.055 - lift, 0.22, 0.028, 0.01, 0.014);
    for (const k of [-0.03, 0.08]) p.box(wood, fx + k, -0.03 - lift, 0.03, 0.035, 0, 0.012);
  }
}
function arms(p: Pen, { skin }: Tones, left: readonly Dot[], right: readonly Dot[]) {
  for (const arm of [left, right]) {
    p.limb(skin, arm, [0.032, 0.028, 0.024]);
    p.ball(skin, ...arm[arm.length - 1], 0.04);
  }
}

/** Things that got up at night, about one unit tall, on the way to the right */
const SPIRITS: Record<string, Spirit> = {
  umbrella(p, t) {
    const hop = 0.05 + Math.abs(Math.sin(t.step * TAU)) * 0.1;
    p.limb(t.skin, [[0, -0.36 - hop], [-0.03, -0.2 - hop], [0.0, -0.06 - hop]], [0.055, 0.042, 0.034]);
    p.limb(t.skin, [[-0.01, -0.05 - hop], [0.11, -0.045 - hop]], [0.036, 0.03]);
    p.box(t.wood, -0.08, -0.03 - hop, 0.24, 0.03, 0.01, 0.014);
    for (const k of [-0.03, 0.09]) p.box(t.wood, k, -0.002 - hop, 0.032, 0.035, 0, 0.012);
    const [top, low] = [-1.08 - hop, -0.34 - hop];
    const cover = (c: Ctx) => {
      c.moveTo(0, top);
      c.quadraticCurveTo(0.17, top + 0.3, 0.31, low);
      for (let k = 0; k < 5; k++) c.quadraticCurveTo(0.31 - (k + 0.5) * 0.124, low - 0.05, 0.31 - (k + 1) * 0.124, low);
      c.quadraticCurveTo(-0.17, top + 0.3, 0, top);
    };
    p.form(t.main, cover);
    p.clip(cover, () => {
      const kind = Math.floor(t.roll * 6);
      if (kind === 0) for (const k of [-1.5, 0.5]) p.facet(t.second, [0, top], [k * 0.124, low + 0.02], [(k + 1) * 0.124, low + 0.02]);
      else if (kind === 1) p.stroke(t.second, 0.11, (c) => c.ellipse(0, low - 0.32, 0.4, 0.13, 0, 0, Math.PI));
      else if (kind === 2) for (const k of [0, 1]) p.stroke(t.second, 0.06, (c) => c.ellipse(0, low - 0.12 - k * 0.42, 0.4, 0.09, 0, 0, Math.PI));
      else weave(p, (['dots', 'waves', 'flowers'] as const)[kind - 3], t.second, t.trim, [-0.35, top, 0.35, low + 0.02], 0.15);
      for (const k of [-1.5, -0.5, 0.5, 1.5]) p.stroke(deep(p.look, t.main, 0.4), 0.012, (c) => {
        c.moveTo(0, top);
        c.quadraticCurveTo(k * 0.09, top + 0.32, k * 0.124, low);
      });
    });
    p.limb(t.wood, [[0, top + 0.03], [0, top - 0.06]], [0.03, 0.022]);
    eye(p, t, 0.05, low - 0.33, 0.115);
    mouth(p, t, 0.06, low - 0.16, 0.085, 0.16);
    arms(p, t, [[-0.2, low - 0.12], [-0.34, low - 0.16], [-0.4, low - 0.3]], [[0.2, low - 0.12], [0.34, low - 0.1], [0.44, low - 0.2]]);
  },
  teapot(p, t) {
    legs(p, t, 0, -0.26, 0.13);
    p.limb(t.second, [[-0.32, -0.34], [-0.48, -0.36], [-0.52, -0.52], [-0.44, -0.6]], [0.05, 0.075, 0.075, 0.03]);
    p.line(t.trim, 0.04, [-0.55, -0.44], [-0.44, -0.42]);
    p.stroke(t.wood, 0.045, (c) => c.arc(0, -0.6, 0.27, Math.PI + 0.25, TAU - 0.25));
    p.limb(t.main, [[0.24, -0.4], [0.38, -0.48], [0.42, -0.6]], [0.08, 0.05, 0.035]);
    const pot = (c: Ctx) => traceSmooth(c, [[-0.34, -0.4], [-0.24, -0.6], [0, -0.66], [0.24, -0.6], [0.34, -0.4], [0.2, -0.2], [-0.2, -0.2]]);
    p.form(t.main, pot);
    p.clip(pot, () => weave(p, 'dots', deep(p.look, t.main, 0.22), t.second, [-0.36, -0.68, 0.36, -0.18], 0.075));
    p.ball(t.second, 0, -0.65, 0.17, 0.045);
    p.ball(t.trim, 0, -0.71, 0.04);
    for (const s of [-1, 1]) eye(p, t, 0.05 + s * 0.095, -0.47, 0.075);
    mouth(p, t, 0.06, -0.35, 0.07);
    for (const k of [0, 1]) p.curve(p.look.pale, 0.024, [[0.44 + k * 0.05, -0.68], [0.4 + k * 0.06, -0.78], [0.48 + k * 0.05, -0.86], [0.44 + k * 0.05, -0.95]]);
  },
  sandal(p, t) {
    // It leads and has a small flag
    legs(p, t, 0, -0.24, 0.1);
    p.limb(t.wood, [[0.38, -0.3], [0.42, -1.0]], [0.016, 0.016]);
    p.poly(t.trim, [[0.42, -1.0], [0.16, -0.94], [0.21, -0.86], [0.13, -0.78], [0.41, -0.78]]);
    const sole = (c: Ctx) => traceSmooth(c, [[-0.17, -0.3], [-0.2, -0.56], [-0.18, -0.84], [0, -0.94], [0.18, -0.84], [0.2, -0.56], [0.17, -0.3], [0, -0.21]]);
    p.form(near(p.look, 44, 0.72), sole);
    p.clip(sole, () => weave(p, 'bands', deep(p.look, near(p.look, 44, 0.72), 0.16), near(p.look, 44, 0.72), [-0.2, -0.95, 0.2, -0.2], 0.05));
    for (const s of [-1, 1]) p.curve(t.main, 0.055, [[s * 0.17, -0.42], [s * 0.12, -0.66], [0, -0.8]]);
    eye(p, t, 0.02, -0.52, 0.1);
    mouth(p, t, 0.03, -0.36, 0.065);
    arms(p, t, [[-0.17, -0.42], [-0.3, -0.36], [-0.3, -0.24]], [[0.17, -0.42], [0.28, -0.4], [0.385, -0.46]]);
  },
  lantern(p, t) {
    const glow = near(p.look, 38, 0.86);
    const up = 0.1 + Math.sin(t.step * TAU) * 0.04;
    p.disc(withAlpha(glow, 0.2), 0, -0.58 - up, 0.48, 0.5);
    p.stroke(t.wood, 0.03, (c) => c.arc(0, -0.96 - up, 0.09, Math.PI, TAU));
    const paper = (c: Ctx) => traceSmooth(c, [[-0.2, -0.9 - up], [-0.3, -0.72 - up], [-0.3, -0.42 - up], [-0.2, -0.24 - up], [0.2, -0.24 - up], [0.3, -0.42 - up], [0.3, -0.72 - up], [0.2, -0.9 - up]]);
    p.form(t.roll < 0.5 ? glow : t.main, paper);
    p.clip(paper, () => {
      for (let k = 0; k < 7; k++) p.stroke(withAlpha(deep(p.look, t.roll < 0.5 ? glow : t.main, 0.4), 0.6), 0.013, (c) => c.ellipse(0, -0.9 - up + k * 0.1, 0.34, 0.045, 0, 0, Math.PI));
      // Torn where the mouth is
      p.facet(p.look.ink, [-0.35, -0.4 - up], [-0.2, -0.44 - up], [-0.1, -0.38 - up], [0.02, -0.44 - up], [0.12, -0.38 - up], [0.22, -0.44 - up], [0.35, -0.4 - up], [0.35, -0.32 - up], [0.2, -0.28 - up], [0.06, -0.33 - up], [-0.08, -0.28 - up], [-0.22, -0.33 - up], [-0.35, -0.3 - up]);
    });
    p.limb(t.tongue, [[0.02, -0.36 - up], [0.1, -0.2 - up], [0.2, -0.08 - up], [0.32, -0.1 - up]], [0.06, 0.07, 0.065, 0.045]);
    p.box(t.wood, -0.17, -0.97 - up, 0.34, 0.075, 0.015);
    p.box(t.wood, -0.17, -0.25 - up, 0.34, 0.06, 0.015);
    for (const s of [-1, 1]) eye(p, t, 0.04 + s * 0.11, -0.62 - up, 0.085);
  },
  cat(p, t) {
    // Two tails; it counts the others
    for (const s of [-1, 1]) p.limb(t.main, [[-0.16, -0.12], [-0.34, -0.18 - (s + 1) * 0.06], [-0.38 - s * 0.05, -0.42], [-0.28 - s * 0.14, -0.62]], [0.045, 0.045, 0.04, 0.032]);
    p.blob(t.main, [[-0.2, 0], [-0.21, -0.24], [-0.12, -0.46], [0.12, -0.46], [0.2, -0.24], [0.19, 0]]);
    p.blob(lerpColor(t.main, p.look.pale, 0.7), [[-0.08, -0.02], [-0.09, -0.22], [0.03, -0.36], [0.13, -0.22], [0.12, -0.02]], 0);
    for (const x of [-0.08, 0.11]) p.ball(t.main, x, -0.02, 0.075, 0.04);
    p.line(t.trim, 0.05, [-0.13, -0.46], [0.14, -0.46]);
    p.ball(near(p.look, 46, 0.72), 0.02, -0.42, 0.04);
    for (const s of [-1, 1]) p.poly(t.main, [[s * 0.06, -0.78], [s * 0.2, -0.92], [s * 0.21, -0.64]]);
    p.ball(t.main, 0, -0.62, 0.225, 0.185);
    p.line(p.look.pale, 0.05, [-0.19, -0.71], [0.0, -0.76], [0.19, -0.71]);
    for (const s of [-1, 1]) {
      eye(p, t, 0.02 + s * 0.09, -0.62, 0.06, 0.25, 0.1);
      for (const k of [0, 1]) p.line(distinct(t.main, [p.look.ink, p.look.pale], 80), 0.01, [0.02 + s * 0.14, -0.55 + k * 0.025], [0.02 + s * 0.29, -0.57 + k * 0.05]);
    }
    p.disc(t.tongue, 0.02, -0.565, 0.024, 0.017);
    p.arc(distinct(t.main, [p.look.ink, p.look.pale], 80), 0.014, 0.02, -0.555, 0.045, 0.5, 2.6);
    p.limb(t.main, [[0.14, -0.36], [0.3, -0.36], [0.38, -0.5]], [0.045, 0.04, 0.036]);
    p.limb(t.main, [[-0.12, -0.36], [-0.02, -0.28], [0.06, -0.3]], [0.045, 0.04, 0.036]);
  },
  drum(p, t) {
    legs(p, t, 0, -0.24, 0.14);
    const body = (c: Ctx) => c.roundRect(-0.27, -0.74, 0.54, 0.5, 0.1);
    p.form(t.main, body);
    p.ball(near(p.look, 42, 0.88), 0, -0.72, 0.29, 0.085);
    for (let k = 0; k < 7; k++) p.disc(p.look.ink, ...[-0.24 + k * 0.08, -0.62 + Math.sin((k / 6) * Math.PI) * 0.045] as Dot, 0.014);
    for (const s of [-1, 1]) eye(p, t, 0.03 + s * 0.1, -0.49, 0.08);
    mouth(p, t, 0.04, -0.37, 0.08);
    arms(p, t, [[-0.26, -0.46], [-0.38, -0.56], [-0.3, -0.78]], [[0.26, -0.46], [0.4, -0.56], [0.34, -0.84]]);
    p.limb(t.wood, [[-0.34, -0.72], [-0.12, -0.9]], [0.018, 0.028]);
    p.limb(t.wood, [[0.38, -0.78], [0.14, -0.94]], [0.018, 0.028]);
  },
  mirror(p, t) {
    legs(p, t, 0, -0.26, 0.09);
    p.box(t.wood, -0.05, -0.44, 0.1, 0.2, 0.02);
    p.ball(t.main, 0, -0.68, 0.29);
    p.ball(lerpColor(near(p.look, 205, 0.86), p.look.pale, 0.4), 0, -0.68, 0.23);
    p.curve('#ffffff', 0.03, [[-0.17, -0.72], [-0.12, -0.82], [-0.03, -0.87]]);
    p.disc(lerpColor(t.tongue, p.look.pale, 0.5), -0.1, -0.6, 0.04, 0.027);
    p.disc(lerpColor(t.tongue, p.look.pale, 0.5), 0.15, -0.6, 0.04, 0.027);
    for (const s of [-1, 1]) p.stroke(p.look.ink, 0.024, (c) => c.arc(0.03 + s * 0.09, -0.68, 0.045, Math.PI + 0.1, TAU - 0.1));
    mouth(p, t, 0.03, -0.6, 0.05);
    arms(p, t, [[-0.05, -0.36], [-0.22, -0.32], [-0.32, -0.42]], [[0.05, -0.36], [0.22, -0.34], [0.36, -0.46]]);
    p.blob(t.trim, [[0, -0.95], [-0.14, -1.05], [-0.16, -0.92], [0, -0.93], [0.16, -0.92], [0.14, -1.05]]);
  },
  broom(p, t) {
    const sway = Math.sin(t.step * TAU) * 0.05;
    p.limb(t.wood, [[0, -0.5], [sway, -1.12]], [0.03, 0.028]);
    const straw = near(p.look, 42, 0.68);
    p.poly(straw, [[-0.1, -0.56], [0.1, -0.56], [0.27, -0.08], [0.18, -0.02], [0.1, -0.08], [0.02, -0.01], [-0.07, -0.08], [-0.16, -0.02], [-0.27, -0.08]]);
    for (const k of [-0.16, -0.08, 0, 0.09, 0.17]) p.line(deep(p.look, straw, 0.35), 0.014, [k * 0.4, -0.5], [k, -0.12]);
    p.line(t.trim, 0.045, [-0.12, -0.5], [0.12, -0.5]);
    p.line(t.trim, 0.04, [-0.14, -0.43], [0.14, -0.43]);
    p.blob(t.main, [[sway - 0.07, -1.0], [sway, -1.15], [sway + 0.08, -1.0], [sway + 0.06, -0.92], [sway - 0.06, -0.92]]);
    p.poly(t.main, [[sway - 0.05, -0.93], [sway - 0.17, -0.9], [sway - 0.13, -0.8]]);
    p.line(t.trim, 0.025, [sway - 0.06, -0.93], [sway + 0.06, -0.93]);
    eye(p, t, 0.02, -0.31, 0.085);
    mouth(p, t, 0.03, -0.19, 0.06);
    arms(p, t, [[-0.09, -0.5], [-0.24, -0.56], [-0.32, -0.46]], [[0.09, -0.5], [0.26, -0.58], [0.34, -0.7]]);
  },
  cloth(p, t) {
    // A bolt of cloth that floats
    const lift = Math.sin(t.step * TAU) * 0.05;
    const path: Dot[] = [[-0.5, -0.3 + lift], [-0.36, -0.52 + lift], [-0.16, -0.42 + lift], [0.0, -0.56 + lift], [0.12, -0.78 + lift], [0.26, -0.84 + lift]];
    p.limb(t.main, path, [0.05, 0.11, 0.13, 0.16, 0.2, 0.18]);
    for (const [k, [x, y]] of path.slice(1, 4).entries()) p.disc(t.second, x, y, 0.05 + k * 0.012);
    for (const s of [-1, 1]) eye(p, t, 0.23 + s * 0.085, -0.84 + lift, 0.07);
    mouth(p, t, 0.24, -0.74 + lift, 0.06);
    arms(p, t, [[0.02, -0.64 + lift], [-0.08, -0.78 + lift], [-0.16, -0.9 + lift]], [[0.28, -0.68 + lift], [0.4, -0.62 + lift], [0.5, -0.7 + lift]]);
  },
  pots(p, t) {
    // Three bowls on top of each other, the lowest one walks
    legs(p, t, 0, -0.2, 0.12);
    const bowl = (y: number, w: number, color: string, mark: string) => {
      const trace = (c: Ctx) => {
        c.moveTo(-w, y - 0.17);
        c.lineTo(w, y - 0.17);
        c.quadraticCurveTo(w * 0.9, y, w * 0.4, y);
        c.lineTo(-w * 0.4, y);
        c.quadraticCurveTo(-w * 0.9, y, -w, y - 0.17);
      };
      p.form(color, trace);
      p.clip(trace, () => p.flat(mark, -w, y - 0.14, w * 2, 0.03));
    };
    bowl(-0.18, 0.3, t.main, t.second);
    bowl(-0.37, 0.27, t.trim, p.look.pale);
    bowl(-0.56, 0.24, t.second, t.main);
    for (const s of [-1, 1]) eye(p, t, 0.03 + s * 0.09, -0.65, 0.068);
    mouth(p, t, 0.02, -0.275, 0.05);
    for (const s of [-1, 1]) p.stroke(p.look.ink, 0.022, (c) => c.arc(0.02 + s * 0.11, -0.455, 0.04, Math.PI + 0.1, TAU - 0.1));
    p.ball(p.look.pale, 0, -0.76, 0.2, 0.09);
    for (const s of [-1, 1]) p.limb(t.wood, [[0.02 + s * 0.05, -0.76], [0.02 + s * 0.16, -1.02]], [0.016, 0.02]);
  },
  chest(p, t) {
    // A chest of drawers, two of them are its mouth
    legs(p, t, 0, -0.16, 0.16);
    p.box(t.wood, -0.27, -0.88, 0.54, 0.74, 0.02);
    p.box(t.main, -0.23, -0.84, 0.46, 0.2, 0.01);
    for (const s of [-1, 1]) eye(p, t, 0.03 + s * 0.1, -0.74, 0.072);
    p.box(p.look.ink, -0.23, -0.6, 0.46, 0.18, 0.01);
    p.box(t.tongue, -0.17, -0.55, 0.4, 0.13, 0.02);
    p.box(t.main, -0.15, -0.5, 0.42, 0.15, 0.01);
    p.box(t.main, -0.23, -0.33, 0.46, 0.15, 0.01);
    for (const [x, y] of [[0.06, -0.42], [0, -0.25]]) p.stroke(t.trim, 0.024, (c) => c.arc(x, y, 0.04, 0, Math.PI));
    arms(p, t, [[-0.27, -0.5], [-0.4, -0.46], [-0.42, -0.6]], [[0.27, -0.5], [0.4, -0.52], [0.46, -0.64]]);
  },
  fan(p, t) {
    legs(p, t, 0, -0.24, 0.08);
    const rib = (k: number, r: number): Dot => polar(r, -Math.PI * (0.14 + k * 0.09), 0, -0.26);
    p.form(t.main, (c) => {
      c.moveTo(0, -0.24);
      for (let k = 0; k <= 8; k++) c.lineTo(...rib(k, 0.6 + (k % 2) * 0.035));
      c.closePath();
    });
    p.clip((c) => {
      c.moveTo(0, -0.24);
      for (let k = 0; k <= 8; k++) c.lineTo(...rib(k, 0.6 + (k % 2) * 0.035));
      c.closePath();
    }, () => {
      p.disc(t.second, 0.18, -0.68, 0.15);
      p.disc(t.trim, -0.24, -0.5, 0.1);
      for (let k = 1; k < 8; k++) p.line(deep(p.look, t.main, 0.3), 0.013, [0, -0.24], rib(k, 0.65));
    });
    p.ball(t.wood, 0, -0.25, 0.045);
    for (const s of [-1, 1]) eye(p, t, 0.03 + s * 0.1, -0.56, 0.08);
    mouth(p, t, 0.03, -0.44, 0.065);
    arms(p, t, [[-0.14, -0.34], [-0.28, -0.24], [-0.38, -0.32]], [[0.14, -0.34], [0.28, -0.24], [0.4, -0.3]]);
  },
  kettle(p, t) {
    // An iron pot that has lost its lid and likes it
    legs(p, t, 0, -0.24, 0.15);
    const iron = lerpColor(p.look.ink, p.look.pale, 0.34);
    p.blob(iron, [[-0.32, -0.44], [-0.22, -0.2], [0.22, -0.2], [0.32, -0.44], [0.26, -0.6], [-0.26, -0.6]]);
    p.box(iron, -0.34, -0.66, 0.68, 0.075, 0.03);
    for (const s of [-1, 1]) p.stroke(iron, 0.04, (c) => c.arc(s * 0.33, -0.48, 0.055, 0, TAU));
    for (const [k, x] of [-0.18, -0.02, 0.15].entries()) p.ball([t.main, t.trim, p.look.pale][k], x, -0.68 - (k % 2) * 0.03, 0.09, 0.065);
    for (const s of [-1, 1]) eye(p, t, 0.03 + s * 0.11, -0.46, 0.082);
    mouth(p, t, 0.04, -0.34, 0.07, 0.08);
    p.at(0.42, -0.86, 1, (q) => {
      q.ball(t.wood, 0, 0, 0.2, 0.05, 0.4);
      q.ball(t.trim, 0.02, -0.05, 0.04);
    });
    arms(p, t, [[-0.3, -0.36], [-0.42, -0.3], [-0.46, -0.44]], [[0.3, -0.36], [0.44, -0.46], [0.44, -0.76]]);
  },
  scroll(p, t) {
    legs(p, t, 0, -0.2, 0.09);
    p.box(lerpColor(p.look.pale, near(p.look, 44, 0.86), 0.3), -0.19, -0.92, 0.38, 0.7, 0);
    // A hill and a sun are painted on it
    p.clip((c) => c.rect(-0.19, -0.92, 0.38, 0.7), () => {
      p.disc(t.trim, 0.08, -0.8, 0.055);
      p.facet(t.main, [-0.2, -0.24], [-0.2, -0.36], [-0.06, -0.44], [0.08, -0.34], [0.2, -0.42], [0.2, -0.24]);
    });
    for (const y of [-0.94, -0.21]) p.limb(t.wood, [[-0.26, y], [0.26, y]], [0.036, 0.036]);
    for (const s of [-1, 1]) eye(p, t, 0.02 + s * 0.085, -0.62, 0.068);
    mouth(p, t, 0.03, -0.51, 0.055);
    arms(p, t, [[-0.19, -0.46], [-0.32, -0.52], [-0.38, -0.66]], [[0.19, -0.46], [0.32, -0.4], [0.42, -0.46]]);
  },
};
const ORDER = ['umbrella', 'teapot', 'lantern', 'umbrella', 'drum', 'cat', 'umbrella', 'chest', 'broom', 'lantern', 'umbrella', 'pots', 'fan', 'cloth', 'umbrella', 'kettle', 'mirror', 'scroll', 'guest'] as const;
const DOWN = 1.24;

// scheme-mode: semantic — a night street toned from the palette's blue, lights and spirits in its bright tones
export const umbrellaSpiritParade: PatternGenerator = {
  name: 'umbrella-spirit-parade',
  displayName: 'Umbrella Spirit Parade',
  description:
    'At night old things go for a walk past wooden houses: paper umbrellas hop on one leg, a teapot has eyes and a tail, a sandal leads with a flag, a lantern sticks out its tongue, a cat with two tails counts them, and a merry man greets each and will forget it by morning.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const spiritSize = getParam(options, paramDefs, 'spiritSize');
    const parade = getParam(options, paramDefs, 'parade');
    const nightStreet = getParam(options, paramDefs, 'nightStreet');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.38, 134);
    const seed = rolls(forkRand(rand), 9);
    const placeAt = forkPlaces(rand);
    const wallAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, brights } = look;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const across = 0.76;
    const [offX, offY] = [(seed[0] - 0.5) * across, 0.56 + (seed[1] - 0.5) * 0.4];
    const paints = single ? [0.62, 0.86, 0.46].map((level) => toned(look, brights[0], level)) : brights.map((color) => toned(look, color, 0.6));
    const softs = single ? [0.95, 0.8].map((level) => toned(look, brights[0], level)) : brights.map((color) => toned(look, color, 0.82));
    const blue = near(look, 225, 0.3);
    const sky = lerpColor(toned(look, blue, 0.24), ink, 0.1);
    const timber = lerpColor(toned(look, single ? brights[0] : near(look, 24, 0.3), 0.24), sky, 0.25);
    const stone = lerpColor(toned(look, blue, 0.4), sky, 0.3);
    const lit = single ? toned(look, brights[0], 0.86) : near(look, 42, 0.8);
    const green = lerpColor(single ? toned(look, brights[0], 0.4) : near(look, 130, 0.44), sky, 0.25);
    const wood = single ? toned(look, brights[0], 0.36) : near(look, 26, 0.42);
    const orderShift = Math.floor(seed[2] * ORDER.length);
    const [order, stride] = [pick([1, 1, 2, 3, 5, 7], seed[3]), pick([5, 7, 8, 11], seed[4])];
    const patterns: readonly Weave[] = ['dots', 'zigzag', 'flowers', 'waves', 'checks', 'diamonds'];
    pen.flat(sky, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);

    for (let row = Math.floor((-halfY - offY) / DOWN) - 1; row <= Math.ceil((halfY - offY) / DOWN) + 1; row++) {
      const y = offY + row * DOWN;
      if (y - DOWN - 0.1 > halfY || y + 0.3 < -halfY) continue;
      const shift = offX + (wrap(row, 2) * across) / 2;
      // ── Sky, moon, houses and bamboo
      pen.flat(sky, -halfX - 1, y - DOWN + 0.14, halfX * 2 + 2, DOWN);
      const house = 1.5;
      const [h0, h1] = [Math.floor((-halfX - shift) / house) - 1, Math.ceil((halfX - shift) / house) + 1];
      for (let i = h0; i <= h1; i++) {
        const own = rolls(wallAt(row, i), 12);
        const x = shift + i * house;
        if (x > halfX + 0.3 || x + house + 0.3 < -halfX) continue;
        const open = own[0] < 0.3;
        if (open) {
          // A gap with moon and bamboo
          if (own[1] < 0.75) {
            pen.disc(withAlpha(lit, 0.16), x + 0.75, y - 0.78, 0.36);
            pen.disc(lerpColor(lit, pale, 0.5), x + 0.75, y - 0.78, 0.25);
            pen.disc(lerpColor(lit, pale, 0.25), x + 0.68, y - 0.84, 0.05);
            pen.disc(lerpColor(lit, pale, 0.25), x + 0.82, y - 0.72, 0.035);
          }
          for (let k = 0; k < 6; k++) {
            if (own[2 + k] > nightStreet + 0.1) continue;
            const bx = x + 0.14 + k * 0.235 + own[2 + k] * 0.08;
            const bend = (own[3 + k] - 0.5) * 0.16;
            pen.limb(green, [[bx, y - 0.1], [bx + bend * 0.3, y - 0.6], [bx + bend, y - 1.08]], [0.03, 0.027, 0.02], 0);
            for (const j of [0.3, 0.5, 0.7, 0.9]) pen.line(deep(look, green, 0.5), 0.012, [bx + bend * j * j * 0.7 - 0.03, y - 0.1 - j], [bx + bend * j * j * 0.7 + 0.03, y - 0.1 - j]);
            for (const j of [0, 1, 2, 3]) pen.limb(light(look, green, 0.12), [[bx + bend * 0.8, y - 0.8 - j * 0.07], [bx + bend * 0.8 + (j % 2 ? 0.17 : -0.17), y - 0.72 - j * 0.07]], [0.022, 0.003], 0);
          }
          continue;
        }
        const wall = lerpColor(timber, i % 2 ? sky : pale, 0.08);
        pen.box(wall, x + 0.04, y - 0.92, house - 0.08, 0.85, 0, 0.01);
        for (let k = 1; k < 10; k++) pen.line(deep(look, wall, 0.3), 0.009, [x + 0.04 + k * 0.142, y - 0.92], [x + 0.04 + k * 0.142, y - 0.08]);
        // Paper windows, some with a shadow behind
        for (const k of [0, 1]) {
          const wx = x + 0.16 + k * 0.64;
          const glows = own[2 + k] < 0.3 + nightStreet * 0.5;
          pen.box(glows ? lerpColor(lit, sky, 0.12) : lerpColor(wall, sky, 0.5), wx, y - 0.78, 0.54, 0.4, 0, 0.016);
          if (glows && own[4 + k] < 0.5) pen.clip((c) => c.rect(wx, y - 0.78, 0.54, 0.4), () => {
            const shade = lerpColor(lit, sky, 0.5);
            pen.disc(shade, wx + 0.27, y - 0.56, 0.085);
            pen.disc(shade, wx + 0.27, y - 0.66, 0.04);
            pen.disc(shade, wx + 0.27, y - 0.36, 0.17, 0.14);
          });
          const bar = deep(look, wall, 0.35);
          for (const j of [1, 2, 3]) pen.line(bar, 0.015, [wx + j * 0.135, y - 0.78], [wx + j * 0.135, y - 0.38]);
          for (const j of [1, 2]) pen.line(bar, 0.015, [wx, y - 0.78 + j * 0.133], [wx + 0.54, y - 0.78 + j * 0.133]);
        }
        // Roof with round tiles
        const tile = lerpColor(stone, sky, 0.3);
        pen.poly(tile, [[x - 0.06, y - 0.88], [x + 0.06, y - 1.08], [x + house - 0.06, y - 1.08], [x + house + 0.06, y - 0.88]]);
        for (let k = 0; k < 13; k++) {
          pen.line(deep(look, tile, 0.4), 0.01, [x + k * 0.125, y - 0.89], [x + 0.06 + k * 0.115, y - 1.08]);
          pen.ball(light(look, tile, 0.14), x + k * 0.125, y - 0.885, 0.034, 0.034, 0, 0.007);
        }
        if (own[6] < nightStreet * 0.9) for (const k of [0, 1, 2]) {
          const lx = x + 0.12 + k * 0.63;
          pen.disc(withAlpha(lit, 0.2), lx, y - 0.72, 0.12);
          pen.ball(paints[wrap(i + k, paints.length)], lx, y - 0.73, 0.05, 0.072);
          pen.line(ink, 0.014, [lx - 0.03, y - 0.8], [lx + 0.03, y - 0.8]);
        }
      }
      // ── The street, paved
      const top = y - 0.1;
      pen.flat(stone, -halfX - 1, top, halfX * 2 + 2, 0.32);
      pen.flat(lerpColor(stone, pale, 0.18), -halfX - 1, top, halfX * 2 + 2, 0.022);
      pen.stroke(lerpColor(stone, sky, 0.55), 0.01, (c) => {
        for (const k of [0, 1]) {
          c.moveTo(-halfX - 0.1, top + 0.11 + k * 0.1);
          c.lineTo(halfX + 0.1, top + 0.11 + k * 0.1);
        }
        for (let i = Math.floor((-halfX - shift) / 0.3); i * 0.3 + shift < halfX; i++) for (const k of [0, 1, 2]) {
          const px = i * 0.3 + shift + (k % 2) * 0.15;
          c.moveTo(px, top + 0.02 + k * 0.1);
          c.lineTo(px - 0.02, top + 0.11 + k * 0.1);
        }
      });
      pen.flat(lerpColor(sky, ink, 0.4), -halfX - 1, y + 0.2, halfX * 2 + 2, 0.02);
    }

    // ── The parade
    for (let row = Math.floor((-halfY - offY) / DOWN) - 1; row <= Math.ceil((halfY - offY) / DOWN) + 1; row++) {
      const y = offY + row * DOWN;
      if (y - 1 > halfY || y + 0.3 < -halfY) continue;
      const shift = offX + (wrap(row, 2) * across) / 2;
      const mirror = wrap(row + Math.floor(seed[5] * 2), 2) === 1;
      for (let col = Math.floor((-halfX - shift) / across) - 1; col <= Math.ceil((halfX - shift) / across) + 1; col++) {
        const own = rolls(placeAt(row, col), 10);
        const x = shift + col * across + (own[0] - 0.5) * 0.08;
        if (Math.abs(x) - 0.6 > halfX || own[1] > parade) continue;
        const ground = y + 0.05 + (own[2] - 0.5) * 0.06;
        const lead = wrap(col + row * 5 + Math.floor(seed[6] * 11), 11) === 0;
        const kind = lead ? 'sandal' : ORDER[wrap(col * order + row * stride + orderShift, ORDER.length)];
        const main = paints[wrap(col * 2 + row * 3 + Math.floor(seed[7] * 7), paints.length)];
        const skin = single ? toned(look, brights[0], 0.9) : look.skins[wrap(col * 2 + row, look.skins.length)];
        const second = distinct(main, [softs[wrap(col + row, softs.length)], pale, ink], 80);
        const tones: Tones = {
          main,
          second,
          trim: distinct(main, [paints[wrap(col + 3, paints.length)], ...paints, pale], 80),
          skin: single ? toned(look, brights[0], 0.9) : lerpColor(skin, pale, 0.12),
          iris: lerpColor(paints[wrap(col + 1, paints.length)], ink, 0.3),
          tongue: single ? toned(look, brights[0], 0.7) : near(look, 2, 0.56),
          wood: light(look, wood, 0.14),
          weave: patterns[wrap(col, patterns.length)],
          step: own[3],
          roll: own[4],
        };
        const size = 0.84 * spiritSize * (0.94 + own[5] * 0.12);
        pen.at(x, ground, size, (p) => {
          p.disc(withAlpha(ink, 0.4), 0, 0.01, 0.3, 0.045);
          if (kind === 'guest') {
            const wear = wearOf(look, crowdAt(row, col), timber, [...paints, ...softs]);
            Object.assign(wear, { hat: 'band', hatColor: pale, sleeve: 0.95, legs: 'skirt', cloth: 1 });
            p.at(0, 0, 0.92, (q) => drawPerson(q, wear, own[6] < 0.5 ? POSES.greet : POSES.bow, {
              held: [(h) => {
                h.blob(tones.wood, [[-0.05, 0.12], [-0.06, 0.04], [-0.02, 0], [-0.02, -0.06], [0.03, -0.06], [0.03, 0], [0.07, 0.04], [0.06, 0.12]]);
              }, null],
              head: (h) => h.disc(withAlpha(near(look, 2, 0.55), 0.5), 0.3, 0.3, 0.4, 0.2),
            }), 0, false, 0.021);
            for (const k of [0, 1, 2]) p.at(-0.3 + k * 0.07, -1.02 - k * 0.06, 1, (q) => q.ball(lit, 0, 0, 0.018 + k * 0.004));
          } else SPIRITS[kind](p, tones);
        }, 0, kind === 'guest' ? !mirror : mirror, 0.016);
      }
    }
    ctx.restore();
  },
};
