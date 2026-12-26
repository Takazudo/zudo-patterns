import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'guestSize', label: 'Guest Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dances', label: 'Dances', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'garlands', label: 'Garlands', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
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
  protected fork(pixel: number, rim: number): Pen {
    return new Pen(this.ctx, this.look, pixel, rim);
  }
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(this.fork(pixel * size, rim));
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
    const { ctx, pixel } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(color, () => {
      for (const [i, [x, y, w]] of spots.entries()) ctx.lineTo(x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w);
      const [x1, y1, w1] = spots[last];
      ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
      for (let i = last; i >= 0; i--) {
        const [x, y, w] = spots[i];
        ctx.lineTo(x - Math.sin(heading[i]) * w, y + Math.cos(heading[i]) * w);
      }
      const [x0, y0, w0] = spots[0];
      ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
      ctx.closePath();
    }, rim);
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

// ── People, one unit tall, standing on y = 0 ─────────

type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

// ── The scene ─────────

/** At least eight strong tones, neighbours differ in hue or in brightness */
function poolOf(look: Look, levels: readonly number[] = [0.5, 0.66, 0.38]): string[] {
  const base = look.single ? [look.brights[0]] : look.brights;
  const pool: string[] = [];
  for (let i = 0; pool.length < Math.max(8, base.length); i++) {
    const round = Math.floor(i / base.length);
    pool.push(toned(look, base[i % base.length], levels[(i + round) % levels.length]));
  }
  return pool;
}

/** Two families and one accent */
interface Party {
  dot: string;
  line: string;
  accent: string;
  ground: string;
  floor: string;
}
type Headwear = 'none' | 'top' | 'bow' | 'party' | 'flower' | 'bowler' | 'veil' | 'glasses' | 'feather';
const DRESS: readonly Headwear[] = ['none', 'party', 'bow', 'bowler', 'flower', 'glasses', 'feather', 'top'];

function dress(pen: Pen, what: Headwear, party: Party, on: string) {
  const { look } = pen;
  const color = distinct(on, [party.accent, look.pale, look.ink], 80);
  if (what === 'top') {
    pen.box(look.ink, -0.42, -0.92, 0.84, 0.84, 0.04);
    pen.flat(party.accent, -0.42, -0.36, 0.84, 0.18);
    pen.box(look.ink, -0.74, -0.16, 1.48, 0.17, 0.08);
  } else if (what === 'bowler') {
    pen.form(color, (c) => {
      c.moveTo(-0.46, -0.08);
      c.bezierCurveTo(-0.5, -0.8, 0.5, -0.8, 0.46, -0.08);
      c.closePath();
    });
    pen.box(color, -0.72, -0.14, 1.44, 0.15, 0.07);
  } else if (what === 'party') {
    pen.poly(color, [[-0.4, 0.04], [0, -0.96], [0.4, 0.04]]);
    pen.ball(distinct(color, [look.pale, look.ink], 80), 0, -0.98, 0.15);
    pen.line(distinct(color, [look.pale, look.ink], 80), 0.1, [-0.24, -0.3], [0.26, -0.18]);
  } else if (what === 'bow') {
    for (const s of [-1, 1]) pen.poly(color, [[0, -0.12], [s * 0.52, -0.42], [s * 0.52, 0.14]]);
    pen.ball(color, 0, -0.12, 0.14);
  } else if (what === 'flower') {
    for (let i = 0; i < 5; i++) pen.ball(color, ...polar(0.2, (i * TAU) / 5, 0.24, -0.1), 0.16);
    pen.disc(distinct(color, [look.pale, look.ink], 80), 0.24, -0.1, 0.12);
  } else if (what === 'feather') pen.blob(color, [[-0.1, 0], [-0.22, -0.6], [0.24, -1.05], [0.3, -0.5]]);
  else if (what === 'veil') {
    pen.blob(light(look, look.pale, 1), [[0, -0.2], [-0.7, 0.1], [-1.25, 1.3], [-0.7, 1.7], [-0.62, 0.7], [0, 0.12], [0.5, 0.1]]);
    for (const x of [-0.36, 0, 0.36]) pen.ball(party.accent, x, -0.12 + Math.abs(x) * 0.3, 0.15);
  }
}

