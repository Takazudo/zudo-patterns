import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'frillSize', label: 'Frill Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'frillDesigns', label: 'Frill Designs', min: 1, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'audience', label: 'Audience', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** Strong tones for clothes and things. With few hues they differ in brightness. */
const paintsOf = (tone: Tone): string[] => [tone(4, 0.5, 0.62), tone(44, 0.7, 0.86), tone(210, 0.42, 0.34), tone(158, 0.46, 0.5), tone(300, 0.44, 0.24), tone(20, 0.66, 0.74)];

/** Round eyes with pupils that look somewhere */
function eyes(pen: Pen, spots: readonly Dot[], r: number, look: Look, gaze: Dot = [0.2, 0.1], lid?: string, lids = 0) {
  const white = lerpColor(look.pale, '#ffffff', look.single ? 0 : 0.5);
  for (const [x, y] of spots) {
    pen.ball(white, x, y, r, r * 1.05);
    pen.disc(look.ink, x + gaze[0] * r, y + gaze[1] * r, r * 0.52, r * 0.58);
    pen.disc(white, x + gaze[0] * r - r * 0.16, y + gaze[1] * r - r * 0.2, r * 0.16);
    if (lid && lids > 0) pen.clip((c) => c.ellipse(x, y, r, r * 1.05, 0, 0, TAU), () => pen.flat(lid, x - r * 1.2, y - r * 1.2, r * 2.4, r * 2.2 * lids));
  }
}

/** Two rows of seats and one stage come again and again */
const BLOCK = 4.25;
const SEAT = 1.5;
const DESIGNS = 12;

interface Hall {
  look: Look;
  line: string;
  white: string;
  red: string;
  gold: string;
  wood: string;
  paints: readonly string[];
}

/** The collar around (0, 0), about one in radius, with a scalloped rim */
function frill(pen: Pen, { line, white }: Hall, design: number, [base, mark, extra]: readonly [string, string, string], open: number) {
  const n = 11;
  const [a0, a1] = [Math.PI / 2 + mix(1.5, 0.42, open), Math.PI * 2.5 - mix(1.5, 0.42, open)];
  const at = (t: number) => mix(a0, a1, t);
  const outline = (scale: number, bump: number) => (c: Ctx) => {
    c.moveTo(...polar(0.12, Math.PI / 2));
    c.lineTo(...polar(0.88 * scale, a0));
    for (let i = 0; i < n; i++) {
      const [m, e] = [at((i + 0.5) / n), at((i + 1) / n)];
      c.quadraticCurveTo(...polar((0.88 + bump * 2) * scale, m), ...polar(0.88 * scale, e));
    }
    c.closePath();
  };
  const wedge = (color: string, i: number, r0: number, r1: number, from = 0, to = 1) => pen.form(color, (c) => {
    const [a, b] = [at((i + from) / n), at((i + to) / n)];
    c.arc(0, 0, r1, a, b);
    c.arc(0, 0, r0, b, a, true);
    c.closePath();
  }, 0);
  const spots = (color: string, r: number, size: number, shift = 0.5) => {
    for (let i = 0; i < n; i++) pen.disc(color, ...polar(r, at((i + shift) / n)), size);
  };
  const shape = outline(1, 0.08);
  pen.form(base, shape);
  pen.clip(shape, () => {
    if (design === 0) for (let i = 0; i < n; i += 2) wedge(mark, i, 0, 1.1);
    else if (design === 1) for (const [r, color] of [[0.86, mark], [0.72, extra], [0.58, base], [0.46, mark]] as const) pen.form(color, outline(r, 0.08), 0);
    else if (design === 2) {
      spots(mark, 0.8, 0.105);
      spots(extra, 0.8, 0.05);
      spots(mark, 0.52, 0.06, 1);
    } else if (design === 3) for (const [r, color] of [[0.8, mark], [0.56, extra]] as const) pen.line(color, 0.09, ...Array.from({ length: n * 2 + 1 }, (_, i): Dot => polar(r + (i % 2 ? 0.07 : -0.07), at(i / (n * 2)))));
    else if (design === 4) for (let i = 0; i < n * 2; i++) for (let k = 0; k < 3; k++) {
      if ((i + k) % 2) wedge(k === 1 ? extra : mark, i / 2, 0.42 + k * 0.19, 0.61 + k * 0.19, 0, 0.5);
    }
    else if (design === 5) {
      // The eyes of a peacock
      spots(mark, 0.76, 0.125);
      spots(white, 0.76, 0.08);
      spots(line, 0.76, 0.045);
      for (let i = 0; i <= n; i++) pen.line(extra, 0.03, polar(0.3, at(i / n)), polar(0.95, at(i / n)));
    } else if (design === 6) for (let i = 0; i < n; i++) {
      const m = at((i + 0.5) / n);
      pen.facet(mark, polar(0.3, m), polar(0.68, m - 0.13), polar(0.94, m), polar(0.68, m + 0.13));
      pen.facet(extra, polar(0.5, m), polar(0.68, m - 0.06), polar(0.82, m), polar(0.68, m + 0.06));
    }
    else if (design === 7) {
      pen.form(mark, outline(0.8, -0.08), 0);
      pen.form(extra, outline(0.6, 0.08), 0);
    } else if (design === 8) for (let i = 0; i < n; i++) for (const [r, s, color] of [[0.8, 0.09, mark], [0.56, 0.065, extra]] as const) {
      const [x, y] = polar(r, at((i + 0.5) / n));
      for (let k = 0; k < 5; k++) pen.disc(color, ...polar(s * 0.62, k * 1.257, x, y), s * 0.5);
      pen.disc(base, x, y, s * 0.34);
    }
    else if (design === 9) for (let i = 0; i < n; i++) {
      wedge(mark, i, 0.68, 1.1, 0, 0.5);
      wedge(extra, i, 0.4, 0.68, 0.5, 1);
    }
    else if (design === 10) for (let i = 0; i < n; i++) for (const r of [0.92, 0.72, 0.52]) {
      const [a, b] = [at(i / n), at((i + 1) / n)];
      pen.stroke(r === 0.72 ? extra : mark, 0.055, (c) => {
        c.moveTo(...polar(r, a));
        c.quadraticCurveTo(...polar(r - 0.18, (a + b) / 2), ...polar(r, b));
      });
    }
    else for (let i = 0; i < n; i++) {
      const [a, m, b] = [at(i / n), at((i + 0.5) / n), at((i + 1) / n)];
      pen.facet(i % 2 ? mark : extra, polar(0.34, m), polar(0.98, a + 0.03), polar(0.98, b - 0.03));
    }
    // Folds run to the neck
    for (let i = 1; i < n; i++) pen.line(withAlpha(line, 0.28), 0.014, polar(0.3, at(i / n)), polar(0.9, at(i / n)));
  });
}

