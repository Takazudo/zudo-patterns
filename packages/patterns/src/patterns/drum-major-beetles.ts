import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'drumSize', label: 'Drum Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'drumDesigns', label: 'Drum Designs', min: 3, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'marchers', label: 'Marchers', min: 0.55, max: 1, step: 0.05, defaultValue: 1 },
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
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

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

/** Corners of a star, or of a cog with a high `inner` */
const starDots = (x: number, y: number, r: number, inner = 0.45, points = 5, turn = -Math.PI / 2): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

/** The things that most scenes need, in colours of the palette that differ from each other */
interface Paints {
  look: Look;
  white: string;
  line: string;
  red: string;
  blue: string;
  green: string;
  gold: string;
  pink: string;
  wood: string;
  /** Strong colours in turn, at least five */
  pool: readonly string[];
}

function paintsOf(look: Look): Paints {
  const { ink, pale, single, brights } = look;
  const flat = fewHues(look);
  const at = (hue: number, level: number, alone: number) => (single ? lerpColor(ink, pale, alone) : near(look, hue, flat ? alone : level));
  const pool = Array.from({ length: Math.max(6, brights.length) }, (_, i) => toned(look, brights[i % brights.length], [0.5, 0.68, 0.36, 0.6, 0.78, 0.44][i % 6]));
  return {
    look,
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    line: lerpColor(ink, single ? ink : near(look, 230, 0.2), 0.25),
    red: at(4, 0.44, 0.4),
    blue: at(215, 0.4, 0.3),
    green: at(140, 0.46, 0.52),
    gold: at(44, 0.7, 0.74),
    pink: at(350, 0.72, 0.82),
    wood: at(28, 0.42, 0.46),
    pool,
  };
}

/** Twelve bold ornaments for a disc with a radius of one. The ground is already there; clip first. */
function roundel(pen: Pen, kind: number, a: string, b: string, c: string) {
  const wedge = (from: number, to: number, r = 1.1): Dot[] => [[0, 0], polar(r, from), polar(r * 1.05, (from + to) / 2), polar(r, to)];
  const ring = (count: number, draw: (i: number, angle: number) => void) => {
    for (let i = 0; i < count; i++) draw(i, (i / count) * TAU - Math.PI / 2);
  };
  const way = wrap(kind, 12);
  if (way === 0) {
    pen.facet(a, ...starDots(0, 0, 0.94, 0.5, 8));
    pen.disc(b, 0, 0, 0.36);
    pen.disc(c, 0, 0, 0.16);
  } else if (way === 1) for (const [r, tone] of [[0.82, a], [0.6, c], [0.4, b], [0.18, c]] as const) pen.disc(tone, 0, 0, r);
  else if (way === 2) {
    ring(10, (i, angle) => i % 2 && pen.facet(a, ...wedge(angle, angle + TAU / 10)));
    pen.disc(b, 0, 0, 0.34);
  } else if (way === 3) {
    ring(7, (_, angle) => pen.disc(a, ...polar(0.52, angle), 0.38, 0.2, angle));
    pen.disc(b, 0, 0, 0.24);
  } else if (way === 4) for (let j = -2; j < 2; j++) for (let i = -2; i < 2; i++) pen.flat((i + j) % 2 ? a : c, i * 0.5, j * 0.5, 0.5, 0.5);
  else if (way === 5) {
    pen.facet(a, ...starDots(0, 0, 0.96, 0.76, 14));
    pen.facet(c, ...starDots(0, 0, 0.66, 0.7, 14));
    pen.disc(b, 0, 0, 0.32);
  } else if (way === 6) pen.stroke(a, 0.2, (g) => {
    for (let i = 0; i <= 60; i++) g.lineTo(...polar(0.05 + i * 0.0145, i * 0.27));
  });
  else if (way === 7) {
    for (let i = -2; i <= 2; i++) pen.facet(i % 2 ? b : a, [i * 0.42, -0.62 + Math.abs(i) * 0.1], [i * 0.42 + 0.21, 0], [i * 0.42, 0.62 - Math.abs(i) * 0.1], [i * 0.42 - 0.21, 0]);
  } else if (way === 8) {
    ring(8, (i, angle) => pen.disc(i % 2 ? a : b, ...polar(0.62, angle), 0.19));
    pen.disc(a, 0, 0, 0.27);
  } else if (way === 9) for (let i = -3; i < 4; i++) pen.line(i % 2 ? b : a, 0.17, ...Array.from({ length: 9 }, (_, k): Dot => [-1.2 + k * 0.3, i * 0.32 + (k % 2) * 0.2 - 0.1]));
  else if (way === 10) {
    ring(12, (i, angle) => pen.facet(i % 2 ? a : b, polar(0.46, angle - 0.2), polar(0.94, angle), polar(0.46, angle + 0.2)));
    pen.disc(a, 0, 0, 0.36);
    pen.disc(c, 0, 0, 0.2);
  } else {
    ring(9, (_, angle) => pen.arc(a, 0.13, ...polar(0.66, angle), 0.23, angle - 1.57, angle + 1.57));
    ring(5, (_, angle) => pen.disc(b, ...polar(0.24, angle), 0.15));
  }
}

