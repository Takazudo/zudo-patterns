import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'geodeSize', label: 'Geode Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hatching', label: 'Hatching', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'bands', label: 'Bands', min: 2, max: 7, step: 1, defaultValue: 5 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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

// ── Small helpers ─────────

const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];

// ── Cut stones ─────────

interface Rock {
  look: Look;
  red: string;
  rose: string;
  gold: string;
  green: string;
  blue: string;
  plum: string;
  clear: string;
  smoke: string;
  shell: string;
  pearl: string;
  /** Colours of an opal */
  opal: readonly string[];
}

const middleOf = (points: readonly Dot[]): Dot => [points.reduce((sum, [x]) => sum + x, 0) / points.length, points.reduce((sum, [, y]) => sum + y, 0) / points.length];

/** A fan of facets around one point. Light comes from the top left, in five flat steps. */
function gem(pen: Pen, color: string, points: readonly Dot[], { heart = middleOf(points), table = 0, rim, mixed }: { heart?: Dot; table?: number; rim?: number; mixed?: readonly string[] } = {}) {
  const { look } = pen;
  pen.poly(color, points, rim);
  const shade = (base: string, lit: number) => (lit > 0 ? light(look, base, Math.round(lit * 3) * 0.17) : deep(look, base, Math.round(-lit * 3) * 0.13));
  points.forEach((a, i) => {
    const b = nth(points, i + 1);
    const lit = Math.cos(Math.atan2((a[1] + b[1]) / 2 - heart[1], (a[0] + b[0]) / 2 - heart[0]) + 2.2);
    pen.facet(shade(mixed ? nth(mixed, i) : color, lit), a, b, heart);
  });
  if (table > 0) pen.facet(light(look, color, 0.28), ...points.map((p) => between(heart, p, table)));
}

/** One crystal with a point: base, tip and half width */
function crystal(pen: Pen, color: string, from: Dot, tip: Dot, half: number, rim = 0.012) {
  const angle = Math.atan2(tip[1] - from[1], tip[0] - from[0]) + Math.PI / 2;
  const neck = between(from, tip, 0.66);
  const [ox, oy] = [Math.cos(angle) * half, Math.sin(angle) * half];
  const outline: Dot[] = [[from[0] - ox, from[1] - oy], [neck[0] - ox, neck[1] - oy], tip, [neck[0] + ox, neck[1] + oy], [from[0] + ox, from[1] + oy]];
  pen.poly(color, outline, rim);
  const [a, b, c, d, e] = outline;
  const bright = ox + oy > 0;
  const ridge: Dot = [neck[0] - ox * 0.2, neck[1] - oy * 0.2];
  const root: Dot = [from[0] - ox * 0.2, from[1] - oy * 0.2];
  pen.facet(bright ? light(pen.look, color, 0.45) : deep(pen.look, color, 0.24), a, b, ridge, root);
  pen.facet(bright ? light(pen.look, color, 0.7) : light(pen.look, color, 0.2), b, c, ridge);
  pen.facet(bright ? deep(pen.look, color, 0.24) : light(pen.look, color, 0.45), d, e, root, ridge);
  pen.facet(bright ? color : light(pen.look, color, 0.7), c, d, ridge);
}

function eyes(pen: Pen, on: string, spots: readonly Dot[], size = 0.032, shut = false) {
  const color = distinct(on, [pen.look.ink, pen.look.pale], 90);
  for (const [x, y] of spots) {
    if (shut) pen.arc(color, size * 0.7, x, y, size * 1.2, 0.2, Math.PI - 0.2);
    else {
      pen.facet(color, [x - size, y], [x, y - size * 1.35], [x + size, y], [x, y + size * 1.35]);
      pen.facet(distinct(color, [pen.look.pale, pen.look.ink], 90), [x - size * 0.4, y - size * 0.3], [x - size * 0.05, y - size * 0.75], [x + size * 0.1, y - size * 0.25]);
    }
  }
}

const smile = (pen: Pen, on: string, x: number, y: number, r = 0.05) => pen.arc(distinct(on, [pen.look.ink, pen.look.pale], 90), 0.018, x, y - r * 0.4, r, 0.25 * Math.PI, 0.75 * Math.PI);

// ── What hatches. About one unit tall, standing on y = 0. ─────────

type Creature = (pen: Pen, rock: Rock, sleepy: boolean) => void;

interface Kind {
  hue: 'clear' | 'plum' | 'rose' | 'gold' | 'red' | 'green' | 'blue' | 'smoke' | 'pearl';
  /** Where a piece of shell sits like a hat */
  hat?: Dot;
  /** Does not fit through a hole */
  wide?: boolean;
  draw: Creature;
}

