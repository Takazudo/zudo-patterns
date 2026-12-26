import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'monsterSize', label: 'Monster Size', min: 0.8, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'scribble', label: 'Scribble', min: 0.35, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'mood', label: 'Mood', min: 0, max: 1, step: 0.05, defaultValue: 0.45 },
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

interface Kit {
  look: Look;
  paper: string;
  white: string;
  /** Eyes, mouths and other small dark things */
  dark: string;
  red: string;
  pink: string;
  gold: string;
  horn: string;
  tones: readonly string[];
  /** 0.35 to 1 */
  scribble: number;
}
/** A colour for pen lines that shows on the paper */
const penOf = ({ look }: Kit, tone: string) => (look.night ? light(look, tone, 0.45) : deep(look, tone, 0.5));

// ── Pens ─────────

/** A line whose width follows the pressure of the hand */
function ink(p: Pen, tone: string, width: number, points: readonly Dot[], phase: number, steps = 0) {
  const { ctx, pixel } = p;
  const spots = sampleLimb(points, [0], steps || (pixel > 130 ? 6 : pixel > 70 ? 4 : 3));
  const LEVELS = 4;
  const level = spots.map((_, i) => Math.min(LEVELS - 1, Math.floor((0.5 + 0.32 * Math.sin(i * 0.17 + phase * 6) + 0.18 * Math.sin(i * 0.43 + phase * 17)) * LEVELS)));
  ctx.strokeStyle = tone;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let l = 0; l < LEVELS; l++) {
    ctx.lineWidth = Math.max(0.6 / pixel, width * (0.5 + l * 0.32));
    ctx.beginPath();
    let on = false;
    for (let i = 1; i < spots.length; i++) {
      if (level[i] !== l) {
        on = false;
        continue;
      }
      if (!on) ctx.moveTo(spots[i - 1][0], spots[i - 1][1]);
      ctx.lineTo(spots[i][0], spots[i][1]);
      on = true;
    }
    ctx.stroke();
  }
}
/** Legs and arms: the pen goes there and back */
const twice = (p: Pen, tone: string, points: readonly Dot[], phase: number, width = 0.022) => {
  ink(p, tone, width, points, phase);
  ink(p, tone, width * 0.7, points.map(([x, y], i): Dot => [x + 0.016 * Math.sin(phase * 9 + i * 2.1), y + 0.012 * Math.cos(phase * 7 + i * 1.7)]).reverse(), phase + 0.4);
};

// ── Bodies ─────────

/** Half width of a body from its top (0) to its feet (1) */
const SHAPES = {
  ball: (v: number) => Math.sqrt(Math.max(0, 1 - (2 * v - 1) ** 2)),
  pear: (v: number) => Math.sin(Math.PI * Math.min(1, Math.max(0, v)) ** 1.5) ** 0.72 * (0.62 + 0.38 * v),
  cone: (v: number) => (1 - v * 0.78) * Math.min(1, (v * 9) ** 0.5) * Math.min(1, ((1 - v) * 12) ** 0.5),
  block: (v: number) => Math.min(1, (v * 7) ** 0.4, ((1 - v) * 7) ** 0.4),
  bell: (v: number) => (0.5 + 0.5 * v ** 1.6) * Math.min(1, (v * 5) ** 0.5) * Math.min(1, ((1 - v) * 14) ** 0.5),
} as const;
type Way = 'knot' | 'wool' | 'hatch' | 'coil' | 'column' | 'rays' | 'curls';
interface Body {
  x: number;
  y: number;
  w: number;
  h: number;
  shape: keyof typeof SHAPES;
  way: Way;
  tone: string;
}
/** A point of the body: u from −1 (left) to 1 (right), v from 0 (top) to 1 */
const spot = ({ x, y, w, h, shape }: Body, u: number, v: number): Dot => [x + (u * w * SHAPES[shape](v)) / 2, y + (v - 0.5) * h];
/** Around the outline, `a` in radians from the top */
const around = (body: Body, a: number, r = 1): Dot => between([body.x, body.y], spot(body, Math.sign(Math.sin(a)), (1 - Math.cos(a)) / 2), r);

