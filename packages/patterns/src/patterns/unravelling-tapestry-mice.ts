import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'threadSize', label: 'Thread Size', min: 0.75, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'unravelling', label: 'Unravelling', min: 0.1, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'mice', label: 'Mice', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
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
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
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
      ctx.fillStyle = deep(look, color, 0.72);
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

// ── The loom: a picture as a table of weft colours ─────────

const BARE = 255;

class Loom {
  readonly cells: Uint8Array;
  /** The colour that every place had before it came undone */
  readonly before: Uint8Array;
  readonly colors: string[] = [];

  constructor(readonly cols: number, readonly rows: number, readonly cell: number, readonly mirror: boolean) {
    this.cells = new Uint8Array(cols * rows);
    this.before = new Uint8Array(cols * rows);
  }
  id(color: string): number {
    const known = this.colors.indexOf(color);
    return known >= 0 ? known : this.colors.push(color) - 1;
  }
  /** Colours every crossing inside the box for which `inside` holds. Rows start half a thread apart, so slanted edges get teeth. */
  fill(color: string, x0: number, y0: number, x1: number, y1: number, inside: (x: number, y: number) => boolean) {
    const { cols, rows, cell, mirror, cells } = this;
    const id = this.id(color);
    const wide = cols * cell;
    const [left, right] = mirror ? [wide - x1, wide - x0] : [x0, x1];
    for (let row = Math.max(0, Math.floor(y0 / cell)); row < Math.min(rows, Math.ceil(y1 / cell)); row++) {
      const tooth = row % 2 ? 0.85 : 0.15;
      for (let col = Math.max(0, Math.floor(left / cell) - 1); col < Math.min(cols, Math.ceil(right / cell) + 1); col++) {
        const x = (col + tooth) * cell;
        if (inside(mirror ? wide - x : x, (row + 0.5) * cell)) cells[row * cols + col] = id;
      }
    }
  }
  rect(color: string, x: number, y: number, w: number, h: number) {
    this.fill(color, x, y, x + w, y + h, (px, py) => px >= x && px <= x + w && py >= y && py <= y + h);
  }
  oval(color: string, x: number, y: number, rx: number, ry = rx) {
    this.fill(color, x - rx, y - ry, x + rx, y + ry, (px, py) => ((px - x) / rx) ** 2 + ((py - y) / ry) ** 2 <= 1);
  }
  poly(color: string, ...points: Dot[]) {
    const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
    this.fill(color, Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), (px, py) => {
      let inside = false;
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const [[ax, ay], [bx, by]] = [points[i], points[j]];
        if (ay > py !== by > py && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) inside = !inside;
      }
      return inside;
    });
  }
  /** A line with a thickness that may change along the way */
  limb(color: string, points: readonly Dot[], from: number, to = from) {
    for (let i = 1; i < points.length; i++) {
      const [[ax, ay], [bx, by]] = [points[i - 1], points[i]];
      const [ra, rb] = [mix(from, to, (i - 1) / (points.length - 1)), mix(from, to, i / (points.length - 1))];
      const most = Math.max(ra, rb, this.cell * 0.55);
      const long = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
      this.fill(color, Math.min(ax, bx) - most, Math.min(ay, by) - most, Math.max(ax, bx) + most, Math.max(ay, by) + most, (px, py) => {
        const t = Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / long));
        return Math.hypot(px - ax - (bx - ax) * t, py - ay - (by - ay) * t) <= Math.max(mix(ra, rb, t), this.cell * 0.55);
      });
    }
  }
}

// ── The old pictures, one unit high ─────────

interface Yarns {
  air: string;
  cloud: string;
  sun: string;
  hill: string;
  leaf: string;
  lawn: string;
  bark: string;
  stone: string;
  shade: string;
  roof: string;
  gold: string;
  water: string;
  foam: string;
  coat: string;
  skin: string;
  dark: string;
}

type Scene = (loom: Loom, yarns: Yarns) => void;

const cloudAt = (loom: Loom, color: string, x: number, y: number, s = 1) => {
  loom.oval(color, x, y, 0.085 * s, 0.04 * s);
  loom.oval(color, x + 0.07 * s, y - 0.025 * s, 0.06 * s, 0.05 * s);
  loom.oval(color, x + 0.14 * s, y + 0.002, 0.07 * s, 0.035 * s);
};
const roundTree = (loom: Loom, yarns: Yarns, x: number, y: number, s: number) => {
  loom.rect(yarns.bark, x - 0.018 * s, y - 0.16 * s, 0.036 * s, 0.16 * s);
  loom.oval(yarns.leaf, x, y - 0.25 * s, 0.11 * s, 0.13 * s);
  loom.oval(yarns.lawn, x - 0.03 * s, y - 0.29 * s, 0.05 * s, 0.055 * s);
};
const flowersAt = (loom: Loom, yarns: Yarns, spots: readonly Dot[]) => spots.forEach(([x, y], i) => {
  loom.limb(yarns.leaf, [[x, y], [x, y + 0.05]], 0.006);
  loom.oval([yarns.roof, yarns.gold, yarns.cloud][i % 3], x, y, 0.024, 0.022);
});

