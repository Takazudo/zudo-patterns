import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'skirtSize', label: 'Skirt Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'curls', label: 'Curls', min: 0.15, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'dancers', label: 'Dancers', min: 0.35, max: 1, step: 0.05, defaultValue: 0.8 },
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.96, 0.76, 0.6, 0.86, 0.68]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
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
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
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
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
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
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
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
    ctx.strokeStyle = this.flatColor ?? color;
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

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  /** Hair: 0 short, 1 bun, 2 long, 3 tails, 4 curls, 5 bob, 6 bald with a fringe of hair, 7 side parting */
  style: number;
  /** 0 none, 1 moustache, 2 full, 3 none but the mouth sits lower */
  beard: number;
  cut: 'trousers' | 'skirt' | 'dress' | 'coat';
  /** 0 plain, 1 stripes, 2 dots, 3 waistcoat, 4 one broad stripe */
  cloth: number;
  /** Width of the body, 1 is slim */
  wide: number;
  child: boolean;
  specs: boolean;
}
type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm';

/** A head of radius one. `face` turns it from -1 to 1. */
function drawHead(pen: Pen, wear: Pick<Wear, 'skin' | 'hair' | 'style' | 'beard' | 'specs'>, face: number, back: boolean, mood: Mood, hat?: (pen: Pen) => void) {
  const { look } = pen;
  const { skin, hair, style, beard, specs } = wear;
  const way = face < 0 ? -1 : 1;
  const sheen = light(look, hair, 0.22);
  if (style === 1) pen.ball(hair, -face * 0.5, -1.16, 0.46, 0.42);
  if (style === 3) for (const side of face ? [-way] : [-1, 1]) {
    pen.blob(hair, [[side * 0.8, -0.35], [side * 1.5, -0.45], [side * 1.72, 0.3], [side * 1.42, 0.95], [side * 1.05, 0.3]]);
    pen.ball(look.pale, side * 0.98, -0.16, 0.16, 0.2, 0, 0.05);
  }
  if (!back) {
    if (style === 2) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.18, 0.5], [1.06, 1.36], [0, 1.2], [-1.06, 1.36], [-1.18, 0.5], [-1.06, -0.6]]);
    if (style === 5) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.22, 0.2], [1.02, 0.72], [-1.02, 0.72], [-1.22, 0.2], [-1.06, -0.6]]);
    if (style === 4) for (let i = 0; i < 11; i++) pen.ball(hair, Math.cos(i * 0.4 + 2.72) * 0.94, -0.16 + Math.sin(i * 0.4 + 2.72) * 0.94, 0.38, 0.38, 0, pen.rim * 0.8);
  }
  for (const side of [-1, 1]) if (!face || side !== way) pen.ball(skin, side * 0.96 - face * 0.16, 0.1, 0.17, 0.22);
  pen.blob(skin, [[0, -1], [0.78, -0.68], [0.96, 0.06], [0.68, 0.74], [0, 1.02], [-0.68, 0.74], [-0.96, 0.06], [-0.78, -0.68]]);
  if (back) {
    const drop = style === 2 ? 1.36 : style === 5 ? 0.8 : style === 6 ? 0.5 : 0.62;
    if (style === 4) for (const [x, y, r] of [[-0.6, -0.6, 0.5], [0, -0.82, 0.52], [0.6, -0.6, 0.5], [-0.84, 0, 0.42], [0.84, 0, 0.42], [-0.5, 0.42, 0.44], [0.5, 0.42, 0.44], [0, 0.1, 0.7]]) pen.ball(hair, x, y, r, r, 0, pen.rim * 0.8);
    else pen.blob(hair, [[0, -1.12], [0.86, -0.74], [1.05, 0], [0.9, drop * 0.8], [0, drop], [-0.9, drop * 0.8], [-1.05, 0], [-0.86, -0.74]]);
    if (style !== 4) for (const x of [-0.45, 0, 0.45]) pen.curve(sheen, 0.06, [[x * 0.5, -0.8], [x * 1.3, -0.1], [x * 1.2, drop * 0.72]]);
    hat?.(pen);
    return;
  }
  const s = face * 0.3;
  if (style === 6) for (const side of [-1, 1]) pen.blob(hair, [[side * 0.86, -0.4], [side * 1.12, 0], [side * 1.0, 0.36], [side * 0.8, 0.1]]);
  else pen.form(hair, (c) => {
    c.moveTo(-1.02, 0.08);
    c.bezierCurveTo(-1.2, -1.38, 1.2, -1.38, 1.02, 0.08);
    if (style === 7) {
      c.quadraticCurveTo(0.94, -0.36, 0.72, -0.44);
      c.quadraticCurveTo(0, -0.34, -0.4 + s, -0.74);
      c.quadraticCurveTo(-0.86, -0.4, -1.02, 0.08);
    } else {
      c.quadraticCurveTo(0.9, -0.36, 0.42 + s, -0.5);
      c.quadraticCurveTo(-0.5 + s, -0.56, -0.8 + s * 0.6, -0.24);
      c.quadraticCurveTo(-0.94, -0.12, -1.02, 0.08);
    }
  });
  const line = distinct(skin, [look.ink, look.pale], 55);
  const blush = lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.24);
  const [a, b] = [s - 0.35 * (1 + (face > 0 ? 0 : -Math.abs(face) * 0.3)), s + 0.35 * (1 + (face < 0 ? 0 : -Math.abs(face) * 0.3))];
  const eyeY = 0.02;
  for (const x of [a, b]) {
    pen.disc(blush, x + (x < s ? -0.2 : 0.2) * (1 - Math.abs(face) * 0.5), 0.36, 0.17, 0.12);
    if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.09, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.14, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else pen.disc(line, x, eyeY, 0.1, 0.13);
    if (specs) {
      pen.form(withAlpha(near(look, 200, 0.75), 0.45), (c) => c.ellipse(x, eyeY + 0.02, 0.26, 0.26, 0, 0, TAU), 0.09, line);
    }
  }
  if (specs) pen.line(line, 0.08, [a + 0.24, eyeY], [b - 0.24, eyeY]);
  pen.disc(lerpColor(skin, look.ink, 0.2), s * 1.35, 0.22, 0.1, 0.075);
  const y = beard ? 0.7 : 0.56;
  if (beard === 2) {
    pen.blob(hair, [[-0.96, 0.16], [-0.66, 0.5], [s, 0.36], [0.66, 0.5], [0.96, 0.16], [0.84, 0.94], [s, 1.4], [-0.84, 0.94]]);
    pen.disc(skin, s, 0.68, 0.3, 0.17);
  }
  if (beard === 1) for (const side of [-1, 1]) pen.limb(hair, [[s + side * 0.05, 0.4], [s + side * 0.34, 0.46], [s + side * 0.6, 0.26]], [0.12, 0.12, 0.04], 0.05);
  if (mood === 'open') pen.disc(line, s, y + 0.02, 0.15, 0.17);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(s - 0.3, y - 0.1);
    c.quadraticCurveTo(s, y - 0.02, s + 0.3, y - 0.1);
    c.quadraticCurveTo(s, y + 0.44, s - 0.3, y - 0.1);
  }, 0);
  else if (mood === 'sour') pen.arc(line, 0.09, s, y + 0.2, 0.22, 1.2 * Math.PI, 1.8 * Math.PI);
  else if (mood === 'calm') pen.line(line, 0.09, [s - 0.16, y], [s + 0.16, y]);
  else pen.arc(line, 0.09, s, y - 0.2, 0.26, 0.16 * Math.PI, 0.84 * Math.PI);
  hat?.(pen);
}

