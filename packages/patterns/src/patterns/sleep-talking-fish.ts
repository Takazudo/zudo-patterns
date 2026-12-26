import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fishSize', label: 'Fish Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dreams', label: 'Dreams', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'night', label: 'Night', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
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

// ── People, one unit tall, standing on y = 0 ─────────

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

// ── Animals ─────────

type Beast = 'cat' | 'mouse' | 'bear' | 'rabbit' | 'dog' | 'frog' | 'pig' | 'fox' | 'goat';

/** The head of an animal from the front, with a radius of one */
function beastHead(pen: Pen, kind: Beast, fur: string, mood: Mood = 'smile') {
  const { look } = pen;
  const dark = distinct(fur, [look.ink, look.pale], 90);
  const soft = lerpColor(fur, look.pale, 0.55);
  const pink = lerpColor(near(look, 355, 0.62), look.pale, 0.2);
  const eyes = (gap: number, y: number, r = 0.13) => {
    for (const side of [-1, 1]) {
      if (mood === 'shut' || mood === 'laugh') pen.arc(dark, 0.11, side * gap, y + 0.08, 0.17, Math.PI + 0.2, TAU - 0.2);
      else if (mood === 'sleep') pen.arc(dark, 0.11, side * gap, y - 0.06, 0.17, 0.2, Math.PI - 0.2);
      else pen.disc(dark, side * gap, y, r, r * 1.3);
    }
  };
  const mouth = (y: number, w = 0.24) => {
    if (mood === 'open') pen.disc(dark, 0, y + 0.14, 0.14, 0.18);
    else if (mood === 'laugh') pen.form(dark, (c) => {
      c.moveTo(-w, y);
      c.quadraticCurveTo(0, y + 0.08, w, y);
      c.quadraticCurveTo(0, y + 0.56, -w, y);
    }, 0);
    else if (mood === 'puff') pen.line(dark, 0.09, [-0.1, y + 0.1], [0.1, y + 0.1]);
    else for (const side of [-1, 1]) pen.arc(dark, 0.08, side * w * 0.5, y, w * 0.5, 0.1, Math.PI - 0.1);
  };
  if (kind === 'frog') {
    for (const side of [-1, 1]) pen.ball(fur, side * 0.52, -0.62, 0.42);
    pen.ball(fur, 0, 0.06, 1.16, 0.86);
    pen.disc(fur, 0, -0.3, 0.8, 0.4);
    pen.disc(soft, 0, 0.5, 0.78, 0.36);
    for (const side of [-1, 1]) {
      if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(dark, 0.11, side * 0.52, -0.62, 0.2, mood === 'sleep' ? 0.2 : Math.PI + 0.2, mood === 'sleep' ? Math.PI - 0.2 : TAU - 0.2);
      else {
        pen.disc(lerpColor(near(look, 48, 0.76), look.pale, 0.3), side * 0.52, -0.64, 0.27);
        pen.disc(look.ink, side * 0.5, -0.62, 0.12, 0.2);
      }
      pen.disc(lerpColor(fur, pink, 0.6), side * 0.82, 0.16, 0.16, 0.12);
    }
    if (mood === 'open' || mood === 'laugh') mouth(0.2, 0.46);
    else pen.arc(dark, 0.09, 0, -0.32, 0.72, 0.3, Math.PI - 0.3);
    return;
  }
  if (kind === 'rabbit') for (const side of [-1, 1]) {
    pen.at(side * 0.4, -0.7, 1, (ear) => {
      ear.ball(fur, 0, -0.72, 0.27, 0.84);
      ear.disc(pink, 0, -0.66, 0.12, 0.6);
    }, side * 0.16);
  } else if (kind === 'mouse') for (const side of [-1, 1]) {
    pen.ball(fur, side * 0.86, -0.72, 0.62);
    pen.disc(pink, side * 0.86, -0.7, 0.4);
  } else if (kind === 'bear') for (const side of [-1, 1]) {
    pen.ball(fur, side * 0.72, -0.72, 0.38);
    pen.disc(soft, side * 0.72, -0.7, 0.2);
  } else if (kind === 'cat' || kind === 'fox' || kind === 'pig') for (const side of [-1, 1]) {
    const high = kind === 'pig' ? -1.12 : -1.42;
    pen.poly(fur, [[side * 0.98, -0.2], [side * 0.92, high], [side * 0.2, -0.8]]);
    pen.facet(kind === 'fox' ? dark : pink, [side * 0.86, -0.56], [side * 0.84, high * 0.84], [side * 0.46, -0.76]);
  } else if (kind === 'goat') for (const side of [-1, 1]) {
    pen.limb(near(look, 38, 0.5), [[side * 0.32, -0.8], [side * 0.5, -1.3], [side * 0.86, -1.5]], [0.17, 0.13, 0.04]);
    pen.limb(fur, [[side * 0.8, -0.4], [side * 1.4, -0.2]], [0.2, 0.08]);
  }
  if (kind === 'fox') {
    pen.blob(fur, [[0, -0.92], [0.82, -0.66], [1.08, 0], [0.56, 0.56], [0, 1.04], [-0.56, 0.56], [-1.08, 0], [-0.82, -0.66]]);
    for (const side of [-1, 1]) pen.blob(look.pale, [[side * 0.1, 0.3], [side * 0.6, 0.02], [side * 0.98, 0.1], [side * 0.54, 0.56], [side * 0.04, 0.98]], 0);
  } else if (kind === 'goat') pen.blob(fur, [[0, -0.95], [0.66, -0.7], [0.72, 0], [0.5, 0.66], [0, 0.96], [-0.5, 0.66], [-0.72, 0], [-0.66, -0.7]]);
  else pen.ball(fur, 0, 0, 1, 0.92);
  if (kind === 'dog') for (const side of [-1, 1]) pen.blob(deep(look, fur, 0.4), [[side * 0.6, -0.86], [side * 1.05, -0.6], [side * 1.3, 0.2], [side * 1.04, 0.6], [side * 0.82, 0.1]]);
  if (kind === 'bear' || kind === 'dog') pen.disc(soft, 0, 0.36, 0.46, 0.38);
  if (kind === 'goat') pen.disc(soft, 0, 0.56, 0.38, 0.32);
  if (kind === 'cat') for (const x of [-0.26, 0, 0.26]) pen.line(deep(look, fur, 0.45), 0.09, [x, -0.84], [x * 0.8, -0.54]);
  eyes(kind === 'pig' || kind === 'goat' ? 0.44 : 0.4, kind === 'goat' ? -0.24 : -0.1);
  if (kind === 'pig') {
    pen.ball(lerpColor(fur, pink, 0.5), 0, 0.26, 0.36, 0.26, 0, 0.06);
    for (const side of [-1, 1]) pen.disc(dark, side * 0.13, 0.26, 0.06, 0.1);
    mouth(0.6, 0.2);
    return;
  }
  const nose = kind === 'fox' ? 0.8 : kind === 'goat' ? 0.44 : 0.2;
  pen.form(kind === 'cat' || kind === 'mouse' || kind === 'rabbit' ? deep(look, pink, 0.2) : dark, (c) => c.ellipse(0, nose, 0.16, 0.11, 0, 0, TAU), 0);
  if (kind !== 'fox') mouth(nose + 0.16);
  if (kind === 'rabbit') pen.flat(look.pale, -0.11, nose + 0.26, 0.22, 0.2, 0.04);
  if ((kind === 'cat' || kind === 'mouse') && pen.pixel > 10) for (const side of [-1, 1]) for (const dy of [0.24, 0.44]) pen.line(dark, 0.045, [side * 0.6, dy], [side * 1.3, dy + (dy - 0.34) * 0.8]);
  if (kind === 'goat') pen.blob(soft, [[-0.2, 0.86], [0.2, 0.86], [0.06, 1.4]], 0.04);
}

