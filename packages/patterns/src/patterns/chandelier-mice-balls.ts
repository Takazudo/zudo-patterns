import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'chandelierSize', label: 'Chandelier Size', min: 0.85, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crystal', label: 'Crystal', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'guests', label: 'Guests', min: 0.45, max: 1, step: 0.05, defaultValue: 1 },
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
}

interface Kit {
  look: Look;
  line: string;
  gold: string;
  dark: string;
  red: string;
  pink: string;
  green: string;
  wood: string;
  cheese: string;
  /** Halos of the candles */
  glow: string;
  furs: readonly string[];
  gowns: readonly string[];
  coats: readonly string[];
  /** Cut glass: lit side, shaded side */
  glass: readonly (readonly [string, string])[];
}

// ── Cut glass ─────────

/** Collects drops and beads and paints them in a few strokes of the brush */
class Glass {
  private kites: [number, number, number, number][] = [];
  private beads: [number, number, number][] = [];
  constructor(
    readonly pen: Pen,
    readonly tones: readonly [string, string],
  ) {}
  drop(x: number, y: number, w: number, h: number) {
    this.kites.push([x, y, w / 2, h]);
  }
  bead(x: number, y: number, r: number) {
    this.beads.push([x, y, r]);
  }
  /** Beads on a thread, `at` runs from 0 to 1 */
  thread(at: (t: number) => Dot, long: number, r: number) {
    const count = Math.max(2, Math.round(long / Math.max(r * 2.05, 3.2 / this.pen.pixel)));
    for (let i = 0; i <= count; i++) this.bead(...at(i / count), r * (i % 4 === 2 ? 1.35 : 1));
  }
  flush(dim = 0) {
    const { pen, kites, beads } = this;
    const { ctx, look, pixel } = pen;
    const [lit, shade] = this.tones.map((tone) => (dim ? deep(look, tone, dim) : tone));
    ctx.lineJoin = 'bevel';
    ctx.strokeStyle = deep(look, shade, 0.6);
    ctx.lineWidth = Math.max(0.006, 1.1 / pixel);
    ctx.fillStyle = lit;
    ctx.beginPath();
    for (const [x, y, w, h] of kites) {
      ctx.moveTo(x, y);
      ctx.lineTo(x + w, y + h * 0.62);
      ctx.lineTo(x, y + h);
      ctx.lineTo(x - w, y + h * 0.62);
      ctx.closePath();
    }
    for (const [x, y, r] of beads) {
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.stroke();
    ctx.fill();
    ctx.fillStyle = shade;
    ctx.beginPath();
    for (const [x, y, w, h] of kites) {
      ctx.moveTo(x, y);
      ctx.lineTo(x + w, y + h * 0.62);
      ctx.lineTo(x, y + h);
      ctx.lineTo(x + w * 0.3, y + h * 0.62);
      ctx.closePath();
    }
    for (const [x, y, r] of beads) if (r * pixel > 1.6) {
      ctx.moveTo(x + r * 0.9, y + r * 0.2);
      ctx.arc(x + r * 0.2, y + r * 0.2, r * 0.7, 0, TAU);
    }
    ctx.fill();
    if (!dim) {
      ctx.fillStyle = look.pale;
      ctx.beginPath();
      for (const [x, y, w, h] of kites) if (w * pixel > 2.4) {
        ctx.moveTo(x - w * 0.1, y + h * 0.26);
        ctx.lineTo(x - w * 0.18, y + h * 0.56);
        ctx.lineTo(x - w * 0.62, y + h * 0.58);
        ctx.closePath();
      }
      for (const [x, y, r] of beads) if (r * pixel > 1.6) {
        ctx.moveTo(x - r * 0.08, y - r * 0.3);
        ctx.arc(x - r * 0.34, y - r * 0.3, r * 0.26, 0, TAU);
      }
      ctx.fill();
    }
    this.kites = [];
    this.beads = [];
  }
}

// ── Mice ─────────

interface Mouse {
  fur: string;
  lady: boolean;
  cloth: string;
  trim: string;
  head: number;
}
const mouseOf = (kit: Kit, n: number, lady: boolean): Mouse => {
  const list = lady ? kit.gowns : kit.coats;
  const cloth = list[wrap(n, list.length)];
  return {
    fur: kit.furs[wrap(n * 2 + (lady ? 1 : 0), kit.furs.length)],
    lady,
    cloth,
    trim: lady ? light(kit.look, cloth, 0.62) : distinct(cloth, [kit.gold, kit.red, kit.look.pale], 110),
    head: wrap(n, 4),
  };
};

/** Head in profile, looks to the right, one unit from the middle to the ear */
function mouseHead(p: Pen, kit: Kit, { fur, lady, head, trim, cloth }: Mouse, x: number, y: number, r: number, turn = 0, mood: 'glad' | 'sleep' | 'song' = 'glad') {
  const { look, pink, gold } = kit;
  const line = deep(look, fur, 0.85);
  p.at(x, y, r, (q) => {
    q.ball(fur, 0.3, -1.05, 0.56, 0.6);
    q.disc(pink, 0.33, -1.0, 0.33, 0.38);
    q.form(fur, (c) => {
      c.moveTo(-0.92, 0.1);
      c.bezierCurveTo(-0.95, -1.06, 0.5, -1.06, 0.82, -0.36);
      c.quadraticCurveTo(1.2, -0.12, 1.5, 0.16);
      c.quadraticCurveTo(1.36, 0.5, 0.8, 0.62);
      c.bezierCurveTo(-0.1, 1.02, -0.88, 0.86, -0.92, 0.1);
    });
    q.ball(pink, 1.5, 0.14, 0.17);
    q.disc(withAlpha(pink, 0.75), 0.42, 0.34, 0.2, 0.15);
    if (mood === 'song') q.disc(line, 0.92, 0.42, 0.15, 0.16);
    else q.arc(line, 0.09, 0.9, 0.18, 0.28, 0.5, 2.1);
    if (mood === 'glad') {
      q.disc(line, 0.6, -0.16, 0.13, 0.17);
      if (lady) q.line(line, 0.07, [0.52, -0.28], [0.36, -0.42]);
    } else q.arc(line, 0.1, 0.58, -0.16, 0.18, mood === 'sleep' ? 0.3 : 3.5, mood === 'sleep' ? 2.8 : 5.9);
    if (q.pixel > 8) for (const dy of [0, 0.16]) q.line(line, 0.045, [1.16, 0.26 + dy * 0.6], [1.62, 0.36 + dy * 1.6]);
    q.ball(fur, -0.42, -0.98, 0.62, 0.66);
    q.disc(pink, -0.38, -0.92, 0.38, 0.42);
    if (lady) {
      if (head === 0) q.poly(gold, [[-0.1, -0.78], [-0.02, -1.3], [0.2, -1.0], [0.42, -1.4], [0.56, -0.96], [0.86, -1.1], [0.74, -0.58]], 0.07);
      else if (head === 1) for (const s of [-1, 1]) q.poly(trim, [[0.1, -0.86], [0.1 + s * 0.5, -1.2], [0.1 + s * 0.5, -0.6]], 0.07);
      else if (head === 2) {
        q.limb(trim, [[0.1, -0.8], [0.04, -1.5], [-0.3, -1.9]], [0.08, 0.2, 0.05], 0.06);
        q.ball(gold, 0.12, -0.8, 0.14);
      } else {
        for (let k = 0; k < 5; k++) q.disc(trim, ...polar(0.2, k * 1.257, 0.14, -0.86), 0.17);
        q.disc(gold, 0.14, -0.86, 0.12);
      }
      q.ball(gold, -0.2, 0.86, 0.1);
    } else if (head === 0) {
      q.box(cloth, -0.36, -1.9, 0.86, 1.02, 0.06, 0.07);
      q.flat(trim, -0.34, -1.2, 0.82, 0.2);
      q.limb(cloth, [[-0.62, -0.84], [0.76, -0.82]], [0.09, 0.09], 0.07);
    } else if (head === 1) {
      q.arc(gold, 0.09, 0.6, -0.16, 0.27, 0, TAU);
      q.curve(gold, 0.04, [[0.5, 0.1], [0.2, 0.6], [0.1, 1.0]]);
    } else if (head === 2) {
      // Powdered wig
      for (const [wx, wy] of [[-0.74, 0.3], [-0.7, -0.06], [-0.36, -0.62], [0.06, -0.78], [0.42, -0.66]]) q.ball(look.pale, wx, wy, 0.26, 0.24, 0, 0.06);
    }
  }, turn, false, 0.085);
}

interface Pose {
  hands?: readonly [Dot, Dot];
  /** Where the feet of a gentleman stand */
  feet?: readonly [Dot, Dot];
  /** The hem swings to one side */
  swing?: number;
  nod?: number;
  mood?: 'glad' | 'sleep' | 'song';
  held?: (q: Pen) => void;
  before?: (q: Pen) => void;
}
/** One unit tall without hat, feet on y = 0, looks to the right */
function mouse(p: Pen, kit: Kit, who: Mouse, { hands = [[-0.3, -0.36], [0.3, -0.4]], feet = [[-0.08, 0], [0.12, 0]], swing = 0, nod = 0, mood, held, before }: Pose = {}) {
  const { look, pink } = kit;
  const { fur, lady, cloth, trim } = who;
  const [far, near] = hands;
  const arm = (from: Dot, to: Dot, color: string) => {
    const mid: Dot = [mix(from[0], to[0], 0.5) - Math.sign(to[0] - from[0]) * 0.02, mix(from[1], to[1], 0.5) + 0.05];
    p.limb(lady ? fur : color, [from, mid, to], [0.04, 0.036, 0.032]);
    if (lady) p.ball(color, ...between(from, mid, 0.3), 0.075, 0.065);
    p.ball(pink, ...to, 0.042);
  };
  p.curve(deep(look, pink, 0.18), 0.036, [[-0.08, -0.1], [-0.36, -0.05], [-0.5, -0.2], [-0.42, -0.36], [-0.54, -0.44]]);
  before?.(p);
  arm([0.07, -0.54], near, deep(look, cloth, 0.16));
  if (lady) {
    for (const dx of [-0.07, 0.1]) p.ball(pink, dx + swing * 0.2, -0.015, 0.06, 0.03);
    p.form(cloth, (c) => {
      c.moveTo(-0.07, -0.4);
      c.bezierCurveTo(-0.2, -0.34, -0.36 + swing * 0.6, -0.16, -0.33 + swing, -0.04);
      for (let k = 0; k < 5; k++) c.quadraticCurveTo(-0.33 + swing + 0.066 + k * 0.132, 0.02, -0.33 + swing + (k + 1) * 0.132, -0.04);
      c.bezierCurveTo(0.36 + swing * 0.6, -0.16, 0.2, -0.34, 0.07, -0.4);
      c.closePath();
    });
    p.curve(trim, 0.036, [[-0.31 + swing * 0.9, -0.1], [swing * 0.8, -0.055], [0.31 + swing * 0.9, -0.1]]);
    p.curve(trim, 0.026, [[-0.24 + swing * 0.5, -0.21], [swing * 0.4, -0.17], [0.24 + swing * 0.5, -0.21]]);
    p.blob(cloth, [[-0.08, -0.6], [-0.08, -0.4], [0.08, -0.4], [0.08, -0.6]]);
    p.limb(trim, [[-0.09, -0.41], [0.09, -0.41]], [0.026, 0.026]);
    for (const s of [-1, 1]) p.blob(trim, [[-0.1, -0.4], [-0.18, -0.4 + s * 0.07], [-0.22, -0.4 + s * 0.02]]);
  } else {
    const leg = light(look, kit.dark, 0.1);
    for (const [k, foot] of feet.entries()) {
      p.limb(k ? leg : deep(look, leg, 0.2), [[k ? 0.04 : -0.04, -0.3], [mix(k ? 0.04 : -0.04, foot[0], 0.5) + 0.02, mix(-0.3, foot[1], 0.5)], [foot[0], foot[1] - 0.03]], [0.055, 0.045, 0.035]);
      p.ball(kit.line, foot[0] + 0.03, foot[1] - 0.02, 0.065, 0.028);
    }
    p.poly(cloth, [[-0.08, -0.4], [0.0, -0.32], [-0.12, -0.08], [-0.2, -0.12]]);
    p.blob(cloth, [[-0.09, -0.6], [-0.12, -0.42], [-0.08, -0.27], [0.09, -0.27], [0.13, -0.42], [0.08, -0.6]]);
    p.poly(look.pale, [[0.03, -0.6], [0.1, -0.56], [0.12, -0.36], [0.04, -0.38]], 0.014);
    for (const s of [-1, 1]) p.poly(trim, [[0.07, -0.58], [0.07 + s * 0.06, -0.62], [0.07 + s * 0.06, -0.54]], 0.012);
  }
  held?.(p);
  arm([-0.06, -0.54], far, cloth);
  mouseHead(p, kit, who, 0.02, -0.74, 0.165, nod, mood);
}

// ── What a guest does. One mouse is one unit tall ─────────

type Act = (p: Pen, kit: Kit, n: number) => void;
const bow = (p: Pen, kit: Kit, a: Dot, b: Dot) => {
  p.line(kit.wood, 0.022, a, b);
  p.line(kit.look.pale, 0.01, [a[0] + 0.01, a[1] + 0.02], [b[0] + 0.01, b[1] + 0.02]);
};
const fiddle = (q: Pen, kit: Kit, x: number, y: number, size: number, turn: number) => q.at(x, y, size, (v) => {
  v.line(kit.line, 0.09, [0, -0.3], [0, -0.95]);
  v.ball(kit.line, 0, -0.98, 0.07);
  v.form(kit.wood, (c) => {
    c.ellipse(0, 0.08, 0.3, 0.28, 0, 0, TAU);
    c.moveTo(0.23, -0.26);
    c.ellipse(0, -0.26, 0.23, 0.22, 0, 0, TAU);
  });
  v.line(kit.gold, 0.03, [0, 0.22], [0, -0.5]);
}, turn, false, 0.06);
const waltz: Act = (p, kit, n) => {
  const [he, she] = [mouseOf(kit, n, false), mouseOf(kit, n + 1, true)];
  p.at(0.26, 0, 1, (q) => mouse(q, kit, she, { swing: -0.14 + (n % 2) * 0.05, hands: [[0.34, -0.5], [0.4, -0.86]], nod: -0.1 }), 0.06, true);
  p.at(-0.22, 0, 1.06, (q) => mouse(q, kit, he, { hands: [[0.34, -0.42], [0.1, -0.84]], feet: [[-0.2, -0.02], [0.14, 0]], mood: 'song' }), 0.05);
};
const violin: Act = (p, kit, n) => mouse(p, kit, mouseOf(kit, n, n % 2 === 0), { nod: 0.16, mood: 'sleep', hands: [[0.24, -0.38], [0.46, -0.52]], held: (q) => {
  fiddle(q, kit, 0.18, -0.55, 0.28, 1.75);
  bow(q, kit, [0.16, -0.3], [0.4, -0.78]);
} });
const cello: Act = (p, kit, n) => {
  p.box(kit.red, -0.22, -0.24, 0.34, 0.24, 0.04);
  mouse(p, kit, mouseOf(kit, n, false), { mood: 'sleep', nod: 0.1, hands: [[0.16, -0.26], [0.27, -0.68]], feet: [[0.02, 0], [0.42, 0]], held: (q) => {
    fiddle(q, kit, 0.27, -0.27, 0.56, 0.06);
    bow(q, kit, [0.06, -0.24], [0.56, -0.32]);
  } });
};
const conductor: Act = (p, kit, n) => {
  p.line(kit.gold, 0.03, [0.42, 0], [0.42, -0.4]);
  p.poly(kit.look.pale, [[0.3, -0.56], [0.52, -0.52], [0.5, -0.36], [0.28, -0.4]]);
  mouse(p, kit, { ...mouseOf(kit, n, false), head: 2 }, { mood: 'song', hands: [[-0.34, -0.86], [0.36, -0.88]], held: (q) => q.line(kit.look.pale, 0.02, [0.36, -0.88], [0.5, -1.12]) });
};
const lady: Act = (p, kit, n) => mouse(p, kit, mouseOf(kit, n, true), { swing: 0.03, hands: [[-0.28, -0.3], [0.32, -0.54]], held: (q) => { // With a fan
  q.form(kit.gowns[wrap(n + 2, kit.gowns.length)], (c) => {
    c.moveTo(0.32, -0.5);
    c.arc(0.32, -0.5, 0.25, -2.5, -0.4);
    c.closePath();
  });
  for (const a of [-2.1, -1.6, -1.1, -0.7]) q.line(kit.look.pale, 0.012, [0.32, -0.5], polar(0.23, a, 0.32, -0.5));
} });
const waiter: Act = (p, kit, n) => mouse(p, kit, { ...mouseOf(kit, n, false), head: 3 }, { hands: [[-0.2, -0.36], [0.36, -0.66]], held: (q) => {
  q.ball(kit.gold, 0.38, -0.7, 0.24, 0.035);
  for (const [x, y, s] of [[0.2, -0.72, 0.13], [0.36, -0.72, 0.15], [0.29, -0.84, 0.12]]) {
    q.poly(kit.cheese, [[x, y], [x + s, y], [x + s, y - s * 0.6], [x, y - s]]);
    q.disc(deep(kit.look, kit.cheese, 0.3), x + s * 0.55, y - s * 0.32, 0.02);
  }
} });
const bowing: Act = (p, kit, n) => {
  p.at(-0.24, 0, 1, (q) => mouse(q, kit, { ...mouseOf(kit, n, false), head: 1 }, { nod: 0.3, hands: [[0.14, -0.4], [0.36, -0.44]], held: (v) => { // A rose
    v.line(kit.green, 0.022, [0.36, -0.42], [0.42, -0.6]);
    v.ball(kit.red, 0.43, -0.64, 0.055);
  } }), 0.1);
  p.at(0.42, 0, 0.98, (q) => mouse(q, kit, mouseOf(kit, n + 2, true), { hands: [[-0.24, -0.34], [0.12, -0.62]], nod: 0.08 }), 0, true);
};
/** Polishes a prism as tall as itself */
const polisher: Act = (p, kit, n) => {
  const [lit, shade] = kit.glass[wrap(n, kit.glass.length)];
  p.at(0.5, 0, 1, (q) => {
    q.poly(lit, [[0, -0.98], [0.2, -0.36], [0, 0], [-0.2, -0.36]]);
    q.facet(shade, [0, -0.98], [0.2, -0.36], [0, 0], [0.06, -0.36]);
    q.facet(kit.look.pale, [-0.02, -0.8], [-0.04, -0.4], [-0.13, -0.38]);
  });
  mouse(p, kit, { ...mouseOf(kit, n, true), head: 1 }, { hands: [[0.38, -0.5], [0.3, -0.24]], held: (q) => q.blob(kit.cheese, [[0.32, -0.6], [0.46, -0.58], [0.5, -0.44], [0.4, -0.38], [0.32, -0.46]]) });
  for (const [x, y] of [[0.74, -0.86], [0.26, -0.98]]) p.poly(kit.look.pale, [0, 1, 2, 3, 4, 5, 6, 7].map((k) => polar(k % 2 ? 0.02 : 0.08, k * 0.785, x, y)), 0);
};
/** On a ladder, with a light on a stick. The wick is at (0.62, −1.5) */
const lighter: Act = (p, kit, n) => {
  for (const dx of [0, 0.2]) p.line(kit.wood, 0.035, [dx - 0.12, 0], [dx + 0.12, -1.3]);
  for (let k = 1; k < 8; k++) p.line(kit.wood, 0.028, [-0.12 + k * 0.03, -k * 0.16], [0.08 + k * 0.03, -k * 0.16]);
  p.at(0.02, -0.5, 1, (q) => mouse(q, kit, { ...mouseOf(kit, n, false), head: 0 }, { hands: [[0.16, -0.42], [0.36, -0.62]], feet: [[0.0, 0.02], [0.08, -0.16]], nod: -0.2, held: (v) => {
    v.line(kit.gold, 0.025, [0.3, -0.5], [0.52, -0.96]);
  } }));
  flame(p, kit, 0.55, -1.46, 0.09);
};
/** Hangs from both hands: the thread is at y = −1.05 */
const slider: Act = (p, kit, n) => {
  const who = mouseOf(kit, n, n % 2 === 0);
  p.at(0, -0.06, 1, (q) => mouse(q, kit, who, { swing: -0.2, feet: [[-0.3, -0.06], [-0.18, 0.02]], hands: [[-0.16, -1.02], [0.2, -1.02]], mood: 'song' }), 0.12);
};
/** Sits on a drop, holds the strings */
const swinger: Act = (p, kit, n) => {
  const [lit, shade] = kit.glass[wrap(n, kit.glass.length)];
  for (const x of [-0.24, 0.24]) p.line(kit.gold, 0.02, [x, -1.4], [x, 0.0]);
  p.at(0, 0.2, 1, (q) => mouse(q, kit, mouseOf(kit, n, true), { swing: 0.16, hands: [[-0.24, -0.62], [0.24, -0.66]] }), -0.08);
  p.poly(lit, [[-0.34, 0.0], [0.34, 0.0], [0.26, 0.1], [-0.26, 0.1]]);
  p.facet(shade, [0.34, 0.0], [0.26, 0.1], [-0.26, 0.1], [-0.1, 0.05]);
};
/** Late, and by air */
const parasol: Act = (p, kit, n) => {
  const tone = kit.gowns[wrap(n + 1, kit.gowns.length)];
  p.line(kit.gold, 0.025, [0.2, -0.8], [0.2, -1.62]);
  p.form(tone, (c) => {
    c.moveTo(-0.34, -1.26);
    c.bezierCurveTo(-0.26, -1.76, 0.66, -1.76, 0.74, -1.26);
    for (let k = 0; k < 4; k++) c.quadraticCurveTo(0.605 - k * 0.27, -1.36, 0.47 - k * 0.27, -1.26);
    c.closePath();
  });
  for (const x of [-0.07, 0.2, 0.47]) p.line(kit.look.pale, 0.014, [0.2, -1.63], [x, -1.28]);
  mouse(p, kit, mouseOf(kit, n, true), { swing: 0.08, hands: [[-0.36, -0.7], [0.2, -0.8]], mood: 'song' });
};

/** A candle flame with its light. (x, y) is the wick */
function flame(p: Pen, kit: Kit, x: number, y: number, h: number) {
  p.disc(withAlpha(kit.glow, 0.16), x, y - h * 0.45, h * 1.9);
  p.disc(withAlpha(kit.glow, 0.26), x, y - h * 0.45, h * 1.1);
  p.blob(kit.gold, [[x, y - h * 1.3], [x + h * 0.32, y - h * 0.4], [x, y], [x - h * 0.32, y - h * 0.4]], 0);
  p.disc(kit.look.pale, x, y - h * 0.32, h * 0.14, h * 0.24);
}

// ── Chandeliers. They hang from (0, 0), are about one unit wide and reach down to y = 1.05 ─────────

const TALL = 0.164;
interface Rig {
  p: Pen;
  kit: Kit;
  g: Glass;
  /** How much cut glass */
  more: number;
  metal: string;
  tone: string;
  n: number;
  guest: (act: Act, x: number, y: number, options?: { size?: number; mirror?: boolean; turn?: number }) => void;
}
const candle = ({ p, kit, g, more, metal }: Rig, x: number, y: number, h = 0.075) => {
  p.flat(kit.look.pale, x - 0.013, y - h, 0.026, h);
  p.flat(lerpColor(kit.look.pale, kit.gold, 0.4), x + 0.003, y - h, 0.01, h);
  flame(p, kit, x, y - h, 0.042);
  p.form(metal, (c) => {
    c.moveTo(x - 0.036, y - 0.006);
    c.quadraticCurveTo(x, y + 0.06, x + 0.036, y - 0.006);
    c.closePath();
  });
  p.ball(g.tones[0], x, y - 0.004, 0.05, 0.012);
  if (more > 0.35) for (const dx of [-0.036, 0, 0.036]) g.drop(x + dx, y + (dx ? 0.006 : 0.026), 0.02, 0.05 + (dx ? 0 : 0.012));
};
/** Height of the front edge of a plate */
const rimAt = (x: number, rx: number, flat = 0.15) => rx * flat * Math.sqrt(Math.max(0, 1 - (x / rx) ** 2));
/** A round plate of glass in a metal ring, seen from below. Guests on it are drawn before */
const plate = ({ p, kit, g, more, metal }: Rig, y: number, rx: number, fringe: number, flat = 0.15, high = 0.035) => {
  const ry = rx * flat;
  const around = (from: number, to: number, long: number) => {
    const count = Math.max(4, Math.round(rx * (12 + more * 34)));
    for (let i = 0; i <= count; i++) {
      const a = mix(from, to, i / count);
      const [x, yy] = [Math.cos(a) * rx * 0.985, y + Math.sin(a) * ry];
      g.bead(x, yy + 0.008, 0.007);
      g.drop(x, yy + 0.012, 0.026, long * (i % 2 ? 0.72 : 1));
    }
  };
  if (fringe > 0) {
    around(0.12, Math.PI - 0.12, fringe);
    g.flush(0.32);
  }
  const [lit, shade] = g.tones;
  p.form(shade, (c) => c.ellipse(0, y, rx, ry, 0, 0, TAU));
  // Cut like a star below
  const { ctx } = p;
  ctx.fillStyle = lit;
  ctx.beginPath();
  for (let k = 0; k < 16; k++) {
    ctx.moveTo(0, y);
    ctx.lineTo(Math.cos((k / 16) * TAU) * rx * 0.94, y + Math.sin((k / 16) * TAU) * ry * 0.9);
    ctx.lineTo(Math.cos(((k + 0.5) / 16) * TAU) * rx * 0.94, y + Math.sin(((k + 0.5) / 16) * TAU) * ry * 0.9);
  }
  ctx.fill();
  p.form(metal, (c) => {
    c.ellipse(0, y, rx, ry, 0, Math.PI, TAU);
    c.lineTo(rx, y - high);
    c.ellipse(0, y - high, rx, ry, 0, 0, Math.PI, true);
    c.closePath();
  });
  p.stroke(light(kit.look, metal, 0.4), 0.007, (c) => c.ellipse(0, y - high * 0.62, rx * 0.985, ry, 0, Math.PI * 1.03, Math.PI * 1.97));
  if (fringe > 0) {
    around(Math.PI + 0.02, TAU - 0.02, fringe);
    g.flush();
  }
};
const hang = ({ p, kit, metal }: Rig, y: number, sleeve: string) => {
  p.limb(sleeve, [[0, 0.02], [0.004, y * 0.4], [-0.003, y * 0.75], [0, y]], [0.022, 0.014, 0.019, 0.012]);
  for (let k = 1; k * 0.035 < y; k++) p.line(deep(kit.look, sleeve, 0.35), 0.005, [-0.016, k * 0.035], [0.016, k * 0.035 + 0.01]);
  p.ball(metal, 0, y, 0.024);
};
/** A row of beads that hangs through between two points */
const swag = (g: Glass, a: Dot, b: Dot, sag: number, r: number, drop = 0) => {
  g.thread((t) => [mix(a[0], b[0], t), mix(a[1], b[1], t) + 4 * sag * t * (1 - t)], Math.hypot(b[0] - a[0], b[1] - a[1]) + sag * 1.4, r);
  if (drop) g.drop((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + sag + 0.006, drop * 0.42, drop);
};
/** Bowls and buttons of glass, one below the other */
const column = ({ p, g }: Rig, parts: readonly (readonly [number, number, number])[]) => {
  const [lit, shade] = g.tones;
  for (const [y, w, h] of parts) {
    p.form(lit, (c) => {
      c.moveTo(-w * 0.5, y);
      c.bezierCurveTo(-w * 1.2, y + h * 0.5, -w, y + h, 0, y + h);
      c.bezierCurveTo(w, y + h, w * 1.2, y + h * 0.5, w * 0.5, y);
      c.closePath();
    });
    p.facet(shade, [w * 0.5, y + 0.004], [w * 0.86, y + h * 0.42], [w * 0.6, y + h * 0.84], [w * 0.14, y + h * 0.96], [w * 0.2, y + 0.004]);
    p.facet(p.look.pale, [-w * 0.36, y + h * 0.16], [-w * 0.62, y + h * 0.5], [-w * 0.44, y + h * 0.7]);
  }
};
const S_ARM = (x: number, y0: number, y1: number): Dot[] => [[0, y0], [x * 0.3, y0 + 0.075], [x * 0.66, y0 + 0.07], [x * 0.95, y0 + 0.0], [x, y1 + 0.03]];

const DESIGNS: readonly ((rig: Rig) => void)[] = [
  (rig) => { // The great wheel: everybody waltzes
    const { p, kit, g, more, metal, tone, guest } = rig;
    hang(rig, 0.13, tone);
    const [top, y, rx] = [0.17, 0.64, 0.45];
    const rope = (a: number) => (t: number): Dot => [mix(Math.cos(a) * 0.08, Math.cos(a) * rx * 0.97, t ** 1.5), mix(top, y - 0.035 + Math.sin(a) * rx * 0.15, t)];
    for (const a of [0.5, 1.1, Math.PI - 1.1, Math.PI - 0.5]) g.thread(rope(a), 0.56, 0.008);
    g.flush(0.3);
    for (const x of [-0.26, 0.27]) guest(waltz, x, y - 0.03 - rimAt(x, rx), { mirror: x > 0 });
    guest(lady, 0.03, y - 0.035 - rimAt(0.03, rx));
    for (const x of [-0.42, -0.115, 0.13, 0.42]) candle(rig, x, y - 0.045 - rimAt(x, rx));
    plate(rig, y, rx, 0.09 + more * 0.03);
    for (const a of [Math.PI + 0.02, TAU - 0.02]) g.thread(rope(a), 0.6, 0.011);
    g.flush();
    guest(slider, ...rope(TAU - 0.02)(0.42), { turn: 0.5 });
    plate(rig, top, 0.09, 0.05, 0.2, 0.03);
    // Basket below
    for (let k = 0; k <= 8; k++) {
      const x = -0.26 + k * 0.065;
      g.thread((t) => [x * (1 - t ** 2.4), y + 0.07 + rimAt(x, 0.3, 0.12) + t * (0.27 - rimAt(x, 0.3, 0.12))], 0.3, 0.009);
    }
    g.flush();
    p.ball(metal, 0, 0.99, 0.03, 0.022);
    g.drop(0, 1.0, 0.05, 0.1);
    g.flush();
    p.ball(kit.gold, 0, 0.15, 0.02);
  },
  (rig) => { // Many arms, and a quartet in the crown
    const { p, g, more, metal, tone, guest } = rig;
    hang(rig, 0.1, tone);
    for (const s of [-1, 1]) g.thread((t) => [s * mix(0.01, 0.25, t ** 1.6), mix(0.1, 0.34, t)], 0.34, 0.007);
    g.flush(0.2);
    for (const x of [-0.19, -0.07, 0.065]) guest(violin, x, 0.335 - rimAt(x, 0.26), { size: 0.84, mirror: x > 0 });
    guest(cello, 0.185, 0.335 - rimAt(0.185, 0.26), { size: 0.88, mirror: true });
    plate(rig, 0.38, 0.26, 0.06 + more * 0.02, 0.15, 0.045);
    column(rig, [[0.4, 0.035, 0.1], [0.5, 0.06, 0.08], [0.58, 0.035, 0.1]]);
    const cups: Dot[] = [[-0.45, 0.6], [-0.28, 0.67], [0.28, 0.67], [0.45, 0.6]];
    for (const [x, y] of cups) p.limb(metal, S_ARM(x, 0.66, y), [0.016, 0.014, 0.012, 0.011, 0.01]);
    for (const s of [-1, 1]) {
      swag(g, [s * 0.05, 0.5], [s * 0.28, 0.66], 0.07 * more, 0.0085, 0.05);
      swag(g, [s * 0.28, 0.69], [s * 0.45, 0.62], 0.08 * more, 0.0085, 0.05);
      swag(g, [s * 0.02, 0.8], [s * 0.28, 0.7], 0.1 * more, 0.0085, 0.06);
      swag(g, [s * 0.02, 0.86], [s * 0.45, 0.63], 0.12 * more, 0.0085, 0.06);
    }
    for (const cup of cups) candle(rig, ...cup);
    g.flush();
    column(rig, [[0.68, 0.09, 0.09], [0.77, 0.05, 0.05], [0.82, 0.11, 0.11], [0.93, 0.04, 0.05]]);
    g.drop(0, 0.97, 0.05, 0.1);
    for (const x of [-0.08, -0.04, 0.04, 0.08]) g.drop(x, 0.92 - Math.abs(x) * 0.4, 0.024, 0.06);
    g.flush();
    guest(swinger, -0.375, 0.85, { size: 0.86 });
    guest(lighter, 0.145, 0.715, { size: 0.86 });
  },
  (rig) => { // A cake of three tiers
    const { p, g, more, metal, tone, guest } = rig;
    hang(rig, 0.12, tone);
    p.ball(metal, 0, 0.14, 0.03, 0.02);
    const tiers = [[0.33, 0.16], [0.6, 0.31], [0.86, 0.45]] as const;
    for (const s of [-1, 1]) for (const [k, [y, rx]] of tiers.entries()) {
      const [y0, r0] = k ? tiers[k - 1] : [0.15, 0.03];
      g.thread((t) => [s * mix(r0, rx * 0.98, t), mix(y0, y - 0.03, t)], Math.hypot(rx - r0, y - y0), 0.008);
    }
    g.flush();
    guest(conductor, -0.02, 0.3 - rimAt(0, 0.16), { size: 0.96 });
    plate(rig, 0.33, 0.16, 0.05 + more * 0.03);
    guest(waltz, -0.17, 0.57 - rimAt(-0.17, 0.31));
    guest(waiter, 0.12, 0.57 - rimAt(0.12, 0.31));
    candle(rig, 0.0, 0.56 - rimAt(0, 0.31));
    candle(rig, 0.27, 0.56 - rimAt(0.27, 0.31));
    plate(rig, 0.6, 0.31, 0.06 + more * 0.03);
    guest(bowing, -0.29, 0.83 - rimAt(-0.29, 0.45));
    guest(waltz, 0.25, 0.83 - rimAt(0.25, 0.45));
    guest(polisher, -0.04, 0.83 - rimAt(-0.04, 0.45), { size: 0.92 });
    for (const x of [-0.42, -0.13, 0.11, 0.42]) candle(rig, x, 0.82 - rimAt(x, 0.45));
    plate(rig, 0.86, 0.45, 0.09 + more * 0.05);
    g.drop(0, 0.94, 0.06, 0.12);
    g.flush();
  },
  (rig) => { // A globe of hoops with a floor in the middle
    const { p, g, more, metal, tone, guest } = rig;
    hang(rig, 0.16, tone);
    const [y, r] = [0.58, 0.39];
    for (const rx of [0.94, 0.5]) p.stroke(deep(p.look, metal, 0.3), 0.012, (c) => c.ellipse(0, y, r * rx, r, 0, 0, TAU));
    // A small chandelier in the big one
    column(rig, [[0.21, 0.03, 0.07], [0.28, 0.045, 0.05]]);
    for (const s of [-1, 1]) {
      p.limb(metal, [[0, 0.3], [s * 0.07, 0.35], [s * 0.13, 0.3]], [0.01, 0.009, 0.008]);
      candle(rig, s * 0.13, 0.3, 0.05);
      swag(g, [0, 0.32], [s * 0.12, 0.31], 0.06, 0.007, 0.04);
    }
    g.flush();
    guest(waltz, -0.19, 0.6 - rimAt(-0.19, r));
    guest(waltz, 0.1, 0.6 - rimAt(0.1, r), { mirror: true });
    guest(waiter, 0.3, 0.6 - rimAt(0.3, r), { mirror: true });
    plate(rig, 0.63, r, 0.06 + more * 0.04, 0.13, 0.03);
    for (const s of [-1, 1]) for (const k of [0, 1]) g.thread((t) => [s * (0.33 - k * 0.15) * Math.cos(t * 1.5), 0.68 + Math.sin(t * 1.57) * 0.27], 0.34, 0.0085);
    g.flush();
    p.form(metal, (c) => {
      c.ellipse(0, y, r + 0.014, r + 0.014, 0, 0, TAU);
      c.moveTo(r - 0.012, y);
      c.ellipse(0, y, r - 0.012, r - 0.012, 0, TAU, 0, true);
    });
    for (let k = 0; k < 12; k++) {
      const [x, yy] = polar(r, (k / 12) * TAU + 0.26, 0, y);
      p.ball(g.tones[0], x, yy, 0.017);
      if (Math.sin((k / 12) * TAU + 0.26) > 0) g.drop(x, yy + 0.015, 0.028, 0.07);
    }
    g.drop(0, 0.985, 0.05, 0.09);
    g.flush();
    guest(slider, 0.28, 0.33, { turn: 0.75, size: 0.94 });
    guest(lady, -0.155, 0.225, { turn: -0.36, size: 0.94, mirror: true });
  },
  (rig) => { // A bouquet of blown glass
    const { p, kit, g, tone, guest } = rig;
    hang(rig, 0.18, tone);
    const green = kit.green;
    const leaf = (x: number, y: number, long: number, a: number) => p.at(x, y, long, (q) => {
      q.form(green, (c) => {
        c.moveTo(0, 0);
        c.quadraticCurveTo(0.45, -0.34, 1, 0);
        c.quadraticCurveTo(0.45, 0.34, 0, 0);
      });
      q.line(light(kit.look, green, 0.45), 0.04, [0.08, 0], [0.9, 0]);
    }, a, false, 0.04);
    for (const [x, y, long, a] of [[-0.02, 0.3, 0.2, -2.5], [0.02, 0.3, 0.2, -0.64], [-0.04, 0.42, 0.27, -2.9], [0.04, 0.42, 0.27, -0.24], [-0.02, 0.8, 0.24, 2.7], [0.02, 0.8, 0.24, 0.44]]) leaf(x, y, long, a);
    column(rig, [[0.2, 0.03, 0.12], [0.32, 0.06, 0.1], [0.42, 0.04, 0.14]]);
    const cups: [number, number, number][] = [[-0.44, 0.5, 0], [-0.25, 0.4, 1], [0.25, 0.4, 2], [0.44, 0.5, 3], [-0.33, 0.7, 4], [0.33, 0.7, 5]];
    for (const [x, y] of cups) p.limb(g.tones[0], [[0, 0.62], [x * 0.4, 0.72 + (y - 0.5) * 0.4], [x * 0.92, y + 0.14], [x, y + 0.03]], [0.02, 0.018, 0.015, 0.012]);
    guest(lady, -0.13, 0.62, { size: 0.9 });
    guest(violin, 0.12, 0.62, { size: 0.9, mirror: true });
    for (const s of [-1, 1]) for (const k of [0, 1, 2, 3, 4]) g.drop(s * (0.09 + k * 0.045), 0.725 - k * 0.012, 0.026, 0.07);
    g.flush();
    // Tulips with a light in them
    for (const [x, y, k] of cups) {
      const petal = kit.gowns[wrap(k + rig.n, kit.gowns.length)];
      p.disc(withAlpha(kit.glow, 0.2), x, y - 0.07, 0.12);
      p.form(deep(kit.look, petal, 0.2), (c) => c.ellipse(x, y - 0.09, 0.066, 0.02, 0, 0, TAU));
      flame(p, kit, x, y - 0.06, 0.045);
      p.form(petal, (c) => {
        c.moveTo(x, y + 0.03);
        c.bezierCurveTo(x - 0.07, y + 0.02, x - 0.06, y - 0.05, x - 0.075, y - 0.11);
        c.quadraticCurveTo(x - 0.05, y - 0.075, x - 0.025, y - 0.06);
        c.quadraticCurveTo(x, y - 0.1, x + 0.025, y - 0.06);
        c.quadraticCurveTo(x + 0.05, y - 0.075, x + 0.075, y - 0.11);
        c.bezierCurveTo(x + 0.06, y - 0.05, x + 0.07, y + 0.02, x, y + 0.03);
      });
      p.curve(light(kit.look, petal, 0.5), 0.008, [[x - 0.045, y - 0.05], [x - 0.036, y - 0.01], [x - 0.014, y + 0.012]]);
    }
    column(rig, [[0.6, 0.1, 0.09], [0.69, 0.05, 0.05], [0.74, 0.09, 0.11], [0.85, 0.035, 0.05]]);
    for (const [k, [x, y]] of ([[-0.12, 0.66], [0.13, 0.68], [0, 0.76]] as const).entries()) {
      const petal = kit.gowns[wrap(k * 2 + 1 + rig.n, kit.gowns.length)];
      for (let j = 0; j < 6; j++) p.ball(petal, ...polar(0.036, j * 1.047 + k, x, y), 0.026);
      p.ball(kit.gold, x, y, 0.02);
    }
    g.drop(0, 0.9, 0.05, 0.12);
    g.flush();
    guest(swinger, 0.2, 0.945, { size: 0.84 });
    guest(parasol, -0.27, 1.02, { size: 0.86 });
    guest(slider, 0.335, 0.43, { size: 0.8, turn: 0.36 });
  },
  (rig) => { // A slide of ice from the crown to the last drop
    const { p, kit, g, more, metal, tone, guest } = rig;
    hang(rig, 0.12, tone);
    const [y0, y1] = [0.2, 0.96];
    const TURNS = 3.5;
    const at = (t: number): [number, number, number] => {
      const a = t * TURNS * TAU + 0.4;
      const r = mix(0.2, 0.44, Math.sin(Math.min(1, t * 1.25) * 1.57)) * (t > 0.8 ? 1 - (t - 0.8) * 1.2 : 1);
      return [Math.cos(a) * r, mix(y0, y1 - 0.1, t) + Math.sin(a) * r * 0.16, Math.sin(a)];
    };
    const part = (front: boolean) => {
      const steps = 150;
      const [lit, shade] = g.tones;
      const runs: Dot[][] = [];
      let run: Dot[] = [];
      for (let i = 0; i <= steps; i++) {
        const [x, y, z] = at(i / steps);
        if (z < 0 === front) run.push([x, y]);
        else if (run.length > 0) {
          runs.push(run);
          run = [];
        }
      }
      if (run.length > 1) runs.push(run);
      for (const list of runs) {
        if (list.length < 2) continue;
        // Drops below the slide
        for (let i = 0; i < list.length; i += more > 0.6 ? 1 : 2) g.drop(list[i][0], list[i][1] + 0.01, 0.022, (i % 2 ? 0.055 : 0.08) * (0.6 + more * 0.5));
        g.flush(front ? 0 : 0.34);
        p.stroke(deep(kit.look, shade, 0.6), 0.046, (c) => list.forEach((dot, i) => (i ? c.lineTo(...dot) : c.moveTo(...dot))));
        p.stroke(front ? shade : deep(kit.look, shade, 0.25), 0.034, (c) => list.forEach((dot, i) => (i ? c.lineTo(...dot) : c.moveTo(...dot))));
        p.stroke(front ? lit : deep(kit.look, lit, 0.3), 0.014, (c) => list.forEach(([x, y], i) => (i ? c.lineTo(x, y - 0.008) : c.moveTo(x, y - 0.008))));
      }
    };
    part(false);
    p.limb(metal, [[0, 0.12], [0, 0.95]], [0.012, 0.012]);
    column(rig, [[0.14, 0.04, 0.07], [0.42, 0.04, 0.08], [0.68, 0.045, 0.08], [0.93, 0.05, 0.06]]);
    part(true);
    for (const t of [0.07, 0.35, 0.92]) {
      const [x, y] = at(t);
      candle(rig, x, y - 0.015, 0.06);
    }
    g.drop(0, 0.97, 0.05, 0.1);
    g.flush();
    // One after the other, on their tails
    const seat = (t: number, act: Act, size = 0.86) => {
      const [[x, y], [x2, y2]] = [at(t), at(t + 0.012)];
      guest(act, x, y + 0.0, { size, mirror: x2 < x, turn: Math.atan2(y2 - y, Math.abs(x2 - x)) * (x2 < x ? -1 : 1) });
    };
    seat(0.185, coaster);
    seat(0.45, coaster);
    seat(0.51, coaster);
    seat(0.735, coaster);
    seat(0.8, coaster);
    guest(parasol, 0.33, 0.33, { size: 0.86 });
  },
  (rig) => { // A bag and a tent of drops, with one big ring
    const { p, kit, g, more, metal, tone, guest } = rig;
    hang(rig, 0.12, tone);
    const [top, y, rx] = [0.22, 0.62, 0.42];
    guest(violin, 0, top - 0.055, { size: 0.8 });
    const side = (x: number, t: number): Dot => [x * mix(0.26, 1, t ** 1.9), mix(top, y - 0.04, t)];
    const count = 7 + Math.round(more * 6);
    for (let k = 0; k <= count; k++) {
      const x = Math.cos((k / count) * Math.PI) * rx * 0.97;
      g.thread((t) => {
        const [sx, sy] = side(x, t);
        return [sx, sy - rimAt(x, rx) * t];
      }, 0.5, 0.0095);
    }
    g.flush();
    plate(rig, top, 0.12, 0.05, 0.2, 0.04);
    guest(slider, ...side(rx, 0.55), { size: 0.92, turn: 0.55 });
    guest(slider, ...side(-rx, 0.7), { size: 0.92, turn: -0.5, mirror: true });
    for (const x of [-0.38, -0.2, 0, 0.2, 0.38]) candle(rig, x, y - 0.03 - rimAt(x, rx));
    plate(rig, y, rx, 0, 0.15, 0.06);
    for (let k = 0; k < 9; k++) {
      const a = Math.PI + ((k + 0.5) / 9) * Math.PI;
      p.ball(k % 2 ? kit.red : g.tones[0], Math.cos(a) * rx * 0.97, y - 0.03 + Math.sin(a) * rx * 0.15, 0.016, 0.02);
    }
    for (let ring = 0; ring < 4; ring++) {
      const [r, yy] = [mix(0.4, 0.1, ring / 3.4), y + 0.02 + ring * 0.085];
      const n = Math.max(5, Math.round(r * (16 + more * 32)));
      for (let k = 0; k <= n; k++) {
        const a = Math.PI - (k / n) * Math.PI;
        g.drop(Math.cos(a) * r, yy + Math.sin(a) * r * 0.1, 0.034, 0.13);
      }
      g.flush();
    }
    p.ball(metal, 0, 0.965, 0.03, 0.02);
    g.drop(0, 0.975, 0.05, 0.1);
    g.flush();
    guest(swinger, 0.33, 0.96, { size: 0.86 });
    guest(polisher, -0.36, 0.99, { size: 0.8 });
  },
];
/** Sits and slides with the hands in the air */
const coaster: Act = (p, kit, n) => {
  const who = mouseOf(kit, n, n % 2 === 1);
  p.at(0, 0.18, 1, (q) => mouse(q, kit, who, { swing: 0.18, feet: [[0.32, -0.16], [0.36, -0.22]], hands: [[-0.3, -0.84], [0.32, -0.88]], mood: 'song' }), -0.2);
};

// ── Far below ─────────

function cat(p: Pen, kit: Kit, fur: string, cloth: string, x: number, y: number, size: number, act: number, mirror = false) {
  const { look, pink, gold } = kit;
  const line = deep(look, fur, 0.85);
  p.at(x, y, size, (q) => {
    q.limb(fur, [[-0.2, -0.06], [-0.46, -0.08], [-0.54, -0.34], [-0.44, -0.5]], [0.05, 0.05, 0.045, 0.03]);
    q.blob(cloth, [[-0.14, -0.6], [-0.26, -0.2], [-0.22, 0], [0.22, 0], [0.26, -0.2], [0.14, -0.6]]);
    q.poly(look.pale, [[-0.07, -0.58], [0.07, -0.58], [0, -0.26]]);
    for (const s of [-1, 1]) q.poly(gold, [[0, -0.54], [s * 0.1, -0.6], [s * 0.1, -0.48]]);
    // Looks up
    q.at(0, -0.76, 1, (h) => {
      for (const s of [-1, 1]) {
        h.poly(fur, [[s * 0.05, -0.17], [s * 0.2, -0.34], [s * 0.25, -0.05]]);
        h.facet(pink, [s * 0.12, -0.18], [s * 0.19, -0.27], [s * 0.21, -0.1]);
      }
      h.ball(fur, 0, 0, 0.26, 0.21);
      h.disc(light(look, fur, 0.6), 0, 0.05, 0.12, 0.085);
      h.disc(pink, 0, -0.01, 0.034, 0.026);
      for (const s of [-1, 1]) {
        h.arc(line, 0.024, s * 0.12, -0.05, 0.05, Math.PI * 1.1, Math.PI * 1.9);
        h.arc(line, 0.02, s * 0.035, 0.03, 0.036, 0.2, 2.9);
        for (const dy of [0.02, 0.07]) h.line(line, 0.012, [s * 0.15, dy + 0.02], [s * 0.34, dy]);
      }
    }, -0.1);
    if (act === 0) { // Applause
      for (const s of [-1, 1]) {
        q.limb(cloth, [[s * 0.16, -0.52], [s * 0.3, -0.36], [s * 0.05, -0.42]], [0.055, 0.05, 0.045]);
        q.ball(fur, s * 0.035, -0.44, 0.055, 0.07, s * 0.3);
        for (const a of [-0.5, 0, 0.5]) q.line(gold, 0.02, polar(0.44, a - (s < 0 ? Math.PI : 0), 0, -0.44), polar(0.52, a - (s < 0 ? Math.PI : 0), 0, -0.44));
      }
    } else if (act === 1) { // Opera glasses
      q.limb(cloth, [[0.16, -0.52], [0.34, -0.5], [0.3, -0.7]], [0.055, 0.05, 0.045]);
      q.limb(cloth, [[-0.16, -0.52], [-0.24, -0.34], [-0.06, -0.26]], [0.055, 0.05, 0.045]);
      q.line(gold, 0.026, [0.3, -0.68], [0.16, -0.8]);
      for (const s of [-1, 1]) q.ball(kit.dark, s * 0.11, -0.81, 0.07, 0.06);
      for (const s of [-1, 1]) q.disc(kit.glass[0][0], s * 0.11, -0.81, 0.045, 0.04);
      q.ball(fur, 0.31, -0.7, 0.055);
    } else { // A bunch of flowers for the first violin
      q.limb(cloth, [[-0.16, -0.52], [-0.24, -0.34], [0.1, -0.3]], [0.055, 0.05, 0.045]);
      q.limb(kit.green, [[0.1, -0.2], [0.16, -0.38]], [0.03, 0.05]);
      for (const [k, [fx, fy]] of ([[0.08, -0.46], [0.2, -0.5], [0.3, -0.42], [0.18, -0.38]] as const).entries()) q.ball(kit.gowns[wrap(k, kit.gowns.length)], fx, fy, 0.065);
      q.ball(fur, 0.11, -0.29, 0.055);
    }
  }, 0, mirror, 0.028);
}

// scheme-mode: semantic — bg tints ceiling and wall, foregrounds make glass, gowns and velvet
export const chandelierMiceBalls: PatternGenerator = {
  name: 'chandelier-mice-balls',
  displayName: 'Chandelier Mice Balls',
  description:
    'Mice hold their winter ball on the chandeliers of an opera house: they waltz on rings of cut glass, slide down strings of drops, light candles from a ladder and play in the crown, while a cat applauds far below.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const chandelierSize = getParam(options, paramDefs, 'chandelierSize');
    const crystal = getParam(options, paramDefs, 'crystal');
    const guests = getParam(options, paramDefs, 'guests');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.62, 150) * chandelierSize;
    const [slideX, slideY, firstDesign, firstTone, firstWall, firstCat] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.007);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const base = brights[0];
    const hued = (hue: number, level: number) => (single ? toned(look, base, level) : near(look, hue, level));
    const gold = hued(44, 0.74);
    const wallHue = [345, 160, 262, 210][Math.floor(firstWall * 4)];
    const wall = hued(wallHue, night ? 0.13 : 0.24);
    const gowns = single ? [0.84, 0.56, 0.7, 0.44].map((level) => toned(look, base, level)) : brights.map((color, i) => toned(look, color, [0.66, 0.56, 0.72, 0.6][i % 4]));
    const kit: Kit = {
      look,
      line: lerpColor(ink, base, 0.06),
      gold,
      dark: lerpColor(ink, base, 0.14),
      red: hued(4, 0.52),
      pink: hued(355, 0.76),
      green: hued(140, 0.56),
      wood: hued(24, 0.46),
      cheese: hued(48, 0.84),
      glow: hued(46, 0.86),
      furs: single ? [0.76, 0.9, 0.62].map((level) => toned(look, base, level)) : [lerpColor(ink, pale, 0.66), lerpColor(pale, hued(30, 0.6), 0.34), lerpColor(ink, hued(26, 0.7), 0.74), lerpColor(pale, ink, 0.1)],
      gowns,
      coats: single ? [0.2, 0.34, 0.5].map((level) => toned(look, base, level)) : brights.map((color, i) => toned(look, color, [0.4, 0.34, 0.46][i % 3])),
      glass: single
        ? [[toned(look, base, 0.92), toned(look, base, 0.66)], [toned(look, base, 0.84), toned(look, base, 0.54)]]
        : [[lerpColor(pale, hued(205, 0.76), 0.3), hued(210, 0.62)], [lerpColor(pale, hued(340, 0.72), 0.42), hued(338, 0.6)], [lerpColor(pale, hued(160, 0.74), 0.4), hued(165, 0.58)], [lerpColor(pale, gold, 0.36), hued(38, 0.62)]],
    };

