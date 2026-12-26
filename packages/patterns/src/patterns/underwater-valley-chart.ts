import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'depthSteps', label: 'Depth Steps', min: 7, max: 11, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'places', label: 'Places', min: 0.5, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'travellers', label: 'Travellers', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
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
  limb(color: string | CanvasGradient, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string | CanvasGradient, more: number) => {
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
    if (rim > 0) paint(typeof color === 'string' ? deep(look, color, 0.72) : look.ink, Math.max(rim, 1.2 / pixel) / 2);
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

const starTrace = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) {
    const [px, py] = polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y);
    if (i) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
  c.closePath();
};

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

/** A crab, from the front */
function crab(pen: Pen, shell: string, claws: readonly [Dot, Dot] = [[-0.5, -0.5], [0.5, -0.5]]) {
  const { look } = pen;
  for (const s of [-1, 1]) for (const [x, y] of [[0.52, -0.02], [0.44, 0.0], [0.34, 0.01]]) pen.line(deep(look, shell, 0.25), 0.045, [s * 0.22, -0.18], [s * (x + 0.02), -0.2], [s * x, y]);
  for (const [i, s] of [-1, 1].entries()) {
    const [cx, cy] = claws[i];
    pen.limb(shell, [[s * 0.24, -0.24], [s * 0.42, -0.26], [cx, cy + 0.08]], [0.045, 0.045, 0.04]);
    pen.form(shell, (c) => {
      c.moveTo(cx, cy - 0.02);
      c.arc(cx, cy - 0.02, 0.14, -Math.PI / 2 + 0.45, Math.PI * 1.5 - 0.35);
      c.closePath();
    });
  }
  pen.blob(shell, [[-0.32, -0.2], [-0.24, -0.36], [0, -0.41], [0.24, -0.36], [0.32, -0.2], [0.18, -0.07], [-0.18, -0.07]]);
  for (const s of [-1, 1]) {
    pen.line(shell, 0.035, [s * 0.09, -0.36], [s * 0.1, -0.48]);
    pen.disc(look.pale, s * 0.1, -0.5, 0.055);
    pen.disc(look.ink, s * 0.1 + 0.01, -0.5, 0.028);
  }
  pen.arc(look.ink, 0.022, 0, -0.24, 0.09, 0.15 * Math.PI, 0.85 * Math.PI);
}

/** An octopus with four free arms; it holds things at the ends */
function octopus(pen: Pen, color: string, ends: readonly Dot[]) {
  const { look } = pen;
  ends.forEach(([x, y], i) => {
    const s = i % 2 ? 1 : -1;
    pen.limb(color, [[s * 0.1, 0.1], [x * 0.5 + s * 0.12, y * 0.3 + 0.26], [x * 0.9, y * 0.72], [x, y]], [0.085, 0.075, 0.055, 0.03]);
  });
  for (const s of [-1, 1]) pen.limb(color, [[s * 0.06, 0.14], [s * 0.1, 0.36], [s * 0.24, 0.4]], [0.07, 0.05, 0.02]);
  pen.ball(color, 0, -0.08, 0.28, 0.3);
  for (const s of [-1, 1]) {
    pen.ball(look.pale, s * 0.1, -0.06, 0.075, 0.085, 0, 0.02);
    pen.disc(look.ink, s * 0.1 + 0.015, -0.05, 0.036, 0.045);
  }
  pen.arc(look.ink, 0.022, 0, 0.04, 0.06, 0.2, 2.9);
}

/** Dots of an even size along a line */
function dotted(pen: Pen, color: string, points: readonly Dot[], size: number, gap: number) {
  const spots = sampleLimb(points, [0], 14);
  let left = 0;
  pen.ctx.fillStyle = color;
  pen.ctx.beginPath();
  for (let i = 1; i < spots.length; i++) {
    const [a, b] = [spots[i - 1], spots[i]];
    const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (; left < long; left += gap) {
      const [x, y] = [mix(a[0], b[0], left / long), mix(a[1], b[1], left / long)];
      pen.ctx.moveTo(x + size, y);
      pen.ctx.arc(x, y, size, 0, TAU);
    }
    left -= long;
  }
  pen.ctx.fill();
}

/** A place on a smooth line, `t` from 0 to 1 */
function placeOn(points: readonly Dot[], t: number): Dot {
  const spots = sampleLimb(points, [0], 14);
  const at = Math.max(0, Math.min(spots.length - 1.001, t * (spots.length - 1)));
  const [a, b] = [spots[Math.floor(at)], spots[Math.floor(at) + 1]];
  return [mix(a[0], b[0], at % 1), mix(a[1], b[1], at % 1)];
}

interface Sea {
  look: Look;
  line: string;
  weed: string;
  sand: string;
  wood: string;
  gold: string;
  lamp: string;
  whale: string;
  roofs: readonly string[];
}

// ── Depth lines ─────────

/** All closed lines at one height. The rim of the field has to lie below it. */
function depthLines(field: Float32Array, cols: number, rows: number, level: number, place: (x: number, y: number) => Dot): Dot[][] {
  const next = new Map<number, number>();
  // An edge has the number of its left or upper corner, doubled, and one more when it goes down
  const cross = (edge: number): Dot => {
    const corner = edge >> 1;
    const [x, y] = [corner % cols, Math.floor(corner / cols)];
    const [a, b] = [field[corner], field[edge & 1 ? corner + cols : corner + 1]];
    const t = (level - a) / (b - a || 1);
    return edge & 1 ? place(x, y + t) : place(x + t, y);
  };
  for (let y = 0; y < rows - 1; y++) for (let x = 0; x < cols - 1; x++) {
    const i = y * cols + x;
    const code = (field[i] > level ? 8 : 0) | (field[i + 1] > level ? 4 : 0) | (field[i + cols + 1] > level ? 2 : 0) | (field[i + cols] > level ? 1 : 0);
    if (code === 0 || code === 15) continue;
    const [top, right, bottom, left] = [i * 2, (i + 1) * 2 + 1, (i + cols) * 2, i * 2 + 1];
    const link = (a: number, b: number) => next.set(a, b);
    if (code === 1) link(bottom, left);
    else if (code === 2) link(right, bottom);
    else if (code === 3) link(right, left);
    else if (code === 4) link(top, right);
    else if (code === 5) { link(top, left); link(bottom, right); } else if (code === 6) link(top, bottom);
    else if (code === 7) link(top, left);
    else if (code === 8) link(left, top);
    else if (code === 9) link(bottom, top);
    else if (code === 10) { link(left, bottom); link(right, top); } else if (code === 11) link(right, top);
    else if (code === 12) link(left, right);
    else if (code === 13) link(bottom, right);
    else link(left, bottom);
  }
  const lines: Dot[][] = [];
  while (next.size) {
    const first: number = next.keys().next().value as number;
    const line: Dot[] = [];
    let edge: number | undefined = first;
    while (edge !== undefined) {
      line.push(cross(edge));
      const to: number | undefined = next.get(edge);
      next.delete(edge);
      edge = to;
    }
    if (line.length > 3) lines.push(line);
  }
  return lines;
}

