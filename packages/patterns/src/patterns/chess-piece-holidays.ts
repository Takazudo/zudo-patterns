import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pieceSize', label: 'Piece Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'checks', label: 'Checks', min: 2, max: 7, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'beach', label: 'Beach Things', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.75 }),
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

type Mood = 'smile' | 'laugh' | 'sleep' | 'cool' | 'open';
type Kind = 'pawn' | 'rook' | 'knight' | 'bishop' | 'queen' | 'king';

interface Things {
  /** The two sides of the game */
  sides: readonly [string, string];
  white: string;
  red: string;
  blue: string;
  gold: string;
  green: string;
  coal: string;
  wood: string;
  sand: string;
  damp: string;
  shade: string;
  water: string;
  foam: string;
  pink: string;
  towels: readonly (readonly [string, string])[];
  checks: number;
  beach: number;
}

// ── Pieces, turned on a lathe. The foot stands on y = 0 ─────────

interface Act {
  mood?: Mood;
  /** Places of the two hands */
  hands?: readonly [Dot, Dot];
  /** Places of the two feet, when a piece has to walk or jump */
  legs?: readonly [Dot, Dot];
  held?: readonly (((pen: Pen) => void) | null)[];
  over?: (pen: Pen) => void;
}

const HEAD: Record<Kind, readonly [number, number, number]> = {
  // Middle of the face and its size
  pawn: [0, -0.76, 1],
  rook: [0, -0.52, 1],
  knight: [0.1, -0.9, 1],
  bishop: [0, -0.94, 0.94],
  queen: [0, -1.04, 1],
  king: [0, -1.08, 1],
};

