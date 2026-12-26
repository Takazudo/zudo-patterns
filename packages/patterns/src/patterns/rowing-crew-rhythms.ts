import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, pictureTest, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'boatLength', label: 'Boat Length', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stroke', label: 'Stroke Length', min: 0.35, max: 1.2, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'river', label: 'River Width', min: 2, max: 5, step: 1, defaultValue: 3 },
  granularityParam({ min: 0.7 }),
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
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  // Pastels and dark mixtures get a stronger end for outlines and faces
  if (contrastRatio(pale, ink) < 4.5) {
    if (lightness(bg) < contrastRatio(bg, '#ffffff')) pale = lerpColor(pale, '#ffffff', 0.55);
    else ink = lerpColor(ink, '#000000', 0.62);
  }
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

/** The palette's colour closest to a hue, at a lightness from 0 to 100. It stays strong, where a mix with cream or black gets dull. */
function vivid(look: Look, hue: number, lightness: number, most = 55): string {
  if (look.single) return lerpColor(look.ink, look.pale, lightness / 100);
  const { h, s } = rgbToHsl(...hexToRgb(nearestHue(look.brights, hue)));
  return rgbToHex(...hslToRgb(h, Math.min(s, most), lightness));
}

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

// Everything is seen from above. Boats go to the right, and rowers look back to the left.

const LANE = 2.86;
const BANK = 3.1;
const ROWERS = 8;
/** From the seat to the pin that holds the oar, and from there to the blade and to the hands */
const RIGGER = 0.5;
const OUTSIDE = 0.92;
const INSIDE = 0.42;

interface Scene {
  look: Look;
  colors: readonly string[];
  water: string;
  foam: string;
  dark: string;
  grass: string;
  leaf: string;
  path: string;
  wood: string;
  /** Length of a stroke */
  sweep: number;
  /** From one seat to the next */
  pitch: number;
}

/** Where a crew is in its stroke: 0 the blades go in at the front, 0.5 they come out at the back, 1 they are back */
function strokeAt(phase: number, sweep: number) {
  const drive = phase < 0.5 ? phase * 2 : 2 - phase * 2;
  const eased = drive * drive * (3 - 2 * drive);
  return { angle: mix(0.92, -0.62, eased) * sweep, reach: 1 - eased, wet: phase < 0.5 };
}

type Shirt = 'plain' | 'hoops' | 'sash' | 'halves' | 'dots';
interface Rower {
  skin: string;
  hair: string;
  shirt: string;
  trim: string;
  kind: Shirt;
  cap?: string;
  style: number;
  beast?: 'cat' | 'frog' | 'bear' | 'penguin';
}

/** A head from above, with a radius of one. The nose is on the left. */
function topHead(pen: Pen, { skin, hair, cap, style, beast, trim }: Rower) {
  const { look } = pen;
  if (beast === 'cat') for (const s of [-1, 1]) pen.poly(hair, [[-0.1, s * 0.5], [0.05, s * 1.35], [0.6, s * 0.7]]);
  if (beast === 'bear') for (const s of [-1, 1]) pen.ball(hair, 0.2, s * 0.85, 0.4);
  if (beast === 'frog') for (const s of [-1, 1]) pen.ball(hair, -0.45, s * 0.62, 0.42);
  if (beast) {
    pen.ball(hair, 0, 0, 1.02, 0.96);
    if (beast === 'penguin') {
      pen.poly(near(look, 36, 0.62), [[-0.8, -0.3], [-1.6, 0], [-0.8, 0.3]]);
      return;
    }
    if (beast !== 'frog') pen.disc(skin, -0.72, 0, 0.36, 0.44);
    pen.disc(look.ink, -0.98, 0, 0.16, 0.2);
    if (beast === 'cat') for (const y of [-0.3, 0, 0.3]) pen.line(deep(look, hair, 0.45), 0.13, [0.1, y], [0.6, y * 1.1]);
    return;
  }
  pen.ball(skin, -0.62, 0, 0.42, 0.34);
  if (style === 1) pen.blob(hair, [[0.4, -0.9], [1.3, -0.6], [1.7, 0], [1.3, 0.6], [0.4, 0.9]]);
  if (style === 3) pen.limb(hair, [[0.6, 0], [1.4, 0.1], [2.1, 0.35]], [0.28, 0.34, 0.1]);
  if (style === 5) for (const s of [-1, 1]) pen.limb(hair, [[0.3, s * 0.8], [1.1, s * 1.0], [1.7, s * 0.9]], [0.26, 0.24, 0.1]);
  pen.ball(hair, 0.06, 0, 0.94, 0.92);
  if (style === 2) pen.ball(hair, 0.62, 0, 0.44);
  if (style === 4) for (let i = 0; i < 9; i++) pen.ball(hair, ...polar(0.72, i * 0.7, 0.06), 0.34, undefined, 0, 0.05);
  if (style === 6) pen.disc(skin, 0.1, 0, 0.6, 0.56);
  if (cap) {
    pen.form(deep(look, cap, 0.2), (c) => c.ellipse(-0.72, 0, 0.62, 0.66, 0, Math.PI * 0.5, Math.PI * 1.5));
    pen.ball(cap, 0, 0, 0.9, 0.9);
    pen.line(trim, 0.16, [-0.8, 0], [0.8, 0]);
    pen.disc(trim, 0, 0, 0.18);
  }
}

