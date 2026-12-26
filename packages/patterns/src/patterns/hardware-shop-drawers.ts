import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'drawerSize', label: 'Drawer Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stock', label: 'Stock (tidy to overflowing)', min: 0.15, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'customers', label: 'Customers', min: 0.35, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── What is in the drawers. Every thing fits into a circle with a radius of one. ─────────

/** Metal, a strong colour, a pale one, and the colour behind */
interface Tint {
  metal: string;
  hue: string;
  pale: string;
  back: string;
}
type Thing = (pen: Pen, tint: Tint) => void;
const round = (from: number, to: number, steps: number, r: (t: number, i: number) => number) => (c: Ctx) => {
  for (let i = 0; i <= steps; i++) c.lineTo(...polar(r(i / steps, i), mix(from, to, i / steps)));
  c.closePath();
};
const hole = (pen: Pen, tint: Tint, x: number, y: number, r: number) => pen.ball(tint.back, x, y, r);
const tilt = (draw: Thing, turn: number): Thing => (pen, tint) => pen.at(0, 0, 1, (p) => draw(p, tint), turn);

const screw: Thing = (pen, { metal }) => {
  pen.poly(metal, [[-0.13, -0.6], [0.13, -0.6], [0.13, 0.55], [0, 0.98], [-0.13, 0.55]]);
  for (let k = 0; k < 6; k++) pen.line(deep(pen.look, metal, 0.5), 0.09, [-0.22, -0.28 + k * 0.17], [0.22, -0.38 + k * 0.17]);
  pen.form(metal, (c) => {
    c.moveTo(-0.42, -0.6);
    c.quadraticCurveTo(-0.38, -1, 0, -1);
    c.quadraticCurveTo(0.38, -1, 0.42, -0.6);
    c.closePath();
  });
  pen.line(pen.look.ink, 0.09, [-0.16, -0.8], [0.16, -0.8]);
};
const nail: Thing = (pen, { metal }) => {
  pen.poly(metal, [[-0.08, -0.8], [0.08, -0.8], [0.08, 0.7], [0, 1], [-0.08, 0.7]]);
  pen.box(metal, -0.3, -0.98, 0.6, 0.18, 0.06);
};
const pliers: Thing = (pen, { metal, hue }) => {
  for (const s of [-1, 1]) {
    pen.limb(hue, [[s * 0.08, 0.05], [s * 0.42, 0.45], [s * 0.34, 1]], [0.12, 0.14, 0.12]);
    pen.form(metal, (c) => {
      c.moveTo(0, 0.12);
      c.lineTo(s * 0.3, -0.12);
      c.quadraticCurveTo(s * 0.34, -0.6, s * 0.08, -0.95);
      c.lineTo(s * 0.02, -0.1);
      c.closePath();
    });
  }
  pen.ball(metal, 0, 0, 0.18);
};