const CREATURES: readonly Kind[] = [
  { // Hedgehog of quartz
    hue: 'clear',
    wide: true,
    draw: (pen, rock, sleepy) => {
      const { look, clear, rose, gold } = rock;
      const face = lerpColor(gold, look.pale, 0.35);
      for (const ring of [0, 1]) for (let i = 0; i < 9 - ring * 2; i++) {
        const a = Math.PI * mix(0.94 + ring * 0.08, 1.84 - ring * 0.1, i / (8 - ring * 2));
        crystal(pen, ring ? light(look, clear, 0.3) : clear, polar(0.1, a, -0.08, -0.32), polar(0.66 - ring * 0.2 + (i % 2) * 0.06, a, -0.08, -0.32), 0.07);
      }
      for (const x of [-0.24, 0.14]) gem(pen, face, [[x - 0.08, 0], [x - 0.06, -0.12], [x + 0.08, -0.12], [x + 0.13, 0]]);
      gem(pen, face, [[-0.12, -0.5], [0.16, -0.58], [0.36, -0.46], [0.6, -0.22], [0.4, -0.08], [-0.1, -0.07], [-0.24, -0.26]], { heart: [0.16, -0.3], table: 0.4 });
      gem(pen, face, [[-0.02, -0.5], [0.0, -0.66], [0.13, -0.68], [0.16, -0.54]]);
      gem(pen, rose, [[0.56, -0.3], [0.67, -0.24], [0.6, -0.15], [0.53, -0.19]]);
      eyes(pen, face, [[0.32, -0.32]], 0.036, sleepy);
      smile(pen, face, 0.4, -0.16);
    },
  },
  { // Small amethyst dragon
    hue: 'plum',
    hat: [0.08, -0.9],
    draw: (pen, rock, sleepy) => {
      const { look, plum, gold, red } = rock;
      const pinkish = lerpColor(plum, rock.rose, 0.45);
      gem(pen, plum, [[-0.2, -0.2], [-0.5, -0.16], [-0.7, -0.34], [-0.62, -0.02], [-0.2, 0]]);
      gem(pen, gold, [[-0.7, -0.34], [-0.86, -0.44], [-0.72, -0.56], [-0.6, -0.42]]);
      gem(pen, pinkish, [[-0.1, -0.44], [-0.34, -0.96], [-0.52, -0.82], [-0.7, -0.86], [-0.62, -0.6], [-0.68, -0.44], [-0.3, -0.3]], { heart: [-0.24, -0.5] });
      gem(pen, plum, [[-0.16, -0.5], [0.08, -0.58], [0.24, -0.36], [0.24, 0], [-0.26, 0], [-0.3, -0.22]], { table: 0.3 });
      gem(pen, light(look, gold, 0.3), [[0.1, -0.5], [0.25, -0.34], [0.24, -0.02], [0.06, -0.02], [0.04, -0.3]]);
      for (const x of [-0.12, 0.2]) gem(pen, plum, [[x - 0.12, 0], [x - 0.08, -0.12], [x + 0.08, -0.12], [x + 0.16, 0]]);
      for (const [x, t] of [[-0.06, -0.14], [0.1, 0.02]]) crystal(pen, gold, [x, -0.86], [x + t, -1.08], 0.04);
      gem(pen, plum, [[-0.14, -0.72], [0.02, -0.92], [0.24, -0.86], [0.48, -0.7], [0.5, -0.54], [0.24, -0.46], [0.0, -0.46]], { heart: [0.14, -0.66], table: 0.36 });
      eyes(pen, plum, [[0.2, -0.7]], 0.045, sleepy);
      smile(pen, plum, 0.36, -0.54);
      for (const [x, y, s] of [[0.62, -0.62, 1], [0.76, -0.7, 0.7], [0.72, -0.54, 0.55]]) gem(pen, x > 0.7 ? gold : red, [[x - 0.05 * s, y], [x, y - 0.08 * s], [x + 0.05 * s, y], [x, y + 0.05 * s]]);
    },
  },
  { // Snail with a house of opal
    hue: 'pearl',
    hat: [-0.12, -0.9],
    wide: true,
    draw: (pen, rock, sleepy) => {
      const { look, opal, gold } = rock;
      const flesh = lerpColor(gold, look.pale, 0.42);
      gem(pen, flesh, [[-0.66, 0], [-0.4, -0.12], [0.24, -0.14], [0.3, -0.46], [0.42, -0.6], [0.62, -0.5], [0.62, -0.32], [0.52, -0.08], [0.6, 0]], { heart: [0.36, -0.12] });
      for (const [x, tip] of [[0.42, 0.36], [0.56, 0.66]]) {
        pen.line(deep(look, flesh, 0.6), 0.06, [x, -0.54], [tip, -0.78]);
        pen.line(flesh, 0.034, [x, -0.54], [tip, -0.78]);
        gem(pen, flesh, [[tip - 0.06, -0.8], [tip, -0.88], [tip + 0.06, -0.8], [tip, -0.73]]);
        eyes(pen, flesh, [[tip, -0.8]], 0.024, sleepy);
      }
      smile(pen, flesh, 0.52, -0.34);
      const turn = (r: number, by: number): Dot[] => Array.from({ length: 9 }, (_, i) => polar(r * (i % 2 ? 1 : 0.94), (i / 9) * TAU + by, -0.12, -0.5));
      gem(pen, nth(opal, 0), turn(0.44, 0), { mixed: opal });
      gem(pen, nth(opal, 2), turn(0.3, 0.5).map(([x, y]): Dot => [x + 0.04, y + 0.03]), { mixed: opal.slice(1) });
      gem(pen, nth(opal, 1), turn(0.16, 1).map(([x, y]): Dot => [x + 0.07, y + 0.05]), { mixed: opal.slice(2) });
    },
  },
  { // Rabbit of rose quartz
    hue: 'rose',
    draw: (pen, rock, sleepy) => {
      const { look, rose, red } = rock;
      for (const s of [-1, 1]) {
        const ear: Dot[] = [[s * 0.06, -0.72], [s * 0.05, -1.02], [s * 0.16, -1.2], [s * 0.28, -1.0], [s * 0.22, -0.72]];
        gem(pen, rose, ear);
        pen.facet(deep(look, rose, 0.3), ...ear.map((p) => between([s * 0.155, -0.92], p, 0.45)));
        gem(pen, rose, [[s * 0.06, 0], [s * 0.1, -0.12], [s * 0.3, -0.12], [s * 0.36, 0]]);
      }
      gem(pen, rose, [[-0.18, -0.44], [0.18, -0.44], [0.3, -0.24], [0.24, -0.03], [-0.24, -0.03], [-0.3, -0.24]], { table: 0.5 });
      for (const s of [-1, 1]) gem(pen, rose, [[s * 0.2, -0.36], [s * 0.3, -0.28], [s * 0.1, -0.16], [s * 0.06, -0.24]]);
      gem(pen, rose, [[-0.16, -0.84], [0.16, -0.84], [0.32, -0.66], [0.26, -0.46], [0, -0.38], [-0.26, -0.46], [-0.32, -0.66]], { heart: [0, -0.6], table: 0.62 });
      eyes(pen, light(look, rose), [[-0.13, -0.62], [0.13, -0.62]], 0.036, sleepy);
      gem(pen, red, [[-0.04, -0.55], [0.04, -0.55], [0, -0.49]]);
      smile(pen, light(look, rose), 0, -0.44, 0.045);
    },
  },
  { // Owl of topaz
    hue: 'gold',
    hat: [0, -0.83],
    draw: (pen, rock, sleepy) => {
      const { look, gold, red } = rock;
      const brown = deep(look, lerpColor(gold, red, 0.35), 0.2);
      for (const s of [-1, 1]) gem(pen, red, [[s * 0.04, 0.02], [s * 0.08, -0.08], [s * 0.2, -0.08], [s * 0.24, 0.02]]);
      gem(pen, gold, [[-0.3, -0.86], [0, -0.78], [0.3, -0.86], [0.36, -0.5], [0.28, -0.14], [0, -0.03], [-0.28, -0.14], [-0.36, -0.5]], { heart: [0, -0.44] });
      for (const s of [-1, 1]) {
        gem(pen, brown, [[s * 0.18, -0.8], [s * 0.36, -1.0], [s * 0.36, -0.72]]);
        gem(pen, brown, [[s * 0.34, -0.56], [s * 0.5, -0.38], [s * 0.42, -0.1], [s * 0.26, -0.2], [s * 0.24, -0.4]]);
      }
      for (let j = 0; j < 3; j++) for (let i = 0; i <= 2 - (j % 2); i++) gem(pen, light(look, gold, 0.4), [[-0.17 + i * 0.13 + (j % 2) * 0.065, -0.4 + j * 0.1], [-0.12 + i * 0.13 + (j % 2) * 0.065, -0.31 + j * 0.1], [-0.07 + i * 0.13 + (j % 2) * 0.065, -0.4 + j * 0.1]], { rim: 0.008 });
      for (const s of [-1, 1]) {
        const ring = Array.from({ length: 8 }, (_, i) => polar(0.14, (i / 8) * TAU + 0.2, s * 0.14, -0.62));
        gem(pen, look.pale, ring, { table: 0.7 });
        eyes(pen, look.pale, [[s * 0.13, -0.62]], 0.058, sleepy);
      }
      gem(pen, red, [[-0.06, -0.55], [0.06, -0.55], [0, -0.42]]);
    },
  },
  { // Fox of carnelian
    hue: 'red',
    hat: [0, -0.84],
    draw: (pen, rock, sleepy) => {
      const { look, red, gold } = rock;
      const coat = lerpColor(red, gold, 0.28);
      gem(pen, coat, [[-0.2, -0.04], [-0.62, -0.1], [-0.76, -0.4], [-0.58, -0.66], [-0.46, -0.36], [-0.2, -0.24]], { heart: [-0.48, -0.26] });
      gem(pen, look.pale, [[-0.76, -0.4], [-0.78, -0.66], [-0.58, -0.78], [-0.52, -0.52]]);
      gem(pen, coat, [[-0.16, -0.5], [0.16, -0.5], [0.26, -0.2], [0.22, 0], [-0.24, 0], [-0.28, -0.2]], { table: 0.3 });
      gem(pen, look.pale, [[-0.1, -0.48], [0.1, -0.48], [0.07, -0.26], [0, -0.18], [-0.07, -0.26]]);
      for (const s of [-1, 1]) {
        gem(pen, coat, [[s * 0.1, -0.8], [s * 0.28, -1.08], [s * 0.36, -0.7]]);
        gem(pen, deep(look, coat, 0.4), [[s * 0.05, 0], [s * 0.06, -0.1], [s * 0.18, -0.1], [s * 0.2, 0]]);
      }
      gem(pen, coat, [[-0.2, -0.84], [0.2, -0.84], [0.4, -0.64], [0.16, -0.46], [0, -0.38], [-0.16, -0.46], [-0.4, -0.64]], { heart: [0, -0.62] });
      for (const s of [-1, 1]) gem(pen, look.pale, [[s * 0.38, -0.63], [s * 0.16, -0.64], [0, -0.48], [0, -0.38], [s * 0.16, -0.46]]);
      eyes(pen, coat, [[-0.14, -0.68], [0.14, -0.68]], 0.038, sleepy);
      gem(pen, look.ink, [[-0.05, -0.49], [0.05, -0.49], [0, -0.41]], { rim: 0 });
    },
  },
  { // Frog of emerald
    hue: 'green',
    hat: [0, -0.74],
    draw: (pen, rock, sleepy) => {
      const { look, green, gold } = rock;
      for (const s of [-1, 1]) gem(pen, green, [[s * 0.2, -0.32], [s * 0.5, -0.36], [s * 0.56, -0.12], [s * 0.64, 0], [s * 0.24, 0]]);
      gem(pen, green, [[-0.24, -0.42], [0.24, -0.42], [0.36, -0.2], [0.22, 0], [-0.22, 0], [-0.36, -0.2]], { table: 0.4 });
      gem(pen, light(look, green, 0.6), [[-0.14, -0.36], [0.14, -0.36], [0.2, -0.16], [0, -0.04], [-0.2, -0.16]], { table: 0.5 });
      for (const s of [-1, 1]) {
        gem(pen, green, [[s * 0.12, -0.72], [s * 0.18, -0.92], [s * 0.34, -0.92], [s * 0.4, -0.72], [s * 0.26, -0.62]]);
        eyes(pen, light(look, green), [[s * 0.26, -0.78]], 0.054, sleepy);
      }
      gem(pen, green, [[-0.26, -0.74], [0.26, -0.74], [0.46, -0.56], [0.3, -0.38], [-0.3, -0.38], [-0.46, -0.56]], { table: 0.66 });
      pen.arc(distinct(light(look, green), [look.ink, look.pale], 90), 0.024, 0, -0.72, 0.24, 0.24 * Math.PI, 0.76 * Math.PI);
      for (const s of [-1, 1]) {
        gem(pen, green, [[s * 0.18, -0.26], [s * 0.26, -0.24], [s * 0.18, 0], [s * 0.04, 0]]);
        gem(pen, gold, [[s * 0.03, -0.66], [s * 0.06, -0.62], [s * 0.03, -0.58], [0, -0.62]], { rim: 0 });
      }
    },
  },
  { // Duckling of citrine
    hue: 'gold',
    hat: [0.2, -0.92],
    draw: (pen, rock, sleepy) => {
      const { look, gold, red } = rock;
      const down = light(look, gold, 0.22);
      for (const x of [-0.12, 0.1]) {
        pen.line(red, 0.05, [x, -0.14], [x, -0.02]);
        gem(pen, red, [[x - 0.05, 0.01], [x, -0.07], [x + 0.16, 0.01]]);
      }
      gem(pen, down, [[-0.62, -0.5], [-0.34, -0.42], [0.12, -0.52], [0.34, -0.34], [0.22, -0.12], [-0.24, -0.1], [-0.48, -0.26]], { heart: [-0.04, -0.3], table: 0.3 });
      gem(pen, gold, [[-0.4, -0.5], [0.02, -0.42], [0.06, -0.28], [-0.18, -0.18], [-0.32, -0.3]]);
      gem(pen, red, [[0.4, -0.78], [0.66, -0.68], [0.62, -0.6], [0.38, -0.6]]);
      gem(pen, down, [[-0.04, -0.76], [0.08, -0.94], [0.32, -0.94], [0.45, -0.76], [0.38, -0.56], [0.16, -0.48], [0, -0.56]], { heart: [0.2, -0.72], table: 0.5 });
      for (const [x, t] of [[0.12, -0.08], [0.2, 0.02]]) crystal(pen, gold, [x, -0.92], [x + t, -1.08], 0.03);
      eyes(pen, down, [[0.27, -0.74]], 0.044, sleepy);
    },
  },
  { // Crab of garnet
    hue: 'red',
    hat: [0, -0.6],
    wide: true,
    draw: (pen, rock, sleepy) => {
      const { look, red } = rock;
      for (const s of [-1, 1]) {
        for (const k of [0, 1, 2]) {
          const joint: Dot = [s * (0.52 + k * 0.05), -0.36 + k * 0.1];
          pen.line(deep(look, red, 0.6), 0.09, [s * 0.3, -0.26], joint, [s * (0.6 - k * 0.12), 0]);
          pen.line(red, 0.058, [s * 0.3, -0.26], joint, [s * (0.6 - k * 0.12), 0]);
        }
        pen.line(deep(look, red, 0.6), 0.13, [s * 0.34, -0.4], [s * 0.56, -0.6]);
        pen.line(red, 0.1, [s * 0.34, -0.4], [s * 0.56, -0.6]);
        gem(pen, red, [[s * 0.44, -0.6], [s * 0.42, -0.84], [s * 0.6, -1.0], [s * 0.58, -0.84], [s * 0.7, -0.78], [s * 0.76, -0.94], [s * 0.82, -0.72], [s * 0.66, -0.56]], { heart: [s * 0.6, -0.72] });
        pen.line(deep(look, red, 0.6), 0.07, [s * 0.14, -0.5], [s * 0.15, -0.7]);
        gem(pen, look.pale, Array.from({ length: 6 }, (_, i) => polar(0.085, (i / 6) * TAU, s * 0.15, -0.74)));
        eyes(pen, look.pale, [[s * 0.14, -0.74]], 0.04, sleepy);
      }
      gem(pen, red, [[-0.28, -0.58], [0.28, -0.58], [0.46, -0.38], [0.3, -0.12], [-0.3, -0.12], [-0.46, -0.38]], { table: 0.6 });
      pen.arc(distinct(light(look, red, 0.3), [look.ink, look.pale], 90), 0.022, 0, -0.42, 0.13, 0.2 * Math.PI, 0.8 * Math.PI);
    },
  },
  { // Turtle under a tourmaline
    hue: 'green',
    hat: [-0.12, -0.7],
    wide: true,
    draw: (pen, rock, sleepy) => {
      const { look, green, blue, gold } = rock;
      const skin = lerpColor(gold, look.pale, 0.3);
      for (const x of [-0.36, 0.14]) gem(pen, skin, [[x - 0.1, 0], [x - 0.08, -0.2], [x + 0.12, -0.2], [x + 0.14, 0]]);
      gem(pen, skin, [[-0.52, -0.16], [-0.74, -0.08], [-0.5, -0.06]]);
      gem(pen, skin, [[0.26, -0.24], [0.36, -0.52], [0.5, -0.64], [0.7, -0.56], [0.74, -0.42], [0.58, -0.32], [0.46, -0.14]], { heart: [0.54, -0.44], table: 0.4 });
      eyes(pen, skin, [[0.59, -0.49]], 0.04, sleepy);
      smile(pen, skin, 0.63, -0.38);
      const dome: Dot[] = [[-0.62, -0.18], [-0.52, -0.48], [-0.28, -0.7], [0.06, -0.7], [0.3, -0.48], [0.4, -0.18]];
      gem(pen, green, dome, { heart: [-0.12, -0.36] });
      gem(pen, blue, [[-0.36, -0.42], [-0.12, -0.6], [0.14, -0.42], [0.08, -0.24], [-0.32, -0.24]], { table: 0.5 });
      gem(pen, gold, [[-0.64, -0.2], [0.42, -0.2], [0.36, -0.1], [-0.58, -0.1]]);
    },
  },
  { // Kitten of smoky quartz
    hue: 'smoke',
    hat: [0, -0.86],
    draw: (pen, rock, sleepy) => {
      const { look, smoke, rose } = rock;
      const line = distinct(light(look, smoke), [look.ink, look.pale], 90);
      gem(pen, smoke, [[0.2, -0.04], [0.52, -0.08], [0.66, -0.34], [0.56, -0.6], [0.48, -0.34], [0.2, -0.2]]);
      gem(pen, smoke, [[-0.18, -0.46], [0.18, -0.46], [0.28, -0.2], [0.24, 0], [-0.24, 0], [-0.28, -0.2]], { table: 0.4 });
      for (const s of [-1, 1]) {
        gem(pen, smoke, [[s * 0.08, -0.8], [s * 0.3, -1.04], [s * 0.36, -0.68]]);
        pen.facet(rose, [s * 0.17, -0.82], [s * 0.28, -0.95], [s * 0.3, -0.76]);
        gem(pen, light(look, smoke, 0.4), [[s * 0.03, 0], [s * 0.05, -0.12], [s * 0.18, -0.12], [s * 0.2, 0]]);
      }
      gem(pen, smoke, [[-0.2, -0.86], [0.2, -0.86], [0.38, -0.66], [0.3, -0.46], [0, -0.38], [-0.3, -0.46], [-0.38, -0.66]], { heart: [0, -0.62], table: 0.6 });
      eyes(pen, light(look, smoke), [[-0.15, -0.65], [0.15, -0.65]], 0.048, sleepy);
      gem(pen, rose, [[-0.04, -0.57], [0.04, -0.57], [0, -0.51]]);
      for (const s of [-1, 1]) {
        pen.arc(line, 0.018, s * 0.04, -0.51, 0.04, 0.3, 2.8);
        for (const k of [-0.03, 0.03]) pen.line(line, 0.012, [s * 0.2, -0.53], [s * 0.42, -0.54 + k * 2]);
      }
    },
  },
  { // Elephant of aquamarine
    hue: 'blue',
    hat: [0.32, -0.96],
    draw: (pen, rock, sleepy) => {
      const { look, blue, rose } = rock;
      const hide = light(look, blue, 0.24);
      for (const x of [-0.42, -0.14, 0.1]) gem(pen, hide, [[x - 0.1, 0], [x - 0.09, -0.26], [x + 0.1, -0.26], [x + 0.12, 0]]);
      gem(pen, hide, [[-0.58, -0.3], [-0.46, -0.62], [-0.1, -0.72], [0.22, -0.6], [0.24, -0.24], [-0.1, -0.14], [-0.5, -0.16]], { heart: [-0.18, -0.4], table: 0.4 });
      pen.line(deep(look, hide, 0.6), 0.03, [-0.57, -0.44], [-0.7, -0.24]);
      gem(pen, hide, [[0.5, -0.62], [0.62, -0.4], [0.74, -0.34], [0.84, -0.46], [0.94, -0.42], [0.84, -0.2], [0.64, -0.18], [0.44, -0.36]], { heart: [0.68, -0.32] });
      gem(pen, hide, [[0.04, -0.76], [0.2, -0.98], [0.44, -0.96], [0.6, -0.72], [0.54, -0.44], [0.3, -0.34], [0.1, -0.44]], { heart: [0.34, -0.68], table: 0.5 });
      eyes(pen, hide, [[0.44, -0.68]], 0.042, sleepy);
      smile(pen, hide, 0.42, -0.46);
      const ear: Dot[] = [[0.2, -0.92], [0.24, -0.6], [0.1, -0.38], [-0.12, -0.44], [-0.2, -0.7], [-0.04, -0.94]];
      gem(pen, hide, ear, { table: 0 });
      pen.facet(lerpColor(rose, look.pale, 0.2), ...ear.map((p) => between([0.03, -0.68], p, 0.5)));
    },
  },
];