/** Shoulders and shirt from above, about a pen at the neck */
function topBody(pen: Pen, { shirt, trim, kind, beast }: Rower) {
  const torso = (c: Ctx) => traceSmooth(c, [[-0.1, -0.22], [0.02, -0.26], [0.14, -0.2], [0.17, 0], [0.14, 0.2], [0.02, 0.26], [-0.1, 0.22], [-0.13, 0]]);
  pen.form(shirt, torso);
  if (pen.pixel > 34) pen.clip(torso, () => {
    if (kind === 'hoops') for (const y of [-0.2, -0.07, 0.07, 0.2]) pen.line(trim, 0.05, [-0.2, y], [0.2, y]);
    if (kind === 'sash') pen.line(trim, 0.09, [-0.16, -0.24], [0.18, 0.2]);
    if (kind === 'halves') pen.flat(trim, -0.2, 0, 0.45, 0.3);
    if (kind === 'dots') for (let i = 0; i < 8; i++) pen.disc(trim, -0.06 + (i % 2) * 0.13, -0.2 + i * 0.056, 0.026);
  });
  if (beast === 'penguin') pen.line(trim, 0.05, [-0.02, -0.2], [-0.02, 0.2]);
}

/** One of eight: legs to the stern, both hands on the oar on `side` */
function oarsman(pen: Pen, rower: Rower, reach: number, handle: Dot, side: number, shorts: string, asleep: boolean) {
  const slide = asleep ? 0.02 : mix(0.12, -0.13, reach);
  const arm = pen.pixel > 26;
  for (const s of [-1, 1]) {
    const foot: Dot = [-0.42, s * 0.075];
    const hip: Dot = [slide + 0.05, s * 0.085];
    const knee: Dot = [mix(-0.18, -0.16, reach), s * mix(0.085, 0.14, reach)];
    pen.limb(rower.beast ? rower.hair : rower.skin, [hip, knee, foot], [0.05, 0.045, 0.035]);
    pen.limb(shorts, [hip, between(hip, knee, 0.6)], [0.062, 0.056]);
  }
  const lean = asleep ? -0.1 : mix(0.06, -0.1, reach);
  if (arm) for (const s of [-1, 1]) {
    const shoulder: Dot = [slide + lean, s * 0.2];
    const hand: Dot = asleep ? [slide - 0.18, s * 0.12] : [handle[0], handle[1] + s * 0.05 + side * 0.03];
    const joint = elbow(shoulder, hand, 0.17, 0.17, s);
    pen.limb(rower.beast ? rower.hair : rower.skin, [shoulder, joint, hand], [0.04, 0.034, 0.03]);
    pen.limb(rower.shirt, [shoulder, between(shoulder, joint, 0.6)], [0.05, 0.045]);
  }
  pen.at(slide + lean, 0, 1, (p) => {
    topBody(p, rower);
    p.at(-0.04 - (asleep ? 0.06 : 0), asleep ? side * 0.05 : 0, 0.125, (head) => topHead(head, rower), asleep ? side * 0.5 : 0, false, 0.13);
  });
}

function drawOar(pen: Pen, { look, wood, foam }: Scene, pin: Dot, angle: number, side: number, blade: string, wet: boolean) {
  const dir: Dot = [Math.sin(angle), Math.cos(angle) * side];
  const at = (d: number): Dot => [pin[0] + dir[0] * d, pin[1] + dir[1] * d];
  pen.line(deep(look, wood, 0.65), 0.075, at(-INSIDE), at(OUTSIDE - 0.05));
  pen.line(lerpColor(wood, look.pale, 0.35), 0.04, at(-INSIDE), at(OUTSIDE - 0.05));
  pen.at(...at(OUTSIDE), 1, (p) => {
    if (wet) p.disc(foam, 0.02, 0, 0.32, 0.17);
    p.box(blade, -0.1, wet ? -0.06 : -0.035, 0.36, wet ? 0.12 : 0.07, 0.03);
    p.line(look.pale, 0.035, [0.06, wet ? -0.05 : -0.03], [0.06, wet ? 0.05 : 0.03]);
  }, Math.atan2(dir[1], dir[0]));
  return at(-INSIDE);
}

/** Rings that an oar leaves on the water */
function puddle(pen: Pen, foam: string, x: number, y: number, r: number, strength: number) {
  pen.arc(withAlpha(foam, strength), 0.045, x, y, r, 0, TAU);
  pen.arc(withAlpha(foam, strength * 0.8), 0.035, x, y, r * 0.56, 0, TAU);
}

type Story = 'race' | 'sleep' | 'cello' | 'muddle' | 'knit' | 'cats' | 'frogs' | 'penguins' | 'tea';
const STORIES: readonly Story[] = ['race', 'cello', 'cats', 'sleep', 'race', 'knit', 'penguins', 'muddle', 'race', 'tea', 'frogs'];

const note = (pen: Pen, color: string, x: number, y: number, s: number) => {
  pen.disc(color, x, y, 0.07 * s, 0.05 * s, -0.4);
  pen.line(color, 0.025 * s, [x + 0.06 * s, y], [x + 0.06 * s, y - 0.26 * s]);
  pen.curve(color, 0.035 * s, [[x + 0.06 * s, y - 0.26 * s], [x + 0.16 * s, y - 0.2 * s], [x + 0.15 * s, y - 0.12 * s]]);
};

function drawCello(pen: Pen, look: Look, bowed: string) {
  const wood = lerpColor(near(look, 22, 0.44), look.ink, 0.05);
  const belly = (c: Ctx) => traceSmooth(c, [[-0.62, 0], [-0.54, -0.2], [-0.34, -0.22], [-0.2, -0.13], [-0.04, -0.16], [0.08, -0.12], [0.12, 0], [0.08, 0.12], [-0.04, 0.16], [-0.2, 0.13], [-0.34, 0.22], [-0.54, 0.2]]);
  pen.form(wood, belly);
  pen.box(look.ink, -0.1, -0.035, 0.66, 0.07, 0.02);
  pen.ball(wood, 0.6, 0, 0.07);
  for (const s of [-1, 1]) pen.curve(look.ink, 0.022, [[-0.34, s * 0.1], [-0.26, s * 0.08], [-0.2, s * 0.1]]);
  pen.line(look.pale, 0.014, [-0.46, -0.012], [0.5, -0.012]);
  pen.line(look.pale, 0.014, [-0.46, 0.012], [0.5, 0.012]);
  pen.line(bowed, 0.04, [-0.16, -0.5], [-0.12, 0.42]);
}

