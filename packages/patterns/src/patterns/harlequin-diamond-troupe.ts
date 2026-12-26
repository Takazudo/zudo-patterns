import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'diamondSize', label: 'Diamond Size', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'suits', label: 'Suits (one with the wall to all their own)', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'acts', label: 'Acts (few players to a full troupe)', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top' | 'crown' | 'paper';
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
  } else if (hat === 'crown') {
    pen.poly(color, [[-0.86, -0.5], [-1, -1.5], [-0.5, -1.04], [0, -1.66], [0.5, -1.04], [1, -1.5], [0.86, -0.5]]);
    for (const x of [-1, 0, 1]) pen.disc(light(look, color, 0.6), x, x ? -1.5 : -1.66, 0.14);
  } else if (hat === 'paper') {
    pen.poly(color, [[-1.4, -0.5], [0, -1.8], [1.4, -0.5]]);
    pen.facet(deep(look, color, 0.14), [0, -1.8], [1.4, -0.5], [0.2, -0.5]);
    pen.poly(light(look, color, 0.5), [[-1.4, -0.42], [-1.15, -0.8], [1.15, -0.8], [1.4, -0.42]]);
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

// ── Stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Half of the picture, in drawing units */
  halfX: number;
  halfY: number;
  /** Line colour with a little of the palette */
  line: string;
  /** Strong colours at one brightness, for clothes and things */
  paints: string[];
}

/** Moves the origin to the middle of the picture and scales to drawing units. The pattern calls `ctx.restore()`. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): Stage {
  const { width, height } = options;
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
  return {
    pen: new Pen(ctx, look, unit, rim),
    look,
    halfX: width / 2 / unit,
    halfY: height / 2 / unit,
    line: lerpColor(look.ink, colors[0], 0.06),
    paints: colors.map((color) => toned(look, color, look.night ? 0.6 : 0.52)),
  };
}

// ── Animals on four legs. They look to the right and stand on y = 0; the back is about 0.5 high. ─────────

interface Beast {
  kind: 'dog' | 'cat' | 'cow' | 'sheep' | 'goat' | 'horse' | 'pig';
  coat: string;
  mark: string;
  belly: string;
  /** Ears, muzzle, hooves */
  dark: string;
  patches?: boolean;
}
type BeastPose = 'stand' | 'walk' | 'run' | 'sit' | 'lie';

