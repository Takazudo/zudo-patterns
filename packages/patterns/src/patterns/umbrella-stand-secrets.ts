import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'umbrellaSize', label: 'Umbrella Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'handleKinds', label: 'Handle Kinds', min: 0, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'hallThings', label: 'Hall Things', min: 0, max: 1, step: 0.05, defaultValue: 0.9 },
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

/** A heart about its middle, one unit to each side */
const heart = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x, y + r * 0.9);
  c.bezierCurveTo(x - r * 1.5, y - r * 0.1, x - r * 0.8, y - r * 1.1, x, y - r * 0.4);
  c.bezierCurveTo(x + r * 0.8, y - r * 1.1, x + r * 1.5, y - r * 0.1, x, y + r * 0.9);
};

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

// ── A hall with stands in rows. A stand is at x = 0, its foot at y = 0. ─────────

const WIDE = 1.72;
const HIGH = 2.62;

/** Height of the floor before and behind the stands */
const FLOOR = 0.52;
const RIM = -0.6;

interface Hall {
  look: Look;
  walls: readonly string[];
  floor: string;
  tile: string;
  board: string;
  puddle: string;
  glint: string;
  shade: string;
  wood: string;
  dark: string;
  gold: string;
  red: string;
  green: string;
  /** Two or three colours for a cloth */
  cloths: readonly (readonly [string, string, string])[];
  grips: readonly string[];
  coats: readonly string[];
}

type Feeling = 'smile' | 'shut' | 'open' | 'proud' | 'puzzled' | 'dizzy';

interface Shade {
  /** Shape of the handle, one of thirteen */
  grip: number;
  cloth: number;
  plan: number;
  half?: boolean;
  feeling?: Feeling;
  lean?: number;
  size?: number;
  tint?: number;
  extra?: (head: Pen) => void;
}

/** Twelve plans for the cloth. Clip first. */
function drawPlan(pen: Pen, plan: number, [, b, c]: readonly [string, string, string]) {
  const each = (gap: number, draw: (x: number, y: number, k: number) => void) => {
    for (let j = 0; j < 1.1 / gap; j++) for (let i = -Math.ceil(0.42 / gap); i <= 0.42 / gap; i++) draw((i + (j % 2) / 2) * gap, 0.38 - j * gap, i + j);
  };
  if (plan === 0) for (let k = -7; k < 8; k++) pen.line(wrap(k, 3) ? b : c, 0.06, [-0.5, k * 0.17 - 0.1], [0.5, k * 0.17 - 0.45]);
  else if (plan === 1) each(0.15, (x, y, k) => pen.disc(wrap(k, 3) ? b : c, x, y, 0.045));
  else if (plan === 2) for (let k = 0; k < 8; k++) pen.flat(k % 3 === 1 ? c : b, -0.5, 0.36 - k * 0.15, 1, 0.075);
  else if (plan === 3) for (let j = 0; j < 9; j++) for (let i = -4; i < 4; i++) wrap(i + j, 2) && pen.flat(b, i * 0.12, 0.3 - j * 0.12, 0.12, 0.12);
  else if (plan === 4) each(0.2, (x, y, k) => pen.form(k % 2 ? b : c, heart(x, y, 0.065), 0));
  else if (plan === 5) for (let k = 0; k < 9; k++) pen.line(k % 2 ? b : c, 0.045, ...Array.from({ length: 11 }, (_, i): Dot => [i * 0.1 - 0.5, 0.36 - k * 0.13 + (i % 2) * 0.07]));
  else if (plan === 6) each(0.21, (x, y) => {
    for (let k = 0; k < 5; k++) pen.disc(b, ...polar(0.045, (k / 5) * TAU, x, y), 0.034);
    pen.disc(c, x, y, 0.028);
  });
  else if (plan === 7) each(0.19, (x, y, k) => pen.facet(k % 2 ? b : c, ...starDots(x, y, 0.075)));
  else if (plan === 8) for (const x of [-0.34, -0.17, 0, 0.17, 0.34]) pen.flat(x ? b : c, x * 1.05 - 0.045, -0.8, 0.09, 1.3);
  else if (plan === 9) pen.stroke(b, 0.032, (t) => each(0.15, (x, y) => {
    t.moveTo(x + 0.07, y);
    t.arc(x, y, 0.07, 0, Math.PI);
  }));
  else if (plan === 10) {
    for (let k = -4; k < 5; k++) pen.flat(withAlpha(b, 0.75), k * 0.16 - 0.035, -0.8, 0.07, 1.3);
    for (let k = 0; k < 8; k++) pen.flat(withAlpha(c, 0.75), -0.5, 0.34 - k * 0.16, 1, 0.055);
  } else each(0.18, (x, y, k) => {
    // Drops
    pen.disc(k % 2 ? b : c, x, y, 0.045);
    pen.facet(k % 2 ? b : c, [x - 0.04, y - 0.02], [x + 0.04, y - 0.02], [x, y - 0.1]);
  });
}

