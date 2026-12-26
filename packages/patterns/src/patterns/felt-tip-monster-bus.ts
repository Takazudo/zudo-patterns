import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'busSize', label: 'Bus Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'monsters', label: 'Monsters', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'penStrokes', label: 'Pen Strokes', min: 0.6, max: 1.4, step: 0.05, defaultValue: 1 },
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
  /** Darker tones that were mixed already: every rim needs one */
  mixed: Map<string, string>;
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
    mixed: new Map(),
  };
}

function deep({ ink, mixed }: Look, color: string, by = 0.3): string {
  const key = `${color}${by}`;
  const known = mixed.get(key);
  if (known) return known;
  const tone = lerpColor(color, ink, by);
  mixed.set(key, tone);
  return tone;
}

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
  /** A form with a darker crescent on the side away from the light */
  solid(color: string, trace: (ctx: Ctx) => void, dx: number, dy: number, dark = deep(this.look, color, 0.2), rim = this.rim) {
    const { ctx } = this;
    this.form(color, trace, rim);
    if (this.pixel * Math.max(Math.abs(dx), Math.abs(dy)) < 1) return;
    this.clip(trace, () => {
      ctx.beginPath();
      ctx.rect(-50, -50, 100, 100);
      ctx.translate(-dx, -dy);
      trace(ctx);
      ctx.fillStyle = dark;
      ctx.fill('evenodd');
    });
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

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

/** The plane around the middle of the picture, in drawing units. The caller ends it with `ctx.restore()`. */
function stageOf(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number, rim: number) {
  const { width, height } = options;
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { unit, pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

/** At least five tones around one brightness, however poor the palette is */
function paintsOf(look: Look, level: number): string[] {
  const tones = [...new Set(look.brights.map((color) => toned(look, color, level)))];
  if (look.single || tones.length < 3) return [0, 0.16, -0.14, 0.28, -0.22].map((more) => toned(look, look.brights[0], Math.max(0.12, Math.min(0.92, level + more))));
  return tones.length < 5 ? [...tones, ...tones.slice(0, 5 - tones.length).map((color) => toned(look, color, Math.min(0.9, level + 0.2)))] : tones;
}

/** The scattered order of `count` things, so that neighbours differ */
function orderOf(rand: Rand, count: number): number[] {
  const own = forkRand(rand);
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(own() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

const LONG = 8.5;
const PERIOD = 10.6;
const PITCH = 2.72;
const WHEELS = 11;
const SEATS = 7;
const KINDS = 13;

interface Box {
  look: Look;
  /** The black pen */
  line: string;
  paper: string;
  /** Eyes and teeth are white on every paper */
  white: string;
  pupil: string;
  pens: readonly string[];
  /** Distance of the strokes */
  step: number;
}

/** The ends of a stroke at a place across the form, or null outside */
type Span = (x: number) => readonly [number, number] | null;

const oval = (cx: number, cy: number, rx: number, ry: number): Span => (x) => {
  const t = 1 - ((x - cx) / rx) ** 2;
  return t <= 0.02 ? null : [cy - ry * Math.sqrt(t), cy + ry * Math.sqrt(t)];
};
const slab = (x0: number, y0: number, x1: number, y1: number): Span => (x) => (x < x0 || x > x1 ? null : [y0, y1]);

/** Fills a form as a child does: parallel strokes with gaps, and some that go too far */
function hatch(pen: Pen, { step, look }: Box, color: string, x0: number, x1: number, span: Span, rand: Rand, over = 0.06, dry = 0) {
  const wide = step * 0.9;
  const paint = (more: number, tone: string, width: number) => {
    pen.stroke(tone, width, (c) => {
      strokes.forEach(([x, a, b], i) => {
        if (more && i % 3) return;
        c.moveTo(x + 0.035, a);
        c.lineTo(x - 0.035, b);
      });
    });
  };
  const strokes: [number, number, number][] = [];
  for (let x = x0 + step * 0.4; x < x1; x += step) {
    const [a, b, c] = [rand(), rand(), rand()];
    const ends = span(x);
    if (!ends) continue;
    const fade = dry * ((x - x0) / (x1 - x0));
    if (c < fade * 0.8) continue;
    const gone = fade * (ends[1] - ends[0]) * 0.5 * a;
    strokes.push([x, ends[0] - over * a * 1.5 + over * 0.4 + gone * 0.4, ends[1] + over * b * 1.5 - over * 0.4 - gone]);
  }
  if (strokes.length === 0) return;
  paint(0, color, wide);
  // Where two strokes meet the ink is darker
  if (pen.pixel * step > 5) paint(1, lerpColor(color, look.ink, 0.12), wide * 0.35);
}

/** One line of the black pen */
const ink = (pen: Pen, { line }: Box, points: readonly Dot[], closed = false, width = 0.042) => pen.curve(line, width, points, closed);

const ring = (cx: number, cy: number, rx: number, ry: number, wobble: number): Dot[] => Array.from({ length: 11 }, (_, i) => {
  const a = (i / 11) * TAU;
  const r = 1 + Math.sin(a * 3 + wobble * 9) * 0.03 + Math.sin(a * 2 + wobble * 5) * 0.025;
  return [cx + Math.cos(a) * rx * r, cy + Math.sin(a) * ry * r];
});

/** A head and shoulders in a window, about one unit high above y = 0. A dry pen only leaves the outline. */
function monster(pen: Pen, box: Box, kind: number, tone: string, extra: string, rand: Rand, mood: Mood, dry = false) {
  const { line, white, pupil } = box;
  const [wobble, look0] = [rand(), rand() - 0.5];
  const own = forkRand(rand);
  const shape = (cx: number, cy: number, rx: number, ry: number, color = tone) => {
    if (!dry) hatch(pen, box, color, cx - rx, cx + rx, oval(cx, cy, rx, ry), own, 0.05);
    ink(pen, box, ring(cx, cy, rx, ry, wobble), true);
  };
  const eye = (x: number, y: number, r: number) => {
    pen.disc(white, x, y, r);
    if (mood === 'sleep') pen.curve(pupil, 0.042, [[x - r * 0.7, y], [x, y + r * 0.45], [x + r * 0.7, y]]);
    else pen.disc(pupil, x + look0 * r * 0.7, y + r * 0.1, r * 0.46);
    pen.arc(pupil, 0.032, x, y, r, 0, TAU);
  };
  const mouth = (x: number, y: number, w: number, teeth: number) => {
    if (mood === 'open') {
      pen.disc(line, x, y + w * 0.2, w * 0.5, w * 0.42);
      return;
    }
    if (teeth) {
      pen.form(white, (c) => {
        c.moveTo(x - w, y - 0.03);
        c.lineTo(x + w, y - 0.03);
        c.quadraticCurveTo(x, y + w * 1.1, x - w, y - 0.03);
      }, 0.034, pupil);
      for (let i = 1; i <= teeth; i++) pen.line(pupil, 0.026, [x - w + (i * 2 * w) / (teeth + 1), y - 0.02], [x - w + (i * 2 * w) / (teeth + 1), y + w * 0.3]);
    } else ink(pen, box, [[x - w, y], [x, y + w * 0.55], [x + w, y]]);
  };
  const horn = (x: number, y: number, dx: number, dy: number, w = 0.08) => {
    if (!dry) pen.facet(extra, [x - w, y], [x + dx, y + dy], [x + w, y]);
    ink(pen, box, [[x - w, y], [x + dx, y + dy], [x + dx, y + dy], [x + w, y]]);
  };
  const hair = (x: number, y: number, tall: number, count: number) => { for (let i = 0; i < count; i++) pen.line(dry ? line : extra, 0.05, [x + (i - (count - 1) / 2) * 0.07, y], [x + (i - (count - 1) / 2) * 0.12, y - tall - (i % 2) * 0.05]); };
  if (kind === 0) { // One eye
    horn(-0.24, -0.66, -0.12, -0.24);
    horn(0.24, -0.66, 0.12, -0.24);
    shape(0, -0.36, 0.42, 0.42);
    eye(0, -0.46, 0.17);
    mouth(0, -0.2, 0.17, 3);
  } else if (kind === 1) { // Tall and thin
    hair(0, -0.9, 0.16, 4);
    shape(0, -0.45, 0.25, 0.5);
    for (const s of [-1, 1]) eye(s * 0.1, -0.68, 0.09);
    mouth(0, -0.42, 0.12, 0);
  } else if (kind === 2) { // Three eyes on stalks
    for (const [x, y] of [[-0.24, -0.86], [0, -0.96], [0.24, -0.86]]) {
      ink(pen, box, [[x * 0.7, -0.55], [x, y + 0.08]], false, 0.05);
      eye(x, y, 0.1);
    }
    shape(0, -0.3, 0.4, 0.34);
    mouth(0, -0.32, 0.2, 5);
  } else if (kind === 3) { // Square
    if (!dry) hatch(pen, box, tone, -0.36, 0.36, slab(-0.36, -0.76, 0.36, 0.02), own, 0.06);
    pen.stroke(line, 0.042, (c) => { c.moveTo(-0.37, 0); c.lineTo(-0.36, -0.75); c.lineTo(0.37, -0.77); c.lineTo(0.36, 0.01); c.closePath(); });
    hair(0, -0.78, 0.12, 5);
    eye(-0.16, -0.54, 0.12);
    eye(0.17, -0.52, 0.08);
    pen.line(line, 0.045, [-0.2, -0.24], [-0.1, -0.18], [0, -0.25], [0.1, -0.18], [0.2, -0.24]);
  } else if (kind === 4) { // Big ears
    for (const s of [-1, 1]) shape(s * 0.38, -0.66, 0.17, 0.24, extra);
    shape(0, -0.34, 0.36, 0.38);
    for (const s of [-1, 1]) eye(s * 0.14, -0.44, 0.1);
    pen.disc(line, 0, -0.29, 0.05, 0.035);
    mouth(0, -0.2, 0.14, 2);
  } else if (kind === 5) { // Two heads that do not agree
    shape(0, -0.12, 0.4, 0.2);
    for (const s of [-1, 1]) {
      shape(s * 0.23, -0.52, 0.21, 0.27, s < 0 ? tone : extra);
      eye(s * 0.23, -0.58, 0.1);
      ink(pen, box, s < 0 ? [[-0.32, -0.38], [-0.23, -0.33], [-0.14, -0.38]] : [[0.14, -0.33], [0.23, -0.38], [0.32, -0.33]]);
    }
  } else if (kind === 6) { // Ball of hair
    if (!dry) for (let i = 0; i < 26; i++) pen.line(i % 4 ? tone : extra, 0.06, polar(0.22, i * 0.2417, 0, -0.4), polar(0.45 + (i % 3) * 0.04, i * 0.2417, 0, -0.4));
    if (!dry) pen.disc(tone, 0, -0.4, 0.3);
    pen.stroke(line, 0.035, (c) => { for (let i = 0; i <= 36; i++) c.lineTo(...polar(i % 2 ? 0.5 : 0.4, (i / 36) * TAU, 0, -0.4)); });
    for (const s of [-1, 1]) eye(s * 0.13, -0.46, 0.11);
    mouth(0, -0.26, 0.1, 0);
  } else if (kind === 7) { // Snail eyes and freckles
    for (const s of [-1, 1]) horn(s * 0.3, -0.56, s * 0.2, -0.12, 0.06);
    shape(0, -0.33, 0.46, 0.33);
    if (!dry) for (const [x, y] of [[-0.3, -0.2], [0.28, -0.16], [0.34, -0.32], [-0.36, -0.35]]) pen.disc(extra, x, y, 0.05);
    for (const s of [-0.18, 0, 0.18]) eye(s, -0.44 - (s === 0 ? 0.03 : 0), 0.08);
    mouth(0, -0.24, 0.2, 4);
  } else if (kind === 8) { // A ghost with a bow
    if (!dry) hatch(pen, box, tone, -0.32, 0.32, (x) => (Math.abs(x) > 0.31 ? null : [-0.46 - Math.sqrt(0.1 - x * x) * 1.15, 0]), own, 0.05);
    ink(pen, box, [[-0.33, 0.02], [-0.34, -0.44], [-0.2, -0.76], [0, -0.84], [0.2, -0.76], [0.34, -0.44], [0.33, 0.02]]);
    for (const s of [-1, 1]) {
      pen.poly(extra, [[0.16, -0.78], [0.16 + s * 0.17, -0.88], [0.16 + s * 0.17, -0.7]], 0.03);
      eye(s * 0.12, -0.5, 0.09);
    }
    mouth(0, -0.3, 0.09, 0);
  } else if (kind === 9) { // Crocodile teeth, crest
    for (const x of [-0.2, 0, 0.2]) horn(x, -0.66, 0, -0.2, 0.1);
    shape(0, -0.36, 0.38, 0.36);
    for (const s of [-1, 1]) eye(s * 0.15, -0.52, 0.09);
    pen.stroke(line, 0.036, (c) => { for (let i = 0; i <= 8; i++) c.lineTo(-0.28 + i * 0.07, -0.28 + (i % 2 ? 0.09 : 0)); });
  } else if (kind === 10) { // Striped
    shape(0, -0.42, 0.33, 0.46);
    if (!dry) for (const y of [-0.14, -0.28]) pen.line(extra, 0.075, [-0.28, y], [0.28, y + 0.02]);
    horn(0, -0.86, 0, -0.26, 0.07);
    eye(-0.13, -0.6, 0.11);
    eye(0.14, -0.6, 0.11);
    mouth(0, -0.42, 0.13, 0);
  } else if (kind === 11) { // Long nose
    shape(0, -0.36, 0.34, 0.38);
    shape(0.1, -0.3, 0.09, 0.2, extra);
    hair(-0.05, -0.74, 0.14, 3);
    for (const s of [-1, 1]) eye(0.02 + s * 0.15, -0.55, 0.1);
    ink(pen, box, [[-0.2, -0.14], [-0.08, -0.08], [0, -0.12]]);
  } else { // Mostly mouth
    shape(0, -0.36, 0.44, 0.36);
    eye(-0.12, -0.72, 0.12);
    eye(0.14, -0.7, 0.09);
    mouth(0, -0.36, 0.3, 6);
  }
}

export const feltTipMonsterBus: PatternGenerator = {
  name: 'felt-tip-monster-bus',
  displayName: 'Felt Tip Monster Bus',
  description:
    'Drawn in one afternoon with all the pens at once: a bus with eleven wheels, full of monsters. One has eaten its window, the driver has four arms and uses none of them, and at the last seat the pen ran dry.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const busSize = getParam(options, paramDefs, 'busSize');
    const monsters = getParam(options, paramDefs, 'monsters');
    const penStrokes = getParam(options, paramDefs, 'penStrokes');

    const look = lookOf(bg, fgColors);
    const { pale, single, night } = look;
    const { pen, halfX, halfY } = stageOf(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.186 * busSize, 38, 0.02);
    const [slideX, slideY, firstTone] = rolls(forkRand(rand), 3);
    const placeAt = forkPlaces(rand);
    const kinds = orderOf(rand, KINDS);

    // White paper, or a blackboard-dark sheet with bright pens
    const paper = night ? lerpColor(look.ink, bg, 0.5) : lerpColor(pale, '#ffffff', single ? 0.2 : 0.7);
    const line = night ? lerpColor(pale, look.ink, 0.04) : lerpColor(look.ink, look.brights[0], 0.06);
    const pens = paintsOf(look, night ? 0.56 : 0.58).concat(single ? [] : [near(look, 8, 0.52), near(look, 48, 0.74), near(look, 130, 0.52)]).map((tone) => distinct(paper, [tone, look.brights[0]], 60));
    const box: Box = { look, line, paper, white: lerpColor(pale, '#ffffff', single ? 0 : 0.5), pupil: look.ink, pens, step: 0.105 / penStrokes };
    const first = Math.floor(firstTone * pens.length);
    const other = (i: number, not: string) => distinct(not, [pens[wrap(i, pens.length)], pens[wrap(i + 1, pens.length)], ...pens], 70);
    const sunny = single ? pens[1] : near(look, 48, 0.76);
    const road = lerpColor(paper, night ? pale : look.ink, 0.36);

    pen.flat(paper, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const offX = (slideX - 0.5) * PERIOD;
    const offY = (slideY - 0.5) * PITCH + 0.9;
    for (let row = Math.floor((-halfY - offY - 0.6) / PITCH); offY + row * PITCH < halfY + 2.6; row++) {
      const floor = offY + row * PITCH;
      const shift = offX + wrap(row, 2) * PERIOD * 0.5;
      // Road: three quick lines of the grey pen
      for (const [k, dy] of [0.02, 0.09, 0.16].entries()) pen.stroke(k === 1 ? lerpColor(road, paper, 0.3) : road, 0.06, (c) => { for (let x = Math.floor(-halfX / 0.7 - 1) * 0.7; x < halfX + 1.4; x += 0.7) c.lineTo(x, floor + dy + Math.sin(x * 1.1 + row + k) * 0.025); });

      for (let bus = Math.floor((-halfX - shift - LONG - 2) / PERIOD); shift + bus * PERIOD < halfX + 2; bus++) {
        const x0 = shift + bus * PERIOD;
        const own = rolls(placeAt(row, bus), 8);
        const index = bus * 3 + row * 2 + first;
        const seen = (x: number, by = 0.9) => Math.abs(x) < halfX + by;
        const tone = pens[wrap(index, pens.length)];
        const strip = other(index + 2, tone);
        const [up, low] = [floor - 1.72, floor - 0.32];
        const scrawl = (k: number) => forkRand(placeAt(row, bus, 200 + k));

        // Sun and clouds over the gap between two buses
        const sx = x0 - 1.12;
        if (seen(sx, 1.4)) {
          for (let i = 0; i < 13; i++) {
            const a = (i / 13) * TAU;
            pen.line(sunny, 0.07, polar(0.42, a, sx, up + 0.12), polar(0.62 + (i % 2) * 0.12, a + 0.05, sx, up + 0.12));
          }
          hatch(pen, box, sunny, sx - 0.33, sx + 0.33, oval(sx, up + 0.12, 0.33, 0.33), scrawl(0), 0.06);
          ink(pen, box, ring(sx, up + 0.12, 0.33, 0.33, own[0]), true);
          const dark = distinct(sunny, [look.ink, pale], 80);
          for (const s of [-1, 1]) pen.disc(dark, sx + s * 0.11, up + 0.06, 0.035, 0.05);
          pen.arc(dark, 0.036, sx, up + 0.12, 0.14, 0.4, Math.PI - 0.4);
        }

        // Body, one long go with the big pen, from the last seat (dry) to the driver
        const nose = x0 + LONG;
        const span: Span = (x) => {
          const t = x - x0;
          if (t < 0.12) return [up + 0.16, low - 0.05];
          if (t > LONG - 0.5) return [up + 0.12 + (t - LONG + 0.5) * 0.7, low];
          return [up, low];
        };
        const dryEnd = x0 + 1.5;
        const parts = 14;
        for (let k = 0; k < parts; k++) {
          const [a, b] = [mix(dryEnd, nose, k / parts), mix(dryEnd, nose, (k + 1) / parts)];
          if (seen((a + b) / 2)) hatch(pen, box, tone, a, b, span, scrawl(10 + k), 0.08);
        }
        if (seen(x0 + 0.75, 1.2)) pen.at(x0 + 1.5, 0, 1, (p) => hatch(p, box, tone, 0, 1.5, (x) => span(x0 + 1.5 - x), scrawl(9), 0.08, 1), 0, true);
        // A stripe under the windows
        for (let k = 0; k < parts; k++) {
          const [a, b] = [mix(dryEnd, nose, k / parts), mix(dryEnd, nose, (k + 1) / parts)];
          if (seen((a + b) / 2)) for (const dy of [0, 0.07, 0.14]) pen.line(strip, 0.07, [a - 0.03, low - 0.36 + dy], [b + 0.03, low - 0.36 + dy + (k % 2) * 0.012]);
        }
        ink(pen, box, [[x0 + 0.12, low], [x0, low - 0.2], [x0 + 0.02, up + 0.25], [x0 + 0.24, up], [x0 + LONG * 0.35, up - 0.03], [x0 + LONG * 0.7, up + 0.02], [nose - 0.5, up], [nose - 0.08, up + 0.34], [nose + 0.06, low - 0.5], [nose, low - 0.03], [x0 + LONG * 0.6, low + 0.02], [x0 + LONG * 0.25, low - 0.02]], true, 0.06);

        // Eleven wheels, because there was room for eleven
        for (let k = 0; k < WHEELS; k++) {
          const wx = x0 + 0.5 + (k * (LONG - 1)) / (WHEELS - 1);
          if (!seen(wx)) continue;
          const r = 0.25 + (placeAt(row, bus, 40 + k)() - 0.5) * 0.06;
          const wheel = other(index + 1 + (k % 3), tone);
          pen.disc(paper, wx, floor - r, r);
          hatch(pen, box, wheel, wx - r, wx + r, oval(wx, floor - r, r, r), scrawl(40 + k), 0.04);
          ink(pen, box, ring(wx, floor - r, r, r, own[1] + k), true, 0.055);
          pen.disc(line, wx, floor - r, 0.055);
        }

        // Seven seats. The monster of the third one was hungry.
        const seatOf = (k: number) => x0 + 0.66 + k * 0.98;
        for (let k = 0; k < SEATS; k++) {
          const wx = seatOf(k);
          if (!seen(wx)) continue;
          const roll = rolls(placeAt(row, bus, 60 + k), 4);
          const [wy0, wy1] = [up + 0.2, low - 0.52];
          const eaten = k === 3;
          const frame: Dot[] = eaten
            ? [[wx - 0.4, wy1], [wx - 0.41, wy0 + 0.02], [wx - 0.12, wy0], [wx - 0.1, wy0 + 0.13], [wx + 0.02, wy0 + 0.1], [wx + 0.06, wy0 + 0.24], [wx + 0.2, wy0 + 0.2], [wx + 0.24, wy0 + 0.36], [wx + 0.38, wy0 + 0.36], [wx + 0.41, wy1]]
            : [[wx - 0.41, wy1 + 0.01], [wx - 0.4, wy0 + 0.01], [wx + 0.41, wy0 - 0.01], [wx + 0.4, wy1]];
          pen.poly(paper, frame, 0);
          pen.stroke(line, 0.045, (c) => { frame.forEach((point) => c.lineTo(...point)); c.closePath(); });
          if (roll[0] * 0.99 >= monsters) continue;
          const skin = pens[wrap(index + k * 2 + 1, pens.length)];
          const size = 0.84;
          pen.clip((c) => c.rect(wx - 0.6, wy1 - 1.35, 1.2, 1.35), () => pen.at(wx + (roll[1] - 0.5) * 0.06, wy1 + 0.04, size, (p) => monster(p, box, eaten ? KINDS - 1 : kinds[wrap(k + bus * 5 + row * 7, KINDS)], skin, other(index + k + 3, skin), placeAt(row, bus, 80 + k), pick(['smile', 'laugh', 'open', 'smile', 'sleep'] as const, roll[2]), k === 0)));
          if (eaten) for (const [dx, dy] of [[0.36, 0.02], [0.5, -0.12], [0.28, -0.16]]) pen.poly(paper, [[wx + dx, wy0 + dy], [wx + dx + 0.09, wy0 + dy - 0.05], [wx + dx + 0.07, wy0 + dy + 0.07]], 0.026);
          else if (roll[3] < 0.3) { // Waves out of the window
            pen.curve(skin, 0.09, [[wx + 0.24, wy1 - 0.02], [wx + 0.46, wy1 - 0.14], [wx + 0.44, wy1 - 0.42]]);
            for (const a of [-2.2, -1.57, -0.9]) pen.line(skin, 0.05, [wx + 0.44, wy1 - 0.42], polar(0.12, a, wx + 0.44, wy1 - 0.42));
          }
        }

        // The driver: four arms, all of them in the air
        const dx = nose - 0.62;
        if (seen(dx, 1.4)) {
          const pane: Dot[] = [[dx - 0.44, low - 0.46], [dx - 0.43, up + 0.18], [dx + 0.2, up + 0.17], [dx + 0.5, up + 0.42], [dx + 0.56, low - 0.46]];
          pen.poly(paper, pane, 0);
          pen.stroke(line, 0.045, (c) => { pane.forEach((point) => c.lineTo(...point)); c.closePath(); });
          const skin = other(index + 4, tone);
          const yes = low - 0.44;
          for (const s of [-1, 1]) for (const [k, [ax, ay]] of ([[0.46, -1.28], [0.8, -0.7]] as const).entries()) {
            pen.curve(line, 0.13, [[dx + s * 0.2, yes - 0.18 - k * 0.06], [dx + s * 0.42, yes - 0.42 + k * 0.1], [dx + s * ax, yes + ay]]);
            pen.curve(skin, 0.085, [[dx + s * 0.2, yes - 0.18 - k * 0.06], [dx + s * 0.42, yes - 0.42 + k * 0.1], [dx + s * ax, yes + ay]]);
            for (const a of [-2.3, -1.57, -0.85]) pen.line(skin, 0.055, [dx + s * ax, yes + ay], polar(0.13, a, dx + s * ax, yes + ay));
          }
          pen.at(dx, yes + 0.04, 0.8, (p) => monster(p, box, 4, skin, other(index + 5, skin), placeAt(row, bus, 99), 'laugh'));
          // A cap, and a wheel nobody holds
          pen.form(strip, (c) => {
            c.moveTo(dx - 0.22, yes - 0.52);
            c.bezierCurveTo(dx - 0.2, yes - 0.82, dx + 0.2, yes - 0.82, dx + 0.22, yes - 0.52);
            c.lineTo(dx + 0.38, yes - 0.49);
            c.closePath();
          }, 0.036, line);
          pen.stroke(line, 0.05, (c) => c.ellipse(dx + 0.36, yes - 0.08, 0.09, 0.17, 0.3, 0, TAU));
          pen.disc(sunny, nose - 0.06, low - 0.2, 0.09);
          pen.arc(line, 0.036, nose - 0.06, low - 0.2, 0.09, 0, TAU);
          for (const a of [-0.35, 0, 0.35]) pen.line(sunny, 0.055, polar(0.2, a, nose, low - 0.2), polar(0.42, a, nose, low - 0.2));
        }

        // Behind the bus: smoke, somebody who missed it, and the caps of the pens
        if (seen(x0 - 0.9, 1.6)) {
          for (const [k, r] of [0.11, 0.16].entries()) pen.stroke(road, 0.05, (c) => { for (let i = 0; i < 20; i++) c.lineTo(...polar(r * (0.3 + i / 24), i * 0.62, x0 - 0.22 - k * 0.3, low - 0.02 - k * 0.12)); });
          if (own[3] * 0.99 < monsters) {
            const skin = pens[wrap(index + 3, pens.length)];
            const mx = x0 - 1.12;
            for (const s of [-1, 1]) ink(pen, box, [[mx + s * 0.13, floor - 0.32], [mx + s * 0.2, floor - 0.12], [mx + s * 0.16, floor - 0.01], [mx + s * 0.28, floor]], false, 0.055);
            pen.at(mx, floor - 0.24, 0.92, (p) => monster(p, box, kinds[wrap(bus * 5 + row * 7 + SEATS, KINDS)], skin, other(index + 5, skin), placeAt(row, bus, 98), 'open'));
          }
        }
        for (const [k, share] of [0.2, 0.52, 0.8].entries()) {
          const [cx, turn] = [x0 + LONG * share + (own[4 + k] - 0.5) * 1.6, own[4 + k] * 5 - 2.5];
          if (!seen(cx)) continue;
          const cap = pens[wrap(index + k * 2, pens.length)];
          pen.at(cx, floor + 0.32, 1, (p) => {
            p.box(cap, -0.17, -0.065, 0.3, 0.13, [0.05, 0.02, 0.02, 0.05], 0.034);
            p.line(line, 0.03, [-0.1, -0.1], [0.08, -0.1]);
            if (k === 1) { // The pen that belongs to it
              p.box(paper, 0.3, -0.06, 0.62, 0.12, 0.02, 0.034);
              p.flat(cap, 0.8, -0.055, 0.12, 0.11);
              p.poly(cap, [[0.3, -0.05], [0.2, -0.015], [0.2, 0.015], [0.3, 0.05]], 0.026);
            }
          }, turn * 0.12);
        }
      }
    }
    ctx.restore();
  },
};