const WIDE_SCENES: readonly Scene[] = [
  (loom, y) => { // Castle by the river
    loom.oval(y.sun, 1.2, 0.2, 0.09);
    cloudAt(loom, y.cloud, 0.14, 0.2);
    cloudAt(loom, y.cloud, 1.05, 0.34, 0.8);
    loom.oval(y.hill, 0.2, 0.86, 0.5, 0.34);
    loom.oval(y.hill, 1.3, 0.9, 0.5, 0.36);
    loom.rect(y.lawn, 0, 0.74, 1.5, 0.3);
    loom.rect(y.stone, 0.42, 0.46, 0.62, 0.32);
    for (const x of [0.42, 0.52, 0.86, 0.96]) loom.rect(y.stone, x, 0.42, 0.055, 0.05);
    loom.rect(y.stone, 0.63, 0.27, 0.2, 0.5);
    loom.rect(y.shade, 0.78, 0.27, 0.05, 0.5);
    for (const x of [0.33, 0.97]) {
      loom.rect(y.stone, x, 0.34, 0.15, 0.45);
      loom.rect(y.shade, x + 0.11, 0.34, 0.04, 0.45);
      loom.poly(y.roof, [x - 0.03, 0.35], [x + 0.075, 0.13], [x + 0.18, 0.35]);
      loom.rect(y.dark, x + 0.05, 0.44, 0.04, 0.08);
    }
    loom.poly(y.roof, [0.59, 0.28], [0.73, 0.06], [0.87, 0.28]);
    loom.rect(y.dark, 0.71, 0.35, 0.045, 0.09);
    loom.oval(y.dark, 0.73, 0.65, 0.06, 0.08);
    loom.rect(y.dark, 0.67, 0.65, 0.12, 0.14);
    loom.poly(y.gold, [0.68, 0.78], [0.78, 0.78], [0.9, 1], [0.62, 1]);
    loom.poly(y.water, [0, 0.84], [0.3, 0.82], [0.6, 0.88], [0.6, 1], [0, 1]);
    loom.poly(y.water, [0.92, 0.88], [1.2, 0.83], [1.5, 0.84], [1.5, 1], [0.95, 1]);
    loom.oval(y.cloud, 0.28, 0.9, 0.08, 0.035);
    loom.limb(y.cloud, [[0.22, 0.89], [0.18, 0.84], [0.2, 0.79], [0.16, 0.79]], 0.016);
    roundTree(loom, y, 0.13, 0.8, 1.15);
    roundTree(loom, y, 1.29, 0.82, 1.3);
  },
  (loom, y) => { // Stag in the wood
    loom.oval(y.sun, 0.92, 0.26, 0.11);
    loom.rect(y.lawn, 0, 0.8, 1.5, 0.3);
    loom.oval(y.hill, 0.75, 0.86, 0.8, 0.14);
    for (const [x, w] of [[0.1, 0.045], [0.3, 0.026], [1.18, 0.028], [1.36, 0.05]]) loom.poly(y.bark, [x - w * 0.7, 0], [x + w * 0.7, 0], [x + w, 0.86], [x - w, 0.86]);
    for (const [x, py, r] of [[0.02, 0.1, 0.18], [0.24, 0.06, 0.16], [1.18, 0.05, 0.16], [1.4, 0.12, 0.19]]) loom.oval(y.leaf, x, py, r, r * 0.75);
    for (const [x, py] of [[0.05, 0.12], [0.26, 0.08], [1.18, 0.07], [1.36, 0.16]]) loom.oval(y.lawn, x, py, 0.055, 0.045);
    const fur = y.coat;
    for (const [x0, x1] of [[0.59, 0.57], [0.92, 0.95]]) loom.limb(y.bark, [[x0, 0.6], [x1, 0.75], [x1 + 0.01, 0.9]], 0.03, 0.016);
    loom.oval(fur, 0.76, 0.56, 0.23, 0.115);
    loom.limb(fur, [[0.62, 0.53], [0.53, 0.4], [0.49, 0.32]], 0.085, 0.045);
    for (const [x0, x1] of [[0.65, 0.65], [0.95, 1.0]]) loom.limb(fur, [[x0, 0.58], [x1, 0.74], [x1 - 0.01, 0.9]], 0.042, 0.017);
    loom.limb(fur, [[0.5, 0.3], [0.38, 0.35]], 0.05, 0.026);
    loom.limb(fur, [[0.53, 0.27], [0.6, 0.24]], 0.02, 0.012);
    loom.oval(y.dark, 0.37, 0.345, 0.018);
    loom.oval(y.dark, 0.465, 0.3, 0.013);
    loom.oval(y.cloud, 0.98, 0.5, 0.03, 0.04);
    for (const lean of [0, 0.1]) {
      loom.limb(y.gold, [[0.5, 0.26], [0.45 + lean, 0.17], [0.42 + lean * 1.9, 0.07]], 0.014, 0.01);
      loom.limb(y.gold, [[0.46 + lean, 0.18], [0.37 + lean * 1.2, 0.13]], 0.01);
      loom.limb(y.gold, [[0.47 + lean, 0.19], [0.5 + lean * 1.8, 0.1]], 0.01);
    }
    loom.oval(y.cloud, 0.33, 0.86, 0.055, 0.045);
    loom.oval(y.cloud, 0.28, 0.82, 0.03);
    loom.limb(y.cloud, [[0.28, 0.8], [0.29, 0.74]], 0.012);
    flowersAt(loom, y, [[0.45, 0.91], [0.78, 0.88], [1.1, 0.9], [1.24, 0.93], [0.15, 0.92], [0.86, 0.94]]);
  },
  (loom, y) => { // Garden with a fountain
    cloudAt(loom, y.cloud, 0.2, 0.18, 0.9);
    cloudAt(loom, y.cloud, 1.05, 0.14);
    loom.rect(y.leaf, 0, 0.44, 1.5, 0.14);
    for (let i = 0; i < 10; i++) loom.oval(y.leaf, 0.06 + i * 0.15, 0.44, 0.06, 0.05);
    loom.rect(y.lawn, 0, 0.58, 1.5, 0.5);
    loom.poly(y.stone, [0.62, 0.58], [0.83, 0.58], [1.05, 1], [0.4, 1]);
    for (const x of [0.18, 0.4, 1.05, 1.27]) {
      loom.rect(y.bark, x - 0.015, 0.5, 0.03, 0.2);
      for (const [py, r] of [[0.5, 0.085], [0.35, 0.065], [0.24, 0.045]]) loom.oval(x < 0.3 || x > 1.2 ? y.hill : y.leaf, x, py, r);
      loom.rect(y.roof, x - 0.05, 0.68, 0.1, 0.07);
    }
    for (const side of [-1, 1]) {
      loom.limb(y.water, [[0.725, 0.3], [0.725 + side * 0.07, 0.24], [0.725 + side * 0.14, 0.33], [0.725 + side * 0.17, 0.52]], 0.017);
      loom.limb(y.water, [[0.725, 0.24], [0.725 + side * 0.03, 0.15], [0.725 + side * 0.07, 0.2]], 0.014);
    }
    loom.rect(y.shade, 0.695, 0.34, 0.06, 0.44);
    loom.poly(y.shade, [0.6, 0.35], [0.85, 0.35], [0.78, 0.43], [0.67, 0.43]);
    loom.oval(y.water, 0.725, 0.35, 0.115, 0.022);
    loom.poly(y.shade, [0.48, 0.68], [0.97, 0.68], [0.9, 0.84], [0.55, 0.84]);
    loom.oval(y.water, 0.725, 0.68, 0.23, 0.045);
    loom.oval(y.foam, 0.725, 0.67, 0.08, 0.018);
    flowersAt(loom, y, [[0.08, 0.84], [0.2, 0.87], [0.31, 0.83], [1.13, 0.84], [1.24, 0.88], [1.36, 0.83], [0.14, 0.93], [0.29, 0.93], [1.18, 0.94], [1.32, 0.93]]);
  },
  (loom, y) => { // Ship and sea serpent
    loom.oval(y.sun, 0.2, 0.2, 0.1);
    cloudAt(loom, y.cloud, 1.1, 0.16);
    loom.rect(y.water, 0, 0.68, 1.5, 0.4);
    const green = y.hill;
    for (const [x, r] of [[1.08, 0.09], [1.28, 0.075]]) {
      loom.oval(green, x, 0.7, r, r * 1.3);
      loom.oval(y.water, x, 0.72, r * 0.5, r * 0.7);
    }
    loom.limb(green, [[0.94, 0.78], [0.96, 0.6], [1.02, 0.46], [0.97, 0.37]], 0.05, 0.036);
    loom.limb(green, [[0.97, 0.37], [0.87, 0.4]], 0.045, 0.026);
    loom.oval(y.cloud, 0.94, 0.36, 0.017);
    for (const [x, py] of [[1.03, 0.35], [1.07, 0.45], [1.02, 0.56]]) loom.poly(y.roof, [x - 0.03, py - 0.03], [x + 0.05, py], [x - 0.02, py + 0.04]);
    loom.limb(y.bark, [[0.5, 0.1], [0.5, 0.65]], 0.016);
    loom.limb(y.bark, [[0.73, 0.22], [0.73, 0.62]], 0.012);
    for (let i = 0; i < 4; i++) loom.poly(i % 2 ? y.roof : y.cloud, [0.34 - Math.sin(i * 0.9) * 0.02, 0.17 + i * 0.09], [0.64 + Math.sin(i * 0.9) * 0.04, 0.17 + i * 0.09], [0.64 + Math.sin(i * 0.9 + 0.9) * 0.04, 0.262 + i * 0.09], [0.34 - Math.sin(i * 0.9 + 0.9) * 0.02, 0.262 + i * 0.09]);
    loom.poly(y.gold, [0.66, 0.26], [0.83, 0.26], [0.86, 0.5], [0.67, 0.5]);
    loom.poly(y.roof, [0.5, 0.06], [0.64, 0.09], [0.5, 0.13]);
    loom.poly(y.bark, [0.2, 0.58], [0.3, 0.62], [0.74, 0.62], [0.88, 0.54], [0.8, 0.78], [0.3, 0.78]);
    loom.poly(y.gold, [0.24, 0.635], [0.3, 0.655], [0.77, 0.655], [0.845, 0.62], [0.83, 0.66], [0.76, 0.69], [0.29, 0.69]);
    for (const x of [0.38, 0.5, 0.62]) loom.oval(y.dark, x, 0.725, 0.022);
    for (let i = 0; i < 3; i++) for (let k = 0; k < 9; k++) loom.oval(y.foam, 0.05 + k * 0.18 + (i % 2) * 0.09, 0.79 + i * 0.08, 0.06, 0.014);
    loom.oval(y.gold, 1.2, 0.91, 0.05, 0.026);
    loom.poly(y.gold, [1.23, 0.91], [1.3, 0.87], [1.3, 0.95]);
  },
  (loom, y) => { // Knight on a horse
    loom.oval(y.hill, 0.3, 0.92, 0.6, 0.34);
    loom.oval(y.hill, 1.25, 0.95, 0.5, 0.42);
    loom.rect(y.lawn, 0, 0.82, 1.5, 0.3);
    for (const [x, py, s] of [[0.16, 0.76, 1], [1.33, 0.74, 0.85]]) {
      loom.poly(y.gold, [x - 0.12 * s, py], [x, py - 0.26 * s], [x + 0.12 * s, py]);
      loom.poly(y.roof, [x - 0.045 * s, py], [x, py - 0.26 * s], [x + 0.045 * s, py]);
      loom.limb(y.bark, [[x, py - 0.36 * s], [x, py - 0.24 * s]], 0.008);
      loom.poly(y.cloud, [x, py - 0.37 * s], [x + 0.09 * s, py - 0.335 * s], [x, py - 0.3 * s]);
    }
    const horse = y.cloud;
    for (const [x0, x1, x2] of [[0.58, 0.5, 0.52], [0.98, 1.02, 0.97]]) loom.limb(y.shade, [[x0, 0.64], [x1, 0.76], [x2, 0.89]], 0.036, 0.02);
    loom.limb(horse, [[1.03, 0.52], [1.12, 0.6], [1.13, 0.74]], 0.03, 0.014);
    loom.oval(horse, 0.79, 0.58, 0.27, 0.12);
    loom.limb(horse, [[0.6, 0.54], [0.5, 0.4], [0.47, 0.32]], 0.09, 0.05);
    loom.limb(horse, [[0.47, 0.31], [0.35, 0.4]], 0.05, 0.03);
    loom.limb(y.dark, [[0.53, 0.26], [0.6, 0.38], [0.67, 0.47]], 0.02);
    loom.oval(y.dark, 0.445, 0.31, 0.013);
    for (const [x0, x1, x2] of [[0.62, 0.63, 0.61], [0.98, 0.93, 0.95]]) loom.limb(horse, [[x0, 0.62], [x1, 0.77], [x2, 0.9]], 0.042, 0.02);
    loom.poly(y.roof, [0.62, 0.46], [1.02, 0.47], [1.05, 0.7], [0.62, 0.7]);
    for (let i = 0; i < 4; i++) loom.oval(y.gold, 0.68 + i * 0.1, 0.665, 0.026);
    loom.limb(y.shade, [[0.8, 0.42], [0.72, 0.56], [0.7, 0.68]], 0.036, 0.024);
    loom.limb(y.water, [[0.8, 0.42], [0.79, 0.27]], 0.07, 0.06);
    loom.oval(y.stone, 0.78, 0.16, 0.062, 0.07);
    loom.rect(y.dark, 0.71, 0.145, 0.07, 0.02);
    loom.limb(y.roof, [[0.8, 0.09], [0.88, 0.07], [0.93, 0.13]], 0.024, 0.015);
    loom.limb(y.bark, [[0.13, 0.12], [1.05, 0.5]], 0.012);
    loom.poly(y.gold, [0.14, 0.09], [0.32, 0.16], [0.24, 0.26], [0.12, 0.16]);
    loom.limb(y.stone, [[0.8, 0.28], [0.72, 0.36]], 0.03);
    flowersAt(loom, y, [[0.3, 0.92], [0.76, 0.93], [1.16, 0.91], [1.3, 0.94]]);
  },
  (loom, y) => { // Dragon on its gold
    cloudAt(loom, y.cloud, 0.22, 0.16);
    loom.poly(y.shade, [0, 0.6], [0.16, 0.36], [0.32, 0.62], [0.3, 1], [0, 1]);
    loom.poly(y.shade, [1.1, 0.7], [1.3, 0.34], [1.5, 0.6], [1.5, 1], [1.1, 1]);
    loom.rect(y.lawn, 0, 0.84, 1.5, 0.3);
    const [body, wing] = [y.hill, y.roof];
    loom.poly(wing, [0.72, 0.5], [0.66, 0.14], [0.8, 0.22], [0.92, 0.08], [0.98, 0.22], [1.14, 0.18], [1.06, 0.36], [1.12, 0.48], [0.94, 0.56]);
    for (const [x, py] of [[0.68, 0.17], [0.91, 0.11], [1.11, 0.2]]) loom.limb(y.dark, [[0.8, 0.52], [x, py]], 0.009);
    loom.oval(y.gold, 0.76, 0.93, 0.5, 0.16);
    for (let i = 0; i < 12; i++) loom.oval(i % 3 ? y.cloud : y.roof, 0.36 + ((i * 7) % 12) * 0.072, 0.87 + (i % 3) * 0.045, 0.018, 0.014);
    loom.oval(body, 0.82, 0.64, 0.24, 0.16);
    loom.oval(y.gold, 0.74, 0.7, 0.13, 0.09);
    loom.limb(body, [[0.98, 0.68], [1.2, 0.74], [1.32, 0.62], [1.24, 0.5]], 0.07, 0.018);
    loom.poly(wing, [1.18, 0.52], [1.23, 0.4], [1.31, 0.49]);
    loom.limb(body, [[0.68, 0.6], [0.54, 0.5], [0.5, 0.34], [0.42, 0.29]], 0.085, 0.05);
    loom.limb(body, [[0.42, 0.29], [0.29, 0.34]], 0.056, 0.034);
    loom.oval(y.cloud, 0.4, 0.265, 0.019);
    loom.oval(y.dark, 0.275, 0.325, 0.011);
    loom.limb(y.gold, [[0.46, 0.25], [0.53, 0.16]], 0.016, 0.008);
    loom.limb(y.gold, [[0.43, 0.24], [0.46, 0.14]], 0.016, 0.008);
    for (const [x, py] of [[0.54, 0.38], [0.58, 0.48], [0.95, 0.51], [1.04, 0.62], [1.15, 0.67]]) loom.poly(wing, [x - 0.03, py + 0.03], [x + 0.03, py - 0.05], [x + 0.05, py + 0.04]);
    loom.limb(body, [[0.64, 0.7], [0.58, 0.8], [0.5, 0.82]], 0.045, 0.026);
    loom.limb(body, [[0.92, 0.72], [0.96, 0.82], [0.86, 0.84]], 0.06, 0.028);
    loom.limb(y.sun, [[0.24, 0.36], [0.14, 0.42], [0.08, 0.4]], 0.022, 0.034);
    loom.limb(y.roof, [[0.2, 0.39], [0.13, 0.42]], 0.012, 0.018);
  },
];

