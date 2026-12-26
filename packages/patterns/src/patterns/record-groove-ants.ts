import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'recordSize', label: 'Record Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spin', label: 'Spin', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'dancers', label: 'Dancers', min: 0.35, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;

type Ctx = CanvasRenderingContext2D;

type Dot = readonly [number, number];

type Paint = string | CanvasGradient;

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** The item at any place of an endless row, also before its start */
const ring = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];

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
    skins: warm ? ['#f2c6a4', '#8f5c40', '#d9a07a', '#6f4532', '#c98c61', '#f0b994', '#a86f4c'] : tones([0.98, 0.7, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#a85f30', '#d9a24e', '#26211f'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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

/** Ink or paper, whichever shows on a colour */
const inkOn = (look: Look, color: string) => distinct(color, [look.ink, look.pale], 95);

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
    readonly rim = 0.012,
  ) {}
  /** The same drawing plane moved, turned and scaled. Small things get a slightly thinner rim. */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim / size ** 0.75) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim * 2, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.74) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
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
    if (rim > 0) paint(deep(look, color, 0.74), Math.max(rim, 0.6 / pixel));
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

/** A cord with a rim and a line of light along it */
function cord(pen: Pen, color: string, width: number, points: readonly Dot[], edge = deep(pen.look, color, 0.74), shine = light(pen.look, color, 0.45)) {
  pen.curve(edge, width + pen.rim * 2, points);
  pen.curve(color, width, points);
  if (width * pen.pixel > 4) pen.at(-width * 0.16, -width * 0.18, 1, (p) => p.curve(shine, width * 0.2, points));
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

const starPath = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) c.lineTo(...polar(i % 2 ? r * inner : r, turn + (i * Math.PI) / points, x, y));
  c.closePath();
};

// ── Ants, one unit tall on their hind legs, feet at y = 0, turned to the right ─────────

type Dress = 'none' | 'bow' | 'topper' | 'scarf' | 'skirt' | 'band' | 'cap' | 'feather';
interface Coat {
  body: string;
  mark: string;
  trim: string;
  dress: Dress;
}
interface Step {
  feet: readonly [Dot, Dot];
  /** The upper two hands, then the lower two */
  hands: readonly [Dot, Dot, Dot, Dot];
  lean?: number;
  mood?: 'smile' | 'laugh' | 'open' | 'shut' | 'dizzy' | 'firm';
  skates?: boolean;
}

const STEPS = {
  glide: { feet: [[-0.26, -0.05], [0.14, 0]], hands: [[0.36, -0.62], [0.34, -0.56], [0.3, -0.42], [0.26, -0.36]], lean: 0.12, mood: 'smile', skates: true },
  stride: { feet: [[-0.2, -0.03], [0.2, 0]], hands: [[-0.24, -0.66], [0.3, -0.72], [0.24, -0.42], [-0.12, -0.4]], lean: 0.14, mood: 'firm' },
  waltz: { feet: [[-0.1, 0], [0.12, -0.02]], hands: [[0.3, -0.78], [0.3, -0.7], [0.26, -0.5], [0.24, -0.44]], lean: 0.04, mood: 'shut' },
  ring: { feet: [[-0.12, 0], [0.16, -0.08]], hands: [[-0.4, -0.66], [0.4, -0.66], [-0.24, -0.38], [0.24, -0.38]], mood: 'laugh' },
  cheer: { feet: [[-0.16, -0.1], [0.08, 0]], hands: [[-0.3, -0.98], [0.34, -0.96], [-0.26, -0.5], [0.28, -0.52]], mood: 'laugh' },
  sweep: { feet: [[-0.12, 0], [0.14, 0]], hands: [[0.2, -0.62], [0.24, -0.5], [0.18, -0.42], [0.2, -0.36]], lean: 0.18, mood: 'firm' },
} satisfies Record<string, Step>;

