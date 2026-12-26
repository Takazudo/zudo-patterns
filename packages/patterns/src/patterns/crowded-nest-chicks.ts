import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'chickSize', label: 'Chick Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'squeeze', label: 'Squeeze', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'parents', label: 'Parents', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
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

// ── Packing. Chicks share a round nest like stones in a wall. ─────────

interface Cell {
  outline: Dot[];
  x: number;
  y: number;
  /** Radius of the largest circle about (x, y) */
  r: number;
}

const ROUND = Array.from({ length: 26 }, (_, i): Dot => polar(1, (i / 26) * TAU));

/** The part of a polygon on the near side of the border between two weighted places */
function clipCell(outline: readonly Dot[], a: Dot, b: Dot, wa: number, wb: number): Dot[] {
  const [nx, ny] = [b[0] - a[0], b[1] - a[1]];
  const limit = (b[0] ** 2 + b[1] ** 2 - a[0] ** 2 - a[1] ** 2 + wa - wb) / 2;
  const side = ([x, y]: Dot) => x * nx + y * ny - limit;
  return outline.flatMap((from, i) => {
    const to = outline[(i + 1) % outline.length];
    const [s, t] = [side(from), side(to)];
    const cut: Dot[] = s < 0 !== t < 0 ? [between(from, to, s / (s - t))] : [];
    return s <= 0 ? [from, ...cut] : cut;
  });
}

function centre(outline: readonly Dot[]): Dot {
  let [area, x, y] = [0, 0, 0];
  outline.forEach(([ax, ay], i) => {
    const [bx, by] = outline[(i + 1) % outline.length];
    const part = ax * by - bx * ay;
    area += part;
    x += (ax + bx) * part;
    y += (ay + by) * part;
  });
  return Math.abs(area) < 1e-9 ? (outline[0] ?? [0, 0]) : [x / (3 * area), y / (3 * area)];
}

function packNest(rand: Rand, count: number, radius: number): Cell[] {
  const own = rolls(rand, 60);
  const ring = ROUND.map(([x, y]): Dot => [x * radius, y * radius]);
  let places = Array.from({ length: count }, (_, i): Dot => polar(radius * 0.86 * Math.sqrt((i + 0.4) / count), i * 2.39996 + own[0] * TAU + own[i + 1] * 0.7));
  const weights = places.map((_, i) => (own[i + 30] - 0.4) * 0.16 * (radius * radius) / Math.sqrt(count));
  let cells: Dot[][] = [];
  for (let turn = 0; turn < 12; turn++) {
    cells = places.map((a, i) => places.reduce<Dot[]>((outline, b, j) => (i === j ? outline : clipCell(outline, a, b, weights[i], weights[j])), ring));
    places = cells.map((outline, i) => (outline.length > 2 ? centre(outline) : places[i]));
  }
  return cells.filter((outline) => outline.length > 2).map((outline) => {
    const [x, y] = centre(outline);
    const r = Math.min(...outline.map((a, i) => {
      const b = outline[(i + 1) % outline.length];
      const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return long < 1e-6 ? 9 : Math.abs((b[0] - a[0]) * (a[1] - y) - (a[0] - x) * (b[1] - a[1])) / long;
    }));
    return { outline, x, y, r };
  });
}

/** Soft corners, and a little gap to the neighbours. `squeeze` presses a ball into its corner of the nest. */
function softShape({ outline, x, y, r }: Cell, squeeze: number): Dot[] {
  let points: Dot[] = outline.filter((a, i) => {
    const b = outline[(i + 1) % outline.length];
    return Math.hypot(a[0] - b[0], a[1] - b[1]) > r * 0.12;
  });
  for (let k = 0; k < 2; k++) points = points.flatMap((a, i): Dot[] => {
    const b = points[(i + 1) % points.length];
    return [between(a, b, 0.24), between(a, b, 0.76)];
  });
  return points.map(([px, py]) => {
    const a = Math.atan2(py - y, px - x);
    const far = Math.hypot(px - x, py - y);
    const reach = mix(Math.min(far, r * 1.02), far, squeeze) - r * 0.035;
    return polar(reach, a, x, y);
  });
}

// ── Chicks. A face fits into a circle with a radius of one. ─────────

interface Down {
  down: string;
  dark: string;
  pale: string;
  bill: string;
  throat: string;
  extra: string;
}

type Gaze = 'open' | 'sleep' | 'happy' | 'side' | 'sleepy';
interface Kind {
  tones: (look: Look) => Omit<Down, 'dark' | 'throat'> & { dark?: string };
  /** Marks on the fluff below the face */
  marks?: (pen: Pen, down: Down) => void;
  /** `on` tells what lies behind the eyes when it is not the fluff */
  eyes: { x: number; y: number; r: number; iris?: 'pale' | 'extra'; on?: 'pale' | 'dark' };
  bill: (pen: Pen, down: Down, open: boolean) => void;
  tuft?: (pen: Pen, down: Down) => void;
}

