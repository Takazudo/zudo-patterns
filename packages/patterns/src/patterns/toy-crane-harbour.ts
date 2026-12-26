import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'toySize', label: 'Toy Size', min: 0.85, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cranes', label: 'Cranes', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cargo', label: 'Cargo', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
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

const heartAt = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
};

const starAt = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) {
    const [a, b] = polar(i % 2 ? r * inner : r, (i / points) * Math.PI + turn, x, y);
    if (i) c.lineTo(a, b);
    else c.moveTo(a, b);
  }
  c.closePath();
};

// ── Animal heads, seen from the front. The head has a radius of one. ─────────

type AnimalKind = 'cat' | 'dog' | 'bear' | 'rabbit' | 'fox' | 'pig' | 'mouse' | 'lion' | 'tiger' | 'frog' | 'owl' | 'sheep' | 'duck' | 'goat' | 'raccoon' | 'elephant' | 'poodle' | 'hedgehog' | 'cow' | 'penguin';

interface Animal {
  kind: AnimalKind;
  coat: string;
  /** Ears, stripes, manes, masks, beaks */
  mark: string;
  /** Muzzle and cheeks */
  belly: string;
}

function animalEyes(pen: Pen, color: string, x: number, y: number, gap: number, mood: Mood, size = 1) {
  for (const s of [-1, 1]) {
    if (mood === 'shut' || mood === 'laugh') pen.arc(color, 0.11, x + s * gap, y + 0.07, 0.16 * size, Math.PI + 0.1, TAU - 0.1);
    else if (mood === 'sleep') pen.arc(color, 0.11, x + s * gap, y - 0.06, 0.16 * size, 0.1, Math.PI - 0.1);
    else pen.disc(color, x + s * gap, y, 0.115 * size, 0.155 * size);
  }
}

