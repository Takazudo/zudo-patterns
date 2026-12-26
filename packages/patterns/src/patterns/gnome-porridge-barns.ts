import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  hslToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHex,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'barnSize', label: 'Barn Size', min: 0.75, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'gnomes', label: 'Gnomes', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'snowfall', label: 'Snowfall', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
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

/** Like `near`, but clear instead of milky: the hue keeps its strength when it gets lighter. `light` is from 0 to 100. */
function vivid(look: Look, hue: number, light: number): string {
  if (look.single) return toned(look, look.brights[0], light / 100);
  const { h, s } = rgbToHsl(...hexToRgb(nearestHue(look.brights, hue)));
  return rgbToHex(...hslToRgb(h, Math.min(s, 52), light));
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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}
type Mood = 'smile' | 'laugh' | 'shut' | 'open' | 'puff' | 'sleep';

// ── Gnomes, one unit tall without the hat ─────────

type Folk = 'grandfather' | 'father' | 'mother' | 'grandmother' | 'child' | 'youth';

interface Gnome {
  folk: Folk;
  skin: string;
  hair: string;
  coat: string;
  low: string;
  trim: string;
  boots: string;
  hat: string;
}

interface Stance {
  /** Mittens, the one on the left first. Shoulders are at 0.19, -0.54 */
  hands: readonly [Dot, Dot];
  feet?: readonly [Dot, Dot];
  lean?: number;
  /** Looks to the left (-1) or to the right (1) */
  turn?: number;
  mood?: Mood;
  /** Where the tip of the hat falls */
  flop?: number;
  /** The whole way of the hat, from the brim to the tip */
  hatWay?: readonly Dot[];
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  /** Only the upper half can be seen */
  half?: boolean;
}

function drawGnome(pen: Pen, gnome: Gnome, stance: Stance) {
  const { look } = pen;
  const { folk, skin, hair, coat, low, trim, boots, hat } = gnome;
  const { hands, feet = [[-0.12, -0.05], [0.12, -0.05]], lean = 0, turn = 0, mood = 'smile', flop = 0.5, held, half } = stance;
  const old = folk === 'grandfather' || folk === 'grandmother';
  if (!half) for (const i of [0, 1]) {
    const side = i ? 1 : -1;
    pen.limb(low, [[side * 0.09, -0.2], feet[i]], [0.075, 0.06]);
    const out = Math.sign(turn) || side;
    pen.blob(boots, [[-0.07, -0.1], [0.05, -0.1], [0.13, -0.05], [0.2, -0.09], [0.17, 0.04], [0, 0.055], [-0.08, 0.04]].map(([x, y]): Dot => [feet[i][0] + x * out, feet[i][1] + y]));
  }
  pen.at(0, -0.16, 1, (p) => {
    const hung = (y: number) => y + 0.16;
    if (folk === 'mother' || folk === 'youth') for (const side of [-1, 1]) p.limb(hair, [[side * 0.16, hung(-0.68)], [side * 0.25, hung(-0.52)], [side * 0.23, hung(-0.3)]], [0.06, 0.055, 0.03]);
    p.blob(coat, [[-0.12, hung(-0.62)], [-0.21, hung(-0.52)], [-0.27, hung(-0.3)], [-0.29, hung(-0.13)], [0, hung(-0.09)], [0.29, hung(-0.13)], [0.27, hung(-0.3)], [0.21, hung(-0.52)], [0.12, hung(-0.62)]]);
    p.curve(trim, 0.045, [[-0.27, hung(-0.16)], [0, hung(-0.12)], [0.27, hung(-0.16)]]);
    if (folk === 'mother' || folk === 'grandmother') p.blob(trim, [[-0.12, hung(-0.42)], [0.12, hung(-0.42)], [0.16, hung(-0.16)], [0, hung(-0.13)], [-0.16, hung(-0.16)]]);
    else {
      p.line(deep(look, coat, 0.6), 0.05, [-0.26, hung(-0.31)], [0.26, hung(-0.31)]);
      p.disc(trim, 0, hung(-0.31), 0.035);
    }
    const [hx, hy] = [turn * 0.03, hung(-0.72)];
    const way = stance.hatWay ?? [[0, -0.12], [-flop * 0.02, -0.42], [flop * 0.09, -0.68], [flop * 0.32, -0.84 + Math.abs(flop) * 0.14]];
    p.limb(hat, way.map(([x, y]): Dot => [hx + x, hy + y]), [0.2, 0.135, 0.075, 0.028]);
    for (const side of [-1, 1]) p.ball(skin, hx + side * 0.19 - turn * 0.02, hy + 0.02, 0.05, 0.06);
    p.ball(skin, hx, hy, 0.19, 0.185);
    if (folk === 'grandmother' || folk === 'child' || folk === 'youth' || folk === 'mother') p.stroke(hair, 0.07, (c) => {
      c.moveTo(hx - 0.17, hy + 0.0);
      c.quadraticCurveTo(hx - 0.12, hy - 0.12, hx + 0.02, hy - 0.13);
      c.quadraticCurveTo(hx + 0.13, hy - 0.12, hx + 0.17, hy);
    });
    if (folk === 'grandfather' || folk === 'father') {
      const long = folk === 'grandfather' ? 0.44 : 0.22;
      p.blob(hair, [[hx - 0.2, hy + 0.0], [hx - 0.12, hy + 0.07], [hx, hy + 0.07], [hx + 0.12, hy + 0.07], [hx + 0.2, hy], [hx + 0.2, hy + 0.14], [hx + 0.11, hy + 0.12 + long * 0.6], [hx + 0.02, hy + 0.13 + long], [hx - 0.1, hy + 0.12 + long * 0.6], [hx - 0.2, hy + 0.14]]);
      for (const side of [-1, 1]) p.limb(light(look, hair, 0.25), [[hx + turn * 0.06, hy + 0.09], [hx + turn * 0.06 + side * 0.13, hy + 0.12]], [0.034, 0.012], 0);
    }
    // Face
    const feature = distinct(skin, [look.ink, look.pale], 55);
    const [fx, fy] = [hx + turn * 0.07, hy];
    for (const side of [-1, 1]) {
      if (mood === 'smile' || mood === 'open' || mood === 'puff') p.disc(feature, fx + side * 0.075, fy - 0.025, 0.018, 0.024);
      else p.arc(feature, 0.022, fx + side * 0.075, fy - 0.02, 0.028, mood === 'sleep' ? 0.1 : Math.PI, mood === 'sleep' ? Math.PI - 0.1 : TAU);
    }
    const blush = lerpColor(skin, look.single ? look.ink : near(look, 8, 0.5), 0.35);
    p.ball(blush, fx, fy + 0.03, 0.055, 0.05, 0, 0.02);
    if (folk !== 'grandfather' && folk !== 'father') {
      if (mood === 'laugh' || mood === 'open') p.disc(feature, fx, fy + 0.115, mood === 'open' ? 0.03 : 0.045, 0.032);
      else p.arc(feature, 0.02, fx, fy + 0.075, 0.05, 0.6, Math.PI - 0.6);
    } else if (mood === 'laugh' || mood === 'open') p.disc(feature, fx, fy + 0.15, 0.04, 0.035);
    if (old && folk === 'grandmother') for (const side of [-1, 1]) p.arc(feature, 0.014, fx + side * 0.075, fy - 0.025, 0.05, 0, TAU);
    p.limb(light(look, hat, 0.5), [[hx - 0.19, hy - 0.115], [hx, hy - 0.14], [hx + 0.19, hy - 0.115]], [0.04, 0.045, 0.04]);
    for (const i of [0, 1] as const) {
      const from: Dot = [i ? 0.18 : -0.18, hung(-0.52)];
      const to: Dot = [hands[i][0], hung(hands[i][1])];
      p.limb(coat, [from, elbow(from, to, 0.18, 0.17, i ? -1 : 1), to], [0.07, 0.06, 0.055]);
      const item = held?.[i];
      if (item) p.at(to[0], to[1], 1, item);
      p.ball(trim, to[0], to[1], 0.06);
    }
  }, lean);
}

// ── Animals and things ─────────