const THINGS: readonly Thing[] = [
  tilt(screw, 0.5),
  tilt(nail, -0.6),
  (pen, { metal }) => { // Hinge
    for (const s of [-1, 1]) {
      pen.box(metal, s < 0 ? -0.95 : 0.1, -0.75, 0.85, 1.5, 0.12);
      for (const y of [-0.45, 0, 0.45]) pen.disc(pen.look.ink, s * 0.58, y, 0.1);
    }
    for (let k = 0; k < 4; k++) pen.box(light(pen.look, metal, 0.3), -0.13, -0.8 + k * 0.4, 0.26, 0.38, 0.06);
  },
  (pen, { metal, hue }) => { // Tap
    pen.limb(metal, [[-0.9, -0.05], [0, -0.08], [0.55, 0.05], [0.62, 0.5]], [0.2, 0.22, 0.2, 0.17]);
    pen.box(metal, -0.98, -0.32, 0.2, 0.54, 0.05);
    pen.box(metal, -0.1, -0.5, 0.2, 0.3, 0.02);
    pen.limb(hue, [[-0.45, -0.62], [0.45, -0.62]], [0.14, 0.14]);
    pen.form(pen.look.brights.length ? near(pen.look, 205, 0.6) : hue, (c) => {
      c.moveTo(0.62, 0.66);
      c.quadraticCurveTo(0.84, 1, 0.62, 1.02);
      c.quadraticCurveTo(0.4, 1, 0.62, 0.66);
    }, 0.05);
  },
  (pen, { metal, hue }) => { // Coat hook with two arms
    for (const s of [-1, 1]) {
      pen.limb(metal, [[0, 0.3], [s * 0.35, 0.62], [s * 0.72, 0.4], [s * 0.76, 0.02]], [0.17, 0.15, 0.13, 0.1]);
      pen.ball(hue, s * 0.77, -0.1, 0.18);
    }
    pen.form(metal, (c) => c.ellipse(0, -0.05, 0.36, 0.92, 0, 0, TAU));
    for (const y of [-0.62, 0.55]) pen.disc(pen.look.ink, 0, y, 0.1);
  },
  (pen, { metal, pale }) => { // Bulb
    const glow = lerpColor(near(pen.look, 48, 0.86), pale, 0.2);
    pen.form(glow, (c) => {
      c.moveTo(-0.26, 0.42);
      c.bezierCurveTo(-0.3, 0.1, -0.68, 0, -0.68, -0.35);
      c.arc(0, -0.35, 0.68, Math.PI, 0);
      c.bezierCurveTo(0.68, 0, 0.3, 0.1, 0.26, 0.42);
      c.closePath();
    });
    pen.curve(deep(pen.look, glow, 0.6), 0.07, [[-0.12, 0.4], [-0.22, -0.2], [-0.08, -0.36], [0, -0.16], [0.08, -0.36], [0.22, -0.2], [0.12, 0.4]]);
    pen.box(metal, -0.27, 0.42, 0.54, 0.42, 0.08);
    for (const y of [0.55, 0.69]) pen.line(deep(pen.look, metal, 0.5), 0.05, [-0.26, y], [0.26, y - 0.04]);
    pen.disc(pen.look.ink, 0, 0.9, 0.13, 0.08);
  },
  (pen, tint) => { // Key
    pen.at(0, 0, 1, (p) => {
      p.box(tint.metal, -0.1, -0.1, 1.05, 0.2, 0.04);
      p.box(tint.metal, 0.52, 0.05, 0.14, 0.32, 0.03);
      p.box(tint.metal, 0.78, 0.05, 0.14, 0.24, 0.03);
      p.ball(tint.metal, -0.5, 0, 0.46);
      hole(p, tint, -0.5, 0, 0.23);
    }, -0.6);
  },
  (pen, { metal, hue }) => { // Padlock
    pen.stroke(deep(pen.look, metal, 0.72), 0.3, (c) => c.arc(0, -0.3, 0.42, Math.PI, 0));
    pen.stroke(metal, 0.18, (c) => c.arc(0, -0.3, 0.42, Math.PI, 0));
    pen.box(hue, -0.7, -0.25, 1.4, 1.1, 0.18);
    pen.disc(pen.look.ink, 0, 0.2, 0.15);
    pen.poly(pen.look.ink, [[-0.07, 0.25], [0.07, 0.25], [0.11, 0.55], [-0.11, 0.55]], 0);
  },
  (pen, tint) => { // Gear
    pen.form(tint.metal, round(0, TAU, 40, (_, i) => (i % 4 < 2 ? 0.95 : 0.7)));
    hole(pen, tint, 0, 0, 0.28);
    for (let k = 0; k < 5; k++) hole(pen, tint, ...polar(0.48, k * 1.257), 0.09);
  },
  (pen, tint) => { // Nut
    pen.form(tint.metal, round(0, TAU, 6, () => 0.9));
    pen.ball(light(pen.look, tint.metal, 0.3), 0, 0, 0.6);
    hole(pen, tint, 0, 0, 0.42);
  },
  (pen, { metal }) => { // Bolt
    pen.at(0, 0, 1, (p) => {
      p.box(metal, -0.2, -0.4, 0.4, 1.35, 0.06);
      for (let k = 0; k < 5; k++) p.line(deep(p.look, metal, 0.5), 0.07, [-0.2, 0.2 + k * 0.15], [0.2, 0.12 + k * 0.15]);
      p.box(metal, -0.55, -0.95, 1.1, 0.55, 0.08);
      for (const x of [-0.2, 0.2]) p.line(deep(p.look, metal, 0.4), 0.05, [x, -0.9], [x, -0.45]);
    }, 0.55);
  },
  (pen, { metal }) => { // Spring
    for (const [w, tone] of [[0.24, deep(pen.look, metal, 0.72)], [0.12, metal]] as const) pen.stroke(tone, w, (c) => {
      c.moveTo(-0.5, -0.95);
      for (let k = 0; k < 6; k++) {
        c.lineTo(0.5, -0.8 + k * 0.32);
        c.lineTo(-0.5, -0.64 + k * 0.32);
      }
    });
  },
  (pen, { metal, hue }) => { // Hammer
    pen.at(0, 0, 1, (p) => {
      p.box(hue, -0.12, -0.6, 0.24, 1.6, 0.1);
      p.form(metal, (c) => {
        c.moveTo(-0.5, -0.88);
        c.lineTo(0.2, -0.88);
        c.quadraticCurveTo(0.7, -0.86, 0.85, -0.42);
        c.quadraticCurveTo(0.5, -0.56, 0.2, -0.5);
        c.lineTo(-0.5, -0.5);
        c.closePath();
      });
      p.box(metal, -0.72, -0.96, 0.24, 0.54, 0.05);
    }, 0.4);
  },
  (pen, { metal, hue }) => { // Saw
    pen.at(0, 0.05, 1, (p) => {
      p.form(metal, (c) => {
        c.moveTo(-0.3, -0.35);
        c.lineTo(1, -0.1);
        c.lineTo(1, 0.1);
        for (let k = 0; k < 9; k++) {
          c.lineTo(1 - k * 0.144 - 0.07, 0.24);
          c.lineTo(1 - (k + 1) * 0.144, 0.1 + k * 0.02);
        }
        c.closePath();
      });
      p.form(hue, (c) => c.roundRect(-0.95, -0.42, 0.72, 0.78, 0.24));
      p.form(p.look.ink, (c) => c.roundRect(-0.76, -0.2, 0.3, 0.32, 0.12), 0);
    }, -0.5);
  },
  tilt(pliers, 0.35),
  (pen, tint) => { // Spanner
    pen.at(0, 0, 1, (p) => {
      p.box(tint.metal, -0.16, -0.6, 0.32, 1.2, 0);
      for (const s of [-1, 1]) {
        p.ball(tint.metal, 0, s * 0.65, 0.36);
        p.poly(tint.back, [[-0.15, s * 1.05], [0.15, s * 1.05], [0.13, s * 0.62], [-0.13, s * 0.62]], 0);
      }
      p.flat(tint.metal, -0.13, -0.55, 0.26, 1.1);
    }, 0.6);
  },
  (pen, { metal, hue }) => { // Screwdriver
    pen.at(0, 0, 1, (p) => {
      p.box(metal, -0.08, -0.1, 0.16, 0.95, 0);
      p.poly(metal, [[-0.08, 0.8], [0.08, 0.8], [0.15, 1.02], [-0.15, 1.02]]);
      p.form(hue, (c) => c.roundRect(-0.27, -1, 0.54, 0.95, 0.2));
      for (const x of [-0.1, 0.1]) p.line(deep(p.look, hue, 0.4), 0.05, [x, -0.85], [x, -0.2]);
    }, -0.6);
  },
  (pen, { metal, hue, pale }) => { // Paint brush
    pen.at(0, 0, 1, (p) => {
      p.limb(hue, [[0, -0.98], [0, -0.5], [0, -0.2]], [0.13, 0.15, 0.2]);
      p.box(metal, -0.42, -0.2, 0.84, 0.32, 0.04);
      p.form(pale, (c) => {
        c.moveTo(-0.4, 0.12);
        c.lineTo(0.4, 0.12);
        c.lineTo(0.42, 0.75);
        c.quadraticCurveTo(0, 1.1, -0.42, 0.75);
        c.closePath();
      });
      p.form(near(p.look, 4, 0.5), (c) => {
        c.moveTo(-0.41, 0.62);
        c.quadraticCurveTo(0, 0.45, 0.41, 0.62);
        c.lineTo(0.42, 0.75);
        c.quadraticCurveTo(0, 1.1, -0.42, 0.75);
        c.closePath();
      }, 0.03);
    }, 0.4);
  },
  (pen, { metal, hue }) => { // Paint tin
    pen.arc(pen.look.ink, 0.07, 0, -0.35, 0.68, Math.PI, TAU);
    pen.box(metal, -0.68, -0.4, 1.36, 1.25, 0.1);
    pen.flat(hue, -0.65, -0.05, 1.3, 0.6);
    pen.ball(hue, 0, -0.4, 0.68, 0.18);
    pen.limb(hue, [[0.35, -0.35], [0.36, 0.12]], [0.1, 0.12], 0);
  },
  (pen, { hue }) => { // Rope
    pen.ball(hue, 0, 0.05, 0.9, 0.85);
    for (const r of [0.7, 0.5, 0.3]) pen.arc(deep(pen.look, hue, 0.5), 0.07, 0, 0.05, r, 0.4, TAU + 0.1);
    pen.limb(hue, [[0.7, 0.5], [0.95, 0.75], [0.8, 0.98]], [0.12, 0.11, 0.1]);
  },
  (pen, { metal }) => { // Chain
    for (const [x, y, t] of [[-0.6, -0.55, 0.78], [-0.02, 0.0, 0.78], [0.56, 0.55, 0.78]]) {
      pen.stroke(deep(pen.look, metal, 0.72), 0.3, (c) => c.ellipse(x, y, 0.42, 0.24, t, 0, TAU));
      pen.stroke(metal, 0.17, (c) => c.ellipse(x, y, 0.42, 0.24, t, 0, TAU));
    }
  },
  (pen, { metal, hue }) => { // Pulley
    pen.line(pen.look.ink, 0.08, [-0.42, 0.1], [-0.42, 1]);
    pen.line(pen.look.ink, 0.08, [0.42, 0.1], [0.42, 0.7]);
    pen.ball(hue, 0, 0.05, 0.5);
    pen.limb(metal, [[0, -0.6], [0, 0.1]], [0.17, 0.2]);
    pen.arc(metal, 0.12, 0, -0.78, 0.17, 0, TAU);
    pen.disc(pen.look.ink, 0, 0.05, 0.09);
  },
  (pen, { metal, hue }) => { // Castor
    pen.box(metal, -0.6, -0.95, 1.2, 0.26, 0.05);
    pen.poly(metal, [[-0.35, -0.7], [0.35, -0.7], [0.3, 0.35], [0.05, 0.35]]);
    pen.ball(pen.look.ink, 0.15, 0.38, 0.56);
    pen.ball(hue, 0.15, 0.38, 0.32, 0.32, 0, 0);
    pen.disc(metal, 0.15, 0.38, 0.12);
  },
  (pen, { hue }) => { // Bell
    const brass = near(pen.look, 44, 0.68);
    pen.disc(pen.look.ink, 0, 0.75, 0.17);
    pen.form(brass, (c) => {
      c.moveTo(-0.85, 0.62);
      c.quadraticCurveTo(-0.5, 0.4, -0.5, -0.2);
      c.bezierCurveTo(-0.45, -0.9, 0.45, -0.9, 0.5, -0.2);
      c.quadraticCurveTo(0.5, 0.4, 0.85, 0.62);
      c.closePath();
    });
    pen.limb(hue, [[-0.2, -0.85], [0.2, -0.85]], [0.12, 0.12]);
  },
  (pen, { metal, hue }) => { // Plug
    for (const x of [-0.25, 0.25]) pen.box(metal, x - 0.08, -1, 0.16, 0.5, 0.04);
    pen.form(hue, (c) => {
      c.moveTo(-0.6, -0.5);
      c.lineTo(0.6, -0.5);
      c.lineTo(0.55, 0);
      c.quadraticCurveTo(0.4, 0.4, 0.17, 0.45);
      c.lineTo(-0.17, 0.45);
      c.quadraticCurveTo(-0.4, 0.4, -0.55, 0);
      c.closePath();
    });
    pen.curve(pen.look.ink, 0.12, [[0, 0.5], [0.05, 0.8], [0.35, 0.8], [0.5, 1]]);
  },
  (pen, { metal, pale, hue }) => { // Candle
    pen.at(0, 0, 1, (p) => {
      p.box(pale, -0.24, -0.35, 0.48, 1.05, 0.05);
      p.limb(pale, [[-0.17, -0.3], [-0.19, 0.1]], [0.07, 0.09], 0);
      p.form(near(p.look, 36, 0.7), (c) => {
        c.moveTo(0, -1);
        c.quadraticCurveTo(0.3, -0.6, 0, -0.44);
        c.quadraticCurveTo(-0.3, -0.6, 0, -1);
      });
      p.ball(metal, 0, 0.75, 0.62, 0.17);
      p.arc(hue, 0.1, 0.68, 0.68, 0.16, -2, 2);
    });
  },
  (pen, { metal, hue }) => { // Funnel
    pen.poly(metal, [[-0.12, 0.1], [0.12, 0.1], [0.07, 0.98], [-0.07, 0.85]]);
    pen.poly(metal, [[-0.85, -0.6], [0.85, -0.6], [0.14, 0.2], [-0.14, 0.2]]);
    pen.ball(hue, 0, -0.62, 0.86, 0.2);
  },
  (pen, { metal, hue }) => { // Oil can
    pen.limb(metal, [[0.1, -0.2], [0.5, -0.65], [0.98, -0.8]], [0.13, 0.08, 0.04]);
    pen.arc(pen.look.ink, 0.1, -0.55, 0.15, 0.33, 1.4, 5);
    pen.poly(hue, [[-0.55, 0.8], [0.55, 0.8], [0.18, -0.25], [-0.18, -0.25]]);
    pen.box(metal, -0.62, 0.72, 1.24, 0.2, 0.06);
  },
  (pen, { metal, hue, pale }) => { // Tape measure
    pen.box(near(pen.look, 48, 0.8), 0.1, 0.5, 0.88, 0.26, 0);
    for (let k = 0; k < 6; k++) pen.line(pen.look.ink, 0.045, [0.25 + k * 0.13, 0.5], [0.25 + k * 0.13, k % 2 ? 0.6 : 0.68]);
    pen.box(hue, -0.85, -0.65, 1.3, 1.42, 0.4);
    pen.ball(metal, -0.2, 0.05, 0.42);
    pen.disc(pale, -0.2, 0.05, 0.18);
  },
  (pen, { hue, metal }) => { // Spirit level
    pen.at(0, 0, 1, (p) => {
      p.box(hue, -1, -0.28, 2, 0.56, 0.06);
      p.box(near(p.look, 80, 0.8), -0.32, -0.15, 0.64, 0.24, 0.1, 0.05);
      p.disc(p.look.pale, 0.08, -0.03, 0.12, 0.08);
      for (const x of [-0.72, 0.72]) p.ball(metal, x, 0, 0.15);
    }, -0.3);
  },
  (pen, { metal, hue }) => { // Plane
    pen.box(hue, -0.95, 0.2, 1.9, 0.45, 0.08);
    pen.poly(metal, [[-0.05, 0.22], [0.2, 0.22], [0.5, -0.5], [0.3, -0.58]]);
    pen.limb(hue, [[-0.55, 0.2], [-0.68, -0.25]], [0.16, 0.14]);
    pen.ball(hue, 0.7, 0.08, 0.17);
    pen.curve(pen.look.pale, 0.1, [[0.1, 0.1], [0.0, -0.3], [-0.25, -0.35], [-0.2, -0.1]]);
  },
  (pen, { metal, hue }) => { // Trowel
    pen.at(0, 0, 1, (p) => {
      p.line(p.look.ink, 0.16, [0, 0.1], [0, 0.45]);
      p.line(metal, 0.08, [0, 0.1], [0, 0.45]);
      p.poly(metal, [[0, -1], [0.52, -0.1], [0.3, 0.15], [-0.3, 0.15], [-0.52, -0.1]]);
      p.limb(hue, [[0, 0.5], [0, 0.95]], [0.12, 0.15]);
    }, 0.6);
  },
  (pen, { metal, hue }) => { // Clamp
    pen.stroke(deep(pen.look, hue, 0.72), 0.32, (c) => {
      c.moveTo(-0.35, -0.75);
      c.lineTo(0.5, -0.75);
      c.lineTo(0.5, 0.45);
      c.lineTo(-0.35, 0.45);
    });
    pen.stroke(hue, 0.2, (c) => {
      c.moveTo(-0.35, -0.75);
      c.lineTo(0.5, -0.75);
      c.lineTo(0.5, 0.45);
      c.lineTo(-0.35, 0.45);
    });
    pen.box(metal, -0.42, -0.1, 0.18, 1, 0.04);
    pen.ball(metal, -0.33, -0.14, 0.24, 0.1);
    pen.limb(metal, [[-0.62, 0.92], [-0.04, 0.92]], [0.07, 0.07]);
  },
  (pen, { metal, hue }) => { // Pipe with a bend
    pen.limb(metal, [[-0.8, -0.35], [-0.05, -0.42], [0.4, 0], [0.34, 0.8]], [0.25, 0.25, 0.25, 0.25]);
    pen.box(hue, -0.98, -0.7, 0.28, 0.7, 0.05);
    pen.box(hue, 0, 0.66, 0.7, 0.28, 0.05);
  },
  (pen, { metal, hue }) => { // Door handle
    pen.box(metal, -0.55, -0.95, 0.5, 1.9, 0.2);
    pen.limb(hue, [[-0.3, -0.35], [0.3, -0.4], [0.8, -0.3]], [0.16, 0.12, 0.14]);
    pen.disc(pen.look.ink, -0.3, 0.35, 0.11);
    pen.poly(pen.look.ink, [[-0.35, 0.38], [-0.25, 0.38], [-0.21, 0.65], [-0.39, 0.65]], 0);
  },
  (pen, { hue, pale }) => { // Magnet
    for (const [w, tone] of [[0.52, deep(pen.look, hue, 0.72)], [0.4, hue]] as const) {
      pen.ctx.lineCap = 'butt';
      pen.stroke(tone, w, (c) => {
        pen.ctx.lineCap = 'butt';
        c.moveTo(-0.55, 0.7);
        c.lineTo(-0.55, -0.1);
        c.arc(0, -0.15, 0.55, Math.PI, 0);
        c.lineTo(0.55, 0.7);
      });
    }
    for (const x of [-0.55, 0.55]) pen.box(pale, x - 0.2, 0.48, 0.4, 0.38, 0, 0.05);
  },
  (pen, { hue, metal }) => { // Clothes peg
    pen.at(0, 0, 1, (p) => {
      for (const s of [-1, 1]) p.poly(hue, [[s * 0.03, -0.95], [s * 0.3, -0.9], [s * 0.26, 0.2], [s * 0.45, 0.95], [s * 0.16, 0.95], [s * 0.03, 0.15]]);
      p.box(metal, -0.36, -0.12, 0.72, 0.16, 0.06);
    }, -0.5);
  },
  (pen, { metal, hue }) => { // Scissors
    for (const s of [-1, 1]) {
      pen.poly(metal, [[-s * 0.06, 0.1], [s * 0.3, -0.95], [s * 0.12, 0.2]]);
      pen.stroke(deep(pen.look, hue, 0.72), 0.24, (c) => c.ellipse(s * 0.4, 0.62, 0.24, 0.3, s * 0.4, 0, TAU));
      pen.stroke(hue, 0.13, (c) => c.ellipse(s * 0.4, 0.62, 0.24, 0.3, s * 0.4, 0, TAU));
    }
    pen.disc(pen.look.ink, 0, 0.08, 0.08);
  },
  (pen, { metal, hue }) => { // Torch
    pen.at(0, 0, 1, (p) => {
      p.poly(withAlpha(near(p.look, 50, 0.88), 0.75), [[-0.35, -0.5], [0.35, -0.5], [0.72, -1.1], [-0.72, -1.1]], 0);
      p.box(hue, -0.2, -0.15, 0.4, 1.1, 0.08);
      p.poly(metal, [[-0.4, -0.52], [0.4, -0.52], [0.2, -0.1], [-0.2, -0.1]]);
      p.disc(p.look.pale, 0, 0.2, 0.08, 0.13);
    }, 0.7);
  },
  (pen, { hue }) => { // Ball of string
    pen.ball(hue, 0, 0, 0.82);
    for (const k of [-0.5, -0.2, 0.1, 0.4]) pen.stroke(deep(pen.look, hue, 0.4), 0.07, (c) => c.ellipse(0, 0, 0.8, Math.abs(k) + 0.12, 0.7 + k * 0.4, 0.2, Math.PI - 0.2));
    pen.curve(hue, 0.1, [[0.55, 0.6], [0.8, 0.85], [0.98, 0.65]]);
  },
  (pen, { metal, hue }) => { // Wing nut
    for (const s of [-1, 1]) pen.blob(metal, [[s * 0.2, 0.2], [s * 0.35, -0.4], [s * 0.85, -0.65], [s * 0.9, -0.1], [s * 0.5, 0.3]]);
    pen.poly(metal, [[-0.32, 0.6], [0.32, 0.6], [0.24, -0.1], [-0.24, -0.1]]);
    pen.ball(hue, 0, -0.1, 0.24, 0.12);
  },
  (pen, { metal, hue, pale }) => { // Drill
    pen.at(0, -0.1, 1, (p) => {
      p.limb(hue, [[-0.5, 0], [-0.55, 0.85]], [0.2, 0.18]);
      p.form(hue, (c) => c.roundRect(-0.85, -0.42, 1.05, 0.62, 0.2));
      p.poly(metal, [[0.2, -0.3], [0.45, -0.2], [0.45, 0], [0.2, 0.1]]);
      p.line(p.look.ink, 0.16, [0.48, -0.1], [0.96, -0.1]);
      p.line(metal, 0.08, [0.48, -0.1], [0.96, -0.1]);
      p.disc(pale, -0.45, -0.12, 0.13);
    });
  },
  (pen, { metal, hue }) => { // Wall lamp
    pen.box(metal, -0.9, -0.8, 0.2, 1.1, 0.06);
    pen.curve(pen.look.ink, 0.11, [[-0.75, -0.5], [-0.1, -0.85], [0.3, -0.55]]);
    pen.disc(near(pen.look, 48, 0.86), 0.3, 0.22, 0.24);
    pen.form(hue, (c) => {
      c.moveTo(-0.35, 0.2);
      c.quadraticCurveTo(-0.2, -0.55, 0.3, -0.58);
      c.quadraticCurveTo(0.8, -0.55, 0.95, 0.2);
      c.closePath();
    });
  },
];