function drawAnt(pen: Pen, { body, mark, trim, dress }: Coat, { feet, hands, lean = 0, mood = 'smile', skates = false }: Step, held?: (pen: Pen) => void) {
  const { look } = pen;
  const far = deep(look, body, 0.3);
  const ink = inkOn(look, body);
  const leg = (to: Dot, color: string, back: boolean) => {
    const knee = elbow([back ? -0.05 : 0.01, -0.44], to, 0.24, 0.25, -1);
    pen.limb(color, [[back ? -0.05 : 0.01, -0.44], knee, [to[0], to[1] - 0.03]], [0.034, 0.028, 0.024]);
    pen.limb(trim, [[to[0] - 0.03, to[1] - 0.022], [to[0] + 0.07, to[1] - 0.018]], [0.032, 0.026]);
    if (skates) pen.line(light(look, look.ink, 0.75), 0.022, [to[0] - 0.08, to[1] + 0.03], [to[0] + 0.12, to[1] + 0.03]);
  };
  const arm = (to: Dot, from: Dot, color: string, bend: number) => pen.limb(color, [from, elbow(from, to, 0.17, 0.18, bend), to], [0.026, 0.023, 0.026]);
  const upper: Dot = [0.03 + lean * 0.4, -0.56];
  const lower: Dot = [0.02 + lean * 0.2, -0.47];
  leg(feet[0], far, true);
  arm(hands[1], upper, far, hands[1][1] < -0.8 ? -1 : 1);
  arm(hands[3], lower, far, 1);
  // The three parts, from the back to the front
  const tail: readonly Dot[] = [[-0.06, -0.44], [-0.2, -0.56], [-0.4, -0.48], [-0.47, -0.27], [-0.36, -0.13], [-0.18, -0.2]];
  pen.blob(body, tail);
  pen.clip((c) => traceSmooth(c, tail), () => {
    for (const [a, b] of [[-0.2, -0.13], [-0.32, -0.25]]) pen.form(mark, (c) => {
      c.moveTo(a, -0.68);
      c.quadraticCurveTo(a - 0.09, -0.36, a + 0.03, -0.06);
      c.lineTo(b + 0.03, -0.06);
      c.quadraticCurveTo(b - 0.09, -0.36, b, -0.68);
      c.closePath();
    }, 0);
    pen.disc(withAlpha(look.pale, 0.4), -0.36, -0.42, 0.05, 0.03, -0.7);
  });
  pen.ball(body, 0.01 + lean * 0.3, -0.52, 0.105, 0.14, lean);
  if (dress === 'skirt') pen.form(trim, (c) => {
    c.moveTo(-0.09, -0.5);
    c.quadraticCurveTo(-0.22, -0.4, -0.25, -0.27);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(-0.25 + (i + 0.5) * 0.12, -0.2, -0.25 + (i + 1) * 0.12, -0.27);
    c.quadraticCurveTo(0.2, -0.4, 0.1, -0.5);
    c.closePath();
  });
  leg(feet[1], body, false);
  const [hx, hy] = [0.08 + lean * 0.8, -0.8];
  // Feelers
  for (const s of [0, 1]) {
    const tip: Dot = [hx + 0.02 + s * 0.24, hy - 0.36 + s * 0.06];
    pen.curve(s ? body : far, 0.03, [[hx + s * 0.08, hy - 0.13], [hx + s * 0.1 - 0.03, hy - 0.28], tip]);
    pen.disc(s ? body : far, tip[0], tip[1], 0.036);
  }
  if (dress === 'scarf') {
    pen.limb(trim, [[hx - 0.1, hy + 0.17], [hx - 0.32, hy + 0.12], [hx - 0.5, hy + 0.18]], [0.03, 0.045, 0.04]);
  }
  pen.blob(body, [[hx - 0.2, hy - 0.02], [hx - 0.12, hy - 0.16], [hx + 0.06, hy - 0.18], [hx + 0.2, hy - 0.06], [hx + 0.18, hy + 0.09], [hx + 0.02, hy + 0.16], [hx - 0.14, hy + 0.12]]);
  const [ex, ey] = [hx + 0.07, hy - 0.02];
  for (const s of [-1, 1]) {
    const x = ex + s * 0.062;
    if (mood === 'laugh') pen.arc(ink, 0.024, x, ey + 0.012, 0.027, Math.PI, TAU);
    else if (mood === 'shut') pen.arc(ink, 0.024, x, ey - 0.01, 0.027, 0.1, Math.PI - 0.1);
    else if (mood === 'dizzy') pen.curve(ink, 0.014, Array.from({ length: 7 }, (_, i): Dot => polar(0.036 - i * 0.005, i * 1.1, x, ey)));
    else pen.disc(ink, x, ey, 0.021, 0.03);
  }
  if (mood === 'firm') pen.line(ink, 0.018, [ex - 0.03, ey + 0.085], [ex + 0.04, ey + 0.08]);
  else if (mood === 'open' || mood === 'dizzy') pen.disc(ink, ex + 0.01, ey + 0.085, 0.024, 0.028);
  else pen.arc(ink, 0.02, ex, ey + 0.045, 0.05, 0.2 * Math.PI, 0.8 * Math.PI);
  if (dress === 'scarf') pen.limb(trim, [[hx - 0.12, hy + 0.16], [hx + 0.1, hy + 0.16]], [0.04, 0.04]);
  else if (dress === 'bow') for (const s of [-1, 1]) pen.poly(trim, [[hx + 0.02, hy + 0.18], [hx + 0.02 + s * 0.09, hy + 0.12], [hx + 0.02 + s * 0.09, hy + 0.24]]);
  else if (dress === 'topper') {
    pen.box(look.night ? look.pale : look.ink, hx - 0.1, hy - 0.4, 0.18, 0.22, 0.015);
    pen.box(look.night ? look.pale : look.ink, hx - 0.17, hy - 0.2, 0.32, 0.04, 0.02);
    pen.flat(trim, hx - 0.095, hy - 0.26, 0.17, 0.05);
  } else if (dress === 'band') pen.curve(trim, 0.05, [[hx - 0.17, hy - 0.08], [hx + 0.02, hy - 0.15], [hx + 0.18, hy - 0.08]]);
  else if (dress === 'cap') pen.form(trim, (c) => {
    c.moveTo(hx - 0.17, hy - 0.1);
    c.bezierCurveTo(hx - 0.14, hy - 0.28, hx + 0.12, hy - 0.28, hx + 0.16, hy - 0.11);
    c.lineTo(hx + 0.3, hy - 0.08);
    c.quadraticCurveTo(hx + 0.1, hy - 0.05, hx - 0.17, hy - 0.1);
  });
  else if (dress === 'feather') {
    pen.curve(trim, 0.05, [[hx - 0.17, hy - 0.08], [hx + 0.02, hy - 0.15], [hx + 0.18, hy - 0.08]]);
    pen.blob(mark, [[hx - 0.08, hy - 0.13], [hx - 0.2, hy - 0.32], [hx - 0.12, hy - 0.46], [hx - 0.02, hy - 0.28]]);
  }
  held?.(pen);
  arm(hands[2], lower, body, 1);
  arm(hands[0], upper, body, 1);
}

