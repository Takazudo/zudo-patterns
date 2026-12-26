import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';


const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tigerSize', label: 'Tiger Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stripes', label: 'Stripes', min: 0.3, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'grass', label: 'Grass', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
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
    // At a sharp bend the outline would grow spikes, so such a limb is a chain of discs and bars
    const folded = heading.some((angle, i) => i > 0 && Math.cos(angle - heading[i - 1]) < 0.6);
    const chain = (fill: string, more: number) => {
      ctx.fillStyle = fill;
      spots.forEach(([x, y, w], i) => {
        ctx.beginPath();
        ctx.arc(x, y, w + more, 0, TAU);
        ctx.fill();
        if (i === last) return;
        const [nx, ny, nw] = spots[i + 1];
        const angle = Math.atan2(ny - y, nx - x);
        const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
        ctx.beginPath();
        ctx.moveTo(x + sin * (w + more), y - cos * (w + more));
        ctx.lineTo(nx + sin * (nw + more), ny - cos * (nw + more));
        ctx.lineTo(nx - sin * (nw + more), ny + cos * (nw + more));
        ctx.lineTo(x - sin * (w + more), y + cos * (w + more));
        ctx.fill();
      });
    };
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
    const draw = folded ? chain : paint;
    if (rim > 0) draw(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    draw(color, 0);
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

type Hat = 'none' | keyof typeof HATS;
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
  legs: 'trousers' | 'shorts' | 'skirt' | 'robe';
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
  /** Both arms lie before the body */
  over?: boolean;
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
  const under = ['turban', 'wrap', 'flaps', 'round', 'beret'].includes(hat);
  // What hangs down behind
  if (String(hat) === 'veil') pen.blob(hatColor, [[0.3, -1.2], [-0.9, -1.05], [-1.35, 0], [-1.45, 1.5], [-0.5, 1.9], [front ? 0.5 : 0, 1.5], [front ? 1.35 : 0.6, 0.6], [front ? 1.3 : 0.8, -0.6]]);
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
  if (hat !== 'none') HATS[hat](pen, hatColor, front);
}

/** Hats on a head with a radius of one, seen from the side or from the front */
const HATS = {
  cap(pen: Pen, color: string, front: boolean) {
    pen.form(color, dome());
    pen.form(deep(pen.look, color, 0.2), (c) => {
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
  },
  straw(pen: Pen, color: string, front: boolean) {
    pen.ball(color, 0, -0.55, 1.75, 0.36, front ? 0 : -0.06);
    pen.form(color, (c) => {
      c.moveTo(-0.86, -0.6);
      c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.84, -0.64);
      c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
    });
    pen.stroke(distinct(color, [near(pen.look, 4, 0.42), pen.look.ink, pen.look.pale], 80), 0.16, (c) => {
      c.moveTo(-0.84, -0.72);
      c.quadraticCurveTo(0, -0.52, 0.82, -0.74);
    });
  },
};

function dome(low = -0.42, high = -1.5) {
  return (c: Ctx) => {
    c.moveTo(-1.06, low);
    c.bezierCurveTo(-1.1, high, 1.08, high, 1.04, low - 0.06);
    c.quadraticCurveTo(0, low - 0.22, -1.06, low);
  };
}

/** A closed hand with a radius of one. The arm comes from the left; the fingers show when there is room. */
function drawFist(pen: Pen, skin: string) {
  if (pen.pixel < 5) {
    pen.ball(skin, 0, 0, 1);
    return;
  }
  pen.form(skin, (c) => c.roundRect(-0.95, -0.95, 2.05, 1.9, 0.8));
  for (const y of [-0.42, 0.02, 0.46]) pen.line(deep(pen.look, skin, 0.4), 0.13, [0.35, y], [1.0, y]);
  pen.limb(skin, [[-0.5, -0.5], [0.15, -0.85], [0.6, -0.55]], [0.36, 0.34, 0.28], 0.3);
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look, pixel } = pen;
  const { hip, neck, hands, feet, face = 1, nod = 0, mood, over = false } = pose;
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
    const held = extra.held?.[i];
    if (held) pen.at(hands[i][0], hands[i][1], 1, held);
    pen.at(hands[i][0], hands[i][1], 0.031, (hand) => drawFist(hand, skin), Math.atan2(hands[i][1] - joint[1], hands[i][0] - joint[0]), arms[i] < 0, 0.45);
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
    pen.at(ankle[0], ankle[1], 1, (foot) => foot.form(shoe, (c) => {
      c.moveTo(-0.02, -0.036);
      c.lineTo(0.03, -0.036);
      c.lineTo(0.034, 0.08);
      c.quadraticCurveTo(0.012, 0.1, 0, 0.07);
      c.quadraticCurveTo(-0.012, 0.03, -0.024, 0.026);
      c.closePath();
    }), shin + (front ? toe * 0.5 : 0), toe < 0);
  };

  if (extra.back) pen.at(neck[0], neck[1], 1, extra.back, axis);
  if (!over) arm(0);
  leg(0);
  leg(1);
  if (wear.legs === 'robe') {
    const floor = Math.max(feet[0][1], feet[1][1]) - 0.045;
    const [x0, x1] = [Math.min(feet[0][0], feet[1][0], hip[0] - 0.08) - 0.05, Math.max(feet[0][0], feet[1][0], hip[0] + 0.08) + 0.05];
    const gown = (c: Ctx) => {
      c.moveTo(...at(0.5, -0.07 * build));
      c.quadraticCurveTo(hip[0] - 0.1 * build, hip[1] + 0.02, x0, floor);
      c.quadraticCurveTo((x0 + x1) / 2, floor + 0.03, x1, floor);
      c.quadraticCurveTo(hip[0] + 0.1 * build, hip[1] + 0.02, ...at(0.5, 0.07 * build));
      c.closePath();
    };
    pen.form(top, gown);
    if (pixel > 34) pen.clip(gown, () => {
      pen.stroke(trim, 0.03, (c) => {
        c.moveTo(x0, floor - 0.04);
        c.quadraticCurveTo((x0 + x1) / 2, floor - 0.01, x1, floor - 0.04);
      });
      if (cloth === 1) for (const t of [0.2, 0.5, 0.8]) pen.line(trim, 0.024, [mix(hip[0] - 0.07, hip[0] + 0.07, t), hip[1] - 0.1], [mix(x0, x1, t), floor]);
      if (cloth === 2) for (let i = 0; i < 9; i++) pen.disc(trim, mix(x0, x1, (i % 3) * 0.3 + 0.2 + (Math.floor(i / 3) % 2) * 0.12), mix(hip[1], floor - 0.06, (Math.floor(i / 3) + 0.5) / 3), 0.014);
    });
  }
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
  if (over) arm(0);
  arm(1);
}