function drawBody(p: Pen, kit: Kit, body: Body, rand: Rand) {
  const { look, scribble, paper } = kit;
  const { tone, way, x, y, w, h } = body;
  const line = penOf(kit, tone);
  // Fewer strokes when nobody can see them
  const fine = p.pixel > 130 ? 1 : p.pixel > 70 ? 0.72 : 0.5;
  const much = (0.35 + scribble * 0.85) * fine;
  // A soft wash holds the colour together
  p.ctx.fillStyle = lerpColor(paper, tone, look.night ? 0.42 : 0.46);
  p.ctx.beginPath();
  for (let k = 0; k <= 36; k++) p.ctx.lineTo(...around(body, (k / 36) * TAU, 0.96));
  p.ctx.fill();

  const strokes = (count: number, reach: number): Dot[] => {
    const list: Dot[] = [];
    if (way === 'hatch' || way === 'coil') {
      const rows = Math.round(count * 0.8);
      for (let k = 0; k < rows; k++) {
        const v = (k + 0.5 + (rand() - 0.5) * 0.7) / rows;
        const u = (0.86 + rand() * 0.22 * reach) * (k % 2 ? 1 : -1);
        list.push(spot(body, u, v));
        if (way === 'coil') list.push([x + (rand() - 0.5) * 0.05, y + (Math.min(0.99, v + 0.45 / rows) - 0.5) * h + (k % 2 ? -1 : 1) * w * 0.07 * SHAPES[body.shape](v)]);
      }
    } else if (way === 'column') {
      const rows = Math.round(count * 0.8);
      for (let k = 0; k < rows; k++) {
        const u = -0.94 + (1.88 * (k + rand() * 0.6)) / rows;
        list.push([x + (u * w) / 2, y + (k % 2 ? 0.5 : -0.5) * h * (0.82 + rand() * 0.26 * reach)]);
      }
    } else if (way === 'rays') {
      for (let k = 0; k < count; k++) {
        const a = k * 2.4 + rand() * 0.5;
        list.push(around(body, a, (k % 2 ? 0.96 + rand() * 0.34 * reach : 0.1 + rand() * 0.3)));
      }
    } else if (way === 'wool') {
      let a = rand() * TAU;
      for (let k = 0; k < count * 1.7; k++) {
        a += 0.85 + rand() * 0.4;
        list.push(around(body, a, (0.38 + 0.6 * Math.abs(Math.sin(k * 0.19 + rand() * 0.5))) * (0.94 + reach * 0.08)));
      }
    } else if (way === 'curls') {
      // Small loops everywhere, like the fleece of a sheep
      for (let k = 0; k < count * 0.5; k++) {
        const [cx, cy] = around(body, k * 2.399, Math.sqrt((k + 0.5) / (count * 0.5)) * 0.92);
        for (let j = 0; j < 4; j++) list.push(polar(w * 0.095, j * 1.75 + k, cx, cy));
      }
    } else {
      let a = rand() * TAU;
      for (let k = 0; k < count; k++) {
        a += 1.9 + rand() * 1.5;
        list.push(around(body, a, 0.2 + 0.78 * rand() ** 0.55 * (0.96 + reach * 0.12)));
      }
    }
    return list;
  };
  const big = Math.sqrt(w * h) / 0.6;
  const count = Math.max(8, Math.round(44 * much * (0.45 + big * 0.55)));
  ink(p, light(look, tone, look.night ? 0 : 0.3), 0.028 / Math.sqrt(fine), strokes(count, 0.6), rand());
  ink(p, tone, 0.022 / Math.sqrt(fine), strokes(Math.round(count * 1.25), 1), rand());
  ink(p, line, 0.0085 / fine, strokes(Math.round(count * 0.9), 1.5), rand());
  // Darkest in the middle
  if (way !== 'column' && way !== 'hatch') {
    let a = rand() * TAU;
    ink(p, line, 0.013 / fine, Array.from({ length: Math.round(count * 0.62) }, () => around(body, (a += 2.1 + rand()), 0.6 * rand() ** 0.9)), rand());
  } else ink(p, line, 0.013 / fine, Array.from({ length: Math.round(count * 0.36) }, (_, k) => spot(body, (k % 2 ? 0.4 : -0.4) + (rand() - 0.5) * 0.4, 0.24 + (k / (count * 0.36)) * 0.5)), rand());
  // Round the outline, almost twice, and off
  const [from, wild] = [rand() * TAU, 0.02 + scribble * 0.034];
  const turns = way === 'rays' ? 0 : 2.3;
  const rim: Dot[] = Array.from({ length: Math.round(17 * turns) }, (_, k) => around(body, from + (k / 16) * TAU, 1 + (rand() - 0.4) * wild * 2));
  if (rim.length > 0) {
    const [ex, ey] = rim[rim.length - 1];
    const out = Math.atan2(ey - y, ex - x);
    rim.push(polar(0.07 + scribble * 0.05, out + 0.7, ex, ey), polar(0.09 + scribble * 0.07, out + 0.1, ex, ey));
    ink(p, line, 0.0165, rim, rand());
  }
}

// ── Faces, feet, horns, hats: flat and clean ─────────

