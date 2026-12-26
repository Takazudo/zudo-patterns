import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'houndSize', label: 'Hound Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'interlace', label: 'Interlace', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'chase', label: 'Chase', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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
}

// ── Small helpers ─────────

type Trace = (ctx: Ctx) => void;
const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));

// ── Strands: bodies and legs that know where they cross ─────────

interface Coat { body: string; mark: string; dark: string }

interface Strand {
  points: Dot[];
  half: number[];
  coat: Coat;
  dog: number;
  leg: boolean;
  /** Samples with a spiral joint */
  joints: readonly number[];
}

interface Crossing { a: number; i: number; b: number; j: number; sin: number; over: boolean | null }
interface Field { look: Look; ground: string; rim: string; gold: string }
const EDGE = 0.017;

const normalAt = ({ points }: Strand, i: number): Dot => {
  const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(points.length - 1, i + 1)]];
  const long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [-(b[1] - a[1]) / long, (b[0] - a[0]) / long];
};

function paintStrand(pen: Pen, field: Field, strand: Strand, from: number, to: number, halo: number) {
  const { points, half, coat, joints, leg } = strand;
  const [first, last] = [Math.max(0, Math.floor(from)), Math.min(points.length - 1, Math.ceil(to))];
  if (last <= first) return;
  const side = (s: number, more: number, k = 1) => {
    const out: Dot[] = [];
    for (let i = first; i <= last; i++) {
      const [nx, ny] = normalAt(strand, i);
      const d = s * (half[i] * k + more);
      out.push([points[i][0] + nx * d, points[i][1] + ny * d]);
    }
    return out;
  };
  // The gap stops a little before the ends, or a seam would show on the dog below
  if (halo > 0) pen.facet(field.ground, ...side(1, halo).slice(1, -1), ...side(-1, halo).slice(1, -1).reverse());
  const [left, right] = [side(1, 0), side(-1, 0)];
  pen.facet(coat.body, ...left, ...right.slice().reverse());
  if (!leg && pen.pixel > 60) for (const s of [-1, 1]) pen.line(coat.mark, 0.012, ...side(s, 0, 0.52));
  for (const edge of [left, right]) pen.line(field.rim, EDGE, ...edge);
  for (const joint of joints) if (joint >= first && joint <= last) {
    const [x, y] = points[joint];
    const r = half[joint] * 1.16;
    pen.disc(field.rim, x, y, r + EDGE * 0.5);
    pen.disc(coat.mark, x, y, r - EDGE * 0.5);
    pen.curve(coat.dark, 0.024, Array.from({ length: 16 }, (_, k): Dot => polar(r * 0.84 * (1 - k / 17), joint + k * 0.62, x, y)));
  }
}

/** All places where two strands meet, with a decision who is on top: over and under in turn */
function crossingsOf(strands: readonly Strand[]): Crossing[] {
  const found: Crossing[] = [];
  const boxes = strands.map(({ points }) => {
    const out: number[][] = [];
    for (let i = 0; i < points.length - 1; i += 6) {
      const part = points.slice(i, Math.min(points.length, i + 7));
      out.push([i, Math.min(...part.map(([x]) => x)), Math.max(...part.map(([x]) => x)), Math.min(...part.map(([, y]) => y)), Math.max(...part.map(([, y]) => y))]);
    }
    return out;
  });
  for (let a = 0; a < strands.length; a++) for (let b = a; b < strands.length; b++) {
    const [p, q] = [strands[a], strands[b]];
    for (const [i0, ax0, ax1, ay0, ay1] of boxes[a]) for (const [j0, bx0, bx1, by0, by1] of boxes[b]) {
      if (a === b && j0 < i0) continue;
      if (ax1 < bx0 || bx1 < ax0 || ay1 < by0 || by1 < ay0) continue;
      for (let i = i0; i < Math.min(i0 + 6, p.points.length - 1); i++) for (let j = j0; j < Math.min(j0 + 6, q.points.length - 1); j++) {
        if (a === b && j - i < 5) continue;
        const [p1, p2, q1, q2] = [p.points[i], p.points[i + 1], q.points[j], q.points[j + 1]];
        const [rx, ry, sx, sy] = [p2[0] - p1[0], p2[1] - p1[1], q2[0] - q1[0], q2[1] - q1[1]];
        const cross = rx * sy - ry * sx;
        if (Math.abs(cross) < 1e-9) continue;
        const [t, u] = [((q1[0] - p1[0]) * sy - (q1[1] - p1[1]) * sx) / cross, ((q1[0] - p1[0]) * ry - (q1[1] - p1[1]) * rx) / cross];
        if (t < 0 || t >= 1 || u < 0 || u >= 1) continue;
        // A leg grows out of its own dog
        if (a !== b && p.dog === q.dog && ((p.leg && i + t < 5) || (q.leg && j + u < 5))) continue;
        found.push({ a, i: i + t, b, j: j + u, sin: Math.abs(cross) / (Math.hypot(rx, ry) * Math.hypot(sx, sy)), over: null });
      }
    }
  }
  strands.forEach((_, s) => {
    const mine = found.flatMap((crossing) => [...(crossing.a === s ? [{ crossing, at: crossing.i, first: true }] : []), ...(crossing.b === s ? [{ crossing, at: crossing.j, first: false }] : [])]).sort((x, y) => x.at - y.at);
    let up = s % 2 === 0;
    for (const { crossing, first } of mine) {
      if (crossing.over === null) crossing.over = first === up;
      up = crossing.over !== first;
    }
  });
  return found;
}

