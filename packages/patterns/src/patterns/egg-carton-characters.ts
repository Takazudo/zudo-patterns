import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cartonSize', label: 'Carton Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'characters', label: 'Characters', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'surprises', label: 'Surprises', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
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

// ── Small helpers ─────────

const nth = <T,>(list: readonly T[], i: number): T => list[wrapIndex(Math.floor(i), list.length)];

// ── Eggs, one unit high around their middle. The cup hides what is below 0.26. ─────────

interface Kitchen {
  look: Look;
  red: string;
  blue: string;
  gold: string;
  green: string;
  pink: string;
  plum: string;
  brown: string;
  cream: string;
}

interface Egg {
  shell: string;
  /** Lines of the face */
  line: string;
  /** Which way it looks, and a number of its own */
  gaze: number;
  own: number;
  kitchen: Kitchen;
}

const shellPath = (c: Ctx) => {
  c.moveTo(0, -0.5);
  c.bezierCurveTo(0.25, -0.5, 0.39, -0.12, 0.39, 0.12);
  c.bezierCurveTo(0.39, 0.36, 0.22, 0.5, 0, 0.5);
  c.bezierCurveTo(-0.22, 0.5, -0.39, 0.36, -0.39, 0.12);
  c.bezierCurveTo(-0.39, -0.12, -0.25, -0.5, 0, -0.5);
};

/** Shell with its shade, light and freckles. `paint` stays inside the outline. */
function drawShell(pen: Pen, color: string, freckles = 0, paint?: () => void) {
  const { look } = pen;
  pen.form(color, shellPath);
  pen.clip(shellPath, () => {
    paint?.();
    for (let i = 0; i < freckles; i++) pen.disc(deep(look, color, 0.34), ...polar(0.1 + ((i * 0.37) % 1) * 0.36, i * 2.4, 0, -0.02), 0.012 + (i % 3) * 0.005);
    pen.form(withAlpha(look.ink, 0.13), (c) => {
      c.moveTo(0.1, -0.6);
      c.bezierCurveTo(0.42, -0.1, 0.32, 0.3, -0.3, 0.46);
      c.lineTo(0.5, 0.6);
      c.lineTo(0.5, -0.6);
      c.closePath();
    }, 0);
  });
  pen.disc(withAlpha(look.pale, 0.5), -0.18, -0.26, 0.05, 0.1, 0.5);
}

type EggMood = 'calm' | 'smile' | 'shut' | 'open' | 'worry' | 'proud' | 'wink';

function drawFace(pen: Pen, { line, shell, gaze, kitchen }: Egg, mood: EggMood = 'calm', y = 0, size = 1) {
  pen.at(gaze * 0.03, y, size, (p) => {
    for (const s of [-1, 1]) {
      const x = s * 0.115;
      p.disc(lerpColor(shell, kitchen.pink, 0.55), s * 0.2, 0.07, 0.045, 0.03);
      if (mood === 'shut') p.arc(line, 0.022, x, -0.015, 0.038, 0.15, Math.PI - 0.15);
      else if (mood === 'proud' || (mood === 'wink' && s > 0)) p.arc(line, 0.022, x, 0.015, 0.038, Math.PI + 0.15, -0.15);
      else p.disc(line, x + gaze * 0.012, 0, 0.022, 0.029);
      if (mood === 'worry') p.line(line, 0.017, [x - s * 0.045, -0.075], [x + s * 0.035, -0.055]);
    }
    if (mood === 'open') p.disc(line, 0.01, 0.1, 0.028, 0.036);
    else if (mood === 'worry') p.curve(line, 0.02, [[-0.05, 0.1], [-0.02, 0.085], [0.02, 0.105], [0.05, 0.09]]);
    else if (mood === 'calm') p.arc(line, 0.02, 0, 0.055, 0.04, 0.5, Math.PI - 0.5);
    else p.arc(line, 0.021, 0, 0.04, 0.06, 0.4, Math.PI - 0.4);
  });
}

/** A thin arm from the side of the egg to a hand */
function eggArm(pen: Pen, { shell }: Egg, side: number, to: Dot, y = 0.14) {
  const from: Dot = [side * 0.35, y];
  pen.limb(shell, [from, elbow(from, to, 0.13, 0.13, side), to], [0.028, 0.026, 0.03], 0.024);
}

const note = (pen: Pen, color: string, x: number, y: number) => {
  pen.disc(color, x, y, 0.035, 0.026, -0.4);
  pen.line(color, 0.017, [x + 0.03, y - 0.01], [x + 0.03, y - 0.13], [x + 0.08, y - 0.09]);
};

const heart = (pen: Pen, color: string, x: number, y: number, r: number) => pen.form(color, (c) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.3, x - r * 0.7, y - r * 1.3, x, y - r * 0.4);
  c.bezierCurveTo(x + r * 0.7, y - r * 1.3, x + r * 1.9, y - r * 0.3, x, y + r);
}, 0.016);

type Character = (pen: Pen, egg: Egg) => void;