/** The head of a handle, about its middle with a radius of one */
function drawGrip(pen: Pen, hall: Hall, grip: number, color: string, second: string, feeling: Feeling, extra?: (head: Pen) => void) {
  const { look } = hall;
  const dark = deep(look, color, 0.3);
  if (grip === 0) pen.limb(color, [[0, -0.5], [0, -1.7], [0.6, -2.35], [1.35, -2.0], [1.4, -1.35]], [0.36, 0.34, 0.34, 0.33, 0.3]);
  else if (grip === 2) {
    pen.limb(second, [[-0.1, -0.7], [-0.35, -1.3], [0.05, -1.5]], [0.2, 0.16, 0.05]);
  } else if (grip === 3) {
    pen.flat(dark, -0.28, -1.3, 0.56, 0.6);
    pen.limb(color, [[-1.0, -1.42], [1.0, -1.42]], [0.34, 0.34]);
    for (const x of [-0.7, 0.7]) pen.line(second, 0.16, [x, -1.7], [x, -1.14]);
  } else if (grip === 4) {
    pen.stroke(look.ink, 0.5, (c) => c.arc(0, -1.6, 0.62, 0, TAU));
    pen.stroke(second, 0.3, (c) => c.arc(0, -1.6, 0.62, 0, TAU));
  } else if (grip === 5) for (const s of [-1, 1]) pen.limb(dark, [[s * 0.7, -0.6], [s * 1.2, -0.45], [s * 1.25, 0.35]], [0.22, 0.32, 0.24]);
  else if (grip === 6) {
    pen.limb(hall.green, [[0, -0.8], [0.05, -1.6]], [0.1, 0.08]);
    for (const s of [-1, 1]) pen.blob(hall.green, [[0.05, -1.35], [s * 0.5, -1.95], [s * 1.0, -1.85], [s * 0.6, -1.4]]);
  } else if (grip === 7) pen.curve(look.ink, 0.6, [[0, -0.8], [0.7, -1.2], [0.2, -1.9], [-0.55, -1.6], [-0.2, -1.2], [0.15, -1.45]]);
  else if (grip === 8) {
    pen.curve(second, 0.16, [[0.6, -0.7], [1.3, -0.9], [1.6, -0.1], [1.35, 0.6]]);
    pen.limb(second, [[1.35, 0.6], [1.35, 1.0]], [0.14, 0.24]);
  } else if (grip === 10) for (const s of [-1, 1]) {
    pen.limb(color, [[s * 0.4, -0.7], [s * 0.75, -1.4], [s * 0.6, -2.1]], [0.2, 0.17, 0.12]);
    pen.limb(color, [[s * 0.72, -1.35], [s * 1.25, -1.75]], [0.14, 0.1]);
  } else if (grip === 11) pen.poly(hall.gold, [[-0.75, -0.75], [-0.95, -1.75], [-0.4, -1.25], [0, -1.95], [0.4, -1.25], [0.95, -1.75], [0.75, -0.75]]);
  else if (grip === 12) for (const s of [-1, 1]) {
    pen.poly(color, [[s * 0.15, -0.8], [s * 0.85, -1.55], [s * 1.0, -0.2]]);
    pen.facet(second, [s * 0.42, -0.85], [s * 0.78, -1.22], [s * 0.84, -0.5]);
  }
  if (grip === 7) pen.curve(second, 0.38, [[0, -0.8], [0.7, -1.2], [0.2, -1.9], [-0.55, -1.6], [-0.2, -1.2], [0.15, -1.45]]);
  // The head
  if (grip === 9) pen.box(color, -0.95, -0.95, 1.9, 1.9, 0.3);
  else if (grip === 1) {
    pen.ball(color, 0, 0, 1.05, 1);
    pen.form(second, (c) => c.arc(0, 0, 1.03, Math.PI + 0.35, TAU - 0.35));
    pen.ball(hall.gold, 0, -1.08, 0.24);
  } else pen.ball(color, 0, 0, 1, grip === 10 ? 1.12 : 1);
  if (grip === 10) for (const s of [-1, 1]) pen.arc(dark, 0.08, s * 0.05, -0.72, 0.36 + s * 0.12, 0.3, 2.6);
  const line = distinct(color, [toned(look, look.ink, 0.04), look.pale], 95);
  const cheek = lerpColor(color, look.single ? look.ink : near(look, 5, 0.5), 0.34);
  for (const s of [-1, 1]) {
    pen.disc(cheek, s * 0.62, 0.32, 0.2, 0.14);
    if (feeling === 'shut' || feeling === 'proud') pen.arc(line, 0.13, s * 0.4, feeling === 'shut' ? -0.1 : 0.06, 0.2, feeling === 'shut' ? 0.1 : Math.PI + 0.1, feeling === 'shut' ? Math.PI - 0.1 : TAU - 0.1);
    else if (feeling === 'dizzy') {
      pen.line(line, 0.12, [s * 0.4 - 0.16, -0.18], [s * 0.4 + 0.16, 0.12]);
      pen.line(line, 0.12, [s * 0.4 + 0.16, -0.18], [s * 0.4 - 0.16, 0.12]);
    } else pen.disc(line, s * 0.38, -0.04, 0.13, 0.17);
    if (feeling === 'puzzled') pen.line(line, 0.1, [s * 0.38 - 0.2, -0.36 - s * 0.08], [s * 0.38 + 0.2, -0.4 + s * 0.02]);
  }
  if (grip === 2) {
    pen.ball(distinct(color, [near(look, 32, 0.6), look.ink], 60), 0, 0.34, 0.62, 0.24);
    pen.arc(line, 0.08, 0, 0.18, 0.42, 0.6, Math.PI - 0.6);
  } else if (grip === 5) {
    pen.ball(look.pale, 0, 0.42, 0.46, 0.34, 0, 0.08);
    pen.disc(look.ink, 0, 0.28, 0.17, 0.12);
    pen.arc(look.ink, 0.08, 0, 0.36, 0.2, 0.3, Math.PI - 0.3);
  } else if (feeling === 'open' || feeling === 'dizzy') pen.disc(line, 0, 0.45, 0.17, 0.2);
  else if (feeling === 'puzzled') pen.curve(line, 0.11, [[-0.24, 0.44], [-0.06, 0.38], [0.08, 0.48], [0.26, 0.4]]);
  else pen.arc(line, 0.11, 0, 0.22, 0.3, 0.25, Math.PI - 0.25);
  extra?.(pen);
}