/** The nurse, a goose of pearl with a cap and an apron. What it holds: 0 a feather duster, 1 a hot water bottle, 2 a listening horn. */
function nurse(pen: Pen, rock: Rock, tool: number, apron: string) {
  const { look, pearl, red, gold, rose, blue } = rock;
  for (const x of [-0.12, 0.1]) {
    pen.line(gold, 0.05, [x, -0.2], [x, -0.02]);
    gem(pen, gold, [[x - 0.05, 0.01], [x, -0.08], [x + 0.18, 0.01]]);
  }
  gem(pen, pearl, [[-0.66, -0.62], [-0.3, -0.62], [0.12, -0.72], [0.3, -0.5], [0.24, -0.24], [-0.1, -0.16], [-0.42, -0.28]], { heart: [-0.08, -0.44], table: 0.3 });
  gem(pen, pearl, [[-0.02, -0.66], [0.04, -1.0], [0.16, -1.04], [0.22, -0.94], [0.26, -0.6]], { heart: [0.12, -0.8] });
  gem(pen, apron, [[0.02, -0.7], [0.27, -0.66], [0.36, -0.42], [0.28, -0.16], [-0.06, -0.14], [-0.08, -0.4]], { table: 0.6 });
  pen.facet(look.pale, [0.06, -0.4], [0.14, -0.46], [0.22, -0.4], [0.14, -0.29]);
  gem(pen, gold, [[0.36, -1.14], [0.62, -1.05], [0.58, -0.98], [0.34, -0.98]]);
  gem(pen, pearl, [[-0.03, -1.1], [0.08, -1.26], [0.28, -1.26], [0.4, -1.1], [0.32, -0.94], [0.12, -0.9]], { table: 0.5 });
  eyes(pen, pearl, [[0.25, -1.1]], 0.036);
  gem(pen, apron, [[0.0, -1.2], [-0.02, -1.4], [0.3, -1.44], [0.32, -1.24]], { table: 0.5 });
  const hand: Dot = [0.56, -0.66];
  if (tool === 0) {
    pen.line(deep(look, red, 0.6), 0.055, [0.44, -0.52], [0.78, -0.94]);
    pen.line(red, 0.03, [0.44, -0.52], [0.78, -0.94]);
    for (let i = 0; i < 7; i++) crystal(pen, nth([rose, blue, gold], i), [0.78, -0.94], polar(0.27, -2.5 + i * 0.56, 0.8, -0.98), 0.05);
  } else if (tool === 1) {
    gem(pen, red, [[0.46, -0.7], [0.72, -0.72], [0.78, -0.4], [0.68, -0.32], [0.48, -0.34], [0.42, -0.44]], { table: 0.6 });
    gem(pen, gold, [[0.54, -0.71], [0.55, -0.8], [0.64, -0.8], [0.64, -0.72]]);
  } else {
    pen.line(deep(look, gold, 0.6), 0.055, [0.4, -1.02], [0.62, -0.8]);
    gem(pen, gold, [[0.56, -0.86], [0.66, -0.9], [0.86, -0.78], [0.72, -0.62]]);
  }
  gem(pen, pearl, [[-0.36, -0.62], [0.06, -0.66], hand, [0.42, -0.5], [0.1, -0.42], [-0.22, -0.4]], { heart: [0.02, -0.54] });
}

