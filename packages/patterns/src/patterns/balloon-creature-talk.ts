import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'creatureSize', label: 'Creature Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'moods', label: 'Moods', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'company', label: 'Company', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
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
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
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

// ── What they say, about one unit wide ─────────

type Picture = (pen: Pen, a: string, b: string) => void;
const starPath = (points: number, inner: number, r: number) => (c: Ctx) => {
  for (let i = 0; i < points * 2; i++) c.lineTo(Math.sin((i * Math.PI) / points) * (i % 2 ? inner : r), -Math.cos((i * Math.PI) / points) * (i % 2 ? inner : r));
  c.closePath();
};
const heartPath = (c: Ctx) => {
  c.moveTo(0, 0.42);
  c.bezierCurveTo(-0.75, -0.05, -0.42, -0.62, 0, -0.24);
  c.bezierCurveTo(0.42, -0.62, 0.75, -0.05, 0, 0.42);
  c.closePath();
};
const cloudPath = (c: Ctx) => {
  c.moveTo(-0.36, 0.12);
  c.bezierCurveTo(-0.66, 0.1, -0.6, -0.26, -0.34, -0.2);
  c.bezierCurveTo(-0.3, -0.54, 0.12, -0.52, 0.16, -0.26);
  c.bezierCurveTo(0.52, -0.4, 0.66, 0.1, 0.36, 0.12);
  c.closePath();
};

