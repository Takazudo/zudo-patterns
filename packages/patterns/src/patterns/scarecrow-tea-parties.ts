import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'scarecrowSize', label: 'Scarecrow Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'patches', label: 'Patches', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'party', label: 'Party', min: 0.15, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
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

const BAR = -0.72;

interface Kit {
  look: Look;
  line: string;
  wood: string;
  straw: string;
  sack: string;
  crow: string;
  beak: string;
  cups: string;
  cloths: readonly string[];
}

function tuft(pen: Pen, color: string, x: number, y: number, angle: number, long = 0.1, count = 6, wide = 0.9) {
  for (let i = 0; i < count; i++) {
    const a = angle + (count > 1 ? i / (count - 1) - 0.5 : 0) * wide;
    const far = long * (0.75 + ((i * 5) % 4) * 0.13);
    const [tx, ty] = polar(far, a, x, y);
    pen.line(pen.look.ink, 0.024, [x, y], [tx, ty]);
  }
  for (let i = 0; i < count; i++) {
    const a = angle + (count > 1 ? i / (count - 1) - 0.5 : 0) * wide;
    pen.line(i % 3 ? color : light(pen.look, color, 0.45), 0.014, polar(-0.005, a, x, y), polar(long * (0.75 + ((i * 5) % 4) * 0.13) - 0.005, a, x, y));
  }
}

// ── Tea ─────────

function cup(pen: Pen, kit: Kit, x: number, y: number, size: number, color: string, steam = true) {
  pen.at(x, y, size, (p) => {
    p.stroke(kit.line, 0.3, (c) => c.arc(0.56, -0.5, 0.26, -1.4, 1.7));
    p.stroke(color, 0.14, (c) => c.arc(0.56, -0.5, 0.26, -1.4, 1.7));
    p.form(color, (c) => {
      c.moveTo(-0.6, -0.86);
      c.bezierCurveTo(-0.56, -0.2, -0.34, 0, 0, 0);
      c.bezierCurveTo(0.34, 0, 0.56, -0.2, 0.6, -0.86);
      c.closePath();
    });
    p.ball(near(kit.look, 28, 0.42), 0, -0.86, 0.58, 0.15, 0, 0.08);
    for (const s of [-0.26, 0, 0.26]) p.disc(kit.look.pale, s, -0.44 + Math.abs(s) * 0.4, 0.07);
    if (steam) for (const s of [-0.18, 0.18]) p.curve(withAlpha(kit.look.pale, 0.9), 0.1, [[s, -1.15], [s + 0.12, -1.4], [s - 0.08, -1.62], [s + 0.06, -1.86]]);
  }, 0, false, 0.1);
}
function teapot(pen: Pen, kit: Kit, x: number, y: number, size: number, color: string, turn = 0, mirror = false) {
  pen.at(x, y, size, (p) => {
    p.stroke(kit.line, 0.32, (c) => c.arc(-0.92, -0.62, 0.42, 1, 5.2));
    p.stroke(color, 0.17, (c) => c.arc(-0.92, -0.62, 0.42, 1, 5.2));
    p.limb(color, [[0.62, -0.4], [1.06, -0.56], [1.3, -1.06]], [0.24, 0.15, 0.1]);
    p.ball(color, 0, -0.6, 0.92, 0.66);
    p.form(light(kit.look, color, 0.3), (c) => {
      c.moveTo(-0.44, -1.12);
      c.quadraticCurveTo(0, -1.52, 0.44, -1.12);
      c.closePath();
    });
    p.ball(near(kit.look, 44, 0.72), 0, -1.42, 0.12);
    for (let i = 0; i < 5; i++) p.disc(kit.look.pale, -0.56 + i * 0.28, -0.52 + (i % 2) * 0.14, 0.09);
  }, turn, mirror, 0.09);
}
function cake(pen: Pen, kit: Kit, x: number, y: number, size: number, color: string) {
  const { look } = kit;
  pen.at(x, y, size, (p) => {
    p.box(look.pale, -0.12, -0.4, 0.24, 0.4);
    p.ball(look.pale, 0, -0.42, 0.95, 0.16);
    p.box(color, -0.68, -1.02, 1.36, 0.58, 0.06);
    p.form(look.pale, (c) => {
      c.moveTo(-0.74, -1.08);
      c.lineTo(0.74, -1.08);
      for (let i = 0; i < 5; i++) c.quadraticCurveTo(0.74 - (i + 0.5) * 0.296, -0.62, 0.74 - (i + 1) * 0.296, -0.92);
      c.closePath();
    });
    for (const k of [-0.42, 0, 0.42]) p.ball(near(look, 4, 0.48), k, -1.18, 0.14);
  }, 0, false, 0.08);
}

// ── Crows. One unit is as high as a crow. ─────────