function beastHead(pen: Pen, { kind, coat, mark, belly, dark, patches }: Beast, mood: 'calm' | 'happy' | 'sleep') {
  const { look } = pen;
  const eyeOn = (base: string) => distinct(base, [look.ink, look.pale], 90);
  if (kind === 'cat') {
    for (const [x, c] of [[-0.6, patches ? mark : coat], [0.55, coat]] as const) pen.poly(c, [[x - 0.4, -0.42], [x + (x < 0 ? -0.12 : 0.14), -1.32], [x + 0.42, -0.62]]);
    pen.ball(coat, 0, 0, 1.04, 0.86);
    if (patches) pen.clip((c) => c.ellipse(0, 0, 1.02, 0.84, 0, 0, TAU), () => pen.disc(mark, -0.62, -0.5, 0.6, 0.6));
    pen.disc(belly, 0.16, 0.34, 0.46, 0.34);
    for (const x of [-0.26, 0.6]) {
      if (mood === 'calm') pen.disc(eyeOn(coat), x, -0.08, 0.13, 0.19);
      else pen.arc(eyeOn(coat), 0.1, x, mood === 'happy' ? 0.04 : -0.12, 0.18, mood === 'happy' ? Math.PI * 1.1 : 0.1 * Math.PI, mood === 'happy' ? Math.PI * 1.9 : 0.9 * Math.PI);
    }
    pen.disc(dark, 0.18, 0.16, 0.12, 0.09);
    pen.curve(eyeOn(belly), 0.07, [[-0.06, 0.32], [0.06, 0.42], [0.18, 0.26], [0.3, 0.42], [0.42, 0.32]]);
    for (const s of [-1, 1]) for (const k of [0, 1]) pen.line(eyeOn(coat), 0.04, [0.16 + s * 0.55, 0.3 + k * 0.14], [0.16 + s * 1.15, 0.2 + k * 0.28]);
    return;
  }
  const shape: Record<Exclude<Beast['kind'], 'cat'>, { skull: Dot[]; ear: Dot[]; nose: Dot; eye: Dot }> = {
    dog: { skull: [[-0.7, -0.3], [-0.2, -0.86], [0.45, -0.66], [0.75, -0.2], [1.5, -0.08], [1.62, 0.3], [1.1, 0.56], [0.2, 0.62], [-0.55, 0.42]], ear: [[-0.42, -0.62], [-0.1, -0.5], [-0.12, 0.3], [-0.5, 0.62], [-0.86, 0.2], [-0.76, -0.34]], nose: [1.54, -0.02], eye: [0.46, -0.2] },
    cow: { skull: [[-0.62, -0.42], [0, -0.78], [0.62, -0.56], [1.2, 0.1], [1.56, 0.44], [1.4, 0.92], [0.92, 0.92], [0.2, 0.5], [-0.5, 0.3]], ear: [[-0.3, -0.5], [-0.8, -0.86], [-1.24, -0.62], [-0.86, -0.22]], nose: [1.36, 0.5], eye: [0.5, -0.12] },
    sheep: { skull: [[-0.4, -0.4], [0.2, -0.62], [0.72, -0.34], [1.16, 0.22], [1.2, 0.62], [0.74, 0.76], [0, 0.44]], ear: [[0, -0.36], [-0.5, -0.3], [-0.86, 0.04], [-0.4, 0.08]], nose: [1.1, 0.34], eye: [0.5, -0.08] },
    goat: { skull: [[-0.44, -0.4], [0.1, -0.7], [0.62, -0.42], [1.24, 0.26], [1.22, 0.66], [0.7, 0.7], [0, 0.42]], ear: [[-0.1, -0.4], [-0.66, -0.36], [-0.98, 0.02], [-0.4, 0.04]], nose: [1.2, 0.36], eye: [0.44, -0.12] },
    horse: { skull: [[-0.6, -0.3], [-0.1, -0.7], [0.5, -0.5], [1.3, 0.3], [1.6, 0.74], [1.3, 1.06], [0.86, 0.94], [0.2, 0.52], [-0.5, 0.4]], ear: [[-0.3, -0.5], [-0.34, -1.2], [0.1, -0.64]], nose: [1.42, 0.66], eye: [0.38, -0.14] },
    pig: { skull: [[-0.7, -0.4], [0, -0.8], [0.6, -0.5], [1.1, -0.2], [1.36, 0], [1.34, 0.42], [1, 0.52], [0.2, 0.66], [-0.6, 0.4]], ear: [[-0.3, -0.7], [0.1, -1.1], [0.36, -0.36], [-0.1, -0.3]], nose: [1.3, 0.12], eye: [0.42, -0.2] },
  };
  const { skull, ear, nose, eye } = shape[kind];
  if (kind === 'cow' || kind === 'goat') for (const s of kind === 'cow' ? [0, 1] : [0]) pen.limb(lerpColor(look.pale, dark, 0.25), kind === 'cow' ? [[-0.2 + s * 0.36, -0.62], [-0.34 + s * 0.6, -1], [-0.1 + s * 0.34, -1.26]] : [[0, -0.6], [-0.3, -1.1], [-0.8, -1.3]], [0.15, 0.12, 0.04]);
  if (kind === 'pig') pen.blob(coat, ear);
  pen.blob(coat, skull);
  if (patches) pen.clip((c) => traceSmooth(c, skull), () => pen.disc(mark, -0.1, -0.3, 0.62, 0.7, 0.4));
  if (kind === 'cow' || kind === 'dog' || kind === 'horse' || kind === 'pig') pen.clip((c) => traceSmooth(c, skull), () => pen.disc(kind === 'pig' ? mark : belly, nose[0], nose[1] + 0.24, kind === 'pig' ? 0.26 : 0.56, 0.5));
  if (kind === 'sheep') for (const [x, y, r] of [[-0.3, -0.5, 0.36], [0.12, -0.7, 0.32], [-0.5, -0.1, 0.34]]) pen.ball(belly, x, y, r);
  if (kind !== 'pig') pen.blob(kind === 'dog' || kind === 'sheep' ? dark : coat, ear);
  if (kind === 'dog') pen.disc(look.ink, nose[0], nose[1], 0.2, 0.16);
  else pen.disc(lerpColor(dark, look.ink, 0.5), nose[0] - 0.1, nose[1], 0.09, 0.07);
  const face = eyeOn(patches && kind === 'cow' ? mark : coat);
  if (mood === 'calm') pen.disc(face, eye[0], eye[1], 0.12, 0.16);
  else pen.arc(face, 0.1, eye[0], eye[1] + (mood === 'happy' ? 0.08 : -0.06), 0.17, mood === 'happy' ? Math.PI * 1.1 : 0.1 * Math.PI, mood === 'happy' ? Math.PI * 1.9 : 0.9 * Math.PI);
  if (kind === 'dog') pen.curve(look.ink, 0.07, [[1.42, 0.26], [1.1, 0.36], [0.82, 0.26]]);
  if (kind === 'goat') pen.limb(belly, [[0.86, 0.7], [0.8, 1.2]], [0.16, 0.03]);
}