/** Closed or half open, the tip down. The pen is at the rim of the stand. */
function drawUmbrella(pen: Pen, hall: Hall, shade: Shade) {
  const { look } = hall;
  const { grip, cloth, plan, half = false, feeling = 'smile', lean = 0, size = 1, tint = 0, extra } = shade;
  const colors = hall.cloths[cloth % hall.cloths.length];
  const color = hall.grips[tint % hall.grips.length];
  pen.at(0, 0, size, (p) => {
    const w = half ? 0.37 : 0.155;
    const top = half ? -0.5 : -0.58;
    const tips = half ? 6 : 4;
    const outline = (c: Ctx) => {
      c.moveTo(-0.05, 0.5);
      c.bezierCurveTo(half ? -0.06 : -0.12, 0.1, -w * (half ? 0.7 : 1), -0.2, -w, top);
      for (let i = 0; i < tips; i++) c.quadraticCurveTo(-w + ((i + 0.5) / tips) * w * 2, top + (half ? 0.12 : 0.02), -w + ((i + 1) / tips) * w * 2, top - (half ? 0 : i % 2 ? 0.0 : 0.05));
      c.bezierCurveTo(w * (half ? 0.7 : 1), -0.2, half ? 0.06 : 0.12, 0.1, 0.05, 0.5);
      c.closePath();
    };
    if (half) {
      // One looks into it
      p.ball(deep(look, colors[0], 0.5), 0, top + 0.03, w, 0.1);
      for (let i = 1; i < 6; i++) p.line(deep(look, colors[0], 0.75), 0.016, [0, top + 0.1], [-w + (i / 6) * w * 2, top - 0.05]);
    }
    p.line(look.ink, 0.085, [0, top + 0.05], [0, top - 0.16]);
    p.line(lerpColor(look.ink, look.pale, 0.72), 0.042, [0, top + 0.05], [0, top - 0.16]);
    p.form(colors[0], outline, 0.032);
    p.clip(outline, () => {
      drawPlan(p, plan, colors);
      const fold = withAlpha(look.ink, 0.3);
      if (half) for (let i = 1; i < 6; i++) p.curve(fold, 0.018, [[-w + (i / 6) * w * 2, top + 0.02], [(-w + (i / 6) * w * 2) * 0.62, -0.12], [0, 0.45]]);
      else {
        p.curve(fold, 0.02, [[-0.06, top], [-0.04, -0.2], [-0.02, 0.3]]);
        p.curve(fold, 0.02, [[0.07, top], [0.07, -0.25], [0.03, 0.3]]);
        p.line(deep(look, colors[0], 0.55), 0.07, [-0.2, -0.16], [0.2, -0.2]);
        p.disc(hall.gold, 0.03, -0.18, 0.026);
      }
    });
    for (let i = 0; i <= tips; i++) p.disc(look.pale, -w + (i / tips) * w * 2, top - (half ? 0.01 : 0), 0.02);
    p.at(0, top - 0.3, 0.19, (head) => drawGrip(head, hall, grip, color, hall.grips[(tint + 2) % hall.grips.length], feeling, extra), lean * -0.5, false, 0.14);
  }, lean);
}

// ── Stands and puddles ─────────