// ── A record: an ellipse one unit wide from its middle, seen at an angle ─────────

const FLAT = 0.57;
const onDisc = (r: number, angle: number): Dot => [Math.cos(angle) * r, Math.sin(angle) * r * FLAT];
const oval = (r: number) => (c: Ctx) => c.ellipse(0, 0, r, r * FLAT, 0, 0, TAU);

/** Pictures for the middle, drawn flat inside radius one */
const LABELS: readonly ((pen: Pen, a: string, b: string, c: string) => void)[] = [
  (pen, a, b, c) => { // a sun
    pen.form(b, (x) => starPath(x, 0, 0, 0.94, 14, 0.7), 0);
    pen.disc(c, 0, 0, 0.5);
    pen.arc(a, 0.06, 0, 0, 0.62, 0, TAU);
  },
  (pen, a, b, c) => { // hills and a round moon
    pen.disc(c, 0.36, -0.34, 0.24);
    pen.clip((x) => x.arc(0, 0, 0.94, 0, TAU), () => {
      pen.facet(b, [-1.1, 0.7], [-0.44, -0.44], [0.2, 0.7]);
      pen.facet(deep(pen.look, b, 0.25), [-0.3, 0.8], [0.36, -0.06], [1.1, 0.8]);
      pen.flat(c, -1, 0.56, 2, 0.5);
    });
    pen.arc(a, 0.05, 0, 0, 0.94, 0, TAU);
  },
  (pen, _a, b, c) => { // a flower
    for (let i = 0; i < 9; i++) pen.disc(i % 2 ? b : c, ...polar(0.58, (i / 9) * TAU), 0.33, 0.2, (i / 9) * TAU);
    pen.disc(c, 0, 0, 0.3);
  },
  (pen, a, b, c) => { // two fish
    for (const s of [-1, 1]) {
      pen.blob(s < 0 ? b : c, [[-0.7 * s, 0.42 * s], [-0.2 * s, 0.14 * s], [0.4 * s, 0.32 * s], [0.62 * s, 0.42 * s], [0.4 * s, 0.56 * s], [-0.2 * s, 0.7 * s]], 0);
      pen.facet(s < 0 ? b : c, [0.55 * s, 0.42 * s], [0.84 * s, 0.24 * s], [0.84 * s, 0.6 * s]);
      pen.disc(a, -0.42 * s, 0.36 * s, 0.06);
    }
  },
  (pen, _a, b, c) => { // waves
    pen.clip((x) => x.arc(0, 0, 0.94, 0, TAU), () => {
      for (let j = -3; j < 4; j++) pen.curve(j % 2 ? b : c, 0.15, Array.from({ length: 11 }, (_, i): Dot => [-1.1 + i * 0.22, j * 0.3 + (i % 2 ? 0.09 : -0.09)]));
    });
  },
  (pen, _a, b, c) => { // a fan of feathers
    for (let i = 0; i < 12; i++) pen.form(i % 2 ? b : c, (x) => {
      x.moveTo(0, 0);
      x.arc(0, 0, 0.92, (i / 12) * TAU, ((i + 1) / 12) * TAU);
      x.closePath();
    }, 0);
    pen.disc(b, 0, 0, 0.32);
  },
];