function drawBeast(pen: Pen, beast: Beast, pose: BeastPose, mood: 'calm' | 'happy' | 'sleep' = 'calm') {
  const { kind, coat, mark, belly, dark, patches } = beast;
  const heavy = kind === 'cow' || kind === 'horse' || kind === 'pig';
  const hoof = kind === 'cat' || kind === 'dog' ? belly : dark;
  const far = deep(pen.look, coat, 0.18);
  const thick = heavy ? 0.055 : 0.042;
  const leg = (color: string, points: readonly Dot[]) => {
    pen.limb(color, points, points.map((_, i) => thick * (i ? 0.82 : 1.5)));
    const [x, y] = points[points.length - 1];
    pen.ball(hoof, x + 0.018, y - 0.004, thick * 1.05, thick * 0.72);
  };
  const tail = (points: readonly Dot[]) => {
    if (kind === 'horse') pen.limb(mark, points, [0.04, 0.07, 0.05, 0.02]);
    else pen.limb(coat, points, kind === 'cat' ? [0.034, 0.034, 0.034, 0.026] : [0.03, 0.024, 0.018, kind === 'cow' ? 0.034 : 0.02]);
  };
  const head = (x: number, y: number, size: number, turn = 0) => pen.at(x, y, size, (h) => beastHead(h, beast, mood), turn, false, 0.1);
  const size = kind === 'cat' ? 0.15 : kind === 'cow' ? 0.15 : kind === 'horse' ? 0.15 : 0.145;
  const marks = (trace: (c: Ctx) => void) => {
    pen.clip(trace, () => {
      if (kind !== 'sheep') pen.disc(belly, 0, -0.16, 0.3, 0.08);
      if (patches) for (const [x, y, rx, ry] of [[-0.2, -0.46, 0.13, 0.1], [0.14, -0.36, 0.1, 0.12], [-0.04, -0.2, 0.08, 0.06]]) pen.disc(mark, x, y, rx, ry, 0.3);
    });
  };
  const wool = (points: readonly Dot[]) => {
    for (const [x, y] of points) pen.ball(belly, x, y, 0.1);
    for (const [x, y] of points) pen.disc(belly, x, y, 0.088);
  };
  if (pose === 'sit') {
    tail(kind === 'cat' ? [[-0.2, -0.06], [-0.36, -0.03], [-0.42, -0.16], [-0.34, -0.3]] : [[-0.2, -0.06], [-0.32, -0.1], [-0.38, -0.2], [-0.4, -0.28]]);
    leg(far, [[0.12, -0.4], [0.17, -0.2], [0.17, -0.03]]);
    const body: Dot[] = [[0.06, -0.62], [0.2, -0.5], [0.18, -0.24], [0.12, -0.02], [-0.18, 0], [-0.29, -0.12], [-0.2, -0.36], [-0.08, -0.56]];
    pen.blob(coat, body);
    marks((c) => traceSmooth(c, body));
    pen.curve(deep(pen.look, coat, 0.5), 0.014, [[-0.16, -0.24], [0, -0.2], [0.04, -0.04]]);
    leg(coat, [[0.1, -0.42], [0.1, -0.2], [0.09, -0.03]]);
    head(0.1, -0.7, size * 1.1);
    return;
  }
  if (pose === 'lie') {
    tail([[-0.34, -0.1], [-0.48, -0.05], [-0.58, -0.08], [-0.62, -0.16]]);
    const body: Dot[] = [[-0.38, -0.05], [-0.36, -0.2], [-0.12, -0.3], [0.2, -0.27], [0.36, -0.14], [0.34, 0], [-0.3, 0]];
    pen.blob(coat, body);
    if (kind === 'sheep') wool([[-0.28, -0.14], [-0.12, -0.24], [0.06, -0.26], [0.2, -0.18], [0, -0.12], [-0.14, -0.1]]);
    pen.clip((c) => traceSmooth(c, body), () => {
      if (patches) pen.disc(mark, -0.1, -0.24, 0.12, 0.08);
    });
    leg(coat, [[0.2, -0.06], [0.42, -0.03]]);
    head(0.36, mood === 'sleep' ? -0.14 : -0.32, size, mood === 'sleep' ? 0.2 : 0);
    return;
  }
  const strides: Record<'stand' | 'walk' | 'run', readonly (readonly Dot[])[]> = {
    stand: [[[-0.2, -0.26], [-0.18, -0.02]], [[0.24, -0.26], [0.26, -0.02]], [[-0.28, -0.3], [-0.29, 0]], [[0.18, -0.28], [0.17, 0]]],
    walk: [[[-0.2, -0.26], [-0.14, -0.12], [-0.08, -0.02]], [[0.22, -0.26], [0.32, -0.14], [0.36, -0.03]], [[-0.27, -0.3], [-0.31, -0.14], [-0.38, 0]], [[0.18, -0.28], [0.14, -0.14], [0.08, 0]]],
    run: [[[-0.24, -0.3], [-0.38, -0.2], [-0.52, -0.16]], [[0.24, -0.28], [0.4, -0.24], [0.54, -0.2]], [[-0.28, -0.3], [-0.36, -0.14], [-0.5, -0.06]], [[0.22, -0.28], [0.36, -0.16], [0.5, -0.08]]],
  };
  const [a, b, c1, d] = strides[pose];
  leg(far, a);
  leg(far, b);
  tail(kind === 'cat' ? [[-0.32, -0.42], [-0.46, -0.48], [-0.5, -0.64], [-0.44, -0.76]] : kind === 'dog' ? [[-0.32, -0.44], [-0.42, -0.5], [-0.48, -0.6], [-0.47, -0.7]] : [[-0.34, -0.46], [-0.42, -0.4], [-0.43, -0.28], [-0.42, -0.16]]);
  const body: Dot[] = kind === 'pig' || kind === 'cow' ? [[-0.36, -0.42], [-0.2, -0.54], [0.12, -0.52], [0.34, -0.5], [0.36, -0.3], [0.2, -0.17], [-0.16, -0.16], [-0.34, -0.24]] : [[-0.34, -0.4], [-0.2, -0.51], [0.1, -0.48], [0.32, -0.52], [0.34, -0.32], [0.2, -0.21], [-0.14, -0.23], [-0.32, -0.26]];
  if (kind === 'horse' || kind === 'goat') pen.limb(coat, [[0.24, -0.42], [0.36, -0.6], [0.42, -0.76]], [0.12, 0.09, 0.07]);
  pen.blob(coat, body);
  marks((c) => traceSmooth(c, body));
  if (kind === 'sheep') wool([[-0.28, -0.32], [-0.26, -0.44], [-0.12, -0.52], [0.04, -0.52], [0.2, -0.5], [0.28, -0.38], [0.18, -0.26], [0.02, -0.23], [-0.14, -0.24], [-0.02, -0.38], [0.12, -0.38], [-0.14, -0.38]]);
  leg(coat, c1);
  leg(coat, d);
  if (kind === 'horse') {
    pen.limb(mark, [[0.36, -0.88], [0.26, -0.7], [0.2, -0.52]], [0.04, 0.05, 0.02]);
    head(0.45, -0.82, size, 0.1);
  } else if (kind === 'goat') head(0.43, -0.82, size * 0.9);
  else head(0.4, kind === 'cat' ? -0.6 : -0.58, size);
}