// ── Drawers ─────────

interface Shop {
  pen: Pen;
  look: Look;
  wood: string;
  dark: string;
  brass: string;
  colors: readonly string[];
}

/** Ways to fill a block of four by five places with drawers: column, row, width, height */
const BLOCKS: readonly (readonly (readonly [number, number, number, number])[])[] = [
  [[0, 0, 1, 1], [1, 0, 1, 1], [2, 0, 2, 2], [0, 1, 2, 1], [0, 2, 1, 1], [1, 2, 1, 1], [2, 2, 1, 1], [3, 2, 1, 1], [0, 3, 2, 2], [2, 3, 2, 1], [2, 4, 1, 1], [3, 4, 1, 1]],
  [[0, 0, 2, 2], [2, 0, 1, 1], [3, 0, 1, 1], [2, 1, 1, 1], [3, 1, 1, 1], [0, 2, 1, 1], [1, 2, 2, 1], [3, 2, 1, 1], [0, 3, 1, 1], [1, 3, 1, 1], [2, 3, 2, 2], [0, 4, 2, 1]],
  [[0, 0, 1, 1], [1, 0, 2, 1], [3, 0, 1, 1], [0, 1, 1, 1], [1, 1, 2, 2], [3, 1, 1, 1], [0, 2, 1, 1], [3, 2, 1, 1], [0, 3, 2, 1], [2, 3, 1, 1], [3, 3, 1, 1], [0, 4, 1, 1], [1, 4, 1, 1], [2, 4, 2, 1]],
];