interface Disc {
  color: string;
  label: readonly [string, string, string];
  picture: number;
  shine: number;
}

function drawRecord(pen: Pen, { color, label, picture, shine }: Disc, spin: number, plain = false) {
  const { look } = pen;
  const edge = deep(look, color, 0.55);
  pen.at(0, 0.045, 1, (p) => p.form(edge, oval(1.0)));
  pen.form(color, oval(1));
  const groove = lerpColor(color, look.pale, 0.2);
  const dark = lerpColor(color, look.ink, 0.42);
  // Bands of music with a gap between them
  for (const [r1, r0] of [[0.94, 0.79], [0.75, 0.62], [0.58, 0.44]]) {
    pen.form(lerpColor(color, look.ink, 0.17), (c) => {
      c.ellipse(0, 0, r1, r1 * FLAT, 0, 0, TAU);
      c.ellipse(0, 0, r0, r0 * FLAT, 0, TAU, 0, true);
    }, 0);
    const lines = pen.pixel > 130 ? 4 : pen.pixel > 80 ? 3 : 1;
    for (let i = 0; i <= lines; i++) pen.stroke(i % 2 ? groove : dark, 0.0085, oval(mix(r1, r0, i / lines)));
  }
  // Light lies on it in sectors
  pen.clip((c) => {
    c.ellipse(0, 0, 0.985, 0.985 * FLAT, 0, 0, TAU);
    c.ellipse(0, 0, 0.36, 0.36 * FLAT, 0, TAU, 0, true);
  }, () => {
    for (const turn of [0, Math.PI]) for (const [from, to, by] of [[0, 0.5, 0.13], [0.14, 0.36, 0.17], [1.35, 1.6, 0.1]]) {
      pen.form(withAlpha(look.pale, by), (c) => {
        c.moveTo(0, 0);
        c.lineTo(...onDisc(1.6, shine + turn + from));
        c.lineTo(...onDisc(1.6, shine + turn + (from + to) / 2));
        c.lineTo(...onDisc(1.6, shine + turn + to));
        c.closePath();
      }, 0);
    }
  });
  pen.stroke(lerpColor(color, look.pale, 0.42), 0.012, (c) => c.ellipse(0, 0, 0.985, 0.985 * FLAT, 0, Math.PI * 1.02, Math.PI * 1.98));
  if (!plain) for (const [r, a, long] of [[0.77, 0.7, 0.5], [0.6, 2.4, 0.6], [0.97, 3.7, 0.4], [0.42, 5.2, 0.7]]) {
    pen.stroke(withAlpha(look.pale, 0.55), 0.011, (c) => c.ellipse(0, 0, r, r * FLAT, 0, shine + a, shine + a + long * (0.15 + spin)));
  }
  const [a, b, c] = label;
  pen.form(a, oval(0.37));
  const { ctx } = pen;
  ctx.save();
  ctx.scale(1, FLAT);
  pen.at(0, 0, 0.35, (p) => LABELS[picture % LABELS.length](p, a, b, c), shine * 0.5, false, 0.01);
  ctx.restore();
  if (plain) pen.ball(look.pale, 0, 0, 0.022, 0.014);
}

// ── What goes on there ─────────

interface Floor {
  pen: Pen;
  look: Look;
  colors: string[];
  gold: string;
  spin: number;
  /** One of the colours for ants, the same for a whole group */
  coat: (k: number, dress: Dress) => Coat;
  /** Something that stands at a radius and an angle; it is sorted from back to front */
  put: (r: number, angle: number, draw: (pen: Pen) => void, lift?: number) => void;
  ant: (r: number, angle: number, coat: Coat, step: Step, more?: { way?: number; size?: number; lift?: number; held?: (pen: Pen) => void }) => void;
  /** True for the share of the dancers that are there today */
  here: (k: number) => boolean;
}
const SIZE = 0.27;

/** A line that skates along a groove. `way` is 1 with the turn of the record, -1 against it. */
function line(floor: Floor, k: number, r: number, from: number, count: number, way: number, dress: Dress, step: Step = STEPS.glide) {
  const coat = floor.coat(k, dress);
  for (let i = 0; i < count; i++) if (i < 2 || floor.here(k * 7 + i)) floor.ant(r, from - way * i * (0.25 / r), i ? coat : { ...coat, dress: dress === 'none' ? 'band' : dress }, i % 2 ? step : { ...step, feet: [[-0.16, 0], [0.22, -0.05]] }, { way });
}
function couple(floor: Floor, k: number, r: number, angle: number) {
  if (!floor.here(k)) return;
  const [x, y] = onDisc(r, angle);
  for (const s of [-1, 1]) {
    const place: Dot = [x + s * 0.082, y];
    floor.ant(Math.hypot(place[0], place[1] / FLAT), Math.atan2(place[1] / FLAT, place[0]), floor.coat(k + (s > 0 ? 1 : 0), s > 0 ? 'skirt' : 'topper'), STEPS.waltz, { way: 0, size: s > 0 ? -SIZE : SIZE });
  }
}
/** Hand in hand around the middle */
function circle(floor: Floor, k: number, r: number, count: number, turn: number) {
  for (let i = 0; i < count; i++) if (i % 2 === 0 || floor.here(k * 5 + i)) {
    const angle = turn + (i / count) * TAU;
    floor.ant(r, angle, floor.coat(k + (i % 2), i % 2 ? 'skirt' : 'bow'), { ...STEPS.ring, feet: i % 2 ? [[-0.16, -0.08], [0.12, 0]] : [[-0.12, 0], [0.16, -0.08]] }, { size: SIZE * 0.92 });
  }
}

