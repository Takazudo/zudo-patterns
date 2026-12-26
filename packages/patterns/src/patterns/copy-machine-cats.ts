import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sheetSize', label: 'Sheet Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'contrast', label: 'Contrast (faded to harsh)', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'cats', label: 'Cats (a few to all of them)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.8 }),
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

// ── The copier: one ink on coloured paper, greys only as coarse grain ─────────

type Trace = (ctx: Ctx) => void;
type Tone = (x: number, y: number) => number;

/** Half a sheet */
const [SW, SH] = [0.5, 0.68];

class Copy {
  constructor(
    readonly ctx: Ctx,
    readonly paper: string,
    readonly ink: string,
    /** Pixels per unit */
    readonly pixel: number,
    readonly contrast: number,
    /** Sheets that are darker or paler than the others */
    readonly shift: number,
    readonly seed: number,
    /** Size of a speck in pixels */
    readonly grain: number,
  ) {}
  at(x: number, y: number, size: number, draw: (copy: Copy) => void, turn = 0, wide = 1) {
    const { ctx, paper, ink, pixel, contrast, shift, seed, grain } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(size * wide, size);
    draw(new Copy(ctx, paper, ink, pixel * size, contrast, shift, seed + x * 7.3 + y * 3.1, grain));
    ctx.restore();
  }
  solid(trace: Trace, color = this.ink) {
    const { ctx } = this;
    ctx.beginPath();
    trace(ctx);
    ctx.fillStyle = color;
    ctx.fill();
  }
  spot(x: number, y: number, rx: number, ry = rx, color = this.ink, turn = 0) {
    this.solid((c) => c.ellipse(x, y, rx, ry, turn, 0, TAU), color);
  }
  stroke(width: number, trace: Trace, color = this.ink) {
    const { ctx } = this;
    ctx.beginPath();
    trace(ctx);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
  curve(width: number, points: readonly Dot[], color = this.ink) {
    this.stroke(width, (c) => traceSmooth(c, points, false), color);
  }
  /** A shape on clean paper with grain: `tone` is 0 for paper and 1 for ink */
  shape(trace: Trace, [x0, y0, x1, y1]: readonly [number, number, number, number], tone: Tone, rim = 0.012) {
    const { ctx, contrast, shift, pixel, seed } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim) {
      ctx.strokeStyle = this.ink;
      ctx.lineWidth = Math.max(rim * 2, 1.4 / pixel);
      ctx.lineJoin = 'round';
      ctx.stroke();
    }
    ctx.fillStyle = this.paper;
    ctx.fill();
    ctx.save();
    ctx.clip();
    // Neighbours in a row become one stroke, which is many times faster than single specks
    const cell = this.grain / pixel;
    ctx.beginPath();
    for (let row = 0; y0 + row * cell < y1; row++) {
      let from: number | null = null;
      const y = y0 + (row + 0.5) * cell;
      for (let col = 0; ; col++) {
        const noise = Math.abs(Math.sin(row * 127.1 + col * 311.7 + seed * 17.3) * 43758.5453) % 1;
        const x = x0 + (col + ((noise * 31) % 1) * 0.5) * cell;
        const on = x < x1 && noise < (tone(x, y) - 0.5) * (0.8 + contrast * 1.7) + 0.5 + shift;
        if (on) from ??= x;
        else if (from !== null) {
          ctx.moveTo(from, y);
          ctx.lineTo(x, y);
          from = null;
        }
        if (x >= x1) break;
      }
    }
    ctx.strokeStyle = this.ink;
    ctx.lineWidth = cell * 1.02;
    ctx.lineCap = 'butt';
    ctx.stroke();
    ctx.restore();
  }
  /** Something round, pale where it touches the glass */
  round(x: number, y: number, rx: number, ry: number, base: number, turn = 0, rim?: number) {
    const reach = Math.max(rx, ry);
    this.shape((c) => c.ellipse(x, y, rx, ry, turn, 0, TAU), turn ? [x - reach, y - reach, x + reach, y + reach] : [x - rx, y - ry, x + rx, y + ry], (px, py) => {
      const [dx, dy] = [px - x, py - y];
      const [a, b] = turn ? [dx * Math.cos(turn) + dy * Math.sin(turn), dy * Math.cos(turn) - dx * Math.sin(turn)] : [dx, dy];
      return base + 0.5 * ((a / rx) ** 2 + (b / ry) ** 2) ** 1.4;
    }, rim);
  }
  blob(points: readonly Dot[], base: number, rim?: number) {
    const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
    const [x0, y0, x1, y1] = [Math.min(...xs) - 0.03, Math.min(...ys) - 0.03, Math.max(...xs) + 0.03, Math.max(...ys) + 0.03];
    const [cx, cy, rx, ry] = [(x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2];
    this.shape((c) => traceSmooth(c, points), [x0, y0, x1, y1], (x, y) => base + 0.45 * (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2) ** 1.4, rim);
  }
}

interface Coat {
  /** Grey of the fur */
  fur: number;
  /** 0 plain, 1 striped, 2 patches, 3 white paws */
  kind: number;
  mood: number;
}
const COATS: readonly Omit<Coat, 'mood'>[] = [{ fur: 0.2, kind: 1 }, { fur: 0.02, kind: 2 }, { fur: 0.52, kind: 3 }, { fur: 0.06, kind: 0 }, { fur: 0.36, kind: 1 }];

/** A paw pressed on the glass, about one unit wide, toes up */
function paw(p: Copy, coat: Coat, x: number, y: number, size: number, turn = 0) {
  p.at(x, y, size, (q) => {
    const base = coat.kind === 3 ? 0 : coat.fur * 0.5;
    q.blob([[-0.44, 0.12], [-0.46, -0.24], [-0.24, -0.46], [0, -0.52], [0.24, -0.46], [0.46, -0.24], [0.44, 0.12], [0.3, 0.44], [0, 0.52], [-0.3, 0.44]], base, 0.03);
    q.solid((c) => traceSmooth(c, [[0, -0.1], [0.2, 0.0], [0.27, 0.22], [0.12, 0.3], [0, 0.25], [-0.12, 0.3], [-0.27, 0.22], [-0.2, 0.0]]));
    q.spot(-0.08, 0.06, 0.05, 0.035, p.paper);
    for (const [tx, ty, t] of [[-0.31, -0.13, -0.5], [-0.12, -0.31, -0.15], [0.12, -0.31, 0.15], [0.31, -0.13, 0.5]]) q.spot(tx, ty, 0.082, 0.115, p.ink, t);
  }, turn);
}

/** A head that leans on the glass, radius about one */
function face(p: Copy, coat: Coat, x: number, y: number, size: number, turn = 0, wide = 1) {
  p.at(x, y, size, (q) => {
    const { fur, kind, mood } = coat;
    for (const s of [-1, 1]) {
      q.blob([[s * 0.3, -0.7], [s * 0.86, -1.18], [s * 0.96, -0.36]], fur + 0.1, 0.035);
      q.solid((c) => { c.moveTo(s * 0.52, -0.76); c.lineTo(s * 0.79, -0.98); c.lineTo(s * 0.85, -0.52); c.closePath(); });
    }
    q.blob([[0, -0.84], [0.6, -0.74], [0.98, -0.2], [0.94, 0.36], [0.5, 0.74], [0, 0.82], [-0.5, 0.74], [-0.94, 0.36], [-0.98, -0.2], [-0.6, -0.74]], fur, 0.035);
    if (kind === 1) {
      for (const [a, b] of [[-0.2, -0.46], [0, -0.38], [0.2, -0.46]]) q.curve(0.1, [[a, -0.76], [a * 0.8, b]]);
      for (const s of [-1, 1]) for (const [k, [a, b]] of [[0.12, 0.6], [0.34, 0.62]].entries()) q.curve(0.075, [[s * 0.94, a], [s * b, a + 0.03 + k * 0.03]]);
    }
    if (kind === 2) q.solid((c) => traceSmooth(c, [[0.1, -0.8], [0.6, -0.72], [0.94, -0.2], [0.8, 0.12], [0.36, 0.08], [0.16, -0.3]]));
    // The part that is flat: muzzle, nose and chin
    for (const s of [-1, 1]) q.round(s * 0.24, 0.32, 0.34, 0.27, 0, 0, 0.022);
    q.round(0, 0.56, 0.2, 0.13, 0, 0, 0.022);
    q.solid((c) => traceSmooth(c, [[-0.2, 0.04], [0, 0], [0.2, 0.04], [0.1, 0.2], [0, 0.25], [-0.1, 0.2]]));
    q.spot(-0.07, 0.07, 0.05, 0.022, p.paper);
    q.stroke(0.05, (c) => { c.moveTo(0, 0.24); c.lineTo(0, 0.36); c.moveTo(-0.24, 0.42); c.quadraticCurveTo(-0.06, 0.5, 0, 0.36); c.quadraticCurveTo(0.06, 0.5, 0.24, 0.42); });
    for (const s of [-1, 1]) {
      for (const [a, b] of [[0.24, 0.12], [0.32, 0.32], [0.4, 0.52]]) {
        q.curve(0.03, [[s * 0.4, a], [s * 0.84, b], [s * 1.2, b - 0.08 + (a - 0.3)]], p.ink);
        q.curve(0.022, [[s * 0.42, a - 0.03], [s * 0.86, b - 0.035], [s * 1.2, b - 0.12 + (a - 0.3)]], p.paper);
      }
      const [ex, ey] = [s * 0.44, -0.2];
      const onPatch = kind === 2 && s > 0;
      const [white, dark] = [p.paper, p.ink];
      if (mood === 0) { // Shocked
        q.spot(ex, ey, 0.25, 0.25, dark);
        q.spot(ex, ey, 0.205, 0.205, white);
        q.spot(ex - s * 0.04, ey + 0.03, 0.1, 0.12, dark);
        q.spot(ex - s * 0.04 - 0.04, ey - 0.02, 0.035, 0.035, white);
      } else if (mood === 1) { // Asleep
        q.stroke(0.11, (c) => c.arc(ex, ey - 0.06, 0.18, 0.3, Math.PI - 0.3), onPatch ? white : dark);
      } else { // Not amused
        q.spot(ex, ey, 0.24, 0.2, dark);
        q.spot(ex, ey, 0.195, 0.155, white);
        q.spot(ex, ey, 0.055, 0.15, dark);
        q.solid((c) => { c.moveTo(ex - 0.27, ey - 0.24); c.lineTo(ex + 0.27, ey - 0.24); c.lineTo(ex + 0.27, ey - 0.02 - s * 0.05); c.lineTo(ex - 0.27, ey - 0.02 + s * 0.05); c.closePath(); }, onPatch ? dark : fur > 0.3 ? dark : white);
        q.curve(0.05, [[ex - 0.25, ey - 0.02 + s * 0.05], [ex + 0.25, ey - 0.02 - s * 0.05]], onPatch ? white : dark);
      }
    }
  }, turn, wide);
}

/** A striped or plain tail along points, half as wide as `w` at the end */
function tail(p: Copy, coat: Coat, points: readonly Dot[], w: number) {
  const spots = sampleLimb(points, points.map((_, i) => w * (1 - (i / points.length) * 0.25)), 8);
  const edge = (side: number): Dot[] => spots.map(([x, y, r], i) => {
    const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(spots.length - 1, i + 1)]];
    const t = Math.atan2(b[1] - a[1], b[0] - a[0]);
    return [x + Math.sin(t) * r * side, y - Math.cos(t) * r * side];
  });
  const [ex, ey, er] = spots[spots.length - 1];
  const [bx, by] = spots[spots.length - 2];
  const end = Math.atan2(ey - by, ex - bx);
  const outline = [...edge(1), polar(er * 1.05, end, ex, ey), ...edge(-1).reverse()];
  const [xs, ys] = [outline.map(([x]) => x), outline.map(([, y]) => y)];
  const trace = (c: Ctx) => { for (const spot of outline) c.lineTo(...spot); c.closePath(); };
  p.shape(trace, [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], () => coat.fur + 0.12, 0.014);
  if (coat.kind === 1 || coat.kind === 3) for (let i = coat.kind === 3 ? spots.length - 5 : 4; i < spots.length - 1; i += 5) {
    const [x, y, r] = spots[i];
    const [a, b] = [spots[i - 1], spots[i + 1]];
    const t = Math.atan2(b[1] - a[1], b[0] - a[0]);
    p.stroke(r * 0.62, (c) => { c.moveTo(x + Math.sin(t) * r * 0.7, y - Math.cos(t) * r * 0.7); c.lineTo(x - Math.sin(t) * r * 0.7, y + Math.cos(t) * r * 0.7); }, coat.kind === 3 ? p.paper : p.ink);
  }
}

