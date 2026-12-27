import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'buttonSize', label: 'Button Size', min: 0.8, max: 1.12, step: 0.04, defaultValue: 1 },
  { type: 'slider', key: 'faceKinds', label: 'Face Kinds', min: 2, max: 10, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'fingers', label: 'Fingers', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.8 }),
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

// ── Stage ─────────

interface Stage {
  pen: Pen;
  look: Look;
  /** Half of the picture, in drawing units */
  halfX: number;
  halfY: number;
  /** Line colour with a little of the palette */
  line: string;
  /** Strong colours at one brightness, for clothes and things */
  paints: string[];
}

/** Moves the origin to the middle of the picture and scales to drawing units. The pattern calls `ctx.restore()`. */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): Stage {
  const { width, height } = options;
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  const colors = look.single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
  return {
    pen: new Pen(ctx, look, unit, rim),
    look,
    halfX: width / 2 / unit,
    halfY: height / 2 / unit,
    line: lerpColor(look.ink, colors[0], 0.06),
    paints: colors.map((color) => toned(look, color, look.night ? 0.6 : 0.52)),
  };
}

// ── Animals on four legs. They look to the right and stand on y = 0; the back is about 0.5 high. ─────────

interface Beast {
  kind: 'dog' | 'cat' | 'cow' | 'sheep' | 'goat' | 'horse' | 'pig';
  coat: string;
  mark: string;
  belly: string;
  /** Ears, muzzle, hooves */
  dark: string;
  patches?: boolean;
}

type BeastPose = 'stand' | 'walk' | 'run' | 'sit' | 'lie';

