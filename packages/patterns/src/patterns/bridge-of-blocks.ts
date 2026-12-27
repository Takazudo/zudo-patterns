import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'blockSize', label: 'Block Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bridgeSpan', label: 'Bridge Span', min: 0.85, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'walkers', label: 'Walkers', min: 1, max: 6, step: 1, defaultValue: 4 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

// ── Colours for many things ─────────

/** At least six clothes colours that differ from each other, whatever the palette holds */
function poolOf(look: Look): string[] {
  const levels = look.single ? [0.3, 0.52, 0.72, 0.4, 0.84, 0.62] : [0.5, 0.66, 0.4, 0.58, 0.74, 0.46];
  const count = Math.max(6, look.brights.length);
  return Array.from({ length: count }, (_, i) => toned(look, look.brights[i % look.brights.length], levels[(i + Math.floor(i / look.brights.length)) % levels.length]));
}

interface Scene {
  look: Look;
  pen: Pen;
  /** Half the picture, in units */
  halfX: number;
  halfY: number;
  pool: string[];
}
/** Puts the origin into the middle of the picture and scales it. The caller restores the context. */
function openScene(ctx: Ctx, options: PatternOptions, bg: string, fgColors: readonly string[], unit: number, rim: number): Scene {
  const look = lookOf(bg, fgColors);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { look, pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit, pool: poolOf(look) };
}
const single = (look: Look) => look.single;

// ── Blocks with faces. The deck of a bridge lies on y = 0, the water at DEPTH. ─────────

type Gaze = 'left' | 'right' | 'up' | 'down' | 'shut' | 'us';
type Smile = 'smile' | 'flat' | 'open' | 'strain';
const DEPTH = 1.5;
const THICK = 0.3;

interface Paint {
  red: string;
  blue: string;
  yellow: string;
  ink: string;
  white: string;
}

function face(pen: Pen, color: string, x: number, y: number, size: number, gaze: Gaze, smile: Smile, { ink, white }: Paint) {
  const dark = distinct(color, [ink, white], 120);
  const [gx, gy] = [gaze === 'left' ? -1 : gaze === 'right' ? 1 : 0, gaze === 'up' ? -1 : gaze === 'down' ? 1 : 0];
  const [cx, cy] = [x + gx * size * 0.3, y + gy * size * 0.2];
  for (const s of [-1, 1]) {
    if (gaze === 'shut') pen.arc(dark, size * 0.12, cx + s * size * 0.4, cy, size * 0.17, 0.1, Math.PI - 0.1);
    else pen.disc(dark, cx + s * size * 0.4, cy, size * 0.125, size * 0.17);
  }
  const my = cy + size * 0.44;
  if (smile === 'smile') pen.arc(dark, size * 0.12, cx, my - size * 0.18, size * 0.27, 0.35, Math.PI - 0.35);
  else if (smile === 'flat') pen.line(dark, size * 0.12, [cx - size * 0.18, my], [cx + size * 0.18, my]);
  else if (smile === 'open') pen.disc(dark, cx, my, size * 0.11, size * 0.15);
  else pen.line(dark, size * 0.1, [cx - size * 0.26, my + size * 0.05], [cx - size * 0.09, my - size * 0.05], [cx + size * 0.09, my + size * 0.05], [cx + size * 0.26, my - size * 0.05]);
}

const disc = (pen: Pen, color: string, x: number, y: number, r: number) => pen.disc(color, x, y, r);
const dome = (pen: Pen, color: string, x: number, y: number, r: number) => pen.form(color, (c) => {
  c.arc(x, y, r, Math.PI, TAU);
  c.closePath();
}, 0);

