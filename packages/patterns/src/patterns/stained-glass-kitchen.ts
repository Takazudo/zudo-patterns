import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'paneSize', label: 'Pane Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'glassTones', label: 'Glass Tones', min: 3, max: 7, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'cooks', label: 'Cooks', min: 0.6, max: 1, step: 0.05, defaultValue: 1 },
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
    drawHead(head, wear, face, mood);
    extra.head?.(head);
  }, lean, false, 0.13);
  arm(1);
}

// ── The plane ─────────

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}
const STAND: Pose = { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.15, -0.45], [0.15, -0.45]], feet: [[-0.06, 0], [0.06, 0]], face: 0 };

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** The strong tones of a picture, with a grey step for each when there is one colour only */
interface Tones {
  line: string;
  white: string;
  red: string;
  gold: string;
  blue: string;
  green: string;
  plum: string;
  coral: string;
  bright: readonly string[];
}
function tonesOf(look: Look): Tones {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const [red, gold, blue, green, plum, coral] = single
    ? [by(0.45), by(0.86), by(0.3), by(0.6), by(0.38), by(0.74)]
    : [near(look, 4, 0.5), near(look, 44, 0.7), near(look, 210, 0.42), near(look, 155, 0.48), near(look, 300, 0.44), near(look, 18, 0.66)];
  return {
    line: lerpColor(ink, single ? ink : near(look, 230, 0.2), 0.25),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    red, gold, blue, green, plum, coral,
    bright: [red, gold, blue, coral, green, plum],
  };
}
/** A person or an animal at a place of the plane */
const put = (pen: Pen, x: number, y: number, size: number, draw: (pen: Pen) => void, mirror = false, turn = 0) => pen.at(x, y, size, draw, turn, mirror, 0.024);

/** A small friendly face for things: eyes, cheeks and a mouth around (x, y) */
function thingFace(pen: Pen, on: string, x: number, y: number, size: number, mood: 'smile' | 'laugh' | 'sleep' | 'open' | 'wink' | 'cross' = 'smile') {
  const { look } = pen;
  const line = distinct(on, [look.ink, look.pale], 90);
  for (const s of [-1, 1]) {
    const ex = x + s * size * 0.42;
    if (mood === 'laugh') pen.arc(line, size * 0.11, ex, y + size * 0.08, size * 0.15, Math.PI * 1.1, TAU - 0.3);
    else if (mood === 'sleep') pen.arc(line, size * 0.11, ex, y - size * 0.06, size * 0.15, 0.3, Math.PI - 0.3);
    else if (mood === 'wink' && s > 0) pen.line(line, size * 0.11, [ex - size * 0.14, y], [ex + size * 0.14, y - size * 0.03]);
    else pen.disc(line, ex, y, size * 0.11, size * 0.14);
    if (mood === 'cross') pen.line(line, size * 0.1, [ex - s * size * 0.2, y - size * 0.18], [ex + s * size * 0.16, y - size * 0.32]);
    pen.disc(withAlpha(look.single ? look.ink : near(look, 5, 0.6), look.single ? 0.2 : 0.55), x + s * size * 0.72, y + size * 0.26, size * 0.15, size * 0.1);
  }
  if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(x - size * 0.2, y + size * 0.2);
    c.quadraticCurveTo(x, y + size * 0.26, x + size * 0.2, y + size * 0.2);
    c.quadraticCurveTo(x, y + size * 0.62, x - size * 0.2, y + size * 0.2);
  }, 0);
  else if (mood === 'open') pen.disc(line, x, y + size * 0.34, size * 0.11, size * 0.14);
  else if (mood === 'cross') pen.arc(line, size * 0.1, x, y + size * 0.48, size * 0.16, Math.PI * 1.2, Math.PI * 1.8);
  else pen.arc(line, size * 0.1, x, y + size * 0.14, size * 0.18, 0.2 * Math.PI, 0.8 * Math.PI);
}

// ── Arched windows, W wide, standing on y = 0 ─────────

