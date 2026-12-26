import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'blotSize', label: 'Blot Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wetness', label: 'Wetness', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'company', label: 'Company', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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
  ball(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string | CanvasGradient, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string | CanvasGradient, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const point of points) ctx.lineTo(...point);
    });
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

// ── Wet paint ─────────

interface Paints {
  paper: string;
  line: string;
  red: string;
  blue: string;
  gold: string;
  green: string;
  plum: string;
  coral: string;
  wetness: number;
  /** Strength of a wash */
  body: number;
}

/** An uneven ring of points, as water leaves it */
function puddle(rand: Rand, x: number, y: number, rx: number, ry = rx, turn = 0): Dot[] {
  const [a, b, c, d] = rolls(rand, 4);
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  return Array.from({ length: 22 }, (_, i) => {
    const t = (i / 22) * TAU;
    const r = 1 + Math.sin(t * 2 + a * TAU) * 0.05 + Math.sin(t * 3 + b * TAU) * 0.05 + Math.sin(t * 5 + c * TAU) * 0.035 + Math.sin(t * 9 + d * TAU) * 0.018;
    const [u, v] = [Math.cos(t) * rx * r, Math.sin(t) * ry * r];
    return [x + u * cos - v * sin, y + u * sin + v * cos] as Dot;
  });
}

/** A soft flat blot. The paint dries darkest at its edge. */
function wash(pen: Pen, paints: Paints, color: string, dots: readonly Dot[], rand: Rand, hole?: readonly Dot[]) {
  const { ctx, pixel } = pen;
  const { paper, wetness, body } = paints;
  const own = forkRand(rand);
  const trace = (c: Ctx) => {
    traceSmooth(c, dots);
    if (hole) traceSmooth(c, [...hole].reverse());
  };
  const [cx, cy] = [dots.reduce((sum, [x]) => sum + x, 0) / dots.length, dots.reduce((sum, [, y]) => sum + y, 0) / dots.length];
  const size = Math.max(...dots.map(([x, y]) => Math.hypot(x - cx, y - cy)));
  ctx.save();
  ctx.beginPath();
  trace(ctx);
  ctx.fillStyle = withAlpha(color, body);
  ctx.fill();
  ctx.clip();
  // Pools of more and of less paint
  for (let i = 0; i < 3; i++) {
    const [a, r, s] = rolls(own, 3);
    const [x, y] = polar(size * 0.5 * r, a * TAU, cx, cy);
    ctx.fillStyle = withAlpha(i === 1 ? paper : color, 0.13);
    ctx.beginPath();
    traceSmooth(ctx, puddle(own, x, y, size * (0.3 + s * 0.3)));
    ctx.fill();
  }
  // Blooms, where a drop fell into the wet paint
  for (let i = 0; i < 4; i++) {
    const [a, r, s, there] = rolls(own, 4);
    const bloom = puddle(own, ...polar(size * (0.25 + 0.5 * r), a * TAU, cx, cy), size * (0.1 + s * 0.17));
    if (there > wetness * 1.1 || size < 0.4) continue;
    ctx.beginPath();
    traceSmooth(ctx, bloom);
    ctx.fillStyle = withAlpha(paper, 0.42);
    ctx.fill();
    ctx.lineWidth = Math.max(0.035, 1 / pixel);
    ctx.strokeStyle = withAlpha(color, 0.5);
    ctx.stroke();
  }
  ctx.beginPath();
  trace(ctx);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = withAlpha(color, 0.12);
  for (const wide of [0.6 * size * (0.4 + wetness * 0.5), 0.3 * size]) {
    ctx.lineWidth = wide;
    ctx.stroke();
  }
  ctx.strokeStyle = withAlpha(color, 0.66);
  ctx.lineWidth = Math.max(0.075, 2 / pixel);
  ctx.stroke();
  ctx.restore();
  // Drops around it
  for (let i = 0; i < 6; i++) {
    const [a, r, s] = rolls(own, 3);
    if (i > 1 + wetness * 5 || size < 0.4) continue;
    const [x, y] = polar(size * (1.08 + r * 0.25), a * TAU, cx, cy);
    ctx.fillStyle = withAlpha(color, body + 0.1);
    ctx.beginPath();
    ctx.ellipse(x, y, 0.03 + s * 0.05, 0.03 + s * 0.04, a, 0, TAU);
    ctx.fill();
  }
}

