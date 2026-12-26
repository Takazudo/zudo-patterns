import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wreathSize', label: 'Wreath Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'styling', label: 'Styling (plain to fancy)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.5, max: 1, step: 0.05, defaultValue: 0.95 },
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

// ── Small things, about one unit large ─────────

const starPath = (points: number, outer: number, inner: number, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) c.lineTo(...polar(i % 2 ? inner : outer, turn + (i / points) * Math.PI));
  c.closePath();
};
/** Swims to the right */
const fishPath = (r: number) => (c: Ctx) => {
  c.moveTo(r, 0);
  c.quadraticCurveTo(r * 0.3, -r * 0.8, -r * 0.45, -r * 0.08);
  c.lineTo(-r, -r * 0.5);
  c.quadraticCurveTo(-r * 0.75, 0, -r, r * 0.5);
  c.lineTo(-r * 0.45, r * 0.08);
  c.quadraticCurveTo(r * 0.3, r * 0.8, r, 0);
};
/** Points to the right, starts at the origin */
const leafPath = (long: number, wide: number) => (c: Ctx) => {
  c.moveTo(0, 0);
  c.quadraticCurveTo(long * 0.4, -wide, long, 0);
  c.quadraticCurveTo(long * 0.4, wide, 0, 0);
};
function flower(pen: Pen, petal: string, heart: string, r: number, petals = 5) {
  for (let i = 0; i < petals; i++) pen.ball(petal, ...polar(r * 0.6, (i / petals) * TAU), r * 0.42);
  pen.disc(heart, 0, 0, r * 0.34);
}

// ── Wreaths. A leaf starts at the origin and points along x. ─────────

interface Greens {
  leaf: string;
  back: string;
  fruit: string;
  gold: string;
}
type Sprig = (pen: Pen, greens: Greens, i: number) => void;
const vein = (pen: Pen, color: string, long: number) => pen.line(deep(pen.look, color, 0.42), 0.022, [0.04, 0], [long * 0.8, 0]);

const SPRIGS: readonly Sprig[] = [
  (pen, { leaf, fruit }, i) => { // Laurel
    pen.form(leaf, leafPath(0.52, 0.2));
    vein(pen, leaf, 0.52);
    if (i % 3 === 0) pen.ball(fruit, 0.1, -0.15, 0.065);
  },
  (pen, { leaf, back, fruit }, i) => { // Olive
    for (const s of [-1, 1]) pen.at(0, 0, 1, (p) => p.form(s > 0 ? leaf : back, leafPath(0.5, 0.11)), s * 0.42);
    if (i % 2) pen.ball(fruit, 0.24, 0, 0.09, 0.075);
  },
  (pen, { leaf, gold }, i) => { // Oak
    pen.form(leaf, (c) => {
      c.moveTo(0, 0);
      for (const s of [-1, 1]) for (const k of s < 0 ? [0, 1, 2] : [2, 1, 0]) {
        const [a, b] = s < 0 ? [0.06 + k * 0.15, 0.21 + k * 0.15] : [0.21 + k * 0.15, 0.06 + k * 0.15];
        c.bezierCurveTo(a, s * (0.28 - k * 0.04), b, s * (0.28 - k * 0.04), b, s * 0.07);
        if (s < 0 && k === 2) c.quadraticCurveTo(0.66, 0, 0.51, 0.07);
      }
      c.closePath();
    });
    vein(pen, leaf, 0.55);
    if (i % 3 === 1) {
      pen.ball(gold, 0.16, -0.18, 0.11, 0.075, -0.6);
      pen.ball(deep(pen.look, gold, 0.45), 0.1, -0.14, 0.055, 0.08, -0.6);
    }
  },
  (pen, { leaf, back }, i) => { // Ivy
    pen.form(i % 2 ? leaf : back, (c) => {
      c.moveTo(0.04, 0);
      c.quadraticCurveTo(-0.02, -0.26, 0.18, -0.26);
      c.quadraticCurveTo(0.24, -0.14, 0.54, 0);
      c.quadraticCurveTo(0.24, 0.14, 0.18, 0.26);
      c.quadraticCurveTo(-0.02, 0.26, 0.04, 0);
    });
    for (const k of [-0.16, 0, 0.16]) pen.line(deep(pen.look, leaf, 0.42), 0.018, [0.06, 0], [k ? 0.17 : 0.42, k]);
  },
  (pen, { leaf, fruit }, i) => { // Vine
    if (i % 3 === 1) for (const [x, y] of [[0.02, -0.12], [0.02, 0.03], [0.02, 0.17], [0.16, -0.05], [0.16, 0.1], [0.3, 0.02], [0.42, 0.03]]) pen.ball(fruit, x, y, 0.085, 0.085, 0, 0.02);
    else {
      pen.form(leaf, (c) => {
        c.moveTo(0, 0);
        for (const [x, y] of [[0.06, -0.28], [0.18, -0.16], [0.36, -0.24], [0.36, -0.08], [0.56, 0], [0.36, 0.08], [0.36, 0.24], [0.18, 0.16], [0.06, 0.28]]) c.lineTo(x, y);
        c.closePath();
      });
      vein(pen, leaf, 0.5);
    }
  },
  (pen, { gold }) => { // Wheat
    pen.line(deep(pen.look, gold, 0.4), 0.03, [0, 0], [0.5, 0]);
    for (let k = 0; k < 4; k++) for (const s of [-1, 1]) pen.at(0.08 + k * 0.1, 0, 1, (p) => p.form(gold, leafPath(0.2, 0.07), 0.018), s * 0.6);
    pen.form(gold, (c) => c.ellipse(0.54, 0, 0.1, 0.05, 0, 0, TAU), 0.018);
  },
  (pen, { leaf, fruit, gold }, i) => { // Myrtle with flowers
    pen.form(leaf, leafPath(0.44, 0.17));
    if (i % 2) pen.at(0.14, -0.06, 1, (p) => flower(p, lerpColor(fruit, pen.look.pale, 0.55), gold, 0.17), 0.3, false, 0.018);
  },
  (pen, { gold, back }, i) => { // Beaten gold
    pen.form(gold, leafPath(0.56, 0.2));
    pen.form(i % 2 ? lerpColor(gold, pen.look.pale, 0.45) : back, leafPath(0.34, 0.09), 0);
  },
];

/** Leaves along a line of points, all growing towards its end */
function garland(pen: Pen, line: readonly Dot[], sprig: Sprig, greens: Greens, size: number, sides: number) {
  const spots = sampleLimb(line, [1], 6);
  let far = 0;
  let next = 0;
  let i = 0;
  spots.forEach(([x, y], k) => {
    if (!k) return;
    far += Math.hypot(x - spots[k - 1][0], y - spots[k - 1][1]);
    if (far < next) return;
    next += 0.2 * size;
    const turn = Math.atan2(y - spots[k - 1][1], x - spots[k - 1][0]);
    for (const s of [-1, 1]) if (s < 0 || sides > 1) pen.at(x, y, size, (p) => sprig(p, s < 0 ? greens : { ...greens, leaf: greens.back }, i), turn + s * 0.62, false, 0.03);
    i++;
  });
}

