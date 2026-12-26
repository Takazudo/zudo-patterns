import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'robotSize', label: 'Robot Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'scraps', label: 'Scraps', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'family', label: 'Family', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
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

// ── Animals ─────────

interface Tones {
  paper: string;
  pencil: string;
  shadow: string;
  card: string;
  white: string;
  metal: string;
  line: string;
  gold: string;
  red: string;
  cloths: readonly string[];
}

// ── Paper. Every piece has a torn or cut edge and a flat shadow. ─────────

/** An outline with small steps, as if it had been torn. The steps come from the place, not from chance. */
function torn(points: readonly Dot[], rough: number, seed: number): Dot[] {
  const out: Dot[] = [];
  points.forEach((from, i) => {
    const to = points[(i + 1) % points.length];
    const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const count = Math.max(1, Math.min(9, Math.round(long / 0.09)));
    const [nx, ny] = [-(to[1] - from[1]) / long, (to[0] - from[0]) / long];
    for (let k = 0; k < count; k++) {
      const push = Math.sin(seed * 12.9 + i * 7.3 + k * 4.7) * rough;
      const [x, y] = between(from, to, k / count);
      out.push([x + nx * push, y + ny * push]);
    }
  });
  return out;
}

type Print = 'plain' | 'corrugated' | 'dots' | 'stripes' | 'checks' | 'lines' | 'waves' | 'triangles';
const PRINTS: readonly Print[] = ['corrugated', 'dots', 'stripes', 'checks', 'lines', 'waves', 'triangles', 'plain'];

function fillPrint(pen: Pen, print: Print, mark: string, [x0, y0, x1, y1]: readonly [number, number, number, number]) {
  if (print === 'plain' || pen.pixel < 14) return;
  const [w, h] = [x1 - x0, y1 - y0];
  if (print === 'corrugated') for (let x = x0 + 0.04; x < x1; x += 0.075) pen.flat(mark, x, y0, 0.026, h);
  else if (print === 'stripes') for (let x = x0 - h; x < x1; x += 0.17) pen.facet(mark, [x, y1], [x + 0.08, y1], [x + 0.08 + h, y0], [x + h, y0]);
  else if (print === 'dots') {
    for (let j = 0; j * 0.12 < h + 0.1; j++) for (let x = x0 + (j % 2) * 0.07; x < x1 + 0.04; x += 0.14) pen.disc(mark, x, y0 + j * 0.12, 0.034);
  } else if (print === 'checks') {
    for (let j = 0; j * 0.11 < h; j++) for (let i = j % 2; i * 0.11 < w; i += 2) pen.flat(mark, x0 + i * 0.11, y0 + j * 0.11, 0.11, 0.11);
  } else if (print === 'lines') {
    // A page of a book, without a single letter
    for (let j = 0; j * 0.075 < h; j++) pen.flat(mark, x0 + 0.06, y0 + 0.06 + j * 0.075, (w - 0.12) * (j % 4 === 3 ? 0.55 : 1), 0.022);
  } else if (print === 'waves') {
    for (let y = y0 + 0.06; y < y1 + 0.05; y += 0.12) pen.curve(mark, 0.03, Array.from({ length: Math.ceil(w / 0.1) + 2 }, (_, i): Dot => [x0 + i * 0.1 - 0.05, y + (i % 2 ? 0.026 : -0.026)]));
  } else for (let j = 0; j * 0.15 < h; j++) for (let x = x0 + (j % 2) * 0.09; x < x1; x += 0.18) pen.facet(mark, [x, y0 + j * 0.15 + 0.11], [x + 0.11, y0 + j * 0.15 + 0.11], [x + 0.055, y0 + j * 0.15 + 0.02]);
}

interface Stuff {
  color: string;
  mark: string;
  print: Print;
}

function sheet(pen: Pen, tones: Tones, { color, mark, print }: Stuff, points: readonly Dot[], seed: number, rough = 0.012) {
  const edge = pen.pixel > 20 ? torn(points, rough, seed) : points;
  pen.at(0.03, 0.04, 1, (p) => p.facet(tones.shadow, ...edge));
  // The white core of the card shows at the tear
  pen.facet(lerpColor(color, tones.white, 0.72), ...edge.map(([x, y]): Dot => [x - 0.012, y - 0.012]));
  pen.facet(color, ...edge);
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  pen.clip((c) => edge.forEach((point) => c.lineTo(...point)), () => fillPrint(pen, print, mark, [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]));
}

const rect = (x: number, y: number, w: number, h: number, slant = 0): Dot[] => [[x + slant, y], [x + w - slant * 0.4, y + slant * 0.5], [x + w, y + h], [x, y + h - slant * 0.4]];

