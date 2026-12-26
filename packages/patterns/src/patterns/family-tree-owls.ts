import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'treeSize', label: 'Tree Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'generations', label: 'Generations', min: 3, max: 5, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'plumage', label: 'Plumage', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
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

// ── Animals ─────────

interface Tones {
  sky: string;
  crown: string;
  crownLight: string;
  bark: string;
  leaf: string;
  leafLight: string;
  hill: string;
  moon: string;
  gold: string;
  line: string;
  cream: string;
  cloths: readonly string[];
}

// ── Owls. One high, the feet at y = 0. ─────────

type Mark = 'streak' | 'bar' | 'spot' | 'scale' | 'arrow' | 'plain';
type Mask = 'heart' | 'round' | 'rings' | 'brows' | 'glasses';
interface Plumage {
  body: string;
  belly: string;
  mark: string;
  mask: string;
  eye: string;
  what: Mark;
  face: Mask;
  tufts: number;
}
type Gaze = 'wide' | 'shut' | 'half' | 'left' | 'right';
type Finery = 'none' | 'bow' | 'monocle' | 'hat' | 'bonnet' | 'spectacles' | 'scarf' | 'crown';

function plumagesOf(look: Look, colors: readonly string[]): readonly Plumage[] {
  const { ink, pale } = look;
  const [amber, lemon] = [near(look, 34, 0.72), near(look, 52, 0.82)];
  const [sand, brown, rust, grey] = [near(look, 38, 0.72), near(look, 26, 0.38), near(look, 20, 0.52), lerpColor(ink, pale, 0.52)];
  const snow = lerpColor(pale, ink, 0.03);
  const soot = lerpColor(ink, pale, 0.2);
  const own = (k: number) => colors[k % colors.length];
  return [
    // The barn owls come first, they insist on it
    { body: sand, belly: snow, mark: rust, mask: snow, eye: ink, what: 'spot', face: 'heart', tufts: 0 },
    { body: snow, belly: snow, mark: grey, mask: snow, eye: lemon, what: 'bar', face: 'round', tufts: 0 },
    { body: brown, belly: lerpColor(sand, pale, 0.5), mark: brown, mask: light(look, brown, 0.44), eye: ink, what: 'streak', face: 'round', tufts: 0 },
    { body: rust, belly: lerpColor(rust, pale, 0.62), mark: brown, mask: lerpColor(rust, pale, 0.4), eye: amber, what: 'arrow', face: 'brows', tufts: 1 },
    { body: grey, belly: lerpColor(grey, pale, 0.6), mark: soot, mask: lerpColor(grey, pale, 0.5), eye: lemon, what: 'streak', face: 'rings', tufts: 0 },
    { body: soot, belly: lerpColor(sand, pale, 0.4), mark: rust, mask: soot, eye: amber, what: 'bar', face: 'glasses', tufts: 0 },
    { body: lerpColor(brown, pale, 0.3), belly: snow, mark: brown, mask: lerpColor(sand, pale, 0.55), eye: lemon, what: 'scale', face: 'brows', tufts: 0 },
    { body: own(0), belly: light(look, own(0), 0.62), mark: own(0), mask: light(look, own(0), 0.48), eye: lemon, what: 'scale', face: 'round', tufts: 1.2 },
    { body: own(1), belly: light(look, own(1), 0.62), mark: deep(look, own(1), 0.2), mask: light(look, own(1), 0.5), eye: amber, what: 'arrow', face: 'glasses', tufts: 0.8 },
    { body: own(2), belly: light(look, own(2), 0.6), mark: own(2), mask: light(look, own(2), 0.46), eye: lemon, what: 'bar', face: 'heart', tufts: 0.6 },
    { body: soot, belly: grey, mark: snow, mask: lerpColor(soot, pale, 0.3), eye: amber, what: 'spot', face: 'rings', tufts: 1 },
    { body: lerpColor(rust, pale, 0.24), belly: snow, mark: rust, mask: snow, eye: ink, what: 'arrow', face: 'heart', tufts: 0.5 },
  ];
}

interface Owl {
  coat: Plumage;
  gaze: Gaze;
  finery: Finery;
  color: string;
  plain: boolean;
  /** One wing goes to a neighbour: -1 left, 1 right */
  hold?: -1 | 0 | 1;
}

