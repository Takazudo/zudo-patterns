import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'henSize', label: 'Hen Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'storySteps', label: 'Story Steps', min: 3, max: 9, step: 1, defaultValue: 9 },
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

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}/** How bright a colour is between ink (0) and pale (1) */
const levelOf = ({ ink, pale }: Look, color: string) => Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / Math.max(0.05, Math.log(lightness(pale) / lightness(ink)))));

/** At least five clear colours for cloth, all easy to tell from what lies behind */
function clothsOf(look: Look, behind: string): string[] {
  const { brights, single, pale, ink } = look;
  const base = single ? [0.5, 0.78, 0.3, 0.64, 0.9].map((level) => toned(look, brights[0], level)) : brights.length < 5 ? Array.from({ length: 6 }, (_, i) => toned(look, brights[i % brights.length], [0.56, 0.74, 0.42][Math.floor(i / brights.length) % 3])) : brights;
  return base.map((color) => {
    const own = toned(look, color, Math.max(0.42, Math.min(0.84, levelOf(look, color))));
    return distinct(behind, [own, light(look, own, 0.4), deep(look, own, 0.4), pale, ink], 60);
  });
}

/** Like `near`, but clear instead of milky: the hue keeps its strength when it gets lighter */
function vivid(look: Look, hue: number, level: number, most = 54): string {
  if (look.single) return toned(look, look.brights[0], level);
  const { h, s } = rgbToHsl(...hexToRgb(nearestHue(look.brights, hue)));
  return rgbToHex(...hslToRgb(h, Math.min(s, most), 8 + level * 86));
}

// ── The news, about one unit to each side ─────────

interface News {
  look: Look;
  gold: string;
  green: string;
  red: string;
  shell: string;
  paper: string;
}

const eggShape = (x: number, y: number, r: number) => (c: Ctx) => {
  c.moveTo(x, y - r);
  c.bezierCurveTo(x + r * 0.62, y - r, x + r * 0.8, y - r * 0.1, x + r * 0.78, y + r * 0.22);
  c.bezierCurveTo(x + r * 0.74, y + r * 1.1, x - r * 0.74, y + r * 1.1, x - r * 0.78, y + r * 0.22);
  c.bezierCurveTo(x - r * 0.8, y - r * 0.1, x - r * 0.62, y - r, x, y - r);
};

function egg(pen: Pen, color: string, x: number, y: number, r: number) {
  pen.form(color, eggShape(x, y, r));
  pen.disc(light(pen.look, color, 0.6), x - r * 0.3, y - r * 0.35, r * 0.13, r * 0.24, 0.5);
}

function dragon(pen: Pen, { look, green, red, gold }: News, fire: number) {
  const belly = light(look, green, 0.5);
  pen.limb(green, [[-0.3, 0.6], [-0.8, 0.66], [-0.95, 0.3], [-0.74, 0.16]], [0.2, 0.16, 0.1, 0.03]);
  for (const s of [-1, 1]) pen.poly(s < 0 ? deep(look, red, 0.2) : red, [[-0.12 + s * 0.05, 0.12], [-0.5 + s * 0.12, -0.78], [-0.32 + s * 0.12, -0.52], [-0.14 + s * 0.14, -0.8], [0.02 + s * 0.12, -0.4], [0.12, 0]]);
  pen.blob(green, [[0.1, -0.3], [0.34, 0.1], [0.34, 0.6], [0, 0.82], [-0.36, 0.7], [-0.34, 0.24], [-0.12, -0.1]]);
  pen.disc(belly, 0.1, 0.4, 0.17, 0.3);
  for (const x of [-0.2, 0.16]) pen.ball(green, x, 0.8, 0.17, 0.09);
  for (const [x, y] of [[-0.24, 0.02], [-0.4, 0.3], [-0.08, -0.22]]) pen.poly(gold, [[x - 0.03, y - 0.09], [x - 0.18, y - 0.05], [x - 0.06, y + 0.12]]);
  pen.blob(green, [[-0.1, -0.66], [0.2, -0.76], [0.4, -0.56], [0.74, -0.5], [0.78, -0.26], [0.4, -0.16], [0.02, -0.24]]);
  for (const x of [-0.04, 0.12]) pen.poly(gold, [[x - 0.06, -0.66], [x - 0.1, -0.94], [x + 0.08, -0.7]]);
  pen.disc(look.ink, 0.3, -0.52, 0.055, 0.075);
  pen.disc(look.ink, 0.7, -0.42, 0.03);
  if (fire) pen.blob(gold, [[0.78, -0.4], [1.0, -0.56], [0.98, -0.42], [1.16, -0.36], [0.98, -0.28], [1.0, -0.16]]);
}

