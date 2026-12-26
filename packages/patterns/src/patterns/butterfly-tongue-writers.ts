import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wingSize', label: 'Wing Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'curlTurns', label: 'Curl Turns', min: 1, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'writers', label: 'Writers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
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
interface Wings {
  base: string;
  mark: string;
  extra: string;
  rim: string;
  body: string;
  design: number;
}
const UPPER: Trace = (c) => {
  c.moveTo(0.02, -0.06);
  c.bezierCurveTo(0.1, -0.4, 0.38, -0.56, 0.52, -0.44);
  c.bezierCurveTo(0.6, -0.34, 0.46, -0.06, 0.03, 0.02);
  c.closePath();
};
const LOWER: Trace = (c) => {
  c.moveTo(0.02, 0.0);
  c.bezierCurveTo(0.26, -0.04, 0.46, 0.08, 0.4, 0.24);
  c.bezierCurveTo(0.36, 0.38, 0.22, 0.36, 0.2, 0.44);
  c.bezierCurveTo(0.12, 0.42, 0.05, 0.2, 0.02, 0.0);
  c.closePath();
};
/** Seen from above, the head at the top, 1.1 units wide */
function butterfly(pen: Pen, hues: Hues, w: Wings, mood: number) {
  const { white, line } = hues;
  for (const s of [-1, 1]) pen.at(0, 0, 1, (p) => {
    p.form(w.rim, LOWER, 0.018, line);
    p.clip(LOWER, () => {
      p.disc(w.extra, 0.2, 0.15, 0.15, 0.17, -0.4);
      if (w.design % 2) for (const [x, y] of [[0.36, 0.14], [0.34, 0.25], [0.25, 0.34]]) p.disc(w.mark, x, y, 0.026);
      else p.disc(w.mark, 0.22, 0.17, 0.07);
      if (w.design % 3 === 0) p.disc(w.rim, 0.22, 0.17, 0.034);
    });
    p.form(w.rim, UPPER, 0.018, line);
    // The field inside the dark rim
    p.clip(UPPER, () => {
      const field: Trace = (c) => traceSmooth(c, [[0.05, -0.05], [0.17, -0.34], [0.38, -0.46], [0.48, -0.38], [0.38, -0.17]]);
      p.form(w.base, field, 0);
      p.clip(field, () => {
        const { mark, extra } = w;
        if (w.design === 0) for (const [x, y, r] of [[0.36, -0.33, 0.09], [0.2, -0.2, 0.06]]) {
          p.disc(mark, x, y, r);
          p.disc(extra, x, y, r * 0.6);
          p.disc(line, x, y, r * 0.28);
        }
        else if (w.design === 1) for (let i = 0; i < 6; i++) p.line(mark, 0.034, [0.02, -0.02], polar(0.8, -0.12 - i * 0.24));
        else if (w.design === 2) for (let i = 0; i < 5; i++) p.arc(i % 2 ? extra : mark, 0.04, 0, 0, 0.14 + i * 0.1, -Math.PI / 2, 0);
        else if (w.design === 3) for (let i = 0; i < 5; i++) for (let k = 0; k < 5; k++) p.disc(i % 2 ? mark : extra, 0.08 + i * 0.1, -0.05 - k * 0.1 - (i % 2) * 0.05, 0.03);
        else if (w.design === 4) for (let i = 0; i < 7; i++) for (let k = 0; k < 6; k++) {
          if ((i + k) % 2 === 0) p.flat(mark, i * 0.08, -k * 0.09 - 0.04, 0.08, 0.09);
        }
        else if (w.design === 5) p.stroke(mark, 0.04, (c) => {
          for (const d of [0.16, 0.3, 0.44]) for (let i = 0; i <= 8; i++) {
            const point = polar(d + (i % 2 ? 0.05 : 0), -i * 0.2);
            if (i) c.lineTo(...point);
            else c.moveTo(...point);
          }
        });
        else if (w.design === 6) for (let i = 0; i < 3; i++) {
          const [x, y] = [[0.18, -0.16], [0.28, -0.32], [0.4, -0.36]][i];
          for (let k = 0; k < 5; k++) p.disc(mark, ...polar(0.045, k * 1.257, x, y), 0.03);
          p.disc(extra, x, y, 0.024);
        }
        else {
          p.poly(mark, [[0, 0], [0.24, -0.6], [0.36, -0.6]], 0);
          p.poly(extra, [[0, 0], [0.42, -0.55], [0.6, -0.4]], 0);
        }
      });
      for (const [x, y] of [[0.3, -0.465], [0.42, -0.49], [0.515, -0.41], [0.49, -0.29]]) p.disc(white, x, y, 0.02);
    });
  }, 0, s < 0);
  pen.limb(w.body, [[0, -0.12], [0, 0.06], [0, 0.26]], [0.045, 0.05, 0.022]);
  for (const y of [0.02, 0.09, 0.16]) pen.line(w.mark, 0.018, [-0.035, y], [0.035, y]);
  for (const s of [-1, 1]) {
    pen.curve(line, 0.014, [[s * 0.03, -0.26], [s * 0.08, -0.38], [s * 0.16, -0.43]]);
    pen.disc(line, s * 0.16, -0.43, 0.02);
  }
  pen.ball(w.body, 0, -0.2, 0.09, 0.085);
  for (const s of [-1, 1]) {
    if (mood < 0.35) pen.arc(distinct(w.body, [line, white], 90), 0.016, s * 0.036, -0.205, 0.022, Math.PI + 0.1, TAU - 0.1);
    else {
      pen.ball(white, s * 0.036, -0.215, 0.028, 0.032, 0, 0.008, line);
      pen.disc(line, s * 0.036, -0.223, 0.014);
    }
  }
}