const PICTURES = {
  heart: (pen, a) => {
    pen.form(a, heartPath);
    pen.curve(light(pen.look, a, 0.6), 0.05, [[-0.32, -0.1], [-0.3, -0.24], [-0.2, -0.29]]);
  },
  bolt: (pen, a) => pen.poly(a, [[0.12, -0.52], [-0.32, 0.06], [-0.04, 0.06], [-0.16, 0.52], [0.34, -0.12], [0.05, -0.12], [0.3, -0.52]]),
  flame: (pen, a, b) => {
    const flame = (k: number) => (c: Ctx) => {
      c.moveTo(0, 0.48);
      c.bezierCurveTo(-0.55 * k, 0.46, -0.42 * k, -0.02 * k, -0.2 * k, 0.5 - 0.72 * k);
      c.bezierCurveTo(-0.14 * k, 0.5 - 0.55 * k, -0.06 * k, 0.5 - 0.6 * k, 0.04 * k, 0.5 - 1.04 * k);
      c.bezierCurveTo(0.2 * k, 0.5 - 0.72 * k, 0.6 * k, 0.4, 0, 0.48);
    };
    pen.form(a, flame(1));
    pen.form(b, flame(0.55), 0);
  },
  storm: (pen, a, b) => {
    pen.form(a, cloudPath);
    pen.poly(b, [[0.02, 0.1], [-0.16, 0.34], [-0.02, 0.34], [-0.08, 0.56], [0.18, 0.26], [0.04, 0.26], [0.12, 0.1]]);
  },
  swirl: (pen, a) => pen.curve(a, 0.11, Array.from({ length: 16 }, (_, i): Dot => [Math.cos(i * 0.75) * (0.04 + i * 0.028), Math.sin(i * 0.75) * (0.04 + i * 0.028)])),
  moon: (pen, a, b) => {
    pen.form(a, (c) => {
      c.arc(-0.04, 0, 0.44, 0.6, 5.2);
      c.quadraticCurveTo(-0.24, -0.06, Math.cos(0.6) * 0.44 - 0.04, Math.sin(0.6) * 0.44);
      c.closePath();
    });
    pen.at(0.3, -0.12, 0.42, (star) => star.form(b, starPath(5, 0.18, 0.4), 0.06));
  },
  sheep: (pen, a) => {
    for (const x of [-0.2, 0.18]) pen.line(pen.look.ink, 0.08, [x, 0.2], [x, 0.44]);
    pen.form(light(pen.look, a, 0.55), (c) => {
      for (let i = 0; i < 9; i++) c.arc(Math.cos(i * 0.698) * 0.3, Math.sin(i * 0.698) * 0.19, 0.13, i * 0.698 - 1.1, i * 0.698 + 1.1);
      c.closePath();
    });
    pen.ball(pen.look.ink, 0.36, -0.12, 0.13, 0.16, 0.2, 0);
  },
  rocket: (pen, a, b) => pen.at(0, 0, 1, (p) => {
    p.poly(b, [[-0.16, 0.22], [-0.34, 0.42], [-0.12, 0.38]]);
    p.poly(b, [[0.16, 0.22], [0.34, 0.42], [0.12, 0.38]]);
    p.form(a, (c) => {
      c.moveTo(0, -0.52);
      c.bezierCurveTo(0.28, -0.2, 0.2, 0.2, 0.14, 0.36);
      c.lineTo(-0.14, 0.36);
      c.bezierCurveTo(-0.2, 0.2, -0.28, -0.2, 0, -0.52);
    });
    p.ball(p.look.pale, 0, -0.1, 0.09);
  }, 0.5),
  ghost: (pen, a) => {
    pen.form(light(pen.look, a, 0.3), (c) => {
      c.moveTo(-0.32, 0.44);
      c.bezierCurveTo(-0.36, -0.1, -0.3, -0.5, 0, -0.5);
      c.bezierCurveTo(0.3, -0.5, 0.36, -0.1, 0.32, 0.44);
      for (const x of [0.19, 0.06, -0.06, -0.19]) c.lineTo(x, x === 0.06 || x === -0.19 ? 0.46 : 0.32);
      c.closePath();
    });
    for (const x of [-0.11, 0.11]) pen.disc(pen.look.ink, x, -0.16, 0.05, 0.075);
    pen.disc(pen.look.ink, 0, 0.04, 0.05, 0.07);
  },
  spider: (pen, a) => {
    for (const side of [-1, 1]) for (let i = 0; i < 4; i++) pen.line(pen.look.ink, 0.045, [side * 0.12, 0.02], [side * (0.34 + (i % 2) * 0.04), -0.2 + i * 0.12], [side * 0.44, 0.02 + i * 0.13]);
    pen.line(pen.look.ink, 0.03, [0, -0.56], [0, -0.2]);
    pen.ball(a, 0, 0.04, 0.23);
    for (const x of [-0.07, 0.07]) pen.disc(pen.look.pale, x, 0.08, 0.045);
  },
  rain: (pen, a, b) => {
    pen.form(b, cloudPath);
    for (const [x, y] of [[-0.26, 0.3], [0, 0.4], [0.26, 0.3]]) pen.limb(a, [[x, y - 0.08], [x - 0.03, y + 0.06]], [0.015, 0.055]);
  },
  key: (pen, a) => {
    pen.arc(pen.look.ink, 0.16, -0.24, 0, 0.17, 0, TAU);
    pen.line(pen.look.ink, 0.15, [-0.08, 0], [0.44, 0]);
    pen.line(pen.look.ink, 0.13, [0.26, 0], [0.26, 0.18]);
    pen.line(pen.look.ink, 0.13, [0.42, 0], [0.42, 0.18]);
    pen.arc(a, 0.09, -0.24, 0, 0.17, 0, TAU);
    pen.line(a, 0.08, [-0.07, 0], [0.44, 0]);
    pen.line(a, 0.07, [0.26, 0], [0.26, 0.17]);
    pen.line(a, 0.07, [0.42, 0], [0.42, 0.17]);
  },
  gift: (pen, a, b) => {
    pen.box(a, -0.36, -0.12, 0.72, 0.54, 0.03);
    pen.box(light(pen.look, a, 0.2), -0.42, -0.2, 0.84, 0.16, 0.03);
    pen.flat(b, -0.08, -0.2, 0.16, 0.62);
    for (const side of [-1, 1]) pen.ball(b, side * 0.15, -0.32, 0.16, 0.09, side * -0.5);
  },
  mail: (pen, a, b) => {
    pen.box(light(pen.look, a, 0.4), -0.46, -0.3, 0.92, 0.62, 0.04);
    pen.line(deep(pen.look, a, 0.5), 0.045, [-0.44, -0.28], [0, 0.08], [0.44, -0.28]);
    pen.at(0, 0.08, 0.3, (seal) => seal.form(b, heartPath, 0.1));
  },
  fish: (pen, a, b) => {
    pen.poly(b, [[0.22, 0], [0.52, -0.26], [0.46, 0], [0.52, 0.26]]);
    pen.ball(a, -0.1, 0, 0.4, 0.27);
    pen.arc(deep(pen.look, a, 0.4), 0.045, -0.4, 0, 0.26, -0.8, 0.8);
    for (const x of [0, 0.13]) pen.arc(light(pen.look, a, 0.5), 0.04, x - 0.08, 0, 0.12, -1, 1);
    pen.disc(pen.look.ink, -0.32, -0.06, 0.045);
  },
  bone: (pen, a) => pen.form(light(pen.look, a, 0.4), (c) => {
    c.rect(-0.3, -0.1, 0.6, 0.2);
    for (const [x, y] of [[-0.34, -0.12], [-0.34, 0.12], [0.34, -0.12], [0.34, 0.12]]) {
      c.moveTo(x + 0.14, y);
      c.arc(x, y, 0.14, 0, TAU);
    }
  }),
  flower: (pen, a, b) => {
    pen.curve(near(pen.look, 130, 0.42), 0.07, [[0, 0], [0.05, 0.28], [0, 0.54]]);
    pen.limb(near(pen.look, 130, 0.42), [[0.03, 0.38], [0.24, 0.22]], [0.02, 0.08], 0);
    for (let i = 0; i < 6; i++) pen.ball(a, Math.cos(i * 1.047) * 0.21, -0.14 + Math.sin(i * 1.047) * 0.21, 0.14);
    pen.ball(b, 0, -0.14, 0.13);
  },
  sun: (pen, a, b) => {
    pen.form(b, starPath(10, 0.34, 0.54));
    pen.ball(a, 0, 0, 0.3);
    for (const x of [-0.1, 0.1]) pen.disc(pen.look.ink, x, -0.04, 0.035);
    pen.arc(pen.look.ink, 0.035, 0, 0.02, 0.11, 0.4, 2.74);
  },
  cake: (pen, a, b) => {
    pen.box(light(pen.look, a, 0.35), -0.4, -0.06, 0.8, 0.46, 0.05);
    pen.form(a, (c) => {
      c.moveTo(-0.42, -0.1);
      c.lineTo(0.42, -0.1);
      c.lineTo(0.42, 0.08);
      for (let i = 0; i < 4; i++) c.arc(0.315 - i * 0.21, 0.08, 0.105, 0, Math.PI);
      c.closePath();
    });
    for (const x of [-0.2, 0, 0.2]) {
      pen.line(b, 0.07, [x, -0.12], [x, -0.32]);
      pen.disc(near(pen.look, 45, 0.8), x, -0.43, 0.045, 0.075);
    }
  },
  cone: (pen, a, b) => {
    pen.poly(near(pen.look, 35, 0.66), [[-0.22, 0.02], [0.22, 0.02], [0, 0.54]]);
    pen.ball(a, -0.13, -0.08, 0.17);
    pen.ball(b, 0.13, -0.08, 0.17);
    pen.ball(light(pen.look, a, 0.5), 0, -0.3, 0.17);
    pen.ball(near(pen.look, 5, 0.5), 0.03, -0.48, 0.065);
  },
  mushroom: (pen, a) => {
    pen.box(light(pen.look, a, 0.8), -0.13, 0, 0.26, 0.42, [0, 0, 0.1, 0.1]);
    pen.form(a, (c) => {
      c.moveTo(-0.46, 0.06);
      c.bezierCurveTo(-0.44, -0.62, 0.44, -0.62, 0.46, 0.06);
      c.quadraticCurveTo(0, 0.18, -0.46, 0.06);
    });
    for (const [x, y, r] of [[-0.22, -0.1, 0.08], [0.06, -0.26, 0.09], [0.26, -0.04, 0.07]]) pen.disc(pen.look.pale, x, y, r);
  },
  house: (pen, a, b) => {
    pen.box(light(pen.look, a, 0.4), -0.32, -0.08, 0.64, 0.5, 0.02);
    pen.poly(b, [[-0.46, -0.06], [0, -0.48], [0.46, -0.06]]);
    pen.box(a, -0.09, 0.12, 0.18, 0.3, [0.09, 0.09, 0, 0]);
  },
  yarn: (pen, a) => {
    pen.ball(a, 0, 0, 0.38);
    for (const turn of [-0.5, 0.5]) pen.at(0, 0, 1, (p) => {
      for (const y of [-0.16, 0, 0.16]) p.curve(light(p.look, a, 0.5), 0.04, [[-0.32, y], [0, y - 0.08], [0.32, y]]);
    }, turn + 0.4);
    pen.curve(a, 0.06, [[0.2, 0.32], [0.4, 0.42], [0.54, 0.34]]);
  },
  star: (pen, a) => {
    pen.form(a, starPath(5, 0.24, 0.52));
    for (const x of [-0.08, 0.08]) pen.disc(pen.look.ink, x, -0.02, 0.035, 0.05);
  },
} satisfies Record<string, Picture>;
type PictureName = keyof typeof PICTURES;

