import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, hasWarmth, paperGrain, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sceneSize', label: 'Scene Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sunlight', label: 'Sunlight', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'travellers', label: 'Travellers', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const span = (count: number) => Array.from({ length: count }, (_, i) => i);
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Pictures shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels. The backing scale is taken out here, so the oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.72, smallest));
}

/** The few inks of one picture. Every ink has a tone for the sun and one for the shadow. */
interface Inks {
  sky: string;
  low: string;
  far: string;
  farShade: string;
  rock: string;
  rockShade: string;
  one: string;
  oneShade: string;
  two: string;
  twoShade: string;
  snow: string;
  snowShade: string;
  dark: string;
  sun: string;
}
interface Look {
  day: Inks;
  night: Inks;
  skins: readonly string[];
  /** 0.2 to 1: how hard the sun is */
  sunlight: number;
  travellers: number;
}

function through(ctx: Ctx, points: readonly Dot[], closed: boolean) {
  const n = points.length;
  const at = (i: number) => (closed ? points[wrapIndex(i, n)] : points[clamp(i, 0, n - 1)]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** A stencil and a pot of flat ink */
class Poster {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly own: readonly number[],
  ) {}
  at(x: number, y: number, size: number, draw: (poster: Poster) => void, turn = 0, mirror = false) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Poster(ctx, this.look, this.pixel * size, this.own));
    ctx.restore();
  }
  poly(color: string, points: readonly Dot[]) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const [i, [x, y]] of points.entries()) if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
    ctx.fill();
  }
  round(color: string, points: readonly Dot[]) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    through(ctx, points, true);
    ctx.fill();
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r = 0) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    if (r > 0) ctx.roundRect(x, y, w, h, r);
    else ctx.rect(x, y, w, h);
    ctx.fill();
  }
  line(color: string, points: readonly Dot[], width: number, smooth = true, cap: CanvasLineCap = 'round') {
    const { ctx, pixel } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.9 / pixel);
    ctx.lineCap = cap;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    if (smooth) through(ctx, points, false);
    else for (const [x, y] of points) ctx.lineTo(x, y);
    ctx.stroke();
  }
  /** Draws only inside a shape */
  inside(points: readonly Dot[], draw: () => void, smooth = false) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    if (smooth) through(ctx, points, true);
    else for (const [x, y] of points) ctx.lineTo(x, y);
    ctx.clip();
    draw();
    ctx.restore();
  }
  /** A thing with a left and a right outline, [y, left, right], and its shadow on the right */
  body(color: string, shade: string, rows: readonly (readonly [number, number, number])[], from = 0.6) {
    this.poly(color, [...rows.map(([y, l]): Dot => [l, y]), ...rows.map(([y, , r]): Dot => [r, y]).reverse()]);
    this.poly(shade, [...rows.map(([y, l, r]): Dot => [mix(l, r, from), y]), ...rows.map(([y, , r]): Dot => [r, y]).reverse()]);
  }
  /** Bent outlines from corner to corner, so that a ridge is not a ruler */
  private crag(a: Dot, b: Dot, seed: number, rough: number, steps = 4): Dot[] {
    return span(steps + 1).map((i): Dot => {
      const [x, y] = between(a, b, i / steps);
      const off = i > 0 && i < steps ? (this.own[wrapIndex(seed + i, this.own.length)] - 0.5) * rough : 0;
      return [x + off, y + off * 0.4];
    });
  }
  /** A mountain in two planes: one for the sun, one for the shadow */
  peak(top: Dot, left: Dot, right: Dot, light: string, shade: string, seed: number, snow?: readonly [string, string], cap = 0.36) {
    const high = left[1] - top[1];
    const [outL, outR] = [this.crag(top, left, seed, high * 0.16), this.crag(top, right, seed + 5, high * 0.16)];
    const foot: Dot = [mix(left[0], right[0], 0.42), Math.max(left[1], right[1])];
    const ridge = span(6).map((i): Dot => {
      const [x, y] = between(top, foot, i / 5);
      return [x + (i % 2 ? 1 : -1) * (i && i < 5 ? high * 0.055 : 0), y];
    });
    this.poly(light, [...outL, ...outR.slice().reverse()]);
    this.poly(shade, [...ridge, ...outR.slice().reverse()]);
    // One more plane on each side
    this.poly(shade, [between(top, left, 0.42), between(ridge[2], left, 0.3), between(ridge[4], left, 0.34), between(top, left, 0.78)]);
    this.poly(light, [between(ridge[2], right, 0.24), between(ridge[3], right, 0.38), between(ridge[4], right, 0.2)]);
    if (snow) {
      const edge = (from: Dot, to: Dot, k: number) => between(from, to, cap * (k % 2 ? 0.66 : 1.08));
      this.poly(snow[0], [top, edge(top, outL[4], 0), between(edge(top, outL[4], 1), edge(top, ridge[5], 1), 0.35), between(edge(top, outL[4], 0), edge(top, ridge[5], 0), 0.68), edge(top, ridge[5], 1)]);
      this.poly(snow[1], [top, edge(top, ridge[5], 1), between(edge(top, ridge[5], 0), edge(top, outR[4], 0), 0.3), between(edge(top, ridge[5], 1), edge(top, outR[4], 1), 0.62), edge(top, outR[4], 0)]);
    }
  }
  cloud(color: string, x: number, y: number, w: number, humps = 4) {
    for (const i of span(humps)) {
      const t = humps > 1 ? i / (humps - 1) : 0.5;
      const r = w * (humps > 6 ? 0.55 : 1) * (0.13 + 0.1 * Math.sin(Math.PI * clamp(t * 0.8 + 0.1)) + 0.03 * (i % 2));
      this.disc(color, x + (t - 0.5) * w * 0.72, y - r * 0.62, r);
    }
    this.box(color, x - w * 0.5, y - w * 0.12, w, w * 0.12, w * 0.06);
  }
  pine(x: number, y: number, h: number, light: string, shade: string) {
    this.poly(light, [[x, y - h], [x - h * 0.2, y], [x + h * 0.2, y]]);
    this.poly(shade, [[x, y - h], [x - h * 0.02, y], [x + h * 0.2, y]]);
  }
}

// ── Travellers. One unit is the height of a grown person, who stands on y = 0. ─────────

interface Traveller {
  wear: 'suit' | 'tails' | 'coat' | 'gown' | 'bath';
  color: string;
  shade: string;
  /** Hat band, scarf, buttons */
  trim: string;
  skin: number;
  hair?: string;
  hat?: 'fedora' | 'top' | 'cloche' | 'cap' | 'wide' | 'swim' | 'none';
  /** Where the hands are, the far one first */
  hands: readonly [Dot, Dot];
  bag?: boolean;
  /** Only the part above the hip is drawn, and the hip is at y = 0 */
  sits?: boolean;
  lean?: number;
  back?: boolean;
}

