import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellSize', label: 'Flat Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tenants', label: 'Tenants', min: 0.6, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'coralKinds', label: 'Coral Kinds', min: 1, max: 6, step: 1, defaultValue: 5 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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
  /** Darker tones that were mixed already: every rim needs one */
  mixed: Map<string, string>;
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
    mixed: new Map(),
  };
}

function deep({ ink, mixed }: Look, color: string, by = 0.3): string {
  const key = `${color}${by}`;
  const known = mixed.get(key);
  if (known) return known;
  const tone = lerpColor(color, ink, by);
  mixed.set(key, tone);
  return tone;
}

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

// ── The plan of the reef ─────────

interface Site {
  x: number;
  y: number;
  /** A larger weight takes room from the neighbours */
  weight: number;
  /** Open water */
  wet: boolean;
}

/** The flat around a site, `inset` smaller on all sides */
function cellAround(site: Site, others: readonly Site[], inset: number): Dot[] {
  let shape: Dot[] = [[site.x - 2, site.y - 2], [site.x + 2, site.y - 2], [site.x + 2, site.y + 2], [site.x - 2, site.y + 2]];
  for (const other of others) {
    const [dx, dy] = [other.x - site.x, other.y - site.y];
    const far = Math.hypot(dx, dy);
    if (far < 0.001 || far > 2.6) continue;
    const limit = (far * far + site.weight - other.weight) / (2 * far) - inset;
    const beyond = ([x, y]: Dot) => ((x - site.x) * dx + (y - site.y) * dy) / far - limit;
    const next: Dot[] = [];
    shape.forEach((point, i) => {
      const after = shape[(i + 1) % shape.length];
      const [a, b] = [beyond(point), beyond(after)];
      if (a <= 0) next.push(point);
      if (a <= 0 !== b <= 0) next.push(between(point, after, a / (a - b)));
    });
    shape = next;
    if (shape.length < 3) return [];
  }
  return shape;
}

/** Corners become wide curves */
const roundCell = (shape: readonly Dot[]) => (c: Ctx) => {
  const n = shape.length;
  c.moveTo(...between(shape[n - 1], shape[0], 0.5));
  shape.forEach((point, i) => {
    const end = between(point, shape[(i + 1) % n], 0.5);
    c.quadraticCurveTo(point[0], point[1], end[0], end[1]);
  });
  c.closePath();
};

// ── Tenants and their things. A flat has a radius of one and its floor at 0.56. ─────────

interface Sea {
  look: Look;
  line: string;
  white: string;
  sand: string;
  red: string;
  orange: string;
  gold: string;
  rose: string;
  plum: string;
  green: string;
  leaf: string;
  blue: string;
  grey: string;
}
const FLOOR = 0.56;

type Gaze = 'calm' | 'shut' | 'side' | 'up';
function eye(pen: Pen, { line, white }: Sea, x: number, y: number, r: number, gaze: Gaze = 'calm') {
  if (gaze === 'shut') {
    pen.arc(line, r * 0.45, x, y - r * 0.3, r * 0.8, 0.1 * Math.PI, 0.9 * Math.PI);
    return;
  }
  pen.ball(white, x, y, r, r, 0, r * 0.32);
  pen.disc(line, x + (gaze === 'side' ? r * 0.32 : r * 0.12), y + (gaze === 'up' ? -r * 0.32 : 0), r * 0.52, r * 0.58);
}
const smile = (pen: Pen, color: string, x: number, y: number, r: number, wide = 0.035) => pen.arc(color, wide, x, y - r * 0.6, r, 0.2 * Math.PI, 0.8 * Math.PI);

/** A half shell with ribs; its hinge is at (0, 0) and it opens upwards */
function scallop(pen: Pen, color: string, r: number, turn = 0) {
  pen.at(0, 0, r, (p) => {
    p.form(color, (c) => {
      c.moveTo(-0.14, 0.04);
      for (let i = 0; i < 7; i++) {
        const [a, b] = [Math.PI * (1.08 + i * 0.12), Math.PI * (1.08 + (i + 1) * 0.12)];
        const [mx, my] = polar(1.14, (a + b) / 2);
        c.lineTo(...polar(0.96, a));
        c.quadraticCurveTo(mx, my, ...polar(0.96, b));
      }
      c.lineTo(0.14, 0.04);
      c.closePath();
    });
    for (let i = 1; i < 7; i++) p.line(deep(p.look, color, 0.34), 0.05, [0, -0.06], polar(0.84, Math.PI * (1.08 + i * 0.12)));
  }, turn, false, pen.rim / r);
}

/** A tower shell, tip up, standing on (0, 0) */
function whelk(pen: Pen, color: string, high: number) {
  pen.at(0, 0, high, (p) => {
    p.form(color, (c) => {
      c.moveTo(-0.3, -0.1);
      c.quadraticCurveTo(-0.2, -0.7, 0, -1);
      c.quadraticCurveTo(0.2, -0.7, 0.3, -0.1);
      c.quadraticCurveTo(0, 0.08, -0.3, -0.1);
    });
    for (const [y, w] of [[-0.3, 0.27], [-0.52, 0.2], [-0.72, 0.12]]) p.curve(deep(p.look, color, 0.4), 0.05, [[-w, y - 0.03], [0, y + 0.06], [w, y - 0.05]]);
  }, 0, false, pen.rim / high);
}

