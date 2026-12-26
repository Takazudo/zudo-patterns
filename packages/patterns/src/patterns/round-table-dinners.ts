import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tableSize', label: 'Table Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'meals', label: 'Meals', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'company', label: 'Company', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  granularityParam({ min: 0.8 }),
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

/** A colour that is only changed when it is darker or brighter than this range */
function within(look: Look, color: string, low: number, high: number): string {
  const span = Math.log(lightness(look.pale) / lightness(look.ink));
  if (span < 0.05) return color;
  const now = Math.log(lightness(color) / lightness(look.ink)) / span;
  return now < low ? toned(look, color, low) : now > high ? toned(look, color, high) : color;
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

const petals = (count: number, r: number, visit: (x: number, y: number, a: number, i: number) => void, turn = 0) => {
  for (let i = 0; i < count; i++) visit(...polar(r, turn + (i / count) * TAU), turn + (i / count) * TAU, i);
};
const shadow = (look: Look) => withAlpha(look.ink, look.night ? 0.42 : 0.24);

// ── Guests seen from above. They look along x, and half of their shoulders is one unit. ─────────

interface Guest {
  skin: string;
  hair: string;
  top: string;
  trim: string;
  chair: string;
  hatColor: string;
  /** 0 short, 1 bun, 2 long, 3 curls, 4 bald, 5 parting and plaits, 6 pony tail, 7 two buns, 8 beret, 9 straw hat, 10 paper crown, 11 cap */
  style: number;
  cloth: number;
  specs: boolean;
  beard: boolean;
  sleeve: number;
  child: boolean;
}

function guestOf(look: Look, rand: Rand, floor: string, cloth: string): Guest {
  const own = rolls(rand, 13);
  const skin = pick(look.skins, own[0]);
  const colors = look.brights.map((color) => within(look, color, look.night ? 0.54 : 0.42, 0.7));
  const from = Math.floor(own[1] * colors.length);
  const pool = [...colors.slice(from), ...colors, look.pale, look.ink].filter((color) => contrastRatio(color, floor) >= 1.25 && color !== cloth);
  const top = distinct(skin, [...pool, look.pale, look.ink], 80);
  const old = own[2] < 0.22;
  const style = Math.floor(own[4] * 12);
  return {
    skin,
    hair: distinct(skin, [old ? lerpColor(look.ink, look.pale, 0.78) : pick(look.hairs, own[3]), ...look.hairs, look.ink], 62),
    top,
    trim: distinct(top, [pick(colors, own[5]), look.pale, look.ink], 85),
    chair: '',
    hatColor: distinct(top, [pick(colors, own[6]), ...colors, look.pale], 90),
    style,
    cloth: Math.floor(own[7] * 5),
    specs: own[8] < 0.28,
    beard: own[9] < 0.3 && [0, 4, 8, 11].includes(style),
    sleeve: own[10] < 0.4 ? 0.5 : 0.92,
    child: false,
  };
}

function drawHand(pen: Pen, skin: string, x: number, y: number, r: number, turn: number, thumb: number, closed: boolean) {
  pen.at(x, y, r, (p) => {
    if (p.pixel < 3.2) {
      p.ball(skin, 0.3, 0, 1.2, 0.95);
      return;
    }
    if (closed) {
      p.ball(skin, 0.3, 0, 1.12, 1.05);
      p.limb(skin, [[-0.1, thumb * 0.7], [0.75, thumb * 0.85]], [0.34, 0.3]);
      for (const k of [-0.42, 0, 0.42]) p.line(deep(p.look, skin, 0.5), 0.12, [0.7, k - thumb * 0.12], [1.36, k - thumb * 0.12]);
      return;
    }
    p.limb(skin, [[0, thumb * 0.5], [0.55, thumb * 1.15], [1, thumb * 1.3]], [0.4, 0.3, 0.24]);
    for (const k of [0, 1, 2, 3]) p.limb(skin, [[0.4, -0.58 + k * 0.39], [k === 0 || k === 3 ? 1.55 : 1.9, -0.74 + k * 0.49]], [0.27, 0.22]);
    p.disc(skin, 0.28, 0, 0.98, 0.84);
  }, turn, false, 0.17);
}

/** Chair and body, which lie below the edge of the table */
function drawBody(pen: Pen, { top, trim, chair, cloth }: Guest) {
  const { look } = pen;
  pen.disc(shadow(look), -0.28, 0.22, 1.05, 1.2);
  pen.box(deep(look, chair, 0.12), -0.95, -0.82, 1.5, 1.64, 0.3);
  pen.limb(chair, [[-0.78, -0.92], [-1.12, -0.45], [-1.12, 0.45], [-0.78, 0.92]], [0.13, 0.13, 0.13, 0.13]);
  const body: Dot[] = [[0.42, -0.42], [0.36, -0.86], [0.02, -1.04], [-0.38, -0.88], [-0.6, -0.45], [-0.62, 0.45], [-0.38, 0.88], [0.02, 1.04], [0.36, 0.86], [0.42, 0.42]];
  const outline = (c: Ctx) => traceSmooth(c, body);
  pen.form(top, outline);
  if (pen.pixel > 14) pen.clip(outline, () => {
    if (cloth === 1) for (const y of [-0.8, -0.48, 0.48, 0.8]) pen.flat(trim, -0.8, y - 0.07, 1.4, 0.14);
    if (cloth === 2) for (let i = 0; i < 14; i++) pen.disc(trim, -0.5 + (i % 4) * 0.27, -0.88 + Math.floor(i / 4) * 0.52 + (i % 2) * 0.22, 0.075);
    if (cloth === 3) for (const x of [-0.5, -0.24]) pen.stroke(trim, 0.1, (c) => c.ellipse(0.5, 0, 0.5 - x, 1.2 - x * 0.4, 0, Math.PI * 0.5, Math.PI * 1.5));
    if (cloth === 4) for (const s of [-1, 1]) pen.limb(trim, [[-0.62, s * 0.24], [0.1, s * 0.52], [0.42, s * 0.5]], [0.08, 0.08, 0.08], 0);
  });
  pen.ball(light(look, top, 0.25), 0.08, 0, 0.5, 0.52);
}

type Thing = (pen: Pen) => void;
interface Reach {
  hands: readonly [Dot, Dot];
  held?: readonly [Thing | null, Thing | null];
  /** How far the head leans over the table */
  lean?: number;
  /** Turn of the head */
  look?: number;
  asleep?: boolean;
}

function drawArms(pen: Pen, { skin, top, sleeve, child }: Guest, { hands, held }: Reach) {
  for (const i of [0, 1] as const) {
    const s = i ? 1 : -1;
    const start: Dot = [0.12, s * 0.84];
    const bend = ([1, -1] as const).map((side) => elbow(start, hands[i], 0.98, 0.95, side)).sort((a, b) => s * (b[1] - a[1]))[0];
    pen.limb(skin, [start, bend, hands[i]], [0.22, 0.2, 0.14]);
    pen.limb(top, sleeve > 0.6 ? [start, bend, between(bend, hands[i], 0.72)] : [start, between(start, bend, 0.85)], [0.28, 0.26, 0.23]);
    drawHand(pen, skin, hands[i][0], hands[i][1], child ? 0.2 : 0.19, Math.atan2(hands[i][1] - bend[1], hands[i][0] - bend[0]), -s, !!held?.[i]);
    const thing = held?.[i];
    if (thing) pen.at(hands[i][0], hands[i][1], 1, thing);
  }
}

/** Hair, ears and the tip of a nose */
function drawTopHead(pen: Pen, { skin, hair, style, hatColor, specs, beard, child }: Guest, lean = 0, turn = 0) {
  pen.at(0.2 + lean, 0, child ? 0.6 : 0.56, (p) => {
    const { look } = p;
    const strand = distinct(hair, [lerpColor(hair, look.pale, 0.3), lerpColor(hair, look.ink, 0.4)], 30);
    if (style === 2) p.blob(hair, [[0.4, -0.95], [-0.5, -1.15], [-1.35, -0.85], [-1.75, 0], [-1.35, 0.85], [-0.5, 1.15], [0.4, 0.95]]);
    if (style === 5) for (const s of [-1, 1]) {
      p.limb(hair, [[-0.4, s * 0.8], [-0.7, s * 1.3], [-0.4, s * 1.75]], [0.26, 0.24, 0.12]);
      p.ball(hatColor, -0.45, s * 1.68, 0.14);
    }
    if (style === 6) p.limb(hair, [[-0.8, 0], [-1.4, 0.15], [-1.9, 0.6], [-1.8, 1.1]], [0.28, 0.36, 0.28, 0.08]);
    if (beard) p.blob(hair, [[0.6, -0.62], [1.25, -0.4], [1.4, 0], [1.25, 0.4], [0.6, 0.62]]);
    for (const s of [-1, 1]) p.ball(skin, 0.08, s * 1.0, 0.2, 0.17);
    p.ball(skin, 1.06, 0, 0.18, 0.15);
    p.ball(skin, 0.12, 0, 0.98, 0.96);
    if (specs) for (const s of [-1, 1]) {
      p.limb(hatColor, [[0.98, s * 0.12], [1.02, s * 0.5]], [0.09, 0.09]);
      p.line(hatColor, 0.09, [0.95, s * 0.6], [0.2, s * 0.98]);
    }
    if (style === 4) {
      p.form(hair, (c) => {
        c.arc(0, 0, 1.0, Math.PI * 0.55, Math.PI * 1.45);
        c.quadraticCurveTo(-0.72, 0, Math.cos(Math.PI * 0.55), Math.sin(Math.PI * 0.55));
      });
      p.disc(light(look, skin, 0.4), 0.25, -0.3, 0.22, 0.14, 0.5);
      return;
    }
    if (style === 3) {
      for (let i = 0; i < 11; i++) p.ball(hair, ...polar(0.8, (i / 11) * TAU, -0.12), 0.32);
      p.disc(hair, -0.12, 0, 0.85);
      if (p.pixel > 9) for (let i = 0; i < 9; i++) p.arc(strand, 0.07, ...polar(i ? 0.5 : 0, i * 0.785, -0.12), 0.18, i, i + 3.6);
      return;
    }
    p.form(hair, (c) => traceSmooth(c, [[0.72, -0.42], [0.35, -0.88], [-0.35, -0.98], [-0.95, -0.55], [-1.08, 0], [-0.95, 0.55], [-0.35, 0.98], [0.35, 0.88], [0.72, 0.42], [0.62, 0]]));
    if (p.pixel > 8 && style !== 5 && style < 8) for (const [a, b] of [[-0.55, 0.5], [0.05, 0.85], [0.6, 0.6], [-0.2, -0.7], [0.45, -0.6]]) p.curve(strand, 0.07, [[-0.35, 0.02], [-0.35 + a * 0.45, b * 0.55], [-0.2 + a * 0.75, b * 0.92]]);
    if (style === 5) p.line(skin, 0.1, [0.6, 0], [-0.8, 0]);
    if (style === 1 || style === 7) for (const s of style === 1 ? [0] : [-1, 1]) {
      p.ball(hair, style === 1 ? -0.55 : -0.15, s * 0.72, 0.44);
      p.arc(strand, 0.08, style === 1 ? -0.55 : -0.15, s * 0.72, 0.22, 0.5, 4.6);
    }
    if (style === 6) p.ball(hatColor, -0.88, 0.02, 0.18, 0.26);
    if (style === 8) {
      p.blob(hatColor, [[0.6, -0.5], [0, -1.12], [-0.95, -0.9], [-1.25, 0.1], [-0.8, 1.02], [0.1, 1.05], [0.66, 0.4]]);
      p.ball(deep(look, hatColor, 0.2), -0.25, 0, 0.13);
    }
    if (style === 9) {
      p.ball(lerpColor(look.pale, near(look, 45, 0.75), 0.5), -0.1, 0, 1.55);
      p.ball(distinct(look.pale, [hatColor, look.ink], 90), -0.1, 0, 0.9);
      p.ball(lerpColor(look.pale, near(look, 45, 0.75), 0.4), -0.1, 0, 0.76);
      for (const r of [0.5, 1.22]) p.arc(deep(look, near(look, 45, 0.7), 0.2), 0.05, -0.1, 0, r, 0, TAU);
    }
    if (style === 10) p.poly(near(look, 46, 0.72), Array.from({ length: 16 }, (_, i): Dot => polar(i % 2 ? 0.78 : 1.22, (i / 16) * TAU, -0.1)));
    if (style === 10) p.ball(hair, -0.1, 0, 0.66);
    if (style === 11) {
      p.blob(deep(look, hatColor, 0.2), [[0.5, -0.72], [1.2, -0.62], [1.52, 0], [1.2, 0.62], [0.5, 0.72]]);
      p.ball(hatColor, -0.12, 0, 0.98);
      for (const a of [0, 1.05, 2.1]) p.line(deep(look, hatColor, 0.3), 0.06, polar(0.95, a, -0.12), polar(-0.95, a, -0.12));
      p.disc(deep(look, hatColor, 0.3), -0.12, 0, 0.14);
    }
  }, turn, false, 0.075);
}

// ── Cloths. The radius is one. ─────────

const CLOTHS: readonly ((pen: Pen, a: string, b: string, c: string) => void)[] = [
  (pen, a, b) => { // Checks
    for (let i = -4; i <= 4; i++) {
      pen.flat(withAlpha(b, 0.62), i * 0.26 - 0.065, -1.1, 0.13, 2.2);
      pen.flat(withAlpha(b, 0.62), -1.1, i * 0.26 - 0.065, 2.2, 0.13);
    }
    pen.arc(a, 0.02, 0, 0, 0.97, 0, TAU);
  },
  (pen, _, b) => { // Sun rays
    for (let i = 0; i < 16; i++) pen.poly(b, [polar(0.2, (i / 16) * TAU), polar(1.1, ((i - 0.25) / 16) * TAU), polar(1.1, ((i + 0.25) / 16) * TAU)], 0);
  },
  (pen, _, b, c) => { // Rings
    for (const [r, w, color] of [[0.95, 0.09, b], [0.8, 0.035, c], [0.7, 0.035, b], [0.3, 0.05, b]] as const) pen.arc(color, w, 0, 0, r, 0, TAU);
  },
  (pen, _, b) => { // Dots
    for (let j = -5; j <= 5; j++) for (let i = -5; i <= 5; i++) pen.disc(b, (i + (j % 2 ? 0.5 : 0)) * 0.22, j * 0.2, 0.052);
  },
  (pen, _, b, c) => { // A wreath of leaves
    petals(22, 0.82, (x, y, a, i) => {
      pen.disc(b, x, y, 0.1, 0.042, a + (i % 2 ? 0.9 : 2.2));
      if (i % 3 === 0) pen.disc(c, x * 1.1, y * 1.1, 0.03);
    });
    pen.arc(b, 0.018, 0, 0, 0.82, 0, TAU);
  },
  (pen, _, b, c) => { // Zigzag
    for (const [r, color] of [[0.88, b], [0.7, c]] as const) pen.stroke(color, 0.05, (ctx) => {
      for (let i = 0; i <= 48; i++) ctx.lineTo(...polar(r + (i % 2 ? 0.06 : -0.06), (i / 48) * TAU));
    });
  },
  (pen, _, b, c) => { // Tartan
    for (const x of [-0.7, -0.24, 0.22, 0.68]) for (const [dx, w, color] of [[0, 0.12, withAlpha(b, 0.55)], [0.11, 0.025, c], [-0.1, 0.02, c]] as const) {
      pen.flat(color, x + dx - w / 2, -1.1, w, 2.2);
      pen.flat(color, -1.1, x + dx - w / 2, 2.2, w);
    }
  },
  (pen, _, b, c) => { // Daisies round the rim
    petals(12, 0.8, (x, y, a) => {
      for (let k = 0; k < 6; k++) pen.disc(b, ...polar(0.062, a + k * 1.047, x, y), 0.045, 0.028, a + k * 1.047);
      pen.disc(c, x, y, 0.034);
    });
    pen.arc(b, 0.025, 0, 0, 0.97, 0, TAU);
  },
  (pen, _, b) => { // Stripes
    for (let i = -6; i <= 6; i++) pen.flat(b, i * 0.17 - 0.042, -1.1, 0.084, 2.2);
  },
  (pen, _, b, c) => { // Scallops
    for (const [r, n, color] of [[0.93, 18, b], [0.62, 12, c]] as const) petals(n, r, (x, y) => pen.arc(color, 0.028, x, y, (r * Math.PI) / n, 0, TAU));
  },
  (pen, _, b) => { // Diamonds
    for (let j = -5; j <= 5; j++) for (let i = -5; i <= 5; i++) if ((i + j) % 2 === 0) pen.poly(b, [[i * 0.2, j * 0.2 - 0.17], [i * 0.2 + 0.17, j * 0.2], [i * 0.2, j * 0.2 + 0.17], [i * 0.2 - 0.17, j * 0.2]], 0);
  },
  (pen, _, b, c) => { // A star of eight
    for (const [r, k, color] of [[0.94, 0.62, b], [0.6, 0.4, c]] as const) pen.poly(color, Array.from({ length: 16 }, (_, i): Dot => polar(i % 2 ? r * k : r, (i / 16) * TAU)), 0);
  },
];

// ── Meals. A plate has a radius of one. ─────────

interface Food {
  gold: string;
  red: string;
  green: string;
  cream: string;
  brown: string;
  blue: string;
}
type Dish = (pen: Pen, food: Food) => void;
const plate = (pen: Pen, color: string, rim: string) => {
  pen.disc(shadow(pen.look), 0.08, 0.12, 1.02);
  pen.ball(color, 0, 0, 1);
  pen.arc(rim, 0.07, 0, 0, 0.86, 0, TAU);
  pen.arc(deep(pen.look, color, 0.14), 0.05, 0, 0, 0.66, 0, TAU);
};
const DISHES: readonly Dish[] = [
  (pen, { gold, red, green }) => { // Spaghetti
    pen.disc(lerpColor(gold, pen.look.pale, 0.35), 0, 0, 0.62, 0.58);
    for (let i = 0; i < 9; i++) pen.arc(deep(pen.look, gold, i % 2 ? 0.12 : 0.3), 0.055, ...polar(0.16 + (i % 3) * 0.08, i * 2.4), 0.22 + (i % 4) * 0.05, i, i + 3.8);
    pen.blob(red, [[-0.2, -0.24], [0.16, -0.26], [0.3, 0.02], [0.08, 0.26], [-0.24, 0.16]]);
    pen.disc(green, 0.02, -0.02, 0.15, 0.08, 0.6);
  },
  (pen, { red, cream, green }) => { // Soup
    pen.ball(red, 0, 0, 0.72);
    pen.curve(cream, 0.1, [[-0.34, 0.1], [-0.1, -0.3], [0.32, -0.14], [0.22, 0.24], [-0.06, 0.2], [0, 0]]);
    for (const [x, y] of [[-0.4, -0.2], [0.42, 0.24], [0.1, 0.46], [-0.2, 0.42]]) pen.disc(green, x, y, 0.08, 0.045, x * 9);
  },
  (pen, { blue, gold, green }) => { // A fish that looks surprised
    pen.form(blue, (c) => {
      c.moveTo(0.62, 0);
      c.quadraticCurveTo(0.1, -0.48, -0.38, -0.06);
      c.lineTo(-0.72, -0.32);
      c.lineTo(-0.66, 0.3);
      c.lineTo(-0.38, 0.06);
      c.quadraticCurveTo(0.1, 0.48, 0.62, 0);
    });
    pen.disc(pen.look.ink, 0.4, -0.06, 0.055);
    pen.arc(deep(pen.look, blue, 0.4), 0.05, 0.42, 0, 0.26, 2.2, 4.1);
    pen.ball(gold, 0.02, 0.5, 0.17, 0.15);
    for (const x of [-0.3, -0.16]) pen.disc(green, x, 0.44, 0.09, 0.05, 0.5);
  },
  (pen, { gold, green, red }) => { // Egg, peas and a tomato
    pen.blob(pen.look.pale, [[-0.5, -0.36], [-0.1, -0.56], [0.24, -0.34], [0.18, 0.06], [-0.24, 0.16], [-0.54, -0.04]]);
    pen.ball(gold, -0.16, -0.2, 0.19);
    for (let i = 0; i < 12; i++) pen.ball(green, ...polar(0.08 + (i % 4) * 0.075, i * 2.4, 0.24, 0.34), 0.075);
    pen.ball(red, -0.34, 0.4, 0.17);
  },
  (pen, { green, red, cream }) => { // Salad
    for (let i = 0; i < 9; i++) {
      const [x, y] = polar(i ? 0.38 : 0, i * 0.8);
      pen.blob(i % 2 ? green : light(pen.look, green, 0.35), Array.from({ length: 8 }, (_, k): Dot => polar(k % 2 ? 0.2 : 0.31, (k / 8) * TAU + i, x, y)));
    }
    for (const [x, y] of [[0.2, 0.2], [-0.26, 0.08], [0.06, -0.3]]) pen.ball(red, x, y, 0.13);
    pen.ball(cream, -0.06, 0.32, 0.12, 0.09);
  },
  (pen, { cream, gold }) => { // Dumplings
    for (let i = 0; i < 5; i++) pen.at(...polar(0.38, i * 1.257), 1, (d) => {
      d.form(lerpColor(cream, gold, 0.25), (c) => {
        c.moveTo(-0.26, 0.05);
        c.quadraticCurveTo(0, -0.34, 0.26, 0.05);
        c.quadraticCurveTo(0, 0.16, -0.26, 0.05);
      });
      for (const x of [-0.1, 0, 0.1]) d.line(deep(d.look, gold, 0.2), 0.045, [x, -0.12], [x * 1.4, 0]);
    }, i * 1.257 + 1.57);
    pen.ball(deep(pen.look, gold, 0.6), 0, 0, 0.14);
  },
  (pen, { cream, green, red, gold }) => { // A bowl of rice and more
    pen.ball(cream, 0, 0, 0.68);
    pen.form(green, (c) => {
      c.moveTo(0, 0);
      c.arc(0, 0, 0.68, 0.2, 1.9);
      c.closePath();
    });
    pen.form(red, (c) => {
      c.moveTo(0, 0);
      c.arc(0, 0, 0.68, 2.1, 3.7);
      c.closePath();
    });
    pen.ball(gold, 0.2, -0.24, 0.19);
    for (const [x, y] of [[-0.12, -0.46], [0.46, -0.1], [-0.02, -0.18]]) pen.disc(deep(pen.look, cream, 0.25), x, y, 0.05, 0.03, x * 8);
  },
  (pen, { gold, red, brown }) => { // A slice of pie
    pen.poly(gold, [[-0.5, 0.34], [0.5, 0], [-0.5, -0.36]]);
    pen.poly(red, [[-0.36, 0.2], [0.26, 0], [-0.36, -0.22]], 0);
    for (const y of [-0.1, 0.08]) pen.line(gold, 0.08, [-0.4, y], [0.2, y * 0.4]);
    pen.limb(lerpColor(gold, brown, 0.4), [[-0.52, -0.34], [-0.58, 0], [-0.52, 0.32]], [0.1, 0.1, 0.1]);
  },
  (pen, { gold, brown, cream, red }) => { // Pancakes
    for (const [x, y] of [[0.05, 0.06], [-0.03, -0.02]]) pen.ball(lerpColor(gold, brown, 0.2), x, y, 0.56);
    pen.disc(lerpColor(gold, cream, 0.25), -0.03, -0.02, 0.46);
    pen.blob(brown, [[-0.24, -0.2], [0.1, -0.3], [0.32, -0.02], [0.26, 0.36], [0.06, 0.18], [-0.24, 0.24]]);
    pen.box(cream, -0.13, -0.16, 0.26, 0.24, 0.05);
    pen.ball(red, 0.3, -0.34, 0.12);
  },
  (pen, { green }) => { // One pea, on a diet
    pen.ball(green, 0.04, 0.02, 0.12);
    pen.disc(light(pen.look, green, 0.6), 0, -0.02, 0.035);
  },
  (pen, { gold, green, cream, red }) => { // Sandwiches
    for (const [x, y, a] of [[-0.24, -0.1, 0.2], [0.24, 0.1, 3.3]]) pen.at(x, y, 1, (s) => {
      s.poly(cream, [[-0.32, 0.3], [0.32, 0.3], [0, -0.34]]);
      s.line(green, 0.1, [-0.32, 0.36], [0.32, 0.36]);
      s.line(red, 0.06, [-0.28, 0.44], [0.28, 0.44]);
      s.line(gold, 0.05, [-0.18, 0.18], [0.02, -0.18]);
    }, a);
  },
];
const glass = (pen: Pen, x: number, y: number, drink: string) => {
  pen.disc(shadow(pen.look), x + 0.05, y + 0.07, 0.31);
  pen.ball(lerpColor(pen.look.pale, drink, 0.2), x, y, 0.29);
  pen.disc(drink, x, y, 0.2);
  pen.disc(light(pen.look, drink, 0.6), x - 0.06, y - 0.07, 0.06);
};
const candle = (pen: Pen, x: number, y: number, wax: string) => {
  const { look } = pen;
  const flame = near(look, 46, 0.82);
  pen.disc(withAlpha(flame, 0.28), x, y, 0.75);
  pen.ball(lerpColor(look.ink, look.pale, 0.5), x, y, 0.33);
  pen.ball(wax, x, y, 0.2);
  pen.ball(flame, x, y, 0.1, 0.13);
};
const fork = (pen: Pen, metal: string, spoon = false) => {
  pen.limb(metal, [[-0.45, 0], [0.5, 0]], [0.06, 0.05]);
  if (spoon) pen.ball(metal, 0.68, 0, 0.21, 0.14);
  else {
    pen.box(metal, 0.45, -0.12, 0.14, 0.24, 0.05);
    for (const y of [-0.09, 0, 0.09]) pen.line(metal, 0.055, [0.55, y], [0.84, y]);
  }
};

// ── Evenings. The pen stands in the middle of the table, and half a shoulder is one unit. ─────────

interface Evening {
  look: Look;
  R: number;
  food: Food;
  metal: string;
  china: string;
  cloth: string;
  rim: string;
  paints: readonly string[];
  own: readonly number[];
}
type Reaching = Reach & { child?: boolean; no?: 'plate'; style?: number };
interface Story {
  size: 'large' | 'medium' | 'small';
  seats: number;
  /** Turn between the first guest and the x axis */
  from?: number;
  /** What a guest does; an empty chair for null */
  guest: (i: number, evening: Evening) => Reaching | null;
  /** The middle of the table */
  middle: (pen: Pen, evening: Evening) => void;
  /** On top of everything */
  after?: (pen: Pen, evening: Evening) => void;
  /** Below the table and the guests */
  below?: (pen: Pen, evening: Evening) => void;
  bare?: boolean;
}
const eat = (metal: string, spoon = false): Reach['held'] => [null, (p) => p.at(0, 0, 1, (q) => fork(q, metal, spoon), 0.25)];

const crumbs = (pen: Pen, color: string, r: number, count: number, turn: number) => {
  for (let i = 0; i < count; i++) pen.disc(color, ...polar(r * (0.4 + ((i * 0.618) % 1) * 0.6), turn + i * 2.4), 0.05);
};
/** A table that a dog waits below */
function dog(pen: Pen, R: number, angle: number, fur: string, ear: string) {
  pen.at(...polar(R + 0.1, angle), 1, (p) => {
    p.disc(shadow(p.look), 0.7, 0.2, 1.1, 0.6);
    p.limb(fur, [[1.3, 0], [1.9, 0.12], [2.3, -0.2]], [0.14, 0.12, 0.08]);
    p.blob(fur, [[-0.2, -0.42], [0.7, -0.5], [1.42, -0.34], [1.5, 0.2], [0.8, 0.5], [-0.2, 0.42]]);
    p.disc(ear, 0.9, -0.1, 0.34, 0.26, 0.4);
    p.blob(fur, [[-0.9, -0.16], [-0.5, -0.38], [0, -0.42], [0.26, 0], [0, 0.42], [-0.5, 0.38], [-0.9, 0.16]]);
    for (const s of [-1, 1]) p.blob(ear, [[-0.05, s * 0.32], [0.24, s * 0.5], [0.06, s * 0.82], [-0.24, s * 0.62]]);
    p.ball(p.look.ink, -0.9, 0, 0.12, 0.14);
    for (const s of [-1, 1]) p.disc(p.look.ink, -0.45, s * 0.17, 0.06);
  }, angle);
}

const among = (i: number, guests: readonly Reaching[]) => guests[i % guests.length];

const STORIES: readonly Story[] = [
  { // A family with nine opinions
    size: 'large',
    seats: 9,
    guest: (i, { metal }) => among(i, [
      { hands: [[1.5, -0.55], [2.05, 0.75]], held: eat(metal), look: 0.5 },
      { hands: [[1.25, -1.35], [1.3, 1.3]], look: -0.4 },
      { hands: [[2.6, -0.35], [1.2, 0.7]], look: -0.3, lean: 0.2 },
      { hands: [[1.5, -0.6], [1.6, 0.6]], held: eat(metal, true), child: true },
      { hands: [[1.0, -1.55], [1.75, 0.9]], look: -0.8 },
      { hands: [[1.35, -0.5], [2.5, 0.9]], look: 0.7, lean: 0.2 },
      { hands: [[0.95, -0.15], [0.95, 0.3]], look: 0 },
      { hands: [[1.5, -0.7], [1.5, 0.7]], held: eat(metal), child: true, look: 0.4 },
      { hands: [[1.7, -1.1], [1.15, 1.45]], look: 0.9 },
    ]),
    middle: (pen, { food, look, metal, china }) => {
      pen.disc(shadow(look), 0.12, 0.16, 1.5);
      pen.ball(metal, 0, 0, 1.45);
      pen.ball(food.gold, 0, 0, 1.24);
      for (let i = 0; i < 26; i++) {
        const [x, y] = polar(0.18 + ((i * 0.618) % 1) * 0.92, i * 2.4);
        if (i % 5 === 0) pen.at(x, y, 1, (p) => {
          p.form(food.red, (c) => c.arc(0, 0, 0.24, 0.4, 5));
          p.disc(light(look, food.red, 0.5), 0.02, -0.02, 0.09);
        }, i);
        else if (i % 5 === 1) pen.ball(deep(look, food.blue, 0.35), x, y, 0.21, 0.12, i);
        else if (i % 5 === 2) pen.ball(food.green, x, y, 0.09);
        else pen.disc(light(look, food.gold, 0.55), x, y, 0.07, 0.035, i);
      }
      for (const s of [-1, 1]) pen.limb(metal, [[s * 1.4, -0.24], [s * 1.78, 0], [s * 1.4, 0.24]], [0.09, 0.09, 0.09]);
      candle(pen, 0.2, 2.15, food.red);
      pen.ball(china, -0.3, -2.1, 0.45);
      for (const [x, y] of [[-0.42, -2.2], [-0.14, -2.14], [-0.3, -1.95]]) pen.ball(food.green, x, y, 0.13);
    },
    below: (pen, { R, look, food }) => dog(pen, R, 0.35, lerpColor(food.brown, look.pale, 0.5), food.brown),
  },
  { // A dragon with a napkin
    size: 'large',
    seats: 6,
    from: 0.52,
    guest: (i, { metal }) => (i === 5 ? null : among(i, [
      { hands: [[1.0, -0.7], [1.0, 0.7]], lean: -0.25, look: 0.5 },
      { hands: [[1.5, -0.5], [2.0, 0.7]], held: eat(metal), look: 0.4 },
      { hands: [[1.3, -1.2], [1.5, 0.6]], child: true, look: 0 },
      { hands: [[1.5, -0.5], [1.6, 0.6]], held: eat(metal, true), look: -0.4 },
      { hands: [[1.0, -0.7], [1.0, 0.7]], lean: -0.25, look: -0.5 },
    ])),
    middle: (pen, { look, food, china }) => {
      pen.disc(shadow(look), 0.1, 0.14, 1.3);
      pen.ball(china, 0, 0, 1.25);
      pen.blob(food.gold, [[-0.7, -0.2], [-0.3, -0.62], [0.42, -0.56], [0.8, 0], [0.42, 0.56], [-0.3, 0.62], [-0.7, 0.2]]);
      for (const s of [-1, 1]) pen.limb(food.gold, [[-0.2, s * 0.5], [-0.62, s * 0.72], [-0.9, s * 0.5]], [0.22, 0.2, 0.1]);
      pen.curve(deep(look, food.gold, 0.35), 0.06, [[-0.3, 0], [0.2, -0.06], [0.6, 0]]);
      for (let i = 0; i < 7; i++) pen.ball(i % 2 ? food.green : food.red, ...polar(1.0, i * 0.9 + 0.4), 0.15);
    },
    after: (pen, { R, look, food, paints }) => {
      // Its seat is the last one
      pen.at(0, 0, 1, (p) => {
        const hide = near(look, 140, look.night ? 0.5 : 0.42);
        const belly = lerpColor(hide, look.pale, 0.45);
        const spine = distinct(hide, [near(look, 40, 0.68), ...paints], 80);
        const tail: Dot[] = [[R + 1.4, 0.7], [R + 1.75, 2.0], ...[0.62, 0.92, 1.18].map((a, i): Dot => polar(R + 2.35 + i * 0.08, a))];
        p.limb(hide, tail, [0.7, 0.55, 0.42, 0.28, 0.08]);
        for (const s of [-1, 1]) {
          p.form(deep(look, hide, 0.2), (c) => {
            c.moveTo(R + 1.2, s * 0.6);
            c.quadraticCurveTo(R + 1.0, s * 1.9, R + 0.35, s * 2.5);
            c.quadraticCurveTo(R + 1.25, s * 2.25, R + 1.4, s * 2.45);
            c.quadraticCurveTo(R + 1.7, s * 2.0, R + 2.1, s * 2.0);
            c.quadraticCurveTo(R + 2.1, s * 1.2, R + 1.9, s * 0.6);
            c.closePath();
          });
          p.limb(hide, [[R + 0.7, s * 0.85], [R - 0.3, s * 1.35], [R - 1.1, s * 0.95]], [0.34, 0.28, 0.22]);
          for (const k of [-1, 0, 1]) p.limb(look.pale, [[R - 1.22, s * 0.95 + k * 0.17], [R - 1.5, s * 0.95 + k * 0.22]], [0.09, 0.03], 0.04);
        }
        p.blob(hide, [[R - 0.05, -0.62], [R + 0.9, -1.1], [R + 1.9, -0.95], [R + 2.3, 0], [R + 1.9, 0.95], [R + 0.9, 1.1], [R - 0.05, 0.62]]);
        // A checked napkin, tied in the neck
        const napkin: Dot[] = [[R - 0.85, -0.98], [R + 0.3, -1.22], [R + 0.82, 0], [R + 0.3, 1.22], [R - 0.85, 0.98], [R - 1.0, 0]];
        p.blob(look.pale, napkin);
        p.clip((c) => traceSmooth(c, napkin), () => {
          for (const k of [-1, -0.68, 0.68, 1]) p.line(food.red, 0.12, [R - 1.2, k], [R + 0.9, k * 1.1]);
          for (const k of [-0.7, -0.35, 0, 0.35]) p.line(food.red, 0.09, [R + k, -1.4], [R + k, 1.4]);
        });
        p.blob(hide, [[R - 1.62, -0.34], [R - 1.1, -0.5], [R - 0.5, -0.68], [R + 0.1, -0.6], [R + 0.34, 0], [R + 0.1, 0.6], [R - 0.5, 0.68], [R - 1.1, 0.5], [R - 1.62, 0.34]]);
        p.disc(belly, R - 1.3, 0, 0.3, 0.36);
        for (const s of [-1, 1]) {
          p.disc(look.ink, R - 1.5, s * 0.16, 0.06);
          p.ball(near(look, 48, 0.8), R - 0.55, s * 0.36, 0.17);
          p.disc(look.ink, R - 0.58, s * 0.36, 0.08, 0.05);
          p.limb(look.pale, [[R + 0.05, s * 0.42], [R + 0.42, s * 0.66], [R + 0.8, s * 0.6]], [0.13, 0.09, 0.03]);
        }
        for (const x of [-0.1, 0.9, 1.35, 1.8]) p.poly(spine, [[R + x - 0.12, -0.24], [R + x + 0.3, 0], [R + x - 0.12, 0.24]]);
        // The candle burns without a match
        const flame = near(look, 24, 0.55);
        p.blob(flame, [[R - 1.72, 0], [R - 2.1, -0.24], [R - 2.7, -0.2], [R - 2.45, 0], [R - 2.72, 0.24], [R - 2.1, 0.24]]);
        p.blob(near(look, 46, 0.8), [[R - 1.78, 0], [R - 2.05, -0.11], [R - 2.36, 0], [R - 2.05, 0.11]], 0);
      }, 0.52 + (5 / 6) * TAU);
    },
  },
  { // All look at the cake
    size: 'large',
    seats: 8,
    guest: (i) => ({ hands: i === 2 ? [[1.1, -0.5], [2.95, 0.12]] : i % 2 ? [[1.1, -0.35], [1.1, 0.35]] : [[1.05, -0.75], [1.05, 0.75]], lean: i % 3 ? 0.5 : 0.65, look: 0, child: i % 3 === 1, no: 'plate' }),
    middle: (pen, { look, food, paints, china }) => {
      pen.disc(shadow(look), 0.16, 0.22, 2.35);
      pen.ball(china, 0, 0, 2.3);
      for (const [r, color] of [[1.98, food.cream], [1.35, paints[0]], [0.72, food.cream]] as const) {
        pen.disc(shadow(look), 0.07, 0.1, r + 0.03);
        pen.ball(color, 0, 0, r);
        petals(Math.round(r * 11), r - 0.12, (x, y) => pen.ball(color === food.cream ? light(look, paints[0], 0.45) : food.cream, x, y, 0.13));
      }
      petals(8, 1.62, (x, y) => {
        pen.ball(food.red, x, y, 0.16);
        pen.disc(light(look, food.red, 0.6), x - 0.05, y - 0.05, 0.045);
      }, 0.2);
      petals(6, 1.0, (x, y) => {
        pen.disc(withAlpha(near(look, 46, 0.82), 0.4), x, y, 0.26);
        pen.ball(near(look, 46, 0.82), x, y, 0.1, 0.13);
      });
      pen.ball(food.red, 0, 0, 0.24);
      for (const [x, y] of [[0.36, 0.2], [-0.3, 0.26], [0, -0.42]]) pen.disc(food.green, x, y, 0.16, 0.08, x * 4);
    },
  },
  { // A chess club that forgot the food
    size: 'medium',
    seats: 4,
    from: Math.PI / 4,
    guest: (i) => among(i, [
      { hands: [[1.75, -0.4], [0.9, 0.5]], lean: 0.55 },
      { hands: [[0.55, -0.25], [0.55, 0.3]], lean: 0.5 },
      { hands: [[1.0, -0.75], [1.0, 0.75]], lean: 0.7 },
      { hands: [[0.6, -0.2], [1.1, 0.8]], lean: 0.45 },
    ]),
    middle: (pen, { look, own }) => {
      const [dark, bright] = [lerpColor(look.ink, look.pale, 0.24), lerpColor(look.pale, look.ink, 0.06)];
      pen.at(0, 0, 1, (p) => {
        p.box(shadow(look), -1.12, -1.06, 2.36, 2.36, 0.06, 0);
        p.box(near(look, 28, 0.45), -1.18, -1.18, 2.36, 2.36, 0.06);
        for (let i = 0; i < 64; i++) p.flat((i + Math.floor(i / 8)) % 2 ? dark : bright, -1.04 + (i % 8) * 0.26, -1.04 + Math.floor(i / 8) * 0.26, 0.26, 0.26);
        for (let i = 0; i < 13; i++) {
          const [x, y] = [-0.91 + ((i * 5 + 1) % 8) * 0.26, -0.91 + ((i * 3) % 8) * 0.26];
          const tone = i % 2 ? near(look, 8, 0.5) : near(look, 215, 0.42);
          p.ball(tone, x, y, 0.1);
          p.disc(light(look, tone, 0.5), x, y, i % 3 ? 0.04 : 0.055);
        }
      }, 0.12 + own[4] * 0.3);
    },
    after: (pen, { R, look, food }) => {
      // The soup is cold, and a snail has arrived
      const [x, y] = polar(R - 0.7, 0.05);
      pen.at(x, y, 0.5, (p) => {
        p.limb(lerpColor(food.cream, food.brown, 0.3), [[-0.7, 0.3], [0.2, 0.3], [0.8, 0.1]], [0.08, 0.22, 0.16]);
        for (const dy of [-0.12, 0.12]) p.line(food.brown, 0.07, [0.85, 0.05 + dy * 0.3], [1.15, dy * 1.4 - 0.1]);
        p.ball(food.red, -0.1, 0, 0.5);
        p.arc(look.pale, 0.1, -0.1, 0, 0.28, 0, 5);
      }, 2.2, false, 0.07);
    },
  },
  { // Everybody eats the same noodle
    size: 'medium',
    seats: 5,
    guest: (i, { metal }) => ({ hands: [[1.1, -0.72], [1.25, 0.62]], held: i % 2 ? eat(metal) : undefined, lean: 0.35, look: [0.3, -0.3, 0.1, -0.2, 0.4][i], no: 'plate' }),
    middle: (pen, { look, food, china }) => {
      pen.disc(shadow(look), 0.1, 0.14, 1.16);
      pen.ball(china, 0, 0, 1.1);
      pen.ball(food.red, 0, 0, 0.92);
      for (let i = 0; i < 10; i++) pen.arc(i % 2 ? food.gold : lerpColor(food.gold, look.pale, 0.35), 0.085, ...polar(0.26, i * 2.4), 0.3 + (i % 3) * 0.12, i, i + 4);
    },
    after: (pen, { R, look, food }) => {
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * TAU;
        const line = [polar(0.5, a + 0.6), polar(1.2, a + 0.42), polar(1.5, a - 0.12), polar(R - 0.36, a + 0.05), polar(R + 0.06, a)];
        pen.curve(deep(look, food.gold, 0.6), 0.17, line);
        pen.curve(lerpColor(food.gold, look.pale, 0.3), 0.1, line);
      }
    },
  },
  { // A hot pot, and five have the same idea
    size: 'medium',
    seats: 5,
    from: 0.3,
    guest: (i, { food }) => ({
      hands: [[1.0, -0.8], [1.5 + (i % 2) * 0.25, 0.25]],
      held: [null, (p) => {
        for (const s of [-1, 1]) p.limb(food.brown, [[-0.35, s * 0.1], [1.25, s * 0.035]], [0.05, 0.035], 0.02);
      }],
      lean: 0.1,
      no: 'plate',
    }),
    middle: (pen, { look, food, metal }) => {
      pen.disc(shadow(look), 0.1, 0.16, 1.3);
      for (const s of [-1, 1]) pen.box(metal, s * 1.24 - 0.2, -0.28, 0.4, 0.56, 0.14);
      pen.ball(metal, 0, 0, 1.24);
      pen.ball(food.red, 0, 0, 1.02);
      pen.form(lerpColor(food.gold, look.pale, 0.35), (c) => {
        c.arc(0, 0, 1.02, Math.PI * 1.5, Math.PI * 0.5);
        c.bezierCurveTo(-0.7, 0.5, 0.7, -0.5, 0, -1.02);
      });
      for (let i = 0; i < 12; i++) {
        const [x, y] = polar(0.25 + ((i * 0.618) % 1) * 0.6, i * 2.4);
        if (i % 3 === 0) pen.ball(food.cream, x, y, 0.16);
        else if (i % 3 === 1) pen.disc(food.green, x, y, 0.17, 0.08, i);
        else {
          pen.ball(food.brown, x, y, 0.13);
          pen.line(food.cream, 0.04, [x - 0.07, y], [x + 0.07, y]);
        }
      }
    },
    after: (pen, { look }) => {
      for (const [x, y] of [[-0.3, -0.3], [0.35, 0.1]]) pen.curve(withAlpha(look.pale, 0.62), 0.12, [[x, y], [x + 0.24, y - 0.3], [x, y - 0.6], [x + 0.24, y - 0.9]]);
    },
  },
  { // Dinner was good: all have fallen asleep
    size: 'medium',
    seats: 5,
    from: 0.9,
    guest: (i) => ({ hands: i % 2 ? [[1.15, 0.1], [1.1, -0.1]] : [[0.95, -0.95], [1.0, 0.95]], lean: 0.95, look: [0.7, -0.5, 0.9, -0.8, 0.4][i], asleep: true, no: 'plate' }),
    middle: (pen, { food, china, look }) => {
      pen.disc(shadow(look), 0.08, 0.12, 0.84);
      pen.ball(china, 0, 0, 0.8);
      pen.curve(food.cream, 0.13, [[-0.4, 0], [0.4, 0]]);
      for (const x of [-0.24, -0.08, 0.08, 0.24]) pen.line(food.cream, 0.07, [x, -0.18], [x, 0.18]);
      pen.poly(food.cream, [[0.38, -0.2], [0.6, 0], [0.38, 0.2]]);
      pen.poly(food.cream, [[-0.36, 0], [-0.62, -0.2], [-0.62, 0.2]]);
    },
  },
  { // Teddy bears take tea with a girl
    size: 'medium',
    seats: 5,
    from: 0.2,
    guest: (i) => (i === 0 ? { hands: [[1.35, -0.5], [1.5, 0.5]], child: true, style: 7 } : null),
    middle: (pen, { look, paints, food }) => {
      pen.disc(shadow(look), 0.1, 0.14, 0.76);
      pen.limb(paints[0], [[0.5, 0], [0.95, 0.12], [1.12, -0.04]], [0.2, 0.13, 0.08]);
      pen.limb(paints[0], [[-0.55, -0.3], [-1.02, 0], [-0.55, 0.3]], [0.09, 0.09, 0.09]);
      pen.ball(paints[0], 0, 0, 0.72);
      pen.ball(light(look, paints[0], 0.45), 0, 0, 0.44);
      pen.ball(food.red, 0, 0, 0.13);
    },
    after: (pen, { R, look, food, paints }) => {
      for (let i = 1; i < 5; i++) pen.at(...polar(R + 0.62, 0.2 + (i / 5) * TAU), 0.86, (bear) => {
        const fur = [lerpColor(food.brown, food.gold, 0.5), lerpColor(look.ink, look.pale, 0.62), food.brown, lerpColor(food.cream, food.gold, 0.35)][i - 1];
        const inner = lerpColor(fur, look.pale, 0.45);
        bear.ball(fur, -0.42, 0, 0.72, 0.86);
        for (const s of [-1, 1]) {
          bear.limb(fur, [[-0.1, s * 0.7], [0.5, s * 0.86], [0.9, s * 0.6]], [0.24, 0.24, 0.22]);
          bear.ball(fur, -0.02, s * 0.58, 0.3);
          bear.disc(inner, -0.02, s * 0.62, 0.17);
        }
        bear.ball(fur, 0.14, 0, 0.64);
        bear.ball(inner, 0.62, 0, 0.27, 0.3);
        bear.ball(look.ink, 0.82, 0, 0.1, 0.13);
        for (const s of [-1, 1]) bear.disc(look.ink, 0.48, s * 0.3, 0.07);
        for (const s of [-1, 1]) bear.poly(paints[i % paints.length], [[-0.52, 0], [-0.78, s * 0.42], [-0.3, s * 0.42]]);
      }, 0.2 + (i / 5) * TAU + Math.PI, false, 0.05);
    },
  },
  { // A first meeting: two hands are nearly there
    size: 'small',
    seats: 2,
    guest: (i) => ({ hands: i ? [[1.05, -0.75], [1.5, 0.62]] : [[1.05, -0.75], [1.5, 0.62]], look: 0 }),
    middle: (pen, { look, food, china }) => {
      candle(pen, 0, -0.62, food.red);
      pen.ball(china, 0, 0.62, 0.24);
      for (let i = 0; i < 3; i++) pen.ball(food.red, ...polar(0.1, i * 2.1, 0, 0.62), 0.13);
      pen.disc(food.green, 0.2, 0.76, 0.12, 0.06, 0.7);
    },
    after: (pen, { look }) => {
      const tone = near(look, 352, 0.56);
      for (const [x, y, r] of [[0.2, -0.08, 0.17], [-0.2, 0.1, 0.12]]) pen.form(tone, (c) => {
        c.moveTo(x, y + r);
        c.bezierCurveTo(x - r * 1.9, y - r * 0.2, x - r * 0.9, y - r * 1.5, x, y - r * 0.45);
        c.bezierCurveTo(x + r * 0.9, y - r * 1.5, x + r * 1.9, y - r * 0.2, x, y + r);
      });
    },
  },
  { // A cat dines alone
    size: 'small',
    seats: 2,
    guest: () => null,
    middle: (pen, { food, own }) => candle(pen, -0.7, own[3] < 0.5 ? 0.5 : -0.5, food.red),
    after: (pen, { R, look, food, china, rim, paints }) => {
      pen.at(R - 1.0, 0, 0.62, (p) => {
        plate(p, china, rim);
        DISHES[2](p, food);
      }, Math.PI / 2);
      pen.at(R + 0.62, 0, 1, (cat) => {
        const fur = lerpColor(near(look, 28, 0.55), look.pale, 0.12);
        const mark = deep(look, fur, 0.35);
        cat.limb(fur, [[-0.7, 0.2], [-1.2, 0.6], [-1.1, 1.2], [-0.6, 1.4]], [0.17, 0.16, 0.14, 0.08]);
        cat.ball(fur, -0.3, 0, 0.74, 0.68);
        for (const x of [-0.8, -0.55, -0.3]) cat.line(mark, 0.12, [x, -0.3], [x + 0.06, 0.3]);
        for (const s of [-1, 1]) cat.limb(fur, [[0.1, s * 0.45], [0.62, s * 0.5], [0.95, s * 0.3]], [0.19, 0.18, 0.17]);
        cat.poly(look.pale, [[0.08, -0.5], [0.72, -0.4], [0.86, 0], [0.72, 0.4], [0.08, 0.5]]);
        for (const s of [-1, 1]) cat.poly(fur, [[0.02, s * 0.16], [0.12, s * 0.66], [0.42, s * 0.48]]);
        cat.ball(fur, 0.28, 0, 0.5, 0.52);
        for (const y of [-0.16, 0, 0.16]) cat.line(mark, 0.07, [-0.12, y], [0.2, y * 0.8]);
        cat.ball(near(look, 352, 0.6), 0.76, 0, 0.07);
        for (const s of [-1, 1]) for (const k of [0.1, 0.24]) cat.line(look.pale, 0.03, [0.66, s * k], [0.86, s * (k + 0.38)]);
        cat.poly(paints[0], [[-0.02, -0.3], [-0.14, 0], [-0.02, 0.3]]);
      }, Math.PI, false, 0.045);
    },
  },
  { // Two old friends and a game of cards
    size: 'small',
    seats: 3,
    from: 0.5,
    guest: (i, { look, paints }) => ({
      hands: [[1.0, -0.5], [1.05, 0.55]],
      held: [(p) => {
        for (const k of [-0.5, 0, 0.5]) p.at(0.2, 0, 1, (card) => {
          card.box(look.pale, 0, -0.14, 0.5, 0.28, 0.04);
          card.disc(paints[(i + 1) % paints.length], 0.36, 0, 0.06);
        }, k);
      }, null],
      no: 'plate',
    }),
    middle: (pen, { look, paints }) => {
      for (const [x, y, a, k] of [[0.02, 0.02, 0.3, 0], [0.14, -0.1, -0.5, 1], [-0.16, 0.1, 1.2, 2]]) pen.at(x, y, 1, (card) => {
        card.box(look.pale, -0.27, -0.19, 0.54, 0.38, 0.05);
        card.disc(paints[k % paints.length], 0, 0, 0.1);
      }, a);
    },
  },
  { // A reader who has forgotten to stop eating
    size: 'small',
    seats: 2,
    guest: (i, { look, paints }) => (i ? null : {
      hands: [[1.0, -0.5], [1.0, 0.5]],
      held: [null, (p) => p.at(0.3, -0.5, 1, (book) => {
        for (const s of [-1, 1]) {
          book.box(paints[0], -0.42, s > 0 ? 0 : -0.62, 0.84, 0.62, 0.05);
          book.box(look.pale, -0.36, s > 0 ? 0.02 : -0.57, 0.72, 0.55, 0.04);
          for (const k of [0, 1, 2, 3]) book.line(lerpColor(look.pale, look.ink, 0.45), 0.035, [-0.22 + k * 0.15, s * 0.12], [-0.22 + k * 0.15, s * (k === 3 ? 0.3 : 0.46)]);
        }
      })],
      lean: 0.25,
      no: 'plate',
    }),
    middle: (pen, { R, look, china, rim, food }) => {
      // A leaning tower of empty plates
      for (let i = 0; i < 9; i++) {
        const [x, y] = [-0.72 + i * 0.06, 0.5 - i * 0.05 + Math.sin(i * 1.7) * 0.06];
        if (i === 0) pen.disc(shadow(look), x + 0.3, y + 0.4, 0.66);
        pen.ball(china, x, y, 0.5);
        pen.arc(rim, 0.05, x, y, 0.4, 0, TAU);
      }
      for (const [x, y] of [[-0.4, 0.05], [-0.14, 0.2], [-0.3, 0.3]]) pen.disc(food.gold, x, y, 0.045);
      candle(pen, 0.1, -R * 0.55, food.red);
    },
  },
  { // They do not talk, and a cactus stands between them
    size: 'small',
    seats: 2,
    guest: (i) => ({ hands: i ? [[0.85, 0.42], [0.95, -0.3]] : [[0.9, 0.35], [1.0, -0.4]], lean: -0.15, look: i ? 1.1 : -1.1, no: 'plate' }),
    middle: (pen, { look, food }) => {
      pen.disc(shadow(look), 0.1, 0.14, 0.72);
      pen.ball(food.red, 0, 0, 0.66);
      pen.disc(food.brown, 0, 0, 0.54);
      const flesh = food.green;
      for (const [x, y, r] of [[0, 0, 0.4], [0.32, 0.24, 0.2], [-0.3, 0.26, 0.17]]) {
        pen.ball(flesh, x, y, r);
        for (let k = 0; k < 8; k++) {
          pen.line(deep(look, flesh, 0.35), 0.03, [x, y], polar(r * 0.85, k * 0.785, x, y));
          pen.line(look.pale, 0.03, polar(r * 0.8, k * 0.785 + 0.39, x, y), polar(r * 1.25, k * 0.785 + 0.39, x, y));
        }
      }
      pen.ball(near(look, 350, 0.6), 0, 0, 0.13);
      for (const s of [-1, 1]) glass(pen, s * 0.55, -1.1 * s, food.blue);
    },
  },
  { // Breakfast in the evening
    size: 'small',
    seats: 3,
    from: 1.2,
    guest: (i, { metal }) => ({ hands: [[1.05, -0.7], [1.5, 0.45]], held: eat(metal, i === 1), child: i === 2, look: i ? 0.3 : -0.2 }),
    middle: (pen, { food, china }) => {
      pen.ball(china, 0, 0, 0.36);
      pen.ball(food.brown, 0, 0, 0.26);
      pen.disc(food.cream, 0.02, -0.03, 0.09);
    },
  },
];

