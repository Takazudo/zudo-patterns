import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shellSize', label: 'Shell Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ribs', label: 'Ribs and Bands (few to many)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'customers', label: 'Customers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/** The numbers from `first` to `last` in an order of their own */
function shuffledOrder(rand: Rand, count: number): number[] {
  const keys = rolls(rand, count);
  return keys.map((_, i) => i).sort((a, b) => keys[a] - keys[b]);
}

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
    brights: single ? tones([0.6, 0.34, 0.78]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a5840', '#e3ab82', '#74483a', '#b0764f'] : tones([0.98, 0.76, 0.64, 0.88, 0.7, 0.82]),
    hairs: warm ? ['#33252a', '#6b4027', '#26211f', '#b0622f', '#d9a24e', '#4a3029'] : tones(night ? [0.3, 0.44, 0.22, 0.36, 0.5, 0.26] : [0.08, 0.3, 0.02, 0.36, 0.42, 0.16]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = clamp(Math.log(lightness(color) / lightness(ink)) / span);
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
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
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
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 4);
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
    if (rim > 0) paint(edge ?? deep(look, color, 0.72), Math.max(rim, 1.2 / pixel) / 2);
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

const soft = (pen: Pen, x: number, y: number, rx: number, ry = rx * 0.2, alpha = 0.24) => pen.disc(withAlpha(pen.look.ink, alpha), x, y, rx, ry);

// ── Shells. Each stands on y = 0, is about one unit wide and opens to the left. ─────────

interface Coat {
  look: Look;
  main: string;
  second: string;
  spot: string;
  inside: string;
  /** Number of ribs, 4 to 11 */
  ribs: number;
}

const FORMS = 14;

/** A row of whorls, from the tip to the wide one. Each is x, y, half width, half height, turn. */
function whorls(pen: Pen, { look, main, second, spot, ribs }: Coat, list: readonly (readonly [number, number, number, number, number])[], dots: boolean) {
  list.forEach(([x, y, rx, ry, turn], i) => pen.at(x, y, 1, (p) => {
    const trace = (c: Ctx) => c.ellipse(0, 0, rx, ry, 0, 0, TAU);
    p.form(i % 2 ? light(look, main, 0.22) : main, trace);
    p.clip(trace, () => {
      const n = Math.max(3, Math.round(ribs * (0.5 + rx)));
      for (let k = 0; k < n; k++) {
        const at = ((k + 0.5) / n) * 2 - 1;
        if (dots) p.disc(k % 2 ? spot : second, at * rx, (k % 2) * ry * 0.5 - ry * 0.1, rx * 0.5 / n + 0.012, ry * 0.2);
        else p.stroke(second, (rx * 0.8) / n, (c) => {
          c.moveTo(at * rx * 0.94, -ry);
          c.quadraticCurveTo(at * rx * 1.2 + 0.03, 0, at * rx * 0.94, ry);
        });
      }
      p.facet(withAlpha(look.ink, 0.15), [-rx, ry * 0.45], [rx, ry * 0.45], [rx, ry], [-rx, ry]);
    });
    p.arc(withAlpha(look.pale, 0.75), 0.02, 0, 0, Math.min(rx, ry) * 0.72, 3.7, 4.6);
  }, turn));
}

const mouth = (pen: Pen, { look, inside }: Coat, x: number, y: number, rx: number, ry: number, turn: number) => {
  pen.ball(light(look, inside, 0.5), x, y, rx * 1.16, ry * 1.1, turn);
  pen.ball(inside, x, y, rx * 0.86, ry * 0.88, turn, 0.01);
  pen.disc(deep(look, inside, 0.4), x + rx * 0.16, y, rx * 0.54, ry * 0.62, turn);
};

function spiral(pen: Pen, color: string, x: number, y: number, r: number, turns: number, width: number) {
  pen.stroke(color, width, (c) => {
    for (let i = 0; i <= 40; i++) c.lineTo(...polar(r * (i / 40) ** 0.8, (i / 40) * TAU * turns, x, y));
  });
}

function drawShell(pen: Pen, form: number, coat: Coat) {
  const { look, main, second, spot, inside, ribs } = coat;
  if (form === 0) {
    // Fan
    const n = Math.max(5, ribs);
    pen.poly(deep(look, main, 0.15), [[-0.17, 0], [0.17, 0], [0.1, -0.14], [-0.1, -0.14]]);
    const tip = (i: number): Dot => polar(0.76, Math.PI * (1.1 + (0.8 * i) / n), 0, -0.05);
    const trace = (c: Ctx) => {
      c.moveTo(0, -0.03);
      c.lineTo(...tip(0));
      for (let i = 0; i < n; i++) c.quadraticCurveTo(...polar(0.88, Math.PI * (1.1 + (0.8 * (i + 0.5)) / n), 0, -0.05), ...tip(i + 1));
      c.closePath();
    };
    pen.form(main, trace);
    pen.clip(trace, () => {
      for (let i = 0; i < n; i++) if (i % 2) pen.facet(light(look, main, 0.35), [0, -0.03], ...[tip(i), tip(i + 1)].map(([x, y]): Dot => [x * 1.2, y * 1.2]));
      for (const [r, w] of [[0.34, 0.06], [0.58, 0.08]]) pen.arc(second, w, 0, -0.05, r, Math.PI, TAU);
      for (let i = 1; i < n; i++) pen.line(deep(look, main, 0.45), 0.013, [0, -0.03], tip(i));
    });
  } else if (form === 1) {
    // Whelk
    whorls(pen, coat, [[0.52, -0.62, 0.07, 0.08, 0.7], [0.42, -0.56, 0.12, 0.15, 0.7], [0.27, -0.46, 0.18, 0.24, 0.7], [0.02, -0.33, 0.33, 0.32, 0.35]], false);
    pen.blob(main, [[-0.24, -0.4], [-0.02, -0.2], [-0.16, 0], [-0.52, 0.0], [-0.42, -0.14]]);
    mouth(pen, coat, -0.24, -0.2, 0.12, 0.22, 0.75);
  } else if (form === 2) {
    // Tower
    whorls(pen, coat, [[0.12, -1.06, 0.05, 0.06, 0.1], [0.1, -0.96, 0.09, 0.08, 0.12], [0.08, -0.83, 0.14, 0.1, 0.12], [0.05, -0.67, 0.2, 0.12, 0.12], [0.02, -0.47, 0.26, 0.15, 0.12], [0, -0.21, 0.33, 0.21, 0.1]], false);
    mouth(pen, coat, -0.17, -0.16, 0.13, 0.15, 0.2);
  } else if (form === 3) {
    // Nautilus
    const trace = (c: Ctx) => {
      c.moveTo(-0.52, -0.42);
      c.bezierCurveTo(-0.5, -0.95, 0.56, -1.0, 0.52, -0.38);
      c.bezierCurveTo(0.48, 0.02, 0.02, 0.08, -0.12, -0.14);
      c.quadraticCurveTo(-0.24, -0.34, -0.52, -0.42);
    };
    pen.form(light(look, main, 0.6), trace);
    pen.clip(trace, () => {
      for (let i = 0; i < ribs; i++) {
        const a = -2.9 + (i / ribs) * 4.6;
        pen.stroke(i % 2 ? second : main, 0.62 / ribs, (c) => {
          c.moveTo(...polar(0.1, a + 0.7, 0.04, -0.4));
          c.quadraticCurveTo(...polar(0.36, a + 0.32, 0.04, -0.4), ...polar(0.72, a, 0.04, -0.4));
        });
      }
    });
    pen.ball(spot, 0.04, -0.38, 0.12);
    spiral(pen, look.ink, 0.04, -0.38, 0.1, 1.8, 0.018);
    mouth(pen, coat, -0.32, -0.33, 0.1, 0.23, 1.9);
  } else if (form === 4) {
    // Cowrie
    const trace = (c: Ctx) => c.ellipse(0, -0.3, 0.52, 0.3, 0, 0, TAU);
    pen.form(main, trace);
    pen.clip(trace, () => {
      for (let i = 0; i < ribs * 2; i++) pen.ball(i % 3 ? second : spot, ...polar(0.1 + ((i * 7) % 11) * 0.036, i * 2.4, 0, -0.34), 0.045 + (i % 3) * 0.012, undefined, 0, 0);
    });
    pen.ball(light(look, inside, 0.5), -0.02, -0.12, 0.42, 0.09, 0);
    pen.line(look.ink, 0.045, [-0.36, -0.12], [0.32, -0.12]);
    for (let i = 0; i < ribs + 2; i++) pen.line(look.pale, 0.022, [-0.33 + (i * 0.62) / (ribs + 1), -0.15], [-0.33 + (i * 0.62) / (ribs + 1), -0.09]);
  } else if (form === 5) {
    // Cone
    const trace = (c: Ctx) => traceSmooth(c, [[-0.48, -0.04], [-0.1, -0.42], [0.3, -0.74], [0.48, -0.66], [0.52, -0.42], [0.1, -0.1]]);
    pen.form(main, trace);
    pen.clip(trace, () => {
      for (let i = 0; i < ribs; i++) for (let k = -3; k <= 3; k++) {
        const [x, y] = [-0.44 + i * (0.96 / ribs) + k * 0.05, -0.04 - i * (0.66 / ribs) + k * 0.07 + (i % 2) * 0.035];
        pen.facet(k % 2 ? second : light(look, main, 0.6), [x - 0.05, y + 0.03], [x + 0.03, y + 0.02], [x + 0.03, y - 0.05]);
      }
    });
    pen.ball(light(look, main, 0.35), 0.42, -0.59, 0.09, 0.2, -0.75);
    spiral(pen, second, 0.42, -0.59, 0.08, 2, 0.022);
    pen.limb(light(look, inside, 0.4), [[-0.46, -0.03], [-0.16, -0.14], [0.2, -0.24]], [0.02, 0.05, 0.03]);
  } else if (form === 6) {
    // Sea urchin
    const trace = (c: Ctx) => {
      c.moveTo(-0.46, -0.08);
      c.bezierCurveTo(-0.66, -0.78, 0.66, -0.78, 0.46, -0.08);
      c.quadraticCurveTo(0, 0.06, -0.46, -0.08);
    };
    pen.form(main, trace);
    pen.clip(trace, () => {
      const n = Math.max(5, ribs);
      for (let i = 0; i <= n; i++) {
        const v = Math.sin(((i / n) * 2 - 1) * 1.45);
        for (let j = 0; j < 6; j++) {
          const t = (j + 0.5) / 6;
          const w = Math.sin(t * 2.1 + 0.18);
          pen.disc(i % 2 ? second : spot, v * w * 0.54, -0.6 + t * 0.58, 0.028 * (0.5 + w * 0.7), 0.028);
        }
      }
    });
    pen.ball(light(look, main, 0.5), 0, -0.59, 0.07, 0.03);
  } else if (form === 7) {
    // Limpet, like a tent
    const trace = (c: Ctx) => {
      c.moveTo(0.06, -0.62);
      c.quadraticCurveTo(-0.3, -0.36, -0.54, -0.04);
      c.quadraticCurveTo(0, 0.1, 0.54, -0.04);
      c.quadraticCurveTo(0.34, -0.36, 0.06, -0.62);
    };
    pen.form(main, trace);
    pen.clip(trace, () => {
      for (let i = 0; i < ribs; i++) if (i % 2 === 0) pen.facet(second, [0.06, -0.62], [-0.56 + (i * 1.12) / ribs, 0.1], [-0.56 + ((i + 1) * 1.12) / ribs, 0.1]);
      for (const k of [0.4, 0.75]) pen.stroke(spot, 0.03, (c) => {
        c.moveTo(0.06 - k * 0.6, -0.62 + k * 0.58);
        c.quadraticCurveTo(0.06, -0.62 + k * 0.76, 0.06 + k * 0.5, -0.62 + k * 0.58);
      });
    });
  } else if (form === 8) {
    // Giant clam
    const lip = (s: number) => (c: Ctx) => {
      c.moveTo(-0.6, -0.36);
      for (let i = 0; i < 5; i++) c.quadraticCurveTo(-0.48 + i * 0.24, -0.36 - s * (i % 2 ? -0.14 : 0.2), -0.36 + i * 0.24, -0.36);
      if (s > 0) c.bezierCurveTo(0.56, -0.86, -0.56, -0.86, -0.6, -0.36);
      else c.bezierCurveTo(0.6, 0.12, -0.6, 0.12, -0.6, -0.36);
      c.closePath();
    };
    for (const s of [1, -1]) {
      pen.form(s > 0 ? deep(look, main, 0.14) : main, lip(s));
      pen.clip(lip(s), () => {
        for (let i = 0; i <= ribs; i++) pen.line(second, 0.28 / ribs, [mix(-0.62, 0.62, i / ribs), -0.36], [mix(-0.2, 0.2, i / ribs), -0.36 - s * 0.46]);
      });
    }
    pen.stroke(inside, 0.05, (c) => {
      c.moveTo(-0.58, -0.36);
      for (let i = 0; i < 5; i++) c.quadraticCurveTo(-0.48 + i * 0.24, -0.36 + (i % 2 ? -0.14 : 0.2), -0.36 + i * 0.24, -0.36);
    });
  } else if (form === 9) {
    // Round snail
    pen.ball(main, 0.04, -0.4, 0.44, 0.4);
    const trace = (c: Ctx) => c.ellipse(0.04, -0.4, 0.44, 0.4, 0, 0, TAU);
    pen.clip(trace, () => {
      for (let i = 0; i < ribs + 2; i++) pen.line(second, 0.045, polar(0.2, (i / (ribs + 2)) * TAU, 0.08, -0.42), polar(0.5, (i / (ribs + 2)) * TAU + 0.4, 0.08, -0.42));
      spiral(pen, look.ink, 0.08, -0.42, 0.42, 2.4, 0.024);
      spiral(pen, light(look, main, 0.55), 0.085, -0.44, 0.4, 2.4, 0.03);
    });
    mouth(pen, coat, -0.32, -0.17, 0.14, 0.17, 0.4);
  } else if (form === 10) {
    // Thorny one
    for (let i = 0; i < ribs + 3; i++) {
      const a = -2.75 + (i / (ribs + 2)) * 3.3;
      const [x, y] = polar(0.3, a, 0.03, -0.36);
      pen.poly(light(look, second, 0.3), [polar(0.09, a + 1.57, x, y), polar(i % 2 ? 0.2 : 0.29, a - 0.15, x, y), polar(0.09, a - 1.57, x, y)]);
    }
    whorls(pen, coat, [[0.4, -0.66, 0.07, 0.08, 0.7], [0.29, -0.55, 0.15, 0.17, 0.7], [0.03, -0.35, 0.32, 0.29, 0.3]], true);
    pen.limb(main, [[-0.16, -0.16], [-0.34, -0.04], [-0.56, -0.03]], [0.13, 0.07, 0.03]);
    mouth(pen, coat, -0.16, -0.25, 0.12, 0.16, 0.6);
  } else if (form === 11) {
    // Two halves of a mussel
    for (const [s, color] of [[1, second], [-1, main]] as const) pen.at(0, 0, 1, (p) => {
      const trace = (c: Ctx) => {
        c.moveTo(0, -0.02);
        c.bezierCurveTo(s * 0.2, -0.08, s * 0.66, -0.4, s * 0.5, -0.68);
        c.bezierCurveTo(s * 0.36, -0.86, s * 0.02, -0.5, 0, -0.02);
      };
      p.form(color, trace);
      p.clip(trace, () => {
        for (let i = 1; i < ribs; i++) p.stroke(i % 2 ? spot : light(look, color, 0.4), 0.022, (c) => {
          const k = i / ribs;
          c.moveTo(0, -0.02);
          c.bezierCurveTo(s * 0.2 * k, -0.08, s * 0.66 * k, -0.4 * k, s * 0.5 * k, -0.68 * k);
          c.bezierCurveTo(s * 0.36 * k, -0.86 * k, s * 0.02, -0.5 * k, 0, -0.02);
        });
      });
    });
    pen.ball(spot, 0, -0.03, 0.05);
  } else if (form === 12) {
    // Sundial
    const trace = (c: Ctx) => c.arc(0, -0.44, 0.44, 0, TAU);
    pen.form(main, trace);
    pen.clip(trace, () => {
      const n = ribs * 2;
      for (const [r0, r1, shift] of [[0.29, 0.46, 0], [0.13, 0.27, 0.5]]) for (let i = 0; i < n; i++) if (i % 2) {
        const [a, b] = [((i + shift) / n) * TAU, ((i + 1 + shift) / n) * TAU];
        pen.facet(r0 > 0.2 ? second : spot, polar(r0, a, 0, -0.44), polar(r1, a, 0, -0.44), polar(r1, b, 0, -0.44), polar(r0, b, 0, -0.44));
      }
      for (const r of [0.28, 0.12]) pen.arc(look.pale, 0.02, 0, -0.44, r, 0, TAU);
      pen.disc(second, 0, -0.44, 0.07);
    });
  } else {
    // Helmet
    const trace = (c: Ctx) => traceSmooth(c, [[-0.5, -0.1], [-0.42, -0.5], [-0.06, -0.72], [0.36, -0.62], [0.52, -0.3], [0.38, -0.02], [-0.2, 0]]);
    pen.form(main, trace);
    pen.clip(trace, () => {
      for (let j = 0; j < 4; j++) for (let i = 0; i < ribs; i++) pen.box(j % 2 ? second : spot, -0.5 + (i * 1.06) / ribs + (j % 2) * 0.04, -0.62 + j * 0.15, 0.6 / ribs, 0.075, 0.02, 0);
    });
    whorls(pen, coat, [[0.34, -0.74, 0.05, 0.05, 0.2], [0.28, -0.68, 0.12, 0.07, 0.2]], false);
    pen.limb(light(look, inside, 0.4), [[-0.5, -0.1], [-0.18, -0.05], [0.3, -0.03]], [0.06, 0.09, 0.04]);
    for (let i = 0; i < 5; i++) pen.line(look.ink, 0.018, [-0.36 + i * 0.12, -0.1], [-0.34 + i * 0.12, -0.03]);
  }
}

// ── Customers ─────────

type CrabMood = 'smile' | 'wow' | 'calm' | 'sleep' | 'laugh' | 'unsure';

interface Shop {
  pen: Pen;
  look: Look;
  size: number;
  /** A shell for sale or for living */
  shell: (k: number, x: number, y: number, size: number, turn?: number, mirror?: boolean, form?: number) => void;
  /** Looks to the left. The claws are given from its middle. */
  crab: (k: number, x: number, y: number, size: number, mood: CrabMood, claws: readonly [Dot, Dot], home?: number | null) => void;
  tones: readonly string[];
  wood: string;
  gold: string;
  here: (k: number) => boolean;
}

function drawCrab(pen: Pen, look: Look, skin: string, mood: CrabMood, claws: readonly [Dot, Dot], home: (() => void) | null, band: string) {
  const dark = deep(look, skin, 0.22);
  if (home) home();
  for (const [i, x] of [-0.2, -0.05, 0.1].entries()) pen.limb(i % 2 ? dark : skin, [[x + 0.05, -0.16], [x - 0.09, -0.17], [x - 0.14, 0]], [0.036, 0.034, 0.012]);
  // The rear claw, the head, the claw in front
  const claw = ([x, y]: Dot, color: string, big: number) => {
    pen.limb(color, [[-0.22, -0.09], [mix(-0.22, x, 0.72), mix(-0.09, y, 0.3) + 0.03], [x, y]], [0.036, 0.034, 0.04]);
    const turn = Math.atan2(y + 0.14, x + 0.2);
    pen.at(x, y, big, (p) => {
      p.form(color, (c) => {
        c.moveTo(-0.05, -0.08);
        c.bezierCurveTo(0.1, -0.22, 0.34, -0.13, 0.36, -0.015);
        c.quadraticCurveTo(0.24, -0.06, 0.14, 0);
        c.quadraticCurveTo(0.24, 0.06, 0.34, 0.03);
        c.bezierCurveTo(0.3, 0.17, 0.08, 0.18, -0.05, 0.08);
        c.closePath();
      });
      for (const [dx, dy] of [[0.04, -0.03], [0.1, -0.08]]) p.disc(light(look, color, 0.5), dx, dy, 0.018);
    }, turn);
  };
  claw(claws[1], dark, 0.72);
  pen.blob(skin, [[-0.02, -0.36], [0.06, -0.12], [-0.06, -0.04], [-0.28, -0.08], [-0.33, -0.22], [-0.24, -0.35]]);
  for (const x of [-0.25, -0.1]) {
    pen.limb(skin, [[x, -0.31], [x - 0.015, -0.46]], [0.021, 0.02]);
    if (mood === 'sleep') {
      pen.ball(skin, x - 0.015, -0.485, 0.045);
      pen.arc(look.ink, 0.013, x - 0.018, -0.488, 0.026, 0.2, Math.PI - 0.2);
    } else {
      pen.ball(light(look, near(look, 48, 0.8), 0.45), x - 0.015, -0.485, 0.048);
      pen.disc(look.ink, x - 0.03, mood === 'unsure' ? -0.47 : -0.488, 0.024, 0.029);
      pen.disc(look.pale, x - 0.037, -0.498, 0.008);
    }
  }
  for (const s of [-1, 1]) pen.disc(withAlpha(near(look, 5, 0.56), 0.5), -0.185 + s * 0.09, -0.19, 0.026, 0.017);
  if (mood === 'wow') pen.disc(look.ink, -0.19, -0.175, 0.025, 0.032);
  else if (mood === 'laugh') pen.form(look.ink, (c) => {
    c.moveTo(-0.245, -0.215);
    c.quadraticCurveTo(-0.19, -0.1, -0.135, -0.215);
    c.closePath();
  }, 0);
  else if (mood === 'unsure') pen.line(look.ink, 0.014, [-0.23, -0.175], [-0.205, -0.19], [-0.18, -0.175], [-0.155, -0.19]);
  else pen.arc(look.ink, 0.014, -0.19, -0.215, 0.05, 0.35, Math.PI - 0.35);
  if (band) pen.limb(band, [[-0.3, -0.3], [-0.17, -0.335], [-0.04, -0.32]], [0.018, 0.022, 0.018]);
  claw(claws[0], skin, 1);
}

const REST: readonly [Dot, Dot] = [[-0.36, -0.12], [-0.42, -0.24]];
const WAVE: readonly [Dot, Dot] = [[-0.4, -0.42], [-0.44, -0.18]];

type Scene = (shop: Shop) => void;

const SCENES: readonly Scene[] = [
  ({ pen, look, crab, shell, gold }) => {
    // Does it suit me?
    crab(0, 0.2, 0, 0.8, 'laugh', WAVE);
    pen.line(gold, 0.034, [-0.42, -0.04], [-0.42, -0.36]);
    pen.box(gold, -0.52, -0.05, 0.2, 0.05, 0.02);
    pen.ball(gold, -0.42, -0.5, 0.19, 0.23);
    pen.ball(light(look, near(look, 205, 0.68), 0.4), -0.42, -0.5, 0.15, 0.19);
    pen.line(look.pale, 0.02, [-0.5, -0.46], [-0.4, -0.6]);
    shell(1, 0.66, 0.02, 0.34);
  },
  ({ pen, look, shell, crab, wood, tones }) => {
    // This one has a view of the sea
    shell(0, 0.18, 0, 0.92, 0, false, 9);
    pen.box(wood, 0.02, -0.52, 0.28, 0.24, 0.12);
    pen.box(light(look, near(look, 200, 0.66), 0.35), 0.045, -0.5, 0.23, 0.2, 0.1);
    pen.stroke(near(look, 210, 0.44), 0.03, (c) => {
      c.moveTo(0.05, -0.38);
      c.quadraticCurveTo(0.1, -0.42, 0.16, -0.38);
      c.quadraticCurveTo(0.22, -0.34, 0.27, -0.38);
    });
    pen.box(tones[0], 0.0, -0.3, 0.32, 0.045, 0.01);
    for (let i = 0; i < 5; i++) pen.line(tones[0], 0.014, [0.02 + i * 0.07, -0.26], [0.02 + i * 0.07, -0.19]);
    crab(0, -0.36, 0.02, 0.62, 'wow', [[-0.34, -0.36], [-0.4, -0.16]]);
  },
  ({ pen, look, size, crab, tones, wood, gold }) => {
    // Brought the furniture
    crab(0, 0.1, 0, 0.9, 'calm', [[-0.38, -0.14], [-0.42, -0.26]], 9);
    pen.at(0.33, -0.02 - size * 0.67, 1, (p) => {
      p.box(tones[0], -0.22, -0.13, 0.4, 0.13, 0.04);
      p.box(tones[0], -0.25, -0.24, 0.12, 0.25, 0.04);
      p.box(tones[0], 0.1, -0.24, 0.12, 0.25, 0.04);
      p.ball(tones[1 % tones.length], -0.03, -0.16, 0.08, 0.06, 0.3);
      p.line(wood, 0.02, [0.17, -0.24], [0.17, -0.42]);
      p.poly(gold, [[0.09, -0.4], [0.25, -0.4], [0.21, -0.54], [0.13, -0.54]]);
      p.box(wood, -0.27, -0.29, 0.2, 0.04, 0.01);
      for (const x of [-0.24, -0.12]) p.line(wood, 0.018, [x, -0.29], [x, -0.42]);
    }, 0.06);
    pen.box(wood, -0.68, -0.2, 0.2, 0.2, 0.02);
    pen.ball(near(look, 130, 0.5), -0.6, -0.28, 0.07);
    pen.ball(near(look, 130, 0.42), -0.54, -0.25, 0.055);
  },
  ({ pen, look, shell, tones, gold }) => {
    // The snail compares
    shell(0, -0.6, 0, 0.54);
    shell(1, 0.62, 0, 0.54, 0, true);
    const skin = near(look, 34, 0.66);
    pen.at(0.02, 0, 1, (p) => {
      p.limb(skin, [[0.27, -0.02], [0, -0.05], [-0.13, -0.1], [-0.15, -0.34]], [0.02, 0.06, 0.07, 0.06]);
      p.ball(tones[0], 0.09, -0.24, 0.2, 0.19);
      spiral(p, light(look, tones[0], 0.6), 0.09, -0.24, 0.17, 2.2, 0.03);
      p.ball(skin, -0.16, -0.38, 0.08, 0.07);
      for (const s of [-1, 1]) {
        p.line(skin, 0.024, [-0.16 + s * 0.035, -0.43], [-0.17 + s * 0.07, -0.54]);
        p.disc(look.ink, -0.17 + s * 0.07, -0.55, 0.022);
        p.ball(withAlpha(light(look, near(look, 205, 0.7), 0.4), 0.8), -0.165 + s * 0.045, -0.395, 0.038, 0.038, 0, 0.012);
        p.disc(look.ink, -0.175 + s * 0.045, -0.393, 0.012);
      }
      p.line(look.ink, 0.012, [-0.2, -0.335], [-0.13, -0.335]);
    });
    // Tags without a word
    for (const s of [-1, 1]) {
      pen.line(gold, 0.02, [s * 0.4, 0], [s * 0.4, -0.6]);
      pen.poly(gold, [[s * 0.42, -0.62], [s * 0.36, -0.66], [s * 0.3, -0.58], [s * 0.38, -0.52], [s * 0.44, -0.55]]);
      pen.disc(look.ink, s * 0.4, -0.6, 0.01);
    }
  },
  ({ pen, look, crab, tones, gold, wood, here }) => {
    // Not for sale
    pen.box(wood, -0.02, -0.2, 0.46, 0.2, 0.02);
    pen.box(gold, 0.0, -0.17, 0.42, 0.03, 0.01, 0);
    pen.blob(tones[0], [[0.0, -0.21], [0.02, -0.32], [0.21, -0.28], [0.4, -0.32], [0.42, -0.21], [0.21, -0.19]]);
    const pearl = light(look, near(look, 330, 0.8), 0.6);
    pen.ball(pearl, 0.21, -0.42, 0.15);
    pen.arc(look.pale, 0.026, 0.21, -0.42, 0.1, 3.4, 4.5);
    for (const s of [-1, 1]) pen.arc(look.ink, 0.013, 0.21 + s * 0.05, -0.43, 0.022, Math.PI, TAU);
    pen.arc(look.ink, 0.013, 0.21, -0.39, 0.03, 0.4, Math.PI - 0.4);
    pen.form(withAlpha(look.pale, 0.24), (c) => {
      c.moveTo(-0.03, -0.2);
      c.lineTo(-0.03, -0.5);
      c.bezierCurveTo(-0.03, -0.86, 0.45, -0.86, 0.45, -0.5);
      c.lineTo(0.45, -0.2);
      c.closePath();
    }, 0.012, withAlpha(look.pale, 0.9));
    pen.ball(gold, 0.21, -0.79, 0.028);
    pen.line(withAlpha(look.pale, 0.8), 0.022, [0.03, -0.32], [0.03, -0.52]);
    if (here(0)) crab(0, -0.42, 0, 0.62, 'wow', [[-0.3, -0.06], [-0.1, -0.5]]);
  },
  ({ pen, look, tones, gold, shell }) => {
    // Eight very polite arms
    const skin = near(look, 345, 0.52);
    const cup = light(look, skin, 0.5);
    const arms: readonly (readonly Dot[])[] = [
      [[-0.12, -0.24], [-0.4, -0.3], [-0.52, -0.5], [-0.42, -0.62]],
      [[0.12, -0.24], [0.4, -0.3], [0.54, -0.48], [0.46, -0.62]],
      [[-0.12, -0.2], [-0.36, -0.1], [-0.6, -0.2], [-0.68, -0.32]],
      [[0.12, -0.2], [0.36, -0.1], [0.6, -0.18], [0.7, -0.32]],
      [[-0.1, -0.16], [-0.26, -0.02], [-0.42, -0.02], [-0.5, -0.07]],
      [[0.1, -0.16], [0.26, -0.02], [0.42, -0.02], [0.52, -0.07]],
      [[-0.06, -0.16], [-0.1, -0.03], [-0.2, 0], [-0.26, -0.04]],
      [[0.06, -0.16], [0.1, -0.03], [0.2, 0], [0.26, -0.04]],
    ];
    const parcel = (x: number, y: number, s: number, k: number) => pen.at(x, y, s, (p) => {
      p.box(tones[k % tones.length], -0.5, -1, 1, 1, 0.08);
      p.flat(gold, -0.09, -1, 0.18, 1);
      p.flat(gold, -0.5, -0.6, 1, 0.16);
      for (const side of [-1, 1]) p.ball(gold, side * 0.17, -1.08, 0.17, 0.1, side * -0.4);
    }, 0, false, 0.06);
    for (const [i, arm] of arms.entries()) {
      pen.limb(i % 2 ? skin : deep(look, skin, 0.1), arm, [0.066, 0.056, 0.036, 0.018]);
      for (const t of [0.4, 0.62, 0.8]) {
        const k = Math.min(2, Math.floor(t * 3));
        pen.disc(cup, ...between(arm[k], arm[k + 1], t * 3 - k), 0.014);
      }
    }
    pen.blob(skin, [[-0.18, -0.18], [-0.2, -0.36], [-0.24, -0.62], [0, -0.82], [0.24, -0.62], [0.2, -0.36], [0.18, -0.18], [0, -0.13]]);
    for (const [x, y, r] of [[-0.1, -0.7, 0.03], [0.06, -0.74, 0.022], [0.13, -0.64, 0.03]]) pen.disc(cup, x, y, r);
    for (const s of [-1, 1]) {
      pen.ball(light(look, near(look, 48, 0.8), 0.45), s * 0.08, -0.4, 0.052);
      pen.disc(look.ink, s * 0.08, -0.39, 0.036, 0.018);
      pen.disc(withAlpha(near(look, 5, 0.6), 0.6), s * 0.14, -0.32, 0.028, 0.018);
    }
    pen.arc(look.ink, 0.014, 0, -0.33, 0.04, 0.3, Math.PI - 0.3);
    for (const s of [-1, 1]) pen.poly(gold, [[0, -0.21], [s * 0.09, -0.25], [s * 0.09, -0.17]]);
    parcel(-0.42, -0.64, 0.19, 0);
    shell(1, 0.46, -0.62, 0.24);
    parcel(-0.7, -0.34, 0.16, 1);
    parcel(0.71, -0.34, 0.17, 2);
  },
  ({ pen, look, crab, shell, tones, here }) => {
    // Between two houses one wears a towel
    shell(0, -0.56, 0, 0.46, 0, true);
    crab(0, 0.02, 0, 0.88, 'unsure', [[-0.3, -0.06], [-0.34, -0.38]], null);
    pen.at(0.02, 0, 0.88, (p) => {
      p.blob(light(look, tones[0], 0.5), [[-0.06, -0.33], [0.14, -0.4], [0.34, -0.26], [0.36, -0.06], [0.12, -0.02], [-0.02, -0.08]]);
      for (const x of [0.06, 0.16, 0.26]) p.curve(tones[0], 0.03, [[x - 0.02, -0.36 + x * 0.2], [x + 0.03, -0.2], [x, -0.05]]);
    });
    if (here(1)) shell(1, 0.62, 0, 0.52);
  },
  ({ crab, here }) => {
    // The whole family
    crab(0, 0.42, 0, 0.92, 'smile', REST);
    crab(1, -0.2, 0.02, 0.6, 'laugh', WAVE);
    if (here(2)) crab(2, -0.56, 0.03, 0.42, 'wow', REST);
  },
  ({ pen, look, crab }) => {
    // A little too much house
    crab(0, 0.06, 0, 0.84, 'wow', [[-0.36, -0.3], [-0.42, -0.14]], 2);
    for (const s of [0, 1, 2]) pen.line(look.pale, 0.02, [0.56 + s * 0.03, -0.74 + s * 0.12], [0.64 + s * 0.03, -0.78 + s * 0.12]);
  },
  ({ pen, look, shell, tones, gold }) => {
    // The seahorse only wants to look
    shell(0, 0.36, 0, 0.7);
    const skin = near(look, 40, 0.68);
    pen.at(-0.3, -0.06, 1.05, (p) => {
      p.stroke(deep(look, skin, 0.7), 0.075, (c) => {
        c.moveTo(0.05, -0.2);
        c.bezierCurveTo(0.06, 0.06, -0.14, 0.06, -0.12, -0.05);
        c.quadraticCurveTo(-0.08, -0.1, -0.05, -0.04);
      });
      p.stroke(skin, 0.055, (c) => {
        c.moveTo(0.05, -0.2);
        c.bezierCurveTo(0.06, 0.06, -0.14, 0.06, -0.12, -0.05);
        c.quadraticCurveTo(-0.08, -0.1, -0.05, -0.04);
      });
      p.poly(tones[0], [[-0.05, -0.42], [-0.18, -0.38], [-0.17, -0.26], [-0.03, -0.26]]);
      p.limb(skin, [[0.0, -0.62], [-0.02, -0.46], [0.07, -0.34], [0.04, -0.16]], [0.07, 0.075, 0.105, 0.035]);
      for (const y of [-0.44, -0.37, -0.3, -0.23]) p.curve(deep(look, skin, 0.35), 0.014, [[0.0, y], [0.07, y + 0.02], [0.13, y - 0.02]]);
      p.ball(skin, 0.02, -0.68, 0.088, 0.078);
      p.limb(skin, [[0.06, -0.66], [0.2, -0.62]], [0.036, 0.026]);
      for (const [x, y] of [[-0.05, -0.77], [0.01, -0.79], [0.06, -0.77]]) p.facet(tones[0], [x - 0.03, y + 0.05], [x, y - 0.045], [x + 0.03, y + 0.05]);
      p.disc(look.ink, 0.04, -0.7, 0.016);
      p.line(gold, 0.018, [-0.06, -0.56], [0.04, -0.54], [0.06, -0.57]);
      p.box(tones[1 % tones.length], 0.13, -0.38, 0.13, 0.11, 0.02);
      p.arc(tones[1 % tones.length], 0.016, 0.195, -0.38, 0.04, Math.PI, TAU);
    });
  },
  ({ pen, look, crab, shell, tones, wood, gold }) => {
    // Fresh paint
    shell(0, -0.32, 0, 0.72, 0, false, 6);
    crab(0, 0.44, 0, 0.74, 'calm', [[-0.36, -0.42], [-0.3, -0.1]]);
    pen.line(wood, 0.024, [0.1, -0.34], [-0.05, -0.46]);
    pen.ball(tones[0], -0.08, -0.48, 0.045, 0.03, 0.6);
    pen.box(gold, 0.02, -0.12, 0.13, 0.12, 0.01);
    pen.ball(tones[0], 0.085, -0.12, 0.062, 0.02);
    pen.limb(tones[0], [[0.05, -0.11], [0.045, -0.05]], [0.012, 0.014], 0);
    for (const [x, y] of [[-0.58, -0.04], [-0.1, 0.02]]) pen.disc(near(look, 5, 0.5), x, y, 0.03, 0.012);
  },
  ({ pen, look, crab, shell, tones }) => {
    // Moved in already
    crab(0, 0.0, 0, 0.94, 'sleep', [[-0.34, -0.05], [-0.4, -0.08]]);
    for (const [x, y, r] of [[-0.44, -0.6, 0.035], [-0.52, -0.72, 0.05], [-0.62, -0.88, 0.07]]) pen.ball(withAlpha(look.pale, 0.35), x, y, r, undefined, 0, 0.012);
    pen.blob(light(look, tones[0], 0.3), [[-0.6, -0.02], [-0.56, -0.09], [-0.2, -0.08], [-0.16, -0.01], [-0.38, 0.03]]);
    shell(1, 0.7, 0.02, 0.34);
  },
];

// scheme-mode: semantic — bg tints the water, foregrounds are the shells and shelves
export const shellShopScallops: PatternGenerator = {
  name: 'shell-shop-scallops',
  displayName: 'Shell Shop Scallops',
  description:
    'A shop for used shells under water: hermit crabs try on houses before a mirror, one wants a view of the sea, one brought the furniture, a snail compares, a pearl is not for sale and an octopus wraps everything with eight polite arms.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shellSize = getParam(options, paramDefs, 'shellSize');
    const ribs = getParam(options, paramDefs, 'ribs');
    const customers = getParam(options, paramDefs, 'customers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.41, 78);
    const own = forkRand(rand);
    const order = shuffledOrder(own, SCENES.length);
    const [slideX, slideY, hueRoll] = rolls(own, 3);
    const cellAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.014);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [1.68, 1.3];

    const tones = single ? [0.5, 0.32, 0.7].map((level) => toned(look, look.brights[0], level)) : look.brights.map((color) => toned(look, color, night ? 0.58 : 0.5));
    const at = (i: number) => tones[wrapIndex(i, tones.length)];
    const wood = near(look, 28, night ? 0.42 : 0.46);
    const gold = near(look, 44, 0.76);
    const water = (row: number) => {
      const hue = near(look, wrapIndex(row, 2) ? 200 : 165, 0.5);
      return night ? lerpColor(ink, hue, 0.24) : lerpColor(bg, hue, 0.34);
    };
    const reach = Math.ceil(halfX / across) + 1;
    const rows = Math.ceil(halfY / down) + 2;
    const bowl = across / 2;

    for (let row = -rows; row <= rows; row++) {
      const floor = (row + slideY) * down + 0.35;
      if (floor < -halfY - 1 || floor > halfY + 1.4) continue;
      const shift = (wrapIndex(row, 2) * 0.5 + slideX) * across;
      const cells: { x: number; col: number }[] = [];
      for (let col = -reach; col <= reach; col++) {
        const x = col * across + shift;
        if (Math.abs(x) < halfX + 1.2) cells.push({ x, col });
      }
      const top = floor - down;
      pen.flat(water(row), -halfX - 0.1, top - 0.02, halfX * 2 + 0.2, down + 0.06);

      // The shelf above ends in two rows of overlapping scallops
      const above = (wrapIndex(row - 1, 2) * 0.5 + slideX) * across;
      for (const layer of [0, 1]) for (let col = -reach - 1; col <= reach + 1; col++) {
        const x = (col + (layer ? 0 : 0.5)) * across + above;
        if (Math.abs(x) > halfX + bowl + 0.1) continue;
        const hue = at(col + row * 2 + layer * 2 + Math.floor(hueRoll * 7));
        const base = night ? lerpColor(ink, hue, layer ? 0.5 : 0.36) : lerpColor(pale, hue, layer ? 0.46 : 0.32);
        const deepest = layer ? 0.5 : 0.62;
        const scallop = (k: number) => (c: Ctx) => {
          c.moveTo(x - bowl * k, top);
          c.bezierCurveTo(x - bowl * k, top + deepest * 1.32 * k, x + bowl * k, top + deepest * 1.32 * k, x + bowl * k, top);
          c.closePath();
        };
        pen.form(base, scallop(1));
        pen.clip(scallop(1), () => {
          const n = Math.round(mix(6, 14, ribs));
          for (let i = 0; i < n; i++) if (i % 2) pen.facet(night ? lerpColor(ink, hue, layer ? 0.62 : 0.44) : lerpColor(pale, hue, layer ? 0.32 : 0.2), [x, top], polar(1.3, (i / n) * Math.PI, x, top), polar(1.3, ((i + 1) / n) * Math.PI, x, top));
        });
        pen.stroke(gold, 0.026, (c) => {
          c.moveTo(x - bowl * 0.93, top);
          c.bezierCurveTo(x - bowl * 0.93, top + deepest * 1.22, x + bowl * 0.93, top + deepest * 1.22, x + bowl * 0.93, top);
        });
      }
      // Seaweed for curtains
      for (const { x, col } of cells) {
        const [sway, long, tone] = rolls(cellAt(row, col, 1), 3);
        const green = near(look, 135, (night ? 0.42 : 0.4) + tone * 0.12);
        for (let k = 0; k < 3; k++) {
          const sx = x + across / 2 + (k - 1) * 0.085;
          const end = 0.62 + long * 0.3 - (k % 2) * 0.12;
          const points: Dot[] = [0, 1, 2, 3, 4].map((i) => [sx + Math.sin(i * 1.7 + sway * 6 + k) * 0.045, top + (end * i) / 4]);
          pen.limb(k % 2 ? deep(look, green, 0.16) : green, points, [0.03, 0.05, 0.045, 0.04, 0.012], 0.01);
        }
        for (let k = 0; k < 4; k++) {
          const roll = cellAt(row, col, 10 + k)();
          pen.ball(withAlpha(pale, 0.3), x + across * (0.4 + k * 0.045), floor - 0.2 - roll * 0.7, 0.022 + (k % 3) * 0.013, undefined, 0, 0.01);
        }
      }
      // Sand on the shelf
      const sand = night ? lerpColor(ink, near(look, 40, 0.7), 0.5) : light(look, near(look, 40, 0.76), 0.35);
      pen.form(sand, (c) => {
        c.moveTo(-halfX - 0.2, floor + 0.09);
        for (let x = -halfX - 0.2; x < halfX + 0.3; x += 0.08) c.lineTo(x, floor - 0.05 + Math.sin((x - shift) * 4.2 + row) * 0.014);
        c.lineTo(halfX + 0.3, floor + 0.09);
      });
      pen.flat(deep(look, wood, 0.72), -halfX - 0.1, floor + 0.05, halfX * 2 + 0.2, 0.08);
      pen.flat(wood, -halfX - 0.1, floor + 0.06, halfX * 2 + 0.2, 0.06);

      const shopAt = (spot: Pen, col: number): Shop => {
        const serial = col * 5 + row * 3 + Math.floor(hueRoll * 11);
        const coat = (k: number): Coat => {
          const main = at(serial + k * 2);
          return {
            look,
            main,
            second: distinct(main, [light(look, at(serial + k * 2 + 1), 0.35), pale, ink], 80),
            spot: distinct(main, [gold, pale, ink], 90),
            inside: light(look, near(look, 10, 0.66), 0.25),
            ribs: Math.round(mix(4, 11, ribs)),
          };
        };
        const formOf = (k: number) => wrapIndex(col * 3 + row * 5 + k * 5 + Math.floor(hueRoll * 14), FORMS);
        const shell = (k: number, x: number, y: number, size: number, turn = 0, mirror = false, form = formOf(k)) => {
          soft(spot, x, y, size * 0.5, 0.03);
          spot.at(x, y, size * shellSize, (p) => drawShell(p, form, coat(k)), turn, mirror, 0.022);
        };
        return {
          pen: spot,
          look,
          size: shellSize,
          shell,
          crab: (k, x, y, size, mood, claws, home) => {
            const skin = near(look, [12, 28, 350, 20][wrapIndex(serial + k, 4)], [0.54, 0.62, 0.6, 0.48][wrapIndex(serial + k, 4)]);
            soft(spot, x, y, size * 0.4, 0.03);
            // Homes that look good on a back
            const form = home ?? [1, 3, 9, 13, 1, 5, 10][wrapIndex(serial + k * 3, 7)];
            spot.at(x, y, size, (p) => drawCrab(p, look, skin, mood, claws, home === null ? null : () => p.at(0.2, -0.04, 0.94 * shellSize, (q) => drawShell(q, form, coat(k + 1)), form === 2 ? 0.34 : 0.05, false, 0.018), wrapIndex(serial + k, 3) === 0 ? at(serial + 3) : ''), 0, false, 0.018);
          },
          tones: [at(serial + 1), at(serial + 2), at(serial + 3)],
          wood,
          gold,
          here: (k) => cellAt(row, col, k + 5)() < customers,
        };
      };
      for (const { x, col } of cells) {
        const [flip, come] = rolls(cellAt(row, col, 2), 2);
        pen.at(x, floor, 1, (p) => {
          const shop = shopAt(p, col);
          if (come < 0.25 + customers) SCENES[order[wrapIndex(col + row * 5, SCENES.length)]](shop);
          else for (const [k, px, size] of [[0, -0.48, 0.5], [1, 0.06, 0.62], [2, 0.58, 0.46]]) shop.shell(k, px, 0, size, 0, k === 1);
        }, 0, flip < 0.5);
      }
    }
    ctx.restore();
  },
};
