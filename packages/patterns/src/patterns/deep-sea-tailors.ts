import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fishSize', label: 'Fish Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lampGlow', label: 'Lamp Glow', min: 0.4, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'garments', label: 'Garments', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** The item at any place of an endless row, also before its start */
const ring = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];

/** Counts through the repeats of a row that can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.floor((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.ceil((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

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
    skins: warm ? ['#f2c6a4', '#8f5c40', '#d9a07a', '#6f4532', '#c98c61', '#f0b994', '#a86f4c'] : tones([0.98, 0.7, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#a85f30', '#d9a24e', '#26211f'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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
    readonly rim = 0.012,
  ) {}
  /** The same drawing plane moved, turned and scaled. Small things get a slightly thinner rim. */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim / size ** 0.75) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim * 2, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.74) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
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
    if (rim > 0) paint(deep(look, color, 0.74), Math.max(rim, 0.6 / pixel));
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

// ── People, one unit tall, feet at y = 0 ─────────

type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm' | 'blow';

// ── Down there. A fish is about one unit long and swims to the right. ─────────

interface Workshop {
  look: Look;
  water: string;
  lamp: string;
  thread: string;
  /** Skins of those who never see the sun */
  hides: readonly string[];
  cloths: readonly string[];
  white: string;
  metal: string;
}

/** A bold cloth over everything that is clipped: x from -1 to 1, y from -1 to 1 */
function weave(pen: Pen, color: string, trim: string, print: number) {
  pen.flat(color, -1, -1, 2, 2);
  if (print === 0) for (let i = -9; i < 9; i += 2) pen.flat(trim, i * 0.075, -1, 0.075, 2);
  else if (print === 1) for (let i = 0; i < 140; i++) pen.disc(trim, -0.95 + (i % 14) * 0.14 + (Math.floor(i / 14) % 2) * 0.07, -0.63 + Math.floor(i / 14) * 0.13, 0.034);
  else if (print === 2) {
    for (let i = -9; i < 9; i += 2) pen.flat(withAlpha(trim, 0.7), i * 0.09, -1, 0.06, 2);
    for (let i = -9; i < 9; i += 2) pen.flat(withAlpha(trim, 0.7), -1, i * 0.09, 2, 0.06);
  } else if (print === 3) for (let j = -6; j < 7; j++) pen.line(trim, 0.045, ...Array.from({ length: 25 }, (_, i): Dot => [-0.96 + i * 0.08, j * 0.15 + (i % 2) * 0.07]));
  else for (let i = -12; i < 12; i++) pen.line(trim, 0.05, [i * 0.17 - 0.5, -1], [i * 0.17 + 0.5, 1]);
}