// ── The geodes ─────────

interface Geode {
  /** Colour of the crystals in the hollow */
  core: string;
  layers: readonly string[];
  /** How rough it is, one number per corner */
  edge: readonly number[];
}

const CORNERS = 18;

const stone = (edge: readonly number[], rx: number, ry: number, y: number, rough: number): Dot[] => Array.from({ length: CORNERS }, (_, i) => {
  const a = (i / CORNERS) * TAU - Math.PI / 2;
  const r = 1 + (edge[i] - 0.5) * rough;
  return [Math.cos(a) * rx * r * (1 + Math.sin(a) * 0.1), y + Math.sin(a) * ry * r];
});

function crust(pen: Pen, rock: Rock, { edge }: Geode, outline: readonly Dot[], heart: Dot) {
  const { look, shell } = rock;
  pen.poly(shell, outline, 0.03);
  outline.forEach((a, i) => {
    const b = nth(outline, i + 1);
    const lit = Math.cos(Math.atan2((a[1] + b[1]) / 2 - heart[1], (a[0] + b[0]) / 2 - heart[0]) + 2.2);
    const tone = lit > 0.4 ? light(look, shell, 0.22 + edge[i] * 0.2) : lit > -0.3 ? light(look, shell, edge[i] * 0.16) : deep(look, shell, 0.16 + edge[i] * 0.24);
    pen.facet(tone, a, b, between(b, heart, 0.3 + edge[i] * 0.3), between(a, heart, 0.3 + edge[(i + 1) % CORNERS] * 0.3));
  });
  outline.forEach((a, i) => {
    if (edge[(i * 7) % CORNERS] > 0.45) pen.facet(edge[i] < 0.5 ? deep(look, shell, 0.4) : light(look, shell, 0.36), ...[0, 1, 2, 3].map((k) => polar(0.022 + edge[(i + k) % CORNERS] * 0.026, k * 1.6 + i, ...between(a, heart, 0.24 + edge[(i + 5) % CORNERS] * 0.7))));
  });
}

