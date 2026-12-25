import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cupSize', label: 'Cup Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'storm', label: 'Storm', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'voyages', label: 'Voyages', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.75 }),
];
const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#7d4e37'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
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
    /** Makes flat drawings larger all round */
    readonly grow = 0,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor, grow } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor, grow / size));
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
    if (flatColor && this.grow > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = this.grow * 2;
      ctx.strokeStyle = flatColor;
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
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 300 ? 16 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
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
    trace(this.grow);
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
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel) + this.grow * 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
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

// ── The sea in a cup. A cup is one unit wide, its rim lies around the origin. ─────────

/** How flat a circle on the table looks */
const FLAT = 0.54;

interface Tea {
  dark: string;
  mid: string;
  light: string;
  foam: string;
}

interface Sea {
  tea: Tea;
  storm: number;
  /** 1 or -1: which way it turns */
  spin: number;
  own: readonly number[];
}

/** The whirl on the surface: bands that wind into a dark eye. The circle has the radius 1. */
function drawWhirl(pen: Pen, { tea, storm, spin, own }: Sea) {
  const { ctx, pixel, look } = pen;
  const [ex, ey] = [(own[0] - 0.5) * 0.36, (own[1] - 0.35) * 0.3];
  const turns = 0.55 + storm * 0.75;
  const arms = 4;
  const steps = pixel > 90 ? 46 : 28;
  /** A point on an arm: s runs from the eye (0) to beyond the rim (1) */
  const at = (arm: number, s: number, off: number): Dot => {
    const wave = Math.sin(s * 17 + arm * 2.4 + own[2] * 6) * 0.03 + Math.sin(s * 37 + arm * 5 + own[3] * 6) * 0.014;
    const r = 0.09 + s ** 1.25 * 1.45 + (off + wave * storm) * (0.25 + s);
    const turn = own[4] * TAU + (arm / arms) * TAU + spin * turns * TAU * (1 - s) ** 1.5;
    return [ex + Math.cos(turn) * r, ey + Math.sin(turn) * r];
  };
  const band = (arm: number, from: number, to: number, color: string) => {
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) ctx.lineTo(...at(arm, i / steps, from));
    for (let i = steps; i >= 0; i--) ctx.lineTo(...at(arm, i / steps, to));
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  };
  pen.flat(tea.mid, -1.2, -1.2, 2.4, 2.4);
  for (let arm = 0; arm < arms; arm++) {
    band(arm, 0.0, 0.26, tea.dark);
    band(arm, 0.06, 0.15, lerpColor(tea.dark, look.ink, 0.35));
    band(arm, 0.34, 0.44, tea.light);
    band(arm, 0.5, 0.53, lerpColor(tea.light, tea.foam, 0.4));
  }
  const eye = ctx.createRadialGradient(ex, ey, 0.02, ex, ey, 0.42);
  eye.addColorStop(0, lerpColor(tea.dark, look.ink, 0.75));
  eye.addColorStop(0.35, withAlpha(lerpColor(tea.dark, look.ink, 0.55), 0.85));
  eye.addColorStop(1, withAlpha(tea.dark, 0));
  pen.disc(eye, ex, ey, 0.42);
  // Foam rides on the edge of every arm
  const many = Math.round((pixel > 90 ? 34 : 20) * (0.4 + storm * 0.6));
  for (let arm = 0; arm < arms; arm++) {
    band(arm, 0.27 - 0.022 * storm, 0.285 + 0.01 * storm, tea.foam);
    for (let i = 0; i < many; i++) {
      const s = 0.2 + (i / many) * 0.8;
      const jitter = own[(i * 3 + arm) % own.length];
      const [x, y] = at(arm, s, 0.285 + (jitter - 0.5) * 0.09);
      const r = (0.012 + jitter * 0.032) * (0.5 + s) * (0.6 + storm * 0.6);
      pen.disc(tea.foam, x, y, r, r * 1.05);
    }
  }
}

/** One steep wave with claws of foam. It is one unit high and breaks to the right. */
function crest(pen: Pen, { tea, own }: Sea, phase: number) {
  const { ctx, look } = pen;
  const lean = (own[phase % own.length] - 0.5) * 0.2;
  const outline: Dot[] = [[-1.05, 0.06], [-0.66, -0.22], [-0.28, -0.68], [0.1 + lean, -0.98], [0.44 + lean, -0.94], [0.68 + lean, -0.62], [0.5 + lean, -0.7], [0.3 + lean, -0.62], [0.2, -0.36], [0.34, -0.08], [0.72, 0.06]];
  const trace = (c: Ctx) => {
    c.moveTo(...outline[0]);
    traceSmooth(c, outline, false);
    c.quadraticCurveTo(0, 0.2, ...outline[0]);
  };
  const fill = ctx.createLinearGradient(0, -1, 0, 0.1);
  fill.addColorStop(0, tea.light);
  fill.addColorStop(0.5, tea.mid);
  fill.addColorStop(1, tea.dark);
  pen.form(fill, trace, 0.03, lerpColor(tea.dark, look.ink, 0.4));
  pen.clip(trace, () => {
    // The hollow side is in the shade, the back is full of streaks
    pen.blob(lerpColor(tea.dark, look.ink, 0.25), [[0.72, 0.1], [0.3, -0.04], [0.14, -0.36], [0.24 + lean, -0.66], [0.52 + lean, -0.8], [0.8, -0.7], [0.9, -0.2]], 0);
    for (let i = 0; i < 4; i++) {
      const t = i * 0.13;
      pen.curve(i % 2 ? tea.dark : lerpColor(tea.light, tea.foam, 0.45), 0.035, [[-0.8 + t * 1.6, 0.05], [-0.42 + t, -0.28], [-0.1 + t * 0.8, -0.62 + t * 0.3], [0.2 + lean + t * 0.4, -0.82 + t * 0.25]]);
    }
  });
  // Foam along the back, and claws at the tip
  const spots: Dot[] = [[-0.5, -0.43], [-0.34, -0.62], [-0.16, -0.79], [0.03, -0.92], [0.2 + lean, -1.0], [0.38 + lean, -1.0], [0.53 + lean, -0.92], [0.64 + lean, -0.8], [0.7 + lean, -0.66]];
  spots.forEach(([x, y], i) => {
    const r = 0.055 + own[(i + phase) % own.length] * 0.05 + i * 0.004;
    pen.disc(tea.foam, x, y, r);
  });
  for (let i = 0; i < 5; i++) {
    const [x, y] = [0.34 + lean + i * 0.085, -0.9 + i * 0.055];
    pen.limb(tea.foam, [[x, y], [x + 0.03, y + 0.12], [x - 0.03, y + 0.2]], [0.045, 0.032, 0.008], 0);
  }
  for (let i = 0; i < 6; i++) {
    const roll = own[(i * 2 + phase) % own.length];
    pen.disc(tea.foam, 0.6 + lean + i * 0.09, -1.02 + roll * 0.42 - i * 0.03, 0.02 + roll * 0.026);
  }
}

/** Foam where something meets the water */
function wash(pen: Pen, tea: Tea, x: number, y: number, half: number) {
  for (let i = 0; i <= 8; i++) {
    const t = i / 8 - 0.5;
    pen.disc(tea.foam, x + t * 2 * half, y + (0.25 - t * t) * half * 0.35, half * (i % 2 ? 0.17 : 0.12), half * (i % 2 ? 0.1 : 0.075));
  }
}

// ── Cups ─────────

interface CupShape {
  /** Height, half width at the belly, half width at the foot */
  tall: number;
  belly: number;
  foot: number;
  handle: 'ring' | 'ear' | 'square' | 'twin' | 'none';
  /** Bumps along the rim */
  waves?: number;
  decor: 'flowers' | 'stripes' | 'flutes' | 'dots' | 'scales' | 'facets' | 'checks' | 'petals' | 'mended' | 'zigzag';
}

