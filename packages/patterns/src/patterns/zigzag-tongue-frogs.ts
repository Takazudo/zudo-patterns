import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'frogSize', label: 'Frog Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tongueTurns', label: 'Tongue Turns', min: 3, max: 8, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'flies', label: 'Flies', min: 0.5, max: 1, step: 0.05, defaultValue: 1 },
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

// ── The plane ─────────

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** Bold ornament over an area, for cloth, shells and tiles. Clip first. */
function ornament(pen: Pen, kind: number, color: string, second: string, [x0, y0, x1, y1]: readonly [number, number, number, number], step: number) {
  const gap = Math.max(step, 3.2 / pen.pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / gap), Math.ceil((y1 - y0) / gap)];
  const way = wrap(kind, 8);
  if (way === 0) for (let i = 0; i <= rows; i++) pen.flat(i % 4 === 2 ? second : color, x0, y0 + i * gap, x1 - x0, gap * 0.45);
  else if (way === 1) for (let i = 0; i <= cols; i++) pen.flat(i % 4 === 2 ? second : color, x0 + i * gap, y0, gap * 0.45, y1 - y0);
  else if (way === 3) for (let j = 0; j <= rows; j++) pen.stroke(j % 2 ? color : second, gap * 0.3, (c) => {
    for (let i = 0; i <= cols * 2; i++) c.lineTo(x0 + i * gap * 0.5, y0 + (j + (i % 2 ? 0 : 0.5)) * gap);
  });
  else for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
    const [x, y] = [x0 + (i + (j % 2 ? 0.5 : 0)) * gap, y0 + (j + 0.3) * gap];
    const tone = (i + j) % 3 ? color : second;
    if (way === 2) pen.disc(tone, x, y, gap * 0.27);
    else if (way === 4) { if ((i + j) % 2) pen.flat(color, x0 + i * gap, y0 + j * gap, gap, gap); }
    else if (way === 5) pen.facet(tone, [x, y - gap * 0.42], [x + gap * 0.32, y], [x, y + gap * 0.42], [x - gap * 0.32, y]);
    else if (way === 6) {
      for (let k = 0; k < 5; k++) pen.disc(color, ...polar(gap * 0.22, (k / 5) * TAU - 1.57, x, y), gap * 0.13);
      pen.disc(second, x, y, gap * 0.11);
    } else {
      pen.arc(color, gap * 0.13, x, y, gap * 0.42, 0, Math.PI);
      pen.arc(second, gap * 0.1, x, y, gap * 0.18, 0, Math.PI);
    }
  }
}

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** The strong tones of a picture, with a grey step for each when there is one colour only */
interface Tones {
  line: string;
  white: string;
  red: string;
  gold: string;
  blue: string;
  green: string;
  plum: string;
  coral: string;
  bright: readonly string[];
}
function tonesOf(look: Look): Tones {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const [red, gold, blue, green, plum, coral] = single
    ? [by(0.45), by(0.86), by(0.3), by(0.6), by(0.38), by(0.74)]
    : [near(look, 4, 0.5), near(look, 44, 0.7), near(look, 210, 0.42), near(look, 155, 0.48), near(look, 300, 0.44), near(look, 18, 0.66)];
  return {
    line: lerpColor(ink, single ? ink : near(look, 230, 0.2), 0.25),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    red, gold, blue, green, plum, coral,
    bright: [red, gold, blue, coral, green, plum],
  };
}

// ── Tongues ─────────