function kindEye(pen: Pen, x: number, y: number, r: number, mood: Mood = 'smile') {
  const { look } = pen;
  if (mood === 'laugh' || mood === 'closed') {
    pen.arc(look.pale, r * 0.42, x, y + (mood === 'laugh' ? r * 0.4 : -r * 0.3), r * 0.8, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    return;
  }
  pen.ball(near(look, 48, 0.88), x, y, r);
  pen.disc(look.ink, x + r * 0.16, y + r * 0.06, r * 0.62);
  pen.disc('#ffffff', x + r * 0.36, y - r * 0.22, r * 0.22);
}

interface FishSpec {
  hide: string;
  /** Height of the body as a share of its length */
  high: number;
  /** 0 a small smile, 1 an underbite full of teeth, 2 wide open */
  jaw: number;
  mood?: Mood;
  cloth?: string;
  trim?: string;
  print?: number;
  hat?: 'topper' | 'beret' | 'bow' | 'none';
  dots?: string;
  tail?: number;
}

function fish(pen: Pen, shop: Workshop, spec: FishSpec) {
  const { look } = shop;
  const { hide, high: h, jaw, mood, cloth, trim = shop.white, print = 0, hat = 'none', dots = shop.lamp, tail = 1 } = spec;
  const fin = deep(look, hide, 0.25);
  // Tail and fins
  pen.poly(fin, [[-0.36, 0], [-0.6, -0.2 * tail], [-0.54, 0], [-0.6, 0.2 * tail]]);
  for (const k of [-0.09, 0.09]) pen.line(light(look, fin, 0.25), 0.012, [-0.42, k * 0.3], [-0.55, k * tail]);
  pen.poly(fin, [[0.12, -h * 0.9], [-0.02, -h * 1.45], [-0.12, -h * 1.12], [-0.24, -h * 1.3], [-0.3, -h * 0.6]]);
  const body: readonly Dot[] = jaw === 2
    ? [[0.46, -0.26 * h - 0.06], [0.3, -h * 0.88], [0, -h], [-0.28, -h * 0.55], [-0.42, -h * 0.16], [-0.42, h * 0.16], [-0.28, h * 0.5], [0, h], [0.32, h * 0.98], [0.5, h * 0.62]]
    : [[0.5, -h * 0.05], [0.34, -h * 0.76], [0, -h], [-0.28, -h * 0.55], [-0.42, -h * 0.16], [-0.42, h * 0.16], [-0.28, h * 0.5], [0, h * 0.95], [0.36, h * 0.86], [0.52, h * 0.4]];
  pen.blob(hide, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.disc(light(look, hide, 0.28), 0.1, h * 0.95, 0.5, h * 0.5);
    if (cloth) {
      // A jacket from the gills to the tail
      ctxJacket(pen, () => weave(pen, cloth, trim, print), h);
      pen.curve(trim, 0.045, [[0.13, -h * 1.1], [0.07, 0], [0.13, h * 1.1]]);
      pen.curve(trim, 0.035, [[-0.27, -h], [-0.3, 0], [-0.27, h]]);
      pen.line(deep(look, cloth, 0.5), 0.012, [0.08, h * 0.48], [-0.28, h * 0.4]);
    }
  });
  if (cloth) for (const k of [0, 1, 2]) pen.ball(shop.white, 0.03 - k * 0.11, h * 0.62 - k * 0.03, 0.024, undefined, 0, 0.007);
  else for (let k = 0; k < 6; k++) pen.disc(dots, 0.1 - k * 0.085, h * (0.46 - k * 0.05), 0.02);
  for (let k = 0; k < 3; k++) pen.disc(dots, 0.28 - k * 0.07, h * 0.0 + 0.09 * h, 0.014);
  // The fin at the side is a sleeve with a hand
  pen.limb(cloth ?? fin, [[-0.02, h * 0.2], [0.05, h * 0.62 + 0.03]], [0.05, 0.06]);
  pen.blob(fin, [[0.0, h * 0.64], [0.12, h * 0.6], [0.17, h * 0.82 + 0.05], [0.06, h * 0.98 + 0.05], [-0.02, h * 0.84]]);
  // Mouth
  if (jaw === 0) pen.arc(look.ink, 0.02, 0.38, h * 0.18, 0.08, 0.2, 1.7);
  else {
    const mouth: Dot[] = jaw === 1
      ? [[0.51, h * 0.12], [0.36, h * 0.24], [0.2, h * 0.36], [0.36, h * 0.62], [0.54, h * 0.46]]
      : [[0.5, -h * 0.28], [0.3, -h * 0.06], [0.17, h * 0.3], [0.34, h * 0.76], [0.54, h * 0.58], [0.47, h * 0.14]];
    pen.poly(look.ink, mouth, 0.008);
    pen.clip((c) => mouth.forEach((dot) => c.lineTo(...dot)), () => pen.disc(near(look, 356, 0.5), 0.36, h * 0.72, 0.1, h * 0.18));
    const teeth = (x: number, y: number, t: number) => pen.facet(shop.white, [x - 0.022, y], [x + 0.004, y + t], [x + 0.03, y]);
    if (jaw === 1) for (const [x, y, t] of [[0.27, h * 0.52, -0.1], [0.36, h * 0.6, -0.16], [0.46, h * 0.54, -0.18], [0.41, h * 0.23, 0.1]]) teeth(x, y, t);
    else for (const [x, y, t] of [[0.27, h * 0.58, -0.1], [0.36, h * 0.74, -0.16], [0.46, h * 0.66, -0.17], [0.3, 0.0 * h, 0.12], [0.4, -h * 0.13, 0.15]]) teeth(x, y, t);
  }
  kindEye(pen, 0.27, -h * 0.36, 0.075, mood);
  if (hat === 'topper') pen.at(0.14, -h * 0.94, 0.15, (p) => {
    p.ball(look.ink, 0, 0, 1.1, 0.24);
    p.box(lerpColor(look.ink, trim, 0.12), -0.62, -1.3, 1.24, 1.3, 0.1);
    p.flat(cloth ?? trim, -0.62, -0.46, 1.24, 0.3);
  }, -0.16);
  else if (hat === 'beret') pen.at(0.13, -h * 0.94, 0.17, (p) => {
    p.blob(trim, [[-0.9, 0.06], [-1, -0.42], [0, -0.74], [1, -0.4], [0.86, 0.08]]);
    p.line(trim, 0.16, [0, -0.7], [0.08, -0.95]);
  }, -0.2);
  else if (hat === 'bow') pen.at(0.12, -h * 0.98, 0.14, (p) => {
    for (const side of [-1, 1]) p.poly(trim, [[0, 0], [side * 0.9, -0.55], [side * 0.9, 0.5]]);
    p.ball(trim, 0, 0, 0.24);
  }, -0.2);
}