// ── Shavings ─────────

interface Wood {
  wood: string;
  dark: string;
  lead: string;
}

interface Shaving {
  /** Inner and outer radius */
  r0: number;
  r1: number;
  /** From one angle to the other, clockwise */
  a0: number;
  a1: number;
  /** One for each side of the pencil that went by */
  lobes: number;
  paint: string;
  /** Below 1: seen from the side */
  squash?: number;
  /** The last turn rolls up */
  roll?: boolean;
  /** How far the lobes stand out */
  bulge?: number;
}

/** One curl from the sharpener: a wooden frill with a painted, scalloped rim and a dark inner edge */
function shaving(pen: Pen, { wood, dark, lead }: Wood, { r0, r1, a0, a1, lobes, paint, squash = 1, roll = true, bulge = 0.2 }: Shaving) {
  const { look } = pen;
  const spot = (r: number, a: number): Dot => [Math.cos(a) * r, Math.sin(a) * r * squash];
  const step = (a1 - a0) / lobes;
  const hem = (c: Ctx, r: number, join: boolean) => {
    if (!join) c.moveTo(...spot(r, a0));
    else c.lineTo(...spot(r, a0));
    for (let i = 0; i < lobes; i++) c.quadraticCurveTo(...spot(r + r1 * bulge * Math.min(1, step * 2.4), a0 + (i + 0.5) * step), ...spot(r, a0 + (i + 1) * step));
  };
  const whole = (c: Ctx) => {
    c.moveTo(...spot(r0, a0));
    hem(c, r1, true);
    for (let i = 0; i <= 10; i++) c.lineTo(...spot(r0, mix(a1, a0, i / 10)));
    c.closePath();
  };
  pen.form(wood, whole);
  const rim = (r1 - r0) * 0.17;
  pen.clip(whole, () => {
    const beyond = r1 * (1 + bulge);
    for (let i = 0; i < lobes; i++) {
      const [b, m, e] = [a0 + i * step, a0 + (i + 0.5) * step, a0 + (i + 1) * step];
      pen.facet(withAlpha(dark, 0.32), spot(r0 * 0.9, m + step * 0.2), spot(beyond, m), spot(beyond * 1.1, (m + e) / 2), spot(beyond, e), spot(r0 * 0.9, e));
      pen.facet(withAlpha(look.pale, 0.4), spot(r0, b), spot(beyond, b), spot(beyond, b + step * 0.16));
      if (pen.pixel * r1 > 34) for (const t of [0.24, 0.42, 0.66, 0.84]) {
        const [near0, far0] = [mix(r0, r1, 0.12 + ((i * 7 + t * 10) % 3) * 0.1), mix(r0, r1, 0.7 + ((i * 5 + t * 10) % 3) * 0.06)];
        pen.stroke(withAlpha(dark, 0.75), r1 * 0.008, (c) => {
          c.moveTo(...spot(near0, b + step * (t + (t - 0.5) * 0.1)));
          c.quadraticCurveTo(...spot((near0 + far0) / 2, b + step * (t + 0.05)), ...spot(far0, b + step * t));
        });
      }
    }
    pen.stroke(paint, rim * 2, (c) => hem(c, r1, false));
    pen.stroke(lerpColor(paint, look.ink, 0.35), rim * 0.22, (c) => hem(c, r1 - rim * 1.02, false));
    pen.stroke(light(look, paint, 0.7), rim * 0.3, (c) => hem(c, r1 - rim * 0.42, false));
    pen.stroke(lead, rim * 0.7, (c) => {
      for (let i = 0; i <= 12; i++) c.lineTo(...spot(r0, mix(a0, a1, i / 12)));
    });
  });
  if (!roll) return;
  // The end turns over and shows its pale back
  const lean = Math.min(0.5, step * 0.62);
  const lip = (c: Ctx) => {
    c.moveTo(...spot(r0, a1));
    c.quadraticCurveTo(...spot(mix(r0, r1, 0.5), a1 - lean * 1.1), ...spot(r1 * 1.03, a1 - lean));
    c.quadraticCurveTo(...spot(r1 * 1.16, a1 - lean * 0.2), ...spot(r1, a1));
    c.quadraticCurveTo(...spot(mix(r0, r1, 0.5), a1 + lean * 0.1), ...spot(r0, a1));
    c.closePath();
  };
  pen.form(light(look, wood, 0.5), lip);
  pen.clip(lip, () => {
    pen.stroke(paint, rim * 1.1, (c) => {
      c.moveTo(...spot(r1 * 1.03, a1 - lean));
      c.quadraticCurveTo(...spot(r1 * 1.16, a1 - lean * 0.2), ...spot(r1, a1));
    });
    pen.stroke(withAlpha(dark, 0.5), r1 * 0.012, (c) => {
      c.moveTo(...spot(r0 * 1.2, a1 - lean * 0.1));
      c.quadraticCurveTo(...spot(mix(r0, r1, 0.6), a1 - lean * 0.6), ...spot(r1 * 0.95, a1 - lean * 0.5));
    });
  });
}

// ── Dancers: one unit tall, the standing foot at the origin ─────────

type Dress = 'bell' | 'tutu' | 'tiers' | 'swirl';

interface Step {
  hip: Dot;
  neck: Dot;
  /** Elbow and hand, the one behind first */
  arms: readonly [readonly [Dot, Dot], readonly [Dot, Dot]];
  /** Knee and toe, the one behind first */
  legs: readonly [readonly [Dot, Dot], readonly [Dot, Dot]];
  nod?: number;
  face?: number;
  dress: Dress;
  /** Turn of the skirt */
  sway?: number;
  /** Feet that stand flat */
  flat?: boolean;
}