type Eye = readonly [number, number, number];
/** `mood` runs from sweet (0) to wild (1) */
function eyes(p: Pen, kit: Kit, list: readonly Eye[], mood: number, gaze = 0.35) {
  const { white, dark } = kit;
  for (const [k, [x, y, r]] of list.entries()) {
    if (mood < 0.18) {
      p.ball(white, x, y, r, r * 0.96, 0, 0.018);
      p.arc(dark, r * 0.3, x, y + r * 0.18, r * 0.5, Math.PI * 1.12, Math.PI * 1.88);
      continue;
    }
    p.ball(white, x, y, r, r * (mood > 0.75 ? 0.86 : 1), 0, 0.018);
    const s = mood > 0.7 ? 0.36 : 0.54;
    p.disc(dark, x + r * gaze, y + r * (mood > 0.6 ? 0.14 : 0), r * s);
    p.disc(white, x + r * (gaze + 0.18), y - r * 0.2, r * s * 0.32);
    if (mood > 0.55) {
      const side = list.length === 1 ? 0 : k < list.length / 2 ? 1 : -1;
      if (side || mood > 0.7) p.line(dark, 0.03, [x - r * 1.15, y - r * (side < 0 ? 0.62 : 1.24)], [x + r * 1.15, y - r * (side > 0 ? 0.62 : 1.24)]);
    } else if (k === 0 && r > 0.07) for (const a of [-2.4, -1.9, -1.4]) p.line(dark, 0.013, polar(r * 1.02, a, x, y), polar(r * 1.4, a, x, y));
  }
}
function mouth(p: Pen, kit: Kit, x: number, y: number, w: number, mood: number, kind = 0) {
  const { white, dark, red } = kit;
  if (mood < 0.3) {
    p.stroke(dark, 0.024, (c) => c.arc(x, y - w * 0.3, w * 0.5, 0.35, Math.PI - 0.35));
    if (wrap(kind, 2)) p.poly(white, [[x + w * 0.1, y + w * 0.19], [x + w * 0.26, y + w * 0.13], [x + w * 0.21, y + w * 0.34]], 0.012);
    return;
  }
  const deepness = w * (0.42 + mood * 0.4);
  const outline = (c: Ctx) => {
    c.moveTo(x - w * 0.6, y - w * 0.1);
    c.quadraticCurveTo(x, y + (mood > 0.7 ? -0.28 : 0.1) * w, x + w * 0.6, y - w * 0.1);
    c.quadraticCurveTo(x + w * 0.52, y + deepness, x, y + deepness);
    c.quadraticCurveTo(x - w * 0.52, y + deepness, x - w * 0.6, y - w * 0.1);
    c.closePath();
  };
  p.form(dark, outline, 0.018);
  p.clip(outline, () => {
    p.disc(red, x + w * 0.06, y + deepness * 1.05, w * 0.36, deepness * 0.5);
    const teeth = wrap(kind, 3);
    const n = [5, 2, 4][teeth];
    for (let k = 0; k < n; k++) {
      const tx = x - w * 0.5 + ((k + 0.5) / n) * w;
      const tw = n === 2 ? w * 0.09 : w / n / 2.1;
      const top = y - w * 0.16;
      if (teeth === 2) p.flat(white, tx - tw * 0.9, top, tw * 1.8, w * 0.32);
      else p.facet(white, [tx - tw, top], [tx + tw, top], [tx, y + w * (0.16 + mood * 0.16)]);
    }
  });
}
const FEET: readonly ((p: Pen, kit: Kit, tone: string) => void)[] = [
  (p, kit, tone) => { // Boot
    p.form(tone, (c) => {
      c.moveTo(-0.07, -0.13);
      c.lineTo(0.05, -0.13);
      c.lineTo(0.055, -0.06);
      c.quadraticCurveTo(0.17, -0.065, 0.17, 0);
      c.lineTo(-0.07, 0);
      c.closePath();
    });
    p.flat(kit.white, -0.07, -0.13, 0.12, 0.03);
  },
  (p, kit, tone) => { // Paw with claws
    p.form(tone, (c) => {
      c.moveTo(-0.09, 0);
      c.bezierCurveTo(-0.1, -0.12, 0.12, -0.12, 0.17, 0);
      c.closePath();
    });
    for (const x of [0.02, 0.085, 0.145]) p.poly(kit.white, [[x - 0.022, -0.012], [x + 0.022, -0.012], [x + 0.02, 0.026]], 0.009);
  },
  (p, kit, tone) => { // Shoe with a bow
    p.form(tone, (c) => {
      c.moveTo(-0.08, 0);
      c.quadraticCurveTo(-0.09, -0.08, -0.02, -0.08);
      c.quadraticCurveTo(0.16, -0.08, 0.16, 0);
      c.closePath();
    });
    p.flat(kit.white, -0.08, -0.018, 0.24, 0.018);
    for (const s of [-1, 1]) p.disc(kit.white, 0.03 + s * 0.022, -0.075, 0.022, 0.014, s * 0.5);
  },
];
function legs(p: Pen, kit: Kit, body: Body, list: readonly number[], long: number, tone: string, kind: number, phase: number, stride = 0.05) {
  const line = penOf(kit, body.tone);
  const ground = body.y + body.h / 2 + long;
  list.forEach((u, k) => {
    const top: Dot = [body.x + (u * body.w) / 2, spot(body, 0, 0.9)[1]];
    const lift = (k + Math.round(phase * 10)) % 2 ? 0.045 : 0;
    const x = top[0] + (k % 2 ? stride : -stride);
    twice(p, line, [top, [mix(top[0], x, 0.4) + 0.025, mix(top[1], ground, 0.55)], [x, ground - 0.08 - lift]], phase + k * 0.3, 0.026);
    p.at(x, ground - lift, 1, (q) => FEET[wrap(kind, FEET.length)](q, kit, tone), lift ? -0.22 : 0);
  });
}
/** An arm with a mitten. `hold` is drawn at the hand */
function arm(p: Pen, kit: Kit, from: Dot, to: Dot, tone: string, hand: string, phase: number, hold?: (q: Pen) => void, bend = 0.06) {
  const mid: Dot = [mix(from[0], to[0], 0.5) + bend * 0.6, mix(from[1], to[1], 0.5) + bend];
  twice(p, penOf(kit, tone), [from, mid, to], phase, 0.024);
  if (hold) p.at(to[0], to[1], 1, hold);
  p.ball(hand, ...to, 0.048, 0.044);
  p.ball(hand, to[0] - 0.03, to[1] - 0.035, 0.018, 0.024, 0.5);
}
function horns(p: Pen, kit: Kit, body: Body, kind: number, size = 1) {
  const { horn, look } = kit;
  for (const s of [-1, 1]) {
    const [x, y] = around(body, s * (body.shape === 'pear' ? 1.05 : 0.62), 0.96);
    p.at(x, y, size, (q) => {
      if (kind === 0) { // Bull
        q.form(horn, (c) => {
          c.moveTo(-0.06, 0.03);
          c.quadraticCurveTo(0.02, -0.06, 0.1, -0.2);
          c.quadraticCurveTo(0.15, -0.04, 0.05, 0.06);
          c.closePath();
        });
        for (const t of [0.0, -0.06]) q.line(deep(look, horn, 0.35), 0.014, [0.0 + -t * 0.6, t + 0.01], [0.08 - t * 0.4, t + 0.03]);
      } else if (kind === 1) { // Little cones
        q.poly(horn, [[-0.06, 0.03], [0.05, 0.05], [0.05, -0.13]]);
        q.line(deep(look, horn, 0.35), 0.014, [-0.02, -0.01], [0.045, 0.0]);
      } else if (kind === 2) { // Feelers
        q.curve(penOf(kit, body.tone), 0.022, [[0, 0.03], [0.02, -0.1], [0.09, -0.17]]);
        q.ball(kit.gold, 0.1, -0.19, 0.036);
      } else { // Ears
        q.ball(body.tone, 0.03, -0.03, 0.08, 0.1, 0.5);
        q.disc(kit.pink, 0.036, -0.025, 0.045, 0.06, 0.5);
      }
    }, 0, s < 0);
  }
}
type Hat = 'bowler' | 'top' | 'cone' | 'crown' | 'shako' | 'propeller';
/** Stands on (x, y), about 0.3 wide */
function hat(p: Pen, kit: Kit, kind: Hat, x: number, y: number, size: number, tone: string, turn = 0) {
  const { gold, white, red, look } = kit;
  p.at(x, y, size, (q) => {
    if (kind === 'bowler') {
      q.form(tone, (c) => {
        c.moveTo(-0.12, 0);
        c.bezierCurveTo(-0.13, -0.19, 0.13, -0.19, 0.12, 0);
        c.closePath();
      });
      q.flat(deep(look, tone, 0.4), -0.12, -0.045, 0.24, 0.035);
      q.limb(tone, [[-0.18, -0.01], [0, 0.005], [0.18, -0.01]], [0.018, 0.02, 0.018]);
    } else if (kind === 'top') {
      q.poly(tone, [[-0.12, -0.26], [0.13, -0.26], [0.1, 0], [-0.1, 0]]);
      q.flat(red, -0.105, -0.075, 0.21, 0.045);
      q.limb(tone, [[-0.17, 0], [0.17, 0]], [0.018, 0.018]);
    } else if (kind === 'cone') {
      q.poly(tone, [[-0.11, 0.01], [0.11, 0.01], [0.01, -0.29]]);
      for (const [dx, dy] of [[-0.04, -0.05], [0.045, -0.07], [0.0, -0.14]]) q.disc(white, dx, dy, 0.02);
      q.ball(gold, 0.01, -0.3, 0.036);
    } else if (kind === 'crown') {
      q.poly(gold, [[-0.13, 0.01], [-0.15, -0.15], [-0.07, -0.08], [0, -0.18], [0.07, -0.08], [0.15, -0.15], [0.13, 0.01]]);
      for (const dx of [-0.07, 0, 0.07]) q.disc(red, dx, -0.03, 0.018);
    } else if (kind === 'shako') {
      q.box(tone, -0.1, -0.21, 0.2, 0.21, 0.02);
      q.flat(gold, -0.1, -0.05, 0.2, 0.03);
      q.limb(red, [[0, -0.21], [-0.02, -0.33], [-0.09, -0.4]], [0.022, 0.036, 0.016]);
      q.ball(gold, 0.0, -0.13, 0.034);
      q.limb(tone, [[0.06, 0], [0.17, 0.02]], [0.02, 0.014]);
    } else {
      q.form(tone, (c) => {
        c.moveTo(-0.13, 0.01);
        c.bezierCurveTo(-0.13, -0.15, 0.13, -0.15, 0.13, 0.01);
        c.closePath();
      });
      q.facet(white, [-0.04, 0.005], [0.04, 0.005], [0.0, -0.11]);
      q.line(kit.dark, 0.016, [0, -0.11], [0, -0.18]);
      for (const s of [-1, 1]) q.ball(red, s * 0.06, -0.185, 0.06, 0.02, s * 0.2);
    }
  }, turn, false, 0.02);
}

