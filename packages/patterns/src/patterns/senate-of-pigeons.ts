import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bankRows', label: 'Bank Rows', min: 2, max: 4, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'pigeonSize', label: 'Pigeon Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'debaters', label: 'Debaters', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** The item at any place of an endless row, also before its start */
const ring = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];

/** Counts through the repeats of a row that can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.floor((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.ceil((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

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
    skins: warm ? ['#f2c6a4', '#8f5c40', '#d9a07a', '#6f4532', '#c98c61', '#f0b994', '#a86f4c'] : tones([0.98, 0.7, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#a85f30', '#d9a24e', '#26211f'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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

/** Ink or paper, whichever shows on a colour */
const inkOn = (look: Look, color: string) => distinct(color, [look.ink, look.pale], 95);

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
    readonly rim = 0.012,
  ) {}
  /** The same drawing plane moved, turned and scaled. Small things get a slightly thinner rim. */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim / size ** 0.75) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim * 2, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.74) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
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
    if (rim > 0) paint(deep(look, color, 0.74), Math.max(rim, 0.6 / pixel));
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

// ── A senator is 0.78 high and looks to the right. ─────────

type Gesture = 'rest' | 'speak' | 'object' | 'sleep' | 'whisper' | 'scroll' | 'cheer';

interface Senator {
  coat: string;
  neck: string;
  toga: string;
  hem: string;
  gesture: Gesture;
  wreath?: string;
}

function pigeon(pen: Pen, { coat, neck, toga, hem, gesture, wreath }: Senator) {
  const { look } = pen;
  const wing = deep(look, coat, 0.2);
  const sleep = gesture === 'sleep';
  for (const x of [-0.05, 0.08]) {
    pen.line(near(look, 8, 0.54), 0.036, [x, -0.1], [x, -0.015]);
    pen.line(near(look, 8, 0.54), 0.03, [x - 0.03, -0.012], [x + 0.07, -0.012]);
  }
  pen.poly(wing, [[-0.2, -0.24], [-0.46, -0.05], [-0.34, -0.02], [-0.12, -0.12]]);
  if (gesture === 'cheer' || gesture === 'object') pen.limb(wing, [[-0.12, -0.4], [-0.3, -0.62], [-0.3, -0.84]], [0.09, 0.09, 0.03]);
  // The body with its toga, one hem across the breast
  const body = (c: Ctx) => traceSmooth(c, [[0.04, -0.6], [0.2, -0.44], [0.24, -0.24], [0.1, -0.08], [-0.12, -0.08], [-0.28, -0.2], [-0.2, -0.42], [-0.1, -0.56]]);
  pen.form(toga, body);
  pen.clip(body, () => {
    pen.curve(hem, 0.085, [[-0.12, -0.6], [0.06, -0.4], [0.28, -0.3]]);
    pen.curve(hem, 0.06, [[-0.32, -0.16], [0, -0.06], [0.28, -0.16]]);
    if (pen.pixel > 40) for (const x of [-0.14, -0.04, 0.06]) pen.curve(lerpColor(toga, look.ink, 0.25), 0.014, [[x - 0.02, -0.4], [x + 0.03, -0.26], [x, -0.13]]);
  });
  const tilt = sleep ? 0.62 : gesture === 'speak' ? -0.16 : gesture === 'object' ? -0.1 : 0;
  pen.at(0.05, -0.54, 1, (p) => {
    p.limb(neck, [[0, 0.03], [0.02, -0.13]], [0.13, 0.11]);
    p.ball(coat, 0.03, -0.19, 0.135);
    const open = gesture === 'speak' || gesture === 'object' || gesture === 'cheer';
    const beak = near(look, 40, 0.66);
    if (open) {
      p.poly(beak, [[0.14, -0.26], [0.32, -0.28], [0.15, -0.18]]);
      p.poly(beak, [[0.14, -0.18], [0.28, -0.11], [0.12, -0.13]]);
    } else p.poly(beak, [[0.14, -0.24], [0.31, -0.16], [0.14, -0.12]]);
    p.ball(look.pale, 0.15, -0.23, 0.032);
    const dark = inkOn(look, coat);
    if (sleep || gesture === 'whisper') p.arc(dark, 0.022, 0.06, -0.22, 0.036, 0.1, 3.0);
    else {
      p.ball(near(look, 34, 0.7), 0.065, -0.22, 0.044);
      p.disc(look.ink, 0.07, -0.22, 0.023);
    }
    if (wreath) for (let i = 0; i < 5; i++) p.ball(wreath, ...polar(0.142, Math.PI * (0.92 + i * 0.17), 0.03, -0.19), 0.055, 0.026, Math.PI * (0.42 + i * 0.17));
  }, tilt);
  // The wing in front does the talking
  if (gesture === 'speak') pen.limb(wing, [[-0.02, -0.38], [0.2, -0.48], [0.44, -0.72]], [0.09, 0.085, 0.03]);
  else if (gesture === 'object') pen.limb(wing, [[-0.02, -0.38], [0.24, -0.42], [0.5, -0.46]], [0.09, 0.08, 0.03]);
  else if (gesture === 'cheer') pen.limb(wing, [[0.02, -0.38], [0.22, -0.6], [0.24, -0.86]], [0.09, 0.09, 0.03]);
  else if (gesture === 'scroll') {
    pen.box(look.pale, 0.1, -0.38, 0.28, 0.22, 0.01);
    for (const y of [-0.39, -0.17]) pen.box(hem, 0.07, y - 0.025, 0.34, 0.05, 0.025);
    for (let i = 0; i < 3; i++) pen.curve(look.ink, 0.013, [[0.14, -0.32 + i * 0.05], [0.2, -0.335 + i * 0.05], [0.27, -0.31 + i * 0.05], [0.34, -0.325 + i * 0.05]]);
    pen.limb(wing, [[-0.06, -0.36], [0.02, -0.22], [0.14, -0.24]], [0.09, 0.08, 0.04]);
  } else pen.blob(wing, [[-0.14, -0.42], [0.02, -0.34], [0.02, -0.2], [-0.16, -0.14], [-0.36, -0.1], [-0.26, -0.28]]);
}

