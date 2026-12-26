import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'birdSize', label: 'Bird Size', min: 0.85, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'swarmTurns', label: 'Swarm Turns', min: 0.5, max: 3, step: 0.25, defaultValue: 1.25 },
  { type: 'slider', key: 'featherTones', label: 'Feather Tones', min: 2, max: 6, step: 1, defaultValue: 5 },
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

interface Scene {
  pen: Pen;
  /** Half the picture, in units */
  hx: number;
  hy: number;
  /** Whether a circle can show in the picture */
  see: (x: number, y: number, radius: number) => boolean;
}

/** An endless plane around the middle of the canvas. The caller restores the context. */
function openScene(options: PatternOptions, ctx: Ctx, look: Look, unit: number, rim: number): Scene {
  ctx.save();
  ctx.translate(options.width / 2, options.height / 2);
  ctx.scale(unit, unit);
  const [hx, hy] = [options.width / 2 / unit, options.height / 2 / unit];
  return { pen: new Pen(ctx, look, unit, rim), hx, hy, see: (x, y, radius) => Math.abs(x) < hx + radius && Math.abs(y) < hy + radius };
}

/** The numbers below `count` in a random order. Draws one number. */
function deckOf(rand: Rand, count: number): number[] {
  const random = forkRand(rand);
  const deck = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

/** Whole numbers whose places `from + i * step` can show */
const repeats = (from: number, step: number, half: number, margin = step): number[] => {
  const first = Math.ceil((-half - margin - from) / step);
  return Array.from({ length: Math.max(0, Math.floor((half + margin - from) / step) - first + 1) }, (_, i) => first + i);
};

/** One colour, greys or one hue only: things must differ in brightness then. */
function fewHues({ brights, single }: Look): boolean {
  const hues = brights.map((color) => rgbToHsl(...hexToRgb(color))).filter(({ s }) => s > 12);
  return single || hues.every(({ h }) => Math.abs(((h - hues[0].h + 540) % 360) - 180) < 32);
}

type Tone = (hue: number, level: number, plain?: number) => string;

/** Tints by hue and brightness. A palette with few hues takes `plain` as the brightness, so that parts still differ. */
function toneOf(look: Look): Tone {
  const few = fewHues(look);
  return (hue, level, plain = level) => (few ? toned(look, look.brights[0], plain) : near(look, hue, level));
}

/**
 * One outline fills the plane. A bird that flies to the left lies in a cell WIDE
 * long and 1 high. The next row holds its mirror image, moved by one row, so the
 * gap under a row of birds is a row of birds that fly to the right.
 */
const WIDE = 1.62;
const TURN = 1.96;
/** A corner of the outline, and how far the line to the next one bends to the left of its way */
type Corner = readonly [x: number, y: number, bend: number];

/** Crown, raised wing with feathers, back */
const BACK: readonly Corner[] = [[0, 0, 0.05], [0.3, -0.03, 0.09], [0.66, -0.4, 0.06], [1.06, -0.55, 0.045], [1.05, -0.36, 0.045], [1.0, -0.19, 0.045], [0.93, -0.03, -0.02], [1.2, 0.12, 0.03], [1.36, 0.03, 0.015]];
/** Forehead, beak, throat, breast */
const FRONT: readonly Corner[] = [[0, 0, -0.06], [-0.13, 0.17, -0.09], [-0.26, 0.5, 0.05], [-0.09, 0.43, -0.03], [0.02, 0.62, -0.07]];

function bent(corners: readonly Corner[], end: Dot, per: number): Dot[] {
  return corners.flatMap(([x, y, bend], i) => {
    const [u, v] = i + 1 < corners.length ? corners[i + 1] : end;
    const far = Math.hypot(u - x, v - y);
    const [mx, my] = [(x + u) / 2 + ((v - y) / far) * bend * 2, (y + v) / 2 - ((u - x) / far) * bend * 2];
    return Array.from({ length: per }, (_, k): Dot => {
      const t = k / per;
      return [mix(mix(x, mx, t), mix(mx, u, t), t), mix(mix(y, my, t), mix(my, v, t), t)];
    });
  });
}

/** The closed outline of a bird that flies to the left */
function outlineOf(per: number): Dot[] {
  const top = bent(BACK, [WIDE, 0], per);
  const front = bent(FRONT, [TURN - WIDE, 1], per);
  const under = [...top, [WIDE, 0] as Dot].map(([x, y]): Dot => [TURN - x, y + 1]);
  return [...top, ...front.map(([x, y]): Dot => [x + WIDE, y]), ...under, ...front.slice(1).reverse()];
}

// scheme-mode: semantic — all colours in a ring of tones: the birds take one side of it, the gaps the other
export const arrowParrotSwarm: PatternGenerator = {
  name: 'arrow-parrot-swarm',
  displayName: 'Arrow Parrot Swarm',
  description:
    'The parrots fly to the left, and the gaps between them fly to the right, so nobody can agree where the south is. A sparrow is only a gap and content with that, and at the edge of the flock somebody has a headache.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const birdSize = getParam(options, paramDefs, 'birdSize');
    const turns = getParam(options, paramDefs, 'swarmTurns');
    const count = getParam(options, paramDefs, 'featherTones');

    const look = lookOf(bg, fgColors);
    const { ink, pale, single } = look;
    const tone = toneOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.172 * birdSize, 40);
    const [slideX, slideY, lean, phase, wind, mood] = rolls(forkRand(rand), 6);
    const places = forkPlaces(rand);
    const order = deckOf(rand, 5);
    const { pen, hx, hy, see } = openScene(options, ctx, look, unit, 0.03);

    const line = lerpColor(ink, tone(230, 0.14, 0.04), 0.4);
    const white = lerpColor(pale, '#ffffff', single ? 0 : 0.4);
    const bright = single ? [0.3, 0.62, 0.42, 0.72, 0.2].map((by) => lerpColor(ink, pale, by)) : [tone(6, 0.5, 0.5), tone(200, 0.42, 0.3), tone(44, 0.7, 0.8), tone(155, 0.46, 0.42), tone(300, 0.44, 0.24)];
    const strong = order.map((i) => bright[i]);
    // A ring of tones: what is opposite always differs strongly
    const deepOnes = [line, ...strong.slice(0, count - 1).map((color) => toned(look, color, 0.3))];
    const paleOnes = [white, ...strong.slice(0, count - 1).reverse().map((color) => toned(look, color, 0.78))];
    const ring = [...deepOnes, ...paleOnes];
    const half = ring.length / 2;
    const beakOf = (base: string) => distinct(base, [tone(40, 0.72, 0.86), tone(12, 0.5, 0.4), white, line], 110);

    const [offX, offY] = [slideX * WIDE, slideY * 2];
    const tilt = -0.9 + lean * 1.8;
    const [dx, dy] = [Math.cos(tilt), Math.sin(tilt)];
    const swell = 0.3 + wind * 0.25;
    /** The flock flies in long waves; the same bend for all keeps the edges shared */
    const flow = ([x, y]: Dot): Dot => [x, y + swell * Math.sin(x * 0.42 + phase * 6)];
    const per = unit > 70 ? 5 : unit > 30 ? 3 : 2;
    const outline = outlineOf(per);
    const wings: Dot[][] = [
      [[0.42, 0.06], [0.68, -0.16], [0.97, -0.44]],
      [[0.48, 0.17], [0.7, 0.02], [0.92, -0.25]],
      [[0.56, 0.27], [0.72, 0.18], [0.84, -0.04]],
    ];

    for (const row of repeats(offY, 1, hy, 1.6)) for (const col of repeats(offX, WIDE, hx, WIDE * 1.4)) {
      const left = wrap(row, 2) === 0;
      const place = ([x, y]: Dot): Dot => flow([(left ? x : TURN - x) + offX + col * WIDE, y + offY + row]);
      const [cx, cy] = place([0.8, 0.5]);
      if (!see(cx, cy, 1.25)) continue;
      const own = rolls(places(row, col), 5);
      const along = ((cx * dx + cy * dy) / 6.2) * turns * half * 0.5 + Math.sin((cx * dy - cy * dx) * 0.5 + phase * 9) * 0.45;
      const step = Math.floor(along + 40 * half);
      const base = ring[wrap(step + (left ? 0 : half), ring.length)];
      const other = ring[wrap(step + (left ? half : 0), ring.length)];
      const points = outline.map(place);
      const trace = (c: Ctx) => {
        for (const point of points) c.lineTo(...point);
        c.closePath();
      };
      pen.form(base, trace, 0.028, other);
      const through = (color: string, width: number, ...path: Dot[]) => pen.curve(color, width, path.map(place));
      const inner = lerpColor(base, other, 0.42);

      const sparrow = !left && own[0] < 0.045;
      if (sparrow) {
        // Only a gap, and content: a small brown bird sits in the space
        const coat = distinct(base, [tone(28, 0.4, 0.4), tone(28, 0.62, 0.7)], 70);
        pen.at(...place([0.78, 0.42]), 1, (p) => {
          p.poly(deep(look, coat, 0.2), [[-0.16, 0.08], [-0.5, 0.0], [-0.46, 0.14], [-0.14, 0.2]]);
          p.blob(coat, [[0.3, -0.02], [0.2, -0.2], [0, -0.16], [-0.24, 0.06], [-0.12, 0.26], [0.14, 0.24]]);
          p.disc(light(look, coat, 0.6), 0.1, 0.12, 0.13, 0.1);
          p.poly(beakOf(base), [[0.28, -0.1], [0.42, -0.05], [0.28, -0.01]]);
          p.arc(line, 0.03, 0.19, -0.07, 0.04, Math.PI, TAU);
          p.curve(deep(look, coat, 0.45), 0.03, [[-0.2, 0.06], [-0.04, 0.0], [0.06, 0.1]]);
          for (const s of [-0.02, 0.08]) p.line(line, 0.026, [s, 0.25], [s, 0.34]);
        });
        continue;
      }
      // Beak, face, wing feathers, tail
      const beak = beakOf(base);
      const nose = bent(FRONT.slice(1, 4), [-0.09, 0.43], per);
      pen.form(beak, (c) => {
        for (const point of nose.slice(0, -per)) c.lineTo(...place(point));
        c.quadraticCurveTo(...place([0.03, 0.34]), ...place([-0.09, 0.15]));
        c.closePath();
      }, 0.02, line);
      const face = distinct(base, [lerpColor(other, base, 0.18), white, line], 80);
      const [ex, ey] = place([0.07, 0.2]);
      pen.disc(face, ex, ey, 0.115, 0.125);
      const aside = left ? -1 : 1;
      if (own[1] < 0.06 + mood * 0.05) {
        // A headache: the eye turns, stars go round
        pen.curve(distinct(face, [line, white], 90), 0.03, Array.from({ length: 11 }, (_, i) => polar(0.015 + i * 0.008, i * 1.1, ex, ey)));
        for (const a of [-2.4, -1.6, -0.8]) {
          const [sx, sy] = polar(0.2, a, ex + 0.06, ey - 0.02);
          pen.facet(beak, ...Array.from({ length: 8 }, (_, i): Dot => polar(i % 2 ? 0.022 : 0.055, i * 0.785, sx, sy)));
        }
      } else if (own[1] < 0.22) pen.arc(distinct(face, [line, white], 90), 0.035, ex, ey + 0.02, 0.055, Math.PI, TAU);
      else {
        pen.disc(white, ex, ey, 0.075, 0.08);
        pen.disc(line, ex + aside * 0.02, ey + 0.01, 0.045, 0.05);
        pen.disc(white, ex + aside * 0.035, ey - 0.012, 0.014);
      }
      for (const wing of wings) through(inner, 0.032, ...wing);
      if (own[2] < 0.5) through(inner, 0.05, [0.24, 0.5], [0.4, 0.66], [0.62, 0.8]);
      else for (const [x, y] of [[0.3, 0.5], [0.44, 0.62], [0.34, 0.72], [0.56, 0.74]]) pen.disc(inner, ...place([x, y]), 0.032);
      through(inner, 0.03, [1.12, 0.34], [1.3, 0.24], [1.42, 0.14]);
      through(inner, 0.03, [1.1, 0.46], [1.36, 0.68], [1.62, 0.86]);
    }
    ctx.restore();
  },
};
