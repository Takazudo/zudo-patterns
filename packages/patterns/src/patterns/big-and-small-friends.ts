import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sizeContrast', label: 'Size Contrast', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'friendship', label: 'Friendship', min: 0.6, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ground', label: 'Ground', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.7 }),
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
  limb(color: string | CanvasGradient, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const paint = (fill: string | CanvasGradient, more: number) => {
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
    if (rim > 0) paint(typeof color === 'string' ? deep(look, color, 0.72) : look.ink, Math.max(rim, 1.2 / pixel) / 2);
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

// ── Screen tone ─────────

type Area = readonly [number, number, number, number];

// ── Cloth, tiles and other ornament ─────────

type Print = 'plain' | 'stripes' | 'bars' | 'checks' | 'dots' | 'zigzag' | 'diamonds' | 'waves' | 'scales' | 'stars' | 'flowers' | 'tartan' | 'crosses' | 'rings';

const starTrace = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) {
    const [px, py] = polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y);
    if (i) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
  c.closePath();
};

const heartTrace = (c: Ctx, x: number, y: number, r: number) => {
  c.moveTo(x, y + r);
  c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
  c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
  c.closePath();
};

/** Fills an area with ornament in one colour. Clip it first. The parts never get finer than some pixels. */
function printArea(pen: Pen, print: Print, [x0, y0, x1, y1]: Area, color: string, size: number, second = color) {
  if (print === 'plain') return;
  const { ctx, pixel } = pen;
  const g = Math.max(size, 6 / pixel);
  const [cols, rows] = [Math.ceil((x1 - x0) / g) + 1, Math.ceil((y1 - y0) / g) + 1];
  if (cols * rows > 6000) return;
  const each = (draw: (x: number, y: number, i: number, j: number) => void, fill = color) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) draw(x0 + (i + 0.5) * g, y0 + (j + 0.5) * g, i, j);
    ctx.fill();
  };
  const lines = (width: number, trace: (x: number, y: number, i: number) => void, upright: boolean, tone = color) => pen.stroke(tone, width, () => {
    for (let i = 0; i < (upright ? cols : rows); i++) trace(x0 + (i + 0.5) * g, y0 + (i + 0.5) * g, i);
  });
  if (print === 'stripes') for (let i = 0; i < cols; i++) pen.flat(i % 2 ? second : color, x0 + (i + 0.25) * g, y0, g * 0.5, y1 - y0);
  else if (print === 'bars') for (let j = 0; j < rows; j++) pen.flat(j % 2 ? second : color, x0, y0 + (j + 0.25) * g, x1 - x0, g * 0.5);
  else if (print === 'checks') each((x, y, i, j) => { if ((i + j) % 2) ctx.rect(x - g / 2, y - g / 2, g, g); });
  else if (print === 'dots') each((x, y, i, j) => {
    const cx = x + (j % 2 ? g / 2 : 0);
    ctx.moveTo(cx + g * 0.26, y);
    ctx.arc(cx, y, g * 0.26, 0, TAU);
  });
  else if (print === 'zigzag' || print === 'waves') lines(g * 0.3, (_, y) => {
    ctx.moveTo(x0, y);
    for (let k = 1; k <= cols * 2; k++) {
      const [x, up] = [x0 + (k * g) / 2, k % 2 ? -g * 0.42 : 0];
      if (print === 'zigzag') ctx.lineTo(x, y + up);
      else ctx.quadraticCurveTo(x - g / 4, y + (k % 2 ? -g * 0.34 : g * 0.34), x, y);
    }
  }, false);
  else if (print === 'diamonds') each((x, y, _, j) => {
    const cx = x + (j % 2 ? g / 2 : 0);
    ctx.moveTo(cx, y - g * 0.5);
    ctx.lineTo(cx + g * 0.34, y);
    ctx.lineTo(cx, y + g * 0.5);
    ctx.lineTo(cx - g * 0.34, y);
    ctx.closePath();
  });
  else if (print === 'scales') pen.stroke(color, g * 0.14, () => {
    for (let j = 0; j < rows * 2; j++) for (let i = 0; i <= cols; i++) {
      const [cx, cy] = [x0 + (i + (j % 2) * 0.5) * g, y0 + (j * g) / 2];
      ctx.moveTo(cx + g / 2, cy);
      ctx.arc(cx, cy, g / 2, 0, Math.PI);
    }
  });
  else if (print === 'stars') each((x, y, _, j) => starTrace(ctx, x + (j % 2 ? g / 2 : 0), y, g * 0.42));
  else if (print === 'rings') pen.stroke(color, g * 0.15, () => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [cx, cy] = [x0 + (i + 0.5 + (j % 2) * 0.5) * g, y0 + (j + 0.5) * g];
      ctx.moveTo(cx + g * 0.3, cy);
      ctx.arc(cx, cy, g * 0.3, 0, TAU);
    }
  });
  else if (print === 'flowers') {
    each((x, y, _, j) => {
      const cx = x + (j % 2 ? g / 2 : 0);
      for (let k = 0; k < 5; k++) {
        const [px, py] = polar(g * 0.22, (k / 5) * TAU, cx, y);
        ctx.moveTo(px + g * 0.15, py);
        ctx.arc(px, py, g * 0.15, 0, TAU);
      }
    });
    each((x, y, _, j) => {
      const cx = x + (j % 2 ? g / 2 : 0);
      ctx.moveTo(cx + g * 0.11, y);
      ctx.arc(cx, y, g * 0.11, 0, TAU);
    }, second === color ? pen.look.pale : second);
  } else if (print === 'tartan') {
    for (let i = 0; i < cols; i++) pen.flat(withAlpha(color, 0.55), x0 + (i + 0.2) * g, y0, g * 0.42, y1 - y0);
    for (let j = 0; j < rows; j++) pen.flat(withAlpha(color, 0.55), x0, y0 + (j + 0.2) * g, x1 - x0, g * 0.42);
  } else if (print === 'crosses') pen.stroke(color, g * 0.16, () => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const [cx, cy, r] = [x0 + (i + 0.5 + (j % 2) * 0.5) * g, y0 + (j + 0.5) * g, g * 0.22];
      ctx.moveTo(cx - r, cy - r);
      ctx.lineTo(cx + r, cy + r);
      ctx.moveTo(cx + r, cy - r);
      ctx.lineTo(cx - r, cy + r);
    }
  });
}

