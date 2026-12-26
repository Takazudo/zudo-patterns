import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'peelSize', label: 'Peel Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'curl', label: 'Curl (loose to tight)', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'contest', label: 'Contest', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** A colour that is only changed when it is darker or brighter than this range */
function within(look: Look, color: string, low: number, high: number): string {
  const span = Math.log(lightness(look.pale) / lightness(look.ink));
  if (span < 0.05) return color;
  const now = Math.log(lightness(color) / lightness(look.ink)) / span;
  return now < low ? toned(look, color, low) : now > high ? toned(look, color, high) : color;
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
  /** Draws the arms alone, for hands that lie on something in front of the body */
  armsOnly?: boolean;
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
  else if (style === 1) pen.blob(hair, front ? [[0, -1.15], [1.05, -0.7], [1.2, 0.5], [1.05, 1.5], [0.66, 1.3], [0.5, 0.5], [-0.5, 0.5], [-0.66, 1.3], [-1.05, 1.5], [-1.2, 0.5], [-1.05, -0.7]] : [[-0.1, -1.12], [-1.05, -0.7], [-1.35, 0.3], [-1.3, 1.4], [-0.55, 1.45], [0, 0.8]]);
  else if (style === 7) pen.blob(hair, front ? [[0, -1.15], [1.1, -0.6], [1.15, 0.6], [0.7, 0.95], [0.45, 0.5], [-0.45, 0.5], [-0.7, 0.95], [-1.15, 0.6], [-1.1, -0.6]] : [[-0.1, -1.12], [-1.1, -0.6], [-1.22, 0.5], [-0.7, 0.95], [0, 0.7]]);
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

/** A hand that points along x: open with four fingers, or closed round something */
function drawHand(pen: Pen, skin: string, x: number, y: number, r: number, turn: number, thumbUp: boolean, closed = false) {
  pen.at(x, y, r, (p) => {
    const s = thumbUp ? -1 : 1;
    if (p.pixel < 3.4) {
      p.ball(skin, 0.3, 0, 1.15, 0.9);
      return;
    }
    if (closed) {
      p.ball(skin, 0.35, 0, 1.12, 1.05);
      p.limb(skin, [[-0.1, s * 0.7], [0.75, s * 0.85]], [0.34, 0.3]);
      for (const k of [-0.42, 0, 0.42]) p.line(deep(p.look, skin, 0.5), 0.12, [0.75, k - s * 0.12], [1.4, k - s * 0.12]);
      return;
    }
    p.limb(skin, [[0, s * 0.5], [0.55, s * 1.15], [1.0, s * 1.3]], [0.4, 0.3, 0.24]);
    for (const k of [0, 1, 2, 3]) p.limb(skin, [[0.4, -0.58 + k * 0.39], [k === 0 || k === 3 ? 1.55 : 1.9, -0.74 + k * 0.49]], [0.27, 0.22]);
    p.disc(skin, 0.28, 0, 0.98, 0.84);
  }, turn, false, 0.17);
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
    const outward = ([1, -1] as const).map((bend) => elbow(start, hands[i], 0.168, 0.162, bend)).sort((a, b) => side * (b[0] - a[0]))[0];
    const joint = front && !pose.arms ? outward : elbow(start, hands[i], 0.168, 0.162, arms[i]);
    const tone = i || front ? top : deep(look, top, 0.16);
    pen.limb(skin, [start, joint, hands[i]], [0.036 * thin, 0.03 * thin, 0.022 * thin]);
    if (sleeve > 0) pen.limb(tone, sleeve > 0.6 ? [start, joint, between(joint, hands[i], sleeve * 0.82)] : [start, between(start, joint, sleeve * 1.7)], [0.046 * thin, 0.038 * thin, 0.034 * thin]);
    const held = extra.held?.[i];
    drawHand(pen, skin, hands[i][0], hands[i][1], 0.029 * (wear.child ? 1.1 : 1), Math.atan2(hands[i][1] - joint[1], hands[i][0] - joint[0]), side * (front ? 1 : way) > 0, held !== undefined && held !== null);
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

  if (extra.armsOnly) {
    arm(0);
    arm(1);
    return;
  }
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

// ── Peels ─────────

interface Zest {
  /** The bright outside, the pale inside and their edge */
  skin: string;
  pith: string;
  edge: string;
  flesh: string;
}

/** One stretch of a peel between two edges, with its outside or its inside to us */
function drawStretch(pen: Pen, zest: Zest, one: readonly Dot[], two: readonly Dot[], outside: boolean, w: number, flip = false) {
  const { ctx, look, pixel } = pen;
  const run = (points: readonly Dot[]) => points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
  const along = (share: number) => one.map((point, i) => between(point, two[i], share));
  const tone = outside ? zest.skin : zest.pith;
  ctx.fillStyle = tone;
  ctx.beginPath();
  run([...one, ...[...two].reverse()]);
  ctx.fill();
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  const band = (color: string, share: number, thick: number, from = 1, to = one.length - 1) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(w * thick, 0.6 / pixel);
    ctx.beginPath();
    run(along(share).slice(from, to));
    ctx.stroke();
  };
  if (w * pixel > 4) {
    if (outside) {
      band(deep(look, zest.skin, 0.2), flip ? 0.16 : 0.84, 0.3);
      band(zest.pith, flip ? 0.95 : 0.05, 0.1);
      const third = Math.floor(one.length * 0.26);
      if (one.length > 6) band(light(look, zest.skin, 0.62), flip ? 0.68 : 0.32, 0.13, third, third + Math.ceil(one.length * 0.3));
    } else {
      band(lerpColor(zest.pith, zest.skin, 0.34), flip ? 0.8 : 0.2, 0.36);
      band(zest.skin, flip ? 0.05 : 0.95, 0.09);
    }
  }
  if (outside && w * pixel > 11) for (let i = 1; i < one.length - 1; i += 2) for (const k of [0.4, 0.66]) pen.disc(deep(look, zest.skin, 0.22), ...between(one[i], two[i], k + (i % 4 ? 0.06 : -0.06)), w * 0.028);
  ctx.strokeStyle = zest.edge;
  ctx.lineWidth = Math.max(0.011, 1.1 / pixel);
  ctx.beginPath();
  run([...one, ...[...two].reverse()]);
  ctx.closePath();
  ctx.stroke();
}

interface Coil {
  /** The line that the peel winds around */
  axis: readonly Dot[];
  turns: number;
  /** Radius and width of the band along the axis, from 0 to 1 */
  radius: (t: number) => number;
  width: (t: number) => number;
  /** How far we look down on the turns */
  tilt?: number;
  phase?: number;
}

/** A band that winds round a line: far halves show the inside, near halves the outside */
function drawCoil(pen: Pen, zest: Zest, { axis, turns, radius, width, tilt = 0.34, phase = 0 }: Coil) {
  const spots = sampleLimb(axis, [1], 16);
  const at = (t: number) => {
    const u = Math.max(0, Math.min(1, t)) * (spots.length - 1);
    const i = Math.min(spots.length - 2, Math.floor(u));
    const [a, b] = [spots[i], spots[i + 1]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    return [mix(a[0], b[0], u - i), mix(a[1], b[1], u - i), Math.cos(turn), Math.sin(turn)] as const;
  };
  const steps = pen.pixel > 160 ? 12 : 8;
  // The free end always lies in front
  const wanted = Math.max(1, Math.round(turns * 2));
  const halves = Math.sin((wanted - 0.5 + phase) * Math.PI) > 0 ? wanted : wanted + 1;
  const parts: { one: Dot[]; two: Dot[]; near: boolean; w: number }[] = [];
  for (let k = 0; k < halves; k++) {
    const [one, two]: [Dot[], Dot[]] = [[], []];
    let widest = 0;
    for (let i = 0; i <= steps; i++) {
      const t = (k + i / steps) / halves;
      const angle = (k + i / steps + phase) * Math.PI;
      const [x, y, tx, ty] = at(t);
      const [r, w] = [radius(t), width(t)];
      widest = Math.max(widest, w);
      const [side, front] = [Math.cos(angle) * r, Math.sin(angle) * r * tilt];
      const [cx, cy] = [x + ty * side + tx * front, y - tx * side + ty * front];
      one.push([cx - tx * w * 0.5, cy - ty * w * 0.5]);
      two.push([cx + tx * w * 0.5, cy + ty * w * 0.5]);
    }
    parts.push({ one, two, near: Math.sin((k + 0.5 + phase) * Math.PI) > 0, w: widest });
  }
  for (const near of [false, true]) for (const part of parts) if (part.near === near) drawStretch(pen, zest, part.one, part.two, near, part.w);
}

/** A band along a free line that turns over some times on its way */
function drawBand(pen: Pen, zest: Zest, line: readonly Dot[], w: number, twists: number, start = 0.25, tips: readonly [number, number] = [1, 0.1]) {
  const spots = sampleLimb(line, [1], 12);
  const last = spots.length - 1;
  let [one, two]: [Dot[], Dot[]] = [[], []];
  let face = 0;
  const flush = () => {
    if (one.length > 1) drawStretch(pen, zest, one, two, face > 0, w, face < 0);
  };
  spots.forEach(([x, y], i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const t = i / last;
    const roll = Math.cos((start + t * twists) * Math.PI);
    const slim = mix(tips[0], 1, Math.min(1, t / 0.12)) * mix(tips[1], 1, Math.min(1, (1 - t) / 0.18));
    const half = (Math.sign(roll) || 1) * Math.max(0.2, Math.abs(roll) ** 0.6) * w * 0.5 * slim;
    const now = Math.sign(half);
    const next: [Dot, Dot] = [[x + Math.sin(turn) * half, y - Math.cos(turn) * half], [x - Math.sin(turn) * half, y + Math.cos(turn) * half]];
    if (face !== 0 && now !== face) {
      const middle = between(next[0], next[1], 0.5);
      one.push(middle);
      two.push(middle);
      flush();
      [one, two] = [[middle], [middle]];
    }
    face = now;
    one.push(next[0]);
    two.push(next[1]);
  });
  flush();
}

/** An orange that has lost its peel up to a certain height, from 0 (all of it) to 1 (whole) */
function drawOrange(pen: Pen, zest: Zest, x: number, y: number, r: number, left: number, turn = 0) {
  pen.at(x, y, r, (p) => {
    p.ball(zest.flesh, 0, 0, 1);
    p.clip((c) => c.arc(0, 0, 1, 0, TAU), () => {
      for (const s of [-1, 1]) for (const k of [0.32, 0.78]) p.stroke(zest.pith, 0.1, (c) => c.ellipse(0, 0, k, 1.02, 0, s < 0 ? Math.PI / 2 : -Math.PI / 2, s < 0 ? Math.PI * 1.5 : Math.PI / 2));
      p.disc(withAlpha(p.look.ink, 0.14), 0.42, 0.5, 0.9, 0.7);
      if (left > 0) {
        const low = -1 + left * 2;
        p.form(zest.skin, (c) => {
          c.moveTo(-1.2, -1.3);
          c.lineTo(1.2, -1.3);
          c.lineTo(1.2, low - 0.16);
          c.quadraticCurveTo(0, low + 0.46, -1.2, low + 0.04);
          c.closePath();
        }, 0.08, zest.edge);
        p.stroke(zest.pith, 0.09, (c) => {
          c.moveTo(1.2, low - 0.2);
          c.quadraticCurveTo(0, low + 0.4, -1.2, low);
        });
        p.disc(light(p.look, zest.skin, 0.55), -0.4, -0.52, 0.2, 0.12, -0.5);
      }
    });
    if (left > 0) p.blob(near(p.look, 130, 0.46), [[-0.12, -0.96], [0.04, -1.12], [0.42, -1.3], [0.32, -1.02], [0.08, -0.9]], 0.06);
  }, turn, false, 0.1);
}
const half = (pen: Pen, zest: Zest, x: number, y: number, r: number, turn = 0) => pen.at(x, y, r, (p) => {
  p.ball(zest.skin, 0, 0, 1);
  p.disc(zest.pith, 0, 0, 0.88);
  for (let i = 0; i < 8; i++) p.form(zest.flesh, (c) => {
    const a = (i / 8) * TAU;
    c.moveTo(...polar(0.16, a + 0.39));
    c.lineTo(...polar(0.72, a + 0.1));
    c.quadraticCurveTo(...polar(0.86, a + 0.39), ...polar(0.72, a + 0.68));
    c.closePath();
  }, 0);
}, turn, false, 0.1);

// ── The contest. A row is a wall, people behind a long table, its cloth and the floor. ─────────

interface Hall {
  pen: Pen;
  look: Look;
  zest: Zest;
  size: number;
  /** 0.7 to 1.3 times as many turns */
  curl: number;
  busy: number;
  paints: readonly string[];
  roll: number;
  /** Clothes for a person of this scene */
  wear: (k: number) => Wear;
  metal: string;
}
interface Peeler {
  x: number;
  hands: readonly [Dot, Dot];
  mood?: Mood;
  nod?: number;
  face?: -1 | 0 | 1;
  hat?: Hat;
  style?: number;
  child?: boolean;
  chest?: (pen: Pen, zest: Zest) => void;
  head?: (pen: Pen, zest: Zest) => void;
}
interface Scene {
  peelers: readonly Peeler[];
  wall?: (hall: Hall) => void;
  /** In front of the table and its cloth, below the hands */
  draw: (hall: Hall) => void;
  /** Leaves room for guests on the floor */
  floor?: boolean;
}
const CLOTH = 0.8;
const around = (x: number, y = -0.03, r = 0.1): [Dot, Dot] => [[x - r, y + 0.02], [x + r, y - 0.01]];
const grown = (t: number, at = 0.16) => Math.min(1, t / at) ** 0.8;
const pointed = (t: number, at = 0.12) => Math.min(1, (1 - t) / at) ** 0.7;

function mouse(pen: Pen, fur: string, x: number, y: number, size: number, turn: number) {
  pen.at(x, y, size, (p) => {
    const pink = lerpColor(fur, near(p.look, 355, 0.7), 0.5);
    p.curve(deep(p.look, fur, 0.3), 0.1, [[-0.6, -0.25], [-1.1, -0.3], [-1.4, -0.8], [-1.1, -1.1]]);
    p.blob(fur, [[-0.7, 0], [-0.62, -0.5], [-0.1, -0.72], [0.4, -0.6], [0.7, -0.9], [1.3, -0.52], [0.9, -0.2], [0.5, 0]]);
    p.ball(fur, 0.56, -1.0, 0.3);
    p.disc(pink, 0.56, -1.0, 0.17);
    p.disc(p.look.ink, 0.92, -0.66, 0.07);
    p.ball(pink, 1.3, -0.52, 0.09);
    for (const k of [-0.3, 0.35]) p.limb(fur, [[k, -0.1], [k + 0.16, 0.08]], [0.1, 0.09]);
  }, turn, false, 0.09);
}
function cat(pen: Pen, fur: string, mark: string, x: number, y: number, size: number, mirror: boolean) {
  pen.at(x, y, size, (p) => {
    const { look } = p;
    const line = distinct(fur, [look.ink, look.pale], 90);
    p.limb(fur, [[-0.28, -0.12], [-0.62, -0.08], [-0.78, -0.34], [-0.66, -0.56]], [0.07, 0.07, 0.065, 0.04]);
    p.blob(fur, [[0.04, -0.86], [0.24, -0.5], [0.3, -0.12], [0.18, 0], [-0.3, 0], [-0.4, -0.2], [-0.28, -0.56]]);
    for (const k of [0, 1, 2]) p.limb(mark, [[-0.4 + k * 0.03, -0.16 - k * 0.17], [-0.16, -0.2 - k * 0.16]], [0.035, 0.008], 0);
    p.limb(fur, [[0.1, -0.4], [0.13, -0.2], [0.12, -0.03]], [0.075, 0.065, 0.06]);
    p.limb(fur, [[0.14, -0.56], [0.36, -0.7], [0.44, -0.98]], [0.08, 0.068, 0.062]);
    p.ball(light(look, fur, 0.5), 0.45, -1.02, 0.07);
    p.disc(light(look, fur, 0.5), 0.17, -0.02, 0.09, 0.05);
    p.at(0.08, -0.98, 0.25, (h) => {
      for (const s of [-1, 1]) {
        h.poly(fur, [[s * 0.95, -0.1], [s * 0.94, -1.16], [s * 0.2, -0.78]]);
        h.poly(lerpColor(fur, near(look, 355, 0.7), 0.6), [[s * 0.8, -0.42], [s * 0.82, -0.9], [s * 0.42, -0.74]], 0);
      }
      h.blob(fur, [[0, -0.86], [0.62, -0.74], [1.06, -0.1], [0.82, 0.6], [0, 0.8], [-0.82, 0.6], [-1.06, -0.1], [-0.62, -0.74]]);
      for (const k of [-0.26, 0, 0.26]) h.limb(mark, [[k * 1.2, -0.84], [k * 0.8, -0.44]], [0.09, 0.03], 0);
      h.disc(light(look, fur, 0.5), 0.14, 0.38, 0.42, 0.28);
      for (const s of [-1, 1]) {
        h.disc(line, 0.14 + s * 0.42, -0.1, 0.11, 0.16);
        for (const k of [0, 0.16]) h.line(line, 0.035, [0.14 + s * 0.5, 0.3 + k], [0.14 + s * 1.2, 0.2 + k * 1.7]);
      }
      h.ball(near(look, 355, 0.55), 0.14, 0.2, 0.09, 0.07);
      h.curve(line, 0.06, [[-0.08, 0.38], [0.04, 0.46], [0.14, 0.32], [0.24, 0.46], [0.36, 0.38]]);
    }, 0.16, false, 0.08);
  }, 0, mirror, 0.026);
}

const SCENES: readonly Scene[] = [
  { // The favourite: in one piece down to the floor
    peelers: [{ x: 0, hands: around(0), mood: 'puff', nod: 0.12 }],
    floor: true,
    draw: ({ pen, zest, size, curl }) => {
      drawCoil(pen, zest, { axis: [[0.03, 0.02], [0.07, 0.3], [0.0, 0.56], [0.05, 0.86]], turns: 6 * curl, radius: (t) => 0.13 * size * grown(t), width: (t) => 0.082 * size * grown(t, 0.06) * pointed(t) });
      drawOrange(pen, zest, 0, -0.03, 0.095, 0.42, -0.2);
    },
  },
  { // It gets wider and wider
    peelers: [{ x: 0, hands: around(0), mood: 'smile', nod: -0.1 }],
    floor: true,
    draw: ({ pen, zest, size, curl }) => {
      drawCoil(pen, zest, { axis: [[0, 0.03], [-0.03, 0.4], [0.02, 0.8]], turns: 5 * curl, radius: (t) => (0.035 + 0.24 * t) * Math.min(1.25, size), width: (t) => (0.055 + 0.045 * t) * size * pointed(t, 0.08) });
      drawOrange(pen, zest, 0, -0.03, 0.095, 0.7, 0.2);
    },
  },
  { // The boy has made a spring
    peelers: [{ x: -0.32, hands: [[-0.52, -0.27], [-0.12, -0.27]], mood: 'open', style: 2 }],
    draw: ({ pen, zest, size, curl, wear }) => {
      const top = 0.36;
      pen.disc(withAlpha(pen.look.ink, 0.25), 0.18, 0.93, 0.24, 0.04);
      drawCoil(pen, zest, { axis: [[0.18, 0.91], [0.2, 0.64], [0.18, top]], turns: 5.4 * curl, radius: () => 0.15 * size, width: (t) => 0.06 * size * Math.min(grown(t, 0.08), 1), tilt: 0.3 });
      const kid = { ...wear(5), child: true, legs: 'shorts' as const, hat: 'none' as const };
      pen.at(0.18, top + 0.44, 0.7, (p) => drawPerson(p, kid, { hip: [0, -0.62], neck: [0, -0.92], hands: [[-0.3, -1.12], [0.3, -1.1]], feet: [[-0.2, -0.36], [0.2, -0.36]], face: 0, mood: 'laugh' }), 0, false, 0.022);
      for (const s of [-1, 1]) for (const k of [0, 1]) pen.arc(zest.pith, 0.012, 0.18 + s * (0.25 + k * 0.05), 0.62, 0.1, s < 0 ? Math.PI * 0.75 : -Math.PI * 0.25, s < 0 ? Math.PI * 1.25 : Math.PI * 0.25);
    },
  },
  { // Grandfather has made a snail
    peelers: [{ x: 0, hands: [[-0.27, 0.0], [0.3, 0.0]], mood: 'shut', style: 6 }],
    floor: true,
    draw: ({ pen, look, zest, size }) => {
      pen.at(-0.02, 0.02, 1.02 * Math.min(1.12, size * 0.85), (p) => {
        p.limb(zest.pith, [[-0.3, -0.02], [0, -0.035], [0.2, -0.04], [0.29, -0.16]], [0.012, 0.036, 0.042, 0.04]);
        for (const s of [0, 1]) {
          p.line(deep(look, zest.pith, 0.6), 0.013, [0.29 + s * 0.022, -0.19], [0.28 + s * 0.08, -0.28]);
          p.ball(zest.skin, 0.28 + s * 0.08, -0.285, 0.017);
        }
        p.disc(look.ink, 0.305, -0.17, 0.009);
        p.arc(look.ink, 0.008, 0.31, -0.15, 0.018, 0.2, 2);
        // The house is one long peel, rolled up
        const roll = Array.from({ length: 26 }, (_, i): Dot => polar(0.012 + i * 0.0062, 1.2 + i * 0.62, -0.03, -0.18));
        p.ball(zest.edge, -0.03, -0.18, 0.17);
        p.limb(zest.skin, roll, roll.map((_, i) => 0.012 + i * 0.0011));
        p.curve(zest.pith, 0.013, roll.map(([x, y], i): Dot => [x + (x + 0.03) * 0.06 * (i > 8 ? 1 : 0), y + (y + 0.18) * 0.06 * (i > 8 ? 1 : 0)]).slice(4));
      });
      half(pen, zest, -0.36, -0.02, 0.055);
      drawBand(pen, zest, [[0.38, 0.03], [0.42, 0.16], [0.3, 0.3], [0.38, 0.48], [0.3, 0.62]], 0.07 * size, 3);
      for (const [x, y, s] of [[-0.26, 0.36, 1.7], [0.02, 0.56, 1.25], [-0.36, 0.68, 1.1]]) pen.at(x, y, s, (r) => {
        r.ball(light(look, zest.skin, 0.3), 0, 0, 0.055);
        r.curve(zest.edge, 0.013, Array.from({ length: 9 }, (_, i): Dot => polar(0.008 + i * 0.0045, i * 0.9)));
      });
    },
  },
  { // Out of the window and down to the street
    peelers: [{ x: -0.26, hands: around(-0.26), mood: 'open', face: 1 }],
    floor: true,
    wall: ({ pen, look, paints, wear }) => {
      const sky = look.night ? deep(look, near(look, 215, 0.4), 0.4) : lerpColor(near(look, 205, 0.72), look.pale, 0.35);
      pen.box(look.pale, 0.02, -0.62, 0.5, 0.52, 0.02);
      pen.clip((c) => c.rect(0.05, -0.59, 0.44, 0.44), () => {
        pen.flat(sky, 0, -0.6, 0.6, 0.5);
        for (const [x, h, k] of [[0.05, 0.2, 0], [0.19, 0.27, 1], [0.35, 0.17, 2]]) {
          pen.box(within(look, paints[(k + 1) % paints.length], 0.5, 0.7), x, -0.2 - h, 0.13, h + 0.1, 0, 0.01);
          pen.poly(within(look, paints[k % paints.length], 0.3, 0.5), [[x - 0.015, -0.2 - h], [x + 0.065, -0.28 - h], [x + 0.145, -0.2 - h]], 0.01);
          pen.flat(look.night ? near(look, 48, 0.8) : look.pale, x + 0.04, -0.15 - h, 0.045, 0.05);
        }
        pen.flat(lerpColor(look.ink, look.pale, 0.55), 0, -0.2, 0.6, 0.1);
        const passer = { ...wear(6), hat: 'top' as const };
        pen.at(0.42, -0.11, 0.3, (p) => drawPerson(p, passer, { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.3, -0.6], [-0.26, -0.72]], feet: [[-0.12, 0], [0.1, 0]], face: -1, mood: 'open' }), 0, false, 0.05);
      });
      pen.stroke(look.pale, 0.022, (c) => c.rect(0.05, -0.59, 0.44, 0.44));
    },
    draw: ({ pen, zest, size, paints }) => {
      drawBand(pen, zest, [[-0.22, 0.0], [-0.06, 0.05], [0.06, -0.06], [0.16, -0.13], [0.16, -0.3], [0.25, -0.24], [0.34, -0.29]], 0.075 * size, 3.2, 0.1);
      pen.box(light(pen.look, paints[0], 0.4), 0.0, -0.12, 0.54, 0.035, 0.008);
      drawBand(pen, zest, [[-0.22, 0.0], [-0.06, 0.05], [0.06, -0.06], [0.16, -0.14]], 0.075 * size, 1.55, 0.1, [1, 1]);
      drawOrange(pen, zest, -0.26, -0.03, 0.095, 0.3, 0.3);
      half(pen, zest, 0.36, 0.02, 0.05);
    },
  },
  { // A cat waits below
    peelers: [{ x: -0.05, hands: around(-0.05), mood: 'smile', nod: 0.16 }],
    draw: ({ pen, look, zest, size, curl, roll }) => {
      drawCoil(pen, zest, { axis: [[-0.02, 0.02], [0.02, 0.2], [0.12, 0.36], [0.2, 0.5]], turns: 4.5 * curl, radius: (t) => 0.105 * size * grown(t) * mix(1, 0.7, t), width: (t) => 0.07 * size * pointed(t, 0.2) });
      drawOrange(pen, zest, -0.05, -0.03, 0.095, 0.55, 0);
      const fur = pick([lerpColor(look.ink, look.pale, 0.14), lerpColor(look.ink, look.pale, 0.64), light(look, near(look, 30, 0.6), 0.4)], roll);
      pen.disc(withAlpha(look.ink, 0.25), -0.14, 0.93, 0.27, 0.035);
      cat(pen, fur, distinct(fur, [lerpColor(fur, look.ink, 0.45), lerpColor(fur, look.pale, 0.35)], 40), -0.12, 0.93, 0.5, false);
    },
  },
  { // Two peel one orange and meet in the middle
    peelers: [{ x: -0.24, hands: [[-0.2, 0.0], [-0.07, 0.02]], mood: 'laugh', face: 1 }, { x: 0.24, hands: [[0.07, 0.02], [0.2, 0.0]], mood: 'smile', face: -1 }],
    draw: ({ pen, zest, size }) => {
      for (const s of [-1, 1]) drawBand(pen, zest, [[s * 0.05, 0.02], [s * 0.1, 0.17], [s * 0.34, 0.15], [s * 0.4, 0.36], [s * 0.2, 0.58], [0, 0.76]], 0.082 * size, 4, s < 0 ? 0.1 : 1.1, [1, 0.3]);
      const [x, y, r] = [0, 0.36, 0.09];
      pen.form(zest.flesh, (c) => {
        c.moveTo(x, y + r);
        c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
        c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
      }, undefined, zest.edge);
      drawOrange(pen, zest, 0, -0.03, 0.095, 0.36, 0);
    },
  },
  { // She wears hers
    peelers: [{
      x: 0,
      hands: [[-0.33, -0.12], [0.34, -0.14]],
      mood: 'shut',
      style: 2,
      hat: 'none',
      head: (head, zest) => drawCoil(head, zest, { axis: [[-0.2, -0.9], [0, -1.6], [0.25, -2.3]], turns: 3, radius: (t) => mix(0.86, 0.24, t), width: () => 0.36, tilt: 0.3 }),
    }],
    floor: true,
    draw: ({ pen, zest, size, curl }) => {
      for (const s of [-1, 1]) drawCoil(pen, zest, { axis: [[s * 0.08, -0.2], [s * 0.26, -0.13], [s * 0.36, 0.1], [s * 0.33, 0.34], [s * 0.37, 0.56]], turns: 5.5 * curl, radius: (t) => 0.075 * size * grown(t), width: (t) => 0.062 * size * pointed(t, 0.16), phase: s < 0 ? 0 : 1 });
      half(pen, zest, -0.1, 0.0, 0.06);
      drawOrange(pen, zest, 0.07, -0.02, 0.06, 0, 0.3);
    },
  },
  { // Loops, and a mouse on roller skates
    peelers: [{ x: -0.2, hands: around(-0.2), mood: 'laugh', nod: -0.1 }],
    draw: ({ pen, look, zest, size }) => {
      const line: Dot[] = [[-0.2, 0.0], [-0.34, 0.2], [-0.2, 0.42], [0.04, 0.38], [0.06, 0.18], [-0.12, 0.17], [-0.12, 0.4], [0.1, 0.56], [0.32, 0.5], [0.34, 0.3], [0.17, 0.3], [0.18, 0.54], [0.36, 0.74], [0.54, 0.72]];
      drawBand(pen, zest, line, 0.075 * size, 5, 0.05, [1, 0.4]);
      drawOrange(pen, zest, -0.2, -0.03, 0.095, 0.5, 0.1);
      const [x, y] = [0.42, 0.68];
      mouse(pen, lerpColor(look.ink, look.pale, look.night ? 0.7 : 0.55), x, y - 0.02, 0.09, 0.3);
      for (const k of [-0.03, 0.05]) pen.ball(near(look, 8, 0.5), x + k, y + 0.005 + k * 0.3, 0.017, undefined, 0, 0.008);
    },
  },
  { // This one went wrong: the peel has won
    peelers: [{ x: 0, hands: [[-0.33, -0.28], [0.35, -0.3]], mood: 'open', hat: 'none' }],
    floor: true,
    draw: ({ pen, zest, size, curl }) => {
      drawCoil(pen, zest, { axis: [[0.02, -0.26], [0, -0.1], [0.02, 0.06]], turns: 3, radius: () => 0.18, width: () => 0.066, tilt: 0.22, phase: 1 });
      drawCoil(pen, zest, { axis: [[0.16, 0.04], [0.24, 0.24], [0.1, 0.42], [0.2, 0.7]], turns: 5 * curl, radius: (t) => 0.1 * size * mix(1, 1.4, t), width: (t) => 0.07 * size * pointed(t) });
      drawBand(pen, zest, [[-0.18, 0.0], [-0.32, 0.12], [-0.3, 0.34], [-0.42, 0.5]], 0.065 * size, 2.4, 0.2, [1, 0.2]);
      drawOrange(pen, zest, -0.02, 0.0, 0.07, 0.8, 0.4);
    },
  },
  { // The shape of the orange is still there
    peelers: [{ x: 0, hands: [[-0.16, -0.05], [0.16, -0.05]], mood: 'smile', face: 0, style: 4 }],
    floor: true,
    draw: ({ pen, zest, size, curl }) => {
      pen.curve(zest.edge, 0.012, [[0, -0.04], [0.02, 0.05], [0, 0.12]]);
      drawCoil(pen, zest, { axis: [[0, 0.11], [0.01, 0.42], [0, 0.75]], turns: 5 * curl, radius: (t) => 0.035 + 0.23 * Math.min(1.3, size) * Math.sin(Math.PI * t) ** 0.8, width: (t) => (0.03 + 0.055 * Math.sin(Math.PI * t)) * size, tilt: 0.26 });
      pen.box(zest.pith, -0.13, -0.075, 0.26, 0.035, 0.012);
      drawOrange(pen, zest, -0.3, 0.0, 0.06, 0, 0.2);
    },
  },
  { // A moustache for the champion of last year
    peelers: [{
      x: 0.04,
      hands: around(0.04),
      mood: 'smile',
      hat: 'cap',
      style: 0,
      head: (head, zest) => {
        for (const s of [-1, 1]) {
          const curl = Array.from({ length: 18 }, (_, i): Dot => (i < 5 ? [s * (0.08 + i * 0.22), 0.36 + i * 0.07] : [s * (1.4 + Math.cos(1.6 - (i - 5) * 0.52) * (0.44 - (i - 5) * 0.028)), 0.24 + Math.sin(1.6 - (i - 5) * 0.52) * (0.44 - (i - 5) * 0.028)]));
          head.limb(zest.skin, curl, curl.map((_, i) => mix(0.15, 0.06, i / 17)));
          head.curve(zest.pith, 0.06, curl.slice(1, 13));
        }
      },
    }],
    draw: ({ pen, look, zest, size, curl }) => {
      drawCoil(pen, zest, { axis: [[0.06, 0.03], [0.14, 0.22], [0.36, 0.3], [0.42, 0.5], [0.3, 0.62]], turns: 6 * curl, radius: (t) => 0.085 * size * grown(t), width: (t) => 0.062 * size * pointed(t) });
      drawOrange(pen, zest, 0.04, -0.03, 0.095, 0.62, -0.1);
      // The orange stands there in its shirt
      const [x, y, r] = [-0.22, 0.6, 0.17];
      pen.disc(withAlpha(look.ink, 0.25), x, 0.92, 0.2, 0.035);
      for (const s of [-1, 1]) {
        pen.limb(zest.edge, [[x + s * 0.06, y + 0.14], [x + s * 0.07, 0.9]], [0.014, 0.014], 0);
        pen.limb(zest.edge, [[x + s * 0.07, 0.905], [x + s * 0.12, 0.91]], [0.022, 0.018], 0);
        pen.limb(zest.edge, s < 0 ? [[x - 0.15, y + 0.02], [x - 0.24, y - 0.06], [x - 0.2, y - 0.17]] : [[x + 0.15, y + 0.02], [x + 0.25, y + 0.08], [x + 0.17, y + 0.12]], [0.014, 0.013, 0.014], 0);
        pen.ball(look.pale, s < 0 ? x - 0.2 : x + 0.165, s < 0 ? y - 0.19 : y + 0.12, 0.026);
      }
      pen.ball(zest.flesh, x, y, r);
      pen.clip((c) => c.arc(x, y, r, 0, TAU), () => {
        for (const k of [0.36, 0.8]) pen.stroke(zest.pith, 0.014, (c) => c.ellipse(x, y, r * k, r * 1.02, 0, 0, TAU));
        for (const s of [-1, 1]) pen.form(zest.skin, (c) => {
          c.moveTo(x + s * r * 1.2, y - r * 0.1);
          c.quadraticCurveTo(x + s * r * 0.5, y + r * 0.02, x + s * r * 0.08, y + r * 0.2);
          c.quadraticCurveTo(x + s * r * 0.3, y + r * 0.7, x + s * r * 0.16, y + r * 1.2);
          c.lineTo(x + s * r * 1.2, y + r * 1.2);
          c.closePath();
        }, 0.014, zest.edge);
      });
      for (const s of [-1, 1]) {
        pen.disc(look.ink, x + s * 0.05, y - 0.06, 0.013, 0.018);
        pen.disc(withAlpha(near(look, 5, 0.5), 0.5), x + s * 0.09, y - 0.025, 0.02, 0.013);
      }
      pen.arc(look.ink, 0.013, x, y - 0.045, 0.03, 0.3, Math.PI - 0.3);
    },
  },
];

