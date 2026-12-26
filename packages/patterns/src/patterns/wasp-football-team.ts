import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'insectSize', label: 'Insect Size', min: 0.85, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stripeDesigns', label: 'Stripe Designs', min: 1, max: 7, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'players', label: 'Players', min: 0.4, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Paint = string | CanvasGradient;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** The item at any place of an endless row, also before its start */
const ring = <T,>(list: readonly T[], index: number): T => list[wrapIndex(index, list.length)];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];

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

/** Ink or paper, whichever shows on a colour */
const inkOn = (look: Look, color: string) => distinct(color, [look.ink, look.pale], 95);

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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

// ── People, one unit tall, feet at y = 0 ─────────

type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm' | 'blow';

// ── Heads of animals, with a radius of one. `face` turns them from -1 to 1. ─────────

/** Two eyes, open or shut */
function beastEyes(pen: Pen, color: string, x: number, y: number, gap: number, mood: Mood, r = 0.1) {
  for (const side of [-1, 1]) {
    const ex = x + side * gap;
    if (mood === 'closed' || mood === 'blow') pen.arc(color, r * 0.9, ex, y - r * 0.5, r * 1.5, 0.1 * Math.PI, 0.9 * Math.PI);
    else if (mood === 'laugh') pen.arc(color, r * 0.9, ex, y + r * 0.6, r * 1.5, 1.1 * Math.PI, 1.9 * Math.PI);
    else {
      pen.disc(color, ex, y, r, r * 1.3);
      if (pen.pixel > 26) pen.disc(pen.look.pale, ex + r * 0.32, y - r * 0.5, r * 0.34);
      if (mood === 'sour') pen.line(color, r * 0.7, [ex - side * r * 1.4, y - r * 1.4], [ex + side * r * 1.4, y - r * 2.4]);
    }
  }
}

// ── Players. About 1.05 high from boots to feelers, the ground is y = 0. ─────────

interface Insect {
  /** The light and the dark of the shirt */
  shirt: string;
  dark: string;
  /** 0 broad … 6 fine and double: the only way to tell them apart */
  design: number;
  boot: string;
  scarf?: string;
  /** Bees are round and furry, wasps slim, a hornet large; a hoverfly has huge eyes */
  kind: 'wasp' | 'bee' | 'hornet' | 'fly';
}

interface Play {
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  face?: number;
  mood?: Mood;
  lean?: number;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
}

function shirtOf(pen: Pen, { shirt, dark, design }: Insect) {
  pen.flat(shirt, -0.6, -0.6, 1.2, 1.2);
  const bars = (gap: number, thick: number, from = 0) => {
    for (let y = -0.4 + from; y < 0.5; y += gap) pen.curve(dark, thick, [[-0.4, y - 0.03], [0, y + 0.03], [0.4, y - 0.03]]);
  };
  if (design === 0) bars(0.24, 0.12, 0.03);
  else if (design === 1) bars(0.16, 0.08);
  else if (design === 2) bars(0.105, 0.05);
  else if (design === 3) {
    bars(0.22, 0.09, 0.02);
    bars(0.22, 0.022, 0.115);
  } else if (design === 4) for (let y = -0.4; y < 0.5; y += 0.17) pen.line(dark, 0.075, ...Array.from({ length: 9 }, (_, i): Dot => [-0.4 + i * 0.1, y + (i % 2) * 0.07]));
  else if (design === 5) pen.at(0, 0, 1, (p) => {
    for (let x = -0.6; x < 0.7; x += 0.19) p.flat(dark, x, -0.8, 0.095, 1.6);
  }, 0.6);
  else for (let x = -0.4; x < 0.5; x += 0.15) pen.flat(dark, x, -0.6, 0.075, 1.2);
}

