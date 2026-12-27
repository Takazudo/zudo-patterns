import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'yawnKinds', label: 'Yawn Kinds', min: 2, max: 8, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'animals', label: 'Animals', min: 0.8, max: 1, step: 0.05, defaultValue: 1 },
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

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

type BalloonForm = 'oval' | 'box' | 'cloud' | 'burst' | 'wavy' | 'cut' | 'drop' | 'whisper' | 'thought' | 'tilted';

const balloonTrace = (form: BalloonForm, w: number, h: number) => (c: Ctx) => {
  const [a, b] = [w / 2, h / 2];
  if (form === 'box') c.roundRect(-a, -b, w, h, Math.min(a, b) * 0.36);
  else if (form === 'cut') {
    const k = Math.min(a, b) * 0.4;
    for (const [x, y] of [[-a + k, -b], [a - k, -b], [a, -b + k], [a, b - k], [a - k, b], [-a + k, b], [-a, b - k], [-a, -b + k]]) c.lineTo(x, y);
    c.closePath();
  } else if (form === 'tilted') {
    for (const [x, y] of [[-a * 0.9, -b * 0.86], [a * 0.98, -b], [a * 0.86, b * 0.96], [-a, b * 0.8]]) c.lineTo(x, y);
    c.closePath();
  } else if (form === 'burst') {
    for (let i = 0; i < 28; i++) {
      const [x, y] = polar(i % 2 ? 0.8 : i % 4 ? 1 : 1.14, (i / 28) * TAU + 0.1);
      c.lineTo(x * a, y * b);
    }
    c.closePath();
  } else if (form === 'cloud' || form === 'thought') {
    const count = 9;
    for (let i = 0; i < count; i++) {
      const [x, y] = polar(0.8, (i / count) * TAU);
      const from = (i / count) * TAU;
      c.ellipse(x * a, y * b, a * 0.34, b * 0.34, 0, from - 1.35, from + 1.35);
    }
    c.closePath();
  } else if (form === 'wavy') {
    for (let i = 0; i <= 60; i++) {
      const [x, y] = polar(0.95 + Math.sin((i / 60) * TAU * 10) * 0.055, (i / 60) * TAU);
      c.lineTo(x * a, y * b);
    }
    c.closePath();
  } else if (form === 'drop') {
    c.moveTo(-a, b * 0.1);
    c.bezierCurveTo(-a, -b * 1.2, a * 0.7, -b * 1.25, a, -b * 0.3);
    c.bezierCurveTo(a * 1.1, b * 0.8, -a * 0.8, b * 1.4, -a, b * 0.1);
    c.closePath();
  } else c.ellipse(0, 0, a, b, 0, 0, TAU);
};
type Area = readonly [number, number, number, number];
function balloon(pen: Pen, form: BalloonForm, [x, y, w, h]: Area, tip: Dot, fill: string, line: string, picture: (pen: Pen) => void, bow = 0.12) {
  const { ctx, pixel } = pen;
  const width = Math.max(pen.rim * 1.35, 0.9 / pixel);
  const [dx, dy] = [tip[0] - x, tip[1] - y];
  const far = Math.hypot(dx, dy) || 1;
  const [nx, ny] = [-dy / far, dx / far];
  const body = balloonTrace(form, w, h);
  const root = Math.min(w, h) * 0.13;
  // The tail leaves the balloon near its rim
  const start = Math.min(0.8, (0.36 * Math.hypot((w * dx) / far, (h * dy) / far)) / far);
  const [sx, sy] = [x + dx * start, y + dy * start];
  const [mx, my] = [mix(sx, tip[0], 0.5) + nx * bow, mix(sy, tip[1], 0.5) + ny * bow];
  const tail = () => {
    ctx.beginPath();
    ctx.moveTo(sx + nx * root, sy + ny * root);
    ctx.quadraticCurveTo(mx + nx * root * 0.5, my + ny * root * 0.5, tip[0], tip[1]);
    ctx.quadraticCurveTo(mx - nx * root * 0.5, my - ny * root * 0.5, sx - nx * root, sy - ny * root);
    ctx.closePath();
  };
  const outline = () => {
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    body(ctx);
    ctx.restore();
  };
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = line;
  ctx.fillStyle = fill;
  ctx.lineWidth = width * 2;
  if (form === 'thought' || form === 'whisper') {
    outline();
    if (form === 'whisper') {
      ctx.fill();
      ctx.setLineDash([0.06, 0.055]);
      ctx.lineWidth = width * 1.3;
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      ctx.stroke();
      ctx.fill();
    }
    for (const [t, r] of [[0.32, 0.05], [0.64, 0.036], [0.92, 0.024]]) {
      const u = 1 - t;
      const [bx, by] = [mix(x + dx * start * 1.4, tip[0], t) + nx * bow * 2 * t * u, mix(y + dy * start * 1.4, tip[1], t) + ny * bow * 2 * t * u];
      pen.form(fill, (c) => c.arc(bx, by, r, 0, TAU), width * 2, line);
    }
  } else {
    tail();
    ctx.stroke();
    outline();
    ctx.stroke();
    ctx.fill();
    tail();
    ctx.fill();
  }
  pen.at(x, y, Math.min(w * 0.72, h) * 0.38, picture, 0, false, 0.05);
}