// ── The creatures. Their feet stand at y = 0 and they look to the right. ─────────

type Mood = 'calm' | 'furry' | 'angry' | 'unsure' | 'whisper' | 'dream';
const SAYS: Record<Mood, readonly PictureName[]> = {
  calm: ['fish', 'flower', 'house', 'cone', 'mushroom', 'heart', 'cake', 'sun'],
  furry: ['bone', 'yarn', 'fish', 'cake', 'sun', 'heart', 'flower'],
  angry: ['bolt', 'flame', 'storm', 'swirl'],
  unsure: ['ghost', 'spider', 'rain', 'swirl'],
  whisper: ['key', 'gift', 'mail', 'heart'],
  dream: ['moon', 'sheep', 'rocket', 'star'],
};
interface Creature {
  /** 0 walks on four legs, 1 stands on two and has its face on the balloon, 2 is a bird */
  form: number;
  mood: Mood;
  coat: string;
  second: string;
  inside: string;
  says: PictureName;
  colors: [string, string];
  ears: number;
  shoes: number;
  step: number;
  tail: number;
}

function bodyPath(mood: Mood, rx: number, ry: number): (c: Ctx) => void {
  const around = (n: number, r: (i: number) => number) => Array.from({ length: n }, (_, i): Dot => {
    const t = (i / n) * TAU - 0.1;
    // A little squarer than an ellipse, so that a picture fits in
    const [cos, sin] = [Math.cos(t), Math.sin(t)];
    const k = r(i) / (Math.abs(cos) ** 2.4 + Math.abs(sin) ** 2.4) ** (1 / 2.4);
    return [cos * rx * k, sin * ry * k];
  });
  const sharp = (points: readonly Dot[]) => (c: Ctx) => {
    for (const point of points) c.lineTo(...point);
    c.closePath();
  };
  if (mood === 'angry') return sharp(around(36, (i) => (i % 2 ? 1.24 + ((i * 7) % 5) * 0.025 : 0.98)));
  if (mood === 'furry') return sharp(around(84, (i) => (i % 2 ? 1.09 : 0.99)));
  if (mood === 'unsure') return (c) => traceSmooth(c, around(44, (i) => (i % 4 < 2 ? 1.07 : 0.97)));
  if (mood === 'dream') return (c) => {
    const points = around(11, () => 0.93);
    points.forEach(([x, y], i) => {
      const [nx, ny] = points[(i + 1) % points.length];
      const [mx, my] = [(x + nx) / 2, (y + ny) / 2];
      const far = Math.hypot(nx - x, ny - y) * 0.62;
      const long = Math.hypot(mx / rx, my / ry) * Math.hypot(mx, my) || 1;
      if (!i) c.moveTo(x, y);
      c.bezierCurveTo(x + (mx / long) * far * 0.9, y + (my / long) * far * 1.1, nx + (mx / long) * far * 0.9, ny + (my / long) * far * 1.1, nx, ny);
    });
    c.closePath();
  };
  return (c) => traceSmooth(c, around(24, () => 1));
}