/** From a small egg to a town in flames, step by step */
function newsPicture(pen: Pen, step: number, news: News) {
  const { look, gold, red, shell, green } = news;
  const { ink } = look;
  const crown = (x: number, y: number, r: number) => pen.poly(red, [[x - r, y], [x - r * 1.15, y - r * 1.1], [x - r * 0.45, y - r * 0.55], [x, y - r * 1.4], [x + r * 0.45, y - r * 0.55], [x + r * 1.15, y - r * 1.1], [x + r, y]]);
  const shine = (x: number, y: number, r: number, count = 8) => {
    for (let i = 0; i < count; i++) {
      const a = (i / count) * TAU;
      pen.line(gold, 0.09, polar(r, a, x, y), polar(r * 1.28, a, x, y));
    }
  };
  const crack = (r: number) => pen.line(ink, 0.05, [-r * 0.72, 0], [-r * 0.4, -r * 0.2], [-r * 0.12, r * 0.08], [r * 0.16, -r * 0.18], [r * 0.42, r * 0.06], [r * 0.74, -r * 0.1]);
  if (step === 0) egg(pen, shell, 0, 0.05, 0.4);
  else if (step === 1) {
    egg(pen, shell, 0, 0.05, 0.78);
    for (const [x, y] of [[-0.28, 0.3], [0.2, 0.42], [0.3, -0.1], [-0.05, 0.02]]) pen.disc(near(look, 30, 0.6), x, y, 0.08);
  } else if (step === 2) {
    shine(0, 0, 0.78);
    egg(pen, gold, 0, 0, 0.62);
  } else if (step === 3) {
    egg(pen, gold, 0, 0.22, 0.68);
    crown(0, -0.38, 0.36);
    for (const s of [-1, 1]) pen.form(red, (c) => starTrace(c, s * 0.8, -0.3, 0.17), 0);
  } else if (step === 4) {
    for (const [x, y] of [[-0.42, -0.05], [0, -0.22], [0.42, -0.05], [-0.2, 0.06], [0.24, 0.08]]) egg(pen, gold, x, y, 0.3);
    pen.box(near(look, 24, 0.42), -0.8, 0.1, 1.6, 0.66, 0.08);
    for (const x of [-0.5, 0.5]) pen.flat(gold, x - 0.07, 0.1, 0.14, 0.66);
    pen.box(gold, -0.13, 0.22, 0.26, 0.24, 0.04);
  } else if (step === 5) {
    egg(pen, green, 0, 0.05, 0.82);
    pen.clip(eggShape(0, 0.05, 0.82), () => printArea(pen, 'scales', [-0.8, -0.8, 0.8, 1], deep(look, green, 0.35), 0.3));
    pen.poly(ink, [[-0.3, -0.24], [-0.04, -0.36], [0.3, -0.2], [0.04, -0.02]], 0);
    for (const x of [-0.08, 0.1]) pen.disc(gold, x, -0.2, 0.055, 0.075);
  } else if (step === 6) {
    pen.at(0, -0.28, 0.72, (p) => dragon(p, news, 0));
    pen.form(shell, (c) => {
      c.moveTo(-0.62, 0.12);
      for (const [x, y] of [[-0.36, 0.3], [-0.12, 0.1], [0.12, 0.3], [0.38, 0.1], [0.62, 0.26]]) c.lineTo(x, y);
      c.bezierCurveTo(0.6, 0.95, -0.6, 0.95, -0.62, 0.12);
    });
    crack(0);
  } else if (step === 7) dragon(pen, news, 1);
  else {
    // It has come for the whole farm
    pen.at(-0.24, -0.22, 0.84, (p) => dragon(p, news, 1));
    for (const [x, h] of [[0.34, 0.36], [0.72, 0.28]]) {
      pen.box(look.pale, x - 0.15, 0.86 - h, 0.3, h);
      pen.poly(red, [[x - 0.22, 0.86 - h], [x, 0.86 - h - 0.24], [x + 0.22, 0.86 - h]]);
    }
    for (const x of [0.2, 0.54, 0.9]) pen.blob(gold, [[x, 0.9], [x - 0.12, 0.72], [x - 0.04, 0.6], [x, 0.4], [x + 0.08, 0.62], [x + 0.12, 0.76]]);
  }
}