/** A small brown bird with a purse of crumbs */
function sparrow(pen: Pen, purse: string) {
  const { look } = pen;
  const brown = near(look, 26, 0.46);
  for (const x of [-0.02, 0.05]) pen.line(look.ink, 0.02, [x, -0.06], [x, 0]);
  pen.poly(deep(look, brown, 0.3), [[-0.12, -0.14], [-0.3, -0.2], [-0.12, -0.08]]);
  pen.blob(brown, [[0.1, -0.24], [0.14, -0.12], [0.02, -0.04], [-0.15, -0.09], [-0.1, -0.2]]);
  pen.ball(brown, 0.08, -0.27, 0.09);
  pen.disc(look.pale, 0.12, -0.23, 0.04);
  pen.poly(look.ink, [[0.16, -0.29], [0.24, -0.25], [0.16, -0.22]], 0.004);
  pen.disc(look.ink, 0.1, -0.29, 0.018);
  pen.blob(purse, [[0.26, -0.24], [0.36, -0.12], [0.26, -0.05], [0.16, -0.12]]);
  pen.ball(near(look, 42, 0.74), 0.26, -0.25, 0.04);
}

function loaf(pen: Pen, color: string, w: number) {
  pen.form(color, (c) => {
    c.moveTo(-w, 0);
    c.bezierCurveTo(-w * 1.16, -w * 0.96, w * 1.16, -w * 0.96, w, 0);
    c.closePath();
  });
  for (const x of [-0.45, 0, 0.45]) pen.line(light(pen.look, color, 0.5), w * 0.1, [x * w - w * 0.1, -w * 0.24], [x * w + w * 0.12, -w * 0.52]);
}

const WIDE = 3.7;
/** Half the width of the hall between two columns */
const HALL = 1.56;

