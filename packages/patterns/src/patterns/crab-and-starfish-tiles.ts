import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tileSize', label: 'Tile Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crabPlans', label: 'Crab Plans (how many)', min: 2, max: 7, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'starPlans', label: 'Star Plans (how many)', min: 2, max: 7, step: 1, defaultValue: 7 },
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
  /** Darker tones that were mixed already: every rim needs one */
  mixed: Map<string, string>;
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
    mixed: new Map(),
  };
}

function deep({ ink, mixed }: Look, color: string, by = 0.3): string {
  const key = `${color}${by}`;
  const known = mixed.get(key);
  if (known) return known;
  const tone = lerpColor(color, ink, by);
  mixed.set(key, tone);
  return tone;
}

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
  /** A form with a darker crescent on the side away from the light */
  solid(color: string, trace: (ctx: Ctx) => void, dx: number, dy: number, dark = deep(this.look, color, 0.2), rim = this.rim) {
    const { ctx } = this;
    this.form(color, trace, rim);
    if (this.pixel * Math.max(Math.abs(dx), Math.abs(dy)) < 1) return;
    this.clip(trace, () => {
      ctx.beginPath();
      ctx.rect(-50, -50, 100, 100);
      ctx.translate(-dx, -dy);
      trace(ctx);
      ctx.fillStyle = dark;
      ctx.fill('evenodd');
    });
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

/** The plane around the middle of the picture, in drawing units. The caller ends it with `ctx.restore()`. */
function stageOf(ctx: Ctx, options: PatternOptions, look: Look, granularity: number, share: number, smallest: number, rim: number) {
  const { width, height } = options;
  const unit = unitOf(options, granularity, share, smallest);
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { unit, pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

/** At least five tones around one brightness, however poor the palette is */
function paintsOf(look: Look, level: number): string[] {
  const tones = [...new Set(look.brights.map((color) => toned(look, color, level)))];
  if (look.single || tones.length < 3) return [0, 0.16, -0.14, 0.28, -0.22].map((more) => toned(look, look.brights[0], Math.max(0.12, Math.min(0.92, level + more))));
  return tones.length < 5 ? [...tones, ...tones.slice(0, 5 - tones.length).map((color) => toned(look, color, Math.min(0.9, level + 0.2)))] : tones;
}

/** The scattered order of `count` things, so that neighbours differ */
function orderOf(rand: Rand, count: number): number[] {
  const own = forkRand(rand);
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(own() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

// ── The tiling ─────────
// Stars stand on a grid, 2 wide and 1.5 high, with one arm up. Two free lines make both animals:
// ARM runs from the highest tip of a star round its right armpit to the tip of the arm on the right,
// LEG from there round the right leg to the notch at the bottom. The notch meets the tip of the star below.
// Mirror images give the left half, and what is left between four stars is a crab.

const DOWN = 1.5;
const ARM: readonly Dot[] = [[0, -1.05], [0.09, -1], [0.135, -0.88], [0.15, -0.68], [0.2, -0.5], [0.33, -0.42], [0.55, -0.425], [0.8, -0.435], [0.95, -0.41], [1, -0.325]];
const LEG: readonly Dot[] = [[1, -0.325], [0.94, -0.235], [0.78, -0.165], [0.58, -0.105], [0.47, 0], [0.48, 0.15], [0.555, 0.33], [0.625, 0.48], [0.62, 0.59], [0.54, 0.64], [0.43, 0.605], [0.28, 0.535], [0.12, 0.475], [0, 0.45]];

const lineOf = (knots: readonly Dot[], steps: number): Dot[] => sampleLimb(knots.map(([x, y]): Dot => [x, y]), [0], steps).map(([x, y]): Dot => [x, y]);

/** Both outlines from the same two lines, about the middle of each animal */
function outlines(steps: number): { star: Dot[]; crab: Dot[] } {
  const [arm, leg] = [lineOf(ARM, steps), lineOf(LEG, steps)];
  const both = (half: readonly Dot[]) => [...half, ...half.slice(1, -1).map(([x, y]): Dot => [-x, y]).reverse()];
  const star = both([...arm, ...leg.slice(1)]);
  // The right half of a crab: the left arm of the star on the lower right, then the star on the upper right
  const upper = [...arm].reverse().map(([x, y]): Dot => [1 - x, y + DOWN / 2]);
  const lower = [...leg].reverse().map(([x, y]): Dot => [1 - x, y - DOWN / 2]);
  return { star, crab: both([...upper, ...lower.slice(1)]) };
}

const polyOf = (points: readonly Dot[]) => (ctx: Ctx) => {
  points.forEach((point, i) => (i ? ctx.lineTo(...point) : ctx.moveTo(...point)));
  ctx.closePath();
};

interface Coat {
  skin: string;
  dark: string;
  mark: string;
  extra: string;
  line: string;
  white: string;
}

const SHELL: readonly Dot[] = [[0, -0.2], [0.26, -0.18], [0.5, -0.06], [0.6, 0.09], [0.46, 0.24], [0.22, 0.31], [0, 0.325], [-0.22, 0.31], [-0.46, 0.24], [-0.6, 0.09], [-0.5, -0.06], [-0.26, -0.18]];
/** Opens to the right */
const CLAW: readonly Dot[] = [[-0.95, 0.1], [-0.72, -0.7], [0.05, -0.92], [0.75, -0.66], [1.3, -0.1], [0.62, -0.26], [0.12, 0], [0.62, 0.24], [1.25, 0.36], [0.62, 0.82], [-0.3, 0.8]];

/** Seven shells, inside SHELL */
const SHELLS: readonly ((pen: Pen, coat: Coat) => void)[] = [
  (pen, { mark, extra }) => { for (const [x, y, r] of [[0, 0.2, 0.12], [-0.27, 0.05, 0.075], [0.27, 0.05, 0.075], [-0.2, 0.3, 0.06], [0.2, 0.3, 0.06], [0, -0.02, 0.05]]) { pen.disc(mark, x, y, r); pen.disc(extra, x, y, r * 0.5); } },
  (pen, { mark }) => { for (const y of [-0.08, 0.08, 0.24, 0.4]) pen.curve(mark, 0.075, [[-0.6, y - 0.1], [0, y + 0.04], [0.6, y - 0.1]]); },
  (pen, { mark, extra }) => { for (let j = 0; j < 5; j++) for (let i = -3; i <= 3; i++) { const [x, y] = [(i + (j % 2) / 2) * 0.17, 0.42 - j * 0.13]; pen.disc((i + j) % 2 ? mark : extra, x, y, 0.085, 0.095); pen.disc(pen.look.single ? extra : mark, x, y + 0.02, 0.035, 0.045); } },
  (pen, { mark, extra }) => { for (let k = 0; k < 9; k++) pen.facet(k % 2 ? mark : extra, [0, 0.52], polar(1, Math.PI * (1 + k / 9), 0, 0.52), polar(1, Math.PI * (1 + (k + 1) / 9), 0, 0.52)); },
  (pen, { mark, extra }) => { for (const [k, r] of [0.42, 0.31, 0.2, 0.1].entries()) pen.disc(k % 2 ? extra : mark, 0, 0.1, r * 1.05, r); },
  (pen, { mark, extra }) => { for (let j = 0; j < 5; j++) for (let i = -3; i < 3; i++) if ((i + j) % 2 === 0) pen.flat(j % 2 ? extra : mark, i * 0.16, -0.28 + j * 0.16, 0.16, 0.16); },
  (pen, { mark, extra }) => { for (let k = 0; k < 7; k++) { const a = (k / 7) * TAU; pen.disc(mark, ...polar(0.2, a, 0, 0.12), 0.13, 0.075, a); } pen.disc(extra, 0, 0.12, 0.08); },
];

type Face = 'smile' | 'laugh' | 'sleep' | 'worry' | 'side' | 'wink';

function crab(pen: Pen, trace: (c: Ctx) => void, coat: Coat, plan: number, mood: Face, joke: 'ring' | 'side' | 'none') {
  const { skin, dark, mark, line, white } = coat;
  const { look, pixel } = pen;
  // The ground of the tile is the shade under the crab
  pen.form(dark, trace, 0);
  if (pixel < 13) {
    pen.disc(skin, 0, 0.06, 0.58, 0.26);
    for (const s of [-1, 1]) pen.disc(skin, s * 0.3, -0.45, 0.17);
    return;
  }
  for (const s of [-1, 1]) {
    for (const [knee, toe] of [[[0.66, -0.06], [0.9, -0.21]], [[0.7, 0.07], [0.86, 0.02]], [[0.62, 0.22], [0.8, 0.23]]] as const) pen.limb(skin, [[s * 0.44, 0.1], [s * knee[0], knee[1]], [s * toe[0], toe[1]]], [0.055, 0.052, 0.014], 0.022);
    // Both claws go up beside the eyes
    pen.limb(skin, [[s * 0.3, -0.08], [s * 0.35, -0.2], [s * 0.28, -0.34]], [0.06, 0.05, 0.055], 0.024);
    pen.at(s * 0.262, -0.475, 0.235, (p) => {
      p.blob(skin, CLAW, 0.12);
      p.disc(light(look, skin, 0.42), -0.2, -0.5, 0.36, 0.14, -0.2);
      for (const [x, y] of [[-0.4, 0.05], [-0.15, 0.42]]) p.disc(mark, x, y, 0.12);
    }, s * -1.62, s < 0);
  }
  const shell = (c: Ctx) => traceSmooth(c, SHELL);
  pen.form(lerpColor(skin, white, 0.12), shell, 0.026, line);
  pen.clip(shell, () => pen.at(0, 0.02, 0.92, (p) => SHELLS[plan](p, coat)));
  pen.stroke(line, 0.028, shell);
  // Eyes on stalks over the shell, the mouth on its lower edge
  const eye = distinct(white, [look.ink, line], 90);
  for (const s of [-1, 1]) {
    const x = s * 0.085;
    pen.limb(skin, [[x, -0.14], [x, -0.27]], [0.036, 0.036], 0.022);
    pen.ball(white, x, -0.29, 0.082, 0.09, 0, 0.026);
    if (mood === 'sleep' || mood === 'laugh' || (mood === 'wink' && s > 0)) {
      pen.disc(skin, x, -0.29, 0.073, 0.08);
      pen.arc(line, 0.026, x, mood === 'sleep' ? -0.31 : -0.27, 0.042, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    } else pen.disc(eye, x + (mood === 'side' ? 0.03 : 0), -0.285, 0.038, 0.047);
  }
  const snout = (c: Ctx) => c.ellipse(0, 0.12, 0.23, 0.13, 0, 0, TAU);
  pen.form(lerpColor(skin, white, 0.34), snout, 0.024, line);
  const mouth = mood === 'side' ? 0.05 : 0;
  if (mood === 'worry') pen.arc(line, 0.026, mouth, 0.2, 0.06, Math.PI * 1.15, Math.PI * 1.85);
  else pen.arc(line, 0.03, mouth, 0.08, 0.09, Math.PI * 0.12, Math.PI * 0.88);
  for (const s of [-1, 1]) pen.disc(lerpColor(skin, look.single ? line : near(look, 6, 0.5), 0.4), s * 0.155, 0.11, 0.034, 0.026);
  if (joke === 'ring') {
    // The question was asked last night
    pen.stroke(line, 0.075, (c) => c.ellipse(0.32, -0.27, 0.1, 0.045, -0.25, 0, TAU));
    pen.stroke(near(look, 46, 0.76), 0.045, (c) => c.ellipse(0.32, -0.27, 0.1, 0.045, -0.25, 0, TAU));
    pen.poly(white, [[0.41, -0.3], [0.5, -0.34], [0.55, -0.26], [0.51, -0.18], [0.42, -0.2]], 0.024);
  } else if (joke === 'side') for (const [y, x, w] of [[-0.72, -0.2, 0.18], [-0.6, -0.12, 0.16]]) pen.line(white, 0.03, [x, y], [x + w, y]);
}

/** The middle lines of the five arms, from the heart outwards */
const RAYS: readonly (readonly [Dot, Dot])[] = [[[0, -0.3], [0, -0.94]], [[0.24, -0.24], [0.88, -0.32]], [[-0.24, -0.24], [-0.88, -0.32]], [[0.2, 0.12], [0.49, 0.6]], [[-0.2, 0.12], [-0.49, 0.6]]];

const STARS: readonly ((pen: Pen, coat: Coat) => void)[] = [
  (pen, { mark }) => { for (const [a, b] of RAYS) for (const t of [0, 0.25, 0.5, 0.75, 0.96]) pen.disc(mark, ...between(a, b, t), 0.056 - t * 0.022); },
  (pen, { mark }) => { for (const [a, b] of RAYS) for (const t of [0.12, 0.38, 0.64, 0.9]) { const [x, y] = between(a, b, t); const n = Math.atan2(b[1] - a[1], b[0] - a[0]) + Math.PI / 2; pen.line(mark, 0.07, polar(0.3, n, x, y), polar(-0.3, n, x, y)); } },
  (pen, { mark, extra }) => { for (const [a, b] of RAYS) { pen.limb(mark, [between([0, -0.1], a, 0.4), between(a, b, 0.96)], [0.085, 0.025], 0); pen.line(extra, 0.026, a, between(a, b, 0.8)); } },
  (pen, { mark, extra }) => { for (const [a, b] of RAYS) for (const [k, t] of [0.05, 0.42, 0.78].entries()) pen.at(...between(a, b, t), 0.085 - k * 0.012, (p) => p.poly(k % 2 ? extra : mark, [[1, 0], [0, 1.2], [-1, 0], [0, -1.2]], 0)); },
  (pen, { mark, extra }) => { for (const [a, b] of RAYS) { pen.disc(mark, ...b, 0.2); pen.disc(extra, ...between(a, b, 0.42), 0.036); pen.disc(extra, ...between(a, b, 0.12), 0.045); } },
  (pen, { mark }) => { for (const [a, b] of RAYS) { const n = Math.atan2(b[1] - a[1], b[0] - a[0]); for (const t of [0.05, 0.32, 0.6, 0.86]) { const [x, y] = between(a, b, t); pen.line(mark, 0.04, polar(0.11, n + 2.3, x, y), [x, y], polar(0.11, n - 2.3, x, y)); } } },
  (pen, { mark, extra }) => { for (const [a, b] of RAYS) for (const t of [0.1, 0.5, 0.86]) { const [x, y] = between(a, b, t); pen.stroke(mark, 0.03, (c) => c.arc(x, y, 0.062 - t * 0.02, 0, TAU)); if (t < 0.6) pen.disc(extra, x, y, 0.024); } },
];

function star(pen: Pen, trace: (c: Ctx) => void, coat: Coat, plan: number, mood: Face, nervous: boolean) {
  const { skin, dark, mark, line, white } = coat;
  const { look, pixel } = pen;
  pen.form(skin, trace, 0);
  if (pixel < 13) return pen.disc(mark, 0, 0.1, 0.2);
  pen.clip(trace, () => {
    // Shade on the lower side of the arms
    pen.stroke(dark, 0.1, (c) => trace(c));
    STARS[plan](pen, coat);
  });
  pen.ball(lerpColor(skin, white, 0.28), 0, -0.05, 0.225, 0.2, 0, 0);
  const tone = distinct(lerpColor(skin, white, 0.28), [line, white], 90);
  for (const s of [-1, 1]) {
    const x = s * 0.085 + (mood === 'side' ? 0.02 : 0);
    if (mood === 'sleep' || mood === 'laugh' || (mood === 'wink' && s < 0)) pen.arc(tone, 0.026, x, mood === 'sleep' ? -0.11 : -0.08, 0.04, mood === 'sleep' ? 0.1 : Math.PI + 0.1, mood === 'sleep' ? Math.PI - 0.1 : TAU - 0.1);
    else pen.disc(tone, x, -0.095, 0.03, nervous ? 0.05 : 0.038);
    pen.disc(lerpColor(skin, look.single ? line : near(look, 6, 0.5), 0.4), s * 0.15, -0.025, 0.035, 0.024);
  }
  if (nervous) {
    pen.curve(tone, 0.024, [[-0.075, 0.025], [-0.035, 0.005], [0, 0.03], [0.035, 0.005], [0.075, 0.025]]);
    // The sixth arm, and cold sweat
    pen.limb(skin, [[0, 0.2], [-0.02, 0.3], [0.025, 0.4]], [0.105, 0.085, 0.045], 0.03);
    for (const y of [0.24, 0.33]) pen.disc(mark, 0, y, 0.026);
    for (const [x, y] of [[-0.24, -0.22], [0.23, -0.26], [-0.32, -0.12]]) pen.form(white, (c) => {
      c.moveTo(x, y - 0.07);
      c.quadraticCurveTo(x + 0.05, y + 0.02, x, y + 0.035);
      c.quadraticCurveTo(x - 0.05, y + 0.02, x, y - 0.07);
    }, 0.018, line);
  } else pen.arc(tone, 0.026, 0, -0.05, 0.06, Math.PI * 0.12, Math.PI * 0.88);
}

const MOODS: readonly Face[] = ['smile', 'laugh', 'smile', 'side', 'wink', 'sleep', 'smile', 'laugh'];

// scheme-mode: semantic — crabs take one half of the foregrounds, stars the other, contours the dark end
export const crabAndStarfishTiles: PatternGenerator = {
  name: 'crab-and-starfish-tiles',
  displayName: 'Crab and Starfish Tiles',
  description:
    'Crabs and starfish hold hands without a gap all the way to the horizon. One star has an arm too many and is nervous, one crab wears a ring, and one wants to go sideways, so all have to come along.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const crabPlans = Math.round(getParam(options, paramDefs, 'crabPlans'));
    const starPlans = Math.round(getParam(options, paramDefs, 'starPlans'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const { pen, halfX, halfY } = stageOf(ctx, options, look, getParam(options, paramDefs, 'granularity'), 0.262 * tileSize, 40 * tileSize, 0.026);
    const [slideX, slideY, firstJoke, firstCrab, firstStar, split] = rolls(forkRand(rand), 6);
    const tileAt = forkPlaces(rand);
    const [shells, skins] = [orderOf(rand, SHELLS.length), orderOf(rand, STARS.length)];

    const line = lerpColor(ink, near(look, 230, 0.16), 0.15);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.35);
    const tones = paintsOf(look, 0.56);
    // Neighbours are always a crab and a star, so two sets of tones keep every edge clear
    const turned = tones.map((_, i) => tones[wrap(i + Math.floor(split * tones.length), tones.length)]);
    const half = Math.ceil(turned.length / 2);
    const crabTones = single ? [0.5, 0.42, 0.56].map((level) => toned(look, tones[0], level)) : turned.slice(0, half).flatMap((color) => [toned(look, color, 0.58), toned(look, color, 0.46)]);
    const starTones = single ? [0.8, 0.88, 0.72].map((level) => toned(look, tones[0], level)) : turned.slice(half).flatMap((color) => [toned(look, color, 0.76), toned(look, color, 0.66)]).concat(lerpColor(pale, near(look, 44, 0.8), 0.45));
    const coatOf = (skin: string, seed: number, others: readonly string[], shade: number): Coat => {
      const mark = distinct(skin, [others[wrap(Math.floor(seed * 97), others.length)], ...others, white, line], 110);
      return { skin, dark: lerpColor(skin, line, shade), mark, extra: distinct(mark, [white, line], 90), line, white };
    };

    const wide = 1.07;
    const { star: starLine, crab: crabLine } = outlines(pen.pixel > 90 ? 8 : pen.pixel > 40 ? 5 : 3);
    const widen = (points: readonly Dot[]) => polyOf(points.map(([x, y]): Dot => [x * wide, y]));
    const [starTrace, crabTrace] = [widen(starLine), widen(crabLine)];
    const [offX, offY] = [(slideX - 0.5) * 2 * wide, (slideY - 0.5) * DOWN];
    const [col0, col1] = [Math.floor((-halfX - offX) / (2 * wide)) - 1, Math.ceil((halfX - offX) / (2 * wide)) + 1];
    const [row0, row1] = [Math.floor((-halfY - offY) / DOWN) - 1, Math.ceil((halfY - offY) / DOWN) + 1];

    for (let row = row0; row <= row1; row++) for (let col = col0; col <= col1; col++) {
      const own = rolls(tileAt(row, col), 6);
      const story = wrap(col + row * 3 + Math.floor(firstJoke * 8), 8);
      const [x, y] = [offX + col * 2 * wide, offY + row * DOWN];
      if (Math.abs(x) < halfX + wide && Math.abs(y) < halfY + 1.1) {
        const skin = starTones[wrap(col * 2 + row * 3 + Math.floor(firstStar * 9), starTones.length)];
        const plan = skins[wrap(col + row * 2 + Math.floor(firstStar * 7), starPlans)];
        pen.at(x, y, 1, (p) => star(p, starTrace, coatOf(skin, own[0], crabTones, 0.26), plan, pick(MOODS, own[1]), story === 5));
      }
      const [cx, cy] = [x + wide, y + DOWN / 2];
      if (Math.abs(cx) < halfX + wide && Math.abs(cy) < halfY + 1.1) {
        const skin = crabTones[wrap(col * 3 + row * 2 + Math.floor(firstCrab * 9), crabTones.length)];
        const plan = shells[wrap(col * 2 + row + Math.floor(firstCrab * 7), crabPlans)];
        const joke = story === 2 ? 'ring' : story === 6 ? 'side' : 'none';
        pen.at(cx, cy, 1, (p) => crab(p, crabTrace, coatOf(skin, own[2], starTones, 0.52), plan, joke === 'side' ? 'side' : joke === 'ring' ? 'laugh' : pick(MOODS, own[3]), joke), 0, joke === 'none' && own[4] < 0.5);
      }
    }
    // One bold contour for both animals
    const seam = Math.max(0.05, 1.5 / pen.pixel);
    for (let row = row0; row <= row1; row++) for (let col = col0; col <= col1; col++) {
      const [x, y] = [offX + col * 2 * wide, offY + row * DOWN];
      if (Math.abs(x) > halfX + wide || Math.abs(y) > halfY + 1.1) continue;
      ctx.save();
      ctx.translate(x, y);
      pen.stroke(line, seam, starTrace);
      ctx.restore();
    }
    ctx.restore();
  },
};
