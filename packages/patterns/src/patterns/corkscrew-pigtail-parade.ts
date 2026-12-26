import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pigSize', label: 'Pig Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'curls', label: 'Curls', min: 0.4, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'parade', label: 'Parade', min: 0.4, max: 1, step: 0.05, defaultValue: 0.95 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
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

// ── People, one unit tall, standing on y = 0 ─────────

type Hat = 'none' | 'cap' | 'straw' | 'bobble' | 'band' | 'scarf' | 'baker' | 'helmet' | 'turban' | 'veil' | 'bow' | 'top' | 'swim' | 'sou';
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
  else if (hat === 'swim') {
    pen.form(color, dome(-0.22, -1.62));
    for (const [x, y] of [[-0.6, -0.72], [0, -0.98], [0.6, -0.72]]) {
      for (let i = 0; i < 5; i++) pen.disc(light(look, color, 0.65), ...polar(0.16, (i / 5) * TAU, x, y), 0.13);
      pen.disc(deep(look, color, 0.4), x, y, 0.09);
    }
  } else if (hat === 'sou') {
    pen.ball(color, front ? 0 : -0.24, -0.42, 1.42, 0.34, front ? 0 : -0.24);
    pen.form(color, dome(-0.42, -1.6));
  } else if (hat === 'bow') for (const side of [-1, 1]) pen.poly(color, [[0, -1.12], [side * 0.62, -1.46], [side * 0.62, -0.84]]);
}

/** The middle of the picture is the origin, and one unit is `share` of its short side. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number) {
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, 0.012), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Tails ─────────

/** A thick line that passes over itself: every piece covers the ones before it. Bands of a second colour run along. */
function drawCurl(pen: Pen, points: readonly Dot[], wide: number, thin: number, one: string, two: string, line: string) {
  const { ctx } = pen;
  const n = points.length - 1;
  const rim = Math.max(0.018, 0.9 / pen.pixel);
  ctx.lineJoin = 'round';
  const piece = (color: string, width: number, from: number, to: number) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 1 / pen.pixel);
    ctx.beginPath();
    for (let i = Math.max(0, from); i <= Math.min(n, to); i++) ctx.lineTo(...points[i]);
    ctx.stroke();
  };
  const step = 4;
  for (let i = 0; i < n; i += step) {
    const w = mix(wide, thin, (i / n) ** 1.6);
    ctx.lineCap = i === 0 || i + step >= n ? 'round' : 'butt';
    piece(line, w + rim * 2, i, i + step + 1);
    ctx.lineCap = 'round';
    const band = Math.floor(i / step) % 4 > 1;
    piece(i > 0 && Math.floor(i / step - 1) % 4 > 1 ? two : one, w, i - 1, i);
    ctx.lineCap = 'butt';
    piece(band ? two : one, w, i, i + step);
  }
  const [x, y] = points[n];
  pen.ball(one, x, y, thin * 0.62, undefined, 0, rim);
}

/** Winds upwards like a corkscrew */
const corkscrew = ([x, y]: Dot, high: number, r: number, turns: number, lean: number): Dot[] => {
  const count = Math.round(turns * 26);
  return Array.from({ length: count + 1 }, (_, i): Dot => {
    const t = i / count;
    const grow = r * Math.min(1, t * 4) * (1 - t * 0.35);
    return [x + lean * t + Math.sin(t * turns * TAU) * grow, y - high * t + (1 - Math.cos(t * turns * TAU)) * grow * 0.34];
  });
};
/** A stalk, then a flat snail's curl */
const snail = ([x, y]: Dot, high: number, r: number, turns: number, side: number): Dot[] => {
  const count = Math.round(turns * 34);
  const stalk = Array.from({ length: 10 }, (_, i): Dot => [x + side * Math.sin((i / 10) * Math.PI) * -0.08, y - (high - r) * (i / 10)]);
  return [...stalk, ...Array.from({ length: count + 1 }, (_, i): Dot => {
    const t = i / count;
    return polar(mix(r, r * 0.1, t), Math.PI / 2 - side * t * turns * TAU, x, y - high);
  })];
};
/** Goes far away in loops, over an arch */
const loops = ([x, y]: Dot, [x1, y1]: Dot, arch: number, r: number, turns: number): Dot[] => {
  const count = Math.round(turns * 28);
  return Array.from({ length: count + 1 }, (_, i): Dot => {
    const t = i / count;
    const grow = r * Math.min(1, t * 5, (1 - t) * 5);
    return [mix(x, x1, t) + Math.sin(t * turns * TAU) * grow, mix(y, y1, t) - Math.sin(t * Math.PI) * arch - (1 - Math.cos(t * turns * TAU)) * grow];
  });
};