// ── Tigers. About one unit long, paws at y = 0, looking right. ─────────

interface Meadow {
  coat: string;
  coatDark: string;
  belly: string;
  stripe: string;
  pink: string;
  eye: string;
  blades: readonly string[];
  back: string;
  water: string;
  foam: string;
  petals: readonly string[];
  gold: string;
  deer: string;
  heron: string;
}
type Mien = 'calm' | 'yawn' | 'sleep' | 'hunt' | 'happy';
type Stance = 'walk' | 'stalk' | 'lie' | 'sit' | 'back';

/** A stripe is a blade of grass: a wedge that bends to its point */
function streak(pen: Pen, color: string, from: Dot, bend: Dot, tip: Dot, wide: number) {
  pen.limb(color, [from, bend, tip], [wide, wide * 0.8, wide * 0.12], 0);
}

function drawFace(pen: Pen, { coat, belly, stripe, pink, eye }: Meadow, mood: Mien, stripes: number) {
  const { look } = pen;
  for (const s of [-1, 1]) {
    pen.ball(stripe, s * 0.66, -0.68, 0.32, 0.3);
    pen.disc(belly, s * 0.68, -0.68, 0.15);
  }
  const skull: readonly Dot[] = [[0, -0.86], [0.56, -0.76], [0.94, -0.3], [1.12, 0.22], [0.8, 0.52], [0.5, 0.76], [0, 0.86], [-0.5, 0.76], [-0.8, 0.52], [-1.12, 0.22], [-0.94, -0.3], [-0.56, -0.76]];
  pen.blob(coat, skull);
  pen.clip((c) => traceSmooth(c, skull), () => {
    for (const s of [-1, 1]) {
      pen.blob(belly, [[s * 1.2, 0.0], [s * 0.7, 0.14], [s * 0.5, 0.5], [s * 0.7, 1], [s * 1.3, 0.8]], 0);
      pen.disc(belly, s * 0.4, -0.3, 0.2, 0.15);
    }
    const w = 0.075 * (0.6 + stripes * 0.4);
    if (stripes > 0) {
      streak(pen, stripe, [0, -0.95], [0, -0.7], [0, -0.36], w);
      for (const s of [-1, 1]) {
        streak(pen, stripe, [s * 0.2, -0.95], [s * 0.2, -0.7], [s * 0.1, -0.52], w);
        streak(pen, stripe, [s * 1.1, -0.2], [s * 0.86, -0.16], [s * 0.66, -0.18], w);
        streak(pen, stripe, [s * 1.2, 0.12], [s * 0.94, 0.12], [s * 0.68, 0.08], w);
        streak(pen, stripe, [s * 1.15, 0.44], [s * 0.94, 0.36], [s * 0.72, 0.3], w);
      }
    }
  });
  const open = mood === 'yawn';
  if (open) {
    pen.blob(lerpColor(look.ink, pink, 0.3), [[-0.36, 0.3], [0, 0.24], [0.36, 0.3], [0.34, 0.86], [0, 1.02], [-0.34, 0.86]]);
    pen.disc(pink, 0, 0.8, 0.2, 0.16);
    for (const s of [-1, 1]) {
      pen.facet(look.pale, [s * 0.28, 0.32], [s * 0.14, 0.34], [s * 0.2, 0.56]);
      pen.facet(look.pale, [s * 0.26, 0.88], [s * 0.14, 0.92], [s * 0.2, 0.74]);
    }
  }
  for (const s of [-1, 1]) pen.ball(belly, s * 0.2, open ? 0.24 : 0.36, 0.26, 0.2, 0, 0.04);
  pen.form(pink, (c) => {
    const y = open ? 0.0 : 0.1;
    c.moveTo(-0.2, y);
    c.quadraticCurveTo(0, y - 0.08, 0.2, y);
    c.quadraticCurveTo(0.12, y + 0.17, 0, y + 0.2);
    c.quadraticCurveTo(-0.12, y + 0.17, -0.2, y);
  });
  if (!open) pen.curve(stripe, 0.06, [[-0.3, 0.44], [-0.14, 0.52], [0, 0.32], [0.14, 0.52], [0.3, 0.44]]);
  for (const s of [-1, 1]) {
    if (mood === 'calm' || mood === 'hunt') {
      pen.disc(stripe, s * 0.42, -0.13, 0.21, mood === 'hunt' ? 0.13 : 0.17);
      pen.disc(eye, s * 0.42, -0.13, 0.14, mood === 'hunt' ? 0.085 : 0.115);
      pen.disc(look.ink, s * 0.4, -0.13, 0.06, 0.09);
    } else pen.arc(stripe, 0.075, s * 0.42, mood === 'sleep' ? -0.22 : -0.06, 0.15, mood === 'sleep' ? 0.2 : Math.PI * 1.1, mood === 'sleep' ? Math.PI - 0.2 : Math.PI * 1.9);
    if (pen.pixel > 24) for (const k of [0, 1]) pen.line(look.pale, 0.028, [s * 0.4, 0.36 + k * 0.08], [s * 1.0, 0.36 + k * 0.17]);
  }
}