/** The strong tones of a picture, with a grey step for each when there is one colour only */
interface Tones {
  line: string;
  white: string;
  red: string;
  gold: string;
  blue: string;
  green: string;
  plum: string;
  coral: string;
  bright: readonly string[];
}
function tonesOf(look: Look): Tones {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const [red, gold, blue, green, plum, coral] = single
    ? [by(0.45), by(0.86), by(0.3), by(0.6), by(0.38), by(0.74)]
    : [near(look, 4, 0.5), near(look, 44, 0.7), near(look, 210, 0.42), near(look, 155, 0.48), near(look, 300, 0.44), near(look, 18, 0.66)];
  return {
    line: lerpColor(ink, single ? ink : near(look, 230, 0.2), 0.25),
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    red, gold, blue, green, plum, coral,
    bright: [red, gold, blue, coral, green, plum],
  };
}
/** A person or an animal at a place of the plane */
const put = (pen: Pen, x: number, y: number, size: number, draw: (pen: Pen) => void, mirror = false, turn = 0) => pen.at(x, y, size, draw, turn, mirror, 0.024);

// ── Yawns ─────────

/** A wide open mouth on a head with a radius of one */
function yawn(pen: Pen, jaw: string, x: number, y: number, w: number, h: number, teeth: 'none' | 'fangs' | 'flat' | 'low' = 'none') {
  const { look } = pen;
  const throat = look.single ? lerpColor(look.ink, look.pale, 0.05) : deep(look, near(look, 0, 0.3), 0.45);
  const mouth = (c: Ctx) => c.ellipse(x, y, w, h, 0, 0, TAU);
  pen.ball(jaw, x, y + h * 0.14, w * 1.3, h * 1.12);
  pen.form(throat, mouth);
  pen.clip(mouth, () => {
    pen.disc(look.single ? lerpColor(look.ink, look.pale, 0.55) : near(look, 355, 0.6), x, y + h * 0.82, w * 0.72, h * 0.5);
    if (teeth === 'fangs') for (const s of [-1, 1]) {
      pen.facet(look.pale, [x + s * w * 0.75, y - h * 0.8], [x + s * w * 0.35, y - h * 1.05], [x + s * w * 0.48, y - h * 0.3]);
      pen.facet(look.pale, [x + s * w * 0.62, y + h * 0.95], [x + s * w * 0.3, y + h * 1.05], [x + s * w * 0.46, y + h * 0.5]);
    }
    if (teeth === 'flat') pen.flat(look.pale, x - w * 0.6, y - h * 1.1, w * 1.2, h * 0.42, w * 0.12);
    if (teeth === 'low') for (const s of [-1, 1]) {
      pen.flat(look.pale, x + s * w * 0.5 - w * 0.15, y + h * 0.35, w * 0.3, h * 0.7, w * 0.12);
      pen.flat(look.pale, x + s * w * 0.52 - w * 0.13, y - h * 1.1, w * 0.26, h * 0.55, w * 0.12);
    }
  });
}
const tightEyes = (pen: Pen, color: string, gap: number, y: number, size = 0.2) => {
  for (const s of [-1, 1]) pen.arc(color, 0.11, s * gap, y, size, 0.12 * Math.PI, 0.88 * Math.PI);
};

