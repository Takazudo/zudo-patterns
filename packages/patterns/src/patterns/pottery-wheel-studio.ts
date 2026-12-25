import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wheelSize', label: 'Wheel Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spin', label: 'Spin', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'mess', label: 'Mess', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.8 }),
];
const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Motifs shrink more slowly than the control grows, so they stay readable at its
 * far end. The backing scale is folded in here, so the oversample law is `none`.
 */
const zoomOf = (granularity: number, options: PatternOptions) => (granularity > 1 ? granularity ** 0.68 : granularity) * getOversampleScale(options);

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
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86', '#6d4430'] : tones([0.98, 0.7, 0.84]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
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
    /** Draws everything in this one colour, for shadows */
    readonly flatColor?: string,
  ) {}
  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, look, pixel * size, rim, flatColor));
    ctx.restore();
  }
  form(color: string | CanvasGradient, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, flatColor } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0 && !flatColor) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(rim, 1.2 / pixel);
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = flatColor ?? color;
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }
  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim = this.rim) {
    const { ctx, look, pixel, flatColor } = this;
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : pixel > 110 ? 9 : pixel > 50 ? 6 : 3);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    const trace = (more: number) => {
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
    if (rim > 0 && !flatColor) {
      ctx.fillStyle = deep(look, color, 0.72);
      trace(Math.max(rim, 1.2 / pixel) / 2);
    }
    ctx.fillStyle = flatColor ?? color;
    trace(0);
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
    ctx.strokeStyle = this.flatColor ?? color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx);
    ctx.stroke();
  }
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

// ── Everything is seen from above; the light comes from the upper left ─────────

const LIT = Math.PI * 1.25;
const steelOf = ({ pale, ink }: Look) => lerpColor(pale, ink, 0.3);
/** Fraction of a turn as a dot on a circle */
const on = (r: number, turn: number, x = 0, y = 0): Dot => [x + Math.cos(turn) * r, y + Math.sin(turn) * r];

/** Light and shadow on a round wall; a wall that faces the middle has them the other way round */
function shadeWall(pen: Pen, color: string, r: number, width: number, inward: boolean) {
  const [bright, dark] = [light(pen.look, color, 0.5), deep(pen.look, color, 0.3)];
  const [a, b] = inward ? [dark, bright] : [bright, dark];
  pen.arc(a, width, 0, 0, r, LIT - 0.8, LIT + 0.8);
  pen.arc(b, width, 0, 0, r, LIT + Math.PI - 0.9, LIT + Math.PI + 0.9);
}

/** The groove a finger leaves while the clay turns */
function drawSpiral(pen: Pen, color: string, width: number, from: number, to: number, turns: number, phase: number) {
  pen.stroke(color, width, (c) => {
    const steps = Math.ceil(turns * 26);
    for (let i = 0; i <= steps; i++) c.lineTo(...on(mix(from, to, i / steps), phase + (i / steps) * turns * TAU));
  });
}