function animalHead(pen: Pen, { kind, coat, mark, belly }: Animal, face: number, mood: Mood = 'smile') {
  const { look } = pen;
  const x = face * 0.2;
  const dark = (on: string) => distinct(on, [look.ink, look.pale], 90);
  const pink = lerpColor(near(look, 350, 0.66), belly, 0.25);
  const pair = (draw: (side: number) => void) => [-1, 1].forEach(draw);
  const mouth = (y: number, wide: number, on: string) => {
    const color = dark(on);
    if (mood === 'laugh' || mood === 'open') {
      pen.form(color, (c) => {
        c.moveTo(x - wide, y);
        c.quadraticCurveTo(x, y + 0.1, x + wide, y);
        c.quadraticCurveTo(x, y + wide * 2.4, x - wide, y);
      }, 0);
      pen.disc(pink, x, y + wide * 0.86, wide * 0.4, wide * 0.24);
    } else pair((s) => pen.arc(color, 0.075, x + s * wide * 0.5, y, wide * 0.5, 0.15, Math.PI - 0.15));
  };
  const snout = (y: number, rx: number, ry: number, nose = dark(belly), gap = 0.36) => {
    pen.disc(belly, x, y, rx, ry);
    pen.disc(nose, x, y - ry * 0.42, 0.17, 0.12);
    mouth(y + ry * 0.12, 0.24, belly);
    animalEyes(pen, dark(coat), x, -0.1, gap, mood);
  };
  const pointed = (wide: number, high: number, inner: string) => pair((s) => {
    pen.poly(coat, [[s * 0.95, -0.2], [s * wide, -high], [s * 0.16, -0.78]]);
    pen.facet(inner, [s * 0.8, -0.5], [s * (wide - 0.06), -high + 0.3], [s * 0.4, -0.78]);
  });
  const round = (r: number, far: number, inner: string) => pair((s) => {
    pen.ball(coat, s * far, -0.7, r);
    pen.disc(inner, s * far, -0.68, r * 0.56);
  });
  if (kind === 'cat' || kind === 'tiger') {
    if (kind === 'cat') pointed(0.86, 1.4, pink);
    else round(0.36, 0.72, belly);
    pen.ball(coat, 0, 0, 1.06, 0.92);
    for (const k of [-1, 0, 1]) pen.poly(mark, [[k * 0.26 - 0.09, -0.86], [k * 0.26 + 0.09, -0.86], [k * 0.2, -0.46]], 0);
    pair((s) => [0.02, 0.32].forEach((y) => pen.facet(mark, [s * 1.03, y - 0.1], [s * 1, y + 0.1], [s * 0.66, y + 0.02])));
    snout(0.36, 0.48, 0.34, pink);
  } else if (kind === 'dog') {
    pen.ball(coat, 0, 0, 0.98, 0.96);
    pen.disc(mark, 0.4, -0.18, 0.36, 0.42);
    snout(0.38, 0.52, 0.42);
    pair((s) => pen.blob(mark, [[s * 0.56, -0.84], [s * 1.06, -0.66], [s * 1.3, 0.1], [s * 1.06, 0.58], [s * 0.84, 0.1]]));
  } else if (kind === 'bear' || kind === 'mouse') {
    if (kind === 'bear') round(0.36, 0.72, belly);
    else round(0.62, 0.92, pink);
    pen.ball(coat, 0, 0, 1, 0.94);
    snout(0.34, 0.46, 0.38, kind === 'mouse' ? pink : undefined);
    if (kind === 'mouse') pair((s) => [0, 1].forEach((k) => pen.line(dark(coat), 0.04, [x + s * 0.5, 0.28 + k * 0.12], [x + s * 1.06, 0.16 + k * 0.26])));
  } else if (kind === 'rabbit') {
    pair((s) => pen.at(s * 0.4, -0.8, 1, (p) => {
      p.ball(coat, 0, -0.56, 0.27, 0.82);
      p.disc(pink, 0, -0.5, 0.13, 0.58);
    }, s * 0.16));
    pen.ball(coat, 0, 0, 0.94, 0.92);
    snout(0.34, 0.42, 0.32, pink);
    pen.flat(look.pale, x - 0.1, 0.5, 0.2, 0.18, 0.04);
  } else if (kind === 'fox') {
    pointed(0.92, 1.42, look.ink);
    pen.blob(coat, [[0, -0.86], [0.76, -0.62], [1.12, 0.06], [0.62, 0.56], [0, 0.96], [-0.62, 0.56], [-1.12, 0.06], [-0.76, -0.62]]);
    pair((s) => pen.blob(belly, [[s * 1.02, 0.1], [s * 0.6, 0.12], [x + s * 0.12, 0.5], [x, 0.9], [s * 0.58, 0.54]], 0));
    pen.disc(look.ink, x, 0.72, 0.17, 0.14);
    animalEyes(pen, dark(coat), x, -0.02, 0.38, mood);
  } else if (kind === 'pig') {
    pair((s) => pen.poly(mark, [[s * 0.9, -0.4], [s * 0.98, -1.12], [s * 0.3, -0.82]]));
    pen.ball(coat, 0, 0, 1.02, 0.94);
    pen.ball(mark, x, 0.24, 0.4, 0.29, 0, 0.06);
    pair((s) => pen.disc(dark(mark), x + s * 0.14, 0.24, 0.07, 0.11));
    mouth(0.6, 0.2, coat);
    animalEyes(pen, dark(coat), x, -0.18, 0.42, mood);
  } else if (kind === 'lion' || kind === 'hedgehog') {
    const n = kind === 'lion' ? 12 : 17;
    if (kind === 'lion') {
      for (let i = 0; i < n; i++) pen.ball(mark, ...polar(1.14, (i / n) * TAU), 0.42);
      pen.disc(mark, 0, 0, 1.2);
      round(0.3, 0.7, belly);
    } else pen.poly(mark, Array.from({ length: n * 2 }, (_, i) => polar(i % 2 ? 1.02 : 1.46, (i / n) * Math.PI, 0, -0.08)));
    pen.ball(coat, 0, 0.08, 0.9, 0.86);
    snout(0.4, 0.42, 0.34);
  } else if (kind === 'frog') {
    pair((s) => {
      pen.ball(coat, s * 0.52, -0.66, 0.4);
      if (mood === 'laugh' || mood === 'shut' || mood === 'sleep') pen.arc(dark(coat), 0.1, s * 0.52, -0.62, 0.2, mood === 'sleep' ? 0 : Math.PI, mood === 'sleep' ? Math.PI : TAU);
      else {
        pen.disc(belly, s * 0.52, -0.7, 0.27);
        pen.disc(dark(belly), s * 0.52 + x * 0.4, -0.7, 0.13, 0.17);
      }
    });
    pen.ball(coat, 0, 0.1, 1.14, 0.8);
    pen.disc(belly, 0, 0.62, 0.7, 0.24);
    pen.stroke(dark(coat), 0.09, (c) => {
      c.moveTo(-0.7, 0.14);
      c.quadraticCurveTo(0, 0.62, 0.7, 0.14);
    });
    if (mood === 'open' || mood === 'laugh') pen.disc(dark(coat), 0, 0.4, 0.3, 0.2);
  } else if (kind === 'owl' || kind === 'penguin') {
    if (kind === 'owl') pair((s) => pen.poly(mark, [[s * 0.92, -0.3], [s * 0.86, -1.2], [s * 0.2, -0.82]]));
    pen.ball(coat, 0, 0, 1, 0.96);
    pair((s) => pen.disc(belly, x + s * 0.4, 0.02, 0.45, 0.5));
    animalEyes(pen, dark(belly), x, 0, 0.36, mood, 1.25);
    pen.poly(near(look, 38, 0.66), [[x - 0.18, 0.18], [x + 0.18, 0.18], [x, 0.56]], 0.05);
  } else if (kind === 'sheep' || kind === 'goat' || kind === 'cow') {
    if (kind !== 'sheep') pair((s) => pen.limb(lerpColor(look.pale, look.ink, 0.2), kind === 'cow' ? [[s * 0.5, -0.66], [s * 0.86, -0.94], [s * 0.8, -1.3]] : [[s * 0.26, -0.7], [s * 0.4, -1.3], [s * 0.86, -1.6]], [0.17, 0.13, 0.04]));
    pair((s) => pen.ball(kind === 'sheep' ? coat : mark, s * 1.02, -0.12, 0.36, 0.2, s * 0.4));
    pen.blob(coat, [[0, -0.86], [0.72, -0.62], [0.74, 0.1], [0.5, 0.86], [0, 1.02], [-0.5, 0.86], [-0.74, 0.1], [-0.72, -0.62]]);
    if (kind === 'cow') pen.disc(mark, -0.4, -0.3, 0.32, 0.4);
    pen.ball(kind === 'cow' ? pink : belly, x, 0.66, kind === 'cow' ? 0.56 : 0.36, 0.34, 0, 0.05);
    pair((s) => pen.disc(dark(belly), x + s * 0.17, 0.6, 0.065, 0.08));
    pen.arc(dark(belly), 0.07, x, 0.66, 0.2, 0.3, Math.PI - 0.3);
    if (kind === 'sheep') for (const [wx, wy, r] of [[-0.6, -0.68, 0.38], [0.6, -0.68, 0.38], [0, -0.92, 0.46]]) pen.ball(mark, wx, wy, r);
    if (kind === 'goat') pen.limb(mark, [[x, 0.96], [x, 1.5]], [0.2, 0.04]);
    animalEyes(pen, dark(coat), x, -0.06, 0.38, mood);
  } else if (kind === 'duck') {
    pen.limb(coat, [[0, -0.8], [0.06, -1.1], [0.26, -1.22]], [0.1, 0.08, 0.03]);
    pen.ball(coat, 0, 0, 0.92, 0.96);
    pen.ball(mark, x * 1.3, 0.3, 0.5, 0.24, 0, 0.07);
    pen.line(dark(mark), 0.06, [x * 1.3 - 0.4, 0.32], [x * 1.3 + 0.4, 0.32]);
    animalEyes(pen, dark(coat), x, -0.16, 0.36, mood);
  } else if (kind === 'raccoon') {
    pointed(0.84, 1.16, belly);
    pen.ball(coat, 0, 0, 1.06, 0.9);
    pair((s) => {
      pen.disc(belly, x + s * 0.44, -0.26, 0.42, 0.3);
      pen.disc(mark, x + s * 0.44, -0.02, 0.4, 0.27, s * 0.5);
    });
    snout(0.4, 0.36, 0.32);
    animalEyes(pen, dark(mark), x, -0.06, 0.4, mood);
  } else if (kind === 'elephant') {
    pair((s) => {
      pen.blob(coat, [[s * 0.6, -0.72], [s * 1.36, -0.9], [s * 1.74, -0.1], [s * 1.3, 0.62], [s * 0.7, 0.3]]);
      pen.blob(pink, [[s * 0.8, -0.5], [s * 1.3, -0.62], [s * 1.5, -0.08], [s * 1.2, 0.36], [s * 0.84, 0.16]], 0);
    });
    pen.ball(coat, 0, -0.1, 0.92, 0.9);
    pen.limb(coat, [[x, 0.1], [x, 0.9], [x + 0.2, 1.4], [x + 0.56, 1.36]], [0.36, 0.27, 0.2, 0.17]);
    for (const y of [0.5, 0.76, 1.02]) pen.line(deep(look, coat, 0.35), 0.06, [x - 0.16, y], [x + 0.16, y]);
    animalEyes(pen, dark(coat), x, -0.18, 0.46, mood);
  } else {
    pair((s) => [[0.98, -0.2], [1.12, 0.2], [1.02, 0.58]].forEach(([ex, ey]) => pen.ball(mark, s * ex, ey, 0.36)));
    pen.ball(coat, 0, 0.1, 0.84, 0.88);
    for (const [tx, ty, r] of [[-0.44, -0.74, 0.4], [0.44, -0.74, 0.4], [0, -1.1, 0.5]]) pen.ball(mark, tx, ty, r);
    snout(0.44, 0.38, 0.34);
  }
}