/** A strip of tape between two points, its ends are torn in teeth */
function tape(pen: Pen, tones: Tones, color: string, from: Dot, to: Dot, wide: number, look2: number) {
  const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
  pen.at(from[0], from[1], 1, (p) => {
    const teeth = 4;
    const outline: Dot[] = [];
    for (let i = 0; i <= teeth; i++) outline.push([i % 2 ? 0.03 : -0.02, -wide / 2 + (i * wide) / teeth]);
    for (let i = teeth; i >= 0; i--) outline.push([long + (i % 2 ? -0.03 : 0.02), -wide / 2 + (i * wide) / teeth]);
    p.at(0.012, 0.022, 1, (q) => q.facet(tones.shadow, ...outline));
    p.facet(color, ...outline);
    if (p.pixel < 16) return;
    const mark = lerpColor(color, tones.white, 0.62);
    p.clip((c) => outline.forEach((point) => c.lineTo(...point)), () => {
      if (look2 === 0) for (let x = -0.1; x < long + 0.1; x += 0.13) p.facet(mark, [x, wide / 2], [x + 0.055, wide / 2], [x + 0.055 + wide, -wide / 2], [x + wide, -wide / 2]);
      else if (look2 === 1) for (let x = 0.05; x < long; x += 0.11) p.disc(mark, x, 0, wide * 0.2);
      else if (look2 === 2) for (const y of [-0.24, 0.24]) p.flat(mark, -0.05, y * wide - wide * 0.07, long + 0.1, wide * 0.14);
      else for (let x = 0.03; x < long; x += 0.12) for (const s of [-1, 1]) p.facet(mark, [x, s * wide * 0.5], [x + 0.08, s * wide * 0.5], [x + 0.04, s * wide * 0.08]);
    });
  }, Math.atan2(to[1] - from[1], to[0] - from[0]));
}

const button = (pen: Pen, tones: Tones, color: string, x: number, y: number, r: number) => {
  pen.disc(tones.shadow, x + 0.014, y + 0.02, r);
  pen.disc(color, x, y, r);
  pen.arc(deep(pen.look, color, 0.3), r * 0.14, x, y, r * 0.72, 0, TAU);
  for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) pen.disc(deep(pen.look, color, 0.6), x + dx * r * 0.22, y + dy * r * 0.22, r * 0.12);
};

/** A bottle top with its waves */
const crownCap = (pen: Pen, tones: Tones, color: string, x: number, y: number, r: number) => {
  const wave = (px: number, py: number, fill: string, k: number) => pen.form(fill, (c) => {
    for (let i = 0; i < 28; i++) c.lineTo(...polar(r * (i % 2 ? 0.88 : 1.04) * k, (i * TAU) / 28, px, py));
    c.closePath();
  }, 0);
  wave(x + 0.014, y + 0.02, tones.shadow, 1);
  wave(x, y, color, 1);
  pen.disc(light(pen.look, color, 0.3), x, y, r * 0.7);
};

type Mood = 'smile' | 'joy' | 'calm' | 'oh' | 'cross' | 'sly' | 'love';

/** Eyes of buttons, tops or paper; the mouth is drawn, stapled or cut */
function robotFace(pen: Pen, tones: Tones, mood: Mood, gap: number, r: number, kind: number, colors: readonly [string, string], on: string) {
  const { look } = pen;
  const dark = distinct(on, [look.ink, look.pale], 95);
  for (const s of [-1, 1]) {
    const x = s * gap;
    if (mood === 'calm' || mood === 'love') {
      pen.disc(tones.white, x, 0, r);
      pen.arc(look.ink, r * 0.26, x, -r * 0.2, r * 0.5, 0.1, Math.PI - 0.1);
    } else if (kind === 0) button(pen, tones, colors[s < 0 ? 0 : 1], x, 0, r);
    else if (kind === 1) {
      crownCap(pen, tones, colors[s < 0 ? 0 : 1], x, 0, r * 1.1);
      pen.disc(look.ink, x + r * 0.1, r * 0.06, r * 0.34);
    } else {
      pen.disc(tones.shadow, x + 0.012, 0.018, r);
      pen.disc(tones.white, x, 0, r);
      pen.disc(look.ink, x + (mood === 'sly' ? r * 0.36 : 0), r * 0.1, r * 0.44);
    }
    if (mood === 'cross' || mood === 'sly') pen.line(dark, r * 0.32, [x - s * r, -r * (mood === 'cross' ? 1.1 : 1.4)], [x + s * r, -r * 1.6]);
  }
  const y = r * 2.1;
  if (mood === 'joy') {
    pen.form(look.ink, (c) => {
      c.arc(0, y - r * 0.4, gap * 0.8, 0, Math.PI);
      c.closePath();
    }, 0);
    pen.flat(tones.white, -gap * 0.6, y - r * 0.4, gap * 1.2, r * 0.32);
  } else if (mood === 'oh') {
    pen.disc(look.ink, 0, y + r * 0.1, r * 0.5, r * 0.62);
  } else if (mood === 'cross') {
    // A zip for a mouth
    pen.line(dark, r * 0.2, [-gap * 0.9, y], [gap * 0.9, y]);
    for (let i = -3; i < 4; i++) pen.line(dark, r * 0.18, [i * gap * 0.26, y - r * 0.22], [i * gap * 0.26, y + r * 0.22]);
  } else pen.arc(dark, r * 0.26, mood === 'sly' ? gap * 0.2 : 0, y - gap * 0.7, gap * 0.75, 0.5, Math.PI - 0.5);
  if (mood === 'love' || mood === 'joy' || mood === 'smile') for (const s of [-1, 1]) pen.disc(near(look, 355, 0.66), s * (gap + r * 1.05), r * 1.25, r * 0.42, r * 0.3);
}