const STEPS: readonly Step[] = [
  // Pirouette
  { hip: [0, -0.53], neck: [0, -0.79], arms: [[[-0.15, -0.9], [-0.045, -1.05]], [[0.15, -0.9], [0.045, -1.05]]], legs: [[[0.17, -0.37], [0.025, -0.27]], [[0, -0.27], [0, 0]]], dress: 'tutu' },
  // Arabesque
  { hip: [0, -0.53], neck: [0.09, -0.77], arms: [[[-0.05, -0.68], [-0.2, -0.74]], [[0.23, -0.79], [0.39, -0.87]]], legs: [[[-0.22, -0.6], [-0.45, -0.72]], [[0, -0.27], [0.01, 0]]], nod: 0.1, face: 0.8, dress: 'swirl', sway: 0.5 },
  // Curtsy
  { hip: [0, -0.42], neck: [0.03, -0.67], arms: [[[-0.16, -0.57], [-0.29, -0.44]], [[0.19, -0.57], [0.31, -0.44]]], legs: [[[-0.17, -0.2], [-0.2, -0.01]], [[0.13, -0.24], [0.02, 0]]], nod: 0.28, face: 0.4, dress: 'tiers' },
  // A leap
  { hip: [0, -0.47], neck: [0.05, -0.73], arms: [[[-0.1, -0.84], [-0.23, -0.93]], [[0.2, -0.75], [0.35, -0.84]]], legs: [[[-0.22, -0.42], [-0.45, -0.36]], [[0.22, -0.44], [0.46, -0.4]]], face: 0.7, dress: 'bell', sway: 0.12 },
  // Second position
  { hip: [0, -0.51], neck: [0, -0.77], arms: [[[-0.17, -0.7], [-0.33, -0.78]], [[0.17, -0.7], [0.33, -0.78]]], legs: [[[-0.1, -0.26], [-0.16, 0]], [[0.1, -0.26], [0.16, 0]]], dress: 'tiers', flat: true },
  // A high kick
  { hip: [-0.02, -0.53], neck: [-0.09, -0.78], arms: [[[-0.21, -0.68], [-0.27, -0.52]], [[0.05, -0.66], [0.17, -0.6]]], legs: [[[-0.02, -0.27], [-0.03, 0]], [[0.16, -0.72], [0.33, -0.93]]], nod: -0.15, face: 0.5, dress: 'swirl', sway: -0.3 },
  // Turning with one arm up
  { hip: [0, -0.52], neck: [-0.03, -0.78], arms: [[[-0.18, -0.68], [-0.13, -0.54]], [[0.11, -0.92], [0.02, -1.06]]], legs: [[[-0.14, -0.31], [-0.2, -0.05]], [[0.01, -0.26], [0.04, 0]]], nod: -0.1, face: -0.5, dress: 'bell', sway: -0.14 },
  // Reaching for the moon
  { hip: [0, -0.52], neck: [0.05, -0.77], arms: [[[-0.1, -0.68], [-0.22, -0.6]], [[0.16, -0.93], [0.24, -1.06]]], legs: [[[-0.16, -0.32], [-0.36, -0.2]], [[0.01, -0.26], [0, 0]]], nod: 0.2, face: 0.6, dress: 'tiers' },
  // Bowing to the audience
  { hip: [-0.06, -0.5], neck: [0.14, -0.63], arms: [[[-0.02, -0.72], [-0.17, -0.82]], [[0.2, -0.48], [0.31, -0.36]]], legs: [[[-0.04, -0.25], [-0.03, 0]], [[0.1, -0.27], [0.21, -0.02]]], nod: 0.3, face: 0.9, dress: 'swirl', sway: 0.35 },
  // A deep plié
  { hip: [0, -0.36], neck: [0, -0.62], arms: [[[-0.17, -0.6], [-0.31, -0.7]], [[0.17, -0.6], [0.31, -0.7]]], legs: [[[-0.23, -0.24], [-0.13, 0]], [[0.23, -0.24], [0.13, 0]]], dress: 'tutu', flat: true },
];

interface Artist {
  skin: string;
  hair: string;
  bodice: string;
  tights: string;
  shoe: string;
  trim: string;
  paints: readonly [string, string, string];
  style: number;
  /** 1 is slim */
  wide: number;
  specs: boolean;
  mood: number;
}

