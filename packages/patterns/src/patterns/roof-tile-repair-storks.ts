import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'repairs', label: 'Repairs', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'nests', label: 'Nests', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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
  /** Another head instead of a human one, with a radius of one */
  mask?: (pen: Pen) => void;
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
    if (extra.mask) extra.mask(head);
    else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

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

// ── Animals ─────────

interface Tones {
  /** Tiles, one pair for each band of the roof */
  tiles: readonly (readonly [string, string])[];
  batten: string;
  gap: string;
  wood: string;
  steel: string;
  brick: string;
  mortar: string;
  gold: string;
  leaf: string;
  leg: string;
  down: string;
  tip: string;
  wall: string;
  shade: string;
  cloths: readonly string[];
}

// ── The roof ─────────

/** One tile hangs from the origin; one unit wide and about 1.25 long */
function drawTile(pen: Pen, form: number, [color, mark]: readonly [string, string], look: number) {
  const shape = (c: Ctx) => {
    c.moveTo(-0.5, -0.4);
    c.lineTo(-0.5, 0.55);
    if (form === 0) c.bezierCurveTo(-0.48, 1.18, 0.48, 1.18, 0.5, 0.55);
    else if (form === 1) {
      c.lineTo(0, 1.1);
      c.lineTo(0.5, 0.55);
    } else {
      c.lineTo(-0.5, 0.74);
      c.quadraticCurveTo(-0.46, 1, -0.2, 1);
      c.lineTo(0.2, 1);
      c.quadraticCurveTo(0.46, 1, 0.5, 0.74);
    }
    c.lineTo(0.5, -0.4);
    c.closePath();
  };
  pen.form(color, shape, 0.07);
  if (pen.pixel < 12) return;
  if (look === 0) pen.limb(mark, [[0, 0.2], [0, 0.76]], [0.07, 0.07], 0);
  else if (look === 1) pen.disc(mark, 0, 0.6, 0.17);
  else if (look === 2) pen.clip(shape, () => pen.facet(mark, [-0.6, 0.62], [0, 1.0], [0.6, 0.62], [0.6, 1.3], [-0.6, 1.3]));
  else if (look === 3) for (const x of [-0.24, 0.24]) pen.limb(mark, [[x, 0.16], [x, 0.62]], [0.055, 0.055], 0);
  else if (look === 4) pen.arc(mark, 0.11, 0, 0.5, 0.26, 0.05 * Math.PI, 0.95 * Math.PI);
  else pen.facet(mark, [0, 0.3], [0.17, 0.56], [0, 0.82], [-0.17, 0.56]);
}

/** A loose tile lies about its middle */
const looseTile = (pen: Pen, tones: Tones, band: number, size = 0.3) => pen.at(0, -size * 0.35, size, (p) => drawTile(p, band % 3, tones.tiles[band % tones.tiles.length], band % 6));

// ── Storks look to the right and stand on y = 0. They are about 1.4 high. ─────────

interface Stand {
  head: Dot;
  /** Direction of the beak */
  beak?: number;
  open?: boolean;
  legs?: 'both' | 'one' | 'step' | 'fly' | 'sit' | ((pen: Pen) => void);
  wing?: 'folded' | 'up' | 'hand' | 'wide';
  hat?: string | null;
  shut?: boolean;
  /** Drawn with the pen at the tip of the beak */
  held?: (pen: Pen) => void;
  /** Tilt of the body */
  lean?: number;
}

