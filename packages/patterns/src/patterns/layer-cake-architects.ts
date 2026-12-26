import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cakeSize', label: 'Cake Size', min: 0.75, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'layers', label: 'Layers', min: 2, max: 6, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'builders', label: 'Builders', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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
  /** A form with a darker crescent on the side away from the light */
  solid(color: string, trace: (ctx: Ctx) => void, dx: number, dy: number, dark = deep(this.look, color, 0.2), rim = this.rim) {
    const { ctx } = this;
    this.form(color, trace, rim);
    if (this.pixel * Math.max(Math.abs(dx), Math.abs(dy)) < 1) return;
    this.clip(trace, () => {
      ctx.beginPath();
      ctx.rect(-50, -50, 100, 100);
      ctx.translate(-dx, -dy);
      trace(ctx);
      ctx.fillStyle = dark;
      ctx.fill('evenodd');
    });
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
  /** An animal in clothes */
  beast?: Beast;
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

/** A mitten from far away, separate fingers close by */
function drawHand(pen: Pen, skin: string, from: Dot, [x, y]: Dot, side: number) {
  if (pen.pixel < 190) {
    pen.ball(skin, x, y, 0.031);
    return;
  }
  pen.at(x, y, 1, (hand) => {
    hand.limb(skin, [[0.004, side * 0.014], [0.022, side * 0.036]], [0.011, 0.009], 0.012);
    for (const k of [-1.5, -0.5, 0.5, 1.5]) hand.limb(skin, [[0.012, k * 0.0125], [0.05 - Math.abs(k) * 0.005, k * 0.0145]], [0.0085, 0.0075], 0.01);
    hand.ball(skin, 0.004, 0, 0.026, 0.027, 0, 0.01);
    hand.disc(skin, 0.012, 0, 0.022, 0.022);
  }, Math.atan2(y - from[1], x - from[0]));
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
    drawHand(pen, skin, joint, hands[i], (i ? 1 : -1) * (front ? 1 : way));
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
  if (wear.beast) beastTail(pen, wear.beast, at(1, -0.03 * way), way);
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
  const size = wear.beast ? 0.135 : wear.child ? 0.128 : 0.106;
  const lean = axis * 0.75 + nod;
  pen.at(neck[0] + Math.sin(lean) * (size + 0.012), neck[1] - Math.cos(lean) * (size + 0.012), size, (head) => {
    if (wear.beast) {
      drawBeast(head, wear.beast, mood, face);
      drawHat(head, wear.hat, wear.hatColor, true);
    } else drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}


type Stance = 'stand' | 'wave' | 'point' | 'walk' | 'run' | 'sit' | 'show' | 'climb' | 'kneel' | 'cheer' | 'bow' | 'think' | 'carry' | 'hold';
const STANCES: Record<Stance, Pose> = {
  stand: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
  wave: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.15, -0.46], [0.22, -1.02]], feet: [[-0.08, 0], [0.08, 0]], face: 0, mood: 'laugh' },
  cheer: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.2, -1.03], [0.2, -1.05]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'laugh' },
  point: { hip: [-0.02, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.3, -0.92]], feet: [[-0.1, 0], [0.08, 0]], arms: [1, -1], mood: 'open' },
  walk: { hip: [0, -0.46], neck: [0.03, -0.78], hands: [[0.17, -0.52], [-0.15, -0.5]], feet: [[-0.17, -0.03], [0.15, 0]] },
  run: { hip: [0, -0.46], neck: [0.09, -0.77], hands: [[-0.16, -0.6], [0.32, -0.66]], feet: [[-0.3, -0.12], [0.22, 0]], mood: 'laugh' },
  sit: { hip: [0, -0.24], neck: [-0.01, -0.56], hands: [[0.19, -0.33], [0.21, -0.36]], feet: [[0.22, -0.01], [0.25, 0]] },
  show: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.24, -0.66], [0.27, -0.7]], feet: [[-0.07, 0], [0.09, 0]], arms: [-1, -1] },
  climb: { hip: [-0.04, -0.44], neck: [0.03, -0.75], hands: [[0.16, -1.02], [0.17, -0.8]], feet: [[0.12, -0.2], [0.1, 0]], arms: [-1, -1] },
  kneel: { hip: [-0.02, -0.24], neck: [0.08, -0.55], hands: [[0.28, -0.32], [0.31, -0.28]], feet: [[-0.2, -0.02], [0.1, 0]] },
  bow: { hip: [-0.06, -0.45], neck: [0.2, -0.64], hands: [[0.32, -0.36], [0.36, -0.4]], feet: [[-0.09, 0], [0.05, 0]] },
  think: { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.1, -0.56], [0.1, -0.79]], feet: [[-0.07, 0], [0.07, 0]], arms: [-1, 1], mood: 'puff' },
  carry: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.17, -1.04], [0.17, -1.04]], feet: [[-0.08, 0], [0.08, 0]], face: 0 },
  hold: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.1, -0.58], [0.1, -0.58]], feet: [[-0.07, 0], [0.07, 0]], face: 0 },
};

// ── Animals. A head has a radius of one. ─────────

type Kind = 'cat' | 'dog' | 'bear' | 'mouse' | 'rabbit' | 'fox' | 'frog' | 'duck' | 'beaver' | 'otter' | 'lion' | 'pig' | 'sheep' | 'owl' | 'crocodile' | 'hedgehog' | 'mole' | 'goat';
interface Beast {
  kind: Kind;
  fur: string;
  /** Mane, spikes, stripes, wool */
  mark: string;
  /** Muzzle and belly */
  belly: string;
  /** Bill, inner ears, nose of a mole */
  warm: string;
}

function beastOf(look: Look, kind: Kind): Beast {
  const { ink, pale } = look;
  const brown = lerpColor(near(look, 24, 0.42), ink, 0.12);
  const sand = lerpColor(near(look, 38, 0.72), pale, 0.15);
  const green = near(look, 130, 0.52);
  const fur: Record<Kind, string> = {
    cat: near(look, 26, 0.62),
    dog: sand,
    bear: brown,
    mouse: lerpColor(ink, pale, 0.62),
    rabbit: lerpColor(pale, near(look, 30, 0.7), 0.16),
    fox: near(look, 14, 0.56),
    frog: green,
    duck: lerpColor(pale, near(look, 48, 0.8), 0.2),
    beaver: lerpColor(brown, near(look, 20, 0.5), 0.4),
    otter: lerpColor(brown, pale, 0.18),
    lion: near(look, 42, 0.7),
    pig: near(look, 350, 0.74),
    sheep: lerpColor(ink, pale, 0.34),
    owl: lerpColor(brown, sand, 0.4),
    crocodile: lerpColor(green, near(look, 90, 0.5), 0.5),
    hedgehog: lerpColor(sand, pale, 0.4),
    mole: lerpColor(ink, pale, 0.27),
    goat: lerpColor(ink, pale, 0.86),
  };
  const mark: Partial<Record<Kind, string>> = { lion: near(look, 18, 0.42), sheep: lerpColor(pale, ink, 0.06), hedgehog: lerpColor(brown, ink, 0.25), dog: brown };
  return {
    kind,
    fur: fur[kind],
    mark: mark[kind] ?? deep(look, fur[kind], 0.34),
    belly: lerpColor(fur[kind], pale, 0.66),
    warm: kind === 'duck' ? near(look, 32, 0.66) : near(look, 356, 0.66),
  };
}

