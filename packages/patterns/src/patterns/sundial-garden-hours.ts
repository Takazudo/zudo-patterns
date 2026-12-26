import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dialSize', label: 'Dial Size', min: 0.7, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'shadows', label: 'Shadows', min: 0.3, max: 1.3, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'garden', label: 'Garden', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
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
  round(pen: Pen, color: string) {
    pen.form(color, (c) => {
      c.moveTo(-0.92, -0.42);
      c.lineTo(-0.8, -1.12);
      c.quadraticCurveTo(0, -1.42, 0.8, -1.12);
      c.lineTo(0.92, -0.46);
      c.quadraticCurveTo(0, -0.68, -0.92, -0.42);
    });
    pen.curve(distinct(color, [near(pen.look, 46, 0.76), pen.look.pale], 80), 0.14, [[-0.88, -0.62], [0, -0.86], [0.88, -0.66]]);
  },
  beret(pen: Pen, color: string) {
    pen.blob(color, [[-1.2, -0.72], [-0.9, -1.3], [0.2, -1.42], [1.1, -0.98], [0.94, -0.56], [0, -0.62], [-0.9, -0.44]]);
    pen.line(color, 0.14, [0, -1.36], [0.06, -1.6]);
  },
  bow(pen: Pen, color: string) {
    for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
  },
};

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

// ── A cat, about one unit tall, on y = 0 ─────────

type CatPose = 'sit' | 'listen' | 'sleep' | 'walk' | 'reach';

function drawCat(pen: Pen, fur: string, dark: string, pose: CatPose) {
  const { look } = pen;
  const pink = lerpColor(fur, look.single ? look.ink : near(look, 352, 0.6), look.single ? 0.35 : 0.7);
  const head = (x: number, y: number, mood: 'open' | 'shut' | 'sleep', turn = 0) => pen.at(x, y, 0.25, (h) => {
    for (const s of [-1, 1]) {
      h.blob(fur, [[s * 0.98, 0], [s * 1.02, -0.8], [s * 0.94, -1.22], [s * 0.5, -1.02], [s * 0.14, -0.7]]);
      h.facet(pink, [s * 0.84, -0.5], [s * 0.86, -0.98], [s * 0.44, -0.78]);
    }
    const skull: readonly Dot[] = [[0, -0.82], [0.62, -0.7], [1.04, -0.1], [0.94, 0.4], [0.5, 0.74], [0, 0.8], [-0.5, 0.74], [-0.94, 0.4], [-1.04, -0.1], [-0.62, -0.7]];
    h.blob(fur, skull);
    h.clip((c) => traceSmooth(c, skull), () => {
      for (const px of [-0.26, 0, 0.26]) h.limb(dark, [[px * 1.2, -0.95], [px * 0.8, -0.46]], [0.09, 0.03], 0);
    });
    const line = distinct(fur, [look.ink, look.pale], 90);
    for (const s of [-1, 1]) {
      if (mood === 'open') h.disc(line, s * 0.44, -0.04, 0.12, 0.18);
      else h.arc(line, 0.1, s * 0.44, mood === 'shut' ? 0.06 : -0.12, 0.2, mood === 'shut' ? Math.PI * 1.12 : 0.3, mood === 'shut' ? Math.PI * 1.88 : Math.PI - 0.3);
      if (h.pixel > 14) for (const dy of [0.24, 0.44]) h.line(line, 0.035, [s * 0.6, dy], [s * 1.36, dy + (dy - 0.34) * 0.9]);
    }
    h.facet(pink, [-0.12, 0.2], [0.12, 0.2], [0, 0.34]);
    h.curve(line, 0.06, [[-0.24, 0.4], [-0.1, 0.5], [0, 0.34], [0.1, 0.5], [0.24, 0.4]]);
  }, turn, false, 0.09);
  const stripes = (spots: readonly (readonly [Dot, Dot])[]) => {
    for (const [a, b] of spots) pen.limb(dark, [a, b], [0.028, 0.008], 0);
  };
  if (pose === 'sleep') {
    pen.blob(fur, [[-0.54, -0.06], [-0.5, -0.32], [-0.2, -0.5], [0.18, -0.48], [0.46, -0.28], [0.5, -0.02], [0, 0.0]]);
    stripes([[[-0.2, -0.48], [-0.14, -0.3]], [[0, -0.51], [0.05, -0.32]], [[0.18, -0.48], [0.2, -0.32]]]);
    pen.limb(fur, [[-0.46, -0.12], [-0.4, -0.02], [0.02, 0], [0.3, -0.04]], [0.06, 0.07, 0.062, 0.04]);
    head(0.42, -0.24, 'sleep', 0.12);
  } else if (pose === 'walk') {
    pen.limb(fur, [[-0.42, -0.46], [-0.64, -0.58], [-0.62, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.034]);
    for (const [x, to] of [[-0.3, -0.4], [0.22, 0.34]]) pen.limb(deep(look, fur, 0.2), [[x, -0.36], [(x + to) / 2 + 0.03, -0.18], [to, -0.02]], [0.08, 0.05, 0.045]);
    pen.blob(fur, [[-0.46, -0.46], [-0.3, -0.58], [0.06, -0.54], [0.36, -0.58], [0.4, -0.38], [0.04, -0.25], [-0.38, -0.27]]);
    stripes([[[-0.22, -0.56], [-0.18, -0.38]], [[-0.03, -0.55], [0.02, -0.38]], [[0.16, -0.55], [0.18, -0.4]]]);
    for (const [x, to] of [[-0.34, -0.22], [0.28, 0.16]]) pen.limb(fur, [[x, -0.38], [(x + to) / 2 - 0.02, -0.18], [to, -0.02]], [0.09, 0.055, 0.048]);
    head(0.46, -0.7, 'open');
  } else if (pose === 'reach') {
    pen.limb(fur, [[-0.12, -0.12], [-0.4, -0.04], [-0.6, -0.16], [-0.58, -0.36]], [0.05, 0.05, 0.05, 0.035]);
    pen.limb(deep(look, fur, 0.2), [[0.06, -0.7], [0.22, -0.72], [0.34, -0.84]], [0.06, 0.05, 0.05]);
    pen.blob(fur, [[0.04, -0.86], [0.18, -0.7], [0.18, -0.4], [0.16, -0.12], [0, -0.02], [-0.24, -0.06], [-0.26, -0.3], [-0.14, -0.66]]);
    pen.limb(fur, [[-0.12, -0.18], [0.04, -0.12], [-0.02, -0.02]], [0.12, 0.08, 0.05]);
    pen.limb(fur, [[0.04, -0.7], [0.26, -0.86], [0.36, -1.08]], [0.07, 0.055, 0.052]);
    head(0.02, -0.98, 'open', -0.08);
  } else {
    pen.limb(fur, [[0.2, -0.06], [0.48, -0.02], [0.62, -0.14], [0.54, -0.3]], [0.06, 0.06, 0.055, 0.03]);
    pen.blob(fur, [[0, -0.76], [0.17, -0.64], [0.24, -0.4], [0.33, -0.12], [0.24, 0], [-0.24, 0], [-0.33, -0.12], [-0.24, -0.4], [-0.17, -0.64]]);
    stripes([[[-0.29, -0.3], [-0.16, -0.27]], [[-0.24, -0.44], [-0.13, -0.41]], [[0.29, -0.3], [0.16, -0.27]], [[0.24, -0.44], [0.13, -0.41]]]);
    for (const s of [-1, 1]) pen.limb(fur, [[s * 0.08, -0.4], [s * 0.08, -0.2], [s * 0.075, -0.03]], [0.066, 0.055, 0.052]);
    head(0, -0.84, pose === 'listen' ? 'shut' : 'open', pose === 'listen' ? -0.12 : 0);
  }
}

// ── The garden ─────────

/** The ground is seen at a slant, so circles on it are this flat. */
const SLANT = 0.78;

interface Goods {
  stone: string;
  stoneLight: string;
  stoneDark: string;
  gold: string;
  bronze: string;
  leaf: string;
  leafLight: string;
  leafDark: string;
  gravel: readonly string[];
  shadow: string;
  /** The shadow that has a life of its own */
  dusk: string;
  blooms: readonly string[];
  fur: string;
  water: string;
}

type Trace = (c: Ctx) => void;

/** One dial with its visitors. Its middle is at 0, 0, the ground reaches to about half a unit. */
interface Spot {
  pen: Pen;
  look: Look;
  goods: Goods;
  /** Where the shadows fall, for a thing one unit high */
  fall: Dot;
  person: (x: number, y: number, k: number, pose: Pose, more?: { child?: boolean; mirror?: boolean; fall?: Dot | null; extra?: Extras; wear?: Partial<Wear> }) => void;
  /** Things that stand up, drawn from the back to the front, each with the outline of its shadow */
  stand: (x: number, y: number, size: number, draw: (pen: Pen) => void, shade?: Trace | null, mirror?: boolean) => void;
}

const STANCES = {
  wait: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.48], [0.12, -0.62]], feet: [[-0.06, 0], [0.06, 0]], face: 0 },
  think: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.14, -0.5], [0.14, -1.0]], feet: [[-0.06, 0], [0.06, 0]], face: 0, mood: 'open', arms: [1, 1] },
  point: { hip: [0, -0.46], neck: [0.02, -0.78], hands: [[-0.12, -0.5], [0.3, -0.92]], feet: [[-0.09, 0], [0.09, 0]], mood: 'open' },
  bouquet: { hip: [0, -0.46], neck: [-0.02, -0.78], hands: [[0.14, -0.66], [0.17, -0.6]], feet: [[-0.06, 0], [0.07, 0]] },
  push: { hip: [-0.1, -0.42], neck: [0.06, -0.7], hands: [[0.31, -0.7], [0.32, -0.6]], feet: [[-0.3, 0], [0.04, 0]] },
  run: { hip: [0, -0.48], neck: [0.09, -0.79], hands: [[0.12, -1.12], [0.3, -0.68]], feet: [[-0.32, -0.16], [0.24, 0]], mood: 'open' },
  squat: { hip: [-0.08, -0.2], neck: [0.04, -0.5], hands: [[0.2, -0.3], [0.16, -0.24]], feet: [[-0.04, 0], [0.08, 0]] },
  sit: { hip: [0, -0.24], neck: [0.02, -0.56], hands: [[0.24, -0.42], [0.22, -0.36]], feet: [[0.2, 0], [0.24, 0]] },
  slide: { hip: [0, -0.06], neck: [-0.08, -0.38], hands: [[-0.2, -0.72], [0.14, -0.7]], feet: [[0.34, 0.12], [0.36, 0.18]], mood: 'laugh' },
  climb: { hip: [0, -0.44], neck: [0.06, -0.75], hands: [[0.24, -0.6], [0.2, -0.52]], feet: [[-0.08, 0], [0.12, -0.16]] },
  statue: { hip: [0, -0.46], neck: [0, -0.78], hands: [[-0.13, -0.5], [0.2, -0.98]], feet: [[-0.07, 0], [0.07, 0]], face: 0, arms: [1, 1] },
} satisfies Record<string, Pose>;