interface Clay {
  /** How far from the middle the hands work, inside and outside */
  hold: readonly [number, number];
  draw: (pen: Pen, clay: string, phase: number) => void;
}
const STAGES: readonly Clay[] = [
  // A lump, just thrown down
  {
    hold: [0.42, 0.44],
    draw: (pen, clay, phase) => {
      const { look } = pen;
      pen.blob(clay, Array.from({ length: 11 }, (_, i) => on(0.38 + Math.sin(i * 2.4 + phase * 9) * 0.045, (i / 11) * TAU)));
      pen.blob(light(look, clay, 0.22), Array.from({ length: 9 }, (_, i) => on(0.23 + Math.sin(i * 3.1 + phase * 7) * 0.035, (i / 9) * TAU, -0.05, -0.05)), 0);
      for (const [r, turn] of [[0.24, 0.4], [0.27, 1.5], [0.2, 2.9], [0.29, 4.4], [0.1, 5.2]]) {
        const [x, y] = on(r, turn + phase);
        pen.disc(deep(look, clay, 0.26), x, y, 0.062, 0.04, turn + phase);
        pen.arc(light(look, clay, 0.5), 0.016, x, y, 0.05, turn, turn + 1.6);
      }
    },
  },
  // Pulled up into a cone
  {
    hold: [0.36, 0.38],
    draw: (pen, clay, phase) => {
      const { look } = pen;
      pen.ball(clay, 0, 0, 0.38);
      shadeWall(pen, clay, 0.33, 0.06, false);
      for (const [r, up] of [[0.27, 0.14], [0.17, 0.3], [0.085, 0.5]]) {
        pen.disc(light(look, clay, up), -0.008, -0.008, r);
        shadeWall(pen, light(look, clay, up), r * 0.9, r * 0.13, false);
      }
      drawSpiral(pen, deep(look, clay, 0.3), 0.014, 0.05, 0.36, 3.4, phase * TAU);
    },
  },
  // A deep bowl
  {
    hold: [0.4, 0.55],
    draw: (pen, clay, phase) => {
      const { look } = pen;
      pen.ball(clay, 0, 0, 0.53);
      pen.arc(light(look, clay, 0.42), 0.05, 0, 0, 0.495, 0, TAU);
      pen.disc(deep(look, clay, 0.28), 0, 0, 0.45);
      pen.disc(deep(look, clay, 0.12), 0.02, 0.02, 0.36);
      pen.disc(light(look, clay, 0.1), 0.03, 0.03, 0.2);
      shadeWall(pen, clay, 0.415, 0.04, true);
      drawSpiral(pen, deep(look, clay, 0.38), 0.013, 0.03, 0.43, 5, phase * TAU);
    },
  },
  // A wide plate
  {
    hold: [0.52, 0.7],
    draw: (pen, clay, phase) => {
      const { look } = pen;
      pen.blob(clay, Array.from({ length: 28 }, (_, i) => on(0.67 + (i % 2 ? 0.008 : -0.008), (i / 28) * TAU)));
      pen.arc(light(look, clay, 0.45), 0.03, 0, 0, 0.64, 0, TAU);
      pen.disc(deep(look, clay, 0.14), 0, 0, 0.48);
      shadeWall(pen, clay, 0.465, 0.03, true);
      pen.disc(light(look, clay, 0.14), 0, 0, 0.44);
      drawSpiral(pen, deep(look, clay, 0.3), 0.014, 0.03, 0.43, 6, phase * TAU);
      pen.arc(deep(look, clay, 0.25), 0.012, 0, 0, 0.56, 0, TAU);
    },
  },
  // A vase with a narrow neck
  {
    hold: [0.4, 0.46],
    draw: (pen, clay, phase) => {
      const { look } = pen;
      pen.ball(clay, 0, 0, 0.45);
      shadeWall(pen, clay, 0.4, 0.07, false);
      pen.disc(light(look, clay, 0.12), -0.01, -0.01, 0.33);
      drawSpiral(pen, deep(look, clay, 0.26), 0.013, 0.2, 0.43, 3, phase * TAU);
      pen.ball(light(look, clay, 0.42), -0.015, -0.015, 0.18);
      pen.disc(deep(look, clay, 0.72), -0.015, -0.015, 0.115);
      pen.arc(deep(look, clay, 0.4), 0.022, -0.015, -0.015, 0.104, LIT + 2.2, LIT + 4.1);
    },
  },
  // Gone soft: the wall folds over
  {
    hold: [0.5, 0.62],
    draw: (pen, clay, phase) => {
      const { look } = pen;
      const turn = phase * TAU;
      pen.at(0, 0, 1, (pot) => {
        pot.blob(clay, [[-0.4, -0.06], [-0.36, -0.36], [-0.06, -0.47], [0.3, -0.42], [0.62, -0.26], [0.67, 0.02], [0.5, 0.18], [0.44, 0.4], [0.12, 0.44], [-0.2, 0.42], [-0.42, 0.22]]);
        pot.blob(deep(look, clay, 0.5), [[-0.27, 0.0], [-0.24, -0.24], [0.02, -0.33], [0.22, -0.22], [0.16, -0.02], [0.2, 0.2], [0, 0.3], [-0.2, 0.2]], 0);
        pot.blob(light(look, clay, 0.2), [[0.14, -0.27], [0.4, -0.31], [0.58, -0.17], [0.56, 0.02], [0.38, 0.12], [0.17, 0.06], [0.24, -0.1]]);
        pot.curve(deep(look, clay, 0.42), 0.02, [[0.26, -0.2], [0.42, -0.14], [0.44, 0.02]]);
        pot.curve(deep(look, clay, 0.42), 0.02, [[0.34, -0.26], [0.51, -0.14], [0.52, -0.02]]);
        pot.curve(light(look, clay, 0.45), 0.03, [[-0.33, 0.08], [-0.3, -0.27], [-0.03, -0.39]]);
        pot.curve(deep(look, clay, 0.35), 0.016, [[-0.25, 0.3], [0.05, 0.37], [0.3, 0.32]]);
        pot.poly(deep(look, clay, 0.62), [[0.1, 0.46], [0.07, 0.33], [0.13, 0.26], [0.16, 0.35]], 0);
      }, turn);
    },
  },
  // A tall cylinder
  {
    hold: [0.22, 0.36],
    draw: (pen, clay, phase) => {
      const { look } = pen;
      pen.ball(deep(look, clay, 0.08), 0, 0, 0.36);
      drawSpiral(pen, deep(look, clay, 0.32), 0.014, 0.27, 0.35, 1.8, phase * TAU);
      pen.ball(light(look, clay, 0.36), -0.02, -0.02, 0.285);
      pen.disc(deep(look, clay, 0.7), -0.02, -0.02, 0.215);
      pen.arc(deep(look, clay, 0.28), 0.045, -0.02, -0.02, 0.192, LIT + 2.1, LIT + 4.2);
    },
  },
  // A jug with its handle and lip
  {
    hold: [0.36, 0.42],
    draw: (pen, clay, phase) => {
      const { look } = pen;
      pen.at(0, 0, 1, (pot) => {
        pot.limb(clay, [[0.3, -0.07], [0.6, -0.09], [0.64, 0.04], [0.32, 0.07]], [0.045, 0.05, 0.05, 0.045]);
        pot.ball(clay, 0, 0, 0.4);
        pot.blob(light(look, clay, 0.32), [[0.25, 0], [0.18, 0.2], [0, 0.26], [-0.2, 0.17], [-0.41, 0.0], [-0.2, -0.17], [0, -0.26], [0.18, -0.2]]);
        pot.blob(deep(look, clay, 0.66), [[0.19, 0], [0.13, 0.15], [0, 0.195], [-0.17, 0.11], [-0.33, 0.0], [-0.17, -0.11], [0, -0.195], [0.13, -0.15]], 0);
        pot.arc(light(look, clay, 0.4), 0.03, 0, 0, 0.35, 1.9, 2.8);
      }, phase * TAU);
    },
  },
];

/** A hand seen from above: the wrist at (0, 0), the fingers along +x and bent to +y by `curl` */
function drawHand(pen: Pen, skin: string, slip: string, curl: number) {
  const { look } = pen;
  pen.limb(skin, [[-0.04, 0], [0.32, 0.02]], [0.13, 0.2]);
  pen.limb(skin, [[0.12, 0.12], [0.34, 0.32], [0.54, 0.38]], [0.1, 0.085, 0.065]);
  for (let i = 0; i < 4; i++) {
    const y = -0.17 + i * 0.112;
    const long = [0.36, 0.46, 0.5, 0.4][i];
    const [a, b, c]: Dot[] = [[0.36, y], [0.36 + long * 0.58, y + curl * 0.1], [0.36 + long, y + curl * 0.32]];
    pen.limb(skin, [a, b, c], [0.066, 0.061, 0.05]);
    // Wet clay on the finger tips
    pen.limb(slip, [between(b, c, 0.35), c], [0.052, 0.046], 0);
  }
  pen.limb(slip, [[0.46, 0.358], [0.54, 0.38]], [0.058, 0.056], 0);
  pen.limb(skin, [[0.06, 0], [0.34, 0.02]], [0.11, 0.17], 0);
  for (const y of [-0.12, 0, 0.12]) pen.curve(deep(look, skin, 0.25), 0.02, [[0.36, y - 0.03], [0.385, y], [0.36, y + 0.03]]);
}