function traveller(p: Poster, x: number, y: number, size: number, mirror: boolean, who: Traveller) {
  const { skins, day } = p.look;
  const { wear, color, shade, trim, hands, sits = false, lean = 0, hat = 'none' } = who;
  const skin = skins[wrapIndex(who.skin, skins.length)];
  const skinShade = lerpColor(skin, day.dark, 0.24);
  const hair = who.hair ?? day.dark;
  p.at(x, y, size, (t) => {
    if (sits) t.ctx.translate(0, 0.45);
    const arm = (hand: Dot, side: number) => {
      const from: Dot = [side * 0.085, -0.755];
      const middle = between(from, hand, 0.5);
      const long = Math.hypot(hand[0] - from[0], hand[1] - from[1]);
      const bend = Math.sqrt(Math.max(0, 0.034 - (long * long) / 4)) * (hand[1] < from[1] ? -0.7 : 0.7);
      const joint: Dot = [middle[0] + ((hand[1] - from[1]) / (long || 1)) * bend, middle[1] - ((hand[0] - from[0]) / (long || 1)) * bend];
      const bare = wear === 'gown' || wear === 'bath';
      t.line(bare ? (side > 0 ? skin : skinShade) : side > 0 ? color : shade, [from, joint, hand], bare ? 0.042 : 0.056, false);
      if (wear === 'gown') t.line(trim, [between(joint, hand, 0.15), hand], 0.046, false);
      t.disc(wear === 'gown' ? trim : side > 0 ? skin : skinShade, hand[0], hand[1], 0.033);
      t.line(wear === 'gown' ? trim : side > 0 ? skin : skinShade, [hand, [hand[0] + 0.02, hand[1] - 0.045]], 0.018);
    };
    arm(hands[0], -1);
    if (who.bag) {
      const [bx, by] = hands[0];
      t.box(trim, bx - 0.13, by + 0.05, 0.26, 0.19, 0.015);
      t.box(lerpColor(trim, day.dark, 0.35), bx + 0.03, by + 0.05, 0.1, 0.19, 0.015);
      t.line(day.dark, [[bx - 0.05, by + 0.05], [bx, by], [bx + 0.05, by + 0.05]], 0.02);
    }
    if (!sits) {
      if (wear === 'suit' || wear === 'tails') {
        t.poly(shade, [[-0.075, -0.5], [0.005, -0.5], [-0.035, -0.03], [-0.085, -0.03]]);
        t.poly(wear === 'tails' ? shade : color, [[-0.02, -0.5], [0.08, -0.5], [0.09, -0.03], [0.035, -0.03]]);
        for (const fx of [-0.06, 0.065]) t.poly(day.dark, [[fx - 0.03, 0], [fx - 0.03, -0.035], [fx + 0.03, -0.035], [fx + 0.085, 0]]);
      } else if (wear === 'coat' || wear === 'bath') {
        const legs = wear === 'bath' ? 0.4 : 0.26;
        t.poly(skinShade, [[-0.065, -legs], [-0.005, -legs], [-0.03, -0.02], [-0.065, -0.02]]);
        t.poly(skin, [[0.01, -legs], [0.07, -legs], [0.07, -0.02], [0.035, -0.02]]);
        for (const fx of [-0.05, 0.055]) t.poly(wear === 'bath' ? skin : day.dark, [[fx - 0.028, 0], [fx - 0.02, -0.04], [fx + 0.025, -0.035], [fx + 0.075, 0]]);
      }
    }
    const hem = sits ? -0.43 : 0;
    if (wear === 'gown') t.body(color, shade, sits ? [[-0.79, -0.085, 0.085], [-0.6, -0.055, 0.06], [hem, -0.1, 0.11]] : [[-0.79, -0.085, 0.085], [-0.6, -0.055, 0.06], [-0.46, -0.085, 0.09], [-0.2, -0.13, 0.11], [-0.02, -0.36, 0.17], [0, -0.38, 0.18]]);
    else if (wear === 'coat') t.body(color, shade, [[-0.81, -0.09, 0.09], [-0.74, -0.115, 0.11], [-0.55, -0.08, 0.085], [sits ? hem : -0.19, sits ? -0.09 : -0.15, sits ? 0.1 : 0.14]]);
    else if (wear === 'bath') {
      t.body(color, shade, [[-0.79, -0.075, 0.075], [-0.74, -0.095, 0.095], [-0.55, -0.07, 0.07], [-0.44, -0.08, 0.085], [sits ? hem : -0.34, -0.085, 0.09]]);
      for (const i of [0, 1, 2]) t.line(trim, [[-0.075, -0.69 + i * 0.1], [0.075, -0.69 + i * 0.1]], 0.03, false, 'butt');
    } else {
      t.body(color, shade, [[-0.81, -0.085, 0.085], [-0.74, -0.115, 0.11], [-0.56, -0.08, 0.082], [sits ? hem : -0.42, -0.09, 0.095]]);
      if (wear === 'tails' && !sits) t.poly(shade, [[-0.09, -0.52], [0.0, -0.48], [-0.1, -0.22], [-0.17, -0.26]]);
      if (!who.back) {
        t.poly(day.snow, [[0.01, -0.81], [0.075, -0.81], [0.05, -0.62]]);
        t.poly(trim, [[0.02, -0.785], [0.075, -0.8], [0.075, -0.75], [0.02, -0.77]]);
      }
    }
    // Head in profile
    t.poly(skinShade, [[-0.03, -0.86], [0.035, -0.86], [0.04, -0.78], [-0.035, -0.78]]);
    t.at(0.012, -0.9, 0.078, (h) => {
      h.round(skin, [[-0.85, -0.1], [-0.6, -0.8], [0.1, -1.0], [0.66, -0.7], [0.8, -0.2], [1.06, 0.14], [0.8, 0.28], [0.78, 0.62], [0.4, 0.98], [-0.3, 0.7]]);
      h.round(hair, wear === 'gown' || hat === 'cloche' || hat === 'wide' ? [[0.4, -0.7], [0.0, -0.2], [-0.2, 0.5], [-0.8, 0.8], [-1.15, 0.2], [-0.9, -0.8], [-0.2, -1.15], [0.5, -1.02]] : [[0.5, -0.72], [-0.1, -0.5], [-0.3, 0.3], [-0.8, 0.4], [-1.0, -0.3], [-0.7, -0.95], [0, -1.18], [0.6, -1.0]]);
      if (h.pixel > 5) {
        h.line(day.dark, [[0.34, -0.08], [0.5, -0.02], [0.66, -0.08]], 0.12);
        h.line(wear === 'gown' || hat === 'cloche' ? lerpColor(trim, day.dark, 0.2) : day.dark, [[0.56, 0.52], [0.76, 0.48]], 0.14);
      }
      if (hat === 'fedora') {
        h.poly(shade, [[-0.75, -0.55], [-0.6, -1.5], [0.1, -1.4], [0.62, -1.55], [0.8, -0.6]]);
        h.poly(trim, [[-0.75, -0.55], [-0.72, -0.82], [0.78, -0.86], [0.8, -0.6]]);
        h.round(shade, [[-1.3, -0.4], [0, -0.62], [1.35, -0.62], [1.4, -0.44], [0, -0.42], [-1.2, -0.24]]);
      } else if (hat === 'top') {
        h.poly(day.dark, [[-0.7, -0.6], [-0.8, -2.0], [0.8, -2.0], [0.72, -0.6]]);
        h.poly(trim, [[-0.7, -0.6], [-0.72, -0.9], [0.74, -0.9], [0.72, -0.6]]);
        h.round(day.dark, [[-1.3, -0.62], [0, -0.68], [1.3, -0.66], [1.3, -0.46], [0, -0.44], [-1.2, -0.4]]);
      } else if (hat === 'cloche') {
        h.round(color, [[-1.05, 0.1], [-1.0, -0.8], [-0.2, -1.3], [0.6, -1.0], [0.95, -0.36], [0.2, -0.4]]);
        h.line(trim, [[-1.0, -0.2], [0, -0.66], [0.86, -0.5]], 0.24, true, 'butt');
      } else if (hat === 'wide') {
        h.round(trim, [[-0.7, -0.6], [-0.5, -1.2], [0.4, -1.2], [0.7, -0.6]]);
        h.round(trim, [[-1.9, -0.3], [0, -0.8], [1.9, -0.7], [1.8, -0.44], [0, -0.42], [-1.8, -0.06]]);
      } else if (hat === 'cap') {
        h.round(trim, [[-0.9, -0.45], [-0.8, -1.2], [0.3, -1.3], [0.8, -0.8], [0.7, -0.55]]);
        h.poly(day.dark, [[0.4, -0.74], [1.3, -0.5], [0.7, -0.42], [-0.85, -0.4], [-0.85, -0.6]]);
      } else if (hat === 'swim') h.round(trim, [[-0.95, 0.2], [-1.0, -0.7], [-0.2, -1.25], [0.6, -0.95], [0.72, -0.5], [0, -0.2]]);
    }, 0);
    arm(hands[1], 1);
  }, lean, mirror);
}

// ── Pictures. A picture is one unit high, from -0.5 to 0.5, and `wide` units wide. ─────────

interface Scene {
  wide: number;
  night?: boolean;
  draw: (p: Poster, i: Inks, crowd: (at: number) => boolean) => void;
}
/** Sky in two or three flat steps */
const sky = (p: Poster, i: Inks, wide: number, steps: readonly number[]) => {
  p.box(i.sky, -wide / 2, -0.5, wide, 1);
  for (const [k, y] of steps.entries()) p.box(lerpColor(i.sky, i.low, (k + 1) / steps.length), -wide / 2, y, wide, 0.5 - y);
};
const sunDisc = (p: Poster, i: Inks, x: number, y: number, r: number) => {
  const wide = r * (0.7 + p.look.sunlight * 0.45);
  p.disc(lerpColor(i.sky, i.sun, 0.35), x, y, wide * 1.32);
  p.disc(i.sun, x, y, wide);
};
const spark = (p: Poster, color: string, x: number, y: number, r: number, points = 4) => p.poly(color, span(points * 2).map((k) => polar(k % 2 ? r * 0.3 : r, (k / (points * 2)) * TAU - Math.PI / 2, x, y)));