type Mien = 'smile' | 'laugh' | 'open' | 'cross' | 'sleep';
/** Head of a lizard from the front, about 0.7 wide, with hands that clap */
function lizard(pen: Pen, hall: Hall, skin: string, coat: string, mien: Mien, act: number) {
  const { look, line, white, gold, red, paints } = hall;
  const pale = lerpColor(skin, white, 0.55);
  // Shoulders and a coat with a bow
  pen.form(coat, (c) => {
    c.moveTo(-0.5, 1.15);
    c.quadraticCurveTo(-0.5, 0.42, -0.16, 0.36);
    c.lineTo(0.16, 0.36);
    c.quadraticCurveTo(0.5, 0.42, 0.5, 1.15);
    c.closePath();
  });
  pen.facet(pale, [-0.12, 0.36], [0.12, 0.36], [0, 0.72]);
  pen.blob(skin, [[-0.13, -0.42], [0.13, -0.42], [0.3, -0.28], [0.34, -0.06], [0.24, 0.22], [0.1, 0.36], [-0.1, 0.36], [-0.24, 0.22], [-0.34, -0.06], [-0.3, -0.28]]);
  for (const [x, y, r] of [[0, -0.34, 0.035], [-0.09, -0.29, 0.025], [0.09, -0.29, 0.025]]) pen.disc(deep(look, skin, 0.28), x, y, r);
  const spots: Dot[] = [[-0.21, -0.14], [0.21, -0.14]];
  if (mien === 'laugh' || mien === 'sleep') for (const [x, y] of spots) {
    pen.ball(skin, x, y, 0.12);
    pen.arc(distinct(skin, [line, white], 90), 0.035, x, y + (mien === 'laugh' ? 0.04 : -0.02), 0.065, mien === 'laugh' ? Math.PI : 0, mien === 'laugh' ? TAU : Math.PI);
  } else eyes(pen, spots, 0.125, look, [act % 2 ? 0.3 : -0.3, act === 3 ? -0.4 : 0.15], deep(look, skin, 0.2), mien === 'cross' ? 0.42 : 0);
  for (const s of [-1, 1]) pen.disc(line, s * 0.05, 0.03, 0.015, 0.022);
  if (mien === 'laugh' || mien === 'open') {
    const wide = mien === 'laugh' ? 0.2 : 0.12;
    const mouth = (c: Ctx) => c.ellipse(0, 0.17, wide, mien === 'laugh' ? 0.12 : 0.1, 0, 0, TAU);
    pen.form(line, mouth, 0);
    pen.clip(mouth, () => pen.disc(red, 0, 0.27, wide * 0.7, 0.07));
  } else pen.arc(line, 0.03, 0, mien === 'cross' ? 0.28 : 0.04, 0.16, mien === 'cross' ? Math.PI * 1.25 : 0.25 * Math.PI, mien === 'cross' ? Math.PI * 1.75 : 0.75 * Math.PI);
  // Hands and things
  if (act === 0) {
    for (const s of [-1, 1]) pen.limb(skin, [[s * 0.4, 0.76], [s * 0.2, 0.7], [s * 0.045, 0.52]], [0.075, 0.06, 0.065]);
    for (const [x, y] of [[-0.2, 0.42], [0, 0.36], [0.2, 0.42]]) pen.line(gold, 0.03, [x * 0.8, y], [x * 1.25, y - 0.09]);
  } else if (act === 1) {
    // Opera glasses
    pen.limb(skin, [[0.42, 0.72], [0.48, 0.3], [0.32, -0.04]], [0.07, 0.055, 0.06]);
    pen.line(gold, 0.05, [-0.2, -0.13], [0.2, -0.13]);
    for (const [x, y] of spots) {
      pen.ball(gold, x, y, 0.14);
      pen.ball(line, x, y, 0.095);
      pen.disc(white, x - 0.03, y - 0.035, 0.03);
    }
  } else if (act === 2) {
    // A cone of sweets
    pen.limb(skin, [[0.42, 0.8], [0.26, 0.74], [0.12, 0.66]], [0.07, 0.06, 0.065]);
    for (const [i, [x, y]] of [[-0.08, 0.5], [0.05, 0.46], [0.13, 0.53], [0, 0.53]].entries()) pen.ball(paints[i], x, y, 0.06);
    pen.poly(white, [[-0.16, 0.55], [0.2, 0.55], [0.02, 0.98]]);
    for (const x of [-0.06, 0.06]) pen.line(red, 0.035, [0.02 + x * 1.2, 0.57], [0.02 + x * 0.3, 0.88]);
  } else {
    pen.ball(gold, 0, 0.44, 0.05);
    for (const s of [-1, 1]) pen.poly(red, [[s * 0.03, 0.44], [s * 0.2, 0.34], [s * 0.2, 0.55]]);
  }
}