// ── Large heads, one unit from the middle to the chin or a little more ─────────

interface Hero {
  skin: string;
  hair: string;
  /** Marble on one half or all over */
  stone: 'none' | 'half' | 'all';
  marble: string;
  beard: 'none' | 'waves' | 'curls';
  /** Curls, long waves, a bun with waves, short and combed forwards, nothing */
  style: 'curls' | 'waves' | 'bun' | 'short' | 'bald' | 'rollers';
  mood: 'calm' | 'sleep' | 'smile' | 'wow';
  wreath: number;
  wreathSize: number;
  greens: Greens;
  cloak: string;
  trim: string;
  /** How dressed up: ribbons behind the head, a pattern on the cape */
  ribbon: boolean;
  hem: boolean;
}

/** A tuft that turns in at its end */
function curl(pen: Pen, color: string, x: number, y: number, r: number, side = 1) {
  pen.ball(color, x, y, r, r, 0, 0.03);
  if (pen.pixel * r < 5) return;
  pen.stroke(deep(pen.look, color, 0.5), 0.026, (c) => {
    for (let i = 0; i <= 12; i++) c.lineTo(...polar(r * (0.72 - i * 0.05), side * (i * 0.42) + 1, x, y));
  });
}

function bigEye(pen: Pen, hero: Hero, line: string, x: number, y: number, side: number) {
  const { mood } = hero;
  if (mood === 'sleep') {
    pen.arc(line, 0.05, x, y - 0.06, 0.16, 0.12 * Math.PI, 0.88 * Math.PI);
    return;
  }
  const open = mood === 'wow' ? 0.12 : 0.085;
  pen.form(lerpColor(hero.stone === 'all' ? hero.marble : hero.skin, pen.look.pale, 0.24), (c) => {
    c.moveTo(x - 0.18, y);
    c.quadraticCurveTo(x, y - open * 2, x + 0.18, y);
    c.quadraticCurveTo(x, y + open * 1.4, x - 0.18, y);
  }, 0.028, line);
  if (hero.stone !== 'all') pen.disc(line, x + side * 0.01, y - open * 0.2, 0.066, 0.082);
  pen.line(line, 0.045, [x - 0.18, y], [x - 0.06, y - open * 1.02], [x + 0.06, y - open * 1.02], [x + 0.18, y]);
}

const wavyBeard = (c: Ctx) => {
  c.moveTo(-0.78, 0);
  c.bezierCurveTo(-0.82, 0.6, -0.96, 0.8, -0.72, 1.12);
  c.bezierCurveTo(-0.56, 1.34, -0.72, 1.5, -0.4, 1.68);
  c.bezierCurveTo(-0.2, 1.8, -0.1, 1.7, 0, 1.86);
  c.bezierCurveTo(0.1, 1.7, 0.2, 1.8, 0.4, 1.68);
  c.bezierCurveTo(0.72, 1.5, 0.56, 1.34, 0.72, 1.12);
  c.bezierCurveTo(0.96, 0.8, 0.82, 0.6, 0.78, 0);
  c.bezierCurveTo(0.62, 0.36, 0.42, 0.42, 0, 0.4);
  c.bezierCurveTo(-0.42, 0.42, -0.62, 0.36, -0.78, 0);
};
const wavySideBeard = (c: Ctx) => {
  c.moveTo(-0.22, 0.3);
  c.bezierCurveTo(-0.2, 0.8, 0.02, 1.1, 0.16, 1.4);
  c.bezierCurveTo(0.3, 1.8, 0.6, 1.7, 0.78, 2);
  c.bezierCurveTo(1.1, 1.8, 0.8, 1.5, 0.96, 1.3);
  c.bezierCurveTo(1.12, 1.05, 0.84, 0.95, 0.8, 0.72);
  c.quadraticCurveTo(0.6, 0.78, 0.5, 0.6);
  c.quadraticCurveTo(0.1, 0.62, -0.22, 0.3);
};
const SIDE_CURLS = [[-0.12, 0.44, 0.17], [0, 0.68, 0.19], [0.18, 0.92, 0.2], [0.44, 1.06, 0.2], [0.68, 1.0, 0.18], [0.34, 0.7, 0.18], [0.56, 0.82, 0.16], [0.4, 1.28, 0.19], [0.62, 1.24, 0.17], [0.16, 0.5, 0.16]] as const;
const FRONT_CURLS = ([[9, 1.02, 0.2], [7, 0.8, 0.19]] as const).flatMap(([n, r, size]) => Array.from({ length: n }, (_, i) => {
  const t = Math.PI * (0.06 + (i / (n - 1)) * 0.88);
  return [Math.cos(t) * r * 0.76, 0.26 + Math.sin(t) * r, size] as const;
}));