function dancer(pen: Pen, step: Step, wear: Artist, wood: Wood, size: number) {
  const { look } = pen;
  const { skin, hair, bodice, tights, shoe, trim, paints, wide } = wear;
  const { hip, neck, arms, legs, nod = 0, face = 0, dress, sway = 0, flat = false } = step;
  const lean = Math.atan2(neck[0] - hip[0], hip[1] - neck[1]);
  const w = wide;
  const leg = ([knee, toe]: readonly [Dot, Dot], side: number) => {
    pen.limb(tights, [[hip[0] + side * 0.03 * w, hip[1]], knee, between(knee, toe, 0.86)], [0.036 * w, 0.025 * w, 0.015 * w]);
    const a = flat ? (side < 0 ? Math.PI : 0) + side * 0.12 : Math.atan2(toe[1] - knee[1], toe[0] - knee[0]);
    const heel = between(knee, toe, flat ? 0.95 : 0.84);
    const tip: Dot = flat ? [heel[0] + Math.cos(a) * 0.075, 0.004] : toe;
    pen.limb(shoe, [heel, between(heel, tip, 0.5), tip], [0.02, 0.021, 0.011]);
    if (!flat) for (const t of [0.7, 0.78]) {
      const [x, y] = between(knee, toe, t);
      const b = a + Math.PI / 2 + (t > 0.75 ? 0.5 : -0.5);
      pen.line(shoe, 0.009, [x - Math.cos(b) * 0.022 * w, y - Math.sin(b) * 0.022 * w], [x + Math.cos(b) * 0.022 * w, y + Math.sin(b) * 0.022 * w]);
    }
  };
  const arm = ([elbowAt, hand]: readonly [Dot, Dot], side: number) => {
    const shoulder: Dot = [neck[0] + Math.cos(lean) * side * 0.058 * w, neck[1] + 0.035 + Math.sin(lean) * side * 0.058 * w];
    pen.limb(skin, [shoulder, elbowAt, hand], [0.022 * w, 0.018 * w, 0.012 * w]);
    const a = Math.atan2(hand[1] - elbowAt[1], hand[0] - elbowAt[0]);
    // A hand with its fingers together and the thumb apart
    pen.limb(skin, [hand, [hand[0] + Math.cos(a) * 0.036, hand[1] + Math.sin(a) * 0.036]], [0.014, 0.007]);
    pen.limb(skin, [hand, [hand[0] + Math.cos(a + side) * 0.022, hand[1] + Math.sin(a + side) * 0.022]], [0.008, 0.005], 0);
  };
  const frill = (s: Omit<Shaving, 'paint'>, paint: string) => shaving(pen, wood, { ...s, r0: s.r0 * size, r1: s.r1 * size, paint });
  const skirt = (draw: () => void) => {
    pen.ctx.save();
    pen.ctx.translate(hip[0] + Math.sin(lean) * 0.03, hip[1] - 0.035);
    pen.ctx.rotate(lean * 0.5 + (dress === 'tutu' ? sway : 0));
    draw();
    pen.ctx.restore();
  };
  const Q = Math.PI / 2;
  if (dress === 'tutu') skirt(() => {
    frill({ r0: 0.05, r1: 0.285, a0: Math.PI - 0.12, a1: TAU + 0.12, lobes: 9, squash: 0.4, roll: false }, paints[1]);
  });
  arm(arms[0], -1);
  leg(legs[0], -1);
  leg(legs[1], 1);
  // Bodice
  const across = (along: number, side: number): Dot => [mix(neck[0], hip[0], along) + Math.cos(lean) * side * w, mix(neck[1], hip[1], along) + Math.sin(lean) * side * w];
  pen.limb(skin, [[neck[0], neck[1] + 0.05], [neck[0] + Math.sin(lean) * 0.05, neck[1] - 0.045]], [0.05 * w, 0.021], 0.01);
  const trunk = (c: Ctx) => {
    c.moveTo(...across(0.14, -0.066));
    c.quadraticCurveTo(...across(0.3, 0), ...across(0.14, 0.066));
    c.quadraticCurveTo(...across(0.5, 0.062), ...across(0.78, 0.042));
    c.lineTo(...across(1.02, 0.06));
    c.lineTo(...across(1.02, -0.06));
    c.lineTo(...across(0.78, -0.042));
    c.quadraticCurveTo(...across(0.5, -0.062), ...across(0.14, -0.066));
    c.closePath();
  };
  pen.form(bodice, trunk);
  pen.clip(trunk, () => {
    for (const t of [0.42, 0.56, 0.7]) pen.line(trim, 0.007, across(t, -0.018), across(t + 0.1, 0.018));
    for (const t of [0.42, 0.56, 0.7]) pen.line(trim, 0.007, across(t, 0.018), across(t + 0.1, -0.018));
  });
  for (const side of [-1, 1]) pen.line(bodice, 0.014, across(0.17, side * 0.052), across(0, side * 0.045));
  skirt(() => {
    if (dress === 'tutu') {
      frill({ r0: 0.045, r1: 0.29, a0: -0.1, a1: Math.PI + 0.1, lobes: 9, squash: 0.36 }, paints[0]);
      frill({ r0: 0.04, r1: 0.19, a0: -0.04, a1: Math.PI + 0.04, lobes: 7, squash: 0.36, roll: false }, paints[2]);
    } else if (dress === 'bell') {
      frill({ r0: 0.045, r1: 0.31, a0: Q - 1.12 + sway, a1: Q + 1.12 + sway, lobes: 7 }, paints[0]);
      frill({ r0: 0.045, r1: 0.18, a0: Q - 0.98 + sway, a1: Q + 0.9 + sway, lobes: 5 }, paints[1]);
    } else if (dress === 'tiers') {
      frill({ r0: 0.05, r1: 0.35, a0: Q - 0.95, a1: Q + 0.95, lobes: 8, bulge: 0.16, roll: false }, paints[0]);
      frill({ r0: 0.05, r1: 0.25, a0: Q - 1.02, a1: Q + 1.02, lobes: 7, bulge: 0.18, roll: false }, paints[1]);
      frill({ r0: 0.045, r1: 0.15, a0: Q - 1.1, a1: Q + 1.1, lobes: 5 }, paints[2]);
    } else {
      frill({ r0: 0.05, r1: 0.33, a0: Q - 0.85 + sway, a1: Q + 1.35 + sway, lobes: 8 }, paints[0]);
      frill({ r0: 0.045, r1: 0.22, a0: Q - 1.15 + sway, a1: Q + 0.75 + sway, lobes: 6 }, paints[1]);
    }
    pen.limb(trim, [[-0.045 * w, 0], [0, 0.006], [0.045 * w, 0]], [0.014, 0.016, 0.014]);
  });
  const tilt = lean * 0.7 + nod;
  pen.at(neck[0] + Math.sin(tilt) * 0.105, neck[1] - Math.cos(tilt) * 0.105, 0.07, (head) => {
    drawHead(head, { skin, hair, style: wear.style, beard: 0, specs: wear.specs }, face, false, pick(['smile', 'closed', 'smile', 'open', 'calm'] as const, wear.mood), (h) => {
      if (wear.style === 1) for (let k = -2; k <= 2; k++) h.ball(k ? trim : light(look, trim, 0.5), k * 0.32, -0.92 + Math.abs(k) * 0.12, 0.17, 0.17, 0, 0.09);
      else h.at(-0.62, -0.82, 1, (bow) => {
        for (const side of [-1, 1]) bow.blob(trim, [[0, 0], [side * 0.5, -0.34], [side * 0.6, 0.02], [side * 0.46, 0.3]], 0.1);
        bow.ball(trim, 0, 0, 0.13, 0.13, 0, 0.1);
      }, -0.5);
    });
  }, tilt, false, 0.13);
  arm(arms[1], 1);
}

// ── Pencils and the stage door ─────────

/** A pencil from its flat end at the origin to the point at y = -long, half as wide as `w` */
function pencil(pen: Pen, { wood, dark, lead }: Wood, paint: string, long: number, w: number) {
  const { look } = pen;
  const neckY = -long + w * 2.3;
  pen.form(paint, (c) => c.rect(-w, neckY, w * 2, -neckY));
  pen.flat(light(look, paint, 0.32), -w, neckY, w * 0.55, -neckY);
  pen.flat(deep(look, paint, 0.24), w * 0.45, neckY, w * 0.55, -neckY);
  pen.form(wood, (c) => {
    c.moveTo(-w, neckY);
    c.quadraticCurveTo(-w * 0.72, neckY + w * 0.5, -w * 0.45, neckY);
    c.quadraticCurveTo(0, neckY + w * 0.62, w * 0.45, neckY);
    c.quadraticCurveTo(w * 0.72, neckY + w * 0.5, w, neckY);
    c.lineTo(0, -long);
    c.closePath();
  });
  pen.facet(withAlpha(dark, 0.4), [w * 0.4, neckY + w * 0.1], [w, neckY], [0, -long]);
  pen.poly(lead, [[-w * 0.3, -long + w * 0.72], [w * 0.3, -long + w * 0.72], [0, -long]]);
}

