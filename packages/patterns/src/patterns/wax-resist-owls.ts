import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'owlSize', label: 'Owl Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'washDepth', label: 'Depth of the Wash', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'featherDesigns', label: 'Feather Designs', min: 1, max: 9, step: 1, defaultValue: 9 },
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

type Tone = (hue: number, level: number, plain?: number) => string;
/** Tints by hue and brightness. A palette with few hues takes `plain` as the brightness, so that parts still differ. */
function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

interface Sheet {
  /** The wax keeps the paper white */
  wax: string;
  /** From the thinnest wash to the darkest pool */
  wash: readonly string[];
  tints: readonly string[];
  dark: string;
  gold: string;
}

const WIDE = 1.2;
const HIGH = 1.5;
const LINE = 0.042;

/** A pool with an uneven edge, where the ink has dried darker */
function pool(pen: Pen, x: number, y: number, r: number, own: readonly number[], fill: string, rim: string, flat = 0.8) {
  const edge = Array.from({ length: 9 }, (_, i): Dot => polar(r * (0.72 + own[i % own.length] * 0.5), (i / 9) * TAU + own[0], 0, 0)).map(([a, b]): Dot => [x + a, y + b * flat]);
  pen.blob(rim, edge, 0);
  pen.blob(fill, edge.map(([a, b]): Dot => [mix(a, x, 0.055) + r * 0.012, mix(b, y, 0.055) - r * 0.012]), 0);
}

/** Feathers in wax, over the breast of an owl */
function feathers(pen: Pen, sheet: Sheet, design: number) {
  const { wax } = sheet;
  const rows = (step: number, high: number, draw: (c: Ctx, x: number, y: number) => void) => pen.stroke(wax, LINE * 0.85, (c) => {
    for (let k = 0; k < 5; k++) for (let i = -3; i <= 3; i++) draw(c, (i + (k % 2) / 2) * step, -0.44 + k * high);
  });
  const dab = (step: number, high: number, draw: (c: Ctx, x: number, y: number) => void) => pen.form(wax, (c) => {
    for (let k = 0; k < 4; k++) for (let i = -2; i <= 2; i++) draw(c, (i + (k % 2) / 2) * step, -0.42 + k * high);
  }, 0);
  if (design === 0) rows(0.15, 0.1, (c, x, y) => {
    c.moveTo(x + 0.075, y);
    c.arc(x, y, 0.075, 0, Math.PI);
  });
  else if (design === 1) dab(0.15, 0.115, (c, x, y) => {
    c.moveTo(x + 0.034, y);
    c.arc(x, y, 0.034, 0, TAU);
  });
  else if (design === 2) rows(0.18, 0.105, (c, x, y) => {
    c.moveTo(x - 0.09, y - 0.03);
    c.lineTo(x, y + 0.05);
    c.lineTo(x + 0.09, y - 0.03);
  });
  else if (design === 3) dab(0.15, 0.12, (c, x, y) => {
    // Seeds
    c.moveTo(x, y - 0.055);
    c.quadraticCurveTo(x + 0.055, y, x, y + 0.055);
    c.quadraticCurveTo(x - 0.055, y, x, y - 0.055);
  });
  else if (design === 4) dab(0.17, 0.125, (c, x, y) => {
    c.moveTo(x, y + 0.055);
    c.bezierCurveTo(x - 0.1, y - 0.015, x - 0.045, y - 0.085, x, y - 0.025);
    c.bezierCurveTo(x + 0.045, y - 0.085, x + 0.1, y - 0.015, x, y + 0.055);
  });
  else if (design === 5) pen.stroke(wax, LINE, (c) => {
    for (let k = 0; k < 5; k++) {
      c.moveTo(-0.32, -0.42 + k * 0.1);
      c.quadraticCurveTo(0, -0.34 + k * 0.1, 0.32, -0.42 + k * 0.1);
    }
  });
  else if (design === 6) rows(0.17, 0.11, (c, x, y) => {
    c.moveTo(x, y - 0.055);
    c.lineTo(x + 0.055, y);
    c.lineTo(x, y + 0.055);
    c.lineTo(x - 0.055, y);
    c.closePath();
  });
  else if (design === 7) pen.stroke(wax, LINE, (c) => {
    // One spiral from edge to edge
    for (let i = 0; i <= 46; i++) c.lineTo(...polar(0.02 + i * 0.0056, i * 0.4, 0, -0.24));
  });
  else pen.stroke(wax, LINE * 0.85, (c) => {
    // A leaf with veins
    c.moveTo(0, -0.46);
    c.lineTo(0, 0);
    for (let k = 0; k < 5; k++) for (const s of [-1, 1]) {
      c.moveTo(0, -0.34 + k * 0.085);
      c.lineTo(s * 0.2, -0.44 + k * 0.085);
    }
  });
}