function beastTail(pen: Pen, { kind, fur, mark, belly }: Beast, [x, y]: Dot, way: number) {
  const limb = (color: string, points: readonly Dot[], widths: readonly number[]) => pen.limb(color, points.map(([px, py]) => [x - px * way, y + py]), widths);
  if (kind === 'cat' || kind === 'otter') limb(fur, [[0, 0], [0.17, 0.05], [0.25, -0.1], [0.2, -0.25]], [0.03, 0.03, 0.028, 0.022]);
  else if (kind === 'fox') {
    limb(fur, [[0, 0], [0.16, 0.08], [0.28, -0.04], [0.3, -0.2]], [0.03, 0.06, 0.075, 0.02]);
    limb(belly, [[0.29, -0.13], [0.3, -0.2]], [0.045, 0.015]);
  } else if (kind === 'mouse' || kind === 'pig') limb(kind === 'pig' ? fur : belly, [[0, 0], [0.16, 0.1], [0.27, 0.0], [0.36, 0.06]], [0.012, 0.011, 0.009, 0.006]);
  else if (kind === 'lion' || kind === 'dog') {
    limb(fur, [[0, 0], [0.15, 0.02], [0.24, -0.12]], [0.022, 0.018, 0.016]);
    if (kind === 'lion') limb(mark, [[0.24, -0.1], [0.27, -0.2]], [0.04, 0.012]);
  } else if (kind === 'beaver') {
    limb(mark, [[0, 0.02], [0.14, 0.16], [0.24, 0.3]], [0.03, 0.075, 0.05]);
  } else if (kind === 'crocodile') limb(fur, [[0, 0], [0.12, 0.2], [0.26, 0.36], [0.42, 0.38]], [0.07, 0.055, 0.035, 0.008]);
}