function flower(pen: Pen, hues: Hues, kind: number, petal: string, heart: string) {
  const { green, leaf, line } = hues;
  pen.limb(green, [[0, 0.02], [0.03, 0.18], [0, 0.38]], [0.016, 0.018, 0.02]);
  for (const s of [-1, 1]) pen.limb(leaf, [[0.02, 0.3], [s * 0.1, 0.2], [s * 0.18, 0.18]], [0.012, 0.036, 0.006]);
  if (kind === 0) {
    // The tulip has already torn off a petal for the answer
    pen.blob(petal, [[-0.12, -0.13], [-0.05, -0.06], [0, -0.15], [0.05, -0.06], [0.12, -0.13], [0.11, 0.02], [0, 0.07], [-0.11, 0.02]]);
    pen.blob(petal, [[0.16, -0.17], [0.22, -0.24], [0.27, -0.2], [0.22, -0.14]]);
  } else if (kind === 1) {
    for (let i = 0; i < 9; i++) pen.ball(petal, ...polar(0.1, i * 0.698), 0.058, 0.032, i * 0.698);
    pen.ball(heart, 0, 0, 0.055);
  } else if (kind === 2) {
    for (let i = 0; i < 5; i++) pen.ball(petal, ...polar(0.085, i * 1.257 - 0.3), 0.072);
    pen.ball(heart, 0, 0, 0.05);
  } else {
    pen.form(petal, (c) => {
      c.moveTo(-0.14, -0.1);
      c.quadraticCurveTo(-0.07, -0.05, -0.05, 0.08);
      c.lineTo(0.05, 0.08);
      c.quadraticCurveTo(0.07, -0.05, 0.14, -0.1);
      c.quadraticCurveTo(0, -0.18, -0.14, -0.1);
    });
    pen.ball(heart, 0, -0.1, 0.09, 0.03);
  }
  if (kind !== 0) for (const s of [-1, 1]) pen.arc(line, 0.012, s * 0.02, kind === 3 ? 0.02 : 0, 0.012, Math.PI, TAU);
}