// ── The family. All stand on y = 0. ─────────

/** What a robot is made of */
interface Kit {
  a: Stuff;
  b: Stuff;
  c: Stuff;
  tapes: readonly string[];
  seed: number;
}

const joint = (pen: Pen, tones: Tones, { tapes, seed }: Kit, at: Dot, angle: number, long: number, k: number, wide = 0.12) => {
  const [dx, dy] = polar(long / 2, angle);
  tape(pen, tones, tapes[wrap(k, tapes.length)], [at[0] - dx, at[1] - dy], [at[0] + dx, at[1] + dy], wide, wrap(seed + k, 4));
};
const hand = (pen: Pen, tones: Tones, x: number, y: number, turn: number) => pen.at(x, y, 1, (p) => {
  p.stroke(tones.metal, 0.05, (c) => c.arc(0, 0.07, 0.075, -Math.PI * 0.32, Math.PI * 1.32));
}, turn);
const arm = (pen: Pen, tones: Tones, kit: Kit, from: Dot, mid: Dot, to: Dot, stuff: Stuff, wide = 0.13) => {
  for (const [p, q, k] of [[from, mid, 0], [mid, to, 1]] as const) {
    const a = Math.atan2(q[1] - p[1], q[0] - p[0]);
    const [nx, ny] = [(-Math.sin(a) * wide) / 2, (Math.cos(a) * wide) / 2];
    sheet(pen, tones, k ? stuff : { ...stuff, print: 'plain' }, [[p[0] + nx, p[1] + ny], [p[0] - nx, p[1] - ny], [q[0] - nx, q[1] - ny], [q[0] + nx, q[1] + ny]], kit.seed + k, 0.007);
  }
  hand(pen, tones, to[0], to[1], Math.atan2(to[1] - mid[1], to[0] - mid[0]) - Math.PI / 2);
  joint(pen, tones, kit, mid, 0.5, 0.24, from[0] < 0 ? 2 : 3, 0.1);
};

function father(pen: Pen, tones: Tones, kit: Kit) {
  // His chest is a grater
  for (const s of [-1, 1]) {
    sheet(pen, tones, kit.b, rect(s * 0.24 - 0.11, -0.52, 0.22, 0.46), kit.seed + s);
    sheet(pen, tones, { ...kit.c, print: 'plain' }, rect(s * 0.27 - 0.17, -0.12, 0.34, 0.13), 4 + s);
  }
  arm(pen, tones, kit, [-0.44, -1.24], [-0.78, -1.02], [-0.72, -0.66], kit.c);
  arm(pen, tones, kit, [0.44, -1.24], [0.8, -1.38], [0.8, -1.74], kit.c);
  sheet(pen, tones, kit.a, rect(-0.5, -1.38, 1.0, 0.92, 0.03), kit.seed);
  const grater = { color: tones.metal, mark: deep(pen.look, tones.metal, 0.42), print: 'plain' as const };
  sheet(pen, tones, grater, [[-0.25, -1.26], [0.25, -1.26], [0.33, -0.6], [-0.33, -0.6]], 1, 0.002);
  for (let j = 0; j < 5; j++) for (let i = -2; i < 3; i++) {
    const [x, y] = [(i + (j % 2) * 0.5 - 0.25) * (0.09 + j * 0.008), -1.16 + j * 0.115];
    pen.disc(grater.mark, x, y, 0.028, 0.034);
    pen.arc(light(pen.look, tones.metal, 0.6), 0.013, x, y, 0.034, 0, Math.PI);
  }
  joint(pen, tones, kit, [-0.36, -1.32], -0.7, 0.4, 0);
  joint(pen, tones, kit, [0.24, -0.5], 1.5, 0.3, 1);
  joint(pen, tones, kit, [-0.24, -0.5], 1.64, 0.3, 0);
  sheet(pen, tones, kit.b, rect(-0.36, -1.98, 0.74, 0.54, -0.03), kit.seed + 2);
  pen.line(tones.metal, 0.035, [0.02, -2.0], [0.02, -2.18]);
  crownCap(pen, tones, tones.red, 0.02, -2.22, 0.075);
  pen.at(0.01, -1.77, 1, (p) => robotFace(p, tones, 'smile', 0.17, 0.09, 1, [kit.tapes[0], kit.tapes[1]], kit.b.color));
  joint(pen, tones, kit, [0.02, -1.42], 0.04, 0.5, 2, 0.13);
}

