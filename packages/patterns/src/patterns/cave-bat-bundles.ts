import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'batSize', label: 'Bat Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'patterns', label: 'Patterns', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'cave', label: 'Cave', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.75 }),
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
  let [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  // Pastels and dark mixtures get a stronger end for outlines and faces
  if (contrastRatio(pale, ink) < 4.5) {
    if (lightness(bg) < contrastRatio(bg, '#ffffff')) pale = lerpColor(pale, '#ffffff', 0.55);
    else ink = lerpColor(ink, '#000000', 0.62);
  }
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

/** The palette's colour closest to a hue, at a lightness from 0 to 100. It stays strong, where a mix with cream or black gets dull. */
function vivid(look: Look, hue: number, lightness: number, most = 55): string {
  if (look.single) return lerpColor(look.ink, look.pale, lightness / 100);
  const { h, s } = rgbToHsl(...hexToRgb(nearestHue(look.brights, hue)));
  return rgbToHex(...hslToRgb(h, Math.min(s, most), lightness));
}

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


// ── The colours of the scene ─────────

interface Kit {
  look: Look;
  /** Strong colours for cloth and paint */
  colors: readonly string[];
  /** The palette's colour closest to a hue, from dark (0) to light (100) */
  tint: (hue: number, lightness: number, most?: number) => string;
  /** Outlines, eyes */
  line: string;
  red: string;
  gold: string;
  green: string;
  brown: string;
  blue: string;
  coal: string;
}

function kitOf(look: Look): Kit {
  const tint = (hue: number, lightness: number, most?: number) => vivid(look, hue, lightness, most);
  return {
    look,
    colors: look.brights,
    tint,
    line: deep(look, look.ink, 0),
    red: tint(6, 48, 62),
    gold: tint(44, 62, 68),
    green: tint(135, 36, 42),
    brown: tint(26, 36, 40),
    blue: tint(212, 42, 48),
    coal: lerpColor(look.ink, look.pale, 0.14),
  };
}

/** A pen at the middle of the picture, and half of the picture's size in its units. The caller restores the context. */
function stageOf(ctx: Ctx, { width, height }: PatternOptions, look: Look, unit: number, rim = 0.026) {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

interface Cave extends Kit {
  at: (i: number) => string;
  furs: readonly string[];
  rose: string;
  glow: string;
}

/** Ornaments on a wing: x from -0.36 to 0.36, y from 0 to 0.95. `a` stands out, `b` is softer. */
type Print = (pen: Pen, a: string, b: string) => void;
const grid = (dx: number, dy: number, draw: (x: number, y: number, n: number) => void) => {
  for (let j = 0; j * dy < 1.05; j++) for (let i = -Math.ceil(0.4 / dx); i * dx < 0.42; i++) draw((i + (j % 2) * 0.5) * dx, j * dy, i + j);
};
const PRINTS: readonly Print[] = [
  (pen, a, b) => [0.12, 0.3, 0.48, 0.66, 0.84].forEach((y, i) => pen.curve(i % 2 ? b : a, 0.07, [[-0.4, y - 0.05], [0, y + 0.05], [0.4, y - 0.05]])),
  (pen, a, b) => [0.1, 0.28, 0.46, 0.64, 0.82].forEach((y, i) => pen.line(i % 2 ? b : a, 0.055, [-0.36, y], [-0.18, y + 0.13], [0, y], [0.18, y + 0.13], [0.36, y])),
  (pen, a) => grid(0.2, 0.15, (x, y) => pen.disc(a, x, y, 0.045)),
  (pen, a, b) => {
    for (let j = 7; j >= 0; j--) for (let i = -3; i < 4; i++) {
      const [x, y] = [(i + (j % 2) * 0.5) * 0.18, j * 0.135];
      pen.disc(a, x, y, 0.095);
      pen.disc(b, x, y - 0.02, 0.062);
    }
  },
  (pen, a) => grid(0.26, 0.13, (x, y) => pen.flat(a, x - 0.065, y, 0.13, 0.13)),
  (pen, a) => grid(0.28, 0.21, (x, y) => pen.facet(a, ...Array.from({ length: 10 }, (_, i): Dot => polar(i % 2 ? 0.04 : 0.095, i * 0.6283 - 1.57, x, y)))),
  (pen, a, b) => grid(0.25, 0.2, (x, y, n) => {
    pen.disc(n % 2 ? a : b, x - 0.035, y, 0.036, 0.085, 0.5);
    pen.disc(n % 2 ? a : b, x + 0.035, y, 0.036, 0.085, -0.5);
  }),
  (pen, a, b) => grid(0.26, 0.2, (x, y) => {
    pen.facet(a, [x - 0.12, y], [x, y - 0.095], [x + 0.12, y], [x, y + 0.095]);
    pen.disc(b, x, y, 0.034);
  }),
  (pen, a, b) => [-0.3, -0.15, 0, 0.15, 0.3].forEach((x, i) => pen.curve(i % 2 ? b : a, 0.06, [[x * 0.5, 0], [x * 1.25, 0.45], [x * 0.7, 0.95]])),
  (pen, a, b) => grid(0.24, 0.19, (x, y) => {
    pen.disc(a, x, y, 0.08);
    pen.disc(b, x, y, 0.05);
    pen.disc(a, x, y, 0.022);
  }),
  (pen, a) => grid(0.22, 0.17, (x, y) => {
    for (let i = 0; i < 3; i++) pen.line(a, 0.022, polar(0.07, i * 1.047, x, y), polar(-0.07, i * 1.047, x, y));
  }),
  (pen, a, b) => {
    pen.flat(a, -0.4, 0.2, 0.8, 0.14);
    pen.flat(b, -0.4, 0.4, 0.8, 0.05);
    pen.flat(a, -0.4, 0.62, 0.8, 0.2);
  },
];

type Face = 'sleep' | 'awake' | 'snore' | 'smile' | 'cross';

/** Head of a bat, upright, about 0.4 wide. The pen stands in its middle. */
function batHead(pen: Pen, { look, line, rose }: Cave, fur: string, inner: string, face: Face, gaze = 0) {
  for (const s of [-1, 1]) {
    pen.blob(fur, [[s * 0.03, -0.1], [s * 0.09, -0.3], [s * 0.24, -0.42], [s * 0.25, -0.2], [s * 0.17, -0.02]]);
    pen.blob(inner, [[s * 0.09, -0.13], [s * 0.13, -0.26], [s * 0.21, -0.34], [s * 0.2, -0.18], [s * 0.15, -0.09]], 0);
  }
  pen.ball(fur, 0, 0, 0.2, 0.175);
  pen.disc(light(look, fur, 0.35), 0, 0.06, 0.12, 0.09);
  pen.ball(rose, 0, 0.025, 0.036, 0.028, 0, 0.012);
  for (const s of [-1, 1]) {
    pen.disc(withAlpha(rose, 0.6), s * 0.125, 0.055, 0.034, 0.024);
    if (face === 'awake' || face === 'cross') {
      pen.disc(look.pale, s * 0.078, -0.045, 0.052);
      pen.disc(line, s * 0.078 + gaze * 0.018, -0.04, 0.032);
      if (face === 'cross') pen.line(line, 0.022, [s * 0.13, -0.125], [s * 0.04, -0.095]);
    } else pen.arc(line, 0.02, s * 0.078, face === 'smile' ? -0.02 : -0.05, 0.036, face === 'smile' ? Math.PI + 0.2 : 0.2, face === 'smile' ? TAU - 0.2 : Math.PI - 0.2);
  }
  if (face === 'snore') pen.ball(line, 0, 0.1, 0.035, 0.044, 0, 0);
  else {
    pen.arc(line, 0.017, 0, 0.065, 0.04, 0.3, Math.PI - 0.3);
    for (const s of [-1, 1]) pen.facet(look.pale, [s * 0.034, 0.088], [s * 0.012, 0.1], [s * 0.026, 0.13]);
  }
}

interface Bat {
  paint: string;
  a: string;
  b: string;
  print: number;
  fur: string;
  face: Face;
  gaze: number;
}

/** A sleeper, wrapped in its wings: hangs from (0, 0), 1.2 long */
function wrapped(pen: Pen, cave: Cave, bat: Bat, socks: string | null, extra?: (pen: Pen) => void) {
  const { look, line } = cave;
  const { paint, a, b, print, fur, face, gaze } = bat;
  for (const s of [-1, 1]) {
    pen.limb(socks ?? fur, [[s * 0.07, 0.12], [s * 0.075, -0.01]], [0.045, 0.04]);
    for (const t of [-0.045, 0, 0.045]) pen.line(line, 0.022, [s * 0.075 + t, 0], [s * 0.075 + t, -0.055]);
  }
  pen.at(0, 0.97, 1, (p) => batHead(p, cave, fur, light(look, paint, 0.3), face, gaze), Math.PI);
  // The far wing, then the near one over it
  for (const s of [-1, 1]) {
    const wing = (c: Ctx) => {
      c.moveTo(s * 0.1, 0.04);
      c.bezierCurveTo(s * 0.34, 0.12, s * 0.37, 0.5, s * 0.27, 0.84);
      c.quadraticCurveTo(s * 0.2, 0.93, s * 0.09, 0.84);
      c.quadraticCurveTo(s * 0.0, 0.96, -s * 0.12, 0.86);
      c.bezierCurveTo(-s * 0.2, 0.6, -s * 0.2, 0.2, -s * 0.08, 0.05);
      c.closePath();
    };
    const tone = s < 0 ? deep(look, paint, 0.16) : paint;
    pen.form(tone, wing);
    pen.clip(wing, () => {
      PRINTS[print](pen, a, b);
      pen.form(withAlpha(look.ink, 0.12), (c) => c.ellipse(s * 0.42, 0.5, 0.17, 0.6, 0, 0, TAU), 0);
    });
    pen.disc(light(look, paint, 0.55), s * 0.22, 0.13, 0.028);
  }
  extra?.(pen);
}

/** On the wing, seen from the front, 1.7 wide */
function flying(pen: Pen, cave: Cave, { paint, a, b, print, fur }: Bat, knocks: boolean) {
  const { look, line, brown } = cave;
  for (const s of [-1, 1]) {
    const wing = (c: Ctx) => {
      c.moveTo(s * 0.1, -0.12);
      c.quadraticCurveTo(s * 0.4, -0.46, s * 0.9, -0.36);
      c.quadraticCurveTo(s * 0.8, -0.1, s * 0.84, 0.14);
      c.quadraticCurveTo(s * 0.68, 0.0, s * 0.58, 0.2);
      c.quadraticCurveTo(s * 0.44, 0.06, s * 0.32, 0.24);
      c.quadraticCurveTo(s * 0.2, 0.12, s * 0.08, 0.2);
      c.closePath();
    };
    pen.form(paint, wing);
    pen.clip(wing, () => pen.at(s * 0.5, -0.46, 1.15, (p) => PRINTS[print](p, a, b)));
    for (const [x, y] of [[0.84, 0.14], [0.58, 0.2], [0.32, 0.24]]) pen.line(deep(look, paint, 0.4), 0.024, [s * 0.42, -0.36], [s * x, y]);
  }
  pen.blob(fur, [[-0.14, -0.14], [0.14, -0.14], [0.16, 0.12], [0, 0.32], [-0.16, 0.12]]);
  for (const s of [-1, 1]) pen.line(line, 0.026, [s * 0.05, 0.28], [s * 0.06, 0.38]);
  pen.at(0, -0.24, 1, (p) => batHead(p, cave, fur, light(look, paint, 0.3), knocks ? 'awake' : 'smile', 1));
  if (knocks) {
    pen.arc(line, 0.022, 0.06, 0.43, 0.06, Math.PI, TAU);
    pen.box(light(look, brown, 0.25), -0.12, 0.43, 0.36, 0.24, 0.04);
    pen.line(brown, 0.025, [-0.02, 0.44], [-0.02, 0.66]);
    pen.line(brown, 0.025, [0.14, 0.44], [0.14, 0.66]);
  }
}

function crystals(pen: Pen, cave: Cave, n: number) {
  const { look } = cave;
  const tone = cave.at(n);
  for (const [x, h, t, w] of [[-0.22, 0.42, -0.42, 0.09], [0.2, 0.5, 0.38, 0.09], [-0.06, 0.74, -0.1, 0.12], [0.1, 0.36, 0.14, 0.08]]) pen.at(x * 0.6, 0.02, 1, (p) => {
    p.poly(tone, [[-w, 0], [-w, -h * 0.76], [0, -h], [w, -h * 0.76], [w, 0]]);
    p.facet(light(look, tone, 0.5), [-w * 0.8, 0], [-w * 0.8, -h * 0.74], [0, -h * 0.94], [-w * 0.1, 0]);
  }, t);
}

// scheme-mode: semantic — bg tints the cave, foregrounds for the wings
export const caveBatBundles: PatternGenerator = {
  name: 'cave-bat-bundles',
  displayName: 'Cave Bat Bundles',
  description:
    'The bats sleep packed like luggage, each wrapped in its own wings. One snores and the row shakes, one has the feet of another, one reads with a glow worm, a late one asks to be let in and one hangs the right way up.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const batSize = getParam(options, paramDefs, 'batSize');
    const patterns = getParam(options, paramDefs, 'patterns');
    const caveLife = getParam(options, paramDefs, 'cave');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const kit = kitOf(look);
    const { tint } = kit;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.2, 36) * batSize;
    const [slideX, slideY, firstPaint, firstMode, hue] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY } = stageOf(ctx, options, look, unit, 0.022);

    const stone = pick([262, 222, 292, 190], hue);
    const hollow = single ? lerpColor(ink, pale, night ? 0.1 : 0.78) : lerpColor(tint(stone, night ? 15 : 82, 30), bg, 0.12);
    const rocks = [0, 1, 2].map((i) => single ? lerpColor(ink, pale, night ? 0.24 + i * 0.07 : 0.5 + i * 0.08) : lerpColor(tint(stone + i * 10, night ? 28 + i * 7 : 54 + i * 8, 28), bg, 0.08));
    // Warm wings: from yellow over red to violet
    const warm = single
      ? [0.9, 0.34, 0.68, 0.2, 0.52].map((t) => lerpColor(ink, pale, night ? 0.3 + t * 0.7 : t))
      : [tint(8, night ? 62 : 52, 68), tint(40, night ? 70 : 66, 74), tint(338, night ? 60 : 46, 54), tint(24, night ? 58 : 58, 64), tint(52, 80, 52), tint(288, night ? 58 : 38, 40), tint(16, night ? 74 : 72, 60)];
    const cave: Cave = {
      ...kit,
      at: (i) => warm[wrap(i + Math.floor(firstPaint * 30), warm.length)],
      furs: single
        ? [0.28, 0.44, 0.6].map((t) => lerpColor(ink, pale, t))
        : [tint(22, night ? 40 : 34, 34), tint(30, 58, 36), tint(12, night ? 48 : 44, 36), tint(280, night ? 44 : 36, 20)],
      rose: single ? lerpColor(ink, pale, 0.72) : tint(352, 68, 52),
      glow: single ? pale : tint(66, 84, 80),
    };
    const batAt = (n: number, own: readonly number[]): Bat => {
      const paint = cave.at(Math.floor(own[0] * 60));
      const soft = lerpColor(paint, contrastRatio(paint, pale) > contrastRatio(paint, ink) ? pale : ink, 0.34);
      const plain = own[1] > patterns;
      return {
        paint,
        a: plain ? lerpColor(paint, soft, 0.35) : distinct(paint, [cave.at(Math.floor(own[2] * 60)), pale, kit.coal], 130),
        b: plain ? lerpColor(paint, soft, 0.2) : soft,
        print: wrap(n, PRINTS.length),
        fur: cave.furs[Math.floor(own[3] * cave.furs.length)],
        face: own[4] < 0.74 ? 'sleep' : own[4] < 0.88 ? 'smile' : 'awake',
        gaze: own[5] < 0.5 ? -1 : 1,
      };
    };

    const PLACE = 4.3;
    const ROW = 4.14;
    const offX = (slideX - 0.5) * PLACE;
    const offY = (slideY - 0.5) * ROW;
    pen.flat(hollow, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    for (let row = Math.floor((-halfY - offY) / ROW) - 1; offY + row * ROW - 0.4 < halfY; row++) {
      const top = offY + row * ROW;
      const shift = offX + wrap(row * 0.5, 1) * PLACE;
      const [from, to] = [Math.floor((-halfX - shift) / PLACE) - 1, Math.ceil((halfX - shift) / PLACE) + 1];
      /** The rock above a place, as seen from the middle of an arch: it comes down to the pillars */
      const roof = (dx: number, i: number) => {
        const t = Math.min(1, Math.abs(dx) / (PLACE / 2));
        return top + 0.36 + 0.34 * t * t + 1.2 * t ** 9 + Math.sin(dx * 5 + i * 2.4) * 0.035;
      };
      const floor = top + ROW - 0.38;
      for (let i = from; i <= to; i++) {
        const mid = shift + i * PLACE;
        if (Math.abs(mid) > halfX + PLACE) continue;
        const own = rolls(placeAt(row, i, 1), 8);
        const k = wrap(i * 3 + row * 4 + Math.floor(firstMode * 7), 7);
        // A pale way out, with the moon in it
        if (k % 3 === 0) pen.at(mid + (own[0] - 0.5) * 0.8, floor, 1, (p) => {
          const hole = (s: number) => (c: Ctx) => traceSmooth(c, [[-1.3 * s, 0.1], [-1.34 * s, -0.9 * s], [-0.7 * s, -1.9 * s], [0.3 * s, -2.1 * s], [1.1 * s, -1.4 * s], [1.34 * s, -0.5 * s], [1.3 * s, 0.1]]);
          const sky = single ? lerpColor(ink, pale, night ? 0.24 : 0.94) : tint(222, night ? 32 : 92, 34);
          p.form(lerpColor(hollow, sky, 0.5), hole(1.12), 0);
          p.form(sky, hole(1), 0);
          p.clip(hole(1), () => {
            p.disc(cave.glow, 0.5, -1.2, 0.3);
            p.disc(lerpColor(sky, kit.green, 0.45), -0.5, 0.36, 1.1, 0.8);
            p.disc(lerpColor(sky, kit.green, 0.65), 0.8, 0.4, 0.9, 0.7);
            for (const [x, y] of [[-0.8, -1.1], [-0.3, -1.6], [0.0, -0.9], [0.9, -0.7]]) p.disc(night ? pale : cave.at(1), x, y, 0.035);
          });
        });
        // Rock: the arch, its layers and its pillars
        const edge = Array.from({ length: 33 }, (_, n): Dot => {
          const dx = (n / 32 - 0.5) * PLACE;
          return [mid + dx, roof(dx, i)];
        });
        pen.form(rocks[0], (c) => {
          c.moveTo(mid - PLACE / 2 - 0.01, top - 0.3);
          c.lineTo(mid + PLACE / 2 + 0.01, top - 0.3);
          for (let n = 32; n >= 0; n--) c.lineTo(...edge[n]);
          c.closePath();
        }, 0);
        for (const [n, lift] of [0.1, 0.24].entries()) pen.curve(rocks[1 + n], 0.07, edge.filter((_, m) => m > 2 && m < 30 && m % 3 === 0).map(([x, y]): Dot => [x, y - lift]));
        pen.stroke(deep(look, rocks[0], 0.5), 0.04, (c) => edge.forEach((dot) => c.lineTo(...dot)));
        pen.poly(rocks[0], [[mid + PLACE / 2 - 0.3, roof(PLACE / 2 - 0.12, i) - 0.5], [mid + PLACE / 2 - 0.09, floor + 0.1], [mid + PLACE / 2 + 0.11, floor + 0.1], [mid + PLACE / 2 + 0.3, roof(PLACE / 2 - 0.12, i) - 0.5]], 0);
        for (const s of [-1, 1]) pen.line(rocks[1], 0.06, [mid + PLACE / 2 + s * 0.2, top + 1.0], [mid + PLACE / 2 + s * 0.07, floor]);

        // Sleepers in three rows: the lowest first, the others over them
        const spot = (line: number, n: number) => ({ dx: (n - (line === 1 ? 2 : 2.5)) * 0.58, down: line * 0.72 });
        for (const line of [2, 1, 0]) for (let n = 0; n < (line === 1 ? 5 : 6); n++) {
          const luck = rolls(placeAt(row, i * 20 + line * 6 + n, 2), 8);
          const { dx, down } = spot(line, n);
          if (line === 2 && (n === 0 || n === 5)) continue;
          const bat = batAt(i * 5 + row * 3 + line * 4 + n * 5, luck);
          const seat = i * 17 + row * 11 + line * 6 + n;
          const mode = wrap(seat + Math.floor(firstMode * 11), 11);
          const y = roof(dx, i) + 0.02 + down + (luck[6] - 0.5) * 0.08;
          const lean = (luck[7] - 0.5) * 0.1 - dx * 0.035;
          const socks = mode === 4 ? cave.at(seat + 1) : null;
          if (mode === 7) bat.face = 'snore';
          pen.at(mid + dx, y, 1, (p) => wrapped(p, cave, bat, socks, line === 2 && mode % 5 === 2 ? (q) => {
            // Reads by the light of a glow worm
            q.disc(withAlpha(cave.glow, 0.45), 0.24, 0.84, 0.3);
            q.at(0.03, 0.74, 1, (book) => {
              book.poly(cave.at(seat + 2), [[-0.24, -0.15], [0.24, -0.15], [0.24, 0.13], [-0.24, 0.13]]);
              book.poly(pale, [[-0.21, -0.12], [0, -0.09], [0.21, -0.12], [0.21, 0.1], [0, 0.13], [-0.21, 0.1]], 0.014);
              book.line(kit.line, 0.014, [0, -0.09], [0, 0.13]);
              for (const [x, by] of [[-0.12, -0.03], [-0.12, 0.04], [0.11, -0.03]]) book.line(withAlpha(ink, 0.4), 0.014, [x - 0.05, by], [x + 0.05, by]);
            }, 0.08);
            q.limb(kit.green, [[0.24, 0.62], [0.32, 0.72], [0.27, 0.82]], [0.03, 0.035, 0.03], 0.014);
            q.ball(cave.glow, 0.26, 0.86, 0.06, undefined, 0, 0.014);
          } : undefined), lean);
          if (mode === 7) {
            // It snores, and the row shakes
            const [bx, by] = [mid + dx, y];
            for (const s of [-1, 1]) for (const r of [0.4, 0.48]) pen.arc(pale, 0.026, bx, by + 0.5, r, s > 0 ? -0.4 : Math.PI - 0.4, s > 0 ? 0.4 : Math.PI + 0.4);
            pen.ball(withAlpha(pale, 0.8), bx + 0.1, by + 1.24, 0.1, undefined, 0, 0.014);
          }
        }

        // On the floor of the cave
        pen.form(rocks[2], (c) => {
          c.moveTo(mid - PLACE / 2 - 0.05, floor + 0.2);
          for (let n = 0; n <= 12; n++) c.lineTo(mid + (n / 12 - 0.5) * (PLACE + 0.1), floor - 0.16 - Math.sin((n / 12) * Math.PI * 3 + own[1] * 3) * 0.06);
          c.lineTo(mid + PLACE / 2 + 0.05, floor + 0.2);
          c.closePath();
        }, 0);
        for (const [n, x] of [-1.7, 1.62].entries()) if (own[2 + n] < 0.2 + caveLife) pen.at(mid + x, floor + 0.04, 1.15, (p) => crystals(p, cave, i + row * 2 + n));
        // Drops
        for (let n = 0; n < 3; n++) {
          const [a, b, c] = rolls(placeAt(row, i * 3 + n, 5), 3);
          if (c < caveLife) pen.form(light(look, kit.blue, 0.45), (g) => {
            const [x, y] = [mid + (a - 0.5) * 3.4, floor - 0.35 - b * 0.4];
            g.moveTo(x, y - 0.13);
            g.quadraticCurveTo(x + 0.07, y - 0.02, x, y + 0.035);
            g.quadraticCurveTo(x - 0.07, y - 0.02, x, y - 0.13);
          }, 0.014);
        }
        const guest = batAt(i * 7 + row * 5 + 3, rolls(placeAt(row, i, 6), 6));
        if (own[4] < 0.35 + caveLife) {
          if (k % 2 === 0) pen.at(mid + (own[5] < 0.5 ? -1.5 : 1.5), floor - 0.72, 0.72, (p) => flying(p, cave, guest, true), 0, own[5] > 0.5);
          else pen.at(mid + (own[5] < 0.5 ? -1.36 : 1.36), floor - 0.14, 0.84, (p) => {
            // This one hangs the right way up, it says
            p.at(0, 0, 1, (q) => wrapped(q, cave, { ...guest, face: 'cross' }, null), Math.PI);
          });
        }
      }
    }
    ctx.restore();
  },
};
