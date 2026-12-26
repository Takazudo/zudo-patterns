import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'blockSize', label: 'Block Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'townsfolk', label: 'Townsfolk', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'traceRoutes', label: 'Trace Routes', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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

interface Tones {
  /** A colour near a hue at a brightness from ink (0) to pale (1) */
  tone: (hue: number, level: number) => string;
  /** Grey steps between ink and pale */
  by: (level: number) => string;
  line: string;
  white: string;
}

function tonesOf(look: Look): Tones {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  return {
    tone: (hue, level) => (single ? by(level) : near(look, hue, level)),
    by,
    line: single ? ink : lerpColor(ink, near(look, 230, 0.2), 0.25),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.5),
  };
}

type Trace = (ctx: Ctx) => void;

interface Town {
  board: string;
  copper: string;
  metal: string;
  metalDark: string;
  line: string;
  white: string;
  lit: string;
  chip: string;
  water: string;
  garden: string;
  bright: readonly string[];
}

/** An electron with a lamp on its head; feet at (0, 0), radius of the body one */
function electron(pen: Pen, town: Town, color: string, mood: 'smile' | 'wait' | 'happy', bag?: string) {
  const skin = distinct(color, [town.white, town.line], 60);
  for (const s of [-1, 1]) pen.line(town.line, 0.24, [s * 0.4, -0.7], [s * (mood === 'wait' ? 0.4 : 0.62), -0.1]);
  pen.line(town.line, 0.2, [0, -2.4], [0, -2.95]);
  pen.disc(withAlpha(town.lit, 0.35), 0, -3.3, 0.95);
  pen.ball(town.lit, 0, -3.25, 0.44, 0.46, 0, 0.16);
  if (bag) pen.box(bag, 0.85, -1.3, 0.9, 0.75, 0.12, 0.14);
  pen.ball(color, 0, -1.5, 1, 1, 0, 0.18);
  pen.disc(skin, 0, -1.42, 0.7, 0.6);
  const face = distinct(skin, [pen.look.ink, pen.look.pale], 95);
  for (const s of [-1, 1]) {
    if (mood === 'happy') pen.arc(face, 0.13, s * 0.3, -1.44, 0.15, Math.PI * 1.1, Math.PI * 1.9);
    else pen.disc(face, s * 0.3, -1.52, 0.1, 0.15);
  }
  if (mood === 'wait') pen.line(face, 0.12, [-0.16, -1.14], [0.16, -1.14]);
  else pen.arc(face, 0.13, 0, -1.34, 0.26, 0.2 * Math.PI, 0.8 * Math.PI);
}

function flag(pen: Pen, x: number, y: number, high: number, color: string, mark: string, pole: string) {
  pen.line(pole, 0.016, [x, y], [x, y - high]);
  pen.form(color, (c) => {
    c.moveTo(x, y - high);
    c.quadraticCurveTo(x + 0.06, y - high - 0.03, x + 0.1, y - high + 0.01);
    c.quadraticCurveTo(x + 0.14, y - high + 0.03, x + 0.17, y - high);
    c.lineTo(x + 0.13, y - high + 0.055);
    c.lineTo(x + 0.17, y - high + 0.11);
    c.quadraticCurveTo(x + 0.1, y - high + 0.13, x, y - high + 0.11);
    c.closePath();
  }, 0.008);
  pen.disc(mark, x + 0.06, y - high + 0.055, 0.024);
}