const CHARACTERS: readonly Character[] = [
  (pen, egg) => { // Moustache, bowler hat and one eyeglass
    const { kitchen: { look, gold }, line } = egg;
    drawShell(pen, egg.shell);
    drawFace(pen, egg, 'calm', -0.06);
    const hair = distinct(egg.shell, [lerpColor(look.ink, egg.shell, 0.16), look.pale], 90);
    for (const s of [-1, 1]) pen.form(hair, (c) => {
      c.moveTo(0, 0.0);
      c.bezierCurveTo(s * 0.1, -0.04, s * 0.17, 0.08, s * 0.27, 0.0);
      c.bezierCurveTo(s * 0.33, -0.06, s * 0.27, -0.12, s * 0.23, -0.07);
      c.bezierCurveTo(s * 0.32, -0.16, s * 0.42, 0.0, s * 0.28, 0.08);
      c.bezierCurveTo(s * 0.16, 0.14, s * 0.06, 0.1, 0, 0.05);
    }, 0.014);
    pen.arc(gold, 0.022, 0.12, -0.06, 0.07, 0, TAU);
    pen.curve(gold, 0.012, [[0.19, -0.05], [0.29, 0.06], [0.33, 0.2]]);
    pen.form(look.ink, (c) => c.ellipse(0, -0.34, 0.23, 0.24, 0, Math.PI, 0), 0.02, line);
    pen.ball(look.ink, 0, -0.34, 0.34, 0.05, 0, 0.02);
    pen.flat(egg.kitchen.red, -0.22, -0.42, 0.44, 0.05);
  },
  (pen, egg) => { // Plaster on the crack, thermometer in the mouth
    const { kitchen: { cream, red, look, blue } } = egg;
    drawShell(pen, egg.shell);
    pen.curve(egg.line, 0.016, [[0.02, -0.5], [0.07, -0.4], [0.0, -0.33], [0.09, -0.24], [0.05, -0.17]]);
    for (const turn of [0.7, -0.8]) pen.at(0.06, -0.3, 1, (p) => {
      p.box(cream, -0.13, -0.045, 0.26, 0.09, 0.04, 0.016);
      for (const x of [-0.09, 0.09]) for (const y of [-0.015, 0.015]) p.disc(deep(look, cream, 0.3), x, y, 0.007);
    }, turn);
    drawFace(pen, egg, 'worry', 0);
    pen.line(egg.line, 0.05, [0.03, 0.1], [0.27, 0.0]);
    pen.line(look.pale, 0.032, [0.03, 0.1], [0.27, 0.0]);
    pen.line(red, 0.014, [0.03, 0.1], [0.18, 0.04]);
    pen.limb(blue, [[-0.4, 0.22], [0, 0.29], [0.4, 0.22]], [0.07, 0.075, 0.07]);
  },
  (pen, egg) => { // Reads
    const { kitchen: { red, look, blue }, line } = egg;
    drawShell(pen, egg.shell, 9);
    drawFace(pen, { ...egg, gaze: 0 }, 'smile', -0.12);
    for (const s of [-1, 1]) pen.stroke(line, 0.018, (c) => c.roundRect(s * 0.115 - 0.075, -0.18, 0.15, 0.12, 0.05));
    pen.line(line, 0.016, [-0.04, -0.13], [0.04, -0.13]);
    pen.form(red, (c) => {
      c.moveTo(0, 0.12);
      c.quadraticCurveTo(-0.15, 0.03, -0.31, 0.08);
      c.lineTo(-0.31, 0.34);
      c.lineTo(0.31, 0.34);
      c.lineTo(0.31, 0.08);
      c.quadraticCurveTo(0.15, 0.03, 0, 0.12);
    });
    pen.line(deep(look, red, 0.5), 0.02, [0, 0.12], [0, 0.34]);
    for (const s of [-1, 1]) {
      pen.disc(look.pale, s * 0.15, 0.19, 0.05);
      pen.limb(egg.shell, [[s * 0.36, 0.1], [s * 0.33, 0.2], [s * 0.26, 0.2]], [0.028, 0.03, 0.034], 0.022);
    }
    pen.ball(blue, 0, -0.5, 0.05);
  },
  (pen, egg) => { // Pirate
    const { kitchen: { red, look, gold }, line } = egg;
    drawShell(pen, egg.shell, 0, () => {
      pen.form(red, (c) => {
        c.moveTo(-0.5, -0.18);
        c.quadraticCurveTo(0, -0.3, 0.5, -0.18);
        c.lineTo(0.5, -0.6);
        c.lineTo(-0.5, -0.6);
        c.closePath();
      });
      for (const [x, y] of [[-0.2, -0.32], [-0.04, -0.42], [0.1, -0.33], [0.22, -0.26], [-0.08, -0.29]]) pen.disc(look.pale, x, y, 0.024);
    });
    for (const [x, y] of [[0.46, -0.24], [0.44, -0.08]]) pen.poly(red, [[0.31, -0.2], [x, y - 0.04], [x - 0.01, y + 0.06]], 0.018);
    drawFace(pen, egg, 'smile');
    pen.line(line, 0.02, [-0.33, -0.13], [0.3, 0.02]);
    pen.form(line, (c) => {
      c.moveTo(-0.2, -0.05);
      c.lineTo(-0.03, -0.01);
      c.quadraticCurveTo(-0.04, 0.08, -0.12, 0.07);
      c.quadraticCurveTo(-0.2, 0.05, -0.2, -0.05);
    }, 0);
    pen.arc(gold, 0.02, 0.38, 0.12, 0.04, -0.5, 3.6);
  },
  (pen, egg) => { // Cook
    const { kitchen: { cream, look, red, brown } } = egg;
    for (const [x, y, r] of [[-0.17, -0.62, 0.13], [0.17, -0.62, 0.13], [0, -0.69, 0.16]]) pen.ball(look.pale, x, y, r);
    pen.box(look.pale, -0.2, -0.6, 0.4, 0.26, 0.03);
    pen.flat(look.pale, -0.17, -0.66, 0.34, 0.14);
    drawShell(pen, egg.shell, 6);
    pen.limb(cream, [[-0.23, -0.35], [0, -0.41], [0.23, -0.35]], [0.045, 0.05, 0.045]);
    drawFace(pen, egg, 'proud', -0.02);
    pen.blob(red, [[-0.2, 0.2], [0, 0.17], [0.2, 0.2], [0.09, 0.25], [0.12, 0.34], [-0.12, 0.34], [-0.09, 0.25]], 0.018);
    eggArm(pen, egg, 1, [0.42, -0.06]);
    pen.limb(brown, [[0.41, 0.04], [0.45, -0.28]], [0.018, 0.018]);
    pen.ball(brown, 0.46, -0.35, 0.055, 0.075);
  },
  (pen, egg) => { // Space traveller
    const { kitchen: { look, blue, red } } = egg;
    pen.line(look.ink, 0.024, [0.1, -0.5], [0.16, -0.72]);
    pen.ball(red, 0.16, -0.73, 0.035);
    drawShell(pen, look.pale, 0, () => {
      pen.flat(blue, -0.5, 0.2, 1, 0.07);
      pen.disc(red, -0.14, 0.17, 0.03);
    });
    pen.ball(lerpColor(look.ink, look.pale, 0.72), 0, -0.1, 0.31, 0.27);
    pen.clip((c) => c.ellipse(0, -0.1, 0.25, 0.21, 0, 0, TAU), () => {
      pen.disc(egg.shell, 0, 0.02, 0.27, 0.36);
      drawFace(pen, egg, 'open', -0.07, 0.95);
      pen.facet(withAlpha(look.pale, 0.5), [-0.2, -0.4], [-0.1, -0.4], [-0.24, 0.1], [-0.34, 0.1]);
    });
    pen.stroke(deep(look, blue, 0.4), 0.02, (c) => c.ellipse(0, -0.1, 0.25, 0.21, 0, 0, TAU));
  },
  (pen, egg) => { // Spikes, a pin and a wink
    const { kitchen: { green, look, gold } } = egg;
    for (let i = 0; i < 7; i++) {
      const a = -Math.PI / 2 + (i - 3) * 0.2;
      pen.poly(i % 2 ? green : light(look, green, 0.35), [polar(0.4, a - 0.12, 0, -0.02), polar(0.72 - Math.abs(i - 3) * 0.035, a, 0, -0.02), polar(0.4, a + 0.12, 0, -0.02)], 0.022);
    }
    drawShell(pen, egg.shell);
    drawFace(pen, egg, 'wink');
    pen.arc(gold, 0.016, -0.02, 0.09, 0.03, 0.2, 4);
    pen.limb(look.ink, [[-0.4, 0.22], [0, 0.28], [0.4, 0.22]], [0.04, 0.045, 0.04], 0);
    for (let i = 0; i < 6; i++) pen.disc(gold, -0.3 + i * 0.12, 0.25 + Math.sin((i / 5) * Math.PI) * 0.03, 0.016);
  },
  (pen, egg) => { // The king
    const { kitchen: { gold, red, look, plum } } = egg;
    drawShell(pen, egg.shell);
    drawFace(pen, egg, 'shut', 0.0);
    pen.poly(gold, [[-0.24, -0.32], [-0.29, -0.6], [-0.13, -0.47], [0, -0.68], [0.13, -0.47], [0.29, -0.6], [0.24, -0.32]]);
    for (const [x, y] of [[-0.29, -0.61], [0, -0.69], [0.29, -0.61]]) pen.ball(red, x, y, 0.03, undefined, 0, 0.016);
    for (const x of [-0.13, 0, 0.13]) pen.disc(x ? plum : red, x, -0.385, 0.026);
    pen.limb(look.pale, [[-0.41, 0.17], [0, 0.26], [0.41, 0.17]], [0.06, 0.07, 0.06]);
    for (let i = 0; i < 5; i++) pen.line(look.ink, 0.018, [-0.28 + i * 0.14, 0.2 + Math.sin((i / 4) * Math.PI) * 0.04], [-0.27 + i * 0.14, 0.23 + Math.sin((i / 4) * Math.PI) * 0.04]);
  },
  (pen, egg) => { // Fast asleep
    const { kitchen: { blue, look } } = egg;
    drawShell(pen, egg.shell, 5);
    drawFace(pen, egg, 'shut', 0.03);
    pen.form(blue, (c) => {
      c.moveTo(-0.31, -0.2);
      c.bezierCurveTo(-0.26, -0.6, 0.1, -0.8, 0.44, -0.44);
      c.quadraticCurveTo(0.26, -0.48, 0.31, -0.2);
      c.quadraticCurveTo(0, -0.32, -0.31, -0.2);
    });
    for (const [x, y] of [[-0.13, -0.36], [0.03, -0.5], [0.12, -0.35]]) pen.disc(look.pale, x, y, 0.028);
    pen.limb(look.pale, [[-0.32, -0.2], [0, -0.29], [0.32, -0.2]], [0.045, 0.05, 0.045]);
    pen.ball(look.pale, 0.45, -0.42, 0.06);
  },
  (pen, egg) => { // Knits a warmer
    const { kitchen: { look, plum, gold }, line } = egg;
    const grey = lerpColor(look.ink, look.pale, 0.84);
    pen.ball(grey, 0, -0.55, 0.12);
    drawShell(pen, egg.shell, 0, () => pen.form(grey, (c) => {
      c.moveTo(-0.5, -0.1);
      c.quadraticCurveTo(-0.18, -0.2, 0, -0.38);
      c.quadraticCurveTo(0.18, -0.2, 0.5, -0.1);
      c.lineTo(0.5, -0.6);
      c.lineTo(-0.5, -0.6);
      c.closePath();
    }));
    drawFace(pen, egg, 'smile', 0);
    for (const s of [-1, 1]) pen.arc(gold, 0.017, s * 0.115, 0, 0.065, 0, TAU);
    pen.line(gold, 0.015, [-0.05, 0], [0.05, 0]);
    for (const s of [-1, 1]) pen.line(line, 0.022, [s * -0.06, 0.27], [s * 0.24, 0.1]);
    pen.form(plum, (c) => c.roundRect(-0.14, 0.17, 0.28, 0.2, 0.02));
    for (const y of [0.21, 0.25]) pen.line(light(look, plum, 0.4), 0.014, [-0.11, y], [0.11, y]);
    for (const s of [-1, 1]) eggArm(pen, egg, s, [s * 0.2, 0.14], 0.12);
  },
  (pen, egg) => { // Saves the breakfast
    const { kitchen: { red, blue, gold, look } } = egg;
    pen.form(red, (c) => {
      c.moveTo(-0.26, 0.05);
      c.quadraticCurveTo(-0.6, 0.0, -0.62, 0.3);
      c.lineTo(0.4, 0.3);
      c.lineTo(0.26, 0.05);
      c.closePath();
    });
    drawShell(pen, egg.shell, 0, () => pen.form(blue, (c) => {
      c.moveTo(-0.5, -0.1);
      c.quadraticCurveTo(-0.1, -0.16, 0, -0.08);
      c.quadraticCurveTo(0.1, -0.16, 0.5, -0.1);
      c.lineTo(0.5, 0.09);
      c.quadraticCurveTo(0.12, 0.13, 0, 0.03);
      c.quadraticCurveTo(-0.12, 0.13, -0.5, 0.09);
      c.closePath();
    }, 0.018));
    for (const s of [-1, 1]) {
      pen.disc(egg.shell, s * 0.12, -0.01, 0.052, 0.042);
      pen.disc(egg.line, s * 0.12 + 0.01, -0.01, 0.022, 0.028);
    }
    pen.arc(egg.line, 0.022, 0.02, 0.1, 0.07, 0.4, 2.4);
    pen.poly(gold, [[0, 0.16], [0.09, 0.22], [0, 0.32], [-0.09, 0.22]], 0.018);
    eggArm(pen, egg, 1, [0.46, -0.3], 0.08);
    pen.ball(light(look, red, 0.2), 0.46, -0.32, 0.045);
  },
  (pen, egg) => { // Ready to dive into the boiling water
    const { kitchen: { blue, gold, look } } = egg;
    drawShell(pen, egg.shell);
    pen.stroke(egg.line, 0.045, (c) => {
      c.moveTo(0.05, 0.13);
      c.quadraticCurveTo(0.34, 0.18, 0.35, -0.1);
      c.lineTo(0.35, -0.52);
    });
    pen.stroke(gold, 0.024, (c) => {
      c.moveTo(0.05, 0.13);
      c.quadraticCurveTo(0.34, 0.18, 0.35, -0.1);
      c.lineTo(0.35, -0.52);
    });
    pen.line(egg.line, 0.05, [-0.33, -0.06], [0.33, -0.06]);
    pen.box(blue, -0.24, -0.15, 0.48, 0.2, 0.08);
    pen.box(light(look, blue, 0.65), -0.19, -0.11, 0.38, 0.12, 0.05, 0.012);
    for (const s of [-1, 1]) pen.disc(egg.line, s * 0.1, -0.05, 0.022, 0.028);
    pen.disc(egg.line, 0.03, 0.13, 0.034, 0.024);
  },
  (pen, egg) => { // Painted, and proud of it
    const { kitchen: { red, gold, blue, look } } = egg;
    drawShell(pen, light(look, blue, 0.45), 0, () => {
      for (const [y, h, tone] of [[-0.5, 0.17, red], [0.16, 0.2, gold]] as const) pen.flat(tone, -0.5, y, 1, h);
      const zig = (y: number, color: string) => pen.line(color, 0.034, ...Array.from({ length: 13 }, (_, i): Dot => [-0.42 + i * 0.07, y + (i % 2 ? 0.05 : 0)]));
      zig(-0.29, look.pale);
      zig(0.12, red);
      for (let i = 0; i < 6; i++) {
        pen.disc(look.pale, -0.3 + i * 0.12, -0.39, 0.024);
        pen.disc(blue, -0.3 + i * 0.12, 0.27, 0.026);
      }
    });
    drawFace(pen, { ...egg, line: look.ink, shell: light(look, blue, 0.45) }, 'proud', -0.08);
  },
  (pen, egg) => { // Music on both ears
    const { kitchen: { red, look, plum } } = egg;
    drawShell(pen, egg.shell, 7);
    drawFace(pen, egg, 'proud');
    pen.arc(look.ink, 0.07, 0, -0.06, 0.4, Math.PI * 1.06, Math.PI * 1.94);
    pen.arc(red, 0.04, 0, -0.06, 0.4, Math.PI * 1.06, Math.PI * 1.94);
    for (const s of [-1, 1]) pen.box(red, s * 0.38 - 0.06, -0.1, 0.12, 0.22, 0.05);
    note(pen, plum, 0.46, -0.32);
    note(pen, plum, -0.54, -0.26);
  },
  (pen, egg) => { // Is always cold
    const { kitchen: { green, gold } } = egg;
    drawShell(pen, egg.shell);
    drawFace(pen, egg, 'open', 0.0);
    pen.form(green, (c) => {
      c.moveTo(-0.31, -0.18);
      c.bezierCurveTo(-0.3, -0.64, 0.3, -0.64, 0.31, -0.18);
      c.quadraticCurveTo(0, -0.3, -0.31, -0.18);
    });
    for (const x of [-0.16, 0, 0.16]) pen.poly(gold, [[x, -0.34], [x + 0.05, -0.41], [x, -0.48], [x - 0.05, -0.41]], 0);
    pen.limb(gold, [[-0.32, -0.19], [0, -0.28], [0.32, -0.19]], [0.05, 0.055, 0.05]);
    pen.ball(gold, 0, -0.55, 0.075);
    pen.limb(green, [[-0.41, 0.17], [0, 0.25], [0.41, 0.17]], [0.06, 0.07, 0.06]);
    for (let i = 0; i < 6; i++) pen.line(gold, 0.03, [-0.3 + i * 0.12, 0.15 + Math.sin((i / 5) * Math.PI) * 0.06], [-0.3 + i * 0.12, 0.28 + Math.sin((i / 5) * Math.PI) * 0.05]);
  },
  (pen, egg) => { // Paints its neighbour
    const { kitchen: { plum, gold, red, brown, look } } = egg;
    drawShell(pen, egg.shell);
    drawFace(pen, { ...egg, gaze: 1 }, 'wink');
    pen.blob(plum, [[-0.33, -0.28], [-0.3, -0.48], [0, -0.58], [0.3, -0.5], [0.4, -0.34], [0.2, -0.3], [-0.1, -0.32]]);
    pen.line(plum, 0.035, [0, -0.56], [0.02, -0.64]);
    eggArm(pen, egg, 1, [0.44, -0.04]);
    pen.limb(brown, [[0.36, 0.06], [0.52, -0.14]], [0.015, 0.015], 0.02);
    pen.limb(red, [[0.53, -0.16], [0.57, -0.22]], [0.028, 0.01], 0.018);
    pen.blob(gold, [[-0.5, 0.06], [-0.3, 0.02], [-0.2, 0.14], [-0.3, 0.26], [-0.48, 0.24]]);
    for (const [x, y, k] of [[-0.42, 0.1, red], [-0.31, 0.1, look.pale], [-0.29, 0.18, plum]] as const) pen.disc(k, x, y, 0.028);
  },
  (pen, egg) => { // Looks for the hen
    const { kitchen: { brown, look, blue } } = egg;
    const cloth = light(look, brown, 0.35);
    drawShell(pen, egg.shell);
    drawFace(pen, egg, 'calm', 0.0);
    pen.form(cloth, (c) => {
      c.moveTo(-0.44, -0.2);
      c.quadraticCurveTo(-0.28, -0.26, -0.26, -0.36);
      c.quadraticCurveTo(-0.16, -0.62, 0.0, -0.6);
      c.quadraticCurveTo(0.16, -0.62, 0.26, -0.36);
      c.quadraticCurveTo(0.28, -0.26, 0.44, -0.2);
      c.quadraticCurveTo(0, -0.32, -0.44, -0.2);
    });
    for (const x of [-0.12, 0.06]) pen.line(brown, 0.02, [x, -0.54], [x - 0.03, -0.3]);
    pen.line(brown, 0.02, [-0.2, -0.43], [0.21, -0.43]);
    eggArm(pen, egg, 1, [0.36, 0.13], 0.2);
    pen.line(brown, 0.05, [0.35, 0.16], [0.25, 0.08]);
    pen.ball(light(look, blue, 0.6), 0.14, 0.0, 0.125, undefined, 0, 0.034);
    pen.disc(egg.line, 0.14, 0.0, 0.044, 0.056);
  },
  (pen, egg) => { // Three hairs, combed with care
    const { kitchen: { red, look } } = egg;
    drawShell(pen, egg.shell, 4);
    for (const k of [0, 1, 2]) pen.curve(look.ink, 0.017, [[-0.3 + k * 0.02, -0.22 - k * 0.05], [-0.12, -0.48 - k * 0.025], [0.14, -0.46 - k * 0.02], [0.27, -0.27 - k * 0.035]]);
    drawFace(pen, egg, 'smile');
    for (const s of [-1, 1]) pen.blob(red, [[0, 0.23], [s * 0.08, 0.17], [s * 0.15, 0.17], [s * 0.15, 0.31], [s * 0.08, 0.3]], 0.018);
    pen.ball(red, 0, 0.235, 0.032, undefined, 0, 0.016);
  },
  (pen, egg) => { // Two yolks, two opinions
    drawShell(pen, egg.shell, 6);
    drawFace(pen, { ...egg, gaze: -1 }, 'smile', -0.18, 0.66);
    drawFace(pen, { ...egg, gaze: 1 }, 'worry', 0.12, 0.74);
    pen.curve(deep(pen.look, egg.shell, 0.4), 0.014, [[-0.36, -0.04], [-0.1, 0.0], [0.1, -0.06], [0.36, -0.01]]);
  },
  (pen, egg) => { // Magic: a rabbit in the hat
    const { kitchen: { look, red, pink } } = egg;
    for (const s of [-1, 1]) {
      pen.limb(look.pale, [[s * 0.06, -0.66], [s * 0.1, -0.86]], [0.045, 0.035]);
      pen.line(pink, 0.022, [s * 0.065, -0.7], [s * 0.095, -0.83]);
    }
    pen.ball(look.pale, 0, -0.64, 0.11, 0.09);
    for (const s of [-1, 1]) pen.disc(look.ink, s * 0.04, -0.65, 0.014);
    pen.disc(pink, 0, -0.62, 0.014);
    drawShell(pen, egg.shell);
    drawFace(pen, egg, 'wink', 0.02);
    pen.box(look.ink, -0.19, -0.6, 0.38, 0.3, [0.01, 0.01, 0, 0]);
    pen.box(look.ink, -0.33, -0.34, 0.66, 0.06, 0.03);
    pen.flat(red, -0.18, -0.41, 0.36, 0.06);
    pen.line(look.ink, 0.04, [0.4, 0.1], [0.56, -0.22]);
    pen.line(look.pale, 0.034, [0.54, -0.18], [0.56, -0.22]);
    eggArm(pen, egg, 1, [0.43, 0.04]);
  },
  (pen, egg) => { // Sings at the top of its voice
    const { kitchen: { plum, look, red } } = egg;
    drawShell(pen, egg.shell);
    for (const s of [-1, 1]) {
      pen.arc(egg.line, 0.022, s * 0.12, -0.06, 0.04, Math.PI + 0.15, -0.15);
      pen.disc(lerpColor(egg.shell, egg.kitchen.pink, 0.55), s * 0.21, 0.02, 0.045, 0.03);
    }
    pen.form(deep(look, red, 0.6), (c) => c.ellipse(0, 0.09, 0.075, 0.095, 0, 0, TAU), 0.014);
    pen.disc(red, 0, 0.14, 0.045, 0.03);
    pen.blob(plum, [[-0.24, -0.42], [-0.12, -0.6], [0.12, -0.6], [0.26, -0.42], [0, -0.46]]);
    pen.ball(plum, 0, -0.6, 0.075);
    note(pen, look.ink, 0.44, -0.24);
    note(pen, look.ink, 0.54, -0.42);
  },
];