/** The new rooster: an alarm clock with a comb */
function newRooster(pen: Pen, { look, red, gold }: News) {
  for (const x of [-0.24, 0, 0.24]) pen.ball(red, x, -0.66 - (x ? 0 : 0.08), 0.17);
  for (const s of [-1, 1]) {
    pen.limb(look.ink, [[s * 0.36, 0.5], [s * 0.5, 0.82]], [0.06, 0.05]);
    pen.form(gold, (c) => c.arc(s * 0.5, -0.46, 0.24, s < 0 ? Math.PI * 0.75 : Math.PI * 1.25, s < 0 ? Math.PI * 1.75 : Math.PI * 0.25));
  }
  pen.ball(red, 0, 0.06, 0.64);
  pen.ball(look.pale, 0, 0.06, 0.48);
  for (let i = 0; i < 12; i++) pen.line(look.ink, 0.045, polar(0.38, (i / 12) * TAU, 0, 0.06), polar(0.43, (i / 12) * TAU, 0, 0.06));
  pen.line(look.ink, 0.08, [-0.2, -0.12], [0, 0.06], [0.05, -0.26]);
  pen.poly(gold, [[-0.1, 0.18], [0.1, 0.18], [0, 0.34]]);
}

// ── Balloons, about one unit to each side ─────────

type Outline = (c: Ctx, tail: number) => void;
const oval: Outline = (c, tail) => {
  const a = Math.PI / 2 - tail * 0.35;
  c.moveTo(tail * 0.4, 1.26);
  c.lineTo(Math.cos(a - 0.2) * 1.02, Math.sin(a - 0.2) * 0.98);
  c.ellipse(0, 0, 1.02, 0.98, 0, a - 0.2, a + 0.2 - TAU, true);
  c.closePath();
};
const OUTLINES: readonly Outline[] = [
  oval,
  (c, tail) => { // Cloud
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * TAU + 1.75;
      const [x, y] = polar(0.78, a);
      if (i === 0 && tail) c.moveTo(tail * 0.4, 1.26);
      c.arc(x, y, 0.36, a - 1.15, a + 1.1);
    }
    c.closePath();
  },
  (c, tail) => { // Box
    c.moveTo(tail * 0.4, 1.26);
    c.lineTo(0.02, 0.92);
    c.arcTo(-1.02, 0.92, -1.02, 0, 0.26);
    c.arcTo(-1.02, -0.96, 0, -0.96, 0.26);
    c.arcTo(1.02, -0.96, 1.02, 0, 0.26);
    c.arcTo(1.02, 0.92, 0.3, 0.92, 0.26);
    c.lineTo(0.3, 0.92);
    c.closePath();
  },
  (c, tail) => { // Shout
    for (let i = 0; i < 26; i++) {
      const a = (i / 26) * TAU + Math.PI / 2 - 0.12;
      if (i === 1) c.lineTo(tail * 0.4, 1.34);
      else c.lineTo(...polar(i % 2 ? 1.16 : 0.92, a));
    }
    c.closePath();
  },
];

// ── Hens. They look to the right, stand on y = 0 and are one unit high. ─────────

interface Plumage {
  base: string;
  mark: string;
  wing: string;
  tail: string;
  print: Print;
  neck: string;
}

type Attitude = 'tell' | 'shock' | 'whisper' | 'proud' | 'faint' | 'back';
const ATTITUDES: readonly Attitude[] = ['whisper', 'shock', 'tell', 'proud', 'faint', 'tell', 'back', 'shock'];

