import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shapeSize', label: 'Shape Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'daring', label: 'Daring (straight to crooked)', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'towers', label: 'Towers', min: 0.6, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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

/** A pen in the middle of the picture, and half the size of the picture in its units */
function openStage(ctx: Ctx, options: PatternOptions, look: Look, unit: number, rim: number): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: options.width / 2 / unit, halfY: options.height / 2 / unit };
}

// ── Shapes that stand on their lowest point ─────────

type Shape = 'circle' | 'square' | 'triangle' | 'tip' | 'dome' | 'bowl' | 'wedge' | 'diamond' | 'egg' | 'arch';
type Feeling = 'proud' | 'calm' | 'strain' | 'worry' | 'wow' | 'sleep';

function traceShape(c: Ctx, shape: Shape, w: number, h: number) {
  const x = w / 2;
  if (shape === 'circle' || shape === 'egg') c.ellipse(0, -h / 2, x, h / 2, 0, 0, TAU);
  else if (shape === 'square') c.roundRect(-x, -h, w, h, Math.min(w, h) * 0.05);
  else if (shape === 'triangle') {
    c.moveTo(-x, 0);
    c.lineTo(0, -h);
    c.lineTo(x, 0);
  } else if (shape === 'tip') {
    c.moveTo(0, 0);
    c.lineTo(x, -h);
    c.lineTo(-x, -h);
  } else if (shape === 'diamond') {
    c.moveTo(0, 0);
    c.lineTo(x, -h / 2);
    c.lineTo(0, -h);
    c.lineTo(-x, -h / 2);
  } else if (shape === 'dome') c.ellipse(0, 0, x, h, 0, Math.PI, TAU);
  else if (shape === 'bowl') c.ellipse(0, -h, x, h, 0, 0, Math.PI);
  else if (shape === 'wedge') {
    c.moveTo(-x, 0);
    c.lineTo(-x * 0.62, -h);
    c.lineTo(x * 0.62, -h);
    c.lineTo(x, 0);
  } else {
    c.moveTo(-x, 0);
    c.lineTo(-x, -h);
    c.lineTo(x, -h);
    c.lineTo(x, 0);
    c.lineTo(x * 0.46, 0);
    c.ellipse(0, 0, x * 0.46, h * 0.56, 0, 0, Math.PI, true);
  }
  c.closePath();
}

function drawShape(pen: Pen, shape: Shape, w: number, h: number, color: string, feeling: Feeling, gaze: Dot) {
  const { look } = pen;
  const trace = (c: Ctx) => traceShape(c, shape, w, h);
  pen.form(color, trace, 0);
  // The second tone lies on the side away from the light
  pen.clip(trace, () => {
    const dark = deep(look, color, 0.24);
    if (shape === 'circle' || shape === 'egg') {
      pen.flat(dark, -w, -h * 1.1, w * 2, h * 1.2);
      pen.disc(color, -w * 0.16, -h * 0.6, w * 0.5, h * 0.52);
    } else pen.facet(dark, [w * 0.12, 0.1], [w * 0.26, -h - 0.1], [w, -h - 0.1], [w, 0.1]);
  });
  // A thin face of dots and lines
  const size = Math.min(w, h, 0.26) * (shape === 'triangle' || shape === 'tip' || shape === 'diamond' ? 0.62 : 0.8);
  const y = shape === 'triangle' ? -h * 0.34 : shape === 'tip' ? -h * 0.7 : shape === 'dome' ? -h * 0.46 : shape === 'bowl' ? -h * 0.62 : shape === 'arch' ? -h * 0.78 : -h * 0.52;
  if (size * pen.pixel < 9) return;
  const mark = distinct(color, [look.ink, look.pale], 110);
  pen.at(-w * 0.04, y, size, (p) => {
    const [gx, gy] = [gaze[0] * 0.08, gaze[1] * 0.06];
    for (const s of [-1, 1]) {
      const x = s * 0.2 + gx;
      if (feeling === 'strain') p.line(mark, 0.06, [x - 0.07, -0.1 - s * -0.03], [x + 0.07, -0.1 + s * -0.03]);
      else if (feeling === 'proud' || feeling === 'sleep') p.arc(mark, 0.06, x, feeling === 'proud' ? -0.05 : -0.12, 0.075, feeling === 'proud' ? Math.PI : 0, feeling === 'proud' ? TAU : Math.PI);
      else p.disc(mark, x, -0.08 + gy, 0.055, 0.07);
      if (feeling === 'worry') p.line(mark, 0.045, [x - 0.07, -0.24 + (s < 0 ? 0.03 : -0.03)], [x + 0.07, -0.24 + (s < 0 ? -0.03 : 0.03)]);
    }
    if (feeling === 'strain') p.curve(mark, 0.055, [[-0.12 + gx, 0.13], [-0.04 + gx, 0.1], [0.04 + gx, 0.13], [0.12 + gx, 0.1]]);
    else if (feeling === 'wow') p.disc(mark, gx, 0.12, 0.05, 0.07);
    else if (feeling === 'worry') p.arc(mark, 0.055, gx, 0.18, 0.09, Math.PI * 1.15, Math.PI * 1.85);
    else if (feeling === 'sleep') p.line(mark, 0.05, [gx - 0.05, 0.1], [gx + 0.05, 0.1]);
    else p.arc(mark, 0.055, gx, 0.03, 0.12, 0.15 * Math.PI, 0.85 * Math.PI);
  });
}

