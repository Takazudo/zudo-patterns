import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dotSize', label: 'Dot Size', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sceneScale', label: 'Scene Scale', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'suspense', label: 'Suspense', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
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
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.96, 0.76, 0.6, 0.86, 0.68]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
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
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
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
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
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
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = color.startsWith('#') ? deep(look, color, 0.72) : look.ink;
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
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
    ctx.strokeStyle = this.flatColor ?? color;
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

// ── A scene reaches from -1 to 1 across and from -0.8 to 0.8 down. It is drawn three times:
// its light in greys, which become dots; flat colours below the dots; solid shapes above them. ─────────

const grey = (level: number) => {
  const part = Math.round(Math.max(0, Math.min(1, level)) * 255).toString(16).padStart(2, '0');
  return `#${part}${part}${part}`;
};
const WHITE = '#ffffff';
const BLACK = '#000000';

/** Light that fades from its middle */
function glow(pen: Pen, x: number, y: number, r: number, level: number, core = 0.1) {
  const fade = pen.ctx.createRadialGradient(x, y, r * core, x, y, r);
  fade.addColorStop(0, withAlpha(WHITE, level));
  fade.addColorStop(0.5, withAlpha(WHITE, level * 0.42));
  fade.addColorStop(1, withAlpha(WHITE, 0));
  pen.disc(fade, x, y, r);
}
/** A beam between two edges that gets weaker towards the second */
function beam(pen: Pen, a: Dot, b: Dot, c: Dot, d: Dot, from: number, to: number) {
  const [p, q] = [between(a, b, 0.5), between(c, d, 0.5)];
  const fade = pen.ctx.createLinearGradient(p[0], p[1], q[0], q[1]);
  fade.addColorStop(0, withAlpha(WHITE, from));
  fade.addColorStop(1, withAlpha(WHITE, to));
  pen.facet(fade, a, b, c, d);
}
const slope = (pen: Pen, x0: number, y0: number, x1: number, y1: number, from: number, to: number) => {
  const fade = pen.ctx.createLinearGradient(x0, y0, x1, y1);
  fade.addColorStop(0, grey(from));
  fade.addColorStop(1, grey(to));
  return fade;
};

interface Set3 {
  dark: string;
  paper: string;
  /** Two spot colours of the scene */
  spot: string;
  second: string;
  skin: string;
  own: readonly number[];
}
interface Shot {
  light: (pen: Pen, set: Set3) => void;
  flat: (pen: Pen, set: Set3) => void;
  solid: (pen: Pen, set: Set3) => void;
}

const wet = (pen: Pen, top: number, level = 0.2) => {
  pen.flat(slope(pen, 0, top, 0, 0.8, level * 0.4, level), -1.05, top, 2.1, 0.85 - top);
};
const rain = (pen: Pen, color: string, own: readonly number[], count = 26) => {
  for (let i = 0; i < count; i++) {
    const [x, y] = [((own[i % 8] * 9.7 + i * 0.381) % 1) * 2 - 1, ((own[(i + 3) % 8] * 7.3 + i * 0.617) % 1) * 1.3 - 0.75];
    pen.line(color, 0.008, [x, y], [x - 0.03, y + 0.11]);
  }
};

/** Someone in a long coat, one unit tall with the feet at the origin */
function coat(pen: Pen, { dark, paper, spot, skin }: Set3, { back = false, stride = 0 } = {}) {
  const cut = lerpColor(dark, paper, 0.5);
  for (const side of [-1, 1]) {
    pen.facet(dark, [side * 0.02, -0.2], [side * 0.11, -0.2], [side * (0.09 + stride), -0.02], [side * (0.03 + stride), -0.02]);
    pen.form(dark, (c) => c.ellipse(side * (0.075 + stride), -0.015, 0.075, 0.03, 0, 0, TAU), 0);
  }
  pen.form(dark, (c) => {
    c.moveTo(-0.1, -0.79);
    c.quadraticCurveTo(-0.21, -0.77, -0.22, -0.66);
    c.lineTo(-0.23, -0.4);
    c.lineTo(-0.27, -0.12);
    c.quadraticCurveTo(0, -0.07, 0.27, -0.12);
    c.lineTo(0.23, -0.4);
    c.lineTo(0.22, -0.66);
    c.quadraticCurveTo(0.21, -0.77, 0.1, -0.79);
    c.closePath();
  }, 0);
  // The light catches one side
  pen.facet(cut, [0.2, -0.7], [0.222, -0.64], [0.232, -0.4], [0.268, -0.13], [0.236, -0.122], [0.205, -0.4]);
  pen.line(cut, 0.011, [-0.225, -0.42], [0.225, -0.42]);
  pen.line(cut, 0.011, [-0.225, -0.37], [0.225, -0.37]);
  if (back) pen.line(cut, 0.011, [0, -0.37], [0.01, -0.1]);
  else {
    pen.line(cut, 0.011, [-0.07, -0.76], [0, -0.55], [0.07, -0.76]);
    pen.line(cut, 0.011, [0, -0.55], [0, -0.11]);
    pen.box(cut, -0.035, -0.425, 0.07, 0.06, 0.01, 0);
    pen.flat(dark, -0.02, -0.41, 0.04, 0.03);
    for (const side of [-1, 1]) {
      pen.line(cut, 0.011, [side * 0.15, -0.66], [side * 0.165, -0.42]);
      pen.line(cut, 0.014, [side * 0.1, -0.3], [side * 0.19, -0.33]);
    }
    pen.disc(skin, 0, -0.85, 0.075, 0.085);
    pen.facet(dark, [-0.08, -0.93], [0.08, -0.93], [0.08, -0.875], [-0.08, -0.855]);
    pen.line(dark, 0.012, [0.005, -0.86], [0.03, -0.825], [0.005, -0.822]);
    pen.line(dark, 0.011, [-0.02, -0.793], [0.03, -0.796]);
  }
  for (const side of [-1, 1]) pen.facet(dark, [side * 0.03, -0.75], [side * 0.13, -0.77], [side * 0.105, -0.88], [side * 0.06, -0.84]);
  hat(pen, 0, -0.915, 0.19, dark, spot);
}
/** A soft hat with a ribbon. `r` is half the width of its brim. */
function hat(pen: Pen, x: number, y: number, r: number, dark: string, ribbon: string, turn = -0.06) {
  pen.at(x, y, r, (p) => {
    p.form(dark, (c) => {
      c.moveTo(-0.58, 0.02);
      c.bezierCurveTo(-0.6, -0.5, -0.46, -0.86, -0.28, -0.84);
      c.quadraticCurveTo(0, -0.7, 0.24, -0.86);
      c.bezierCurveTo(0.46, -0.86, 0.6, -0.5, 0.58, 0.02);
      c.closePath();
    }, 0);
    p.form(ribbon, (c) => {
      c.moveTo(-0.6, -0.08);
      c.quadraticCurveTo(0, 0.06, 0.6, -0.08);
      c.lineTo(0.59, -0.32);
      c.quadraticCurveTo(0, -0.18, -0.59, -0.32);
      c.closePath();
    }, 0);
    p.form(dark, (c) => {
      c.moveTo(-1.02, 0.06);
      c.quadraticCurveTo(-0.5, -0.12, 0, 0);
      c.quadraticCurveTo(0.5, -0.12, 1.02, 0);
      c.quadraticCurveTo(0.6, 0.3, 0, 0.26);
      c.quadraticCurveTo(-0.6, 0.3, -1.02, 0.06);
    }, 0);
  }, turn);
}

