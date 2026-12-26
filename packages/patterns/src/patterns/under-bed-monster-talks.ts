import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'talk', label: 'Talk', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'bedroom', label: 'Bedroom Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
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
  sitUp: { hip: [0, -0.02], neck: [0, -0.35], hands: [[-0.09, -0.05], [0.09, -0.05]], feet: [[-0.1, 0.26], [0.1, 0.26]], face: 0 },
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

/** Adds a closed outline with tufts of fur. `tuft` is their length, `every` their distance. */
function traceFur(c: Ctx, points: readonly Dot[], tuft: number, every: number) {
  const n = points.length;
  const dense: Dot[] = [];
  for (let i = 0; i < n; i++) {
    const [a, b, d, e] = [points[(i + n - 1) % n], points[i], points[(i + 1) % n], points[(i + 2) % n]];
    for (let s = 0; s < 8; s++) {
      const t = s / 8;
      const at = (k: 0 | 1) => 0.5 * (2 * b[k] + (d[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * d[k] - e[k]) * t * t + (3 * b[k] - a[k] - 3 * d[k] + e[k]) * t * t * t);
      dense.push([at(0), at(1)]);
    }
  }
  const lengths = dense.map((p, i) => Math.hypot(p[0] - dense[(i + 1) % dense.length][0], p[1] - dense[(i + 1) % dense.length][1]));
  const total = lengths.reduce((sum, value) => sum + value, 0);
  const count = Math.max(6, Math.round(total / every));
  const ring: Dot[] = [];
  let [segment, passed] = [0, 0];
  for (let k = 0; k < count; k++) {
    const want = (k / count) * total;
    while (passed + lengths[segment] < want) passed += lengths[segment++];
    ring.push(between(dense[segment], dense[(segment + 1) % dense.length], (want - passed) / (lengths[segment] || 1)));
  }
  // The outside is on the left of a clockwise outline
  const area = ring.reduce((sum, p, i) => sum + p[0] * ring[(i + 1) % count][1] - ring[(i + 1) % count][0] * p[1], 0);
  const out = area > 0 ? -1 : 1;
  c.moveTo(...ring[0]);
  for (let k = 0; k < count; k++) {
    const [a, b] = [ring[k], ring[(k + 1) % count]];
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]) + (out * Math.PI) / 2;
    const tip = polar(tuft, angle + out * -0.5, ...between(a, b, 0.62));
    c.quadraticCurveTo(...polar(tuft * 0.55, angle, ...between(a, b, 0.2)), ...tip);
    c.quadraticCurveTo(...polar(tuft * 0.2, angle, ...between(a, b, 0.86)), ...b);
  }
  c.closePath();
}

// ── What the two talk about. A drawing fills a circle with a radius of one. ─────────

interface Ideas {
  pen: Pen;
  look: Look;
  paper: string;
  line: string;
  red: string;
  blue: string;
  gold: string;
  green: string;
}

type Idea = (ideas: Ideas) => void;

