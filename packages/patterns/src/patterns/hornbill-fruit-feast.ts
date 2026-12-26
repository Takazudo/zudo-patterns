import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hornbillSize', label: 'Hornbill Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'fruit', label: 'Fruit', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'canopy', label: 'Canopy', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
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
    // At a sharp bend the outline would grow spikes, so such a limb is a chain of discs and bars
    const folded = heading.some((angle, i) => i > 0 && Math.cos(angle - heading[i - 1]) < 0.6);
    const chain = (fill: string, more: number) => {
      ctx.fillStyle = fill;
      spots.forEach(([x, y, w], i) => {
        ctx.beginPath();
        ctx.arc(x, y, w + more, 0, TAU);
        ctx.fill();
        if (i === last) return;
        const [nx, ny, nw] = spots[i + 1];
        const angle = Math.atan2(ny - y, nx - x);
        const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
        ctx.beginPath();
        ctx.moveTo(x + sin * (w + more), y - cos * (w + more));
        ctx.lineTo(nx + sin * (nw + more), ny - cos * (nw + more));
        ctx.lineTo(nx - sin * (nw + more), ny + cos * (nw + more));
        ctx.lineTo(x - sin * (w + more), y + cos * (w + more));
        ctx.fill();
      });
    };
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
    const draw = folded ? chain : paint;
    if (rim > 0) draw(deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
    draw(color, 0);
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

// ── The fig tree ─────────

interface Tree {
  bark: string;
  barkLight: string;
  barkDark: string;
  leaves: readonly string[];
  stripe: string;
  fig: string;
  figRipe: string;
  black: string;
  sheen: string;
  white: string;
  bills: readonly string[];
  skins: readonly string[];
  fur: string;
  face: string;
  hide: string;
  moss: string;
  hollow: string;
}

function fig(pen: Pen, { fig: green, figRipe }: Tree, x: number, y: number, r: number, ripe: boolean) {
  const color = ripe ? figRipe : green;
  pen.form(color, (c) => {
    c.moveTo(x, y - r * 1.4);
    c.bezierCurveTo(x + r * 0.5, y - r * 0.8, x + r * 1.1, y - r * 0.4, x + r, y + r * 0.2);
    c.bezierCurveTo(x + r * 0.9, y + r * 1.2, x - r * 0.9, y + r * 1.2, x - r, y + r * 0.2);
    c.bezierCurveTo(x - r * 1.1, y - r * 0.4, x - r * 0.5, y - r * 0.8, x, y - r * 1.4);
  }, r * 0.36);
  pen.disc(light(pen.look, color, 0.6), x - r * 0.36, y + r * 0.05, r * 0.18, r * 0.32, 0.3);
}

/** A broad leaf from 0, 0 to the right, one unit long, with stripes of light */
function leaf(pen: Pen, color: string, stripe: string) {
  const trace = (c: Ctx) => {
    c.moveTo(0, 0);
    c.bezierCurveTo(0.2, -0.36, 0.66, -0.34, 1, 0.02);
    c.bezierCurveTo(0.66, 0.32, 0.2, 0.34, 0, 0);
  };
  pen.form(color, trace);
  if (pen.pixel < 16) return;
  pen.line(stripe, 0.035, [0.04, 0], [0.9, 0.015]);
  for (const x of [0.2, 0.38, 0.56]) for (const s of [-1, 1]) pen.line(stripe, 0.028, [x, 0], [x + 0.17, s * (0.19 - Math.abs(x - 0.4) * 0.2)]);
}

// ── Hornbills. One unit tall, claws at y = 0, looking right. ─────────

type Manner = 'sit' | 'throw' | 'catch' | 'give' | 'fly';

/** The head with its bill. The eye is at 0, 0. */
function drawBill(pen: Pen, { black, bills, skins, white, figRipe }: Tree, casque: number, open: number, tint: number, crest: boolean) {
  const { look } = pen;
  const bill = bills[tint % bills.length];
  const horn = bills[(tint + 1) % bills.length];
  if (crest) for (const a of [2.6, 2.95, 3.3, 3.65]) pen.limb(tint % 2 ? white : black, [polar(0.1, a), polar(0.36, a + 0.1)], [0.07, 0.03]);
  pen.ball(black, 0, 0, 0.19, 0.18);
  pen.at(0.1, 0.03, 1, (p) => {
    p.form(deep(look, bill, 0.16), (c) => {
      c.moveTo(-0.02, 0.0);
      c.quadraticCurveTo(0.34, 0.02, 0.6, 0.18);
      c.quadraticCurveTo(0.3, 0.2, 0, 0.1);
      c.closePath();
    });
  }, open);
  pen.at(0.1, 0.0, 1, (p) => {
    // What grows on top is different on every kind
    if (casque === 0) p.form(horn, (c) => {
      c.moveTo(-0.14, -0.12);
      c.bezierCurveTo(-0.1, -0.34, 0.2, -0.4, 0.42, -0.36);
      c.quadraticCurveTo(0.3, -0.24, 0.32, -0.1);
      c.closePath();
    });
    if (casque === 1) {
      p.form(horn, (c) => {
        c.moveTo(-0.1, -0.12);
        c.bezierCurveTo(0.0, -0.3, 0.26, -0.26, 0.36, -0.52);
        c.bezierCurveTo(0.5, -0.3, 0.36, -0.12, 0.3, -0.06);
        c.closePath();
      });
      for (const k of [0, 1, 2]) p.curve(figRipe, 0.026, [[0.02 + k * 0.1, -0.12], [0.1 + k * 0.09, -0.2 - k * 0.03], [0.2 + k * 0.08, -0.24 - k * 0.05]]);
    }
    if (casque === 2) for (const k of [3, 2, 1, 0]) p.ball(k % 2 ? horn : light(look, horn, 0.3), -0.02 + k * 0.085, -0.13 + k * 0.008, 0.07, 0.085 - k * 0.008);
    if (casque === 3) p.form(horn, (c) => {
      c.moveTo(-0.12, -0.1);
      c.lineTo(-0.06, -0.3);
      c.quadraticCurveTo(0.12, -0.36, 0.26, -0.26);
      c.lineTo(0.3, -0.06);
      c.closePath();
    });
    p.form(bill, (c) => {
      c.moveTo(-0.04, -0.13);
      c.bezierCurveTo(0.26, -0.16, 0.56, -0.06, 0.7, 0.2);
      c.quadraticCurveTo(0.44, 0.04, -0.02, 0.06);
      c.closePath();
    });
    p.curve(light(look, bill, 0.55), 0.028, [[0.04, -0.075], [0.26, -0.07], [0.46, 0.015]]);
    for (const x of [0.12, 0.2]) p.line(figRipe, 0.03, [x, -0.03], [x + 0.03, 0.035]);
  }, -open);
  pen.disc(skins[tint % skins.length], 0.02, -0.01, 0.1, 0.085);
  pen.disc(look.pale, 0.03, -0.015, 0.05);
  pen.disc(look.ink, 0.035, -0.015, 0.028);
  pen.line(black, 0.024, [-0.02, -0.07], [0.09, -0.075]);
  pen.blob(skins[(tint + 1) % skins.length], [[0.0, 0.12], [0.14, 0.1], [0.16, 0.22], [0.04, 0.26]]);
}

function drawHornbill(pen: Pen, tree: Tree, manner: Manner, casque: number, tint: number) {
  const { black, sheen, white, bills } = tree;
  const claw = bills[(tint + 1) % bills.length];
  if (manner === 'fly') {
    for (const [i, a] of [3.0, 3.18, 3.36].entries()) pen.limb(i === 1 ? black : white, [[-0.3, -0.42], polar(0.72, a, -0.2, -0.42)], [0.07, 0.06]);
    const wing = (x: number, far: boolean) => {
      const tone = far ? deep(pen.look, sheen, 0.3) : black;
      for (let i = 0; i < 6; i++) {
        const a = -2.5 + i * 0.25;
        pen.limb(white, [polar(0.42, a, x, -0.46), polar(0.88 - i * 0.03, a, x, -0.46)], [0.075, 0.05]);
        pen.limb(tone, [[x, -0.46], polar(0.4, a, x, -0.46), polar(0.74 - i * 0.03, a, x, -0.46)], [0.08, 0.09, 0.05]);
      }
    };
    wing(0.2, true);
    pen.blob(black, [[-0.42, -0.42], [-0.16, -0.6], [0.2, -0.6], [0.36, -0.46], [0.2, -0.3], [-0.16, -0.28]]);
    pen.blob(white, [[-0.36, -0.36], [-0.1, -0.36], [0.16, -0.34], [0.02, -0.26], [-0.2, -0.27]], 0);
    pen.limb(white, [[0.26, -0.5], [0.52, -0.6]], [0.1, 0.09]);
    wing(-0.04, false);
    pen.at(0.6, -0.64, 1, (h) => drawBill(h, tree, casque, 0.04, tint, true), 0.05);
    return;
  }
  // Tail with a white bar
  for (const [i, x] of [-0.1, 0.02, -0.04].entries()) {
    pen.limb(i === 2 ? white : black, [[-0.2, -0.14], [-0.34 + x, 0.2], [-0.42 + x, 0.46]], [0.09, 0.085, 0.065]);
    pen.limb(i === 2 ? black : white, [[-0.36 + x, 0.22], [-0.385 + x, 0.32]], [0.08, 0.077], 0);
  }
  const body: readonly Dot[] = manner === 'give' ? [[-0.38, -0.2], [-0.26, -0.5], [0.06, -0.66], [0.32, -0.56], [0.36, -0.3], [0.16, -0.06], [-0.16, -0.02]] : [[-0.36, -0.1], [-0.32, -0.4], [-0.1, -0.68], [0.14, -0.76], [0.32, -0.56], [0.33, -0.26], [0.16, -0.03], [-0.14, 0.02]];
  pen.blob(black, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    pen.disc(white, 0.24, -0.1, 0.36, 0.26, 0.4);
    for (let i = 0; i < 4; i++) pen.curve(sheen, 0.02, [[0.0 + i * 0.09, -0.62 + i * 0.03], [0.06 + i * 0.08, -0.56 + i * 0.03], [0.12 + i * 0.07, -0.6 + i * 0.05]]);
  });
  for (const x of [0.02, 0.18]) for (const k of [-1, 0, 1]) pen.limb(claw, [[x, -0.03], [x + k * 0.04, 0.05]], [0.026, 0.02]);
  const [hx, hy, turn, open] = ({ sit: [0.2, -0.94, 0.12, 0.03], throw: [0.14, -0.96, -0.95, 0.3], catch: [0.14, -0.94, -1.1, 0.42], give: [0.48, -0.66, 0.24, 0.08] } as const)[manner];
  pen.limb(white, [[0.12, -0.56], [mix(0.14, hx, 0.6), mix(-0.56, hy, 0.55)], [hx - 0.02, hy + 0.04]], [0.2, 0.15, 0.13]);
  // The wing, folded, with light edges
  pen.blob(black, [[0.12, -0.6], [-0.1, -0.6], [-0.3, -0.36], [-0.44, 0.04], [-0.2, -0.02], [0.06, -0.2], [0.16, -0.42]]);
  for (const k of [0, 1, 2]) pen.curve(k ? sheen : white, 0.03, [[-0.4 + k * 0.1, -0.0 - k * 0.06], [-0.18 + k * 0.08, -0.1 - k * 0.08], [0.02 + k * 0.04, -0.28 - k * 0.08]]);
  pen.at(hx, hy, 1, (h) => drawBill(h, tree, casque, open, tint, tint % 3 !== 1), turn);
}