const CROWS = 11;
function crow(pen: Pen, kit: Kit, x: number, y: number, size: number, kind: number, mirror = false, turn = 0) {
  const { look, crow: black, beak, line, cloths } = kit;
  const shine = light(look, black, 0.28);
  const bright = cloths[wrap(kind, cloths.length)];
  pen.at(x, y, size, (p) => {
    for (const [a, b] of [[-0.02, -0.08], [0.14, 0.1]]) {
      p.line(beak, 0.05, [a, -0.24], [b, 0]);
      p.line(beak, 0.045, [b - 0.08, 0.01], [b + 0.12, 0.01]);
    }
    p.poly(black, [[-0.3, -0.36], [-0.72, -0.16], [-0.66, -0.06], [-0.24, -0.22]]);
    p.blob(black, [[0.12, -0.7], [0.3, -0.48], [0.18, -0.24], [-0.1, -0.18], [-0.4, -0.3], [-0.2, -0.54]]);
    const wings = kind === 1 || kind === 7;
    if (!wings) {
      p.blob(shine, [[0.06, -0.52], [0.08, -0.34], [-0.2, -0.25], [-0.52, -0.22], [-0.26, -0.44]], 0.03);
      for (const k of [0, 1]) p.line(black, 0.025, [-0.02 - k * 0.1, -0.33 + k * 0.02], [-0.32 - k * 0.04, -0.26]);
    }
    if (kind === 3) p.poly(bright, [[0.14, -0.6], [0.36, -0.62], [0.34, -0.4], [0.2, -0.52], [0.06, -0.42], [0.04, -0.62]], 0.025);
    p.poly(beak, kind === 5 ? [[0.32, -0.9], [0.62, -0.98], [0.44, -0.84], [0.58, -0.7], [0.3, -0.74]] : [[0.32, -0.92], [0.68, -0.8], [0.32, -0.74]], 0.03);
    p.ball(black, 0.17, -0.82, 0.2, 0.19);
    if (kind === 4 || kind === 8) p.arc(beak, 0.035, 0.22, -0.84, 0.06, 0.1, Math.PI - 0.1);
    else p.disc(beak, 0.23, -0.86, 0.04);
    for (const k of [-0.1, 0, 0.1]) if (kind !== 0 && kind !== 6 && kind !== 9) p.line(black, 0.04, [0.08 + k * 0.4, -0.99], [0.0 + k, -1.1 + Math.abs(k) * 0.4]);
    if (kind === 0) { // A gentleman
      p.box(bright, -0.02, -1.24, 0.3, 0.26, 0.02, 0.03);
      p.box(bright, -0.12, -1.02, 0.5, 0.06, 0.03, 0.03);
    } else if (kind === 1) { // Lifts a cup
      p.limb(shine, [[0.0, -0.46], [0.26, -0.44], [0.46, -0.56]], [0.12, 0.09, 0.05], 0.03);
      cup(p, kit, 0.54, -0.5, 0.2, bright, true);
    } else if (kind === 2) for (let i = 0; i < 6; i++) p.ball(look.pale, 0.0 + i * 0.065, -0.62 + Math.sin((i / 5) * Math.PI) * 0.1, 0.045, undefined, 0, 0.018); // Pearls
    else if (kind === 5) for (const [dx, dy] of [[0.7, -1.06], [0.86, -0.82]]) { // Sings
      p.ball(bright, dx, dy, 0.07, 0.055, -0.4, 0.02);
      p.line(bright, 0.035, [dx + 0.06, dy], [dx + 0.06, dy - 0.2], [dx + 0.15, dy - 0.16]);
    } else if (kind === 6) { // Straw hat with a flower
      p.ball(kit.straw, 0.15, -0.98, 0.34, 0.07, 0.1, 0.03);
      p.ball(kit.straw, 0.14, -1.06, 0.17, 0.12, 0.1, 0.03);
      p.ball(bright, 0.28, -1.04, 0.06, undefined, 0, 0.02);
    } else if (kind === 7) { // Brings the thread
      p.limb(shine, [[-0.02, -0.46], [-0.26, -0.72], [-0.52, -0.86]], [0.14, 0.13, 0.03], 0.03);
      p.box(bright, 0.62, -0.88, 0.16, 0.18, 0.01, 0.025);
      for (const dy of [-0.92, -0.71]) p.box(kit.wood, 0.58, dy, 0.24, 0.05, 0.01, 0.02);
    } else if (kind === 8) p.poly(bright, [[-0.06, -0.96], [0.1, -1.44], [0.36, -1.0]], 0.03); // Sleeps in a pointed cap
    else if (kind === 9) { // Reads with spectacles
      for (const dx of [0.2, 0.42]) p.ball(light(look, near(look, 205, 0.7), 0.4), dx, -0.86, 0.085, undefined, 0, 0.03);
      p.line(line, 0.03, [0.27, -0.87], [0.35, -0.87]);
    } else if (kind === 10) { // Carries a spoon
      p.line(lerpColor(look.ink, look.pale, 0.7), 0.05, [0.5, -0.8], [0.62, -0.42]);
      p.ball(lerpColor(look.ink, look.pale, 0.7), 0.66, -0.32, 0.09, 0.13, -0.3, 0.025);
    }
  }, turn, mirror, 0.045);
}

// ── Heads, with a radius of one ─────────

type Face = 'smile' | 'laugh' | 'sleep' | 'open';
function drawFace(pen: Pen, base: string, mood: Face, y = 0, stitched = false) {
  const { look } = pen;
  const dark = distinct(base, [look.ink, look.pale], 90);
  for (const s of [-1, 1]) {
    pen.disc(lerpColor(base, look.single ? dark : near(look, 8, 0.52), look.single ? 0.18 : 0.42), s * 0.58, y + 0.24, 0.19, 0.14);
    if (mood === 'sleep') pen.arc(dark, 0.11, s * 0.36, y - 0.12, 0.17, 0.1, Math.PI - 0.1);
    else if (mood === 'laugh') pen.arc(dark, 0.11, s * 0.36, y + 0.02, 0.17, Math.PI + 0.1, TAU - 0.1);
    else pen.disc(dark, s * 0.36, y - 0.05, 0.13, 0.16);
  }
  if (mood === 'open') pen.disc(dark, 0, y + 0.44, 0.13, 0.16);
  else {
    pen.arc(dark, 0.1, 0, y + 0.18, 0.42, 0.14 * Math.PI, 0.86 * Math.PI);
    if (stitched) for (let i = 0; i < 5; i++) {
      const a = Math.PI * (0.2 + i * 0.15);
      pen.line(dark, 0.055, polar(0.36, a, 0, y + 0.18), polar(0.49, a, 0, y + 0.18));
    }
  }
}