function daughter(pen: Pen, tones: Tones, kit: Kit) {
  // On wheels, she does not stop
  arm(pen, tones, kit, [-0.28, -0.84], [-0.58, -0.98], [-0.8, -0.86], kit.b, 0.1);
  arm(pen, tones, kit, [0.28, -0.84], [0.54, -0.7], [0.74, -0.84], kit.b, 0.1);
  pen.at(0, -0.34, 1, (p) => {
    sheet(p, tones, kit.a, [[-0.24, -0.66], [0.24, -0.66], [0.42, 0.06], [-0.42, 0.06]], kit.seed);
    for (const y of [-0.42, -0.22]) button(p, tones, kit.tapes[1], 0, y, 0.055);
    sheet(p, tones, kit.b, rect(-0.31, -1.16, 0.62, 0.44, 0.03), kit.seed + 1);
    for (const s of [-1, 1]) {
      // Plaits of corrugated paper
      sheet(p, tones, kit.c, [[s * 0.32, -1.08], [s * 0.62, -1.2], [s * 0.66, -1.0], [s * 0.34, -0.94]], 3 + s);
      joint(p, tones, kit, [s * 0.36, -1.02], 1.4, 0.24, s + 2, 0.08);
    }
    p.at(0, -0.97, 1, (q) => robotFace(q, tones, 'joy', 0.14, 0.075, 2, [tones.gold, tones.gold], kit.b.color));
    joint(p, tones, kit, [0, -0.69], -0.05, 0.42, 0, 0.11);
  }, 0.1);
  for (const x of [-0.3, 0.3]) {
    crownCap(pen, tones, kit.tapes[2], x, -0.19, 0.2);
    button(pen, tones, tones.metal, x, -0.19, 0.075);
  }
  for (const [x, y, w] of [[-0.98, -0.5, 0.3], [-1.06, -0.32, 0.4], [-0.92, -0.14, 0.26]]) pen.line(tones.pencil, 0.028, [x, y], [x + w, y]);
}

function baby(pen: Pen, tones: Tones, kit: Kit) {
  // A matchbox, half pushed open
  sheet(pen, tones, { ...kit.b, print: 'plain' }, rect(-0.3, -0.36, 0.62, 0.36), 2);
  pen.flat(deep(pen.look, kit.b.color, 0.34), -0.24, -0.33, 0.5, 0.2);
  for (const [x, tall] of [[-0.12, 0.6], [0.02, 0.66], [0.14, 0.58]]) {
    pen.line(light(pen.look, tones.card, 0.4), 0.036, [x, -0.3], [x * 1.4, -tall]);
    pen.disc(tones.red, x * 1.4, -tall, 0.042, 0.055);
  }
  sheet(pen, tones, kit.a, rect(-0.35, -0.3, 0.7, 0.32), kit.seed, 0.004);
  sheet(pen, tones, { color: tones.white, mark: tones.pencil, print: 'plain' }, rect(-0.25, -0.26, 0.5, 0.24), 6, 0.004);
  pen.at(0, -0.18, 1, (p) => robotFace(p, tones, kit.seed % 2 ? 'oh' : 'smile', 0.11, 0.045, 0, [kit.tapes[0], kit.tapes[1]], tones.white));
  joint(pen, tones, kit, [-0.34, -0.14], 1.5, 0.26, 1, 0.08);
}

