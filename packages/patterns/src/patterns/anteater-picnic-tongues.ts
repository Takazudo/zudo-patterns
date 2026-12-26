import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'animalSize', label: 'Animal Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tongueCurves', label: 'Tongue Curves', min: 1, max: 4, step: 1, defaultValue: 2 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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
const brightsOf = ({ red, gold, blue, green, plum, orange }: Hues) => [red, gold, blue, green, plum, orange];
/** Bold cloth: fills the area and is cut off by a clip around it */
function weave(pen: Pen, kind: number, [mark, extra]: readonly [string, string], [x0, y0, x1, y1]: readonly [number, number, number, number], step: number) {
  const { ctx } = pen;
  const size = Math.max(step, 7.5 / pen.pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / size) + 1, Math.ceil((y1 - y0) / size) + 1];
  const grid = (color: string, draw: (x: number, y: number, i: number, j: number) => void) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) draw(x0 + (i + (j % 2) * 0.5) * size, y0 + j * size, i, j);
    ctx.fill();
  };
  const dot = (x: number, y: number, r: number) => {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  };
  if (kind === 0) for (let j = 0; j < rows; j++) pen.flat(j % 2 ? mark : extra, x0, y0 + j * size, x1 - x0, size * 0.5);
  else if (kind === 1) {
    grid(mark, (x, y) => dot(x, y, size * 0.27));
    grid(extra, (x, y) => dot(x, y, size * 0.11));
  } else if (kind === 2) {
    for (let i = 0; i < cols; i++) pen.flat(mark, x0 + i * size, y0, size * 0.42, y1 - y0);
    for (let i = 0; i < cols; i++) pen.flat(extra, x0 + (i + 0.62) * size, y0, size * 0.14, y1 - y0);
  } else if (kind === 3) for (const [k, color] of [mark, extra].entries()) pen.stroke(color, size * 0.24, (c) => {
    for (let j = k * 0.5; j < rows; j++) for (let i = 0; i <= cols * 2; i++) {
      const [x, y] = [x0 + (i * size) / 2, y0 + (j + (i % 2) * 0.4) * size];
      if (i) c.lineTo(x, y);
      else c.moveTo(x, y);
    }
  });
  else if (kind === 4) {
    const rhomb = (r: number) => (x: number, y: number) => {
      ctx.moveTo(x, y - r);
      ctx.lineTo(x + r, y);
      ctx.lineTo(x, y + r);
      ctx.lineTo(x - r, y);
    };
    grid(mark, rhomb(size * 0.48));
    grid(extra, rhomb(size * 0.2));
  } else if (kind === 5) {
    grid(mark, (x, y, _, j) => j % 2 === 0 && ctx.rect(x, y, size * 0.5, size * 0.5));
    grid(mark, (x, y, _, j) => j % 2 === 1 && ctx.rect(x, y - size * 0.5, size * 0.5, size * 0.5));
    grid(extra, (x, y, i, j) => (i + j) % 2 === 0 && dot(x + size * 0.25, y + size * 0.75, size * 0.1));
  } else {
    grid(mark, (x, y) => {
      for (let n = 0; n < 5; n++) dot(...polar(size * 0.2, n * 1.257, x, y), size * 0.13);
    });
    grid(extra, (x, y) => dot(x, y, size * 0.11));
  }
}
interface Hide {
  fur: string;
  dark: string;
  pale: string;
  tail: string;
  design: number;
  mood: number;
  scarf: string | undefined;
}
/** Sits on y = 0 and looks to the right; the mouth is at (0.71, -0.36) */
function anteater(pen: Pen, hues: Hues, h: Hide) {
  const { white, line, rose } = hues;
  const { fur, dark, pale, tail } = h;
  const fine = pen.pixel > 60;
  // The tail stands like a plume
  const plume: Trace = (c) => traceSmooth(c, [[-0.2, -0.04], [-0.42, -0.02], [-0.62, -0.18], [-0.74, -0.48], [-0.66, -0.78], [-0.5, -0.84], [-0.54, -0.62], [-0.38, -0.7], [-0.4, -0.46], [-0.26, -0.44], [-0.22, -0.26]]);
  pen.form(tail, plume);
  pen.clip(plume, () => {
    for (let i = 0; i < 7; i++) pen.curve(i % 2 ? dark : pale, 0.036, [[-0.2, -0.1 - i * 0.02], [-0.42 - i * 0.01, -0.12 - i * 0.05], [-0.62 + i * 0.03, -0.32 - i * 0.1]]);
  });
  // Body
  const body: Trace = (c) => traceSmooth(c, [[-0.32, -0.12], [-0.3, -0.36], [-0.12, -0.56], [0.1, -0.64], [0.22, -0.52], [0.24, -0.26], [0.2, -0.02], [-0.18, 0.0]]);
  pen.form(fur, body);
  pen.clip(body, () => {
    // One bold stripe from the shoulder, and a design of its own behind it
    if (h.design === 1) for (let i = 0; i < 4; i++) pen.line(dark, 0.045, [-0.34 + i * 0.1, 0.02], [-0.24 + i * 0.1, -0.5]);
    else if (h.design === 2) for (const [x, y] of [[-0.22, -0.32], [-0.12, -0.18], [-0.24, -0.12], [-0.08, -0.42], [-0.02, -0.06]]) pen.disc(pale, x, y, 0.045);
    else if (h.design === 3) for (let i = 0; i < 4; i++) pen.line(pale, 0.03, [-0.4, -0.08 - i * 0.12], [-0.2, -0.14 - i * 0.12], [-0.06, -0.08 - i * 0.12], [0.06, -0.14 - i * 0.12]);
    pen.poly(pale, [[0.3, -0.66], [0.12, -0.7], [-0.22, -0.02], [0.02, 0.02], [0.3, -0.3]], 0);
    pen.poly(dark, [[0.24, -0.72], [0.17, -0.64], [-0.13, -0.02], [-0.03, 0.02], [0.3, -0.42]], 0);
  });
  // Legs
  pen.limb(fur, [[-0.12, -0.12], [0.12, -0.14], [0.2, -0.03]], [0.1, 0.08, 0.055]);
  pen.limb(dark, [[0.2, -0.03], [0.3, -0.02]], [0.052, 0.04]);
  if (fine) for (const y of [-0.045, -0.015, 0.012]) pen.line(white, 0.018, [0.31, y], [0.36, y - 0.01]);
  // Neck, head and the very long nose
  pen.limb(fur, [[0.08, -0.5], [0.2, -0.62], [0.32, -0.62], [0.52, -0.47], [0.71, -0.365]], [0.12, 0.105, 0.09, 0.055, 0.03]);
  pen.disc(line, 0.735, -0.36, 0.024);
  pen.ball(pale, 0.19, -0.72, 0.045, 0.055, -0.4);
  pen.disc(rose, 0.19, -0.72, 0.022, 0.03, -0.4);
  if (h.mood < 0.35) pen.arc(distinct(fur, [line, white], 90), 0.018, 0.35, -0.625, 0.034, Math.PI + 0.1, TAU - 0.1);
  else {
    pen.ball(white, 0.35, -0.635, 0.04, 0.042, 0, 0.012, line);
    pen.disc(line, h.mood > 0.8 ? 0.34 : 0.362, -0.63, 0.021);
  }
  if (h.scarf) pen.limb(h.scarf, [[0.08, -0.6], [0.17, -0.48], [0.25, -0.44]], [0.038]);
  // The arm holds a fork, or wants to
  pen.limb(fur, [[0.1, -0.4], [0.22, -0.28], [0.36, -0.32]], [0.065, 0.055, 0.042]);
  if (fine) for (const [dx, dy] of [[0.045, -0.035], [0.055, -0.005], [0.045, 0.022]]) pen.line(white, 0.018, [0.385, -0.325 + dy * 0.5], [0.385 + dx, -0.325 + dy]);
}