const HEADS = 9;
/** Returns whether a hat fits on it */
function drawHeadOf(pen: Pen, kit: Kit, kind: number, mood: Face, color: string): boolean {
  const { look, sack, straw, line } = kit;
  const orange = near(look, 26, 0.6);
  if (kind === 0 || kind === 5) { // A sack, or a pillow with wool for hair
    if (kind === 5) for (const s of [-1, 1]) pen.limb(near(look, 12, 0.5), [[s * 0.7, -0.4], [s * 1.16, 0.3], [s * 1.06, 1.1]], [0.26, 0.24, 0.12]);
    pen.blob(sack, [[0, -1.05], [0.7, -0.86], [0.98, -0.1], [0.76, 0.7], [0.24, 1], [-0.24, 1], [-0.76, 0.7], [-0.98, -0.1], [-0.7, -0.86]]);
    if (kind === 5) for (let i = 0; i < 7; i++) pen.ball(near(look, 12, 0.5), -0.72 + i * 0.24, -0.86 + Math.abs(i - 3) * 0.12, 0.2);
    else {
      pen.box(color, -0.92, -0.72, 0.42, 0.4, 0.02, 0.06);
      for (const k of [0, 1, 2]) pen.line(line, 0.05, [-0.86 + k * 0.14, -0.78], [-0.86 + k * 0.14, -0.64]);
    }
    drawFace(pen, sack, mood, 0.04, kind === 0);
    return true;
  }
  if (kind === 1) { // A pumpkin
    for (const [x, w] of [[-0.66, 0.5], [0.66, 0.5], [-0.32, 0.56], [0.32, 0.56], [0, 0.5]]) pen.ball(orange, x, 0.04, w, 0.86);
    pen.limb(near(look, 110, 0.4), [[0, -0.8], [0.06, -1.1], [0.26, -1.26]], [0.16, 0.12, 0.12]);
    drawFace(pen, orange, mood, 0.08);
    return false;
  }
  if (kind === 2) { // A bucket, upside down
    const tin = lerpColor(look.ink, look.pale, 0.7);
    pen.curve(line, 0.1, [[-0.94, 0.7], [-1.24, 1.1], [0, 1.5], [1.24, 1.1], [0.94, 0.7]]);
    pen.poly(tin, [[-0.68, -0.96], [0.68, -0.96], [0.96, 0.86], [-0.96, 0.86]]);
    pen.poly(color, [[-0.72, -0.74], [0.72, -0.74], [0.77, -0.44], [-0.77, -0.44]], 0.06);
    pen.box(tin, -1.02, 0.7, 2.04, 0.22, 0.08);
    drawFace(pen, tin, mood, 0.06);
    return false;
  }
  if (kind === 3) { // A turnip
    const skin = lerpColor(look.pale, near(look, 320, 0.6), look.single ? 0 : 0.16);
    for (const a of [-2.2, -1.75, -1.35, -0.95]) pen.limb(near(look, 125, 0.46), [[0, -0.7], polar(0.7, a, 0, -0.75), polar(1.15, a + 0.12, 0, -0.75)], [0.09, 0.24, 0.07]);
    const shape = (c: Ctx) => traceSmooth(c, [[0, -0.9], [0.74, -0.76], [1.0, -0.08], [0.6, 0.66], [0, 1.02], [-0.6, 0.66], [-1.0, -0.08], [-0.74, -0.76]]);
    pen.form(skin, shape);
    pen.clip(shape, () => pen.disc(near(look, 320, 0.5), 0, -1.0, 1.2, 0.68));
    drawFace(pen, skin, mood, 0.12);
    return false;
  }
  if (kind === 4) { // A flower pot, in bloom
    for (const [x, y, i] of [[-0.5, -1.3, 0], [0.5, -1.26, 1], [0, -1.62, 2]]) {
      pen.line(near(look, 125, 0.42), 0.12, [0, -0.7], [x, y]);
      for (let k = 0; k < 6; k++) pen.ball(kit.cloths[wrap(i, kit.cloths.length)], ...polar(0.24, (k / 6) * TAU, x, y), 0.17, undefined, 0, 0.05);
      pen.disc(near(look, 46, 0.76), x, y, 0.15);
    }
    const clay = near(look, 16, 0.5);
    pen.poly(clay, [[-0.88, -0.6], [0.88, -0.6], [0.6, 0.94], [-0.6, 0.94]]);
    pen.box(clay, -1.02, -0.92, 2.04, 0.42, 0.08);
    drawFace(pen, clay, mood, 0.1);
    return false;
  }
  if (kind === 6) { // A teapot
    pen.stroke(line, 0.36, (c) => c.arc(-1.02, 0, 0.42, 1, 5.2));
    pen.stroke(color, 0.18, (c) => c.arc(-1.02, 0, 0.42, 1, 5.2));
    pen.limb(color, [[0.7, 0.24], [1.24, 0.06], [1.46, -0.5]], [0.26, 0.17, 0.13]);
    pen.ball(color, 0, 0.06, 1, 0.86);
    pen.form(light(look, color, 0.35), (c) => {
      c.moveTo(-0.56, -0.66);
      c.quadraticCurveTo(0, -1.2, 0.56, -0.66);
      c.closePath();
    });
    pen.ball(near(look, 44, 0.72), 0, -1.08, 0.16);
    drawFace(pen, color, mood, 0.02);
    return false;
  }
  if (kind === 7) { // A melon
    const rind = near(look, 125, 0.5);
    const shape = (c: Ctx) => c.ellipse(0, 0, 0.98, 0.96, 0, 0, TAU);
    pen.form(rind, shape);
    pen.clip(shape, () => {
      for (const x of [-0.84, -0.44, 0, 0.44, 0.84]) pen.curve(deep(look, rind, 0.34), 0.12, [[x * 0.4, -1], [x + 0.06, -0.5], [x * 1.1 - 0.05, 0], [x + 0.06, 0.5], [x * 0.4, 1]]);
      pen.disc(rind, 0, 0.12, 0.72, 0.56);
    });
    drawFace(pen, rind, mood, 0.04);
    return true;
  }
  // A bundle of straw
  pen.ball(straw, 0, 0, 0.94, 0.98);
  for (let i = 0; i < 11; i++) tuft(pen, straw, ...polar(0.7, Math.PI * (0.95 + i * 0.11)), Math.PI * (0.95 + i * 0.11), 0.6, 2, 0.4);
  drawFace(pen, straw, mood, 0.06);
  return true;
}

function drawHatOf(pen: Pen, kit: Kit, kind: number, color: string) {
  const { look, straw, line } = kit;
  const band = distinct(kind === 0 ? straw : color, [near(look, 4, 0.46), look.pale, look.ink], 80);
  if (kind === 0) {
    pen.poly(straw, [[-1.6, -0.56], [-1.1, -0.72], [1.1, -0.72], [1.7, -0.5], [1.2, -0.46], [0.9, -0.36], [0.4, -0.48], [-0.5, -0.38], [-1.1, -0.44]]);
    pen.poly(straw, [[-0.76, -0.66], [-0.6, -1.5], [0.1, -1.66], [0.62, -1.44], [0.78, -0.66]]);
    pen.poly(band, [[-0.77, -0.64], [-0.72, -0.92], [0.73, -0.92], [0.79, -0.64]], 0.05);
  } else if (kind === 1) {
    pen.box(color, -0.7, -1.9, 1.4, 1.3, 0.08);
    pen.box(color, -1.24, -0.74, 2.48, 0.22, 0.1);
    pen.flat(band, -0.68, -1.04, 1.36, 0.26);
    pen.line(line, 0.07, [-0.7, -1.5], [-0.3, -1.42], [-0.5, -1.3]);
  } else if (kind === 2) {
    pen.form(color, (c) => {
      c.moveTo(1.08, 0.34);
      c.bezierCurveTo(1.3, -1.5, -1.3, -1.5, -1.08, 0.34);
      c.quadraticCurveTo(-0.7, -0.44, 0, -0.5);
      c.quadraticCurveTo(0.7, -0.44, 1.08, 0.34);
    });
    for (const [x, y] of [[-0.6, -0.72], [0, -0.84], [0.6, -0.72], [-0.92, -0.26], [0.92, -0.26]]) pen.disc(band, x, y, 0.1);
  } else if (kind === 3) for (let i = 0; i < 7; i++) {
    const [x, y] = polar(0.98, Math.PI * (1.1 + i * 0.133), 0, 0.08);
    const tone = kit.cloths[i % kit.cloths.length];
    for (let k = 0; k < 5; k++) pen.ball(tone, ...polar(0.17, (k / 5) * TAU, x, y), 0.13, undefined, 0, 0.04);
    pen.disc(look.pale, x, y, 0.1);
  } else if (kind === 4) { // A nest
    tuft(pen, straw, 0, -0.76, -Math.PI / 2, 1, 14, 2.9);
    pen.blob(lerpColor(straw, look.ink, 0.25), [[-1.05, -1.08], [0, -0.98], [1.05, -1.08], [0.76, -0.62], [0, -0.52], [-0.76, -0.62]]);
    for (const x of [-0.42, 0.05, 0.5]) pen.ball(light(look, near(look, 195, 0.7), 0.4), x, -1.12, 0.21, 0.28);
    pen.curve(line, 0.05, [[-0.86, -0.92], [-0.3, -0.78], [0.3, -0.84], [0.86, -0.92]]);
  } else if (kind === 5) { // A saucepan
    const tin = lerpColor(look.ink, look.pale, 0.56);
    pen.limb(kit.wood, [[0.9, -0.76], [2.1, -0.94]], [0.12, 0.14]);
    pen.box(tin, -0.96, -1.36, 1.92, 0.82, [0.24, 0.24, 0.04, 0.04]);
    pen.flat(light(look, tin, 0.5), -0.72, -1.16, 0.2, 0.44);
  }
}

// ── A scarecrow. One unit is about its height, and it stands on y = 0. ─────────

type Held = ((pen: Pen) => void) | null;
interface Guise {
  coat: string;
  trim: string;
  low: string;
  hat: string;
  head: number;
  hatKind: number;
  cloth: number;
  skirt: boolean;
  mood: Face;
  nod: number;
}