interface Tongue {
  color: string;
  stripe: string;
  edge: string;
}
/** A thick band with sharp corners */
function band(pen: Pen, points: readonly Dot[], w: number, { color, stripe, edge }: Tongue, cap: CanvasLineCap = 'round') {
  const { ctx, pixel } = pen;
  const pass = (tone: string, wide: number, end = cap) => {
    ctx.beginPath();
    for (const point of points) ctx.lineTo(...point);
    ctx.strokeStyle = tone;
    ctx.lineWidth = wide;
    ctx.lineCap = end;
    ctx.stroke();
  };
  ctx.lineJoin = 'miter';
  ctx.miterLimit = 6;
  pass(edge, w + Math.max(0.026, 2 / pixel), 'butt');
  pass(color, w);
  pass(stripe, w * 0.28);
}
/** From one place to another with sharp turns, ending on the line between them */
const zigzag = (from: Dot, to: Dot, turns: number, reach: number, side = 1): Dot[] => {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.hypot(dx, dy) || 1;
  return Array.from({ length: turns + 2 }, (_, i): Dot => {
    const t = i === 0 ? 0 : i > turns ? 1 : (i - 0.25) / (turns + 0.5);
    const out = i === 0 || i > turns ? 0 : (i % 2 ? side : -side) * reach;
    return [from[0] + dx * t - (dy / far) * out, from[1] + dy * t + (dx / far) * out];
  });
};
/** Where two lines meet: the part of the first line, and how far along that part */
function meetings(a: readonly Dot[], b: readonly Dot[]): [part: number, t: number][] {
  const found: [number, number][] = [];
  for (let i = 0; i < a.length - 1; i++) for (let j = 0; j < b.length - 1; j++) {
    const [p, q, r, s] = [a[i], a[i + 1], b[j], b[j + 1]];
    const [x1, y1, x2, y2] = [q[0] - p[0], q[1] - p[1], s[0] - r[0], s[1] - r[1]];
    const det = x1 * y2 - y1 * x2;
    if (Math.abs(det) < 1e-6) continue;
    const t = ((r[0] - p[0]) * y2 - (r[1] - p[1]) * x2) / det;
    const u = ((r[0] - p[0]) * y1 - (r[1] - p[1]) * x1) / det;
    if (t > 0.02 && t < 0.98 && u > 0.02 && u < 0.98) found.push([i, t]);
  }
  return found.sort((m, n) => m[0] + m[1] - n[0] - n[1]);
}

// ── Frogs and flies ─────────

const BODY: readonly Dot[] = [[-0.4, -0.05], [-0.43, -0.2], [-0.3, -0.38], [-0.12, -0.5], [0.12, -0.56], [0.33, -0.5], [0.45, -0.34], [0.42, -0.14], [0.28, -0.03], [0, 0.01], [-0.24, 0.01]];

/** Looks to the right with its mouth wide open. The tongue starts at (0.24, -0.25). */
function frog(pen: Pen, skin: string, mark: string, belly: string, design: number, line: string, white: string, mood: 'keen' | 'dizzy' | 'cross') {
  const { look } = pen;
  const shade = deep(look, skin, 0.2);
  pen.ball(shade, -0.02, -0.02, 0.1, 0.045);
  pen.ball(shade, 0.12, -0.545, 0.105, 0.1);
  const shape = (c: Ctx) => traceSmooth(c, BODY);
  pen.form(skin, shape);
  pen.clip(shape, () => {
    ornament(pen, design, mark, mark, [-0.45, -0.6, 0.5, 0.0], 0.125);
    pen.blob(belly, [[0.46, -0.2], [0.24, -0.14], [0.04, -0.1], [-0.02, 0.06], [0.4, 0.08]], 0);
    // The mouth
    pen.form(look.single ? line : lerpColor(near(look, 4, 0.3), look.ink, 0.35), (c) => {
      c.moveTo(-0.02, -0.29);
      c.quadraticCurveTo(0.22, -0.33, 0.5, -0.4);
      c.lineTo(0.5, -0.13);
      c.quadraticCurveTo(0.2, -0.14, -0.02, -0.29);
    }, 0.028, deep(look, skin, 0.7));
  });
  // The folded leg behind and the hand in front
  pen.blob(skin, [[-0.42, -0.1], [-0.34, -0.25], [-0.16, -0.24], [-0.08, -0.1], [-0.16, 0.0], [-0.36, 0.01]]);
  for (const x of [-0.16, -0.08, 0]) pen.limb(skin, [[-0.22, -0.02], [x, 0.03]], [0.03, 0.024], 0.012);
  pen.limb(skin, [[0.12, -0.1], [0.19, -0.03], [0.17, 0.03]], [0.035, 0.03, 0.028]);
  for (const x of [0.13, 0.2, 0.26]) pen.ball(skin, x, 0.035, 0.026, 0.02, 0, 0.012);
  // The eye on its hill
  pen.ball(skin, 0.0, -0.53, 0.135, 0.13);
  if (mood === 'dizzy') pen.stroke(line, 0.022, (c) => {
    for (let i = 0; i <= 22; i++) c.lineTo(...polar(0.085 * (1 - i / 25), i * 0.62, 0.01, -0.54));
  });
  else {
    pen.ball(white, 0.01, -0.54, 0.085, 0.085, 0, 0.012);
    pen.ball(line, 0.035, -0.54, 0.05, 0.03, 0, 0);
    if (mood === 'cross') pen.line(line, 0.03, [-0.1, -0.65], [0.1, -0.59]);
  }
  pen.disc(withAlpha(look.single ? look.ink : near(look, 5, 0.6), look.single ? 0.2 : 0.5), -0.04, -0.36, 0.045, 0.03);
}