function drawStand(pen: Pen, hall: Hall, kind: number, inside: () => void) {
  const { look, dark } = hall;
  const [a, b, c] = hall.cloths[(kind * 2 + 1) % hall.cloths.length];
  const w = 0.5;
  pen.disc(hall.shade, 0.1, 0.0, 0.62, 0.1);
  const shapes: readonly (readonly Dot[])[] = [
    [[-w, RIM], [-w * 0.92, -0.02], [w * 0.92, -0.02], [w, RIM]],
    [[-w, RIM], [-w * 0.76, -0.02], [w * 0.76, -0.02], [w, RIM]],
    [[-w * 0.9, RIM], [-w * 1.14, -0.36], [-w * 0.66, -0.02], [w * 0.66, -0.02], [w * 1.14, -0.36], [w * 0.9, RIM]],
    [[-w * 0.9, RIM], [-w * 1.06, -0.3], [-w * 0.9, -0.02], [w * 0.9, -0.02], [w * 1.06, -0.3], [w * 0.9, RIM]],
  ];
  const color = [a, hall.wood, a, hall.wood, a][kind % 5];
  const points = shapes[kind % 5 === 4 ? 0 : kind % 5];
  const wide = Math.abs(points[0][0]);
  pen.ball(deep(look, color, 0.6), 0, RIM, wide, 0.1);
  inside();
  const outline = (t: Ctx) => {
    const n = points.length;
    t.moveTo(...points[0]);
    if (n > 4) t.quadraticCurveTo(points[1][0], points[1][1], points[2][0], points[2][1]);
    else t.lineTo(...points[1]);
    t.quadraticCurveTo(0, 0.09, points[n > 4 ? 3 : 2][0], -0.02);
    if (n > 4) t.quadraticCurveTo(points[4][0], points[4][1], points[5][0], points[5][1]);
    else t.lineTo(...points[3]);
    t.quadraticCurveTo(0, RIM + 0.2, ...points[0]);
  };
  pen.form(color, outline, 0.034);
  pen.clip(outline, () => {
    const hoop = (y: number, tone: string, width: number) => pen.curve(tone, width, [[-0.7, y - 0.03], [-0.3, y + 0.05], [0.3, y + 0.05], [0.7, y - 0.03]]);
    if (kind % 5 === 0) for (const [k, y] of [-0.4, -0.27, -0.14].entries()) hoop(y, k === 1 ? c : b, 0.085);
    else if (kind % 5 === 1) for (let j = 0; j < 6; j++) for (let i = -5; i < 5; i++) pen.limb(light(look, color, wrap(i + j, 2) ? 0.45 : 0.2), [[i * 0.12 + 0.02, -0.46 + j * 0.095], [i * 0.12 + 0.1, -0.46 + j * 0.095]], [0.034, 0.034], 0.014);
    else if (kind % 5 === 2) {
      hoop(-0.45, b, 0.06);
      for (let i = -3; i < 4; i++) for (let k = 0; k < 5; k++) pen.disc(k ? b : c, ...polar(k ? 0.05 : 0, (k / 4) * TAU, i * 0.24, -0.25), 0.045);
      hoop(-0.08, b, 0.05);
    } else if (kind % 5 === 3) {
      for (let i = -3; i < 4; i++) pen.line(deep(look, color, 0.45), 0.02, [i * 0.16, -0.6], [i * 0.15, 0.06]);
      for (const y of [-0.44, -0.12]) hoop(y, dark, 0.06);
    } else for (let i = -3; i < 4; i++) {
      pen.facet(b, [i * 0.2, -0.44], [i * 0.2 + 0.1, -0.24], [i * 0.2, -0.04], [i * 0.2 - 0.1, -0.24]);
      pen.disc(c, i * 0.2 + 0.1, -0.36, 0.03);
    }
  });
}

/** What an umbrella has seen lies in the puddle under it */
function drawPuddle(pen: Pen, hall: Hall, picture: number) {
  const { look, puddle, glint } = hall;
  const pool: Dot[] = [[-0.72, 0.2], [-0.5, 0.08], [0.05, 0.05], [0.56, 0.08], [0.74, 0.22], [0.5, 0.4], [0.1, 0.42], [-0.42, 0.42]];
  pen.blob(puddle, pool, 0.028);
  pen.clip((c) => traceSmooth(c, pool), () => {
    if (picture === 0) {
      pen.form(hall.red, heart(0, 0.24, 0.13), 0.02);
      for (const x of [-0.5, -0.36, -0.24, 0.24, 0.36, 0.5]) pen.line(glint, 0.026, [x, 0.12 + Math.abs(x) * 0.14], [x - 0.04, 0.24 + Math.abs(x) * 0.14]);
    } else if (picture === 1) for (const [x, h] of [[-0.34, 0.2], [0.34, 0.18], [0.02, 0.28]]) {
      pen.poly(deep(look, puddle, 0.4), [[x - 0.26, 0.4], [x, 0.4 - h], [x + 0.26, 0.4]], 0.018);
      pen.facet(look.pale, [x - 0.07, 0.4 - h * 0.72], [x, 0.4 - h], [x + 0.07, 0.4 - h * 0.72]);
    } else if (picture === 2) {
      pen.box(hall.red, -0.44, 0.14, 0.86, 0.17, [0.05, 0.12, 0.02, 0.02], 0.02);
      for (let k = 0; k < 4; k++) {
        pen.flat(look.pale, -0.38 + k * 0.2, 0.17, 0.12, 0.07, 0.01);
        pen.ball(look.ink, -0.32 + k * 0.2, 0.32, 0.035, 0.035, 0, 0);
      }
      pen.line(look.ink, 0.02, [-0.7, 0.36], [0.7, 0.36]);
    } else if (picture === 3) {
      pen.disc(hall.gold, 0, 0.23, 0.13);
      pen.disc(puddle, 0.06, 0.2, 0.11);
      for (const [x, y] of [[-0.42, 0.18], [0.36, 0.16], [0.48, 0.3], [-0.24, 0.32]]) pen.facet(look.pale, ...starDots(x, y, 0.045));
    } else if (picture === 4) {
      pen.poly(hall.red, [[-0.26, 0.28], [0.26, 0.28], [0.18, 0.37], [-0.18, 0.37]], 0.02);
      pen.poly(look.pale, [[0, 0.26], [0, 0.09], [0.2, 0.26]], 0.018);
      pen.curve(glint, 0.025, [[-0.7, 0.36], [-0.4, 0.33], [-0.1, 0.39], [0.2, 0.36], [0.6, 0.39]]);
    } else if (picture === 5) for (const [x, w, h] of [[-0.44, 0.18, 0.2], [-0.24, 0.16, 0.28], [-0.06, 0.22, 0.17], [0.18, 0.16, 0.26], [0.36, 0.2, 0.19]]) {
      pen.flat(deep(look, puddle, 0.55), x, 0.4 - h, w, h);
      for (const [i, j] of [[0.03, 0.04], [0.09, 0.04], [0.06, 0.1]]) pen.flat(hall.gold, x + i, 0.4 - h + j, 0.035, 0.035);
    }
    else if (picture === 6) {
      pen.blob(look.pale, [[-0.4, 0.26], [-0.3, 0.13], [-0.12, 0.12], [0.02, 0.16], [0.08, 0.27], [-0.16, 0.31]], 0.02);
      for (const y of [0.17, 0.25, 0.33]) pen.curve(glint, 0.026, [[0.14, y], [0.32, y - 0.03], [0.5, y + 0.02], [0.44, y + 0.05]]);
    } else {
      pen.limb(hall.gold, [[-0.12, 0.3], [0.1, 0.3]], [0.08, 0.06], 0.02);
      pen.ball(hall.gold, -0.12, 0.19, 0.07, 0.065, 0, 0.02);
      pen.facet(hall.red, [-0.18, 0.18], [-0.27, 0.21], [-0.18, 0.23]);
      pen.disc(look.ink, -0.14, 0.18, 0.014);
      for (const x of [-0.42, 0.34]) pen.curve(glint, 0.025, [[x - 0.12, 0.32], [x, 0.29], [x + 0.12, 0.33]]);
    }
  });
  pen.curve(glint, 0.026, [[-0.6, 0.17], [-0.48, 0.12], [-0.3, 0.1]]);
}