/** A stage two high, its boards on y = 0, seen between two curtains */
function stage(pen: Pen, hall: Hall, half: number, play: number, fall: number) {
  const { look, line, white, red, gold, wood, paints } = hall;
  const dusk = [paints[2], deep(look, paints[3], 0.35), deep(look, paints[4], 0.2)][play % 3];
  pen.flat(dusk, -half, -1.5, half * 2, 1.5);
  const skin = [paints[3], paints[1], paints[5]];
  if (play % 3 === 0) {
    // The snake asks for the text
    pen.ball(gold, half * 0.52, -1.08, 0.2);
    for (const [x, h] of [[-0.75, 0.62], [-0.52, 0.44]]) pen.poly(paints[3], [[x - 0.16, 0], [x, -h], [x + 0.16, 0]]);
    pen.at(-0.02, 0, 1, (p) => {
      p.limb(paints[0], [[0.3, -0.09], [-0.24, -0.09], [-0.22, -0.26], [0.12, -0.28], [0.1, -0.5], [0.0, -0.78]], [0.05, 0.1, 0.1, 0.1, 0.095, 0.1]);
      for (const [x, y] of [[-0.14, -0.09], [0.06, -0.09], [-0.06, -0.27], [0.1, -0.42], [0.07, -0.6]]) p.disc(gold, x, y, 0.045);
      p.ball(paints[0], 0.03, -0.87, 0.2, 0.15);
      eyes(p, [[-0.02, -0.92], [0.12, -0.92]], 0.06, look, [0.5, 0.2]);
      p.disc(line, 0.12, -0.79, 0.05, 0.04);
      p.poly(gold, [[-0.12, -1.0], [-0.12, -1.16], [-0.03, -1.07], [0.04, -1.2], [0.1, -1.07], [0.18, -1.16], [0.17, -1.0]]);
    });
    // The question: an open book with nothing in it
    pen.at(0.52, -0.72, 1, (p) => {
      p.poly(white, [[-0.24, 0.1], [-0.32, 0.02], [-0.1, 0.06]]);
      p.ball(white, 0, 0, 0.28, 0.17);
      p.poly(paints[2], [[-0.15, -0.08], [0, -0.04], [0.15, -0.08], [0.15, 0.08], [0, 0.11], [-0.15, 0.08]], 0.012);
      for (const s of [-1, 1]) p.facet(white, [s * 0.015, -0.03], [s * 0.13, -0.06], [s * 0.13, 0.055], [s * 0.015, 0.085]);
    });
  } else {
    // Two players: a knight and a moon, or a rose and a rival
    if (play % 3 === 1) for (const [x, y] of [[-0.8, -1.1], [-0.3, -1.2], [0.25, -1.15], [0.8, -1.0]]) pen.disc(gold, x, y, 0.035);
    else pen.box(lerpColor(dusk, white, 0.3), -0.4, -1.02, 0.8, 1.02, [0.4, 0.4, 0, 0]);
    for (const s of [-1, 1]) pen.at(s * 0.44, 0, 1, (p) => {
      const color = skin[(play + (s > 0 ? 1 : 0)) % 3];
      p.limb(color, [[-0.06, -0.24], [-0.3, -0.05], [-0.48, -0.1]], [0.08, 0.05, 0.015]);
      for (const x of [-0.07, 0.08]) p.limb(color, [[x, -0.24], [x + 0.02, -0.03]], [0.06, 0.05]);
      p.poly(s > 0 ? red : paints[2 - (play % 2)], [[-0.13, -0.66], [0.12, -0.66], [0.2, -0.18], [-0.2, -0.18]]);
      p.limb(color, [[0.08, -0.58], [0.2, -0.5], [0.32, -0.62]], [0.045, 0.04, 0.045]);
      if (s < 0) {
        p.line(white, 0.05, [0.3, -0.58], [0.52, -1.0]);
        p.line(gold, 0.05, [0.26, -0.7], [0.4, -0.62]);
      } else {
        p.line(paints[3], 0.03, [0.32, -0.6], [0.36, -0.86]);
        p.ball(red, 0.37, -0.9, 0.075);
      }
      p.at(0.02, -0.76, 0.3, (q) => frill(q, hall, (play + (s > 0 ? 3 : 0)) % DESIGNS, [gold, red, white], 1));
      p.blob(color, [[-0.1, -0.88], [0.08, -0.9], [0.26, -0.78], [0.24, -0.7], [0.0, -0.66], [-0.12, -0.74]]);
      eyes(p, [[0.06, -0.83]], 0.05, look, [0.4, 0]);
    }, 0, s > 0);
  }
  // Curtains: it falls just now
  for (const s of [-1, 1]) {
    const w = half * 0.36;
    for (const k of [0, 1, 2]) pen.form(k % 2 ? deep(look, red, 0.2) : red, (c) => {
      const [x0, x1] = [s * (half - (k * w) / 3), s * (half - ((k + 1) * w) / 3)];
      c.moveTo(x0, -1.5);
      c.lineTo(x1, -1.5);
      c.quadraticCurveTo(x1, -0.9, mix(x1, s * half, 0.7), -0.66);
      c.quadraticCurveTo(mix(x1, s * half, 0.3), -0.3, mix(x1, s * half, 0.15), 0);
      c.lineTo(x0, 0);
      c.closePath();
    }, 0.012);
    pen.line(gold, 0.06, [s * (half - w * 0.34), -0.66], [s * half, -0.6]);
  }
  const folds = 6;
  for (let i = 0; i < folds; i++) pen.form(i % 2 ? deep(look, red, 0.16) : red, (c) => {
    const [x0, x1] = [mix(-half, half, i / folds), mix(-half, half, (i + 1) / folds)];
    c.moveTo(x0, -1.5);
    c.lineTo(x1, -1.5);
    c.lineTo(x1, -1.24 + fall * 0.1);
    c.quadraticCurveTo((x0 + x1) / 2, -1.02 + fall * 0.1, x0, -1.24 + fall * 0.1);
    c.closePath();
  });
  pen.box(wood, -half - 0.06, 0, half * 2 + 0.12, 0.17, 0.02);
  for (let i = 0; i < 7; i++) {
    const x = mix(-half, half, (i + 0.5) / 7);
    pen.form(gold, (c) => {
      c.arc(x, 0.05, 0.09, Math.PI, TAU);
      c.closePath();
    });
  }
}