/** A big ant with a plate, on y = 0, walks to the right */
function ant(pen: Pen, color: string, line: string, white: string, dish: string | undefined, food: string) {
  for (const [x, dx] of [[-0.1, -0.08], [0, 0.0], [0.09, 0.07]]) pen.line(color, 0.026, [x, -0.13], [x + dx * 0.6, -0.08], [x + dx, 0]);
  pen.disc(color, -0.17, -0.17, 0.1, 0.075, 0.2);
  pen.disc(color, 0, -0.14, 0.062, 0.05);
  pen.disc(color, 0.13, -0.2, 0.078);
  for (const dx of [0.04, 0.1]) pen.line(color, 0.018, [0.15, -0.26], [0.15 + dx, -0.36]);
  pen.disc(white, 0.155, -0.215, 0.026);
  pen.disc(line, 0.162, -0.212, 0.013);
  if (!dish) return;
  for (const x of [-0.05, 0.05]) pen.line(color, 0.02, [x, -0.16], [x - 0.02, -0.32]);
  pen.disc(food, -0.02, -0.4, 0.085, 0.075);
  pen.ball(dish, -0.02, -0.35, 0.15, 0.032, 0, 0.012, line);
}

type Treat = (pen: Pen, hues: Hues, cloth: string) => void;
/** Everything stands on y = 0; a tongue ends at (0, -0.2) */
const TREATS: readonly Treat[] = [
  (p, { white, gold, line }, cloth) => { // A cup
    p.box(cloth, -0.1, -0.18, 0.2, 0.18, [0.02, 0.02, 0.07, 0.07]);
    p.arc(cloth, 0.03, 0.11, -0.1, 0.045, -Math.PI / 2, Math.PI / 2);
    p.disc(gold, 0, -0.18, 0.09, 0.025);
    for (const x of [-0.05, 0.05]) p.disc(white, x, -0.09, 0.02);
    p.line(line, 0.01, [-0.13, 0], [0.13, 0]);
  },
  (p, { rose, sand, red, white }) => { // The cake is made of sand
    p.poly(sand, [[-0.17, 0], [-0.13, -0.13], [0.13, -0.13], [0.17, 0]]);
    p.poly(sand, [[-0.1, -0.13], [-0.075, -0.23], [0.075, -0.23], [0.1, -0.13]]);
    for (const [x, y] of [[-0.09, -0.05], [0.0, -0.08], [0.09, -0.04], [0.02, -0.18], [-0.03, -0.03]]) p.disc(rose, x, y, 0.012);
    p.line(white, 0.018, [0, -0.23], [0, -0.38]);
    p.poly(red, [[0, -0.38], [0.11, -0.34], [0, -0.3]], 0.008);
  },
  (p, { gold, red, white, line }, cloth) => { // A pot of honey
    p.blob(cloth, [[-0.1, -0.17], [-0.14, -0.09], [-0.1, 0], [0.1, 0], [0.14, -0.09], [0.1, -0.17]]);
    p.box(white, -0.115, -0.21, 0.23, 0.05, 0.02);
    p.limb(gold, [[0.04, -0.2], [0.045, -0.1]], [0.03, 0.035], 0.01);
    p.disc(red, -0.05, -0.09, 0.024);
    p.disc(line, -0.05, -0.09, 0.008);
  },
  (p, { green, leaf, white, gold }, cloth) => { // A flower that only wanted to watch
    p.limb(green, [[0, 0], [0.015, -0.1], [0, -0.2]], [0.014]);
    for (const s of [-1, 1]) p.limb(leaf, [[0, -0.03], [s * 0.09, -0.1]], [0.02, 0.008], 0.008);
    for (let i = 0; i < 7; i++) p.ball(i % 2 ? white : cloth, ...polar(0.075, i * 0.898, 0, -0.24), 0.045, undefined, 0, 0.01);
    p.ball(gold, 0, -0.24, 0.045);
  },
  (p, { red, green, line }) => { // A slice of melon
    p.form(green, (c) => {
      c.arc(0, -0.2, 0.2, 0, Math.PI);
      c.closePath();
    });
    p.form(red, (c) => {
      c.arc(0, -0.2, 0.155, 0, Math.PI);
      c.closePath();
    }, 0);
    for (const [x, y] of [[-0.08, -0.15], [0, -0.1], [0.08, -0.15], [0, -0.17]]) p.disc(line, x, y, 0.012, 0.018);
  },
];