/** Four players on the picture in the middle */
function band(floor: Floor, k: number) {
  const { look, colors, gold } = floor;
  const wood = lerpColor(near(look, 26, 0.4), look.ink, 0.1);
  // Double bass
  floor.ant(0.2, 3.5, floor.coat(k, 'topper'), { ...STEPS.waltz, hands: [[0.2, -0.86], [0.26, -0.44], [0.16, -0.42], [0.2, -0.36]], mood: 'shut' }, {
    way: 1,
    held: (p) => p.at(0.24, 0.02, 1, (q) => {
      q.limb(wood, [[0, -0.5], [0.01, -1.04]], [0.022, 0.018]);
      q.ball(wood, 0.01, -1.06, 0.035);
      q.blob(near(look, 24, 0.52), [[0, -0.62], [0.13, -0.56], [0.1, -0.38], [0.18, -0.18], [0, -0.05], [-0.18, -0.18], [-0.1, -0.38], [-0.13, -0.56]]);
      for (const x of [-0.02, 0.02]) q.line(look.pale, 0.01, [x, -0.98], [x, -0.18]);
      for (const s of [-1, 1]) q.arc(look.ink, 0.014, s * 0.09, -0.32, 0.04, s < 0 ? -1.2 : 1.9, s < 0 ? 1.2 : 4.3);
    }),
  });
  // Trumpet
  floor.ant(0.24, 5.9, floor.coat(k + 1, 'cap'), { ...STEPS.cheer, feet: [[-0.1, 0], [0.12, 0]], hands: [[0.3, -0.82], [0.28, -0.72], [0.2, -0.46], [-0.1, -0.36]], lean: -0.05, mood: 'open' }, {
    way: -1,
    held: (p) => p.at(0.2, -0.75, 1, (q) => {
      q.limb(gold, [[0, 0], [0.3, -0.03]], [0.018, 0.022]);
      q.poly(gold, [[0.28, -0.06], [0.44, -0.16], [0.46, 0.09], [0.28, 0.0]]);
      q.stroke(gold, 0.022, (c) => c.ellipse(0.15, 0.045, 0.08, 0.05, 0, 0, TAU));
    }),
  });
  // Drum, in front
  floor.ant(0.1, 1.5, floor.coat(k + 2, 'band'), { ...STEPS.cheer, feet: [[-0.1, 0], [0.12, 0]], hands: [[-0.16, -0.62], [0.36, -0.6], [-0.2, -0.38], [0.3, -0.36]], lean: 0, mood: 'laugh' }, { way: 1 });
  floor.put(0.2, 1.57, (p) => {
    const color = ring(colors, k);
    p.at(0.02, 0.012, SIZE, (q) => {
      q.form(color, (c) => {
        c.moveTo(-0.24, -0.3);
        c.lineTo(-0.2, 0);
        c.quadraticCurveTo(0, 0.09, 0.2, 0);
        c.lineTo(0.24, -0.3);
        c.closePath();
      });
      for (let i = 0; i < 4; i++) q.line(light(look, color, 0.6), 0.02, [-0.2 + i * 0.12, i % 2 ? -0.22 : 0.02], [-0.2 + (i + 1) * 0.12, i % 2 ? 0.02 : -0.22]);
      q.ball(look.pale, 0, -0.3, 0.25, 0.08);
      for (const s of [-1, 1]) {
        q.line(wood, 0.024, [s * 0.32, -0.62], [s * 0.1, -0.34]);
        q.disc(wood, s * 0.1, -0.34, 0.03);
      }
    });
  });
}