const BODY: readonly Dot[] = [[0, -0.94], [0.22, -0.95], [0.37, -0.76], [0.38, -0.44], [0.3, -0.12], [0.12, 0], [-0.12, 0], [-0.3, -0.12], [-0.38, -0.44], [-0.37, -0.76], [-0.22, -0.95]];
type Mind = 'open' | 'side' | 'shut' | 'cross' | 'wide';

interface Owl {
  /** None: only the outline has been drawn */
  tint?: string;
  design: number;
  mind: Mind;
  wings?: 'folded' | 'spread' | 'raised';
  gape?: boolean;
}

/** An owl about one tall that sits on y = 0 */
function owl(pen: Pen, sheet: Sheet, { tint, design, mind, wings = 'folded', gape = false }: Owl) {
  const { wax, dark } = sheet;
  const { look } = pen;
  const body = (c: Ctx) => traceSmooth(c, BODY);
  if (wings !== 'folded') for (const s of [-1, 1]) {
    const wing: Dot[] = wings === 'spread'
      ? [[s * 0.28, -0.62], [s * 0.56, -0.84], [s * 0.84, -0.82], [s * 0.8, -0.56], [s * 0.62, -0.36], [s * 0.3, -0.24]]
      : [[s * 0.3, -0.5], [s * 0.5, -0.74], [s * 0.56, -1.04], [s * 0.7, -0.8], [s * 0.6, -0.46], [s * 0.32, -0.26]];
    if (tint) pen.blob(deep(look, tint, 0.2), wing.map(([x, y]): Dot => [x + 0.02, y + 0.02]), 0);
    pen.curve(wax, LINE, wing, true);
    for (const t of [0.35, 0.6, 0.85]) pen.line(wax, LINE * 0.85, between(wing[5], wing[0], 0.5), between(between(wing[5], wing[0], 0.5), between(wing[2], wing[4], t), 0.72));
  }
  if (tint) {
    // The colour does not keep to the line
    pen.at(0.03, 0.025, 1, (p) => p.form(tint, body, 0));
    pen.clip(body, () => {
      pen.disc(light(look, tint, 0.2), -0.1, -0.2, 0.26, 0.26);
      pen.disc(deep(look, tint, 0.26), 0.36, -0.36, 0.14, 0.5);
    });
  }
  pen.clip((c) => c.ellipse(0, -0.24, 0.25, 0.27, 0, 0, TAU), () => feathers(pen, sheet, design));
  pen.stroke(wax, LINE * 1.15, body);
  if (wings === 'folded') for (const s of [-1, 1]) {
    pen.curve(wax, LINE, [[s * 0.33, -0.56], [s * 0.23, -0.4], [s * 0.24, -0.16], [s * 0.3, -0.06]]);
    pen.line(wax, LINE * 0.85, [s * 0.33, -0.34], [s * 0.28, -0.24]);
  }
  // Ears, a mask, eyes that shine
  for (const s of [-1, 1]) pen.line(wax, LINE * 1.15, [s * 0.32, -0.86], [s * 0.36, -1.08], [s * 0.18, -0.96]);
  for (const s of [-1, 1]) {
    const x = s * 0.155;
    pen.stroke(wax, LINE * 0.8, (c) => c.arc(x, -0.7, 0.16, 0, TAU));
    if (mind === 'shut') pen.arc(wax, LINE, x, -0.71, 0.075, 0.1, Math.PI - 0.1);
    else {
      pen.disc(wax, x, -0.7, mind === 'wide' ? 0.12 : 0.1);
      const [dx, dy] = mind === 'side' ? [0.035, 0.01] : [0, 0];
      pen.disc(dark, x + dx, -0.7 + dy, mind === 'wide' ? 0.038 : 0.052);
    }
    if (mind === 'cross') pen.line(wax, LINE * 1.2, [x - s * 0.1, -0.8], [x + s * 0.13, -0.92]);
  }
  if (gape) {
    pen.poly(sheet.gold, [[-0.07, -0.61], [0.07, -0.61], [0, -0.68]], 0);
    pen.poly(sheet.gold, [[-0.06, -0.55], [0.06, -0.55], [0, -0.46]], 0);
  } else pen.poly(sheet.gold, [[-0.05, -0.64], [0.05, -0.64], [0, -0.53]], 0);
  for (const s of [-1, 1]) for (const d of [-0.05, 0, 0.05]) pen.line(wax, LINE * 0.85, [s * 0.12 + d, -0.02], [s * 0.12 + d, 0.06]);
}