type Walk = 'square' | 'circle' | 'triangle' | 'bar' | 'half';
/** A small shape on legs, standing on y = 0, about 0.6 high */
function walker(pen: Pen, form: Walk, color: string, step: number, gaze: Gaze, smile: Smile, paint: Paint) {
  const { ink } = paint;
  const swing = Math.sin(step * TAU) * 0.09;
  for (const s of [-1, 1]) pen.line(ink, 0.042, [s * 0.08, -0.16], [s * 0.08 + s * swing, 0], [s * 0.08 + s * swing + 0.06, 0]);
  if (form === 'square') pen.flat(color, -0.2, -0.54, 0.4, 0.4);
  else if (form === 'circle') disc(pen, color, 0, -0.36, 0.23);
  else if (form === 'half') dome(pen, color, 0, -0.14, 0.28);
  else if (form === 'bar') pen.flat(color, -0.1, -0.86, 0.2, 0.72);
  else pen.facet(color, [0, -0.62], [0.28, -0.14], [-0.28, -0.14]);
  face(pen, color, 0.02, form === 'bar' ? -0.68 : form === 'triangle' ? -0.3 : form === 'half' ? -0.27 : -0.4, form === 'bar' ? 0.15 : 0.23, form === 'square' || form === 'circle' ? gaze : 'us', smile, paint);
}

/** One way to build. Each bay is `span` wide and centred; a bay may stand above the deck too. */
type Bay = (pen: Pen, span: number, size: number, paint: Paint, own: Rand) => void;

const arches: Bay = (pen, span, size, paint, own) => {
  // The half circle carries, on two blocks
  const { red, blue, yellow, ink, white } = paint;
  const [a, b] = rolls(own, 2);
  const r = Math.min(span * 0.4, DEPTH - 0.34) * Math.min(1.06, 0.55 + size * 0.45);
  const under = THICK;
  const color = a < 0.5 ? red : blue;
  dome(pen, color, 0, under + r, r);
  face(pen, color, 0, under + r * 0.52, 0.52, a < 0.3 ? 'shut' : 'us', b < 0.5 ? 'smile' : 'strain', paint);
  const low = DEPTH - under - r;
  if (low > 0.02) for (const s of [-1, 1]) pen.flat(ink, s * r * 0.68 - 0.24, under + r, 0.48, low + 0.2);
  // Circles between the arches are asked to stand still
  const c = 0.36 * size;
  disc(pen, yellow, span / 2, under + c, c);
  face(pen, yellow, span / 2, under + c * 0.9, c * 0.95, b < 0.5 ? 'left' : 'right', 'open', paint);
  pen.facet(white === color ? ink : white, [span / 2 - c * 0.8, DEPTH + 0.1], [span / 2 - c * 0.42, under + c * 1.86], [span / 2 + c * 0.42, under + c * 1.86], [span / 2 + c * 0.8, DEPTH + 0.1]);
};

const squares: Bay = (pen, span, size, paint, own) => {
  // Two squares hold hands across the gap, on two more
  const { red, blue, yellow, ink, white } = paint;
  const [a, b] = rolls(own, 2);
  const w = Math.min(0.86 * size, span * 0.34);
  const under = THICK;
  const [left, right] = a < 0.5 ? [red, yellow] : [yellow, blue];
  const x = span * 0.27;
  for (const [s, color] of [[-1, left], [1, right]] as const) {
    pen.flat(color, s * x - w / 2, under, w, Math.min(w, DEPTH - under + 0.1));
    face(pen, color, s * x, under + w * 0.4, w * 0.5, s < 0 ? 'right' : 'left', b < 0.5 ? 'smile' : 'open', paint);
    const rest = DEPTH - under - w;
    if (rest > 0.03) pen.flat(s < 0 ? ink : white, s * x - w * 0.62, under + w, w * 1.24, rest + 0.12);
  }
  // Their hands
  const y = under + w * 0.68;
  pen.line(ink, 0.075, [-x + w / 2, y], [0, y + 0.14], [x - w / 2, y]);
  pen.disc(left, -0.05, y + 0.14, 0.085);
  pen.disc(right, 0.05, y + 0.14, 0.085);
};