const SCENES: readonly Scene[] = [
  { // By cable car to the cheese moon
    wide: 0.78,
    night: true,
    draw: (p, i, crowd) => {
      sky(p, i, 0.78, [-0.1, 0.16]);
      for (const [x, y, r] of [[-0.3, -0.4, 0.02], [-0.2, -0.24, 0.012], [-0.33, -0.12, 0.014], [0.34, 0.12, 0.016], [-0.06, -0.45, 0.012], [0.25, 0.2, 0.01]]) spark(p, i.snow, x, y, r);
      const [mx, my, r] = [0.13, -0.18, 0.25];
      p.disc(lerpColor(i.sun, i.dark, 0.32), mx + 0.02, my + 0.014, r);
      p.disc(i.sun, mx, my, r);
      for (const [x, y, s] of [[-0.12, -0.09, 0.05], [0.05, -0.14, 0.036], [0.0, 0.02, 0.06], [-0.13, 0.09, 0.03], [0.15, -0.04, 0.03], [-0.03, 0.17, 0.034]]) {
        p.disc(lerpColor(i.sun, i.dark, 0.36), mx + x, my + y, s);
        p.disc(lerpColor(i.sun, i.dark, 0.16), mx + x + s * 0.16, my + y + s * 0.2, s * 0.78);
      }
      // One piece has been eaten already
      p.poly(i.sky, [[mx + 0.06, my + 0.06], [mx + 0.3, my + 0.05], [mx + 0.25, my + 0.27], [mx + 0.16, my + 0.27]]);
      p.poly(lerpColor(i.sun, i.dark, 0.4), [[mx + 0.06, my + 0.06], [mx + 0.246, my + 0.052], [mx + 0.27, my + 0.08], [mx + 0.09, my + 0.1]]);
      p.peak([-0.2, 0.1], [-0.62, 0.52], [0.36, 0.52], i.rock, i.rockShade, 2, [i.snow, i.snowShade], 0.34);
      // Station, rope and car
      p.line(i.dark, [[-0.21, 0.07], [mx - 0.2, my + 0.02]], 0.008);
      p.line(i.dark, [[-0.21, 0.1], [mx - 0.19, my + 0.05]], 0.005);
      p.body(i.two, i.twoShade, [[0.06, -0.28, -0.13], [0.15, -0.28, -0.13]]);
      p.poly(i.dark, [[-0.31, 0.065], [-0.2, 0.0], [-0.1, 0.065]]);
      p.at(-0.12, 0.0, 0.2, (c) => {
        c.line(i.dark, [[0, -0.24], [0, 0.0], [0.0, 0.1]], 0.05);
        c.box(i.one, -0.55, 0.1, 1.1, 0.78, 0.16);
        c.box(i.oneShade, 0.16, 0.1, 0.39, 0.78, 0.16);
        c.box(i.sun, -0.46, 0.2, 0.92, 0.34, 0.06);
        c.inside([[-0.46, 0.2], [0.46, 0.2], [0.46, 0.54], [-0.46, 0.54]], () => {
          traveller(c, -0.2, 0.62, 0.72, false, { wear: 'coat', color: i.two, shade: i.twoShade, trim: i.snow, skin: 1, hat: 'cloche', hands: [[-0.1, -0.4], [0.2, -0.5]], sits: true });
          traveller(c, 0.22, 0.62, 0.72, true, { wear: 'suit', color: i.rock, shade: i.rockShade, trim: i.one, skin: 3, hat: 'fedora', hands: [[-0.1, -0.4], [0.2, -0.5]], sits: true });
        });
        c.box(i.snow, -0.55, 0.62, 1.1, 0.07);
      }, -0.03);
      // The conductor on the other side is a mouse
      p.at(mx - 0.1, my + 0.232, 0.09, (m) => {
        m.round(i.dark, [[-0.3, 0], [-0.26, -0.5], [0, -0.72], [0.26, -0.5], [0.3, 0]]);
        m.disc(i.dark, -0.22, -1.02, 0.18);
        m.disc(i.dark, 0.16, -1.06, 0.18);
        m.round(i.dark, [[-0.3, -0.8], [0, -1.02], [0.3, -0.86], [0.44, -0.7], [0.2, -0.56], [-0.2, -0.58]]);
        m.box(i.one, -0.24, -1.1, 0.42, 0.14, 0.04);
        m.line(i.dark, [[0.2, -0.4], [0.5, -0.6], [0.6, -0.8]], 0.1);
        m.disc(i.one, 0.62, -0.86, 0.13);
        m.line(i.dark, [[-0.28, -0.1], [-0.7, 0.0], [-0.9, -0.3]], 0.05);
      });
      // The next guests have brought bread
      if (crowd(0)) traveller(p, -0.14, 0.47, 0.25, false, { wear: 'coat', color: i.one, shade: i.oneShade, trim: i.sun, skin: 4, hat: 'cloche', hands: [[-0.2, -0.45], [0.24, -0.9]], bag: true });
      if (crowd(0.4)) {
        traveller(p, 0.13, 0.48, 0.27, false, { wear: 'suit', color: i.two, shade: i.twoShade, trim: i.one, skin: 2, hat: 'fedora', hands: [[-0.16, -0.42], [0.18, -0.52]] });
        p.line(lerpColor(i.sun, i.dark, 0.3), [[0.13, 0.36], [0.23, 0.31]], 0.03);
      }
    },
  },
  { // The grand hotel on a needle of rock
    wide: 0.68,
    draw: (p, i, crowd) => {
      sky(p, i, 0.68, [0.02, 0.2]);
      sunDisc(p, i, -0.19, -0.3, 0.085);
      p.peak([0.27, 0.06], [0.02, 0.5], [0.6, 0.5], i.far, i.farShade, 3);
      p.peak([-0.3, 0.12], [-0.6, 0.5], [0.0, 0.5], i.far, i.farShade, 7);
      // The needle
      const rows = [[-0.06, -0.12, 0.12], [0.02, -0.07, 0.08], [0.12, -0.1, 0.07], [0.22, -0.09, 0.11], [0.36, -0.15, 0.13], [0.52, -0.2, 0.2]] as const;
      p.body(i.rock, i.rockShade, rows, 0.46);
      p.poly(i.rockShade, [[-0.07, 0.03], [-0.02, 0.1], [-0.07, 0.2], [-0.1, 0.12]]);
      // Stairs that a porter has to know by heart
      const steps: Dot[] = [[-0.17, 0.46], [0.13, 0.35], [-0.1, 0.24], [0.08, 0.14], [-0.07, 0.05], [0.04, -0.04]];
      p.line(i.dark, steps.map(([x, y]): Dot => [x + 0.004, y + 0.01]), 0.018, false);
      p.line(i.snow, steps, 0.014, false);
      // The hotel is wider than its mountain
      p.body(i.snow, i.snowShade, [[-0.3, -0.2, 0.22], [-0.05, -0.2, 0.22]], 0.62);
      p.body(i.snow, i.snowShade, [[-0.36, 0.09, 0.23], [-0.05, 0.09, 0.23]], 0.5);
      p.poly(i.one, [[-0.22, -0.3], [-0.17, -0.37], [0.1, -0.37], [0.1, -0.3]]);
      p.poly(i.oneShade, [[0.07, -0.36], [0.16, -0.48], [0.25, -0.36]]);
      p.poly(i.one, [[0.07, -0.36], [0.16, -0.48], [0.165, -0.36]]);
      p.line(i.dark, [[0.16, -0.47], [0.16, -0.5]], 0.006);
      for (const row of span(4)) for (const k of span(6)) {
        const [x, y] = [-0.175 + k * 0.066 + (k > 3 ? 0.014 : 0), -0.275 + row * 0.055];
        p.box(row === 1 && k === 2 ? i.sun : i.dark, x, y, 0.026, 0.034, 0.01);
        if (row === 2) p.poly(i.one, [[x - 0.012, y + 0.004], [x + 0.038, y + 0.004], [x + 0.03, y - 0.014], [x - 0.004, y - 0.014]]);
      }
      p.box(i.dark, -0.225, -0.058, 0.47, 0.014);
      for (const k of span(3)) p.poly(i.two, [[-0.19 + k * 0.08, -0.37], [-0.17 + k * 0.08, -0.4], [-0.15 + k * 0.08, -0.37]]);
      // Trunks, taller than the porter
      p.at(-0.085, 0.42, 0.17, (t) => {
        traveller(t, 0, 0, 1, false, { wear: 'suit', color: i.one, shade: i.oneShade, trim: i.sun, skin: 3, hat: 'cap', hands: [[0.2, -0.62], [0.26, -0.6]] });
        for (const [k, w] of [0.44, 0.34, 0.4, 0.26].entries()) {
          t.body(k % 2 ? i.two : i.rock, k % 2 ? i.twoShade : i.rockShade, [[-0.84 - k * 0.23, 0.34 - w / 2 + (k % 2) * 0.04, 0.34 + w / 2 + (k % 2) * 0.04], [-0.62 - k * 0.23, 0.34 - w / 2 + (k % 2) * 0.04, 0.34 + w / 2 + (k % 2) * 0.04]]);
          t.box(i.dark, 0.3 + (k % 2) * 0.04, -0.75 - k * 0.23, 0.08, 0.04);
        }
      });
      p.cloud(i.snowShade, -0.2, 0.52, 0.5, 5);
      p.cloud(i.snow, 0.22, 0.55, 0.62, 5);
      p.cloud(i.snow, 0.25, 0.1, 0.2, 3);
      if (crowd(0.2)) for (const [k, x] of [-0.13, 0.0].entries()) traveller(p, x, -0.058, 0.1, k > 0, { wear: k ? 'gown' : 'suit', color: k ? i.two : i.dark, shade: k ? i.twoShade : i.dark, trim: i.sun, skin: k * 2, hat: k ? 'wide' : 'top', hands: [[-0.12, -0.5], [0.24, -0.92]] });
      if (crowd(0.5)) traveller(p, 0.2, 0.47, 0.21, true, { wear: 'coat', color: i.two, shade: i.twoShade, trim: i.one, skin: 5, hat: 'cloche', hands: [[-0.17, -0.44], [0.16, -1.05]], bag: true });
    },
  },
  { // One lake, one swan, one submarine
    wide: 1.2,
    draw: (p, i, crowd) => {
      sky(p, i, 1.2, [-0.18]);
      sunDisc(p, i, 0.12, -0.24, 0.1);
      p.peak([-0.34, -0.4], [-0.78, 0.03], [0.06, 0.03], i.rock, i.rockShade, 1, [i.snow, i.snowShade]);
      p.peak([0.4, -0.3], [0.02, 0.03], [0.82, 0.03], i.rock, i.rockShade, 6, [i.snow, i.snowShade], 0.3);
      p.poly(i.far, [[-0.6, 0.03], [-0.3, -0.05], [0.06, -0.02], [0.3, -0.06], [0.6, -0.01], [0.6, 0.04]]);
      // Water with the mountains upside down
      const water = lerpColor(i.sky, i.dark, 0.32);
      p.box(water, -0.6, 0.03, 1.2, 0.5);
      p.poly(lerpColor(water, i.dark, 0.35), [[-0.6, 0.03], [0.02, 0.03], [-0.16, 0.16], [-0.3, 0.34], [-0.42, 0.24], [-0.6, 0.12]]);
      p.poly(lerpColor(water, i.dark, 0.35), [[0.06, 0.03], [0.6, 0.03], [0.6, 0.16], [0.42, 0.28], [0.26, 0.16]]);
      for (const [x, y, w] of [[-0.45, 0.1, 0.16], [-0.1, 0.09, 0.1], [0.2, 0.12, 0.2], [-0.34, 0.4, 0.3], [0.44, 0.16, 0.14], [0.02, 0.45, 0.2], [0.5, 0.43, 0.2], [-0.54, 0.29, 0.1]]) p.poly(i.low, [[x - w / 2, y], [x, y - 0.007], [x + w / 2, y], [x, y + 0.007]]);
      // Submarine
      p.at(-0.28, 0.27, 0.5, (s) => {
        s.poly(i.low, [[-0.62, 0.02], [0.62, 0.02], [0.5, 0.06], [-0.5, 0.06]]);
        s.body(i.one, i.oneShade, [[-0.36, -0.13, 0.13], [-0.1, -0.17, 0.17]], 0.55);
        s.round(i.one, [[-0.56, 0.02], [-0.5, -0.08], [-0.2, -0.13], [0.3, -0.13], [0.52, -0.07], [0.56, 0.02]]);
        s.poly(i.oneShade, [[-0.54, -0.02], [0.55, -0.02], [0.56, 0.02], [-0.56, 0.02]]);
        s.box(i.dark, -0.15, -0.38, 0.3, 0.035);
        for (const k of span(5)) s.disc(i.sun, -0.32 + k * 0.15, -0.062, 0.022);
        s.line(i.dark, [[0.12, -0.38], [0.12, -0.74], [0.25, -0.74]], 0.03, false);
        s.disc(i.sun, 0.26, -0.74, 0.032);
        s.line(i.dark, [[-0.13, -0.38], [-0.13, -0.56]], 0.012);
        s.poly(i.two, [[-0.13, -0.56], [-0.3, -0.52], [-0.13, -0.47]]);
        traveller(s, -0.02, -0.37, 0.46, false, { wear: 'suit', color: i.dark, shade: i.dark, trim: i.two, skin: 2, hat: 'cap', hands: [[-0.16, -0.55], [0.19, -0.92]], sits: true });
      });
      // The swan has right of way
      p.at(0.3, 0.33, 0.44, (s) => {
        s.poly(i.low, [[-0.5, 0.03], [0.5, 0.03], [0.4, 0.09], [-0.4, 0.09]]);
        s.line(i.snow, [[-0.24, -0.12], [-0.4, -0.3], [-0.3, -0.52], [-0.32, -0.68], [-0.46, -0.7]], 0.1);
        s.round(i.snow, [[-0.42, -0.02], [-0.36, -0.2], [-0.05, -0.26], [0.26, -0.3], [0.56, -0.36], [0.42, -0.06], [0.2, 0.05], [-0.2, 0.05]]);
        s.poly(i.snowShade, [[-0.1, -0.16], [0.2, -0.22], [0.52, -0.33], [0.4, -0.05], [0.2, 0.05], [0, 0.05], [0.14, -0.06]]);
        s.disc(i.snow, -0.42, -0.69, 0.075, 0.062);
        s.poly(i.one, [[-0.47, -0.73], [-0.64, -0.64], [-0.46, -0.65]]);
        s.poly(i.dark, [[-0.45, -0.74], [-0.52, -0.7], [-0.46, -0.66]]);
        s.disc(i.dark, -0.42, -0.71, 0.014);
        s.line(i.snowShade, [[-0.2, -0.07], [0.05, -0.1], [0.2, -0.18]], 0.016);
      });
      if (crowd(0.35)) {
        traveller(p, 0.53, 0.49, 0.3, true, { wear: 'gown', color: i.two, shade: i.twoShade, trim: i.sun, skin: 4, hat: 'wide', hands: [[-0.1, -0.45], [0.23, -1.0]] });
        p.poly(i.dark, [[0.38, 0.5], [0.44, 0.478], [0.6, 0.468], [0.6, 0.5]]);
      }
    },
  },
  { // Skiers in evening dress
    wide: 0.74,
    draw: (p, i, crowd) => {
      const deep = lerpColor(i.sky, i.dark, 0.24);
      p.box(deep, -0.37, -0.5, 0.74, 1);
      p.box(i.sky, -0.37, -0.22, 0.74, 0.8);
      p.peak([0.2, -0.44], [-0.14, 0.12], [0.6, 0.12], i.far, i.farShade, 4, [i.snow, i.snowShade], 0.3);
      // The slope
      p.poly(i.snow, [[-0.38, -0.32], [-0.2, -0.24], [0.02, -0.02], [0.18, 0.08], [0.38, 0.24], [0.38, 0.52], [-0.38, 0.52]]);
      p.poly(i.snowShade, [[-0.38, -0.32], [-0.2, -0.24], [-0.27, -0.1], [-0.2, 0.0], [-0.38, 0.06]]);
      p.poly(i.snowShade, [[0.18, 0.08], [0.38, 0.24], [0.38, 0.5], [0.24, 0.52], [0.3, 0.3], [0.2, 0.2]]);
      for (const [x, y, h] of [[-0.31, 0.12, 0.26], [-0.22, 0.2, 0.22], [0.33, 0.36, 0.24]]) {
        p.poly(i.snowShade, [[x, y], [x + h * 0.2, y], [x + h * 0.95, y + h * 0.32], [x + h * 0.7, y + h * 0.28]]);
        p.pine(x, y, h, i.two, i.twoShade);
      }
      const skier = (x: number, y: number, size: number, who: Omit<Traveller, 'lean'>, first: boolean) => {
        const turn = 0.62;
        p.line(i.snowShade, [[x, y + 0.012], [x - 0.13, y - 0.1], [x - 0.24, y - 0.15], [x - 0.36, y - 0.29]], 0.009);
        p.line(i.snowShade, [[x - 0.03, y + 0.028], [x - 0.15, y - 0.075], [x - 0.27, y - 0.12], [x - 0.4, y - 0.26]], 0.009);
        p.poly(i.snowShade, [[x - 0.02, y + 0.01], [x + size * 0.12, y + size * 0.12], [x + size * 1.0, y + size * 0.42], [x + size * 0.8, y + size * 0.24]]);
        p.at(x, y, size, (s) => {
          for (const dx of [-0.05, 0.05]) s.line(i.dark, [[-0.5 + dx, dx * 0.6], [0.36 + dx, dx * 0.6], [0.52 + dx, -0.09 + dx * 0.6]], 0.03);
          traveller(s, 0, 0, 1, false, { ...who, lean: -0.2 });
          if (first) {
            // Not a drop is lost
            s.line(i.sun, [[0.24, -1.0], [0.56, -1.07]], 0.034);
            for (const k of [0, 1, 2]) s.poly(k === 1 ? i.one : i.snow, [[0.27 + k * 0.1, -1.18 - k * 0.02], [0.35 + k * 0.1, -1.2 - k * 0.02], [0.32 + k * 0.1, -1.04 - k * 0.02], [0.3 + k * 0.1, -1.04 - k * 0.02]]);
          } else {
            s.round(i.sun, [[-0.02, -0.87], [-0.3, -0.98], [-0.6, -0.9], [-0.74, -1.0], [-0.72, -0.86], [-0.5, -0.78], [-0.25, -0.86], [0.0, -0.78]]);
          }
        }, turn);
      };
      skier(-0.04, 0.06, 0.32, { wear: 'gown', color: i.one, shade: i.oneShade, trim: i.snow, skin: 3, hands: [[-0.28, -0.62], [0.3, -0.72]] }, false);
      skier(0.12, 0.38, 0.36, { wear: 'tails', color: lerpColor(i.dark, i.sky, 0.16), shade: i.dark, trim: i.one, skin: 1, hat: 'top', hands: [[-0.3, -0.62], [0.32, -0.98]] }, true);
      if (crowd(0.5)) skier(-0.2, -0.17, 0.15, { wear: 'suit', color: i.two, shade: i.twoShade, trim: i.one, skin: 4, hat: 'top', hands: [[-0.28, -0.7], [0.3, -0.7]] }, false);
    },
  },
  { // The train into the cloud
    wide: 1.24,
    draw: (p, i, crowd) => {
      sky(p, i, 1.24, [-0.24, 0.1]);
      p.peak([-0.3, -0.2], [-0.85, 0.5], [0.3, 0.5], i.far, i.farShade, 2, [i.snow, i.snowShade], 0.24);
      p.peak([0.02, 0.04], [-0.42, 0.5], [0.5, 0.5], lerpColor(i.far, i.dark, 0.16), lerpColor(i.farShade, i.dark, 0.2), 8);
      // Arches that climb
      const deck = (x: number) => 0.14 - (x + 0.62) * 0.13;
      p.poly(i.rock, [[-0.63, deck(-0.63)], [0.4, deck(0.4)], [0.4, 0.52], [-0.63, 0.52]]);
      for (const k of span(7)) {
        const x = -0.55 + k * 0.15;
        const top = deck(x) + 0.12;
        const hole: Dot[] = [[x - 0.05, 0.53], [x - 0.05, top], [x - 0.036, top - 0.04], [x, top - 0.055], [x + 0.036, top - 0.04], [x + 0.05, top], [x + 0.05, 0.53]];
        p.poly(i.rockShade, hole.map(([hx, hy]): Dot => [hx + 0.016, hy]));
        p.poly(lerpColor(i.low, i.far, 0.4 + (k % 2) * 0.2), hole);
      }
      p.line(i.dark, [[-0.63, deck(-0.63)], [0.45, deck(0.45)]], 0.014);
      p.cloud(i.snowShade, 0.42, 0.28, 0.7, 5);
      // Train
      const lean = -Math.atan(0.13);
      const wagon = (x: number, k: number) => p.at(x, deck(x) - 0.012, 0.24, (w) => {
        w.body(i.one, i.oneShade, [[-0.44, -0.5, 0.5], [-0.05, -0.5, 0.5]], 1);
        w.poly(i.oneShade, [[-0.5, -0.17], [0.5, -0.17], [0.5, -0.05], [-0.5, -0.05]]);
        w.box(i.snow, -0.52, -0.5, 1.04, 0.07, 0.03);
        for (const n of span(4)) {
          w.box(i.sun, -0.44 + n * 0.23, -0.4, 0.17, 0.18, 0.02);
          if ((n + k) % 3 !== 2) {
            w.disc(w.look.skins[(n * 2 + k) % w.look.skins.length], -0.35 + n * 0.23, -0.29, 0.045);
            w.poly(n % 2 ? i.dark : i.two, [[-0.42 + n * 0.23, -0.315], [-0.39 + n * 0.23, -0.37], [-0.31 + n * 0.23, -0.37], [-0.28 + n * 0.23, -0.315]]);
            w.poly(n % 2 ? i.two : i.dark, [[-0.4 + n * 0.23, -0.22], [-0.38 + n * 0.23, -0.255], [-0.32 + n * 0.23, -0.255], [-0.3 + n * 0.23, -0.22]]);
          }
        }
        for (const wx of [-0.36, -0.22, 0.22, 0.36]) w.disc(i.dark, wx, -0.035, 0.055);
        if (k === 1 && crowd(0.3)) {
          // It might rain in there
          w.at(0.2, -0.38, 0.4, (u) => {
            traveller(u, 0, 0, 0.95, false, { wear: 'coat', color: i.two, shade: i.twoShade, trim: i.sun, skin: 4, hat: 'cloche', hands: [[0.16, -0.55], [0.26, -1.0]], sits: true });
            u.line(i.dark, [[0.25, -0.4], [0.32, -1.1]], 0.04);
            u.round(i.two, [[-0.15, -0.84], [0.06, -1.12], [0.34, -1.2], [0.62, -1.06], [0.78, -0.78], [0.54, -0.86], [0.32, -0.84], [0.1, -0.88]]);
            u.round(i.twoShade, [[0.34, -1.2], [0.62, -1.06], [0.78, -0.78], [0.54, -0.86], [0.42, -0.86]]);
          });
        }
      }, lean);
      wagon(-0.5, 0);
      wagon(-0.25, 1);
      wagon(0.0, 2);
      p.at(0.25, deck(0.25) - 0.012, 0.24, (e) => {
        e.box(i.dark, -0.48, -0.55, 0.34, 0.5, 0.02);
        e.box(i.sun, -0.4, -0.46, 0.17, 0.16, 0.02);
        e.box(i.one, -0.5, -0.6, 0.4, 0.07, 0.03);
        e.box(lerpColor(i.dark, i.sky, 0.18), -0.18, -0.4, 0.66, 0.28, 0.1);
        e.box(i.dark, -0.18, -0.24, 0.66, 0.12, 0.04);
        e.poly(i.dark, [[0.22, -0.38], [0.18, -0.62], [0.38, -0.62], [0.34, -0.38]]);
        for (const wx of [-0.32, -0.04, 0.24]) e.disc(i.one, wx, -0.07, 0.105);
        for (const wx of [-0.32, -0.04, 0.24]) e.disc(i.dark, wx, -0.07, 0.05);
      }, lean);
      for (const [x, y, r] of [[0.31, -0.22, 0.035], [0.25, -0.27, 0.05], [0.16, -0.31, 0.04], [0.08, -0.33, 0.028]]) p.disc(i.snow, x, y, r);
      // The cloud keeps its door open
      p.cloud(i.snow, 0.55, 0.2, 0.62, 6);
      p.disc(i.snow, 0.5, -0.12, 0.16);
      p.disc(i.snow, 0.36, 0.0, 0.085);
      p.disc(i.snowShade, 0.6, -0.02, 0.1);
      p.cloud(i.snowShade, -0.42, 0.52, 0.5, 4);
      p.cloud(i.snow, 0.02, 0.56, 0.6, 5);
    },
  },
  { // A liner that has mistaken the snow for water
    wide: 0.78,
    draw: (p, i, crowd) => {
      sky(p, i, 0.78, [0.0]);
      sunDisc(p, i, 0.24, -0.36, 0.08);
      p.peak([-0.32, -0.3], [-0.7, 0.34], [0.02, 0.34], i.rock, i.rockShade, 1, [i.snow, i.snowShade]);
      p.peak([0.36, -0.2], [0.04, 0.34], [0.72, 0.34], i.rock, i.rockShade, 9, [i.snow, i.snowShade]);
      // Smoke, funnels and decks
      for (const [x, y, r] of [[-0.02, -0.42, 0.04], [0.05, -0.45, 0.05], [0.14, -0.47, 0.06]]) p.disc(i.snowShade, x, y, r);
      for (const x of [-0.07, 0.05]) {
        p.body(i.one, i.oneShade, [[-0.4, x - 0.036, x + 0.044], [-0.22, x - 0.04, x + 0.05]], 0.55);
        p.box(i.dark, x - 0.036, -0.41, 0.08, 0.034);
      }
      p.body(i.snow, i.snowShade, [[-0.24, -0.11, 0.11], [-0.18, -0.12, 0.12], [-0.18, -0.15, 0.15], [-0.11, -0.16, 0.16]], 0.5);
      for (const [y, n, w] of [[-0.215, 5, 0.17], [-0.15, 7, 0.24]] as const) for (const k of span(n)) p.box(i.dark, -w / 2 + (k / (n - 1)) * w - 0.009, y, 0.018, 0.022, 0.006);
      // The bow, seen by somebody who should step aside
      const hull: Dot[] = [[-0.24, -0.14], [0, -0.1], [0.24, -0.14], [0.2, 0.06], [0.1, 0.24], [0.012, 0.36], [-0.012, 0.36], [-0.1, 0.24], [-0.2, 0.06]];
      p.round(i.dark, hull);
      p.inside(hull, () => {
        p.poly(lerpColor(i.dark, i.sky, 0.3), [[-0.26, -0.16], [0, -0.1], [0, 0.4], [-0.26, 0.4]]);
        p.poly(i.one, [[-0.3, 0.2], [0, 0.24], [0, 0.4], [-0.3, 0.4]]);
        p.poly(i.oneShade, [[0, 0.24], [0.3, 0.2], [0.3, 0.4], [0, 0.4]]);
      }, true);
      p.line(i.snow, [[-0.24, -0.14], [0, -0.1], [0.24, -0.14]], 0.012);
      p.line(i.dark, [[0, -0.1], [0, 0.34]], 0.006);
      for (const s of [-1, 1]) p.disc(i.sun, s * 0.13, -0.05, 0.011);
      // Waves of snow
      p.round(i.snow, [[-0.4, 0.24], [-0.24, 0.22], [-0.12, 0.3], [-0.03, 0.27], [0, 0.34], [0.03, 0.27], [0.12, 0.3], [0.24, 0.2], [0.4, 0.26], [0.42, 0.6], [-0.42, 0.6]]);
      p.round(i.snowShade, [[0.02, 0.36], [0.14, 0.33], [0.26, 0.26], [0.4, 0.3], [0.42, 0.42], [0.2, 0.44]]);
      if (crowd(0)) for (const [k, x] of [-0.17, -0.07, 0.05, 0.16].entries()) traveller(p, x, -0.105 + Math.abs(x) * -0.16, 0.12, k % 2 > 0, { wear: k % 2 ? 'suit' : 'coat', color: [i.two, i.one, i.sun, i.rock][k], shade: [i.twoShade, i.oneShade, i.sun, i.rockShade][k], trim: k % 2 ? i.one : i.snow, skin: k + 1, hat: k % 2 ? 'fedora' : 'cloche', hands: [[-0.14, -0.5], [0.2, -1.1]], sits: true });
      if (crowd(0.45)) {
        traveller(p, -0.23, 0.46, 0.24, false, { wear: 'suit', color: i.two, shade: i.twoShade, trim: i.one, skin: 0, hat: 'cap', hands: [[-0.2, -0.44], [0.22, -1.06]] });
        // A dog with more sense
        p.at(-0.06, 0.465, 0.15, (d) => {
          d.round(i.dark, [[-0.4, -0.36], [0.2, -0.38], [0.3, -0.62], [0.42, -0.74], [0.5, -0.6], [0.72, -0.5], [0.5, -0.38], [0.36, -0.1], [-0.36, -0.12]]);
          for (const x of [-0.34, -0.2, 0.2, 0.32]) d.line(i.dark, [[x, -0.2], [x, 0]], 0.09);
          d.line(i.dark, [[-0.38, -0.3], [-0.56, -0.5]], 0.07);
          d.line(i.one, [[0.24, -0.46], [0.42, -0.4]], 0.07);
        }, 0, true);
      }
    },
  },
  { // A beach at four thousand metres
    wide: 1.2,
    draw: (p, i, crowd) => {
      sky(p, i, 1.2, [-0.12]);
      sunDisc(p, i, -0.34, -0.22, 0.15);
      p.peak([0.5, -0.02], [0.2, 0.5], [0.85, 0.5], i.far, i.farShade, 5, [i.snow, i.snowShade]);
      p.peak([-0.56, 0.1], [-0.9, 0.5], [-0.2, 0.5], i.far, i.farShade, 3);
      p.cloud(i.low, 0.4, 0.42, 0.56, 5);
      p.cloud(i.low, -0.46, 0.46, 0.4, 4);
      // The summit
      p.poly(i.rock, [[-0.44, 0.2], [0.4, 0.17], [0.56, 0.52], [-0.62, 0.52]]);
      p.poly(i.rockShade, [[0.1, 0.18], [0.4, 0.17], [0.56, 0.52], [0.04, 0.52], [0.14, 0.38], [0.04, 0.3]]);
      p.round(i.snow, [[-0.5, 0.2], [-0.4, 0.13], [-0.1, 0.1], [0.2, 0.09], [0.42, 0.13], [0.46, 0.22], [0.36, 0.3], [0.27, 0.25], [0.18, 0.36], [0.07, 0.27], [-0.06, 0.4], [-0.16, 0.28], [-0.28, 0.33], [-0.36, 0.25]]);
      p.poly(i.snowShade, [[0.1, 0.24], [0.27, 0.19], [0.44, 0.16], [0.46, 0.22], [0.36, 0.3], [0.27, 0.25], [0.18, 0.36]]);
      // Parasol and its hard shadow
      p.poly(i.snowShade, [[-0.04, 0.165], [0.2, 0.145], [0.34, 0.17], [0.08, 0.205]]);
      p.line(i.dark, [[-0.02, 0.16], [-0.06, -0.25]], 0.012);
      const shade: Dot[] = [[-0.34, -0.1], [-0.24, -0.22], [-0.065, -0.29], [0.12, -0.24], [0.22, -0.13]];
      for (const k of span(4)) p.poly(k % 2 ? i.snow : i.one, [shade[k], shade[k + 1], between(shade[k + 1], [-0.06, -0.12], 0.02), [mix(-0.34, 0.22, (k + 1) / 4), -0.105 - Math.sin(((k + 1) / 4) * Math.PI) * 0.012], [mix(-0.34, 0.22, k / 4), -0.105 - Math.sin((k / 4) * Math.PI) * 0.012]]);
      p.poly(i.oneShade, [shade[3], shade[4], [0.08, -0.115], [-0.06, -0.28]]);
      // Two deck chairs
      const chair = (x: number, y: number, color: string, tone: string, who: Traveller, book: boolean) => {
        p.line(i.dark, [[x - 0.07, y + 0.0], [x + 0.08, y - 0.11]], 0.009);
        p.line(i.dark, [[x + 0.08, y], [x - 0.09, y - 0.17]], 0.009);
        p.poly(color, [[x - 0.1, y - 0.17], [x - 0.07, y - 0.18], [x, y - 0.06], [x + 0.09, y - 0.09], [x + 0.09, y - 0.065], [x - 0.01, y - 0.03]]);
        p.at(x - 0.02, y - 0.055, 0.26, (t) => {
          t.line(t.look.skins[wrapIndex(who.skin, t.look.skins.length)], [[0.02, 0.0], [0.34, -0.1], [0.5, 0.2]], 0.07, false);
          t.line(tone, [[0, 0], [0.2, -0.06]], 0.1, false);
          t.disc(t.look.skins[wrapIndex(who.skin, t.look.skins.length)], 0.54, 0.2, 0.05, 0.028);
        });
        traveller(p, x - 0.02, y - 0.05, 0.26, false, { ...who, sits: true, lean: -0.42 });
        if (book) p.poly(i.two, [[x + 0.045, y - 0.18], [x + 0.08, y - 0.2], [x + 0.1, y - 0.165], [x + 0.065, y - 0.145]]);
      };
      chair(-0.24, 0.2, i.two, i.one, { wear: 'bath', color: i.one, shade: i.oneShade, trim: i.snow, skin: 3, hat: 'wide', hands: [[0.2, -0.46], [0.24, -0.42]] }, false);
      chair(0.05, 0.19, i.one, i.two, { wear: 'bath', color: i.two, shade: i.twoShade, trim: i.snow, skin: 0, hat: 'swim', hands: [[0.3, -0.6], [0.28, -0.5]] }, true);
      // The waiter has dressed for it since he was born
      p.at(0.31, 0.2, 0.23, (b) => {
        b.round(i.dark, [[-0.2, 0], [-0.26, -0.4], [-0.16, -0.8], [0, -1.0], [0.16, -0.8], [0.24, -0.4], [0.18, 0]]);
        b.round(i.snow, [[-0.17, -0.06], [-0.2, -0.4], [-0.1, -0.68], [0.06, -0.6], [0.1, -0.06]]);
        b.poly(i.one, [[-0.12, -0.93], [-0.32, -0.86], [-0.1, -0.83]]);
        b.disc(i.snow, -0.05, -0.9, 0.026);
        b.poly(i.one, [[-0.15, -0.7], [0.03, -0.64], [0.03, -0.74], [-0.15, -0.62]]);
        b.line(i.dark, [[-0.18, -0.6], [-0.4, -0.62]], 0.09);
        b.line(i.sun, [[-0.6, -0.68], [-0.34, -0.68]], 0.045);
        b.poly(i.two, [[-0.55, -0.9], [-0.41, -0.9], [-0.44, -0.71], [-0.52, -0.71]]);
        b.line(i.snow, [[-0.47, -0.84], [-0.38, -1.02]], 0.022);
        for (const x of [-0.12, 0.1]) b.poly(i.one, [[x - 0.1, 0.02], [x, -0.05], [x + 0.08, 0.02]]);
      });
      if (crowd(0.4)) {
        // Fishing for clouds
        traveller(p, -0.42, 0.2, 0.3, true, { wear: 'bath', color: i.sun, shade: lerpColor(i.sun, i.dark, 0.3), trim: i.dark, skin: 4, hat: 'fedora', hands: [[0.14, -0.6], [0.24, -0.66]] });
        p.line(i.dark, [[-0.46, 0.02], [-0.56, -0.07], [-0.6, -0.08]], 0.007);
      }
    },
  },
  { // The road round the sugar loaf
    wide: 0.72,
    draw: (p, i, crowd) => {
      sky(p, i, 0.72, [-0.05, 0.18]);
      p.peak([-0.36, 0.0], [-0.74, 0.5], [0.02, 0.5], i.far, i.farShade, 6);
      p.peak([0.36, 0.1], [0.06, 0.5], [0.7, 0.5], i.far, i.farShade, 2);
      sunDisc(p, i, 0.23, -0.35, 0.07);
      const [cx, top, foot] = [0.0, -0.38, 0.52];
      const wide = (y: number) => 0.045 + 0.26 * ((y - top) / (foot - top)) ** 1.25;
      p.body(i.rock, i.rockShade, span(9).map((k) => {
        const y = mix(top, foot, k / 8);
        return [y, cx - wide(y), cx + wide(y)] as const;
      }), 0.56);
      p.round(i.snow, [[cx - 0.05, top + 0.02], [cx, top - 0.02], [cx + 0.05, top + 0.02], [cx + 0.06, top + 0.07], [cx + 0.02, top + 0.05], [cx - 0.02, top + 0.09], [cx - 0.06, top + 0.06]]);
      // Tea is ready at the end of the road
      p.poly(i.one, [[cx - 0.055, top - 0.075], [cx, top - 0.115], [cx + 0.055, top - 0.075]]);
      p.line(i.dark, [[cx, top - 0.1], [cx, top - 0.01]], 0.006);
      const road = (y: number, lift: number, k: number) => {
        const [l, r] = [cx - wide(y) - 0.03, cx + wide(y - lift) + 0.03];
        const thick = 0.022 + k * 0.007;
        p.poly(lerpColor(i.rockShade, i.dark, 0.4), [[l, y + thick], [cx, y + 0.02 + thick - lift / 2], [r, y - lift + thick], [r, y - lift + thick + 0.018], [cx, y + 0.04 + thick - lift / 2], [l, y + thick + 0.014]]);
        p.poly(i.snow, [[l, y], [cx, y + 0.02 - lift / 2], [r, y - lift], [r, y - lift + thick], [cx, y + 0.02 + thick - lift / 2], [l, y + thick]]);
        p.poly(i.snowShade, [[mix(cx, r, 0.12), y + 0.018 - lift * 0.56], [r, y - lift], [r, y - lift + thick], [mix(cx, r, 0.12), y + 0.018 + thick - lift * 0.56]]);
      };
      for (const [k, y] of [-0.2, -0.06, 0.13, 0.4].entries()) road(y, 0.05 + k * 0.012, k);
      const car = (x: number, y: number, size: number, turn: number, mirror: boolean, full: boolean) => p.at(x, y, size, (c) => {
        if (full) {
          traveller(c, -0.18, -0.2, 0.62, false, { wear: 'coat', color: i.two, shade: i.twoShade, trim: i.sun, skin: 5, hat: 'none', hands: [[0.1, -0.5], [0.2, -1.04]], sits: true });
          c.round(i.sun, [[-0.2, -0.42], [-0.5, -0.56], [-0.8, -0.44], [-1.05, -0.56], [-1.02, -0.44], [-0.78, -0.32], [-0.5, -0.42], [-0.2, -0.36]]);
          traveller(c, 0.12, -0.2, 0.62, false, { wear: 'suit', color: i.dark, shade: i.dark, trim: i.snow, skin: 1, hat: 'cap', hands: [[0.24, -0.6], [0.28, -0.58]], sits: true });
        }
        c.round(i.one, [[-0.62, -0.12], [-0.6, -0.24], [-0.34, -0.27], [0.24, -0.27], [0.32, -0.3], [0.68, -0.27], [0.72, -0.12], [0.5, -0.07], [-0.5, -0.07]]);
        c.poly(i.oneShade, [[-0.62, -0.13], [0.72, -0.14], [0.7, -0.08], [-0.58, -0.08]]);
        c.line(i.snow, [[0.3, -0.29], [0.24, -0.46]], 0.026);
        c.line(i.snow, [[0.36, -0.22], [0.66, -0.22]], 0.02);
        c.disc(i.sun, 0.7, -0.19, 0.045);
        for (const x of [-0.4, 0.46]) {
          c.disc(i.dark, x, -0.07, 0.13);
          c.disc(i.snow, x, -0.07, 0.06);
        }
        c.box(i.rock, -0.78, -0.3, 0.17, 0.16, 0.02);
      }, turn, mirror);
      car(0.0, 0.395, 0.27, -0.13, false, true);
      car(0.02, -0.075, 0.12, -0.14, false, false);
      if (crowd(0.3)) traveller(p, cx - 0.035, top - 0.005, 0.085, false, { wear: 'gown', color: i.two, shade: i.twoShade, trim: i.snow, skin: 2, hands: [[-0.1, -0.5], [0.22, -1.0]] });
      if (crowd(0.55)) {
        traveller(p, -0.26, 0.5, 0.24, false, { wear: 'suit', color: i.two, shade: i.twoShade, trim: i.one, skin: 4, hat: 'fedora', hands: [[-0.17, -0.42], [0.3, -0.86]], bag: true });
      }
    },
  },
  { // The stars are within reach
    wide: 0.68,
    night: true,
    draw: (p, i, crowd) => {
      sky(p, i, 0.68, [-0.02, 0.22]);
      for (const [x, y, r] of [[-0.24, -0.38, 0.026], [0.28, -0.42, 0.018], [-0.3, -0.14, 0.018], [0.29, -0.08, 0.026], [-0.1, -0.24, 0.012], [0.02, -0.47, 0.014], [-0.18, 0.02, 0.012]]) spark(p, i.snow, x, y, r);
      p.peak([-0.32, 0.12], [-0.7, 0.5], [0.05, 0.5], i.far, i.farShade, 4, [i.snow, i.snowShade]);
      p.peak([0.12, 0.2], [-0.32, 0.52], [0.56, 0.52], i.rock, i.rockShade, 1, [i.snow, i.snowShade], 0.42);
      // The star that is due for polishing, and its light on the ladder
      const [sx, sy] = [0.1, -0.28];
      p.poly(lerpColor(i.sky, i.sun, 0.22), span(16).map((k) => polar(k % 2 ? 0.1 : 0.2, (k / 16) * TAU, sx, sy)));
      spark(p, i.sun, sx, sy, 0.15, 5);
      p.poly(lerpColor(i.sun, i.dark, 0.25), [[sx, sy - 0.15], [sx + 0.027, sy - 0.037], [sx, sy]]);
      for (const k of span(5)) p.poly(lerpColor(i.sun, i.dark, 0.2), [[sx, sy], polar(0.15, (k / 5) * TAU - Math.PI / 2, sx, sy), polar(0.045, ((k + 0.5) / 5) * TAU - Math.PI / 2, sx, sy)]);
      const [a, b]: [Dot, Dot] = [[-0.08, 0.32], [0.0, -0.22]];
      for (const dx of [0, 0.06]) p.line(i.two, [[a[0] + dx, a[1]], [b[0] + dx * 0.8, b[1]]], 0.011, false);
      for (const k of span(11)) {
        const [x, y] = between(a, b, (k + 0.6) / 11.5);
        p.line(i.two, [[x, y], [x + 0.055, y]], 0.008, false);
      }
      traveller(p, 0.005, 0.06, 0.25, false, { wear: 'coat', color: i.one, shade: i.oneShade, trim: i.snow, skin: 3, hat: 'none', hands: [[-0.06, -0.6], [0.24, -1.06]] });
      p.box(i.snow, 0.05, -0.23, 0.036, 0.03, 0.008);
      // A bucket hangs on a rung
      p.poly(i.snow, [[-0.085, -0.02], [-0.035, -0.02], [-0.042, 0.03], [-0.078, 0.03]]);
      p.line(i.snow, [[-0.085, -0.02], [-0.06, -0.06], [-0.035, -0.02]], 0.005);
      if (crowd(0)) traveller(p, -0.16, 0.37, 0.24, false, { wear: 'suit', color: i.two, shade: i.twoShade, trim: i.one, skin: 1, hat: 'fedora', hands: [[0.26, -0.72], [0.27, -0.58]] });
      if (crowd(0.35)) {
        // Somebody takes one home
        traveller(p, 0.2, 0.42, 0.24, false, { wear: 'gown', color: i.one, shade: i.oneShade, trim: i.snow, skin: 5, hands: [[-0.12, -0.5], [0.25, -0.62]] });
        p.poly(i.dark, [[0.225, 0.28], [0.305, 0.28], [0.29, 0.33], [0.24, 0.33]]);
        spark(p, i.sun, 0.265, 0.262, 0.045, 5);
      }
    },
  },
  { // A volcano at bath temperature
    wide: 0.8,
    draw: (p, i, crowd) => {
      sky(p, i, 0.8, [-0.2, 0.08]);
      p.peak([-0.4, -0.06], [-0.74, 0.5], [-0.04, 0.5], i.far, i.farShade, 7);
      // Steam in flat curls
      for (const [x, y, r, k] of [[-0.02, -0.18, 0.07, 0], [0.09, -0.26, 0.09, 0], [-0.02, -0.34, 0.1, 0], [0.13, -0.42, 0.11, 0], [0.13, -0.24, 0.055, 1], [0.04, -0.33, 0.06, 1], [0.18, -0.4, 0.07, 1]]) p.disc(k ? i.snowShade : i.snow, x, y, r);
      // The cone, its rim and the water
      p.body(i.rock, i.rockShade, [[-0.09, -0.2, 0.2], [0.1, -0.25, 0.24], [0.3, -0.36, 0.34], [0.52, -0.52, 0.5]], 0.54);
      p.poly(i.rockShade, [[-0.17, 0.06], [-0.12, 0.2], [-0.24, 0.36], [-0.22, 0.2]]);
      p.disc(lerpColor(i.rock, i.snow, 0.4), 0, -0.09, 0.205, 0.05);
      p.disc(i.rockShade, 0, -0.085, 0.18, 0.04);
      const bath = lerpColor(i.two, i.snow, 0.35);
      p.disc(bath, 0, -0.072, 0.172, 0.032);
      const bather = (x: number, y: number, size: number, skin: number, cap: string, mirror: boolean, up: boolean) => p.at(x, y, size, (b) => {
        const tone = b.look.skins[wrapIndex(skin, b.look.skins.length)];
        b.round(tone, [[-0.42, 0.12], [-0.4, -0.16], [-0.16, -0.3], [0.16, -0.3], [0.4, -0.16], [0.42, 0.12]]);
        b.box(tone, -0.1, -0.44, 0.2, 0.2);
        b.round(tone, [[-0.26, -0.6], [-0.1, -0.9], [0.2, -0.88], [0.27, -0.68], [0.36, -0.58], [0.26, -0.52], [0.2, -0.4], [-0.1, -0.42]]);
        b.round(cap, [[-0.3, -0.56], [-0.3, -0.82], [-0.02, -1.0], [0.24, -0.88], [0.24, -0.76], [0, -0.7]]);
        b.line(i.dark, [[0.1, -0.64], [0.16, -0.62], [0.22, -0.64]], 0.035);
        if (up) b.line(tone, [[0.34, -0.1], [0.6, -0.4], [0.5, -0.8]], 0.13);
        b.poly(bath, [[-0.6, 0.0], [0.6, 0.0], [0.5, 0.14], [-0.5, 0.14]]);
        b.line(i.snow, [[-0.52, 0.0], [0.52, 0.0]], 0.035);
      }, 0, mirror);
      bather(-0.1, -0.068, 0.14, 4, i.one, false, false);
      bather(0.0, -0.058, 0.15, 1, i.sun, true, crowd(0.2));
      bather(0.115, -0.066, 0.13, 3, i.snow, true, false);
      p.at(0, 0, 1, (r) => {
        // The rim in front
        r.ctx.beginPath();
        r.ctx.ellipse(0, -0.085, 0.205, 0.055, 0, 0.02, Math.PI - 0.02);
        r.ctx.ellipse(0, -0.072, 0.176, 0.034, 0, Math.PI - 0.02, 0.02, true);
        r.ctx.fillStyle = lerpColor(i.rock, i.snow, 0.4);
        r.ctx.fill();
      });
      // Lava does the heating
      p.line(i.one, [[-0.06, 0.1], [-0.09, 0.2], [-0.04, 0.3], [-0.1, 0.42], [-0.08, 0.54]], 0.03);
      p.line(i.sun, [[-0.065, 0.14], [-0.09, 0.21], [-0.045, 0.3], [-0.1, 0.42]], 0.01);
      // Steps, towels and a rubber ring
      if (crowd(0)) p.at(0.2, 0.2, 0.25, (t) => {
        traveller(t, 0, 0, 1, true, { wear: 'suit', color: i.snow, shade: i.snowShade, trim: i.one, skin: 2, hat: 'cap', hands: [[0.24, -0.66], [0.27, -0.62]] });
        for (const k of span(4)) t.box(k % 2 ? i.one : i.two, -0.44, -0.72 - k * 0.08, 0.3, 0.075, 0.03);
      });
      p.poly(i.rockShade, [[0.1, 0.2], [0.27, 0.2], [0.29, 0.235], [0.12, 0.235]]);
      if (crowd(0.4)) {
        traveller(p, -0.25, 0.47, 0.27, false, { wear: 'bath', color: i.two, shade: i.twoShade, trim: i.snow, skin: 5, hat: 'swim', hands: [[-0.17, -0.6], [0.26, -1.0]] });
        p.at(-0.25, 0.345, 0.075, (r) => {
          r.ctx.lineWidth = 0.3;
          for (const k of span(6)) {
            r.ctx.strokeStyle = k % 2 ? i.snow : i.one;
            r.ctx.beginPath();
            r.ctx.ellipse(0, 0, 0.6, 0.22, 0, (k / 6) * Math.PI, ((k + 1.04) / 6) * Math.PI);
            r.ctx.stroke();
          }
        });
        p.poly(i.dark, [[-0.42, 0.5], [-0.36, 0.468], [-0.14, 0.466], [-0.1, 0.5]]);
      }
    },
  },
  { // A rowing trip on the clouds
    wide: 1.2,
    draw: (p, i, crowd) => {
      sky(p, i, 1.2, [-0.2, -0.02]);
      sunDisc(p, i, 0.02, -0.06, 0.13);
      p.peak([-0.46, -0.3], [-0.8, 0.3], [-0.1, 0.3], i.rock, i.rockShade, 2, [i.snow, i.snowShade], 0.3);
      p.peak([0.5, -0.12], [0.24, 0.3], [0.8, 0.3], i.rock, i.rockShade, 5, [i.snow, i.snowShade], 0.3);
      // A lighthouse for lost clouds
      p.poly(lerpColor(i.sky, i.sun, 0.5), [[-0.46, -0.41], [0.1, -0.5], [0.2, -0.36]]);
      p.body(i.snow, i.snowShade, [[-0.39, -0.482, -0.438], [-0.28, -0.492, -0.428]]);
      p.body(i.one, i.oneShade, [[-0.36, -0.485, -0.435], [-0.325, -0.488, -0.432]]);
      p.box(i.sun, -0.478, -0.425, 0.036, 0.036);
      p.poly(i.dark, [[-0.49, -0.425], [-0.46, -0.455], [-0.43, -0.425]]);
      p.cloud(i.snowShade, -0.32, 0.22, 0.62, 5);
      p.cloud(i.snowShade, 0.42, 0.24, 0.6, 5);
      // The whale has come up for a look
      p.at(0.22, 0.16, 0.5, (w) => {
        w.round(i.two, [[-0.52, 0.02], [-0.5, -0.2], [-0.3, -0.38], [0, -0.42], [0.3, -0.32], [0.5, -0.1], [0.62, 0.08]]);
        w.round(i.twoShade, [[0.05, -0.41], [0.3, -0.32], [0.5, -0.1], [0.62, 0.08], [0.1, 0.06], [0.24, -0.14]]);
        w.round(i.snow, [[-0.52, 0.02], [-0.5, -0.08], [-0.3, -0.05], [-0.06, 0.06]]);
        w.disc(i.dark, -0.3, -0.16, 0.022);
        w.line(i.dark, [[-0.35, -0.21], [-0.29, -0.225], [-0.24, -0.2]], 0.014);
        w.line(i.dark, [[-0.51, -0.06], [-0.34, -0.06], [-0.2, -0.1]], 0.014);
        // What it blows out is weather
        w.line(i.snow, [[-0.08, -0.42], [-0.07, -0.56], [-0.1, -0.66]], 0.05);
        w.cloud(i.snow, -0.1, -0.62, 0.36, 4);
        w.poly(i.twoShade, [[0.74, 0.06], [0.78, -0.18], [0.64, -0.32], [0.82, -0.28], [0.9, -0.24], [1.04, -0.34], [0.94, -0.16], [0.9, 0.06]]);
      });
      p.cloud(i.snow, 0.34, 0.33, 0.7, 7);
      p.cloud(i.snow, -0.46, 0.36, 0.5, 4);
      // The boat
      p.at(-0.24, 0.27, 0.46, (b) => {
        traveller(b, -0.2, -0.1, 0.62, false, { wear: 'gown', color: i.one, shade: i.oneShade, trim: i.snow, skin: 1, hat: 'wide', hands: [[0.08, -0.5], [0.12, -0.72]], sits: true });
        b.line(i.dark, [[-0.12, -0.24], [-0.28, -0.68]], 0.016);
        b.round(i.sun, [[-0.62, -0.5], [-0.5, -0.7], [-0.28, -0.8], [-0.06, -0.74], [0.08, -0.56], [-0.14, -0.6], [-0.3, -0.6], [-0.46, -0.56]]);
        b.round(lerpColor(i.sun, i.dark, 0.28), [[-0.28, -0.8], [-0.06, -0.74], [0.08, -0.56], [-0.14, -0.6]]);
        traveller(b, 0.22, -0.1, 0.62, true, { wear: 'suit', color: i.snow, shade: i.snowShade, trim: i.one, skin: 4, hat: 'fedora', hands: [[0.24, -0.62], [0.28, -0.58]], sits: true });
        b.line(i.two, [[0.02, -0.26], [0.36, -0.06], [0.52, 0.12]], 0.026);
        b.poly(i.rock, [[-0.56, -0.18], [-0.46, -0.13], [0.42, -0.13], [0.56, -0.2], [0.42, 0.06], [-0.4, 0.06]]);
        b.poly(i.rockShade, [[-0.52, -0.1], [0.5, -0.1], [0.42, 0.06], [-0.4, 0.06]]);
        b.line(i.snow, [[-0.56, -0.18], [-0.46, -0.13], [0.42, -0.13], [0.56, -0.2]], 0.02);
      });
      p.cloud(i.snow, -0.24, 0.43, 0.8, 9);
      p.box(i.snow, -0.6, 0.38, 1.2, 0.14);
      p.cloud(i.snowShade, 0.16, 0.5, 0.5, 4);
      p.cloud(i.snowShade, -0.5, 0.52, 0.36, 3);
      if (crowd(0.5)) {
        // One goes on foot and tests the ground
        traveller(p, 0.5, 0.42, 0.27, true, { wear: 'suit', color: i.one, shade: i.oneShade, trim: i.sun, skin: 2, hat: 'fedora', hands: [[-0.17, -0.42], [0.24, -0.62]], bag: true });
        p.line(i.dark, [[0.435, 0.25], [0.41, 0.43]], 0.007);
      }
    },
  },
  { // Moving house over the pass
    wide: 0.74,
    draw: (p, i, crowd) => {
      sky(p, i, 0.74, [-0.16, 0.12]);
      p.peak([-0.02, -0.42], [-0.5, 0.4], [0.46, 0.4], i.far, i.farShade, 3, [i.snow, i.snowShade], 0.26);
      // The gorge
      p.box(lerpColor(i.farShade, i.dark, 0.3), -0.18, 0.22, 0.36, 0.3);
      p.poly(i.snow, [[-0.03, 0.2], [0.05, 0.2], [0.07, 0.52], [-0.06, 0.52]]);
      p.poly(i.snowShade, [[0.02, 0.2], [0.05, 0.2], [0.07, 0.52], [0.02, 0.52]]);
      p.poly(i.rock, [[-0.38, 0.1], [-0.2, 0.12], [-0.17, 0.26], [-0.21, 0.36], [-0.14, 0.52], [-0.38, 0.52]]);
      p.poly(i.rockShade, [[-0.24, 0.12], [-0.2, 0.12], [-0.17, 0.26], [-0.21, 0.36], [-0.14, 0.52], [-0.25, 0.52], [-0.28, 0.3]]);
      p.poly(i.rock, [[0.38, 0.08], [0.2, 0.12], [0.16, 0.28], [0.22, 0.4], [0.16, 0.52], [0.38, 0.52]]);
      p.poly(i.rockShade, [[0.38, 0.14], [0.3, 0.18], [0.28, 0.34], [0.34, 0.52], [0.38, 0.52]]);
      // One bridge, one arch
      p.ctx.fillStyle = i.two;
      p.ctx.beginPath();
      p.ctx.moveTo(-0.38, 0.1);
      p.ctx.quadraticCurveTo(0, 0.02, 0.38, 0.08);
      p.ctx.lineTo(0.38, 0.17);
      p.ctx.lineTo(0.2, 0.26);
      p.ctx.quadraticCurveTo(0, 0.0, -0.2, 0.27);
      p.ctx.lineTo(-0.38, 0.18);
      p.ctx.fill();
      p.line(i.twoShade, [[-0.19, 0.26], [-0.1, 0.155], [0, 0.125], [0.1, 0.15], [0.19, 0.25]], 0.022);
      p.line(i.snow, [[-0.38, 0.1], [0, 0.058], [0.38, 0.08]], 0.012);
      // The elephant carries the grand piano, and the music does not stop
      p.at(0.0, 0.06, 0.42, (e) => {
        const [skin, tone] = [lerpColor(i.snowShade, i.dark, 0.2), lerpColor(i.snowShade, i.dark, 0.44)];
        for (const [x, lift] of [[-0.26, 0], [0.2, -0.02]]) e.poly(tone, [[x - 0.08, -0.3], [x + 0.09, -0.3], [x + 0.08, lift], [x - 0.07, lift]]);
        e.round(skin, [[-0.46, -0.3], [-0.42, -0.56], [-0.14, -0.68], [0.14, -0.64], [0.32, -0.6], [0.38, -0.3], [0.1, -0.22], [-0.3, -0.2]]);
        e.poly(tone, [[-0.4, -0.3], [0.36, -0.32], [0.3, -0.24], [0.1, -0.2], [-0.3, -0.2]]);
        for (const [x, lift] of [[-0.34, 0.02], [0.3, 0.02]]) {
          e.poly(skin, [[x - 0.09, -0.36], [x + 0.1, -0.36], [x + 0.085, lift], [x - 0.08, lift]]);
          for (const k of [0, 1, 2]) e.disc(i.snow, x - 0.05 + k * 0.045, lift - 0.015, 0.017);
        }
        e.round(skin, [[0.26, -0.66], [0.44, -0.8], [0.62, -0.72], [0.68, -0.52], [0.72, -0.28], [0.66, -0.1], [0.78, -0.08], [0.76, 0.0], [0.6, -0.02], [0.58, -0.24], [0.5, -0.4], [0.3, -0.4]]);
        e.round(tone, [[0.2, -0.7], [0.36, -0.74], [0.46, -0.56], [0.4, -0.36], [0.26, -0.34], [0.18, -0.5]]);
        e.line(i.dark, [[0.52, -0.6], [0.56, -0.58], [0.6, -0.61]], 0.018);
        e.poly(i.snow, [[0.5, -0.4], [0.58, -0.4], [0.72, -0.26], [0.6, -0.3]]);
        e.line(tone, [[-0.45, -0.46], [-0.54, -0.3], [-0.52, -0.18]], 0.03);
        e.poly(i.one, [[-0.36, -0.66], [0.18, -0.7], [0.22, -0.42], [-0.34, -0.38]]);
        e.poly(i.oneShade, [[0.0, -0.69], [0.18, -0.7], [0.22, -0.42], [0.02, -0.4]]);
        e.line(i.sun, [[-0.34, -0.4], [0.22, -0.44]], 0.026);
        // Piano
        e.poly(i.dark, [[-0.14, -0.96], [0.3, -0.96], [0.34, -0.86], [0.3, -0.82], [-0.14, -0.82]]);
        e.poly(lerpColor(i.dark, i.sky, 0.3), [[-0.06, -0.96], [0.3, -0.96], [0.22, -1.24], [0.1, -1.2]]);
        e.line(i.snow, [[-0.2, -0.86], [-0.1, -0.86]], 0.035, false, 'butt');
        for (const x of [-0.08, 0.24]) e.line(i.dark, [[x, -0.84], [x, -0.68]], 0.03);
        e.line(i.dark, [[-0.32, -0.69], [-0.16, -0.72], [-0.15, -0.64]], 0.06, false);
        e.box(i.two, -0.4, -0.7, 0.18, 0.05, 0.02);
        traveller(e, -0.32, -0.7, 0.5, false, { wear: 'tails', color: lerpColor(i.dark, i.sky, 0.24), shade: i.dark, trim: i.one, skin: 4, hands: [[0.2, -0.62], [0.27, -0.6]], sits: true });
      }, -0.03);
      if (crowd(0.2)) traveller(p, 0.32, 0.085, 0.22, true, { wear: 'gown', color: i.one, shade: i.oneShade, trim: i.sun, skin: 0, hands: [[-0.16, -0.5], [0.22, -1.02]] });
      if (crowd(0.55)) traveller(p, -0.31, 0.1, 0.2, false, { wear: 'coat', color: i.two, shade: i.twoShade, trim: i.one, skin: 3, hat: 'cloche', hands: [[-0.16, -0.44], [0.2, -0.5]], bag: true });
      p.cloud(i.snow, -0.25, -0.36, 0.2, 3);
      p.cloud(i.snow, 0.3, -0.34, 0.2, 3);
    },
  },
];
const GAP = 0.05;
const ROUND = SCENES.reduce((sum, { wide }) => sum + wide + GAP, 0);