function insect(pen: Pen, who: Insect, { hands, feet, face = 0.4, mood = 'smile', lean = 0, held }: Play, wing: string) {
  const { look } = pen;
  const { shirt, dark, boot, scarf, kind } = who;
  const wide = kind === 'bee' ? 0.235 : kind === 'hornet' ? 0.25 : 0.19;
  const top = kind === 'hornet' ? -0.74 : -0.66;
  const back = face < 0 ? 1 : -1;
  // Wings: two pale leaves behind the back
  for (const [x, y, r, turn] of [[0.27, top - 0.02, 0.27, -0.55], [0.25, top + 0.2, 0.2, 0.1]]) pen.ball(wing, back * x, y, r, r * 0.46, back * turn);
  if (kind === 'wasp' || kind === 'hornet') pen.poly(dark, [[back * 0.06, -0.22], [back * (wide + 0.11), -0.1], [back * 0.12, -0.32]]);
  feet.forEach(([x, y], i) => {
    const hip: Dot = [(i ? 1 : -1) * 0.08, -0.26];
    pen.limb(dark, [hip, elbow(hip, [x, y - 0.06], 0.14, 0.14, face < 0 ? 1 : -1), [x, y - 0.06]], [0.04, 0.034, 0.032], 0);
    const w = face < 0 ? -1 : 1;
    pen.form(boot, (c) => {
      c.moveTo(x - w * 0.055, y - 0.12);
      c.lineTo(x + w * 0.045, y - 0.12);
      c.quadraticCurveTo(x + w * 0.06, y - 0.07, x + w * 0.13, y - 0.05);
      c.lineTo(x + w * 0.13, y);
      c.lineTo(x - w * 0.055, y);
      c.closePath();
    });
  });
  const arm = (i: 0 | 1) => {
    const from: Dot = [(i ? 1 : -1) * wide * 0.72, top + 0.2];
    pen.limb(dark, [from, elbow(from, hands[i], 0.17, 0.17, i ? -1 : 1), hands[i]], [0.036, 0.03, 0.03], 0);
    pen.ball(look.pale, hands[i][0], hands[i][1], 0.046);
    const thing = held?.[i];
    if (thing) pen.at(hands[i][0], hands[i][1], 1, thing);
  };
  arm(back < 0 ? 0 : 1);
  pen.at(0, -0.24, 1, (p) => {
    const height = -top - 0.24;
    const body = (c: Ctx) => traceSmooth(c, [[0, -height - 0.03], [wide * 0.8, -height + 0.08], [wide, -height * 0.45], [wide * 0.7, 0.03], [0, 0.1], [-wide * 0.7, 0.03], [-wide, -height * 0.45], [-wide * 0.8, -height + 0.08]]);
    p.form(shirt, body);
    p.clip(body, () => p.at(0, -height * 0.5, 1, (q) => shirtOf(q, who)));
    p.at(0, -height - 0.16, kind === 'hornet' ? 0.25 : 0.215, (q) => {
      const s = face * 0.3;
      for (const side of [-1, 1]) {
        q.curve(dark, 0.13, [[side * 0.34, -0.8], [side * 0.46, -1.3], [side * 0.86, -1.52]]);
        q.ball(dark, side * 0.9, -1.52, 0.15);
      }
      q.ball(kind === 'bee' ? lerpColor(shirt, look.pale, 0.2) : shirt, 0, 0, 1, 0.94);
      if (kind === 'bee') for (const [x, y, r] of [[-0.5, -0.78, 0.32], [0, -0.96, 0.36], [0.5, -0.78, 0.32]]) q.ball(dark, x, y, r);
      if (kind === 'hornet') q.poly(dark, [[-0.5, -0.86], [0, -0.3], [0.5, -0.86], [0, -0.98]]);
      if (kind === 'fly') for (const side of [-1, 1]) {
        q.ball(near(look, 6, 0.44), side * 0.62, -0.14, 0.5, 0.6, side * 0.2);
        q.ball(look.pale, side * 0.56, -0.3, 0.13);
      } else beastEyes(q, inkOn(look, shirt), s, 0.0, 0.42, mood, 0.14);
      for (const side of [-1, 1]) q.disc(lerpColor(shirt, near(look, 6, 0.52), 0.5), s + side * 0.68, 0.34, 0.17, 0.12);
      const line = inkOn(look, shirt);
      if (mood === 'open') q.disc(line, s, 0.5, 0.17, 0.2);
      else if (mood === 'sour') q.arc(line, 0.1, s, 0.66, 0.22, 1.2 * Math.PI, 1.8 * Math.PI);
      else if (mood === 'laugh') q.form(line, (c) => c.arc(s, 0.32, 0.32, 0.05, Math.PI - 0.05), 0);
      else q.arc(line, 0.1, s, 0.3, 0.26, 0.18 * Math.PI, 0.82 * Math.PI);
    }, lean);
    if (scarf) {
      p.limb(scarf, [[-wide * 0.72, -height + 0.05], [0, -height + 0.1], [wide * 0.72, -height + 0.05]], [0.045, 0.05, 0.045]);
      p.limb(scarf, [[back * wide * 0.6, -height + 0.07], [back * (wide + 0.12), -height + 0.12], [back * (wide + 0.26), -height + 0.04]], [0.045, 0.045, 0.05]);
      p.line(look.pale, 0.03, [back * (wide + 0.17), -height + 0.06], [back * (wide + 0.17), -height + 0.14]);
    }
  });
  arm(back < 0 ? 1 : 0);
}