/** They stand side by side. `k` is the place in the group. */
const COUPLE: readonly Character[] = [
  (pen, egg) => {
    const { kitchen: { look, red } } = egg;
    pen.at(0.05, 0, 1, (p) => {
      drawShell(p, egg.shell);
      drawFace(p, { ...egg, gaze: 1 }, 'shut');
      p.form(look.ink, (c) => {
        c.moveTo(-0.3, -0.22);
        c.bezierCurveTo(-0.3, -0.6, 0.24, -0.66, 0.31, -0.24);
        c.quadraticCurveTo(0.1, -0.38, -0.08, -0.34);
        c.quadraticCurveTo(-0.2, -0.32, -0.3, -0.22);
      }, 0.02);
      for (const s of [-1, 1]) p.poly(look.ink, [[0, 0.22], [s * 0.13, 0.16], [s * 0.13, 0.29]], 0.02);
    }, 0.12);
    heart(pen, red, 0.4, -0.56, 0.075);
    heart(pen, red, 0.52, -0.72, 0.05);
  },
  (pen, egg) => pen.at(-0.05, 0, 1, (p) => {
    const { kitchen: { look, pink, red } } = egg;
    p.form(withAlpha(look.pale, 0.9), (c) => {
      c.moveTo(-0.24, -0.38);
      c.bezierCurveTo(-0.1, -0.68, 0.36, -0.62, 0.44, -0.1);
      c.quadraticCurveTo(0.46, 0.16, 0.52, 0.32);
      c.lineTo(0.2, 0.32);
      c.closePath();
    }, 0.02, deep(look, look.pale, 0.4));
    drawShell(p, egg.shell);
    drawFace(p, { ...egg, gaze: -1 }, 'shut');
    for (let i = 0; i < 6; i++) {
      const [x, y] = polar(0.3, -Math.PI / 2 + (i - 2.5) * 0.4, 0, -0.12);
      for (let k = 0; k < 5; k++) p.disc(i % 2 ? pink : look.pale, ...polar(0.03, (k / 5) * TAU, x, y), 0.024);
      p.disc(red, x, y, 0.018);
    }
  }, -0.12),
];

