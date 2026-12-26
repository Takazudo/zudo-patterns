import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'starSize', label: 'Star Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bathers', label: 'Bathers', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'pool', label: 'Pool', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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

// ── Starfish with a radius of one ─────────

type Skin = 'dots' | 'stripes' | 'plain' | 'rings' | 'checks' | 'ridges' | 'blotches' | 'tips' | 'zigzag' | 'petals';
const SKINS: readonly Skin[] = ['dots', 'stripes', 'tips', 'rings', 'ridges', 'checks', 'petals', 'blotches', 'zigzag', 'plain'];
type Mood = 'smile' | 'laugh' | 'shades' | 'sleep' | 'open' | 'wink';

interface Guest {
  base: string;
  mark: string;
  skin: Skin;
  line: string;
}
/** An arm: its direction in degrees, 0 is up, and its length */
type Arm = readonly [angle: number, length?: number, bend?: number];
const STAND: readonly Arm[] = [[0], [78], [152, 1.02], [208, 1.02], [282]];

const armTip = ([angle, length = 1, bend = 0]: Arm): Dot => polar(length * 0.96, ((angle + bend) / 180) * Math.PI - Math.PI / 2);

function starfish(pen: Pen, { base, mark, skin, line }: Guest, mood: Mood, arms: readonly Arm[] = STAND, more?: { face?: number; hat?: (pen: Pen) => void }) {
  const { look } = pen;
  const around = arms.map(([angle, length = 1, bend = 0]) => ({ a: (angle / 180) * Math.PI - Math.PI / 2, tip: ((angle + bend) / 180) * Math.PI - Math.PI / 2, length }));
  const points: Dot[] = around.flatMap(({ a, tip, length }, i) => {
    const next = around[(i + 1) % around.length];
    const gap = wrap(next.a - a, TAU);
    const [tx, ty] = polar(length * 0.86, tip);
    return [
      polar(0.56 * Math.min(1, length), a - 0.36),
      [tx + Math.cos(tip - Math.PI / 2) * 0.17, ty + Math.sin(tip - Math.PI / 2) * 0.17],
      polar(length * 1.02, tip),
      [tx + Math.cos(tip + Math.PI / 2) * 0.17, ty + Math.sin(tip + Math.PI / 2) * 0.17],
      polar(0.56 * Math.min(1, length), a + 0.36),
      polar(0.47, a + gap / 2),
    ] as Dot[];
  });
  const shape = (c: Ctx) => traceSmooth(c, points);
  pen.form(base, shape);
  pen.clip(shape, () => {
    for (const { a, tip, length } of around) {
      const at = (t: number, off = 0): Dot => {
        const [bx, by] = between(polar(0.3, a), polar(length, tip), (t - 0.3) / 0.7);
        return [bx + Math.cos(tip + Math.PI / 2) * off, by + Math.sin(tip + Math.PI / 2) * off];
      };
      if (skin === 'dots') for (const [t, r] of [[0.5, 0.07], [0.68, 0.058], [0.84, 0.045]]) {
        pen.disc(mark, ...at(t), r);
        for (const s of [-1, 1]) pen.disc(mark, ...at(t - 0.1, s * (0.24 - t * 0.14)), r * 0.62);
      }
      if (skin === 'stripes') for (const t of [0.52, 0.68, 0.84, 1]) pen.line(mark, 0.075, at(t, -0.4), at(t, 0.4));
      if (skin === 'tips') pen.disc(mark, ...at(1.02), 0.3);
      if (skin === 'ridges') for (const s of [-1, 0, 1]) pen.line(mark, 0.05, at(0.52, s * 0.15), at(0.94, s * 0.05));
      if (skin === 'checks') for (let i = 0; i < 6; i++) for (let j = -2; j <= 2; j++) if ((i + j) % 2 === 0) {
        const [t, d] = [0.42 + i * 0.12, j * 0.12];
        pen.facet(mark, at(t, d), at(t + 0.12, d), at(t + 0.12, d + 0.12), at(t, d + 0.12));
      }
      if (skin === 'petals') pen.disc(mark, ...at(0.68), 0.25, 0.1, tip);
      if (skin === 'blotches') {
        pen.disc(mark, ...at(0.66, 0.1), 0.13, 0.1, a);
        pen.disc(mark, ...at(0.9, -0.06), 0.09, 0.08, a);
      }
      if (skin === 'zigzag') for (const t of [0.52, 0.72, 0.92]) pen.stroke(mark, 0.055, (c) => {
        for (const [d, k] of [[-0.3, 0], [-0.15, 0.09], [0, 0], [0.15, 0.09], [0.3, 0]]) c.lineTo(...at(t + k, d));
      });
    }
    if (skin === 'rings') for (const r of [0.56, 0.74, 0.92]) pen.arc(mark, 0.06, 0, 0, r, 0, TAU);
    pen.disc(base, 0, 0, 0.4);
    // Light from the upper left
    pen.form(withAlpha(line, 0.14), (c) => {
      c.arc(0, 0, 1.3, -0.5, Math.PI * 0.8);
      c.quadraticCurveTo(0.42, 0.42, 1.14, -0.62);
      c.closePath();
    }, 0);
  });
  pen.at(0, 0, 0.36, (f) => {
    const ink = distinct(base, [line, look.pale], 100);
    const cheek = lerpColor(base, look.single ? line : near(look, 6, 0.5), 0.4);
    for (const s of [-1, 1]) {
      if (mood === 'shades') continue;
      if (mood === 'laugh' || (mood === 'wink' && s > 0)) f.arc(ink, 0.13, s * 0.4, -0.04, 0.17, Math.PI * 1.1, Math.PI * 1.9);
      else if (mood === 'sleep') f.arc(ink, 0.13, s * 0.4, -0.2, 0.17, 0.3, Math.PI - 0.3);
      else f.disc(ink, s * 0.4, -0.12, 0.12, 0.17);
      f.disc(cheek, s * 0.72, 0.22, 0.18, 0.13);
    }
    if (mood === 'shades') {
      f.line(line, 0.12, [-0.9, -0.24], [0.9, -0.24]);
      for (const s of [-1, 1]) {
        f.form(lerpColor(line, near(look, 210, 0.4), 0.35), (c) => c.roundRect(s * 0.42 - 0.34, -0.34, 0.68, 0.46, [0.08, 0.08, 0.24, 0.24]), 0.06);
        f.line(look.pale, 0.08, [s * 0.42 - 0.16, -0.18], [s * 0.42 - 0.02, -0.18]);
      }
    }
    if (mood === 'laugh') f.form(ink, (c) => {
      c.moveTo(-0.32, 0.24);
      c.quadraticCurveTo(0, 0.32, 0.32, 0.24);
      c.quadraticCurveTo(0, 0.86, -0.32, 0.24);
    }, 0);
    else if (mood === 'open') f.disc(ink, 0, 0.44, 0.15, 0.2);
    else f.arc(ink, 0.12, 0, 0.12, 0.3, 0.2 * Math.PI, 0.8 * Math.PI);
  }, more?.face ?? 0, false, 0.1);
  if (more?.hat) pen.at(...polar((arms[0][1] ?? 1) * 0.78, around[0].tip), 1, more.hat, around[0].tip + Math.PI / 2);
}