const TIGER_LEGS: Record<Exclude<Stance, 'back' | 'sit' | 'lie'>, readonly (readonly [Dot, Dot, Dot])[]> = {
  walk: [[[-0.3, -0.26], [-0.22, -0.14], [-0.28, -0.03]], [[0.24, -0.26], [0.34, -0.14], [0.36, -0.03]], [[-0.4, -0.26], [-0.46, -0.14], [-0.52, -0.03]], [[0.2, -0.26], [0.17, -0.13], [0.1, -0.03]]],
  stalk: [[[-0.3, -0.18], [-0.16, -0.12], [-0.24, -0.03]], [[0.26, -0.18], [0.36, -0.06], [0.5, -0.03]], [[-0.4, -0.2], [-0.32, -0.08], [-0.46, -0.03]], [[0.22, -0.18], [0.24, -0.06], [0.36, -0.02]]],
};

function drawTiger(pen: Pen, meadow: Meadow, stance: Stance, mood: Mien, stripes: number, cub = false) {
  const { coat, coatDark, belly, stripe, pink } = meadow;
  const w = 0.021 * (0.35 + stripes * 0.75);
  const paw = (x: number, y: number, far = false) => {
    pen.ball(far ? coatDark : belly, x + 0.02, y, 0.07, 0.042);
    for (const k of [-0.02, 0.02]) pen.line(stripe, 0.009, [x + 0.04 + k, y + 0.0], [x + 0.04 + k, y + 0.03]);
  };
  const ringed = (points: readonly Dot[], wide: readonly number[], color = coat) => {
    pen.limb(color, points, wide);
    const spots = sampleLimb(points, wide, 5);
    if (!cub) for (let i = 3; i < spots.length - 1; i += 3) {
      const [x, y, r] = spots[i];
      const [nx, ny] = spots[i + 1];
      const a = Math.atan2(ny - y, nx - x) + Math.PI / 2;
      pen.line(stripe, w * 1.3, polar(r * 0.86, a, x, y), polar(-r * 0.7, a, x, y));
    }
  };
  const tail = (points: readonly Dot[]) => {
    ringed(points, points.map(() => 0.034));
    pen.limb(stripe, points.slice(-2), [0.034, 0.03], 0);
  };
  const mark = (points: readonly Dot[], list: readonly (readonly [Dot, Dot, Dot])[]) => pen.clip((c) => traceSmooth(c, points), () => list.forEach(([a, b, c], i) => {
    if (!cub || i === 2 || i === 4) streak(pen, stripe, a, b, c, w * (i % 2 ? 0.8 : 1.15));
  }));
  const head = (x: number, y: number, k: number, turn = 0) => pen.at(x, y, k * (cub ? 1.3 : 1), (h) => drawFace(h, meadow, mood, cub ? 0 : stripes), turn, false, 0.07);

  if (stance === 'back') {
    tail([[-0.42, -0.08], [-0.6, -0.04], [-0.74, -0.14], [-0.8, -0.3]]);
    const body: readonly Dot[] = [[-0.46, -0.12], [-0.34, -0.26], [0.0, -0.28], [0.3, -0.26], [0.42, -0.12], [0.3, 0.0], [-0.3, 0.02]];
    for (const [a, b, c] of [[[-0.36, -0.2], [-0.46, -0.4], [-0.34, -0.5]], [[0.24, -0.2], [0.3, -0.4], [0.2, -0.46]]] as const) ringed([a, b, c], [0.07, 0.052, 0.045], coatDark);
    pen.blob(coat, body);
    pen.clip((c) => traceSmooth(c, body), () => pen.disc(belly, -0.02, -0.26, 0.36, 0.11));
    mark(body, [-0.36, -0.24, -0.12, 0, 0.12, 0.24].map((x) => [[x, 0.04], [x + 0.03, -0.06], [x + 0.01, -0.18]]));
    for (const [a, b, c] of [[[-0.24, -0.2], [-0.3, -0.42], [-0.16, -0.5]], [[0.14, -0.2], [0.16, -0.4], [0.04, -0.44]]] as const) {
      ringed([a, b, c], [0.075, 0.056, 0.048]);
      pen.ball(belly, c[0] + 0.02, c[1] - 0.01, 0.056, 0.05);
      for (const [px, py] of [[-0.022, -0.02], [0.02, -0.024], [0.0, 0.015]] as const) pen.disc(pink, c[0] + 0.02 + px, c[1] + py, 0.013);
    }
    head(0.5, -0.12, 0.17, 2.5);
    return;
  }
  if (stance === 'sit') {
    tail([[-0.2, -0.04], [-0.42, 0.0], [-0.54, -0.12], [-0.46, -0.26]]);
    const body: readonly Dot[] = [[-0.3, -0.04], [-0.32, -0.24], [-0.16, -0.5], [0.04, -0.66], [0.22, -0.58], [0.26, -0.3], [0.22, -0.02]];
    pen.blob(coat, body);
    pen.clip((c) => traceSmooth(c, body), () => pen.disc(belly, 0.16, -0.36, 0.13, 0.26));
    mark(body, [[[-0.02, -0.7], [-0.0, -0.58], [0.06, -0.5]], [[-0.2, -0.56], [-0.1, -0.46], [0.0, -0.42]], [[-0.3, -0.42], [-0.16, -0.36], [-0.04, -0.34]], [[-0.36, -0.28], [-0.2, -0.25], [-0.08, -0.25]], [[-0.36, -0.14], [-0.22, -0.13], [-0.12, -0.15]]]);
    ringed([[0.02, -0.36], [0.04, -0.18], [0.05, -0.03]], [0.065, 0.055, 0.048], coatDark);
    ringed([[0.16, -0.38], [0.18, -0.18], [0.19, -0.03]], [0.065, 0.055, 0.048]);
    paw(0.05, -0.01);
    paw(0.19, 0.0);
    paw(-0.14, 0.0);
    head(0.14, -0.72, 0.2);
    return;
  }
  if (stance === 'lie') {
    tail([[-0.46, -0.1], [-0.64, -0.06], [-0.76, -0.16], [-0.72, -0.32]]);
    const body: readonly Dot[] = [[-0.52, -0.06], [-0.48, -0.26], [-0.24, -0.34], [0.12, -0.3], [0.32, -0.36], [0.44, -0.2], [0.4, 0.0], [-0.1, 0.02], [-0.44, 0.03]];
    pen.blob(coat, body);
    pen.clip((c) => traceSmooth(c, body), () => pen.disc(belly, 0.06, 0.0, 0.34, 0.06));
    mark(body, [-0.42, -0.3, -0.18, -0.06, 0.06, 0.18].map((x) => [[x, -0.4], [x + 0.04, -0.25], [x + 0.01, -0.1]]));
    ringed([[-0.34, -0.12], [-0.18, -0.1], [-0.14, 0.0]], [0.11, 0.07, 0.045]);
    paw(-0.1, 0.01);
    ringed([[0.3, -0.12], [0.44, -0.02], [0.6, 0.0]], [0.075, 0.056, 0.05]);
    paw(0.62, 0.0);
    head(0.42, -0.36, 0.2);
    return;
  }
  const low = stance === 'stalk';
  const legs = TIGER_LEGS[stance];
  tail(low ? [[-0.46, -0.24], [-0.64, -0.2], [-0.78, -0.26], [-0.86, -0.4]] : [[-0.46, -0.38], [-0.62, -0.3], [-0.7, -0.14], [-0.84, -0.12], [-0.9, -0.22]]);
  for (const i of [0, 1]) {
    ringed(legs[i], [0.08, 0.055, 0.045], coatDark);
    paw(legs[i][2][0], legs[i][2][1] + 0.01, true);
  }
  const body: readonly Dot[] = low ? [[-0.5, -0.24], [-0.4, -0.36], [-0.12, -0.3], [0.16, -0.38], [0.36, -0.34], [0.38, -0.16], [0.1, -0.1], [-0.2, -0.1], [-0.44, -0.12]] : [[-0.5, -0.36], [-0.38, -0.5], [-0.1, -0.46], [0.16, -0.52], [0.36, -0.48], [0.38, -0.28], [0.14, -0.18], [-0.16, -0.2], [-0.44, -0.2]];
  pen.blob(coat, body);
  const [top, floor] = low ? [-0.42, -0.08] : [-0.56, -0.16];
  pen.clip((c) => traceSmooth(c, body), () => pen.disc(belly, -0.02, floor, 0.34, 0.06));
  mark(body, [-0.44, -0.33, -0.22, -0.11, 0, 0.11, 0.22].map((x, i) => [[x, top], [x + 0.045, mix(top, floor, 0.4)], [x + 0.01, mix(top, floor, i % 2 ? 0.66 : 0.86)]]));
  for (const i of [2, 3]) {
    ringed(legs[i], [0.1, 0.06, 0.047]);
    paw(legs[i][2][0], legs[i][2][1] + 0.01);
  }
  head(low ? 0.5 : 0.46, low ? -0.3 : -0.5, 0.2);
}