// ── The parade. A beetle stands on y = 0 and is one and a half high with its hat. ─────────

const PAIR = 1.92;
const HIGH = 2.12;

interface Band extends Paints {
  skin: string;
  grass: string;
  soil: string;
}
interface Beetle {
  shell: string;
  mark: string;
  coat: string;
  trim: string;
  hat: string;
  plan: number;
}
type Feeling = 'smile' | 'open' | 'shut' | 'puff';

/** A drum from the front with a radius of one */
function drum(pen: Pen, band: Band, kind: number, tone: number) {
  const { look, pool, skin, gold, line } = band;
  const hoop = pool[wrap(tone, pool.length)];
  const mark = distinct(skin, [hoop, line], 110);
  const second = distinct(mark, [pool[wrap(tone + 2, pool.length)], pool[wrap(tone + 3, pool.length)], gold, line], 100);
  pen.ball(hoop, 0, 0, 1);
  if (pen.pixel > 20) for (let i = 0; i < 12; i++) pen.disc(distinct(hoop, [gold, band.white, line], 80), ...polar(0.91, (i / 12) * TAU + 0.13), 0.06);
  pen.ball(skin, 0, 0, 0.82, undefined, 0, 0.04);
  pen.clip((c) => c.arc(0, 0, 0.8, 0, TAU), () => {
    pen.at(0, 0, 0.8, (p) => roundel(p, kind, mark, second, skin));
    pen.arc(withAlpha(look.ink, 0.13), 0.1, 0.03, 0.05, 0.8, -0.6, 2.2);
  });
}