function beastHead(pen: Pen, { kind, coat, mark, belly, dark, patches }: Beast, mood: 'calm' | 'happy' | 'sleep') {
  const { look } = pen;
  const eyeOn = (base: string) => distinct(base, [look.ink, look.pale], 90);
  if (kind === 'cat') {
    for (const [x, c] of [[-0.6, patches ? mark : coat], [0.55, coat]] as const) pen.poly(c, [[x - 0.4, -0.42], [x + (x < 0 ? -0.12 : 0.14), -1.32], [x + 0.42, -0.62]]);
    pen.ball(coat, 0, 0, 1.04, 0.86);
    if (patches) pen.clip((c) => c.ellipse(0, 0, 1.02, 0.84, 0, 0, TAU), () => pen.disc(mark, -0.62, -0.5, 0.6, 0.6));
    pen.disc(belly, 0.16, 0.34, 0.46, 0.34);
    for (const x of [-0.26, 0.6]) {
      if (mood === 'calm') pen.disc(eyeOn(coat), x, -0.08, 0.13, 0.19);
      else pen.arc(eyeOn(coat), 0.1, x, mood === 'happy' ? 0.04 : -0.12, 0.18, mood === 'happy' ? Math.PI * 1.1 : 0.1 * Math.PI, mood === 'happy' ? Math.PI * 1.9 : 0.9 * Math.PI);
    }
    pen.disc(dark, 0.18, 0.16, 0.12, 0.09);
    pen.curve(eyeOn(belly), 0.07, [[-0.06, 0.32], [0.06, 0.42], [0.18, 0.26], [0.3, 0.42], [0.42, 0.32]]);
    for (const s of [-1, 1]) for (const k of [0, 1]) pen.line(eyeOn(coat), 0.04, [0.16 + s * 0.55, 0.3 + k * 0.14], [0.16 + s * 1.15, 0.2 + k * 0.28]);
    return;
  }
  const shape: Record<Exclude<Beast['kind'], 'cat'>, { skull: Dot[]; ear: Dot[]; nose: Dot; eye: Dot }> = {
    dog: { skull: [[-0.7, -0.3], [-0.2, -0.86], [0.45, -0.66], [0.75, -0.2], [1.5, -0.08], [1.62, 0.3], [1.1, 0.56], [0.2, 0.62], [-0.55, 0.42]], ear: [[-0.42, -0.62], [-0.1, -0.5], [-0.12, 0.3], [-0.5, 0.62], [-0.86, 0.2], [-0.76, -0.34]], nose: [1.54, -0.02], eye: [0.46, -0.2] },
    cow: { skull: [[-0.62, -0.42], [0, -0.78], [0.62, -0.56], [1.2, 0.1], [1.56, 0.44], [1.4, 0.92], [0.92, 0.92], [0.2, 0.5], [-0.5, 0.3]], ear: [[-0.3, -0.5], [-0.8, -0.86], [-1.24, -0.62], [-0.86, -0.22]], nose: [1.36, 0.5], eye: [0.5, -0.12] },
    sheep: { skull: [[-0.4, -0.4], [0.2, -0.62], [0.72, -0.34], [1.16, 0.22], [1.2, 0.62], [0.74, 0.76], [0, 0.44]], ear: [[0, -0.36], [-0.5, -0.3], [-0.86, 0.04], [-0.4, 0.08]], nose: [1.1, 0.34], eye: [0.5, -0.08] },
    goat: { skull: [[-0.44, -0.4], [0.1, -0.7], [0.62, -0.42], [1.24, 0.26], [1.22, 0.66], [0.7, 0.7], [0, 0.42]], ear: [[-0.1, -0.4], [-0.66, -0.36], [-0.98, 0.02], [-0.4, 0.04]], nose: [1.2, 0.36], eye: [0.44, -0.12] },
    horse: { skull: [[-0.6, -0.3], [-0.1, -0.7], [0.5, -0.5], [1.3, 0.3], [1.6, 0.74], [1.3, 1.06], [0.86, 0.94], [0.2, 0.52], [-0.5, 0.4]], ear: [[-0.3, -0.5], [-0.34, -1.2], [0.1, -0.64]], nose: [1.42, 0.66], eye: [0.38, -0.14] },
    pig: { skull: [[-0.7, -0.4], [0, -0.8], [0.6, -0.5], [1.1, -0.2], [1.36, 0], [1.34, 0.42], [1, 0.52], [0.2, 0.66], [-0.6, 0.4]], ear: [[-0.3, -0.7], [0.1, -1.1], [0.36, -0.36], [-0.1, -0.3]], nose: [1.3, 0.12], eye: [0.42, -0.2] },
  };
  const { skull, ear, nose, eye } = shape[kind];
  if (kind === 'cow' || kind === 'goat') for (const s of kind === 'cow' ? [0, 1] : [0]) pen.limb(lerpColor(look.pale, dark, 0.25), kind === 'cow' ? [[-0.2 + s * 0.36, -0.62], [-0.34 + s * 0.6, -1], [-0.1 + s * 0.34, -1.26]] : [[0, -0.6], [-0.3, -1.1], [-0.8, -1.3]], [0.15, 0.12, 0.04]);
  if (kind === 'pig') pen.blob(coat, ear);
  pen.blob(coat, skull);
  if (patches) pen.clip((c) => traceSmooth(c, skull), () => pen.disc(mark, -0.1, -0.3, 0.62, 0.7, 0.4));
  if (kind === 'cow' || kind === 'dog' || kind === 'horse' || kind === 'pig') pen.clip((c) => traceSmooth(c, skull), () => pen.disc(kind === 'pig' ? mark : belly, nose[0], nose[1] + 0.24, kind === 'pig' ? 0.26 : 0.56, 0.5));
  if (kind === 'sheep') for (const [x, y, r] of [[-0.3, -0.5, 0.36], [0.12, -0.7, 0.32], [-0.5, -0.1, 0.34]]) pen.ball(belly, x, y, r);
  if (kind !== 'pig') pen.blob(kind === 'dog' || kind === 'sheep' ? dark : coat, ear);
  if (kind === 'dog') pen.disc(look.ink, nose[0], nose[1], 0.2, 0.16);
  else pen.disc(lerpColor(dark, look.ink, 0.5), nose[0] - 0.1, nose[1], 0.09, 0.07);
  const face = eyeOn(patches && kind === 'cow' ? mark : coat);
  if (mood === 'calm') pen.disc(face, eye[0], eye[1], 0.12, 0.16);
  else pen.arc(face, 0.1, eye[0], eye[1] + (mood === 'happy' ? 0.08 : -0.06), 0.17, mood === 'happy' ? Math.PI * 1.1 : 0.1 * Math.PI, mood === 'happy' ? Math.PI * 1.9 : 0.9 * Math.PI);
  if (kind === 'dog') pen.curve(look.ink, 0.07, [[1.42, 0.26], [1.1, 0.36], [0.82, 0.26]]);
  if (kind === 'goat') pen.limb(belly, [[0.86, 0.7], [0.8, 1.2]], [0.16, 0.03]);
}