const TALL_SCENES: readonly Scene[] = [
  (loom, y) => { // Tree with birds and a fox
    loom.oval(y.hill, 0.35, 0.95, 0.5, 0.17);
    loom.limb(y.bark, [[0.35, 0.92], [0.34, 0.6], [0.36, 0.36]], 0.05, 0.03);
    loom.limb(y.bark, [[0.35, 0.56], [0.2, 0.42]], 0.024);
    loom.limb(y.bark, [[0.35, 0.5], [0.52, 0.38]], 0.024);
    for (const [x, py, r] of [[0.18, 0.36, 0.13], [0.53, 0.33, 0.13], [0.35, 0.2, 0.17], [0.35, 0.38, 0.1]]) loom.oval(y.leaf, x, py, r);
    for (const [x, py] of [[0.12, 0.33], [0.29, 0.14], [0.42, 0.26], [0.58, 0.36], [0.25, 0.4], [0.47, 0.14], [0.36, 0.38]]) loom.oval(y.roof, x, py, 0.026);
    for (const [x, py, color] of [[0.24, 0.27, y.gold], [0.53, 0.26, y.cloud], [0.42, 0.45, y.gold]] as const) {
      loom.oval(color, x, py, 0.05, 0.032);
      loom.oval(color, x - 0.045, py - 0.03, 0.024);
      loom.poly(color, [x + 0.03, py - 0.01], [x + 0.1, py + 0.02], [x + 0.03, py + 0.025]);
    }
    loom.oval(y.coat, 0.54, 0.83, 0.075, 0.045);
    loom.limb(y.coat, [[0.48, 0.8], [0.44, 0.76]], 0.034, 0.028);
    loom.poly(y.coat, [0.4, 0.75], [0.42, 0.68], [0.47, 0.73]);
    loom.limb(y.coat, [[0.6, 0.82], [0.66, 0.74]], 0.026, 0.032);
    loom.oval(y.cloud, 0.665, 0.72, 0.022);
    for (const x of [0.49, 0.59]) loom.limb(y.coat, [[x, 0.85], [x, 0.91]], 0.014);
    flowersAt(loom, y, [[0.1, 0.84], [0.2, 0.88], [0.27, 0.93], [0.42, 0.94], [0.12, 0.94]]);
  },
  (loom, y) => { // Lighthouse in the night
    loom.rect(y.water, 0, 0.78, 0.8, 0.3);
    loom.poly(y.sun, [0.37, 0.2], [0, 0.06], [0, 0.32]);
    loom.poly(y.sun, [0.37, 0.2], [0.8, 0.06], [0.8, 0.32]);
    loom.oval(y.shade, 0.36, 0.86, 0.26, 0.1);
    for (let i = 0; i < 5; i++) loom.poly(i % 2 ? y.roof : y.cloud, [0.28 - i * 0.011, 0.28 + i * 0.11], [0.45 + i * 0.011, 0.28 + i * 0.11], [0.461 + i * 0.011, 0.392 + i * 0.11], [0.269 - i * 0.011, 0.392 + i * 0.11]);
    loom.rect(y.dark, 0.24, 0.26, 0.25, 0.03);
    loom.rect(y.gold, 0.3, 0.15, 0.13, 0.11);
    loom.limb(y.dark, [[0.365, 0.15], [0.365, 0.26]], 0.008);
    loom.poly(y.roof, [0.26, 0.16], [0.365, 0.05], [0.47, 0.16]);
    for (const [x, py] of [[0.35, 0.45], [0.38, 0.66]]) loom.rect(y.dark, x - 0.02, py, 0.04, 0.05);
    for (let i = 0; i < 3; i++) for (let k = 0; k < 5; k++) loom.oval(y.foam, 0.03 + k * 0.18 + (i % 2) * 0.09, 0.84 + i * 0.06, 0.05, 0.012);
    loom.poly(y.bark, [0.05, 0.85], [0.24, 0.85], [0.2, 0.92], [0.09, 0.92]);
    loom.poly(y.cloud, [0.14, 0.84], [0.14, 0.68], [0.24, 0.84]);
  },
  (loom, y) => { // Lady with a dog
    loom.rect(y.lawn, 0, 0.84, 0.8, 0.2);
    for (const x of [0.07, 0.63]) {
      loom.rect(y.bark, x - 0.012, 0.5, 0.024, 0.36);
      loom.oval(y.leaf, x, 0.42, 0.075, 0.2);
    }
    loom.poly(y.roof, [0.29, 0.38], [0.41, 0.38], [0.54, 0.9], [0.17, 0.9]);
    loom.poly(y.gold, [0.33, 0.44], [0.37, 0.44], [0.43, 0.9], [0.29, 0.9]);
    loom.rect(y.gold, 0.17, 0.87, 0.37, 0.03);
    loom.limb(y.roof, [[0.4, 0.4], [0.48, 0.47], [0.45, 0.56]], 0.034, 0.05);
    loom.limb(y.roof, [[0.3, 0.4], [0.22, 0.48], [0.18, 0.42]], 0.034, 0.028);
    loom.oval(y.skin, 0.17, 0.39, 0.024);
    loom.oval(y.skin, 0.44, 0.61, 0.024);
    loom.limb(y.leaf, [[0.17, 0.42], [0.16, 0.28]], 0.008);
    loom.oval(y.cloud, 0.16, 0.26, 0.04);
    loom.oval(y.gold, 0.16, 0.26, 0.016);
    loom.limb(y.bark, [[0.4, 0.24], [0.43, 0.38]], 0.03, 0.02);
    loom.oval(y.skin, 0.35, 0.28, 0.062, 0.072);
    loom.poly(y.water, [0.3, 0.235], [0.42, 0.25], [0.45, 0.04]);
    loom.limb(y.cloud, [[0.45, 0.05], [0.55, 0.18], [0.54, 0.34]], 0.012, 0.03);
    loom.oval(y.dark, 0.33, 0.275, 0.011);
    loom.limb(y.roof, [[0.315, 0.315], [0.34, 0.32]], 0.008);
    loom.oval(y.cloud, 0.6, 0.86, 0.06, 0.04);
    loom.oval(y.cloud, 0.55, 0.79, 0.036);
    loom.poly(y.bark, [0.56, 0.77], [0.6, 0.77], [0.6, 0.84]);
    loom.oval(y.dark, 0.52, 0.8, 0.012);
    loom.limb(y.cloud, [[0.65, 0.84], [0.68, 0.77]], 0.012);
    flowersAt(loom, y, [[0.06, 0.9], [0.13, 0.93], [0.66, 0.94]]);
  },
  (loom, y) => { // Peacock on a wall
    loom.oval(y.sun, 0.56, 0.17, 0.08);
    loom.rect(y.stone, 0, 0.42, 0.8, 0.6);
    for (let i = 0; i < 5; i++) {
      loom.rect(y.shade, 0, 0.42 + i * 0.12, 0.8, 0.012);
      for (let k = 0; k < 4; k++) loom.rect(y.shade, 0.04 + k * 0.22 + (i % 2) * 0.11, 0.42 + i * 0.12, 0.012, 0.12);
    }
    loom.poly(y.leaf, [0.27, 0.36], [0.42, 0.34], [0.62, 0.92], [0.38, 0.98], [0.2, 0.9]);
    loom.oval(y.leaf, 0.4, 0.9, 0.22, 0.09);
    for (const [x, py] of [[0.36, 0.52], [0.31, 0.66], [0.44, 0.65], [0.27, 0.81], [0.4, 0.8], [0.53, 0.8], [0.34, 0.92], [0.48, 0.92]]) {
      loom.oval(y.gold, x, py, 0.045, 0.05);
      loom.oval(y.water, x, py + 0.006, 0.026, 0.03);
    }
    loom.oval(y.water, 0.33, 0.34, 0.11, 0.07);
    loom.limb(y.water, [[0.26, 0.32], [0.2, 0.22], [0.22, 0.13]], 0.05, 0.028);
    loom.oval(y.water, 0.21, 0.12, 0.038);
    loom.poly(y.gold, [0.18, 0.1], [0.11, 0.135], [0.18, 0.145]);
    loom.oval(y.cloud, 0.205, 0.115, 0.014);
    for (const x of [0.18, 0.22, 0.26]) {
      loom.limb(y.water, [[0.22, 0.09], [x, 0.04]], 0.006);
      loom.oval(y.gold, x, 0.035, 0.013);
    }
    for (const x of [0.31, 0.37]) loom.limb(y.bark, [[x, 0.39], [x, 0.43]], 0.01);
  },
];