function faceOn(pen: Pen, on: string, mood: Mood, x = 0, y = 0, size = 1, glasses = false, blush?: string) {
  const { look } = pen;
  const dark = distinct(on, [look.ink, look.pale], 100);
  pen.at(x, y, size, (p) => {
    if (blush) for (const s of [-1, 1]) p.disc(blush, s * 0.56, 0.2, 0.17, 0.12);
    for (const s of [-1, 1]) {
      if (mood === 'laugh' || mood === 'shut') p.arc(dark, 0.12, s * 0.3, 0.02, 0.15, Math.PI + 0.1, TAU - 0.1);
      else if (mood === 'sleep') p.arc(dark, 0.12, s * 0.3, -0.1, 0.15, 0.1, Math.PI - 0.1);
      else p.disc(dark, s * 0.3, -0.06, 0.11, 0.15);
      if (glasses) p.arc(dark, 0.08, s * 0.32, -0.04, 0.27, 0, TAU);
    }
    if (mood === 'open') p.disc(dark, 0, 0.36, 0.14, 0.17);
    else if (mood === 'laugh') p.form(dark, (c) => {
      c.arc(0, 0.22, 0.28, 0, Math.PI);
      c.closePath();
    }, 0);
    else p.arc(dark, 0.11, 0, 0.12, 0.26, 0.18 * Math.PI, 0.82 * Math.PI);
  });
}

interface Guest {
  hat: Headwear;
  mood: Mood;
  /** Size, 1 is the usual one */
  tall: number;
  /** 0 full, 1 ring, 2 with a belt, 3 with small dots */
  plan: number;
  arms: readonly [Dot, Dot];
  /** One leg in the air */
  kick: number;
  lean: number;
  color: string;
}

const shoes = (pen: Pen, feet: readonly Dot[], hip: Dot, kick: number, color: string) => {
  feet.forEach(([x, y], i) => {
    const up = i === 1 ? kick : 0;
    const foot: Dot = [x + up * 0.24, y - up * 0.22];
    pen.line(color, 0.05, [hip[0] + x * 0.6, hip[1]], [(hip[0] + x + foot[0]) / 2 + 0.03 * (i ? 1 : -1), mix(hip[1], foot[1], 0.55)], foot);
    pen.disc(color, foot[0] + (i ? 0.05 : -0.05), foot[1] - 0.02, 0.085, 0.045);
  });
};

/** A round guest, about one tall, on y = 0 */
function dotGuest(pen: Pen, party: Party, guest: Guest) {
  const { look } = pen;
  const { hat, mood, tall, plan, arms, kick, lean, color } = guest;
  const r = 0.33 * tall;
  const y = -0.22 - r;
  const limb = distinct(party.ground, [look.ink, look.pale], 100);
  shoes(pen, [[-0.12, 0], [0.12, 0]], [0, -0.26], kick, limb);
  pen.at(0, y, 1, (p) => {
    if (hat === 'veil') p.at(0, -r * 0.8, r, (q) => dress(q, 'veil', party, color), 0, false, 0.07);
    arms.forEach(([ax, ay], i) => {
      const s = i ? 1 : -1;
      p.curve(limb, 0.05, [[s * r * 0.9, 0.02], [(s * r + ax) / 2, (ay + 0.02) / 2 + 0.06], [ax, ay]]);
      p.disc(limb, ax, ay, 0.05);
    });
    p.ball(color, 0, 0, r);
    const trim = distinct(color, [party.accent, look.pale, look.ink], 80);
    if (plan === 1) p.arc(trim, 0.05, 0, 0, r * 0.82, 0, TAU);
    if (plan === 2) p.clip((c) => c.arc(0, 0, r, 0, TAU), () => p.flat(trim, -r, r * 0.52, r * 2, r * 0.24));
    if (plan === 3) for (let i = 0; i < 9; i++) p.disc(trim, ...polar(r * 0.8, (i / 9) * TAU + 0.3), 0.032);
    faceOn(p, color, mood, 0, -r * 0.08, r * 0.86, hat === 'glasses', lerpColor(color, party.accent, 0.5));
    if (hat !== 'veil') p.at(0, -r * 0.86, r * 0.82, (q) => dress(q, hat, party, color), 0, false, 0.07);
    else p.at(0, -r * 0.86, r * 0.82, (q) => {
      for (const x of [-0.4, 0, 0.4]) q.ball(party.accent, x, -0.02 + Math.abs(x) * 0.3, 0.2);
    }, 0, false, 0.07);
  }, lean);
}