function drawPiece(pen: Pen, things: Things, kind: Kind, side: 0 | 1, act: Act = {}) {
  const { look } = pen;
  const color = things.sides[side];
  const dark = deep(look, color, side && !look.night ? 0.42 : 0.24);
  const glow = light(look, color, side ? 0.3 : 0.7);
  const line = distinct(color, [look.ink, look.pale], 110);
  const skin = lerpColor(color, line, 0.05);
  const { mood = 'smile', hands, legs, held = [], over } = act;
  if (legs) for (const [i, [x, y]] of legs.entries()) {
    const s = i ? 1 : -1;
    pen.limb(dark, [[s * 0.1, -0.06], [s * 0.13 + x * 0.3, y * 0.55 - 0.02], [x, y]], [0.036, 0.034, 0.034]);
    pen.ball(dark, x + 0.05, y, 0.085, 0.05);
  }
  const shoulder = { pawn: -0.44, rook: -0.44, knight: -0.4, bishop: -0.56, queen: -0.62, king: -0.64 }[kind];
  const arm = (i: number) => {
    if (!hands) return;
    const s = i ? 1 : -1;
    const [x, y] = hands[i];
    const from: Dot = [s * 0.13, shoulder];
    const far = Math.hypot(x - from[0], y - from[1]);
    const mid = between(from, [x, y], 0.5);
    pen.at(x, y, 1, (p) => held[i]?.(p));
    pen.limb(skin, [from, [mid[0] + s * 0.06 * Math.min(1, far), mid[1] + 0.1], [x, y]], [0.04, 0.036, 0.034]);
    pen.ball(skin, x, y, 0.058);
  };
  const shaded = (trace: (c: Ctx) => void, wide: number) => {
    pen.form(color, trace);
    pen.clip(trace, () => {
      pen.poly(dark, [[wide * 0.44, -3], [wide * 2, -3], [wide * 2, 1], [wide * 0.62, 1]], 0);
      pen.poly(glow, [[-wide * 0.72, -3], [-wide * 0.5, -3], [-wide * 0.56, 1], [-wide * 0.8, 1]], 0);
    });
  };
  const body = (top: number, bottom: number, high: number) => shaded((c) => {
    c.moveTo(-top, -high);
    c.bezierCurveTo(-top, -high * 0.55, -bottom * 0.72, -0.3, -bottom, -0.13);
    c.lineTo(bottom, -0.13);
    c.bezierCurveTo(bottom * 0.72, -0.3, top, -high * 0.55, top, -high);
    c.closePath();
  }, (top + bottom) / 2);
  const ring = (y: number, r: number, high = 0.075) => shaded((c) => c.roundRect(-r, y - high / 2, r * 2, high, high / 2), r);
  const wide = { pawn: 0.3, rook: 0.33, knight: 0.33, bishop: 0.32, queen: 0.35, king: 0.36 }[kind];

  // An arm behind the body when it goes the other way
  ring(-0.05, wide, 0.11);
  ring(-0.14, wide * 0.84, 0.08);
  const [hx, hy, hs] = HEAD[kind];
  if (kind === 'pawn') {
    body(0.1, 0.21, 0.56);
    ring(-0.56, 0.18, 0.07);
    shaded((c) => c.arc(0, -0.76, 0.215, 0, TAU), 0.215);
  } else if (kind === 'rook') {
    body(0.21, 0.26, 0.76);
    shaded((c) => {
      c.moveTo(-0.22, -0.72);
      c.quadraticCurveTo(-0.24, -0.82, -0.31, -0.84);
      for (const [x, y] of [[-0.31, -1.1], [-0.17, -1.1], [-0.17, -0.99], [-0.075, -0.99], [-0.075, -1.1], [0.075, -1.1], [0.075, -0.99], [0.17, -0.99], [0.17, -1.1], [0.31, -1.1], [0.31, -0.84]]) c.lineTo(x, y);
      c.quadraticCurveTo(0.24, -0.82, 0.22, -0.72);
      c.closePath();
    }, 0.31);
  } else if (kind === 'knight') {
    ring(-0.24, 0.22, 0.09);
    const head = (c: Ctx) => {
      c.moveTo(-0.24, -0.26);
      c.bezierCurveTo(-0.34, -0.62, -0.3, -0.98, -0.08, -1.12);
      c.lineTo(-0.06, -1.27);
      c.lineTo(0.06, -1.14);
      c.bezierCurveTo(0.24, -1.1, 0.34, -0.92, 0.47, -0.78);
      c.bezierCurveTo(0.54, -0.66, 0.44, -0.56, 0.32, -0.6);
      c.bezierCurveTo(0.2, -0.66, 0.14, -0.66, 0.1, -0.62);
      c.bezierCurveTo(0.1, -0.48, 0.24, -0.42, 0.22, -0.26);
      c.closePath();
    };
    pen.form(color, head);
    pen.clip(head, () => {
      pen.curve(dark, 0.12, [[0.3, -0.22], [0.12, -0.44], [0.1, -0.6], [0.28, -0.56], [0.5, -0.56]]);
      // The mane is cut in steps
      for (let i = 0; i < 5; i++) pen.disc(side ? glow : dark, -0.34 + i * 0.012 + (i > 2 ? (i - 2) * 0.07 : 0), -0.42 - i * 0.18, 0.12);
    });
    if (mood === 'sleep') pen.arc(line, 0.034, 0.13, -0.92, 0.05, 0.2, Math.PI - 0.2);
    else if (mood === 'cool') {
      pen.box(things.coal, 0.06, -1.0, 0.17, 0.11, 0.04);
      pen.line(things.coal, 0.03, [0.08, -0.96], [-0.14, -1.0]);
    } else pen.disc(line, 0.13, -0.93, 0.034, 0.042);
    pen.disc(line, 0.42, -0.76, 0.02);
    pen.curve(line, 0.026, [[0.44, -0.66], [0.34, -0.67], [0.27, -0.72]]);
  } else if (kind === 'bishop') {
    body(0.1, 0.23, 0.72);
    ring(-0.68, 0.2, 0.06);
    ring(-0.74, 0.16, 0.06);
    shaded((c) => {
      c.moveTo(-0.13, -0.78);
      c.bezierCurveTo(-0.3, -0.94, -0.16, -1.14, 0, -1.27);
      c.bezierCurveTo(0.16, -1.14, 0.3, -0.94, 0.13, -0.78);
      c.closePath();
    }, 0.2);
    pen.line(line, 0.034, [0.04, -1.2], [0.13, -1.06]);
    pen.ball(color, 0, -1.3, 0.055);
  } else {
    const king = kind === 'king';
    const top = king ? -1.26 : -1.22;
    body(0.11, 0.25, 0.82);
    ring(-0.79, 0.21, 0.06);
    ring(-0.86, 0.17, 0.06);
    if (king) {
      pen.form(things.gold, (c) => {
        c.moveTo(-0.2, top + 0.02);
        c.bezierCurveTo(-0.26, top - 0.26, 0.26, top - 0.26, 0.2, top + 0.02);
        c.closePath();
      });
      pen.ball(things.gold, 0, top - 0.22, 0.06);
    } else {
      pen.poly(things.gold, [-2, -1, 0, 1, 2].flatMap((k): Dot[] => [[k * 0.12 - 0.05, top + 0.05], [k * 0.13, top - 0.13 + Math.abs(k) * 0.02]]).concat([[0.29, top + 0.05]]));
      for (const k of [-2, -1, 0, 1, 2]) pen.ball(things.gold, k * 0.132, top - 0.15 + Math.abs(k) * 0.02, 0.038);
    }
    shaded((c) => {
      c.moveTo(-0.13, -0.88);
      c.bezierCurveTo(-0.16, -1.0, -0.26, -1.08, king ? -0.25 : -0.28, top);
      c.lineTo(king ? 0.25 : 0.28, top);
      c.bezierCurveTo(0.26, -1.08, 0.16, -1.0, 0.13, -0.88);
      c.closePath();
    }, 0.24);
  }
  if (kind !== 'knight') pen.at(hx, hy, hs, (h) => {
    const wideEyes = kind === 'rook' ? 0.095 : 0.078;
    if (mood === 'cool') {
      for (const s of [-1, 1]) h.box(things.coal, s * 0.09 - 0.075, -0.085, 0.15, 0.1, 0.035, 0.012);
      h.line(things.coal, 0.03, [-0.05, -0.05], [0.05, -0.05]);
      for (const s of [-1, 1]) h.line(look.pale, 0.016, [s * 0.09 - 0.03, -0.03], [s * 0.09 + 0.01, -0.065]);
    } else for (const s of [-1, 1]) {
      if (mood === 'sleep') h.arc(line, 0.026, s * wideEyes, -0.05, 0.036, 0.2, Math.PI - 0.2);
      else h.disc(line, s * wideEyes, -0.04, 0.024, 0.032);
    }
    for (const s of [-1, 1]) h.disc(withAlpha(things.red, side ? 0.5 : 0.36), s * 0.135, 0.035, 0.035, 0.024);
    if (kind === 'king') {
      h.limb(distinct(color, [things.wood, things.white], 60), [[-0.13, 0.08], [-0.05, 0.035], [0, 0.05], [0.05, 0.035], [0.13, 0.08]], [0.018, 0.034, 0.03, 0.034, 0.018]);
      if (mood === 'laugh' || mood === 'open') h.disc(line, 0, 0.1, 0.035, 0.03);
    } else if (mood === 'laugh') h.form(line, (c) => {
      c.moveTo(-0.065, 0.045);
      c.quadraticCurveTo(0, 0.15, 0.065, 0.045);
      c.closePath();
    }, 0);
    else if (mood === 'open') h.disc(line, 0, 0.075, 0.032, 0.04);
    else h.arc(line, 0.024, 0, 0.03, 0.055, 0.3, Math.PI - 0.3);
  });
  over?.(pen);
  arm(0);
  arm(1);
}

// ── Things on the beach. The ground is seen at a slant ─────────

/** A place on the slanted ground, measured from the middle of a towel */
const ground = (u: number, v: number): Dot => [u * 0.97 + v * 0.4, -u * 0.2 + v * 0.5];

/** Bold checks between four corners */
function checked(pen: Pen, wide: number, long: number, cols: number, rows: number, one: string, two: string, frame?: string) {
  const corners: Dot[] = [ground(-wide, -long), ground(wide, -long), ground(wide, long), ground(-wide, long)];
  pen.poly(frame ?? one, corners);
  const [w, l] = frame ? [wide - 0.13, long - 0.13] : [wide, long];
  if (frame) pen.poly(one, [ground(-w, -l), ground(w, -l), ground(w, l), ground(-w, l)], 0);
  pen.ctx.fillStyle = two;
  pen.ctx.beginPath();
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
    if ((i + j) % 2) continue;
    const [a, b] = [mix(-w, w, i / cols), mix(-w, w, (i + 1) / cols)];
    const [c, d] = [mix(-l, l, j / rows), mix(-l, l, (j + 1) / rows)];
    [ground(a, c), ground(b, c), ground(b, d), ground(a, d)].forEach((dot, k) => (k ? pen.ctx.lineTo(...dot) : pen.ctx.moveTo(...dot)));
  }
  pen.ctx.fill();
}