/** Short after a long career, and still the star */
function oldStar(pen: Pen, wood: Wood, paint: string, boa: string, bloom: readonly string[]) {
  const { look } = pen;
  for (const side of [-1, 1]) {
    pen.line(wood.lead, 0.014, [side * 0.03, 0], [side * 0.036, 0.07]);
    pen.limb(wood.lead, [[side * 0.036, 0.07], [side * 0.07, 0.075]], [0.012, 0.009], 0);
  }
  pencil(pen, wood, paint, 0.27, 0.062);
  const line = distinct(paint, [look.ink, look.pale], 80);
  for (const side of [-1, 1]) {
    pen.stroke(line, 0.009, (c) => c.arc(side * 0.026, -0.093, 0.013, 0.05, Math.PI - 0.05));
    for (const k of [-0.5, 0, 0.5]) pen.line(line, 0.005, [side * 0.026 + Math.sin(k) * 0.013, -0.082], [side * 0.026 + Math.sin(k) * 0.022, -0.073]);
    pen.disc(withAlpha(near(look, 5, 0.55), 0.6), side * 0.042, -0.062, 0.011, 0.008);
  }
  pen.stroke(line, 0.009, (c) => c.arc(0, -0.066, 0.02, 0.2, Math.PI - 0.2));
  // The boa is a shaving, of course
  pen.at(0, -0.03, 1, (b) => shaving(b, wood, { r0: 0.03, r1: 0.105, a0: -0.25, a1: Math.PI + 0.25, lobes: 8, paint: boa, squash: 0.55 }));
  for (const side of [-1, 1]) pen.curve(wood.lead, 0.012, side < 0 ? [[-0.062, -0.02], [-0.12, 0.0], [-0.13, -0.05]] : [[0.062, -0.02], [0.13, -0.01], [0.125, -0.07]]);
  // Flowers from an admirer
  pen.poly(look.pale, [[0.1, -0.04], [0.15, -0.045], [0.18, -0.135], [0.08, -0.135]]);
  for (const [k, [x, y]] of [[0.09, -0.15], [0.13, -0.17], [0.172, -0.148], [0.13, -0.136]].entries()) {
    pen.ball(bloom[k % bloom.length], x, y, 0.024, 0.024, 0, 0.01);
    pen.disc(look.pale, x, y, 0.008);
  }
  pen.line(wood.lead, 0.012, [-0.13, -0.06], [-0.145, 0.075]);
  pen.disc(near(look, 45, 0.7), -0.13, -0.066, 0.014);
}

function stageDoor(pen: Pen, wood: Wood, metal: string, paints: readonly string[]) {
  const { look } = pen;
  const [shine, low] = [light(look, metal, 0.5), deep(look, metal, 0.34)];
  const glow = lerpColor(near(look, 46, 0.86), look.pale, 0.2);
  // The slot on top, where the finest frills come out
  pen.at(0.02, -0.27, 1, (p) => {
    shaving(p, wood, { r0: 0.03, r1: 0.19, a0: Math.PI * 1.08, a1: Math.PI * 1.92, lobes: 7, paint: paints[1] });
    shaving(p, wood, { r0: 0.03, r1: 0.12, a0: Math.PI * 1.04, a1: Math.PI * 1.8, lobes: 5, paint: paints[0] });
  });
  const block = (c: Ctx) => {
    c.moveTo(-0.23, 0.2);
    c.lineTo(-0.23, 0.12);
    c.quadraticCurveTo(-0.175, 0, -0.23, -0.13);
    c.lineTo(-0.23, -0.25);
    c.quadraticCurveTo(-0.23, -0.27, -0.21, -0.27);
    c.lineTo(0.21, -0.27);
    c.quadraticCurveTo(0.23, -0.27, 0.23, -0.25);
    c.lineTo(0.23, -0.13);
    c.quadraticCurveTo(0.175, 0, 0.23, 0.12);
    c.lineTo(0.23, 0.2);
    c.closePath();
  };
  pen.form(metal, block);
  pen.clip(block, () => {
    pen.flat(shine, -0.24, -0.28, 0.48, 0.028);
    pen.flat(low, 0.16, -0.28, 0.09, 0.5);
    pen.flat(withAlpha(shine, 0.8), -0.2, -0.24, 0.02, 0.44);
    for (let k = 0; k < 6; k++) for (const side of [-1, 1]) pen.line(low, 0.008, [side * 0.235, -0.07 + k * 0.026], [side * 0.18, -0.07 + k * 0.026]);
  });
  // The blade and its screw
  pen.poly(light(look, metal, 0.72), [[-0.17, -0.225], [0.14, -0.245], [0.15, -0.185], [-0.16, -0.165]]);
  pen.line(low, 0.006, [-0.16, -0.178], [0.148, -0.198]);
  pen.ball(shine, -0.01, -0.205, 0.024);
  pen.line(look.ink, 0.008, [-0.024, -0.196], [0.004, -0.214]);
  // The round hole is the door
  const hole = (c: Ctx) => {
    c.moveTo(-0.1, 0.2);
    c.lineTo(-0.1, -0.02);
    c.arc(0, -0.02, 0.1, Math.PI, TAU);
    c.lineTo(0.1, 0.2);
    c.closePath();
  };
  pen.stroke(low, 0.05, hole);
  pen.stroke(shine, 0.022, hole);
  pen.form(deep(look, metal, 0.82), hole);
  pen.clip(hole, () => {
    pen.facet(withAlpha(glow, 0.9), [0, -0.1], [0.2, 0.24], [-0.2, 0.24]);
    pen.ball(glow, 0, -0.085, 0.022);
    for (const side of [-1, 1]) pen.blob(paints[2], [[side * 0.11, -0.12], [side * 0.05, -0.12], [side * 0.075, 0.02], [side * 0.06, 0.21], [side * 0.11, 0.21]]);
  });
  // A star, but no name
  pen.poly(near(look, 45, 0.72), Array.from({ length: 10 }, (_, k) => polar(k % 2 ? 0.014 : 0.033, (k / 10) * TAU - Math.PI / 2, 0.155, -0.06)));
  for (const side of [-1, 1]) {
    pen.disc(withAlpha(glow, 0.35), side * 0.152, -0.12 + (side < 0 ? 0 : 0.0), 0.04);
    pen.ball(glow, side * 0.152, -0.12, 0.018);
  }
  pen.box(low, -0.27, 0.2, 0.54, 0.028, 0.008);
  pen.box(shine, -0.31, 0.226, 0.62, 0.03, 0.008);
}

// ── Other things that shavings can be. The radius is one. ─────────

interface Colours {
  wood: Wood;
  paints: readonly string[];
  fur: string;
  ink: string;
  metal: string;
}