/** Those who come to look, measure and collect */
function floorGuest({ pen, look, zest, wear, metal, roll }: Hall, kind: number, x: number) {
  const ground = 0.93;
  if (kind === 0) {
    // The judge measures
    const judge = { ...wear(8), hat: 'none' as const, child: false };
    for (let i = 0; i < 9; i++) pen.flat(i % 2 ? look.pale : near(look, 5, 0.48), x + 0.115, ground - 0.8 + i * 0.09, 0.03, 0.09);
    pen.stroke(zest.edge, 0.011, (c) => c.rect(x + 0.115, ground - 0.8, 0.03, 0.81));
    pen.disc(withAlpha(look.ink, 0.25), x, ground, 0.16, 0.03);
    pen.at(x - 0.04, ground, 0.62, (p) => drawPerson(p, judge, { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[0.24, -0.62], [0.26, -0.86]], feet: [[-0.09, 0], [0.09, 0]], face: 1, mood: 'puff' }), 0, false, 0.026);
  } else if (kind === 1) {
    // A bowl of fruit that nobody has peeled yet
    pen.disc(withAlpha(look.ink, 0.25), x, ground, 0.2, 0.03);
    for (const [dx, dy] of [[-0.09, -0.13], [0.09, -0.13], [0, -0.16], [-0.045, -0.25], [0.05, -0.245]]) drawOrange(pen, zest, x + dx, ground + dy, 0.07, 1, dx * 5);
    pen.form(metal, (c) => {
      c.moveTo(x - 0.2, ground - 0.13);
      c.quadraticCurveTo(x - 0.14, ground, x, ground);
      c.quadraticCurveTo(x + 0.14, ground, x + 0.2, ground - 0.13);
      c.closePath();
    });
  } else if (kind === 2) {
    // Halves and pips
    half(pen, zest, x - 0.07, ground - 0.065, 0.075, roll);
    half(pen, zest, x + 0.09, ground - 0.05, 0.06, roll * 4);
    for (const dx of [-0.2, 0.19, 0.25]) pen.ball(zest.pith, x + dx, ground - 0.012, 0.02, 0.012, dx * 8, 0.009);
  } else {
    // A child with a very large eye for it
    const child = { ...wear(9), child: true };
    pen.disc(withAlpha(look.ink, 0.25), x, ground, 0.12, 0.025);
    pen.at(x, ground, 0.42, (p) => drawPerson(p, child, { hip: [0, -0.46], neck: [-0.02, -0.78], hands: [[-0.2, -1.0], [0.2, -1.02]], feet: [[-0.08, 0], [0.08, 0]], face: 0, nod: -0.1, mood: 'laugh' }), 0, false, 0.034);
  }
}