function towel(pen: Pen, things: Things, wide: number, long: number, tint: number) {
  const [one, two] = pick(things.towels, tint);
  const rows = things.checks;
  const cols = Math.max(2, Math.round((rows * wide) / long));
  const low = (dot: Dot): Dot => [dot[0] + 0.05, dot[1] + 0.09];
  pen.poly(things.shade, [low(ground(-wide, -long)), low(ground(wide, -long)), low(ground(wide, long)), low(ground(-wide, long))], 0);
  // Fringes at both ends
  for (const s of [-1, 1]) for (let i = 0; i <= 12; i++) pen.line(two, 0.034, ground(s * wide, mix(-long, long, i / 12)), ground(s * (wide + 0.11), mix(-long, long, i / 12)));
  checked(pen, wide, long, cols, rows, one, two);
}

const shadow = (pen: Pen, things: Things, x: number, y: number, r: number) => pen.disc(things.shade, x + r * 0.35, y + 0.02, r * 1.3, r * 0.4);

/** Checks on a dome */
function parasol(pen: Pen, things: Things, x: number, y: number, high: number, r: number, lean: number, tint: number, shades = true) {
  const [one, two] = pick(things.towels, tint);
  if (shades) shadow(pen, things, x + r * 0.7, y + 0.04, r * 0.9);
  pen.at(x, y, 1, (p) => {
    p.limb(things.wood, [[0, 0], [0, -high]], [0.045, 0.04]);
    const at = (a: number, t: number): Dot => [r * Math.sin((t * Math.PI) / 2) * Math.sin((a * Math.PI) / 2), -high - 0.02 - r * 0.62 * Math.cos((t * Math.PI) / 2) + r * 0.3 * Math.cos((a * Math.PI) / 2) * Math.sin((t * Math.PI) / 2)];
    const dome = (c: Ctx) => {
      for (let i = 0; i <= 12; i++) c.lineTo(...at(-1, i / 12));
      // The hem hangs in bows between the ribs
      for (let i = 0; i < 6; i++) {
        const [mx, my] = at(-1 + (i + 0.5) / 3, 1);
        c.quadraticCurveTo(mx, my + 0.12 * r, ...at(-1 + (i + 1) / 3, 1));
      }
      for (let i = 12; i >= 0; i--) c.lineTo(...at(1, i / 12));
      c.closePath();
    };
    p.form(one, dome);
    p.clip(dome, () => {
      const rings = Math.max(2, Math.round(things.checks * 0.7));
      p.ctx.fillStyle = two;
      p.ctx.beginPath();
      for (let i = 0; i < 6; i++) for (let j = 0; j < rings; j++) {
        if ((i + j) % 2) continue;
        const [a, b, c, d] = [-1 + i / 3, -1 + (i + 1) / 3, j / rings, (j + 1) / rings + (j === rings - 1 ? 0.2 : 0)];
        const dots: Dot[] = [];
        for (let k = 0; k <= 4; k++) dots.push(at(mix(a, b, k / 4), c));
        for (let k = 4; k >= 0; k--) dots.push(at(mix(a, b, k / 4), Math.min(1, d)).map((n, m) => (m && d > 1 ? n + 0.14 * r : n)) as unknown as Dot);
        dots.forEach((dot, k) => (k ? p.ctx.lineTo(...dot) : p.ctx.moveTo(...dot)));
        p.ctx.closePath();
      }
      p.ctx.fill();
    });
    p.ball(things.gold, 0, -high - r * 0.65, 0.055);
  }, lean);
}

const cone = (things: Things, tint: number) => (pen: Pen) => {
  pen.poly(things.gold, [[-0.075, -0.05], [0.075, -0.05], [0, 0.15]]);
  pen.ball(pick([things.pink, things.white, things.green], tint), 0, -0.1, 0.09);
  pen.ball(pick([things.red, things.pink, things.gold], tint), 0.01, -0.21, 0.07);
};

const spade = (things: Things) => (pen: Pen) => {
  pen.limb(things.wood, [[0.02, 0.1], [-0.06, -0.3]], [0.026, 0.026]);
  pen.blob(things.red, [[-0.06, 0.08], [0.1, 0.06], [0.13, 0.24], [0.04, 0.34], [-0.06, 0.26]]);
};

function drink(pen: Pen, things: Things, x: number, y: number) {
  pen.at(x, y, 1, (p) => {
    p.poly(things.water, [[-0.1, -0.28], [0.1, -0.28], [0.07, 0], [-0.07, 0]]);
    p.poly(things.gold, [[-0.088, -0.2], [0.088, -0.2], [0.07, 0], [-0.07, 0]], 0);
    p.line(things.red, 0.03, [0.02, -0.1], [0.1, -0.42], [0.18, -0.44]);
    p.ball(things.red, -0.1, -0.28, 0.06);
  });
}

function bucket(pen: Pen, things: Things, x: number, y: number, size = 1) {
  pen.at(x, y, size, (p) => {
    p.arc(things.coal, 0.022, 0, -0.26, 0.16, Math.PI * 1.05, Math.PI * 1.95);
    const trace = (c: Ctx) => {
      c.moveTo(-0.18, -0.28);
      c.lineTo(0.18, -0.28);
      c.lineTo(0.13, 0);
      c.lineTo(-0.13, 0);
      c.closePath();
    };
    p.form(things.white, trace);
    p.clip(trace, () => {
      for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) if ((i + j) % 2) p.flat(things.red, -0.2 + i * 0.1, -0.29 + j * 0.1, 0.1, 0.1);
    });
  });
}

