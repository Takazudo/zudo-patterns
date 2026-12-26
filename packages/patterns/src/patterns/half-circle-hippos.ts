import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shapeSize', label: 'Shape Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'waterRows', label: 'Water Rows', min: 1, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'hippoShare', label: 'Hippo Share', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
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

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

const dealt = (deck: readonly number[], at: number) => deck[wrap(at, deck.length)];

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

/** Colours by hue and brightness. `plain` is the brightness that keeps things apart when the palette has hardly any hue. */
type Tone = (hue: number, level: number, plain?: number) => string;

function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

interface Stage extends Scene {
  look: Look;
  tone: Tone;
  unit: number;
}

/** Colours and an endless plane whose unit is `share` of the short side. The caller restores the context. */
function openStage(ctx: Ctx, options: PatternOptions, colors: { bg: string; fgColors: readonly string[] }, granularity: number, share: number, smallest: number, rim: number): Stage {
  const look = lookOf(colors.bg, colors.fgColors);
  const unit = unitOf(options, granularity, share, smallest);
  return { ...openScene(options, ctx, look, unit, rim), look, tone: toneOf(look), unit };
}

interface River {
  look: Look;
  skins: readonly string[];
  sun: string;
  gold: string;
  rose: string;
  white: string;
  dark: string;
  leaf: string;
  /** The colour behind the row */
  air: string;
}

/** Half a disc; `turn` 0 is round on top, a quarter turn is round on the right */
const half = (pen: Pen, color: string, x: number, y: number, r: number, turn = 0) => pen.form(color, (c) => {
  c.arc(x, y, r, Math.PI + turn, TAU + turn);
  c.closePath();
}, 0);

type Glance = 'up' | 'shut' | 'half';
function eye(pen: Pen, river: River, x: number, y: number, r: number, glance: Glance) {
  if (glance === 'shut') {
    half(pen, river.dark, x * 0.92, y + r * 0.2, r * 0.8, Math.PI);
    return;
  }
  half(pen, river.white, x, y, r);
  half(pen, river.dark, x, y, r * (glance === 'half' ? 0.4 : 0.58));
}

/** Everything about a hippo that shows above the water, in half circles only */
function frontHippo(pen: Pen, river: River, k: number, glance: Glance, teeth: boolean) {
  const skin = river.skins[wrap(k, river.skins.length)];
  const second = lerpColor(skin, river.white, river.look.night ? 0.24 : 0.36);
  const deepTone = deep(river.look, skin, 0.34);
  for (const s of [-1, 1]) {
    half(pen, skin, s * 0.52, -0.82, 0.2, s * 0.5);
    half(pen, river.rose, s * 0.52, -0.82, 0.11, s * 0.5);
  }
  half(pen, skin, 0, 0, 1);
  for (const s of [-1, 1]) eye(pen, river, s * 0.34, -0.62, 0.15, glance);
  half(pen, second, 0, 0, 0.62);
  for (const s of [-1, 1]) half(pen, deepTone, s * 0.22, -0.36, 0.085);
  if (teeth) for (const s of [-1, 1]) pen.flat(river.white, s * 0.24 - 0.07, -0.13, 0.14, 0.13);
  for (const s of [-1, 1]) half(pen, river.rose, s * 0.78, -0.24, 0.1);
}

/** Swims to the right */
function sideHippo(pen: Pen, river: River, k: number, glance: Glance) {
  const skin = river.skins[wrap(k, river.skins.length)];
  const second = lerpColor(skin, river.white, river.look.night ? 0.24 : 0.36);
  half(pen, skin, -0.24, 0, 0.76);
  half(pen, deep(river.look, skin, 0.3), -1, -0.16, 0.12, -Math.PI / 2);
  half(pen, skin, 0.26, -0.56, 0.14, -0.3);
  half(pen, lerpColor(skin, river.white, 0.12), 0.46, 0, 0.54);
  half(pen, second, 0.68, 0, 0.32);
  eye(pen, river, 0.42, -0.32, 0.12, glance);
  half(pen, deep(river.look, skin, 0.34), 0.82, -0.2, 0.05);
  half(pen, river.rose, 0.34, -0.12, 0.08);
}

