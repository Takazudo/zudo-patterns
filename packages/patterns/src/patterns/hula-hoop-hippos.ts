import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'hoopSize', label: 'Hoop Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'hippoSize', label: 'Hippo Size', min: 0.8, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spinners', label: 'Spinners', min: 0.3, max: 1, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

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

// ── Animals ─────────

/** Places of cells that can show in the picture, for rows that are moved sideways */
const span = (half: number, offset: number, step: number, more = 1): [number, number] => [Math.floor((-half - offset) / step) - more, Math.ceil((half - offset) / step) + more];

/** Puts the origin in the middle of the picture, scales by `unit` and tells how far one can see */
function openStage(ctx: Ctx, { width, height }: { width: number; height: number }, look: Look, unit: number, rim = 0.012): { pen: Pen; halfX: number; halfY: number } {
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.scale(unit, unit);
  return { pen: new Pen(ctx, look, unit, rim), halfX: width / 2 / unit, halfY: height / 2 / unit };
}/** How bright a colour is between ink (0) and pale (1) */

/** Like `near`, but clear instead of milky: the hue keeps its strength when it gets lighter */
function vivid(look: Look, hue: number, level: number, most = 54): string {
  if (look.single) return toned(look, look.brights[0], level);
  const { h, s } = rgbToHsl(...hexToRgb(nearestHue(look.brights, hue)));
  return rgbToHex(...hslToRgb(h, Math.min(s, most), 8 + level * 86));
}

// ── Hippos. They stand on y = 0, from the front, about 2.5 high. ─────────

interface Hide {
  skin: string;
  belly: string;
  pink: string;
}

type Face = 'laugh' | 'shut' | 'bored' | 'open';

interface Dance {
  /** Ends of both arms */
  arms: readonly [Dot, Dot];
  /** The hips go to one side, the head to the other */
  sway: number;
  /** One foot is up */
  kick?: number;
  face: Face;
}

function hippo(pen: Pen, { skin, belly, pink }: Hide, { arms, sway, kick = 0, face }: Dance) {
  const { look } = pen;
  const { ink, pale } = look;
  const nail = light(look, skin, 0.6);
  for (const s of [-1, 1]) {
    const up = kick === s;
    const [fx, fy] = up ? [s * 0.98, -0.36] : [s * 0.42, -0.06];
    pen.limb(skin, [[sway + s * 0.4, -0.62], [fx, fy]], [0.32, 0.27]);
    for (const k of [-1, 0, 1]) pen.disc(nail, fx + k * 0.13, fy + 0.15, 0.055, 0.045);
  }
  pen.ball(skin, sway, -0.98, 0.98, 0.84);
  pen.disc(belly, sway, -0.88, 0.66, 0.62);
  pen.arc(deep(look, belly, 0.3), 0.035, sway, -0.72, 0.05, 0, Math.PI);
  for (const [i, s] of [-1, 1].entries()) pen.limb(skin, [[sway * 0.6 + s * 0.68, -1.42], between([s * 0.98, -1.34], arms[i], 0.42), arms[i]], [0.23, 0.2, 0.17]);
  const hx = -sway * 0.7;
  pen.at(hx, -1.86, 1, (p) => {
    for (const s of [-1, 1]) {
      p.ball(skin, s * 0.46, -0.5, 0.15, 0.17);
      p.disc(pink, s * 0.46, -0.48, 0.075, 0.09);
    }
    p.ball(skin, 0, -0.16, 0.56, 0.5);
    for (const s of [-1, 1]) {
      if (face === 'laugh' || face === 'shut') p.arc(ink, 0.055, s * 0.22, face === 'laugh' ? -0.22 : -0.34, 0.09, face === 'laugh' ? Math.PI : 0, face === 'laugh' ? TAU : Math.PI);
      else {
        p.ball(pale, s * 0.22, -0.3, 0.13, 0.15);
        p.disc(ink, s * 0.2, face === 'bored' ? -0.25 : -0.29, 0.06, 0.07);
        if (face === 'bored') p.form(skin, (c) => c.ellipse(s * 0.22, -0.32, 0.14, 0.13, 0, Math.PI, TAU), 0.03);
      }
    }
    // A mouth as wide as the river
    const jaw = face === 'laugh' || face === 'open';
    if (jaw) {
      p.blob(deep(look, pink, 0.5), [[-0.5, 0.2], [0.5, 0.2], [0.34, 0.6], [0, 0.68], [-0.34, 0.6]]);
      p.disc(pink, 0, 0.53, 0.22, 0.1);
      for (const s of [-1, 1]) p.flat(pale, s * 0.22 - 0.07, 0.34, 0.14, 0.15, 0.04);
    }
    p.ball(lerpColor(skin, belly, 0.55), 0, 0.14, 0.68, 0.32);
    for (const s of [-1, 1]) {
      p.disc(deep(look, skin, 0.45), s * 0.22, 0.02, 0.07, 0.05, s * 0.3);
      p.disc(pink, s * 0.5, 0.16, 0.1, 0.07);
    }
    if (!jaw) p.curve(deep(look, skin, 0.5), 0.04, [[-0.42, 0.28], [0, face === 'bored' ? 0.32 : 0.38], [0.42, 0.28]]);
  }, sway * 0.4);
}