/** Only the part of a fish that wears something */
function ctxJacket(pen: Pen, draw: () => void, h: number) {
  pen.clip((c) => {
    c.moveTo(0.13, -h * 1.1);
    c.quadraticCurveTo(0.03, 0, 0.13, h * 1.1);
    c.lineTo(-0.27, h);
    c.quadraticCurveTo(-0.33, 0, -0.27, -h);
    c.closePath();
  }, draw);
}

/** The angler fish holds the lamp; its lamp hangs at (0, 0) */
function angler(pen: Pen, shop: Workshop, k: number, size: number) {
  const { look, hides, cloths, lamp } = shop;
  const [x, y] = [-0.92, 0.12];
  const hide = ring(hides, k);
  pen.curve(deep(look, hide, 0.1), 0.035, [[x + 0.16 * size, y - 0.28 * size], [x + 0.3, y - 0.52], [-0.24, -0.44], [0, -0.1]]);
  pen.at(x, y, 0.86 * size, (p) => fish(p, shop, { hide, high: 0.4, jaw: 2, cloth: wrapIndex(k, 3) ? ring(cloths, k) : undefined, trim: ring(cloths, k + 2), print: wrapIndex(k, 5), dots: lamp }));
  pen.ball(lamp, 0, 0, 0.1);
  pen.disc('#ffffff', -0.03, -0.03, 0.045);
  for (let i = 0; i < 9; i++) pen.line(lamp, 0.018, polar(0.15, i * 0.7), polar(i % 2 ? 0.2 : 0.24, i * 0.7));
}

const spool = (pen: Pen, shop: Workshop, x: number, y: number, color: string, turn = 0) => pen.at(x, y, 0.1, (p) => {
  p.box(color, -0.6, -0.7, 1.2, 1.4, 0.1);
  for (const v of [-0.4, -0.1, 0.2, 0.5]) p.line(deep(shop.look, color, 0.25), 0.08, [-0.6, v], [0.6, v - 0.1]);
  for (const v of [-0.95, 0.65]) p.box(shop.metal, -0.85, v, 1.7, 0.3, 0.1);
}, turn);

/** A tape to measure with, only strokes */
function tape(pen: Pen, shop: Workshop, points: readonly Dot[]) {
  const yellow = near(shop.look, 50, 0.84);
  pen.curve(shop.look.ink, 0.062, points);
  pen.curve(yellow, 0.046, points);
  const spots = sampleLimb(points, [0], 5);
  for (const [x, y] of spots) pen.line(shop.look.ink, 0.011, [x, y - 0.018], [x, y + 0.006]);
}

type Scene = (pen: Pen, shop: Workshop, k: number, size: number) => void;

