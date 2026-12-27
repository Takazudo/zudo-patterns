import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'gooseSize', label: 'Goose Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lineTurns', label: 'Line Turns', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'clouds', label: 'Clouds', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Paint = string | CanvasGradient;
type Trace = (ctx: Ctx) => void;
type Dot = readonly [number, number];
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
  form(color: Paint, trace: Trace, rim = this.rim, edge?: string) {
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
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim, edge);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
      edge,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number, edge?: string) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim, edge);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number, edge?: string) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim, edge);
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
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim, edge?: string) {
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
    if (rim > 0) paint(edge ?? deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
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
  stroke(color: string, width: number, trace: Trace) {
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
  clip(trace: Trace, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
    draw();
    ctx.restore();
  }
}

// ── Tones ─────────

/** The colours a scene is painted with: palette colours near a hue, or steps of the single one */
function huesOf(look: Look) {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const tone = (hue: number, level: number, mono: number) => (single ? by(mono) : near(look, hue, level));
  const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
  const brown = single ? by(0.32) : lerpColor(near(look, 24, 0.36), ink, 0.12);
  return {
    white,
    line: lerpColor(ink, tone(20, 0.2, 0.1), 0.25),
    red: tone(4, 0.5, 0.42),
    orange: single ? by(0.66) : lerpColor(near(look, 8, 0.54), near(look, 46, 0.72), 0.5),
    gold: tone(44, 0.7, 0.78),
    green: tone(152, 0.42, 0.36),
    leaf: tone(130, 0.54, 0.54),
    blue: tone(212, 0.4, 0.28),
    sky: lerpColor(tone(205, 0.72, 0.84), white, single ? 0 : 0.2),
    plum: tone(310, 0.42, 0.48),
    rose: tone(352, 0.7, 0.72),
    brown,
    sand: lerpColor(tone(38, 0.8, 0.88), white, single ? 0 : 0.3),
    grey: by(0.56),
    dark: lerpColor(ink, brown, 0.22),
  };
}
type Hues = ReturnType<typeof huesOf>;

// ── Small animals ─────────

/** The places of a row that can show: a thing at `i * step + shift` reaches `before` to the one side and `after` to the other */
function places(half: number, step: number, shift: number, before = step, after = before): number[] {
  const first = Math.ceil((-half - after - shift) / step);
  const count = Math.floor((half + before - shift) / step) - first + 1;
  return Array.from({ length: Math.max(0, count) }, (_, i) => first + i);
}
/** The entry at an index that can be negative or too large */
const ring = <T,>(list: readonly T[], index: number): T => list[wrap(Math.floor(index), list.length)];

// ── Geese ─────────

interface Goose {
  coat: string;
  wing: string;
  cap: string;
  lens: string;
  scarf: string;
  /** Wings up or down */
  up: boolean;
  mood: 'keen' | 'proud' | 'slow' | 'shock';
}
/** Flies to the right; the tail is at (0, 0) and the bill at about (1, -0.2) */
function goose(pen: Pen, { line, white, orange, gold, rose, grey }: Hues, g: Goose) {
  const { coat, wing } = g;
  const shade = lerpColor(coat, line, 0.16);
  const feathers = (tone: string, dx: number, high: number) => {
    const way = g.up ? -1 : 1;
    pen.blob(tone, [[0.3 + dx, -0.08], [0.24 + dx, way * high * 0.55 - 0.06], [0.08 + dx, way * high - 0.04], [0.2 + dx, way * high * 0.98 - 0.02], [0.32 + dx, way * high * 0.86], [0.42 + dx, way * high * 0.66], [0.53 + dx, way * high * 0.4], [0.54 + dx, -0.06]]);
  };
  feathers(lerpColor(wing, line, 0.25), 0.1, 0.38);
  // Feet folded back
  for (const y of [0.05, 0.085]) pen.poly(orange, [[0.14, y - 0.01], [0.0, y + 0.0], [-0.03, y + 0.045], [0.05, y + 0.035]]);
  // Tail with the smoke pipe
  pen.poly(shade, [[0.12, -0.1], [-0.05, -0.12], [-0.02, -0.03], [0.12, 0.03]]);
  pen.blob(coat, [[0.04, -0.07], [0.22, -0.16], [0.44, -0.16], [0.6, -0.08], [0.56, 0.04], [0.36, 0.1], [0.16, 0.06]]);
  pen.box(grey, -0.04, -0.015, 0.2, 0.05, 0.02);
  pen.limb(coat, [[0.5, -0.04], [0.68, -0.09], [0.84, -0.17]], [0.1, 0.058, 0.055]);
  // A scarf that means business
  pen.limb(g.scarf, [[0.61, -0.14], [0.66, -0.01]], [0.034, 0.034]);
  pen.limb(g.scarf, [[0.6, -0.12], [0.46, -0.2], [0.36, -0.17]], [0.026, 0.03, 0.036]);
  feathers(wing, -0.02, 0.44);
  for (const [a, b] of [[0.16, 0.8], [0.28, 0.7], [0.39, 0.5]]) pen.line(lerpColor(wing, line, 0.35), 0.012, [a, (g.up ? -1 : 1) * 0.44 * b], [a + 0.05, (g.up ? -1 : 1) * 0.44 * b * 0.55]);
  pen.at(0.86, -0.2, 1, (p) => {
    // Bill
    if (g.mood === 'shock') {
      p.poly(orange, [[0.07, -0.05], [0.2, -0.045], [0.19, -0.015], [0.08, 0.0]]);
      p.poly(orange, [[0.06, 0.02], [0.17, 0.065], [0.15, 0.085], [0.04, 0.06]]);
    } else {
      p.poly(orange, [[0.07, -0.04], [0.21, 0.01], [0.2, 0.04], [0.06, 0.05]]);
      p.line(line, 0.011, [0.085, 0.012], [0.19, 0.025]);
    }
    p.ball(coat, 0, 0, 0.1, 0.092);
    // Leather cap and goggles
    p.form(g.cap, (c) => {
      c.arc(-0.005, -0.012, 0.108, Math.PI * 0.86, Math.PI * 1.92);
      c.quadraticCurveTo(0, -0.045, -0.04, 0.0);
      c.lineTo(-0.045, 0.085);
      c.closePath();
    });
    p.line(line, 0.02, [-0.105, -0.03], [0.02, -0.03]);
    p.ball(gold, 0.045, -0.025, 0.052, 0.05);
    p.ball(g.lens, 0.047, -0.025, 0.037, 0.035, 0, 0);
    if (g.mood === 'slow') p.arc(line, 0.014, 0.05, -0.034, 0.022, 0.2, Math.PI - 0.2);
    else if (g.mood === 'proud') p.arc(line, 0.014, 0.05, -0.015, 0.022, Math.PI + 0.2, TAU - 0.2);
    else p.disc(line, 0.058, -0.022, 0.016, 0.018);
    p.disc(rose, 0.0, 0.045, 0.022, 0.015);
    p.disc(white, 0.032, -0.04, 0.009);
  });
}
/** A cloud with a face, about 1 wide, middle at the origin */
function cloud(pen: Pen, { line, rose }: Hues, color: string, low: string, mood: number) {
  const bumps: readonly (readonly [number, number, number])[] = [[-0.36, 0.05, 0.13], [-0.2, -0.09, 0.17], [0.04, -0.15, 0.21], [0.25, -0.05, 0.16], [0.4, 0.07, 0.11]];
  for (const [x, y, r] of bumps) pen.ball(color, x, y, r);
  pen.box(color, -0.47, 0.03, 0.96, 0.15, 0.075);
  for (const [x, y, r] of bumps) pen.disc(color, x, y, r * 0.93);
  pen.flat(color, -0.38, -0.02, 0.78, 0.13);
  pen.flat(low, -0.4, 0.125, 0.82, 0.04, 0.02);
  for (const s of [-1, 1]) {
    if (mood === 0) {
      pen.stroke(line, 0.016, (c) => c.arc(0.02 + s * 0.085, -0.04, 0.056, 0, TAU));
      pen.disc(line, 0.03 + s * 0.085, -0.035, 0.02);
    } else if (mood === 1) pen.arc(line, 0.018, 0.02 + s * 0.08, -0.045, 0.034, 0.2, Math.PI - 0.2);
    else pen.arc(line, 0.018, 0.02 + s * 0.08, -0.025, 0.034, Math.PI + 0.2, TAU - 0.2);
    pen.disc(rose, 0.02 + s * 0.16, 0.03, 0.034, 0.022);
  }
  if (mood === 0) {
    pen.line(line, 0.016, [-0.01, -0.045], [0.05, -0.045]);
    pen.arc(line, 0.016, 0.02, 0.085, 0.032, Math.PI + 0.3, TAU - 0.3);
  } else pen.arc(line, 0.016, 0.02, 0.02, 0.04, 0.2, Math.PI - 0.2);
}

/** What has been written so far, from the tail (0, 0) to the left */
function curls(kind: number, long: number, turns: number): Dot[] {
  const n = 72;
  if (kind === 0) {
    // Loops above the line
    const loops = Math.max(1, Math.round(turns * 3 * long));
    const count = 16 * loops + 8;
    return Array.from({ length: count + 1 }, (_, i) => {
      const t = i / count;
      const angle = t * loops * TAU;
      const r = 0.1 + 0.07 * turns;
      return [-t * long + Math.sin(angle) * r * 1.25, -(1 - Math.cos(angle)) * r + 0.06 * Math.sin(t * 5)];
    });
  }
  if (kind === 1) return Array.from({ length: n + 1 }, (_, i) => {
    // Waves that grow
    const t = i / n;
    return [-t * long, Math.sin(t * TAU * (2.6 + turns * 2.8)) * (0.05 + 0.17 * turns * Math.sin(Math.PI * (0.12 + t * 0.8)))];
  });
  if (kind === 2) return Array.from({ length: n + 1 }, (_, i) => {
    // Straight, and then a snail shell
    const t = i / n;
    const way = 1 - t;
    if (t < 0.3) return [-(t / 0.3) * (long - 0.36), 0.36 * (t / 0.3) ** 2 * (3 - (2 * t) / 0.3)];
    const spin = ((t - 0.3) / 0.7) * TAU * (0.8 + turns * 1.6);
    const r = 0.36 * (way / 0.7) ** 0.8 + 0.02;
    return [-(long - 0.36) - Math.sin(spin) * r, Math.cos(spin) * r];
  });
  // A spring of round loops that hang below the line and shrink
  const loops = 5 + Math.round(turns * 3);
  const count = 16 * loops;
  return Array.from({ length: count + 1 }, (_, i) => {
    const t = i / count;
    const angle = t * loops * TAU;
    const r = (0.13 + 0.05 * turns) * (1 - t * 0.6);
    return [-t * long + Math.sin(angle) * r, (1 - Math.cos(angle)) * r];
  });
}

// scheme-mode: semantic — bg tints the sky, foregrounds for smoke, caps and goggles
export const skywritingGooseSchool: PatternGenerator = {
  name: 'skywriting-goose-school',
  displayName: 'Skywriting Goose School',
  description:
    'The geese learn to write in the sky and only know curls so far. One has dotted an i without a letter, for one the smoke comes out of the wrong end, a cloud corrects, and the slowest writes the longest line.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const gooseSize = getParam(options, paramDefs, 'gooseSize');
    const lineTurns = getParam(options, paramDefs, 'lineTurns');
    const clouds = getParam(options, paramDefs, 'clouds');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const { white, line, red, orange, gold, green, blue, sky, plum, rose, brown, sand, grey } = hues;
    const by = (level: number) => lerpColor(ink, pale, level);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.275, 76);
    const first = rolls(forkRand(rand), 8);
    const cellAt = forkPlaces(rand);
    const extraAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.0, 0.98];
    const [offX, offY] = [(first[0] - 0.5) * across, (first[1] - 0.5) * down];
    const base = single ? by(night ? 0.14 : 0.58) : lerpColor(lerpColor(sky, blue, 0.42), ink, night ? 0.55 : 0.02);
    const skies = [base, single ? lerpColor(base, white, night ? 0.07 : 0.17) : night ? lerpColor(base, plum, 0.3) : lerpColor(lerpColor(rose, white, 0.42), base, 0.14), lerpColor(base, single ? ink : blue, 0.16)];
    const smokes = single ? [by(1), by(0.86)] : [white, red, white, gold, white, rose, lerpColor(orange, white, 0.1)];
    const caps = single ? [by(0.1), by(0.4)] : [brown, red, green, plum, orange];

    const bandOf = (row: number) => skies[wrap(row, 3)];
    pen.flat(base, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const rows = places(halfY, down, offY, 1.3, 1.1);
    for (const row of rows) {
      const y = row * down + offY - down * 0.5;
      pen.form(bandOf(row), (c) => {
        c.moveTo(-halfX - 0.2, y + down * 1.4);
        for (let k = Math.floor(-halfX / 0.2) - 1, x = k * 0.2; x < halfX + 0.4; k++, x = k * 0.2) c.lineTo(x, y + Math.sin(x * 1.1 + row * 1.7 + first[2] * 6) * 0.07);
        c.lineTo(halfX + 0.4, y + down * 1.4);
        c.closePath();
      }, 0);
    }
    const kindOf = (row: number, col: number) => wrap(col * 3 + row * 4 + Math.floor(first[3] * 7), 7);
    const spots = rows.flatMap((row) => {
      const shift = offX + wrap(row * 2, 5) * across * 0.2;
      return places(halfX, across, shift, 1.6, 3.6).map((col) => ({ row, col, x: shift + col * across, y: row * down + offY }));
    });
    // Lines first, each with a gap of sky round it
    const written = spots.map(({ row, col, x, y }) => {
      const own = rolls(cellAt(row, col), 9);
      const kind = kindOf(row, col);
      const tilt = -0.05 - own[0] * 0.12;
      const color = distinct(base, [ring(smokes, col * 2 + row * 3 + own[1] * 2), pale, ink], 60);
      const slow = kind === 6;
      const wrong = kind === 4;
      const dotted = kind === 2;
      const long = slow ? 2.9 : 1.05 + own[2] * 0.22;
      const points: readonly Dot[] = dotted ? [] : wrong ? [[0, 0], [0.18, 0.05], [0.36, -0.01], [0.4, -0.18], [0.24, -0.25], [0.14, -0.14], [0.26, -0.03], [0.5, -0.06], [0.62, -0.24], [0.5, -0.42], [0.28, -0.44]] : curls(slow ? 0 : wrap(kind + col + row, 4), long, lineTurns);
      return { row, col, x, y, own, kind, tilt, color, slow, wrong, dotted, points };
    });
    // The longest lie at the bottom
    for (const { x, y, tilt, color, wrong, points, row } of [...written].sort((a, b) => Number(b.slow) - Number(a.slow))) {
      if (points.length === 0) continue;
      pen.at(x + (wrong ? 0.8 * gooseSize : 0), y + (wrong ? -0.3 * gooseSize : 0), 1, (p) => {
        const wide = 0.085;
        p.curve(bandOf(row), wide + 0.075, points);
        p.curve(lerpColor(color, line, 0.55), wide + 0.026, points);
        p.curve(color, wide, points);
        if (unit > 40) p.curve(lerpColor(color, white, 0.45), wide * 0.26, points.map(([a, b]): Dot => [a, b - wide * 0.2]));
        // It frays where it is old
        const [ex, ey] = points[points.length - 1];
        for (const [a, b, r] of [[0, 0, 0.085], [-0.1, -0.05, 0.062], [-0.07, 0.07, 0.05]]) p.ball(color, ex + a, ey + b, r);
        for (const [a, b, r] of [[-0.21, 0.02, 0.026], [-0.18, -0.12, 0.018]]) p.disc(color, ex + a, ey + b, r);
      }, tilt);
    }
    // Teachers
    const spotsWithClouds = spots.filter(({ row, col }) => rolls(extraAt(row, col), 1)[0] < clouds && wrap(col + row, 2) === 0);
    for (const { row, col, x, y } of spotsWithClouds) {
      const own = rolls(cellAt(row, col, 1), 4);
      const mood = wrap(col * 2 + row + Math.floor(first[4] * 3), 3);
      const color = distinct(base, [lerpColor(white, sky, single ? 0 : 0.12), pale], 40);
      pen.at(x + 1.18, y + 0.38, 0.92, (p) => {
        cloud(p, hues, color, lerpColor(color, blue, 0.25), mood);
        const wood = single ? by(0.72) : gold;
        if (mood === 0) {
          // Two mistakes, underlined
          p.limb(color, [[0.4, 0.06], [0.52, -0.04]], [0.05, 0.045]);
          p.at(0.52, -0.05, 1, (q) => {
            q.poly(red, [[-0.025, 0.12], [0.025, 0.12], [0.025, -0.16], [-0.025, -0.16]]);
            q.poly(sand, [[-0.025, -0.16], [0.025, -0.16], [0, -0.23]]);
            q.disc(line, 0, -0.215, 0.012);
          }, 0.4);
        } else if (mood === 1) {
          // A ruler, for curls
          p.at(0.05, 0.26, 1, (q) => {
            q.box(wood, -0.44, -0.05, 0.88, 0.11, 0.012);
            for (let i = 0; i < 11; i++) q.line(line, 0.012, [-0.4 + i * 0.08, -0.05], [-0.4 + i * 0.08, i % 5 ? -0.015 : 0.015]);
          }, -0.06);
          for (const s of [-1, 1]) p.ball(color, s * 0.3, 0.2, 0.055, 0.045);
        } else {
          p.at(0.42, -0.2, 1, (q) => {
            q.line(line, 0.022, [0, 0.14], [0, -0.02]);
            q.ball(red, 0, -0.06, 0.085);
            q.line(white, 0.026, [-0.035, -0.06], [-0.01, -0.03], [0.04, -0.1]);
          }, 0.2);
        }
      }, 0, own[0] < 0.5);
    }
    for (const { row, col, x, y, own, kind, tilt, color, slow, wrong, dotted } of written) {
      const coat = distinct(bandOf(row), [ring(single ? [by(1), by(0.82)] : [white, lerpColor(sand, white, 0.4), lerpColor(grey, white, 0.5)], col + row + own[5] * 2), pale, ink], 50);
      const cap = distinct(coat, [ring(caps, col + row * 2 + own[6] * 3), ink], 80);
      if (dotted) {
        // The dot of an i, without the letter
        const r = 0.13;
        pen.ball(bandOf(row), x + 0.42, y + 0.52, r + 0.05, r + 0.05, 0, 0);
        for (const [a, b] of [[-0.07, 0.03], [0.07, 0.03], [0, -0.06], [0, 0.07]]) pen.ball(color, x + 0.42 + a, y + 0.5 + b, r * 0.72);
        pen.disc(color, x + 0.42, y + 0.52, r * 0.8);
        for (const [a, b] of [[-0.24, -0.14], [-0.3, 0.02], [0.26, -0.14], [0.31, 0.02]]) pen.line(color, 0.024, [x + 0.42 + a * 0.85, y + 0.52 + b * 0.85], [x + 0.42 + a * 1.15, y + 0.52 + b * 1.15]);
      }
      pen.at(x, y, 0.84 * gooseSize, (p) => {
        goose(p, hues, {
          coat,
          wing: distinct(coat, [ring(single ? [by(0.6), by(0.5)] : [lerpColor(grey, white, 0.3), lerpColor(brown, sand, 0.5), lerpColor(blue, white, 0.4)], col + row * 2 + own[7] * 3), grey], 40),
          cap,
          lens: lerpColor(sky, white, 0.4),
          scarf: distinct(coat, [ring(single ? [by(0.3)] : [red, gold, blue, green, plum], col * 2 + row + own[8] * 5), ink], 80),
          up: slow || wrong || wrap(col + row, 2) === 0,
          mood: wrong ? 'shock' : slow ? 'slow' : dotted || kind === 1 ? 'proud' : 'keen',
        });
        if (slow) {
          // Has brought something to eat
          p.line(line, 0.02, [0.36, 0.08], [0.36, 0.2]);
          p.box(brown, 0.25, 0.19, 0.22, 0.13, 0.03);
          p.flat(gold, 0.25, 0.235, 0.22, 0.03);
        }
      }, tilt - (dotted ? 0.12 : 0));
    }
    ctx.restore();
  },
};