/** From the front; `gaze` moves the features to the left (-1) or right (1) */
function drawBeast(pen: Pen, { kind, fur, mark, belly, warm }: Beast, mood: Mood = 'smile', gaze = 0) {
  const { look } = pen;
  const g = gaze * 0.2;
  const dark = distinct(fur, [look.ink, look.pale], 125);
  const inner = lerpColor(warm, fur, 0.25);
  const both = (draw: (side: number) => void) => [-1, 1].forEach(draw);
  const nose = distinct(belly, [look.ink, look.pale], 90);
  // Behind the head
  if (kind === 'cat' || kind === 'fox') both((s) => {
    pen.poly(fur, [[s * 0.2, -0.8], [s * 0.86, -1.5], [s * 0.98, -0.3]]);
    pen.poly(kind === 'fox' ? mark : inner, [[s * 0.45, -0.85], [s * 0.78, -1.2], [s * 0.86, -0.55]], 0);
  });
  else if (kind === 'bear' || kind === 'beaver' || kind === 'otter' || kind === 'lion') both((s) => {
    const [r, y] = kind === 'bear' ? [0.38, -0.76] : kind === 'lion' ? [0.32, -0.98] : [0.24, -0.78];
    if (kind !== 'lion') {
      pen.ball(fur, s * 0.74, y, r);
      pen.disc(inner, s * 0.74, y, r * 0.55);
    }
  });
  else if (kind === 'mouse') both((s) => {
    pen.ball(fur, s * 0.92, -0.78, 0.6);
    pen.disc(inner, s * 0.92, -0.76, 0.4);
  });
  else if (kind === 'rabbit') both((s) => {
    pen.limb(fur, [[s * 0.36, -0.7], [s * 0.42, -1.3], [s * (0.5 + (s > 0 ? 0.24 : 0)), -1.95]], [0.2, 0.27, 0.12]);
    pen.limb(inner, [[s * 0.38, -0.9], [s * 0.43, -1.3], [s * (0.48 + (s > 0 ? 0.2 : 0)), -1.8]], [0.07, 0.13, 0.05], 0);
  });
  else if (kind === 'pig') both((s) => pen.poly(fur, [[s * 0.3, -0.85], [s * 0.95, -1.25], [s * 0.96, -0.4]]));
  else if (kind === 'goat') both((s) => {
    pen.limb(mark, [[s * 0.3, -0.8], [s * 0.46, -1.35], [s * 0.86, -1.6]], [0.17, 0.12, 0.04]);
    pen.limb(fur, [[s * 0.75, -0.35], [s * 1.35, -0.2]], [0.2, 0.1]);
  });
  if (kind === 'lion') {
    pen.form(mark, (c) => {
      for (let i = 0; i <= 13; i++) {
        const a = (i / 13) * TAU;
        if (i) c.quadraticCurveTo(...polar(1.75, a - Math.PI / 13), ...polar(1.36, a));
        else c.moveTo(...polar(1.36, a));
      }
    });
    both((s) => pen.ball(fur, s * 0.8, -0.78, 0.28));
  }
  if (kind === 'hedgehog') pen.form(mark, (c) => {
    for (let i = 0; i <= 38; i++) c.lineTo(...polar(i % 2 ? 1.2 : 1.5, Math.PI * 0.8 + (i / 38) * Math.PI * 1.4, 0, 0));
    c.closePath();
  });
  if (kind === 'sheep') both((s) => pen.limb(fur, [[s * 0.75, -0.25], [s * 1.35, -0.05]], [0.18, 0.12]));
  if (kind === 'owl') both((s) => pen.poly(fur, [[s * 0.1, -0.85], [s * 0.85, -1.4], [s * 0.95, -0.4]]));

  // The head itself
  if (kind === 'crocodile') pen.ball(fur, 0, -0.1, 0.92, 0.85);
  else if (kind === 'frog') {
    pen.ball(fur, 0, 0.12, 1.12, 0.8);
    both((s) => pen.ball(fur, s * 0.56, -0.58, 0.38));
  } else if (kind === 'otter' || kind === 'beaver') pen.ball(fur, 0, 0, 1.02, 0.92);
  else if (kind === 'hedgehog') pen.ball(fur, g * 0.6, 0.12, 0.86, 0.84);
  else if (kind === 'goat' || kind === 'sheep') pen.ball(fur, 0, 0.05, 0.74, 0.98);
  else pen.ball(fur, 0, 0, 0.98, 0.95);

  if (kind === 'dog') {
    pen.disc(mark, g + 0.36, -0.14, 0.32, 0.38);
    both((s) => pen.limb(mark, [[s * 0.66, -0.72], [s * 1.08, -0.35], [s * 1.02, 0.4]], [0.2, 0.3, 0.2]));
  }
  if (kind === 'cat') for (const x of [-0.24, 0, 0.24]) pen.line(mark, 0.12, [x + g * 0.5, -0.86], [x * 0.8 + g * 0.5, -0.58]);
  if (kind === 'fox') both((s) => pen.blob(belly, [[s * 0.92, 0.12], [s * 0.4 + g, 0.3], [g * 0.5, 0.86], [s * 0.62, 0.72]], 0));
  if (kind === 'sheep') for (const [x, y, r] of [[-0.5, -0.78, 0.36], [0.5, -0.78, 0.36], [0, -1, 0.42], [0, -0.7, 0.4]]) pen.ball(mark, x, y, r, r, 0, r > 0.41 ? undefined : 0);
  if (kind === 'owl') both((s) => pen.ball(belly, s * 0.42 + g, -0.05, 0.44, 0.46, 0, 0.05));

  // Muzzle, nose, mouth
  const my = 0.42;
  if (kind === 'dog' || kind === 'bear' || kind === 'lion' || kind === 'otter' || kind === 'beaver') {
    pen.disc(belly, g, my, kind === 'otter' ? 0.62 : 0.5, kind === 'otter' ? 0.36 : 0.4);
    pen.disc(nose, g, my - 0.17, kind === 'dog' ? 0.21 : 0.17, 0.12);
  } else if (kind === 'cat' || kind === 'fox' || kind === 'rabbit' || kind === 'mouse') pen.disc(kind === 'cat' || kind === 'rabbit' ? warm : nose, g, my - 0.2, kind === 'mouse' ? 0.15 : 0.12, 0.09);
  else if (kind === 'pig') {
    pen.ball(deep(look, fur, 0.12), g, 0.26, 0.38, 0.28, 0, 0.06);
    both((s) => pen.disc(dark, g + s * 0.14, 0.26, 0.055, 0.09));
  } else if (kind === 'duck') {
    pen.ball(warm, g * 1.6, 0.36, 0.62, 0.26, 0, 0.07);
    pen.line(deep(look, warm, 0.6), 0.05, [g * 1.6 - 0.5, 0.38], [g * 1.6, 0.46], [g * 1.6 + 0.5, 0.38]);
    pen.limb(fur, [[0, -0.85], [0.12, -1.16], [0.34, -1.2]], [0.13, 0.1, 0.04]);
  } else if (kind === 'crocodile') {
    pen.ball(fur, g * 0.7, 0.55, 0.66, 0.56);
    both((s) => {
      pen.ball(fur, s * 0.5, -0.78, 0.33);
      pen.disc(dark, g * 0.7 + s * 0.22, 0.24, 0.07, 0.05);
      for (const k of [0.2, 0.42]) pen.poly(look.pale, [[g * 0.7 + s * (k - 0.09), 0.72], [g * 0.7 + s * (k + 0.09), 0.7], [g * 0.7 + s * k, 0.9]], 0.03);
    });
    pen.arc(dark, 0.07, g * 0.7, 0.5, 0.52, 0.15 * Math.PI, 0.85 * Math.PI);
  } else if (kind === 'owl') pen.poly(warm, [[g - 0.15, 0.08], [g + 0.15, 0.08], [g, 0.46]]);
  else if (kind === 'mole') {
    pen.limb(warm, [[g, 0.1], [g * 2.2, 0.42]], [0.26, 0.2]);
    pen.disc(deep(look, warm, 0.4), g * 2.2, 0.42, 0.1, 0.08);
  } else if (kind === 'hedgehog') {
    pen.ball(fur, g * 1.6, 0.4, 0.34, 0.26);
    pen.disc(nose, g * 2, 0.3, 0.16, 0.13);
  } else if (kind === 'goat' || kind === 'sheep') {
    if (kind === 'goat') pen.poly(mark, [[g - 0.2, 0.86], [g + 0.2, 0.86], [g, 1.5]]);
    both((s) => pen.disc(dark, g + s * 0.13, 0.42, 0.05, 0.07));
  }
  if (kind === 'beaver' || kind === 'rabbit' || kind === 'mouse') pen.box(look.pale, g - 0.13, my + 0.12, 0.26, kind === 'beaver' ? 0.32 : 0.22, 0.04, 0.04);
  if (kind !== 'duck' && kind !== 'owl' && kind !== 'crocodile') {
    const tone = kind === 'dog' || kind === 'bear' || kind === 'lion' || kind === 'otter' || kind === 'beaver' ? nose : dark;
    const y = kind === 'pig' ? 0.52 : kind === 'frog' ? 0.02 : kind === 'goat' || kind === 'sheep' ? 0.5 : kind === 'mole' ? 0.5 : kind === 'hedgehog' ? 0.44 : my - 0.06;
    if (mood === 'open') pen.disc(tone, g, y + 0.2, 0.13, 0.15);
    else if (kind === 'frog') pen.arc(tone, 0.08, g, y - 0.1, 0.66, 0.15 * Math.PI, 0.85 * Math.PI);
    else if (kind === 'pig' || kind === 'goat' || kind === 'sheep' || kind === 'mole' || kind === 'hedgehog') pen.arc(tone, 0.07, g, y, 0.24, 0.15 * Math.PI, 0.85 * Math.PI);
    else both((s) => pen.arc(tone, 0.065, g + s * 0.14, y, 0.15, 0.05 * Math.PI, (s < 0 ? 0.95 : 0.9) * Math.PI));
  }
  if ((kind === 'cat' || kind === 'mouse' || kind === 'otter') && pen.pixel > 9) both((s) => {
    for (const k of [-0.08, 0.1]) pen.line(dark, 0.035, [g + s * 0.55, my - 0.05 + k * 0.6], [g + s * 1.15, my - 0.1 + k * 2]);
  });
  // Eyes
  const [ex, ey] = kind === 'frog' ? [0.56, -0.6] : kind === 'crocodile' ? [0.5, -0.8] : kind === 'owl' ? [0.42, -0.05] : kind === 'goat' || kind === 'sheep' ? [0.34, -0.14] : kind === 'mole' ? [0.44, -0.12] : [0.42, -0.12];
  both((s) => {
    const x = s * ex + g * (kind === 'frog' || kind === 'crocodile' ? 0.5 : 1);
    const tone = kind === 'owl' ? nose : kind === 'dog' && s > 0 ? distinct(mark, [look.ink, look.pale], 90) : dark;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.09, x, ey + (mood === 'sleep' ? -0.06 : 0.07), 0.16, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(tone, x, ey, kind === 'owl' ? 0.17 : 0.115, kind === 'owl' ? 0.19 : 0.15);
  });
}

/** An animal as a person: same body, own head and tail */
function dressed(look: Look, rand: Rand, behind: string, kind: Kind, colors?: readonly string[]): Wear {
  const beast = beastOf(look, kind);
  const wear = wearOf(look, rand, behind, colors);
  const top = distinct(beast.fur, [wear.top, wear.trim, ...look.brights, look.pale, look.ink], 85);
  return { ...wear, beast, skin: beast.fur, top, low: distinct(top, [wear.low, look.ink, look.pale], 85), hat: 'none', hatColor: wear.top };
}

// ── Small things, about one unit large ─────────

const starPath = (points: number, outer: number, inner: number, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) c.lineTo(...polar(i % 2 ? inner : outer, turn + (i / points) * Math.PI));
  c.closePath();
};

/** How flat a circle on the ground looks from this height */
const FLAT = 0.34;

// ── Building material ─────────

interface Stuff {
  sponge: string[];
  jam: string;
  cream: string;
  cherry: string;
  leaf: string;
  steel: string;
  wood: string;
  safety: string;
  fire: string;
}

function stuffOf(look: Look): Stuff {
  const { ink, pale } = look;
  return {
    sponge: [lerpColor(near(look, 42, 0.76), pale, 0.18), lerpColor(near(look, 22, 0.36), ink, 0.1), lerpColor(near(look, 350, 0.68), pale, 0.25)],
    jam: near(look, 350, 0.46),
    cream: lerpColor(pale, near(look, 45, 0.8), 0.06),
    cherry: near(look, 0, look.night ? 0.6 : 0.46),
    leaf: near(look, 120, 0.44),
    steel: lerpColor(ink, pale, 0.66),
    wood: lerpColor(near(look, 30, 0.6), ink, 0.04),
    safety: near(look, 46, 0.72),
    fire: near(look, 44, 0.8),
  };
}

