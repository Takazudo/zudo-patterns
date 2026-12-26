import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'noteSize', label: 'Note Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'engraving', label: 'Engraving (light to rich)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'wear', label: 'Wear (crisp to creased)', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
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

// ── Printing plates: everything is made of lines that swell in the shade. ─────────

type Trace = (ctx: Ctx) => void;
type Box = readonly [number, number, number, number];
type Tone = (x: number, y: number) => number;

interface Inks {
  /** The dark ink of the engraving */
  line: string;
  paper: string;
  /** The coloured ink of the ornaments */
  lace: string;
  second: string;
  seal: string;
}

class Plate {
  constructor(
    readonly ctx: Ctx,
    readonly inks: Inks,
    /** Pixels per unit */
    readonly pixel: number,
    /** Between two lines, in units */
    readonly gap: number,
    readonly rich: number,
  ) {}
  at(x: number, y: number, size: number, draw: (plate: Plate) => void, turn = 0, mirror = false) {
    const { ctx, inks, pixel, gap, rich } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Plate(ctx, inks, pixel * size, gap / size, rich));
    ctx.restore();
  }
  /** A shape on clean paper, filled with lines at `angle` that bend by `bow` */
  cut(trace: Trace, [x0, y0, x1, y1]: Box, tone: Tone | number, angle = 0, bow = 0, outline = 0.02) {
    const { ctx, inks, gap, rich, pixel } = this;
    const shade = typeof tone === 'number' ? () => tone : tone;
    ctx.beginPath();
    trace(ctx);
    if (outline > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(outline * 2, 1.2 / pixel);
      ctx.strokeStyle = inks.line;
      ctx.stroke();
    }
    const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
    const reach = Math.hypot(x1 - x0, y1 - y0) / 2;
    if (reach < gap * 2.4) {
      ctx.fillStyle = lerpColor(inks.paper, inks.line, Math.min(0.9, shade(cx, cy)));
      ctx.fill();
      return;
    }
    ctx.fillStyle = inks.paper;
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.fillStyle = inks.line;
    ctx.beginPath();
    const [ux, uy] = [Math.cos(angle), Math.sin(angle)];
    const [halfAlong, halfAcross] = [Math.abs(ux) * (x1 - x0) / 2 + Math.abs(uy) * (y1 - y0) / 2, Math.abs(uy) * (x1 - x0) / 2 + Math.abs(ux) * (y1 - y0) / 2];
    const steps = Math.max(5, Math.min(26, Math.ceil(halfAlong * 2 / (gap * 2.6))));
    const lift = Math.abs(bow) * halfAlong;
    const across = halfAcross + lift;
    const start = Math.ceil(-across / gap);
    for (let k = start; k * gap <= across; k++) {
      const upper: Dot[] = [];
      const lower: Dot[] = [];
      for (let i = 0; i <= steps; i++) {
        const s = (i / steps) * 2 - 1;
        const t = k * gap + bow * halfAlong * (s * s - 0.4);
        const [x, y] = [cx + s * halfAlong * ux - t * uy, cy + s * halfAlong * uy + t * ux];
        const w = gap * 0.5 * Math.max(0.1, Math.min(0.94, shade(x, y) * (0.7 + rich * 0.4)));
        upper.push([x + uy * w, y - ux * w]);
        lower.push([x - uy * w, y + ux * w]);
      }
      upper.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      for (let i = steps; i >= 0; i--) ctx.lineTo(...lower[i]);
      ctx.closePath();
    }
    ctx.fill();
    ctx.restore();
  }
  /** Round things: light from the upper left */
  ball(x: number, y: number, rx: number, ry: number, base: number, angle = 0, bow = 0.3, turn = 0) {
    this.cut((c) => c.ellipse(x, y, rx, ry, turn, 0, TAU), [x - Math.max(rx, turn ? ry : 0), y - Math.max(ry, turn ? rx : 0), x + Math.max(rx, turn ? ry : 0), y + Math.max(ry, turn ? rx : 0)], (px, py) => base + 0.3 * ((px - x) / rx + (py - y) / ry) * 0.7, angle, bow);
  }
  blob(points: readonly Dot[], base: number, angle = 0, bow = 0, outline?: number) {
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    const box: Box = [Math.min(...xs) - 0.03, Math.min(...ys) - 0.03, Math.max(...xs) + 0.03, Math.max(...ys) + 0.03];
    const [cx, cy, rx, ry] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2, (box[2] - box[0]) / 2, (box[3] - box[1]) / 2];
    this.cut((c) => traceSmooth(c, points), box, (x, y) => base + 0.22 * ((x - cx) / rx + (y - cy) / ry), angle, bow, outline);
  }
  solid(trace: Trace, color = this.inks.line) {
    const { ctx } = this;
    ctx.beginPath();
    trace(ctx);
    ctx.fillStyle = color;
    ctx.fill();
  }
  dot(x: number, y: number, rx: number, ry = rx, color = this.inks.line) {
    this.solid((c) => c.ellipse(x, y, rx, ry, 0, 0, TAU), color);
  }
  stroke(width: number, trace: Trace, color = this.inks.line) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.6 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Long wavy lines: plain joins, because round ones take most of the time */
  wire(width: number, points: (add: (x: number, y: number) => void) => void, color = this.inks.line) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.6 / this.pixel);
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'bevel';
    ctx.beginPath();
    points((x, y) => ctx.lineTo(x, y));
    ctx.stroke();
  }
  line(width: number, points: readonly Dot[], color?: string) {
    this.stroke(width, (c) => (points.length > 2 ? traceSmooth(c, points, false) : points.forEach(([x, y]) => c.lineTo(x, y))), color);
  }
  /** An eye that looks at you */
  eye(x: number, y: number, r: number, shut = false) {
    if (shut) {
      this.stroke(r * 0.5, (c) => c.arc(x, y - r * 0.3, r, 0.15, Math.PI - 0.15));
      return;
    }
    this.dot(x, y, r * 1.25, r * 1.1, this.inks.paper);
    this.dot(x, y, r * 0.86, r * 0.92);
    this.dot(x - r * 0.28, y - r * 0.32, r * 0.28, r * 0.28, this.inks.paper);
  }
}

// ── The portraits: head and shoulders in an oval, 0.8 wide and 1 high from its middle ─────────

/** Shoulders in a coat */
function coat(p: Plate, base: number, top = 0.5, wide = 0.82) {
  p.cut((c) => {
    c.moveTo(-wide, 1.1);
    c.bezierCurveTo(-wide * 0.98, top + 0.18, -0.42, top + 0.08, -0.2, top);
    c.lineTo(0.2, top);
    c.bezierCurveTo(0.42, top + 0.08, wide * 0.98, top + 0.18, wide, 1.1);
    c.closePath();
  }, [-wide, top, wide, 1.1], (x, y) => base + x * 0.2 + (y - top) * 0.1, 0.25, 0.12);
}
const lapels = (p: Plate, base: number) => {
  for (const side of [-1, 1]) p.cut((c) => {
    c.moveTo(side * 0.18, 0.5);
    c.lineTo(side * 0.44, 0.62);
    c.lineTo(side * 0.34, 0.78);
    c.lineTo(side * 0.02, 1.1);
    c.lineTo(0, 0.82);
    c.closePath();
  }, [side > 0 ? 0 : -0.44, 0.5, side > 0 ? 0.44 : 0, 1.1], base, side * 0.9);
};
const medal = (p: Plate, x: number, y: number, r: number) => {
  p.cut((c) => { c.moveTo(x - r * 0.7, y - r * 2.4); c.lineTo(x + r * 0.7, y - r * 2.4); c.lineTo(x + r * 0.35, y - r * 0.7); c.lineTo(x - r * 0.35, y - r * 0.7); c.closePath(); }, [x - r, y - r * 2.4, x + r, y - r * 0.7], 0.5, Math.PI / 2);
  p.solid((c) => { for (let i = 0; i < 16; i++) c.lineTo(...polar(i % 2 ? r * 0.78 : r * 1.1, (i / 16) * TAU, x, y)); c.closePath(); });
  p.dot(x, y, r * 0.66, r * 0.66, p.inks.seal);
  p.dot(x, y, r * 0.24, r * 0.24, p.inks.paper);
};
const whiskers = (p: Plate, y: number, x0: number, x1: number) => {
  for (const side of [-1, 1]) for (const k of [-1, 0, 1]) p.line(0.012, [[side * x0, y + k * 0.03], [side * (x0 + x1) * 0.5, y + k * 0.07 - 0.01], [side * x1, y + k * 0.13 + 0.03]]);
};