function drawBeast(pen: Pen, beast: Beast, pose: BeastPose, mood: 'calm' | 'happy' | 'sleep' = 'calm') {
  const { kind, coat, mark, belly, dark, patches } = beast;
  const heavy = kind === 'cow' || kind === 'horse' || kind === 'pig';
  const hoof = kind === 'cat' || kind === 'dog' ? belly : dark;
  const far = deep(pen.look, coat, 0.18);
  const thick = heavy ? 0.055 : 0.042;
  const leg = (color: string, points: readonly Dot[]) => {
    pen.limb(color, points, points.map((_, i) => thick * (i ? 0.82 : 1.5)));
    const [x, y] = points[points.length - 1];
    pen.ball(hoof, x + 0.018, y - 0.004, thick * 1.05, thick * 0.72);
  };
  const tail = (points: readonly Dot[]) => {
    if (kind === 'horse') pen.limb(mark, points, [0.04, 0.07, 0.05, 0.02]);
    else pen.limb(coat, points, kind === 'cat' ? [0.034, 0.034, 0.034, 0.026] : [0.03, 0.024, 0.018, kind === 'cow' ? 0.034 : 0.02]);
  };
  const head = (x: number, y: number, size: number, turn = 0) => pen.at(x, y, size, (h) => beastHead(h, beast, mood), turn, false, 0.1);
  const size = kind === 'cat' ? 0.15 : kind === 'cow' ? 0.15 : kind === 'horse' ? 0.15 : 0.145;
  const marks = (trace: (c: Ctx) => void) => {
    pen.clip(trace, () => {
      if (kind !== 'sheep') pen.disc(belly, 0, -0.16, 0.3, 0.08);
      if (patches) for (const [x, y, rx, ry] of [[-0.2, -0.46, 0.13, 0.1], [0.14, -0.36, 0.1, 0.12], [-0.04, -0.2, 0.08, 0.06]]) pen.disc(mark, x, y, rx, ry, 0.3);
    });
  };
  const wool = (points: readonly Dot[]) => {
    for (const [x, y] of points) pen.ball(belly, x, y, 0.1);
    for (const [x, y] of points) pen.disc(belly, x, y, 0.088);
  };
  if (pose === 'sit') {
    tail(kind === 'cat' ? [[-0.2, -0.06], [-0.36, -0.03], [-0.42, -0.16], [-0.34, -0.3]] : [[-0.2, -0.06], [-0.32, -0.1], [-0.38, -0.2], [-0.4, -0.28]]);
    leg(far, [[0.12, -0.4], [0.17, -0.2], [0.17, -0.03]]);
    const body: Dot[] = [[0.06, -0.62], [0.2, -0.5], [0.18, -0.24], [0.12, -0.02], [-0.18, 0], [-0.29, -0.12], [-0.2, -0.36], [-0.08, -0.56]];
    pen.blob(coat, body);
    marks((c) => traceSmooth(c, body));
    pen.curve(deep(pen.look, coat, 0.5), 0.014, [[-0.16, -0.24], [0, -0.2], [0.04, -0.04]]);
    leg(coat, [[0.1, -0.42], [0.1, -0.2], [0.09, -0.03]]);
    head(0.1, -0.7, size * 1.1);
    return;
  }
  if (pose === 'lie') {
    tail([[-0.34, -0.1], [-0.48, -0.05], [-0.58, -0.08], [-0.62, -0.16]]);
    const body: Dot[] = [[-0.38, -0.05], [-0.36, -0.2], [-0.12, -0.3], [0.2, -0.27], [0.36, -0.14], [0.34, 0], [-0.3, 0]];
    pen.blob(coat, body);
    if (kind === 'sheep') wool([[-0.28, -0.14], [-0.12, -0.24], [0.06, -0.26], [0.2, -0.18], [0, -0.12], [-0.14, -0.1]]);
    pen.clip((c) => traceSmooth(c, body), () => {
      if (patches) pen.disc(mark, -0.1, -0.24, 0.12, 0.08);
    });
    leg(coat, [[0.2, -0.06], [0.42, -0.03]]);
    head(0.36, mood === 'sleep' ? -0.14 : -0.32, size, mood === 'sleep' ? 0.2 : 0);
    return;
  }
  const strides: Record<'stand' | 'walk' | 'run', readonly (readonly Dot[])[]> = {
    stand: [[[-0.2, -0.26], [-0.18, -0.02]], [[0.24, -0.26], [0.26, -0.02]], [[-0.28, -0.3], [-0.29, 0]], [[0.18, -0.28], [0.17, 0]]],
    walk: [[[-0.2, -0.26], [-0.14, -0.12], [-0.08, -0.02]], [[0.22, -0.26], [0.32, -0.14], [0.36, -0.03]], [[-0.27, -0.3], [-0.31, -0.14], [-0.38, 0]], [[0.18, -0.28], [0.14, -0.14], [0.08, 0]]],
    run: [[[-0.24, -0.3], [-0.38, -0.2], [-0.52, -0.16]], [[0.24, -0.28], [0.4, -0.24], [0.54, -0.2]], [[-0.28, -0.3], [-0.36, -0.14], [-0.5, -0.06]], [[0.22, -0.28], [0.36, -0.16], [0.5, -0.08]]],
  };
  const [a, b, c1, d] = strides[pose];
  leg(far, a);
  leg(far, b);
  tail(kind === 'cat' ? [[-0.32, -0.42], [-0.46, -0.48], [-0.5, -0.64], [-0.44, -0.76]] : kind === 'dog' ? [[-0.32, -0.44], [-0.42, -0.5], [-0.48, -0.6], [-0.47, -0.7]] : [[-0.34, -0.46], [-0.42, -0.4], [-0.43, -0.28], [-0.42, -0.16]]);
  const body: Dot[] = kind === 'pig' || kind === 'cow' ? [[-0.36, -0.42], [-0.2, -0.54], [0.12, -0.52], [0.34, -0.5], [0.36, -0.3], [0.2, -0.17], [-0.16, -0.16], [-0.34, -0.24]] : [[-0.34, -0.4], [-0.2, -0.51], [0.1, -0.48], [0.32, -0.52], [0.34, -0.32], [0.2, -0.21], [-0.14, -0.23], [-0.32, -0.26]];
  if (kind === 'horse' || kind === 'goat') pen.limb(coat, [[0.24, -0.42], [0.36, -0.6], [0.42, -0.76]], [0.12, 0.09, 0.07]);
  pen.blob(coat, body);
  marks((c) => traceSmooth(c, body));
  if (kind === 'sheep') wool([[-0.28, -0.32], [-0.26, -0.44], [-0.12, -0.52], [0.04, -0.52], [0.2, -0.5], [0.28, -0.38], [0.18, -0.26], [0.02, -0.23], [-0.14, -0.24], [-0.02, -0.38], [0.12, -0.38], [-0.14, -0.38]]);
  leg(coat, c1);
  leg(coat, d);
  if (kind === 'horse') {
    pen.limb(mark, [[0.36, -0.88], [0.26, -0.7], [0.2, -0.52]], [0.04, 0.05, 0.02]);
    head(0.45, -0.82, size, 0.1);
  } else if (kind === 'goat') head(0.43, -0.82, size * 0.9);
  else head(0.4, kind === 'cat' ? -0.6 : -0.58, size);
}

