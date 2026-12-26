import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tasselSize', label: 'Tassel Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'mice', label: 'Mice', min: 0.3, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'clothPlans', label: 'Cloth Plans', min: 0, max: 1, step: 0.05, defaultValue: 0.95 },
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

// ── People, one unit tall, standing on y = 0 ─────────

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top';

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

function drawHat(pen: Pen, hat: Hat, color: string, front: boolean) {
  const { look } = pen;
  const dome = (low = -0.42, high = -1.5) => (c: Ctx) => {
    c.moveTo(-1.06, low);
    c.bezierCurveTo(-1.1, high, 1.08, high, 1.04, low - 0.06);
    c.quadraticCurveTo(0, low - 0.22, -1.06, low);
  };
  if (hat === 'cap') {
    pen.form(color, dome());
    pen.form(deep(look, color, 0.2), (c) => {
      if (front) {
        c.moveTo(-0.7, -0.56);
        c.quadraticCurveTo(0, -0.2, 0.7, -0.56);
        c.quadraticCurveTo(0, -0.82, -0.7, -0.56);
      } else {
        c.moveTo(0.3, -0.58);
        c.quadraticCurveTo(1.1, -0.72, 1.62, -0.36);
        c.quadraticCurveTo(1, -0.4, 0.3, -0.4);
      }
      c.closePath();
    });
  } else if (hat === 'bobble') {
    pen.form(color, dome(-0.4, -1.7));
    pen.limb(light(look, color, 0.4), [[-1.02, -0.46], [0, -0.62], [1, -0.5]], [0.17, 0.17, 0.17]);
    pen.ball(light(look, color, 0.5), 0, -1.5, 0.3);
  } else if (hat === 'straw') {
    pen.ball(color, 0, -0.55, 1.75, 0.36, front ? 0 : -0.06);
    pen.form(color, (c) => {
      c.moveTo(-0.86, -0.6);
      c.bezierCurveTo(-0.84, -1.6, 0.8, -1.6, 0.84, -0.64);
      c.quadraticCurveTo(0, -0.42, -0.86, -0.6);
    });
    pen.stroke(distinct(color, [near(look, 4, 0.42), look.ink, look.pale], 80), 0.16, (c) => {
      c.moveTo(-0.84, -0.72);
      c.quadraticCurveTo(0, -0.52, 0.82, -0.74);
    });
  } else if (hat === 'top') {
    pen.box(color, -0.72, -1.75, 1.44, 1.15, [0.12, 0.12, 0, 0]);
    pen.box(color, -1.3, -0.74, 2.6, 0.2, 0.1);
    pen.flat(distinct(color, [near(look, 4, 0.42), look.pale], 80), -0.7, -0.98, 1.4, 0.22);
  } else if (hat === 'baker') {
    for (const [x, y, r] of [[-0.62, -1.42, 0.52], [0.6, -1.42, 0.5], [0, -1.66, 0.6]]) pen.ball(color, x, y, r);
    pen.box(color, -0.82, -1.36, 1.64, 0.88, 0.1);
    pen.flat(color, -0.7, -1.5, 1.4, 0.4);
    for (const x of [-0.36, 0.02, 0.4]) pen.line(deep(look, color, 0.22), 0.05, [x, -1.24], [x + 0.02, -0.82]);
  } else if (hat === 'scarf' || hat === 'veil') {
    pen.form(color, (c) => {
      c.moveTo(front ? 1.02 : 0.8, -0.36);
      c.bezierCurveTo(1, -1.5, -0.7, -1.6, -1.12, -0.5);
      c.quadraticCurveTo(-1.34, 0.4, -0.9, front ? 0.3 : 0.95);
      c.quadraticCurveTo(-0.8, 0, front ? -0.72 : -0.5, -0.3);
      c.quadraticCurveTo(0.1, -0.74, front ? 1.02 : 0.8, -0.36);
    });
    if (hat === 'scarf') pen.blob(color, [[-0.95, 0.5], [-1.5, 0.7], [-1.2, 0.9], [-1.3, 1.3], [-0.85, 1]]);
  } else if (hat === 'turban') {
    pen.blob(color, [[-1.12, -0.36], [-1.2, -1], [-0.5, -1.55], [0.4, -1.56], [1.12, -1.04], [1.06, -0.42], [0.1, -0.62]]);
    for (const k of [0, 1, 2]) pen.curve(deep(look, color, 0.35), 0.06, [[-1.05 + k * 0.26, -0.52 - k * 0.32], [-0.1 + k * 0.16, -0.74 - k * 0.3], [1 - k * 0.06, -0.66 - k * 0.3]]);
  } else if (hat === 'helmet') {
    pen.form(color, dome(-0.3, -1.62));
    pen.line(light(look, color, 0.5), 0.12, [-0.4, -1.1], [0.36, -1.12]);
  } else if (hat === 'band') pen.stroke(color, 0.24, (c) => {
    c.moveTo(-0.98, -0.36);
    c.quadraticCurveTo(0, -0.74, 0.94, -0.42);
  });
  else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
}

// ── The plane ─────────

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

/** Bold ornament over an area, for cloth, shells and tiles. Clip first. */
function ornament(pen: Pen, kind: number, color: string, second: string, [x0, y0, x1, y1]: readonly [number, number, number, number], step: number) {
  const gap = Math.max(step, 3.2 / pen.pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / gap), Math.ceil((y1 - y0) / gap)];
  const way = wrap(kind, 8);
  if (way === 0) for (let i = 0; i <= rows; i++) pen.flat(i % 4 === 2 ? second : color, x0, y0 + i * gap, x1 - x0, gap * 0.45);
  else if (way === 1) for (let i = 0; i <= cols; i++) pen.flat(i % 4 === 2 ? second : color, x0 + i * gap, y0, gap * 0.45, y1 - y0);
  else if (way === 3) for (let j = 0; j <= rows; j++) pen.stroke(j % 2 ? color : second, gap * 0.3, (c) => {
    for (let i = 0; i <= cols * 2; i++) c.lineTo(x0 + i * gap * 0.5, y0 + (j + (i % 2 ? 0 : 0.5)) * gap);
  });
  else for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
    const [x, y] = [x0 + (i + (j % 2 ? 0.5 : 0)) * gap, y0 + (j + 0.3) * gap];
    const tone = (i + j) % 3 ? color : second;
    if (way === 2) pen.disc(tone, x, y, gap * 0.27);
    else if (way === 4) { if ((i + j) % 2) pen.flat(color, x0 + i * gap, y0 + j * gap, gap, gap); }
    else if (way === 5) pen.facet(tone, [x, y - gap * 0.42], [x + gap * 0.32, y], [x, y + gap * 0.42], [x - gap * 0.32, y]);
    else if (way === 6) {
      for (let k = 0; k < 5; k++) pen.disc(color, ...polar(gap * 0.22, (k / 5) * TAU - 1.57, x, y), gap * 0.13);
      pen.disc(second, x, y, gap * 0.11);
    } else {
      pen.arc(color, gap * 0.13, x, y, gap * 0.42, 0, Math.PI);
      pen.arc(second, gap * 0.1, x, y, gap * 0.18, 0, Math.PI);
    }
  }
}

// ── Animals on two legs, one unit tall, standing on y = 0 ─────────

type Kind = 'mouse' | 'cat' | 'bear' | 'rabbit' | 'fox' | 'frog' | 'wombat' | 'beaver' | 'otter' | 'dog' | 'pig' | 'mole' | 'goat' | 'sheep' | 'kangaroo' | 'lion' | 'monkey' | 'penguin' | 'duck' | 'elephant' | 'hedgehog' | 'owl' | 'raccoon' | 'koala';