const SITTERS: readonly ((p: Plate) => void)[] = [
  (p) => { // A proud badger with a sash
    coat(p, 0.72);
    p.cut((c) => { c.moveTo(-0.62, 0.66); c.lineTo(-0.36, 0.58); c.lineTo(0.5, 1.1); c.lineTo(0.14, 1.1); c.closePath(); }, [-0.62, 0.58, 0.5, 1.1], 0.18, 1.1);
    p.blob([[-0.3, 0.42], [0.3, 0.42], [0.24, 0.64], [0, 0.7], [-0.24, 0.64]], 0.12, 0.3);
    medal(p, 0.42, 0.88, 0.085);
    for (const side of [-1, 1]) {
      p.ball(side * 0.44, -0.6, 0.15, 0.15, 0.8, side);
      p.dot(side * 0.45, -0.66, 0.07, 0.05, p.inks.paper);
    }
    p.blob([[0, -0.78], [0.38, -0.66], [0.58, -0.28], [0.5, 0.06], [0.26, 0.34], [0, 0.42], [-0.26, 0.34], [-0.5, 0.06], [-0.58, -0.28], [-0.38, -0.66]], 0.16, 1.2, 0.2);
    for (const side of [-1, 1]) {
      p.blob([[side * 0.16, -0.75], [side * 0.4, -0.62], [side * 0.42, -0.24], [side * 0.28, 0.1], [side * 0.14, 0.26], [side * 0.11, 0.0], [side * 0.15, -0.4]], 0.86, side * 1.2, 0.14, 0.01);
      p.eye(side * 0.25, -0.16, 0.06);
    }
    p.ball(0, 0.2, 0.16, 0.12, 0.95, 0);
    p.dot(-0.05, 0.16, 0.05, 0.03, p.inks.paper);
    p.line(0.02, [[0, 0.3], [0, 0.35]]);
    p.line(0.02, [[-0.15, 0.32], [0, 0.37], [0.15, 0.32]]);
  },
  (p) => { // An otter in a ruff
    coat(p, 0.66, 0.6);
    for (let k = 0; k < 5; k++) p.dot(0, 0.76 + k * 0.08, 0.022, 0.022, p.inks.paper);
    for (const [r, y, n] of [[0.66, 0.52, 13], [0.56, 0.42, 12]] as const) for (let i = 0; i < n; i++) {
      const a = Math.PI * (0.02 + (i / (n - 1)) * 0.96);
      const [x, py] = [Math.cos(a) * r, y + Math.sin(a) * r * 0.36];
      p.ball(x, py, 0.085, 0.125, 0.16, a, 0.2, a - Math.PI / 2);
      p.dot(x, py + 0.02, 0.03, 0.055);
    }
    for (const side of [-1, 1]) p.ball(side * 0.45, -0.5, 0.11, 0.1, 0.62, side * 0.7);
    p.blob([[0, -0.76], [0.36, -0.66], [0.54, -0.3], [0.56, 0.08], [0.38, 0.42], [0, 0.54], [-0.38, 0.42], [-0.56, 0.08], [-0.54, -0.3], [-0.36, -0.66]], 0.6, 0.1, 0.26);
    p.blob([[0, -0.02], [0.2, -0.04], [0.42, 0.14], [0.36, 0.36], [0, 0.48], [-0.36, 0.36], [-0.42, 0.14], [-0.2, -0.04]], 0.12, 0.1, 0.2, 0.01);
    for (const side of [-1, 1]) {
      p.eye(side * 0.25, -0.2, 0.068);
      p.line(0.022, [[side * 0.16, -0.34], [side * 0.27, -0.38], [side * 0.37, -0.32]]);
      for (const [x, y] of [[0.17, 0.2], [0.26, 0.17], [0.22, 0.27], [0.31, 0.26]]) p.dot(side * x, y, 0.014);
    }
    p.blob([[-0.15, -0.02], [0.15, -0.02], [0.12, 0.08], [0, 0.14], [-0.12, 0.08]], 0.9, 0);
    p.line(0.02, [[-0.2, 0.3], [-0.08, 0.31], [0, 0.17], [0.08, 0.31], [0.2, 0.3]]);
    whiskers(p, 0.22, 0.38, 0.76);
  },
  (p) => { // A hen with a medal
    p.cut((c) => { c.moveTo(-0.74, 1.1); c.bezierCurveTo(-0.8, 0.5, -0.4, 0.3, -0.24, 0.06); c.lineTo(0.3, 0.02); c.bezierCurveTo(0.4, 0.4, 0.86, 0.5, 0.84, 1.1); c.closePath(); }, [-0.8, 0, 0.86, 1.1], (x) => 0.3 + x * 0.25, 0.9, 0.2);
    for (let row = 0; row < 6; row++) for (let k = -4; k <= 4; k++) {
      const [x, y] = [(k + (row % 2) / 2) * 0.17, 0.32 + row * 0.13];
      if (Math.abs(x) < 0.26 + row * 0.1) p.stroke(0.022, (c) => c.arc(x, y, 0.085, 0.1, Math.PI - 0.1));
    }
    medal(p, 0.06, 0.78, 0.13);
    for (const [x, y, r] of [[-0.24, -0.64, 0.13], [-0.06, -0.76, 0.15], [0.14, -0.72, 0.14], [0.29, -0.58, 0.11]]) p.ball(x, y, r, r * 1.15, 0.72, 1.4);
    p.blob([[0, -0.62], [0.3, -0.5], [0.38, -0.16], [0.32, 0.16], [-0.24, 0.18], [-0.36, -0.1], [-0.28, -0.46]], 0.24, 0.9, 0.2);
    for (const [x, y] of [[-0.3, 0.2], [-0.15, 0.2]]) p.ball(x, y, 0.08, 0.15, 0.74, 1.4);
    p.cut((c) => { c.moveTo(-0.26, -0.26); c.lineTo(-0.66, -0.06); c.quadraticCurveTo(-0.44, 0.04, -0.24, 0.02); c.closePath(); }, [-0.66, -0.26, -0.24, 0.04], (_, y) => 0.4 + (y + 0.1) * 1.4, 0.3);
    p.line(0.018, [[-0.6, -0.07], [-0.42, -0.11], [-0.28, -0.1]]);
    p.eye(-0.04, -0.26, 0.075);
    p.line(0.022, [[-0.16, -0.4], [-0.04, -0.42], [0.08, -0.36]]);
    p.ball(0.2, -0.08, 0.06, 0.075, 0.1);
  },
  (p) => { // A sleepy walrus
    coat(p, 0.68, 0.5, 0.95);
    lapels(p, 0.36);
    p.blob([[0, -0.72], [0.42, -0.6], [0.62, -0.16], [0.68, 0.3], [0.4, 0.62], [0, 0.68], [-0.4, 0.62], [-0.68, 0.3], [-0.62, -0.16], [-0.42, -0.6]], 0.42, 0.1, 0.3);
    for (const [x, y, w] of [[0, -0.56, 0.2], [0, -0.47, 0.26], [0, -0.39, 0.18]]) p.line(0.018, [[x - w, y + 0.02], [x, y - 0.03], [x + w, y + 0.02]]);
    for (const side of [-1, 1]) p.cut((c) => {
      c.moveTo(side * 0.1, 0.3);
      c.bezierCurveTo(side * 0.12, 0.6, side * 0.16, 0.8, side * 0.24, 0.98);
      c.bezierCurveTo(side * 0.3, 0.8, side * 0.32, 0.6, side * 0.3, 0.3);
      c.closePath();
    }, [side > 0 ? 0.08 : -0.32, 0.3, side > 0 ? 0.32 : -0.08, 0.98], (x) => 0.1 + Math.abs(x) * 0.7, Math.PI / 2);
    for (const side of [-1, 1]) {
      p.ball(side * 0.22, 0.2, 0.27, 0.22, 0.22, side * 0.4, 0.4);
      for (let i = 0; i < 9; i++) p.dot(side * (0.12 + (i % 3) * 0.1), 0.12 + Math.floor(i / 3) * 0.075, 0.014);
      for (let i = 0; i < 5; i++) p.line(0.012, [[side * (0.16 + i * 0.07), 0.32], [side * (0.2 + i * 0.09), 0.44], [side * (0.2 + i * 0.12), 0.54]]);
      p.stroke(0.032, (c) => c.arc(side * 0.27, -0.2, 0.1, 0.1, Math.PI - 0.1));
      p.line(0.018, [[side * 0.16, -0.32], [side * 0.28, -0.35], [side * 0.4, -0.28]]);
      p.line(0.014, [[side * 0.2, -0.06], [side * 0.3, -0.05], [side * 0.36, -0.1]]);
    }
    p.ball(0, 0.02, 0.15, 0.09, 0.85, 0);
    // The nightcap has slipped
    p.cut((c) => { c.moveTo(-0.44, -0.56); c.quadraticCurveTo(-0.1, -1.02, 0.36, -0.9); c.quadraticCurveTo(0.72, -0.76, 0.72, -0.34); c.quadraticCurveTo(0.6, -0.62, 0.42, -0.58); c.quadraticCurveTo(0, -0.78, -0.44, -0.56); c.closePath(); }, [-0.44, -1, 0.74, -0.34], (x) => 0.2 + (Math.sin(x * 26) > 0 ? 0.55 : 0), 1.3, 0.1);
    p.ball(0.72, -0.27, 0.09, 0.09, 0.2);
  },
  (p) => { // An owl with a laurel wreath
    p.cut((c) => { c.moveTo(-0.84, 1.1); c.bezierCurveTo(-0.84, 0.4, -0.6, 0.2, -0.5, 0); c.lineTo(0.5, 0); c.bezierCurveTo(0.6, 0.2, 0.84, 0.4, 0.84, 1.1); c.closePath(); }, [-0.84, 0, 0.84, 1.1], (x) => 0.5 + x * 0.2, 1.2, 0.2);
    for (let row = 0; row < 5; row++) for (let k = -2; k <= 2; k++) {
      const [x, y] = [(k + (row % 2) / 2) * 0.17, 0.5 + row * 0.13];
      if (Math.abs(x) < 0.4) p.cut((c) => { c.moveTo(x - 0.07, y); c.quadraticCurveTo(x - 0.05, y + 0.12, x, y + 0.14); c.quadraticCurveTo(x + 0.05, y + 0.12, x + 0.07, y); c.closePath(); }, [x - 0.07, y, x + 0.07, y + 0.14], 0.12, 1.57);
    }
    p.blob([[0, -0.62], [0.3, -0.66], [0.62, -0.86], [0.62, -0.3], [0.52, 0.18], [0, 0.42], [-0.52, 0.18], [-0.62, -0.3], [-0.62, -0.86], [-0.3, -0.66]], 0.58, 0.2, 0.25);
    for (const side of [-1, 1]) {
      p.ball(side * 0.26, -0.18, 0.28, 0.29, 0.14, side * 0.8, 0.2);
      for (let i = 0; i < 22; i++) p.line(0.013, [polar(0.17, (i / 22) * TAU, side * 0.26, -0.18), polar(0.255, (i / 22) * TAU, side * 0.26, -0.18)]);
      p.dot(side * 0.25, -0.18, 0.15);
      p.dot(side * 0.25, -0.18, 0.125, 0.125, p.inks.seal);
      p.dot(side * 0.24, -0.18, 0.08);
      p.dot(side * 0.24 - 0.03, -0.215, 0.028, 0.028, p.inks.paper);
      for (let k = 0; k < 6; k++) {
        const a = -Math.PI / 2 + side * (0.24 + k * 0.23);
        const [x, y] = polar(0.68, a, 0, -0.1);
        p.at(x, y, 1, (l) => l.cut((c) => { c.moveTo(-0.11, 0); c.quadraticCurveTo(0, -0.08, 0.12, 0); c.quadraticCurveTo(0, 0.08, -0.11, 0); }, [-0.11, -0.05, 0.12, 0.05], 0.5, 0), a + side * 1.2);
      }
    }
    p.cut((c) => { c.moveTo(-0.075, -0.08); c.quadraticCurveTo(0, -0.14, 0.075, -0.08); c.quadraticCurveTo(0.06, 0.1, 0, 0.2); c.quadraticCurveTo(-0.06, 0.1, -0.075, -0.08); }, [-0.08, -0.12, 0.08, 0.2], (x) => 0.4 + x * 4, 1.57);
  },
  (p) => { // A hedgehog in uniform
    coat(p, 0.6, 0.5, 0.86);
    for (const side of [-1, 1]) {
      for (let k = 0; k < 3; k++) p.dot(side * 0.12, 0.68 + k * 0.13, 0.03, 0.03, p.inks.seal);
      p.blob([[side * 0.46, 0.6], [side * 0.84, 0.7], [side * 0.86, 0.82], [side * 0.5, 0.74]], 0.14, 0, 0.1);
      for (let k = 0; k < 6; k++) p.line(0.02, [[side * (0.54 + k * 0.06), 0.8 + k * 0.008], [side * (0.55 + k * 0.062), 0.94]], p.inks.seal);
    }
    p.solid((c) => {
      for (let i = 0; i <= 44; i++) {
        const a = Math.PI * (0.86 + (i / 44) * 1.28);
        c.lineTo(...polar(i % 2 ? 0.86 : 0.6, a, 0, -0.06));
      }
      c.closePath();
    });
    for (let ring = 0; ring < 3; ring++) for (let i = 0; i < 24; i++) {
      const a = Math.PI * (0.9 + ((i + ring * 0.33) / 24) * 1.22);
      p.line(0.016, [polar(0.44 + ring * 0.09, a, 0, -0.06), polar(0.56 + ring * 0.09, a, 0, -0.06)], p.inks.paper);
    }
    p.blob([[0, -0.44], [0.28, -0.36], [0.46, -0.06], [0.44, 0.24], [0.2, 0.46], [0, 0.52], [-0.2, 0.46], [-0.44, 0.24], [-0.46, -0.06], [-0.28, -0.36]], 0.16, 0.2, 0.24);
    p.blob([[0, 0.02], [0.17, 0.12], [0.18, 0.32], [0, 0.4], [-0.18, 0.32], [-0.17, 0.12]], 0.28, 0.2, 0.3, 0.012);
    p.dot(0, 0.11, 0.1, 0.082);
    p.dot(-0.03, 0.08, 0.034, 0.02, p.inks.paper);
    for (const side of [-1, 1]) {
      p.eye(side * 0.22, -0.06, 0.062);
      p.ball(side * 0.42, -0.24, 0.1, 0.1, 0.4);
      p.line(0.02, [[side * 0.13, -0.19], [side * 0.22, -0.22], [side * 0.31, -0.17]]);
    }
    p.line(0.02, [[-0.13, 0.31], [0, 0.35], [0.13, 0.31]]);
  },
  (p) => { // A ram with pearls
    p.cut((c) => { c.moveTo(-0.8, 1.1); c.bezierCurveTo(-0.7, 0.6, -0.4, 0.5, -0.32, 0.2); c.lineTo(0.32, 0.2); c.bezierCurveTo(0.4, 0.5, 0.7, 0.6, 0.8, 1.1); c.closePath(); }, [-0.8, 0.2, 0.8, 1.1], 0.14, 0.4, 0.2);
    for (let row = 0; row < 6; row++) for (let k = -4; k <= 4; k++) {
      const [x, y] = [(k + (row % 2) / 2) * 0.15, 0.4 + row * 0.12];
      if (Math.abs(x) < 0.28 + row * 0.09) p.stroke(0.02, (c) => { for (let i = 0; i < 9; i++) c.lineTo(...polar(0.012 + i * 0.006, i * 0.9 + k, x, y)); });
    }
    for (const side of [-1, 1]) {
      // Horns in three turns, with ridges
      const spiral = Array.from({ length: 20 }, (_, i): readonly [Dot, number] => {
        const a = -2.2 + i * 0.33;
        const r = 0.33 - i * 0.0125;
        return [[side * (0.5 - Math.cos(a) * r * 0.9), -0.28 + Math.sin(a) * r], 0.135 - i * 0.0058];
      });
      for (const [k, [[x, y], r]] of spiral.entries()) p.ball(x, y, r, r, 0.34 + (k % 2) * 0.36, side * 0.8 + k * 0.3, 0);
    }
    for (const side of [-1, 1]) p.blob([[side * 0.2, -0.28], [side * 0.44, -0.12], [side * 0.5, 0.02], [side * 0.3, -0.06]], 0.4, 0.2);
    p.blob([[0, -0.6], [0.26, -0.5], [0.33, -0.16], [0.24, 0.2], [0.17, 0.44], [0, 0.52], [-0.17, 0.44], [-0.24, 0.2], [-0.33, -0.16], [-0.26, -0.5]], 0.2, 1.3, 0.16);
    for (const [x, y, r] of [[-0.2, -0.56, 0.12], [0, -0.64, 0.14], [0.2, -0.56, 0.12], [-0.1, -0.46, 0.1], [0.1, -0.46, 0.1]]) p.ball(x, y, r, r, 0.12, 0.4);
    for (const side of [-1, 1]) {
      p.eye(side * 0.19, -0.14, 0.06);
      p.dot(side * 0.06, 0.34, 0.028, 0.018);
    }
    p.line(0.02, [[-0.1, 0.43], [0, 0.4], [0.1, 0.43]]);
    for (let i = 0; i < 13; i++) {
      const a = Math.PI * (0.06 + (i / 12) * 0.88);
      p.ball(Math.cos(a) * 0.42, 0.52 + Math.sin(a) * 0.2, 0.05, 0.05, 0.06, 0);
    }
  },
  (p) => { // A frog in a cravat
    coat(p, 0.76, 0.52);
    lapels(p, 0.5);
    p.blob([[-0.3, 0.5], [0, 0.44], [0.3, 0.5], [0.2, 0.7], [0.12, 1.05], [-0.12, 1.05], [-0.2, 0.7]], 0.14, 1.4, 0.1);
    p.ball(0, 0.62, 0.05, 0.05, 0.8);
    for (const side of [-1, 1]) p.ball(side * 0.32, -0.46, 0.22, 0.22, 0.42, side * 0.4);
    p.blob([[0, -0.42], [0.36, -0.46], [0.6, -0.16], [0.72, 0.14], [0.5, 0.46], [0, 0.58], [-0.5, 0.46], [-0.72, 0.14], [-0.6, -0.16], [-0.36, -0.46]], 0.4, 0, 0.3);
    p.blob([[-0.62, 0.2], [0, 0.3], [0.62, 0.2], [0.44, 0.44], [0, 0.55], [-0.44, 0.44]], 0.1, 0, 0.24, 0);
    p.line(0.03, [[-0.68, 0.08], [-0.4, 0.2], [0, 0.23], [0.4, 0.2], [0.68, 0.08]]);
    for (const side of [-1, 1]) {
      p.dot(side * 0.32, -0.48, 0.15);
      p.dot(side * 0.32, -0.48, 0.13, 0.13, p.inks.seal);
      p.dot(side * 0.32, -0.47, 0.105, 0.045);
      p.dot(side * 0.07, -0.02, 0.022, 0.015);
      for (const [x, y, r] of [[0.4, -0.1, 0.05], [0.52, 0.02, 0.034], [0.3, 0.02, 0.028]]) p.dot(side * x, y, r, r * 0.8);
    }
    // A very small crown
    p.cut((c) => { c.moveTo(-0.15, -0.44); for (const [x, y] of [[-0.2, -0.72], [-0.09, -0.6], [0, -0.78], [0.09, -0.6], [0.2, -0.72], [0.15, -0.44]]) c.lineTo(x, y); c.closePath(); }, [-0.2, -0.78, 0.2, -0.44], 0.2, 1.57);
    for (const [x, y] of [[-0.2, -0.75], [0, -0.81], [0.2, -0.75]]) p.dot(x, y, 0.032, 0.032, p.inks.seal);
  },
  (p) => { // A goose in a bonnet
    p.cut((c) => { c.moveTo(-0.7, 1.1); c.bezierCurveTo(-0.66, 0.8, -0.3, 0.74, -0.18, 0.5); c.bezierCurveTo(-0.12, 0.3, -0.1, 0.1, -0.12, -0.1); c.lineTo(0.26, -0.1); c.bezierCurveTo(0.26, 0.3, 0.2, 0.6, 0.4, 0.74); c.bezierCurveTo(0.66, 0.84, 0.78, 0.9, 0.8, 1.1); c.closePath(); }, [-0.7, -0.1, 0.8, 1.1], (x, y) => 0.1 + Math.max(0, x) * 0.7 + (y > 0.8 ? 0.1 : 0), 0.15, 0.3);
    p.blob([[-0.06, -0.52], [0.2, -0.46], [0.3, -0.2], [0.22, 0.02], [-0.04, 0.04], [-0.22, -0.1], [-0.24, -0.36]], 0.1, 0.3, 0.2);
    p.cut((c) => { c.moveTo(-0.2, -0.3); c.quadraticCurveTo(-0.5, -0.2, -0.68, -0.1); c.quadraticCurveTo(-0.66, 0, -0.5, 0); c.lineTo(-0.16, -0.02); c.closePath(); }, [-0.68, -0.3, -0.16, 0], (_, y) => 0.5 + (y + 0.14) * 1.6, 0.2);
    p.line(0.018, [[-0.62, -0.06], [-0.44, -0.09], [-0.2, -0.1]]);
    p.dot(-0.46, -0.17, 0.03, 0.013);
    p.eye(-0.05, -0.26, 0.06);
    // The bonnet and its frill
    p.blob([[0.02, -0.66], [0.3, -0.72], [0.56, -0.48], [0.56, -0.14], [0.36, 0.08], [0.24, -0.08], [0.2, -0.36], [0.04, -0.5]], 0.36, 0.8, 0.3);
    for (let i = 0; i < 8; i++) p.ball(...polar(0.44, -1.9 + i * 0.32, -0.04, -0.2), 0.085, 0.085, 0.1, i * 0.4);
    p.line(0.05, [[0.28, 0.02], [0.16, 0.22], [-0.02, 0.28]], p.inks.seal);
    for (const side of [-1, 1]) p.blob([[-0.03, 0.28], [-0.03 + side * 0.2, 0.17], [-0.03 + side * 0.24, 0.32], [-0.03 + side * 0.18, 0.42]], 0.4, side * 0.4);
    p.ball(-0.03, 0.29, 0.05, 0.05, 0.7);
  },
  (p) => { // A mole with glasses and a tall hat
    coat(p, 0.5, 0.46);
    lapels(p, 0.74);
    for (const side of [-1, 1]) p.blob([[0, 0.6], [side * 0.22, 0.5], [side * 0.24, 0.72], [side * 0.04, 0.66]], 0.7, 0);
    p.blob([[0, -0.5], [0.4, -0.38], [0.52, 0], [0.42, 0.34], [0, 0.52], [-0.42, 0.34], [-0.52, 0], [-0.4, -0.38]], 0.8, 0.3, 0.3);
    p.blob([[0, 0], [0.16, 0.06], [0.2, 0.24], [0, 0.36], [-0.2, 0.24], [-0.16, 0.06]], 0.3, 0, 0.3, 0.014);
    p.ball(0, 0.08, 0.11, 0.085, 0.16);
    p.line(0.02, [[-0.12, 0.28], [0, 0.31], [0.12, 0.28]]);
    whiskers(p, 0.2, 0.22, 0.6);
    for (const side of [-1, 1]) {
      p.dot(side * 0.2, -0.12, 0.16);
      p.dot(side * 0.2, -0.12, 0.13, 0.13, p.inks.lace);
      p.line(0.022, [[side * 0.13, -0.09], [side * 0.2, -0.13], [side * 0.27, -0.09]]);
      p.line(0.026, [[side * 0.35, -0.14], [side * 0.5, -0.2]]);
    }
    p.line(0.03, [[-0.06, -0.14], [0.06, -0.14]]);
    p.cut((c) => { c.moveTo(-0.32, -0.4); c.lineTo(-0.36, -0.94); c.quadraticCurveTo(0, -1.02, 0.36, -0.94); c.lineTo(0.32, -0.4); c.closePath(); }, [-0.36, -1, 0.36, -0.4], (x) => 0.7 + x * 0.6, 1.57);
    p.solid((c) => c.rect(-0.335, -0.54, 0.67, 0.12), p.inks.seal);
    p.cut((c) => c.ellipse(0, -0.4, 0.56, 0.085, 0, 0, TAU), [-0.56, -0.49, 0.56, -0.31], 0.76, 0);
  },
];