function drawEars(pen: Pen, kind: number, coat: string, second: string, spread: number, y: number) {
  const inner = light(pen.look, second, 0.25);
  for (const side of [-1, 1]) pen.at(side * spread, y, 1, (ear) => {
    if (kind === 0) {
      ear.poly(coat, [[-0.1, 0.06], [0.04, -0.24], [0.13, 0.04]]);
      ear.facet(inner, [-0.03, 0.0], [0.045, -0.15], [0.08, 0.0]);
    } else if (kind === 1) {
      ear.limb(coat, [[0, 0.04], [0.04, -0.2], [0.07, -0.42]], [0.06, 0.085, 0.03]);
      ear.limb(inner, [[0.015, -0.06], [0.04, -0.2], [0.065, -0.34]], [0.02, 0.04, 0.012], 0);
    } else if (kind === 2) {
      ear.ball(coat, 0.03, -0.06, 0.115);
      ear.disc(inner, 0.03, -0.055, 0.06);
    } else if (kind === 3) ear.limb(second, [[0, 0], [0.13, 0.02], [0.17, 0.2]], [0.05, 0.08, 0.065]);
    else if (kind === 4) {
      ear.curve(ear.look.ink, 0.035, [[-0.02, 0.05], [0.0, -0.16], [0.08, -0.28]]);
      ear.ball(second, 0.09, -0.3, 0.055);
    } else if (kind === 5) ear.limb(light(ear.look, second, 0.5), [[0, 0.04], [0.09, -0.1], [0.07, -0.25]], [0.06, 0.045, 0.006]);
    else for (let i = 0; i < 3; i++) ear.limb(coat, [[0, 0.04], [0.06 * (i - 1) + 0.03, -0.14], [0.13 * (i - 1) + 0.03, -0.24]], [0.035, 0.03, 0.006]);
  }, 0, side < 0);
}

/** Eyes and mouth. `side` tells how far the face is turned to the right. */
function drawFace(pen: Pen, mood: Mood, gap: number, turned: number) {
  const { ink, pale } = pen.look;
  const eyes: Dot[] = [[turned - gap, 0], [turned + gap, 0]];
  const mouthX = turned * 1.6;
  if (mood === 'dream') {
    for (const [x, y] of eyes) pen.arc(ink, 0.024, x, y - 0.015, 0.045, 0.35, 2.8);
    pen.ball(ink, mouthX, 0.105, 0.022, 0.03, 0, 0);
    return;
  }
  const big = mood === 'unsure' ? 0.085 : 0.066;
  for (const [x, y] of eyes) {
    pen.ball(pale, x, y, big, big * 1.12, 0, 0.022);
    const look = mood === 'whisper' ? 0.028 : mood === 'unsure' ? 0 : 0.014;
    pen.disc(ink, x + look, y + (mood === 'angry' ? 0.016 : 0.004), mood === 'unsure' ? 0.026 : 0.037);
    if (mood !== 'unsure') pen.disc(pale, x + look + 0.012, y - 0.012, 0.012);
  }
  if (mood === 'angry') {
    pen.line(ink, 0.042, [eyes[0][0] - 0.09, -0.12], [eyes[0][0] + 0.06, -0.045]);
    pen.line(ink, 0.042, [eyes[1][0] + 0.09, -0.12], [eyes[1][0] - 0.06, -0.045]);
    pen.poly(pale, [[mouthX - 0.1, 0.11], [mouthX + 0.1, 0.11], [mouthX + 0.085, 0.18], [mouthX - 0.085, 0.18]], 0.022);
    for (const x of [-0.045, 0, 0.045]) pen.line(ink, 0.016, [mouthX + x, 0.115], [mouthX + x, 0.175]);
  } else if (mood === 'unsure') {
    pen.curve(ink, 0.024, [[mouthX - 0.08, 0.14], [mouthX - 0.04, 0.115], [mouthX, 0.14], [mouthX + 0.04, 0.115], [mouthX + 0.08, 0.14]]);
  } else if (mood === 'whisper') pen.ball(ink, mouthX + 0.02, 0.125, 0.026, 0.032, 0, 0);
  else {
    pen.form(ink, (c) => {
      c.moveTo(mouthX - 0.075, 0.095);
      c.quadraticCurveTo(mouthX, 0.125, mouthX + 0.075, 0.095);
      c.quadraticCurveTo(mouthX + 0.05, 0.21, mouthX, 0.21);
      c.quadraticCurveTo(mouthX - 0.05, 0.21, mouthX - 0.075, 0.095);
    }, 0);
    pen.disc(near(pen.look, 5, 0.6), mouthX, 0.18, 0.035, 0.022);
  }
  for (const side of [-1, 1]) pen.disc(withAlpha(near(pen.look, 5, 0.62), 0.55), turned + side * (gap + 0.075), 0.085, 0.036, 0.026);
}