/** A chip with pins as columns, windows and a tower. The middle is at (0, 0). */
function townHall(pen: Pen, town: Town, w: number, h: number, cols: number, color: string, roof: string, tower: boolean, lights: Rand) {
  const { metal, metalDark, line, lit, white, chip } = town;
  const pins = Math.round(w / 0.125);
  for (let i = 0; i < pins; i++) {
    const x = -w / 2 + ((i + 0.5) / pins) * w;
    pen.box(metalDark, x - 0.028, -h / 2 - 0.07, 0.056, 0.1, 0.01, 0.008);
    pen.box(metal, x - 0.028, h / 2 - 0.03, 0.056, 0.13, 0.01, 0.008);
  }
  pen.box(lerpColor(chip, line, 0.35), -w / 2, -h / 2 + 0.03, w, h, 0.04);
  pen.box(chip, -w / 2, -h / 2, w, h, 0.04);
  pen.box(color, -w / 2 + 0.035, -h / 2 + 0.035, w - 0.07, h * 0.18, 0.02, 0.008);
  pen.disc(town.board, -w / 2 + 0.085, h / 2 - 0.07, 0.024);
  const top = -h / 2 + h * 0.18 + 0.085;
  const rows = h > 0.5 ? 2 : 1;
  const step = (w - 0.12) / cols;
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const on = lights() < 0.72;
    const x = -w / 2 + 0.06 + (i + 0.5) * step;
    if (tower && Math.abs(x) < 0.17) continue;
    const y = top + j * 0.18;
    pen.box(on ? lit : lerpColor(chip, white, 0.22), x - 0.04, y, 0.08, 0.11, [0.04, 0.04, 0, 0], 0.007);
    if (on) pen.line(chip, 0.009, [x, y + 0.01], [x, y + 0.11]);
  }
  if (!tower) return;
  pen.box(lerpColor(color, white, 0.2), -0.13, -h / 2 - 0.2, 0.26, h + 0.2, 0.01);
  pen.poly(roof, [[-0.17, -h / 2 - 0.19], [0, -h / 2 - 0.4], [0.17, -h / 2 - 0.19]]);
  pen.ball(white, 0, -h / 2 - 0.08, 0.075);
  pen.line(line, 0.014, [0, -h / 2 - 0.13], [0, -h / 2 - 0.08], [0.036, -h / 2 - 0.06]);
  pen.box(line, -0.065, h / 2 - 0.2, 0.13, 0.2, [0.06, 0.06, 0, 0], 0.008);
  pen.disc(lit, 0.03, h / 2 - 0.09, 0.012);
  flag(pen, 0, -h / 2 - 0.39, 0.2, town.bright[0], white, metal);
}

/** A resistor as a small house: stripes around the walls and wires as garden gates */
function stripeHouse(pen: Pen, town: Town, wall: string, roof: string, bands: readonly string[]) {
  const { metal, line, lit } = town;
  for (const s of [-1, 1]) {
    pen.line(line, 0.05, [s * 0.14, -0.05], [s * 0.24, -0.05], [s * 0.24, 0.05]);
    pen.line(metal, 0.028, [s * 0.14, -0.05], [s * 0.24, -0.05], [s * 0.24, 0.05]);
  }
  const shape: Trace = (c) => c.roundRect(-0.17, -0.27, 0.34, 0.29, 0.03);
  pen.form(wall, shape);
  pen.clip(shape, () => bands.forEach((color, i) => pen.flat(color, -0.2, -0.235 + i * 0.062, 0.4, 0.034)));
  pen.box(lit, -0.12, -0.19, 0.085, 0.09, 0.01, 0.008);
  pen.box(line, 0.03, -0.17, 0.09, 0.19, [0.045, 0.045, 0, 0], 0.008);
  pen.poly(roof, [[-0.22, -0.25], [-0.13, -0.42], [0.13, -0.42], [0.22, -0.25]]);
}

function bush(pen: Pen, x: number, y: number, r: number, color: string, dot: string) {
  pen.blob(color, [[x - r, y], [x - r * 0.7, y - r * 0.9], [x, y - r * 1.3], [x + r * 0.7, y - r * 0.9], [x + r, y], [x, y + r * 0.2]], 0.008);
  for (const [dx, dy] of [[-0.4, -0.5], [0.3, -0.8], [0.4, -0.2]]) pen.disc(dot, x + dx * r, y + dy * r, r * 0.16);
}

function parasol(pen: Pen, x: number, y: number, r: number, color: string, other: string, pole: string) {
  pen.line(pole, 0.016, [x, y], [x, y - r * 1.7]);
  const top = y - r * 1.5;
  pen.form(color, (c) => {
    c.moveTo(x - r, top);
    c.bezierCurveTo(x - r * 0.8, top - r * 1.05, x + r * 0.8, top - r * 1.05, x + r, top);
    c.closePath();
  }, 0.009);
  pen.form(other, (c) => {
    c.moveTo(x - r * 0.38, top);
    c.quadraticCurveTo(x - r * 0.3, top - r * 0.6, x, top - r * 0.78);
    c.quadraticCurveTo(x + r * 0.3, top - r * 0.6, x + r * 0.38, top);
    c.closePath();
  }, 0);
}