/** The steps of a waiter tell that he has been here before */
function drawSteps(pen: Pen, floor: string, roll: number) {
  const step = distinct(floor, [lerpColor(floor, pen.look.ink, 0.45), lerpColor(floor, pen.look.pale, 0.5)], 60);
  const line: Dot[] = [[-0.9, 0], [-2.1, -0.5], [-2.7, -1.7], [-1.6, -2.4], [-0.9, -1.4], [-2.0, 0.2], [-4, 0.9 + roll], [-6, 0.4], [-8.4, 1.4 - roll * 3]];
  const spots = sampleLimb(line, [1], 3);
  spots.slice(1).forEach(([x, y], i) => {
    const turn = Math.atan2(y - spots[i][1], x - spots[i][0]);
    const s = i % 2 ? 0.22 : -0.22;
    pen.disc(step, x - Math.sin(turn) * s, y + Math.cos(turn) * s, 0.21, 0.11, turn);
  });
}

/** A waiter with a full tray who has lost his way */
function drawWaiter(pen: Pen, look: Look, guest: Guest, food: Food, metal: string, floor: string, roll: number) {
  const suit = { ...guest, top: lerpColor(look.ink, look.pale, look.night ? 0.3 : 0.1), trim: look.pale, sleeve: 0.92 };
  pen.disc(shadow(look), 0.1, 0.24, 1.0, 1.15);
  for (const s of [-1, 1]) pen.ball(suit.top, s * 0.55, s * 0.4, 0.34, 0.2);
  pen.blob(suit.top, [[0.42, -0.42], [0.36, -0.86], [0.02, -1.04], [-0.34, -0.88], [-0.5, -0.45], [-0.5, 0.45], [-0.34, 0.88], [0.02, 1.04], [0.36, 0.86], [0.42, 0.42]]);
  pen.poly(look.pale, [[0.44, -0.34], [0.1, 0], [0.44, 0.34]]);
  for (const s of [-1, 1]) pen.poly(food.red, [[0.52, 0], [0.62, s * 0.24], [0.42, s * 0.2]]);
  drawArms(pen, suit, { hands: [[1.15, -1.0], [0.45, 1.5]] });
  pen.at(1.25, -1.25, 1, (tray) => {
    tray.disc(shadow(look), 0.2, 0.3, 0.98);
    tray.ball(metal, 0, 0, 0.95);
    tray.arc(light(look, metal, 0.5), 0.07, 0, 0, 0.82, 0, TAU);
    glass(tray, -0.38, -0.3, food.red);
    glass(tray, 0.36, -0.36, food.gold);
    glass(tray, -0.36, 0.38, food.green);
    tray.at(0.34, 0.34, 0.4, (cake) => {
      cake.ball(look.pale, 0, 0, 1);
      DISHES[7](cake, food);
    });
  });
  drawTopHead(pen, { ...suit, style: roll < 0.5 ? 0 : 4 }, 0, 0.7);
  // Stars and a spiral: he turns round once more
  pen.stroke(distinct(floor, [food.red, look.pale, look.ink], 80), 0.1, (c) => {
    for (let i = 0; i <= 22; i++) c.lineTo(...polar(0.05 + i * 0.016, i * 0.62, 1.0, 1.75));
  });
}