const slipper: Idea = ({ pen, red, gold, paper, line }) => {
  pen.form(red, (c) => {
    c.moveTo(-0.9, 0.3);
    c.quadraticCurveTo(-0.92, 0.52, -0.6, 0.54);
    c.lineTo(0.7, 0.54);
    c.quadraticCurveTo(1.04, 0.4, 0.86, 0.06);
    c.quadraticCurveTo(0.5, -0.5, 0.06, -0.38);
    c.quadraticCurveTo(-0.1, 0.24, -0.9, 0.3);
  });
  pen.form(gold, (c) => {
    c.moveTo(-0.9, 0.3);
    c.quadraticCurveTo(-0.1, 0.24, 0.06, -0.38);
    c.quadraticCurveTo(-0.34, -0.16, -0.9, 0.3);
  });
  for (const k of [-0.24, 0, 0.24]) pen.disc(paper, 0.5 + k * 0.7, -0.36 + Math.abs(k), 0.2);
  pen.ball(paper, 0.5, -0.36, 0.24);
  for (const [x, y] of [[-0.66, -0.4], [-0.36, -0.66], [-0.86, -0.06]]) pen.line(line, 0.09, [x, y], [x + 0.16, y + 0.14]);
};
/** Tomorrow: a school bag below a small cloud with rain */
const tomorrow: Idea = ({ pen, blue, red, gold, paper, line }) => {
  pen.arc(line, 0.1, 0.1, -0.02, 0.24, Math.PI, TAU);
  pen.box(red, -0.56, 0, 1.32, 0.84, 0.16);
  pen.form(gold, (c) => c.roundRect(-0.56, 0, 1.32, 0.44, [0.16, 0.16, 0.3, 0.3]));
  for (const x of [-0.24, 0.34]) pen.box(paper, x, 0.32, 0.14, 0.2, 0.03);
  pen.blob(blue, [[-0.9, -0.42], [-0.78, -0.7], [-0.46, -0.76], [-0.2, -0.96], [0.12, -0.76], [0.28, -0.5], [0.1, -0.36], [-0.7, -0.32]]);
  for (const x of [-0.72, -0.44, -0.16]) pen.line(blue, 0.1, [x, -0.2], [x - 0.08, 0]);
};
const milkTeeth: Idea = ({ pen, red, paper, line }) => {
  pen.form(red, (c) => {
    c.moveTo(-0.96, -0.36);
    c.quadraticCurveTo(0, -0.16, 0.96, -0.36);
    c.quadraticCurveTo(0.7, 0.72, 0, 0.72);
    c.quadraticCurveTo(-0.7, 0.72, -0.96, -0.36);
  });
  // One tooth is missing
  for (const k of [-3, -2, -1, 1, 2]) pen.box(paper, k * 0.24 + 0.01, -0.28 + (2.5 - Math.abs(k + 0.5)) * 0.03, 0.22, 0.27, [0, 0, 0.08, 0.08], 0.04);
  pen.line(line, 0.07, [0.1, -0.5], [0.1, -0.76]);
  for (const s of [-1, 1]) pen.line(line, 0.07, [0.1 + s * 0.2, -0.5], [0.1 + s * 0.32, -0.7]);
};
const fangs: Idea = ({ pen, red, paper, line }) => {
  pen.form(line, (c) => {
    c.moveTo(-1, -0.4);
    c.quadraticCurveTo(0, -0.62, 1, -0.4);
    c.quadraticCurveTo(0.96, 0.7, 0, 0.7);
    c.quadraticCurveTo(-0.96, 0.7, -1, -0.4);
  });
  pen.disc(red, 0, 0.42, 0.5, 0.22);
  for (const [x, w, h] of [[-0.86, 0.3, 0.4], [-0.5, 0.24, 0.24], [-0.2, 0.2, 0.2], [0.04, 0.2, 0.2], [0.3, 0.24, 0.24], [0.58, 0.3, 0.42]]) pen.poly(paper, [[x, -0.46], [x + w, -0.46], [x + w / 2, -0.46 + h * 1.3]], 0.04);
};
const glass: Idea = ({ pen, blue, paper, line, look }) => {
  const shape = (c: Ctx) => {
    c.moveTo(-0.5, -0.76);
    c.lineTo(0.5, -0.76);
    c.lineTo(0.36, 0.76);
    c.lineTo(-0.36, 0.76);
    c.closePath();
  };
  pen.form(lerpColor(paper, blue, 0.16), shape);
  pen.clip(shape, () => pen.form(blue, (c) => {
    c.moveTo(-0.6, -0.26);
    c.quadraticCurveTo(-0.24, -0.42, 0, -0.26);
    c.quadraticCurveTo(0.24, -0.12, 0.6, -0.26);
    c.lineTo(0.6, 0.9);
    c.lineTo(-0.6, 0.9);
  }, 0));
  pen.line(look.pale, 0.12, [-0.26, -0.02], [-0.2, 0.46]);
  pen.stroke(line, 0.07, shape);
};
const jumper = (eyes: number): Idea => ({ pen, look, paper, line, green, gold }) => {
  pen.line(gold, 0.13, [-0.9, 0.7], [0.9, 0.7]);
  pen.line(gold, 0.13, [-0.9, 0.42], [0.9, 0.42]);
  for (const x of [-0.6, 0, 0.6]) pen.line(gold, 0.15, [x, 0.24], [x, 0.9]);
  const wool = eyes === 2 ? lerpColor(paper, line, 0.06) : green;
  for (const [x, y] of [[-0.44, 0.12], [-0.2, 0.2], [0.24, 0.12], [0.44, 0.02]]) pen.line(line, 0.1, [x * 0.8, -0.1], [x, y]);
  pen.form(wool, (c) => {
    for (let i = 0; i < 8; i++) {
      const [x, y] = polar(0.36, i * 0.785, 0, -0.26);
      c.moveTo(x * 1.2 + 0.22, y);
      c.arc(x * 1.2, y, 0.22, 0, TAU);
    }
  }, 0.12);
  pen.disc(wool, 0, -0.26, 0.42, 0.34);
  pen.ball(lerpColor(line, paper, 0.2), 0.62, -0.46, 0.22, 0.26, 0.3);
  if (eyes > 2) for (const s of [-1, 1]) pen.poly(gold, [[0.6 + s * 0.06, -0.68], [0.62 + s * 0.3, -0.98], [0.62 + s * 0.24, -0.6]], 0.05);
  for (let k = 0; k < eyes; k++) pen.disc(look.pale, 0.62 + (k - (eyes - 1) / 2) * 0.13, -0.5, 0.055);
};
/** Snoring saws wood */
const saw = (large: boolean): Idea => ({ pen, look, gold, red, line, paper }) => {
  const bark = lerpColor(gold, line, 0.45);
  pen.box(bark, -0.9, 0.16, 1.7, large ? 0.62 : 0.5, 0.2);
  pen.ball(gold, 0.74, large ? 0.47 : 0.41, 0.2, large ? 0.31 : 0.25);
  pen.arc(bark, 0.05, 0.74, large ? 0.47 : 0.41, 0.1, 0, TAU);
  pen.at(-0.16, 0.02, 1, (p) => {
    p.form(lerpColor(look.pale, line, 0.2), (c) => {
      c.moveTo(-0.7, -0.3);
      c.lineTo(0.62, -0.44);
      c.lineTo(0.62, -0.02);
      for (let k = 0; k <= 7; k++) {
        c.lineTo(0.62 - k * 0.19, 0.06 + k * 0.012);
        c.lineTo(0.54 - k * 0.19, 0.2);
      }
      c.closePath();
    });
    p.box(red, 0.52, -0.56, 0.44, 0.6, 0.14);
    p.flat(paper, 0.66, -0.4, 0.15, 0.28, 0.07);
  }, -0.3);
};
const heart: Idea = ({ pen, red }) => pen.form(red, (c) => {
  c.moveTo(0, 0.8);
  c.bezierCurveTo(-1.5, -0.16, -0.72, -1.2, 0, -0.36);
  c.bezierCurveTo(0.72, -1.2, 1.5, -0.16, 0, 0.8);
});
const lamp: Idea = ({ pen, gold, blue, line }) => {
  for (let k = 0; k < 7; k++) pen.line(gold, 0.1, polar(0.72, Math.PI + 0.1 + k * 0.49, 0, -0.1), polar(0.96, Math.PI + 0.1 + k * 0.49, 0, -0.1));
  pen.line(line, 0.12, [0, 0], [0, 0.7]);
  pen.poly(gold, [[-0.3, -0.5], [0.3, -0.5], [0.54, 0.1], [-0.54, 0.1]]);
  pen.ball(blue, 0, 0.74, 0.4, 0.14);
};