/** An outline with ornament inside */
function printed(pen: Pen, base: string, trace: (c: Ctx) => void, area: Area, print: Print, color: string, size: number, second = color) {
  pen.form(base, trace);
  pen.clip(trace, () => printArea(pen, print, area, color, size, second));
}

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}

// ── A friend is a basic shape with a face, two arms and two legs. (0, 0) is its middle, `r` its size. ─────────

type Shape = 'circle' | 'square' | 'triangle' | 'half' | 'hexagon' | 'drop' | 'egg' | 'ring' | 'cross' | 'diamond';
const LARGE: readonly Shape[] = ['circle', 'square', 'triangle', 'half', 'hexagon', 'egg'];
const LITTLE: readonly Shape[] = ['triangle', 'circle', 'square', 'diamond', 'drop', 'half', 'hexagon'];

function shapeTrace(c: Ctx, shape: Shape, r: number) {
  if (shape === 'circle') c.arc(0, 0, r, 0, TAU);
  else if (shape === 'egg') c.ellipse(0, 0, r * 0.82, r, 0, 0, TAU);
  else if (shape === 'square') c.roundRect(-r * 0.9, -r * 0.9, r * 1.8, r * 1.8, r * 0.06);
  else if (shape === 'half') {
    c.arc(0, r * 0.55, r * 1.12, Math.PI, 0);
    c.closePath();
  } else if (shape === 'drop') {
    c.moveTo(0, -r * 1.1);
    c.bezierCurveTo(r * 0.3, -r * 0.5, r * 0.85, -r * 0.2, r * 0.85, r * 0.2);
    c.arc(0, r * 0.2, r * 0.85, 0, Math.PI);
    c.bezierCurveTo(-r * 0.85, -r * 0.2, -r * 0.3, -r * 0.5, 0, -r * 1.1);
  } else {
    const points: Dot[] = shape === 'triangle' ? [[0, -r * 1.05], [r * 1.08, r * 0.85], [-r * 1.08, r * 0.85]]
      : shape === 'diamond' ? [[0, -r * 1.1], [r * 0.85, 0], [0, r * 1.1], [-r * 0.85, 0]]
        : Array.from({ length: 6 }, (_, i) => polar(r, (i / 6) * TAU));
    for (const [x, y] of points) c.lineTo(x, y);
    c.closePath();
  }
}