interface Hoop {
  x: number;
  y: number;
  rx: number;
  ry: number;
  tilt: number;
  color: string;
  stripe: string;
}

/** Half of a striped ring: the far one goes behind the hippo, the near one in front of it */
function halfHoop(pen: Pen, { x, y, rx, ry, tilt, color, stripe }: Hoop, near: boolean, phase: number) {
  const { look } = pen;
  const wide = 0.15;
  const [from, to] = near ? [0, Math.PI] : [Math.PI, TAU];
  const arc = (c: Ctx, a: number, b: number) => c.ellipse(x, y, rx, ry, tilt, a, b);
  pen.stroke(deep(look, color, 0.6), wide + Math.max(0.05, 2 / pen.pixel), (c) => arc(c, from - 0.02, to + 0.02));
  pen.ctx.lineCap = 'butt';
  pen.stroke(near ? color : deep(look, color, 0.12), wide, (c) => arc(c, from - 0.03, to + 0.03));
  const n = 9;
  pen.ctx.strokeStyle = near ? stripe : deep(look, stripe, 0.12);
  pen.ctx.lineWidth = wide;
  pen.ctx.lineCap = 'butt';
  for (let i = 0; i < n; i++) {
    const a = from + ((i + phase * 0.5) / n) * Math.PI;
    pen.ctx.beginPath();
    arc(pen.ctx, a, a + (Math.PI / n) * 0.45);
    pen.ctx.stroke();
  }
}

function heron(pen: Pen, body: string, wing: string, beak: string) {
  const { ink } = pen.look;
  for (const x of [-0.06, 0.1]) pen.line(beak, 0.045, [x, -0.5], [x, 0]);
  pen.blob(body, [[-0.6, -0.62], [-0.1, -0.86], [0.26, -0.72], [0.16, -0.46], [-0.2, -0.42]]);
  pen.limb(body, [[0.14, -0.7], [0.36, -0.92], [0.16, -1.16], [0.28, -1.4]], [0.1, 0.075, 0.065, 0.09]);
  pen.blob(wing, [[-0.62, -0.6], [-0.16, -0.78], [0.1, -0.62], [-0.16, -0.5]]);
  pen.poly(beak, [[0.34, -1.47], [0.86, -1.36], [0.34, -1.34]]);
  pen.limb(ink, [[0.22, -1.47], [-0.1, -1.42]], [0.04, 0.012], 0);
  pen.disc(ink, 0.31, -1.42, 0.026);
}