/** Rings of agate round a hollow with crystals that point to the middle. Returns the crystals in front. */
function hollow(pen: Pen, rock: Rock, { core, layers, edge }: Geode, rx: number, ry: number, y: number, creatureInside: boolean): () => void {
  const { look } = rock;
  layers.forEach((layer, k) => {
    const t = 1 - (k / layers.length) * 0.32;
    pen.poly(layer, stone(edge.map((e, i) => mix(e, nth(edge, i + 5), k / layers.length)), rx * t, ry * t, y, 0.2), k ? 0 : 0.022);
  });
  const [hx, hy] = [rx * 0.7, ry * 0.7];
  const cave = stone(nth([edge], 0).map((_, i) => nth(edge, i + 5)), hx, hy, y, 0.2);
  pen.poly(deep(look, core, 0.5), cave, 0.016);
  // Long and short ones, so that it never looks like teeth
  const spike = (i: number, front: boolean) => {
    const a = ((i + 0.5) / 15) * TAU - Math.PI / 2 + (nth(edge, i) - 0.5) * 0.34;
    const long = front ? 0.16 + nth(edge, i + 3) * 0.2 : [0.86, 0.42, 0.66][i % 3] * (0.75 + nth(edge, i + 3) * 0.35);
    const root: Dot = [Math.cos(a) * hx * 1.02, y + Math.sin(a) * hy * 1.02];
    const aim: Dot = [(nth(edge, i + 9) - 0.5) * hx * 0.7, y + (nth(edge, i + 11) - 0.5) * hy * 0.7];
    crystal(pen, nth([core, light(look, core, 0.4), deep(look, core, 0.18)], i), root, between(root, aim, long), Math.min(hx, hy) * (0.15 + nth(edge, i + 7) * 0.09));
  };
  const low = (i: number) => i > 4 && i < 10;
  for (const turn of [0, 2, 1]) for (let i = turn; i < 15; i += 3) if (!low(i)) spike(i, false);
  if (!creatureInside) for (let i = 5; i < 10; i++) spike(i, false);
  return () => {
    if (creatureInside) for (let i = 5; i < 10; i++) spike(i, true);
  };
}