const DANCER = (k: number): Character => (pen, egg) => {
  const { kitchen: { pink, look, brown } } = egg;
  const tilt = [-0.13, 0, 0.12, -0.1][k % 4];
  pen.at(0, 0, 1, (p) => {
    p.ball(brown, 0, -0.55, 0.085);
    p.arc(pink, 0.03, 0, -0.49, 0.07, 0.3, Math.PI - 0.3);
    drawShell(p, egg.shell, 0, () => p.form(brown, (c) => {
      c.moveTo(-0.5, -0.12);
      c.quadraticCurveTo(-0.16, -0.3, 0, -0.34);
      c.quadraticCurveTo(0.16, -0.3, 0.5, -0.12);
      c.lineTo(0.5, -0.6);
      c.lineTo(-0.5, -0.6);
      c.closePath();
    }));
    drawFace(p, egg, k % 3 === 2 ? 'worry' : 'proud');
    const tulle = light(look, pink, 0.35);
    for (const [y, w, tone] of [[0.27, 0.56, tulle], [0.22, 0.5, pink]] as const) p.form(tone, (c) => {
      c.moveTo(-0.33, y - 0.07);
      for (let i = 0; i <= 8; i++) c.lineTo(-w + (i / 8) * w * 2, y + Math.sin((i / 8) * Math.PI) * 0.07 + (i % 2 ? 0.035 : 0));
      c.lineTo(0.33, y - 0.07);
      c.quadraticCurveTo(0, y, -0.33, y - 0.07);
    }, 0.018);
    for (const s of [-1, 1]) p.limb(egg.shell, [[s * 0.35, 0.02], [s * 0.45, -0.26], [s * 0.09, -0.72 + (k % 2) * 0.04]], [0.028, 0.026, 0.024], 0.022);
  }, tilt);
};

