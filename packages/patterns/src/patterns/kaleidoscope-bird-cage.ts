import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'starSize', label: 'Star Size', min: 0.84, max: 1.08, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'birds', label: 'Birds', min: 1, max: 7, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'mirrorFolds', label: 'Mirror Folds', min: 4, max: 8, step: 1, defaultValue: 6 },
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

interface Feathers {
  body: string;
  wing: string;
  belly: string;
  beak: string;
}
interface Species {
  neck?: number;
  legs?: number;
  /** Length, thickness and how far the tip hangs down */
  beak: readonly [number, number, number];
  tail: 'long' | 'fork' | 'fan' | 'short';
  crest?: 'spikes' | 'fan';
  head?: number;
}
const SPECIES: readonly Species[] = [
  { beak: [0.2, 0.13, 0.14], tail: 'long', head: 0.21 },
  { beak: [0.46, 0.13, 0.05], tail: 'short', head: 0.19 },
  { beak: [0.14, 0.05, 0], tail: 'fork', head: 0.18 },
  { beak: [0.36, 0.06, 0], tail: 'short', neck: 0.34, legs: 0.2, head: 0.14 },
  { beak: [0.17, 0.07, 0.01], tail: 'fan', crest: 'spikes', head: 0.17 },
  { beak: [0.17, 0.11, 0.1], tail: 'short', crest: 'fan', head: 0.2 },
  { beak: [0.4, 0.035, 0], tail: 'fork', head: 0.17 },
];

/** Looks to the left; the middle of the body is at (0, 0), about one unit high. `lift` spreads both wings. */
function glassBird(pen: Pen, kind: number, { body, wing, belly, beak }: Feathers, open = false, lift = false) {
  const { neck = 0, legs = 0.1, beak: [long, thick, hook], tail, crest, head: r = 0.18 } = SPECIES[kind % SPECIES.length];
  const { look } = pen;
  const fine = pen.pixel > 24;
  if (!lift && fine) for (const x of [-0.04, 0.08]) pen.line(beak, 0.035, [x, 0.2], [x, 0.26 + legs]);
  if (lift) pen.blob(wing, [[0.02, -0.1], [-0.16, -0.5], [0.04, -0.78], [0.24, -0.5], [0.26, -0.06]]);
  if (tail === 'long') pen.limb(wing, [[0.14, 0.12], [0.26, 0.4], [0.34, 0.72]], [0.12, 0.1, 0.04]);
  else if (tail === 'fork') for (const y of [0, 0.16]) pen.limb(wing, [[0.18, 0.08], [0.4, 0.16 + y * 0.7], [0.62, 0.16 + y * 1.8]], [0.09, 0.07, 0.02]);
  else if (tail === 'fan') for (const a of [0.9, 0.45, 0, -0.45]) pen.limb(a > 0.6 || a === 0 ? wing : belly, [[0.16, 0.08], polar(0.42, a - 0.2, 0.16, 0.08)], [0.05, 0.1]);
  else pen.poly(wing, [[0.18, -0.06], [0.48, 0.12], [0.36, 0.26], [0.1, 0.2]]);
  const [hx, hy] = [-0.16 - neck * 0.2, -0.34 - neck];
  if (neck) pen.limb(body, [[-0.1, -0.04], [-0.02, -0.3], [-0.2, -0.42], [hx, hy]], [0.15, 0.075, 0.07, 0.08]);
  const shape: Dot[] = [[-0.2, -0.26], [0.04, -0.28], [0.24, -0.04], [0.22, 0.16], [0, 0.27], [-0.2, 0.18], [-0.28, -0.04]];
  pen.blob(body, shape);
  pen.clip((c) => traceSmooth(c, shape), () => pen.disc(belly, -0.22, 0.1, 0.17, 0.24, 0.2));
  if (crest === 'spikes') for (const a of [-2, -1.55, -1.1]) {
    const [x, y] = polar(r + 0.17, a, hx, hy);
    pen.line(wing, 0.03, [hx, hy], [x, y]);
    pen.ball(belly, x, y, 0.045);
  }
  if (crest === 'fan') for (const [i, a] of [-1.9, -1.4, -0.9].entries()) pen.limb(i % 2 ? belly : wing, [[hx, hy], polar(r + 0.18, a, hx, hy)], [0.08, 0.035]);
  // Beak in two halves
  const bx = hx - r * 0.72;
  const gape = open ? 0.12 : 0;
  pen.poly(beak, [[bx, hy - thick * 0.8], [bx - long * 0.7, hy - thick * 0.6 - gape], [bx - long, hy + hook - gape], [bx - long * 0.4, hy + 0.02 - gape * 0.3], [bx, hy + thick * 0.4]]);
  if (open) pen.poly(beak, [[bx, hy + 0.01], [bx - long * 0.7, hy + 0.12], [bx, hy + thick * 0.6 + 0.03]]);
  pen.ball(body, hx, hy, r);
  pen.disc(belly, hx - r * 0.3, hy + r * 0.2, r * 0.5, r * 0.52);
  pen.disc(distinct(body, [look.ink, look.pale], 95), hx - r * 0.24, hy - r * 0.16, 0.045, 0.052);
  if (lift) pen.blob(wing, [[-0.12, -0.08], [-0.04, -0.46], [0.3, -0.7], [0.32, -0.3], [0.18, 0.04]]);
  else {
    pen.blob(wing, [[-0.08, -0.18], [0.14, -0.16], [0.3, 0.12], [0.1, 0.14], [-0.06, 0.04]]);
    if (fine) pen.curve(belly, 0.03, [[0, -0.02], [0.1, 0.05], [0.2, 0.06]]);
  }
}