// scheme-mode: semantic — bg tints the board, foregrounds for houses and electrons, warm tones for copper
export const circuitBoardTown: PatternGenerator = {
  name: 'circuit-board-town',
  displayName: 'Circuit Board Town',
  description:
    'From the air a circuit board is a town: chips are town halls, a capacitor is a swimming pool, electrons with lamps wait at the lights, one takes the footpath, and a solder dot is on holiday in its deckchair.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const blockSize = getParam(options, paramDefs, 'blockSize');
    const townsfolk = getParam(options, paramDefs, 'townsfolk');
    const traceRoutes = getParam(options, paramDefs, 'traceRoutes');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const { tone, by, line, white } = tonesOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 104);
    const [slideX, slideY, firstBlock, firstTone] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const folkAt = forkPlaces(rand);
    const traceAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.56, 1.24];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.5 - 0.55];

    const board = single ? lerpColor(bg, night ? pale : ink, night ? 0.1 : 0.72) : lerpColor(tone(155, 0.3), ink, night ? 0.35 : 0.12);
    const bright = single ? [by(0.9), by(0.55), by(0.74), by(0.4)] : [tone(4, 0.56), tone(44, 0.72), tone(205, 0.6), tone(330, 0.66), tone(24, 0.64)];
    const town: Town = {
      board, line, white, bright,
      copper: single ? by(0.46) : lerpColor(tone(36, 0.62), board, 0.12),
      metal: lerpColor(by(0.8), white, 0.2),
      metalDark: by(0.55),
      lit: single ? white : tone(48, 0.86),
      chip: single ? by(0.12) : lerpColor(ink, tone(230, 0.24), 0.4),
      water: single ? by(0.66) : tone(196, 0.68),
      garden: single ? by(0.34) : tone(120, 0.48),
    };
    const thin = lerpColor(board, town.copper, 0.72);
    const edge = lerpColor(board, ink, 0.5);

    pen.flat(board, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const firstRow = Math.floor((-halfY - offY) / down) - 1;
    const lastRow = Math.ceil((halfY - offY) / down);
    const shiftOf = (row: number) => offX + wrap(row, 2) * across * 0.5;
    const cells: { row: number; col: number; x: number; y: number }[] = [];
    for (let row = firstRow; row <= lastRow; row++) {
      const shift = shiftOf(row);
      for (let col = Math.floor((-halfX - shift) / across) - 1; shift + (col - 1) * across < halfX; col++) cells.push({ row, col, x: shift + col * across, y: row * down + offY });
    }

    // ── Thin traces in bundles, from hole to hole ─────────
    for (const { row, col, x, y } of cells) for (let b = 0; b < 4; b++) {
      const [chance, sx, sy, kind, len] = rolls(traceAt(row, col, b), 5);
      if (chance > traceRoutes) continue;
      const left = x - across / 2 + (b % 2) * across * 0.5 + sx * 0.3;
      const start = y + 0.14 + (b < 2 ? 0 : 0.5) + sy * 0.24;
      const flip = kind < 0.5 ? 1 : -1;
      for (let k = 0; k < 4; k++) {
        const d = k * 0.06;
        const bend = 0.26 + len * 0.16;
        const [a, z] = [[left + d * 0.4, start + d * flip] as Dot, [left + 0.2 + bend + 0.34 - d * 0.4, start + d * flip + bend] as Dot];
        pen.line(thin, 0.022, a, [left + 0.2 - d * 0.41 * flip, a[1]], [left + 0.2 + bend - d * 0.41 * flip, z[1]], z);
        for (const [px, py] of [a, z]) {
          pen.disc(thin, px, py, 0.034);
          pen.disc(edge, px, py, 0.014);
        }
      }
    }

    // ── Streets ─────────
    const streets = (color: string, wide: number, dash?: boolean) => {
      if (dash) ctx.setLineDash([0.07, 0.07]);
      pen.stroke(color, wide, (c) => {
        if (dash) c.lineCap = 'butt';
        for (let row = firstRow; row <= lastRow; row++) {
          const y = row * down + offY;
          // Whole dashes from the middle on, so that a larger canvas shows the same ones
          c.moveTo(offX - Math.ceil((halfX + offX) / 0.14 + 2) * 0.14, y);
          c.lineTo(halfX + 0.2, y);
        }
        for (const { x, y } of cells) {
          const left = x - across / 2;
          c.moveTo(left - 0.17, y);
          c.lineTo(left, y + 0.17);
          c.lineTo(left, y + down - 0.17);
          c.lineTo(left + 0.17, y + down);
        }
      });
      ctx.setLineDash([]);
    };
    streets(edge, 0.23);
    streets(town.copper, 0.19);
    streets(lerpColor(town.copper, white, 0.55), 0.014, true);

    const walker = (x: number, y: number, k: number, mood: 'smile' | 'wait' | 'happy', bag = false, size = 0.056) =>
      pen.at(x, y, size, (p) => electron(p, town, distinct(town.copper, [bright[wrap(k, bright.length)], bright[wrap(k + 1, bright.length)], white], 70), mood, bag ? bright[wrap(k + 2, bright.length)] : undefined), 0, false, 0.18);

    for (const { row, col, x, y } of cells) {
      if (x - across > halfX || x + across < -halfX) continue;
      const own = rolls(cellAt(row, col), 8);
      const place = col + row * 2;
      const kind = wrap(place + Math.floor(firstBlock * 5), 5);
      const color = (k: number) => bright[wrap(place + k + Math.floor(firstTone * bright.length), bright.length)];
      const there = (k: number) => rolls(folkAt(row, col, k), 3);

      // ── The block ─────────
      pen.at(x, y + down / 2 + 0.03, blockSize, (p) => {
        const lot = (w: number, h: number, tint: string) => p.box(tint, -w / 2, -h / 2, w, h, 0.09, 0.014);
        const lawn = lerpColor(board, town.garden, 0.62);
        if (kind === 0) {
          lot(1.24, 0.84, lawn);
          p.at(0, 0.1, 1, (q) => townHall(q, town, 1.06, 0.5, 8, color(0), color(1), true, cellAt(row, col, 1)));
          for (const s of [-1, 1]) {
            bush(p, s * 0.5, -0.24, 0.07, town.garden, color(2));
            bush(p, s * 0.34, -0.26, 0.05, town.garden, white);
          }
        } else if (kind === 1) {
          // The capacitor is a round pool
          lot(1.24, 0.84, lerpColor(town.metal, town.copper, 0.35));
          for (let i = 0; i < 10; i++) for (const s of [-1, 1]) p.disc(lerpColor(town.metal, white, 0.4), -0.54 + i * 0.12, s * 0.37, 0.022);
          p.ball(town.metalDark, 0, 0.05, 0.4, 0.33);
          p.ball(town.metal, 0, 0.02, 0.4, 0.33);
          p.ball(town.water, 0, 0.03, 0.34, 0.27);
          for (const [wx, wy] of [[-0.18, -0.1], [0.12, -0.14], [0.16, 0.16], [-0.1, 0.2]]) p.curve(lerpColor(town.water, white, 0.6), 0.013, [[wx - 0.06, wy], [wx - 0.02, wy - 0.015], [wx + 0.02, wy], [wx + 0.06, wy - 0.015]]);
          // A cross of notches is on every can; here it is a rope between the lanes
          for (let i = 0; i < 9; i++) p.disc(i % 2 ? white : color(0), -0.29 + i * 0.0725, 0.04, 0.02);
          for (const [i, [sx, sy]] of [[-0.14, 0], [0.13, 0.14], [0.06, -0.08]].entries()) {
            const [chance] = there(20 + i);
            if (chance > townsfolk) continue;
            p.stroke(color(i + 1), 0.035, (c) => c.ellipse(sx, sy + 0.012, 0.085, 0.045, 0, 0, TAU));
            const above: Trace = (c) => c.rect(sx - 0.2, sy - 0.4, 0.4, 0.415);
            p.clip(above, () => p.at(sx, sy + 0.09, 0.062, (q) => electron(q, town, color(i + 2), 'happy'), 0, false, 0.18));
          }
          parasol(p, -0.5, 0.2, 0.13, color(0), white, line);
          parasol(p, 0.51, 0.26, 0.12, color(2), white, line);
          p.at(-0.48, 0.32, 0.052, (q) => electron(q, town, color(1), 'happy'), 0, false, 0.18);
          // A diving board
          p.box(white, 0.3, -0.22, 0.24, 0.035, 0.01, 0.008);
          p.at(0.36, -0.21, 0.05, (q) => electron(q, town, color(3), 'smile'), 0, false, 0.18);
        } else if (kind === 2) {
          lot(1.24, 0.84, lawn);
          for (const [i, [hx, hy]] of [[-0.38, -0.02], [0.02, -0.02], [0.42, -0.02], [-0.2, 0.36], [0.24, 0.36]].entries()) {
            const wall = i % 2 ? lerpColor(white, color(i), 0.16) : lerpColor(town.copper, white, 0.62);
            p.at(hx, hy, 0.9, (q) => stripeHouse(q, town, wall, color(i), [color(i + 1), line, color(i + 2)]));
          }
          bush(p, -0.52, 0.36, 0.06, town.garden, white);
          bush(p, 0.54, 0.36, 0.06, town.garden, color(1));
        } else if (kind === 3) {
          // A solder dot is on holiday
          const sand = single ? by(0.8) : lerpColor(tone(44, 0.82), white, 0.2);
          const shore: Dot[] = [[-0.6, -0.06], [-0.44, -0.34], [0, -0.4], [0.46, -0.34], [0.6, 0], [0.48, 0.34], [0, 0.4], [-0.46, 0.35]];
          p.blob(town.water, shore.map(([a, b]) => [a * 1.06, b * 1.06] as const));
          p.blob(sand, shore.map(([a, b]) => [a * 0.93, b * 0.88] as const), 0);
          p.line(line, 0.03, [-0.36, 0.28], [-0.2, 0.08], [0.28, 0.22]);
          p.line(line, 0.03, [0.2, 0.3], [0.32, 0.04]);
          p.poly(color(1), [[-0.31, 0.04], [-0.22, -0.02], [0.02, 0.22], [0.34, 0.2], [0.32, 0.27], [-0.02, 0.29]]);
          parasol(p, -0.28, 0.2, 0.27, color(0), white, line);
          // Round, shiny and very content
          p.blob(town.metal, [[0.02, -0.24], [0.2, -0.16], [0.28, 0.04], [0.2, 0.19], [0.02, 0.23], [-0.14, 0.17], [-0.2, 0.02], [-0.14, -0.16]]);
          p.disc(white, -0.05, -0.12, 0.06, 0.035, -0.6);
          for (const s of [-1, 1]) p.box(line, 0.04 + s * 0.075 - 0.06, -0.05, 0.12, 0.075, [0.01, 0.01, 0.045, 0.045], 0);
          p.line(line, 0.016, [-0.13, -0.045], [0.22, -0.045]);
          for (const s of [-1, 1]) p.line(lerpColor(line, white, 0.5), 0.012, [0.02 + s * 0.075, -0.03], [0.045 + s * 0.075, 0]);
          p.arc(line, 0.016, 0.04, 0.05, 0.06, 0.2, Math.PI - 0.2);
          for (const [a, b] of [[[0.22, 0.08], [0.32, 0.02]], [[-0.15, 0.1], [-0.24, 0.13]]] as const) p.line(line, 0.022, a, b);
          p.box(color(2), 0.31, -0.09, 0.07, 0.11, [0, 0, 0.02, 0.02], 0.008);
          p.line(white, 0.01, [0.345, -0.09], [0.37, -0.17]);
          p.ball(color(3), -0.44, -0.12, 0.05);
          p.arc(white, 0.014, -0.44, -0.12, 0.03, 1, 3.6);
          p.poly(lerpColor(sand, line, 0.2), [[0.3, -0.18], [0.33, -0.28], [0.39, -0.22], [0.44, -0.3], [0.48, -0.18]], 0.008);
        } else {
          // Two small chips with a market of diodes between them
          lot(1.24, 0.84, lerpColor(board, town.copper, 0.35));
          p.at(-0.32, -0.12, 1, (q) => townHall(q, town, 0.5, 0.36, 4, color(2), color(3), false, cellAt(row, col, 2)));
          p.at(0.34, 0.16, 1, (q) => townHall(q, town, 0.5, 0.36, 4, color(1), color(3), false, cellAt(row, col, 3)));
          // Light towers
          for (const [i, lx] of [0.16, 0.36, 0.54].entries()) {
            p.line(town.metal, 0.02, [lx, -0.08], [lx, -0.16]);
            p.form(lerpColor(color(i), white, 0.25), (c) => {
              c.moveTo(lx - 0.07, -0.15);
              c.lineTo(lx - 0.07, -0.26);
              c.arc(lx, -0.27, 0.07, Math.PI, 0);
              c.lineTo(lx + 0.07, -0.15);
              c.closePath();
            });
            p.line(white, 0.018, [lx - 0.035, -0.2], [lx - 0.035, -0.27]);
          }
          for (const [i, mx] of [-0.48, -0.2].entries()) {
            p.box(white, mx - 0.1, 0.2, 0.2, 0.13, 0.01);
            for (let k = 0; k < 5; k++) p.disc(color(k), mx - 0.075 + k * 0.038, 0.2, 0.024);
            for (const s of [-0.1, 0.1]) p.line(line, 0.014, [mx + s, 0.2], [mx + s, 0.08]);
            for (let k = 0; k < 4; k++) p.form(k % 2 ? white : color(i), (c) => c.roundRect(mx - 0.13 + k * 0.065, 0.03, 0.065, 0.09, [0, 0, 0.03, 0.03]), 0.006);
          }
        }
      }, 0, false, 0.011);

      // ── Traffic ─────────
      const left = x - across / 2;
      const lamp = own[0] < 0.5;
      // Lights at the corner, and those who wait
      const [px, py] = [left + 0.26, y + 0.1];
      pen.line(line, 0.026, [px, py + 0.06], [px, py - 0.2]);
      pen.box(line, px - 0.042, py - 0.4, 0.084, 0.21, 0.025);
      for (const [i, hue] of [tone(4, 0.56), tone(44, 0.75), tone(150, 0.62)].entries()) pen.disc((lamp ? 0 : 2) === i ? hue : lerpColor(line, white, 0.22), px, py - 0.36 + i * 0.062, 0.024);
      const queue = lamp ? 3 : 2;
      for (let k = 0; k < 3; k++) {
        const [chance, roll] = there(k);
        if (chance > townsfolk || k >= queue) continue;
        walker(left + 0.42 + k * (lamp ? 0.16 : 0.3), y + 0.07, k + place + Math.floor(roll * 3), lamp ? 'wait' : 'smile', roll > 0.7);
      }
      for (let k = 0; k < 2; k++) {
        const [chance, roll, at] = there(5 + k);
        if (chance > townsfolk) continue;
        walker(left + 1.05 + k * 0.24 + at * 0.06, y + 0.07, k + place + Math.floor(roll * 4), 'smile', roll < 0.3);
      }
      const [chance, roll, at] = there(9);
      if (chance < townsfolk) walker(left, y + mix(0.4, 0.85, at), place + Math.floor(roll * 5), roll < 0.5 ? 'happy' : 'smile');
      // The footpath, a line of small holes across the corner of the block
      if (kind === 2 || kind === 4) {
        const path: Dot[] = Array.from({ length: 9 }, (_, i) => [left + 0.1 + i * 0.085, y + down - 0.2 + Math.sin(i * 0.9) * 0.035]);
        for (const [fx, fy] of path) pen.disc(lerpColor(town.copper, white, 0.4), fx, fy, 0.019, 0.013);
        if (there(12)[0] < townsfolk + 0.1) walker(path[4][0], path[4][1] + 0.01, place + 3, 'happy', true);
      }
    }
    ctx.restore();
  },
};