// ── Poses for people ─────────

const starAt = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) {
    const [a, b] = polar(i % 2 ? r * inner : r, (i / points) * Math.PI + turn, x, y);
    if (i) c.lineTo(a, b);
    else c.moveTo(a, b);
  }
  c.closePath();
};

/** Rolls through a list so that neighbours differ */
const cycle = <T,>(list: readonly T[], serial: number, first: number): T => list[wrap(serial + Math.floor(first * list.length), list.length)];

// ── Cats ─────────

interface Coat {
  base: string;
  mark: string;
  second: string;
  belly: string;
  eye: string;
  kind: 'tabby' | 'plain' | 'bib' | 'patches' | 'mask' | 'spots' | 'cap';
}

// ── Coats of cats ─────────

/** Ten different cats */
function catCoats(look: Look): Coat[] {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const white = lerpColor(pale, '#ffffff', single ? 0 : 0.5);
  const cream = single ? by(0.86) : lerpColor(near(look, 40, 0.84), white, 0.4);
  const [ginger, grey, brown] = single ? [by(0.66), by(0.46), by(0.3)] : [near(look, 26, 0.6), by(0.52), near(look, 22, 0.36)];
  const [lime, sky] = single ? [white, by(0.75)] : [near(look, 70, 0.72), near(look, 195, 0.74)];
  return [
    { base: ginger, mark: lerpColor(ginger, ink, 0.34), second: white, belly: cream, eye: lime, kind: 'tabby' },
    { base: lerpColor(ink, brown, 0.3), mark: ink, second: grey, belly: white, eye: lime, kind: 'bib' },
    { base: white, mark: lerpColor(ink, brown, 0.35), second: ginger, belly: white, eye: sky, kind: 'patches' },
    { base: grey, mark: lerpColor(grey, ink, 0.4), second: white, belly: lerpColor(grey, white, 0.55), eye: lime, kind: 'plain' },
    { base: cream, mark: brown, second: brown, belly: cream, eye: sky, kind: 'mask' },
    { base: lerpColor(ginger, cream, 0.5), mark: brown, second: brown, belly: cream, eye: sky, kind: 'spots' },
    { base: white, mark: ginger, second: ginger, belly: white, eye: sky, kind: 'cap' },
    { base: brown, mark: lerpColor(brown, ink, 0.45), second: cream, belly: lerpColor(brown, cream, 0.55), eye: lime, kind: 'tabby' },
  ];
}

/** A coat that can be seen in front of a wall */
const distinctCoat = (coats: readonly Coat[], roll: number, behind: string): Coat => {
  const shown = coats.filter(({ base }) => contrastRatio(base, behind) >= 1.5);
  return pick(shown.length > 0 ? shown : coats, roll);
};

// ── Tones of things ─────────

