import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shapeSize', label: 'Shape Size', min: 0.75, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'furnitureKinds', label: 'Furniture Kinds', min: 4, max: 13, step: 1, defaultValue: 13 },
  { type: 'slider', key: 'cooks', label: 'Cooks', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** Counts through the repeats of a row that can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.floor((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.ceil((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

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
    skins: warm ? ['#f2c6a4', '#8f5c40', '#d9a07a', '#6f4532', '#c98c61', '#f0b994', '#a86f4c'] : tones([0.98, 0.7, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#a85f30', '#d9a24e', '#26211f'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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
    readonly rim = 0.012,
  ) {}
  /** The same drawing plane moved, turned and scaled. Small things get a slightly thinner rim. */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim / size ** 0.75) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim));
    ctx.restore();
  }
  form(color: Paint, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim * 2, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' && color.startsWith('#') ? deep(look, color, 0.74) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: Paint, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: Paint, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: Paint, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: Paint, ...points: Dot[]) {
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
    if (rim > 0) paint(deep(look, color, 0.74), Math.max(rim, 0.6 / pixel));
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

interface Room {
  pen: Pen;
  look: Look;
  black: string;
  white: string;
  /** Three strong colours that stand out from the field behind */
  a: string;
  b: string;
  c: string;
  cook: ((pen: Pen, x: number, y: number, act: Act, mirror?: boolean) => void) | null;
  tilt: number;
}

// ── Cooks from a circle, a triangle and some bars: 0.62 tall, feet at y = 0 ─────────

type Body = 'triangle' | 'square' | 'bow';
interface Act {
  body: Body;
  hands: readonly [Dot, Dot];
  mood?: 'smile' | 'sour' | 'open';
  sits?: boolean;
  lean?: number;
}

function drawCook(pen: Pen, { black, white, look }: Room, skin: string, coat: string, trousers: string, { body, hands, mood = 'smile', sits = false, lean = 0 }: Act) {
  pen.at(0, 0, 1, (p) => {
    if (sits) for (const x of [-0.05, 0.05]) {
      p.line(trousers, 0.05, [x, -0.2], [x + 0.13, -0.19], [x + 0.13, -0.02]);
      p.flat(black, x + 0.105, -0.03, 0.09, 0.036);
    }
    else for (const s of [-1, 1]) {
      p.line(trousers, 0.05, [s * 0.05, -0.22], [s * 0.06, -0.03]);
      p.flat(black, s * 0.06 - (s < 0 ? 0.06 : 0.026), -0.034, 0.086, 0.036);
    }
    for (const [i, [hx, hy]] of hands.entries()) {
      const start: Dot = [(i ? 1 : -1) * 0.05, -0.37];
      p.line(coat, 0.042, start, [hx, hy]);
      p.disc(skin, hx, hy, 0.027);
    }
    if (body === 'triangle') p.poly(coat, [[0, -0.46], [0.15, -0.17], [-0.15, -0.17]]);
    else if (body === 'square') p.box(coat, -0.105, -0.41, 0.21, 0.24);
    else p.form(coat, (c) => {
      c.arc(0, -0.17, 0.15, Math.PI, 0);
      c.closePath();
    });
    if (body === 'bow') p.line(skin, 0.05, [0, -0.32], [0, -0.42]);
    for (const y of [-0.31, -0.25]) p.disc(distinct(coat, [white, black], 90), 0, y, 0.012);
    p.ball(skin, 0, -0.47, 0.082);
    const mark = distinct(skin, [look.ink, look.pale], 55);
    for (const s of [-1, 1]) p.disc(mark, s * 0.03, -0.475, 0.01, 0.014);
    if (mood === 'open') p.disc(mark, 0, -0.437, 0.015, 0.018);
    else if (mood === 'sour') p.arc(mark, 0.01, 0, -0.415, 0.026, 1.2 * Math.PI, 1.8 * Math.PI);
    else p.arc(mark, 0.01, 0, -0.455, 0.028, 0.15 * Math.PI, 0.85 * Math.PI);
    p.form(white, (c) => {
      c.arc(0, -0.6, 0.085, Math.PI, 0);
      c.lineTo(0.065, -0.52);
      c.lineTo(-0.065, -0.52);
      c.closePath();
    });
  }, lean);
}

// ── Furniture stands on y = 0 and fits between -0.5 and 0.5 ─────────

type Feeling = 'proud' | 'no' | 'sleep' | 'grim';
/** A face from half circles and a bar */
function face(pen: Pen, { black, white }: Room, on: string, x: number, y: number, size: number, feeling: Feeling) {
  pen.at(x, y, size, (p) => {
    const dark = distinct(on, [black, white], 120);
    const eye = dark === black ? white : black;
    for (const s of [-1, 1]) {
      if (feeling === 'sleep' || feeling === 'proud') p.form(dark, (c) => {
        c.arc(s * 0.46, 0, 0.26, 0, Math.PI);
        c.closePath();
      }, 0);
      else {
        p.disc(eye, s * 0.46, 0, 0.28);
        p.form(dark, (c) => {
          c.arc(s * 0.46, 0, 0.28, Math.PI * (s < 0 ? 1.08 : 0.92), Math.PI * (s < 0 ? 2.08 : 1.92));
          c.closePath();
        }, 0);
        p.disc(dark, s * 0.46, 0.06, 0.11);
      }
    }
    if (feeling === 'proud') p.arc(dark, 0.12, 0, 0.42, 0.24, 0.1 * Math.PI, 0.9 * Math.PI);
    else if (feeling === 'no') p.line(dark, 0.14, [-0.3, 0.62], [0.3, 0.62]);
    else if (feeling === 'grim') p.arc(dark, 0.12, 0, 0.84, 0.28, 1.15 * Math.PI, 1.85 * Math.PI);
    else p.disc(dark, 0, 0.6, 0.12);
  });
}

/** Folded arms, for things that do not feel like it */
function folded(pen: Pen, { black }: Room, x: number, y: number, w: number) {
  pen.line(black, 0.034, [x - w, y - 0.08], [x - w * 1.12, y + 0.05], [x + w * 0.5, y + 0.02]);
  pen.line(black, 0.034, [x + w, y - 0.08], [x + w * 1.12, y + 0.07], [x - w * 0.5, y + 0.08]);
}

/** A sign on a stick. The picture says: no soup today */
function placard(pen: Pen, { black, white, a, c }: Room, x: number, y: number, kind: number, turn = 0) {
  pen.at(x, y, 1, (p) => {
    p.line(black, 0.026, [0, 0], [0, -0.3]);
    if (kind % 2) p.ball(white, 0, -0.42, 0.15);
    else p.box(white, -0.16, -0.56, 0.32, 0.27);
    if (kind % 3 === 0) {
      p.form(black, (q) => {
        q.arc(0, -0.45, 0.08, 0, Math.PI);
        q.closePath();
      }, 0);
      p.line(black, 0.018, [-0.1, -0.46], [0.1, -0.46]);
    } else if (kind % 3 === 1) {
      p.line(black, 0.02, [0, -0.5], [0, -0.35]);
      p.disc(black, 0, -0.49, 0.034, 0.044);
    } else p.facet(c, [0, -0.5], [0.07, -0.36], [-0.07, -0.36]);
    p.line(a, 0.026, [-0.1, -0.33], [0.1, -0.52]);
  }, turn);
}

const half = (x: number, y: number, r: number, from: number) => (c: Ctx) => {
  c.arc(x, y, r, from, from + Math.PI);
  c.closePath();
};
const DOWN = 0;
const UP = Math.PI;

const SCENES: readonly ((room: Room) => void)[] = [
  // The chair is a triangle. It is proud, and nobody has ever sat on it
  (room) => {
    const { pen, black, a, b } = room;
    pen.at(-0.1, 0, 1, (p) => {
      p.line(black, 0.034, [-0.24, 0], [-0.16, -0.3]);
      p.line(black, 0.034, [0.26, 0], [0.2, -0.3]);
      p.box(b, -0.3, -0.36, 0.6, 0.07);
      p.poly(a, [[0, -0.92], [0.3, -0.36], [-0.3, -0.36]]);
      face(p, room, a, 0, -0.54, 0.16, 'proud');
    }, -room.tilt);
    room.cook?.(pen, 0.36, 0, { body: 'square', hands: [[-0.17, -0.5], [0.17, -0.5]], mood: 'open' });
  },
  // A teapot without a hole
  (room) => {
    const { pen, black, a, b, c } = room;
    pen.at(-0.08, -0.36, 1, (p) => {
      p.arc(black, 0.05, -0.32, -0.02, 0.16, 0.5 * Math.PI, 1.5 * Math.PI);
      p.poly(b, [[0.2, 0.14], [0.2, -0.12], [0.5, -0.24]]);
      p.ball(a, 0, 0, 0.34);
      p.form(c, half(0, -0.1, 0.19, UP));
      p.ball(black, 0, -0.33, 0.045);
      face(p, room, a, 0, 0.04, 0.17, 'no');
    }, room.tilt);
    pen.flat(black, -0.4, -0.03, 0.66, 0.03);
    room.cook?.(pen, 0.36, 0, { body: 'bow', hands: [[-0.16, -0.58], [0.16, -0.24]], mood: 'sour' }, false);
  },
  // Somebody works from the lamp now
  (room) => {
    const { pen, black, a, c, white } = room;
    pen.at(0, -1.12, 1, (p) => {
      p.line(black, 0.024, [0, -0.1], [0, 0.6]);
      p.form(a, half(0, 0.82, 0.34, UP));
      p.form(c, half(0, 0.83, 0.13, DOWN));
      p.flat(white, -0.34, 0.77, 0.68, 0.028);
    }, room.tilt * 0.5);
    pen.facet(withAlpha(c, 0.3), [-0.3, -0.33], [0.3, -0.33], [0.5, 0], [-0.5, 0]);
    room.cook?.(pen, 0.1 + room.tilt * 0.6, -0.42, { body: 'triangle', hands: [[-0.15, -0.3], [0.14, -0.3]], sits: true });
    pen.flat(black, -0.4, -0.03, 0.8, 0.03);
    pen.form(room.b, half(-0.12, -0.13, 0.13, DOWN));
    pen.arc(black, 0.024, 0.04, -0.09, 0.05, -1.4, 1.4);
  },
  // The spoon has one correct side, and this is not it
  (room) => {
    const { pen, black, white, a, b, c } = room;
    pen.at(-0.12, 0, 1, (p) => {
      p.box(b, -0.045, -0.62, 0.09, 0.62);
      p.ball(a, 0, -0.76, 0.2, 0.26);
      p.clip((k) => k.ellipse(0, -0.76, 0.2, 0.26, 0, 0, TAU), () => p.flat(white, 0, -1.1, 0.3, 0.7));
      p.disc(black, -0.09, -0.8, 0.03, 0.045);
      p.disc(black, 0.09, -0.8, 0.03, 0.045);
      p.line(black, 0.022, [-0.08, -0.66], [0.08, -0.66]);
    }, room.tilt * 0.8);
    // An arrow, for the slow ones
    pen.poly(c, [[-0.46, -0.32], [-0.3, -0.42], [-0.3, -0.22]]);
    pen.line(black, 0.026, [-0.38, 0], [-0.38, -0.24]);
    room.cook?.(pen, 0.32, 0, { body: 'triangle', hands: [[-0.2, -0.42], [0.18, -0.28]], mood: 'open' });
  },
  // The table has stopped being level
  (room) => {
    const { pen, black, white, a, b, c } = room;
    pen.at(-0.06, -0.4, 1, (p) => {
      p.line(black, 0.034, [-0.3, 0], [-0.3, 0.36]);
      p.line(black, 0.034, [0.3, 0], [0.3, 0.22]);
      p.box(a, -0.42, -0.06, 0.84, 0.08);
      p.form(b, half(-0.18, -0.2, 0.14, DOWN));
      p.ball(c, 0.12, -0.13, 0.07);
      p.box(white, 0.22, -0.24, 0.12, 0.18);
      p.poly(a, [[0.28, -0.42], [0.34, -0.24], [0.22, -0.24]]);
    }, 0.17 + Math.abs(room.tilt) * 0.5);
    pen.ball(c, 0.46, -0.05, 0.05);
    room.cook?.(pen, 0.38, 0, { body: 'square', hands: [[-0.12, -0.4], [0.16, -0.6]], mood: 'open' });
  },
  // The stove does not see why
  (room) => {
    const { pen, black, white, a, b, c } = room;
    pen.at(-0.1, 0, 1, (p) => {
      p.box(a, -0.33, -0.66, 0.66, 0.62);
      for (const x of [-0.24, 0.24]) p.line(black, 0.04, [x, -0.04], [x, 0]);
      for (const [i, x] of [-0.21, -0.07, 0.07, 0.21].entries()) p.disc(i % 2 ? c : white, x, -0.58, 0.036);
      p.box(black, -0.24, -0.47, 0.48, 0.34);
      face(p, room, black, 0, -0.36, 0.15, 'grim');
      for (const x of [-0.18, 0.16]) p.flat(black, x - 0.1, -0.69, 0.2, 0.03);
      p.box(b, -0.3, -0.88, 0.25, 0.18);
      p.line(black, 0.026, [-0.05, -0.82], [0.1, -0.86]);
    }, room.tilt * 0.4);
    room.cook?.(pen, 0.38, 0, { body: 'bow', hands: [[-0.16, -0.36], [0.17, -0.5]], mood: 'smile' });
  },
  // The cupboard has drawn up a list
  (room) => {
    const { pen, black, white, a, b, c } = room;
    pen.at(-0.14, 0, 1, (p) => {
      p.box(white, -0.3, -0.92, 0.6, 0.9);
      p.box(a, -0.3, -0.92, 0.3, 0.45);
      p.box(b, 0, -0.47, 0.3, 0.45);
      p.box(c, 0, -0.92, 0.3, 0.45);
      face(p, room, white, -0.0, -0.66, 0.19, 'no');
      for (const [x, y] of [[-0.05, -0.24], [0.05, -0.24]]) p.disc(black, x, y, 0.024);
      folded(p, room, 0, -0.38, 0.32);
    }, room.tilt * 0.7);
    placard(pen, room, 0.3, -0.42, 0, 0.12);
    room.cook?.(pen, 0.34, 0, { body: 'triangle', hands: [[-0.05, -0.42], [0.17, -0.3]], mood: 'sour' });
  },
  // Pans on the wall, all of them crooked
  (room) => {
    const { pen, black, a, b, c } = room;
    pen.line(black, 0.03, [-0.48, -1.0], [0.48, -1.0]);
    for (const [x, r, color, turn] of [[-0.28, 0.21, b, 0.16], [0.12, 0.1, c, -0.2], [0.37, 0.13, a, 0.2]] as const) pen.at(x, -1, 1, (p) => {
      p.line(black, 0.034, [0, 0], [0, 0.26]);
      p.ball(color, 0, 0.24 + r, r);
      p.stroke(black, 0.016, (k) => k.arc(0, 0.24 + r, r * 0.76, 0, TAU));
      face(p, room, color, 0, 0.22 + r, r * 0.42, 'sleep');
    }, turn + room.tilt * 0.4);
    room.cook?.(pen, 0.16, 0, { body: 'square', hands: [[-0.16, -0.44], [0.17, -0.5]], mood: 'open' });
  },
  // The kettle blows its own whistle
  (room) => {
    const { pen, black, white, a, c } = room;
    pen.at(-0.12, 0, 1, (p) => {
      p.arc(black, 0.04, 0, -0.56, 0.2, UP, TAU);
      p.poly(c, [[0.16, -0.3], [0.42, -0.5], [0.24, -0.16]]);
      p.poly(a, [[-0.14, -0.6], [0.14, -0.6], [0.34, 0], [-0.34, 0]]);
      p.ball(black, 0, -0.63, 0.04);
      face(p, room, a, 0, -0.34, 0.16, 'grim');
      folded(p, room, 0, -0.12, 0.22);
    }, room.tilt * 0.7);
    for (const [x, y, r] of [[0.36, -0.62, 0.06], [0.44, -0.76, 0.08], [0.34, -0.92, 0.1]]) pen.ball(white, x, y, r);
    room.cook?.(pen, 0.4, 0, { body: 'triangle', hands: [[-0.09, -0.5], [0.09, -0.5]], mood: 'sour' });
  },
  // Cups that no longer stack
  (room) => {
    const { pen, black, a, b, c, white } = room;
    for (const [i, color] of [a, white, b, c, a].entries()) pen.at(-0.16 + Math.sin(i * 1.7) * 0.05 + i * room.tilt * 0.24, -0.02 - i * 0.185, 1, (p) => {
      p.arc(black, 0.026, 0.17, -0.1, 0.055, -1.5, 1.5);
      p.form(color, half(0, -0.17, 0.18, DOWN));
    }, (i % 2 ? 1 : -1) * 0.07 + room.tilt * 0.5);
    room.cook?.(pen, 0.34, 0, { body: 'bow', hands: [[-0.26, -0.42], [-0.24, -0.26]], mood: 'open' });
  },
  // Three stools on the march
  (room) => {
    const { pen, black, a, b, c } = room;
    for (const [i, color] of [a, b, c].entries()) {
      const x = -0.34 + i * 0.27;
      pen.at(x, 0, 1, (p) => {
        p.line(black, 0.03, [-0.05, -0.26], [-0.1 + (i % 2) * 0.05, 0]);
        p.line(black, 0.03, [0.05, -0.26], [0.1, -(i % 2) * 0.05]);
        p.form(color, half(0, -0.38, 0.13, DOWN));
        p.flat(black, -0.13, -0.4, 0.26, 0.026);
        face(p, room, color, 0, -0.35, 0.07, 'proud');
      }, room.tilt * 0.6);
      placard(pen, room, x + 0.02, -0.4, i + 1, (i - 1) * 0.08);
    }
    room.cook?.(pen, 0.42, 0, { body: 'square', hands: [[-0.14, -0.32], [0.12, -0.6]], mood: 'open' });
  },
  // The refrigerator stays shut
  (room) => {
    const { pen, black, white, a, b, c } = room;
    pen.at(-0.2, 0, 1, (p) => {
      p.box(b, -0.24, -0.98, 0.48, 0.96, [0.24, 0.24, 0, 0]);
      p.line(black, 0.022, [-0.24, -0.58], [0.24, -0.58]);
      p.line(white, 0.036, [0.17, -0.5], [0.17, -0.32]);
      face(p, room, b, 0, -0.76, 0.17, 'no');
      p.ball(a, -0.1, -0.36, 0.06);
      p.poly(c, [[-0.02, -0.2], [-0.18, -0.2], [-0.1, -0.08]]);
    }, room.tilt * 0.4);
    room.cook?.(pen, 0.3, 0, { body: 'triangle', hands: [[-0.3, -0.36], [-0.28, -0.44]], mood: 'sour', lean: 0.26 });
  },
  // Bread wants out
  (room) => {
    const { pen, black, a, c, white } = room;
    for (const [x, y, turn] of [[-0.2, -0.72, -0.3], [0.08, -0.9, 0.3]]) pen.at(x, y, 1, (p) => {
      p.box(c, -0.1, -0.1, 0.2, 0.2, [0.1, 0.1, 0, 0]);
      p.box(white, -0.065, -0.065, 0.13, 0.13, [0.065, 0.065, 0, 0], 0);
      face(p, room, white, 0, -0.01, 0.055, 'proud');
    }, turn + room.tilt);
    pen.at(-0.1, 0, 1, (p) => {
      p.box(a, -0.32, -0.42, 0.64, 0.38, [0.19, 0.19, 0, 0]);
      for (const x of [-0.13, 0.13]) p.flat(black, x - 0.09, -0.43, 0.18, 0.03);
      face(p, room, a, 0, -0.24, 0.13, 'sleep');
      p.line(black, 0.036, [0.34, -0.3], [0.42, -0.3]);
      for (const x of [-0.24, 0.24]) p.flat(black, x - 0.04, -0.04, 0.08, 0.04);
    }, room.tilt * 0.5);
    room.cook?.(pen, 0.4, 0, { body: 'bow', hands: [[-0.2, -0.62], [0.12, -0.62]], mood: 'open' });
  },
];

const CELL = 1.24;

// scheme-mode: semantic — three foregrounds near red, blue and yellow, black and white from the ends of the palette
export const bauhausKitchenStrike: PatternGenerator = {
  name: 'bauhaus-kitchen-strike',
  displayName: 'Bauhaus Kitchen Strike',
  description:
    'The well designed kitchen refuses to work: the chair is a triangle and proud of it, the teapot is a circle without a hole, a cook sits on the lamp, the spoon has only one correct side, and three stools march with signs.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shapeSize = getParam(options, paramDefs, 'shapeSize');
    const furnitureKinds = getParam(options, paramDefs, 'furnitureKinds');
    const cooks = getParam(options, paramDefs, 'cooks');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.33, 66);
    const [slideX, slideY, first, hop, fields] = rolls(forkRand(rand), 5);
    const placeAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0056);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const [offX, offY] = [(slideX - 0.5) * CELL, (slideY - 0.5) * CELL];

    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const black = lerpColor(ink, '#000000', single ? 0 : 0.2);
    const strong = single ? [by(0.3), by(0.55), by(0.78)] : [near(look, 6, night ? 0.6 : 0.5), near(look, 215, night ? 0.54 : 0.36), near(look, 45, night ? 0.8 : 0.72)];
    // With few hues in the palette, brightness keeps the three apart
    if (!single && distinct(strong[0], [strong[1]], 60) === strong[1] && Math.abs(lightness(strong[0]) - lightness(strong[1])) < 0.6) strong[1] = lerpColor(strong[1], ink, 0.4);
    const paper = single ? by(night ? 0.12 : 0.92) : night ? lerpColor(bg, pale, 0.05) : lerpColor(bg, pale, 0.4);
    const grey = lerpColor(paper, night ? pale : ink, night ? 0.13 : 0.12);

    pen.flat(paper, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    for (const row of repeats(offY, CELL, halfY, CELL)) for (const col of repeats(offX, CELL, halfX, CELL)) {
      const [x, y] = [offX + col * CELL, offY + row * CELL];
      if (Math.abs(x + CELL / 2) > halfX + CELL * 0.6 || Math.abs(y + CELL / 2) > halfY + CELL * 0.6) continue;
      const own = rolls(placeAt(row, col), 9);
      const kind = wrapIndex(col + row * (hop < 0.5 ? 4 : 5) + Math.floor(first * furnitureKinds), furnitureKinds);
      // Fields in turn: calm, strong, calm
      const turn = wrapIndex(col * 2 + row * 3 + Math.floor(fields * 5), 5);
      const field = turn === 1 ? strong[2] : turn === 3 ? strong[Math.floor(own[0] * 2)] : turn === 4 ? grey : paper;
      const rest = strong.map((_, i) => strong[(i + Math.floor(own[1] * 3)) % 3]).filter((color) => color !== field);
      const [a, b] = [distinct(field, [rest[0], white, black], 60), distinct(field, [rest[1], white, black], 60)];
      const third = distinct(field, [rest[2] ?? white, white, black], 60);
      pen.clip((c) => c.rect(x, y, CELL, CELL), () => {
        pen.flat(field, x, y, CELL + 0.01, CELL + 0.01);
        // One large plain form behind the scene
        const soft = lerpColor(field, turn === 1 || turn === 3 ? white : strong[Math.floor(own[2] * 3)], turn === 1 || turn === 3 ? 0.22 : 0.3);
        const form = Math.floor(own[3] * 5);
        if (form === 0) pen.disc(soft, x + CELL * 0.5, y + CELL * 0.46, CELL * 0.4);
        else if (form === 1) pen.form(soft, (c) => {
          c.moveTo(x, y);
          c.arc(x, y, CELL * 0.86, 0, Math.PI / 2);
          c.closePath();
        }, 0);
        else if (form === 2) pen.flat(soft, x + CELL * 0.5, y, CELL * 0.5, CELL);
        else if (form === 3) pen.facet(soft, [x, y], [x + CELL, y], [x, y + CELL]);
        else for (let i = 0; i < 4; i++) pen.flat(soft, x, y + CELL * (0.12 + i * 0.2), CELL, CELL * 0.09);
        pen.flat(field === black ? grey : black, x, y + CELL * 0.94, CELL, CELL * 0.06);
      });
      const skin = pick(look.skins, own[4]);
      const coat = distinct(field, [distinct(skin, [b, a, white], 80), white, black], 60);
      const trousers = distinct(field, [distinct(coat, [black, a, white], 80), black, white], 60);
      const room: Room = {
        pen, look, black, white, a, b, c: third,
        tilt: (own[5] < 0.5 ? -1 : 1) * (0.1 + own[6] * 0.14),
        cook: own[7] < cooks ? (p, cx, cy, act, mirror = false) => p.at(cx, cy, 1, (q) => drawCook(q, room, skin, coat, trousers, act), 0, mirror) : null,
      };
      pen.at(x + CELL / 2, y + CELL * 0.94, 1.02 * shapeSize, (p) => SCENES[kind]({ ...room, pen: p }), 0, own[8] < 0.5);
    }
    // The grid in black lines
    for (const row of repeats(offY, CELL, halfY, CELL)) pen.flat(black, -halfX - 0.1, offY + row * CELL - 0.016, halfX * 2 + 0.2, 0.032);
    for (const col of repeats(offX, CELL, halfX, CELL)) pen.flat(black, offX + col * CELL - 0.016, -halfY - 0.1, 0.032, halfY * 2 + 0.2);
    ctx.restore();
  },
};