function drawOwl(pen: Pen, tones: Tones, { coat, gaze, finery, color, plain, hold = 0 }: Owl) {
  const { look, pixel } = pen;
  const { body, belly, mark, mask, eye } = coat;
  const near2 = pixel > 34;
  for (const s of [-1, 1]) pen.line(tones.gold, 0.055, [s * 0.12, -0.08], [s * 0.12, 0.02], [s * 0.18, 0.02]);
  if (near2) for (const s of [-1, 1]) pen.line(tones.gold, 0.045, [s * 0.12, 0.0], [s * 0.07, 0.025]);
  pen.poly(deep(look, body, 0.25), [[-0.1, -0.12], [0.1, -0.12], [0.08, 0.12], [-0.08, 0.12]]);
  if (coat.tufts) for (const s of [-1, 1]) pen.poly(deep(look, body, 0.2), [[s * 0.33, -0.76], [s * 0.36, -0.94 - coat.tufts * 0.12], [s * 0.12, -0.92]]);
  const egg = (c: Ctx) => {
    c.moveTo(0, -1);
    c.bezierCurveTo(0.28, -1, 0.4, -0.84, 0.38, -0.62);
    c.bezierCurveTo(0.46, -0.3, 0.32, -0.04, 0, -0.04);
    c.bezierCurveTo(-0.32, -0.04, -0.46, -0.3, -0.38, -0.62);
    c.bezierCurveTo(-0.4, -0.84, -0.28, -1, 0, -1);
  };
  pen.form(body, egg);
  const chest = (c: Ctx) => c.ellipse(0, -0.28, 0.25, 0.27, 0, 0, TAU);
  pen.form(belly, chest, 0);
  if (!plain && coat.what !== 'plain' && pixel > 26) pen.clip(chest, () => {
    for (let row = 0; row < 4; row++) for (let i = -2; i < 3; i++) {
      const [x, y] = [(i + (row % 2) * 0.5) * 0.13, -0.42 + row * 0.115];
      if (coat.what === 'spot') pen.disc(mark, x, y, 0.024);
      else if (coat.what === 'streak') pen.disc(mark, x, y, 0.018, 0.046);
      else if (coat.what === 'bar') {
        if (i === 0) pen.arc(mark, 0.03, 0, y - 0.2, 0.26, 0.7, Math.PI - 0.7);
      } else if (coat.what === 'arrow') pen.line(mark, 0.026, [x - 0.036, y - 0.03], [x, y + 0.02], [x + 0.036, y - 0.03]);
      else pen.arc(mark, 0.026, x, y - 0.03, 0.058, 0, Math.PI);
    }
  });
  // Face
  if (coat.face === 'heart') pen.form(mask, (c) => {
    c.moveTo(0, -0.86);
    c.bezierCurveTo(0.12, -1, 0.36, -0.92, 0.31, -0.7);
    c.quadraticCurveTo(0.26, -0.52, 0, -0.44);
    c.quadraticCurveTo(-0.26, -0.52, -0.31, -0.7);
    c.bezierCurveTo(-0.36, -0.92, -0.12, -1, 0, -0.86);
  }, 0.018);
  else for (const s of [-1, 1]) {
    pen.disc(mask, s * 0.16, -0.7, 0.18, 0.19);
    if (coat.face === 'rings') for (const r of [0.17, 0.12]) pen.arc(mark, 0.018, s * 0.16, -0.7, r, 0, TAU);
  }
  if (coat.face === 'brows') for (const s of [-1, 1]) pen.facet(belly, [0, -0.72], [s * 0.34, -0.92], [s * 0.3, -0.8], [0, -0.62]);
  if (coat.face === 'glasses') for (const s of [-1, 1]) pen.arc(belly, 0.035, s * 0.15, -0.7, 0.16, 0, TAU);
  const dark = distinct(coat.face === 'glasses' ? mask : mask, [look.ink, look.pale], 100);
  for (const s of [-1, 1]) {
    const x = s * 0.145;
    if (gaze === 'shut') {
      pen.arc(dark, 0.034, x, -0.72, 0.075, 0.2, Math.PI - 0.2);
      continue;
    }
    if (eye === look.ink) {
      pen.disc(look.ink, x, -0.7, 0.07, 0.08);
      pen.disc(look.pale, x + 0.02, -0.73, 0.022);
    } else {
      pen.ball(eye, x, -0.7, 0.095, 0.095, 0, 0.022);
      pen.disc(look.ink, x + (gaze === 'left' ? -0.035 : gaze === 'right' ? 0.035 : 0), -0.695, 0.048);
    }
    if (gaze === 'half') pen.form(body, (c) => {
      c.arc(x, -0.7, 0.105, Math.PI, TAU);
      c.closePath();
    }, 0.014);
  }
  pen.poly(tones.gold, [[-0.045, -0.66], [0.045, -0.66], [0, -0.55]], 0.016);
  // Wings
  for (const s of [-1, 1]) {
    const wing = deep(look, body, 0.2);
    if (hold === s) {
      pen.limb(wing, [[s * 0.34, -0.5], [s * 0.5, -0.36], [s * 0.64, -0.34]], [0.11, 0.1, 0.06]);
      continue;
    }
    pen.blob(wing, [[s * 0.34, -0.56], [s * 0.45, -0.36], [s * 0.36, -0.08], [s * 0.26, -0.26]]);
    if (near2 && !plain) for (const y of [-0.38, -0.27]) pen.line(light(look, wing, 0.3), 0.022, [s * 0.32, y], [s * 0.4, y - 0.02]);
  }
  if (finery === 'bow' || finery === 'scarf') {
    if (finery === 'scarf') {
      pen.box(color, 0.06, -0.48, 0.12, 0.3, 0.02);
      pen.curve(color, 0.09, [[-0.33, -0.52], [0, -0.44], [0.33, -0.52]]);
    } else {
      for (const s of [-1, 1]) pen.poly(color, [[0, -0.46], [s * 0.16, -0.54], [s * 0.16, -0.38]]);
      pen.ball(color, 0, -0.46, 0.035);
    }
  } else if (finery === 'monocle') {
    pen.arc(tones.gold, 0.032, 0.145, -0.7, 0.125, 0, TAU);
    pen.curve(tones.gold, 0.018, [[0.24, -0.62], [0.28, -0.44], [0.2, -0.3]]);
  } else if (finery === 'spectacles') {
    for (const s of [-1, 1]) pen.arc(tones.line, 0.026, s * 0.15, -0.69, 0.13, 0, TAU);
    pen.line(tones.line, 0.026, [-0.03, -0.7], [0.03, -0.7]);
  } else if (finery === 'hat') {
    pen.box(tones.line, -0.16, -1.24, 0.32, 0.27, 0.02);
    pen.flat(color, -0.16, -1.04, 0.32, 0.055);
    pen.box(tones.line, -0.27, -0.99, 0.54, 0.05, 0.02);
  } else if (finery === 'bonnet') {
    pen.form(color, (c) => {
      c.arc(0, -0.86, 0.3, Math.PI, TAU);
      c.closePath();
    });
    for (let i = -2; i < 3; i++) pen.ball(tones.cream, i * 0.13, -0.87, 0.07, 0.05);
  } else if (finery === 'crown') pen.poly(tones.gold, [[-0.17, -0.95], [-0.2, -1.18], [-0.08, -1.07], [0, -1.22], [0.08, -1.07], [0.2, -1.18], [0.17, -0.95]]);
}