const CUPS: readonly CupShape[] = [
  { tall: 0.42, belly: 0.46, foot: 0.2, handle: 'ear', decor: 'flowers' },
  { tall: 0.5, belly: 0.5, foot: 0.44, handle: 'ring', decor: 'stripes' },
  { tall: 0.4, belly: 0.4, foot: 0.18, handle: 'ear', waves: 12, decor: 'flutes' },
  { tall: 0.44, belly: 0.5, foot: 0.24, handle: 'twin', decor: 'dots' },
  { tall: 0.5, belly: 0.49, foot: 0.32, handle: 'none', decor: 'scales' },
  { tall: 0.46, belly: 0.42, foot: 0.3, handle: 'square', decor: 'facets' },
  { tall: 0.52, belly: 0.52, foot: 0.46, handle: 'ring', decor: 'checks' },
  { tall: 0.42, belly: 0.47, foot: 0.16, handle: 'ear', waves: 9, decor: 'petals' },
  { tall: 0.46, belly: 0.5, foot: 0.28, handle: 'none', decor: 'mended' },
  { tall: 0.44, belly: 0.44, foot: 0.26, handle: 'square', decor: 'zigzag' },
];

interface China {
  body: string;
  trim: string;
  second: string;
  inside: string;
}

const rimPath = (c: Ctx, { waves = 0 }: CupShape, more: number) => {
  if (!waves) {
    c.ellipse(0, 0, 0.5 + more, (0.5 + more) * FLAT, 0, 0, TAU);
    return;
  }
  for (let i = 0; i <= 72; i++) {
    const a = (i / 72) * TAU;
    const r = 0.5 + more + Math.abs(Math.sin((a * waves) / 2)) * 0.022 - 0.01;
    c.lineTo(Math.cos(a) * r, Math.sin(a) * r * FLAT);
  }
  c.closePath();
};

function bodyPath(c: Ctx, { tall, belly, foot }: CupShape) {
  c.moveTo(-0.5, 0);
  c.bezierCurveTo(-0.5, tall * 0.35, -belly - 0.02, tall * 0.72, -foot, tall);
  c.quadraticCurveTo(0, tall + foot * FLAT * 1.05, foot, tall);
  c.bezierCurveTo(belly + 0.02, tall * 0.72, 0.5, tall * 0.35, 0.5, 0);
  c.closePath();
}

function saucer(pen: Pen, { tall }: CupShape, { body, trim, second }: China) {
  const y = tall - 0.02;
  pen.disc(withAlpha(pen.look.ink, 0.2), 0.03, y + 0.075, 0.74, 0.4);
  pen.ball(deep(pen.look, body, 0.25), 0, y + 0.035, 0.71, 0.71 * FLAT);
  pen.ball(body, 0, y, 0.71, 0.71 * FLAT);
  pen.stroke(trim, 0.026, (c) => c.ellipse(0, y, 0.665, 0.665 * FLAT, 0, 0, TAU));
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * TAU;
    pen.disc(second, Math.cos(a) * 0.59, y + Math.sin(a) * 0.59 * FLAT, 0.022, 0.014);
  }
  pen.disc(deep(pen.look, body, 0.16), 0, y + 0.01, 0.44, 0.44 * FLAT);
}

function handles(pen: Pen, shape: CupShape, { body, trim }: China) {
  const { tall, handle } = shape;
  const ring = (points: Dot[], side: number) => {
    const line = points.map(([x, y]): Dot => [x * side, y * tall]);
    pen.limb(trim, line, [0.045, 0.05, 0.04, 0.042]);
    pen.limb(body, line, [0.024, 0.027, 0.02, 0.02], 0);
  };
  if (handle === 'ear' || handle === 'twin') for (const side of handle === 'twin' ? [-1, 1] : [1]) ring([[0.46, 0.18], [0.7, -0.02], [0.72, 0.42], [0.4, 0.68]], side);
  if (handle === 'ring') ring([[0.47, 0.18], [0.74, 0.12], [0.74, 0.66], [0.45, 0.72]], 1);
  if (handle === 'square') {
    pen.stroke(deep(pen.look, trim, 0.7), 0.1, (c) => { c.moveTo(0.44, 0.07); c.lineTo(0.7, 0.05); c.lineTo(0.62, tall * 0.7); c.lineTo(0.38, tall * 0.66); });
    pen.stroke(trim, 0.075, (c) => { c.moveTo(0.44, 0.07); c.lineTo(0.7, 0.05); c.lineTo(0.62, tall * 0.7); c.lineTo(0.38, tall * 0.66); });
  }
}

function drawCupBody(pen: Pen, shape: CupShape, { body, trim, second }: China) {
  const { ctx, look } = pen;
  const { tall, decor } = shape;
  const trace = (c: Ctx) => bodyPath(c, shape);
  pen.form(body, trace);
  pen.clip(trace, () => {
    /** A place on the round front: turn from -1 to 1, depth from 0 to 1 */
    const spot = (turn: number, depth: number): Dot => [Math.sin(turn * 1.5) * mix(0.5, shape.foot, depth ** 2.2), depth * tall + Math.cos(turn * 1.5) * 0.27 * (1 - depth * 0.45)];
    if (decor === 'flowers') for (let i = -3; i <= 3; i++) {
      const [x, y] = spot(i / 3.4, i % 2 ? 0.3 : 0.52);
      const wide = Math.cos((i / 3.4) * 1.5);
      pen.curve(second, 0.016, [spot((i - 0.6) / 3.4, 0.42), [x, y], spot((i + 0.6) / 3.4, 0.42)]);
      for (let k = 0; k < 5; k++) pen.disc(trim, x + Math.cos((k / 5) * TAU) * 0.034 * wide, y + Math.sin((k / 5) * TAU) * 0.034, 0.024 * wide, 0.024);
      pen.disc(light(look, second, 0.4), x, y, 0.016 * wide, 0.016);
    }
    if (decor === 'stripes') for (let i = 0; i < 4; i++) {
      const y = tall * (0.14 + i * 0.2);
      pen.stroke(i % 2 ? second : trim, 0.052, (c) => c.ellipse(0, y, 0.5, 0.27, 0, 0, Math.PI));
    }
    if (decor === 'flutes') for (let i = -6; i <= 6; i++) pen.line(i % 2 ? trim : deep(look, body, 0.2), i % 2 ? 0.03 : 0.016, spot(i / 6.6, 0), spot(i / 6.6, 1));
    if (decor === 'dots') for (let j = 0; j < 4; j++) for (let i = -4; i <= 4; i++) {
      const turn = (i + (j % 2) * 0.5) / 4.6;
      pen.disc((i + j) % 3 ? trim : second, ...spot(turn, 0.14 + j * 0.22), 0.034 * Math.max(0.2, Math.cos(turn * 1.5)), 0.034);
    }
    if (decor === 'scales') for (let j = 0; j < 7; j++) for (let i = -5; i <= 5; i++) {
      const [x, y] = spot((i + (j % 2) * 0.5) / 5.6, j * 0.15 - 0.06);
      for (const [r, color] of [[0.075, trim], [0.052, body], [0.03, trim]] as const) pen.disc(color, x, y + 0.05, r * 0.95, r);
    }
    if (decor === 'facets') {
      const edges = [-1.05, -0.6, -0.2, 0.2, 0.6, 1.05];
      edges.slice(0, -1).forEach((a, i) => pen.facet([trim, light(look, body, 0.5), second, light(look, body, 0.5), trim][i], spot(a, 0), spot(edges[i + 1], 0), spot(edges[i + 1], 1.1), spot(a, 1.1)));
    }
    if (decor === 'checks') for (let j = 0; j < 5; j++) for (let i = -5; i <= 5; i++) if ((i + j) % 2 === 0) pen.facet(j % 2 ? second : trim, spot(i / 5.2, j * 0.2), spot((i + 1) / 5.2, j * 0.2), spot((i + 1) / 5.2, (j + 1) * 0.2), spot(i / 5.2, (j + 1) * 0.2));
    if (decor === 'petals') for (const [n, depth, color] of [[5, 0.12, light(look, trim, 0.45)], [4, 0.36, trim]] as const) for (let i = -n; i <= n; i++) {
      const [x, y] = spot((i + (n % 2) * 0.5) / (n + 0.4), depth);
      const [fx, fy] = spot(((i + (n % 2) * 0.5) / (n + 0.4)) * 0.7, 1.1);
      pen.form(color, (c) => {
        c.moveTo(x, y - 0.05);
        c.quadraticCurveTo(x + 0.11, y + 0.06, fx, fy);
        c.quadraticCurveTo(x - 0.11, y + 0.06, x, y - 0.05);
      }, 0.01);
    }
    if (decor === 'mended') {
      const gold = near(look, 45, 0.66);
      for (const line of [[[-0.3, 0.1], [-0.22, 0.28], [-0.32, 0.38], [-0.14, 0.6]], [[-0.22, 0.28], [0.02, 0.36], [0.1, 0.56]], [[0.02, 0.36], [0.2, 0.3], [0.26, 0.1]], [[0.2, 0.3], [0.42, 0.36]]] as Dot[][]) pen.line(gold, 0.022, ...line);
    }
    if (decor === 'zigzag') for (let j = 0; j < 3; j++) pen.line(j === 1 ? second : trim, 0.036, ...Array.from({ length: 17 }, (_, i) => spot((i - 8) / 8, 0.14 + j * 0.24 + (i % 2) * 0.13)));
    // The round form
    const shade = ctx.createLinearGradient(-0.5, 0, 0.5, 0);
    shade.addColorStop(0, withAlpha(look.ink, 0.22));
    shade.addColorStop(0.22, withAlpha(look.ink, 0));
    shade.addColorStop(0.66, withAlpha(look.ink, 0.02));
    shade.addColorStop(1, withAlpha(look.ink, 0.36));
    pen.flat(shade, -0.6, -0.1, 1.2, tall + 0.4);
    pen.curve(withAlpha(look.pale, 0.55), 0.03, [[-0.36, 0.27], [-0.32, tall * 0.72], [-0.24, tall * 0.92]]);
  });
}