type ChildPose = 'sit' | 'peek' | 'sleep' | 'give' | 'giggle';
type MonsterMood = 'afraid' | 'kind' | 'laugh' | 'ask' | 'sleep';
interface Turn {
  above: Idea;
  below: Idea;
  child: ChildPose;
  monster: MonsterMood;
}
/** One after the other, from the first hello to the snoring */
const TALK: readonly Turn[] = [
  { above: lamp, below: slipper, child: 'sit', monster: 'afraid' },
  { above: tomorrow, below: heart, child: 'sit', monster: 'kind' },
  { above: milkTeeth, below: fangs, child: 'peek', monster: 'laugh' },
  { above: glass, below: glass, child: 'give', monster: 'ask' },
  { above: jumper(2), below: jumper(3), child: 'giggle', monster: 'kind' },
  { above: saw(false), below: saw(true), child: 'sleep', monster: 'sleep' },
];

// ── The friends below. The bed ends at y = -0.44, the floor is y = 0. ─────────

interface Pelt {
  coat: string;
  mark: string;
  belly: string;
  line: string;
  pink: string;
}

function monsterFace(pen: Pen, look: Look, { coat, line, pink }: Pelt, x: number, y: number, r: number, mood: MonsterMood, eyes: number) {
  const white = lerpColor(look.pale, coat, 0.06);
  for (let k = 0; k < eyes; k++) {
    const ex = x + (k - (eyes - 1) / 2) * r * 0.86;
    const ey = y - (eyes === 3 && k === 1 ? r * 0.36 : 0);
    const er = r * (eyes === 1 ? 0.52 : 0.36);
    if (mood === 'sleep' || mood === 'laugh') {
      pen.ball(coat, ex, ey, er, er, 0, 0.01);
      pen.arc(line, 0.014, ex, ey + (mood === 'laugh' ? er * 0.4 : -er * 0.2), er * 0.62, mood === 'laugh' ? Math.PI + 0.2 : 0.2, mood === 'laugh' ? TAU - 0.2 : Math.PI - 0.2);
      continue;
    }
    pen.ball(white, ex, ey, er, er * 1.08, 0, 0.012);
    const up = mood === 'afraid' ? 0.1 : -0.3;
    pen.disc(line, ex - er * 0.12, ey + er * up, er * (mood === 'afraid' ? 0.3 : 0.5));
    pen.disc(white, ex + er * 0.06, ey + er * (up - 0.2), er * 0.16);
  }
  const my = y + r * 0.72;
  if (mood === 'laugh' || mood === 'ask') {
    const w = r * (mood === 'laugh' ? 0.86 : 0.4);
    pen.form(line, (c) => {
      c.moveTo(x - w, my - r * 0.08);
      c.quadraticCurveTo(x, my + r * 0.12, x + w, my - r * 0.08);
      c.quadraticCurveTo(x, my + r * (mood === 'laugh' ? 0.95 : 0.7), x - w, my - r * 0.08);
    }, 0);
    for (const s of mood === 'laugh' ? [-0.6, -0.2, 0.2, 0.6] : [-0.3, 0.3]) pen.facet(white, [x + s * w - r * 0.09, my], [x + s * w + r * 0.09, my], [x + s * w, my + r * 0.24]);
  } else if (mood === 'afraid') pen.curve(line, 0.016, [-2, -1, 0, 1, 2].map((k): Dot => [x + k * r * 0.2, my + (k % 2 ? 0.06 : -0.04) * r + 0.01]));
  else {
    pen.arc(line, 0.016, x, my - r * 0.24, r * 0.46, 0.3, Math.PI - 0.3);
    for (const s of [-1, 1]) pen.facet(white, [x + s * r * 0.24, my + r * 0.1], [x + s * r * 0.4, my + r * 0.03], [x + s * r * 0.34, my + r * 0.26]);
  }
  for (const s of [-1, 1]) pen.disc(withAlpha(pink, 0.7), x + s * r * (0.8 + eyes * 0.1), y + r * 0.56, r * 0.18, r * 0.12);
}