function scarecrow(pen: Pen, kit: Kit, guise: Guise, patches: number, rand: Rand, hands: readonly [Held, Held]) {
  const { look, line, wood, straw, cloths } = kit;
  const { coat, trim, low } = guise;
  pen.box(wood, -0.03, -0.8, 0.06, 0.88, 0.01);
  // Legs are only clothes
  if (guise.skirt) {
    for (const x of [-0.13, 0, 0.13]) tuft(pen, straw, x, -0.12, Math.PI / 2, 0.1, 5);
    const hem: Dot[] = Array.from({ length: 11 }, (_, i): Dot => [0.27 - i * 0.054, i % 2 ? -0.05 : -0.11]);
    const skirt: Dot[] = [[-0.13, -0.42], [0.13, -0.42], ...hem];
    pen.poly(low, skirt);
    for (let i = 0; i < 5; i++) pen.line(deep(look, low, 0.25), 0.014, [-0.08 + i * 0.04, -0.3], [-0.19 + i * 0.095, -0.13]);
  } else for (const s of [-1, 1]) {
    tuft(pen, straw, s * 0.1, -0.08, Math.PI / 2, 0.09, 6);
    pen.poly(low, [[s * 0.005, -0.4], [s * 0.15, -0.4], [s * 0.17, -0.09], [s * 0.135, -0.05], [s * 0.1, -0.1], [s * 0.065, -0.05], [s * 0.035, -0.1]]);
  }
  pen.box(wood, -0.53, BAR - 0.026, 1.06, 0.052, 0.012);
  for (const s of [-1, 1]) {
    tuft(pen, straw, s * 0.415, BAR, s > 0 ? 0 : Math.PI, 0.1, 6, 1.5);
    // A stuffed glove
    const glove = distinct(coat, [cloths[1 % cloths.length], cloths[0], look.pale, look.ink], 80);
    for (let k = 0; k < 4; k++) pen.limb(glove, [[s * 0.53, BAR], polar(0.075, (s > 0 ? 0 : Math.PI) + s * (-0.75 + k * 0.5), s * 0.53, BAR)], [0.022, 0.017], 0.012);
    pen.ball(glove, s * 0.52, BAR, 0.042);
  }
  const half = (s: number): Dot[] => ([[0.05, -0.81], [0.42, -0.79], [0.4, -0.75], [0.435, -0.72], [0.4, -0.69], [0.425, -0.65], [0.3, -0.625], [0.165, -0.58], [0.15, -0.42], [0.2, -0.24], [0.155, -0.27], [0.12, -0.21], [0.075, -0.265], [0.03, -0.215]] as Dot[]).map(([x, y]): Dot => [x * s, y]);
  const outline = [...half(1), ...half(-1).reverse()];
  const shape = (c: Ctx) => {
    outline.forEach((dot) => c.lineTo(...dot));
    c.closePath();
  };
  pen.form(coat, shape);
  pen.clip(shape, () => {
    if (guise.cloth === 1) for (let i = 0; i < 18; i++) pen.flat(trim, -0.45 + i * 0.052, -0.9, 0.02, 0.8);
    if (guise.cloth === 2) for (let j = 0; j < 10; j++) for (let i = 0; i < 14; i++) pen.disc(trim, -0.45 + i * 0.07 + (j % 2) * 0.035, -0.8 + j * 0.065, 0.015);
    if (guise.cloth === 3) for (let i = 0; i < 14; i++) {
      pen.flat(withAlpha(trim, 0.6), -0.46 + i * 0.075, -0.9, 0.032, 0.8);
      pen.flat(withAlpha(trim, 0.6), -0.5, -0.82 + i * 0.075, 1, 0.032);
    }
  });
  for (let i = 0; i < 9; i++) {
    const [there, tone, turn, size, dx] = rolls(rand, 5);
    if (there > patches) continue;
    const [px, py] = ([[-0.09, -0.48], [0.31, -0.71], [0.1, -0.33], [-0.27, -0.7], [0.07, -0.62], [-0.1, -0.3], [guise.skirt ? 0.12 : 0.1, -0.17], [guise.skirt ? -0.1 : -0.1, -0.15], [0.0, -0.46]] as const)[i];
    const side = 0.042 + size * 0.016;
    pen.at(px + (dx - 0.5) * 0.02, py, side, (patch) => {
      patch.box(distinct(coat, [cloths[Math.floor(tone * cloths.length)], ...cloths, look.pale], 70), -1, -0.9, 2, 1.8, 0.1, 0.18);
      for (const [a, b] of [[-0.5, -0.9], [0.5, -0.9], [-0.5, 0.9], [0.5, 0.9], [-1, 0], [1, 0]]) patch.line(line, 0.18, [a * 0.86, b * 0.8], [a * (Math.abs(a) === 1 ? 1.3 : 1), b * 1.28]);
    }, (turn - 0.5) * 0.7);
  }
  // Rope, buttons, and straw that looks out where it should not
  tuft(pen, straw, 0.03, -0.4, 0.35, 0.09, 5);
  pen.line(line, 0.036, [-0.155, -0.415], [0.155, -0.415]);
  pen.line(light(look, straw, 0.3), 0.02, [-0.155, -0.415], [0.155, -0.415]);
  for (const y of [-0.7, -0.6, -0.5]) pen.ball(trim, 0, y, 0.017, undefined, 0, 0.008);
  for (const a of [0.55, 2.6]) tuft(pen, straw, 0, -0.8, a, 0.13, 5);
  hands.forEach((held, i) => held && pen.at((i ? 1 : -1) * 0.55, BAR, 1, held));
  pen.at(0, -0.82, 1, (neck) => {
    neck.at(0, -0.135, 0.155, (head) => {
      if (drawHeadOf(head, kit, guise.head, guise.mood, guise.hat)) drawHatOf(head, kit, guise.hatKind, guise.hat);
    }, 0, false, 0.095);
    neck.line(line, 0.03, [-0.045, 0.008], [0.045, 0.008]);
    neck.line(trim, 0.016, [-0.045, 0.008], [0.045, 0.008]);
  }, guise.nod);
}

interface Act {
  /** The whole pole leans, when somebody dances */
  tilt?: number;
  lift?: number;
  mood?: Face;
  nod?: number;
  hatKind?: number;
  hands: (kit: Kit, colors: readonly string[]) => readonly [Held, Held];
  /** Drawn over the scarecrow */
  more?: (pen: Pen, kit: Kit, colors: readonly string[], guests: (i: number) => boolean) => void;
}