function front({ pen, look, brass }: Shop, w: number, h: number, wood: string, thing: Thing, tint: Tint) {
  pen.box(wood, 0.03, 0.03, w - 0.06, h - 0.06, 0.04);
  pen.flat(light(look, wood, 0.22), 0.05, 0.05, w - 0.1, 0.045, 0.02);
  const face = lerpColor(wood, look.pale, 0.12);
  pen.box(face, 0.1, 0.12, w - 0.2, h - 0.22, 0.04, 0.014);
  const r = Math.min(w * 0.34, h * 0.32) * (h > 1.2 ? 1.08 : 1);
  const y = h * 0.46;
  const set = { ...tint, back: face };
  if (w > h * 1.6) for (const s of [-1, 1]) pen.at(w / 2 + s * w * 0.22, y, r, (p) => thing(p, set), s * 0.16, s < 0, 0.08);
  else pen.at(w / 2, y, r, (p) => thing(p, set), 0, false, 0.08);
  // A pull below the picture
  const k = h > 1.2 ? 1.4 : 1;
  pen.form(brass, (c) => {
    c.moveTo(w / 2 - 0.13 * k, h - 0.12);
    c.arc(w / 2, h - 0.12, 0.13 * k, Math.PI, 0);
    c.closePath();
  }, 0.02);
}