interface Hide {
  base: string;
  mark: string;
  belly: string;
  inner: string;
}
/** Heads that only the savanna needs. The zebra keeps its mouth shut as long as it can. */
function wildHead(pen: Pen, kind: 'hippo' | 'zebra' | 'giraffe', { base, mark, belly, inner }: Hide) {
  const { look } = pen;
  const line = distinct(base, [look.ink, look.pale], 90);
  if (kind === 'hippo') {
    for (const s of [-1, 1]) {
      pen.ball(base, s * 0.62, -0.86, 0.24, 0.27);
      pen.disc(inner, s * 0.62, -0.84, 0.12, 0.14);
    }
    pen.blob(base, [[0, -0.92], [0.66, -0.76], [0.8, -0.2], [1.06, 0.3], [0.9, 0.8], [0, 0.95], [-0.9, 0.8], [-1.06, 0.3], [-0.8, -0.2], [-0.66, -0.76]]);
    tightEyes(pen, line, 0.42, -0.52, 0.17);
    pen.blob(belly, [[0, -0.12], [0.7, -0.14], [1.1, 0.2], [0.98, 0.5], [0, 0.4], [-0.98, 0.5], [-1.1, 0.2], [-0.7, -0.14]]);
    for (const s of [-1, 1]) pen.disc(line, s * 0.4, 0.06, 0.1, 0.07);
    yawn(pen, belly, 0, 0.84, 0.74, 0.54, 'low');
    return;
  }
  const slim = kind === 'giraffe' ? 0.68 : 0.76;
  if (kind === 'giraffe') for (const s of [-1, 1]) {
    pen.limb(base, [[s * 0.24, -0.8], [s * 0.3, -1.28]], [0.1, 0.09]);
    pen.ball(mark, s * 0.3, -1.34, 0.17);
  }
  else pen.blob(mark, [[-0.24, -0.7], [-0.3, -1.3], [0, -1.48], [0.3, -1.3], [0.24, -0.7]]);
  for (const s of [-1, 1]) {
    pen.blob(base, [[s * 0.5, -0.62], [s * 0.86, -1.02], [s * 1.22, -0.92], [s * 1.0, -0.54], [s * 0.62, -0.42]]);
    pen.disc(inner, s * 0.92, -0.76, 0.2, 0.1, -s * 0.6);
  }
  const skull: Dot[] = [[0, -0.95], [0.6, -0.78], [slim, -0.2], [0.56, 0.4], [0.6, 0.85], [0, 1.08], [-0.6, 0.85], [-0.56, 0.4], [-slim, -0.2], [-0.6, -0.78]];
  const outline = (c: Ctx) => traceSmooth(c, skull);
  pen.form(base, outline);
  pen.clip(outline, () => {
    if (kind === 'zebra') {
      for (const s of [-1, 1]) for (const [y, long] of [[-0.62, 0.44], [-0.3, 0.3], [0.32, 0.36], [0.56, 0.3]]) pen.facet(mark, [s * 0.95, y - 0.14], [s * (0.95 - long * 1.5), y + 0.04], [s * 0.95, y + 0.1]);
      pen.facet(mark, [-0.12, -1], [0.12, -1], [0, -0.3]);
    } else for (const [x, y, r] of [[-0.5, -0.5, 0.2], [0.5, -0.55, 0.22], [0, -0.72, 0.16], [-0.46, 0.3, 0.14], [0.44, 0.26, 0.15]]) pen.poly(mark, Array.from({ length: 6 }, (_, i): Dot => polar(r, i * 1.047 + x, x, y)), 0);
  });
  if (kind === 'giraffe') {
    tightEyes(pen, line, 0.36, -0.22);
    pen.disc(belly, 0, 0.42, 0.46, 0.3);
    for (const s of [-1, 1]) pen.disc(line, s * 0.16, 0.3, 0.05, 0.07);
    yawn(pen, belly, 0, 0.86, 0.34, 0.42, 'flat');
    return;
  }
  // The yawn has reached the cheeks
  const muzzle = lerpColor(mark, look.pale, 0.28);
  for (const s of [-1, 1]) {
    pen.line(line, 0.1, [s * 0.5, -0.3], [s * 0.28, -0.16], [s * 0.52, -0.04]);
    pen.ball(lerpColor(base, inner, 0.6), s * 0.66, 0.52, 0.42, 0.36);
  }
  pen.blob(muzzle, [[0, 0.3], [0.5, 0.42], [0.56, 0.86], [0, 1.08], [-0.56, 0.86], [-0.5, 0.42]]);
  for (const s of [-1, 1]) pen.disc(look.pale, s * 0.18, 0.5, 0.055, 0.075);
  pen.curve(look.pale, 0.1, [[-0.3, 0.8], [-0.15, 0.74], [0, 0.82], [0.15, 0.74], [0.3, 0.8]]);
}