// ── Pigs, about one unit long, standing on y = 0 and looking to the right ─────────

interface Coat {
  base: string;
  mark: string;
  kind: 'plain' | 'spots' | 'saddle' | 'stripes' | 'patches' | 'dots' | 'socks' | 'checks';
}
const RUMP: Dot = [-0.43, -0.52];

function drawPig(pen: Pen, look: Look, { base, mark, kind }: Coat, line: string, step: number, mood: Mood, extra?: (head: Pen) => void) {
  const far = deep(look, base, 0.18);
  const s = step < 0.5 ? 1 : -1;
  const hoof = deep(look, base, 0.6);
  const leg = (x: number, d: number, tone: string) => {
    pen.limb(kind === 'socks' ? mark : tone, [[x, -0.2], [x + d * 0.5, -0.1], [x + d, -0.03]], [0.085, 0.062, 0.055]);
    pen.box(hoof, x + d - 0.055, -0.045, 0.12, 0.05, [0.02, 0.03, 0.01, 0.01], 0.012);
  };
  leg(-0.2, 0.09 * s, far);
  leg(0.24, -0.09 * s, far);
  const body = (c: Ctx) => c.ellipse(0, -0.43, 0.47, 0.335, 0, 0, TAU);
  pen.form(base, body, pen.rim, line);
  pen.clip(body, () => {
    if (kind === 'spots') for (const [x, y, r] of [[-0.3, -0.6, 0.11], [-0.04, -0.68, 0.13], [-0.2, -0.32, 0.09], [0.1, -0.42, 0.1], [0.24, -0.66, 0.08], [-0.42, -0.36, 0.08]]) pen.blob(mark, Array.from({ length: 7 }, (_, i): Dot => polar(r * (i % 2 ? 1.14 : 0.86), i * 0.8976 + x * 9, x, y)), 0);
    if (kind === 'saddle') pen.facet(mark, [-0.22, -0.8], [0.08, -0.8], [0.14, -0.05], [-0.14, -0.05]);
    if (kind === 'stripes') for (const y of [-0.7, -0.57, -0.44, -0.31]) pen.limb(mark, [[-0.44, y + 0.03], [0, y - 0.03], [0.44, y + 0.04]], [0.012, 0.034, 0.012], 0);
    if (kind === 'patches') {
      pen.disc(mark, -0.34, -0.5, 0.25, 0.3);
      pen.disc(mark, 0.26, -0.7, 0.2, 0.17);
    }
    if (kind === 'dots') for (let i = 0; i < 24; i++) pen.disc(mark, -0.42 + (i % 6) * 0.16 + (Math.floor(i / 6) % 2) * 0.08, -0.72 + Math.floor(i / 6) * 0.17, 0.034);
    if (kind === 'checks') for (let i = 0; i < 40; i++) if ((i + Math.floor(i / 8)) % 2) pen.flat(mark, -0.5 + (i % 8) * 0.13, -0.78 + Math.floor(i / 8) * 0.13, 0.13, 0.13);
    pen.disc(withAlpha(line, 0.13), 0, -0.1, 0.5, 0.15);
    pen.disc(withAlpha(look.pale, 0.24), -0.05, -0.68, 0.24, 0.06, -0.06);
  });
  leg(-0.26, -0.09 * s, base);
  leg(0.2, 0.1 * s, base);
  pen.at(0.44, -0.6, 0.235, (h) => {
    h.blob(kind === 'patches' ? mark : far, [[-0.2, -0.78], [0.18, -1.5], [0.5, -0.7]]);
    h.ball(base, 0, 0, 1, 0.95);
    if (kind === 'spots') h.disc(mark, -0.3, -0.5, 0.36, 0.3, 0.4);
    const snout = lerpColor(base, look.single ? look.ink : near(look, 352, 0.5), 0.3);
    h.ball(snout, 0.86, 0.14, 0.36, 0.42);
    for (const y of [0.04, 0.28]) h.disc(line, 0.95, y - 0.02, 0.07, 0.1);
    h.disc(lerpColor(base, look.single ? look.ink : near(look, 4, 0.5), 0.35), 0.14, 0.34, 0.2, 0.14);
    const dot = distinct(base, [line, look.pale], 90);
    if (mood === 'shut' || mood === 'laugh') h.arc(dot, 0.1, 0.3, -0.16, 0.16, Math.PI, TAU);
    else {
      h.ball(look.pale, 0.3, -0.2, 0.2, 0.23, 0, 0.07);
      h.disc(line, 0.35, -0.18, 0.11);
    }
    if (mood === 'open') h.disc(line, 0.5, 0.64, 0.13, 0.11);
    else h.arc(dot, 0.09, 0.42, 0.4, 0.24, 0.5, 2.3);
    h.blob(base, [[-0.62, -0.66], [-0.76, -1.36], [-0.06, -0.9], [-0.16, -0.5]]);
    extra?.(h);
  }, 0, false, 0.09);
}