// scheme-mode: semantic — bg for the letter paper, foregrounds for wings, tongues and flowers
export const butterflyTongueWriters: PatternGenerator = {
  name: 'butterfly-tongue-writers',
  displayName: 'Butterfly Tongue Writers',
  description:
    'The butterflies roll out their tongues and write to the flowers. One has made a heart by accident, a tulip answers with a petal, two tongues are tied, and a moth writes only at night.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wingSize = getParam(options, paramDefs, 'wingSize');
    const curlTurns = Math.round(getParam(options, paramDefs, 'curlTurns'));
    const writers = getParam(options, paramDefs, 'writers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const hues = huesOf(look);
    const { white, line, red, gold, blue, plum, brown, rose, sand, sky, dark } = hues;
    const brights = brightsOf(hues);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.265, 60);
    const [slideX, slideY, firstWing, firstFlower, firstText] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.1, 1.0];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const paper = night ? lerpColor(bg, pale, 0.03) : lerpColor(bg, white, 0.3);
    pen.flat(paper, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // Ruled paper
    const rule = lerpColor(paper, single ? (night ? pale : ink) : blue, 0.16);
    for (let i = Math.floor((-halfY - offY) / (down / 5)); (i * down) / 5 + offY < halfY; i++) pen.line(rule, 0.012, [-halfX - 0.1, (i * down) / 5 + offY], [halfX + 0.1, (i * down) / 5 + offY]);

    const seen = (color: string) => contrastingColor(paper, [color, lerpColor(color, night ? pale : ink, 0.3), night ? pale : ink], 1.5);
    const inks = (single ? [0, 0.3, 0.18].map((k) => lerpColor(night ? pale : ink, paper, k)) : [red, rose, plum, blue]).map(seen);
    const wingsOf = (serial: number): Wings => {
      const base = single ? lerpColor(ink, pale, [0.9, 0.6, 0.76][wrap(serial, 3)]) : [gold, hues.orange, sky, rose, hues.leaf, red, blue, white][wrap(serial, 8)];
      const rim = distinct(base, [single ? lerpColor(ink, pale, 0.2) : [dark, blue, plum, brown][wrap(serial, 4)], line], 80);
      return {
        base,
        rim,
        mark: distinct(base, [brights[wrap(serial * 3 + 1, 6)], line, white], 80),
        extra: distinct(rim, [brights[wrap(serial * 2 + 3, 6)], white, gold], 80),
        body: distinct(paper, [distinct(rim, [sand, brown, white], 60), brown, line], 60),
        design: wrap(serial, 8),
      };
    };
    const cells: { x: number; y: number; row: number; col: number; own: number[]; kind: number; flip: boolean }[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - 0.8 < halfY; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; shift + col * across - 1.3 < halfX; col++) {
        cells.push({ x: shift + col * across, y: row * down + offY, row, col, own: rolls(cellAt(row, col), 8), kind: wrap(col * 3 + row * 2 + Math.floor(firstText * 7), 7), flip: wrap(row, 2) === 1 });
      }
    }
    // The moth has brought the night along
    for (const { x, y, kind, own, flip } of cells) if (kind === 6 && own[0] < writers) pen.at(x, y, 1, (p) => {
      const sleep = lerpColor(dark, blue, single ? 0 : 0.35);
      p.blob(sleep, [[-1.12, 0], [-1.02, -0.4], [-0.62, -0.52], [-0.2, -0.42], [-0.08, 0.02], [-0.28, 0.4], [-0.66, 0.5], [-1.02, 0.34]], 0);
      p.disc(gold, -0.2, -0.28, 0.08);
      p.disc(sleep, -0.17, -0.3, 0.068);
      for (const [a, b] of [[-0.98, -0.28], [-0.9, 0.34], [-0.36, 0.3], [-0.2, 0.12], [-0.5, -0.46]]) p.disc(white, a, b, 0.018);
    }, 0, flip);

    for (const { x, y, own, kind, flip } of cells) if (own[0] < writers) pen.at(x, y, 1, (p) => {
      const color = inks[Math.floor(own[1] * inks.length)];
      const start: Dot = [-0.44, -0.07];
      const end: Dot = [0.98, 0.0];
      const text: Dot[] = [];
      const smooth = Math.max(8, Math.min(26, Math.round(unit / 6)));
      if (kind === 2) {
        // A heart, by accident
        for (let i = 0; i < 8; i++) text.push([mix(start[0], 0.3, i / 8), mix(start[1], 0.34, (i / 8) ** 2)]);
        for (let i = 0; i <= 60; i++) {
          const a = Math.PI + (i / 60) * TAU;
          text.push([0.3 - 0.36 * Math.sin(a) ** 3 * -1, (-0.34 * (13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a))) / 17]);
        }
        for (let i = 1; i <= 8; i++) text.push([mix(0.3, end[0], i / 8), mix(0.34, end[1], 1 - (1 - i / 8) ** 2)]);
      } else {
        const steps = curlTurns * smooth;
        const high = 0.52 - curlTurns * 0.02 + own[2] * 0.06;
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const a = t * curlTurns * TAU;
          // Every hand is different: round loops, tall loops, a big first one, a snail
          const grow = kind % 4 === 0 ? 1 : kind % 4 === 1 ? 0.55 + 0.45 * Math.cos(t * curlTurns * Math.PI) ** 2 : kind % 4 === 3 ? 1.15 - t * 0.7 : 0.6 + t * 0.5;
          const fade = Math.min(1, t * curlTurns * 1.6, (1 - t) * curlTurns * 1.6);
          text.push([mix(start[0], end[0], t) + Math.sin(a) * high * 0.62 * grow * fade, mix(start[1], end[1], t) + (Math.cos(a) - 1) * 0.5 * high * grow * fade + 0.12 * fade]);
        }
      }
      const pull = (from: number, to: number, tone: string, more: number) => p.stroke(tone, 0.05 + more, (c) => {
        for (let i = from; i <= to; i++) c.lineTo(...text[i]);
      });
      // Laid down piece by piece, so that it crosses over itself
      const part = 6;
      for (let i = 0; i < text.length - 1; i += part) {
        pull(i, Math.min(text.length - 1, i + part), paper, 0.034);
        pull(Math.max(0, i - 1), Math.min(text.length - 1, i + part), color, 0);
      }
      if (kind === 4) {
        // Two tongues are tied
        const other = distinct(paper, [inks[(Math.floor(own[1] * inks.length) + 1) % inks.length], ink], 60);
        p.curve(other, 0.046, [[0.66, -0.34], [0.72, -0.4], [0.64, -0.46], [0.54, -0.38], [0.6, -0.26], [0.7, -0.3], [0.5, -0.14], [0.4, 0.04]], false);
        for (const s of [-1, 1]) p.curve(other, 0.046, [[0.4, 0.03], [0.4 + s * 0.16, -0.08], [0.4 + s * 0.18, 0.1]], true);
        p.ball(other, 0.4, 0.03, 0.04);
      }
      const petal = distinct(paper, [brights[wrap(Math.floor(own[3] * 6) + Math.floor(firstFlower * 6), 6)], ...brights, ink], 80);
      p.at(end[0], end[1], 1.15, (q) => flower(q, hues, wrap(Math.floor(own[4] * 4) + kind, 4), petal, distinct(petal, [gold, white, line], 80)));
    }, 0, flip);
    for (const { x, y, row, col, own, kind, flip } of cells) {
      const moth = kind === 6;
      const wings = wingsOf(col * 3 + row * 5 + Math.floor(firstWing * 8));
      const set = moth ? { ...wings, base: lerpColor(sand, white, 0.2), rim: lerpColor(brown, sand, 0.4), mark: brown, extra: white, body: sand } : wings;
      pen.at(x + (flip ? 1 : -1) * 0.64, y, 0.9 * wingSize, (p) => butterfly(p, hues, set, own[5]), (flip ? -1 : 1) * (1.0 + own[6] * 0.4));
      if (own[0] < writers) continue;
      // This one has nothing to say and only looks at a flower
      const petal = distinct(paper, [brights[Math.floor(own[3] * 6)], ...brights, ink], 80);
      pen.at(x + (flip ? -1 : 1) * 0.7, y, 1.3, (p) => flower(p, hues, Math.floor(own[4] * 4), petal, distinct(petal, [gold, white, line], 80)));
    }
    ctx.restore();
  },
};