/** Colours for an animal. `roll` chooses between two coats where a kind has them. */
function animalOf(look: Look, kind: AnimalKind, roll = 0): Animal {
  const tone = (hue: number, level: number, gray = 0) => lerpColor(near(look, hue, level), lerpColor(look.ink, look.pale, level), gray);
  const white = lerpColor(look.pale, '#ffffff', look.single ? 0 : 0.4);
  const table: Record<AnimalKind, readonly (readonly [string, string, string])[]> = {
    cat: [[tone(30, 0.66), tone(22, 0.44), white], [tone(230, 0.3, 0.5), tone(230, 0.16, 0.5), tone(230, 0.8, 0.6)]],
    dog: [[tone(34, 0.78), tone(24, 0.34), white], [white, tone(24, 0.36), white]],
    bear: [[tone(24, 0.4), tone(24, 0.3), tone(32, 0.8)], [tone(30, 0.62), tone(24, 0.4), tone(36, 0.88)]],
    rabbit: [[tone(30, 0.8, 0.5), tone(24, 0.5), white], [tone(24, 0.52, 0.2), tone(24, 0.4), white]],
    fox: [[tone(18, 0.52), look.ink, white], [tone(26, 0.6), look.ink, white]],
    pig: [[tone(350, 0.78), tone(350, 0.62), white], [tone(12, 0.76), tone(4, 0.6), white]],
    mouse: [[tone(220, 0.62, 0.7), tone(220, 0.4, 0.6), white], [tone(28, 0.56, 0.2), tone(24, 0.4), white]],
    lion: [[tone(42, 0.74), tone(22, 0.44), white], [tone(38, 0.8), tone(12, 0.4), white]],
    tiger: [[tone(28, 0.64), look.ink, white], [tone(38, 0.72), look.ink, white]],
    frog: [[tone(120, 0.56), tone(120, 0.36), tone(70, 0.86)], [tone(150, 0.46), tone(150, 0.3), tone(60, 0.84)]],
    owl: [[tone(26, 0.42), tone(24, 0.28), tone(40, 0.88)], [tone(220, 0.5, 0.5), tone(220, 0.3, 0.5), white]],
    sheep: [[tone(24, 0.32, 0.3), white, tone(30, 0.6, 0.3)], [tone(34, 0.76, 0.3), tone(34, 0.92, 0.3), white]],
    duck: [[tone(50, 0.84), tone(24, 0.6), white], [white, tone(34, 0.66), white]],
    goat: [[tone(34, 0.84, 0.4), tone(24, 0.46), white], [tone(24, 0.44, 0.2), tone(24, 0.26), tone(34, 0.8)]],
    raccoon: [[tone(220, 0.52, 0.8), look.ink, white], [tone(26, 0.5, 0.5), look.ink, white]],
    elephant: [[tone(215, 0.6, 0.5), tone(215, 0.4, 0.5), white], [tone(280, 0.6, 0.5), tone(280, 0.4, 0.5), white]],
    poodle: [[tone(345, 0.82), tone(345, 0.68), white], [white, tone(210, 0.8, 0.4), white]],
    hedgehog: [[tone(34, 0.8), tone(24, 0.32), white], [tone(30, 0.74), tone(20, 0.4), white]],
    cow: [[white, look.ink, white], [tone(24, 0.46), white, white]],
    penguin: [[lerpColor(look.ink, near(look, 225, 0.3), 0.5), look.ink, white], [tone(215, 0.36), look.ink, white]],
  };
  const [coat, mark, belly] = table[kind][roll < 0.5 ? 0 : 1];
  return { kind, coat, mark, belly };
}

// ── Toy solids. x runs to the lower right, y to the lower left, z up. ─────────

const C30 = Math.sqrt(3) / 2;

const iso = (x: number, y: number, z = 0): Dot => [(x - y) * C30, (x + y) * 0.5 - z];
type Tones = readonly [top: string, left: string, right: string];
const tonesOf = (look: Look, color: string): Tones => [lerpColor(color, look.night ? look.pale : '#ffffff', 0.2), color, deep(look, color, 0.24)];

/** A flat outline (seen from above, running clockwise on the picture) with a height */
function prism(pen: Pen, tones: Tones, outline: readonly Dot[], z0: number, z1: number, rim = 0.035) {
  const edge = deep(pen.look, tones[2], 0.55);
  const up = outline.map(([x, y]) => iso(x, y, z1));
  const down = outline.map(([x, y]) => iso(x, y, z0));
  const n = outline.length;
  const sides: [Dot[], string][] = [];
  for (let i = 0; i < n; i++) {
    const k = (i + 1) % n;
    const nx = outline[k][1] - outline[i][1];
    const ny = outline[i][0] - outline[k][0];
    if (nx + ny <= 1e-6) continue;
    const t = Math.max(0, Math.min(1, nx / (Math.abs(nx) + Math.abs(ny))));
    sides.push([[up[i], up[k], down[k], down[i]], lerpColor(tones[1], tones[2], t)]);
  }
  if (rim > 0) {
    for (const [points] of sides) pen.poly(edge, points, rim);
    pen.poly(edge, up, rim);
  }
  for (const [points, color] of sides) pen.poly(color, points, 0.006);
  for (const [points, color] of sides) pen.facet(color, ...points);
  pen.facet(tones[0], ...up);
}

const block = (pen: Pen, tones: Tones, x: number, y: number, z: number, w: number, d: number, h: number, rim?: number) => prism(pen, tones, [[x, y], [x + w, y], [x + w, y + d], [x, y + d]], z, z + h, rim);