/** The outline of a standing figure, for its shadow */
const figure = (tall: number): Trace => (c) => {
  c.moveTo(-0.13 * tall, 0);
  c.lineTo(-0.12 * tall, -0.7 * tall);
  c.quadraticCurveTo(0, -0.86 * tall, 0.12 * tall, -0.7 * tall);
  c.lineTo(0.13 * tall, 0);
  c.closePath();
  c.moveTo(0.12 * tall, -0.9 * tall);
  c.arc(0, -0.9 * tall, 0.12 * tall, 0, TAU);
};
const outline = (...points: Dot[]): Trace => (c) => {
  c.moveTo(...points[0]);
  for (const point of points.slice(1)) c.lineTo(...point);
  c.closePath();
};
const both = (...parts: Trace[]): Trace => (c) => {
  for (const part of parts) part(c);
};
const round = (x: number, y: number, rx: number, ry = rx): Trace => (c) => {
  c.moveTo(x + rx, y);
  c.ellipse(x, y, rx, ry, 0, 0, TAU);
};

// ── The dials ─────────

/** Lines for the hours on a flat round plate, with a narrow bar of shade among them */
function hours(pen: Pen, { stoneDark, gold }: Goods, r: number, flat: number, count = 12, from = 0, to = TAU) {
  for (let i = 0; i <= count; i++) {
    const a = mix(from, to, i / count);
    const reach = i % 3 ? 0.62 : 0.4;
    pen.line(stoneDark, 0.011, [Math.cos(a) * r * reach, Math.sin(a) * r * reach * flat], [Math.cos(a) * r * 0.92, Math.sin(a) * r * 0.92 * flat]);
  }
  pen.disc(gold, 0, 0, r * 0.2, r * 0.2 * flat);
}

/** A turned foot of stone; its top is at -h */
function foot(pen: Pen, { stone, stoneLight, stoneDark }: Goods, h: number, w: number, kind: number) {
  pen.box(stoneDark, -w * 1.5, -0.045, w * 3, 0.055, 0.008);
  pen.box(stone, -w * 1.2, -0.085, w * 2.4, 0.045, 0.012);
  if (kind === 0) {
    // A fluted column
    pen.poly(stone, [[-w * 0.82, -0.08], [-w * 0.68, -h + 0.05], [w * 0.68, -h + 0.05], [w * 0.82, -0.08]]);
    for (const x of [-0.5, -0.17, 0.17]) pen.line(stoneLight, w * 0.14, [x * w * 1.1, -0.1], [x * w, -h + 0.07]);
    pen.line(stoneDark, w * 0.2, [w * 0.55, -0.1], [w * 0.48, -h + 0.07]);
    for (const s of [-1, 1]) pen.ball(stoneLight, s * w * 0.86, -h + 0.045, 0.028);
    pen.box(stone, -w * 1.05, -h + 0.005, w * 2.1, 0.035, 0.008);
  } else {
    // A baluster with a belly
    pen.form(stone, (c) => {
      c.moveTo(-w * 0.62, -0.08);
      c.bezierCurveTo(-w * 1.6, -h * 0.42, -w * 0.3, -h * 0.55, -w * 0.5, -h + 0.03);
      c.lineTo(w * 0.5, -h + 0.03);
      c.bezierCurveTo(w * 0.3, -h * 0.55, w * 1.6, -h * 0.42, w * 0.62, -0.08);
      c.closePath();
    });
    pen.curve(stoneLight, w * 0.2, [[-w * 0.5, -0.12], [-w * 0.66, -h * 0.34], [-w * 0.26, -h * 0.6]]);
    pen.box(stoneLight, -w * 0.62, -h * 0.72, w * 1.24, 0.03, 0.012);
    pen.box(stone, -w * 0.8, -h, w * 1.6, 0.035, 0.01);
  }
}

const footShade = (h: number, w: number) => outline([-w, 0], [-w * 0.7, -h], [w * 0.7, -h], [w, 0]);

function plateDial(pen: Pen, goods: Goods) {
  const [h, r] = [0.36, 0.2];
  foot(pen, goods, h, 0.075, 0);
  pen.ball(goods.stoneDark, 0, -h + 0.03, r, r * 0.42);
  pen.ball(goods.stoneLight, 0, -h, r, r * 0.42);
  pen.at(0, -h, 1, (p) => hours(p, goods, r, 0.42));
  pen.poly(goods.gold, [[-r * 0.5, -h + 0.01], [r * 0.52, -h - r * 0.95], [r * 0.52, -h + 0.02]], 0.016);
  pen.poly(goods.bronze, [[r * 0.1, -h - 0.02], [r * 0.4, -h - r * 0.4], [r * 0.4, -h - 0.02]], 0.01);
}

/** Rings around an arrow */
function ringDial(pen: Pen, goods: Goods) {
  const [h, r] = [0.24, 0.2];
  const { gold, bronze } = goods;
  foot(pen, goods, h, 0.07, 1);
  const y = -h - r + 0.01;
  const ring = (color: string, rx: number, turn: number, wide: number) => {
    pen.stroke(deep(pen.look, color, 0.72), wide + 0.016, (c) => c.ellipse(0, y, rx, r, turn, 0, TAU));
    pen.stroke(color, wide, (c) => c.ellipse(0, y, rx, r, turn, 0, TAU));
  };
  ring(bronze, r * 0.34, 0.5, 0.018);
  pen.line(deep(pen.look, gold, 0.7), 0.034, [-r * 1.05, y + r * 0.8], [r * 1.1, y - r * 0.85]);
  pen.line(gold, 0.018, [-r * 1.05, y + r * 0.8], [r * 1.1, y - r * 0.85]);
  pen.poly(gold, [[r * 1.36, y - r * 1.05], [r * 0.98, y - r * 0.98], [r * 1.16, y - r * 0.68]], 0.014);
  pen.poly(gold, [[-r * 1.05, y + r * 0.8], [-r * 1.36, y + r * 0.84], [-r * 1.24, y + r * 1.08], [-r * 1.0, y + r * 0.92]], 0.014);
  ring(gold, r * 0.34, -1.05, 0.026);
  ring(gold, r, 0, 0.03);
  pen.ball(goods.blooms[0], 0, y, r * 0.2);
}
const ringShade: Trace = both(footShade(0.24, 0.07), (c) => {
  const r = 0.2;
  const y = -0.23 - r;
  c.moveTo(r + 0.02, y);
  c.arc(0, y, r + 0.02, 0, TAU);
  // The other way around, so it stays open
  c.moveTo(r - 0.03, y);
  c.arc(0, y, r - 0.03, 0, TAU, true);
  c.moveTo(r * 0.26, y);
  c.ellipse(0, y, r * 0.26, r, -1.05, 0, TAU);
});

/** A half globe, hollow, on two lion feet */
function bowlDial(pen: Pen, goods: Goods, inside: (pen: Pen) => void) {
  const r = 0.26;
  const { stone, stoneLight, stoneDark, gold } = goods;
  for (const s of [-1, 1]) {
    pen.limb(stone, [[s * 0.17, -0.2], [s * 0.21, -0.1], [s * 0.17, -0.03]], [0.05, 0.04, 0.035]);
    pen.ball(stoneLight, s * 0.19, -0.02, 0.055, 0.032);
    for (const k of [-1, 0, 1]) pen.line(stoneDark, 0.008, [s * 0.19 + k * 0.022, -0.015], [s * 0.19 + k * 0.022, 0.006]);
  }
  const y = -0.42;
  pen.form(stone, (c) => {
    c.moveTo(-r - 0.04, y);
    c.arc(0, y, r + 0.04, Math.PI, 0, true);
    c.closePath();
  });
  pen.ball(stoneLight, 0, y, r + 0.04, 0.12);
  const hollow: Trace = (c) => c.ellipse(0, y, r, 0.09, 0, 0, TAU);
  pen.form(stoneDark, hollow, 0.012);
  pen.clip(hollow, () => {
    for (let i = 1; i < 8; i++) pen.line(stoneLight, 0.01, [mix(-r, r, i / 8), y - 0.1], [mix(-r, r, i / 8) * 0.5, y + 0.1]);
  });
  // Lines on the belly
  pen.clip((c) => c.arc(0, y, r + 0.04, 0, Math.PI), () => {
    for (let i = -3; i <= 3; i++) pen.stroke(stoneDark, 0.01, (c) => c.ellipse(0, y, Math.abs(i) * r * 0.32, r + 0.04, 0, i < 0 ? Math.PI / 2 : 0, i < 0 ? Math.PI : Math.PI / 2));
    pen.stroke(gold, 0.022, (c) => c.ellipse(0, y, r * 1.1, 0.2, 0, 0, Math.PI));
  });
  inside(pen);
  pen.form(stoneLight, (c) => {
    c.ellipse(0, y, r + 0.04, 0.12, 0, 0, Math.PI);
    c.ellipse(0, y, r, 0.09, 0, Math.PI, 0, true);
    c.closePath();
  }, 0.012);
}