// ── Towers ─────────

/** Shape, width, height, place along the top of the one below, tilt and feeling */
type Block = readonly [Shape, number, number, number, number, Feeling];

const TOWERS: readonly (readonly Block[])[] = [
  // The circle says that it can stand still
  [['square', 0.3, 0.24, 0, 0, 'calm'], ['circle', 0.26, 0.26, 0.02, 0, 'proud'], ['square', 0.5, 0.07, 0.05, 0.1, 'strain'], ['triangle', 0.18, 0.17, -0.1, 0.1, 'worry'], ['circle', 0.12, 0.12, 0.0, 0, 'wow']],
  // One small triangle holds up all
  [['triangle', 0.17, 0.15, 0, 0, 'strain'], ['square', 0.52, 0.08, 0.02, -0.06, 'worry'], ['bowl', 0.3, 0.15, -0.08, -0.06, 'calm'], ['square', 0.2, 0.2, 0, 0.12, 'proud'], ['circle', 0.24, 0.24, 0.02, 0, 'wow'], ['triangle', 0.13, 0.12, 0, -0.1, 'proud']],
  // A long rectangle on its end holds its breath
  [['dome', 0.36, 0.16, 0, 0, 'calm'], ['square', 0.12, 0.5, 0, 0.07, 'strain'], ['square', 0.42, 0.07, 0.03, -0.09, 'worry'], ['circle', 0.17, 0.17, -0.12, 0, 'wow']],
  // Three circles
  [['circle', 0.34, 0.34, 0, 0, 'proud'], ['circle', 0.26, 0.26, 0.05, 0, 'proud'], ['circle', 0.18, 0.18, -0.03, 0, 'worry'], ['tip', 0.16, 0.13, 0.02, 0.1, 'wow']],
  // An arch with a diamond
  [['arch', 0.42, 0.28, 0, 0, 'calm'], ['diamond', 0.24, 0.3, 0.04, 0.05, 'strain'], ['square', 0.4, 0.07, 0, 0.12, 'strain'], ['egg', 0.16, 0.2, 0.08, 0.12, 'sleep']],
  // A triangle on its tip
  [['wedge', 0.36, 0.15, 0, 0, 'calm'], ['tip', 0.36, 0.3, -0.02, -0.07, 'strain'], ['square', 0.17, 0.17, 0.08, -0.07, 'proud'], ['square', 0.17, 0.17, -0.02, 0.16, 'wow'], ['dome', 0.2, 0.1, 0, 0.1, 'sleep']],
  // Squares that turn a little more each time
  [['square', 0.28, 0.2, 0, 0, 'calm'], ['square', 0.24, 0.17, 0.05, 0.09, 'calm'], ['square', 0.21, 0.15, -0.05, -0.12, 'worry'], ['square', 0.18, 0.13, 0.04, 0.16, 'strain'], ['circle', 0.15, 0.15, 0.02, 0, 'proud']],
  // A plank with one at each end
  [['circle', 0.24, 0.24, 0, 0, 'strain'], ['square', 0.62, 0.07, 0, 0.07, 'strain'], ['triangle', 0.2, 0.24, 0.02, 0.07, 'proud'], ['circle', 0.14, 0.14, 0, 0, 'wow']],
  [['dome', 0.32, 0.17, 0, 0, 'sleep'], ['bowl', 0.36, 0.17, 0, 0.08, 'strain'], ['arch', 0.26, 0.19, -0.03, 0.08, 'calm'], ['egg', 0.2, 0.26, 0.01, -0.09, 'proud'], ['triangle', 0.12, 0.13, 0, 0.1, 'wow']],
  // The heaviest is on top
  [['egg', 0.13, 0.16, 0, 0, 'strain'], ['tip', 0.22, 0.16, 0, 0.05, 'strain'], ['square', 0.42, 0.38, 0.01, -0.05, 'calm'], ['triangle', 0.16, 0.14, 0.05, -0.05, 'proud']],
];