interface Tones {
  water: string;
  paper: string;
  line: string;
  weed: string;
  stone: string;
  gold: string;
  red: string;
  blue: string;
  green: string;
  brown: string;
  cloths: readonly string[];
}

interface Sleeper {
  body: string;
  mark: string;
  belly: string;
  fin: string;
  cap: string;
  trim: string;
  blanket: string;
  print: string;
  kind: number;
}

const star = (r: number, points = 5, inner = 0.45): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, (i / points - 0.5) * Math.PI));

/** A closed eye with lashes and a small mouth that talks */
function asleep(pen: Pen, on: string, x: number, y: number, r: number, mouth?: Dot, wide = 1) {
  const dark = distinct(on, [pen.look.ink, pen.look.pale], 90);
  pen.arc(dark, r * 0.3, x, y - r * 0.2, r, 0.12 * Math.PI, 0.88 * Math.PI);
  for (const a of [0.3, 0.5, 0.7]) pen.line(dark, r * 0.2, polar(r, a * Math.PI, x, y - r * 0.2), polar(r * 1.45, a * Math.PI, x, y - r * 0.2));
  if (mouth) {
    pen.ball(deep(pen.look, on, 0.7), mouth[0], mouth[1], r * 0.62 * wide, r * 0.5);
  }
}

/** A nightcap; its band sits at the origin, the tip hangs to the left */
function nightcap(pen: Pen, who: Sleeper, size: number, x: number, y: number, turn: number) {
  pen.at(x, y, size, (p) => {
    p.form(who.cap, (c) => {
      c.moveTo(0.5, 0.02);
      c.bezierCurveTo(0.42, -0.6, 0.1, -0.86, -0.3, -0.76);
      c.quadraticCurveTo(-0.8, -0.66, -0.98, -0.16);
      c.quadraticCurveTo(-0.7, -0.42, -0.46, -0.42);
      c.quadraticCurveTo(-0.5, -0.2, -0.5, 0.02);
      c.closePath();
    });
    if (p.pixel > 14) {
      p.limb(who.trim, [[0.36, -0.36], [-0.02, -0.4], [-0.48, -0.36]], [0.07, 0.07, 0.05], 0);
      p.limb(who.trim, [[-0.24, -0.72], [-0.5, -0.5]], [0.06, 0.05], 0);
    }
    p.limb(pen.look.pale, [[-0.5, 0.02], [0.5, 0.02]], [0.13, 0.13]);
    p.ball(pen.look.pale, -0.98, -0.08, 0.17);
  }, turn, false, 0.07);
}

/** A blanket over the back, with a hem that hangs in waves */
function blanket(pen: Pen, who: Sleeper, x0: number, x1: number, top: number, low: number, arch = 0.06) {
  x0 -= 0.07;
  x1 += 0.05;
  const w = x1 - x0;
  const shape = (c: Ctx) => {
    c.moveTo(x0, top + arch);
    c.quadraticCurveTo((x0 + x1) / 2, top - arch, x1, top + arch);
    c.lineTo(x1 + 0.03, low - 0.03);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(x1 - ((i + 0.5) * w) / 4, low + (i % 2 ? -0.02 : 0.07), x1 - ((i + 1) * w) / 4 - (i === 3 ? 0.03 : 0), low - 0.02);
    c.closePath();
  };
  pen.form(who.blanket, shape);
  pen.clip(shape, () => {
    const [n, h] = [Math.max(3, Math.round(w / 0.15)), low - top + arch * 2];
    if (who.kind === 0) for (let i = 0; i < n; i++) pen.flat(who.print, x0 + (i * w) / n, top - 0.1, w / n / 2, h + 0.2);
    else if (who.kind === 1) for (let i = 0; i <= n; i++) for (let k = 0; k * 0.13 < h; k++) pen.disc(who.print, x0 + ((i + (k % 2) / 2) * w) / n, top + 0.05 + k * 0.13, 0.032);
    else if (who.kind === 2) for (let i = 0; i < n; i++) for (let k = 0; k * 0.13 < h + 0.1; k++) (i + k) % 2 && pen.flat(who.print, x0 + (i * w) / n, top - 0.06 + k * 0.13, w / n, 0.13);
    else for (let i = 0; i <= n; i++) for (let k = 0; k * 0.17 < h; k++) pen.at(x0 + ((i + (k % 2) / 2) * w) / n, top + 0.06 + k * 0.17, 1, (p) => p.poly(who.print, star(0.055), 0));
    pen.limb(light(pen.look, who.blanket, 0.6), [[x1 - 0.015, top - 0.05], [x1 + 0.015, low]], [0.04, 0.04], 0);
  });
}

type Draw = (pen: Pen, who: Sleeper, tones: Tones) => void;

// ── The sleepers. They look to the right, are about 1.5 long, and the mouth lies near (0.66, 0.06). ─────────

const finOf = (pen: Pen, color: string, points: readonly Dot[], rays: readonly (readonly [Dot, Dot])[] = []) => {
  pen.blob(color, points);
  for (const [a, b] of rays) pen.line(deep(pen.look, color, 0.35), 0.018, a, b);
};

