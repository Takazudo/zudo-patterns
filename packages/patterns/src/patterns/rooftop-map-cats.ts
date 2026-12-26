import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'roofSize', label: 'Roof Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'catRoutes', label: 'Cat Routes', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'landmarks', label: 'Landmarks', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;

type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

type Paint = string | CanvasGradient;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** The item at any place of an endless row, also before its start */
const ring = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];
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
    skins: warm ? ['#f2c6a4', '#8f5c40', '#d9a07a', '#6f4532', '#c98c61', '#f0b994', '#a86f4c'] : tones([0.98, 0.7, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#a85f30', '#d9a24e', '#26211f'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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
    readonly rim = 0.012,
  ) {}
  /** The same drawing plane moved, turned and scaled. Small things get a slightly thinner rim. */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim / size ** 0.75) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim * 2, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.74) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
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
    if (rim > 0) paint(deep(look, color, 0.74), Math.max(rim, 0.6 / pixel));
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

/** About one unit long, feet at y = 0, turned to the right */
function drawCat(pen: Pen, fur: string, dark: string, pose: 'sit' | 'sleep' | 'walk') {
  const { look } = pen;
  const head = (x: number, y: number, shut = false) => pen.at(x, y, 0.24, (h) => {
    h.poly(fur, [[-0.95, -0.2], [-0.85, -1.35], [-0.2, -0.85], [0.2, -0.85], [0.85, -1.35], [0.95, -0.2]]);
    h.ball(fur, 0, 0, 1.02, 0.86);
    h.facet(fur, [-0.8, -0.2], [-0.7, -0.95], [0.7, -0.95], [0.8, -0.2]);
    if (shut) for (const side of [-1, 1]) h.arc(dark, 0.12, side * 0.42, -0.08, 0.2, 0.2, Math.PI - 0.2);
    else for (const side of [-1, 1]) h.disc(dark, side * 0.42, -0.02, 0.13, 0.2);
    h.facet(near(look, 350, 0.6), [-0.13, 0.22], [0.13, 0.22], [0, 0.38]);
    if (h.pixel > 16) for (const side of [-1, 1]) for (const dy of [0.22, 0.42]) h.line(dark, 0.05, [side * 0.55, dy], [side * 1.25, dy + (dy - 0.32) * 0.8]);
  });
  if (pose === 'sleep') {
    pen.ball(fur, 0, -0.24, 0.52, 0.25);
    for (const x of [-0.14, 0.04, 0.22]) pen.curve(dark, 0.04, [[x, -0.47 + Math.abs(x) * 0.05], [x + 0.05, -0.38], [x + 0.03, -0.3]]);
    pen.limb(fur, [[-0.42, -0.14], [-0.4, -0.03], [0.05, -0.02], [0.26, -0.05]], [0.06, 0.07, 0.065, 0.05]);
    head(0.4, -0.24, true);
  } else if (pose === 'sit') {
    pen.limb(fur, [[-0.24, -0.08], [-0.5, -0.06], [-0.56, -0.3], [-0.46, -0.42]], [0.06, 0.06, 0.055, 0.04]);
    pen.form(fur, (c) => {
      c.moveTo(-0.3, 0);
      c.bezierCurveTo(-0.46, -0.4, -0.12, -0.5, -0.04, -0.78);
      c.lineTo(0.22, -0.78);
      c.quadraticCurveTo(0.3, -0.4, 0.26, 0);
      c.closePath();
    });
    pen.line(dark, 0.02, [0.12, 0], [0.12, -0.26]);
    head(0.1, -0.88);
  } else {
    pen.limb(fur, [[-0.4, -0.42], [-0.62, -0.56], [-0.6, -0.86], [-0.48, -0.94]], [0.05, 0.05, 0.05, 0.035]);
    for (const [x, to] of [[-0.3, -0.38], [0.22, 0.32]]) pen.limb(deep(look, fur, 0.2), [[x, -0.34], [to, 0]], [0.07, 0.05]);
    pen.blob(fur, [[-0.42, -0.5], [0, -0.52], [0.36, -0.56], [0.36, -0.3], [0, -0.24], [-0.4, -0.26]]);
    for (const [x, to] of [[-0.28, -0.2], [0.26, 0.18]]) pen.limb(fur, [[x, -0.34], [to, 0]], [0.075, 0.05]);
    for (const x of [-0.2, -0.02, 0.16]) pen.line(dark, 0.04, [x, -0.52], [x + 0.02, -0.4]);
    head(0.46, -0.68);
  }
}