interface Coat {
  kind: Kind;
  base: string;
  mark: string;
  muzzle: string;
  nose: string;
  inner: string;
  /** For eyes and mouth on the fur, and on the muzzle */
  line: string;
  lip: string;
}
const FURS: Record<Kind, readonly [hue: number, level: number]> = {
  mouse: [-1, 0.66], cat: [32, 0.6], bear: [24, 0.38], rabbit: [-1, 0.86], fox: [18, 0.52], frog: [120, 0.55], wombat: [24, 0.44], beaver: [22, 0.36],
  otter: [24, 0.4], dog: [36, 0.72], pig: [350, 0.72], mole: [250, 0.46], goat: [-1, 0.9], sheep: [-1, 0.94], kangaroo: [22, 0.56], lion: [42, 0.68],
  monkey: [24, 0.4], penguin: [220, 0.2], duck: [48, 0.8], elephant: [215, 0.58], hedgehog: [28, 0.42], owl: [30, 0.46], raccoon: [-1, 0.52], koala: [-1, 0.6],
};

/** The natural colour as far as the palette has it, and clear of what lies behind */
function coatOf(look: Look, kind: Kind, behind: string, shift = 0): Coat {
  const [hue, level] = FURS[kind];
  const wanted = hue < 0 ? lerpColor(look.ink, look.pale, level) : near(look, hue, Math.max(0.12, Math.min(0.95, level + shift)));
  // A pale fur has its dark outline on a pale ground
  let base = level > 0.8 && !look.night ? wanted : distinct(behind, [wanted, light(look, wanted, 0.35), deep(look, wanted, 0.4), look.pale, look.ink], 58);
  // Fur is never so dark that eyes would have to be pale
  if (kind !== 'penguin') for (let k = 0; k < 7 && distinct(base, [look.ink, look.pale], 90) !== look.ink; k++) base = lerpColor(base, look.pale, 0.1);
  const muzzle = distinct(base, [kind === 'sheep' || kind === 'goat' ? deep(look, base, 0.24) : light(look, base, 0.62), deep(look, base, 0.35)], 34);
  const line = distinct(base, [look.ink, look.pale], 90);
  return { kind, base, mark: distinct(base, [deep(look, base, 0.45), light(look, base, 0.5)], 40), muzzle, nose: kind === 'pig' ? deep(look, base, 0.2) : line, inner: lerpColor(base, look.single ? look.pale : near(look, 355, 0.68), 0.6), line, lip: distinct(muzzle, [look.ink, look.pale], 90) };
}

/** The bend of an arm or a leg that points out and down */
function bent(from: Dot, to: Dot, upper: number, lower: number, side: number, way?: number): Dot {
  if (way) return elbow(from, to, upper, lower, way);
  const [a, b] = [elbow(from, to, upper, lower, 1), elbow(from, to, upper, lower, -1)];
  return a[0] * side + a[1] * 0.8 > b[0] * side + b[1] * 0.8 ? a : b;
}

/** Which animals have which ears */
const EARS: Partial<Record<Kind, 'round' | 'point' | 'long' | 'flop' | 'wide'>> = {
  mouse: 'wide', cat: 'point', bear: 'round', rabbit: 'long', fox: 'point', wombat: 'round', beaver: 'round', otter: 'round', dog: 'flop', pig: 'point', goat: 'flop', sheep: 'flop',
  kangaroo: 'long', lion: 'round', monkey: 'round', hedgehog: 'round', raccoon: 'point', koala: 'wide',
};