const towers: Bay = (pen, span, size, paint, own) => {
  // The triangle has the view, bars hang the deck from it
  const { red, blue, yellow, ink } = paint;
  const [a, b] = rolls(own, 2);
  const h = 1.42 * Math.min(1.1, 0.5 + size * 0.5);
  const w = 0.62 * size;
  const color = a < 0.5 ? yellow : red;
  for (let i = 1; i < 5; i++) for (const s of [-1, 1]) pen.line(ink, 0.05, [0, -h * (0.99 - i * 0.14)], [s * span * (0.52 - i * 0.075), 0]);
  pen.facet(color, [0, -h], [w, 0], [-w, 0]);
  face(pen, color, 0, -h * 0.32, 0.42, a < 0.4 ? 'up' : b < 0.5 ? 'left' : 'right', 'smile', paint);
  // Below stands a bar on a broad foot
  pen.flat(blue, -0.24 * size, THICK, 0.48 * size, DEPTH - THICK - 0.24);
  face(pen, blue, 0, THICK + 0.38, 0.32, 'us', b < 0.5 ? 'strain' : 'flat', paint);
  pen.flat(ink, -0.62 * size, DEPTH - 0.26, 1.24 * size, 0.4);
  for (const s of [-1, 1]) {
    const r = 0.27 * size;
    disc(pen, s < 0 ? red : yellow, s * span * 0.35, THICK + r, r);
    face(pen, s < 0 ? red : yellow, s * span * 0.35, THICK + r * 0.9, r * 0.95, s < 0 ? 'right' : 'left', 'open', paint);
    pen.flat(ink, s * span * 0.35 - 0.1, THICK + r * 1.94, 0.2, DEPTH - THICK - r * 1.94 + 0.1);
  }
};

const BAYS = [arches, squares, towers] as const;

