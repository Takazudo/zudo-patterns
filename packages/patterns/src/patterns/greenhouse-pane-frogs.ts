import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'paneSize', label: 'Pane Size', min: 0.9, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'plantShare', label: 'Plant Share', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'frogs', label: 'Frogs', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

// ── Palette ─────────

/** Named tones of the palette. With a single foreground colour they are steps between ink and pale. */
interface Paint {
  by: (level: number) => string;
  /** The palette's colour closest to a hue, at a brightness; `mono` is the step for a single colour */
  hue: (hue: number, level: number, mono?: number) => string;
  line: string;
  white: string;
  cream: string;
  bright: string[];
}

function paintOf(look: Look): Paint {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const hue = (h: number, level: number, mono = level) => (single ? by(mono) : near(look, h, level));
  const white = lerpColor(pale, '#ffffff', single ? 0 : 0.45);
  return {
    by,
    hue,
    line: lerpColor(ink, hue(20, 0.2), 0.3),
    white,
    cream: lerpColor(pale, hue(38, 0.84, 0.94), 0.5),
    bright: single ? [by(0.88), by(0.34), by(0.66), by(0.5), by(0.78), by(0.24)] : [hue(4, 0.52), hue(44, 0.68), hue(208, 0.42), hue(158, 0.46), hue(300, 0.44), hue(20, 0.7)],
  };
}
const from = <T,>(list: readonly T[], i: number): T => list[wrap(Math.floor(i), list.length)];// ── Frogs, about one unit across ─────────

interface FrogSkin {
  base: string;
  mark: string;
  belly: string;
  toe: string;
  eye: string;
  kind: 'plain' | 'spots' | 'bands' | 'stripe' | 'sides';
}

function toes(pen: Pen, x: number, y: number, angle: number, color: string, pad: string) {
  for (const a of [-0.75, -0.25, 0.25, 0.75]) {
    const [tx, ty] = polar(0.105, angle + a, x, y);
    pen.limb(color, [[x, y], [tx, ty]], [0.026, 0.018]);
    pen.ball(pad, tx, ty, 0.034);
  }
}

function markings(pen: Pen, { mark, kind }: FrogSkin) {
  if (kind === 'spots') for (const [x, y, r] of [[-0.09, -0.2, 0.05], [0.1, -0.12, 0.06], [-0.07, 0.02, 0.065], [0.09, 0.14, 0.05], [-0.08, 0.22, 0.045], [0.02, -0.3, 0.035]]) pen.disc(mark, x, y, r);
  if (kind === 'bands') for (const y of [-0.22, 0, 0.21]) pen.limb(mark, [[-0.3, y + 0.03], [0, y - 0.02], [0.3, y + 0.03]], [0.045, 0.05, 0.045], 0);
  if (kind === 'stripe') for (const s of [-1, 0, 1]) pen.limb(mark, [[s * 0.06, -0.4], [s * 0.12, -0.05], [s * 0.05, 0.36]], [0.014, 0.026, 0.01], 0);
  if (kind === 'sides') for (const s of [-1, 1]) pen.limb(mark, [[s * 0.2, -0.16], [s * 0.21, 0.08], [s * 0.13, 0.28]], [0.02, 0.06, 0.02], 0);
}

function frogEyes(pen: Pen, skin: FrogSkin, y: number, gap: number, look: number, shut: boolean) {
  for (const s of [-1, 1]) {
    pen.ball(skin.base, s * gap, y, 0.088);
    if (shut) pen.arc(pen.look.ink, 0.02, s * gap, y - 0.01, 0.05, 0.1 * Math.PI, 0.9 * Math.PI);
    else {
      pen.ball(skin.eye, s * gap, y, 0.064, 0.064, 0, 0.01);
      pen.disc(pen.look.ink, s * gap + look * 0.018, y, 0.024, 0.044);
      pen.disc(pen.look.pale, s * gap - 0.018, y - 0.022, 0.014);
    }
  }
}