type Room = 'sofa' | 'lift' | 'bed' | 'stairs';

/** The cut side of a cake: a wall `wide` and `high` that stands on y = 0 and starts at x = 0 */
function section(pen: Pen, stuff: Stuff, wide: number, high: number, layers: number, flavour: number, rooms: readonly (readonly [Room, number])[], hue: string, tenant: Wear, helper: Wear) {
  const { look } = pen;
  const wall = (c: Ctx) => c.rect(0, -high, wide, high);
  pen.form(stuff.cream, wall);
  const total = layers + (layers - 1) * 0.36 + 0.3;
  const one = high / total;
  let y = 0;
  pen.clip(wall, () => {
    for (let i = 0; i < layers; i++) {
      const sponge = stuff.sponge[wrap(flavour + (i % 2), stuff.sponge.length)];
      pen.flat(sponge, 0, y - one, wide, one);
      if (pen.pixel > 46) for (let k = 0; k < wide * 7; k++) pen.disc(deep(look, sponge, 0.22), wrap(k * 0.377 + i * 0.21, 1) * wide, y - one * (0.18 + wrap(k * 0.618, 1) * 0.64), 0.025, 0.016);
      y -= one;
      if (i % 2 === 0) pen.flat(stuff.jam, 0, y - one * 0.2, wide, one * 0.2);
      pen.flat(lerpColor(stuff.cream, look.ink, 0.12), 0, y - one * 0.36, wide, 0.02);
      y -= one * 0.36;
    }
  });
  for (const [room, x] of rooms) {
    if (room === 'lift') {
      const shaft = deep(look, stuff.jam, 0.5);
      pen.box(shaft, x, -high + 0.04, 0.5, high - 0.06, 0.04);
      for (const dx of [0.17, 0.33]) pen.line(stuff.steel, 0.02, [x + dx, -high + 0.06], [x + dx, -high * 0.5]);
      const floor = -high * 0.26;
      pen.box(hue, x + 0.04, floor - 0.66, 0.42, 0.7, 0.04);
      pen.flat(lerpColor(stuff.fire, look.pale, 0.55), x + 0.09, floor - 0.61, 0.32, 0.6);
      pen.at(x + 0.25, floor, 0.56, (p) => drawPerson(p, helper, { ...STANCES.hold, mood: 'laugh' }, { chest: (q) => cherry(q, stuff, 0, 0.18, 0.12) }), 0, false, 0.04);
      for (const s of [0, 0.38]) pen.line(stuff.steel, 0.03, [x + 0.06 + s, floor - 0.62], [x + 0.06 + s, floor]);
      continue;
    }
    // A flat that somebody has moved into
    const w = 0.94;
    const floor = -one * 1.36 - 0.02;
    const h = Math.min(0.74, high + floor - 0.1);
    const paper = lerpColor(look.pale, hue, 0.4);
    pen.box(paper, x, floor - h, w, h, 0.03);
    for (let k = 1; k < 6; k++) pen.flat(lerpColor(look.pale, hue, 0.6), x + (k / 6) * w - 0.02, floor - h + 0.02, 0.04, h - 0.04);
    pen.flat(stuff.wood, x + 0.01, floor - 0.05, w - 0.02, 0.05);
    pen.line(look.ink, 0.02, [x + 0.76, floor - h], [x + 0.76, floor - h + 0.1]);
    pen.poly(stuff.fire, [[x + 0.7, floor - h + 0.09], [x + 0.82, floor - h + 0.09], [x + 0.88, floor - h + 0.2], [x + 0.64, floor - h + 0.2]], 0.02);
    if (room === 'sofa') {
      const cloth = distinct(paper, [stuff.jam, look.ink], 90);
      pen.box(cloth, x + 0.1, floor - 0.42, 0.66, 0.34, 0.09, 0.026);
      pen.at(x + 0.42, floor - 0.06, 0.62, (p) => drawPerson(p, tenant, { ...STANCES.sit, hip: [0, -0.26], hands: [[-0.2, -0.4], [0.2, -0.42]], feet: [[-0.08, -0.03], [0.1, -0.03]], neck: [0, -0.56], face: 0, legs: [1, -1], mood: 'smile' }), 0, false, 0.036);
      for (const dx of [0.05, 0.69]) pen.box(cloth, x + dx, floor - 0.28, 0.12, 0.22, 0.05, 0.026);
    } else if (room === 'bed') {
      pen.box(stuff.wood, x + 0.06, floor - 0.36, 0.07, 0.34, 0.02, 0.02);
      pen.box(look.pale, x + 0.12, floor - 0.27, 0.24, 0.12, 0.05, 0.02);
      pen.at(x + 0.24, floor - 0.32, 0.09, (p) => (tenant.beast ? drawBeast(p, tenant.beast, 'sleep') : drawHead(p, tenant, 0, 'sleep')), -0.3, false, 0.13);
      pen.box(hue, x + 0.3, floor - 0.3, 0.52, 0.24, 0.08, 0.024);
    } else {
      for (let k = 0; k < 4; k++) pen.box(stuff.cream, x + 0.08 + k * 0.14, floor - 0.12 - k * 0.12, 0.17, 0.08, 0.01, 0.018);
      pen.at(x + 0.3, floor - 0.22, 0.44, (p) => drawPerson(p, tenant, STANCES.walk), 0, false, 0.045);
    }
  }
}

function cherry(pen: Pen, stuff: Stuff, x: number, y: number, r: number) {
  pen.curve(pen.look.ink, 0.03, [[x, y - r * 0.7], [x + r * 0.2, y - r * 1.5], [x + r * 0.7, y - r * 2.1]]);
  pen.solid(stuff.cherry, (c) => c.arc(x, y, r, 0, TAU), -r * 0.18, -r * 0.16);
  pen.disc(light(pen.look, stuff.cherry, 0.7), x - r * 0.36, y - r * 0.36, r * 0.17, r * 0.12);
}

function candle(pen: Pen, stuff: Stuff, x: number, y: number, h: number, color: string) {
  const { look } = pen;
  const w = 0.09;
  const body = (c: Ctx) => {
    c.moveTo(x - w, y - h);
    c.lineTo(x - w, y);
    c.ellipse(x, y, w, w * FLAT, 0, Math.PI, 0, true);
    c.lineTo(x + w, y - h);
    c.closePath();
  };
  pen.form(look.pale, body);
  pen.clip(body, () => {
    for (let k = 0; k < h / 0.16 + 1; k++) pen.poly(color, [[x - w, y - k * 0.17 + 0.05], [x + w, y - k * 0.17 - 0.03], [x + w, y - k * 0.17 - 0.11], [x - w, y - k * 0.17 - 0.03]], 0);
    pen.flat(withAlpha(look.ink, 0.18), x + w * 0.35, y - h, w, h);
  });
  pen.ball(light(look, color, 0.4), x, y - h, w, w * FLAT, 0, 0.02);
  pen.line(look.ink, 0.022, [x, y - h], [x, y - h - 0.08]);
  pen.form(stuff.fire, (c) => {
    c.moveTo(x, y - h - 0.05);
    c.quadraticCurveTo(x - 0.13, y - h - 0.13, x + 0.01, y - h - 0.33);
    c.quadraticCurveTo(x + 0.13, y - h - 0.13, x, y - h - 0.05);
  }, 0.022);
  pen.disc(near(look, 14, 0.56), x, y - h - 0.12, 0.035, 0.05);
}