// ── Things for a day at the pool ─────────

interface Hotel {
  look: Look;
  line: string;
  /** Red, yellow, green, blue */
  tones: readonly string[];
  white: string;
  water: readonly [string, string, string];
  tile: string;
  guest: (k: number, behind: string) => Guest;
}

function drink(pen: Pen, { look, tones, white }: Hotel, k: number) {
  // Stands on the hand and is one unit high
  const juice = tones[k % 3];
  const glass = (c: Ctx) => {
    c.moveTo(-0.3, -0.72);
    c.lineTo(0.3, -0.72);
    c.lineTo(0.2, 0);
    c.lineTo(-0.2, 0);
    c.closePath();
  };
  pen.line(tones[(k + 1) % 3], 0.09, [0.04, -0.4], [0.24, -1.12], [0.44, -1.16]);
  pen.form(white, glass);
  pen.clip(glass, () => pen.flat(juice, -0.4, -0.54, 0.8, 0.6));
  pen.ball(tones[(k + 2) % 3], -0.28, -0.74, 0.17);
  pen.disc(look.pale, -0.28, -0.74, 0.07);
}

function parasol(pen: Pen, { tones, white, line }: Hotel, x: number, y: number, r: number, k: number, turn = 0) {
  // Seen from a little above
  pen.line(line, 0.028, [x, y - r * 0.2], [x, y + r * 1.75]);
  pen.at(x, y, r, (p) => {
    const dome = (c: Ctx) => {
      c.moveTo(-1, 0.16);
      c.bezierCurveTo(-0.92, -0.92, 0.92, -0.92, 1, 0.16);
      for (let i = 0; i < 6; i++) c.quadraticCurveTo(1 - (i + 0.5) / 3, 0.36, 1 - (i + 1) / 3, 0.16 + (i % 6 === 5 ? 0 : 0.03));
      c.closePath();
    };
    p.form(white, dome);
    p.clip(dome, () => {
      for (const i of [-3, -1, 1]) p.form(tones[k % 4], (c) => {
        c.moveTo(0, -0.7);
        c.quadraticCurveTo(i * 0.26, -0.4, i / 3, 0.5);
        c.lineTo((i + 1) / 3, 0.5);
        c.quadraticCurveTo((i + 1) * 0.26, -0.4, 0, -0.7);
      }, 0);
    });
    p.stroke(line, 0.045, dome);
    p.ball(tones[1], 0, -0.7, 0.09);
  }, turn, false, 0.05);
}

