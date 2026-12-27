import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'prismSize', label: 'Prism Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'beamWidth', label: 'Beam Width', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'foxes', label: 'Foxes', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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

// ── Colours for many things ─────────

/** At least six clothes colours that differ from each other, whatever the palette holds */
function poolOf(look: Look): string[] {
  const levels = look.single ? [0.3, 0.52, 0.72, 0.4, 0.84, 0.62] : [0.5, 0.66, 0.4, 0.58, 0.74, 0.46];
  const count = Math.max(6, look.brights.length);
  return Array.from({ length: count }, (_, i) => toned(look, look.brights[i % look.brights.length], levels[(i + Math.floor(i / look.brights.length)) % levels.length]));
}

interface Scene {
  look: Look;
  pen: Pen;
  /** Half the picture, in units */
  halfX: number;
  halfY: number;
  pool: string[];
}
/** Puts the origin into the middle of the picture and scales it. The caller restores the context. */
function openScene(ctx: Ctx, options: PatternOptions, bg: string, fgColors: readonly string[], unit: number, rim: number): Scene {
  const look = lookOf(bg, fgColors);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { look, pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit, pool: poolOf(look) };
}
const single = (look: Look) => look.single;

// ── A fox, about one long, facing right, feet on y = 0 ─────────

interface Fur {
  coat: string;
  tip: string;
  dark: string;
}
type FoxPose = 'run' | 'trot' | 'sit' | 'sleep' | 'cold' | 'leap';

function foxHead(pen: Pen, { coat, tip, dark }: Fur, mood: 'open' | 'shut' | 'happy' | 'sad') {
  const { look } = pen;
  for (const [s, d] of [[-1, 0.16], [1, 0]] as const) pen.poly(s < 0 ? deep(look, coat, 0.25) : coat, [[-0.24 + d + (s < 0 ? 0.3 : 0), -0.14], [-0.2 + d + (s < 0 ? 0.26 : 0), -0.5], [0.06 + d + (s < 0 ? 0.24 : 0), -0.2]]);
  pen.poly(coat, [[-0.32, 0.02], [-0.22, -0.24], [0.16, -0.22], [0.6, 0.1], [0.12, 0.26], [-0.14, 0.22]]);
  pen.facet(tip, [-0.3, 0.05], [0.1, 0.06], [0.54, 0.11], [0.12, 0.245], [-0.13, 0.205]);
  pen.disc(dark, 0.58, 0.09, 0.05);
  const eye = distinct(coat, [dark, look.ink, look.pale], 80);
  if (mood === 'shut') pen.arc(eye, 0.035, 0.08, -0.05, 0.06, 0.2, Math.PI - 0.2);
  else if (mood === 'happy') pen.arc(eye, 0.035, 0.08, 0, 0.06, Math.PI + 0.2, TAU - 0.2);
  else pen.disc(eye, 0.09, -0.03, 0.04, 0.05);
  if (mood === 'sad') pen.line(eye, 0.03, [0.0, -0.08], [0.14, -0.13]);
}