// ── Storeys. Each stands with its centre on the origin. ─────────

/** Light, middle and dark, from left to right */
function drum(pen: Pen, r: number, h: number, color: string) {
  const { look } = pen;
  const side = (c: Ctx) => {
    c.moveTo(-r, -h);
    c.lineTo(-r, 0);
    c.ellipse(0, 0, r, r * FLAT, 0, Math.PI, 0, true);
    c.lineTo(r, -h);
    c.closePath();
  };
  pen.form(color, side);
  pen.clip(side, () => {
    pen.flat(light(look, color, 0.3), -r, -h, r * 0.42, h * 2);
    pen.flat(deep(look, color, 0.24), r * 0.5, -h, r, h * 2);
  });
  pen.ball(light(look, color, 0.45), 0, -h, r, r * FLAT);
}

function creamRing(pen: Pen, stuff: Stuff, r: number, y: number, size: number, back: boolean, skip?: readonly [number, number]) {
  if (pen.pixel < 26) {
    // Far away a row of cream drops is one line
    const line = (from: number, to: number) => {
      for (const [tone, more] of [[deep(pen.look, stuff.cream, 0.72), 0.05], [stuff.cream, 0]] as const) pen.stroke(tone, size * 1.6 + more, (c) => c.ellipse(0, y, r, r * FLAT, 0, from, to, back));
    };
    if (skip) {
      line(0, Math.acos(Math.min(1, skip[1] / r)));
      line(Math.acos(Math.max(-1, skip[0] / r)), Math.PI);
    } else line(0, back ? -Math.PI : Math.PI);
    return;
  }
  const n = Math.max(5, Math.round((r * Math.PI) / (size * 1.75)));
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * (back ? -1 : 1);
    const x = Math.cos(a) * r;
    if (skip && x > skip[0] && x < skip[1]) continue;
    pen.ball(stuff.cream, x, y + Math.sin(a) * r * FLAT, size, size * 0.86, 0, 0.026);
    if (!back && pen.pixel > 26) pen.arc(lerpColor(stuff.cream, pen.look.ink, 0.25), 0.02, x, y + Math.sin(a) * r * FLAT, size * 0.5, 0.2, 2.2);
  }
}

const front = (r: number, x: number) => Math.sqrt(Math.max(0, r * r - x * x)) * FLAT;

/** Cuts a piece out of a drum, so that its layers can be seen */
function cutOut(pen: Pen, stuff: Stuff, r: number, h: number, [x1, x2]: readonly [number, number], ground: string, wall: (pen: Pen, wide: number) => void, flavour: number) {
  const { look } = pen;
  const deepIn = r * FLAT * 0.34;
  const [a, b] = [x1 - 0.14, x2 + 0.14];
  pen.poly(ground, [[a, front(r, a)], [x1, deepIn], [x2, deepIn], [b, front(r, b)], [b, front(r, b) + 0.02], [(a + b) / 2, r * FLAT + 0.04], [a, front(r, a) + 0.02]], 0.02);
  for (const [out, inn] of [[a, x1], [b, x2]]) {
    const sponge = deep(look, stuff.sponge[wrap(flavour, stuff.sponge.length)], out < inn ? 0.32 : 0.12);
    pen.poly(sponge, [[out, front(r, out) - h], [inn, deepIn - h], [inn, deepIn], [out, front(r, out)]]);
    for (const t of [0.3, 0.62]) pen.line(stuff.cream, 0.06, [out, front(r, out) - h * t], [inn, deepIn - h * t]);
  }
  pen.at(x1, deepIn, 1, (p) => wall(p, x2 - x1));
}

/** Sugar columns with arches of cream, and a floor above them */
function colonnade(pen: Pen, stuff: Stuff, r: number, h: number, color: string, inside: (pen: Pen) => void) {
  const { look } = pen;
  const column = (a: number) => {
    const [x, y] = [Math.cos(a) * r * 0.84, Math.sin(a) * r * 0.84 * FLAT];
    const w = 0.075;
    const body = (c: Ctx) => c.rect(x - w, y - h, w * 2, h);
    pen.form(look.pale, body);
    pen.clip(body, () => {
      for (let k = -1; k < h / 0.13; k++) pen.line(color, 0.045, [x - w, y - k * 0.14], [x + w, y - k * 0.14 - 0.1]);
      pen.flat(withAlpha(look.ink, 0.16), x + w * 0.3, y - h, w, h);
    });
    for (const dy of [0, -h + 0.05]) pen.box(stuff.cream, x - w - 0.03, y + dy - 0.07, w * 2 + 0.06, 0.08, 0.02, 0.022);
  };
  pen.disc(deep(look, stuff.cream, 0.3), 0, 0, r * 0.9, r * 0.9 * FLAT);
  for (const k of [1, 2, 3, 4]) column(-(k / 5) * Math.PI);
  inside(pen);
  const spots = [0, 1, 2, 3, 4].map((k) => (k / 4) * Math.PI);
  spots.forEach(column);
  for (let k = 0; k < 4; k++) {
    const at = (a: number): Dot => [Math.cos(a) * r * 0.84, Math.sin(a) * r * 0.84 * FLAT - h + 0.1];
    const [p, q] = [at(spots[k]), at(spots[k + 1])];
    pen.form(stuff.cream, (c) => {
      c.moveTo(p[0], p[1] - 0.14);
      c.lineTo(p[0], p[1] + 0.16);
      c.quadraticCurveTo((p[0] + q[0]) / 2, (p[1] + q[1]) / 2 - 0.12, q[0], q[1] + 0.16);
      c.lineTo(q[0], q[1] - 0.14);
      c.closePath();
    }, 0.026);
  }
  pen.at(0, -h, 1, (p) => drum(p, r, 0.16, color));
}

/** A square storey with a corner in front: the left wall is cut, the right one has icing */
function block(pen: Pen, stuff: Stuff, w: number, h: number, color: string, wall: (pen: Pen, wide: number) => void, bricks: number) {
  const { ctx, look } = pen;
  const k = FLAT;
  const right = deep(look, color, 0.2);
  pen.poly(right, [[0, w * k], [w, 0], [w, -h], [0, w * k - h]]);
  ctx.save();
  ctx.transform(1, -k, 0, 1, 0, w * k);
  if (bricks < 0.5) for (let j = 0; j * 0.24 < h - 0.1; j++) for (let i = 0; i * 0.4 < w; i++) {
    const x = i * 0.4 + (j % 2) * 0.2;
    if (x + 0.34 < w) pen.box(stuff.sponge[0], x + 0.03, -0.06 - j * 0.24 - 0.17, 0.33, 0.17, 0.04, 0.02);
  }
  else for (const x of [0.2, 0.52, 0.84]) {
    pen.form(stuff.cream, (c) => {
      c.moveTo(x * w - 0.13, -h * 0.2);
      c.lineTo(x * w - 0.13, -h * 0.6);
      c.arc(x * w, -h * 0.6, 0.13, Math.PI, 0);
      c.lineTo(x * w + 0.13, -h * 0.2);
      c.closePath();
    }, 0.026);
    pen.flat(stuff.fire, x * w - 0.07, -h * 0.62, 0.14, h * 0.34, 0.06);
  }
  ctx.restore();
  ctx.save();
  ctx.transform(1, k, 0, 1, -w, 0);
  wall(pen, w);
  ctx.restore();
  pen.poly(light(look, color, 0.42), [[-w, -h], [0, w * k - h], [w, -h], [0, -w * k - h]]);
  const n = Math.round(w / 0.2);
  for (let i = 0; i <= n; i++) for (const s of [-1, 1]) pen.ball(stuff.cream, s * w * (1 - i / n), -h + (i / n) * w * k, 0.1, 0.09, 0, 0.026);
}