function drawBoat(pen: Pen, scene: Scene, story: Story, phase: number, own: readonly number[], crew: (i: number) => Rower, serial: number) {
  const { look, colors, foam, pitch, sweep, wood } = scene;
  const { pale, ink } = look;
  const long = pitch * (ROWERS - 1) + 1.1;
  const [stern, bow] = [-long / 2 - 0.55, long / 2 + 0.75];
  const { angle, reach, wet } = strokeAt(phase, sweep);
  const still = story === 'sleep' || story === 'tea';
  const hull = colors[wrap(serial, colors.length)];
  const blade = distinct(hull, [colors[wrap(serial + 2, colors.length)], pale, ink], 90);
  const seat = (i: number) => long / 2 - 0.42 - i * pitch;
  const turnOf = (i: number) => {
    if (story === 'sleep') return -0.9 + own[4 + (i % 5)] * 1.1;
    if (story === 'tea') return -0.1;
    if (story === 'muddle') return mix(1.0, -0.8, (own[4 + (i % 5)] + i * 0.37) % 1);
    return angle;
  };
  // Shadow and wake
  pen.at(0.05, 0.16, 1, (p) => p.form(withAlpha(ink, 0.18), (c) => {
    c.moveTo(stern, 0);
    c.quadraticCurveTo(0, -0.34, bow, 0);
    c.quadraticCurveTo(0, 0.34, stern, 0);
  }, 0));
  if (!still) for (const s of [-1, 1]) {
    pen.curve(withAlpha(foam, 0.75), 0.05, [[bow - 0.1, s * 0.05], [bow - 1.4, s * 0.32], [bow - 3.4, s * 0.44]]);
    pen.curve(withAlpha(foam, 0.6), 0.045, [[stern - 0.1, s * 0.08], [stern - 0.9, s * 0.2], [stern - 2, s * 0.3]]);
  }
  // Rings of the strokes before this one
  const { angle: out } = strokeAt(0.5, sweep);
  const run = pitch * 1.0 + (phase + (phase < 0.5 ? 0.5 : -0.5)) * 2.1;
  if (!still) for (let i = 0; i < ROWERS; i++) {
    const side = i % 2 ? 1 : -1;
    const x = seat(i) + Math.sin(out) * OUTSIDE - run;
    puddle(pen, foam, x, side * (RIGGER + Math.cos(out) * OUTSIDE), 0.17 + (story === 'muddle' ? own[5] * 0.1 : 0.04), 0.85);
    if (i > 3) puddle(pen, foam, x - ROWERS * pitch * 0.5 - 0.3, side * (RIGGER + Math.cos(out) * OUTSIDE), 0.29, 0.5);
  }
  // Hull and riggers
  const shape = (c: Ctx) => {
    c.moveTo(stern, 0);
    c.bezierCurveTo(stern + 0.7, -0.2, -long * 0.3, -0.27, 0, -0.27);
    c.bezierCurveTo(long * 0.3, -0.27, bow - 0.9, -0.16, bow, 0);
    c.bezierCurveTo(bow - 0.9, 0.16, long * 0.3, 0.27, 0, 0.27);
    c.bezierCurveTo(-long * 0.3, 0.27, stern + 0.7, 0.2, stern, 0);
  };
  for (let i = 0; i < ROWERS; i++) {
    const side = i % 2 ? 1 : -1;
    const tone = deep(look, wood, 0.6);
    for (const dx of [-0.16, 0.16]) pen.line(tone, 0.03, [seat(i) + dx - 0.05, side * 0.2], [seat(i) - 0.05, side * RIGGER]);
  }
  pen.form(hull, shape, 0.045);
  pen.clip(shape, () => {
    pen.flat(lerpColor(wood, pale, 0.45), -long / 2, -0.17, long + 0.06, 0.34, 0.12);
    for (const x of [bow - 0.62, bow - 0.48, stern + 0.36]) pen.flat(pale, x, -0.3, 0.07, 0.6);
    for (let i = 0; i < ROWERS; i++) pen.flat(deep(look, wood, 0.25), seat(i) + 0.02, -0.17, 0.05, 0.34);
  });
  pen.ball(pale, bow - 0.02, 0, 0.055);
  if (story === 'knit') {
    // One scarf for all of them, and it is still growing
    const [a, b] = [hull, pale].map((color) => distinct(scene.water, [color, colors[wrap(serial + 1, colors.length)], pale], 60));
    const way: Dot[] = [[long * 0.4, 0.05], [0, -0.04], [-long * 0.4, 0.05], [stern + 0.1, 0], [stern - 0.7, 0.34], [stern - 1.5, -0.24], [stern - 2.3, 0.2]];
    pen.limb(a, way, [0.12, 0.12, 0.12, 0.12, 0.13, 0.14, 0.14]);
    const spots = sampleLimb(way, [0.1], 9);
    spots.forEach(([x, y], i) => {
      if (i % 3 || i === 0) return;
      const [px, py] = spots[i - 1];
      const [ux, uy] = [x - px, y - py];
      const l = Math.hypot(ux, uy) || 1;
      pen.line(b, 0.055, [x - (uy / l) * 0.12, y + (ux / l) * 0.12], [x + (uy / l) * 0.12, y - (ux / l) * 0.12]);
    });
    for (const s of [-1, 0, 1]) pen.line(a, 0.03, [stern - 2.38, 0.2 + s * 0.08], [stern - 2.56, 0.24 + s * 0.1]);
  }
  // The crew
  const shorts = distinct(hull, [lerpColor(ink, pale, 0.14), pale], 70);
  for (let i = 0; i < ROWERS; i++) {
    const side = i % 2 ? 1 : -1;
    const x = seat(i);
    const rower = crew(i);
    const pin: Dot = [x - 0.05, side * RIGGER];
    if (story === 'cello' && i === 3) {
      const { skin, shirt } = rower;
      pen.at(x + 0.1, 0, 1, (p) => {
        topBody(p, rower);
        p.at(-0.3, 0, 0.98, (q) => drawCello(q, look, pale), Math.PI * 0.06);
        for (const s of [-1, 1]) {
          p.limb(skin, [[0, s * 0.2], [-0.16, s * 0.34], [s < 0 ? -0.42 : -0.1, s * (s < 0 ? 0.4 : 0.06)]], [0.045, 0.036, 0.03]);
          p.limb(shirt, [[0, s * 0.2], [-0.1, s * 0.29]], [0.052, 0.046]);
        }
        p.at(-0.02, 0, 0.125, (head) => topHead(head, rower), 0, false, 0.13);
      });
      for (const [dx, dy, s] of [[-0.5, -0.86, 1.4], [0.0, -1.1, 1.1], [-0.2, 1.0, 1.3], [0.46, -0.72, 1]]) note(pen, distinct(scene.water, [ink, pale], 90), x + dx, dy, s);
      continue;
    }
    if (story === 'muddle' && i === 5) {
      // This one has gone overboard
      pen.at(x - 0.4, side * 1.36, 1, (p) => {
        puddle(p, foam, 0, 0, 0.42, 0.9);
        p.ball(near(look, 6, 0.46), 0, 0, 0.3);
        for (const a of [0.4, 2, 3.6, 5.2]) p.limb(pale, [polar(0.2, a), polar(0.3, a)], [0.05, 0.05], 0);
        p.ball(scene.water, 0, 0, 0.17);
        p.limb(rower.skin, [[0.06, -0.12], [0.26, -0.34], [0.4, -0.52]], [0.04, 0.036, 0.034]);
        p.at(0, 0, 0.14, (head) => topHead(head, rower), 0.8, false, 0.13);
      });
      continue;
    }
    const turn = turnOf(i);
    const inWater = still || (story === 'muddle' ? i % 3 > 0 : wet);
    if (inWater && !still) puddle(pen, foam, pin[0] + Math.sin(turn) * OUTSIDE, pin[1] + Math.cos(turn) * OUTSIDE * side, 0.24, 0.9);
    const handle = drawOar(pen, scene, pin, turn, side, blade, inWater);
    const pull = story === 'muddle' ? Math.max(0, Math.min(1, turn + 0.5)) : reach;
    pen.at(x, 0, 1, (p) => oarsman(p, rower, pull, [handle[0] - x, handle[1]], side, shorts, still));
    if (story === 'tea') pen.at(x - 0.3, side * 0.02, 1, (p) => {
      p.ball(pale, 0, 0, 0.1);
      p.disc(near(look, 26, 0.4), 0, 0, 0.06);
      p.arc(pale, 0.03, 0.02, side * 0.12, 0.04, 0, TAU);
    });
  }
  // The one who steers looks forward
  const cox = crew(8);
  pen.at(-long / 2 - 0.12, 0, 0.9, (p) => {
    p.limb(cox.beast ? cox.hair : cox.skin, [[-0.02, 0.18], [0.12, 0.26], [0.22, 0.12]], [0.04, 0.035, 0.03]);
    topBody(p, cox);
    p.at(0, 0, 0.13, (head) => topHead(head, { ...cox, cap: cox.beast ? undefined : pale, trim: hull }), 0, true, 0.13);
    if (still) return;
    p.poly(near(look, 46, 0.74), [[0.14, -0.05], [0.44, -0.15], [0.44, 0.15], [0.14, 0.05]]);
  });
  if (story === 'sleep') {
    // A blanket over the middle, a duck on an oar, breath in bubbles
    const cloth = lerpColor(colors[wrap(serial + 3, colors.length)], pale, 0.25);
    const quilt = (c: Ctx) => c.roundRect(-pitch * 1.35, -0.34, pitch * 2.3, 0.68, 0.12);
    pen.form(cloth, quilt);
    pen.clip(quilt, () => {
      for (let i = 0; i < 12; i++) for (let j = 0; j < 4; j++) if ((i + j) % 2) pen.flat(light(look, cloth, 0.45), -pitch * 1.35 + i * 0.17, -0.34 + j * 0.17, 0.17, 0.17);
    });
    for (const [k, dx] of [[2, 0.3], [5, 0.1]]) [0.07, 0.11, 0.16].forEach((r, i) => pen.ball(lerpColor(scene.water, pale, 0.75), seat(k) - 0.3 - dx - i * 0.24, (k % 2 ? 1 : -1) * -(0.42 + i * 0.25), r, undefined, 0, 0.022));
    pen.at(seat(4) + 0.1, -1.25, 0.8, (p) => duckling(p, scene, 0));
  }
}