type Friend = (pen: Pen, look: Look, pelt: Pelt, mood: MonsterMood) => void;
const paws = (pen: Pen, color: string, x: number, y = -0.02, gap = 0.16) => {
  for (const s of [-1, 1]) for (const k of [-1, 0, 1]) pen.ball(color, x + s * gap + k * 0.034, y - (k ? 0 : 0.008), 0.026, 0.03, 0, 0.01);
};
const FRIENDS: readonly Friend[] = [
  // Long fur and small horns
  (pen, look, pelt, mood) => {
    const body: readonly Dot[] = [[-0.36, -0.36], [-0.1, -0.33], [0.24, -0.32], [0.44, -0.2], [0.46, -0.03], [0, -0.01], [-0.46, -0.03], [-0.46, -0.24]];
    pen.form(pelt.coat, (c) => traceFur(c, body, 0.045, 0.07));
    for (const [x, y] of [[0.02, -0.24], [0.16, -0.16], [0.3, -0.22], [0.36, -0.1], [0.08, -0.08]]) pen.curve(pelt.mark, 0.022, [[x - 0.03, y - 0.02], [x, y + 0.02], [x + 0.03, y - 0.02]]);
    for (const s of [-1, 1]) pen.limb(pelt.belly, [[-0.24 + s * 0.12, -0.33], [-0.24 + s * 0.19, -0.42]], [0.026, 0.008]);
    monsterFace(pen, look, pelt, -0.24, -0.22, 0.14, mood, 2);
    paws(pen, pelt.belly, -0.22);
  },
  // One eye and many arms
  (pen, look, pelt, mood) => {
    for (const [i, x] of [-0.42, -0.27, 0.05, 0.22, 0.38].entries()) pen.limb(i % 2 ? pelt.mark : pelt.coat, [[x * 0.5 - 0.05, -0.12], [x, -0.12], [x + (x < 0 ? -0.06 : 0.06), -0.03], [x + (x < 0 ? -0.12 : 0.12), -0.05]], [0.05, 0.036, 0.026, 0.016]);
    pen.blob(pelt.coat, [[-0.08, -0.42], [0.14, -0.36], [0.22, -0.18], [0.14, -0.03], [-0.08, -0.01], [-0.3, -0.03], [-0.38, -0.18], [-0.3, -0.36]]);
    for (const [x, y, r] of [[0.12, -0.24, 0.03], [0.14, -0.12, 0.02], [-0.3, -0.12, 0.024], [0.04, -0.34, 0.022]]) pen.disc(pelt.mark, x, y, r);
    monsterFace(pen, look, pelt, -0.1, -0.23, 0.16, mood, 1);
  },
  // A long one with stripes and small feet
  (pen, look, pelt, mood) => {
    for (let k = 0; k < 6; k++) pen.limb(pelt.mark, [[-0.1 + k * 0.1, -0.08], [-0.1 + k * 0.1, -0.02]], [0.024, 0.026]);
    const spine: readonly Dot[] = [[-0.26, -0.2], [0, -0.13], [0.22, -0.22], [0.4, -0.13], [0.5, -0.24]];
    pen.limb(pelt.coat, spine, [0.12, 0.11, 0.1, 0.07, 0.03]);
    for (const [x, y] of [[0.02, -0.15], [0.12, -0.18], [0.22, -0.21], [0.31, -0.19], [0.39, -0.15]]) pen.limb(pelt.mark, [[x, y - 0.075], [x + 0.012, y + 0.065]], [0.018, 0.018], 0);
    pen.ball(pelt.coat, -0.28, -0.22, 0.18, 0.17);
    for (const s of [-1, 1]) {
      pen.line(pelt.line, 0.014, [-0.28 + s * 0.08, -0.37], [-0.28 + s * 0.13, -0.41]);
      pen.ball(pelt.belly, -0.28 + s * 0.14, -0.41, 0.026, 0.026, 0, 0.01);
    }
    monsterFace(pen, look, pelt, -0.29, -0.24, 0.12, mood, 3);
  },
  // Round with large ears
  (pen, look, pelt, mood) => {
    for (const s of [-1, 1]) {
      pen.blob(pelt.coat, [[-0.05 + s * 0.16, -0.28], [-0.05 + s * 0.34, -0.42], [-0.05 + s * 0.5, -0.36], [-0.05 + s * 0.4, -0.16], [-0.05 + s * 0.2, -0.12]]);
      pen.blob(pelt.pink, [[-0.05 + s * 0.26, -0.28], [-0.05 + s * 0.38, -0.35], [-0.05 + s * 0.44, -0.32], [-0.05 + s * 0.34, -0.2]], 0);
    }
    const body: readonly Dot[] = [[-0.05, -0.4], [0.14, -0.34], [0.24, -0.16], [0.18, -0.02], [-0.05, 0], [-0.28, -0.02], [-0.34, -0.16], [-0.24, -0.34]];
    pen.form(pelt.coat, (c) => traceFur(c, body, 0.026, 0.055));
    pen.disc(pelt.belly, -0.05, -0.1, 0.17, 0.09);
    monsterFace(pen, look, pelt, -0.05, -0.27, 0.13, mood, 2);
    paws(pen, pelt.mark, -0.05, -0.02, 0.18);
  },
  // Spines along the back
  (pen, look, pelt, mood) => {
    pen.limb(pelt.coat, [[0.16, -0.1], [0.4, -0.06], [0.54, -0.14]], [0.1, 0.05, 0.02]);
    for (let k = 0; k < 6; k++) pen.poly(pelt.mark, [[-0.14 + k * 0.09, -0.3 + k * 0.022], [-0.07 + k * 0.09, -0.41 + k * 0.034], [-0.02 + k * 0.09, -0.27 + k * 0.024]], 0.01);
    pen.blob(pelt.coat, [[-0.44, -0.12], [-0.42, -0.3], [-0.22, -0.37], [0.04, -0.33], [0.26, -0.22], [0.3, -0.04], [0, -0.01], [-0.36, -0.02]]);
    for (const [x, y] of [[0.02, -0.22], [0.14, -0.14], [0.02, -0.1], [0.22, -0.08]]) pen.ball(pelt.belly, x, y, 0.028, 0.028, 0, 0.008);
    monsterFace(pen, look, pelt, -0.25, -0.23, 0.13, mood, 2);
    paws(pen, pelt.mark, -0.2);
  },
];