const FISH: readonly Draw[] = [
  // Shark
  (pen, who) => {
    const grey = who.body;
    pen.poly(grey, [[-0.62, 0], [-0.98, -0.42], [-0.86, 0], [-0.94, 0.26], [-0.6, 0.08]]);
    pen.poly(grey, [[-0.16, -0.2], [-0.2, -0.58], [0.16, -0.24]]);
    const shape = (c: Ctx) => {
      c.moveTo(-0.7, 0.02);
      c.quadraticCurveTo(-0.2, -0.36, 0.42, -0.26);
      c.quadraticCurveTo(0.76, -0.2, 0.92, -0.02);
      c.quadraticCurveTo(0.7, 0.32, 0.2, 0.3);
      c.quadraticCurveTo(-0.3, 0.28, -0.7, 0.02);
    };
    pen.form(grey, shape);
    pen.clip(shape, () => pen.blob(who.belly, [[-0.6, 0.16], [0, 0.12], [0.6, 0.1], [1.1, 0.02], [0.9, 0.5], [0, 0.5]], 0));
    pen.poly(grey, [[0.08, 0.2], [-0.16, 0.52], [0.28, 0.26]]);
    for (const x of [0.24, 0.3, 0.36]) pen.line(deep(pen.look, grey, 0.5), 0.018, [x, -0.08], [x - 0.02, 0.06]);
    pen.form(deep(pen.look, grey, 0.75), (c) => {
      c.moveTo(0.5, 0.12);
      c.quadraticCurveTo(0.7, 0.13, 0.84, 0.06);
      c.quadraticCurveTo(0.74, 0.25, 0.5, 0.12);
    });
    for (const x of [0.58, 0.66, 0.74]) pen.facet(pen.look.pale, [x - 0.035, 0.115], [x + 0.035, 0.11], [x, 0.165]);
    asleep(pen, grey, 0.58, -0.04, 0.07);
    blanket(pen, who, -0.42, 0.14, -0.25, 0.22);
    nightcap(pen, who, 0.36, 0.42, -0.26, 0.08);
  },
  // Flounder, both eyes on one side
  (pen, who) => {
    pen.poly(who.fin, [[-0.56, 0.06], [-0.9, -0.12], [-0.84, 0.1], [-0.9, 0.3]]);
    pen.ball(who.fin, 0, 0.08, 0.74, 0.42);
    for (let i = 0; i < 22; i++) pen.line(deep(pen.look, who.fin, 0.3), 0.016, [Math.cos(i * 0.286) * 0.62, 0.08 + Math.sin(i * 0.286) * 0.34], [Math.cos(i * 0.286) * 0.72, 0.08 + Math.sin(i * 0.286) * 0.4]);
    pen.ball(who.body, 0.02, 0.08, 0.62, 0.32);
    for (const [x, y, r] of [[-0.3, 0, 0.06], [-0.1, 0.24, 0.05], [0.12, 0.22, 0.04], [0.1, -0.1, 0.05]]) pen.disc(who.mark, x, y, r);
    asleep(pen, who.body, 0.32, -0.02, 0.07);
    asleep(pen, who.body, 0.48, 0.1, 0.07, [0.6, 0.22]);
    blanket(pen, who, -0.4, 0.1, -0.24, 0.34);
    nightcap(pen, who, 0.36, 0.3, -0.24, 0.3);
  },
  // Two rays under one blanket
  (pen, who) => {
    for (const [x, y, s] of [[-0.3, -0.06, 0.92], [0.26, 0.08, 1]]) pen.at(x, y, s, (p) => {
      p.limb(who.fin, [[-0.1, 0.24], [-0.24, 0.5], [-0.1, 0.62]], [0.035, 0.024, 0.01]);
      p.form(who.body, (c) => {
        c.moveTo(0, -0.34);
        c.quadraticCurveTo(0.24, -0.26, 0.56, 0.02);
        c.quadraticCurveTo(0.3, 0.12, 0.04, 0.32);
        c.quadraticCurveTo(-0.26, 0.14, -0.56, 0.02);
        c.quadraticCurveTo(-0.24, -0.26, 0, -0.34);
      });
      for (const [a, b] of [[-0.34, 0], [0.34, 0], [-0.2, 0.1]]) p.disc(who.mark, a, b, 0.045);
      asleep(p, who.body, -0.09, -0.14, 0.055);
      asleep(p, who.body, 0.09, -0.14, 0.055, [0, -0.02]);
      nightcap(p, who, 0.27, 0, -0.29, 0);
    });
    blanket(pen, who, -0.42, 0.5, 0.1, 0.42, 0.03);
  },
  // Sea horse, holding on to a stem
  (pen, who, tones) => {
    pen.limb(tones.weed, [[-0.3, 0.7], [-0.24, 0.3], [-0.34, -0.1], [-0.26, -0.5]], [0.04, 0.045, 0.04, 0.012]);
    pen.blob(who.fin, [[-0.1, -0.06], [-0.3, 0.02], [-0.28, 0.2], [-0.08, 0.22]]);
    pen.limb(who.body, [[0.2, -0.24], [0.1, -0.02], [0.14, 0.22], [0.02, 0.44], [-0.22, 0.5], [-0.34, 0.36], [-0.24, 0.27]], [0.13, 0.17, 0.17, 0.1, 0.065, 0.045, 0.03]);
    for (const [x, y] of [[0.17, 0.06], [0.2, 0.2], [0.13, 0.33]]) pen.limb(who.mark, [[x - 0.12, y], [x + 0.06, y]], [0.02, 0.026], 0);
    pen.limb(who.body, [[0.3, -0.24], [0.62, -0.14]], [0.075, 0.05]);
    pen.ball(who.body, 0.22, -0.3, 0.2, 0.18);
    pen.disc(deep(pen.look, who.body, 0.7), 0.645, -0.13, 0.03, 0.045);
    asleep(pen, who.body, 0.27, -0.31, 0.065);
    blanket(pen, who, -0.1, 0.32, -0.08, 0.26);
    nightcap(pen, who, 0.34, 0.16, -0.46, -0.12);
  },
  // Puffer
  (pen, who) => {
    pen.poly(who.fin, [[-0.46, 0.06], [-0.78, -0.12], [-0.7, 0.08], [-0.76, 0.28]]);
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * TAU;
      pen.poly(who.mark, [polar(0.44, a - 0.09, 0.04, 0.06), polar(0.6, a, 0.04, 0.06), polar(0.44, a + 0.09, 0.04, 0.06)]);
    }
    pen.ball(who.body, 0.04, 0.06, 0.48);
    pen.clip((c) => c.ellipse(0.04, 0.06, 0.48, 0.48, 0, 0, TAU), () => pen.disc(who.belly, 0.12, 0.44, 0.5, 0.3));
    asleep(pen, who.body, 0.12, 0.0, 0.07);
    asleep(pen, who.body, 0.38, 0.0, 0.07, [0.3, 0.15], 1.1);
    pen.blob(who.fin, [[-0.16, 0.1], [-0.36, 0.02], [-0.38, 0.22], [-0.2, 0.26]]);
    blanket(pen, who, -0.4, 0.2, 0.26, 0.54, -0.03);
    nightcap(pen, who, 0.42, 0.1, -0.38, 0.06);
  },
  // Angelfish
  (pen, who) => {
    pen.poly(who.fin, [[-0.34, 0.02], [-0.7, -0.24], [-0.6, 0.04], [-0.7, 0.3]]);
    pen.limb(who.fin, [[0, -0.2], [-0.24, -0.6], [-0.5, -0.74]], [0.16, 0.07, 0.01]);
    pen.limb(who.fin, [[0, 0.2], [-0.2, 0.56], [-0.48, 0.72]], [0.16, 0.07, 0.01]);
    const shape = (c: Ctx) => traceSmooth(c, [[0.6, 0.06], [0.36, -0.2], [0, -0.42], [-0.3, -0.16], [-0.4, 0.04], [-0.3, 0.22], [0, 0.46], [0.36, 0.28]]);
    pen.form(who.body, shape);
    pen.clip(shape, () => {
      for (const x of [-0.24, 0.02, 0.26]) pen.limb(who.mark, [[x, -0.5], [x + 0.03, 0.04], [x, 0.56]], [0.03, 0.055, 0.03], 0);
    });
    asleep(pen, who.body, 0.42, -0.01, 0.065, [0.59, 0.1]);
    blanket(pen, who, -0.3, 0.16, 0.02, 0.44, -0.02);
    nightcap(pen, who, 0.36, 0.3, -0.24, 0.56);
  },
  // Clownfish
  (pen, who) => {
    finOf(pen, who.fin, [[-0.46, 0.04], [-0.76, -0.22], [-0.86, 0.04], [-0.76, 0.3]], [[[-0.56, 0], [-0.76, -0.1]], [[-0.56, 0.08], [-0.76, 0.18]]]);
    pen.blob(who.fin, [[-0.3, -0.2], [-0.1, -0.44], [0.12, -0.38], [0.2, -0.2]]);
    const shape = (c: Ctx) => traceSmooth(c, [[0.66, 0.06], [0.44, -0.2], [0, -0.3], [-0.4, -0.12], [-0.54, 0.04], [-0.4, 0.2], [0, 0.38], [0.44, 0.3]]);
    pen.form(who.body, shape);
    pen.clip(shape, () => {
      for (const [x, w] of [[0.2, 0.075], [-0.14, 0.08], [-0.46, 0.05]]) {
        pen.limb(pen.look.ink, [[x, -0.5], [x + 0.05, 0.04], [x, 0.5]], [w + 0.03, w + 0.03, w + 0.03], 0);
        pen.limb(pen.look.pale, [[x, -0.5], [x + 0.05, 0.04], [x, 0.5]], [w, w, w], 0);
      }
    });
    asleep(pen, who.body, 0.44, 0, 0.07, [0.64, 0.12]);
    blanket(pen, who, -0.4, 0.02, -0.18, 0.28);
    nightcap(pen, who, 0.36, 0.36, -0.24, 0.32);
  },
  // Swordfish
  (pen, who) => {
    pen.poly(who.fin, [[-0.54, 0], [-0.9, -0.46], [-0.74, 0.02], [-0.86, 0.42]]);
    pen.poly(who.fin, [[-0.3, -0.1], [-0.2, -0.5], [0.22, -0.3], [0.26, -0.12]]);
    pen.limb(who.fin, [[0.5, 0], [1.06, 0.02]], [0.055, 0.008]);
    const shape = (c: Ctx) => traceSmooth(c, [[0.64, 0.02], [0.4, -0.18], [0, -0.2], [-0.6, 0], [0, 0.24], [0.4, 0.2]]);
    pen.form(who.body, shape);
    pen.clip(shape, () => pen.blob(who.belly, [[-0.7, 0.12], [0.1, 0.1], [0.7, 0.1], [0.5, 0.5], [-0.4, 0.5]], 0));
    asleep(pen, who.body, 0.42, -0.02, 0.06, [0.56, 0.1]);
    blanket(pen, who, -0.32, 0.18, -0.17, 0.2);
    nightcap(pen, who, 0.32, 0.34, -0.2, 0.22);
  },
  // Catfish
  (pen, who) => {
    finOf(pen, who.fin, [[-0.6, 0.1], [-0.84, -0.12], [-0.9, 0.08], [-0.82, 0.3]]);
    pen.poly(who.fin, [[-0.06, -0.18], [-0.14, -0.42], [0.18, -0.22]]);
    pen.blob(who.body, [[0.62, 0.08], [0.5, -0.2], [0.2, -0.26], [-0.2, -0.14], [-0.68, 0.08], [-0.2, 0.26], [0.26, 0.36], [0.56, 0.26]]);
    pen.disc(who.belly, 0.34, 0.24, 0.22, 0.09);
    for (const [a, b] of [[[0.86, -0.06], [0.98, -0.16]], [[0.86, 0.22], [0.98, 0.36]], [[0.66, 0.38], [0.7, 0.54]]] as [Dot, Dot][]) pen.limb(who.fin, [[0.55, 0.16], a, b], [0.022, 0.018, 0.01]);
    asleep(pen, who.body, 0.34, -0.02, 0.065);
    asleep(pen, who.body, 0.52, -0.02, 0.055, [0.54, 0.14], 1.3);
    blanket(pen, who, -0.42, 0.14, -0.17, 0.3);
    nightcap(pen, who, 0.37, 0.34, -0.26, 0.14);
  },
  // Eel, rolled up like a rope
  (pen, who) => {
    const coil: Dot[] = [[-0.74, 0.42], [-0.5, 0.3], [-0.1, 0.46], [0.34, 0.36], [0.4, 0.14], [0, 0.08], [-0.36, 0.14], [-0.4, -0.1], [0, -0.2], [0.44, -0.12]];
    pen.limb(who.body, coil, [0.02, 0.09, 0.12, 0.125, 0.125, 0.125, 0.125, 0.12, 0.125, 0.13]);
    for (const [x, y] of [[-0.28, 0.4], [0.1, 0.46], [0.44, 0.24], [0.14, 0.1], [-0.18, 0.1], [-0.44, 0.02], [-0.2, -0.18]]) pen.disc(who.mark, x, y, 0.045);
    pen.ball(who.body, 0.46, -0.12, 0.2, 0.16);
    asleep(pen, who.body, 0.48, -0.15, 0.06, [0.62, -0.04]);
    blanket(pen, who, -0.26, 0.24, -0.02, 0.36, 0);
    nightcap(pen, who, 0.35, 0.38, -0.26, 0.1);
  },
  // Anglerfish. The lamp stays on.
  (pen, who, tones) => {
    finOf(pen, who.fin, [[-0.5, 0.08], [-0.78, -0.12], [-0.84, 0.1], [-0.74, 0.32]]);
    for (const [r, a] of [[0.3, 0.14], [0.21, 0.2]]) pen.disc(withAlpha(tones.gold, a), 0.78, -0.3, r);
    pen.curve(who.fin, 0.045, [[0.16, -0.3], [0.38, -0.62], [0.68, -0.58], [0.78, -0.36]]);
    pen.ball(tones.gold, 0.78, -0.3, 0.09);
    const shape = (c: Ctx) => traceSmooth(c, [[0.54, -0.08], [0.24, -0.34], [-0.2, -0.3], [-0.56, 0.06], [-0.2, 0.42], [0.3, 0.46], [0.62, 0.26]]);
    pen.form(who.body, shape);
    pen.form(deep(pen.look, who.body, 0.75), (c) => {
      c.moveTo(0.16, 0.14);
      c.quadraticCurveTo(0.4, 0.16, 0.56, 0.06);
      c.quadraticCurveTo(0.62, 0.32, 0.36, 0.34);
      c.quadraticCurveTo(0.2, 0.32, 0.16, 0.14);
    });
    for (const x of [0.24, 0.36, 0.48]) pen.facet(pen.look.pale, [x - 0.045, 0.135], [x + 0.045, 0.115], [x, 0.24]);
    for (const x of [0.3, 0.42]) pen.facet(pen.look.pale, [x - 0.04, 0.335], [x + 0.04, 0.325], [x, 0.24]);
    asleep(pen, who.body, 0.3, -0.04, 0.08);
    blanket(pen, who, -0.44, 0.08, -0.12, 0.42);
    nightcap(pen, who, 0.36, 0.0, -0.36, -0.1);
  },
  // Goldfish with a veil for a tail
  (pen, who) => {
    for (const [y, s] of [[-0.1, -1], [0.14, 1]]) pen.blob(who.fin, [[-0.26, y], [-0.6, y + s * 0.34], [-0.98, y + s * 0.3], [-0.8, y + s * 0.1], [-0.86, y], [-0.5, y - s * 0.08]]);
    pen.blob(who.fin, [[-0.26, -0.24], [-0.22, -0.52], [0.1, -0.46], [0.18, -0.26]]);
    const shape = (c: Ctx) => traceSmooth(c, [[0.56, 0.08], [0.36, -0.22], [0, -0.34], [-0.34, -0.14], [-0.4, 0.06], [-0.3, 0.28], [0, 0.46], [0.36, 0.34]]);
    pen.form(who.body, shape);
    pen.clip(shape, () => {
      for (let i = 0; i < 3; i++) for (let k = 0; k < 5; k++) pen.arc(who.mark, 0.025, -0.28 + i * 0.15 + (k % 2) * 0.075, -0.26 + k * 0.15, 0.08, -Math.PI / 2, Math.PI / 2);
    });
    asleep(pen, who.body, 0.36, 0, 0.075, [0.53, 0.14]);
    blanket(pen, who, -0.3, 0.12, 0.08, 0.44, -0.02);
    nightcap(pen, who, 0.38, 0.24, -0.28, 0.3);
  },
  // Jellyfish
  (pen, who) => {
    for (let i = 0; i < 6; i++) pen.limb(i % 2 ? who.fin : who.mark, [[-0.34 + i * 0.14, 0.1], [-0.4 + i * 0.14, 0.32], [-0.3 + i * 0.14, 0.5], [-0.36 + i * 0.14, 0.7]], [0.045, 0.04, 0.035, 0.012]);
    pen.form(who.body, (c) => {
      c.moveTo(-0.5, 0.12);
      c.bezierCurveTo(-0.54, -0.56, 0.54, -0.56, 0.5, 0.12);
      for (let i = 0; i < 5; i++) c.quadraticCurveTo(0.4 - i * 0.2, 0.26, 0.3 - i * 0.2, 0.12);
      c.closePath();
    });
    for (const [x, y] of [[-0.3, -0.12], [-0.16, -0.28], [0.36, -0.14]]) pen.disc(who.mark, x, y, 0.05);
    asleep(pen, who.body, 0.02, -0.06, 0.065);
    asleep(pen, who.body, 0.24, -0.06, 0.065, [0.13, 0.06]);
    nightcap(pen, who, 0.42, 0.06, -0.36, 0.06);
  },
  // The snail on the glass is awake and knows it all
  (pen, who, tones) => {
    pen.limb(withAlpha(tones.paper, 0.22), [[-1, 0.44], [-0.6, 0.36], [-0.1, 0.42]], [0.03, 0.05, 0.06], 0);
    const flesh = tones.gold;
    pen.form(flesh, (c) => {
      c.moveTo(-0.6, 0.44);
      c.quadraticCurveTo(-0.3, 0.2, 0.24, 0.24);
      c.quadraticCurveTo(0.3, -0.06, 0.5, -0.06);
      c.quadraticCurveTo(0.74, 0, 0.66, 0.26);
      c.quadraticCurveTo(0.6, 0.46, 0.3, 0.46);
      c.closePath();
    });
    for (const [x, y] of [[0.38, -0.36], [0.66, -0.36]]) {
      pen.limb(flesh, [[0.5, 0], [x, y]], [0.05, 0.035]);
      pen.ball(tones.paper, x, y - 0.04, 0.1);
      pen.disc(pen.look.ink, x + 0.02, y - 0.03, 0.045, 0.06);
    }
    pen.arc(distinct(flesh, [pen.look.ink, pen.look.pale], 90), 0.03, 0.54, 0.12, 0.09, 0.1, Math.PI - 0.4);
    pen.ball(who.body, -0.16, 0.04, 0.38);
    pen.curve(who.mark, 0.075, Array.from({ length: 17 }, (_, i): Dot => polar(0.3 * (1 - i / 18), i * 0.72 + 0.4, -0.16, 0.04)));
  },
];