function duckling(pen: Pen, { look, foam }: Scene, k: number) {
  const body = k % 2 ? near(look, 46, 0.8) : lerpColor(near(look, 30, 0.42), look.pale, 0.1);
  pen.arc(withAlpha(foam, 0.7), 0.035, 0, 0, 0.36, 2.2, 4.1);
  pen.blob(body, [[-0.3, 0], [-0.14, -0.14], [0.1, -0.14], [0.2, 0], [0.1, 0.14], [-0.14, 0.14]]);
  for (const s of [-1, 1]) pen.curve(deep(look, body, 0.4), 0.03, [[0.06, s * 0.08], [-0.08, s * 0.1], [-0.2, s * 0.04]]);
  pen.poly(near(look, 26, 0.6), [[0.28, -0.05], [0.44, 0], [0.28, 0.05]]);
  pen.ball(k % 2 ? body : near(look, 150, 0.4), 0.22, 0, 0.1);
}

function drawSwan(pen: Pen, { look, foam, water }: Scene, goggles: boolean) {
  const white = distinct(water, [look.pale, look.ink], 60);
  const shade = lerpColor(white, water, 0.35);
  for (const s of [-1, 1]) pen.curve(withAlpha(foam, 0.9), 0.05, [[0.5, s * 0.1], [-0.4, s * 0.52], [-1.5, s * 0.8]]);
  pen.blob(white, [[-0.86, 0], [-0.4, -0.34], [0.14, -0.36], [0.46, -0.12], [0.46, 0.12], [0.14, 0.36], [-0.4, 0.34]]);
  for (const s of [-1, 1]) {
    pen.blob(white, [[0.3, s * 0.12], [0.1, s * 0.4], [-0.4, s * 0.42], [-0.84, s * 0.14], [-0.4, s * 0.06]]);
    for (const k of [0, 1, 2]) pen.curve(shade, 0.035, [[0.1 - k * 0.2, s * 0.32], [-0.2 - k * 0.18, s * 0.3], [-0.42 - k * 0.14, s * 0.18]]);
  }
  pen.limb(white, [[0.4, 0], [0.7, 0.06], [0.95, -0.02], [1.14, 0]], [0.13, 0.09, 0.08, 0.1]);
  pen.poly(near(look, 22, 0.56), [[1.2, -0.07], [1.46, 0], [1.2, 0.07]]);
  if (goggles) pen.limb(near(look, 4, 0.45), [[1.14, -0.11], [1.1, 0], [1.14, 0.11]], [0.03, 0.03, 0.03]);
}