// ── Hounds ─────────

/** `share` goes from the tip of the tail (0) to the neck (1) */
const girth = (share: number) => {
  const stops = [[0, 0.014], [0.12, 0.024], [0.27, 0.038], [0.34, 0.1], [0.42, 0.112], [0.56, 0.07], [0.74, 0.104], [0.84, 0.112], [0.93, 0.066], [1, 0.058]];
  for (let i = 1; i < stops.length; i++) if (share <= stops[i][0]) {
    const t = (share - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0]);
    return mix(stops[i - 1][1], stops[i][1], t * t * (3 - 2 * t));
  }
  return stops[stops.length - 1][1];
};

const HIP = 0.41;
const SHOULDER = 0.81;

/** One dog along a path, from tail to neck. `inside` tells legs where there is room. */
function hound(points: Dot[], coat: Coat, dog: number, size: number, inside: (dot: Dot) => number): Strand[] {
  const n = points.length - 1;
  const body: Strand = { points, half: points.map((_, i) => girth(i / n) * size), coat, dog, leg: false, joints: [Math.round(HIP * n), Math.round(SHOULDER * n)] };
  const legs = body.joints.map((joint, k): Strand => {
    const [nx, ny] = normalAt(body, joint);
    const [x, y] = points[joint];
    const [tx, ty] = [ny, -nx];
    const make = (side: number): Dot[] => {
      const place = (along: number, across: number): Dot => [x + (tx * along + nx * across * side) * size, y + (ty * along + ny * across * side) * size];
      // Gathered for the next jump: fore legs go back, hind legs go forward
      const way = k ? -1 : 1;
      const corners = [place(0, 0), place(way * 0.05, 0.14), place(way * 0.13, 0.23), place(way * 0.24, 0.24), place(way * 0.34, 0.17), place(way * 0.44, 0.16)];
      const out: Dot[] = [];
      for (let i = 0; i < corners.length - 1; i++) for (let s = 0; s < 4; s++) {
        const at = (m: number) => corners[clamp(m, 0, corners.length - 1)];
        const [p0, p1, p2, p3, t] = [at(i - 1), at(i), at(i + 1), at(i + 2), s / 4];
        out.push([0, 1].map((d) => 0.5 * (2 * p1[d] + (p2[d] - p0[d]) * t + (2 * p0[d] - 5 * p1[d] + 4 * p2[d] - p3[d]) * t * t + (3 * p1[d] - p0[d] - 3 * p2[d] + p3[d]) * t ** 3)) as unknown as Dot);
      }
      out.push(corners[corners.length - 1]);
      return out;
    };
    const [one, two] = [make(1), make(-1)];
    const worst = (leg: Dot[]) => Math.max(...leg.map(inside));
    const leg = worst(one) <= worst(two) ? one : two;
    return { points: leg, half: leg.map((_, i) => mix(0.056, 0.026, Math.min(1, i / 12)) * size), coat, dog, leg: true, joints: [] };
  });
  return [body, ...legs];
}