/** Thin sure lines of a pen */
class Nib {
  constructor(readonly pen: Pen, readonly color: string, readonly wide = 0.034) {}
  run(...dots: Dot[]) {
    this.pen.stroke(this.color, this.wide, (c) => traceSmooth(c, dots, false));
  }
  edge(...dots: Dot[]) {
    this.pen.line(this.color, this.wide, ...dots);
  }
  loop(x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.pen.stroke(this.color, this.wide, (c) => c.ellipse(x, y, rx, ry, turn, 0, TAU));
  }
  bow(x: number, y: number, r: number, from: number, to: number) {
    this.pen.arc(this.color, this.wide, x, y, r, from, to);
  }
  dot(x: number, y: number, r = 0.045) {
    this.pen.disc(this.color, x, y, r, r * 1.15);
  }
  /** Eyes and a mouth */
  face(x: number, y: number, size: number, mood: 'smile' | 'shut' | 'open' | 'laugh' = 'smile') {
    for (const s of [-1, 1]) {
      if (mood === 'shut' || mood === 'laugh') this.bow(x + s * size, y, size * 0.36, mood === 'shut' ? 0.2 : Math.PI + 0.2, mood === 'shut' ? Math.PI - 0.2 : TAU - 0.2);
      else this.dot(x + s * size, y, 0.045);
    }
    if (mood === 'open') this.loop(x, y + size * 0.9, size * 0.2, size * 0.28);
    else this.bow(x, y + size * 0.42, size * 0.55, 0.3, Math.PI - 0.3);
  }
  fork(x: number, y: number, turn: number) {
    this.pen.at(x, y, 1, (p) => {
      const n = new Nib(p, this.color, this.wide);
      n.edge([0, 0.34], [0, -0.12]);
      n.run([-0.1, -0.36], [-0.1, -0.18], [0, -0.11], [0.1, -0.18], [0.1, -0.36]);
      n.edge([0, -0.12], [0, -0.36]);
    }, turn);
  }
}

// ── Guests. First the blots, then the lines that find somebody in them ─────────

interface Guest {
  blots: (pen: Pen, paints: Paints, rand: Rand) => void;
  lines: (nib: Nib, paints: Paints) => void;
}