/** A fly with a radius of about one, goggles on, off to the right */
function fly(pen: Pen, body: string, stripe: string, { line, white, red, blue }: Tones, more?: (pen: Pen) => void) {
  for (const [a, r] of [[-2.15, 1.15], [-1.5, 1.25]] as const) pen.at(-0.1, -0.35, 1, (w) => w.ball(lerpColor(white, blue, 0.2), 0, -r * 0.55, 0.36, r * 0.6, 0, 0.07), a + Math.PI / 2);
  for (const x of [-0.35, 0, 0.3]) pen.line(line, 0.09, [x, 0.4], [x - 0.12, 0.85]);
  const shape = (c: Ctx) => c.ellipse(-0.15, 0, 0.88, 0.56, 0, 0, TAU);
  pen.form(body, shape);
  pen.clip(shape, () => {
    for (const x of [-0.9, -0.5, -0.12]) pen.flat(stripe, x, -1, 0.2, 2);
  });
  pen.ball(body, 0.68, -0.05, 0.44);
  pen.line(red, 0.2, [0.28, -0.14], [0.9, -0.18]);
  for (const x of [0.58, 0.96]) {
    pen.ball(white, x, -0.16, 0.24, 0.24, 0, 0.1);
    pen.disc(line, x + 0.05, -0.14, 0.1);
  }
  pen.arc(line, 0.08, 0.76, 0.12, 0.14, 0.3, Math.PI - 0.5);
  more?.(pen);
}