function grandmother(pen: Pen, tones: Tones, kit: Kit) {
  // Held only by love and two strips
  for (const s of [-1, 1]) sheet(pen, tones, { ...kit.c, print: 'plain' }, rect(s * 0.16 - 0.12, -0.14, 0.24, 0.15), 4 + s);
  sheet(pen, tones, kit.a, [[-0.3, -0.9], [0.28, -0.88], [0.5, -0.12], [-0.5, -0.1]], kit.seed);
  arm(pen, tones, kit, [0.26, -0.76], [0.52, -0.6], [0.66, -0.4], kit.b, 0.11);
  pen.line(tones.card, 0.05, [0.7, -0.74], [0.7, 0.0]);
  pen.arc(tones.card, 0.05, 0.62, -0.74, 0.08, Math.PI, TAU);
  arm(pen, tones, kit, [-0.28, -0.76], [-0.52, -0.52], [-0.2, -0.48], kit.b, 0.11);
  // The head sits a little beside the body
  pen.at(-0.06, -1.27, 1, (p) => {
    sheet(p, tones, { ...kit.c, print: 'waves' }, Array.from({ length: 12 }, (_, i) => polar(0.42, (i * TAU) / 12, 0, -0.06)), kit.seed + 2, 0.03);
    crownCap(p, tones, kit.c.color, 0.02, -0.52, 0.14);
    sheet(p, tones, { ...kit.b, print: 'plain' }, rect(-0.28, -0.26, 0.56, 0.5, 0.04), kit.seed + 1);
    p.at(0, -0.04, 1, (q) => {
      robotFace(q, tones, 'love', 0.13, 0.08, 0, [tones.gold, tones.gold], kit.b.color);
      for (const s of [-1, 1]) q.arc(tones.metal, 0.025, s * 0.13, 0, 0.105, 0, TAU);
      q.line(tones.metal, 0.025, [-0.03, 0], [0.03, 0]);
    });
  }, -0.12);
  joint(pen, tones, kit, [-0.17, -0.86], 1.3, 0.36, 0, 0.13);
  joint(pen, tones, kit, [0.12, -0.87], 1.9, 0.36, 1, 0.13);
  pen.form(tones.red, (c) => {
    c.moveTo(0.02, -0.44);
    c.bezierCurveTo(-0.22, -0.62, -0.1, -0.78, 0.02, -0.66);
    c.bezierCurveTo(0.14, -0.78, 0.26, -0.62, 0.02, -0.44);
  }, 0);
}

function dog(pen: Pen, tones: Tones, kit: Kit) {
  // The mouth is the lid of a tin
  for (const x of [-0.42, -0.24, 0.2, 0.38]) sheet(pen, tones, { ...kit.b, print: 'plain' }, rect(x - 0.06, -0.34, 0.12, 0.34), x * 10, 0.006);
  sheet(pen, tones, kit.a, rect(-0.54, -0.74, 1.02, 0.46, 0.02), kit.seed);
  tape(pen, tones, kit.tapes[1], [-0.5, -0.64], [-0.78, -0.98], 0.1, 0);
  const tin: Stuff = { color: tones.metal, mark: tones.pencil, print: 'plain' };
  sheet(pen, tones, tin, rect(0.42, -1.04, 0.42, 0.46), 3, 0.002);
  for (const y of [-0.94, -0.84, -0.74]) pen.line(deep(pen.look, tones.metal, 0.3), 0.02, [0.44, y], [0.82, y]);
  sheet(pen, tones, kit.b, [[0.4, -1.0], [0.24, -1.02], [0.22, -0.7], [0.36, -0.72]], 5);
  pen.at(0.8, -0.98, 1, (p) => {
    p.disc(tones.shadow, 0.24, 0.02, 0.24, 0.08);
    p.disc(light(pen.look, tones.metal, 0.4), 0.22, 0, 0.24, 0.075);
    p.arc(deep(pen.look, tones.metal, 0.3), 0.018, 0.22, 0, 0.1, 0, TAU);
  }, -0.55);
  tape(pen, tones, tones.red, [0.82, -0.8], [1.02, -0.7], 0.1, 2);
  pen.disc(tones.white, 0.62, -0.92, 0.075);
  pen.disc(pen.look.ink, 0.65, -0.91, 0.036);
  joint(pen, tones, kit, [0.42, -0.68], 0.9, 0.36, 0, 0.12);
  for (const a of [-0.7, -0.35, 0]) pen.line(tones.pencil, 0.03, polar(0.4, a, 0.92, -0.9), polar(0.56, a, 0.92, -0.9));
}