const perch = (pen: Pen, kit: Kit, x: number, kind: number, mirror = false, size = 0.24) => crow(pen, kit, x, BAR - 0.07, size, kind, mirror);
const ACTS: readonly Act[] = [
  { // Pours tea from a great height
    mood: 'smile',
    nod: 0.12,
    hands: (kit, colors) => [null, (pen) => {
      pen.line(near(kit.look, 28, 0.46), 0.016, [0.25, 0.07], [0.258, 0.5]);
      teapot(pen, kit, 0.04, 0.13, 0.13, colors[0], 0.55);
    }],
    more: (pen, kit, colors, guest) => {
      pen.box(kit.wood, 0.64, -0.2, 0.34, 0.2, 0.01);
      pen.box(colors[1], 0.6, -0.24, 0.42, 0.06, 0.015);
      cup(pen, kit, 0.81, -0.24, 0.12, kit.cups, false);
      if (guest(0)) perch(pen, kit, -0.3, 1);
    },
  },
  { // Reads to the birds
    mood: 'open',
    nod: 0.1,
    hands: (kit, colors) => [null, (pen) => pen.at(0.02, -0.03, 1, (book) => {
      book.poly(colors[0], [[-0.17, -0.17], [0, -0.13], [0.17, -0.17], [0.17, 0.08], [0, 0.12], [-0.17, 0.08]]);
      for (const s of [-1, 1]) {
        book.poly(kit.look.pale, [[0, -0.12], [s * 0.15, -0.155], [s * 0.15, 0.055], [0, 0.095]], 0.01);
        for (const y of [-0.09, -0.045, 0]) book.line(withAlpha(kit.line, 0.7), 0.009, [s * 0.03, y + 0.01], [s * 0.125, y - 0.014]);
      }
    }, 0.14)],
    more: (pen, kit, _, guest) => {
      if (guest(0)) perch(pen, kit, -0.46, 9, false, 0.23);
      if (guest(1)) perch(pen, kit, -0.25, 4, false, 0.2);
      if (guest(2)) crow(pen, kit, 0.5, 0.06, 0.26, 2, true);
    },
  },
  { // Dances with a pitchfork
    tilt: -0.2,
    lift: 0.06,
    mood: 'laugh',
    hands: (kit, colors) => [null, (pen) => pen.at(0, 0, 1, (fork) => {
      const iron = lerpColor(kit.look.ink, kit.look.pale, 0.5);
      fork.line(kit.line, 0.05, [0, 0.66], [0, -0.22]);
      fork.line(kit.wood, 0.028, [0, 0.66], [0, -0.22]);
      fork.stroke(kit.line, 0.042, (c) => {
        c.moveTo(-0.11, -0.46);
        c.lineTo(-0.11, -0.3);
        c.quadraticCurveTo(-0.1, -0.22, 0, -0.22);
        c.quadraticCurveTo(0.1, -0.22, 0.11, -0.3);
        c.lineTo(0.11, -0.46);
        c.moveTo(0, -0.22);
        c.lineTo(0, -0.48);
      });
      fork.stroke(iron, 0.02, (c) => {
        c.moveTo(-0.11, -0.46);
        c.lineTo(-0.11, -0.3);
        c.quadraticCurveTo(-0.1, -0.22, 0, -0.22);
        c.quadraticCurveTo(0.1, -0.22, 0.11, -0.3);
        c.lineTo(0.11, -0.46);
        c.moveTo(0, -0.22);
        c.lineTo(0, -0.48);
      });
      for (const s of [-1, 1]) fork.poly(colors[0], [[0, 0.1], [s * 0.12, 0.03], [s * 0.12, 0.17]]);
      fork.curve(colors[0], 0.03, [[0, 0.12], [-0.06, 0.28], [0.03, 0.42]]);
    }, 0.42)],
    more: (pen, kit, _, guest) => {
      if (guest(0)) crow(pen, kit, -0.52, 0.16, 0.24, 5);
    },
  },
  { // Mends the coat
    mood: 'smile',
    nod: -0.18,
    hands: (kit, colors) => [(pen) => {
      pen.curve(colors[0], 0.014, [[-0.02, 0.05], [0.12, 0.36], [0.34, 0.2], [0.46, 0.24]]);
      pen.line(kit.line, 0.026, [-0.03, 0.0], [-0.05, 0.16]);
      pen.line(lerpColor(kit.look.ink, kit.look.pale, 0.8), 0.012, [-0.03, 0.0], [-0.05, 0.16]);
    }, null],
    more: (pen, kit, colors, guest) => {
      pen.at(-0.06, -0.47, 0.09, (patch) => {
        patch.box(colors[0], -1, -0.9, 2, 1.8, 0.1, 0.13);
        for (const [a, b] of [[-0.5, -0.9], [0.5, -0.9], [-1, 0.3], [1, 0.3]]) patch.line(kit.line, 0.13, [a * 0.86, b * 0.8], [a * 1.24, b * 1.24]);
      }, 0.2);
      if (guest(0)) perch(pen, kit, 0.36, 7, true, 0.26);
    },
  },
  { // A nest instead of a hat, and an umbrella over it
    hatKind: 4,
    mood: 'smile',
    hands: (kit, colors) => [null, (pen) => {
      pen.line(kit.line, 0.036, [0, 0.08], [-0.24, -0.66]);
      pen.line(kit.wood, 0.018, [0, 0.08], [-0.24, -0.66]);
      pen.at(-0.24, -0.62, 1, (top) => {
        for (let i = 0; i < 6; i++) top.form(i % 2 ? kit.look.pale : colors[0], (c) => {
          const [a, b] = [-0.42 + i * 0.14, -0.28 + i * 0.14];
          c.moveTo(0, -0.24);
          c.quadraticCurveTo(a * 0.9, -0.2, a, 0.06);
          c.quadraticCurveTo((a + b) / 2, -0.0, b, 0.06);
          c.quadraticCurveTo(b * 0.9, -0.2, 0, -0.24);
        }, 0.014);
      }, -0.2);
    }],
    more: (pen, kit, _, guest) => {
      if (guest(0)) perch(pen, kit, -0.34, 6);
      if (guest(1)) crow(pen, kit, 0.46, 0.07, 0.2, 8, true);
    },
  },
  { // Flies a kite
    mood: 'laugh',
    nod: 0.1,
    hands: (kit, colors) => [null, (pen) => {
      pen.curve(kit.line, 0.011, [[0, 0], [0.12, -0.2], [0.18, -0.42]]);
      pen.at(0.2, -0.56, 1, (kite) => {
        kite.poly(colors[0], [[0, -0.17], [0.13, 0], [0, 0.2], [-0.13, 0]]);
        kite.facet(kit.look.pale, [0, -0.15], [0.11, 0], [0, 0]);
        kite.facet(kit.look.pale, [0, 0.17], [-0.11, 0], [0, 0]);
        kite.curve(kit.line, 0.011, [[0, 0.2], [-0.07, 0.29], [0.02, 0.36], [-0.05, 0.45]]);
        for (const [x, y] of [[-0.06, 0.28], [0.0, 0.37]]) for (const s of [-1, 1]) kite.facet(colors[1], [x, y], [x + s * 0.045, y - 0.03], [x + s * 0.045, y + 0.03]);
      }, 0.3);
    }],
    more: (pen, kit, _, guest) => {
      if (guest(0)) perch(pen, kit, -0.36, 10);
      if (guest(1)) perch(pen, kit, 0.3, 3, true, 0.21);
    },
  },
  { // Asleep, and somebody small as well
    mood: 'sleep',
    nod: 0.3,
    hands: (kit, colors) => [(pen) => {
      pen.curve(kit.line, 0.012, [[0, 0.02], [-0.02, 0.1]]);
      cup(pen, kit, -0.02, 0.24, 0.11, colors[0], false);
    }, null],
    more: (pen, kit, colors, guest) => {
      pen.poly(colors[1], [[-0.3, -0.76], [0.26, -0.76], [0.32, -0.5], [0.2, -0.46], [0.06, -0.52], [-0.1, -0.46], [-0.24, -0.52]]);
      for (let i = 0; i < 4; i++) pen.line(kit.look.pale, 0.022, [-0.22 + i * 0.14, -0.75], [-0.2 + i * 0.14, -0.52]);
      if (guest(0)) perch(pen, kit, 0.32, 8, true, 0.26);
    },
  },
  { // Juggles turnips
    mood: 'open',
    hands: () => [null, null],
    more: (pen, kit, _, guest) => {
      for (let i = 0; i < 6; i++) {
        const t = i / 5;
        const [x, y] = [mix(-0.62, 0.62, t), BAR - 0.12 - Math.sin(t * Math.PI) * 0.52];
        pen.at(x, y, 0.066, (root) => {
          for (const a of [-2.1, -1.57, -1]) root.limb(near(kit.look, 125, 0.46), [[0, -0.7], polar(1.3, a, 0, -0.6)], [0.2, 0.26], 0.18);
          root.blob(kit.look.pale, [[0, -0.9], [0.9, -0.3], [0.4, 0.6], [0, 1.3], [-0.4, 0.6], [-0.9, -0.3]], 0.2);
          root.disc(near(kit.look, 330, 0.5), 0, -0.52, 0.62, 0.3);
        }, i * 1.1);
      }
      if (guest(0)) crow(pen, kit, 0.44, 0.07, 0.25, 0, true);
    },
  },
  { // A swing for two buckets
    mood: 'laugh',
    hands: (kit, colors) => ([-1, 1] as const).map((s) => (pen: Pen) => {
      pen.curve(kit.line, 0.013, [[-0.1, 0.34], [0, 0.03], [0.1, 0.34]]);
      crow(pen, kit, 0, 0.42, 0.26, s < 0 ? 2 : 0, s > 0);
      pen.poly(colors[s < 0 ? 0 : 1], [[-0.12, 0.32], [0.12, 0.32], [0.085, 0.52], [-0.085, 0.52]]);
      pen.line(kit.look.pale, 0.02, [-0.105, 0.38], [0.105, 0.38]);
    }) as unknown as readonly [Held, Held],
  },
  { // Waters the cabbages
    mood: 'smile',
    nod: 0.14,
    hands: (kit, colors) => [null, (pen) => {
      const wet = light(kit.look, near(kit.look, 205, 0.64), 0.2);
      for (let i = 0; i < 5; i++) pen.line(wet, 0.014, [0.27 + i * 0.012, 0.18], [0.27 + i * 0.05, 0.44 + (i % 2) * 0.06]);
      pen.at(0, 0.1, 1, (can) => {
        can.stroke(kit.line, 0.04, (c) => c.arc(-0.02, -0.08, 0.08, Math.PI, TAU));
        can.limb(colors[0], [[0.08, 0.04], [0.2, -0.02], [0.26, -0.1]], [0.026, 0.02, 0.018]);
        can.poly(colors[0], [[0.2, -0.13], [0.32, -0.08], [0.27, -0.05]], 0.012);
        can.box(colors[0], -0.1, -0.08, 0.19, 0.19, 0.02);
        can.line(kit.look.pale, 0.02, [-0.09, 0], [0.08, 0]);
      }, 0.5);
    }],
    more: (pen, kit, _, guest) => {
      if (guest(0)) perch(pen, kit, -0.34, 5, true);
    },
  },
  { // Carries the cakes along both arms
    mood: 'smile',
    hands: () => [null, null],
    more: (pen, kit, colors, guest) => {
      cake(pen, kit, -0.34, BAR - 0.03, 0.12, colors[0]);
      cup(pen, kit, 0.24, BAR - 0.03, 0.1, colors[0]);
      cup(pen, kit, 0.42, BAR - 0.03, 0.1, colors[1]);
      if (guest(0)) crow(pen, kit, -0.5, 0.07, 0.25, 1);
      if (guest(1)) crow(pen, kit, 0.44, 0.07, 0.22, 10, true);
    },
  },
  { // Polka for one and a half
    tilt: 0.2,
    lift: 0.07,
    mood: 'laugh',
    hands: (kit) => [(pen) => crow(pen, kit, -0.04, 0.3, 0.27, 6, false, -0.2), null],
    more: (pen, kit, colors, guest) => {
      for (const [x, y, i] of [[0.5, -1.0, 0], [0.62, -0.88, 1], [-0.46, -1.02, 2]]) {
        pen.ball(colors[i % 2], x, y, 0.035, 0.027, -0.4, 0.012);
        pen.line(kit.line, 0.016, [x + 0.03, y], [x + 0.03, y - 0.12], [x + 0.08, y - 0.09]);
      }
      if (guest(0)) crow(pen, kit, 0.46, -0.02, 0.22, 3, true);
    },
  },
];