function drawStork(pen: Pen, tones: Tones, { head, beak = 0.1, open = false, legs = 'both', wing = 'folded', hat = null, shut = false, held, lean = 0 }: Stand) {
  const { look } = pen;
  const leg = (points: readonly Dot[]) => {
    pen.limb(tones.leg, points, points.map((_, i) => (i === 1 ? 0.028 : 0.022)));
    const [x, y] = points[points.length - 1];
    for (const dx of [-0.05, 0.05, 0.13]) pen.line(tones.leg, 0.032, [x, y], [x + dx, y + 0.035]);
  };
  if (typeof legs === 'function') legs(pen);
  else if (legs === 'both') {
    leg([[-0.1, -0.6], [-0.13, -0.32], [-0.1, -0.03]]);
    leg([[0.02, -0.6], [0, -0.32], [0.04, -0.03]]);
  } else if (legs === 'step') {
    leg([[-0.1, -0.6], [-0.24, -0.34], [-0.26, -0.03]]);
    leg([[0.04, -0.6], [0.16, -0.36], [0.14, -0.03]]);
  } else if (legs === 'one') {
    pen.limb(tones.leg, [[0.06, -0.58], [0.2, -0.42], [0.02, -0.36]], [0.022, 0.028, 0.022]);
    leg([[-0.06, -0.6], [-0.08, -0.32], [-0.06, -0.03]]);
  } else if (legs === 'fly') for (const y of [0, 0.05]) {
    pen.limb(tones.leg, [[-0.3, -0.6 + y], [-0.62, -0.48 + y], [-0.92, -0.44 + y]], [0.022, 0.026, 0.018]);
  }
  const wide = (far: boolean) => {
    const white = far ? deep(look, tones.down, 0.16) : tones.down;
    const k = far ? 0.86 : 1;
    pen.poly(tones.tip, [[-0.1, -0.86], [-0.06 * k, -1.5 * k], [-0.2, -1.42 * k], [-0.24, -1.54 * k], [-0.36, -1.38 * k], [-0.46, -1.42 * k], [-0.5, -1.22 * k], [-0.6, -1.18 * k], [-0.5, -0.98], [-0.36, -0.72]]);
    pen.blob(white, [[0.12, -0.8], [0.1, -1.1 * k], [-0.02, -1.28 * k], [-0.22, -1.14 * k], [-0.38, -0.96], [-0.3, -0.68], [-0.06, -0.62]]);
  };
  if (wing === 'wide') pen.at(0.14, 0, 1, () => wide(true));
  pen.at(0, -0.68, 1, (p) => {
    p.poly(tones.tip, [[-0.3, -0.08], [-0.66, 0.06], [-0.58, 0.12], [-0.3, 0.1]]);
    p.blob(tones.down, [[0.28, -0.12], [0.1, -0.21], [-0.2, -0.17], [-0.5, 0.0], [-0.24, 0.16], [0.08, 0.2], [0.28, 0.08]]);
  }, lean);
  const neck: Dot = [0.2, -0.72];
  const [hx, hy] = head;
  pen.limb(tones.down, [neck, [mix(neck[0], hx, 0.45) + 0.05, mix(neck[1], hy, 0.4)], [mix(neck[0], hx, 0.8) - 0.02, mix(neck[1], hy, 0.78)], head], [0.12, 0.075, 0.058, 0.07]);
  pen.disc(tones.down, 0.14, -0.7, 0.13);
  pen.at(hx, hy, 1, (p) => {
    if (open) {
      p.poly(tones.leg, [[0.05, -0.035], [0.46, -0.1], [0.06, 0.02]]);
      p.poly(tones.leg, [[0.04, 0.0], [0.4, 0.1], [0.03, 0.055]]);
    } else p.poly(tones.leg, [[0.05, -0.045], [0.5, 0], [0.04, 0.05]]);
    p.ball(tones.down, 0, 0, 0.115, 0.1);
    if (shut) p.arc(tones.tip, 0.02, 0.02, -0.015, 0.035, 0.1, Math.PI - 0.1);
    else p.disc(tones.tip, 0.02, -0.02, 0.026, 0.032);
    if (hat) {
      p.form(hat, (c) => {
        c.moveTo(-0.13, -0.05);
        c.bezierCurveTo(-0.13, -0.21, 0.1, -0.21, 0.1, -0.05);
        c.closePath();
      });
      p.limb(hat, [[-0.14, -0.05], [0.16, -0.05]], [0.018, 0.018]);
    }
    if (held) p.at(0.44, 0, 1, held);
  }, beak);
  if (wing === 'folded') {
    pen.poly(tones.tip, [[-0.12, -0.72], [-0.62, -0.6], [-0.56, -0.56], [-0.6, -0.5], [-0.42, -0.5], [-0.12, -0.54]]);
    pen.blob(tones.down, [[0.12, -0.76], [-0.12, -0.8], [-0.36, -0.68], [-0.3, -0.6], [-0.06, -0.54], [0.1, -0.62]]);
  } else if (wing === 'hand') {
    // The wing works like an arm
    pen.poly(tones.tip, [[0.16, -0.6], [0.44, -0.56], [0.4, -0.5], [0.46, -0.44], [0.34, -0.44], [0.3, -0.38], [0.12, -0.48]]);
    pen.blob(tones.down, [[-0.12, -0.8], [0.1, -0.76], [0.26, -0.58], [0.16, -0.46], [-0.04, -0.52], [-0.16, -0.66]]);
  } else wide(false);
}

function drawChick(pen: Pen, tones: Tones, open: boolean) {
  pen.ball(tones.down, 0, 0, 0.12, 0.11);
  if (open) {
    pen.poly(tones.gold, [[0.06, -0.05], [0.25, -0.14], [0.1, 0.02]]);
    pen.poly(tones.gold, [[0.06, 0.05], [0.24, 0.08], [0.08, -0.01]]);
  } else pen.poly(tones.gold, [[0.08, -0.045], [0.26, 0], [0.08, 0.045]]);
  pen.disc(tones.tip, 0.03, -0.03, 0.022);
  for (const x of [-0.05, 0, 0.05]) pen.line(tones.tip, 0.018, [x * 0.5, -0.1], [x, -0.17]);
}