// ── On the wall ─────────

function coat(pen: Pen, hall: Hall, x: number, color: string, plan: number, hat: boolean) {
  const { look } = hall;
  const trim = distinct(color, [hall.gold, look.pale, look.ink], 90);
  const y = -2.02;
  for (const s of [-1, 1]) pen.limb(color, [[x + s * 0.13, y + 0.16], [x + s * 0.24, y + 0.42], [x + s * 0.23, y + 0.74]], [0.07, 0.075, 0.07]);
  const body: Dot[] = [[x - 0.08, y + 0.03], [x - 0.2, y + 0.14], [x - 0.19, y + 0.5], [x - 0.27, y + 0.98], [x + 0.27, y + 0.98], [x + 0.19, y + 0.5], [x + 0.2, y + 0.14], [x + 0.08, y + 0.03]];
  pen.poly(color, body);
  pen.clip((c) => { for (const p of body) c.lineTo(...p); c.closePath(); }, () => {
    if (plan === 1) for (let k = -3; k < 4; k++) pen.line(trim, 0.022, [x + k * 0.09, y], [x + k * 0.1, y + 1]);
    if (plan === 2) for (const h of [0.66, 0.78, 0.9]) pen.flat(trim, x - 0.3, y + h, 0.6, 0.045);
  });
  pen.line(deep(look, color, 0.55), 0.022, [x, y + 0.1], [x, y + 0.97]);
  for (const h of [0.26, 0.42, 0.58]) pen.disc(trim, x + 0.05, y + h, 0.026);
  pen.facet(deep(look, color, 0.3), [x - 0.09, y + 0.03], [x + 0.09, y + 0.03], [x, y + 0.22]);
  if (hat) {
    pen.ball(trim, x, y - 0.02, 0.26, 0.07);
    pen.form(trim, (c) => {
      c.moveTo(x - 0.15, y - 0.03);
      c.bezierCurveTo(x - 0.15, y - 0.26, x + 0.15, y - 0.26, x + 0.15, y - 0.03);
      c.closePath();
    });
    pen.line(color, 0.045, [x - 0.14, y - 0.06], [x + 0.14, y - 0.06]);
  }
}

function clock(pen: Pen, hall: Hall, x: number, y: number, time: number) {
  const { look } = hall;
  pen.ball(hall.wood, x, y, 0.3, 0.3);
  pen.ball(look.pale, x, y, 0.23, 0.23, 0, 0.02);
  for (let k = 0; k < 12; k++) pen.line(toned(look, look.ink, 0.05), k % 3 ? 0.014 : 0.03, polar(0.17, (k / 12) * TAU, x, y), polar(0.205, (k / 12) * TAU, x, y));
  const ink = toned(look, look.ink, 0.04);
  pen.line(ink, 0.036, [x, y], polar(0.1, time * TAU, x, y));
  pen.line(ink, 0.024, [x, y], polar(0.16, time * TAU * 12, x, y));
  pen.disc(hall.red, x, y, 0.03);
  pen.line(hall.wood, 0.03, [x, y + 0.3], [x + 0.06, y + 0.62]);
  pen.ball(hall.gold, x + 0.065, y + 0.66, 0.085);
}