/** The arm of the player as a bridge, with walkers on it. From the pivot to the needle. */
function toneArm(floor: Floor, k: number, tip: Dot) {
  const { look, gold, colors, spin } = floor;
  const metal = lerpColor(look.ink, look.pale, 0.72);
  const base: Dot = [1.04, -0.62];
  const path: Dot[] = [base, [0.88, -0.44], [0.74, -0.3], [tip[0] + 0.1, tip[1] - 0.17]];
  floor.put(0.98, 1.2, (raw) => raw.at(0, 0, 1, (p) => {
    p.curve(withAlpha(look.ink, 0.35), 0.05, path.map(([x, y]): Dot => [x - 0.03, y + 0.2]));
    p.ball(lerpColor(look.ink, look.pale, 0.35), base[0], base[1] + 0.06, 0.15, 0.09);
    p.ball(ring(colors, k), base[0], base[1] + 0.02, 0.11, 0.065);
    cord(p, metal, 0.044, path);
    p.at(tip[0] + 0.09, tip[1] - 0.16, 1, (q) => {
      q.poly(ring(colors, k + 1), [[0.05, -0.05], [-0.13, 0.02], [-0.15, 0.09], [0.0, 0.07], [0.08, 0.02]]);
      q.line(look.pale, 0.016, [-0.09, 0.09], [-0.09, 0.16]);
      q.disc(gold, -0.02, 0.01, 0.018);
    });
    p.ball(gold, base[0], base[1], 0.05, 0.04);
    // Walkers on the bridge, one hangs on the needle
    const walkers: readonly [number, number][] = [[0.94, -0.52], [0.8, -0.36], [0.62, mix(-0.3, tip[1] - 0.17, 0.5)]];
    walkers.forEach(([x, y], i) => {
      if (floor.here(k + 31 + i)) p.at(x, y - 0.015, SIZE * 0.72, (q) => drawAnt(q, floor.coat(k + 3, i === 1 ? 'scarf' : 'none'), { ...STEPS.stride, hands: i ? [[-0.3, -0.72], [0.34, -0.7], [0.24, -0.4], [-0.16, -0.38]] : STEPS.stride.hands, mood: i === 2 ? 'open' : 'smile' }), 0, true);
    });
    p.at(tip[0] - 0.01, tip[1] - 0.03, SIZE * 0.8, (q) => q.at(0, 0, 1, (r) => drawAnt(r, floor.coat(k + 1, 'scarf'), { feet: [[-0.34, -0.12], [-0.3, 0.06]], hands: [[0.24, -0.88], [0.2, -0.92], [0.22, -0.66], [0.2, -0.6]], lean: 0.1, mood: 'open' }), 0.95 + spin * 0.4));
  }));
}

/** A scratch, and a flea that jumps across it */
function scratch(floor: Floor, k: number, angle: number) {
  const { look, colors, spin } = floor;
  floor.put(-1, angle, (p) => {
    const zigzag = Array.from({ length: 9 }, (_, i): Dot => {
      const [x, y] = onDisc(0.44 + i * 0.064, angle + (i % 2 ? 0.045 : -0.045));
      return [x, y];
    });
    p.line(deep(look, floor.gold, 0.8), 0.034, ...zigzag);
    p.line(look.pale, 0.017, ...zigzag);
  });
  const [a, b] = [onDisc(0.72, angle - 0.4), onDisc(0.72, angle + 0.42)];
  const high = 0.26 + 0.12 * spin;
  floor.put(0.74, angle + 0.42, (p) => {
    for (let i = 0; i < 9; i++) {
      const at = (t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t) - Math.sin(t * Math.PI) * high];
      if (i !== 5 && i !== 4) p.line(withAlpha(look.pale, 0.85), 0.012, at(i / 9), at((i + 0.5) / 9));
    }
    const [x, y] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - high];
    p.at(x, y, 0.13, (q) => {
      const color = ring(colors, k);
      for (const s of [-1, 1]) q.curve(deep(look, color, 0.5), 0.1, [[s * 0.2, 0.2], [s * 0.7, 0.1], [s * 0.6, 0.6], [s * 0.85, 0.7]]);
      q.ball(color, 0, 0, 0.5, 0.4);
      const ink = inkOn(look, color);
      for (const s of [-1, 1]) q.disc(ink, 0.08 + s * 0.15, -0.06, 0.06, 0.09);
      q.arc(ink, 0.06, 0.08, 0.06, 0.12, 0.3, Math.PI - 0.3);
      for (const s of [-1, 1]) q.curve(deep(look, color, 0.5), 0.07, [[0.1 + s * 0.1, -0.36], [0.16 + s * 0.24, -0.72]]);
    });
  });
}