/** An open bill that points at us: both halves, and a warm throat between them */
function gape(pen: Pen, { bill, throat }: Down, w: number, h: number, y = 0.28) {
  pen.form(deep(pen.look, bill, 0.12), (c) => {
    c.moveTo(-w, y);
    c.quadraticCurveTo(-w * 0.5, y + h * 0.95, 0, y + h);
    c.quadraticCurveTo(w * 0.5, y + h * 0.95, w, y);
    c.closePath();
  }, 0.08);
  pen.form(throat, (c) => {
    c.moveTo(-w * 0.82, y);
    c.quadraticCurveTo(0, y + h * 1.36, w * 0.82, y);
    c.closePath();
  }, 0);
  pen.disc(light(pen.look, throat, 0.4), 0, y + h * 0.44, w * 0.26, h * 0.14);
  pen.form(bill, (c) => {
    c.moveTo(-w, y + h * 0.04);
    c.quadraticCurveTo(-w * 0.3, y - h * 0.8, 0, y - h * 0.72);
    c.quadraticCurveTo(w * 0.3, y - h * 0.8, w, y + h * 0.04);
    c.quadraticCurveTo(w * 0.3, y + h * 0.02, 0, y + h * 0.28);
    c.quadraticCurveTo(-w * 0.3, y + h * 0.02, -w, y + h * 0.04);
    c.closePath();
  }, 0.07);
}
const smallBill = (w: number, h: number, y = 0.2) => (pen: Pen, down: Down, open: boolean) => {
  if (open) gape(pen, down, Math.max(0.3, w * 1.6), Math.max(0.36, h * 1.3), y + 0.14);
  else {
    pen.form(down.bill, (c) => {
      c.moveTo(-w, y);
      c.quadraticCurveTo(0, y - h * 0.8, w, y);
      c.quadraticCurveTo(w * 0.4, y + h * 0.6, 0, y + h);
      c.quadraticCurveTo(-w * 0.4, y + h * 0.6, -w, y);
    }, 0.08);
    pen.line(deep(pen.look, down.bill, 0.55), 0.045, [-w * 0.7, y + 0.03], [0, y + h * 0.2], [w * 0.7, y + 0.03]);
  }
};
const plume = (...tips: Dot[]) => (pen: Pen, { down }: Down) => tips.forEach(([x, y], i) => pen.limb(down, [[x * 0.2, -0.74], [x * 0.7, y + 0.16], [x + (i % 2 ? 0.1 : -0.1), y]], [0.09, 0.07, 0.03], 0.07));

const KINDS: readonly Kind[] = [
  { // Yellow and round
    tones: (look) => ({ down: near(look, 47, 0.76), pale: lerpColor(near(look, 47, 0.86), look.pale, 0.5), bill: near(look, 22, 0.55), extra: near(look, 22, 0.6) }),
    eyes: { x: 0.4, y: -0.1, r: 0.12 },
    bill: smallBill(0.2, 0.3),
    tuft: plume([-0.16, -1.12], [0.06, -1.2], [0.26, -1.08]),
  },
  { // Owl
    tones: (look) => ({ down: lerpColor(near(look, 30, 0.5), lerpColor(look.ink, look.pale, 0.62), 0.6), pale: lerpColor(look.pale, near(look, 40, 0.8), look.single ? 0 : 0.2), bill: near(look, 42, 0.66), extra: near(look, 28, 0.4) }),
    marks: (pen, { pale, extra }) => {
      for (const s of [-1, 1]) {
        pen.ball(pale, s * 0.37, -0.05, 0.42, 0.46, s * 0.2, 0.06);
        for (let i = 0; i < 7; i++) pen.line(lerpColor(pale, extra, 0.35), 0.035, polar(0.28, i * 0.9 + 0.3, s * 0.37, -0.05), polar(0.37, i * 0.9 + 0.3, s * 0.37, -0.05));
      }
    },
    eyes: { x: 0.35, y: -0.06, r: 0.21, iris: 'pale', on: 'pale' },
    bill: smallBill(0.12, 0.28, 0.12),
    tuft: (pen, { down }) => {
      for (const s of [-1, 1]) pen.poly(down, [[s * 0.34, -0.74], [s * 0.82, -1.1], [s * 0.8, -0.5]], 0.08);
    },
  },
  { // Brown, always hungry
    tones: (look) => ({ down: lerpColor(near(look, 22, 0.44), look.pale, 0.14), pale: lerpColor(near(look, 30, 0.7), look.pale, 0.4), bill: near(look, 48, 0.8), extra: near(look, 8, 0.52) }),
    marks: (pen, { extra }) => pen.disc(extra, 0, 0.92, 0.62, 0.5),
    eyes: { x: 0.44, y: -0.2, r: 0.1 },
    bill: smallBill(0.24, 0.3, 0.14),
    tuft: plume([-0.3, -1.1], [0.3, -1.12]),
  },
  { // Duckling with a cap
    tones: (look) => ({ down: lerpColor(near(look, 50, 0.8), look.pale, 0.25), pale: look.pale, bill: near(look, 30, 0.62), extra: lerpColor(near(look, 28, 0.36), look.ink, 0.25) }),
    marks: (pen, { extra }) => {
      pen.blob(extra, [[0, -1.3], [0.7, -0.9], [0.5, -0.4], [0, -0.3], [-0.5, -0.4], [-0.7, -0.9]], 0);
      for (const s of [-1, 1]) pen.limb(extra, [[s * 0.66, -0.02], [s * 0.9, 0.04], [s * 1.2, 0.16]], [0.03, 0.07, 0.1], 0);
    },
    eyes: { x: 0.42, y: -0.08, r: 0.11 },
    bill: (pen, down, open) => {
      if (open) gape(pen, down, 0.42, 0.36, 0.34);
      else {
        pen.form(down.bill, (c) => {
          c.moveTo(-0.2, 0.12);
          c.quadraticCurveTo(0, 0.02, 0.2, 0.12);
          c.bezierCurveTo(0.24, 0.3, 0.44, 0.36, 0.4, 0.5);
          c.quadraticCurveTo(0, 0.68, -0.4, 0.5);
          c.bezierCurveTo(-0.44, 0.36, -0.24, 0.3, -0.2, 0.12);
        }, 0.08);
        for (const s of [-1, 1]) pen.disc(deep(pen.look, down.bill, 0.6), s * 0.09, 0.24, 0.035, 0.05);
      }
    },
  },
  { // Tit with a blue cap and a mask
    tones: (look) => ({ down: lerpColor(near(look, 60, 0.74), look.pale, 0.1), pale: look.pale, bill: lerpColor(look.ink, look.pale, 0.3), extra: near(look, 215, 0.46) }),
    marks: (pen, { pale, extra }) => {
      pen.disc(pale, 0, 0.02, 0.92, 0.56);
      pen.blob(extra, [[0, -1.4], [0.9, -1], [0.72, -0.4], [0, -0.3], [-0.72, -0.4], [-0.9, -1]], 0);
      pen.limb(deep(pen.look, extra, 0.5), [[-1.1, 0], [-0.4, -0.09], [0, -0.07], [0.4, -0.09], [1.1, 0]], [0.06, 0.09, 0.05, 0.09, 0.06], 0);
    },
    eyes: { x: 0.42, y: -0.08, r: 0.1, iris: 'pale', on: 'dark' },
    bill: smallBill(0.13, 0.2, 0.14),
  },
  { // Young crow
    tones: (look) => ({ down: lerpColor(look.ink, near(look, 260, 0.4), look.single ? 0.16 : 0.32), dark: look.night ? lerpColor(look.ink, look.pale, 0.5) : look.ink, pale: lerpColor(look.ink, look.pale, 0.34), bill: lerpColor(look.ink, look.pale, 0.58), extra: near(look, 200, 0.72) }),
    eyes: { x: 0.4, y: -0.14, r: 0.16, iris: 'extra' },
    bill: smallBill(0.24, 0.46, 0.1),
    tuft: plume([-0.24, -1.14], [0, -1.24], [0.24, -1.12]),
  },
  { // Pink with a long face
    tones: (look) => ({ down: lerpColor(near(look, 350, 0.62), look.pale, 0.24), pale: look.pale, bill: lerpColor(look.pale, near(look, 350, 0.6), 0.3), extra: lerpColor(look.ink, near(look, 330, 0.4), 0.2) }),
    eyes: { x: 0.42, y: -0.2, r: 0.11 },
    bill: (pen, down, open) => {
      if (open) return gape(pen, down, 0.32, 0.46, 0.3);
      const trace = (c: Ctx) => {
        c.moveTo(-0.17, -0.02);
        c.quadraticCurveTo(0, -0.14, 0.17, -0.02);
        c.bezierCurveTo(0.24, 0.3, 0.24, 0.5, 0.06, 0.76);
        c.quadraticCurveTo(-0.08, 0.8, -0.1, 0.66);
        c.bezierCurveTo(-0.24, 0.5, -0.22, 0.3, -0.17, -0.02);
      };
      pen.form(down.bill, trace, 0.08);
      pen.clip(trace, () => pen.flat(down.extra, -0.4, 0.44, 0.8, 0.5));
    },
    tuft: plume([0.1, -1.16], [-0.12, -1.06]),
  },
  { // Grey with a white face, like those from the far south
    tones: (look) => ({ down: lerpColor(look.ink, look.pale, 0.56), pale: look.pale, bill: lerpColor(look.ink, look.pale, 0.16), extra: lerpColor(look.ink, near(look, 215, 0.3), 0.2) }),
    marks: (pen, { pale, extra }) => {
      pen.blob(extra, [[0, -1.3], [0.86, -0.9], [0.98, 0], [0.6, 0.62], [-0.6, 0.62], [-0.98, 0], [-0.86, -0.9]], 0);
      for (const s of [-1, 1]) pen.disc(pale, s * 0.36, -0.02, 0.4, 0.46, s * 0.3);
    },
    eyes: { x: 0.36, y: -0.06, r: 0.12, on: 'pale' },
    bill: smallBill(0.12, 0.26, 0.1),
  },
];