/** A stiff guest: a thick stroke with a face at its upper end */
function lineGuest(pen: Pen, party: Party, guest: Guest, zigzag = false) {
  const { look } = pen;
  const { hat, mood, tall, plan, arms, kick, lean, color } = guest;
  const high = 1.02 * tall;
  const w = 0.14;
  const limb = distinct(party.ground, [look.ink, look.pale], 100);
  shoes(pen, [[-0.08, 0], [0.08, 0]], [0, -0.24], kick, limb);
  pen.at(0, -0.2, 1, (p) => {
    arms.forEach(([ax, ay], i) => {
      const s = i ? 1 : -1;
      p.curve(limb, 0.05, [[s * w * 0.7, -high * 0.5], [(s * w + ax) / 2, (ay - high * 0.5 - 0.3) / 2 + 0.06], [ax, ay - 0.3]]);
      p.disc(limb, ax, ay - 0.3, 0.05);
    });
    const trim = distinct(color, [party.accent, look.pale, look.ink], 80);
    if (zigzag) {
      // Nobody dances like this uncle
      const path: Dot[] = [[0, 0], [0.24, -0.2], [-0.24, -0.42], [0.24, -0.64], [0, -0.86], [0, -1.12]];
      p.line(deep(look, color, 0.72), 0.27, ...path);
      p.line(color, 0.23, ...path);
      p.ball(color, 0, -1.06, 0.2);
      faceOn(p, color, 'laugh', 0, -1.08, 0.2, false, lerpColor(color, party.accent, 0.5));
      p.at(0, -1.24, 0.24, (q) => dress(q, hat, party, color), 0.2, false, 0.07);
      return;
    }
    p.box(color, -w, -high, w * 2, high, w);
    if (plan === 1) for (let i = 1; i < 5; i++) p.flat(trim, -w, -high * 0.6 + i * high * 0.11, w * 2, high * 0.045);
    if (plan === 2) p.flat(trim, -0.03, -high * 0.58, 0.06, high * 0.5);
    if (plan === 3) for (const s of [-1, 1]) p.poly(trim, [[0, -high * 0.58], [s * 0.12, -high * 0.63], [s * 0.12, -high * 0.53]], 0.01);
    faceOn(p, color, mood, 0, -high + w * 1.35, w * 1.12, hat === 'glasses', lerpColor(color, party.accent, 0.5));
    p.at(0, -high + 0.03, w * 1.5, (q) => dress(q, hat, party, color), 0, false, 0.08);
  }, lean);
}

/** A comma: a dot with a tail. It has caught the flowers. */
function comma(pen: Pen, party: Party) {
  const { look } = pen;
  const limb = distinct(party.ground, [look.ink, look.pale], 100);
  pen.curve(limb, 0.05, [[0.2, -0.6], [0.4, -0.72], [0.4, -0.94]]);
  pen.blob(party.accent, [[0, -0.96], [0.26, -0.84], [0.32, -0.56], [0.22, -0.2], [-0.12, 0], [-0.24, -0.04], [0, -0.2], [0.02, -0.34], [-0.22, -0.44], [-0.28, -0.7]]);
  faceOn(pen, party.accent, 'laugh', 0.01, -0.66, 0.27);
  bouquet(pen, party, 0.42, -1.04);
}

function bouquet(pen: Pen, party: Party, x: number, y: number) {
  const { look } = pen;
  pen.poly(look.pale, [[x - 0.13, y], [x + 0.13, y], [x + 0.03, y + 0.26], [x - 0.03, y + 0.26]]);
  for (const [dx, dy, k] of [[-0.12, -0.02, 0], [0.12, -0.02, 1], [0, -0.13, 1], [0, 0.01, 0]]) {
    pen.ball(k ? party.accent : party.dot, x + dx, y + dy, 0.09);
    pen.disc(look.pale, x + dx, y + dy, 0.035);
  }
}