function sweeper(floor: Floor, k: number, r: number, angle: number) {
  const { look } = floor;
  const wood = near(look, 30, 0.5);
  floor.ant(r, angle, floor.coat(k, 'cap'), STEPS.sweep, {
    way: 1,
    held: (p) => {
      p.limb(wood, [[0.1, -0.78], [0.42, -0.14]], [0.018, 0.018]);
      p.poly(near(look, 46, 0.7), [[0.36, -0.2], [0.48, -0.16], [0.62, 0.02], [0.36, 0.04]]);
      for (const x of [0.42, 0.48, 0.54]) p.line(look.ink, 0.01, [x - 0.02, -0.12], [x, 0.02]);
    },
  });
  for (const [i, d] of [0.3, 0.44, 0.6].entries()) floor.put(r, angle - d * -1, (p) => {
    const dust = lerpColor(look.pale, look.ink, 0.22);
    p.form(dust, (c) => {
      for (const [x, y, s] of [[-0.03, -0.02, 0.03], [0.01, -0.035, 0.035], [0.045, -0.015, 0.026]]) {
        c.moveTo(x + s * (1 - i * 0.2), y);
        c.arc(x, y, s * (1 - i * 0.2), 0, TAU);
      }
    }, 0.006);
  });
}

const EVENINGS: readonly ((floor: Floor) => void)[] = [
  (floor) => { // the long line and the band
    band(floor, 0);
    line(floor, 1, 0.86, 2.75, 5, 1, 'none');
    couple(floor, 4, 0.62, 5.0);
    line(floor, 3, 0.6, 0.9, 3, -1, 'band', STEPS.stride);
  },
  (floor) => { // the arm is a bridge
    circle(floor, 2, 0.46, 7, 0.4);
    toneArm(floor, 1, [0.5, 0.06]);
    line(floor, 0, 0.88, 3.2, 4, 1, 'scarf');
    sweeper(floor, 4, 0.8, 1.45);
  },
  (floor) => { // a scratch in the middle of the waltz
    band(floor, 2);
    scratch(floor, 0, 0.75);
    couple(floor, 1, 0.7, 2.3);
    couple(floor, 3, 0.74, 3.55);
    couple(floor, 5, 0.72, 4.75);
  },
  (floor) => { // one group always runs against the turn
    line(floor, 0, 0.88, 1.2, 5, 1, 'cap');
    line(floor, 3, 0.66, 2.0, 4, -1, 'band', { ...STEPS.stride, mood: 'firm' });
    band(floor, 4);
    couple(floor, 2, 0.8, 5.3);
  },
  (floor) => { // two rings, one inside the other
    circle(floor, 0, 0.42, 6, 0.2);
    circle(floor, 3, 0.82, 10, 0.5);
  },
  (floor) => { // cleaning up, the arm is back at work
    toneArm(floor, 3, [0.42, 0.12]);
    band(floor, 1);
    sweeper(floor, 0, 0.72, 2.2);
    line(floor, 5, 0.86, 3.9, 3, 1, 'feather');
    couple(floor, 2, 0.8, 1.25);
  },
];