/** The face of a badger, radius one */
function badger(pen: Pen, { dark, paper }: Set3, look: number, full = false) {
  for (const side of [-1, 1]) {
    pen.disc(dark, side * 0.72, -0.72, 0.27);
    pen.disc(paper, side * 0.74, -0.74, 0.14);
  }
  pen.form(paper, (c) => traceSmooth(c, [[0, -0.98], [0.62, -0.78], [full ? 1.02 : 0.86, 0], [full ? 0.86 : 0.5, 0.6], [0, 0.9], [full ? -0.86 : -0.5, 0.6], [full ? -1.02 : -0.86, 0], [-0.62, -0.78]]), 0.08);
  for (const side of [-1, 1]) {
    pen.form(dark, (c) => {
      c.moveTo(side * 0.3, -0.92);
      c.quadraticCurveTo(side * 0.66, -0.74, side * 0.68, -0.2);
      c.quadraticCurveTo(side * 0.64, 0.16, side * 0.26, 0.46);
      c.quadraticCurveTo(side * 0.1, 0, side * 0.2, -0.4);
      c.closePath();
    }, 0);
    pen.disc(paper, side * 0.41 + look * 0.05, -0.12, 0.085, 0.1);
    pen.disc(dark, side * 0.41 + look * 0.09, -0.12, 0.045, 0.055);
  }
  pen.form(dark, (c) => traceSmooth(c, [[-0.2, 0.42], [0, 0.36], [0.2, 0.42], [0.1, 0.6], [-0.1, 0.6]]), 0);
  pen.curve(dark, 0.05, full ? [[-0.16, 0.74], [0, 0.7], [0.16, 0.74]] : [[-0.2, 0.68], [0, 0.76], [0.22, 0.64]]);
}

/** A cake with a cherry; `y` is its lower edge, `w` half its width */
function cake(pen: Pen, { dark, paper, spot, second }: Set3, x: number, y: number, w: number, bitten = false) {
  pen.at(x, y, w, (p) => {
    p.box(second, -1, -0.95, 2, 0.95, 0.08, 0.05);
    p.flat(paper, -0.98, -0.52, 1.96, 0.14);
    p.form(paper, (c) => {
      c.moveTo(-1.04, -0.95);
      c.quadraticCurveTo(0, -1.22, 1.04, -0.95);
      c.lineTo(1.04, -0.78);
      for (let i = 0; i < 5; i++) c.quadraticCurveTo(0.83 - i * 0.416, i % 2 ? -0.42 : -0.56, 0.624 - i * 0.416, -0.8);
      c.closePath();
    }, 0.05);
    for (const dx of bitten ? [-0.55] : [-0.6, 0, 0.6]) {
      p.ball(spot, dx, -1.2, 0.17, 0.16, 0, 0.05);
      p.curve(dark, 0.04, [[dx, -1.34], [dx + 0.06, -1.5], [dx + 0.18, -1.56]]);
    }
    if (bitten) p.form(dark, (c) => {
      c.moveTo(0.3, -1.3);
      c.arc(0.42, -0.94, 0.2, Math.PI, Math.PI * 0.5, true);
      c.arc(0.7, -0.74, 0.22, Math.PI * 0.9, Math.PI * 0.35, true);
      c.arc(0.98, -0.6, 0.14, Math.PI * 0.8, 0, true);
      c.lineTo(1.2, -1.3);
      c.closePath();
    }, 0);
  });
}