// ── The others ─────────

function drawMonkey(pen: Pen, { fur, face }: Tree, hang: boolean) {
  const { look } = pen;
  const tail: readonly Dot[] = hang ? [[-0.06, 0.6], [-0.36, 0.5], [-0.42, 0.16], [-0.3, -0.02]] : [[-0.14, -0.08], [-0.42, 0.06], [-0.46, 0.4], [-0.26, 0.44], [-0.28, 0.28]];
  pen.limb(fur, tail, [0.045, 0.04, 0.036, 0.034, 0.024]);
  const [bx, by] = hang ? [0, 0.42] : [0, -0.26];
  if (hang) {
    pen.limb(fur, [[-0.08, 0.3], [-0.2, 0.12], [-0.1, -0.02]], [0.055, 0.045, 0.045]);
    for (const s of [-1, 1]) pen.limb(fur, [[s * 0.08, 0.58], [s * 0.22, 0.68], [s * 0.12, 0.84]], [0.07, 0.055, 0.045]);
  } else for (const s of [-1, 1]) pen.limb(fur, [[s * 0.08, -0.12], [s * 0.26, -0.22], [s * 0.18, 0.01]], [0.075, 0.06, 0.05]);
  pen.ball(fur, bx, by, 0.17, 0.23);
  pen.disc(face, bx, by + 0.03, 0.1, 0.15);
  const reach: readonly Dot[] = hang ? [[0.1, 0.32], [0.28, 0.42], [0.4, 0.28]] : [[0.1, -0.36], [0.26, -0.24], [0.1, -0.14]];
  pen.limb(fur, reach, [0.055, 0.045, 0.045]);
  if (!hang) pen.limb(fur, [[-0.1, -0.36], [-0.26, -0.24], [-0.1, -0.14]], [0.055, 0.045, 0.045]);
  pen.at(bx, by - 0.32, 1, (h) => {
    for (const s of [-1, 1]) {
      h.ball(fur, s * 0.19, 0.0, 0.075);
      h.disc(face, s * 0.19, 0.0, 0.04);
    }
    h.ball(fur, 0, 0, 0.185, 0.175);
    h.blob(face, [[0, -0.05], [0.09, -0.1], [0.14, -0.01], [0.1, 0.13], [0, 0.16], [-0.1, 0.13], [-0.14, -0.01], [-0.09, -0.1]], 0);
    for (const s of [-1, 1]) h.disc(look.ink, s * 0.06, -0.01, 0.022, 0.028);
    h.arc(look.ink, 0.018, 0, 0.055, 0.05, 0.3, Math.PI - 0.3);
  });
}