/** Sits on y = 0 and looks at us. The head has its middle at the returned place. */
function sitting(pen: Pen, { base, mark, belly }: Hide, skin: 'plain' | 'bars' | 'spots', neck = 0, tuft = false) {
  const top = -0.56 - neck;
  pen.limb(base, [[0.2, -0.06], [0.42, -0.05], [0.5, -0.2], [0.44, -0.36]], [0.035, 0.035, 0.03, 0.022]);
  if (tuft) pen.ball(mark, 0.435, -0.4, 0.062, 0.075);
  const body: Dot[] = neck
    ? [[-0.08, top], [0.08, top], [0.11, -0.56], [0.27, -0.28], [0.29, -0.02], [0, 0.02], [-0.29, -0.02], [-0.27, -0.28], [-0.11, -0.56]]
    : [[-0.17, top], [0.17, top], [0.3, -0.26], [0.31, -0.02], [0, 0.02], [-0.31, -0.02], [-0.3, -0.26]];
  const outline = (c: Ctx) => traceSmooth(c, body);
  pen.form(base, outline);
  pen.clip(outline, () => {
    if (skin === 'plain') pen.disc(belly, 0, -0.26, 0.13, 0.24);
    if (skin === 'bars') for (let i = 0; i < 6; i++) for (const s of [-1, 1]) pen.facet(mark, [s * 0.4, -0.62 + i * 0.12], [s * 0.05, -0.55 + i * 0.12], [s * 0.4, -0.55 + i * 0.12]);
    if (skin === 'spots') for (let i = 0; i < 22; i++) pen.poly(mark, Array.from({ length: 5 }, (_, k): Dot => polar(0.052, k * 1.257 + i, -0.24 + (i % 4) * 0.16 + (Math.floor(i / 4) % 2) * 0.07, 0 - Math.floor(i / 4) * 0.155)), 0);
  });
  for (const s of [-1, 1]) {
    pen.limb(base, [[s * 0.1, -0.3], [s * 0.09, -0.05]], [0.065, 0.06]);
    pen.ball(skin === 'plain' ? base : mark, s * 0.1, -0.025, 0.09, 0.05);
  }
}