type Print = (p: Copy, coat: Coat, roll: number) => void;

/** What the cats did on the glass; the sheet reaches from -0.5 to 0.5 and from -0.68 to 0.68 */
const CATS: readonly Print[] = [
  (p, coat, roll) => { // The whole cat from below
    tail(p, coat, [[0.1, 0.44], [0.34, 0.56], [0.41, 0.3], [0.36, 0.06]], 0.055);
    p.blob([[0, -0.34], [0.22, -0.26], [0.32, 0.02], [0.34, 0.3], [0.2, 0.52], [0, 0.56], [-0.2, 0.52], [-0.34, 0.3], [-0.32, 0.02], [-0.22, -0.26]], coat.fur * 0.7, 0.014);
    if (coat.kind === 1) for (const s of [-1, 1]) for (const y of [-0.06, 0.08, 0.22]) p.curve(0.028, [[s * 0.31, y], [s * 0.2, y + 0.03]]);
    if (coat.kind === 2) p.solid((c) => traceSmooth(c, [[-0.3, 0.02], [-0.12, 0.06], [-0.1, 0.24], [-0.24, 0.36], [-0.33, 0.24]]));
    for (const [x, y] of [[-0.05, 0.14], [0.06, 0.2], [-0.02, 0.28]]) p.stroke(0.014, (c) => { c.moveTo(x - 0.03, y); c.lineTo(x, y + 0.035); c.lineTo(x + 0.03, y); });
    paw(p, coat, -0.21, 0.4, 0.21, -0.3);
    paw(p, coat, 0.21, 0.4, 0.21, 0.3);
    paw(p, coat, -0.19, -0.1, 0.19, -0.2 - roll * 0.3);
    paw(p, coat, 0.19, -0.1, 0.19, 0.2);
    face(p, coat, 0, -0.38, 0.215, (roll - 0.5) * 0.4);
  },
  (p, coat, roll) => { // Only the face
    face(p, coat, 0.01, 0.0, 0.385, (roll - 0.5) * 0.3, 1.04);
    if (roll < 0.6) paw(p, coat, -0.28, 0.5, 0.26, 0.3);
    if (roll > 0.35) paw(p, coat, 0.29, 0.51, 0.26, -0.2);
  },
  (p, coat, roll) => { // Two paws
    for (const [s, up] of [[-1, 0], [1, (roll - 0.3) * 0.3]]) {
      p.blob([[s * 0.36, 0.76], [s * 0.36, 0.3], [s * 0.34, -0.1 - up], [s * 0.1, -0.1 - up], [s * 0.1, 0.3], [s * 0.08, 0.76]], coat.fur + 0.08, 0.014);
      if (coat.kind === 1) for (const y of [0.2, 0.36, 0.52]) p.curve(0.045, [[s * 0.34, y - up * 0.4], [s * 0.2, y + 0.04 - up * 0.4]]);
      paw(p, coat, s * 0.22, -0.24 - up, 0.41, s * 0.12);
    }
  },
  (p, coat) => { // The tail was too slow
    tail(p, coat, [[-0.26, 0.5], [-0.12, 0.2], [0.24, 0.12], [0.26, -0.24], [-0.06, -0.3], [-0.16, -0.52]], 0.095);
    p.blob([[-0.6, 0.3], [-0.3, 0.26], [-0.06, 0.42], [0.02, 0.8], [-0.6, 0.8]], coat.fur, 0.014);
    paw(p, coat, 0.22, 0.52, 0.28, 0.5);
  },
  (p, coat, roll) => { // Cheek to cheek
    const other: Coat = { ...COATS[Math.floor(roll * 4)], mood: coat.mood === 1 ? 2 : 1 };
    face(p, other, 0.19, 0.18, 0.29, 0.16, 0.92);
    face(p, coat, -0.17, -0.2, 0.29, -0.16, 0.92);
    paw(p, other, -0.26, 0.5, 0.22, -0.3);
  },
  (p, coat, roll) => { // Asleep in a ring
    p.round(0, 0.06, 0.42, 0.41, coat.fur * 0.6, 0, 0.014);
    if (coat.kind === 1) for (let k = 0; k < 7; k++) p.curve(0.032, [polar(0.4, -2.6 + k * 0.34, 0, 0.06), polar(0.26, -2.5 + k * 0.34, 0, 0.06)]);
    if (coat.kind === 2) p.solid((c) => traceSmooth(c, [[-0.36, -0.1], [-0.12, -0.3], [0.02, -0.12], [-0.12, 0.06], [-0.34, 0.1]]));
    tail(p, coat, [[0.4, -0.02], [0.42, 0.28], [0.18, 0.46], [-0.18, 0.44]], 0.062);
    paw(p, coat, -0.02, 0.26, 0.18, -1.2);
    paw(p, coat, 0.12, 0.2, 0.18, -1.0);
    face(p, { ...coat, mood: 1 }, -0.1, 0.08 + roll * 0.02, 0.2, 0.7);
  },
  (p, coat, roll) => { // Stretched, because somebody moved
    const strips = 15;
    // The lamp waits for a cat that walks: a third of the page shows nearly the same line
    const source = (t: number) => (t < -0.3 ? t + 0.17 : t < 0.24 ? (t + 0.3) * 0.17 - 0.13 : t - 0.2782);
    const slide = (t: number) => Math.sin(t * 8 + roll * 5) * 0.05;
    for (let k = 0; k < strips; k++) {
      const [y0, y1] = [-SH + (k / strips) * SH * 2, -SH + ((k + 1) / strips) * SH * 2];
      const [s0, s1] = [source(y0), source(y1)];
      if (s1 < -0.5 || s0 > 0.36) continue;
      const { ctx } = p;
      ctx.save();
      ctx.beginPath();
      ctx.rect(-SW, y0, SW * 2, y1 - y0 + 0.004);
      ctx.clip();
      ctx.translate(slide(y0), y0);
      ctx.transform(1, 0, (slide(y1) - slide(y0)) / (y1 - y0), 1, 0, 0);
      ctx.scale(1, (y1 - y0) / (s1 - s0));
      ctx.translate(0, -s0);
      face(p, { ...coat, mood: 0 }, 0, 0, 0.39);
      ctx.restore();
    }
  },
  (p, _, roll) => { // Nobody was here
    for (const s of [-1, 1]) {
      p.spot(s * 0.13, -0.04, 0.095, 0.1, p.paper);
      p.spot(s * 0.13 + 0.02, -0.03 + roll * 0.02, 0.03, 0.08);
    }
    p.solid((c) => traceSmooth(c, [[-0.05, 0.12], [0.05, 0.12], [0, 0.17]]), p.paper);
    for (const s of [-1, 1]) for (const k of [-1, 0, 1]) p.curve(0.009, [[s * 0.12, 0.17 + k * 0.02], [s * 0.36, 0.17 + k * 0.07]], p.paper);
  },
];