function bird(pen: Pen, river: River, x: number, y: number, size: number) {
  pen.at(x, y, size, (p) => {
    for (const dx of [-0.08, 0.1]) p.flat(river.gold, dx, -0.2, 0.05, 0.2);
    half(p, river.white, 0, -0.42, 0.34, Math.PI);
    half(p, river.sun, 0.22, -0.42, 0.2);
    half(p, river.gold, 0.42, -0.45, 0.1, Math.PI / 2);
    half(p, river.sun, -0.12, -0.42, 0.18, Math.PI);
    p.disc(river.dark, 0.26, -0.5, 0.035);
  });
}

type Shape = 'front' | 'back' | 'side' | 'sunset' | 'bird' | 'over' | 'two' | 'doze';
const SHAPES: readonly Shape[] = ['front', 'side', 'sunset', 'bird', 'over', 'two', 'back', 'doze'];

function shape(pen: Pen, river: River, kind: Shape | 'plain', k: number, own: readonly number[]) {
  const { skins, white, rose, gold, sun, dark, look, leaf } = river;
  const skin = skins[wrap(k, skins.length)];
  const other = skins[wrap(k + 1, skins.length)];
  if (kind === 'plain') {
    half(pen, skin, 0, 0, 1);
    if (own[1] < 0.6) half(pen, other, 0, 0, 0.62);
    if (own[1] < 0.3) half(pen, skin, 0, 0, 0.28);
  } else if (kind === 'front') frontHippo(pen, river, k, own[2] < 0.6 ? 'up' : 'half', own[3] < 0.7);
  else if (kind === 'doze') {
    frontHippo(pen, river, k, 'shut', false);
    // A leaf that has landed
    half(pen, leaf, 0.06, -0.98, 0.17, 0.2);
  } else if (kind === 'side') pen.at(0, 0, 1, (p) => sideHippo(p, river, k, own[2] < 0.7 ? 'up' : 'shut'), 0, own[4] < 0.5);
  else if (kind === 'back') {
    half(pen, skin, 0, 0, 1);
    half(pen, deep(look, skin, 0.3), own[4] < 0.5 ? -0.99 : 0.99, -0.18, 0.13, own[4] < 0.5 ? -Math.PI / 2 : Math.PI / 2);
    for (const x of [-0.4, 0, 0.4]) half(pen, deep(look, skin, 0.16), x, -0.5 - (x ? 0 : 0.16), 0.1);
  } else if (kind === 'sunset') {
    // Meant to be a hippo, came out as the evening
    for (let i = 0; i < 9; i++) {
      const a = Math.PI + ((i + 0.5) / 9) * Math.PI;
      pen.facet(gold, polar(1.02, a - 0.09), polar(1.2, a), polar(1.02, a + 0.09));
    }
    half(pen, sun, 0, 0, 0.96);
    half(pen, gold, 0, 0, 0.62);
    for (const s of [-1, 1]) {
      half(pen, dark, s * 0.2, -0.24, 0.07, Math.PI);
      half(pen, rose, s * 0.4, -0.08, 0.08);
    }
    half(pen, dark, 0, -0.14, 0.08, Math.PI);
  } else if (kind === 'bird') {
    if (own[2] < 0.5) pen.at(0, 0, 1, (p) => sideHippo(p, river, k, 'half'), 0, own[4] < 0.5);
    else half(pen, skin, 0, 0, 1);
    if (own[2] < 0.5) bird(pen, river, own[4] < 0.5 ? 0.3 : -0.3, -0.75, 0.62);
    else bird(pen, river, 0.1, -0.98, 0.68);
  } else if (kind === 'over') {
    // Small, upside down, and laughing about it
    for (const x of [-0.42, -0.14, 0.2, 0.48]) {
      pen.flat(deep(look, skin, 0.14), x - 0.08, -0.7, 0.16, 0.26);
      half(pen, deep(look, skin, 0.14), x, -0.69, 0.11);
      half(pen, rose, x, -0.7, 0.06);
    }
    half(pen, skin, 0, -0.46, 0.76, Math.PI);
    for (const s of [-1, 1]) {
      half(pen, dark, s * 0.36, -0.2, 0.1);
      half(pen, skin, s * 0.36, -0.15, 0.09);
      half(pen, rose, s * 0.52, -0.33, 0.07);
    }
    half(pen, lerpColor(skin, white, 0.34), 0, -0.46, 0.4, Math.PI);
    half(pen, dark, 0, -0.2, 0.2);
    half(pen, rose, 0, -0.2, 0.1);
  } else {
    frontHippo(pen, river, k, 'half', false);
    pen.at(0.02, -0.94, 0.42, (p) => frontHippo(p, river, k + 1, 'up', false));
  }
}