const chick = (pen: Pen, { gold, red, look }: Kitchen, x: number, y: number, r: number, doze = false) => pen.at(x, y, r, (p) => {
  for (const s of [-1, 1]) p.blob(gold, [[s * 0.8, -0.1], [s * 1.36, 0.1], [s * 1.24, 0.5], [s * 0.84, 0.5]], 0.06);
  p.ball(gold, 0, 0, 1, 0.98, 0, 0.07);
  for (const k of [-0.2, 0, 0.2]) p.line(gold, 0.11, [k * 0.6, -0.9], [k * 1.6, -1.24]);
  for (const s of [-1, 1]) {
    if (doze) p.arc(look.ink, 0.08, s * 0.36, -0.2, 0.13, 0.2, Math.PI - 0.2);
    else {
      p.disc(look.pale, s * 0.36, -0.18, 0.2);
      p.disc(look.ink, s * 0.36, -0.2, 0.12, 0.14);
    }
  }
  p.poly(red, [[-0.18, 0.02], [0.18, 0.02], [0, 0.26]], 0.05);
});

const jagged = (y: number, w: number): Dot[] => Array.from({ length: 9 }, (_, i) => [-w + (i / 8) * w * 2, y + (i % 2 ? -0.07 : 0.03)]);

const SURPRISES: readonly Character[] = [
  (pen, egg) => { // A potato. It hopes that nobody notices.
    const { kitchen: { brown, look, gold } } = egg;
    const skin = light(look, brown, 0.24);
    const lump: Dot[] = [[-0.1, -0.44], [0.16, -0.48], [0.33, -0.28], [0.35, 0.04], [0.42, 0.24], [0.2, 0.46], [-0.2, 0.46], [-0.42, 0.2], [-0.33, -0.08], [-0.33, -0.3]];
    pen.blob(skin, lump);
    pen.clip((c) => traceSmooth(c, lump), () => {
      pen.disc(withAlpha(look.ink, 0.13), 0.42, 0.1, 0.24, 0.6, 0.3);
      for (const [x, y] of [[-0.22, -0.28], [0.18, -0.36], [0.3, -0.1], [-0.28, 0.12], [0.12, 0.2]]) pen.arc(deep(look, skin, 0.5), 0.018, x, y, 0.035, 0.2, Math.PI - 0.2);
    });
    drawFace(pen, { ...egg, shell: skin, line: look.ink, gaze: 1 }, 'worry', -0.02);
    pen.curve(egg.kitchen.green, 0.024, [[-0.1, -0.44], [-0.14, -0.53], [-0.08, -0.58]]);
    // Its disguise: a paper egg on a string
    pen.line(look.ink, 0.012, [-0.33, 0.14], [0, 0.22], [0.36, 0.14]);
    pen.ball(look.pale, 0, 0.24, 0.07, 0.09, 0, 0.018);
    pen.disc(gold, 0, 0.25, 0.028);
  },
  (pen, egg) => { // Just hatched. And now?
    const { kitchen } = egg;
    chick(pen, kitchen, 0, -0.08, 0.27);
    pen.form(egg.shell, (c) => {
      for (const [x, y] of jagged(0.12, 0.38)) c.lineTo(x, y);
      c.bezierCurveTo(0.38, 0.4, 0.2, 0.5, 0, 0.5);
      c.bezierCurveTo(-0.2, 0.5, -0.38, 0.4, -0.38, 0.12);
      c.closePath();
    });
    pen.at(0.03, -0.31, 1, (p) => p.form(egg.shell, (c) => {
      for (const [x, y] of jagged(0.02, 0.22)) c.lineTo(x, y);
      c.quadraticCurveTo(0.18, -0.22, 0, -0.24);
      c.quadraticCurveTo(-0.18, -0.22, -0.22, 0.02);
      c.closePath();
    }), 0.2);
    for (const s of [-1, 1]) pen.curve(kitchen.blue, 0.018, [[s * 0.36, -0.36], [s * 0.42, -0.4], [s * 0.44, -0.32]]);
  },
  (pen, { kitchen }) => { // Pure gold
    const { gold, look } = kitchen;
    drawShell(pen, gold, 0, () => pen.form(light(look, gold, 0.55), (c) => {
      c.moveTo(-0.4, -0.1);
      c.quadraticCurveTo(0, 0.02, 0.4, -0.24);
      c.lineTo(0.4, -0.34);
      c.quadraticCurveTo(0, -0.1, -0.4, -0.22);
      c.closePath();
    }, 0));
    for (const [x, y, r] of [[-0.42, -0.4, 0.09], [0.42, -0.2, 0.07], [0.3, -0.52, 0.06]]) pen.poly(look.pale, Array.from({ length: 8 }, (_, i) => polar(i % 2 ? r * 0.3 : r, (i / 8) * TAU, x, y)), 0.014);
  },
  (pen, { kitchen }) => { // Fried before its time
    const { gold, look } = kitchen;
    pen.blob(look.pale, [[-0.42, 0.06], [-0.2, -0.14], [0.06, -0.08], [0.34, -0.16], [0.46, 0.08], [0.34, 0.3], [0.2, 0.44], [-0.1, 0.32], [-0.36, 0.36]]);
    pen.ball(gold, 0.02, 0.05, 0.15, 0.13);
    pen.disc(look.pale, -0.04, 0.0, 0.03, 0.022);
  },
  (pen, { kitchen }) => { // Somebody small has moved in
    const { look, pink, blue } = kitchen;
    const fur = lerpColor(look.ink, look.pale, 0.62);
    for (const s of [-1, 1]) {
      pen.ball(fur, s * 0.2, -0.02, 0.13);
      pen.disc(pink, s * 0.2, -0.02, 0.08);
    }
    pen.ball(fur, 0, 0.12, 0.23, 0.2);
    for (const s of [-1, 1]) pen.arc(look.ink, 0.02, s * 0.09, 0.09, 0.034, 0.2, Math.PI - 0.2);
    pen.ball(pink, 0, 0.16, 0.026, undefined, 0, 0.01);
    pen.form(blue, (c) => {
      c.moveTo(-0.4, 0.24);
      c.quadraticCurveTo(-0.2, 0.17, 0, 0.23);
      c.quadraticCurveTo(0.2, 0.17, 0.4, 0.24);
      c.lineTo(0.3, 0.5);
      c.lineTo(-0.3, 0.5);
      c.closePath();
    });
    pen.curve(fur, 0.035, [[0.3, 0.3], [0.46, 0.2], [0.42, 0.04], [0.54, -0.04]]);
  },
  (pen, egg) => { // Not from a hen
    const { kitchen: { green, look, plum } } = egg;
    pen.limb(green, [[-0.3, 0.1], [-0.48, -0.04], [-0.44, -0.26], [-0.6, -0.36]], [0.09, 0.07, 0.045, 0.012]);
    pen.at(0, -0.08, 1.16, (p) => {
      drawShell(p, light(look, green, 0.5), 0, () => {
        for (const [x, y, r] of [[-0.2, -0.24, 0.08], [0.14, -0.36, 0.06], [0.26, -0.04, 0.09], [-0.28, 0.12, 0.07], [0.02, 0.24, 0.08]]) p.disc(plum, x, y, r);
      });
      p.form(look.ink, (c) => {
        for (let i = 0; i < 14; i++) c.lineTo(...polar(i % 2 ? 0.14 : [0.2, 0.18, 0.23][i % 3], (i / 14) * TAU + 0.2, 0, -0.08));
        c.closePath();
      }, 0.02);
      for (const s of [-1, 1]) {
        p.disc(near(look, 60, 0.8), s * 0.08, -0.09, 0.034, 0.03);
        p.disc(look.ink, s * 0.08, -0.09, 0.01, 0.026);
      }
    });
  },
  (pen, egg) => { // A baby in a big cup
    pen.at(0, 0.1, 0.62, (p) => {
      drawShell(p, egg.shell, 12);
      drawFace(p, egg, 'open', 0, 1.2);
      p.ball(egg.kitchen.blue, 0.02, 0.12, 0.1, 0.07);
      p.arc(egg.kitchen.gold, 0.035, 0.02, 0.15, 0.06, 0.1, Math.PI - 0.1);
      p.curve(pen.look.ink, 0.035, [[0, -0.48], [0.05, -0.62], [0.14, -0.6]]);
    }, 0.1);
  },
];