interface Tones {
  by: (level: number) => string;
  white: string;
  gold: string;
  wood: string;
  leaf: string;
  sea: string;
  red: string;
  pink: string;
  sand: string;
  earth: string;
  /** The darkest blue, for nights and holes */
  deep: string;
}

/** What wood, leaves and water look like in this palette */
function tonesOf(look: Look): Tones {
  const { ink, pale, single } = look;
  const by = (level: number) => lerpColor(ink, pale, level);
  const tone = (hue: number, level: number, plain = level) => (single ? by(plain) : near(look, hue, level));
  return {
    by,
    white: lerpColor(pale, '#ffffff', single ? 0 : 0.5),
    gold: tone(46, 0.72, 0.8),
    wood: tone(26, 0.44, 0.42),
    leaf: tone(140, 0.44, 0.5),
    sea: tone(205, 0.46, 0.4),
    red: tone(8, 0.5, 0.56),
    pink: tone(350, 0.72, 0.76),
    sand: tone(42, 0.84, 0.88),
    earth: tone(22, 0.3, 0.3),
    deep: single ? by(0.12) : lerpColor(near(look, 235, 0.22), ink, 0.3),
  };
}

/** The whole numbers whose places, `step` apart and moved by `off`, can show in the picture */
function places(half: number, off: number, step: number, margin = 0): number[] {
  const from = Math.ceil((-half - margin - off) / step);
  const to = Math.floor((half + margin - off) / step);
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
}

// ── Singing faces, on a button with a radius of one ─────────

interface Voice {
  dark: string;
  tongue: string;
  teeth: string;
  cheek: string;
  kind: number;
  offended: boolean;
}

function songFace(pen: Pen, { dark, tongue, teeth, cheek, kind, offended }: Voice) {
  const eyes = (style: 'dot' | 'shut' | 'round' | 'up' | 'low', gap = 0.36, y = -0.24) => {
    for (const s of [-1, 1]) {
      if (style === 'shut') pen.arc(dark, 0.085, s * gap, y + 0.06, 0.14, Math.PI * 1.1, Math.PI * 1.9);
      else if (style === 'low') pen.arc(dark, 0.085, s * gap, y - 0.08, 0.14, Math.PI * 0.1, Math.PI * 0.9);
      else if (style === 'dot') pen.disc(dark, s * gap, y, 0.095, 0.13);
      else {
        pen.disc(teeth, s * gap, y, 0.19, 0.21);
        pen.disc(dark, s * gap, y + (style === 'up' ? -0.08 : 0), 0.095, 0.11);
      }
    }
  };
  const brows = (tilt: number, y = -0.52) => {
    for (const s of [-1, 1]) pen.line(dark, 0.075, [s * 0.22, y - tilt], [s * 0.5, y + tilt]);
  };
  const hole = (x: number, y: number, rx: number, ry: number, lick = true) => {
    pen.disc(dark, x, y, rx, ry);
    if (lick) pen.clip((c) => c.ellipse(x, y, rx, ry, 0, 0, TAU), () => pen.disc(tongue, x, y + ry * 0.85, rx * 0.8, ry * 0.55));
  };
  if (offended) {
    // The one that nobody presses
    for (const s of [-1, 1]) pen.disc(cheek, s * 0.56, 0.2, 0.24, 0.2);
    eyes('low', 0.34, -0.12);
    brows(-0.09, -0.4);
    pen.arc(dark, 0.09, 0, 0.56, 0.2, Math.PI * 1.15, Math.PI * 1.85);
    return;
  }
  for (const s of [-1, 1]) pen.disc(cheek, s * 0.62, 0.12, 0.16, 0.12);
  if (kind === 0) {
    eyes('shut');
    hole(0, 0.3, 0.32, 0.38);
  } else if (kind === 1) {
    // The bass: a very wide mouth and two chins
    eyes('low', 0.34, -0.3);
    for (const s of [-1, 1]) pen.line(dark, 0.13, [s * 0.18, -0.58], [s * 0.52, -0.5]);
    hole(0, 0.24, 0.56, 0.3);
    pen.arc(dark, 0.05, 0, 0.44, 0.34, 0.25 * Math.PI, 0.75 * Math.PI);
  } else if (kind === 2) {
    eyes('up');
    brows(0.03, -0.6);
    hole(0, 0.34, 0.15, 0.2, false);
  } else if (kind === 3) {
    eyes('dot');
    pen.form(dark, (c) => {
      c.moveTo(-0.5, 0.08);
      c.lineTo(0.5, 0.08);
      c.quadraticCurveTo(0.42, 0.66, 0, 0.68);
      c.quadraticCurveTo(-0.42, 0.66, -0.5, 0.08);
    }, 0);
    pen.flat(teeth, -0.38, 0.08, 0.76, 0.12);
    pen.disc(tongue, 0, 0.55, 0.24, 0.1);
  } else if (kind === 4) {
    eyes('shut', 0.38);
    pen.form(dark, (c) => {
      c.moveTo(0, 0.02);
      c.quadraticCurveTo(0.36, 0.3, 0.24, 0.62);
      c.quadraticCurveTo(0, 0.74, -0.24, 0.62);
      c.quadraticCurveTo(-0.36, 0.3, 0, 0.02);
    }, 0);
    pen.disc(tongue, 0, 0.55, 0.15, 0.09);
  } else if (kind === 5) {
    eyes('round');
    hole(0.24, 0.32, 0.2, 0.24);
  } else if (kind === 6) {
    // Sings with a moustache
    eyes('dot', 0.34);
    brows(0.05);
    hole(0, 0.44, 0.24, 0.2);
    for (const s of [-1, 1]) pen.limb(dark, [[0, 0.14], [s * 0.3, 0.12], [s * 0.54, 0]], [0.09, 0.08, 0.02], 0);
  } else if (kind === 7) {
    eyes('shut', 0.36, -0.2);
    pen.form(dark, (c) => {
      c.moveTo(-0.5, 0.14);
      c.quadraticCurveTo(-0.24, 0.02, 0, 0.16);
      c.quadraticCurveTo(0.24, 0.02, 0.5, 0.14);
      c.quadraticCurveTo(0.24, 0.62, 0, 0.44);
      c.quadraticCurveTo(-0.24, 0.62, -0.5, 0.14);
    }, 0);
  } else if (kind === 8) {
    // Reads the notes through glasses
    for (const s of [-1, 1]) pen.stroke(dark, 0.07, (c) => c.arc(s * 0.32, -0.2, 0.25, 0, TAU));
    pen.line(dark, 0.06, [-0.07, -0.22], [0.07, -0.22]);
    eyes('dot', 0.32, -0.18);
    hole(0, 0.42, 0.22, 0.26);
  } else {
    eyes('up', 0.38);
    pen.form(dark, (c) => c.roundRect(-0.34, 0.14, 0.68, 0.46, 0.16), 0);
    pen.flat(teeth, -0.24, 0.14, 0.48, 0.1);
    pen.flat(teeth, -0.24, 0.5, 0.48, 0.1);
  }
}