/** Climbs up a pane and shows its back. `reach` lifts the right hand to (0.3, -0.46). */
function frogBack(pen: Pen, skin: FrogSkin, shut: boolean, reach = false) {
  const { base, toe } = skin;
  for (const s of [-1, 1]) {
    const far = reach && s > 0;
    pen.limb(base, [[s * 0.12, 0.2], [s * 0.36, 0.06], [s * 0.21, 0.31], [s * 0.35, 0.4]], [0.075, 0.06, 0.036, 0.03]);
    toes(pen, s * 0.36, 0.41, s > 0 ? 0.5 : Math.PI - 0.5, base, toe);
    pen.limb(base, far ? [[0.13, -0.14], [0.3, -0.2], [0.28, -0.42]] : [[s * 0.13, -0.14], [s * 0.34, -0.06], [s * 0.35, -0.27]], [0.052, 0.036, 0.03]);
    toes(pen, s * (far ? 0.28 : 0.35), far ? -0.44 : -0.29, -Math.PI / 2 + s * 0.12, base, toe);
  }
  const body: Dot[] = [[0, -0.42], [0.17, -0.37], [0.22, -0.2], [0.2, 0.05], [0.13, 0.3], [0, 0.37], [-0.13, 0.3], [-0.2, 0.05], [-0.22, -0.2], [-0.17, -0.37]];
  pen.blob(base, body);
  pen.clip((c) => traceSmooth(c, body), () => markings(pen, skin));
  frogEyes(pen, skin, -0.37, 0.145, 0, shut);
}

/** Sits on a bar and looks at us; the toes are at y = 0 */
function frogFront(pen: Pen, skin: FrogSkin, shut: boolean, look: number) {
  const { base, belly, toe } = skin;
  const { ink } = pen.look;
  for (const s of [-1, 1]) {
    pen.ball(base, s * 0.24, -0.15, 0.13, 0.14, s * 0.3);
    toes(pen, s * 0.31, -0.02, s > 0 ? 0.35 : Math.PI - 0.35, base, toe);
  }
  pen.blob(base, [[0, -0.5], [0.2, -0.44], [0.25, -0.2], [0.18, -0.02], [0, 0.01], [-0.18, -0.02], [-0.25, -0.2], [-0.2, -0.44]]);
  pen.blob(belly, [[0, -0.36], [0.13, -0.32], [0.14, -0.1], [0, -0.02], [-0.14, -0.1], [-0.13, -0.32]], 0);
  for (const s of [-1, 1]) {
    pen.limb(base, [[s * 0.17, -0.28], [s * 0.21, -0.14], [s * 0.12, -0.03]], [0.048, 0.036, 0.03]);
    toes(pen, s * 0.12, -0.025, Math.PI / 2 - s * 0.35, base, toe);
  }
  const head: Dot[] = [[0, -0.68], [0.2, -0.64], [0.3, -0.5], [0.22, -0.38], [0, -0.33], [-0.22, -0.38], [-0.3, -0.5], [-0.2, -0.64]];
  pen.blob(base, head);
  pen.clip((c) => traceSmooth(c, head), () => {
    pen.at(0, -0.36, 1, (p) => markings(p, skin));
    pen.disc(belly, 0, -0.31, 0.28, 0.125);
  });
  pen.arc(ink, 0.02, 0, -0.64, 0.22, 0.16 * Math.PI, 0.84 * Math.PI);
  for (const s of [-1, 1]) pen.disc(ink, s * 0.03, -0.55, 0.009);
  frogEyes(pen, skin, -0.68, 0.16, look, shut);
}