function frontHead(pen: Pen, hero: Hero) {
  const { look } = pen;
  const { skin, hair, marble, stone } = hero;
  const stoneHair = lerpColor(marble, look.ink, 0.16);
  const paint = (tone: string, half: string) => (stone === 'all' ? half : tone);
  const face = (c: Ctx) => {
    c.moveTo(-0.76, -0.45);
    c.bezierCurveTo(-0.74, -1.12, 0.74, -1.12, 0.76, -0.45);
    c.bezierCurveTo(0.8, 0.3, 0.62, 0.66, 0.3, 0.98);
    c.quadraticCurveTo(0, 1.16, -0.3, 0.98);
    c.bezierCurveTo(-0.62, 0.66, -0.8, 0.3, -0.76, -0.45);
  };
  const locks = (tone: string) => {
    if (hero.style === 'waves' || hero.style === 'bun') for (const s of [-1, 1]) {
      pen.limb(tone, [[s * 0.55, -0.75], [s * 0.95, -0.35], [s * 0.86, 0.15], [s * 1.02, 0.6], [s * 0.9, 1.05]], [0.3, 0.26, 0.24, 0.2, 0.07]);
      for (const k of [0, 1]) pen.curve(deep(look, tone, 0.45), 0.025, [[s * (0.62 + k * 0.14), -0.7], [s * (0.86 + k * 0.14), -0.32], [s * (0.78 + k * 0.14), 0.15], [s * (0.94 + k * 0.1), 0.6]]);
    }
    if (hero.style === 'bun') pen.ball(tone, 0, -1.42, 0.42, 0.34);
  };
  const crown = (tone: string) => {
    if (hero.style === 'curls' || hero.style === 'short') {
      const small = hero.style === 'short';
      for (const [n, r, size] of small ? [[11, 0.98, 0.2]] : [[13, 1.08, 0.24], [11, 0.9, 0.22]]) for (let i = 0; i < n; i++) {
        const t = Math.PI * (0.94 + (i / (n - 1)) * 1.12);
        curl(pen, tone, Math.cos(t) * r * 0.86, -0.34 + Math.sin(t) * r * (small ? 0.74 : 0.82), size, i < n / 2 ? 1 : -1);
      }
    } else if (hero.style === 'rollers') {
      pen.form(tone, (c) => {
        c.moveTo(-0.82, -0.2);
        c.bezierCurveTo(-1, -1.36, 1, -1.36, 0.82, -0.2);
        c.quadraticCurveTo(0.6, -0.72, 0, -0.76);
        c.quadraticCurveTo(-0.6, -0.72, -0.82, -0.2);
      });
      for (let i = 0; i < 7; i++) {
        const t = Math.PI * (1.02 + (i / 6) * 0.96);
        pen.at(Math.cos(t) * 0.9, -0.42 + Math.sin(t) * 0.82, 1, (p) => {
          p.box(i % 2 ? hero.trim : hero.greens.fruit, -0.21, -0.14, 0.42, 0.28, 0.1);
          for (const k of [-0.1, 0, 0.1]) p.line(tone, 0.045, [k, -0.13], [k + 0.02, 0.13]);
        }, t + Math.PI / 2);
      }
    } else if (hero.style !== 'bald') {
      pen.form(tone, (c) => {
        c.moveTo(-0.84, -0.12);
        c.bezierCurveTo(-1.12, -1.42, 1.12, -1.42, 0.84, -0.12);
        c.bezierCurveTo(0.72, -0.5, 0.42, -0.66, 0, -0.86);
        c.bezierCurveTo(-0.42, -0.66, -0.72, -0.5, -0.84, -0.12);
      });
      for (const s of [-1, 1]) for (const k of [0, 1, 2]) pen.curve(deep(look, tone, 0.45), 0.025, [[s * 0.03, -0.95 - k * 0.07], [s * 0.4, -0.84 - k * 0.1], [s * (0.74 + k * 0.03), -0.46 - k * 0.12]]);
    }
  };
  const beard = (tone: string) => {
    if (hero.beard === 'none') return;
    if (hero.beard === 'curls') {
      FRONT_CURLS.forEach(([x, y, size]) => curl(pen, tone, x, y, size, x > 0 ? -1 : 1));
    } else {
      pen.form(tone, wavyBeard);
      for (const s of [-1, 0, 1]) for (const k of s ? [0, 1] : [0]) pen.curve(deep(look, tone, 0.45), 0.028, [[s * (0.62 - k * 0.24), 0.5], [s * (0.68 - k * 0.24) + 0.05, 0.8], [s * (0.5 - k * 0.2) - 0.03, 1.1], [s * (0.5 - k * 0.22) + 0.05, 1.4], [s * 0.3, 1.6]]);
    }
  };
  const layer = (own: string, ownHair: string) => {
    locks(ownHair);
    pen.limb(own, [[0, 0.7], [0, 1.6]], [0.4, 0.44]);
    pen.clip((c) => c.rect(-0.5, 0.95, 1, 0.3), () => pen.disc(deep(look, own, 0.18), 0, 0.85, 0.42, 0.32));
    for (const s of [-1, 1]) pen.ball(own, s * 0.79, -0.02, 0.13, 0.2);
    pen.solid(own, face, -0.12, 0, deep(look, own, 0.12));
    beard(ownHair);
  };
  layer(paint(skin, marble), paint(hair, stoneHair));
  if (stone === 'half') pen.clip((c) => {
    c.moveTo(0.05, -3);
    for (const [x, y] of [[0.05, -0.9], [-0.08, -0.5], [0.08, -0.2], [-0.06, 0.2], [0.1, 0.5], [-0.05, 0.9], [0.06, 1.3], [0, 4], [3, 4], [3, -3]]) c.lineTo(x, y);
    c.closePath();
  }, () => layer(marble, stoneHair));
  // Brow, straight nose and mouth
  const line = distinct(paint(skin, marble), [lerpColor(look.ink, paint(skin, marble), 0.12), look.pale], 80);
  for (const s of [-1, 1]) {
    bigEye(pen, hero, line, s * 0.34, -0.06, s);
    const lift = hero.mood === 'wow' ? -0.1 : 0;
    pen.curve(line, 0.055, [[s * 0.13, -0.24 + lift], [s * 0.34, -0.33 + lift], [s * 0.56, -0.24 + lift]]);
    if (stone !== 'all') pen.disc(withAlpha(lerpColor(skin, near(look, 8, 0.5), 0.5), 0.36), s * 0.5, 0.26, 0.15, 0.1);
  }
  pen.curve(line, 0.04, [[-0.1, -0.2], [-0.09, 0.12], [-0.14, 0.26], [0, 0.32], [0.12, 0.26]]);
  const lips = stone === 'all' ? line : lerpColor(lerpColor(skin, near(look, 4, 0.45), 0.45), line, 0.25);
  {
    pen.form(lips, (c) => {
      c.moveTo(-0.2, 0.55);
      c.quadraticCurveTo(-0.08, 0.48, 0, 0.52);
      c.quadraticCurveTo(0.08, 0.48, 0.2, 0.55);
      c.quadraticCurveTo(0, hero.mood === 'smile' ? 0.75 : 0.68, -0.2, 0.55);
    }, 0);
    pen.curve(line, 0.03, [[-0.22, hero.mood === 'smile' ? 0.52 : 0.55], [0, 0.57], [0.22, hero.mood === 'smile' ? 0.52 : 0.55]]);
  }
  if (hero.beard !== 'none') for (const s of [-1, 1]) pen.limb(paint(hair, stoneHair), [[0, 0.42], [s * 0.24, 0.45], [s * 0.42, 0.62], [s * 0.52, 0.54]], [0.07, 0.09, 0.06, 0.02], 0.025);
  crown(paint(hair, stoneHair));
  if (stone === 'half') pen.clip((c) => c.rect(0.04, -3, 4, 2.9), () => crown(stoneHair));
  if (hero.wreath >= 0) for (const s of [-1, 1]) pen.at(0, 0, 1, (p) => garland(p, [[0.94, 0.06], [0.98, -0.42], [0.74, -0.86], [0.36, -1.02], [0.1, -1.06]], SPRIGS[hero.wreath], hero.greens, hero.wreathSize, 2), 0, s < 0);
}