// ── Animals, about one unit long, looking to the right ─────────

const eye = (pen: Pen, x: number, y: number, r: number, shut = false) => {
  if (shut) pen.arc(pen.look.ink, r * 0.5, x, y - r * 0.3, r * 0.9, 0.1, Math.PI - 0.1);
  else { pen.ball(pen.look.pale, x, y, r, undefined, 0, r * 0.25); pen.disc(pen.look.ink, x + r * 0.2, y, r * 0.55); }
};
const smile = (pen: Pen, x: number, y: number, r: number) => pen.arc(pen.look.ink, 0.022, x, y, r, 0.2, Math.PI - 0.4);

type Animal = (pen: Pen, sea: Sea, color: string, mark: string) => void;

const turtle: Animal = (pen, _sea, color, mark) => {
  for (const [x, y, dx, dy] of [[0.24, 0.02, 0.2, 0.3], [-0.26, 0.04, -0.2, 0.24]]) pen.blob(color, [[x - 0.09, y], [x + 0.09, y - 0.04], [x + dx, y + dy], [x + dx * 0.4, y + dy * 0.9]]);
  pen.poly(color, [[-0.44, 0], [-0.62, 0.08], [-0.4, 0.1]]);
  pen.limb(color, [[0.3, -0.02], [0.56, -0.14]], [0.09, 0.12]);
  pen.form(mark, (c) => { c.moveTo(-0.46, 0.08); c.bezierCurveTo(-0.42, -0.5, 0.34, -0.5, 0.42, 0.08); c.closePath(); });
  for (const [x, y] of [[-0.02, -0.22], [-0.24, -0.08], [0.2, -0.08]]) pen.poly(color, Array.from({ length: 6 }, (_, i): Dot => polar(0.1, (i / 6) * TAU, x, y)), 0.014);
  pen.line(color, 0.05, [-0.46, 0.09], [0.42, 0.09]);
  eye(pen, 0.6, -0.18, 0.04);
  smile(pen, 0.61, -0.12, 0.04);
};
const seahorse: Animal = (pen, _sea, color, mark) => {
  pen.limb(color, [[0.06, -0.3], [0.12, -0.02], [-0.06, 0.24], [0.06, 0.44], [0.2, 0.34], [0.12, 0.26]], [0.1, 0.17, 0.12, 0.07, 0.05, 0.03]);
  pen.poly(mark, [[-0.06, -0.12], [-0.26, -0.04], [-0.06, 0.1]]);
  for (const [x, y] of [[0.02, -0.7], [-0.08, -0.62], [-0.12, -0.5]]) pen.poly(mark, [[x - 0.05, y + 0.06], [x - 0.04, y - 0.06], [x + 0.06, y + 0.02]], 0.014);
  pen.limb(color, [[0.04, -0.46], [0.36, -0.36]], [0.16, 0.05]);
  for (const y of [-0.12, 0, 0.12]) pen.curve(mark, 0.026, [[0.04, y], [0.12, y + 0.03], [0.22, y - 0.01]]);
  eye(pen, 0.08, -0.5, 0.05);
  pen.disc(mark, 0.02, -0.38, 0.03);
};
const jelly: Animal = (pen, { look }, color, mark) => {
  for (const [i, x] of [-0.24, -0.08, 0.08, 0.24].entries()) pen.limb(i % 2 ? mark : color, [[x, -0.06], [x + 0.06, 0.12], [x - 0.05, 0.28], [x + 0.04, 0.46]], [0.04, 0.035, 0.03, 0.012]);
  pen.form(color, (c) => { c.moveTo(-0.38, 0); c.bezierCurveTo(-0.42, -0.62, 0.42, -0.62, 0.38, 0); for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.285 - i * 0.19, 0.09, 0.19 - i * 0.19, 0); c.closePath(); });
  for (const [x, y] of [[-0.18, -0.28], [0.02, -0.36], [0.2, -0.26]]) pen.disc(mark, x, y, 0.05);
  for (const s of [-1, 1]) eye(pen, s * 0.12, -0.1, 0.045, true);
  pen.arc(look.ink, 0.02, 0, -0.08, 0.04, 0.2, Math.PI - 0.2);
};
const ray: Animal = (pen, _sea, color, mark) => {
  pen.limb(color, [[-0.2, 0.04], [-0.5, 0.0], [-0.74, 0.1]], [0.05, 0.03, 0.01]);
  pen.blob(color, [[0.42, 0], [0.16, -0.2], [-0.16, -0.5], [-0.14, -0.1], [-0.3, 0.02], [-0.14, 0.12], [-0.12, 0.44], [0.18, 0.18]]);
  for (const [x, y] of [[0.04, -0.16], [-0.06, 0.02], [0.06, 0.16], [-0.1, -0.3], [-0.06, 0.28]]) pen.disc(mark, x, y, 0.045);
  eye(pen, 0.26, -0.07, 0.045);
  smile(pen, 0.3, 0.03, 0.05);
};
const puffer: Animal = (pen, { look }, color, mark) => {
  for (let i = 0; i < 14; i++) pen.poly(color, [polar(0.3, (i / 14) * TAU - 0.12), polar(0.44, (i / 14) * TAU), polar(0.3, (i / 14) * TAU + 0.12)], 0.016);
  pen.poly(mark, [[-0.3, 0], [-0.54, -0.16], [-0.48, 0], [-0.54, 0.16]]);
  pen.ball(color, 0, 0, 0.34);
  pen.disc(look.pale, 0.04, 0.14, 0.24, 0.16);
  eye(pen, 0.14, -0.1, 0.075);
  pen.ball(mark, 0.32, 0.02, 0.05, 0.06);
  pen.poly(mark, [[-0.12, 0], [-0.26, -0.08], [-0.24, 0.1]], 0.016);
};
const fishes: Animal = (pen, _sea, color, mark) => {
  for (const [x, y, s] of [[0.24, -0.02, 1], [-0.2, -0.26, 0.8], [-0.24, 0.24, 0.86]]) pen.at(x, y, s, (p) => {
    p.poly(mark, [[-0.14, 0], [-0.32, -0.14], [-0.27, 0], [-0.32, 0.14]]);
    p.blob(color, [[0.24, 0], [0.06, -0.15], [-0.16, -0.05], [-0.16, 0.05], [0.06, 0.15]]);
    p.line(mark, 0.04, [0.0, -0.1], [-0.02, 0.1]);
    eye(p, 0.13, -0.03, 0.032);
  }, 0, false, 0.024);
};
const squid: Animal = (pen, _sea, color, mark) => {
  for (const [i, y] of [-0.12, -0.04, 0.04, 0.12].entries()) pen.limb(i % 2 ? mark : color, [[-0.06, y * 0.6], [-0.3, y * 1.5], [-0.52, y * 1.2], [-0.64, y * 2.4]], [0.045, 0.036, 0.03, 0.014]);
  pen.poly(mark, [[0.24, -0.1], [0.42, -0.34], [0.58, 0], [0.42, 0.34], [0.24, 0.1]]);
  pen.blob(color, [[0.6, 0], [0.3, -0.2], [0, -0.18], [-0.1, 0], [0, 0.18], [0.3, 0.2]]);
  for (const y of [-0.08, 0.08]) eye(pen, 0.02, y, 0.05);
};
const snail: Animal = (pen, _sea, color, mark) => {
  pen.limb(color, [[-0.44, 0.24], [0.1, 0.26], [0.4, 0.2], [0.48, -0.06]], [0.03, 0.08, 0.08, 0.07]);
  for (const x of [0.44, 0.56]) { pen.line(color, 0.03, [x - 0.02, -0.08], [x, -0.24]); eye(pen, x, -0.26, 0.04); }
  pen.ball(mark, -0.06, -0.02, 0.27);
  pen.stroke(color, 0.05, (c) => { for (let i = 0; i <= 26; i++) { const [x, y] = polar(0.21 * (1 - i / 30), i * 0.42, -0.06, -0.02); c[i ? 'lineTo' : 'moveTo'](x, y); } });
  smile(pen, 0.5, 0, 0.035);
};
const eel: Animal = (pen, _sea, color, mark) => {
  const line: readonly Dot[] = [[-0.66, 0.12], [-0.4, -0.12], [-0.1, 0.12], [0.2, -0.1], [0.5, 0]];
  pen.limb(color, line, [0.02, 0.07, 0.1, 0.1, 0.1]);
  for (const t of [0.24, 0.38, 0.52, 0.66]) { const [x, y] = placeOn(line, t); pen.disc(mark, x, y, 0.035); }
  eye(pen, 0.52, -0.04, 0.04);
  smile(pen, 0.56, 0.02, 0.03);
};
const TRAVELLERS: readonly Animal[] = [turtle, seahorse, jelly, ray, puffer, fishes, squid, snail, eel];