const [WIDE, HIGH] = [2.1, 1.86];

// scheme-mode: semantic — flat air and water in bands, half circles in few tones, the sunset in the warmest
export const halfCircleHippos: PatternGenerator = {
  name: 'half-circle-hippos',
  displayName: 'Half Circle Hippos',
  description:
    'Half circles lie in the water, and one after the other turns out to be a hippo: some are only a back, one is a sunset by mistake, a bird sits on the round side, and a small one is upside down and laughing.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const colors = setupPatternRender(ctx, options);
    const shapeSize = getParam(options, paramDefs, 'shapeSize');
    const waterRows = Math.round(getParam(options, paramDefs, 'waterRows'));
    const hippoShare = getParam(options, paramDefs, 'hippoShare');
    const { pen, hx, hy, see, look, tone } = openStage(ctx, options, colors, getParam(options, paramDefs, 'granularity'), 0.172 * shapeSize, 30, 0);
    const { ink, pale, night } = look;
    const [slideX, slideY, order, dye] = rolls(forkRand(rand), 4);
    const place = forkPlaces(rand);
    const deck = deckOf(rand, SHAPES.length);

    const water = night ? lerpColor(tone(208, 0.4, 0.36), ink, 0.42) : tone(208, 0.5, 0.42);
    const airs = [[44, 0.4], [345, 0.5], [180, 0.52]].map(([hue, by]) => (night ? lerpColor(ink, tone(hue, 0.44, 0.44), 0.26) : lerpColor(tone(hue, 0.84, 0.84), pale, by)));
    const base: Omit<River, 'air'> = {
      look,
      skins: [tone(280, 0.54, 0.5), tone(220, 0.64, 0.6), tone(340, 0.68, 0.64), tone(165, 0.52, 0.52)],
      sun: tone(6, 0.52, 0.48),
      gold: tone(46, 0.8, 0.8),
      rose: tone(350, 0.72, 0.66),
      white: pale,
      dark: night ? lerpColor(ink, pale, 0.04) : ink,
      leaf: tone(140, 0.44, 0.44),
    };
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH + 0.4];
    const start = Math.floor(order * 240);
    const hue = Math.floor(dye * 4);
    pen.flat(airs[0], -hx - 0.1, -hy - 0.1, hx * 2 + 0.2, hy * 2 + 0.2);
    for (const row of repeats(offY, HIGH, hy, HIGH)) {
      const y = offY + row * HIGH;
      const shift = offX + wrap(row, 2) * WIDE * 0.5;
      const river: River = { ...base, air: airs[wrap(row, 3)] };
      pen.flat(river.air, -hx - 0.1, y - HIGH + 0.58, hx * 2 + 0.2, HIGH - 0.57);
      const row2 = repeats(shift, WIDE, hx, WIDE * 0.7).map((col) => ({ col, x: shift + col * WIDE, own: rolls(place(row, col), 5) }));
      for (const { col, x, own } of row2) {
        if (!see(x, y, 1.5)) continue;
        const kind = own[0] < hippoShare ? SHAPES[dealt(deck, start + col + row * 3)] : 'plain';
        pen.at(x, y, 1, (p) => shape(p, river, kind, col + row * 2 + hue, own));
      }
      // The water repeats every half circle upside down and cuts it into bands
      const deepWater = 0.6;
      pen.flat(water, -hx - 0.1, y - 0.005, hx * 2 + 0.2, deepWater);
      pen.clip((c) => c.rect(-hx - 0.1, y, hx * 2 + 0.2, deepWater - 0.004), () => {
        for (const { col, x, own } of row2) {
          const kind = own[0] < hippoShare ? SHAPES[dealt(deck, start + col + row * 3)] : 'plain';
          const color = kind === 'sunset' ? river.sun : river.skins[wrap(col + row * 2 + hue, 4)];
          half(pen, lerpColor(water, color, 0.42), x, y, kind === 'over' ? 0.72 : 1, Math.PI);
        }
        const high = deepWater / (waterRows * 2 + 1);
        for (let i = 0; i < waterRows; i++) pen.flat(i % 2 ? lerpColor(water, pale, 0.4) : water, -hx - 0.1, y + high * (i * 2 + 1), hx * 2 + 0.2, high * (0.86 - i * 0.08));
      });
    }
    ctx.restore();
  },
};