/** Tea that did not want to stay: a sheet over the rim that ends in drops */
function slop(pen: Pen, { tea, storm, own }: Sea, { tall }: CupShape) {
  if (storm < 0.3) return;
  const middle = -0.55 + own[5] * 1.1;
  const wide = 0.24 + storm * 0.42;
  const rim = (t: number, more: number): Dot => [Math.sin(middle + t * wide) * (0.5 + more), Math.cos(middle + t * wide) * (0.5 + more) * FLAT];
  const drops = 5;
  const sheet = (c: Ctx) => {
    for (let i = 0; i <= 8; i++) c.lineTo(...rim(1.1 - (i / 8) * 2.2, -0.075));
    for (let i = 0; i < drops; i++) {
      const [a, b] = [-1 + (i / drops) * 2, -1 + ((i + 1) / drops) * 2];
      const long = tall * (0.12 + own[i + 6] ** 1.6 * (0.3 + storm * 0.42)) * (1 - Math.abs((a + b) / 2) * 0.45);
      const [[x1, y1], [x2, y2]] = [rim(a, 0), rim(b, 0)];
      const [x, half] = [(x1 + x2) / 2, Math.abs(x2 - x1) * 0.29];
      const y = (y1 + y2) / 2 + long;
      c.bezierCurveTo(x1 + half * 0.4, y1 + 0.07, x - half * 1.1, y - long * 0.5, x - half, y);
      c.bezierCurveTo(x - half, y + half * 1.7, x + half, y + half * 1.7, x + half, y);
      c.bezierCurveTo(x + half * 1.1, y - long * 0.5, x2 - half * 0.4, y2 + 0.07, x2, y2 + 0.035);
    }
    c.closePath();
  };
  pen.form(tea.mid, sheet);
  pen.curve(tea.light, 0.018, [-0.8, -0.4, 0, 0.4, 0.8].map((t) => rim(t, 0.03)));
  for (let i = 0; i < 6; i++) pen.disc(tea.foam, ...rim(-0.95 + i * 0.38, -0.03 + own[i + 11] * 0.03), 0.016 + own[i + 3] * 0.018, 0.012 + own[i + 3] * 0.012);
}
// ── Small voyages, half a unit wide, on the water at y = 0 ─────────

interface Fleet {
  tea: Tea;
  wood: string;
  sail: string;
  flag: string;
  skin: string;
  coat: string;
  steel: string;
  leaf: string;
  lemon: string;
  biscuit: string;
  lamp: string;
}

/** A sailor smaller than a sugar cube: feet at the origin, one unit tall */
function sailor(pen: Pen, x: number, y: number, size: number, coat: string, skin: string, hat: string, arms: readonly [Dot, Dot]) {
  pen.at(x, y, size, (p) => {
    for (const [hx, hy] of arms) {
      p.limb(coat, [[hx < 0 ? -0.12 : 0.12, -0.56], [hx, hy]], [0.075, 0.065]);
      p.disc(skin, hx * 1.08, hy + (hy < -0.56 ? -0.04 : 0.04), 0.075);
    }
    p.blob(coat, [[-0.16, -0.62], [0.16, -0.62], [0.22, -0.3], [0.2, 0], [-0.2, 0], [-0.22, -0.3]]);
    p.ball(skin, 0, -0.79, 0.17, 0.18);
    p.blob(hat, [[-0.2, -0.84], [-0.13, -1.0], [0.13, -1.0], [0.2, -0.84]]);
  }, 0, false, 0.07);
}

type Voyage = (pen: Pen, fleet: Fleet, own: readonly number[]) => void;

/** Pale, wide and flat below: a dark round one over a peak looks like an explosion */
function boltAndCloud(pen: Pen, { lamp }: Fleet, x: number, y: number) {
  const { look } = pen;
  const cloud = light(look, near(look, 210, 0.7), 0.35);
  pen.poly(lamp, [[x + 0.02, y], [x - 0.07, y + 0.15], [x - 0.005, y + 0.14], [x - 0.05, y + 0.29], [x + 0.09, y + 0.1], [x + 0.03, y + 0.11], [x + 0.08, y]], 0.012);
  for (let i = 0; i < 8; i++) pen.line(withAlpha(look.pale, 0.75), 0.008, [x - 0.26 + i * 0.075, y + 0.07 + (i % 3) * 0.03], [x - 0.285 + i * 0.075, y + 0.15 + (i % 3) * 0.03]);
  pen.form(cloud, (c) => {
    for (const [dx, dy, r] of [[-0.3, -0.005, 0.05], [-0.19, -0.035, 0.08], [-0.05, -0.06, 0.105], [0.1, -0.045, 0.09], [0.22, -0.02, 0.065], [0.31, 0.005, 0.04]]) {
      c.moveTo(x + dx + r, y + dy);
      c.arc(x + dx, y + dy, r, 0, TAU);
    }
    c.roundRect(x - 0.35, y - 0.03, 0.7, 0.075, 0.037);
  });
  pen.arc(deep(look, cloud, 0.22), 0.014, x - 0.05, y - 0.06, 0.07, 3.6, 5.2);
  pen.arc(deep(look, cloud, 0.22), 0.014, x + 0.1, y - 0.045, 0.056, 4.2, 5.9);
}