interface Potter {
  skin: string;
  hair: string;
  shirt: string;
  apron: string;
  legs: string;
  style: number;
  stool: string;
}

/** Head and hair from above; the nose points along -y, towards the wheel */
function drawCrown(pen: Pen, { skin, hair, shirt, apron, style }: Potter) {
  const { look } = pen;
  const shine = light(look, hair, 0.28);
  pen.poly(skin, [[-0.13, -0.4], [0, -0.56], [0.13, -0.4]]);
  for (const s of [-1, 1]) pen.ball(skin, s * 0.43, -0.02, 0.08, 0.11);
  if (style === 0) {
    // Cap
    pen.ball(hair, 0, 0.06, 0.43, 0.42);
    pen.form(shirt, (c) => c.ellipse(0, -0.42, 0.33, 0.24, 0, Math.PI, TAU));
    pen.ball(shirt, 0, -0.04, 0.42, 0.42);
    for (const turn of [0.3, 1.35, 2.4, 3.45]) pen.line(deep(look, shirt, 0.3), 0.025, [0, -0.04], on(0.4, turn, 0, -0.04));
    pen.ball(apron, 0, -0.04, 0.06);
  } else if (style === 1) {
    // A bun
    pen.ball(hair, 0, 0, 0.43, 0.45);
    for (let i = -2; i <= 2; i++) pen.curve(shine, 0.02, [[i * 0.15, -0.36 + Math.abs(i) * 0.06], [i * 0.17, -0.05], [i * 0.06, 0.24]]);
    pen.ball(hair, 0, 0.32, 0.2);
    drawSpiral(pen, shine, 0.022, 0.03, 0.15, 1.5, 0);
    pen.arc(apron, 0.05, 0, 0.32, 0.2, 3.7, 5.7);
  } else if (style === 2) {
    // Curls
    for (let i = 0; i < 12; i++) pen.ball(hair, ...on(0.38, (i / 12) * TAU), 0.15);
    pen.disc(hair, 0, 0, 0.42);
    for (let i = 0; i < 9; i++) pen.arc(shine, 0.024, ...on(i < 6 ? 0.3 : 0.12, i * 1.06), 0.07, i, i + 3.6);
  } else if (style === 3) {
    // Two plaits
    for (const s of [-1, 1]) {
      pen.limb(hair, [[s * 0.34, 0.1], [s * 0.52, 0.42], [s * 0.42, 0.76]], [0.12, 0.1, 0.05]);
      pen.ball(apron, s * 0.44, 0.7, 0.06);
    }
    pen.ball(hair, 0, 0, 0.44, 0.45);
    pen.line(skin, 0.028, [0, -0.42], [0, 0.42]);
    for (const s of [-1, 1]) for (const k of [0.13, 0.25]) pen.curve(shine, 0.02, [[s * 0.05, -0.28], [s * k, -0.05], [s * (k + 0.08), 0.24]]);
  } else if (style === 4) {
    // A knotted scarf
    pen.ball(hair, 0, 0.02, 0.44, 0.44);
    pen.form(apron, (c) => c.ellipse(0, 0.03, 0.45, 0.42, 0, 0, TAU));
    pen.poly(apron, [[0, 0.38], [-0.22, 0.62], [0, 0.52], [0.22, 0.62]]);
    for (let i = 0; i < 10; i++) pen.disc(light(look, apron, 0.75), ...on(i < 7 ? 0.29 : 0.1, i * 0.9), 0.036);
  } else {
    // Bald on top, with a beard that sticks out
    pen.ball(hair, 0, -0.32, 0.25, 0.2);
    pen.ball(hair, 0, 0.05, 0.43, 0.42);
    pen.disc(skin, 0, -0.05, 0.36, 0.35);
    pen.poly(skin, [[-0.1, -0.36], [0, -0.52], [0.1, -0.36]]);
    pen.arc(light(look, skin, 0.7), 0.04, 0, -0.05, 0.22, LIT - 0.5, LIT + 0.5);
  }
}

/** A potter at (0, 0) who leans towards -y; `hands` are places in the same frame */
function drawPotter(pen: Pen, who: Potter, slip: string, hands: readonly [Dot, Dot], turns: readonly [number, number], curl: number, over: boolean) {
  const { look } = pen;
  const { skin, shirt, apron, legs, stool } = who;
  if (!over) {
    pen.disc(withAlpha(look.ink, look.night ? 0.3 : 0.15), 0.05, 0.12, 0.42, 0.3);
    pen.ball(stool, 0, 0.06, 0.27);
    pen.arc(light(look, stool, 0.4), 0.02, 0, 0.06, 0.2, 0, TAU);
    for (const s of [-1, 1]) {
      pen.limb(look.ink, [[s * 0.52, -0.5], [s * 0.55, -0.68]], [0.062, 0.052]);
      pen.limb(legs, [[s * 0.14, 0.02], [s * 0.46, -0.16], [s * 0.52, -0.48]], [0.13, 0.11, 0.08]);
    }
    return;
  }
  pen.blob(shirt, [[-0.36, -0.03], [-0.24, -0.15], [0, -0.17], [0.24, -0.15], [0.36, -0.03], [0.28, 0.13], [0, 0.18], [-0.28, 0.13]]);
  pen.blob(apron, [[-0.15, -0.15], [0.15, -0.15], [0.13, -0.02], [-0.13, -0.02]], 0);
  for (const s of [-1, 1]) pen.curve(apron, 0.035, [[s * 0.12, -0.12], [s * 0.15, 0.03], [s * 0.05, 0.16]]);
  hands.forEach((hand, i) => {
    const s = i ? 1 : -1;
    const shoulder: Dot = [s * 0.29, -0.04];
    const elbow: Dot = [mix(shoulder[0], hand[0], 0.42) + s * 0.15, mix(shoulder[1], hand[1], 0.42)];
    pen.limb(skin, [shoulder, elbow, hand], [0.07, 0.056, 0.038]);
    pen.limb(shirt, [shoulder, elbow, between(elbow, hand, 0.22)], [0.088, 0.078, 0.068]);
    pen.limb(light(look, shirt, 0.3), [between(elbow, hand, 0.18), between(elbow, hand, 0.24)], [0.07, 0.07]);
    pen.at(hand[0], hand[1], 0.29, (one) => drawHand(one, skin, slip, curl), turns[i], i === 1, 0.034);
  });
  pen.at(0.0, -0.06, 0.26, (head) => drawCrown(head, who), 0, false, 0.036);
}