/** A head with a radius of one. `turn` from -1 to 1 looks to a side. */
function beastHead(pen: Pen, coat: Coat, mood: Mood = 'smile', turn = 0) {
  const { look } = pen;
  const { kind, base, mark, muzzle, nose, inner, line, lip } = coat;
  const ears = EARS[kind];
  const dx = turn * 0.3;
  if (kind === 'lion') pen.form(mark, (c) => {
    for (let i = 0; i < 14; i++) c.arc(...polar(1.12, (i / 14) * TAU, 0, 0.02), 0.34, (i / 14) * TAU - 1.3, (i / 14) * TAU + 1.3);
    c.closePath();
  });
  if (kind === 'hedgehog') pen.poly(mark, Array.from({ length: 34 }, (_, i): Dot => polar(i % 2 ? 1.08 : 1.48, (i / 34) * TAU, -dx * 0.6, -0.12)));
  if (kind === 'sheep') pen.form(base, (c) => {
    for (let i = 0; i < 10; i++) c.arc(...polar(0.92, (i / 10) * TAU, 0, -0.16), 0.4, (i / 10) * TAU - 1.2, (i / 10) * TAU + 1.2);
    c.closePath();
  });
  if (kind === 'goat') for (const s of [-1, 1]) pen.limb(light(look, nose, 0.35), [[s * 0.3, -0.7], [s * 0.5, -1.4], [s * 0.95, -1.66]], [0.17, 0.14, 0.04]);
  if (kind === 'elephant') for (const s of [-1, 1]) {
    const ear: Dot[] = [[s * 0.6, -0.72], [s * 1.35, -0.95], [s * 1.9, -0.35], [s * 1.7, 0.5], [s * 1.1, 0.75], [s * 0.7, 0.4]];
    pen.blob(base, ear);
    pen.blob(inner, ear.map(([x, y]): Dot => [s * 1.15 + (x - s * 1.15) * 0.66, y * 0.66 - 0.03]), 0);
  }
  if (ears) for (const s of [-1, 1]) {
    if (kind === 'otter') pen.ball(base, s * 0.9 + dx * 0.4, -0.5, 0.22);
    else if (ears === 'round') {
      pen.ball(base, s * 0.7 + dx * 0.4, -0.66, 0.34);
      pen.disc(inner, s * 0.7 + dx * 0.4, -0.64, 0.18);
    } else if (ears === 'wide') {
      pen.ball(base, s * 0.92 + dx * 0.4, -0.62, 0.55);
      pen.disc(inner, s * 0.92 + dx * 0.4, -0.6, 0.35);
    } else if (ears === 'point') {
      const up = kind === 'pig' ? 0.24 : 0;
      pen.poly(base, [[s * 0.2, -0.72], [s * 0.86, -1.36 + up], [s * 1.0, -0.2]]);
      pen.facet(inner, [s * 0.44, -0.74], [s * 0.8, -1.1 + up], [s * 0.84, -0.5]);
    } else if (ears === 'long') {
      pen.limb(base, [[s * 0.36, -0.6], [s * 0.48, -1.35], [s * (kind === 'rabbit' ? 0.62 : 0.86), -1.95]], [0.2, 0.3, 0.12]);
      pen.limb(inner, [[s * 0.4, -0.85], [s * 0.49, -1.35], [s * (kind === 'rabbit' ? 0.58 : 0.76), -1.76]], [0.08, 0.15, 0.05], 0);
    } else pen.limb(kind === 'dog' ? mark : muzzle, [[s * 0.66, -0.56], [s * 1.18, -0.3], [s * 1.2, 0.35]], [0.2, 0.3, 0.2]);
  }
  if (kind === 'frog') for (const s of [-1, 1]) pen.ball(base, s * 0.5 + dx, -0.72, 0.38);
  const wide = kind === 'frog' || kind === 'otter' ? 1.14 : kind === 'wombat' || kind === 'beaver' ? 1.08 : kind === 'goat' || kind === 'kangaroo' || kind === 'sheep' ? 0.8 : 1;
  const face = kind === 'sheep' ? muzzle : base;
  const skull: Dot[] = [[0, -0.92], [0.62 * wide, -0.76], [0.98 * wide, -0.12], [0.9 * wide, 0.5], [0.42 * wide, 0.9], [0, 0.96], [-0.42 * wide, 0.9], [-0.9 * wide, 0.5], [-0.98 * wide, -0.12], [-0.62 * wide, -0.76]];
  const outline = (c: Ctx) => traceSmooth(c, skull);
  pen.form(face, outline);
  pen.clip(outline, () => {
    if (kind === 'cat') for (const x of [-0.3, 0, 0.3]) pen.limb(mark, [[x * 1.2 + dx, -1], [x * 0.8 + dx, -0.5]], [0.11, 0.03], 0);
    if (kind === 'fox') for (const s of [-1, 1]) pen.disc(muzzle, s * 0.72 + dx, 0.62, 0.62, 0.5);
    if (kind === 'raccoon') for (const s of [-1, 1]) pen.disc(mark, s * 0.46 + dx, -0.05, 0.42, 0.27, s * 0.35);
    if (kind === 'penguin' || kind === 'owl' || kind === 'monkey') for (const s of [-1, 1]) pen.disc(muzzle, s * 0.38 + dx, 0.05, 0.5, 0.52);
    if (kind === 'monkey') pen.disc(muzzle, dx, 0.5, 0.68, 0.48);
    if (kind === 'hedgehog') pen.disc(muzzle, dx, 0.3, 0.78, 0.72);
    if (kind === 'dog') pen.disc(mark, 0.5 + dx, -0.2, 0.42, 0.5, 0.2);
  });
  const patched = kind === 'penguin' || kind === 'owl' || kind === 'monkey' || kind === 'hedgehog' || kind === 'sheep';
  const [ey, gap] = kind === 'frog' ? [-0.74, 0.5] : [-0.08, kind === 'goat' || kind === 'kangaroo' || kind === 'sheep' ? 0.4 : 0.44];
  for (const s of [-1, 1]) {
    const tone = kind === 'raccoon' ? distinct(mark, [look.pale, look.ink], 90) : kind === 'dog' && s > 0 ? distinct(mark, [look.ink, look.pale], 90) : patched ? lip : line;
    const x = s * gap + dx;
    if (mood === 'shut' || mood === 'laugh' || mood === 'sleep') pen.arc(tone, 0.11, x, mood === 'sleep' ? ey - 0.08 : ey + 0.1, 0.17, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else {
      pen.disc(tone, x, ey, 0.13, 0.17);
      pen.disc(distinct(tone, [look.pale, look.ink], 90), x - 0.04, ey - 0.06, 0.045);
    }
    if (kind !== 'frog' && kind !== 'raccoon') pen.disc(withAlpha(inner, 0.7), s * 0.68 + dx, 0.24, 0.18, 0.12);
  }
  const mx = dx * 1.7;
  if (kind === 'duck' || kind === 'penguin' || kind === 'owl') {
    const bill = distinct(muzzle, [look.single ? look.ink : near(look, 34, 0.62), look.ink, look.pale], 60);
    if (kind === 'duck') {
      if (mood === 'open' || mood === 'laugh') pen.ball(deep(look, bill, 0.35), mx, 0.52, 0.4, 0.26);
      pen.ball(bill, mx, 0.34, 0.6, 0.24);
      for (const s of [-1, 1]) pen.disc(deep(look, bill, 0.6), mx + s * 0.14, 0.27, 0.05, 0.03);
    } else pen.poly(bill, [[mx - 0.2, 0.12], [mx + 0.2, 0.12], [mx, 0.56]]);
    return;
  }
  if (kind === 'elephant') {
    pen.limb(base, [[mx, 0.1], [mx * 1.2, 0.7], [mx * 1.4 + 0.1, 1.25], [mx * 1.4 + 0.42, 1.42]], [0.32, 0.27, 0.2, 0.16]);
    for (const y of [0.45, 0.72, 0.98]) pen.arc(mark, 0.05, mx * 1.2, y - 0.1, 0.24, 0.8, 2.34);
    for (const s of [-1, 1]) pen.limb(look.pale, [[mx * 0.6 + s * 0.42, 0.55], [mx * 0.6 + s * 0.62, 0.85]], [0.1, 0.05]);
    return;
  }
  if (kind === 'pig') {
    pen.ball(nose, mx, 0.28, 0.42, 0.3);
    for (const s of [-1, 1]) pen.disc(deep(look, nose, 0.7), mx + s * 0.15, 0.28, 0.07, 0.11);
  } else if (kind !== 'frog' && kind !== 'sheep' && kind !== 'monkey' && kind !== 'hedgehog') {
    const big = kind === 'goat' || kind === 'kangaroo' ? 1.1 : 1;
    pen.disc(muzzle, mx, 0.42 * big, 0.5, 0.38 * big);
  }
  const my = kind === 'frog' ? 0.14 : 0.44;
  const mouth = kind === 'frog' ? line : lip;
  // The nose
  if (kind === 'mole') pen.ball(inner, mx, 0.16, 0.26, 0.2);
  else if (kind === 'koala') pen.ball(nose, mx, 0.12, 0.22, 0.34);
  else if (kind === 'wombat') pen.ball(nose, mx, 0.16, 0.34, 0.2);
  else if (kind === 'frog') for (const s of [-1, 1]) pen.disc(line, mx + s * 0.12, -0.18, 0.04);
  else if (kind === 'monkey') for (const s of [-1, 1]) pen.disc(lip, mx + s * 0.09, 0.26, 0.05);
  else if (kind !== 'pig') pen.form(kind === 'mouse' || kind === 'rabbit' || kind === 'cat' ? deep(look, inner, 0.25) : lip, (c) => {
    c.moveTo(mx - 0.2, 0.12);
    c.quadraticCurveTo(mx, 0.04, mx + 0.2, 0.12);
    c.quadraticCurveTo(mx + 0.12, 0.33, mx, 0.35);
    c.quadraticCurveTo(mx - 0.12, 0.33, mx - 0.2, 0.12);
  }, 0);
  if (kind === 'beaver') {
    for (const s of [-1, 1]) pen.box(look.pale, mx + (s < 0 ? -0.17 : 0), 0.58, 0.17, 0.32, [0, 0, 0.05, 0.05], 0.06);
  }
  if (mood === 'open' || mood === 'laugh') pen.form(deep(look, near(look, 5, 0.35), 0.3), (c) => {
    const [w, h] = mood === 'open' ? [0.17, 0.4] : [0.3, 0.46];
    c.moveTo(mx - w, my + 0.1);
    c.quadraticCurveTo(mx, my + 0.16, mx + w, my + 0.1);
    c.bezierCurveTo(mx + w, my + h, mx - w, my + h, mx - w, my + 0.1);
  }, 0);
  else if (kind === 'frog') pen.arc(mouth, 0.09, mx, -0.25, 0.7, 0.2 * Math.PI, 0.8 * Math.PI);
  else if (mood === 'puff') pen.line(mouth, 0.09, [mx - 0.14, my + 0.2], [mx + 0.14, my + 0.2]);
  else for (const s of [-1, 1]) pen.arc(mouth, 0.075, mx + s * 0.15, my + 0.02, 0.15, s < 0 ? 0.1 : 0.15 * Math.PI, s < 0 ? 0.85 * Math.PI : Math.PI - 0.1);
  if (kind === 'goat') pen.poly(base, [[mx - 0.2, 0.86], [mx + 0.2, 0.86], [mx + 0.05, 1.35]]);
  if ((kind === 'mouse' || kind === 'cat' || kind === 'otter' || kind === 'rabbit') && pen.pixel > 9) for (const s of [-1, 1]) for (const k of [-1, 1]) pen.line(withAlpha(line, 0.8), 0.035, [mx + s * 0.42, 0.38 + k * 0.07], [mx + s * 1.12, 0.36 + k * 0.17]);
  if (kind === 'sheep') pen.form(base, (c) => {
    for (const x of [-0.34, 0, 0.34]) c.ellipse(x + dx, -0.78, 0.27, 0.27, 0, 0, TAU);
  }, 0);
}

interface Gear {
  /** Cloth on the body */
  top?: string;
  /** Ornament on the cloth */
  cloth?: number;
  trim?: string;
  apron?: string;
  scarf?: string;
  hat?: Hat;
  hatColor?: string;
  glasses?: string;
}

interface BeastPose {
  hands: readonly [Dot, Dot];
  hip?: Dot;
  neck?: Dot;
  feet?: readonly [Dot, Dot];
  arms?: readonly [number, number];
  legs?: readonly [number, number];
  turn?: number;
  nod?: number;
  mood?: Mood;
  /** Shown before everything, about the hand */
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  tail?: boolean;
}

/** Tinted glass in a coloured frame, on a head with a radius of one */
function spectacles(pen: Pen, color: string, dx = 0, y = -0.08, gap = 0.44, r = 0.3) {
  for (const s of [-1, 1]) {
    pen.disc(withAlpha(near(pen.look, 200, 0.75), 0.35), dx + s * gap, y, r);
    pen.arc(color, 0.09, dx + s * gap, y, r, 0, TAU);
  }
  pen.line(color, 0.09, [dx - gap + r, y], [dx + gap - r, y]);
}

function drawBeast(pen: Pen, coat: Coat, pose: BeastPose, gear: Gear = {}) {
  const { look, pixel } = pen;
  const { kind, base, mark, muzzle } = coat;
  const { hands, hip = [0, -0.2], neck = [0, -0.58], feet = [[-0.09, 0], [0.09, 0]], arms, legs, turn = 0, nod = 0, mood = 'smile', held, tail = true } = pose;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  const axis = Math.atan2(uy, ux) - Math.PI / 2;
  const at = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across, neck[1] + uy * along - (ux / spine) * across];
  const bird = kind === 'penguin' || kind === 'duck' || kind === 'owl';
  if (tail) {
    const side = turn > 0 ? -1 : 1;
    const start = at(1, side * 0.1);
    const end = (x: number, y: number): Dot => [start[0] + side * x, start[1] + y];
    if (kind === 'beaver') {
      pen.at(...start, 1, (t) => {
        const flat: Dot[] = [[-0.02, -0.04], [0.14, -0.07], [0.3, -0.04], [0.36, 0.04], [0.3, 0.13], [0.14, 0.13], [-0.02, 0.05]];
        t.blob(deep(look, base, 0.35), flat);
        if (pixel > 40) t.clip((c) => traceSmooth(c, flat), () => {
          for (let i = 0; i < 9; i++) for (const s of [-1, 1]) t.line(withAlpha(look.pale, 0.35), 0.008, [i * 0.06 - 0.1, -0.1], [i * 0.06 - 0.1 + s * 0.2, 0.16]);
        });
      }, 0, side < 0);
    } else if (kind === 'fox' || kind === 'raccoon') {
      pen.limb(base, [start, end(0.18, 0.02), end(0.28, -0.16), end(0.22, -0.32)], [0.04, 0.08, 0.1, 0.02]);
      pen.limb(kind === 'fox' ? muzzle : mark, [end(0.28, -0.19), end(0.22, -0.32)], [0.085, 0.02], 0);
    } else if (kind === 'kangaroo' || kind === 'otter') pen.limb(base, [start, end(0.16, 0.12), end(0.38, 0.16)], [0.09, 0.06, 0.02]);
    else if (kind === 'cat' || kind === 'lion' || kind === 'monkey' || kind === 'mouse' || kind === 'dog') {
      const w = kind === 'mouse' ? 0.014 : 0.026;
      pen.limb(kind === 'mouse' ? coat.inner : base, [start, end(0.16, 0.04), end(0.24, -0.12), end(0.16, -0.24)], [w, w, w, w * 0.7]);
      if (kind === 'lion') pen.ball(mark, ...end(0.16, -0.25), 0.05);
    }
  }
  const leg = (i: 0 | 1) => {
    const start = at(0.96, (i ? 1 : -1) * 0.085);
    const knee = bent(start, feet[i], 0.13, 0.13, i ? 1 : -1, legs?.[i]);
    const tone = bird ? distinct(base, [near(look, 34, 0.62), look.ink], 50) : base;
    pen.limb(tone, [start, knee, feet[i]], bird ? [0.03, 0.026, 0.024] : [0.075, 0.066, 0.05]);
    pen.ball(bird ? tone : kind === 'wombat' || kind === 'beaver' || kind === 'mole' ? deep(look, base, 0.25) : muzzle, feet[i][0] + (turn > 0 ? 0.03 : turn < 0 ? -0.03 : (i ? 1 : -1) * 0.02), feet[i][1] - 0.028, 0.078, 0.036);
  };
  leg(0);
  leg(1);
  const body = [at(-0.06, 0), at(0.02, 0.09), at(0.35, 0.145), at(0.78, 0.19), at(1.08, 0.15), at(1.2, 0), at(1.08, -0.15), at(0.78, -0.19), at(0.35, -0.145), at(0.02, -0.09)];
  const shape = (c: Ctx) => traceSmooth(c, body);
  pen.form(kind === 'hedgehog' ? mark : base, shape);
  pen.clip(shape, () => {
    pen.at(neck[0], neck[1], 1, (b) => {
      b.disc(muzzle, turn * 0.04, spine * 0.72, 0.13, spine * 0.52);
      if (gear.top) {
        b.flat(gear.top, -0.3, -0.1, 0.6, spine * 1.02 + 0.1);
        if (gear.cloth !== undefined && pixel > 30) ornament(b, gear.cloth, gear.trim ?? look.pale, gear.trim ?? look.pale, [-0.24, 0, 0.24, spine], 0.075);
        b.line(deep(look, gear.top, 0.5), 0.014, [-0.3, spine * 1.02], [0.3, spine * 1.02]);
      }
      if (gear.apron) {
        b.form(gear.apron, (c) => {
          c.moveTo(turn * 0.05 - 0.075, 0.06);
          c.lineTo(turn * 0.05 + 0.075, 0.06);
          c.lineTo(turn * 0.05 + 0.1, spine * 0.5);
          c.lineTo(0.2, spine * 0.56);
          c.lineTo(0.17, spine * 1.12);
          c.lineTo(-0.17, spine * 1.12);
          c.lineTo(-0.2, spine * 0.56);
          c.lineTo(turn * 0.05 - 0.1, spine * 0.5);
          c.closePath();
        });
        b.line(deep(look, gear.apron, 0.5), 0.014, [turn * 0.05 - 0.07, spine * 0.72], [turn * 0.05 - 0.05, spine * 0.86], [turn * 0.05 + 0.05, spine * 0.86], [turn * 0.05 + 0.07, spine * 0.72]);
      }
    }, axis);
  });
  const lean = axis * 0.6 + nod;
  pen.at(neck[0] + Math.sin(lean) * 0.17, neck[1] - Math.cos(lean) * 0.17, 0.205, (head) => {
    beastHead(head, coat, mood, turn);
    if (gear.glasses) spectacles(head, gear.glasses, turn * 0.3, kind === 'frog' ? -0.74 : -0.08);
    if (gear.hat && gear.hat !== 'none') head.at(0, kind === 'frog' ? -0.5 : -0.12, 1, (h) => drawHat(h, gear.hat as Hat, gear.hatColor ?? look.pale, true));
  }, lean, false, 0.13);
  if (gear.scarf) {
    pen.limb(gear.scarf, [at(0.02, -0.12), at(0.1, 0), at(0.02, 0.12)], [0.035, 0.042, 0.035]);
    pen.limb(gear.scarf, [at(0.08, 0.06), at(0.42, 0.1)], [0.034, 0.04]);
  }
  for (const i of [0, 1] as const) {
    const start = at(0.2, (i ? 1 : -1) * 0.12);
    const joint = bent(start, hands[i], 0.16, 0.15, i ? 1 : -1, arms?.[i]);
    pen.limb(base, [start, joint, hands[i]], bird ? [0.05, 0.06, 0.02] : [0.05, 0.044, 0.04]);
    if (gear.top) pen.limb(gear.top, [start, joint], [0.058, 0.052]);
    const thing = held?.[i];
    if (thing) pen.at(...hands[i], 1, thing);
    if (!bird) pen.ball(kind === 'wombat' || kind === 'beaver' || kind === 'mole' ? deep(look, base, 0.25) : base, ...hands[i], 0.043);
  }
}