/** A towel with five points */
function towel(pen: Pen, { tones, white }: Hotel, r: number, k: number, turn: number) {
  const color = tones[k % 4];
  const shape = (scale: number) => (c: Ctx) => {
    for (let i = 0; i < 10; i++) c.lineTo(...polar(r * scale * (i % 2 ? 0.62 : 1.18), turn - Math.PI / 2 + (i / 10) * TAU));
    c.closePath();
  };
  pen.form(color, shape(1));
  pen.form(white, shape(0.9), 0);
  pen.form(color, shape(0.8), 0);
}

function urchin(pen: Pen, { tones, white, line, look }: Hotel, spine: string) {
  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * TAU;
    const long = 1.05 + (i % 3) * 0.12;
    pen.facet(spine, polar(0.6, a - 0.12), polar(long, a), polar(0.6, a + 0.12));
  }
  pen.ball(spine, 0, 0, 0.7);
  for (const s of [-1, 1]) {
    pen.ball(look.pale, s * 0.24, -0.04, 0.17, 0.2);
    pen.disc(line, s * 0.24 + 0.04, 0, 0.08, 0.1);
  }
  pen.form(tones[0], (c) => {
    c.moveTo(-0.62, -0.3);
    c.bezierCurveTo(-0.6, -1, 0.6, -1, 0.62, -0.3);
    c.closePath();
  });
  pen.form(white, (c) => c.ellipse(0.3, -0.3, 0.66, 0.13, 0.06, 0, TAU));
  pen.line(line, 0.06, [0.02, 0.3], [0.3, 0.32]);
  pen.ball(tones[1], 0.38, 0.32, 0.13);
}