const SCENES: readonly Scene[] = [
  // A squid needs ten sleeves, and every one is a little different
  (pen, shop, k, size) => {
    const { look, cloths, hides, white } = shop;
    const hide = near(look, 350, 0.6);
    const ends: Dot[] = [];
    for (let i = 0; i < 10; i++) {
      const u = i - 4.5;
      const from: Dot = [u * 0.05, 0.12];
      const mid: Dot = [u * 0.14, 0.42 - Math.abs(u) * 0.022];
      const end: Dot = [u * 0.185, 0.72 - Math.abs(u) * 0.05 - (i % 2) * 0.07];
      ends.push(end);
      const color = ring(cloths, i * 2 + k);
      pen.limb(hide, [mid, end, [end[0] + Math.sign(u) * 0.05, end[1] + 0.13]], [0.036, 0.03, 0.014]);
      pen.limb(color, [from, mid, end], [0.04, 0.05, 0.055]);
      if (pen.pixel > 60) for (const t of [0.35, 0.7]) pen.line(ring([white, shop.lamp], i), 0.022, [mix(mid[0], end[0], t) - 0.045, mix(mid[1], end[1], t)], [mix(mid[0], end[0], t) + 0.045, mix(mid[1], end[1], t)]);
      pen.line(white, 0.024, [end[0] - 0.05, end[1]], [end[0] + 0.05, end[1]]);
    }
    pen.poly(deep(look, hide, 0.2), [[0, -0.66], [-0.36, -0.36], [0, -0.3], [0.36, -0.36]]);
    pen.blob(hide, [[0, -0.7], [0.2, -0.4], [0.24, -0.08], [0.16, 0.16], [-0.16, 0.16], [-0.24, -0.08], [-0.2, -0.4]]);
    for (const [x, y] of [[-0.08, -0.4], [0.07, -0.46], [0.0, -0.28], [0.1, -0.24]]) pen.disc(shop.lamp, x, y, 0.022);
    for (const side of [-1, 1]) kindEye(pen, side * 0.1, -0.04, 0.075);
    pen.arc(look.ink, 0.022, 0, 0.06, 0.05, 0.3, Math.PI - 0.3);
    tape(pen, shop, [[0.88, 0.02], [0.62, 0.22], [0.28, 0.12], [0.02, 0.2], [-0.24, 0.1]]);
    pen.at(0.98, -0.02, 0.62 * size, (p) => fish(p, shop, { hide: ring(hides, k + 1), high: 0.26, jaw: 1, cloth: ring(cloths, k + 3), trim: white, print: 0, hat: 'topper' }), 0.1, true);
  },
  // The needle is a swordfish and is ticklish
  (pen, shop, k, size) => {
    const { look, cloths, hides, white, metal, thread } = shop;
    const cloth = ring(cloths, k);
    const sheet: readonly Dot[] = [[-0.62, 0.0], [-0.2, 0.12], [0.2, 0.0], [0.66, 0.1], [0.62, 0.62], [0.2, 0.52], [-0.2, 0.66], [-0.6, 0.5]];
    pen.blob(cloth, sheet);
    pen.clip((c) => traceSmooth(c, sheet), () => weave(pen, cloth, distinct(cloth, [white, ring(cloths, k + 2)], 80), wrapIndex(k, 5)));
    // Big stitches, and the thread behind the needle
    for (let i = 0; i < 6; i++) pen.line(thread, 0.034, [-0.5 + i * 0.13, 0.33 - (i % 2) * 0.03], [-0.44 + i * 0.13, 0.27]);
    pen.curve(thread, 0.026, [[0.28, 0.27], [0.5, 0.1], [0.4, -0.26], [0.72, -0.44], [1.0, -0.2], [0.94, 0.02]]);
    const blue = near(look, 215, 0.48);
    pen.at(0.52, -0.1, 0.82 * size, (p) => {
      p.poly(metal, [[-0.38, -0.04], [-0.86, 0.02], [-0.38, 0.05]]);
      p.poly(deep(look, blue, 0.2), [[0.36, 0], [0.62, -0.26], [0.52, 0], [0.62, 0.24]]);
      p.poly(deep(look, blue, 0.2), [[-0.12, -0.12], [0.02, -0.4], [0.1, -0.16], [0.3, -0.1]]);
      p.blob(blue, [[-0.42, 0.0], [-0.2, -0.16], [0.1, -0.15], [0.4, -0.02], [0.4, 0.03], [0.1, 0.14], [-0.2, 0.15]]);
      p.disc(light(look, blue, 0.6), -0.06, 0.1, 0.28, 0.045);
      kindEye(p, -0.22, -0.04, 0.055, 'laugh');
      p.form(look.ink, (c) => {
        c.moveTo(-0.32, 0.04);
        c.quadraticCurveTo(-0.2, 0.06, -0.12, 0.02);
        c.quadraticCurveTo(-0.18, 0.14, -0.32, 0.04);
      }, 0);
      p.arc(thread, 0.03, 0.5, 0, 0.05, 0, TAU);
    }, -0.52);
    // Somebody holds each end, and one of them tickles
    pen.at(-0.72, 0.3, 0.6 * size, (p) => fish(p, shop, { hide: ring(hides, k + 2), high: 0.3, jaw: 1, cloth: ring(cloths, k + 1), trim: white, print: 1, hat: 'beret' }), -0.1);
    pen.at(0.98, 0.42, 0.56 * size, (p) => fish(p, shop, { hide: ring(hides, k), high: 0.34, jaw: 0, mood: 'laugh', cloth: ring(cloths, k + 4), trim: white, print: 3 }), 0.1, true);
  },
  // The pale one finally has a colour, in fact all of them
  (pen, shop, k, size) => {
    const { look, cloths, hides, white, metal } = shop;
    pen.box(near(look, 40, 0.56), 0.36, -0.44, 0.62, 1.14, 0.3);
    const glass = (c: Ctx) => c.roundRect(0.42, -0.38, 0.5, 1.02, 0.25);
    pen.form(lerpColor(shop.water, white, 0.5), glass);
    const proud = (p: Pen) => {
      const ghost = lerpColor(white, shop.water, 0.1);
      p.poly(ghost, [[-0.42, 0], [-0.7, -0.26], [-0.62, 0], [-0.7, 0.26]]);
      const body: readonly Dot[] = [[0.46, 0.02], [0.3, -0.24], [0, -0.32], [-0.3, -0.18], [-0.44, 0], [-0.3, 0.18], [0, 0.32], [0.3, 0.26]];
      p.blob(ghost, body);
      p.clip((c) => traceSmooth(c, body), () => {
        for (let i = 0; i < 7; i++) p.facet(ring(cloths, i), [0.12 - i * 0.075, -0.5], [0.05 - i * 0.075, -0.5], [0.02 - i * 0.075, 0.5], [0.09 - i * 0.075, 0.5]);
      });
      p.limb(ring(cloths, 2), [[-0.02, 0.06], [0.1, 0.22]], [0.05, 0.06]);
      p.curve(white, 0.06, [[0.17, -0.28], [0.12, 0], [0.17, 0.3]]);
      kindEye(p, 0.28, -0.08, 0.07);
      p.disc(near(look, 356, 0.66), 0.27, 0.07, 0.05, 0.03);
      p.arc(look.ink, 0.024, 0.36, 0.05, 0.08, 0.3, 2);
    };
    pen.clip(glass, () => pen.at(0.76, 0.16, 0.62 * size, proud, 0, true));
    pen.facet(withAlpha('#ffffff', 0.3), [0.5, -0.3], [0.6, -0.36], [0.5, 0.3], [0.44, 0.3]);
    pen.at(-0.14, 0.14, 0.92 * size, proud);
    pen.at(-0.72, 0.56, 0.48 * size, (p) => fish(p, shop, { hide: ring(hides, k), high: 0.36, jaw: 1, mood: 'closed', cloth: ring(cloths, k + 3), trim: white, print: 2, hat: 'bow' }), -0.2);
    spool(pen, shop, 0.1, 0.66, ring(cloths, k + 1), 0.3);
    pen.line(metal, 0.02, [-0.4, 0.6], [-0.3, 0.44]);
  },
  // A gulper eel wants a scarf for its whole length
  (pen, shop, k, size) => {
    const { look, cloths, hides, white } = shop;
    const hide = near(look, 285, 0.4);
    const path: Dot[] = [[0.3, -0.12], [-0.1, 0.06], [-0.5, 0.0], [-0.7, 0.3], [-0.4, 0.56], [0.1, 0.44], [0.5, 0.62], [0.9, 0.5]];
    pen.limb(hide, path, [0.17, 0.15, 0.125, 0.11, 0.1, 0.08, 0.055, 0.02]);
    const spots = sampleLimb(path.slice(1, 7), [0.15, 0.125, 0.11, 0.1, 0.08, 0.055], 7);
    spots.forEach(([x, y, w], i) => {
      const [nx, ny] = spots[Math.min(spots.length - 1, i + 1)];
      const a = Math.atan2(ny - y, nx - x);
      if (i < spots.length - 1) pen.facet(ring(cloths, Math.floor(i / 3) + k), polar(w * 1.1, a - 1.57, x, y), polar(w * 1.1, a - 1.57, nx, ny), polar(w * 1.1, a + 1.57, nx, ny), polar(w * 1.1, a + 1.57, x, y));
    });
    for (const [x, y] of spots.filter((_, i) => i % 3 === 1)) pen.disc(white, x, y, 0.028);
    // All mouth
    pen.blob(hide, [[0.24, -0.34], [0.6, -0.42], [1.0, -0.2], [0.76, -0.12], [0.98, 0.16], [0.6, 0.32], [0.2, 0.12]]);
    pen.blob(look.ink, [[0.98, -0.18], [0.6, -0.16], [0.4, 0.0], [0.6, 0.2], [0.94, 0.14], [0.78, -0.02]], 0);
    for (const [x, y, t] of [[0.62, -0.17, 0.09], [0.74, -0.18, 0.09], [0.86, -0.18, 0.08], [0.6, 0.2, -0.08], [0.74, 0.2, -0.09]]) pen.facet(white, [x - 0.03, y], [x, y + t], [x + 0.03, y]);
    kindEye(pen, 0.62, -0.3, 0.07);
    tape(pen, shop, [[-0.14, -0.3], [-0.3, -0.14], [-0.62, -0.18], [-0.88, 0.16], [-0.76, 0.52]]);
    pen.at(-0.04, -0.42, 0.52 * size, (p) => fish(p, shop, { hide: ring(hides, k + 2), high: 0.3, jaw: 1, cloth: ring(cloths, k + 2), trim: white, print: 0, hat: 'topper' }), 0.3, true);
    pen.at(-0.92, 0.7, 0.44 * size, (p) => fish(p, shop, { hide: ring(hides, k + 3), high: 0.38, jaw: 0, cloth: ring(cloths, k + 5), trim: white, print: 4 }), -0.3);
  },
  // A long-legged crab at the sewing machine, eight pedals at once
  (pen, shop, k) => {
    const { look, cloths, white, metal } = shop;
    const shell = near(look, 10, 0.5);
    for (const side of [-1, 1]) for (let i = 0; i < 4; i++) {
      const u = 0.12 + i * 0.05;
      pen.limb(shell, [[-0.36 + side * u, 0.12], [-0.36 + side * (0.36 + i * 0.05), -0.12 + i * 0.15], [-0.36 + side * (0.34 + i * 0.025), 0.68 - (3 - i) * 0.05]], [0.035, 0.03, 0.012]);
    }
    pen.box(near(look, 28, 0.36), 0.02, 0.36, 0.9, 0.09, 0.02);
    for (const x of [0.1, 0.84]) pen.line(metal, 0.035, [x, 0.46], [x + (x < 0.5 ? -0.05 : 0.05), 0.76]);
    const cloth = ring(cloths, k + 1);
    const flow: readonly Dot[] = [[0.24, 0.3], [0.96, 0.3], [1.06, 0.5], [0.98, 0.8], [0.84, 0.62], [0.8, 0.38], [0.24, 0.37]];
    pen.blob(cloth, flow);
    pen.clip((c) => traceSmooth(c, flow), () => pen.at(0.6, 0.5, 1, (p) => weave(p, cloth, distinct(cloth, [white, ring(cloths, k + 3)], 80), wrapIndex(k + 1, 5))));
    pen.form(look.ink, (c) => {
      c.moveTo(0.2, 0.3);
      c.lineTo(0.2, -0.02);
      c.quadraticCurveTo(0.22, -0.14, 0.36, -0.14);
      c.lineTo(0.78, -0.16);
      c.quadraticCurveTo(0.88, -0.14, 0.86, 0.06);
      c.lineTo(0.76, 0.06);
      c.lineTo(0.74, 0.0);
      c.lineTo(0.38, 0.02);
      c.lineTo(0.38, 0.3);
      c.closePath();
    }, undefined, white);
    pen.disc(near(look, 46, 0.76), 0.55, -0.075, 0.12, 0.022);
    pen.line(metal, 0.026, [0.81, 0.06], [0.81, 0.3]);
    pen.ball(metal, 0.2, 0.06, 0.09);
    spool(pen, shop, 0.5, -0.24, ring(cloths, k + 4));
    pen.curve(shop.thread, 0.018, [[0.52, -0.28], [0.72, -0.26], [0.81, 0.12]]);
    pen.blob(shell, [[-0.7, 0.08], [-0.6, -0.2], [-0.36, -0.28], [-0.12, -0.2], [-0.02, 0.08], [-0.36, 0.24]]);
    for (const [x, y] of [[-0.52, -0.1], [-0.36, -0.18], [-0.2, -0.1]]) pen.disc(shop.lamp, x, y, 0.024);
    for (const x of [-0.46, -0.26]) {
      pen.line(shell, 0.035, [x, -0.2], [x, -0.36]);
      kindEye(pen, x, -0.4, 0.065);
    }
    pen.arc(look.ink, 0.024, -0.36, 0.02, 0.08, 0.3, Math.PI - 0.3);
    pen.limb(shell, [[-0.08, 0.06], [0.08, -0.12], [0.16, 0.0]], [0.04, 0.036, 0.03]);
    pen.ball(shell, 0.17, 0.03, 0.06);
    pen.limb(shell, [[-0.62, 0.06], [-0.84, -0.1], [-0.8, -0.3]], [0.04, 0.036, 0.03]);
    pen.at(-0.8, -0.38, 1, (p) => {
      p.line(metal, 0.03, [-0.02, 0.06], [0.08, -0.14]);
      p.line(metal, 0.03, [0.04, 0.06], [-0.07, -0.14]);
      for (const x of [-0.05, 0.06]) p.arc(ring(cloths, k), 0.026, x, 0.09, 0.04, 0, TAU);
    });
  },
  // A jellyfish is born with the skirt and only comes for the lace
  (pen, shop, k, size) => {
    const { look, cloths, hides, white } = shop;
    const bell = lerpColor(near(look, 330, 0.72), white, 0.15);
    for (let i = 0; i < 5; i++) pen.curve(i % 2 ? bell : shop.lamp, 0.03, [[-0.2 + i * 0.1, 0.3], [-0.26 + i * 0.13, 0.52], [-0.2 + i * 0.1, 0.72], [-0.28 + i * 0.14, 0.88]]);
    for (const [r, i] of [[0.62, 0], [0.5, 1], [0.38, 2]]) {
      const y = 0.4 - i * 0.15;
      pen.form(ring(cloths, k + i), (c) => {
        c.moveTo(-r * 0.6, y - 0.2);
        c.lineTo(-r, y);
        for (let j = 0; j < 6; j++) c.quadraticCurveTo(-r + (j + 0.5) * (r / 3), y + 0.13, -r + (j + 1) * (r / 3), y);
        c.lineTo(r * 0.6, y - 0.2);
        c.closePath();
      });
      for (let j = 0; j < 6; j++) pen.disc(white, -r + (j + 0.5) * (r / 3), y - 0.01, 0.024);
    }
    pen.form(bell, (c) => {
      c.moveTo(-0.36, 0.0);
      c.bezierCurveTo(-0.44, -0.62, 0.44, -0.62, 0.36, 0.0);
      c.quadraticCurveTo(0, 0.1, -0.36, 0);
    });
    pen.curve(light(look, bell, 0.6), 0.03, [[-0.2, -0.32], [-0.06, -0.41], [0.1, -0.41]]);
    for (const side of [-1, 1]) {
      kindEye(pen, side * 0.13, -0.16, 0.07);
      pen.disc(near(look, 356, 0.56), side * 0.24, -0.06, 0.045, 0.028);
    }
    pen.arc(look.ink, 0.024, 0, -0.08, 0.06, 0.3, Math.PI - 0.3);
    pen.curve(shop.thread, 0.022, [[0.52, 0.36], [0.74, 0.16], [0.86, 0.34]]);
    pen.at(0.98, 0.34, 0.6 * size, (p) => fish(p, shop, { hide: ring(hides, k + 1), high: 0.32, jaw: 1, cloth: ring(cloths, k + 4), trim: white, print: 1, hat: 'beret' }), 0, true);
    pen.at(-0.84, 0.56, 0.5 * size, (p) => fish(p, shop, { hide: ring(hides, k + 2), high: 0.26, jaw: 1, mood: 'closed', cloth: ring(cloths, k + 5), trim: white, print: 0, hat: 'bow' }), -0.14);
  },
];

