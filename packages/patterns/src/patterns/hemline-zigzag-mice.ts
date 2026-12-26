import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hemSize', label: 'Hem Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stitchDesigns', label: 'Stitch Designs', min: 2, max: 6, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'sewers', label: 'Sewers', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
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

/** The things that most scenes need, in colours of the palette that differ from each other */
interface Paints {
  look: Look;
  white: string;
  line: string;
  red: string;
  blue: string;
  green: string;
  gold: string;
  pink: string;
  wood: string;
  /** Strong colours in turn, at least five */
  pool: readonly string[];
}

function paintsOf(look: Look): Paints {
  const { ink, pale, single, brights } = look;
  const flat = fewHues(look);
  const at = (hue: number, level: number, alone: number) => (single ? lerpColor(ink, pale, alone) : near(look, hue, flat ? alone : level));
  const pool = Array.from({ length: Math.max(6, brights.length) }, (_, i) => toned(look, brights[i % brights.length], [0.5, 0.68, 0.36, 0.6, 0.78, 0.44][i % 6]));
  return {
    look,
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.45),
    line: lerpColor(ink, single ? ink : near(look, 230, 0.2), 0.25),
    red: at(4, 0.44, 0.4),
    blue: at(215, 0.4, 0.3),
    green: at(140, 0.46, 0.52),
    gold: at(44, 0.7, 0.74),
    pink: at(350, 0.72, 0.82),
    wood: at(28, 0.42, 0.46),
    pool,
  };
}

/** Mice in four furs: grey, brown, sandy and pale */
const miceOf = (look: Look, behind: string): readonly Coat[] => [
  coatOf(look, 'mouse', behind),
  { ...coatOf(look, 'bear', behind, 0.22), kind: 'mouse' },
  { ...coatOf(look, 'dog', behind), kind: 'mouse' },
  { ...coatOf(look, 'rabbit', behind), kind: 'mouse' },
];

// ── A skirt from the waist down, WIDE to the next. The floor is y = 0. ──

const WIDE = 2.24;
const HIGH = 2.96;
type Cloth = (u: number, v: number) => Dot;

/** u goes from -1 to 1 across the cloth, v from 0 at the hem to 1 */
const clothOf = (sway: number, half: number): Cloth => (u, v) => {
  const loose = (1 - v) * (1 - v);
  return [u * mix(half, half * 0.76, v) + sway * loose, -0.98 - v * 1.98 + loose * (0.12 * (1 - u * u) + Math.sin(u * 4.4 + sway * 9) * 0.04)];
};

const TEETH = 16;
const zigzag = (cloth: Cloth, low: number, tall: number, teeth = TEETH): Dot[] =>
  Array.from({ length: teeth * 2 + 1 }, (_, i) => cloth(-1 + i / teeth, low + (i % 2 ? 0 : tall)));