const VOYAGES: readonly Voyage[] = [
  // A ship climbs a wave
  (pen, fleet) => {
    const { wood, sail, flag, tea, coat, skin } = fleet;
    pen.at(0, -0.02, 1, (p) => {
      p.line(wood, 0.018, [0.02, -0.08], [0.02, -0.5]);
      p.line(wood, 0.016, [-0.12, -0.08], [-0.12, -0.4]);
      p.line(wood, 0.014, [0.17, -0.1], [0.32, -0.2]);
      for (const [x, y, w, h] of [[0.02, -0.46, 0.1, 0.13], [0.02, -0.31, 0.13, 0.15], [-0.12, -0.37, 0.075, 0.11], [-0.12, -0.24, 0.09, 0.11]]) p.form(sail, (c) => {
        c.moveTo(x - w * 0.8, y);
        c.lineTo(x + w * 0.8, y);
        c.quadraticCurveTo(x + w * 1.7, y + h * 0.5, x + w, y + h);
        c.quadraticCurveTo(x + w * 0.4, y + h * 0.8, x - w, y + h);
        c.quadraticCurveTo(x - w * 0.3, y + h * 0.5, x - w * 0.8, y);
      });
      p.blob(flag, [[0.02, -0.5], [0.1, -0.53], [0.17, -0.49], [0.1, -0.47], [0.02, -0.46]]);
      p.form(wood, (c) => {
        c.moveTo(-0.26, -0.19);
        c.lineTo(-0.16, -0.17);
        c.lineTo(-0.14, -0.1);
        c.lineTo(0.12, -0.1);
        c.lineTo(0.26, -0.15);
        c.quadraticCurveTo(0.18, 0.05, 0.02, 0.05);
        c.quadraticCurveTo(-0.2, 0.05, -0.26, -0.19);
      });
      p.line(light(p.look, wood, 0.45), 0.014, [-0.22, -0.07], [0.19, -0.05]);
      for (const x of [-0.12, -0.03, 0.06]) p.disc(p.look.ink, x, -0.018, 0.014);
      sailor(p, -0.2, -0.17, 0.12, coat, skin, flag, [[-0.36, -0.9], [0.36, -0.9]]);
    }, -0.24);
    wash(pen, tea, -0.02, 0.03, 0.26);
  },
  // A lighthouse on a sugar cube
  (pen, { sail, flag, tea, lamp, coat, skin }) => {
    const { look } = pen;
    const sugar = light(look, sail, 0.6);
    pen.poly(sugar, [[-0.2, -0.13], [-0.02, -0.19], [0.2, -0.14], [0.2, 0.03], [0.01, 0.08], [-0.2, 0.02]]);
    pen.facet(deep(look, sugar, 0.12), [0.01, -0.08], [0.2, -0.14], [0.2, 0.03], [0.01, 0.08]);
    for (let i = 0; i < 8; i++) pen.disc(deep(look, sugar, 0.25), -0.16 + (i % 4) * 0.045, -0.07 + Math.floor(i / 4) * 0.06, 0.008);
    const beam = pen.ctx.createLinearGradient(0, 0, 0.6, 0);
    beam.addColorStop(0, withAlpha(lamp, 0.95));
    beam.addColorStop(1, withAlpha(lamp, 0));
    pen.facet(beam, [0.03, -0.52], [0.62, -0.7], [0.62, -0.4], [0.03, -0.47]);
    const back = pen.ctx.createLinearGradient(0, 0, -0.5, 0);
    back.addColorStop(0, withAlpha(lamp, 0.7));
    back.addColorStop(1, withAlpha(lamp, 0));
    pen.facet(back, [-0.03, -0.52], [-0.5, -0.62], [-0.5, -0.44], [-0.03, -0.47]);
    const tower = (c: Ctx) => {
      c.moveTo(-0.085, -0.13);
      c.lineTo(-0.05, -0.44);
      c.lineTo(0.05, -0.44);
      c.lineTo(0.085, -0.13);
      c.closePath();
    };
    pen.form(sail, tower);
    pen.clip(tower, () => {
      for (const y of [-0.4, -0.27, -0.14]) pen.flat(flag, -0.1, y, 0.2, 0.065);
    });
    pen.box(look.ink, -0.075, -0.455, 0.15, 0.024, 0.008, 0);
    pen.box(lamp, -0.035, -0.54, 0.07, 0.085, 0.008);
    pen.poly(flag, [[-0.055, -0.535], [0, -0.6], [0.055, -0.535]]);
    sailor(pen, 0.14, -0.13, 0.13, coat, skin, flag, [[-0.34, -0.36], [0.4, -0.94]]);
    wash(pen, tea, 0, 0.06, 0.25);
  },
  // A whale lifts the spoon
  (pen, { steel, tea }) => {
    const { look } = pen;
    const hide = distinct(tea.mid, [near(look, 215, 0.36), near(look, 215, 0.62), look.ink], 70);
    pen.blob(hide, [[-0.3, 0.05], [-0.27, -0.13], [-0.1, -0.24], [0.1, -0.2], [0.2, -0.04], [0.22, 0.05]]);
    pen.blob(light(look, hide, 0.6), [[-0.29, 0.04], [-0.27, -0.05], [-0.14, -0.03], [0.0, 0.05]], 0.01);
    pen.disc(look.pale, -0.13, -0.1, 0.02);
    pen.disc(look.ink, -0.13, -0.1, 0.012);
    pen.curve(look.ink, 0.01, [[-0.27, -0.055], [-0.17, -0.06], [-0.09, -0.02]]);
    pen.blob(hide, [[0.27, 0.05], [0.28, -0.1], [0.2, -0.22], [0.31, -0.2], [0.36, -0.26], [0.42, -0.16], [0.35, -0.1], [0.34, 0.05]]);
    for (const s of [-1, 1]) pen.curve(tea.foam, 0.022, [[-0.02, -0.23], [-0.02 + s * 0.02, -0.34], [-0.02 + s * 0.09, -0.36], [-0.02 + s * 0.12, -0.3]]);
    // The spoon wobbles on its nose
    pen.limb(steel, [[-0.42, -0.16], [-0.18, -0.27], [0.24, -0.52]], [0.016, 0.014, 0.022]);
    pen.ball(steel, 0.31, -0.565, 0.1, 0.062, -0.55);
    pen.disc(light(look, steel, 0.6), 0.3, -0.575, 0.06, 0.03, -0.55);
    wash(pen, tea, -0.02, 0.06, 0.32);
  },
  // Long arms look for biscuits
  (pen, { tea, biscuit, flag }) => {
    const { look } = pen;
    const hide = distinct(tea.mid, [flag, ...look.brights, look.ink], 100);
    const inner = light(look, hide, 0.55);
    const arm = (points: Dot[], widths: number[], side: number) => {
      pen.limb(hide, points, widths);
      const spots = sampleLimb(points, widths, 5);
      spots.forEach(([x, y, w], i) => {
        if (i % 2 === 0 && w > 0.012) pen.disc(inner, x + side * w * 0.5, y, w * 0.34);
      });
    };
    arm([[-0.27, 0.05], [-0.3, -0.16], [-0.18, -0.32], [-0.29, -0.42], [-0.36, -0.34]], [0.06, 0.05, 0.036, 0.024, 0.012], 1);
    pen.ball(biscuit, 0.16, -0.47, 0.13, 0.12);
    for (const [x, y] of [[0.1, -0.5], [0.2, -0.53], [0.18, -0.42], [0.11, -0.42]]) pen.disc(deep(look, biscuit, 0.6), x, y, 0.018);
    arm([[0.12, 0.06], [0.04, -0.18], [0.0, -0.4], [0.14, -0.36], [0.24, -0.45]], [0.066, 0.056, 0.042, 0.03, 0.014], -1);
    arm([[0.3, 0.05], [0.38, -0.12], [0.3, -0.24], [0.38, -0.32]], [0.05, 0.04, 0.026, 0.012], -1);
    pen.blob(hide, [[-0.15, 0.06], [-0.14, -0.08], [-0.05, -0.14], [0.03, -0.08], [0.05, 0.06]]);
    for (const x of [-0.095, -0.015]) {
      pen.disc(look.pale, x, -0.05, 0.028);
      pen.disc(look.ink, x + 0.006, -0.055, 0.015);
    }
    wash(pen, tea, 0, 0.06, 0.34);
  },
  // Two people row a slice of lemon
  (pen, { lemon, tea, coat, skin, flag, wood, sail }) => {
    const { look } = pen;
    pen.ball(deep(look, lemon, 0.25), 0, 0.0, 0.27, 0.13);
    pen.ball(lemon, 0, -0.03, 0.27, 0.125);
    pen.disc(light(look, lemon, 0.75), 0, -0.03, 0.235, 0.105);
    for (let i = 0; i < 8; i++) {
      const [a, b] = [(i / 8) * TAU + 0.07, ((i + 1) / 8) * TAU - 0.07];
      pen.facet(light(look, lemon, 0.2), [Math.cos((a + b) / 2) * 0.03, -0.03 + Math.sin((a + b) / 2) * 0.014], [Math.cos(a) * 0.21, -0.03 + Math.sin(a) * 0.092], [Math.cos(b) * 0.21, -0.03 + Math.sin(b) * 0.092]);
    }
    sailor(pen, -0.09, -0.02, 0.21, coat, skin, flag, [[0.3, -0.42], [0.36, -0.36]]);
    sailor(pen, 0.1, -0.02, 0.21, distinct(coat, [flag, sail, look.ink], 80), skin, coat, [[0.3, -0.42], [0.36, -0.36]]);
    for (const x of [-0.02, 0.17]) {
      pen.line(wood, 0.018, [x, -0.1], [x + 0.14, 0.09]);
      pen.ball(wood, x + 0.16, 0.11, 0.045, 0.024, 0.9);
    }
    wash(pen, tea, 0, 0.09, 0.27);
  },
  // A steamer under a cloud of its own
  (pen, fleet) => {
    const { flag, sail, tea, steel } = fleet;
    const { look } = pen;
    pen.at(0, 0, 1, (p) => {
      for (const [x, y, r] of [[-0.06, -0.33, 0.03], [-0.13, -0.38, 0.042], [-0.23, -0.4, 0.055]]) p.disc(withAlpha(look.pale, 0.85), x, y, r);
      p.box(flag, -0.05, -0.3, 0.06, 0.13, 0.006);
      p.box(look.ink, -0.055, -0.3, 0.07, 0.03, 0.004, 0);
      p.box(sail, -0.13, -0.18, 0.25, 0.09, 0.012);
      for (const x of [-0.08, 0, 0.08]) p.disc(steel, x, -0.135, 0.019);
      p.form(flag, (c) => {
        c.moveTo(-0.24, -0.1);
        c.lineTo(0.25, -0.12);
        c.quadraticCurveTo(0.2, 0.05, 0.1, 0.06);
        c.lineTo(-0.16, 0.06);
        c.quadraticCurveTo(-0.22, 0.02, -0.24, -0.1);
      });
      p.line(look.pale, 0.02, [-0.215, -0.03], [0.21, -0.045]);
    }, 0.2);
    boltAndCloud(pen, fleet, 0.14, -0.52);
    wash(pen, tea, 0.02, 0.07, 0.27);
  },
  // Something old and long lives in the milk tea
  (pen, { leaf, tea, flag }) => {
    const { look } = pen;
    const hide = distinct(tea.mid, [leaf, near(look, 150, 0.7), look.pale], 80);
    for (const [x, h, w] of [[0.32, 0.08, 0.055], [0.17, 0.14, 0.07], [0.0, 0.2, 0.085]]) {
      pen.form(hide, (c) => {
        c.moveTo(x - w * 1.25, 0.05);
        c.bezierCurveTo(x - w * 1.1, -h * 1.5, x + w * 1.1, -h * 1.5, x + w * 1.25, 0.05);
        c.lineTo(x + w * 0.35, 0.05);
        c.quadraticCurveTo(x, -h * 0.35, x - w * 0.35, 0.05);
        c.closePath();
      });
      pen.poly(flag, [[x - 0.03, -h * 1.05], [x, -h * 1.05 - 0.055], [x + 0.03, -h * 1.05]]);
    }
    pen.limb(hide, [[-0.18, 0.06], [-0.16, -0.18], [-0.24, -0.36], [-0.25, -0.44]], [0.07, 0.056, 0.046, 0.05]);
    pen.limb(hide, [[-0.25, -0.46], [-0.36, -0.44], [-0.42, -0.42]], [0.062, 0.046, 0.04]);
    pen.disc(look.ink, -0.27, -0.48, 0.014);
    pen.curve(look.ink, 0.009, [[-0.44, -0.4], [-0.38, -0.395], [-0.33, -0.42]]);
    for (const x of [-0.24, -0.2]) {
      pen.line(hide, 0.016, [x, -0.5], [x + 0.015, -0.57]);
      pen.disc(flag, x + 0.017, -0.575, 0.017);
    }
    for (const y of [-0.36, -0.24, -0.12]) pen.poly(flag, [[-0.2 + (y + 0.36) * 0.3, y - 0.04], [-0.12 + (y + 0.36) * 0.3, y - 0.02], [-0.17 + (y + 0.36) * 0.3, y + 0.025]], 0.012);
    wash(pen, tea, 0.06, 0.06, 0.35);
  },
  // Surfing on a biscuit
  (pen, { biscuit, tea, coat, skin, flag }) => {
    const { look } = pen;
    pen.at(0, -0.04, 1, (p) => {
      p.box(deep(look, biscuit, 0.25), -0.26, -0.025, 0.52, 0.06, 0.03);
      p.box(biscuit, -0.26, -0.05, 0.52, 0.06, 0.03);
      for (let i = 0; i < 7; i++) p.disc(deep(look, biscuit, 0.5), -0.2 + i * 0.066, -0.022, 0.009);
      const pants = distinct(coat, [flag, look.ink, look.pale], 80);
      for (const [x0, x1, x2] of [[-0.02, -0.11, -0.1], [0.02, 0.09, 0.13]]) p.limb(pants, [[x0, -0.19], [x1, -0.13], [x2, -0.055]], [0.033, 0.029, 0.022]);
      p.limb(coat, [[0.0, -0.19], [0.03, -0.32]], [0.045, 0.05]);
      for (const [x, y] of [[-0.18, -0.36], [0.22, -0.3]]) {
        p.limb(coat, [[0.02, -0.32], [mix(0.02, x, 0.55), -0.34], [x, y]], [0.026, 0.022, 0.018]);
        p.disc(skin, x * 1.08, y, 0.02);
      }
      p.ball(skin, 0.045, -0.415, 0.05, 0.053);
      p.blob(flag, [[-0.005, -0.42], [0.01, -0.475], [0.05, -0.485], [0.09, -0.46], [0.095, -0.43], [0.04, -0.445]]);
    }, -0.28);
    wash(pen, tea, -0.12, 0.07, 0.2);
  },
  // A raft of cinnamon, and somebody who waves
  (pen, { tea, coat, skin, leaf, flag, sail, wood }) => {
    const { look } = pen;
    const bark = toned(look, wood, 0.42);
    for (let i = 0; i < 4; i++) {
      const y = -0.05 + i * 0.03;
      pen.box(bark, -0.26 + i * 0.015, y, 0.5, 0.042, 0.02);
      pen.arc(light(look, bark, 0.5), 0.009, 0.225 + i * 0.015, y + 0.021, 0.011, 0, 5);
    }
    for (const x of [-0.16, 0.13]) pen.line(sail, 0.018, [x, -0.05], [x + 0.03, 0.08]);
    pen.limb(leaf, [[-0.13, -0.04], [-0.15, -0.2], [-0.12, -0.34]], [0.013, 0.011, 0.009]);
    for (const [turn, y] of [[-2.7, -0.33], [-0.4, -0.33], [-1.5, -0.35], [-2.8, -0.2], [-0.3, -0.2]]) {
      const [x, long] = [-0.13, y < -0.3 ? 0.13 : 0.1];
      pen.ball(leaf, x + Math.cos(turn) * long * 0.55, y + Math.sin(turn) * long * 0.55, long * 0.55, long * 0.26, turn);
    }
    sailor(pen, 0.05, -0.02, 0.25, coat, skin, flag, [[-0.4, -0.95], [0.44, -0.9]]);
    pen.poly(sail, [[0.17, -0.3], [0.29, -0.34], [0.3, -0.25], [0.18, -0.21]]);
    wash(pen, tea, 0, 0.09, 0.28);
  },
  // Nothing worries a duck
  (pen, { lemon, tea, flag, coat }) => {
    const { look } = pen;
    pen.line(look.ink, 0.013, [-0.09, -0.02], [-0.05, -0.52]);
    pen.form(flag, (c) => {
      c.moveTo(-0.3, -0.38);
      c.bezierCurveTo(-0.26, -0.64, 0.16, -0.66, 0.2, -0.4);
      c.quadraticCurveTo(0.12, -0.45, 0.04, -0.4);
      c.quadraticCurveTo(-0.05, -0.45, -0.13, -0.4);
      c.quadraticCurveTo(-0.22, -0.44, -0.3, -0.38);
    });
    pen.blob(lemon, [[-0.31, -0.18], [-0.2, -0.13], [-0.06, -0.15], [0.1, -0.18], [0.23, -0.08], [0.2, 0.05], [0.02, 0.1], [-0.18, 0.08], [-0.28, -0.02]]);
    pen.ball(lemon, 0.13, -0.23, 0.115, 0.11);
    pen.blob(lemon, [[0.05, -0.19], [0.22, -0.18], [0.21, -0.06], [0.04, -0.06]], 0);
    pen.blob(deep(look, lemon, 0.16), [[-0.18, -0.07], [0.0, -0.08], [0.05, -0.01], [-0.05, 0.045], [-0.15, 0.01]], 0.01);
    pen.blob(distinct(lemon, [coat, flag, look.ink], 80), [[0.21, -0.26], [0.31, -0.25], [0.33, -0.21], [0.22, -0.18]]);
    pen.disc(look.ink, 0.155, -0.26, 0.018);
    pen.disc(look.pale, 0.161, -0.266, 0.006);
    wash(pen, tea, 0, 0.1, 0.25);
  },
  // An umbrella makes a fair boat
  (pen, { flag, wood, coat, skin, tea, lemon, steel }) => {
    const { look } = pen;
    pen.line(wood, 0.02, [0.02, 0], [-0.02, -0.46]);
    pen.arc(wood, 0.02, 0.012, -0.46, 0.033, Math.PI, TAU);
    const other = light(look, flag, 0.6);
    for (let i = 0; i < 4; i++) {
      const [a, b] = [-0.28 + i * 0.14, -0.14 + i * 0.14];
      pen.form(i % 2 ? other : flag, (c) => {
        c.moveTo(a, -0.13);
        c.quadraticCurveTo((a + b) / 2, -0.1, b, -0.13);
        c.quadraticCurveTo(b * 0.75, 0.05, 0, 0.09);
        c.quadraticCurveTo(a * 0.75, 0.05, a, -0.13);
      }, 0.01);
    }
    sailor(pen, 0.12, -0.09, 0.22, coat, skin, lemon, [[0.4, -0.7], [0.44, -0.56]]);
    pen.curve(wood, 0.013, [[0.2, -0.23], [0.32, -0.42], [0.43, -0.45]]);
    pen.line(look.pale, 0.007, [0.43, -0.45], [0.43, -0.14]);
    pen.blob(steel, [[0.38, -0.12], [0.43, -0.15], [0.47, -0.11], [0.51, -0.14], [0.51, -0.07], [0.47, -0.1], [0.43, -0.07]], 0.01);
    wash(pen, tea, 0, 0.08, 0.24);
  },
  // A milk fall, and a barrel at the edge of it
  (pen, { wood, coat, skin, tea, sail, flag }) => {
    const { look } = pen;
    const milk = light(look, sail, 0.6);
    pen.form(milk, (c) => {
      c.moveTo(-0.16, -0.56);
      c.bezierCurveTo(-0.05, -0.5, -0.06, -0.2, -0.13, 0.05);
      c.lineTo(0.06, 0.05);
      c.bezierCurveTo(0.03, -0.24, 0.05, -0.6, -0.12, -0.64);
      c.closePath();
    }, 0.012);
    for (const x of [-0.05, 0.0]) pen.curve(deep(look, milk, 0.16), 0.01, [[x - 0.05, -0.5], [x, -0.3], [x - 0.01, -0.02]]);
    pen.at(-0.29, -0.66, 1, (p) => {
      p.form(flag, (c) => {
        c.moveTo(-0.12, -0.1);
        c.lineTo(0.1, -0.12);
        c.lineTo(0.18, -0.14);
        c.lineTo(0.13, -0.02);
        c.quadraticCurveTo(0.17, 0.08, 0.1, 0.16);
        c.lineTo(-0.1, 0.16);
        c.quadraticCurveTo(-0.17, 0.06, -0.12, -0.1);
      });
      p.arc(flag, 0.028, -0.13, 0.02, 0.07, 1.4, 5.0);
      p.line(look.pale, 0.02, [-0.13, 0.03], [0.13, 0.03]);
    }, 0.85);
    pen.at(0.17, -0.06, 1, (p) => {
      sailor(p, 0, -0.06, 0.2, coat, skin, flag, [[-0.42, -0.9], [0.42, -0.9]]);
      p.blob(wood, [[-0.1, -0.12], [0.1, -0.12], [0.125, 0], [0.1, 0.13], [-0.1, 0.13], [-0.125, 0]]);
      for (const y of [-0.07, 0.07]) p.line(look.ink, 0.017, [-0.112, y], [0.112, y]);
    }, 0.3);
    wash(pen, tea, 0.02, 0.07, 0.3);
  },
];