    const [STEP, DOWN] = [1.07, 1.5];
    const plaster = night ? lerpColor(wall, hued(wallHue, 0.4), 0.6) : lerpColor(pale, hued(wallHue, 0.6), 0.22);
    const floorTone = hued(28, night ? 0.32 : 0.48);
    const offY = -0.8 + (slideY - 0.5) * 0.1;
    for (let row = Math.floor((-halfY - offY) / DOWN); offY + row * DOWN < halfY; row++) {
      const top = offY + row * DOWN;
      const [cornice, floor] = [top + 0.17, top + 1.29];
      const offX = (slideX + row * 0.5) * STEP * 1.0;
      const [first, last] = [Math.floor((-halfX - offX) / STEP) - 1, Math.ceil((halfX - offX) / STEP) + 1];
      const across = (y: number, h: number, tone: string) => pen.flat(tone, -halfX - 0.1, y, halfX * 2 + 0.2, h);

      // Wall with panels and tall windows
      across(cornice, floor - cornice + 0.01, wall);
      for (let column = first; column <= last; column++) {
        const x = offX + (column + 0.5) * STEP;
        if (Math.abs(x) > halfX + 0.7) continue;
        const sky = night ? lerpColor(wall, ink, 0.5) : lerpColor(wall, ink, 0.42);
        const [w, up, sill] = [0.15, cornice + 0.2, floor - 0.12];
        pen.form(deep(look, gold, 0.42), (c) => c.roundRect(x - w - 0.02, up - 0.02, w * 2 + 0.04, sill - up + 0.04, [w, w, 0.01, 0.01]));
        pen.flat(sky, x - w, up, w * 2, sill - up, [w * 0.94, w * 0.94, 0, 0]);
        // It snows outside
        ctx.fillStyle = lerpColor(sky, pale, 0.6);
        ctx.beginPath();
        for (let k = 0; k < 22; k++) {
          const [sx, sy] = [x - w * 0.86 + ((k * 0.618) % 1) * w * 1.72, mix(up + 0.05, sill - 0.03, (k + 0.5) / 22)];
          ctx.moveTo(sx + 0.006, sy);
          ctx.arc(sx, sy, 0.004 + (k % 3) * 0.002, 0, TAU);
        }
        ctx.fill();
        const bar = deep(look, gold, 0.42);
        pen.line(bar, 0.01, [x, up], [x, sill]);
        for (const t of [0.26, 0.5, 0.74]) pen.line(bar, 0.008, [x - w, mix(up, sill, t)], [x + w, mix(up, sill, t)]);
        // Curtains
        const velvet = single ? toned(look, base, 0.36) : distinct(wall, [hued(350, 0.32), hued(260, 0.36), hued(160, 0.34)], 50);
        for (const s of [-1, 1]) {
          pen.form(velvet, (c) => {
            c.moveTo(x + s * 0.02, up - 0.03);
            c.quadraticCurveTo(x + s * 0.06, up + 0.42, x + s * (w + 0.01), up + 0.56);
            c.quadraticCurveTo(x + s * (w - 0.03), up + 0.7, x + s * (w - 0.03), sill + 0.05);
            c.lineTo(x + s * (w + 0.06), sill + 0.05);
            c.lineTo(x + s * (w + 0.06), up - 0.03);
            c.closePath();
          });
          pen.curve(deep(look, velvet, 0.3), 0.008, [[x + s * 0.08, up], [x + s * 0.12, up + 0.36], [x + s * (w + 0.03), up + 0.52]]);
          pen.line(gold, 0.018, [x + s * (w - 0.012), up + 0.56], [x + s * (w + 0.06), up + 0.54]);
        }
        pen.form(velvet, (c) => {
          c.moveTo(x - w - 0.07, up - 0.05);
          c.lineTo(x + w + 0.07, up - 0.05);
          c.lineTo(x + w + 0.07, up + 0.05);
          for (let k = 0; k < 4; k++) c.quadraticCurveTo(x + w + 0.07 - (k + 0.5) * 0.11, up + 0.13, x + w + 0.07 - (k + 1) * 0.11, up + 0.05);
          c.closePath();
        });
      }
      // Wainscot
      across(floor - 0.07, 0.08, deep(look, wall, 0.24));
      across(floor - 0.074, 0.012, deep(look, gold, 0.3));

      // Floor of the hall, far below, with the lights in its polish
      across(floor, top + DOWN - floor + 0.01, floorTone);
      ctx.strokeStyle = deep(look, floorTone, 0.2);
      ctx.lineWidth = 0.007;
      ctx.beginPath();
      for (let i = Math.floor((-halfX - offX) / 0.14) - 2; i * 0.14 + offX < halfX + 0.3; i++) for (const s of [-1, 1]) {
        ctx.moveTo(offX + i * 0.14, floor);
        ctx.lineTo(offX + i * 0.14 + s * 0.2, top + DOWN);
      }
      ctx.stroke();

      // Ceiling, seen from below
      across(top, 0.175, plaster);
      for (let column = first; column <= last; column++) {
        const x = offX + column * STEP;
        if (Math.abs(x) > halfX + 0.8) continue;
        const mid = top + 0.085;
        // Soft rings of light
        for (const [k, rx] of [0.5, 0.38, 0.27].entries()) pen.disc(withAlpha(night ? kit.glow : lerpColor(pale, kit.glow, 0.4), night ? 0.1 + k * 0.03 : 0.42), x, mid, rx, rx * 0.17);
        const stucco = lerpColor(plaster, night ? ink : hued(wallHue, 0.5), 0.3);
        pen.stroke(stucco, 0.008, (c) => {
          c.ellipse(x, mid, 0.44, 0.072, 0, 0, TAU);
          c.moveTo(x + 0.2, mid);
          c.ellipse(x, mid, 0.2, 0.036, 0, 0, TAU);
        });
        for (let k = 0; k < 16; k++) {
          const a = ((k + 0.5) / 16) * TAU;
          pen.disc(stucco, x + Math.cos(a) * 0.32, mid + Math.sin(a) * 0.054, 0.045, 0.011, Math.atan2(Math.sin(a) * 0.17, Math.cos(a)));
        }
        pen.ball(gold, x, mid, 0.07, 0.016);
        // Light on the wall and on the floor
        for (const r of [0.62, 0.47, 0.32]) pen.disc(withAlpha(kit.glow, night ? 0.055 : 0.075), x, top + 0.72, r, r * 0.98);
        for (const r of [0.4, 0.26]) pen.disc(withAlpha(kit.glow, 0.2), x, floor + 0.11, r, r * 0.16);
      }
      // Cornice
      across(cornice, 0.045, lerpColor(plaster, gold, 0.35));
      ctx.fillStyle = deep(look, plaster, night ? 0.4 : 0.34);
      for (let i = Math.floor((-halfX - offX) / 0.042) - 1; i * 0.042 + offX < halfX + 0.1; i++) ctx.fillRect(offX + i * 0.042, cornice + 0.02, 0.02, 0.022);
      across(cornice + 0.043, 0.01, gold);
      across(cornice - 0.004, 0.006, deep(look, gold, 0.3));
      across(top + DOWN - 0.03, 0.03, deep(look, gold, 0.24));
      across(top + DOWN - 0.03, 0.007, light(look, gold, 0.3));

      // Spectators
      for (let column = first; column <= last; column++) {
        const x = offX + (column + 0.5) * STEP;
        const serial = column + row * 2 + Math.floor(firstCat * 6);
        const furs = [hued(26, 0.62), lerpColor(ink, pale, 0.3), lerpColor(pale, gold, 0.3), lerpColor(ink, pale, 0.58)];
        if (Math.abs(x) > halfX + 0.4 || floor > halfY || top + DOWN < -halfY) continue;
        pen.disc(withAlpha(kit.dark, 0.25), x, floor + 0.125, 0.13, 0.02);
        cat(pen, kit, furs[wrap(serial, 4)], kit.coats[wrap(serial * 2 + 1, kit.coats.length)], x - 0.03, floor + 0.125, 0.22, wrap(serial, 3), wrap(serial, 2) === 1);
        if (wrap(serial, 3) !== 1) cat(pen, kit, furs[wrap(serial + 1, 4)], gowns[wrap(serial, gowns.length)], x + (wrap(serial, 2) ? -0.2 : 0.16), floor + 0.14, 0.145, wrap(serial, 3) ? 0 : 2);
      }

      for (let column = first; column <= last; column++) {
        const x = offX + column * STEP;
        if (Math.abs(x) > halfX + 0.62 || top + 0.08 > halfY || top + 1.25 < -halfY) continue;
        const own = rolls(placeAt(0, row, column), 10);
        const serial = column + row * 4 + Math.floor(firstDesign * DESIGNS.length);
        const design = wrap(serial, DESIGNS.length);
        pen.at(x, top + 0.085, 1, (p) => {
          let seat = 0;
          const rig: Rig = {
            p,
            kit,
            g: new Glass(p, kit.glass[wrap(serial + Math.floor(firstTone * 4), kit.glass.length)]),
            more: crystal,
            metal: gold,
            tone: gowns[wrap(serial, gowns.length)],
            n: serial,
            guest(act, gx, gy, { size = 1, mirror = false, turn = 0 } = {}) {
              const k = seat++;
              if (own[k] < guests) p.at(gx, gy, TALL * size, (q) => act(q, kit, serial * 3 + k * 2 + Math.floor(k / 3)), turn, mirror, 0.026);
            },
          };
          DESIGNS[design](rig);
        });
      }
    }
    ctx.restore();
  },
};