function weed(pen: Pen, color: string, x: number, y: number, high: number, sway: number) {
  for (const [dx, h, s] of [[-0.09, 0.7, -1], [0.08, 0.8, 1], [0, 1, 0.4]]) pen.limb(color, [[x + dx, y], [x + dx - s * sway, y - high * h * 0.5], [x + dx * 2.4 + s * sway, y - high * h]], [0.035, 0.05, 0.012]);
}

/** A round table on a shell foot */
function table(pen: Pen, sea: Sea, x: number, color: string) {
  pen.limb(sea.sand, [[x, FLOOR], [x, 0.24]], [0.09, 0.05]);
  pen.box(color, x - 0.3, 0.17, 0.6, 0.08, 0.04);
}

function lamp(pen: Pen, sea: Sea, x: number, top: number) {
  pen.line(sea.line, 0.02, [x, -1.2], [x, top]);
  pen.at(x, top + 0.02, 1, (p) => scallop(p, sea.gold, 0.19));
  pen.disc(withAlpha(sea.gold, 0.18), x, top + 0.12, 0.3, 0.26);
  pen.ball(sea.white, x, top + 0.07, 0.075);
}

/** Looks to the right, about one wide */
function fish(pen: Pen, sea: Sea, body: string, stripe: string, fin: string, gaze: Gaze, stripes: number) {
  pen.blob(fin, [[-0.36, 0], [-0.62, -0.24], [-0.7, -0.1], [-0.62, 0.02], [-0.7, 0.16], [-0.6, 0.26]]);
  pen.blob(fin, [[-0.2, -0.22], [-0.06, -0.44], [0.16, -0.42], [0.22, -0.24]]);
  pen.blob(fin, [[-0.14, 0.22], [-0.1, 0.4], [0.06, 0.38], [0.1, 0.22]]);
  const trace = (c: Ctx) => traceSmooth(c, [[0.46, 0.02], [0.3, -0.22], [0, -0.3], [-0.28, -0.18], [-0.42, 0], [-0.28, 0.18], [0, 0.29], [0.32, 0.2]]);
  pen.form(body, trace);
  pen.clip(trace, () => {
    for (const x of [0.12, -0.16, -0.38].slice(0, stripes)) {
      pen.curve(sea.line, 0.17, [[x, -0.4], [x + 0.05, 0], [x, 0.4]]);
      pen.curve(stripe, 0.12, [[x, -0.4], [x + 0.05, 0], [x, 0.4]]);
    }
  });
  eye(pen, sea, 0.27, -0.07, 0.075, gaze);
  smile(pen, sea.line, 0.36, 0.09, 0.07, 0.025);
}

type Flat = (pen: Pen, sea: Sea, roll: number) => void;