type Drawn = { shape: Shape; w: number; h: number; x: number; y: number; turn: number; feeling: Feeling };

/** Puts one block on top of the other. More daring means more shift and tilt. */
function build(blocks: readonly Block[], daring: number, side: number): Drawn[] {
  let [x, y] = [0, 0];
  const result: Drawn[] = [];
  blocks.forEach(([shape, w, h, shift, tilt, feeling], i) => {
    const below = result[i - 1];
    const turn = tilt * daring * 1.5 * side;
    const step = shift * (0.15 + daring) * side;
    if (below) {
      // A round top carries at a point beside its middle, so the next one sits lower there
      const round = below.shape === 'circle' || below.shape === 'egg';
      const drop = round ? below.h / 2 - Math.sqrt(Math.max(0, (below.h / 2) ** 2 - step * step)) : 0;
      const [a, b] = [Math.sin(below.turn), Math.cos(below.turn)];
      x += b * step + a * (below.h - drop);
      y += a * step - b * (below.h - drop);
    }
    result.push({ shape, w, h, x, y, turn, feeling });
  });
  return result;
}

const HEAP: readonly Block[] = [
  ['square', 0.24, 0.2, -0.24, -0.1, 'proud'],
  ['circle', 0.22, 0.22, 0.2, 0.4, 'proud'],
  ['triangle', 0.26, 0.24, -0.02, 0.12, 'proud'],
  ['egg', 0.13, 0.16, 0.37, 1.2, 'sleep'],
  ['dome', 0.2, 0.11, -0.4, 0.2, 'wow'],
];