/** The cousin. Nobody asks. */
function drawPigeon(pen: Pen, tones: Tones) {
  const { look } = pen;
  const grey = near(look, 220, 0.56);
  for (const s of [-0.02, 0.12]) pen.line(near(look, 355, 0.56), 0.05, [s, -0.12], [s, 0.02], [s + 0.08, 0.02]);
  pen.poly(deep(look, grey, 0.34), [[-0.24, -0.42], [-0.62, -0.12], [-0.5, -0.04], [-0.12, -0.18]]);
  pen.blob(grey, [[0.24, -0.98], [0.33, -0.84], [0.28, -0.62], [0.34, -0.36], [0.12, -0.08], [-0.2, -0.16], [-0.34, -0.4], [-0.04, -0.58], [0.06, -0.86]]);
  pen.clip((c) => c.rect(-0.2, -0.7, 0.7, 0.14), () => pen.blob(near(look, 165, 0.5), [[0.24, -0.98], [0.33, -0.84], [0.28, -0.62], [0.34, -0.36], [0.12, -0.08], [-0.2, -0.16], [-0.34, -0.4], [-0.04, -0.58], [0.06, -0.86]], 0));
  pen.blob(light(look, grey, 0.34), [[0.02, -0.5], [0.06, -0.26], [-0.24, -0.14], [-0.44, -0.18], [-0.26, -0.44]]);
  for (const x of [-0.2, -0.08]) pen.line(deep(look, grey, 0.5), 0.045, [x, -0.42], [x - 0.08, -0.2]);
  pen.poly(tones.gold, [[0.33, -0.88], [0.48, -0.82], [0.32, -0.79]]);
  pen.ball(near(look, 25, 0.64), 0.24, -0.87, 0.05);
  pen.disc(look.ink, 0.25, -0.87, 0.024);
}

