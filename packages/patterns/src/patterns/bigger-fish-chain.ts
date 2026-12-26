import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fishSize', label: 'Fish Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'chainDepth', label: 'Chain Depth', min: 3, max: 7, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'sideJokes', label: 'Side Jokes', min: 0, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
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

// ── Animals ─────────

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}/** How bright a colour is between ink (0) and pale (1) */

/** Like `near`, but clear instead of milky: the hue keeps its strength when it gets lighter */
function vivid(look: Look, hue: number, level: number, most = 54): string {
  if (look.single) return toned(look, look.brights[0], level);
  const { h, s } = rgbToHsl(...hexToRgb(nearestHue(look.brights, hue)));
  return rgbToHex(...hslToRgb(h, Math.min(s, most), 8 + level * 86));
}

// ── Ornament ─────────

type Print = 'plain' | 'stripes' | 'bars' | 'checks' | 'dots' | 'zigzag' | 'diamonds' | 'waves' | 'scales' | 'stars' | 'flowers' | 'tartan' | 'crosses' | 'rings';

const starTrace = (c: Ctx, x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  for (let i = 0; i < points * 2; i++) {
    const [px, py] = polar(i % 2 ? r * inner : r, turn + (i / points) * Math.PI, x, y);
    if (i) c.lineTo(px, py);
    else c.moveTo(px, py);
  }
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

// ── Fish. The head looks to the right; from the tail at -1 to the lips at 1. ─────────

interface Shape {
  /** Half height of the body */
  tall: number;
  /** Where the back is highest */
  hump: number;
  fin: 'sail' | 'spikes' | 'round' | 'long' | 'two';
  tail: 'fork' | 'fan' | 'moon';
  print: Print;
}

const SHAPES: readonly Shape[] = [
  { tall: 0.741, hump: -0.05, fin: 'spikes', tail: 'fan', print: 'scales' },
  { tall: 0.642, hump: 0.1, fin: 'sail', tail: 'fork', print: 'bars' },
  { tall: 0.785, hump: 0, fin: 'round', tail: 'fan', print: 'dots' },
  { tall: 0.675, hump: -0.1, fin: 'two', tail: 'moon', print: 'zigzag' },
  { tall: 0.719, hump: 0.05, fin: 'long', tail: 'fork', print: 'stripes' },
  { tall: 0.763, hump: -0.1, fin: 'sail', tail: 'moon', print: 'diamonds' },
  { tall: 0.664, hump: 0, fin: 'spikes', tail: 'moon', print: 'waves' },
  { tall: 0.73, hump: 0.1, fin: 'two', tail: 'fan', print: 'rings' },
  { tall: 0.697, hump: -0.05, fin: 'round', tail: 'fork', print: 'checks' },
];

type Mind = 'eager' | 'polite' | 'yawn' | 'plan';

function gulper(pen: Pen, { tall, hump, fin, tail, print }: Shape, body: string, mark: string, finColor: string, mind: Mind, bib: string | null, plain: boolean) {
  const { look } = pen;
  const { ink, pale } = look;
  const mouth = near(look, 355, 0.34);
  const fine = pen.pixel > 13;
  // Tail
  const tails: Record<Shape['tail'], readonly Dot[]> = {
    fork: [[-0.62, 0], [-1.12, -0.42], [-0.94, 0], [-1.12, 0.42]],
    fan: [[-0.6, 0], [-0.98, -0.4], [-1.1, -0.14], [-1.1, 0.14], [-0.98, 0.4]],
    moon: [[-0.62, 0], [-0.86, -0.3], [-1.2, -0.44], [-0.98, 0], [-1.2, 0.44], [-0.86, 0.3]],
  };
  pen.blob(finColor, tails[tail]);
  // Back
  const back = -tall * 0.86;
  if (fin === 'sail') pen.blob(finColor, [[-0.4, back + 0.16], [-0.42, back - 0.26], [0.1, back - 0.3], [0.3, back + 0.12]]);
  else if (fin === 'spikes') pen.poly(finColor, [[-0.5, back + 0.24], [-0.46, back - 0.12], [-0.28, back + 0.04], [-0.2, back - 0.28], [-0.04, back - 0.04], [0.06, back - 0.26], [0.18, back + 0.02], [0.3, back - 0.1], [0.34, back + 0.24]]);
  else if (fin === 'round') pen.ball(finColor, -0.1, back - 0.02, 0.32, 0.22);
  else if (fin === 'long') pen.blob(finColor, [[-0.7, back + 0.3], [-0.72, back - 0.16], [-0.1, back - 0.1], [0.44, back + 0.18]]);
  else for (const x of [-0.42, 0.04]) pen.poly(finColor, [[x - 0.1, back + 0.2], [x - 0.18, back - 0.22], [x + 0.24, back + 0.12]]);
  pen.blob(finColor, [[-0.3, tall * 0.7], [-0.46, tall + 0.2], [-0.08, tall + 0.02], [0.02, tall * 0.76]]);
  // The body with its wide open mouth: jaws at the right, the corner of the mouth further back
  const wide = mind === 'yawn' ? 1.12 : mind === 'plan' ? 0.3 : 1;
  const [up, down] = [-0.5 * wide, 0.5 * wide];
  const trace = (c: Ctx) => {
    c.moveTo(-0.72, -0.08);
    c.bezierCurveTo(-0.5, -tall * 0.9, hump - 0.3, -tall, hump, -tall);
    c.bezierCurveTo(hump + 0.4, -tall, 0.66, -tall * 0.94, 0.96, up - 0.1);
    c.quadraticCurveTo(1.08, up + 0.02, 0.94, up + 0.08);
    c.quadraticCurveTo(0.4, up * 0.62, 0.3, 0.04);
    c.quadraticCurveTo(0.42, down * 0.66, 0.9, down - 0.06);
    c.quadraticCurveTo(1.05, down, 0.92, down + 0.12);
    c.bezierCurveTo(0.6, tall * 0.96, hump + 0.4, tall, hump, tall);
    c.bezierCurveTo(hump - 0.3, tall, -0.5, tall * 0.9, -0.72, 0.08);
    c.closePath();
  };
  // Inside of the mouth
  pen.form(mouth, (c) => {
    c.moveTo(0.9, up);
    c.quadraticCurveTo(0.62, 0, 0.9, down);
    c.lineTo(0.26, down * 0.4);
    c.lineTo(0.26, up * 0.4);
    c.closePath();
  }, 0);
  if (plain) {
    pen.form(body, trace);
    pen.clip(trace, () => pen.disc(light(look, body, 0.4), 0.1, tall * 0.92, 0.9, tall * 0.62));
  } else printed(pen, body, trace, [-0.8, -tall - 0.05, 0.02, tall + 0.05], print, mark, 0.34);
  if (fine) {
    // Gills
    pen.arc(deep(look, body, 0.36), 0.035, -0.2, 0.04, tall * 0.56, -0.8, 0.8);
    // Lips
    pen.stroke(light(look, body, 0.4), 0.07, (c) => {
      c.moveTo(0.96, up);
      c.quadraticCurveTo(0.38, up * 0.6, 0.28, 0.04);
      c.quadraticCurveTo(0.4, down * 0.68, 0.92, down);
    });
  }
  pen.blob(finColor, [[-0.04, 0.12], [-0.36, 0.08], [-0.4, 0.36], [-0.08, 0.32]]);
  // Eye
  const [ex, ey] = [0.3, -tall * 0.66];
  if (mind === 'yawn' || mind === 'polite') {
    pen.disc(light(look, body, 0.4), ex, ey, 0.13);
    pen.arc(ink, 0.045, ex, mind === 'yawn' ? ey - 0.03 : ey + 0.04, 0.09, mind === 'yawn' ? 0 : Math.PI, mind === 'yawn' ? Math.PI : TAU);
  } else {
    pen.ball(pale, ex, ey, 0.14);
    pen.disc(ink, ex + 0.04, ey + 0.01, 0.075);
    if (mind === 'plan') pen.line(ink, 0.06, [ex - 0.16, ey - 0.2], [ex + 0.16, ey - 0.1]);
  }
  if (bib && fine) {
    // A napkin, because one is polite
    pen.poly(bib, [[0.2, tall * 0.62], [0.66, tall * 0.62 - 0.06], [0.52, tall + 0.32], [0.36, tall + 0.22], [0.22, tall + 0.34]]);
    pen.disc(finColor, 0.42, tall * 0.92, 0.05);
  }
}

// scheme-mode: semantic — a calm sea, and fish in the clear colours of the palette
export const biggerFishChain: PatternGenerator = {
  name: 'bigger-fish-chain',
  displayName: 'Bigger Fish Chain',
  description:
    'Each fish is about to be eaten by a bigger one, and all of them say please: the smallest has a plan, one wears the next as a hat, and the biggest is only yawning.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const fishSize = getParam(options, paramDefs, 'fishSize');
    const chainDepth = getParam(options, paramDefs, 'chainDepth');
    const sideJokes = getParam(options, paramDefs, 'sideJokes');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.118, 24);
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.03);
    const by = (level: number) => toned(look, brights[0], level);

    const sea = single ? by(night ? 0.14 : 0.82) : night ? lerpColor(near(look, 215, 0.22), ink, 0.3) : lerpColor(vivid(look, 195, 0.78, 56), pale, 0.16);
    const paints = (single ? [by(0.94), by(0.3), by(0.56), by(0.2)] : [near(look, 5, 0.56), near(look, 45, 0.78), near(look, 215, 0.36), near(look, 335, 0.64), near(look, 160, 0.44), near(look, 25, 0.68), pale]);
    const swell = [lerpColor(sea, single ? by(0.5) : near(look, 210, 0.5), 0.16), lerpColor(sea, pale, night ? 0.05 : 0.22)];

    const [wide, high] = [7.4, 2.9];
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * high];
    pen.flat(sea, -halfX, -halfY, halfX * 2, halfY * 2);
    const [r0, r1] = [Math.floor((-halfY - offY - 2) / high), Math.ceil((halfY - offY + 2) / high)];
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * high;
      const [k0, k1] = span(halfX, offX, wide / 3);
      pen.form(swell[wrap(row, 2)], (c) => {
        const step = wide / 3;
        c.moveTo(offX + k0 * step, y - 1.0);
        for (let k = k0; k < k1; k++) c.quadraticCurveTo(offX + (k + 0.5) * step, y - 1.0 + (wrap(k, 2) ? 0.5 : -0.5), offX + (k + 1) * step, y - 1.0);
        for (let k = k1; k > k0; k--) c.quadraticCurveTo(offX + (k - 0.5) * step, y + 0.3 + (wrap(k, 2) ? 0.5 : -0.5), offX + (k - 1) * step, y + 0.3);
        c.closePath();
      }, 0);
    }
    for (let row = r0; row <= r1; row++) {
      const flip = wrap(row, 2) === 1;
      const y = offY + row * high;
      const shift = offX + wrap(row, 4) * wide * 0.37;
      const [c0, c1] = span(halfX, shift, wide);
      for (let col = c0; col <= c1; col++) {
        const x = shift + col * wide;
        if (Math.abs(x) > halfX + 6) continue;
        const own = rolls(cellAt(col, row), 14);
        const serial = col * 2 + row * 3 + Math.floor(first * 60);
        const joke = own[0] < sideJokes;
        const hat = joke && wrap(serial, 3) === 0;
        // Few and large bubbles
        for (const [i, a] of own.slice(10, 12).entries()) {
          const [bx, by2, r] = [x + (flip ? -1 : 1) * (1.6 + i * 1.5 + a), y - 1.36 + a * 0.3, 0.13 + a * 0.12];
          pen.disc(lerpColor(sea, pale, 0.4), bx, by2, r);
          pen.disc(pale, bx - r * 0.3, by2 - r * 0.3, r * 0.22);
        }
        pen.at(x, y, fishSize, (p) => {
          // From the biggest to the smallest, on a bow
          let [px, py] = [-2.4, 0];
          const lean = wrap(serial, 2) ? 1 : -1;
          let turn = 0.3 * lean;
          let size = 1.42;
          const list: { px: number; py: number; turn: number; size: number; i: number; hat: boolean }[] = [];
          for (let i = 0; i < chainDepth; i++) {
            const sits = hat && i === 2;
            if (sits) {
              // Instead of being next, it is a hat
              const prev = list[i - 1];
              const top = polar(prev.size * 0.86, prev.turn - Math.PI / 2 + 0.1, prev.px, prev.py);
              list.push({ px: top[0], py: top[1], turn: prev.turn, size: size * 0.86, i, hat: true });
              continue;
            }
            list.push({ px, py, turn, size, i, hat: false });
            const next = size * 0.67;
            const ahead = turn - 0.17 * lean;
            [px, py] = polar(next * 0.86, ahead, ...polar(size * 0.84, turn, px, py));
            turn = ahead;
            size = next;
          }
          for (const one of list) {
            const body = distinct(sea, [paints[wrap(serial + one.i * 2, paints.length)], paints[wrap(serial + one.i * 2 + 1, paints.length)], ...paints], 60);
            const mark = distinct(body, [paints[wrap(serial + one.i * 2 + 3, paints.length)], pale, ink], 100);
            const fin = distinct(body, [paints[wrap(serial + one.i * 2 + 1, paints.length)], pale, deep(look, body, 0.4)], 70);
            const last = one.i === chainDepth - 1;
            const mind: Mind = one.i === 0 ? 'yawn' : last ? 'plan' : one.hat || (one.i + serial) % 2 ? 'polite' : 'eager';
            p.at(one.px, one.py, one.size, (q) => {
              gulper(q, SHAPES[wrap(serial * 2 + one.i, SHAPES.length)], body, mark, fin, mind, joke && one.i > 0 && !last && !one.hat ? distinct(body, [pale, ink], 80) : null, one.i % 2 === 1);
              if (last && joke) {
                // The plan: a fork
                q.line(ink, 0.09, [0.2, 0.5], [1.3, 0.3]);
                for (const d of [-0.16, 0, 0.16]) q.line(ink, 0.07, [1.3, 0.3 + d], [1.66, 0.24 + d]);
                q.line(ink, 0.07, [1.3, 0.12], [1.3, 0.48]);
              }
            }, one.turn);
          }
        }, 0, flip);
      }
    }
    ctx.restore();
  },
};