/** Floors of dots and of lines, one on another */
function cake(pen: Pen, party: Party, floors: number) {
  const { look } = pen;
  pen.box(look.ink, -0.94, -0.1, 1.88, 0.1, 0.05);
  for (let i = 0; i < floors; i++) {
    const w = 0.84 - i * 0.2;
    const y = -0.1 - i * 0.42;
    pen.box(i % 2 ? party.accent : look.pale, -w, y - 0.42, w * 2, 0.42, 0.05);
    if (i % 2 === 0) for (let k = 0; k < 7 - i; k++) pen.disc(party.dot, mix(-w + 0.13, w - 0.13, k / (6 - i)), y - 0.18, 0.085);
    else for (let k = 0; k < 9 - i; k++) pen.flat(party.line, mix(-w + 0.06, w - 0.13, k / (8 - i)), y - 0.34, 0.07, 0.26);
    const drips = Math.round(w * 9);
    for (let k = 0; k < drips; k++) pen.disc(i % 2 ? look.pale : party.accent, mix(-w + 0.06, w - 0.06, k / (drips - 1)), y - 0.41, 0.075, 0.09);
  }
  const top = -0.1 - floors * 0.42;
  pen.ball(party.dot, -0.12, top - 0.14, 0.13);
  pen.box(party.line, 0.05, top - 0.38, 0.12, 0.37, 0.06);
}

/** Dots and lines in turn on a string */
function garland(pen: Pen, party: Party, x0: number, x1: number, y: number, sag: number) {
  const string = distinct(party.ground, [pen.look.ink, pen.look.pale], 100);
  const at = (t: number): Dot => [mix(x0, x1, t), y + sag * 4 * t * (1 - t)];
  const n = Math.max(6, Math.round((x1 - x0) / 0.3));
  pen.curve(string, 0.025, Array.from({ length: 9 }, (_, i) => at(i / 8)));
  for (let i = 0; i < n; i++) {
    const [x, py] = at((i + 0.5) / n);
    if (i % 2) pen.box([party.line, party.accent][(i >> 1) % 2], x - 0.045, py, 0.09, 0.32, 0.045);
    else pen.ball([party.dot, party.dot, party.accent][(i >> 1) % 3], x, py + 0.1, 0.105);
  }
}