/** A standing disc or pillar */
function drum(pen: Pen, tones: Tones, x: number, y: number, z: number, r: number, h: number, top = r) {
  const [cx, cy] = iso(x, y, z);
  const wide = r * 1.2;
  const high = top * 1.2;
  pen.form(tones[1], (c) => {
    c.ellipse(cx, cy, wide, wide * 0.55, 0, 0, Math.PI);
    c.lineTo(cx - high, cy - h);
    c.ellipse(cx, cy - h, high, high * 0.55, 0, Math.PI, TAU);
    c.closePath();
  }, 0.035);
  pen.form(tones[2], (c) => {
    c.ellipse(cx, cy, wide, wide * 0.55, 0, 0, Math.PI * 0.42);
    c.lineTo(cx + Math.cos(Math.PI * 0.42) * high, cy - h + Math.sin(Math.PI * 0.42) * high * 0.55);
    c.lineTo(cx + high, cy - h);
    c.closePath();
  }, 0);
  pen.disc(tones[0], cx, cy - h, high, high * 0.55);
}

/** A picture on a wall that looks to the lower left; right is along x, up is up */
function onWall(pen: Pen, x: number, y: number, z: number, size: number, draw: (pen: Pen) => void) {
  const { ctx } = pen;
  ctx.save();
  ctx.translate(...iso(x, y, z));
  ctx.transform(C30 * size, 0.5 * size, 0, size, 0, 0);
  draw(new Pen(ctx, pen.look, pen.pixel * size, pen.rim));
  ctx.restore();
}

const wheel = (pen: Pen, tones: Tones, x: number, y: number, z: number, r: number) => {
  onWall(pen, x, y - 0.07, z, r, (p) => p.ball(tones[2], 0, 0, 1, 1, 0, 0.2));
  onWall(pen, x, y, z, r, (p) => {
    p.disc(tones[1], 0, 0, 1);
    p.disc(tones[0], 0, 0, 0.42);
  });
};

// ── Cargo, drawn upright with its lowest point at y = 0, one unit wide. ─────────

interface Goods {
  biscuit: string;
  chips: string;
  red: string;
  blue: string;
  gold: string;
  green: string;
  pale: string;
}

type Freight = (pen: Pen, g: Goods) => void;

const CARGO: readonly Freight[] = [
  // Biscuit, already tried
  (pen, g) => {
    const edge: Dot[] = Array.from({ length: 24 }, (_, i) => polar(i % 2 ? 0.47 : 0.52, (i / 24) * TAU, 0, -0.5));
    pen.poly(g.biscuit, edge);
    for (const [x, y] of [[-0.2, -0.7], [0.06, -0.78], [-0.26, -0.4], [0.02, -0.5], [0.24, -0.46], [-0.04, -0.2], [0.22, -0.2]]) pen.disc(g.chips, x, y, 0.065);
  },
  // Ball
  (pen, g) => {
    const round = (c: Ctx) => c.arc(0, -0.45, 0.45, 0, TAU);
    pen.form(g.red, round);
    pen.clip(round, () => {
      pen.flat(g.pale, -0.5, -0.58, 1, 0.26);
      pen.form(g.gold, starAt(0, -0.45, 0.2), 0);
    });
  },
  // Banana
  (pen, g) => {
    pen.blob(g.gold, [[-0.5, -0.56], [-0.3, -0.24], [0.06, -0.18], [0.36, -0.36], [0.48, -0.66], [0.54, -0.4], [0.32, -0.06], [-0.06, 0.02], [-0.42, -0.18], [-0.56, -0.44]]);
    pen.disc(g.chips, 0.49, -0.66, 0.06);
  },
  // Sock
  (pen, g) => {
    pen.blob(g.green, [[-0.24, -0.94], [0.12, -0.94], [0.12, -0.44], [0.46, -0.26], [0.48, -0.04], [0.14, 0], [-0.22, -0.1], [-0.26, -0.5]]);
    pen.box(g.pale, -0.3, -1.0, 0.48, 0.16, 0.05);
    pen.disc(g.pale, 0.38, -0.12, 0.09);
  },
  // Button
  (pen, g) => {
    pen.ball(g.blue, 0, -0.45, 0.45);
    pen.arc(g.pale, 0.05, 0, -0.45, 0.32, 0, TAU);
    for (const x of [-0.12, 0.12]) for (const y of [-0.57, -0.33]) pen.disc(g.pale, x, y, 0.06);
  },
  // Cake with one candle
  (pen, g) => {
    pen.box(g.biscuit, -0.46, -0.46, 0.92, 0.46, 0.08);
    pen.blob(g.pale, [[-0.48, -0.5], [0, -0.58], [0.48, -0.5], [0.44, -0.3], [0.24, -0.38], [0.04, -0.24], [-0.18, -0.38], [-0.38, -0.26]]);
    pen.box(g.red, -0.05, -0.86, 0.1, 0.32, 0.02);
    pen.disc(g.gold, 0, -0.95, 0.07, 0.1);
  },
];

// ── The dockers: turned wood and plush, one unit tall. ─────────

const CREW = ['bear', 'peg', 'rabbit', 'robot', 'penguin', 'soldier', 'cat', 'peg', 'pig'] as const;

type Crew = (typeof CREW)[number];
type Job = 'wave' | 'carry' | 'point' | 'yawn' | 'pull' | 'stand';

interface Kit {
  coat: string;
  trim: string;
  skin: string;
  metal: string;
  sleepy: string;
}

const JOBS: Record<Job, readonly [Dot, Dot]> = {
  wave: [[-0.3, -0.26], [0.36, -0.72]],
  carry: [[-0.26, -0.98], [0.26, -0.98]],
  point: [[-0.28, -0.28], [0.46, -0.52]],
  yawn: [[-0.4, -0.76], [0.12, -0.56]],
  pull: [[0.32, -0.42], [0.42, -0.32]],
  stand: [[-0.28, -0.2], [0.28, -0.2]],
};