/** What stands beside a button instead of a number */
function floorSign(pen: Pen, kind: number, color: string) {
  if (kind === 0) pen.facet(color, [0, -1], [0.9, 0.7], [-0.9, 0.7]);
  else if (kind === 1) pen.facet(color, [0, 1], [0.9, -0.7], [-0.9, -0.7]);
  else if (kind === 2) pen.form(color, starAt(0, 0.05, 1.05), 0);
  else if (kind === 3) for (const [x, y] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) pen.disc(color, x, y, 0.34);
  else if (kind === 4) {
    pen.form(color, (c) => {
      c.moveTo(-0.9, 0.5);
      c.bezierCurveTo(-0.5, 0, -0.7, -0.9, 0, -0.9);
      c.bezierCurveTo(0.7, -0.9, 0.5, 0, 0.9, 0.5);
      c.closePath();
    }, 0);
    pen.disc(color, 0, 0.72, 0.24);
  } else if (kind === 5) pen.facet(color, [0, -1], [0.8, 0], [0, 1], [-0.8, 0]);
  else for (const y of [-0.6, 0, 0.6]) pen.flat(color, -0.8, y - 0.17, 1.6, 0.34, 0.1);
}

// ── What presses. The tip is at the origin, the arm comes from below. ─────────

function presser(pen: Pen, kind: number, skin: string, sleeve: string, trim: string, long: number) {
  if (kind === 2) {
    // The tip of an umbrella
    pen.limb(trim, [[0, 0], [0, 0.2]], [0.026, 0.03]);
    pen.poly(sleeve, [[0, 0.1], [0.13, 0.46], [0.12, long], [-0.12, long], [-0.13, 0.46]]);
    for (const x of [-0.045, 0.045]) pen.line(deep(pen.look, sleeve, 0.35), 0.014, [x * 0.4, 0.2], [x, long]);
    pen.flat(trim, -0.13, 0.46, 0.26, 0.05);
    return;
  }
  if (kind === 1) {
    // A paw with four toes
    pen.poly(trim, [[-0.1, 0.2], [0.1, 0.2], [0.18, 0.5], [-0.18, 0.5]]);
    pen.disc(deep(pen.look, trim, 0.45), 0, 0.5, 0.175, 0.035);
    pen.ball(skin, 0, 0.1, 0.15, 0.13);
    for (const [x, y] of [[-0.11, 0.02], [-0.04, -0.03], [0.05, -0.03], [0.12, 0.02]]) pen.ball(skin, x, y, 0.045, 0.055);
    return;
  }
  // A glove ends with its cuff
  const thin = kind === 3 ? 0.62 : 1;
  pen.at(0, 0, thin, (p) => {
    p.poly(trim, [[-0.08, 0.38], [0.13, 0.38], [0.2, 0.6], [-0.15, 0.6]]);
    p.disc(deep(p.look, trim, 0.45), 0.025, 0.6, 0.165, 0.035);
    p.limb(skin, [[0, 0.03], [0, 0.24]], [0.05, 0.055]);
    p.blob(skin, [[-0.065, 0.18], [0.07, 0.15], [0.15, 0.24], [0.14, 0.4], [0.02, 0.46], [-0.09, 0.38]]);
    for (const y of [0.22, 0.29, 0.36]) p.limb(skin, [[0.13, y], [0.04, y + 0.005]], [0.038, 0.036], 0.012);
    p.limb(skin, [[-0.07, 0.36], [0.03, 0.26]], [0.038, 0.034], 0.012);
    p.box(sleeve, -0.1, 0.4, 0.25, 0.06, 0.03);
  });
}