/** From the middle down to the lowest edge */
const FOOT: Record<Shape, number> = { circle: 1, egg: 1, square: 0.9, triangle: 0.85, half: 0.55, hexagon: 0.866, drop: 1.05, ring: 1, cross: 1, diamond: 0.95 };
/** Where the arms begin, and the height of the face */
const SIDE: Record<Shape, number> = { circle: 0.96, egg: 0.8, square: 0.88, triangle: 0.68, half: 1, hexagon: 0.92, drop: 0.8, ring: 1, cross: 1, diamond: 0.7 };
const FACE: Record<Shape, number> = { circle: -0.15, egg: -0.22, square: -0.2, triangle: 0.2, half: 0, hexagon: -0.15, drop: 0.12, ring: 0, cross: 0, diamond: -0.05 };

type Feel = 'smile' | 'laugh' | 'shut' | 'open' | 'shy' | 'sleep';

interface Act {
  /** Hands in the frame of the scene, left and right */
  hands?: readonly [Dot | null, Dot | null];
  feet?: readonly [Dot, Dot] | null;
  feel?: Feel;
  gaze?: Dot;
  turn?: number;
}

interface Friend {
  shape: Shape;
  color: string;
  r: number;
}

interface Stage {
  pen: Pen;
  look: Look;
  /** The large one and the little one */
  big: Friend;
  small: Friend;
  tone: (k: number, level?: number) => string;
  line: string;
  /** Pen for limbs of the large one */
  thick: number;
}

/** Draws a friend whose middle is at (x, y) */
function friend({ pen, look, line, thick }: Stage, { shape, color, r }: Friend, x: number, y: number, { hands = [null, null], feet, feel = 'smile', gaze = [0, 0], turn = 0 }: Act = {}) {
  const width = Math.max(thick * (0.42 + r * 1.25), 2.2 / pen.pixel);
  const down = r * FOOT[shape];
  const legs = feet === undefined ? ([[x - r * 0.36, 0], [x + r * 0.36, 0]] as const) : feet;
  if (legs) for (const [i, [fx, fy]] of legs.entries()) {
    const hip: Dot = [x + (i ? 1 : -1) * r * 0.32, y + down * 0.86];
    pen.curve(line, width, [hip, [(hip[0] + fx) / 2 + (fx - hip[0]) * 0.15, (hip[1] + fy) / 2], [fx, fy - width * 0.4]]);
    pen.limb(line, [[fx, fy - width * 0.5], [fx + width * 1.5, fy - width * 0.5]], [width * 0.55, width * 0.5], 0);
  }
  const arm = (i: number) => {
    const hand = hands[i];
    if (!hand) return;
    const from: Dot = [x + (i ? 1 : -1) * r * SIDE[shape] * 0.94, y + r * (shape === 'triangle' ? 0.32 : 0.14)];
    const [mx, my] = between(from, hand, 0.5);
    pen.curve(line, width, [from, [mx + (i ? 1 : -1) * r * 0.08, my + r * 0.16], hand]);
    pen.disc(line, hand[0], hand[1], width * 0.85);
  };
  arm(0);
  arm(1);
  pen.at(x, y, 1, (p) => {
    p.form(color, (c) => shapeTrace(c, shape, r), 0);
    const f = Math.min(r * 0.62, 0.13 + r * 0.32);
    const fy = r * FACE[shape];
    const dark = distinct(color, [look.ink, look.pale], 100);
    const eye = Math.max(f * 0.15, 1.3 / p.pixel);
    for (const s of [-1, 1]) {
      const [ex, ey] = [s * f * 0.5 + gaze[0] * f * 0.32, fy + gaze[1] * f * 0.3];
      if (feel === 'shut' || feel === 'sleep' || feel === 'laugh') p.arc(dark, eye * 0.62, ex, ey, eye * 1.15, feel === 'sleep' ? 0.1 : Math.PI * 1.08, feel === 'sleep' ? Math.PI - 0.1 : Math.PI * 1.92);
      else p.disc(dark, ex, ey, eye, eye * 1.2);
      p.disc(lerpColor(color, near(look, 5, 0.6), 0.7), s * f * 0.92 + gaze[0] * f * 0.2, fy + f * 0.36 + gaze[1] * f * 0.2, eye * 1.25, eye * 0.85);
    }
    const [mx, my] = [gaze[0] * f * 0.32, fy + f * 0.34 + gaze[1] * f * 0.24];
    if (feel === 'laugh') p.form(dark, (c) => { c.arc(mx, my - f * 0.04, f * 0.27, 0, Math.PI); c.closePath(); }, 0);
    else if (feel === 'open') p.disc(dark, mx, my + f * 0.06, f * 0.12, f * 0.15);
    else p.arc(dark, Math.max(f * 0.085, 1.2 / p.pixel), mx, my - f * 0.1, f * (feel === 'shy' ? 0.15 : 0.26), 0.15 * Math.PI, 0.85 * Math.PI);
  }, turn);
}

