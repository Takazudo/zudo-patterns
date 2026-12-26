import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'birdSize', label: 'Bird Size', min: 0.85, max: 1.12, step: 0.03, defaultValue: 1 },
  { type: 'slider', key: 'foundThings', label: 'Found Things', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'nests', label: 'Nests', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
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

// ── Small things, about one unit large ─────────

const starPath = (points: number, outer: number, inner: number, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) c.lineTo(...polar(i % 2 ? inner : outer, turn + (i / points) * Math.PI));
  c.closePath();
};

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

const CELL_X = 2.2;
const CELL_Y = 1.86;
const KINDS = 12;

interface Craft {
  look: Look;
  dark: string;
  white: string;
  shade: string;
  wood: string;
  steel: string;
  /** Tones of buttons, cloth and wool */
  tones: readonly string[];
}

/** Everything is glued on: it throws a small shadow to the lower right */
function glued(pen: Pen, craft: Craft, trace: (c: Ctx) => void, color: string, drop = 0.035) {
  pen.at(drop, drop * 1.3, 1, (p) => p.form(craft.shade, trace, 0));
  pen.form(color, trace);
}

const round = (x: number, y: number, r: number) => (c: Ctx) => c.arc(x, y, r, 0, TAU);

function button(pen: Pen, craft: Craft, x: number, y: number, r: number, tone: string, holes: 2 | 4, turn = 0.4) {
  const { look } = craft;
  pen.at(x, y, r, (p) => {
    p.at(0.09, 0.13, 1, (q) => q.disc(craft.shade, 0, 0, 1));
    p.ball(tone, 0, 0, 1, 1, 0, 0.08);
    p.stroke(deep(look, tone, 0.26), 0.12, (c) => c.arc(0, 0, 0.72, 0, TAU));
    p.arc(light(look, tone, 0.6), 0.1, 0, 0, 0.86, Math.PI * 1.05, Math.PI * 1.45);
    const hole = deep(look, tone, 0.75);
    const spots = holes === 2 ? [[-0.24, 0], [0.24, 0]] : [[-0.22, -0.22], [0.22, -0.22], [0.22, 0.22], [-0.22, 0.22]];
    for (const [hx, hy] of spots) p.disc(hole, hx, hy, 0.13);
    // The thread that is still in it
    const thread = distinct(tone, [craft.white, craft.dark], 80);
    if (holes === 4) for (const s of [-1, 1]) p.line(thread, 0.09, [-0.22 * s, -0.22], [0.22 * s, 0.22]);
    else p.line(thread, 0.1, [-0.24, 0], [0.24, 0]);
  }, turn);
}

/** A crown cork from above */
function cork(pen: Pen, craft: Craft, x: number, y: number, r: number, tone: string, sign: string) {
  const edge = (c: Ctx) => {
    for (let i = 0; i < 36; i++) c.lineTo(...polar(r * (i % 2 ? 1 : 0.89), (i / 36) * TAU, x, y));
    c.closePath();
  };
  glued(pen, craft, edge, craft.steel);
  pen.disc(tone, x, y, r * 0.76);
  pen.at(x, y, r * 0.42, (p) => p.form(sign, starPath(5, 1, 0.45), 0));
}

/** Thick wool with twisted strands */
function wool(pen: Pen, craft: Craft, tone: string, points: readonly Dot[], thick = 0.075) {
  pen.at(0.03, 0.04, 1, (p) => p.curve(craft.shade, thick, points));
  pen.curve(deep(craft.look, tone, 0.55), thick + 0.025, points);
  pen.curve(tone, thick, points);
  if (pen.pixel * thick < 5) return;
  const spots = sampleLimb(points, points.map(() => 1), 4);
  for (let i = 1; i < spots.length; i++) {
    const [[x0, y0], [x1, y1]] = [spots[i - 1], spots[i]];
    const a = Math.atan2(y1 - y0, x1 - x0) + 0.9;
    const [x, y] = [(x0 + x1) / 2, (y0 + y1) / 2];
    pen.line(deep(craft.look, tone, 0.26), 0.018, polar(thick * 0.42, a, x, y), polar(-thick * 0.42, a, x, y));
  }
}