// scheme-mode: semantic — bg for the wide ground, the strong foregrounds for the shapes
export const balancedStoneShapes: PatternGenerator = {
  name: 'balanced-stone-shapes',
  displayName: 'Balanced Stone Shapes',
  description:
    'Circles, squares and triangles with thin faces of dots try to build towers: one small triangle holds up everything, a long rectangle holds its breath, some towers fall, and a proud heap starts again.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shapeSize = getParam(options, paramDefs, 'shapeSize');
    const daring = getParam(options, paramDefs, 'daring');
    const towers = getParam(options, paramDefs, 'towers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.55, 66);
    const [slideX, slideY, first, firstColor, firstHue] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.01);

    const strong = single ? [toned(look, brights[0], 0.4), toned(look, brights[0], 0.62), night ? pale : toned(look, brights[0], 0.12), toned(look, brights[0], 0.78)] : [...brights, night ? pale : lerpColor(ink, pale, 0.12)];
    const [across, down] = [0.62, 1.06];
    const [offX, offY] = [(slideX - 0.5) * across, 0.42 + (slideY - 0.5) * 0.24];

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const hue = strong[wrap(row + Math.floor(firstHue * 7), strong.length)];
      const air = lerpColor(bg, hue, night ? 0.1 : 0.12);
      const land = lerpColor(bg, hue, night ? 0.24 : 0.3);
      pen.flat(air, -halfX - 0.1, ground - down + 0.09, halfX * 2 + 0.2, down);
      pen.flat(land, -halfX - 0.1, ground - 0.06, halfX * 2 + 0.2, 0.16);
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      // One quiet half circle far away
      for (let col = from; col <= to; col++) if (wrap(col + row, 3) === 0) pen.form(lerpColor(air, hue, 0.12), (c) => c.arc(shift + (col + 0.5) * across, ground - 0.06, 0.3, Math.PI, TAU), 0);

      for (let col = from; col <= to; col++) {
        const own = placeAt(row, col);
        const [there, mirror, tint, smallRoll, dx, fallRoll] = rolls(own, 6);
        const serial = wrap(col * 3 + row * 4 + Math.floor(first * TOWERS.length), TOWERS.length);
        const colorAt = (i: number) => {
          const wanted = wrap(i * (1 + Math.floor(tint * 2)) + col + row * 2 + Math.floor(firstColor * 7), strong.length);
          return contrastRatio(strong[wanted], air) >= 1.35 ? strong[wanted] : distinct(air, [strong[wrap(wanted + 1, strong.length)], ink, pale], 90);
        };
        const special = wrap(col + row * 2, 7);
        // Turned by hand, so that light and shadow keep their side
        const side = mirror < 0.5 ? -1 : 1;
        pen.at(shift + col * across + (dx - 0.5) * 0.06, ground, shapeSize, (spot) => {
          const shadow = (x: number, y: number, w: number) => spot.disc(withAlpha(ink, night ? 0.42 : 0.2), x + w * 0.22, y + 0.004, w * 0.78, 0.026);
          const block = (item: Drawn, i: number, gaze: Dot = [0, 0]) => spot.at(item.x, item.y, 1, (p) => drawShape(p, item.shape, item.w, item.h, colorAt(i), item.feeling, gaze), item.turn);
          const small = (x: number, i: number, shape: Shape, feeling: Feeling, gaze: Dot) => {
            shadow(x, 0.03, 0.11);
            spot.at(x, 0.03, 1, (p) => drawShape(p, shape, 0.11, 0.11, colorAt(i), feeling, gaze));
          };
          if (special === 3 || there > towers) {
            // The heap of proud failures, or a single shape that thinks about it
            if (special === 3) {
              HEAP.forEach(([shape, w, h, x, turn, feeling], i) => {
                const y = i === 2 ? -0.17 : 0.02;
                if (i !== 2) shadow(x * side, 0.02, w);
                spot.at(x * side, y - (i === 3 ? 0.045 : 0), 1, (p) => drawShape(p, shape, w, h, colorAt(i), feeling, [0, 0]), turn * side);
              });
              for (const [x, y] of [[-0.12, -0.46], [0, -0.5], [0.12, -0.46]]) spot.line(withAlpha(colorAt(2), 0.9), 0.012, [x, y], [x * 1.35, y - 0.06]);
            } else {
              shadow(0, 0.02, 0.24);
              spot.at(0, 0.02, 1, (p) => drawShape(p, pick(['circle', 'square', 'triangle'] as const, smallRoll), 0.24, 0.24, colorAt(0), pick(['calm', 'sleep', 'wow'] as const, fallRoll), [0.8, -1]));
            }
            return;
          }
          const tower = build(TOWERS[serial], daring, side);
          shadow(0, 0, tower[0].w);
          if (special === 5 && daring > 0.25) {
            // Falls: the upper ones leave the tower in a bow
            const stay = 2;
            tower.forEach((item, i) => {
              if (i < stay) return block(item, i);
              const k = i - stay + 1;
              const [x, y, turn] = [0.1 + k * 0.1 + daring * 0.03, -0.62 + k * 0.03 + k * k * 0.03, 0.35 * k + 0.2];
              block({ ...item, x: tower[1].x * 0.4 + x * side, y, turn: turn * side, feeling: i % 2 ? 'wow' : 'worry' }, i, [side, 1]);
              const from = side > 0 ? 1.16 : 1.64;
              spot.arc(withAlpha(colorAt(i), 0.75), 0.011, (x - 0.12) * side, y + 0.14, 0.2 + k * 0.03, Math.PI * from, Math.PI * (from + 0.2));
            });
            shadow(0.36 * side, 0.03, 0.12);
          } else tower.forEach((item, i) => block(item, i, [0, i ? 0.4 : -0.6]));
          if (smallRoll < 0.5) small(0.3 * side, 7, pick(['triangle', 'circle', 'square'] as const, fallRoll), 'wow', [-side, -1]);
        });
      }
    }
    ctx.restore();
  },
};