// scheme-mode: semantic — bg tints the joints and the ground, foregrounds for glass and feathers
export const kaleidoscopeBirdCage: PatternGenerator = {
  name: 'kaleidoscope-bird-cage',
  displayName: 'Kaleidoscope Bird Cage',
  description:
    'Turn it once, and one bird is twelve. Each believes that the others copy him, one sings alone, a feather makes a star, and one has flown out at the edge.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const starSize = getParam(options, paramDefs, 'starSize');
    const birds = Math.round(getParam(options, paramDefs, 'birds'));
    const folds = Math.round(getParam(options, paramDefs, 'mirrorFolds'));

    const look = lookOf(bg, fgColors);
    const { ink, single, night } = look;
    const { tone, by, line, white } = tonesOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.4, 88);
    const [slideX, slideY, firstColor, firstBird] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const glassAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2, 1.72];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];

    const bright = single ? [by(0.86), by(0.34), by(0.62), by(0.16)] : look.brights;
    const count = bright.length;
    const joint = lerpColor(white, single ? by(0.8) : tone(44, 0.84), 0.35);
    const base = single ? by(night ? 0.3 : 0.72) : lerpColor(tone(205, night ? 0.3 : 0.66), bg, night ? 0.4 : 0.3);
    const gold = single ? by(0.76) : tone(44, 0.7);
    const leaf = single ? by(0.42) : tone(135, 0.46);
    const colorAt = (n: number) => bright[wrap(n + Math.floor(firstColor * 7), count)];

    // ── The ground, small triangles of quiet glass ─────────
    const s = 0.4;
    const h = s * 0.866;
    for (let j = Math.floor((-halfY - offY) / h) - 1; (j - 1) * h + offY < halfY; j++) for (let i = Math.floor((-halfX - offX) / (s / 2)) - 2; (i - 1) * (s / 2) + offX < halfX; i++) {
      const [k] = rolls(glassAt(j, i), 1);
      const [x, y] = [i * (s / 2) + offX, j * h + offY];
      const up = wrap(i + j, 2) === 0;
      const color = lerpColor(base, k < 0.3 ? ink : k < 0.6 ? white : colorAt(Math.floor(k * 40)), k < 0.3 ? 0.14 : 0.22);
      pen.form(color, (c) => {
        c.moveTo(x, up ? y + h : y);
        c.lineTo(x + s, up ? y + h : y);
        c.lineTo(x + s / 2, up ? y : y + h);
        c.closePath();
      }, 0.024, lerpColor(base, joint, 0.55));
    }

    const cells: { row: number; col: number; x: number; y: number }[] = [];
    for (let row = Math.floor((-halfY - offY) / down) - 1; (row - 1) * down + offY < halfY; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; shift + (col - 1) * across < halfX; col++) cells.push({ row, col, x: shift + col * across, y: row * down + offY });
    }
    const half = Math.PI / folds;
    for (const { row, col, x, y } of cells) {
      if (Math.abs(x) > halfX + 1.15 || Math.abs(y) > halfY + 1.15) continue;
      const own = rolls(cellAt(row, col), 6);
      const n = col * 2 + row * 3;
      const species = wrap(wrap(col + row * 3 + Math.floor(firstBird * 7), 7), birds);
      const [a, b] = [colorAt(n), distinct(colorAt(n), [colorAt(n + 1), colorAt(n + 2), white, ink], 80)];
      // Two quiet tones for the glass behind the birds, so that they stand out
      const pane = lerpColor(a, single ? (night ? ink : white) : night ? ink : white, single ? 0.5 : night ? 0.62 : 0.6);
      const pane2 = lerpColor(pane, night ? ink : white, 0.36);
      const body = distinct(pane, [colorAt(n + 3), colorAt(n + 4), b, ink, white], 95);
      const wing = distinct(body, [distinct(pane, [colorAt(n + 5), colorAt(n + 1), ink], 60), colorAt(n + 2), ink, white], 85);
      const feathers: Feathers = { body, wing, belly: distinct(body, [white, gold, ink], 90), beak: distinct(pane, [distinct(body, [gold, ink, white], 60), ink, white], 60) };
      const odd: Feathers = { ...feathers, body: wing, wing: body, belly: distinct(wing, [white, gold, ink], 90) };
      const spin = species % 2 ? half : 0;
      pen.at(x, y, starSize, (p) => {
        const tips = Array.from({ length: folds * 2 }, (_, i): Dot => polar(i % 2 ? 0.8 : 1.06, i * half - Math.PI / 2 + spin));
        const star: Trace = (c) => {
          tips.forEach((t) => c.lineTo(...t));
          c.closePath();
        };
        p.stroke(line, 0.11, star);
        p.form(joint, star, 0.075, joint);
        // The bird that has flown out has left the half wedge that is closest to the lower right
        const gone = wrap(Math.floor((Math.PI / 6 + Math.PI / 2 - spin) / half), folds * 2);
        const alone = wrap(gone + folds + (own[0] < 0.5 ? 1 : -1), folds * 2);
        for (let i = 0; i < folds * 2; i++) {
          const mirror = i % 2 === 1;
          p.at(0, 0, 1, (w) => {
            // Drawn in the half wedge to the right of the axis that points up
            const edge = polar(0.8, half - Math.PI / 2);
            const pull = 0.02;
            const at = (r: number, t: number): Dot => polar(r, t * half - Math.PI / 2);
            const reach = (t: number) => {
              const [p1, p2]: [Dot, Dot] = [[0, -1.06], edge];
              const a0 = t * half;
              const d = [Math.sin(a0), -Math.cos(a0)];
              return (p1[0] * (p2[1] - p1[1]) - p1[1] * (p2[0] - p1[0])) / (d[0] * (p2[1] - p1[1]) - d[1] * (p2[0] - p1[0]));
            };
            const inner = 0.37;
            const panel: Trace = (c) => {
              c.moveTo(...at(inner + pull, 0.08));
              c.lineTo(...at(reach(0.03) - 0.05, 0.03));
              c.lineTo(...at(reach(0.97) - 0.02, 0.97));
              c.lineTo(...at(inner + pull, 0.92));
              c.closePath();
            };
            w.form(i === gone ? lerpColor(pane2, white, 0.3) : (i >> 1) % 2 ? pane2 : pane, panel, 0.012);
            w.clip(panel, () => {
              // A feather lies on the axis; both halves make a tip of the star
              w.limb(b, [[0, -0.7], [0, -0.86], [0, -1.02]], [0.03, 0.085, 0.01]);
              w.line(distinct(b, [white, ink], 80), 0.018, [0, -0.66], [0, -1.02]);
              // Leaves at the other mirror
              const [lx, ly] = at(0.45, 1);
              w.limb(leaf, [[lx, ly], at(0.56, 0.86), at(0.68, 0.98)], [0.02, 0.05, 0.008]);
              w.ball(gold, ...at(0.74, 0.94), 0.032);
            });
            // The inner ring
            const petal: Trace = (c) => {
              c.moveTo(...at(0.17, 0.08));
              c.lineTo(...at(inner - 0.02, 0.05));
              c.lineTo(...at(inner - 0.02, 0.95));
              c.lineTo(...at(0.17, 0.92));
              c.closePath();
            };
            w.form(i % 4 < 2 ? a : b, petal, 0.012);
            w.ball(i % 4 < 2 ? distinct(a, [gold, white, ink], 80) : distinct(b, [white, gold, ink], 80), ...at(0.285, 0.5), Math.min(0.04, half * 0.09));
            if (i === gone) return;
            const size = Math.min(0.44, half * 0.8);
            const [bx, by0] = at(0.635 + (0.44 - size) * 0.2, 0.52);
            w.at(bx, by0, size, (q) => glassBird(q, species, i === alone ? odd : feathers, i === alone), half * 0.52, false, 0.04);
            if (i === alone) for (const [k, r] of [0.018, 0.026].entries()) w.ball(gold, ...at(0.84 + k * 0.08, 0.2), r, r, 0, 0.008);
          }, spin + (mirror ? (i + 1) * half : i * half), mirror);
        }
        // The middle
        for (let i = 0; i < folds; i++) p.limb(i % 2 ? feathers.body : gold, [[0, 0], polar(0.14, i * half * 2 - Math.PI / 2 + spin)], [0.02, 0.036], 0.01);
        p.ball(distinct(gold, [a, b, ink], 80), 0, 0, 0.06);
        p.disc(white, -0.015, -0.02, 0.018);
      }, 0, false, 0.013);
      // Out at the edge
      const [ex, ey] = [x + across * 0.47, y + down * 0.35];
      for (let i = 0; i < 3; i++) pen.disc(joint, mix(x + 0.72, ex, i * 0.25), mix(y + 0.45, ey, i * 0.3) + 0.03, 0.018);
      pen.at(ex, ey, 0.42, (q) => glassBird(q, species, { ...feathers, body: distinct(base, [feathers.body, feathers.wing, ink], 60) }, true, true), 0.2, true, 0.036);
    }
    ctx.restore();
  },
};