const [W, H, BAND, LEAD] = [0.88, 1.36, 0.1, 0.026];
/** Two arcs that meet at the top. `lean` 0 is a round arch, W / 2 a pointed one */
interface Arch {
  lean: number;
  radius: number;
  spring: number;
  top: number;
}
function archOf(lean: number): Arch {
  const radius = W / 2 + lean;
  const rise = Math.sqrt(radius * radius - lean * lean);
  return { lean, radius, spring: H - rise, top: Math.acos(lean / radius) };
}
const traceArch = ({ lean, radius, spring }: Arch, inset: number) => (c: Ctx) => {
  const r = radius - inset;
  const top = Math.acos(lean / r);
  const w = W / 2 - inset;
  c.moveTo(-w, -inset);
  c.lineTo(-w, -spring);
  c.arc(lean, -spring, r, Math.PI, Math.PI + top);
  c.arc(-lean, -spring, r, -top, 0);
  c.lineTo(w, -inset);
  c.closePath();
};
/** A place along the left half, from the sill to the top */
function archAt({ lean, radius, spring }: Arch, along: number, inset: number): Dot {
  if (along < spring) return [-W / 2 + inset, -along];
  return polar(radius - inset, Math.PI + (along - spring) / radius, lean, -spring);
}

const BORDERS = 6;
function borderPiece(pen: Pen, kind: number, i: number, [a, b, c, d]: readonly [Dot, Dot, Dot, Dot], tones: readonly string[], lead: string) {
  const tone = (at: number) => tones[wrap(at, tones.length)];
  const quad = (color: string) => pen.poly(color, [a, b, c, d], 0);
  const middle = between(between(a, b, 0.5), between(d, c, 0.5), 0.5);
  const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
  if (kind === 0) quad(tone(i));
  else if (kind === 1) {
    quad(tone(0));
    pen.form(tone(1 + (i % 2)), (k) => {
      k.moveTo(...a);
      k.lineTo(...b);
      k.lineTo(...between(d, c, 0.5));
      k.closePath();
    }, LEAD * 0.7, lead);
  } else if (kind === 2) {
    quad(tone(0));
    pen.form(tone(1 + (i % 2)), (k) => k.arc(...middle, BAND * 0.3, 0, TAU), LEAD * 0.7, lead);
  } else if (kind === 3) {
    quad(tone(i % 2));
    pen.form(tone(2), (k) => {
      for (const at of [between(a, b, 0.5), between(b, c, 0.5), between(c, d, 0.5), between(d, a, 0.5)]) k.lineTo(...at);
      k.closePath();
    }, LEAD * 0.7, lead);
  } else if (kind === 4) {
    quad(tone(0));
    pen.poly(tone(1), [a, b, c], 0);
    pen.line(lead, LEAD * 0.7, a, c);
  } else {
    quad(tone(0));
    for (const s of [-1, 1]) pen.form(tone(1), (k) => k.ellipse(...between(middle, s < 0 ? b : c, 0.32), BAND * 0.38, BAND * 0.17, turn + s * 0.6, 0, TAU), LEAD * 0.5, lead);
  }
  pen.line(lead, LEAD * 0.8, b, c);
}

