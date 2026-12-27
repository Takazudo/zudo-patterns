import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hillSize', label: 'Hill Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'heightBands', label: 'Height Bands', min: 3, max: 7, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'climbers', label: 'Climbers', min: 0.35, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Half of the picture, in drawing units */
  halfX: number;
  halfY: number;
  /** Line colour with a little of the palette */
  line: string;
  /** Strong colours at one brightness, for clothes and things */
  paints: string[];
}

/** Moves the origin to the middle of the picture and scales to drawing units. The pattern calls `ctx.restore()`. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): Stage {
  const { width, height } = options;
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
  return {
    pen: new Pen(ctx, look, unit, rim),
    look,
    halfX: width / 2 / unit,
    halfY: height / 2 / unit,
    line: lerpColor(look.ink, colors[0], 0.06),
    paints: colors.map((color) => toned(look, color, look.night ? 0.6 : 0.52)),
  };
}

// ── Poses for people ─────────

/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Tones of things ─────────

interface Tones {
  by: (level: number) => string;
  white: string;
  gold: string;
  wood: string;
  leaf: string;
  sea: string;
  red: string;
  pink: string;
  sand: string;
  earth: string;
  /** The darkest blue, for nights and holes */
  deep: string;
}

/** What wood, leaves and water look like in this palette */
function tonesOf(look: Look): Tones {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const tone = (hue: number, level: number, plain = level) => (single ? by(plain) : near(look, hue, level));
  return {
    by,
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.5),
    gold: tone(46, 0.72, 0.8),
    wood: tone(26, 0.44, 0.42),
    leaf: tone(140, 0.44, 0.5),
    sea: tone(205, 0.46, 0.4),
    red: tone(8, 0.5, 0.56),
    pink: tone(350, 0.72, 0.76),
    sand: tone(42, 0.84, 0.88),
    earth: tone(22, 0.3, 0.3),
    deep: single ? by(0.12) : lerpColor(near(look, 235, 0.22), ink, 0.3),
  };
}

/** The whole numbers whose places, `step` apart and moved by `off`, can show in the picture */
function places(half: number, off: number, step: number, margin = 0): number[] {
  const from = Math.ceil((-half - margin - off) / step);
  const to = Math.floor((half + margin - off) / step);
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
}

interface Land {
  look: Look;
  line: string;
  white: string;
  gold: string;
  leaf: string;
  wood: string;
  red: string;
  paints: readonly string[];
}

// ── Ants. They stand on y = 0, look to the right and are about one long. ─────────

type Task = 'walk' | 'climb' | 'flag' | 'map' | 'rope' | 'carry' | 'survey' | 'rest';

interface Ant {
  shell: string;
  shine: string;
  gear: string;
  task: Task;
  hat: number;
}