/** Looks to the right */
function sideHead(pen: Pen, hero: Hero) {
  const { look } = pen;
  const { stone, marble } = hero;
  const skin = stone === 'all' ? marble : hero.skin;
  const hair = stone === 'all' ? lerpColor(marble, look.ink, 0.16) : hero.hair;
  const strand = deep(look, hair, 0.45);
  pen.limb(skin, [[-0.18, 0.5], [-0.24, 1.6]], [0.44, 0.46]);
  if (hero.style === 'waves') {
    pen.limb(hair, [[-0.6, -0.6], [-0.98, 0], [-0.84, 0.5], [-1.0, 0.95], [-0.8, 1.35]], [0.34, 0.34, 0.27, 0.22, 0.06]);
    for (const k of [0, 1]) pen.curve(strand, 0.026, [[-0.6 - k * 0.14, -0.5], [-0.88 - k * 0.14, 0], [-0.74 - k * 0.14, 0.5], [-0.92 - k * 0.1, 0.95]]);
  }
  if (hero.style === 'bun') {
    pen.ball(hair, -1.05, -0.05, 0.4, 0.36);
    curl(pen, hair, -1.05, -0.05, 0.3);
  }
  const face = (c: Ctx) => {
    c.moveTo(0.3, -1);
    c.quadraticCurveTo(0.62, -0.86, 0.66, -0.4);
    c.lineTo(0.96, 0.18);
    c.quadraticCurveTo(0.96, 0.3, 0.74, 0.3);
    c.quadraticCurveTo(0.7, 0.36, 0.82, 0.45);
    c.quadraticCurveTo(0.8, 0.53, 0.74, 0.54);
    c.quadraticCurveTo(0.82, 0.6, 0.74, 0.68);
    c.quadraticCurveTo(0.7, 0.74, 0.76, 0.86);
    c.quadraticCurveTo(0.7, 1.1, 0.42, 1.06);
    c.quadraticCurveTo(0.06, 1, -0.24, 0.66);
    c.bezierCurveTo(-0.9, 0.5, -1, -0.2, -0.9, -0.5);
    c.quadraticCurveTo(-0.6, -1.14, 0.3, -1);
  };
  pen.solid(skin, face, 0.12, 0.04, deep(look, skin, 0.12));
  const line = distinct(skin, [lerpColor(look.ink, skin, 0.12), look.pale], 80);
  // Hair on the head
  if (hero.style !== 'bald') {
    pen.form(hair, (c) => {
      c.moveTo(0.62, -0.62);
      c.quadraticCurveTo(0.56, -1.12, 0, -1.2);
      c.bezierCurveTo(-0.8, -1.26, -1.2, -0.7, -1.02, 0.02);
      c.quadraticCurveTo(-0.9, 0.5, -0.5, 0.56);
      c.quadraticCurveTo(-0.52, 0.24, -0.36, 0.06);
      c.quadraticCurveTo(-0.16, -0.1, -0.1, -0.34);
      c.quadraticCurveTo(0.3, -0.36, 0.62, -0.62);
    });
    if (hero.style === 'curls' || hero.style === 'short' || hero.style === 'rollers') {
      for (const [x, y, r] of [[0.5, -0.68, 0.17], [0.24, -0.5, 0.19], [-0.02, -0.42, 0.19], [-0.24, -0.1, 0.17], [-0.42, 0.2, 0.18], [-0.68, 0.42, 0.19], [-0.88, 0.12, 0.2], [0.34, -0.96, 0.2], [0.02, -1.06, 0.21], [-0.34, -1.06, 0.21], [-0.66, -0.9, 0.21], [-0.9, -0.6, 0.21], [-0.98, -0.24, 0.2], [-0.6, -0.1, 0.2], [-0.3, -0.72, 0.22], [-0.62, -0.5, 0.22], [0.08, -0.76, 0.2]]) curl(pen, hair, x, y, r);
    } else for (const k of [0, 1, 2, 3]) pen.curve(strand, 0.026, [[0.52 - k * 0.12, -0.74 - k * 0.1], [0.1 - k * 0.1, -0.56 - k * 0.12], [-0.3 - k * 0.1, -0.36 - k * 0.1], [-0.5 - k * 0.12, 0.1 - k * 0.06], [-0.6 - k * 0.1, 0.42 - k * 0.1]]);
  }
  pen.ball(skin, -0.22, 0.12, 0.14, 0.2, -0.15);
  pen.arc(line, 0.03, -0.22, 0.12, 0.08, 1.2, 5);
  if (hero.beard !== 'none') {
    if (hero.beard === 'curls') for (const [x, y, r] of SIDE_CURLS) curl(pen, hair, x, y, r);
    else {
      pen.form(hair, wavySideBeard);
      for (const k of [0, 1, 2]) pen.curve(strand, 0.028, [[0.06 + k * 0.22, 0.7 + k * 0.06], [0.24 + k * 0.17, 1.05], [0.34 + k * 0.17, 1.35], [0.62 + k * 0.08, 1.6]]);
    }
    pen.limb(hair, [[0.74, 0.38], [0.56, 0.5], [0.44, 0.72]], [0.06, 0.08, 0.03], 0.025);
  }
  // Eye, brow, mouth
  if (hero.mood === 'sleep') pen.arc(line, 0.05, 0.46, -0.16, 0.14, 0.15 * Math.PI, 0.85 * Math.PI);
  else {
    pen.form(lerpColor(skin, look.pale, 0.24), (c) => {
      c.moveTo(0.3, -0.1);
      c.quadraticCurveTo(0.5, -0.28, 0.6, -0.16);
      c.quadraticCurveTo(0.58, -0.02, 0.3, -0.1);
    }, 0.028, line);
    if (stone !== 'all') pen.disc(line, 0.52, -0.14, 0.05, 0.072);
  }
  pen.curve(line, 0.055, [[0.26, -0.3], [0.46, -0.4], [0.64, -0.34]]);
  pen.arc(line, 0.032, 0.76, 0.2, 0.07, 1.6, 3.6);
  pen.curve(line, 0.036, [[0.78, 0.54], [0.66, 0.55], [0.56, hero.mood === 'smile' ? 0.48 : 0.56]]);
  if (stone !== 'all') pen.disc(withAlpha(lerpColor(skin, near(look, 8, 0.5), 0.5), 0.36), 0.36, 0.26, 0.15, 0.11);
  if (hero.wreath >= 0) garland(pen, [[-0.92, 0.22], [-0.86, -0.22], [-0.5, -0.62], [0.04, -0.8], [0.52, -0.82]], SPRIGS[hero.wreath], hero.greens, hero.wreathSize, 2);
}