/** A slab with a painted sun, and a rod that sticks out */
function wallDial(pen: Pen, goods: Goods, { night }: Look) {
  const { stone, stoneLight, stoneDark, gold, bronze, blooms } = goods;
  pen.box(stoneDark, -0.24, -0.05, 0.48, 0.06, 0.008);
  const slab: Trace = (c) => {
    c.moveTo(-0.19, -0.05);
    c.lineTo(-0.19, -0.42);
    c.arc(0, -0.42, 0.19, Math.PI, 0);
    c.lineTo(0.19, -0.05);
    c.closePath();
  };
  pen.form(stone, slab);
  const field: Trace = (c) => {
    c.moveTo(-0.155, -0.09);
    c.lineTo(-0.155, -0.42);
    c.arc(0, -0.42, 0.155, Math.PI, 0);
    c.lineTo(0.155, -0.09);
    c.closePath();
  };
  pen.form(night ? stoneDark : stoneLight, field, 0.01);
  pen.clip(field, () => {
    for (let i = 0; i < 9; i++) if (i % 2) {
      const [a, b] = [0.1 + (i / 9) * (Math.PI - 0.2), 0.1 + ((i + 1) / 9) * (Math.PI - 0.2)];
      pen.facet(blooms[1 % blooms.length], [0, -0.42], polar(0.6, a, 0, -0.42), polar(0.6, b, 0, -0.42));
    }
  });
  // The sun looks as if it knew
  for (let i = 0; i < 12; i++) pen.facet(gold, polar(0.1, (i / 12) * TAU - 0.2, 0, -0.42), polar(0.145, (i / 12) * TAU, 0, -0.42), polar(0.1, (i / 12) * TAU + 0.2, 0, -0.42));
  pen.ball(gold, 0, -0.42, 0.088, 0.088, 0, 0.012);
  for (const s of [-1, 1]) {
    pen.arc(deep(pen.look, gold, 0.8), 0.011, s * 0.033, -0.43, 0.017, 0.2, Math.PI - 0.2);
    // One rod for each side, and they never agree
    pen.limb(bronze, [[s * 0.02, -0.36], [s * 0.27, -0.2]], [0.012, 0.012], 0.016);
    pen.ball(gold, s * 0.28, -0.193, 0.022, 0.022, 0, 0.014);
  }
  pen.arc(deep(pen.look, gold, 0.8), 0.011, 0, -0.4, 0.028, 0.3, Math.PI - 0.3);
}
const slabShade = both(outline([-0.2, 0], [-0.19, -0.42], [0.19, -0.42], [0.2, 0]), round(0, -0.42, 0.19));

function globeDial(pen: Pen, goods: Goods) {
  const { stone, stoneLight, stoneDark, gold, blooms } = goods;
  for (const [i, w] of [0.24, 0.17, 0.1].entries()) pen.box(i % 2 ? stone : stoneDark, -w, -0.05 - i * 0.05, w * 2, 0.055, 0.008);
  const [y, r] = [-0.36, 0.215];
  pen.ball(stoneLight, 0, y, r);
  pen.clip(round(0, y, r), () => {
    pen.form(stone, (c) => {
      c.arc(0, y, r, -Math.PI / 2, Math.PI / 2);
      c.ellipse(0, y, r * 0.4, r, 0, Math.PI / 2, -Math.PI / 2, true);
    }, 0);
    for (const k of [0.3, 0.68]) pen.stroke(stoneDark, 0.011, (c) => c.ellipse(0, y, r * k, r, 0, 0, TAU));
    pen.line(stoneDark, 0.011, [0, y - r], [0, y + r]);
    pen.stroke(stoneDark, 0.075, (c) => c.ellipse(0, y - 0.01, r * 1.02, 0.06, 0, 0, Math.PI));
    pen.stroke(gold, 0.055, (c) => c.ellipse(0, y - 0.01, r * 1.02, 0.06, 0, 0, Math.PI));
    for (let i = 1; i < 8; i++) pen.disc(blooms[i % blooms.length], ...([-Math.cos((i / 8) * Math.PI) * r, y - 0.01 + Math.sin((i / 8) * Math.PI) * 0.06] as const), 0.013);
  });
  pen.ball(gold, 0, y - r - 0.015, 0.03);
}
const globeShade = both(outline([-0.18, 0], [-0.1, -0.2], [0.1, -0.2], [0.18, 0]), round(0, -0.36, 0.215));

/** A block on its corner, with a different opinion on each face */
function cubeDial(pen: Pen, goods: Goods) {
  const { stone, stoneLight, stoneDark, gold, bronze, blooms } = goods;
  foot(pen, goods, 0.22, 0.07, 0);
  const [w, h, y] = [0.2, 0.1, -0.4];
  const faces: readonly (readonly [string, readonly Dot[]])[] = [
    [stoneLight, [[-w, y], [0, y + h], [0, y + h + 0.2], [-w, y + 0.2]]],
    [stone, [[0, y + h], [w, y], [w, y + 0.2], [0, y + h + 0.2]]],
    [lerpColor(stoneLight, pen.look.pale, 0.4), [[-w, y], [0, y - h], [w, y], [0, y + h]]],
  ];
  for (const [i, [color, points]] of faces.entries()) {
    pen.poly(color, points);
    const [a, b, c, d] = points;
    /** A place on the face, from its own corner */
    const at = (u: number, v: number): Dot => between(between(a, b, u), between(d, c, u), v);
    for (let k = 0; k < 5; k++) {
      const t = 0.14 + k * 0.72 * 0.25;
      pen.line(stoneDark, 0.01, at(0.5, i === 2 ? 0.5 : 0.18), i === 2 ? at(k < 3 ? 0.88 : 0.12, 0.12 + (k % 3) * 0.38) : at(t, 0.86));
    }
    pen.poly(i === 1 ? gold : i === 2 ? bronze : blooms[0], i === 2 ? [[-0.06, y], [0.07, y + 0.01], [0.07, y - 0.11]] : [at(0.5, 0.14), at(0.5, 0.62), [at(0.5, 0.5)[0] + (i ? 0.07 : -0.07), at(0.5, 0.5)[1] + 0.03]], 0.012);
  }
}
const cubeShade = both(footShade(0.22, 0.08), outline([-0.2, -0.4], [0, -0.5], [0.2, -0.4], [0.2, -0.2], [0, -0.1], [-0.2, -0.2]), outline([0.0, -0.42], [0.07, -0.51], [0.07, -0.4]));

/** Masonry with steps up to nothing, and two arms to catch the shadow */
function rampDial(pen: Pen, goods: Goods) {
  const { stone, stoneLight, stoneDark, gold } = goods;
  for (const [x, flip] of [[-0.17, 1], [0.17, -1]] as const) pen.at(x, 0, 1, (p) => {
    p.form(stone, (c) => {
      c.moveTo(-0.17, -0.2);
      c.bezierCurveTo(-0.16, 0.02, -0.02, 0.06, 0.12, 0.05);
      c.lineTo(0.12, -0.06);
      c.bezierCurveTo(0.02, -0.06, -0.06, -0.1, -0.08, -0.22);
      c.closePath();
    });
    for (let i = 1; i < 6; i++) {
      const t = i / 6;
      p.line(i % 3 ? stoneDark : gold, 0.012, [mix(-0.165, 0.1, t ** 1.3), mix(-0.17, 0.045, t ** 0.62)], [mix(-0.08, 0.1, t ** 1.2), mix(-0.19, -0.065, t ** 0.7)]);
    }
  }, 0, flip < 0);
  const top = -0.5;
  pen.poly(stoneLight, [[-0.27, 0.03], [0.16, top], [0.24, top], [0.24, 0.03]]);
  // The stairs
  for (let i = 0; i < 9; i++) pen.poly(i % 2 ? stone : stoneLight, [[-0.2 + i * 0.041, 0.03 - (i + 1) * 0.054], [-0.2 + (i + 1) * 0.041, 0.03 - (i + 1) * 0.054], [-0.2 + (i + 1) * 0.041, 0.03], [-0.2 + i * 0.041, 0.03]], 0.008);
  for (const [x, y] of [[0.06, -0.1], [0.14, -0.1], [0.14, -0.24]] as const) pen.form(stoneDark, (c) => {
    c.moveTo(x - 0.025, y + 0.05);
    c.lineTo(x - 0.025, y);
    c.arc(x, y, 0.025, Math.PI, 0);
    c.lineTo(x + 0.025, y + 0.05);
  }, 0.008);
  pen.box(stone, 0.15, top - 0.03, 0.1, 0.035, 0.006);
  pen.ball(gold, 0.2, top - 0.055, 0.03);
}
const rampShade = both(outline([-0.27, 0], [0.16, -0.5], [0.24, -0.5], [0.24, 0]), round(0.2, -0.54, 0.035));