function shell(pen: Pen, x: number, y: number, r: number, color: string, turn: number) {
  pen.at(x, y, r, (p) => {
    p.form(color, (c) => {
      c.moveTo(-0.2, 0.7);
      c.lineTo(-1, -0.1);
      c.bezierCurveTo(-0.8, -1.1, 0.8, -1.1, 1, -0.1);
      c.lineTo(0.2, 0.7);
      c.closePath();
    });
    for (const k of [-0.56, -0.2, 0.2, 0.56]) p.line(deep(p.look, color, 0.3), 0.09, [k * 0.2, 0.56], [k, -0.6]);
  }, turn);
}

function star(pen: Pen, x: number, y: number, r: number, color: string, turn: number) {
  pen.blob(color, Array.from({ length: 10 }, (_, i) => polar(i % 2 ? r * 0.45 : r, (i / 10) * TAU + turn, x, y)));
}

/** A ball with checks */
function beachBall(pen: Pen, things: Things, x: number, y: number, r: number, turn: number) {
  pen.at(x, y, r, (p) => {
    const round = (c: Ctx) => c.arc(0, 0, 1, 0, TAU);
    p.form(things.white, round);
    p.clip(round, () => {
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) if ((i + j) % 2) {
        const at = (a: number, b: number): Dot => [Math.sin(((a - 2) / 2) * 1.57) * Math.cos(((b - 2) / 2) * 1.2), Math.sin(((b - 2) / 2) * 1.57)];
        p.facet(i % 2 ? things.red : things.blue, at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1));
      }
    });
  }, turn);
}

type Scene = (pen: Pen, things: Things, side: 0 | 1, tint: number) => void;
const other = (side: 0 | 1) => (side ? 0 : 1);

// ── On the sand. Each scene is about four units wide ─────────

