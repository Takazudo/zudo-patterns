import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'mushroomSize', label: 'Mushroom Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'glow', label: 'Glow', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'dancers', label: 'Dancers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37', '#b5764e'] : tones([0.98, 0.72, 0.86, 0.6, 0.92]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e', '#cfc6ba'] : tones([0.1, 0.32, 0.03, 0.42, 0.8]),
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
    /** Everything in this one colour, for shadows and lit edges */
    readonly ghost?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, ghost } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, ghost));
    ctx.restore();
  }
  /** The same place, but everything in one colour */
  shade(color: string, draw: (pen: Pen) => void) {
    draw(new Pen(this.ctx, this.look, this.pixel, this.rim, color));
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, ghost } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = ghost ?? edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = ghost ?? color;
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
    const { ctx, look, pixel, ghost } = this;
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
    if (rim > 0) paint(ghost ?? deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    if (!ghost || rim <= 0) paint(ghost ?? color, 0);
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
    ctx.strokeStyle = this.ghost ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
  /** Ornament inside an outline */
  clip(trace: (ctx: Ctx) => void, draw: () => void) {
    if (this.ghost) return;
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

// ── Hats, for a head with a radius of one ─────────

const hatTop = (color: string, band: string) => (head: Pen) => {
  head.box(color, -0.74, -1.85, 1.48, 1.25, [0.12, 0.12, 0, 0]);
  head.flat(band, -0.7, -1, 1.4, 0.24);
  head.box(color, -1.3, -0.76, 2.6, 0.22, 0.11);
};

// ── Mushrooms ─────────

interface Lamp {
  cap: string;
  second: string;
  light: string;
  stem: string;
  /** Strength of the light, 0.3 to 1 */
  glow: number;
}

type CapKind = 'dome' | 'bell' | 'parasol' | 'cone' | 'veil';
const CAPS: readonly CapKind[] = ['dome', 'parasol', 'bell', 'veil', 'cone'];

/** The cap above its rim at y = 0, with half a width of one */
function traceCap(c: Ctx, kind: CapKind) {
  c.moveTo(-1, 0);
  if (kind === 'parasol') {
    c.bezierCurveTo(-0.92, -0.42, -0.4, -0.6, -0.16, -0.66);
    c.bezierCurveTo(-0.1, -0.86, 0.1, -0.86, 0.16, -0.66);
    c.bezierCurveTo(0.4, -0.6, 0.92, -0.42, 1, 0);
  } else if (kind === 'cone') {
    c.bezierCurveTo(-0.72, -0.36, -0.36, -0.7, -0.14, -1.22);
    c.bezierCurveTo(-0.08, -1.42, 0.2, -1.5, 0.34, -1.34);
    c.bezierCurveTo(0.2, -1.2, 0.24, -0.96, 0.34, -0.8);
    c.bezierCurveTo(0.5, -0.5, 0.8, -0.3, 1, 0);
  } else {
    const top = kind === 'bell' ? -1.62 : -1.24;
    const side = kind === 'bell' ? 0.74 : 1.06;
    c.bezierCurveTo(-side, top, side, top, 1, 0);
  }
  c.quadraticCurveTo(0.9, 0.1, 0, 0.16);
  c.quadraticCurveTo(-0.9, 0.1, -1, 0);
  c.closePath();
}

/** A mushroom as a lamp, seen from a little below: the light comes out between the ribs under its cap. */
function drawMushroom(pen: Pen, { cap, second, light: shine, stem }: Lamp, kind: CapKind, wide: number, high: number, own: readonly number[]) {
  const { look } = pen;
  const bend = (own[0] - 0.5) * 0.12 * wide;
  const thick = kind === 'bell' ? 0.13 : 0.17;
  const top: Dot = [0, -high];
  // Stem, lit from above
  const shaft = (c: Ctx) => {
    c.moveTo(-thick * wide * 0.8, -high);
    c.quadraticCurveTo(-thick * wide * 0.7 + bend, -high * 0.5, -thick * wide * 1.4, 0.02);
    c.quadraticCurveTo(0, 0.05, thick * wide * 1.4, 0.02);
    c.quadraticCurveTo(thick * wide * 0.7 + bend, -high * 0.5, thick * wide * 0.8, -high);
    c.closePath();
  };
  pen.at(top[0], top[1], wide, (p) => {
    p.form(cap, (c) => traceCap(c, kind), 0.022);
    p.clip((c) => traceCap(c, kind), () => {
      const high2 = kind === 'parasol' ? 0.66 : kind === 'cone' ? 1.2 : kind === 'bell' ? 1.22 : 0.94;
      // Bright ribs from the top to the rim
      for (let i = -3; i <= 3; i++) {
        const x = i / 3.5;
        p.stroke(lerpColor(cap, shine, 0.42), 0.035, (c) => {
          c.moveTo(kind === 'cone' ? 0.1 + x * 0.1 : x * 0.12, -high2 * 1.02);
          c.quadraticCurveTo(x * 1.12, -high2 * (kind === 'cone' ? 0.4 : 0.8), x * 1.06, 0.12);
        });
      }
      p.facet(withAlpha(look.ink, 0.2), [0.42, -1.8], [1.3, -1.8], [1.3, 0.3], [0.86, 0.3]);
      if (kind !== 'cone') for (const [x, y, r] of [[-0.62, -0.3, 0.13], [-0.24, -0.62, 0.15], [0.16, -0.26, 0.17], [0.5, -0.56, 0.11], [0.76, -0.2, 0.1], [-0.28, -0.14, 0.09]]) {
        const at = y * high2;
        const squeeze = Math.sqrt(1 - Math.min(0.94, Math.abs(x)) ** 2);
        p.disc(withAlpha(shine, 0.4), x, at, r * 1.4 * squeeze, r * 1.4);
        p.disc(shine, x, at, r * squeeze, r);
      }
      else for (const y of [-0.3, -0.62, -0.94]) p.curve(second, 0.09, [[-1, y + 0.1], [0, y + 0.16], [1, y + 0.02]]);
    });
    // Under the cap
    p.ball(shine, 0, 0.03, 0.95, 0.2, 0, 0.022);
    for (let i = 0; i < 18; i++) {
      const [x, y] = polar(1, (i / 18) * TAU + 0.17);
      p.line(lerpColor(shine, cap, 0.55), 0.022, [x * 0.24, 0.03 + y * 0.05], [x * 0.93, 0.03 + y * 0.185]);
    }
  });
  pen.form(stem, shaft, 0.012);
  pen.clip(shaft, () => {
    pen.facet(withAlpha(look.ink, 0.26), [thick * wide * 0.2, 0.1], [thick * wide * 0.1 + bend * 0.6, -high], [wide, -high], [wide, 0.1]);
    pen.facet(withAlpha(shine, 0.55), [-wide, -high], [wide, -high], [wide, -high * 0.8], [-wide, -high * 0.8]);
  });
  if (kind === 'dome' || kind === 'parasol') pen.form(lerpColor(stem, shine, 0.5), (c) => {
    const [y, w] = [-high * 0.72, thick * wide];
    c.moveTo(-w * 0.8 + bend * 0.4, y);
    c.quadraticCurveTo(-w * 1.1, y + w * 0.4, -w * 1.7, y + w * 0.8);
    c.quadraticCurveTo(-w * 0.6, y + w * 1.4, 0, y + w * 0.9);
    c.quadraticCurveTo(w * 0.8, y + w * 1.4, w * 1.7, y + w * 0.7);
    c.quadraticCurveTo(w * 1.1, y + w * 0.4, w * 0.8 + bend * 0.4, y);
    c.closePath();
  }, 0.012);
  if (kind === 'veil') pen.at(0, -high, wide, (p) => {
    // A net that hangs from the cap
    const net = (c: Ctx) => {
      c.moveTo(-0.5, 0.1);
      c.quadraticCurveTo(-0.62, 0.5, -0.96, 0.92);
      for (let i = 0; i < 6; i++) c.quadraticCurveTo(-0.8 + i * 0.32, 1.12, -0.64 + i * 0.32, 0.96);
      c.quadraticCurveTo(0.62, 0.5, 0.5, 0.1);
      c.closePath();
    };
    p.form(withAlpha(shine, 0.16), net, 0);
    p.clip(net, () => {
      for (let i = -9; i <= 9; i++) for (const s of [-1, 1]) p.line(withAlpha(shine, 0.8), 0.026, [i * 0.17, 0.05], [i * 0.17 + s * 0.62, 1.1]);
    });
    p.stroke(shine, 0.035, net);
  });
}

// ── The company: small creatures, one unit tall ─────────

interface Bug {
  head: string;
  body: string;
  second: string;
  dress: 'skirt' | 'coat' | 'spots' | 'stripes';
  wings?: 'moth' | 'fly';
  feelers: 'feather' | 'club' | 'long' | 'horns';
  hat?: boolean;
}

interface Step {
  x: number;
  /** Leans to the right, as an angle */
  lean?: number;
  /** Looks to the left (-1) or to the right (1) */
  way: number;
  y?: number;
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** How far a skirt flies, 0 to 1 */
  whirl?: number;
}

function drawBug(pen: Pen, bug: Bug, { x, y = 0, lean = 0, way, hands, feet, whirl = 0.3 }: Step) {
  const { look } = pen;
  const { head, body, second } = bug;
  const dark = lerpColor(look.ink, head, 0.12);
  const limbs = lerpColor(look.pale, body, 0.3);
  const hip: Dot = [x, y - 0.36];
  const up = (along: number, across = 0): Dot => [hip[0] + Math.sin(lean) * along + Math.cos(lean) * across, hip[1] - Math.cos(lean) * along + Math.sin(lean) * across];
  const neck = up(0.27);
  // Wings behind
  if (bug.wings) pen.at(...up(0.2), 1, (p) => {
    for (const side of [-1, 1]) p.at(0, 0, 1, (w) => {
      if (bug.wings === 'fly') {
        w.ball(withAlpha(look.pale, 0.5), 0.2, -0.06, 0.22, 0.09, -0.4, 0.014);
        w.ball(withAlpha(look.pale, 0.4), 0.17, 0.08, 0.17, 0.07, 0.35, 0.014);
        return;
      }
      const wing: Dot[] = [[0.02, 0.02], [0.13, -0.24], [0.33, -0.31], [0.38, -0.15], [0.28, 0.02], [0.3, 0.17], [0.21, 0.27], [0.07, 0.18]];
      w.blob(second, wing, 0.016);
      w.clip((c) => traceSmooth(c, wing), () => {
        w.curve(light(look, second, 0.5), 0.035, [[0.06, -0.3], [0.3, -0.22], [0.36, 0]]);
        w.curve(deep(look, second, 0.4), 0.03, [[0.1, 0.24], [0.24, 0.2], [0.38, 0.14]]);
      });
      w.disc(light(look, second, 0.7), 0.265, -0.18, 0.058);
      w.disc(dark, 0.265, -0.18, 0.028);
    }, 0, side < 0);
  }, lean);
  // Legs
  for (const i of [0, 1] as const) {
    const start = up(-0.01, (i ? 1 : -1) * 0.045);
    const foot = feet[i];
    pen.limb(limbs, [start, elbow(start, foot, 0.185, 0.185, -way), foot], [0.024, 0.02, 0.018], 0.014);
    pen.ball(second, foot[0] + way * 0.02, foot[1] - 0.012, 0.045, 0.026, 0, 0.014);
  }
  const arm = (i: 0 | 1) => {
    const start = up(0.23, (i ? 1 : -1) * 0.06);
    pen.limb(limbs, [start, elbow(start, hands[i], 0.16, 0.16, i ? -1 : 1), hands[i]], [0.022, 0.019, 0.017], 0.014);
    pen.ball(light(look, body, 0.6), hands[i][0], hands[i][1], 0.026, 0.026, 0, 0.012);
  };
  arm(0);
  if (bug.dress === 'skirt') {
    const w = 0.17 + whirl * 0.15;
    const [a, b] = [up(-0.16 + whirl * 0.05, -w), up(-0.16 + whirl * 0.05, w)];
    const skirt = (c: Ctx) => {
      c.moveTo(...up(0.1, -0.05));
      c.quadraticCurveTo(...up(-0.02, -w * 0.62), ...a);
      for (let k = 0; k < 5; k++) c.quadraticCurveTo(...up(-0.215 + whirl * 0.05, -w + (k + 0.5) * w * 0.4), ...up(-0.16 + whirl * 0.05, -w + (k + 1) * w * 0.4));
      c.quadraticCurveTo(...up(-0.02, w * 0.62), ...up(0.1, 0.05));
      c.closePath();
    };
    pen.form(body, skirt, 0.016);
    pen.clip(skirt, () => {
      pen.line(second, 0.028, up(-0.09 + whirl * 0.04, -w), up(-0.09 + whirl * 0.04, w));
      for (let k = -2; k <= 2; k++) pen.line(deep(look, body, 0.3), 0.01, up(0.06, k * 0.014), up(-0.2, k * w * 0.42));
    });
    pen.line(body, 0.012, a, b);
    pen.blob(second, [up(0.3, -0.05), up(0.18, -0.062), up(0.07, -0.05), up(0.07, 0.05), up(0.18, 0.062), up(0.3, 0.05)], 0.016);
  } else {
    // The wing cases of a beetle make a good tailcoat
    const coat: Dot[] = [up(0.31, 0), up(0.27, -0.085), up(0.08, -0.115), up(-0.1, -0.12), up(-0.2, -0.05), up(-0.06, 0), up(-0.2, 0.05), up(-0.1, 0.12), up(0.08, 0.115), up(0.27, 0.085)];
    pen.blob(body, coat, 0.016);
    pen.clip((c) => traceSmooth(c, coat), () => {
      if (bug.dress === 'spots') for (const [a, b] of [[0.2, -0.05], [0.1, 0.06], [0, -0.06], [0.24, 0.05], [-0.1, 0.05]]) pen.disc(second, ...up(a, b), 0.026);
      if (bug.dress === 'stripes') for (const a of [0.24, 0.13, 0.02, -0.09]) pen.line(second, 0.04, up(a, -0.2), up(a, 0.2));
      if (bug.dress === 'coat') {
        pen.facet(light(look, second, 0.6), up(0.34, -0.045), up(0.1, 0), up(0.34, 0.045));
        pen.line(deep(look, body, 0.4), 0.012, up(0.1, 0), up(-0.3, 0));
      }
    });
    if (bug.dress === 'coat') for (const s of [-1, 1]) pen.facet(second, up(0.27, 0), up(0.3, s * 0.045), up(0.235, s * 0.045));
  }
  if (bug.wings === 'moth') for (const s of [-1, 0, 1]) pen.disc(light(look, second, 0.75), ...up(0.29, s * 0.045), 0.04);
  // Head
  pen.at(neck[0] + Math.sin(lean) * 0.12, neck[1] - Math.cos(lean) * 0.12, 0.115, (h) => {
    for (const side of [-1, 1]) {
      if (bug.feelers === 'horns') h.limb(dark, [[side * 0.4, -0.7], [side * 1.05, -1.3], [side * 0.75, -2], [side * 0.3, -2.1]], [0.2, 0.18, 0.13, 0.04], 0.12);
      else {
        const tip: Dot = [side * (bug.feelers === 'long' ? 1.7 : 1), bug.feelers === 'long' ? -1.5 : -1.9];
        h.curve(limbs, 0.13, [[side * 0.35, -0.8], [side * 0.6, -1.4], tip]);
        if (bug.feelers === 'club') h.ball(second, tip[0], tip[1], 0.24, 0.24, 0, 0.1);
        if (bug.feelers === 'feather') for (const k of [0.35, 0.6, 0.85]) {
          const [fx, fy] = between([side * 0.42, -0.95], tip, k);
          h.line(limbs, 0.12, [fx - 0.3, fy - 0.12], [fx, fy], [fx + 0.3, fy - 0.12]);
        }
      }
    }
    h.ball(head, 0, 0, 1, 0.95, 0, 0.13);
    const s = way * 0.28;
    const line = distinct(head, [look.ink, look.pale], 90);
    for (const side of [-1, 1]) {
      h.arc(line, 0.13, s + side * 0.36, 0.02, 0.17, Math.PI + 0.2, TAU - 0.2);
      h.disc(lerpColor(head, look.single ? line : near(look, 6, 0.5), 0.4), s + side * 0.62, 0.3, 0.2, 0.14);
    }
    h.arc(line, 0.12, s * 1.2, 0.3, 0.2, 0.15 * Math.PI, 0.85 * Math.PI);
    if (bug.hat) hatTop(deep(look, body, 0.35), second)(h);
  }, lean * 1.2);
  arm(1);
}

/** Two who dance, about one and a half units wide, joined by their hands */
const PAIRS: readonly ((lift: number) => readonly [Step, Step])[] = [
  // A waltz, close together
  () => [
    { x: -0.17, way: 1, lean: -0.06, hands: [[0.12, -0.44], [-0.44, -0.7]], feet: [[-0.27, 0], [-0.07, 0]] },
    { x: 0.13, way: -1, lean: 0.1, hands: [[-0.44, -0.72], [-0.1, -0.62]], feet: [[0.02, -0.01], [0.3, -0.05]], whirl: 0.6 },
  ],
  // One turns under the other's arm
  () => [
    { x: -0.25, way: 1, lean: 0.05, hands: [[-0.48, -0.44], [0.08, -0.98]], feet: [[-0.38, 0], [-0.15, 0]] },
    { x: 0.2, way: -1, lean: 0.07, hands: [[0.09, -0.99], [0.5, -0.66]], feet: [[0.16, 0], [0.4, -0.17]], whirl: 1 },
  ],
  // Low over the floor
  () => [
    { x: -0.16, way: 1, lean: 0.36, hands: [[0.16, -0.36], [0.4, -0.6]], feet: [[-0.42, 0], [0, 0]] },
    { x: 0.1, y: 0.05, way: -1, lean: 0.98, hands: [[0.12, -0.62], [0.62, -0.18]], feet: [[0.02, 0], [-0.32, -0.16]], whirl: 0.4 },
  ],
  // Side by side, a leg in the air
  () => [
    { x: -0.2, way: 1, lean: -0.1, hands: [[-0.5, -0.8], [0.06, -0.62]], feet: [[-0.24, 0], [0.14, -0.3]] },
    { x: 0.16, way: 1, lean: -0.1, hands: [[-0.12, -0.6], [0.44, -0.86]], feet: [[0.1, 0], [0.5, -0.32]], whirl: 0.8 },
  ],
  // Both lean back and spin
  () => [
    { x: -0.24, way: 1, lean: -0.34, hands: [[0, -0.52], [0, -0.58]], feet: [[-0.16, 0], [-0.04, 0]] },
    { x: 0.24, way: -1, lean: 0.34, hands: [[0, -0.58], [0, -0.52]], feet: [[0.04, 0], [0.16, 0]], whirl: 0.9 },
  ],
  // High up
  (lift) => [
    { x: 0, way: 1, hands: [[-0.08, -0.94], [0.12, -0.94]], feet: [[-0.13, 0], [0.13, 0]] },
    { x: 0.02, y: -0.74 - lift * 0.05, way: -1, lean: -0.5, hands: [[-0.52, -1.5], [0.2, -1.72]], feet: [[0.34, -0.86], [0.44, -1.02]], whirl: 0.9 },
  ],
];

// ── Those who play, watch or take their time ─────────

function drawSnails(pen: Pen, bug: Bug, other: Bug) {
  const { look } = pen;
  // The track of many turns
  for (const [r, a] of [[0.62, 0.34], [0.5, 0.42], [0.38, 0.5]]) pen.stroke(withAlpha(look.pale, a), 0.018, (c) => c.ellipse(0, 0.0, r, r * 0.2, 0, 0, TAU));
  for (const [side, { body, second }] of [[-1, bug], [1, other]] as const) pen.at(side * 0.07, 0, 1, (p) => {
    const skin = light(look, second, 0.45);
    p.blob(skin, [[0.02, -0.52], [0.08, -0.66], [0.02, -0.76], [-0.09, -0.74], [-0.12, -0.6], [-0.1, -0.36], [-0.16, -0.2], [-0.4, -0.08], [-0.52, 0.01], [-0.2, 0.03], [0, 0], [0.03, -0.16], [-0.01, -0.34]], 0.016);
    p.ball(body, -0.24, -0.27, 0.21, 0.21, 0, 0.016);
    p.curve(light(look, body, 0.55), 0.03, Array.from({ length: 12 }, (_, i): Dot => polar(0.165 * (1 - i / 12), i * 0.9, -0.24, -0.27)));
    for (const x of [-0.05, 0.04]) {
      p.line(skin, 0.024, [x - 0.02, -0.72], [x - 0.04, -0.88]);
      p.disc(look.pale, x - 0.04, -0.89, 0.026);
    }
    p.arc(look.ink, 0.014, -0.02, -0.65, 0.026, 0.1, Math.PI - 0.1);
    p.limb(skin, [[-0.06, -0.44], [0.08, -0.4], [0.14, -0.5]], [0.022, 0.02, 0.018], 0.014);
  }, 0, side > 0);
}

function drawToad(pen: Pen, bug: Bug) {
  const { look } = pen;
  const skin = near(look, 110, look.single ? 0.6 : 0.52);
  const belly = light(look, skin, 0.5);
  const wood = near(look, 26, 0.48);
  pen.ball(lerpColor(look.ink, look.pale, 0.3), -0.1, -0.04, 0.4, 0.09, 0, 0.016);
  // Legs folded beside the body
  for (const side of [-1, 1]) {
    pen.limb(deep(look, skin, side < 0 ? 0.12 : 0), [[-0.12 + side * 0.18, -0.2], [-0.12 + side * 0.42, -0.34], [-0.12 + side * 0.32, -0.06]], [0.1, 0.09, 0.05], 0.018);
    pen.limb(skin, [[-0.12 + side * 0.3, -0.05], [-0.12 + side * 0.46, -0.03]], [0.035, 0.05], 0.018);
  }
  pen.blob(skin, [[-0.12, -0.76], [0.1, -0.68], [0.2, -0.4], [0.16, -0.14], [-0.12, -0.08], [-0.4, -0.14], [-0.44, -0.4], [-0.34, -0.68]], 0.018);
  pen.blob(belly, [[-0.1, -0.52], [0.08, -0.36], [0.06, -0.16], [-0.12, -0.12], [-0.28, -0.18], [-0.28, -0.38]], 0);
  pen.facet(bug.body, [-0.12, -0.54], [-0.26, -0.6], [-0.26, -0.47]);
  pen.facet(bug.body, [-0.12, -0.54], [0.02, -0.6], [0.02, -0.47]);
  // A wide head with eyes on top
  for (const x of [-0.32, 0.08]) {
    pen.ball(skin, x, -0.93, 0.095, 0.095, 0, 0.018);
    pen.arc(look.ink, 0.02, x, -0.93, 0.045, 0.1, Math.PI - 0.1);
  }
  pen.blob(skin, [[-0.12, -0.95], [0.16, -0.88], [0.26, -0.74], [0.1, -0.6], [-0.12, -0.57], [-0.34, -0.6], [-0.5, -0.74], [-0.4, -0.88]], 0.018);
  pen.curve(look.ink, 0.018, [[-0.4, -0.75], [-0.12, -0.68], [0.16, -0.75]]);
  for (const [x, y] of [[-0.36, -0.3], [-0.38, -0.46], [0.12, -0.5]]) pen.disc(deep(look, skin, 0.3), x, y, 0.028);
  // The double bass
  pen.at(0.3, -0.02, 1, (b) => {
    b.line(look.ink, 0.02, [0, 0], [0, -0.1]);
    b.box(deep(look, wood, 0.45), -0.022, -1.12, 0.044, 0.6, 0.01, 0.014);
    b.blob(wood, [[0, -0.76], [0.13, -0.72], [0.16, -0.62], [0.1, -0.5], [0.2, -0.36], [0.2, -0.18], [0, -0.07], [-0.2, -0.18], [-0.2, -0.36], [-0.1, -0.5], [-0.16, -0.62], [-0.13, -0.72]], 0.018);
    for (const s of [-1, 1]) b.curve(look.ink, 0.014, [[s * 0.09, -0.46], [s * 0.065, -0.38], [s * 0.1, -0.3]]);
    b.box(deep(look, wood, 0.5), -0.055, -0.25, 0.11, 0.03, 0.005, 0);
    for (const x of [-0.013, 0.013]) b.line(look.pale, 0.007, [x, -1.08], [x * 1.6, -0.24]);
    b.limb(deep(look, wood, 0.45), [[0, -1.12], [0.03, -1.2], [-0.03, -1.21]], [0.024, 0.024, 0.014], 0.012);
  }, 0.16);
  pen.limb(skin, [[0.12, -0.56], [0.32, -0.62], [0.42, -0.84]], [0.05, 0.045, 0.035], 0.018);
  pen.limb(skin, [[-0.26, -0.52], [-0.06, -0.26], [0.26, -0.4]], [0.055, 0.05, 0.035], 0.018);
}

function drawFiddler(pen: Pen, bug: Bug) {
  const { look } = pen;
  // The long legs of a cricket
  const green = bug.body;
  for (const s of [-1, 1]) pen.limb(deep(look, green, 0.2), [[-0.06, -0.3], [-0.34 * s - 0.06, -0.62], [-0.22 * s, 0]], [0.055, 0.035, 0.02], 0.014);
  drawBug(pen, { ...bug, dress: 'coat', feelers: 'long', wings: undefined }, { x: 0, way: 1, lean: 0.08, hands: [[0.4, -0.7], [0.26, -0.56]], feet: [[-0.1, 0], [0.12, 0]] });
  pen.at(0.17, -0.64, 1, (v) => {
    v.blob(near(look, 26, 0.5), [[-0.13, 0], [-0.07, -0.055], [0, -0.03], [0.07, -0.05], [0.12, 0], [0.07, 0.05], [0, 0.03], [-0.07, 0.055]], 0.014);
    v.line(look.ink, 0.026, [0.1, 0], [0.28, 0]);
    v.line(look.pale, 0.012, [0.02, -0.2], [0.05, 0.22]);
  }, -0.24);
}

function drawFox(pen: Pen, edge: string) {
  const { look } = pen;
  const fur = near(look, 18, 0.44);
  const [white, dark] = [lerpColor(look.pale, fur, 0.14), lerpColor(look.ink, fur, 0.12)];
  const face = (p: Pen) => {
    for (const s of [-1, 1]) p.poly(fur, [[s * 0.1, -0.42], [s * 0.34, -0.78], [s * 0.42, -0.24]], 0.022);
    p.blob(fur, [[0, -0.48], [0.3, -0.38], [0.46, -0.08], [0.24, 0.12], [0.07, 0.32], [-0.07, 0.32], [-0.24, 0.12], [-0.46, -0.08], [-0.3, -0.38]], 0.022);
  };
  pen.shade(edge, (p) => p.at(0, -0.02, 1.04, face));
  pen.blob(deep(look, fur, 0.2), [[-0.3, 0.1], [0.3, 0.1], [0.5, 0.7], [-0.5, 0.7]], 0.022);
  face(pen);
  for (const s of [-1, 1]) {
    pen.facet(dark, [s * 0.17, -0.45], [s * 0.32, -0.68], [s * 0.36, -0.36]);
    pen.blob(white, [[s * 0.44, -0.07], [s * 0.2, -0.04], [s * 0.05, 0.12], [s * 0.05, 0.29], [s * 0.24, 0.11]], 0);
    pen.disc(look.pale, s * 0.18, -0.1, 0.062, 0.05, s * 0.3);
    pen.disc(look.ink, s * 0.17, -0.1, 0.024, 0.042);
  }
  pen.ball(dark, 0, 0.28, 0.06, 0.045, 0, 0);
}

/** A fern that bends to the right, one unit long */
function drawFern(pen: Pen, color: string, bend: number) {
  const { ctx } = pen;
  const spine = sampleLimb([[0, 0], [bend * 0.2, -0.45], [bend * 0.62, -0.78], [bend, -0.86]], [1], 5);
  pen.curve(color, 0.022, spine.map(([x, y]): Dot => [x, y]));
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 1; i < spine.length - 1; i++) {
    const [x, y] = spine[i];
    const heading = Math.atan2(spine[i + 1][1] - spine[i - 1][1], spine[i + 1][0] - spine[i - 1][0]);
    const long = 0.24 * Math.sin((1 - i / spine.length) * 2.2 + 0.25);
    for (const side of [-1, 1]) {
      const angle = heading + side * 1.05;
      const [tx, ty] = polar(long, angle, x, y);
      const [mx, my] = polar(long * 0.5, angle, x, y);
      const [ox, oy] = [Math.sin(angle) * 0.032, -Math.cos(angle) * 0.032];
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(mx + ox, my + oy, tx, ty);
      ctx.quadraticCurveTo(mx - ox, my - oy, x, y);
    }
  }
  ctx.fill();
}

const ACROSS = 1.62;
const DOWN = 1.3;

// scheme-mode: semantic — a dark wood from the darkest tones, caps and clothes in the foreground colours
export const glowingMushroomDance: PatternGenerator = {
  name: 'glowing-mushroom-dance',
  displayName: 'Glowing Mushroom Dance',
  description:
    'Mushrooms light the forest floor like lamps for a ball of small creatures: moths in skirts whirl with beetles in tailcoats, a toad plays the double bass, two snails turn very slowly, and a fox looks on from the ferns.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const mushroomSize = getParam(options, paramDefs, 'mushroomSize');
    const glow = getParam(options, paramDefs, 'glow');
    const dancers = getParam(options, paramDefs, 'dancers');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.5, 82);
    const [slideX, slideY, firstHue, firstCap, firstPair, guestStep] = rolls(forkRand(rand), 6);
    const cellAt = forkPlaces(rand);
    const woodAt = forkPlaces(rand);
    const guestAt = forkPlaces(rand);

    const base = look.night ? bg : ink;
    const violet = look.single ? look.brights[0] : nearestHue(look.brights, 285);
    const green = look.single ? look.brights[0] : nearestHue(look.brights, 150);
    const wood = lerpColor(base, violet, look.single ? 0.07 : 0.2);
    const far = lerpColor(base, violet, look.single ? 0.18 : 0.36);
    const moss = lerpColor(lerpColor(base, green, look.single ? 0.14 : 0.32), violet, 0.08);
    const nearFern = lerpColor(base, green, look.single ? 0.03 : 0.12);
    const colors = look.single ? [look.brights[0], pale, look.brights[2]] : look.brights;
    const caps = colors.map((color) => toned(look, color, look.single ? 0.52 : 0.58));
    const cloths = colors.map((color) => toned(look, color, look.single ? 0.66 : 0.6));

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [offX, offY] = [(slideX - 0.5) * ACROSS, 0.34 + (slideY - 0.5) * 0.36];
    pen.flat(wood, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const bugOf = (serial: number, k: number, lady: boolean): Bug => {
      const own = rolls(guestAt(serial, k), 6);
      const body = cloths[wrap(Math.floor(own[0] * 7) + k, cloths.length)];
      const second = distinct(body, [cloths[wrap(Math.floor(own[1] * 7) + k + 1, cloths.length)], ...cloths, pale, ink], 90);
      return {
        head: lady ? lerpColor(pale, near(look, 24, 0.6), look.single ? 0.1 : 0.3) : pick([lerpColor(ink, body, 0.35), light(look, second, 0.42), lerpColor(pale, body, 0.42)], own[2]),
        body,
        second,
        dress: lady ? 'skirt' : pick(['coat', 'spots', 'stripes', 'coat'] as const, own[3]),
        wings: lady ? 'moth' : own[4] < 0.25 ? 'fly' : undefined,
        feelers: lady ? 'feather' : pick(['club', 'horns', 'long', 'club'] as const, own[4]),
        hat: !lady && own[5] < 0.4 && own[4] > 0.5,
      };
    };

    const [top, bottom] = [Math.floor((-halfY - offY) / DOWN), Math.ceil((halfY - offY + 0.3) / DOWN)];
    const strip = (row: number) => {
      const shift = offX + wrap(row, 2) * ACROSS * 0.5;
      return { ground: offY + row * DOWN, shift, from: Math.floor((-halfX - shift) / ACROSS) - 1, to: Math.ceil((halfX - shift) / ACROSS) + 1 };
    };
    // The wood behind, from below, so that the moss of one glade hangs over the next
    for (let row = bottom; row >= top; row--) {
      const { ground, shift, from, to } = strip(row);
      for (let i = from * 5; i <= to * 5; i++) {
        const own = rolls(woodAt(row, i), 4);
        const x = shift + (i + own[0]) * (ACROSS / 5);
        if (own[1] < 0.55) pen.facet(lerpColor(wood, far, 0.55), [x - 0.03 - own[2] * 0.03, ground], [x - 0.02 - own[2] * 0.02, ground - DOWN + 0.2], [x + 0.03 + own[2] * 0.02, ground - DOWN + 0.2], [x + 0.05 + own[2] * 0.03, ground]);
        else pen.at(x, ground - 0.02, 0.5 + own[2] * 0.4, (fern) => drawFern(fern, far, own[3] < 0.5 ? -0.5 : 0.5));
      }
      pen.form(moss, (c) => {
        c.moveTo(-halfX - 0.2, ground + 0.3);
        for (let x = -halfX - 0.2; x < halfX + 0.4; x += 0.2) c.lineTo(x, ground - 0.09 + Math.sin(x * 2.1 + row * 1.7) * 0.02);
        // Lumps of moss
        const first = Math.floor((-halfX - shift) / 0.27) - 1;
        for (let i = Math.ceil((halfX - shift) / 0.27) + 1; i > first; i--) {
          const x = shift + i * 0.27;
          c.quadraticCurveTo(x - 0.1, ground + 0.5 + woodAt(row, i, 3)() * 0.13, x - 0.27, ground + 0.36);
        }
        c.closePath();
      }, 0);
    }
    for (let row = top; row <= bottom; row++) {
      const { ground, shift, from, to } = strip(row);
      for (let col = from; col <= to; col++) {
        // Somebody who was not invited
        if (wrap(col + row * 2, 3)) continue;
        const own = rolls(cellAt(row, col, 1), 2);
        const x = shift + (col + 0.5) * ACROSS + (own[0] - 0.5) * 0.12;
        pen.at(x, ground - 0.3, 0.36, (fox) => drawFox(fox, lerpColor(near(look, 48, 0.86), pale, 0.4)), 0, own[1] < 0.5, 0.03);
        for (const [dx, s] of [[-0.2, -0.6], [0.18, 0.6], [-0.12, -0.2]]) pen.at(x + dx, ground - 0.01, 0.36, (fern) => drawFern(fern, lerpColor(moss, wood, 0.4), s));
      }
      for (let col = from; col <= to; col++) {
        const x = shift + col * ACROSS;
        const own = rolls(cellAt(row, col), 14);
        const serial = col + row * 3;
        const tone = wrap(serial + Math.floor(firstHue * 7), caps.length);
        const lampOf = (k: number): Lamp => {
          const cap = caps[wrap(tone + k, caps.length)];
          return { cap, second: distinct(cap, [caps[wrap(tone + k + 2, caps.length)], ...caps, pale], 70), light: lerpColor(pale, lerpColor(near(look, 48, 0.86), cap, 0.25), look.single ? 0.1 : 0.45), stem: lerpColor(pale, cap, 0.28), glow };
        };
        const hero = lampOf(0);
        const kind = CAPS[wrap(serial * 2 + Math.floor(firstCap * 5), 5)];
        const wide = (kind === 'bell' ? 0.31 : kind === 'cone' ? 0.33 : 0.4) * mushroomSize * (0.95 + own[0] * 0.12);
        const high = (0.62 + own[1] * 0.08) * (0.72 + mushroomSize * 0.28);
        const mirror = own[2] < 0.5;
        pen.at(x, ground, 1, (spot) => {
          // Light in clear steps, on the ground and in the air
          const spread = 0.6 + glow * 0.4;
          for (const [r, a] of [[0.76, 0.16], [0.58, 0.2], [0.4, 0.26]]) spot.disc(withAlpha(hero.light, a * (0.35 + glow * 0.75)), 0, 0.06, r * spread, r * 0.26 * spread);
          for (const [top, foot, a] of [[0.92, 0.6, 0.11], [0.6, 0.36, 0.14]]) spot.facet(withAlpha(hero.light, a * (0.2 + glow)), [-wide * top, -high], [wide * top, -high], [foot * spread, 0.06], [-foot * spread, 0.06]);
          for (const [r, a] of [[1.7, 0.07], [1.36, 0.1]]) spot.disc(withAlpha(hero.cap, a * (0.3 + glow)), 0, -high - wide * 0.3, wide * r);
          // A smaller lamp beside the big one
          const side = -1;
          const small = lampOf(1);
          spot.at(side * (0.72 + own[3] * 0.06), -0.03, 1, (p) => {
            for (const [r, a] of [[0.24, 0.24], [0.15, 0.3]]) p.disc(withAlpha(small.light, a * (0.3 + glow * 0.8)), 0, 0.03, r, r * 0.26);
            drawMushroom(p, small, CAPS[wrap(serial * 2 + 3, 5)], (0.13 + own[4] * 0.04) * mushroomSize, 0.24 + own[5] * 0.14, [own[6]]);
          });
          drawMushroom(spot, hero, kind, wide, high, own);
          for (const [dx, h] of [[0.7, 0.13], [0.79, 0.19]]) spot.at(dx, 0.02, 1, (p) => drawMushroom(p, lampOf(2), 'bell', 0.05, h, own));
        }, 0, mirror);
        // The company
        const guests = (px: number, py: number, size: number, k: number) => {
          const what = wrap(serial * 3 + k + Math.floor(guestStep * 9), 9);
          const [a, b] = [bugOf(serial, k * 2, false), bugOf(serial, k * 2 + 1, true)];
          pen.disc(withAlpha(ink, 0.3), px, py + 0.01, size * 0.46, size * 0.09);
          pen.at(px, py, size, (p) => {
            if (what === 4) drawToad(p, a);
            else if (what === 7) drawSnails(p, a, b);
            else if (what === 1) drawFiddler(p, a);
            else {
              const [first, second] = pick(PAIRS, wrap(serial * 0.37 + k * 0.29 + firstPair, 1))(own[7]);
              // Not every pair is a beetle and a moth
              const partner = own[wrap(k + 8, 14)] < 0.22 ? bugOf(serial, k * 2 + 20, false) : b;
              drawBug(p, partner, second);
              drawBug(p, a, first);
            }
          }, 0, own[wrap(k + 9, 14)] < 0.5, 0.02);
        };
        if (own[8] < dancers * 1.12) guests(x - 0.4, ground + 0.06, 0.36, 0);
        if (own[9] < dancers * 1.12) guests(x + 0.39, ground + 0.05, 0.36, 1);
        if (own[10] < dancers) guests(x + (own[11] - 0.5) * 0.12, ground + 0.2, 0.38, 2);
      }

      // Ferns in front
      for (let i = from * 6; i <= to * 6; i++) {
        const own = rolls(woodAt(row, i, 1), 5);
        const x = shift + (i + own[0] * 0.7) * (ACROSS / 6);
        if (own[1] < 0.8) pen.at(x, ground + 0.6, 0.3 + own[2] * 0.16, (fern) => drawFern(fern, nearFern, own[3] < 0.5 ? -0.55 : 0.55));
      }
      // Sparks of spores in the air
      for (let i = from * 9; i <= to * 9; i++) {
        const own = rolls(woodAt(row, i, 2), 4);
        const r = 0.006 + own[2] * 0.007;
        const [px, py] = [shift + (i + own[0]) * (ACROSS / 9), ground - 0.1 - own[1] * 0.85];
        pen.disc(withAlpha(lerpColor(near(look, 48, 0.86), pale, 0.4), 0.25 * glow), px, py, r * 2.4);
        pen.disc(lerpColor(near(look, 48, 0.86), pale, 0.4), px, py, r);
      }
    }
    ctx.restore();
  },
};