// scheme-mode: semantic — bg tints the stone and the clear panes, foregrounds for the glass
export const stainedGlassKitchen: PatternGenerator = {
  name: 'stained-glass-kitchen',
  displayName: 'Stained Glass Kitchen',
  description:
    'The cook in the old window has been hungry since the year it was made. The soup is ruby, the hero of the next window has turned into a ladle, a fish swims from pane to pane, and the sun warms the bread.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const paneSize = getParam(options, paramDefs, 'paneSize');
    const glassTones = getParam(options, paramDefs, 'glassTones');
    const cooks = getParam(options, paramDefs, 'cooks');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const tones = tonesOf(look);
    const { line, white, red, gold, blue, green, plum, coral } = tones;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.312, 88);
    const own = forkRand(rand);
    const [slideX, slideY, firstScene, firstBorder, firstTone] = rolls(own, 5);
    const cellAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);
    const { pen, hx, hy } = openScene(options, ctx, look, unit, LEAD);
    const by = (level: number) => lerpColor(ink, pale, level);

    const [colW, rowH] = [1.06, 1.6];
    const [offX, offY] = [(slideX - 0.5) * colW, (slideY - 0.5) * 0.7 + 0.72];
    const lead = lerpColor(ink, bg, night ? 0.04 : 0.03);
    const stone = single ? by(night ? 0.26 : 0.3) : night ? lerpColor(ink, bg, 0.62) : lerpColor(toned(look, blue, 0.36), bg, 0.22);
    const glass = [blue, gold, red, green, plum, coral, lerpColor(blue, green, 0.5)].slice(0, glassTones);
    const ruby = single ? by(0.5) : lerpColor(red, plum, 0.22);
    /** Glass with the sun behind it */
    const lit = (color: string, clear: number) => lerpColor(color, white, night ? clear * 0.62 : clear);

    pen.flat(stone, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    const rows = repeats(offY, rowH, hy, 1.5).filter((row) => offY + row * rowH > -hy - 0.1);
    for (const row of rows) {
      // Large stones
      const y0 = offY + row * rowH;
      for (let k = 0; k < 4; k++) {
        const y = y0 - 1.4 + k * 0.4;
        pen.line(lerpColor(stone, night ? pale : ink, 0.16), 0.014, [-hx - 0.1, y], [hx + 0.1, y]);
        for (const i of repeats(offX + (k % 2) * 0.265, 0.53, hx)) pen.line(lerpColor(stone, night ? pale : ink, 0.16), 0.014, [offX + (k % 2) * 0.265 + i * 0.53, y], [offX + (k % 2) * 0.265 + i * 0.53, y + 0.4]);
      }
    }

    for (const row of rows) {
      const y0 = offY + row * rowH;
      const slide = offX + wrap(row, 2) * colW * 0.5;
      for (const col of repeats(slide, colW, hx, 1)) {
        const place = col + row * 3;
        const scene = wrap(place + Math.floor(firstScene * 8), 8);
        const roll = rolls(cellAt(row, col), 5);
        const flip = scene !== 2 && scene !== 3 && roll[0] < 0.5;
        const arch = archOf([0, W / 2, 0.16][wrap(col + row, 3)]);
        const hue = (at: number) => glass[wrap(at + Math.floor(firstTone * 7), glass.length)];
        // The fish needs the same water on both sides
        const main = scene === 2 || scene === 3 ? blue : scene === 4 ? gold : hue(place);
        const back = [lit(main, 0.52), lit(main, 0.68), lit(main, 0.36)];

        // ── A small round window with something to eat ─────────
        pen.at(slide + (col + 0.5) * colW, y0 - H + 0.03, 0.135, (p) => {
          const kind = wrap(place, 4);
          p.ball(lead, 0, 0, 1.16, 1.16, 0, 0);
          p.form(lit(hue(place + 3), 0.4), (c) => c.arc(0, 0, 1, 0, TAU), 0.1, lead);
          if (kind === 0 || kind === 2) {
            // A slice of lemon, or of tomato
            const tone = kind ? red : gold;
            p.form(tone, (c) => c.arc(0, 0, 0.76, 0, TAU), 0.12, lead);
            for (let i = 0; i < 6; i++) p.poly(lerpColor(tone, white, 0.55), [polar(0.14, i * 1.047 + 0.52), polar(0.58, i * 1.047 + 0.2), polar(0.58, i * 1.047 + 0.84)], 0.05);
          } else if (kind === 1) {
            p.blob(white, [[-0.7, -0.1], [-0.3, -0.7], [0.4, -0.6], [0.72, 0], [0.4, 0.6], [-0.4, 0.66]], 0.12);
            p.ball(gold, 0.04, 0, 0.32, 0.32, 0, 0.12);
          } else {
            p.line(green, 0.12, [-0.3, 0.2], [0.1, -0.7], [0.36, 0.3]);
            for (const [x, y] of [[-0.34, 0.26], [0.36, 0.34]] as const) p.ball(red, x, y, 0.32, 0.32, 0, 0.12);
          }
        });

        pen.at(slide + col * colW, y0, 1, (p) => {
          p.form(lerpColor(stone, pale, night ? 0.24 : 0.3), traceArch(arch, -0.045), 0.014, lead);
          p.box(lerpColor(stone, pale, night ? 0.24 : 0.3), -W / 2 - 0.09, -0.01, W + 0.18, 0.09, 0.012, 0.014);
          p.form(lead, traceArch(arch, 0), 0);
          const inner = traceArch(arch, BAND);

          // ── Border ─────────
          const border = wrap(place + Math.floor(firstBorder * BORDERS), BORDERS);
          const other = [hue(place + 2), hue(place + 4), lit(hue(place + 1), 0.55)];
          const third = other[2];
          const set = [third, distinct(third, [other[0], other[1], line], 60), distinct(third, [other[1], gold, line], 60)];
          const long = arch.spring + arch.radius * arch.top;
          const pieces = Math.max(6, Math.round(long / (0.125 * paneSize)));
          p.clip(traceArch(arch, 0.012), () => {
            for (const side of [false, true]) p.at(0, 0, 1, (q) => q.clip((c) => c.rect(-1, -2, 1.001, 2.1), () => {
              for (let i = 0; i < pieces; i++) {
                const [a, b] = [(i / pieces) * long, ((i + 1) / pieces) * long];
                borderPiece(q, border, i, [archAt(arch, a, 0), archAt(arch, b, 0), archAt(arch, b, BAND), archAt(arch, a, BAND)], set, lead);
              }
            }), 0, side);
            const across = Math.max(4, Math.round(W / (0.14 * paneSize)));
            for (let i = 0; i < across; i++) {
              const [a, b] = [mix(-W / 2, W / 2, i / across), mix(-W / 2, W / 2, (i + 1) / across)];
              borderPiece(p, border, i, [[a, 0], [b, 0], [b, -BAND], [a, -BAND]], set, lead);
            }
          });
          p.stroke(lead, LEAD, traceArch(arch, 0.012));

          // ── Clear panes behind the scene ─────────
          p.clip(inner, () => {
            p.flat(back[0], -W, -H - 0.1, W * 2, H + 0.2);
            const [fx, fy] = scene === 4 ? [0, -0.95] : [0, -0.6];
            const rays = Math.max(6, Math.round(6 / paneSize) * 2);
            const ring = 0.36 * paneSize;
            for (let i = 0; i < rays; i++) {
              const [a, b] = [((i + 0.5) / rays) * TAU, ((i + 1.5) / rays) * TAU];
              p.facet(back[i % 2], polar(ring, a, fx, fy), polar(1.6, a, fx, fy), polar(1.6, b, fx, fy), polar(ring, b, fx, fy));
              p.facet(back[i % 2 ? 0 : 2], [fx, fy], polar(ring * 1.02, a, fx, fy), polar(ring * 1.02, b, fx, fy));
            }
            for (let i = 0; i < rays; i++) p.line(lead, LEAD * 0.6, polar(i % 2 ? ring : 0, ((i + 0.5) / rays) * TAU, fx, fy), polar(1.6, ((i + 0.5) / rays) * TAU, fx, fy));
            p.arc(lead, LEAD * 0.6, fx, fy, ring, 0, TAU);
            if (scene !== 2 && scene !== 3) for (let i = 0; i < 4; i++) p.box([lit(hue(place + 5), 0.3), lit(hue(place + 5), 0.7)][i % 2], -0.36 + i * 0.18, -0.24, 0.18, 0.16, 0, LEAD * 0.7);
          });

          const cook = (salt: number, x: number, size: number, pose: Pose, held: Extras['held'] = undefined, mirror = false, y = -BAND - 0.045, chest?: Extras['chest']) => {
            if (salt > 0 && roll[salt] > cooks) return;
            const wear = wearOf(look, wearAt(row, col, salt), back[0], [red, blue, green, plum]);
            put(p, x, y, size, (q) => drawPerson(q, { ...wear, top: distinct(back[0], [white, line], 24), trim: distinct(white, [[red, blue, plum][wrap(place + salt, 3)], line], 70), cloth: 1, legs: 'trousers', low: distinct(back[0], [[line, plum, red, blue][wrap(place + salt, 4)], line, white], 60), build: salt ? wear.build : 1.32 }, pose, { held, chest, head: (h) => drawHat(h, 'baker', white, true) }), mirror);
          };

          p.clip(inner, () => {
            if (scene === 0) {
              // Hungry since the year it was made
              cook(0, 0.02, 0.92, { hip: [0, -0.46], neck: [0, -0.77], hands: [[-0.24, -0.86], [0.2, -0.56]], feet: [[-0.09, 0], [0.09, 0]], face: 0, mood: 'puff', arms: [-1, -1] }, [(h) => {
                h.limb(gold, [[0.02, 0.14], [-0.01, -0.16]], [0.018, 0.018]);
                h.ball(gold, -0.02, -0.22, 0.06, 0.085);
              }, null]);
              p.box(plum, -0.27, -0.42, 0.54, 0.31, [0.02, 0.02, 0.1, 0.1]);
              p.box(gold, -0.27, -0.3, 0.54, 0.07);
              p.ball(plum, 0, -0.42, 0.3, 0.085);
              p.ball(ruby, 0, -0.425, 0.24, 0.055);
              for (const [x, y, k] of [[-0.08, -0.43, 0.03], [0.09, -0.41, 0.022]] as const) p.disc(lerpColor(ruby, white, 0.5), x, y, k, k * 0.6);
              for (const s of [-1, 1]) p.limb(gold, [[s * 0.28, -0.34], [s * 0.34, -0.31], [s * 0.28, -0.26]], [0.018, 0.018, 0.018]);
            } else if (scene === 1) {
              // The hero of this window has turned into a ladle
              p.box(lit(plum, 0.35), -0.17, -0.3, 0.34, 0.2, 0.01);
              p.box(lit(plum, 0.6), -0.21, -0.34, 0.42, 0.06, 0.01);
              p.limb(gold, [[0, -0.36], [0, -0.66]], [0.04, 0.034]);
              p.limb(gold, [[-0.02, -0.56], [-0.15, -0.6], [-0.12, -0.46]], [0.022, 0.022, 0.022]);
              p.limb(gold, [[0.02, -0.56], [0.15, -0.6], [0.23, -0.74]], [0.022, 0.022, 0.022]);
              p.poly(red, [[-0.09, -0.6], [0.09, -0.6], [0.11, -0.42], [-0.11, -0.42]]);
              p.ball(gold, 0, -0.84, 0.22, 0.2);
              p.ball(lerpColor(gold, white, 0.4), 0, -0.84, 0.16, 0.145);
              thingFace(p, lerpColor(gold, white, 0.4), 0, -0.82, 0.16, 'wink');
              p.at(0, -0.9, 0.15, (h) => drawHat(h, 'baker', white, true), 0, false, 0.16);
              cook(1, -0.24, 0.5, { ...STAND, face: 1, hands: [[0.2, -0.88], [0.16, -0.8]], mood: 'open' });
              cook(2, 0.26, 0.46, { ...STAND, face: -1, hands: [[-0.14, -0.5], [0.12, -0.46]], mood: 'laugh' });
            } else if (scene === 2 || scene === 3) {
              // Water below, and a fish that does not mind the wall
              for (let i = 0; i < 3; i++) p.form([lit(blue, 0.22), lit(green, 0.4), lit(blue, 0.05)][i], (c) => {
                c.moveTo(-0.6, 0);
                for (let k = 0; k <= 12; k++) c.lineTo(-0.6 + k * 0.1, -0.4 + i * 0.1 + (k % 2 ? 0.03 : -0.02));
                c.lineTo(0.6, 0);
                c.closePath();
              }, LEAD * 0.7, lead);
              const fish = coral;
              p.at(scene === 2 ? colW / 2 : -colW / 2, -0.62, 1, (f) => {
                f.poly(lit(red, 0.05), [[-0.4, 0], [-0.66, -0.24], [-0.6, 0], [-0.66, 0.24]]);
                f.poly(lit(gold, 0.1), [[-0.3, -0.14], [-0.16, -0.36], [0.16, -0.36], [0.26, -0.18]]);
                f.poly(lit(gold, 0.1), [[-0.2, 0.18], [-0.1, 0.34], [0.1, 0.32], [0.12, 0.18]]);
                const body = (c: Ctx) => {
                  c.moveTo(-0.46, 0);
                  c.bezierCurveTo(-0.2, -0.36, 0.4, -0.32, 0.56, 0);
                  c.bezierCurveTo(0.4, 0.32, -0.2, 0.36, -0.46, 0);
                  c.closePath();
                };
                f.form(fish, body);
                f.clip(body, () => {
                  for (let i = 0; i < 5; i++) f.form([gold, lit(red, 0.1), white, fish, gold][i], (c) => {
                    c.moveTo(-0.5 + i * 0.14, -0.4);
                    c.quadraticCurveTo(-0.38 + i * 0.14, 0, -0.5 + i * 0.14, 0.4);
                    c.lineTo(-0.36 + i * 0.14, 0.4);
                    c.quadraticCurveTo(-0.24 + i * 0.14, 0, -0.36 + i * 0.14, -0.4);
                    c.closePath();
                  }, LEAD * 0.7, lead);
                });
                f.ball(white, 0.36, -0.07, 0.055);
                f.disc(ink, 0.375, -0.07, 0.026);
                f.curve(lead, 0.022, [[0.53, 0.04], [0.46, 0.08], [0.4, 0.05]]);
              });
              if (scene === 2) cook(0, -0.19, 0.72, { ...STAND, hip: [-0.03, -0.45], neck: [0.0, -0.76], face: 1, hands: [[0.16, -0.94], [0.24, -0.8]], feet: [[-0.09, 0], [0.09, 0]], mood: 'open' });
              else cook(0, 0.2, 0.72, { ...STAND, face: -1, hands: [[-0.2, -0.38], [0.14, -0.5]], mood: 'laugh' }, [(h) => {
                h.limb(line, [[0.03, 0], [-0.12, 0.02]], [0.02, 0.02]);
                h.poly(line, [[-0.44, 0], [-0.12, 0], [-0.17, 0.09], [-0.39, 0.09]]);
              }, null]);
            } else if (scene === 4) {
              // The sun warms the bread
              p.at(0, -0.95, 0.14, (s) => {
                for (let i = 0; i < 12; i++) s.poly(i % 2 ? coral : gold, [polar(1, (i / 12) * TAU - 0.2), polar(i % 2 ? 1.5 : 1.85, (i / 12) * TAU), polar(1, (i / 12) * TAU + 0.2)]);
                s.ball(lit(gold, 0.18), 0, 0, 1.05);
                thingFace(s, gold, 0, 0.05, 0.9, 'smile');
              }, 0, false, 0.15);
              p.box(lit(plum, 0.2), -0.3, -0.31, 0.38, 0.05);
              for (const x of [-0.26, 0.0]) p.box(lit(plum, 0.2), x, -0.27, 0.045, 0.17);
              const crust = single ? by(0.62) : near(look, 32, 0.6);
              p.blob(crust, [[-0.29, -0.33], [-0.31, -0.45], [-0.2, -0.54], [0, -0.54], [0.09, -0.45], [0.07, -0.33]]);
              for (const x of [-0.2, -0.1, 0]) p.limb(lerpColor(crust, white, 0.55), [[x - 0.02, -0.41], [x + 0.03, -0.51]], [0.014, 0.014], 0.012);
              cook(0, 0.2, 0.74, { ...STAND, face: -1, hands: [[-0.2, -0.74], [-0.17, -0.64]], mood: 'sleep' });
            } else if (scene === 5) {
              // Not to share
              const pear = lit(lerpColor(gold, green, 0.28), 0.24);
              p.blob(pear, [[0.1, -1.02], [0.2, -0.92], [0.24, -0.66], [0.36, -0.42], [0.28, -0.16], [0.08, -0.11], [-0.12, -0.17], [-0.2, -0.42], [-0.06, -0.66], [0, -0.92]]);
              p.curve(lead, LEAD * 0.7, [[0.1, -1.0], [0.04, -0.6], [0.1, -0.12]]);
              p.curve(lead, LEAD * 0.7, [[-0.16, -0.46], [0.08, -0.4], [0.34, -0.46]]);
              p.limb(plum, [[0.1, -1.01], [0.15, -1.12]], [0.018, 0.014]);
              p.blob(green, [[0.13, -1.06], [0.24, -1.12], [0.33, -1.05], [0.24, -1.0]]);
              thingFace(p, pear, 0.12, -0.56, 0.2, 'smile');
              cook(0, -0.2, 0.76, { hip: [-0.02, -0.44], neck: [0.05, -0.75], hands: [[0.24, -0.66], [0.26, -0.52]], feet: [[-0.1, 0], [0.08, 0]], face: 1, mood: 'laugh' });
            } else if (scene === 6) {
              // An onion, and panes full of tears
              cook(0, 0, 0.92, { ...STAND, hands: [[-0.1, -0.5], [0.13, -0.5]], mood: 'puff' }, [null, (h) => {
                const onion = single ? by(0.66) : near(look, 34, 0.62);
                for (const x of [-0.08, 0, 0.08]) h.limb(green, [[-0.13, -0.1], [-0.13 + x * 0.7, -0.2], [-0.13 + x * 1.6, -0.27]], [0.02, 0.018, 0.006]);
                h.blob(onion, [[-0.13, -0.15], [0.02, -0.07], [0.05, 0.05], [-0.04, 0.14], [-0.22, 0.14], [-0.31, 0.05], [-0.28, -0.07]]);
                h.curve(lead, 0.016, [[-0.29, 0.0], [-0.13, 0.05], [0.03, 0.0]]);
                h.curve(lead, 0.016, [[-0.27, 0.09], [-0.13, 0.12], [0.01, 0.09]]);
              }]);
              for (const s of [-1, 1]) for (const [x, y, k] of [[0.16, -0.78, 0.028], [0.25, -0.62, 0.036], [0.3, -0.42, 0.042]] as const) p.limb(blue, [[s * x, y - k * 2], [s * x, y]], [0.004, k], LEAD * 0.7);
              for (const s of [-1, 1]) p.ball(lit(blue, 0.3), s * 0.24, -0.13, 0.16, 0.03);
            } else {
              // A pot for everybody
              const pot = lit(red, 0.05);
              p.limb(pot, [[-0.1, -0.72], [-0.24, -0.76], [-0.29, -0.9]], [0.07, 0.04, 0.03]);
              p.limb(gold, [[0.14, -0.88], [0.3, -0.84], [0.27, -0.66], [0.13, -0.66]], [0.022, 0.024, 0.024, 0.022]);
              p.ball(pot, 0.02, -0.75, 0.19, 0.17);
              p.form(gold, (c) => {
                c.moveTo(-0.16, -0.8);
                c.quadraticCurveTo(0.02, -1.02, 0.19, -0.8);
                c.closePath();
              });
              p.ball(plum, 0.02, -0.94, 0.035);
              for (const [x, y] of [[-0.06, -0.72], [0.09, -0.72], [0.02, -0.66]] as const) p.ball(white, x, y, 0.03, 0.03, 0, 0.014);
              cook(1, -0.2, 0.56, { ...STAND, face: 1, hands: [[0.13, -0.86], [0.22, -0.8]], mood: 'puff' });
              cook(2, 0.2, 0.56, { ...STAND, face: -1, hands: [[-0.08, -0.84], [-0.18, -0.8]], mood: 'laugh' });
            }
            // Daylight in the glass
            p.facet(withAlpha(white, night ? 0.1 : 0.2), [-0.5, -0.72], [-0.02, -1.36], [0.14, -1.36], [-0.5, -0.5]);
            p.facet(withAlpha(white, night ? 0.1 : 0.2), [0.5, -0.62], [0.5, -0.54], [0.02, 0.1], [-0.04, 0.1]);
          });
          p.stroke(lead, LEAD * 1.2, inner);
        }, 0, flip);
      }
    }
    ctx.restore();
  },
};