type Trait = 'plain' | 'open' | 'sleep' | 'shell' | 'book' | 'cap' | 'turtle' | 'glasses' | 'worm';

function eyesOf(pen: Pen, kind: Kind, down: Down, gaze: Gaze) {
  const { look } = pen;
  const { x, y, r, iris, on } = kind.eyes;
  const dark = on === 'dark' ? look.pale : distinct(on === 'pale' ? down.pale : down.down, [look.ink, look.pale], 120);
  for (const s of [-1, 1]) {
    if (gaze === 'sleep' || gaze === 'happy') {
      pen.arc(dark, 0.075, s * x, y + (gaze === 'happy' ? 0.08 : -0.04), Math.max(0.13, r), gaze === 'happy' ? Math.PI + 0.25 : 0.25, gaze === 'happy' ? TAU - 0.25 : Math.PI - 0.25);
      continue;
    }
    const white = iris === 'extra' ? down.extra : look.pale;
    if (iris) pen.ball(white, s * x, y, r, undefined, 0, 0.05);
    const shift = gaze === 'side' ? r * 0.36 : 0;
    pen.disc(look.ink, s * x + shift, y, r * (iris ? 0.6 : 1), r * (iris ? 0.62 : 1.12));
    pen.disc(look.pale, s * x + shift - r * 0.26, y - r * 0.36, r * 0.24);
    if (gaze === 'sleepy') {
      pen.clip((c) => c.ellipse(s * x, y, r * 1.2, r * 1.3, 0, 0, TAU), () => pen.flat(on === 'pale' ? lerpColor(down.pale, down.down, 0.3) : down.down, s * x - 1, y - 1.02, 2, 1));
      pen.line(dark, 0.05, [s * x - r * 1.15, y - 0.02], [s * x + r * 1.15, y - 0.02]);
    }
  }
}