// ── Small views: 1 wide and 0.7 high, the ground at y = 0.3 ─────────

const waves = (p: Plate, y: number, x0: number, x1: number, rows = 3) => {
  for (let k = 0; k < rows; k++) p.line(0.014, Array.from({ length: 15 }, (_, i): Dot => [mix(x0, x1, i / 14), y + k * 0.05 + (i % 2) * 0.022]));
};
const VIEWS: readonly ((p: Plate) => void)[] = [
  (p) => { // A bridge
    p.blob([[-0.6, 0.12], [-0.44, -0.12], [-0.3, -0.02], [-0.12, -0.2], [0.1, 0], [0.32, -0.16], [0.6, 0.12]], 0.2, 0.9, 0, 0.006);
    p.cut((c) => {
      c.moveTo(-0.62, 0.0);
      c.quadraticCurveTo(0, -0.14, 0.62, 0.0);
      c.lineTo(0.62, 0.3);
      for (const x of [0.42, 0, -0.42]) {
        c.lineTo(x + 0.165, 0.3);
        c.arc(x, 0.24, 0.165, 0, Math.PI, true);
        c.lineTo(x - 0.165, 0.3);
      }
      c.lineTo(-0.62, 0.3);
      c.closePath();
    }, [-0.62, -0.1, 0.62, 0.3], (x) => 0.4 + x * 0.2, 0);
    for (const x of [-0.21, 0.21]) p.cut((c) => c.rect(x - 0.03, -0.26, 0.06, 0.2), [x - 0.03, -0.26, x + 0.03, -0.06], 0.6, 1.57);
    waves(p, 0.32, -0.6, 0.6);
  },
  (p) => { // A lighthouse
    for (const side of [-1, 1]) p.solid((c) => { c.moveTo(0, -0.33); c.lineTo(side * 0.62, -0.44); c.lineTo(side * 0.62, -0.2); c.closePath(); }, withAlpha(p.inks.lace, 0.5));
    p.cut((c) => { c.moveTo(-0.11, 0.2); c.lineTo(-0.07, -0.26); c.lineTo(0.07, -0.26); c.lineTo(0.11, 0.2); c.closePath(); }, [-0.11, -0.26, 0.11, 0.2], (_, y) => (Math.sin(y * 28) > 0 ? 0.75 : 0.12), 1.57);
    p.cut((c) => c.rect(-0.055, -0.38, 0.11, 0.1), [-0.055, -0.38, 0.055, -0.28], 0.1, 0);
    p.solid((c) => { c.moveTo(-0.08, -0.38); c.lineTo(0, -0.48); c.lineTo(0.08, -0.38); c.closePath(); });
    p.solid((c) => c.rect(-0.1, -0.285, 0.2, 0.025));
    p.blob([[-0.44, 0.32], [-0.28, 0.18], [-0.1, 0.13], [0.12, 0.16], [0.24, 0.24], [0.42, 0.32], [0, 0.36]], 0.6, 0.6);
    waves(p, 0.33, -0.62, 0.62);
  },
  (p) => { // Fruit
    p.blob([[-0.06, -0.02], [0.3, -0.36], [0.5, -0.3], [0.34, -0.04]], 0.5, 0.7);
    p.ball(-0.28, 0.1, 0.18, 0.18, 0.34, 0.8);
    p.blob([[0.06, -0.3], [0.14, -0.1], [0.24, 0.1], [0.06, 0.28], [-0.14, 0.1], [-0.03, -0.1]], 0.26, 1.2, 0.2);
    p.line(0.024, [[0.06, -0.28], [0.1, -0.42]]);
    p.line(0.024, [[-0.28, -0.06], [-0.24, -0.18]]);
    for (const [x, y] of [[0.34, 0], [0.46, 0], [0.28, 0.1], [0.4, 0.1], [0.52, 0.1], [0.34, 0.2], [0.46, 0.2], [0.4, 0.29]]) p.ball(x, y, 0.072, 0.072, 0.56, 0.5);
    p.line(0.03, [[-0.56, 0.32], [0, 0.35], [0.6, 0.32]]);
  },
  (p) => { // A windmill
    p.blob([[-0.62, 0.3], [-0.3, 0.12], [0.1, 0.16], [0.62, 0.3], [0, 0.36]], 0.3, 0.2, 0.1);
    p.cut((c) => { c.moveTo(-0.13, 0.2); c.lineTo(-0.08, -0.16); c.quadraticCurveTo(0, -0.28, 0.08, -0.16); c.lineTo(0.13, 0.2); c.closePath(); }, [-0.13, -0.26, 0.13, 0.2], (x) => 0.4 + x * 2, 0.1);
    for (let k = 0; k < 4; k++) p.at(0, -0.14, 1, (s) => {
      s.line(0.02, [[0, 0], [0.36, 0]]);
      s.cut((c) => c.rect(0.08, 0.004, 0.27, 0.075), [0.08, 0, 0.35, 0.08], 0.36, 1.57);
    }, k * 1.571 + 0.5);
    p.dot(0, -0.14, 0.03);
    for (const x of [-0.45, 0.4, 0.52]) p.ball(x, 0.14, 0.07, 0.1, 0.55, 0.4);
  },
  (p) => { // A ship
    p.line(0.022, [[-0.02, -0.42], [-0.02, 0.12]]);
    p.line(0.018, [[0.26, -0.28], [0.26, 0.12]]);
    p.cut((c) => { c.moveTo(0, -0.38); c.quadraticCurveTo(0.24, -0.2, 0.2, 0.04); c.lineTo(0, 0.04); c.closePath(); }, [0, -0.38, 0.24, 0.04], (x) => 0.12 + x * 1.6, 1.57);
    p.cut((c) => { c.moveTo(-0.04, -0.32); c.quadraticCurveTo(-0.2, -0.1, -0.4, 0.04); c.lineTo(-0.04, 0.04); c.closePath(); }, [-0.4, -0.32, -0.04, 0.04], 0.24, 1);
    p.cut((c) => { c.moveTo(0.28, -0.25); c.quadraticCurveTo(0.46, -0.1, 0.44, 0.04); c.lineTo(0.28, 0.04); c.closePath(); }, [0.28, -0.25, 0.46, 0.04], 0.2, 1.57);
    p.cut((c) => { c.moveTo(-0.5, 0.06); c.quadraticCurveTo(0, 0.16, 0.56, 0.04); c.quadraticCurveTo(0.5, 0.3, 0.34, 0.32); c.lineTo(-0.3, 0.32); c.quadraticCurveTo(-0.46, 0.24, -0.5, 0.06); c.closePath(); }, [-0.5, 0.04, 0.56, 0.32], (_, y) => 0.5 + y, 0.06, 0.1);
    waves(p, 0.31, -0.62, 0.62);
  },
];