function paw(pen: Pen, field: Field, { points, coat }: Strand, size: number) {
  const [a, b] = [points[points.length - 3], points[points.length - 1]];
  pen.at(b[0], b[1], size, (p) => {
    const trace = (c: Ctx) => {
      c.moveTo(-0.04, -0.03);
      c.quadraticCurveTo(0.03, -0.06, 0.09, -0.03);
      c.quadraticCurveTo(0.12, 0.01, 0.08, 0.036);
      c.lineTo(-0.04, 0.034);
      c.closePath();
    };
    p.form(coat.body, trace, 0);
    p.stroke(field.rim, EDGE, trace);
    for (const y of [-0.012, 0.014]) p.line(field.rim, 0.01, [0.05, y], [0.095, y]);
  }, Math.atan2(b[1] - a[1], b[0] - a[0]));
}

type Temper = 'bites' | 'smiles' | 'yawns';

/** The head looks along x, the neck comes from the left */
function houndHead(pen: Pen, field: Field, { body, mark, dark }: Coat, temper: Temper) {
  const { look, rim, gold } = field;
  const shape = (color: string, trace: Trace) => {
    pen.form(color, trace, 0);
    pen.stroke(rim, EDGE, trace);
  };
  const open = temper === 'yawns' ? 0.62 : temper === 'bites' ? 0.26 : 0.07;
  // Lower jaw
  pen.at(0.07, 0.035, 1, (p) => {
    const jaw = (c: Ctx) => {
      c.moveTo(-0.06, -0.02);
      c.lineTo(0.2, -0.018);
      c.quadraticCurveTo(0.25, 0.006, 0.2, 0.034);
      c.quadraticCurveTo(0.06, 0.06, -0.06, 0.05);
      c.closePath();
    };
    p.form(body, jaw, 0);
    p.stroke(rim, EDGE, jaw);
    if (open > 0.2) p.limb(at(look, 350), [[0.0, -0.02], [0.12, -0.03], [0.18, -0.02]], [0.016, 0.022, 0.016], 0);
  }, open);
  shape(body, (c) => {
    c.moveTo(-0.13, -0.055);
    c.bezierCurveTo(-0.08, -0.15, 0.05, -0.15, 0.1, -0.085);
    c.lineTo(0.27, -0.055);
    c.bezierCurveTo(0.34, -0.05, 0.34, 0.02, 0.28, 0.022);
    c.lineTo(0.09, 0.04);
    c.bezierCurveTo(0.03, 0.1, -0.08, 0.09, -0.13, 0.055);
    c.closePath();
  });
  pen.curve(mark, 0.014, [[0.12, -0.035], [0.18, -0.022], [0.25, -0.025]]);
  pen.disc(rim, 0.305, -0.03, 0.028, 0.024);
  if (temper === 'yawns') pen.arc(rim, 0.016, 0.055, -0.05, 0.028, Math.PI + 0.2, TAU - 0.2);
  else {
    pen.blob(look.night ? look.ink : look.pale, [[0.015, -0.045], [0.05, -0.078], [0.1, -0.048], [0.05, -0.028]], 0);
    pen.disc(rim, 0.062, -0.052, 0.018);
  }
  // A long ear that ends in a curl
  const ear = (c: Ctx) => {
    c.moveTo(-0.02, -0.1);
    c.bezierCurveTo(-0.1, -0.2, -0.24, -0.2, -0.29, -0.12);
    c.bezierCurveTo(-0.32, -0.05, -0.24, -0.01, -0.21, -0.06);
    c.bezierCurveTo(-0.2, -0.11, -0.12, -0.06, -0.06, -0.035);
    c.closePath();
  };
  shape(dark, ear);
  // Collar
  pen.line(rim, 0.066, [-0.15, -0.062], [-0.15, 0.062]);
  pen.line(gold, 0.036, [-0.15, -0.058], [-0.15, 0.058]);
}