const SHOTS: readonly Shot[] = [
  { // Under the lamp
    light(p) {
      glow(p, -0.2, -0.56, 0.62, 0.95);
      beam(p, [-0.28, -0.52], [-0.12, -0.52], [0.52, 0.52], [-0.92, 0.52], 0.85, 0.42);
      wet(p, 0.48, 0.16);
      p.disc(grey(0.92), -0.2, 0.56, 0.72, 0.12);
      for (const [x, w, l] of [[-0.44, 0.07, 0.5], [-0.12, 0.1, 0.7], [0.2, 0.05, 0.4]] as const) for (let i = 0; i < 5; i++) p.disc(withAlpha(WHITE, l * (1 - i * 0.17)), x, 0.69 + i * 0.03, w * (1 - i * 0.1), 0.012);
    },
    flat(p, { spot }) {
      p.facet(spot, [-0.28, -0.52], [-0.12, -0.52], [0.52, 0.56], [-0.92, 0.56]);
      p.disc(spot, -0.2, 0.56, 0.72, 0.12);
    },
    solid(p, set) {
      const { dark, paper, own } = set;
      p.facet(dark, [-0.72, 0.6], [-0.69, -0.58], [-0.65, -0.58], [-0.62, 0.6]);
      p.stroke(dark, 0.035, (c) => {
        c.moveTo(-0.67, -0.52);
        c.bezierCurveTo(-0.67, -0.78, -0.2, -0.8, -0.2, -0.64);
      });
      p.form(dark, (c) => {
        c.moveTo(-0.33, -0.53);
        c.quadraticCurveTo(-0.2, -0.76, -0.07, -0.53);
        c.closePath();
      }, 0);
      p.disc(paper, -0.2, -0.53, 0.09, 0.05);
      p.facet(withAlpha(dark, 0.9), [-0.02, 0.56], [0.1, 0.56], [0.72, 0.8], [0.3, 0.8]);
      p.at(0.02, 0.58, 0.92, (c) => coat(c, { ...set, spot: set.second }));
      rain(p, withAlpha(paper, 0.55), own);
    },
  },
  { // The cat has the key
    light(p) {
      p.disc(slope(p, -0.3, -0.7, 0.4, 0.4, 1, 0.72), 0.06, -0.16, 0.56);
      glow(p, 0.06, -0.16, 0.98, 0.42, 0.55);
      for (const [x, y, r] of [[-0.16, -0.36, 0.09], [0.32, -0.06, 0.12], [0.16, -0.44, 0.06]]) p.disc(grey(0.7), x, y, r);
      for (let i = 0; i < 4; i++) for (let k = -5; k < 6; k++) p.flat(grey(0.2 + ((i * 7 + k * 3 + 40) % 5) * 0.03), k * 0.24 + (i % 2) * 0.12 + 0.012, 0.44 + i * 0.1 + 0.01, 0.216, 0.08);
    },
    flat(p, { spot }) {
      p.disc(light(p.look, spot, 0.55), 0.06, -0.16, 0.56);
    },
    solid(p, { dark, paper, spot }) {
      p.flat(dark, -1, 0.36, 2, 0.055, 0.02);
      p.at(0.02, 0.37, 0.62, (c) => {
        c.limb(dark, [[-0.42, -0.1], [-0.78, -0.02], [-0.92, 0.26], [-0.72, 0.46]], [0.075, 0.06, 0.05, 0.03], 0);
        c.form(dark, (q) => traceSmooth(q, [[-0.5, 0], [-0.54, -0.34], [-0.26, -0.68], [0.06, -0.92], [0.3, -0.8], [0.3, -0.4], [0.26, 0]]), 0);
        c.disc(dark, 0.26, -1.02, 0.29, 0.25);
        for (const x of [0.04, 0.36]) c.facet(dark, [x - 0.03, -1.14], [x + 0.02, -1.46], [x + 0.18, -1.2]);
        c.facet(dark, [0.12, -0.3], [0.32, -0.3], [0.34, 0.02], [0.16, 0.02]);
        c.disc(dark, 0.3, -0.02, 0.1, 0.05);
        for (const x of [0.24, 0.43]) c.form(paper, (q) => {
          q.moveTo(x - 0.075, -1.04);
          q.quadraticCurveTo(x, -1.13, x + 0.075, -1.04);
          q.quadraticCurveTo(x, -0.99, x - 0.075, -1.04);
        }, 0);
        for (const x of [0.25, 0.44]) c.disc(dark, x, -1.055, 0.016, 0.034);
        for (const dy of [-0.03, 0.03]) c.line(paper, 0.012, [0.5, -0.93 + dy], [0.7, -0.96 + dy * 2]);
        // The key hangs from the mouth
        c.line(paper, 0.014, [0.36, -0.88], [0.4, -0.72]);
        c.at(0.41, -0.6, 0.14, (k) => {
          k.arc(dark, 0.62, 0, 0, 0.55, 0, TAU);
          k.arc(spot, 0.34, 0, 0, 0.55, 0, TAU);
          k.box(spot, -0.16, 0.6, 0.32, 1.9, 0.05, 0.14);
          k.box(spot, 0.1, 1.7, 0.6, 0.28, 0.02, 0.14);
          k.box(spot, 0.1, 2.16, 0.46, 0.28, 0.02, 0.14);
        }, 0.1);
      });
    },
  },
  { // A hat with the wrong shadow
    light(p) {
      p.disc(slope(p, 0, -0.76, 0, 0.5, 0.96, 0.62), 0.06, -0.16, 0.66, 0.6);
      glow(p, 0.06, -0.16, 0.95, 0.4, 0.6);
      p.disc(slope(p, -0.7, 0, 0.7, 0, 0.3, 0.75), 0, 0.48, 0.74, 0.11);
    },
    flat(p, { second }) {
      p.disc(light(p.look, second, 0.5), 0.06, -0.16, 0.66, 0.6);
    },
    solid(p, { dark, spot, paper }) {
      p.stroke(dark, 0.02, (c) => c.ellipse(0, 0.48, 0.75, 0.12, 0, 0, Math.PI));
      p.facet(dark, [-0.75, 0.49], [0.75, 0.49], [0.6, 0.62], [-0.6, 0.62]);
      for (const x of [-0.42, 0.42]) p.facet(dark, [x - 0.05, 0.58], [x + 0.05, 0.58], [x + 0.03, 0.8], [x - 0.03, 0.8]);
      // The shadow on the wall has ears
      const shade = lerpColor(dark, spot, 0.12);
      p.at(0.2, 0.36, 0.86, (r) => {
        for (const side of [-1, 1]) r.blob(shade, [[side * 0.05, -0.56], [side * 0.07, -0.88], [side * 0.15, -1.0], [side * 0.23, -0.9], [side * 0.18, -0.56]], 0);
        r.disc(shade, 0, -0.46, 0.215, 0.195);
        r.blob(shade, [[-0.24, 0.12], [-0.25, -0.12], [-0.12, -0.3], [0.12, -0.3], [0.25, -0.12], [0.24, 0.12]], 0);
        for (const side of [-1, 1]) {
          r.disc(paper, side * 0.08, -0.48, 0.024, 0.034);
          for (const k of [-1, 1]) r.line(shade, 0.012, [side * 0.18, -0.39], [side * 0.34, -0.39 + k * 0.035]);
        }
        r.facet(paper, [-0.03, -0.41], [0.03, -0.41], [0, -0.375]);
      });
      p.flat(dark, -0.75, 0.47, 1.5, 0.03);
      hat(p, -0.26, 0.41, 0.36, dark, spot, 0.02);
      p.curve(withAlpha(paper, 0.7), 0.014, [[-0.4, 0.24], [-0.38, 0.17], [-0.33, 0.15]]);
    },
  },
  { // Fingers in the blind
    light(p) {
      for (let i = 0; i < 13; i++) p.flat(slope(p, 0, -0.74 + i * 0.12, 0, -0.63 + i * 0.12, 0.95, 0.42), -0.98, -0.74 + i * 0.12, 1.96, 0.1);
    },
    flat(p, { second }) {
      p.flat(light(p.look, second, 0.35), -0.92, -0.74, 1.84, 1.5);
    },
    solid(p, { dark, paper, spot, skin }) {
      for (let i = 0; i < 13; i++) p.flat(dark, -0.98, -0.64 + i * 0.12, 1.96, 0.024);
      // Two slats bend apart, and somebody looks out
      p.form(dark, (c) => {
        c.moveTo(-0.8, -0.05);
        c.quadraticCurveTo(-0.1, -0.52, 0.62, -0.05);
        c.quadraticCurveTo(-0.1, 0.36, -0.8, -0.05);
      }, 0.03);
      p.clip((c) => {
        c.moveTo(-0.72, -0.05);
        c.quadraticCurveTo(-0.1, -0.44, 0.54, -0.05);
        c.quadraticCurveTo(-0.1, 0.28, -0.72, -0.05);
      }, () => {
        p.disc(skin, -0.08, 0, 0.5, 0.42);
        for (const x of [-0.27, 0.12]) {
          p.form(lerpColor(paper, skin, 0.3), (c) => {
            c.moveTo(x - 0.11, -0.02);
            c.quadraticCurveTo(x, -0.1, x + 0.11, -0.02);
            c.quadraticCurveTo(x, 0.035, x - 0.11, -0.02);
          }, 0.022, dark);
          p.disc(spot, x + 0.03, -0.028, 0.04);
          p.disc(dark, x + 0.03, -0.028, 0.022);
          p.line(dark, 0.022, [x - 0.12, -0.13], [x + 0.11, -0.145]);
        }
        p.line(dark, 0.016, [-0.08, 0.02], [-0.12, 0.15]);
        p.form(dark, (c) => c.ellipse(-0.08, -0.36, 0.66, 0.17, 0, 0, TAU), 0);
      });
      // Four fingers of a glove hold the slats down
      p.at(0.46, 0.1, 0.6, (g) => {
        g.limb(paper, [[0.5, 1.02], [0.2, 0.56]], [0.3, 0.27], 0);
        g.limb(dark, [[0.52, 1.02], [0.2, 0.56]], [0.26, 0.23], 0);
        g.form(dark, (c) => traceSmooth(c, [[-0.46, 0.16], [-0.1, 0.06], [0.32, 0.12], [0.44, 0.4], [0.24, 0.7], [-0.12, 0.66], [-0.4, 0.42]]), 0.05, paper);
        for (const [x, y, lean] of [[-0.44, -0.12, -0.05], [-0.2, -0.2, -0.02], [0.04, -0.2, 0.02], [0.27, -0.12, 0.06]] as const) {
          g.limb(paper, [[x, y], [x - lean, 0.34]], [0.125, 0.125], 0);
          g.limb(dark, [[x, y], [x - lean, 0.36]], [0.095, 0.1], 0);
          g.line(paper, 0.022, [x - 0.05, 0.02], [x + 0.05, 0.02]);
        }
        g.disc(dark, 0, 0.42, 0.34, 0.2);
        g.facet(spot, [0.08, 0.86], [0.5, 0.62], [0.6, 0.78], [0.18, 1.02]);
      });
    },
  },
  { // The badger did it
    light(p) {
      beam(p, [-0.16, -0.8], [0.16, -0.8], [0.86, 0.56], [-0.86, 0.56], 0.55, 0.7);
      glow(p, 0, 0.1, 0.8, 0.5);
      p.disc(grey(0.85), 0, 0.58, 0.86, 0.15);
    },
    flat(p, { second }) {
      p.facet(light(p.look, second, 0.6), [-0.16, -0.8], [0.16, -0.8], [0.86, 0.58], [-0.86, 0.58]);
      p.disc(light(p.look, second, 0.6), 0, 0.58, 0.86, 0.15);
    },
    solid(p, set) {
      const { dark, paper, own } = set;
      p.form(dark, (c) => traceSmooth(c, [[-0.4, 0.62], [-0.44, 0.2], [-0.24, -0.08], [0.14, -0.08], [0.34, 0.2], [0.32, 0.62]]), 0);
      p.at(-0.05, -0.2, 0.34, (h) => badger(h, set, own[0] < 0.5 ? 1 : -1, true));
      cake(p, set, 0.2, 0.62, 0.32, true);
      for (const [x, y] of [[-0.18, 0.24], [0.48, 0.3]] as const) {
        p.ball(dark, x, y, 0.1, 0.075, 0.3, 0.012);
        for (const d of [-0.05, 0, 0.05]) p.line(paper, 0.014, [x + d, y + 0.04], [x + d, y + 0.1]);
      }
      for (let i = 0; i < 11; i++) p.facet(paper, ...[0, 1, 2, 3].map((k) => polar(0.012 + (i % 3) * 0.007, k * 1.6 + i, -0.62 + ((i * 0.37 + own[2]) % 1) * 0.55, 0.52 + ((i * 0.61) % 1) * 0.14)));
    },
  },
  { // Under the magnifying glass
    light(p) {
      p.flat(slope(p, -1, -0.8, 1, 0.8, 0.08, 0.3), -1.05, -0.85, 2.1, 1.7);
      for (let i = 0; i < 6; i++) p.line(grey(0.12), 0.02, [-1, -0.6 + i * 0.27], [1, -0.66 + i * 0.27]);
      p.disc(slope(p, -0.5, -0.6, 0.3, 0.4, 1, 0.8), -0.16, -0.12, 0.5);
      glow(p, -0.16, -0.12, 0.8, 0.4, 0.6);
    },
    flat(p, { second }) {
      p.disc(light(p.look, second, 0.62), -0.16, -0.12, 0.5);
    },
    solid(p, { dark, paper, spot, skin }) {
      const paw = (x: number, y: number, r: number, color: string, turn: number) => p.at(x, y, r, (q) => {
        q.blob(color, [[0, -0.1], [0.62, 0.3], [0.46, 0.8], [0, 0.66], [-0.46, 0.8], [-0.62, 0.3]], 0);
        for (const [a, b] of [[-0.78, -0.2], [-0.3, -0.62], [0.3, -0.62], [0.78, -0.2]] as const) q.disc(color, a, b, 0.2, 0.29, a * 0.4);
      }, turn);
      paw(-0.84, 0.52, 0.09, paper, 0.5);
      paw(0.72, -0.56, 0.09, paper, 0.5);
      p.clip((c) => c.arc(-0.16, -0.12, 0.5, 0, TAU), () => paw(-0.16, -0.1, 0.33, dark, 0.35));
      p.line(dark, 0.13, [0.22, 0.24], [0.62, 0.62]);
      p.line(spot, 0.075, [0.32, 0.34], [0.62, 0.62]);
      p.arc(dark, 0.1, -0.16, -0.12, 0.52, 0, TAU);
      p.arc(spot, 0.032, -0.16, -0.12, 0.525, 0, TAU);
      p.arc(paper, 0.03, -0.16, -0.12, 0.4, Math.PI * 1.08, Math.PI * 1.36);
      p.limb(dark, [[1.05, 0.95], [0.72, 0.72]], [0.2, 0.15], 0);
      p.line(paper, 0.03, [0.62, 0.86], [0.86, 0.58]);
      p.ball(skin, 0.6, 0.6, 0.15, 0.13, 0.7, 0.02);
      for (const [x, y] of [[0.42, 0.52], [0.46, 0.6], [0.53, 0.68]] as const) p.ball(skin, x, y, 0.075, 0.045, 0.7, 0.018);
      p.limb(skin, [[0.6, 0.5], [0.42, 0.36]], [0.05, 0.036], 0.02);
    },
  },
  { // The cake is gone
    light(p) {
      beam(p, [-0.1, -0.8], [0.1, -0.8], [0.66, 0.3], [-0.66, 0.3], 0.35, 0.95);
      glow(p, 0, 0.16, 0.72, 0.4);
      p.flat(slope(p, 0, 0.5, 0, 0.8, 0.5, 0.1), -0.9, 0.52, 1.8, 0.3);
    },
    flat(p, { spot }) {
      p.facet(light(p.look, spot, 0.4), [-0.1, -0.8], [0.1, -0.8], [0.72, 0.42], [-0.72, 0.42]);
    },
    solid(p, { dark, paper, spot, second }) {
      p.form(dark, (c) => {
        c.moveTo(-0.07, 0.24);
        c.lineTo(0.07, 0.24);
        c.quadraticCurveTo(0.04, 0.46, 0.26, 0.56);
        c.lineTo(-0.26, 0.56);
        c.quadraticCurveTo(-0.04, 0.46, -0.07, 0.24);
      }, 0);
      p.form(paper, (c) => {
        for (let i = 0; i < 12; i++) c.arc(-0.55 + i * 0.1, 0.26, 0.056, Math.PI, 0, true);
        c.lineTo(0.6, 0.2);
        c.lineTo(-0.6, 0.2);
        c.closePath();
      }, 0.018, dark);
      p.ball(second, 0, 0.18, 0.62, 0.085, 0, 0.02);
      p.disc(light(p.look, second, 0.5), 0, 0.165, 0.5, 0.055);
      // The dome has been put aside
      p.at(0.66, 0.4, 0.4, (q) => {
        q.form(withAlpha(paper, 0.24), (c) => {
          c.moveTo(-0.56, 0.3);
          c.bezierCurveTo(-0.6, -0.7, 0.6, -0.7, 0.56, 0.3);
          c.closePath();
        }, 0.05, paper);
        q.ball(spot, 0, -0.56, 0.11, 0.11, 0, 0.04);
        q.curve(paper, 0.06, [[-0.36, 0.1], [-0.34, -0.2], [-0.18, -0.34]]);
      }, 1.05);
      p.ball(spot, 0.08, 0.13, 0.05, 0.048, 0, 0.014);
      p.curve(dark, 0.014, [[0.08, 0.09], [0.1, 0.03], [0.15, 0.01]]);
      for (const [x, y, r] of [[-0.2, 0.17, 0.028], [-0.1, 0.19, 0.018], [-0.31, 0.16, 0.02], [0.26, 0.17, 0.022], [-0.36, 0.38, 0.024], [-0.52, 0.52, 0.02], [-0.66, 0.6, 0.026]]) p.facet(x < -0.33 ? paper : dark, [x - r, y], [x, y - r], [x + r, y], [x + r * 0.2, y + r]);
    },
  },
  { // A car waits in the fog
    light(p) {
      wet(p, 0.42, 0.24);
      for (const side of [-1, 1]) {
        beam(p, [side * 0.34, 0.1], [side * 0.34, 0.24], [side * 0.62, 0.8], [side * -0.12, 0.8], 0.9, 0.3);
        glow(p, side * 0.34, 0.17, 0.62, 1, 0.12);
      }
      glow(p, 0, -0.2, 0.8, 0.3);
    },
    flat(p, { spot }) {
      for (const side of [-1, 1]) {
        p.disc(spot, side * 0.34, 0.17, 0.3);
        p.facet(spot, [side * 0.34, 0.1], [side * 0.34, 0.24], [side * 0.62, 0.8], [side * -0.12, 0.8]);
      }
    },
    solid(p, { dark, paper, spot, own }) {
      const chrome = lerpColor(dark, paper, 0.72);
      for (const side of [-1, 1]) p.box(dark, side * 0.42 - 0.09, 0.3, 0.18, 0.24, 0.05, 0);
      p.form(dark, (c) => traceSmooth(c, [[-0.36, -0.1], [-0.27, -0.42], [0, -0.48], [0.27, -0.42], [0.36, -0.1], [0.6, 0.08], [0.6, 0.34], [0, 0.42], [-0.6, 0.34], [-0.6, 0.08]]), 0);
      p.form(lerpColor(dark, paper, 0.42), (c) => {
        c.moveTo(-0.28, -0.12);
        c.lineTo(-0.21, -0.36);
        c.quadraticCurveTo(0, -0.42, 0.21, -0.36);
        c.lineTo(0.28, -0.12);
        c.closePath();
      }, 0);
      hat(p, 0.1, -0.25, 0.085, dark, dark);
      p.disc(dark, 0.1, -0.2, 0.045, 0.06);
      p.facet(dark, [0.0, -0.12], [0.04, -0.17], [0.16, -0.17], [0.2, -0.12]);
      p.line(dark, 0.02, [0, -0.4], [0, -0.12]);
      p.form(chrome, (c) => {
        c.moveTo(0, -0.02);
        c.quadraticCurveTo(0.15, 0.06, 0.12, 0.32);
        c.lineTo(-0.12, 0.32);
        c.quadraticCurveTo(-0.15, 0.06, 0, -0.02);
      }, 0);
      for (let i = -3; i <= 3; i++) p.line(dark, 0.018, [i * 0.032, 0.03 + Math.abs(i) * 0.02], [i * 0.036, 0.31]);
      for (const side of [-1, 1]) {
        p.ball(chrome, side * 0.34, 0.17, 0.125, 0.125, 0, 0.016);
        p.disc(paper, side * 0.34, 0.17, 0.095);
        p.disc(light(p.look, spot, 0.5), side * 0.34, 0.17, 0.06);
      }
      p.box(chrome, -0.6, 0.35, 1.2, 0.06, 0.03, 0.012);
      rain(p, withAlpha(paper, 0.5), own, 20);
    },
  },
  { // A secret under one umbrella, and a duck who listens
    light(p) {
      glow(p, 0.05, -0.05, 0.9, 0.85, 0.2);
      wet(p, 0.5, 0.3);
      for (const [x, w] of [[-0.18, 0.16], [0.16, 0.15]] as const) for (let i = 0; i < 4; i++) p.disc(withAlpha(BLACK, 0.55), x, 0.62 + i * 0.045, w * (1 - i * 0.14), 0.014);
    },
    flat(p, { second }) {
      p.disc(light(p.look, second, 0.5), 0.05, -0.05, 0.52);
    },
    solid(p, set) {
      const { dark, paper, spot, second, own } = set;
      p.at(-0.2, 0.58, 0.84, (c) => coat(c, { ...set, spot: second }, { back: true }));
      p.at(0.17, 0.58, 0.76, (c) => coat(c, set, { back: true }));
      p.line(dark, 0.022, [-0.02, 0.1], [-0.02, -0.6]);
      p.form(spot, (c) => {
        c.moveTo(-0.62, -0.18);
        c.bezierCurveTo(-0.56, -0.86, 0.54, -0.86, 0.58, -0.18);
        for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.43 - i * 0.3, -0.31, 0.28 - i * 0.3, -0.18);
        c.closePath();
      }, 0.024, dark);
      for (const x of [-0.32, -0.02, 0.28]) p.stroke(dark, 0.016, (c) => {
        c.moveTo(-0.02, -0.68);
        c.quadraticCurveTo(x * 1.15, -0.5, x, -0.18);
      });
      p.line(dark, 0.03, [-0.02, -0.68], [-0.02, -0.75]);
      p.at(0.66, 0.6, 0.2, (d) => {
        d.form(paper, (c) => traceSmooth(c, [[-0.8, -0.5], [-0.2, -0.62], [0.2, -0.7], [0.5, -0.3], [0.2, 0], [-0.4, 0]]), 0.07, dark);
        d.ball(paper, 0.28, -0.96, 0.29, 0.29, 0, 0.07);
        d.poly(second, [[0.04, -1.02], [-0.32, -0.9], [0.04, -0.82]], 0.07);
        d.disc(dark, 0.2, -1.02, 0.05);
      }, 0, false);
      rain(p, withAlpha(paper, 0.5), own, 24);
    },
  },
  { // Through the keyhole: somebody carries a cake away
    light(p) {
      const hole = (c: Ctx) => {
        c.arc(0, -0.24, 0.42, Math.PI * 0.72, Math.PI * 0.28);
        c.lineTo(0.42, 0.68);
        c.lineTo(-0.42, 0.68);
        c.closePath();
      };
      glow(p, 0, 0, 1, 0.4, 0.4);
      p.flat(grey(0.05), -0.62, -0.78, 1.24, 1.56, 0.2);
      p.form(slope(p, 0, -0.6, 0, 0.7, 1, 0.66), hole, 0);
    },
    flat(p, { spot }) {
      p.flat(light(p.look, spot, 0.25), -0.44, -0.68, 0.88, 1.38);
    },
    solid(p, set) {
      const { dark, paper } = set;
      const brass = lerpColor(dark, paper, 0.55);
      p.stroke(brass, 0.022, (c) => c.roundRect(-0.62, -0.77, 1.24, 1.54, 0.2));
      for (const [x, y] of [[-0.5, -0.65], [0.5, -0.65], [-0.52, 0.65], [0.52, 0.65]] as const) {
        p.disc(brass, x, y, 0.045);
        p.line(dark, 0.014, [x - 0.025, y - 0.02], [x + 0.025, y + 0.02]);
      }
      p.at(-0.05, 0.62, 0.86, (b) => {
        b.limb(dark, [[-0.02, -0.3], [-0.16, -0.16], [-0.14, 0]], [0.09, 0.06, 0.045], 0);
        b.limb(dark, [[0.02, -0.3], [0.14, -0.14], [0.2, -0.06]], [0.09, 0.06, 0.045], 0);
        b.form(dark, (c) => traceSmooth(c, [[-0.14, -0.7], [0.06, -0.74], [0.14, -0.46], [0.1, -0.24], [-0.08, -0.2], [-0.19, -0.4]]), 0);
        b.limb(dark, [[-0.17, -0.32], [-0.28, -0.3], [-0.32, -0.42]], [0.05, 0.05, 0.02], 0);
        b.at(-0.03, -0.85, 0.17, (h) => badger(h, set, 1));
        b.limb(dark, [[0.04, -0.6], [0.2, -0.5], [0.3, -0.6]], [0.055, 0.05, 0.04], 0);
        b.box(dark, 0.1, -0.64, 0.42, 0.03, 0.015, 0);
        cake(b, set, 0.31, -0.64, 0.17);
      });
    },
  },
  { // The detective thinks
    light(p) {
      for (let i = 0; i < 7; i++) p.facet(grey(0.62 - i * 0.04), [-0.9, -0.72 + i * 0.13], [-0.1, -0.78 + i * 0.13], [-0.1, -0.7 + i * 0.13], [-0.9, -0.64 + i * 0.13]);
      beam(p, [0.34, -0.2], [0.54, -0.2], [0.82, 0.4], [0.04, 0.4], 0.95, 0.75);
      p.disc(grey(0.92), 0.42, 0.42, 0.44, 0.09);
      glow(p, 0.5, -0.1, 0.6, 0.6);
      p.flat(slope(p, -1, 0, 1, 0, 0.12, 0.4), -0.92, 0.38, 1.84, 0.1);
    },
    flat(p, { spot }) {
      p.facet(spot, [0.34, -0.2], [0.54, -0.2], [0.82, 0.4], [0.04, 0.4]);
      p.disc(spot, 0.42, 0.42, 0.44, 0.09);
    },
    solid(p, set) {
      const { dark, paper, second, skin } = set;
      const cut = lerpColor(dark, paper, 0.5);
      p.form(dark, (c) => traceSmooth(c, [[-0.62, 0.42], [-0.6, 0.08], [-0.4, -0.08], [-0.12, -0.08], [0.08, 0.08], [0.1, 0.42]]), 0);
      p.ball(skin, -0.25, -0.2, 0.135, 0.155, 0, 0);
      p.facet(dark, [-0.4, -0.38], [-0.1, -0.38], [-0.1, -0.245], [-0.4, -0.215]);
      p.line(dark, 0.02, [-0.22, -0.22], [-0.17, -0.155], [-0.215, -0.15]);
      p.line(dark, 0.018, [-0.27, -0.1], [-0.19, -0.105]);
      hat(p, -0.25, -0.31, 0.31, dark, second);
      for (const side of [-1, 1]) p.facet(dark, [-0.25 + side * 0.05, -0.02], [-0.25 + side * 0.22, -0.04], [-0.25 + side * 0.17, -0.2], [-0.25 + side * 0.1, -0.1]);
      p.line(cut, 0.014, [-0.36, -0.02], [-0.25, 0.22], [-0.14, -0.02]);
      p.limb(dark, [[0.0, 0.12], [0.1, 0.34], [-0.06, 0.4]], [0.085, 0.075, 0.06], 0);
      p.line(cut, 0.014, [0.08, 0.14], [0.17, 0.32]);
      p.ball(skin, -0.1, 0.38, 0.06, 0.045, 0, 0.012);
      p.flat(dark, -0.95, 0.47, 1.9, 0.055);
      p.flat(dark, -0.86, 0.5, 0.2, 0.34);
      p.flat(dark, 0.66, 0.5, 0.2, 0.34);
      // Lamp, cup and a plan with a cake on it
      p.stroke(dark, 0.035, (c) => {
        c.moveTo(0.8, 0.42);
        c.lineTo(0.76, -0.1);
        c.lineTo(0.46, -0.3);
      });
      p.disc(dark, 0.8, 0.44, 0.13, 0.035);
      p.form(dark, (c) => {
        c.moveTo(0.26, -0.18);
        c.quadraticCurveTo(0.34, -0.42, 0.5, -0.38);
        c.quadraticCurveTo(0.62, -0.34, 0.62, -0.18);
        c.closePath();
      }, 0);
      p.facet(paper, [0.16, 0.44], [0.24, 0.36], [0.58, 0.36], [0.56, 0.44]);
      p.disc(dark, 0.38, 0.4, 0.07, 0.016);
      p.box(second, -0.56, 0.3, 0.13, 0.13, [0.01, 0.01, 0.05, 0.05], 0.014);
      p.arc(second, 0.022, -0.6, 0.355, 0.035, 0.5 * Math.PI, 1.5 * Math.PI);
      for (const x of [-0.52, -0.47]) p.curve(withAlpha(paper, 0.7), 0.014, [[x, 0.26], [x + 0.03, 0.19], [x - 0.02, 0.12], [x + 0.02, 0.04]]);
    },
  },
  { // Down the steps, the shadow first
    light(p) {
      p.facet(slope(p, 0.8, -0.7, -0.6, 0.5, 0.95, 0.62), [0.2, -0.76], [0.92, -0.76], [0.92, 0.4], [-0.96, 0.66], [-0.96, 0.3]);
      glow(p, 0.62, -0.5, 0.6, 0.6);
      for (let i = 0; i < 6; i++) p.flat(grey(0.8 - i * 0.1), 0.62 - i * 0.28, -0.02 + i * 0.13, 0.3, 0.035);
    },
    flat(p, { second }) {
      p.facet(light(p.look, second, 0.4), [0.2, -0.76], [0.92, -0.76], [0.92, 0.4], [-0.96, 0.66], [-0.96, 0.3]);
    },
    solid(p, set) {
      const { dark, paper } = set;
      // Long shadow on the wall, with round ears that do not belong to the hat
      p.at(-0.42, 0.3, 1, (s) => {
        s.form(withAlpha(dark, 0.86), (c) => traceSmooth(c, [[-0.2, 0.26], [-0.22, -0.3], [-0.1, -0.56], [0.12, -0.56], [0.24, -0.3], [0.3, 0.12]]), 0);
        s.disc(withAlpha(dark, 0.86), 0.0, -0.66, 0.17, 0.16);
        for (const side of [-1, 1]) s.disc(withAlpha(dark, 0.86), side * 0.14, -0.81, 0.062);
      }, -0.1);
      for (let i = 0; i < 6; i++) p.facet(dark, [0.62 - i * 0.28, 0.015 + i * 0.13], [0.92 - i * 0.28, 0.015 + i * 0.13], [0.92 - i * 0.28, 0.9], [0.62 - i * 0.28, 0.9]);
      p.facet(dark, [0.9, 0], [1, 0], [1, 0.8], [0.9, 0.8]);
      p.at(0.48, 0.13, 0.66, (c) => coat(c, set, { stride: 0.03 }));
      p.line(lerpColor(dark, paper, 0.45), 0.02, [0.9, -0.36], [-0.95, 0.5]);
      for (let i = 0; i < 8; i++) p.line(lerpColor(dark, paper, 0.45), 0.013, [0.8 - i * 0.24, -0.315 + i * 0.112], [0.8 - i * 0.24, 0.02 + i * 0.112]);
    },
  },
];