/** Middle of a friend who stands on legs */
const standing = ({ shape, r }: Friend, leg = 0.3) => -r * (FOOT[shape] + leg);
/** Middle of a friend who sits on something */
const sitting = ({ shape, r }: Friend, seat = 0) => seat - r * FOOT[shape];

const SCENES: readonly ((stage: Stage) => void)[] = [
  (s) => { // They share an ice cream
    const { pen, look, big, small, tone } = s;
    const y = standing(big, 0.2);
    const palm: Dot = [0.52, -0.42];
    friend(s, big, -0.2, y, { hands: [[-0.2 - big.r * 1.15, y + 0.3], palm], gaze: [1, 0.3], feel: 'smile' });
    pen.poly(near(look, 34, 0.6), [[0.56, -0.62], [0.78, -0.62], [0.67, -0.36]], 0);
    for (const [k, [x, dy]] of [[0.6, -0.68], [0.74, -0.68], [0.67, -0.8]].entries()) pen.disc(tone(k + 3, 0.74), x, dy, 0.09);
    pen.disc(near(look, 2, 0.5), 0.67, -0.91, 0.034);
    pen.limb(s.line, [palm, [0.66, -0.36]], [0.03, 0.03], 0);
    const seat = small.r * 0.4;
    pen.box(tone(2, 0.5), 0.86 - seat * 2, -0.3, seat * 4, 0.3, 0.02, 0);
    friend(s, small, 0.9, standing(small, 0.4) - 0.3, { feet: [[0.9 - small.r * 0.4, -0.3], [0.9 + small.r * 0.4, -0.3]], hands: [[0.76, -0.5], null], gaze: [-1, -0.3], feel: 'laugh' });
  },
  (s) => { // A place at the window
    const { pen, look, big, small, tone } = s;
    pen.box(look.pale, -0.12, -1.28, 1.02, 0.86, 0.03, 0);
    pen.box(near(look, 210, look.night ? 0.36 : 0.76), -0.06, -1.22, 0.9, 0.74, 0, 0);
    pen.disc(near(look, 46, 0.8), 0.62, -1.02, 0.1);
    pen.form(near(look, 140, 0.5), (c) => { c.moveTo(-0.06, -0.6); c.quadraticCurveTo(0.2, -0.78, 0.45, -0.6); c.quadraticCurveTo(0.66, -0.7, 0.84, -0.62); c.lineTo(0.84, -0.48); c.lineTo(-0.06, -0.48); c.closePath(); }, 0);
    pen.box(look.pale, -0.18, -0.46, 1.14, 0.07, 0.01, 0);
    pen.box(tone(4, 0.46), -1.02, -0.17, 1.9, 0.1, 0.03, 0);
    for (const x of [-0.92, 0.72]) pen.box(tone(4, 0.4), x, -0.1, 0.08, 0.1, 0, 0);
    friend(s, big, -0.44, sitting(big, -0.16), { feet: null, hands: [null, [0.04, -0.4]], gaze: [1, 0], feel: 'shy' });
    friend(s, small, 0.38, sitting(small, -0.46), { feet: [[0.38 - small.r * 0.4, -0.35], [0.38 + small.r * 0.5, -0.35]], hands: [null, [0.38 + small.r * 1.6, -0.56]], gaze: [0.6, -0.5], feel: 'laugh' });
  },
  (s) => { // A good place to hide
    const { pen, look, big, small } = s;
    friend(s, big, 0.42, standing(big, 0.12), { gaze: [-1, 0.1], feel: 'shy' });
    pen.limb(near(look, 26, 0.36), [[0.42, 0], [0.42, -0.72]], [0.034, 0.026], 0);
    for (const [x, y, r] of [[0.42, -0.86, 0.13], [0.33, -0.76, 0.09], [0.52, -0.77, 0.09]]) pen.disc(near(look, 140, 0.44), x, y, r);
    const y = standing(small, 0.4);
    friend(s, small, -0.78, y, { hands: [[-0.78 - small.r * 0.4, y - small.r * 0.1], [-0.78 + small.r * 0.4, y - small.r * 0.1]], feel: 'laugh' });
  },
  (s) => { // One carries the other
    const { pen, big, small, line } = s;
    const y = standing(small, 0.5);
    const top = y - small.r * 1.04;
    friend(s, big, 0, top - big.r * FOOT[big.shape] + 0.01, { feet: [[-big.r * 0.5, top + 0.12], [big.r * 0.5, top + 0.12]], hands: [[-big.r * 1.35, top - big.r * 1.6], [big.r * 1.35, top - big.r * 1.6]], feel: 'laugh' });
    friend(s, small, 0, y, { hands: [[-small.r * 1.5, top], [small.r * 1.5, top]], feel: 'smile' });
    for (const x of [-1, 1]) for (const k of [0, 1]) pen.curve(withAlpha(line, 0.5), 0.022, [[x * (small.r * 2.3 + k * 0.1), -0.05 - k * 0.03], [x * (small.r * 2.7 + k * 0.1), -0.14], [x * (small.r * 2.3 + k * 0.1), -0.23]]);
  },
  (s) => { // In the evening both shadows are long
    const { pen, look, big, small } = s;
    const sun = near(look, 28, 0.66);
    pen.disc(sun, -0.95, -0.42, 0.17);
    const shade = withAlpha(look.ink, look.night ? 0.42 : 0.2);
    for (const [x, w] of [[-0.3, 0.26], [0.42, 0.11]]) pen.form(shade, (c) => { c.moveTo(x - w * 0.6, 0.01); c.lineTo(x + w * 0.6, 0.01); c.lineTo(x + 0.62 + w * 0.6, 0.19); c.quadraticCurveTo(x + 0.62, 0.23, x + 0.56 - w * 0.6, 0.19); c.closePath(); }, 0);
    friend(s, big, -0.3, standing(big, 0.24), { hands: [null, [0.42 - small.r * 1.3, -small.r * 1.9]], gaze: [1, 0.6] });
    friend(s, small, 0.42, standing(small, 0.45), { hands: [[0.42 - small.r * 1.3, -small.r * 1.9], null], gaze: [-1, -0.8], feel: 'laugh' });
  },
  (s) => { // The umbrella is for the little one
    const { pen, look, big, small, tone, line } = s;
    const rain = near(look, 205, 0.6);
    const y = standing(big, 0.24);
    for (let i = 0; i < 13; i++) {
      const [x, ry] = [-0.95 + (i * 0.37) % 1.9, -1.62 + (i * 0.23) % 0.62];
      pen.line(rain, 0.024, [x, ry], [x - 0.03, ry + 0.11]);
    }
    friend(s, big, -0.3, y, { hands: [[-0.3 - big.r * 1.1, y + 0.32], [0.58, -0.62]], gaze: [1, 0.5], feel: 'shut' });
    pen.line(line, 0.028, [0.58, -0.5], [0.58, -0.86]);
    pen.form(tone(3, 0.54), (c) => { c.arc(0.58, -0.84, 0.33, Math.PI, 0); for (let k = 3; k > 0; k--) c.quadraticCurveTo(0.58 - 0.33 + (k - 0.5) * 0.22, -0.92, 0.25 + (k - 1) * 0.22, -0.84); }, 0);
    friend(s, small, 0.66, standing(small, 0.45), { hands: [null, [0.66 + small.r * 1.6, -small.r * 1.3]], gaze: [-0.6, -0.6], feel: 'smile' });
  },
  (s) => { // A fair see-saw
    const { pen, big, small, tone } = s;
    pen.poly(tone(5, 0.42), [[-0.34, -0.26], [-0.16, 0], [-0.52, 0]], 0);
    pen.at(-0.34, -0.29, 1, (p) => p.box(tone(3, 0.52), -0.62, -0.035, 1.72, 0.07, 0.03, 0), -0.06);
    friend(s, big, -0.5, sitting(big, -0.3), { feet: null, gaze: [1, -0.1], feel: 'smile', turn: -0.05 });
    friend(s, small, 0.62, sitting(small, -0.39), { feet: [[0.62 - small.r * 0.6, -0.3], [0.62 + small.r * 0.6, -0.3]], hands: [[0.62 - small.r * 1.5, -0.39 - small.r * 2.1], [0.62 + small.r * 1.5, -0.39 - small.r * 2.1]], feel: 'laugh', gaze: [-0.6, 0] });
  },
  (s) => { // Good night
    const { pen, look, big, small, tone } = s;
    pen.box(tone(4, 0.4), -1.0, -0.78, 0.08, 0.78, 0.02, 0);
    pen.box(tone(4, 0.4), 0.7, -0.4, 0.08, 0.4, 0.02, 0);
    pen.box(look.pale, -0.94, -0.3, 1.66, 0.16, 0.03, 0);
    pen.box(tone(4, 0.4), -0.94, -0.15, 1.66, 0.08, 0, 0);
    friend(s, big, -0.24, sitting(big, -0.28) + 0.02, { feet: null, feel: 'sleep' });
    printed(pen, tone(2, 0.56), (c) => { c.moveTo(-0.24 - big.r * 1.2, -0.16); c.quadraticCurveTo(-0.24 - big.r * 0.9, -0.3 - big.r * 0.56, -0.24, -0.3 - big.r * 0.6); c.quadraticCurveTo(-0.24 + big.r * 0.95, -0.3 - big.r * 0.56, -0.24 + big.r * 1.25, -0.16); c.closePath(); }, [-1, -0.9, 0.7, -0.1], 'dots', tone(3, 0.76), 0.16);
    const y = standing(small, 0.4);
    pen.box(tone(6, 0.6), 0.84, -0.12, small.r * 2 + 0.08, 0.12, 0.02, 0);
    const x = 0.88 + small.r;
    friend(s, small, x, y - 0.12, { feet: [[x - small.r * 0.4, -0.12], [x + small.r * 0.4, -0.12]], hands: [[0.68, -0.36], null], gaze: [-1, -0.3], feel: 'shy' });
    pen.form(near(look, 48, 0.84), (c) => { c.arc(0.7, -1.2, 0.14, 0.5, Math.PI * 1.65); c.quadraticCurveTo(0.6, -1.14, 0.7 + 0.14 * Math.cos(0.5), -1.2 + 0.14 * Math.sin(0.5)); }, 0);
  },
  (s) => { // Just as tall
    const { pen, big, small, tone } = s;
    const y = standing(big, 0.2);
    const top = y - big.r * (big.shape === 'half' ? 0.57 : big.shape === 'square' ? 0.9 : big.shape === 'hexagon' ? 0.87 : 1);
    friend(s, big, -0.34, y, { gaze: [1, -0.6], feel: 'laugh', hands: [[-0.34 - big.r * 1.15, y + 0.3], null] });
    const pile = Math.max(0.2, -top - small.r * 2.1);
    const count = Math.max(2, Math.round(pile / 0.13));
    for (let i = 0; i < count; i++) pen.box(tone(i + 2, 0.46 + (i % 3) * 0.1), 0.56 - 0.2 + (i % 2) * 0.05 - (i % 3) * 0.02, -((i + 1) / count) * pile, 0.38 + (i % 3) * 0.04, pile / count + 0.004, 0.015, 0);
    friend(s, small, 0.58, -pile + standing(small, 0.3), { feet: [[0.58 - small.r * 0.4, -pile], [0.58 + small.r * 0.4, -pile]], hands: [[0.58 - small.r * 1.7, -pile - small.r * 1.8], [0.58 + small.r * 1.5, -pile - small.r * 0.9]], gaze: [-1, 0], feel: 'laugh' });
  },
  (s) => { // A hug as far as the arms go
    const { pen, look, big, small } = s;
    const y = standing(big, 0.26);
    const x = 0.1 + big.r * SIDE[big.shape] + small.r * 0.5;
    friend(s, big, 0, y, { hands: [[-big.r * 1.1, y + 0.36], null], feel: 'shut', gaze: [0.5, 0.4] });
    friend(s, small, x, standing(small, 0.5), { hands: [[x - small.r * 2.2, -small.r * 2.4], null], feel: 'shut', gaze: [-0.8, 0] });
    for (const [k, r] of [0.07, 0.1, 0.075].entries()) pen.form(near(look, 0, 0.54), (c) => heartTrace(c, x + 0.04 + (k % 2) * 0.16, -0.62 - k * 0.24, r), 0);
  },
  (s) => { // One is a good kite
    const { pen, look, big, small, tone, line } = s;
    const y = standing(big, 0.24);
    const [kx, ky] = [0.66, -1.24];
    pen.curve(line, 0.018, [[-0.4 + big.r * 1.12, y - 0.2], [0.3, -0.72], [kx, ky]]);
    friend(s, big, -0.4, y, { hands: [null, [-0.4 + big.r * 1.12, y - 0.2]], gaze: [1, -0.8], feel: 'open' });
    pen.curve(line, 0.018, [[kx, ky + small.r], [kx + 0.14, ky + 0.3], [kx + 0.02, ky + 0.44], [kx + 0.14, ky + 0.6]]);
    for (const [k, [dx, dy]] of [[0.12, 0.3], [0.05, 0.44], [0.12, 0.58]].entries()) pen.poly(tone(k + 3, 0.58), [[kx + dx, ky + dy], [kx + dx - 0.08, ky + dy - 0.05], [kx + dx - 0.08, ky + dy + 0.05], [kx + dx + 0.08, ky + dy - 0.05], [kx + dx + 0.08, ky + dy + 0.05], [kx + dx, ky + dy]], 0);
    friend(s, small, kx, ky, { feet: null, hands: [[kx - small.r * 1.9, ky - small.r * 0.5], [kx + small.r * 1.9, ky - small.r * 0.5]], feel: 'laugh', turn: 0.2 });
    for (const [x, cy] of [[-0.5, -1.5], [0.1, -1.36]]) for (const [dx, r] of [[-0.12, 0.07], [0, 0.1], [0.13, 0.07]]) pen.disc(look.night ? lerpColor(look.ink, look.pale, 0.4) : look.pale, x + dx, cy, r);
  },
  (s) => { // Off we go
    const { pen, big, small, tone, line } = s;
    const y = standing(big, 0.26);
    const seat = -0.2;
    pen.curve(line, 0.022, [[0.36 - big.r * 1.3, y + 0.3], [-0.42, -0.16], [-0.58, -0.14]]);
    pen.box(tone(4, 0.5), -1.02, seat, 0.44, 0.1, 0.02, 0);
    for (const x of [-0.92, -0.68]) { pen.disc(line, x, -0.07, 0.07); pen.disc(tone(2, 0.7), x, -0.07, 0.03); }
    friend(s, big, 0.36, y, { hands: [[0.36 - big.r * 1.3, y + 0.3], [0.36 + big.r * 1.2, y - 0.1]], feet: [[0.36 - big.r * 0.7, 0], [0.36 + big.r * 0.5, -0.04]], gaze: [0.8, 0], feel: 'smile', turn: 0.06 });
    friend(s, small, -0.82, sitting(small, seat), { feet: null, hands: [[-0.82 - small.r * 1.6, seat - small.r * 2.2], [-0.82 + small.r * 1.6, seat - small.r * 2.2]], feel: 'laugh', gaze: [0.7, 0] });
  },
];