const GUESTS: readonly Guest[] = [
  {
    // A frog with a fork
    blots: (pen, paints, rand) => wash(pen, paints, paints.green, puddle(rand, 0, 0.12, 1.02, 0.8), rand),
    lines: (n) => {
      for (const s of [-1, 1]) {
        n.run([s * 0.68, -0.44], [s * 0.72, -0.86], [s * 0.42, -0.98], [s * 0.2, -0.68]);
        n.loop(s * 0.47, -0.72, 0.14);
        n.dot(s * 0.45, -0.7, 0.06);
        n.run([s * 0.92, 0.3], [s * 1.18, 0.7], [s * 0.7, 0.98], [s * 1.1, 1.06]);
        n.edge([s * 0.7, 0.98], [s * 0.96, 1.16]);
      }
      n.run([-0.66, -0.12], [-0.3, 0.12], [0.3, 0.12], [0.66, -0.12]);
      n.run([-0.76, -0.2], [-0.66, -0.12], [-0.6, -0.02]);
      n.run([0.6, 0.36], [0.92, 0.2], [1.1, -0.16]);
      n.fork(1.12, -0.4, 0.14);
      n.run([-0.34, 0.5], [0, 0.62], [0.34, 0.5]);
      n.edge([-0.3, 0.12], [-0.34, 0.44], [0, 0.32], [0.3, 0.44], [0.3, 0.12]);
    },
  },
  {
    // The aunt
    blots: (pen, paints, rand) => {
      wash(pen, paints, paints.red, puddle(rand, 0, 0.2, 0.9, 0.94), rand);
      wash(pen, paints, paints.coral, puddle(rand, 0.05, -0.92, 0.42, 0.44), rand);
    },
    lines: (n) => {
      n.run([-0.36, -0.86], [-0.5, -1.2], [0.0, -1.44], [0.5, -1.2], [0.44, -0.8]);
      n.run([-0.14, -1.42], [-0.1, -1.7], [0.24, -1.7], [0.24, -1.4]);
      for (const s of [-1, 1]) n.loop(0.05 + s * 0.17, -0.94, 0.13);
      n.edge([0.02, -0.95], [0.08, -0.95]);
      for (const s of [-1, 1]) n.dot(0.05 + s * 0.17, -0.92, 0.035);
      n.bow(0.06, -0.78, 0.13, 0.2, Math.PI - 0.2);
      for (let i = 0; i < 7; i++) n.loop(-0.3 + i * 0.11, -0.42 + Math.sin((i / 6) * Math.PI) * 0.16, 0.05);
      n.run([-0.7, -0.26], [-1.12, 0.1], [-0.74, 0.4]);
      n.run([0.68, -0.24], [1.0, 0.0], [1.06, -0.36]);
      n.run([0.92, -0.62], [0.94, -0.4], [1.2, -0.4], [1.24, -0.62]);
      n.edge([0.9, -0.62], [1.26, -0.62]);
      n.run([-0.72, 0.68], [-0.36, 0.8], [0, 0.68], [0.36, 0.8], [0.72, 0.68]);
      for (const s of [-1, 1]) n.edge([s * 0.26, 1.1], [s * 0.28, 1.36], [s * 0.44, 1.38]);
      n.edge([-1.0, 0.42], [-0.62, 0.42], [-0.56, 0.74], [-1.06, 0.74], [-1.0, 0.42]);
    },
  },
  {
    // A drip is his neck
    blots: (pen, paints, rand) => {
      const [a, b] = rolls(rand, 2);
      wash(pen, paints, paints.gold, [[0.4, -1.34], [0.72, -1.5], [1.04, -1.36], [1.0, -1.12], [0.72, -1.04], [0.62, -0.7], [0.6 + a * 0.04, -0.2], [0.7, 0.16], [0.6, 0.62], [0.1, 0.72], [-0.5, 0.66], [-0.86, 0.36], [-0.72, -0.06], [-0.2, -0.16], [0.24, -0.16], [0.36 + b * 0.04, -0.6], [0.38, -1.0]], rand);
    },
    lines: (n) => {
      for (const [x, d] of [[-0.6, -0.06], [-0.3, 0.02], [0.24, 0], [0.5, 0.06]]) n.edge([x, 0.62], [x + d, 1.36], [x + d + 0.12, 1.36]);
      for (const x of [0.46, 0.64]) {
        n.edge([x, -1.42], [x - 0.04, -1.68]);
        n.loop(x - 0.04, -1.73, 0.05);
      }
      n.dot(0.68, -1.32);
      n.run([1.0, -1.18], [0.86, -1.14], [0.76, -1.18]);
      n.run([0.4, -1.4], [0.2, -1.5], [0.24, -1.3], [0.42, -1.28]);
      for (const [x, y] of [[0.5, -0.9], [0.46, -0.5], [0.5, -0.1], [0.3, 0.2], [-0.06, 0.12], [-0.4, 0.2], [-0.16, 0.46], [0.24, 0.5]]) n.edge([x - 0.09, y - 0.03], [x, y - 0.1], [x + 0.09, y - 0.02], [x + 0.03, y + 0.09], [x - 0.07, y + 0.07], [x - 0.09, y - 0.03]);
      n.run([-0.84, 0.2], [-1.08, 0.36], [-1.04, 0.7]);
      n.run([1.06, -1.22], [1.24, -1.28], [1.32, -1.16]);
      n.loop(1.32, -1.06, 0.1, 0.07);
    },
  },
  {
    // Two blots have run together and are a couple now
    blots: (pen, paints, rand) => {
      wash(pen, paints, paints.blue, puddle(rand, -0.46, 0.08, 0.72, 0.98), rand);
      wash(pen, paints, paints.coral, puddle(rand, 0.48, 0.16, 0.7, 0.9), rand);
    },
    lines: (n) => {
      n.face(-0.5, -0.36, 0.17, 'laugh');
      n.face(0.52, -0.28, 0.17, 'shut');
      n.edge([-0.94, -0.78], [-0.1, -0.86]);
      n.run([-0.78, -0.82], [-0.8, -1.24], [-0.32, -1.3], [-0.26, -0.88]);
      n.run([0.2, -0.62], [0.56, -0.86], [0.92, -0.56]);
      for (const s of [-1, 1]) n.run([0.76, -0.8], [0.76 + s * 0.22, -1.0], [0.76 + s * 0.24, -0.74], [0.76, -0.8]);
      n.run([-0.34, 0.16], [0, 0.34], [0.3, 0.2]);
      n.edge([-0.66, 0.0], [-0.42, 0.12], [-0.42, -0.02], [-0.66, 0.12], [-0.66, 0.0]);
      for (const x of [-0.7, -0.28, 0.32, 0.68]) n.edge([x, 0.98], [x, 1.22], [x + 0.14, 1.24]);
      n.run([0.0, -1.12], [-0.2, -1.32], [-0.06, -1.5], [0.02, -1.36], [0.12, -1.5], [0.24, -1.3], [0.0, -1.12]);
      n.run([1.08, 0.1], [1.3, -0.1], [1.26, -0.36]);
      n.run([1.12, -0.36], [1.26, -0.24], [1.4, -0.36], [1.26, -0.62], [1.12, -0.36]);
    },
  },
  {
    // The clean spot is the moon
    blots: (pen, paints, rand) => wash(pen, paints, paints.blue, puddle(rand, 0, 0, 1.36, 1.16), rand, puddle(rand, 0.32, -0.3, 0.5, 0.5)),
    lines: (n) => {
      n.face(0.32, -0.32, 0.17, 'shut');
      n.run([-0.2, -0.52], [0.06, -1.0], [0.66, -0.74]);
      n.run([0.06, -1.0], [0.36, -1.24], [0.62, -1.06]);
      n.loop(0.68, -1.02, 0.07);
      n.edge([-1.1, 0.5], [1.0, 0.46]);
      for (const [x, s] of [[-0.72, 1], [-0.3, 0.8]]) {
        n.run([x - 0.16 * s, 0.48], [x - 0.2 * s, 0.1], [x - 0.15 * s, -0.12], [x, -0.04], [x + 0.15 * s, -0.12], [x + 0.2 * s, 0.1], [x + 0.16 * s, 0.48]);
        for (const k of [-1, 1]) n.loop(x + k * 0.075 * s, 0.08, 0.06 * s);
        n.edge([x - 0.03, 0.17], [x, 0.23], [x + 0.03, 0.17]);
      }
      for (const [x, y] of [[-0.9, -0.42], [-0.4, -0.76], [0.96, 0.12], [0.5, 0.76]]) n.dot(x, y, 0.03);
    },
  },
  {
    // An elephant pours the tea
    blots: (pen, paints, rand) => {
      wash(pen, paints, paints.plum, puddle(rand, -0.3, 0.12, 0.98, 0.82), rand);
      wash(pen, paints, paints.gold, puddle(rand, 1.14, 0.72, 0.3, 0.24), rand);
    },
    lines: (n) => {
      n.run([0.0, -0.5], [0.46, -0.62], [0.78, -0.2], [0.86, 0.24], [1.14, 0.28], [1.22, 0.02]);
      n.run([0.36, 0.1], [0.56, 0.36], [0.86, 0.52], [1.3, 0.44], [1.4, 0.04]);
      n.run([-0.06, -0.44], [-0.62, -0.52], [-0.66, 0.1], [-0.2, 0.3], [0.04, 0.04]);
      n.dot(0.3, -0.24);
      n.run([0.24, -0.42], [0.34, -0.46], [0.42, -0.4]);
      n.run([0.42, 0.24], [0.6, 0.12], [0.62, 0.02]);
      for (const x of [-1.0, -0.62, -0.14, 0.18]) n.edge([x, 0.76], [x, 1.16], [x + 0.26, 1.16], [x + 0.26, 0.8]);
      n.run([-1.24, 0.0], [-1.46, 0.2], [-1.42, 0.46]);
      n.run([0.96, 0.56], [0.98, 0.86], [1.3, 0.86], [1.32, 0.56]);
      n.edge([0.92, 0.56], [1.36, 0.56]);
      n.run([1.32, 0.62], [1.48, 0.66], [1.3, 0.78]);
    },
  },
  {
    // A hedgehog made of splashes
    blots: (pen, paints, rand) => wash(pen, paints, paints.coral, puddle(rand, -0.1, 0.16, 1.0, 0.72), rand),
    lines: (n) => {
      for (let i = 0; i < 15; i++) {
        const a = Math.PI * (0.94 + i * 0.05);
        n.edge(polar(0.7, a, -0.24, 0.3), polar(i % 2 ? 1.04 : 1.2, a - 0.04, -0.24, 0.3));
      }
      for (const [x, y] of [[-0.6, 0.0], [-0.3, -0.16], [0.02, -0.1], [-0.46, 0.3], [-0.14, 0.16]]) n.edge([x, y], [x - 0.1, y - 0.16]);
      n.run([0.4, -0.16], [0.7, 0.02], [1.1, 0.3], [0.8, 0.5], [0.4, 0.6]);
      n.dot(1.1, 0.28, 0.075);
      n.dot(0.66, 0.14);
      n.run([0.92, 0.44], [0.78, 0.44], [0.7, 0.36]);
      for (const x of [-0.6, 0.3]) n.run([x, 0.84], [x + 0.02, 1.02], [x + 0.2, 1.02]);
      n.run([0.4, -0.16], [0.36, -0.4], [0.58, -0.36], [0.56, -0.1]);
    },
  },
  {
    // A cat, full already
    blots: (pen, paints, rand) => {
      wash(pen, paints, paints.plum, puddle(rand, -0.16, 0.3, 1.04, 0.62), rand);
      wash(pen, paints, paints.plum, puddle(rand, 0.68, -0.1, 0.46, 0.42), rand);
    },
    lines: (n) => {
      n.run([0.32, -0.24], [0.28, -0.72], [0.56, -0.48], [0.82, -0.48], [1.08, -0.72], [1.06, -0.2]);
      n.face(0.68, -0.12, 0.18, 'shut');
      for (const s of [-1, 1]) for (const y of [0.02, 0.12]) n.edge([0.68 + s * 0.24, y], [0.68 + s * 0.62, y - 0.05]);
      n.run([-1.0, 0.5], [-1.3, 0.16], [-1.06, -0.3], [-1.24, -0.5]);
      for (const x of [-0.7, -0.4, -0.1]) n.run([x, -0.22], [x + 0.08, 0.0], [x + 0.04, 0.16]);
      n.run([0.5, 0.6], [0.8, 0.72], [1.1, 0.66]);
      n.run([-0.5, 0.86], [-0.2, 0.66], [0.1, 0.84]);
      n.bow(-0.2, 0.42, 0.2, 0.4, 2.7);
    },
  },
  {
    // Shell and all
    blots: (pen, paints, rand) => {
      wash(pen, paints, paints.gold, puddle(rand, -0.2, -0.14, 0.78, 0.74), rand);
      wash(pen, paints, paints.green, puddle(rand, 0.16, 0.74, 1.06, 0.24), rand);
    },
    lines: (n) => {
      n.run(...Array.from({ length: 19 }, (_, i) => polar(0.68 * (1 - i / 21), 1.2 - i * 0.62, -0.2, -0.12)));
      n.run([0.7, 0.62], [0.88, 0.2], [0.84, -0.2]);
      n.run([1.16, 0.7], [1.24, 0.3], [1.1, -0.04], [0.84, -0.2]);
      for (const [x, y] of [[0.86, -0.62], [1.2, -0.52]]) {
        n.edge([x === 0.86 ? 0.9 : 1.08, -0.16], [x, y]);
        n.dot(x, y - 0.03, 0.06);
      }
      n.bow(1.0, 0.1, 0.12, 0.2, 2.6);
      n.run([-0.9, 0.86], [-0.3, 0.92], [0.4, 0.88], [1.1, 0.9]);
      n.edge([-0.34, -0.92], [-0.34, -1.3], [0.02, -1.2], [-0.34, -1.08]);
    },
  },
  {
    // A girl and a balloon that was another spot
    blots: (pen, paints, rand) => {
      wash(pen, paints, paints.gold, [[-0.5, -0.24], [-0.1, -0.2], [0.3, 0.7], [0.26, 0.92], [-0.3, 0.96], [-0.86, 0.9], [-0.84, 0.62]], rand);
      wash(pen, paints, paints.red, puddle(rand, 0.72, -0.86, 0.5, 0.56), rand);
      // Her face stays clean
      pen.ctx.fillStyle = paints.paper;
      pen.ctx.beginPath();
      pen.ctx.arc(-0.3, -0.56, 0.32, 0, TAU);
      pen.ctx.fill();
    },
    lines: (n) => {
      n.loop(-0.3, -0.56, 0.33);
      n.face(-0.28, -0.58, 0.13, 'laugh');
      n.run([-0.62, -0.5], [-0.66, -0.94], [-0.2, -0.98], [0.04, -0.66]);
      for (const s of [-1, 1]) n.run([-0.3 + s * 0.32, -0.7], [-0.3 + s * 0.56, -0.86], [-0.3 + s * 0.6, -0.56]);
      n.run([-0.08, -0.1], [0.2, 0.06], [0.5, -0.12]);
      n.run([-0.5, -0.06], [-0.86, 0.14], [-1.02, 0.02]);
      n.run([0.72, -0.3], [0.62, -0.06], [0.5, -0.12], [0.56, 0.3]);
      n.edge([0.64, -0.24], [0.72, -0.31], [0.8, -0.24], [0.64, -0.24]);
      for (const x of [-0.46, -0.1]) n.edge([x, 0.94], [x, 1.3], [x + 0.16, 1.32]);
      for (const [x, y] of [[-0.44, 0.3], [-0.1, 0.44], [-0.5, 0.66], [0.06, 0.74], [-0.24, 0.14]]) n.loop(x, y, 0.05);
      n.bow(0.62, -1.0, 0.24, Math.PI, Math.PI * 1.5);
    },
  },
  {
    // The bear has brought honey
    blots: (pen, paints, rand) => {
      wash(pen, paints, paints.coral, puddle(rand, 0, 0.36, 0.86, 0.84), rand);
      wash(pen, paints, paints.coral, puddle(rand, -0.02, -0.72, 0.58, 0.5), rand);
      wash(pen, paints, paints.gold, puddle(rand, 0.86, 0.4, 0.32, 0.34), rand);
    },
    lines: (n) => {
      for (const s of [-1, 1]) n.bow(s * 0.44, -1.1, 0.19, Math.PI * (s < 0 ? 0.7 : 1.0), Math.PI * (s < 0 ? 2.0 : 2.3));
      for (const s of [-1, 1]) n.dot(s * 0.19, -0.8);
      n.loop(0, -0.56, 0.25, 0.18);
      n.dot(0, -0.64, 0.07);
      n.run([-0.1, -0.5], [0, -0.46], [0.1, -0.5]);
      n.loop(0, 0.46, 0.42, 0.46);
      n.run([0.5, -0.1], [0.8, 0.0], [0.86, 0.2]);
      n.run([-0.6, -0.04], [-1.0, 0.24], [-0.8, 0.54]);
      n.edge([0.62, 0.22], [1.1, 0.22], [1.16, 0.6], [1.04, 0.74], [0.68, 0.74], [0.56, 0.6], [0.62, 0.22]);
      n.run([0.7, 0.24], [0.72, 0.42], [0.8, 0.26], [0.9, 0.5], [0.96, 0.24]);
      for (const s of [-1, 1]) n.loop(s * 0.46, 1.12, 0.22, 0.15);
    },
  },
  {
    // The uncle dances
    blots: (pen, paints, rand) => {
      wash(pen, paints, paints.green, puddle(rand, 0, 0.0, 0.52, 0.78, 0.2), rand);
      wash(pen, paints, paints.coral, puddle(rand, 0.26, -0.98, 0.32, 0.34), rand);
    },
    lines: (n) => {
      n.face(0.28, -1.0, 0.12, 'laugh');
      n.run([0.04, -0.82], [0.16, -0.6], [0.4, -0.64], [0.52, -0.84]);
      n.edge([-0.12, -1.2], [0.64, -1.32]);
      n.run([0.06, -1.24], [0.02, -1.6], [0.36, -1.66], [0.44, -1.3]);
      n.run([0.44, -0.5], [0.86, -0.76], [1.02, -1.14]);
      n.run([-0.3, -0.42], [-0.78, -0.3], [-0.86, -0.74]);
      n.run([-0.16, 0.74], [-0.56, 1.0], [-0.44, 1.34], [-0.64, 1.36]);
      n.run([0.16, 0.76], [0.56, 0.96], [0.94, 0.8], [1.02, 0.98]);
      for (const y of [-0.3, -0.04, 0.22]) n.loop(0.04 - y * 0.2, y, 0.045);
      n.run([-0.42, 0.42], [0, 0.54], [0.36, 0.4]);
      n.fork(1.1, -1.38, 0.2);
    },
  },
];