// ── What they dream of, in the same order. A balloon has room for about 0.9 x 0.56. ─────────

const DREAMS: readonly ((pen: Pen, tones: Tones) => void)[] = [
  // The shark: a rubber duck
  (pen, t) => {
    pen.form(t.gold, (c) => {
      c.moveTo(-0.32, 0.02);
      c.quadraticCurveTo(-0.12, 0.08, -0.02, -0.02);
      c.quadraticCurveTo(-0.1, -0.26, 0.1, -0.27);
      c.quadraticCurveTo(0.3, -0.26, 0.22, -0.02);
      c.quadraticCurveTo(0.36, 0.2, 0.06, 0.24);
      c.quadraticCurveTo(-0.32, 0.25, -0.32, 0.02);
    });
    pen.blob(deep(pen.look, t.gold, 0.2), [[-0.18, 0.09], [0.04, 0.06], [0.02, 0.17], [-0.12, 0.18]]);
    pen.poly(t.red, [[0.22, -0.16], [0.38, -0.12], [0.21, -0.07]]);
    pen.disc(t.line, 0.14, -0.16, 0.026);
  },
  // The flounder: sheep
  (pen, t) => {
    for (const x of [-0.12, 0.22]) pen.limb(t.brown, [[x, 0.26], [x, 0.04]], [0.02, 0.02]);
    for (const y of [0.1, 0.18]) pen.limb(t.brown, [[-0.2, y], [0.3, y]], [0.016, 0.016]);
    for (const [x, y, a] of [[0.06, -0.12, -0.2], [-0.32, 0.1, -0.5]]) pen.at(x, y, 0.92, (p) => {
      for (const k of [-0.09, 0.06]) p.line(t.line, 0.028, [k, 0.06], [k - 0.03, 0.15]);
      const wool = pen.look.pale;
      p.form(wool, (c) => {
        for (let i = 0; i < 8; i++) c.arc(...polar(0.1, (i / 8) * TAU, 0, 0), 0.06, (i / 8) * TAU - 0.9, (i / 8) * TAU + 0.9);
        c.closePath();
      });
      p.ball(t.line, 0.16, -0.04, 0.055, 0.045, 0.4);
    }, a);
  },
  // The rays: a kite like themselves
  (pen, t) => {
    pen.at(0.04, -0.06, 1, (p) => {
      p.poly(t.red, [[0, -0.24], [0.2, 0], [0, 0.2], [-0.2, 0]]);
      p.facet(t.gold, [0, -0.24], [0.2, 0], [0, 0]);
      p.facet(t.blue, [0, 0.2], [-0.2, 0], [0, 0]);
    }, 0.5);
    pen.curve(t.line, 0.02, [[-0.06, 0.12], [-0.14, 0.2], [-0.24, 0.12], [-0.36, 0.2]]);
    for (const [x, y] of [[-0.17, 0.18], [-0.29, 0.14]]) for (const s of [-1, 1]) pen.facet(t.green, [x, y], [x + s * 0.05, y - 0.04], [x + s * 0.05, y + 0.04]);
    pen.ball(pen.look.pale, 0.32, 0.18, 0.11, 0.06);
  },
  // The sea horse: where the treasure is
  (pen, t) => {
    pen.poly(t.gold, [[-0.26, 0.02], [-0.2, -0.08], [-0.08, -0.12], [0.06, -0.13], [0.2, -0.08], [0.26, 0.02]]);
    for (const [x, y, c] of [[-0.12, -0.08, t.red], [0.1, -0.1, t.blue], [0, -0.03, t.green]] as const) pen.ball(c, x, y, 0.045);
    pen.form(t.brown, (c) => {
      c.moveTo(-0.3, -0.14);
      c.quadraticCurveTo(-0.28, -0.3, 0, -0.3);
      c.quadraticCurveTo(0.28, -0.3, 0.3, -0.14);
      c.lineTo(0.24, -0.12);
      c.quadraticCurveTo(0, -0.22, -0.24, -0.12);
      c.closePath();
    });
    pen.box(t.brown, -0.3, 0, 0.6, 0.25, 0.03);
    for (const x of [-0.2, 0.2]) pen.flat(t.gold, x - 0.025, 0.01, 0.05, 0.23);
    pen.box(t.gold, -0.06, 0, 0.12, 0.13, 0.03);
    pen.disc(t.line, 0, 0.06, 0.022, 0.03);
  },
  // The puffer: a cactus
  (pen, t) => {
    pen.limb(t.green, [[-0.02, 0.1], [-0.2, 0.08], [-0.2, -0.08]], [0.05, 0.055, 0.05]);
    pen.limb(t.green, [[0.02, 0.02], [0.2, 0], [0.2, -0.16]], [0.05, 0.055, 0.05]);
    pen.limb(t.green, [[0, 0.16], [0, -0.17]], [0.095, 0.085]);
    for (const [x, y] of [[-0.04, -0.12], [0.04, -0.02], [-0.04, 0.07], [0.2, -0.1], [-0.2, 0]]) pen.line(pen.look.pale, 0.018, [x, y], [x, y + 0.045]);
    pen.ball(t.red, 0.02, -0.26, 0.05);
    pen.poly(t.brown, [[-0.17, 0.12], [0.17, 0.12], [0.12, 0.29], [-0.12, 0.29]]);
  },
  // The angelfish: the moon
  (pen, t) => {
    pen.form(t.gold, (c) => {
      c.arc(-0.02, 0, 0.27, 0.35 * Math.PI, 1.55 * Math.PI);
      c.quadraticCurveTo(-0.2, 0.02, 0.1, 0.24);
      c.closePath();
    });
    for (const [x, y, r] of [[0.2, -0.12, 0.09], [0.32, 0.12, 0.06], [0.1, 0.06, 0.05]]) pen.at(x, y, 1, (p) => p.poly(t.blue, star(r)));
  },
  // The clownfish: a red nose and a hat
  (pen, t) => {
    pen.poly(t.blue, [[-0.16, 0.0], [0.16, 0.0], [0.04, -0.3]]);
    for (const [x, y] of [[-0.05, -0.06], [0.06, -0.12]]) pen.disc(t.gold, x, y, 0.028);
    pen.ball(t.gold, 0.04, -0.3, 0.045);
    for (const s of [-1, 1]) for (const [x, y] of [[0.2, 0.02], [0.27, 0.1]]) pen.ball(t.green, s * x, y, 0.075);
    pen.ball(t.red, 0, 0.15, 0.13);
    pen.disc(pen.look.pale, -0.04, 0.11, 0.035);
  },
  // The swordfish: three doughnuts for one nose
  (pen, t) => {
    pen.limb(t.brown, [[-0.42, 0.02], [0.42, 0.02]], [0.026, 0.01]);
    [t.red, t.blue, t.gold].forEach((color, i) => {
      pen.form(color, (c) => {
        c.ellipse(-0.2 + i * 0.2, 0.02, 0.1, 0.2, 0, 0, TAU);
        c.ellipse(-0.2 + i * 0.2, 0.02, 0.03, 0.08, 0, TAU, 0, true);
      });
      for (const [x, y] of [[-0.05, -0.08], [0.05, -0.05], [0.03, 0.13]]) pen.disc(pen.look.pale, -0.2 + i * 0.2 + x, y, 0.016);
    });
  },
  // The catfish: a cat, of course
  (pen, t) => pen.at(0, 0.06, 0.26, (p) => beastHead(p, 'cat', t.gold, 'smile'), 0, false, 0.09),
  // The eel: socks
  (pen, t) => {
    ([[-0.18, t.red], [0.16, t.green]] as const).forEach(([x, color]) => pen.at(x, -0.02, 1, (p) => {
      const sock = (c: Ctx) => {
        c.moveTo(-0.09, -0.24);
        c.lineTo(0.07, -0.24);
        c.lineTo(0.08, 0.04);
        c.quadraticCurveTo(0.24, 0.08, 0.2, 0.2);
        c.quadraticCurveTo(0.02, 0.28, -0.08, 0.18);
        c.closePath();
      };
      p.form(color, sock);
      p.clip(sock, () => {
        for (const y of [-0.18, -0.06, 0.06]) p.flat(pen.look.pale, -0.2, y, 0.5, 0.05);
      });
    }));
  },
  // The anglerfish: the sun
  (pen, t) => {
    for (let i = 0; i < 10; i++) pen.poly(t.gold, [polar(0.17, i * 0.628 - 0.2), polar(0.3, i * 0.628), polar(0.17, i * 0.628 + 0.2)]);
    pen.ball(t.gold, 0, 0, 0.18);
    for (const s of [-1, 1]) pen.disc(t.line, s * 0.06, -0.02, 0.022, 0.03);
    pen.arc(t.line, 0.022, 0, 0.02, 0.07, 0.3, Math.PI - 0.3);
  },
  // The goldfish: a palace, larger than any bowl
  (pen, t) => {
    for (const [x, h] of [[-0.22, 0.3], [0.22, 0.3], [0, 0.42]]) {
      pen.box(x ? t.red : t.gold, x - 0.09, 0.26 - h, 0.18, h, 0.01);
      pen.poly(t.blue, [[x - 0.12, 0.26 - h], [x + 0.12, 0.26 - h], [x, 0.1 - h]]);
    }
    pen.box(t.gold, -0.22, 0.08, 0.44, 0.18, 0.01);
    pen.form(t.line, (c) => {
      c.moveTo(-0.06, 0.26);
      c.lineTo(-0.06, 0.18);
      c.arc(0, 0.18, 0.06, Math.PI, TAU);
      c.lineTo(0.06, 0.26);
    }, 0);
  },
  // The jellyfish: dry weather and an umbrella
  (pen, t) => {
    pen.line(t.line, 0.03, [0, -0.26], [0, 0.18]);
    pen.arc(t.line, 0.03, 0.05, 0.19, 0.05, 0, Math.PI);
    const roof = (c: Ctx) => {
      c.moveTo(-0.32, 0.02);
      c.bezierCurveTo(-0.28, -0.32, 0.28, -0.32, 0.32, 0.02);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.24 - i * 0.16, -0.06, 0.16 - i * 0.16, 0.02);
      c.closePath();
    };
    pen.form(t.red, roof);
    pen.clip(roof, () => {
      for (const x of [-0.24, 0.08]) pen.facet(pen.look.pale, [x, 0.06], [x + 0.16, 0.06], [0.02, -0.26], [-0.01, -0.26]);
    });
  },
  // The snail says only this much
  (pen, t) => {
    for (const x of [-0.2, 0, 0.2]) pen.disc(t.line, x, 0.02, 0.055);
  },
];