/** Shoulders under a barber's cape, down to y = 0 with the neck at y = -1 */
function cape(pen: Pen, { cloak: color, trim, hem }: Hero, k: number) {
  const { look } = pen;
  const shape = (c: Ctx) => {
    c.moveTo(-0.46, -1.02);
    c.quadraticCurveTo(-1.18, -0.86, -1.32, 0.1);
    c.lineTo(1.32, 0.1);
    c.quadraticCurveTo(1.18, -0.86, 0.46, -1.02);
    c.quadraticCurveTo(0, -0.78, -0.46, -1.02);
  };
  pen.solid(color, shape, -0.12, 0, deep(look, color, 0.14));
  pen.clip(shape, () => {
    for (const [a, b] of [[-0.35, -0.75], [-0.12, -0.3], [0.14, 0.34], [0.38, 0.8]]) pen.curve(deep(look, color, 0.32), 0.03, [[a, -0.84], [(a + b) / 2, -0.4], [b, 0.1]]);
    if (hem) for (let i = -7; i <= 7; i++) {
      if (k % 3 === 0) pen.disc(trim, i * 0.2, -0.12, 0.07);
      if (k % 3 === 1) pen.poly(trim, [[i * 0.2 - 0.1, -0.02], [i * 0.2, -0.24], [i * 0.2 + 0.1, -0.02]], 0);
      if (k % 3 === 2) pen.flat(trim, i * 0.2 - 0.05, -0.24, 0.1, 0.22);
    }
    if (hem) for (const y of [-0.31, 0.03]) pen.line(trim, 0.045, [-1.6, y], [1.6, y]);
  });
  pen.limb(trim, [[-0.46, -1], [0, -0.82], [0.46, -1]], [0.09, 0.1, 0.09]);
}

// ── At the barber's. The pen stands on the ledge, in the middle of a niche. ─────────

interface Salon {
  pen: Pen;
  look: Look;
  hero: Hero;
  k: number;
  wood: string;
  steel: string;
  helper: (k: number, x: number, y: number, pose: Pose, held?: Extras['held'], change?: Partial<Wear>, size?: number, mirror?: boolean) => void;
}
const HELPER = 1.95;
const HEAD_Y = -2.02;
const bust = (salon: Salon, change: Partial<Hero>, side: boolean, turn = 0, dy = 0) => {
  const { pen, hero, k } = salon;
  const own = { ...hero, ...change };
  const head = (p: Pen) => (side ? sideHead(p, own) : frontHead(p, own));
  if (own.ribbon) for (const s of side ? [-1] : [-1, 1]) for (const k of [0, 1]) {
    pen.limb(own.trim, [[s * 0.85, HEAD_Y - 0.1], [s * (1.14 + k * 0.16), HEAD_Y + 0.35], [s * (1.0 + k * 0.2), HEAD_Y + 0.8], [s * (1.22 + k * 0.2), HEAD_Y + 1.22 - k * 0.3]], [0.05, 0.09, 0.1, 0.12]);
  }
  pen.at(0, HEAD_Y + dy, 1, head, turn);
  cape(pen, own, k);
  // The beard lies over the cape
  if (own.beard !== 'none') pen.at(0, HEAD_Y + dy, 1, (p) => p.clip((c) => {
    if (own.beard === 'waves') return side ? wavySideBeard(c) : wavyBeard(c);
    for (const [x, y, r] of side ? SIDE_CURLS : FRONT_CURLS) {
      c.moveTo(x + r, y);
      c.arc(x, y, r + 0.02, 0, TAU);
    }
  }, () => head(p)), turn);
};
const stool = ({ pen, wood }: Salon, x: number, h: number) => {
  for (const s of [-1, 1]) pen.limb(wood, [[x + s * 0.16, -h], [x + s * 0.25, 0]], [0.045, 0.04]);
  pen.line(deep(pen.look, wood, 0.5), 0.05, [x - 0.2, -h * 0.45], [x + 0.2, -h * 0.45]);
  pen.box(wood, x - 0.3, -h - 0.06, 0.6, 0.12, 0.04);
};
const comb = (steel: string) => (p: Pen) => {
  p.box(steel, -0.02, -0.17, 0.05, 0.32, 0.015, 0.012);
  for (let i = 0; i < 8; i++) p.line(steel, 0.013, [-0.02, -0.14 + i * 0.037], [-0.075, -0.14 + i * 0.037]);
};
const snips = (steel: string, grip: string) => (p: Pen) => {
  for (const s of [-1, 1]) {
    p.poly(steel, [[0, -0.02], [s * 0.055, -0.22], [s * 0.015, -0.05]], 0.012);
    p.arc(grip, 0.018, s * 0.03, 0.035, 0.028, 0, TAU);
  }
};
const fallen = ({ pen, hero }: Salon, places: readonly Dot[]) => places.forEach(([x, y], i) => pen.at(x, y, 0.62, (p) => SPRIGS[Math.max(0, hero.wreath)](p, hero.greens, i), i * 2.1 + 0.4, false, 0.03));
const leafCrown = (greens: Greens) => (p: Pen) => {
  for (const s of [-1, 1]) p.at(0, 0, 1, (q) => garland(q, [[0.98, 0], [0.9, -0.5], [0.4, -0.88], [0.05, -0.95]], SPRIGS[0], greens, 0.95, 1), 0, s < 0);
};
const REACH: Pose = { ...STANCES.stand, face: 1, hands: [[0.17, -0.94], [0.26, -1.02]], arms: [-1, -1] };