/** A string that was laid as a spiral */
const coil = (x: number, y: number, r: number, turns: number, from = 0): Dot[] => Array.from({ length: Math.round(turns * 11) + 1 }, (_, i, all = Math.round(turns * 11)) => polar(0.04 + (r - 0.04) * (i / all), from + (i / all) * turns * TAU, x, y));

function patch(pen: Pen, craft: Craft, trace: (c: Ctx) => void, tone: string, marks: string, kind: number) {
  glued(pen, craft, trace, tone);
  pen.clip(trace, () => {
    if (kind === 0) for (let x = -8; x < 9; x++) for (let y = -6; y < 5; y++) pen.disc(marks, x * 0.17 + (y & 1) * 0.085, y * 0.15, 0.036);
    else if (kind === 1) for (let i = -9; i < 9; i++) pen.flat(marks, i * 0.17, -1.4, 0.075, 2.8);
    else if (kind === 2) {
      for (let i = -9; i < 9; i++) pen.flat(withAlpha(marks, 0.55), i * 0.2, -1.4, 0.09, 2.8);
      for (let i = -7; i < 7; i++) pen.flat(withAlpha(marks, 0.55), -1.6, i * 0.2, 3.2, 0.09);
    } else for (let y = -6; y < 6; y++) pen.line(marks, 0.05, ...Array.from({ length: 22 }, (_, i): Dot => [-1.5 + i * 0.14, y * 0.19 + (i % 2) * 0.08]));
  });
}

const match = (pen: Pen, craft: Craft, a: Dot, b: Dot, tip: string) => {
  pen.at(0.03, 0.04, 1, (p) => p.line(craft.shade, 0.055, a, b));
  pen.limb(craft.wood, [a, b], [0.026, 0.026], 0.02);
  pen.ball(tip, b[0], b[1], 0.055, 0.055);
};

/** Matches as legs, down to y = 0 */
const legs = (pen: Pen, craft: Craft, x: number, up: number, tip: string) => {
  for (const s of [-1, 1]) match(pen, craft, [x + s * 0.09, -up], [x + s * 0.14, -0.05], tip);
};

const beak = (pen: Pen, craft: Craft, x: number, y: number, tone: string, size = 0.2) => glued(pen, craft, (c) => {
  c.moveTo(x, y - size * 0.55);
  c.lineTo(x + size * 1.25, y);
  c.lineTo(x, y + size * 0.55);
  c.closePath();
}, tone, 0.02);