// ── Who else is in the grass ─────────

function drawDeer(pen: Pen, { deer, belly, stripe }: Meadow) {
  const { look } = pen;
  for (const [x, far] of [[-0.22, 1], [0.14, 1], [-0.3, 0], [0.2, 0]] as const) pen.limb(far ? deep(look, deer, 0.2) : deer, [[x, -0.4], [x - 0.02, -0.2], [x, -0.01]], [0.06, 0.03, 0.024]);
  pen.blob(deer, [[-0.4, -0.46], [-0.26, -0.58], [0.1, -0.56], [0.3, -0.54], [0.28, -0.36], [0, -0.3], [-0.32, -0.32]]);
  for (let i = 0; i < 9; i++) pen.disc(belly, -0.3 + (i % 5) * 0.12 + (i > 4 ? 0.06 : 0), i > 4 ? -0.42 : -0.51, 0.02);
  pen.limb(deer, [[0.22, -0.46], [0.36, -0.36], [0.44, -0.2]], [0.09, 0.065, 0.05]);
  for (const s of [0, 1]) pen.blob(deer, [[0.4, -0.22], [0.3 + s * 0.14, -0.36], [0.38 + s * 0.16, -0.4], [0.46, -0.24]]);
  pen.blob(deer, [[0.36, -0.22], [0.5, -0.24], [0.6, -0.08], [0.58, 0.0], [0.5, 0.0], [0.4, -0.1]]);
  pen.disc(look.ink, 0.57, -0.02, 0.026);
  pen.disc(look.ink, 0.47, -0.14, 0.022);
  pen.limb(stripe, [[0.62, -0.01], [0.7, -0.12]], [0.012, 0.008], 0);
}