// ── Poses for people ─────────

const starAt = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) {
    const [a, b] = polar(i % 2 ? r * inner : r, (i / points) * Math.PI + turn, x, y);
    if (i) c.lineTo(a, b);
    else c.moveTo(a, b);
  }
  c.closePath();
};
/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── The wall of diamonds. Every suit is cut from the same lattice, so the pattern runs on through the players. ─────────

/** A diamond is named by its middle, in half widths and half heights; `i + j` is even */
type Suit = (i: number, j: number) => string;
interface Lattice {
  w: number;
  h: number;
  ground: Suit;
}

/** All diamonds that touch an area, one path for each colour */
function paintDiamonds(pen: Pen, { w, h }: Lattice, suit: Suit, [x0, y0, x1, y1]: Area) {
  const paths = new Map<string, Dot[]>();
  for (let j = Math.floor((y0 * 2) / h) - 1; j <= Math.ceil((y1 * 2) / h) + 1; j++) for (let i = Math.floor((x0 * 2) / w) - 1; i <= Math.ceil((x1 * 2) / w) + 1; i++) {
    if (wrap(i + j, 2)) continue;
    const color = suit(i, j);
    const list = paths.get(color) ?? [];
    list.push([(i * w) / 2, (j * h) / 2]);
    paths.set(color, list);
  }
  const { ctx } = pen;
  // A hair larger, or the ground would shine through the joints
  const [a, b] = [w / 2 + 0.4 / pen.pixel, h / 2 + 0.6 / pen.pixel];
  for (const [color, dots] of paths) {
    ctx.beginPath();
    for (const [x, y] of dots) {
      ctx.moveTo(x, y - b);
      ctx.lineTo(x + a, y);
      ctx.lineTo(x, y + b);
      ctx.lineTo(x - a, y);
      ctx.closePath();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
}

// ── Players. A figure is measured from its hip; it is about 1.5 tall. ─────────

interface Figure {
  neck: Dot;
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** Which way elbows and knees bend */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  /** Lean of the head */
  nod?: number;
  face?: 0 | 1 | -1;
}
const FIGURES = {
  star: { neck: [0, -0.4], hands: [[-0.5, -0.62], [0.5, -0.62]], feet: [[-0.42, 0.62], [0.42, 0.62]], face: 0 },
  step: { neck: [0.05, -0.4], hands: [[-0.42, -0.3], [0.5, -0.5]], feet: [[-0.32, 0.64], [0.4, 0.5]], arms: [1, -1], legs: [1, -1] },
  bow: { neck: [0.34, -0.22], hands: [[0.62, 0.16], [-0.1, -0.5]], feet: [[-0.1, 0.7], [0.3, 0.66]], legs: [1, -1], nod: 0.5 },
  handstand: { neck: [0.03, 0.4], hands: [[-0.16, 0.86], [0.2, 0.86]], feet: [[-0.42, -0.56], [0.4, -0.52]], arms: [1, -1], legs: [-1, 1], face: 0, nod: 0 },
  leap: { neck: [0.12, -0.38], hands: [[-0.36, -0.62], [0.58, -0.56]], feet: [[-0.7, 0.14], [0.7, 0.1]], legs: [1, 1] },
  bridge: { neck: [0.34, 0.06], hands: [[0.56, 0.5], [0.68, 0.46]], feet: [[-0.34, 0.5], [-0.46, 0.46]], arms: [-1, -1], legs: [1, 1], nod: 0.7, face: 0 },
  juggle: { neck: [0, -0.4], hands: [[-0.36, -0.3], [0.36, -0.3]], feet: [[-0.2, 0.7], [0.2, 0.7]], arms: [-1, 1], face: 0 },
  lift: { neck: [0, -0.4], hands: [[-0.24, -0.9], [0.24, -0.9]], feet: [[-0.26, 0.68], [0.26, 0.68]], arms: [-1, 1], face: 0 },
  sit: { neck: [0, -0.4], hands: [[-0.42, -0.62], [0.46, -0.5]], feet: [[-0.2, 0.46], [0.24, 0.46]], legs: [-1, 1], face: 0 },
  point: { neck: [0, -0.41], hands: [[-0.16, -0.02], [0.6, -0.42]], feet: [[-0.06, 0.72], [0.28, 0.6]], arms: [1, 1], legs: [1, -1] },
  half: { neck: [-0.24, -0.33], hands: [[-0.68, -0.44], [0.17, -0.94]], feet: [[-0.34, 0.68], [0.12, 0.46]], arms: [1, 1], legs: [-1, 1], nod: -0.5, face: 0 },
} satisfies Record<string, Figure>;

/** A tapering limb as an outline */
const limbAt = (points: readonly Dot[], widths: readonly number[]) => (c: Ctx) => {
  const line = sampleLimb(points, widths, 6);
  const sides: [Dot, Dot][] = line.map(([x, y, w], i) => {
    const [a, b] = [line[Math.max(0, i - 1)], line[Math.min(line.length - 1, i + 1)]];
    const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
    return [polar(w, turn - Math.PI / 2, x, y), polar(w, turn + Math.PI / 2, x, y)];
  });
  for (const [i, [a]] of sides.entries()) if (i) c.lineTo(...a);
  else c.moveTo(...a);
  for (const [, b] of [...sides].reverse()) c.lineTo(...b);
  c.closePath();
};

interface Player {
  figure: Figure;
  x: number;
  y: number;
  size: number;
  mirror?: boolean;
  turn?: number;
  suit: Suit;
  wear: Wear;
  cap: number;
  colors: readonly [string, string, string];
  /** Only the shape, as a hole in the wall */
  hole?: string;
}

function drawPlayer(pen: Pen, lattice: Lattice, player: Player, line: string) {
  const { figure, x, y, size, mirror = false, turn = 0, suit, wear, cap, colors, hole } = player;
  const { look } = pen;
  const to = ([a, b]: Dot): Dot => {
    const mx = mirror ? -a : a;
    return [x + size * (mx * Math.cos(turn) - b * Math.sin(turn)), y + size * (mx * Math.sin(turn) + b * Math.cos(turn))];
  };
  const { neck, hands, feet, arms = [1, -1], legs = [1, -1] } = figure;
  const axis = Math.atan2(neck[0], -neck[1]);
  const along = (t: number, side: number): Dot => [neck[0] * t + Math.cos(axis) * side, neck[1] * t + Math.sin(axis) * side];
  const shapes: { points: Dot[]; widths: number[] }[] = [];
  for (const i of [0, 1] as const) {
    const s = i ? 1 : -1;
    const hip = along(0.02, s * 0.06);
    shapes.push({ points: [hip, elbow(hip, feet[i], 0.37, 0.36, legs[i]), feet[i]], widths: [0.1, 0.075, 0.05] });
    const shoulder = along(0.9, s * 0.09);
    shapes.push({ points: [shoulder, elbow(shoulder, hands[i], 0.28, 0.27, arms[i]), hands[i]], widths: [0.066, 0.058, 0.05] });
  }
  shapes.push({ points: [along(-0.1, 0), along(0.3, 0), along(0.86, 0), along(1, 0)], widths: [0.1, 0.108, 0.135, 0.07] });
  const world = shapes.map(({ points, widths }) => ({ points: points.map(to), widths: widths.map((w) => w * size) }));
  const traces = world.map(({ points, widths }) => limbAt(points, widths));
  const { ctx } = pen;
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(0.045, 2 / pen.pixel);
  ctx.strokeStyle = hole ?? line;
  for (const trace of traces) {
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  for (const [n, trace] of traces.entries()) {
    if (hole) {
      pen.form(hole, trace, 0);
      continue;
    }
    const xs = world[n].points.map(([a]) => a);
    const ys = world[n].points.map(([, b]) => b);
    const r = 0.16 * size;
    pen.clip(trace, () => paintDiamonds(pen, lattice, suit, [Math.min(...xs) - r, Math.min(...ys) - r, Math.max(...xs) + r, Math.max(...ys) + r]));
  }
  const place = (at: Dot, draw: (p: Pen) => void, own = 0) => pen.at(...to(at), size, draw, turn + (mirror ? -own : own), mirror);
  const lean = axis + (figure.nod ?? 0);
  if (hole) {
    place(neck, (p) => p.disc(hole, 0, -0.16, 0.145, 0.155), lean);
    return;
  }
  const gold = near(look, 46, 0.78);
  for (const i of [0, 1] as const) {
    const [a, b] = [shapes[i * 2].points[1], feet[i]];
    place(b, (p) => {
      // Curled shoes with a bell
      p.blob(colors[i], [[-0.055, -0.04], [0.05, -0.045], [0.12, 0.0], [0.2, -0.035], [0.17, 0.05], [0.04, 0.06], [-0.06, 0.05]], 0.022);
      p.ball(gold, 0.205, -0.05, 0.026, 0.026, 0, 0.012);
    }, Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.PI / 2);
    place(hands[i], (p) => p.ball(wear.skin, 0, 0, 0.056, 0.056, 0, 0.022));
  }
  place(neck, (p) => {
    // Collar in many folds
    p.form(look.pale, (c) => {
      for (let k = 0; k <= 16; k++) {
        const [cx, cy] = polar(k % 2 ? 0.13 : 0.18, (k / 16) * TAU);
        if (k) c.lineTo(cx, cy * 0.42);
        else c.moveTo(cx, cy * 0.42);
      }
      c.closePath();
    }, 0.022);
    p.at(0, -0.165, 0.135, (h) => {
      const face = figure.face ?? 1;
      drawHead(h, { ...wear, hat: 'none', hatColor: colors[0] }, face, 'smile');
      const shift = face ? 0.36 : 0;
      const mask = distinct(wear.skin, [colors[0], look.ink, look.pale], 90);
      h.form(mask, (c) => {
        c.moveTo(shift - 0.8, -0.3);
        c.quadraticCurveTo(shift, -0.12, shift + 0.72, -0.34);
        c.quadraticCurveTo(shift + 0.72, 0.3, shift + 0.28, 0.26);
        c.quadraticCurveTo(shift, 0.02, shift - 0.28, 0.26);
        c.quadraticCurveTo(shift - 0.78, 0.3, shift - 0.8, -0.3);
      }, 0.09);
      const eye = distinct(mask, [look.pale, look.ink], 100);
      for (const s of [-1, 1]) h.disc(eye, shift + s * (face ? 0.26 : 0.36), 0, 0.12, 0.1);
      const bell = (bx: number, by: number) => h.ball(gold, bx, by, 0.2, 0.2, 0, 0.08);
      if (cap === 0) for (const s of [-1, 1]) {
        h.limb(colors[s < 0 ? 0 : 1], [[s * 0.2, -0.8], [s * 1.0, -1.35], [s * 1.6, -0.7]], [0.56, 0.42, 0.1]);
        bell(s * 1.62, -0.55);
      } else if (cap === 1) {
        h.poly(colors[0], [[-0.95, -0.55], [0.1, -2.3], [0.95, -0.55]]);
        for (const [px, py] of [[0, -1.0], [0.06, -1.55]]) h.ball(look.pale, px, py, 0.17, 0.17, 0, 0.06);
      } else if (cap === 2) {
        h.blob(colors[1], [[-1.5, -0.6], [-0.9, -1.15], [0, -1.5], [0.9, -1.15], [1.5, -0.6], [0, -0.75]]);
        h.ball(look.pale, 0.5, -1.0, 0.22);
      } else {
        for (const [s, k] of [[-1, 0], [0, 1], [1, 2]]) h.limb(colors[k], [[s * 0.4, -0.7], [s * 0.75, -1.4], [s * 1.3 + (s ? 0 : 0.2), s ? -1.6 : -2.1]], [0.42, 0.34, 0.08]);
        for (const [px, py] of [[-1.36, -1.7], [0.24, -2.25], [1.36, -1.7]]) bell(px, py);
      }
    }, 0, false, 0.11);
  }, lean);
}

// ── Acts. The middle of an act is (0, 0). ─────────

interface Act {
  /** Draws a thing about the middle of the act */
  prop(draw: (pen: Pen) => void): void;
  look: Look;
  line: string;
  gold: string;
  paints: readonly string[];
  /** The k-th player; the 0th is always there, and so is one without whom the act falls over */
  play(k: number, figure: Figure, x: number, y: number, options?: { size?: number; mirror?: boolean; turn?: number; suit?: 'night' | 'wall'; hole?: boolean; needed?: boolean }): void;
  /** One loose diamond of the wall */
  loose(x: number, y: number, color: string, size?: number, turn?: number): void;
}
const hoop = ({ prop, paints, look, line }: Act, x: number, y: number, r: number, front: boolean) => prop((pen) => {
  // Half of a hoop, so that somebody fits through it
  const [from, to] = front ? [-Math.PI / 2, Math.PI / 2] : [Math.PI / 2, Math.PI * 1.5];
  const arc = (color: string, width: number, a: number, b: number) => pen.stroke(color, width, (c) => c.ellipse(x, y, r * 0.42, r, 0, a, b));
  arc(line, 0.105, from, to);
  for (let k = 0; k < 6; k++) arc(k % 2 ? look.pale : paints[0], 0.07, mix(from, to, k / 6), mix(from, to, (k + 1) / 6));
});
const globe = ({ prop, paints, look }: Act, x: number, y: number, r: number) => prop((pen) => {
  pen.ball(paints[0], x, y, r);
  pen.clip((c) => c.arc(x, y, r, 0, TAU), () => {
    pen.flat(look.pale, x - r, y - r * 0.24, r * 2, r * 0.48);
    for (let k = -3; k <= 3; k++) pen.form(paints[1 % paints.length], starAt(x + k * r * 0.4, y, r * 0.17), 0);
    pen.arc(light(look, paints[0], 0.5), r * 0.08, x, y, r * 0.78, Math.PI * 1.1, Math.PI * 1.5);
  });
});

const ACTS: readonly ((act: Act) => void)[] = [
  // One steps out of the curtain and leaves a hole
  (a) => {
    a.play(0, FIGURES.step, -0.36, -0.02, { hole: true });
    a.play(0, FIGURES.step, 0.3, 0.06, { suit: 'wall' });
  },
  // Two bend so far that they are a star
  (a) => {
    a.prop((p) => p.stroke(a.gold, 0.05, starAt(0, 0.02, 1.02, 5, 0.4)));
    a.play(0, FIGURES.half, -0.17, 0.05);
    a.play(1, FIGURES.half, 0.17, 0.05, { mirror: true, needed: true });
    a.prop((p) => p.form(a.gold, starAt(0, -0.93, 0.13), 0.02));
  },
  // On a ball, on two hands
  (a) => {
    globe(a, 0, 0.72, 0.27);
    a.play(0, FIGURES.handstand, 0, -0.4);
    a.play(2, FIGURES.point, -0.86, 0.12, { size: 0.86 });
  },
  // Through the hoop
  (a) => {
    hoop(a, 0.06, -0.06, 0.66, false);
    a.play(0, FIGURES.leap, 0, 0.02);
    hoop(a, 0.06, -0.06, 0.66, true);
    a.play(3, FIGURES.bow, 0.95, 0.2, { size: 0.8, mirror: true });
  },
  // The dog has only one diamond and is content
  (a) => {
    a.prop((q) => q.at(-0.56, 0.72, 1.12, (p) => {
      const ruff = a.paints[1 % a.paints.length];
      drawBeast(p, { kind: 'dog', coat: a.look.pale, mark: a.look.pale, belly: a.look.pale, dark: near(a.look, 28, 0.36) }, 'stand', 'happy');
      p.poly(a.paints[0], [[-0.05, -0.51], [0.04, -0.36], [-0.05, -0.21], [-0.14, -0.36]], 0.014);
      p.blob(ruff, [[0.2, -0.5], [0.3, -0.6], [0.38, -0.46], [0.28, -0.36]], 0.018);
      p.ball(a.gold, 0.32, -0.38, 0.035, 0.035, 0, 0.012);
      p.poly(a.paints[0], [[0.3, -0.7], [0.36, -0.98], [0.5, -0.72]], 0.016);
      p.ball(a.look.pale, 0.36, -0.99, 0.035, 0.035, 0, 0.012);
    }));
    a.play(0, FIGURES.bow, 0.68, 0.04, { size: 0.94, mirror: true });
  },
  // He turned his suit, and now he is the night
  (a) => {
    a.play(0, FIGURES.star, 0, 0.04, { suit: 'night', size: 1.12 });
    a.play(3, FIGURES.sit, -0.98, 0.34, { size: 0.74 });
  },
  // One stands on the hands of the other
  (a) => {
    a.play(0, FIGURES.lift, 0, 0.36, { size: 0.86 });
    a.play(1, FIGURES.sit, 0, -0.72, { size: 0.72, needed: true });
    for (const s of [-1, 1]) a.loose(s * 0.62, -0.5, a.paints[s < 0 ? 0 : 1 % a.paints.length], 0.8, s * 0.3);
  },
  // Four diamonds in the air, and the wall is four short
  (a) => {
    for (const [i, [x, y]] of ([[-0.44, -0.62], [-0.2, -0.96], [0.2, -0.96], [0.44, -0.62]] as Dot[]).entries()) a.loose(x, y, i % 2 ? a.gold : a.paints[(i + 1) % a.paints.length], 0.86, (i - 1.5) * 0.24);
    a.play(0, FIGURES.juggle, 0, 0.06);
    a.play(2, FIGURES.bridge, 0.94, 0.4, { size: 0.72 });
  },
  // A bridge, and one who walks over it
  (a) => {
    a.play(0, FIGURES.bridge, -0.05, 0.3, { size: 1.05 });
    a.play(1, FIGURES.handstand, -0.12, -0.5, { size: 0.74 });
  },
];

// scheme-mode: semantic — bg tints the wall, foregrounds are the suits
export const harlequinDiamondTroupe: PatternGenerator = {
  name: 'harlequin-diamond-troupe',
  displayName: 'Harlequin Diamond Troupe',
  description:
    'The wall is made of diamonds, and so are the players: one steps out and leaves a hole, one has turned his suit and is the night, two bend until they are a star, and a dog with only one diamond is content.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const diamondSize = getParam(options, paramDefs, 'diamondSize');
    const suits = getParam(options, paramDefs, 'suits');
    const acts = getParam(options, paramDefs, 'acts');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 66);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.018);
    const [slideX, slideY, first, step, hueRoll, planRoll] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);
    const [across, down] = [2.2, 1.86];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const stride = pick([1, 2, 4], step);
    const gold = near(look, 46, 0.78);
    const [w, h] = [0.236 * diamondSize, 0.4 * diamondSize];
    const hueA = paints[Math.floor(hueRoll * paints.length)];
    const wallA = night ? toned(look, lerpColor(bg, hueA, 0.3), 0.16) : lerpColor(bg, pale, 0.5);
    const wallB = night ? toned(look, lerpColor(bg, hueA, 0.45), 0.3) : toned(look, lerpColor(bg, hueA, 0.42), 0.76);
    const wallC = night ? toned(look, lerpColor(bg, hueA, 0.5), 0.4) : toned(look, lerpColor(bg, hueA, 0.55), 0.62);
    const ground: Suit = (i, j) => (wrap(j, 2) ? wallA : wrap((i + j) / 2, 3) ? wallB : wallC);
    const lattice: Lattice = { w, h, ground };
    paintDiamonds(pen, lattice, ground, [-halfX, -halfY, halfX, halfY]);

    /** Ten ways to colour a suit; the wall shows through where a player gives in to it */
    const suitOf = (plan: number, [a, b, c]: readonly [string, string, string], own: number): Suit => {
      const tone: Suit = (i, j) => {
        const row = wrap(j, 2);
        const n = (i + j) / 2;
        const m = (i - j) / 2;
        switch (plan) {
          case 0: return row ? a : b;
          case 1: return row ? a : wrap(n, 2) ? b : c;
          case 2: return [a, b, c][wrap(n, 3)];
          case 3: return wrap(n, 2) ? a : wrap(m, 2) ? b : pale;
          case 4: return row ? pale : [a, b, c][wrap(j / 2, 3)];
          case 5: return wrap(m, 4) < 2 ? (row ? a : pale) : row ? b : c;
          case 6: return wrap(j, 4) < 2 ? (row ? a : b) : row ? c : a;
          case 7: return row ? ink : [a, b][wrap(n, 2)];
          case 8: return wrap(i, 3) === 0 ? pale : row ? a : b;
          default: return row ? c : wrap(n, 3) ? pale : a;
        }
      };
      return (i, j) => (wrap((i * 0.618 + j * 0.391 + own) * 7.31, 1) < 0.06 + (1 - suits) * 0.82 ? ground(i, j) : tone(i, j));
    };
    const nightSky: Suit = (i, j) => {
      const base = near(look, 230, 0.24);
      const roll = wrap((i * 0.618 + j * 0.391) * 5.17, 1);
      return roll < 0.16 ? gold : wrap(j, 2) ? lerpColor(ink, base, 0.4) : base;
    };

    for (let row = Math.floor((-halfY - offY) / down) - 1; offY + (row - 0.7) * down < halfY; row++) {
      const y = offY + row * down;
      if (y < -halfY - 1.3) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; shift + (col - 0.7) * across < halfX; col++) {
        const x = shift + col * across;
        if (x < -halfX - 1.7) continue;
        const serial = col + row * 4;
        const [turned, there] = rolls(placeAt(row, col), 2);
        // Some of the wall stays a wall when there are few acts
        if (there > 0.7 + acts * 0.35) continue;
        const flip = turned < 0.5;
        const hues = paints.map((_, i) => paints[wrap(i + serial + Math.floor(hueRoll * 7), paints.length)]);
        const act: Act = {
          look, line, gold, paints: hues,
          prop: (draw) => pen.at(x, y, 1, draw, 0, flip),
          play: (k, figure, px, py, { size = 1, mirror = false, turn = 0, suit, hole = false, needed = false } = {}) => {
            const own = crowdAt(row, col, k);
            const wear = wearOf(look, own, wallA, paints);
            const [a, b, c, cap] = rolls(own, 4);
            if (k > 0 && !needed && k / 4 >= acts) return;
            const base = distinct(wallB, [hues[k % hues.length], hues[(k + 1) % hues.length], ink, pale], 70);
            const mark = distinct(base, [hues[(k + 2) % hues.length], pale, ink], 80);
            const extra = distinct(mark, [hues[(k + 3) % hues.length], gold, ink, pale].filter((color) => color !== base), 70);
            const colors: [string, string, string] = [base, mark, extra];
            drawPlayer(pen, lattice, {
              figure, size, turn: flip ? -turn : turn,
              x: x + (flip ? -px : px), y: y + py, mirror: flip !== mirror,
              suit: suit === 'night' ? nightSky : suit === 'wall' ? (i, j) => (wrap(i + j * 3, 5) ? ground(i, j) : base) : suitOf(wrap(serial * 3 + k * 4 + Math.floor(planRoll * 10), 10), colors, a + b),
              wear: { ...wear, style: c < 0.4 ? 0 : wear.style }, cap: Math.floor(cap * 4), colors,
              ...(hole ? { hole: lerpColor(ink, near(look, 230, 0.2), 0.3) } : {}),
            }, line);
          },
          loose: (lx, ly, color, size = 1, turn = 0) => pen.at(x + (flip ? -lx : lx), y + ly, size, (p) => p.poly(color, [[0, -h / 2], [w / 2, 0], [0, h / 2], [-w / 2, 0]]), turn),
        };
        ctx.save();
        cycle(ACTS, serial * stride, first)(act);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