const at = (look: Look, hue: number) => near(look, hue, 0.62);

// ── Where the dogs run ─────────

type Guide = (theta: number) => number;
const roundGuide: Guide = () => 1;
const squareGuide: Guide = (theta) => (Math.abs(Math.cos(theta)) ** 5 + Math.abs(Math.sin(theta)) ** 5) ** (-1 / 5);

function line(n: number, at_: (t: number) => Dot): Dot[] {
  return Array.from({ length: n + 1 }, (_, i) => at_(i / n));
}

interface Pack { strands: Strand[]; tempers: Temper[] }

function ring(count: number, waves: number, guide: Guide, coats: (i: number) => Coat, size: number, turn: number): Pack {
  const span = TAU / count;
  const [far, swing] = [0.71, waves > 1 ? 0.18 : 0.21];
  const strands: Strand[] = [];
  for (let d = 0; d < count; d++) {
    const from = d * span + turn;
    const path = line(Math.round(60 + 160 / count), (t) => {
      const theta = from + t * span * 1.8;
      const r = (far + swing * Math.cos((theta - from) * count * waves * 0.5)) * guide(theta);
      return [Math.cos(theta) * r, Math.sin(theta) * r];
    });
    strands.push(...hound(path, coats(d), d, size, ([x, y]) => Math.abs(Math.hypot(x, y) / guide(Math.atan2(y, x)) - far) * (Math.hypot(x, y) > far ? 1.25 : 1)));
  }
  return { strands, tempers: Array.from({ length: count }, (_, i) => (i === 1 ? 'smiles' : 'bites')) };
}

/** Closed knots with a small gap between nose and tail */
const KNOTS: readonly ((t: number) => Dot)[] = [
  (t) => { // Three leaves
    const a = 0.16 + t * (TAU - 0.4);
    return [(Math.sin(a) + 2 * Math.sin(2 * a)) * 0.31, (Math.cos(a) - 2 * Math.cos(2 * a)) * 0.31];
  },
  (t) => { // Five points, twice round
    const a = 0.1 + t * (TAU * 2 - 0.36);
    const r = 0.64 + 0.25 * Math.cos(a * 2.5);
    return [Math.sin(a) * r, -Math.cos(a) * r];
  },
  (t) => { // Pretzel
    const a = 0.5 + t * (TAU - 0.3);
    return [Math.sin(2 * a + 0.6) * 0.84, Math.sin(3 * a) * 0.8];
  },
];

// ── Those who watch ─────────

function hare(pen: Pen, field: Field, color: string) {
  const { rim, look } = field;
  const line_ = (trace: Trace, fill = color) => {
    pen.form(fill, trace, 0);
    pen.stroke(rim, EDGE, trace);
  };
  for (const [x, a] of [[0.02, -0.34], [0.1, 0.06]]) pen.at(x, -0.16, 1, (p) => {
    const ear = (c: Ctx) => {
      c.moveTo(-0.03, 0);
      c.bezierCurveTo(-0.07, -0.14, -0.03, -0.26, 0, -0.28);
      c.bezierCurveTo(0.05, -0.24, 0.06, -0.12, 0.03, 0);
      c.closePath();
    };
    p.form(color, ear, 0);
    p.stroke(rim, EDGE, ear);
    p.line(at(look, 350), 0.02, [0.004, -0.2], [0, -0.06]);
  }, a);
  pen.disc(rim, -0.2, 0.17, 0.062);
  pen.disc(look.night ? look.ink : look.pale, -0.2, 0.17, 0.048);
  line_((c) => c.ellipse(-0.04, 0.12, 0.16, 0.135, -0.3, 0, TAU));
  line_((c) => c.ellipse(-0.06, 0.18, 0.1, 0.075, 0, 0, TAU));
  line_((c) => c.ellipse(0.08, -0.09, 0.105, 0.09, 0.2, 0, TAU));
  line_((c) => c.ellipse(0.06, 0.24, 0.1, 0.03, 0, 0, TAU));
  pen.disc(rim, 0.1, -0.11, 0.018);
  pen.disc(rim, 0.18, -0.075, 0.014);
}