/** Glazed ware from above, one unit in radius */
const GLAZES: readonly ((pen: Pen, a: string, b: string) => void)[] = [
  // Dipped on one side
  (pen, _, b) => pen.form(b, (c) => {
    c.arc(0, 0, 0.98, -0.5, 1.9);
    c.bezierCurveTo(0.1, 0.5, 0.3, 0.1, 0.86, -0.47);
    c.closePath();
  }, 0),
  // Runs from the rim
  (pen, _, b) => pen.form(b, (c) => {
    c.arc(0, 0, 0.98, 0, TAU);
    traceSmooth(c, Array.from({ length: 22 }, (_, i) => on(i % 2 ? 0.8 : 0.42 + ((i * 7) % 5) * 0.05, (-i / 22) * TAU)));
  }, 0),
  // Speckles
  (pen, _, b) => {
    for (let i = 0; i < 26; i++) pen.disc(b, ...on(0.1 + Math.sqrt(((i * 0.618) % 1)) * 0.78, i * 2.4), 0.035 + (i % 3) * 0.018);
  },
  // Rings
  (pen, _, b) => {
    for (const r of [0.84, 0.56, 0.3]) pen.arc(b, 0.11, 0, 0, r, 0, TAU);
  },
  // Spiral
  (pen, _, b) => drawSpiral(pen, b, 0.12, 0.05, 0.86, 2.6, 0.7),
  // Petals
  (pen, a, b) => {
    for (let i = 0; i < 8; i++) pen.at(...on(0.46, (i / 8) * TAU), 1, (one) => one.disc(b, 0, 0, 0.32, 0.13), (i / 8) * TAU);
    pen.disc(deep(pen.look, a, 0.35), 0, 0, 0.15);
  },
  // Waves around the rim
  (pen, _, b) => {
    pen.curve(b, 0.1, Array.from({ length: 24 }, (_, i) => on(i % 2 ? 0.86 : 0.68, (i / 24) * TAU)), true);
    pen.disc(b, 0, 0, 0.26);
  },
  // Crackle
  (pen, _, b) => {
    pen.disc(b, 0, 0, 0.72);
    const crack = deep(pen.look, b, 0.45);
    for (let i = 0; i < 7; i++) pen.line(crack, 0.028, [0.04, 0.02], on(0.3, i * 0.9), on(0.45, i * 0.9 + 0.22), on(0.7, i * 0.9 + 0.1));
    for (let i = 0; i < 7; i++) pen.line(crack, 0.028, on(0.45, i * 0.9 + 0.22), on(0.38, i * 0.9 + 0.9));
  },
  // A fish
  (pen, _, b) => {
    pen.form(b, (c) => {
      c.ellipse(-0.08, 0, 0.42, 0.22, 0, 0, TAU);
      c.moveTo(0.24, 0);
      c.lineTo(0.6, -0.24);
      c.lineTo(0.52, 0);
      c.lineTo(0.6, 0.24);
      c.closePath();
    }, 0);
    pen.disc(pen.look.pale, -0.3, -0.05, 0.05);
    pen.arc(b, 0.06, 0, 0, 0.84, 0, TAU);
  },
  // Leaves around a twig
  (pen, _, b) => {
    pen.curve(b, 0.06, [[-0.5, 0.4], [0, 0.06], [0.5, -0.42]]);
    for (const [x, y, turn] of [[-0.3, 0.02, -1.5], [-0.12, 0.34, 0.4], [0.1, -0.24, -1.5], [0.28, 0.08, 0.4]]) pen.disc(b, x, y, 0.2, 0.1, turn);
  },
];
function drawBowl(pen: Pen, kind: number, a: string, b: string, r = 1) {
  const { look } = pen;
  pen.disc(withAlpha(look.ink, look.night ? 0.34 : 0.17), 0.12 * r, 0.14 * r, r);
  pen.at(0, 0, r, (bowl) => {
    bowl.ball(a, 0, 0, 1);
    bowl.arc(deep(look, a, 0.2), 0.07, 0, 0, 0.8, LIT - 1.2, LIT + 1.2);
    GLAZES[kind](bowl, a, b);
    bowl.arc(light(look, a, 0.55), 0.09, 0, 0, 0.95, LIT - 1.3, LIT + 1.3);
    bowl.arc(light(look, a, 0.8), 0.07, 0, 0, 0.64, LIT + Math.PI - 0.45, LIT + Math.PI + 0.45);
  });
}

// ── What stands between the wheels, in a field about one unit wide and high ─────────