function chickFace(pen: Pen, kind: Kind, down: Down, trait: Trait, gaze: Gaze) {
  const { look } = pen;
  kind.marks?.(pen, down);
  const cheek = look.single ? lerpColor(down.down, look.ink, 0.2) : withAlpha(near(look, 6, 0.6), 0.5);
  eyesOf(pen, kind, down, gaze);
  for (const s of [-1, 1]) pen.disc(cheek, s * 0.62, 0.2, 0.13, 0.09);
  kind.bill(pen, down, trait === 'open' || trait === 'worm');
  if (trait === 'worm') pen.limb(near(look, 350, 0.6), [[-0.1, 0.2], [0.2, 0.06], [0.5, 0.3], [0.8, 0.1], [0.92, 0.26]], [0.06, 0.07, 0.07, 0.07, 0.05], 0.05);
  if (trait === 'glasses') {
    const rim = near(look, 5, 0.46);
    for (const s of [-1, 1]) {
      pen.disc(withAlpha(near(look, 200, 0.7), 0.35), s * kind.eyes.x, kind.eyes.y, 0.29);
      pen.arc(rim, 0.075, s * kind.eyes.x, kind.eyes.y, 0.29, 0, TAU);
    }
    pen.line(rim, 0.07, [-0.12, kind.eyes.y - 0.04], [0.12, kind.eyes.y - 0.04]);
  }
}

/** Things that lie on the chick, over its outline */
function belongings(pen: Pen, trait: Trait, down: Down, tone: string) {
  const { look } = pen;
  if (trait === 'shell') {
    const shell = lerpColor(look.pale, near(look, 200, 0.7), look.single ? 0.1 : 0.24);
    const trace = (c: Ctx) => {
      c.moveTo(-0.86, -0.46);
      c.bezierCurveTo(-0.84, -1.6, 0.84, -1.6, 0.86, -0.46);
      for (let i = 1; i <= 9; i++) c.lineTo(0.86 - (i / 9) * 1.72, i % 2 ? -0.66 - (i % 3) * 0.05 : -0.42);
      c.closePath();
    };
    pen.form(shell, trace, 0.08);
    for (const [x, y, r] of [[-0.4, -0.9, 0.08], [0.1, -1.14, 0.1], [0.5, -0.86, 0.06], [-0.1, -0.8, 0.05], [0.3, -1.02, 0.05], [-0.24, -1.16, 0.05]]) pen.disc(deep(look, shell, 0.45), x, y, r, r * 0.8);
  }
  if (trait === 'cap') {
    pen.form(tone, (c) => {
      c.moveTo(-0.78, -0.5);
      c.bezierCurveTo(-0.8, -1.3, 0.3, -1.6, 1.14, -0.94);
      c.bezierCurveTo(0.9, -1, 0.74, -0.9, 0.78, -0.5);
      c.closePath();
    }, 0.08);
    pen.limb(look.pale, [[-0.8, -0.5], [0, -0.68], [0.8, -0.5]], [0.12, 0.13, 0.12], 0.07);
    pen.ball(look.pale, 1.16, -0.9, 0.17, undefined, 0, 0.07);
    for (const [x, y] of [[-0.4, -0.88], [0, -1.06], [0.4, -0.94]]) pen.disc(look.pale, x, y, 0.08);
  }
  if (trait === 'book') {
    const cover = tone;
    pen.poly(cover, [[-0.92, 0.42], [0, 0.56], [0.92, 0.42], [0.92, 1.12], [0, 1.24], [-0.92, 1.12]], 0.08);
    for (const s of [-1, 1]) {
      pen.form(look.pale, (c) => {
        c.moveTo(0, 0.5);
        c.quadraticCurveTo(s * 0.4, 0.3, s * 0.84, 0.4);
        c.lineTo(s * 0.84, 1.02);
        c.quadraticCurveTo(s * 0.4, 0.94, 0, 1.12);
        c.closePath();
      }, 0.05);
      for (const k of [0, 1, 2]) pen.line(lerpColor(look.pale, look.ink, 0.5), 0.04, [s * 0.16, 0.6 + k * 0.14], [s * 0.7, 0.54 + k * 0.14]);
    }
    // A worm as a book mark
    pen.limb(near(look, 350, 0.58), [[0.06, 0.5], [0.12, 0.3], [0.04, 0.2]], [0.05, 0.05, 0.04], 0.04);
    for (const s of [-1, 1]) pen.ball(down.down, s * 0.94, 0.8, 0.16, 0.2, 0, 0.07);
  }
}

function drawTurtle(pen: Pen, outline: readonly Dot[], cell: Cell, green: string) {
  const { look } = pen;
  const shell = lerpColor(near(look, 100, 0.42), near(look, 40, 0.5), 0.35);
  const trace = (c: Ctx) => traceSmooth(c, outline);
  pen.form(shell, trace);
  pen.at(cell.x, cell.y, cell.r, (p) => {
    for (const [x, y, a] of [[-0.96, 0.4, 2.6], [0.96, 0.4, 0.5]]) p.at(x, y, 1, (q) => {
      q.ball(green, 0, 0, 0.3, 0.17, 0, 0.07);
      for (const k of [0.08, 0.2]) q.line(deep(look, green, 0.5), 0.035, [k, -0.08], [k + 0.04, 0.04]);
    }, a);
    // Plates of the shell
    p.poly(light(look, shell, 0.22), [[-0.4, -0.5], [0.4, -0.5], [0.62, 0.02], [0.36, 0.5], [-0.36, 0.5], [-0.62, 0.02]], 0.06);
    for (let i = 0; i < 6; i++) p.line(deep(look, shell, 0.5), 0.05, polar(0.62, (i / 6) * TAU + 0.05), polar(1.04, (i / 6) * TAU + 0.05));
    p.at(0, 0.28, 1, (q) => {
      q.ball(green, 0, 0, 0.56, 0.5, 0, 0.08);
      q.disc(light(look, green, 0.3), 0, 0.2, 0.36, 0.2);
      for (const [x, y] of [[-0.16, -0.32], [0.1, -0.36], [0.28, -0.24]]) q.disc(deep(look, green, 0.3), x, y, 0.06, 0.045);
      for (const s of [-1, 1]) {
        q.ball(look.pale, s * 0.26, -0.06, 0.13, undefined, 0, 0.045);
        q.disc(look.ink, s * 0.26 + 0.02, -0.05, 0.07);
      }
      // It opens its mouth as well as it can
      q.form(look.ink, (c) => {
        c.moveTo(-0.24, 0.14);
        c.quadraticCurveTo(0, 0.2, 0.24, 0.14);
        c.quadraticCurveTo(0, 0.5, -0.24, 0.14);
      }, 0.03);
      q.disc(near(look, 5, 0.56), 0, 0.27, 0.1, 0.05);
    });
  });
}