// ── What the mice weave into the holes, from -1 to 1 ─────────

const IDEAS: readonly ((loom: Loom, y: Yarns, x: number, py: number, r: number) => void)[] = [
  (loom, y, x, py, r) => { // Cheese
    loom.poly(y.gold, [x - r * 0.75, py + r * 0.05], [x + r * 0.7, py - r * 0.5], [x + r * 0.7, py + r * 0.5], [x - r * 0.75, py + r * 0.5]);
    loom.limb(y.sun, [[x - r * 0.7, py + r * 0.05], [x + r * 0.68, py - r * 0.46]], r * 0.07);
    for (const [dx, dy, s] of [[-0.2, 0.25, 0.13], [0.25, 0.05, 0.15], [0.45, 0.33, 0.1], [0.08, 0.38, 0.08]]) loom.oval(y.bark, x + dx * r, py + dy * r, s * r);
  },
  (loom, y, x, py, r) => { // A mouse
    for (const side of [-1, 1]) {
      loom.oval(y.shade, x + side * r * 0.48, py - r * 0.4, r * 0.34);
      loom.oval(y.roof, x + side * r * 0.48, py - r * 0.4, r * 0.18);
    }
    loom.oval(y.shade, x, py + r * 0.1, r * 0.52, r * 0.5);
    for (const side of [-1, 1]) loom.oval(y.dark, x + side * r * 0.2, py, r * 0.08);
    loom.oval(y.roof, x, py + r * 0.28, r * 0.1);
  },
  (loom, y, x, py, r) => { // Flower
    for (let i = 0; i < 6; i++) loom.oval(i % 2 ? y.cloud : y.roof, x + Math.cos((i * TAU) / 6) * r * 0.44, py + Math.sin((i * TAU) / 6) * r * 0.44, r * 0.28);
    loom.oval(y.gold, x, py, r * 0.26);
  },
  (loom, y, x, py, r) => { // Stripes of whatever yarn was left
    [y.roof, y.gold, y.cloud, y.water, y.leaf, y.sun].forEach((color, i) => loom.rect(color, x - r * 1.2, py - r * 0.8 + i * r * 0.27, r * 2.4, r * 0.27));
  },
  (loom, y, x, py, r) => { // Cup of tea
    loom.oval(y.cloud, x + r * 0.42, py + r * 0.1, r * 0.26);
    loom.oval(y.water, x + r * 0.42, py + r * 0.1, r * 0.13);
    loom.poly(y.cloud, [x - r * 0.55, py - r * 0.2], [x + r * 0.45, py - r * 0.2], [x + r * 0.28, py + r * 0.5], [x - r * 0.38, py + r * 0.5]);
    loom.rect(y.roof, x - r * 0.5, py + r * 0.02, r * 0.88, r * 0.14);
    for (const dx of [-0.25, 0.1]) loom.limb(y.cloud, [[x + dx * r, py - r * 0.34], [x + (dx + 0.12) * r, py - r * 0.5], [x + dx * r, py - r * 0.7]], r * 0.05);
  },
];

// ── Mice, one unit tall, feet at y = 0, facing right ─────────

interface MouseWear {
  fur: string;
  belly: string;
  pink: string;
  top: string;
  extra: string;
  style: number;
}

interface MousePose {
  hip: Dot;
  neck: Dot;
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  nod?: number;
  tail?: readonly Dot[];
  asleep?: boolean;
}

function mouseWear(look: Look, dress: number, colors: readonly string[]): MouseWear {
  const [furRoll, topRoll, extraRoll, style] = rolls(forkRand(() => dress), 4);
  const furs = look.single ? [0.92, 0.62, 0.36].map((level) => toned(look, look.brights[0], level)) : hasWarmth(look.brights) ? ['#cfc6ba', '#a58d78', '#8b8a90', '#e9dcc6', '#7a5a48'] : [0.86, 0.6, 0.4].map((level) => lerpColor(look.ink, look.pale, level));
  const fur = pick(furs, furRoll);
  const top = distinct(fur, [toned(look, pick(colors, topRoll), 0.44), toned(look, pick(colors, topRoll + 0.37), 0.4), look.pale, look.ink], 95);
  return {
    fur,
    belly: light(look, fur, 0.55),
    pink: look.single ? light(look, fur, 0.45) : lerpColor(near(look, 355, 0.68), look.pale, 0.2),
    top,
    extra: distinct(top, [toned(look, pick(colors, extraRoll), 0.6), look.pale, toned(look, pick(colors, extraRoll + 0.5), 0.4)], 95),
    style: Math.floor(style * 6),
  };
}

function mouseHead(pen: Pen, wear: MouseWear, asleep = false) {
  const { fur, pink, extra, style } = wear;
  const ink = pen.look.ink;
  pen.ball(deep(pen.look, fur, 0.18), 0.02, -0.2, 0.115, 0.12);
  pen.disc(deep(pen.look, pink, 0.2), 0.03, -0.19, 0.07, 0.075);
  pen.blob(fur, [[-0.17, 0], [-0.09, -0.15], [0.08, -0.13], [0.2, -0.03], [0.28, 0.05], [0.2, 0.11], [0.04, 0.15], [-0.11, 0.12]]);
  pen.disc(wear.belly, 0.13, 0.075, 0.09, 0.05, 0.1);
  pen.ball(fur, -0.12, -0.15, 0.135, 0.14);
  pen.disc(pink, -0.11, -0.14, 0.085, 0.09);
  pen.ball(pink, 0.275, 0.035, 0.036, 0.032);
  if (asleep) pen.arc(ink, 0.022, 0.09, -0.02, 0.035, 0.2, 2.9);
  else {
    pen.disc(ink, 0.095, -0.025, 0.031, 0.036);
    pen.disc(pen.look.pale, 0.105, -0.038, 0.01);
  }
  pen.arc(ink, 0.016, 0.17, 0.06, 0.05, 0.5, 2.2);
  pen.line(ink, 0.008, [0.2, 0.05], [0.33, 0.12]);
  pen.line(ink, 0.008, [0.2, 0.065], [0.3, 0.17]);
  if (style === 1) { // A thimble makes a good helmet
    pen.poly(lerpColor(ink, pen.look.pale, 0.7), [[-0.06, -0.13], [-0.03, -0.32], [0.09, -0.31], [0.13, -0.09]]);
    pen.line(lerpColor(ink, pen.look.pale, 0.4), 0.018, [-0.06, -0.14], [0.13, -0.1]);
    for (const [x, y] of [[0, -0.26], [0.05, -0.25], [0.01, -0.2], [0.07, -0.19]]) pen.disc(lerpColor(ink, pen.look.pale, 0.4), x, y, 0.01);
  } else if (style === 2) { // Knitted cap
    pen.form(extra, (c) => {
      c.moveTo(-0.07, -0.12);
      c.quadraticCurveTo(-0.02, -0.32, 0.07, -0.26);
      c.quadraticCurveTo(0.16, -0.2, 0.15, -0.07);
      c.closePath();
    });
    pen.ball(pen.look.pale, 0.05, -0.29, 0.042);
  } else if (style === 3) { // Spectacles
    pen.disc(withAlpha(near(pen.look, 205, 0.75), 0.45), 0.1, -0.025, 0.062);
    pen.stroke(ink, 0.017, (c) => c.arc(0.1, -0.025, 0.062, 0, TAU));
    pen.line(ink, 0.015, [0.04, -0.03], [-0.05, -0.05]);
  } else if (style === 4) { // Bow
    pen.poly(extra, [[-0.02, -0.17], [-0.1, -0.28], [-0.14, -0.17]]);
    pen.poly(extra, [[-0.02, -0.17], [0.08, -0.27], [0.1, -0.15]]);
    pen.ball(extra, -0.02, -0.18, 0.03);
  }
}

function drawMouse(pen: Pen, wear: MouseWear, pose: MousePose) {
  const { fur, top, pink, belly } = wear;
  const { hip, neck, hands, feet, nod = 0, asleep } = pose;
  const back = deep(pen.look, fur, 0.2);
  pen.limb(pink, pose.tail ?? [[hip[0] - 0.12, hip[1] + 0.06], [hip[0] - 0.34, hip[1] + 0.12], [hip[0] - 0.42, hip[1] - 0.12], [hip[0] - 0.56, hip[1] - 0.16]], [0.026, 0.022, 0.018, 0.01]);
  const leg = (foot: Dot, color: string) => {
    pen.limb(color, [[hip[0], hip[1] + 0.06], elbow(hip, foot, 0.19, 0.19, -1), [foot[0], foot[1] - 0.04]], [0.085, 0.07, 0.04]);
    pen.ball(pink, foot[0] + 0.045, foot[1] - 0.03, 0.09, 0.035);
  };
  const shoulder: Dot = [neck[0], neck[1] + 0.09];
  const arm = (hand: Dot, sleeve: string, paw: string) => {
    const bend = elbow(shoulder, hand, 0.21, 0.21, 1);
    pen.limb(sleeve, [shoulder, bend, [mix(bend[0], hand[0], 0.7), mix(bend[1], hand[1], 0.7)]], [0.055, 0.05, 0.045]);
    pen.ball(paw, hand[0], hand[1], 0.045);
  };
  leg(feet[1], back);
  arm(hands[1], deep(pen.look, top, 0.25), back);
  const middle: Dot = [mix(hip[0], neck[0], 0.5) - 0.02, mix(hip[1], neck[1], 0.5)];
  pen.limb(fur, [hip, middle, neck], [0.17, 0.16, 0.08]);
  pen.limb(top, [[mix(hip[0], middle[0], 0.35), mix(hip[1], middle[1], 0.35)], middle, [neck[0], neck[1] + 0.03]], [0.168, 0.155, 0.095]);
  if (wear.style % 2) pen.limb(wear.extra, [[mix(hip[0], middle[0], 0.35) - 0.1, mix(hip[1], middle[1], 0.35)], [mix(hip[0], middle[0], 0.35) + 0.12, mix(hip[1], middle[1], 0.35) + 0.01]], [0.03, 0.03], 0);
  else pen.limb(wear.extra, [[neck[0] - 0.09, neck[1] + 0.03], [neck[0] + 0.02, neck[1] + 0.05], [neck[0] + 0.1, neck[1] + 0.02]], [0.034, 0.04, 0.034]);
  leg(feet[0], fur);
  pen.at(neck[0] + 0.02, neck[1] - 0.1, 1, (head) => mouseHead(head, wear, asleep), nod);
  arm(hands[0], top, belly);
}