function drawAnt(pen: Pen, { line, white, gold, wood, look }: Land, { shell, shine, gear, task, hat }: Ant) {
  const up = task === 'walk' || task === 'carry' || task === 'climb' ? 0 : 1;
  const legs = lerpColor(shell, look.ink, 0.35);
  const foot = (from: Dot, knee: Dot, to: Dot) => pen.line(legs, 0.045, from, knee, to, [to[0] + 0.05, to[1]]);
  // Hind part first; when an ant works it holds its front up
  foot([-0.1, -0.26], [-0.24, -0.38], [-0.32, 0]);
  foot([-0.02, -0.26], [0.02, -0.12], [-0.1, 0]);
  if (!up) foot([0.1, -0.28], [0.24, -0.36], [0.32, 0]);
  foot([-0.08, -0.24], [-0.18, -0.3], [-0.2, 0.01]);
  foot([0.02, -0.24], [0.1, -0.12], [0.08, 0.01]);
  pen.ball(shell, -0.34, -0.3, 0.235, 0.17, -0.25);
  pen.disc(shine, -0.4, -0.38, 0.08, 0.035, -0.4);
  for (const x of [-0.42, -0.3]) pen.arc(shine, 0.02, x - 0.1, -0.28, 0.16, -0.5, 0.6);
  const [cx, cy]: Dot = up ? [0.08, -0.38] : [0.05, -0.28];
  pen.limb(shell, [[-0.12, -0.27], [cx, cy]], [0.055, 0.105]);
  if (task === 'climb' || task === 'carry') pen.box(gear, -0.12, -0.52, 0.24, 0.19, 0.06);
  const [hx, hy]: Dot = up ? [0.2, -0.62] : [0.27, -0.42];
  pen.limb(shell, [[cx, cy], [hx, hy]], [0.05, 0.05]);
  for (const s of [0, 1]) pen.curve(legs, 0.035, [[hx + 0.02 + s * 0.05, hy - 0.14], [hx + 0.02 + s * 0.12, hy - 0.3], [hx + 0.12 + s * 0.14, hy - 0.34]]);
  pen.ball(shell, hx, hy, 0.17, 0.155);
  const mark = distinct(shell, [look.pale, look.ink], 100);
  pen.disc(mark, hx + 0.07, hy - 0.03, 0.036, 0.046);
  pen.arc(mark, 0.026, hx + 0.09, hy + 0.03, 0.05, 0.2, 1.9);
  if (hat === 1) {
    pen.form(gear, (c) => {
      c.moveTo(hx - 0.15, hy - 0.07);
      c.quadraticCurveTo(hx, hy - 0.32, hx + 0.14, hy - 0.09);
      c.closePath();
    });
    pen.disc(gold, hx + 0.06, hy - 0.16, 0.03);
  } else if (hat === 2) pen.limb(gear, [[hx - 0.12, hy + 0.12], [hx + 0.02, hy + 0.16], [hx + 0.1, hy + 0.11]], [0.035, 0.04, 0.035]);
  const arm = (...points: Dot[]) => pen.line(legs, 0.045, [cx + 0.04, cy], ...points);
  if (task === 'flag') {
    pen.line(wood, 0.04, [0.44, 0.02], [0.44, -1.16]);
    pen.form(gear, (c) => {
      c.moveTo(0.46, -1.14);
      c.quadraticCurveTo(0.62, -1.24, 0.8, -1.12);
      c.lineTo(0.72, -0.98);
      c.lineTo(0.8, -0.84);
      c.quadraticCurveTo(0.62, -0.92, 0.46, -0.84);
      c.closePath();
    });
    arm([0.28, -0.28], [0.44, -0.4]);
    arm([0.3, -0.42], [0.44, -0.54]);
  } else if (task === 'survey') {
    for (const s of [-1, 0, 1]) pen.line(wood, 0.035, [0.52, -0.5], [0.52 + s * 0.15, 0.02]);
    pen.box(gear, 0.4, -0.62, 0.24, 0.12, 0.03);
    pen.ball(white, 0.64, -0.56, 0.05, 0.07);
    arm([0.3, -0.34], [0.42, -0.48]);
  } else if (task === 'rope') {
    pen.stroke(gold, 0.05, (c) => c.ellipse(0.4, -0.3, 0.1, 0.13, 0, 0, TAU));
    pen.stroke(line, 0.015, (c) => c.ellipse(0.4, -0.3, 0.1, 0.13, 0, 0, TAU));
    arm([0.26, -0.3], [0.36, -0.42]);
  } else if (task === 'rest') {
    pen.box(white, 0.4, -0.4, 0.13, 0.13, 0.03);
    for (const x of [0.43, 0.49]) pen.curve(white, 0.02, [[x, -0.45], [x + 0.02, -0.52], [x, -0.58]]);
    arm([0.28, -0.26], [0.42, -0.34]);
  }
}