/** The ball. It was larger at the start */
function plum(pen: Pen, x: number, y: number, r: number, bites = 0) {
  const skin = near(pen.look, 292, 0.36);
  pen.ball(skin, x, y, r);
  pen.curve(deep(pen.look, skin, 0.4), r * 0.12, [[x + r * 0.1, y - r * 0.95], [x + r * 0.34, y], [x + r * 0.1, y + r * 0.9]]);
  pen.disc(light(pen.look, skin, 0.5), x - r * 0.4, y - r * 0.4, r * 0.2, r * 0.14, -0.6);
  pen.line(near(pen.look, 28, 0.4), r * 0.18, [x, y - r * 0.9], [x + r * 0.12, y - r * 1.4]);
  pen.ball(near(pen.look, 120, 0.46), x + r * 0.5, y - r * 1.3, r * 0.36, r * 0.18, -0.3);
  if (!bites) return;
  // Somebody was hungry at half time
  const flesh = near(pen.look, 40, 0.7);
  for (const [dx, dy] of [[0.86, -0.3], [0.94, 0.24]].slice(0, bites)) pen.ball(flesh, x + r * dx, y + r * dy, r * 0.36);
}

interface Match {
  pen: Pen;
  wasp: (n: number, change?: Partial<Insect>) => Insect;
  bee: (n: number, change?: Partial<Insect>) => Insect;
  wing: string;
  tone: (n: number) => string;
}

const RUN: Play = { hands: [[-0.36, -0.46], [0.34, -0.6]], feet: [[-0.26, -0.1], [0.24, 0]], face: 0.6 };