function hen(pen: Pen, { look, red, gold }: News, { base, mark, wing, tail, print, neck }: Plumage, attitude: Attitude, rooster = false) {
  const back = attitude === 'back' ? -1 : 1;
  const [hx, hy] = attitude === 'faint' ? [0.12, -0.8] : attitude === 'tell' ? [0.36, -0.86] : attitude === 'shock' ? [0.18, -0.98] : [0.24, -0.92];
  for (const x of [-0.08, 0.1]) {
    pen.line(gold, 0.045, [x, -0.2], [x + 0.01, -0.01]);
    pen.line(gold, 0.04, [x - 0.06, 0], [x + 0.01, -0.02], [x + 0.1, 0]);
  }
  // Tail
  const plumes = rooster ? 5 : 3;
  for (let i = 0; i < plumes; i++) {
    const t = i / (plumes - 1);
    const long = rooster ? 0.5 : 0.3;
    pen.limb(i % 2 ? mark : tail, [[-0.3, -0.5], [-0.42 - long * 0.5 * (0.5 + t * 0.5), -0.78 + t * 0.2], [-0.42 - long * (0.4 + t * 0.6), -0.86 + t * 0.44 + (rooster ? 0.14 : 0)]], [0.1, 0.09, 0.035]);
  }
  const body: Dot[] = [[hx - 0.12, hy + 0.02], [hx + 0.1, hy + 0.12], [0.36, -0.52], [0.32, -0.28], [0.04, -0.13], [-0.28, -0.22], [-0.44, -0.46], [-0.36, -0.6], [-0.08, -0.6]];
  pen.blob(base, body);
  pen.clip((c) => traceSmooth(c, body), () => {
    printArea(pen, print, [-0.5, -0.66, 0.42, -0.08], mark, 0.13);
    pen.blob(neck, [[hx - 0.3, hy - 0.1], [hx + 0.3, hy - 0.1], [0.42, -0.6], [0.2, -0.52], [0.02, -0.56]], 0);
  });
  // Head
  pen.at(hx, hy, 1, (h) => {
    for (const [x, y, r] of [[-0.07, -0.13, 0.055], [0.01, -0.165, 0.07], [0.09, -0.13, 0.05]]) h.ball(red, x, y, r * (rooster ? 1.35 : 1));
    h.ball(red, 0.1, 0.13, 0.04, 0.07);
    const open = attitude === 'tell' || attitude === 'shock';
    if (open) h.poly(gold, [[0.1, 0.0], [0.23, 0.07], [0.1, 0.08]]);
    h.poly(gold, [[0.1, -0.06], [0.27, open ? -0.03 : 0.03], [0.1, 0.05]]);
    h.ball(neck, 0, 0, 0.145, 0.14);
    const line = distinct(neck, [look.ink, look.pale], 90);
    if (attitude === 'shock') {
      h.disc(distinct(neck, [look.pale, look.ink], 50), 0.045, -0.02, 0.06);
      h.disc(distinct(look.pale, [look.ink], 50), 0.055, -0.02, 0.028);
      h.line(line, 0.022, [-0.02, -0.11], [0.08, -0.12]);
    } else if (attitude === 'faint' || attitude === 'proud') h.arc(line, 0.025, 0.045, attitude === 'faint' ? -0.03 : 0, 0.04, attitude === 'faint' ? 0 : Math.PI, attitude === 'faint' ? Math.PI : TAU);
    else h.disc(line, 0.05, -0.025, 0.028, 0.036);
  }, attitude === 'faint' ? -0.7 : attitude === 'tell' ? 0.1 : 0, back < 0);
  // Wing: at the beak, on the hip, thrown up or at the brow
  if (attitude === 'whisper' || attitude === 'tell') pen.limb(wing, [[0.0, -0.42], [0.26, -0.44], [hx + 0.27, hy + 0.17]], [0.12, 0.1, 0.04]);
  else if (attitude === 'shock') for (const s of [0, 1]) pen.limb(s ? wing : deep(look, wing, 0.15), [[-0.08, -0.44], [-0.28 + s * 0.1, -0.7], [-0.44 + s * 0.16, -0.98 + s * 0.04]], [0.11, 0.1, 0.03]);
  else if (attitude === 'faint') pen.limb(wing, [[-0.04, -0.46], [0.2, -0.66], [hx + 0.1, hy - 0.16]], [0.12, 0.09, 0.05]);
  else pen.blob(wing, [[0.14, -0.5], [-0.06, -0.54], [-0.34, -0.44], [-0.36, -0.3], [-0.1, -0.24], [0.12, -0.32]]);
}