const zigzag = (edge: readonly number[], x0: number, x1: number, y: number, teeth: number, high: number): Dot[] => Array.from({ length: teeth + 1 }, (_, i): Dot => [mix(x0, x1, i / teeth), y + (i % 2 ? -1 : 1) * high * (0.6 + nth(edge, i) * 0.8)]);

/** One stone and who comes out of it. The nest is at y = 0, a stone is about one unit tall. */
function hatch(pen: Pen, rock: Rock, geode: Geode, state: number, creature: (pen: Pen, x: number, y: number, size: number, hat?: (pen: Pen) => void) => void) {
  const { look, gold, shell } = rock;
  const { edge, layers, core } = geode;
  const shards = (spots: readonly Dot[]) => spots.forEach(([x, y], i) => {
    gem(pen, shell, [[x - 0.08, y], [x - 0.04, y - 0.09], [x + 0.06, y - 0.07], [x + 0.1, y]]);
    pen.facet(nth(layers, i), [x - 0.08, y], [x + 0.1, y], [x + 0.08, y - 0.025], [x - 0.07, y - 0.025]);
  });
  if (state === 0) { // A window has broken out of the front
    crust(pen, rock, geode, stone(edge, 0.56, 0.52, -0.5, 0.2), [0, -0.5]);
    const front = hollow(pen, rock, geode, 0.46, 0.42, -0.48, true);
    creature(pen, 0.0, -0.14, 0.56);
    front();
    shards([[-0.62, 0.02], [0.6, 0.03]]);
  } else if (state === 1) { // Opened like an egg, with the lid for a hat
    const outline = stone(edge, 0.5, 0.56, -0.52, 0.14);
    const rim = zigzag(edge, -0.54, 0.54, -0.46, 9, 0.07);
    const back = (y: number, grow: number): Dot[] => Array.from({ length: 14 }, (_, i) => polar(1, (i / 14) * TAU)).map(([x, z]): Dot => [x * (0.49 - grow), y + z * (0.13 - grow * 0.4)]);
    gem(pen, shell, back(-0.52, 0));
    layers.slice(0, 3).forEach((layer, k) => pen.facet(layer, ...back(-0.52, 0.02 + k * 0.03)));
    pen.facet(deep(look, core, 0.6), ...back(-0.52, 0.12));
    for (let i = 0; i < 9; i++) crystal(pen, i % 2 ? core : light(look, core, 0.35), [-0.32 + i * 0.08, -0.5], [-0.26 + i * 0.065, -0.68 - nth(edge, i) * 0.1], 0.035);
    creature(pen, 0, -0.34, 0.68, (p) => { // The lid
      gem(p, shell, [[-0.3, 0.02], [-0.24, -0.16], [-0.06, -0.27], [0.14, -0.24], [0.28, -0.12], [0.31, 0.02], [0.2, -0.05], [0.1, 0.03], [0, -0.05], [-0.1, 0.03], [-0.2, -0.05]], { heart: [0, -0.06] });
      p.line(nth(layers, 1), 0.03, [-0.26, -0.03], [-0.2, -0.09], [-0.1, -0.02], [0, -0.09], [0.1, -0.02], [0.2, -0.09], [0.27, -0.03]);
    });
    const cup = (c: Ctx) => {
      for (const point of rim) c.lineTo(...point);
      c.lineTo(0.8, 0.3);
      c.lineTo(-0.8, 0.3);
      c.closePath();
    };
    pen.clip(cup, () => {
      crust(pen, rock, geode, outline, [0, -0.4]);
      pen.clip((c) => {
        for (const point of outline) c.lineTo(...point);
        c.closePath();
      }, () => {
        layers.slice(0, 4).forEach((layer, k) => pen.stroke(layer, 0.05, (c) => rim.forEach(([x, y]) => c.lineTo(x, y + 0.02 + (3 - k) * 0.034))));
        pen.line(deep(look, shell, 0.72), 0.036, ...rim);
      });
    });
    shards([[0.66, 0.02]]);
  } else if (state === 2) { // Split from top to bottom
    for (const s of [-1, 1]) pen.at(s * 0.36, -0.02, 1, (half) => {
      crust(half, rock, geode, stone(edge, 0.38, 0.52, -0.5, 0.18), [0, -0.5]);
      hollow(half, rock, geode, 0.3, 0.43, -0.49, false);
    }, s * 0.24, s < 0);
    creature(pen, 0, 0.05, 0.66);
  } else if (state === 3) { // Only a hole, and somebody looks out
    crust(pen, rock, geode, stone(edge, 0.52, 0.58, -0.55, 0.14), [0, -0.5]);
    const star = Array.from({ length: 14 }, (_, i) => polar((i % 2 ? 0.24 : 0.35) * (0.85 + edge[i] * 0.3), (i / 14) * TAU, 0.0, -0.56));
    pen.poly(nth(layers, 0), star.map((p) => between([0, -0.56], p, 1.14)), 0.02);
    pen.facet(nth(layers, 1), ...star);
    pen.poly(deep(look, core, 0.66), star.map((p) => between([0, -0.56], p, 0.86)), 0);
    pen.clip((c) => {
      for (const p of star) c.lineTo(...between([0, -0.56], p, 0.86));
      c.closePath();
    }, () => creature(pen, 0, -0.14, 0.62));
    for (const [i, reach] of [[1, 0.5], [6, 0.46], [11, 0.44]]) {
      const from = between([0, -0.56], star[i], 1.1);
      const out = polar(reach, (i / 14) * TAU + 0.16, 0, -0.56);
      const bend = between(from, out, 0.5);
      pen.line(look.ink, 0.016, from, [bend[0] + 0.03, bend[1] - 0.03], out);
    }
  } else { // Not yet. There is light in the cracks.
    crust(pen, rock, geode, stone(edge, 0.5, 0.57, -0.54, 0.14), [0, -0.5]);
    const crack: Dot[] = [[-0.36, -0.62], [-0.22, -0.52], [-0.12, -0.66], [0.02, -0.5], [0.12, -0.64], [0.26, -0.5], [0.4, -0.62]];
    for (const branch of [crack, [[0.02, -0.5], [-0.04, -0.34], [0.06, -0.22]] as Dot[], [[-0.12, -0.66], [-0.08, -0.82], [-0.18, -0.92]] as Dot[]]) {
      pen.line(look.ink, 0.06, ...branch);
      pen.line(light(look, gold, 0.4), 0.032, ...branch);
    }
  }
}