// ── The field ─────────

type Crop = 'cabbage' | 'corn' | 'carrot' | 'sunflower';
function plant(pen: Pen, kit: Kit, crop: Crop, x: number, y: number, size: number) {
  const { look } = kit;
  const leaf = near(look, 125, look.night ? 0.52 : 0.44);
  if (pen.pixel * size < 5) {
    pen.disc(leaf, x, y - size * 0.4, size * 0.6, size * 0.5);
    return;
  }
  pen.at(x, y, size, (p) => {
    if (crop === 'cabbage') {
      for (const [dx, tone] of [[-0.42, 0], [0.42, 0]] as const) p.ball(deep(look, leaf, 0.14 + tone), dx, -0.34, 0.44, 0.36);
      p.ball(light(look, leaf, 0.24), 0, -0.42, 0.42, 0.4);
      p.arc(leaf, 0.09, 0.02, -0.4, 0.2, 2.4, 5.2);
    } else if (crop === 'corn') {
      p.limb(leaf, [[0, 0], [0, -1.7]], [0.09, 0.05]);
      for (const [s, y0] of [[-1, -0.3], [1, -0.6], [-1, -0.9]]) p.limb(leaf, [[0, y0], [s * 0.4, y0 - 0.44], [s * 0.66, y0 - 0.2]], [0.08, 0.1, 0.02]);
      p.ball(near(look, 46, 0.72), 0.14, -1.05, 0.14, 0.32, 0.2);
    } else if (crop === 'carrot') {
      for (const a of [-2.3, -1.9, -1.5, -1.1, -0.8]) p.limb(leaf, [[0, -0.1], polar(0.45, a, 0, -0.1), polar(0.85, a + 0.14, 0, -0.1)], [0.05, 0.09, 0.03]);
      p.ball(near(look, 26, 0.58), 0, -0.05, 0.2, 0.15);
    } else {
      p.limb(leaf, [[0, 0], [0.04, -1.4]], [0.07, 0.05]);
      for (const s of [-1, 1]) p.limb(leaf, [[0, -0.5], [s * 0.4, -0.76]], [0.06, 0.14]);
      for (let i = 0; i < 9; i++) p.ball(near(look, 46, 0.74), ...polar(0.36, (i / 9) * TAU, 0.04, -1.6), 0.17, undefined, 0, 0.05);
      p.ball(near(look, 24, 0.34), 0.04, -1.6, 0.26);
    }
  }, 0, false, 0.07);
}