/** A diver in a round helmet. The front hand is at `hand`. */
function diver(pen: Pen, sea: Sea, suit: string, hand: Dot, swim: boolean) {
  const { look, gold } = sea;
  const dark = deep(look, suit, 0.16);
  const feet: readonly [Dot, Dot] = swim ? [[-0.62, 0.1], [-0.58, 0.32]] : [[-0.12, 0.66], [0.12, 0.66]];
  for (const [i, [x, y]] of feet.entries()) {
    pen.limb(i ? suit : dark, [[0, 0.24], between([0, 0.24], [x, y], 0.55), [x, y]], [0.09, 0.08, 0.06]);
    pen.at(x, y, 1, (p) => p.poly(gold, swim ? [[0.02, -0.05], [-0.28, -0.1], [-0.28, 0.12], [0.02, 0.05]] : [[-0.06, -0.03], [0.2, 0.0], [0.2, 0.06], [-0.06, 0.06]]), 0, !swim && !i);
  }
  pen.box(gold, -0.24, -0.12, 0.12, 0.32, 0.05);
  pen.limb(dark, [[0.02, -0.06], [0.16, 0.04], [hand[0] - 0.04, hand[1] + 0.1]], [0.055, 0.045]);
  pen.blob(suit, [[-0.13, -0.1], [0.12, -0.1], [0.14, 0.16], [0.08, 0.32], [-0.1, 0.32], [-0.14, 0.14]]);
  pen.line(gold, 0.05, [-0.12, 0.18], [0.13, 0.18]);
  pen.limb(suit, [[-0.02, -0.04], [0.12, 0.1], hand], [0.055, 0.045]);
  pen.ball(gold, 0, -0.28, 0.23);
  const glass = look.single ? look.pale : light(look, near(look, 195, 0.8), 0.2);
  pen.ball(glass, 0.06, -0.28, 0.15);
  if (look.skins) { pen.disc(look.skins[wrap(Math.round(hand[0] * 100), look.skins.length)], 0.07, -0.27, 0.1); }
  for (const x of [0.04, 0.12]) pen.disc(look.ink, x, -0.29, 0.016, 0.02);
  smile(pen, 0.085, -0.26, 0.04);
  for (const [x, y, r] of [[-0.06, -0.62, 0.05], [0.04, -0.78, 0.035], [-0.04, -0.92, 0.055]]) pen.stroke(look.pale, 0.022, (c) => c.arc(x, y, r, 0, TAU));
}

