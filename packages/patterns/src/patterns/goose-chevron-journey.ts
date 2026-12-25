import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, pictureTest, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gooseSize', label: 'Goose Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'formation', label: 'Formation (chatty to strict)', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'luggage', label: 'Luggage', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (x: number, y: number, r: number, angle: number): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Motifs shrink more slowly than the control grows, so they stay readable at its
 * far end. The backing scale is folded in here, so the oversample law is `none`.
 */
const zoomOf = (granularity: number, options: PatternOptions) => (granularity > 1 ? granularity ** 0.68 : granularity) * getOversampleScale(options);

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.25);
  const single = strong.every((color) => color === ink || color === pale);
  return {
    bg,
    ink,
    pale,
    brights: single ? [0.62, 0.34, 0.8].map((by) => lerpColor(ink, pale, by)) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
  };
}
const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp01(Math.log(lightness(color) / lightness(ink)) / span);
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}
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
      ctx.lineWidth = Math.max(rim, 1.1 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), 0);
  }
  /** Many small discs of one colour */
  dots(color: string, r: number, spots: readonly Dot[]) {
    this.form(
      color,
      (ctx) => {
        for (const [x, y] of spots) {
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
        }
      },
      0,
    );
  }
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 70 ? 6 : 3);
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
      trace(Math.max(rim, 1.1 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
  }
  /** Many short lines of one colour */
  lines(color: string, width: number, list: readonly (readonly [Dot, Dot])[]) {
    this.stroke(color, width, (ctx) => {
      for (const [from, to] of list) {
        ctx.moveTo(...from);
        ctx.lineTo(...to);
      }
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

// ── One goose from above. The wings span one unit, the beak points towards +x. ─────────

interface Plumage {
  body: string;
  wing: string;
  tips: string;
  neck: string;
  cheek: string;
  beak: string;
}

/** Wing beat at a moment from 0 to 1; the outer half follows the inner one. */
const beat = (phase: number): Dot => [Math.sin(phase * TAU) * 0.55 + 0.08, Math.sin(phase * TAU) * 0.55 + 0.08 + Math.sin(phase * TAU - 0.95) * 0.55];

/** Maps span and chord of a wing to the drawing plane. `up` is the way to the viewer's sky. */
function wingPlane(side: number, phase: number, up: Dot): (span: number, chord: number) => Dot {
  const [inner, outer] = beat(phase);
  return (span, chord) => {
    const [a, b] = [Math.min(span, 0.19), Math.max(0, span - 0.19)];
    const across = 0.03 + a * Math.cos(inner) + b * Math.cos(outer);
    const lift = (a * Math.sin(inner) + b * Math.sin(outer)) * 0.5;
    return [chord - span * 0.12 + lift * up[0], side * across + lift * up[1]];
  };
}

const LEADING: readonly Dot[] = [[0, 0.1], [0.1, 0.155], [0.19, 0.175], [0.3, 0.14], [0.42, 0.06], [0.5, -0.03]];
const WING: readonly Dot[] = [...LEADING, [0.485, -0.075], [0.458, -0.035], [0.448, -0.12], [0.418, -0.065], [0.4, -0.145], [0.37, -0.09], [0.345, -0.15], [0.315, -0.11], [0.28, -0.145], [0.25, -0.115], [0.21, -0.14], [0.18, -0.115], [0.14, -0.135], [0.11, -0.112], [0.05, -0.125], [0, -0.11]];
const COVERTS: readonly Dot[] = [[0, 0.1], [0.1, 0.155], [0.19, 0.175], [0.3, 0.14], [0.38, 0.085], [0.36, 0.01], [0.32, 0.02], [0.29, -0.035], [0.25, -0.015], [0.2, -0.05], [0.16, -0.03], [0.1, -0.055], [0.05, -0.035], [0, -0.05]];
const SHOULDER_FEATHERS: readonly Dot[] = [[0, 0.1], [0.1, 0.155], [0.19, 0.175], [0.27, 0.145], [0.24, 0.08], [0.2, 0.09], [0.15, 0.05], [0.11, 0.065], [0.05, 0.03], [0, 0.035]];
const TRUNK: readonly Dot[] = [[0.2, 0.0], [0.15, 0.05], [0.02, 0.078], [-0.13, 0.055], [-0.22, 0.022], [-0.24, 0], [-0.22, -0.022], [-0.13, -0.055], [0.02, -0.078], [0.15, -0.05]];

function drawWings(pen: Pen, { wing, tips }: Plumage, phase: number, up: Dot) {
  for (const side of [up[1] > 0 ? 1 : -1, up[1] > 0 ? -1 : 1]) {
    const at = wingPlane(side, phase, up);
    const shape = (points: readonly Dot[]) => points.map(([s, c]) => at(s, c));
    // A wing that tilts away from the light is a little darker.
    const dim = clamp01((beat(phase)[1] * -side * Math.sign(up[1] || 1) + 0.6) / 1.8) * 0.22;
    pen.blob(deep(pen.look, tips, dim), shape(WING));
    if (pen.pixel > 60) pen.lines(light(pen.look, tips, 0.3), 0.006, ([[0.44, -0.02, 0.45, -0.09], [0.39, 0.0, 0.4, -0.11], [0.34, -0.02, 0.345, -0.12], [0.28, -0.05, 0.28, -0.12], [0.21, -0.065, 0.21, -0.115], [0.14, -0.065, 0.14, -0.11]] as const).map(([a, b, c, d]): [Dot, Dot] => [at(a, b), at(c, d)]));
    pen.blob(deep(pen.look, wing, dim), shape(COVERTS), 0.008);
    pen.blob(light(pen.look, deep(pen.look, wing, dim), 0.3), shape(SHOULDER_FEATHERS), 0);
  }
}

interface Traveller {
  phase: number;
  /** Sideways bend of the neck */
  bend: number;
  asleep: boolean;
  goggles?: string;
  glasses: boolean;
  scarf?: readonly [string, string];
  nightcap?: readonly [string, string];
}

function drawNeckAndHead(pen: Pen, { neck, cheek, beak }: Plumage, { bend, asleep, goggles, glasses, scarf, nightcap }: Traveller, up: Dot) {
  const { look } = pen;
  const b = bend * 0.06;
  pen.limb(neck, [[0.13, 0], [0.26, -b], [0.39, b * 0.6]], [0.052, 0.033, 0.031]);
  if (scarf) {
    const [cloth, stripe] = scarf;
    const s = up[1] > 0 ? -1 : 1;
    for (const [k, end] of ([[-0.2, 0.17], [-0.1, 0.24]] as Dot[]).entries()) {
      const path: Dot[] = [[0.23, s * 0.02], [0.12, s * (0.11 + k * 0.03)], [0.0, s * (0.08 + k * 0.05)], [end[0], s * end[1]]];
      pen.limb(cloth, path, [0.022, 0.026, 0.03, 0.036]);
      const [from, to] = [path[2], path[3]];
      for (const t of [0.3, 0.62, 0.94]) {
        const [x, y] = between(from, to, t);
        const a = Math.atan2(to[1] - from[1], to[0] - from[0]) + Math.PI / 2;
        pen.line(stripe, 0.016, polar(x, y, 0.025, a), polar(x, y, -0.025, a));
      }
    }
    pen.limb(cloth, [[0.235, -0.042 - b], [0.25, -b], [0.235, 0.042 - b]], [0.024, 0.03, 0.024]);
    pen.line(stripe, 0.012, [0.232, -b], [0.275, -b]);
  }
  pen.at(0.43, b * 0.6, 1, (head) => {
    head.blob(beak, [[0.03, -0.028], [0.085, -0.02], [0.128, -0.017], [0.14, 0], [0.128, 0.017], [0.085, 0.02], [0.03, 0.028]]);
    if (head.pixel > 70) for (const side of [-1, 1]) head.line(look.ink, 0.007, [0.082, side * 0.009], [0.095, side * 0.008]);
    head.ball(neck, 0, 0, 0.06, 0.05);
    for (const side of [-1, 1]) head.disc(cheek, -0.014, side * 0.034, 0.027, 0.013, side * 0.35);
    for (const side of [-1, 1]) {
      if (asleep) head.arc(contrastingColor(neck, [look.ink, look.pale], 2.2), 0.009, 0.024, side * 0.026, 0.012, side > 0 ? -0.4 : Math.PI - 0.4, side > 0 ? Math.PI - 0.6 : TAU - 0.6);
      else {
        head.disc(look.pale, 0.022, side * 0.03, 0.0155);
        head.disc(look.ink, 0.026, side * 0.031, 0.0095);
      }
    }
    if (goggles) {
      head.line(look.ink, 0.02, [-0.01, -0.052], [-0.01, 0.052]);
      for (const side of [-1, 1]) {
        head.ball(goggles, 0.026, side * 0.028, 0.026, 0.023);
        head.disc(light(look, goggles, 0.7), 0.032, side * 0.026, 0.012, 0.009);
      }
    }
    if (glasses) {
      for (const side of [-1, 1]) head.arc(look.ink, 0.008, 0.028, side * 0.03, 0.023, 0, TAU);
      head.line(look.ink, 0.008, [0.034, -0.008], [0.034, 0.008]);
    }
    if (nightcap) {
      const [cloth, stripe] = nightcap;
      head.blob(cloth, [[0.012, -0.05], [0.005, 0], [0.012, 0.05], [-0.06, 0.06], [-0.13, 0.11], [-0.09, 0.03], [-0.06, -0.03]]);
      head.line(stripe, 0.018, [0.005, -0.046], [0.0, 0], [0.005, 0.046]);
      head.ball(stripe, -0.138, 0.118, 0.023);
    }
  });
}

function drawTail(pen: Pen, { body, tips }: Plumage) {
  pen.blob(tips, [[-0.17, -0.035], [-0.3, -0.07], [-0.325, -0.035], [-0.335, 0], [-0.325, 0.035], [-0.3, 0.07], [-0.17, 0.035]]);
  pen.blob(light(pen.look, body, 0.7), [[-0.15, -0.035], [-0.255, -0.045], [-0.262, 0], [-0.255, 0.045], [-0.15, 0.035]], 0);
}

function drawTrunk(pen: Pen, { body }: Plumage) {
  pen.blob(body, TRUNK);
  if (pen.pixel > 70) {
    const mark = deep(pen.look, body, 0.25);
    for (const [x, y] of [[-0.02, -0.03], [-0.02, 0.03], [-0.08, 0], [-0.13, -0.025], [-0.13, 0.025], [0.05, 0]]) pen.arc(mark, 0.007, x, y, 0.017, 0.65 * Math.PI, 1.35 * Math.PI);
  }
}

/** Dark shape for the shadow on the ground; all parts turn the same way round, so they melt together. */
function traceShade(ctx: Ctx, place: (p: Dot) => Dot, phase: number, up: Dot, folded: boolean) {
  const parts: Dot[][] = [
    [...TRUNK].reverse().map(place),
    ([[0.1, -0.04], [0.42, -0.035], [0.5, -0.03], [0.56, 0], [0.5, 0.03], [0.42, 0.035], [0.1, 0.04]] as Dot[]).map(place),
    ([[-0.12, 0.03], [-0.31, 0.06], [-0.31, -0.06], [-0.12, -0.03]] as Dot[]).map(place).reverse(),
  ];
  if (!folded) {
    for (const side of [-1, 1]) {
      const at = wingPlane(side, phase, [up[0] * 0.3, up[1] * 0.3]);
      const points = WING.map(([s, c]) => place(at(s, c)));
      parts.push(side > 0 ? points.reverse() : points);
    }
  }
  for (const part of parts) traceSmooth(ctx, part);
}

// ── What geese take along ─────────

type Bag = 'suitcase' | 'trunk' | 'backpack' | 'gosling' | 'umbrella' | 'camera' | 'parcel';
const BAGS: readonly Bag[] = ['suitcase', 'backpack', 'trunk', 'gosling', 'suitcase', 'umbrella', 'parcel', 'camera'];

/** A bag on a strap below the bird: upright on the page, whatever way the bird flies */
function drawHanging(pen: Pen, bag: Bag, a: string, b: string, up: Dot, turn: number) {
  const { look } = pen;
  const drop: Dot = [-up[0] * 0.27 - 0.06, -up[1] * 0.27];
  const strap = deep(look, b, 0.35);
  for (const dx of [-0.05, 0.05]) pen.line(strap, 0.013, [dx - 0.05, 0], [drop[0] + dx * -up[1], drop[1] + dx * up[0]]);
  pen.at(drop[0], drop[1], 1, (box) => {
    if (bag === 'suitcase') {
      box.arc(strap, 0.018, 0, 0.0, 0.035, Math.PI, TAU);
      box.box(a, -0.11, 0.0, 0.22, 0.155, 0.02);
      for (const x of [-0.075, 0.05]) box.flat(b, x, 0.0, 0.025, 0.155);
      box.disc(look.pale, 0, 0.055, 0.024);
      box.poly(b, [[-0.045, 0.1], [-0.005, 0.085], [0.01, 0.12], [-0.03, 0.135]], 0);
    } else if (bag === 'trunk') {
      box.box(a, -0.13, 0.0, 0.26, 0.14, [0.045, 0.045, 0.012, 0.012]);
      box.line(deep(look, a, 0.5), 0.012, [-0.125, 0.05], [0.125, 0.05]);
      for (const x of [-0.12, -0.01, 0.1]) box.flat(b, x, 0.004, 0.02, 0.132);
      box.box(near(look, 48, 0.75), -0.018, 0.035, 0.036, 0.035, 0.006, 0.01);
    } else {
      box.box(a, -0.09, 0, 0.18, 0.15, 0.012);
      box.line(b, 0.018, [0, 0], [0, 0.15]);
      box.line(b, 0.018, [-0.09, 0.07], [0.09, 0.07]);
      box.curve(b, 0.014, [[0, 0], [-0.045, -0.035], [-0.05, 0.0], [0, 0], [0.05, 0.0], [0.045, -0.035], [0, 0]]);
    }
  }, -turn);
}

/** Things that ride on the back */
function drawRider(pen: Pen, bag: Bag, a: string, b: string, plumage: Plumage) {
  const { look } = pen;
  if (bag === 'backpack' || bag === 'umbrella') {
    if (bag === 'umbrella') {
      pen.limb(b, [[-0.16, -0.12], [0.05, 0.06]], [0.012, 0.026]);
      pen.curve(look.ink, 0.013, [[-0.16, -0.12], [-0.19, -0.14], [-0.2, -0.11]]);
    }
    pen.box(a, -0.13, -0.065, 0.17, 0.13, 0.035);
    pen.box(light(look, a, 0.25), -0.11, -0.035, 0.075, 0.07, 0.015, 0.009);
    pen.limb(b, [[0.045, -0.06], [0.045, 0.06]], [0.025, 0.025], 0.012);
    for (const side of [-1, 1]) pen.curve(deep(look, a, 0.4), 0.012, [[0.03, side * 0.045], [0.1, side * 0.052], [0.14, side * 0.02]]);
  } else if (bag === 'gosling') {
    const down = near(look, 48, 0.76);
    pen.ball(down, -0.05, 0, 0.07, 0.055);
    pen.ball(down, 0.035, 0, 0.042, 0.038);
    pen.facet(plumage.beak, [0.07, -0.014], [0.105, 0], [0.07, 0.014]);
    pen.dots(look.ink, 0.009, [[0.048, -0.022], [0.048, 0.022]]);
    for (const side of [-1, 1]) pen.ball(light(look, down, 0.3), -0.06, side * 0.05, 0.035, 0.016, side * 0.3, 0.008);
  } else {
    // A camera on a band round the neck
    pen.curve(look.ink, 0.012, [[0.2, -0.04], [0.12, -0.02], [0.05, 0]]);
    pen.box(deep(look, a, 0.5), -0.04, -0.045, 0.075, 0.09, 0.012);
    pen.ball(look.pale, 0.0, 0, 0.024);
    pen.disc(look.ink, 0.0, 0, 0.013);
  }
}

function drawMap(pen: Pen, a: string, b: string) {
  const { look } = pen;
  pen.at(0.66, 0.0, 1, (map) => {
    const paper = light(look, a, 0.72);
    map.poly(paper, [[-0.09, -0.2], [-0.075, -0.1], [-0.1, 0], [-0.075, 0.1], [-0.09, 0.2], [0.1, 0.19], [0.115, 0.1], [0.09, 0], [0.115, -0.1], [0.1, -0.19]]);
    map.facet(deep(look, paper, 0.12), [-0.075, -0.1], [-0.1, 0], [0.09, 0], [0.115, -0.1]);
    map.facet(deep(look, paper, 0.12), [-0.075, 0.1], [-0.09, 0.2], [0.1, 0.19], [0.115, 0.1]);
    map.blob(light(look, b, 0.35), [[-0.02, -0.15], [0.05, -0.12], [0.04, -0.05], [-0.04, -0.06]], 0);
    map.blob(light(look, b, 0.35), [[-0.03, 0.06], [0.05, 0.04], [0.06, 0.12], [-0.01, 0.15]], 0);
    for (const [x, y] of [[-0.03, -0.11], [0.0, -0.05], [-0.04, 0.01], [0.0, 0.07]]) map.line(near(look, 5, 0.45), 0.013, [x, y], [x + 0.014, y + 0.03]);
    map.lines(look.ink, 0.013, [[[0.0, 0.11], [0.03, 0.14]], [[0.03, 0.11], [0.0, 0.14]]]);
  });
}

// ── The land far below, in soft colours ─────────

interface Ground {
  grass: string;
  fields: string[];
  water: string;
  road: string;
  tree: string;
  roofs: string[];
  wall: string;
  rock: string;
  snow: string;
}

function drawHouse(pen: Pen, { wall }: Ground, roof: string, x: number, y: number, s: number, lit: string, church: boolean) {
  pen.at(x, y, s, (house) => {
    house.flat(wall, -0.5, -0.1, 1, 0.55);
    house.dots(lit, 0.085, [[-0.24, 0.17], [0.24, 0.17]]);
    house.facet(roof, [-0.64, -0.08], [-0.38, -0.56], [0.38, -0.56], [0.64, -0.08]);
    house.facet(deep(house.look, roof, 0.2), [-0.64, -0.08], [0.64, -0.08], [0.6, 0.02], [-0.6, 0.02]);
    if (church) {
      house.flat(wall, -0.72, -0.75, 0.42, 1.2);
      house.facet(roof, [-0.8, -0.72], [-0.51, -1.65], [-0.22, -0.72]);
      house.dots(lit, 0.1, [[-0.51, -0.35]]);
    }
  });
}

function drawPeak(pen: Pen, { rock, snow }: Ground, x: number, y: number, s: number, lean: number) {
  const tip: Dot = [x + lean * s * 0.2, y - s];
  const [left, right]: Dot[] = [[x - s * 0.72, y + s * 0.1], [x + s * 0.78, y + s * 0.1]];
  const foot: Dot = [x + s * (0.12 + lean * 0.1), y + s * 0.16];
  pen.facet(rock, left, tip, right, foot);
  pen.facet(deep(pen.look, rock, 0.24), tip, right, foot);
  const [a, b, c] = [between(tip, left, 0.36), between(tip, foot, 0.3), between(tip, right, 0.34)];
  pen.facet(snow, tip, a, between(a, b, 0.4), [b[0] - s * 0.05, b[1] + s * 0.09], b, between(b, c, 0.45), [c[0] - s * 0.05, c[1] + s * 0.06], c);
}

// scheme-mode: soft tints of the palette for the land, its warm and dark colours for the geese, strong ones for their luggage
export const gooseChevronJourney: PatternGenerator = {
  name: 'goose-chevron-journey',
  displayName: 'Goose Chevron Journey',
  description:
    'Migrating geese cross the sky in big V formations, high above villages, rivers, fields and mountains, with scarves, suitcases, goggles and a map reader, a sleepy goose in tow and a duck that joined by mistake.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const gooseSize = getParam(options, paramDefs, 'gooseSize');
    const formation = getParam(options, paramDefs, 'formation');
    const luggage = getParam(options, paramDefs, 'luggage');

    const look = lookOf(bg, fgColors);
    const { night, single } = look;
    const unit = Math.min(width, height) / granularity;
    const inPicture = pictureTest(options, { unit });
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Land colours sit close together, so the birds keep the strongest contrast.
    const soft = (hue: number, tone: number) => {
      const level = single && !night ? mix(tone, 1, 0.35) : tone;
      const color = single ? look.brights[0] : lerpColor(nearestHue(look.brights, hue), nearestHue(look.brights, 110), 0.25);
      return lerpColor(toned(look, color, night ? 0.27 + (level - 0.7) * 0.5 : level), night ? look.ink : look.pale, night ? 0.12 : 0.22);
    };
    const ground: Ground = {
      grass: soft(120, 0.72),
      fields: [soft(120, 0.77), soft(60, 0.8), soft(120, 0.66), soft(45, 0.84), soft(20, 0.78)],
      water: night ? near(look, 215, 0.36) : lerpColor(near(look, 215, 0.66), look.pale, 0.15),
      road: night ? lerpColor(soft(45, 0.86), look.pale, 0.12) : lerpColor(soft(45, 0.86), look.pale, 0.5),
      tree: single ? toned(look, look.brights[0], night ? 0.68 : 0.36) : soft(130, night ? 0.94 : 0.52),
      roofs: single ? [0.62, 0.72, 0.8].map((level) => toned(look, look.brights[0], night ? level : 1 - level)) : [soft(5, night ? 0.9 : 0.55), soft(25, night ? 0.96 : 0.62), soft(280, night ? 0.84 : 0.55)],
      wall: lerpColor(toned(look, single ? look.brights[0] : nearestHue(look.brights, 45), night ? 0.4 : 0.85), look.pale, night ? 0.32 : 0.75),
      rock: soft(260, night ? 0.86 : 0.6),
      snow: lerpColor(soft(210, 0.9), look.pale, night ? 0.5 : 0.8),
    };
    const lit = night ? near(look, 48, 0.85) : deep(look, ground.wall, 0.45);

    const landRand = forkRand(rand);
    const cellAt = forkPlaces(rand);
    const riverAt = forkRand(rand);
    const cloudRand = forkRand(rand);
    const flightRand = forkRand(rand);
    const [landTurn, headingRoll, sideRoll] = rolls(landRand, 3);

    ctx.fillStyle = ground.road;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.004);

    // ── Fields, woods, villages and hills on a bent grid
    const cell = 0.36;
    const tilt = (landTurn - 0.5) * 0.7;
    const [cosT, sinT] = [Math.cos(tilt), Math.sin(tilt)];
    const reach = Math.ceil(Math.hypot(halfX, halfY) / cell) + 2;
    const corner = (i: number, j: number): Dot => {
      const [dx, dy] = rolls(cellAt(i, j, 1), 2);
      const [x, y] = [(i + (dx - 0.5) * 0.5 + (j % 2 ? 0.24 : 0)) * cell * 1.2, (j + (dy - 0.5) * 0.5) * cell];
      return [x * cosT - y * sinT, x * sinT + y * cosT];
    };
    const tall: (() => void)[] = [];
    for (let j = -reach; j <= reach; j++) {
      for (let i = -reach; i <= reach; i++) {
        const quad = [corner(i, j), corner(i + 1, j), corner(i + 1, j + 1), corner(i, j + 1)];
        const [cx, cy]: Dot = [quad.reduce((sum, p) => sum + p[0], 0) / 4, quad.reduce((sum, p) => sum + p[1], 0) / 4];
        if (!inPicture(cx, cy, cell * 1.1)) continue;
        const own = cellAt(i, j, 2);
        const [kind, colorRoll, angle] = rolls(own, 3);
        const plot = quad.map((p, k) => between(p, quad[(k + 2) % 4], 0.03 + (k % 2) * 0.008));
        const shape = plot.flatMap((p, k): Dot[] => [between(p, plot[(k + 3) % 4], 0.12), between(p, plot[(k + 1) % 4], 0.12)]);
        const color = kind < 0.52 ? pick(ground.fields, colorRoll) : ground.grass;
        pen.blob(color, shape, 0);
        const spread = (count: number, size: number, draw: (x: number, y: number, k: number, roll: number) => void) => {
          const spots = Array.from({ length: count }, (_, k): [Dot, number] => {
            const [u, v, roll] = rolls(own, 3);
            const [s, t] = [0.16 + 0.68 * ((k % 3) / 2 + (u - 0.5) * 0.3), 0.16 + 0.68 * ((Math.floor(k / 3) + 0.5) / Math.ceil(count / 3) + (v - 0.5) * 0.25)];
            return [between(between(plot[0], plot[1], s), between(plot[3], plot[2], s), t), roll];
          });
          tall.push(() => spots.sort((a, b) => a[0][1] - b[0][1]).forEach(([[x, y], roll], k) => draw(x, y, k, roll * size)));
        };
        if (kind < 0.52) {
          // Furrows follow one edge of the field
          if (unit * cell * 0.09 > 3) pen.clip((c) => traceSmooth(c, shape), () => {
            const [a, b] = angle < 0.5 ? [plot[0], plot[1]] : [plot[1], plot[2]];
            const [d, e] = angle < 0.5 ? [plot[3], plot[2]] : [plot[0], plot[3]];
            pen.lines(deep(look, color, night ? 0.2 : 0.09), 0.011, Array.from({ length: 9 }, (_, k): [Dot, Dot] => [between(a, d, (k + 0.5) / 9), between(b, e, (k + 0.5) / 9)]));
          });
        } else if (kind < 0.68) {
          const roofs = ground.roofs;
          spread(7, 1, (x, y, k, roll) => drawHouse(pen, ground, pick(roofs, roll), x, y, 0.052, lit, k === 3));
        } else if (kind < 0.86) {
          spread(15, 1, (x, y, _, roll) => {
            const r = 0.021 + roll * 0.014;
            pen.disc(deep(look, ground.tree, 0.25), x + r * 0.3, y + r * 0.35, r);
            pen.disc(ground.tree, x, y, r);
            pen.disc(light(look, ground.tree, 0.16), x - r * 0.25, y - r * 0.3, r * 0.5);
          });
        } else {
          spread(5, 1, (x, y, _, roll) => drawPeak(pen, ground, x, y + 0.04, 0.1 + roll * 0.07, roll * 2 - 1));
        }
      }
    }

    // ── One river with a side arm, always through the middle of the plane
    const [phaseA, phaseB, slant, offset] = rolls(riverAt, 4);
    const flow = (slant - 0.5) * 0.9 + (sideRoll < 0.5 ? 1.1 : 2.0);
    const riverPoint = (s: number, lane: number): Dot => {
      const bend = Math.sin(s * 2.1 + phaseA * TAU + lane) * 0.16 + Math.sin(s * 4.7 + phaseB * TAU) * 0.05;
      const shift = lane * 2.3 + (offset - 0.5) * 0.7 + bend;
      return [Math.cos(flow) * s - Math.sin(flow) * shift, Math.sin(flow) * s + Math.cos(flow) * shift];
    };
    const far = Math.hypot(halfX, halfY) + 0.3;
    for (let lane = -Math.ceil(far / 2.3); lane <= Math.ceil(far / 2.3); lane++) {
      const line = Array.from({ length: Math.ceil(far / 0.08) * 2 + 1 }, (_, k) => riverPoint((k - Math.ceil(far / 0.08)) * 0.08, lane)).filter(([x, y]) => inPicture(x, y, 0.3));
      if (line.length < 3) continue;
      pen.curve(ground.road, 0.105, line);
      pen.curve(ground.water, 0.08, line);
      pen.curve(lerpColor(ground.water, look.pale, night ? 0.2 : 0.4), 0.008, line.map(([x, y]): Dot => [x + 0.012, y + 0.01]));
      for (let k = 6; k < line.length - 1; k += 11) {
        const a = Math.atan2(line[k + 1][1] - line[k - 1][1], line[k + 1][0] - line[k - 1][0]) + Math.PI / 2;
        pen.line(deep(look, ground.road, 0.3), 0.03, polar(...line[k], 0.062, a), polar(...line[k], -0.062, a));
        pen.line(ground.road, 0.02, polar(...line[k], 0.066, a), polar(...line[k], -0.066, a));
      }
    }
    for (const draw of tall) draw();

    // ── Flights: a large one that always crosses the middle, others around it
    const heading = (0.16 + headingRoll * 0.42) * -1;
    const base = sideRoll < 0.5 ? heading : Math.PI - heading;
    interface Goose {
      x: number;
      y: number;
      size: number;
      turn: number;
      up: Dot;
      height: number;
      who: Traveller;
      role: 'goose' | 'sleeper' | 'duck' | 'reader';
      bag?: Bag;
      plumage: Plumage;
      colors: readonly [string, string];
      rope?: Dot;
    }
    const geese: Goose[] = [];
    const orange = near(look, 30, 0.62);
    const brown = single ? look.brights[1] : lerpColor(nearestHue(look.brights, 38), nearestHue(look.brights, 14), 0.45);
    const cool = single ? look.brights[1] : lerpColor(brown, nearestHue(look.brights, 230), 0.55);
    const lift = night ? 0.14 : 0;
    const shade = (day: number, dark: number) => toned(look, cool, night ? dark : day);
    const plumages: Plumage[] = single ? [
      { body: shade(0.34, 0.84), wing: shade(0.24, 0.72), tips: shade(0.06, 0.5), neck: shade(0.04, 0.96), cheek: shade(1, 0.2), beak: shade(0.2, 0.6) },
      { body: shade(0.94, 0.96), wing: shade(0.84, 0.86), tips: shade(0.1, 0.5), neck: shade(0.97, 0.99), cheek: shade(0.7, 0.7), beak: shade(0.3, 0.55) },
      { body: shade(0.46, 0.74), wing: shade(0.34, 0.88), tips: shade(0.1, 0.6), neck: shade(0.5, 0.8), cheek: shade(0.9, 0.98), beak: shade(0.15, 0.96) },
    ] : [
      { body: toned(look, brown, 0.56 + lift), wing: toned(look, brown, 0.44 + lift), tips: toned(look, brown, 0.2 + lift), neck: toned(look, cool, 0.08), cheek: look.pale, beak: toned(look, cool, 0.22) },
      { body: lerpColor(toned(look, brown, 0.94), look.pale, 0.7), wing: lerpColor(toned(look, brown, 0.88), look.pale, 0.55), tips: toned(look, cool, 0.14), neck: lerpColor(toned(look, brown, 0.96), look.pale, 0.8), cheek: light(look, orange, 0.5), beak: orange },
      { body: toned(look, cool, 0.7 + lift), wing: toned(look, cool, 0.52 + lift), tips: toned(look, cool, 0.24 + lift), neck: toned(look, cool, 0.76), cheek: light(look, orange, 0.35), beak: orange },
    ];
    const drake: Plumage = { body: lerpColor(toned(look, cool, 0.86), look.pale, 0.3), wing: toned(look, cool, 0.62), tips: near(look, 220, 0.34), neck: near(look, 150, 0.3), cheek: near(look, 150, 0.45), beak: near(look, 50, 0.72) };
    const cloths = withoutColor(look.brights, nearestHue(look.brights, 110));
    const [heroX, heroY] = rolls(flightRand, 2);
    const hero = { x: width / 2 + (heroX - 0.5) * 0.24 * unit, y: height / 2 + (heroY - 0.5) * 0.12 * unit, r: 0.62 * gooseSize * unit };
    const tossed = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.0,
      accept: (x, y, r) => Math.hypot(x - hero.x, y - hero.y) > (hero.r + r) * 0.97,
      tiers: [{ radius: 0.56 * gooseSize, jitter: 0.1 }, { radius: 0.29 * gooseSize, jitter: 0.12 }, { radius: 0.15 * gooseSize, jitter: 0.15, fill: 0.85 }],
    });
    for (const { x: px, y: py, r: pr, tier, rand: own } of [{ ...hero, tier: 0, rand: flightRand }, ...tossed]) {
      const [x, y, r] = [(px - width / 2) / unit, (py - height / 2) / unit, pr / unit];
      if (!inPicture(x, y, r * 1.2)) continue;
      const [sizeRoll, turnRoll, kindRoll, roleRoll, armRoll] = rolls(own, 5);
      const arm = tier === 0 ? 3 : tier === 1 ? 2 + Math.floor(sizeRoll * 2) : 2 + Math.floor(sizeRoll * 3);
      const [stepX, stepY] = [0.78, 0.55];
      const size = r / (Math.hypot((arm * stepX) / 2, arm * stepY) + 0.38);
      const flightTurn = base + (turnRoll - 0.5) * 0.36;
      const middle = (arm * stepX) / 2;
      const plumage = plumages[Math.floor(kindRoll * 3) % 3];
      const count = arm * 2 + 1;
      // The last bird of one arm sleeps, the last of the other one is a duck.
      const sleepy = armRoll < 0.5 ? count - 1 : count - 2;
      const duck = sleepy === count - 1 ? count - 2 : count - 1;
      const height0 = tier === 0 ? 1 : tier === 1 ? 0.6 : 0.3;
      const spots: Dot[] = [];
      for (let k = 0; k < count; k++) {
        const [dx, dy, dt, phase, bend, bagRoll, bagKind, one, two, scarfRoll] = rolls(own, 10);
        const rank = Math.ceil(k / 2);
        const side = k % 2 ? -1 : 1;
        const loose = (1 - formation) * 0.42 + 0.05;
        const spot: Dot = [middle - rank * stepX + (dx - 0.5) * loose, side * rank * stepY + (dy - 0.5) * loose];
        spots.push(spot);
        const turn = flightTurn + (dt - 0.5) * (0.16 + (1 - formation) * 0.5);
        const [cos, sin] = [Math.cos(flightTurn), Math.sin(flightTurn)];
        const at = ([sx, sy]: Dot): Dot => [x + (sx * cos - sy * sin) * size, y + (sx * sin + sy * cos) * size];
        const role = tier === 0 && k === sleepy ? 'sleeper' : tier < 2 && k === duck && (tier === 0 || roleRoll < 0.4) ? 'duck' : tier === 0 && k === 1 ? 'reader' : 'goose';
        const a = pick(cloths, one);
        const b = distinct(a, [pick(withoutColor(cloths, a), two), ...cloths, look.pale, look.ink]);
        const [gx, gy] = at(spot);
        geese.push({
          x: gx,
          y: gy,
          size: size * (role === 'duck' ? 0.72 : 1),
          turn,
          up: [-Math.sin(turn), -Math.cos(turn)],
          height: height0,
          role,
          plumage: role === 'duck' ? drake : plumage,
          bag: role === 'goose' && k > 0 && bagRoll < luggage && tier < 2 ? BAGS[Math.floor(bagKind * BAGS.length)] : undefined,
          colors: [a, b],
          rope: role === 'sleeper' ? at([spots[k - 2][0] - 0.3, spots[k - 2][1]]) : undefined,
          who: {
            phase,
            bend: bend * 2 - 1,
            asleep: role === 'sleeper',
            goggles: k === 0 ? a : undefined,
            glasses: role === 'reader',
            scarf: role !== 'sleeper' && (k === 0 || (scarfRoll < luggage * 0.75 && tier < 2)) ? [b, contrastingColor(b, [a, look.pale, look.ink], 1.5)] : undefined,
            nightcap: role === 'sleeper' ? [a, contrastingColor(a, [look.pale, b], 1.6)] : undefined,
          },
        });
      }
    }

    // Shadows on the ground: the higher the flight, the further away and the fainter
    for (const level of [0.3, 0.6, 1]) {
      ctx.fillStyle = withAlpha(deep(look, ground.grass, 0.85), night ? 0.5 - level * 0.12 : 0.3 - level * 0.1);
      ctx.beginPath();
      for (const { x, y, size, turn, up, height: high, who, role } of geese) {
        if (high !== level) continue;
        const [sx, sy] = [x + 0.05 + high * 0.09, y + 0.05 + high * 0.2];
        if (!inPicture(sx, sy, size * 0.7)) continue;
        const [cos, sin] = [Math.cos(turn) * size * 0.88, Math.sin(turn) * size * 0.88];
        traceShade(ctx, ([px, py]) => [sx + px * cos - py * sin, sy + px * sin + py * cos], who.phase, up, role === 'sleeper');
      }
      ctx.fill();
    }

    // ── Clouds between the land and the higher flights
    const cloudAt = tossLayout(cloudRand, { width, height, granularity, gap: 0.1, tiers: [{ radius: 0.16, jitter: 0.4, fill: 0.5 }] });
    for (const { x: px, y: py, r: pr, rand: own } of cloudAt) {
      const [x, y, r] = [(px - width / 2) / unit, (py - height / 2) / unit, pr / unit];
      ctx.fillStyle = withAlpha(lerpColor(ground.snow, look.pale, 0.5), night ? 0.2 : 0.62);
      ctx.beginPath();
      for (let k = 0; k < 5; k++) {
        const [dx, dy, dr] = rolls(own, 3);
        const [w, h] = [r * (0.5 + dr * 0.55), r * (0.13 + dr * 0.1)];
        const [cx, cy] = [x + (dx - 0.5) * r * 1.5, y + (k - 2) * r * 0.17 + (dy - 0.5) * r * 0.08];
        ctx.roundRect(cx - w, cy - h, w * 2, h * 2, h);
      }
      ctx.fill();
    }

    // ── The birds, low flights first
    geese.sort((a, b) => a.height - b.height);
    for (const { x, y, size, turn, up, role, bag, plumage, colors, who, rope } of geese) {
      if (!inPicture(x, y, size * 1.2)) continue;
      const [a, b] = colors;
      if (rope) {
        const front: Dot = [x + Math.cos(turn) * size * 0.42, y + Math.sin(turn) * size * 0.42];
        const sag = between(rope, front, 0.5);
        pen.curve(deep(look, near(look, 40, 0.5), 0.35), size * 0.018, [rope, [sag[0], sag[1] + size * 0.07], front]);
      }
      pen.at(x, y, size, (goose) => {
        if (role === 'sleeper') {
          // Asleep on a quilt that the bird in front pulls along
          goose.box(a, -0.36, -0.17, 0.78, 0.34, 0.06);
          const patch = light(look, a, 0.4);
          for (let i = 0; i < 6; i++) for (let j = 0; j < 3; j++) if ((i + j) % 2) goose.flat(patch, -0.33 + i * 0.122, -0.145 + j * 0.1, 0.112, 0.09, 0.012);
          for (let i = 0; i < 7; i++) goose.line(b, 0.012, [-0.36, -0.14 + i * 0.047], [-0.42, -0.145 + i * 0.049 + (i % 2) * 0.01]);
          goose.ball(look.pale, 0.36, 0.01, 0.1, 0.13);
          drawTail(goose, plumage);
          drawTrunk(goose, plumage);
          for (const side of [-1, 1]) {
            goose.blob(plumage.tips, [[0.1, side * 0.03], [0.05, side * 0.1], [-0.1, side * 0.105], [-0.29, side * 0.035], [-0.1, side * 0.02]]);
            goose.blob(plumage.wing, [[0.1, side * 0.03], [0.05, side * 0.095], [-0.06, side * 0.095], [-0.12, side * 0.05], [-0.04, side * 0.025]], 0.008);
          }
          drawNeckAndHead(goose, plumage, who, up);
          return;
        }
        if (bag === 'suitcase' || bag === 'trunk' || bag === 'parcel') drawHanging(goose, bag, a, b, up, turn);
        const above = beat(who.phase)[0] > 0.18;
        drawTail(goose, plumage);
        if (above) drawTrunk(goose, plumage);
        drawWings(goose, plumage, who.phase, up);
        if (!above) drawTrunk(goose, plumage);
        if (bag === 'backpack' || bag === 'gosling' || bag === 'umbrella' || bag === 'camera') drawRider(goose, bag, a, b, plumage);
        if (role === 'reader') drawMap(goose, a, b);
        drawNeckAndHead(goose, plumage, who, up);
        if (role === 'duck') {
          goose.arc(look.pale, 0.02, 0.3, 0, 0.055, -0.75, 0.75);
          for (const side of [-1, 1]) for (const [k, d] of [0.12, 0.17].entries()) goose.arc(look.pale, 0.014, 0, side * (0.36 + k * 0.05), d, side > 0 ? 0.2 * Math.PI : 1.2 * Math.PI, side > 0 ? 0.8 * Math.PI : 1.8 * Math.PI);
          for (const [dx, dy] of [[0.42, -0.13], [0.34, 0.14], [0.5, 0.12]]) goose.ball(near(look, 205, 0.72), dx, dy, 0.022, 0.014, 0.4, 0.01);
        }
      }, turn, false, 0.02);
    }
    ctx.restore();
  },
};