/** Outside on the glass, with a beret and flat hands */
function frogMime(pen: Pen, skin: FrogSkin, shirt: string, stripe: string, beret: string) {
  const { base, toe } = skin;
  const { ink } = pen.look;
  for (const s of [-1, 1]) {
    pen.limb(base, [[s * 0.1, 0.24], [s * 0.32, 0.18], [s * 0.2, 0.4]], [0.07, 0.056, 0.034]);
    toes(pen, s * 0.22, 0.42, Math.PI / 2 - s * 0.7, base, toe);
    pen.limb(shirt, [[s * 0.13, -0.06], [s * 0.3, 0.02], [s * 0.34, -0.12]], [0.055, 0.045, 0.04]);
    pen.limb(base, [[s * 0.34, -0.12], [s * 0.35, -0.22]], [0.034, 0.034]);
    toes(pen, s * 0.355, -0.25, -Math.PI / 2 + s * 0.2, base, toe);
  }
  const body: Dot[] = [[0, -0.14], [0.17, -0.1], [0.2, 0.1], [0.15, 0.31], [0, 0.35], [-0.15, 0.31], [-0.2, 0.1], [-0.17, -0.1]];
  pen.blob(shirt, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    for (const y of [-0.04, 0.06, 0.16, 0.26]) pen.flat(stripe, -0.3, y, 0.6, 0.048);
  });
  pen.blob(base, [[0, -0.42], [0.2, -0.38], [0.29, -0.25], [0.2, -0.12], [0, -0.08], [-0.2, -0.12], [-0.29, -0.25], [-0.2, -0.38]]);
  pen.disc(skin.belly, 0, -0.15, 0.17, 0.06);
  pen.disc(ink, 0, -0.17, 0.05, 0.034);
  frogEyes(pen, skin, -0.41, 0.15, 0, false);
  pen.ball(beret, 0.03, -0.52, 0.2, 0.065, -0.1);
  pen.limb(beret, [[0.03, -0.57], [0.05, -0.62]], [0.014, 0.014]);
}

// ── Plants ─────────

interface Greens {
  leaf: readonly string[];
  bloom: readonly string[];
  line: string;
}

/** Grows from (0, 0) upwards, one unit high */
function plant(pen: Pen, kind: number, { leaf, bloom, line }: Greens, shade: number) {
  const tone = from(leaf, shade);
  const vein = from(leaf, shade + 1);
  const stem = from(leaf, shade + 2);
  if (kind === 0) {
    // A leaf with windows
    pen.limb(stem, [[0, 0], [0.03, -0.26], [0, -0.46]], [0.022, 0.02, 0.016]);
    pen.at(0, -0.46, 1, (p) => {
      const edge: Dot[] = [[0, 0.1]];
      for (let i = 0; i < 5; i++) {
        const y = [0.16, 0.05, -0.09, -0.24, -0.38][i];
        const w = [0.3, 0.39, 0.38, 0.29, 0.14][i];
        edge.push([w, y], [w * 0.98, y - 0.075], [w * 0.42, y - 0.055]);
      }
      edge.push([0, -0.56]);
      p.poly(tone, [...edge, ...edge.slice(1, -1).map(([x, y]): Dot => [-x, y]).reverse()]);
      p.line(vein, 0.022, [0, 0.1], [0, -0.48]);
      for (const s of [-1, 1]) for (const y of [0.1, -0.02, -0.16, -0.29]) p.line(vein, 0.013, [0, y + 0.02], [s * 0.24, y - 0.01]);
    }, 0.12);
  } else if (kind === 1) {
    // Banana leaves
    for (const [a, h, c] of [[-0.5, 0.8, vein], [0.42, 0.86, tone], [-0.04, 1, tone]] as const) pen.at(0, 0, h, (p) => {
      p.limb(c, [[0, 0], [0, -0.3], [0.02, -0.62], [0, -1]], [0.015, 0.09, 0.135, 0.012]);
      p.line(stem, 0.02, [0, 0], [0.015, -0.9]);
      for (const y of [-0.3, -0.46, -0.62, -0.76]) for (const s of [-1, 1]) p.line(stem, 0.01, [0.01, y], [s * 0.09, y - 0.09]);
    }, a);
  } else if (kind === 2) {
    // A fan palm
    pen.limb(stem, [[0, 0], [0.02, -0.4]], [0.02, 0.016]);
    for (let i = 0; i < 9; i++) pen.at(0.02, -0.4, 1, (p) => p.poly(i % 2 ? tone : vein, [[0, 0], [0.06, -0.3], [0, -0.55], [-0.06, -0.3]]), (i - 4) * 0.36);
  } else if (kind === 3) {
    // Bird of paradise
    pen.limb(stem, [[-0.06, 0], [0, -0.4], [-0.02, -0.7]], [0.024, 0.022, 0.02]);
    for (const [a, c] of [[0.05, bloom[0]], [0.42, bloom[1]], [0.8, bloom[0]]] as const) pen.at(-0.02, -0.7, 1, (p) => p.poly(c, [[-0.03, 0], [-0.045, -0.17], [0, -0.32], [0.045, -0.17], [0.03, 0]]), a);
    pen.poly(tone, [[-0.09, -0.74], [-0.02, -0.66], [0.38, -0.75], [0.02, -0.78]]);
    pen.limb(tone, [[-0.06, 0], [-0.22, -0.3], [-0.26, -0.6]], [0.02, 0.09, 0.01]);
  } else {
    // A big round flower
    pen.limb(stem, [[0, 0], [-0.03, -0.3], [0, -0.56]], [0.022, 0.02, 0.018]);
    for (const s of [-1, 1]) pen.limb(tone, [[0, -0.12], [s * 0.16, -0.26], [s * 0.3, -0.27]], [0.015, 0.075, 0.008]);
    const petal = from(bloom, shade + 1);
    for (let i = 0; i < 6; i++) pen.ball(petal, ...polar(0.13, i * 1.047, 0, -0.62), 0.115, 0.08, i * 1.047);
    pen.ball(from(bloom, shade), 0, -0.62, 0.07);
    for (let i = 0; i < 5; i++) pen.disc(line, ...polar(0.036, i * 1.257, 0, -0.62), 0.011);
  }
}