type Scene = (salon: Salon) => void;
const SCENES: readonly Scene[] = [
  (salon) => { // The wreath is trimmed on the head
    bust(salon, { mood: 'calm', beard: 'none' }, false);
    fallen(salon, [[-1.3, -0.06], [0.95, -0.3], [1.45, -0.05], [1.1, -2.1], [1.25, -1.5]]);
    stool(salon, -1.36, 1.15);
    salon.helper(0, -1.36, -1.2, REACH, [null, snips(salon.steel, salon.hero.trim)]);
  },
  (salon) => { // The athlete gets curls
    const { pen, look, hero } = salon;
    bust(salon, { style: 'rollers', beard: 'none', wreath: -1, mood: 'smile' }, false);
    // A bronze medal on the cape, dumb-bells on the ledge
    const bronze = near(look, 36, 0.64);
    pen.curve(hero.greens.fruit, 0.07, [[-0.4, -0.9], [0, -0.5], [0.4, -0.9]]);
    pen.ball(bronze, 0, -0.42, 0.19);
    pen.at(0, -0.42, 1, (p) => p.form(light(look, bronze, 0.5), starPath(5, 0.12, 0.06), 0));
    pen.line(look.ink, 0.1, [-1.62, -0.16], [-1.1, -0.16]);
    for (const x of [-1.62, -1.1]) pen.ball(lerpColor(look.ink, look.pale, 0.4), x, -0.17, 0.17);
    stool(salon, 1.36, 0.7);
    salon.helper(0, 1.36, -0.76, REACH, [null, (p) => {
      p.box(near(look, 4, 0.5), -0.04, -0.03, 0.15, 0.06, 0.02, 0.012);
      p.line(salon.steel, 0.035, [0.1, 0], [0.26, -0.04]);
    }], {}, 1, true);
  },
  (salon) => { // The poet has fallen asleep
    const { pen, look, hero } = salon;
    bust(salon, { mood: 'sleep', style: 'curls' }, false, 0.2, 0.06);
    pen.at(0.25, -0.34, 1, (p) => {
      p.box(look.pale, -0.55, -0.28, 1.1, 0.46, 0.02);
      for (const x of [-0.6, 0.6]) p.box(hero.greens.gold, x - 0.06, -0.36, 0.12, 0.62, 0.05);
      for (const y of [-0.16, -0.05, 0.06]) p.curve(look.ink, 0.024, [[-0.42, y], [-0.2, y - 0.04], [0, y + 0.03], [0.2, y - 0.03], [y > 0 ? 0.2 : 0.4, y]]);
    }, -0.1);
    for (const [x, y, r] of [[0.98, -2.75, 0.09], [1.18, -3.02, 0.13]]) pen.ball(withAlpha(look.pale, 0.9), x, y, r, r, 0, 0.022);
    salon.helper(0, -1.42, 0, { ...STANCES.stand, hands: [[-0.14, -0.46], [0.03, -0.86]], arms: [1, 1], mood: 'puff' }, [comb(salon.steel), null]);
  },
  (salon) => { // A beard is cut into waves
    bust(salon, { beard: 'waves', mood: 'calm' }, false);
    fallen(salon, [[1.5, -0.06]]);
    stool(salon, 1.32, 0.4);
    salon.helper(0, 1.36, -0.46, { ...REACH, hands: [[0.2, -0.72], [0.3, -0.8]] }, [null, comb(salon.hero.greens.gold)], {}, 0.95, true);
  },
  (salon) => { // The lion comes for a wash
    const { pen, look, hero } = salon;
    const foam = lerpColor(look.pale, near(look, 200, 0.8), 0.1);
    cape(pen, hero, salon.k);
    pen.at(0, HEAD_Y + 0.12, 0.84, (p) => {
      drawBeast(p, beastOf(look, 'lion'), 'laugh');
      if (hero.wreath >= 0) for (const s of [-1, 1]) p.at(0, 0, 1, (q) => garland(q, [[0.98, -0.3], [0.8, -0.7], [0.4, -0.94], [0.08, -1]], SPRIGS[hero.wreath], hero.greens, hero.wreathSize, 2), 0, s < 0);
    }, 0, false, 0.035);
    for (const [x, y, r] of [[-1.12, -2.5, 0.27], [-0.8, -2.9, 0.24], [1.14, -2.4, 0.27], [0.95, -2.8, 0.22], [-1.22, -2.05, 0.22], [1.22, -1.95, 0.2], [-0.4, -3.1, 0.18], [0.58, -3.08, 0.2], [1.5, -3, 0.1], [-1.5, -2.9, 0.08]]) pen.ball(foam, x, y, r, r, 0, 0.022);
    salon.helper(0, 1.42, 0, { ...REACH, hands: [[0.14, -0.98], [0.24, -1.06]], mood: 'laugh' }, [null, (p) => {
      p.poly(near(look, 205, 0.52), [[-0.08, -0.1], [0.08, -0.1], [0.06, 0.06], [-0.06, 0.06]], 0.012);
    }], {}, 1, true);
  },
  (salon) => { // Half man, half statue
    const { pen, look } = salon;
    bust(salon, { stone: 'half', beard: 'none', mood: 'calm', style: salon.hero.style === 'rollers' ? 'curls' : salon.hero.style }, false);
    for (const [x, y] of [[0.62, -0.05], [0.95, -0.06], [1.3, -0.05]]) pen.poly(salon.hero.marble, [[x - 0.1, y + 0.05], [x - 0.06, y - 0.1], [x + 0.08, y - 0.08], [x + 0.11, y + 0.05]]);
    stool(salon, 1.36, 0.8);
    salon.helper(0, 1.36, -0.86, REACH, [null, (p) => {
      p.line(near(look, 30, 0.5), 0.03, [0, 0.05], [0, -0.08]);
      p.box(look.pale, -0.05, -0.2, 0.1, 0.12, 0.03, 0.012);
    }], {}, 1, true);
  },
  (salon) => { // In profile, with a mirror
    const { pen, look, hero } = salon;
    bust(salon, { beard: 'none', style: hero.style === 'bald' || hero.style === 'rollers' ? 'bun' : hero.style, mood: 'smile' }, true);
    salon.helper(0, 1.42, 0, { ...STANCES.carry, face: 0 }, undefined);
    pen.at(1.42, -2.62, 1, (p) => {
      p.ball(hero.greens.gold, 0, 0, 0.5, 0.56);
      p.ball(lerpColor(near(look, 200, 0.76), look.pale, 0.35), 0, 0, 0.38, 0.44, 0, 0.02);
      p.line(look.pale, 0.05, [-0.18, 0.14], [0.14, -0.2]);
      p.line(look.pale, 0.05, [-0.02, 0.2], [0.18, 0]);
    });
  },
  (salon) => { // A marble head is dusted, with a towel round its neck
    const { pen, look } = salon;
    bust(salon, { stone: 'all', mood: 'calm', beard: 'curls', style: 'curls' }, true);
    pen.limb(near(look, 4, 0.48), [[-0.7, -1.0], [-0.2, -0.72], [0.3, -0.9]], [0.15, 0.17, 0.12]);
    stool(salon, -1.4, 1.0);
    salon.helper(0, -1.4, -1.06, { ...REACH, mood: 'shut' }, [null, (p) => {
      p.line(near(look, 30, 0.5), 0.022, [-0.02, 0.06], [0.05, -0.1]);
      for (const k of [-0.5, -0.2, 0.1, 0.4]) p.at(0.05, -0.1, 1, (q) => q.form(near(look, 330, 0.62), leafPath(0.17, 0.045), 0.01), -1.2 + k);
    }]);
  },
  (salon) => { // Bald, but he wants the full programme
    const { pen, look } = salon;
    bust(salon, { style: 'bald', mood: 'wow', beard: 'curls', wreath: -1 }, false);
    pen.line(look.pale, 0.05, [-0.34, HEAD_Y - 0.72], [-0.16, HEAD_Y - 0.8]);
    // One leaf is laid on with great care
    pen.at(0.05, HEAD_Y - 0.95, salon.hero.wreathSize, (p) => SPRIGS[Math.max(0, salon.hero.wreath)](p, salon.hero.greens, 0), -1.4, false, 0.03);
    stool(salon, 1.3, 1.25);
    salon.helper(0, 1.3, -1.32, { ...REACH, hands: [[-0.14, -0.5], [0.38, -0.86]] }, undefined, {}, 0.9, true);
  },
  (salon) => { // The boy who sweeps looks like an emperor
    const { pen, look, hero, wood } = salon;
    const x = 0;
    pen.solid(hero.marble, (c) => c.rect(-0.95, -0.66, 1.9, 0.66), -0.1, 0);
    pen.box(hero.marble, -1.06, -0.78, 2.12, 0.15, 0.03);
    pen.line(deep(look, wood, 0.6), 0.1, [0.62, -0.95], [0.4, -3.2]);
    pen.line(wood, 0.055, [0.62, -0.95], [0.4, -3.2]);
    pen.poly(near(look, 44, 0.7), [[0.56, -1.3], [0.7, -1.3], [0.98, -0.78], [0.36, -0.78]]);
    salon.helper(0, x, -0.78, { ...STANCES.stand, hands: [[-0.16, -0.5], [0.21, -0.72]], mood: 'smile' }, undefined, { child: true, legs: 'skirt' }, 1.22);
    fallen({ ...salon, hero: { ...hero, wreath: 0 } }, [[-0.7, -0.84], [-0.45, -0.88], [-1.35, -0.06], [1.3, -0.05], [-1.1, -0.2], [0.15, -0.84], [1.1, -0.1], [-1.5, -0.12]]);
  },
  (salon) => { // The owl has an appointment
    const { pen, look, hero } = salon;
    cape(pen, hero, salon.k);
    pen.at(0, HEAD_Y + 0.14, 1.02, (p) => {
      drawBeast(p, beastOf(look, 'owl'), 'smile');
      if (hero.wreath >= 0) for (const s of [-1, 1]) p.at(0, 0, 1, (q) => garland(q, [[0.96, -0.24], [0.82, -0.62], [0.42, -0.88], [0.08, -0.92]], SPRIGS[hero.wreath], hero.greens, hero.wreathSize * 0.9, 1), 0, s < 0);
    }, 0, false, 0.035);
    stool(salon, -1.36, 0.6);
    salon.helper(0, -1.36, -0.66, REACH, [null, comb(salon.steel)]);
  },
];