// ── Cartons ─────────

const STEP = 0.62;
const TALL = 0.8;
const COLS = 5;
const PITCH = 0.7;

interface Pulp {
  face: string;
  dark: string;
  hollow: string;
  pale: string;
}

/** Behind the eggs: the hollow and the peaks of the row */
function cupsBehind(pen: Pen, { face, dark, hollow }: Pulp, y: number) {
  const w = (COLS * STEP) / 2;
  pen.box(dark, -w - 0.08, y - 0.2, w * 2 + 0.16, 0.4, 0.06);
  for (let i = 0; i <= COLS; i++) {
    const x = -w + i * STEP;
    pen.form(face, (c) => {
      c.moveTo(x - 0.17, y + 0.06);
      c.quadraticCurveTo(x - 0.07, y - 0.1, x - 0.055, y - 0.24);
      c.quadraticCurveTo(x, y - 0.31, x + 0.055, y - 0.24);
      c.quadraticCurveTo(x + 0.07, y - 0.1, x + 0.17, y + 0.06);
      c.closePath();
    });
  }
  for (let i = 0; i < COLS; i++) pen.ball(hollow, -w + (i + 0.5) * STEP, y, STEP * 0.47, 0.15);
}

/** In front of the eggs: walls with a round bottom, and the nearer peaks */
function cupsBefore(pen: Pen, { face, dark, pale }: Pulp, y: number, last: boolean) {
  const w = (COLS * STEP) / 2;
  const low = last ? 0.36 : 0.3;
  const wall = (c: Ctx) => {
    c.moveTo(-w - 0.08, y - 0.02);
    for (let i = 0; i < COLS; i++) {
      const x = -w + i * STEP;
      c.quadraticCurveTo(x + 0.05, y, x + 0.07, y + 0.02);
      c.quadraticCurveTo(x + STEP / 2, y + 0.27, x + STEP - 0.07, y + 0.02);
    }
    c.quadraticCurveTo(w - 0.02, y, w + 0.08, y - 0.02);
    c.lineTo(w + 0.05, y + low - 0.08);
    for (let i = COLS - 1; i >= 0; i--) {
      const x = -w + i * STEP;
      c.quadraticCurveTo(x + STEP - 0.03, y + low, x + STEP * 0.72, y + low);
      c.lineTo(x + STEP * 0.28, y + low);
      c.quadraticCurveTo(x + 0.03, y + low, x, y + low - 0.1);
    }
    c.lineTo(-w - 0.05, y + low - 0.08);
    c.closePath();
  };
  pen.form(face, wall);
  pen.clip(wall, () => {
    for (let i = 0; i < COLS; i++) {
      const x = -w + (i + 0.5) * STEP;
      pen.disc(dark, x + STEP * 0.4, y + low * 0.7, 0.09, low * 0.62, 0.1);
      pen.disc(pale, x - 0.16, y + low * 0.72, 0.035, 0.07, 0.3);
      for (const [dx, dy] of [[-0.06, 0.26], [0.08, 0.24], [0.01, 0.31], [0.15, 0.29]]) pen.disc(dark, x + dx, y + dy, 0.009);
    }
  });
}