function uncle(pen: Pen, tones: Tones, kit: Kit) {
  // Tall, thin, made of tubes, and he knows better
  for (const s of [-1, 1]) sheet(pen, tones, kit.c, rect(s * 0.13 - 0.07, -0.74, 0.14, 0.72), kit.seed + s, 0.006);
  for (const s of [-1, 1]) crownCap(pen, tones, kit.tapes[0], s * 0.15, -0.06, 0.09);
  arm(pen, tones, kit, [0.24, -1.22], [0.54, -1.0], [0.44, -0.68], kit.b, 0.1);
  arm(pen, tones, kit, [-0.24, -1.22], [-0.56, -1.4], [-0.5, -1.74], kit.b, 0.1);
  sheet(pen, tones, kit.a, rect(-0.27, -1.36, 0.54, 0.68), kit.seed);
  for (const y of [-1.2, -1.04, -0.88]) button(pen, tones, kit.tapes[1], 0, y, 0.05);
  sheet(pen, tones, kit.b, rect(-0.2, -2.0, 0.42, 0.58, 0.02), kit.seed + 4);
  sheet(pen, tones, { ...kit.c, print: 'plain' }, [[-0.32, -1.98], [0.34, -2.0], [0.34, -1.93], [-0.32, -1.91]], 3);
  sheet(pen, tones, { ...kit.c, print: 'plain' }, rect(-0.18, -2.3, 0.38, 0.32), 8);
  pen.at(0, -1.76, 1, (p) => robotFace(p, tones, 'sly', 0.105, 0.07, 2, [tones.gold, tones.gold], kit.b.color));
  joint(pen, tones, kit, [0.01, -1.4], 0.06, 0.4, 2, 0.12);
  joint(pen, tones, kit, [-0.04, -0.72], -0.1, 0.42, 3, 0.11);
}

function mother(pen: Pen, tones: Tones, kit: Kit) {
  // Four arms, one for every matter
  sheet(pen, tones, kit.b, [[-0.26, -0.86], [0.26, -0.86], [0.54, -0.04], [-0.54, -0.04]], kit.seed + 1);
  for (const s of [-1, 1]) {
    arm(pen, tones, kit, [s * 0.34, -1.24], [s * 0.66, -1.36], [s * 0.72, -1.66], kit.c, 0.11);
    arm(pen, tones, kit, [s * 0.34, -1.02], [s * 0.64, -0.9], [s * 0.78, -0.64], kit.c, 0.11);
  }
  // A cup, a pencil, a letter without words
  pen.box(kit.tapes[0], -0.84, -1.94, 0.24, 0.2, [0.02, 0.02, 0.08, 0.08], 0);
  pen.line(tones.gold, 0.05, [0.72, -1.56], [0.82, -1.96]);
  pen.facet(tones.line, [0.795, -1.96], [0.845, -1.95], [0.84, -2.05]);
  sheet(pen, tones, { color: tones.white, mark: tones.pencil, print: 'lines' }, rect(0.7, -0.6, 0.3, 0.24, 0.02), 7, 0.004);
  sheet(pen, tones, kit.a, rect(-0.38, -1.36, 0.76, 0.56, 0.02), kit.seed);
  crownCap(pen, tones, tones.gold, -0.18, -1.12, 0.09);
  for (const y of [-1.2, -1.08, -0.96]) pen.line(kit.tapes[1], 0.045, [0.04, y], [0.28, y]);
  sheet(pen, tones, kit.b, Array.from({ length: 14 }, (_, i) => polar(0.33, (i * TAU) / 14, 0, -1.68)), kit.seed + 3);
  for (const [x, y, r] of [[-0.3, -1.86, 0.11], [-0.13, -2.0, 0.12], [0.1, -2.02, 0.12], [0.29, -1.88, 0.11]]) button(pen, tones, kit.c.color, x, y, r);
  pen.at(0, -1.72, 1, (p) => robotFace(p, tones, 'smile', 0.13, 0.075, 0, [kit.tapes[2], kit.tapes[0]], kit.b.color));
  joint(pen, tones, kit, [0, -1.38], 0.05, 0.44, 1, 0.12);
  joint(pen, tones, kit, [0.06, -0.82], -0.06, 0.6, 2, 0.11);
}

function twins(pen: Pen, tones: Tones, kit: Kit) {
  // Two in one box, they do not agree
  for (const x of [-0.3, 0.3]) sheet(pen, tones, { ...kit.c, print: 'plain' }, rect(x - 0.1, -0.24, 0.2, 0.24), x * 9, 0.006);
  arm(pen, tones, kit, [-0.44, -0.6], [-0.7, -0.76], [-0.72, -1.04], kit.c, 0.1);
  arm(pen, tones, kit, [0.44, -0.6], [0.7, -0.5], [0.76, -0.24], kit.c, 0.1);
  sheet(pen, tones, kit.a, rect(-0.48, -0.76, 0.96, 0.56, 0.02), kit.seed);
  for (const s of [-1, 1]) {
    pen.at(s * 0.26, -0.98, 1, (p) => {
      sheet(p, tones, { ...(s < 0 ? kit.b : kit.c), print: 'plain' }, rect(-0.21, -0.2, 0.42, 0.38, 0.02), kit.seed + s);
      p.line(tones.metal, 0.03, [0, -0.2], [s * 0.05, -0.34]);
      p.disc(tones.gold, s * 0.05, -0.37, 0.045);
      p.at(0, -0.06, 1, (q) => robotFace(q, tones, s < 0 ? 'cross' : 'joy', 0.095, 0.055, 1, [kit.tapes[0], kit.tapes[0]], s < 0 ? kit.b.color : kit.c.color));
    }, s * 0.12);
    joint(pen, tones, kit, [s * 0.25, -0.76], s * 0.08, 0.28, s + 1, 0.1);
  }
  // A strip down the middle, so that everybody has their own half
  joint(pen, tones, kit, [0, -0.46], Math.PI / 2, 0.52, 3, 0.09);
}