// ── The calm table ─────────

/** Lace under the saucer */
function doily(pen: Pen, x: number, y: number, r: number, color: string, hole: string) {
  pen.ctx.save();
  pen.ctx.translate(x, y);
  pen.ctx.scale(1, FLAT);
  const lace = new Pen(pen.ctx, pen.look, pen.pixel, 0);
  for (let i = 0; i < 26; i++) lace.disc(color, Math.cos((i / 26) * TAU) * r, Math.sin((i / 26) * TAU) * r, r * 0.125);
  lace.disc(color, 0, 0, r);
  for (let i = 0; i < 26; i++) {
    const [c, s] = [Math.cos((i / 26) * TAU), Math.sin((i / 26) * TAU)];
    lace.disc(hole, c * r * 1.02, s * r * 1.02, r * 0.045);
    lace.disc(hole, Math.cos(((i + 0.5) / 26) * TAU) * r * 0.9, Math.sin(((i + 0.5) / 26) * TAU) * r * 0.9, r * 0.036);
  }
  pen.ctx.restore();
}

type Treat = (pen: Pen, fleet: Fleet, own: readonly number[]) => void;

/** Things that do not mind the weather, half a unit wide */
const TREATS: readonly Treat[] = [
  // Biscuits on a plate
  (pen, { biscuit, sail, flag }) => {
    const { look } = pen;
    pen.ball(sail, 0, 0.02, 0.3, 0.17);
    pen.stroke(flag, 0.014, (c) => c.ellipse(0, 0.02, 0.265, 0.147, 0, 0, TAU));
    const heart = (c: Ctx, x: number, y: number, r: number) => {
      c.moveTo(x, y + r * 0.62);
      c.bezierCurveTo(x - r * 1.5, y - r * 0.2, x - r * 0.7, y - r * 0.95, x, y - r * 0.35);
      c.bezierCurveTo(x + r * 0.7, y - r * 0.95, x + r * 1.5, y - r * 0.2, x, y + r * 0.62);
    };
    for (const [x, y] of [[-0.12, -0.01], [0.13, 0.0]]) {
      pen.ball(biscuit, x, y, 0.11, 0.075);
      for (let i = 0; i < 6; i++) pen.disc(deep(look, biscuit, 0.6), x + Math.cos(i * 1.9) * 0.06, y + Math.sin(i * 2.6) * 0.04, 0.014, 0.011);
    }
    pen.form(biscuit, (c) => heart(c, 0.0, 0.06, 0.11));
    pen.form(flag, (c) => heart(c, 0.0, 0.055, 0.055), 0.008);
  },
  // Sugar
  (pen, { sail, flag, steel }) => {
    const { look } = pen;
    const cube = (x: number, y: number, s: number) => {
      const sugar = light(look, sail, 0.7);
      pen.poly(sugar, [[x - s, y - s * 0.7], [x, y - s * 1.15], [x + s, y - s * 0.7], [x + s, y + s * 0.4], [x, y + s * 0.9], [x - s, y + s * 0.4]]);
      pen.facet(deep(look, sugar, 0.16), [x, y - s * 0.22], [x + s, y - s * 0.7], [x + s, y + s * 0.4], [x, y + s * 0.9]);
      pen.facet(deep(look, sugar, 0.06), [x - s, y - s * 0.7], [x, y - s * 0.22], [x, y + s * 0.9], [x - s, y + s * 0.4]);
    };
    cube(-0.13, 0.02, 0.075);
    cube(0.04, 0.04, 0.075);
    cube(-0.045, -0.07, 0.075);
    cube(0.22, -0.02, 0.06);
    pen.limb(steel, [[-0.3, 0.14], [-0.02, 0.17], [0.28, 0.13]], [0.02, 0.011, 0.016]);
    pen.ball(steel, 0.31, 0.12, 0.055, 0.034, -0.1);
    pen.disc(flag, -0.3, 0.14, 0.012);
  },
  // Round sweets
  (pen, { flag, leaf, lemon }) => {
    const { look } = pen;
    for (const [x, y, color] of [[-0.14, 0.02, flag], [0.14, 0.03, leaf], [0.0, -0.09, lemon]] as const) {
      const shell = light(look, color, 0.3);
      pen.ball(shell, x, y + 0.045, 0.12, 0.065);
      pen.box(look.pale, x - 0.112, y + 0.0, 0.224, 0.04, 0.02);
      pen.form(shell, (c) => {
        c.moveTo(x - 0.12, y + 0.012);
        c.bezierCurveTo(x - 0.12, y - 0.1, x + 0.12, y - 0.1, x + 0.12, y + 0.012);
        c.quadraticCurveTo(x, y + 0.05, x - 0.12, y + 0.012);
      });
      pen.curve(light(look, shell, 0.6), 0.014, [[x - 0.07, y - 0.03], [x - 0.03, y - 0.052], [x + 0.02, y - 0.058]]);
    }
  },
  // A cat that sleeps through everything
  (pen, { flag, coat }) => {
    const { look } = pen;
    const fur = distinct(flag, [near(look, 30, 0.58), look.pale, look.ink], 60);
    const stripe = deep(look, fur, 0.42);
    pen.blob(fur, [[-0.3, 0.06], [-0.27, -0.08], [-0.1, -0.17], [0.13, -0.16], [0.28, -0.05], [0.3, 0.07], [0.12, 0.15], [-0.15, 0.15]]);
    for (const x of [-0.02, 0.08, 0.18]) pen.curve(stripe, 0.02, [[x, -0.15], [x + 0.04, -0.08], [x + 0.03, -0.02]]);
    pen.limb(fur, [[0.27, 0.06], [0.16, 0.16], [-0.1, 0.17]], [0.036, 0.036, 0.03]);
    pen.disc(stripe, -0.12, 0.17, 0.026);
    for (const s of [-1, 1]) pen.poly(fur, [[-0.19 + s * 0.11, -0.0], [-0.19 + s * 0.105, -0.12], [-0.19 + s * 0.03, -0.06]]);
    pen.ball(fur, -0.19, 0.025, 0.12, 0.095);
    for (const s of [-1, 1]) pen.arc(look.ink, 0.01, -0.19 + s * 0.045, 0.015, 0.02, 0.2, Math.PI - 0.2);
    pen.disc(coat, -0.19, 0.045, 0.013, 0.009);
  },
  // A folded napkin with a spoon
  (pen, { flag, steel, sail }) => {
    const { look } = pen;
    pen.poly(sail, [[-0.26, 0.02], [0.0, -0.13], [0.26, 0.0], [0.0, 0.16]]);
    pen.facet(deep(look, sail, 0.1), [0.0, 0.16], [0.26, 0.0], [0.0, 0.04]);
    pen.line(flag, 0.014, [-0.21, 0.02], [0.0, -0.1], [0.21, 0.0]);
    pen.limb(steel, [[0.16, 0.08], [-0.02, 0.0], [-0.12, -0.05]], [0.018, 0.012, 0.012]);
    pen.ball(steel, -0.17, -0.075, 0.07, 0.042, 0.45);
    pen.disc(light(look, steel, 0.6), -0.175, -0.08, 0.04, 0.02, 0.45);
  },
  // A small vase
  (pen, { flag, leaf, steel, lemon }, own) => {
    const { look } = pen;
    pen.disc(withAlpha(look.ink, 0.18), 0.02, 0.12, 0.13, 0.05);
    for (const [x, y] of [[-0.12, -0.24], [0.02, -0.33], [0.13, -0.22]]) {
      pen.curve(leaf, 0.016, [[0.0, 0.0], [x * 0.5, y * 0.5], [x, y]]);
      for (let k = 0; k < 6; k++) pen.disc(own[0] < 0.5 ? flag : lemon, x + Math.cos((k / 6) * TAU) * 0.045, y + Math.sin((k / 6) * TAU) * 0.042, 0.032);
      pen.disc(look.pale, x, y, 0.024);
    }
    pen.blob(steel, [[-0.045, -0.07], [0.045, -0.07], [0.05, -0.02], [0.11, 0.06], [0.07, 0.14], [-0.07, 0.14], [-0.11, 0.06], [-0.05, -0.02]]);
    pen.curve(light(look, steel, 0.7), 0.016, [[-0.06, 0.03], [-0.07, 0.07], [-0.05, 0.11]]);
  },
];
const ACROSS = 1.76;
const DOWN = 1.24;