/** Middle and half size of the balloon, for every form */
const BODY = [
  { y: -0.6, rx: 0.47, ry: 0.33 },
  { y: -0.66, rx: 0.4, ry: 0.43 },
  { y: -0.64, rx: 0.41, ry: 0.35 },
] as const;

function drawCreature(pen: Pen, creature: Creature) {
  const { form, mood, coat, second, inside, says, colors, ears, shoes, step, tail } = creature;
  const { look } = pen;
  const { y, rx, ry } = BODY[form];
  const lying = mood === 'dream' && form === 0;
  const low = lying ? 0.2 : 0;
  const dashed = mood === 'whisper';
  const far = deep(look, coat, 0.28);
  const leg = (x: number, swing: number, color: string, behind: boolean) => {
    const foot = x + swing;
    if (form === 2) {
      const thin = near(look, 28, 0.5);
      pen.line(deep(look, thin, 0.72), 0.075, [x, -0.34], [foot, -0.03]);
      pen.line(thin, 0.045, [x, -0.34], [foot, -0.03]);
      for (const dx of [-0.07, 0.03, 0.12]) {
        pen.line(deep(look, thin, 0.72), 0.065, [foot, -0.04], [foot + dx, -0.005]);
        pen.line(thin, 0.038, [foot, -0.04], [foot + dx, -0.005]);
      }
      return;
    }
    pen.limb(color, [[x, -0.38], [x + swing * 0.4 + 0.02, -0.2], [foot, -0.06]], [0.085, 0.07, 0.06]);
    if (shoes === 0) pen.ball(color, foot + 0.035, -0.045, 0.1, 0.052);
    else pen.form(shoes === 1 ? second : look.ink, (c) => {
      const top = shoes === 1 ? -0.17 : -0.1;
      c.moveTo(foot - 0.075, top);
      c.lineTo(foot + 0.07, top);
      c.quadraticCurveTo(foot + 0.08, -0.09, foot + 0.17, -0.07);
      c.quadraticCurveTo(foot + 0.2, 0, foot + 0.15, 0);
      c.lineTo(foot - 0.08, 0);
      c.closePath();
    });
    if (shoes === 1 && !behind) pen.line(light(look, second, 0.6), 0.03, [foot - 0.06, -0.135], [foot + 0.055, -0.135]);
  };
  const swing = Math.sin(step * TAU) * 0.1;
  if (!lying) {
    if (form === 0) {
      leg(-0.2, -swing - 0.03, far, true);
      leg(0.32, swing + 0.03, far, true);
    } else leg(-0.13, form === 1 ? -swing : swing, form === 1 ? coat : far, true);
  }
  // The point of a balloon is its tail; a dream trails off in small balls.
  const root: Dot = [-rx * 0.82, y + ry * 0.42 + low];
  const tailPoints: Dot[] = tail < 0.5 ? [root, [-rx - 0.2, y + ry * 0.5 + low], [-rx - 0.36, y - ry * 0.3 + low], [-rx - 0.26, y - ry * 1.15 + low]] : [root, [-rx - 0.2, y + ry * 0.75 + low], [-rx - 0.42, y + ry * 0.35 + low], [-rx - 0.6, y - ry * 0.25 + low]];
  const tailOut = (color: string, widths: number[], rim?: number) => pen.limb(color, tailPoints, widths, rim);
  if (mood === 'dream') for (const [i, [dx, dy, r]] of ([[0.1, 0.04, 0.095], [0.29, -0.1, 0.068], [0.42, -0.3, 0.045]] as const).entries()) {
    pen.ball(coat, -rx - dx, y + ry * 0.45 + low + dy, r);
    if (i < 2) pen.disc(inside, -rx - dx, y + ry * 0.45 + low + dy, r * 0.58);
  } else tailOut(dashed ? inside : coat, [0.17, 0.11, 0.06, 0.006]);
  const trace = bodyPath(mood, rx, ry);
  pen.at(0, y + low, 1, (body) => {
    body.form(dashed ? inside : coat, trace);
    if (!dashed) {
      const k = mood === 'angry' ? 0.86 : 0.83;
      body.form(inside, bodyPath(mood === 'furry' ? 'calm' : mood, rx * k, ry * (k - 0.03)), 0);
    }
  });
  if (!dashed && mood !== 'dream') pen.limb(inside, [[root[0] + 0.12, root[1] - 0.04], ...tailPoints.slice(1, 3)], [0.075, 0.05, 0.004], 0);
  if (dashed) {
    const { ctx } = pen;
    ctx.save();
    ctx.setLineDash([0.1, 0.085]);
    ctx.lineCap = 'butt';
    pen.at(0, y, 1, (body) => {
      body.ctx.strokeStyle = coat;
      body.ctx.lineWidth = 0.075;
      body.ctx.beginPath();
      bodyPath('calm', rx * 0.96, ry * 0.95)(body.ctx);
      body.ctx.stroke();
    });
    ctx.restore();
  }
  pen.at(form === 0 ? -0.05 : 0, y + low + (form === 1 ? 0.12 : 0.01), form === 1 ? 0.46 : 0.5, (picture) => (PICTURES[says] as Picture)(picture, ...colors), 0, false, 0.045);

  if (form === 0) {
    if (lying) for (const x of [-0.22, 0.3]) pen.ball(coat, x, -0.05, 0.13, 0.058);
    else {
      leg(-0.3, swing, coat, false);
      leg(0.24, -swing, coat, false);
    }
    // The head in front of the balloon
    const [hx, hy] = lying ? [0.56, -0.24] : [0.55, -0.86];
    pen.at(hx, hy, 1, (head) => {
      if (ears !== 3) drawEars(head, ears, coat, second, 0.1, -0.15);
      head.ball(coat, 0, 0, 0.225, 0.195);
      head.ball(light(look, coat, 0.55), 0.15, 0.075, 0.135, 0.1);
      head.ball(look.ink, 0.25, 0.03, 0.045, 0.036, 0, 0);
      if (ears === 3) drawEars(head, ears, coat, second, 0.14, -0.13);
      head.at(-0.01, -0.045, 1, (face) => drawFace(face, mood, 0.082, 0.05));
    }, lying ? 0.15 : 0);
  } else if (form === 1) {
    leg(0.13, swing, coat, false);
    // The face looks over the upper edge, the arms talk along
    const top = y - ry;
    const spiky = mood === 'angry' ? 0.05 : 0;
    drawEars(pen, ears, coat, second, 0.24, top + 0.02 - spiky);
    pen.ball(coat, 0, top + 0.1, 0.27, 0.19);
    pen.at(0.02, top + 0.06, 1, (face) => drawFace(face, mood, 0.1, 0.02));
    const wave = Math.cos(step * TAU);
    for (const side of [-1, 1]) {
      const up = mood === 'whisper' ? 0.1 : side * wave > 0 ? -0.26 : 0.16;
      pen.limb(coat, [[side * rx * 0.96, y + 0.02], [side * (rx + 0.14), y + 0.02 + up * 0.35], [side * (rx + (mood === 'whisper' ? 0.02 : 0.19)), y + up]], [0.055, 0.045, 0.06]);
    }
  } else {
    leg(0.13, -swing, near(look, 28, 0.5), false);
    // A bird: crest, beak and one small wing
    pen.at(rx * 0.72, y - ry * 0.86, 1, (head) => {
      for (let i = 0; i < 3; i++) head.limb(second, [[-0.06 + i * 0.04, -0.14], [-0.14 + i * 0.09, -0.29], [-0.17 + i * 0.15, -0.4 - (i % 2) * 0.05]], [0.025, 0.045, 0.012]);
      const open = mood === 'angry' || mood === 'furry' ? 0.07 : 0.02;
      const beak = near(look, 38, 0.62);
      head.poly(deep(look, beak, 0.2), [[0.12, 0.03], [0.4, 0.06 + open], [0.1, 0.13]]);
      head.poly(beak, [[0.11, -0.07], [0.44, 0.03 - open * 0.5], [0.12, 0.06]]);
      head.ball(coat, 0, 0, 0.2, 0.19);
      const eye = mood === 'dream' ? 0 : mood === 'unsure' ? 0.075 : 0.06;
      if (eye) {
        head.ball(look.pale, 0.05, -0.04, eye, eye * 1.1, 0, 0.022);
        head.disc(look.ink, 0.07, -0.035, 0.032);
        if (mood === 'angry') head.line(look.ink, 0.04, [-0.03, -0.14], [0.13, -0.075]);
      } else head.arc(look.ink, 0.026, 0.05, -0.05, 0.05, 0.3, 2.8);
      head.disc(withAlpha(near(look, 5, 0.62), 0.55), -0.02, 0.07, 0.042, 0.03);
    });
    pen.form(coat, (c) => {
      const flap = -0.24 * Math.max(0, Math.cos(step * TAU));
      c.moveTo(-rx * 0.62, y - 0.12);
      c.bezierCurveTo(-rx - 0.12, y - 0.14, -rx - 0.24, y + flap, -rx - 0.3, y + 0.03 + flap);
      c.quadraticCurveTo(-rx - 0.12, y + 0.2 + flap * 0.4, -rx * 0.66, y + 0.1);
      c.closePath();
    });
  }
  if (mood === 'unsure') for (const [x, dy] of [[-0.3, -0.18], [0.12, -0.26]]) pen.limb(near(look, 205, 0.72), [[x, y - ry + dy - 0.05], [x - 0.015, y - ry + dy + 0.03]], [0.008, 0.035]);
}