const SCENES: readonly ((match: Match) => void)[] = [
  // The shot, and the one who came too late
  ({ pen, wasp, bee, wing }) => {
    pen.at(-0.44, 0, 1, (p) => insect(p, wasp(0), { hands: [[-0.36, -0.7], [0.32, -0.5]], feet: [[-0.1, 0], [0.32, -0.22]], face: 0.7, mood: 'laugh' }, wing));
    plum(pen, 0.2, -0.32, 0.15);
    for (const y of [-0.42, -0.3, -0.18]) pen.line(pen.look.pale, 0.022, [-0.06, y], [0.03, y]);
    pen.at(0.86, 0, 1, (p) => insect(p, bee(1), { hands: [[-0.34, -0.8], [0.34, -0.72]], feet: [[-0.3, -0.04], [0.16, 0]], face: 0.6, mood: 'open' }, wing), 0, true);
  },
  // The referee has given up and sits on the card box
  ({ pen, wasp, bee, wing, tone }) => {
    const black: Partial<Insect> = { shirt: lerpColor(pen.look.ink, pen.look.pale, 0.78), design: 6, kind: 'fly', scarf: undefined };
    pen.at(0, -0.02, 1, (p) => {
      p.box(tone(1), -0.24, -0.24, 0.48, 0.24, 0.03);
      p.at(0, -0.1, 1, (q) => insect(q, { ...wasp(0), ...black, kind: 'bee' }, { hands: [[-0.17, -0.58], [0.17, -0.58]], feet: [[-0.15, 0.1], [0.17, 0.1]], face: 0, mood: 'sour' }, wing));
      for (const [x, y, r, c] of [[-0.46, -0.02, 0.3, 48], [0.44, -0.0, -0.4, 4]]) p.at(x, y, 1, (q) => q.box(near(q.look, c, 0.62), -0.06, -0.09, 0.12, 0.17, 0.01), r);
    });
    pen.at(-0.82, 0, 0.98, (p) => insect(p, wasp(1), { hands: [[-0.28, -0.42], [0.36, -0.72]], feet: [[-0.13, 0], [0.13, 0]], face: 0.6, mood: 'open' }, wing));
    pen.at(0.84, 0, 0.98, (p) => insect(p, bee(2), { hands: [[-0.28, -0.42], [0.36, -0.72]], feet: [[-0.13, 0], [0.13, 0]], face: 0.6, mood: 'sour' }, wing), 0, true);
  },
  // A hornet stands in goal. The goal is full
  ({ pen, wasp, wing }) => {
    const net = lerpColor(pen.look.pale, pen.look.ink, 0.08);
    pen.clip((c) => c.rect(-0.86, -1.24, 1.72, 1.24), () => {
      for (let i = -12; i < 20; i++) {
        pen.line(withAlpha(net, 0.75), 0.018, [i * 0.16 - 0.7, -1.3], [i * 0.16 + 0.6, 0]);
        pen.line(withAlpha(net, 0.75), 0.018, [i * 0.16 + 0.6, -1.3], [i * 0.16 - 0.7, 0]);
      }
    });
    pen.form(pen.look.pale, (c) => {
      c.moveTo(-0.92, 0.02);
      c.lineTo(-0.92, -1.3);
      c.lineTo(0.92, -1.3);
      c.lineTo(0.92, 0.02);
      c.lineTo(0.83, 0.02);
      c.lineTo(0.83, -1.21);
      c.lineTo(-0.83, -1.21);
      c.lineTo(-0.83, 0.02);
      c.closePath();
    });
    pen.at(0, 0, 1.06, (p) => insect(p, wasp(0, { kind: 'hornet', shirt: near(p.look, 24, 0.6) }), { hands: [[-0.5, -0.72], [0.5, -0.72]], feet: [[-0.24, 0], [0.24, 0]], face: 0, mood: 'smile', held: [(h) => h.ball(h.look.pale, -0.01, -0.01, 0.1, 0.12), (h) => h.ball(h.look.pale, 0.01, -0.01, 0.1, 0.12)] }, wing));
  },
  // High ball. Flying is allowed, nobody wrote that down
  ({ pen, wasp, bee, wing }) => {
    plum(pen, 0.04, -1.16, 0.115, 1);
    pen.at(-0.42, -0.26, 0.96, (p) => insect(p, wasp(0), { hands: [[-0.36, -0.44], [0.3, -0.84]], feet: [[-0.2, 0.05], [0.12, -0.02]], face: 0.5, mood: 'open', lean: -0.2 }, wing), 0.16);
    pen.at(0.5, -0.22, 0.96, (p) => insect(p, bee(1), { hands: [[-0.36, -0.44], [0.3, -0.84]], feet: [[-0.2, 0.05], [0.12, -0.02]], face: 0.5, mood: 'laugh', lean: -0.2 }, wing), -0.16, true);
    for (const x of [-0.42, 0.5]) pen.disc(withAlpha(pen.look.ink, 0.22), x, 0.0, 0.26, 0.045);
  },
  // The team photograph. Find the hoverfly
  ({ pen, wasp, wing }) => {
    for (const [i, x] of [[0, -0.66], [1, -0.02], [2, 0.62]]) pen.at(x, -0.08, 0.9, (p) => insect(p, i === 1 ? wasp(i, { kind: 'fly', scarf: undefined }) : wasp(i), { hands: [[-0.24, -0.36], [0.24, -0.36]], feet: [[-0.1, 0], [0.1, 0]], face: i === 0 ? 0.2 : i === 1 ? 0.01 : -0.2, mood: i === 1 ? 'laugh' : 'smile' }, wing));
    plum(pen, 0.32, -0.08, 0.09, 2);
  },
  // The ball has not much time left
  ({ pen, wasp, bee, wing }) => {
    pen.at(-0.36, 0, 1, (p) => insect(p, bee(0), { hands: [[-0.24, -0.4], [0.24, -0.62]], feet: [[-0.12, 0], [0.12, 0]], face: 0.4, mood: 'closed', held: [null, (h) => plum(h, 0.05, -0.05, 0.1, 2)] }, wing));
    pen.at(0.52, 0, 1, (p) => insect(p, wasp(1), { ...RUN, mood: 'open' }, wing), 0, true);
  },
  // Three abreast, in step. It is their only plan
  ({ pen, wasp, wing }) => {
    for (const [i, x] of [[0, -0.74], [1, -0.02], [2, 0.7]]) pen.at(x, 0, 0.94, (p) => insect(p, wasp(i), { ...RUN, mood: (['laugh', 'smile', 'open'] as const)[i] }, wing));
  },
];