function drawElephant(pen: Pen, { hide, white, moss, stripe }: Tree) {
  const { look } = pen;
  const far = deep(look, hide, 0.24);
  pen.ball(moss, 0, 0.08, 0.86, 0.17);
  for (let i = 0; i < 9; i++) pen.line(stripe, 0.018, [-0.66 + i * 0.16, 0.08 + (i % 3) * 0.03], [-0.64 + i * 0.16, 0.0 + (i % 3) * 0.03]);
  for (const x of [-0.24, 0.26]) pen.limb(far, [[x, -0.34], [x, 0.02]], [0.11, 0.095]);
  pen.limb(hide, [[-0.5, -0.5], [-0.6, -0.3], [-0.56, -0.16]], [0.025, 0.02, 0.03]);
  pen.blob(hide, [[-0.52, -0.4], [-0.44, -0.68], [-0.14, -0.8], [0.18, -0.74], [0.32, -0.5], [0.26, -0.24], [-0.1, -0.2], [-0.42, -0.2]]);
  for (const x of [-0.38, 0.12]) {
    pen.limb(hide, [[x, -0.34], [x, 0.03]], [0.12, 0.105]);
    for (const k of [-0.05, 0, 0.05]) pen.arc(white, 0.018, x + k, 0.05, 0.022, Math.PI, TAU);
  }
  pen.limb(hide, [[0.5, -0.56], [0.66, -0.36], [0.64, -0.12], [0.76, -0.04], [0.84, -0.14]], [0.13, 0.085, 0.065, 0.052, 0.045]);
  pen.blob(hide, [[0.24, -0.84], [0.46, -0.9], [0.62, -0.72], [0.6, -0.46], [0.42, -0.38], [0.24, -0.48]]);
  pen.limb(white, [[0.5, -0.42], [0.62, -0.26], [0.76, -0.28]], [0.034, 0.03, 0.01]);
  pen.blob(far, [[0.3, -0.86], [0.04, -0.92], [-0.08, -0.66], [0.02, -0.38], [0.2, -0.36], [0.32, -0.58]]);
  pen.disc(look.ink, 0.5, -0.64, 0.028);
  pen.arc(look.ink, 0.018, 0.5, -0.66, 0.055, Math.PI * 1.15, Math.PI * 1.85);
}