// ── The parade, from its tail to its head ─────────
// Everybody stands on y = 0 with the middle of the place at x = 0, walks to the right and is about one unit tall.

interface Guest {
  p: Pen;
  kit: Kit;
  rand: Rand;
  /** Colours of this place: body, clothes, shoes */
  a: string;
  b: string;
  c: string;
  mood: number;
  n: number;
}
const bodyAt = (x: number, lift: number, w: number, h: number, shape: Body['shape'], way: Way, tone: string): Body => ({ x, y: -lift - h / 2, w, h, shape, way, tone });

const PARADE: readonly { wide: number; draw: (guest: Guest) => void }[] = [
  { wide: 1.02, draw: ({ p, kit, rand, a, b, mood, n }) => { // Hides behind its own scribble
    const body = bodyAt(0, 0.16, 0.66, 0.66, 'bell', 'knot', a);
    legs(p, kit, body, [-0.5, 0.5], 0.16, b, n, 0.3, 0.02);
    drawBody(p, kit, body, rand);
    horns(p, kit, body, 3);
    eyes(p, kit, [[-0.1, -0.62, 0.085], [0.12, -0.62, 0.085]], Math.min(0.5, 0.2 + mood * 0.4), -0.1);
    for (const x of [-0.22, 0.24]) p.disc(kit.pink, x, -0.52, 0.045, 0.03);
    // The curtain
    const curtain = bodyAt(0.02, 0.05, 0.86, 0.45, 'block', 'hatch', a);
    drawBody(p, kit, curtain, rand);
    for (const x of [-0.24, 0.27]) for (const k of [-1, 0, 1]) p.ball(b, x + k * 0.036, -0.49, 0.022, 0.034);
  } },
  { wide: 1.12, draw: ({ p, kit, rand, a, b, c, mood, n }) => { // Rides on one wheel
    const line = penOf(kit, b);
    p.disc(lerpColor(kit.paper, b, 0.35), 0, -0.19, 0.18);
    ink(p, b, 0.026, Array.from({ length: 26 }, (_, k) => polar(0.17 + (rand() - 0.5) * 0.024, k * 0.9, 0, -0.19)), 0.2);
    ink(p, line, 0.014, Array.from({ length: 20 }, (_, k) => polar(k % 2 ? 0.17 : 0.02, k * 1.1, 0, -0.19)), 0.7);
    p.ball(kit.gold, 0, -0.19, 0.036);
    const body = bodyAt(0, 0.42, 0.6, 0.5, 'ball', 'wool', a);
    p.line(line, 0.03, [0, -0.2], [0, -0.44]);
    for (const [s, dx, dy] of [[-1, -0.09, -0.12], [1, 0.1, -0.25]]) {
      twice(p, penOf(kit, a), [[s * 0.14, -0.48], [s * 0.2 + 0.05, -0.32], [dx, dy - 0.05]], s, 0.026);
      p.at(dx - 0.02, dy, 0.9, (q) => FEET[wrap(n, 3)](q, kit, c));
    }
    arm(p, kit, [-0.25, -0.68], [-0.46, -0.8], a, b, 0.4);
    drawBody(p, kit, body, rand);
    arm(p, kit, [0.25, -0.68], [0.45, -0.84], a, b, 0.8);
    hat(p, kit, 'propeller', 0.02, -0.89, 1.1, b, 0.1);
    eyes(p, kit, [[-0.02, -0.74, 0.08], [0.15, -0.74, 0.08]], mood);
    mouth(p, kit, 0.08, -0.59, 0.2, mood, n);
  } },
  { wide: 1.56, draw: ({ p, kit, rand, a, b, c, mood, n }) => { // Mother and her fluff
    const body = bodyAt(0.28, 0.2, 0.78, 0.6, 'ball', 'curls', a);
    legs(p, kit, body, [-0.55, -0.15, 0.25, 0.6], 0.2, c, n, 0.1);
    drawBody(p, kit, body, rand);
    horns(p, kit, body, 0);
    eyes(p, kit, [[0.36, -0.6, 0.1]], mood);
    mouth(p, kit, 0.38, -0.4, 0.18, mood * 0.7, n);
    for (const s of [-1, 1]) p.poly(b, [[0.28, -0.8], [0.28 + s * 0.12, -0.88], [0.28 + s * 0.12, -0.74]]);
    p.ball(b, 0.28, -0.81, 0.03);
    for (const [k, [x, s]] of ([[-0.28, 0.26], [-0.53, 0.22], [-0.73, 0.17]] as const).entries()) {
      const child = bodyAt(x, 0.075, s, s * 0.95, 'ball', 'wool', [b, a, c][k]);
      legs(p, kit, child, [-0.4, 0.45], 0.075, kit.dark, 2, k * 0.3, 0.012);
      drawBody(p, kit, child, rand);
      eyes(p, kit, [[x + 0.0, -0.09 - s * 0.55, s * 0.2], [x + s * 0.36, -0.09 - s * 0.55, s * 0.18]], k === 1 ? 0.1 : 0.4);
    }
  } },
  { wide: 0.86, draw: ({ p, kit, rand, a, b, mood, n }) => { // A whirlwind with three eyes
    const body = bodyAt(0, 0.12, 0.72, 0.78, 'cone', 'coil', a);
    legs(p, kit, body, [-0.12, 0.16], 0.12, b, n + 1, 0.2, 0.05);
    drawBody(p, kit, body, rand);
    eyes(p, kit, [[-0.17, -0.74, 0.075], [0.02, -0.77, 0.09], [0.21, -0.74, 0.075]], mood);
    mouth(p, kit, 0.03, -0.57, 0.22, mood, n + 1);
    arm(p, kit, [-0.24, -0.6], [-0.36, -0.42], a, b, 0.2);
    arm(p, kit, [0.24, -0.6], [0.37, -0.74], a, b, 0.6, undefined, 0.09);
  } },
  { wide: 1.0, draw: ({ p, kit, rand, a, b, c, mood, n }) => { // The office worker
    const body = bodyAt(0, 0.17, 0.62, 0.62, 'block', 'hatch', a);
    legs(p, kit, body, [-0.8, -0.4, 0.05, 0.5, 0.85], 0.17, c, 2, 0.5, 0.03);
    arm(p, kit, [-0.3, -0.42], [-0.4, -0.24], a, b, 0.3, (q) => {
      q.box(kit.gold, -0.12, 0.02, 0.22, 0.15, 0.02);
      q.stroke(kit.dark, 0.016, (k) => k.arc(-0.01, 0.02, 0.04, Math.PI, TAU));
      q.line(kit.dark, 0.012, [-0.12, 0.08], [0.1, 0.08]);
    });
    drawBody(p, kit, body, rand);
    hat(p, kit, 'bowler', 0.02, -0.77, 1.25, c, -0.06);
    eyes(p, kit, [[-0.05, -0.62, 0.09], [0.16, -0.62, 0.09]], mood * 0.8);
    p.arc(kit.gold, 0.022, 0.16, -0.62, 0.115, 0, TAU);
    mouth(p, kit, 0.06, -0.46, 0.18, mood * 0.6, n);
    p.poly(b, [[0.02, -0.34], [0.1, -0.34], [0.12, -0.2], [0.06, -0.13], [0.0, -0.2]]);
    p.poly(b, [[0.02, -0.38], [0.1, -0.38], [0.085, -0.33], [0.035, -0.33]]);
    arm(p, kit, [0.3, -0.42], [0.43, -0.32], a, b, 0.9);
  } },
  { wide: 1.72, draw: ({ p, kit, rand, a, b, c, mood, n }) => { // A knot walks a spring
    const body = bodyAt(-0.4, 0.2, 0.66, 0.62, 'ball', 'knot', a);
    legs(p, kit, body, [-0.42, 0.42], 0.2, c, n, 0.7, 0.08);
    drawBody(p, kit, body, rand);
    horns(p, kit, body, 1, 1.2);
    eyes(p, kit, [[-0.38, -0.63, 0.09], [-0.19, -0.6, 0.075]], mood);
    mouth(p, kit, -0.28, -0.44, 0.22, mood, n);
    arm(p, kit, [-0.68, -0.52], [-0.8, -0.36], a, b, 0.5);
    // The dog
    const dogLine = penOf(kit, b);
    const [x0, x1, y0] = [0.24, 0.62, -0.27];
    for (const [k, x] of [x0 + 0.02, x0 + 0.08, x1 - 0.05, x1 + 0.01].entries()) {
      twice(p, dogLine, [[x, y0 + 0.08], [x + (k % 2 ? 0.04 : -0.04), -0.03]], k * 0.4, 0.018);
      p.ball(c, x + (k % 2 ? 0.05 : -0.03), -0.022, 0.042, 0.022);
    }
    ink(p, dogLine, 0.022, [[x0, y0 - 0.02], [x0 - 0.08, y0 - 0.12], [x0 - 0.03, y0 - 0.17], [x0 - 0.1, y0 - 0.22]], 0.4);
    const turns = 9;
    const coil = (r: number): Dot[] => Array.from({ length: turns * 6 }, (_, k) => {
      const t = k / (turns * 6 - 1);
      return [mix(x0, x1, t) + Math.cos(t * turns * TAU) * 0.045, y0 + Math.sin(t * turns * TAU) * r];
    });
    ink(p, b, 0.034, coil(0.115), 0.1);
    ink(p, dogLine, 0.014, coil(0.12), 0.6);
    const head = bodyAt(0.71, 0.33, 0.24, 0.22, 'ball', 'wool', b);
    drawBody(p, kit, head, rand);
    p.ball(b, 0.62, -0.45, 0.04, 0.09, 0.35);
    p.ball(kit.white, 0.81, -0.41, 0.075, 0.055);
    p.ball(kit.look.night ? kit.red : kit.dark, 0.865, -0.435, 0.028, 0.022);
    p.ball(kit.red, 0.8, -0.35, 0.026, 0.04, -0.2);
    eyes(p, kit, [[0.73, -0.5, 0.04]], 0.4);
    p.limb(kit.red, [[0.6, -0.36], [0.67, -0.31]], [0.022, 0.022]);
    // The lead
    arm(p, kit, [-0.12, -0.5], [0.06, -0.52], a, b, 0.2);
    p.curve(kit.red, 0.018, [[0.06, -0.52], [0.28, -0.4], [0.5, -0.44], [0.63, -0.34]]);
  } },
  { wide: 1.04, draw: ({ p, kit, rand, a, b, c, mood }) => { // Nothing but hair and one eye
    const body = bodyAt(0, 0.22, 0.62, 0.6, 'ball', 'rays', a);
    legs(p, kit, body, [-0.3, 0.35], 0.22, c, 1, 0.4, 0.07);
    arm(p, kit, [-0.28, -0.48], [-0.38, -0.78], a, b, 0.1, (q) => { // Paper flag
      q.line(kit.dark, 0.02, [0, 0.06], [0, -0.3]);
      q.poly(b, [[0, -0.3], [0.2, -0.24], [0, -0.16]]);
      q.disc(kit.white, 0.05, -0.235, 0.022);
    }, -0.04);
    drawBody(p, kit, body, rand);
    eyes(p, kit, [[0.07, -0.58, 0.14]], mood);
    mouth(p, kit, 0.08, -0.36, 0.17, mood, 2);
    arm(p, kit, [0.28, -0.46], [0.42, -0.36], a, b, 0.7);
  } },
  { wide: 0.84, draw: ({ p, kit, rand, a, c, mood }) => { // One angry line
    const line = kit.look.night ? a : deep(kit.look, a, 0.1);
    const path: Dot[] = [];
    for (let k = 0; k < 13; k++) path.push([(k % 2 ? 1 : -1) * (0.26 - Math.abs(k - 5) * 0.018) + (rand() - 0.5) * 0.06, -0.9 + k * 0.06]);
    p.line(lerpColor(kit.paper, a, 0.26), 0.09, ...path);
    // The hand went over it again and again
    for (let k = 0; k < 5; k++) {
      const again = path.map(([x, y]): Dot => [x * (0.94 + rand() * 0.16) + (rand() - 0.5) * 0.03, y + (rand() - 0.5) * 0.034]);
      ink(p, k > 2 ? penOf(kit, a) : line, k > 2 ? 0.016 : 0.036, again.flatMap((dot, i) => (i ? [between(again[i - 1], dot, 0.12), between(again[i - 1], dot, 0.88), dot] : [dot])), rand());
    }
    const end = path[path.length - 1];
    for (const s of [-1, 1]) {
      twice(p, penOf(kit, a), [end, [end[0] * 0.4 + s * 0.09, -0.12], [s * 0.12, -0.05]], s * 0.4 + 1, 0.026);
      p.at(s * 0.12, 0, 0.9, (q) => FEET[0](q, kit, c), s > 0 ? -0.16 : 0);
    }
    eyes(p, kit, [[-0.07, -0.72, 0.09], [0.13, -0.72, 0.09]], 0.72 + mood * 0.28);
    mouth(p, kit, 0.04, -0.52, 0.2, 0.75 + mood * 0.25, 0);
    // Steam
    for (const [x, s] of [[-0.36, -1], [0.38, 1]]) ink(p, penOf(kit, a), 0.02, Array.from({ length: 9 }, (_, k) => polar(0.012 + k * 0.007, k * 1.1 * s, x, -0.88)), 0.5);
    for (const [x, y, x2, y2] of [[-0.14, -0.98, -0.2, -1.08], [0.02, -1.0, 0.02, -1.11], [0.18, -0.98, 0.24, -1.08]]) p.line(kit.red, 0.026, [x, y], [x2, y2]);
  } },
  { wide: 1.6, draw: ({ p, kit, rand, a, b, c, mood, n }) => { // Loop after loop
    const line = penOf(kit, a);
    const loops = 5;
    const step = 0.21;
    for (let k = 0; k < loops; k++) p.disc(lerpColor(kit.paper, a, 0.42), -0.62 + k * step, -0.27, 0.155, 0.165);
    for (let k = 0; k < loops; k++) for (const s of [-1, 1]) {
      const x = -0.62 + k * step + s * 0.045;
      twice(p, line, [[x, -0.15], [x + s * 0.02, -0.05]], k * 0.3, 0.02);
      p.ball(k % 2 ? b : c, x + s * 0.02 + 0.02, -0.022, 0.05, 0.024);
    }
    const row = (r: number, shift: number): Dot[] => Array.from({ length: loops * 9 }, (_, k) => {
      const t = k / 9;
      return [-0.62 + shift + (t - 0.4) * step + Math.cos(t * TAU) * r * (0.94 + rand() * 0.14), -0.27 + Math.sin(t * TAU) * r * (1 + rand() * 0.16)];
    });
    ink(p, light(kit.look, a, 0.25), 0.034, row(0.12, 0.02), 0.3);
    ink(p, a, 0.036, row(0.15, 0), 0.1);
    ink(p, line, 0.016, row(0.155, 0.01), 0.7);
    const head = bodyAt(0.52, 0.2, 0.46, 0.46, 'ball', 'wool', a);
    drawBody(p, kit, head, rand);
    horns(p, kit, head, 2, 0.9);
    hat(p, kit, 'cone', 0.52, -0.64, 0.9, b, 0.06);
    eyes(p, kit, [[0.5, -0.47, 0.075], [0.65, -0.46, 0.065]], mood);
    mouth(p, kit, 0.59, -0.34, 0.16, mood, n);
    p.limb(b, [[0.32, -0.3], [0.4, -0.22], [0.5, -0.19]], [0.03, 0.034, 0.03]);
    p.limb(b, [[0.36, -0.24], [0.26, -0.18], [0.18, -0.2]], [0.022, 0.028, 0.03]);
  } },
  { wide: 1.12, draw: ({ p, kit, rand, a, b, c, mood, n }) => { // Two heads, two opinions
    const body = bodyAt(0, 0.18, 0.6, 0.4, 'ball', 'knot', a);
    legs(p, kit, body, [-0.5, 0.0, 0.5], 0.18, c, n, 0.6);
    for (const s of [-1, 1]) {
      const x = s * 0.24;
      ink(p, penOf(kit, a), 0.024, Array.from({ length: 12 }, (_, k): Dot => [mix(s * 0.08, x, k / 11) + (k % 2 ? 0.05 : -0.05), mix(-0.52, -0.7, k / 11)]), 0.3);
    }
    drawBody(p, kit, body, rand);
    for (const [s, tone] of [[-1, b], [1, a]] as const) {
      const head = bodyAt(s * 0.25, 0.66, 0.38, 0.3, 'ball', s < 0 ? 'wool' : 'knot', tone);
      drawBody(p, kit, head, rand);
      if (s < 0) hat(p, kit, 'crown', -0.26, -0.94, 0.8, c, -0.1);
      else horns(p, kit, head, 1, 0.9);
      eyes(p, kit, [[s * 0.25 - 0.06, -0.85, 0.055], [s * 0.25 + 0.08, -0.85, 0.055]], s < 0 ? mood * 0.5 : 0.4 + mood * 0.6, -s * 0.35);
      mouth(p, kit, s * 0.25 + 0.01, -0.76, 0.12, s < 0 ? mood * 0.5 : 0.5 + mood * 0.5, n + s);
    }
    arm(p, kit, [-0.27, -0.42], [-0.44, -0.5], a, b, 0.2, undefined, 0.08);
    arm(p, kit, [0.27, -0.42], [0.44, -0.3], a, b, 0.4);
  } },
  { wide: 0.98, draw: ({ p, kit, rand, a, b, c, mood, n }) => { // Tall, with scribbled balloons
    const body = bodyAt(-0.1, 0.22, 0.4, 0.62, 'block', 'column', a);
    for (const [k, [x, y, r]] of ([[0.22, -1.0, 0.11], [0.4, -0.86, 0.1], [0.12, -0.99, 0.09]] as const).entries()) {
      const tone = [b, c, kit.gold][k];
      p.curve(kit.dark, 0.012, [[x, y + r], [x - 0.02, y + r + 0.12], [0.24, -0.5]]);
      drawBody(p, kit, { x, y, w: r * 2, h: r * 2.2, shape: 'ball', way: 'wool', tone }, rand);
    }
    legs(p, kit, body, [-0.5, 0.5], 0.22, c, n, 0.1, 0.06);
    arm(p, kit, [-0.3, -0.5], [-0.38, -0.3], a, b, 0.1);
    drawBody(p, kit, body, rand);
    horns(p, kit, body, 2);
    eyes(p, kit, [[-0.13, -0.68, 0.075], [0.03, -0.68, 0.075]], mood);
    mouth(p, kit, -0.05, -0.53, 0.18, mood, n + 1);
    arm(p, kit, [0.1, -0.44], [0.24, -0.48], a, b, 0.5);
  } },
  { wide: 1.2, draw: ({ p, kit, rand, a, b, c, mood, n }) => { // The big drum
    const body = bodyAt(-0.16, 0.2, 0.68, 0.64, 'pear', 'knot', a);
    legs(p, kit, body, [-0.4, 0.4], 0.2, c, n, 0.2, 0.08);
    drawBody(p, kit, body, rand);
    horns(p, kit, body, 0, 1.1);
    eyes(p, kit, [[-0.17, -0.66, 0.085], [0.02, -0.66, 0.085]], mood);
    mouth(p, kit, -0.07, -0.49, 0.2, mood, n);
    p.at(0.3, -0.31, 1, (q) => {
      q.ball(b, 0, 0, 0.23);
      q.ball(kit.white, 0.03, 0, 0.18, 0.19);
      for (let k = 0; k < 8; k++) q.disc(kit.gold, ...polar(0.215, k * 0.785 + 0.3, 0.0, 0), 0.016);
      q.poly(kit.red, Array.from({ length: 10 }, (_, k) => polar(k % 2 ? 0.045 : 0.1, k * 0.628 - 1.57, 0.03, 0)), 0.012);
    });
    for (const [from, to, tip] of [[[-0.4, -0.42], [0.02, -0.33], [0.22, -0.44]], [[0.08, -0.46], [0.3, -0.62], [0.46, -0.5]]] as const) arm(p, kit, from, to, a, c, 0.3, (q) => {
      q.line(kit.dark, 0.022, [0, 0], [tip[0] - to[0], tip[1] - to[1]]);
      q.ball(kit.white, tip[0] - to[0], tip[1] - to[1], 0.036);
    });
    for (const a2 of [-0.5, 0, 0.5]) p.line(kit.red, 0.02, polar(0.29, a2, 0.3, -0.31), polar(0.34, a2, 0.3, -0.31));
  } },
  { wide: 1.2, draw: ({ p, kit, rand, a, b, c, mood, n }) => { // Trumpet
    const body = bodyAt(-0.2, 0.22, 0.56, 0.62, 'pear', 'wool', a);
    legs(p, kit, body, [-0.4, 0.4], 0.22, c, n, 0.8, 0.08);
    drawBody(p, kit, body, rand);
    hat(p, kit, 'top', -0.2, -0.81, 1.05, b, -0.1);
    eyes(p, kit, [[-0.2, -0.66, 0.075], [-0.04, -0.66, 0.075]], mood < 0.2 ? 0.1 : mood * 0.9);
    p.at(0.06, -0.5, 1, (q) => {
      q.line(deep(kit.look, kit.gold, 0.6), 0.06, [-0.05, 0], [0.3, -0.06]);
      q.line(kit.gold, 0.036, [-0.05, 0], [0.3, -0.06]);
      q.form(kit.gold, (k) => {
        k.moveTo(0.22, -0.08);
        k.quadraticCurveTo(0.36, -0.1, 0.42, -0.2);
        k.lineTo(0.47, 0.06);
        k.quadraticCurveTo(0.36, -0.01, 0.23, -0.02);
        k.closePath();
      });
      for (const x of [0.08, 0.13, 0.18]) q.line(kit.dark, 0.018, [x, -0.03], [x, -0.075]);
      q.ball(kit.red, -0.06, 0.01, 0.045);
      for (const [x, y, s] of [[0.55, -0.12, 1], [0.6, -0.26, -1]]) ink(q, penOf(kit, b), 0.02, Array.from({ length: 10 }, (_, k) => polar(0.01 + k * 0.006, k * s, x, y)), 0.4);
    });
    arm(p, kit, [-0.02, -0.36], [0.17, -0.44], a, c, 0.4);
    arm(p, kit, [-0.44, -0.4], [-0.5, -0.24], a, c, 0.9);
  } },
  { wide: 0.66, draw: ({ p, kit, rand, a, b, c, mood }) => { // The smallest one leads
    const body = bodyAt(0, 0.13, 0.32, 0.29, 'ball', 'knot', a);
    legs(p, kit, body, [-0.4, 0.45], 0.13, c, 0, 0.3, 0.04);
    arm(p, kit, [-0.13, -0.26], [-0.22, -0.2], a, c, 0.4);
    drawBody(p, kit, body, rand);
    hat(p, kit, 'shako', 0.0, -0.39, 0.95, b, -0.05);
    eyes(p, kit, [[-0.02, -0.32, 0.052], [0.09, -0.32, 0.048]], mood);
    mouth(p, kit, 0.045, -0.22, 0.11, Math.max(0.4, mood), 2);
    arm(p, kit, [0.13, -0.28], [0.24, -0.46], a, c, 0.8, (q) => {
      q.line(kit.gold, 0.024, [-0.03, 0.12], [0.06, -0.28]);
      q.ball(kit.gold, 0.065, -0.31, 0.042);
      for (const a2 of [-2.4, -1.6, -0.8, 0]) q.line(kit.red, 0.016, polar(0.065, a2, 0.065, -0.31), polar(0.1, a2, 0.065, -0.31));
    });
  } },
];
/** Where each of them begins, and the length of the whole parade */
const STARTS = PARADE.reduce((list, { wide }) => [...list, list[list.length - 1] + wide], [0]);
const LENGTH = STARTS[PARADE.length];