// ── Yarn, spools and jumpers ─────────

const yarnBall = (pen: Pen, color: string, x: number, y: number, r: number) => {
  pen.ball(color, x, y, r);
  const line = deep(pen.look, color, 0.4);
  pen.clip((c) => c.arc(x, y, r, 0, TAU), () => {
    for (const k of [-0.5, 0, 0.5]) {
      pen.arc(line, r * 0.08, x - r * 1.1, y - r * (0.9 + k * 0.5), r * (1.5 + k), 0, 1.6);
      pen.arc(light(pen.look, color, 0.45), r * 0.08, x + r * 1.2, y - r * (0.5 + k * 0.3), r * (1.3 + k), 1.7, 3.3);
    }
  });
};

/** A wooden spool standing up */
const spool = (pen: Pen, color: string, x: number, y: number, s: number, full = 1) => {
  const wood = woodOf(pen.look);
  pen.box(wood, x - 0.05 * s, y - 0.4 * s, 0.1 * s, 0.36 * s);
  pen.box(color, x - (0.08 + 0.07 * full) * s, y - 0.36 * s, (0.16 + 0.14 * full) * s, 0.29 * s, 0.03 * s);
  for (let i = 1; i < 5; i++) pen.line(deep(pen.look, color, 0.35), 0.012 * s, [x - (0.07 + 0.07 * full) * s, y - 0.36 * s + i * 0.058 * s], [x + (0.07 + 0.07 * full) * s, y - 0.375 * s + i * 0.058 * s]);
  pen.box(wood, x - 0.18 * s, y - 0.07 * s, 0.36 * s, 0.07 * s, 0.02 * s);
  pen.box(wood, x - 0.18 * s, y - 0.43 * s, 0.36 * s, 0.07 * s, 0.02 * s);
};

const woodOf = (look: Look) => (look.single ? toned(look, look.brights[0], 0.56) : hasWarmth(look.brights) ? toned(look, '#b98a58', 0.6) : lerpColor(look.ink, look.pale, 0.6));

const jumper = (pen: Pen, color: string, trim: string, x: number, y: number, s: number, badge = 0) => pen.at(x, y, s, (cloth) => {
  cloth.poly(color, [[-0.17, 0], [0.17, 0], [0.4, 0.3], [0.3, 0.4], [0.19, 0.27], [0.19, 0.5], [-0.19, 0.5], [-0.19, 0.27], [-0.3, 0.4], [-0.4, 0.3]]);
  cloth.flat(trim, -0.19, 0.44, 0.38, 0.06);
  cloth.disc(deep(cloth.look, color, 0.5), 0, 0, 0.09, 0.05);
  if (badge) {
    cloth.poly(trim, [[-0.13, 0.38], [-0.13, 0.2], [-0.07, 0.2], [-0.07, 0.26], [0.07, 0.26], [0.07, 0.2], [0.13, 0.2], [0.13, 0.38]], 0);
  } else for (const y0 of [0.14, 0.26]) cloth.line(trim, 0.03, [-0.17, y0], [-0.085, y0 + 0.06], [0, y0], [0.085, y0 + 0.06], [0.17, y0]);
}, 0, false, pen.rim);

interface Task {
  wear: MouseWear;
  /** Thread that comes from the picture */
  yarn: string;
  more: readonly string[];
  roll: number;
}

type Job = (pen: Pen, task: Task) => void;

/** Work with the thread that comes down from the picture. `at` is where the thread arrives. */
const THREAD_JOBS: readonly { at: Dot; draw: Job }[] = [
  { at: [0.36, -0.5], draw: (pen, { wear, yarn }) => { // Pulls with all its might
    for (const [x, y, r] of [[-0.62, -0.05, 0.16], [-0.6, -0.09, 0.12], [-0.64, -0.12, 0.08]]) pen.stroke(yarn, 0.045, (c) => c.ellipse(x, y, r, r * 0.35, 0, 0, TAU));
    pen.curve(yarn, 0.045, [[0.36, -0.5], [0.12, -0.46], [-0.2, -0.34], [-0.46, -0.06]]);
    drawMouse(pen, wear, { hip: [-0.16, -0.3], neck: [-0.08, -0.6], hands: [[0.34, -0.5], [0.2, -0.48]], feet: [[0.14, 0], [0.26, 0]], nod: -0.2 });
  } },
  { at: [0.5, -0.62], draw: (pen, { wear, yarn }) => { // Winds a spool on a stand
    const wood = woodOf(pen.look);
    pen.limb(wood, [[0.36, 0], [0.5, -0.4], [0.64, 0]], [0.03, 0.035, 0.03]);
    pen.ball(wood, 0.5, -0.4, 0.27);
    pen.ball(yarn, 0.5, -0.4, 0.21);
    for (const r of [0.17, 0.13, 0.09]) pen.arc(deep(pen.look, yarn, 0.35), 0.014, 0.5, -0.4, r, 0.3, 5.6);
    pen.ball(wood, 0.5, -0.4, 0.05);
    pen.line(pen.look.ink, 0.045, [0.5, -0.4], [0.34, -0.5]);
    drawMouse(pen, wear, { hip: [-0.06, -0.26], neck: [0.02, -0.56], hands: [[0.34, -0.5], [0.24, -0.34]], feet: [[-0.06, 0], [0.12, 0]] });
  } },
  { at: [0.42, -0.42], draw: (pen, { wear, yarn, more }) => { // Knits a jumper out of the sky
    spool(pen, more[0], -0.05, 0, 0.62, 0.8);
    drawMouse(pen, wear, { hip: [-0.05, -0.38], neck: [0.02, -0.67], hands: [[0.28, -0.44], [0.36, -0.46]], feet: [[0.2, -0.04], [0.28, -0.02]] });
    jumper(pen, yarn, pen.look.pale, 0.42, -0.42, 0.62);
    for (const [a, b] of [[[0.2, -0.52], [0.56, -0.38]], [[0.2, -0.36], [0.58, -0.52]]] as const) {
      pen.line(pen.look.ink, 0.034, a, b);
      pen.line(lerpColor(pen.look.ink, pen.look.pale, 0.78), 0.018, a, b);
    }
    pen.ball(wear.belly, 0.26, -0.44, 0.046);
  } },
  { at: [0.27, -0.36], draw: (pen, { wear, yarn }) => { // Runs on a rolling spool
    const wood = woodOf(pen.look);
    pen.ball(wood, 0, -0.24, 0.24);
    pen.ball(yarn, 0, -0.24, 0.185);
    for (const r of [0.15, 0.11, 0.07]) pen.arc(deep(pen.look, yarn, 0.35), 0.014, 0, -0.24, r, 0.8, 6);
    pen.disc(pen.look.ink, 0, -0.24, 0.035);
    pen.at(0, -0.47, 0.86, (body) => drawMouse(body, wear, { hip: [-0.02, -0.32], neck: [0.05, -0.62], hands: [[0.34, -0.42], [-0.26, -0.6]], feet: [[0.14, 0], [-0.14, -0.05]], nod: -0.1 }));
  } },
];