/** Somebody on foot, from above, on the way to the right */
function walker(pen: Pen, rower: Rower, prop: number, accent: string) {
  const { look } = pen;
  pen.disc(withAlpha(look.ink, 0.2), 0.06, 0.1, 0.3, 0.26);
  pen.limb(look.ink, [[0, 0.09], [0.26, 0.09]], [0.05, 0.05]);
  pen.limb(look.ink, [[0, -0.09], [-0.24, -0.09]], [0.05, 0.05]);
  pen.at(0, 0, 1, (p) => {
    for (const s of [-1, 1]) p.limb(rower.skin, [[0, s * 0.22], [s * 0.12, s * 0.3], [s * 0.22, s * 0.24]], [0.045, 0.04, 0.034]);
    topBody(p, rower);
    p.at(0, 0, 0.14, (head) => topHead(head, rower), 0, false, 0.12);
  }, 0, true);
  if (prop < 0.25) {
    // Umbrella
    pen.ball(accent, 0.02, 0, 0.46);
    for (let i = 0; i < 8; i++) if (i % 2) pen.facet(light(look, accent, 0.55), [0.02, 0], polar(0.46, (i / 8) * TAU, 0.02), polar(0.46, ((i + 1) / 8) * TAU, 0.02));
    pen.disc(look.ink, 0.02, 0, 0.04);
  }
}

/** The coach shouts from a bicycle */
function coach(pen: Pen, scene: Scene, rower: Rower) {
  const { look, colors } = scene;
  const frame = colors[0];
  pen.disc(withAlpha(look.ink, 0.2), 0.04, 0.14, 0.76, 0.2);
  for (const x of [-0.52, 0.52]) pen.limb(look.ink, [[x - 0.26, 0], [x + 0.26, 0]], [0.035, 0.035]);
  pen.line(deep(look, frame, 0.7), 0.1, [-0.5, 0], [0.5, 0]);
  pen.line(frame, 0.06, [-0.5, 0], [0.5, 0]);
  pen.limb(look.ink, [[0.34, -0.3], [0.46, 0], [0.34, 0.3]], [0.026, 0.026, 0.026]);
  for (const s of [-1, 1]) pen.limb(look.night ? look.pale : lerpColor(look.ink, look.pale, 0.2), [[-0.14, s * 0.08], [0.12, s * 0.17], [s * 0.1 - 0.02, s * 0.14]], [0.07, 0.06, 0.04]);
  pen.limb(rower.skin, [[0, 0.2], [0.22, 0.3], [0.36, 0.28]], [0.045, 0.04, 0.034]);
  pen.limb(rower.skin, [[0, -0.2], [0.16, -0.4], [0.24, -0.5]], [0.045, 0.04, 0.034]);
  pen.at(0, 0, 1, (p) => {
    topBody(p, rower);
    p.at(-0.03, 0, 0.14, (head) => topHead(head, { ...rower, cap: colors[wrap(2, colors.length)] }), 0.7, false, 0.12);
  }, 0, true);
  pen.poly(near(look, 46, 0.76), [[0.2, -0.42], [0.44, -0.98], [0.06, -1.0], [0.12, -0.44]]);
  for (const k of [0, 1, 2]) pen.arc(distinct(scene.grass, [look.ink, look.pale], 80), 0.045, 0.2, -0.74, 0.52 + k * 0.2, -Math.PI * 0.62, -Math.PI * 0.36);
}

/** A crown from above: three rounds of leaves */
function crown(pen: Pen, look: Look, color: string, r: number, turn: number, blossom?: string) {
  const ring = (radius: number, n: number, tone: string, a0: number) => pen.form(tone, (c) => {
    for (let i = 0; i < n; i++) {
      const [a, b] = [a0 + (i / n) * TAU, a0 + ((i + 1) / n) * TAU];
      if (i === 0) c.moveTo(...polar(radius * 0.84, a));
      const [p, q] = [polar(radius * 1.16, mix(a, b, 0.2)), polar(radius * 1.16, mix(a, b, 0.8))];
      c.bezierCurveTo(...p, ...q, ...polar(radius * 0.84, b));
    }
    c.closePath();
  });
  ring(r, 11, deep(look, color, 0.2), turn);
  ring(r * 0.72, 9, color, turn + 0.4);
  ring(r * 0.4, 6, light(look, color, 0.22), turn + 0.9);
  if (blossom) for (let i = 0; i < 13; i++) pen.disc(blossom, ...polar(r * (0.25 + ((i * 7) % 10) * 0.068), i * 2.4), r * 0.07);
}