/** Looks to the right, about one unit wide, the back at 0.68 */
function drawHorse(pen: Pen, coat: string, mane: string, cloth: string | null, trim: string, tail = true) {
  const { look } = pen;
  const far = deep(look, coat, 0.22);
  const socks = light(look, coat, 0.6);
  const legs = (tone: string, spots: readonly Dot[]) => {
    for (const [x, y] of spots) {
      pen.limb(tone, [[x, -0.42], [x + 0.03, -0.22], [x, -0.05]], [0.1, 0.055, 0.05]);
      pen.blob(tone === far ? deep(look, socks, 0.2) : socks, [[x - 0.05, -0.16], [x + 0.06, -0.16], [x + 0.09, y - 0.02], [x - 0.085, y - 0.02]]);
    }
  };
  if (tail) pen.limb(mane, [[-0.44, -0.62], [-0.6, -0.5], [-0.58, -0.18]], [0.06, 0.09, 0.03]);
  legs(far, [[-0.24, 0], [0.26, 0]]);
  const neck: readonly Dot[] = [[0.3, -0.56], [0.46, -0.82], [0.56, -1]];
  pen.limb(coat, neck, [0.2, 0.145, 0.115]);
  pen.blob(coat, [[-0.47, -0.6], [-0.32, -0.7], [0, -0.65], [0.24, -0.7], [0.46, -0.6], [0.48, -0.44], [0.32, -0.34], [0, -0.3], [-0.28, -0.35], [-0.48, -0.44]]);
  pen.limb(coat, neck, [0.19, 0.137, 0.107], 0);
  legs(coat, [[-0.35, 0], [0.37, 0]]);
  pen.blob(coat, [[-0.45, -0.58], [-0.3, -0.66], [0, -0.62], [0.3, -0.66], [0.44, -0.56], [0.44, -0.44], [0, -0.33], [-0.42, -0.42]], 0);
  if (cloth) {
    const wrapped: readonly Dot[] = [[-0.27, -0.7], [0, -0.665], [0.16, -0.69], [0.2, -0.36], [0, -0.28], [-0.27, -0.33]];
    pen.blob(cloth, wrapped);
    pen.clip((c) => traceSmooth(c, wrapped), () => {
      pen.line(trim, 0.03, [-0.4, -0.37], [0.4, -0.35]);
      for (let k = 0; k < 5; k++) pen.facet(trim, [-0.24 + k * 0.1, -0.5], [-0.19 + k * 0.1, -0.57], [-0.14 + k * 0.1, -0.5], [-0.19 + k * 0.1, -0.43]);
    });
  }
  pen.poly(coat, [[0.45, -1.08], [0.46, -1.24], [0.56, -1.12]]);
  pen.limb(coat, [[0.56, -1.01], [0.71, -0.92], [0.87, -0.78]], [0.118, 0.092, 0.08]);
  pen.disc(socks, 0.88, -0.78, 0.065, 0.06, 0.6);
  pen.blob(mane, [[0.18, -0.7], [0.24, -0.92], [0.36, -1.1], [0.5, -1.18], [0.66, -1.12], [0.62, -1.02], [0.5, -1.02], [0.42, -0.88], [0.34, -0.74]]);
  pen.poly(coat, [[0.53, -1.1], [0.57, -1.26], [0.63, -1.1]]);
  const mark = deep(look, coat, 0.8);
  pen.disc(mark, 0.68, -0.97, 0.022, 0.028);
  pen.disc(mark, 0.91, -0.8, 0.013);
  pen.arc(mark, 0.014, 0.84, -0.79, 0.05, 0.5, 1.8);
}

/** Sits, looks at us, does not agree */
function drawCat(pen: Pen, coat: string) {
  const { look } = pen;
  const dark = deep(look, coat, 0.36);
  const belly = light(look, coat, 0.6);
  pen.limb(coat, [[0.2, -0.08], [0.46, -0.06], [0.52, -0.3], [0.42, -0.46]], [0.06, 0.055, 0.05, 0.045]);
  pen.blob(coat, [[-0.13, -0.6], [-0.24, -0.3], [-0.28, -0.05], [0, 0], [0.28, -0.05], [0.24, -0.3], [0.13, -0.6]]);
  pen.disc(belly, 0, -0.26, 0.12, 0.19);
  for (const side of [-1, 1]) {
    pen.ball(coat, side * 0.1, -0.03, 0.08, 0.05);
    pen.line(dark, 0.024, [side * 0.24, -0.24], [side * 0.15, -0.22]);
    pen.line(dark, 0.024, [side * 0.26, -0.15], [side * 0.17, -0.14]);
    pen.poly(coat, [[side * 0.05, -0.92], [side * 0.22, -1.05], [side * 0.24, -0.78]]);
  }
  pen.blob(coat, [[0, -0.95], [-0.22, -0.88], [-0.27, -0.7], [-0.14, -0.56], [0, -0.53], [0.14, -0.56], [0.27, -0.7], [0.22, -0.88]]);
  for (const x of [-0.06, 0, 0.06]) pen.line(dark, 0.024, [x, -0.92], [x * 0.8, -0.84]);
  const mark = deep(look, coat, 0.85);
  for (const side of [-1, 1]) {
    pen.arc(mark, 0.024, side * 0.11, -0.74, 0.045, 0.15, Math.PI - 0.15);
    pen.arc(mark, 0.016, side * 0.03, -0.645, 0.03, 0.2, Math.PI - 0.2);
    for (const k of [0, 1]) pen.line(belly, 0.012, [side * 0.12, -0.67 + k * 0.03], [side * 0.34, -0.7 + k * 0.07]);
  }
  pen.disc(mark, 0, -0.67, 0.024, 0.018);
}

/** Looks to the left */
function drawGoat(pen: Pen, coat: string, horn: string) {
  const { look } = pen;
  for (const [x, tone] of [[-0.16, 0.2], [0.3, 0.2], [-0.24, 0], [0.24, 0]] as const) pen.limb(deep(look, coat, tone), [[x, -0.32], [x, -0.02]], [0.05, 0.034]);
  pen.limb(coat, [[0.36, -0.52], [0.46, -0.6]], [0.05, 0.02]);
  pen.blob(coat, [[-0.3, -0.56], [0, -0.54], [0.3, -0.58], [0.4, -0.44], [0.32, -0.26], [0, -0.22], [-0.26, -0.27], [-0.34, -0.42]]);
  for (let k = 0; k < 5; k++) pen.line(deep(look, coat, 0.2), 0.016, [-0.2 + k * 0.11, -0.3], [-0.21 + k * 0.11, -0.22]);
  pen.limb(coat, [[-0.24, -0.46], [-0.36, -0.68]], [0.12, 0.08]);
  pen.limb(horn, [[-0.34, -0.8], [-0.26, -0.96], [-0.12, -0.96]], [0.035, 0.028, 0.012]);
  pen.limb(coat, [[-0.36, -0.74], [-0.54, -0.62]], [0.09, 0.06]);
  pen.limb(coat, [[-0.3, -0.74], [-0.2, -0.7]], [0.035, 0.015]);
  pen.limb(light(look, coat, 0.5), [[-0.48, -0.56], [-0.46, -0.44]], [0.03, 0.008]);
  pen.disc(deep(look, coat, 0.85), -0.42, -0.74, 0.02);
}