function weeds(pen: Pen, { look, weed }: Sea, x: number, y: number, h: number, k: number) {
  for (const [i, dx] of [-0.2, 0.02, 0.22].entries()) {
    const tall = h * (0.72 + wrap(k * 0.37 + i * 0.29, 1) * 0.4);
    const color = i === 1 ? light(look, weed, 0.2) : weed;
    const stem: Dot[] = [[x + dx, y], [x + dx + 0.06, y - tall * 0.35], [x + dx - 0.05, y - tall * 0.7], [x + dx + 0.04, y - tall]];
    pen.limb(color, stem, [0.03, 0.028, 0.012]);
    if (pen.pixel > 24) for (let j = 1; j < 5; j++) {
      const [px, py] = placeOn(stem, j / 5);
      const s = j % 2 ? 1 : -1;
      pen.blob(color, [[px, py], [px + s * 0.09, py - 0.09], [px + s * 0.17, py - 0.07], [px + s * 0.1, py + 0.01]], 0.013);
    }
  }
}

// ── Places on the chart. They lie around (0, 0). ─────────

interface Spot {
  sea: Sea;
  k: number;
  own: readonly number[];
  crew: number;
}
const tint = ({ roofs }: Sea, k: number) => roofs[wrap(k, roofs.length)];
const house = (pen: Pen, sea: Sea, x: number, y: number, s: number, k: number) => pen.at(x, y, s, (p) => {
  const [wall, roof] = [sea.sand, tint(sea, k)];
  if (k % 2) { // A shell
    p.blob(roof, [[-0.32, 0], [-0.34, -0.24], [-0.16, -0.5], [0.06, -0.7], [0.18, -0.46], [0.34, -0.22], [0.32, 0]]);
    for (const [y0, w] of [[-0.2, 0.32], [-0.36, 0.24], [-0.5, 0.13]]) p.curve(deep(sea.look, roof, 0.3), 0.03, [[-w, y0], [0, y0 + 0.07], [w, y0 - 0.04]]);
  } else {
    p.box(wall, -0.26, -0.36, 0.52, 0.36, 0.03);
    p.poly(roof, [[-0.34, -0.34], [0, -0.7], [0.34, -0.34]]);
  }
  p.form(sea.line, (c) => { c.moveTo(-0.09, 0); c.lineTo(-0.09, -0.12); c.arc(0, -0.12, 0.09, Math.PI, TAU); c.lineTo(0.09, 0); c.closePath(); });
  p.disc(sea.lamp, 0.02, -0.08, 0.026);
});