// scheme-mode: semantic — bg tints the light behind the glass, foregrounds for leaves, frogs and flowers
export const greenhousePaneFrogs: PatternGenerator = {
  name: 'greenhouse-pane-frogs',
  displayName: 'Greenhouse Pane Frogs',
  description:
    'In the glass house the panes are misted, and frogs sit on every one: a palm knocks to be let out, a frog has wiped a hole to look at the snow, and one sticks to the outside and mimes.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const paneSize = getParam(options, paramDefs, 'paneSize');
    const plantShare = getParam(options, paramDefs, 'plantShare');
    const frogs = getParam(options, paramDefs, 'frogs');

    const look = lookOf(bg, fgColors);
    const { ink, night } = look;
    const { hue, line, white, cream } = paintOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.38, 86);
    const [slideX, slideY, firstStory, firstSkin, firstPlant] = rolls(forkRand(rand), 5);
    const at = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.011);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const pane = 0.54 * paneSize;
    const bar = 0.05;
    const [across, down] = [pane * 2 + 0.16, pane * 3 + 0.26];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down];

    const air = night ? hue(200, 0.24, 0.12) : hue(190, 0.8, 0.86);
    const snowSky = night ? hue(225, 0.32, 0.24) : hue(212, 0.52, 0.52);
    const iron = night ? hue(160, 0.62, 0.72) : hue(170, 0.24, 0.16);
    const wall = night ? hue(200, 0.3, 0.2) : hue(16, 0.62, 0.72);
    const greens: Greens = {
      leaf: night ? [hue(140, 0.42, 0.4), hue(120, 0.54, 0.52), hue(165, 0.3, 0.3)] : [hue(140, 0.46, 0.46), hue(110, 0.6, 0.66), hue(165, 0.36, 0.34)],
      bloom: [hue(20, 0.62, 0.8), hue(345, 0.6, 0.62), hue(46, 0.78, 0.9)],
      line,
    };
    const skins: FrogSkin[] = [
      { base: hue(95, 0.66, 0.74), mark: hue(212, 0.5, 0.45), belly: cream, toe: hue(20, 0.62, 0.7), eye: hue(6, 0.5, 0.86), kind: 'sides' },
      { base: hue(212, 0.48, 0.48), mark: ink, belly: hue(200, 0.7, 0.75), toe: hue(212, 0.4, 0.34), eye: white, kind: 'spots' },
      { base: hue(48, 0.76, 0.9), mark: ink, belly: cream, toe: ink, eye: white, kind: 'bands' },
      { base: hue(8, 0.52, 0.5), mark: hue(8, 0.36, 0.3), belly: hue(24, 0.74, 0.8), toe: hue(212, 0.42, 0.34), eye: hue(48, 0.84, 0.95), kind: 'plain' },
      { base: hue(26, 0.52, 0.56), mark: cream, belly: cream, toe: hue(26, 0.42, 0.4), eye: hue(48, 0.84, 0.95), kind: 'stripe' },
      { base: hue(330, 0.66, 0.68), mark: hue(330, 0.46, 0.42), belly: white, toe: hue(330, 0.5, 0.5), eye: hue(48, 0.84, 0.95), kind: 'spots' },
      { base: hue(165, 0.52, 0.56), mark: hue(165, 0.34, 0.3), belly: cream, toe: hue(48, 0.76, 0.86), eye: hue(6, 0.5, 0.86), kind: 'bands' },
    ];
    const size = Math.min(0.58, 0.54 * paneSize);

    /** Falling snow behind a hole in the mist, or behind a clear pane */
    const snow = (x: number, y: number, w: number, h: number, seed: number) => {
      pen.flat(snowSky, x, y, w, h);
      pen.ball(white, x + w * 0.5, y + h * 1.05, w * 0.8, h * 0.22, 0, 0);
      for (let i = 0; i < 11; i++) pen.disc(white, x + ((i * 0.381 + seed) % 1) * w, y + ((i * 0.237 + seed * 3) % 1) * h * 0.86, 0.012 + (i % 3) * 0.006);
    };

    for (let row = Math.floor((-halfY - offY) / down) - 1; (row - 1) * down + offY < halfY; row++) {
      // y is the sill, the arch stands on y - 2 panes
      const y = row * down + offY;
      const shift = offX + wrap(row, 2) * across * 0.5;
      pen.flat(wall, -halfX - 0.1, y - down + 0.1, halfX * 2 + 0.2, down + 0.02);
      for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift < halfX + across; col++) {
        const x = col * across + shift;
        const own = rolls(at(row, col), 24);
        const story = wrap(col + row * 2 + Math.floor(firstStory * 4), 4);
        const key = wrap(col * 5 + row * 7, 420);
        const bay = (c: Ctx) => {
          c.moveTo(x - pane, y);
          c.lineTo(x - pane, y - pane * 2);
          c.arc(x, y - pane * 2, pane, Math.PI, TAU);
          c.lineTo(x + pane, y);
          c.closePath();
        };

        // ── Behind the glass ─────────
        pen.clip(bay, () => {
          pen.flat(air, x - pane, y - pane * 3, pane * 2, pane * 3);
          for (const [i, [dx, high, lean]] of ([[-0.62, 1.05, -0.16], [0.62, 1.12, 0.16], [0, 1.32, 0], [-0.3, 0.76, -0.2], [0.36, 0.72, 0.2]] as const).entries()) {
            const kind = story === 3 && i === 2 ? 2 : (key + i * 2 + Math.floor(firstPlant * 5)) % 5;
            if (i === 2 || own[10 + i] < plantShare) pen.at(x + dx * pane, y + 0.03, high * paneSize * 1.12, (p) => plant(p, kind, greens, key + i), lean + (own[16 + i] - 0.5) * 0.2, i % 2 === 1, 0.013);
          }
          // Panes: clear tints, mist, facets
          for (let k = 0; k < 4; k++) {
            const [px, py] = [x + (k % 2 ? 0 : -pane), y - pane * (k < 2 ? 2 : 1)];
            const sort = story === 0 && k === 1 ? 'mist' : story === 1 && k === 2 ? 'clear' : (['tint', 'mist', 'facet', 'tint', 'mist', 'tint'] as const)[(key + k * 2) % 6];
            if (story === 1 && k === 2) pen.at(px + pane / 2, py + pane * 0.62, size * 0.92, (p) => frogMime(p, from(skins, key + Math.floor(firstSkin * 7)), white, line, hue(4, 0.46, 0.4)), 0.06, false, 0.015);
            if (sort === 'mist') {
              pen.flat(withAlpha(white, night ? 0.36 : 0.62), px, py, pane, pane);
              for (const [dx, long] of [[0.22, 0.3], [0.44, 0.18], [0.82, 0.36]]) pen.limb(withAlpha(air, 0.75), [[px + dx * pane, py], [px + dx * pane, py + long * pane]], [0.007, 0.013], 0);
            } else if (sort === 'facet') {
              const mid: Dot = [px + pane * (0.36 + own[k] * 0.3), py + pane * (0.36 + own[k + 1] * 0.3)];
              const rim: Dot[] = [[px, py], [px + pane * 0.6, py], [px + pane, py + pane * 0.3], [px + pane, py + pane], [px + pane * 0.4, py + pane], [px, py + pane * 0.6]];
              for (const [i, corner] of rim.entries()) {
                pen.facet(withAlpha(i % 2 ? white : hue(200, 0.6, 0.6), [0.42, 0.3, 0.12][i % 3]), mid, corner, rim[(i + 1) % 6]);
                pen.line(withAlpha(white, 0.8), 0.012, mid, corner);
              }
            } else pen.flat(withAlpha([hue(48, 0.8, 0.9), hue(195, 0.7, 0.7), hue(330, 0.74, 0.8)][(key + k) % 3], 0.26), px, py, pane, pane);
            if (sort !== 'mist') pen.facet(withAlpha(white, 0.36), [px + pane * 0.12, py + pane * 0.5], [px + pane * 0.5, py + pane * 0.1], [px + pane * 0.64, py + pane * 0.1], [px + pane * 0.12, py + pane * 0.64]);
          }
          for (let k = 0; k < 4; k++) pen.form(withAlpha([hue(200, 0.7, 0.75), hue(48, 0.8, 0.9), white, hue(165, 0.7, 0.75)][(key + k) % 4], 0.3), (c) => {
            c.moveTo(x, y - pane * 2);
            c.arc(x, y - pane * 2, pane, Math.PI + (k * Math.PI) / 4, Math.PI + ((k + 1) * Math.PI) / 4);
          }, 0);
          if (story === 0) {
            // The wiped hole
            const [hx, hy] = [x + pane * 0.54, y - pane * 1.62];
            const hole: Dot[] = [[-0.2, -0.06], [-0.1, -0.16], [0.07, -0.17], [0.2, -0.08], [0.2, 0.06], [0.08, 0.16], [-0.1, 0.13]].map(([a, b]): Dot => [hx + a * paneSize, hy + b * paneSize]);
            pen.clip((c) => traceSmooth(c, hole), () => snow(hx - 0.25, hy - 0.2, 0.5, 0.4, own[8]));
            pen.stroke(white, 0.018, (c) => traceSmooth(c, hole));
          }
        });

        // ── Iron ─────────
        pen.line(iron, bar * 0.8, [x, y], [x, y - pane * 3]);
        for (const s of [-1, 1]) pen.line(iron, bar * 0.6, [x, y - pane * 2], polar(pane, -Math.PI / 2 + (s * Math.PI) / 4, x, y - pane * 2));
        for (const k of [1, 2]) pen.line(iron, bar * 0.9, [x - pane, y - pane * k], [x + pane, y - pane * k]);
        pen.form(iron, (c) => {
          c.arc(x, y - pane * 2, pane * 0.3, Math.PI, TAU);
          c.closePath();
        }, 0);
        pen.form(hue(46, 0.76, 0.9), (c) => {
          c.arc(x, y - pane * 2 - 0.02, pane * 0.2, Math.PI, TAU);
          c.closePath();
        }, 0);
        pen.stroke(iron, bar * 1.5, bay);
        pen.box(iron, x - pane - 0.07, y - 0.02, pane * 2 + 0.14, 0.08, 0.02);
        // Snow on the arch and a rosette between the arches
        pen.form(white, (c) => {
          c.arc(x, y - pane * 2, pane + 0.035, Math.PI * 1.2, Math.PI * 1.78);
          c.ellipse(x - 0.01, y - pane * 2, pane * 1.02 + 0.03, pane + 0.13, 0, Math.PI * 1.76, Math.PI * 1.22, true);
          c.closePath();
        });
        const [rx, ry] = [x + across / 2, y - pane * 2.72];
        for (let i = 0; i < 6; i++) pen.disc(iron, ...polar(0.07, i * 1.047, rx, ry), 0.042);
        pen.disc(hue(46, 0.76, 0.9), rx, ry, 0.036);
      }

      // ── Frogs in front ─────────
      for (let col = Math.floor((-halfX - shift) / across) - 1; col * across + shift < halfX + across; col++) {
        const x = col * across + shift;
        const own = rolls(at(row, col, 1), 16);
        const story = wrap(col + row * 2 + Math.floor(firstStory * 4), 4);
        const skinAt = (k: number) => from(skins, col * 3 + row * 5 + k * 2 + Math.floor(firstSkin * 7));
        if (story === 3) {
          // The palm knocks
          const [kx, ky] = [x - pane * 0.42, y - pane * 1.42];
          pen.limb(greens.leaf[2], [[x - pane * 0.94, y - 0.02], [x - pane * 0.8, y - pane * 0.7], [kx - 0.03, ky + 0.09]], [0.045, 0.04, 0.032]);
          pen.at(kx, ky, 0.92, (p) => {
            for (const [i, a] of [-1.5, -0.95, -0.4].entries()) p.limb(greens.leaf[i % 2], [[-0.02, 0.08], polar(0.17, a - 0.5, -0.02, 0.06), polar(0.2, a + 0.1, 0, 0.05), polar(0.12, a + 0.55, 0.02, 0.06)], [0.03, 0.05, 0.045, 0.012]);
            p.limb(greens.leaf[1], [[-0.04, 0.1], [-0.17, 0.04], [-0.2, -0.08]], [0.03, 0.045, 0.01]);
          });
          for (const k of [0, 1, 2]) pen.arc(white, 0.022, kx, ky, 0.26 + k * 0.055, -1.05, -0.2);
        }
        for (let k = 0; k < 6; k++) {
          const joke = story === 0 && k === 1;
          if (!joke && (own[k] >= frogs * [0.82, 0.9, 0.9, 0.9, 0.6, 1][k] || (k === 5 && own[4] < frogs * 0.6))) continue;
          if ((story === 1 && k === 2) || (story === 3 && k === 0)) continue;
          const skin = skinAt(k);
          const shut = own[k + 6] < 0.22;
          if (k > 3) {
            // On the bar or on the round window above
            const front = k === 4;
            pen.at(x + (front ? (own[11] < 0.5 ? -0.5 : 0.5) * pane : 0), y - pane * 2 - (front ? 0.02 : pane * 0.28), size * 0.86, (p) => frogFront(p, skin, shut, own[12] < 0.5 ? -1 : 1), 0, false, 0.015);
            continue;
          }
          const [px, py] = [x + (k % 2 ? 0.5 : -0.5) * pane, y - pane * (k < 2 ? 1.47 : 0.5)];
          if (joke) pen.at(px - pane * 0.3, y - pane * 1.26, size * 0.96, (p) => frogBack(p, skin, false, true), 0.1, false, 0.015);
          else if ((k + col + row) % 3 === 0) pen.at(px, py + pane * 0.47, size * 0.98, (p) => frogFront(p, skin, shut, own[12] < 0.5 ? -1 : 1), 0, false, 0.015);
          else pen.at(px, py, size * 0.94, (p) => frogBack(p, skin, shut), (own[k + 9] - 0.5) * (own[k] < 0.16 ? 5 : 1.5), false, 0.015);
        }
      }
    }
    ctx.restore();
  },
};