// scheme-mode: semantic — bg for the tablecloth, foregrounds for the china and the tea
export const teacupSeaStorms: PatternGenerator = {
  name: 'teacup-sea-storms',
  displayName: 'Teacup Sea Storms',
  description:
    'A storm in every teacup: marbled tea whirls round a dark eye, waves with claws of foam slop over painted china, and a tiny ship, a lighthouse on a sugar cube or a spoon-lifting whale rides it out, while lace, biscuits and a sleeping cat stay calm on the table.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cupSize = getParam(options, paramDefs, 'cupSize');
    const storm = getParam(options, paramDefs, 'storm');
    const voyages = getParam(options, paramDefs, 'voyages');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.425, 128);
    const scene = rolls(forkRand(rand), 8);
    const placeAt = forkPlaces(rand);

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, brights } = look;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(scene[0] - 0.5) * ACROSS, (scene[1] - 0.5) * 0.3];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);

    // A woven cloth, as calm as it gets
    const cloth = night ? lerpColor(bg, pale, 0.08) : bg;
    const thread = lerpColor(cloth, night ? pale : ink, 0.07);
    const lace = night ? lerpColor(bg, pale, 0.3) : lerpColor(pale, bg, lightness(pale) > lightness(bg) * 1.15 ? 0 : 0.5);
    const laceOnCloth = contrastRatio(lace, cloth) > 1.12 ? lace : lerpColor(cloth, brights[0], 0.18);
    pen.flat(cloth, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    for (let i = Math.floor((-halfX - offX) / 0.27); i * 0.27 + offX < halfX; i++) pen.flat(thread, i * 0.27 + offX, -halfY - 1, i % 2 ? 0.05 : 0.11, halfY * 2 + 2);
    for (let i = Math.floor((-halfY - offY) / 0.155); i * 0.155 + offY < halfY; i++) pen.flat(withAlpha(thread, 0.75), -halfX - 1, i * 0.155 + offY, halfX * 2 + 2, i % 2 ? 0.028 : 0.06);

    const wood = near(look, 28, 0.34);
    const steel = lerpColor(near(look, 210, 0.7), pale, 0.4);
    const cream = lerpColor(near(look, 45, 0.9), pale, 0.6);
    const stride = pick([1, 3, 7], scene[2]);
    const voyageStride = pick([5, 7], scene[3]);

    for (let row = Math.floor((-halfY - offY) / DOWN) - 1; row <= Math.ceil((halfY - offY) / DOWN) + 1; row++) {
      const y = offY + row * DOWN;
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / ACROSS) - 1, Math.ceil((halfX - shift) / ACROSS) + 1];
      const cells = Array.from({ length: to - from + 1 }, (_, i) => {
        const col = from + i;
        const place = placeAt(row, col);
        return { col, x: shift + (col + 0.5) * ACROSS, own: rolls(place, 30) };
      });
      const fleetOf = (tea: Tea, own: readonly number[]): Fleet => {
        const flag = distinct(tea.mid, [pick(brights, own[20]), ...brights, pale], 90);
        const skin = distinct(tea.mid, [pick(look.skins, own[21]), ...look.skins], 45);
        return {
          tea,
          wood: distinct(tea.mid, [wood, near(look, 28, 0.6)], 60),
          sail: cream,
          flag,
          skin,
          coat: distinct(skin, [...brights.filter((color) => distinct(tea.mid, [color, tea.mid], 60) === color && color !== flag), ink, pale], 90),
          steel,
          leaf: near(look, 130, 0.45),
          lemon: near(look, 50, 0.76),
          biscuit: near(look, 34, 0.62),
          lamp: near(look, 52, 0.84),
        };
      };

      // ── Lace first, then what stands between the cups
      const sizeOf = (col: number) => cupSize * [1, 0.86, 1.08][wrap(col + row * 2, 3)];
      for (const { col, x } of cells) doily(pen, x, y + 0.29, 0.86 * sizeOf(col), laceOnCloth, cloth);
      for (const { col, x, own } of cells) {
        const treat = wrap(col + row * 2 + Math.floor(scene[4] * TREATS.length), TREATS.length);
        const calm: Tea = { dark: ink, mid: cloth, light: pale, foam: pale };
        pen.at(x + ACROSS / 2, y - 0.2, 0.92, (p) => TREATS[treat](p, fleetOf(calm, own), own), 0, own[19] < 0.5);
      }

      for (const { col, x, own } of cells) {
        const number = col * stride + row * 4;
        const shape = CUPS[wrap(number + Math.floor(scene[5] * CUPS.length), CUPS.length)];
        const brews = [near(look, 26, 0.44), near(look, 350, 0.42), near(look, 130, 0.44), near(look, 215, 0.4), near(look, 40, 0.56)];
        const brew = brews[wrap(col * 2 + row + Math.floor(scene[6] * 5), brews.length)];
        const tea: Tea = { dark: deep(look, brew, 0.42), mid: brew, light: light(look, brew, 0.4), foam: lerpColor(cream, brew, 0.06) };
        const size = sizeOf(col);
        const spin = own[10] < 0.5 ? 1 : -1;
        const sea: Sea = { tea, storm, spin, own };
        const shades = brights.filter((color) => distinct(brew, [color, brew], 70) === color);
        const trim = pick(shades.length > 0 ? shades : brights, own[11]);
        const plain = own[12] < 0.62 ? cream : light(look, pick(brights, own[13]), 0.72);
        const body = distinct(brew, [plain, cream, pale, ink], 60);
        const china: China = { body, trim: distinct(body, [trim, ...brights, ink], 80), second: distinct(body, [pick(brights, own[14]), ...brights, ink], 80), inside: deep(look, body, 0.14) };
        const top = y + 0.29 - shape.tall * size;
        pen.at(x, top, size, (p) => {
          saucer(p, shape, china);
          handles(p, shape, china);
          drawCupBody(p, shape, china);
          p.form(china.body, (c) => rimPath(c, shape, 0));
          p.stroke(china.trim, 0.018, (c) => rimPath(c, shape, -0.012));
          const inner = (c: Ctx) => rimPath(c, shape, -0.036);
          p.form(china.inside, inner, 0.008);
          p.clip(inner, () => {
            ctx.save();
            ctx.translate(0, 0.012);
            ctx.scale(0.47, 0.47 * FLAT);
            drawWhirl(new Pen(ctx, look, p.pixel * 0.47, 0), sea);
            ctx.restore();
            p.stroke(withAlpha(ink, 0.3), 0.05, (c) => c.ellipse(0, -0.012, 0.47, 0.47 * FLAT, 0, Math.PI, TAU));
          });
          // Waves behind the voyage, the voyage, waves in front of it
          const high = 0.12 + storm * 0.2;
          const swell = (wx: number, wy: number, tall: number, phase: number, left: boolean) => p.at(wx, wy, tall, (q) => crest(q, sea, phase), 0, left, 0.03);
          p.clip((c) => {
            c.rect(-0.425, -2, 0.85, 1.92);
            rimPath(c, shape, -0.036);
          }, () => {
            swell(-0.17 + own[15] * 0.06, -0.08, high * (0.9 + own[16] * 0.35), 1, false);
            if (storm > 0.35) swell(0.22 - own[17] * 0.06, -0.06, high * (0.66 + own[18] * 0.3), 4, true);
          });
          const travels = own[23] < voyages;
          if (travels) p.at(0, 0.055, 0.86, (q) => VOYAGES[wrap(col * voyageStride + row * 3 + Math.floor(scene[7] * VOYAGES.length), VOYAGES.length)](q, fleetOf(tea, own), own), 0, own[24] < 0.5);
          p.clip((c) => {
            c.rect(-0.44, -2, 0.88, 2);
            rimPath(c, shape, -0.036);
          }, () => {
            swell(-0.3 + own[25] * 0.05, 0.12, high * 0.52, 2, false);
            swell(0.28 - own[26] * 0.05, 0.13, high * 0.6, 6, true);
          });
          slop(p, sea, shape);
          // Drops in the air
          for (let i = 0; i < Math.round(storm * 11); i++) {
            const a = -Math.PI * (0.06 + own[i % 30] * 0.88);
            const r = 0.44 + own[(i * 7 + 3) % 30] * 0.22;
            p.ball(i % 3 ? tea.light : tea.foam, Math.cos(a) * r, Math.sin(a) * r * 0.86, 0.01 + own[(i + 9) % 30] * 0.012, 0.014 + own[(i + 9) % 30] * 0.014, 0, 0.006);
          }
        }, 0, own[27] < 0.5);
      }
    }
    ctx.restore();
  },
};