const wrap = (value: number, count: number) => ((value % count) + count) % count;

/** A colour for large quiet areas: it keeps the brightness of the paper */
const calm = (look: Look, hue: number, day: number, night: number, paper = 0.3) => lerpColor(near(look, hue, look.night ? night : day), look.bg, look.single ? 0 : paper);

interface Frame {
  pen: Pen;
  /** Half of the picture in drawing units; the origin is in its middle */
  halfX: number;
  halfY: number;
}

/** Puts the origin in the middle and sets the size of a unit. The caller restores the context. */
function openFrame(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): Frame {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

/** The numbers `i` for which `offset + i * step` lies within `half` plus a margin of the middle */
function span(half: number, step: number, offset: number, before = step, after = before): number[] {
  const from = Math.floor((-half - after - offset) / step);
  const to = Math.ceil((half + before - offset) / step);
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
}

// ── The town from above ─────────

interface Town {
  look: Look;
  line: string;
  white: string;
  lane: string;
  leaf: string;
  glass: string;
  brick: string;
  sun: string;
}

/** One side of a roof: from the eaves a, b up to the ridge d, c, with rows of tiles */
function slope(pen: Pen, color: string, a: Dot, b: Dot, c: Dot, d: Dot, courses: number) {
  const { look } = pen;
  pen.poly(color, [a, b, c, d]);
  const dark = deep(look, color, 0.2);
  const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const count = Math.max(2, Math.round(long / 0.1));
  for (let i = 0; i < courses; i++) {
    const [t0, t1] = [i / courses, (i + 1) / courses];
    const [p0, p1] = [between(a, d, t0), between(b, c, t0)];
    const [q0, q1] = [between(a, d, t1), between(b, c, t1)];
    if (i) pen.line(dark, 0.013, p0, p1);
    for (let k = 1; k < count; k++) {
      const s = (k + (i % 2) * 0.5 - 0.25) / count;
      pen.line(dark, 0.011, between(p0, p1, s), between(between(p0, p1, s), between(q0, q1, s), 0.62));
    }
  }
}

function chimney(pen: Pen, town: Town, x: number, y: number, smokes: boolean) {
  pen.flat(withAlpha(town.line, 0.28), x - 0.01, y + 0.02, 0.17, 0.11);
  pen.box(town.brick, x - 0.055, y - 0.055, 0.11, 0.11, 0.008);
  pen.flat(town.line, x - 0.028, y - 0.028, 0.056, 0.056);
  if (smokes) for (const [dx, dy, r] of [[0.04, -0.09, 0.035], [0.1, -0.17, 0.05], [0.19, -0.24, 0.065]]) pen.disc(withAlpha(town.white, 0.8), x + dx, y + dy, r);
}

const ROOFS = 10;

/** One of ten roofs, seen from above, in a box around zero */
function drawRoof(pen: Pen, town: Town, kind: number, w: number, h: number, color: string, second: string) {
  const { look, line, white, leaf, glass } = town;
  const [l, r, t, b] = [-w / 2, w / 2, -h / 2, h / 2];
  const [north, east, south, west] = [light(look, color, 0.2), deep(look, color, 0.06), deep(look, color, 0.2), light(look, color, 0.08)];
  const ridge = light(look, color, 0.5);
  if (kind === 0) {
    slope(pen, north, [l, t], [r, t], [r, 0], [l, 0], 4);
    slope(pen, south, [l, b], [r, b], [r, 0], [l, 0], 4);
    pen.line(ridge, 0.035, [l, 0], [r, 0]);
  } else if (kind === 1) {
    const k = Math.min(w, h) * 0.46;
    slope(pen, north, [l, t], [r, t], [r - k, 0], [l + k, 0], 4);
    slope(pen, south, [l, b], [r, b], [r - k, 0], [l + k, 0], 4);
    slope(pen, west, [l, t], [l, b], [l + k, 0], [l + k, 0], 4);
    slope(pen, east, [r, t], [r, b], [r - k, 0], [r - k, 0], 4);
    pen.line(ridge, 0.035, [l + k, 0], [r - k, 0]);
  } else if (kind === 2) {
    for (const [tone, p, q] of [[north, [l, t], [r, t]], [south, [l, b], [r, b]], [west, [l, t], [l, b]], [east, [r, t], [r, b]]] as const) slope(pen, tone, p, q, [0, 0], [0, 0], 5);
    pen.ball(second, 0, 0, 0.05);
  } else if (kind === 3) {
    // A terrace with a parasol and pots
    pen.box(color, l, t, w, h, 0.01);
    const floor = lerpColor(color, white, 0.6);
    pen.flat(floor, l + 0.06, t + 0.06, w - 0.12, h - 0.12);
    for (let i = 1; i < 7; i++) pen.line(deep(look, floor, 0.13), 0.01, [l + 0.06, mix(t + 0.06, b - 0.06, i / 7)], [r - 0.06, mix(t + 0.06, b - 0.06, i / 7)]);
    for (let i = 0; i < 8; i++) pen.facet(i % 2 ? white : second, [l + 0.27, t + 0.27], polar(0.17, (i / 8) * TAU, l + 0.27, t + 0.27), polar(0.17, ((i + 1) / 8) * TAU, l + 0.27, t + 0.27));
    pen.arc(line, 0.01, l + 0.27, t + 0.27, 0.165, 0, TAU);
    for (let i = 0; i < 4; i++) {
      pen.ball(town.brick, r - 0.12, t + 0.13 + i * 0.16, 0.055);
      pen.disc(leaf, r - 0.12, t + 0.13 + i * 0.16, 0.042);
    }
  } else if (kind === 4) {
    // Four wings round a garden
    const k = 0.24;
    slope(pen, north, [l, t], [r, t], [r - k, t + k], [l + k, t + k], 2);
    slope(pen, south, [l, b], [r, b], [r - k, b - k], [l + k, b - k], 2);
    slope(pen, west, [l, t], [l, b], [l + k, b - k], [l + k, t + k], 2);
    slope(pen, east, [r, t], [r, b], [r - k, b - k], [r - k, t + k], 2);
    pen.box(leaf, l + k, t + k, w - 2 * k, h - 2 * k, 0);
    pen.ball(light(look, leaf, 0.25), r - k - 0.1, t + k + 0.1, 0.08);
  } else if (kind === 5) {
    slope(pen, west, [l, t], [l, b], [0, b], [0, t], 4);
    slope(pen, east, [r, t], [r, b], [0, b], [0, t], 4);
    pen.line(ridge, 0.035, [0, t], [0, b]);
    for (const s of [-1, 1]) pen.box(glass, s * w * 0.27 - 0.06, t + 0.1, 0.12, 0.15, 0.01);
  } else if (kind === 6) {
    // A workshop with three rows of glass
    for (let i = 0; i < 3; i++) {
      const [y0, y1] = [mix(t, b, i / 3), mix(t, b, (i + 1) / 3)];
      slope(pen, i % 2 ? west : north, [l, y1], [r, y1], [r, y0 + 0.09], [l, y0 + 0.09], 2);
      pen.box(glass, l, y0, w, 0.09, 0);
      for (let k = 1; k < 6; k++) pen.line(line, 0.012, [mix(l, r, k / 6), y0], [mix(l, r, k / 6), y0 + 0.09]);
    }
  } else if (kind === 7) {
    // A long house with a wing to the front
    slope(pen, north, [l, t], [r, t], [r, t + h * 0.27], [l, t + h * 0.27], 3);
    slope(pen, south, [l, t + h * 0.54], [r, t + h * 0.54], [r, t + h * 0.27], [l, t + h * 0.27], 3);
    slope(pen, west, [l + w * 0.12, t + h * 0.4], [l + w * 0.12, b], [l + w * 0.32, b], [l + w * 0.32, t + h * 0.27], 3);
    slope(pen, east, [l + w * 0.52, t + h * 0.4], [l + w * 0.52, b], [l + w * 0.32, b], [l + w * 0.32, t + h * 0.27], 3);
    pen.line(ridge, 0.035, [l, t + h * 0.27], [r, t + h * 0.27]);
    pen.line(ridge, 0.035, [l + w * 0.32, t + h * 0.27], [l + w * 0.32, b]);
    pen.box(leaf, l + w * 0.6, t + h * 0.64, w * 0.4, h * 0.36, 0.03);
    for (const [dx, dy] of [[0.7, 0.75], [0.88, 0.82]]) pen.ball(light(look, leaf, 0.25), l + w * dx, t + h * dy, 0.07);
  } else if (kind === 8) {
    // A house of glass
    pen.box(color, l, t, w, h, 0.01);
    pen.box(glass, l + 0.06, t + 0.06, w - 0.12, h - 0.12, 0.01);
    for (const [dx, dy] of [[-0.28, -0.24], [0.26, 0.2], [-0.1, 0.26], [0.18, -0.22]]) pen.disc(withAlpha(leaf, 0.75), dx * w, dy * h, 0.09);
    for (let i = 1; i < 5; i++) pen.line(white, 0.018, [mix(l + 0.06, r - 0.06, i / 5), t + 0.06], [mix(l + 0.06, r - 0.06, i / 5), b - 0.06]);
    for (const y of [0.33, 0.67]) pen.line(white, 0.018, [l + 0.06, mix(t, b, y)], [r - 0.06, mix(t, b, y)]);
  } else {
    // Washing day on a flat roof
    pen.box(color, l, t, w, h, 0.01);
    pen.flat(deep(look, color, 0.14), l + 0.06, t + 0.06, w - 0.12, h - 0.12);
    for (const [k, y] of [t + 0.2, t + 0.46].entries()) {
      pen.line(white, 0.012, [l + 0.08, y], [r - 0.08, y]);
      for (let i = 0; i < 5; i++) {
        const c = distinct(color, [ring([white, second, leaf, white], i + k), white, line], 45);
        pen.box(c, l + 0.11 + i * ((w - 0.24) / 5), y, 0.09 + (i % 2) * 0.03, 0.12 + ((i + k) % 3) * 0.025, 0.008);
      }
    }
  }
}

function paw(pen: Pen, color: string, x: number, y: number, s: number, turn: number) {
  pen.at(x, y, s, (p) => {
    p.disc(color, 0, 0.18, 0.5, 0.42);
    for (const [px, py] of [[-0.55, -0.28], [-0.2, -0.6], [0.2, -0.6], [0.55, -0.28]]) p.disc(color, px, py, 0.18, 0.23);
  }, turn);
}

// scheme-mode: semantic — bg tints the lanes, foregrounds become roofs, routes and cats
export const rooftopMapCats: PatternGenerator = {
  name: 'rooftop-map-cats',
  displayName: 'Rooftop Map Cats',
  description:
    'The cats have a map of the town of their own, and it knows only roofs: one spot is the warm one, one lane is the edge of the world, a red cat has put flags on everything it likes, and at the round tower they all meet.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const roofSize = getParam(options, paramDefs, 'roofSize');
    const catRoutes = getParam(options, paramDefs, 'catRoutes');
    const landmarks = getParam(options, paramDefs, 'landmarks');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const [slideX, slideY, firstStory, firstRoof] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openFrame(ctx, options, look, unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 80), 0.0075);

    const line = lerpColor(ink, near(look, 260, 0.12), 0.25);
    const white = lerpColor(pale, near(look, 45, 0.94), 0.2);
    const tone = (hue: number, day: number, dark = day + 0.06) => near(look, hue, night ? dark : day);
    const lane = calm(look, 250, 0.3, 0.13, 0.1);
    const town: Town = {
      look, line, white, lane,
      leaf: tone(130, 0.42, 0.4),
      glass: near(look, 200, night ? 0.66 : 0.8),
      brick: tone(12, 0.38, 0.42),
      sun: near(look, 48, 0.82),
    };
    const roofs = single
      ? [near(look, 0, 0.45), near(look, 0, 0.62), lerpColor(ink, pale, 0.62), near(look, 0, 0.74)]
      : [tone(12, 0.5), tone(32, 0.62), lerpColor(near(look, 220, 0.5), lerpColor(ink, pale, 0.52), 0.5), tone(20, 0.6), tone(170, 0.5), lerpColor(ink, pale, 0.7), tone(45, 0.7)];
    const furs = single
      ? [line, white, lerpColor(ink, pale, 0.5)]
      : [line, tone(28, 0.6), white, lerpColor(ink, pale, 0.62), tone(20, 0.38, 0.42), lerpColor(ink, pale, 0.32)];
    const red = tone(3, 0.46, 0.5);
    const trails = single ? [white, near(look, 0, 0.8)] : [tone(3, 0.52), near(look, 48, 0.8), tone(212, 0.45, 0.6), white, tone(310, 0.5, 0.62)];

    const lean = -0.085;
    const [cell, down, world] = [1.12, 1.0, 0.46];
    // After three rows the world has an edge
    const pitch = down * 3 + world;
    const [reachX, reachY] = [halfX + halfY * 0.1, halfY + halfX * 0.1];
    const [offX, offY] = [(slideX - 0.5) * cell, (slideY - 0.5) * pitch];
    pen.flat(lane, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    pen.at(0, 0, 1, (map) => {
      const blocks = span(reachY, pitch, offY, pitch, 0.4);
      const wideOf = (row: number, col: number) => (wrap(col, 2) ? 0.92 : 1.08) + (wrap(row, 2) ? 0.04 : -0.04);
      const centre = (block: number, line3: number, col: number): Dot => {
        const row = block * 3 + line3;
        return [offX + (col + wrap(row, 2) * 0.5) * cell, offY + block * pitch + (line3 + 0.5) * down];
      };
      const cat = (x: number, y: number, s: number, k: number, pose: 'sit' | 'sleep' | 'walk', under: string, flip: boolean, own?: string) => {
        const fur = own ?? distinct(under, [ring(furs, k), ring(furs, k + 1), white, line], 60);
        map.disc(withAlpha(line, 0.25), x + 0.02, y, 0.42 * s, 0.09 * s);
        map.at(x, y, s, (p) => drawCat(p, fur, distinct(fur, [line, white], 80), pose), -lean, flip);
      };

      // Cobbles in the lanes, and the edge of the world
      for (const block of blocks) {
        const y = offY + block * pitch - world;
        map.flat(lerpColor(ink, near(look, 250, 0.08), 0.4), -reachX - 0.1, y - 0.03, reachX * 2 + 0.2, world + 0.06);
        const wave = lerpColor(lane, near(look, 215, night ? 0.5 : 0.6), 0.55);
        for (const col of span(reachX, 0.34, offX, 0.4)) {
          const [a, b] = rolls(placeAt(block, col, 40), 2);
          const [x, wy] = [offX + (col + a * 0.5) * 0.34, y + 0.08 + b * 0.3];
          map.curve(wave, 0.022, [[x - 0.09, wy], [x - 0.04, wy - 0.035], [x, wy], [x + 0.05, wy - 0.035], [x + 0.1, wy]]);
        }
        for (const col of span(reachX, cell * 2.4, offX + cell * wrap(block, 2), cell)) {
          const x = offX + (col * 2.4 + wrap(block, 2)) * cell;
          const [a, b] = rolls(placeAt(block, col, 41), 2);
          if (a >= landmarks) continue;
          // What lives beyond it: a dog, as the cats draw it
          const beast = tone(165, 0.5, 0.52);
          map.at(x + b * 0.2, y + 0.36, 0.36, (p) => {
            for (const [dx, r] of [[-1.35, 0.26], [-0.72, 0.36]]) {
              p.form(beast, (c) => {
                c.arc(dx, 0, r, Math.PI, TAU);
                c.closePath();
              });
              for (const k of [-0.5, 0, 0.5]) p.facet(town.sun, [dx + k * r - 0.06, -r * (1 - Math.abs(k) * 0.3)], [dx + k * r, -r * 1.45], [dx + k * r + 0.06, -r * (1 - Math.abs(k) * 0.3)]);
            }
            p.limb(beast, [[-1.85, 0], [-1.98, -0.3], [-1.82, -0.52]], [0.1, 0.07, 0.03]);
            p.limb(beast, [[0, 0.02], [0.02, -0.4], [0.1, -0.7]], [0.2, 0.19, 0.19]);
            p.blob(beast, [[-0.12, -0.88], [0.12, -1.02], [0.34, -0.88], [0.68, -0.8], [0.7, -0.6], [0.36, -0.55], [0.02, -0.58]]);
            p.blob(deep(look, beast, 0.35), [[-0.05, -0.92], [0.04, -0.86], [0, -0.5], [-0.14, -0.42], [-0.2, -0.62]]);
            p.ball(line, 0.68, -0.76, 0.07);
            p.ball(white, 0.27, -0.84, 0.065);
            p.disc(line, 0.29, -0.84, 0.032);
            for (const k of [0.4, 0.52]) p.facet(white, [k, -0.6], [k + 0.05, -0.5], [k + 0.1, -0.61]);
          }, -lean, b < 0.5);
        }
      }

      // ── Roofs
      for (const block of blocks) for (let r3 = 0; r3 < 3; r3++) for (const col of span(reachX, cell, offX, cell)) {
        const row = block * 3 + r3;
        const [x, y] = centre(block, r3, col);
        const own = rolls(placeAt(row, col), 10);
        const [w, h] = [wideOf(row, col) * mix(roofSize, 1, 0.55) * 0.97, 0.86 * mix(roofSize, 1, 0.55)];
        const n = col * 3 + row * 5 + Math.floor(firstRoof * 21);
        const story = wrap(col + row * 3 + Math.floor(firstStory * 8), 8);
        const plain = distinct(lane, [ring(roofs, n), ring(roofs, n + 1), white], 40);
        const color = story === 3 ? distinct(red, [plain, lerpColor(ink, pale, 0.68), white], 110) : plain;
        const second = distinct(color, [ring(roofs, n + 2), ring(trails, n), white], 70);
        const kind = story === 0 ? 3 : story === 3 ? 1 : wrap(col * 3 + row * 4 + Math.floor(firstRoof * 10), ROOFS);
        map.flat(withAlpha(line, 0.45), x - w / 2 + 0.05, y - h / 2 + 0.06, w, h);
        if (story === 5 && own[0] < landmarks) {
          // The round tower where they meet
          map.box(town.leaf, x - w / 2, y - h / 2, w, h, 0.02);
          for (let i = 0; i < 12; i++) map.disc(light(look, town.leaf, 0.2), ...polar(0.44, (i / 12) * TAU, x, y), 0.03);
          map.disc(withAlpha(line, 0.3), x + 0.05, y + 0.06, 0.36);
          const tower = single ? color : ring([red, tone(212, 0.42, 0.55), tone(170, 0.45)], n);
          for (let i = 0; i < 12; i++) {
            const [a0, a1] = [(i / 12) * TAU, ((i + 1) / 12) * TAU];
            map.poly(i % 2 ? light(look, tower, 0.6) : tower, [[x, y], polar(0.34, a0, x, y), polar(0.35, (a0 + a1) / 2, x, y), polar(0.34, a1, x, y)]);
          }
          map.ball(town.sun, x, y, 0.06);
        } else map.at(x, y, 1, (p) => drawRoof(p, town, kind, w, h, color, second));
        if (kind < 3 || kind === 5 || kind === 7) if (story !== 5) chimney(map, town, x + w * 0.33, y - h * 0.26, own[1] < 0.4);
      }

      // ── Routes from roof to roof, with a hop over every lane
      for (const block of blocks) for (let r3 = 0; r3 < 3; r3++) {
        const row = block * 3 + r3;
        const trail = ring(trails, row + Math.floor(firstRoof * 5));
        const stops = span(reachX, cell, offX, cell);
        for (const col of stops) {
          const [use, sway] = rolls(placeAt(row, col, 2), 2);
          if (use >= catRoutes) continue;
          const [from, to] = [centre(block, r3, col), centre(block, r3, col + 1)];
          const [a, b]: [Dot, Dot] = [[from[0], from[1] + 0.27], [to[0], to[1] + 0.27]];
          for (let i = 0; i < 11; i++) {
            const t = i / 11;
            const hop = -Math.sin(t * Math.PI) * (0.16 + sway * 0.12);
            const p: Dot = [mix(a[0], b[0], t), mix(a[1], b[1], t) + hop];
            map.disc(line, p[0], p[1], 0.034);
            map.disc(trail, p[0], p[1], 0.024);
          }
        }
      }

      // ── Cats
      for (const block of blocks) for (let r3 = 0; r3 < 3; r3++) for (const col of span(reachX, cell, offX, cell)) {
        const row = block * 3 + r3;
        const [x, y] = centre(block, r3, col);
        const own = rolls(placeAt(row, col, 1), 8);
        const story = wrap(col + row * 3 + Math.floor(firstStory * 8), 8);
        const n = col * 2 + row * 5 + Math.floor(firstRoof * 21);
        const under = distinct(lane, [ring(roofs, col * 3 + row * 5 + Math.floor(firstRoof * 21)), white], 40);
        const flip = own[0] < 0.5;
        const shows = own[1] < landmarks;
        const foot = y + 0.29;
        if (story === 0 && shows) {
          // The warm one
          for (let i = 0; i < 12; i++) map.facet(town.sun, polar(0.29, (i / 12) * TAU - 0.09, x + 0.06, y + 0.12), polar(0.38, (i / 12) * TAU, x + 0.06, y + 0.12), polar(0.29, (i / 12) * TAU + 0.09, x + 0.06, y + 0.12));
          map.ball(town.sun, x + 0.06, y + 0.12, 0.28);
          cat(x + 0.02, y + 0.13, 0.3, n, 'sleep', town.sun, flip);
          cat(x + 0.12, y + 0.31, 0.3, n + 2, 'sleep', town.sun, !flip);
        } else if (story === 3) {
          // Everything belongs to the red one
          for (const [dx, dy] of [[-0.42, -0.12], [-0.22, -0.24], [0.02, -0.16], [0.24, -0.3], [0.42, 0.1], [-0.4, 0.3]]) {
            map.at(x + dx, y + dy, 1, (p) => {
              p.line(line, 0.018, [0, 0.02], [0, -0.2]);
              p.poly(red, [[0, -0.21], [0.13, -0.16], [0, -0.11]], 0.006, white);
            }, -lean);
          }
          cat(x + 0.04, foot + 0.03, 0.42, 0, 'sit', under, flip, red);
        } else if (story === 5) {
          // They sit round the tower
          for (const [i, a] of [0.12, 0.88].entries()) cat(...polar(0.42, a * Math.PI, x, y + 0.11), 0.3, n + i + 1, 'sit', town.leaf, i === 0);
          cat(x, y + 0.42, 0.3, n + 3, 'sit', town.leaf, flip);
        } else if (story === 6) {
          // A map that is read upside down
          cat(x - 0.16, foot, 0.4, n, 'sit', under, false);
          map.at(x + 0.22, foot - 0.02, 1, (p) => {
            for (let i = 0; i < 3; i++) p.poly(i % 2 ? lerpColor(white, town.sun, 0.35) : white, [[-0.16 + i * 0.11, -0.22 + (i % 2) * 0.03], [-0.05 + i * 0.11, -0.19 - (i % 2) * 0.03], [-0.05 + i * 0.11, 0.02 - (i % 2) * 0.03], [-0.16 + i * 0.11, -0.01 + (i % 2) * 0.03]]);
            p.curve(red, 0.018, [[-0.12, -0.05], [-0.03, -0.13], [0.06, -0.07], [0.12, -0.14]]);
          }, -lean);
        } else {
          const walks = own[2] < 0.55;
          cat(x + (own[3] - 0.5) * 0.3, foot, walks ? 0.38 : 0.36, n, walks ? 'walk' : 'sit', under, flip);
          if (own[4] < 0.45) cat(x + (own[3] < 0.5 ? 0.3 : -0.3), foot - 0.22, 0.27, n + 3, 'sleep', under, !flip);
        }
        // A sign with a paw on the route
        if (own[5] < catRoutes * 0.6 && story !== 5 && story !== 0) {
          const [px, py] = [x + (story === 6 ? 0.3 : -0.36), y - 0.26];
          const plate = ring(trails, row + Math.floor(firstRoof * 5));
          map.ball(plate, px, py, 0.105);
          paw(map, distinct(plate, [white, line], 90), px, py + 0.005, 0.068, -lean);
        }
      }
    }, lean);
    ctx.restore();
  },
};