const FLOOR_JOBS: readonly Job[] = [
  (pen, { wear, more }) => { // Carries a ball that is far too big
    yarnBall(pen, more[0], 0.06, -1.08, 0.26);
    drawMouse(pen, wear, { hip: [0, -0.28], neck: [0.03, -0.56], hands: [[-0.13, -0.9], [0.22, -0.88]], feet: [[0.14, 0], [-0.14, 0]], nod: 0.15 });
  },
  (pen, { wear, more }) => { // Tea break in front of the full spools
    spool(pen, more[1], 0.52, 0, 0.8);
    spool(pen, more[2 % more.length], 0.52, -0.34, 0.8);
    spool(pen, more[0], 0.84, 0, 0.8);
    drawMouse(pen, wear, { hip: [-0.04, -0.28], neck: [0, -0.58], hands: [[0.24, -0.56], [-0.04, -0.3]], feet: [[0.02, 0], [-0.12, 0]] });
    pen.form(pen.look.pale, (c) => {
      c.moveTo(0.18, -0.7);
      c.lineTo(0.38, -0.7);
      c.quadraticCurveTo(0.36, -0.54, 0.28, -0.54);
      c.quadraticCurveTo(0.2, -0.54, 0.18, -0.7);
    });
  },
  (pen, { wear, more }) => { // Asleep in the wool basket
    const wood = woodOf(pen.look);
    yarnBall(pen, more[0], -0.26, -0.36, 0.17);
    yarnBall(pen, more[1], 0.34, -0.34, 0.16);
    pen.at(0.02, -0.46, 1, (head) => mouseHead(head, wear, true), 0.35);
    pen.limb(more[2 % more.length], [[-0.3, -0.28], [0, -0.31], [0.34, -0.26]], [0.09, 0.1, 0.08]);
    pen.poly(wood, [[-0.46, -0.28], [0.52, -0.28], [0.42, 0], [-0.36, 0]]);
    for (let i = 0; i < 6; i++) pen.line(deep(pen.look, wood, 0.4), 0.02, [-0.4 + i * 0.16, -0.27], [-0.3 + i * 0.14, -0.01]);
    pen.line(deep(pen.look, wood, 0.4), 0.02, [-0.42, -0.14], [0.48, -0.14]);
    pen.limb(wear.pink, [[-0.4, -0.27], [-0.56, -0.16], [-0.52, -0.02], [-0.66, 0]], [0.022, 0.02, 0.016, 0.01]);
  },
  (pen, { wear, more }) => { // Got tangled up
    drawMouse(pen, wear, { hip: [0, -0.27], neck: [0.02, -0.57], hands: [[0.3, -0.42], [-0.24, -0.62]], feet: [[0.08, 0], [-0.1, 0]], nod: -0.25 });
    for (const [width, color] of [[0.062, deep(pen.look, more[0], 0.6)], [0.042, more[0]]] as const) pen.curve(color, width, [[-0.6, -0.03], [-0.34, -0.06], [-0.2, -0.36], [0.2, -0.46], [0.16, -0.3], [-0.2, -0.22], [-0.16, -0.12], [0.24, -0.2], [0.2, -0.05], [-0.1, -0.02], [0.3, -0.02], [0.5, -0.1], [0.62, -0.02]]);
    pen.curve(more[0], 0.042, [[-0.24, -0.62], [-0.2, -0.86], [0, -0.9], [0.06, -0.78]]);
  },
  (pen, { wear, more, roll }) => { // Shows the plan for the next picture
    drawMouse(pen, wear, { hip: [-0.1, -0.28], neck: [-0.07, -0.58], hands: [[0.2, -0.48], [0.14, -0.74]], feet: [[0, 0], [-0.18, 0]] });
    pen.box(pen.look.pale, 0.18, -0.84, 0.52, 0.5, 0.02);
    const own = more[0];
    if (roll < 0.5) {
      pen.poly(near(pen.look, 46, 0.72), [[0.25, -0.54], [0.62, -0.7], [0.62, -0.44], [0.25, -0.44]], 0.02);
      for (const [x, y] of [[0.4, -0.51], [0.54, -0.56], [0.52, -0.48]]) pen.disc(deep(pen.look, near(pen.look, 46, 0.72), 0.4), x, y, 0.026);
    } else {
      for (const side of [-1, 1]) pen.disc(own, 0.44 + side * 0.1, -0.69, 0.075);
      pen.disc(own, 0.44, -0.57, 0.12);
      for (const side of [-1, 1]) pen.disc(pen.look.pale, 0.44 + side * 0.045, -0.59, 0.018);
    }
    pen.ball(wear.belly, 0.2, -0.48, 0.046);
  },
  (pen, { wear, more }) => { // The sleeves came out a little long
    drawMouse(pen, { ...wear, top: more[0] }, { hip: [0, -0.28], neck: [0.02, -0.58], hands: [[0.2, -0.3], [-0.2, -0.3]], feet: [[0.1, 0], [-0.1, 0]] });
    jumper(pen, more[0], pen.look.pale, 0.02, -0.55, 0.84, 1);
    pen.limb(more[0], [[0.28, -0.26], [0.4, -0.12], [0.56, -0.05]], [0.06, 0.06, 0.055]);
    pen.limb(more[0], [[-0.24, -0.26], [-0.36, -0.12], [-0.5, -0.05]], [0.06, 0.06, 0.055]);
  },
  (pen, { wear, more }) => { // Sweeps the fluff together
    for (const [i, [x, y]] of ([[0.6, -0.04], [0.7, -0.09], [0.78, -0.03], [0.68, -0.02]] as const).entries()) pen.curve(more[i % more.length], 0.03, [[x - 0.07, y], [x, y - 0.07], [x + 0.06, y], [x, y + 0.02]]);
    pen.limb(woodOf(pen.look), [[0.06, -0.78], [0.44, -0.16]], [0.022, 0.022]);
    pen.poly(near(pen.look, 46, 0.66), [[0.36, -0.22], [0.48, -0.15], [0.56, 0], [0.3, 0]]);
    drawMouse(pen, wear, { hip: [-0.12, -0.28], neck: [-0.04, -0.57], hands: [[0.24, -0.46], [0.12, -0.66]], feet: [[0.02, 0], [-0.24, 0]] });
  },
  (pen, { wear }) => { // Scissors as tall as itself
    const steel = lerpColor(pen.look.ink, pen.look.pale, 0.76);
    const grip = near(pen.look, 8, 0.44);
    pen.poly(steel, [[0.32, -0.42], [0.4, -0.4], [0.42, -1.02]]);
    pen.poly(steel, [[0.4, -0.42], [0.32, -0.4], [0.28, -1.02]]);
    pen.limb(grip, [[0.33, -0.42], [0.42, -0.26]], [0.026, 0.03]);
    pen.limb(grip, [[0.39, -0.42], [0.3, -0.26]], [0.026, 0.03]);
    for (const x of [0.26, 0.46]) pen.form(grip, (c) => {
      c.ellipse(x, -0.13, 0.095, 0.13, 0, 0, TAU);
      c.ellipse(x, -0.13, 0.05, 0.08, 0, TAU, 0, true);
    });
    pen.disc(pen.look.ink, 0.36, -0.44, 0.022);
    drawMouse(pen, wear, { hip: [-0.1, -0.28], neck: [-0.06, -0.58], hands: [[0.32, -0.3], [0.28, -0.62]], feet: [[0, 0], [-0.18, 0]] });
  },
];