function drawNest(pen: Pen, tones: Tones, straw: string, eggs: number, shell: string) {
  for (let i = 0; i < eggs; i++) pen.ball(i % 2 ? light(pen.look, shell, 0.4) : shell, (i - (eggs - 1) / 2) * 0.27, -0.4, 0.16, 0.22);
  pen.form(straw, (c) => {
    c.moveTo(-0.5, -0.38);
    c.quadraticCurveTo(-0.4, 0.06, 0, 0.06);
    c.quadraticCurveTo(0.4, 0.06, 0.5, -0.38);
    c.quadraticCurveTo(0, -0.22, -0.5, -0.38);
  });
  if (pen.pixel > 24) for (const [a, b] of [[-0.36, 0.1], [-0.1, 0.36], [0.14, -0.2]]) pen.line(deep(pen.look, straw, 0.34), 0.035, [a, -0.2], [b, -0.06]);
  pen.line(tones.bark, 0.05, [-0.56, -0.42], [-0.42, -0.3]);
}

function drawFrame(pen: Pen, tones: Tones, color: string, roll: number) {
  for (const s of [-1, 1]) pen.line(tones.gold, 0.03, [0, -0.2], [s * 0.14, 0.16]);
  pen.box(tones.gold, -0.26, 0.14, 0.52, 0.6, 0.03);
  pen.flat(color, -0.19, 0.21, 0.38, 0.46);
  // A first portrait: still an egg
  pen.ball(tones.cream, 0, 0.47, 0.115, 0.15, 0, 0.016);
  if (roll < 0.5) for (const s of [-1, 1]) pen.disc(tones.line, s * 0.04, 0.46, 0.017);
  else pen.line(tones.line, 0.02, [-0.09, 0.43], [-0.03, 0.47], [0.03, 0.42], [0.09, 0.47]);
}

function drawLamp(pen: Pen, tones: Tones, color: string, long: number) {
  pen.line(tones.line, 0.024, [0, 0], [0, long]);
  pen.disc(lerpColor(tones.crown, tones.gold, 0.32), 0, long + 0.2, 0.36);
  pen.ball(light(pen.look, tones.gold, 0.4), 0, long + 0.2, 0.13, 0.17);
  pen.box(color, -0.12, long, 0.24, 0.07, 0.02);
  pen.box(color, -0.1, long + 0.34, 0.2, 0.06, 0.02);
}

// ── The tree: every branch splits into two ─────────

interface Twig {
  level: number;
  index: number;
  angle: number;
  r: number;
  at: Dot;
  from: Twig | undefined;
}

const RADII = [0, 0.66, 1.14, 1.56, 1.92];
const HEAVY = [0.17, 0.098, 0.068, 0.045, 0.028];
const SIZES = [0.62, 0.5, 0.41, 0.31, 0.215];
const FAN = 2.86;
const FORK = -0.86;

function growTree(levels: number, shake: (level: number, index: number) => number): Twig[] {
  const all: Twig[] = [{ level: 0, index: 0, angle: -Math.PI / 2, r: 0, at: [0, FORK], from: undefined }];
  for (let level = 1; level < levels; level++) for (let index = 0; index < 1 << level; index++) {
    const move = shake(level, index) - 0.5;
    const angle = -Math.PI / 2 + ((index + 0.5) / (1 << level) - 0.5) * FAN + (move * 0.16) / level;
    const r = RADII[level] + move * 0.1;
    all.push({ level, index, angle, r, at: polar(r, angle, 0, FORK), from: all[(1 << (level - 1)) - 1 + (index >> 1)] });
  }
  return all;
}