function drawNest(pen: Pen, tones: Tones, w: number) {
  const dark = deep(pen.look, tones.wood, 0.4);
  pen.form(tones.wood, (c) => {
    c.moveTo(-w, -0.2);
    c.quadraticCurveTo(-w * 0.9, 0.1, 0, 0.1);
    c.quadraticCurveTo(w * 0.9, 0.1, w, -0.2);
    c.quadraticCurveTo(0, -0.1, -w, -0.2);
  });
  for (let i = 0; i < 9; i++) {
    const x = (i / 8 - 0.5) * 1.8 * w;
    pen.limb(i % 2 ? dark : light(pen.look, tones.wood, 0.3), [[x - 0.17, -0.1 + ((i * 7) % 5) * 0.03], [x + 0.17, -0.14 + ((i * 3) % 5) * 0.04]], [0.014, 0.018], 0);
  }
  for (const s of [-1, 1]) pen.limb(dark, [[s * w * 0.8, -0.13], [s * w * 1.16, -0.24]], [0.018, 0.012], 0);
}

function drawChimney(pen: Pen, tones: Tones, w: number, h: number) {
  pen.box(tones.brick, -w / 2, -h, w, h, 0);
  const rows = Math.round(h / 0.13);
  for (let i = 1; i < rows; i++) {
    const y = -h + (i * h) / rows;
    pen.line(tones.mortar, 0.018, [-w / 2 + 0.01, y], [w / 2 - 0.01, y]);
    for (const x of [-0.25, 0.25]) pen.line(tones.mortar, 0.018, [(x + (i % 2 ? 0.12 : -0.08)) * w, y], [(x + (i % 2 ? 0.12 : -0.08)) * w, y + h / rows]);
  }
  pen.facet(tones.shade, [w * 0.2, -h], [w / 2, -h], [w / 2, 0], [w * 0.2, 0]);
  pen.box(lerpColor(tones.brick, pen.look.pale, 0.35), -w / 2 - 0.06, -h - 0.07, w + 0.12, 0.12, 0.02);
}

/** Head and shoulders of somebody at a window; the sill is y = 0 */
function drawGuest(pen: Pen, wear: Wear, x: number, size: number, face: -1 | 0 | 1, mood: Mood, hands: readonly [Dot, Dot], held?: Extras['held']) {
  pen.at(x, 0, size, (p) => drawPerson(p, wear, { hip: [0, 0.12], neck: [0, -0.24], hands, feet: [[-0.06, 0.4], [0.06, 0.4]], face, mood, arms: face ? undefined : [hands[0][1] < -0.2 ? -1 : 1, hands[1][1] < -0.2 ? 1 : -1] }, { held }), 0, false, 0.02);
}

function drawDormer(pen: Pen, tones: Tones, band: number, w: number, guests: (pen: Pen) => void) {
  const { look } = pen;
  pen.box(tones.wall, -w / 2, -0.78, w, 0.86, 0.01);
  pen.flat(deep(look, tones.gap, 0.3), -w / 2 + 0.12, -0.7, w - 0.24, 0.64, 0.02);
  pen.clip((c) => c.rect(-w / 2 - 0.3, -1.2, w + 0.6, 1.14), () => pen.at(0, -0.06, 1, guests));
  for (const s of [-1, 1]) {
    pen.box(tones.cloths[band % tones.cloths.length], s * (w / 2 + 0.02) - 0.1, -0.68, 0.2, 0.62, 0.01);
    for (const y of [-0.56, -0.42, -0.28, -0.16]) pen.line(deep(look, tones.cloths[band % tones.cloths.length], 0.4), 0.02, [s * (w / 2 + 0.02) - 0.06, y], [s * (w / 2 + 0.02) + 0.06, y]);
  }
  // Its own small roof
  const peak = w * 0.46;
  const roof: readonly Dot[] = [[-w / 2 - 0.2, -0.74], [0, -0.78 - peak], [w / 2 + 0.2, -0.74], [w / 2 + 0.12, -0.64], [0, -0.64 - peak], [-w / 2 - 0.12, -0.64]];
  pen.facet(tones.wall, [-w / 2 - 0.02, -0.7], [0, -0.68 - peak], [w / 2 + 0.02, -0.7]);
  pen.poly(tones.tiles[band % tones.tiles.length][0], roof);
  pen.ball(tones.gold, 0, -0.78 - peak, 0.05);
  pen.box(tones.wood, -w / 2 - 0.08, -0.08, w + 0.16, 0.1, 0.02);
}