// scheme-mode: semantic — bg and pale tones make the wall, the three strongest hues the blocks
export const bridgeOfBlocks: PatternGenerator = {
  name: 'bridge-of-blocks',
  displayName: 'Bridge of Blocks',
  description:
    'Every shape helps with the bridge, and the circle is asked to stand still: a half circle is the arch, two squares hold hands, the triangle has the view, and a small bar walks over it all first.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'blockSize');
    const spanBy = getParam(options, paramDefs, 'bridgeSpan');
    const walkers = getParam(options, paramDefs, 'walkers');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.12, 28);
    const [slideX, slideY, first, dyeing] = rolls(forkRand(rand), 4);
    const bayAt = forkPlaces(rand);
    const walkAt = forkPlaces(rand);
    const { look, pen, halfX, halfY } = openScene(ctx, options, bg, fgColors, unit, 0);
    const { ink, pale, single, night } = look;

    const by = (k: number) => lerpColor(ink, pale, k);
    const white = pale;
    const dark = single ? by(night ? 0.72 : 0.02) : night ? lerpColor(ink, pale, 0.86) : ink;
    const paint: Paint = single
      ? { red: by(night ? 0.52 : 0.34), blue: by(night ? 0.34 : 0.52), yellow: by(night ? 0.92 : 0.72), ink: dark, white: by(night ? 0.98 : 1) }
      : { red: near(look, 6, 0.5), blue: near(look, 222, night ? 0.5 : 0.38), yellow: near(look, 46, 0.72), ink: dark, white };
    const walls = single ? (night ? [0.05, 0.11, 0.16] : [0.96, 0.88, 0.92]).map(by) : night ? [lerpColor(bg, ink, 0.3), lerpColor(near(look, 222, 0.2), bg, 0.5), lerpColor(near(look, 280, 0.18), bg, 0.5)] : [lerpColor(pale, near(look, 46, 0.84), 0.2), lerpColor(pale, near(look, 190, 0.8), 0.32), lerpColor(pale, near(look, 6, 0.82), 0.24)];
    const water = single ? by(night ? 0.24 : 0.8) : night ? lerpColor(near(look, 205, 0.34), bg, 0.2) : near(look, 200, 0.7);

    const pitch = 3.55;
    const offY = slideY * pitch;
    for (let row = Math.floor((-halfY - offY) / pitch) - 1; row * pitch + offY - 2 < halfY; row++) {
      const deck = row * pitch + offY;
      if (deck + DEPTH + 0.6 < -halfY) continue;
      const wall = walls[wrap(row, 3)];
      pen.flat(wall, -halfX - 0.2, deck - pitch + DEPTH + 0.4, halfX * 2 + 0.4, pitch);
      // One way to build for each row
      const way = wrap(row + Math.floor(first * 3), 3);
      const span = [3.3, 2.9, 3.7][way] * spanBy;
      const shift = slideX * span + wrap(row, 2) * span * 0.37;
      // A sun or a hill of the same strict kind behind
      for (let i = Math.floor(-halfX / 8) - 1; i * 8 < halfX + 8; i++) {
        const [a, b] = rolls(bayAt(row, i, 9), 2);
        const x = (i + a * 0.6) * 8;
        const shade = lerpColor(wall, night ? pale : ink, night ? 0.1 : 0.07);
        if (b < 0.5) pen.disc(shade, x, deck - 0.5, 1.05);
        else pen.facet(shade, [x - 1.7, deck + DEPTH], [x, deck - 1.4], [x + 1.7, deck + DEPTH]);
      }
      const from = Math.floor((-halfX - shift) / span) - 1;
      const to = Math.ceil((halfX - shift) / span) + 1;
      const tint = { ...paint };
      if (wrap(row, 2)) [tint.red, tint.blue] = [paint.blue, paint.red];
      for (let k = from; k <= to; k++) pen.at(k * span + shift, deck, 1, (p) => BAYS[way](p, span, size, tint, bayAt(row, k)));
      pen.flat(water, -halfX - 0.2, deck + DEPTH, halfX * 2 + 0.4, 0.42);
      for (let k = from * 2; k <= to * 2; k++) {
        const x = (k * span) / 2 + shift;
        pen.flat(lerpColor(water, white, night ? 0.25 : 0.55), x - 0.5, deck + DEPTH + 0.12 + wrap(k, 2) * 0.12, 0.7, 0.06);
      }
      // The deck: long bars, end to end, each with a face
      const long = span * 0.5;
      for (let k = from * 2; k <= to * 2; k++) {
        const x = k * long + shift;
        const color = [tint.ink, tint.white, tint.blue][wrap(k + row, 3)];
        pen.flat(color, x, deck, long, THICK);
        face(pen, color, x + long * 0.5, deck + THICK * 0.4, 0.17, wrap(k, 4) === 1 ? 'up' : wrap(k, 4) === 3 ? 'shut' : 'us', wrap(k, 2) ? 'flat' : 'smile', paint);
      }
      // Those who cross
      const gap = span / walkers;
      for (let k = Math.floor((-halfX - shift) / gap) - 1; k * gap + shift < halfX + gap; k++) {
        const own = walkAt(row, k);
        const [a, b, c, d] = rolls(own, 4);
        let x = (k + 0.5 + (a - 0.5) * 0.3) * gap + shift;
        // Nobody walks through the triangle
        if (way === 2) {
          const near0 = Math.round((x - shift) / span) * span + shift;
          if (Math.abs(x - near0) < 0.86 * size) x = near0 + (x < near0 ? -1 : 1) * (0.86 * size + a * 0.2);
        }
        const form = (['bar', 'square', 'circle', 'half', 'triangle'] as const)[wrap(k + Math.floor(dyeing * 5), 5)];
        const choices = [paint.red, paint.yellow, paint.blue, paint.ink];
        const color = distinct(wall, [choices[Math.floor(b * 4)], ...choices], 80);
        pen.at(x, deck, 0.92 * (form === 'bar' ? 1.05 : 0.88 + d * 0.2), (p) => walker(p, form, color, c, 'right', d < 0.5 ? 'smile' : 'open', paint), 0, wrap(row, 2) === 1);
      }
    }
    ctx.restore();
  },
};