function drawFox(pen: Pen, fur: Fur, pose: FoxPose, scarf?: string) {
  const { look } = pen;
  const { coat, tip, dark } = fur;
  const far = deep(look, coat, 0.28);
  const tail = (points: readonly Dot[]) => {
    pen.blob(coat, points);
    pen.clip((c) => traceSmooth(c, points), () => pen.disc(tip, points[2][0], points[2][1], 0.16));
  };
  const wool = (x: number, y: number) => {
    if (!scarf) return;
    pen.limb(scarf, [[x - 0.12, y - 0.04], [x + 0.02, y + 0.05], [x + 0.14, y + 0.03]], [0.065, 0.07, 0.06]);
    pen.limb(scarf, [[x - 0.06, y + 0.02], [x - 0.14, y + 0.26]], [0.05, 0.05]);
  };
  if (pose === 'sleep') {
    pen.blob(coat, [[-0.44, -0.14], [-0.3, -0.38], [0.1, -0.42], [0.42, -0.24], [0.44, -0.06], [0.2, 0], [-0.3, 0]]);
    pen.at(0.2, -0.2, 0.9, (p) => foxHead(p, fur, 'shut'), 0.25);
    tail([[-0.4, -0.16], [-0.36, 0.0], [0.24, -0.02], [0.14, -0.14], [-0.14, -0.17]]);
    wool(0.02, -0.2);
    return;
  }
  if (pose === 'sit' || pose === 'cold') {
    tail([[-0.16, -0.06], [-0.42, -0.02], [-0.66, -0.22], [-0.5, -0.26], [-0.3, -0.2]]);
    pen.limb(far, [[0.16, -0.36], [0.19, -0.04]], [0.07, 0.045]);
    pen.blob(coat, [[0.06, -0.72], [0.22, -0.5], [0.2, -0.16], [0.06, 0], [-0.24, 0], [-0.32, -0.16], [-0.18, -0.46]]);
    pen.blob(tip, [[0.12, -0.6], [0.23, -0.44], [0.16, -0.24], [0.06, -0.4]], 0);
    pen.limb(coat, [[0.1, -0.34], [0.12, -0.04]], [0.07, 0.045]);
    pen.disc(dark, 0.14, -0.025, 0.07, 0.035);
    pen.at(0.12, -0.8, 0.95, (p) => foxHead(p, fur, pose === 'cold' ? 'sad' : 'happy'), pose === 'cold' ? 0.12 : -0.14);
    wool(0.08, -0.6);
    return;
  }
  const stretch = pose === 'trot' ? 0.6 : 1;
  const lift = pose === 'leap' ? -0.2 : 0;
  const leg = (color: string, x: number, dx: number) => {
    pen.limb(color, [[x, -0.36 + lift], [x + dx * 0.4, -0.2 + lift * 0.7], [x + dx, -0.045 + lift * (dx > 0 ? 0.9 : 0.6)]], [0.075, 0.05, 0.035]);
    if (color === coat) pen.disc(coat, x + (x < 0 ? 0.02 : -0.02), -0.38 + lift, 0.082);
    pen.disc(dark, x + dx + 0.02, -0.035 + lift * (dx > 0 ? 0.9 : 0.6), 0.055, 0.035);
  };
  leg(far, 0.22, -0.12 * stretch);
  leg(far, -0.26, 0.16 * stretch);
  tail([[-0.36, -0.42 + lift], [-0.66, -0.56 + lift], [-0.98, -0.4 + lift], [-0.7, -0.28 + lift], [-0.42, -0.34 + lift]]);
  pen.blob(coat, [[-0.4, -0.44 + lift], [-0.2, -0.54 + lift], [0.16, -0.52 + lift], [0.36, -0.5 + lift], [0.34, -0.3 + lift], [0.06, -0.28 + lift], [-0.32, -0.27 + lift]]);
  leg(coat, -0.32, -0.2 * stretch);
  leg(coat, 0.26, 0.24 * stretch);
  pen.at(0.5, -0.64 + lift, 0.95, (p) => foxHead(p, fur, pose === 'leap' ? 'happy' : 'open'), 0.05);
  wool(0.36, -0.46 + lift);
}

function hen(pen: Pen, coat: string, red: string, beak: string) {
  const { look } = pen;
  for (const x of [-0.06, 0.1]) pen.line(beak, 0.045, [x, -0.2], [x, -0.01], [x + 0.09, -0.01]);
  pen.blob(coat, [[-0.46, -0.72], [-0.3, -0.46], [0, -0.5], [0.16, -0.8], [0.36, -0.78], [0.38, -0.4], [0.16, -0.16], [-0.14, -0.14], [-0.38, -0.32]]);
  pen.blob(deep(look, coat, 0.22), [[-0.2, -0.42], [0.08, -0.42], [0.06, -0.26], [-0.12, -0.24]]);
  for (const [x, y] of [[0.16, -0.86], [0.26, -0.9], [0.35, -0.85]]) pen.ball(red, x, y, 0.06, 0.06, 0, 0.018);
  pen.poly(beak, [[0.37, -0.74], [0.54, -0.68], [0.37, -0.62]], 0.018);
  pen.disc(look.ink, 0.28, -0.71, 0.035);
}