function docker(pen: Pen, crew: Crew, { coat, trim, skin, metal, sleepy }: Kit, job: Job, load?: (pen: Pen) => void) {
  const { look } = pen;
  const animal = crew === 'peg' || crew === 'robot' || crew === 'soldier' ? undefined : animalOf(look, crew, 0.3);
  const fur = animal?.coat ?? (crew === 'robot' ? metal : skin);
  for (const x of [-0.12, 0.12]) pen.ball(deep(look, coat, 0.45), x, -0.03, 0.11, 0.06);
  if (crew === 'robot') pen.box(metal, -0.23, -0.5, 0.46, 0.46, 0.06);
  else pen.form(coat, (c) => {
    c.moveTo(-0.15, -0.54);
    c.lineTo(0.15, -0.54);
    c.quadraticCurveTo(0.27, -0.3, 0.24, -0.08);
    c.quadraticCurveTo(0, -0.01, -0.24, -0.08);
    c.quadraticCurveTo(-0.27, -0.3, -0.15, -0.54);
  });
  if (crew === 'robot') {
    pen.box(coat, -0.14, -0.4, 0.28, 0.2, 0.03, 0.02);
    for (const x of [-0.06, 0.06]) pen.disc(trim, x, -0.3, 0.035);
  } else if (crew === 'soldier') {
    pen.line(trim, 0.05, [-0.14, -0.46], [0.18, -0.16]);
    pen.line(trim, 0.05, [0.14, -0.46], [-0.18, -0.16]);
  } else for (const y of [-0.38, -0.22]) pen.disc(trim, 0, y, 0.035);
  for (const [i, hand] of JOBS[job].entries()) {
    const from: Dot = [(i ? 1 : -1) * 0.17, -0.45];
    pen.limb(crew === 'robot' ? metal : coat, [from, hand], [0.06, 0.05]);
    pen.ball(fur, hand[0], hand[1], 0.065, 0.065, 0, 0.022);
  }
  const mood: Mood = job === 'yawn' ? 'open' : job === 'pull' ? 'puff' : 'smile';
  if (animal) pen.at(0, -0.72, 0.23, (p) => animalHead(p, animal, 0, mood), 0, false, 0.1);
  else if (crew === 'robot') {
    pen.line(metal, 0.035, [0, -0.86], [0, -1.02]);
    pen.disc(trim, 0, -1.03, 0.05);
    pen.box(metal, -0.23, -0.9, 0.46, 0.36, 0.05);
    for (const x of [-0.1, 0.1]) pen.disc(look.ink, x, -0.75, 0.04);
    pen.line(look.ink, 0.03, [-0.09, -0.63], [0.09, -0.63]);
  } else {
    pen.ball(skin, 0, -0.71, 0.21);
    for (const x of [-0.075, 0.075]) pen.disc(look.ink, x, -0.71, 0.026, 0.034);
    if (job === 'yawn') pen.disc(look.ink, 0, -0.6, 0.045, 0.055);
    else pen.arc(look.ink, 0.024, 0, -0.65, 0.06, 0.3, Math.PI - 0.3);
    if (crew === 'soldier') {
      pen.box(look.ink, -0.2, -1.16, 0.4, 0.34, [0.1, 0.1, 0, 0]);
      pen.line(trim, 0.035, [-0.19, -0.85], [0.19, -0.85]);
    } else if (job !== 'yawn') {
      pen.form(trim, (c) => {
        c.arc(0, -0.78, 0.215, Math.PI, TAU);
        c.closePath();
      });
      pen.line(deep(look, trim, 0.3), 0.045, [0.02, -0.775], [0.3, -0.76]);
    }
  }
  if (job === 'yawn') {
    pen.blob(sleepy, [[-0.2, -0.82], [0.2, -0.82], [0.2, -0.96], [0.36, -1.12], [0.44, -1.0], [0.28, -1.18], [0, -1.1]]);
    pen.ball(trim, 0.42, -0.98, 0.06);
  }
  if (load) pen.at(0, -0.98, 0.52, load, 0, false, 0.06);
}

const LONG = 4.7;
const QUAY = 2.05;
const DEEP = 4.5;
const SEA = -0.36;