const PLACES: readonly ((pen: Pen, spot: Spot) => void)[] = [
  // Hotel for eels
  (pen, { sea, k, crew }) => {
    const { look, sand, line, lamp, gold } = sea;
    const roof = tint(sea, k);
    const front = light(look, tint(sea, k + 2), 0.35);
    pen.box(sand, -1.0, 0.52, 2, 0.16, 0.05);
    for (const s of [-1, 1]) {
      pen.box(front, s * 0.72 - 0.26, -0.44, 0.52, 0.98, 0.03);
      pen.poly(roof, [[s * 0.72 - 0.34, -0.42], [s * 0.72, -0.9], [s * 0.72 + 0.34, -0.42]]);
    }
    pen.box(front, -0.5, -0.76, 1.0, 1.3, 0.03);
    pen.form(roof, (c) => { c.moveTo(-0.6, -0.74); c.quadraticCurveTo(0, -1.42, 0.6, -0.74); c.closePath(); });
    pen.ball(gold, 0, -1.1, 0.07);
    const windows: readonly Dot[] = [[-0.3, -0.5], [0, -0.5], [0.3, -0.5], [-0.3, -0.12], [0, -0.12], [0.3, -0.12], [-0.72, -0.16], [0.72, -0.16], [-0.72, 0.24], [0.72, 0.24]];
    for (const [i, [x, y]] of windows.entries()) pen.ball(wrap(i * 3 + k, 4) ? line : lamp, x, y, 0.11);
    for (const [i, [x, y]] of windows.entries()) if (wrap(i * 7 + k * 3, 10) < 2 + crew * 5) {
      const color = tint(sea, k + i + 1);
      const s = x < 0 || (x === 0 && i % 2) ? -1 : 1;
      const long = 0.24 + wrap(i * 0.37 + k * 0.21, 1) * 0.2;
      pen.limb(color, [[x, y + 0.02], [x + s * long * 0.6, y + 0.06], [x + s * long, y - 0.1]], [0.05, 0.052, 0.062]);
      eye(pen, x + s * long + s * 0.012, y - 0.13, 0.026);
    }
    pen.form(line, (c) => { c.moveTo(-0.16, 0.54); c.lineTo(-0.16, 0.3); c.arc(0, 0.3, 0.16, Math.PI, TAU); c.lineTo(0.16, 0.54); c.closePath(); });
    pen.poly(tint(sea, k + 1), [[-0.26, 0.16], [0.26, 0.16], [0.34, 0.3], [-0.34, 0.3]]);
    for (const x of [-0.2, 0, 0.2]) pen.disc(look.pale, x, 0.3, 0.05);
  },
  // The jam on the road of the crabs
  (pen, { sea, k, crew }) => {
    const { look, sand, line } = sea;
    const road: readonly Dot[] = [[-1.5, 0.5], [-0.8, 0.66], [-0.1, 0.36], [0.5, 0.56], [1.0, 0.2], [0.72, -0.34], [0.1, -0.3], [-0.5, -0.46], [-0.7, -0.92]];
    pen.curve(line, 0.44, road);
    pen.curve(sand, 0.39, road);
    dotted(pen, deep(look, sand, 0.35), road, 0.03, 0.16);
    const many = 3 + Math.round(crew * 5);
    for (let i = many - 1; i >= 0; i--) {
      const t = 0.94 - i * (0.86 / many);
      const [x, y] = placeOn(road, t);
      pen.at(x, y + 0.1, 0.62 + (i % 3) * 0.08, (p) => crab(p, tint(sea, k + i * 2), i % 3 === 0 ? [[-0.4, -0.72], [0.4, -0.72]] : i % 3 === 1 ? [[-0.5, -0.42], [0.5, -0.42]] : [[-0.5, -0.34], [0.42, -0.7]]), i % 2 ? 0.1 : -0.08, false, 0.036);
    }
    // Too late for everybody: a snail in front
    pen.at(-0.76, -0.96, 0.56, (p) => snail(p, sea, look.pale, tint(sea, k + 1)), 0, true, 0.036);
  },
  // The wreck is the town hall
  (pen, { sea, k, crew }) => {
    const { look, wood, line, lamp, sand, gold } = sea;
    pen.box(sand, -0.9, 0.56, 1.8, 0.14, 0.05);
    for (const [x, h] of [[-0.42, 1.2], [0.3, 1.42]]) {
      pen.limb(wood, [[x, 0], [x + 0.12, -h]], [0.05, 0.035]);
      pen.poly(look.pale, [[x + 0.02, -h * 0.4], [x + 0.1, -h * 0.9], [x + 0.52, -h * 0.5], [x + 0.34, -h * 0.36]]);
      pen.poly(tint(sea, k + (x < 0 ? 0 : 2)), [[x + 0.12, -h], [x - 0.2, -h - 0.06], [x + 0.12, -h - 0.2]]);
    }
    pen.poly(wood, [[-1.14, -0.42], [-0.72, -0.12], [0.6, -0.04], [1.16, -0.42], [0.92, 0.34], [0.6, 0.6], [-0.7, 0.6], [-0.98, 0.24]]);
    for (const y of [0.12, 0.3, 0.46]) pen.curve(deep(look, wood, 0.35), 0.026, [[-0.98 + y * 0.3, y - 0.06], [0, y + 0.02], [0.98 - y * 0.3, y - 0.06]]);
    for (const [i, x] of [-0.62, -0.32, 0.34, 0.64].entries()) pen.ball(wrap(i + k, 3) ? lamp : line, x, 0.16, 0.1);
    pen.form(line, (c) => { c.moveTo(-0.14, 0.6); c.lineTo(-0.14, 0.34); c.arc(0, 0.34, 0.14, Math.PI, TAU); c.lineTo(0.14, 0.6); c.closePath(); });
    for (const x of [-0.2, 0.2]) pen.box(gold, x - 0.035, 0.24, 0.07, 0.36, 0.02);
    // The mayor waves
    pen.at(-0.02, -0.08, 0.62, (p) => octopus(p, tint(sea, k + 1), [[0.62, -0.42], [-0.6, -0.1], [0.5, 0.16], [-0.7, -0.5]]), 0, false, 0.036);
    pen.at(-0.04, -0.34, 0.6, (p) => { p.box(look.ink, -0.2, 0.0, 0.4, 0.07, 0.03); p.box(look.ink, -0.13, -0.26, 0.26, 0.28, 0.02); p.flat(gold, -0.13, -0.05, 0.26, 0.05); });
    if (crew > 0.3) pen.at(0.86, 0.56, 0.6, (p) => crab(p, tint(sea, k + 3), [[-0.38, -0.7], [0.5, -0.4]]), 0, false, 0.036);
  },
  // Holds the map against the light
  (pen, { sea, k }) => {
    const { look, lamp, line, sand } = sea;
    pen.facet(withAlpha(lamp, look.night ? 0.28 : 0.5), [0.98, -0.86], [-0.3, -0.62], [-0.4, 0.72], [1.06, -0.72]);
    pen.at(-0.72, 0.02, 1.02, (p) => diver(p, sea, tint(sea, k), [0.36, -0.16], false));
    const sheet: readonly Dot[] = [[-0.4, -0.46], [0.0, -0.52], [0.36, -0.44], [0.4, 0.22], [0.04, 0.16], [-0.36, 0.24]];
    pen.poly(lerpColor(look.pale, lamp, 0.3), sheet);
    for (const [r, s] of [[0.24, 0], [0.16, 0.02], [0.08, 0.03]]) pen.stroke(line, 0.024, (c) => c.ellipse(-0.02 + s, -0.14, r, r * 0.8, 0.4, 0, TAU));
    for (const x of [-0.14, 0.16]) pen.line(withAlpha(line, 0.35), 0.016, [x, -0.48], [x + 0.02, 0.2]);
    pen.disc(tint(sea, k + 1), 0.0, -0.13, 0.034);
    pen.ball(tint(sea, k), -0.36, -0.12, 0.05);
    // The light belongs to somebody
    pen.at(0.94, 0.12, 0.86, (p) => {
      const color = tint(sea, k + 2);
      p.limb(line, [[0.0, -0.4], [-0.02, -0.86], [0.04, -1.0]], [0.026, 0.02], 0);
      p.poly(color, [[0.36, 0], [0.62, -0.24], [0.56, 0], [0.62, 0.24]]);
      p.blob(color, [[-0.44, -0.02], [-0.24, -0.38], [0.14, -0.4], [0.42, -0.04], [0.2, 0.34], [-0.2, 0.36]]);
      p.blob(line, [[-0.44, 0.04], [-0.1, 0.02], [-0.02, 0.1], [-0.16, 0.26], [-0.36, 0.22]], 0.014);
      for (const x of [-0.34, -0.22, -0.1]) p.poly(look.pale, [[x - 0.04, 0.05], [x + 0.04, 0.045], [x, 0.13]], 0.008);
      eye(p, -0.16, -0.16, 0.085);
      p.ball(lamp, 0.04, -1.04, 0.11);
    });
    weeds(pen, sea, -1.3, 0.72, 0.7, k);
    pen.line(sand, 0.06, [-1.3, 0.74], [0.3, 0.74]);
  },
  // Too large, therefore an island
  (pen, { sea, k, crew }) => {
    const { look, whale, sand, wood, weed } = sea;
    pen.blob(sand, [[-1.4, 0.14], [-1.0, -0.52], [-0.2, -0.7], [0.7, -0.62], [1.34, -0.4], [1.46, 0.24], [0.8, 0.72], [-0.6, 0.76]]);
    pen.blob(light(look, sand, 0.35), [[-1.28, 0.14], [-0.92, -0.42], [-0.2, -0.6], [0.66, -0.52], [1.2, -0.32], [1.32, 0.2], [0.74, 0.62], [-0.58, 0.66]], 0);
    pen.blob(whale, [[1.16, -0.3], [1.36, -0.56], [1.16, -0.52], [1.0, -0.62], [0.94, -0.3], [0.74, 0.02], [0.92, 0.12]]);
    pen.blob(whale, [[-1.14, 0.16], [-1.0, -0.28], [-0.5, -0.46], [0.2, -0.36], [0.76, -0.08], [1.0, 0.04], [0.7, 0.36], [-0.2, 0.52], [-0.86, 0.46]]);
    pen.blob(look.pale, [[-1.12, 0.22], [-0.6, 0.2], [0.1, 0.32], [0.3, 0.4], [-0.2, 0.5], [-0.84, 0.44]], 0);
    for (const y of [0.29, 0.37, 0.44]) pen.curve(lerpColor(look.pale, whale, 0.5), 0.02, [[-1.02, y], [-0.6, y + 0.01], [-0.06 - (y - 0.29), y + 0.05]]);
    pen.blob(deep(look, whale, 0.2), [[-0.3, 0.2], [-0.02, 0.26], [0.1, 0.54], [-0.16, 0.48]]);
    eye(pen, -0.72, 0.06, 0.056, true);
    // Palm, house and a flag live on it
    pen.limb(wood, [[-0.24, -0.4], [-0.2, -0.76], [-0.08, -1.06]], [0.045, 0.034]);
    for (let i = 0; i < 6; i++) pen.at(-0.07, -1.06, 1, (p) => p.blob(weed, [[0, -0.02], [0.18, -0.12], [0.38, 0.03], [0.18, -0.03]], 0.014), Math.PI + (i / 5) * Math.PI * 1.1);
    house(pen, sea, 0.22, -0.32, 0.62, k * 2);
    pen.limb(wood, [[-0.62, -0.42], [-0.62, -0.8]], [0.02]);
    pen.poly(tint(sea, k + 1), [[-0.62, -0.8], [-0.36, -0.72], [-0.62, -0.62]]);
    if (crew > 0.35) pen.at(0.72, -0.2, 0.44, (p) => crab(p, tint(sea, k + 2)), 0.35, false, 0.05);
  },
  // Village
  (pen, { sea, k, crew }) => {
    const { sand, lamp, line } = sea;
    const lane: readonly Dot[] = [[-1.2, 0.56], [-0.4, 0.4], [0.2, 0.62], [1.2, 0.42]];
    pen.curve(line, 0.26, lane);
    pen.curve(sand, 0.21, lane);
    for (const [i, [x, y, s]] of [[-0.86, -0.24, 0.78], [-0.1, -0.44, 0.9], [0.72, -0.26, 0.8], [-0.5, 0.24, 0.94], [0.36, 0.26, 1.02], [1.06, 0.2, 0.76]].entries()) house(pen, sea, x, y, s, k + i);
    for (const x of [-0.14, 0.74]) { pen.limb(line, [[x, 0.54], [x, 0.14]], [0.018]); pen.ball(lamp, x, 0.1, 0.06); }
    if (crew > 0.2) pen.at(-0.98, 0.5, 0.62, (p) => seahorse(p, sea, tint(sea, k + 2), tint(sea, k + 4)), 0, false, 0.034);
    if (crew > 0.5) pen.at(1.2, 0.64, 0.52, (p) => snail(p, sea, tint(sea, k + 1), tint(sea, k + 3)), 0, true, 0.04);
  },
  // Forest of weed
  (pen, { sea, k, crew }) => {
    for (const [i, [x, y]] of [[-0.9, 0.08], [0, -0.06], [0.9, 0.08], [-0.46, 0.44], [0.5, 0.46]].entries()) {
      if (i === 3 && crew > 0.15) pen.at(0.02, 0.06, 1.0, (p) => turtle(p, sea, light(sea.look, sea.weed, 0.45), tint(sea, k)), -0.1, false, 0.022);
      weeds(pen, sea, x, y + 0.2, 1.0, k + i);
    }
    if (crew > 0.4) pen.at(-0.9, -0.62, 0.66, (p) => fishes(p, sea, tint(sea, k + 1), tint(sea, k + 2)), 0.15, false, 0.03);
  },
  // The post comes with eight arms
  (pen, { sea, k, crew }) => {
    const { look, sand, wood, gold } = sea;
    pen.box(tint(sea, k + 1), 0.62, -0.28, 0.5, 0.84, 0.16);
    pen.box(sea.line, 0.72, -0.06, 0.3, 0.07, 0.02);
    pen.ball(gold, 0.87, 0.22, 0.08);
    pen.line(sand, 0.08, [-1.1, 0.6], [1.24, 0.6]);
    const ends: readonly Dot[] = [[0.52, -0.02], [-0.66, -0.36], [0.44, -0.62], [-0.72, 0.16]];
    pen.at(-0.18, 0.02, 1.3, (p) => octopus(p, tint(sea, k), ends), 0, false, 0.018);
    for (const [i, [x, y]] of ends.entries()) pen.at(-0.18 + x * 1.3, 0.02 + y * 1.3, 1, (p) => {
      if (i % 2) { p.box(wood, -0.17, -0.2, 0.34, 0.26, 0.02); p.line(gold, 0.04, [0, -0.2], [0, 0.06]); p.line(gold, 0.04, [-0.17, -0.07], [0.17, -0.07]); } else { p.box(look.pale, -0.18, -0.12, 0.36, 0.22, 0.02); p.curve(sea.line, 0.02, [[-0.17, -0.11], [0, 0.02], [0.17, -0.11]]); p.disc(tint(sea, k + 2), 0, 0.01, 0.034); }
    }, i % 2 ? 0.1 : -0.15);
    if (crew > 0.4) pen.at(-1.02, 0.44, 0.5, (p) => crab(p, tint(sea, k + 3), [[-0.38, -0.74], [0.38, -0.74]]), 0, false, 0.04);
  },
];