type Scene = (pen: Pen, hotel: Hotel, size: number, own: readonly number[]) => void;
/** On the deck: the ground is y = 0 */
const DECK: readonly Scene[] = [
  // Five arms, five drinks
  (pen, hotel, size) => {
    const arms: Arm[] = [[0], [66, 1.06], [148], [212], [294, 1.06]];
    pen.disc(withAlpha(hotel.line, 0.28), 0, 0.01, 0.26 * size, 0.03);
    pen.at(0, -0.28 * size, 0.33 * size, (p) => {
      starfish(p, hotel.guest(0, hotel.tile), 'laugh', arms);
      arms.forEach((arm, i) => {
        const [x, y] = armTip(arm);
        p.at(x * 1.02, i === 2 || i === 3 ? y + 0.04 : y - 0.02, 0.44, (glass) => drink(glass, hotel, i), [0, 0.12, 0.3, -0.3, -0.12][i], false, 0.09);
      });
    });
  },
  // One has to be turned like a pancake
  (pen, hotel, size) => {
    pen.at(-0.14, -0.17, 1, (p) => {
      p.ctx.scale(1, 0.72);
      towel(p, hotel, 0.27 * size, 0, 0.2);
      p.at(0, 0, 0.25 * size, (s) => starfish(s, hotel.guest(1, hotel.tones[0]), 'sleep', [[12], [84], [156], [228], [300]], { face: 0.2 }), 0, false, 0.05);
    });
    pen.at(0.3, -0.25 * size, 0.25 * size, (p) => {
      starfish(p, hotel.guest(2, hotel.tile), 'smile', [[4], [80, 0.95], [154], [206], [262, 1.1]]);
      p.line(hotel.line, 0.09, [-0.9, 0.06], [-1.5, 0.4]);
      p.at(-1.66, 0.5, 1, (blade) => blade.form(lerpColor(hotel.look.pale, hotel.line, 0.22), (c) => c.roundRect(-0.28, -0.13, 0.5, 0.26, 0.08)), -0.55);
      p.facet(hotel.white, [-0.2, 0.5], [0.2, 0.5], [0.28, 0.86], [-0.28, 0.86]);
    });
  },
  // The lifeguard is an urchin
  (pen, hotel, size) => {
    for (const s of [-1, 1]) pen.line(hotel.line, 0.05, [s * 0.14, -0.42], [s * 0.21, 0]);
    for (const s of [-1, 1]) pen.line(hotel.white, 0.028, [s * 0.14, -0.42], [s * 0.21, 0]);
    for (const y of [-0.12, -0.25]) pen.box(hotel.white, -0.19, y, 0.38, 0.026, 0.01, 0.012);
    pen.box(hotel.tones[0], -0.2, -0.44, 0.4, 0.05, 0.02);
    pen.at(0, -0.6, 0.165 * size, (p) => urchin(p, hotel, lerpColor(hotel.line, hotel.look.single ? hotel.look.pale : near(hotel.look, 290, 0.4), 0.45)), 0, false, 0.05);
    pen.at(0.31, -0.13 * size, 0.135 * size, (p) => starfish(p, hotel.guest(3, hotel.tile), 'open'), 0.1, false, 0.06);
  },
  // A child counts to five
  (pen, hotel, size) => {
    pen.box(lerpColor(hotel.tones[1], hotel.line, 0.45), -0.36, -0.44, 0.34, 0.34, 0.02);
    pen.box(lerpColor(hotel.tones[3], hotel.line, 0.5), -0.335, -0.415, 0.29, 0.25, 0.01, 0);
    for (const [x, y] of [[-0.28, -0.36], [-0.1, -0.36], [-0.19, -0.29], [-0.28, -0.22], [-0.1, -0.22]]) pen.disc(hotel.white, x, y, 0.028);
    for (const x of [-0.32, -0.06]) pen.line(hotel.line, 0.022, [x, -0.1], [x, 0]);
    pen.at(0.16, -0.16 * size, 0.19 * size, (p) => starfish(p, hotel.guest(4, hotel.tile), 'laugh', [[0], [60, 1.05], [152], [208], [280, 1.08]]), 0, false, 0.05);
    [0, 1, 2, 3, 4].forEach((i) => pen.ball(hotel.tones[i % 4], 0.0 + i * 0.088, -0.42 * size - Math.sin((i / 4) * Math.PI) * 0.08, 0.032));
  },
  // Lunch below a parasol
  (pen, hotel, size, own) => {
    pen.disc(withAlpha(hotel.line, 0.25), 0, 0.01, 0.4, 0.04);
    parasol(pen, hotel, 0, -0.54, 0.34, Math.floor(own[0] * 4));
    for (const s of [-1, 1]) pen.at(s * 0.25, -0.2 * size, 0.22 * size, (p) => starfish(p, hotel.guest(5 + s, hotel.tile), s > 0 ? 'wink' : 'shades', [[s * -6], [76], [150], [210], [284]]), s * 0.06, false, 0.05);
    pen.line(hotel.line, 0.03, [0, -0.2], [0, 0]);
    pen.ball(hotel.white, 0, -0.2, 0.13, 0.04);
    pen.at(-0.05, -0.2, 0.12, (p) => drink(p, hotel, 1), 0, false, 0.1);
    pen.at(0.06, -0.19, 0.12, (p) => drink(p, hotel, 2), 0, false, 0.1);
  },
  // A waiter brings ice cream
  (pen, hotel, size) => {
    pen.disc(withAlpha(hotel.line, 0.28), 0, 0.01, 0.22, 0.028);
    pen.at(0, -0.24 * size, 0.27 * size, (p) => {
      starfish(p, hotel.guest(8, hotel.tile), 'smile', [[0], [58, 1.1], [152], [208], [276, 0.95]], {
        hat: (h) => {
          h.box(hotel.white, -0.2, -0.36, 0.4, 0.3, [0.14, 0.14, 0, 0]);
        },
      });
      for (const s of [-1, 1]) p.poly(hotel.line, [[0, 0.42], [s * 0.2, 0.33], [s * 0.2, 0.52]], 0.02);
      const [x, y] = armTip([58, 1.12]);
      p.ball(lerpColor(hotel.look.pale, hotel.line, 0.2), x + 0.06, y - 0.03, 0.52, 0.1);
      for (const [dx, k] of [[-0.22, 0], [0.08, 1], [0.36, 2]]) {
        p.poly(lerpColor(hotel.tones[1], hotel.line, 0.2), [[x + dx - 0.13, y - 0.36], [x + dx + 0.13, y - 0.36], [x + dx, y - 0.06]], 0.035);
        p.ball([hotel.tones[0], hotel.white, hotel.tones[2]][k], x + dx, y - 0.44, 0.16);
        p.disc(hotel.look.pale, x + dx - 0.05, y - 0.5, 0.04);
      }
    });
  },
  // Asleep in a deck chair
  (pen, hotel, size, own) => {
    const cloth = hotel.tones[Math.floor(own[1] * 4)];
    pen.disc(withAlpha(hotel.line, 0.25), 0, 0.01, 0.32, 0.03);
    for (const [a, b] of [[[-0.3, 0], [0.22, -0.44]], [[0.26, 0], [-0.28, -0.2]]] as const) pen.line(hotel.line, 0.034, a, b);
    pen.poly(cloth, [[-0.32, -0.17], [-0.24, -0.09], [0.28, -0.42], [0.2, -0.5]]);
    pen.at(-0.02, -0.33, 0.24 * size, (p) => starfish(p, hotel.guest(9, cloth), 'shades', [[0], [84], [160], [216], [270, 0.9]], { face: -0.4 }), 0.75, false, 0.05);
    pen.at(-0.33, 0, 0.13, (p) => drink(p, hotel, 0), 0, false, 0.1);
  },
];