/** The map is a leaf, and somebody has begun in the north */
function leafMap(pen: Pen, { leaf, white, red, look }: Land) {
  pen.form(leaf, (c) => {
    c.moveTo(-0.95, 0.1);
    c.bezierCurveTo(-0.7, -0.44, -0.3, -0.5, -0.1, -0.42);
    c.arc(0.06, -0.42, 0.16, Math.PI, 0.1, true);
    c.arc(0.36, -0.36, 0.14, Math.PI, 0.3, true);
    c.quadraticCurveTo(0.8, -0.2, 1, 0.12);
    c.bezierCurveTo(0.5, 0.5, -0.4, 0.5, -0.95, 0.1);
  });
  pen.curve(light(look, leaf, 0.6), 0.04, [[-1.05, 0.1], [0, 0.08], [0.92, 0.12]]);
  for (const [x, s] of [[-0.5, 1], [-0.1, 1], [0.3, 1], [-0.5, -1], [0.02, -1]]) pen.line(light(look, leaf, 0.6), 0.025, [x, 0.08], [x + 0.18, 0.08 + s * 0.24]);
  for (const [x, y] of [[-0.62, 0.02], [-0.44, 0.18], [-0.24, 0.0], [-0.02, 0.2], [0.2, 0.2], [0.4, 0.0]]) pen.disc(white, x, y, 0.05);
  pen.line(red, 0.06, [0.52, 0.12], [0.66, 0.26]);
  pen.line(red, 0.06, [0.66, 0.12], [0.52, 0.26]);
}

/** The summit: a cone, one high, on y = 0 */
function pineCone(pen: Pen, { look, gold }: Land, brown: string) {
  const rows = [[-0.12, 0.3], [-0.3, 0.36], [-0.48, 0.34], [-0.65, 0.27], [-0.8, 0.18], [-0.92, 0.09]] as const;
  pen.ball(deep(look, brown, 0.4), 0, -0.46, 0.34, 0.47);
  for (const [y, w] of rows) {
    const n = Math.max(1, Math.round(w / 0.1));
    for (let i = 0; i < n; i++) {
      const x = n === 1 ? 0 : -w + (i / (n - 1)) * w * 2;
      pen.form(i % 2 ? brown : light(look, brown, 0.16), (c) => {
        c.moveTo(x - 0.11, y + 0.09);
        c.quadraticCurveTo(x - 0.1, y - 0.1, x, y - 0.13);
        c.quadraticCurveTo(x + 0.1, y - 0.1, x + 0.11, y + 0.09);
        c.quadraticCurveTo(x, y + 0.15, x - 0.11, y + 0.09);
      }, 0.02);
      pen.disc(gold, x, y + 0.03, 0.025);
    }
  }
}

function tent(pen: Pen, { look, line, white }: Land, color: string) {
  pen.poly(deep(look, color, 0.25), [[0.02, -0.62], [0.5, -0.52], [0.7, 0], [0.4, 0.04]]);
  pen.poly(color, [[-0.44, 0.04], [0.02, -0.62], [0.42, 0.04]]);
  pen.facet(line, [-0.1, 0.04], [0.02, -0.4], [0.14, 0.04]);
  pen.facet(white, [-0.36, -0.08], [-0.27, -0.21], [-0.19, 0.04], [-0.28, 0.04]);
}

/** The second crumb, as high as a house */
function crumb(pen: Pen, { look }: Land, color: string) {
  pen.poly(color, [[-0.46, 0], [-0.5, -0.3], [-0.2, -0.58], [0.2, -0.52], [0.48, -0.26], [0.42, 0]]);
  pen.facet(light(look, color, 0.5), [-0.5, -0.3], [-0.2, -0.58], [0.2, -0.52], [-0.06, -0.28]);
  for (const [x, y, r] of [[-0.24, -0.16, 0.06], [0.08, -0.12, 0.045], [0.26, -0.3, 0.06], [0.04, -0.4, 0.04]]) pen.disc(deep(look, color, 0.3), x, y, r, r * 0.8);
}