// ── Nest ─────────

function twigRing(pen: Pen, tones: readonly string[], line: string, rand: Rand, hollow: string) {
  const own = rolls(rand, 240);
  const outer = 1.02;
  pen.disc(withAlpha(pen.look.ink, 0.3), 0.06, 0.12, outer + 0.06);
  pen.disc(line, 0, 0, outer);
  const count = Math.max(40, Math.min(76, Math.round(pen.pixel * 0.55)));
  for (let i = 0; i < count; i++) {
    const [a, b, c] = [own[i * 3], own[i * 3 + 1], own[i * 3 + 2]];
    const r = mix(0.98, 0.84, i / count) + (a - 0.5) * 0.09;
    const from = i * 2.39996 + a;
    const span = 0.5 + b * 0.55;
    const lean = (c - 0.5) * 0.17;
    const points = [0, 0.5, 1].map((t): Dot => polar(r + lean * (t - 0.5) * 2 + (t === 0.5 ? 0.012 : 0), from + span * t));
    if (i % 9 === 0) points.push(polar(r + 0.18 + b * 0.08, from + span + 0.1));
    pen.curve(line, 0.062, points);
    pen.curve(tones[Math.floor(c * tones.length)], 0.04, points);
  }
  pen.disc(hollow, 0, 0, 0.8);
}

// ── Parents, one unit tall, feet on y = 0, looking down to the right ─────────

interface Plumage {
  coat: string;
  chest: string;
  wing: string;
  bill: string;
  line: string;
}

function tiredEye(pen: Pen, x: number, y: number, coat: string, shut = false) {
  const { look } = pen;
  const bag = lerpColor(coat, look.single ? look.ink : near(look, 290, 0.35), 0.45);
  pen.disc(bag, x, y + 0.028, 0.062, 0.05);
  if (shut) {
    pen.disc(coat, x, y - 0.012, 0.056, 0.045);
    pen.arc(look.ink, 0.017, x, y - 0.012, 0.04, 0.2, Math.PI - 0.2);
    return;
  }
  pen.ball(look.pale, x, y, 0.052, undefined, 0, 0.016);
  pen.disc(look.ink, x + 0.012, y + 0.018, 0.026);
  pen.clip((c) => c.ellipse(x, y, 0.053, 0.053, 0, 0, TAU), () => pen.flat(deep(look, coat, 0.12), x - 0.1, y - 0.1, 0.2, 0.1));
  pen.line(look.ink, 0.017, [x - 0.054, y + 0.002], [x + 0.054, y + 0.002]);
}

const worm = (pen: Pen, points: readonly Dot[]) => {
  const pink = pen.look.single ? pen.look.brights[0] : near(pen.look, 352, 0.6);
  pen.limb(pink, points, points.map((_, i) => (i === points.length - 1 ? 0.018 : 0.026)), 0.02);
  const spots = sampleLimb(points, [0.026], 4);
  for (let i = 2; i < spots.length - 1; i += 3) pen.line(deep(pen.look, pink, 0.4), 0.01, [spots[i][0] - 0.016, spots[i][1] - 0.012], [spots[i][0] + 0.016, spots[i][1] + 0.012]);
};