function needle(pen: Pen, goods: Goods) {
  const { stone, stoneLight, stoneDark, gold, blooms } = goods;
  pen.box(stoneDark, -0.15, -0.05, 0.3, 0.06, 0.008);
  pen.box(stone, -0.11, -0.12, 0.22, 0.075, 0.008);
  const [w0, w1, h] = [0.078, 0.052, 0.62];
  pen.poly(stoneLight, [[-w0, -0.12], [-w1, -h], [w1, -h], [w0, -0.12]]);
  pen.facet(stone, [w0 * 0.35, -0.12], [w1 * 0.35, -h], [w1, -h], [w0, -0.12]);
  pen.poly(gold, [[-w1, -h], [0, -h - 0.09], [w1, -h]], 0.02);
  // Pictures that tell nothing about the time
  const signs: readonly Trace[] = [
    round(0, 0, 0.026),
    outline([-0.03, 0.02], [0, -0.03], [0.03, 0.02]),
    (c) => {
      c.moveTo(-0.035, 0);
      c.quadraticCurveTo(0, -0.045, 0.035, 0);
      c.quadraticCurveTo(0, 0.03, -0.035, 0);
    },
    outline([-0.032, -0.012], [0.032, -0.012], [0.032, 0.012], [-0.032, 0.012]),
  ];
  for (let i = 0; i < 6; i++) pen.at(-0.006, -0.19 - i * 0.073, 1 - i * 0.05, (p) => p.form(i % 2 ? blooms[i % blooms.length] : stoneDark, signs[(i * 3) % 4], 0));
}
const needleShade = outline([-0.1, 0], [-0.055, -0.62], [0, -0.71], [0.055, -0.62], [0.1, 0]);

/** A round slab on an axle, which can be turned to a better time */
function wheelDial(pen: Pen, goods: Goods) {
  const { stone, stoneLight, stoneDark, gold, bronze, blooms } = goods;
  for (const s of [-1, 1]) pen.limb(bronze, [[s * 0.15, 0], [0, -0.3]], [0.025, 0.02]);
  pen.at(0, -0.32, 1, (p) => {
    p.ball(stoneDark, 0.03, 0.012, 0.2, 0.25);
    p.ball(stone, 0, 0, 0.2, 0.25);
    p.ball(stoneLight, 0, 0, 0.17, 0.215, 0, 0.01);
    for (let i = 0; i < 12; i++) if (i % 2) p.facet(blooms[(i >> 1) % blooms.length], ...([0.42, 0.95] as const).flatMap((k, side): Dot[] => {
      const [a, b] = [(i / 12) * TAU, ((i + 1) / 12) * TAU];
      return (side ? [b, a] : [a, b]).map((t): Dot => [Math.cos(t) * 0.17 * k, Math.sin(t) * 0.215 * k]);
    }));
    p.line(deep(pen.look, gold, 0.7), 0.05, [0, 0], [-0.24, -0.16]);
    p.line(gold, 0.03, [0, 0], [-0.24, -0.16]);
    p.ball(gold, 0, 0, 0.04);
    // Handles
    for (const [x, y] of [[-0.2, 0.06], [0.2, 0.06], [0, -0.27], [0, 0.26]] as const) p.ball(bronze, x * 1.08, y, 0.026);
  });
}
const wheelShade = both(outline([-0.16, 0], [-0.02, -0.3], [0.02, -0.3], [0.16, 0]), round(0, -0.32, 0.2, 0.25));

// ── Animals ─────────

function drawSnail(pen: Pen, body: string, shell: string, trim: string) {
  const { look } = pen;
  pen.form(body, (c) => {
    c.moveTo(-0.62, 0);
    c.quadraticCurveTo(-0.2, -0.16, 0.22, -0.14);
    c.quadraticCurveTo(0.34, -0.2, 0.36, -0.42);
    c.bezierCurveTo(0.36, -0.62, 0.66, -0.62, 0.66, -0.4);
    c.quadraticCurveTo(0.66, -0.02, 0.4, 0);
    c.closePath();
  });
  for (const [x, y] of [[0.4, -0.8], [0.64, -0.82]] as const) {
    pen.line(deep(look, body, 0.72), 0.075, [x * 0.86 + 0.08, -0.5], [x, y]);
    pen.line(body, 0.045, [x * 0.86 + 0.08, -0.5], [x, y]);
    pen.ball(look.pale, x, y, 0.065);
    pen.disc(look.ink, x + 0.02, y, 0.03);
  }
  pen.arc(deep(look, body, 0.75), 0.03, 0.56, -0.38, 0.08, 0.2, Math.PI * 0.8);
  pen.ball(shell, -0.08, -0.42, 0.38);
  const coil = Array.from({ length: 26 }, (_, i) => polar(0.33 * (1 - i / 27), i * 0.52 + 0.6, -0.08, -0.42));
  pen.curve(trim, 0.065, coil);
}

function drawOwl(pen: Pen, fur: string, belly: string, bill: string) {
  const { look } = pen;
  const dark = deep(look, fur, 0.35);
  pen.blob(fur, [[0, -0.9], [0.36, -1.0], [0.4, -0.6], [0.38, -0.2], [0.16, -0.02], [-0.16, -0.02], [-0.38, -0.2], [-0.4, -0.6], [-0.36, -1.0]]);
  pen.blob(belly, [[0, -0.52], [0.2, -0.4], [0.18, -0.12], [0, -0.05], [-0.18, -0.12], [-0.2, -0.4]], 0);
  for (const [x, y] of [[-0.08, -0.36], [0.08, -0.36], [0, -0.26], [-0.08, -0.16], [0.08, -0.16]] as const) pen.arc(dark, 0.03, x, y - 0.03, 0.045, 0.3, Math.PI - 0.3);
  for (const s of [-1, 1]) {
    pen.blob(dark, [[s * 0.4, -0.56], [s * 0.46, -0.26], [s * 0.3, -0.06], [s * 0.26, -0.36]]);
    pen.ball(belly, s * 0.165, -0.7, 0.175, 0.175, 0, 0.02);
    pen.disc(look.ink, s * 0.15, -0.66, 0.075);
    // Lids: it has been here for a while
    pen.form(dark, (c) => c.arc(s * 0.165, -0.7, 0.175, Math.PI * 1.04, Math.PI * 1.96), 0.02);
    for (const k of [-1, 0, 1]) pen.line(bill, 0.04, [s * 0.12 + k * 0.045, -0.02], [s * 0.12 + k * 0.045, 0.04]);
  }
  pen.poly(bill, [[-0.05, -0.62], [0.05, -0.62], [0, -0.5]], 0.02);
}

function drawTortoise(pen: Pen, skin: string, shell: string, plate: string) {
  const { look } = pen;
  for (const x of [-0.3, 0.02, -0.18, 0.2]) pen.limb(x === 0.02 || x === -0.3 ? deep(look, skin, 0.2) : skin, [[x, -0.16], [x + 0.03, -0.03]], [0.085, 0.075]);
  pen.limb(skin, [[-0.42, -0.14], [-0.56, -0.07]], [0.04, 0.012]);
  pen.limb(skin, [[0.3, -0.18], [0.46, -0.28], [0.54, -0.38]], [0.08, 0.07, 0.1]);
  pen.disc(look.ink, 0.57, -0.41, 0.022);
  pen.arc(look.ink, 0.02, 0.6, -0.37, 0.05, 0.3, Math.PI * 0.8);
  const dome: Trace = (c) => {
    c.moveTo(-0.46, -0.13);
    c.bezierCurveTo(-0.44, -0.62, 0.32, -0.62, 0.36, -0.13);
    c.quadraticCurveTo(-0.05, -0.04, -0.46, -0.13);
  };
  pen.form(shell, dome);
  pen.clip(dome, () => {
    for (const x of [-0.34, -0.06, 0.22]) pen.poly(plate, Array.from({ length: 6 }, (_, i) => polar(0.125, (i / 6) * TAU, x, -0.32)), 0.016);
    pen.line(deep(look, shell, 0.4), 0.03, [-0.5, -0.17], [0.4, -0.17]);
  });
}

function drawHare(pen: Pen, fur: string, belly: string) {
  const { look } = pen;
  pen.ball(belly, -0.24, -0.14, 0.09);
  pen.blob(fur, [[-0.24, -0.06], [-0.3, -0.3], [-0.12, -0.52], [0.06, -0.6], [0.14, -0.4], [0.16, -0.12], [0.1, 0]]);
  pen.blob(fur, [[-0.22, 0], [-0.24, -0.2], [-0.08, -0.28], [0.08, -0.14], [0.2, 0]]);
  pen.limb(fur, [[0.08, -0.4], [0.18, -0.2], [0.18, -0.02]], [0.06, 0.045, 0.04]);
  for (const [x, turn] of [[0.0, -0.26], [0.1, 0.06]] as const) pen.at(x, -0.76, 1, (p) => {
    p.ball(fur, 0, -0.18, 0.06, 0.2);
    p.disc(belly, 0.005, -0.17, 0.028, 0.14);
  }, turn);
  pen.ball(fur, 0.1, -0.68, 0.16, 0.14);
  pen.disc(look.ink, 0.15, -0.71, 0.024, 0.03);
  pen.disc(look.ink, 0.25, -0.67, 0.018);
}