function drawBow(pen: Pen, x: number, y: number, r: number, color: string, turn = 0) {
  pen.at(x, y, r, (p) => {
    for (const s of [-1, 1]) {
      p.blob(color, [[0, 0], [s * 0.7, -0.62], [s * 1.12, -0.3], [s * 1.08, 0.36], [s * 0.6, 0.5]]);
      p.limb(color, [[0, 0.1], [s * 0.36, 0.6], [s * 0.5, 1.1]], [0.12, 0.17, 0.14]);
      p.curve(deep(pen.look, color, 0.4), 0.08, [[s * 0.2, -0.02], [s * 0.5, -0.12], [s * 0.76, -0.1]]);
    }
    p.ball(color, 0, 0, 0.26);
  }, turn, false, 0.1);
}

type Stop = 'cork' | 'snail' | 'long' | 'tied' | 'straight' | 'party' | 'practice' | 'jury' | 'loop';
const STOPS: readonly [Stop, number][] = [['cork', 1.3], ['long', 3.6], ['snail', 1.35], ['straight', 1.2], ['jury', 2.0], ['tied', 2.7], ['practice', 1.3], ['loop', 1.5], ['party', 1.7], ['snail', 1.3]];
const FULL = STOPS.reduce((sum, [, wide]) => sum + wide, 0);