function drawButterfly(pen: Pen, color: string, spot: string) {
  for (const s of [-1, 1]) {
    pen.blob(color, [[0, -0.1], [s * 0.5, -0.8], [s * 0.96, -0.6], [s * 0.7, -0.05]]);
    pen.blob(color, [[0, 0], [s * 0.6, 0.06], [s * 0.6, 0.56], [s * 0.2, 0.5]]);
    pen.disc(spot, s * 0.6, -0.46, 0.15);
  }
  pen.limb(pen.look.ink, [[0, -0.3], [0, 0.4]], [0.08, 0.05], 0);
}

function drawHeron(pen: Pen, { heron, gold, belly }: Meadow) {
  const { look } = pen;
  for (const x of [-0.04, 0.06]) pen.line(gold, 0.028, [x, -0.3], [x + 0.01, 0.02]);
  pen.blob(heron, [[-0.46, -0.26], [-0.2, -0.52], [0.1, -0.58], [0.2, -0.42], [0.04, -0.28], [-0.2, -0.24]]);
  pen.limb(heron, [[0.1, -0.48], [0.24, -0.62], [0.1, -0.8], [0.2, -0.94]], [0.07, 0.045, 0.04, 0.05]);
  pen.poly(gold, [[0.23, -0.99], [0.56, -0.9], [0.22, -0.9]], 0.016);
  pen.limb(look.ink, [[0.18, -0.97], [-0.04, -0.94]], [0.026, 0.01], 0);
  pen.disc(look.ink, 0.22, -0.95, 0.015);
  pen.curve(belly, 0.028, [[-0.34, -0.3], [-0.1, -0.4], [0.06, -0.44]]);
}