const cloud = (w: number, h: number) => (c: Ctx) => {
  c.moveTo(-w, 0);
  c.bezierCurveTo(-w, -h * 1.24, w, -h * 1.24, w, 0);
  c.bezierCurveTo(w, h * 1.24, -w, h * 1.24, -w, 0);
  c.closePath();
};

// ── Between the sleepers ─────────

const weed = (pen: Pen, tones: Tones, sway: number, high: number, kind: boolean) => {
  for (const [x, k] of [[-0.16, 0.72], [0.02, 1], [0.18, 0.56]]) {
    const top = -high * k;
    pen.limb(tones.weed, [[x, 0.06], [x + sway * 0.1, top * 0.35], [x - sway * 0.08, top * 0.7], [x + sway * 0.08, top]], kind ? [0.022, 0.022, 0.02, 0.012] : [0.05, 0.075, 0.06, 0.01]);
    if (kind) for (let i = 1; i < 6; i++) for (const s of [-1, 1]) pen.ball(tones.weed, x + s * 0.065 + Math.sin(i * 1.1) * sway * 0.05, (top * i) / 6, 0.06, 0.03, s * -0.5);
  }
};

const stone = (pen: Pen, tones: Tones, w: number) => {
  pen.form(tones.stone, (c) => traceSmooth(c, [[-w, 0.1], [-w * 0.8, -0.08], [-w * 0.2, -0.17], [w * 0.5, -0.12], [w, 0.08], [w * 0.3, 0.2], [-w * 0.6, 0.18]]));
  pen.limb(lerpColor(tones.stone, tones.paper, 0.2), [[-w * 0.6, -0.04], [-w * 0.1, -0.09]], [0.024, 0.02], 0);
};