/** In the water: the surface near the swimmer is y = 0 */
const SWIM: readonly Scene[] = [
  // On a ring
  (pen, hotel, size, own) => {
    const ring = hotel.tones[Math.floor(own[0] * 3)];
    pen.at(0, 0, 0.27 * size, (p) => {
      p.ball(ring, 0, 0.1, 1, 0.66);
      p.clip((c) => c.ellipse(0, 0.1, 1, 0.66, 0, 0, TAU), () => {
        for (let i = 0; i < 8; i += 2) p.form(hotel.white, (c) => {
          c.moveTo(0, 0.1);
          c.arc(0, 0.1, 1.2, (i / 8) * TAU, ((i + 1) / 8) * TAU);
          c.closePath();
        }, 0);
      });
      p.stroke(hotel.line, 0.05, (c) => c.ellipse(0, 0.1, 1, 0.66, 0, 0, TAU));
      p.ball(hotel.water[0], 0, 0.12, 0.48, 0.28);
      p.at(0, -0.12, 0.88, (s) => starfish(s, hotel.guest(10, ring), own[1] < 0.5 ? 'shades' : 'laugh', [[0], [82], [146, 0.92], [214, 0.92], [278]]));
    }, 0, false, 0.05);
  },
  // Crawls
  (pen, hotel, size) => {
    pen.at(0, -0.03, 0.27 * size, (p) => {
      p.clip((c) => c.rect(-1.6, -1.8, 3.2, 1.98), () => starfish(p, hotel.guest(11, hotel.water[1]), 'open', [[30], [96, 1.1], [168], [240], [318, 1.12]]));
      for (const [k, w] of [[0, 1.02], [1, 0.72]]) p.curve(hotel.white, 0.09, [[-w, 0.2 + k * 0.17], [-w * 0.5, 0.12 + k * 0.17], [0, 0.22 + k * 0.17], [w * 0.5, 0.12 + k * 0.17], [w, 0.2 + k * 0.17]]);
      for (const [x, y] of [[-1.05, -0.5], [-0.86, -0.82], [1.16, -0.4]]) p.ball(hotel.white, x, y, 0.08);
    }, 0, false, 0.05);
  },
  // Two starfish in the air with a ball
  (pen, hotel, size) => {
    pen.at(-0.02, -0.2, 0.22 * size, (p) => starfish(p, hotel.guest(12, hotel.water[1]), 'laugh', [[0], [70, 1.08], [140], [200], [290, 1.08]]), 0.3, false, 0.05);
    pen.ball(hotel.white, 0.27, -0.34, 0.082);
    pen.clip((c) => c.arc(0.27, -0.34, 0.082, 0, TAU), () => {
      for (const i of [0, 2, 4]) pen.form(hotel.tones[i / 2], (c) => {
        c.moveTo(0.27, -0.34);
        c.arc(0.27, -0.34, 0.1, i * 1.05, i * 1.05 + 1.05);
        c.closePath();
      }, 0);
    });
    pen.curve(hotel.white, 0.026, [[-0.24, 0.06], [-0.1, 0.01], [0.02, 0.07], [0.14, 0.01], [0.26, 0.06]]);
    for (const [x, y] of [[-0.24, -0.04], [0.2, -0.05], [-0.13, -0.07]]) pen.ball(hotel.white, x, y, 0.02);
  },
  // Snorkel, only the upper half
  (pen, hotel, size) => {
    pen.at(0, 0.02, 0.29 * size, (p) => {
      p.line(hotel.line, 0.17, [0.5, 0.05], [0.56, -0.95]);
      p.line(hotel.tones[1], 0.1, [0.5, 0.05], [0.56, -0.95]);
      p.clip((c) => c.rect(-1.4, -1.6, 2.8, 1.78), () => {
        starfish(p, hotel.guest(13, hotel.water[1]), 'smile', [[0], [72], [146], [214], [288]]);
        p.form(withAlpha(hotel.water[2], 0.55), (c) => c.roundRect(-0.34, -0.2, 0.68, 0.32, 0.12), 0.07, hotel.tones[0]);
      });
      p.curve(hotel.white, 0.09, [[-0.98, 0.2], [-0.5, 0.12], [0, 0.22], [0.5, 0.12], [0.98, 0.2]]);
    }, 0, false, 0.05);
  },
  // An air bed for two
  (pen, hotel, size, own) => {
    const color = hotel.tones[Math.floor(own[2] * 3)];
    for (let i = 0; i < 5; i++) pen.box(i % 2 ? hotel.white : color, -0.42 + i * 0.168, -0.1, 0.17, 0.27, 0.05);
    pen.at(-0.17, -0.03, 0.2 * size, (p) => starfish(p, hotel.guest(14, color), 'sleep'), 0.4, false, 0.055);
    pen.at(0.2, 0.0, 0.18 * size, (p) => starfish(p, hotel.guest(15, color), 'shades'), -0.3, false, 0.055);
  },
];