function drawPigeon(pen: Pen, body: string, wing: string, bill: string, shut = false) {
  const { look } = pen;
  for (const x of [-0.04, 0.06]) pen.line(bill, 0.04, [x, -0.12], [x + 0.02, 0]);
  pen.blob(body, [[-0.62, -0.2], [-0.2, -0.42], [0.08, -0.56], [0.16, -0.8], [0.34, -0.84], [0.44, -0.68], [0.36, -0.4], [0.16, -0.12], [-0.14, -0.1]]);
  pen.blob(wing, [[-0.5, -0.2], [-0.12, -0.44], [0.14, -0.4], [0.1, -0.2], [-0.16, -0.16]]);
  pen.poly(bill, [[0.44, -0.74], [0.58, -0.67], [0.43, -0.64]], 0.02);
  if (shut) pen.arc(look.ink, 0.03, 0.33, -0.72, 0.045, 0.2, Math.PI - 0.2);
  else pen.disc(look.ink, 0.33, -0.71, 0.038);
}

function drawDog(pen: Pen, fur: string, patch: string, running: boolean) {
  const { look } = pen;
  const legs: readonly (readonly Dot[])[] = running
    ? [[[-0.24, -0.34], [-0.42, -0.22], [-0.54, -0.1]], [[0.24, -0.34], [0.42, -0.24], [0.56, -0.18]], [[-0.3, -0.32], [-0.5, -0.24], [-0.64, -0.16]], [[0.28, -0.32], [0.44, -0.16], [0.6, -0.06]]]
    : [[[-0.24, -0.34], [-0.28, -0.16], [-0.26, 0]], [[0.2, -0.34], [0.22, -0.16], [0.21, 0]], [[-0.32, -0.32], [-0.36, -0.16], [-0.34, 0]], [[0.28, -0.32], [0.29, -0.16], [0.29, 0]]];
  legs.forEach((points, i) => pen.limb(i < 2 ? deep(look, fur, 0.18) : fur, points, [0.08, 0.055, 0.045]));
  pen.limb(fur, [[-0.34, -0.42], [-0.52, -0.56], [-0.54, -0.72]], [0.05, 0.04, 0.03]);
  pen.blob(fur, [[-0.4, -0.4], [-0.3, -0.52], [0.2, -0.54], [0.38, -0.46], [0.36, -0.28], [0.1, -0.24], [-0.32, -0.26]]);
  pen.blob(patch, [[-0.2, -0.52], [0.06, -0.53], [0.04, -0.36], [-0.14, -0.34]], 0);
  pen.limb(fur, [[0.3, -0.44], [0.42, -0.62]], [0.1, 0.09]);
  pen.blob(fur, [[0.3, -0.72], [0.46, -0.82], [0.62, -0.72], [0.8, -0.62], [0.78, -0.54], [0.56, -0.52], [0.36, -0.56]]);
  pen.blob(patch, [[0.36, -0.78], [0.46, -0.76], [0.42, -0.54], [0.3, -0.48], [0.26, -0.62]]);
  pen.disc(look.ink, 0.56, -0.7, 0.03);
  pen.disc(look.ink, 0.79, -0.61, 0.04);
}
const low = (w: number, h: number): Trace => (c) => {
  c.moveTo(-w, 0);
  c.quadraticCurveTo(-w, -h, 0, -h);
  c.quadraticCurveTo(w, -h, w, 0);
  c.closePath();
};

// ── What happens at each dial ─────────

const bunch = ({ blooms, leaf }: Goods, tilt: number) => (p: Pen) => p.at(0, 0, 1, (b) => {
  b.poly(b.look.pale, [[-0.02, 0.07], [0.07, -0.1], [-0.09, -0.1]], 0.02);
  for (const [i, x] of [-0.08, 0, 0.08].entries()) {
    b.disc(leaf, x * 1.3, -0.12, 0.05);
    b.ball(blooms[i % blooms.length], x, -0.15 - (i === 1 ? 0.05 : 0), 0.05, 0.05, 0, 0.02);
  }
}, tilt);

type Story = (spot: Spot, roll: number) => void;

/** The shadow of this dial is not at its place */
const lunch: Story = ({ pen, look, goods, person, stand }) => {
  const { dusk, blooms, stoneLight, gold, leaf } = goods;
  stand(-0.16, 0, 1, (p) => plateDial(p, goods), null);
  person(-0.46, -0.05, 0, STANCES.think, { wear: { hat: 'straw' } });
  pen.at(0.3, 0.05, 1, (p) => {
    const cloth: readonly Dot[] = [[-0.2, -0.1], [0.2, -0.13], [0.26, 0.05], [-0.22, 0.07]];
    p.poly(stoneLight, cloth, 0.016);
    p.clip((c) => cloth.forEach((q) => c.lineTo(...q)), () => {
      for (let i = 0; i < 5; i++) p.line(blooms[0], 0.022, [-0.18 + i * 0.1, -0.16], [-0.2 + i * 0.11, 0.1]);
      for (let i = 0; i < 3; i++) p.line(withAlpha(blooms[0], 0.55), 0.022, [-0.3, -0.07 + i * 0.055], [0.3, -0.1 + i * 0.055]);
    });
  });
  stand(0.32, 0.03, 1, (p) => {
    const eye = distinct(dusk, [look.pale, look.bg], 60);
    // Legs first, then the same outline as the dial, sitting down
    p.limb(dusk, [[0, -0.07], [-0.12, -0.08], [-0.2, -0.02]], [0.034, 0.028, 0.024], 0);
    p.limb(dusk, [[0.03, -0.05], [-0.07, -0.02], [-0.16, 0.03]], [0.034, 0.028, 0.024], 0);
    p.form(dusk, both(outline([-0.075, 0], [-0.05, -0.26], [0.05, -0.26], [0.085, 0]), round(0, -0.28, 0.17, 0.075), outline([-0.09, -0.29], [0.1, -0.47], [0.1, -0.28])), 0);
    p.limb(dusk, [[0.05, -0.2], [0.13, -0.12], [0.06, -0.06]], [0.022, 0.02, 0.018], 0);
    p.limb(dusk, [[-0.05, -0.2], [-0.13, -0.16], [-0.16, -0.2]], [0.022, 0.02, 0.018], 0);
    for (const x of [-0.045, 0.04]) p.arc(eye, 0.014, x, -0.275, 0.018, Math.PI, TAU);
    p.arc(eye, 0.012, 0, -0.27, 0.03, 0.3, Math.PI - 0.3);
    p.poly(eye, [[-0.055, -0.21], [0.055, -0.21], [0, -0.12]], 0);
    // A melon slice
    p.at(-0.17, -0.225, 0.075, (m) => {
      m.form(leaf, (c) => c.arc(0, 0, 1, 0, Math.PI), 0.16);
      m.form(goods.blooms[0], (c) => c.arc(0, 0, 0.74, 0, Math.PI), 0);
    }, -0.4);
    p.ball(gold, -0.02, 0.05, 0.05, 0.03, 0, 0.012);
    p.box(leaf, 0.15, -0.08, 0.05, 0.1, [0.02, 0.02, 0.008, 0.008], 0.012);
    p.box(gold, 0.163, -0.115, 0.024, 0.04, 0.005, 0.01);
  }, null);
};

/** The slow hand */
const snail: Story = ({ pen, look, goods, person, stand }) => {
  const { stone, stoneLight, stoneDark, gold, blooms, bronze } = goods;
  const [r, flat] = [0.32, 0.6];
  pen.ball(stoneDark, 0, 0.0, r + 0.05, (r + 0.05) * flat);
  pen.ball(stone, 0, -0.05, r + 0.03, (r + 0.03) * flat);
  pen.ball(stoneLight, 0, -0.06, r - 0.015, (r - 0.015) * flat, 0, 0.01);
  for (let i = 0; i < 12; i++) if (i % 2 === 0) {
    const [a, b] = [(i / 12) * TAU, ((i + 1) / 12) * TAU];
    const at = (t: number, k: number): Dot => [Math.cos(t) * r * k, -0.06 + Math.sin(t) * r * k * flat];
    pen.facet(blooms[(i / 2) % blooms.length], at(a, 0.46), at(a, 0.92), at((a + b) / 2, 0.93), at(b, 0.92), at(b, 0.46));
  }
  pen.at(0, -0.06, 1, (p) => hours(p, goods, r * 0.6, flat, 8));
  // The wet trail follows the rim
  pen.stroke(withAlpha(look.pale, 0.8), 0.024, (c) => c.ellipse(0, -0.06, r * 0.98, r * 0.98 * flat, 0, Math.PI * 0.72, Math.PI * 1.62));
  stand(0, -0.05, 1, (p) => p.poly(gold, [[-0.1, 0], [0.11, -0.2], [0.11, 0.015]], 0.016), outline([-0.1, 0], [0.11, -0.2], [0.11, 0]));
  stand(-0.05, -0.17, 0.25, (p) => drawSnail(p, lerpColor(bronze, look.pale, 0.45), blooms[0], look.pale), low(0.55, 0.8));
  person(-0.46, 0.0, 1, STANCES.squat, { child: true });
  person(0.46, -0.04, 2, STANCES.wait, { child: true, wear: { hat: 'bow' }, extra: { held: [null, (p) => {
    p.box(gold, -0.05, -0.16, 0.1, 0.03, 0.01, 0.02);
    p.poly(look.pale, [[-0.04, -0.13], [0.04, -0.13], [-0.04, 0], [0.04, 0]], 0.02);
    p.box(gold, -0.05, 0, 0.1, 0.03, 0.01, 0.02);
  }] } });
};