// scheme-mode: semantic — bg tints the grass, foregrounds for fur, blankets and tongues
export const anteaterPicnicTongues: PatternGenerator = {
  name: 'anteater-picnic-tongues',
  displayName: 'Anteater Picnic Tongues',
  description:
    'The anteaters have a picnic and the ants have been invited, which is a misunderstanding. One tongue reaches the next blanket, two share a noodle, a small one has a knot in it, and the cake is made of sand.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const animalSize = getParam(options, paramDefs, 'animalSize');
    const tongueCurves = Math.round(getParam(options, paramDefs, 'tongueCurves'));
    const guests = getParam(options, paramDefs, 'guests');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const { white, line, red, gold, green, leaf, blue, brown, sand, grey, rose, orange, plum } = hues;
    const brights = brightsOf(hues);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.315, 72);
    const [slideX, slideY, firstFur, firstCloth, firstTreat] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const grassAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.015);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.66, 0.98];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const meadow = night ? lerpColor(bg, single ? pale : green, 0.24) : lerpColor(lerpColor(leaf, white, single ? 0.6 : 0.55), bg, 0.2);
    const blade = lerpColor(meadow, single ? (night ? pale : ink) : green, 0.36);
    pen.flat(meadow, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const tongue = distinct(meadow, [single ? lerpColor(ink, pale, night ? 0.85 : 0.12) : lerpColor(red, rose, 0.45), red, night ? pale : ink], 70);
    const furs = single ? [[0.62, 0.18, 0.95], [0.4, 0.95, 0.7], [0.82, 0.25, 0.98]].map((set) => set.map((k) => lerpColor(ink, pale, k))) : [[lerpColor(grey, brown, 0.3), line, white], [lerpColor(brown, orange, 0.25), lerpColor(brown, line, 0.55), sand], [lerpColor(blue, grey, 0.45), lerpColor(blue, line, 0.6), white], [lerpColor(sand, orange, 0.3), brown, white], [lerpColor(plum, grey, 0.45), lerpColor(plum, line, 0.6), lerpColor(rose, white, 0.6)]];
    const antInk = distinct(meadow, [single && night ? white : line, white], 100);

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 1.0 < halfY; row++) {
      const base = row * down + offY + 0.42;
      if (base < -halfY - 0.4) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const cols = Array.from({ length: Math.ceil((halfX * 2) / across) + 4 }, (_, i) => from + i);
      for (const col of cols) for (let k = 0; k < 7; k++) {
        const [a, b, c] = rolls(grassAt(row, col, k), 3);
        const [x, y] = [shift + (col + a) * across, base - b * down];
        pen.stroke(blade, 0.018, (t) => {
          for (const d of [-0.05, 0, 0.05]) {
            t.moveTo(x + d * 0.3, y);
            t.quadraticCurveTo(x + d * 0.6, y - 0.05, x + d * 1.4, y - 0.08 - (d === 0 ? 0.04 : 0));
          }
        });
        if (c < 0.3) {
          for (let i = 0; i < 5; i++) pen.disc(white, ...polar(0.028, i * 1.257, x + 0.12, y - 0.04), 0.02);
          pen.disc(gold, x + 0.12, y - 0.04, 0.016);
        }
      }
    }
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 1.0 < halfY; row++) {
      const base = row * down + offY + 0.42;
      if (base < -halfY - 0.4) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const flip = wrap(row, 2) === 1;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const cols = Array.from({ length: Math.ceil((halfX * 2) / across) + 4 }, (_, i) => from + i);
      // Blankets
      for (const col of cols) {
        const x = shift + col * across;
        const cloth = distinct(meadow, [brights[wrap(col * 2 + row * 3 + Math.floor(firstCloth * 6), 6)], ...brights, ink], 80);
        const mark = distinct(cloth, [white, gold, line], 90);
        const mat: readonly Dot[] = [[x - 0.76, base + 0.08], [x - 0.66, base - 0.1], [x + 0.66, base - 0.1], [x + 0.76, base + 0.08]];
        pen.poly(cloth, mat);
        pen.clip((c) => {
          for (const point of mat) c.lineTo(...point);
          c.closePath();
        }, () => weave(pen, wrap(col + row * 2 + Math.floor(firstCloth * 7), 7), [mark, distinct(cloth, [gold, white, line], 60)], [x - 0.78, base - 0.1, x + 0.78, base + 0.1], 0.1));
        for (let i = 0; i <= 18; i++) pen.line(mark, 0.014, [x - 0.75 + i * 0.0833, base + 0.08], [x - 0.75 + i * 0.0833, base + 0.12]);
      }
      // Animals
      const mouths = cols.map((col) => {
        const own = rolls(cellAt(row, col), 9);
        const small = own[0] < 0.18;
        const size = (small ? 0.72 : 0.98) * animalSize;
        const x = shift + col * across + (flip ? 1 : -1) * 0.2;
        const set = furs[wrap(col + row * 2 + Math.floor(firstFur * furs.length), furs.length)];
        const [fur, darker, light2] = set;
        pen.at(x, base, size, (p) => anteater(p, hues, {
          fur,
          dark: distinct(fur, [darker, line, white], 70),
          pale: distinct(fur, [light2, white, line], 60),
          tail: lerpColor(fur, darker, 0.45),
          design: Math.floor(own[1] * 4),
          mood: own[2],
          scarf: own[3] < 0.4 ? distinct(fur, [brights[Math.floor(own[4] * 6)], ...brights, white], 90) : undefined,
        }), 0, flip);
        return { col, own, small, x, size };
      });
      // Tongues lie over everything
      for (const { col, own, small, x, size } of mouths) {
        const way = flip ? -1 : 1;
        pen.at(x, base, 1, (p) => {
          const start: Dot = [0.75 * size, -0.36 * size];
          const cake = wrap(col + row * 2 + Math.floor(firstTreat * 5), 5);
          const far = own[5] < 0.3 && !small; // as far as the next blanket
          const end: Dot = far ? [1.36, -0.24] : [1.0, -0.22];
          const cloth = distinct(meadow, [brights[Math.floor(own[6] * 6)], ...brights], 60);
          if (far) {
            // Two share a noodle: it ends in the mouth of the next one
            const next = (rolls(cellAt(row, col + way), 1)[0] < 0.18 ? 0.72 : 0.98) * animalSize;
            const mouth: Dot = [across + 0.74 * next, -0.36 * next];
            const noodle = Array.from({ length: 25 }, (_, i): Dot => {
              const t = i / 24;
              return [mix(end[0], mouth[0], t), mix(end[1], mouth[1], t) + Math.sin(t * Math.PI) * 0.16 + Math.sin(t * TAU * 4) * 0.028];
            });
            p.line(deep(look, gold, 0.6), 0.056, ...noodle);
            p.line(lerpColor(gold, white, 0.35), 0.034, ...noodle);
          } else p.at(end[0], 0.0, 0.95, (q) => TREATS[cake](q, hues, cloth), 0);
          const steps = tongueCurves * 22 + 8;
          const loop = 0.13 + 0.05 / tongueCurves;
          const text: Dot[] = Array.from({ length: steps + 1 }, (_, i) => {
            const t = i / steps;
            const a = t * tongueCurves * TAU;
            const fade = Math.min(1, t * 5, (1 - t) * 5);
            return [mix(start[0], end[0], t) + Math.sin(a) * loop * 0.95 * fade, mix(start[1], end[1], t) - (1 - Math.cos(a)) * loop * fade - Math.sin(t * Math.PI) * 0.08];
          });
          for (let i = 0; i < steps; i += 5) {
            const last = Math.min(steps, i + 5);
            p.stroke(deep(look, tongue, 0.5), 0.062, (c) => {
              for (let k = i; k <= last; k++) c.lineTo(...text[k]);
            });
            p.stroke(tongue, 0.04, (c) => {
              for (let k = Math.max(0, i - 1); k <= last; k++) c.lineTo(...text[k]);
            });
          }
          if (small) {
            // The small one has a knot in it
            const [kx, ky] = text[Math.floor(steps / 2)];
            for (const s of [-1, 1]) p.ball(tongue, kx + s * 0.05, ky + 0.02, 0.06, 0.045, s * 0.5, 0.014);
            p.ball(tongue, kx, ky + 0.02, 0.04, 0.045, 0, 0.014);
          }
        }, 0, way < 0);
      }
      // The ants are on their way with plates
      for (const col of cols) for (let k = 0; k < 4; k++) {
        const own = rolls(cellAt(row, col, k + 1), 4);
        if (own[0] > guests) continue;
        const x = shift + (col - 0.5 + (k + 0.3 + own[1] * 0.4) / 4) * across;
        const dish = distinct(meadow, [white, brights[Math.floor(own[2] * 6)]], 40);
        pen.at(x, base + 0.24 + (k % 2) * 0.045, 0.62, (p) => ant(p, antInk, line, white, own[3] < 0.75 ? dish : undefined, distinct(dish, [brights[Math.floor(own[2] * 6)], red, line], 60)), 0, flip);
      }
    }
    ctx.restore();
  },
};