// scheme-mode: semantic — bg tints the pond, foregrounds for frogs, tongues and flies
export const zigzagTongueFrogs: PatternGenerator = {
  name: 'zigzag-tongue-frogs',
  displayName: 'Zigzag Tongue Frogs',
  description:
    'The frogs shoot straight, but the flies have learned to turn corners. One tongue comes back from the wrong side, two are plaited, and a fly sits on the head of the shooter and gives points.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const frogSize = getParam(options, paramDefs, 'frogSize');
    const turns = getParam(options, paramDefs, 'tongueTurns');
    const flies = getParam(options, paramDefs, 'flies');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const tones = tonesOf(look);
    const { line, white, red, gold, blue, green, plum, coral, bright } = tones;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.3, 82);
    const own = forkRand(rand);
    const [slideX, slideY, firstGag, firstSkin, firstMark] = rolls(own, 5);
    const cellAt = forkPlaces(rand);
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.013);
    const by = (level: number) => lerpColor(ink, pale, level);

    const [colW, rowH] = [2.06, 0.98];
    const [offX, offY] = [(slideX - 0.5) * colW, (slideY - 0.5) * rowH + 0.3];
    const pond = lerpColor(single ? by(0.12) : toned(look, blue, 0.14), bg, 0.02);
    const wave = lerpColor(pond, single ? pale : blue, 0.28);
    const leaf = single ? by(0.36) : toned(look, green, 0.34);
    const w = 0.115;

    pen.flat(pond, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);

    const cells = repeats(offY, rowH, hy, 1).flatMap((row) => {
      const slide = offX + wrap(row, 2) * colW * 0.5;
      return repeats(slide, colW, hx, 2).map((col) => ({ row, col, x: slide + col * colW, y: offY + row * rowH, way: wrap(row, 2) ? -1 : 1 }));
    });
    for (const { x, y, way } of cells) {
      // Rings on the water and a leaf
      for (const k of [1.3, 1.62]) pen.stroke(wave, 0.018, (c) => c.ellipse(x - way * 0.55, y + 0.02, 0.56 * k, 0.15 * k, 0, 0, TAU));
      for (const k of [0, 1]) pen.line(wave, 0.022, [x + way * (0.3 + k * 0.4), y + 0.1 - k * 0.32], [x + way * (0.62 + k * 0.4), y + 0.1 - k * 0.32]);
    }
    for (const { row, col, x, y, way } of cells) {
      const roll = rolls(cellAt(row, col), 4);
      pen.at(x - way * 0.55, y + 0.04, 1, (p) => {
        p.form(deep(look, leaf, 0.35), (c) => c.ellipse(0, 0.035, 0.57, 0.15, 0, 0, TAU));
        p.form(leaf, (c) => {
          c.ellipse(0, 0, 0.57, 0.145, 0, 0.35, TAU - 0.05);
          c.lineTo(0.12, 0.0);
          c.closePath();
        });
        for (const a of [0.8, 1.6, 2.5, 3.4, 4.2, 5.3]) p.line(light(look, leaf, 0.22), 0.012, [0.05, 0], [Math.cos(a) * 0.48, Math.sin(a) * 0.12]);
        if (roll[0] < 0.5) p.at(-0.48, 0.02, 0.14, (q) => {
          const petal = [coral, white, plum][wrap(col + row, 3)];
          for (const a of [-1.2, 1.2, -0.65, 0.65, 0]) q.at(0, 0, 1, (r) => r.blob(petal, [[0, 0], [-0.3, -0.5], [0, -1], [0.3, -0.5]], 0.09), a);
          q.disc(gold, 0, -0.12, 0.2, 0.14);
        });
      }, 0, way < 0);
    }

    const tongues = [red, coral, single ? white : lerpColor(coral, white, 0.45), single ? by(0.7) : lerpColor(plum, white, 0.2), gold];
    for (const { row, col, x, y, way } of cells) {
      const place = col + row * 2;
      const roll = rolls(cellAt(row, col, 1), 8);
      const gag = wrap(place + Math.floor(firstGag * 5), 5);
      const skinOf = (at: number) => distinct(leaf, [[gold, coral, blue, white, red, plum, single ? by(0.75) : lerpColor(green, white, 0.45), single ? by(0.5) : lerpColor(blue, white, 0.45)][wrap(at + Math.floor(firstSkin * 8), 8)], white], 60);
      const tongueOf = (at: number, skin: string): Tongue => {
        const color = distinct(pond, [distinct(skin, [tongues[wrap(at, 5)], red, white], 60), white], 90);
        return { color, stripe: lerpColor(color, white, 0.5), edge: deep(look, color, 0.72) };
      };
      const mood = gag === 2 ? 'dizzy' : gag === 3 ? 'cross' : 'keen';

      pen.at(x, y, 1, (p) => {
        const put1 = (fx: number, fy: number, size: number, at: number) => {
          const skin = skinOf(at);
          p.at(fx, fy, size, (q) => frog(q, skin, distinct(skin, [bright[wrap(at + 2 + Math.floor(firstMark * 6), 6)], white, line], 85), distinct(skin, [white, gold], 50), at, line, white, mood));
          return skin;
        };
        const catchFly = (fx: number, fy: number, size: number, at: number, turn = 0, more?: (pen: Pen) => void) => {
          const body = distinct(pond, [[gold, white, coral, blue][wrap(at, 4)], white], 90);
          p.at(fx, fy, size, (q) => fly(q, body, distinct(body, [line, red], 90), tones, more), turn, false, 0.09);
        };
        const tipOf = (at: Dot, tone: Tongue, size = 1) => {
          p.ball(tone.color, at[0], at[1], w * 0.78 * size, w * 0.66 * size);
          p.disc(tone.stripe, at[0] + 0.01, at[1] - 0.015, w * 0.34 * size, w * 0.24 * size);
        };
        const trail = (points: readonly Dot[]) => {
          for (let i = 1; i < points.length; i++) for (const t of [0.15, 0.45, 0.75]) p.disc(lerpColor(pond, pale, 0.55), ...between(points[i - 1], points[i], t), 0.013);
        };
        const s = frogSize;
        const shown = roll[0] < flies;

        if (gag === 1) {
          // Two frogs, one plait
          const a = put1(-0.6, 0.02, 0.86 * s, place);
          const b = put1(-0.64, 0.02 - 0.5 * s, 0.6 * s, place + 3);
          const one = tongueOf(place, a);
          const two = tongueOf(place + 2, b);
          const bends = Math.min(turns, 6);
          const [first, second] = ([[[-0.6 + 0.2 * s, -0.215 * s], 1], [[-0.64 + 0.15 * s, -0.63 * s], -1]] as const).map(([mouth, side]): Dot[] => [mouth, ...zigzag([-0.32, -0.33], [1.0, -0.33], bends, 0.22, side).slice(1, -1), [1.0, -0.33 + side * 0.09]]);
          band(p, first, w, one);
          band(p, second, w, two);
          meetings(first, second).forEach(([i, t], n) => {
            if (n % 2) return;
            const [c, d] = [first[i], first[i + 1]];
            const reach = Math.min(0.155 / Math.hypot(d[0] - c[0], d[1] - c[1]), 0.48);
            band(p, [between(c, d, Math.max(0, t - reach)), between(c, d, Math.min(1, t + reach))], w, one, 'butt');
          });
          tipOf(first[first.length - 1], one);
          tipOf(second[second.length - 1], two);
          if (shown) catchFly(0.72, -0.72, 0.095, place, -0.3);
        } else if (gag === 2) {
          // Home again, from the wrong side
          const tone = tongueOf(place, skinOf(place));
          const back = -0.6 - 0.4 * s;
          const path: Dot[] = [...zigzag([-0.6 + 0.22 * s, -0.25 * s], [0.46, -0.24], Math.max(2, Math.ceil(turns / 2)), 0.15, 1), [0.72, -0.5], ...zigzag([0.72, -0.5], [back + 0.1, -0.69], Math.max(2, Math.floor(turns / 2) + 1), 0.09, 1).slice(1), [back - 0.1, -0.5], [back + 0.06, -0.34]];
          band(p, path, w * 0.92, tone);
          put1(-0.6, 0.02, 0.9 * s, place);
          band(p, path.slice(0, 3), w * 0.92, tone, 'butt');
          tipOf(path[path.length - 1], tone, 1.15);
          for (const a of [2.6, 3.3, 4.0]) p.line(gold, 0.022, polar(0.12, a, back + 0.0, -0.34), polar(0.19, a, back + 0.0, -0.34));
          if (shown) catchFly(0.98, -0.28, 0.105, place, 0.12);
        } else {
          const skin = put1(-0.6, 0.02, s, place);
          const tone = tongueOf(place, skin);
          const end: Dot = [0.84, -0.26 - roll[1] * 0.12];
          const path = zigzag([-0.6 + 0.22 * s, -0.24 * s], end, turns, 0.24 - Math.max(0, turns - 5) * 0.015, roll[2] < 0.5 ? 1 : -1);
          band(p, path, w, tone);
          tipOf(end, tone);
          if (gag === 3) {
            // The jury
            const [jx, jy] = [-0.72, -0.66 * s];
            catchFly(jx, jy, 0.125, place, 0, (q) => {
              q.line(line, 0.1, [0.3, 0.3], [1.0, -0.1], [1.2, -0.9]);
              q.ball(white, 1.25, -1.45, 0.72, 0.72, 0, 0.09);
              for (let i = 0; i < 1 + Math.floor(roll[3] * 3); i++) q.disc(red, 1.25 + [0, -0.32, 0.32][i], -1.45 + [-0.28, 0.24, 0.24][i], 0.17);
            });
          }
          if (shown) {
            const up = roll[4] < 0.5 ? -1 : 1;
            trail([[end[0] + 0.02, end[1] - up * 0.25], [end[0] + 0.17, end[1] - up * 0.12], [end[0] + 0.1, end[1] + up * 0.06], [end[0] + 0.2, end[1] + up * 0.16]]);
            catchFly(end[0] + 0.23, end[1] + up * 0.2, 0.11, place + 1, up * 0.35);
          }
        }
      }, 0, way < 0);
    }
    ctx.restore();
  },
};