// ── Machines and people of the site ─────────

function crane(pen: Pen, stuff: Stuff, color: string, high: number, reach: number, load: number, driver: Wear) {
  const { look } = pen;
  const lattice = (from: Dot, to: Dot, wide: number, count: number) => {
    const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
    const long = Math.hypot(dx, dy);
    const [nx, ny] = [(-dy / long) * wide, (dx / long) * wide];
    const draw = (tone: string, width: number) => {
      for (const s of [-1, 1]) pen.line(tone, width, [from[0] + nx * s, from[1] + ny * s], [to[0] + nx * s, to[1] + ny * s]);
      pen.stroke(tone, width * 0.8, (c) => {
        for (let i = 0; i <= count; i++) {
          const s = i % 2 ? 1 : -1;
          c.lineTo(from[0] + (dx * i) / count + nx * s, from[1] + (dy * i) / count + ny * s);
        }
      });
    };
    draw(deep(look, color, 0.7), 0.075);
    draw(color, 0.042);
  };
  pen.box(stuff.sponge[1], -0.34, -0.14, 0.68, 0.18, 0.03);
  lattice([0, -0.1], [0, -high], 0.11, Math.round(high * 4));
  lattice([-0.75, -high - 0.06], [reach, -high - 0.06], 0.07, Math.round((reach + 0.75) * 5));
  pen.poly(color, [[-0.12, -high - 0.12], [0.12, -high - 0.12], [0, -high - 0.56]]);
  for (const x of [-0.66, reach * 0.75]) pen.line(look.ink, 0.024, [0, -high - 0.54], [x, -high - 0.12]);
  pen.box(stuff.sponge[2], -0.82, -high - 0.02, 0.32, 0.28, 0.04);
  pen.box(color, 0.04, -high + 0.02, 0.36, 0.42, 0.06);
  pen.box(lerpColor(look.pale, color, 0.15), 0.12, -high + 0.07, 0.24, 0.24, 0.04, 0.02);
  pen.clip((c) => c.rect(0.12, -high + 0.07, 0.24, 0.24), () => pen.at(0.23, -high + 0.24, 0.1, (p) => (driver.beast ? drawBeast(p, driver.beast) : drawHead(p, driver, 1)), 0, false, 0.12));
  const x = reach - 0.14;
  pen.line(look.ink, 0.026, [x, -high], [x, -high + load - 0.3]);
  pen.box(color, x - 0.07, -high + load - 0.36, 0.14, 0.1, 0.02, 0.022);
  cherry(pen, stuff, x - 0.05, -high + load, 0.24);
}

function ladder(pen: Pen, color: string, x: number, y: number, long: number, turn: number) {
  pen.at(x, y, 1, (p) => {
    for (const [tone, w] of [[deep(pen.look, color, 0.7), 0.07], [color, 0.04]] as const) {
      for (const s of [-0.1, 0.1]) p.line(tone, w, [s, 0], [s, -long]);
      for (let k = 1; k * 0.17 < long; k++) p.line(tone, w, [-0.1, -k * 0.17], [0.1, -k * 0.17]);
    }
  }, turn);
}

type Tool = 'plan' | 'bag' | 'spatula' | 'flag' | 'bucket' | 'none';
const TOOLS: Record<Tool, (pen: Pen, stuff: Stuff, color: string) => void> = {
  none: () => {},
  plan: (pen, stuff, color) => {
    pen.box(pen.look.pale, -0.26, -0.14, 0.4, 0.3, 0.01, 0.024);
    for (const [y, w] of [[0.08, 0.13], [0.0, 0.09], [-0.07, 0.05]]) pen.box(color, -0.06 - w, y - 0.035, w * 2, 0.065, 0.005, 0);
    pen.disc(stuff.cherry, -0.06, -0.12, 0.022);
  },
  bag: (pen, stuff, color) => {
    pen.poly(color, [[-0.07, -0.24], [0.1, -0.24], [0.03, 0.08], [0, 0.08]], 0.024);
    pen.ball(stuff.cream, 0.02, 0.13, 0.05, 0.05, 0, 0.018);
  },
  spatula: (pen, stuff) => {
    pen.line(pen.look.ink, 0.04, [0, 0.04], [0.02, -0.16]);
    pen.box(stuff.steel, -0.03, -0.34, 0.1, 0.2, 0.03, 0.02);
    pen.ball(stuff.cream, 0.03, -0.34, 0.08, 0.05, 0, 0.018);
  },
  flag: (pen, _, color) => {
    pen.line(pen.look.ink, 0.026, [0, 0.05], [0.02, -0.34]);
    pen.poly(color, [[0.02, -0.34], [0.26, -0.27], [0.02, -0.18]], 0.022);
  },
  bucket: (pen, stuff, color) => {
    pen.line(pen.look.ink, 0.018, [-0.07, 0.12], [0, 0], [0.07, 0.12]);
    pen.poly(color, [[-0.09, 0.11], [0.09, 0.11], [0.07, 0.28], [-0.07, 0.28]], 0.022);
    pen.ball(stuff.cream, 0, 0.11, 0.09, 0.05, 0, 0.018);
  },
};