/** Rose of the winds. Instead of letters it has a star, a shell, a fish and an anchor. */
function compass(pen: Pen, sea: Sea, k: number) {
  const { look, gold, line } = sea;
  const [a, b] = [tint(sea, k), look.pale];
  pen.ball(sea.sand, 0, 0, 0.5);
  pen.stroke(line, 0.02, (c) => c.arc(0, 0, 0.42, 0, TAU));
  for (const [r, off] of [[0.32, Math.PI / 4], [0.48, 0]]) for (let i = 0; i < 4; i++) {
    const t = off + (i / 4) * TAU;
    pen.facet(off ? gold : a, [0, 0], polar(r * 0.28, t - Math.PI / 4), polar(r, t));
    pen.facet(b, [0, 0], polar(r * 0.28, t + Math.PI / 4), polar(r, t));
    pen.stroke(line, 0.016, (c) => { c.moveTo(...polar(r * 0.28, t - Math.PI / 4)); c.lineTo(...polar(r, t)); c.lineTo(...polar(r * 0.28, t + Math.PI / 4)); });
  }
  pen.ball(gold, 0, 0, 0.06);
  pen.at(0, -0.62, 1, (p) => p.form(gold, (c) => starTrace(c, 0, 0, 0.12)));
  pen.at(0, 0.62, 1, (p) => { p.stroke(line, 0.045, (c) => { c.moveTo(0, -0.08); c.lineTo(0, 0.1); c.moveTo(-0.09, 0.02); c.arc(0, 0.02, 0.09, Math.PI, 0, true); c.moveTo(-0.05, -0.05); c.lineTo(0.05, -0.05); }); });
  pen.at(0.64, 0, 1, (p) => { p.poly(a, [[-0.05, 0], [-0.13, -0.07], [-0.13, 0.07]], 0.014); p.ball(a, 0.03, 0, 0.09, 0.06, 0, 0.014); });
  pen.at(-0.64, 0, 1, (p) => { p.form(gold, (c) => { c.moveTo(0, 0.09); c.lineTo(-0.11, -0.02); c.arc(0, -0.02, 0.11, Math.PI, TAU); c.closePath(); }); for (const x of [-0.05, 0, 0.05]) p.line(line, 0.014, [0, 0.07], [x, -0.1]); });
}