// scheme-mode: semantic — bg for the wall, foregrounds for yarn and mice
export const unravellingTapestryMice: PatternGenerator = {
  name: 'unravelling-tapestry-mice',
  displayName: 'Unravelling Tapestry Mice',
  description:
    'Old woven tapestries with a castle, a stag, a garden, a ship and a dragon come apart thread by thread. Mice pull the yarn, wind spools, knit jumpers from the sky, and weave the holes shut with cheese.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const threadSize = getParam(options, paramDefs, 'threadSize');
    const unravelling = getParam(options, paramDefs, 'unravelling');
    const mice = getParam(options, paramDefs, 'mice');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.56, 110);
    const [slideX, slideY, firstWide, firstTall, stepRoll, firstJob] = rolls(forkRand(rand), 6);
    const stride = pick([1, 5], stepRoll);
    const clothAt = forkPlaces(rand);
    const threadAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.01);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.42, 1.32];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.3 - down * 0.5];
    // Threads never get so thin that they melt into a plain picture
    const cell = Math.max(0.0145 * threadSize, (2.3 * Math.sqrt(threadSize)) / unit);

    const wall = night ? toned(look, bg, 0.1) : lerpColor(bg, look.single ? ink : near(look, 40, 0.7), look.single ? 0.12 : 0.24);
    const bright = (color: string, level: number) => toned(look, color, level);
    const colors = look.single ? [look.brights[0]] : look.brights;
    const wood = woodOf(look);
    const pinks = look.single ? 0.7 : 0.74;
    const orange = look.single ? near(look, 30, 0.42) : lerpColor(near(look, 46, 0.62), near(look, 8, 0.4), 0.5);
    const plain = look.single || !hasWarmth(look.brights);
    const yarns: Yarns = {
      air: near(look, 205, 0.6),
      cloud: toned(look, pale, 0.96),
      sun: near(look, 46, 0.84),
      hill: near(look, 130, 0.5),
      leaf: near(look, 140, 0.3),
      lawn: near(look, 100, 0.62),
      bark: hasWarmth(look.brights) && !look.single ? toned(look, '#6e4a33', 0.24) : lerpColor(ink, pale, 0.2),
      stone: toned(look, lerpColor(pale, near(look, 40, 0.7), 0.3), 0.86),
      shade: lerpColor(ink, toned(look, near(look, 215, 0.5), 0.6), 0.86),
      roof: near(look, 6, 0.42),
      gold: near(look, 46, 0.72),
      water: near(look, 210, 0.42),
      foam: near(look, 200, 0.74),
      coat: orange,
      skin: look.single ? toned(look, look.brights[0], 0.88) : hasWarmth(look.brights) ? '#e5ae86' : toned(look, pale, pinks),
      dark: toned(look, ink, 0.06),
      // Without warm colours, only the brightness tells the things apart
      ...(plain ? { sun: near(look, 46, 0.98), hill: near(look, 130, 0.5), leaf: near(look, 140, 0.2), lawn: near(look, 100, 0.62), stone: near(look, 215, 0.94), shade: near(look, 215, 0.5), roof: near(look, 6, 0.28), gold: near(look, 46, 0.86), water: near(look, 210, 0.36), foam: near(look, 200, 0.7), coat: near(look, 28, 0.32) } : {}),
    };
    const airs = plain ? [0.76, 0.84, 0.7, 0.14, 0.8].map((level) => near(look, 205, level)) : [yarns.air, near(look, 46, 0.88), near(look, 205, 0.78), toned(look, near(look, 225, 0.24), 0.22), near(look, 12, 0.74)];

    pen.flat(wall, -halfX, -halfY, halfX * 2, halfY * 2);
    const front: (() => void)[] = [];

    /** One hanging picture with its left upper corner at x, y */
    const hang = (row: number, col: number, x: number, y: number, wide: number, high: number, scenes: readonly Scene[], number: number) => {
      const [mirrorRoll, airRoll, sideRoll, amount, noiseRoll, ideaRoll, spotRoll, borderRoll, ...more] = rolls(clothAt(row, col), 12);
      const cols = Math.round(wide / cell);
      const rows = Math.round(high / cell);
      const [w, h] = [cols * cell, rows * cell];
      const loom = new Loom(cols, rows, cell, mirrorRoll < 0.5);
      const tall = wide < high;
      const air = airs[tall && number === 1 ? 3 : Math.floor(airRoll * (tall ? 3 : 5) * 0.999)];
      const own: Yarns = plain ? yarns : lightness(air) < 0.08 ? { ...yarns, hill: near(look, 130, 0.46), leaf: near(look, 140, 0.36), bark: lerpColor(yarns.bark, pale, 0.24) } : lightness(air) > 0.5 ? { ...yarns, stone: toned(look, yarns.shade, 0.72), shade: toned(look, yarns.shade, 0.5), sun: orange } : yarns;
      loom.cells.fill(loom.id(air));
      scenes[number](loom, own);

      // The border: a line, a row of diamonds, a line
      const thick = Math.max(3, Math.round(0.062 / cell));
      const [band, bead] = [bright(pick(colors, borderRoll), look.single ? 0.3 : 0.34), near(look, 46, 0.76)];
      const ids = [loom.id(yarns.dark), loom.id(band), loom.id(distinct(band, [bead, pale], 90))];
      const [repeat, reach] = [Math.max(4, thick + 1), (thick - 2) / 2];
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const edge = Math.min(r, c, rows - 1 - r, cols - 1 - c);
        if (edge >= thick) continue;
        const along = edge === Math.min(r, rows - 1 - r) ? c : r;
        const part = Math.abs((along % repeat) - repeat / 2) + Math.abs(edge - reach - 0.5);
        loom.cells[r * cols + c] = edge === thick - 1 || edge === 0 ? ids[edge ? 2 : 0] : ids[part < reach * 0.9 ? 2 : 1];
      }
      loom.before.set(loom.cells);

      // Where it comes undone: from a lower corner, from below, or from the side, never in straight lines
      const share = unravelling * mix(0.62, 1.12, amount);
      const right = sideRoll < 0.5;
      const patched = !tall && spotRoll < 0.62;
      const wayRoll = (sideRoll * 2) % 1;
      const way = tall ? 1 : Math.floor(wayRoll * (patched ? 2 : 3));
      const wave = (t: number, k: number) => Math.sin(t * (3.1 + k) + noiseRoll * 40 + k * 2) * 0.5 + Math.sin(t * (7.3 + k * 2) + noiseRoll * 90) * 0.3;
      const fray = rolls(forkRand(() => noiseRoll), rows);
      const gone = (c: number, r: number) => {
        const [u, v] = [right ? c / cols : 1 - c / cols, r / rows];
        const rag = (fray[r] - 0.5) * 0.09;
        if (way === 0) return u * 0.62 + v * 0.68 + wave(v, 1) * 0.07 + rag > 1.3 - share * 0.72;
        if (way === 1) return v + wave(u * 1.6, 2) * 0.09 + Math.abs(u - 0.5) * 0.06 * (r % 2) > 1.02 - share * (tall ? 0.52 : 0.44);
        return u + wave(v * 1.4, 3) * 0.1 + rag > 1.02 - share * 0.5;
      };
      // The heads of the animals are on the left before mirroring, so new ideas go to the other side.
      // A hole that is woven shut with a new idea, and one to look through
      const patch = { x: (loom.mirror ? 0.27 : 0.73) * w, y: h * 0.33 + (noiseRoll - 0.5) * 0.06, r: 0.215 };
      const peep = { x: (right ? 0.24 : 0.76) * w, y: h * 0.66, r: 0.11 };
      const peeping = !patched && more[0] < 0.75 && !tall;
      if (patched) {
        const inside = (c: number, r: number) => Math.hypot(((c + 0.5) * cell - patch.x) / 1.15, (r + 0.5) * cell - patch.y) < patch.r * (1 + (fray[r] - 0.5) * 0.22);
        const old = loom.cells.slice();
        const ground = distinct(air, [near(look, 6, 0.44), near(look, 205, 0.4), pale], 110);
        const cloth = new Loom(cols, rows, cell, false);
        cloth.colors.push(...loom.colors);
        cloth.cells.fill(cloth.id(ground));
        IDEAS[Math.floor(ideaRoll * IDEAS.length)](cloth, { ...yarns, roof: distinct(ground, [yarns.roof, yarns.gold], 80), water: distinct(ground, [yarns.water, yarns.gold], 80) }, patch.x, patch.y - patch.r * 0.12, patch.r * 0.92);
        loom.colors.splice(0, loom.colors.length, ...cloth.colors);
        for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (inside(c, r)) loom.cells[r * cols + c] = (r + 0.5) * cell > patch.y + patch.r * 0.6 ? BARE : cloth.cells[r * cols + c];
        loom.before.set(old);
      }
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        if (gone(c, r) || (peeping && Math.hypot((c + 0.5) * cell - peep.x, ((r + 0.5) * cell - peep.y) * 1.1) < peep.r * (1 + (fray[r] - 0.5) * 0.3))) loom.cells[r * cols + c] = BARE;
      }

      // The wall behind kept its colour, so the picture leaves a darker field when it goes
      pen.flat(withAlpha(ink, night ? 0.4 : 0.2), x + 0.025, y + 0.03, w, h);
      pen.flat(deep(look, wall, night ? 0.5 : 0.34), x, y, w, h);

      // Bare warp
      const warp = toned(look, lerpColor(pale, near(look, 40, 0.8), 0.18), night ? 0.8 : 0.93);
      const lines = (c: Ctx) => {
        for (let col2 = 0; col2 < cols; col2++) {
          let from = -1;
          for (let r = 0; r <= rows; r++) {
            const bare = r < rows && loom.cells[r * cols + col2] === BARE;
            if (bare && from < 0) from = r;
            if (!bare && from >= 0) {
              const cx = x + (col2 + 0.5) * cell;
              const open = r === rows;
              const lean = open ? Math.sin(col2 * 0.7 + noiseRoll * 9) * cell * 0.9 : 0;
              c.moveTo(cx, y + from * cell);
              c.quadraticCurveTo(cx - lean * 0.4, y + ((from + r) / 2) * cell, cx + lean, y + r * cell + (open ? (Math.sin(col2 * 2.3) + 1) * 0.012 : 0));
              from = -1;
            }
          }
        }
      };
      pen.stroke(deep(look, warp, 0.62), cell * 0.62, lines);
      pen.stroke(warp, cell * 0.4, lines);

      // Weft: one short band for every stretch of a colour
      loom.colors.forEach((color, id) => {
        pen.form(color, (c) => {
          for (let r = 0; r < rows; r++) {
            let from = -1;
            for (let col2 = 0; col2 <= cols; col2++) {
              const same = col2 < cols && loom.cells[r * cols + col2] === id;
              if (same && from < 0) from = col2;
              if (!same && from >= 0) {
                c.rect(x + from * cell - 0.0006, y + r * cell - 0.0006, (col2 - from) * cell + 0.0012, cell + 0.0012);
                from = -1;
              }
            }
          }
        }, 0);
      });

      // Over and under, and the thread that ends where the picture does
      const ends: { col: number; row: number; to: number; run: number }[] = [];
      const seams: [number, number, number][] = [];
      for (let r = 0; r < rows; r++) {
        let from = -1;
        for (let col2 = 0; col2 <= cols; col2++) {
          const woven = col2 < cols && loom.cells[r * cols + col2] !== BARE;
          if (woven && from < 0) {
            from = col2;
            if (col2 > 0) ends.push({ col: col2, row: r, to: -1, run: col2 });
          }
          if (!woven && from >= 0) {
            seams.push([r, from, col2]);
            if (col2 < cols) ends.push({ col: col2, row: r, to: 1, run: cols - col2 });
            from = -1;
          }
        }
      }
      if (cell * unit > 2.6) {
        ctx.save();
        ctx.lineCap = 'butt';
        for (const [parity, color, lift] of [[0, withAlpha(ink, 0.26), 0.86], [1, withAlpha(ink, 0.26), 0.86], [0, withAlpha(pale, 0.2), 0.36], [1, withAlpha(pale, 0.2), 0.36]] as const) {
          ctx.strokeStyle = color;
          ctx.lineWidth = cell * (lift > 0.5 ? 0.28 : 0.34);
          ctx.setLineDash([cell * 0.78, cell * 1.22]);
          ctx.lineDashOffset = (parity ? cell : 0) + (lift > 0.5 ? cell : 0);
          ctx.beginPath();
          for (const [r, from, to] of seams) if ((r + from) % 2 === parity) {
            ctx.moveTo(x + from * cell, y + (r + lift) * cell);
            ctx.lineTo(x + to * cell, y + (r + lift) * cell);
          }
          ctx.stroke();
        }
        ctx.restore();
      }

      // Loose ends in the colour that the picture had there
      const colorBefore = ({ col: c, row: r, to }: { col: number; row: number; to: number }) => loom.colors[loom.before[r * cols + Math.max(0, Math.min(cols - 1, c + to * 2))]];
      const curl = rolls(forkRand(() => ideaRoll), ends.length * 2 + 2);
      const every = Math.max(1, Math.round(0.02 / cell));
      ends.forEach(({ col: c, row: r, to, run }, i) => {
        if (r % every || run < 4 || curl[i * 2] < 0.12) return;
        const long = Math.min(run * cell, 0.13 + curl[i * 2] * 0.2);
        const color = colorBefore({ col: c, row: r, to });
        const [sx, sy] = [x + c * cell, y + (r + 0.5) * cell];
        const bow = 0.022 + curl[i * 2 + 1] * 0.022;
        const [ex, ey] = [sx + to * long * 0.62, sy + long * (0.34 + curl[i * 2 + 1] * 0.5)];
        const points: Dot[] = [[sx - to * cell, sy], [sx + to * long * 0.3, sy + long * 0.03], [ex - to * bow * 0.1, ey - bow * 1.7]];
        // Yarn remembers the weave and rolls up at its end
        for (let k = 0; k < 8; k++) {
          const [angle, reach] = [-0.3 + k * 0.78, bow * (1 - k * 0.085)];
          points.push([ex + to * Math.cos(angle) * reach, ey + Math.sin(angle) * reach]);
        }
        pen.curve(deep(look, color, 0.62), cell * 0.95 + 0.004, points);
        pen.curve(color, cell * 0.85, points);
      });

      // Rod and loops
      for (let i = 0; i < Math.round(w / 0.16); i++) pen.box(band, x + ((i + 0.5) * w) / Math.round(w / 0.16) - 0.022, y - 0.055, 0.044, 0.062, 0.006);
      pen.box(wood, x - 0.07, y - 0.05, w + 0.14, 0.03, 0.015);
      for (const bx of [x - 0.075, x + w + 0.075]) pen.ball(wood, bx, y - 0.035, 0.03);

      /** A place on the edge of the picture, near a height and if wanted near a side or in the sky */
      const edgeNear = (level: number, side?: number, sky = false) => {
        const far = (end: (typeof ends)[number]) => Math.abs(end.row / rows - level) + (side === undefined ? 0 : Math.abs(end.col / cols - side) * 2) + (sky && colorBefore(end) !== air ? 0.35 : 0);
        const best = ends.reduce<(typeof ends)[number] | undefined>((a, b) => (!a || far(b) < far(a) ? b : a), undefined);
        if (!best) return { x: x + w * 0.5, y: y + h * 0.8, color: air };
        return { x: x + best.col * cell, y: y + (best.row + 0.5) * cell, color: colorBefore(best) };
      };
      return { w, h, right, way, air, mirror: loom.mirror, patch: patched ? { ...patch, x: x + patch.x, y: y + patch.y } : undefined, peep: peeping ? { ...peep, x: x + peep.x, y: y + peep.y } : undefined, edgeNear };
    };

    const tallMouse = 0.3;
    const thread = (color: string, ...points: Dot[]) => {
      pen.curve(deep(look, color, 0.62), 0.021, points);
      pen.curve(color, 0.014, points);
    };

    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down); row++) {
      const top = offY + row * down;
      const floor = top + 1.2;
      if (top > halfY + 0.1 || floor + 0.2 < -halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.46;
      // Wainscot and floor
      for (let i = Math.floor((-halfX - shift) / 0.4) - 1; i * 0.4 + shift < halfX; i++) for (const lane of [0, 1, 2]) pen.line(deep(look, wall, night ? 0.3 : 0.09), 0.01, [shift + (i + (lane % 2) * 0.5) * 0.4, top + lane * 0.4], [shift + (i + (lane % 2) * 0.5) * 0.4, top + lane * 0.4 + 0.4]);
      for (const lane of [0, 1, 2]) pen.line(deep(look, wall, night ? 0.3 : 0.09), 0.01, [-halfX, top + lane * 0.4], [halfX, top + lane * 0.4]);
      pen.flat(deep(look, wood, 0.25), -halfX, floor - 0.035, halfX * 2, 0.155);
      pen.flat(light(look, wood, 0.12), -halfX, floor - 0.035, halfX * 2, 0.07);
      pen.flat(deep(look, wood, 0.6), -halfX, floor + 0.108, halfX * 2, 0.014);

      for (let col = Math.floor((-halfX - shift) / across) - 1; col <= Math.ceil((halfX - shift) / across); col++) {
        const x0 = shift + col * across;
        if (x0 > halfX + 0.2 || x0 + across < -halfX - 0.2) continue;
        const serial = col + row * 2;
        const lots = rolls(crewAt(row, col), 40);
        const flip = lots[0] < 0.5;
        const [wideX, tallX] = flip ? [x0 + 0.84, x0 + 0.02] : [x0 + 0.02, x0 + 1.62];
        const big = hang(row, col * 2, wideX, top + 0.1, 1.46, 1.0, WIDE_SCENES, wrap(serial * stride + Math.floor(firstWide * WIDE_SCENES.length), WIDE_SCENES.length));
        const slim = hang(row, col * 2 + 1, tallX, top + 0.13, 0.7, 0.92, TALL_SCENES, wrap(serial + Math.floor(firstTall * TALL_SCENES.length), TALL_SCENES.length));

        // On the floor: two with a thread from the big picture, two others
        const crew = (slot: number, x: number, connected: boolean, source: typeof big, level: number) => {
          const [there, dress, side, more, tone] = lots.slice(1 + slot * 5, 6 + slot * 5);
          if (slot && there > mice) return;
          const job = wrap(serial * 3 + slot + Math.floor(firstJob * 8), connected ? THREAD_JOBS.length : FLOOR_JOBS.length);
          const edge = source.edgeNear(level, undefined, connected && job === 2);
          const start = Math.floor(tone * colors.length);
          const task: Task = {
            wear: mouseWear(look, dress, colors),
            yarn: edge.color,
            more: [0, 1, 2].map((i) => bright(colors[(start + i) % colors.length], look.single ? [0.42, 0.7, 0.26][i] : 0.5)),
            roll: more,
          };
          const px = x + (side - 0.5) * 0.12;
          const y = floor + 0.01 + more * 0.03;
          front.push(() => {
            const mirror = connected ? edge.x < px : side < 0.5;
            pen.disc(withAlpha(ink, 0.24), px, y, 0.14, 0.022);
            if (connected) {
              const [ax, ay] = THREAD_JOBS[job].at;
              const [hx, hy] = [px + (mirror ? -ax : ax) * tallMouse, y + ay * tallMouse];
              thread(edge.color, [edge.x, edge.y], [mix(edge.x, hx, 0.5), mix(edge.y, hy, 0.55) + (job ? 0.05 : 0.005)], [hx, hy]);
            }
            pen.at(px, y, tallMouse, (body) => (connected ? THREAD_JOBS[job].draw : FLOOR_JOBS[job])(body, task), 0, mirror, 0.026);
          });
        };
        const under = big.right ? [0.98, 0.46] : [0.48, 1.0];
        crew(0, wideX + under[0], true, big, 0.55);
        crew(1, wideX + under[1], (lots[36] < 0.5), big, 0.82);
        crew(2, wideX + (big.right ? 0.1 : 1.36), false, big, 0.8);
        crew(3, tallX + 0.38, lots[37] < 0.4, slim, 0.9);

        // On the cloth
        const [weave, dressA, peek, dressB, climb, dressC, swing] = lots.slice(24, 31);
        const { patch, peep } = big;
        if (patch && weave < mice) front.push(() => {
          const wear = mouseWear(look, dressA, colors);
          const side = big.mirror ? -1 : 1;
          const [sx, sy] = [patch.x + side * (patch.r * 1.15 + 0.07), patch.y + patch.r * 0.9];
          for (const dx of [-0.1, 0.1]) thread(toned(look, pale, 0.8), [sx + dx, top + 0.05], [sx + dx, sy]);
          pen.box(wood, sx - 0.135, sy, 0.27, 0.026, 0.008);
          pen.at(sx, sy, 0.27, (body) => {
            drawMouse(body, wear, { hip: [-0.06, -0.26], neck: [0.02, -0.55], hands: [[0.34, -0.46], [0.16, -0.76]], feet: [[0.04, 0], [-0.14, 0]] });
            const steel = lerpColor(ink, pale, 0.8);
            body.line(ink, 0.05, [0.16, -0.38], [0.72, -0.6]);
            body.line(steel, 0.03, [0.16, -0.38], [0.72, -0.6]);
            body.curve(near(look, 46, 0.7), 0.035, [[0.17, -0.38], [0.02, -0.16], [0.3, -0.06], [0.5, -0.2], [0.7, -0.04]]);
            body.ball(wear.belly, 0.34, -0.46, 0.046);
          }, 0, side > 0, 0.026);
        });
        if (peep && peek < mice) front.push(() => {
          const wear = mouseWear(look, dressB, colors);
          pen.clip((c) => {
            c.rect(peep.x - 0.3, peep.y - 0.4, 0.6, 0.4 + peep.r * 0.72);
          }, () => pen.at(peep.x - 0.01, peep.y + 0.015, 0.34, (head) => {
            head.limb(wear.top, [[-0.04, 0.12], [-0.05, 0.4]], [0.11, 0.18]);
            mouseHead(head, wear);
          }, 0, big.right, 0.026));
          for (const dx of [-0.07, 0.07]) pen.ball(wear.belly, peep.x + dx, peep.y + peep.r * 0.72, 0.018, 0.022);
        });
        if (climb < mice) front.push(() => {
          const wear = mouseWear(look, dressC, colors);
          const edge = big.edgeNear(big.way === 1 ? 0.6 : 0.36, big.way === 1 ? 0.5 : undefined);
          const out = big.right ? 1 : -1;
          const aside = big.way === 1 ? 0 : out;
          if (swing < 0.5) { // Swings on a loose thread
            const [hx, hy] = [Math.max(wideX + 0.12, Math.min(wideX + big.w - 0.12, edge.x + aside * 0.17)), Math.min(edge.y + 0.12, floor - 0.42)];
            thread(edge.color, [edge.x, edge.y], [mix(edge.x, hx, 0.55), edge.y + 0.0], [hx, hy], [hx + out * 0.03, hy + 0.2], [hx + out * 0.09, hy + 0.27]);
            pen.at(hx, hy + 0.2, 0.26, (body) => drawMouse(body, wear, { hip: [-0.1, -0.24], neck: [-0.05, -0.53], hands: [[0.02, -0.76], [0.02, -0.6]], feet: [[0.2, -0.16], [0.14, -0.02]], tail: [[-0.2, -0.18], [-0.32, 0.02], [-0.28, 0.2], [-0.4, 0.28]] }), 0.2 * out, out < 0, 0.026);
          } else { // Climbs up the bare warp with a needle on its back
            const [hx, hy] = [Math.max(wideX + 0.12, Math.min(wideX + big.w - 0.12, edge.x + aside * 0.13)), Math.min(edge.y + 0.2, floor - 0.38)];
            pen.at(hx, hy + 0.2, 0.26, (body) => {
              body.line(ink, 0.05, [-0.42, -0.12], [0.02, -0.98]);
              body.line(lerpColor(ink, pale, 0.8), 0.03, [-0.42, -0.12], [0.02, -0.98]);
              drawMouse(body, wear, { hip: [-0.12, -0.26], neck: [-0.05, -0.55], hands: [[0.12, -0.86], [0.12, -0.56]], feet: [[0.08, -0.08], [0.06, 0.06]], nod: -0.5, tail: [[-0.2, -0.2], [-0.3, 0.04], [-0.22, 0.2], [-0.34, 0.3]] });
            }, 0, out > 0, 0.026);
          }
        });
      }
    }
    for (const draw of front) draw();
    ctx.restore();
  },
};