interface Room {
  hues: string[];
  clay: string;
  wood: string;
  floor: string;
  roll: number;
  skin: string;
}
const ware = (pen: Pen, room: Room, k: number, x: number, y: number, r: number) => {
  const { look } = pen;
  const { hues, roll } = room;
  const n = Math.floor(roll * 40) + k;
  const a = n % 3 === 2 ? light(look, hues[n % hues.length], 0.72) : hues[(n * 2 + 1) % hues.length];
  const b = distinct(a, [look.pale, hues[(n * 2 + 3) % hues.length], ...hues, look.ink], 110);
  pen.at(x, y, r, (one) => drawBowl(one, (n * 3) % GLAZES.length, a, b), n * 1.7, false, 0.03 / (r * 4));
};
const PROPS: readonly ((pen: Pen, room: Room) => void)[] = [
  // A long board with fresh bowls
  (pen, room) => {
    pen.box(room.wood, -0.3, -0.56, 0.6, 1.12, 0.03);
    for (const x of [-0.14, 0.12]) pen.curve(deep(pen.look, room.wood, 0.25), 0.012, [[x, -0.5], [x + 0.03, 0], [x - 0.02, 0.5]]);
    for (let i = 0; i < 3; i++) ware(pen, room, i, i % 2 ? 0.045 : -0.045, -0.35 + i * 0.35, 0.165);
  },
  // Cups and little dishes on a rack
  (pen, room) => {
    for (const x of [-0.41, 0.35]) pen.box(deep(pen.look, room.wood, 0.25), x, -0.52, 0.06, 1.04, 0.01);
    for (let row = 0; row < 3; row++) {
      pen.box(room.wood, -0.46, -0.48 + row * 0.33, 0.92, 0.29, 0.02);
      for (let i = 0; i < 3; i++) ware(pen, room, row * 3 + i, -0.29 + i * 0.29, -0.335 + row * 0.33, 0.112);
    }
  },
  // Buckets of glaze, one with its brush
  (pen, room) => {
    const { look } = pen;
    const steel = steelOf(look);
    [[-0.2, -0.24, 0.24], [0.22, 0.02, 0.21], [-0.16, 0.3, 0.2]].forEach(([x, y, r], i) => {
      const glaze = room.hues[(i + Math.floor(room.roll * 5)) % room.hues.length];
      pen.disc(withAlpha(look.ink, look.night ? 0.34 : 0.17), x + 0.03, y + 0.04, r);
      pen.ball(i === 1 ? room.wood : steel, x, y, r);
      pen.ball(deep(look, glaze, 0.3), x, y, r * 0.86);
      pen.disc(glaze, x + r * 0.05, y + r * 0.05, r * 0.79);
      pen.arc(light(look, glaze, 0.6), r * 0.09, x, y, r * 0.55, LIT - 0.6, LIT + 0.5);
      pen.arc(light(look, glaze, 0.6), r * 0.07, x, y, r * 0.3, LIT + 2.4, LIT + 3.6);
      // The glaze runs over the edge
      pen.limb(glaze, [on(r * 0.8, 0.9 + i, x, y), on(r * 1.12, 0.9 + i, x, y)], [r * 0.16, r * 0.12], 0);
      pen.disc(glaze, ...on(r * 1.34, 0.95 + i, x, y), r * 0.11);
    });
    pen.limb(room.wood, [[-0.24, -0.22], [0.1, -0.5]], [0.026, 0.018]);
    pen.limb(look.ink, [[-0.28, -0.19], [-0.22, -0.24]], [0.05, 0.036]);
  },
  // The kiln, open and glowing
  (pen, room) => {
    const { look } = pen;
    const steel = steelOf(look);
    const fire = near(look, 32, 0.72);
    pen.disc(withAlpha(look.ink, look.night ? 0.34 : 0.17), 0.04, 0.05, 0.5);
    pen.box(steel, -0.12, -0.6, 0.24, 0.2, 0.03);
    pen.poly(steel, Array.from({ length: 8 }, (_, i) => on(0.5, ((i + 0.5) / 8) * TAU)));
    const brick = light(look, near(look, 30, 0.7), 0.4);
    pen.ball(brick, 0, 0, 0.43);
    for (let i = 0; i < 16; i++) pen.line(deep(look, brick, 0.35), 0.012, on(0.34, (i / 16) * TAU), on(0.43, (i / 16) * TAU));
    [[0.34, near(look, 8, 0.42)], [0.3, near(look, 12, 0.56)], [0.25, fire], [0.17, light(look, fire, 0.45)]].forEach(([r, color]) => pen.disc(color as string, 0, 0, r as number));
    for (const [x, y, r] of [[-0.11, -0.09, 0.1], [0.12, -0.03, 0.085], [-0.03, 0.13, 0.095]]) {
      pen.ball(near(look, 14, 0.5), x, y, r);
      pen.disc(near(look, 8, 0.34), x, y, r * 0.72);
      pen.arc(light(look, fire, 0.6), r * 0.16, x, y, r * 0.84, LIT - 1, LIT + 1);
    }
    for (let i = 0; i < 3; i++) pen.ball(room.hues[i % room.hues.length], ...on(0.565, 0.55 + i * 0.2), 0.026);
  },
  // Tools, a wet sponge, a cutting wire
  (pen, room) => {
    const { look } = pen;
    const steel = steelOf(look);
    const cloth = light(look, room.hues[0], 0.5);
    pen.at(0, 0, 1, (mat) => {
      mat.box(cloth, -0.42, -0.4, 0.84, 0.8, 0.03);
      for (const y of [-0.34, -0.3, 0.3, 0.34]) mat.line(room.hues[0], 0.016, [-0.41, y], [0.41, y]);
      // Loop tool, needle, wooden knife, brush
      mat.arc(steel, 0.022, -0.3, -0.19, 0.055, 0, TAU);
      mat.limb(room.wood, [[-0.3, -0.13], [-0.3, 0.2]], [0.022, 0.026]);
      mat.line(steel, 0.014, [-0.18, -0.24], [-0.18, -0.05]);
      mat.limb(room.hues[1], [[-0.18, -0.05], [-0.18, 0.2]], [0.018, 0.024]);
      mat.blob(room.wood, [[-0.07, -0.24], [-0.02, -0.1], [-0.045, 0.2], [-0.095, 0.2], [-0.11, -0.1]]);
      const sponge = near(look, 44, 0.76);
      mat.blob(sponge, [[0.05, -0.2], [0.2, -0.26], [0.35, -0.18], [0.34, -0.02], [0.18, 0.02], [0.05, -0.04]]);
      for (const [x, y, r] of [[0.12, -0.14, 0.02], [0.2, -0.18, 0.026], [0.27, -0.12, 0.02], [0.19, -0.06, 0.022], [0.28, -0.05, 0.015], [0.11, -0.07, 0.013]]) mat.disc(deep(look, sponge, 0.35), x, y, r);
      mat.curve(steel, 0.012, [[0.06, 0.12], [0.18, 0.2], [0.26, 0.08], [0.34, 0.2]]);
      for (const [x, y] of [[0.06, 0.12], [0.34, 0.2]]) mat.limb(room.hues[2], [[x - 0.02, y - 0.045], [x + 0.02, y + 0.045]], [0.022, 0.022]);
    }, (room.roll - 0.5) * 0.5);
  },
  // The pot that went wrong: it lies in pieces beside its crooked brother
  (pen, room) => {
    const { look } = pen;
    const [glaze, other] = [room.hues[1], room.hues[2]];
    const shard = (x: number, y: number, r: number, from: number, to: number, turn: number) => pen.at(x, y, r, (bit) => {
      const trace = (inner: number, outer: number) => (c: Ctx) => {
        c.arc(0, 0, outer, from, to);
        c.lineTo(...on(mix(inner, outer, 0.6), to - 0.16));
        c.lineTo(...on(mix(inner, outer, 0.3), to + 0.05));
        c.arc(0, 0, inner, to - 0.05, from + 0.1, true);
        c.closePath();
      };
      bit.disc(withAlpha(look.ink, look.night ? 0.3 : 0.15), 0.6, 0.72, 0.36, 0.2, 0.8);
      bit.form(glaze, trace(0.3, 1));
      bit.form(other, trace(0.62, 0.78), 0);
      bit.arc(light(look, glaze, 0.6), 0.06, 0, 0, 0.95, from + 0.1, to - 0.1);
    }, turn, false, 0.05);
    shard(-0.26, -0.12, 0.3, 2.2, 4.0, -0.2);
    shard(-0.06, -0.24, 0.3, 4.4, 5.9, 0.1);
    shard(-0.12, 0.08, 0.3, 0.7, 2.0, 0.24);
    pen.poly(glaze, [[0.0, 0.0], [0.08, -0.03], [0.05, 0.06]]);
    pen.poly(other, [[-0.36, 0.2], [-0.28, 0.16], [-0.27, 0.24]]);
    pen.at(0.24, 0.24, 0.3, (pot) => STAGES[5].draw(pot, room.clay, room.roll), 0, false, 0.035);
  },
  // A block of clay, cut with the wire
  (pen, room) => {
    const { look } = pen;
    const { clay } = room;
    pen.box(room.wood, -0.4, -0.42, 0.8, 0.84, 0.04);
    pen.disc(withAlpha(look.ink, 0.2), 0.03, -0.02, 0.32, 0.25);
    pen.box(clay, -0.3, -0.3, 0.38, 0.5, 0.06);
    pen.flat(light(look, clay, 0.3), -0.27, -0.27, 0.32, 0.05, 0.02);
    pen.box(light(look, clay, 0.14), 0.12, -0.26, 0.13, 0.5, 0.05);
    pen.box(light(look, clay, 0.14), 0.27, -0.2, 0.09, 0.44, 0.04);
    for (let i = 0; i < 4; i++) pen.line(deep(look, clay, 0.25), 0.012, [0.15, -0.18 + i * 0.1], [0.22, -0.16 + i * 0.1]);
    pen.curve(steelOf(look), 0.012, [[0.095, -0.44], [0.1, 0], [0.1, 0.36]]);
    for (const y of [-0.46, 0.37]) pen.limb(room.hues[0], [[0.04, y], [0.16, y]], [0.028, 0.028]);
    for (const [x, y, r] of [[-0.22, 0.31, 0.06], [-0.08, 0.32, 0.045]]) pen.ball(clay, x, y, r);
  },
  // A cat walks over the plates that were still wet
  (pen, room) => {
    const { look } = pen;
    const { clay } = room;
    const fur = distinct(room.wood, [near(look, 24, 0.66), look.pale, look.ink].filter((color) => contrastRatio(color, room.floor) > 1.25), 75);
    const patch = deep(look, fur, 0.45);
    pen.box(room.wood, -0.46, -0.3, 0.92, 0.8, 0.03);
    for (const [x, y] of [[-0.2, 0.14], [0.22, 0.2]]) {
      pen.ball(clay, x, y, 0.2);
      pen.arc(light(look, clay, 0.4), 0.025, x, y, 0.17, 0, TAU);
      pen.disc(light(look, clay, 0.12), x, y, 0.13);
      for (const [dx, dy] of [[-0.04, 0.03], [0.05, -0.03]]) {
        pen.disc(deep(look, clay, 0.45), x + dx, y + dy, 0.024, 0.02);
        for (let i = -1; i <= 1; i++) pen.disc(deep(look, clay, 0.45), x + dx + 0.026, y + dy + i * 0.02, 0.009);
      }
    }
    pen.at(0.02, -0.2, 0.52, (cat) => {
      cat.limb(fur, [[-0.4, 0.02], [-0.66, 0.08], [-0.78, -0.14], [-0.68, -0.3]], [0.06, 0.055, 0.05, 0.03]);
      for (const [x, y, dx] of [[-0.28, 0.18, 0.02], [-0.22, -0.18, 0.1], [0.24, 0.18, 0.1], [0.18, -0.18, 0.02]]) cat.limb(fur, [[x, y * 0.6], [x + dx, y * 1.45]], [0.075, 0.05]);
      cat.blob(fur, [[-0.44, 0], [-0.3, -0.19], [0, -0.16], [0.28, -0.18], [0.4, 0], [0.28, 0.18], [0, 0.16], [-0.3, 0.19]]);
      for (const x of [-0.28, -0.14, 0, 0.14]) cat.curve(patch, 0.055, [[x, -0.12], [x + 0.04, 0], [x, 0.12]]);
      for (const s of [-1, 1]) cat.poly(fur, [[0.4, s * 0.04], [0.42, s * 0.22], [0.54, s * 0.1]]);
      cat.ball(fur, 0.5, 0, 0.16, 0.15);
      cat.curve(patch, 0.04, [[0.4, -0.05], [0.5, 0], [0.4, 0.05]]);
      cat.disc(near(look, 8, 0.6), 0.66, 0, 0.022, 0.028);
      for (const s of [-1, 1]) for (const k of [0.05, 0.12]) cat.line(look.ink, 0.01, [0.6, s * 0.05], [0.7 + k * 0.3, s * (0.12 + k)]);
    }, 0.12, false, 0.028);
  },
];