// scheme-mode: semantic — hippos in soft tones, hoops in the bright colours, a flat river
export const hulaHoopHippos: PatternGenerator = {
  name: 'hula-hoop-hippos',
  displayName: 'Hula Hoop Hippos',
  description:
    'The hippos have discovered the hoop, and the river has waves: one spins seven at once, one has not moved but its hoop turns, a heron rides along in the middle, and the smallest has the largest hoop.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const hoopSize = getParam(options, paramDefs, 'hoopSize');
    const hippoSize = getParam(options, paramDefs, 'hippoSize');
    const spinners = getParam(options, paramDefs, 'spinners');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single, brights } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.112, 23);
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const cellAt = forkPlaces(rand);
    const { pen, halfX, halfY } = openStage(ctx, options, look, unit, 0.034);
    const by = (level: number) => toned(look, brights[0], level);

    const water = single ? by(night ? 0.2 : 0.8) : night ? lerpColor(near(look, 200, 0.28), ink, 0.2) : lerpColor(vivid(look, 190, 0.76, 56), pale, 0.12);
    const waves = [lerpColor(water, single ? by(0.5) : near(look, 200, 0.5), 0.3), lerpColor(water, pale, night ? 0.14 : 0.4)];
    const reed = single ? by(night ? 0.42 : 0.44) : near(look, 145, night ? 0.4 : 0.44);
    const skins = single
      ? (night ? [by(0.62), by(0.5), by(0.72)] : [by(0.5), by(0.42), by(0.58)])
      : [lerpColor(near(look, 290, 0.54), look.pale, 0.08), lerpColor(near(look, 225, 0.5), near(look, 290, 0.5), 0.4), lerpColor(near(look, 335, 0.62), near(look, 225, 0.5), 0.3)];
    const paints = single ? [by(0.95), by(0.16), by(0.78)] : [near(look, 5, 0.56), near(look, 45, 0.8), near(look, 210, 0.42), near(look, 335, 0.64), near(look, 155, 0.48), near(look, 25, 0.68)];

    const [wide, high] = [3.5, 3.3];
    const [offX, offY] = [(slideX - 0.5) * wide, (slideY - 0.5) * high];
    pen.flat(water, -halfX, -halfY, halfX * 2, halfY * 2);
    const [r0, r1] = [Math.floor((-halfY - offY - 1.4) / high), Math.ceil((halfY - offY + 4) / high)];
    for (let row = r0; row <= r1; row++) {
      const y = offY + row * high;
      const shift = offX + wrap(row, 2) * wide * 0.5;
      const [c0, c1] = span(halfX, shift, wide);
      // Broad waves
      for (const [i, color] of waves.entries()) pen.form(color, (c) => {
        const step = wide / 2;
        const top = y - 1.5 + i * 1.3;
        c.moveTo(shift + (c0 - 1) * wide, top);
        for (let k = (c0 - 1) * 2; k < (c1 + 1) * 2; k++) c.quadraticCurveTo(shift + (k + 0.5) * step, top - 0.42, shift + (k + 1) * step, top);
        for (let k = (c1 + 1) * 2; k > (c0 - 1) * 2; k--) c.quadraticCurveTo(shift + (k - 0.5) * step, top + 0.24, shift + (k - 1) * step, top + 0.62);
        c.closePath();
      }, 0);
      for (let col = c0; col <= c1; col++) {
        const own = rolls(cellAt(col, row, 1), 6);
        const x = shift + (col + 0.5) * wide;
        for (const [i, a] of own.slice(0, 5).entries()) {
          const rx = x - 0.34 + i * 0.17;
          pen.limb(i % 2 ? reed : deep(look, reed, 0.2), [[rx, y - 0.5], [rx + (a - 0.5) * 0.2, y - 1.4], [rx + (a - 0.5) * 0.9, y - 2.1 - a * 0.5]], [0.07, 0.06, 0.012], 0);
        }
        pen.line(reed, 0.045, [x + 0.12, y - 0.5], [x + 0.18, y - 2.5]);
        pen.flat(single ? by(0.3) : near(look, 25, 0.36), x + 0.1, y - 2.74, 0.15, 0.5, 0.07);
      }
      for (const near2 of [0, 1, 2]) for (let col = c0; col <= c1; col++) {
        const x = shift + col * wide;
        if (Math.abs(x) > halfX + 3.6) continue;
        const own = rolls(cellAt(col, row), 10);
        const serial = col + row * 3 + Math.floor(first * 60);
        const kind = own[9] < spinners ? wrap(serial, 8) : 8;
        const skin = distinct(water, [skins[wrap(serial, skins.length)], ...skins], 45);
        const hide: Hide = { skin, belly: light(look, skin, 0.42), pink: single ? by(0.7) : near(look, 350, 0.66) };
        const flip = own[0] < 0.5;
        const small = kind === 4;
        const s = hippoSize * (small ? 0.66 : 1);
        const h = hoopSize;
        const paint = (i: number) => {
          const color = distinct(skin, [paints[wrap(serial + i * 2, paints.length)], ...paints], 60);
          return { color, stripe: distinct(color, [pale, paints[wrap(serial + i * 2 + 1, paints.length)], ink], 110) };
        };
        const hoop = (i: number, hx: number, hy: number, rx: number, ry: number, tilt: number): Hoop => ({ x: hx, y: hy, rx: rx * h, ry: ry * h, tilt, ...paint(i) });
        const sway = kind === 2 ? 0 : 0.1 + own[1] * 0.1;
        const hoops: Hoop[] =
          kind === 0 ? [hoop(0, -sway, -0.96, 1.72, 0.46, 0.2)]
          : kind === 1 ? Array.from({ length: 7 }, (_, i) => hoop(i, Math.sin(i * 1.7) * 0.14, -0.42 - i * 0.235, 1.42 + Math.sin(i * 2.3) * 0.2, 0.3, Math.sin(i * 1.4) * 0.13))
          : kind === 2 ? [hoop(0, 0.06, -0.92, 1.66, 0.42, -0.2)]
          : kind === 3 ? [hoop(0, 0, -1.02, 1.62, 0.44, 0.16), hoop(1, 0.05, -2.5, 0.96, 0.28, -0.12)]
          : kind === 4 ? [hoop(0, 0.08, -1.0, 2.5, 0.72, -0.16)]
          : kind === 5 ? [hoop(0, sway, -0.9, 1.6, 0.42, -0.24), hoop(1, 1.44, -2.42, 0.62, 0.3, -0.5)]
          : kind === 6 ? [hoop(0, sway, -0.7, 1.6, 0.36, 0.14), hoop(1, 0, -1.4, 1.44, 0.34, -0.14)]
          : kind === 7 ? [hoop(0, -0.1, -0.94, 1.7, 0.46, 0.26), hoop(1, -1.36, -2.3, 0.56, 0.24, 0.4), hoop(2, 1.36, -2.3, 0.56, 0.24, -0.4)]
          : [];
        const place = (draw: (p: Pen) => void) => pen.at(x, y, 1, draw, 0, flip);
        if (near2 === 0) place((p) => {
          // Rings in the water
          for (const [r, k] of [[1.5, 0.06], [1.05, 0.05]]) p.stroke(lerpColor(waves[1], pale, 0.3), k, (c) => c.ellipse(0, 0, r * s, 0.26 * r * s, 0, 0, TAU));
          for (const one of hoops) halfHoop(p, one, false, own[2]);
        });
        else if (near2 === 1) place((p) => p.at(0, 0, s, (q) => {
          if (kind === 8) {
            // Only looks on, up to the ears in the water
            q.clip((c) => c.rect(-1.4, -3.2, 2.8, 2.0), () => q.at(0, 0.4, 1, (r) => hippo(r, hide, { arms: [[-0.9, -0.8], [0.9, -0.8]], sway: 0, face: 'shut' })));
            return;
          }
          const dance: Dance =
            kind === 1 ? { arms: [[-0.86, -2.5], [0.86, -2.5]], sway, face: 'laugh' }
            : kind === 2 ? { arms: [[-1.0, -0.9], [1.0, -0.9]], sway: 0, face: 'bored' }
            : kind === 3 ? { arms: [[-1.3, -1.7], [1.3, -1.7]], sway, face: 'open' }
            : kind === 4 ? { arms: [[-1.1, -2.3], [1.1, -2.3]], sway: 0.14, face: 'laugh' }
            : kind === 5 ? { arms: [[-1.3, -1.3], [1.36, -2.24]], sway, kick: -1, face: 'laugh' }
            : kind === 6 ? { arms: [[-1.2, -2.2], [1.2, -2.2]], sway, face: 'shut' }
            : kind === 7 ? { arms: [[-1.28, -2.1], [1.28, -2.1]], sway: -0.12, kick: 1, face: 'laugh' }
            : { arms: [[-1.3, -1.5], [1.1, -2.2]], sway: -sway, kick: 1, face: 'laugh' };
          hippo(q, hide, dance);
          if (kind === 3) q.at(0.0, -2.42, 0.86, (b) => heron(b, lerpColor(pale, water, 0.1), single ? by(0.4) : near(look, 215, 0.48), single ? by(0.8) : near(look, 40, 0.7)));
        }));
        else place((p) => {
          for (const one of hoops) halfHoop(p, one, true, own[2]);
          if (kind === 2) for (const m of [-1, 1]) for (const d of [0, 0.2]) p.stroke(pale, 0.05, (c) => c.ellipse(0.06, -0.92, 1.94 * h + d, 0.56 * h + d, -0.2, m > 0 ? -0.2 : Math.PI - 0.2, m > 0 ? 0.24 : Math.PI + 0.24));
          // The feet stand in the river
          p.form(waves[0], (c) => {
            c.moveTo(-1.1 * s, 0.02);
            for (let i = 0; i < 4; i++) c.quadraticCurveTo((-1.1 + (i + 0.5) * 0.55) * s, i % 2 ? -0.12 : 0.1, (-1.1 + (i + 1) * 0.55) * s, 0.02);
            c.quadraticCurveTo(0, 0.5 * s, -1.1 * s, 0.02);
          }, 0);
        });
      }
    }
    ctx.restore();
  },
};