/** Other things that have been on the glass */
const THINGS: readonly Print[] = [
  (p, _, roll) => { // A sandwich
    p.shape((c) => { for (let i = 0; i <= 44; i++) { const a = (i / 44) * TAU; c.lineTo(Math.cos(a) * (0.43 + (i % 2) * 0.04) * (1 + Math.abs(Math.sin(a * 2)) * 0.1), Math.sin(a) * (0.45 + (i % 2) * 0.04) * (1 + Math.abs(Math.sin(a * 2)) * 0.1)); } c.closePath(); }, [-0.5, -0.52, 0.5, 0.52], (x, y) => 0.42 + Math.sin(x * 30 + y * 20) * 0.2, 0.014);
    for (const [x, y] of [[-0.3, 0.34], [0.32, 0.3], [0.3, -0.36]]) p.round(x, y, 0.17, 0.17, 0.3, 0, 0.012);
    const bread: Dot[] = [[-0.36, 0.38], [-0.37, 0], [-0.42, -0.22], [-0.3, -0.42], [0, -0.38], [0.3, -0.42], [0.42, -0.22], [0.37, 0], [0.36, 0.38], [0, 0.4]];
    p.blob(bread, 0.42, 0.016);
    p.blob(bread.map(([x, y]) => [x * 0.86, y * 0.86]), -0.04, 0);
    for (let k = 0; k < 16; k++) p.spot(...polar(0.08 + ((k * 0.37) % 1) * 0.2, k * 2.4), 0.012 + (k % 3) * 0.006);
    // Somebody has tasted it
    p.solid((c) => { for (const [x, y] of [[0.4, 0.16], [0.36, 0.3], [0.24, 0.38], [0.44, 0.42]]) { c.moveTo(x + 0.1, y); c.arc(x, y, 0.1, 0, TAU); } });
    paw(p, { fur: 0.2, kind: 0, mood: 0 }, -0.3, 0.52, 0.3, 0.5 + roll * 0.3);
  },
  (p, _, roll) => { // A fish that has seen a lot
    p.at(0, 0, 1, (q) => {
      q.blob([[0.24, 0], [0.46, -0.2], [0.42, 0], [0.46, 0.2]], 0.3, 0.014);
      q.blob([[-0.06, -0.14], [0.1, -0.28], [0.2, -0.1]], 0.4, 0.014);
      q.blob([[-0.46, 0.02], [-0.24, -0.17], [0.06, -0.16], [0.28, -0.03], [0.28, 0.04], [0.06, 0.18], [-0.24, 0.19]], 0.1, 0.014);
      for (let i = 0; i < 4; i++) for (let j = -1; j <= 1; j++) q.stroke(0.014, (c) => c.arc(-0.1 + i * 0.085, j * 0.08 + (i % 2) * 0.03, 0.04, -1.3, 1.3));
      q.curve(0.016, [[-0.2, -0.14], [-0.15, 0.02], [-0.2, 0.16]]);
      q.spot(-0.31, -0.04, 0.058);
      q.spot(-0.31, -0.04, 0.042, 0.042, p.paper);
      q.spot(-0.31, -0.03, 0.02);
      q.curve(0.016, [[-0.45, 0.07], [-0.38, 0.05], [-0.33, 0.08]]);
    }, -0.7 + roll * 0.4);
    paw(p, { fur: 0.4, kind: 3, mood: 0 }, 0.24, 0.5, 0.26, -0.4);
  },
  (p) => { // A hand that tried to stop it
    for (const [x, y, x2, y2, w] of [[-0.14, 0.04, -0.24, -0.36, 0.07], [-0.03, 0, -0.05, -0.48, 0.072], [0.09, 0.01, 0.13, -0.43, 0.07], [0.19, 0.08, 0.29, -0.26, 0.058]]) {
      const t = Math.atan2(y2 - y, x2 - x);
      p.round((x + x2) / 2, (y + y2) / 2, Math.hypot(x2 - x, y2 - y) / 2 + 0.06, w, 0.02, t, 0.014);
      for (const k of [0.42, 0.72]) p.stroke(0.01, (c) => { const [a, b] = [mix(x, x2, k), mix(y, y2, k)]; c.moveTo(a + Math.sin(t) * w * 0.6, b - Math.cos(t) * w * 0.6); c.lineTo(a - Math.sin(t) * w * 0.6, b + Math.cos(t) * w * 0.6); });
    }
    p.round(-0.3, 0.12, 0.2, 0.075, 0.04, 0.75, 0.014);
    p.blob([[-0.2, 0.02], [0.22, 0.02], [0.25, 0.26], [0.16, 0.44], [0.17, 0.8], [-0.13, 0.8], [-0.12, 0.44], [-0.22, 0.24]], 0.06, 0.014);
    p.curve(0.013, [[-0.14, 0.14], [0.02, 0.2], [0.2, 0.12]]);
    p.curve(0.013, [[-0.12, 0.24], [0, 0.26], [0.1, 0.36]]);
  },
  (p, _, roll) => { // Wool
    p.round(0, -0.06, 0.36, 0.36, 0.12, 0, 0.014);
    for (const [k, t] of [0.2, 1.3, 2.3].entries()) for (const o of [-0.2, -0.1, 0, 0.1, 0.2]) p.at(0, -0.06, 1, (q) => q.curve(0.017, [[-Math.sqrt(0.125 - o * o), o], [0, o * 1.4 + 0.05], [Math.sqrt(0.125 - o * o), o]]), t + roll + k * 0.1);
    p.curve(0.02, [[0.2, 0.22], [0.3, 0.4], [0.02, 0.46], [-0.2, 0.36], [-0.3, 0.52], [0.0, 0.62]], p.paper);
    p.curve(0.01, [[0.2, 0.22], [0.3, 0.4], [0.02, 0.46], [-0.2, 0.36], [-0.3, 0.52], [0.0, 0.62]]);
  },
  (p) => { // The clockwork mouse
    p.curve(0.03, [[0.02, 0.34], [0.14, 0.5], [-0.04, 0.58], [0.1, 0.72]], p.paper);
    for (const s of [-1, 1]) p.round(s * 0.18, -0.22, 0.13, 0.13, 0.2, 0, 0.014);
    p.blob([[0, -0.46], [0.16, -0.26], [0.26, 0.06], [0.18, 0.32], [0, 0.38], [-0.18, 0.32], [-0.26, 0.06], [-0.16, -0.26]], 0.2, 0.014);
    p.spot(0, -0.44, 0.035);
    for (const s of [-1, 1]) {
      p.spot(s * 0.07, -0.3, 0.024);
      p.round(s * 0.24, 0.16, 0.06, 0.1, 0.5, 0, 0.014);
      p.curve(0.008, [[s * 0.03, -0.42], [s * 0.22, -0.46]], p.paper);
    }
    p.stroke(0.03, (c) => { c.moveTo(0, 0.02); c.lineTo(0, 0.12); c.moveTo(0.075, -0.04); c.ellipse(0.045, -0.04, 0.05, 0.04, 0, 0, TAU); c.moveTo(0.005, -0.04); c.ellipse(-0.045, -0.04, 0.05, 0.04, 0, 0, TAU); });
  },
];