// scheme-mode: semantic — bg tints the ground, warm tones for the height bands, foregrounds for tents, flags and helmets
export const antHillRelief: PatternGenerator = {
  name: 'ant-hill-relief',
  displayName: 'Ant Hill Relief',
  description:
    'The great hill is surveyed by its own inhabitants: the summit is a pine cone, a camp has been set up at the second crumb, ropes and flags mark the route, and the map is a leaf that is being eaten from the north.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hillSize = getParam(options, paramDefs, 'hillSize');
    const heightBands = getParam(options, paramDefs, 'heightBands');
    const climbers = getParam(options, paramDefs, 'climbers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.42, 80);
    const [slideX, slideY, firstTop, firstColor, firstTask] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.011);
    const { by, white, gold, wood, leaf, red } = tonesOf(look);
    const land: Land = { look, line, white, gold, leaf, wood, red, paints };

    const ground = single ? by(night ? 0.14 : 0.9) : night ? lerpColor(near(look, 110, 0.2), bg, 0.3) : lerpColor(near(look, 90, 0.8), pale, 0.45);
    // From the foot to the summit
    const earth = (t: number, kind: number) => {
      if (single) return by(night ? 0.3 + t * 0.5 : 0.36 + t * 0.44);
      const low = near(look, [12, 24, 18][kind], night ? 0.3 : 0.36);
      const high = near(look, [36, 44, 30][kind], night ? 0.66 : 0.8);
      return lerpColor(low, high, t);
    };
    pen.flat(ground, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const across = 1.8;
    const down = 1.08;
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    // The floor of the wood: needles as fallen trunks, small stones
    const gridX = 0.6;
    for (const j of places(halfY, offY, gridX, 0.4)) for (const i of places(halfX, offX, gridX, 0.4)) {
      const [a, b, c, d] = rolls(placeAt(j, i, 50), 4);
      const [x, y] = [(i + a) * gridX + offX, (j + b) * gridX + offY];
      if (c < 0.6) {
        const tone = lerpColor(ground, single ? ink : near(look, 110, 0.36), 0.5);
        pen.at(x, y, 1, (p) => {
          p.limb(tone, [[-0.24, 0], [0, 0.012], [0.24, 0]], [0.018, 0.024, 0.008]);
          p.line(light(look, tone, 0.4), 0.008, [-0.2, -0.006], [0.14, -0.004]);
        }, (d - 0.5) * 2.2);
      } else pen.ball(lerpColor(ground, ink, 0.25), x, y, 0.035 + d * 0.03, 0.025 + d * 0.02);
    }

    interface Hill {
      row: number;
      col: number;
      x: number;
      y: number;
      size: number;
      own: readonly number[];
    }
    const hills: Hill[] = places(halfY, offY, down, 1.3).flatMap((row) => places(halfX, offX + wrap(row, 2) * across * 0.5, across, 1.1).map((col) => {
      const own = rolls(placeAt(row, col), 12);
      return { row, col, own, x: col * across + offX + wrap(row, 2) * across * 0.5 + (own[0] - 0.5) * 0.16, y: row * down + offY + (own[1] - 0.5) * 0.12 + 0.3, size: (0.84 + own[2] * 0.2) * hillSize };
    }));

    const antOf = (row: number, col: number, n: number, behind: string, task: Task): Ant => {
      const own = rolls(placeAt(row, col, 10 + n), 4);
      const shell = distinct(behind, single ? [night ? pale : ink, night ? ink : pale] : [own[0] < 0.5 ? lerpColor(ink, wood, 0.25) : lerpColor(near(look, 8, 0.24), ink, 0.2), night ? lerpColor(gold, white, 0.4) : ink, pale], 95);
      return {
        shell,
        shine: lerpColor(shell, distinct(shell, [pale, ink], 90), 0.4),
        gear: distinct(shell, [distinct(behind, [cycle(paints, col + row + n, firstColor), ...paints, white], 70), white], 80),
        task,
        hat: Math.floor(own[1] * 3),
      };
    };
    const A = 0.27;
    for (const hill of hills) {
      const { x, y, own, row, col, size } = hill;
      if (Math.abs(x) > halfX + 1.05 || y - 1.2 > halfY || y + 0.6 < -halfY) continue;
      const kind = wrap(col + row, 3);
      const hasMap = wrap(col + row + Math.floor(firstTask * 2), 2) === 0;
      const n = heightBands;
      const rise = (0.6 * size) / n;
      const R = 0.8 * size;
      const flat = 0.42;
      const radius = (k: number) => R * (1 - (k / n) ** 1.15 * 0.8);
      const outline = (k: number, dy = 0): Dot[] => Array.from({ length: 12 }, (_, i) => {
        const a = (i * TAU) / 12;
        const r = radius(k) * (1 + Math.sin(i * 2.1 + own[3] * 9) * 0.05 + Math.sin(i * 1.3 + k * 0.6 + own[4] * 9) * 0.03);
        return [x + Math.cos(a) * r, y + dy - k * rise + Math.sin(a) * r * flat];
      });
      pen.blob(lerpColor(ground, ink, 0.22), outline(0, 0.05).map(([px, py]) => [px + 0.05, py + 0.02]), 0);
      for (let k = 0; k < n; k++) {
        const tone = earth(k / Math.max(1, n - 1), kind);
        // The step, then the terrace on it
        const side = deep(look, tone, 0.34);
        const base = outline(k);
        for (const t of [0, 0.34, 0.67]) pen.blob(side, base.map(([px, py]) => [px, py - rise * t * 0.9]), t ? 0 : undefined);
        for (let i = 0; i < 12; i++) {
          const [px, py] = base[i];
          if (py > y - k * rise) pen.line(deep(look, side, 0.2), 0.012, [px, py - 0.02], [px, py - rise * 0.8]);
        }
        pen.blob(tone, base.map(([px, py]) => [px, py - rise]));
      }
      const onTerrace = (k: number, a: number): Dot => {
        const r = k >= n ? 0 : (radius(k - 1) + radius(k)) / 2;
        return [x + Math.cos(a) * r, y - k * rise + Math.sin(a) * r * flat];
      };
      // The route goes round and up
      const steps = 26;
      const way = Array.from({ length: steps + 1 }, (_, i): Dot => {
        const t = i / steps;
        const k = 0.6 + t * (n - 0.9);
        const a = 2.5 - t * (own[5] < 0.5 ? 2.2 : -2.2) * Math.PI * 0.42 - (own[5] < 0.5 ? 0 : 2);
        const r = mix(radius(0) * 0.92, radius(n - 1) * 0.6, t);
        return [x + Math.cos(a) * r, y - k * rise + Math.sin(a) * r * flat];
      });
      ctx.save();
      ctx.setLineDash([0.045, 0.04]);
      ctx.lineCap = 'butt';
      ctx.lineWidth = 0.024;
      ctx.strokeStyle = single ? (night ? ink : pale) : distinct(earth(0.5, kind), [red, white, ink], 90);
      ctx.beginPath();
      way.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
      ctx.stroke();
      ctx.restore();

      const flag = (px: number, py: number, color: string) => {
        pen.line(line, 0.014, [px, py], [px, py - 0.17]);
        pen.poly(color, [[px + 0.005, py - 0.17], [px + 0.1, py - 0.135], [px + 0.005, py - 0.1]]);
      };
      const dye = (i: number) => distinct(earth(0.7, kind), [cycle(paints, col + row * 2 + i, firstColor), ...paints, white, ink], 80);
      const parts: { y: number; draw: () => void }[] = [];
      const put = ([px, py]: Dot, draw: (px: number, py: number) => void) => parts.push({ y: py, draw: () => draw(px, py) });
      const summit = wrap(col + row * 2 + Math.floor(firstTop * 4), 4);
      const [tx, ty] = [x, y - n * rise];
      if (summit !== 2) put([tx - 0.02, ty], (px, py) => pen.at(px, py + 0.02, 0.4 * size, (p) => pineCone(p, land, single ? by(0.4) : near(look, 22, 0.32)), (own[6] - 0.5) * 0.2, false, 0.024));
      else {
        put([tx - 0.1, ty], (px, py) => pen.at(px, py, A, (p) => drawAnt(p, land, antOf(row, col, 0, earth(1, kind), 'flag')), 0, false, 0.032));
      }
      if (summit === 1) put([tx + 0.17, ty + 0.05], (px, py) => pen.at(px, py, A, (p) => drawAnt(p, land, antOf(row, col, 1, earth(1, kind), 'survey')), 0, false, 0.032));
      if (summit === 3) put([tx + 0.16, ty + 0.05], flagAt);
      function flagAt(px: number, py: number) {
        flag(px, py, dye(2));
      }
      // Camp at the second crumb
      const campSide = own[7] < 0.5 ? -1 : 1;
      const camp = onTerrace(1, campSide > 0 ? 0.5 : Math.PI - 0.5);
      put(camp, (px, py) => pen.at(px, py, 0.2, (p) => crumb(p, land, single ? by(0.86) : lerpColor(gold, white, 0.45)), 0, false, 0.05));
      put([camp[0] - campSide * 0.2, camp[1] + 0.07], (px, py) => pen.at(px, py, 0.21, (p) => tent(p, land, dye(1)), 0, campSide < 0, 0.05));
      if (n > 3) put(onTerrace(3, campSide > 0 ? 2.5 : 0.6), (px, py) => pen.at(px, py, 0.15, (p) => tent(p, land, dye(3)), 0, campSide > 0, 0.06));
      put(onTerrace(2, campSide > 0 ? 2.7 : 0.45), (px, py) => flag(px, py, dye(0)));
      // Everybody climbs
      const spots: [number, number, Task][] = [[1, 1.1, 'walk'], [1, 2.05, 'carry'], [2, 1.75, 'climb'], [2, 0.9, 'rope'], [3, 1.3, 'climb'], [0, 1.45, 'walk'], [3, 2.2, 'rest']];
      spots.forEach(([k, a, task], i) => {
        if (k > n - 1 || (!k && hasMap)) return;
        const [chance, shift, turn] = rolls(placeAt(row, col, 30 + i), 3);
        if (chance > climbers) return;
        const spot = k === 0 ? ([x + Math.cos(a) * R * 1.02, y + Math.sin(a) * R * flat * 1.05 + 0.08] as Dot) : onTerrace(k, a + (shift - 0.5) * 0.3);
        put(spot, (px, py) => pen.at(px, py + 0.01, A, (p) => drawAnt(p, land, antOf(row, col, 2 + i, k ? earth((k - 1) / Math.max(1, n - 1), kind) : ground, task)), task === 'climb' ? -0.16 : 0, turn < 0.4, 0.032));
      });
      parts.sort((a, b) => a.y - b.y);
      for (const { draw } of parts) draw();

      // The map lies in front of every second hill
      if (hasMap) {
        const [mx, my] = [x + (own[9] - 0.5) * 0.2, y + R * flat + 0.17];
        pen.at(mx, my, 0.3, (p) => leafMap(p, land), -0.06, own[8] < 0.5, 0.036);
        for (const [dx, flip] of [[-0.35, false], [0.37, true]] as const) pen.at(mx + dx, my + 0.05, A, (p) => drawAnt(p, land, antOf(row, col, dx < 0 ? 20 : 21, ground, 'map')), 0, flip, 0.032);
        pen.at(mx + 0.02, my - 0.1, A * 0.9, (p) => drawAnt(p, land, antOf(row, col, 22, ground, 'walk')), 0.12, own[8] < 0.5, 0.034);
      }
    }
    ctx.restore();
  },
};