/** What stands where a number would be */
const SIGNS: readonly ((p: Plate) => void)[] = [
  (p) => { // Acorn
    p.blob([[-0.4, -0.08], [0.4, -0.08], [0.32, 0.4], [0, 0.72], [-0.32, 0.4]], 0.3, 1.3, 0.2, 0.05);
    p.cut((c) => { c.moveTo(-0.52, -0.06); c.quadraticCurveTo(-0.46, -0.56, 0, -0.56); c.quadraticCurveTo(0.46, -0.56, 0.52, -0.06); c.quadraticCurveTo(0, 0.1, -0.52, -0.06); }, [-0.52, -0.56, 0.52, 0], 0.7, 0.7, 0, 0.05);
    p.line(0.11, [[0, -0.54], [0.08, -0.78]]);
  },
  (p) => { // Fish
    p.blob([[-0.7, 0], [-0.2, -0.36], [0.34, -0.12], [0.76, -0.4], [0.66, 0], [0.76, 0.4], [0.34, 0.12], [-0.2, 0.36]], 0.36, 1.2, 0.2, 0.05);
    p.dot(-0.4, -0.06, 0.08);
  },
  (p) => { // Leaf
    p.blob([[0, -0.76], [0.44, -0.24], [0.36, 0.3], [0, 0.6], [-0.36, 0.3], [-0.44, -0.24]], 0.34, 0.6, 0, 0.05);
    p.line(0.06, [[0, -0.6], [0, 0.86]]);
    for (const y of [-0.24, 0.04, 0.32]) for (const side of [-1, 1]) p.line(0.04, [[0, y], [side * 0.26, y - 0.2]]);
  },
  (p) => { // Key
    p.stroke(0.17, (c) => c.arc(0, -0.42, 0.28, 0, TAU));
    p.line(0.17, [[0, -0.14], [0, 0.74]]);
    p.line(0.14, [[0, 0.7], [0.28, 0.7]]);
    p.line(0.14, [[0, 0.42], [0.22, 0.42]]);
  },
  (p) => { // Cherries
    p.line(0.06, [[-0.32, 0.2], [-0.1, -0.3], [0.2, -0.66]]);
    p.line(0.06, [[0.34, 0.24], [0.3, -0.2], [0.2, -0.66]]);
    p.blob([[0.18, -0.64], [-0.2, -0.82], [-0.56, -0.56], [-0.2, -0.5]], 0.4, 0.3, 0, 0.05);
    p.ball(-0.34, 0.4, 0.29, 0.29, 0.66, 0.8);
    p.ball(0.34, 0.46, 0.29, 0.29, 0.66, 0.8);
  },
  (p) => { // Teapot
    p.stroke(0.13, (c) => c.arc(-0.46, 0.04, 0.24, Math.PI * 0.4, Math.PI * 1.6));
    p.blob([[0.36, 0.26], [0.62, 0], [0.68, -0.3], [0.84, -0.34], [0.8, 0.1], [0.5, 0.42]], 0.4, 1, 0, 0.05);
    p.ball(0, 0.1, 0.5, 0.42, 0.34, 0.1);
    p.blob([[-0.3, -0.26], [0, -0.44], [0.3, -0.26], [0, -0.2]], 0.5, 0, 0.1, 0.05);
    p.dot(0, -0.5, 0.09);
  },
];