/** The board sticks out over the water; its rail stands at x = 0 on the far edge */
function divingBoard(pen: Pen, hotel: Hotel, size: number, dance: boolean) {
  for (const x of [-0.36, -0.22]) pen.line(hotel.line, 0.036, [x, -0.12], [x, 0.04]);
  pen.box(hotel.white, -0.44, -0.15, 0.92, 0.045, 0.02);
  for (let i = 0; i < 8; i++) pen.flat(hotel.tones[3], -0.4 + i * 0.112, -0.14, 0.05, 0.024);
  if (dance) {
    for (const [x, s] of [[-0.13, -1], [0.24, 1]]) pen.at(x, -0.35 * size, 0.225 * size, (p) => starfish(p, hotel.guest(16 + s, hotel.tile), s < 0 ? 'laugh' : 'smile', s < 0 ? [[0], [74, 1.04], [140], [196], [300, 1.05]] : [[0], [58, 1.05], [164], [220], [284, 1.04]]), s * 0.1, false, 0.05);
    for (const [x, y] of [[-0.42, -0.62], [0.52, -0.66], [0.05, -0.72]]) {
      pen.disc(hotel.line, x, y, 0.026, 0.02, -0.3);
      pen.line(hotel.line, 0.014, [x + 0.022, y], [x + 0.03, y - 0.1], [x + 0.07, y - 0.08]);
    }
  } else {
    pen.at(0.6, -0.34, 0.23 * size, (p) => starfish(p, hotel.guest(18, hotel.tile), 'open', [[0], [40, 1.06], [150], [206], [320, 1.06]]), 2.3, false, 0.05);
    pen.curve(hotel.white, 0.024, [[0.36, -0.24], [0.42, -0.44], [0.55, -0.58]]);
    pen.at(-0.2, -0.3 * size, 0.17 * size, (p) => starfish(p, hotel.guest(19, hotel.tile), 'smile'), 0, false, 0.06);
  }
}