const lamp = (pen: Pen, tones: Tones) => {
  for (const [r, a] of [[0.72, 0.1], [0.52, 0.14], [0.34, 0.2]]) pen.disc(withAlpha(tones.gold, a), 0, -0.36, r);
  pen.box(tones.brown, -0.14, -0.06, 0.28, 0.08, 0.03);
  pen.limb(tones.brown, [[0, -0.04], [0, -0.3]], [0.03, 0.03]);
  pen.form(tones.gold, (c) => {
    c.moveTo(-0.24, -0.26);
    c.bezierCurveTo(-0.24, -0.62, 0.24, -0.62, 0.24, -0.26);
    c.closePath();
  });
  for (const [x, y, r] of [[-0.1, -0.36, 0.04], [0.06, -0.44, 0.05], [0.13, -0.32, 0.03]]) pen.disc(tones.paper, x, y, r);
};

const starfish = (pen: Pen, tones: Tones, color: string) => {
  pen.at(0, -0.24, 1, (p) => {
    p.blob(color, star(0.27, 5, 0.5));
    for (const s of [-1, 1]) p.arc(distinct(color, [tones.line, tones.paper], 90), 0.02, s * 0.055, -0.02, 0.03, 0.1, Math.PI - 0.1);
    for (let i = 0; i < 5; i++) p.disc(tones.paper, ...polar(0.17, (i * 0.4 - 0.5) * Math.PI), 0.018);
  }, 0.2);
};