// ── The note: 2 wide and 1 high ─────────

const [W, H] = [1.02, 0.5];

/** Many turns of one wavy ring make a lace rosette. */
function rosette(p: Plate, x: number, y: number, r: number, petals: number, turns: number, depth: number, color: string, width = 0.007) {
  const steps = petals * (r * p.pixel > 36 ? 7 : 4);
  for (let k = 0; k < turns; k++) p.wire(width, (add) => {
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * TAU;
      add(...polar(r * (1 - depth + depth * Math.cos(a * petals + (k / turns) * TAU)), a, x, y));
    }
  }, color);
}

interface Note {
  inks: Inks;
  sitter: number;
  view: number;
  sign: number;
  /** Where things stand, 0 to 2 */
  order: number;
  petals: number;
  /** The seal's own numbers */
  extra: number;
}

function drawNote(ctx: Ctx, pixel: number, { inks, sitter, view, sign, order, petals, extra }: Note, rich: number) {
  const { line, paper, lace, second, seal } = inks;
  const gap = Math.max(0.0115, 2.8 / pixel);
  const p = new Plate(ctx, inks, pixel, gap, rich);
  const fine = pixel > 120;
  // Small notes need fewer strands
  const strandShare = Math.min(1, pixel / 200);
  const soft = lerpColor(paper, lace, 0.5);
  ctx.fillStyle = paper;
  ctx.fillRect(-W, -H, W * 2, H * 2);
  // Tinted in the middle
  const glow = ctx.createLinearGradient(-W, 0, W, 0);
  for (const [at, by] of [[0, 0.02], [0.32, 0.26], [0.68, 0.26], [1, 0.02]]) glow.addColorStop(at, lerpColor(paper, second, by));
  ctx.fillStyle = glow;
  ctx.fillRect(-W, -H, W * 2, H * 2);
  // The ground of long waves
  const rows = Math.round(fine ? 14 + rich * 16 : 4 + rich * 4);
  const swings = fine ? 36 : 24;
  for (let k = 0; k <= rows; k++) p.wire(0.0045, (add) => {
    for (let i = 0; i <= swings; i++) {
      const x = -W + (i / swings) * W * 2;
      add(x, -H + (k / rows) * H * 2 + Math.sin(x * 7 + k * 0.5) * 0.034 + Math.sin(x * 17 - k * 0.9) * 0.012);
    }
  }, soft);
  const [left, mid, right] = [-0.6, 0.06, 0.64];
  const places = order === 0 ? { face: left, view: mid, sign: right } : order === 1 ? { face: -left, view: -mid, sign: -right } : { face: 0, view: -0.6, sign: 0.62 };
  // A large rosette behind the view, a small one behind the sign
  const strands = Math.round((3 + rich * 5) * strandShare);
  rosette(p, places.view, 0.02, 0.37, petals, strands, 0.17, lace, 0.006);
  rosette(p, places.view, 0.02, 0.25, petals - 3, strands, 0.22, second, 0.006);

  // The frame: a braid of waves between two rules
  const inset = 0.075;
  const [fx, fy] = [W - inset, H - inset];
  ctx.fillStyle = paper;
  ctx.fillRect(-W + 0.025, -H + 0.025, W * 2 - 0.05, 0.1);
  ctx.fillRect(-W + 0.025, H - 0.125, W * 2 - 0.05, 0.1);
  ctx.fillRect(-W + 0.025, -H + 0.025, 0.1, H * 2 - 0.05);
  ctx.fillRect(W - 0.125, -H + 0.025, 0.1, H * 2 - 0.05);
  const beats = pixel > 110 ? 5 : 3;
  const braid = (color: string, phase: number, count: number, amp: number) => {
    const sway = (t: number, shift: number) => Math.sin(t * Math.PI + shift) * amp * (0.62 + 0.38 * Math.cos(t * Math.PI * 0.5));
    for (let k = 0; k < count; k++) for (const side of [-1, 1]) {
      const shift = phase + (k / count) * TAU;
      p.wire(0.0062, (add) => { for (let i = 0; i <= 28 * beats; i++) add(-fx + (i / (28 * beats)) * fx * 2, side * fy + sway(i / beats, shift)); }, color);
      p.wire(0.0062, (add) => { for (let i = 0; i <= 14 * beats; i++) add(side * fx + sway(i / beats, shift), -fy + (i / (14 * beats)) * fy * 2); }, color);
    }
  };
  braid(line, 0, Math.round((2 + rich * 3) * strandShare), 0.042);
  braid(lace, 0.5, Math.round((1 + rich * 3) * strandShare), 0.03);
  for (const [d, w] of [[0.022, 0.01], [0.132, 0.007]]) p.stroke(w, (c) => c.rect(-W + d, -H + d, (W - d) * 2, (H - d) * 2), line);
  for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    p.dot(x * fx, y * fy, 0.1, 0.1, paper);
    rosette(p, x * fx, y * fy, 0.098, 8, Math.max(1, Math.round((1 + rich * 3) * strandShare)), 0.24, line, 0.006);
    p.dot(x * fx, y * fy, 0.034, 0.034, seal);
    p.dot(x * fx, y * fy, 0.014, 0.014, paper);
  }

  // The view, on a cleared cloud
  p.at(places.view, 0.03, 0.44, (v) => VIEWS[view](v));
  // A blank ribbon over it
  const rx = places.view;
  for (const side of [-1, 1]) p.cut((c) => { c.moveTo(rx + side * 0.17, -0.27); c.lineTo(rx + side * 0.29, -0.245); c.lineTo(rx + side * 0.255, -0.21); c.lineTo(rx + side * 0.29, -0.17); c.lineTo(rx + side * 0.17, -0.19); c.closePath(); }, [rx + (side > 0 ? 0.17 : -0.29), -0.27, rx + (side > 0 ? 0.29 : -0.17), -0.17], 0.6, 1.57, 0, 0.004);
  p.cut((c) => { c.moveTo(rx - 0.2, -0.29); c.quadraticCurveTo(rx, -0.35, rx + 0.2, -0.29); c.lineTo(rx + 0.2, -0.2); c.quadraticCurveTo(rx, -0.26, rx - 0.2, -0.2); c.closePath(); }, [rx - 0.2, -0.33, rx + 0.2, -0.2], (x) => 0.08 + Math.abs(x - rx) * 1.6, 1.57, 0, 0.005);
  for (const k of [-2, -1, 0, 1, 2]) p.solid((c) => { for (let i = 0; i < 8; i++) c.lineTo(...polar(i % 2 ? 0.008 : 0.019, (i / 8) * TAU, rx + k * 0.062, -0.278 + k * k * 0.0055)); c.closePath(); });

  // The sign in its lace
  p.dot(places.sign, 0.02, 0.235, 0.235, paper);
  rosette(p, places.sign, 0.02, 0.25, petals + 4, strands + 1, 0.16, line, 0.006);
  p.dot(places.sign, 0.02, 0.15, 0.15, lerpColor(paper, second, 0.5));
  p.stroke(0.008, (c) => c.arc(places.sign, 0.02, 0.15, 0, TAU));
  p.at(places.sign, 0.02, 0.122, (s) => SIGNS[sign](s));
  // Stamped with a paw
  const [px, py] = [places.sign + (order === 1 ? 0.25 : -0.25), 0.27];
  if (order !== 2) {
    p.dot(px, py + 0.014, 0.034, 0.028, seal);
    for (const k of [-1.5, -0.5, 0.5, 1.5]) p.dot(px + k * 0.024, py - 0.026 + Math.abs(k) * 0.011, 0.0115, 0.0145, seal);
  }

  // The sitter in an oval, in front of level lines
  p.at(places.face, 0.0, 0.42, (face) => {
    const oval = (grow: number): Trace => (c) => c.ellipse(0, 0, 0.8 + grow, 0.98 + grow, 0, 0, TAU);
    face.solid(oval(0.13));
    face.solid(oval(0.105), paper);
    face.stroke(0.05, (c) => {
      for (let i = 0; i < 40; i++) {
        const a = (i / 40) * TAU;
        c.moveTo(Math.cos(a) * 0.835, Math.sin(a) * 1.015);
        c.lineTo(Math.cos(a + 0.09) * 0.875, Math.sin(a + 0.09) * 1.055);
      }
    }, lace);
    face.cut(oval(0), [-0.8, -0.98, 0.8, 0.98], (x, y) => 0.3 - x * 0.12 + Math.abs(y) * 0.08, 0, 0, 0.022);
    ctx.save();
    ctx.beginPath();
    oval(0)(ctx);
    ctx.clip();
    SITTERS[sitter](face);
    ctx.restore();
    face.stroke(0.03, oval(0));
  }, 0, extra < 0.5);
}