// scheme-mode: semantic — bg becomes the yard, foregrounds plumage, fence and news
export const chickenGossipYard: PatternGenerator = {
  name: 'chicken-gossip-yard',
  displayName: 'Chicken Gossip Yard',
  description:
    'In the yard the news goes from hen to hen and grows on the way: an egg becomes an egg of gold, then a dragon, the rooster hears that he has been replaced, and a chick knows the truth and is not asked.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const balloonSize = getParam(options, paramDefs, 'balloonSize');
    const henSize = getParam(options, paramDefs, 'henSize');
    const storySteps = getParam(options, paramDefs, 'storySteps');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.2, 54);
    const [slideX, slideY, firstStep, hue, firstHen] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.022);

    const [WIDE, HIGH] = [1.36, 2.14];
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * 0.7 + 0.9];
    const yard = [95, 40, 150][Math.floor(hue * 3)];
    const grounds = night
      ? [0.2, 0.34].map((by) => lerpColor(bg, vivid(look, yard, 0.4), by))
      : single
        ? [0.14, 0.3].map((by) => lerpColor(pale, look.brights[0], by))
        : [lerpColor(vivid(look, yard, 0.74, 60), pale, 0.42), lerpColor(vivid(look, yard, 0.66, 60), pale, 0.2)];
    const wall = night ? lerpColor(bg, vivid(look, 215, 0.36), 0.32) : single ? lerpColor(pale, look.brights[0], 0.5) : lerpColor(vivid(look, 205, 0.7), pale, 0.18);
    const news: News = { look, gold: near(look, 44, 0.74), green: near(look, 140, 0.52), red: near(look, 4, 0.5), shell: lerpColor(pale, near(look, 34, 0.76), 0.16), paper: single ? pale : lerpColor(pale, vivid(look, 46, 0.9), 0.12) };
    const cloths = clothsOf(look, grounds[0]);
    const brown = near(look, 22, 0.4);
    const birds: Plumage[] = ([
      [pale, ink, 'scales'], [near(look, 26, 0.5), brown, 'bars'], [ink, pale, 'dots'], [near(look, 44, 0.74), brown, 'diamonds'],
      [cloths[0], pale, 'stripes'], [lerpColor(ink, pale, 0.6), ink, 'waves'], [cloths[1 % cloths.length], news.gold, 'checks'], [pale, near(look, 4, 0.5), 'dots'],
      [brown, news.gold, 'scales'], [cloths[2 % cloths.length], pale, 'zigzag'], [near(look, 345, 0.68), pale, 'flowers'], [lerpColor(ink, pale, 0.18), near(look, 200, 0.6), 'bars'],
    ] as const).map(([a, b, print], i) => {
      const base = distinct(grounds[1], [distinct(grounds[0], [a, pale, ink], 40), ink, pale], 40);
      const mark = distinct(base, [b, pale, ink], 70);
      return { base, mark, print, wing: i % 3 ? deep(look, base, 0.22) : light(look, base, 0.3), tail: i % 2 ? mark : deep(look, base, 0.35), neck: i % 3 === 1 ? mark : light(look, base, 0.12) };
    });

    const [r0, r1] = span(halfY, offY, HIGH, 1);
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * HIGH;
      const top = y - HIGH + 0.24;
      // Wall of the barn, fence, two tones of ground
      pen.flat(wall, -halfX - 0.1, top, halfX * 2 + 0.2, HIGH);
      const [p0, p1] = span(halfX, offX, 0.33, 0);
      const board = lerpColor(wall, night ? ink : pale, night ? 0.4 : 0.3);
      for (let i = p0; i <= p1; i++) {
        const x = offX + i * 0.33;
        pen.poly(board, [[x - 0.12, y - 0.3], [x - 0.12, y - 0.96], [x, y - 1.08], [x + 0.12, y - 0.96], [x + 0.12, y - 0.3]], 0);
      }
      for (const dy of [-0.82, -0.52]) pen.flat(lerpColor(board, wall, 0.35), -halfX - 0.1, y + dy, halfX * 2 + 0.2, 0.09);
      pen.flat(grounds[0], -halfX - 0.1, y - 0.34, halfX * 2 + 0.2, 0.6);
      pen.form(grounds[1], (c) => {
        c.moveTo(-halfX - 0.1, y - 0.12);
        const [g0, g1] = span(halfX, offX, 0.66, 0);
        for (let i = g0; i <= g1; i++) c.quadraticCurveTo(offX + (i + 0.5) * 0.66, y - 0.2, offX + (i + 1) * 0.66, y - 0.1);
        c.lineTo(halfX + 0.1, y + 0.25);
        c.lineTo(-halfX - 0.1, y + 0.25);
        c.closePath();
      }, 0);
    }
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * HIGH;
      const way = wrap(row, 2) ? -1 : 1;
      const [c0, c1] = span(halfX, offX + wrap(row, 2) * WIDE * 0.4, WIDE, 1);
      const start = Math.floor(firstStep * 9) + row * 4;
      const cells = Array.from({ length: c1 - c0 + 1 }, (_, i) => c0 + i);
      for (const layer of [0, 1]) for (const col of cells) {
        const x = offX + wrap(row, 2) * WIDE * 0.4 + col * WIDE;
        const roll = rolls(placeAt(row, col), 6);
        const serial = way * col + start;
        // One place in ten belongs to the rooster and the chick
        const turn = wrap(serial, 10);
        const rooster = turn === 9;
        const step = Math.round((wrap(turn, storySteps) / Math.max(1, storySteps - 1)) * 8);
        const attitude: Attitude = rooster ? 'shock' : ATTITUDES[wrap(serial * 3 + Math.floor(roll[0] * 2), ATTITUDES.length)];
        if (layer === 0) {
          // Corn and buckets
          for (let i = 0; i < 5; i++) pen.disc(news.gold, x - 0.5 + wrap(roll[1] + i * 0.37, 1) * 1.1, y + 0.05 + wrap(roll[2] + i * 0.61, 1) * 0.14, 0.032, 0.024, i);
          if (roll[3] < 0.3 && !rooster) pen.at(x + WIDE / 2, y - 0.04, 1, (p) => {
            const tin = lerpColor(ink, pale, 0.55);
            p.arc(tin, 0.03, 0, -0.26, 0.15, Math.PI, TAU);
            p.poly(tin, [[-0.17, -0.26], [0.17, -0.26], [0.12, 0], [-0.12, 0]]);
            p.ball(news.gold, 0, -0.26, 0.17, 0.05);
          });
          pen.disc(withAlpha(ink, 0.14), x, y + 0.01, 0.42 * henSize, 0.06);
          const plumage = birds[wrap(serial + Math.floor(firstHen * 12) + row * 5, birds.length)];
          pen.at(x - way * 0.06, y, 0.98 * henSize, (p) => hen(p, news, plumage, attitude, rooster), 0, way < 0);
          continue;
        }
        const ox = OUTLINES[rooster ? 3 : step > 6 ? 3 : wrap(serial, 3)];
        pen.at(x + way * 0.02, y - 1.13 - 0.5 * balloonSize - (henSize - 1) * 0.6, balloonSize, (p) => {
          p.ctx.save();
          p.ctx.scale(0.62, 0.45);
          const wide = new Pen(ctx, look, p.pixel * 0.53, 0.05);
          wide.form(rooster ? news.red : step > 6 ? news.gold : news.paper, (c) => ox(c, way * 0.7), 0.055, ink);
          if (rooster || step > 6) p.form(news.paper, (c) => c.ellipse(0, 0, 0.8, 0.78, 0, 0, TAU), 0);
          p.ctx.restore();
          p.at(0, 0, 0.4, (q) => (rooster ? newRooster(q, news) : newsPicture(q, step, news)), 0, false, 0.06);
        });
        // The chick knows it, but nobody asks
        if (rooster || roll[4] < 0.12) {
          const cx = x + way * WIDE * 0.5;
          pen.at(cx, y + 0.12, 0.34, (p) => {
            const yellow = near(look, 48, 0.8);
            for (const s of [-0.1, 0.1]) p.line(news.gold, 0.06, [s, -0.2], [s, 0], [s + 0.1, 0]);
            p.ball(yellow, 0, -0.46, 0.34, 0.32);
            p.ball(yellow, 0.1, -0.86, 0.25);
            p.poly(news.red, [[0.32, -0.92], [0.52, -0.84], [0.32, -0.77]]);
            p.disc(ink, 0.18, -0.9, 0.045);
            p.limb(deep(look, yellow, 0.2), [[-0.08, -0.5], [-0.3, -0.42]], [0.12, 0.05]);
          }, 0, way < 0, 0.06);
          pen.form(news.paper, (c) => {
            c.ellipse(cx, y - 0.52, 0.2, 0.18, 0, 0, TAU);
            c.moveTo(cx - 0.05, y - 0.37);
            c.lineTo(cx + way * 0.05, y - 0.26);
            c.lineTo(cx + 0.07, y - 0.37);
          }, 0.03, ink);
          pen.at(cx, y - 0.52, 0.15, (p) => egg(p, distinct(news.paper, [lerpColor(news.shell, news.gold, 0.4), ink], 40), 0, 0, 0.75), 0, false, 0.1);
        }
      }
    }
    ctx.restore();
  },
};