function parent(pen: Pen, { coat, chest, wing, bill, line }: Plumage, act: number) {
  const { look } = pen;
  const rim = 0.024;
  // Tail, a little ruffled
  for (const [x, y] of [[-0.62, -0.02], [-0.66, 0.1], [-0.56, 0.18]]) pen.limb(wing, [[-0.26, -0.18], [mix(-0.26, x, 0.6), mix(-0.18, y, 0.6)], [x, y]], [0.06, 0.05, 0.035], rim);
  for (const x of [-0.04, 0.1]) {
    pen.line(line, 0.044, [x, -0.1], [x + 0.02, 0.02]);
    pen.line(bill, 0.026, [x, -0.1], [x + 0.02, 0.02]);
    for (const d of [-0.05, 0.01, 0.06]) pen.line(bill, 0.024, [x + 0.02, 0.02], [x + 0.02 + d, 0.06]);
  }
  const body = (c: Ctx) => traceSmooth(c, [[0.12, -0.74], [-0.1, -0.66], [-0.28, -0.42], [-0.34, -0.2], [-0.2, -0.06], [0.06, -0.03], [0.25, -0.14], [0.32, -0.36], [0.28, -0.58]]);
  pen.form(coat, body, rim, line);
  pen.clip(body, () => {
    pen.blob(chest, [[0.1, -0.7], [0.4, -0.66], [0.42, -0.2], [0.2, 0.02], [0.02, -0.1], [0.1, -0.36]], 0);
    for (let i = 0; i < 8; i++) pen.curve(deep(look, chest, 0.3), 0.012, [[0.12 + (i % 3) * 0.06, -0.52 + Math.floor(i / 3) * 0.13], [0.14 + (i % 3) * 0.06, -0.49 + Math.floor(i / 3) * 0.13], [0.16 + (i % 3) * 0.06, -0.52 + Math.floor(i / 3) * 0.13]]);
  });
  const plumes = (c: Ctx) => traceSmooth(c, [[-0.04, -0.56], [0.1, -0.42], [0.08, -0.22], [-0.12, -0.1], [-0.44, 0.02], [-0.36, -0.2], [-0.24, -0.42]]);
  pen.form(wing, plumes, rim, line);
  pen.clip(plumes, () => {
    for (let j = 0; j < 2; j++) for (let i = 0; i < 4; i++) pen.arc(line, 0.012, -0.16 + i * 0.08 - j * 0.06, -0.42 + j * 0.11, 0.045, 0.2, Math.PI - 0.2);
    for (const k of [0, 1, 2]) pen.line(line, 0.012, [0.02 - k * 0.09, -0.18 + k * 0.02], [-0.22 - k * 0.05, -0.06 + k * 0.01]);
  });
  // One feather is out of place
  pen.curve(line, 0.014, [[-0.24, -0.46], [-0.34, -0.52], [-0.38, -0.6]]);
  const nod = [0.42, 0.3, 0.74, 0.2, 0.36][act];
  pen.at(0.16, -0.78, 1, (head) => {
    head.form(bill, (c) => {
      c.moveTo(0.12, -0.08);
      c.quadraticCurveTo(0.3, -0.07, 0.38, 0.02);
      c.quadraticCurveTo(0.26, 0.06, 0.13, 0.08);
      c.closePath();
    }, 0.022);
    head.ball(coat, 0, 0, 0.185, 0.175, 0, rim);
    head.clip((c) => c.ellipse(0, 0, 0.185, 0.175, 0, 0, TAU), () => head.disc(chest, 0.12, 0.17, 0.16, 0.12));
    for (const [x, y, dx] of [[-0.06, -0.16, -0.07], [0, -0.17, 0.01], [0.05, -0.165, 0.08]]) head.curve(line, 0.018, [[x, y], [x + dx * 0.4, y - 0.05], [x + dx, y - 0.08]]);
    head.line(deep(look, bill, 0.55), 0.012, [0.16, 0], [0.34, 0.022]);
    tiredEye(head, 0.065, -0.03, coat, act === 2);
    if (act === 3) {
      // Rollers in the crest
      for (const [x, y] of [[-0.12, -0.14], [-0.02, -0.19], [0.08, -0.17]]) head.ball(near(look, 330, 0.62), x, y, 0.045, 0.036, -0.2, 0.016);
    }
  }, nod);
  const [bx, by] = polar(0.36, nod, 0.16, -0.78);
  if (act === 0 || act === 3) worm(pen, [[bx - 0.06, by - 0.02], [bx + 0.02, by + 0.08], [bx - 0.03, by + 0.17], [bx + 0.05, by + 0.27], [bx, by + 0.34]]);
  if (act === 1) {
    // A net bag with the shopping
    pen.line(look.ink, 0.016, [bx - 0.03, by], [bx - 0.1, by + 0.2]);
    pen.line(look.ink, 0.016, [bx - 0.03, by], [bx + 0.08, by + 0.2]);
    pen.ball(lerpColor(look.pale, near(look, 200, 0.7), 0.35), bx - 0.01, by + 0.31, 0.13, 0.14, 0, 0.02);
    for (const [x, y] of [[-0.05, 0.27], [0.04, 0.33], [-0.03, 0.37]]) worm(pen, [[bx + x - 0.05, by + y], [bx + x, by + y - 0.03], [bx + x + 0.05, by + y + 0.01]]);
    for (const k of [-0.07, -0.01, 0.05]) {
      pen.line(withAlpha(look.ink, 0.6), 0.009, [bx + k - 0.04, by + 0.2], [bx + k + 0.05, by + 0.43]);
      pen.line(withAlpha(look.ink, 0.6), 0.009, [bx + k + 0.05, by + 0.2], [bx + k - 0.04, by + 0.43]);
    }
  }
  if (act === 4) {
    // The third cup today
    const cup = near(look, 5, 0.5);
    pen.at(0.44, -0.3, 1, (p) => {
      p.arc(cup, 0.026, 0.08, -0.01, 0.045, -1.5, 1.5);
      p.form(cup, (c) => c.roundRect(-0.08, -0.08, 0.16, 0.16, [0.01, 0.01, 0.04, 0.04]), 0.02);
      p.ball(deep(look, near(look, 25, 0.3), 0.3), 0, -0.08, 0.075, 0.022, 0, 0.014);
      for (const k of [-0.03, 0.03]) p.curve(look.night ? look.pale : lerpColor(look.ink, look.pale, 0.4), 0.014, [[k, -0.12], [k - 0.02, -0.17], [k + 0.015, -0.22]]);
    }, 0.12);
    pen.limb(wing, [[0.06, -0.44], [0.22, -0.34], [0.38, -0.27]], [0.06, 0.055, 0.035], rim);
  }
}

