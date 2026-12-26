import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'luteSize', label: 'Lute Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'rosettes', label: 'Rosettes', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'workshop', label: 'Workshop', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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
  band(pen: Pen, color: string) {
    pen.stroke(color, 0.24, (c) => {
      c.moveTo(-0.98, -0.36);
      c.quadraticCurveTo(0, -0.74, 0.94, -0.42);
    });
  },
  scarf(pen: Pen, color: string, front: boolean) {
    headcloth(pen, color, front);
    pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  },
  turban(pen: Pen, color: string) {
    pen.blob(color, [[-1.12, -0.36], [-1.2, -1], [-0.5, -1.55], [0.4, -1.56], [1.12, -1.04], [1.06, -0.42], [0.1, -0.62]]);
    for (const k of [0, 1, 2]) pen.curve(deep(pen.look, color, 0.35), 0.06, [[-1.05 + k * 0.26, -0.52 - k * 0.32], [-0.1 + k * 0.16, -0.74 - k * 0.3], [1 - k * 0.06, -0.66 - k * 0.3]]);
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

function headcloth(pen: Pen, color: string, front: boolean) {
  pen.form(color, (c) => {
    c.moveTo(front ? 1.02 : 0.8, -0.36);
    c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
    c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
    c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
    c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
  });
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

// ── The workshop ─────────

interface Shop {
  wall: string;
  wallDark: string;
  beam: string;
  bench: string;
  benchTop: string;
  benchDark: string;
  /** Pale wood of the tops */
  tops: readonly string[];
  /** Pairs of dark and light ribs */
  ribs: readonly (readonly [string, string])[];
  ebony: string;
  bone: string;
  hole: string;
  brass: string;
  steel: string;
  glue: string;
  shaving: string;
  cloths: readonly string[];
}

// ── Rosettes: lattices cut into thin wood, in a circle with a radius of one ─────────

type Cut = (pen: Pen, wood: string, fine: number) => void;

const hoop = (r: number, wide = 1): Cut => (pen, wood, fine) => pen.arc(wood, fine * wide, 0, 0, r, 0, TAU);
/** A star that is drawn in one line, `skip` corners at a time */
const chord = (count: number, skip: number, r: number, turn = 0): Cut => (pen, wood, fine) => pen.stroke(wood, fine, (c) => {
  for (let i = 0; i < count; i++) {
    c.moveTo(...polar(r, (i / count) * TAU + turn));
    c.lineTo(...polar(r, ((i + skip) / count) * TAU + turn));
  }
});
const beads = (count: number, at: number, r: number, turn = 0): Cut => (pen, wood, fine) => {
  for (let i = 0; i < count; i++) pen.arc(wood, fine, ...polar(at, (i / count) * TAU + turn), r, 0, TAU);
};
const petals = (count: number, from: number, to: number, wide: number, turn = 0): Cut => (pen, wood, fine) => pen.stroke(wood, fine, (c) => {
  for (let i = 0; i < count; i++) {
    const a = (i / count) * TAU + turn;
    for (const s of [-1, 1]) {
      c.moveTo(...polar(from, a));
      c.quadraticCurveTo(...polar((from + to) / 2, a + s * wide), ...polar(to, a));
    }
  }
});
const wave = (count: number, r: number, swing: number, phase = 0): Cut => (pen, wood, fine) => pen.stroke(wood, fine, (c) => {
  for (let i = 0; i <= 96; i++) c.lineTo(...polar(r + Math.sin((i / 96) * TAU * count + phase) * swing, (i / 96) * TAU));
  c.closePath();
});
const whirl = (count: number, from: number, to: number, bend: number): Cut => (pen, wood, fine) => pen.stroke(wood, fine, (c) => {
  for (let i = 0; i < count; i++) {
    const a = (i / count) * TAU;
    c.moveTo(...polar(from, a));
    c.quadraticCurveTo(...polar((from + to) / 2, a + bend * 0.2), ...polar(to, a + bend));
  }
});
const kites = (count: number, from: number, to: number, wide: number, turn = 0): Cut => (pen, wood) => {
  for (let i = 0; i < count; i++) {
    const a = (i / count) * TAU + turn;
    pen.facet(wood, polar(from, a), polar((from + to) * 0.55, a - wide), polar(to, a), polar((from + to) * 0.55, a + wide));
  }
};
const spokes = (count: number, from: number, to: number, turn = 0): Cut => (pen, wood, fine) => pen.stroke(wood, fine, (c) => {
  for (let i = 0; i < count; i++) {
    c.moveTo(...polar(from, (i / count) * TAU + turn));
    c.lineTo(...polar(to, (i / count) * TAU + turn));
  }
});

/** The first cuts carry the design, the later ones make it finer. */
const ROSETTES: readonly (readonly Cut[])[] = [
  [chord(12, 5, 0.94), hoop(0.27, 1.6), kites(12, 0.62, 0.88, 0.09, Math.PI / 12), hoop(0.62), beads(12, 0.78, 0.07)],
  [petals(8, 0.14, 0.92, 0.42), petals(8, 0.3, 0.92, 0.36, Math.PI / 8), hoop(0.5), beads(8, 0.72, 0.09, Math.PI / 8), hoop(0.16, 2)],
  [chord(8, 3, 0.94), chord(8, 2, 0.94), beads(8, 0.52, 0.12, Math.PI / 8), hoop(0.3), kites(8, 0.04, 0.28, 0.4)],
  [whirl(14, 0.16, 0.94, 1.3), whirl(14, 0.16, 0.94, -1.3), hoop(0.18, 2), hoop(0.56), beads(7, 0.36, 0.07)],
  [wave(10, 0.68, 0.24), wave(10, 0.68, 0.24, Math.PI), hoop(0.36, 1.6), kites(10, 0.06, 0.34, 0.3), beads(10, 0.68, 0.1, Math.PI / 20)],
  [beads(7, 0.52, 0.42), hoop(0.52), beads(7, 0.52, 0.2), beads(14, 0.86, 0.07), hoop(0.12, 2.4)],
  [chord(10, 3, 0.94, 0.3), chord(10, 4, 0.94, 0.3), hoop(0.3, 1.5), kites(10, 0.05, 0.28, 0.3), beads(10, 0.84, 0.06, 0.3 + Math.PI / 10)],
  [petals(16, 0.44, 0.92, 0.2), petals(8, 0.06, 0.46, 0.4), hoop(0.45, 1.6), wave(16, 0.72, 0.08), beads(16, 0.9, 0.05, Math.PI / 16)],
  [chord(9, 4, 0.94), hoop(0.42), beads(9, 0.62, 0.14, Math.PI / 9), spokes(9, 0.1, 0.42), hoop(0.8)],
  [wave(8, 0.6, 0.34), wave(8, 0.42, 0.2, Math.PI), spokes(16, 0.2, 0.94), hoop(0.2, 2), kites(8, 0.02, 0.18, 0.5)],
  [chord(16, 7, 0.94), hoop(0.55, 1.4), chord(16, 5, 0.55), hoop(0.2, 1.6), kites(8, 0.02, 0.18, 0.5)],
  [whirl(10, 0.1, 0.92, 1), petals(10, 0.42, 0.94, 0.3, 0.3), hoop(0.42), beads(10, 0.7, 0.08, 0.6), hoop(0.12, 2)],
];

/** The apprentice had another idea. */
const FISH = 99;

function drawRosette(pen: Pen, { hole, ebony, bone }: Shop, design: number, wood: string, detail: number) {
  pen.ball(ebony, 0, 0, 1.24, 1.24, 0, 0.05);
  for (let i = 0; i < 24; i++) if (i % 2) pen.form(bone, (c) => {
    c.arc(0, 0, 1.2, (i / 24) * TAU, ((i + 1) / 24) * TAU);
    c.arc(0, 0, 1.06, ((i + 1) / 24) * TAU, (i / 24) * TAU, true);
    c.closePath();
  }, 0);
  pen.disc(hole, 0, 0, 1);
  const fine = Math.max(0.055, 1.1 / pen.pixel);
  if (design === FISH) {
    pen.blob(wood, [[-0.72, 0.02], [-0.3, -0.42], [0.2, -0.36], [0.5, 0], [0.2, 0.36], [-0.3, 0.42]], 0);
    pen.poly(wood, [[0.4, 0], [0.84, -0.4], [0.74, 0], [0.84, 0.4]], 0);
    pen.disc(hole, -0.42, -0.08, 0.09);
    for (const x of [-0.12, 0.08, 0.28]) pen.arc(hole, 0.05, x - 0.14, 0, 0.24, -0.9, 0.9);
    for (const [x, y] of [[-0.6, -0.5], [-0.74, -0.32]]) pen.arc(wood, fine, x, y, 0.08, 0, TAU);
    wave(18, 0.94, 0.05)(pen, wood, fine);
    return;
  }
  const cuts = ROSETTES[wrap(design, ROSETTES.length)];
  const shown = pen.pixel < 14 ? 2 : Math.max(2, Math.round(detail * cuts.length));
  for (const cut of cuts.slice(0, shown)) cut(pen, wood, fine);
  hoop(0.97, 1.4)(pen, wood, fine);
}

// ── Lutes. The body is one unit long and hangs below the origin, the neck stands above it. ─────────

const pear = (c: Ctx) => {
  c.moveTo(-0.07, -0.02);
  c.bezierCurveTo(-0.14, 0.2, -0.42, 0.32, -0.42, 0.6);
  c.bezierCurveTo(-0.42, 0.86, -0.22, 1, 0, 1);
  c.bezierCurveTo(0.22, 1, 0.42, 0.86, 0.42, 0.6);
  c.bezierCurveTo(0.42, 0.32, 0.14, 0.2, 0.07, -0.02);
  c.closePath();
};

function neckOf(pen: Pen, { ebony, bone, brass }: Shop, wood: string, back = false) {
  // The peg box is bent far back, so it looks short from the front
  pen.poly(deep(pen.look, wood, 0.3), [[-0.05, -0.3], [0.05, -0.3], [0.075, -0.48], [-0.075, -0.48]]);
  for (const s of [-1, 1]) for (const y of [-0.33, -0.385, -0.44]) {
    pen.line(ebony, 0.02, [s * 0.05, y], [s * 0.115, y]);
    pen.ball(brass, s * 0.125, y, 0.024, 0.018, 0, 0.014);
  }
  pen.box(back ? wood : ebony, -0.055, -0.3, 0.11, 0.32, 0.01);
  if (!back) pen.box(bone, -0.06, -0.305, 0.12, 0.022, 0.006, 0.01);
}

interface Lute {
  design: number;
  top: string;
  ribs: readonly [string, string];
  /** Width of the rosette and how finely it is cut */
  detail: number;
}

const HOLE: Dot = [0, 0.4];

function luteFront(pen: Pen, shop: Shop, { design, top, ribs, detail }: Lute, strings = true) {
  const { look } = pen;
  neckOf(pen, shop, ribs[0]);
  pen.form(top, pear, 0.034);
  pen.clip(pear, () => {
    for (const x of [-0.3, -0.2, -0.1, 0.1, 0.2, 0.3]) pen.line(withAlpha(deep(look, top, 0.4), 0.35), 0.007, [x, 0], [x * 1.05, 1]);
    pen.stroke(ribs[0], 0.066, pear);
    pen.stroke(shop.bone, 0.022, pear);
    // A drop of dark wood against scratches
    pen.blob(shop.ebony, [[0, 0.64], [0.055, 0.75], [0, 0.82], [-0.055, 0.75]], 0);
  });
  const r = mix(0.16, 0.225, detail);
  pen.at(HOLE[0], HOLE[1], r, (p) => drawRosette(p, shop, design, light(look, top, 0.25), detail), 0, false, 0.05);
  pen.box(shop.ebony, -0.055, -0.03, 0.11, 0.17, [0, 0, 0.05, 0.05], 0.01);
  pen.box(ribs[0], -0.13, 0.855, 0.26, 0.04, 0.012, 0.014);
  if (strings) for (let i = 0; i < 5; i++) pen.line(shop.bone, 0.008, [-0.036 + i * 0.018, -0.29], [-0.072 + i * 0.036, 0.86]);
}

function luteBack(pen: Pen, shop: Shop, { ribs }: Lute) {
  const { look } = pen;
  neckOf(pen, shop, ribs[0], true);
  pen.form(ribs[0], pear, 0.034);
  pen.clip(pear, () => {
    const count = 11;
    for (let i = 0; i < count; i++) {
      const [a, b] = [(i / count) * 2 - 1, ((i + 1) / count) * 2 - 1];
      const edge = (t: number): [Dot, Dot, Dot] => [[t * 0.07, -0.03], [Math.sin((t * Math.PI) / 2) * 0.47, 0.5], [t * 0.05, 1.01]];
      const [p, q] = [edge(a), edge(b)];
      pen.form(i % 2 ? ribs[1] : ribs[0], (c) => {
        c.moveTo(...p[0]);
        c.bezierCurveTo(p[1][0] * 0.4, 0.2, p[1][0] * 1.36, 0.9, ...p[2]);
        c.lineTo(...q[2]);
        c.bezierCurveTo(q[1][0] * 1.36, 0.9, q[1][0] * 0.4, 0.2, ...q[0]);
        c.closePath();
      }, 0.009);
    }
    pen.disc(ribs[0], 0, 1.0, 0.16, 0.09);
    pen.curve(withAlpha(look.pale, 0.5), 0.03, [[-0.2, 0.42], [-0.27, 0.6], [-0.22, 0.76]]);
  });
  pen.poly(ribs[0], [[-0.06, -0.04], [0.06, -0.04], [0, 0.1]], 0.012);
}

function luteSide(pen: Pen, shop: Shop, { top, ribs }: Lute) {
  const { look } = pen;
  // The peg box points straight back
  pen.poly(deep(look, ribs[0], 0.3), [[-0.04, -0.27], [0.02, -0.3], [0.3, -0.22], [0.28, -0.15]]);
  for (const x of [0.08, 0.15, 0.22]) {
    pen.line(shop.ebony, 0.02, [x, -0.24], [x - 0.02, -0.35]);
    pen.ball(shop.brass, x - 0.02, -0.36, 0.018, 0.024, 0, 0.012);
  }
  pen.poly(ribs[0], [[-0.05, -0.3], [0.025, -0.28], [0.04, 0.04], [-0.05, 0.04]]);
  const shell = (c: Ctx) => {
    c.moveTo(-0.05, -0.02);
    c.bezierCurveTo(0.12, 0.1, 0.38, 0.32, 0.36, 0.62);
    c.bezierCurveTo(0.34, 0.88, 0.14, 0.99, -0.05, 1);
    c.closePath();
  };
  pen.form(ribs[0], shell, 0.034);
  pen.clip(shell, () => {
    for (let i = 0; i < 7; i++) if (i % 2) pen.form(ribs[1], (c) => {
      for (const k of [i / 7, (i + 1) / 7]) {
        c.moveTo(-0.05, 0);
        c.bezierCurveTo(-0.05 + 0.17 * k, 0.1, -0.05 + 0.43 * k, 0.32, -0.05 + 0.41 * k, 0.62);
        c.bezierCurveTo(-0.05 + 0.39 * k, 0.88, -0.05 + 0.19 * k, 0.99, -0.05, 1);
      }
    }, 0.008);
    for (let i = 0; i <= 7; i++) pen.stroke(deep(look, ribs[0], 0.4), 0.008, (c) => {
      const k = i / 7;
      c.moveTo(-0.05, 0);
      c.bezierCurveTo(-0.05 + 0.17 * k, 0.1, -0.05 + 0.43 * k, 0.32, -0.05 + 0.41 * k, 0.62);
      c.bezierCurveTo(-0.05 + 0.39 * k, 0.88, -0.05 + 0.19 * k, 0.99, -0.05, 1);
    });
  });
  pen.box(top, -0.085, -0.02, 0.04, 1.03, 0.012, 0.014);
  pen.line(shop.bone, 0.01, [-0.1, -0.29], [-0.11, 0.84]);
  pen.box(ribs[0], -0.12, 0.82, 0.05, 0.05, 0.01, 0.012);
}

// ── Tools ─────────

function curlShaving(pen: Pen, color: string, x: number, y: number, size: number, turn: number) {
  pen.at(x, y, size, (p) => {
    const line = (c: Ctx) => {
      for (let i = 0; i <= 26; i++) {
        const t = i / 26;
        c.lineTo(...polar(0.12 + t * 0.42, t * TAU * 1.7));
      }
      c.quadraticCurveTo(0.5, 0.9, 1.1, 0.7);
    };
    p.stroke(deep(p.look, color, 0.5), 0.3, line);
    p.stroke(color, 0.19, line);
  }, turn);
}

function gluePot(pen: Pen, { steel, glue, brass, ebony, bone }: Shop) {
  for (const x of [-0.05, 0.05]) pen.curve(withAlpha(bone, 0.75), 0.026, [[x, -0.4], [x + 0.04, -0.48], [x - 0.03, -0.57], [x + 0.03, -0.66]]);
  pen.limb(ebony, [[0.08, -0.3], [0.2, -0.56]], [0.018, 0.016]);
  pen.ball(bone, 0.21, -0.59, 0.03, 0.05, 0.4);
  pen.box(steel, -0.16, -0.28, 0.32, 0.28, [0.03, 0.03, 0.09, 0.09]);
  pen.ball(glue, 0, -0.28, 0.17, 0.05);
  pen.blob(glue, [[-0.14, -0.27], [-0.06, -0.25], [-0.07, -0.12], [-0.1, -0.08], [-0.13, -0.13]], 0.012);
  pen.box(brass, -0.165, -0.16, 0.33, 0.034, 0, 0.012);
}

const TOOLS: readonly ((pen: Pen, shop: Shop) => void)[] = [
  // A saw with a frame
  (pen, { bench, steel }) => {
    pen.limb(bench, [[-0.16, -0.16], [-0.16, 0.18]], [0.024, 0.024]);
    pen.limb(bench, [[0.16, -0.16], [0.16, 0.18]], [0.024, 0.024]);
    pen.limb(bench, [[-0.16, 0], [0.16, 0]], [0.018, 0.018]);
    pen.box(steel, -0.17, 0.14, 0.34, 0.034, 0);
    pen.line(steel, 0.012, [-0.16, -0.14], [0.16, -0.14]);
  },
  // A plane
  (pen, { benchTop, ebony, steel }) => {
    pen.poly(steel, [[-0.02, -0.14], [0.03, -0.16], [0.08, 0.02], [0.03, 0.02]]);
    pen.box(benchTop, -0.2, -0.05, 0.4, 0.11, 0.02);
    pen.limb(ebony, [[-0.13, -0.04], [-0.15, -0.14], [-0.1, -0.16]], [0.03, 0.026, 0.02]);
    pen.ball(ebony, 0.14, -0.08, 0.032);
  },
  // Compasses
  (pen, { brass, steel }) => {
    pen.limb(brass, [[0, -0.18], [-0.12, 0.18]], [0.022, 0.01]);
    pen.limb(steel, [[0, -0.18], [0.12, 0.18]], [0.022, 0.01]);
    pen.ball(brass, 0, -0.19, 0.036);
    pen.arc(steel, 0.013, 0, -0.18, 0.2, 1.2, 1.95);
  },
  // Three knives
  (pen, { steel, cloths, ebony }) => {
    for (const [i, x] of [-0.12, 0, 0.12].entries()) {
      pen.poly(steel, [[x - 0.026, 0.02], [x + 0.026, 0.02], [x + (i - 1) * 0.02, 0.18]]);
      pen.limb(i === 1 ? ebony : cloths[i % cloths.length], [[x, 0], [x, -0.17]], [0.026, 0.034]);
    }
  },
  // A clamp
  (pen, { steel, brass }) => {
    pen.stroke(deep(pen.look, steel, 0.6), 0.075, (c) => c.arc(0, 0, 0.13, 0.5, TAU - 0.5));
    pen.stroke(steel, 0.05, (c) => c.arc(0, 0, 0.13, 0.5, TAU - 0.5));
    pen.limb(brass, [[0.11, 0.02], [0.11, 0.24]], [0.018, 0.018]);
    pen.line(brass, 0.022, [0.05, 0.24], [0.17, 0.24]);
  },
];

// ── The people at the bench ─────────

interface Place {
  pen: Pen;
  look: Look;
  shop: Shop;
  workshop: number;
  lute: (k: number) => Lute;
  /** Stands behind the bench */
  person: (x: number, k: number, pose: Pose, more?: { child?: boolean; mirror?: boolean; extra?: Extras; wear?: Partial<Wear> }) => Wear;
  roll: number;
}

/** The top of the bench; the floor is at y = 0 */
const BENCH = -0.35;
const TALL = 0.8;

const FEET: readonly [Dot, Dot] = [[-0.07, 0], [0.07, 0]];
const up = (hands: readonly [Dot, Dot], mood: Mood, more: Partial<Pose> = {}): Pose => ({ hip: [0, -0.46], neck: [0, -0.78], hands, feet: FEET, face: 0, mood, over: true, ...more });

/** A lute held across the body, its neck up to the left */
const held = (place: Place, k: number, size = 0.56): Extras => ({
  chest: (p) => p.at(-0.03, 0.09, size, (l) => l.at(0, 0, 1, (q) => luteFront(q, place.shop, place.lute(k)), -1.12), 0, false, 0.034),
});

const apron = (color: string, look: Look): Extras['chest'] => (p) => {
  p.form(color, (c) => c.roundRect(-0.062, 0.1, 0.124, 0.34, 0.02), 0.012);
  for (const s of [-1, 1]) p.line(color, 0.014, [s * 0.052, 0.11], [s * 0.05, 0.0]);
  p.line(deep(look, color, 0.3), 0.008, [-0.03, 0.22], [0.03, 0.22]);
};

const tears = (h: Pen, color: string) => {
  for (const s of [-1, 1]) for (const [x, y, r] of [[0.66, 0.24, 0.1], [0.95, 0.42, 0.12], [1.2, 0.8, 0.14]]) h.at(s * x, y, r, (d) => d.blob(color, [[0, -1.5], [0.8, 0.1], [0, 0.95], [-0.8, 0.1]]), -s * 0.5, false, 0.22);
};

const GROUPS: readonly ((place: Place) => void)[] = [
  // The master cuts a rose, and the shavings curl
  (place) => {
    const { pen, look, shop, person, lute, workshop } = place;
    const { skin } = person(-0.3, 0, up([[-0.03, -0.6], [0.27, -0.66]], 'smile', { nod: 0.1 }), { wear: { style: 6, hat: 'round', cloth: 1 }, extra: { chest: apron(shop.shaving, look) } });
    pen.at(-0.06, BENCH + 0.02, 0.62, (p) => {
      p.box(shop.benchDark, -0.34, -0.06, 0.68, 0.08, 0.01);
      p.at(0.36, -0.42, 0.92, (l) => luteFront(l, shop, lute(0), false), Math.PI / 2 + 0.12);
    });
    pen.at(-0.02, BENCH - 0.35, 1, (p) => {
      p.limb(shop.steel, [[-0.03, 0.05], [0.0, 0.0]], [0.007, 0.013], 0.008);
      p.limb(shop.cloths[0], [[0, 0], [0.035, -0.09]], [0.016, 0.02], 0.01);
      p.at(0.025, -0.05, 0.03, (h) => drawFist(h, skin), 0.6, false, 0.3);
    });
    for (let i = 0; i < 2 + workshop * 4; i++) curlShaving(pen, shop.shaving, -0.24 + i * 0.12, BENCH - 0.02 - (i % 2) * 0.03, 0.05 + (i % 3) * 0.012, i * 1.7);
    person(0.5, 1, up([[-0.1, -0.56], [0.2, -1.0]], 'laugh', { arms: [1, 1] }), {
      child: true,
      extra: {
        // Two of them make fine curls for the hair
        head: (h) => {
          curlShaving(h, shop.shaving, -0.9, -0.3, 0.62, 0.8);
          curlShaving(h, shop.shaving, 0.9, -0.3, 0.62, -0.4);
        },
        held: [null, (p) => curlShaving(p, shop.shaving, 0, -0.07, 0.07, 0.4)],
      },
    });
  },
  // It sounds like home
  (place) => {
    const { pen, look, shop, person } = place;
    person(-0.32, 2, up([[-0.22, -0.78], [0.1, -0.5]], 'shut', { nod: -0.12, arms: [1, -1] }), { extra: held(place, 1) });
    for (const [x, y, r] of [[-0.05, -1.0, 0.03], [0.06, -1.08, 0.036], [0.17, -0.98, 0.03]]) {
      pen.line(look.ink, 0.013, [x + r * 0.8, y], [x + r * 0.8, y - 0.11], [x + r * 0.8 + 0.05, y - 0.08]);
      pen.ball(shop.brass, x, y, r, r * 0.75, -0.4, 0.01);
    }
    person(0.42, 3, up([[-0.1, -0.82], [0.12, -0.6]], 'shut', { nod: -0.1, arms: [-1, -1] }), {
      wear: { style: 0, hat: 'none' },
      extra: {
        head: (h) => tears(h, near(look, 205, 0.62)),
        held: [(p) => p.blob(look.pale, [[-0.06, -0.05], [0.04, -0.07], [0.08, 0.02], [0.03, 0.09], [-0.06, 0.06]], 0.012), null],
      },
    });
  },
  // The apprentice shows a new rose
  (place) => {
    const { pen, shop, person, lute } = place;
    person(-0.48, 4, up([[-0.12, -0.86], [0.12, -0.86]], 'open', { arms: [-1, 1] }), { wear: { style: 6, hat: 'turban' } });
    const { skin } = person(-0.12, 5, up([[-0.16, -0.56], [0.2, -0.56]], 'laugh'), { child: true });
    pen.at(0.14, BENCH - 0.5, 0.51, (l) => luteFront(l, shop, { ...lute(2), design: FISH, detail: 1 }), 0.06, false, 0.026);
    pen.at(0.0, BENCH - 0.13, 0.027, (h) => drawFist(h, skin), 0.2, false, 0.3);
    person(0.52, 6, up([[-0.12, -0.6], [0.07, -0.8]], 'laugh', { nod: -0.12, arms: [1, 1] }), {});
  },
  // The cat plucks a string
  (place) => {
    const { pen, look, shop, person, lute, roll } = place;
    person(-0.42, 7, up([[-0.075, -0.71], [0.075, -0.71]], 'shut', { hip: [0, -0.42], neck: [0, -0.72], arms: [-1, 1] }), {});
    const fur = [shop.shaving, look.ink, lerpColor(shop.brass, look.pale, 0.2)][Math.floor(roll * 3)];
    pen.at(0.33, BENCH + 0.01, 1, (p) => {
      p.at(-0.42, -0.235, 0.56, (l) => luteSide(l, shop, lute(3)), -Math.PI / 2 - 0.02, true);
      p.at(0.16, 0.0, 0.34, (c) => drawCat(c, distinct(shop.wall, [fur, look.ink, look.pale], 90), distinct(fur, [lerpColor(fur, look.ink, 0.45), lerpColor(fur, look.pale, 0.4)], 40), 'sit'));
      p.limb(distinct(shop.wall, [fur, look.ink, look.pale], 90), [[0.13, -0.2], [0.05, -0.29], [-0.03, -0.31]], [0.026, 0.021, 0.019], 0.012);
    });
    for (const k of [0, 1, 2]) pen.curve(shop.cloths[k % shop.cloths.length], 0.013, [[0.2 - k * 0.055, BENCH - 0.36 - k * 0.03], [0.22 - k * 0.055, BENCH - 0.42 - k * 0.03], [0.27 - k * 0.055, BENCH - 0.45 - k * 0.04]]);
  },
  // Ribs over the mould, and a pot of glue
  (place) => {
    const { pen, look, shop, person, lute } = place;
    const { skin } = person(-0.36, 8, up([[-0.02, -0.72], [0.26, -0.66]], 'smile', { nod: 0.08 }), { wear: { style: 2, hat: 'none' }, extra: { chest: apron(shop.cloths[1 % shop.cloths.length], look) } });
    pen.at(0.05, BENCH + 0.02, 0.6, (p) => {
      p.box(shop.benchDark, -0.3, -0.09, 0.6, 0.11, 0.01);
      p.at(0.44, -0.42, 0.9, (l) => luteBack(l, shop, lute(4)), Math.PI / 2 + 0.06);
    });
    pen.at(-0.05, BENCH - 0.23, 0.03, (h) => drawFist(h, skin), 0.5, false, 0.3);
    pen.at(0.54, BENCH + 0.02, 0.72, (p) => gluePot(p, shop));
  },
  // A circle, and then the rest follows
  (place) => {
    const { pen, look, shop, person, lute, workshop } = place;
    pen.at(-0.14, BENCH + 0.01, 1, (p) => {
      p.poly(look.pale, [[-0.27, -0.5], [0.24, -0.52], [0.28, 0], [-0.3, 0]]);
      const plan: Shop = { ...shop, hole: look.pale, ebony: look.pale, bone: look.pale };
      p.at(-0.01, -0.26, 0.2, (r) => {
        const line = distinct(look.pale, [shop.cloths[0], look.ink], 90);
        ROSETTES[wrap(lute(5).design, ROSETTES.length)].slice(0, Math.max(2, Math.round(workshop * 5))).forEach((cut) => cut(r, line, 0.045));
        hoop(1, 1.2)(r, line, 0.045);
        spokes(8, 1.02, 1.14)(r, plan.hole === look.pale ? look.ink : line, 0.03);
      });
    });
    person(0.36, 9, up([[-0.22, -0.72], [0.12, -0.56]], 'smile', { nod: -0.1 }), {
      extra: { held: [(p) => p.at(-0.03, 0.08, 0.62, (q) => TOOLS[2](q, shop), 0.3), null] },
    });
    person(-0.56, 10, up([[-0.1, -0.52], [0.1, -0.6]], 'open'), { child: true });
  },
];

// scheme-mode: semantic — wood, wall and bone are mixed from the palette, foregrounds dress the people
export const luteRosetteWorkshop: PatternGenerator = {
  name: 'lute-rosette-workshop',
  displayName: 'Lute Rosette Workshop',
  description:
    'Round lutes hang from the ceiling like pears, each with its own rosette as fine as lace, and light falls through them on the wall. The master cuts, a cat plucks a string, a customer cries because it sounds like home, and the apprentice has cut a fish.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const luteSize = getParam(options, paramDefs, 'luteSize');
    const rosettes = getParam(options, paramDefs, 'rosettes');
    const workshop = getParam(options, paramDefs, 'workshop');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.43, 96);
    const [slideX, slideY, firstGroup, firstDesign, firstWood, groupStep, firstHue] = rolls(forkRand(rand), 7);
    const lutesAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const wallAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const tone = (level: number) => toned(look, look.brights[0], level);
    const oak = (level: number, hue = 30) => (single ? tone(level) : toned(look, lerpColor(near(look, hue, level), near(look, 16, level), 0.3), level));
    const cloths = single ? [0.3, 0.56, 0.8].map(tone) : look.brights.map((color) => toned(look, color, night ? 0.6 : 0.46));
    const shop: Shop = {
      wall: bg,
      wallDark: bg,
      beam: oak(night ? 0.3 : 0.24, 18),
      bench: oak(night ? 0.42 : 0.4),
      benchTop: oak(night ? 0.56 : 0.6),
      benchDark: oak(night ? 0.26 : 0.26, 18),
      tops: [lerpColor(oak(0.8, 42), pale, 0.3), lerpColor(oak(0.7, 34), pale, 0.16), lerpColor(oak(0.86, 40), pale, 0.5)],
      ribs: [[oak(0.3, 12), oak(0.7)], [oak(0.42, 22), oak(0.86, 40)], [oak(0.22, 8), oak(0.52, 30)], [oak(0.54, 34), oak(0.24, 12)]],
      ebony: lerpColor(ink, oak(0.3), 0.14),
      bone: lerpColor(pale, oak(0.86, 42), 0.16),
      hole: lerpColor(ink, oak(0.2, 12), 0.26),
      brass: single ? tone(0.74) : near(look, 46, 0.72),
      steel: lerpColor(ink, pale, 0.62),
      glue: single ? tone(0.66) : lerpColor(near(look, 34, 0.66), pale, 0.12),
      shaving: lerpColor(pale, oak(0.8, 42), 0.36),
      cloths,
    };

    const [groupWide, storey] = [1.42, 1.78];
    const [offX, offY] = [(slideX - 0.5) * groupWide, 0.92 + (slideY - 0.5) * 0.3];
    const stride = pick([1, 5], groupStep);

    for (let row = Math.floor((-halfY - offY) / storey); row <= Math.ceil((halfY - offY) / storey) + 1; row++) {
      const floor = offY + row * storey;
      const top = floor - storey + 0.14;
      if (top > halfY + 0.1 || floor < -halfY - 0.3) continue;
      const shift = offX + wrap(row, 2) * groupWide * 0.5;
      const hue = single ? look.brights[0] : look.brights[wrap(row + Math.floor(firstHue * 7), look.brights.length)];
      const wall = night ? toned(look, lerpColor(bg, hue, 0.4), 0.17) : lerpColor(lerpColor(bg, pale, 0.3), toned(look, hue, 0.7), single ? 0.18 : 0.36);
      const glow = night ? lerpColor(wall, pale, 0.14) : lerpColor(wall, pale, 0.5);
      const here: Shop = { ...shop, wall, wallDark: lerpColor(wall, ink, night ? 0.3 : 0.12) };
      const wide = halfX * 2 + 0.4;
      pen.flat(wall, -halfX - 0.2, top, wide, storey);

      // Light falls through the roses on the wall
      const pitch = groupWide / 3;
      const first = Math.floor((-halfX - shift) / pitch) - 1;
      const last = Math.ceil((halfX - shift) / pitch) + 1;
      for (let i = first; i <= last; i++) {
        if (wrap(i, 2)) continue;
        const [lift, big] = rolls(wallAt(row, i), 2);
        pen.at(shift + (i + 0.5) * pitch, top + 0.62 + lift * 0.16, 0.36 + big * 0.1, (p) => {
          p.disc(glow, 0, 0, 1.04);
          const cuts = ROSETTES[wrap(i * 5 + row * 3 + Math.floor(firstDesign * 12), ROSETTES.length)];
          for (const cut of cuts.slice(0, Math.max(2, Math.round(rosettes * 4)))) cut(p, wall, 0.06);
        });
      }
      // Tools on nails
      for (let i = first; i <= last; i++) {
        const [there, which, lean, lift] = rolls(wallAt(row, i, 1), 4);
        if (there > workshop * 1.02) continue;
        const [x, y] = [shift + i * pitch + 0.02, top + 0.84 + lift * 0.09];
        pen.disc(ink, x, y - 0.16, 0.012);
        pen.at(x, y, 0.86, (p) => TOOLS[Math.floor(which * TOOLS.length)](p, here), (lean - 0.5) * 0.4, false, 0.014);
      }

      // The beam, and what hangs from it
      const hanging: (() => void)[] = [];
      for (let i = first; i <= last; i++) {
        const [length, swing, view, size, wood] = rolls(lutesAt(row, i), 5);
        const x = shift + i * pitch + (view - 0.5) * 0.06 + 0.13;
        const scale = (0.52 + size * 0.08) * luteSize;
        const serial = i + row * 5;
        const instrument: Lute = {
          design: serial + Math.floor(firstDesign * 12),
          top: here.tops[wrap(i + Math.floor(wood * 2), here.tops.length)],
          ribs: here.ribs[wrap(i * 3 + row + Math.floor(firstWood * 4), here.ribs.length)],
          detail: rosettes,
        };
        const drop = top + 0.02 + (wrap(i, 2) ? 0.1 : 0) + length * 0.05;
        pen.disc(withAlpha(ink, night ? 0.3 : 0.16), x + 0.07, drop + 0.02 + scale * 1.05, scale * 0.43, scale * 0.42);
        pen.line(ink, 0.012, [x, top], [x, drop + 0.03]);
        hanging.push(() => pen.at(x, drop + scale * 0.48, scale, (p) => {
          const kind = wrap(serial, 4);
          if (kind === 1) luteBack(p, here, instrument);
          else if (kind === 3 && view < 0.62) luteSide(p, here, instrument);
          else luteFront(p, here, instrument);
        }, (swing - 0.5) * 0.12, view < 0.3, 0.026));
      }
      pen.box(shop.beam, -halfX - 0.2, top - 0.02, wide, 0.11);
      for (let i = Math.floor((-halfX - shift) / 0.22) - 1; i * 0.22 + shift < halfX + 0.2; i++) {
        pen.facet(shop.brass, [shift + i * 0.22, top + 0.004], [shift + i * 0.22 + 0.05, top + 0.034], [shift + i * 0.22, top + 0.064], [shift + i * 0.22 - 0.05, top + 0.034]);
        pen.disc(shop.bone, shift + (i + 0.5) * 0.22, top + 0.034, 0.012);
      }

      for (const draw of hanging) draw();

      // The people, then the bench before them
      const groups = [Math.floor((-halfX - shift) / groupWide - 0.6), Math.ceil((halfX - shift) / groupWide + 0.6)];
      const each = (draw: (x: number, col: number) => void) => {
        for (let col = groups[0]; col <= groups[1]; col++) draw(shift + col * groupWide, col);
      };
      pen.box(shop.bench, -halfX - 0.2, floor + BENCH, wide, -BENCH + 0.02);
      each((x, col) => pen.at(x, floor, 1, (spot) => {
        const own = lutesAt(row, col, 9);
        const [roll, wood] = rolls(own, 2);
        const place: Place = {
          pen: spot,
          look,
          shop: here,
          workshop,
          roll,
          lute: (k) => ({ design: col * 7 + row * 3 + k + Math.floor(firstDesign * 12), top: here.tops[wrap(k + col, here.tops.length)], ribs: here.ribs[wrap(k + Math.floor(wood * 4), here.ribs.length)], detail: Math.max(0.5, rosettes) }),
          person: (px, k, pose, { child = false, mirror = false, extra, wear: more } = {}) => {
            const rand2 = crowdAt(row, col, k);
            const wear = wearOf(look, rand2, wall, cloths);
            const [hatRoll] = rolls(rand2, 1);
            wear.hat = hatRoll < 0.2 ? 'round' : hatRoll < 0.34 ? 'scarf' : hatRoll < 0.46 ? 'band' : hatRoll < 0.56 ? 'bow' : hatRoll < 0.66 ? 'beret' : 'none';
            wear.sleeve = 0.95;
            Object.assign(wear, more, { child });
            const tall = TALL * (child ? 0.82 : 1);
            // Behind the bench: what lies below its top is not drawn
            spot.ctx.save();
            spot.ctx.beginPath();
            spot.ctx.rect(px - 0.8, -2, 1.6, 2 + BENCH + 0.004);
            spot.ctx.clip();
            spot.at(px, child ? -0.06 : 0.0, tall, (p) => drawPerson(p, wear, pose, extra), 0, mirror, 0.018);
            spot.ctx.restore();
            return wear;
          },
        };
        GROUPS[wrap(col * stride + row * 3 + Math.floor(firstGroup * GROUPS.length), GROUPS.length)](place);
      }));
      // The front of the bench with its drawers
      pen.box(shop.benchTop, -halfX - 0.2, floor + BENCH - 0.012, wide, 0.05);
      const panel = groupWide / 4;
      for (let i = Math.floor((-halfX - shift) / panel) - 1; i * panel + shift < halfX + panel; i++) {
        const x = shift + i * panel;
        pen.box(lerpColor(shop.bench, shop.benchDark, 0.35), x + 0.025, floor + BENCH + 0.075, panel - 0.05, -BENCH - 0.1, 0.012);
        pen.at(x + panel / 2, floor + BENCH / 2 + 0.03, 0.115, (p) => {
          p.disc(shop.benchDark, 0, 0, 1.08);
          for (const cut of ROSETTES[wrap(i + row * 5, ROSETTES.length)].slice(0, 2)) cut(p, shop.benchTop, 0.1);
        });
      }
      pen.box(shop.benchDark, -halfX - 0.2, floor - 0.005, wide, 0.15);
      pen.flat(lerpColor(shop.benchDark, shop.bench, 0.5), -halfX - 0.2, floor + 0.01, wide, 0.05);
      // What has fallen on the floor
      for (let i = Math.floor((-halfX - shift) / 0.2) - 1; i * 0.2 + shift < halfX + 0.2; i++) {
        const [there, dx, size, turn] = rolls(wallAt(row, i, 2), 4);
        if (there < workshop * 0.9) curlShaving(pen, shop.shaving, shift + (i + dx) * 0.2, floor + 0.05, 0.036 + size * 0.03, turn * TAU);
      }
      each((x, col) => {
        const [what, dx, coat] = rolls(wallAt(row, col, 3), 3);
        if (what > workshop) return;
        const at = x + groupWide / 2 + (dx - 0.5) * 0.3;
        if (what < 0.4) {
          const fur = distinct(shop.bench, [[shop.shaving, ink, lerpColor(shop.brass, pale, 0.2)][Math.floor(coat * 3)], ink, pale], 90);
          pen.at(at, floor + 0.05, 0.36, (p) => drawCat(p, fur, distinct(fur, [lerpColor(fur, ink, 0.45), lerpColor(fur, pale, 0.4)], 40), coat < 0.5 ? 'sleep' : 'walk'), 0, dx < 0.5, 0.036);
        } else pen.at(at, floor + 0.05, 0.62, (p) => gluePot(p, here));
      });
    }
    ctx.restore();
  },
};