function drawBeetle(pen: Pen, band: Band, own: Beetle, step: number, feeling: Feeling, hands: readonly [Dot, Dot], sash: boolean, spots = false) {
  const { look, line, gold } = band;
  const { shell, mark, coat, trim, hat, plan } = own;
  const dark = deep(look, shell, 0.45);
  // Never a dark face: chitin as light as paper, with small eyes
  const face = toned(look, shell, 0.86);
  // The wing cases stand out on both sides
  for (const s of [-1, 1]) {
    const wing: Dot[] = [[s * 0.03, -1.02], [s * 0.26, -0.98], [s * 0.42, -0.66], [s * 0.36, -0.28], [s * 0.12, -0.14], [s * 0.02, -0.3]];
    pen.blob(shell, wing);
    pen.clip((c) => traceSmooth(c, wing), () => {
      if (spots) for (const [x, y] of [[0.26, -0.84], [0.33, -0.52], [0.16, -0.6], [0.2, -0.3]]) pen.disc(line, s * x, y, 0.062);
      else if (plan === 0) for (const y of [-0.86, -0.62, -0.38]) pen.line(mark, 0.075, [0, y], [s * 0.5, y + 0.1]);
      else if (plan === 1) pen.limb(mark, [[s * 0.3, -1.0], [s * 0.33, -0.6], [s * 0.2, -0.2]], [0.03, 0.06, 0.03], 0);
      else if (plan === 2) for (const [x, y] of [[0.28, -0.8], [0.34, -0.55], [0.26, -0.34]]) pen.disc(mark, s * x, y, 0.055);
      pen.limb(light(look, shell, 0.65), [[s * 0.29, -0.9], [s * 0.37, -0.68]], [0.018, 0.02], 0);
    });
  }
  for (const s of [-1, 1]) {
    const foot: Dot = [s * 0.16 + step * 0.05, s === step ? -0.1 : 0];
    pen.limb(dark, [[s * 0.1, -0.26], [s * 0.2, -0.14 + (s === step ? -0.08 : 0)], [foot[0], foot[1] - 0.05]], [0.05, 0.042, 0.036]);
    pen.ball(trim, foot[0] + s * 0.045, foot[1] - 0.035, 0.095, 0.05);
  }
  const body: Dot[] = [[0, -0.98], [0.17, -0.92], [0.22, -0.6], [0.17, -0.27], [0, -0.2], [-0.17, -0.27], [-0.22, -0.6], [-0.17, -0.92]];
  pen.blob(coat, body);
  if (sash) pen.clip((c) => traceSmooth(c, body), () => {
    pen.line(trim, 0.11, [-0.26, -0.92], [0.24, -0.34]);
    for (const y of [-0.76, -0.56, -0.4]) pen.disc(gold, 0.06, y, 0.026);
  });
  // The middle pair of legs rests on the hips
  for (const s of [-1, 1]) pen.limb(dark, [[s * 0.16, -0.56], [s * 0.38, -0.48], [s * 0.29, -0.3]], [0.034, 0.03, 0.022]);
  pen.at(0, -1.08, 0.215, (head) => {
    for (const s of [-1, 1]) {
      head.curve(line, 0.13, [[s * 0.4, -0.5], [s * 1.1, -0.9], [s * 1.5, -0.55]]);
      head.ball(gold, s * 1.5, -0.52, 0.2);
    }
    head.ball(face, 0, 0, 1.02, 0.94);
    for (const s of [-1, 1]) {
      const x = s * 0.4;
      if (feeling === 'shut') head.arc(line, 0.13, x, 0.04, 0.2, Math.PI + 0.2, TAU - 0.2);
      else head.disc(line, x + step * 0.06, -0.04, 0.13, 0.18);
      head.disc(withAlpha(band.pink, 0.75), s * 0.7, 0.34, 0.17, 0.11);
    }
    if (feeling === 'open') head.disc(line, 0, 0.42, 0.13, 0.15);
    else if (feeling === 'puff') head.line(line, 0.11, [-0.1, 0.42], [0.1, 0.42]);
    else head.arc(line, 0.11, 0, 0.16, 0.34, 0.6, Math.PI - 0.6);
    // The pincers of a stag beetle
    for (const s of [-1, 1]) head.limb(dark, [[s * 0.52, 0.78], [s * 0.62, 1.14], [s * 0.26, 1.24]], [0.12, 0.1, 0.03]);
    // A tall hat with a feather
    head.limb(trim, [[0.1, -1.7], [0.24, -2.3], [0.66, -2.35]], [0.14, 0.27, 0.1]);
    head.poly(hat, [[-0.66, -0.66], [-0.8, -1.72], [0.8, -1.72], [0.66, -0.66]]);
    head.box(gold, -0.76, -0.86, 1.52, 0.24, 0.1);
    head.flat(gold, -0.79, -1.72, 1.58, 0.16);
    head.ball(trim, 0, -1.24, 0.2);
  }, step * 0.05, false, 0.11);
  for (const i of [0, 1]) {
    const from: Dot = [i ? 0.19 : -0.19, -0.86];
    pen.limb(coat, [from, elbow(from, hands[i], 0.22, 0.22, i ? -1 : 1), hands[i]], [0.06, 0.05, 0.042]);
    pen.ball(gold, from[0], from[1] - 0.02, 0.08, 0.055);
    pen.ball(face, ...hands[i], 0.055);
  }
}

const stick = (pen: Pen, band: Band, from: Dot, to: Dot) => {
  pen.line(band.line, 0.062, from, to);
  pen.line(band.wood, 0.038, from, to);
  pen.ball(band.white, ...to, 0.056);
};

/** Marches with a drum on its belly */
function drummer(pen: Pen, band: Band, own: Beetle, step: number, feeling: Feeling, size: number, kind: number, tone: number) {
  const r = 0.37 * size;
  const [beatX, beatY] = [r * 0.62, -0.46 - r * 0.42];
  drawBeetle(pen, band, own, step, feeling, [[-0.44, step < 0 ? -1.02 : -0.74], [0.44, step > 0 ? -1.02 : -0.74]], true);
  pen.at(0, -0.46, r, (p) => drum(p, band, kind, tone), step * 0.08, false, 0.07);
  for (const s of [-1, 1]) {
    const up = s === step;
    const hand: Dot = [s * 0.44, up ? -1.02 : -0.74];
    stick(pen, band, [hand[0] + s * 0.06, hand[1] + (up ? 0.05 : -0.05)], up ? [s * 0.2, -1.18 + 0.28] : [s * beatX * 0.7, beatY + 0.12]);
    pen.ball(toned(band.look, own.shell, 0.86), ...hand, 0.055);
  }
}