/** Moons, pillows and waves, two units wide */
function dream(pen: Pen, sign: number, line: string, gold: string, cloth: string, mark: string) {
  const pillow = (x: number, y: number, s: number, turn: number, tone: string, bars: string) => pen.at(x, y, s, (p) => {
    const outline = (c: Ctx) => {
      c.moveTo(-1.05, -0.72);
      c.quadraticCurveTo(0, -0.5, 1.05, -0.72);
      c.quadraticCurveTo(0.86, 0, 1.05, 0.72);
      c.quadraticCurveTo(0, 0.5, -1.05, 0.72);
      c.quadraticCurveTo(-0.86, 0, -1.05, -0.72);
    };
    p.form(tone, outline);
    p.clip(outline, () => {
      for (const u of [-0.6, 0, 0.6]) p.flat(bars, u - 0.12, -1, 0.24, 2);
    });
  }, turn, false, 0.09);
  const moon = (x: number, y: number, r: number, cap: boolean) => {
    pen.form(gold, (c) => {
      c.arc(x, y, r, -Math.PI * 0.42, Math.PI * 0.62, false);
      c.bezierCurveTo(x + r * 0.55, y + r * 0.72, x + r * 0.62, y - r * 0.5, ...polar(r, -Math.PI * 0.42, x, y));
      c.closePath();
    }, 0.09);
    if (cap) {
      pen.form(cloth, (c) => {
        c.moveTo(x - r * 0.1, y - r * 0.92);
        c.quadraticCurveTo(x + r * 0.9, y - r * 1.75, x + r * 1.42, y - r * 0.5);
        c.quadraticCurveTo(x + r * 1.1, y - r * 0.86, x + r * 0.92, y - r * 0.4);
        c.closePath();
      }, 0.09);
      pen.ball(mark, x + r * 1.42, y - r * 0.44, r * 0.18);
    }
  };
  const waves = (ys: readonly number[], w: number, tone: string) => {
    for (const y of ys) pen.curve(tone, 0.2, Array.from({ length: 7 }, (_, i): Dot => [-w + (i / 6) * w * 2, y + (i % 2 ? 0.16 : -0.16)]));
  };
  if (sign === 0) moon(-0.15, 0, 0.92, false);
  else if (sign === 1) pillow(0, 0, 0.98, -0.12, cloth, mark);
  else if (sign === 2) waves([-0.5, 0, 0.5], 1.2, cloth);
  else if (sign === 3) moon(-0.2, 0.1, 0.82, true);
  else if (sign === 4) {
    pillow(0.1, 0.42, 0.72, 0.06, mark, line);
    pillow(-0.1, -0.36, 0.66, -0.14, cloth, mark);
  } else if (sign === 5) {
    pen.disc(gold, 0, 0.12, 0.6);
    pen.flat(line, -1.1, 0.16, 2.2, 0.09);
    waves([0.52], 1, cloth);
  } else if (sign === 6) {
    waves([-0.62, 0.62], 1, cloth);
    moon(-0.05, 0, 0.44, false);
  } else {
    pillow(0, 0.26, 0.86, 0, cloth, mark);
    moon(-0.05, -0.42, 0.52, false);
  }
}

type Sleeper = 'lion' | 'hippo' | 'giraffe' | 'zebra' | 'pig' | 'bear' | 'monkey' | 'fox' | 'rabbit' | 'hedgehog' | 'mouse' | 'flea';
/** The way of the yawn: from the largest to the smallest */
const LINE: readonly (readonly [Sleeper, size: number, wide: number])[] = [
  ['lion', 0.86, 0.78], ['hippo', 0.8, 0.68], ['giraffe', 0.72, 0.54], ['zebra', 0.72, 0.52], ['bear', 0.7, 0.48], ['monkey', 0.6, 0.42],
  ['pig', 0.54, 0.38], ['fox', 0.48, 0.34], ['hedgehog', 0.4, 0.3], ['rabbit', 0.36, 0.26], ['mouse', 0.29, 0.24], ['flea', 0.2, 0.36],
];
const FORMS: readonly BalloonForm[] = ['oval', 'cloud', 'wavy', 'drop', 'thought', 'box', 'oval', 'cloud'];
const PERIOD = LINE.reduce((sum, [, , wide]) => sum + wide, 0);