const branch = ({ from, angle, r }: Twig): Dot[] => {
  if (!from) return [];
  const start = from.level ? from.angle : angle * 0.3 + (-Math.PI / 2) * 0.7;
  return [0, 0.34, 0.68, 1].map((t) => polar(mix(from.r, r, t), mix(start, angle, t * t * (3 - 2 * t)), 0, FORK));
};

const WIDE = 4.25;
const DOWN = 3.06;

// scheme-mode: semantic — bg becomes the sky, foregrounds the finery and some feathers, trees and owls keep their colours
export const familyTreeOwls: PatternGenerator = {
  name: 'family-tree-owls',
  displayName: 'Family Tree Owls',
  description:
    'Owls sit in a family tree that is a real tree: every branch splits for the children, one line are all barn owls and very noble, one cousin is a pigeon and nobody asks, the twigs hold eggs and below the two oldest hold wings.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const treeSize = getParam(options, paramDefs, 'treeSize');
    const generations = Math.round(getParam(options, paramDefs, 'generations'));
    const plumage = getParam(options, paramDefs, 'plumage');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.315, 88) * treeSize;
    const [slideX, slideY, first, hue] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const owlAt = forkPlaces(rand);
    const shakeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = single ? [0.36, 0.56, 0.76].map((level) => toned(look, look.brights[0], level)) : look.brights;
    const pool = (colors.length < 3 ? [...colors, ...colors, ...colors] : colors).map((color, i) => toned(look, color, (night ? 0.6 : 0.52) + [0, 0.13, -0.08][i % 3]));
    const sky = night ? lerpColor(near(look, 230, 0.16), bg, 0.3) : lerpColor(near(look, 48, 0.9), bg, 0.5);
    const crown = lerpColor(sky, near(look, 140, night ? 0.4 : 0.6), night ? 0.44 : 0.42);
    const tones: Tones = {
      sky,
      crown,
      crownLight: lerpColor(crown, sky, 0.42),
      bark: near(look, 26, night ? 0.44 : 0.34),
      leaf: near(look, 130, night ? 0.5 : 0.48),
      leafLight: near(look, 80, night ? 0.6 : 0.62),
      hill: lerpColor(near(look, 125, night ? 0.3 : 0.5), sky, 0.12),
      moon: lerpColor(night ? near(look, 50, 0.86) : near(look, 42, 0.76), pale, night ? 0.3 : 0.1),
      gold: near(look, 44, 0.74),
      line: night ? deep(look, sky, 0.6) : ink,
      cream: lerpColor(pale, near(look, 45, 0.86), 0.2),
      cloths: pool,
    };
    const plumages = plumagesOf(look, pool);
    const base = new Pen(ctx, look, unit, 0.014);
    base.flat(sky, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    const offX = (slideX - 0.5) * WIDE * 0.5;
    const offY = DOWN * 0.5 - 0.2 + (slideY - 0.5) * 0.5;
    const [r0, r1] = [Math.floor((-halfY - offY - 0.3) / DOWN), Math.ceil((halfY - offY + 0.1) / DOWN)];
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * DOWN;
      const slide = offX + (wrap(row, 2) ? WIDE / 2 : 0);
      const [from, to] = [Math.floor((-halfX - slide - 2.2) / WIDE) + 1, Math.ceil((halfX - slide + 2.2) / WIDE) - 1];
      const cols = Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
      // A moon or a sun between the trees, then the hills
      base.flat(sky, -halfX - 0.1, y - DOWN + 0.16, halfX * 2 + 0.2, DOWN);
      for (const col of [from - 1, ...cols]) base.at(slide + (col + 0.5) * WIDE, y - 2.5, 1, (pen) => {
        pen.disc(tones.moon, 0, 0, 0.3);
        if (night) pen.disc(sky, 0.12, -0.06, 0.25);
        for (const [x, dy, r] of [[-0.42, 0.34, 0.03], [0.4, 0.42, 0.04], [0.06, 0.62, 0.03], [-0.12, 0.98, 0.036], [0.3, 0.88, 0.026]]) pen.disc(night ? tones.moon : lerpColor(sky, tones.moon, 0.6), x, dy, r);
      });
      for (const col of [from - 1, ...cols]) base.form(tones.hill, (c) => {
        const x = slide + col * WIDE;
        c.moveTo(x - 0.4, y + 0.3);
        c.quadraticCurveTo(x + WIDE / 2, y - 0.42, x + WIDE + 0.4, y + 0.3);
        c.closePath();
      }, 0);
      base.form(deep(look, tones.hill, 0.16), (c) => {
        c.moveTo(-halfX - 0.2, y + 0.3);
        for (const col of [from - 1, ...cols, to + 1]) {
          const x = slide + col * WIDE;
          c.lineTo(x - WIDE / 2, y + 0.1);
          c.quadraticCurveTo(x, y - 0.26, x + WIDE / 2, y + 0.1);
        }
        c.lineTo(halfX + 0.2, y + 0.3);
        c.closePath();
      }, 0);

      // The crowns as quiet masses, below all trees of the row
      const reach = RADII[generations - 1] + 0.24;
      for (const [color, size] of [[tones.crown, 1], [tones.crownLight, 0.55]] as const) for (const col of cols) base.at(slide + col * WIDE, y + FORK - 0.04, size, (pen) => {
        const far = reach - 0.22;
        pen.form(color, (g) => {
          g.arc(0, 0, far, Math.PI, TAU);
          g.closePath();
        }, 0);
        for (let i = 0; i < 11; i++) pen.disc(color, ...polar(far, Math.PI * (1 + i / 10)), 0.36 + (i % 2) * 0.05);
        for (let i = 0; i < 7; i++) pen.disc(color, mix(-far, far, i / 6), 0.02, 0.32 + (i % 2) * 0.06);
      });

      for (const col of cols) {
        const [a, b, c, d, e, f] = rolls(placeAt(row, col), 6);
        const family = Math.floor(first * 12) + col * 5 + row * 7;
        base.at(slide + col * WIDE, y, 1, (pen) => {
          const twigs = growTree(5, (level, index) => shakeAt(row, col, level * 32 + index)());
          const shown = twigs.filter(({ level }) => level < generations);
          // Leaves at the last twigs
          for (const { level, index, angle, r } of shown) if (level === generations - 1) for (const s of [-1, 0, 1]) {
            const [x, dy] = polar(r + 0.12 + (s ? 0 : 0.1), angle + (s * 0.13) / (level * 0.4), 0, FORK);
            pen.at(x, dy, 0.12, (p) => p.blob((index + s) % 2 ? tones.leaf : tones.leafLight, [[-1, 0], [0, -0.42], [1.1, 0], [0, 0.42]], 0), angle + s * 0.7);
          }
          // Trunk with roots, then branches from the thin to the thick
          for (let i = shown.length - 1; i > 0; i--) {
            const twig = shown[i];
            const [w0, w1] = [HEAVY[twig.level - 1] * 0.72, HEAVY[twig.level]];
            pen.limb(tones.bark, branch(twig), [mix(w0, w1, 0.1), mix(w0, w1, 0.5), w1, w1 * 0.8], 0);
          }
          pen.form(tones.bark, (g) => {
            g.moveTo(-0.44, 0.02);
            g.quadraticCurveTo(-0.17, -0.1, -0.17, -0.5);
            g.quadraticCurveTo(-0.17, FORK, -0.14, FORK - 0.16);
            g.lineTo(0.14, FORK - 0.16);
            g.quadraticCurveTo(0.17, FORK, 0.17, -0.5);
            g.quadraticCurveTo(0.17, -0.1, 0.46, 0.02);
            g.quadraticCurveTo(0.16, -0.05, 0, 0.04);
            g.quadraticCurveTo(-0.16, -0.05, -0.44, 0.02);
          }, 0);
          for (const [x0, y0, y1] of [[-0.06, -0.62, -0.4], [0.07, -0.44, -0.16], [-0.07, -0.24, -0.1]]) pen.line(light(look, tones.bark, 0.2), 0.022, [x0, y0], [x0 + 0.01, y1]);

          // Frames and lamps hang from the lower branches
          const hangers = shown.filter(({ level, index }) => level === 2 || (level === 3 && (index === 0 || index === 7)));
          hangers.forEach((twig, i) => {
            const [x, dy] = between(branch(twig)[1], branch(twig)[2], 0.4);
            const size = twig.level === 2 ? 0.36 : 0.3;
            pen.at(x, dy + (wrap(i + family, 2) ? 0.02 : 0.08), size, (p) => (wrap(i + family, 2) ? drawLamp(p, tones, pool[wrap(i + family, pool.length)], 0.42) : drawFrame(p, tones, pool[wrap(i + family, pool.length)], a)));
          });

          // Everybody takes a seat. The noble line is one branch of the second level.
          const coats = 2 + Math.round(plumage * 9);
          const noble = Math.floor(b * 4);
          const cousin = Math.floor(c * 8);
          const coatOf = ({ level, index }: Twig): number => {
            if (level >= 2 && index >> (level - 2) === noble) return 0;
            const [r, own] = rolls(owlAt(row, col, level * 32 + index), 2);
            const parent = level ? 1 + wrap(family + (index >> 1) * 3 + level * 4, 11) : 0;
            // Few coats look like one close family, many like a large one
            return r < 0.3 && level > 1 ? 1 + wrap(family + wrap(parent, coats), 11) : 1 + wrap(family + wrap(Math.floor(own * 11) + index, coats), 11);
          };
          for (let i = shown.length - 1; i > 0; i--) {
            const twig = shown[i];
            const { level, index, at } = twig;
            const [m, n, o, q] = rolls(owlAt(row, col, 200 + level * 32 + index), 4);
            const last = level === generations - 1;
            const coat = coatOf(twig);
            const size = SIZES[level];
            const color = pool[Math.floor(q * pool.length)];
            pen.at(at[0], at[1] + 0.02, size, (p) => {
              if (last && level > 2 && index % 4 === (noble + 1) % 4) drawNest(p, tones, near(look, 40, 0.6), 2 + (m < 0.5 ? 1 : 0), coat === 0 ? tones.cream : light(look, plumages[coat].body, 0.5));
              else if (level === Math.min(3, generations - 1) && index === cousin % (1 << level) && coat !== 0) drawPigeon(p, tones);
              else drawOwl(p, tones, {
                coat: plumages[coat],
                gaze: pick(['wide', 'half', 'left', 'right', 'shut', 'wide'] as const, m),
                finery: coat === 0 && level > 1 ? (level < 4 ? pick(['monocle', 'hat', 'crown'] as const, n) : 'none') : level < 4 && n < 0.62 ? pick(['bow', 'spectacles', 'bonnet', 'scarf', 'hat'] as const, o) : 'none',
                color: distinct(plumages[coat].body, [color, ...pool, tones.cream], 80),
                plain: q > plumage,
              });
            }, 0, n < 0.5);
          }
          // The two oldest, in front of the trunk
          const [g0, g1] = [1 + Math.floor(d * 11), 1 + wrap(Math.floor(d * 11) + 1 + Math.floor(e * 9), 11)];
          pen.at(-0.33, 0.02, 0.66, (p) => drawOwl(p, tones, { coat: plumages[g0], gaze: 'half', finery: 'spectacles', color: pool[0], plain: plumage < 0.2, hold: 1 }));
          pen.at(0.36, 0.02, 0.6, (p) => drawOwl(p, tones, { coat: plumages[g1], gaze: f < 0.5 ? 'shut' : 'left', finery: 'bonnet', color: distinct(plumages[g1].body, [pool[wrap(family, pool.length)], ...pool, tones.cream], 80), plain: plumage < 0.2, hold: -1 }));
          // Those who came by foot
          pen.at(-1.24, 0.06, 0.34, (p) => drawOwl(p, tones, { coat: plumages[1 + wrap(family, 11)], gaze: 'right', finery: 'scarf', color: pool[wrap(family + 1, pool.length)], plain: false }));
          pen.at(1.3, 0.08, 0.4, (p) => (hue + e > 0.9 ? drawOwl(p, tones, { coat: plumages[1 + wrap(family + 4, 11)], gaze: 'left', finery: 'bow', color: pool[wrap(family + 2, pool.length)], plain: false }) : drawNest(p, tones, near(look, 40, 0.6), 3, tones.cream)));
        });
      }
    }
    ctx.restore();
  },
};