/** What hangs on the thread between two lamps: a shirt, trousers, a jumper with many arms, a sock, a waistcoat */
function garment(pen: Pen, shop: Workshop, kind: number, color: string, trim: string, print: number) {
  const shapes: readonly (readonly Dot[])[] = [
    [[-0.16, 0], [0.16, 0], [0.4, 0.16], [0.32, 0.32], [0.2, 0.24], [0.2, 0.62], [-0.2, 0.62], [-0.2, 0.24], [-0.32, 0.32], [-0.4, 0.16]],
    [[-0.2, 0], [0.2, 0], [0.26, 0.66], [0.06, 0.66], [0, 0.22], [-0.06, 0.66], [-0.26, 0.66]],
    [[-0.14, 0], [0.14, 0], [0.44, 0.06], [0.44, 0.18], [0.2, 0.17], [0.44, 0.3], [0.38, 0.42], [0.2, 0.32], [0.18, 0.6], [-0.18, 0.6], [-0.2, 0.32], [-0.38, 0.42], [-0.44, 0.3], [-0.2, 0.17], [-0.44, 0.18], [-0.44, 0.06]],
    [[-0.12, 0], [0.12, 0], [0.12, 0.34], [0.36, 0.5], [0.32, 0.64], [0.1, 0.64], [-0.12, 0.46]],
    [[-0.2, 0], [-0.08, 0], [0, 0.22], [0.08, 0], [0.2, 0], [0.22, 0.52], [0.08, 0.64], [0, 0.54], [-0.08, 0.64], [-0.22, 0.52]],
  ];
  const shape = shapes[kind];
  pen.poly(color, shape);
  pen.clip((c) => shape.forEach((dot) => c.lineTo(...dot)), () => weave(pen, color, trim, print));
  for (const x of [-0.12, 0.12]) pen.box(shop.metal, x - 0.02, -0.05, 0.04, 0.12, 0.01);
}