// scheme-mode: semantic — bg tints the evening sky, foregrounds for animals and dreams
export const yawningLionBalloons: PatternGenerator = {
  name: 'yawning-lion-balloons',
  displayName: 'Yawning Lion Balloons',
  description:
    'The lion yawns, and the yawn walks through the whole savanna, from the hippo to the mouse. The zebra tries to resist, a bird has caught one in flight, and the last and smallest yawn belongs to a flea.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const balloonSize = getParam(options, paramDefs, 'balloonSize');
    const kinds = getParam(options, paramDefs, 'yawnKinds');
    const animals = getParam(options, paramDefs, 'animals');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const tones = tonesOf(look);
    const { line, white, gold, red, blue, coral, plum } = tones;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.355, 96);
    const own = forkRand(rand);
    const [slideX, slideY, firstSky] = rolls(own, 3);
    const signDeck = deckOf(own, 8);
    const cellAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.012);
    const rowH = 1.36;
    const offY = (slideY - 0.5) * 0.6 + 0.3;

    const by = (level: number) => lerpColor(ink, pale, level);
    // Evening, from the glow at the horizon to the blue above it
    const skies = single ? [by(0.62), by(0.5), by(0.4)] : [lerpColor(near(look, 24, 0.7), bg, 0.12), lerpColor(near(look, 350, 0.6), bg, 0.1), lerpColor(near(look, 285, 0.44), bg, 0.08)];
    const grounds = skies.map((sky) => lerpColor(sky, ink, 0.42));
    const paper = lerpColor(white, single ? pale : near(look, 44, 0.9), 0.16);

    const hideOf = (kind: Sleeper, behind: string): Hide => {
      if (kind === 'zebra') return { base: white, mark: lerpColor(ink, pale, 0.08), belly: white, inner: single ? by(0.6) : near(look, 355, 0.7) };
      const wanted = kind === 'hippo' ? (single ? by(0.36) : lerpColor(near(look, 240, 0.44), near(look, 300, 0.5), 0.5)) : kind === 'giraffe' ? (single ? by(0.88) : near(look, 44, 0.8)) : single ? by(0.8) : near(look, 40, 0.7);
      const base = distinct(behind, [wanted, light(look, wanted, 0.4), deep(look, wanted, 0.4)], 50);
      return { base, mark: kind === 'giraffe' ? deep(look, single ? base : near(look, 22, 0.42), single ? 0.6 : 0.1) : deep(look, base, 0.45), belly: light(look, base, 0.5), inner: lerpColor(base, single ? pale : near(look, 355, 0.7), 0.6) };
    };

    /** Draws one animal and tells where its mouth is */
    const animal = (p: Pen, kind: Sleeper, behind: string, stretch: number): Dot => {
      if (kind === 'hippo' || kind === 'zebra' || kind === 'giraffe') {
        const hide = hideOf(kind, behind);
        const neck = kind === 'giraffe' ? 0.34 : 0;
        sitting(p, hide, kind === 'hippo' ? 'plain' : kind === 'zebra' ? 'bars' : 'spots', neck);
        p.at(0, -0.72 - neck, kind === 'hippo' ? 0.3 : 0.25, (h) => wildHead(h, kind, hide), 0, false, 0.09);
        if (kind === 'zebra') {
          // Both hooves on the mouth, and still it wants to come out
          for (const s of [-1, 1]) {
            p.limb(hide.base, [[s * 0.2, -0.42], [s * 0.3, -0.36], [s * 0.12, -0.5]], [0.06, 0.055, 0.05]);
            p.ball(hide.mark, s * 0.1, -0.52, 0.062, 0.055);
            for (const k of [-0.45, -0.1, 0.25]) p.line(line, 0.02, [s * 0.38 * Math.cos(k), -0.7 + 0.38 * Math.sin(k)], [s * 0.46 * Math.cos(k), -0.7 + 0.46 * Math.sin(k)]);
          }
        }
        return [kind === 'hippo' ? 0.16 : 0.08, (kind === 'hippo' ? -0.56 : -0.58) - neck];
      }
      if (kind === 'flea') {
        const coat = distinct(behind, [ink, pale], 90);
        const shell = distinct(behind, [single ? pale : near(look, 20, 0.4), pale], 60);
        for (const s of [-1, 1]) for (const k of [0, 1, 2]) p.line(coat, 0.05, [s * 0.12, -0.42 + k * 0.1], [s * (0.34 + k * 0.05), -0.4 + k * 0.1], [s * (0.3 + k * 0.1), 0]);
        p.ball(shell, 0, -0.34, 0.22, 0.28);
        for (const y of [-0.32, -0.2]) p.arc(deep(look, shell, 0.5), 0.03, 0, y - 0.1, 0.2, 0.5, 2.64);
        for (const s of [-1, 1]) p.curve(coat, 0.035, [[s * 0.08, -0.9], [s * 0.16, -1.1], [s * 0.3, -1.14]]);
        p.at(0, -0.72, 0.25, (h) => {
          h.ball(shell, 0, 0, 1);
          tightEyes(h, distinct(shell, [ink, pale], 90), 0.42, -0.36, 0.2);
          yawn(h, light(look, shell, 0.3), 0, 0.4, 0.38, 0.42);
        }, 0, false, 0.1);
        return [0.08, -0.68];
      }
      const coat = coatOf(look, kind, behind);
      const jaw = kind === 'monkey' || kind === 'hedgehog' ? coat.muzzle : lerpColor(coat.muzzle, coat.base, 0.15);
      const mouth = (h: Pen, big: number) => yawn(h, jaw, 0, 0.62, 0.36 * big, 0.46 * big, kind === 'lion' || kind === 'fox' || kind === 'bear' ? 'fangs' : kind === 'rabbit' || kind === 'mouse' || kind === 'monkey' ? 'flat' : 'none');
      if (kind === 'lion') {
        sitting(p, { base: coat.base, mark: coat.mark, belly: coat.muzzle, inner: coat.inner }, 'plain', 0, true);
        p.at(0, -0.72, 0.29, (h) => {
          beastHead(h, coat, 'sleep');
          mouth(h, 1.25);
        }, 0, false, 0.09);
        return [0.12, -0.62];
      }
      const reach: BeastPose = stretch < 0.5
        ? { hands: [[-0.3, -0.98], [0.3, -0.98]], arms: [1, -1], mood: 'sleep' }
        : { hands: [[-0.26, -0.3], [0.17, -0.5]], mood: 'sleep' };
      drawBeast(p, coat, reach);
      p.at(0, -0.75, 0.205, (h) => mouth(h, 1.1), 0, false, 0.13);
      if (stretch >= 0.5) p.limb(coat.base, [[0.12, -0.46], [0.26, -0.46], [0.13, -0.58]], [0.05, 0.045, 0.045]);
      return [0.07, -0.7];
    };

    for (const row of repeats(offY, rowH, hy, 1.4)) {
      const y0 = row * rowH + offY;
      const tone = wrap(row + Math.floor(firstSky * 3), 3);
      const [sky, ground] = [skies[tone], grounds[tone]];
      const slide = wrap(slideX + row * 0.41, 1) * PERIOD;
      const flip = wrap(row, 2) === 1;
      pen.flat(sky, -hx - 0.1, y0 - rowH + 0.1, hx * 2 + 0.2, rowH + 0.1);
      const trips = repeats(slide, PERIOD, hx, PERIOD);
      // A low sun, and a tree above the small ones
      for (const trip of trips) {
        const at = (x: number) => (flip ? -1 : 1) * x;
        const start = slide + trip * PERIOD;
        const deco = rolls(skyAt(row, trip), 3);
        const [sunX, treeX] = [at(start + PERIOD * 0.5), at(start + PERIOD * 0.87)];
        if (see(sunX, y0 - 0.4, 0.8)) for (const [r, by2] of [[0.66, 0.14], [0.5, 0.28], [0.35, 0.6]]) pen.disc(lerpColor(sky, single ? pale : gold, by2), sunX, y0 - 0.42, r);
        if (see(treeX, y0 - 0.5, 1)) {
          const wood = lerpColor(sky, ink, 0.4);
          pen.limb(wood, [[treeX, y0], [treeX - 0.03, y0 - 0.45], [treeX - 0.2, y0 - 0.84]], [0.05, 0.035, 0.02], 0);
          pen.limb(wood, [[treeX - 0.02, y0 - 0.4], [treeX + 0.24, y0 - 0.86]], [0.03, 0.018], 0);
          for (const [dx, dy, r] of [[-0.3, -0.92, 0.3], [0.28, -0.96, 0.34], [0.02, -1.04, 0.32]]) pen.disc(lerpColor(sky, ink, 0.32), treeX + dx, y0 + dy + deco[0] * 0.04, r, r * 0.36);
        }
      }
      pen.form(ground, (c) => {
        c.moveTo(-hx - 0.2, y0 + 0.14);
        for (let i = Math.floor((-hx - 0.4) / 0.4); i * 0.4 <= hx + 0.6; i++) c.lineTo(i * 0.4, y0 - 0.06 + Math.sin(i * 1.3 + row * 2) * 0.03);
        c.lineTo(hx + 0.2, y0 + 0.14);
        c.closePath();
      }, 0);
      for (const trip of trips) {
        let x = slide + trip * PERIOD;
        const later: (() => void)[] = [];
        for (const [i, [kind, size, wide]] of LINE.entries()) {
          const px = (flip ? -1 : 1) * (x + wide / 2);
          x += wide;
          const roll = rolls(cellAt(row, trip, i), 5);
          if (!see(px, y0 - 0.5, 0.9)) continue;
          const foot = y0 + (i % 2) * 0.05;
          const present = kind === 'lion' || kind === 'flea' || roll[0] < animals;
          if (!present) {
            // A bush keeps the place warm
            for (const [dx, r] of [[-0.09, 0.1], [0.08, 0.12], [0, 0.14]]) pen.ball(lerpColor(ground, single ? pale : near(look, 130, 0.4), 0.3), px + dx, foot - r * 0.6, r);
            continue;
          }
          pen.disc(withAlpha(ink, 0.24), px, foot, size * 0.34, size * 0.06);
          let mouth: Dot = [0, 0];
          const stand = kind === 'flea' ? 0.09 : 0;
          if (stand) {
            pen.ball(lerpColor(ground, white, 0.4), px, foot - 0.03, 0.17, 0.07);
          }
          put(pen, px, foot - stand, size, (p) => {
            mouth = animal(p, kind, sky, roll[1]);
          }, flip);
          const tip: Dot = [px + (flip ? -1 : 1) * mouth[0] * size, foot - stand + mouth[1] * size];
          const pickOf = signDeck[wrap(i + row * 3 + trip * 5, 8)] % kinds;
          later.push(() => {
            if (kind === 'zebra') return;
            const w = (kind === 'lion' ? 0.64 : kind === 'flea' ? 0.24 : Math.min(0.56, 0.12 + wide * 0.92)) * balloonSize;
            const h = Math.min(0.42, w * 0.72);
            const way = flip ? -1 : 1;
            const tall = kind === 'giraffe' ? 1.42 : kind === 'flea' ? 1.1 : roll[1] < 0.5 && kind !== 'lion' && kind !== 'hippo' ? 1.06 : 1.02;
            const [bx, by3] = [px + way * (kind === 'giraffe' ? 0.36 : 0.12 + size * 0.12), Math.max(y0 - rowH + 0.2 + h / 2, foot - stand - size * tall - h * 0.56 - (size < 0.7 && i % 2 ? 0.24 : 0))];
            const cloth = [blue, red, plum, coral][wrap(i + row, 4)];
            balloon(pen, FORMS[pickOf], [bx, by3, w, h], tip, paper, line, (p) => dream(p, pickOf, line, gold, cloth, distinct(cloth, [gold, white], 90)), 0.05 * way);
          });
          if (kind === 'mouse') later.push(() => {
            // The bird has caught one in flight
            const way = flip ? -1 : 1;
            const [bx, by3] = [px - way * 0.16, y0 - 0.98];
            const body = distinct(sky, [blue, white], 80);
            const wing = distinct(body, [white, gold], 60);
            put(pen, bx, by3, 0.34, (p) => {
              p.poly(deep(look, body, 0.2), [[-0.36, 0], [-0.86, -0.16], [-0.8, 0.02], [-0.86, 0.16]]);
              p.blob(deep(look, wing, 0.2), [[0.06, -0.1], [-0.02, -0.66], [-0.26, -0.62], [-0.22, -0.06]]);
              p.blob(body, [[0.46, -0.16], [0.24, -0.3], [-0.1, -0.2], [-0.44, 0], [-0.1, 0.2], [0.26, 0.16]]);
              p.blob(wing, [[0.1, 0], [-0.1, -0.56], [-0.42, -0.62], [-0.3, 0.02]]);
              p.poly(gold, [[0.42, -0.2], [0.72, -0.06], [0.42, -0.02]]);
              p.disc(distinct(body, [ink, pale], 90), 0.29, -0.14, 0.045);
            }, flip);
            const hold: Dot = [bx + way * 0.23, by3 - 0.02];
            balloon(pen, 'cloud', [bx + way * 0.46, by3 - 0.07, 0.34 * balloonSize, 0.27 * balloonSize], hold, paper, line, (p) => dream(p, 0, line, gold, blue, white), 0.03);
          });
        }
        for (const draw of later) draw();
      }
      // Grass along the front
      for (const i of repeats(row * 0.13, 0.31, hx)) for (const k of [-1, 0, 1]) pen.line(lerpColor(ground, ink, 0.3), 0.018, [row * 0.13 + i * 0.31 + k * 0.03, y0 + 0.12], [row * 0.13 + i * 0.31 + k * 0.06, y0 + 0.02 - Math.abs(k) * -0.02]);
    }
    ctx.restore();
  },
};