// scheme-mode: semantic — bg for the terrace, foregrounds by hue for water, guests and parasols
export const starfishHotelPool: PatternGenerator = {
  name: 'starfish-hotel-pool',
  displayName: 'Starfish Hotel Pool',
  description:
    'At the pool of the starfish hotel five arms hold five drinks, a sunbather is turned with a spatula, an urchin is the lifeguard, two dance on the diving board, and a child has counted to five.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const starSize = getParam(options, paramDefs, 'starSize');
    const bathers = getParam(options, paramDefs, 'bathers');
    const pool = getParam(options, paramDefs, 'pool');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 88);
    const [slideX, slideY, firstDeck, firstSwim, step, hue] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const across = 0.98;
    const terrace = 0.9;
    const deep = 0.98 * pool;
    const down = terrace + deep;
    const offX = (slideX - 0.5) * across;
    const offY = (slideY - 0.5) * 0.5 - 0.05;

    const line = lerpColor(ink, near(look, 225, 0.2), 0.25);
    const by = (level: number) => lerpColor(ink, pale, level);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const blue = single ? by(night ? 0.42 : 0.5) : near(look, 192, night ? 0.44 : 0.53);
    const water = [blue, lerpColor(blue, pale, 0.2), lerpColor(blue, line, 0.3)] as const;
    const tones = single ? [by(0.3), by(0.78), by(0.55), by(0.42)] : [near(look, 6, 0.52), near(look, 44, 0.76), near(look, 150, 0.5), near(look, 218, 0.38)];
    const tile = night ? lerpColor(bg, single ? pale : near(look, 30, 0.5), 0.24) : lerpColor(bg, single ? tones[0] : near(look, 40, 0.8), single ? 0.1 : 0.36);
    const strong = single ? [by(0.86), by(0.3), by(0.68), by(0.16)] : [...look.brights, near(look, 24, 0.6), near(look, 345, 0.62), near(look, 280, 0.46)].map((color) => toned(look, color, Math.max(0.38, Math.min(0.78, Math.log(lightness(color)) / 3))));
    const stride = pick([1, 2, 3, 5], step);

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY - terrace < halfY; row++) {
      /** Where the terrace ends and the water begins */
      const edge = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const from = Math.floor((-halfX - shift) / across) - 1;
      const to = Math.ceil((halfX - shift) / across) + 1;
      if (edge + deep < -halfY - 0.3) continue;

      // Terrace of square tiles
      pen.flat(tile, -halfX - 0.1, edge - terrace, halfX * 2 + 0.2, terrace);
      const slab = 0.23;
      for (let j = 0; j * slab < terrace; j++) for (let i = Math.floor((-halfX - shift) / slab) - 1; i * slab + shift < halfX; i++) if (wrap(i + j, 2)) pen.flat(lerpColor(tile, night ? pale : line, 0.07), i * slab + shift, edge - j * slab - slab, slab, slab);

      // The pool: its rim, a mosaic, the water in three depths and nets of light
      const pulse = (c: Ctx, y: number, high: number, long: number, phase: number) => {
        const first = Math.floor((-halfX - shift) / long) - 1;
        c.moveTo(shift + (first + phase) * long, y);
        for (let i = first; (i + phase) * long + shift < halfX + long; i++) c.quadraticCurveTo(shift + (i + 0.5 + phase) * long, y + (wrap(i, 2) ? high : -high), shift + (i + 1 + phase) * long, y);
      };
      pen.flat(water[0], -halfX - 0.1, edge, halfX * 2 + 0.2, deep);
      pen.form(water[1], (c) => {
        pulse(c, edge + deep * 0.36, 0.05, 0.46, 0);
        c.lineTo(halfX + 1, edge);
        c.lineTo(-halfX - 1, edge);
        c.closePath();
      }, 0);
      for (let j = 0; j < 5; j++) {
        const y = edge + 0.2 + (j / 5) * (deep - 0.18);
        pen.stroke(lerpColor(water[0], j % 2 ? white : water[2], j % 2 ? 0.55 : 0.7), 0.02, (c) => pulse(c, y, 0.042, 0.23, (j % 3) * 0.33));
      }
      pen.flat(lerpColor(water[2], line, 0.35), -halfX - 0.1, edge, halfX * 2 + 0.2, 0.11);
      for (let i = Math.floor((-halfX - shift) / 0.06) - 1; i * 0.06 + shift < halfX; i++) if (unit > 60) pen.flat(wrap(i, 4) < 2 ? tones[3] : water[1], i * 0.06 + shift + 0.006, edge + 0.028 + (wrap(i, 2) ? 0.034 : 0), 0.046, 0.03);
      pen.form(white, (c) => c.rect(-halfX - 0.2, edge - 0.055, halfX * 2 + 0.4, 0.075));
      pen.form(white, (c) => c.rect(-halfX - 0.2, edge + deep - 0.05, halfX * 2 + 0.4, 0.075));
      for (let i = Math.floor((-halfX - shift) / slab) - 1; i * slab + shift < halfX; i++) for (const y of [edge - 0.055, edge + deep - 0.05]) pen.line(lerpColor(white, line, 0.35), 0.01, [i * slab + shift, y], [i * slab + shift, y + 0.07]);

      const hotelAt = (col: number, turn: number): Hotel => ({
        look, line, tones, white, water, tile,
        guest: (k, behind) => {
          const own = rolls(cellAt(row, col, k + 40), 2);
          const at = wrap(col * 3 + row * 2 + k * 2 + Math.floor(hue * 9) + turn, strong.length);
          const base = distinct(behind, [strong[at], ...strong.slice(at), ...strong, pale, ink], 80);
          return { base, line, skin: SKINS[wrap(col * 3 + k * 7 + row + Math.floor(own[0] * 3), SKINS.length)], mark: distinct(base, [own[1] < 0.6 ? white : strong[(at + 2) % strong.length], white, line], 80) };
        },
      });
      // Swimmers, and a ladder now and then
      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col, 1), 7);
        const x = shift + (col + 0.5) * across;
        if (wrap(col + row, 3) === 0) {
          for (const dx of [-0.07, 0.07]) {
            pen.stroke(line, 0.044, (c) => {
              c.moveTo(x + dx, edge + 0.3);
              c.lineTo(x + dx, edge - 0.09);
              c.quadraticCurveTo(x + dx, edge - 0.17, x + dx + 0.05, edge - 0.15);
            });
            pen.stroke(white, 0.022, (c) => {
              c.moveTo(x + dx, edge + 0.3);
              c.lineTo(x + dx, edge - 0.09);
              c.quadraticCurveTo(x + dx, edge - 0.17, x + dx + 0.05, edge - 0.15);
            });
          }
          for (const y of [0.1, 0.2]) pen.box(white, x - 0.07, edge + y, 0.14, 0.022, 0.01, 0.01);
        }
        const second = pool > 0.95;
        for (const k of second ? [0, 1] : [0]) {
          if (own[k] > bathers && wrap(col, 2)) continue;
          const [sx, sy] = [shift + (col + (k ? 0.5 : 0) + (own[2 + k] - 0.5) * 0.12) * across, edge + (second ? (k ? 0.76 : 0.44) : 0.6) * deep];
          const scene = SWIM[wrap((col * 2 + k + row * 3) * (1 + (stride % 4)) + Math.floor(firstSwim * 5), SWIM.length)];
          pen.disc(withAlpha(water[2], 0.6), sx, sy + 0.12, 0.3, 0.06);
          pen.at(sx, sy, second ? 1.02 : 1.12, (p) => scene(p, hotelAt(col, k * 3), starSize, own.slice(4)), 0, own[5] < 0.5);
        }
      }
      // The terrace, back to front
      for (let col = from; col <= to; col++) {
        const own = rolls(cellAt(row, col, 2), 5);
        const x = shift + col * across;
        // Palms in pots behind
        const px = x + across * 0.5;
        const pot = edge - terrace * 0.5;
        pen.limb(lerpColor(tones[1], line, 0.5), [[px, pot], [px + 0.02, pot - 0.2]], [0.022, 0.016]);
        for (const a of [-2.7, -2.1, -1.57, -1, -0.4]) pen.limb(tones[2], [[px + 0.02, pot - 0.2], polar(0.12, a, px + 0.02, pot - 0.22), polar(0.2, a + (a < -1.6 ? -0.4 : a > -1.5 ? 0.4 : 0), px + 0.02, pot - 0.2)], [0.012, 0.03, 0.004], 0.01);
        pen.poly(tones[0], [[px - 0.08, pot - 0.06], [px + 0.08, pot - 0.06], [px + 0.055, pot + 0.07], [px - 0.055, pot + 0.07]]);
        if (wrap(col + row, 4) === 1) continue;
        const scene = DECK[wrap((col + row * 3) * stride + Math.floor(firstDeck * DECK.length), DECK.length)];
        if (own[1] > bathers) {
          // Nobody here, but the towel is
          pen.at(x, edge - 0.24, 1, (p) => {
            p.ctx.scale(1, 0.7);
            towel(p, hotelAt(col, 0), 0.24, Math.floor(own[2] * 4), own[3]);
          });
          continue;
        }
        pen.at(x, edge - 0.13 - own[3] * 0.05, 1.16, (p) => scene(p, hotelAt(col, 0), starSize, own.slice(2)), 0, own[4] < 0.5);
      }
      // Diving boards reach out over the water
      for (let col = from; col <= to; col++) if (wrap(col + row, 4) === 1) {
        const own = rolls(cellAt(row, col, 2), 1);
        pen.at(shift + col * across, edge, 1, (p) => divingBoard(p, { ...hotelAt(col, 0), tile: lerpColor(tile, water[1], 0.5) }, starSize, own[0] < 0.6));
      }
    }
    ctx.restore();
  },
};