function weave(pen: Pen, cloth: Cloth, kind: number, a: string, b: string) {
  const cell = (u0: number, v0: number, u1: number, v1: number, color = a) => pen.facet(color, cloth(u0, v0), cloth(u1, v0), cloth(u1, v1), cloth(u0, v1));
  const way = wrap(kind, 8);
  if (way === 0) for (let i = 0; i < 8; i++) cell(-1 + i * 0.25, 0, -0.875 + i * 0.25, 1);
  else if (way === 1) for (let j = 0; j < 10; j++) for (let i = 0; i < 12; i++) (i + j) % 2 && cell(-1 + i / 6, j / 10, -1 + (i + 1) / 6, (j + 1) / 10);
  else if (way === 2 || way === 3) {
    for (let j = 0; j < 7; j++) for (let i = 0; i < 9; i++) {
      const [x, y] = cloth(-1 + (i + (j % 2) / 2) * 0.25, 0.34 + j * 0.11);
      if (way === 2) pen.disc(a, x, y, 0.075);
      else {
        for (let k = 0; k < 5; k++) pen.disc(a, ...polar(0.06, (k / 5) * TAU + j, x, y), 0.046);
        pen.disc(b, x, y, 0.034);
      }
    }
  } else if (way === 4) for (let j = 0; j < 6; j++) pen.line(a, 0.075, ...zigzag(cloth, 0.38 + j * 0.13, 0.07, 6));
  else if (way === 5) for (let j = 0; j < 7; j++) for (let i = 0; i < 9; i++) {
    const [u, v] = [-1 + (i + (j % 2) / 2) * 0.25, 0.36 + j * 0.11];
    pen.facet(a, cloth(u, v - 0.09), cloth(u + 0.095, v), cloth(u, v + 0.09), cloth(u - 0.095, v));
  } else if (way === 6) {
    // Tartan
    const soft = withAlpha(a, 0.5);
    for (let i = 0; i < 5; i++) cell(-0.96 + i * 0.4, 0, -0.78 + i * 0.4, 1, soft);
    for (let j = 0; j < 5; j++) cell(-1, 0.26 + j * 0.17, 1, 0.34 + j * 0.17, soft);
    for (let i = 0; i < 5; i++) pen.line(b, 0.024, cloth(-0.68 + i * 0.4, 0), cloth(-0.68 + i * 0.4, 1));
    for (let j = 0; j < 5; j++) pen.line(b, 0.024, ...Array.from({ length: 9 }, (_, i) => cloth(-1 + i / 4, 0.385 + j * 0.17)));
  } else for (let j = 0; j < 7; j++) for (let i = 0; i < 10; i++) {
    const [x, y] = cloth(-1 + (i + (j % 2) / 2) * 0.222, 0.36 + j * 0.1);
    pen.arc(a, 0.045, x, y - 0.06, 0.1, 0.1, Math.PI - 0.1);
  }
}

/** One border over the whole width, about a tenth of the cloth high */
function border(pen: Pen, cloth: Cloth, kind: number, v: number, tall: number, a: string, b: string) {
  const band = (from: number, to: number, color: string) => pen.poly(color, [...Array.from({ length: 13 }, (_, i) => cloth(-1.02 + i * 0.17, from)), ...Array.from({ length: 13 }, (_, i) => cloth(1.02 - i * 0.17, to))]);
  const way = wrap(kind, 6);
  if (way === 0) {
    band(v, v + tall, a);
    for (let i = 0; i < 10; i++) pen.facet(b, cloth(-1 + i * 0.2, v), cloth(-0.8 + i * 0.2, v), cloth(-0.9 + i * 0.2, v + tall * 0.94));
  } else if (way === 1) {
    // Rickrack
    const track = zigzag(cloth, v + tall * 0.2, tall * 0.6, 10);
    pen.line(deep(pen.look, a, 0.6), 0.125, ...track);
    pen.line(a, 0.09, ...track);
    for (const point of track) pen.disc(b, ...point, 0.022);
  } else if (way === 2) {
    band(v, v + tall, a);
    for (const k of [0.12, 0.46]) pen.line(b, 0.036, ...zigzag(cloth, v + tall * k, tall * 0.4, 11));
  } else if (way === 3) for (const k of [0, 0.34, 0.68]) pen.line(k === 0.34 ? b : a, 0.062, ...zigzag(cloth, v + tall * k, tall * 0.42, 7));
  else if (way === 4) {
    band(v, v + tall, a);
    pen.line(b, 0.05, ...zigzag(cloth, v + tall * 0.16, tall * 0.68, 8));
    for (let i = 0; i < 16; i++) pen.disc(b, ...cloth(-0.9375 + i * 0.125, v + tall * (i % 2 ? 0.76 : 0.26)), 0.03);
  } else {
    band(v, v + tall, a);
    for (let i = 0; i < 10; i++) pen.facet(b, cloth(-1 + i * 0.2, v + tall * 0.5), cloth(-0.9 + i * 0.2, v + tall * 0.08), cloth(-0.8 + i * 0.2, v + tall * 0.5), cloth(-0.9 + i * 0.2, v + tall * 0.92));
  }
}