const FOODS: readonly Guest[] = [
  {
    // Melon
    blots: (pen, paints, rand) => {
      wash(pen, paints, paints.red, [[-0.62, -0.18], [0, -0.24], [0.62, -0.18], [0.4, 0.24], [0, 0.4], [-0.4, 0.24]], rand);
      wash(pen, paints, paints.green, [[-0.7, -0.1], [-0.56, -0.12], [-0.34, 0.26], [0, 0.38], [0.34, 0.26], [0.56, -0.12], [0.7, -0.1], [0.44, 0.4], [0, 0.56], [-0.44, 0.4]], rand);
    },
    lines: (n) => {
      n.edge([-0.68, -0.2], [0.68, -0.2]);
      n.run([-0.68, -0.2], [-0.46, 0.34], [0, 0.54], [0.46, 0.34], [0.68, -0.2]);
      for (const [x, y] of [[-0.3, -0.02], [0, 0.0], [0.3, -0.02], [-0.16, 0.2], [0.16, 0.2]]) n.edge([x, y - 0.04], [x, y + 0.05]);
    },
  },
  {
    // Cake
    blots: (pen, paints, rand) => wash(pen, paints, paints.coral, puddle(rand, 0, 0.1, 0.62, 0.42), rand),
    lines: (n) => {
      n.edge([-0.5, 0.4], [-0.5, -0.1], [0.5, -0.1], [0.5, 0.4], [-0.5, 0.4]);
      n.run([-0.5, 0.0], [-0.38, 0.12], [-0.24, 0], [-0.1, 0.14], [0.06, 0], [0.22, 0.12], [0.36, 0], [0.5, 0.08]);
      for (const x of [-0.26, 0, 0.26]) {
        n.edge([x, -0.12], [x, -0.34]);
        n.run([x, -0.38], [x - 0.05, -0.48], [x, -0.58], [x + 0.05, -0.48], [x, -0.38]);
      }
      n.edge([-0.66, 0.44], [0.66, 0.44]);
    },
  },
  {
    // Teapot
    blots: (pen, paints, rand) => wash(pen, paints, paints.blue, puddle(rand, 0, 0.08, 0.52, 0.44), rand),
    lines: (n) => {
      n.run([-0.3, -0.28], [0, -0.4], [0.3, -0.28]);
      n.loop(0, -0.46, 0.06);
      n.run([0.42, 0.14], [0.66, 0.02], [0.7, -0.24], [0.84, -0.26]);
      n.run([-0.42, -0.14], [-0.76, -0.2], [-0.72, 0.2], [-0.42, 0.26]);
      n.edge([-0.24, 0.5], [0.24, 0.5]);
      for (let i = 0; i < 5; i++) n.loop(...polar(0.12, i * (TAU / 5), 0, 0.08), 0.06);
      n.run([0.9, -0.4], [0.84, -0.52], [0.94, -0.62]);
    },
  },
  {
    // Cherries
    blots: (pen, paints, rand) => {
      wash(pen, paints, paints.red, puddle(rand, -0.26, 0.24, 0.27, 0.27), rand);
      wash(pen, paints, paints.red, puddle(rand, 0.28, 0.3, 0.27, 0.27), rand);
    },
    lines: (n) => {
      n.run([-0.24, 0.04], [-0.1, -0.26], [0.1, -0.48]);
      n.run([0.28, 0.08], [0.24, -0.2], [0.1, -0.48]);
      n.run([0.1, -0.48], [0.34, -0.62], [0.58, -0.44], [0.3, -0.36], [0.1, -0.48]);
      for (const x of [-0.34, 0.2]) n.bow(x, 0.2, 0.1, Math.PI, Math.PI * 1.5);
    },
  },
  {
    // Ice for someone
    blots: (pen, paints, rand) => {
      wash(pen, paints, paints.plum, puddle(rand, -0.02, -0.24, 0.34, 0.32), rand);
      wash(pen, paints, paints.gold, [[-0.28, 0.02], [0.28, 0.02], [0.04, 0.64], [-0.04, 0.64]], rand);
    },
    lines: (n) => {
      n.edge([-0.28, 0.02], [0.28, 0.02], [0, 0.66], [-0.28, 0.02]);
      n.edge([-0.14, 0.04], [0.09, 0.44]);
      n.edge([0.14, 0.04], [-0.09, 0.44]);
      n.run([-0.32, 0.02], [-0.38, -0.36], [0, -0.58], [0.36, -0.34], [0.32, 0.02]);
      n.loop(0.04, -0.64, 0.07);
    },
  },
  {
    // The basket
    blots: (pen, paints, rand) => wash(pen, paints, paints.gold, puddle(rand, 0, 0.16, 0.6, 0.38), rand),
    lines: (n) => {
      n.edge([-0.58, -0.08], [0.58, -0.08], [0.46, 0.48], [-0.46, 0.48], [-0.58, -0.08]);
      n.run([-0.44, -0.08], [-0.3, -0.58], [0.3, -0.58], [0.44, -0.08]);
      for (const y of [0.1, 0.28]) n.edge([-0.54, y], [0.54, y]);
      for (const x of [-0.3, -0.1, 0.1, 0.3]) n.edge([x, -0.08], [x * 0.86, 0.48]);
      n.run([-0.3, -0.1], [-0.2, -0.3], [0.0, -0.1]);
    },
  },
];