const BEACH: readonly Scene[] = [
  // The king lies down at last
  (pen, things, side, tint) => {
    towel(pen, things, 1.55, 0.98, tint);
    parasol(pen, things, -1.3, -0.52, 1.5, 1.2, -0.12, tint + 0.37);
    pen.disc(things.shade, -0.02, 0.22, 1.2, 0.24, -0.2);
    pen.at(1.02, -0.04, 1.32, (p) => drawPiece(p, things, 'king', side, { mood: 'cool', hands: [[-0.3, -0.34], [0.32, -0.7]] }), -Math.PI / 2 - 0.2);
    drink(pen, things, 0.1, 0.78);
    pen.at(1.62, 0.42, 1.05, (p) => drawPiece(p, things, 'pawn', other(side), { mood: 'sleep', hands: [[-0.16, -0.24], [0.16, -0.24]] }));
  },
  // A rook builds more of himself
  (pen, things, side) => {
    const castle = (x: number, y: number, size: number, flag: boolean) => pen.at(x, y, size, (p) => {
      const wet = things.damp;
      shadow(p, things, 0.05, 0, 0.36);
      p.blob(wet, [[-0.5, 0.06], [-0.3, -0.14], [0.3, -0.14], [0.52, 0.06], [0, 0.12]]);
      p.form(wet, (c) => {
        for (const [px, py] of [[-0.28, -0.04], [-0.22, -0.66], [-0.3, -0.72], [-0.3, -0.98], [-0.16, -0.98], [-0.16, -0.86], [-0.07, -0.86], [-0.07, -0.98], [0.07, -0.98], [0.07, -0.86], [0.16, -0.86], [0.16, -0.98], [0.3, -0.98], [0.3, -0.72], [0.22, -0.66], [0.28, -0.04]]) c.lineTo(px, py);
        c.closePath();
      });
      p.poly(deep(p.look, wet, 0.2), [[0.09, -0.8], [0.3, -0.8], [0.22, -0.66], [0.28, -0.04], [0.12, -0.04]], 0);
      p.box(deep(p.look, wet, 0.5), -0.07, -0.42, 0.14, 0.2, 0.07);
      if (flag) {
        p.line(things.wood, 0.03, [0, -0.92], [0, -1.36]);
        p.poly(things.red, [[0, -1.36], [0.28, -1.27], [0, -1.17]]);
      }
    });
    castle(-1.2, -0.42, 1.36, true);
    castle(-0.28, -0.14, 1.06, false);
    castle(0.32, 0.24, 0.76, true);
    castle(-1.02, 0.5, 0.62, false);
    shadow(pen, things, 1.42, 0.16, 0.42);
    pen.at(1.42, 0.16, 1.34, (p) => drawPiece(p, things, 'rook', side, { mood: 'laugh', hands: [[-0.52, -0.3], [0.44, -0.24]], held: [spade(things), null] }));
    bucket(pen, things, 1.98, 0.42, 1.1);
    shadow(pen, things, -0.3, 0.88, 0.3);
    pen.at(-0.3, 0.88, 1.0, (p) => drawPiece(p, things, 'pawn', other(side), { mood: 'open', hands: [[-0.36, -0.86], [0.36, -0.88]] }));
  },
  // Knights jump over everything, over the net too
  (pen, things, side) => {
    pen.line(things.white, 0.06, ground(-1.9, -1.1), ground(1.9, -1.1), ground(1.9, 1.1), ground(-1.9, 1.1), ground(-1.9, -1.1));
    const [far, close] = [ground(0, -1.1), ground(0, 1.1)];
    pen.line(things.white, 0.05, far, close);
    const up = (dot: Dot, h: number): Dot => [dot[0], dot[1] - h];
    pen.limb(things.wood, [far, up(far, 1.45)], [0.05, 0.05]);
    shadow(pen, things, 1.5, 0.1, 0.4);
    pen.at(1.44, 0.1, 1.24, (p) => drawPiece(p, things, 'knight', other(side), { hands: [[-0.3, -0.78], [0.42, -0.36]] }), 0, true);
    // The net is a field of checks as well
    const [top, low] = [1.4, 0.62];
    const n = things.checks + 2;
    pen.poly(withAlpha(things.white, 0.34), [up(far, low), up(far, top), up(close, top), up(close, low)], 0);
    for (let i = 0; i <= n * 2; i++) {
      const at = between(far, close, i / (n * 2));
      pen.line(things.white, 0.022, up(at, low), up(at, top));
    }
    for (let j = 0; j <= 5; j++) pen.line(things.white, j === 0 || j === 5 ? 0.065 : 0.022, up(far, mix(low, top, j / 5)), up(close, mix(low, top, j / 5)));
    pen.limb(things.wood, [close, up(close, 1.45)], [0.055, 0.055]);
    shadow(pen, things, -0.5, 0.3, 0.42);
    pen.at(-0.42, -0.98, 1.24, (p) => drawPiece(p, things, 'knight', side, { mood: 'open', hands: [[-0.34, -0.8], [0.5, -0.98]], legs: [[-0.42, 0.16], [0.44, 0.02]] }), 0.2);
    beachBall(pen, things, 0.62, -2.06, 0.24, 0.3);
    for (const [x, y] of [[0.2, -2.3], [0.16, -2.12]]) pen.line(things.white, 0.035, [x, y], [x - 0.24, y - 0.04]);
    shadow(pen, things, -1.62, 0.7, 0.3);
    pen.at(-1.62, 0.7, 1.0, (p) => drawPiece(p, things, 'pawn', other(side), { mood: 'laugh', hands: [[-0.3, -0.96], [0.32, -0.94]] }));
  },
  // The queen wanted to know how it feels
  (pen, things, side, tint) => {
    pen.at(-1.24, 0.3, 1.36, (p) => {
      p.disc(things.shade, 0, 0.04, 0.5, 0.16);
      p.at(0, 0.78, 1, (q) => drawPiece(q, things, 'queen', side, { mood: 'laugh' }));
    }, -0.16);
    pen.disc(things.shade, 0.2, 0.42, 1.7, 0.4, -0.12);
    pen.form(things.damp, (c) => {
      c.moveTo(-1.72, 0.42);
      c.bezierCurveTo(-1.5, 0.06, -1.1, -0.06, -0.8, -0.18);
      c.bezierCurveTo(-0.3, -0.56, 0.7, -0.62, 1.1, -0.2);
      c.bezierCurveTo(1.5, -0.04, 1.7, 0.16, 1.72, 0.3);
      c.bezierCurveTo(1.0, 0.62, -1.0, 0.7, -1.72, 0.42);
    });
    for (const [x, y] of [[-0.9, 0.26], [-0.3, 0.36], [0.5, 0.36], [1.2, 0.2], [0, 0], [0.8, -0.08]]) pen.disc(deep(pen.look, things.damp, 0.24), x, y, 0.035);
    star(pen, -0.36, -0.12, 0.17, things.red, 0.3);
    shell(pen, 0.34, 0.12, 0.13, things.white, 0.2);
    // Her foot looks out at the other end
    pen.at(1.58, 0.08, 1.3, (p) => {
      const color = things.sides[side];
      p.box(color, -0.08, -0.32, 0.12, 0.64, 0.05);
      p.box(deep(pen.look, color, 0.2), 0.03, -0.35, 0.13, 0.7, 0.06);
    }, -0.12);
    pen.at(1.56, 0.72, 1.02, (p) => drawPiece(p, things, 'pawn', other(side), { mood: 'open', hands: [[-0.34, -0.9], [0.32, -0.86]] }));
    pen.at(0.5, -0.5, 1.12, (p) => drawPiece(p, things, 'pawn', side, { hands: [[-0.4, -0.34], [0.3, -0.36]], held: [spade(things), null] }));
    shadow(pen, things, 0.32, 0.98, 0.3);
    pen.at(0.3, 0.98, 1.06, (p) => drawPiece(p, things, 'pawn', other(side), { mood: 'smile', hands: [[-0.38, -0.5], [0.34, -0.66]], held: [spade(things), cone(things, tint)] }));
  },
  // They play their own game, with shells
  (pen, things, side, tint) => {
    const [one, two] = pick(things.towels, tint);
    pen.poly(things.shade, [ground(-1.3, -1.1), ground(1.4, -1.1), ground(1.4, 1.3), ground(-1.3, 1.3)], 0);
    const n = Math.max(4, things.checks * 2);
    checked(pen, 1.24, 1.14, n, n, one, two, things.wood);
    for (const [u, v, k] of [[-0.8, -0.7, 0], [0.1, -0.4, 1], [0.7, -0.7, 0], [-0.4, 0.2, 1], [0.35, 0.35, 0], [0.86, 0.1, 1], [-0.85, 0.7, 0]]) {
      const [x, y] = ground(u, v);
      if (k) star(pen, x, y, 0.15, things.red, u);
      else shell(pen, x, y, 0.13, things.white, v);
    }
    shadow(pen, things, -1.62, -0.06, 0.34);
    pen.at(-1.62, -0.06, 1.26, (p) => drawPiece(p, things, 'bishop', side, { mood: 'open', hands: [[-0.12, -0.72], [0.5, -0.36]] }));
    shadow(pen, things, 1.58, 0.36, 0.34);
    pen.at(1.6, 0.36, 1.24, (p) => drawPiece(p, things, 'queen', other(side), { mood: 'smile', hands: [[-0.4, -0.72], [0.36, -0.5]], held: [cone(things, tint), null] }));
    pen.at(0.24, -0.92, 1.0, (p) => drawPiece(p, things, 'pawn', other(side), { mood: 'laugh', hands: [[-0.32, -0.6], [0.32, -0.6]] }));
  },
  // Everybody waits in one line for ice cream
  (pen, things, side, tint) => {
    pen.disc(things.shade, -0.96, 0.32, 1.0, 0.22);
    pen.at(-0.86, -0.42, 1.42, (p) => drawPiece(p, things, 'rook', side, { mood: 'smile', hands: [[-0.4, -0.5], [0.56, -0.68]], held: [null, cone(things, tint)] }));
    // The cart
    pen.at(-1.02, 0.3, 1, (p) => {
      for (const x of [-0.42, 0.4]) {
        p.ball(things.coal, x, -0.05, 0.2);
        p.ball(things.gold, x, -0.05, 0.09);
      }
      p.box(things.white, -0.78, -0.72, 1.54, 0.56, 0.06);
      for (let i = 0; i < 8; i++) for (let j = 0; j < 2; j++) if ((i + j) % 2) p.flat(things.pink, -0.72 + i * 0.18, -0.52 + j * 0.16, 0.18, 0.16);
      p.box(things.wood, -0.84, -0.8, 1.66, 0.13, 0.04);
      for (const [x, k] of [[-0.64, 0], [-0.42, 0.4], [0.6, 0.8]]) p.at(x, -0.96, 1, cone(things, k));
    });
    parasol(pen, things, -1.9, 0.2, 2.2, 1.0, 0.16, tint + 0.2, false);
    for (const [x, y, kind, s, k] of [[0.52, 0.3, 'pawn', other(side), 0.1], [1.18, 0.5, 'knight', side, 0.5], [1.86, 0.72, 'pawn', side, 0.9]] as const) {
      shadow(pen, things, x, y, 0.3);
      pen.at(x, y, 1.06, (p) => drawPiece(p, things, kind, s, { mood: kind === 'knight' ? 'smile' : k < 0.5 ? 'open' : 'laugh', hands: [[-0.36, k < 0.5 ? -0.78 : -0.3], [0.3, -0.3]] }), 0, kind === 'knight');
    }
  },
  // White on black on white: the tower only works together
  (pen, things, side, tint) => {
    towel(pen, things, 1.5, 0.92, tint);
    shadow(pen, things, 0.2, 0.36, 1.0);
    const place = (x: number, y: number, s: 0 | 1, act: Act) => pen.at(x, y, 0.94, (p) => drawPiece(p, things, 'pawn', s, act));
    place(-0.62, 0.4, side, { hands: [[-0.42, -0.4], [0.3, -0.5]] });
    place(0, 0.4, other(side), { mood: 'open', hands: [[-0.3, -0.5], [0.3, -0.5]] });
    place(0.62, 0.4, side, { hands: [[-0.3, -0.5], [0.42, -0.4]] });
    place(-0.31, -0.5, other(side), { mood: 'laugh', hands: [[-0.42, -0.7], [0.3, -0.5]] });
    place(0.31, -0.5, side, { mood: 'smile', hands: [[-0.3, -0.5], [0.42, -0.7]] });
    place(0, -1.4, other(side), {
      mood: 'laugh',
      hands: [[-0.42, -0.9], [0.42, -0.94]],
      over: (p) => p.at(0, -0.9, 1, (q) => bucket(q, things, 0, -0.2, -0.86)),
    });
    shadow(pen, things, -1.66, 0.52, 0.34);
    pen.at(-1.66, 0.52, 1.2, (p) => drawPiece(p, things, 'bishop', side, { mood: 'open', hands: [[-0.3, -0.86], [0.42, -0.8]] }), 0.06);
    beachBall(pen, things, 1.66, 0.44, 0.24, 0.6);
  },
  // Two queens, one parasol, no quarrel
  (pen, things, side, tint) => {
    parasol(pen, things, 0.02, -0.5, 1.9, 1.36, 0.06, tint + 0.6);
    towel(pen, things, 1.5, 0.92, tint);
    for (const [x, y, s, m, back] of [[-0.74, 0.18, side, 'cool', 0.1], [0.76, 0.06, other(side), 'laugh', -0.1]] as const) {
      shadow(pen, things, x, y, 0.38);
      pen.at(x, y, 1.26, (p) => drawPiece(p, things, 'queen', s, { mood: m, hands: x < 0 ? [[-0.36, -0.34], [0.38, -0.74]] : [[-0.38, -0.74], [0.36, -0.34]], held: x < 0 ? [null, cone(things, 0.1)] : [cone(things, 0.5), null] }), back);
    }
    drink(pen, things, 0.02, 0.66);
    pen.at(1.64, 0.7, 0.98, (p) => drawPiece(p, things, 'pawn', side, { mood: 'smile', hands: [[-0.34, -0.72], [0.3, -0.3]] }));
  },
];