// scheme-mode: semantic — bg for the sky, foregrounds for fields, pigs, tails and ribbons
export const corkscrewPigtailParade: PatternGenerator = {
  name: 'corkscrew-pigtail-parade',
  displayName: 'Corkscrew Pigtail Parade',
  description:
    'The pigs have come from the hairdresser, and their tails rise above them in corkscrews, snails and loops. One is so long that three carry it, two are tied in a bow, one opens the bottles at the party, one is straight and proud, and a piglet still practises.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pigSize = getParam(options, paramDefs, 'pigSize');
    const curls = getParam(options, paramDefs, 'curls');
    const parade = getParam(options, paramDefs, 'parade');
    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const [slideX, slideY, firstStop, firstCoat, firstHue] = rolls(forkRand(rand), 5);
    const pigAt = forkPlaces(rand);
    const fieldAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.265 * pigSize, 58);

    const colors = look.single ? [look.brights[0], toned(look, look.brights[0], 0.76)] : look.brights.map((color) => toned(look, color, night ? 0.58 : 0.5));
    const line = lerpColor(ink, colors[0], 0.06);
    const pink = look.single ? lerpColor(ink, pale, 0.86) : lerpColor(near(look, 352, 0.72), pale, 0.28);
    const [dark, ginger, grey] = [lerpColor(ink, pale, 0.16), near(look, 22, 0.56), lerpColor(ink, pale, 0.6)];
    const cream = lerpColor(pale, near(look, 40, 0.8), look.single ? 0 : 0.2);
    const coats: Coat[] = [
      { base: pink, mark: pink, kind: 'plain' },
      { base: cream, mark: dark, kind: 'spots' },
      { base: dark, mark: pink, kind: 'saddle' },
      { base: ginger, mark: cream, kind: 'stripes' },
      { base: pink, mark: near(look, 18, 0.42), kind: 'patches' },
      { base: grey, mark: pale, kind: 'socks' },
      { base: pink, mark: deep(look, pink, 0.34), kind: 'dots' },
      { base: cream, mark: ginger, kind: 'checks' },
      { base: near(look, 14, 0.4), mark: pink, kind: 'saddle' },
    ];
    const coatOf = (n: number) => coats[wrap(n * 2 + Math.floor(firstCoat * 9), coats.length)];
    const field = look.single ? toned(look, colors[0], night ? 0.24 : 0.68) : toned(look, near(look, 110, 0.6), night ? 0.24 : 0.7);
    const mud = look.single ? lerpColor(field, ink, 0.4) : near(look, 26, night ? 0.4 : 0.34);
    const down = 2.02;
    const offY = (slideY - 0.5) * down + 0.6;
    pen.flat(field, -halfX, -halfY, halfX * 2, halfY * 2);

    const inRow = (slide: number, wide: number, draw: (x: number, i: number) => void) => {
      for (let i = Math.floor((-halfX - slide) / wide) - 1; i * wide + slide < halfX + wide; i++) draw(slide + i * wide, i);
    };

    for (let row = Math.floor((-halfY - offY) / down) - 1; row * down + offY < halfY + down; row++) {
      const base = offY + row * down;
      if (base - 2.2 > halfY || base + 0.4 < -halfY) continue;
      const slide = slideX * FULL + row * FULL * 0.43;
      // Sky and hills behind each row
      const air = night ? toned(look, lerpColor(bg, colors[wrap(row, colors.length)], 0.2), 0.12) : lerpColor(bg, colors[wrap(row + Math.floor(firstHue * 7), colors.length)], look.single ? 0.08 : 0.16);
      pen.flat(air, -halfX, base - down + 0.2, halfX * 2, down);
      pen.form(lerpColor(field, air, 0.45), (c) => {
        c.moveTo(-halfX, base);
        inRow(slide, 0.4, (x, i) => c.lineTo(x, base - 0.44 - Math.sin(i * 0.61 + row * 2) * 0.17 - Math.sin(i * 0.23) * 0.1));
        c.lineTo(halfX + 0.4, base);
      }, 0);
      // Fence, field and mud
      const plank = lerpColor(near(look, 28, 0.5), pale, 0.34);
      for (const y of [-0.42, -0.24]) pen.box(plank, -halfX - 0.1, base + y, halfX * 2 + 0.2, 0.065, 0, 0.012);
      inRow(slide, 0.62, (x) => pen.poly(plank, [[x, base], [x, base - 0.5], [x + 0.045, base - 0.56], [x + 0.09, base - 0.5], [x + 0.09, base]], 0.012));
      pen.flat(field, -halfX, base - 0.12, halfX * 2, 0.34);
      inRow(slide, 0.47, (x, i) => {
        const [dx, kind] = rolls(fieldAt(row, i), 2);
        const [gx, gy] = [x + dx * 0.3, base - 0.06 + kind * 0.1];
        if (kind < 0.6) for (const s of [-1, 0, 1]) pen.line(deep(look, field, 0.35), 0.02, [gx, gy], [gx + s * 0.04, gy - 0.09]);
        else {
          for (let k = 0; k < 5; k++) pen.disc(pale, ...polar(0.03, k * 1.257, gx, gy), 0.02);
          pen.disc(near(look, 46, 0.76), gx, gy, 0.018);
        }
      });
      inRow(slide, 1.9, (x, i) => {
        const [dx, wide] = rolls(fieldAt(row, i, 1), 2);
        pen.ball(mud, x + dx, base + 0.1, 0.34 + wide * 0.2, 0.06, 0, 0.012);
        pen.disc(lerpColor(mud, pale, 0.3), x + dx - 0.1, base + 0.085, 0.14, 0.016);
      });

      const pig = (x: number, n: number, size: number, mood: Mood, more?: (head: Pen) => void, mirror = false, lift = 0) => {
        pen.disc(withAlpha(ink, 0.2), x, base + 0.03, 0.46 * size, 0.05);
        pen.at(x, base + 0.02 - lift, size, (p) => drawPig(p, look, coatOf(n), line, (n * 0.37) % 1, mood, more), 0, mirror, 0.026);
      };
      const curl = (points: readonly Dot[], n: number, wide = 0.082) => {
        const { base: tone, mark } = coatOf(n);
        const band = distinct(tone, [colors[wrap(n + Math.floor(firstHue * 7), colors.length)], ...colors, mark, pale], 85);
        // The first part belongs to the pig, and the ribbon goes all along
        drawCurl(pen, points, wide, wide * 0.55, tone, band, line);
      };
      const rump = (x: number, size: number): Dot => [x + RUMP[0] * size, base + RUMP[1] * size];
      const hatOf = (kind: number, color: string) => (h: Pen) => {
        if (kind < 0.3) h.at(-0.1, -0.3, 0.8, (p) => drawHat(p, 'top', line, false), -0.16);
        else if (kind < 0.6) drawBow(h, -0.42, -0.94, 0.42, color, -0.2);
        else if (kind < 0.8) for (const [px, py] of [[-0.7, -0.5], [-0.36, -0.9], [0.1, -1.0]]) h.at(px, py, 1, (p) => p.box(color, -0.22, -0.14, 0.44, 0.28, 0.12), px);
      };

      for (let loop = Math.floor((-halfX - slide) / FULL) - 1; loop * FULL + slide < halfX + 2; loop++) {
        let at = slide + loop * FULL;
        const first = Math.floor(firstStop * STOPS.length);
        const tails: (() => void)[] = [];
        STOPS.forEach((_, k) => {
          const [stop, wide] = STOPS[(k + first) % STOPS.length];
          const x = at + wide / 2;
          at += wide;
          if (Math.abs(x) > halfX + 2.6) return;
          const own = pigAt(row, loop, k);
          const [there, hue, hat, high, side, mood] = rolls(own, 6);
          const n = k * 3 + loop * 2 + row * 4;
          const bright = colors[Math.floor(hue * colors.length)];
          const face: Mood = mood < 0.35 ? 'shut' : mood < 0.7 ? 'smile' : 'laugh';
          if (there > parade && stop !== 'long') return;
          const c = curls;
          if (stop === 'cork') {
            pig(x + 0.12, n, 1, face, hatOf(hat, bright));
            tails.push(() => curl(corkscrew(rump(x + 0.12, 1), 0.7 + high * 0.36, 0.17 * c ** 0.6, 2.4 + c * 2, (side - 0.5) * 0.4), n));
          } else if (stop === 'snail') {
            pig(x + 0.1, n, 1.04, face, hatOf(hat, bright));
            tails.push(() => curl(snail(rump(x + 0.1, 1.04), 0.66 + high * 0.14, 0.28 + c * 0.13, 1.2 + c * 1.7, side < 0.5 ? 1 : -1), n, 0.085));
          } else if (stop === 'long') {
            // So long that three carry it
            pig(x + 1.2, n, 1.08, 'shut', hatOf(0.1, bright));
            const holders: number[] = [0.12, -0.72, -1.5];
            holders.forEach((px, i) => pig(x + px, n + 1 + i, 0.62, i === 1 ? 'open' : 'smile', undefined, false, 0));
            tails.push(() => {
              const [sx, sy] = rump(x + 1.2, 1.08);
              const top = base - 0.62;
              const spots: Dot[] = [[sx, sy], [sx - 0.16, sy - 0.24]];
              const all: Dot[] = [];
              const long = 3.0;
              const turns = Math.round(2 + c * 5);
              for (let i = 0; i <= turns * 28; i++) {
                const t = i / (turns * 28);
                const grow = 0.17 * Math.min(1, t * 8) * (0.5 + c * 0.5);
                all.push([sx - 0.16 - long * t + Math.sin(t * turns * TAU) * grow, mix(sy - 0.24, top, Math.min(1, t * 4)) - Math.sin(t * Math.PI * 3) ** 2 * 0.16 - (1 - Math.cos(t * turns * TAU)) * grow]);
              }
              curl([...spots, ...all], n, 0.085);
            });
          } else if (stop === 'tied') {
            // Two tails are tied in a bow
            const [a, b] = [x - 0.72, x + 0.72];
            pig(a, n, 1, 'laugh', hatOf(0.5, bright), true);
            pig(b, n + 1, 1, 'laugh', hatOf(0.1, bright));
            tails.push(() => {
              const top = base - 1.24 - high * 0.12;
              curl(loops([a - RUMP[0], base + RUMP[1]], [x - 0.02, top], 0.1, 0.1 * c, 1 + Math.round(c * 1.4)), n, 0.08);
              curl(loops([b + RUMP[0], base + RUMP[1]], [x + 0.02, top], 0.1, -0.1 * c, 1 + Math.round(c * 1.4)), n + 1, 0.08);
              drawBow(pen, x, top, 0.3, distinct(air, [bright, ...colors], 90));
            });
          } else if (stop === 'straight') {
            // Straight, and proud of it
            pig(x + 0.1, n, 1, 'shut', hatOf(0.1, bright));
            tails.push(() => {
              const [sx, sy] = rump(x + 0.1, 1);
              curl(Array.from({ length: 25 }, (_, i): Dot => [sx - 0.03, sy - i * 0.042]), n, 0.085);
              for (const [dx, dy, r] of [[-0.24, -0.9, 0.1], [0.2, -1.06, 0.12], [-0.18, -1.24, 0.07]]) pen.form(look.single ? pale : near(look, 46, 0.76), (g) => {
                for (let i = 0; i < 8; i++) g.lineTo(...polar(i % 2 ? r * 0.32 : r, i * 0.785, sx + dx, sy + dy));
                g.closePath();
              }, 0.014);
            });
          } else if (stop === 'party') {
            // It opens the bottles
            const glass = look.single ? colors[0] : near(look, 135, 0.42);
            const table = x - 0.56;
            pen.box(distinct(field, [bright, pale], 80), table - 0.42, base - 0.46, 0.84, 0.08, 0.02);
            for (const s of [-1, 1]) pen.line(mud, 0.05, [table + s * 0.32, base - 0.38], [table + s * 0.34, base + 0.02]);
            for (const [dx, h] of [[-0.24, 0.34], [0.26, 0.3]]) {
              pen.form(glass, (g) => {
                g.roundRect(table + dx - 0.075, base - 0.46 - h, 0.15, h, [0.06, 0.06, 0.01, 0.01]);
                g.rect(table + dx - 0.03, base - 0.46 - h - 0.13, 0.06, 0.15);
              });
              pen.flat(pale, table + dx - 0.07, base - 0.46 - h * 0.7, 0.14, h * 0.34);
              if (dx < 0) pen.box(near(look, 32, 0.6), table + dx - 0.036, base - 0.46 - h - 0.2, 0.072, 0.09, 0.01, 0.012);
            }
            pig(x + 0.5, n, 1, 'laugh', hatOf(0.5, bright));
            tails.push(() => {
              const [sx, sy] = rump(x + 0.5, 1);
              const [bx, by] = [table + 0.26, base - 0.98];
              curl([...Array.from({ length: 14 }, (_, i): Dot => [mix(sx, bx, i / 14), sy - Math.sin((i / 14) * Math.PI * 0.62) * 0.95]), ...corkscrew([bx, sy - 0.88], -(by - sy + 0.92), 0.09, 2 + c, 0)], n, 0.07);
              for (let i = 0; i < 5; i++) pen.ball(pale, bx + Math.sin(i * 2.2) * 0.16, by - 0.02 - i * 0.07, 0.026 - i * 0.002, undefined, 0, 0.01);
            });
          } else if (stop === 'practice') {
            // The small one still practises before the mirror
            pig(x + 0.24, n, 0.62, 'open');
            const [mx, my] = [x - 0.44, base - 0.44];
            pen.line(mud, 0.045, [mx - 0.16, base + 0.02], [mx, my]);
            pen.line(mud, 0.045, [mx + 0.16, base + 0.02], [mx, my]);
            pen.ball(near(look, 46, 0.72), mx, my, 0.23, 0.31);
            pen.ball(lerpColor(near(look, 205, 0.7), pale, 0.6), mx, my, 0.18, 0.26, 0, 0.012);
            pen.line(pale, 0.03, [mx - 0.08, my + 0.04], [mx + 0.05, my - 0.12]);
            tails.push(() => {
              const [sx, sy] = rump(x + 0.24, 0.62);
              curl([[0, 0], [-0.05, -0.1], [0.04, -0.16], [0.1, -0.24], [0.0, -0.3], [-0.12, -0.27], [-0.09, -0.39], [0.05, -0.42], [0.1, -0.52], [0.02, -0.56]].map(([a, b]): Dot => [sx + a, sy + b]), n, 0.055);
              for (const s of [-1, 1]) pen.curve(line, 0.018, [[sx + s * 0.2, sy - 0.36], [sx + s * 0.25, sy - 0.44], [sx + s * 0.2, sy - 0.52]]);
            });
          } else if (stop === 'loop') {
            pig(x + 0.24, n, 1, face, hatOf(hat, bright));
            tails.push(() => curl(loops(rump(x + 0.24, 1), [x - 0.3 + side * 1.3, base - 1.5 - high * 0.14], 0.12, 0.13 + c * 0.05, 1 + Math.round(c * 3)), n));
          } else {
            // The jury holds up rosettes
            for (const [i, dx] of [-0.62, 0, 0.62].entries()) {
              const coat = coatOf(n + i * 2);
              const color = distinct(air, [colors[wrap(n + i, colors.length)], ...colors], 90);
              pen.at(x + dx, base - 0.62, 0.27, (h) => {
                h.ball(coat.base, 0, 1.2, 0.95, 1);
                for (const s of [-1, 1]) h.blob(coat.base, [[s * 0.3, -0.8], [s * 0.86, -1.3], [s * 0.92, -0.4]]);
                h.ball(coat.base, 0, 0, 1, 0.92);
                h.ball(lerpColor(coat.base, look.single ? ink : near(look, 352, 0.5), 0.3), 0, 0.26, 0.42, 0.32);
                for (const s of [-1, 1]) {
                  h.disc(line, s * 0.15, 0.26, 0.07, 0.11);
                  h.ball(pale, s * 0.42, -0.22, 0.2, 0.22, 0, 0.07);
                  h.disc(line, s * 0.42, -0.26, 0.1);
                }
                if (i === 1) for (const s of [-1, 1]) h.arc(near(look, 46, 0.72), 0.09, s * 0.42, -0.22, 0.27, 0, TAU);
              }, 0, false, 0.09);
              const lift = base - 1.12 - (i === 1 ? 0.14 : 0);
              pen.line(coat.base, 0.07, [x + dx + 0.2, base - 0.36], [x + dx + 0.26, lift + 0.12]);
              pen.line(line, 0.026, [x + dx + 0.26, lift + 0.2], [x + dx + 0.26, lift]);
              pen.form(color, (g) => {
                for (let q = 0; q < 20; q++) g.lineTo(...polar(q % 2 ? 0.13 : 0.17, q * 0.314, x + dx + 0.26, lift));
                g.closePath();
              }, 0.016);
              pen.ball(pale, x + dx + 0.26, lift, 0.085, undefined, 0, 0.012);
              pen.stroke(color, 0.022, (g) => {
                for (let q = 0; q <= 16; q++) g.lineTo(...polar(0.008 + q * 0.0035, q * 0.7, x + dx + 0.26, lift));
              });
            }
            const cloth = distinct(field, [bright, ...colors], 90);
            pen.box(cloth, x - 0.96, base - 0.4, 1.92, 0.44, 0.02);
            for (let i = 0; i < 6; i++) pen.form(distinct(cloth, [pale, ink], 90), (g) => {
              g.arc(x - 0.8 + i * 0.32, base - 0.39, 0.16, 0, Math.PI);
            }, 0.012);
          }
        });
        for (const tail of tails) tail();
      }
    }
    ctx.restore();
  },
};