/** Shoe with its toe to the right, the ankle comes in at (0, -0.3) */
function drawShoe(pen: Pen, kind: number, color: string, trim: string, sole: string) {
  const way = wrap(kind, 4);
  if (way === 0) {
    // Laced boot
    pen.box(sole, -0.2, -0.07, 0.68, 0.08, 0.02);
    pen.box(sole, -0.2, -0.07, 0.18, 0.13, 0.02);
    pen.blob(color, [[-0.17, -0.58], [0.15, -0.58], [0.15, -0.3], [0.42, -0.22], [0.47, -0.06], [-0.18, -0.06]]);
    for (let i = 0; i < 4; i++) pen.line(trim, 0.03, [0.02, -0.5 + i * 0.085], [0.14 + i * 0.012, -0.46 + i * 0.085]);
  } else if (way === 1) {
    // High heel with a bow
    pen.poly(sole, [[-0.2, -0.24], [-0.06, -0.2], [-0.12, 0.05], [-0.18, 0.05]]);
    pen.blob(color, [[-0.2, -0.36], [-0.08, -0.24], [0.14, -0.2], [0.5, -0.02], [0.4, 0.05], [0.16, 0.0], [-0.16, -0.16]]);
    pen.poly(trim, [[0.2, -0.17], [0.09, -0.27], [0.09, -0.09]]);
    pen.poly(trim, [[0.2, -0.17], [0.31, -0.23], [0.3, -0.07]]);
  } else if (way === 2) {
    // Strap shoe
    pen.box(sole, -0.2, -0.05, 0.68, 0.08, 0.02);
    pen.blob(color, [[-0.2, -0.24], [-0.04, -0.14], [0.14, -0.17], [0.4, -0.2], [0.48, -0.03], [-0.2, -0.03]]);
    pen.line(color, 0.07, [-0.14, -0.26], [0.14, -0.27]);
    pen.ball(trim, 0.11, -0.27, 0.045);
  } else {
    // Rubber boot
    pen.blob(color, [[-0.2, -0.66], [0.2, -0.66], [0.17, -0.3], [0.44, -0.22], [0.48, 0.03], [-0.2, 0.03]]);
    pen.box(trim, -0.22, -0.7, 0.44, 0.1, 0.04);
    pen.line(trim, 0.05, [-0.19, -0.02], [0.47, -0.02]);
  }
}

function needle(pen: Pen, metal: string, edge: string, size = 1) {
  pen.line(edge, 0.075 * size, [-0.16 * size, 0], [0.5 * size, 0]);
  pen.line(metal, 0.042 * size, [-0.16 * size, 0], [0.5 * size, 0]);
  pen.facet(edge, [0.46 * size, -0.036 * size], [0.62 * size, 0], [0.46 * size, 0.036 * size]);
  pen.line(edge, 0.016 * size, [-0.13 * size, 0], [-0.04 * size, 0]);
}

/** A reel standing at y = 0 */
function spool(pen: Pen, wood: string, thread: string, mark: string, size: number) {
  pen.at(0, 0, size, (s) => {
    s.box(thread, -0.34, -0.86, 0.68, 0.72, 0.08);
    for (let i = 0; i < 4; i++) s.line(mark, 0.04, [-0.33, -0.66 + i * 0.16], [0.33, -0.74 + i * 0.16]);
    s.box(wood, -0.46, -0.17, 0.92, 0.17, 0.05);
    s.box(wood, -0.46, -1.0, 0.92, 0.17, 0.05);
  });
}