function peacock(pen: Pen, { wood, paints, ink }: Colours) {
  const { look } = pen;
  const Q = Math.PI * 1.5;
  const body = near(look, 210, 0.4);
  for (const [k, [r, spread, lobes]] of [[1.0, 1.62, 13], [0.76, 1.5, 11], [0.52, 1.36, 8]].entries()) {
    pen.at(0, 0.42, 1, (p) => shaving(p, wood, { r0: 0.1, r1: r * 1.2, a0: Q - spread, a1: Q + spread, lobes, paint: paints[k % paints.length], bulge: 0.15 }));
    const eyes = lobes;
    for (let i = 0; i < eyes; i++) {
      const a = Q - spread + ((i + 0.5) / eyes) * spread * 2;
      const [x, y] = polar(r * 1.2 * 0.76, a, 0, 0.42);
      pen.ball(paints[(k + 2) % paints.length], x, y, 0.07, 0.055, a, 0.02);
      pen.disc(ink, x + Math.cos(a) * 0.012, y + Math.sin(a) * 0.012, 0.03, 0.026);
    }
  }
  for (const side of [-1, 1]) pen.line(ink, 0.035, [side * 0.07, 0.74], [side * 0.09, 1.0], [side * 0.18, 1.02]);
  pen.form(body, (c) => {
    c.moveTo(-0.08, -0.4);
    c.bezierCurveTo(-0.12, -0.05, -0.3, 0.1, -0.28, 0.44);
    c.bezierCurveTo(-0.26, 0.8, 0.26, 0.8, 0.28, 0.44);
    c.bezierCurveTo(0.3, 0.1, 0.12, -0.05, 0.08, -0.4);
    c.closePath();
  }, 0.03);
  for (const [x, y] of [[-0.1, 0.34], [0.1, 0.34], [0, 0.48], [-0.12, 0.58], [0.12, 0.58]]) pen.arc(light(look, body, 0.5), 0.022, x, y, 0.06, 0.2, Math.PI - 0.2);
  pen.ball(body, 0, -0.46, 0.15, 0.14, 0, 0.03);
  for (const k of [-1, 0, 1]) {
    pen.line(ink, 0.016, [k * 0.03, -0.58], [k * 0.09, -0.74]);
    pen.disc(paints[wrap(k, paints.length)], k * 0.09, -0.76, 0.034);
  }
  for (const side of [-1, 1]) {
    pen.disc(look.pale, side * 0.06, -0.48, 0.042);
    pen.disc(ink, side * 0.056, -0.475, 0.022);
  }
  pen.poly(near(look, 42, 0.74), [[-0.036, -0.42], [0.036, -0.42], [0, -0.33]], 0.02);
}

const THINGS: readonly ((pen: Pen, colours: Colours, roll: number) => void)[] = [
  (pen, { wood, paints, metal }) => { // A fan
    const Q = Math.PI * 1.5;
    pen.at(0, 0.62, 1, (p) => {
      shaving(p, wood, { r0: 0.52, r1: 1.42, a0: Q - 1.05, a1: Q + 1.05, lobes: 9, paint: paints[0], bulge: 0.12, roll: false });
      for (let k = 0; k <= 9; k++) p.line(deep(p.look, wood.wood, 0.5), 0.045, polar(0.1, Q - 1.05 + k * 0.2333), polar(0.6, Q - 1.05 + k * 0.2333));
      for (let k = 0; k < 9; k++) p.ball(paints[1 % paints.length], ...polar(0.94, Q - 0.933 + k * 0.2333), 0.07, 0.07, 0, 0.03);
      p.ball(metal, 0, 0, 0.11, 0.11, 0, 0.04);
      p.curve(paints[1 % paints.length], 0.05, [[0, 0.1], [0.1, 0.26], [0, 0.36]]);
      for (const x of [-0.07, 0, 0.07]) p.line(paints[1 % paints.length], 0.04, [0, 0.34], [x, 0.56]);
    });
  },
  (pen, { wood, paints, fur, ink }) => { // A cat with a grand collar
    const { look } = pen;
    const line = distinct(fur, [ink, look.pale], 90);
    pen.blob(fur, [[-0.42, 0.1], [0.42, 0.1], [0.62, 0.7], [0.5, 1.02], [-0.5, 1.02], [-0.62, 0.7]], 0.04);
    pen.limb(fur, [[0.5, 0.92], [0.98, 0.86], [0.98, 0.42]], [0.11, 0.1, 0.05], 0.04);
    for (const side of [-1, 1]) pen.ball(fur, side * 0.2, 0.96, 0.18, 0.11, 0, 0.04);
    pen.at(0, 0.04, 1, (p) => {
      shaving(p, wood, { r0: 0.2, r1: 0.88, a0: 0, a1: TAU, lobes: 13, paint: paints[0], squash: 0.62, bulge: 0.14 });
      shaving(p, wood, { r0: 0.2, r1: 0.62, a0: 0.2, a1: TAU + 0.2, lobes: 10, paint: paints[1 % paints.length], squash: 0.62, bulge: 0.14 });
    });
    pen.at(0, -0.28, 0.46, (head) => {
      for (const side of [-1, 1]) {
        head.blob(fur, [[side * 0.2, -0.75], [side * 0.72, -1.4], [side * 0.92, -1.36], [side * 1, -0.2]]);
        head.blob(lerpColor(fur, near(look, 355, 0.7), 0.55), [[side * 0.45, -0.76], [side * 0.74, -1.14], [side * 0.84, -0.5]], 0);
      }
      head.blob(fur, [[0, -0.9], [0.75, -0.7], [1.04, 0], [0.74, 0.74], [0, 0.86], [-0.74, 0.74], [-1.04, 0], [-0.75, -0.7]]);
      for (const side of [-1, 1]) {
        head.stroke(line, 0.1, (c) => c.arc(side * 0.42, -0.02, 0.2, Math.PI * 0.1, Math.PI * 0.9));
        for (const k of [0, 1]) head.line(line, 0.045, [side * 0.42, 0.36 + k * 0.1], [side * 1.24, 0.24 + k * 0.24]);
      }
      head.poly(near(look, 355, 0.62), [[-0.12, 0.24], [0.12, 0.24], [0, 0.38]], 0.05);
      head.curve(line, 0.07, [[-0.24, 0.46], [-0.1, 0.52], [0, 0.4], [0.1, 0.52], [0.24, 0.46]]);
    }, 0, false, 0.09);
  },
  (pen, { wood, paints, ink }) => { // A butterfly
    const wing = (side: number) => pen.at(0, 0, 1, (p) => {
      shaving(p, wood, { r0: 0.1, r1: 0.7, a0: 0.25, a1: 1.5, lobes: 4, paint: paints[1 % paints.length] });
      shaving(p, wood, { r0: 0.1, r1: 0.95, a0: -1.25, a1: 0.35, lobes: 5, paint: paints[0], roll: false });
      for (const [a, r] of [[-0.95, 0.6], [-0.6, 0.62], [-0.25, 0.6], [0.05, 0.56]]) p.ball(paints[2 % paints.length], ...polar(r, a), 0.07, 0.055, a, 0.025);
    }, 0, side < 0);
    wing(-1);
    wing(1);
    for (const side of [-1, 1]) {
      pen.curve(ink, 0.03, [[0, -0.36], [side * 0.12, -0.66], [side * 0.3, -0.78]]);
      pen.disc(ink, side * 0.3, -0.78, 0.05);
    }
    pen.limb(ink, [[0, -0.38], [0, 0], [0, 0.52]], [0.075, 0.095, 0.04]);
  },
  (pen, { wood, paints, ink }, roll) => { // A parasol, and who sits under it
    const { look } = pen;
    pen.line(ink, 0.09, [0, -0.7], [0, 0.96]);
    pen.line(wood.wood, 0.05, [0, -0.7], [0, 0.96]);
    pen.at(0, 0.1, 1, (p) => {
      shaving(p, wood, { r0: 0.05, r1: 1.02, a0: Math.PI * 1.1, a1: Math.PI * 1.9, lobes: 7, paint: paints[0], bulge: -0.12, roll: false });
      shaving(p, wood, { r0: 0.05, r1: 0.56, a0: Math.PI * 1.12, a1: Math.PI * 1.88, lobes: 5, paint: paints[1 % paints.length], bulge: -0.12, roll: false });
    });
    pen.ball(paints[2 % paints.length], 0, 0.06, 0.09, 0.09, 0, 0.03);
    // A small eraser on holiday
    const rubber = near(look, 350, 0.68);
    pen.at(roll < 0.5 ? -0.42 : 0.42, 0.94, 1, (p) => {
      p.box(rubber, -0.24, -0.42, 0.48, 0.42, 0.1, 0.035);
      p.flat(near(look, 215, 0.42), -0.24, -0.18, 0.48, 0.18, [0, 0, 0.1, 0.1]);
      for (const side of [-1, 1]) p.box(ink, side * 0.1 - 0.085, -0.34, 0.17, 0.1, 0.04, 0);
      p.line(ink, 0.03, [-0.05, -0.31], [0.05, -0.31]);
      p.arc(ink, 0.03, 0, -0.24, 0.05, 0.2, Math.PI - 0.2);
    }, roll < 0.5 ? -0.12 : 0.12);
  },
  (pen, { wood, paints }) => { // A rose
    const { look } = pen;
    const leaf = near(look, 135, 0.42);
    for (const [a, r] of [[2.4, 1.02], [0.6, 1.0], [-1.9, 0.96]]) pen.at(...polar(r * 0.75, a), 1, (p) => {
      p.blob(leaf, [[-0.34, 0], [0, -0.2], [0.42, 0], [0, 0.2]], 0.035);
      p.line(light(look, leaf, 0.4), 0.03, [-0.26, 0], [0.3, 0]);
    }, a);
    for (const [k, r] of [0.86, 0.66, 0.46, 0.28].entries()) shaving(pen, wood, { r0: r * 0.3, r1: r, a0: k * 2.1, a1: k * 2.1 + TAU * 0.94, lobes: 8 - k, paint: paints[k % 2 % paints.length], bulge: 0.16 });
    pen.ball(paints[0], 0, 0, 0.1, 0.1, 0, 0.03);
  },
  (pen, { wood, paints }) => { // Pencils who watch
    for (const [k, [x, y, long, turn]] of [[-0.52, 0.86, 1.3, -0.12], [0.5, 0.9, 1.1, 0.16], [0, 0.96, 1.62, 0.02]].entries()) pen.at(x, y, 1, (p) => {
      const paint = paints[k % paints.length];
      pencil(p, wood, paint, long, 0.2);
      const line = distinct(paint, [p.look.ink, p.look.pale], 80);
      for (const side of [-1, 1]) p.disc(line, side * 0.075, -long * 0.42, 0.032, 0.045);
      p.arc(line, 0.03, 0, -long * 0.36, 0.055, 0.2, Math.PI - 0.2);
      for (const side of [-1, 1]) p.curve(p.look.ink, 0.035, [[side * 0.2, -long * 0.26], [side * 0.3, -long * 0.2], [side * 0.07, -long * 0.2]]);
    }, turn);
  },
];