// ── The room ─────────

/** A round balloon, or one with fur for the voice from below */
function balloon(pen: Pen, paper: string, line: string, x: number, y: number, rx: number, ry: number, to: Dot, furry: boolean, draw: (pen: Pen) => void) {
  const steps = 10;
  const ring = Array.from({ length: steps }, (_, i): Dot => [x + Math.cos((i / steps) * TAU) * rx, y + Math.sin((i / steps) * TAU) * ry]);
  const a = Math.atan2(to[1] - y, to[0] - x);
  const [p, q] = [a - 0.26, a + 0.26].map((angle): Dot => [x + Math.cos(angle) * rx * 0.94, y + Math.sin(angle) * ry * 0.94]);
  const tail = (c: Ctx) => {
    c.moveTo(...p);
    c.quadraticCurveTo((p[0] + to[0]) / 2 + 0.02, (p[1] + to[1]) / 2, ...to);
    c.quadraticCurveTo((q[0] + to[0]) / 2 + 0.02, (q[1] + to[1]) / 2, ...q);
    c.closePath();
  };
  const body = (c: Ctx) => {
    if (furry) traceFur(c, ring, 0.034, 0.062);
    else c.ellipse(x, y, rx, ry, 0, 0, TAU);
  };
  pen.form(paper, tail, 0.022, line);
  pen.form(paper, body, 0.022, line);
  pen.form(paper, tail, 0);
  pen.at(x, y, Math.min(rx * 0.64, ry * 0.68), draw, 0, false, 0.075);
}