export const copyMachineCats: PatternGenerator = {
  name: 'copy-machine-cats',
  displayName: 'Copy Machine Cats',
  description:
    'Cats have found the copy machine: flat noses, paws, tails, one stretched by walking off and one in seven copies that get darker, next to a sandwich and a fish. The bright sheets are taped, stapled, torn, and sorted by a very serious cat.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sheetSize = getParam(options, paramDefs, 'sheetSize');
    const contrast = getParam(options, paramDefs, 'contrast');
    const cats = getParam(options, paramDefs, 'cats');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 58) * sheetSize;
    const [slideX, slideY, tone, firstCat, firstThing, hue] = rolls(forkRand(rand), 6);
    const sheetAt = forkPlaces(rand);
    const visitorAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // The wall is behind everything
    const calm = look.single ? [look.brights[1]] : look.brights.filter((color) => { const { h } = rgbToHsl(...hexToRgb(color)); return h < 20 || h > 85; });
    const wall = toned(look, calm[Math.floor(tone * calm.length)] ?? look.brights[0], night ? 0.3 : 0.46);
    pen.flat(wall, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const toner = lerpColor(ink, look.single ? ink : '#000000', 0.2);
    const papers = look.single ? [pale, lerpColor(pale, ink, 0.16), lerpColor(pale, ink, 0.3)] : [...look.brights.map((color) => toned(look, color, 0.74)), pale];
    const paperOf = (k: number) => papers[wrap(k + Math.floor(hue * 7), papers.length)];

    interface Page { paper: string; print: Print; coat: Coat; roll: number; shift: number; lid: boolean; own: readonly number[]; plain?: boolean }
    /** One sheet around the origin */
    const page = ({ paper, print, coat, roll, shift, lid, own, plain = false }: Page) => {
      const torn = !plain && own[0] < 0.2;
      const outline = (c: Ctx, more = 0) => {
        c.moveTo(-SW - more, -SH - more);
        c.lineTo(SW + more, -SH - more);
        if (torn) {
          c.lineTo(SW + more, SH - 0.13);
          for (let i = 0; i <= 11; i++) c.lineTo(SW - (i / 11) * SW * 2, SH - 0.09 + Math.sin(i * 2.4 + own[1] * 9) * 0.028 + (i % 2) * 0.03 + more);
        } else {
          c.lineTo(SW + more, SH + more);
          c.lineTo(-SW - more, SH + more);
        }
        c.closePath();
      };
      ctx.save();
      ctx.translate(0.03, 0.045);
      pen.form(withAlpha(ink, 0.34), (c) => outline(c), 0);
      ctx.restore();
      pen.form(paper, (c) => outline(c), 0.008, lerpColor(paper, ink, 0.7));
      ctx.save();
      ctx.beginPath();
      outline(ctx);
      ctx.clip();
      const copy = new Copy(ctx, paper, toner, unit, contrast, shift, own[2] * 50, Math.max(1.9, unit * 0.0105));
      const [x0, x1, y0, y1] = [-SW + 0.045 + own[3] * 0.03, SW - 0.035, -SH + 0.05, SH - 0.05 - own[4] * 0.05];
      if (!lid) {
        // The lid was open, so everything around is black
        copy.solid((c) => {
          c.moveTo(x0, y0);
          for (let i = 0; i <= 16; i++) c.lineTo(mix(x0, x1, i / 16), y0 + Math.sin(i * 2.7 + own[5] * 9) * 0.006);
          for (let i = 0; i <= 20; i++) c.lineTo(x1 + Math.sin(i * 1.9 + own[5] * 5) * 0.007, mix(y0, y1, i / 20));
          c.lineTo(x0, y1);
          c.closePath();
        }, lerpColor(toner, paper, Math.max(0, 0.16 - contrast * 0.14 - shift * 0.3)));
      }
      ctx.save();
      ctx.beginPath();
      if (lid) ctx.rect(-SW + 0.02, -SH + 0.02, SW * 2 - 0.04, SH * 2 - 0.04);
      else ctx.rect(x0, y0, x1 - x0, y1 - y0);
      ctx.clip();
      print(copy, coat, roll);
      ctx.restore();
      // Streaks of the old drum, and dirt
      for (let k = 0; k < 4; k++) {
        const x = (((own[6] + k * 0.29) % 1) - 0.5) * 0.94;
        const thick = 0.004 + ((own[7] + k * 0.37) % 1) * 0.012;
        copy.solid((c) => c.rect(x, -SH, thick, SH * 2), withAlpha(k % 2 ? paper : toner, k % 2 ? 0.75 : 0.4));
      }
      const band = (own[8] - 0.5) * 1.1;
      copy.solid((c) => c.rect(-SW, band, SW * 2, 0.035), withAlpha(paper, 0.35 - contrast * 0.2));
      const dirt = 1.6 / Math.min(unit, 190);
      const specks = (color: string, count: number, from: number) => copy.solid((c) => {
        for (let k = 0; k < count; k++) {
          const [a, b] = [Math.abs(Math.sin((k + from) * 12.9 + own[9] * 70) * 4375.85) % 1, Math.abs(Math.sin((k + from) * 78.2 + own[9] * 31) * 2371.3) % 1];
          c.rect((a - 0.5) * SW * 2, (b - 0.5) * SH * 2, dirt * (0.6 + ((a * 17) % 1) * 1.3), dirt * (0.6 + ((b * 13) % 1)));
        }
      }, color);
      specks(paper, Math.round(150 - contrast * 90 - shift * 150), 0);
      specks(toner, Math.round(46 + shift * 60), 400);
      ctx.restore();
    };

    const fasten = (own: readonly number[], paper: string) => {
      const kind = own[10];
      if (kind < 0.46) {
        const tape = withAlpha(look.single ? pale : lerpColor(pale, near(look, 46, 0.8), 0.45), 0.72);
        for (const [x, t] of kind < 0.23 ? [[-SW + 0.05, -0.75], [SW - 0.05, 0.75]] : [[(own[11] - 0.5) * 0.3, (own[12] - 0.5) * 0.5]]) pen.at(x, -SH + 0.03, 1, (p) => {
          const strip = (c: Ctx) => { c.moveTo(-0.13, -0.038); c.lineTo(0.13, -0.038); for (let i = 1; i < 5; i++) c.lineTo(0.13 - (i % 2) * 0.012, -0.038 + i * 0.019); c.lineTo(-0.13, 0.038); for (let i = 1; i < 4; i++) c.lineTo(-0.13 + (i % 2) * 0.012, 0.038 - i * 0.019); c.closePath(); };
          p.form(tape, strip, 0);
          p.stroke(withAlpha(ink, 0.35), 0.005, strip);
        }, t);
      } else if (kind < 0.72) {
        for (const [x, t] of [[-SW + 0.1, -0.5], [SW - 0.12, 0.3 + own[11] * 0.3]]) pen.at(x, -SH + 0.07, 1, (p) => {
          p.line(withAlpha(ink, 0.5), 0.02, [-0.045, 0.012], [0.05, 0.012]);
          p.line(ink, 0.024, [-0.045, 0], [0.045, 0]);
          p.line(lerpColor(ink, pale, 0.75), 0.012, [-0.045, -0.002], [0.045, -0.002]);
        }, t);
      } else {
        const color = distinct(paper, [near(look, 6, 0.44), near(look, 214, 0.4), near(look, 46, 0.7)], 110);
        const x = (own[11] - 0.5) * 0.2;
        pen.disc(withAlpha(ink, 0.4), x + 0.03, -SH + 0.1, 0.045);
        pen.ball(color, x, -SH + 0.07, 0.046);
        pen.ball(light(look, color, 0.2), x - 0.006, -SH + 0.055, 0.028);
      }
    };

    // Sheets in loose rows, thrown over each other
    const [across, down] = [0.88, 1.08];
    const stack: { order: number; draw: () => void }[] = [];
    const [reachX, reachY] = [Math.ceil(halfX / across) + 4, Math.ceil(halfY / down) + 3];
    const catStep = pick([3, 5], tone);
    for (let row = -reachY; row <= reachY; row++) for (let col = -reachX; col <= reachX; col++) {
      const own = rolls(sheetAt(row, col), 24);
      const x = (col + (wrap(row, 2) ? 0.5 : 0) + (slideX - 0.5) * 0.8 + (own[0] - 0.5) * 0.22) * across;
      const y = (row + (slideY - 0.5) * 0.8 + (own[1] - 0.5) * 0.24) * down;
      const serial = col + row * 3;
      const paper = paperOf(serial + Math.floor(own[2] * 2));
      const catKind = wrap(serial * catStep + Math.floor(firstCat * CATS.length), CATS.length);
      const isCat = own[3] < cats;
      const coat: Coat = { ...COATS[Math.floor(own[4] * COATS.length)], mood: Math.floor(own[5] * 3) };
      const turn = (own[6] - 0.5) * 0.5;
      const details = own.slice(12);
      const series = wrap(col - row * 7 + Math.floor(firstThing * 19), 19) === 0;
      if (series) {
        // One cat, seven times, and darker every time
        if (Math.abs(x) > halfX + 2.4 || Math.abs(y) > halfY + 1.3) continue;
        stack.push({ order: 1.2 + own[7] * 0.1, draw: () => pen.at(x, y, 0.8, () => {
          for (let k = 0; k < 7; k++) {
            ctx.save();
            ctx.translate((k - 3) * 0.36, Math.sin(k * 0.9 + own[8] * 6) * 0.05);
            ctx.rotate((k - 3) * 0.045 + ((own[9] * 7 + k * 0.4) % 1 - 0.5) * 0.06);
            page({ paper, print: CATS[1], coat: { fur: 0.14, kind: 1, mood: k < 5 ? 2 : 0 }, roll: own[8], shift: -0.42 + k * 0.15, lid: k < 4, own: details, plain: true });
            ctx.restore();
          }
        }, turn * 0.5) });
        continue;
      }
      if (Math.abs(x) > halfX + 0.85 || Math.abs(y) > halfY + 0.95) continue;
      stack.push({ order: own[7], draw: () => pen.at(x, y, 1, () => {
        const print = isCat ? CATS[catKind] : THINGS[wrap(serial + Math.floor(firstThing * THINGS.length), THINGS.length)];
        page({ paper, print, coat, roll: own[8], shift: (own[9] - 0.5) * 0.12, lid: catKind !== 7 && own[10] < 0.24, own: details });
        fasten(details, paper);
      }, turn) });
    }
    stack.sort((a, b) => a.order - b.order);
    for (const { draw } of stack) draw();

    // The one who sorts them does not find this funny
    const [stepX, stepY] = [5, 2.6];
    const guests: { y: number; draw: () => void }[] = [];
    for (let row = Math.floor(-halfY / stepY) - 1; row <= halfY / stepY + 2; row++) for (let col = Math.floor(-halfX / stepX) - 1; col <= halfX / stepX + 1; col++) {
      const own = rolls(visitorAt(row, col), 8);
      const x = (col + slideY + (wrap(row, 2) ? 0.5 : 0) + (own[0] - 0.5) * 0.3) * stepX;
      const y = (row + slideX * 0.6 + (own[1] - 0.5) * 0.2) * stepY;
      if (Math.abs(x) > halfX + 0.8 || y < -halfY - 0.2 || y > halfY + 1.6 || own[2] > 0.3 + cats * 0.65) continue;
      guests.push({ y, draw: () => pen.at(x, y, 1.04, (p) => {
        const fur = look.single ? toner : own[3] < 0.6 ? lerpColor(ink, pale, 0.07) : near(look, 26, 0.55);
        const mark = lightness(fur) < 3.5 ? pale : ink;
        const tie = near(look, 6, 0.46);
        // A stack to stand on
        p.disc(withAlpha(ink, 0.3), 0.05, 0.02, 0.5, 0.06);
        for (let k = 0; k < 6; k++) p.box(paperOf(k + Math.floor(own[4] * 6)), -0.4 + Math.sin(k * 2 + own[4] * 9) * 0.03, -0.04 - k * 0.042, 0.8, 0.045, 0.004, 0.012);
        p.limb(fur, [[0.2, -0.34], [0.46, -0.36], [0.5, -0.62], [0.42, -0.8]], [0.055, 0.055, 0.05, 0.035], 0.02);
        p.form(fur, (c) => { c.moveTo(-0.25, -0.25); c.bezierCurveTo(-0.32, -0.5, -0.2, -0.72, -0.15, -0.88); c.lineTo(0.15, -0.88); c.bezierCurveTo(0.2, -0.72, 0.32, -0.5, 0.25, -0.25); c.closePath(); }, 0.02);
        for (const s of [-1, 1]) p.ball(fur, s * 0.14, -0.27, 0.11, 0.055, 0, 0.02);
        p.facet(pale, [-0.13, -0.88], [0.13, -0.88], [0, -0.62]);
        p.poly(tie, [[-0.035, -0.84], [0.035, -0.84], [0.055, -0.62], [0, -0.55], [-0.055, -0.62]], 0.012);
        // An armful of copies
        for (let k = 0; k < 4; k++) p.at(0.0, -0.5, 1, (q) => q.box(paperOf(k * 2 + Math.floor(own[5] * 6)), -0.27, -0.16 + k * 0.022, 0.54, 0.24, 0.006, 0.012), -0.14 + k * 0.07);
        p.at(0.0, -0.5, 1, (q) => { q.disc(toner, 0, 0.04, 0.09, 0.07); for (const s of [-1, 1]) q.facet(toner, [s * 0.03, -0.02], [s * 0.09, -0.07], [s * 0.09, 0.02]); q.disc(pale, -0.03, 0.03, 0.017); q.disc(pale, 0.03, 0.03, 0.017); }, 0.07);
        for (const s of [-1, 1]) p.limb(fur, [[s * 0.17, -0.76], [s * 0.31, -0.6], [s * 0.2, -0.45]], [0.055, 0.052, 0.05], 0.02);
        p.at(0, -1.08, 0.285, (h) => {
          for (const s of [-1, 1]) {
            h.poly(fur, [[s * 0.2, -0.7], [s * 0.82, -1.22], [s * 0.94, -0.2]], 0.07);
            h.facet(near(look, 350, 0.6), [s * 0.48, -0.76], [s * 0.74, -0.98], [s * 0.78, -0.5]);
          }
          h.blob(fur, [[0, -0.84], [0.6, -0.74], [1.0, -0.16], [0.94, 0.36], [0.5, 0.7], [0, 0.78], [-0.5, 0.7], [-0.94, 0.36], [-1.0, -0.16], [-0.6, -0.74]], 0.07);
          for (const s of [-1, 1]) {
            h.disc(pale, s * 0.2, 0.36, 0.27, 0.21);
            for (const y of [0.3, 0.42]) h.line(mark, 0.03, [s * 0.44, y], [s * 1.15, y + (y - 0.34) * 1.4]);
          }
          h.disc(near(look, 350, 0.55), 0, 0.2, 0.11, 0.075);
          h.curve(ink, 0.05, [[-0.2, 0.52], [0, 0.43], [0.2, 0.52]]);
          for (const s of [-1, 1]) {
            h.ball(pale, s * 0.42, -0.12, 0.31, 0.27, 0, 0.0);
            h.stroke(ink, 0.08, (c) => c.ellipse(s * 0.42, -0.12, 0.31, 0.27, 0, 0, TAU));
            h.disc(ink, s * 0.4, -0.05, 0.075, 0.12);
            h.facet(fur, [s * 0.12, -0.34], [s * 0.74, -0.44], [s * 0.72, -0.2], [s * 0.12, -0.12]);
            h.line(ink, 0.07, [s * 0.13, -0.11], [s * 0.7, -0.2]);
          }
          h.line(ink, 0.08, [-0.12, -0.12], [0.12, -0.12]);
        }, (own[6] - 0.5) * 0.16);
      }, 0, own[7] < 0.5) });
    }
    guests.sort((a, b) => a.y - b.y);
    for (const { draw } of guests) draw();
    ctx.restore();
  },
};