/** Pulled out: the open top is seen from above, the front hangs lower and is a little larger. */
function pulled(shop: Shop, w: number, h: number, wood: string, thing: Thing, tint: Tint, inside: (pen: Pen) => void) {
  const { pen, look, dark } = shop;
  pen.flat(dark, 0.03, 0.03, w - 0.06, h - 0.06, 0.03);
  const [far, drop] = [h * 0.12, h * 0.42];
  pen.flat(withAlpha(look.ink, 0.3), -0.02, h + drop * 0.6, w + 0.1, 0.16);
  pen.poly(deep(look, wood, 0.45), [[0.1, far], [w - 0.1, far], [w + 0.05, drop], [-0.05, drop]]);
  pen.at(w / 2, drop, 1, inside);
  pen.at(-0.05, drop - 0.03, 1, (p) => {
    p.ctx.scale((w + 0.1) / w, 1);
    front({ ...shop, pen: p }, w, h, wood, thing, tint);
  });
}

// ── People in the shop. Their feet are on y = 0; the pen has the units of the drawers. ─────────

interface Act {
  shop: Shop;
  pen: Pen;
  look: Look;
  tint: Tint;
  person: (k: number, x: number, y: number, pose: Pose, change?: Partial<Wear>, extra?: Extras, size?: number, mirror?: boolean) => void;
}
const TALL = 2.35;
const frontPose = (hands: readonly [Dot, Dot], mood: Mood = 'smile'): Pose => ({ ...STANCES.stand, hands, mood });