/** A fluted column from y = 0 up to `high` */
function column(pen: Pen, stone: string, high: number, kind: number) {
  const { look } = pen;
  const dark = deep(look, stone, 0.26);
  pen.flat(stone, -0.3, -high, 0.6, high);
  for (const k of [-0.2, -0.07, 0.06, 0.19]) pen.flat(dark, k - 0.025, -high + 0.3, 0.06, high - 0.5, 0.03);
  pen.stroke(deep(look, stone, 0.6), 0.03, (c) => {
    c.moveTo(-0.3, 0);
    c.lineTo(-0.3, -high);
    c.moveTo(0.3, 0);
    c.lineTo(0.3, -high);
  });
  pen.box(stone, -0.42, -0.16, 0.84, 0.16, 0.03);
  pen.box(stone, -0.36, -0.3, 0.72, 0.15, 0.07);
  if (kind % 2) for (const s of [-1, 1]) {
    pen.ball(stone, s * 0.34, -high + 0.22, 0.2);
    pen.stroke(dark, 0.035, (c) => {
      for (let i = 0; i <= 12; i++) c.lineTo(...polar(0.15 - i * 0.011, -Math.PI / 2 + s * i * 0.5, s * 0.34, -high + 0.22));
    });
  } else for (const s of [-1, 0, 1]) pen.at(s * 0.17, -high + 0.44, 1, (p) => p.form(stone, leafPath(0.36, 0.2)), -Math.PI / 2 + s * 0.3);
  pen.box(stone, -0.46, -high - 0.02, 0.92, 0.14, 0.02);
}