/** Lid from inside, with a hollow for every egg */
function openLid(pen: Pen, pulp: Pulp, y: number) {
  const w = (COLS * STEP) / 2;
  pen.form(pulp.face, (c) => {
    c.moveTo(-w - 0.1, y);
    c.lineTo(-w - 0.02, y - 0.52);
    c.quadraticCurveTo(-w + 0.02, y - 0.6, -w + 0.1, y - 0.6);
    c.lineTo(w - 0.1, y - 0.6);
    c.quadraticCurveTo(w - 0.02, y - 0.6, w + 0.02, y - 0.52);
    c.lineTo(w + 0.1, y);
    c.closePath();
  });
  pen.box(pulp.dark, -w + 0.04, y - 0.52, w * 2 - 0.08, 0.46, 0.06, 0.014);
  for (let i = 0; i < COLS; i++) pen.box(pulp.hollow, -w + (i + 0.5) * STEP - 0.24, y - 0.47, 0.48, 0.34, 0.14, 0.012);
}

function closedLid(pen: Pen, pulp: Pulp, y: number, { look, red, gold, cream, blue }: Kitchen) {
  const w = (COLS * STEP) / 2;
  const top = y - 0.72;
  const lid = (c: Ctx) => {
    c.moveTo(-w + 0.06, top);
    c.lineTo(w - 0.06, top);
    c.quadraticCurveTo(w + 0.02, top, w + 0.04, top + 0.08);
    c.lineTo(w + 0.14, y + 0.56);
    c.quadraticCurveTo(w + 0.14, y + 0.64, w + 0.06, y + 0.64);
    c.lineTo(-w - 0.06, y + 0.64);
    c.quadraticCurveTo(-w - 0.14, y + 0.64, -w - 0.14, y + 0.56);
    c.lineTo(-w - 0.04, top + 0.08);
    c.quadraticCurveTo(-w - 0.02, top, -w + 0.06, top);
  };
  pen.form(pulp.face, lid);
  pen.clip(lid, () => {
    pen.flat(pulp.dark, -w - 0.2, y + 0.3, w * 2 + 0.4, 0.4);
    for (let i = 0; i < COLS; i++) for (const j of [0, 1]) {
      const x = (-w + (i + 0.5) * STEP) * (1 + j * 0.03);
      pen.box(pulp.pale, x - 0.24, top + 0.08 + j * 0.44, 0.48, 0.37, 0.13, 0.014);
    }
    // Two of them look out
    for (const i of [1, 3]) {
      const x = -w + (i + 0.5) * STEP;
      pen.box(look.ink, x - 0.13, y + 0.41, 0.26, 0.11, 0.05, 0.014);
      for (const s of [-1, 1]) pen.disc(gold, x + s * 0.05 + 0.01, y + 0.465, 0.022, 0.028);
    }
  });
  // A label with a hen
  pen.at(0, y - 0.28, 1, (p) => {
    p.box(cream, -0.62, -0.3, 1.24, 0.6, 0.06);
    p.stroke(red, 0.03, (c) => c.roundRect(-0.56, -0.24, 1.12, 0.48, 0.04));
    p.blob(look.pale, [[-0.3, -0.12], [-0.12, 0.0], [0.08, -0.02], [0.14, -0.18], [0.27, -0.16], [0.27, 0.06], [0.12, 0.17], [-0.14, 0.17], [-0.28, 0.05]]);
    p.blob(red, [[0.13, -0.17], [0.13, -0.24], [0.18, -0.21], [0.22, -0.26], [0.25, -0.2], [0.3, -0.21], [0.27, -0.14]], 0.016);
    p.poly(gold, [[0.27, -0.12], [0.35, -0.08], [0.27, -0.05]], 0.014);
    p.disc(look.ink, 0.21, -0.11, 0.015);
    p.curve(look.ink, 0.014, [[-0.12, 0.05], [-0.02, 0.11], [0.08, 0.04]]);
    for (const x of [-0.42, 0.44]) p.at(x, 0.02, 0.24, (e) => e.form(x < 0 ? gold : blue, shellPath, 0.07));
  });
}

const ACROSS = COLS * STEP + 0.42;
const DOWN = 2.1;