function counter({ pen, look, wood, brass, colors }: Shop, w: number, k: number) {
  const top = -0.98;
  pen.solid(deep(look, wood, 0.1), (c) => c.rect(-w / 2, top, w, -top), -0.1, 0);
  const n = Math.round(w / 0.62);
  for (let i = 0; i < n; i++) {
    const x = -w / 2 + (i + 0.5) * (w / n);
    pen.box(wrap(i + k, 2) ? lerpColor(wood, look.pale, 0.16) : toned(look, colors[wrap(k, colors.length)], 0.42), x - 0.24, top + 0.24, 0.48, 0.56, 0.04, 0.02);
    pen.ball(brass, x, top + 0.52, 0.05, 0.05, 0, 0.015);
  }
  pen.box(lerpColor(wood, look.pale, 0.3), -w / 2 - 0.12, top - 0.1, w + 0.24, 0.16, 0.04);
}
const say = (pen: Pen, x: number, y: number, w: number, h: number, side: number) => {
  const { look } = pen;
  pen.form(look.pale, (c) => {
    c.moveTo(x - side * w * 0.1, y + h * 0.4);
    c.lineTo(x - side * w * 0.42, y + h * 0.86);
    c.lineTo(x - side * w * 0.3, y + h * 0.3);
    c.closePath();
  }, 0.03);
  pen.ball(look.pale, x, y, w / 2, h / 2);
  pen.poly(look.pale, [[x - side * w * 0.12, y + h * 0.36], [x - side * w * 0.38, y + h * 0.7], [x - side * w * 0.31, y + h * 0.26]], 0);
};

const ACTS: readonly ((act: Act) => void)[] = [
  ({ pen, look, tint, person }) => { // Looks for a screw that he cannot describe
    person(0, -0.55, 0, frontPose([[-0.24, -0.86], [0.24, -0.92]], 'open'));
    say(pen, 0.5, -2.45, 1.2, 0.86, 1);
    pen.at(0.5, -2.45, 0.3, (p) => {
      p.curve(near(look, 4, 0.48), 0.14, [[-1.3, 0.2], [-0.8, -0.5], [-0.4, 0.5], [0, -0.5], [0.4, 0.4], [0.7, -0.3], [0.9, 0.1]]);
      p.at(1.2, -0.05, 0.6, (q) => screw(q, tint), 1.2, false, 0.09);
    });
    person(1, 0.85, 0, STANCES.think, {}, undefined, 1, true);
  },
  ({ shop, pen, person, tint }) => { // A boy buys one nail
    person(0, 0.55, 0, frontPose([[-0.2, -0.7], [0.15, -0.6]], 'laugh'), { style: 6 });
    counter(shop, 2.3, 1);
    pen.at(0.05, -1.22, 0.16, (p) => nail(p, tint), 0.3, false, 0.09);
    person(1, -0.75, 0, { ...STANCES.show, hands: [[0.2, -0.72], [0.28, -0.98]], mood: 'laugh' }, { child: true, hat: 'cap' }, undefined, 0.72);
  },
  ({ pen, look, person }) => { // Has brought the piece of pipe that leaks
    const pipe = near(look, 24, 0.56);
    person(0, 0, 0, { ...STANCES.carry, mood: 'puff' });
    pen.limb(pipe, [[-1, -2.2], [-0.4, -2.44], [0.4, -2.44], [0.75, -2.5], [0.85, -2.95]], [0.11, 0.11, 0.11, 0.11, 0.11]);
    pen.box(near(look, 210, 0.5), -1.14, -2.36, 0.16, 0.34, 0.03);
    for (const [x, y] of [[-1.02, -1.85], [-1.04, -1.4], [-1.02, -0.8]]) pen.form(near(look, 205, 0.6), (c) => {
      c.moveTo(x, y - 0.12);
      c.quadraticCurveTo(x + 0.13, y + 0.08, x, y + 0.1);
      c.quadraticCurveTo(x - 0.13, y + 0.08, x, y - 0.12);
    }, 0.02);
    pen.disc(near(look, 205, 0.6), -1.02, 0, 0.3, 0.06);
  },
  ({ shop, pen, look, tint, person }) => { // The scales
    person(0, -0.3, 0, frontPose([[-0.18, -0.62], [0.22, -0.68]], 'smile'), { hat: 'none' }, {
      chest: (p) => {
        p.box(look.pale, -0.055, 0.08, 0.11, 0.26, 0.02, 0.01);
      },
    });
    counter(shop, 2.6, 0);
    pen.at(0.7, -1.09, 1, (p) => {
      p.box(shop.brass, -0.2, -0.1, 0.4, 0.1, 0.03);
      p.line(look.ink, 0.07, [0, -0.1], [0, -0.75]);
      p.line(look.ink, 0.06, [-0.42, -0.62], [0.42, -0.82]);
      for (const [x, y] of [[-0.42, -0.62], [0.42, -0.82]]) {
        p.line(look.ink, 0.02, [x - 0.2, y + 0.36], [x, y], [x + 0.2, y + 0.36]);
        p.form(shop.brass, (c) => c.arc(x, y + 0.36, 0.22, 0, Math.PI), 0.025);
      }
      p.at(-0.42, -0.34, 0.12, (q) => THINGS[9](q, tint), 0, false, 0.1);
    });
    pen.at(-1.0, -1.24, 0.17, (p) => THINGS[8](p, tint), 0, false, 0.09);
  },
  ({ look, person, tint }) => { // The beaver only wants to look at the saws
    person(0, -0.4, 0, { ...STANCES.show, mood: 'laugh', face: 1 }, { beast: beastOf(look, 'beaver') }, { held: [null, (p) => p.at(0.16, -0.02, 0.2, (q) => THINGS[13](q, tint), 0.3, false, 0.08)] });
    person(1, 0.75, 0, frontPose([[-0.14, -0.46], [0.12, -0.72]], 'open'), { child: true }, undefined, 0.75);
  },
  ({ pen, look, person, tint }) => { // The list is long
    person(0, -0.2, 0, { ...STANCES.show, mood: 'puff' }, {}, {
      held: [null, (p) => {
        p.form(look.pale, (c) => {
          c.moveTo(0, -0.05);
          c.lineTo(0.16, -0.05);
          c.lineTo(0.16, 0.56);
          c.quadraticCurveTo(0.2, 0.68, 0.3, 0.66);
          c.lineTo(0.14, 0.69);
          c.quadraticCurveTo(0.02, 0.68, 0, 0.56);
          c.closePath();
        }, 0.012);
        for (let i = 0; i < 5; i++) p.at(0.08, 0.02 + i * 0.12, 0.04, (q) => THINGS[(i * 7 + 2) % THINGS.length](q, tint), 0, false, 0.12);
      }],
    });
    pen.box(near(look, 24, 0.5), 0.75, -0.42, 0.62, 0.42, 0.05);
    pen.arc(look.ink, 0.05, 1.06, -0.42, 0.26, Math.PI, TAU);
    pen.at(0.95, -0.56, 0.2, (p) => THINGS[12](p, tint), -0.3, false, 0.09);
  },
  ({ pen, look, person }) => { // Tries out a bucket and a mop
    person(0, -0.45, 0, frontPose([[-0.15, -0.46], [0.26, -0.8]], 'smile'), { style: 0 }, {
      head: (p) => {
        const zinc = lerpColor(look.ink, look.pale, 0.7);
        p.poly(zinc, [[-1.12, -0.3], [1.02, -0.5], [0.62, -1.9], [-0.86, -1.72]], 0.12);
        for (const t of [0.16, 0.7]) p.line(deep(look, zinc, 0.4), 0.1, [-1.09 + t * 0.2, -0.36 - t * 1.4], [1 - t * 0.36, -0.55 - t * 1.4]);
        p.arc(look.ink, 0.1, 0, -0.35, 1.08, 0.02 * Math.PI, 0.98 * Math.PI);
      },
    });
    pen.line(near(look, 32, 0.5), 0.07, [0.17, -0.2], [0.17, -2.3]);
    for (const k of [-0.2, -0.1, 0, 0.1, 0.2]) pen.limb(look.pale, [[0.17 + k * 0.4, -0.3], [0.17 + k * 1.4, -0.03]], [0.05, 0.06], 0.02);
    person(1, 0.95, 0, STANCES.point, {}, undefined, 1, true);
  },
];