// scheme-mode: semantic — the water goes from the pale to the dark tones of the palette, its people take the strong ones
export const underwaterValleyChart: PatternGenerator = {
  name: 'underwater-valley-chart',
  displayName: 'Underwater Valley Chart',
  description:
    'Chart of the valley under the sea: depth lines go down to a hotel for eels, the road of the crabs has a jam, a wreck is the town hall, a diver holds the map against the light, and a whale is too large and is drawn as an island.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const depthSteps = Math.round(getParam(options, paramDefs, 'depthSteps'));
    const places = getParam(options, paramDefs, 'places');
    const travellers = getParam(options, paramDefs, 'travellers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.205, 36);
    const [slideX, slideY, firstPlace, firstColor, lean] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.022);

    // From the beach down to where it is dark
    const ladder: readonly (readonly [number, number])[] = night
      ? [[170, 0.5], [180, 0.44], [192, 0.38], [205, 0.33], [222, 0.28], [245, 0.24], [265, 0.19]]
      : [[62, 0.9], [150, 0.84], [172, 0.78], [186, 0.7], [200, 0.62], [218, 0.54], [245, 0.46]];
    const steps = Array.from({ length: depthSteps + 1 }, (_, i) => {
      const t = (i / depthSteps) * (ladder.length - 1);
      const [a, b] = [ladder[Math.floor(t)], ladder[Math.min(ladder.length - 1, Math.floor(t) + 1)]];
      const color = ([hue, level]: readonly [number, number]) => (single ? toned(look, brights[0], night ? level * 0.7 : level) : near(look, hue, level));
      return lerpColor(color(a), color(b), t - Math.floor(t));
    });
    const solo = (level: number) => toned(look, brights[0], level);
    const sea: Sea = {
      look,
      line: ink,
      weed: single ? solo(night ? 0.56 : 0.36) : near(look, 140, night ? 0.52 : 0.42),
      sand: single ? solo(night ? 0.8 : 0.93) : near(look, 46, night ? 0.74 : 0.87),
      wood: single ? solo(0.32) : near(look, 24, 0.44),
      gold: single ? solo(0.8) : near(look, 44, 0.76),
      lamp: single ? pale : near(look, 54, 0.86),
      whale: single ? solo(night ? 0.6 : 0.44) : near(look, 215, night ? 0.6 : 0.5),
      roofs: single ? [0.84, 0.36, 0.6, 0.74].map(solo) : [near(look, 5, 0.58), near(look, 46, 0.78), near(look, 325, 0.62), near(look, 24, 0.64), near(look, 280, 0.6), near(look, 155, 0.56)],
    };

    const [wide, high] = [3.9, 2.9];
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * high];
    const [r0, r1] = span(halfY, offY, high);
    const shiftOf = (row: number) => offX + wrap(row, 2) * wide * 0.5;
    interface Cell { x: number; y: number; own: number[]; serial: number }
    const cells: Cell[] = [];
    for (let row = r0; row <= r1; row++) {
      const [c0, c1] = span(halfX, shiftOf(row), wide);
      for (let col = c0; col <= c1; col++) {
        const own = rolls(cellAt(col, row), 14);
        cells.push({ x: shiftOf(row) + col * wide + (own[0] - 0.5) * 0.3, y: offY + row * high + (own[1] - 0.5) * 0.24, own, serial: col + row * 3 });
      }
    }

    // Depth: every place lies in a hollow of its own
    const grid = Math.max(0.12, 2.6 / unit);
    const cols = Math.ceil((halfX * 2) / grid) + 5;
    const rows = Math.ceil((halfY * 2) / grid) + 5;
    const field = new Float32Array(cols * rows);
    for (const { x, y, own } of cells) {
      const [rx, ry] = [1.5 + own[2] * 0.42, 1.04 + own[3] * 0.34];
      const [gx, gy] = [(x + halfX) / grid + 2, (y + halfY) / grid + 2];
      const [wx, wy] = [(rx * 2.2) / grid, (ry * 2.2) / grid];
      const [turn, bend] = [own[4] * TAU, 0.2 + own[5] * 0.16];
      for (let j = Math.max(1, Math.floor(gy - wy)); j <= Math.min(rows - 2, gy + wy); j++) for (let i = Math.max(1, Math.floor(gx - wx)); i <= Math.min(cols - 2, gx + wx); i++) {
        const [dx, dy] = [((i - gx) * grid) / rx, ((j - gy) * grid) / ry];
        const d = Math.hypot(dx, dy) * (1 + bend * 0.5 * Math.sin(Math.atan2(dy, dx) * 3 + turn) + 0.06 * Math.sin(Math.atan2(dy, dx) * 7 + turn * 2));
        const q = 1 - (d * d) / 4.84;
        if (q > 0) field[j * cols + i] += q * q * q * q * (0.86 + own[6] * 0.28);
      }
    }
    pen.flat(steps[0], -halfX, -halfY, halfX * 2, halfY * 2);
    const place = (x: number, y: number): Dot => [(x - 2) * grid - halfX, (y - 2) * grid - halfY];
    // The dark lies at the bottom of each step
    for (let i = 1; i <= depthSteps; i++) {
      const lines = depthLines(field, cols, rows, 0.1 + ((i - 1) / depthSteps) * 0.94, place);
      const trace = (c: Ctx) => {
        for (const line of lines) {
          const n = line.length;
          c.moveTo((line[n - 1][0] + line[0][0]) / 2, (line[n - 1][1] + line[0][1]) / 2);
          for (let j = 0; j < n; j++) {
            const to = line[(j + 1) % n];
            c.quadraticCurveTo(line[j][0], line[j][1], (line[j][0] + to[0]) / 2, (line[j][1] + to[1]) / 2);
          }
          c.closePath();
        }
      };
      ctx.fillStyle = steps[i];
      ctx.beginPath();
      trace(ctx);
      ctx.fill('evenodd');
      ctx.strokeStyle = night ? lerpColor(steps[i], pale, 0.34) : lerpColor(steps[i], ink, i % 3 === 0 ? 0.62 : 0.3);
      ctx.lineWidth = i % 3 === 0 ? 0.036 : 0.02;
      ctx.stroke();
    }

    // Routes between the places
    const dash = lerpColor(ink, pale, night ? 1 : 0);
    for (const { x, y, own } of cells) if (own[7] < places) {
      const down = own[8] < 0.5 ? 1 : -1;
      dotted(pen, dash, smoothPath([[x + 0.3, y + down * 0.6], [x + wide * 0.3, y + down * high * 0.3], [x + wide * 0.36, y + down * high * 0.56], [x + wide * 0.5, y + down * (high - 0.7)]]), 0.032, 0.15);
    }
    for (const { x, y, own, serial } of cells) {
      if (x < -halfX - 4 || x > halfX + 2.2 || y < -halfY - 3 || y > halfY + 3) continue;
      const k = serial + Math.floor(firstColor * 30);
      const kind = wrap(serial * 3 + Math.floor(firstPlace * PLACES.length), PLACES.length);
      if (own[7] < places) pen.at(x, y + 0.08, 1, (p) => PLACES[kind](p, { sea, k, own, crew: travellers }), 0, own[9] < 0.4);
      else { weeds(pen, sea, x - 0.4, y + 0.5, 0.8, k); weeds(pen, sea, x + 0.5, y + 0.3, 0.7, k + 1); }
      // On the way between two of them
      const [mx, my] = [x + wide * 0.5, y];
      const [lift, sway] = [(own[10] - 0.5) * 0.3, (own[11] - 0.5) * 0.3];
      if (serial % 4 === 0) pen.at(mx, my + lift * 0.5, 0.86, (p) => compass(p, sea, k), (lean - 0.5) * 0.4);
      else {
        weeds(pen, sea, mx + 0.42, my + 0.62, 0.72, k + 2);
        if (own[12] < travellers) {
          if (wrap(k, 3) === 0) pen.at(mx - 0.06, my + lift, 0.94, (p) => diver(p, sea, tint(sea, k + 1), [0.34, 0.12], true), -0.14, own[13] < 0.5, 0.022);
          else pen.at(mx - 0.1, my - 0.12 + lift, 0.96, (p) => TRAVELLERS[wrap(k * 2 + 1, TRAVELLERS.length)](p, sea, tint(sea, k + 2), tint(sea, k + 4)), sway, own[13] < 0.5, 0.022);
        }
      }
      for (const [i, dx] of [0.26, 0.74].entries()) if (wrap(own[12] * 3 + i * 0.41, 1) < travellers) pen.at(x + wide * (i ? 0.25 : -0.25), y - high * 0.5 + sway + 0.06 * dx, 0.66, (p) => TRAVELLERS[wrap(k * 5 + i * 4, TRAVELLERS.length)](p, sea, tint(sea, k + i + 1), tint(sea, k + i + 3)), sway * 0.8, own[10 + i] < 0.5, 0.03);
    }
    ctx.restore();
  },
};

const smoothPath = (points: readonly Dot[]): Dot[] => Array.from({ length: 25 }, (_, i) => placeOn(points, i / 24));