// scheme-mode: semantic — bg tints the metal panel, foregrounds for buttons, rings and sleeves
export const elevatorButtonChoir: PatternGenerator = {
  name: 'elevator-button-choir',
  displayName: 'Elevator Button Choir',
  description:
    'The buttons in the lift sing when they are pressed: the ground floor has a bass, one that is never used is offended, gloves, a paw and an umbrella conduct, and a cat sleeps on three notes at once.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const buttonSize = getParam(options, paramDefs, 'buttonSize');
    const faceKinds = getParam(options, paramDefs, 'faceKinds');
    const fingers = getParam(options, paramDefs, 'fingers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.44, 84);
    const [slideX, slideY, firstFace, firstColor, firstSign, firstLean] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY, line, paints } = openStage(ctx, options, look, unit, 0.012);
    const { by, white, gold, wood, red, pink } = tonesOf(look);

    const metal = single ? by(night ? 0.22 : 0.84) : lerpColor(toned(look, lerpColor(bg, near(look, 215, 0.6), 0.22), night ? 0.26 : 0.8), night ? ink : pale, 0.1);
    const groove = lerpColor(metal, ink, night ? 0.4 : 0.16);
    const shine = lerpColor(metal, pale, night ? 0.1 : 0.5);
    const step = 0.68;
    const [offX, offY] = [(slideX - 0.5) * step, (slideY - 0.5) * step];
    const cols = places(halfX, offX, step, 1.4);
    const rows = places(halfY, offY, step, 1.4);

    // Brushed metal in plates of two columns, with a screw in each corner
    pen.flat(metal, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (const i of places(halfY, offY, 0.085, 0.1)) pen.flat(lerpColor(metal, i % 2 ? shine : groove, 0.22), -halfX - 0.1, i * 0.085 + offY, halfX * 2 + 0.2, 0.02);
    for (const col of cols) {
      const x = (col - 0.5) * step + offX;
      if (wrap(col, 2) === 0) {
        pen.line(groove, 0.026, [x, -halfY - 0.1], [x, halfY + 0.1]);
        pen.line(shine, 0.01, [x + 0.018, -halfY - 0.1], [x + 0.018, halfY + 0.1]);
      }
    }

    const leanAt = (row: number, col: number) => (wrap(row, 3) === Math.floor(firstLean * 3) ? wrap(col + row * 3 + Math.floor(firstLean * 8), 8) : 8);
    const stateOf = (row: number, col: number) => {
      const own = rolls(placeAt(row, col), 2);
      // Each eleventh button is the one that nobody wants, and here and there a cat lies on three of them
      const offended = wrap(col + row * 4 + Math.floor(firstFace * 11), 11) === 0;
      const leaned = leanAt(row, col) < 3;
      const pressed = !offended && !leaned && leanAt(row + 1, col) > 3 && own[0] < fingers * 0.46;
      return { offended, leaned, pressed, lit: leaned || pressed || (!offended && own[1] < 0.42) };
    };
    const coats = catCoats(look);
    const pressers: (() => void)[] = [];
    for (const row of rows) for (const col of cols) {
      const [x, y] = [col * step + offX, row * step + offY];
      const own = rolls(placeAt(row, col), 12);
      const serial = col + row * 3;
      const { offended, leaned, pressed, lit } = stateOf(row, col);
      const r = 0.26 * buttonSize;
      const color = offended ? lerpColor(metal, ink, night ? 0 : 0.32) : lit ? distinct(metal, [cycle([...paints, gold], serial, firstColor), ...paints, white], 75) : distinct(metal, [cycle([white, lerpColor(pale, near(look, 40, 0.7), 0.35), lerpColor(pale, near(look, 205, 0.6), 0.35)], serial, 0), white, ink], 30);
      pen.disc(lerpColor(metal, ink, 0.35), x + 0.015, y + 0.028, r * 1.17);
      if (lit) {
        const glow = distinct(metal, [gold, white, ink], 70);
        pen.disc(withAlpha(glow, 0.35), x, y, r * 1.34);
        pen.ball(glow, x, y, r * 1.18);
      } else pen.ball(lerpColor(metal, line, 0.55), x, y, r * 1.18);
      pen.disc(lerpColor(metal, line, 0.8), x, y, r * 1.04);
      const sink = pressed || leaned ? 0.92 : 1;
      pen.ball(color, x, y, r * sink);
      pen.disc(lerpColor(color, pale, 0.4), x - r * 0.42, y - r * 0.62, r * 0.24, r * 0.1, -0.5);
      const dark = distinct(color, [line, white], 100);
      pen.at(x, y, r * sink * 0.92, (p) => songFace(p, {
        dark,
        tongue: distinct(dark, [red, pink, white], 60),
        teeth: distinct(dark, [white, ink], 90),
        cheek: lerpColor(color, single ? dark : distinct(color, [red, pink, white], 60), 0.35),
        kind: wrap(serial * 3 + Math.floor(firstFace * 10), 10) % faceKinds,
        offended,
      }), offended ? 0.12 : (own[2] - 0.5) * 0.16, own[3] < 0.5);
      // The sign of the floor on the plate
      if (!stateOf(row, col - 1).lit || stateOf(row, col - 1).leaned) pen.at(x - step * 0.42, y - step * 0.41, 0.042, (p) => floorSign(p, wrap(serial + Math.floor(firstSign * 7), 7), lerpColor(metal, line, 0.6)));
      // Notes fly from those that are lit
      if (lit && !leaned) {
        const tone = distinct(metal, [line, white], 90);
        const [nx, ny] = [x + step * 0.43, y - step * 0.4 + own[4] * 0.06];
        pen.disc(tone, nx, ny, 0.034, 0.026, -0.3);
        if (own[5] < 0.5) pen.line(tone, 0.016, [nx + 0.03, ny], [nx + 0.03, ny - 0.13], [nx + 0.08, ny - 0.09]);
        else {
          pen.disc(tone, nx + 0.1, ny - 0.02, 0.034, 0.026, -0.3);
          pen.line(tone, 0.016, [nx + 0.03, ny], [nx + 0.03, ny - 0.13]);
          pen.line(tone, 0.016, [nx + 0.13, ny - 0.02], [nx + 0.13, ny - 0.15]);
          pen.line(tone, 0.034, [nx + 0.03, ny - 0.13], [nx + 0.13, ny - 0.15]);
        }
      }
      if (pressed) {
        const kind = pick([0, 0, 1, 2, 3, 0, 1], own[6]);
        const side = own[7] < 0.5 ? 1 : -1;
        const skin = kind === 1 ? distinct(color, [cycle([wood, gold, white], serial, 0), white, ink], 80) : distinct(color, [cycle([white, gold, ...paints], serial, 0), white, ink], 90);
        const sleeve = distinct(metal, [distinct(skin, [cycle(paints, serial + 2, firstColor), ...paints, ink], 70), ...paints, ink], 60);
        pressers.push(() => pen.at(x + side * r * 0.34, y + r * 0.5, 1, (p) => presser(p, kind, skin, sleeve, distinct(skin, [cycle(paints, serial, firstColor), white, line], 80), 0.76), side * -0.42 + (own[8] - 0.5) * 0.2, side < 0, 0.016));
      }
      if (leanAt(row, col) === 1) pressers.push(() => {
        // Somebody lies on all of them and does not notice
        const coat = distinctCoat(coats, own[9], metal);
        const beast: Beast = { kind: 'cat', coat: coat.base, mark: coat.mark, belly: coat.belly, dark: distinct(coat.belly, [pink, line], 60), patches: own[10] < 0.5 };
        pen.at(x + step * 0.06, y - r * 0.28, 1.42, (p) => {
          drawBeast(p, beast, 'lie', 'sleep');
          // One paw hangs down
          p.limb(beast.coat, [[-0.12, -0.06], [-0.13, 0.05], [-0.11, 0.13]], [0.05, 0.04, 0.036]);
          p.ball(beast.belly, -0.1, 0.14, 0.042, 0.032);
        }, 0, own[11] < 0.5, 0.012);
      });
    }
    for (const draw of pressers) draw();
    ctx.restore();
  },
};