// scheme-mode: semantic — bg for the wall and the floor, foregrounds for drawers, stock and clothes
export const hardwareShopDrawers: PatternGenerator = {
  name: 'hardware-shop-drawers',
  displayName: 'Hardware Shop Drawers',
  description:
    'A shop with a wall of small drawers that show screws, hinges, taps, hooks and bulbs on their fronts: a boy buys one nail, mice live among the washers, one drawer holds a tiny shop, and the owner climbs a ladder.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const drawerSize = getParam(options, paramDefs, 'drawerSize');
    const stock = getParam(options, paramDefs, 'stock');
    const customers = getParam(options, paramDefs, 'customers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.158 * drawerSize, 25);
    const [slideX, slideY, firstThing, firstAct, strideRoll, hueRoll] = rolls(forkRand(rand), 6);
    const blockAt = forkPlaces(rand);
    const drawerAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.032);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = single ? [0.36, 0.56, 0.72].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const wood = lerpColor(near(look, 28, night ? 0.4 : 0.52), night ? ink : pale, 0.08);
    const brass = near(look, 44, 0.74);
    const metal = lerpColor(ink, pale, 0.74);
    const shop: Shop = { pen, look, wood, dark: lerpColor(ink, wood, 0.12), brass, colors };
    const storey = 5.75;
    const cellH = 0.9;
    const [offX, offY] = [(slideX - 0.5) * 4, 0.35 + (slideY - 0.5) * 1.1];
    const thingStride = pick([1, 5, 11, 13], strideRoll);
    const tintOf = (roll: number, face: string): Tint => ({
      metal: distinct(face, [metal, lerpColor(ink, pale, 0.36), pale], 80),
      hue: distinct(face, [toned(look, pick(colors, roll), 0.5), ...colors, pale, ink], 100),
      pale,
      back: face,
    });

    for (let row = Math.floor((-halfY - offY) / storey) - 1; row <= Math.ceil((halfY - offY) / storey) + 1; row++) {
      const top = offY + (row - 0.5) * storey;
      if (top > halfY || top + storey < -halfY) continue;
      const floor = top + 0.42 + 5 * cellH + 0.42;
      const shift = offX + wrap(row, 2) * 2;
      const hue = colors[wrap(row + Math.floor(hueRoll * 7), colors.length)];
      pen.flat(deep(look, wood, 0.35), -halfX - 1, top, halfX * 2 + 2, storey);
      // Drawers, block by block, the closed ones first
      const late: (() => void)[] = [];
      const first = Math.floor((-halfX - shift) / 4) - 1;
      for (let block = first; block * 4 + shift < halfX + 0.3; block++) {
        const [plan, painted] = rolls(blockAt(row, block), 2);
        const plans = pick(BLOCKS, plan);
        const paint = colors[Math.floor(painted * colors.length)];
        plans.forEach(([cx, cy, w, h], k) => {
          const [x, y] = [shift + block * 4 + cx, top + 0.42 + cy * cellH];
          if (x > halfX || x + w < -halfX || y > halfY || y + h * cellH * 1.5 < -halfY) return;
          const [, open, shade, hueOf, special, tilt1] = rolls(drawerAt(row, block, k), 6);
          const serial = (block * 14 + k + row * 23) * thingStride + Math.floor(firstThing * THINGS.length);
          const thing = THINGS[wrap(serial, THINGS.length)];
          const isPainted = (k + block) % 3 === 0 || shade > 0.86;
          const tone = isPainted ? toned(look, shade > 0.86 ? pick(colors, hueOf) : paint, night ? 0.36 : single ? 0.6 : 0.5) : lerpColor(wood, shade < 0.45 ? ink : pale, shade * 0.18);
          const tint = tintOf(hueOf, tone);
          const draw = (p: Pen, isOpen: boolean) => {
            const place = { ...shop, pen: p };
            if (!isOpen) return front(place, w, h * cellH, tone, thing, tint);
            pulled(place, w, h * cellH, tone, thing, tint, (box) => {
              const high = h > 1 ? 1.35 : 1;
              if (special < 0.17) { // Mice at home
                for (const s of w > 1 ? [-0.5, 0.05, 0.6] : [-0.2, 0.22]) box.at(s, -0.12 * high, 0.2 * high, (m) => drawBeast(m, beastOf(look, 'mouse'), s > 0.1 ? 'laugh' : 'smile', s > 0 ? -0.6 : 0.6), s * 0.3, false, 0.08);
              } else if (special < 0.27) { // A tiny shop with drawers of its own
                box.at(0, 0, high, (tiny) => {
                  tiny.box(lerpColor(wood, pale, 0.4), -0.34, -0.52, 0.68, 0.6, 0.02, 0.02);
                  for (let i = 0; i < 12; i++) tiny.box(i % 3 ? wood : hue, -0.3 + (i % 4) * 0.155, -0.48 + Math.floor(i / 4) * 0.13, 0.135, 0.11, 0.01, 0.012);
                  for (const s of [-0.24, 0.02, 0.26]) tiny.at(s, 0.1, 0.34, (p2) => drawPerson(p2, wearOf(look, drawerAt(row, block, k, Math.round(s * 100)), wood), STANCES.wave), 0, false, 0.05);
                });
              } else if (special < 0.34) box.at(0, -0.14 * high, 0.25 * high, (m) => { // The cat of the shop
                m.at(0, 0, 1, (q) => drawBeast(q, beastOf(look, 'cat'), 'sleep'));
                for (const s of [-1, 1]) m.ball(beastOf(look, 'cat').fur, s * 1.15, 0.75, 0.34, 0.24);
              }, 0, false, 0.08);
              else for (let i = 0; i < (w > 1 ? 5 : 3); i++) box.at((i - (w > 1 ? 2 : 1)) * 0.27 * high, (-0.08 - (i % 2) * 0.1) * high, 0.21 * high, (m) => thing(m, tint), i * 1.7 + tilt1 * 3, false, 0.09);
            });
          };
          const isOpen = open < 0.06 + stock * 0.32 && cy + h < 5;
          if (isOpen) late.push(() => pen.at(x, y, 1, (p) => draw(p, true)));
          else pen.at(x, y, 1, (p) => draw(p, false));
        });
      }
      for (const draw of late) draw();

      // Cornice with a rail for the ladders, plinth and floor
      const board = lerpColor(toned(look, hue, night ? 0.3 : 0.42), wood, 0.1);
      pen.box(board, -halfX - 1, top - 0.04, halfX * 2 + 2, 0.34, 0);
      pen.flat(light(look, board, 0.35), -halfX - 1, top + 0.02, halfX * 2 + 2, 0.06);
      pen.box(brass, -halfX - 1, top + 0.33, halfX * 2 + 2, 0.07, 0, 0.02);
      const tile = night ? toned(look, lerpColor(bg, hue, 0.4), 0.18) : lerpColor(bg, hue, 0.24);
      pen.flat(tile, -halfX - 1, floor - 0.5, halfX * 2 + 2, top + storey - floor + 0.5);
      pen.box(deep(look, wood, 0.25), -halfX - 1, floor - 0.5, halfX * 2 + 2, 0.14, 0, 0.02);
      const other = night ? lerpColor(tile, pale, 0.14) : lerpColor(tile, ink, 0.16);
      for (let i = Math.floor((-halfX - shift) / 0.7) - 2; i * 0.7 + shift < halfX + 1; i++) for (const j of [0, 1]) {
        const [x, y, h] = [shift + (i + (j ? 0.5 : 0)) * 0.7, floor - 0.36 + j * 0.42, 0.42];
        pen.flat(other, x, y, 0.35, h);
      }

      // Ladders and customers
      const slot = 3.05;
      const from = Math.floor((-halfX - shift) / slot) - 1;
      const guests = (col: number, k: number, behind: string): Wear => {
        const own = guestAt(row, col, k);
        const wear = wearOf(look, own, behind, colors.map((color) => toned(look, color, night ? 0.6 : 0.42)));
        const roll = own();
        wear.hat = roll < 0.12 ? 'straw' : roll < 0.24 ? 'cap' : roll < 0.34 ? 'bobble' : roll < 0.42 ? 'scarf' : 'none';
        return wear;
      };
      for (let col = from; (col - 1) * slot + shift < halfX; col++) {
        const x = shift + (col + 0.5) * slot;
        const [there, dx, ladderRoll, flip] = rolls(guestAt(row, col, 9), 4);
        if (wrap(col + row, 3) === 0) {
          // The owner knows every drawer
          const lx = x + slot * 0.5;
          const lean = 0.22;
          const [high, low] = [top + 0.36, floor + 0.02];
          const rail = distinct(wood, [lerpColor(near(look, 40, 0.8), pale, 0.3), pale, ink], 90);
          const at = (t: number, s: number): Dot => [lx + s * 0.25 + (1 - t) * lean, mix(low, high, t)];
          for (let i = 1; i < 14; i++) {
            pen.line(deep(look, rail, 0.7), 0.1, at(i / 14, -1), at(i / 14, 1));
            pen.line(rail, 0.055, at(i / 14, -1), at(i / 14, 1));
          }
          for (const s of [-1, 1]) {
            pen.limb(rail, [at(0, s), at(1, s)], [0.05, 0.05], 0.03);
            pen.ball(brass, at(1, s)[0], high, 0.09);
          }
          const owner = guests(col, 5, wood);
          Object.assign(owner, { style: 6, hair: lerpColor(pale, ink, 0.12), hat: 'none', cloth: 0, legs: 'trousers', top: distinct(wood, [near(look, 215, 0.4), pale, ink]) });
          pen.at(lx - 0.2, floor - (1.25 + ladderRoll * 0.9), TALL, (p) => drawPerson(p, owner, { ...STANCES.climb, hands: [[0.18, -0.8], [0.3, -1.06]], mood: 'smile' }, {
            chest: (q) => q.box(pale, -0.05, 0.1, 0.12, 0.22, 0.02, 0.01),
          }), 0, false, 0.014);
        }
        if (there > customers) continue;
        const act = ACTS[wrap(col * pick([1, 2, 3, 4], strideRoll) + row * 3 + Math.floor(firstAct * ACTS.length), ACTS.length)];
        pen.at(x + (dx - 0.5) * 0.3, floor + 0.24, 1, (p) => {
          p.disc(withAlpha(ink, 0.24), 0, 0.02, 1.3, 0.1);
          act({
            shop: { ...shop, pen: p },
            pen: p,
            look,
            tint: tintOf(flip, wood),
            person: (k, px, py, pose, change = {}, extra, size = 1, mirror = false) => {
              const wear = { ...guests(col, k, wood), ...change };
              if (change.beast) wear.skin = change.beast.fur;
              p.at(px, py, TALL * size, (q) => drawPerson(q, wear, pose, extra), 0, mirror, 0.014);
            },
          });
        }, 0, flip < 0.5);
      }
    }
    ctx.restore();
  },
};