function triskele(pen: Pen, color: string, color2: string) {
  for (let i = 0; i < 3; i++) {
    const a = i * 2.094 - 1.57;
    const [cx, cy] = polar(0.13, a);
    pen.curve(i % 2 ? color2 : color, 0.036, Array.from({ length: 18 }, (_, k): Dot => polar(0.125 * (1 - k / 19), a + Math.PI + k * 0.5, cx, cy)));
  }
}

function yawner(pen: Pen, field: Field, coat: Coat) {
  const curl = Array.from({ length: 40 }, (_, k): Dot => polar(0.23 - k * 0.0016, 0.4 + k * 0.128));
  const strand: Strand = { points: curl, half: curl.map((_, i) => girth(i / 39) * 0.72 + 0.012), coat, dog: 0, leg: false, joints: [16, 31] };
  paintStrand(pen, field, strand, 0, 39, 0);
  const [x, y] = curl[39];
  pen.at(x - 0.0, y + 0.02, 0.92, (p) => houndHead(p, field, coat, 'yawns'), -0.2);
}

// scheme-mode: semantic
export const knotworkHoundChase: PatternGenerator = {
  name: 'knotwork-hound-chase',
  displayName: 'Knotwork Hound Chase',
  description:
    'Long dogs chase each other by the tail until the whole pack is one knot. Bodies, legs and tails cross over and under, one dog has caught itself, one yawns in the middle, and a hare sits in the loop where nobody looks.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const houndSize = getParam(options, paramDefs, 'houndSize');
    const interlace = getParam(options, paramDefs, 'interlace');
    const chase = getParam(options, paramDefs, 'chase');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.315, 74);
    const scene = rolls(forkRand(rand), 10);
    const deck = forkRand(rand);
    const panelAt = forkPlaces(rand);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const tint = (hue: number, level: number) => near(look, hue, level);

    const dim = night ? 0.92 : 1;
    const gold = tint(44, 0.76 * dim);
    const white = night ? lerpColor(pale, ink, 0.06) : pale;
    const rim = night ? lerpColor(bg, ink, 0.4) : lerpColor(ink, tint(20, 0.1), 0.3);
    const dogs = ([[8, 0.54], [44, 0.76], [204, 0.64], [150, 0.58], [345, 0.76], [24, 0.66], [285, 0.62]] as const).map(([hue, level]): Coat => {
      const body = tint(hue, (single ? 0.62 + (hue % 5) * 0.06 : level) * dim);
      return { body, mark: lerpColor(body, white, 0.55), dark: lerpColor(body, rim, 0.45) };
    });
    dogs.push({ body: white, mark: lerpColor(white, gold, 0.6), dark: lerpColor(white, rim, 0.4) });
    const coats = dogs.map((coat) => ({ coat, roll: deck() })).sort((a, b) => a.roll - b.roll).map(({ coat }) => coat);
    const grounds = night
      ? [toned(look, tint(214, 0.3), 0.18), toned(look, tint(150, 0.3), 0.16), toned(look, tint(8, 0.3), 0.18), toned(look, tint(285, 0.3), 0.17)]
      : [tint(214, 0.24), tint(158, 0.26), tint(8, 0.27), tint(280, 0.24)];
    const frame = night ? lerpColor(gold, bg, 0.3) : lerpColor(gold, pale, 0.25);
    const waves = interlace < 0.2 ? 1 : interlace < 0.75 ? 3 : 5;
    const size = 0.94 * houndSize;

    const knot = (p: Pen, field: Field, { strands, tempers }: Pack, extent: readonly [number, number], reach: number) => {
      // Small dots where nobody runs
      const step = 0.115;
      const solid: number[][] = strands.flatMap(({ points, half }) => points.flatMap((point, i) => (i % 2 ? [] : [[point[0], point[1], half[i] + 0.052]])));
      const heads = strands.filter(({ leg }) => !leg).map(({ points }) => points[points.length - 1]);
      const cells = new Map<string, number[][]>();
      for (const spot of solid) {
        const key = `${Math.floor(spot[0] / 0.25)},${Math.floor(spot[1] / 0.25)}`;
        const there = cells.get(key);
        if (there) there.push(spot);
        else cells.set(key, [spot]);
      }
      const [nx, ny] = [Math.floor(extent[0] / step), Math.floor(extent[1] / (step * 0.87))];
      if (p.pixel > 50) for (let j = -ny; j <= ny; j++) for (let i = -nx; i <= nx; i++) {
        const [x, y] = [(i + wrapIndex(j, 2) * 0.5) * step, j * step * 0.87];
        if (Math.abs(x) > extent[0] || Math.hypot(x, y) < reach || heads.some(([hx, hy]) => Math.hypot(hx - x, hy - y) < 0.24)) continue;
        const [cx, cy] = [Math.floor(x / 0.25), Math.floor(y / 0.25)];
        let free = true;
        for (let a = -1; a <= 1 && free; a++) for (let b = -1; b <= 1 && free; b++) free = !cells.get(`${cx + a},${cy + b}`)?.some(([sx, sy, r]) => Math.hypot(sx - x, sy - y) < r);
        if (free) p.disc((i + j) % 3 ? lerpColor(field.ground, white, 0.42) : gold, x, y, 0.021);
      }
      const crossings = crossingsOf(strands);
      for (const strand of strands) if (strand.leg) paintStrand(p, field, strand, 0, strand.points.length, 0.014);
      for (const strand of strands) if (!strand.leg) paintStrand(p, field, strand, 0, strand.points.length, 0.014);
      for (const { a, i, b, j, sin, over } of crossings) {
        const [top, where, low, there] = over ? [strands[a], i, strands[b], j] : [strands[b], j, strands[a], i];
        const at_ = Math.min(top.points.length - 2, Math.floor(where));
        const pace = Math.hypot(top.points[at_ + 1][0] - top.points[at_][0], top.points[at_ + 1][1] - top.points[at_][1]) || 0.01;
        const wide = Math.min(0.46, (low.half[Math.round(there)] + 0.045) / Math.max(0.25, sin)) / pace;
        paintStrand(p, field, top, where - wide, where + wide, 0.022);
      }
      for (const strand of strands) if (strand.leg) paw(p, field, strand, size);
      strands.filter(({ leg }) => !leg).forEach(({ points, coat }, d) => {
        const n = points.length - 1;
        const [a, b] = [points[n - 2], points[n]];
        const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
        const flip = Math.cos(turn) < 0;
        p.at(b[0] + Math.cos(turn) * 0.1 * size, b[1] + Math.sin(turn) * 0.1 * size, size, (q) => {
          if (!flip) houndHead(q, field, coat, tempers[d]);
          else {
            q.ctx.save();
            q.ctx.scale(1, -1);
            houndHead(q, field, coat, tempers[d]);
            q.ctx.restore();
          }
        }, turn);
      });
    };

    const [BIG, BAND] = [2.3, 0.94];
    const pitch = BIG + BAND;
    const slideY = (scene[0] - 0.5) * pitch;
    pen.flat(frame, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (let row = Math.floor((-halfY - slideY - BIG / 2) / pitch) - 1; row * pitch + slideY - BIG / 2 < halfY; row++) {
      const y = row * pitch + slideY;
      const slideX = (scene[1] + row * 0.5) * BIG;
      for (let col = Math.floor((-halfX - slideX) / BIG) - 1; col * BIG + slideX - BIG / 2 < halfX; col++) {
        const x = col * BIG + slideX;
        if (x + BIG / 2 < -halfX || y + BIG / 2 < -halfY || y - BIG / 2 > halfY) continue;
        const own = rolls(panelAt(row, col), 8);
        const kind = wrapIndex(col + row * 2 + Math.floor(scene[2] * 4), 4);
        const field: Field = { look, ground: nth(grounds, col + row + Math.floor(scene[3] * 4)), rim, gold };
        const first = Math.floor(own[0] * 8);
        const coatOf = (i: number) => nth(coats, first + i);
        pen.at(x, y, 1, (p) => {
          const half = BIG / 2 - 0.05;
          p.box(field.ground, -half, -half, half * 2, half * 2, 0.06, 0);
          p.stroke(rim, 0.022, (c) => c.rect(-half, -half, half * 2, half * 2));
          p.stroke(gold, 0.016, (c) => c.rect(-half + 0.05, -half + 0.05, half * 2 - 0.1, half * 2 - 0.1));
          const inner = half - 0.13;
          if (kind === 1) { // Caught itself, and looks surprised
            const turn = (own[1] - 0.5) * 0.4;
            const path = nth(KNOTS, Math.floor(own[2] * 3));
            const points = line(150, (t) => {
              const [px, py] = path(own[3] < 0.5 ? t : 1 - t);
              return [px * Math.cos(turn) - py * Math.sin(turn), px * Math.sin(turn) + py * Math.cos(turn)];
            });
            knot(p, field, { strands: hound(points, coatOf(0), 0, size * 1.02, ([a, b]) => Math.max(Math.abs(a), Math.abs(b))), tempers: ['bites'] }, [inner, inner], 0);
            return;
          }
          const count = 2 + Math.round(chase * 1.7 + own[4] * 0.7);
          const square = kind === 3;
          knot(p, field, ring(count, waves, square ? squareGuide : roundGuide, coatOf, size, own[5] * TAU), [inner, inner], 0.36);
          const middle = Math.floor(own[6] * 2 + kind) % 3;
          p.stroke(gold, 0.018, (c) => c.arc(0, 0, 0.355, 0, TAU));
          if (middle === 0) p.at(0.02, 0.06, 0.92, (q) => hare(q, field, lerpColor(gold, white, 0.4)));
          else if (middle === 1) p.at(0, 0, 0.98, (q) => yawner(q, field, coatOf(count + 1)));
          else p.at(0, 0, 1.05, (q) => triskele(q, gold, white));
          if (!square) for (const sx of [-1, 1]) for (const sy of [-1, 1]) if (chase * 1.1 > own[7]) {
            p.disc(field.ground, sx * (inner - 0.13), sy * (inner - 0.13), 0.2);
            p.at(sx * (inner - 0.13), sy * (inner - 0.13), 0.66, (q) => triskele(q, coatOf(count).body, gold), sx * sy);
          }
        });
      }

      // The long chase between two rows of panels
      const by = y + pitch / 2;
      if (by - BAND / 2 > halfY || by + BAND / 2 < -halfY) continue;
      const field: Field = { look, ground: nth(grounds, row + 2 + Math.floor(scene[3] * 4)), rim, gold };
      const span = 1.62 - chase * 0.32;
      const swing = 0.155;
      const lead = scene[4] * span + row * 0.7;
      const back = row % 2 !== 0;
      pen.at(0, by, 1, (p) => {
        const half = BAND / 2 - 0.05;
        p.flat(field.ground, -halfX - 0.2, -half, halfX * 2 + 0.4, half * 2);
        for (const s of [-1, 1]) {
          p.line(rim, 0.022, [-halfX - 0.2, s * half], [halfX + 0.2, s * half]);
          p.line(gold, 0.016, [-halfX - 0.2, s * (half - 0.05)], [halfX + 0.2, s * (half - 0.05)]);
        }
        const strands: Strand[] = [];
        const tempers: Temper[] = [];
        const start = Math.floor((-halfX - lead - 0.6) / span) - 2;
        // Always the same number of dogs in front of a crossing, or over and under would change with the frame
        for (let d = start - wrapIndex(start, 2); d * span + lead < halfX + 0.8; d++) {
          const points = line(84, (t) => {
            const u = t * span * 1.8;
            return [d * span + lead + u, swing * Math.cos((u / span) * Math.PI * waves)];
          });
          strands.push(...hound(points, nth(coats, d + row * 3), d, size * 0.88, ([, b]) => Math.abs(b)));
          tempers.push(wrapIndex(d, 4) === 1 ? 'yawns' : wrapIndex(d, 4) === 2 ? 'smiles' : 'bites');
        }
        const run = (q: Pen) => knot(q, field, { strands, tempers }, [Math.ceil((halfX + 0.3) / 0.115) * 0.115, half - 0.08], 0);
        if (back) {
          p.ctx.save();
          p.ctx.scale(-1, 1);
          run(p);
          p.ctx.restore();
        } else run(p);
      });
    }
    ctx.restore();
  },
};