// scheme-mode: semantic — bg tints the hall, foregrounds for collars and coats
export const frilledLizardTheatre: PatternGenerator = {
  name: 'frilled-lizard-theatre',
  displayName: 'Frilled Lizard Theatre',
  description:
    'When the curtain falls, the lizards open their collars. One does so at every pause, a small one wears a frill of paper, the lady in the row behind sees nothing, and on the stage a snake asks for the text.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const size = getParam(options, paramDefs, 'frillSize');
    const designs = getParam(options, paramDefs, 'frillDesigns');
    const audience = getParam(options, paramDefs, 'audience');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const tone = toneOf(look);
    const paints = paintsOf(tone);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.19 * size, 46);
    const [slideX, slideY, turnFrill, turnSkin, turnPlay] = rolls(forkRand(rand), 5);
    const deck = deckOf(rand, DESIGNS);
    const placeAt = forkPlaces(rand);
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.024);

    const line = lerpColor(ink, tone(12, 0.12, 0.04), 0.4);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
    const hall: Hall = { look, line, white, red: tone(2, 0.4, 0.36), gold: tone(42, 0.72, 0.84), wood: tone(22, 0.34, 0.26), paints };
    const dark = night ? tone(350, 0.13, 0.09) : lerpColor(tone(8, 0.26, 0.2), bg, 0.06);
    const skins = [tone(120, 0.56, 0.6), tone(36, 0.66, 0.72), tone(172, 0.52, 0.5), tone(18, 0.56, 0.62), tone(70, 0.68, 0.76)];
    const warm = [tone(6, 0.5, 0.54), tone(40, 0.72, 0.86), tone(22, 0.6, 0.66), white, tone(340, 0.52, 0.42), tone(172, 0.44, 0.46), tone(30, 0.84, 0.92), tone(265, 0.4, 0.3)];

    pen.flat(dark, -hx, -hy, hx * 2, hy * 2);
    const [offX, offY] = [(slideX - 0.5) * SEAT * 6, (slideY - 0.5) * BLOCK * 0.95];
    /** Rows hang in wide arcs */
    const arc = (x: number) => 0.2 * Math.cos((x - offX) * 0.42);

    const seat = (x: number, y: number, row: number, col: number, near: boolean) => {
      const own = rolls(placeAt(row, col, near ? 1 : 0), 7);
      const id = col * [1, 5, 7][wrap(row * 2 + (near ? 1 : 0), 3)] + row * 4 + (near ? 5 : 0);
      const tilt = Math.sin((x - offX) * 0.42) * -0.07;
      pen.at(x, y, 1, (p) => {
        // The back of the seat
        p.box(deep(look, hall.red, night ? 0.1 : 0.24), -0.5, 0.18, 1, 1.4, [0.32, 0.32, 0, 0]);
        p.arc(hall.gold, 0.035, 0, 0.62, 0.4, Math.PI * 1.15, Math.PI * 1.85);
        if (own[0] >= audience) return;
        const design = deck[wrap(id + Math.floor(turnFrill * 12), DESIGNS) % designs];
        const skin = skins[wrap(id * 2 + Math.floor(turnSkin * 5), 5)];
        const k = wrap(id * 3 + Math.floor(turnSkin * 8), 8);
        const base = distinct(skin, [warm[k], warm[wrap(k + 3, 8)], white], 60);
        const mark = distinct(base, [warm[wrap(k + 1, 8)], warm[wrap(k + 3, 8)], line, white], 110);
        const extra = distinct(base, [warm[wrap(k + 5, 8)], line, white], 100);
        const who = wrap(id + Math.floor(turnPlay * 11), 11);
        const coat = distinct(skin, [paints[Math.floor(own[2] * 6)], paints[2], line], 80);
        if (who === 4) {
          // The small one: a pleated collar of paper on a string
          p.at(0, 0.16, 0.8, (q) => {
            q.poly(white, Array.from({ length: 27 }, (_, i) => polar(i % 2 ? 1.0 : 0.84, Math.PI * 0.62 + (i / 26) * Math.PI * 1.76)));
            for (let i = 1; i < 26; i++) q.line(lerpColor(white, line, i % 2 ? 0.42 : 0.2), 0.02, polar(0.3, Math.PI * 0.62 + (i / 26) * Math.PI * 1.76), polar(i % 2 ? 0.98 : 0.84, Math.PI * 0.62 + (i / 26) * Math.PI * 1.76));
            for (const s of [-1, 1]) q.box(hall.red, s * 0.62 - 0.07, -0.72, 0.14, 0.2, 0.02);
            lizard(q, hall, skin, coat, 'laugh', 0);
          });
        } else if (who === 7) {
          // The lady behind sees nothing, although her hat is not small either
          lizard(p, hall, skin, coat, 'cross', 3);
          p.ball(hall.gold, 0, -0.36, 0.58, 0.11);
          p.blob(hall.gold, [[-0.3, -0.38], [-0.26, -0.66], [0, -0.72], [0.26, -0.66], [0.3, -0.38], [0, -0.34]]);
          p.line(hall.red, 0.08, [-0.27, -0.45], [0, -0.41], [0.27, -0.45]);
          for (let i = 0; i < 5; i++) p.disc(white, ...polar(0.08, i * 1.257, 0.26, -0.5), 0.06);
          p.disc(hall.red, 0.26, -0.5, 0.05);
        } else {
          frill(p, hall, design, [base, mark, extra], who === 9 ? 0.45 : 1);
          lizard(p, hall, skin, coat, (['laugh', 'open', 'smile', 'laugh', 'sleep'] as const)[who === 9 ? 4 : Math.floor(own[4] * 4)], who === 9 ? 3 : Math.floor(own[5] * 4));
        }
      }, tilt + (own[6] - 0.5) * 0.08);
    };

    for (const block of repeats(offY, BLOCK, hy, 3.4)) {
      const y0 = offY + block * BLOCK;
      // The stage strip with its boxes
      const wide = SEAT * 2;
      const shift = offX + wrap(block, 2) * wide * 0.5;
      const boards = y0 + 0.62;
      for (const col of repeats(shift, wide, hx, 1.7)) {
        const x = shift + col * wide;
        const own = rolls(placeAt(block, col, 40), 2);
        pen.at(x, boards, 1, (p) => {
          stage(p, hall, 1.12, wrap(col + block * 2 + Math.floor(turnPlay * 6), 6), own[0]);
          for (const s of [-1, 1]) {
            p.box(hall.gold, s * 1.27 - 0.13, -1.54, 0.26, 1.72, 0.03);
            for (const k of [-0.05, 0.05]) p.line(deep(look, hall.gold, 0.25), 0.022, [s * 1.27 + k, -1.36], [s * 1.27 + k, 0.0]);
            p.box(hall.wood, s * 1.27 - 0.19, -1.6, 0.38, 0.14, 0.03);
          }
        });
      }
      for (const near of [false, true]) {
        const y = boards + (near ? 2.02 : 1.02);
        const slip = offX + (near ? SEAT / 2 : 0) + block * 0.4;
        for (const col of repeats(slip, SEAT, hx, 1.2)) {
          const x = slip + col * SEAT;
          seat(x, y + arc(x), block, col, near);
        }
      }
      // The rail in front of the orchestra hides the last laps
      pen.form(hall.wood, (c) => {
        const y = boards + 2.02 + 0.72;
        c.moveTo(-hx - 0.2, y);
        for (let i = 0; i <= 40; i++) {
          const x = mix(-hx - 0.2, hx + 0.2, i / 40);
          c.lineTo(x, y + arc(x) * 0.6);
        }
        c.lineTo(hx + 0.2, y + 0.55);
        c.lineTo(-hx - 0.2, y + 0.55);
        c.closePath();
      });
    }
    ctx.restore();
  },
};