const ACROSS = 2.3;
const DOWN = 1.74;

// scheme-mode: semantic — the water is a deep blue or the darkest tone of the palette, fish and dreams take the foregrounds
export const sleepTalkingFish: PatternGenerator = {
  name: 'sleep-talking-fish',
  displayName: 'Sleep Talking Fish',
  description:
    'At night the aquarium sleeps under blankets and nightcaps, but it talks: the shark dreams of a rubber duck, the flounder counts sheep, two rays share one dream, and the snail on the glass knows it all.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fishSize = getParam(options, paramDefs, 'fishSize');
    const dreams = getParam(options, paramDefs, 'dreams');
    const night = getParam(options, paramDefs, 'night');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.325, 84) * fishSize;
    const [slideX, slideY, first, stride, hue, wave] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const colorAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = single ? [0.5, 0.66, 0.82].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const water = near(look, 222, mix(0.36, 0.16, night));
    const paper = lerpColor(pale, near(look, 48, 0.9), single ? 0 : 0.08);
    const tones: Tones = {
      water,
      paper,
      line: lerpColor(ink, water, 0.15),
      weed: near(look, 150, mix(0.5, 0.36, night)),
      stone: near(look, 240, mix(0.52, 0.4, night)),
      gold: near(look, 46, 0.78),
      red: near(look, 6, 0.52),
      blue: near(look, 212, 0.5),
      green: near(look, 140, 0.52),
      brown: near(look, 26, 0.4),
      cloths: colors.map((color, i) => toned(look, color, 0.6 + [0, 0.12, -0.04][i % 3])),
    };
    pen.flat(water, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const offY = (slideY - 0.5) * DOWN;
    const offX = (slideX - 0.5) * ACROSS;
    const step = pick([3, 5, 9, 11], stride);
    const [r0, r1] = [Math.floor((-halfY - offY - 1) / DOWN), Math.ceil((halfY - offY + 1) / DOWN)];
    // Broad slow waves of light
    for (let row = r0 * 2 - 1; row <= r1 * 2 + 1; row++) {
      const y = offY + row * DOWN * 0.5;
      const line = (by: number, back: boolean) => Array.from({ length: Math.ceil((halfX * 2) / 0.3) + 3 }, (_, i): Dot => {
        const x = back ? halfX + 0.4 - i * 0.3 : -halfX - 0.4 + i * 0.3;
        return [x, y + by + Math.sin(x * 0.9 + row * 1.9 + wave * TAU) * 0.14];
      });
      pen.facet(lerpColor(water, wrap(row, 2) ? near(look, 200, 0.6) : pale, 0.1), ...line(0, false), ...line(0.3, true));
    }
    const cells = (visit: (x: number, y: number, row: number, col: number) => void) => {
      for (let row = r0; row <= r1; row++) {
        const shift = offX + wrap(row, 2) * ACROSS * 0.5;
        for (let col = Math.floor((-halfX - shift) / ACROSS) - 1; col <= Math.ceil((halfX - shift) / ACROSS) + 1; col++) visit(shift + col * ACROSS, offY + row * DOWN, row, col);
      }
    };
    // What stands and lies between them
    cells((x, y, row, col) => {
      const [a, b, c, d] = rolls(placeAt(row, col, 1), 4);
      const [px, py] = [x + ACROSS * 0.5 - 0.06 + (a - 0.5) * 0.1, y + 0.7];
      if (px < -halfX - 0.9 || px > halfX + 0.9) return;
      const kind = wrap(col + row * 2 + Math.floor(first * 5), 5);
      pen.at(px, py, 1, (p) => {
        if (kind === 0) lamp(p, tones);
        else if (kind === 2) starfish(p, tones, tones.cloths[Math.floor(b * tones.cloths.length)]);
        else weed(p, tones, c < 0.5 ? -1 : 1, 0.62 + d * 0.3, kind === 3);
        stone(p, tones, 0.34 + b * 0.08);
      });
      for (const [k, dx, r] of [[0, 0.3, 0.05], [1, 0.38, 0.035], [2, 0.3, 0.025]]) pen.arc(lerpColor(water, pale, 0.5), 0.018, px + dx, py - 0.5 - k * 0.14 - c * 0.1, r, 0, TAU);
    });
    cells((x, y, row, col) => {
      if (x < -halfX - 1.3 || x > halfX + 1.3) return;
      const [, speaks, a, b] = rolls(placeAt(row, col), 4);
      const [c0, c1, c2, c3, c4] = rolls(colorAt(row, col), 5);
      const serial = wrap(col * step + row * 5 + Math.floor(first * FISH.length), FISH.length);
      const pool = tones.cloths;
      const start = Math.floor(hue * pool.length) + serial + row;
      const body = distinct(water, [pool[wrap(start, pool.length)], ...pool, pale], 90);
      const cover = distinct(body, [pool[wrap(start + 1 + Math.floor(c0 * 2), pool.length)], ...pool, pale, ink].filter((color) => contrastRatio(color, water) > 1.5).concat(pale), 90);
      const cap = distinct(body, [pool[wrap(start + 2 + Math.floor(c1 * 2), pool.length)], ...pool, cover, pale].filter((color) => contrastRatio(color, water) > 1.5).concat(pale), 80);
      const who: Sleeper = {
        body,
        mark: distinct(body, [c2 < 0.5 ? pale : deep(look, body, 0.5), deep(look, body, 0.6), pale], 70),
        belly: lerpColor(body, pale, 0.6),
        fin: deep(look, body, 0.26),
        cap,
        trim: distinct(cap, [c3 < 0.5 ? pale : pool[wrap(start + 3, pool.length)], pale, ink], 80),
        blanket: cover,
        print: distinct(cover, [pale, ...pool, ink], 90),
        kind: Math.floor(c4 * 4),
      };
      // Everybody in a row looks the same way, so that no balloon covers another
      const mirror = wrap(row, 2) === (stride < 0.5 ? 0 : 1);
      const s = mirror ? -1 : 1;
      pen.at(x - s * 0.32, y + 0.34 + (a - 0.5) * 0.06, 1.14, (p) => FISH[serial](p, who, tones), (b - 0.5) * 0.1, mirror);
      const mouth: Dot = [x + s * (serial === 2 ? 0.1 : 0.48), y + (serial === 2 ? 0.1 : 0.3)];
      const [bx, by] = [x + s * 0.6, y - 0.4];
      if (speaks < dreams) {
        pen.at(bx, by, 1, (p) => {
          const [w, h] = serial === 13 ? [0.42, 0.24] : [0.58, 0.4];
          const tip: Dot = [(mouth[0] - bx) * 0.86, mouth[1] - by - 0.06];
          const tail = (c: Ctx) => {
            c.moveTo(-s * 0.02 + tip[0] * 0.4 - 0.1, h * 0.7);
            c.quadraticCurveTo(tip[0] * 0.8 - 0.04, h * 1.1, ...tip);
            c.quadraticCurveTo(tip[0] * 0.8 + 0.12, h * 1.1, tip[0] * 0.4 + 0.14, h * 0.7);
            c.closePath();
          };
          p.form(paper, tail);
          p.form(paper, cloud(w, h));
          p.form(paper, tail, 0);
          p.at(0, 0.01, serial === 13 ? 1 : 1.08, (q) => DREAMS[serial](q, tones));
        });
      } else for (const [k, r] of [[0, 0.05], [1, 0.08], [2, 0.12]]) {
        const [bubbleX, bubbleY] = [mouth[0] + s * (0.1 + k * 0.05), mouth[1] - 0.16 - k * 0.22];
        pen.arc(lerpColor(water, pale, 0.7), 0.025, bubbleX, bubbleY, r, 0, TAU);
        pen.arc(pale, 0.02, bubbleX, bubbleY, r * 0.6, Math.PI, Math.PI * 1.5);
      }
    });
    ctx.restore();
  },
};