// scheme-mode: semantic
export const halftoneDetectiveNight: PatternGenerator = {
  name: 'halftone-detective-night',
  displayName: 'Halftone Detective Night',
  description: 'A detective story in print dots that grow with the dark: a long coat under a lamp, a black cat with a key, a hat with the wrong shadow, a glove in the blind, and a trail of crumbs that leads to a badger. Somebody has stolen the cake.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const place = forkPlaces(rand);
    const [slideX, slideY, firstShot, stepRoll, firstColor] = rolls(rand, 5);
    const suspense = getParam(options, paramDefs, 'suspense');
    const look = lookOf(bg, fgColors);
    const { ink: dark, pale } = look;
    const paper = pale;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), getParam(options, paramDefs, 'sceneScale') * 0.31, 74);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [wide, tall] = [2.0, 1.6];

    const pool = look.brights.map((color) => toned(look, color, Math.max(0.5, Math.min(0.78, Math.log(lightness(color)) / Math.log(21)))));
    const colorAt = (index: number) => pool[wrap(index + Math.floor(firstColor * 7), pool.length)];
    const step = pick([5, 7], stepRoll);
    const [ox, oy] = [(slideX - 0.5) * wide, (slideY - 0.5) * tall];
    const cells: { x: number; y: number; shot: Shot; set: Set3 }[] = [];
    for (let row = Math.floor((-halfY - oy) / tall); row <= Math.ceil((halfY - oy) / tall); row++) {
      const shift = wrap(row, 2) * 0.5 + (rolls(place(row, 3), 1)[0] - 0.5) * 0.3;
      for (let col = Math.floor((-halfX - ox) / wide) - 1; col <= Math.ceil((halfX - ox) / wide) + 1; col++) {
        const [x, y] = [ox + (col + shift) * wide, oy + row * tall];
        if (Math.abs(x) > halfX + 1.1 || Math.abs(y) > halfY + 0.95) continue;
        const own = rolls(place(col, row), 10);
        const serial = wrap(col * step + row * 3 + Math.floor(firstShot * SHOTS.length), SHOTS.length);
        const spot = colorAt(serial + row);
        cells.push({ x, y, shot: SHOTS[serial], set: { dark, paper, spot, second: distinct(spot, [colorAt(serial + row + 2), ...pool, paper], 90), skin: pick(look.skins, own[8]), own } });
      }
    }
    const pen = new Pen(ctx, look, unit, 0);
    const each = (draw: (p: Pen, set: Set3, shot: Shot) => void) => {
      for (const { x, y, shot, set } of cells) pen.at(x, y, 1, (p) => draw(p, set, shot));
    };
    const enter = () => {
      ctx.save();
      ctx.translate(width / 2, height / 2);
      ctx.scale(unit, unit);
    };

    // 1. The light of all scenes in greys, then read it back
    ctx.fillStyle = grey(0.1);
    ctx.fillRect(0, 0, width, height);
    enter();
    each((p, set, shot) => p.clip((c) => c.rect(-1, -0.8, 2, 1.6), () => {
      p.flat(grey(mix(0.2, 0.05, suspense)), -1, -0.8, 2, 1.6);
      shot.light(p, set);
      // Every scene sinks into the dark at its edges
      const edge = (x0: number, y0: number, x1: number, y1: number, box: readonly [number, number, number, number]) => {
        const fade = p.ctx.createLinearGradient(x0, y0, x1, y1);
        fade.addColorStop(0, withAlpha(BLACK, 0.94));
        fade.addColorStop(1, withAlpha(BLACK, 0));
        p.flat(fade, ...box);
      };
      const deepness = mix(0.12, 0.34, suspense);
      edge(-1, 0, -1 + deepness, 0, [-1, -0.8, deepness, 1.6]);
      edge(1, 0, 1 - deepness, 0, [1 - deepness, -0.8, deepness, 1.6]);
      edge(0, -0.8, 0, -0.8 + deepness * 0.7, [-1, -0.8, 2, deepness * 0.7]);
      edge(0, 0.8, 0, 0.8 - deepness * 0.7, [-1, 0.8 - deepness * 0.7, 2, deepness * 0.7]);
    }));
    ctx.restore();
    const { data } = ctx.getImageData(0, 0, width, height);
    const darkness = (x: number, y: number): number => {
      const px = Math.max(0, Math.min(width - 1, Math.round(x)));
      const py = Math.max(0, Math.min(height - 1, Math.round(y)));
      return 1 - data[(py * width + px) * 4] / 255;
    };

    // 2. Flat colours, then the dots
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, width, height);
    enter();
    each((p, set, shot) => p.clip((c) => c.rect(-1, -0.8, 2, 1.6), () => shot.flat(p, set)));
    ctx.restore();
    const pitch = Math.max(3.4, unit * 0.052) * getParam(options, paramDefs, 'dotSize');
    const half = pitch * Math.SQRT1_2;
    const gamma = mix(1.25, 0.78, suspense);
    ctx.fillStyle = dark;
    const [cols, rows] = [Math.ceil(width / 2 / half) + 1, Math.ceil(height / 2 / half) + 1];
    for (let j = -rows; j <= rows; j++) {
      ctx.beginPath();
      for (let i = -cols + (wrap(j + cols, 2) ? 1 : 0); i <= cols; i += 2) {
        const [x, y] = [width / 2 + i * half, height / 2 + j * half];
        const near4 = pitch * 0.22;
        const tone = (darkness(x, y) * 2 + darkness(x - near4, y - near4) + darkness(x + near4, y - near4) + darkness(x - near4, y + near4) + darkness(x + near4, y + near4)) / 6;
        const area = tone ** gamma;
        if (area < 0.02) continue;
        const r = pitch * (area < 0.785 ? Math.sqrt(area / Math.PI) : mix(0.5, 0.74, (area - 0.785) / 0.215));
        if (r > 4.5) {
          ctx.moveTo(x + r, y);
          ctx.arc(x, y, r, 0, TAU);
          continue;
        }
        const [a, b] = [r * 1.03, r * 0.73];
        ctx.moveTo(x + a, y);
        ctx.lineTo(x + b, y + b);
        ctx.lineTo(x, y + a);
        ctx.lineTo(x - b, y + b);
        ctx.lineTo(x - a, y);
        ctx.lineTo(x - b, y - b);
        ctx.lineTo(x, y - a);
        ctx.lineTo(x + b, y - b);
        ctx.closePath();
      }
      ctx.fill();
    }

    // 3. Solid black, with what the light catches
    enter();
    each((p, set, shot) => {
      shot.solid(p, set);
      // Eyes in the corners, and more of them when it gets exciting
      for (const [k, [x, y]] of ([[-0.86, -0.62], [0.84, -0.66], [0.86, 0.5]] as const).entries()) if (set.own[k + 4] < suspense * 0.62) {
        for (const side of [-1, 1]) {
          p.disc(set.spot, x + side * 0.038, y, 0.026, 0.018);
          p.disc(dark, x + side * 0.038, y, 0.008, 0.016);
        }
      }
    });
    // The crumbs run through all scenes, with a bitten biscuit now and then
    const biscuit = look.single ? paper : lerpColor(near(look, 36, 0.72), paper, 0.25);
    const gap = 0.21;
    for (let row = Math.floor((-halfY - oy) / tall) - 1; row <= Math.ceil((halfY - oy) / tall); row++) {
      const phase = rolls(place(row, 5), 1)[0] * TAU;
      for (let i = Math.floor(-halfX / gap) - 1; i <= halfX / gap + 1; i++) {
        const own = rolls(place(i, row, 9), 5);
        const [x, y] = [(i + (own[0] - 0.5) * 0.8) * gap, oy + (row + 0.5) * tall - 0.05 + Math.sin(i * 0.41 + phase) * 0.06 + (own[1] - 0.5) * 0.04];
        if (own[4] < 0.1) pen.at(x, y, 0.062, (p) => {
          p.form(biscuit, (c) => {
            c.arc(0, 0, 1, 0.5, TAU - 0.5);
            c.arc(0.72, -0.2, 0.3, -0.9, 2.4, true);
            c.arc(0.7, 0.3, 0.26, -1.0, 2.0, true);
            c.closePath();
          }, 0);
          for (const [dx, dy] of [[-0.5, -0.3], [-0.1, 0.4], [0.05, -0.45], [-0.55, 0.35]]) p.disc(dark, dx, dy, 0.13);
        }, own[3] * TAU);
        else for (const [k, side] of [-1, 1].entries()) {
          const r = 0.011 + ((own[2] * (3 + k * 4)) % 1) ** 2 * 0.024;
          pen.facet(biscuit, ...[0, 1, 2, 3, 4].map((n) => polar(r * (0.75 + ((own[3] * 7 + n * 0.37 + k * 0.5) % 1) * 0.5), n * 1.256 + own[3] * 6, x + side * 0.035, y + side * (own[4] - 0.5) * 0.05)));
        }
      }
    }
    ctx.restore();
  },
};