/** Both of them are on time */
const couple: Story = ({ look, goods, fall, person, stand }) => {
  stand(0, -0.02, 1.08, (p) => wallDial(p, goods, look), slabShade);
  const size = Math.hypot(fall[0], fall[1]);
  person(-0.38, -0.01, 3, { ...STANCES.bouquet, nod: 0.14 }, { mirror: true, fall: [-size * 0.86, -size * 0.36], extra: { held: [null, bunch(goods, 0.3)] } });
  person(0.38, -0.01, 4, { ...STANCES.bouquet, mood: 'open' }, { fall: [size * 0.5, -size * 0.66], extra: { held: [null, bunch(goods, 0.3)] } });
};

/** A statue who is glad to be of use */
const helper: Story = ({ look, goods, person, stand }, roll) => {
  const { stone, stoneLight, stoneDark, bronze, blooms, gold } = goods;
  const stick = (p: Pen) => {
    p.line(deep(look, bronze, 0.7), 0.05, [-0.1, 0.5], [0.1, -0.5]);
    p.line(bronze, 0.03, [-0.1, 0.5], [0.1, -0.5]);
  };
  const marble: Wear = { skin: stoneLight, hair: stone, top: stoneLight, low: stone, trim: stone, shoe: stone, hat: 'none', hatColor: stone, style: roll < 0.5 ? 4 : 6, cloth: 1, legs: 'robe', sleeve: 0.45, build: 1.1, child: false };
  stand(0, -0.02, 1, (p) => {
    p.box(stoneDark, -0.17, -0.04, 0.34, 0.05, 0.008);
    p.box(stone, -0.14, -0.17, 0.28, 0.135, 0.008);
    for (const x of [-0.08, 0, 0.08]) p.ball(blooms[1 % blooms.length], x, -0.105, 0.024, 0.024, 0, 0.01);
    p.at(0, -0.17, 0.42, (m) => {
      drawPerson(m, marble, STANCES.statue, { held: [null, stick] });
      m.at(-0.03, -1.0, 0.24, (b) => drawPigeon(b, lerpColor(stoneDark, blooms[2 % blooms.length], 0.4), stoneLight, gold, true), 0, false, 0.06);
    }, 0, false, 0.05);
  }, both(outline([-0.15, 0], [-0.14, -0.17], [0.14, -0.17], [0.15, 0]), outline([-0.07, -0.16], [-0.05, -0.52], [0.05, -0.52], [0.07, -0.16]), round(0, -0.56, 0.055), outline([0.04, -0.37], [0.12, -0.8], [0.14, -0.8], [0.06, -0.36])));
  person(-0.36, 0.0, 5, STANCES.statue, { child: true, extra: { held: [null, stick] } });
  person(0.38, -0.05, 6, { ...STANCES.wait, hands: [[-0.09, -0.62], [0.09, -0.62]] }, { extra: { held: [null, (p) => p.box(look.pale, -0.17, -0.06, 0.18, 0.15, 0.01, 0.02)] } });
};

/** It is always time for tea when somebody helps a little */
const tea: Story = ({ look, goods, person, stand }) => {
  const { stoneLight, blooms, gold, bronze } = goods;
  stand(-0.04, -0.02, 1, (p) => wheelDial(p, goods), wheelShade);
  person(-0.37, 0.02, 7, STANCES.push, { wear: { hat: 'straw' } });
  stand(0.33, 0.02, 1, (p) => {
    for (const s of [-1, 1]) p.line(bronze, 0.02, [s * 0.11, 0], [s * 0.02, -0.17]);
    p.poly(stoneLight, [[-0.16, -0.18], [0.16, -0.18], [0.19, -0.08], [0.11, -0.11], [0.04, -0.07], [-0.04, -0.11], [-0.12, -0.07], [-0.19, -0.09]], 0.014);
    p.ball(stoneLight, 0, -0.18, 0.165, 0.05, 0, 0.014);
    p.at(-0.04, -0.19, 1, (t) => {
      t.limb(blooms[0], [[0.06, -0.05], [0.1, -0.06], [0.12, -0.1]], [0.018, 0.013, 0.01], 0.014);
      t.arc(blooms[0], 0.016, -0.07, -0.055, 0.03, Math.PI * 0.4, Math.PI * 1.6);
      t.ball(blooms[0], 0, -0.055, 0.072, 0.06, 0, 0.014);
      t.ball(gold, 0, -0.123, 0.016, 0.016, 0, 0.012);
      for (const x of [-0.03, 0.01]) t.curve(withAlpha(look.pale, 0.9), 0.012, [[x + 0.03, -0.17], [x + 0.05, -0.21], [x + 0.02, -0.25], [x + 0.05, -0.3]]);
    });
    p.box(blooms[1 % blooms.length], 0.075, -0.215, 0.05, 0.04, [0.004, 0.004, 0.02, 0.02], 0.012);
    p.ball(gold, -0.1, -0.162, 0.034, 0.012, 0, 0.01);
  }, outline([-0.16, 0], [-0.16, -0.18], [0.16, -0.18], [0.16, 0]));
  person(0.5, -0.1, 8, { ...STANCES.wait, mood: 'laugh', hands: [[-0.1, -0.6], [0.1, -0.6]] });
};

/** Too early */
const owl: Story = ({ look, goods, stand }) => {
  const { gold, fur, bronze, blooms, stoneLight, leafDark } = goods;
  stand(0, 0, 1.08, (p) => {
    ringDial(p, goods);
    p.at(0, -0.62, 0.27, (o) => drawOwl(o, fur, lerpColor(fur, look.pale, 0.65), gold), 0, false, 0.05);
  }, both(ringShade, round(0, -0.76, 0.11, 0.13)));
  // It has brought a lamp and a small case
  stand(-0.33, 0.01, 1, (p) => {
    p.arc(bronze, 0.014, 0, -0.17, 0.045, Math.PI, TAU);
    p.box(lerpColor(gold, look.pale, 0.5), -0.05, -0.16, 0.1, 0.12, 0.012, 0.014);
    p.ball(gold, 0, -0.09, 0.022, 0.035, 0, 0.008);
    p.box(bronze, -0.06, -0.18, 0.12, 0.026, 0.006, 0.012);
    p.box(bronze, -0.06, -0.035, 0.12, 0.034, 0.006, 0.012);
  }, outline([-0.06, 0], [-0.05, -0.2], [0.05, -0.2], [0.06, 0]));
  stand(0.32, 0.0, 1, (p) => {
    p.arc(bronze, 0.018, 0, -0.15, 0.04, Math.PI, TAU);
    p.box(blooms[0], -0.12, -0.15, 0.24, 0.15, 0.02, 0.016);
    for (const x of [-0.07, 0.07]) p.flat(bronze, x - 0.012, -0.15, 0.024, 0.15);
    p.flat(gold, -0.018, -0.095, 0.036, 0.03, 0.005);
    // A hedgehog who has made itself comfortable
    p.at(0.0, -0.15, 0.19, (h) => {
      h.form(leafDark, (c) => {
        for (let i = 0; i <= 10; i++) {
          c.lineTo(...polar(0.5, Math.PI + (i / 10) * Math.PI));
          if (i < 10) c.lineTo(...polar(0.66, Math.PI + ((i + 0.5) / 10) * Math.PI));
        }
        c.closePath();
      }, 0.06);
      h.blob(lerpColor(stoneLight, fur, 0.3), [[0.3, 0], [0.32, -0.34], [0.54, -0.3], [0.8, -0.1], [0.72, 0]], 0.06);
      h.disc(look.ink, 0.8, -0.1, 0.055);
      h.arc(look.ink, 0.045, 0.5, -0.2, 0.06, 0.2, Math.PI - 0.2);
    });
  }, outline([-0.12, 0], [-0.12, -0.22], [0.12, -0.22], [0.12, 0]));
};

/** The best use for a dial with a slope */
const slide: Story = ({ goods, person, stand }) => {
  stand(0, -0.02, 1.12, (p) => rampDial(p, goods), rampShade);
  person(-0.02, -0.255, 9, STANCES.slide, { child: true, mirror: true, fall: null });
  person(0.23, -0.6, 10, { ...STANCES.wait, hands: [[-0.2, -1.02], [0.2, -1.02]], mood: 'laugh' }, { child: true, fall: null });
  person(-0.42, 0.02, 11, { ...STANCES.wait, hands: [[0.16, -0.62], [0.2, -0.56]], face: 1 });
};

/** The hour of sleep, shown by an expert */
const nap: Story = ({ look, goods, person, stand }, roll) => {
  const { fur, stoneDark, stoneLight, blooms, gold, bronze } = goods;
  const coat = roll < 0.5 ? fur : lerpColor(look.ink, look.pale, 0.16);
  stand(0, 0, 1, (p) => bowlDial(p, goods, (q) => q.at(-0.02, -0.375, 0.42, (cat) => drawCat(cat, coat, deep(look, coat, 0.4), 'sleep'), 0, false, 0.05)), both(outline([-0.2, 0], [-0.24, -0.4], [0.24, -0.4], [0.2, 0]), round(0, -0.45, 0.29, 0.1)));
  person(0.45, -0.03, 12, { ...STANCES.sit, hands: [[0.17, -0.5], [0.12, -0.44]] }, { mirror: true, wear: { hat: 'beret' }, extra: {
    back: (p) => p.box(bronze, -0.13, 0.36, 0.24, 0.05, 0.01),
    held: [(p) => p.box(look.pale, -0.02, -0.16, 0.05, 0.24, 0.01, 0.02), null],
  } });
  for (const [x, y, mirror] of [[-0.38, 0.0, false], [-0.27, 0.07, true]] as const) stand(x, y, 0.17, (p) => drawPigeon(p, lerpColor(stoneDark, blooms[2 % blooms.length], 0.35), stoneLight, gold), low(0.3, 0.7), mirror);
};