const WIDE = 2.76;
const HIGH = 1.66;

// scheme-mode: semantic — bg tints the air, foregrounds boots, scarves and flowers, shirts stay yellow and dark
export const waspFootballTeam: PatternGenerator = {
  name: 'wasp-football-team',
  displayName: 'Wasp Football Team',
  description:
    'The wasps play the bees and all wear the same shirt: the referee has given up, a hornet stands in goal, the ball is a plum and gets smaller, and a hoverfly has crept into the picture.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const insectSize = getParam(options, paramDefs, 'insectSize');
    const stripeDesigns = getParam(options, paramDefs, 'stripeDesigns');
    const players = getParam(options, paramDefs, 'players');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single, night, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.226, 60);
    const [slideX, slideY, first, stride, hue, mow] = rolls(forkRand(rand), 6);
    const placeAt = forkPlaces(rand);
    const kitAt = forkPlaces(rand);
    const crowdAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.0105);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const by = (level: number) => lerpColor(ink, pale, level);
    const green = single ? by(night ? 0.3 : 0.6) : lerpColor(near(look, 125, night ? 0.34 : 0.54), bg, 0.08);
    const mown = lerpColor(green, pale, night ? 0.12 : 0.2);
    const yellow = single ? by(0.96) : near(look, 48, 0.78);
    const dark = single ? by(0.06) : lerpColor(ink, near(look, 30, 0.2), 0.3);
    const wing = lerpColor(pale, near(look, 200, 0.8), single ? 0 : 0.24);
    const chalk = lerpColor(pale, green, 0.12);
    const colors = Array.from({ length: Math.max(5, brights.length) }, (_, i) => toned(look, ring(brights, i + Math.floor(hue * brights.length)), single ? [0.2, 0.9, 0.36][i % 3] : [0.44, 0.58, 0.36][i % 3]));
    const hop = pick([2, 3], stride);
    const [offX, offY] = [(slideX - 0.5) * WIDE, (slideY - 0.5) * HIGH];
    pen.flat(green, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    // Mown in slanting bands
    const lean = mow < 0.5 ? -0.5 : 0.5;
    const band = 0.86;
    for (const n of repeats(offX, band * 2, halfX + halfY * 0.6, band * 2)) {
      const x = offX + n * band * 2;
      const [y, slant] = [halfY + 0.1, (halfY + 0.1) * lean];
      pen.facet(mown, [x + slant, -y], [x + band + slant, -y], [x + band - slant, y], [x - slant, y]);
    }
    for (const row of repeats(offY, HIGH, halfY, HIGH)) {
      const floor = offY + row * HIGH;
      if (floor - HIGH > halfY || floor + 0.6 < -halfY) continue;
      // Lines of chalk, and half circles on them
      pen.flat(chalk, -halfX - 0.1, floor + 0.1, halfX * 2 + 0.2, 0.05);
      const shift = offX + wrapIndex(row, 2) * WIDE * 0.5;
      const cells = repeats(shift, WIDE, halfX, WIDE);
      for (const col of cells) if (wrapIndex(col, 2) === 0) pen.arc(chalk, 0.045, shift + (col + 0.5) * WIDE, floor + 0.12, 0.42, 0, Math.PI);
      for (const col of cells) {
        const x = shift + (col + 0.5) * WIDE;
        if (Math.abs(x) > halfX + 0.6) continue;
        const [a, b, c, d] = rolls(crowdAt(row, col), 4);
        const leaf = lerpColor(near(look, 130, 0.32), green, 0.1);
        if (wrapIndex(col + row, 3) === 0) {
          // A corner flag
          pen.line(pale, 0.034, [x, floor + 0.12], [x, floor - 0.72]);
          pen.poly(ring(colors, col), [[x, floor - 0.72], [x + 0.3, floor - 0.61], [x, floor - 0.48]]);
          continue;
        }
        // Spectators have the best seats, on daisies
        pen.limb(leaf, [[x, floor + 0.12], [x + 0.05, floor - 0.3], [x, floor - 0.62]], [0.03, 0.026, 0.024]);
        pen.blob(leaf, [[x + 0.02, floor - 0.02], [x + 0.2, floor - 0.22], [x + 0.26, floor - 0.12], [x + 0.12, floor]]);
        const petal = a < 0.6 ? lerpColor(pale, '#ffffff', 0.4) : distinct(green, [ring(colors, col), pale], 80);
        for (let i = 0; i < 10; i++) pen.at(x, floor - 0.66, 1, (p) => p.ball(petal, 0.2, 0, 0.1, 0.05), (i / 10) * TAU);
        pen.ball(near(look, 44, 0.72), x, floor - 0.66, 0.1);
        const shell = distinct(green, [near(look, 6, 0.5), ink], 60);
        const guest = c < 0.5;
        pen.at(x, floor - 0.7, 1, (p) => {
          if (guest) {
            // A ladybird
            const back = (k: Ctx) => k.arc(0, 0, 0.17, Math.PI, TAU);
            p.ball(ink, 0.15, -0.06, 0.075);
            p.disc(pale, 0.175, -0.075, 0.02);
            p.form(shell, back);
            for (const [dx, dy] of [[-0.08, -0.06], [0.02, -0.1], [0.07, -0.04]]) p.disc(ink, dx, dy, 0.026);
          } else {
            // A caterpillar with a flag
            const skin = distinct(green, [near(look, 90, 0.72), pale], 60);
            for (const [dx, dy] of [[-0.2, -0.02], [-0.1, -0.06], [0, -0.04]]) p.ball(skin, dx, dy, 0.075);
            p.ball(skin, 0.1, -0.12, 0.095);
            for (const dx of [0.08, 0.15]) p.disc(ink, dx, -0.13, 0.016);
            p.arc(ink, 0.016, 0.12, -0.1, 0.035, 0.2, 2.8);
          }
          p.line(ink, 0.018, [-0.1, -0.1], [-0.18, -0.36]);
          p.poly(b < 0.5 ? yellow : ring(colors, col + 1), [[-0.18, -0.36], [-0.4, -0.32], [-0.16, -0.2]]);
        }, 0, d < 0.5);
      }
      for (const col of cells) {
        const x = shift + col * WIDE;
        if (Math.abs(x) > halfX + 1.5) continue;
        const [here, flip, tint] = rolls(placeAt(row, col), 3);
        const own = Math.floor(tint * 5);
        const tone = (n: number) => distinct(green, [ring(colors, own + n), ring(colors, own + n + 1), pale, ink], 60);
        const serial = col + row * hop + Math.floor(first * SCENES.length);
        const kit = (kind: Insect['kind']) => (n: number, change: Partial<Insect> = {}): Insect => {
          const [a, b] = rolls(kitAt(row, col, n), 2);
          return { kind, shirt: yellow, dark, design: wrapIndex(serial * 2 + n * 3 + Math.floor(a * 2), 7) % stripeDesigns, boot: tone(n), scarf: b < 0.55 ? distinct(yellow, [tone(n + 1), tone(n + 2), pale], 60) : undefined, ...change };
        };
        const match: Match = { pen, wasp: kit('wasp'), bee: kit('bee'), wing, tone };
        pen.at(x, floor + 0.08, insectSize, (p) => {
          if (here < players) SCENES[wrapIndex(serial, SCENES.length)]({ ...match, pen: p });
          else {
            // The bench: one sleeps, the ball is safe
            p.box(near(look, 28, 0.5), -0.6, -0.26, 1.2, 0.07, 0.02);
            for (const s of [-1, 1]) p.line(near(look, 28, 0.4), 0.05, [s * 0.48, -0.2], [s * 0.48, 0]);
            plum(p, 0.3, -0.38, 0.12);
          }
        }, 0, flip < 0.5);
      }
    }
    ctx.restore();
  },
};