// scheme-mode: semantic
export const underBedMonsterTalks: PatternGenerator = {
  name: 'under-bed-monster-talks',
  displayName: 'Under-Bed Monster Talks',
  description:
    'Children and the monsters under their beds talk at night in pictures. The monster fears slippers, the child fears tomorrow, they compare teeth, share a glass of water and count sheep. Balloons from below are furry, and at the end both snore.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const balloonSize = getParam(options, paramDefs, 'balloonSize');
    const talk = getParam(options, paramDefs, 'talk');
    const bedroom = getParam(options, paramDefs, 'bedroom');
    const { pen, look, colors, halfX, halfY } = openStage(ctx, options, getParam(options, paramDefs, 'granularity'), 0.355 * bedroom, 92, 0.013);
    const { ink, pale, single } = look;
    const [slideX, slideY, firstHue, firstTurn, firstFriend, friendStep] = rolls(forkRand(rand), 6);
    const bedAt = forkPlaces(rand);
    const childAt = forkPlaces(rand);

    const line = ink;
    const paper = lerpColor(pale, '#ffffff', single ? 0 : 0.25);
    const [wide, high] = [1.72, 1.66];
    const [offX, offY] = [(slideX - 0.5) * wide, 0.28 + (slideY - 0.5) * 0.4];
    const gold = single ? lerpColor(ink, pale, 0.72) : near(look, 45, 0.72);
    const [red, blue, green] = [near(look, 4, 0.5), near(look, 210, 0.52), near(look, 130, 0.52)];
    const ideas = (p: Pen): Ideas => ({ pen: p, look, paper, line, red, blue, gold, green });
    const night = single ? lerpColor(ink, pale, 0.12) : lerpColor(near(look, 225, 0.17), ink, 0.12);
    const stride = pick([1, 2, 3], friendStep);

    for (let row = Math.floor((-halfY - offY - 0.44) / high); row <= Math.ceil((halfY - offY) / high) + 1; row++) {
      const floor = offY + row * high;
      if (floor - 1.3 > halfY || floor + 0.44 < -halfY) continue;
      const shift = offX + wrap(row, 2) * wide * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / wide - 0.5), Math.ceil((halfX - shift) / wide + 0.5)];
      const hueRow = row * 2 + Math.floor(firstHue * 7);
      const wall = single ? lerpColor(ink, pale, 0.2) : toned(look, lerpColor(colors[wrap(hueRow, colors.length)], near(look, 225, 0.3), 0.5), 0.25);
      const planks = lerpColor(single ? lerpColor(ink, pale, 0.3) : near(look, 26, 0.32), night, 0.3);
      const [top, reach] = [floor - 1.23, halfX + 0.1];

      // Wallpaper, skirting and boards
      pen.flat(wall, -reach, top, reach * 2, 1.2);
      pen.form(lerpColor(wall, pale, 0.08), (c) => {
        const step = 0.215;
        for (let i = Math.floor((-halfX - shift) / step) - 1; i * step + shift < reach; i++) c.rect(shift + i * step, top, 0.1, 1.2);
      }, 0);
      pen.flat(planks, -reach, floor - 0.13, reach * 2, 0.56);
      for (const y of [0, 0.13, 0.28]) pen.line(lerpColor(planks, ink, 0.34), 0.01, [-reach, floor + y], [reach, floor + y]);
      for (let i = Math.floor((-halfX - shift) / 0.43) - 1; i * 0.43 + shift < reach; i++) for (const [k, y] of [0, 0.13, 0.28].entries()) pen.line(lerpColor(planks, ink, 0.34), 0.01, [shift + (i + k * 0.37) * 0.43, floor + y], [shift + (i + k * 0.37) * 0.43, floor + y + 0.14]);
      pen.flat(lerpColor(wall, pale, 0.42), -reach, floor - 0.19, reach * 2, 0.06);

      // Windows with the moon, and what stands between the beds
      for (let col = from - 1; col <= to; col++) {
        const own = rolls(bedAt(row, col, 1), 8);
        const x = shift + (col + 0.5) * wide;
        const hue = (k: number, level: number) => toned(look, colors[wrap(col + hueRow + k, colors.length)], level);
        const light = lerpColor(pale, gold, 0.2);
        pen.facet(withAlpha(light, 0.17), [x - 0.13, floor - 0.13], [x + 0.13, floor - 0.13], [x + 0.36, floor + 0.44], [x - 0.02, floor + 0.44]);
        const [wy, ww, wh] = [floor - 1.12, 0.32, 0.4];
        pen.box(paper, x - ww / 2 - 0.02, wy - 0.02, ww + 0.04, wh + 0.04, 0.01);
        pen.flat(night, x - ww / 2, wy, ww, wh);
        const phase = own[0];
        pen.disc(light, x + 0.02, wy + 0.15, 0.085);
        pen.clip((c) => c.rect(x - ww / 2, wy, ww, wh), () => pen.disc(night, x + 0.02 + mix(0.05, 0.16, phase), wy + 0.13, 0.085));
        for (const [dx, dy] of [[-0.1, 0.07], [-0.11, 0.27], [0.12, 0.3], [0, 0.33]]) pen.disc(light, x + dx, wy + dy, 0.009);
        pen.line(paper, 0.018, [x, wy], [x, wy + wh]);
        pen.line(paper, 0.018, [x - ww / 2, wy + wh * 0.5], [x + ww / 2, wy + wh * 0.5]);
        const drape = hue(3, single ? 0.62 : 0.44);
        for (const s of [-1, 1]) pen.form(drape, (c) => {
          c.moveTo(x + s * 0.24, wy - 0.05);
          c.lineTo(x + s * 0.03, wy - 0.05);
          c.quadraticCurveTo(x + s * 0.06, wy + 0.2, x + s * 0.17, wy + 0.24);
          c.quadraticCurveTo(x + s * 0.14, wy + 0.34, x + s * 0.12, wy + 0.47);
          c.lineTo(x + s * 0.24, wy + 0.47);
          c.closePath();
        });
        pen.line(gold, 0.026, [x - 0.27, wy - 0.05], [x + 0.27, wy - 0.05]);

        // Bedside table or toys
        const thing = own[1];
        if (thing < 0.4) {
          const wood = hue(1, single ? 0.5 : 0.4);
          pen.box(wood, x - 0.13, floor - 0.38, 0.26, 0.3, 0.01);
          pen.box(lerpColor(wood, pale, 0.2), x - 0.1, floor - 0.35, 0.2, 0.1, 0.01, 0.008);
          pen.disc(gold, x, floor - 0.3, 0.014);
          halo(pen, gold, x - 0.02, floor - 0.52, 0.2, 0.1);
          pen.line(line, 0.018, [x - 0.02, floor - 0.39], [x - 0.02, floor - 0.47]);
          pen.poly(gold, [[x - 0.06, floor - 0.58], [x + 0.02, floor - 0.58], [x + 0.065, floor - 0.46], [x - 0.105, floor - 0.46]]);
          pen.box(red, x + 0.045, floor - 0.44, 0.045, 0.05, [0, 0, 0.012, 0.012], 0.008);
        } else if (thing < 0.72) pen.at(x, floor - 0.02, 0.38, (p) => sittingBeast(p, own[2] < 0.4 ? 'bear' : own[2] < 0.7 ? 'rabbit' : 'mouse', 'smile', (own[3] - 0.5) * 2), 0, false, 0.04);
        else {
          for (const [dx, y, k] of [[-0.13, 0, 0], [0.03, 0, 1], [-0.05, -0.15, 2]]) {
            const tint = [red, gold, blue][k];
            pen.box(tint, x + dx, floor - 0.17 + y, 0.145, 0.145, 0.01);
            pen.form(paper, (c) => {
              const [bx, by] = [x + dx + 0.072, floor - 0.098 + y];
              if (k === 0) c.arc(bx, by, 0.034, 0, TAU);
              else if (k === 1) c.rect(bx - 0.03, by - 0.03, 0.06, 0.06);
              else for (let i = 0; i < 3; i++) c.lineTo(...polar(0.045, i * 2.094 - Math.PI / 2, bx, by + 0.008));
            }, 0);
          }
        }
        // Slippers, a ball or a small train on the boards
        const [tx, ty] = [x - 0.02 + (own[4] - 0.5) * 0.14, floor + 0.2 + own[5] * 0.1];
        if (own[6] < 0.4) for (const k of [0, 1]) pen.at(tx + k * 0.12, ty + k * 0.05, 0.065, (p) => slipper(ideas(p)), 0.1, k === 1, 0.12);
        else if (own[6] < 0.7) {
          pen.disc(withAlpha(ink, 0.3), tx, ty + 0.075, 0.09, 0.02);
          pen.ball(paper, tx, ty, 0.078);
          pen.clip((c) => c.arc(tx, ty, 0.078, 0, TAU), () => {
            pen.disc(red, tx - 0.07, ty, 0.055, 0.1);
            pen.disc(blue, tx + 0.07, ty, 0.055, 0.1);
          });
        } else {
          for (const [k, dx] of [-0.13, 0.03].entries()) {
            pen.box(k ? red : blue, tx + dx, ty - 0.05, 0.13, 0.08, 0.012);
            for (const w of [0.03, 0.1]) pen.ball(gold, tx + dx + w, ty + 0.035, 0.024, 0.024, 0, 0.009);
          }
          pen.box(red, tx + 0.045, ty - 0.115, 0.055, 0.07, 0.01);
          pen.line(line, 0.012, [tx - 0.01, ty], [tx + 0.04, ty]);
        }
      }

      for (let col = from; col <= to; col++) {
        const own = rolls(bedAt(row, col), 12);
        const serial = col + row * 4;
        const turn = own[0] < talk ? TALK[wrap(serial + Math.floor(firstTurn * 6), TALK.length)] : null;
        const hue = (k: number, level: number) => toned(look, colors[wrap(col * 2 + hueRow + k, colors.length)], level);
        const mirror = own[1] < 0.35;
        pen.at(shift + col * wide, floor, 1, (room) => {
          const wood = lerpColor(hue(1, single ? 0.46 : 0.42), line, 0.08);
          // Below: the dark and the friend who lives there
          const dark = lerpColor(night, ink, 0.55);
          room.flat(dark, -0.6, -0.46, 1.2, 0.48);
          room.disc(lerpColor(dark, pale, 0.1), 0, -0.04, 0.54, 0.06);
          const coat = distinct(dark, [hue(4, single ? 0.62 : 0.58), hue(5, 0.62), gold], 110);
          const pelt: Pelt = {
            coat,
            mark: distinct(coat, [hue(2, 0.44), hue(3, 0.7), lerpColor(coat, ink, 0.45)], 80),
            belly: lerpColor(coat, pale, 0.62),
            line: lerpColor(ink, coat, 0.08),
            pink: near(look, 350, 0.62),
          };
          const mood = turn ? turn.monster : 'sleep';
          room.clip((c) => c.rect(-0.62, -0.46, 1.24, 0.6), () => FRIENDS[wrap(serial * stride + Math.floor(firstFriend * 5), FRIENDS.length)](room, look, pelt, mood));

          // The bed
          const frame = (x: number, up: number) => {
            room.box(wood, x - 0.045, -up, 0.09, up + 0.02, [0.03, 0.03, 0.01, 0.01]);
            room.ball(gold, x, -up - 0.03, 0.05);
          };
          room.box(wood, -0.6, -0.5, 1.2, 0.075, 0.01);
          const pillow = lerpColor(pale, hue(3, 0.7), 0.12);
          room.box(paper, -0.58, -0.6, 1.16, 0.105, 0.03);
          room.blob(pillow, [[-0.57, -0.62], [-0.56, -0.76], [-0.42, -0.76], [-0.22, -0.72], [-0.22, -0.6], [-0.4, -0.59]]);

          // The child
          const stream = childAt(row, col);
          const wear: Wear = { ...wearOf(look, stream, wall, colors.map((color) => toned(look, color, single ? 0.6 : 0.56))), child: true, sleeve: 0.95 };
          wear.style = wear.style === 6 ? 4 : wear.style;
          const pose = turn ? turn.child : 'sleep';
          const size = 0.62;
          if (pose === 'sleep') room.at(-0.38, -0.735, size * 0.135, (head) => {
            drawHead(head, wear, 0, 'sleep');
          }, -0.55, false, 0.1);
          else if (pose !== 'peek') room.at(-0.26, -0.6, size, (p) => drawPerson(p, wear, {
            ...STANCES.sitUp,
            neck: [0.02, -0.34],
            hands: pose === 'give' ? [[-0.12, -0.12], [0.24, -0.04]] : pose === 'giggle' ? [[-0.14, -0.1], [0.24, -0.5]] : [[-0.14, -0.1], [0.13, -0.12]],
            feet: [[0.2, 0.02], [0.3, 0.02]],
            face: pose === 'give' ? 1 : 0,
            nod: pose === 'give' ? 0.25 : 0,
            mood: pose === 'giggle' ? 'laugh' : pose === 'give' ? 'smile' : own[2] < 0.5 ? 'open' : 'smile',
          }), 0, false, 0.045);
          else {
            // On the belly, with the head over the edge
            room.limb(wear.top, [[0.1, -0.64], [-0.12, -0.66], [-0.22, -0.6]], [0.09, 0.1, 0.07]);
          }
          const quilt = distinct(wall, [hue(0, single ? 0.72 : 0.54), hue(2, 0.6), gold], 70);
          const cover = (c: Ctx) => {
            const start = pose === 'sleep' ? -0.3 : pose === 'peek' ? -0.06 : -0.24;
            c.moveTo(start, -0.59);
            c.bezierCurveTo(start + 0.02, -0.74, start + 0.24, -0.76, 0.12, -0.7);
            c.bezierCurveTo(0.3, -0.68, 0.42, -0.76, 0.56, -0.66);
            c.lineTo(0.58, -0.4);
            for (let k = 0; k < 5; k++) {
              const step = (0.58 - start) / 5;
              c.quadraticCurveTo(0.58 - (k + 0.5) * step, -0.35, 0.58 - (k + 1) * step, -0.4);
            }
            c.closePath();
          };
          room.form(quilt, cover);
          const patch = distinct(quilt, [hue(5, 0.72), paper, gold], 80);
          room.clip(cover, () => {
            const kind = Math.floor(own[3] * 4);
            if (kind === 0) for (let i = -3; i < 6; i++) room.flat(patch, i * 0.13, -0.8, 0.05, 0.5);
            else if (kind === 1) for (let j = 0; j < 4; j++) for (let i = -4; i < 6; i++) room.disc(patch, i * 0.12 + (j % 2) * 0.06, -0.72 + j * 0.095, 0.026);
            else if (kind === 2) for (let j = 0; j < 4; j++) for (let i = -4; i < 6; i++) {
              if ((i + j) % 2 === 0) room.flat(patch, i * 0.115, -0.77 + j * 0.105, 0.115, 0.105);
            } else for (let j = 0; j < 4; j++) room.curve(patch, 0.03, Array.from({ length: 12 }, (_, i): Dot => [-0.5 + i * 0.1, -0.7 + j * 0.09 + (i % 2) * 0.035]));
          });
          frame(-0.6, 0.86);
          frame(0.6, 0.72);
          if (pose === 'sleep') room.limb(wear.skin, [[-0.26, -0.66], [-0.16, -0.61]], [0.024, 0.026]);
          if (pose === 'peek') {
            room.limb(wear.top, [[-0.16, -0.58], [-0.08, -0.5]], [0.036, 0.032]);
            room.ball(wear.skin, -0.07, -0.485, 0.03, 0.03, 0, 0.012);
            room.at(-0.26, -0.5, size * 0.135, (head) => drawHead(head, { ...wear, style: [2, 3, 5, 0][Math.floor(own[4] * 4)] }, 0, 'laugh'), Math.PI + 0.12, false, 0.1);
          }
          if (pose === 'give') {
            room.limb(wear.top, [[-0.2, -0.74], [0.04, -0.6], [0.05, -0.46]], [0.036, 0.034, 0.03]);
            room.limb(wear.skin, [[0.05, -0.46], [0.05, -0.38]], [0.022, 0.024]);
            room.at(0.05, -0.33, 0.062, (p) => glass(ideas(p)), 0.06, false, 0.12);
          }

          // Their talk: round above, furry below
          if (turn) {
            const s = balloonSize;
            balloon(room, paper, line, 0.2, -0.985, 0.27 * s, 0.205 * s, pose === 'peek' ? [-0.12, -0.5] : [-0.16, pose === 'sleep' ? -0.76 : -0.86], false, (p) => turn.above({ ...ideas(p) }));
            balloon(room, lerpColor(paper, coat, single ? 0.12 : 0.24), line, 0.22, 0.17, 0.27 * s, 0.19 * s, [-0.06, -0.1], true, (p) => turn.below({ ...ideas(p), paper: lerpColor(paper, coat, single ? 0.12 : 0.24) }));
          } else for (const [x, y, r] of [[-0.22, -0.84, 0.026], [-0.12, -0.92, 0.04], [0.02, -1.0, 0.056]]) room.ball(lerpColor(pale, blue, 0.2), x, y, r);
        }, 0, mirror);
      }
    }
    ctx.restore();
  },
};