// scheme-mode: semantic — bg tints the leaves, foregrounds for down, bills and nests
export const crowdedNestChicks: PatternGenerator = {
  name: 'crowded-nest-chicks',
  displayName: 'Crowded Chick Nests',
  description:
    'Nests seen from above, so full that the chicks press together like stones in a wall: hungry and sleepy ones, one with an egg shell as a hat, one who reads, one that is clearly a turtle, and very tired parents who bring worms.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const chickSize = getParam(options, paramDefs, 'chickSize');
    const squeeze = getParam(options, paramDefs, 'squeeze');
    const parents = getParam(options, paramDefs, 'parents');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.315, 66);
    const [slideX, slideY, firstKind, firstAct, firstHue] = rolls(forkRand(rand), 5);
    const nestAt = forkPlaces(rand);
    const chickAt = forkPlaces(rand);
    const leafAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const green = single ? look.brights[0] : near(look, 145, 0.44);
    const ground = night ? toned(look, lerpColor(bg, green, 0.6), 0.17) : lerpColor(bg, green, single ? 0.16 : 0.3);
    const leafTones = [toned(look, green, night ? 0.36 : 0.5), toned(look, lerpColor(green, near(look, 62, 0.6), 0.4), night ? 0.44 : 0.58), toned(look, lerpColor(green, near(look, 195, 0.5), 0.4), night ? 0.32 : 0.46)];
    const wood = single ? toned(look, look.brights[0], 0.36) : lerpColor(near(look, 26, night ? 0.4 : 0.38), ink, 0.06);
    const twigs = single ? [toned(look, look.brights[0], 0.44), toned(look, look.brights[0], 0.6), toned(look, look.brights[0], 0.74)] : [near(look, 28, 0.46), lerpColor(near(look, 36, 0.62), pale, 0.1), near(look, 22, 0.36), lerpColor(near(look, 44, 0.7), pale, 0.25)];
    const line = night ? lerpColor(ink, wood, 0.16) : lerpColor(ink, wood, 0.2);
    const bright = single ? [toned(look, look.brights[0], 0.4), pale] : look.brights;
    const turtleGreen = single ? toned(look, look.brights[0], 0.55) : lerpColor(near(look, 120, 0.58), near(look, 60, 0.7), 0.25);
    const petal = single ? pale : lerpColor(near(look, 345, 0.7), pale, 0.55);
    const heart = single ? look.brights[0] : near(look, 46, 0.72);
    const throat = single ? toned(look, look.brights[0], 0.3) : near(look, 6, 0.48);

    pen.flat(ground, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const [across, down] = [2.56, 2.3];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 0.7];
    const rows = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 1] as const;
    const spotOf = (row: number, col: number): readonly [number, number, number, readonly number[]] => {
      const own = rolls(nestAt(row, col), 8);
      return [offX + (col + wrap(row, 2) / 2) * across + (own[0] - 0.5) * 0.26, offY + row * down + (own[1] - 0.5) * 0.22, 0.92 + own[2] * 0.18, own];
    };
    const nests: { x: number; y: number; size: number; own: readonly number[]; row: number; col: number }[] = [];
    for (let row = rows[0]; row <= rows[1]; row++) {
      const base = offX + (wrap(row, 2) / 2) * across;
      for (let col = Math.floor((-halfX - base) / across) - 1; col <= Math.ceil((halfX - base) / across) + 1; col++) {
        const [x, y, size, own] = spotOf(row, col);
        nests.push({ x, y, size, own, row, col });
      }
    }

    // A quiet carpet of leaves far below
    for (let row = Math.floor(-halfY / 0.5) - 1; row <= halfY / 0.5 + 1; row++) for (let col = Math.floor(-halfX / 0.62) - 1; col <= halfX / 0.62 + 1; col++) {
      const [jx, jy, turn, size] = rolls(leafAt(row, col, 1), 4);
      const tone = lerpColor(ground, leafTones[0], 0.2 + size * 0.22);
      pen.at((col + jx) * 0.62, (row + jy) * 0.5, 0.42 + size * 0.24, (p) => {
        p.form(tone, (c) => {
          c.moveTo(0, 0);
          c.quadraticCurveTo(0.5, -0.36, 1, 0);
          c.quadraticCurveTo(0.5, 0.36, 0, 0);
        }, 0);
        p.line(lerpColor(tone, ground, 0.6), 0.02, [0.06, 0], [0.9, 0]);
      }, turn * TAU);
    }
    // Branches from nest to nest, with leaves along them
    const leaf = (x: number, y: number, size: number, turn: number, tone: string) => pen.at(x, y, size, (p) => {
      const trace = (c: Ctx) => {
        c.moveTo(0, 0);
        c.bezierCurveTo(0.24, -0.34, 0.72, -0.3, 1, 0);
        c.bezierCurveTo(0.72, 0.3, 0.24, 0.34, 0, 0);
      };
      p.form(tone, trace, 0.07);
      p.clip(trace, () => p.form(deep(look, tone, 0.14), (c) => c.rect(0, 0, 1, 0.4), 0));
      p.line(light(look, tone, 0.4), 0.03, [0.05, 0], [0.9, 0]);
      for (const k of [0.3, 0.52, 0.72]) for (const s of [-1, 1]) p.line(light(look, tone, 0.4), 0.018, [k, 0], [k + 0.13, s * 0.17]);
    }, turn);
    const paths = nests.flatMap(({ x, y, row, col }) => ([[row, col + 1], [row + 1, col + wrap(row, 2)]] as const).map(([r, c]) => {
      const [x2, y2] = spotOf(r, c);
      const [bend] = rolls(leafAt(row, col, r - row + 5), 1);
      const [mx, my] = [(x + x2) / 2 + (bend - 0.5) * 0.3, (y + y2) / 2 + (bend - 0.5) * 0.44];
      return { path: [[x, y], [mx, my], [x2, y2]] as Dot[], key: [row, col, r - row] as const };
    }));
    for (const { path } of paths) {
      pen.limb(wood, path, [0.16, 0.085, 0.14]);
      const [a, b, c] = path;
      pen.curve(light(look, wood, 0.2), 0.02, [[a[0], a[1] - 0.05], [b[0], b[1] - 0.03], [c[0], c[1] - 0.05]]);
    }
    for (const { path, key } of paths) {
      const spots = sampleLimb(path, [0.1], 7);
      spots.slice(5, 11).forEach(([x, y], i) => {
        const [there, turn, size, tone] = rolls(leafAt(...key, i, 2), 4);
        if (there < 0.2) return;
        if (i % 3 === 1 && size < 0.55) {
          // Blossom in between
          for (const [dx, dy, r] of [[0.02, -0.06, 0.1], [0.13, 0.04, 0.08]]) pen.at(x + dx, y + dy, r, (p) => {
            for (let k = 0; k < 5; k++) p.ball(petal, ...polar(0.62, (k / 5) * TAU + turn), 0.44, undefined, 0, 0.14);
            p.ball(heart, 0, 0, 0.3, undefined, 0, 0.1);
          });
          return;
        }
        const heading = Math.atan2(path[2][1] - path[0][1], path[2][0] - path[0][0]);
        leaf(x, y, 0.32 + size * 0.17, heading + (i % 2 ? 1 : -1) * (0.7 + turn * 0.7), pick(leafTones, tone));
      });
    }

    for (const { x, y, size, own, row, col } of nests) {
      if (Math.abs(x) > halfX + 1.5 || y < -halfY - 1.3 || y > halfY + 2) continue;
      const serial = col + row * 3;
      const count = Math.max(6, Math.min(16, Math.round((9 + own[3] * 3) / chickSize ** 2)));
      pen.at(x, y, size, (nest) => {
        const hollow = lerpColor(wood, ink, 0.55);
        twigRing(nest, twigs, line, nestAt(row, col, 1), hollow);
        const cells = packNest(nestAt(row, col, 2), count, 0.84).sort((a, b) => a.y - b.y);
        const special = Math.floor(own[4] * cells.length);
        cells.forEach((cell, i) => {
          const [kindRoll, traitRoll, gazeRoll, turn, hue] = rolls(chickAt(row, col, i), 5);
          const outline = softShape(cell, squeeze);
          const turned = wrap(i - special, cells.length);
          // Every nest has one that is different
          const trait: Trait = turned === 0 ? pick(['turtle', 'book', 'shell', 'cap'] as const, wrap(serial * 0.25 + firstAct, 1)) : turned === 2 ? pick(['shell', 'glasses', 'cap', 'worm'] as const, wrap(serial * 0.25 + firstKind, 1)) : traitRoll < 0.34 ? 'open' : traitRoll < 0.54 ? 'sleep' : 'plain';
          if (trait === 'turtle') {
            drawTurtle(nest, outline, cell, turtleGreen);
            return;
          }
          const kind = KINDS[wrap(Math.floor(firstKind * 8) + i * 3 + serial + Math.floor(kindRoll * 2), KINDS.length)];
          const tones = kind.tones(look);
          const shades = single ? [0.9, 0.5, 0.72, 0.3] : [];
          const fluff = single ? lerpColor(ink, pale, shades[wrap(i, 4)]) : tones.down;
          const down: Down = { ...tones, down: fluff, dark: tones.dark ?? lerpColor(fluff, line, 0.8), throat };
          const trace = (c: Ctx) => traceSmooth(c, outline);
          nest.form(fluff, trace, nest.rim, lerpColor(down.dark, line, 0.5));
          nest.clip(trace, () => {
            nest.form(withAlpha(ink, 0.14), (c) => {
              c.rect(cell.x - 1, cell.y - 1, 2, 2);
              c.ellipse(cell.x - cell.r * 0.16, cell.y - cell.r * 0.24, cell.r * 1.25, cell.r * 1.2, 0, 0, TAU, true);
            }, 0);
            // Down: short soft strokes that point outwards
            if (nest.pixel * cell.r > 11) outline.forEach(([px, py], k) => {
              const a = Math.atan2(py - cell.y, px - cell.x);
              const far = Math.hypot(px - cell.x, py - cell.y);
              for (const t of k % 2 ? [0.84] : [0.95, 0.72]) nest.line(t === 0.84 ? lerpColor(fluff, pale, 0.45) : lerpColor(fluff, down.dark, 0.3), 0.012, polar(far * t - 0.03, a + 0.05, cell.x, cell.y), polar(far * t + 0.012, a, cell.x, cell.y));
            });
          });
          const gaze: Gaze = trait === 'sleep' || trait === 'cap' ? 'sleep' : trait === 'book' ? 'sleepy' : trait === 'open' ? (gazeRoll < 0.5 ? 'happy' : 'open') : gazeRoll < 0.3 ? 'side' : gazeRoll < 0.45 ? 'sleepy' : 'open';
          const tilt = (turn - 0.5) * 0.5 + (cell.x / 0.84) * 0.24;
          const tone = distinct(fluff, [bright[wrap(Math.floor(hue * 7 + firstHue * 5), bright.length)], ...bright, ink], 90);
          nest.at(cell.x, cell.y + cell.r * 0.04, cell.r * 0.96, (face) => {
            kind.tuft?.(face, down);
          }, tilt);
          nest.clip(trace, () => nest.at(cell.x, cell.y + cell.r * 0.04, cell.r * 0.96, (face) => chickFace(face, kind, down, trait, gaze), tilt));
          nest.at(cell.x, cell.y + cell.r * 0.04, cell.r * 0.96, (face) => belongings(face, trait, down, tone), tilt);
        });
      }, 0);
    }
    // The parents come last, on the rim
    for (const { x, y, size, own, row, col } of nests) {
      if (Math.abs(x) > halfX + 2.2 || y < -halfY - 2 || y > halfY + 2.4) continue;
      const serial = col + row * 3;
      const hue = pick([20, 215, 5, 265], wrap(serial * 0.31 + firstHue, 1));
      const coat = single ? toned(look, look.brights[0], 0.42) : toned(look, near(look, hue, 0.4), night ? 0.5 : 0.4);
      const plumage: Plumage = {
        coat,
        chest: single ? pale : lerpColor(near(look, pick([42, 14, 48], own[5]), 0.7), pale, 0.25),
        wing: lerpColor(coat, ink, 0.24),
        bill: single ? toned(look, look.brights[0], 0.66) : near(look, 42, 0.68),
        line: lerpColor(ink, coat, 0.12),
      };
      for (const second of [false, true]) {
        const there = second ? own[6] * 0.9 + 0.62 : own[7] * 1.05;
        if (there > parents && (second || wrap(serial, 3) !== 0)) continue;
        const left = (own[5] < 0.5) !== second;
        const act = wrap(serial + Math.floor(firstAct * 5) + (second ? 2 : 0), 5);
        const [px, py] = polar(0.97 * size, left ? -2.42 : -0.72, x, y);
        pen.at(px, py, second ? 0.78 : 0.9, (p) => parent(p, second ? { ...plumage, coat: lerpColor(coat, pale, 0.2), chest: lerpColor(plumage.chest, coat, 0.2) } : plumage, act), 0, !left);
      }
    }
    ctx.restore();
  },
};