const pots = (pen: Pen, tones: Tones, spots: readonly number[]) => {
  for (const x of spots) {
    for (const [dx, dy] of [[-0.07, -0.18], [0.07, -0.2], [0, -0.25]]) pen.ball(tones.leaf, x + dx, dy, 0.075, 0.06);
    for (const [dx, dy] of [[-0.06, -0.23], [0.05, -0.28], [0.1, -0.19]]) pen.disc(tones.leg, x + dx, dy, 0.035);
    pen.poly(tones.brick, [[x - 0.09, -0.15], [x + 0.09, -0.15], [x + 0.06, 0], [x - 0.06, 0]]);
  }
};

const hammer = (pen: Pen, tones: Tones) => {
  pen.limb(tones.wood, [[0, -0.14], [0, 0.26]], [0.024, 0.028]);
  pen.box(tones.steel, -0.1, -0.23, 0.24, 0.1, 0.02);
  pen.poly(tones.steel, [[-0.1, -0.23], [-0.2, -0.16], [-0.1, -0.15]]);
};

interface Scene {
  tones: Tones;
  wears: readonly Wear[];
  hats: readonly string[];
  band: number;
  /** The work is in full swing */
  busy: boolean;
  /** Somebody nests here */
  nest: boolean;
}

/** `hole` is where tiles are missing: middle and half axes */
interface Site {
  hole: readonly [number, number, number, number] | null;
  /** This side needs all the room up to the next one: 1 in front, -1 behind */
  far?: 1 | -1;
  draw: (pen: Pen, scene: Scene) => void;
}