// scheme-mode: semantic — bg tints the rooms, foregrounds for the shapes
export const bigAndSmallFriends: PatternGenerator = {
  name: 'big-and-small-friends',
  displayName: 'Big and Small Friends',
  description:
    'A very large circle and a very small triangle are best friends: they share an ice cream, the little one gets the seat at the window, a giant hides behind a thin tree, and in the evening both shadows are the same.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sizeContrast = getParam(options, paramDefs, 'sizeContrast');
    const friendship = getParam(options, paramDefs, 'friendship');
    const ground = getParam(options, paramDefs, 'ground');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.205, 50);
    const [slideX, slideY, firstScene, firstTone, firstShape] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0);

    const colors = look.brights;
    const across = 2.44;
    const down = 1.96;
    const [offX, offY] = [(slideX - 0.5) * across, 0.72 + (slideY - 0.5) * 0.3];
    const toneAt = (k: number, level: number) => toned(look, colors[wrap(Math.floor(firstTone * colors.length) + k, colors.length)], level);
    const line = night ? lerpColor(ink, pale, 0.9) : ink;

    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [c0, c1] = span(halfX, shift, across);
      for (let col = c0; col <= c1; col++) {
        const x0 = shift + (col + 0.5) * across;
        const [hue, large, little, there, tint, floor, way] = rolls(cellAt(row, col), 7);
        const serial = row * 5 + col;
        // A calm room of one colour, with a floor of the next
        const roomColor = toneAt(col * 2 + row * 3 + Math.floor(hue * 1.4), 0.76);
        const room = night ? lerpColor(bg, toned(look, roomColor, 0.34), 0.6) : lerpColor(bg, roomColor, single ? 0.2 : 0.52);
        pen.flat(room, x0 - across / 2, base - down + 0.36, across + 0.01, down + 0.01);
        const earth = night ? lerpColor(room, toned(look, roomColor, 0.5), 0.45) : lerpColor(room, toned(look, roomColor, 0.56), 0.62);
        pen.flat(earth, x0 - across / 2, base, across + 0.01, 0.36);
        if (floor < ground) {
          if (tint < 0.35) for (let i = 0; i < 5; i++) pen.disc(lerpColor(earth, room, 0.6), x0 + (i - 2) * 0.5, base + 0.17 + (i % 2) * 0.08, 0.075, 0.03);
          else if (tint < 0.7) for (let i = 0; i < 6; i++) pen.facet(lerpColor(earth, near(look, 140, 0.4), 0.6), [x0 - 1.1 + i * 0.44, base + 0.005], [x0 - 1.07 + i * 0.44, base - 0.1 - (i % 2) * 0.04], [x0 - 1.03 + i * 0.44, base + 0.005]);
          else pen.flat(lerpColor(earth, room, 0.6), x0 - across / 2, base + 0.12, across + 0.01, 0.045);
        }
        // Shapes that are clear against the room and against each other
        const pool = [0, 1, 2, 3, 4].map((k) => toneAt(serial + k + Math.floor(way * 3), single ? 0.4 : pick([0.44, 0.52, 0.6], large)));
        const bigColor = distinct(room, [...pool, pale, ink], 135);
        const smallColor = distinct(bigColor, [...pool.slice(1).filter((color) => contrastRatio(color, room) > 1.5), ...(contrastRatio(pale, room) > 1.7 ? [pale] : []), ink, pale], 90);
        const stage: Stage = {
          pen, look, line, thick: 0.05,
          tone: (k, level = 0.56) => toneAt(serial + k, level),
          big: { shape: LARGE[wrap(serial * 5 + Math.floor(firstShape * 6), LARGE.length)], color: bigColor, r: 0.49 * (0.94 + 0.06 * sizeContrast) },
          small: { shape: LITTLE[wrap(serial * 3 + Math.floor(little * 3) + Math.floor(firstShape * 6), LITTLE.length)], color: smallColor, r: 0.118 / sizeContrast },
        };
        if (there > friendship) { // Still on the way to each other
          pen.at(x0, base, 1, () => friend(stage, stage.big, 0, standing(stage.big, 0.2), { feel: 'shy', gaze: [1, 0.2] }), 0, way < 0.4);
          continue;
        }
        pen.at(x0, base, 1, () => SCENES[wrap(serial * 5 + Math.floor(firstScene * SCENES.length), SCENES.length)](stage), 0, way < 0.4);
      }
    }
    ctx.restore();
  },
};