const FLATS: readonly Flat[] = [
  // Waters the plants
  (pen, sea) => {
    for (const [x, h, c] of [[0.36, 0.5, sea.leaf], [0.7, 0.4, sea.green]] as const) {
      weed(pen, c, x, 0.4, h, 0.05);
      pen.poly(sea.rose, [[x - 0.13, 0.36], [x + 0.13, 0.36], [x + 0.09, FLOOR], [x - 0.09, FLOOR]]);
    }
    pen.at(-0.22, -0.02, 1, (p) => {
      fish(p, sea, sea.orange, sea.white, sea.orange, 'side', 3);
      p.at(0.4, 0.2, 1, (q) => {
        for (const [x, y] of [[0.42, 0.1], [0.5, 0.04], [0.4, 0.22]]) q.disc(sea.white, x, y, 0.026, 0.036);
        q.arc(sea.blue, 0.05, -0.08, 0.06, 0.1, 0.5 * Math.PI, 1.6 * Math.PI);
        q.limb(sea.blue, [[0.06, 0.1], [0.3, -0.06]], [0.05, 0.03]);
        q.box(sea.blue, -0.1, -0.04, 0.24, 0.22, 0.04);
      }, 0.28);
    });
  },
  // Hears everything
  (pen, sea) => {
    const body: Dot[] = [[-0.7, 0.44], [-0.1, 0.42], [0.36, 0.34], [0.24, 0.04], [-0.24, 0.06], [-0.44, -0.18], [-0.1, -0.36], [0.36, -0.3]];
    pen.limb(sea.green, body, [0.03, 0.1, 0.13, 0.14, 0.14, 0.14, 0.15, 0.17]);
    if (pen.pixel > 30) for (const [x, y] of [[-0.3, 0.44], [0.1, 0.42], [0.36, 0.2], [0, 0.04], [-0.38, -0.06], [-0.3, -0.3], [0.04, -0.38]]) pen.disc(sea.gold, x, y, 0.045);
    // A cup against the wall
    pen.poly(sea.white, [[0.5, -0.42], [0.86, -0.5], [0.86, -0.12], [0.5, -0.2]]);
    eye(pen, sea, 0.28, -0.38, 0.085, 'side');
    smile(pen, sea.line, 0.36, -0.18, 0.07, 0.028);
  },
  // Looks at the flat with a suitcase, and will not take it
  (pen, sea) => {
    pen.at(-0.18, 0.2, 1, (p) => {
      for (const x of [-0.1, 0.12, 0.3]) p.limb(sea.red, [[x, 0.12], [x + 0.12, 0.2], [x + 0.14, 0.35]], [0.045, 0.04, 0.02]);
      p.blob(sea.rose, [[0.2, -0.2], [-0.1, -0.44], [-0.44, -0.34], [-0.62, 0], [-0.4, 0.24], [0.06, 0.22]]);
      p.curve(sea.plum, 0.05, [[-0.14, 0], [-0.24, -0.12], [-0.36, -0.02], [-0.28, 0.12], [-0.08, 0.1], [0, -0.1], [-0.2, -0.28], [-0.46, -0.16]]);
      p.blob(sea.red, [[0.1, -0.12], [0.34, -0.2], [0.5, -0.04], [0.44, 0.14], [0.14, 0.18]]);
      for (const [x, y] of [[0.3, -0.36], [0.46, -0.32]] as const) {
        p.line(sea.red, 0.045, [x - 0.02, -0.14], [x, y]);
        eye(p, sea, x, y, 0.07, 'up');
      }
      p.arc(sea.line, 0.028, 0.4, 0.12, 0.06, 1.2 * Math.PI, 1.8 * Math.PI);
      p.limb(sea.red, [[0.4, 0.1], [0.62, 0.06]], [0.05, 0.05]);
      // The suitcase
      p.arc(sea.line, 0.03, 0.72, 0.08, 0.07, Math.PI, TAU);
      p.box(sea.gold, 0.54, 0.08, 0.36, 0.27, 0.04);
      for (const x of [0.62, 0.8]) p.flat(sea.plum, x, 0.08, 0.04, 0.27);
    });
  },
  // Eight arms, eight cups
  (pen, sea) => {
    const arms: readonly (readonly Dot[])[] = [[[-0.2, 0.2], [-0.56, 0.3], [-0.74, 0]], [[-0.16, 0.28], [-0.46, 0.5], [-0.66, 0.42]], [[-0.06, 0.3], [-0.16, 0.5], [-0.3, 0.52]], [[0.06, 0.3], [0.16, 0.5], [0.3, 0.52]], [[0.16, 0.28], [0.46, 0.5], [0.66, 0.42]], [[0.2, 0.2], [0.56, 0.3], [0.74, 0]]];
    for (const arm of arms) pen.limb(sea.plum, arm, [0.12, 0.08, 0.035]);
    for (const [i, [x, y]] of ([[-0.74, -0.04], [0.74, -0.04]] as const).entries()) {
      pen.arc(sea.line, 0.035, x + (i ? 0.13 : -0.13), y - 0.06, 0.05, 0, TAU);
      pen.box(i ? sea.gold : sea.white, x - 0.12, y - 0.15, 0.24, 0.2, [0.02, 0.02, 0.09, 0.09]);
    }
    pen.blob(sea.plum, [[0, -0.56], [0.34, -0.36], [0.34, 0], [0.22, 0.28], [-0.22, 0.28], [-0.34, 0], [-0.34, -0.36]]);
    for (const [x, y] of [[-0.16, -0.36], [0.06, -0.42], [0.2, -0.28]]) pen.disc(light(sea.look, sea.plum, 0.4), x, y, 0.05);
    for (const s of [-1, 1]) eye(pen, sea, s * 0.13, 0, 0.09);
    smile(pen, sea.line, 0, 0.2, 0.09);
  },
  // Reads in a shell chair
  (pen, sea) => {
    pen.at(-0.24, 0.5, 1, (p) => scallop(p, sea.rose, 0.72, -0.1));
    pen.limb(sea.gold, [[-0.16, -0.16], [-0.22, 0.16], [-0.06, 0.4], [0.14, 0.44], [0.18, 0.32], [0.08, 0.3]], [0.1, 0.17, 0.11, 0.06, 0.045, 0.03]);
    for (const y of [-0.02, 0.12, 0.26]) pen.line(deep(sea.look, sea.gold, 0.34), 0.026, [-0.22, y], [-0.08, y + 0.02]);
    pen.blob(sea.gold, [[-0.24, -0.4], [-0.04, -0.46], [0.08, -0.3], [0.38, -0.2], [0.36, -0.1], [0.04, -0.12], [-0.22, -0.16]]);
    for (const x of [-0.2, -0.08, 0.04]) pen.disc(sea.orange, x - 0.02, -0.46 + Math.abs(x + 0.08) * 0.4, 0.045);
    eye(pen, sea, 0.0, -0.29, 0.07, 'side');
    pen.poly(sea.blue, [[0.14, 0.02], [0.34, 0.12], [0.36, 0.38], [0.16, 0.28]]);
    pen.poly(sea.white, [[0.34, 0.12], [0.54, 0.0], [0.56, 0.26], [0.36, 0.38]]);
    pen.limb(sea.gold, [[-0.12, 0.08], [0.14, 0.18]], [0.05, 0.035]);
  },
  // The bath is just large enough
  (pen, sea) => {
    pen.ball(sea.gold, 0, 0.08, 0.46, 0.42);
    for (let i = 0; i < 9; i++) {
      const a = Math.PI * (1.02 + i * 0.12);
      pen.poly(sea.orange, [polar(0.42, a - 0.09, 0, 0.08), polar(0.62, a, 0, 0.08), polar(0.42, a + 0.09, 0, 0.08)]);
    }
    for (const s of [-1, 1]) {
      pen.blob(sea.orange, [[s * 0.4, 0], [s * 0.66, -0.14], [s * 0.64, 0.12]]);
      eye(pen, sea, s * 0.18, -0.06, 0.1, 'up');
    }
    pen.ball(sea.rose, 0, 0.1, 0.09, 0.06);
    pen.form(sea.white, (c) => {
      c.moveTo(-0.74, 0.18);
      c.lineTo(0.74, 0.18);
      c.quadraticCurveTo(0.66, 0.56, 0.4, 0.56);
      c.lineTo(-0.4, 0.56);
      c.quadraticCurveTo(-0.66, 0.56, -0.74, 0.18);
    });
    for (const x of [-0.42, -0.14, 0.14, 0.42]) pen.line(sea.blue, 0.05, [x, 0.27], [x * 0.8, 0.47]);
    for (const [x, y, r] of [[-0.52, 0.14, 0.12], [-0.36, 0.08, 0.09], [0.5, 0.13, 0.11], [0.62, 0.02, 0.07], [0.34, 0.12, 0.08]]) pen.ball(lerpColor(sea.white, sea.blue, 0.16), x, y, r);
  },
  // Sweeps, and it is never enough
  (pen, sea) => {
    pen.line(sea.sand, 0.045, [0.5, -0.4], [0.34, 0.34]);
    pen.poly(sea.gold, [[0.26, 0.3], [0.44, 0.34], [0.5, FLOOR], [0.12, FLOOR]]);
    const back: Dot[] = [[0.16, -0.26], [-0.16, -0.24], [-0.36, 0], [-0.32, 0.28], [-0.5, 0.46]];
    pen.poly(sea.red, [[-0.42, 0.36], [-0.66, 0.34], [-0.78, 0.5], [-0.6, FLOOR], [-0.4, 0.52]]);
    for (const [x, y] of [[-0.2, 0.06], [-0.18, 0.18], [-0.2, 0.3]]) pen.line(sea.red, 0.03, [x, y], [x + 0.14, y + 0.12]);
    pen.limb(sea.red, back, [0.13, 0.17, 0.16, 0.12, 0.07]);
    for (const [a, b] of [[[-0.16, -0.4], [-0.08, -0.1]], [[-0.5, -0.1], [-0.2, 0.02]], [[-0.48, 0.18], [-0.2, 0.2]]] as const) pen.line(light(sea.look, sea.red, 0.5), 0.045, a, b);
    for (const k of [0, 1]) pen.curve(sea.red, 0.026, [[0.24, -0.34], [0.1, -0.62 - k * 0.12], [-0.3, -0.66 - k * 0.1]]);
    pen.line(sea.red, 0.05, [0.02, -0.1], [0.42, -0.02]);
    eye(pen, sea, 0.16, -0.36, 0.08, 'side');
  },
  // Asleep, and the bed knows it
  (pen, sea) => {
    pen.at(-0.5, 0.52, 1, (p) => scallop(p, sea.orange, 0.62, -0.35));
    pen.box(sea.white, -0.62, 0.22, 0.34, 0.2, 0.09);
    pen.ball(sea.leaf, -0.3, 0.16, 0.17, 0.14);
    eye(pen, sea, -0.32, 0.15, 0.07, 'shut');
    const quilt = (c: Ctx) => {
      c.moveTo(-0.22, FLOOR);
      c.bezierCurveTo(-0.24, -0.16, 0.56, -0.22, 0.76, 0.3);
      c.lineTo(0.78, FLOOR);
      c.closePath();
    };
    pen.form(sea.green, quilt);
    pen.clip(quilt, () => {
      for (let i = 0; i < 8; i++) pen.poly(sea.gold, Array.from({ length: 6 }, (_, k): Dot => polar(0.1, k * 1.047, -0.06 + (i % 4) * 0.24 + (i > 3 ? 0.12 : 0), 0.1 + Math.floor(i / 4) * 0.23)), 0.02);
    });
    pen.box(sea.sand, -0.7, 0.5, 1.5, 0.1, 0.05);
    if (pen.pixel > 40) for (const [x, y, r] of [[-0.1, -0.24, 0.05], [0.04, -0.42, 0.07]]) pen.ball(withAlpha(sea.white, 0.5), x, y, r, r, 0, 0);
  },
  // Cooks, with both scissors
  (pen, sea) => {
    table(pen, sea, 0, sea.sand);
    pen.at(-0.02, -0.06, 1, (p) => {
      for (const s of [-1, 1]) {
        for (const k of [0, 1]) p.limb(sea.red, [[s * 0.24, 0.1], [s * (0.44 + k * 0.06), 0.14 + k * 0.06], [s * (0.48 + k * 0.1), 0.34 + k * 0.1]], [0.045, 0.035, 0.018]);
        p.limb(sea.red, [[s * 0.26, -0.02], [s * 0.5, -0.12], [s * 0.54, -0.28]], [0.05, 0.045, 0.04]);
        p.at(s * 0.56, -0.38, 1, (q) => {
          q.form(sea.red, (c) => {
            c.moveTo(-0.06, 0.12);
            c.bezierCurveTo(-0.2, 0, -0.16, -0.2, -0.02, -0.24);
            c.lineTo(0.02, -0.06);
            c.lineTo(0.12, -0.2);
            c.bezierCurveTo(0.2, -0.08, 0.14, 0.1, 0.04, 0.12);
            c.closePath();
          });
        }, s * 0.25, s < 0);
        p.line(sea.red, 0.045, [s * 0.1, -0.1], [s * 0.12, -0.26]);
      }
      p.ball(sea.red, 0, 0.04, 0.34, 0.2);
      for (const s of [-1, 1]) eye(p, sea, s * 0.12, -0.3, 0.075);
      smile(p, sea.line, 0, 0.1, 0.1);
    });
    pen.box(sea.blue, -0.18, 0.04, 0.36, 0.17, [0.02, 0.02, 0.08, 0.08]);
    weed(pen, sea.leaf, 0, 0.05, 0.16, 0.03);
  },
  // Has the sofa for itself, all five ends of it
  (pen, sea) => {
    pen.box(sea.blue, -0.74, -0.02, 1.48, 0.44, 0.16);
    for (const s of [-1, 1]) pen.box(sea.blue, s * 0.66 - 0.13, 0.14, 0.26, 0.4, 0.12);
    pen.at(0.02, 0.06, 1, (p) => {
      p.blob(sea.orange, Array.from({ length: 10 }, (_, i): Dot => polar(i % 2 ? 0.24 : 0.52, (i / 10) * TAU - Math.PI / 2)));
      if (p.pixel > 34) for (let i = 0; i < 5; i++) for (const r of [0.22, 0.34]) p.disc(sea.gold, ...polar(r, (i / 5) * TAU - Math.PI / 2), 0.034);
      for (const s of [-1, 1]) eye(p, sea, s * 0.1, -0.04, 0.07, 'shut');
      smile(p, sea.line, 0, 0.1, 0.08);
    }, 0.12);
    pen.box(light(sea.look, sea.blue, 0.2), -0.56, 0.36, 1.12, 0.2, 0.07);
  },
  // Plays the harp that a gorgonian left behind
  (pen, sea) => {
    pen.limb(sea.gold, [[0.7, FLOOR], [0.74, -0.1], [0.56, -0.5], [0.22, -0.34], [0.12, -0.5]], [0.06, 0.05, 0.05, 0.045, 0.04]);
    for (let i = 0; i < 5; i++) pen.line(sea.white, 0.018, [0.3 + i * 0.09, -0.38 - i * 0.012], [0.4 + i * 0.07, 0.44]);
    pen.limb(sea.gold, [[0.34, 0.48], [0.74, 0.5]], [0.05, 0.06]);
    pen.at(-0.3, 0, 1, (p) => {
      p.blob(sea.rose, [[0, -0.7], [0.22, -0.38], [0.2, 0], [0, 0.1], [-0.2, 0], [-0.22, -0.38]]);
      for (const s of [-1, 1]) p.blob(sea.rose, [[s * 0.1, -0.62], [s * 0.36, -0.44], [s * 0.16, -0.34]]);
      for (const [i, x] of [-0.18, -0.06, 0.06, 0.16].entries()) p.limb(sea.rose, [[x, 0.02], [x * 1.6, 0.3], [x * 2 + (i % 2 ? 0.05 : -0.05), 0.5]], [0.06, 0.045, 0.02]);
      p.limb(sea.rose, [[0.14, -0.02], [0.46, 0.1], [0.72, -0.1]], [0.05, 0.035, 0.05]);
      for (const s of [-1, 1]) eye(p, sea, s * 0.1, -0.16, 0.075, 'shut');
      smile(p, sea.line, 0, 0, 0.06, 0.028);
    });
  },
  // Counts the pearls
  (pen, sea) => {
    table(pen, sea, 0.3, sea.rose);
    for (const [x, y] of [[0.14, 0.11], [0.28, 0.11], [0.42, 0.11], [0.21, 0.0], [0.35, 0.0], [0.28, -0.11]]) pen.ball(sea.white, x, y, 0.066);
    pen.at(-0.36, 0.12, 0.92, (p) => {
      p.form(sea.blue, (c) => {
        c.moveTo(-0.3, 0.44);
        c.quadraticCurveTo(-0.44, 0.48, -0.5, 0.42);
        c.quadraticCurveTo(-0.2, 0.2, -0.04, -0.12);
        c.quadraticCurveTo(0.02, -0.34, 0.16, -0.34);
        c.quadraticCurveTo(0.36, -0.32, 0.32, -0.1);
        c.quadraticCurveTo(0.24, 0.1, 0.38, 0.44);
        c.closePath();
      });
      p.ball(sea.orange, -0.16, 0.06, 0.32, 0.3);
      p.curve(deep(sea.look, sea.orange, 0.45), 0.05, [[-0.16, 0.06], [-0.06, 0.02], [-0.12, -0.08], [-0.28, -0.02], [-0.28, 0.16], [-0.06, 0.22], [0.06, 0.02], [-0.08, -0.18]]);
      for (const x of [0.12, 0.28]) {
        p.line(sea.blue, 0.05, [x, -0.28], [x + 0.03, -0.5]);
        eye(p, sea, x + 0.03, -0.52, 0.07, 'side');
      }
      smile(p, sea.line, 0.24, -0.16, 0.06, 0.028);
    });
  },
  // Practises looking elegant in front of a mirror
  (pen, sea) => {
    pen.ball(sea.gold, 0.56, -0.06, 0.25, 0.38);
    pen.disc(lerpColor(sea.white, sea.blue, 0.3), 0.56, -0.06, 0.18, 0.31);
    pen.line(sea.white, 0.04, [0.48, -0.1], [0.6, -0.24]);
    pen.limb(sea.gold, [[0.56, 0.32], [0.56, FLOOR]], [0.04, 0.1]);
    pen.at(-0.18, 0.02, 1, (p) => {
      p.poly(sea.gold, [[0.12, -0.24], [-0.08, -0.5], [-0.42, -0.66], [-0.24, -0.16]]);
      p.poly(sea.gold, [[0.12, 0.24], [-0.08, 0.44], [-0.42, 0.54], [-0.24, 0.16]]);
      p.blob(sea.white, [[-0.26, 0], [-0.52, -0.2], [-0.48, 0], [-0.52, 0.2]]);
      const trace = (c: Ctx) => traceSmooth(c, [[0.36, 0.02], [0.14, -0.28], [-0.12, -0.3], [-0.32, 0], [-0.12, 0.3], [0.14, 0.28]]);
      p.form(sea.white, trace);
      p.clip(trace, () => {
        for (const x of [0.18, -0.04, -0.24]) p.line(x === -0.04 ? sea.gold : sea.line, 0.09, [x, -0.5], [x, 0.5]);
      });
      eye(p, sea, 0.18, -0.06, 0.07, 'side');
      p.limb(sea.red, [[0.32, 0.06], [0.4, 0.03]], [0.035, 0.03]);
    });
  },
];