interface Scene2 {
  stand: number;
  picture: number;
  /** From the left to the right, the last one in front */
  shades: (hall: Hall) => readonly (Shade & { x: number })[];
  extra?: (pen: Pen, hall: Hall, coats: (kind: Kind) => Coat) => void;
}
const SCENES: readonly Scene2[] = [
  { // In love, in the rain
    stand: 0, picture: 0,
    shades: () => [{ x: -0.2, grip: 0, cloth: 0, plan: 4, lean: -0.02, feeling: 'shut', tint: 0 }, { x: 0.22, grip: 6, cloth: 3, plan: 1, lean: -0.05, feeling: 'smile', tint: 1 }],
    extra: (pen, hall) => {
      for (const [x, y, r] of [[0.36, -1.8, 0.1], [0.5, -1.98, 0.06], [-0.46, -1.74, 0.07]]) pen.form(hall.red, heart(x, y, r), 0.022);
    },
  },
  { // The stick knows the mountains
    stand: 3, picture: 1,
    shades: () => [{ x: -0.28, grip: 9, cloth: 5, plan: 10, lean: -0.24, feeling: 'open', tint: 2 }, { x: 0.3, grip: 12, cloth: 2, plan: 2, half: true, lean: 0.24, feeling: 'open', tint: 3, size: 0.92 }],
    extra: (pen, hall) => {
      // Badges from every hut
      pen.limb(hall.wood, [[0.0, 0.0], [0.02, -0.6], [0, -1.2]], [0.07, 0.075, 0.08], 0.034);
      for (const [k, y] of [-0.02, -0.22, -0.42, -0.62, -0.82].entries()) pen.poly([hall.red, hall.gold, hall.look.pale, hall.green, hall.red][k], [[-0.055, y - 0.06], [0.075, y - 0.06], [0.07, y + 0.03], [0.01, y + 0.08], [-0.05, y + 0.03]], 0.018);
      pen.at(0, -1.26, 0.2, (head) => {
        drawGrip(head, hall, 10, hall.wood, hall.gold, 'proud');
        head.limb(hall.look.pale, [[-0.42, 0.34], [0, 0.24], [0.42, 0.34]], [0.08, 0.2, 0.08], 0.1);
      }, 0, false, 0.14);
    },
  },
  { // It was left on a train and came back changed
    stand: 1, picture: 2,
    shades: (hall) => [{ x: -0.26, grip: 1, cloth: 6, plan: 0, lean: -0.2, feeling: 'puzzled', tint: 1 }, { x: 0.28, grip: 3, cloth: 1, plan: 9, lean: 0.22, feeling: 'open', tint: 0 }, { x: 0.02, grip: 8, cloth: 7, plan: 7, half: true, feeling: 'smile', tint: 3, size: 1.06, extra: (head) => {
      head.line(hall.look.ink, 0.14, [-0.9, -0.12], [0.9, -0.12]);
      for (const s of [-1, 1]) head.ball(lerpColor(hall.look.ink, hall.look.pale, 0.16), s * 0.4, -0.04, 0.34, 0.27, 0, 0.1);
      head.limb(hall.red, [[-0.75, -0.72], [0, -0.92], [0.75, -0.72]], [0.16, 0.2, 0.16]);
    } }],
    extra: (pen, hall) => {
      // Labels from far away
      for (const [x, y, turn, color] of [[-0.12, -0.2, -0.3, hall.look.pale], [0.13, -0.32, 0.25, hall.gold]] as const) pen.at(x, y, 1, (p) => {
        p.box(color, -0.07, -0.05, 0.16, 0.1, 0.02, 0.018);
        p.disc(hall.red, 0.01, 0, 0.028);
      }, turn);
    },
  },
  { // A mouse lives in the green one
    stand: 4, picture: 3,
    shades: () => [{ x: 0.36, grip: 4, cloth: 5, plan: 5, lean: 0.24, feeling: 'puzzled', tint: 2 }, { x: -0.1, grip: 5, cloth: 4, plan: 11, half: true, lean: -0.06, feeling: 'proud', tint: 0, size: 1.12 }],
    extra: (pen, hall, coats) => {
      pen.at(0.1, -0.36, 0.42, (p) => drawBeast(p, coats('mouse'), { hands: [[-0.2, -0.34], [0.24, -0.62]], mood: 'smile' }, { scarf: hall.red }));
      pen.form(hall.cloths[4][0], (c) => {
        c.moveTo(-0.07, -0.42);
        c.quadraticCurveTo(0.08, -0.34, 0.26, -0.46);
        c.lineTo(0.2, -0.18);
        c.lineTo(-0.02, -0.16);
        c.closePath();
      }, 0.022);
      // Door, window and washing
      pen.box(hall.red, -0.2, -0.24, 0.11, 0.16, [0.055, 0.055, 0, 0], 0.02);
      pen.disc(hall.gold, -0.115, -0.15, 0.012);
      pen.curve(hall.look.ink, 0.016, [[-0.34, -0.5], [-0.52, -0.44], [-0.68, -0.52]]);
      for (const [k, x] of [-0.44, -0.58].entries()) pen.box(k ? hall.gold : hall.red, x - 0.045, -0.45, 0.09, 0.1, 0.01, 0.018);
    },
  },
  { // Far too small for the sea
    stand: 2, picture: 4,
    shades: () => [{ x: -0.26, grip: 11, cloth: 2, plan: 8, half: true, lean: -0.2, feeling: 'proud', tint: 3 }, { x: 0.28, grip: 2, cloth: 8, plan: 6, lean: 0.12, feeling: 'open', tint: 1, size: 0.74 }],
  },
  { // Home late
    stand: 3, picture: 5,
    shades: () => [{ x: -0.3, grip: 7, cloth: 3, plan: 3, lean: -0.22, feeling: 'shut', tint: 2 }, { x: 0.3, grip: 0, cloth: 6, plan: 5, lean: 0.2, feeling: 'open', tint: 0 }, { x: 0, grip: 12, cloth: 1, plan: 7, feeling: 'shut', tint: 3, size: 1.08 }],
    extra: (pen, hall, coats) => {
      // The cat has the warm place
      pen.at(0.72, 0.04, 0.62, (p) => drawBeast(p, coats('cat'), { hands: [[-0.1, -0.1], [0.12, -0.1]], mood: 'sleep', nod: 0.12 }, { scarf: hall.gold }));
    },
  },
  { // One gust, and never the same again
    stand: 0, picture: 6,
    shades: () => [{ x: 0.3, grip: 9, cloth: 4, plan: 2, lean: 0.24, feeling: 'puzzled', tint: 1 }, { x: -0.04, grip: 7, cloth: 0, plan: 10, half: true, lean: -0.1, feeling: 'dizzy', tint: 2, size: 1.1 }],
    extra: (pen, hall) => {
      for (const [a, b] of [[-0.42, 0.24], [-0.24, 0.32], [0.26, 0.28]]) pen.line(hall.look.ink, 0.024, [a, -0.52], [a + a * 0.5, -0.52 - b]);
      for (const k of [0, 1, 2]) pen.facet(hall.gold, ...starDots(-0.3 + k * 0.26, -1.5 - (k % 2) * 0.1, 0.07));
    },
  },
  { // Two ducks and what they talk about
    stand: 2, picture: 7,
    shades: () => [{ x: -0.26, grip: 2, cloth: 7, plan: 9, half: true, lean: -0.18, feeling: 'smile', tint: 3 }, { x: 0.28, grip: 2, cloth: 5, plan: 0, lean: 0.14, feeling: 'shut', tint: 1 }],
    extra: (pen, hall) => {
      pen.blob(hall.look.pale, [[-0.16, -1.36], [-0.12, -1.52], [0.06, -1.57], [0.22, -1.5], [0.22, -1.36], [0.06, -1.3], [-0.06, -1.3], [-0.12, -1.22]], 0.024);
      pen.disc(hall.puddle, 0.04, -1.42, 0.05);
      pen.facet(hall.puddle, [0, -1.44], [0.08, -1.44], [0.04, -1.53]);
    },
  },
];