export const pencilShavingSkirts: PatternGenerator = {
  name: 'pencil-shaving-skirts',
  displayName: 'Pencil Shaving Skirts',
  description:
    'Curled pencil shavings become the finest dresses: wooden frills with painted, scalloped hems for dancers in every pose, and a peacock, a rose, a fan and a collar for the cat. The sharpener is the stage door, the shortest pencil the old star.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const skirtSize = getParam(options, paramDefs, 'skirtSize');
    const curls = getParam(options, paramDefs, 'curls');
    const dancers = getParam(options, paramDefs, 'dancers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 1, 175);
    const plan = rolls(forkRand(rand), 8);
    const layout = forkRand(rand);
    const wearAt = forkRand(rand);
    const seeds = rolls(wearAt, 16);

    const pen0 = new Pen(ctx, look, 1);
    const colors = look.single ? [look.brights[0], ink, look.brights[1]] : look.brights;
    const wood: Wood = {
      wood: look.single ? lerpColor(ink, pale, 0.8) : lerpColor(near(look, 32, 0.8), pale, 0.42),
      dark: look.single ? lerpColor(ink, pale, 0.45) : lerpColor(near(look, 24, 0.5), pale, 0.1),
      lead: night ? lerpColor(ink, pale, 0.28) : lerpColor(ink, pale, 0.14),
    };
    // Paper with large, faint scallops, smudged with graphite
    const paper = night ? lerpColor(bg, look.single ? pale : near(look, 230, 0.3), look.single ? 0.05 : 0.25) : bg;
    pen0.flat(paper, 0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0045);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const scale = 0.2;
    const faint = lerpColor(paper, night ? pale : colors[Math.floor(plan[0] * colors.length)], night ? 0.07 : 0.13);
    for (let row = Math.floor(-halfY / (scale * 0.5)) - 1; row <= halfY / (scale * 0.5) + 2; row++) for (let col = Math.floor(-halfX / scale) - 1; col <= halfX / scale + 1; col++) {
      const [x, y] = [(col + (wrap(row, 2) ? 0.5 : 0)) * scale, row * scale * 0.5];
      pen.form(paper, (c) => c.arc(x, y, scale * 0.52, 0, Math.PI), 0);
      for (const r of [0.5, 0.36, 0.22]) pen.arc(faint, 0.007, x, y, scale * r, 0, Math.PI);
    }

    const granularity = Math.min(width, height) / unit;
    const items = tossLayout(layout, {
      width, height, granularity,
      tiers: [{ radius: 0.205, jitter: 0.05 }, { radius: 0.1, jitter: 0.1 }, { radius: 0.045, jitter: 0.25, fill: 0.85 }, { radius: 0.015, jitter: 0.4, fill: 0.75 }],
      gap: 0.008,
    }).map((item) => ({ ...item, x: (item.x - width / 2) / unit, y: (item.y - height / 2) / unit, r: item.r / unit }));
    // Counted from the edge of the visible frame, so that an expanded canvas gives everybody the same number
    const visible = getOversampleScale(options);
    const outside = ({ x, y }: { x: number; y: number }) => Math.max(Math.abs(x) - halfX / visible, Math.abs(y) - halfY / visible);
    const byDistance = (tier: number) => items.filter((item) => item.tier === tier).sort((a, b) => outside(a) - outside(b));
    const metal = look.single ? lerpColor(ink, pale, 0.66) : lerpColor(near(look, 44, 0.66), pale, 0.05);
    const paintOf = (k: number) => {
      const color = colors[wrap(k + Math.floor(plan[1] * 7), colors.length)];
      return distinct(wood.wood, [color, deep(look, color, 0.3), ink], 95);
    };
    const dust = night ? lerpColor(paper, pale, 0.4) : lerpColor(paper, ink, 0.55);
    const graphite = (alpha: number) => withAlpha(night ? pale : ink, alpha);

    // Dust and small curls first
    for (const item of items) {
      const [a, b, c] = rolls(item.rand, 3);
      const { x, y, r, tier, rotation } = item;
      if (tier === 3) {
        if (r * unit < 2.2) continue;
        pen.at(x, y, r, (p) => {
          if (a < 0.6) for (let k = 0; k < 4; k++) p.disc(dust, Math.cos(k * 2.2 + b * 6) * 0.7, Math.sin(k * 2.6 + c * 6) * 0.7, 0.1 + ((k * 0.37 + b) % 0.16));
          else p.stroke(paintOf(Math.floor(b * 9)), 0.22, (path) => path.arc(0, 0, 0.6, rotation, rotation + 3.2));
        });
      } else if (tier === 2) {
        const kind = a < curls ? 0 : 1;
        if (kind === 0) pen.at(x, y, r, (p) => {
          const turns = 0.5 + b * 1.1;
          shaving(p, wood, { r0: 0.22, r1: 0.92, a0: 0, a1: turns * Math.PI, lobes: 3 + Math.floor(turns * 3.4), paint: paintOf(Math.floor(c * 9)) });
        }, rotation, c < 0.5, 0.06);
        else if (b < 0.5) pen.at(x, y, r, (p) => pencil(p, wood, paintOf(Math.floor(c * 9)), 1.6, 0.17), rotation, false, 0.06);
        else pen.at(x, y, r, (p) => p.stroke(graphite(0.4), 0.05, (path) => {
          for (let k = 0; k < 40; k++) path.lineTo(Math.cos(k * 0.5) * (0.1 + k * 0.02), Math.sin(k * 0.5) * (0.1 + k * 0.02));
        }));
      }
    }

    // Peacock, rose, fan, cat and butterfly
    const fur = distinct(paper, [ink, near(look, 28, 0.5), pale], 100);
    for (const [k, { x, y, r, rand: own }] of byDistance(1).entries()) {
      const [a, b] = rolls(own, 2);
      if (Math.abs(x) > halfX + r * 1.5 || Math.abs(y) > halfY + r * 1.5) continue;
      const kind = wrap(k * 5 + Math.floor(plan[2] * THINGS.length), THINGS.length);
      const paints = [0, 1, 2].map((n) => paintOf(k * 2 + n));
      pen.at(x, y, r * 1.02, (p) => THINGS[kind](p, { wood, paints, fur, ink, metal }, b), (a - 0.5) * 0.4, false, 0.034);
    }

    // The dancers, the stage door and the peacock
    const stage = byDistance(0);
    for (const [k, { x, y, r, rand: own }] of stage.entries()) {
      const [who, turn, side, ...more] = rolls(own, 14);
      if (Math.abs(x) > halfX + r * 1.6 || Math.abs(y) > halfY + r * 1.6) continue;
      const act = wrap(k + Math.floor(plan[3] * 8), 8);
      const paints = [paintOf(k), paintOf(k + 1), paintOf(k + 3)] as const;
      const mirror = side < 0.5;
      if (act === 3 || (who > dancers && turn < 0.15)) {
        pen.at(x, y + 0.02, r / 0.3, (p) => {
          stageDoor(p, wood, metal, paints);
          p.at(-0.17, 0.17, 1.02, (q) => oldStar(q, wood, distinct(metal, [near(look, 8, 0.5), paints[0], ink], 80), paints[1], [near(look, 350, 0.62), near(look, 45, 0.78)]));
        }, (turn - 0.5) * 0.12);
        continue;
      }
      if (act === 6 || who > dancers) {
        pen.at(x, y - r * 0.02, r * 0.84, (p) => peacock(p, { wood, paints, fur, ink, metal }), (turn - 0.5) * 0.2, mirror, 0.02);
        continue;
      }
      const skin = distinct(paper, [look.skins[wrap(k * 2 + Math.floor(plan[4] * 5), look.skins.length)], ...look.skins], 45);
      const skin2 = skin;
      const bodice = distinct(skin2, [paints[0], paints[1], ...colors, ink, pale], 90);
      const wear: Artist = {
        skin,
        hair: distinct(skin, [pick(look.hairs, more[0]), ...look.hairs, ink], 60),
        bodice,
        tights: more[1] < 0.55 ? skin : distinct(paper, [more[1] < 0.8 ? ink : lerpColor(paints[1], pale, 0.4), ink, pale], 80),
        shoe: distinct(paper, [paints[1], paints[0], ink], 90),
        trim: distinct(bodice, [near(look, 46, 0.76), pale, ink], 80),
        paints,
        style: pick([1, 1, 4, 5, 0, 1, 3, 7], more[2]),
        wide: 0.9 + more[3] * 0.75,
        specs: more[4] < 0.14,
        mood: more[5],
      };
      const step = STEPS[wrap(k * 3 + Math.floor(plan[5] * STEPS.length), STEPS.length)];
      pen.at(x, y, r / 0.545, (p) => {
        // What the pencil drew around the turn
        const mid = -0.5;
        p.ctx.translate(0, -mid);
        for (const [q, rx] of [[0, 0.44], [1, 0.38], [2, 0.31]]) p.stroke(graphite(0.32), 0.006, (c) => c.ellipse(0.01 * q, -0.03 + q * 0.012, rx, rx * 0.14, -0.04, seeds[q] * 3, seeds[q] * 3 + 4.4));
        for (const [q, s] of [[0, 1], [1, -1]]) p.stroke(graphite(0.3), 0.006, (c) => c.arc(0, mid, 0.5 + q * 0.012, s > 0 ? -0.7 : Math.PI - 0.5, s > 0 ? 0.35 : Math.PI + 0.5));
        dancer(p, step, wear, wood, skirtSize);
      }, (turn - 0.5) * 0.22, mirror, 0.0085);
    }
    ctx.restore();
  },
};