/** A splat of slip that flew off along `turn`, with drops ahead of it */
function drawSplash(pen: Pen, color: string, turn: number, roll: number) {
  pen.at(0, 0, 1, (one) => {
    one.blob(color, Array.from({ length: 14 }, (_, i) => {
      const way = (i / 14) * TAU;
      const [x, y] = on((i % 2 ? 0.5 : 0.3) + ((i * 0.37 + roll) % 1) * 0.14 + Math.max(0, Math.cos(way)) * 0.16, way);
      return [x, y * 0.8] as const;
    }), 0);
    for (const [x, y, r] of [[1.02, 0.12, 0.12], [0.86, -0.36, 0.08], [1.36, -0.08, 0.07], [0.7, 0.46, 0.08], [-0.72, 0.12, 0.06]]) one.disc(color, x + roll * 0.1, y * (0.6 + roll * 0.8), r * 1.25, r);
  }, turn);
}

// scheme-mode: semantic — bg for the floor, foregrounds for clay, glazes, wheels and potters
export const potteryWheelStudio: PatternGenerator = {
  name: 'pottery-wheel-studio',
  displayName: 'Pottery Wheel Studio',
  description:
    'A pottery studio from above. Clay turns on every wheel at another stage: lump, cone, bowl, wide plate, collapse. Hands with wet fingers, slip splashes, boards of glazed bowls, buckets of glaze, a glowing kiln, a cat on wet plates.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const wheelSize = getParam(options, paramDefs, 'wheelSize');
    const spin = getParam(options, paramDefs, 'spin');
    const mess = getParam(options, paramDefs, 'mess');

    const look = lookOf(bg, fgColors);
    const { ink, pale } = look;
    const unit = Math.min(width, height) / granularity;
    const [slideX, slideY, firstStage, firstProp, floorRoll, sideRoll, firstShirt] = rolls(forkRand(rand), 7);
    const wheelAt = forkPlaces(rand);
    const propAt = forkPlaces(rand);
    const messAt = forkPlaces(rand);
    const wrap = (value: number, count: number) => ((value % count) + count) % count;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.004);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const radius = 0.185 * wheelSize;
    const [across, down] = [radius * 2.2 + 0.25, radius * 1.6 + 0.215];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * down * 0.5];
    const colors = look.single ? [look.brights[0], ink, look.brights[1]] : look.brights;
    const wood = look.single ? toned(look, look.brights[0], look.night ? 0.5 : 0.55) : near(look, 28, look.night ? 0.5 : 0.56);
    const shadow = withAlpha(ink, look.night ? 0.34 : 0.17);

    // Floor tiles
    const floor = look.night ? toned(look, lerpColor(bg, pick(colors, floorRoll), 0.2), 0.16) : lerpColor(bg, pick(colors, floorRoll), 0.24);
    const other = lerpColor(floor, look.night ? pale : ink, 0.055);
    const tile = 0.15;
    pen.flat(floor, -halfX, -halfY, halfX * 2, halfY * 2);
    pen.form(other, (c) => {
      for (let i = Math.floor((-halfX - offX) / tile) - 1; i * tile + offX < halfX; i++) for (let j = Math.floor((-halfY - offY) / tile) - 1; j * tile + offY < halfY; j++) if ((i + j) % 2 === 0) c.rect(i * tile + offX, j * tile + offY, tile, tile);
    }, 0);

    const rowRange = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 1];
    const cells: { row: number; col: number; x: number; y: number }[] = [];
    for (let row = rowRange[0]; row <= rowRange[1]; row++) {
      const shift = offX + wrap(row, 2) * across * 0.5;
      for (let col = Math.floor((-halfX - shift) / across) - 1; col <= Math.ceil((halfX - shift) / across); col++) cells.push({ row, col, x: shift + col * across, y: offY + row * down });
    }
    const clays = look.single ? [lerpColor(ink, pale, 0.5), lerpColor(ink, pale, 0.72), lerpColor(ink, pale, 0.34)] : [near(look, 16, 0.52), light(look, near(look, 34, 0.72), 0.34), light(look, near(look, 20, 0.86), 0.5), near(look, 20, 0.34)];
    const clayFor = (row: number, col: number, base: string) => {
      const list = clays.map((_, i) => clays[wrap(col * 3 + row * 2 + i, clays.length)]);
      return distinct(base, list, 70);
    };

    // Slip on the floor
    for (const { row, col, x, y } of cells) for (let k = 0; k < 9; k++) {
      const [there, turn, far, size, roll] = rolls(messAt(row, col, k), 5);
      if (there > mess * 1.1) continue;
      const way = turn * TAU;
      const [sx, sy] = on(radius * 1.05 + far * 0.2, way, x, y);
      pen.at(sx, sy, 0.025 + size * 0.04, (one) => drawSplash(one, distinct(floor, [clays[k % clays.length], ...clays], 60), way + 0.5, roll));
    }

    // Boards, buckets, kilns and tools fill the gaps
    for (const { row, col, x, y } of cells) {
      const [kindRoll, turnRoll, roll, a, b, c, d, skinRoll] = rolls(propAt(row, col), 8);
      const serial = col * 3 + row * 5;
      const hues = [a, b, c, d].map((h) => distinct(floor, [pick(colors, h), ...colors, pale], 60));
      for (let i = 1; i < 4; i++) if (hues[i] === hues[0]) hues[i] = distinct(hues[0], [colors[(i * 2) % colors.length], pale, ...colors], 90);
      pen.at(x + across / 2, y, 0.3, (field) => PROPS[wrap(serial + Math.floor(firstProp * PROPS.length) + Math.floor(kindRoll * 1.6), PROPS.length)](field, { hues, clay: clayFor(row, col + 1, wood), wood, floor, roll, skin: pick(look.skins, skinRoll) }), (Math.floor(turnRoll * 4) * Math.PI) / 2 + (roll - 0.5) * 0.24, false, 0.0135);
    }

    for (const { row, col, x, y } of cells) {
      const [stageRoll, panRoll, leanRoll, shirtRoll, apronRoll, legRoll, skinRoll, hairRoll, phase, sizeRoll] = rolls(wheelAt(row, col), 10);
      const serial = col * 3 + row * 5;
      const stage = STAGES[wrap(serial + Math.floor(firstStage * STAGES.length) + Math.floor(stageRoll * 1.5), STAGES.length)];
      const pan = distinct(floor, [pick(colors, panRoll), ...colors, ink], 80);
      const head = distinct(pan, [steelOf(look), deep(look, steelOf(look), 0.4)], 60);
      const clay = clayFor(row, col, head);
      const shirt = distinct(pan, [0, 1, 2].map((i) => colors[wrap(col * 2 + row * 3 + i + Math.floor(firstShirt * 9 + shirtRoll * 2), colors.length)]), 90);
      const apron = distinct(shirt, [light(look, pick(colors, apronRoll), 0.55), pale, ink], 90);
      const skin = pick(look.skins, skinRoll);
      const who: Potter = { skin, hair: distinct(floor, [pick(look.hairs, hairRoll), ...look.hairs], 60), shirt, apron, legs: distinct(floor, [toned(look, pick(colors, legRoll), 0.36), ink], 70), style: Math.floor(hairRoll * 47) % 6, stool: wood };
      const lean = (sideRoll < 0.6 ? 0 : Math.PI) + (leanRoll - 0.5) * 0.8;
      const r = radius * (0.94 + sizeRoll * 0.12);
      const [near1, near2] = stage.hold;
      // Where the hands meet the clay, in the frame of the potter (who sits at +y of the wheel)
      const body = 1.36;
      const scale = 1.42;
      const reach = (place: Dot): Dot => [place[0] / scale, (place[1] - body) / scale];
      const hands: [Dot, Dot] = [reach([-near2 - 0.04, 0.32]), reach([near1 + 0.04, 0.32])];
      const turns: [number, number] = [-Math.PI / 2 + 0.3, Math.PI / 2 - 0.3];

      pen.at(x, y, r, (wheel) => wheel.at(0, body, scale, (one) => drawPotter(one, who, clay, hands, turns, 0.9, false), 0, false, 0.018), lean, false, 0.02);
      pen.disc(shadow, x + 0.012, y + 0.016, r * 1.02);
      pen.at(x, y, r, (wheel) => {
        // Splash pan, wheel head, grooves
        wheel.ball(pan, 0, 0, 1);
        wheel.arc(light(look, pan, 0.45), 0.04, 0, 0, 0.95, LIT - 1.1, LIT + 1.1);
        wheel.disc(deep(look, pan, 0.36), 0, 0, 0.88);
        for (let i = 0; i < 7; i++) wheel.disc(clay, ...on(0.83, i * 0.95 + phase * 6), 0.04 + (i % 3) * 0.012 + mess * 0.02, 0.03, i * 0.95 + phase * 6 + 1.57);
        wheel.ball(head, 0, 0, 0.77);
        for (const ring of [0.3, 0.42, 0.54, 0.66]) wheel.arc(deep(look, head, 0.24), 0.012, 0, 0, ring, 0, TAU);
        wheel.arc(light(look, head, 0.6), 0.03, 0, 0, 0.73, LIT - 0.9, LIT + 0.9);
        // Slip that the turning drags into arcs
        wheel.disc(withAlpha(clay, 0.55), 0, 0, near2 + 0.07);
        const streaks = 10;
        for (let i = 0; i < streaks; i++) {
          const ring = mix(near2 + 0.08, 0.86, (i * 0.37 + phase) % 1);
          const from = i * 2.1 + phase * 5;
          wheel.arc(i % 3 ? withAlpha(pale, 0.35 + spin * 0.4) : clay, 0.02 + spin * 0.016, 0, 0, ring, from, from + 0.12 + spin * 1.7);
        }
        stage.draw(wheel, clay, phase);
        // Shine that stands still while the clay turns, and drops flung off the edge
        for (let i = 0; i < 3 && spin > 0.05; i++) wheel.arc(withAlpha(pale, 0.5), 0.022, 0, 0, near2 * (0.45 + i * 0.2), LIT - 0.2 - spin * 0.6, LIT + 0.2 + spin * 0.6);
        for (let i = 0; i < 12; i++) {
          if (i / 12 > spin * 1.05) continue;
          const turn = i * 2.4 + phase * 9;
          const [dx, dy] = on(0.94 + ((i * 0.61) % 1) * 0.36, turn);
          wheel.limb(clay, [[dx, dy], [dx + Math.cos(turn + 1.2) * 0.12, dy + Math.sin(turn + 1.2) * 0.12]], [0.01, 0.03], 0);
        }
      }, 0, false, 0.02);
      pen.at(x, y, r, (wheel) => wheel.at(0, body, scale, (one) => drawPotter(one, who, clay, hands, turns, 0.9, true), 0, false, 0.018), lean, false, 0.02);
    }
    ctx.restore();
  },
};
