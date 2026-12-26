import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stripeSize', label: 'Stripe Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dotSize', label: 'Dot Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'borderWaves', label: 'Border Waves', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';
/** The whole numbers from the first to the last place of a row that can show */
function span(from: number, to: number, step: number, shift: number, margin = 1): number[] {
  const first = Math.floor((from - shift) / step) - margin;
  const last = Math.ceil((to - shift) / step) + margin;
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i);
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
/** The colours of `list` from a place on, clear of what lies behind first */
function turned(list: readonly string[], from: number): string[] {
  const start = wrap(Math.floor(from), list.length);
  return [...list.slice(start), ...list.slice(0, start)];
}

type Mien = Mood | 'angry' | 'worried';
/** A small face around (x, y) for things that have come alive */
function smallFace(pen: Pen, on: string, x: number, y: number, gap: number, mood: Mien, size = 1) {
  const { look } = pen;
  const line = distinct(on, [look.ink, look.pale], 90);
  const closed = mood === 'shut' || mood === 'laugh' || mood === 'sleep';
  for (const s of [-1, 1]) {
    const ex = x + s * gap;
    if (closed) pen.arc(line, 0.024 * size, ex, y + (mood === 'sleep' ? -0.02 : 0.02) * size, 0.036 * size, mood === 'sleep' ? 0 : Math.PI, mood === 'sleep' ? Math.PI : TAU);
    else pen.disc(line, ex, y, 0.027 * size, 0.037 * size);
    if (mood === 'angry') pen.line(line, 0.026 * size, [ex - s * 0.045 * size, y - 0.05 * size], [ex + s * 0.05 * size, y - 0.095 * size]);
    if (mood === 'worried') pen.line(line, 0.022 * size, [ex - s * 0.035 * size, y - 0.1 * size], [ex + s * 0.05 * size, y - 0.07 * size]);
    pen.disc(withAlpha(look.single ? line : near(look, 5, 0.58), look.single ? 0.2 : 0.5), ex + s * 0.055 * size, y + 0.07 * size, 0.034 * size, 0.022 * size);
  }
  const my = y + 0.085 * size;
  if (mood === 'open') pen.disc(line, x, my + 0.02 * size, 0.032 * size, 0.042 * size);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.arc(x, my - 0.012 * size, 0.055 * size, 0, Math.PI);
    c.closePath();
  }, 0);
  else if (mood === 'angry' || mood === 'worried') pen.arc(line, 0.022 * size, x, my + 0.045 * size, 0.045 * size, Math.PI + 0.35, TAU - 0.35);
  else if (mood === 'puff' || mood === 'sleep') pen.line(line, 0.022 * size, [x - 0.025 * size, my], [x + 0.025 * size, my]);
  else pen.arc(line, 0.022 * size, x, my - 0.03 * size, 0.05 * size, 0.3, Math.PI - 0.3);
}

// ── This pattern ─────────

interface Party {
  look: Look;
  /** For arms and legs, clear of both fields */
  limb: string;
  heart: string;
  white: string;
}

const MOODS: readonly Mien[] = ['angry', 'puff', 'open', 'angry', 'smile', 'shut', 'worried', 'laugh'];

/** Arms or legs: a thick line with a round end, edged so that it shows on both fields */
function noodle(pen: Pen, { look, limb, white }: Party, points: readonly Dot[], fist = 0.05) {
  pen.curve(distinct(limb, [white, look.ink], 90), 0.075, points);
  pen.curve(limb, 0.05, points);
  pen.ball(limb, ...points[points.length - 1], fist, fist, 0, 0.012);
}

function heart(pen: Pen, color: string, x: number, y: number, size: number) {
  pen.form(color, (c) => {
    c.moveTo(x, y + size);
    c.bezierCurveTo(x - size * 1.7, y - size * 0.2, x - size * 0.8, y - size * 1.3, x, y - size * 0.4);
    c.bezierCurveTo(x + size * 0.8, y - size * 1.3, x + size * 1.7, y - size * 0.2, x, y + size);
  });
}