function picnic(pen: Pen, scene: Scene, crew: (i: number) => Rower, k: number) {
  const { look, colors } = scene;
  const cloth = colors[wrap(k, colors.length)];
  pen.at(0, 0, 1, (p) => {
    p.box(look.pale, -0.62, -0.46, 1.24, 0.92, 0.03);
    for (let i = 0; i < 6; i++) p.flat(withAlpha(cloth, 0.6), -0.62 + i * 0.21, -0.46, 0.105, 0.92);
    for (let i = 0; i < 4; i++) p.flat(withAlpha(cloth, 0.6), -0.62, -0.42 + i * 0.23, 1.24, 0.115);
    p.box(scene.wood, -0.18, -0.16, 0.34, 0.28, 0.05);
    p.line(deep(look, scene.wood, 0.4), 0.04, [-0.01, -0.16], [-0.01, 0.12]);
    p.ball(near(look, 4, 0.46), 0.34, 0.14, 0.08);
    p.ball(look.pale, 0.32, -0.2, 0.11);
    for (const [x, turn, i] of [[-0.66, 0.2, 9], [0.7, Math.PI + 0.3, 10]] as const) p.at(x, 0.1, 1.05, (q) => {
      const who = crew(i);
      for (const s of [-1, 1]) q.limb(look.night ? look.pale : lerpColor(look.ink, look.pale, 0.2), [[0.04, s * 0.1], [0.3, s * 0.14], [0.54, s * 0.1]], [0.07, 0.06, 0.045]);
      for (const s of [-1, 1]) q.limb(who.skin, [[0, s * 0.22], [0.12, s * 0.34], [0.24, s * 0.2]], [0.045, 0.04, 0.034]);
      q.at(0, 0, 1, (r) => {
        topBody(r, who);
        r.at(0, 0, 0.14, (head) => topHead(head, who), 0, false, 0.12);
      }, 0, true);
    }, turn);
  }, 0.12);
}