/** Corners of a star, or of a cog with a high `inner` */
const starDots = (x: number, y: number, r: number, inner = 0.45, points = 5, turn = -Math.PI / 2): Dot[] => Array.from({ length: points * 2 }, (_, i) => polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

// ── A curtain with five tassels, its cord is y = 0 ─────────

const GAP = 0.5;
const WIDE = GAP * 5;
const HIGH = 1.95;
const HEM = 1.65;
const FOLD = WIDE / 6;
const MOUSE = 0.66;

interface Cloth {
  base: string;
  second: string;
  third: string;
  dark: string;
}

interface House {
  look: Look;
  cloths: readonly Cloth[];
  /** Threads and heads of the tassels */
  yarns: readonly (readonly [string, string])[];
  gold: string;
  gold2: string;
  red: string;
  blue: string;
  green: string;
  pink: string;
  wood: string;
  shade: string;
  gleam: string;
}

/** Eight woven plans, only two steps away from the ground colour. Clip first. */
function weave(pen: Pen, plan: number, { second, third }: Cloth) {
  const w = WIDE / 2;
  const each = (gx: number, gy: number, draw: (x: number, y: number, odd: boolean) => void) => {
    for (let j = 0; j * gy < HEM + 0.3; j++) for (let i = 0; i <= WIDE / gx; i++) draw(-w + (i + (j % 2) / 2) * gx, j * gy + 0.1, (i + j) % 2 === 1);
  };
  if (plan === 0) each(FOLD, 0.3, (x, y, odd) => {
    pen.facet(second, [x, y - 0.14], [x + 0.17, y], [x, y + 0.14], [x - 0.17, y]);
    pen.facet(odd ? third : pen.look.ink, [x, y - 0.06], [x + 0.07, y], [x, y + 0.06], [x - 0.07, y]);
  });
  else if (plan === 1) for (let j = 0; j < 8; j++) {
    pen.flat(j % 2 ? second : third, -w, j * 0.26, WIDE, 0.07);
    if (j % 2) for (let i = 0; i < 24; i++) pen.facet(third, [-w + i * 0.11, j * 0.26 + 0.17], [-w + i * 0.11 + 0.055, j * 0.26 + 0.1], [-w + i * 0.11 + 0.11, j * 0.26 + 0.17]);
  }
  else if (plan === 2) for (let j = 0; j < 9; j++) pen.line(j % 2 ? second : third, 0.075, ...Array.from({ length: 25 }, (_, i): Dot => [-w + i * (WIDE / 24), j * 0.24 + (i % 2) * 0.11]));
  else if (plan === 3) each(FOLD, 0.34, (x, y, odd) => {
    for (let k = 0; k < 5; k++) pen.disc(odd ? second : third, ...polar(0.065, (k / 5) * TAU, x, y), 0.052);
    pen.disc(odd ? third : second, x, y, 0.04);
  });
  else if (plan === 4) for (let j = 0; j < 12; j++) for (let i = 0; i < 16; i++) (i + j) % 2 && pen.flat(second, -w + (i * WIDE) / 16, j * 0.17, WIDE / 16, 0.17);
  else if (plan === 5) each(FOLD, 0.36, (x, y, odd) => {
    pen.curve(second, 0.024, [[x, y + 0.15], [x + 0.02, y], [x, y - 0.14]]);
    for (const s of [-1, 1]) for (const b of [-0.06, 0.05]) pen.disc(odd ? third : second, x + s * 0.06, y + b, 0.065, 0.028, s * -0.7);
  });
  else if (plan === 6) for (let i = 0; i < 18; i++) pen.flat(i % 3 ? second : third, -w + (i * WIDE) / 18 + 0.02, -0.1, i % 3 ? 0.04 : 0.07, HEM + 0.4);
  else each(FOLD, 0.28, (x, y, odd) => pen.facet(odd ? third : second, ...starDots(x, y, 0.1, 0.5, 6)));
}

/** Deep folds, a border and a hem that waves */
function drawCloth(pen: Pen, house: House, cloth: Cloth, plan: number) {
  const w = WIDE / 2;
  const hem = (c: Ctx, y: number, back = false) => {
    for (let i = 0; i < 6; i++) {
      const k = back ? 5 - i : i;
      const [a, b] = [-w + (k + (back ? 1 : 0)) * FOLD, -w + (k + (back ? 0 : 1)) * FOLD];
      if (!i && !back) c.lineTo(a, y);
      c.quadraticCurveTo((a + b) / 2, y + 0.13, b, y);
    }
  };
  const outline = (c: Ctx) => {
    c.moveTo(-w, -0.1);
    hem(c, HEM);
    c.lineTo(w, -0.1);
    c.closePath();
  };
  pen.form(cloth.base, outline, 0.03);
  pen.clip(outline, () => {
    weave(pen, plan, cloth);
    pen.stroke(cloth.dark, 0.17, (c) => { c.moveTo(-w, HEM - 0.1); hem(c, HEM - 0.1); });
    pen.stroke(house.gold2, 0.06, (c) => { c.moveTo(-w, HEM - 0.1); hem(c, HEM - 0.1); });
    for (let k = 0; k <= 6; k++) {
      const x = -w + k * FOLD;
      pen.facet(house.shade, [x - 0.05, -0.1], [x + 0.045, -0.1], [x + 0.1, HEM + 0.2], [x - 0.1, HEM + 0.2]);
      pen.facet(house.shade, [x - 0.015, -0.1], [x + 0.02, -0.1], [x + 0.045, HEM + 0.2], [x - 0.04, HEM + 0.2]);
      pen.facet(house.gleam, [x + FOLD * 0.46, -0.1], [x + FOLD * 0.6, -0.1], [x + FOLD * 0.6, HEM + 0.2], [x + FOLD * 0.4, HEM + 0.2]);
    }
  });
}

/** The cord that all of them hang on, with a short fringe */
function drawCord(pen: Pen, house: House, y: number, x0: number, x1: number, offX: number, cloth: string) {
  const step = 0.1;
  const first = Math.floor((x0 - offX) / step / 4) * 4;
  const count = Math.ceil((x1 - x0) / step) + 5;
  pen.stroke(house.gold2, 0.045, (c) => {
    for (let i = 0; i < count; i++) {
      const x = offX + (first + i) * step;
      c.moveTo(x, y + 0.02);
      c.lineTo(x, y + 0.13 + (wrap(first + i, 5) === 2 ? 0.05 : 0));
    }
  });
  pen.box(cloth, x0, y - 0.3, x1 - x0, 0.24, 0, 0.03);
  for (let i = 0; i < count / 2; i++) {
    const x = offX + (first + i * 2) * step;
    pen.facet(wrap(Math.floor(first / 2) + i, 2) ? house.gold : house.gold2, [x, y - 0.27], [x + 0.08, y - 0.18], [x, y - 0.09], [x - 0.08, y - 0.18]);
  }
  pen.box(house.gold, x0, y - 0.07, x1 - x0, 0.11, 0.02, 0.03);
  pen.stroke(deep(house.look, house.gold, 0.45), 0.024, (c) => {
    for (let i = 0; i < count; i++) {
      const x = offX + (first + i) * step;
      c.moveTo(x - 0.03, y + 0.035);
      c.lineTo(x + 0.03, y - 0.065);
    }
  });
}

/** Nine plans of tassels: a head, a collar and a skirt of threads. Hangs from (0, 0). */
function drawTassel(pen: Pen, house: House, plan: number, long: number, tone: number) {
  const { look, gold } = house;
  const [yarn, other] = house.yarns[wrap(tone, house.yarns.length)];
  const neck = 0.3;
  pen.line(look.ink, 0.07, [0, 0], [0, neck]);
  pen.line(gold, 0.04, [0, 0], [0, neck]);
  const [top, w] = [neck + 0.24, 0.17];
  const skirt = (c: Ctx) => {
    c.moveTo(-0.085, top);
    c.quadraticCurveTo(-w * 0.8, top + 0.1, -w, long);
    for (let i = 0; i < 5; i++) c.quadraticCurveTo(-w + ((i + 0.5) / 5) * w * 2, long + 0.06, -w + ((i + 1) / 5) * w * 2, long);
    c.quadraticCurveTo(w * 0.8, top + 0.1, 0.085, top);
    c.closePath();
  };
  pen.form(yarn, skirt);
  const span = long - top;
  if (plan === 1 || plan === 5 || plan === 7) pen.clip(skirt, () => {
    if (plan === 1) for (const k of [0.3, 0.62]) pen.flat(other, -0.2, top + span * k, 0.4, span * 0.17);
    else if (plan === 5) for (const [i, k] of [0.24, 0.58].entries()) pen.line(i ? gold : other, 0.055, ...Array.from({ length: 7 }, (_, n): Dot => [-0.21 + n * 0.07, top + span * (k + (n % 2) * 0.14)]));
    else pen.flat(other, -0.2, top + span * 0.5, 0.4, span * 0.7);
  });
  pen.stroke(deep(look, yarn, 0.42), 0.018, (c) => {
    for (const k of [-0.6, -0.2, 0.2, 0.6]) {
      c.moveTo(k * 0.1, top + 0.05);
      c.quadraticCurveTo(k * 0.15, top + 0.12, k * w, long - 0.01);
    }
  });
  if (plan === 2) for (const [i, k] of [-0.75, -0.25, 0.25, 0.75].entries()) pen.ball(i % 2 ? gold : other, k * w, long + 0.02, 0.05, 0.05, 0, 0.022);
  if (plan === 3) pen.form(other, (c) => {
    c.moveTo(-0.08, top);
    c.lineTo(-0.15, top + span * 0.45);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(-0.15 + ((i + 0.5) / 4) * 0.3, top + span * 0.45 + 0.05, -0.15 + ((i + 1) / 4) * 0.3, top + span * 0.45);
    c.lineTo(0.08, top);
    c.closePath();
  }, 0.026);
  // The head
  const y = neck + 0.1;
  if (plan === 0 || plan === 7) pen.ball(other, 0, y, 0.125, 0.125);
  else if (plan === 1) pen.box(other, -0.11, y - 0.11, 0.22, 0.22, 0.03);
  else if (plan === 2) {
    pen.ball(other, 0, y - 0.05, 0.075);
    pen.ball(other, 0, y + 0.06, 0.11, 0.09);
  } else if (plan === 3) pen.blob(other, [[0, y - 0.18], [0.05, y - 0.08], [0.13, y + 0.03], [0.07, y + 0.13], [-0.07, y + 0.13], [-0.13, y + 0.03], [-0.05, y - 0.08]]);
  else if (plan === 4) {
    for (let i = 0; i < 6; i++) pen.ball(other, ...polar(0.09, (i / 6) * TAU, 0, y), 0.06, 0.06, 0, 0.022);
    pen.disc(gold, 0, y, 0.06);
  } else if (plan === 5) pen.poly(other, [[-0.05, y - 0.13], [0.05, y - 0.13], [0.13, y + 0.12], [-0.13, y + 0.12]]);
  else if (plan === 6) {
    pen.ball(gold, 0, y, 0.13);
    pen.ball(other, 0, y, 0.075, 0.075, 0, 0.022);
  } else pen.poly(other, starDots(0, y, 0.17, 0.62, 6));
  if (plan === 0) for (const k of [-0.05, 0.03]) pen.arc(light(look, other, 0.5), 0.026, 0, y + k, 0.085, 0.4, Math.PI - 0.4);
  if (plan === 7) for (const k of [-0.05, 0.05]) pen.disc(gold, k, y, 0.028);
  // The collar
  pen.box(gold, -0.105, top - 0.045, 0.21, 0.08, 0.03, 0.026);
}

// ── Mice ─────────

type Act = 'none' | 'ride' | 'hang' | 'sleep' | 'peek' | 'ghost' | 'climb';

interface Slot {
  act: Act;
  turn?: number;
  mood?: Mood;
  gear?: Gear;
  /** Shorter threads, so that somebody has room below */
  short?: boolean;
  mirror?: boolean;
  held?: (pen: Pen) => void;
}

/** The pen hangs from the cord with the tassel */
function drawMouse(pen: Pen, house: House, coat: Coat, slot: Slot, long: number, tone: number) {
  const { act, mood = 'smile', gear, held } = slot;
  const { look } = house;
  if (act === 'ride') pen.at(0.12, 0.76, MOUSE, (p) => {
    // Sits on the head of the tassel, both hands on the cord
    drawBeast(p, coat, { hands: [[-0.2, -0.86], held ? [0.3, -0.5] : [-0.17, -0.7]], hip: [0.02, -0.26], neck: [0.04, -0.58], feet: [[-0.24, -0.06], [0.14, -0.02]], legs: [-1, 1], arms: [1, 1], mood, turn: 0.2, held: [null, held ?? null] }, gear);
  });
  else if (act === 'climb') pen.at(-0.02, long + 0.12, MOUSE, (p) => drawBeast(p, coat, { hands: [[-0.24, -0.62], [0.24, -0.78]], feet: [[-0.2, -0.06], [0.2, -0.14]], mood }, gear));
  else if (act === 'hang') pen.at(0, long + 0.55, MOUSE, (p) => drawBeast(p, coat, { hands: [[-0.23, -0.86], held ? [0.34, -0.5] : [0.23, -0.86]], feet: [[-0.12, 0.02], [0.16, -0.03]], arms: [-1, 1], mood, held: [null, held ?? null] }, gear));
  else if (act === 'sleep') {
    // Nobody can tell the difference
    const [yarn, other] = house.yarns[wrap(tone, house.yarns.length)];
    pen.curve(coat.inner, 0.045, [[0, 0.02], [0.05, 0.12], [-0.05, 0.2], [0.03, 0.3], [0, 0.4]]);
    pen.at(0, 0.36, MOUSE, (p) => {
      drawBeast(p, coat, { hands: [[-0.13, -1.0], [0.13, -1.0]], feet: [[-0.07, 0.02], [0.07, 0.02]], arms: [-1, 1], mood: 'sleep', tail: false }, { top: yarn, cloth: 1, trim: other });
      p.box(house.gold, -0.16, -0.15, 0.32, 0.1, 0.04);
    }, Math.PI);
    pen.at(0.26, 1.0, 0.065, (p) => {
      // A thread of breath
      p.ball(lerpColor(look.pale, house.blue, 0.25), 0, 0, 1, 1, 0, 0.25);
      p.ball(lerpColor(look.pale, house.blue, 0.25), 1.6, -1.6, 0.6, 0.6, 0, 0.25);
    });
  } else if (act === 'peek') {
    pen.at(0, 0.74, 0.155, (h) => beastHead(h, coat, mood), 0, false, 0.14);
    for (const s of [-1, 1]) pen.ball(coat.base, s * 0.12, 0.92, 0.036);
  } else if (act === 'ghost') {
    const sheet = lerpColor(look.pale, house.blue, 0.05);
    const shape: Dot[] = [[0, 0.42], [0.2, 0.52], [0.26, 0.76], [0.3, 1.06], [0.36, 1.3], [0.2, 1.23], [0.1, 1.32], [0, 1.23], [-0.1, 1.32], [-0.2, 1.23], [-0.36, 1.3], [-0.3, 1.06], [-0.26, 0.76], [-0.2, 0.52]];
    for (const s of [-1, 1]) pen.ball(sheet, s * 0.19, 0.5, 0.11);
    pen.blob(sheet, shape);
    for (const s of [-1, 1]) {
      pen.limb(sheet, [[s * 0.22, 0.82], [s * 0.4, 0.72], [s * 0.46, 0.6]], [0.06, 0.05, 0.04]);
      pen.disc(toned(look, look.ink, 0.04), s * 0.08, 0.68, 0.036, 0.052);
    }
    pen.disc(toned(look, look.ink, 0.04), 0, 0.81, 0.032, 0.042);
    pen.curve(coat.inner, 0.036, [[0.2, 1.24], [0.34, 1.36], [0.48, 1.26]]);
    for (const x of [-0.3, 0, 0.28]) pen.arc(lerpColor(look.pale, look.ink, 0.3), 0.016, x, 1.16, 0.04, 0, TAU);
  }
}
const note = (pen: Pen, house: House, x: number, y: number, two: boolean) => {
  const ink = distinct(house.gold, [house.look.pale, house.look.ink], 70);
  pen.ball(house.gold, x, y, 0.05, 0.04, -0.3, 0.02);
  pen.line(house.gold, 0.026, [x + 0.045, y - 0.01], [x + 0.045, y - 0.2]);
  if (two) {
    pen.ball(house.gold, x + 0.15, y - 0.03, 0.05, 0.04, -0.3, 0.02);
    pen.line(house.gold, 0.026, [x + 0.195, y - 0.04], [x + 0.195, y - 0.23]);
    pen.line(house.gold, 0.045, [x + 0.045, y - 0.2], [x + 0.195, y - 0.23]);
  } else pen.disc(ink, x, y, 0.012);
};
const cheese = (house: House) => (pen: Pen) => {
  pen.poly(house.gold, [[-0.12, 0.08], [0.18, 0.08], [0.18, -0.08], [-0.1, -0.02]]);
  for (const [x, y] of [[0.02, 0.03], [0.12, -0.01]]) pen.disc(house.gold2, x, y, 0.026);
};

interface Scene2 {
  slots: readonly [Slot, Slot, Slot, Slot, Slot];
  behind?: (pen: Pen, house: House) => void;
  extra?: (pen: Pen, house: House, coat: (k: number) => Coat, busy: boolean) => void;
}
const NONE: Slot = { act: 'none' };
const scenesOf = (house: House): readonly Scene2[] => [
  { // One swings, and there was a vase
    slots: [{ act: 'peek', mood: 'open' }, { act: 'climb', mood: 'laugh' }, { act: 'ride', turn: -0.46, mood: 'open', gear: { scarf: house.red } }, { act: 'none', turn: -0.12 }, NONE],
    extra: (pen, { look, blue, wood, green, pink, gold }) => {
      pen.box(wood, 0.62, 1.42, 0.7, 0.08, 0.02);
      pen.poly(wood, [[0.86, 1.5], [1.08, 1.5], [0.97, 1.64]]);
      pen.at(0.98, 1.36, 1, (p) => {
        for (const [x, y] of [[-0.24, -0.66], [0.02, -0.74], [0.2, -0.6]]) {
          p.curve(green, 0.03, [[0, -0.36], [x * 0.7, y * 0.8], [x, y]]);
          for (let i = 0; i < 5; i++) p.disc(pink, ...polar(0.06, (i / 5) * TAU, x, y), 0.045);
          p.disc(gold, x, y, 0.034);
        }
        p.blob(blue, [[-0.09, -0.42], [-0.08, -0.32], [-0.2, -0.18], [-0.1, 0.03], [0.1, 0.03], [0.2, -0.18], [0.08, -0.32], [0.09, -0.42]]);
        p.line(look.pale, 0.045, [-0.17, -0.18], [-0.08, -0.13], [0, -0.19], [0.08, -0.13], [0.17, -0.18]);
        p.line(look.ink, 0.022, [-0.12, -0.28], [-0.03, -0.18], [-0.07, -0.08], [0.02, 0.0]);
      }, 0.42);
      for (const [x, y] of [[0.6, 1.1], [0.52, 1.32], [0.72, 0.92]]) pen.poly(gold, starDots(x, y, 0.075), 0.02);
    },
  },
  { // The cat believes in ghosts since then
    slots: [{ act: 'climb', mood: 'laugh' }, { act: 'ghost', turn: -0.16 }, NONE, NONE, { act: 'ride', mood: 'shut' }],
    behind: (pen, { look, shade }) => {
      pen.blob(lerpColor(look.ink, look.pale, 0.08), [[0.5, 0.2], [0.72, 0.9], [0.86, HEM], [0.12, HEM], [0.24, 0.9]], 0.03);
      pen.disc(shade, 0.5, 1.6, 0.36, 0.05);
    },
    extra: (pen, { gold }) => {
      const cat = coatOf(pen.look, 'cat', pen.look.ink);
      pen.at(0.5, 1.54, 1.0, (p) => {
        drawBeast(p, cat, { hands: [[-0.2, -0.6], [0.2, -0.6]], arms: [-1, 1], mood: 'open' });
        for (const s of [-1, 1]) {
          p.ball(p.look.pale, s * 0.09, -0.765, 0.068, 0.076, 0, 0.022);
          p.disc(p.look.ink, s * 0.09 - 0.016, -0.765, 0.024, 0.03);
        }
      });
      for (const [a, b] of [[-0.3, 0.66], [-0.18, 0.54], [0.2, 0.52], [0.32, 0.64]]) pen.line(gold, 0.03, [0.5 + a, b], [0.5 + a * 1.35, b - 0.1]);
    },
  },
  { // Opera on Sundays
    slots: [{ act: 'ride', mood: 'laugh', held: cheese(house) }, NONE, { act: 'hang', short: true, mood: 'open', gear: { top: house.red, cloth: 7, trim: house.gold, hat: 'top', hatColor: house.blue }, held: (p) => p.poly(house.pink, starDots(0.02, 0, 0.1, 0.6)) }, NONE, { act: 'ride', mood: 'shut', mirror: true, gear: { scarf: house.pink } }],
    extra: (pen, h) => {
      note(pen, h, -0.62, 1.2, true);
      note(pen, h, 0.44, 1.02, false);
      note(pen, h, 0.56, 1.44, true);
      note(pen, h, -0.44, 0.88, false);
    },
  },
  { // Asleep as a tassel
    slots: [NONE, { act: 'sleep' }, NONE, { act: 'sleep' }, { act: 'climb', mood: 'puff' }],
  },
  { // Tea on a swing
    slots: [{ act: 'peek', mood: 'smile' }, NONE, { act: 'none', short: true }, NONE, { act: 'peek', mood: 'shut' }],
    extra: (pen, h, coat, busy) => {
      for (const x of [-0.66, 0.66]) pen.line(h.gold, 0.036, [x, 0.06], [x, 1.42]);
      if (busy) for (const [k, x] of [-0.4, 0.4].entries()) pen.at(x, 1.42, 0.68, (p) => drawBeast(p, coat(k + 1), { hands: [[-0.24, -0.4], [0.24, -0.4]].map(([a, b]): Dot => [a, a * (k ? -1 : 1) > 0 ? b - 0.12 : b]) as [Dot, Dot], hip: [0, -0.14], neck: [0, -0.5], feet: [[-0.1, 0.18], [0.1, 0.18]], mood: k ? 'laugh' : 'smile', turn: k ? -0.3 : 0.3 }, k ? { scarf: h.green } : { hat: 'straw', hatColor: h.gold }));
      pen.box(h.wood, -0.76, 1.4, 1.52, 0.08, 0.02);
      pen.box(h.look.pale, -0.12, 1.24, 0.24, 0.16, [0.02, 0.02, 0.08, 0.08], 0.026);
      pen.arc(h.look.pale, 0.03, 0.14, 1.31, 0.045, -1.4, 1.4);
      for (const x of [-0.05, 0.05]) pen.curve(h.look.pale, 0.02, [[x, 1.2], [x + 0.03, 1.12], [x - 0.01, 1.05]]);
    },
  },
  { // A chain, and the lowest has the cheese
    slots: [NONE, { act: 'ride', turn: 0.3, mood: 'laugh' }, { act: 'hang', short: true, mood: 'puff', gear: { top: house.blue, cloth: 0, trim: house.look.pale }, held: cheese(house) }, { act: 'ride', turn: -0.3, mood: 'open', mirror: true }, NONE],
  },
  { // The hairdresser comes for the fringes
    slots: [{ act: 'none', short: true }, NONE, { act: 'climb', mood: 'shut' }, { act: 'none' }, { act: 'peek', mood: 'laugh' }],
    extra: (pen, h, coat, busy) => {
      pen.line(h.wood, 0.045, [-1.12, 1.62], [-0.96, 1.02]);
      pen.line(h.wood, 0.045, [-0.66, 1.62], [-0.8, 1.02]);
      for (const y of [1.2, 1.36, 1.5]) pen.line(h.wood, 0.04, [-1.02 - (y - 1.2) * 0.2, y], [-0.76 + (y - 1.2) * 0.2, y]);
      if (busy) pen.at(-0.9, 1.44, 0.68, (p) => drawBeast(p, coat(2), { hands: [[-0.2, -0.36], [0.28, -0.7]], mood: 'smile', turn: 0.4, held: [null, (c) => {
        c.box(h.red, -0.02, -0.05, 0.3, 0.07, 0.02, 0.024);
        for (let i = 0; i < 5; i++) c.line(h.red, 0.024, [0.04 + i * 0.05, 0.02], [0.04 + i * 0.05, 0.1]);
      }] }, { apron: h.look.pale }));
    },
  },
];
// scheme-mode: semantic — deep curtains, gold cords and pale mice; tassels take all bright colours
export const tasselCurtainMice: PatternGenerator = {
  name: 'tassel-curtain-mice',
  displayName: 'Tassel Curtain Mice',
  description:
    'The curtain has eighty tassels, and on each of them hangs a mouse. One swings and hits a vase, one is asleep and looks like a tassel, on Sundays there is opera, and since last week the cat believes in ghosts.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tasselSize = getParam(options, paramDefs, 'tasselSize');
    const mice = getParam(options, paramDefs, 'mice');
    const clothPlans = getParam(options, paramDefs, 'clothPlans');
    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.21, 34) * tasselSize;
    const [slideX, slideY, order] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const few = fewHues(look);
    const tone = (hue: number, level: number, plain: number) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
    const house: House = {
      look,
      cloths: ([[6, 0.4, 0.3], [165, 0.36, 0.22], [215, 0.32, 0.38], [300, 0.36, 0.26], [345, 0.56, 0.46], [195, 0.5, 0.42]] as readonly (readonly [number, number, number])[]).map(([hue, level, plain]) => {
        const base = tone(hue, level, plain);
        return { base, second: deep(look, base, 0.24), third: light(look, base, 0.24), dark: deep(look, base, 0.5) };
      }),
      yarns: [
        [tone(46, 0.8, 0.88), tone(6, 0.52, 0.4)], [pale, tone(212, 0.44, 0.24)], [tone(345, 0.76, 0.78), tone(300, 0.44, 0.26)], [tone(165, 0.58, 0.6), pale],
        [tone(6, 0.56, 0.52), tone(46, 0.82, 0.9)], [tone(205, 0.62, 0.66), tone(46, 0.82, 0.9)], [lerpColor(tone(46, 0.86, 0.9), pale, 0.5), tone(165, 0.44, 0.3)],
      ],
      gold: tone(46, 0.78, 0.86),
      gold2: tone(40, 0.6, 0.62),
      red: tone(6, 0.54, 0.4),
      blue: tone(212, 0.48, 0.3),
      green: tone(150, 0.5, 0.4),
      pink: tone(345, 0.74, 0.76),
      wood: tone(28, 0.5, 0.54),
      shade: withAlpha(toned(look, ink, 0.02), 0.26),
      gleam: withAlpha(pale, 0.12),
    };
    const scenes = scenesOf(house);
    const sceneDeck = deckOf(rand, scenes.length);
    const planDeck = deckOf(rand, 8);
    const clothDeck = deckOf(rand, house.cloths.length);
    const furs = ([['mouse', 0.12], ['mouse', 0.28], ['hedgehog', 0.36], ['fox', 0.24]] as readonly (readonly [Kind, number])[]).map(([like, shift]): Coat => ({ ...coatOf(look, like, house.cloths[0].dark, shift), kind: 'mouse' }));

    ctx.fillStyle = house.cloths[0].dark;
    ctx.fillRect(0, 0, options.width, options.height);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.032);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH - 0.9];
    const start = Math.floor(order * 168);
    // From the bottom to the top, so that a hem hangs before the next cord
    for (const row of repeats(offY, HIGH, hy, HIGH * 1.3).reverse()) {
      const y = offY + row * HIGH;
      const cells = repeats(offX, WIDE, hx, WIDE).map((col) => ({ col, x: offX + (col + wrap(row, 2) / 2) * WIDE })).filter(({ x }) => see(x, y + 0.9, WIDE / 2 + 0.4));
      const things = cells.map(({ col, x }) => {
        const own = rolls(place(row, col), 26);
        const n = col + row * 3 + start;
        const cloth = house.cloths[dealt(clothDeck, col + row * 2 + start)];
        const plan = own[0] < clothPlans ? dealt(planDeck, n) : 6;
        const at = dealt(sceneDeck, n);
        pen.at(x, y, 1, (p) => {
          drawCloth(p, house, cloth, plan);
          if (own[1] < mice) scenes[at].behind?.(p, house);
        });
        return { own, x, n, scene: scenes[at] };
      });
      for (const { own, x, n, scene } of things) pen.at(x, y, 1, (p) => {
        const coat = (k: number) => furs[(Math.floor(own[2] * 4) + k) % 4];
        const live = scene.slots.map((_, i) => own[3 + i] < mice);
        for (const front of [false, true]) scene.slots.forEach((slot, i) => {
          const act = live[i] ? slot.act : 'none';
          if ((act !== 'none') !== front) return;
          const long = slot.short && act === slot.act ? 0.78 : 0.9 + (i % 2) * 0.16;
          const turn = (act === slot.act ? (slot.turn ?? 0) : 0) + (own[8 + i] - 0.5) * 0.07;
          const tone2 = n * 3 + i * 2 + Math.floor(own[13 + i] * 2);
          p.at((i - 2) * GAP, 0.03, 1.13, (t) => {
            if (act !== 'sleep') drawTassel(t, house, wrap(n * 2 + i * 5, 9), long, tone2);
            if (act !== 'none') drawMouse(t, house, coat(i), slot, long, tone2);
          }, turn, slot.mirror && front);
        });
        if (own[1] < mice) scene.extra?.(p, house, coat, own[18] < mice);
      });
      drawCord(pen, house, y, -hx - 0.2, hx + 0.2, offX, house.cloths[dealt(clothDeck, row + start + 1)].dark);
    }
    ctx.restore();
  },
};