interface Actor {
  x: number;
  y: number;
  size: number;
  mirror: boolean;
  lean: number;
  creature: Creature;
}

// scheme-mode: background tints the hills, creatures and what they say take turns through the palette
export const balloonCreatureTalk: PatternGenerator = {
  name: 'balloon-creature-talk',
  displayName: 'Balloon Creature Talk',
  description:
    'Speech balloons that are creatures themselves, with ears, legs, fur and a real tail: they carry their pictures over the hills, sniff at each other, argue in spikes, tremble in waves, whisper in dots, dream in clouds and stand on each other in stacks.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const granularity = zoomOf(getParam(options, paramDefs, 'granularity'), options);
    const creatureSize = getParam(options, paramDefs, 'creatureSize');
    const moods = getParam(options, paramDefs, 'moods');
    const company = getParam(options, paramDefs, 'company');

    const look = lookOf(bg, fgColors);
    const unit = Math.min(width, height) / granularity;
    const inPicture = pictureTest(options, { unit });
    const plan = forkRand(rand);
    const [slideX, slideY, first] = rolls(plan, 3);
    const groupAt = forkPlaces(rand);
    const groundAt = forkPlaces(rand);
    const colors = look.single ? [look.brights[0], look.ink, look.brights[1]] : look.brights;
    const inside = look.night ? lerpColor(look.pale, look.ink, 0.04) : lerpColor(look.pale, '#ffffff', 0.35);

    const makeCreature = (own: Rand, given: Partial<Creature> = {}): Creature => {
      const [form, moody, which, coatRoll, secondRoll, saysRoll, aRoll, bRoll, ears, shoes, step, tail] = rolls(own, 12);
      const mood = given.mood ?? (moody < moods ? pick(['angry', 'unsure', 'whisper', 'dream'] as const, which) : which < 0.5 ? 'calm' : 'furry');
      const coat = given.coat ?? pick(colors, coatRoll);
      const a = distinct(inside, [pick(colors, aRoll), ...colors, look.ink], 110);
      return {
        form: Math.floor(form * 3),
        coat,
        second: distinct(coat, [pick(withoutColor(colors, coat), secondRoll), ...colors, look.pale, look.ink], 90),
        inside,
        says: pick(SAYS[mood], saysRoll),
        colors: [a, distinct(a, [pick(withoutColor(colors, a), bRoll), look.ink], 90)],
        ears: Math.floor(ears * 7),
        shoes: Math.floor(shoes * 3),
        step,
        tail,
        ...given,
        mood,
      };
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.006);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [down, across] = [0.355 * creatureSize, 0.67 * creatureSize];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY * 0.3 + 0.32) * down];
    const size = 0.225 * creatureSize;

    const hills = colors.map((color) => (look.single ? lerpColor(look.night ? look.ink : look.pale, look.night ? look.pale : look.ink, look.night ? 0.2 : 0.1) : look.night ? toned(look, lerpColor(bg, color, 0.34), 0.2) : lerpColor(bg, color, 0.24)));
    for (let row = Math.floor((-halfY - offY) / down) - 1; row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const ground = offY + row * down;
      const hill = hills[(((row + Math.floor(first * hills.length)) % hills.length) + hills.length) % hills.length];
      const shade = lerpColor(hill, look.ink, row % 2 ? 0.05 : 0);
      const rise = (x: number) => Math.sin(x * 3.1 + row * 2.4) * 0.018 * creatureSize + Math.sin(x * 7.3 + row) * 0.006 * creatureSize;
      const from = Math.floor(-halfX / 0.06) - 1;
      const to = Math.ceil(halfX / 0.06) + 1;
      pen.form(shade, (c) => {
        c.moveTo(from * 0.06, ground + down * 1.6);
        for (let i = from; i <= to; i++) c.lineTo(i * 0.06, ground - 0.075 * creatureSize + rise(i * 0.06));
        c.lineTo(to * 0.06, ground + down * 1.6);
        c.closePath();
      }, 0);
      const strong = lerpColor(shade, look.night ? look.pale : look.ink, 0.16);
      // Grass and the prints of those who passed
      for (let i = Math.floor((-halfX - offX) / 0.17) - 1; i <= Math.ceil((halfX - offX) / 0.17) + 1; i++) {
        const [there, dx, dy, tint] = rolls(groundAt(row, i), 4);
        const [x, y] = [offX + (i + dx) * 0.17, ground + rise((i + dx) * 0.17) - 0.062 * creatureSize + dy * 0.12 * creatureSize];
        if (there < 0.42) pen.at(x, y, 0.035 * creatureSize, (tuft) => {
          for (const k of [-1, 0, 1]) tuft.limb(strong, [[k * 0.15, 0], [k * 0.35, -0.5], [k * 0.7, -0.85 - (k ? 0 : 0.25)]], [0.1, 0.08, 0.01], 0);
        });
        else if (there < 0.56) pen.at(x, y, 0.03 * creatureSize, (bloom) => {
          bloom.line(strong, 0.14, [0, 0], [0, -0.7]);
          const color = pick(colors, tint);
          for (let k = 0; k < 5; k++) bloom.disc(color, Math.cos(k * 1.257) * 0.24, -0.95 + Math.sin(k * 1.257) * 0.24, 0.22);
          bloom.disc(look.pale, 0, -0.95, 0.15);
        });
        else if (there < 0.8) for (let k = 0; k < 4; k++) pen.disc(strong, x + k * 0.028 * creatureSize, y + (k % 2) * 0.014 * creatureSize, 0.0075 * creatureSize, 0.0048 * creatureSize, -0.2);
      }

      const actors: Actor[] = [];
      const extras: (() => void)[] = [];
      for (let i = Math.floor((-halfX - offX) / across) - 2; i <= Math.ceil((halfX - offX) / across) + 2; i++) {
        const own = groupAt(row, i);
        const [kindRoll, together, flip, jitter, tiltA, tiltB] = rolls(own, 6);
        const mid = offX + (i + 0.5 + (Math.abs(row) % 2) * 0.5 + (jitter - 0.5) * 0.06) * across;
        const put = (dx: number, k: number, mirror: boolean, creature: Creature, dy = 0, lean = 0) => {
          const way = flip < 0.5 ? 1 : -1;
          actors.push({ x: mid + dx * way * creatureSize, y: ground + rise(mid + dx * way * creatureSize) - dy, size: size * k, mirror: mirror !== flip > 0.5, lean: lean * way, creature });
        };
        const spark = (draw: (p: Pen) => void, dx: number, dy: number, k: number) => extras.push(() => pen.at(mid + dx * (flip < 0.5 ? 1 : -1) * creatureSize, ground + rise(mid) - dy * creatureSize, k * creatureSize, draw, 0, false, 0.05));
        const one = makeCreature(own);
        const two = makeCreature(own);
        const three = makeCreature(own);
        const four = makeCreature(own);
        const kid = (parent: Creature, child: Creature): Creature => ({ ...child, form: parent.form, coat: parent.coat, ears: parent.ears, shoes: 0 });
        const kind = Math.floor(kindRoll * 5);
        if (together > company * 1.1) {
          put(-0.17, 1, false, one);
          put(0.15, 0.84, tiltA < 0.4, two);
        } else if (kind === 0) {
          // An argument
          const [a, b] = [makeCreature(own, { mood: 'angry', form: 0 }), makeCreature(own, { mood: 'angry', form: 0 })];
          put(-0.182, 1, false, { ...a, ears: a.ears === 3 ? 0 : a.ears }, 0, 0.07);
          put(0.182, 1, true, { ...b, coat: a.coat === b.coat ? b.second : b.coat }, 0, -0.07);
          spark((p) => p.form(near(look, 48, 0.82), starPath(8, 0.45, 1), 0.12), 0, 0.29, 0.036);
        } else if (kind === 1) {
          // Two noses meet
          const [a, b] = [makeCreature(own, { mood: tiltA < 0.5 ? 'furry' : 'calm', form: 0, tail: 0 }), makeCreature(own, { mood: tiltB < 0.5 ? 'furry' : 'calm', form: 0, tail: 0 })];
          put(-0.18, 1, false, { ...a, says: 'heart' });
          put(0.176, 0.94, true, { ...b, coat: a.coat === b.coat ? b.second : b.coat, says: tiltA < 0.5 ? 'flower' : 'bone' });
          for (const [dx, dy, k] of [[0, 0.285, 0.05], [0.035, 0.335, 0.032]]) spark((p) => p.form(near(look, 5, 0.52), heartPath, 0.1), dx, dy, k);
        } else if (kind === 2) {
          // A tower of three, and somebody who has to look up
          put(-0.12, 0.98, false, { ...one, form: 0, mood: 'calm', says: pick(SAYS.calm, tiltA) });
          put(-0.13, 0.62, true, { ...two, form: 1, coat: two.coat === one.coat ? two.second : two.coat }, 0.93 * size * 0.98, 0.05);
          put(-0.125, 0.4, false, { ...three, form: 2 }, 0.93 * size * 0.98 + 1.12 * size * 0.62, -0.06);
          put(0.185, 0.66, true, { ...four, mood: 'unsure', says: 'swirl' });
        } else if (kind === 3) {
          // A dreamer, and small ones who sleep along
          put(-0.09, 1.08, false, { ...one, mood: 'dream', form: 0, says: pick(SAYS.dream, tiltA) });
          put(-0.11, 0.36, false, { ...three, mood: 'dream', form: 2, says: 'star' }, 0.71 * size * 1.08);
          put(0.225, 0.62, true, { ...two, mood: 'whisper', says: pick(SAYS.whisper, tiltB) });
        } else {
          // A parent with a row of children
          put(0.165, 1.02, false, one);
          put(-0.07, 0.42, false, kid(one, two));
          put(-0.18, 0.38, false, kid(one, three));
          put(-0.28, 0.34, false, kid(one, four));
        }
      }
      const visible = actors.filter((actor) => inPicture(actor.x, actor.y - actor.size * 0.6, actor.size * 1.15));
      for (const { x, y, size: big, creature } of visible) if (Math.abs(y - ground) < 0.04 * creatureSize) pen.disc(withAlpha(look.night ? '#000000' : look.ink, look.night ? 0.32 : 0.16), x, y, big * (creature.form === 0 ? 0.62 : 0.44), big * 0.075);
      for (const { x, y, size: big, mirror, lean, creature } of visible) pen.at(x, y, big, (p) => drawCreature(p, creature), lean, mirror, 0.03);
      for (const paint of extras) paint();
    }
    ctx.restore();
  },
};