/** This one moves, but slowly */
const race: Story = ({ look, goods, person, stand }) => {
  const { leaf, leafLight, bronze, blooms, stoneLight, stone, gold, fur } = goods;
  stand(-0.02, 0.02, 0.72, (p) => {
    drawTortoise(p, lerpColor(leaf, gold, 0.35), bronze, lerpColor(bronze, look.pale, 0.4));
    p.at(-0.05, -0.47, 1, (d) => {
      d.poly(stone, [[-0.1, 0.02], [-0.07, -0.1], [0.07, -0.1], [0.1, 0.02]], 0.02);
      d.ball(stone, 0, -0.1, 0.32, 0.125);
      d.ball(stoneLight, 0, -0.13, 0.32, 0.125);
      d.at(0, -0.13, 1.35, (h) => hours(h, goods, 0.225, 0.4));
      d.poly(gold, [[-0.14, -0.12], [0.16, -0.42], [0.16, -0.1]], 0.024);
    });
  }, both(low(0.4, 0.5), round(-0.05, -0.6, 0.32, 0.12), outline([-0.19, -0.59], [0.11, -0.89], [0.11, -0.57])));
  stand(0.44, -0.05, 0.36, (p) => drawHare(p, fur, lerpColor(fur, look.pale, 0.7)), low(0.24, 0.8), true);
  person(-0.44, -0.04, 13, STANCES.point, { child: true });
  stand(0.4, 0.05, 1, (p) => {
    for (const [x, c] of [[-0.05, leafLight], [0.04, leaf], [0, leafLight]] as const) p.ball(c, x, -0.03, 0.05, 0.035, x * 4, 0.01);
    p.ball(blooms[0], 0.09, -0.015, 0.025, 0.025, 0, 0.01);
  }, null);
};

/** Late, whatever the dial says */
const late: Story = ({ look, goods, person, stand }) => {
  const { fur, stoneLight } = goods;
  stand(0.06, -0.04, 1.02, (p) => globeDial(p, goods), globeShade);
  person(-0.34, 0.05, 14, STANCES.run, { wear: { hat: 'round', legs: 'trousers' }, extra: { back: (p) => {
    p.limb(goods.blooms[0], [[0, 0.03], [-0.16, 0.02], [-0.32, -0.06]], [0.03, 0.035, 0.03]);
  }, held: [null, (p) => p.box(look.pale, -0.02, -0.12, 0.12, 0.16, 0.01, 0.02)] } });
  for (const [x, y, turn] of [[-0.5, -0.24, 0.4], [-0.58, -0.13, -0.5]] as const) stand(x, y + 0.1, 1, (p) => p.at(0, -0.1, 1, (q) => q.box(stoneLight, -0.03, -0.04, 0.06, 0.08, 0.004, 0.01), turn), null);
  stand(0.4, 0.0, 0.3, (p) => drawDog(p, lerpColor(fur, look.pale, 0.5), fur, true), low(0.4, 0.6));
};

/** The only cool place, and it moves */
const shade: Story = ({ look, goods, fall, person, stand }) => {
  const { fur } = goods;
  const along = (t: number): Dot => [fall[0] * t, fall[1] * t];
  person(...along(0.55), 15, { ...STANCES.wait, mood: 'shut' });
  person(...along(0.36), 16, { ...STANCES.wait, hands: [[-0.14, -0.5], [0.12, -0.84]], mood: 'puff' }, { child: true });
  stand(0, 0.06, 1.05, (p) => needle(p, goods), needleShade);
  const [x, y] = along(0.16);
  stand(x, y + 0.02, 0.28, (p) => drawDog(p, lerpColor(fur, look.pale, 0.35), deep(look, fur, 0.3), false), null, fall[0] < 0);
  person(-Math.sign(fall[0] || 1) * 0.36, 0.0, 17, { ...STANCES.wait, hands: [[-0.16, -0.94], [0.16, -0.94]], arms: [-1, 1], mood: 'open' }, { wear: { hat: 'straw' } });
};

/** Three faces, three opinions */
const quarrel: Story = ({ goods, person, stand }) => {
  stand(0, 0, 1.08, (p) => cubeDial(p, goods), cubeShade);
  person(-0.4, -0.02, 18, STANCES.point);
  person(0.4, -0.02, 19, STANCES.point, { mirror: true });
};

const STORIES: readonly Story[] = [lunch, owl, slide, couple, snail, helper, tea, nap, race, late, shade, quarrel];

// ── Beds in rings ─────────

type Bed = 'hedge' | 'flowers' | 'lawn' | 'rays' | 'water' | 'path';
const PLANS: readonly (readonly (readonly [Bed, number])[])[] = [
  [['hedge', 0.12], ['flowers', 0.15], ['path', 0.05], ['hedge', 0.08]],
  [['hedge', 0.1], ['lawn', 0.16], ['flowers', 0.12]],
  [['flowers', 0.13], ['hedge', 0.1], ['path', 0.05], ['flowers', 0.1]],
  [['hedge', 0.12], ['rays', 0.26]],
  [['hedge', 0.1], ['water', 0.15], ['flowers', 0.12]],
];