/** Pinking shears, the blades look to the right, the screw is at 0 */
function shears(pen: Pen, metal: string, grip: string, edge: string) {
  for (const s of [1, -1]) {
    pen.at(0, 0, 1, (b) => {
      b.poly(metal, [[-0.1, -0.06], [0.1, -0.09], [0.92, -0.07], ...Array.from({ length: 13 }, (_, i): Dot => [0.9 - i * 0.062, i % 2 ? 0.075 : 0.015]), [-0.1, 0.07]]);
      b.limb(grip, [[-0.08, 0], [-0.34, -0.06]], [0.06, 0.055]);
      b.arc(edge, 0.135, -0.56, -0.1, 0.17, 0, TAU);
      b.arc(grip, 0.095, -0.56, -0.1, 0.17, 0, TAU);
    }, s > 0 ? 0.2 : Math.PI - 0.2, s < 0);
  }
  pen.ball(grip, 0, 0, 0.06);
}

// scheme-mode: semantic — bg tints the wall, foregrounds for the cloths, borders and threads
export const hemlineZigzagMice: PatternGenerator = {
  name: 'hemline-zigzag-mice',
  displayName: 'Hemline Zigzag Mice',
  description:
    'The mice sew the hem while the skirt keeps walking: a stitch has been set in the stocking, one rides the pinking shears, the measuring tape makes a good slide, and the lady wonders where the music comes from.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hemSize = getParam(options, paramDefs, 'hemSize');
    const stitchDesigns = Math.round(getParam(options, paramDefs, 'stitchDesigns'));
    const sewers = getParam(options, paramDefs, 'sewers');

    const look = lookOf(bg, fgColors);
    const p = paintsOf(look);
    const { white, line, gold, red, pool, wood } = p;
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.232, 66);
    const [slideX, slideY, first, firstHem, firstStory] = rolls(forkRand(rand), 5);
    const cloths = deckOf(rand, 8);
    const hems = deckOf(rand, 6);
    const placeAt = forkPlaces(rand);
    const wall = single ? bg : lerpColor(bg, night ? ink : pale, 0.35);
    const floor = single ? lerpColor(bg, night ? pale : ink, 0.18) : lerpColor(wood, bg, 0.35);
    const metal = distinct(line, [lerpColor(white, ink, 0.12)], 0);
    const { pen, hx, hy } = openScene(options, ctx, look, unit, 0.021);
    pen.flat(wall, -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    const mice = miceOf(look, wall);
    const offX = (slideX - 0.5) * WIDE;
    const offY = (slideY - 0.5) * 0.7 + 0.72;

    // From below, so that each floor covers the waists under it
    for (const row of repeats(offY, HIGH, hy, HIGH).reverse()) {
      const y = offY + row * HIGH;
      const shift = offX + wrap(row, 2) * WIDE * 0.5;
      const cols = repeats(shift, WIDE, hx, WIDE);
      for (const side of repeats(shift, 0.28, hx)) pen.flat(lerpColor(wall, ink, 0.05), shift + side * 0.28, y - 1.3, 0.14, 1.4);
      pen.flat(floor, -hx - 0.1, y - 0.03, hx * 2 + 0.2, 0.3);
      pen.line(lerpColor(floor, ink, 0.45), 0.035, [-hx - 0.1, y - 0.03], [hx + 0.1, y - 0.03]);
      pen.line(lerpColor(floor, ink, 0.3), 0.03, [-hx - 0.1, y + 0.17], [hx + 0.1, y + 0.17]);
      pen.flat(lerpColor(floor, ink, 0.6), -hx - 0.1, y + 0.25, hx * 2 + 0.2, 0.05);

      const wearOfSkirt = (col: number) => {
        const n = col + row * 3 + Math.floor(first * 8);
        const kind = dealt(cloths, n);
        const base = pool[wrap(n * 2 + row, pool.length)];
        const a = distinct(base, [pool[wrap(n + 3, pool.length)], light(look, base, 0.6), white, line], 65);
        const contrast = distinct(base, [white, gold, line, red], 130);
        const second = distinct(contrast, [red, p.blue, p.green, line].slice(wrap(n, 3)).concat([line, white]), 110);
        return { n, kind, base, a, contrast, second };
      };
      for (const pass of [1, 0]) for (const col of cols) {
        if (wrap(col, 2) !== pass) continue;
        const x = shift + col * WIDE;
        const { n, kind, base, a, contrast, second } = wearOfSkirt(col);
        const own = rolls(placeAt(row, col), 12);
        const story = wrap(col + row * 2 + Math.floor(firstStory * 3), 3);
        const way = own[9] < 0.5 ? -1 : 1;
        const cloth = clothOf((own[10] - 0.5) * 0.22 - way * 0.06, 1.2);
        // Legs, one of them on its way
        const stocking = distinct(wall, [pool[wrap(n + 2, pool.length)], red, line], 85);
        const shoe = distinct(stocking, [distinct(wall, [pool[wrap(n + 4, pool.length)], line, red], 80), line], 60);
        const band = distinct(stocking, [white, gold, line], 90);
        const leg = (lx: number, ly: number, turn: number, near1: boolean) => {
          pen.disc(withAlpha(ink, 0.2), x + lx + way * 0.12, y + 0.03, 0.4, 0.05);
          pen.at(x + lx, y + ly, 1, (l) => {
            const color = near1 ? stocking : deep(look, stocking, 0.14);
            const shin: Dot[] = [[-0.19, -1.3], [0.19, -1.3], [0.2, -0.8], [0.11, -0.4], [0.12, -0.1], [-0.12, -0.1], [-0.11, -0.4], [-0.2, -0.8]];
            l.blob(color, shin);
            l.clip((c) => traceSmooth(c, shin), () => {
              if (n % 2) for (let i = 0; i < 7; i++) l.flat(band, -0.3, -1.24 + i * 0.17, 0.6, 0.075);
              else for (let i = 0; i < 7; i++) for (const s of [-1, 1]) l.disc(band, s * 0.08 + (i % 2) * 0.05 - 0.02, -1.2 + i * 0.13, 0.026);
            });
            drawShoe(l, n + row, shoe, distinct(shoe, [white, gold, line], 90), distinct(shoe, [line, wood], 40));
          }, turn, way < 0);
        };
        leg(-way * 0.42, -0.07, way * 0.2, false);
        leg(way * 0.3, 0, 0, true);

        // The cloth with its toothed edge
        const tooth = 0.05 * hemSize;
        const edge = zigzag(cloth, -tooth, tooth);
        const outline = [...edge, cloth(1, 0.5), cloth(1, 1), cloth(-1, 1), cloth(-1, 0.5)];
        const trace = (c: Ctx) => {
          for (const point of outline) c.lineTo(...point);
          c.closePath();
        };
        pen.at(x, y, 1, (c) => {
          c.poly(base, outline);
          c.clip(trace, () => {
            weave(c, cloth, kind, a, contrast);
            // Folds
            for (const u of [-0.72, -0.3, 0.16, 0.6]) c.facet(withAlpha(ink, 0.13), cloth(u, 0), cloth(u + 0.13, 0), cloth(u + 0.05, 1));
            if (n % 3 === 0) {
              // A coat: it opens and has big buttons
              c.poly(deep(look, base, 0.25), [cloth(-0.05, 1), cloth(0.07, 1), cloth(0.08, 0), cloth(-0.07, 0)]);
              for (let i = 0; i < 4; i++) {
                const [bx, by] = cloth(0.01, 0.52 + i * 0.13);
                c.ball(contrast, bx, by, 0.085);
                for (const s of [-1, 1]) c.disc(base, bx + s * 0.028, by, 0.015);
              }
              for (const s of [-1, 1]) {
                c.poly(base, [cloth(s * 0.3, 0.9), cloth(s * 0.74, 0.9), cloth(s * 0.72, 0.72), cloth(s * 0.52, 0.66), cloth(s * 0.32, 0.72)]);
                c.line(contrast, 0.03, cloth(s * 0.33, 0.865), cloth(s * 0.72, 0.865));
              }
            }
            const tall = 0.13 * hemSize;
            const hem = (k: number) => dealt(hems, wrap(n + k + Math.floor(firstHem * 6), stitchDesigns));
            border(c, cloth, hem(0), 0.035, tall, contrast, second);
            border(c, cloth, hem(1), 0.035 + tall * 1.3, tall * 0.8, second === line && night ? contrast : second, contrast);
          });
          c.stroke(line, c.rim, trace);
        });

        // The workers
        const last: (() => void)[] = [];
        const joins = (k: number) => own[k] <= sewers;
        const mouse = (k: number, mx: number, my: number, side: number, slope: number, pose: Partial<BeastPose>, gear: Gear = {}, size = 0.48) => {
          const coat = mice[wrap(n + k, 4)];
          const top = distinct(coat.base, [distinct(base, [pool[wrap(n * 3 + k * 2, pool.length)], red, white], 70), white, line], 70);
          last.push(() => pen.at(x + mx, y + my, size, (b) => drawBeast(b, coat, { hands: [[-0.2, -0.4], [0.34, -0.5]], mood: 'smile', ...pose }, { top, cloth: wrap(n + k * 3, 8), trim: distinct(top, [white, gold, line], 90), ...gear }), slope, side < 0, 0.036));
        };
        const thread = distinct(base, [white, red, line], 110);
        // Two on ropes with a reel as a seat
        for (const k of [0, 1]) if (joins(k)) {
          const u = k ? 0.56 : -0.5;
          const v = k ? 0.42 : 0.35;
          const [mx, my] = cloth(u, v);
          const [tx, ty] = cloth(u * 0.94, 1);
          const color = pool[wrap(n + k + 1, pool.length)];
          const side = k ? -1 : 1;
          last.push(() => {
            pen.line(line, 0.05, [x + tx, y + ty], [x + mx, y + my]);
            pen.line(gold, 0.028, [x + tx, y + ty], [x + mx, y + my]);
            pen.at(x + mx, y + my + 0.17, 1, (s) => spool(s, wood, distinct(base, [color, white], 50), line, 0.24));
            // The thread that is being sewn
            const [zx, zy] = cloth(u + side * 0.34, v - 0.12);
            pen.curve(thread, 0.03, [[x + mx + side * 0.34, y + my - 0.02], [x + mx + side * 0.5, y + my - 0.26], [x + mx + side * 0.62, y + my - 0.04], [x + zx, y + zy]]);
          });
          mouse(k, mx, my + 0.06, side, 0, {
            hip: [0, -0.26], neck: [0.02, -0.62], feet: [[0.22, 0.02], [0.32, -0.02]], legs: [-1, -1], hands: [[-0.02, -0.96], [0.44, -0.4]], arms: [1, 1], turn: 0.4,
            mood: k ? 'smile' : 'puff', held: [null, (b) => b.at(0, 0, 1.1, (q) => needle(q, metal, line), 0.75)],
          }, k ? { hat: 'scarf', hatColor: red } : { glasses: line });
        }
        if (story === 0) {
          // The rider on the shears
          const [sx, sy] = cloth(-0.06, 0.02);
          last.push(() => pen.at(x + sx, y + sy, 0.86, (s) => shears(s, metal, distinct(base, [red, gold], 60), line), -0.05));
          mouse(2, sx - 0.05, sy + 0.05, 1, 0, { hip: [0, -0.24], neck: [0.05, -0.6], feet: [[0.24, 0.04], [-0.14, 0.06]], legs: [-1, -1], hands: [[0.38, -0.36], [-0.3, -0.88]], turn: 0.4, mood: 'open' }, { hat: 'straw', hatColor: gold }, 0.54);
        } else if (story === 1) {
          // The slide
          const tape: Dot[] = [cloth(0.1, 0.98), cloth(0.06, 0.6), cloth(-0.1, 0.2), [-0.42, -0.42], [-0.86, -0.1], [-1.12, -0.06]];
          const color = distinct(base, [gold, white], 60);
          last.push(() => pen.at(x, y, 1, (t) => {
            t.curve(line, 0.2, tape);
            t.curve(color, 0.165, tape);
            t.ctx.save();
            t.ctx.setLineDash([0.022, 0.07]);
            t.curve(line, 0.08, tape);
            t.ctx.restore();
          }));
          mouse(2, -0.02, -1.16, -1, 0.35, { hip: [0, -0.16], neck: [-0.08, -0.5], feet: [[0.34, -0.06], [0.38, 0.02]], legs: [-1, -1], hands: [[-0.36, -0.82], [0.24, -0.86]], turn: 0.2, mood: 'laugh' });
          if (joins(3)) mouse(3, -0.62, -0.2, -1, -0.32, { hip: [0, -0.16], neck: [-0.08, -0.5], feet: [[0.34, -0.06], [0.38, 0.02]], legs: [-1, -1], hands: [[-0.36, -0.82], [0.24, -0.86]], turn: 0.2, mood: 'open' }, { hat: 'cap', hatColor: red });
        } else {
          // A seam in the stocking
          const lx = way * 0.3;
          last.push(() => {
            const seam = Array.from({ length: 8 }, (_, i): Dot => [x + lx - 0.13 + (i % 2) * 0.17, y - 0.88 + i * 0.05]);
            pen.line(line, 0.055, ...seam);
            pen.line(distinct(stocking, [gold, white, red], 100), 0.034, ...seam);
            pen.curve(line, 0.02, [[x + lx, y - 0.54], [x + lx + 0.2, y - 0.36], [x + lx + 0.36, y - 0.54]]);
          });
          mouse(4, lx + 0.58, -0.02, -1, 0, { hands: [[-0.2, -0.4], [0.46, -0.66]], turn: 0.5, mood: 'open', held: [null, (b) => b.at(0, 0, 1.1, (q) => needle(q, metal, line), -0.35)] }, { glasses: line });
        }
        // On the floor: one brings thread, one plays
        if (story && joins(5)) {
          last.push(() => pen.at(x + WIDE * 0.5 - 0.1, y + 0.04, 1, (s) => spool(s, wood, pool[wrap(n + 5, pool.length)], line, 0.42)));
          mouse(5, WIDE * 0.5 - 0.46, 0.02, 1, 0.12, { hip: [-0.04, -0.24], neck: [0.1, -0.58], hands: [[0.44, -0.6], [0.46, -0.42]], feet: [[-0.26, 0], [0.12, 0]], turn: 0.5, mood: 'puff' }, { hat: 'cap', hatColor: pool[wrap(n + 1, pool.length)] });
        }
        if (!story && joins(6)) {
          mouse(6, WIDE * 0.5, 0.02, 1, 0, {
            hands: [[0.3, -0.7], [0.42, -0.72]], turn: 0.45, mood: 'puff',
            held: [null, (b) => {
              b.line(line, 0.1, [-0.14, 0], [0.24, -0.06]);
              b.line(gold, 0.06, [-0.14, 0], [0.24, -0.06]);
              b.poly(gold, [[0.2, -0.1], [0.5, -0.3], [0.54, 0.12], [0.22, 0]]);
              b.at(0.78, -0.4, 0.2, (m) => {
                m.ball(red, 0, 0, 0.4, 0.3);
                m.line(red, 0.2, [0.3, 0], [0.34, -1]);
                m.line(red, 0.22, [0.34, -0.95], [0.75, -0.65]);
              });
            }],
          }, { hat: 'bobble', hatColor: red }, 0.54);
        }
        for (const draw of last) draw();
      }
    }
    ctx.restore();
  },
};