// scheme-mode: semantic — bg is the hall, two foregrounds are the two families, a third is the accent
export const dotAndLineWedding: PatternGenerator = {
  name: 'dot-and-line-wedding',
  displayName: 'Dot and Line Wedding',
  description:
    'The dot marries the line, and both families have come: the dots roll, the lines stand stiffly, a zigzag uncle dances alone, the cake is made of both, and a comma has caught the flowers.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const guestSize = getParam(options, paramDefs, 'guestSize');
    const dances = getParam(options, paramDefs, 'dances');
    const garlands = getParam(options, paramDefs, 'garlands');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.215, 46) * guestSize;
    const [slideX, slideY, order] = rolls(forkRand(rand), 3);
    const guestAt = forkPlaces(rand);
    const hallAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.024);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const pool = poolOf(look, night ? [0.66, 0.56, 0.76] : [0.42, 0.54, 0.34]);
    const ground = night ? lerpColor(bg, pale, 0.05) : lerpColor(bg, pale, 0.25);
    const dot = distinct(ground, pool, 90);
    const seen = [...pool.slice(2), ...pool, ink, pale].filter((color) => contrastRatio(color, ground) >= 1.5);
    const line = distinct(dot, seen.length > 0 ? seen : [night ? pale : ink], 90);
    const accent = distinct(line, [near(look, 44, 0.72), ...pool, pale, ink].filter((color) => color !== dot), 90);
    const party: Party = { dot, line, accent, ground, floor: lerpColor(ground, night ? pale : dot, night ? 0.08 : 0.13) };

    const ROW = 2.2;
    const [offX, offY] = [slideX * 1.3, slideY * ROW - ROW];
    pen.flat(ground, -halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);

    /** Six kinds of place, each this wide */
    const WIDE = [3.2, 3.3, 2.5, 4.1, 2.9, 1.7] as const;
    const TOTAL = WIDE.reduce((sum, w) => sum + w, 0);
    for (let row = Math.floor((-halfY - offY) / ROW); (row - 1) * ROW + offY < halfY; row++) {
      const floor = offY + (row + 1) * ROW;
      // Parquet: dots under the one row, lines under the other
      pen.flat(party.floor, -halfX - 0.1, floor - 0.3, halfX * 2 + 0.2, 0.46);
      for (let i = Math.floor(-halfX / 0.3) - 1; i * 0.3 < halfX + 0.3; i++) {
        const tone = lerpColor(party.floor, ground, 0.6);
        if (wrap(row, 2)) pen.disc(tone, i * 0.3, floor + 0.04, 0.06);
        else pen.flat(tone, i * 0.3, floor - 0.02, 0.05, 0.14);
      }
      const shift = offX + wrap(row * 5 + Math.floor(order * 7), 7) * (TOTAL / 7);
      for (let i = Math.floor((-halfX - shift) / 2.6) - 1; i * 2.6 + shift < halfX; i++) if (hallAt(row, i, 9)() < garlands) garland(pen, party, i * 2.6 + shift, (i + 1) * 2.6 + shift, floor - 2.12, 0.22);

      for (let turn = Math.floor((-halfX - shift) / TOTAL) - 1; turn * TOTAL + shift < halfX; turn++) {
        // Confetti of both families
        for (let i = 0; i < 40; i++) {
          const [cx, cy, tone, tilt] = rolls(hallAt(row, turn, 10 + i), 4);
          const [x, y] = [turn * TOTAL + shift + cx * TOTAL, floor - 1.62 + cy * 0.5];
          if (x < -halfX - 0.1 || x > halfX + 0.1) continue;
          const color = pick([dot, line, accent], tone);
          if (i % 2) pen.disc(color, x, y, 0.04);
          else pen.line(color, 0.045, [x, y], polar(0.13, tilt * TAU, x, y));
        }
        let left = turn * TOTAL + shift;
        for (const [kind, wide] of WIDE.entries()) {
          const x0 = left;
          left += wide;
          if (x0 > halfX + 0.5 || left < -halfX - 0.5) continue;
          const mine = (n: number) => rolls(guestAt(row, turn * 6 + kind, n), 7);
          const guest = (n: number, change: Partial<Guest>, family: 'dot' | 'line'): Guest => {
            const [hat, mood, tall, plan, l, r, shade] = mine(n);
            const base = family === 'dot' ? dot : line;
            return {
              hat: pick(DRESS, hat),
              mood: pick(['smile', 'laugh', 'open', 'shut'] as const, mood),
              tall: 0.74 + tall * 0.34,
              plan: Math.floor(plan * 4),
              arms: [[-0.5, mix(0.2, -0.2, l)], [0.5, mix(0.2, -0.2, r)]],
              kick: 0,
              lean: 0,
              color: shade < 0.7 ? base : lerpColor(base, shade < 0.85 ? pale : ink, 0.3),
              ...change,
            };
          };
          const place = (x: number, draw: (p: Pen) => void, size = 1, up = 0) => {
            pen.disc(lerpColor(party.floor, ink, 0.16), x, floor - 0.02, 0.36 * size, 0.055);
            pen.at(x, floor - 0.04 - up, size, draw);
          };
          if (kind === 0) {
            // The couple, under an arch of dots and lines
            const cx = x0 + wide / 2;
            for (let i = 0; i <= 14; i++) {
              const [ax, ay] = polar(1.18, Math.PI + (i / 14) * Math.PI, cx, floor - 0.66);
              pen.at(ax, ay, 1, (p) => (i % 2 ? p.box(line, -0.055, -0.15, 0.11, 0.3, 0.055) : p.ball(i % 4 ? accent : dot, 0, 0, 0.11)), Math.PI * (i / 14) - Math.PI / 2 + (i % 2 ? Math.PI / 2 : 0));
            }
            for (const s of [-1, 1]) {
              pen.box(line, cx + s * 1.18 - 0.055, floor - 0.52, 0.11, 0.3, 0.055);
              pen.ball(accent, cx + s * 1.18, floor - 0.12, 0.1);
            }
            place(cx - 0.42, (p) => dotGuest(p, party, guest(0, { hat: 'veil', mood: 'laugh', tall: 1, plan: 0, color: dot, arms: [[-0.5, 0.1], [0.46, 0.06]] }, 'dot')), 1.12);
            place(cx + 0.46, (p) => lineGuest(p, party, guest(1, { hat: 'top', mood: 'smile', tall: 1, plan: 3, color: line, arms: [[-0.36, -0.12], [0.42, 0.1]] }, 'line')), 1.12);
            pen.form(accent, (c) => {
              c.moveTo(cx + 0.06, floor - 1.36);
              c.bezierCurveTo(cx - 0.32, floor - 1.62, cx - 0.06, floor - 1.86, cx + 0.06, floor - 1.68);
              c.bezierCurveTo(cx + 0.18, floor - 1.86, cx + 0.44, floor - 1.62, cx + 0.06, floor - 1.36);
            });
          } else if (kind === 1) {
            // Pairs of one dot and one line
            for (let i = 0; i < 2; i++) {
              const cx = x0 + 0.85 + i * 1.6;
              const swing = (mine(20 + i)[0] - 0.5) * 0.7 * dances;
              const hop = dances * 0.2 * (i ? 1 : 0.4);
              place(cx - 0.34, (p) => dotGuest(p, party, guest(i * 2, { lean: swing, kick: dances, arms: [[-0.52, -0.26 * dances], [0.4, -0.12]] }, 'dot')), 0.94, hop);
              place(cx + 0.42, (p) => lineGuest(p, party, guest(i * 2 + 1, { lean: -swing * 0.8, kick: dances * 0.8, arms: [[-0.36, -0.12], [0.42, -0.34 * dances]] }, 'line')), 0.94, hop * 0.6);
            }
          } else if (kind === 2) {
            place(x0 + 0.98, (p) => cake(p, party, 4), 0.94);
            place(x0 + 2.16, (p) => (mine(3)[0] < 0.5 ? comma(p, party) : dotGuest(p, party, guest(3, { mood: 'open', arms: [[-0.52, -0.2], [0.4, 0.1]] }, 'dot'))), 0.86);
          } else if (kind === 3) {
            // A ring of dancers: the far half small and high, the near half large and low
            const cx = x0 + wide / 2;
            const spin = mine(30)[0];
            const ring = Array.from({ length: 9 }, (_, i) => {
              const angle = ((i + spin) / 9) * TAU;
              return { i, x: cx + Math.cos(angle) * 1.55, up: 0.3 - Math.sin(angle) * 0.3 };
            }).sort((a, b) => b.up - a.up);
            pen.stroke(accent, 0.05, (c) => c.ellipse(cx, floor - 0.3, 1.55, 0.3, 0, 0, TAU));
            for (const { i, x, up } of ring) {
              const lean = Math.sin(i * 2.1) * 0.34 * dances;
              const change = { lean, kick: i % 2 ? dances : dances * 0.3, arms: [[-0.5, -0.16 * dances], [0.5, -0.16 * dances]] as [Dot, Dot], tall: 0.84 };
              pen.at(x, floor - up + 0.02, 0.92 - up * 0.42, (p) => (i % 2 ? lineGuest(p, party, guest(i, { ...change, tall: 0.86 }, 'line')) : dotGuest(p, party, guest(i, change, 'dot'))));
            }
          } else if (kind === 4) {
            // The aunts of the line stand stiffly, a small dot rolls past
            for (let i = 0; i < 4; i++) place(x0 + 0.36 + i * 0.5, (p) => lineGuest(p, party, guest(i, { tall: 0.8 + ((i * 3 + turn) & 3) * 0.1, arms: [[-0.19, 0.14], [0.19, 0.14]], mood: i % 3 ? 'smile' : 'shut' }, 'line')), 0.96);
            const roll = guest(9, { tall: 0.62, lean: 1.1 }, 'dot');
            const rx = x0 + 2.45;
            for (const k of [0, 1, 2]) pen.line(accent, 0.045, [rx - 0.36 - k * 0.04, floor - 0.12 - k * 0.12], [rx - 0.6 - k * 0.04, floor - 0.12 - k * 0.12]);
            pen.at(rx, floor - 0.26, 1, (p) => {
              p.ball(roll.color, 0, 0, 0.23);
              faceOn(p, roll.color, 'laugh', 0, 0, 0.2, false, lerpColor(roll.color, accent, 0.5));
            }, 0.9);
          } else {
            // The uncle has the floor to himself
            const cx = x0 + wide / 2;
            place(cx, (p) => lineGuest(p, party, guest(0, { hat: 'party', arms: [[-0.56, -0.5], [0.56, -0.7]], kick: dances }, 'line'), true), 1.08);
            for (const s of [-1, 1]) for (const k of [0, 1]) pen.arc(accent, 0.045, cx, floor - 0.66, 0.68 + k * 0.13, s > 0 ? -0.35 : Math.PI - 0.35, s > 0 ? 0.35 : Math.PI + 0.35);
          }
        }
      }
    }
    ctx.restore();
  },
};