export const hornbillFruitFeast: PatternGenerator = {
  name: 'hornbill-fruit-feast',
  displayName: 'Hornbill Fruit Feast',
  description:
    'Hornbills with carved casques share a fig tree without any manners: they throw the fruit, catch it and wear it on the point of the bill. One feeds his wife through a hole in the trunk, monkeys collect what falls and an elephant waits politely.',
  paramDefs,

  // scheme-mode: semantic — bg tints the dark forest, foregrounds give leaves, bills and figs
  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hornbillSize = getParam(options, paramDefs, 'hornbillSize');
    const fruit = getParam(options, paramDefs, 'fruit');
    const canopy = getParam(options, paramDefs, 'canopy');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.52 * hornbillSize, 112 * hornbillSize);
    const [slideX, slideY, firstGuest, tintShift] = rolls(forkRand(rand), 4);
    const seatAt = forkPlaces(rand);
    const leafAt = forkPlaces(rand);
    const figAt = forkPlaces(rand);

    const main = look.brights[0];
    const tone = (hue: number, level: number) => (single ? toned(look, main, level) : near(look, hue, level));
    const green = tone(150, 0.4);
    const gold = tone(44, 0.74);
    const cream = lerpColor(tone(42, 0.9), pale, 0.55);
    const brown = single ? toned(look, main, 0.42) : lerpColor(near(look, 24, 0.44), ink, 0.12);
    const forest = lerpColor(lerpColor(ink, green, single ? 0.1 : 0.34), bg, night ? 0.3 : 0.04);
    const tree: Tree = {
      bark: brown,
      barkLight: lerpColor(brown, gold, 0.42),
      barkDark: lerpColor(brown, ink, 0.4),
      leaves: [lerpColor(green, forest, 0.36), green, lerpColor(green, gold, 0.3), lerpColor(tone(190, 0.42), forest, 0.24)],
      stripe: lerpColor(tone(80, 0.74), pale, 0.2),
      fig: lerpColor(green, gold, 0.68),
      figRipe: tone(4, 0.5),
      black: lerpColor(ink, single ? main : near(look, 225, 0.3), 0.12),
      sheen: lerpColor(ink, tone(210, 0.6), 0.55),
      white: cream,
      bills: single ? [toned(look, main, 0.8), toned(look, main, 0.56), pale] : [gold, near(look, 16, 0.58), lerpColor(gold, pale, 0.45)],
      skins: single ? [toned(look, main, 0.5), toned(look, main, 0.7)] : [near(look, 205, 0.6), near(look, 350, 0.56), near(look, 285, 0.5)],
      fur: single ? toned(look, main, 0.5) : lerpColor(near(look, 28, 0.56), brown, 0.2),
      face: lerpColor(cream, brown, 0.2),
      hide: lerpColor(lerpColor(ink, pale, 0.56), tone(230, 0.5), 0.2),
      moss: lerpColor(green, gold, 0.24),
      hollow: lerpColor(ink, brown, 0.24),
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.012);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [0.8, 0.74];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];
    pen.flat(forest, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // Light that falls between the leaves
    // Slanted light, laid out from the middle of the frame
    const slant = (halfY + 0.1) * 0.45;
    for (let k = Math.floor((-halfX - slant - offX) / 0.5) - 1; k * 0.5 + offX < halfX + slant; k++) {
      const x = k * 0.5 + offX;
      pen.facet(withAlpha(tree.stripe, 0.07), [x + slant, -halfY - 0.1], [x + slant + 0.18, -halfY - 0.1], [x - slant + 0.18, halfY + 0.1], [x - slant, halfY + 0.1]);
    }

    const guests = ['throw', 'catch', 'monkey', 'nest', 'sit', 'fly', 'elephant', 'point', 'hang', 'sit'] as const;
    const rows = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 2];
    for (let row = rows[0]; row <= rows[1]; row++) {
      const base = offY + row * down;
      const [phase, bend] = rolls(leafAt(row, 9000), 2);
      const branch = (x: number) => base + Math.sin(x * (1.2 + bend * 0.4) + phase * TAU) * 0.055 + Math.sin(x * 3.1 + phase * 11) * 0.012;
      const shift = offX + (wrap(row, 2) ? across / 2 : 0);
      const [first, last] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      // Leaves in groups behind the branch
      for (let col = first * 2; col <= last * 2 + 1; col++) {
        const own = rolls(leafAt(row, col), 9);
        const x = shift + (col + 0.5 + (own[0] - 0.5) * 0.5) * across * 0.5;
        const up = col % 2 === 0;
        const y = branch(x);
        const count = Math.round(3 + canopy * 4);
        const heart: Dot = [x, y + (up ? -0.26 : 0.2)];
        pen.limb(tree.barkDark, [[x - 0.06, y], [x - 0.02, mix(y, heart[1], 0.6)], heart], [0.016, 0.012, 0.008], 0.006);
        for (let i = 0; i < count; i++) {
          const a = (up ? -Math.PI / 2 : Math.PI / 2) + ((i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.62 + (own[1] - 0.5) * 0.5);
          pen.at(heart[0], heart[1], (0.2 + own[2 + (i % 6)] * 0.07) * (0.8 + canopy * 0.3), (p) => leaf(p, tree.leaves[wrap(i + col, 4)], lerpColor(tree.leaves[wrap(i + col, 4)], tree.stripe, 0.55)), a, false, 0.05);
        }
      }
      // The branch
      const step = Math.max(0.08, 10 / unit);
      const line: Dot[] = [];
      for (let x = -halfX - 0.3; x < halfX + 0.3 + step; x += step) line.push([x, branch(x) + 0.05]);
      pen.limb(tree.bark, line, line.map(([x]) => 0.052 + Math.sin(x * 4 + phase * 5) * 0.008), 0.014);
      for (let k = Math.floor((-halfX - offX) / 0.2) - 1; offX + k * 0.2 < halfX + 0.2; k++) {
        const x = offX + k * 0.2;
        const y = branch(x) + 0.03 + wrap(k, 3) * 0.018;
        pen.curve(wrap(k, 2) ? tree.barkLight : tree.barkDark, 0.012, [[x, y], [x + 0.07, y + 0.008], [x + 0.14, branch(x + 0.14) + 0.03 + wrap(k, 3) * 0.018]]);
      }
      // Figs in bunches, right on the bark
      for (let col = first * 3; col <= last * 3 + 2; col++) {
        const own = rolls(figAt(row, col), 5);
        if (own[0] > fruit) continue;
        const x = shift + (col + own[1]) * (across / 3);
        const y = branch(x) + 0.12;
        for (const [i, [dx, dy]] of ([[-0.045, 0.0], [0.045, 0.01], [0, 0.055]] as const).entries()) if (i < 1 + own[2] * 3) fig(pen, tree, x + dx, y + dy, 0.034, own[3] + i * 0.2 > 0.5);
      }
      for (let col = first; col <= last; col++) {
        const x = shift + (col + 0.5) * across;
        const y = branch(x);
        if (Math.abs(x) > halfX + 0.8) continue;
        const own = rolls(seatAt(row, col), 5);
        const guest = guests[wrap(col + row * 3 + Math.floor(firstGuest * 10), 10)];
        const casque = wrap(col + row * 2 + Math.floor(own[0] * 2), 4);
        const tint = wrap(col * 2 + row + Math.floor(tintShift * 6), 6);
        const size = 0.56 + own[1] * 0.05;
        const bird = (dx: number, dy: number, manner: Manner, mirror = false, k = size) => pen.at(x + dx, y + dy, k, (p) => drawHornbill(p, tree, manner, casque, tint), 0, mirror, 0.024);
        if (guest === 'throw') {
          bird(-0.06, 0, 'throw');
          // The way of the figs to the neighbour
          const count = Math.round(3 + fruit * 5);
          for (let i = 0; i < count; i++) {
            const t = (i + 0.4) / count;
            fig(pen, tree, mix(x + 0.24, x + across - 0.2, t), y - 0.8 - Math.sin(t * Math.PI) * 0.2, 0.03, i % 2 === 0);
          }
        } else if (guest === 'catch') bird(0.1, 0, 'catch', true);
        else if (guest === 'monkey') {
          pen.at(x, y + 0.01, 0.46, (p) => {
            drawMonkey(p, tree, false);
            // More than it can carry
            for (const [i, [fx, fy]] of ([[-0.12, -0.16], [0, -0.13], [0.12, -0.16], [-0.06, -0.24], [0.07, -0.25]] as const).entries()) fig(p, tree, fx, fy, 0.07, i % 2 === 0);
          }, 0, own[2] < 0.5, 0.028);
        } else if (guest === 'hang') {
          pen.at(x + 0.05, y + 0.06, 0.5, (p) => drawMonkey(p, tree, true), 0, own[2] < 0.5, 0.028);
          fig(pen, tree, x + (own[2] < 0.5 ? -0.16 : 0.26), y + 0.13, 0.038, true);
        } else if (guest === 'elephant') pen.at(x, y + 0.07, 0.68, (p) => drawElephant(p, tree), 0, own[2] < 0.5, 0.02);
        else if (guest === 'nest') {
          // The trunk with the room inside
          const [w, top, t] = [0.17, y - 0.68, x + 0.17];
          pen.form(tree.bark, (c) => {
            c.moveTo(t + 0.02 - w * 0.86, top);
            c.quadraticCurveTo(t + 0.06 - w * 0.6, y - 0.3, t - w * 1.3, y + 0.1);
            c.lineTo(t + 0.14 + w * 1.4, y + 0.1);
            c.quadraticCurveTo(t + 0.1 + w * 0.7, y - 0.3, t + 0.1 + w * 0.9, top);
            c.quadraticCurveTo(t + 0.06, top - 0.07, t + 0.02 - w * 0.86, top);
          });
          for (const [i, dx] of [-0.09, 0.13, 0.19].entries()) pen.curve(i % 2 ? tree.barkLight : tree.barkDark, 0.014, [[t + dx, top + 0.06], [t + dx + 0.02, y - 0.34], [t + dx * 1.3, y - 0.02]]);
          pen.ball(tree.barkLight, t + 0.05, y - 0.38, 0.115, 0.15);
          pen.ball(tree.hollow, t + 0.05, y - 0.38, 0.085, 0.12);
          pen.at(t + 0.12, y - 0.38, 0.42, (p) => drawBill(p, tree, 3, 0.2, tint + 1, false), 0.1, true, 0.03);
          bird(-0.33, 0.01, 'give', false, 0.48);
          fig(pen, tree, t + 0.0, y - 0.26, 0.03, true);
        } else if (guest === 'fly') {
          bird(0, -0.04, 'fly', own[2] < 0.5, size * 0.84);
        } else {
          const mirror = own[2] < 0.5;
          bird(0, 0, 'sit', mirror);
          if (guest === 'point') {
            // Nobody has told it
            const [px, py] = [(0.2 + 0.1 + 0.7) * size, (-0.94 + 0.3) * size];
            fig(pen, tree, x + (mirror ? -px : px) * 0.96, y + py + 0.01, 0.05, true);
          }
        }
      }
    }
    ctx.restore();
  },
};