const MEMBERS: readonly ((pen: Pen, tones: Tones, kit: Kit) => void)[] = [father, daughter, grandmother, uncle, twins, mother, dog];

// ── On the table ─────────

const SCRAPS: readonly ((pen: Pen, tones: Tones, color: string, seed: number) => void)[] = [
  (pen, tones, color) => {
    // A roll of tape
    pen.disc(tones.shadow, 0.03, 0.05, 0.26);
    pen.disc(color, 0, 0, 0.26);
    pen.disc(light(pen.look, color, 0.4), 0, 0, 0.19);
    pen.disc(tones.card, 0, 0, 0.155);
    pen.disc(tones.paper, 0, 0, 0.125);
    tape(pen, tones, color, [0.1, 0.24], [0.52, 0.28], 0.09, 0);
  },
  (pen, tones, color) => {
    // Scissors
    for (const s of [-1, 1]) {
      pen.at(0, 0, 1, (p) => {
        p.facet(tones.metal, [-0.03, 0], [0.03, 0], [0.012, -0.42]);
        p.line(tones.metal, 0.05, [0, 0], [-s * 0.02, 0.08]);
        p.stroke(color, 0.05, (c) => c.ellipse(-s * 0.05, 0.19, 0.075, 0.12, 0, 0, TAU));
      }, s * 0.3);
    }
    pen.disc(tones.line, 0, 0, 0.022);
  },
  (pen, tones, color, seed) => {
    sheet(pen, tones, { color, mark: light(pen.look, color, 0.4), print: PRINTS[wrap(seed, 7)] }, [[-0.24, -0.14], [0.1, -0.2], [0.26, 0.04], [0.04, 0.2], [-0.2, 0.12]], seed, 0.022);
  },
  (pen, tones, color) => {
    // Pencil
    pen.at(0, 0, 1, (p) => {
      p.flat(color, -0.32, -0.035, 0.5, 0.07);
      p.facet(light(pen.look, tones.card, 0.5), [0.18, -0.035], [0.18, 0.035], [0.32, 0]);
      p.facet(tones.line, [0.27, -0.012], [0.27, 0.012], [0.32, 0]);
      p.flat(near(pen.look, 350, 0.7), -0.4, -0.035, 0.08, 0.07, 0.02);
    }, -0.5);
  },
  (pen, tones, color) => {
    button(pen, tones, color, -0.12, 0, 0.085);
    button(pen, tones, tones.gold, 0.12, 0.08, 0.06);
    crownCap(pen, tones, tones.red, 0.08, -0.14, 0.08);
  },
];

const WIDE = 2.02;
const DOWN = 2.72;