const SIGHTS = ['sit', 'outline', 'blot', 'candle', 'sleep', 'spread', 'umbrella', 'crayon', 'pair', 'wide', 'moon', 'sit', 'hang'] as const;
type Sight = (typeof SIGHTS)[number];

function sight(pen: Pen, sheet: Sheet, what: Sight, tint: (i: number) => string, design: (i: number) => number, own: readonly number[]) {
  const { wax, wash, dark, gold } = sheet;
  if (what === 'outline') {
    // Only an outline, and it complains
    owl(pen, sheet, { design: design(0), mind: 'cross', gape: true });
    for (const [x, y] of [[0.5, -0.78], [0.54, -0.6], [0.48, -0.42]]) pen.line(wax, LINE * 0.8, [x, y], [x + 0.12, y - 0.02]);
  } else if (what === 'blot') {
    // Two look out of a blot
    pool(pen, 0, -0.42, 0.6, own, dark, wash[0], 0.86);
    for (const [x, y, s] of [[-0.2, -0.6, 1], [0.22, -0.36, 0.84]]) {
      for (const d of [-1, 1]) {
        pen.disc(wax, x + d * 0.095 * s, y, 0.082 * s);
        pen.disc(dark, x + d * 0.095 * s + 0.015, y + 0.01, 0.04 * s);
      }
      pen.poly(gold, [[x - 0.035, y + 0.07], [x + 0.035, y + 0.07], [x, y + 0.15]], 0);
    }
    for (const [x, r] of [[-0.3, 0.05], [0.1, 0.07], [0.36, 0.045]]) pen.limb(dark, [[x, -0.1], [x, 0.14 + r]], [r * 0.6, r], 0);
  } else if (what === 'candle') {
    // It still smells of candle
    pen.at(-0.18, 0, 0.72, (p) => owl(p, sheet, { tint: tint(0), design: design(0), mind: 'side' }));
    pen.box(wax, 0.24, -0.42, 0.16, 0.44, 0.02, 0);
    pen.limb(wax, [[0.26, -0.4], [0.24, -0.24]], [0.03, 0.04], 0);
    pen.line(dark, 0.03, [0.32, -0.42], [0.32, -0.5]);
    pen.disc(withAlpha(gold, 0.24), 0.32, -0.6, 0.26);
    pen.blob(gold, [[0.32, -0.78], [0.39, -0.6], [0.32, -0.49], [0.25, -0.6]], 0);
    pen.disc(wax, 0.32, -0.57, 0.03, 0.05);
  } else if (what === 'umbrella') {
    pen.at(-0.02, 0, 0.84, (p) => owl(p, sheet, { tint: tint(0), design: design(0), mind: 'cross' }));
    pen.line(wax, LINE, [0.38, -0.16], [0.38, -1.02]);
    const roof = (c: Ctx) => {
      c.moveTo(-0.32, -0.92);
      c.quadraticCurveTo(-0.2, -1.38, 0.24, -1.36);
      c.quadraticCurveTo(0.68, -1.38, 0.8, -0.92);
      for (const x of [0.52, 0.24, -0.04, -0.32]) c.quadraticCurveTo(x + 0.14, -1.03, x, -0.92);
    };
    pen.form(tint(1), roof, 0);
    pen.stroke(wax, LINE, roof);
    for (const x of [-0.04, 0.24, 0.52]) pen.curve(wax, LINE * 0.8, [[x, -0.93], [mix(x, 0.24, 0.35), -1.18], [0.24, -1.36]]);
  } else if (what === 'crayon') {
    // It draws the branch itself
    owl(pen, sheet, { tint: tint(0), design: design(0), mind: 'side', wings: 'raised' });
    pen.at(0.66, -0.98, 1, (p) => {
      p.box(gold, -0.065, -0.3, 0.13, 0.36, 0.02, 0);
      p.flat(dark, -0.065, -0.2, 0.13, 0.04);
      p.facet(wax, [-0.065, -0.3], [0.065, -0.3], [0, -0.42]);
    }, 0.4);
  } else if (what === 'pair') for (const s of [-1, 1]) pen.at(s * 0.27, 0, 0.76, (p) => owl(p, sheet, { tint: tint(s < 0 ? 0 : 1), design: design(s < 0 ? 0 : 1), mind: s < 0 ? 'shut' : 'open' }), s * -0.08);
  else if (what === 'moon') {
    // Nobody has painted it, and it shines anyway
    pen.disc(withAlpha(wax, 0.14), 0, -0.56, 0.72);
    pen.disc(withAlpha(wax, 0.2), 0, -0.56, 0.58);
    pen.disc(wax, 0, -0.56, 0.45);
    for (const s of [-1, 1]) pen.arc(dark, 0.034, s * 0.15, -0.62, 0.07, 0.1, Math.PI - 0.1);
    pen.arc(dark, 0.034, 0, -0.44, 0.1, 0.3, Math.PI - 0.3);
    for (const [x, y, r] of [[0.28, -0.76, 0.05], [-0.26, -0.36, 0.06], [-0.1, -0.86, 0.035]]) pen.stroke(lerpColor(wax, dark, 0.24), 0.024, (c) => c.arc(x, y, r, 0, TAU));
  } else if (what === 'hang') pen.at(0, 0.12, 0.94, (p) => owl(p, sheet, { tint: tint(0), design: design(0), mind: 'wide' }), Math.PI, false);
  else owl(pen, sheet, { tint: tint(0), design: design(0), mind: what === 'sleep' ? 'shut' : what === 'wide' ? 'wide' : own[0] < 0.5 ? 'open' : 'side', wings: what === 'spread' ? 'spread' : 'folded' });
}