const WIDE = 2.75;
const HIGH = 2.16;

// scheme-mode: semantic — bg tints the dark water, foregrounds the cloth, a warm tone the lamps
export const deepSeaTailors: PatternGenerator = {
  name: 'deep-sea-tailors',
  displayName: 'Deep Sea Tailors',
  description:
    'Down where no light comes they sew by lantern fish: the angler holds the lamp, a squid needs ten sleeves, the needle is a swordfish and is ticklish, and a pale one finally has a colour.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fishSize = getParam(options, paramDefs, 'fishSize');
    const lampGlow = getParam(options, paramDefs, 'lampGlow');
    const garments = getParam(options, paramDefs, 'garments');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.258, 62);
    const [slideX, slideY, first, stride, hue] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const driftAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0105);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const water = single ? by(0.1) : lerpColor(toned(look, near(look, 225, 0.18), 0.14), night ? bg : ink, 0.35);
    const lamp = single ? pale : near(look, 48, 0.88);
    const turned = brights.map((_, i) => ring(brights, i + Math.floor(hue * brights.length)));
    const cloths = Array.from({ length: Math.max(6, turned.length) }, (_, i) => toned(look, ring(turned, i), single ? [0.75, 0.45, 0.6][i % 3] : [0.56, 0.68, 0.5][i % 3]));
    const shop: Workshop = {
      look: { ...look, ink: lerpColor(ink, water, 0.5) },
      water,
      lamp,
      thread: single ? pale : near(look, 20, 0.7),
      hides: single ? [by(0.4), by(0.55), by(0.3), by(0.66)] : [near(look, 265, 0.42), near(look, 200, 0.46), near(look, 330, 0.44), near(look, 160, 0.42)],
      cloths,
      white: lerpColor(pale, '#ffffff', 0.35),
      metal: by(0.78),
    };
    const shine = single ? by(0.7) : lerpColor(near(look, 190, 0.62), lamp, 0.2);
    pen.flat(water, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const spotOf = (row: number, col: number) => {
      const [dx, dy] = rolls(placeAt(row, col, 7), 2);
      return [(slideX - 0.5) * WIDE + (col + wrapIndex(row, 2) * 0.5) * WIDE + (dx - 0.5) * 0.3, (slideY - 0.5) * HIGH + row * HIGH + (dy - 0.5) * 0.34] as const;
    };
    const rows = repeats((slideY - 0.5) * HIGH, HIGH, halfY, HIGH);
    const cols = repeats((slideX - 0.5) * WIDE, WIDE, halfX, WIDE * 1.5);
    const cells = rows.flatMap((row) => cols.map((col) => ({ row, col, at: spotOf(row, col) })));
    const shown = cells.filter(({ at: [x, y] }) => Math.abs(x) < halfX + 1.7 && Math.abs(y) < halfY + 1.4);

    // Round pools of light in flat steps
    for (const [r, strength] of [[1.36, 0.12], [1.13, 0.24], [0.88, 0.38]]) for (const { at: [x, y] } of shown) {
      pen.disc(lerpColor(water, shine, strength * (0.35 + lampGlow * 0.85)), x, y, r * mix(0.8, 1.04, lampGlow), r * mix(0.8, 1.04, lampGlow) * 0.93);
    }
    // Small ones drift through the dark: buttons and the dots of fish that stay out of it
    const step = 0.44;
    for (const row of repeats(0, step, halfY)) for (const col of repeats(0, step, halfX)) {
      const [chance, dx, dy, size, tint] = rolls(driftAt(row, col), 5);
      if (chance > 0.4) continue;
      const [x, y] = [(col + dx) * step, (row + dy) * step];
      if (size < 0.72) pen.disc(lerpColor(water, lamp, 0.4), x, y, 0.012 + size * 0.02);
      else pen.at(x, y, 0.055, (p) => {
        p.ball(pick(cloths, tint), 0, 0, 1);
        for (const [a, b] of [[-0.32, -0.32], [0.32, -0.32], [-0.32, 0.32], [0.32, 0.32]]) p.disc(water, a, b, 0.17);
      }, tint * 3);
    }

    // Threads go from lamp to lamp and carry what is finished
    for (const { row, col, at: [x, y] } of cells) {
      const [x2, y2] = spotOf(row, col + 1);
      if (Math.min(x, x2) > halfX + 1 || Math.max(x, x2) < -halfX - 1 || Math.abs(y) > halfY + 2) continue;
      const from: Dot = [x, y - 0.86];
      const to: Dot = [x2, y2 - 0.86];
      const sag = 0.3;
      const at = (t: number): Dot => [mix(from[0], to[0], t), mix(from[1], to[1], t) + sag * 4 * t * (1 - t) * 0.6 - 0.02];
      pen.curve(shop.thread, 0.024, Array.from({ length: 13 }, (_, i) => at(i / 12)));
      const [k0, roll1, roll2] = rolls(placeAt(row, col, 3), 3);
      for (const [i, t] of [0.24, 0.42].entries()) {
        const [tone, chance, turn] = rolls(placeAt(row, col, 4 + i), 3);
        if (chance > garments) continue;
        const color = pick(cloths, tone);
        const [gx, gy] = at(t);
        pen.at(gx, gy, 0.62, (p) => garment(p, shop, wrapIndex(Math.floor(k0 * 5) + i * 2, 5), color, distinct(color, [shop.white, lamp, water], 90), Math.floor((i ? roll1 : roll2) * 5)), (turn - 0.5) * 0.3);
      }
    }
    const hop = pick([2, 3, 4], stride);
    for (const { row, col, at: [x, y] } of shown) {
      const [tone, flip] = rolls(placeAt(row, col), 2);
      const scene = ring(SCENES, col + row * hop + Math.floor(first * SCENES.length));
      const k = Math.floor(tone * 6);
      pen.at(x, y, 1, (p) => {
        p.at(0, -0.76, 1, (q) => angler(q, shop, k + col + row, fishSize));
        p.at(0.04, 0.14, 1, (q) => scene(q, shop, k, fishSize));
      }, 0, flip < 0.4);
    }
    ctx.restore();
  },
};