// scheme-mode: semantic
export const eggCartonCharacters: PatternGenerator = {
  name: 'egg-carton-characters',
  displayName: 'Egg Carton Characters',
  description:
    'Cartons where every egg is somebody: one with a moustache, a couple, a ballet class, one with a plaster, one that reads, a pirate, a king. One is a potato, and one has just hatched and does not know what to do.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cartonSize = getParam(options, paramDefs, 'cartonSize');
    const characters = getParam(options, paramDefs, 'characters');
    const surprises = getParam(options, paramDefs, 'surprises');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33 * cartonSize, 58);
    const scene = rolls(forkRand(rand), 8);
    const deck = forkRand(rand);
    const cartonAt = forkPlaces(rand);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.024);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const at = (hue: number, level: number) => near(look, hue, level);
    const kitchen: Kitchen = {
      look,
      red: at(4, 0.5),
      blue: at(212, 0.48),
      gold: at(46, 0.74),
      green: at(140, 0.46),
      pink: at(350, 0.7),
      plum: at(285, 0.44),
      brown: at(24, 0.38),
      cream: lerpColor(pale, at(46, 0.8), 0.16),
    };
    // From white to dark brown, as hens make them, and one that is a little blue
    const egg = (level: number) => (single ? lerpColor(ink, pale, level) : light(look, lerpColor(at(44, level), at(8, level), 0.4), 0.12));
    const shells = [lerpColor(pale, egg(0.8), 0.08), egg(0.78), egg(0.56), lerpColor(pale, egg(0.8), 0.3), egg(0.45), light(look, at(200, 0.75), 0.5), egg(0.68), lerpColor(pale, egg(0.8), 0.14)];

    // Cloth on the table
    const cloth = night ? toned(look, lerpColor(bg, kitchen.blue, 0.5), 0.15) : lerpColor(lerpColor(bg, pale, 0.3), kitchen.blue, single ? 0.3 : 0.42);
    const weave = night ? lerpColor(cloth, pale, 0.14) : lerpColor(cloth, pale, 0.45);
    pen.flat(cloth, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const [slideX, slideY] = [(scene[0] - 0.5) * ACROSS, (scene[1] - 0.5) * DOWN];
    const spot = 0.26;
    ctx.fillStyle = weave;
    ctx.beginPath();
    for (let j = Math.floor(-halfY / spot) - 1; j * spot < halfY + spot; j++) for (let i = Math.floor(-halfX / spot) - 1; i * spot < halfX + spot; i++) {
      const [x, y] = [(i + wrapIndex(j, 2) * 0.5) * spot, j * spot];
      ctx.moveTo(x + 0.035, y);
      ctx.arc(x, y, 0.035, 0, TAU);
    }
    ctx.fill();

    const pulps = [lerpColor(ink, pale, 0.68), toned(look, at(4, 0.6), 0.68), toned(look, at(205, 0.6), 0.6), toned(look, at(46, 0.7), 0.74), toned(look, at(150, 0.6), 0.58), toned(look, at(285, 0.6), 0.55)].map((color): Pulp => {
      const face = lerpColor(color, lerpColor(ink, pale, night ? 0.5 : 0.7), 0.35);
      return { face, dark: deep(look, face, 0.2), hollow: deep(look, face, 0.52), pale: light(look, face, 0.3) };
    });
    const shuffle = <T,>(list: readonly T[]) => list.map((item) => ({ item, order: deck() })).sort((a, b) => a.order - b.order).map(({ item }) => item);
    const cast = shuffle(CHARACTERS);
    const wonders = shuffle(SURPRISES);
    const moods: readonly EggMood[] = ['calm', 'smile', 'shut', 'proud', 'worry', 'open', 'wink'];

    for (let row = Math.floor((-halfY - slideY) / DOWN) - 1; row * DOWN + slideY < halfY + 1.6; row++) {
      const shift = slideX + ((row * 0.41 + 5) % 1) * ACROSS;
      for (let col = Math.floor((-halfX - shift) / ACROSS) - 1; (col - 0.6) * ACROSS + shift < halfX; col++) {
        const [x, y] = [shift + col * ACROSS, row * DOWN + slideY];
        if (Math.abs(x) > halfX + ACROSS * 0.6 || y > halfY + 1.6 || y < -halfY - 1.6) continue;
        const random = cartonAt(row, col);
        const own = rolls(random, 12);
        const serial = col + row * 3;
        const pulp = nth(pulps, serial + scene[2] * 6);
        const closed = wrapIndex(serial * 3 + Math.floor(scene[3] * 7), 7) === 0;
        const half = wrapIndex(serial * 3 + Math.floor(scene[3] * 7), 7) === 4;
        const seats = Array.from({ length: COLS * 2 }, () => rolls(random, 7));
        pen.at(x, y, 1, (box) => {
          const w = (COLS * STEP) / 2;
          box.flat(withAlpha(ink, night ? 0.5 : 0.24), -w - 0.06, -0.6, w * 2 + 0.26, 1.72, 0.12);
          if (closed) {
            cupsBefore(box, pulp, 0.5, true);
            closedLid(box, pulp, 0, kitchen);
            return;
          }
    openLid(box, pulp, -0.36);
          // Groups take neighbouring cups
          const kind = own[0] < 0.36 ? 'dance' : own[0] < 0.7 ? 'pair' : 'none';
          const groupRow = own[1] < 0.5 ? 0 : 1;
          const many = kind === 'dance' ? 4 : 2;
          const first = Math.floor(own[2] * (COLS - many + 1));
          for (const line of [0, 1]) {
            const cy = -0.1 + line * PITCH;
            cupsBehind(box, pulp, cy);
            const order = [0, 4, 1, 3, 2];
            for (const i of order) {
              const seat = seats[line * COLS + i];
              const k = i - first;
              const grouped = kind !== 'none' && line === groupRow && k >= 0 && k < many && !(half && line === 1);
              if (half && seat[0] < 0.62 && !grouped) continue;
              const n = serial * 10 + line * COLS + i + Math.floor(scene[4] * 40);
              const shell = grouped && kind === 'dance' ? shells[wrapIndex(serial, 2) ? 0 : 1] : nth(shells, n * 3 + (seat[1] < 0.3 ? 1 : 0));
              const guest: Egg = { shell, line: distinct(shell, [ink, pale], 90), gaze: seat[2] < 0.35 ? -1 : seat[2] < 0.7 ? 1 : 0, own: seat[3], kitchen };
              const odd = wrapIndex(n, 6) === 2;
              const person: Character = grouped
                ? kind === 'dance' ? DANCER(k) : COUPLE[k]
                : odd && seat[4] < surprises * 1.1 ? nth(wonders, Math.floor(n / 6))
                  : !odd && seat[5] < characters ? nth(cast, n - Math.floor((n - 2) / 6))
                    : (p, e) => {
                      drawShell(p, e.shell, Math.floor(e.own * 16));
                      drawFace(p, e, nth(moods, n * 3), 0);
                    };
              const size = TALL * (0.95 + seat[6] * 0.09);
              box.at(-w + (i + 0.5) * STEP, cy - 0.17, size, (p) => person(p, guest), grouped ? 0 : (seat[6] - 0.5) * 0.16, false, 0.03);
            }
            cupsBefore(box, pulp, cy, line === 1);
          }
        }, (own[3] - 0.5) * 0.05);
      }
    }
    ctx.restore();
  },
};