export const inventedBanknoteAnimals: PatternGenerator = {
  name: 'invented-banknote-animals',
  displayName: 'Invented Banknote Animals',
  description:
    'Banknotes from countries that do not exist: a proud badger, an otter in a ruff, a hen with a medal and a sleepy walrus, engraved in swelling lines and framed by lace, bridges and fruit. They are folded, creased, and one is a paper boat.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const noteSize = getParam(options, paramDefs, 'noteSize');
    const engraving = getParam(options, paramDefs, 'engraving');
    const wear = getParam(options, paramDefs, 'wear');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 112);
    const [slideX, slideY, firstHue, firstSitter, stepRoll, tone] = rolls(forkRand(rand), 6);
    const noteAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.008);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.single ? [look.brights[0], ink, look.brights[1]] : look.brights;
    const hue = (k: number) => colors[wrap(k + Math.floor(firstHue * 7), colors.length)];

    // The desk. A dark yellow would be mud.
    const calm = colors.filter((color) => { const { h } = rgbToHsl(...hexToRgb(color)); return h < 24 || h > 80; });
    const deskHue = calm[Math.floor(tone * calm.length)] ?? colors[0];
    const cover = look.single ? lerpColor(ink, pale, night ? 0.16 : 0.1) : toned(look, deskHue, night ? 0.2 : 0.3);
    pen.flat(cover, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const leather = lerpColor(cover, pale, 0.09);
    for (let k = Math.floor(-(halfX + halfY) / 0.16) - 1; k * 0.16 < halfX + halfY + 0.2; k++) for (const side of [-1, 1]) pen.line(leather, 0.012, [k * 0.16 - halfY, -halfY * side], [k * 0.16 + halfY, halfY * side]);

    const [across, down] = [1.86, 0.98];
    const notes: { x: number; y: number; order: number; draw: () => void }[] = [];
    const stride = pick([3, 7], stepRoll);
    const reachX = Math.ceil((halfX + 1.6) / across) + 1;
    const reachY = Math.ceil((halfY + 1.3) / down) + 1;
    for (let row = -reachY; row <= reachY; row++) for (let col = -reachX; col <= reachX; col++) {
      const own = rolls(noteAt(row, col), 20);
      const x = (col + (wrap(row, 2) ? 0.5 : 0) + (slideX - 0.5) * 0.8 + (own[0] - 0.5) * 0.2) * across;
      const y = (row + (slideY - 0.5) * 0.8 + (own[1] - 0.5) * 0.3) * down;
      if (Math.abs(x) > halfX + 1.22 * noteSize || Math.abs(y) > halfY + 0.94 * noteSize) continue;
      const serial = col + row * 3;
      const main = hue(serial);
      const others = colors.filter((color) => color !== main);
      const [lace, second] = [others[wrap(serial, Math.max(1, others.length))] ?? main, others[wrap(serial + 2, Math.max(1, others.length))] ?? main];
      const line = look.single ? ink : toned(look, main, 0.14);
      const paper = lerpColor(pale, main, look.single ? 0.04 : 0.2);
      const inks: Inks = {
        line,
        paper,
        lace: look.single ? lerpColor(ink, pale, 0.42) : toned(look, lace, 0.5),
        second: look.single ? lerpColor(ink, pale, 0.62) : toned(look, second, 0.64),
        seal: look.single ? lerpColor(ink, pale, 0.3) : distinct(paper, [toned(look, second, 0.46), toned(look, lace, 0.4)], 100),
      };
      const note: Note = {
        inks,
        sitter: wrap(serial * stride + Math.floor(firstSitter * SITTERS.length), SITTERS.length),
        view: Math.floor(own[3] * VIEWS.length),
        sign: Math.floor(own[4] * SIGNS.length),
        order: Math.floor(own[5] * 2.6),
        petals: 9 + Math.floor(own[6] * 6),
        extra: own[7],
      };
      const turn = (own[8] - 0.5) * 0.62;
      const size = 0.97 * noteSize;
      const print = () => drawNote(ctx, unit * size, note, engraving);
      const shade = withAlpha(ink, 0.32);
      const kind = own[9];

      const boat = (p: Pen) => {
        // A folded paper hat, pulled into a boat: the sail in the middle, two high ends
        const hull: Dot[] = [[-1.04, -0.3], [-0.36, 0.02], [0, -0.1], [0.36, 0.02], [1.04, -0.3], [0.6, 0.42], [-0.6, 0.42]];
        const poly = (points: readonly Dot[]) => (c: Ctx) => { for (const spot of points) c.lineTo(...spot); c.closePath(); };
        const piece = (points: readonly Dot[], at: Dot, s: number) => {
          p.form(paper, poly(points), 0.012, line);
          p.clip(poly(points), () => p.at(at[0], at[1], s, () => drawNote(ctx, unit * size * s, { ...note, order: 2 }, engraving)));
        };
        p.form(shade, (c) => { for (const [px, py] of [[-1.0, -0.24], [-0.34, 0.06], [0.05, -0.7], [0.44, 0.06], [1.08, -0.24], [0.66, 0.5], [-0.56, 0.5]] as const) c.lineTo(px, py); c.closePath(); }, 0);
        piece([[-0.42, 0.1], [0, -0.78], [0.42, 0.1]], [0.53, -0.24], 0.88);
        p.poly(withAlpha(ink, 0.2), [[0, -0.78], [0.42, 0.1], [0, 0.1]], 0);
        piece(hull, [0, 0.18], 1.12);
        p.poly(withAlpha(ink, 0.12), [[0, -0.1], [0.36, 0.02], [1.04, -0.3], [0.6, 0.42], [0, 0.42]], 0);
        p.curve(line, 0.012, [[-0.6, 0.42], [-0.44, 0.2], [-0.36, 0.02]]);
        p.curve(line, 0.012, [[0.6, 0.42], [0.44, 0.2], [0.36, 0.02]]);
        // It floats, at least on this desk
        for (const [k, w] of [0.86, 0.66, 0.42].entries()) p.curve(withAlpha(pale, 0.8), 0.022, Array.from({ length: 13 }, (_, i): Dot => [mix(-w, w, i / 12), 0.455 + k * 0.07 + (i % 2) * 0.034]));
      };

      const flat = (p: Pen) => {
        const folded = own[10] < wear * 0.75;
        const bend = folded ? (own[11] < 0.5 ? 0.075 : -0.075) : 0;
        const crease = (own[12] - 0.5) * 0.5;
        const panels: readonly (readonly [number, number, number])[] = folded ? (own[13] < 0.5 ? [[-W, crease, bend], [crease, W, -bend]] : [[-W, -W / 3, bend], [-W / 3, W / 3, -bend], [W / 3, W, bend]]) : [[-W, W, 0]];
        let lift = 0;
        const placed = panels.map(([a, b, slope]) => {
          const start = lift - a * slope;
          lift += (b - a) * slope;
          return { a, b, slope, start };
        });
        const total = lift / 2;
        const outline = (c: Ctx, dx: number, dy: number) => {
          placed.forEach(({ a, slope, start }, i) => (i ? c.lineTo(a + dx, -H + start + a * slope - total + dy) : c.moveTo(a + dx, -H + start + a * slope - total + dy)));
          const end = placed[placed.length - 1];
          c.lineTo(end.b + dx, -H + end.start + end.b * end.slope - total + dy);
          c.lineTo(end.b + dx, H + end.start + end.b * end.slope - total + dy);
          for (let i = placed.length - 1; i >= 0; i--) c.lineTo(placed[i].a + dx, H + placed[i].start + placed[i].a * placed[i].slope - total + dy);
          c.closePath();
        };
        p.form(shade, (c) => outline(c, 0.035, 0.055), 0);
        p.form(paper, (c) => outline(c, 0, 0), 0.01, line);
        for (const { a, b, slope, start } of placed) {
          ctx.save();
          ctx.transform(1, slope, 0, 1, 0, start - total);
          ctx.beginPath();
          ctx.rect(a, -H, b - a, H * 2);
          ctx.clip();
          print();
          if (slope) {
            const fall = ctx.createLinearGradient(a, 0, b, 0);
            const [from, to] = slope > 0 ? [0.02, 0.2] : [0.0, 0.1];
            fall.addColorStop(0, withAlpha(ink, from));
            fall.addColorStop(1, withAlpha(ink, to));
            ctx.fillStyle = fall;
            ctx.fillRect(a, -H, b - a, H * 2);
          }
          ctx.restore();
        }
        ctx.save();
        ctx.beginPath();
        outline(ctx, 0, 0);
        ctx.clip();
        // Creases
        const lines = Math.floor(wear * 5 + own[14] * 1.5);
        for (let k = 0; k < lines; k++) {
          const a = (own[15] * 7 + k * 1.9) % 3.14;
          const [cx, cy] = [(((own[16] + k * 0.37) % 1) - 0.5) * 1.7, (((own[17] + k * 0.61) % 1) - 0.5) * 0.7];
          const far = 0.2 + ((own[18] + k * 0.43) % 1) * 0.5;
          const [dx, dy] = [Math.cos(a) * far, Math.sin(a) * far];
          p.curve(withAlpha(ink, 0.26), 0.009, [[cx - dx, cy - dy], [cx + dy * 0.08, cy - dx * 0.08], [cx + dx, cy + dy]]);
          p.curve(withAlpha(paper, 0.6), 0.01, [[cx - dx + 0.01, cy - dy + 0.012], [cx + dy * 0.08 + 0.01, cy - dx * 0.08 + 0.012], [cx + dx + 0.01, cy + dy + 0.012]]);
        }
        // The ring of a cup
        if (own[19] < wear * 0.4) {
          const stain = look.single ? ink : near(look, 26, 0.4);
          for (const [r, w] of [[0.27, 0.03], [0.285, 0.012]]) p.arc(withAlpha(stain, 0.3), w, own[14] - 0.5, 0.18, r, 0.4, 5.8);
        }
        ctx.restore();
        if (!folded && own[10] > 1 - wear * 0.8) {
          // A corner that is turned over
          const [cx, cy, s] = [W, own[11] < 0.5 ? -H : H, own[11] < 0.5 ? 1 : -1];
          p.poly(cover, [[cx + 0.02, cy - s * 0.02], [cx - 0.27, cy - s * 0.02], [cx + 0.02, cy + s * 0.27]], 0);
          p.form(lerpColor(paper, inks.lace, 0.3), (c) => { c.moveTo(cx - 0.25, cy); c.lineTo(cx, cy + s * 0.25); c.lineTo(cx - 0.22, cy + s * 0.22); c.closePath(); }, 0.01, line);
          p.line(withAlpha(ink, 0.3), 0.02, [cx - 0.24, cy + s * 0.012], [cx - 0.015, cy + s * 0.24]);
        }
      };

      notes.push({ x, y, order: own[2], draw: () => pen.at(x, y, size, (p) => (kind < 0.12 ? boat(p) : flat(p)), kind < 0.12 ? turn * 0.4 : turn) });
    }
    notes.sort((a, b) => a.order - b.order);
    for (const { draw } of notes) draw();
    ctx.restore();
  },
};