function nest(pen: Pen, rock: Rock, own: readonly number[]) {
  const { look } = rock;
  pen.disc(withAlpha(look.ink, look.night ? 0.4 : 0.2), 0, 0.12, 0.92, 0.14);
  const straw = lerpColor(rock.gold, rock.smoke, 0.45);
  for (let i = 0; i < 26; i++) {
    const t = nth(own, i) * 0.6 + (i / 26) * 0.4;
    const x = mix(-0.78, 0.78, (i + nth(own, i + 3) * 0.8) / 26);
    const y = 0.04 + t * 0.06;
    pen.line(deep(look, straw, i % 3 ? 0.3 : 0.55), 0.034, [x - 0.14, y + (nth(own, i + 1) - 0.5) * 0.14], [x + 0.14, y + (nth(own, i + 5) - 0.5) * 0.14]);
    pen.line(i % 3 ? straw : light(look, straw, 0.3), 0.02, [x - 0.14, y + (nth(own, i + 1) - 0.5) * 0.14], [x + 0.14, y + (nth(own, i + 5) - 0.5) * 0.14]);
  }
  }

/** The rim of the nest in front of the stone */
function nestFront(pen: Pen, rock: Rock, colors: readonly string[], own: readonly number[]) {
  const { look } = rock;
  const straw = lerpColor(rock.gold, rock.smoke, 0.45);
  for (let i = 0; i < 22; i++) {
    const x = mix(-0.66, 0.66, (i + nth(own, i + 2) * 0.8) / 22);
    const y = 0.13 - (x / 0.7) ** 2 * 0.1 - (i % 3) * 0.028;
    const [a, b] = [(nth(own, i + 4) - 0.5) * 0.12 - x * 0.05, (nth(own, i + 7) - 0.5) * 0.12 + x * 0.05];
    pen.line(deep(look, straw, i % 3 ? 0.3 : 0.55), 0.036, [x - 0.15, y + a], [x + 0.15, y - b]);
    pen.line(i % 3 ? straw : light(look, straw, 0.35), 0.022, [x - 0.15, y + a], [x + 0.15, y - b]);
  }
  for (const [i, x] of [-0.86, -0.7, 0.74, 0.9].entries()) gem(pen, nth(colors, i), [[x - 0.09, 0.14], [x - 0.07, 0.04], [x + 0.02, 0], [x + 0.09, 0.06], [x + 0.08, 0.14]], { table: 0.4 });
}

/** A warm lamp on a cord */
function lamp(pen: Pen, rock: Rock, x: number, y: number, color: string) {
  const { look, gold } = rock;
  pen.facet(withAlpha(gold, look.night ? 0.2 : 0.26), [x - 0.16, y], [x + 0.16, y], [x + 0.62, y + 1.1], [x - 0.62, y + 1.1]);
  pen.line(look.ink, 0.022, [x, y - 0.42], [x, y - 0.16]);
  pen.disc(light(look, gold, 0.6), x, y + 0.01, 0.08, 0.06);
  gem(pen, color, [[x - 0.05, y - 0.2], [x + 0.05, y - 0.2], [x + 0.2, y], [x - 0.2, y]], { heart: [x - 0.02, y - 0.12] });
}

const ACROSS = 1.92;
const DOWN = 1.5;