// scheme-mode: semantic — bg for stone and walls, foregrounds for niches, leaves and capes
export const laurelWreathBarbers: PatternGenerator = {
  name: 'laurel-wreath-barbers',
  displayName: 'Laurel Wreath Barbers',
  description:
    'At the barber of the old heroes, wreaths of laurel, oak, ivy and wheat are trimmed right on the head: an athlete gets curls, a poet sleeps, a lion is washed, and a boy who sweeps up leaves looks like an emperor.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wreathSize = getParam(options, paramDefs, 'wreathSize');
    const fancy = getParam(options, paramDefs, 'styling');
    const guests = getParam(options, paramDefs, 'guests');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.162, 25);
    const [slideX, slideY, firstScene, firstWreath, firstHue, strideRoll] = rolls(forkRand(rand), 6);
    const nicheAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.034);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [4.05, 5.05];
    const [offX, offY] = [(slideX - 0.5) * across, 1.95 + (slideY - 0.5) * 0.7];
    const colors = single ? [0.4, 0.56, 0.7].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const stone = night ? lerpColor(ink, pale, 0.66) : lerpColor(pale, colors[0], single ? 0.1 : 0.06);
    const marble = lerpColor(pale, ink, night ? 0.12 : 0.07);
    const green = near(look, 135, 0.42);
    const gold = near(look, 44, 0.72);
    const wood = lerpColor(near(look, 28, 0.48), ink, 0.08);
    const stride = pick([1, 3, 4, 5], strideRoll);

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ledge = offY + row * down;
      const top = ledge - down + 0.92;
      if (top - 1 > halfY || ledge + 1 < -halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const wallTone = colors[wrap(row + Math.floor(firstHue * 7), colors.length)];
      const wall = night ? toned(look, lerpColor(bg, wallTone, 0.4), 0.2) : lerpColor(pale, wallTone, single ? 0.16 : 0.24);
      pen.flat(wall, -halfX - 1, top - 0.1, halfX * 2 + 2, down);
      // Niches
      for (let col = from; (col - 0.6) * across + shift < halfX; col++) {
        const x = shift + col * across;
        const tone = colors[wrap(col + row * 2 + Math.floor(firstHue * 7), colors.length)];
        const deepTone = toned(look, tone, night ? 0.26 : single ? 0.5 : 0.36);
        const arch = (r: number) => (c: Ctx) => {
          c.moveTo(x - r, ledge);
          c.lineTo(x - r, ledge - 2.15);
          c.arc(x, ledge - 2.15, r, Math.PI, 0);
          c.lineTo(x + r, ledge);
          c.closePath();
        };
        pen.form(stone, arch(1.68));
        pen.form(deepTone, arch(1.52));
        // A shell in the vault
        pen.clip(arch(1.52), () => {
          for (let i = 0; i < 12; i++) if (i % 2) pen.poly(lerpColor(deepTone, night ? pale : ink, 0.13), [[x, ledge], polar(6, Math.PI + (i / 12) * Math.PI, x, ledge), polar(6, Math.PI + ((i + 1) / 12) * Math.PI, x, ledge)], 0);
        });
      }
      for (let col = from; (col - 0.6) * across + shift < halfX; col++) pen.at(shift + (col + 0.5) * across, ledge, 1, (p) => column(p, stone, down - 1.02, col + row));

      // Beam above, ledge below
      const band = toned(look, colors[wrap(row + 1 + Math.floor(firstHue * 7), colors.length)], night ? 0.34 : single ? 0.44 : 0.42);
      const drawn = distinct(band, [marble, ink], 90);
      pen.box(stone, -halfX - 1, ledge, halfX * 2 + 2, 0.2, 0);
      pen.box(band, -halfX - 1, ledge + 0.2, halfX * 2 + 2, 0.5, 0);
      pen.box(stone, -halfX - 1, ledge + 0.7, halfX * 2 + 2, 0.18, 0);
      for (let i = Math.floor((-halfX - shift) / 0.5) - 1; i * 0.5 + shift < halfX + 0.5; i++) {
        const x = shift + i * 0.5;
        if (wrap(row, 2)) { // Running waves
          pen.form(drawn, (c) => {
            c.moveTo(x, ledge + 0.62);
            c.bezierCurveTo(x + 0.1, ledge + 0.2, x + 0.46, ledge + 0.2, x + 0.42, ledge + 0.46);
            c.bezierCurveTo(x + 0.38, ledge + 0.56, x + 0.24, ledge + 0.5, x + 0.3, ledge + 0.42);
            c.bezierCurveTo(x + 0.2, ledge + 0.42, x + 0.24, ledge + 0.62, x + 0.5, ledge + 0.62);
            c.closePath();
          }, 0);
        } else { // Palmettes
          for (const k of [-0.8, -0.4, 0, 0.4, 0.8]) pen.at(x + 0.25, ledge + 0.6, 1, (p) => p.form(drawn, leafPath(0.32 - Math.abs(k) * 0.06, 0.07), 0), -Math.PI / 2 + k);
          pen.disc(drawn, x, ledge + 0.56, 0.05);
        }
        pen.flat(deep(look, stone, 0.3), x, ledge + 0.74, 0.25, 0.1);
      }

      for (let col = from; (col - 0.6) * across + shift < halfX; col++) {
        const x = shift + col * across;
        if (Math.abs(x) > halfX + 2) continue;
        const own = nicheAt(row, col);
        // Empty niches are spread evenly, so that every picture has its share of them
        const [thereRoll, skinRoll, hairRoll, styleRoll, beardRoll, moodRoll, cloakRoll, trimRoll, flip, leafRoll] = rolls(own, 10);
        const serial = col * 3 + row * 5;
        const scene = SCENES[wrap(serial * stride + Math.floor(firstScene * SCENES.length), SCENES.length)];
        const tone = colors[wrap(col + row * 2 + Math.floor(firstHue * 7), colors.length)];
        const behind = toned(look, tone, night ? 0.26 : single ? 0.5 : 0.36);
        const skin = pick(single ? look.skins : [...look.skins, look.skins[2]], skinRoll);
        const wreath = wrap(serial * stride + Math.floor(firstWreath * SPRIGS.length), SPRIGS.length);
        const hair = distinct(skin, [distinct(behind, [pick(look.hairs, hairRoll), ...look.hairs, lerpColor(ink, pale, 0.72)], 70), lerpColor(ink, pale, 0.5)], 60);
        const leaf = distinct(behind, [single ? lerpColor(pale, ink, 0.12) : lerpColor(green, leafRoll < 0.5 ? gold : pale, 0.22), near(look, 90, 0.72), pale], 80);
        const pool = colors.map((color) => toned(look, color, 0.5));
        const cloak = distinct(behind, [pick([marble, lerpColor(marble, pick(colors, cloakRoll), 0.3), toned(look, pick(colors, cloakRoll), 0.6)], cloakRoll), marble], 100);
        const hero: Hero = {
          skin,
          hair,
          stone: 'none',
          marble,
          beard: beardRoll < 0.45 ? 'none' : beardRoll < 0.75 ? 'curls' : 'waves',
          style: styleRoll > fancy + 0.12 ? 'short' : pick(['curls', 'waves', 'bun', 'curls'] as const, styleRoll / (fancy + 0.12)),
          mood: pick(['calm', 'smile'] as const, moodRoll),
          wreath,
          wreathSize: wreathSize * 0.92,
          greens: { leaf, back: deep(look, leaf, 0.28), fruit: distinct(leaf, [near(look, wreath === 4 ? 290 : 4, 0.5), pale], 60), gold },
          cloak,
          ribbon: wrap(beardRoll * 7, 1) < fancy,
          hem: wrap(cloakRoll * 5, 1) < fancy + 0.1,
          trim: distinct(cloak, [pick(pool, trimRoll), ...pool, ink], 100),
        };
        pen.at(x, ledge, 1, (p) => {
          if (wrap(thereRoll * 0.1 + firstHue + col * 0.618 + row * 0.414, 1) > guests) {
            // Nobody yet: a vase with branches
            const clay = toned(look, near(look, 18, 0.5), night ? 0.56 : 0.5);
            for (const k of [-0.7, -0.25, 0.25, 0.7]) p.at(0, -1.7, 1, (q) => garland(q, [[0, 0], [0.7, 0.05 * k], [1.4, 0.2 * k]], SPRIGS[wreath], hero.greens, 0.95 * wreathSize, 2), -Math.PI / 2 + k * 0.9);
            for (const s of [-1, 1]) p.arc(clay, 0.1, s * 0.5, -1.35, 0.28, s > 0 ? -1.8 : 1.4, s > 0 ? 1.7 : 4.9);
            p.solid(clay, (c) => traceSmooth(c, [[-0.3, -1.85], [0.3, -1.85], [0.24, -1.5], [0.7, -1.05], [0.5, -0.4], [0.2, -0.12], [0.36, 0], [-0.36, 0], [-0.2, -0.12], [-0.5, -0.4], [-0.7, -1.05], [-0.24, -1.5]]), -0.12, 0);
            for (const y of [-1.2, -0.62]) p.line(ink, 0.05, [-0.6 + Math.abs(y + 1) * 0.2, y], [0.6 - Math.abs(y + 1) * 0.2, y]);
            for (let i = -2; i <= 2; i++) p.at(i * 0.24, -0.92, 1, (q) => q.form(ink, fishPath(0.13), 0));
            return;
          }
          const salon: Salon = {
            pen: p,
            look,
            hero,
            k: Math.floor(trimRoll * 30),
            wood,
            steel: lerpColor(ink, pale, 0.78),
            helper: (k, px, py, pose, held, change = {}, size = 1, mirror = false) => {
              const wear = { ...wearOf(look, nicheAt(row, col, k + 1), stone, colors.map((color) => toned(look, color, night ? 0.56 : 0.46))), sleeve: 0.45, ...change };
              if (change.legs !== 'shorts') Object.assign(wear, { legs: 'skirt', low: wear.top });
              const boy = scene === SCENES[9];
              p.at(px, py, HELPER * size, (q) => drawPerson(q, wear, pose, {
                held,
                head: boy ? leafCrown(hero.greens) : undefined,
                back: boy ? (r) => r.blob(near(look, 4, 0.46), [[-0.1, 0], [0.1, 0], [0.24, 0.62], [0, 0.7], [-0.24, 0.62]]) : undefined,
              }), 0, mirror, 0.016);
            },
          };
          scene(salon);
        }, 0, flip < 0.5);
      }
    }
    ctx.restore();
  },
};