const SITES: readonly Site[] = [
  // Lays tiles on one leg, the other holds the next one
  { hole: [0.52, 0.0, 0.5, 0.36], draw: (pen, { tones, hats, band }) => {
    drawStork(pen, tones, { head: [0.3, -1.18], beak: 0.5, hat: hats[0], legs: (p) => {
      p.limb(tones.leg, [[-0.06, -0.6], [-0.08, -0.32], [-0.06, -0.03]], [0.022, 0.028, 0.022]);
      for (const dx of [-0.05, 0.05, 0.13]) p.line(tones.leg, 0.032, [-0.06, -0.03], [-0.06 + dx, 0.005]);
      p.limb(tones.leg, [[0.06, -0.6], [0.3, -0.62], [0.52, -0.44]], [0.022, 0.028, 0.022]);
    } });
    pen.at(0.6, -0.36, 1, (p) => looseTile(p, tones, band, 0.36), 0.15);
    for (const [x, y] of [[0.52, -0.46], [0.6, -0.48]]) pen.line(tones.leg, 0.034, [0.52, -0.45], [x + 0.04, y + 0.12]);
  } },
  // A hammer in the beak
  { hole: [0.42, 0.14, 0.52, 0.32], far: 1, draw: (pen, { tones, hats, busy }) => {
    drawStork(pen, tones, { head: [0.44, busy ? -0.86 : -1.12], beak: busy ? 0.75 : 0.2, hat: hats[0], legs: 'step', held: (p) => p.at(0, 0, 1.1, (q) => hammer(q, tones), 1.2) });
    if (busy) for (const a of [-2.6, -1.9, -1.2, -0.5]) pen.line(tones.gold, 0.03, polar(0.13, a, 0.98, -0.24), polar(0.24, a, 0.98, -0.24));
    pen.line(tones.steel, 0.034, [0.98, -0.2], [0.98, -0.02]);
  } },
  // Special delivery for the wrong chimney
  { hole: null, draw: (pen, { tones, wears, nest }) => {
    pen.at(0.62, 0.12, 1, (p) => {
      drawGuest(p, wears[0], 0, 0.9, 0, 'open', [[-0.3, -0.42], [0.3, -0.42]]);
      p.at(0, 0.62, 1, (q) => drawChimney(q, tones, 0.52, 0.62));
    });
    pen.at(-0.34, -0.12, 1, (p) => {
      drawStork(p, tones, { head: [0.44, -0.86], beak: 0.12, legs: 'fly', wing: 'wide', held: (q) => {
        q.at(0, 0, 1, (b) => {
          b.limb(tones.cloths[0], [[0, 0], [0, 0.12]], [0.02, 0.05]);
          b.blob(tones.cloths[0], [[0, 0.06], [0.2, 0.18], [0.19, 0.38], [0, 0.44], [-0.19, 0.38], [-0.2, 0.18]]);
          if (nest) b.at(0.02, 0.17, 0.95, (c) => drawChick(c, tones, true));
        }, -0.12);
      } });
    });
  } },
  // The cat holds the ladder and has plans
  { hole: [0.36, -0.86, 0.4, 0.26], far: -1, draw: (pen, { tones, hats, band }) => {
    const fur = lerpColor(tones.gold, tones.wood, 0.35);
    pen.at(0.34, 0, 1, (p) => {
      for (const x of [-0.14, 0.14]) p.limb(tones.wood, [[x, 0.08], [x, -0.98]], [0.026, 0.026]);
      for (let i = 0; i < 6; i++) p.limb(light(pen.look, tones.wood, 0.25), [[-0.14, -0.06 - i * 0.17], [0.14, -0.06 - i * 0.17]], [0.02, 0.02]);
    }, 0.12);
    pen.at(0.42, -0.5, 0.78, (p) => {
      drawStork(p, tones, { head: [0.26, -1.16], beak: 0.55, hat: hats[0], legs: 'both', held: (q) => q.at(0.03, 0.06, 1, (t) => looseTile(t, tones, band, 0.3), 0.4) });
    });
    pen.at(-0.34, 0.06, 0.74, (p) => drawCat(p, fur, distinct(fur, [pen.look.ink, pen.look.pale], 90), 'reach'));
    // A plan of the nest, with the cat's own ideas
    pen.at(-0.72, 0.02, 1, (p) => {
      p.box(tones.down, -0.21, -0.34, 0.42, 0.32, 0.02);
      p.limb(tones.down, [[-0.22, -0.34], [0.22, -0.34]], [0.035, 0.035]);
      p.arc(tones.leg, 0.025, 0, -0.2, 0.09, 0, Math.PI);
      p.line(tones.leg, 0.025, [-0.12, -0.2], [0.12, -0.2]);
      for (const x of [-0.04, 0.05]) p.disc(tones.leg, x, -0.235, 0.028, 0.034);
    }, -0.12);
  } },
  // The nest itself
  { hole: null, draw: (pen, { tones, nest }) => {
    drawChimney(pen, tones, 0.62, 0.5);
    pen.at(0, -0.66, 1, (p) => {
      p.at(-0.12, 0.42, 0.92, (q) => drawStork(q, tones, { head: [-0.02, -1.2], beak: 0.42, legs: 'sit' }));
      if (nest) for (const [x, y, o] of [[0.2, -0.27, 1], [0.42, -0.22, 0], [-0.44, -0.22, 1]]) p.at(x, y, 1, (q) => drawChick(q, tones, o > 0), 0, x < 0);
      drawNest(p, tones, 0.6);
    });
  } },
  // Somebody hands out a tile
  { hole: [0.62, 0.08, 0.36, 0.26], far: -1, draw: (pen, { tones, wears, hats, band }) => {
    pen.at(-0.5, 0.06, 1, (p) => drawDormer(p, tones, band, 0.76, (q) => drawGuest(q, wears[0], -0.02, 1, 1, 'smile', [[0.12, -0.06], [0.3, -0.14]], [null, (h) => h.at(0.07, -0.02, 1, (t) => looseTile(t, tones, band + 1, 0.26), 0.3)])));
    pen.at(0.62, 0.04, 0.98, (p) => drawStork(p, tones, { head: [0.26, -1.06], beak: 0.3, open: true, hat: hats[0], legs: 'both' }), 0, true);
  } },
  // The tiler has gone for lunch, a small one tries the job
  { hole: [-0.1, -0.02, 0.62, 0.34], draw: (pen, { tones, hats, band }) => {
    pen.at(-0.52, 0.1, 1, (p) => {
      p.arc(tones.steel, 0.034, 0, -0.26, 0.12, Math.PI, TAU);
      p.box(tones.leg, -0.26, -0.26, 0.52, 0.26, 0.03);
      p.flat(tones.steel, -0.05, -0.2, 0.1, 0.07, 0.01);
      p.at(-0.16, -0.24, 0.8, (q) => hammer(q, tones), -0.25);
    });
    // Shoes, and the bread he forgot
    for (const x of [0.52, 0.72]) pen.form(tones.wood, (c) => {
      c.moveTo(x - 0.07, -0.18);
      c.lineTo(x + 0.03, -0.18);
      c.lineTo(x + 0.04, -0.08);
      c.quadraticCurveTo(x + 0.15, -0.07, x + 0.14, 0.02);
      c.lineTo(x - 0.07, 0.02);
      c.closePath();
    });
    pen.at(0.06, 0.06, 0.8, (p) => drawStork(p, tones, { head: [0.22, -1.08], beak: 0.6, legs: 'one', hat: null, held: (q) => q.at(0, 0.04, 1, (t) => looseTile(t, tones, band, 0.3), -0.5) }));
    pen.at(0.23, -0.87, 1, (p) => {
      p.ball(hats[0], 0, 0, 0.22, 0.06);
      p.form(hats[0], (c) => {
        c.moveTo(-0.13, -0.01);
        c.bezierCurveTo(-0.13, -0.2, 0.13, -0.2, 0.13, -0.01);
        c.closePath();
      });
    }, 0.1);
  } },
  // A whole pile on the head
  { hole: null, draw: (pen, { tones, band, busy }) => {
    drawStork(pen, tones, { head: [0.24, -1.12], beak: 0, legs: 'step', shut: true });
    const count = busy ? 5 : 3;
    for (let i = 0; i < count; i++) {
      const [color] = tones.tiles[(band + i) % tones.tiles.length];
      pen.box(color, 0.03 + Math.sin(i * 2.2) * 0.03, -1.29 - i * 0.085, 0.42, 0.075, 0.03);
    }
  } },
  // A bucket of mortar and a trowel
  { hole: [0.5, 0.1, 0.46, 0.32], far: 1, draw: (pen, { tones, hats, busy }) => {
    pen.at(-0.72, 0.06, 1, (p) => {
      p.arc(tones.steel, 0.024, 0, -0.26, 0.15, Math.PI, TAU);
      p.poly(tones.cloths[1 % tones.cloths.length], [[-0.18, -0.28], [0.18, -0.28], [0.14, 0], [-0.14, 0]]);
      p.ball(tones.mortar, 0, -0.28, 0.17, 0.05);
    });
    drawStork(pen, tones, { head: [0.42, -0.92], beak: 0.62, hat: hats[0], legs: 'step', wing: 'hand', held: (p) => p.at(0, 0, 1, (q) => {
      q.limb(tones.wood, [[-0.05, 0], [0.07, 0]], [0.03, 0.024]);
      q.poly(tones.steel, [[0.08, -0.03], [0.17, -0.09], [0.38, 0], [0.17, 0.09], [0.08, 0.03]]);
    }, 0.5) });
    if (busy) for (const [x, y] of [[0.92, 0.0], [0.76, 0.05], [1.06, 0.07]]) pen.ball(tones.mortar, x, y, 0.07, 0.04);
  } },
  // A family looks out and knows better
  { hole: null, draw: (pen, { tones, wears, band, nest }) => {
    pen.at(0, 0.08, 1.06, (p) => {
      drawDormer(p, tones, band, 1.12, (q) => {
        drawGuest(q, wears[0], -0.24, 0.92, 1, 'laugh', [[-0.12, -0.08], [0.2, -0.3]]);
        drawGuest(q, { ...wears[1], child: true }, 0.24, 0.84, 0, 'smile', [[-0.2, -0.03], [0.22, -0.36]]);
      });
      pots(p, tones, [-0.42, 0.44]);
      if (nest) p.at(0.02, -1.36, 0.62, (q) => {
        q.at(-0.06, 0.42, 0.95, (r) => drawStork(r, tones, { head: [0.24, -1.12], beak: 0.1, legs: 'sit', shut: true }));
        drawNest(q, tones, 0.52);
      });
    });
  } },
  // Break: one leg, a cup, no hurry
  { hole: null, draw: (pen, { tones, hats }) => {
    drawStork(pen, tones, { head: [0.22, -1.16], beak: 0.35, legs: 'one', shut: true, hat: hats[0], wing: 'hand' });
    pen.at(0.5, -0.56, 1, (p) => {
      p.arc(tones.gold, 0.035, 0.12, -0.02, 0.055, -Math.PI / 2, Math.PI / 2);
      p.box(tones.gold, -0.1, -0.12, 0.2, 0.2, [0.01, 0.01, 0.06, 0.06]);
      for (const x of [-0.04, 0.05]) p.curve(tones.down, 0.022, [[x, -0.18], [x + 0.03, -0.24], [x - 0.01, -0.3], [x + 0.02, -0.37]]);
    });
  } },
  // Two of them and one line that must be straight
  { hole: [0, 0.12, 0.6, 0.26], draw: (pen, { tones, hats, busy }) => {
    pen.at(-0.64, 0, 0.92, (p) => drawStork(p, tones, { head: [0.24, -1.04], beak: 0.5, hat: hats[0], legs: 'both' }));
    pen.at(0.64, 0, 0.92, (p) => drawStork(p, tones, { head: [0.24, -1.04], beak: 0.5, hat: hats[1], legs: 'one' }), 0, true);
    pen.curve(tones.gold, 0.028, [[-0.05, -0.76], [0, busy ? -0.76 : -0.6], [0.05, -0.76]]);
    pen.line(tones.gold, 0.02, [0, -0.7], [0, -0.3]);
    pen.poly(tones.steel, [[-0.05, -0.3], [0.05, -0.3], [0, -0.14]]);
  } },
];