// scheme-mode: semantic — bg as the wall between the posters, the lightest colour as snow, the darkest as ink, the others as flat inks
export const travelPosterPeaks: PatternGenerator = {
  name: 'travel-poster-peaks',
  displayName: 'Travel Poster Peaks',
  description:
    'Posters in a few flat inks for journeys that nobody has made: a cable car to a cheese moon, a grand hotel on a needle of rock, a lake with one swan and one submarine, skiers in evening dress, a train into a cloud, a beach on a summit.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sceneSize = getParam(options, paramDefs, 'sceneSize');
    const sunlight = getParam(options, paramDefs, 'sunlight');
    const travellers = getParam(options, paramDefs, 'travellers');
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.52, 118) * sceneSize;

    const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
    let [light, dark] = [byLight[0], byLight[byLight.length - 1]];
    if (contrastRatio(light, dark) < 6) [light, dark] = [lerpColor(light, '#ffffff', 0.75), lerpColor(dark, '#000000', 0.75)];
    const late = lightness(bg) < contrastRatio(bg, '#ffffff');
    const [slideX, slideY, dealRoll, hueRoll] = rolls(forkRand(rand), 4);
    // Inks that are neither the paper nor the black
    const inks = fgColors.filter((color, i) => fgColors.indexOf(color) === i && contrastRatio(color, light) > 1.5 && contrastRatio(color, dark) > 1.8);
    const only = inks[0] ?? lerpColor(light, dark, 0.5);
    while (inks.length < 4) inks.push(lerpColor(only, inks.length % 2 ? light : dark, 0.16 + inks.length * 0.09));
    const suns = [...inks].sort((a, b) => lightness(b) - lightness(a));
    const warm = hasWarmth([bg, ...fgColors]);
    const skins = warm ? ['#f0c9a8', '#8d5a3b', '#d9a577', '#5f3a28', '#b87b52', '#75472f'] : [0.12, 0.62, 0.3, 0.76, 0.44, 0.7].map((t) => lerpColor(light, dark, t));

    const inksOf = (serial: number, night: boolean): Inks => {
      const hue = (k: number) => inks[wrapIndex(serial + k + Math.floor(hueRoll * inks.length), inks.length)];
      const [air, stone] = [hue(0), hue(2)];
      const tone = (color: string) => lerpColor(color, dark, 0.14 + sunlight * 0.34);
      // Two inks for coats and trains that stand out from the air and from each other
      const rest = inks.filter((color) => color !== air);
      const one = rest[wrapIndex(serial * 3 + 1, rest.length)];
      const two = rest[wrapIndex(serial * 3 + 2, rest.length)];
      const sun = suns.find((color) => color !== air) ?? suns[0];
      const heaven = night ? lerpColor(dark, air, 0.26) : late ? lerpColor(air, dark, 0.38) : lerpColor(air, light, 0.42);
      const low = night ? lerpColor(dark, air, 0.5) : late ? lerpColor(air, dark, 0.12) : lerpColor(air, light, 0.72);
      const rock = night ? lerpColor(stone, dark, 0.2) : lerpColor(stone, light, 0.24);
      const far = night ? lerpColor(heaven, stone, 0.3) : lerpColor(low, lerpColor(stone, dark, 0.1), 0.42);
      return {
        sky: heaven, low, rock, rockShade: lerpColor(rock, dark, 0.2 + sunlight * 0.4), far, farShade: lerpColor(far, dark, 0.08 + sunlight * 0.2),
        one, oneShade: tone(one), two, twoShade: tone(two), snow: light, snowShade: lerpColor(light, lerpColor(air, dark, 0.35), 0.16 + sunlight * 0.34), dark, sun: lerpColor(sun, light, 0.18),
      };
    };

    const placeAt = forkPlaces(rand);
    const grain = forkRand(rand);
    const wall = late ? lerpColor(bg, light, 0.2) : lerpColor(bg, dark, 0.3);
    ctx.fillStyle = wall;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const LINE = 1 + GAP;
    const lift = (slideY - 0.5) * LINE;
    for (let row = Math.floor((-halfY - lift) / LINE - 0.5); (row - 0.5) * LINE + lift < halfY; row++) {
      const start = wrapIndex(row * 5 + Math.floor(dealRoll * SCENES.length), SCENES.length);
      const shift = (slideX - 0.5) * 2 + wrapIndex(row, 4) * 0.37;
      const middle = lift + row * LINE;
      for (let turn = Math.floor((-halfX - shift) / ROUND) - 1; turn * ROUND + shift < halfX; turn++) {
        let x = shift + turn * ROUND;
        for (const k of span(SCENES.length)) {
          const index = (start + k) % SCENES.length;
          const { wide, night = false, draw } = SCENES[index];
          const center = x + wide / 2;
          x += wide + GAP;
          if (center + wide < -halfX || center - wide > halfX) continue;
          const own = rolls(placeAt(row, turn, k), 24);
          const look: Look = { day: inksOf(index + turn * 3 + row, false), night: inksOf(index + turn * 3 + row, true), skins: skins.map((_, s) => skins[(s + Math.floor(own[0] * 6)) % skins.length]), sunlight, travellers };
          const set = night ? look.night : look.day;
          ctx.save();
          ctx.translate(center, middle);
          const poster = new Poster(ctx, look, unit, own);
          // Bare paper runs round the picture as a thin border
          poster.box(lerpColor(wall, dark, 0.1 + sunlight * 0.25), -wide / 2 + 0.013, -0.487, wide, 1);
          poster.box(light, -wide / 2, -0.5, wide, 1);
          const [edge, line] = [0.02, Math.max(0.005, 1 / unit)];
          ctx.save();
          ctx.beginPath();
          ctx.rect(-wide / 2 + edge, -0.5 + edge, wide - edge * 2, 1 - edge * 2);
          ctx.clip();
          draw(poster, set, (at) => travellers > at);
          ctx.restore();
          ctx.strokeStyle = dark;
          ctx.lineWidth = line;
          ctx.strokeRect(-wide / 2 + edge, -0.5 + edge, wide - edge * 2, 1 - edge * 2);
          ctx.restore();
        }
      }
    }
    ctx.restore();
    paperGrain(ctx, grain, { width, height, strength: 0.03, size: 1.3 });
  },
};