/** Two large, four medium and five small tables and three waiters that fit into a block which repeats: x, y and the kind */
const BLOCK: Dot = [36.21, 24.14];
const PLACES: readonly (readonly [number, number, 0 | 1 | 2 | 3])[] = [
  [16.92, 21.66, 0], [35.38, 8.38, 0],
  [24.63, 5.53, 1], [9.62, 13.27, 1], [26.81, 16.54, 1], [5.82, 21.78, 1],
  [15.21, 7.25, 2], [34.69, 18.28, 2], [19.94, 12.24, 2], [30.46, 23.88, 2], [8.57, 5.24, 2],
  [25.13, 23.01, 3], [35.88, 24.13, 3], [3.35, 15.61, 3],
];

// scheme-mode: semantic — bg for the floor, foregrounds for cloths, clothes and meals
export const roundTableDinners: PatternGenerator = {
  name: 'round-table-dinners',
  displayName: 'Round Table Dinners',
  description:
    'Round tables seen from above, and at every table another evening: a family with nine opinions, a first meeting, a chess club that forgot the food, a dragon with a napkin, a cake that all look at, and a lost waiter.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tableSize = getParam(options, paramDefs, 'tableSize');
    const meals = getParam(options, paramDefs, 'meals');
    const company = getParam(options, paramDefs, 'company');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    // One unit is the short side of the picture
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 1, 190);
    const [firstStory, storyStep, firstHue, tilt, slideX, slideY, flip] = rolls(forkRand(rand), 7);
    const stride = pick([1, 3, 5], storyStep);
    const body = 0.053 * tableSize;
    const placeAt = forkPlaces(rand);

    // The floor
    const wood = single ? lerpColor(bg, ink, night ? 0 : 0.1) : night ? toned(look, lerpColor(bg, pick(brights, firstHue), 0.4), 0.16) : lerpColor(bg, within(look, pick(brights, firstHue), 0.62, 0.8), 0.5);
    const wood2 = lerpColor(wood, pale, night ? 0.08 : 0.36);
    const floor = lerpColor(wood, wood2, 0.5);
    const tile = 0.105 * tableSize;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.save();
    ctx.rotate(Math.PI / 4 + (tilt - 0.5) * 0.3);
    const pen = new Pen(ctx, look, unit, 0.0022);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const far = Math.hypot(halfX, halfY);
    const inside = pictureTest({ width, height }, { unit, angle: Math.PI / 4 + (tilt - 0.5) * 0.3 });
    pen.flat(wood, -far - 0.1, -far - 0.1, far * 2 + 0.2, far * 2 + 0.2);
    const n = Math.ceil(far / tile);
    for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) if ((i + j) % 2 === 0 && inside((i + 0.5) * tile, (j + 0.5) * tile, tile)) pen.flat(wood2, i * tile, j * tile, tile, tile);
    const dot = lerpColor(wood, night ? pale : ink, 0.2);
    for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) if (inside(i * tile, j * tile, tile)) pen.flat(dot, i * tile - tile * 0.09, j * tile - tile * 0.09, tile * 0.18, tile * 0.18);
    ctx.restore();

    const paints = brights.map((color) => within(look, color, night ? 0.5 : 0.42, 0.68));
    const food: Food = {
      gold: single ? lerpColor(ink, pale, 0.7) : near(look, 42, 0.7),
      red: single ? lerpColor(ink, pale, 0.34) : near(look, 8, 0.46),
      green: single ? lerpColor(ink, pale, 0.46) : near(look, 135, 0.5),
      cream: lerpColor(pale, single ? ink : near(look, 40, 0.8), 0.1),
      brown: single ? lerpColor(ink, pale, 0.24) : lerpColor(near(look, 22, 0.34), ink, 0.15),
      blue: single ? lerpColor(ink, pale, 0.56) : near(look, 205, 0.56),
    };
    const metal = lerpColor(ink, pale, 0.7);
    const bySize = (['large', 'medium', 'small'] as const).map((size) => STORIES.filter((story) => story.size === size));

    // Blocks of tables that fit into each other, on a turned plane
    const lean = (tilt - 0.5) * 1.3;
    const mirror = flip < 0.5 ? -1 : 1;
    const [cos, sin] = [Math.cos(lean), Math.sin(lean)];
    const shows = pictureTest({ width, height }, { unit });
    const [blockX, blockY] = [BLOCK[0] * body, BLOCK[1] * body];
    const spots: { x: number; y: number; kind: number; serial: number; rand: Rand }[] = [];
    const span = Math.hypot(halfX, halfY) + 7 * body;
    const [colsFrom, colsTo] = [Math.floor(-span / blockX - 1), Math.ceil(span / blockX)];
    const [rowsFrom, rowsTo] = [Math.floor(-span / blockY - 1), Math.ceil(span / blockY)];
    for (let row = rowsFrom; row <= rowsTo; row++) for (let col = colsFrom; col <= colsTo; col++) PLACES.forEach(([px, py, kind], i) => {
      const [u, v] = [(px * body + (col + slideX) * blockX) * mirror, py * body + (row + slideY) * blockY];
      const [x, y] = [u * cos - v * sin, u * sin + v * cos];
      if (!shows(x, y, 8 * body)) return;
      const nth = PLACES.slice(0, i).filter((place) => place[2] === kind).length;
      const many = PLACES.filter((place) => place[2] === kind).length;
      spots.push({ x, y, kind, serial: nth + (col * stride + row * (stride + 1)) * many, rand: placeAt(row, col, i) });
    });
    const waiters = spots.filter(({ kind }) => kind === 3).map(({ x, y, rand: own }) => {
      const [comes, roll, turn] = rolls(own, 3);
      return { x, y, comes: comes < company, roll, turn: turn * TAU, guest: guestOf(look, own, floor, '') };
    });
    for (const { x, y, comes, roll, turn } of waiters) if (comes) pen.at(x, y, body, (p) => drawSteps(p, floor, roll), turn);
    for (const { x, y, comes, roll, turn, guest } of waiters) if (comes) pen.at(x, y, body * 0.92, (p) => drawWaiter(p, look, guest, food, metal, floor, roll), turn, false, 0.045);

    for (const item of spots.filter(({ kind }) => kind < 3)) {
      const { x, y } = item;
      const own = rolls(item.rand, 15);
      const list = bySize[item.kind];
      const story = list[wrap(item.serial + Math.floor(firstStory * 12), list.length)];
      const R = { large: 4.75, medium: 3.05, small: 1.85 }[story.size];
      const hue = Math.floor(own[0] * paints.length + firstHue * 3);
      const pale2 = own[1] < 0.42;
      const main = paints[hue % paints.length];
      const base = pale2 ? lerpColor(pale, main, 0.08) : main;
      const second = pale2 ? main : lerpColor(main, pale, 0.42);
      const third = distinct(base, [paints[(hue + 1) % paints.length], pale, ink], 90);
      const evening: Evening = { look, R, food, metal, china: lerpColor(pale, paints[(hue + 2) % paints.length], 0.06), cloth: base, rim: paints[(hue + 2) % paints.length], paints: [paints[(hue + 1) % paints.length], ...paints], own };
      const turn = own[14] * TAU;
      const from = story.from ?? 0;
      const chair = distinct(floor, [single ? lerpColor(ink, pale, 0.5) : near(look, 30, 0.44), paints[(hue + 1) % paints.length]], 60);
      const seats = Array.from({ length: story.seats }, (_, i) => {
        const guest = guestOf(look, item.rand, floor, base);
        guest.chair = chair;
        const reach = story.guest(i, evening);
        const stays = i < 1 || own[(i + 3) % 14] < company * 1.12;
        if (reach?.child) guest.child = true;
        if (reach?.style !== undefined) guest.style = reach.style;
        return { a: from + (i / story.seats) * TAU, guest, reach: stays ? reach : null, invited: reach !== null };
      });
      pen.at(x, y, body, (table) => {
        const at = (a: number, draw: (pen: Pen) => void, size = 1) => table.at(...polar(R + 0.62, a), size, draw, a + Math.PI);
        story.below?.(table, evening);
        for (const { a, guest, reach } of seats) {
          if (reach) at(a, (p) => drawBody(p, guest), guest.child ? 0.84 : 1);
          else at(a, (p) => {
            p.box(deep(look, chair, 0.12), -0.95, -0.7, 1.3, 1.4, 0.3);
            p.limb(chair, [[-0.78, -0.8], [-1.08, -0.4], [-1.08, 0.4], [-0.78, 0.8]], [0.13, 0.13, 0.13, 0.13]);
          });
        }
        table.disc(shadow(look), 0.22, 0.34, R + 0.1);
        // The cloth hangs over the edge
        table.form(deep(look, base, 0.2), (c) => traceSmooth(c, Array.from({ length: 36 }, (_, i): Dot => polar(R + (i % 2 ? 0.14 : 0.02), (i / 36) * TAU))));
        const round = (c: Ctx) => c.arc(0, 0, R, 0, TAU);
        table.form(base, round, 0.02);
        table.clip(round, () => table.at(0, 0, R, (p) => CLOTHS[Math.floor(own[2] * CLOTHS.length)](p, base, second, third)));

        for (const [i, { a, reach, invited }] of seats.entries()) if (invited && !reach?.no) {
          const small = story.size === 'small';
          table.at(...polar(R - (small ? 0.78 : 1.02), a), small ? 0.56 : 0.72, (p) => {
            plate(p, evening.china, evening.rim);
            const dish = Math.floor(own[3] * 11) + i * (story.size === 'large' ? 1 : 4);
            if (own[(i + 5) % 14] < meals) DISHES[dish % DISHES.length](p, food);
          }, a + Math.PI / 2);
          if (!small && own[(i + 7) % 14] < meals) glass(table, ...polar(R - 0.85, a + 1.18 / R), i % 2 ? food.red : food.blue);
        }
        story.middle(table, evening);
        if (meals > 0.45) crumbs(table, evening.china, R - 0.4, 7, own[6] * 6);
        for (const { a, guest, reach } of seats) if (reach) at(a, (p) => {
          drawArms(p, guest, reach);
          drawTopHead(p, guest, reach.lean, reach.look);
        }, guest.child ? 0.84 : 1);
        story.after?.(table, evening);
      }, turn, false, 0.045);
    }
    ctx.restore();
  },
};