function drawWorm(pen: Pen, band: Band, tone: string, asleep: boolean) {
  const { line, gold } = band;
  const belly = light(band.look, tone, 0.4);
  // It holds a horn to the ground above
  pen.limb(tone, [[-0.62, 0.17], [-0.4, 0.05], [-0.18, 0.2], [0.05, 0.16], [0.12, 0.0]], [0.05, 0.085, 0.09, 0.09, 0.1]);
  for (const [x, y] of [[-0.5, 0.09], [-0.36, 0.06], [-0.22, 0.17], [-0.06, 0.21]]) pen.arc(belly, 0.022, x, y, 0.06, 0.4, 2.4);
  pen.ball(tone, 0.13, -0.02, 0.14, 0.13);
  for (const x of [0.09, 0.19]) if (asleep) pen.arc(line, 0.022, x, -0.03, 0.03, 0.1, Math.PI - 0.1);
  else pen.disc(line, x, -0.03, 0.022, 0.028);
  pen.arc(line, 0.02, 0.14, 0.02, 0.045, 0.3, Math.PI - 0.3);
  pen.poly(gold, [[0.23, -0.02], [0.29, 0.02], [0.44, -0.12], [0.3, -0.16]]);
  for (const r of [0.1, 0.17]) pen.arc(band.white, 0.024, 0.42, -0.2, r, -1.2, 0.2);
}