// scheme-mode: semantic
export const geodeCreatureNursery: PatternGenerator = {
  name: 'geode-creature-nursery',
  displayName: 'Geode Creature Nursery',
  description:
    'Geodes break open like eggs, and creatures cut from crystal hatch: quartz hedgehogs, a small amethyst dragon, a snail with an opal house. Warm lamps hang over the nests, and a goose nurse dusts the stones.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const geodeSize = getParam(options, paramDefs, 'geodeSize');
    const hatching = getParam(options, paramDefs, 'hatching');
    const bands = Math.round(getParam(options, paramDefs, 'bands'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.226, 54);
    const scene = rolls(forkRand(rand), 10);
    const deck = forkRand(rand);
    const cellAt = forkPlaces(rand);
    const edgeAt = forkPlaces(rand);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const at = (hue: number, level: number) => near(look, hue, level);

    const [red, rose, gold, green, blue, plum] = [at(8, 0.5), at(345, 0.7), at(44, 0.76), at(145, 0.5), at(205, 0.52), at(285, 0.46)];
    const rock: Rock = {
      look, red, rose, gold, green, blue, plum,
      clear: lerpColor(pale, blue, 0.18),
      smoke: lerpColor(lerpColor(ink, pale, 0.55), at(24, 0.5), 0.3),
      shell: lerpColor(lerpColor(ink, pale, night ? 0.44 : 0.3), at(20, 0.36), 0.46),
      pearl: lerpColor(pale, rose, 0.1),
      opal: [rose, blue, gold, green, plum].map((color) => lerpColor(color, pale, 0.42)),
    };
    const jewels = [plum, blue, green, rose, gold, red];

    // Agate: rings round every nest. Those of neighbours flow together.
    const wash = nth([green, plum, rose], scene[0] * 3);
    const second = nth([rose, green, blue, plum, blue, green], Math.floor(scene[0] * 3) + 3 * Math.floor(scene[1] * 2));
    const ground = night ? lerpColor(bg, toned(look, wash, 0.16), 0.6) : lerpColor(lerpColor(bg, pale, 0.4), wash, single ? 0.12 : 0.3);
    const ring = (k: number) => {
      if (night) return toned(look, k % 2 ? wash : second, [0.24, 0.34, 0.2, 0.3][k % 4]);
      return lerpColor(k % 2 ? wash : second, pale, [0.42, 0.72, 0.52, 0.86][k % 4]);
    };
    pen.flat(ring(1), -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const cells: { x: number; y: number; row: number; col: number; own: number[]; edge: number[] }[] = [];
    const [slideX, slideY] = [(scene[2] - 0.5) * ACROSS, (scene[3] - 0.5) * DOWN];
    for (let row = Math.floor((-halfY - slideY - 1) / DOWN); (row - 0.9) * DOWN + slideY < halfY; row++) for (let col = Math.floor((-halfX - slideX) / ACROSS) - 1; (col - 1) * ACROSS + slideX < halfX; col++) {
      const own = rolls(cellAt(row, col), 12);
      const edge = rolls(edgeAt(row, col), 24);
      cells.push({ x: (col + wrapIndex(row, 2) * 0.5) * ACROSS + slideX + (own[0] - 0.5) * 0.18, y: row * DOWN + slideY + (own[1] - 0.5) * 0.18, row, col, own, edge });
    }
    const most = 7;
    for (let k = 0; k < bands + 1; k++) {
      const t = k / (bands + 1);
      const [rx, ry] = [mix(1.24, 0.82, t), mix(1.08, 0.66, t)];
      const color = k === bands ? ground : ring(k + 2 + (most - bands));
      for (const { x, y, edge } of cells) {
        const outline = Array.from({ length: 12 }, (_, i): Dot => {
          const a = (i / 12) * TAU;
          const r = 1 + (mix(edge[i], edge[i + 8], t) - 0.5) * 0.22;
          return [x + Math.cos(a) * rx * r, y - 0.44 + Math.sin(a) * ry * r];
        });
        pen.form(color, (c) => traceSmooth(c, outline), 0);
      }
    }

    const shuffle = <T,>(list: readonly T[]) => list.map((item) => ({ item, order: deck() })).sort((a, b) => a.order - b.order).map(({ item }) => item);
    const kinds = shuffle(CREATURES);
    for (const { x, y, row, col, own } of cells) if (own[4] < 0.62) lamp(pen, rock, x + (own[5] < 0.5 ? -0.46 : 0.46), y - 1.02, nth([red, green, blue, gold], col + row * 5));
    for (const { x, y, row, col, own, edge } of cells) {
      if (Math.abs(x) - 1.2 > halfX || y - 1.7 > halfY || y + 0.4 < -halfY) continue;
      const order = col + row * 5;
      const kind = nth(kinds, order);
      const hue = rock[kind.hue];
      const core = distinct(hue, [nth(jewels, order * 5 + scene[4] * 6), ...jewels], 100);
      const layers = Array.from({ length: Math.max(2, bands) }, (_, k) => nth([pale, lerpColor(core, pale, 0.35), nth(jewels, order * 5 + 2), lerpColor(pale, gold, 0.3), deep(look, core, 0.3)], k));
      const state = own[2] < hatching * 1.12 ? nth([0, 1, 2, 0, 3, 1, 2], col * 2 + row * 3 + scene[5] * 7) : own[3] < 0.4 ? 3 : 4;
      const shown = state === 3 && kind.wide ? 0 : state;
      pen.at(x, y, 1, (spot) => {
        nest(spot, rock, own);
        const size = geodeSize * (0.92 + own[6] * 0.28);
        spot.at(0, 0.02, size, (p) => hatch(p, rock, { core, layers, edge }, shown, (q, cx, cy, s, hat) => q.at(cx, cy, s, (r) => {
          kind.draw(r, rock, own[7] < 0.16);
          if (hat && kind.hat) r.at(...kind.hat, 0.92, hat, -0.12);
        }, 0, own[8] < 0.5)));
        nestFront(spot, rock, [core, hue, gold, rose], own);
        // Visitors in the gaps
        const side = own[9] < 0.5 ? -1 : 1;
        if (wrapIndex(col * 2 + row, 5) === 0) spot.at(side * 0.98, 0.16, 0.74, (p) => nurse(p, rock, wrapIndex(col + row * 2, 3), nth([blue, red, green], order)), 0, side > 0);
        else if (own[10] < hatching * 0.62) spot.at(side * 0.9, 0.2, 0.36, (p) => nth(kinds, order + 6).draw(p, rock, false), 0, side > 0);
      });
    }
    ctx.restore();
  },
};