// scheme-mode: semantic
export const stripeAndDotQuarrel: PatternGenerator = {
  name: 'stripe-and-dot-quarrel',
  displayName: 'Stripe and Dot Quarrel',
  description:
    'The stripes and the dots share a wall and draw a line down the middle. A dot has been rolled flat, one stripe wears dots in secret, and two of them marry and have checks.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stripeSize = getParam(options, paramDefs, 'stripeSize');
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const borderWaves = getParam(options, paramDefs, 'borderWaves');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.27, 64);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.02);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, 9);
    const weddings = deckOf(rand, 13);
    const [shiftX, shiftY, hue, phaseA, phaseB, swing] = rolls(forkRand(rand), 6);

    const cloths = turned([...new Set(look.brights)], hue * 8);
    const [a, b, c, d] = [0, 1, 2, 3].map((i) => cloths[wrap(i, cloths.length)]);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.35);
    const stripes = single ? [lerpColor(ink, pale, 0.3), lerpColor(ink, pale, 0.52)] : [toned(look, a, 0.5), distinct(toned(look, a, 0.5), [toned(look, b, 0.62), toned(look, a, 0.72)], 60)];
    const wall = night ? lerpColor(bg, pale, 0.86) : lerpColor(bg, white, 0.4);
    const night2 = single ? ink : lerpColor(ink, toned(look, c, 0.28), 0.75);
    const dots = single ? [pale, lerpColor(ink, pale, 0.68)] : [toned(look, d, 0.74), distinct(toned(look, d, 0.74), [toned(look, c, 0.56), toned(look, a, 0.62), white], 60)];
    const party: Party = { look, limb: ink, heart: single ? white : near(look, 355, 0.52), white };
    const nightParty: Party = { ...party, limb: white };

    const [pitch, period] = [0.6, 4.3];
    const [sx, sy] = [shiftX * period, shiftY * pitch];
    /** Where the wall changes hands; `k` counts the borders from left to right */
    const border = (k: number, y: number) => {
      const t = y / pitch;
      const wave = Math.sin(t * (0.72 + swing * 0.3) + phaseA * TAU + k * 2.1) * 0.62 + Math.sin(t * 1.7 + phaseB * TAU + k) * 0.3;
      return sx + (k * period) / 2 + wave * borderWaves * 0.62;
    };
    const rows = span(-hy, hy, pitch, sy, 1);
    const rowY = (r: number) => sy + r * pitch;
    const columns = span(-hx, hx, period, sx, 1);
    const edge = (k: number): Dot[] => Array.from({ length: Math.ceil((hy * 2 + 1.4) / 0.15) + 1 }, (_, i): Dot => {
      const y = -hy - 0.7 + i * 0.15;
      return [border(k, y), y];
    });

    pen.flat(wall, -hx - 1, -hy - 1, hx * 2 + 2, hy * 2 + 2);
    for (const i of columns) pen.facet(night2, ...edge(i * 2 + 1), ...edge(i * 2 + 2).reverse());

    // The dots stand in their field; the last ones feel the pressure
    const radius = 0.235 * dotSize;
    for (const i of columns) for (const r of rows) {
      const y = rowY(r);
      const [left, right] = [border(i * 2 + 1, y), border(i * 2 + 2, y)];
      const inner = right - left - 0.62;
      const count = Math.max(1, Math.round(inner / 0.6));
      for (let n = 0; n <= count; n++) {
        const x = left + 0.31 + (n / count) * inner;
        if (!see(x, y, 0.5)) continue;
        const own = rolls(place(i, r, n), 5);
        const front = n === 0 || n === count;
        const way = n === 0 ? -1 : 1;
        const color = dots[wrap(r + n, 2)];
        const flat = front && dealt(deck, r * 2 + (n ? 4 : 0) + i) === 0;
        if (flat) continue;
        pen.at(x, y, 1, (p) => {
          if (front) {
            const reach = radius + 0.1;
            for (const s of [-1, 1]) noodle(p, nightParty, [[way * radius * 0.8, s * 0.1], [way * (radius + 0.02), s * 0.13 - 0.02], [way * reach, s * 0.08]], 0.04);
          } else if (own[0] < 0.3) {
            for (const s of [-1, 1]) noodle(p, nightParty, [[s * radius * 0.8, 0.02], [s * (radius + 0.1), -0.04], [s * (radius + 0.06), -0.2]], 0.036);
          }
          for (const s of [-1, 1]) {
            p.line(white, 0.045, [s * 0.08, radius * 0.9], [s * 0.1 - (front ? way * 0.05 : 0), radius + 0.06]);
            p.ball(white, s * 0.1 - (front ? way * 0.03 : 0), radius + 0.065, 0.055, 0.028, 0, 0);
          }
          p.ball(color, 0, 0, front ? radius * 0.93 : radius, radius);
          smallFace(p, color, front ? way * 0.05 : 0, -0.03, 0.075, pick(MOODS, own[1]), 1.35);
        });
      }
    }

    // Each stripe is one long fellow with a face at both ends
    const high = 0.4 * stripeSize;
    for (const i of columns) for (const r of rows) {
      const y = rowY(r);
      const [left, right] = [border(i * 2, y), border(i * 2 + 1, y)];
      if (right < -hx - 1 || left > hx + 1) continue;
      const own = rolls(place(i, r, 90), 6);
      const color = stripes[wrap(r, 2)];
      const wide = (side: number) => (dealt(deck, r * 2 + (side > 0 ? i : i - 1) + (side > 0 ? 0 : 4)) === 0 ? 0.52 : -0.14);
      const [x0, x1] = [left - wide(-1), right + wide(1)];
      const secret = dealt(deck, r + i * 3) === 4;
      for (const [x, way] of [[x0, -1], [x1, 1]] as const) {
        for (const s of [-1, 1]) noodle(pen, party, [[x - way * 0.12, y + s * 0.1], [x + way * 0.03, y + s * 0.17], [x + way * 0.12, y + s * 0.11]], 0.042);
        for (const k of [0.32, 0.52]) {
          pen.line(ink, 0.05, [x - way * k, y + high * 0.4], [x - way * (k + 0.05), y + high * 0.5 + 0.07]);
          pen.ball(ink, x - way * (k + 0.03), y + high * 0.5 + 0.08, 0.06, 0.03, 0, 0);
        }
      }
      pen.box(color, x0, y - high / 2, x1 - x0, high, high / 2);
      if (secret) pen.clip((q) => q.roundRect(x0, y - high / 2, x1 - x0, high, high / 2), () => {
        for (let k = 0; k * 0.24 < x1 - x0 - 0.9; k++) pen.disc(white, x0 + 0.5 + k * 0.24, y + (k % 2 ? 0.08 : -0.08), 0.065);
      });
      else pen.line(light(look, color, 0.35), 0.035, [x0 + 0.62, y - high * 0.27], [x1 - 0.62, y - high * 0.27]);
      for (const [x, way, roll] of [[x0, -1, own[1]], [x1, 1, own[2]]] as const) smallFace(pen, color, x - way * 0.2, y - 0.03, 0.075, secret ? 'worried' : pick(MOODS, roll), 1.35);
      // Rolled flat
      for (const [x, way, side] of [[x0, -1, wide(-1)], [x1, 1, wide(1)]] as const) if (side > 0) {
        const tone = dots[wrap(r, 2)];
        pen.ball(tone, x - way * 0.1, y + high / 2 + 0.075, 0.4, 0.085);
        smallFace(pen, tone, x - way * 0.1, y + high / 2 + 0.055, 0.075, 'worried', 0.8);
      }
    }

    // The line that both have drawn
    for (const i of columns) for (const k of [i * 2, i * 2 + 1]) {
      const line = edge(k);
      pen.curve(ink, 0.09, line);
      pen.curve(party.heart, 0.055, line);
      // Two of them marry and have checks
      for (const r of rows) {
        if (dealt(weddings, r + k * 5) !== 7) continue;
        const y = rowY(r) + pitch / 2;
        const x = border(k, y);
        if (!see(x, y, 1)) continue;
        pen.at(x, y, 1.18, (p) => {
          p.ball(wall, 0, 0.02, 0.74, 0.5, 0, 0.03);
          const way = wrap(k, 2) ? 1 : -1;
          for (const [s, tone, round] of [[-way, stripes[wrap(r, 2)], false], [way, dots[0], true]] as const) {
            const cx = s * 0.29;
            noodle(p, party, [[cx - s * 0.1, 0.08], [s * 0.08, 0.14], [0, 0.1]], 0.04);
            for (const q of [-1, 1]) {
              p.line(ink, 0.045, [cx + q * 0.08, 0.16], [cx + q * 0.08, 0.34]);
              p.ball(ink, cx + q * 0.1, 0.35, 0.06, 0.03, 0, 0);
            }
            const shape = (q: Ctx) => (round ? q.arc(cx, 0, 0.23, 0, TAU) : q.roundRect(cx - 0.17, -0.27, 0.34, 0.52, 0.17));
            p.form(tone, shape);
            p.clip(shape, () => {
              for (let u = 0; u < 6; u++) for (let v = 0; v < 7; v++) if ((u + v) % 2 && v > 2) p.flat(white, cx - 0.3 + u * 0.1, -0.3 + v * 0.1, 0.1, 0.1);
            });
            p.disc(tone, cx, -0.06, round ? 0.19 : 0.15, 0.1);
            smallFace(p, tone, cx, -0.08, 0.07, 'laugh', 1.25);
            if (round) for (const q of [-1, 1]) p.poly(party.heart, [[cx, -0.24], [cx + q * 0.13, -0.33], [cx + q * 0.13, -0.17]]);
            else {
              p.box(ink, cx - 0.11, -0.45, 0.22, 0.17, 0.02);
              p.box(ink, cx - 0.18, -0.3, 0.36, 0.045, 0.02);
            }
          }
          heart(p, party.heart, 0, -0.3, 0.08);
          // Their child
          const kid = stripes[wrap(r + 1, 2)];
          p.ball(kid, 0, 0.32, 0.12);
          p.clip((q) => q.arc(0, 0.32, 0.12, 0, TAU), () => {
            for (let u = 0; u < 4; u++) for (let v = 0; v < 4; v++) if ((u + v) % 2) p.flat(lerpColor(kid, white, 0.6), -0.12 + u * 0.06, 0.2 + v * 0.06, 0.06, 0.06);
          });
          smallFace(p, kid, 0, 0.31, 0.045, 'laugh', 0.8);
        });
      }
    }
    ctx.restore();
  },
};
