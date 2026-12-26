import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sailSize', label: 'Sail Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'waveRows', label: 'Wave Rows', min: 1, max: 4, step: 1, defaultValue: 2 },
  { type: 'slider', key: 'crews', label: 'Crews', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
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

// ── Paints ─────────

/** Named tones. A palette with one colour gets steps between dark and light instead. */
interface Paints {
  red: string;
  orange: string;
  coral: string;
  gold: string;
  lime: string;
  green: string;
  teal: string;
  blue: string;
  plum: string;
  pink: string;
  brown: string;
  wood: string;
  cream: string;
  white: string;
  grey: string;
  line: string;
  /** Strong tones for clothes and paint, next to each other always different */
  gay: readonly string[];
}

function paintsOf(look: Look): Paints {
  const { ink, pale, single } = look;
  const tone = (hue: number, level: number, alone: number) => (single ? lerpColor(ink, pale, alone) : near(look, hue, level));
  const white = single ? pale : lerpColor(pale, '#ffffff', 0.45);
  const [red, gold, blue, green, plum, coral, teal] = [tone(4, 0.5, 0.42), tone(44, 0.72, 0.82), tone(212, 0.4, 0.3), tone(140, 0.46, 0.55), tone(300, 0.42, 0.36), tone(18, 0.66, 0.7), tone(180, 0.56, 0.62)];
  return {
    red,
    orange: tone(22, 0.62, 0.66),
    coral,
    gold,
    lime: tone(80, 0.7, 0.78),
    green,
    teal,
    blue,
    plum,
    pink: tone(350, 0.72, 0.74),
    brown: tone(22, 0.34, 0.3),
    wood: tone(32, 0.56, 0.58),
    cream: single ? lerpColor(ink, pale, 0.92) : lerpColor(near(look, 42, 0.88), pale, 0.5),
    white,
    grey: lerpColor(ink, pale, 0.52),
    line: single ? ink : lerpColor(ink, near(look, 20, 0.2), 0.3),
    gay: [red, gold, blue, coral, green, white, plum, teal],
  };
}

const LANE = 1.02;
const WIDE = 1.5;

// scheme-mode: semantic — bg tints the sky, all foreground colours are sails, boats and water
export const triangleBoatRegatta: PatternGenerator = {
  name: 'triangle-boat-regatta',
  displayName: 'Triangle Boat Regatta',
  description:
    'A regatta made only of triangles. Every sail is one, every wave is one, and the shark is one and nobody has noticed. A round buoy is the only rebel, and even the wind has corners.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const sailSize = getParam(options, paramDefs, 'sailSize');
    const waveRows = Math.round(getParam(options, paramDefs, 'waveRows'));
    const crews = getParam(options, paramDefs, 'crews');

    const look = lookOf(bg, fgColors);
    const { night, single, ink, pale } = look;
    const paints = paintsOf(look);
    const { red, orange, gold, green, plum, coral, white, line, cream, blue, teal, grey } = paints;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.24, 54);
    const [slideX, slideY, first, firstPaint] = rolls(forkRand(rand), 4);
    const boatAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [x0, long] = [-halfX - 0.1, halfX * 2 + 0.2];
    const [offX, offY] = [(slideX - 0.5) * WIDE * 4, (slideY - 0.5) * LANE];
    const deepSea = single ? lerpColor(ink, pale, night ? 0.24 : 0.5) : lerpColor(near(look, 210, night ? 0.24 : 0.46), bg, 0.06);
    const paleSea = single ? lerpColor(ink, pale, night ? 0.36 : 0.66) : lerpColor(near(look, 190, night ? 0.32 : 0.66), bg, 0.1);
    const seas = [deepSea, lerpColor(deepSea, paleSea, 0.5), paleSea, lerpColor(deepSea, paleSea, 0.75), lerpColor(deepSea, paleSea, 0.25)];
    pen.flat(seas[0], x0, -halfY - 0.1, long, halfY * 2 + 0.2);
    const sails = [red, gold, white, green, coral, plum, orange, cream, line, teal];

    for (let row = Math.floor((-halfY - offY) / LANE) - 1; row * LANE + offY - LANE * 1.9 < halfY; row++) {
      const y = row * LANE + offY;
      const shift = offX + row * 0.83;
      const sea = seas[wrap(row, 5)];
      const [r0, r1] = [Math.floor((x0 - shift) / WIDE) - 1, Math.ceil((halfX - shift) / WIDE) + 1];
      /** Things of this lane stand behind the first row of its waves */
      for (let i = r0; i <= r1; i++) {
        const own = rolls(boatAt(row, i), 9);
        const serial = i * 3 + row * 7 + Math.floor(first * 40);
        const x = (i + 0.5 + (own[0] - 0.5) * 0.2) * WIDE + shift;
        const kind = wrap(i * 2 + row * 3 + Math.floor(first * 9), 9);
        const behind = seas[wrap(row - 1, 5)];
        const tone = (k: number, against: string) => distinct(against, [sails[wrap(k + Math.floor(firstPaint * 10), 10)], sails[wrap(k * 3 + 1, 8)], white, line], 60);
        if (kind === 4) {
          // The shark. Nobody has noticed.
          const skin = distinct(behind, [grey, line, white], 60);
          pen.poly(skin, [[x - 0.34, y], [x + 0.18, y - 0.62], [x + 0.3, y]]);
          pen.poly(lerpColor(skin, ink, 0.25), [[x + 0.18, y - 0.62], [x + 0.3, y], [x + 0.06, y]]);
          pen.poly(skin, [[x - 0.72, y], [x - 0.8, y - 0.26], [x - 0.5, y]]);
          for (const dx of [0, 0.11]) pen.disc(distinct(skin, [ink, pale], 80), x - 0.04 + dx, y - 0.16, 0.027);
          continue;
        }
        if (kind === 7) {
          // The only rebel
          const buoy = distinct(behind, [red, white], 70);
          const at: Dot = [x, y - 0.12];
          pen.disc(buoy, at[0], at[1], 0.27);
          pen.clip((c) => c.arc(at[0], at[1], 0.27, 0, TAU), () => pen.flat(distinct(buoy, [white, ink], 80), x - 0.3, at[1] - 0.03, 0.6, 0.12));
          for (const dx of [-0.07, 0.07]) pen.disc(distinct(buoy, [ink, pale], 80), x + dx, at[1] - 0.12, 0.028);
          pen.poly(distinct(behind, [gold, white], 60), [[x - 0.07, at[1] - 0.25], [x + 0.07, at[1] - 0.25], [x, at[1] - 0.42]]);
          // A gull keeps it company
          pen.poly(white, [[x + 0.44, y - 0.66], [x + 0.74, y - 0.86], [x + 0.64, y - 0.62]]);
          pen.poly(lerpColor(white, ink, 0.2), [[x + 0.6, y - 0.62], [x + 0.86, y - 0.82], [x + 0.78, y - 0.58]]);
          pen.poly(distinct(behind, [orange, pale], 60), [[x + 0.44, y - 0.66], [x + 0.35, y - 0.62], [x + 0.47, y - 0.61]]);
          continue;
        }
        const size = sailSize * [0.72, 1.12, 0.86, 1.02, 0.94][wrap(serial, 5)] * (0.94 + own[1] * 0.12);
        const heel = 0.05 + own[2] * 0.09;
        pen.at(x, y - 0.06, size, (p) => {
          const main = tone(serial, behind);
          const fore = distinct(behind, [tone(serial + 3, main), white, line], 60);
          const hull = distinct(behind, [tone(serial + 5, main), red, line, white], 50);
          const plan = Math.floor(own[3] * 4);
          const tall = 1.18 + own[4] * 0.2;
          if (plan === 0) {
            p.poly(main, [[-0.04, -0.24], [-0.04, -tall], [-0.62, -0.24]]);
            p.poly(fore, [[0.03, -0.24], [0.03, -tall * 0.86], [0.46, -0.24]]);
          } else if (plan === 1) {
            p.poly(main, [[-0.5, -0.24], [0.1, -tall], [0.42, -0.24]]);
            p.poly(fore, [[-0.5, -0.24], [0.1, -tall], [-0.04, -0.24]]);
          } else if (plan === 2) {
            // A sail out of four triangles
            const [a, b, c]: Dot[] = [[-0.56, -0.24], [0.02, -tall], [0.5, -0.24]];
            const [ab, bc, ca] = [between(a, b, 0.5), between(b, c, 0.5), between(c, a, 0.5)];
            p.poly(main, [a, b, c]);
            p.poly(fore, [ab, bc, ca]);
          } else {
            p.poly(main, [[0.02, -0.24], [0.02, -tall], [0.52, -0.24]]);
            p.poly(fore, [[-0.03, -0.24], [-0.03, -tall * 0.62], [-0.44, -0.24]]);
            p.poly(distinct(behind, [tone(serial + 6, main), white], 60), [[-0.03, -tall * 0.66], [-0.03, -tall], [-0.24, -tall * 0.66]]);
          }
          p.poly(distinct(behind, [red, white, line], 60), [[0, -tall - 0.03], [0, -tall - 0.2], [-0.2, -tall - 0.11]]);
          p.poly(hull, [[-0.68, -0.2], [0.68, -0.2], [0.02, 0.34]]);
          p.poly(lerpColor(hull, ink, 0.22), [[0.02, -0.2], [0.68, -0.2], [0.02, 0.34]]);
          // The sail has two eyes, the crew are triangles too
          if (own[5] < 0.6) {
            const ex = plan === 0 ? -0.26 : plan === 3 ? 0.19 : -0.03;
            const on = plan === 0 || plan === 3 ? main : fore;
            for (const dx of [-0.065, 0.065]) p.disc(distinct(on, [ink, pale], 90), ex + dx, -0.45, 0.032);
          }
          const seats: readonly number[] = [-0.42, 0.36];
          for (const [k, dx] of seats.entries()) {
            if (own[6 + k] > crews) continue;
            const skin = pick(look.skins, own[6 + k] / 1.0001);
            const coat = distinct(main, [tone(serial + 2 + k * 3, hull), white, line], 60);
            p.poly(coat, [[dx - 0.15, -0.19], [dx, -0.46], [dx + 0.15, -0.19]]);
            p.poly(skin, [[dx - 0.12, -0.56], [dx + 0.12, -0.56], [dx, -0.34]]);
            p.poly(distinct(skin, [[red, gold, green][wrap(serial + k, 3)], coral, pale, ink], 60), [[dx - 0.1, -0.55], [dx + 0.1, -0.55], [dx + 0.03, -0.8]]);
            for (const s of [-0.035, 0.035]) p.disc(distinct(skin, [ink, pale], 60), dx + s, -0.51, 0.015);
          }
        }, heel * (own[8] < 0.5 ? 1 : -1));
      }
      // Wind with corners
      for (let i = r0; i <= r1; i++) {
        const [u, v] = rolls(boatAt(row, i, 1), 2);
        const x = (i + u) * WIDE + shift;
        if (wrap(i * 5 + row * 3, 4) === 0) pen.stroke(lerpColor(seas[wrap(row - 1, 5)], white, 0.55), 0.035, (c) => {
          for (const [dx, dy] of [[-0.3, 0], [0.12, 0], [0.24, -0.13], [0.06, -0.13]]) c.lineTo(x + dx, y - 0.86 - v * 0.1 + dy);
        });
      }
      // Waves: rows of triangles in front, each row a little lower
      const step = 0.375;
      for (let k = 0; k < waveRows; k++) {
        const top = y + (k * LANE * 0.62) / waveRows;
        const tone = k === 0 ? sea : lerpColor(sea, k % 2 ? white : ink, k % 2 ? 0.2 : 0.1);
        const move = shift + (k % 2) * step * 0.5;
        pen.form(tone, (c) => {
          c.moveTo(x0 - 1, top + LANE * 1.2);
          for (let i = Math.floor((x0 - move) / step) - 1; i * step + move < halfX + step * 2; i++) {
            c.lineTo(i * step + move, top + 0.1);
            c.lineTo((i + 0.5) * step + move, top - 0.13);
          }
          c.lineTo(halfX + 1, top + LANE * 1.2);
          c.closePath();
        }, 0);
        const crest = lerpColor(tone, white, night ? 0.24 : 0.42);
        pen.form(crest, (c) => {
          for (let i = Math.floor((x0 - move) / step) - 1; i * step + move < halfX + step; i++) {
            if (wrap(i + k, 2)) continue;
            c.moveTo((i + 0.5) * step + move, top - 0.13);
            c.lineTo((i + 0.74) * step + move, top - 0.02);
            c.lineTo((i + 0.26) * step + move, top - 0.02);
            c.closePath();
          }
        }, 0);
      }
      // Fish below, from two triangles
      for (let i = r0; i <= r1; i++) {
        const [u, v, tone, come] = rolls(boatAt(row, i, 2), 4);
        if (come > 0.4 * crews + 0.1) continue;
        const [x, fy] = [(i + u) * WIDE + shift, y + 0.36 + v * 0.1];
        const s = tone < 0.5 ? 1 : -1;
        const color = distinct(sea, [pick([gold, coral, red, white], tone), blue], 70);
        pen.poly(color, [[x - s * 0.02, fy - 0.1], [x - s * 0.02, fy + 0.1], [x + s * 0.2, fy]]);
        pen.poly(color, [[x - s * 0.13, fy - 0.08], [x - s * 0.13, fy + 0.08], [x + s * 0.02, fy]]);
        pen.disc(distinct(color, [ink, pale], 80), x + s * 0.08, fy - 0.015, 0.018);
      }
    }
    ctx.restore();
  },
};