export const tigerGrassStripes: PatternGenerator = {
  name: 'tiger-grass-stripes',
  displayName: 'Tiger Grass Stripes',
  description:
    'Tigers in high grass, and nobody can say where the stripes end. One yawns, one stalks a butterfly, one lies on his back and a cub has only two stripes. A deer eats next to an ear while two photographers look the wrong way.',
  paramDefs,

  // scheme-mode: semantic — bg tints the ground, foregrounds give coat, blades, water and flowers
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tigerSize = getParam(options, paramDefs, 'tigerSize');
    const stripes = getParam(options, paramDefs, 'stripes');
    const grass = getParam(options, paramDefs, 'grass');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.56 * tigerSize, 118 * tigerSize);
    const [slideX, slideY, firstGuest, firstRow] = rolls(forkRand(rand), 4);
    const seatAt = forkPlaces(rand);
    const bladeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    const main = look.brights[0];
    const tone = (hue: number, level: number) => (single ? toned(look, main, level) : near(look, hue, level));
    const gold = tone(44, 0.76);
    const green = tone(140, night ? 0.36 : 0.4);
    const orange = single ? toned(look, main, night ? 0.62 : 0.66) : lerpColor(near(look, 8, 0.58), near(look, 42, 0.74), 0.52);
    const cream = lerpColor(tone(42, 0.92), pale, 0.6);
    const stripe = lerpColor(ink, single ? main : near(look, 20, 0.3), 0.1);
    const meadow: Meadow = {
      coat: orange,
      coatDark: lerpColor(orange, ink, 0.24),
      belly: cream,
      stripe,
      pink: single ? toned(look, main, 0.44) : near(look, 355, 0.58),
      eye: tone(80, 0.78),
      blades: [stripe, lerpColor(green, gold, 0.3), green, lerpColor(gold, pale, 0.25), lerpColor(green, stripe, 0.45)],
      back: night ? lerpColor(green, bg, 0.6) : lerpColor(lerpColor(gold, green, 0.24), pale, 0.4),
      water: tone(205, night ? 0.36 : 0.52),
      foam: lerpColor(tone(205, 0.74), pale, 0.4),
      petals: single ? [pale, toned(look, main, 0.86)] : [near(look, 345, 0.62), pale, near(look, 285, 0.52), near(look, 6, 0.5)],
      gold,
      deer: single ? toned(look, main, 0.46) : lerpColor(near(look, 24, 0.46), ink, 0.1),
      heron: lerpColor(lerpColor(ink, pale, 0.76), tone(215, 0.6), 0.3),
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.2, 0.56];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const rowShift = Math.floor(firstRow * 4);
    pen.flat(meadow.back, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    /** Blades as wide as the stripes, all of them with the same swing */
    const blade = (x: number, y: number, tall: number, lean: number, wide: number, color: string) => pen.form(color, (c) => {
      c.moveTo(x - wide * 0.2, y);
      c.quadraticCurveTo(x - wide * 1.1, y - tall * 0.12, x - wide * 0.95 + lean * 0.05, y - tall * 0.3);
      c.quadraticCurveTo(x - wide * 1.1 + lean * 0.2, y - tall * 0.7, x + lean, y - tall);
      c.quadraticCurveTo(x + wide * 1.2 + lean * 0.3, y - tall * 0.6, x + wide * 0.95 + lean * 0.05, y - tall * 0.3);
      c.quadraticCurveTo(x + wide * 1.1, y - tall * 0.12, x + wide * 0.2, y);
      c.closePath();
    }, 0.008);

    const guests = ['walk', 'yawn', 'deer', 'stalk', 'photo', 'back', 'cub', 'walk', 'lie', 'sleep'] as const;
    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 2; row++) {
      const base = offY + row * down;
      const shift = offX + (wrap(row, 2) ? across / 2 : 0);
      const [first, last] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      const wave = (x: number) => base + Math.sin(x * 1.7 + row * 2.1) * 0.03;
      const wet = wrap(row + rowShift, 4) === 0;
      const gap = 0.05;
      const sway = (x: number) => 0.09 * Math.sin(x * 1.3 + row * 1.7) + 0.05;
      const [k0, k1] = [Math.floor((-halfX - offX) / gap) - 3, Math.ceil((halfX - offX) / gap) + 3];
      // The grass behind: dark and light in turn, like the coats
      for (let k = k0; k <= k1; k++) {
        const own = rolls(bladeAt(row, k), 5);
        if (own[0] > 0.4 + grass * 0.6) continue;
        const x = offX + (k + own[1] * 0.6) * gap;
        blade(x, wave(x) + 0.04, 0.52 + own[2] * 0.26, sway(x) + (own[3] - 0.5) * 0.12, 0.018 + own[4] * 0.01, meadow.blades[wrap(k * 2 + Math.floor(own[3] * 2), 5)]);
      }
      if (wet) {
        // Water between the grass, with leaves and flowers on it
        const bank = (lift: number): readonly Dot[] => Array.from({ length: Math.ceil((halfX * 2 + 0.8) / 0.2) + 1 }, (_, i): Dot => {
          const x = -halfX - 0.4 + i * 0.2;
          return [x, wave(x) + lift];
        });
        pen.limb(meadow.water, bank(0.05), bank(0).map(([x]) => 0.085 + 0.02 * Math.sin(x * 3)), 0.014);
        for (let k = Math.floor((-halfX - offX) / 0.3) - 1; offX + k * 0.3 < halfX + 0.3; k++) {
          const x = offX + k * 0.3;
          const y = wave(x) + 0.05 + (wrap(k, 3) - 1) * 0.025;
          if (wrap(k, 3) === 1) {
            pen.ball(meadow.blades[1], x, y + 0.01, 0.06, 0.026);
            for (const a of [-2.5, -1.57, -0.6]) pen.ball(meadow.petals[0], ...polar(0.024, a, x + 0.01, y - 0.01), 0.02, 0.014, a, 0.006);
          } else pen.curve(meadow.foam, 0.011, [[x - 0.08, y], [x - 0.02, y - 0.012], [x + 0.03, y], [x + 0.09, y - 0.01]]);
        }
      }
      const faces: Dot[] = [];
      // A whole row looks one way, and the one in front is drawn first: no tail lies on a face
      const mirror = rolls(crowdAt(row, 9000), 1)[0] < 0.5;
      for (let step = 0; step <= last - first; step++) {
        const col = mirror ? first + step : last - step;
        const x = shift + (col + 0.5) * across;
        if (Math.abs(x) > halfX + 1) continue;
        const own = rolls(seatAt(row, col), 3);
        const y = wave(x) + (wet ? -0.03 : 0.02);
        const guest = guests[wrap(col + row * 3 + Math.floor(firstGuest * 10), 10)];
        const side = mirror ? -1 : 1;
        const size = 0.84 + own[0] * 0.08;
        const tiger = (dx: number, stance: Stance, mood: Mien, k = size, cub = false, flip = mirror) => {
          pen.at(x + dx, y, k, (p) => drawTiger(p, meadow, stance, mood, stripes, cub), 0, flip, 0.014);
          const s = flip ? -1 : 1;
          faces.push([x + dx + s * k * (stance === 'sit' ? 0.14 : 0.46), y]);
        };
        if (guest === 'walk') tiger(0, 'walk', own[1] < 0.5 ? 'calm' : 'happy');
        else if (guest === 'yawn') tiger(0, 'sit', 'yawn', size * 1.02);
        else if (guest === 'stalk') {
          tiger(-side * 0.08, 'stalk', 'hunt');
          pen.at(x + side * 0.56, y - 0.48, 0.085, (p) => drawButterfly(p, meadow.petals[0], meadow.gold), side * 0.3, false, 0.1);
        } else if (guest === 'back') tiger(0, 'back', 'happy', size * 1.05);
        else if (guest === 'cub') {
          tiger(-side * 0.2, 'lie', 'calm');
          tiger(side * 0.55, 'sit', 'happy', 0.46, true, !mirror);
        } else if (guest === 'lie') {
          tiger(0, 'lie', 'calm');
          if (wet) pen.at(x - side * 0.6, y + 0.03, 0.42, (p) => drawHeron(p, meadow), 0, own[2] < 0.5, 0.022);
        } else if (guest === 'sleep') {
          tiger(0, 'lie', 'sleep');
          pen.at(x - side * 0.1, y - 0.42, 0.075, (p) => drawButterfly(p, meadow.petals[2 % meadow.petals.length], pale), 0.3, false, 0.1);
        } else if (guest === 'deer') {
          tiger(-side * 0.18, 'lie', 'sleep', size * 0.96);
          pen.at(x + side * 0.74, y + 0.05, 0.6, (p) => drawDeer(p, meadow), 0, !mirror, 0.02);
        } else {
          // Nothing to be seen over there
          tiger(side * 0.1, 'walk', 'happy');
          for (const [i, dx] of [0.16, 0.4].entries()) {
            const wear = wearOf(look, crowdAt(row, col, i), meadow.back);
            Object.assign(wear, { hat: i ? 'cap' : 'straw', legs: 'shorts' } satisfies Partial<Wear>);
            wear.hatColor = distinct(wear.hair, [i ? meadow.petals[0] : lerpColor(gold, pale, 0.3), pale], 80);
            pen.at(x - side * dx, y + 0.06 + i * 0.02, 0.44, (p) => drawPerson(p, wear, { hip: [0, -0.45], neck: [0.03, -0.76], hands: [[0.16, -0.86], [0.17, -0.82]], feet: [[-0.09, 0], [0.09, 0]], mood: 'puff' }, { held: [null, (h) => {
              h.box(stripe, -0.08, -0.1, 0.12, 0.1, 0.015, 0.02);
              h.box(lerpColor(ink, pale, 0.5), 0.03, -0.085, 0.1, 0.07, 0.01, 0.02);
            }] }), 0, !mirror, 0.034);
            faces.push([x - side * dx, y]);
          }
        }
      }
      // Grass in front, but never before a face
      for (let k = k0; k <= k1; k++) {
        const own = rolls(bladeAt(row, k + 60000), 6);
        const x = offX + (k + own[1] * 0.6) * gap;
        const clear = faces.every(([fx]) => Math.abs(fx - x) > 0.25);
        if (own[0] > grass * (clear ? 0.62 : 0.9)) continue;
        const tall = clear ? 0.22 + own[2] * 0.26 : 0.08 + own[2] * 0.08;
        const y = wave(x) + 0.13 + own[5] * 0.04;
        blade(x, y, tall, (sway(x) + (own[3] - 0.5) * 0.1) * (tall * 1.6), 0.017 + own[4] * 0.01, meadow.blades[wrap(k * 3 + Math.floor(own[3] * 3), 5)]);
        if (own[4] > 0.86) {
          const color = meadow.petals[wrap(k, meadow.petals.length)];
          const [fx, fy] = [x + 0.02, y - tall - 0.01];
          for (let i = 0; i < 5; i++) pen.disc(color, ...polar(0.025, (i / 5) * TAU, fx, fy), 0.019);
          pen.disc(gold, fx, fy, 0.014);
        }
      }
    }
    ctx.restore();
  },
};