// ── In the water ─────────

/** Water closes over the lower part of whatever swims */
function wade(pen: Pen, things: Things, x: number, y: number, r: number) {
  const low = Math.min(0.62, r * 0.9);
  pen.form(things.water, (c) => {
    c.moveTo(x - r, y);
    c.bezierCurveTo(x - r * 0.6, y - 0.1, x - r * 0.3, y + 0.08, x, y - 0.02);
    c.bezierCurveTo(x + r * 0.3, y - 0.12, x + r * 0.6, y + 0.08, x + r, y);
    c.bezierCurveTo(x + r, y + low, x - r, y + low, x - r, y);
  }, 0);
  pen.curve(things.foam, 0.07, [[x - r, y], [x - r * 0.5, y + 0.02], [x, y - 0.02], [x + r * 0.5, y + 0.02], [x + r, y]]);
  pen.curve(things.foam, 0.035, [[x - r * 0.66, y + low * 0.4], [x - r * 0.2, y + low * 0.48], [x + r * 0.3, y + low * 0.4]]);
}

const SEA: readonly Scene[] = [
  // Bishops only swim at an angle
  (pen, things, side) => {
    for (const [x, y, s, way] of [[-1.1, 0.35, side, 1], [1.2, 0.3, other(side), -1]] as const) {
      pen.at(x, y, 1, (p) => {
        for (const k of [0, 1, 2]) p.curve(things.foam, 0.05, [[-0.92 - k * 0.2, 0.02 + k * 0.17], [-0.8 - k * 0.17, 0.2 + k * 0.19], [-0.56 - k * 0.14, 0.32 + k * 0.2]]);
        p.clip((c) => c.rect(-3, -3, 6, 3.12), () => p.at(-0.36, 0.42, 1.3, (q) => drawPiece(q, things, 'bishop', s, {
          mood: 'laugh',
          hands: [[-0.42, -0.9], [0.4, -1.14]],
          over: (o) => {
            o.box(things.red, -0.2, -1.02, 0.4, 0.13, 0.05);
            o.flat(things.water, -0.15, -0.99, 0.13, 0.075, 0.03);
            o.flat(things.water, 0.03, -0.99, 0.13, 0.075, 0.03);
          },
        }), Math.PI / 4));
        wade(p, things, -0.12, 0.1, 0.62);
      }, 0, way < 0);
    }
  },
  // A boat in the shape of a knight
  (pen, things, side) => {
    pen.disc(deep(pen.look, things.water, 0.2), 0.1, 0.36, 1.6, 0.26);
    const color = things.sides[side];
    pen.at(-0.3, 0.02, 1.05, (p) => drawPiece(p, things, 'pawn', other(side), { mood: 'laugh', hands: [[-0.4, -0.86], [0.28, -0.4]] }));
    pen.at(0.32, 0.02, 1.05, (p) => drawPiece(p, things, 'pawn', side, { mood: 'open', hands: [[-0.28, -0.4], [0.38, -0.56]] }));
    pen.form(color, (c) => {
      c.moveTo(-1.5, -0.3);
      c.quadraticCurveTo(-0.6, -0.1, 0.8, -0.16);
      c.lineTo(1.5, -0.2);
      c.bezierCurveTo(1.4, 0.5, -1.2, 0.6, -1.5, -0.3);
    });
    for (let i = 0; i < 9; i++) pen.flat(i % 2 ? things.red : things.white, -1.0 + i * 0.22, 0.02, 0.22, 0.13);
    // The bow is his head
    pen.at(1.16, 0.12, 1.72, (p) => drawPiece(p, things, 'knight', side, { mood: 'cool' }));
    pen.poly(color, [[0.62, -0.1], [1.72, -0.14], [1.5, 0.24], [0.7, 0.3]], 0);
    wade(pen, things, 0.12, 0.3, 1.66);
    pen.curve(things.foam, 0.05, [[-1.7, 0.42], [-2.0, 0.3], [-2.2, 0.42]]);
  },
  // Nobody has to move
  (pen, things, side, tint) => {
    pen.poly(deep(pen.look, things.water, 0.2), [ground(-1.5, -0.4), ground(0.9, -0.4), ground(0.9, 0.8), ground(-1.5, 0.8)], 0);
    pen.at(-0.42, 0, 1, (p) => {
      const [one, two] = pick(things.towels, tint);
      checked(p, 1.2, 0.62, Math.max(4, things.checks * 2), Math.max(2, things.checks), one, two, things.white);
      p.at(0.86, -0.06, 1.16, (q) => drawPiece(q, things, 'rook', side, { mood: 'sleep', hands: [[-0.2, -0.62], [0.2, -0.62]] }), -Math.PI / 2 - 0.2);
    });
    for (const [x, y, s, m] of [[1.6, 0.42, other(side), 'laugh'], [1.36, -0.72, side, 'cool']] as const) pen.at(x, y, 1, (p) => {
      const ring = (part: number) => {
        p.stroke(deep(pen.look, things.red, 0.6), 0.26, (c) => c.ellipse(0, 0, 0.42, 0.16, 0, part, part + Math.PI));
        p.stroke(things.red, 0.21, (c) => c.ellipse(0, 0, 0.42, 0.16, 0, part, part + Math.PI));
        for (let i = 0; i < 4; i++) {
          const a = part + 0.3 + i * 0.8;
          p.stroke(things.white, 0.21, (c) => c.ellipse(0, 0, 0.42, 0.16, 0, a, a + 0.36));
        }
      };
      ring(Math.PI);
      p.at(0, 0.36, 1.04, (q) => drawPiece(q, things, 'pawn', s, { mood: m, hands: [[-0.46, -0.52], [0.46, -0.52]] }));
      p.flat(things.water, -0.4, 0.22, 0.8, 0.24);
      ring(0);
      p.curve(things.foam, 0.05, [[-0.66, 0.24], [-0.3, 0.33], [0, 0.28], [0.3, 0.33], [0.66, 0.22]]);
    });
  },
];