/** Looks to the right and stands on y = 0. `t` gives the tones of this bird. */
function drawBird(pen: Pen, craft: Craft, kind: number, t: (i: number) => string, own: number) {
  const { dark, white, look } = craft;
  const bill = near(look, 32, 0.62);
  const eye = (x: number, y: number, r = 0.1) => {
    button(pen, craft, x, y, r, white, 2, 0.5);
    pen.disc(dark, x + r * 0.1, y, r * 0.42);
  };
  const cloth = (trace: (c: Ctx) => void, i: number, plan: number) => patch(pen, craft, trace, t(i), distinct(t(i), [t(i + 2), white, dark], 80), plan);
  if (kind === 0) { // Two buttons and a tail of loops
    for (const [k, a] of [-0.5, -0.1, 0.3].entries()) wool(pen, craft, t(k + 2), [[-0.35, -0.6], polar(0.45, Math.PI + a - 0.18, -0.35, -0.6), polar(0.62, Math.PI + a, -0.35, -0.6), polar(0.45, Math.PI + a + 0.18, -0.35, -0.6), [-0.32, -0.56]]);
    legs(pen, craft, 0, 0.35, t(3));
    beak(pen, craft, 0.68, -1.04, bill);
    button(pen, craft, 0, -0.62, 0.45, t(0), 4);
    button(pen, craft, 0.45, -1.06, 0.29, t(1), 2, 0.2);
    eye(0.5, -1.12);
  } else if (kind === 1) { // It sees two kinds of weather
    legs(pen, craft, 0, 0.35, t(1));
    cloth((c) => c.ellipse(0, -0.72, 0.55, 0.62, 0, 0, TAU), 0, 3);
    for (const s of [-1, 1]) cloth((c) => c.ellipse(s * 0.56, -0.6, 0.14, 0.34, s * -0.3, 0, TAU), 2, 1);
    button(pen, craft, -0.22, -0.96, 0.25, near(look, 48, 0.78), 4);
    button(pen, craft, 0.24, -0.94, 0.19, near(look, 210, 0.5), 2, 1.2);
    glued(pen, craft, (c) => {
      c.moveTo(-0.13, -0.72);
      c.lineTo(0.15, -0.72);
      c.lineTo(0.01, -0.5);
      c.closePath();
    }, bill, 0.02);
    // Sun over one eye, a cloud over the other
    pen.at(-0.5, -1.5, 0.17, (p) => p.form(near(look, 48, 0.76), starPath(9, 1, 0.62), 0.12));
    pen.form(white, (c) => {
      for (const [x, y, r] of [[0.4, -1.5, 0.11], [0.54, -1.57, 0.14], [0.7, -1.49, 0.1]]) {
        c.moveTo(x + r, y);
        c.arc(x, y, r, 0, TAU);
      }
    }, 0.02);
    for (const x of [0.42, 0.55, 0.68]) pen.line(near(look, 210, 0.5), 0.028, [x, -1.33], [x - 0.03, -1.23]);
  } else if (kind === 2) { // All tail
    for (let i = 0; i < 7; i++) {
      const a = Math.PI * (0.86 + i * 0.115);
      const [x, y] = polar(0.98, a, 0.1, -0.5);
      wool(pen, craft, t(i), [[0.1, -0.5], polar(0.5, a, 0.1, -0.5), [x, y]], 0.06);
      button(pen, craft, x, y, 0.16, t(i + 1), i % 2 ? 2 : 4, a);
    }
    legs(pen, craft, 0.2, 0.3, t(1));
    beak(pen, craft, 0.52, -0.62, bill, 0.14);
    button(pen, craft, 0.24, -0.5, 0.25, t(0), 2);
    eye(0.36, -0.64, 0.075);
  } else if (kind === 3) { // Spiral of string
    wool(pen, craft, t(1), [[-0.35, -0.7], [-0.7, -0.95], [-0.95, -0.8]], 0.07);
    wool(pen, craft, t(2), [[-0.35, -0.6], [-0.75, -0.7], [-0.98, -0.5]], 0.07);
    legs(pen, craft, -0.02, 0.25, t(3));
    wool(pen, craft, t(0), coil(0, -0.62, 0.42, 4), 0.082);
    beak(pen, craft, 0.67, -1.05, bill);
    wool(pen, craft, t(0), coil(0.45, -1.05, 0.22, 2, 1), 0.082);
    eye(0.5, -1.1, 0.09);
  } else if (kind === 4) { // Cork from a bottle
    for (const [i, a] of [0.12, 0.42, -0.2].entries()) match(pen, craft, [-0.25, -0.62], polar(0.62, Math.PI + a, -0.25, -0.62), t(i + 1));
    legs(pen, craft, 0, 0.3, t(1));
    cork(pen, craft, 0, -0.62, 0.44, t(0), white);
    beak(pen, craft, 0.68, -1.12, bill);
    cork(pen, craft, 0.44, -1.1, 0.28, t(2), t(2));
    eye(0.48, -1.12, 0.12);
    for (const s of [-0.1, 0.02, 0.14]) wool(pen, craft, t(3), [[0.4 + s, -1.36], [0.34 + s * 2, -1.56]], 0.045);
  } else if (kind === 5) { // Half a circle of cloth
    cloth((c) => {
      c.moveTo(-0.45, -0.9);
      c.lineTo(-1.02, -1.12);
      c.lineTo(-0.98, -0.72);
      c.closePath();
    }, 1, 1);
    legs(pen, craft, 0, 0.42, t(2));
    cloth((c) => {
      c.arc(0, -0.9, 0.62, 0, Math.PI);
      c.closePath();
    }, 0, 0);
    cloth((c) => {
      c.arc(-0.08, -0.86, 0.3, 0, Math.PI);
      c.closePath();
    }, 2, 2);
    beak(pen, craft, 0.72, -1.14, bill);
    button(pen, craft, 0.48, -1.14, 0.28, t(1), 4);
    eye(0.54, -1.18, 0.09);
  } else if (kind === 6) { // Tall, on very long legs
    for (const s of [-1, 1]) wool(pen, craft, t(1), [[-0.12 + s * 0.09, -0.9], [-0.1 + s * 0.14, -0.45], [-0.12 + s * 0.12, -0.04], [0.04 + s * 0.12, -0.04]], 0.05);
    wool(pen, craft, t(0), [[0.1, -0.95], [0.36, -1.1], [0.22, -1.34], [0.44, -1.48]], 0.085);
    cloth((c) => c.ellipse(-0.15, -0.94, 0.5, 0.29, -0.15, 0, TAU), 0, 3);
    button(pen, craft, -0.2, -0.95, 0.19, t(2), 4);
    beak(pen, craft, 0.58, -1.45, bill, 0.22);
    button(pen, craft, 0.46, -1.48, 0.17, t(0), 2);
    eye(0.48, -1.5, 0.07);
  } else if (kind === 7) { // Matches all over
    for (let i = 0; i < 9; i++) {
      const a = Math.PI * (0.62 + i * 0.13);
      match(pen, craft, polar(0.25, a, 0, -0.62), polar(0.66, a, 0, -0.62), t(i % 3 + 1));
    }
    legs(pen, craft, 0.05, 0.35, t(1));
    cloth(round(0.02, -0.62, 0.39), 0, 0);
    beak(pen, craft, 0.38, -0.66, bill, 0.22);
    eye(0.18, -0.72, 0.13);
  } else if (kind === 8) { // Flies by the wool
    const wing = (s: number) => cloth((c) => {
      c.moveTo(-0.15, -0.75);
      c.quadraticCurveTo(-0.5 * s - 0.1, -1.5, -0.35 - s * 0.35, -1.52);
      c.quadraticCurveTo(0.35, -1.3, 0.3, -0.72);
      c.closePath();
    }, s > 0 ? 2 : 1, s > 0 ? 1 : 2);
    wing(-0.6);
    cloth((c) => {
      c.moveTo(-0.5, -0.62);
      c.lineTo(-1.05, -0.4);
      c.lineTo(-0.96, -0.78);
      c.closePath();
    }, 1, 1);
    cloth((c) => c.ellipse(0, -0.64, 0.62, 0.3, -0.1, 0, TAU), 0, 0);
    wing(1);
    beak(pen, craft, 0.78, -0.82, bill);
    button(pen, craft, 0.56, -0.82, 0.24, t(0), 2);
    eye(0.62, -0.86, 0.085);
    wool(pen, craft, t(3), [[0.0, -0.36], [-0.12, -0.18], [0.1, -0.08], [-0.06, 0.02]], 0.045);
  } else if (kind === 9) { // A pile of buttons
    legs(pen, craft, 0, 0.2, t(4));
    for (const [i, [x, y, r]] of ([[0, -0.42, 0.34], [0.05, -0.86, 0.27], [0.02, -1.22, 0.21]] as const).entries()) button(pen, craft, x, y, r, t(i), i % 2 ? 2 : 4, i);
    beak(pen, craft, 0.2, -1.2, bill, 0.18);
    eye(0.08, -1.28, 0.075);
    for (const s of [-1, 1]) wool(pen, craft, t(3), [[s * 0.28, -0.6], [s * 0.6, -0.8], [s * 0.66, -0.46], [s * 0.32, -0.42]], 0.06);
    pen.at(0.02, -1.42, 0.2, (p) => p.poly(near(look, 46, 0.74), [[-0.7, 0], [-0.9, -0.95], [-0.35, -0.4], [0, -1.1], [0.35, -0.4], [0.9, -0.95], [0.7, 0]], 0.1));
  } else if (kind === 10) { // Zip and safety pin: a swimmer
    wool(pen, craft, t(1), [[-0.62, -0.5], [-0.95, -0.85], [-0.74, -0.98], [-0.6, -0.72]], 0.075);
    cloth((c) => {
      c.moveTo(-0.8, -0.62);
      c.quadraticCurveTo(-0.7, 0, 0, 0);
      c.quadraticCurveTo(0.62, 0, 0.66, -0.62);
      c.quadraticCurveTo(0, -0.42, -0.8, -0.62);
    }, 0, 2);
    for (let i = 0; i < 6; i++) pen.box(craft.steel, -0.42 + i * 0.13, -0.36 + (i % 2) * 0.05, 0.08, 0.13, 0.015, 0.014);
    wool(pen, craft, t(0), [[0.52, -0.5], [0.4, -0.85], [0.52, -1.1]], 0.12);
    beak(pen, craft, 0.72, -1.14, bill);
    button(pen, craft, 0.52, -1.14, 0.24, t(2), 4);
    eye(0.57, -1.18, 0.08);
  } else { // Owl made of two corks
    legs(pen, craft, 0, 0.25, t(2));
    cloth((c) => c.roundRect(-0.46, -1.2, 0.92, 1.04, [0.2, 0.2, 0.44, 0.44]), 0, 3);
    for (const s of [-1, 1]) {
      glued(pen, craft, (c) => {
        c.moveTo(s * 0.12, -1.18);
        c.lineTo(s * 0.46, -1.45);
        c.lineTo(s * 0.46, -1.02);
        c.closePath();
      }, t(1), 0.02);
      cork(pen, craft, s * 0.21, -0.92, 0.22, white, white);
      pen.disc(dark, s * 0.2, -0.92, 0.075);
      if (own > 0.5) pen.arc(t(1), 0.045, s * 0.21, -0.92, 0.13, Math.PI, TAU);
    }
    glued(pen, craft, (c) => {
      c.moveTo(-0.09, -0.8);
      c.lineTo(0.09, -0.8);
      c.lineTo(0, -0.62);
      c.closePath();
    }, bill, 0.02);
    for (const [x, y] of [[-0.18, -0.44], [0.02, -0.4], [0.2, -0.45]]) button(pen, craft, x, y, 0.08, t(3), 2);
  }
}