// scheme-mode: semantic — bg tints the floor below, foregrounds colour the records and the dancers
export const recordGrooveAnts: PatternGenerator = {
  name: 'record-groove-ants',
  displayName: 'Record Groove Ants',
  description:
    'Ants run a dance hall on turning records: they skate along the groove in lines, waltz in pairs, hang on to the needle and cross the arm like a bridge, a band plays on the label, a flea jumps the scratch and a sweeper follows the dust.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const recordSize = getParam(options, paramDefs, 'recordSize');
    const spin = getParam(options, paramDefs, 'spin');
    const dancers = getParam(options, paramDefs, 'dancers');

    const look = lookOf(bg, fgColors);
    const { night, single, pale, ink } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 92);
    const [slideX, slideY, firstEvening, firstTone, step] = rolls(forkRand(rand), 5);
    const discAt = forkPlaces(rand);
    const antAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0085);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [2.3, 0.98];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    const R = 1.2 * recordSize;

    // Yellow and orange turn to mud when they are dark, so records take the other colours first
    const hueOf = (color: string) => rgbToHsl(...hexToRgb(color)).h;
    const cool = look.brights.filter((color) => hueOf(color) < 11 || hueOf(color) > 80);
    const tones = single ? [lerpColor(ink, pale, night ? 0.24 : 0.12), lerpColor(ink, pale, night ? 0.36 : 0.3), lerpColor(ink, pale, night ? 0.16 : 0.2)] : [...(cool.length > 1 ? cool : look.brights).map((color) => toned(look, color, night ? 0.27 : 0.26)), lerpColor(ink, pale, night ? 0.2 : 0.05)];
    const bright = single ? [lerpColor(ink, pale, 0.94), lerpColor(ink, pale, 0.62), lerpColor(ink, pale, 0.8)] : look.brights.map((color) => toned(look, color, night ? 0.74 : 0.73));
    const gold = single ? lerpColor(ink, pale, 0.74) : near(look, 44, 0.7);
    const ground = single ? (night ? lerpColor(bg, pale, 0.08) : lerpColor(bg, ink, 0.2)) : lerpColor(bg, near(look, 30, 0.6), night ? 0.12 : 0.24);
    pen.flat(ground, -halfX, -halfY, halfX * 2, halfY * 2);
    // Dust on the floor below
    const dots = lerpColor(ground, night ? pale : ink, 0.14);
    for (let j = Math.floor((-halfY - offY) / 0.16); j * 0.16 + offY < halfY + 0.1; j++) for (let i = Math.floor((-halfX - offX) / 0.24); i * 0.24 + offX < halfX + 0.2; i++) pen.disc(dots, i * 0.24 + offX + wrapIndex(j, 2) * 0.12, j * 0.16 + offY, 0.024, 0.014);

    const stride = pick([1, 5], step);
    const rows: number[] = [];
    for (let row = Math.floor((-halfY - offY - 1.1) / down); row <= Math.ceil((halfY - offY + 1.5) / down); row++) rows.push(row);
    const place = (row: number, col: number) => {
      const [dx, dy, lift, shine] = rolls(discAt(row, col), 4);
      return { x: offX + (col + wrapIndex(row, 2) * 0.5) * across + (dx - 0.5) * 0.18, y: offY + row * down + (dy - 0.5) * 0.12, lift, shine };
    };
    for (const row of rows) for (let col = Math.floor((-halfX - offX - 1.4) / across) - 1; col * across + offX < halfX + 1.4; col++) {
      const { x, y, lift, shine } = place(row, col);
      if (Math.abs(x) > halfX + R + 0.1 || y < -halfY - R * FLAT - 0.1 || y > halfY + R * FLAT + 0.4) continue;
      const serial = col * stride + row * 2 + Math.floor(firstEvening * EVENINGS.length);
      const tone = col * 2 + row * 3 + Math.floor(firstTone * 7);
      const color = ring(tones, tone);
      const labels = [ring(bright, tone + 2), ring(bright, tone + 4), pale];
      const first = distinct(color, labels, 90);
      const disc: Disc = { color, label: [first, distinct(first, [ring(tones, tone + 3), ring(tones, tone + 1), ink], 80), distinct(first, [pale, ink], 60)], picture: wrapIndex(serial * 5 + tone, LABELS.length), shine: shine * TAU };
      const coats = bright.filter((one) => contrastRatio(one, color) > 2.1);
      const pool = coats.length > 0 ? coats : [pale];
      const people = rolls(antAt(row, col), 100);
      pen.at(x, y, R, (p) => {
        // The shadow on whatever lies below
        p.at(0.05, 0.13 + lift * 0.05, 1, (q) => q.form(withAlpha(ink, night ? 0.5 : 0.34), oval(1.01), 0));
        drawRecord(p, disc, spin);
        const sprites: { y: number; draw: () => void }[] = [];
        const floor: Floor = {
          pen: p,
          look,
          colors: bright.map((_, i) => ring(bright, i + serial)),
          gold,
          spin,
          coat: (k, dress) => {
            const body = ring(pool, k + serial);
            return { body, mark: deep(look, body, 0.34), trim: distinct(body, [ring(bright, k + serial + 2), pale, ink], 80), dress };
          },
          put: (r, angle, draw) => {
            const [, py] = onDisc(Math.max(0, r), angle);
            sprites.push({ y: r < 0 ? -9 : py, draw: () => (r < 0 || r === 0.98 || r === 0.74 ? draw(p) : p.at(...onDisc(r, angle), 1, draw)) });
          },
          ant: (r, angle, coat, move, { way = 1, size = SIZE, held } = {}) => {
            const [px, py] = onDisc(r, angle);
            // Which way the dancer looks: along the groove, clockwise when way is 1
            const mirror = size < 0 || (way !== 0 && -Math.sin(angle) * way < 0);
            const tilt = way ? (mirror ? -1 : 1) * 0.1 * spin * Math.cos(angle) * (mirror ? -1 : 1) : 0;
            sprites.push({
              y: py,
              draw: () => {
                p.disc(withAlpha(ink, 0.34), px, py + 0.004, 0.085, 0.032);
                if (move.skates) p.stroke(withAlpha(pale, 0.7), 0.009, (c) => c.ellipse(0, 0, r, r * FLAT, 0, way > 0 ? angle - 0.1 - 0.35 * spin : angle + 0.1, way > 0 ? angle - 0.1 : angle + 0.1 + 0.35 * spin));
                p.at(px, py, Math.abs(size), (q) => drawAnt(q, coat, move, held), tilt, mirror);
              },
            });
          },
          here: (k) => people[wrapIndex(k, 100)] < dancers * 1.04,
        };
        ring(EVENINGS, serial)(floor);
        sprites.sort((a, b) => a.y - b.y);
        for (const sprite of sprites) sprite.draw();
      });
    }
    ctx.restore();
  },
};