// scheme-mode: semantic — bg tints the meadow, foregrounds for shells, coats and drums
export const drumMajorBeetles: PatternGenerator = {
  name: 'drum-major-beetles',
  displayName: 'Drum Major Beetles',
  description:
    'The beetles march with drums larger than themselves: one drum has rolled away and its owner runs after it, two carry the biggest, a ladybird twirls the stick, and a worm listens from below through the ground.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const drumSize = getParam(options, paramDefs, 'drumSize');
    const drumDesigns = Math.round(getParam(options, paramDefs, 'drumDesigns'));
    const marchers = getParam(options, paramDefs, 'marchers');

    const look = lookOf(bg, fgColors);
    const paints = paintsOf(look);
    const { white, line, green, gold, red, pool, pink, wood } = paints;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.202, 60);
    const [slideX, slideY, first, turnOver] = rolls(forkRand(rand), 4);
    const designs = deckOf(rand, 12);
    const placeAt = forkPlaces(rand);
    const { night, single, ink, pale } = look;
    const sky = night ? lerpColor(bg, single ? pale : green, single ? 0.1 : 0.22) : lerpColor(bg, single ? ink : near(look, 90, 0.8), single ? 0.06 : 0.5);
    const band: Band = {
      ...paints,
      skin: lerpColor(white, gold, single ? 0 : 0.12),
      grass: single ? lerpColor(ink, pale, night ? 0.3 : 0.5) : lerpColor(near(look, 130, night ? 0.36 : 0.5), sky, 0.12),
      soil: single ? lerpColor(ink, pale, night ? 0.2 : 0.3) : near(look, 24, night ? 0.2 : 0.3),
    };
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.026);
    pen.flat(sky, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    const [offX, offY] = [(slideX - 0.5) * PAIR, (slideY - 0.5) * 0.5 + 0.72];

    for (const row of repeats(offY, HIGH, hy, HIGH)) {
      const y = offY + row * HIGH;
      const shift = offX + wrap(row, 2) * PAIR * 0.42;
      const way = wrap(row, 2) ? -1 : 1;
      const ground = (x: number) => y + Math.sin(x * 0.9 + row * 2.1) * 0.05;
      const land = (c: Ctx, down: number) => {
        const steps = Math.ceil((hx * 2 + 0.6) / 0.25);
        const at = (i: number) => -hx - 0.3 + i * 0.25;
        for (let i = 0; i <= steps; i++) c.lineTo(at(i), ground(at(i)) + down);
        for (let i = steps; i >= 0; i--) c.lineTo(at(i), y + 0.54 + Math.sin(at(i) * 1.7 + row) * 0.04);
        c.closePath();
      };
      // Long blades bend over the parade
      const blades = lerpColor(sky, band.grass, 0.36);
      for (const i of repeats(shift, 0.48, hx, 1.2)) {
        const [a, b, c] = rolls(placeAt(row, i, 2), 3);
        const x = shift + i * 0.48;
        const lean = (a - 0.5) * 1.5;
        pen.limb(b < 0.5 ? blades : lerpColor(sky, band.grass, 0.2), [[x, y + 0.1], [x + lean * 0.2, y - 0.9], [x + lean, y - 1.1 - c * 0.42]], [0.16, 0.15, 0.012], 0);
      }
      pen.form(band.grass, (c) => land(c, -0.05), 0.026);
      pen.form(band.soil, (c) => land(c, 0.13), 0);
      for (const i of repeats(shift, 0.31, hx)) {
        const [a, b] = rolls(placeAt(row, i, 3), 2);
        const x = shift + i * 0.31;
        pen.facet(band.grass, [x - 0.1, ground(x) + 0.1], [x + (a - 0.5) * 0.1, ground(x) + 0.19 + b * 0.1], [x + 0.1, ground(x) + 0.1]);
        pen.disc(lerpColor(band.soil, pale, 0.16), x + a * 0.2, ground(x) + 0.32 + b * 0.12, 0.05 + a * 0.03, 0.035);
      }
      for (const col of repeats(shift, PAIR, hx, PAIR)) {
        const x = shift + col * PAIR;
        const own = rolls(placeAt(row, col), 12);
        const serial = col * 2 + row * 5 + Math.floor(first * 60);
        const story = wrap(col + row * 2 + Math.floor(turnOver * 6), 6);
        const beetle = (k: number): Beetle => {
          const n = serial + k;
          const shell = pool[wrap(n, pool.length)];
          return {
            shell, plan: wrap(n * 3 + row, 4),
            mark: distinct(shell, [gold, white, pool[wrap(n + 2, pool.length)], line], 90),
            coat: distinct(shell, [pool[wrap(n + 3, pool.length)], pool[wrap(n + 1, pool.length)], white, line], 90),
            trim: distinct(pool[wrap(n + 3, pool.length)], [white, gold, line], 100),
            hat: distinct(sky, [pool[wrap(n + 4, pool.length)], shell, red, line], 80),
          };
        };
        const kindOf = (k: number) => dealt(designs, wrap(serial + k, drumDesigns));
        const feelings: readonly Feeling[] = ['smile', 'open', 'shut', 'smile', 'puff'];
        const march = (k: number, dx: number) => {
          const here = x + dx * way;
          if (own[k] > marchers) {
            // Somebody is still asleep, only the flowers came
            for (const [fx, fy, fr] of [[-0.18, -0.4, 0.13], [0.16, -0.62, 0.16], [0.3, -0.26, 0.1]]) {
              pen.curve(deep(look, band.grass, 0.3), 0.04, [[here + fx * 0.4, ground(here)], [here + fx, ground(here) + fy]]);
              for (let i = 0; i < 6; i++) pen.disc(pool[wrap(serial + k, pool.length)], ...polar(fr * 0.72, i * 1.047, here + fx, ground(here) + fy), fr * 0.44);
              pen.disc(gold, here + fx, ground(here) + fy, fr * 0.4);
            }
            return;
          }
          const s = 0.92 + own[k + 2] * 0.16;
          pen.at(here, ground(here), s, (p) => drummer(p, band, beetle(k), (k + col) % 2 ? 1 : -1, feelings[wrap(serial + k, 5)], drumSize * (0.94 + own[k + 4] * 0.18), kindOf(k), serial + k * 2), 0, way < 0);
        };
        if (story === 1) {
          // The biggest drum needs two
          for (const [k, s] of [[0, -1], [1, 1]] as const) pen.at(x + s * 0.72, ground(x + s * 0.72), 0.92, (p) => drawBeetle(p, band, beetle(k), s, k ? 'puff' : 'open', [[-0.36, -0.7], [0.42, -0.98]], true), 0, s > 0);
          pen.at(x, ground(x) - 0.74, 0.6 * drumSize, (p) => drum(p, band, kindOf(0), serial), 0.1, false, 0.05);
          for (const s of [-1, 1]) for (const d of [0, 0.1]) pen.ball(toned(look, beetle(s < 0 ? 0 : 1).shell, 0.86), x + s * (0.57 * drumSize - d * 0.3), ground(x) - 0.9 + d + (s > 0 ? 0.05 : 0), 0.055, 0.045);
          pen.at(x, ground(x) - 0.72 - 0.58 * drumSize, 0.3, (p) => {
            // A small one enjoys the ride
            const small = beetle(3);
            p.ball(toned(look, small.shell, 0.8), 0, -0.26, 0.46, 0.34);
            for (const ex of [-0.1, 0.2]) p.disc(line, ex, -0.34, 0.05, 0.065);
            p.arc(line, 0.05, 0.06, -0.24, 0.12, 0.3, 2.8);
            for (const s of [-1, 1]) p.curve(line, 0.06, [[s * 0.15, -0.55], [s * 0.3, -0.85], [s * 0.5, -0.8]]);
          }, 0, false, 0.07);
        } else if (story === 3) {
          // One has rolled away with his
          const at = x + way * 0.5;
          for (const [dy, long] of [[-0.62, 0.42], [-0.4, 0.56], [-0.18, 0.4]]) pen.line(white, 0.045, [at - way * 0.48, ground(at) + dy], [at - way * (0.48 + long * 0.5), ground(at) + dy]);
          pen.at(at, ground(at) - 0.42 * drumSize, 0.42 * drumSize, (p) => {
            drum(p, band, kindOf(0), serial);
            // Legs in the air on both sides
          }, 0.7, false, 0.065);
          pen.at(at + way * 0.06, ground(at) - 0.8 * drumSize, 0.72, (p) => {
            const b = beetle(0);
            p.limb(b.shell, [[-0.44, -0.04], [0, -0.22], [0.3, -0.12]], [0.13, 0.26, 0.17]);
            p.limb(b.mark, [[-0.3, -0.2], [0, -0.38], [0.2, -0.28]], [0.02, 0.05, 0.02], 0);
            for (const [a, c] of [[-0.36, 0.2], [-0.02, 0.24], [0.24, 0.24]]) p.limb(line, [[a, -0.02], [a + 0.08, 0.1], [a - 0.02, c]], [0.035, 0.032, 0.025], 0);
            p.ball(toned(look, b.shell, 0.86), 0.46, -0.2, 0.2);
            for (const ex of [0.44, 0.58]) p.disc(line, ex, -0.24, 0.032, 0.042);
            p.disc(line, 0.53, -0.1, 0.04, 0.05);
            p.limb(b.hat, [[0.2, -0.86], [0.26, -0.7]], [0.15, 0.13]);
            p.box(gold, 0.09, -0.68, 0.34, 0.07, 0.02);
          }, 0.25, way < 0, 0.034);
          march(1, -0.5);
        } else if (story === 5) {
          // The ladybird leads, her stick draws circles
          const at = x + way * 0.46;
          const g = ground(at);
          const lady: Beetle = { ...beetle(0), shell: red, mark: line, coat: distinct(red, [white, line]), trim: gold, hat: distinct(sky, [white, line], 90) };
          pen.at(at, g, 1, (p) => {
            p.arc(withAlpha(white, 0.8), 0.045, 0.42, -1.3, 0.36, 0.4, 2.6);
            p.arc(withAlpha(white, 0.8), 0.045, 0.42, -1.3, 0.36, 3.5, 5.7);
            drawBeetle(p, band, lady, 1, 'shut', [[-0.3, -0.42], [0.42, -1.24]], true, true);
            p.at(0.42, -1.28, 1, (b) => {
              b.line(line, 0.07, [-0.34, 0.1], [0.34, -0.1]);
              b.line(gold, 0.045, [-0.34, 0.1], [0.34, -0.1]);
              b.ball(gold, 0.36, -0.11, 0.09);
              b.ball(red, -0.35, 0.1, 0.06);
            }, -0.5);
            p.ball(toned(look, red, 0.86), 0.42, -1.26, 0.055);
          }, 0, way < 0);
          march(1, -0.5);
        } else {
          march(0, 0.48);
          march(1, -0.48);
        }
        if (wrap(col + row + Math.floor(first * 3), 3) === 0) pen.at(x + 0.1, ground(x) + 0.3, 0.8, (p) => {
          p.ball(deep(look, band.soil, 0.45), -0.12, 0.08, 0.68, 0.21);
          drawWorm(p, band, distinct(band.soil, [pink, wood, white], 70), own[8] < 0.25);
        }, 0, own[9] < 0.5);
      }
    }
    ctx.restore();
  },
};