export const buttonStringBirds: PatternGenerator = {
  name: 'button-string-birds',
  displayName: 'Button String Birds',
  description:
    'Birds glued from buttons, string and leftovers, and very proud of it. One has two different eyes and sees two kinds of weather, one is nearly all tail, an egg in the nest is a bead, and the bottle of glue is worshipped.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const birdSize = getParam(options, paramDefs, 'birdSize');
    const foundThings = getParam(options, paramDefs, 'foundThings');
    const nests = getParam(options, paramDefs, 'nests');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const { pen, halfX, halfY } = stageOf(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.184, 38, 0.018);
    const [slideX, slideY, firstTone] = rolls(forkRand(rand), 3);
    const placeAt = forkPlaces(rand);
    const thingAt = forkPlaces(rand);
    const kinds = orderOf(rand, KINDS);

    const card = single ? toned(look, look.brights[0], night ? 0.2 : 0.9) : night ? lerpColor(ink, near(look, 215, 0.3), 0.3) : lerpColor(pale, near(look, 36, 0.8), 0.14);
    const dark = lerpColor(ink, near(look, 220, 0.2), 0.15);
    const tones = [...paintsOf(look, 0.52), ...paintsOf(look, 0.7)].map((tone) => distinct(card, [tone, night ? pale : ink], 60));
    const craft: Craft = { look, dark, white: lerpColor(pale, '#ffffff', single ? 0 : 0.5), shade: withAlpha(ink, night ? 0.45 : 0.2), wood: near(look, 36, 0.68), steel: lerpColor(ink, pale, 0.66), tones };
    const pencil = lerpColor(card, night ? pale : ink, night ? 0.26 : 0.22);
    const first = Math.floor(firstTone * tones.length);

    pen.flat(card, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    const offX = (slideX - 0.5) * CELL_X;
    const offY = (slideY - 0.5) * CELL_Y + 0.7;
    const [row0, row1] = [Math.floor((-halfY - offY - 0.4) / CELL_Y), Math.ceil((halfY - offY + 1.8) / CELL_Y)];

    const things: { y: number; draw: () => void }[] = [];
    for (let row = row0; row <= row1; row++) {
      const floor = offY + row * CELL_Y;
      const shift = offX + wrap(row, 2) * CELL_X * 0.5;
      // The pencil line on which they should have been glued
      pen.stroke(pencil, 0.024, (c) => { for (let x = Math.floor(-halfX / 0.4 - 1) * 0.4; x < halfX + 0.8; x += 0.4) c.lineTo(x, floor + 0.05 + Math.sin(x * 1.7 + row * 2) * 0.03); });
      for (let col = Math.floor((-halfX - shift - 1.4) / CELL_X); shift + col * CELL_X < halfX + 1.4; col++) {
        const own = rolls(placeAt(row, col), 8);
        const index = col + row * 5;
        // One place in thirteen belongs to the glue
        const place = wrap(col + row * 5, KINDS + 1);
        const x = shift + col * CELL_X + (own[0] - 0.5) * 0.14;
        const y = floor + (own[1] - 0.5) * 0.12;
        const t = (i: number) => tones[wrap(first + index * 3 + row + i * 2, tones.length)];
        const tones2 = (i: number) => (i === 0 ? t(0) : distinct(t(0), [t(i), t(i + 1), t(i + 3), craft.white], 70));

        // Pencil marks: a circle where a bird was planned
        if (own[2] < 0.5) pen.stroke(pencil, 0.024, (c) => c.ellipse(x + 0.06, y - 0.7, 0.86, 0.72, 0.1, own[3] * 6, own[3] * 6 + 2.4));

        if (place === KINDS) {
          things.push({ y, draw: () => pen.at(x, y, 1, (p) => {
            for (let i = 0; i < 11; i++) p.line(near(look, 46, 0.72), 0.05, polar(0.86, Math.PI * (1 + i / 10), 0, -0.72), polar(1.02 + (i % 2) * 0.08, Math.PI * (1 + i / 10), 0, -0.72));
            patch(p, craft, (c) => c.roundRect(-0.52, -0.16, 1.04, 0.18, 0.03), tones2(1), craft.white, 1);
            const flask = (c: Ctx) => {
              c.moveTo(-0.3, -0.16);
              c.lineTo(-0.34, -0.86);
              c.quadraticCurveTo(-0.32, -1.06, -0.13, -1.1);
              c.lineTo(0.13, -1.1);
              c.quadraticCurveTo(0.32, -1.06, 0.34, -0.86);
              c.lineTo(0.3, -0.16);
              c.closePath();
            };
            glued(p, craft, flask, craft.white);
            glued(p, craft, (c) => {
              c.moveTo(-0.15, -1.1);
              c.lineTo(-0.05, -1.42);
              c.lineTo(0.05, -1.42);
              c.lineTo(0.15, -1.1);
              c.closePath();
            }, near(look, 4, 0.5), 0.02);
            p.clip(flask, () => p.flat(near(look, 210, 0.5), -0.5, -0.8, 1, 0.42));
            const eye = distinct(near(look, 210, 0.5), [craft.white, dark], 90);
            for (const s of [-1, 1]) p.arc(eye, 0.032, s * 0.11, -0.6, 0.05, Math.PI, TAU);
            p.arc(eye, 0.032, 0, -0.56, 0.06, 0.3, 2.84);
            p.limb(craft.white, [[0.05, -1.4], [0.12, -1.3], [0.12, -1.18]], [0.03, 0.035, 0.05], 0.014);
            // Three small birds bow to it
            for (const [bx, s, k] of [[-0.78, 0.4, 0], [0.8, 0.42, 9], [1.16, 0.34, 7]] as const) p.at(bx, 0.03, s, (q) => drawBird(q, craft, k, (i) => tones2(i + k), 0), bx < 0 ? 0.32 : -0.32, bx > 0);
          }) });
          continue;
        }
        const kind = kinds[place];
        things.push({ y, draw: () => pen.at(x, y, birdSize, (p) => drawBird(p, craft, kind, tones2, own[4]), (own[5] - 0.5) * 0.12, own[6] < 0.42) });

        // Between two birds lies a nest, or what is left over
        const nx = x + CELL_X / 2;
        const ny = y + 0.06;
        const [a, b, c] = rolls(thingAt(row, col), 3);
        if (wrap(index, 3) === 0) {
          if (a * 0.99 < nests) things.push({ y: ny + 0.1, draw: () => pen.at(nx, ny + 0.06, 0.92, (p) => {
            const eggs: readonly Dot[] = [[-0.19, -0.33], [0.02, -0.4], [0.21, -0.32]];
            eggs.forEach(([ex, ey], i) => {
              if (i === Math.floor(b * 3)) { // The bead
                button(p, craft, ex, ey, 0.13, t(3), 2);
              } else {
                glued(p, craft, (g) => g.ellipse(ex, ey, 0.12, 0.16, (i - 1) * 0.2, 0, TAU), light(look, t(1), 0.6), 0.02);
                for (const [sx, sy] of [[-0.04, -0.05], [0.04, 0.0], [-0.02, 0.06]]) p.disc(t(1), ex + sx, ey + sy, 0.018);
              }
            });
            const straw = tones2(4);
            for (let i = 0; i < 4; i++) wool(p, craft, i % 2 ? straw : light(look, straw, 0.3), Array.from({ length: 7 }, (_, k): Dot => [-0.42 + i * 0.03 + k * (0.14 - i * 0.01), -0.26 + i * 0.075 + Math.sin((k / 6) * Math.PI) * 0.07]), 0.07);
          }) });
        } else if (a * 0.99 < foundThings) things.push({ y: ny, draw: () => {
          const [px, py] = [nx, ny - 0.12 - c * 0.2];
          if (b < 0.3) button(pen, craft, px, py, 0.12 + c * 0.05, t(2), c < 0.5 ? 2 : 4, c * 6);
          else if (b < 0.5) {
            match(pen, craft, [px - 0.16, py + 0.08], [px + 0.14, py - 0.06], t(3));
            match(pen, craft, [px - 0.14, py - 0.06], [px + 0.12, py + 0.1], t(3));
          } else if (b < 0.72) cork(pen, craft, px, py, 0.15, t(4), craft.white);
          else wool(pen, craft, t(1), [[px - 0.2, py + 0.1], [px - 0.08, py - 0.08], [px + 0.04, py + 0.08], [px + 0.18, py - 0.06]], 0.05);
        } });
      }
    }
    things.sort((a, b) => a.y - b.y);
    for (const { draw } of things) draw();
    ctx.restore();
  },
};