/** A strand over and under itself, along the x axis from 0 */
function knotBand(pen: Pen, length: number, high: number, wood: string, strand: string, kind: number) {
  const { ctx } = pen;
  const under = deep(pen.look, wood, 0.5);
  const h = high * 0.3;
  const part = (trace: (c: Ctx) => void, tone = strand) => {
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    for (const [color, wide] of [[under, high * 0.34], [tone, high * 0.17]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = wide;
      ctx.beginPath();
      trace(ctx);
      ctx.stroke();
    }
  };
  pen.clip((c) => c.rect(0, -high / 2, length, high), () => {
    if (kind === 0) {
      // Two strands that twist, with a seed in every eye
      const step = high * 0.95;
      const count = Math.max(2, Math.round(length / step));
      const wide = length / count;
      const wave = (from: number, to: number, side: number) => (c: Ctx) => {
        for (let k = 0; k <= 10; k++) {
          const t = mix(from, to, k / 10);
          c.lineTo(t * wide, Math.sin(t * Math.PI) * h * side);
        }
      };
      for (let k = 0; k <= count; k++) {
        const side = k % 2 ? 1 : -1;
        part(wave(k - 0.52, k + 0.52, side));
        part(wave(k - 0.52, k + 0.52, -side), light(pen.look, strand, 0.3));
      }
      for (let k = 0; k < count; k++) pen.disc(strand, (k + 0.5) * wide, 0, high * 0.06);
    } else if (kind === 1) {
      // Rings that hold each other
      const count = Math.max(2, Math.round(length / (high * 0.62)));
      const wide = length / count;
      const r = high * 0.34;
      for (let k = 0; k <= count; k++) part((c) => c.arc(k * wide, 0, r, 0, TAU), k % 2 ? light(pen.look, strand, 0.3) : strand);
      for (let k = 0; k <= count; k++) part((c) => c.arc(k * wide, 0, r, 0.3, 1.1), k % 2 ? light(pen.look, strand, 0.3) : strand);
    } else {
      // A tendril with leaves
      const step = high * 1.15;
      const count = Math.max(2, Math.round(length / step));
      const wide = length / count;
      part((c) => {
        for (let k = 0; k <= count * 8; k++) c.lineTo((k / 8) * wide, Math.sin((k / 8) * Math.PI) * h);
      });
      for (let k = 0; k < count; k++) {
        const side = k % 2 ? 1 : -1;
        const x = (k + 0.5) * wide;
        part((c) => c.arc(x, side * h * 0.3, h * 0.62, side > 0 ? -2.6 : -0.5, side > 0 ? 0.5 : 2.6));
        pen.disc(light(pen.look, strand, 0.3), x, side * h * 0.3, high * 0.075);
        for (const s of [-1, 1]) pen.disc(strand, x + s * wide * 0.28, -side * h * 0.95, high * 0.1, high * 0.05, s * side * 0.6);
      }
    }
  });
}

// ── A barn ─────────

interface Barn {
  pen: Pen;
  look: Look;
  wood: string;
  beam: string;
  wall: string;
  hay: string;
  snow: string;
  reds: readonly string[];
  tones: readonly string[];
  /** A palette colour by hue and brightness */
  color: (hue: number, level: number) => string;
  /** Places a gnome when there are enough of them */
  gnome: (n: number, x: number, y: number, size: number, folk: Folk, stance: Stance) => void;
  own: readonly number[];
}

function lamp({ pen, look, beam, color }: Barn, x: number, from: number, y: number) {
  const { ctx } = pen;
  const glow = ctx.createRadialGradient(x, y, 0.02, x, y, 0.42);
  glow.addColorStop(0, withAlpha(color(48, 0.95), 0.75));
  glow.addColorStop(1, withAlpha(color(48, 0.95), 0));
  pen.flat(glow, x - 0.42, Math.max(from, y - 0.42), 0.84, 0.84);
  pen.line(beam, 0.01, [x, from], [x, y - 0.05]);
  pen.box(lerpColor(color(48, 0.95), look.pale, 0.4), x - 0.026, y - 0.034, 0.052, 0.068, 0.01);
  pen.poly(beam, [[x - 0.036, y - 0.034], [x, y - 0.062], [x + 0.036, y - 0.034]]);
  pen.box(beam, x - 0.034, y + 0.03, 0.068, 0.014);
}

function haystack({ pen, look, hay }: Barn, x: number, y: number, w: number, h: number) {
  const heap: Dot[] = [[x - w, y], [x - w * 0.8, y - h * 0.55], [x - w * 0.3, y - h], [x + w * 0.25, y - h * 0.92], [x + w * 0.78, y - h * 0.5], [x + w, y]];
  pen.blob(hay, heap);
  const straw = deep(look, hay, 0.3);
  for (let i = 0; i < 11; i++) {
    const [a, b] = [((i * 0.37) % 1) * 2 - 1, (i * 0.61) % 1];
    const [sx, sy] = [x + a * w * 0.72, y - b * h * (0.8 - Math.abs(a) * 0.4)];
    pen.line(i % 3 ? straw : light(look, hay, 0.5), 0.007, [sx, sy], [sx + 0.05, sy - 0.03 * (i % 2 ? 1 : -1)]);
  }
  for (const s of [-1, 1]) for (const k of [0, 1]) pen.line(hay, 0.012, [x + s * w * 0.8, y - 0.01], [x + s * (w + 0.05 + k * 0.03), y - 0.02 - k * 0.02]);
}

function bowl({ pen, look, color }: Barn, x: number, y: number, r: number, tone: string, full = true) {
  if (full) {
    pen.blob(lerpColor(look.pale, color(40, 0.8), 0.3), [[x - r * 0.92, y - r * 0.45], [x - r * 0.5, y - r * 0.85], [x, y - r * 0.98], [x + r * 0.5, y - r * 0.85], [x + r * 0.92, y - r * 0.45], [x, y - r * 0.3]]);
    pen.disc(color(48, 0.76), x + r * 0.02, y - r * 0.78, r * 0.4, r * 0.16);
    pen.disc(color(48, 0.76), x + r * 0.32, y - r * 0.58, r * 0.09, r * 0.2);
  }
  pen.form(tone, (c) => {
    c.moveTo(x - r, y - r * 0.55);
    c.lineTo(x + r, y - r * 0.55);
    c.bezierCurveTo(x + r * 0.95, y + 0.0, x + r * 0.5, y, x, y);
    c.bezierCurveTo(x - r * 0.5, y, x - r * 0.95, y, x - r, y - r * 0.55);
  });
  for (let k = 0; k < 5; k++) pen.disc(light(look, tone, 0.6), x + (k - 2) * r * 0.36, y - r * 0.33, r * 0.075);
}

const spoon = (color: string, turn: number, long = 0.4) => (pen: Pen) => pen.at(0, 0, 1, (p) => {
  p.limb(color, [[0, 0.1], [0, -long]], [0.022, 0.018]);
  p.ball(color, 0, -long - 0.05, 0.055, 0.075);
}, turn);

const steam = ({ pen, look }: Barn, x: number, y: number, h: number) => {
  for (const k of [-1, 0, 1]) pen.curve(withAlpha(look.pale, 0.6), 0.016, [[x + k * 0.06, y], [x + k * 0.06 + 0.03, y - h * 0.35], [x + k * 0.06 - 0.03, y - h * 0.7], [x + k * 0.07 + 0.01, y - h]]);
};

function stool({ pen, beam, look }: Barn, x: number, h: number, w = 0.1) {
  const tone = light(look, beam, 0.2);
  for (const s of [-1, 1]) pen.line(tone, 0.024, [x + s * w * 0.6, -h], [x + s * w * 0.9, 0]);
  pen.box(tone, x - w, -h - 0.012, w * 2, 0.03, 0.01);
}

/** A bay is 1.06 wide and 0.86 high, with its floor on y = 0 */
const BAYS: readonly ((barn: Barn) => void)[] = [
  // The horse gets its supper and a combed mane
  (barn) => {
    const { pen, look, gnome, tones, color, own, beam } = barn;
    gnome(0, -0.15, -0.37, 0.25, 'youth', { hands: [[-0.1, -0.4], [0.36, -0.5]], feet: [[-0.18, 0.12], [0.2, 0.12]], turn: 1, flop: -0.7, mood: 'shut' });
    pen.at(-0.14, 0, 0.62, (p) => drawHorse(p, pick([color(32, 0.7), color(24, 0.42), look.pale], own[3]), pick([look.pale, lerpColor(look.ink, look.pale, 0.25)], own[4]), tones[0], look.pale), 0, false, 0.024);
    stool(barn, 0.43, 0.13, 0.08);
    gnome(1, 0.43, -0.13, 0.27, 'father', { hands: [[-0.36, -0.7], [0.3, -0.4]], turn: -1, lean: -0.08, flop: 0.8, mood: 'laugh', held: [(p) => {
      for (let k = 0; k < 7; k++) p.line(k % 2 ? barn.hay : light(look, barn.hay, 0.4), 0.05, [0.04, 0.02], [-0.26, -0.18 + k * 0.05]);
    }, null] });
    gnome(2, -0.47, 0, 0.21, 'child', { hands: [[-0.2, -0.3], [0.24, -0.3]], turn: 1, flop: -0.5, held: [null, (p) => {
      p.form(color(205, 0.5), (c) => {
        c.moveTo(-0.14, 0);
        c.lineTo(0.16, 0);
        c.lineTo(0.12, 0.26);
        c.lineTo(-0.1, 0.26);
        c.closePath();
      });
      for (const [x, y] of [[-0.07, -0.03], [0.09, -0.03], [0.01, -0.1]]) p.ball(color(4, 0.46), x, y, 0.06);
    }] });
    pen.box(beam, 0.24, -0.06, 0.12, 0.06, 0.01);
  },
  // A long tail needs two and a ribbon
  (barn) => {
    const { pen, look, gnome, tones, color, own } = barn;
    const mane = pick([look.pale, color(46, 0.78)], own[4]);
    pen.at(-0.04, 0, 0.6, (p) => drawHorse(p, pick([color(20, 0.38), color(30, 0.6), lerpColor(look.ink, look.pale, 0.42)], own[3]), mane, null, look.pale, false), 0, true, 0.024);
    const braid: readonly Dot[] = [[0.22, -0.38], [0.31, -0.42], [0.37, -0.32], [0.38, -0.2]];
    const spots = sampleLimb(braid, [0.04, 0.045, 0.045, 0.034], 3);
    spots.forEach(([x, y, w], i) => pen.ball(i % 2 ? mane : light(look, mane, 0.35), x, y, w * 1.1, w * 0.72, i % 2 ? 0.7 : -0.3));
    const ribbon = barn.reds[1];
    for (const s of [-1, 1]) pen.poly(ribbon, [[0.38, -0.17], [0.38 + s * 0.06, -0.21], [0.38 + s * 0.06, -0.13]]);
    gnome(0, 0.45, 0, 0.29, 'mother', { hands: [[-0.2, -0.72], [0.02, -0.5]], turn: -1, flop: 0.6 });
    gnome(1, 0.2, 0, 0.2, 'child', { hands: [[-0.2, -0.36], [0.5, -0.78]], turn: 1, lean: 0.06, flop: -0.6, mood: 'open' });
    gnome(2, 0.0, -0.375, 0.24, 'grandfather', { hands: [[-0.3, -0.5], [0.16, -0.34]], feet: [[-0.2, 0.1], [0.16, 0.12]], turn: -1, flop: 0.9, mood: 'shut', held: [(p) => p.box(tones[1], -0.12, -0.04, 0.2, 0.08, 0.03), null] });
    pen.at(-0.44, 0, 1, () => bowl(barn, -0.42, 0, 0.075, tones[2]));
  },
  // The butter lake is for everybody
  (barn) => {
    const { pen, look, gnome, tones, beam, own } = barn;
    const board = light(look, beam, 0.3);
    gnome(0, -0.38, -0.12, 0.29, 'grandfather', { hands: [[-0.16, -0.36], [0.42, -0.5]], half: true, turn: 1, flop: -0.6, held: [null, spoon(board, 0.9)] });
    gnome(1, 0.39, -0.12, 0.28, 'mother', { hands: [[-0.42, -0.56], [0.16, -0.34]], half: true, turn: -1, flop: 0.6, mood: 'laugh', held: [spoon(board, -0.8), null] });
    gnome(2, 0.02, -0.24, 0.25, 'father', { hands: [[-0.28, -0.8], [0.28, -0.8]], half: true, flop: own[5] < 0.5 ? -0.8 : 0.8, mood: 'open', held: [spoon(board, -0.3), null] });
    steam(barn, 0.14, -0.5, 0.2);
    bowl(barn, 0.02, -0.23, 0.2, tones[0]);
    for (const x of [-0.34, 0.36]) bowl(barn, x, -0.23, 0.06, tones[1]);
    for (const s of [-1, 1]) pen.poly(beam, [[s * 0.4, -0.2], [s * 0.44, -0.2], [s * 0.48, 0], [s * 0.42, 0]]);
    pen.box(board, -0.51, -0.23, 1.02, 0.045, 0.01);
    gnome(3, -0.14, 0, 0.2, 'child', { hands: [[-0.2, -0.9], [0.22, -0.96]], turn: 0.4, flop: 0.7, mood: 'laugh' });
    gnome(4, 0.2, 0, 0.21, 'youth', { hands: [[-0.2, -0.3], [0.2, -0.3]], turn: -0.6, flop: -0.6, mood: 'sleep', held: [null, spoon(board, 0.2, 0.3)] });
  },
  // More porridge
  (barn) => {
    const { pen, look, gnome, beam, color } = barn;
    const iron = lerpColor(look.ink, look.pale, 0.24);
    pen.line(iron, 0.014, [0, -0.86], [0, -0.52]);
    for (const [s, h] of [[0.11, 0.2], [0.07, 0.15], [0.035, 0.08]] as const) pen.blob([color(14, 0.5), color(34, 0.66), color(48, 0.86)][s > 0.1 ? 0 : s > 0.05 ? 1 : 2], [[-s, 0], [-s * 0.8, -h * 0.5], [-s * 0.3, -h * 0.55], [0, -h], [s * 0.4, -h * 0.6], [s, -h * 0.5], [s, 0]], 0);
    for (const s of [-1, 1]) pen.limb(beam, [[s * 0.14, -0.015], [-s * 0.08, -0.05]], [0.022, 0.022]);
    pen.arc(iron, 0.016, 0, -0.36, 0.16, Math.PI, TAU);
    pen.blob(lerpColor(look.pale, color(40, 0.8), 0.3), [[-0.15, -0.36], [-0.08, -0.42], [0.06, -0.41], [0.15, -0.36], [0, -0.33]]);
    pen.disc(color(48, 0.76), 0, -0.392, 0.06, 0.016);
    pen.blob(iron, [[-0.18, -0.37], [0.18, -0.37], [0.2, -0.26], [0.12, -0.14], [-0.12, -0.14], [-0.2, -0.26]]);
    steam(barn, 0, -0.45, 0.28);
    stool(barn, -0.33, 0.13);
    gnome(0, -0.33, -0.13, 0.29, 'grandmother', { hands: [[0.28, -0.62], [0.52, -0.72]], turn: 1, lean: 0.06, flop: -0.7, held: [null, (p) => p.limb(light(look, beam, 0.35), [[-0.16, -0.24], [0.24, 0.18]], [0.024, 0.024])] });
    gnome(1, 0.38, 0, 0.29, 'father', { hands: [[-0.2, -0.36], [0.16, -0.36]], turn: -1, flop: 0.7, mood: 'shut', held: [(p) => {
      for (const [y, tone] of [[-0.02, 0.1], [-0.11, 0.3], [-0.2, 0.2]] as const) p.limb(light(look, beam, tone), [[-0.12, y], [0.44, y]], [0.045, 0.045]);
    }, null] });
    gnome(2, 0.17, 0, 0.19, 'child', { hands: [[-0.2, -0.76], [0.2, -0.3]], turn: -1, flop: 0.5, mood: 'open' });
  },
  // The cat has eaten first
  (barn) => {
    const { pen, look, gnome, beam, tones, color, own } = barn;
    pen.box(beam, 0.0, -0.13, 0.46, 0.13, 0.015);
    pen.line(deep(look, beam, 0.4), 0.01, [0.02, -0.065], [0.44, -0.065]);
    pen.at(0.26, -0.13, 0.5, (p) => drawCat(p, pick([color(28, 0.62), lerpColor(look.ink, look.pale, 0.55), look.pale], own[6])), 0, false, 0.028);
    bowl(barn, 0.07, -0.13, 0.075, tones[1], false);
    gnome(0, -0.27, 0, 0.31, 'grandfather', { hands: [[-0.3, -0.36], [0.46, -0.72]], turn: 1, lean: 0.12, flop: -1, mood: 'open', held: [null, spoon(light(look, beam, 0.35), 0.5, 0.3)] });
    gnome(1, -0.47, 0, 0.21, 'child', { hands: [[-0.1, -0.62], [0.12, -0.62]], turn: 1, flop: -0.6, mood: 'laugh' });
    // A mouse keeps out of it
    pen.at(-0.06, 0, 0.09, (p) => {
      p.limb(lerpColor(look.ink, look.pale, 0.6), [[-0.5, -0.1], [-0.9, -0.05], [-1.1, -0.4]], [0.08, 0.06, 0.04]);
      p.blob(lerpColor(look.ink, look.pale, 0.6), [[-0.5, 0], [-0.4, -0.5], [0.1, -0.6], [0.6, -0.2], [0.4, 0]]);
      p.ball(lerpColor(look.ink, look.pale, 0.75), 0, -0.66, 0.2);
      p.disc(look.ink, 0.36, -0.3, 0.07);
    }, 0, false, 0.1);
  },
  // Somebody's hat is the goat's salad
  (barn) => {
    const { pen, look, gnome, color, hay } = barn;
    pen.at(0.24, 0, 0.62, (p) => drawGoat(p, light(look, color(36, 0.7), 0.6), lerpColor(look.ink, look.pale, 0.4)), 0, false, 0.024);
    gnome(0, -0.26, 0, 0.3, 'father', { hands: [[-0.34, -0.86], [0.3, -0.9]], turn: -0.6, lean: -0.1, mood: 'open', hatWay: [[0, -0.12], [0.16, -0.3], [0.44, -0.5], [0.76, -0.54]] });
    gnome(1, -0.45, 0, 0.22, 'grandmother', { hands: [[-0.24, -0.3], [0.32, -0.5]], turn: 1, lean: -0.1, flop: -0.8, mood: 'laugh' });
    gnome(2, 0.27, -0.31, 0.21, 'child', { hands: [[-0.3, -0.76], [0.26, -0.84]], feet: [[-0.2, 0.14], [0.2, 0.14]], turn: -1, flop: 0.6, mood: 'laugh' });
    for (let k = 0; k < 6; k++) pen.line(hay, 0.012, [0.3 + k * 0.03, -0.005], [0.26 + k * 0.045, -0.05]);
  },
  // Once a year, whether needed or not
  (barn) => {
    const { pen, look, gnome, color, wood, tones, reds, beam } = barn;
    pen.curve(beam, 0.01, [[-0.52, -0.74], [0, -0.68], [0.52, -0.74]]);
    for (let k = 0; k < 6; k++) {
      const x = -0.44 + k * 0.175;
      const tone = k % 2 ? tones[k % tones.length] : reds[k % reds.length];
      const y = -0.69 - Math.abs(x) * 0.06;
      pen.limb(tone, [[x, y], [x, y + 0.08], [x + 0.045, y + 0.105]], [0.022, 0.022, 0.018]);
      pen.line(look.pale, 0.014, [x - 0.02, y + 0.035], [x + 0.02, y + 0.035]);
    }
    gnome(0, -0.08, -0.12, 0.31, 'grandfather', { hands: [[-0.34, -0.62], [0.36, -0.88]], half: true, turn: 0.4, flop: 0.7, mood: 'shut', held: [null, (p) => {
      p.limb(light(look, beam, 0.4), [[0, 0.06], [0.1, -0.3]], [0.022, 0.022]);
      p.ball(look.pale, 0.12, -0.34, 0.07, 0.1, 0.3);
    }] });
    const tub: readonly Dot[] = [[-0.34, -0.26], [0.18, -0.26], [0.14, 0], [-0.3, 0]];
    for (const [x, r] of [[-0.3, 0.05], [-0.2, 0.065], [-0.08, 0.075], [0.04, 0.065], [0.14, 0.05]]) pen.ball(light(look, color(205, 0.8), 0.6), x, -0.27, r);
    pen.poly(light(look, wood, 0.25), tub);
    for (let k = 1; k < 5; k++) pen.line(deep(look, wood, 0.2), 0.008, [-0.34 + k * 0.104, -0.25], [-0.3 + k * 0.088, -0.01]);
    for (const y of [-0.2, -0.07]) pen.line(lerpColor(look.ink, look.pale, 0.4), 0.018, [-0.33 - y * 0.03, y], [0.17 + y * 0.03, y]);
    gnome(1, 0.37, 0, 0.29, 'mother', { hands: [[-0.42, -0.86], [0.1, -0.7]], turn: -1, lean: -0.05, flop: 0.7, held: [(p) => {
      p.at(0, 0, 1, (jug) => {
        jug.blob(color(205, 0.5), [[-0.1, -0.14], [0.1, -0.14], [0.13, 0.08], [0, 0.14], [-0.13, 0.08]]);
        jug.arc(color(205, 0.5), 0.035, 0.14, -0.02, 0.07, -1.4, 1.4);
      }, -1);
      p.limb(color(200, 0.8), [[-0.16, 0], [-0.24, 0.12], [-0.25, 0.3]], [0.035, 0.03, 0.02], 0);
    }, null] });
    gnome(2, -0.45, 0, 0.2, 'child', { hands: [[-0.1, -0.68], [0.36, -0.6]], turn: 1, flop: -0.5, mood: 'laugh' });
  },
];

/** The loft is a triangle, 1 high in the middle and nothing at 1.17 */
const LOFTS: readonly ((barn: Barn) => void)[] = [
  // Clogs are the best beds
  (barn) => {
    const { pen, look, gnome, tones, reds, color } = barn;
    const folks: readonly Folk[] = ['father', 'grandmother', 'child'];
    [[-0.6, 0.42], [0.05, 0.6], [0.68, 0.4]].forEach(([x, size], i) => {
      pen.at(x, 0, size, (p) => {
        const clog = pick([color(40, 0.66), color(20, 0.44), color(205, 0.46)], ((i * 0.34 + barn.own[7]) % 1));
        p.limb(clog, [[-0.24, -0.2], [0.24, -0.16]], [0.05, 0.05]);
        gnome(i, -0.22, 0.02, 0.5, folks[i], { hands: [[-0.1, -0.4], [0.2, -0.4]], half: true, turn: 0.4, mood: 'sleep', flop: i === 1 ? -1.3 : -1, lean: -0.12 });
        p.blob(tones[(i + 1) % tones.length], [[-0.38, -0.28], [-0.2, -0.36], [0.04, -0.34], [0.12, -0.2], [-0.1, -0.12], [-0.36, -0.14]]);
        p.form(clog, (c) => {
          c.moveTo(-0.42, -0.27);
          c.quadraticCurveTo(-0.46, 0, -0.34, 0);
          c.lineTo(0.3, 0);
          c.bezierCurveTo(0.5, -0.02, 0.56, -0.2, 0.62, -0.36);
          c.bezierCurveTo(0.5, -0.26, 0.36, -0.34, 0.18, -0.34);
          c.bezierCurveTo(0.06, -0.34, 0.04, -0.2, -0.06, -0.17);
          c.bezierCurveTo(-0.2, -0.15, -0.36, -0.18, -0.42, -0.27);
        });
        for (let k = 0; k < 5; k++) p.disc(light(look, clog, 0.75), ...polar(0.055, (k / 5) * TAU, 0.24, -0.18), 0.036);
        p.disc(reds[0], 0.24, -0.18, 0.03);
      }, 0, false, 0.026);
    });
  },
  // Hay is for flying into
  (barn) => {
    const { pen, look, gnome, beam } = barn;
    gnome(0, 0.0, -0.34, 0.24, 'youth', { hands: [[-0.36, -0.86], [0.36, -0.86]], feet: [[-0.24, 0.02], [0.26, -0.04]], lean: 0.24, flop: -1, mood: 'laugh' });
    haystack(barn, 0.42, 0, 0.44, 0.34);
    // Somebody is already in it
    for (const [s, tone] of [[-1, 0], [1, 1]] as const) {
      pen.limb(barn.tones[tone % barn.tones.length], [[0.46 + s * 0.035, -0.28], [0.46 + s * 0.05, -0.4]], [0.02, 0.018]);
      pen.blob(deep(look, beam, 0.2), [[0.46 + s * 0.05 - 0.025, -0.4], [0.46 + s * 0.05 + 0.03, -0.4], [0.46 + s * 0.05 + s * 0.06, -0.45], [0.46 + s * 0.05, -0.44]]);
    }
    haystack(barn, 0.5, 0, 0.3, 0.27);
    gnome(1, -0.36, 0, 0.29, 'father', { hands: [[-0.06, -0.4], [0.3, -0.56]], turn: 1, flop: -0.5, held: [null, (p) => {
      p.limb(light(look, beam, 0.35), [[-0.42, 0.24], [0.42, -0.22]], [0.02, 0.02]);
      for (const k of [-1, 0, 1]) p.line(light(look, beam, 0.35), 0.03, [0.4, -0.2], [0.56 + k * 0.03, -0.28 + k * 0.07]);
      p.disc(barn.hay, 0.58, -0.32, 0.13, 0.09, -0.5);
    }] });
    gnome(2, -0.72, 0, 0.2, 'child', { hands: [[-0.26, -0.5], [0.28, -0.7]], turn: 1, flop: -0.7, mood: 'open' });
  },
  // The fiddle for the ones who can't sleep
  (barn) => {
    const { pen, look, gnome, beam, color } = barn;
    pen.box(light(look, beam, 0.25), -0.66, -0.14, 0.2, 0.14, 0.03);
    for (const y of [-0.11, -0.04]) pen.line(lerpColor(look.ink, look.pale, 0.35), 0.012, [-0.66, y], [-0.46, y]);
    gnome(0, -0.55, -0.12, 0.25, 'grandfather', { hands: [[0.12, -0.36], [0.4, -0.6]], feet: [[-0.06, 0.24], [0.16, 0.24]], turn: 0.7, flop: -1.1, mood: 'shut', held: [(p) => {
      p.at(0.05, -0.14, 1, (fiddle) => {
        fiddle.limb(deep(look, color(20, 0.4), 0.3), [[0.1, 0], [0.38, 0]], [0.02, 0.02]);
        fiddle.blob(color(20, 0.44), [[-0.16, 0], [-0.12, -0.09], [0, -0.06], [0.1, -0.08], [0.14, 0], [0.1, 0.08], [0, 0.06], [-0.12, 0.09]]);
      }, -0.5);
    }, (p) => p.line(look.pale, 0.02, [0.1, 0.12], [-0.36, -0.24])] });
    gnome(1, -0.1, -0.02, 0.29, 'mother', { hands: [[-0.36, -0.76], [0.38, -0.66]], feet: [[-0.14, -0.04], [0.24, -0.16]], turn: 1, lean: -0.1, flop: -0.8, mood: 'laugh' });
    gnome(2, 0.21, 0, 0.29, 'father', { hands: [[-0.42, -0.62], [0.36, -0.74]], feet: [[-0.22, -0.16], [0.12, -0.04]], turn: -1, lean: 0.1, flop: 0.8, mood: 'laugh' });
    gnome(3, 0.6, 0, 0.2, 'child', { hands: [[-0.1, -0.58], [0.1, -0.62]], turn: -1, flop: 0.6, mood: 'laugh' });
    haystack(barn, 0.88, 0, 0.17, 0.12);
  },
  // One scarf for the whole family
  (barn) => {
    const { pen, look, gnome, beam, tones, color, reds, own } = barn;
    const chair = light(look, beam, 0.22);
    pen.arc(chair, 0.026, -0.04, -0.36, 0.36, 0.9, 2.2);
    pen.limb(chair, [[-0.2, -0.05], [-0.24, -0.42]], [0.016, 0.016]);
    pen.box(chair, -0.2, -0.15, 0.26, 0.03, 0.01);
    gnome(0, -0.06, -0.14, 0.29, 'grandmother', { hands: [[0.06, -0.38], [0.26, -0.4]], feet: [[0.1, 0.18], [0.28, 0.2]], turn: 1, flop: -0.8, mood: 'smile' });
    gnome(1, 0.43, 0, 0.25, 'youth', { hands: [[-0.24, -0.36], [0.22, -0.36]], turn: -1, flop: 0.6, mood: 'shut' });
    gnome(2, 0.68, 0, 0.19, 'child', { hands: [[-0.2, -0.36], [0.22, -0.36]], turn: -0.6, flop: 0.6 });
    gnome(3, -0.5, 0, 0.26, 'father', { hands: [[-0.2, -0.36], [0.24, -0.36]], turn: 1, flop: -0.7, mood: 'sleep' });
    const way: readonly Dot[] = [[0.0, -0.24], [0.14, -0.2], [0.27, -0.06], [0.42, -0.12], [0.56, -0.06], [0.68, -0.08], [0.8, -0.03]];
    const back: readonly Dot[] = [[-0.02, -0.23], [-0.2, -0.05], [-0.34, -0.04], [-0.5, -0.13], [-0.61, -0.06], [-0.7, -0.03]];
    for (const line of [back, way]) {
      const spots = sampleLimb(line, line.map(() => 0.034), 4);
      pen.limb(tones[0], line, line.map(() => 0.034));
      spots.forEach(([x, y], i) => {
        if (i % 4 < 2 && i < spots.length - 1) pen.line(i % 8 < 4 ? look.pale : reds[1], 0.05, [x, y], [spots[i + 1][0], spots[i + 1][1]]);
      });
    }
    for (const s of [-1, 1]) pen.line(look.pale, 0.012, [s * 0.03 + 0.0, -0.22], [s * 0.05 + 0.05, -0.31]);
    pen.at(0.27, 0, 0.2, (p) => {
      p.ball(reds[0], 0, -0.2, 0.2);
      for (const k of [-1, 0, 1]) p.arc(light(look, reds[0], 0.5), 0.03, k * 0.1, -0.2, 0.17, -1.2, 1);
    }, 0, false, 0.06);
    if (own[8] < 0.6) pen.at(-0.86, 0, 0.2, (p) => drawCat(p, color(28, 0.62)), 0, false, 0.05);
  },
];

/** Inner half width 1.17, the loft floor at -0.94, the ridge at -2.02 */
function drawBarn(barn: Barn, bays: readonly [number, number], loft: number, knot: number, snowDeep: number, laneRolls: readonly number[], warm: string) {
  const { pen, look, wood, beam, wall, snow, color, gnome } = barn;
  const { ctx } = pen;
  const [half, eave, ridge] = [1.17, -0.94, -2.02];
  const slope = Math.atan2(eave - ridge, half);
  const roofLong = half / Math.cos(slope) + 0.22;
  // The room, cut open
  const room: readonly Dot[] = [[-half, 0], [-half, eave], [0, ridge], [half, eave], [half, 0]];
  pen.poly(wall, room, 0);
  pen.clip((c) => {
    for (const spot of room) c.lineTo(...spot);
  }, () => {
    for (let k = 0; k < 18; k++) pen.line(deep(look, wall, 0.17), 0.012, [-half + (k + 0.5) * (half / 8.5), 0], [-half + (k + 0.5) * (half / 8.5), -2.1]);
    const heat = ctx.createLinearGradient(0, ridge, 0, 0);
    heat.addColorStop(0, withAlpha(beam, 0.5));
    heat.addColorStop(0.5, withAlpha(beam, 0));
    heat.addColorStop(0.53, withAlpha(beam, 0.42));
    heat.addColorStop(0.8, withAlpha(beam, 0.04));
    pen.flat(heat, -half, ridge, half * 2, -ridge);
    // A round window with the night in it
    pen.ball(color(222, look.night ? 0.24 : 0.34), 0, -1.66, 0.085, 0.085, 0, 0.03);
    pen.line(beam, 0.016, [0, -1.74], [0, -1.58]);
    pen.line(beam, 0.016, [-0.08, -1.66], [0.08, -1.66]);
  });
  pen.flat(lerpColor(wall, beam, 0.45), -half, -0.05, half * 2, 0.05);
  lamp(barn, -0.3, -0.9, -0.77);
  lamp(barn, 0.33, -0.9, -0.77);
  bays.forEach((n, i) => pen.at(i ? 0.62 : -0.62, 0, 1, () => BAYS[n]({ ...barn, gnome: (k, ...rest) => gnome(k + i * 5, ...rest) })));
  // The ladder and somebody with a bowl
  for (const s of [-1, 1]) pen.line(light(look, beam, 0.3), 0.026, [s * 0.075, 0], [s * 0.06, -1.06]);
  for (let k = 0; k < 9; k++) pen.line(light(look, beam, 0.3), 0.02, [-0.07, -0.06 - k * 0.115], [0.07, -0.06 - k * 0.115]);
  // The loft
  pen.at(0, eave - 0.08, 1, () => {
    lamp(barn, 0.3, -0.72, -0.56);
    haystack(barn, -0.98, 0, 0.13, 0.1);
    haystack(barn, 1.0, 0, 0.12, 0.08);
    LOFTS[loft]({ ...barn, gnome: (k, ...rest) => gnome(k + 10, ...rest) });
  });
  gnome(15, 0, -0.34 - laneRolls[0] * 0.12, 0.25, pick(['mother', 'youth', 'father'], laneRolls[1]), { hands: [[-0.26, -0.84], [0.26, -0.72]], feet: [[-0.14, -0.02], [0.16, -0.16]], flop: laneRolls[2] < 0.5 ? -0.8 : 0.8, turn: laneRolls[2] < 0.5 ? 0.8 : -0.8, held: [null, (p) => {
    p.form(barn.tones[1], (c) => {
      c.moveTo(-0.15, -0.12);
      c.lineTo(0.15, -0.12);
      c.quadraticCurveTo(0.1, 0.02, 0, 0.02);
      c.quadraticCurveTo(-0.1, 0.02, -0.15, -0.12);
    });
  }] });
  // Beams with carved bands
  const strand = lerpColor(warm, look.pale, 0.35);
  for (const s of [-1, 1]) {
    pen.box(wood, s * half - 0.05, eave, 0.1, -eave, 0.01);
    pen.at(s * half, eave + 0.1, 1, (p) => knotBand(p, 0.8, 0.085, wood, strand, (knot + 1) % 3), Math.PI / 2);
  }
  pen.box(wood, -half - 0.09, eave - 0.08, half * 2 + 0.18, 0.13, 0.015);
  pen.at(-half - 0.06, eave - 0.015, 1, (p) => knotBand(p, half * 2 + 0.12, 0.11, wood, strand, knot));
  // The roof
  for (const s of [-1, 1]) pen.at(0, ridge - 0.02, 1, (p) => {
    const deepSnow = 0.09 + snowDeep * 0.1;
    // Snow lies on top, thick at the eave
    const cap: Dot[] = [[-0.06, -0.05], [-0.02, -0.12 - deepSnow * 0.4]];
    for (let k = 1; k <= 7; k++) cap.push([(k / 7) * roofLong, -0.09 - deepSnow * (0.7 + 0.3 * Math.sin(k * 2.1 + laneRolls[3] * 9 + s))]);
    cap.push([roofLong + 0.07, -0.1], [roofLong + 0.06, -0.01], [roofLong - 0.05, -0.03]);
    p.blob(snow, cap);
    p.box(wood, -0.03, -0.075, roofLong + 0.03, 0.15, 0.015);
    p.at(0.04, 0, 1, (q) => knotBand(q, roofLong - 0.1, 0.12, wood, strand, (knot + 2) % 3));
    for (let k = 0; k < 9; k++) {
      const x = 0.24 + k * 0.145;
      p.at(x, 0.07, 1, (q) => q.poly(light(look, snow, 0.5), [[-0.014, 0], [0.014, 0], [0.004, (0.03 + ((k * 0.37 + laneRolls[4]) % 1) * 0.08) * (0.4 + snowDeep)]], 0.004), -slope);
    }
  }, s * slope, s < 0);
  // Two wooden horse heads on the ridge
  for (const s of [-1, 1]) pen.at(0, ridge - 0.02, 1, (p) => {
    p.limb(wood, [[-0.1, 0.09], [0.08, -0.12], [0.12, -0.27]], [0.04, 0.04, 0.034]);
    p.limb(wood, [[0.115, -0.28], [0.2, -0.25]], [0.036, 0.024]);
    p.poly(wood, [[0.08, -0.29], [0.09, -0.36], [0.13, -0.31]]);
    p.disc(strand, 0.14, -0.285, 0.01);
    p.curve(strand, 0.012, [[0.02, -0.03], [0.07, -0.11], [0.09, -0.22]]);
  }, 0, s < 0);
  pen.disc(strand, 0, ridge + 0.0, 0.03);
}

// scheme-mode: semantic — bg decides how deep the night is, foregrounds give hats, coats and barns
export const gnomePorridgeBarns: PatternGenerator = {
  name: 'gnome-porridge-barns',
  displayName: 'Gnome Porridge Barns',
  description:
    'Winter night in old wooden barns: gnomes with long hats feed the horses, braid the tails, eat porridge with a lake of butter, sleep in clogs and argue with the cat, under carved beams and snow on the roof.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const barnSize = getParam(options, paramDefs, 'barnSize');
    const gnomes = getParam(options, paramDefs, 'gnomes');
    const snowfall = getParam(options, paramDefs, 'snowfall');

    const look = lookOf(bg, fgColors);
    const { pale, ink, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.37, 84);
    const [slideX, slideY, firstBay, firstLoft, firstKnot, bayStep, windA] = rolls(forkRand(rand), 7);
    const barnAt = forkPlaces(rand);
    const castAt = forkPlaces(rand);
    const treeAt = forkPlaces(rand);
    const flakeAt = forkPlaces(rand);

    const color = (hue: number, level: number) => (single ? toned(look, brights[0], level) : near(look, hue, level));
    const blue = (level: number) => (single ? toned(look, brights[0], level) : lerpColor(vivid(look, 224, level * 100), bg, 0.08));
    const sky = blue(night ? 0.16 : 0.3);
    const snow = lerpColor(pale, blue(0.7), night ? 0.16 : 0.05);
    const wall = single ? toned(look, brights[0], night ? 0.6 : 0.62) : lerpColor(vivid(look, 36, night ? 50 : 60), color(40, 0.8), 0.25);
    const beam = single ? toned(look, brights[0], 0.16) : lerpColor(color(24, 0.24), ink, 0.12);
    const hay = color(48, night ? 0.74 : 0.8);
    const warm = color(42, 0.7);
    const tones = single ? [0.3, 0.8, 0.5].map((level) => toned(look, brights[0], level)) : [color(210, 0.42), color(150, 0.42), color(290, 0.42)];
    const reds = single ? [0.08, 0.36, 0.92].map((level) => toned(look, brights[0], level)) : [color(2, 0.44), color(8, 0.5), color(355, 0.38)];
    const woods = single ? [0.22, 0.3, 0.26].map((level) => toned(look, brights[0], level)) : [color(6, 0.33), color(26, 0.32), color(205, 0.32)];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.013);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [3.24, 2.6];
    const [offX, offY] = [(slideX - 0.5) * across, 1.04 + (slideY - 0.5) * 0.36];
    const drift = (x: number, k: number) => Math.sin(x * 0.8 + windA * 9 + k * 2.3) * 0.07 + Math.sin(x * 1.9 + k * 4) * 0.03;
    const strip = (tone: string | CanvasGradient, top: (x: number) => number, low: (x: number) => number, rim = 0) => pen.form(tone, (c) => {
      const steps = Math.ceil(halfX * 2 * 5) + 4;
      const x = (i: number) => -halfX - 0.2 + i * 0.2;
      for (let i = 0; i <= steps; i++) c.lineTo(x(i), top(x(i)));
      for (let i = steps; i >= 0; i--) c.lineTo(x(i), low(x(i)));
      c.closePath();
    }, rim);
    const tree = (x: number, y: number, size: number, roll: number) => pen.at(x, y, size, (p) => {
      const green = lerpColor(color(165, night ? 0.22 : 0.3), sky, 0.25);
      p.box(beam, -0.04, -0.14, 0.08, 0.16);
      for (let k = 0; k < 4; k++) {
        const [w, top] = [0.36 - k * 0.07, -0.42 - k * 0.24];
        p.blob(green, [[-w, top + 0.3], [-w * 0.4, top + 0.08], [0, top - 0.06], [w * 0.4, top + 0.08], [w, top + 0.3], [w * 0.4, top + 0.27], [0, top + 0.32], [-w * 0.4, top + 0.27]]);
        p.blob(snow, [[-w * 0.86, top + 0.24], [-w * 0.36, top + 0.05], [0, top - 0.07], [w * 0.3, top + 0.04], [w * 0.5, top + 0.16], [w * 0.1, top + 0.12], [-w * 0.3, top + 0.2]], 0);
      }
    }, (roll - 0.5) * 0.06, roll > 0.5, 0.022);

    const place = (p: Pen, row: number, col: number): Barn['gnome'] => (n, gx, gy, size, folk, stance) => {
      const cast = rolls(castAt(row, col, n), 9);
      // Whoever a scene cannot do without leaves last
      if (cast[0] * (n % 5 === 0 ? 0.6 : 1) > gnomes + 0.04) return;
      const skin = pick(look.skins, cast[1]);
      const old = folk === 'grandfather' || folk === 'grandmother';
      const hat = cast[2] < 0.62 ? pick(reds, cast[3]) : pick(tones, cast[3]);
      const coat = distinct(hat, [pick([...tones, ...reds, color(40, 0.7)], cast[4]), ...tones, pale], 90);
      p.at(gx, gy, size * 1.13, (q) => drawGnome(q, {
        folk,
        skin,
        hair: old ? lerpColor(pale, skin, 0.06) : distinct(skin, [pick(look.hairs, cast[5]), ...look.hairs], 60),
        coat,
        low: distinct(coat, [pick([ink, ...tones], cast[6]), beam], 60),
        trim: distinct(coat, [pick([pale, warm, reds[1]], cast[7]), pale, ink], 85),
        boots: beam,
        hat,
      }, stance), 0, false, 0.036);
    };

    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 1];
    for (let row = firstRow; row <= lastRow; row++) {
      const y0 = offY + row * down;
      const top = y0 - down + 0.3;
      if (top - 0.5 > halfY || y0 + 0.7 < -halfY) continue;
      const shift = offX + wrap(row, 2) * across * 0.5;
      const [from, to] = [Math.floor((-halfX - shift) / across) - 1, Math.ceil((halfX - shift) / across) + 1];
      // A valley of night between two hills of snow
      const air = ctx.createLinearGradient(0, top, 0, y0);
      air.addColorStop(0, sky);
      air.addColorStop(1, blue(night ? 0.34 : 0.52));
      pen.flat(air, -halfX - 0.1, top - 0.06, halfX * 2 + 0.2, y0 - top + 0.2);
      // The snow of the row behind ends in a thick soft edge
      const lip = (x: number) => top + 0.03 + drift(x * 1.7, row + 11) * 0.7;
      strip(lerpColor(snow, blue(0.44), 0.5), () => top - 0.07, (x) => lip(x) + 0.055);
      strip(snow, () => top - 0.08, lip);
      for (let col = from * 12; col <= to * 12; col++) {
        const [a, b, c] = rolls(treeAt(row, col, 1), 3);
        pen.disc(withAlpha(pale, 0.8), shift + (col + a) * (across / 12), top + 0.2 + b * 1.2, 0.006 + c * 0.01);
      }
      strip(lerpColor(snow, blue(0.44), 0.62), (x) => y0 - 0.5 + drift(x * 1.3, row + 3) * 1.6, () => y0);
      for (let col = from * 7; col <= to * 7; col++) {
        const [a, b, c] = rolls(treeAt(row, col), 3);
        const x = shift + (col + 0.2 + a * 0.6) * (across / 7);
        tree(x, y0 - 0.3 + drift(x * 1.3, row + 3), 0.62 + b * 0.34, c);
      }
      strip(snow, (x) => y0 - 0.06 + drift(x, row) * 0.5, () => y0 + 0.8);
      for (let col = from; col <= to; col++) {
        const own = rolls(barnAt(row, col), 14);
        const x = shift + col * across;
        const index = col * 2 + row * 3;
        const stride = pick([1, 2, 3], bayStep);
        const bay = (k: number) => wrap((index + k) * stride + Math.floor(firstBay * BAYS.length), BAYS.length);
        const wood = woods[wrap(col + row * 2, woods.length)];
        pen.at(x, y0, barnSize, (p) => {
          pen.disc(withAlpha(blue(0.4), 0.3), x, y0 + 0.02, 1.5 * barnSize, 0.09);
          const barn: Barn = { pen: p, look, wood, beam, wall, hay, snow, reds, tones, color, own, gnome: place(p, row, col) };
          drawBarn(barn, [bay(0), bay(1)], wrap(col + row * 2 + Math.floor(firstLoft * LOFTS.length), LOFTS.length), wrap(col + row + Math.floor(firstKnot * 3), 3), snowfall, own.slice(9), warm);
        });
        // Snow against the wall, and the ones who are still outside
        const door = barnSize * 1.17;
        for (const s of [-1, 1]) pen.blob(snow, [[x + s * (door - 0.16), y0 + 0.05], [x + s * (door + 0.02), y0 - 0.06 - snowfall * 0.1], [x + s * (door + 0.2), y0 - 0.02], [x + s * (door + 0.36), y0 + 0.07]], 0);
      }
      for (let col = from; col <= to; col++) {
        const own = rolls(barnAt(row, col, 1), 3);
        const x = shift + col * across;
        for (let k = 0; k < 7; k++) pen.disc(withAlpha(blue(0.5), 0.28), x + across * (0.2 + k * 0.09), y0 + 0.2 + (k % 2) * 0.03 + own[2] * 0.02, 0.022, 0.011, -0.2);
        const outside = place(pen, row, col);
        const yard = x + across / 2;
        if (own[0] < 0.5) {
          pen.limb(beam, [[yard - 0.26, y0 + 0.1], [yard + 0.1, y0 + 0.1], [yard + 0.16, y0 + 0.03]], [0.014, 0.014, 0.012]);
          for (const [lx, ly, tone] of [[-0.17, 0.03, 0.2], [-0.07, 0.03, 0.35], [0.03, 0.03, 0.25], [-0.12, -0.05, 0.3], [-0.02, -0.05, 0.15]]) {
            pen.ball(light(look, beam, tone), yard + lx, y0 + ly, 0.045);
            pen.disc(light(look, beam, tone + 0.35), yard + lx, y0 + ly, 0.024);
          }
          outside(16, yard + 0.3, y0 + 0.13, 0.29, 'father', { hands: [[-0.4, -0.3], [-0.1, -0.36]], feet: [[-0.2, -0.04], [0.16, -0.05]], turn: 1, lean: 0.16, flop: -1.1 });
        } else {
          outside(16, yard - 0.12, y0 + 0.13, 0.29, 'youth', { hands: [[0.06, -0.42], [0.32, -0.26]], turn: 1, lean: 0.1, flop: -1, mood: 'laugh', held: [null, (p) => {
            p.limb(light(look, beam, 0.35), [[-0.38, -0.24], [0.24, 0.16]], [0.024, 0.024]);
            p.blob(color(210, 0.46), [[0.18, 0.14], [0.28, 0.08], [0.46, 0.26], [0.32, 0.34]]);
            p.disc(pale, 0.4, 0.14, 0.12, 0.09);
          }] });
          pen.blob(snow, [[yard + 0.02, y0 + 0.14], [yard + 0.14, y0 + 0.0], [yard + 0.28, y0 + 0.03], [yard + 0.38, y0 + 0.15]]);
        }
      }
      strip(snow, (x) => y0 + 0.14 + drift(x * 1.4, row + 9) * 0.4, () => y0 + 0.8);
    }
    // Snow falls in front of everything
    const cell = 0.24;
    for (let i = Math.floor((-halfX - offX) / cell); i <= Math.ceil((halfX - offX) / cell); i++) {
      for (let j = Math.floor((-halfY - offY) / cell); j <= Math.ceil((halfY - offY) / cell); j++) {
        const [here, a, b, size] = rolls(flakeAt(j, i), 4);
        if (here < snowfall * 0.8) pen.disc(withAlpha(pale, 0.92), offX + (i + a) * cell, offY + (j + b) * cell, 0.009 + size ** 2 * 0.014);
      }
    }
    ctx.restore();
  },
};