function star(pen: Pen, sheet: Sheet, x: number, y: number, r: number, kind: number) {
  const { wax } = sheet;
  if (kind === 0) pen.stroke(wax, LINE * 0.85, (c) => {
    for (let i = 0; i < 4; i++) {
      c.moveTo(...polar(r, (i / 4) * Math.PI, x, y));
      c.lineTo(...polar(-r, (i / 4) * Math.PI, x, y));
    }
  });
  else if (kind === 1) pen.form(wax, (c) => {
    for (let i = 0; i < 10; i++) c.lineTo(...polar(i % 2 ? r * 0.42 : r, (i / 10) * TAU - Math.PI / 2, x, y));
  }, 0);
  else pen.disc(wax, x, y, r * 0.36);
}

// scheme-mode: semantic — washes in the dark colours of the palette, wax lines in its palest
export const waxResistOwls: PatternGenerator = {
  name: 'wax-resist-owls',
  displayName: 'Wax Resist Owls',
  description:
    'The owls were drawn in wax and then it rained ink: one is only an outline and complains, two look out of a blot, one draws its own branch, a small one still smells of candle, and the moon has been forgotten and shines anyway.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const owlSize = getParam(options, paramDefs, 'owlSize');
    const washDepth = getParam(options, paramDefs, 'washDepth');
    const featherDesigns = Math.round(getParam(options, paramDefs, 'featherDesigns'));
    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const tone = toneOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.226, 46);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, SIGHTS.length);
    const designDeck = deckOf(rand, 9);

    const dark = toned(look, ink, 0.03);
    const main = [218, 285, 180][Math.floor(hue * 3)];
    const level = 0.44 - washDepth * 0.22;
    const wash = [level + 0.13, level + 0.05, level - 0.02, level - 0.08].map((at) => lerpColor(tone(main, at, at), dark, 0.12));
    const second = [level + 0.1, level].map((at) => lerpColor(tone(main + 60, at, at + 0.05), wash[1], 0.35));
    const sheet: Sheet = {
      wax: pale,
      wash,
      tints: ([[6, 0.5, 0.42], [40, 0.6, 0.6], [330, 0.56, 0.5], [150, 0.48, 0.34], [200, 0.54, 0.54], [285, 0.5, 0.46], [24, 0.54, 0.38]] as const).map(([h, at, plain]) => tone(h, at, plain)),
      dark,
      gold: tone(45, 0.82, 0.9),
    };
    const { wax, tints } = sheet;
    ctx.fillStyle = wash[1];
    ctx.fillRect(0, 0, options.width, options.height);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.026);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    const start = Math.floor(first * 90);

    // The wash has run together in pools
    for (const [layer, step] of [1.9, 1.3].entries()) for (const row of repeats(offY, step, hy, step * 1.2)) for (const col of repeats(offX, step, hx, step * 1.2)) {
      const own = rolls(place(row, col, 11 + layer), 8);
      const [x, y] = [offX + (col + own[5] * 0.7) * step, offY + (row + own[6] * 0.7) * step];
      const fill = layer ? (own[7] < 0.5 ? wash[2] : own[7] < 0.72 ? second[1] : '') : own[7] < 0.6 ? wash[0] : second[0];
      if (fill && see(x, y, step)) pool(pen, x, y, step * (layer ? 0.4 : 0.62), own, fill, layer ? wash[3] : wash[2]);
    }
    for (const row of repeats(offY, HIGH, hy, HIGH)) {
      const base = offY + row * HIGH;
      const shift = offX + wrap(row, 2) * WIDE * 0.5;
      const bow = (x: number, of = row) => offY + of * HIGH + Math.sin((x - offX) * 0.9 + of * 1.7) * 0.07;
      const cols = repeats(shift, WIDE, hx, WIDE).map((col) => ({ col, x: shift + col * WIDE, n: col * 4 + row * 6 + start }));
      // Ink rain, darker than the wash
      for (const { col, x } of cols) {
        const own = rolls(place(row, col, 3), 6);
        for (const i of [0, 1]) {
          const [a, b] = [x + (own[i] - 0.5) * WIDE, base - 1.1 + own[i + 2] * 1.1];
          const size = 0.07 + own[i + 4] * 0.05;
          pen.form(wash[3], (c) => {
            c.moveTo(a, b - size * 2.4);
            c.quadraticCurveTo(a + size * 0.4, b - size, a + size, b);
            c.arc(a, b, size, 0, Math.PI);
            c.quadraticCurveTo(a - size * 0.4, b - size, a, b - size * 2.4);
          }, 0);
        }
      }
      // A branch of two wax lines with leaves
      for (const [d, w] of [[0.07, 1.2], [0.17, 0.9]] as const) pen.stroke(wax, LINE * w, (c) => {
        for (const i of repeats(offX, 0.2, hx, 0.4)) c.lineTo(offX + i * 0.2, bow(offX + i * 0.2) + d);
      });
      for (const { col, x } of cols) {
        const own = rolls(place(row, col, 4), 7);
        const at = x + WIDE * 0.5;
        const y = bow(at) + 0.12;
        const s = own[0] < 0.5 ? -1 : 1;
        for (const [k, turn] of [[0, 0.5], [1, 1.0]] as const) {
          const long = 0.26 + own[1 + k] * 0.08;
          const root: Dot = [at + s * k * 0.1, y + 0.05];
          const tip = polar(long, s > 0 ? turn : Math.PI - turn, ...root);
          const side = polar(long * 0.3, (s > 0 ? turn : Math.PI - turn) + Math.PI / 2);
          const half = between(root, tip, 0.55);
          const leaf: Dot[] = [root, [half[0] + side[0], half[1] + side[1]], tip, [half[0] - side[0], half[1] - side[1]]];
          pen.blob(tints[3], leaf.map(([a, b]): Dot => [a + 0.015, b + 0.015]), 0);
          pen.curve(wax, LINE * 0.8, leaf, true);
          pen.line(wax, LINE * 0.7, root, between(root, tip, 0.8));
        }
        star(pen, sheet, at + (own[3] - 0.5) * 0.24, base - 1.0 + own[4] * 0.16, 0.085 + own[5] * 0.05, Math.floor(own[6] * 3));
        star(pen, sheet, at + (own[4] - 0.5) * 0.3, base - 0.6 + own[3] * 0.2, 0.07, 2);
      }
      for (const { col, x, n } of cols) {
        const own = rolls(place(row, col, 5), 8);
        if (!see(x, base - 0.5, 1)) continue;
        const what = SIGHTS[dealt(deck, n)];
        // The one that hangs holds on to the branch above
        pen.at(x, what === 'hang' ? bow(x, row - 1) + 0.03 : bow(x) + 0.03, owlSize * (0.92 + own[7] * 0.12), (p) => sight(p, sheet, what, (i) => tints[wrap(n + i * 3, tints.length)], (i) => dealt(designDeck, n + i * 2) % featherDesigns, own), 0, own[6] < 0.5);
      }
    }
    ctx.restore();
  },
};