// scheme-mode: semantic — bg tints the wood, a blue blanket for the sea, foregrounds for the toys
export const toyCraneHarbour: PatternGenerator = {
  name: 'toy-crane-harbour',
  displayName: 'Toy Crane Harbour',
  description:
    'The harbour is made of toys, and the crane is operated by a small bear: a wooden ship is being loaded with a biscuit, the lighthouse is a torch, a wave is a blue blanket, and bedtime threatens.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const toySize = getParam(options, paramDefs, 'toySize');
    const cranes = getParam(options, paramDefs, 'cranes');
    const cargo = getParam(options, paramDefs, 'cargo');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.157, 39);
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.032);

    const by = (level: number) => lerpColor(ink, pale, level);
    const blanket = single ? by(night ? 0.26 : 0.66) : near(look, 215, night ? 0.34 : 0.62);
    const fold = lerpColor(blanket, pale, night ? 0.14 : 0.24);
    const thread = lerpColor(blanket, pale, night ? 0.4 : 0.62);
    const plain = single ? by(night ? 0.6 : 0.9) : lerpColor(near(look, 40, night ? 0.62 : 0.84), lerpColor(bg, pale, night ? 0.3 : 0.5), 0.3);
    const wood = single ? by(0.42) : near(look, 26, 0.5);
    const red = single ? by(0.24) : near(look, 4, 0.52);
    const blue = single ? by(0.34) : near(look, 222, 0.42);
    const gold = single ? by(0.94) : near(look, 46, 0.76);
    const green = single ? by(0.5) : near(look, 150, 0.5);
    const paints = [red, gold, green, blue];
    const T = (color: string) => tonesOf(look, color);
    const [woodT, redT, blueT, goldT, greenT, paleT] = [wood, red, blue, gold, green, lerpColor(pale, plain, 0.2)].map(T);
    const toyT = [redT, goldT, greenT, blueT];
    const goods: Goods = { biscuit: single ? by(0.72) : near(look, 36, 0.66), chips: single ? by(0.2) : near(look, 22, 0.3), red, blue, gold, green, pale };
    const metal = lerpColor(pale, ink, 0.3);
    const skins = look.skins;

    pen.flat(blanket, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // The lattice is moved along the picture, never along the lanes alone
    const [offX, offY] = [(slideX - 0.5) * LONG, (slideY - 0.5) * DEEP];
    const reach = halfX / (2 * C30) + halfY + 5;
    const shown = (x: number, y: number) => {
      const [sx, sy] = iso(x, y);
      return Math.abs(sx) < halfX + 4.6 && sy > -halfY - 4.4 && sy < halfY + 5.2;
    };
    for (let lane = Math.floor((-reach - offY) / DEEP); offY + lane * DEEP < reach; lane++) {
      const y0 = offY + lane * DEEP;
      const shift = offX + (wrap(lane, 3) - 1) * 0.14;
      const cells: number[] = [];
      for (let i = Math.floor((-reach - shift) / LONG) - 1; shift + i * LONG < reach; i++) if (shown(shift + (i + 0.5) * LONG, y0 + DEEP / 2)) cells.push(i);

      // The blanket: folds, stitches and a hem
      for (const i of cells) {
        const x0 = shift + i * LONG;
        const wavy = (y: number, high: number): Dot[] => Array.from({ length: 9 }, (_, k): Dot => iso(x0 + (k / 8) * LONG, y0 + y + (k % 2 ? high : -high), SEA));
        for (const [y, w] of [[2.5, 0.16], [3.2, 0.16], [3.9, 0.16]]) {
          pen.stroke(fold, w, (c) => traceSmooth(c, wavy(y, 0.07), false));
          pen.ctx.setLineDash([0.12, 0.13]);
          pen.stroke(thread, 0.022, (c) => traceSmooth(c, wavy(y + 0.26, 0.07), false));
          pen.ctx.setLineDash([]);
        }
      }
      // Quay from wooden blocks
      for (const i of cells) {
        const x0 = shift + i * LONG;
        for (let k = 0; k < 4; k++) {
          const w = LONG / 4;
          const accent = wrap(i * 4 + k + lane * 3, 7);
          const tones = accent === 2 ? toyT[wrap(i + lane, 4)] : T(lerpColor(plain, wood, wrap(k + i * 4, 2) ? 0.1 : 0));
          block(pen, tones, x0 + k * w, y0, SEA, w, QUAY, -SEA, 0.03);
          if (accent !== 2) continue;
          onWall(pen, x0 + (k + 0.5) * w, y0 + QUAY, SEA / 2, 0.16, (p) => p.form(pale, wrap(i, 2) ? starAt(0, 0, 0.8) : (c) => c.arc(0, 0, 0.6, 0, TAU), 0));
        }
      }

      const after: (() => void)[] = [];
      for (const i of cells) {
        const x0 = shift + i * LONG;
        const own = rolls(cellAt(lane, i), 14);
        const paint = (n: number) => wrap(i * 3 + lane * 2 + n + Math.floor(hue * 4), 4);
        const place = wrap(i + lane * 2 + Math.floor(first * 5), 5);
        const goodsAt = (n: number) => CARGO[wrap(i * 2 + lane * 3 + n + Math.floor(first * 6), CARGO.length)];
        const has = (n: number) => own[n] < cargo;
        const at = (x: number, y: number, z = 0): Dot => iso(x0 + x, y0 + y, z);
        const items: [number, () => void][] = [];
        const put = (x: number, y: number, draw: () => void) => items.push([x + y, draw]);
        const kitOf = (n: number): Kit => {
          const coat = paints[paint(n)];
          return { coat, trim: distinct(coat, [gold, pale, red], 80), skin: skins[wrap(i + n * 2 + lane, skins.length)], metal, sleepy: distinct(plain, [blue, red], 70) };
        };
        const crew = (x: number, y: number, n: number, job: Job, mirror = false, load?: Freight, z = 0) => put(x, y, () => {
          const [px, py] = at(x, y, z);
          const kind = CREW[wrap(i * 2 + lane * 5 + n * 4 + Math.floor(first * 9), CREW.length)];
          pen.disc(lerpColor(plain, ink, 0.22), px, py - 0.02, 0.3 * toySize, 0.12 * toySize);
          pen.at(px, py, 0.98 * toySize, (p) => docker(p, kind, kitOf(n), job, load && ((q) => load(q, goods))), 0, mirror, 0.032);
        });

        // ── The crane and its driver ──
        const crane = own[0] < cranes;
        const main = toyT[paint(0)];
        const arm = main === goldT ? redT : goldT;
        if (crane) {
          put(1.0, 1.0, () => {
            const p = pen;
            const X = x0 + 0.62;
            const Y = y0 + 0.62;
            block(p, woodT, X - 0.12, Y - 0.12, 0, 1.0, 1.0, 0.22);
            block(p, main, X + 0.1, Y + 0.1, 0.22, 0.56, 0.56, 0.62);
            block(p, arm, X + 0.1, Y + 0.1, 0.84, 0.56, 0.56, 0.3);
            block(p, main, X + 0.1, Y + 0.1, 1.14, 0.56, 0.56, 0.5);
            // Open cab with the small bear
            block(p, arm, X - 0.1, Y - 0.1, 1.64, 0.96, 0.96, 0.14);
            const [bx, by2] = iso(X + 0.4, Y + 0.36, 1.78);
            const bear = animalOf(look, 'bear', 0.2);
            p.at(bx, by2 + 0.12, 0.92, (q) => {
              q.blob(bear.coat, [[-0.24, 0], [-0.2, -0.36], [0.2, -0.36], [0.24, 0]]);
              for (const s of [-1, 1]) q.limb(bear.coat, [[s * 0.17, -0.3], [s * 0.36, -0.2], [s * 0.3, -0.04]], [0.07, 0.065, 0.06]);
              q.at(0, -0.6, 0.32, (h) => animalHead(h, bear, 0, 'smile'), 0, false, 0.09);
              q.form(redT[1], (c) => {
                c.ellipse(0, -0.8, 0.25, 0.17, 0, Math.PI, TAU);
                c.closePath();
              });
              q.line(redT[2], 0.05, [-0.32, -0.79], [0.1, -0.79]);
            }, 0, false, 0.035);
            block(p, main, X - 0.1, Y + 0.72, 1.78, 0.96, 0.14, 0.26);
            block(p, main, X + 0.72, Y - 0.1, 1.78, 0.14, 0.96, 0.26);
          });
          after.push(() => {
            const X = x0 + 0.98;
            block(pen, arm, X - 0.09, y0 + 1.48, 1.86, 0.24, 1.72, 0.2);
            onWall(pen, X + 0.03, y0 + 3.2, 1.96, 0.05, (p) => p.disc(pale, 0, 0, 1));
            const [hx, hy] = iso(X, y0 + 3.02, 1.86);
            const swing = 0.52 + own[5] * 0.16;
            pen.line(ink, 0.03, [hx, hy], [hx, hy + swing]);
            pen.arc(ink, 0.05, hx, hy + swing + 0.07, 0.075, -Math.PI / 2, Math.PI * 0.7);
            pen.line(ink, 0.026, [hx - 0.4, hy + swing + 0.42], [hx, hy + swing + 0.12], [hx + 0.4, hy + swing + 0.42]);
            const load = has(1) ? CARGO[own[6] < 0.55 ? 0 : wrap(i + lane + 1, CARGO.length)] : CARGO[0];
            pen.at(hx, hy + swing + 1.06, 0.92, (p) => load(p, goods), Math.sin(own[7] * 6) * 0.12, false, 0.04);
          });
        } else {
          put(1, 1, () => {
            for (const [bx, bz, n] of [[0.4, 0, 0], [1.0, 0, 1], [0.7, 0.5, 2]]) block(pen, toyT[paint(n)], x0 + bx, y0 + 0.7, bz, 0.56, 0.56, 0.5);
          });
        }

        // ── On the quay ──
        if (place === 0) {
          // The lighthouse is a torch
          put(3.0, 0.7, () => {
            const [X, Y] = [x0 + 3.1, y0 + 0.62];
            const [tx, ty] = iso(X, Y, 2.36);
            const glow = withAlpha(gold, night ? 0.4 : 0.5);
            pen.facet(glow, [tx - 0.42, ty], [tx + 0.42, ty], [tx + 1.3, ty - 1.5], [tx - 0.5, ty - 1.5]);
            drum(pen, blueT, X, Y, 0, 0.36, 1.5);
            drum(pen, paleT, X, Y, 1.5, 0.37, 0.14);
            drum(pen, blueT, X, Y, 1.64, 0.36, 0.42, 0.54);
            drum(pen, redT, X, Y, 2.06, 0.55, 0.28);
            pen.disc(lerpColor(gold, '#ffffff', 0.5), tx, ty + 0.02, 0.54, 0.29);
            const [sx, sy] = iso(X, Y, 1);
            pen.box(gold, sx - 0.2, sy - 0.02, 0.17, 0.34, 0.08);
            pen.disc(red, sx - 0.115, sy + 0.08, 0.06);
          });
          crew(2.5, 1.5, 0, 'pull', true);
          crew(3.7, 1.7, 1, 'wave');
        } else if (place === 1) {
          // Bedtime
          put(2.95, 0.7, () => {
            const [cx, cy] = at(3.05, 0.8);
            const clock = toyT[paint(1)] === blueT ? redT : toyT[paint(1)];
            for (const s of [-1, 1]) {
              pen.limb(metal, [[cx + s * 0.36, cy - 0.3], [cx + s * 0.52, cy - 0.02]], [0.06, 0.07]);
              pen.form(gold, (c) => {
                c.arc(cx + s * 0.4, cy - 1.52, 0.25, Math.PI + s * 0.5, TAU + s * 0.5);
                c.closePath();
              });
            }
            pen.line(metal, 0.06, [cx, cy - 1.5], [cx, cy - 1.76]);
            pen.disc(metal, cx, cy - 1.78, 0.08);
            pen.ball(clock[2], cx + 0.1, cy - 0.82, 0.74);
            pen.ball(clock[1], cx, cy - 0.8, 0.74);
            pen.disc(lerpColor(pale, '#ffffff', 0.4), cx, cy - 0.8, 0.57);
            for (let k = 0; k < 12; k++) pen.disc(k === 8 ? red : ink, ...polar(0.47, (k / 12) * TAU - Math.PI / 2, cx, cy - 0.8), k % 3 ? 0.03 : 0.05);
            pen.line(ink, 0.075, [cx, cy - 0.8], polar(0.26, (7.9 / 12) * TAU - Math.PI / 2, cx, cy - 0.8));
            pen.line(ink, 0.055, [cx, cy - 0.8], polar(0.4, (11.4 / 12) * TAU - Math.PI / 2, cx, cy - 0.8));
          });
          crew(2.55, 1.62, 0, 'point', false);
          crew(3.75, 1.66, 1, 'yawn');
        } else if (place === 2) {
          // The small train
          put(3.2, 1.1, () => {
            const Y = y0 + 0.75;
            for (const dy of [0.12, 0.66]) block(pen, woodT, x0 + 1.95, Y + dy, 0, 2.7, 0.07, 0.05, 0.02);
            const X = x0 + 2.0;
            const loco = X + 1.48;
            block(pen, toyT[paint(2)], X, Y, 0.2, 1.2, 0.78, 0.34);
            const inside = at(2.6, 1.14, 0.54);
            if (has(2)) pen.at(inside[0], inside[1] + 0.1, 0.8, (p) => goodsAt(3)(p, goods), 0.1, false, 0.045);
            block(pen, toyT[paint(2)], X, Y + 0.68, 0.5, 1.2, 0.1, 0.16);
            block(pen, blueT, loco, Y, 0.2, 1.05, 0.78, 0.22);
            block(pen, redT, loco, Y + 0.06, 0.42, 0.44, 0.66, 0.74);
            block(pen, goldT, loco - 0.06, Y, 1.16, 0.56, 0.78, 0.12);
            onWall(pen, loco + 0.22, Y + 0.72, 0.86, 0.15, (p) => p.box(pale, -0.8, -0.9, 1.6, 1.8, 0.3, 0));
            block(pen, greenT, loco + 0.46, Y + 0.12, 0.42, 0.56, 0.54, 0.44);
            drum(pen, goldT, loco + 0.8, Y + 0.38, 0.86, 0.12, 0.3, 0.17);
            for (const wx of [0.24, 0.94, 1.72, 2.3]) wheel(pen, wx > 1.4 ? goldT : paleT, X + wx, Y + 0.8, 0.2, 0.2);
          });
          crew(2.2, 0.35, 0, 'wave', true);
          crew(3.62, 1.84, 1, 'carry', false, has(3) ? goodsAt(1) : undefined);
        } else if (place === 3) {
          // Blocks for the next pier, and one who sleeps on it
          put(3, 0.8, () => {
            for (const [bx, dy, bz, n] of [[2.5, 0.2, 0, 0], [3.2, 0.2, 0, 1], [3.9, 0.2, 0, 2], [2.84, 0.2, 0.62, 3], [3.55, 0.2, 0.62, 0]]) {
              const tones = toyT[paint(n)];
              block(pen, tones, x0 + bx, y0 + dy, bz, 0.62, 0.62, 0.6);
              onWall(pen, x0 + bx + 0.31, y0 + dy + 0.62, bz + 0.3, 0.2, (p) => p.form(distinct(tones[1], [pale, ink], 80), [starAt(0, 0, 0.9), heartAt(0, 0, 0.9), (c: Ctx) => c.arc(0, 0, 0.66, 0, TAU), (c: Ctx) => c.rect(-0.55, -0.55, 1.1, 1.1)][wrap(n + i, 4)], 0));
            }
          });
          crew(3.35, 0.9, 1, 'yawn', false, undefined, 1.26);
          crew(2.5, 1.5, 0, 'carry', false, has(3) ? goodsAt(2) : undefined);
          crew(3.66, 1.6, 2, 'stand');
        } else {
          // The truck
          put(3.3, 1.2, () => {
            const X = x0 + 2.35;
            const Y = y0 + 0.75;
            block(pen, woodT, X, Y, 0.18, 1.9, 0.82, 0.14);
            block(pen, toyT[paint(1)], X, Y, 0.32, 1.22, 0.82, 0.24);
            if (has(2)) for (const [k, dx] of [[4, 0.3], [5, 0.86]]) {
              const [gx, gy] = iso(X + dx, Y + 0.42, 0.56);
              pen.at(gx, gy + 0.12, 0.72, (p) => goodsAt(k)(p, goods), k === 4 ? -0.1 : 0.1, false, 0.05);
            }
            block(pen, toyT[paint(1)], X, Y + 0.72, 0.5, 1.22, 0.1, 0.14);
            block(pen, toyT[paint(3)], X + 1.28, Y, 0.32, 0.62, 0.82, 0.36);
            block(pen, toyT[paint(3)], X + 1.28, Y + 0.04, 0.68, 0.44, 0.74, 0.38);
            onWall(pen, X + 1.5, Y + 0.78, 0.86, 0.13, (p) => p.box(pale, -1, -0.9, 2, 1.8, 0.3, 0));
            for (const wx of [0.36, 1.5]) wheel(pen, redT, X + wx, Y + 0.84, 0.2, 0.22);
          });
          crew(2.5, 0.4, 0, 'point');
          crew(3.62, 1.84, 1, 'wave', true);
        }
        crew(1.85, 1.75, 3, own[8] < 0.5 ? 'wave' : 'carry', own[8] < 0.5, own[8] < 0.5 || !has(4) ? undefined : goodsAt(0));
        items.sort((a, b) => a[0] - b[0]);
        for (const [, draw] of items) draw();

        // ── On the blanket ──
        after.push(() => {
          const [px, py] = iso(x0 + 3.95, y0 + 3.15, SEA);
          if (wrap(i + lane, 2)) {
            // A wave, with its hem
            const wave = (c: Ctx) => {
              c.moveTo(px - 0.95, py + 0.12);
              c.bezierCurveTo(px - 0.6, py - 0.2, px - 0.5, py - 1.0, px + 0.2, py - 1.0);
              c.bezierCurveTo(px + 0.72, py - 1.0, px + 0.84, py - 0.52, px + 0.52, py - 0.42);
              c.bezierCurveTo(px + 0.5, py - 0.68, px + 0.1, py - 0.66, px + 0.16, py - 0.3);
              c.bezierCurveTo(px + 0.24, py - 0.02, px + 0.6, py + 0.16, px + 0.95, py + 0.2);
              c.quadraticCurveTo(px, py + 0.5, px - 0.95, py + 0.12);
            };
            pen.form(lerpColor(blanket, single ? ink : blue, night ? 0.3 : 0.5), wave, 0.035);
            pen.clip(wave, () => {
              for (const k of [-0.7, -0.35, 0, 0.35, 0.7]) pen.line(fold, 0.09, [px + k - 0.5, py + 0.6], [px + k + 0.34, py - 1.1]);
              for (const k of [-0.8, -0.4, 0]) pen.line(fold, 0.09, [px - 1, py + k], [px + 1, py + k + 0.12]);
            });
            pen.curve(pale, 0.085, [[px - 0.86, py + 0.08], [px - 0.5, py - 0.38], [px - 0.24, py - 0.84], [px + 0.2, py - 0.97], [px + 0.6, py - 0.8], [px + 0.62, py - 0.5]]);
          } else {
            // A duck on its way home
            pen.at(px, py + 0.1, 1, (p) => {
              p.ball(fold, 0, 0.02, 0.66, 0.2, 0, 0.01);
              p.blob(gold, [[-0.56, -0.5], [-0.2, -0.36], [0.1, -0.42], [0.44, -0.3], [0.34, 0.02], [-0.3, 0.04], [-0.5, -0.18]]);
              p.ball(gold, 0.2, -0.66, 0.29);
              p.poly(red, [[0.42, -0.74], [0.72, -0.62], [0.42, -0.52]]);
              p.disc(ink, 0.27, -0.73, 0.045);
              p.curve(deep(look, gold, 0.3), 0.04, [[-0.28, -0.22], [-0.06, -0.12], [0.16, -0.24]]);
            }, 0, own[9] < 0.5);
          }
        });
        after.unshift(() => {
          // A wooden ship
          const [X, Y] = [x0 + 0.1, y0 + 2.5];
          const hull = toyT[paint(2)];
          const outline = (g: number): Dot[] => [[X + g, Y + g], [X + 2.1, Y + g], [X + 2.55, Y + 0.2 + g * 0.6], [X + 2.85 - g, Y + 0.55], [X + 2.55, Y + 0.9 - g * 0.6], [X + 2.1, Y + 1.1 - g], [X + g, Y + 1.1 - g]];
          const [mx, my] = iso(X + 1.4, Y + 0.6, SEA);
          pen.disc(fold, mx, my + 0.06, 1.75, 0.98, 0.42);
          prism(pen, hull, outline(0), SEA, SEA + 0.34);
          prism(pen, paleT, outline(0), SEA + 0.34, SEA + 0.46);
          prism(pen, T(plain), outline(0.1), SEA + 0.44, SEA + 0.47, 0.02);
          for (const k of [0.5, 1.0, 1.5]) onWall(pen, X + k, Y + 1.1, SEA + 0.17, 0.09, (p) => p.disc(pale, 0, 0, 1));
          const z = SEA + 0.47;
          const house = toyT[paint(3)];
          block(pen, house, X + 0.12, Y + 0.24, z, 0.56, 0.62, 0.46);
          onWall(pen, X + 0.4, Y + 0.86, z + 0.25, 0.12, (p) => p.disc(pale, 0, 0, 1));
          drum(pen, toyT[paint(1)], X + 0.4, Y + 0.55, z + 0.46, 0.15, 0.4);
          const [fx, fy] = iso(X + 2.2, Y + 0.55, z);
          const kind = CREW[wrap(i * 4 + lane * 7 + 2 + Math.floor(first * 9), CREW.length)];
          pen.at(fx, fy + 0.02, 0.86 * toySize, (p) => docker(p, kind, kitOf(2), 'wave'), 0, own[10] < 0.5, 0.034);
        });
      }
      for (const act of after) act();
    }
    ctx.restore();
  },
};