// scheme-mode: semantic — bg is the paper, foregrounds are the pens
export const scribbleMonsterParade: PatternGenerator = {
  name: 'scribble-monster-parade',
  displayName: 'Scribble Monster Parade',
  description:
    'Scribbles come alive: tangled pen lines grow legs, horns and hats and march over the paper with drum and trumpet. A knot walks a dog that is a spring, one is only an angry line, a shy one hides, and the smallest leads.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const monsterSize = getParam(options, paramDefs, 'monsterSize');
    const scribble = getParam(options, paramDefs, 'scribble');
    const mood = getParam(options, paramDefs, 'mood');

    const look = lookOf(bg, fgColors);
    const { ink: darkest, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.31, 74) * monsterSize;
    const [slideX, slideY, firstTone, firstRow] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const penAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.018);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const base = brights[0];
    const hued = (hue: number, level: number) => (single ? toned(look, base, level) : near(look, hue, level));
    const kit: Kit = {
      look,
      paper: bg,
      white: night ? light(look, bg, 0.92) : lerpColor(pale, '#ffffff', 0.5),
      dark: night ? deep(look, bg, 0.6) : lerpColor(darkest, base, 0.06),
      red: hued(4, 0.54),
      pink: hued(350, 0.74),
      gold: hued(44, 0.76),
      horn: hued(40, 0.86),
      tones: single ? [0.46, 0.66, 0.34, 0.56].map((level) => toned(look, base, level)) : brights.map((color, i) => toned(look, color, [0.52, 0.58, 0.5, 0.62][i % 4])),
      scribble,
    };
    const { tones } = kit;

    const DOWN = 1.2;
    const offY = (slideY - 0.5) * 0.2 + 0.5;
    const guide = lerpColor(bg, night ? pale : darkest, 0.3);
    for (let row = Math.floor((-halfY - offY) / DOWN); offY + (row - 1) * DOWN < halfY - 0.06; row++) {
      const ground = offY + row * DOWN;
      if (ground < -halfY - 0.1) continue;
      const roll = placeAt(1, row, 0);
      const phase = roll();
      // The road is a line drawn twice
      for (const k of [0, 1]) pen.stroke(guide, k ? 0.012 : 0.02, (c) => {
        const from = Math.floor((-halfX - 0.2) / 0.3);
        for (let i = from; i * 0.3 < halfX + 0.5; i++) {
          const y = ground + 0.018 + k * 0.026 + Math.sin(i * 0.9 + phase * 9 + k) * 0.012;
          if (i === from) c.moveTo(i * 0.3, y);
          else c.quadraticCurveTo((i - 0.5) * 0.3, y + Math.sin(i * 1.7 + k * 2) * 0.016, i * 0.3, y);
        }
      });
      // Every row begins at another place of the parade
      const offX = -(slideX + (row * 5 + Math.floor(firstRow * 14)) * 0.357) * LENGTH;
      for (let lap = Math.floor((-halfX - offX) / LENGTH); offX + lap * LENGTH < halfX; lap++) for (let k = 0; k < PARADE.length; k++) {
        const { wide, draw } = PARADE[k];
        const x = offX + lap * LENGTH + STARTS[k] + wide / 2;
        const own = rolls(placeAt(0, row, lap * PARADE.length + k), 4);
        // Shadow of a pencil
        if (Math.abs(x) > halfX + wide / 2 + 0.12 || ground - 1.3 > halfY) continue;
        pen.stroke(lerpColor(bg, guide, 0.6), 0.014, (c) => {
          for (let i = 0; i < 9; i++) c.lineTo(x - wide * 0.36 + i * wide * 0.09 + (i % 2) * 0.05, ground + 0.035 + (i % 2) * 0.05);
        });
        const serial = k + lap * 3 + row * 2 + Math.floor(firstTone * 12);
        const tone = (j: number) => tones[wrap(serial + j, tones.length)];
        pen.at(x + (own[0] - 0.5) * 0.06, ground, 0.93 + own[1] * 0.1, (p) =>
          draw({ p, kit, rand: penAt(0, row, lap * PARADE.length + k), a: tone(0), b: tone(1), c: tone(2), mood: Math.max(0, Math.min(1, mood + (own[2] - 0.5) * 0.8)), n: serial }),
        );
      }
    }
    ctx.restore();
  },
};