// scheme-mode: semantic — bg tints the hall, foregrounds hems, carpets and the wall, stone and togas stay pale
export const senateOfPigeons: PatternGenerator = {
  name: 'senate-of-pigeons',
  displayName: 'Senate of Pigeons',
  description:
    'The pigeons debate the bread question between white columns: one has been speaking since dawn, a senator has fallen asleep on his feet, a sparrow bribes the third row, and the statue has been voted out.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bankRows = getParam(options, paramDefs, 'bankRows');
    const pigeonSize = getParam(options, paramDefs, 'pigeonSize');
    const debaters = getParam(options, paramDefs, 'debaters');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.262, 60);
    const [slideX, slideY, first, stride, hue] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const birdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0105);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const colors = Array.from({ length: Math.max(4, brights.length) }, (_, i) => toned(look, ring(brights, i + Math.floor(hue * brights.length)), single ? [0.3, 0.5, 0.4][i % 3] : [0.4, 0.52, 0.34][i % 3]));
    const white = single ? by(1) : lerpColor(pale, '#ffffff', 0.4);
    const stone = single ? by(night ? 0.72 : 0.82) : lerpColor(near(look, 40, 0.84), pale, 0.4);
    const shade = lerpColor(stone, ink, 0.16);
    const coats = single ? [by(0.52), by(0.38), by(0.66)] : [near(look, 215, 0.56), near(look, 215, 0.42), lerpColor(near(look, 26, 0.6), pale, 0.15), lerpColor(ink, pale, 0.42)];
    const necks = single ? [by(0.26), by(0.7)] : [near(look, 150, 0.46), near(look, 300, 0.46)];
    const leaf = single ? by(0.2) : near(look, 120, 0.4);
    const crust = single ? by(0.6) : near(look, 32, 0.58);
    const hop = pick([2, 3], stride);
    // One hall: a floor with the speaker, and the benches rising behind
    const TIER = 0.74;
    const HIGH = 1.66 + bankRows * TIER;
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    pen.flat(stone, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (const row of repeats(offY, HIGH, halfY, HIGH)) {
      const floor = offY + row * HIGH;
      const top = floor - HIGH + 0.34;
      if (top - 0.4 > halfY || floor + 0.2 < -halfY) continue;
      const shift = offX + wrapIndex(row, 2) * WIDE * 0.5;
      const cells = repeats(shift, WIDE, halfX, WIDE).map((col) => ({ col, x: shift + col * WIDE })).filter(({ x }) => Math.abs(x) < halfX + WIDE * 0.7);
      for (const { col, x } of cells) {
        const wall = lerpColor(ring(colors, col + row * 2), night ? ink : bg, night ? 0.35 : 0.12);
        const [tint, act, turn, statueRoll] = rolls(placeAt(row, col), 4);
        const own = Math.floor(tint * 4);
        const hall = (c: Ctx) => {
          c.moveTo(x - HALL, floor);
          c.lineTo(x - HALL, top + 0.74);
          c.bezierCurveTo(x - HALL, top - 0.12, x + HALL, top - 0.12, x + HALL, top + 0.74);
          c.lineTo(x + HALL, floor);
          c.closePath();
        };
        pen.form(wall, hall);
        const serial = col + row * hop + Math.floor(first * 12);
        const bird = (tier: number, seat: number, gesture: Gesture, mirrored: boolean, px: number, py: number, size = 1) => {
          const [a, b, c, d] = rolls(birdAt(row * 8 + tier, col, seat), 4);
          const hem = distinct(white, [ring(colors, own + Math.floor(a * 3)), ring(colors, own + 1), ink], 90);
          pen.at(px, py, size * pigeonSize, (p) => pigeon(p, {
            coat: pick(coats, b),
            neck: pick(necks, c),
            toga: white,
            hem,
            gesture,
            wreath: d < 0.42 || gesture === 'speak' ? leaf : undefined,
          }), 0, mirrored);
        };
        pen.clip(hall, () => {
          // Painted frieze in the arch
          for (let i = -4; i < 5; i++) pen.disc(lerpColor(wall, pale, 0.24), x + i * 0.36, floor - HIGH + 0.92 + Math.abs(i) ** 1.8 * 0.02, 0.12);
          for (let tier = bankRows - 1; tier >= 0; tier--) {
            // The benches bend towards the speaker
            const y = floor - 0.8 - tier * TIER;
            const bow = 0.2;
            const at = (px: number) => y + bow * (1 - ((px - x) / HALL) ** 2) - bow;
            const bench = (from: number, to: number): Dot[] => [...Array.from({ length: 9 }, (_, i): Dot => {
              const px = x + (i / 4 - 1) * HALL * 1.05;
              return [px, at(px) + from];
            }), ...Array.from({ length: 9 }, (_, i): Dot => {
              const px = x - (i / 4 - 1) * HALL * 1.05;
              return [px, at(px) + to];
            })];
            pen.poly(stone, bench(0, 0.8));
            pen.poly(lerpColor(shade, wall, 0.42), bench(0.16, 0.8), 0);
            pen.poly(distinct(stone, [ring(colors, own + tier), ring(colors, own + tier + 1), ink], 70), bench(0.0, 0.07), 0.006);
            const seats = 5;
            for (let seat = 0; seat < seats; seat++) {
              const [here, mood, jitter] = rolls(birdAt(row * 8 + tier, col, seat + 20), 3);
              const px = x + (seat - (seats - 1) / 2) * 0.6 + (tier % 2 ? 0.2 : -0.08) + (jitter - 0.5) * 0.08;
              if (here >= debaters || Math.abs(px - x) > HALL + 0.1) continue;
              const special = wrapIndex(serial + tier * 2, 5) === seat;
              const gesture: Gesture = special ? (['sleep', 'object', 'cheer', 'scroll'] as const)[wrapIndex(serial + tier, 4)] : pick(['rest', 'whisper', 'rest', 'scroll', 'rest', 'rest', 'whisper'] as const, mood);
              bird(tier, seat, gesture, px > x, px, at(px) + 0.03);
            }
            // The third row, or the last there is, can be talked to
            if (tier === Math.min(2, bankRows - 1) && act < 0.7) pen.at(x + (turn < 0.5 ? 0.24 : -0.36), at(x) + 0.06, 1, (p) => sparrow(p, ring(colors, own + 2)));
          }
          // Down here is the bread. It lies on a cushion, as it should
          pen.flat(lerpColor(stone, pale, 0.3), x - HALL, floor - 0.42, HALL * 2, 0.5);
          for (let i = -5; i < 6; i++) pen.facet(lerpColor(ring(colors, own + 1), stone, 0.2), [x + i * 0.34, floor - 0.42], [x + i * 0.34 + 0.17, floor - 0.42], [x + i * 0.46 + 0.23, floor], [x + i * 0.46, floor]);
        });
        const speaker = turn < 0.5 ? -1 : 1;
        pen.box(white, x - 0.36, floor - 0.38, 0.72, 0.32, 0.02);
        for (let i = 0; i < 4; i++) pen.line(shade, 0.03, [x - 0.24 + i * 0.16, floor - 0.34], [x - 0.24 + i * 0.16, floor - 0.1]);
        pen.blob(ring(colors, own + 3), [[x - 0.4, floor - 0.42], [x, floor - 0.5], [x + 0.4, floor - 0.42], [x + 0.36, floor - 0.34], [x, floor - 0.36], [x - 0.36, floor - 0.34]]);
        for (const s of [-1, 1]) pen.ball(near(look, 44, 0.72), x + s * 0.42, floor - 0.38, 0.045);
        pen.at(x, floor - 0.43, 1, (p) => loaf(p, crust, 0.31));
        // The first speaker, on a step of his own
        pen.box(stone, x + speaker * 0.98 - 0.26, floor - 0.2, 0.52, 0.2, 0.02);
        bird(7, 0, 'speak', speaker > 0, x + speaker * 0.98, floor - 0.2, 1.24);
        if (statueRoll < 0.6) {
          // Voted out: the statue leaves on wheels
          pen.at(x - speaker * 0.98, floor + 0.02, 1.02, (p) => {
            const marble: Senator = { coat: white, neck: white, toga: lerpColor(white, stone, 0.5), hem: shade, gesture: 'rest' };
            p.at(0, -0.3, 1, (q) => pigeon(q, marble));
            p.box(white, -0.24, -0.32, 0.48, 0.24, 0.015);
            p.flat(shade, 0.08, -0.31, 0.15, 0.22);
            for (const wx of [-0.15, 0.15]) p.ball(ink, wx, -0.06, 0.07);
          }, 0, speaker < 0);
        } else bird(7, 1, 'object', speaker < 0, x - speaker * 0.98, floor, 1.1);
      }
      // Columns stand in front of the halls
      for (const { x } of cells) {
        const px = x + WIDE / 2;
        const shaft = (c: Ctx) => c.rect(px - 0.17, top + 0.36, 0.34, floor - top - 0.36);
        pen.form(white, shaft);
        for (const [dx, w] of [[-0.08, 0.035], [0.0, 0.035], [0.08, 0.09]]) pen.flat(shade, px + dx, top + 0.4, w, floor - top - 0.5);
        pen.box(white, px - 0.25, floor - 0.13, 0.5, 0.15, 0.03);
        pen.box(white, px - 0.3, top + 0.22, 0.6, 0.12, 0.02);
        for (const s of [-1, 1]) {
          pen.ball(white, px + s * 0.2, top + 0.4, 0.1);
          pen.arc(shade, 0.026, px + s * 0.2, top + 0.4, 0.05, 0, 5);
        }
      }
      // The cornice with its meander of steps
      pen.box(white, -halfX - 0.2, floor, halfX * 2 + 0.4, 0.34);
      const band = ring(colors, row + 1);
      pen.flat(band, -halfX - 0.2, floor + 0.09, halfX * 2 + 0.4, 0.15);
      for (const i of repeats(offX, 0.3, halfX, 0.3)) pen.line(white, 0.03, [offX + i * 0.3 - 0.1, floor + 0.21], [offX + i * 0.3 - 0.1, floor + 0.125], [offX + i * 0.3 + 0.08, floor + 0.125], [offX + i * 0.3 + 0.08, floor + 0.18], [offX + i * 0.3 - 0.02, floor + 0.18]);
    }
    ctx.restore();
  },
};