// scheme-mode: semantic — bg becomes the sheet of paper, foregrounds the printed papers and tapes
export const tapeRobotFamily: PatternGenerator = {
  name: 'tape-robot-family',
  displayName: 'Tape Robot Family',
  description:
    'A family of robots made of boxes and tape: the father has a grater for a chest, the daughter has wheels and never stops, the baby is a matchbox, the dog barks with a tin lid, and grandmother is held by love and two strips.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const robotSize = getParam(options, paramDefs, 'robotSize');
    const scraps = getParam(options, paramDefs, 'scraps');
    const family = getParam(options, paramDefs, 'family');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.265, 74);
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const placeAt = forkPlaces(rand);
    const scrapAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = single ? [0.38, 0.56, 0.74].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const pool = (colors.length < 3 ? [...colors, ...colors, ...colors] : colors).map((color, i) => toned(look, color, single ? [0.26, 0.66, 0.4][i % 3] : 0.56 + [0, 0.13, -0.08][i % 3]));
    const paper = night ? lerpColor(near(look, 225, 0.22), bg, 0.3) : lerpColor(lerpColor(pale, near(look, 44, 0.88), 0.4), bg, 0.4);
    const tones: Tones = {
      paper,
      pencil: lerpColor(paper, night ? pale : ink, night ? 0.36 : 0.44),
      shadow: lerpColor(paper, ink, night ? 0.5 : 0.24),
      card: near(look, 32, single ? 0.46 : 0.6),
      white: lerpColor(pale, near(look, 44, 0.9), 0.1),
      metal: lerpColor(near(look, 215, 0.7), pale, 0.3),
      line: night ? lerpColor(ink, pale, 0.1) : ink,
      gold: near(look, 46, 0.78),
      red: near(look, 5, 0.52),
      cloths: pool,
    };
    const base = new Pen(ctx, look, unit, 0.014);
    base.flat(paper, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // Squares of a school book
    const faint = lerpColor(paper, night ? pale : near(look, 210, 0.6), night ? 0.07 : 0.2);
    const [gridX, gridY] = [(slideX - 0.5) * 0.4, (slideY - 0.5) * 0.4];
    if (unit > 26) {
      for (let i = Math.floor(-halfX / 0.4) - 1; i * 0.4 < halfX + 0.4; i++) base.flat(faint, i * 0.4 + gridX, -halfY - 0.1, 0.014, halfY * 2 + 0.2);
      for (let i = Math.floor(-halfY / 0.4) - 1; i * 0.4 < halfY + 0.4; i++) base.flat(faint, -halfX - 0.1, i * 0.4 + gridY, halfX * 2 + 0.2, 0.014);
    }

    const card = (color: string, print: Print): Stuff => ({ color, mark: lerpColor(color, lightness(color) > 8 ? ink : pale, print === 'lines' ? 0.4 : 0.24), print });
    const offX = (slideX - 0.5) * WIDE;
    const offY = (slideY - 0.5) * DOWN * 0.7 + 1.0;
    const [r0, r1] = [Math.floor((-halfY - offY - 0.3) / DOWN), Math.ceil((halfY - offY + 2.4) / DOWN)];
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * DOWN;
      const slide = offX + wrap(row, 3) * WIDE * 0.4;
      const [from, to] = [Math.floor((-halfX - slide) / WIDE) - 1, Math.ceil((halfX - slide) / WIDE) + 1];
      // The floor is a line of pencil, drawn twice as one does
      for (const [dy, k] of [[0.02, 0], [0.05, 1]]) base.curve(tones.pencil, 0.018, Array.from({ length: (to - from + 1) * 2 }, (_, i): Dot => [slide + (from + i / 2) * WIDE - 0.6, y + dy + (wrap(from * 2 + i + k + row, 3) - 1) * 0.012]));
      for (let col = from; col <= to; col++) {
        const [a, b, c, d, e, f] = rolls(placeAt(row, col), 6);
        const x = slide + col * WIDE;
        const mate = wrap(col * 2 + row * 3 + Math.floor(first * MEMBERS.length), MEMBERS.length);
        const at = (k: number) => pool[wrap(col + row * 2 + k, pool.length)];
        const seed = Math.floor(a * 40);
        const cardboard = lerpColor(tones.card, pale, 0.12 + b * 0.16);
        const kit: Kit = {
          a: b < 0.45 ? card(cardboard, 'corrugated') : card(at(0), PRINTS[1 + Math.floor(c * 6)]),
          b: b < 0.45 ? card(at(0), PRINTS[1 + Math.floor(c * 6)]) : card(d < 0.5 ? cardboard : lerpColor(at(1), pale, 0.4), d < 0.5 ? 'corrugated' : 'plain'),
          c: card(at(2), PRINTS[1 + Math.floor(d * 6)]),
          tapes: [at(1), distinct(at(1), [at(3), tones.gold], 40), at(4), tones.gold],
          seed,
        };
        base.at(x, y, robotSize, (pen) => {
          if (a < family) MEMBERS[mate](pen, tones, kit);
          else {
            // Not finished yet: here only the material waits
            pen.at(-0.3, -0.58, 2, (p) => SCRAPS[0](p, tones, kit.tapes[0], seed));
            pen.at(0.52, -0.62, 1.7, (p) => SCRAPS[1](p, tones, kit.tapes[1], seed), 0.5);
            pen.at(0.3, -1.44, 1.6, (p) => SCRAPS[2](p, tones, at(2), seed));
          }
        }, 0, e < 0.5);
        // The small ones stand between the tall ones
        if (f < family * 0.62) base.at(x + WIDE * 0.5, y + 0.12, robotSize, (pen) => baby(pen, tones, { ...kit, seed: seed + 1, a: card(at(3), 'triangles') }), 0, b < 0.5);
        for (let i = 0; i < 3; i++) {
          const [p, q, r, s] = rolls(scrapAt(row, col, i), 4);
          if (p > scraps) continue;
          const what = SCRAPS[wrap(col * 2 + row + i * 3, SCRAPS.length)];
          base.at(x + [-0.86, 0.94, 0.5][i] + (q - 0.5) * 0.2, y + [-2.12, -1.86, 0.32][i] + (r - 0.5) * 0.16, 0.86, (pen) => what(pen, tones, pool[Math.floor(s * pool.length)], Math.floor(q * 30)), (s - 0.5) * 1.4);
        }
      }
    }
    ctx.restore();
  },
};