// scheme-mode: semantic — bg tints gravel and night, foregrounds give hedges, flowers and clothes
export const sundialGardenHours: PatternGenerator = {
  name: 'sundial-garden-hours',
  displayName: 'Sundial Garden Hours',
  description:
    'Sundials of every form stand in round beds of hedge, gravel and flowers, and each shadow shows another hour. One shadow has gone for lunch, a snail is the slow hand, a couple waits at two different times and an owl is far too early.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dialSize = getParam(options, paramDefs, 'dialSize');
    const shadows = getParam(options, paramDefs, 'shadows');
    const garden = getParam(options, paramDefs, 'garden');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.52, 112);
    const [slideX, slideY, firstStory, firstPlan, firstHour, step] = rolls(forkRand(rand), 6);
    const stride = pick([1, 5, 7, 11], step);
    const placeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const bloomAt = forkPlaces(rand);

    const main = look.brights[0];
    const tone = (hue: number, level: number) => (single ? toned(look, main, level) : near(look, hue, level));
    const leaf = single ? toned(look, main, night ? 0.42 : 0.4) : near(look, 145, night ? 0.44 : 0.42);
    const gold = tone(44, 0.72);
    const stoneTint = lerpColor(ink, pale, 0.86);
    const warmStone = single ? stoneTint : lerpColor(stoneTint, near(look, 34, 0.8), 0.22);
    const goods: Goods = {
      stone: lerpColor(warmStone, ink, night ? 0.24 : 0.16),
      stoneLight: lerpColor(warmStone, pale, night ? 0.1 : 0.45),
      stoneDark: lerpColor(warmStone, ink, night ? 0.5 : 0.4),
      gold,
      bronze: single ? toned(look, main, 0.5) : lerpColor(near(look, 26, 0.46), ink, 0.12),
      leaf,
      leafLight: lerpColor(leaf, single ? pale : gold, 0.32),
      leafDark: deep(look, leaf, night ? 0.42 : 0.36),
      gravel: [40, 14, 200, 60].map((hue, i) => {
        const sand = single ? lerpColor(main, pale, 0.5 + (i % 2) * 0.16) : lerpColor(near(look, hue, 0.74), pale, 0.42);
        return night ? lerpColor(bg, sand, 0.42) : sand;
      }),
      shadow: withAlpha(night ? ink : lerpColor(ink, single ? main : near(look, 250, 0.3), 0.3), night ? 0.66 : 0.58),
      dusk: night ? lerpColor(ink, single ? main : near(look, 250, 0.3), 0.12) : lerpColor(ink, single ? main : near(look, 250, 0.36), 0.3),
      blooms: single ? [0.62, 0.9, 0.24, 0.76].map((level) => toned(look, main, level)) : [near(look, 8, 0.5), near(look, 46, 0.76), near(look, 285, 0.44), lerpColor(near(look, 340, 0.6), pale, 0.4), near(look, 215, 0.5)],
      fur: single ? toned(look, main, 0.6) : near(look, 26, 0.56),
      water: single ? toned(look, main, night ? 0.3 : 0.74) : near(look, 205, night ? 0.42 : 0.62),
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    pen.flat(goods.leafDark, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    // Round gardens that overlap like scales
    const [across, down, big] = [1.54, 0.61, 0.775];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const rows = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 2];
    const cols = [Math.floor((-halfX - offX) / across) - 1, Math.ceil((halfX - offX) / across) + 1];

    const drawGround = (spot: Pen, row: number, col: number, own: readonly number[]) => {
      const plan = PLANS[wrap(col * 2 + row * 3 + Math.floor(firstPlan * 5), PLANS.length)];
      const flowers = bloomAt(row, col);
      const [tint, turn, mixer] = rolls(flowers, 3);
      const wide = 0.55 + garden * 0.65;
      const [from, to] = [-Math.PI * 1.12, Math.PI * 0.12];
      const ring = (color: string, r: number, lift = 0, rim = 0) => spot.ball(color, 0, -lift, r, r * SLANT, 0, rim);
      ring(goods.leafDark, big);
      let r = big;
      plan.forEach(([bed, share], i) => {
        const inner = r - share * wide * big;
        const middle = (r + inner) / 2;
        if (bed === 'hedge') {
          const lift = 0.05;
          const color = i ? goods.leafLight : goods.leaf;
          spot.form(color, (q) => {
            // The clipped top is a row of soft cushions
            const count = Math.round(r * 30);
            for (let k = 0; k < count; k++) q.arc(Math.cos((k / count) * TAU) * (r - 0.022), -lift + Math.sin((k / count) * TAU) * (r - 0.022) * SLANT, 0.05, (k / count) * TAU - 1.2, (k / count) * TAU + 1.2);
            q.closePath();
          }, 0.014);
          spot.stroke(lerpColor(color, pale, 0.16), 0.022, (q) => q.ellipse(0, -lift, middle, middle * SLANT, 0, from, to));
          ring(deep(look, color, 0.5), inner + 0.012, lift);
          for (let k = 0; k < 40; k++) {
            const a = mix(from, to, (k + 0.5) / 40);
            const [x, y] = [Math.cos(a) * inner, Math.sin(a) * inner * SLANT];
            if (a > -Math.PI && a < 0) spot.line(deep(look, color, 0.62), 0.007, [x, y - lift], [x, y]);
          }
        } else if (bed === 'lawn') {
          ring(goods.leaf, r);
          for (let k = 0; k < 36; k += 2) {
            const [a, b] = [(k / 36) * TAU + turn, ((k + 1) / 36) * TAU + turn];
            spot.form(goods.leafLight, (q) => {
              q.ellipse(0, 0, r, r * SLANT, 0, a, b);
              q.ellipse(0, 0, inner, inner * SLANT, 0, b, a, true);
            }, 0);
          }
        } else if (bed === 'path') ring(goods.gravel[Math.floor(tint * 4)], r, 0, 0.008);
        else if (bed === 'water') {
          ring(goods.stone, r, 0, 0.01);
          ring(goods.water, r - 0.016, -0.006);
          for (let k = 0; k < 14; k++) {
            const a = mix(from, to, (k + tint) / 14);
            const at = (d: number, w: number): Dot => [Math.cos(a + d) * w, Math.sin(a + d) * w * SLANT];
            if (k % 2) spot.curve(lerpColor(goods.water, pale, 0.5), 0.01, [at(-0.07, middle - 0.02), at(-0.02, middle + 0.005), at(0.03, middle - 0.012), at(0.07, middle + 0.01)]);
            else {
              spot.ball(goods.leafLight, ...at(0, middle), 0.04, 0.024, 0, 0.008);
              if (k % 4) spot.ball(goods.blooms[3], ...at(0.01, middle + 0.006), 0.018, 0.018, 0, 0.007);
            }
          }
          ring(goods.stone, inner + 0.014, 0, 0.01);
        } else if (bed === 'rays') {
          ring(goods.leafDark, r);
          const count = 14;
          for (let k = 0; k < count; k++) {
            const [a, b] = [from + ((k + 0.08) / count) * (to - from), from + ((k + 0.92) / count) * (to - from)];
            const color = goods.blooms[wrap(k + Math.floor(mixer * 5), goods.blooms.length)];
            spot.form(k % 2 ? goods.leaf : color, (q) => {
              q.ellipse(0, 0, r - 0.012, (r - 0.012) * SLANT, 0, a, b);
              q.ellipse(0, 0, inner + 0.02, (inner + 0.02) * SLANT, 0, b, a, true);
              q.closePath();
            }, 0.008);
            const heart = (a + b) / 2;
            for (const [n, t] of [0.2, 0.5, 0.8].entries()) {
              const w = mix(inner + 0.02, r, t);
              spot.disc(k % 2 ? goods.blooms[wrap(k + 3, goods.blooms.length)] : lerpColor(color, pale, 0.55), Math.cos(heart) * w, Math.sin(heart) * w * SLANT, 0.014 + n * 0.004);
            }
          }
        } else {
          ring(goods.leafDark, r);
          const kinds = [Math.floor(mixer * 5), Math.floor(mixer * 5) + 2 + Math.floor(tint * 2)];
          const lines = share > 0.11 ? [0.74, 0.28] : [0.5];
          lines.forEach((t, line) => {
            const w = mix(inner, r, t);
            const step = 0.066;
            const count = Math.floor(((to - from) * w) / step);
            for (let k = 0; k < count; k++) {
              const a = from + ((k + (line ? 0.5 : 0)) / count) * (to - from);
              const [x, y] = [Math.cos(a) * w, Math.sin(a) * w * SLANT];
              const color = goods.blooms[wrap(kinds[(k + line) % 2], goods.blooms.length)];
              if ((k + line) % 2) {
                for (let n = 0; n < 5; n++) spot.disc(color, ...polar(0.016, (n / 5) * TAU, x, y), 0.013);
                spot.disc(lerpColor(gold, pale, 0.3), x, y, 0.009);
              } else spot.form(color, (q) => {
                q.moveTo(x - 0.022, y - 0.03);
                q.lineTo(x - 0.008, y - 0.014);
                q.lineTo(x, y - 0.034);
                q.lineTo(x + 0.008, y - 0.014);
                q.lineTo(x + 0.022, y - 0.03);
                q.quadraticCurveTo(x + 0.024, y + 0.018, x, y + 0.018);
                q.quadraticCurveTo(x - 0.024, y + 0.018, x - 0.022, y - 0.03);
              }, 0);
            }
          });
        }
        r = inner;
      });
      const gravel = goods.gravel[Math.floor(own[2] * 4)];
      ring(gravel, r, 0, 0.012);
      for (let k = 1; k * 0.055 < r; k++) spot.stroke(lerpColor(gravel, night ? pale : ink, k % 2 ? 0.1 : 0.17), 0.009, (q) => q.ellipse(0, 0, r - k * 0.055, (r - k * 0.055) * SLANT, 0, 0, TAU));
    };

    const hourTurn = Math.floor(firstHour * 7);
    for (let row = rows[0]; row <= rows[1]; row++) {
      const homes: (readonly [number, number, number, readonly number[]])[] = [];
      for (let col = cols[0]; col <= cols[1]; col++) {
        const own = rolls(placeAt(row, col), 6);
        const x = offX + (col + (wrap(row, 2) ? 0.5 : 0)) * across;
        const y = offY + row * down;
        if (Math.abs(x) < halfX + 1 && y > -halfY - 0.4 && y < halfY + 0.95) homes.push([x, y, col, own]);
      }
      for (const [x, y, col, own] of homes) pen.at(x, y, 1, (spot) => {
        drawGround(spot, row, col, own);
        const standing: (readonly [number, () => void])[] = [];
        const cast: (readonly [number, number, number, Trace, Dot, boolean])[] = [];
        // Every garden has its own time of the day
        const story = STORIES[wrap((col + row * 3) * stride + Math.floor(firstStory * 12), STORIES.length)];
        const hour = [-2.75, 1.2, -0.6, 2.0, -2.35, -0.95, 1.6][wrap(col * 3 + row * 2 + hourTurn, 7)] + (own[0] - 0.5) * 0.16;
        // People who stand in a shadow need it behind the dial
        const angle = story === shade || story === couple ? (hour > 0 ? hour - 3.6 : hour) : hour;
        const fall: Dot = [Math.cos(angle) * shadows * 1.3, Math.sin(angle) * shadows * 1.3 * SLANT];
        spot.at(0, 0.02, dialSize, (s) => {
          const scene: Spot = {
            pen: s,
            look,
            goods,
            fall,
            stand: (px, py, size, draw, trace = null, mirror = false) => {
              standing.push([py, () => s.at(px, py, size, draw, 0, mirror, 0.012 / size)]);
              if (trace) cast.push([px, py, size, trace, fall, mirror]);
            },
            person: (px, py, k, pose, { child = false, mirror = false, fall: way = fall, extra, wear: more } = {}) => {
              const people = crowdAt(row, col, k);
              const wear = wearOf(look, people, goods.gravel[0], single ? undefined : look.brights);
              const [hatRoll, tintRoll] = rolls(people, 2);
              wear.hat = hatRoll < 0.2 ? 'straw' : hatRoll < 0.32 ? 'beret' : hatRoll < 0.42 ? 'round' : 'none';
              wear.hatColor = distinct(wear.hair, [pick([gold, pale, ...look.brights], tintRoll), gold, pale, ink], 75);
              Object.assign(wear, more, { child });
              if (wear.hat === 'straw') wear.hatColor = distinct(wear.hair, [lerpColor(gold, pale, 0.25), pale, ink], 60);
              const tall = child ? 0.24 : 0.32;
              standing.push([py, () => s.at(px, py, tall, (p) => drawPerson(p, wear, pose, extra), 0, mirror, 0.045)]);
              if (way) cast.push([px, py, 1, figure(tall), way, false]);
            },
          };
          story(scene, own[3]);
          // All shadows of a garden are one shape, so they never add up
          ctx.save();
          ctx.beginPath();
          ctx.ellipse(0, -0.02 / dialSize, big / dialSize, (big / dialSize) * SLANT, 0, 0, TAU);
          ctx.clip();
          ctx.beginPath();
          for (const [px, py, size, trace, way, mirror] of cast) {
            ctx.save();
            ctx.translate(px, py);
            ctx.transform(mirror ? -1 : 1, 0, -way[0], -way[1], 0, 0);
            ctx.scale(size, size);
            trace(ctx);
            ctx.restore();
          }
          ctx.fillStyle = goods.shadow;
          ctx.fill();
          ctx.restore();
          standing.sort(([a], [b]) => a - b);
          for (const [, draw] of standing) draw();
        });
      });
    }
    ctx.restore();
  },
};