// scheme-mode: semantic — bg tints the ground, foregrounds for icing, cranes and clothes
export const layerCakeArchitects: PatternGenerator = {
  name: 'layer-cake-architects',
  displayName: 'Layer Cake Architects',
  description:
    'A building site of cakes: cranes lift cherries onto round and square storeys, cut walls show sponge, jam and cream, a lift goes through the jam, someone lives in the third layer with a sofa, and candles are the towers.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cakeSize = getParam(options, paramDefs, 'cakeSize');
    const layers = Math.round(getParam(options, paramDefs, 'layers'));
    const builders = getParam(options, paramDefs, 'builders');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.122, 22);
    const [slideX, slideY, firstPlan, firstHue, strideRoll, groundHue] = rolls(forkRand(rand), 6);
    const cakeAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.036);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [4.9, 4.85];
    const [offX, offY] = [(slideX - 0.5) * across, 1.2 + (slideY - 0.5) * 1.4];
    const colors = single ? [0.42, 0.6, 0.78].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const stuff = stuffOf(look);
    const stride = pick([1, 2, 3], strideRoll);

    // A table cloth as the ground, seen from the same height
    const cloth = pick(colors, groundHue);
    const ground = night ? toned(look, lerpColor(bg, cloth, 0.5), 0.2) : lerpColor(pale, cloth, single ? 0.14 : 0.32);
    const other = lerpColor(ground, night ? pale : cloth, night ? 0.09 : 0.24);
    pen.flat(ground, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const [tx, ty] = [0.86, 0.86 * FLAT];
    for (let j = Math.floor((-halfY - offY) / ty) - 1; j * ty + offY < halfY + ty; j++) for (let i = Math.floor((-halfX - offX) / tx) - 1; i * tx + offX < halfX + tx; i++) {
      if (wrap(j, 2) || wrap(i, 2)) continue;
      for (const [dx, dy] of [[0, 0], [1, 1]]) {
        const [x, y] = [offX + (i + dx) * tx, offY + (j + dy) * ty];
        pen.poly(other, [[x - tx / 2, y], [x, y - ty / 2], [x + tx / 2, y], [x, y + ty / 2]], 0);
      }
    }

    const people = colors.map((color) => toned(look, color, night ? 0.66 : 0.46));
    const builder = (at: Rand, roll: number): Wear => {
      const wear = roll < 0.16 ? dressed(look, at, ground, pick(['mouse', 'cat', 'bear', 'pig', 'rabbit', 'beaver'] as const, roll * 6), people) : wearOf(look, at, ground, people);
      return Object.assign(wear, { hat: 'helmet', hatColor: distinct(ground, [stuff.safety, pale, ink], 70) });
    };

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY + 5) / down); row++) {
      const base = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      for (let col = from; col <= to; col++) {
        const [dx, dy, tint, flavourRoll, mirror, jib, a, b, c2] = rolls(cakeAt(row, col), 9);
        const x = shift + col * across + (dx - 0.5) * 0.4;
        const y = base + (dy - 0.5) * 0.4;
        if (Math.abs(x) > halfX + 2.9 || y > halfY + 5.4 || y < -halfY - 1.3) continue;
        const plan = wrap((col + row * 2) * stride + Math.floor(firstPlan * 5), 5);
        const flavour = Math.floor(flavourRoll * 3);
        const hue = (k: number) => distinct(ground, [toned(look, colors[wrap(col * 2 + row + k + Math.floor(firstHue * 7 + tint * 2), colors.length)], 0.62), toned(look, colors[0], 0.8), ink, pale], 60);
        const crewRolls = rolls(crewAt(row, col), 12);
        const crew = (k: number) => builder(crewAt(row, col, k + 1), crewRolls[k]);
        const here = (k: number) => crewRolls[11 - k] < builders;
        const tenant = Object.assign(crew(8), { hat: 'none' });
        const S = 0.84;

        const person = (p: Pen, k: number, px: number, py: number, pose: Pose, tool: Tool, flip = false, size = S) => {
          if (!here(k)) return;
          p.at(px, py, size, (q) => drawPerson(q, crew(k), pose, { held: [null, (h) => TOOLS[tool](h, stuff, toned(look, pick(people, crewRolls[k]), 0.5))] }), 0, flip, 0.03);
        };

        // The crane stands on the other side and lifts a cherry to the top
        const flip = mirror < 0.5;
        const heights = [[1.5, 1.1, 0.7], [1.4, 0.95, 0.7], [1.45, 1.05, 0], [1.5, 1, 0.6], [1.6, 0.9, 0]][plan];
        const tall = heights.reduce((sum, h) => sum + h, 0) * cakeSize;

        pen.disc(withAlpha(ink, 0.24), x + 0.15, y + 0.1, 1.95 * cakeSize, 1.95 * cakeSize * FLAT);
        pen.at(x, y, cakeSize, (p) => {
          // A plate under everything
          p.ball(deep(look, stuff.cream, 0.2), 0, 0.08, 1.86, 1.86 * FLAT);
          p.ball(stuff.cream, 0, 0, 1.86, 1.86 * FLAT);
          p.ball(lerpColor(stuff.cream, ink, 0.08), 0, 0, 1.7, 1.7 * FLAT, 0, 0);
          const inside = crew(7);
          if (plan === 0 || plan === 1 || plan === 3) {
            const [h1, h2, h3] = heights;
            const r1 = 1.56;
            drum(p, r1, h1, hue(0));
            creamRing(p, stuff, r1 * 0.94, -h1, 0.12, true);
            const cut: [number, number] = plan === 3 ? [-0.98, 0.72] : plan === 1 ? [-0.56, 1.06] : [-1.02, 0.66];
            // Swags of cream around the wall
            for (let k = 0; k < 7; k++) {
              const [a1, a2] = [Math.PI * (k / 7), Math.PI * ((k + 1) / 7)];
              const [p1, p2] = [[Math.cos(a1) * r1, Math.sin(a1) * r1 * FLAT - h1 + 0.2], [Math.cos(a2) * r1, Math.sin(a2) * r1 * FLAT - h1 + 0.2]];
              p.stroke(stuff.cream, 0.08, (c) => {
                c.moveTo(p1[0], p1[1]);
                c.quadraticCurveTo((p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2 + 0.42, p2[0], p2[1]);
              });
            }
            const rooms: [Room, number][] = plan === 0 ? [['sofa', 0.58]] : plan === 1 ? [['lift', 0.18]] : [['stairs', 0.14]];
            cutOut(p, stuff, r1, h1, cut, lerpColor(stuff.cream, ink, 0.08), (q, wide) => section(q, stuff, wide, h1, layers, flavour, rooms, hue(2), tenant, inside), flavour);
            creamRing(p, stuff, r1 * 0.97, -h1, 0.12, false, [cut[0] - 0.2, cut[1] + 0.2]);
            creamRing(p, stuff, r1, 0.02, 0.1, false, [cut[0] - 0.2, cut[1] + 0.2]);
            // The storey above stands further back
            p.at(0, -h1 - 0.12, 1, (q) => {
              const r2 = 1.02;
              if (plan === 1) colonnade(q, stuff, r2, h2 - 0.16, hue(3), (s) => person(s, 0, -0.12, 0.06, STANCES.wave, 'bucket', false, 0.6));
              else {
                drum(q, r2, h2, hue(1));
                creamRing(q, stuff, r2 * 0.95, -h2, 0.1, true);
                for (let k = 0; k < 9; k++) {
                  const t = Math.PI * (0.06 + k * 0.11);
                  q.disc(k % 2 ? stuff.cream : hue(3), Math.cos(t) * r2, Math.sin(t) * r2 * FLAT - h2 * (k % 2 ? 0.32 : 0.62), 0.075 * (0.4 + Math.sin(t) * 0.6), 0.075);
                }
                creamRing(q, stuff, r2 * 0.97, -h2, 0.1, false);
                creamRing(q, stuff, r2, 0.02, 0.09, false);
              }
              if (h3 > 0) q.at(0, -h2 - 0.06, 1, (s) => {
                const r3 = 0.56;
                drum(s, r3, h3, hue(4));
                creamRing(s, stuff, r3 * 0.95, -h3, 0.08, false);
                creamRing(s, stuff, r3, 0.02, 0.08, false);
                if (plan === 0) for (const [cx, cy, ch] of [[-0.3, -0.03, 0.5], [0.3, -0.03, 0.42], [0, 0.08, 0.66]]) candle(s, stuff, cx, cy - h3, ch, hue(cx > 0 ? 1 : 2));
                else person(s, 1, 0, -h3 + 0.05, plan === 1 ? STANCES.cheer : STANCES.wave, 'flag');
              });
              person(q, 2, -0.78, -h2 + (plan === 1 ? -0.02 : 0.04), STANCES.show, 'spatula', false, 0.74);
            });
            person(p, 3, 1.22, -h1 + 0.12, plan === 3 ? STANCES.point : STANCES.show, 'bag', true, 0.74);
          } else {
            const [h1, h2] = heights;
            block(p, stuff, 1.72, h1, hue(0), (q, wide) => section(q, stuff, wide, h1, layers, flavour, plan === 2 ? [['sofa', 0.14], ['lift', 1.12]] : [['bed', 0.4]], hue(2), tenant, inside), a);
            p.at(0, -h1 - 0.1, 1, (q) => {
              if (plan === 2) {
                block(q, stuff, 1.02, h2, hue(1), (s, wide) => section(s, stuff, wide, h2, Math.max(2, layers - 1), flavour + 1, [], hue(3), tenant, inside), 1 - a);
                for (const [cx, cy, ch] of [[-0.62, -0.02, 0.62], [0.62, -0.02, 0.5], [0, -0.22, 0.8]]) candle(q, stuff, cx, cy - h2, ch, hue(cx > 0 ? 2 : 4));
                person(q, 1, 0, -h2 + 0.2, STANCES.cheer, 'flag', false, 0.74);
              } else {
                // Two of them hold a spirit level on it, and it says no
                drum(q, 0.86, h2, hue(1));
                creamRing(q, stuff, 0.83, -h2, 0.1, false);
                creamRing(q, stuff, 0.86, 0.02, 0.09, false);
                person(q, 1, -0.56, -h2 + 0.02, { ...STANCES.show, hands: [[0.2, -0.6], [0.24, -0.62]], mood: 'open' }, 'none', false, 0.8);
                person(q, 0, 0.56, -h2 + 0.02, { ...STANCES.show, hands: [[0.2, -0.52], [0.24, -0.54]], mood: 'puff' }, 'none', true, 0.8);
                q.at(0, -h2 - 0.5, 1, (s) => {
                  s.box(stuff.safety, -0.52, -0.08, 1.04, 0.16, 0.03);
                  s.box(light(look, stuff.leaf, 0.6), -0.16, -0.05, 0.32, 0.1, 0.05, 0.02);
                  s.disc(pale, -0.09, -0.01, 0.045, 0.035);
                  for (const k of [-0.05, 0.05]) s.line(ink, 0.016, [k, -0.05], [k, 0.05]);
                }, 0.09);
              }
            });
            person(p, 3, 1.14, -h1 + 0.03, STANCES.show, 'bag', true, 0.74);
            person(p, 2, -1.12, -h1 + 0.05, STANCES.bow, 'spatula', false, 0.74);
          }
        });

        const beside = plan === 0 || plan === 2;
        if (jib > 0.38) pen.at(x + (flip ? 1 : -1) * 2.12, y - 0.4, 1, (p) => crane(p, stuff, distinct(ground, [toned(look, colors[wrap(col + row, colors.length)], 0.6), stuff.safety, ink, pale], 80), tall + 1.6 + jib * 0.2, beside ? 1.42 : 2.24, beside ? 1.2 : 0.62, crew(9)), 0, flip);

        // Scaffold with a ladder on one side
        const side = flip ? -1 : 1;
        const sx = x + side * 1.66 * cakeSize;
        if (b < 0.72) {
          const levels = [0.86, 1.62];
          const [w, bottom] = [0.44, y + 0.34];
          for (const s of [-w, w]) {
            pen.line(ink, 0.07, [sx + s, bottom], [sx + s, bottom - 2.1]);
            pen.line(stuff.steel, 0.036, [sx + s, bottom], [sx + s, bottom - 2.1]);
          }
          pen.line(stuff.steel, 0.036, [sx - w, bottom - 0.05], [sx + w, bottom - 0.8]);
          levels.forEach((level, k) => {
            person(pen, 4 + k, sx + (k ? -0.12 : 0.1), bottom - level, k ? STANCES.wave : STANCES.show, k ? 'spatula' : 'bag', side > 0, 0.72);
            pen.box(stuff.wood, sx - w - 0.1, bottom - level, w * 2 + 0.2, 0.09, 0.02);
          });
        } else {
          ladder(pen, stuff.wood, sx + side * 0.2, y + 0.4, 1.9, -side * 0.28);
          person(pen, 4, sx + side * 0.1, y - 0.36, STANCES.climb, 'none', side > 0, 0.76);
        }

        // In front: plans, a barrow, and once in a while the opening with a paper knife
        const fy = y + 1.02;
        if (plan === 3 || (plan === 0 && c2 < 0.5)) {
          pen.at(x - side * 0.5, fy - 0.62, 1, (p) => {
            const blade = lerpColor(pale, ink, 0.04);
            p.form(blade, (c) => {
              c.moveTo(-1.5, 0.1);
              c.quadraticCurveTo(-1.42, -0.24, -0.9, -0.26);
              c.lineTo(0.5, -0.26);
              c.lineTo(0.5, 0.1);
              c.closePath();
            });
            // Folds and sticky tape show that it is paper
            for (const k of [-1, -0.55, -0.1, 0.3]) p.facet(lerpColor(pale, ink, 0.14), [k, -0.25], [k + 0.16, -0.25], [k + 0.04, 0.09]);
            for (const k of [-0.76, 0.12]) p.at(k, -0.06, 1, (q) => q.flat(withAlpha(stuff.safety, 0.8), -0.12, -0.04, 0.24, 0.08), 0.5);
            p.box(hue(1), 0.46, -0.22, 0.86, 0.26, 0.1);
            for (const k of [0.66, 0.9, 1.14]) p.disc(pale, k, -0.09, 0.04);
            for (const s of [-1, 1]) p.poly(stuff.jam, [[0.46, -0.08], [0.46 + s * 0.24, -0.26], [0.46 + s * 0.24, 0.1]], 0.026);
          }, -0.06 * side, side < 0);
          for (const k of [0, 1, 2]) if (here(5 + (k % 2))) pen.at(x - side * 0.5 + (k - 1) * 0.86, fy, 0.86, (q) => drawPerson(q, k < 2 ? crew(5 + k) : crew(10), { ...STANCES.carry, hands: [[-0.15, -0.72], [0.15, -0.72]], neck: [0, -0.78], mood: k === 1 ? 'laugh' : 'smile' }), 0, false, 0.03);
        } else {
          person(pen, 5, x - 0.9, fy, STANCES.hold, 'plan', false, 0.92);
          person(pen, 6, x - 0.36, fy + 0.04, STANCES.think, 'none', true, 0.92);
          if (here(5)) pen.at(x + 0.7, fy, 1, (p) => {
            // A barrow full of strawberries
            p.line(ink, 0.05, [-0.42, -0.34], [0.36, -0.1]);
            p.poly(hue(3), [[-0.3, -0.42], [0.46, -0.42], [0.3, -0.12], [-0.12, -0.12]]);
            for (const [bx, by] of [[-0.12, -0.48], [0.28, -0.48], [0.08, -0.58]]) p.at(bx, by, 0.15, (q) => {
              q.blob(stuff.cherry, [[0, 1], [-0.8, -0.1], [-0.5, -0.7], [0.5, -0.7], [0.8, -0.1]], 0.16);
              q.form(stuff.leaf, starPath(5, 0.6, 0.25), 0.08);
              for (const [sx2, sy2] of [[-0.3, 0.05], [0.3, 0.05], [0, 0.4]]) q.disc(stuff.fire, sx2, sy2, 0.09);
            });
            p.ball(ink, 0.36, -0.06, 0.12);
            p.disc(stuff.steel, 0.36, -0.06, 0.05);
          });
          person(pen, 10, x + 0.16, fy - 0.02, { ...STANCES.walk, hands: [[0.12, -0.42], [0.16, -0.4]] }, 'none', false, 0.86);
        }
      }
    }
    ctx.restore();
  },
};