// scheme-mode: semantic — bg sets a dark or a pale plain ground, seven hues in their order make the light
export const prismLightFoxes: PatternGenerator = {
  name: 'prism-light-foxes',
  displayName: 'Prism Light Foxes',
  description:
    'The light goes in white and the foxes come out in colours: one is only violet and feels cold, a grey one queues for a second try, and a hen has slipped in and is orange now.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const prismSize = getParam(options, paramDefs, 'prismSize');
    const beamWidth = getParam(options, paramDefs, 'beamWidth');
    const foxes = getParam(options, paramDefs, 'foxes');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.118, 28);
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const lightAt = forkPlaces(rand);
    const foxAt = forkPlaces(rand);
    const starAt = forkPlaces(rand);
    const { look, pen, halfX, halfY } = openScene(ctx, options, bg, fgColors, unit, 0.026);
    const { ink, pale, single, night } = look;

    const by = (k: number) => lerpColor(ink, pale, k);
    const ground = single ? by(night ? 0.05 : 0.8) : lerpColor(near(look, 235, night ? 0.13 : 0.24), bg, night ? 0.4 : 0.06);
    const white = pale;
    // Red, orange, yellow, green, blue, violet, as far as the palette has them
    const spectrum = single ? [0.3, 0.44, 0.86, 0.6, 0.38, 0.22].map((k) => by(night ? 1 - k * 0.7 : k)) : [near(look, 2, 0.5), lerpColor(near(look, 24, 0.6), near(look, 46, 0.66), 0.35), near(look, 48, 0.78), near(look, 145, 0.54), near(look, 212, 0.5), lerpColor(near(look, 290, 0.44), near(look, 250, 0.4), 0.3)];
    const greys = [by(0.56), by(0.66), by(0.48)];
    const glass = single ? by(night ? 0.4 : 0.94) : lerpColor(near(look, 200, 0.8), pale, 0.4);

    const count = spectrum.length;
    const wide = 0.46 * beamWidth;
    const pitch = 3.75;
    /** One round: a prism, the colours, a prism the other way, white light */
    const [open, plain] = [7, 4.3];
    const period = open + plain;
    const offY = slideY * pitch;
    pen.flat(ground, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    for (let j = Math.floor(-halfY / 0.9) - 1; j * 0.9 < halfY + 0.9; j++) for (let i = Math.floor(-halfX / 0.9) - 1; i * 0.9 < halfX + 0.9; i++) {
      const [a, b, c] = rolls(starAt(j, i), 3);
      // Small triangles of dust in the dark
      if (c < 0.6) pen.at((i + a) * 0.9, (j + b) * 0.9, 0.05 + c * 0.06, (p) => p.facet(lerpColor(ground, pale, 0.2), [0, -1], [0.9, 0.6], [-0.9, 0.6]), a * 6);
    }

    for (let row = Math.floor((-halfY - offY) / pitch) - 1; row * pitch + offY - 2.4 < halfY; row++) {
      const y0 = row * pitch + offY;
      if (y0 + 2.4 < -halfY) continue;
      const shift = slideX * period + wrap(row, 2) * (period * 0.5);
      for (let k = Math.floor((-halfX - shift) / period) - 1; k * period + shift < halfX + 1.6; k++) {
        const x0 = k * period + shift;
        if (x0 + period + 1.6 < -halfX) continue;
        const own = lightAt(row, k);
        const [r1, r2] = rolls(own, 2);
        const n = wrap(k + row * 2 + Math.floor(first * 6), 6);
        // How far the colours have opened: from a point to a fan and back
        const fan = (t: number) => Math.sin(Math.min(1, Math.max(0, t)) * Math.PI) ** 0.75;
        const line = (t: number, lane: number): Dot => [x0 + t * open, y0 + (lane - count / 2) * wide * (0.2 + 0.8 * fan(t))];
        const steps = 26;
        for (let lane = 0; lane < count; lane++) pen.form(spectrum[lane], (c) => {
          for (let i = 0; i <= steps; i++) c.lineTo(...line(i / steps, lane));
          for (let i = steps; i >= 0; i--) c.lineTo(...line(i / steps, lane + 1.02));
          c.closePath();
        }, 0);
        // The white light between two rounds
        const beam = wide * count * 0.2;
        pen.flat(lerpColor(ground, white, 0.3), x0 + open - 0.1, y0 - beam * 0.85, plain + 0.2, beam * 1.7);
        pen.flat(white, x0 + open - 0.1, y0 - beam / 2, plain + 0.2, beam);

        // Foxes run on the band of their own colour
        const spots = [0.29, 0.5, 0.71] as const;
        for (let lane = 0; lane < count; lane++) for (const [s, at] of spots.entries()) {
          const roll = foxAt(row, k * 3 + s, lane);
          const [a, b, c] = rolls(roll, 3);
          // A slanting chain, so that nobody stands on the head of another
          if (wrap(lane * 2 + s + n, 3) !== 0) continue;
          const t = at + (a - 0.5) * 0.05 + (lane % 2 ? 0.035 : -0.035);
          const [x, y] = line(t, lane + 0.94);
          const [x2, y2] = line(t + 0.05, lane + 0.94);
          const turn = Math.atan2(y2 - y, x2 - x) * 0.7;
          const color = spectrum[lane];
          const fur: Fur = { coat: lane === 2 ? deep(look, color, 0.12) : light(look, color, 0.06), tip: pale, dark: deep(look, color, 0.66) };
          if (lane === 1 && s === 1) {
            pen.at(x, y, 0.92, (p) => hen(p, light(look, color, 0.05), single ? by(0.2) : spectrum[0], single ? pale : spectrum[2]), turn);
            continue;
          }
          if (b > foxes) continue;
          const cold = lane === count - 1;
          const pose: FoxPose = cold ? 'cold' : (['run', 'trot', 'run', 'leap', 'sit', 'sleep'] as const)[Math.floor(c * 6)];
          pen.at(x, y, 0.84, (p) => {
            drawFox(p, fur, pose, cold ? pale : undefined);
            // Shivers
            if (cold) for (const d of [-1, 1]) for (const q of [0, 1]) p.curve(pale, 0.035, [[d * (0.42 + q * 0.13) + 0.1, -0.86], [d * (0.48 + q * 0.13) + 0.1, -0.76], [d * (0.42 + q * 0.13) + 0.1, -0.66], [d * (0.48 + q * 0.13) + 0.1, -0.56]]);
          }, turn, false, 0.03);
        }

        // Grey ones queue on the white light for a second try
        for (let i = 0; i < 2; i++) {
          const roll = foxAt(row, k, 20 + i);
          const [a, b] = rolls(roll, 2);
          if (a > foxes && i > 0) continue;
          const coat = distinct(ground, [greys[wrap(i + n, 3)], by(0.7), by(0.2)], 60);
          pen.at(x0 + open + 1.72 + i * 0.98, y0 - beam / 2 + 0.03, 0.84, (p) => drawFox(p, { coat, tip: pale, dark: by(0.16) }, i === 1 ? 'trot' : b < 0.5 ? 'sit' : 'trot'), 0, false, 0.03);
        }

        // Prisms of glass over both ends of the colours
        for (const [px, up] of [[x0, true], [x0 + open, false]] as const) {
          const s = 1.34 * prismSize;
          const f = up ? 1 : -1;
          const corners: readonly Dot[] = [[0, -s * 1.08 * f], [s * 0.98, s * 0.72 * f], [-s * 0.98, s * 0.72 * f]];
          pen.at(px, y0 + (up ? 0.12 : -0.12), 1, (p) => {
            p.facet(withAlpha(glass, night ? 0.3 : 0.4), ...corners);
            // The far side of the glass
            p.facet(withAlpha(pale, 0.3), [0, -s * 1.08 * f], [-s * 0.98, s * 0.72 * f], [-s * 0.6, s * 0.72 * f], [s * 0.12, -s * 0.86 * f]);
            p.stroke(single ? pale : lerpColor(pale, near(look, 205, 0.7), 0.25), 0.1, (c) => {
              for (const dot of corners) c.lineTo(...dot);
              c.closePath();
            });
            p.stroke(deep(look, glass, 0.6), 0.03, (c) => {
              for (const [cx, cy] of corners) c.lineTo(cx * 1.05, cy * 1.05);
              c.closePath();
            });
            // One keeps watch on the point, or looks for the switch
            if (up && r1 < foxes) p.at(-0.06, -s * 1.12, 0.62, (q) => drawFox(q, { coat: distinct(ground, [greys[1], by(0.7)], 60), tip: pale, dark: by(0.16) }, r2 < 0.5 ? 'sit' : 'sleep'), 0, r2 < 0.25, 0.036);
          });
        }
      }
    }
    ctx.restore();
  },
};