const ACROSS = 2.5;
const DOWN = 1.95;

// scheme-mode: semantic — foregrounds become bands of roof tiles, storks stay pale and dark
export const roofTileRepairStorks: PatternGenerator = {
  name: 'roof-tile-repair-storks',
  displayName: 'Roof Tile Repair Storks',
  description:
    'Storks in helmets repair the patterned tile roof they nest on: one lays tiles on one leg, one has a hammer in its beak, a chick is delivered to the wrong chimney, and a cat holds the ladder and has plans.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const repairs = getParam(options, paramDefs, 'repairs');
    const nests = getParam(options, paramDefs, 'nests');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 88);
    const [slideX, slideY, first, stride, hue, order] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const tileAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = single ? [0.36, 0.5, 0.64].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const level = night ? 0.36 : 0.44;
    const roofTones = [near(look, 12, level), near(look, 30, level + 0.08), near(look, 4, level - 0.08), ...colors.map((color, i) => toned(look, color, level + [0.02, 0.09, -0.06][i % 3]))];
    const tones: Tones = {
      tiles: [0, 3, 1, 4, 2, 5].map((i) => {
        const color = roofTones[i % roofTones.length];
        return [color, i % 2 ? lerpColor(color, pale, 0.42) : deep(look, color, 0.42)];
      }),
      batten: near(look, 34, night ? 0.5 : 0.62),
      gap: toned(look, near(look, 26, 0.3), night ? 0.12 : 0.2),
      wood: near(look, 30, night ? 0.5 : 0.46),
      steel: lerpColor(ink, pale, 0.66),
      brick: near(look, 10, night ? 0.5 : 0.56),
      mortar: lerpColor(near(look, 40, 0.86), pale, 0.4),
      gold: near(look, 46, 0.78),
      leaf: near(look, 130, night ? 0.56 : 0.48),
      leg: near(look, 6, night ? 0.6 : 0.5),
      down: pale,
      tip: ink,
      wall: lerpColor(near(look, 44, 0.84), pale, 0.45),
      shade: withAlpha(ink, night ? 0.34 : 0.26),
      cloths: colors.map((color, i) => toned(look, color, 0.6 + [0, 0.12, -0.08][i % 3])),
    };
    const offY = (slideY - 0.5) * DOWN;
    const offX = (slideX - 0.5) * ACROSS;
    const step = pick([1, 5, 7, 11], stride);
    const [r0, r1] = [Math.floor((-halfY - offY - 0.5) / DOWN), Math.ceil((halfY - offY + 1.7) / DOWN)];
    interface Cell { x: number; y: number; row: number; col: number; site: Site; works: number; mirror: boolean }
    const cells: Cell[] = [];
    for (let row = r0; row <= r1; row++) {
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      for (let col = Math.floor((-halfX - shift) / ACROSS) - 1; col <= Math.ceil((halfX - shift) / ACROSS) + 1; col++) {
        const [flip, works] = rolls(placeAt(row, col), 2);
        const x = shift + col * ACROSS;
        if (x < -halfX - 1.5 || x > halfX + 1.5) continue;
        cells.push({ x, y: offY + row * DOWN + 0.5, row, col, site: SITES[wrap(col * step + row * 5 + Math.floor(first * SITES.length), SITES.length)], works, mirror: flip < 0.5 });
      }
    }

    // ── Battens first, then the tiles from the eaves up: each row lies on the one below
    pen.flat(tones.gap, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const wide = 0.34 * tileSize;
    const long = 0.26 * tileSize;
    const [t0, t1] = [Math.floor((-halfY - offY) / long) - 2, Math.ceil((halfY - offY) / long) + 1];
    for (let i = t0; i <= t1; i++) pen.box(tones.batten, -halfX - 0.2, offY + i * long, halfX * 2 + 0.4, long * 0.36, 0, 0.012);
    for (let x = Math.floor((-halfX - offX) / 0.7) - 1; x * 0.7 + offX < halfX + 0.2; x++) {
      const at = offX + x * 0.7;
      if (cells.some(({ site }) => site.hole)) for (let i = t0; i <= t1; i++) if (unit > 60) pen.disc(deep(look, tones.batten, 0.6), at, offY + (i + 0.18) * long, 0.02);
    }
    const missing = (x: number, y: number, roll: number) => cells.some((cell) => {
      if (!cell.site.hole || Math.abs(cell.x - x) > 1.3 || Math.abs(cell.y - y) > 1.4) return false;
      const [hx, hy, a, b] = cell.site.hole;
      const size = 0.5 + repairs * 0.95;
      return Math.hypot((x - cell.x - (cell.mirror ? -hx : hx)) / a, (y - cell.y - hy) / b) < size * (0.88 + roll * 0.24);
    });
    for (let i = t1; i >= t0; i--) {
      const y = offY + i * long;
      const band = wrap(Math.floor(i / 3) + Math.floor(order * 6), 6);
      const shift = offX + wrap(i, 2) * wide * 0.5;
      for (let k = Math.floor((-halfX - shift) / wide) - 1; k * wide + shift < halfX + wide; k++) {
        const x = shift + k * wide;
        const [a, b, c] = rolls(tileAt(i, k), 3);
        if (missing(x, y + long * 0.5, a)) continue;
        const [color, mark] = tones.tiles[band];
        const old = b < 0.16 ? deep(look, color, 0.14) : b > 0.88 ? lerpColor(color, pale, 0.12) : color;
        pen.at(x, y, wide, (p) => {
          p.flat(tones.shade, -0.46, 0.3, 0.96, 0.96, [0, 0, 0.44, 0.44]);
          drawTile(p, band % 3, [old, mark], band);
        }, (c - 0.5) * (c > 0.94 ? 0.5 : 0.04));
      }
    }

    // ── Who works here
    const helmets = [tones.gold, ...tones.cloths];
    for (const { x, y, row, col, site, works, mirror } of cells) {
      const [nest, a, b, c, d] = rolls(placeAt(row, col, 1), 5);
      const px = x + ACROSS * 0.5;
      const next = cells.find((cell) => cell.row === row && cell.col === col + 1);
      const taken = site.far === (mirror ? -1 : 1) || (next && next.site.far === (next.mirror ? 1 : -1));
      const guest = wearOf(look, wearAt(row, col, 2), tones.gap, tones.cloths);
      if (!taken && px > -halfX - 0.5 && px < halfX + 0.5) pen.at(px, y - 0.1 + (c - 0.5) * 0.1, 1, (p) => {
        // A skylight, open or shut
        const w = 0.5;
        p.flat(tones.shade, -w / 2 + 0.05, -0.5, w + 0.06, 0.66, 0.03);
        p.box(tones.wood, -w / 2 - 0.05, -0.56, w + 0.1, 0.66, 0.03);
        p.flat(deep(look, tones.gap, 0.3), -w / 2, -0.5, w, 0.54);
        if (d < 0.62) {
          p.clip((q) => q.rect(-w, -1, w * 2, 1.04), () => p.at(0, 0.02, 1, (q) => drawGuest(q, guest, 0, 0.88, 0, pick(['smile', 'open', 'laugh', 'shut'] as const, a), b < 0.5 ? [[-0.16, -0.02], [0.16, -0.02]] : [[-0.16, -0.02], [0.24, -0.4]])));
          p.box(tones.wood, -w / 2 - 0.05, 0.02, w + 0.1, 0.08, 0.02);
        } else {
          const glass = near(look, 205, night ? 0.62 : 0.78);
          p.flat(d < 0.8 ? tones.gold : glass, -w / 2, -0.5, w, 0.54);
          p.facet(lerpColor(d < 0.8 ? tones.gold : glass, pale, 0.5), [-0.2, -0.1], [0.04, -0.5], [0.16, -0.5], [-0.2, 0.02]);
          for (const line of [[[0, -0.5], [0, 0.04]], [[-w / 2, -0.23], [w / 2, -0.23]]] as [Dot, Dot][]) p.line(tones.wood, 0.045, ...line);
        }
        // The young ones have moved out, but not far
        if (1 - nest < nests * 0.9) p.at(0, -0.62, 0.74, (q) => {
          for (const [cx, open] of [[-0.16, true], [0.14, c < 0.5]] as const) q.at(cx, -0.22, 1, (r) => drawChick(r, tones, open), 0, cx < 0);
          drawNest(q, tones, 0.36);
        });
      });
      const s = mirror ? -1 : 1;
      pen.disc(tones.shade, x + 0.12, y + 0.05, 0.62, 0.075);
      const hats = [helmets[Math.floor(a * helmets.length)], helmets[(Math.floor(a * helmets.length) + 1) % helmets.length]];
      const wears = [0, 1].map((i) => wearOf(look, wearAt(row, col, i), tones.gap, tones.cloths));
      pen.at(x - s * 0.06, y, 1.12, (p) => site.draw(p, { tones, wears, hats, band: Math.floor(hue * 6) + wrap(col, 3) + 1, busy: works < repairs, nest: nest < nests }), 0, mirror);
    }
    ctx.restore();
  },
};