/** Flats with room for a lamp on the ceiling */
const LIT = new Set([0, 2, 9, 11]);

/** To let: a lamp, a rug, one chair, and a picture that somebody left */
const EMPTY: Flat = (pen, sea, roll) => {
  pen.disc(sea.rose, -0.05, FLOOR + 0.02, 0.6, 0.07);
  pen.at(roll < 0.5 ? 0.34 : -0.34, FLOOR, 1, (p) => scallop(p, roll < 0.5 ? sea.rose : sea.gold, 0.44, 0.08));
  if (roll < 0.35) pen.at(-0.4, FLOOR, 1, (p) => whelk(p, sea.sand, 0.6));
  else weed(pen, sea.leaf, roll < 0.5 ? -0.4 : 0.4, FLOOR, 0.6, 0.06);
  pen.box(sea.gold, -0.24, -0.46, 0.44, 0.34, 0.03);
  pen.flat(sea.blue, -0.19, -0.41, 0.34, 0.24);
  pen.disc(sea.white, -0.02, -0.28, 0.07);
};

/** What the wall of a flat is made of; the outline is the inner edge of the wall */
function coralWall(pen: Pen, shape: readonly Dot[], [cx, cy]: Dot, kind: number, tone: string, tip: string, thick: number) {
  if (kind === 0) return;
  if (pen.pixel * thick < 3) {
    // Too small for an ornament: only its colour
    pen.stroke(tone, thick * 1.2, roundCell(shape));
    return;
  }
  const n = shape.length;
  let left = 0;
  const step = kind === 2 ? thick * 0.7 : thick * 1.15;
  for (let i = 0; i < n; i++) {
    const [a, b] = [between(shape[(i + n - 1) % n], shape[i], 0.5), between(shape[i], shape[(i + 1) % n], 0.5)];
    const long = (Math.hypot(shape[i][0] - a[0], shape[i][1] - a[1]) + Math.hypot(b[0] - shape[i][0], b[1] - shape[i][1])) * 0.92;
    for (; left < long; left += step) {
      const t = left / long;
      const [p, q] = [between(a, shape[i], t), between(shape[i], b, t)];
      const [x, y] = between(p, q, t);
      const out = Math.atan2(y - cy, x - cx);
      const at = (r: number, side = 0): Dot => [x + Math.cos(out) * r - Math.sin(out) * side, y + Math.sin(out) * r + Math.cos(out) * side];
      if (kind === 1) pen.disc(tone, ...at(thick * 0.5), thick * 0.24);
      else if (kind === 2) pen.line(tone, thick * 0.2, at(thick * 0.22), at(thick * 0.78));
      else if (kind === 3) {
        pen.disc(tone, ...at(thick * 0.5), thick * 0.36);
        pen.disc(tip, ...at(thick * 0.5), thick * 0.16);
      } else if (kind === 4) pen.facet(tone, at(thick * 0.2, -thick * 0.36), at(thick * 0.85), at(thick * 0.2, thick * 0.36));
      else pen.arc(tone, thick * 0.16, ...at(thick * 0.5), thick * 0.3, out, out + Math.PI);
    }
    left -= long;
  }
}