// scheme-mode: semantic — bg for the walls, foregrounds for table cloths and clothes, warm colours for the peels
export const orangePeelSpirals: PatternGenerator = {
  name: 'orange-peel-spirals',
  displayName: 'Orange Peel Spirals',
  description:
    'A contest who can peel an orange in one piece: long spirals hang from the table, a boy bounces on a spring, a grandfather has made a snail, one peel leaves through the window, and a cat waits below.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'peelSize') * 1.2;
    const curl = mix(0.72, 1.3, getParam(options, paramDefs, 'curl'));
    const busy = getParam(options, paramDefs, 'contest');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.375, 74);
    const [slideX, slideY, firstScene, sceneStep, firstHue] = rolls(forkRand(rand), 5);
    const stride = pick([1, 5, 7, 11], sceneStep);
    const cellAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.08, 1.62];
    const [offX, offY] = [(slideX - 0.5) * across, -0.22 + (slideY - 0.5) * 0.5];
    const skin = single ? lerpColor(ink, pale, night ? 0.74 : 0.6) : lerpColor(within(look, nearestHue(brights, 40), 0.62, 0.8), within(look, nearestHue(brights, 10), 0.44, 0.7), 0.42);
    const zest: Zest = {
      skin,
      pith: single ? lerpColor(ink, pale, 0.97) : lerpColor(pale, skin, 0.13),
      edge: lerpColor(deep(look, skin, 0.72), ink, 0.3),
      flesh: single ? lerpColor(ink, pale, 0.84) : lerpColor(skin, pale, 0.42),
    };
    const reach = halfX + 0.1;
    const cooler = withoutColor(brights, nearestHue(brights, 38));
    const cool = withoutColor(cooler, nearestHue(cooler, 14));
    const clothes = cool.map((color) => within(look, color, night ? 0.52 : 0.4, 0.72));

    for (let row = Math.floor((-halfY - offY - 1) / down); row <= Math.ceil((halfY - offY + 0.7) / down); row++) {
      const top = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const order = wrap(row + Math.floor(firstHue * 7), cool.length);
      const cloth = single ? lerpColor(ink, pale, night ? 0.2 : 0.16) : toned(look, cool[order], night ? 0.32 : 0.36);
      const hue = brights[wrap(row + 1 + Math.floor(firstHue * 9), brights.length)];
      const wall = night ? toned(look, lerpColor(bg, hue, 0.4), 0.18) : lerpColor(bg, hue, single ? 0.12 : 0.3);
      const floor = night ? toned(look, lerpColor(bg, hue, 0.3), 0.27) : lerpColor(bg, single ? ink : near(look, 30, 0.6), single ? 0.26 : 0.36);
      const wallTop = top - (down - 1.0);

      // Wallpaper with small oranges, and a garland
      pen.flat(wall, -reach, wallTop - 0.02, reach * 2, top - wallTop + 0.05);
      const paper = night ? lerpColor(wall, pale, 0.1) : lerpColor(wall, pale, 0.45);
      const step = 0.18;
      for (let i = Math.floor((-halfX - shift) / step) - 1; i * step + shift < halfX + step; i++) {
        pen.flat(paper, shift + i * step - 0.045, wallTop, 0.09, top - wallTop + 0.02);
      }
      for (let i = Math.floor((-halfX - shift) / across) - 1; i * across + shift < halfX + across; i++) {
        const [x0, x1] = [shift + (i - 0.5) * across, shift + (i + 0.5) * across];
        const sag = (t: number): Dot => [mix(x0, x1, t), wallTop + 0.03 + Math.sin(t * Math.PI) * 0.09];
        pen.curve(lerpColor(wall, ink, 0.45), 0.012, [0, 0.25, 0.5, 0.75, 1].map(sag));
        for (let k = 0; k < 7; k++) {
          const [x, y] = sag((k + 0.5) / 7);
          if (k % 2) pen.ball(zest.skin, x, y + 0.035, 0.034, undefined, 0, 0.01);
          else pen.poly(clothes[wrap(k / 2 + i, clothes.length)], [[x - 0.045, y], [x + 0.045, y], [x, y + 0.085]], 0.01);
        }
      }

      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const cells = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const own = rolls(cellAt(row, col), 6);
        const scene = SCENES[wrap((col + row * 5) * stride + Math.floor(firstScene * SCENES.length), SCENES.length)];
        const wearing = (k: number) => {
          const stream = crowdAt(row, col, k);
          const wear = wearOf(look, stream, k > 4 ? cloth : wall, k > 4 ? clothes.map((color) => light(look, color, 0.25)) : clothes);
          const [hatRoll] = rolls(stream, 1);
          wear.hat = hatRoll < 0.16 ? 'cap' : hatRoll < 0.3 ? 'scarf' : hatRoll < 0.42 ? 'straw' : hatRoll < 0.5 ? 'turban' : hatRoll < 0.58 ? 'bow' : 'none';
          return wear;
        };
        const hall = (p: Pen): Hall => ({ pen: p, look, zest, size, curl, busy, paints: clothes, roll: own[0], wear: wearing, metal: lerpColor(ink, pale, 0.72) });
        const peelers = scene.peelers.map((peeler, k) => {
          const wear = wearing(k);
          if (peeler.hat) wear.hat = peeler.hat;
          if (peeler.style !== undefined) wear.style = peeler.style;
          return { peeler, wear };
        });
        return { x: shift + col * across, scene, hall, peelers, own };
      });
      const people = ({ x, peelers }: (typeof cells)[number], armsOnly: boolean) => {
        for (const { peeler, wear } of peelers) {
          const [stand, tall] = [0.52, 0.98];
          const local = ([hx, hy]: Dot): Dot => [(hx - peeler.x) / tall, (hy - stand) / tall];
          const { chest, head } = peeler;
          pen.at(x + peeler.x, top + stand, tall, (p) => drawPerson(p, wear, {
            hip: [0, -0.46],
            neck: [0, -0.78],
            hands: [local(peeler.hands[0]), local(peeler.hands[1])],
            feet: [[-0.07, 0], [0.07, 0]],
            face: peeler.face ?? 0,
            nod: peeler.nod,
            mood: peeler.mood,
          }, { armsOnly, chest: chest && ((q) => chest(q, zest)), head: head && ((q) => head(q, zest)) }), 0, false, 0.018);
        }
      };

      for (const cell of cells) pen.at(cell.x, top, 1, (p) => cell.scene.wall?.(cell.hall(p)));
      for (const cell of cells) people(cell, false);

      // Floor, cloth and table top
      pen.flat(floor, -reach, top + CLOTH - 0.02, reach * 2, 0.24);
      pen.form(cloth, (c) => {
        const wave = 0.36;
        const first = Math.floor((-halfX - shift) / wave) - 1;
        c.moveTo(shift + first * wave, top);
        c.lineTo(shift + first * wave, top + CLOTH);
        for (let i = first; i * wave + shift < reach; i++) c.quadraticCurveTo(shift + (i + 0.5) * wave, top + CLOTH + 0.05, shift + (i + 1) * wave, top + CLOTH);
        c.lineTo(reach + wave, top);
        c.closePath();
      });
      for (let i = Math.floor((-halfX - shift) / 0.36) - 1; i * 0.36 + shift < reach; i++) {
        pen.limb(deep(look, cloth, 0.22), [[shift + i * 0.36, top + 0.1], [shift + i * 0.36 + 0.012, top + CLOTH - 0.03]], [0.006, 0.02], 0);
        for (const k of [0.13, 0.23]) pen.flat(light(look, cloth, 0.1), shift + (i + k * 1.4) * 0.36 + 0.02, top + 0.07, 0.022, CLOTH - 0.06);
      }
      const board = lerpColor(cloth, pale, 0.86);
      pen.box(board, -reach, top - 0.012, reach * 2, 0.075);
      for (let i = Math.floor((-halfX - shift) / 0.12) - 1; i * 0.12 + shift < reach; i++) pen.form(board, (c) => c.arc(shift + i * 0.12, top + 0.06, 0.052, 0, Math.PI), 0.012);
      pen.flat(board, -reach, top + 0.0, reach * 2, 0.06);

      // Rosettes of earlier years
      for (const cell of cells) if (cell.own[1] < busy * 0.8) {
        const [x, y] = [cell.x + across / 2, top + 0.3];
        const ribbon = clothes[wrap(order + 1 + Math.floor(cell.own[2] * 5), clothes.length)];
        const tone = distinct(cloth, [light(look, ribbon, 0.3), pale], 90);
        for (const s of [-1, 1]) pen.poly(tone, [[x + s * 0.015, y], [x + s * 0.06, y + 0.17], [x + s * 0.03, y + 0.15], [x - s * 0.005, y + 0.17]], 0.011);
        pen.poly(tone, Array.from({ length: 24 }, (_, i): Dot => polar(i % 2 ? 0.068 : 0.086, (i / 24) * TAU, x, y)), 0.011);
        half(pen, zest, x, y, 0.05, cell.own[2] * 6);
      }
      for (const cell of cells) if (cell.scene.floor && cell.own[3] < busy) {
        const side = cell.own[4] < 0.5 ? -1 : 1;
        pen.at(cell.x + side * 0.4, top, 1, (p) => floorGuest(cell.hall(p), Math.floor(cell.own[5] * 4), 0));
      }
      for (const cell of cells) pen.at(cell.x, top, 1, (p) => cell.scene.draw(cell.hall(p)));
      for (const cell of cells) people(cell, true);
    }
    ctx.restore();
  },
};