// scheme-mode: semantic — bg tints water and grass, foregrounds for boats, shirts and trees
export const rowingCrewRhythms: PatternGenerator = {
  name: 'rowing-crew-rhythms',
  displayName: 'Rowing Crew Rhythms',
  description:
    'Long rowing boats from above, with eight rowers who pull in time: oars like combs, rings on the water, a crew that sleeps, a cello on board, cats and penguins at the oars, swans that overtake and a coach on a bicycle.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const boatLength = getParam(options, paramDefs, 'boatLength');
    const sweep = getParam(options, paramDefs, 'stroke');
    const lanes = getParam(options, paramDefs, 'river');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.1, 20);
    const [slideX, slideY, tilt, firstStory, firstTone, way] = rolls(forkRand(rand), 6);
    const boatAt = forkPlaces(rand);
    const crewAt = forkPlaces(rand);
    const bankAt = forkPlaces(rand);
    const colors = single ? [look.brights[0], look.brights[1], look.brights[2]] : look.brights;

    const angle = (tilt < 0.5 ? -1 : 1) * (0.17 + (tilt * 2 % 1) * 0.16);
    const view = pictureTest(options, { unit, angle });
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(angle);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const reachOf = (w: number, h: number) => Math.abs(Math.cos(angle)) * w + Math.abs(Math.sin(angle)) * h;
    const [halfX, halfY] = [reachOf(width, height) / 2 / unit, reachOf(height, width) / 2 / unit];

    const water = single ? lerpColor(bg, colors[0], 0.24) : lerpColor(bg, vivid(look, 205, night ? 26 : 62, 46), 0.82);
    const green = vivid(look, 125, night ? 24 : 60, 34);
    const scene: Scene = {
      look,
      colors,
      water,
      foam: lerpColor(water, pale, night ? 0.6 : 0.78),
      dark: lerpColor(water, ink, 0.16),
      grass: single ? lerpColor(bg, colors[0], 0.5) : lerpColor(bg, green, 0.8),
      leaf: single ? toned(look, colors[0], night ? 0.5 : 0.36) : near(look, 130, night ? 0.44 : 0.4),
      path: lerpColor(lerpColor(bg, near(look, 40, 0.8), night ? 0.35 : 0.4), night ? ink : pale, 0.3),
      wood: lerpColor(near(look, 30, 0.6), pale, 0.1),
      sweep,
      pitch: 0.62 * boatLength,
    };
    const { foam, dark, grass, leaf, path, wood, pitch } = scene;
    pen.flat(water, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);

    const period = lanes * LANE + BANK;
    const offY = (slideY - 0.5) * LANE - (lanes * LANE) / 2;
    const offX = slideX * 7;
    const long = pitch * (ROWERS - 1) + 2.4;
    const every = long + 1.7;
    const rowerOf = (story: Story, serial: number, own: Rand, i: number): Rower => {
      const [skin, hair, style, capRoll] = rolls(own, 4);
      const shirt = colors[wrap(serial * 2 + 1, colors.length)];
      const kinds: readonly Shirt[] = ['hoops', 'sash', 'plain', 'halves', 'dots'];
      const base: Rower = {
        skin: pick(look.skins, skin),
        hair: pick(look.hairs, hair),
        shirt,
        trim: distinct(shirt, [pale, ink], 90),
        kind: kinds[wrap(serial, 5)],
        style: Math.floor(style * 7),
        cap: capRoll < 0.25 ? distinct(shirt, [colors[wrap(serial + 3, colors.length)], pale], 60) : undefined,
      };
      if (i > 8) return { ...base, shirt: colors[wrap(serial + i, colors.length)], kind: kinds[wrap(i, 5)] };
      if (story === 'cats') return { ...base, beast: 'cat', cap: undefined, hair: [near(look, 28, 0.6), lerpColor(ink, pale, 0.55), pale, lerpColor(ink, pale, 0.18)][wrap(i, 4)], skin: pale };
      if (story === 'frogs') return { ...base, beast: 'frog', cap: undefined, hair: near(look, 115, 0.56), skin: near(look, 115, 0.7) };
      if (story === 'penguins') return { ...base, beast: 'penguin', cap: undefined, hair: lerpColor(ink, pale, 0.12), shirt: lerpColor(ink, pale, 0.2), trim: pale, kind: 'plain' };
      if (story === 'knit') return { ...base, hair: lerpColor(pale, ink, 0.18), style: 2, cap: undefined };
      if (story === 'sleep') return { ...base, cap: undefined, style: i % 2 ? 0 : 1 };
      return base;
    };

    const [firstRiver, lastRiver] = [Math.floor((-halfY - offY - BANK) / period), Math.ceil((halfY - offY + BANK) / period)];
    const wayOf = (river: number) => ((wrap(river, 2) === 0) === (way < 0.5) ? 1 : -1);
    for (let river = firstRiver; river <= lastRiver; river++) {
      const top = offY + river * period;
      const bottom = top + lanes * LANE;
      if (bottom + BANK < -halfY || top - BANK > halfY) continue;
      const goes = wayOf(river);
      // Current
      for (let j = 0; j < lanes * 3; j++) for (let i = Math.floor((-halfX - offX) / 3.2) - 1; i * 3.2 + offX < halfX; i++) {
        const [dx, dy, len, tone] = rolls(bankAt(river, i, j, 1), 4);
        const [x, y] = [offX + (i + dx) * 3.2, top + (j + dy) * (LANE / 3)];
        if (!view(x + 0.8, y, 1.4)) continue;
        pen.curve(tone < 0.55 ? lerpColor(water, foam, 0.42) : dark, 0.055, [[x, y], [x + 0.35, y - 0.06], [x + 0.7, y + 0.03], [x + 0.8 + len, y - 0.02]]);
      }
      // A line of buoys between the lanes
      for (let j = 1; j < lanes; j++) for (let i = Math.floor((-halfX - offX) / 1.3) - 1; i * 1.3 + offX < halfX + 1; i++) {
        const [x, y] = [offX + i * 1.3, top + j * LANE];
        if (view(x, y, 0.2)) pen.ball(near(look, wrap(j, 2) ? 46 : 8, 0.6), x, y, 0.07, undefined, 0, 0.02);
      }
      // Boats, swans and ducks
      for (let j = 0; j < lanes; j++) {
        const y = top + (j + 0.5) * LANE;
        const lag = offX + rolls(boatAt(river, j), 1)[0] * every;
        for (let i = Math.floor((-halfX - lag) / every) - 1; i * every + lag < halfX + every; i++) {
          const x = lag + i * every;
          if (!view(x, y, long * 0.5 + 3)) continue;
          const own = rolls(boatAt(river, j, i), 12);
          const serial = i * 4 + j * 3 + river * 5;
          const story = STORIES[wrap(serial + Math.floor(firstStory * STORIES.length), STORIES.length)];
          const tone = serial + Math.floor(firstTone * colors.length);
          pen.at(x, y, 1, (p) => {
            const crew = (k: number) => rowerOf(story, tone, crewAt(river, j, i, k), k);
            if (own[0] < 0.94) drawBoat(p, scene, story, own[1], own, crew, tone);
            else for (const [dx, dy, g] of [[2.2, -0.4, 1], [0.4, 0.5, 1], [-1.6, -0.3, 0]]) p.at(dx, dy, 1.05, (q) => drawSwan(q, scene, g === 1), 0.06);
          }, goes < 0 ? Math.PI : 0);
          const gapX = x + every / 2 + 0.25 * goes;
          pen.at(gapX, y + (own[2] - 0.5) * 1.1, 0.8, (p) => {
            if (own[3] < 0.55) drawSwan(p, scene, own[3] < 0.3);
            else if (own[3] < 0.85) for (const k of [0, 1, 2, 3]) p.at(0.7 - k * 0.55, Math.sin(k * 1.7) * 0.14, k ? 0.8 : 1.3, (q) => duckling(q, scene, k ? 1 : 0));
          }, goes < 0 ? Math.PI + 0.1 : -0.1);
        }
      }
    }
    for (let river = firstRiver; river <= lastRiver; river++) {
      const top = offY + river * period;
      const bottom = top + lanes * LANE;
      if (bottom + BANK < -halfY || top - BANK > halfY) continue;
      const goes = wayOf(river);
      // Bridges
      const spanEvery = 21;
      for (let i = Math.floor((-halfX - offX) / spanEvery) - 1; i * spanEvery < halfX - offX + 3; i++) {
        const own = bankAt(river, i, 0, 2);
        const [dx, kind] = rolls(own, 2);
        const x = offX + (i + dx * 0.6) * spanEvery;
        if (Math.abs(x) > halfX + 3) continue;
        const [y0, y1, w] = [top - 0.7, bottom + 0.7, 0.88];
        const deck = kind < 0.5 ? lerpColor(wood, pale, 0.2) : lerpColor(path, ink, 0.1);
        pen.flat(withAlpha(ink, 0.22), x - w + 0.3, y0, w * 2 + 0.34, y1 - y0);
        pen.box(deck, x - w, y0, w * 2, y1 - y0, 0, 0.04);
        for (let k = 0; y0 + k * 0.3 < y1; k++) {
          if (kind < 0.5) pen.line(lerpColor(deck, ink, 0.25), 0.026, [x - w, y0 + k * 0.3], [x + w, y0 + k * 0.3]);
          else pen.line(lerpColor(deck, ink, 0.16), 0.03, [x - w + (k % 2) * 0.44, y0 + k * 0.3], [x - w + (k % 2) * 0.44 + 0.88, y0 + k * 0.3]);
        }
        const rail = kind < 0.5 ? colors[wrap(i + river, colors.length)] : lerpColor(path, ink, 0.25);
        for (const s of [-1, 1]) {
          pen.box(rail, x + s * w - 0.09, y0, 0.18, y1 - y0, 0.04, 0.035);
          for (let k = 0; k <= lanes * 2; k++) pen.box(light(look, rail, 0.3), x + s * w - 0.15, mix(y0, y1, (k + 0.25) / (lanes * 2 + 0.5)) - 0.1, 0.3, 0.2, 0.04, 0.03);
        }
        for (let k = 0; k < lanes + 1; k++) {
          const [off, prop, turn] = rolls(bankAt(river, i, k, 3), 3);
          pen.at(x + (off - 0.5) * 0.9, mix(y0 + 0.9, y1 - 0.9, (k + 0.5 + (off - 0.5) * 0.5) / (lanes + 1)), 1.16, (p) => walker(p, rowerOf('race', k + i, crewAt(river, i, k, 77), 10 + k), prop, colors[wrap(k + i * 2, colors.length)]), turn < 0.5 ? Math.PI / 2 : -Math.PI / 2);
        }
      }
      // The bank below this river
      const edge = (y: number, sign: number) => (c: Ctx) => {
        const first = Math.floor((-halfX - offX) / 1.4) - 1;
        const at = (i: number) => y + sign * (bankAt(river, i, sign, 4)() * 0.34);
        c.moveTo(offX + first * 1.4, y + BANK * 0.5 * -sign);
        c.lineTo(offX + first * 1.4, at(first));
        for (let i = first; i * 1.4 + offX < halfX + 1.4; i++) c.bezierCurveTo(offX + (i + 0.5) * 1.4, at(i), offX + (i + 0.5) * 1.4, at(i + 1), offX + (i + 1) * 1.4, at(i + 1));
        c.lineTo(halfX + 3, y + BANK * 0.5 * -sign);
        c.closePath();
      };
      const [north, south] = [bottom + 0.18, bottom + BANK - 0.18];
      for (const [y, sign] of [[north, -1], [south, 1]]) {
        pen.at(0, sign * 0.13, 1, (p) => p.form(withAlpha(foam, 0.7), edge(y, sign), 0));
        pen.form(grass, edge(y, sign), 0.045);
      }
      pen.flat(grass, -halfX - 1, north + 0.1, halfX * 2 + 2, south - north - 0.2);
      const road = bottom + BANK * 0.62;
      pen.flat(lerpColor(path, ink, 0.12), -halfX - 1, road - 0.44, halfX * 2 + 2, 0.88);
      pen.flat(path, -halfX - 1, road - 0.38, halfX * 2 + 2, 0.76);
      const step = 2.5;
      for (let i = Math.floor((-halfX - offX) / step) - 1; i * step + offX < halfX + 2; i++) {
        const own = bankAt(river, i, 0, 5);
        const [dx, what, size, turn, low, tone, shade] = rolls(own, 7);
        const x = offX + (i + dx * 0.5) * step;
        const y = low < 0.55 ? bottom + 0.52 : south - 0.24;
        if (!view(x, y, 2.6)) continue;
        // Reeds and flowers
        for (let k = 0; k < 5; k++) {
          const [a, b, c] = rolls(bankAt(river, i, k, 6), 3);
          const [fx, fy] = [x + (a - 0.5) * step, b < 0.5 ? bottom + 0.4 + b * 0.8 : south - 0.1 - (b - 0.5) * 0.7];
          if (c < 0.5) for (let q = 0; q < 5; q++) pen.disc(q ? pale : near(look, 46, 0.74), ...(q ? polar(0.06, q * 1.57, fx, fy) : ([fx, fy] as Dot)), 0.045);
          else for (const q of [-1, 0, 1]) pen.line(deep(look, leaf, 0.2), 0.035, [fx, fy], [fx + q * 0.09, fy - 0.16]);
        }
        const serial = i + river * 3;
        const passer = (k: number) => rowerOf('race', serial + k, crewAt(river, i, k, 88), 10 + k);
        if (wrap(serial, 4) === 1) pen.at(x, road, 1.2, (p) => coach(p, scene, passer(3)), low < 0.5 ? -0.06 : 0.06, goes < 0);
        else if (what < 0.3) pen.at(x, road + (dx - 0.5) * 0.3, 1.15, (p) => walker(p, passer(1), tone, colors[wrap(serial, colors.length)]), 0, turn < 0.5);
        if (what > 0.72 && wrap(serial, 4) !== 1) pen.at(x + 1.1, bottom + 0.72, 1, (p) => picnic(p, scene, passer, serial));
        else {
          const r = 0.78 + size * 0.5;
          pen.disc(withAlpha(ink, 0.2), x + 0.2, y + 0.34, r * 1.02);
          pen.at(x, y, 1, (p) => crown(p, look, shade < 0.4 ? lerpColor(leaf, near(look, 60, 0.6), single ? 0.3 : 0.35) : leaf, r, turn * TAU, tone < 0.3 ? lerpColor(colors[wrap(serial, colors.length)], pale, 0.35) : undefined));
        }
      }
    }
    ctx.restore();
  },
};