/** Rows of a block; the last one is open water with the roof below it */
const BLOCK = 5;

// scheme-mode: semantic — bg tints the water, foregrounds colour the flats, the walls stay pale
export const coralPolypFlats: PatternGenerator = {
  name: 'coral-polyp-flats',
  displayName: 'Coral Polyp Flats',
  description:
    'The reef is a block of flats with thin walls. A clownfish waters the plants, the eel hears everything with a cup on the wall, a hermit crab views a flat every day and takes none, and on the roof seaweed hangs up to dry.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const tenants = getParam(options, paramDefs, 'tenants');
    const coralKinds = getParam(options, paramDefs, 'coralKinds');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.265, 62) * cellSize;
    const [slideX, slideY, first, hue, firstEmpty] = rolls(forkRand(rand), 5);
    const siteAt = forkPlaces(rand);
    const flatAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.022);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const by = (level: number) => lerpColor(ink, pale, level);
    const tone = (hueOf: number, level: number, grey: number) => (single ? by(grey) : near(look, hueOf, level));
    const sea: Sea = {
      look,
      line: lerpColor(ink, near(look, 230, 0.12), 0.3),
      white: lerpColor(pale, '#ffffff', single ? 0 : 0.4),
      sand: tone(36, 0.72, 0.7),
      red: tone(4, 0.5, 0.5),
      orange: tone(22, 0.6, 0.72),
      gold: tone(46, 0.74, 0.86),
      rose: tone(345, 0.64, 0.62),
      plum: tone(290, 0.46, 0.56),
      green: tone(150, 0.52, 0.6),
      leaf: tone(110, 0.62, 0.74),
      blue: tone(208, 0.56, 0.5),
      grey: by(0.6),
    };
    const water = night ? lerpColor(tone(205, 0.24, 0.12), bg, 0.35) : lerpColor(tone(196, 0.72, 0.62), bg, 0.3);
    const wave = lerpColor(water, pale, night ? 0.1 : 0.32);
    pen.flat(water, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    // Dark rooms behind pale walls, so that the plan of the house reads from far away
    const rooms = single ? [0.16, 0.26, 0.2, 0.32].map(by) : [near(look, 215, 0.24), near(look, 185, 0.32), near(look, 280, 0.28), near(look, 160, 0.3), near(look, 340, 0.34)].map((color) => lerpColor(color, near(look, 205, 0.26), 0.34));
    const walls = single
      ? [by(0.94), by(0.84), by(0.9)]
      : [near(look, 12, 0.76), near(look, 38, 0.86), near(look, 345, 0.8), near(look, 24, 0.82), near(look, 280, 0.8)].map((color, i) => lerpColor(color, pale, [0.3, 0.45, 0.3, 0.2, 0.45][i]));

    const [offX, offY] = [(slideX - 0.5) * 6, (slideY - 0.5) * 0.7 - 0.42];
    const rowHigh = 0.93;
    const isWater = (row: number) => wrap(row, BLOCK) === 2;
    const siteOf = (col: number, row: number): Site => {
      const [a, b, c] = rolls(siteAt(row, col), 3);
      const big = wrap(col * 2 + row * 3, 5) === 0;
      return {
        x: offX + (col + wrap(row, 2) * 0.5) * 1.12 + (a - 0.5) * 0.3,
        y: offY + row * rowHigh + (b - 0.5) * 0.22,
        weight: big ? 0.36 : c * 0.16,
        wet: isWater(row),
      };
    };
    const [r0, r1] = [Math.floor((-halfY - offY) / rowHigh) - 1, Math.ceil((halfY - offY) / rowHigh) + 1];
    const [c0, c1] = [Math.floor((-halfX - offX) / 1.12) - 2, Math.ceil((halfX - offX) / 1.12) + 1];
    const thick = 0.075;
    /** One coat of paint for each house */
    const wallOf = (row: number) => walls[wrap(Math.floor((row - 2) / BLOCK) + Math.floor(hue * 7), walls.length)];

    interface Room {
      col: number;
      row: number;
      site: Site;
      around: Site[];
    }
    const home: Room[] = [];
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) {
      const around: Site[] = [];
      for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) if (i || j) around.push(siteOf(col + i, row + j));
      const site = siteOf(col, row);
      if (Math.abs(site.x) < halfX + 1 && Math.abs(site.y) < halfY + 1) home.push({ col, row, site, around });
    }

    // Light from above in the open water
    for (const { col, row, site } of home) if (isWater(row)) {
      const y = site.y;
      pen.curve(wave, 0.035, [[site.x - 0.5, y - 0.12], [site.x - 0.2, y - 0.18], [site.x + 0.1, y - 0.1], [site.x + 0.42, y - 0.18]]);
      const what = wrap(col + Math.floor(first * 5), 5);
      const [roll] = rolls(flatAt(row, col), 1);
      if (what === 0) {
        // Seaweed on the line
        pen.line(sea.sand, 0.05, [site.x - 0.56, y - 0.38], [site.x - 0.56, y + 0.9]);
        pen.line(sea.sand, 0.05, [site.x + 0.56, y - 0.38], [site.x + 0.56, y + 0.9]);
        pen.curve(sea.white, 0.022, [[site.x - 0.56, y - 0.34], [site.x, y - 0.26], [site.x + 0.56, y - 0.34]]);
        for (let i = 0; i < 5; i++) {
          const x = site.x - 0.4 + i * 0.2;
          const color = [sea.leaf, sea.green, sea.red, sea.leaf, sea.plum][i];
          pen.limb(color, [[x, y - 0.29], [x + 0.04, y - 0.12], [x - 0.03, y + 0.04], [x + 0.02, y + 0.16]], [0.05, 0.065, 0.055, 0.015]);
          pen.line(sea.gold, 0.03, [x, y - 0.33], [x, y - 0.25]);
        }
        pen.at(site.x + 0.1, y + 0.3, 0.42, (p) => fish(p, sea, sea.gold, sea.blue, sea.orange, 'up', 2), -0.3);
      } else if (what === 2) pen.at(site.x, y + 0.02, 0.5, (p) => {
        // Comes home late
        p.limb(sea.leaf, [[0.1, 0.1], [0.3, 0.44], [0.1, 0.62]], [0.12, 0.12, 0.03]);
        p.limb(sea.leaf, [[-0.4, 0.14], [-0.66, 0.3]], [0.09, 0.03]);
        p.ball(sea.leaf, 0.68, -0.06, 0.22, 0.17);
        eye(p, sea, 0.74, -0.1, 0.06);
        p.form(sea.orange, (c) => {
          c.moveTo(-0.56, 0.16);
          c.bezierCurveTo(-0.5, -0.5, 0.42, -0.5, 0.52, 0.16);
          c.quadraticCurveTo(0, 0.34, -0.56, 0.16);
        });
        for (const x of [-0.28, 0, 0.28]) p.disc(sea.sand, x, -0.06 + Math.abs(x) * 0.2, 0.1, 0.12);
      }, -0.08, roll < 0.5);
      else if (what === 3) for (const [i, [dx, dy]] of ([[-0.3, 0], [0.02, -0.12], [0.1, 0.16], [0.4, 0.02]] as const).entries()) pen.at(site.x + dx, y + dy, 0.28, (p) => fish(p, sea, i % 2 ? sea.blue : sea.rose, sea.white, sea.gold, 'calm', 1), 0, roll < 0.5);
      else if (what === 1) {
        // A chimney
        pen.at(site.x, y + 0.75, 1, (p) => whelk(p, sea.rose, 1));
        for (const [dx, dy, r] of [[0.06, -0.4, 0.07], [0.16, -0.58, 0.09], [0.06, -0.78, 0.06]]) pen.arc(sea.white, 0.026, site.x + dx, y + dy, r, 0, TAU);
      } else for (const [dx, h] of [[-0.3, 0.9], [0, 1.2], [0.34, 1]]) weed(pen, dx ? sea.green : sea.leaf, site.x + dx, y + 0.85, h, 0.07);
    }

    // First all walls with their shadow, then the rooms
    const solid = home.filter(({ row }) => !isWater(row));
    ctx.lineJoin = 'round';
    for (const [grow, color] of [[0.05, sea.line], [0.022, '']] as const) for (const { row, site, around } of solid) {
      const shape = cellAround(site, around, -grow);
      if (shape.length < 3) continue;
      pen.form(color || wallOf(row), roundCell(shape), 0);
    }
    // Fill the gaps where three walls meet
    for (const { row, site, around } of solid) for (const [x, y] of cellAround(site, around, 0)) {
      const reach = (x - site.x) ** 2 + (y - site.y) ** 2 - site.weight;
      if (!around.some((other) => other.wet && (x - other.x) ** 2 + (y - other.y) ** 2 - other.weight < reach + 0.02)) pen.disc(wallOf(row), x, y, 0.21);
    }
    for (const { col, row, site, around } of solid) {
      const plain = cellAround(site, around, 0);
      const shape = cellAround(site, around, thick);
      if (shape.length < 3) continue;
      const wall = wallOf(row);
      const [cx, cy] = [plain.reduce((sum, [x]) => sum + x, 0) / plain.length, plain.reduce((sum, [, y]) => sum + y, 0) / plain.length];
      const serial = col * 5 + row * 3;
      const kind = wrap(serial, coralKinds);
      const [roll, empty] = rolls(flatAt(row, col), 2);
      const edge = single ? by(0.5) : near(look, [4, 24, 330, 285, 160][kind % 5], 0.56);
      coralWall(pen, shape, [cx, cy], kind, edge, sea.white, thick * 1.05);
      const trace = roundCell(shape);
      const paper = rooms[wrap(col * 2 + row + Math.floor(firstEmpty * 5), rooms.length)];
      pen.form(paper, trace, 0.03);
      // The room fits between its nearest walls
      const high = Math.max(...shape.map(([, y]) => y)) - Math.min(...shape.map(([, y]) => y));
      const wide = Math.max(...shape.map(([x]) => x)) - Math.min(...shape.map(([x]) => x));
      const middle = (Math.max(...shape.map(([, y]) => y)) + Math.min(...shape.map(([, y]) => y))) / 2;
      const size = Math.min(high * 0.56, wide * 0.5);
      pen.clip(trace, () => pen.at(cx, middle, size, (room) => {
        const print = lerpColor(paper, pale, 0.12);
        if (room.pixel > 26) {
          if (wrap(serial, 3) === 0) for (let i = -4; i < 5; i++) room.flat(print, i * 0.34 - 0.05, -1.4, 0.1, 2.4);
          else if (wrap(serial, 3) === 1) for (let i = 0; i < 24; i++) room.disc(print, -1.1 + (i % 6) * 0.42 + (Math.floor(i / 6) % 2) * 0.21, -0.8 + Math.floor(i / 6) * 0.36, 0.05);
          else for (let i = 0; i < 5; i++) room.curve(print, 0.05, [[-1.5, -0.8 + i * 0.32], [-0.9, -0.72 + i * 0.32], [-0.3, -0.8 + i * 0.32], [0.3, -0.72 + i * 0.32], [0.9, -0.8 + i * 0.32], [1.5, -0.72 + i * 0.32]]);
        }
        room.flat(lerpColor(sea.sand, paper, 0.25), -2, FLOOR, 4, 2);
        room.line(lerpColor(sea.sand, paper, 0.6), 0.03, [-2, FLOOR], [2, FLOOR]);
        const who = wrap(col * 4 + row * 7 + Math.floor(first * FLATS.length), FLATS.length);
        if (LIT.has(who) && empty < tenants) lamp(room, sea, -0.42, -0.66);
        if (empty < tenants) FLATS[who](room, sea, roll);
        else {
          lamp(room, sea, 0.42, -0.5);
          EMPTY(room, sea, roll);
        }
      }, 0, wrap(serial, 7) > 3 && empty < tenants, 0.045));
      pen.stroke(lerpColor(wall, sea.white, 0.5), 0.018, roundCell(cellAround(site, around, thick - 0.018)));
    }
    ctx.restore();
  },
};