// scheme-mode: semantic — bg tints the sand, foregrounds for water, checks and the two sides
export const chessPieceHolidays: PatternGenerator = {
  name: 'chess-piece-holidays',
  displayName: 'Chess Piece Holidays',
  description:
    'Chess pieces on holiday: the king lies on a checked towel, a rook builds sandcastles of himself, bishops only swim at an angle, knights jump over the net, pawns bury the queen in sand, and both colours play together.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const pieceSize = getParam(options, paramDefs, 'pieceSize');
    const checks = getParam(options, paramDefs, 'checks');
    const beach = getParam(options, paramDefs, 'beach');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.104, 19);
    const [slideX, slideY, flip, seaRoll, landRoll, strideRoll, sideRoll] = rolls(forkRand(rand), 7);
    const place = forkPlaces(rand);

    const day = (hue: number, level: number, after: number) => near(look, hue, night ? after : level);
    const sand = single ? toned(look, bg, night ? 0.24 : 0.82) : lerpColor(day(42, 0.88, 0.36), night ? ink : pale, night ? 0.12 : 0.24);
    const water = single ? toned(look, look.brights[0], night ? 0.13 : 0.6) : lerpColor(day(204, 0.7, 0.27), day(180, 0.72, 0.27), 0.16);
    const things: Things = {
      sides: [toned(look, pale, night ? 0.93 : 0.98), single ? toned(look, look.brights[0], night ? 0.5 : 0.2) : day(pick([255, 330, 200], sideRoll), 0.24, 0.46)],
      white: toned(look, pale, night ? 0.92 : 0.99),
      red: day(6, single ? 0.4 : 0.54, 0.6),
      blue: day(212, 0.44, 0.54),
      gold: day(45, single ? 0.68 : 0.78, 0.78),
      green: day(155, 0.56, 0.6),
      coal: toned(look, ink, night ? 0.07 : 0.06),
      wood: day(28, 0.5, 0.56),
      sand,
      damp: deep(look, sand, night ? -0.35 : 0.2),
      shade: deep(look, sand, night ? 0.42 : 0.16),
      water,
      foam: lerpColor(water, pale, night ? 0.72 : 0.86),
      pink: lerpColor(day(350, 0.66, 0.7), pale, 0.2),
      towels: [],
      checks,
      beach,
    };
    if (night) things.damp = light(look, sand, 0.16);
    const cloth = single
      ? [[things.white, toned(look, look.brights[0], night ? 0.42 : 0.42)], [things.white, toned(look, look.brights[0], night ? 0.3 : 0.56)], [toned(look, look.brights[0], night ? 0.66 : 0.8), toned(look, look.brights[0], night ? 0.22 : 0.36)]]
      : [[things.white, things.red], [things.gold, day(212, 0.4, 0.42)], [things.white, things.green], [things.pink, day(300, 0.42, 0.46)], [things.white, day(212, 0.46, 0.5)], [things.gold, day(18, 0.56, 0.58)]];
    things.towels = cloth as unknown as Things['towels'];

    ctx.fillStyle = sand;
    ctx.fillRect(0, 0, width, height);
    const [CELL, ROW] = [4.75 * pieceSize, 3.55 * pieceSize];
    const TILT = -0.13;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit * (flip < 0.5 ? 1 : -1), unit);
    const root = new Pen(ctx, look, unit, 0.022);

    // Every fourth row is water
    const shift = Math.floor(seaRoll * 4);
    const baseY = slideY * ROW;
    const wet = (row: number) => wrap(row + shift, 4) === 0;
    const reach = halfY + halfX * Math.abs(TILT) + ROW;
    const [firstRow, lastRow] = [Math.floor((-reach - baseY) / ROW), Math.ceil((reach - baseY) / ROW)];
    const shore = (x: number, row: number, way: number) => (row + way * 0.5) * ROW + baseY + x * TILT + (way < 0 ? -0.16 : -0.1) * ROW
      + (Math.sin(x * 0.7 + row * 2.1 + way) * 0.16 + Math.sin(x * 1.63 + row + way * 2) * 0.09) * pieceSize;
    const edgeDots = (row: number, way: number, off: number): Dot[] => {
      const dots: Dot[] = [];
      for (let i = Math.floor(-halfX / 0.4) - 1; i <= Math.ceil(halfX / 0.4) + 1; i++) dots.push([i * 0.4, shore(i * 0.4, row, way) + off]);
      return dots;
    };
    // Ripples of the wind
    for (let row = firstRow; row <= lastRow; row++) if (!wet(row)) for (const k of [-0.3, 0.05, 0.4]) {
      const roll = rolls(place(row * 3 + Math.round(k * 10), 77), 2);
      for (let x = Math.floor(-halfX / 3.1) - 1; x <= halfX / 3.1 + 1; x++) {
        const cx = (x + roll[0]) * 3.1;
        const cy = (row + k) * ROW + baseY + cx * TILT;
        root.curve(things.shade, 0.035, [[cx - 0.7, cy + 0.1], [cx - 0.3, cy], [cx + 0.1, cy + 0.03], [cx + 0.6, cy - 0.09]]);
      }
    }
    for (let row = firstRow; row <= lastRow; row++) if (wet(row)) {
      const band = (off: number, color: string) => {
        const [upper, under] = [edgeDots(row, -1, off), edgeDots(row, 1, -off)];
        root.ctx.fillStyle = color;
        root.ctx.beginPath();
        upper.forEach((dot, i) => (i ? ctx.lineTo(...dot) : ctx.moveTo(...dot)));
        under.reverse().forEach((dot) => ctx.lineTo(...dot));
        ctx.fill();
      };
      band(-0.3, things.damp);
      band(-0.05, things.foam);
      band(0.08, lerpColor(water, pale, night ? 0.12 : 0.34));
      band(0.26, water);
      for (let i = Math.floor(-halfX / 1.7) - 1; i <= halfX / 1.7 + 1; i++) {
        const [a, b] = rolls(place(i, row + 9000), 2);
        const x = (i + a) * 1.7;
        const y = (row - 0.36 + b * 0.62) * ROW + baseY + x * TILT;
        root.curve(things.foam, 0.045, [[x - 0.26, y], [x - 0.12, y - 0.06], [x, y], [x + 0.13, y - 0.06], [x + 0.26, y]]);
      }
    }

    // Small things and tracks between the scenes, then the scenes from back to front
    const stride = pick([3, 5], strideRoll);
    const small = (pen: Pen, own: Rand, x: number, y: number) => {
      const [kind, turn, tint, there] = rolls(own, 4);
      if (there > beach) return;
      pen.at(x, y, pieceSize, (p) => {
        if (kind < 0.18) shell(p, 0, 0, 0.17, pick([things.white, things.pink, things.gold], tint), turn * 3 - 1.5);
        else if (kind < 0.34) star(p, 0, 0, 0.22, pick([things.red, things.gold], tint), turn);
        else if (kind < 0.5) {
          shadow(p, things, 0, 0.2, 0.22);
          beachBall(p, things, 0, 0, 0.25, turn * 3);
        } else if (kind < 0.66) {
          // Knights leave tracks around a corner
          for (const [dx, dy] of [[-0.5, 0.24], [-0.16, 0.17], [0.18, 0.1], [0.1, -0.12]]) p.disc(things.shade, dx, dy, 0.11, 0.055);
        } else if (kind < 0.8) {
          bucket(p, things, 0, 0.1, 1);
          p.at(0.3, 0.1, 1, spade(things), 1.2);
        } else {
          for (const s of [-1, 1]) {
            p.box(pick([things.red, things.blue, things.gold], tint), s * 0.12 - 0.08, -0.17 + s * 0.04, 0.16, 0.34, 0.08);
            p.line(things.white, 0.03, [s * 0.12 - 0.07, s * 0.04 - 0.02], [s * 0.12, s * 0.04 - 0.1], [s * 0.12 + 0.07, s * 0.04 - 0.02]);
          }
        }
      }, turn * 0.6 - 0.3);
    };
    for (let row = firstRow; row <= lastRow; row++) {
      const serial = row + shift;
      // Beach rows are counted without the water, so that no scene stands near its twin
      const line = Math.floor(serial / 4) * 3 + wrap(serial, 4) - 1;
      const offset = (wrap(row, 2) * 0.5 + slideX) * CELL;
      const [from, to] = [Math.floor((-halfX - offset) / CELL) - 1, Math.ceil((halfX - offset) / CELL) + 1];
      for (let col = from; col <= to; col++) {
        const own = place(col, row);
        const [jx, jy, side, tint, mirror] = rolls(own, 5);
        const life = forkRand(own);
        const x = col * CELL + offset + (jx - 0.5) * 0.24;
        const y = row * ROW + baseY + x * TILT + (jy - 0.5) * 0.16;
        if (!wet(row)) {
          small(root, life, x + CELL * 0.5, y - ROW * 0.36);
          small(root, forkRand(own), x + CELL * 0.47, y + ROW * 0.12);
        }
        const scene = wet(row) ? SEA[wrap(col + Math.floor(serial / 4) + Math.floor(landRoll * 3), 3)] : BEACH[wrap(col + line * stride + Math.floor(landRoll * 8), 8)];
        root.at(x, y + (wet(row) ? 0 : 0.42) * pieceSize, pieceSize, (p) => scene(p, things, side < 0.5 ? 0 : 1, tint), 0, mirror < 0.5);
      }
    }
    ctx.restore();
  },
};