// scheme-mode: semantic — bg tints sky and soil, foregrounds for clothes, crops and cups
export const scarecrowTeaParties: PatternGenerator = {
  name: 'scarecrow-tea-parties',
  displayName: 'Scarecrow Tea Parties',
  description:
    'Patched scarecrows with pumpkins, sacks, buckets and teapots for heads hold tea parties in the fields: they pour, read to the crows, mend their coats and dance with a pitchfork.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const scarecrowSize = getParam(options, paramDefs, 'scarecrowSize');
    const patches = getParam(options, paramDefs, 'patches');
    const party = getParam(options, paramDefs, 'party');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.36, 74);
    const [slideX, slideY, firstAct, firstHead, firstHue, actStep, headStep] = rolls(forkRand(rand), 7);
    const cellAt = forkPlaces(rand);
    const patchAt = forkPlaces(rand);
    const fieldAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.016);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.86, 1.6];
    const [offX, offY] = [(slideX - 0.5) * across, 0.52 + (slideY - 0.5) * 0.3];
    const colors = look.brights;
    const line = lerpColor(ink, colors[0], 0.05);
    const cloths = colors.map((color, i) => toned(look, color, single ? [0.34, 0.6, 0.48][i % 3] : night ? 0.58 : 0.46));
    const kit: Kit = {
      look,
      line,
      cloths,
      wood: near(look, 26, night ? 0.48 : 0.4),
      straw: near(look, 45, single ? 0.82 : 0.76),
      sack: lerpColor(near(look, 40, 0.74), pale, 0.42),
      crow: lerpColor(ink, single ? pale : near(look, 225, 0.5), night ? 0.32 : 0.12),
      beak: near(look, 40, 0.74),
      cups: pale,
    };
    const actStride = pick([1, 5, 7, 11], actStep);
    const headStride = pick([1, 2, 4, 5, 7, 8], headStep);
    const crops: readonly Crop[] = ['cabbage', 'corn', 'carrot', 'sunflower'];
    const reach = halfX + 0.1;

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const top = ground + 0.36 - down;
      const hue = colors[wrap(row + Math.floor(firstHue * 7), colors.length)];
      const sky = night ? toned(look, lerpColor(bg, hue, 0.4), 0.13) : lerpColor(bg, hue, single ? 0.08 : 0.24);
      const far = night ? toned(look, lerpColor(bg, hue, 0.5), 0.22) : lerpColor(bg, hue, single ? 0.24 : 0.46);
      pen.flat(sky, -reach, top, reach * 2, down);
      const [firstCol, lastCol] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      for (let col = firstCol; col <= lastCol; col++) {
        const [a, b, c0] = rolls(fieldAt(row, col, 1), 3);
        const x = shift + col * across;
        pen.disc(lerpColor(sky, pale, night ? 0.14 : 0.7), x + 0.2 + a, top + 0.24 + b * 0.18, 0.2 + c0 * 0.08, 0.042);
        pen.disc(lerpColor(sky, pale, night ? 0.14 : 0.7), x + 0.36 + a, top + 0.2 + b * 0.18, 0.16, 0.05);
        pen.form(far, (c) => c.ellipse(x + 0.6 + a * 0.4, ground - 0.2, 0.8 + c0 * 0.2, 0.42 + b * 0.1, 0, Math.PI, TAU), 0.009, lerpColor(far, line, 0.35));
        // A few trees far away
        for (const k of [0, 1, 2]) {
          const tx = x + 0.3 + k * 0.14 + a * 0.6;
          pen.line(lerpColor(far, line, 0.5), 0.014, [tx, ground - 0.5], [tx, ground - 0.62]);
          pen.ball(lerpColor(far, near(look, 125, 0.4), 0.45), tx, ground - 0.66 - (k % 2) * 0.03, 0.055, 0.075, 0, 0.008);
        }
      }
      // Each hill has its own crop, and all its furrows run to the top
      for (const pass of [1, 0]) for (let col = firstCol; col <= lastCol; col++) {
        if (wrap(col, 2) !== pass || Math.abs(shift + (col + 0.5) * across) > halfX + across) continue;
        const [rise, kindRoll, tint] = rolls(fieldAt(row, col, 2), 3);
        const x = shift + (col + 0.5) * across;
        const crest = ground - 0.42 - rise * 0.08;
        const wide = across * 0.86;
        const soil = lerpColor(near(look, 28, 0.42), near(look, 60, 0.5), tint * 0.6);
        const base = night ? toned(look, lerpColor(bg, soil, 0.6), 0.22) : lerpColor(lerpColor(bg, pale, 0.2), soil, single ? 0.24 + tint * 0.12 : 0.34 + tint * 0.14);
        const furrow = night ? lerpColor(base, ink, 0.4) : lerpColor(base, single ? ink : soil, single ? 0.2 : 0.42);
        const hill = (c: Ctx) => {
          c.moveTo(x - wide, ground + 0.4);
          c.bezierCurveTo(x - wide * 0.72, crest + 0.02, x - wide * 0.34, crest, x, crest);
          c.bezierCurveTo(x + wide * 0.34, crest, x + wide * 0.72, crest + 0.02, x + wide, ground + 0.4);
          c.closePath();
        };
        pen.form(base, hill, 0.011, line);
        const eye: Dot = [x, crest - 0.12];
        const ray = (k: number, y: number): Dot => [eye[0] + k * (y - eye[1]) * 0.42, y];
        pen.clip(hill, () => {
          for (let k = -8; k <= 8; k++) pen.facet(furrow, ray(k - 0.2, crest - 0.02), ray(k + 0.2, crest - 0.02), ray(k + 0.24, ground + 0.42), ray(k - 0.24, ground + 0.42));
          const crop = crops[wrap(col + row * 2 + Math.floor(kindRoll * 1.4), crops.length)];
          for (const [y, size] of [[crest + 0.06, 0.05], [crest + 0.16, 0.072], [crest + 0.3, 0.1], [ground + 0.02, 0.13]] as const) for (let k = -6; k <= 5; k++) {
            const [px] = ray(k + 0.5, y);
            if (Math.abs(px - x) < wide * 0.94 && Math.abs(px) < reach + 0.1) plant(pen, kit, crop, px, y, size);
          }
        });
      }

      const ends: [Dot, Dot][] = [];
      const cells = Array.from({ length: lastCol - firstCol + 1 }, (_, i) => {
        const col = firstCol + i;
        const [a, b, c0, d, e, f, g, h, k] = rolls(cellAt(row, col), 9);
        const serial = col + row * 5;
        const act = ACTS[wrap(serial * actStride + Math.floor(firstAct * ACTS.length), ACTS.length)];
        const x = shift + col * across;
        const y = ground + 0.05 + (a - 0.5) * 0.06;
        const size = scarecrowSize * (0.96 + b * 0.1);
        const lift = (act.lift ?? 0) * size;
        const tilt = act.tilt ?? (c0 - 0.5) * 0.06;
        const end = (s: number): Dot => [x + size * (s * 0.5 * Math.cos(tilt) - BAR * Math.sin(tilt)), y - lift + size * (s * 0.5 * Math.sin(tilt) + BAR * Math.cos(tilt))];
        ends.push([end(-1), end(1)]);
        return { col, serial, act, x, y: y - lift, size, tilt, lift, d, e, f, g, h, k };
      });
      // Flags hang from hand to hand
      cells.forEach(({ e }, i) => {
        if (i + 1 >= cells.length || e > party) return;
        const [a, b] = [ends[i][1], ends[i + 1][0]];
        const rope = (t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t) + 0.13 * 4 * t * (1 - t)];
        pen.curve(line, 0.011, [0, 0.25, 0.5, 0.75, 1].map(rope));
        for (let k = 0; k < 6; k++) {
          const [x, y] = rope((k + 0.5) / 6);
          pen.poly(k % 2 ? pale : cloths[wrap(i + k, cloths.length)], [[x - 0.045, y], [x + 0.045, y], [x, y + 0.11]], 0.009);
        }
      });
      // Tables between them
      cells.forEach(({ serial, x, y, lift, g, act }) => {
        if (g > party || act === ACTS[0] || Math.abs(x + across / 2) > halfX + 0.7) return;
        const what = wrap(serial * 3 + Math.floor(g * 5), 4);
        pen.at(x + across / 2, y + lift + 0.03, 1, (spot) => {
          const cloth = cloths[wrap(serial, cloths.length)];
          const other = cloths[wrap(serial + 1, cloths.length)];
          const bale = what === 2;
          if (bale) {
            spot.box(kit.straw, -0.25, -0.24, 0.5, 0.24, 0.03);
            for (const k of [-0.12, 0.12]) spot.line(deep(look, kit.straw, 0.4), 0.018, [k, -0.235], [k, -0.005]);
            for (const [tx, ty, a] of [[-0.24, -0.16, 3.1], [0.24, -0.08, 0.1], [-0.18, -0.24, -1.9], [0.2, -0.23, -1.2], [-0.23, -0.02, 2.6]]) tuft(spot, kit.straw, tx, ty, a, 0.08, 4, 1.1);
            for (let k = 0; k < 9; k++) spot.line(deep(look, kit.straw, 0.28), 0.01, [-0.21 + k * 0.05, -0.06 - (k % 3) * 0.05], [-0.17 + k * 0.05, -0.07 - (k % 3) * 0.05]);
          } else {
            for (const s of [-1, 1]) spot.line(line, 0.04, [s * 0.12, -0.2], [s * 0.17, 0]);
            for (const s of [-1, 1]) spot.line(kit.wood, 0.022, [s * 0.12, -0.2], [s * 0.17, 0]);
            spot.form(cloth, (c) => {
              c.moveTo(-0.27, -0.25);
              c.lineTo(0.27, -0.25);
              for (let k = 0; k < 6; k++) c.quadraticCurveTo(0.27 - (k + 0.5) * 0.09, -0.08, 0.27 - (k + 1) * 0.09, -0.15);
              c.closePath();
            });
            for (let k = 0; k < 5; k++) spot.disc(pale, -0.18 + k * 0.09, -0.19 + (k % 2) * 0.025, 0.014);
          }
          const table = bale ? -0.24 : -0.25;
          if (what === 0) {
            teapot(spot, kit, -0.08, table, 0.12, other);
            cup(spot, kit, 0.16, table, 0.09, pale);
          } else if (what === 1) {
            cake(spot, kit, 0.02, table, 0.17, other);
          } else if (what === 2) {
            cup(spot, kit, -0.13, table, 0.09, other);
            crow(spot, kit, 0.1, table, 0.27, wrap(serial * 3, CROWS), serial % 2 === 0);
          } else {
            for (const k of [0, 1, 2]) spot.ball(near(look, [28, 4, 46][k], 0.6), -0.12 + k * 0.1, table - 0.045, 0.05, 0.045, 0, 0.012);
            cup(spot, kit, 0.18, table, 0.085, other);
          }
          if (what !== 2) crow(spot, kit, what === 1 ? -0.38 : 0.4, 0.03, 0.27, wrap(serial * 3 + 4, CROWS), what !== 1);
        });
      });
      for (const { col, serial, act, x, y, size, tilt, lift, d, f, h, k } of cells) {
        if (Math.abs(x) > halfX + 1) continue;
        const head = wrap(serial * headStride + Math.floor(firstHead * HEADS), HEADS);
        const base = wrap(serial * 2 + Math.floor(firstHue * 7), cloths.length);
        const coat = cloths[base];
        const guise: Guise = {
          coat,
          trim: distinct(coat, [f < 0.5 ? pale : cloths[wrap(base + 2, cloths.length)], pale, ink], 80),
          low: distinct(coat, [cloths[wrap(base + 1, cloths.length)], lerpColor(ink, pale, 0.3), pale], 70),
          hat: distinct(coat, [cloths[wrap(base + 3, cloths.length)], ...cloths, pale], 60),
          head: act.hatKind === undefined ? head : [0, 5, 7, 8][wrap(serial, 4)],
          hatKind: act.hatKind ?? Math.floor(d * 4) + (d > 0.85 ? 2 : 0),
          cloth: Math.floor(h * 4),
          skirt: k < 0.36,
          mood: act.mood ?? 'smile',
          nod: act.nod ?? 0,
        };
        const shown = [cloths[wrap(base + 2, cloths.length)], cloths[wrap(base + 3, cloths.length)]];
        pen.disc(withAlpha(ink, 0.24), x, ground + 0.07, 0.3 * size, 0.035);
        const come = [0.2, 0.55, 0.8];
        pen.at(x, y, size, (spot) => {
          scarecrow(spot, kit, guise, patches, patchAt(row, col), act.hands(kit, shown));
          act.more?.(spot, kit, shown, (i) => wrap(serial * 7 + i * 3, 10) / 10 + come[i] * 0.3 < party + 0.25);
        }, tilt);
        // Soil and a weed at the foot of the pole
        pen.blob(night ? lerpColor(ink, near(look, 28, 0.42), 0.6) : near(look, 26, 0.4), [[x - 0.13, ground + 0.11], [x - 0.06, ground + 0.05], [x + 0.06, ground + 0.05], [x + 0.13, ground + 0.11]], 0.012);
      }
      // A fence closes the field
      const plank = lerpColor(kit.wood, night ? ink : pale, night ? 0.2 : 0.25);
      for (const dy of [0.17, 0.25]) pen.form(plank, (c) => c.rect(-reach - 0.1, ground + dy, reach * 2 + 0.2, 0.035), 0.01, line);
      for (let i = Math.floor((-halfX - shift) / 0.31) - 1; i * 0.31 + shift < reach; i++) pen.poly(plank, [[shift + i * 0.31, ground + 0.36], [shift + i * 0.31, ground + 0.14], [shift + i * 0.31 + 0.028, ground + 0.105], [shift + i * 0.31 + 0.056, ground + 0.14], [shift + i * 0.31 + 0.056, ground + 0.36]], 0.01);
    }
    ctx.restore();
  },
};