// scheme-mode: semantic — calm walls from the ground, wood for floor and stands, and all bright colours on the cloth
export const umbrellaStandSecrets: PatternGenerator = {
  name: 'umbrella-stand-secrets',
  displayName: 'Umbrella Stand Secrets',
  description:
    'In the hall the umbrellas tell each other what they have seen, and it lies in the puddles under them. One was in love in the rain, a stick knows the mountains, one was left on a train and came back changed, and a mouse lives in the green one.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const umbrellaSize = getParam(options, paramDefs, 'umbrellaSize');
    const handleKinds = getParam(options, paramDefs, 'handleKinds');
    const hallThings = getParam(options, paramDefs, 'hallThings');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.19, 30) * umbrellaSize;
    const [slideX, slideY, order] = rolls(forkRand(rand), 3);
    const place = forkPlaces(rand);
    const sceneDeck = deckOf(rand, SCENES.length);
    const wallDeck = deckOf(rand, 6);

    const few = fewHues(look);
    const tone = (hue: number, level: number, plain: number) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
    const paper = (hue: number, plain: number) => (night ? lerpColor(ink, tone(hue, 0.42, plain * 0.6), 0.42) : lerpColor(tone(hue, 0.8, plain), pale, 0.42));
    const hall: Hall = {
      look,
      walls: [paper(200, 0.8), paper(40, 0.9), paper(345, 0.85), paper(165, 0.76)],
      floor: night ? lerpColor(ink, tone(28, 0.4, 0.4), 0.55) : lerpColor(tone(30, 0.68, 0.6), pale, 0.22),
      tile: night ? lerpColor(ink, tone(28, 0.5, 0.5), 0.7) : lerpColor(tone(30, 0.78, 0.7), pale, 0.4),
      board: night ? lerpColor(ink, tone(28, 0.34, 0.3), 0.7) : tone(26, 0.44, 0.34),
      puddle: tone(200, 0.62, 0.62),
      glint: lerpColor(pale, tone(200, 0.8, 0.9), 0.15),
      shade: withAlpha(ink, 0.24),
      wood: tone(28, 0.52, 0.5),
      dark: lerpColor(ink, pale, 0.2),
      gold: tone(46, 0.82, 0.9),
      red: tone(6, 0.5, 0.3),
      green: tone(140, 0.48, 0.3),
      cloths: [
        [tone(6, 0.5, 0.3), pale, tone(46, 0.82, 0.86)], [tone(212, 0.36, 0.14), tone(46, 0.82, 0.86), pale], [tone(46, 0.8, 0.84), tone(6, 0.5, 0.26), pale],
        [tone(345, 0.72, 0.7), tone(300, 0.38, 0.16), pale], [tone(150, 0.44, 0.24), pale, tone(46, 0.84, 0.9)], [tone(300, 0.42, 0.2), tone(345, 0.78, 0.8), tone(46, 0.84, 0.9)],
        [pale, tone(212, 0.38, 0.16), tone(6, 0.52, 0.36)], [tone(200, 0.58, 0.46), pale, tone(300, 0.36, 0.14)], [tone(28, 0.62, 0.56), tone(212, 0.32, 0.12), pale],
      ],
      grips: [tone(36, 0.72, 0.74), lerpColor(pale, tone(46, 0.85, 0.9), 0.35), tone(24, 0.52, 0.5), tone(40, 0.82, 0.86)],
      coats: [tone(212, 0.36, 0.16), tone(6, 0.46, 0.26), tone(46, 0.74, 0.76), tone(150, 0.42, 0.24), tone(300, 0.44, 0.24)],
    };

    ctx.fillStyle = hall.walls[0];
    ctx.fillRect(0, 0, options.width, options.height);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.03);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH + 0.85];
    const start = Math.floor(order * 96);
    const [x0, w0] = [-hx - 0.1, hx * 2 + 0.2];
    for (const row of repeats(offY, HIGH, hy, HIGH)) {
      const y0 = offY + row * HIGH;
      const turn = wrap(row + start, hall.walls.length);
      const wall = hall.walls[turn];
      const top = y0 - HIGH + FLOOR;
      pen.flat(wall, x0, top, w0, HIGH);
      // Quiet wallpaper: wide stripes, small sprigs or arches
      const second = night ? lerpColor(wall, pale, 0.07) : deep(look, wall, 0.07);
      for (const k of repeats(offX, 0.43, hx, 0.5)) {
        const x = offX + k * 0.43;
        if (turn % 3 === 0) pen.flat(second, x, top, 0.215, HIGH - FLOOR);
        else for (let j = 0; j < 5; j++) {
          const [a, b] = [x + (j % 2) * 0.215, top + 0.24 + j * 0.38];
          if (turn % 3 === 1) {
            pen.disc(second, a, b, 0.05, 0.08);
            for (const s of [-1, 1]) pen.disc(second, a + s * 0.07, b + 0.07, 0.03, 0.06, s * 0.6);
          } else pen.arc(second, 0.04, a, b, 0.13, Math.PI, TAU);
        }
      }
      // Rail with hooks, skirting, floor
      pen.box(hall.board, x0, top + 0.09, w0, 0.1, 0, 0.024);
      pen.box(hall.board, x0, y0 - 0.24, w0, 0.16, 0, 0.024);
      pen.flat(hall.floor, x0, y0 - 0.08, w0, FLOOR + 0.08);
      const slab = WIDE / 4;
      for (const k of repeats(offX, slab, hx, slab * 2)) for (const j of [0, 1]) if (wrap(k + j, 2)) pen.facet(hall.tile, [offX + k * slab + 0.06, y0 - 0.08 + j * 0.24], [offX + (k + 1) * slab + 0.06, y0 - 0.08 + j * 0.24], [offX + (k + 1) * slab, y0 - 0.08 + (j + 1) * 0.3], [offX + k * slab, y0 - 0.08 + (j + 1) * 0.3]);
      pen.flat(hall.board, x0, y0 + FLOOR - 0.05, w0, 0.05);

      const stands = repeats(offX, WIDE, hx, WIDE).map((col) => ({ col, x: offX + (col + wrap(row, 2) / 2) * WIDE }));
      for (const { col, x } of stands) {
        // Between two stands hangs what the people have left
        const a = x + WIDE / 2;
        if (!see(a, y0 - 1.4, 0.9)) continue;
        const own = rolls(place(row, col), 12);
        const kind = dealt(wallDeck, col + row * 2 + start);
        pen.at(a, y0, 1, (p) => {
          for (const s of [-0.26, 0.26]) p.ball(hall.gold, s, -HIGH + FLOOR + 0.14, 0.035, 0.035, 0, 0.018);
          if (own[0] > hallThings) return;
          const [c1, c2] = [Math.floor(own[1] * 5), Math.floor(own[2] * 4)];
          if (kind === 0) clock(p, hall, 0, -1.5, own[3]);
          else if (kind === 1) {
            // Somebody from the family
            p.box(hall.gold, -0.27, -1.78, 0.54, 0.62, 0.03);
            p.box(lerpColor(hall.puddle, pale, 0.4), -0.21, -1.72, 0.42, 0.5, 0.01, 0.018);
            p.clip((c) => c.rect(-0.21, -1.72, 0.42, 0.5), () => {
              p.ball(hall.coats[c1], 0, -1.14, 0.24, 0.22);
              p.at(0, -1.46, 0.13, (head) => drawGrip(head, hall, [0, 12, 5][c2 % 3], hall.grips[c2], hall.red, 'proud'), 0, false, 0.14);
            });
          } else {
            const single = kind === 3 || kind === 5;
            if (single) coat(p, hall, 0, hall.coats[c1], c2 % 3, true);
            else {
              coat(p, hall, -0.24, hall.coats[c1], c2 % 3, own[4] < 0.6);
              coat(p, hall, 0.26, hall.coats[(c1 + 2) % 5], (c2 + 1) % 3, own[5] < 0.6);
            }
          }
        });
      }
      for (const { col, x } of stands) {
        if (!see(x, y0 - 0.8, 1.5)) continue;
        const own = rolls(place(row + 5000, col), 8);
        // The same story in another year has other cloth. Only the green one stays green.
        const again = Math.floor(own[7] * 5);
        const scene = SCENES[dealt(sceneDeck, col + row * 3 + start)];
        pen.at(x, y0, 1, (p) => {
          drawPuddle(p, hall, scene.picture);
          drawStand(p, hall, scene.stand, () => {
            for (const shade of scene.shades(hall)) p.at(shade.x, RIM + 0.04, 1, (q) => drawUmbrella(q, hall, { ...shade, cloth: shade.cloth === 4 ? 4 : shade.cloth + again + (shade.cloth < 4 && shade.cloth + again > 3 ? 1 : 0), plan: (shade.plan + again * 5) % 12, grip: own[Math.round(shade.x * 3 + 3)] < handleKinds ? shade.grip : 1 }));
            if (scene.extra) p.at(0, scene.picture === 0 || scene.picture === 5 ? 0 : RIM + 0.04, 1, (q) => scene.extra?.(q, hall, (kind) => coatOf(look, kind, wall)));
          });
        });
      }
    }
    ctx.restore();
  },
};