/** Gives neighbours different scenes. A place decides after those near it that have a lower number, so the choice stays local. */
function spread(places: readonly { x: number; y: number; order: number }[], count: number, reach: number): number[] {
  const kinds = places.map(() => -1);
  const queue = places.map((_, i) => i).sort((a, b) => places[a].order - places[b].order);
  for (const i of queue) {
    const cost = Array.from({ length: count }, (_, kind) => ((kind * 0.618 + places[i].order * 977) % 1) * 0.02);
    places.forEach((other, k) => {
      const far = Math.hypot(other.x - places[i].x, other.y - places[i].y) / reach;
      if (kinds[k] >= 0 && far < 1) cost[kinds[k]] += 1.2 - far;
    });
    kinds[i] = cost.indexOf(Math.min(...cost));
  }
  return kinds;
}

// scheme-mode: semantic — bg is the paper, foregrounds are the paints
export const watercolourPicnicBlots: PatternGenerator = {
  name: 'watercolour-picnic-blots',
  displayName: 'Watercolour Picnic Blots',
  description:
    'Wet blots of paint that a few pen lines turned into a picnic: a green one is a frog with a fork, a red one an aunt, a drip is the neck of a giraffe, two that ran together are a couple, and a clean spot is the moon.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const blotSize = getParam(options, paramDefs, 'blotSize');
    const wetness = getParam(options, paramDefs, 'wetness');
    const company = getParam(options, paramDefs, 'company');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.112, 21) * blotSize;
    const [paperRoll] = rolls(forkRand(rand), 1);
    const paper = night ? toned(look, bg, 0.05 + paperRoll * 0.04) : lerpColor(toned(look, bg, 0.96), pale, 0.5);
    const paint = (hue: number, level: number, after: number, step: number) => (single ? toned(look, look.brights[0], night ? 0.5 + step * 0.4 : 0.14 + step * 0.5) : near(look, hue, night ? after : level));
    const paints: Paints = {
      paper,
      line: toned(look, night ? pale : ink, night ? 0.97 : 0.04),
      red: paint(4, 0.46, 0.6, 0.4),
      blue: paint(212, 0.38, 0.56, 0),
      gold: paint(45, 0.72, 0.78, 1),
      green: paint(145, 0.46, 0.6, 0.6),
      plum: paint(305, 0.42, 0.58, 0.2),
      coral: paint(18, 0.6, 0.7, 0.8),
      wetness,
      body: night ? 0.46 : 0.58,
    };
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, width, height);

    // Guests outside the picture have a say in who sits inside, so they are placed too
    const beyond = 14 * unit;
    const [wide, high] = [width + beyond * 2, height + beyond * 2];
    const items = tossLayout(rand, {
      width: wide,
      height: high,
      granularity: Math.min(wide, high) / (unit * 10),
      gap: 0.006,
      tiers: [{ radius: 0.142, jitter: 0.05 }, { radius: 0.066, jitter: 0.08 }, { radius: 0.022, jitter: 0.4, fill: 0.5 }],
    }).map((item) => ({ item, x: item.x - beyond, y: item.y - beyond, order: item.rand() }));
    const seen = (x: number, y: number) => Math.abs(x - width / 2) < width / 2 + unit * 2 && Math.abs(y - height / 2) < height / 2 + unit * 2;
    const root = new Pen(ctx, look, 1, 0.022);

    for (const [tier, scenes, reach] of [[0, GUESTS, 7], [1, FOODS, 5]] as const) {
      const places = items.filter(({ item }) => item.tier === tier);
      const kinds = spread(places, scenes.length, reach * unit);
      places.forEach(({ item, x, y }, i) => {
        if (!seen(x, y)) return;
        const life = forkRand(item.rand);
        const [there, tilt, mirror] = rolls(item.rand, 3);
        const scene = scenes[kinds[i]];
        const size = (item.r / unit) * (tier ? 1.22 : 0.7);
        root.at(x, y, unit * size, (p) => {
          scene.blots(p, paints, life);
          // Without its lines a blot is only a blot
          if (there < company) scene.lines(new Nib(p, paints.line, tier ? 0.032 / size : 0.036), paints);
        }, (tilt - 0.5) * 0.24, mirror < 0.5);
      });
    }
    // Splashes are crumbs, and some of them have wings
    const drawn = items.filter(({ item }) => item.tier < 2);
    for (const { item, x, y } of items) {
      if (item.tier !== 2 || !seen(x, y)) continue;
      // Hats, horns and long necks stick out of their blot
      if (drawn.some((one) => Math.hypot(one.x - x, one.y - y) < one.item.r * (one.item.tier ? 1.35 : 1.14) + item.r)) continue;
      const life = forkRand(item.rand);
      const [kind, tint, there, turn] = rolls(item.rand, 4);
      const color = pick([paints.red, paints.blue, paints.gold, paints.green, paints.plum, paints.coral], tint);
      const r = (item.r / unit) * 0.8;
      root.at(x, y, unit, (p) => {
        wash(p, paints, color, puddle(life, 0, 0, r, r * 0.86), life);
        if (kind > 0.6 || there > company) return;
        const n = new Nib(p, paints.line, 0.03);
        n.edge([r * 0.8, -r * 0.3], [r * 1.5, -r * 0.1], [r * 0.86, r * 0.16]);
        n.dot(r * 0.4, -r * 0.3, 0.028);
        n.run([-r * 0.5, -r * 0.1], [0, r * 0.36], [r * 0.2, -r * 0.1]);
        for (const dx of [-0.2, 0.2]) n.edge([r * dx, r * 0.8], [r * dx, r * 1.5], [r * (dx + 0.3), r * 1.5]);
        n.edge([-r * 0.9, 0], [-r * 1.5, -r * 0.3]);
      }, 0, turn < 0.5);
    }
  },
};
