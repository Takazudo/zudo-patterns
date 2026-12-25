import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  hasWarmth,
  nearestHue,
  pictureTest,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tableSize', label: 'Table Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'chatter', label: 'Chatter', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'orders', label: 'Orders', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const lightness = (color: string) => contrastRatio(color, '#000000');

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
  /** Natural skin tones fit the palette */
  warm: boolean;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = new Set(fgColors).size === 1 || strong.length === 0;
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.5, 0.2, 0.68]) : strong,
    single,
    night: contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000'),
    warm,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86'] : tones([0.9, 0.66, 0.78]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e'] : tones([0.08, 0.3, 0.02]),
  };
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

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
      ctx.strokeStyle = edge ?? (typeof color === 'string' ? deep(look, color, 0.72) : look.ink);
      ctx.stroke();
    }
    ctx.fillStyle = color;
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
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const point of points) ctx.lineTo(...point);
    ctx.stroke();
  }
  curve(color: string, width: number, points: readonly Dot[], closed = false) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    traceSmooth(ctx, points, closed);
    ctx.stroke();
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.7 / this.pixel);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x, y, r, from, to);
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

// ── Tones: palette colours with a set brightness, so that the small pictures read without their hue ───────

interface Tones {
  look: Look;
  ink: string;
  pale: string;
  /** Any colour with a brightness between ink (0) and pale (1) */
  toned: (color: string, level: number) => string;
  red: string;
  gold: string;
  green: string;
  blue: string;
  violet: string;
  grey: string;
}

function tonesOf(look: Look): Tones {
  const { ink, pale, brights, single } = look;
  const span = Math.log(lightness(pale) / lightness(ink));
  const toned = (color: string, level: number) => {
    if (span < 0.05) return color;
    const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
    return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
  };
  const near = (hue: number, level: number) => toned(single ? brights[0] : nearestHue(brights, hue), level);
  return { look, ink, pale, toned, red: near(8, 0.48), gold: near(45, 0.8), green: near(140, 0.46), blue: near(214, 0.4), violet: near(290, 0.42), grey: lerpColor(ink, pale, 0.62) };
}

// ── Pictures for the balloons, one unit wide and high about (0, 0) ─────────

type Picture = (pen: Pen, c: Tones) => void;

const eyes = (pen: Pen, x: number, y: number, gap: number, r: number) => {
  for (const side of [-1, 1]) pen.disc(pen.look.ink, x + side * gap, y, r, r * 1.25);
};
const smile = (pen: Pen, x: number, y: number, r: number, width = 0.03) => pen.arc(pen.look.ink, width, x, y, r, 0.15 * Math.PI, 0.85 * Math.PI);

function catHead(pen: Pen, color: string, inner: string, s: number, y: number) {
  pen.form(color, (c) => {
    c.moveTo(-0.36 * s, y + 0.02 * s);
    c.lineTo(-0.35 * s, y - 0.44 * s);
    c.lineTo(-0.13 * s, y - 0.28 * s);
    c.lineTo(0.13 * s, y - 0.28 * s);
    c.lineTo(0.35 * s, y - 0.44 * s);
    c.lineTo(0.36 * s, y + 0.02 * s);
    c.bezierCurveTo(0.34 * s, y + 0.34 * s, -0.34 * s, y + 0.34 * s, -0.36 * s, y + 0.02 * s);
  });
  for (const side of [-1, 1]) {
    pen.facet(inner, [side * 0.31 * s, y - 0.35 * s], [side * 0.2 * s, y - 0.26 * s], [side * 0.31 * s, y - 0.17 * s]);
    for (const k of [0, 1]) pen.line(pen.look.ink, 0.018, [side * 0.2 * s, y + (0.07 + k * 0.06) * s], [side * 0.44 * s, y + (0.03 + k * 0.1) * s]);
  }
  eyes(pen, 0, y - 0.03 * s, 0.14 * s, 0.045 * s);
  pen.facet(inner, [-0.04 * s, y + 0.06 * s], [0.04 * s, y + 0.06 * s], [0, y + 0.11 * s]);
  pen.curve(pen.look.ink, 0.024, [[-0.09 * s, y + 0.15 * s], [-0.04 * s, y + 0.18 * s], [0, y + 0.12 * s], [0.04 * s, y + 0.18 * s], [0.09 * s, y + 0.15 * s]]);
}

function fish(pen: Pen, color: string, stripe: string, s: number, y = 0) {
  pen.form(color, (c) => {
    c.moveTo(-0.42 * s, y);
    c.bezierCurveTo(-0.2 * s, y - 0.34 * s, 0.14 * s, y - 0.24 * s, 0.26 * s, y - 0.03 * s);
    c.lineTo(0.46 * s, y - 0.22 * s);
    c.quadraticCurveTo(0.38 * s, y, 0.46 * s, y + 0.22 * s);
    c.lineTo(0.26 * s, y + 0.03 * s);
    c.bezierCurveTo(0.14 * s, y + 0.24 * s, -0.2 * s, y + 0.34 * s, -0.42 * s, y);
  });
  for (const x of [-0.1, 0.04]) pen.arc(stripe, 0.05 * s, (x - 0.16) * s, y, 0.18 * s, -0.8, 0.8);
  pen.disc(pen.look.pale, -0.26 * s, y - 0.05 * s, 0.055 * s);
  pen.disc(pen.look.ink, -0.27 * s, y - 0.05 * s, 0.028 * s);
}

function cloudlet(pen: Pen, color: string, y: number) {
  pen.form(color, (c) => {
    c.moveTo(-0.32, y + 0.14);
    c.bezierCurveTo(-0.5, y + 0.12, -0.46, y - 0.14, -0.26, y - 0.09);
    c.bezierCurveTo(-0.22, y - 0.32, 0.1, y - 0.32, 0.14, y - 0.13);
    c.bezierCurveTo(0.4, y - 0.24, 0.52, y + 0.12, 0.32, y + 0.14);
    c.closePath();
  });
}

const heart = (pen: Pen, color: string, x: number, y: number, s: number, rim?: number) =>
  pen.form(color, (c) => {
    c.moveTo(x, y + 0.36 * s);
    c.bezierCurveTo(x - 0.62 * s, y - 0.06 * s, x - 0.32 * s, y - 0.5 * s, x, y - 0.17 * s);
    c.bezierCurveTo(x + 0.32 * s, y - 0.5 * s, x + 0.62 * s, y - 0.06 * s, x, y + 0.36 * s);
  }, rim);

const star = (pen: Pen, color: string, x: number, y: number, r: number, rim?: number) =>
  pen.form(color, (c) => {
    for (let i = 0; i < 10; i++) c.lineTo(x + Math.sin((i * TAU) / 10) * r * (i % 2 ? 0.45 : 1), y - Math.cos((i * TAU) / 10) * r * (i % 2 ? 0.45 : 1));
    c.closePath();
  }, rim);

/** Every table has one topic. Its three pictures answer each other, and the last one wins. */
const TOPICS: readonly (readonly [Picture, Picture, Picture])[] = [
  // Cat, bigger cat, lion
  [
    (pen, c) => {
      pen.curve(c.grey, 0.09, [[0.16, 0.36], [0.36, 0.32], [0.38, 0.12]]);
      pen.form(c.grey, (g) => g.ellipse(0, 0.24, 0.17, 0.2, 0, 0, TAU));
      catHead(pen, c.grey, c.red, 0.72, -0.08);
    },
    (pen, c) => {
      pen.form(c.gold, (g) => g.ellipse(0, 0.26, 0.38, 0.22, 0, 0, TAU));
      catHead(pen, c.gold, c.red, 1.02, -0.06);
      for (const x of [-0.08, 0, 0.08]) pen.line(c.toned(c.gold, 0.5), 0.035, [x, -0.32], [x, -0.2]);
      for (const side of [-1, 1]) pen.line(c.toned(c.gold, 0.5), 0.035, [side * 0.34, 0.2], [side * 0.2, 0.24]);
    },
    (pen, c) => {
      pen.form(c.toned(c.red, 0.42), (g) => {
        for (let i = 0; i < 28; i++) g.lineTo(Math.cos((i * TAU) / 28) * (i % 2 ? 0.4 : 0.52), 0.02 + Math.sin((i * TAU) / 28) * (i % 2 ? 0.4 : 0.5));
        g.closePath();
      });
      for (const side of [-1, 1]) pen.ball(c.gold, side * 0.24, -0.23, 0.085);
      pen.ball(c.gold, 0, 0.02, 0.3, 0.29);
      eyes(pen, 0, -0.05, 0.11, 0.034);
      pen.ball(c.pale, 0, 0.13, 0.15, 0.1);
      pen.facet(c.ink, [-0.06, 0.04], [0.06, 0.04], [0, 0.11]);
      pen.poly(c.gold, [[-0.17, -0.36], [-0.2, -0.54], [-0.08, -0.45], [0, -0.57], [0.08, -0.45], [0.2, -0.54], [0.17, -0.36]]);
    },
  ],
  // The one that got away
  [
    (pen, c) => fish(pen, c.green, c.pale, 0.62),
    (pen, c) => fish(pen, c.red, c.gold, 1.05),
    (pen, c) => {
      pen.form(c.blue, (g) => {
        g.moveTo(-0.48, 0.06);
        g.bezierCurveTo(-0.46, -0.32, 0.06, -0.3, 0.26, -0.02);
        g.quadraticCurveTo(0.36, 0.0, 0.38, -0.16);
        g.quadraticCurveTo(0.24, -0.24, 0.24, -0.36);
        g.quadraticCurveTo(0.4, -0.36, 0.42, -0.26);
        g.quadraticCurveTo(0.46, -0.36, 0.56, -0.34);
        g.quadraticCurveTo(0.56, -0.22, 0.48, -0.15);
        g.bezierCurveTo(0.52, 0.24, 0.2, 0.34, -0.12, 0.32);
        g.bezierCurveTo(-0.38, 0.32, -0.48, 0.2, -0.48, 0.06);
      });
      pen.form(c.pale, (g) => {
        g.moveTo(-0.46, 0.12);
        g.quadraticCurveTo(-0.2, 0.14, 0.0, 0.28);
        g.quadraticCurveTo(-0.32, 0.36, -0.46, 0.12);
      }, 0);
      pen.disc(c.ink, -0.29, 0.0, 0.03);
      for (const side of [-1, 1]) pen.curve(c.toned(c.blue, 0.62), 0.05, [[-0.12, -0.28], [-0.12 + side * 0.03, -0.44], [-0.12 + side * 0.15, -0.46], [-0.12 + side * 0.18, -0.36]]);
    },
  ],
  // Sun, rain, thunder
  [
    (pen, c) => {
      for (let i = 0; i < 10; i++) pen.line(c.gold, 0.06, [Math.cos(i * 0.628) * 0.34, Math.sin(i * 0.628) * 0.34], [Math.cos(i * 0.628) * 0.46, Math.sin(i * 0.628) * 0.46]);
      pen.ball(c.gold, 0, 0, 0.26);
      eyes(pen, 0, -0.03, 0.09, 0.028);
      smile(pen, 0, 0.04, 0.09);
    },
    (pen, c) => {
      cloudlet(pen, c.toned(c.blue, 0.78), -0.1);
      for (const [x, y] of [[-0.26, 0.2], [-0.06, 0.3], [0.14, 0.2], [0.3, 0.32]]) pen.form(c.blue, (g) => {
        g.arc(x, y + 0.04, 0.055, 0, Math.PI);
        g.quadraticCurveTo(x - 0.05, y - 0.02, x, y - 0.11);
        g.quadraticCurveTo(x + 0.05, y - 0.02, x + 0.055, y + 0.04);
      }, 0);
    },
    (pen, c) => {
      cloudlet(pen, c.toned(c.violet, 0.28), -0.2);
      pen.poly(c.gold, [[0.08, -0.1], [-0.16, 0.18], [-0.02, 0.18], [-0.12, 0.5], [0.2, 0.08], [0.05, 0.08], [0.18, -0.1]]);
      for (const x of [-0.34, 0.34]) pen.poly(c.gold, [[x, 0.02], [x - 0.09, 0.16], [x - 0.01, 0.16], [x - 0.05, 0.3], [x + 0.08, 0.1], [x, 0.1]]);
    },
  ],
  // Faster and faster
  [
    (pen, c) => {
      for (const x of [-0.27, 0.27]) {
        pen.arc(c.ink, 0.045, x, 0.16, 0.18, 0, TAU);
        pen.disc(c.ink, x, 0.16, 0.035);
      }
      pen.line(c.red, 0.055, [-0.27, 0.16], [-0.12, -0.14], [0.17, -0.14], [0.02, 0.16], [-0.27, 0.16]);
      pen.line(c.red, 0.055, [0.02, 0.16], [-0.15, -0.24]);
      pen.line(c.red, 0.055, [0.27, 0.16], [0.14, -0.28], [0.27, -0.3]);
      pen.line(c.ink, 0.07, [-0.23, -0.25], [-0.07, -0.25]);
    },
    (pen, c) => {
      pen.form(c.red, (g) => {
        g.moveTo(-0.48, 0.18);
        g.quadraticCurveTo(-0.5, -0.04, -0.32, -0.05);
        g.quadraticCurveTo(-0.2, -0.28, 0.0, -0.28);
        g.quadraticCurveTo(0.18, -0.28, 0.26, -0.06);
        g.quadraticCurveTo(0.5, -0.02, 0.48, 0.18);
        g.closePath();
      });
      pen.facet(c.toned(c.blue, 0.84), [-0.21, -0.05], [-0.12, -0.2], [-0.02, -0.21], [-0.02, -0.05]);
      pen.facet(c.toned(c.blue, 0.84), [0.03, -0.05], [0.03, -0.21], [0.12, -0.2], [0.18, -0.05]);
      for (const x of [-0.26, 0.26]) {
        pen.ball(c.ink, x, 0.18, 0.12);
        pen.disc(c.grey, x, 0.18, 0.055);
      }
      pen.disc(c.gold, 0.42, 0.04, 0.045);
    },
    (pen, c) => pen.at(0, 0, 1, (rocket) => {
      rocket.form(c.gold, (g) => {
        g.moveTo(-0.11, 0.24);
        g.quadraticCurveTo(-0.12, 0.42, 0, 0.56);
        g.quadraticCurveTo(0.12, 0.42, 0.11, 0.24);
      });
      for (const side of [-1, 1]) rocket.poly(c.red, [[side * 0.12, 0.0], [side * 0.32, 0.2], [side * 0.3, 0.34], [side * 0.12, 0.24]]);
      rocket.form(c.pale, (g) => {
        g.moveTo(-0.13, 0.26);
        g.bezierCurveTo(-0.24, -0.06, -0.14, -0.36, 0, -0.52);
        g.bezierCurveTo(0.14, -0.36, 0.24, -0.06, 0.13, 0.26);
        g.closePath();
      });
      rocket.form(c.red, (g) => {
        g.moveTo(-0.125, -0.28);
        g.quadraticCurveTo(-0.08, -0.44, 0, -0.52);
        g.quadraticCurveTo(0.08, -0.44, 0.125, -0.28);
        g.closePath();
      }, 0);
      rocket.ball(c.blue, 0, -0.08, 0.085);
    }, 0.6),
  ],
  // Sweet, sweeter, wedding
  [
    (pen, c) => {
      pen.poly(c.blue, [[-0.24, 0.04], [0.24, 0.04], [0.17, 0.4], [-0.17, 0.4]]);
      for (const x of [-0.1, 0, 0.1]) pen.line(c.toned(c.blue, 0.7), 0.03, [x * 1.2, 0.08], [x, 0.37]);
      pen.form(c.toned(c.red, 0.74), (g) => {
        g.moveTo(-0.28, 0.06);
        g.bezierCurveTo(-0.4, -0.16, -0.18, -0.2, -0.17, -0.18);
        g.bezierCurveTo(-0.18, -0.36, 0.18, -0.36, 0.17, -0.18);
        g.bezierCurveTo(0.18, -0.2, 0.4, -0.16, 0.28, 0.06);
        g.closePath();
      });
      pen.ball(c.red, 0, -0.35, 0.08);
    },
    (pen, c) => {
      pen.poly(c.gold, [[-0.42, 0.0], [0.44, -0.16], [0.44, 0.24], [-0.42, 0.34]]);
      pen.poly(c.pale, [[-0.42, 0.13], [0.44, 0.0], [0.44, 0.08], [-0.42, 0.21]], 0);
      pen.poly(c.toned(c.red, 0.66), [[-0.42, 0.0], [0.16, -0.3], [0.44, -0.16]]);
      pen.form(c.red, (g) => {
        g.moveTo(0.12, -0.18);
        g.bezierCurveTo(-0.04, -0.3, 0.02, -0.46, 0.12, -0.42);
        g.bezierCurveTo(0.24, -0.46, 0.3, -0.3, 0.12, -0.18);
      });
      pen.facet(c.green, [0.04, -0.42], [0.12, -0.5], [0.22, -0.42], [0.12, -0.38]);
    },
    (pen, c) => {
      const tiers: [string, number, number, number][] = [[c.toned(c.red, 0.72), 0.42, 0.18, 0.22], [c.gold, 0.31, -0.04, 0.22], [c.toned(c.violet, 0.68), 0.2, -0.24, 0.2]];
      for (const [color, w, y, h] of tiers) {
        pen.box(color, -w, y, w * 2, h, 0.03);
        pen.form(c.pale, (g) => {
          g.moveTo(-w, y);
          for (let i = 0; i < 6; i++) g.quadraticCurveTo(-w + ((i + 0.5) * w) / 3, y + h * (i % 2 ? 0.95 : 0.6), -w + ((i + 1) * w) / 3, y + 0.02);
          g.lineTo(w, y);
          g.closePath();
        }, 0);
      }
      for (const x of [-0.12, 0, 0.12]) {
        pen.line(c.blue, 0.04, [x, -0.25], [x, -0.38]);
        pen.disc(c.gold, x, -0.44, 0.032, 0.05);
      }
      pen.box(c.grey, -0.5, 0.4, 1, 0.06, 0.03);
    },
  ],
  // Tent, house, castle
  [
    (pen, c) => {
      pen.poly(c.gold, [[-0.4, 0.28], [0, -0.3], [0.4, 0.28]]);
      pen.poly(c.toned(c.gold, 0.5), [[-0.12, 0.28], [0, -0.14], [0.12, 0.28]], 0.02);
      pen.line(c.ink, 0.035, [-0.05, -0.37], [0.02, -0.27]);
      pen.line(c.ink, 0.035, [0.05, -0.37], [-0.02, -0.27]);
    },
    (pen, c) => {
      pen.box(c.red, 0.14, -0.4, 0.12, 0.24);
      pen.box(c.pale, -0.32, -0.08, 0.64, 0.46);
      pen.poly(c.red, [[-0.42, -0.06], [0, -0.42], [0.42, -0.06]]);
      pen.box(c.blue, -0.22, 0.12, 0.16, 0.26, 0.02);
      pen.box(c.gold, 0.06, 0.08, 0.17, 0.15, 0.01);
    },
    (pen, c) => {
      const stone = c.toned(c.grey, 0.72);
      for (const x of [-0.36, 0.36]) {
        pen.box(stone, x - 0.11, -0.16, 0.22, 0.56);
        pen.poly(c.violet, [[x - 0.15, -0.15], [x, -0.44], [x + 0.15, -0.15]]);
      }
      pen.poly(stone, [[-0.27, 0.4], [-0.27, -0.06], [-0.16, -0.06], [-0.16, 0.02], [-0.06, 0.02], [-0.06, -0.06], [0.06, -0.06], [0.06, 0.02], [0.16, 0.02], [0.16, -0.06], [0.27, -0.06], [0.27, 0.4]]);
      pen.form(c.ink, (g) => {
        g.moveTo(-0.1, 0.4);
        g.lineTo(-0.1, 0.24);
        g.arc(0, 0.24, 0.1, Math.PI, TAU);
        g.lineTo(0.1, 0.4);
      }, 0);
      pen.line(c.ink, 0.03, [0, -0.06], [0, -0.42]);
      pen.poly(c.red, [[0.01, -0.42], [0.2, -0.34], [0.01, -0.26]], 0.02);
      for (const x of [-0.36, 0.36]) pen.disc(c.ink, x, 0.04, 0.035, 0.055);
    },
  ],
  // Coin, purse, treasure
  [
    (pen, c) => {
      pen.ball(c.gold, 0, 0, 0.27);
      pen.arc(c.toned(c.gold, 0.55), 0.03, 0, 0, 0.2, 0, TAU);
      star(pen, c.toned(c.gold, 0.55), 0, 0, 0.12, 0);
    },
    (pen, c) => {
      pen.form(c.green, (g) => {
        g.moveTo(-0.13, -0.2);
        g.bezierCurveTo(-0.5, 0.08, -0.4, 0.42, 0, 0.42);
        g.bezierCurveTo(0.4, 0.42, 0.5, 0.08, 0.13, -0.2);
        g.lineTo(0.2, -0.38);
        g.lineTo(0.06, -0.33);
        g.lineTo(0, -0.42);
        g.lineTo(-0.06, -0.33);
        g.lineTo(-0.2, -0.38);
        g.closePath();
      });
      pen.line(c.gold, 0.05, [-0.14, -0.19], [0.14, -0.19]);
      star(pen, c.gold, 0, 0.12, 0.15, 0);
    },
    (pen, c) => {
      const wood = c.toned(c.red, 0.3);
      pen.form(wood, (g) => {
        g.moveTo(-0.44, -0.14);
        g.bezierCurveTo(-0.46, -0.46, 0.46, -0.46, 0.44, -0.14);
        g.closePath();
      });
      for (const [x, y] of [[-0.3, -0.08], [-0.12, -0.14], [0.08, -0.13], [0.27, -0.09], [-0.02, -0.04], [-0.2, -0.02], [0.17, -0.02]]) pen.ball(c.gold, x, y, 0.11, 0.085, 0, 0.02);
      pen.facet(c.toned(c.blue, 0.66), [-0.12, -0.16], [-0.03, -0.29], [0.07, -0.16], [-0.03, -0.02]);
      pen.box(c.toned(c.red, 0.4), -0.44, 0.02, 0.88, 0.36, 0.04);
      for (const x of [-0.3, 0.3]) pen.flat(c.gold, x - 0.035, 0.03, 0.07, 0.34);
      pen.box(c.gold, -0.08, 0.06, 0.16, 0.16, 0.03);
      pen.disc(c.ink, 0, 0.13, 0.03, 0.04);
    },
  ],
  // Things in the attic
  [
    (pen, c) => {
      pen.form(c.toned(c.violet, 0.3), (g) => {
        g.moveTo(0, -0.02);
        g.quadraticCurveTo(0.2, -0.36, 0.48, -0.2);
        g.quadraticCurveTo(0.42, -0.02, 0.44, 0.12);
        g.quadraticCurveTo(0.32, 0.02, 0.24, 0.14);
        g.quadraticCurveTo(0.12, 0.08, 0, 0.26);
        g.quadraticCurveTo(-0.12, 0.08, -0.24, 0.14);
        g.quadraticCurveTo(-0.32, 0.02, -0.44, 0.12);
        g.quadraticCurveTo(-0.42, -0.02, -0.48, -0.2);
        g.quadraticCurveTo(-0.2, -0.36, 0, -0.02);
      });
      pen.poly(c.toned(c.violet, 0.3), [[-0.12, -0.02], [-0.11, -0.22], [-0.03, -0.12], [0.03, -0.12], [0.11, -0.22], [0.12, -0.02]], 0);
      for (const side of [-1, 1]) pen.disc(c.gold, side * 0.05, -0.02, 0.028);
    },
    (pen, c) => {
      pen.form(c.pale, (g) => {
        g.moveTo(-0.28, 0.38);
        g.bezierCurveTo(-0.32, -0.58, 0.32, -0.58, 0.28, 0.38);
        g.quadraticCurveTo(0.2, 0.24, 0.14, 0.36);
        g.quadraticCurveTo(0.06, 0.24, 0, 0.36);
        g.quadraticCurveTo(-0.06, 0.24, -0.14, 0.36);
        g.quadraticCurveTo(-0.2, 0.24, -0.28, 0.38);
      });
      eyes(pen, 0, -0.12, 0.1, 0.045);
      pen.disc(c.ink, 0, 0.04, 0.055, 0.075);
      for (const side of [-1, 1]) pen.disc(c.toned(c.red, 0.72), side * 0.17, -0.01, 0.04, 0.028);
    },
    (pen, c) => {
      for (const side of [-1, 1]) {
        pen.poly(c.gold, [[side * 0.16, -0.3], [side * 0.34, -0.5], [side * 0.3, -0.2]]);
        pen.line(c.green, 0.12, [side * 0.34, 0.06], [side * 0.48, -0.16]);
      }
      pen.form(c.green, (g) => {
        g.moveTo(-0.36, 0.42);
        g.bezierCurveTo(-0.5, -0.5, 0.5, -0.5, 0.36, 0.42);
        for (let i = 0; i < 6; i++) g.lineTo(0.3 - i * 0.12, i % 2 ? 0.42 : 0.33);
        g.closePath();
      });
      for (const [x, y, r] of [[-0.17, -0.1, 0.09], [0.17, -0.1, 0.09], [0, -0.2, 0.11]]) {
        pen.ball(c.pale, x, y, r, r, 0, 0.025);
        pen.disc(c.ink, x, y + 0.02, r * 0.42);
      }
      pen.box(c.toned(c.red, 0.26), -0.22, 0.06, 0.44, 0.17, 0.06, 0.025);
      for (const x of [-0.16, -0.05, 0.06]) pen.facet(c.pale, [x, 0.065], [x + 0.1, 0.065], [x + 0.05, 0.14]);
    },
  ],
  // Best in show
  [
    (pen, c) => {
      pen.ball(c.red, 0, 0.1, 0.17, 0.18);
      pen.curve(c.pale, 0.035, [[-0.09, 0.02], [-0.1, 0.08], [-0.08, 0.14]]);
      pen.line(c.ink, 0.025, [0, 0.28], [0.03, 0.4]);
      for (const a of [-0.6, 0, 0.6]) pen.form(c.green, (g) => g.ellipse(Math.sin(a) * 0.18, -0.08 - Math.cos(a) * 0.18, 0.055, 0.16, a, 0, TAU));
    },
    (pen, c) => pen.at(0, 0, 1, (carrot) => {
      for (const a of [-0.55, 0, 0.55]) carrot.form(c.green, (g) => g.ellipse(Math.sin(a) * 0.18, -0.28 - Math.cos(a) * 0.14, 0.05, 0.16, a, 0, TAU));
      carrot.form(c.toned(c.gold, 0.62), (g) => {
        g.moveTo(-0.17, -0.2);
        g.quadraticCurveTo(0, -0.32, 0.17, -0.2);
        g.quadraticCurveTo(0.12, 0.2, 0.02, 0.5);
        g.quadraticCurveTo(-0.12, 0.2, -0.17, -0.2);
      });
      for (const [x, y] of [[-0.12, -0.08], [0.02, 0.04], [-0.07, 0.16]]) carrot.line(c.toned(c.gold, 0.42), 0.03, [x, y], [x + 0.1, y - 0.01]);
    }, 0.5),
    (pen, c) => {
      const orange = c.toned(c.gold, 0.66);
      for (const x of [-0.26, 0.26]) pen.ball(orange, x, 0.1, 0.2, 0.28);
      for (const x of [-0.12, 0.12]) pen.ball(orange, x, 0.09, 0.19, 0.31);
      pen.ball(orange, 0, 0.09, 0.12, 0.32);
      pen.curve(c.green, 0.09, [[0, -0.2], [0.02, -0.34], [0.12, -0.42]]);
      pen.ball(c.red, 0.2, 0.2, 0.13, 0.13, 0, 0.025);
      pen.ball(c.pale, 0.2, 0.2, 0.07, 0.07, 0, 0.02);
      pen.poly(c.red, [[0.13, 0.32], [0.09, 0.5], [0.2, 0.42], [0.31, 0.5], [0.27, 0.32]], 0.02);
    },
  ],
  // What hatched
  [
    (pen, c) => {
      pen.form(c.toned(c.green, 0.82), (g) => {
        g.moveTo(0, -0.34);
        g.bezierCurveTo(0.24, -0.32, 0.34, 0.34, 0, 0.34);
        g.bezierCurveTo(-0.34, 0.34, -0.24, -0.32, 0, -0.34);
      });
      for (const [x, y, r] of [[-0.08, -0.1, 0.05], [0.08, 0.04, 0.06], [-0.07, 0.18, 0.045]]) pen.disc(c.green, x, y, r);
    },
    (pen, c) => {
      pen.ball(c.green, 0, -0.12, 0.2, 0.19);
      eyes(pen, 0, -0.15, 0.08, 0.032);
      smile(pen, 0, -0.08, 0.06);
      pen.poly(c.toned(c.green, 0.82), [[-0.32, 0.06], [-0.2, -0.04], [-0.1, 0.08], [0, -0.03], [0.1, 0.08], [0.2, -0.04], [0.32, 0.06], [0.26, 0.32], [0.1, 0.42], [-0.1, 0.42], [-0.26, 0.32]]);
      pen.poly(c.toned(c.green, 0.82), [[-0.2, -0.32], [-0.12, -0.44], [0.12, -0.44], [0.2, -0.32], [0.07, -0.26], [0, -0.34], [-0.07, -0.26]]);
    },
    (pen, c) => {
      pen.form(c.green, (g) => {
        g.moveTo(-0.5, 0.2);
        g.quadraticCurveTo(-0.26, 0.2, -0.2, 0);
        g.quadraticCurveTo(-0.08, -0.18, -0.02, -0.34);
        g.quadraticCurveTo(0.04, -0.52, 0.26, -0.5);
        g.quadraticCurveTo(0.5, -0.46, 0.48, -0.3);
        g.lineTo(0.22, -0.24);
        g.quadraticCurveTo(0.24, 0.0, 0.18, 0.16);
        g.lineTo(0.2, 0.42);
        g.lineTo(0.05, 0.42);
        g.lineTo(0.02, 0.26);
        g.lineTo(-0.08, 0.42);
        g.lineTo(-0.22, 0.42);
        g.quadraticCurveTo(-0.18, 0.26, -0.24, 0.24);
        g.quadraticCurveTo(-0.38, 0.3, -0.5, 0.2);
      });
      pen.poly(c.green, [[0.24, -0.23], [0.42, -0.2], [0.4, -0.14], [0.22, -0.14]], 0.03);
      for (const x of [0.28, 0.35, 0.42]) pen.facet(c.pale, [x - 0.03, -0.26], [x + 0.03, -0.27], [x, -0.2]);
      pen.disc(c.pale, 0.2, -0.38, 0.045);
      pen.disc(c.ink, 0.21, -0.38, 0.024);
      pen.line(c.green, 0.05, [0.2, -0.04], [0.32, -0.03], [0.34, 0.03]);
      for (const [x, y] of [[-0.18, -0.06], [-0.08, -0.2], [-0.04, -0.34]]) pen.facet(c.gold, [x, y], [x - 0.13, y - 0.05], [x - 0.05, y + 0.1]);
    },
  ],
  // Hot
  [
    (pen, c) => pen.at(0, 0.02, 1, (chili) => {
      chili.form(c.red, (g) => {
        g.moveTo(-0.13, -0.24);
        g.bezierCurveTo(-0.2, 0.1, 0.02, 0.34, 0.36, 0.34);
        g.bezierCurveTo(0.2, 0.2, 0.14, 0.0, 0.13, -0.24);
        g.closePath();
      });
      chili.form(c.green, (g) => {
        g.moveTo(-0.17, -0.2);
        g.quadraticCurveTo(0, -0.38, 0.17, -0.2);
        g.quadraticCurveTo(0, -0.14, -0.17, -0.2);
      });
      chili.curve(c.green, 0.055, [[0, -0.28], [-0.02, -0.38], [-0.1, -0.43]]);
    }, -0.1),
    (pen, c) => {
      const flame = (color: string, s: number, y: number, rim?: number) => pen.form(color, (g) => {
        g.moveTo(0, y - 0.62 * s);
        g.bezierCurveTo(0.06 * s, y - 0.36 * s, 0.4 * s, y - 0.2 * s, 0.32 * s, y + 0.12 * s);
        g.bezierCurveTo(0.28 * s, y + 0.36 * s, -0.28 * s, y + 0.36 * s, -0.32 * s, y + 0.1 * s);
        g.bezierCurveTo(-0.34 * s, y - 0.08 * s, -0.22 * s, y - 0.16 * s, -0.18 * s, y - 0.3 * s);
        g.bezierCurveTo(-0.08 * s, y - 0.22 * s, 0.0, y - 0.3 * s, 0, y - 0.62 * s);
      }, rim);
      flame(c.red, 1, 0.14);
      flame(c.gold, 0.6, 0.23, 0);
    },
    (pen, c) => {
      // Water, quickly
      pen.form(c.toned(c.blue, 0.9), (g) => {
        g.moveTo(-0.26, -0.4);
        g.lineTo(0.2, -0.4);
        g.lineTo(0.14, 0.42);
        g.lineTo(-0.2, 0.42);
        g.closePath();
      });
      pen.poly(c.toned(c.blue, 0.6), [[-0.24, -0.14], [-0.12, -0.18], [0.02, -0.12], [0.18, -0.17], [0.135, 0.4], [-0.195, 0.4]], 0);
      for (const [x, y] of [[-0.16, 0.02], [0.02, 0.0]]) pen.box(c.pale, x, y, 0.13, 0.13, 0.03, 0.02);
      pen.line(c.red, 0.05, [0.02, 0.24], [0.13, -0.5], [0.28, -0.54]);
      for (const [x, y] of [[0.36, -0.2], [0.42, 0.02], [0.32, 0.2]]) pen.disc(c.blue, x, y, 0.04, 0.055);
    },
  ],
  // They said yes
  [
    (pen, c) => {
      pen.box(c.pale, -0.36, -0.22, 0.72, 0.48, 0.03);
      pen.line(c.ink, 0.03, [-0.35, -0.2], [0, 0.07], [0.35, -0.2]);
      heart(pen, c.red, 0, 0.06, 0.28, 0.022);
    },
    (pen, c) => {
      heart(pen, c.red, -0.05, 0.06, 0.95);
      heart(pen, c.toned(c.red, 0.72), 0.24, -0.2, 0.42);
      pen.curve(c.pale, 0.05, [[-0.32, -0.02], [-0.3, -0.12], [-0.22, -0.16]]);
    },
    (pen, c) => {
      pen.arc(c.ink, 0.13, 0, 0.14, 0.24, 0, TAU);
      pen.arc(c.gold, 0.08, 0, 0.14, 0.24, 0, TAU);
      pen.poly(c.toned(c.blue, 0.82), [[-0.2, -0.32], [-0.11, -0.44], [0.11, -0.44], [0.2, -0.32], [0, -0.1]]);
      pen.line(c.blue, 0.022, [-0.2, -0.32], [0.2, -0.32]);
      pen.line(c.blue, 0.022, [-0.08, -0.32], [0, -0.12], [0.08, -0.32]);
      for (const [x, y] of [[-0.36, -0.42], [0.36, -0.44], [0.4, -0.16], [-0.38, -0.12]]) star(pen, c.gold, x, y, 0.065, 0);
    },
  ],
  // Louder
  [
    (pen, c) => {
      pen.line(c.ink, 0.05, [-0.14, 0.24], [-0.14, -0.28], [0.22, -0.36], [0.22, 0.16]);
      pen.line(c.ink, 0.09, [-0.14, -0.25], [0.22, -0.33]);
      for (const [x, y] of [[-0.21, 0.25], [0.15, 0.17]]) pen.disc(c.ink, x, y, 0.1, 0.075, -0.4);
    },
    (pen, c) => pen.at(0, 0, 1, (guitar) => {
      guitar.line(c.toned(c.red, 0.26), 0.09, [0, -0.02], [0, -0.44]);
      guitar.box(c.toned(c.red, 0.26), -0.065, -0.54, 0.13, 0.13, 0.02);
      guitar.form(c.gold, (g) => traceSmooth(g, [[0, -0.12], [0.16, -0.08], [0.15, 0.08], [0.25, 0.26], [0.13, 0.42], [-0.13, 0.42], [-0.25, 0.26], [-0.15, 0.08], [-0.16, -0.08]]));
      guitar.ball(c.toned(c.red, 0.2), 0, 0.08, 0.07, 0.07, 0, 0);
      for (const x of [-0.022, 0.022]) guitar.line(c.pale, 0.014, [x, -0.44], [x, 0.28]);
      guitar.line(c.toned(c.red, 0.26), 0.05, [-0.09, 0.28], [0.09, 0.28]);
    }, 0.6),
    (pen, c) => {
      pen.form(c.gold, (g) => {
        g.moveTo(-0.5, -0.02);
        g.lineTo(0.12, -0.05);
        g.quadraticCurveTo(0.26, -0.08, 0.34, -0.3);
        g.quadraticCurveTo(0.42, 0.02, 0.34, 0.32);
        g.quadraticCurveTo(0.26, 0.1, 0.12, 0.06);
        g.lineTo(-0.5, 0.05);
        g.closePath();
      });
      pen.form('transparent', (g) => g.roundRect(-0.28, 0.02, 0.32, 0.2, 0.1), 0.085, c.ink);
      pen.form('transparent', (g) => g.roundRect(-0.28, 0.02, 0.32, 0.2, 0.1), 0.045, c.gold);
      for (const x of [-0.2, -0.1, 0]) pen.box(c.pale, x - 0.03, -0.18, 0.06, 0.14, 0.015, 0.02);
      for (const a of [-0.45, 0, 0.45]) pen.line(c.red, 0.045, [0.42 + Math.cos(a) * 0.03, Math.sin(a) * 0.4], [0.42 + Math.cos(a) * 0.13, Math.sin(a) * 0.56]);
    },
  ],
  // Late again
  [
    (pen, c) => {
      for (const side of [-1, 1]) {
        pen.ball(c.red, side * 0.18, -0.25, 0.1, 0.08, side * 0.6);
        pen.line(c.ink, 0.05, [side * 0.16, 0.24], [side * 0.24, 0.35]);
      }
      pen.ball(c.red, 0, 0.02, 0.29);
      pen.ball(c.pale, 0, 0.02, 0.21, 0.21, 0, 0.02);
      pen.line(c.ink, 0.04, [0, -0.11], [0, 0.02], [0.1, 0.08]);
    },
    (pen, c) => {
      pen.form(c.toned(c.blue, 0.9), (g) => {
        g.moveTo(-0.22, -0.32);
        g.bezierCurveTo(-0.24, -0.1, -0.04, -0.06, -0.04, 0);
        g.bezierCurveTo(-0.04, 0.06, -0.24, 0.1, -0.22, 0.32);
        g.lineTo(0.22, 0.32);
        g.bezierCurveTo(0.24, 0.1, 0.04, 0.06, 0.04, 0);
        g.bezierCurveTo(0.04, -0.06, 0.24, -0.1, 0.22, -0.32);
        g.closePath();
      });
      pen.facet(c.gold, [-0.15, -0.18], [0.15, -0.18], [0.02, -0.03], [-0.02, -0.03]);
      pen.facet(c.gold, [-0.19, 0.31], [-0.06, 0.18], [0.06, 0.18], [0.19, 0.31]);
      pen.line(c.gold, 0.025, [0, -0.04], [0, 0.2]);
      for (const y of [-0.42, 0.32]) pen.box(c.toned(c.red, 0.3), -0.28, y, 0.56, 0.1, 0.03);
    },
    (pen, c) => {
      pen.form(c.toned(c.gold, 0.84), (g) => {
        g.moveTo(-0.48, 0.34);
        g.quadraticCurveTo(-0.1, 0.2, 0.18, 0.18);
        g.quadraticCurveTo(0.24, -0.08, 0.3, -0.14);
        g.quadraticCurveTo(0.44, -0.18, 0.46, -0.02);
        g.quadraticCurveTo(0.46, 0.34, 0.2, 0.36);
        g.closePath();
      });
      for (const [x, y] of [[0.3, -0.36], [0.46, -0.32]]) {
        pen.line(c.ink, 0.035, [0.37, -0.12], [x, y]);
        pen.disc(c.ink, x, y, 0.045);
      }
      pen.ball(c.violet, -0.08, 0.0, 0.29, 0.28);
      pen.curve(c.toned(c.violet, 0.8), 0.045, Array.from({ length: 13 }, (_, i): Dot => [-0.08 + Math.cos(i * 0.72) * (0.21 - i * 0.015), Math.sin(i * 0.72) * (0.21 - i * 0.015)]));
      pen.arc(c.ink, 0.024, 0.36, 0.0, 0.05, 0.1, Math.PI * 0.8);
    },
  ],
  // Not from here
  [
    (pen, c) => star(pen, c.gold, 0, 0.02, 0.32),
    (pen, c) => {
      pen.facet(withAlpha(c.gold, 0.75), [-0.14, 0.08], [0.14, 0.08], [0.32, 0.48], [-0.32, 0.48]);
      pen.form(c.toned(c.blue, 0.86), (g) => {
        g.moveTo(-0.2, -0.04);
        g.bezierCurveTo(-0.2, -0.4, 0.2, -0.4, 0.2, -0.04);
      });
      pen.ball(c.violet, 0, 0.02, 0.46, 0.14);
      for (const x of [-0.28, -0.1, 0.1, 0.28]) pen.disc(c.gold, x, 0.05 - Math.abs(x) * 0.06, 0.036);
    },
    (pen, c) => {
      const skin = c.toned(c.green, 0.66);
      for (const side of [-1, 1]) {
        pen.line(c.ink, 0.035, [side * 0.12, -0.32], [side * 0.2, -0.48]);
        pen.ball(c.red, side * 0.21, -0.5, 0.05, 0.05, 0, 0.02);
      }
      pen.form(skin, (g) => {
        g.moveTo(-0.24, 0.46);
        g.bezierCurveTo(-0.24, 0.24, -0.1, 0.26, -0.1, 0.18);
        g.lineTo(0.1, 0.18);
        g.bezierCurveTo(0.1, 0.26, 0.24, 0.24, 0.24, 0.46);
        g.closePath();
      });
      pen.form(skin, (g) => {
        g.moveTo(0, 0.26);
        g.bezierCurveTo(-0.24, 0.24, -0.44, -0.04, -0.34, -0.22);
        g.bezierCurveTo(-0.24, -0.42, 0.24, -0.42, 0.34, -0.22);
        g.bezierCurveTo(0.44, -0.04, 0.24, 0.24, 0, 0.26);
      });
      for (const side of [-1, 1]) pen.disc(c.ink, side * 0.15, -0.08, 0.075, 0.12, side * 0.5);
      for (const side of [-1, 1]) pen.disc(c.pale, side * 0.15 - 0.02, -0.12, 0.022);
      smile(pen, 0, 0.09, 0.06, 0.026);
    },
  ],
];

// ── People from above, shoulders one unit wide. They sit at (0, 0) and face up to their table. ─────────

function drawGuest(pen: Pen, who: Guest, hands: readonly [Dot, Dot], chair: string | undefined, tones: Tones) {
  const { look } = pen;
  const { skin, hair, top, trim, hat, kind } = who;
  if (chair) {
    pen.arc(look.ink, 0.17, 0, 0, 0.47, 0.18 * Math.PI, 0.82 * Math.PI);
    pen.arc(chair, 0.11, 0, 0, 0.47, 0.18 * Math.PI, 0.82 * Math.PI);
  }
  hands.forEach(([x, y], i) => {
    const side = i ? 1 : -1;
    const elbow: Dot = [side * 0.56, -0.24 + y * 0.12];
    const sleeve: Dot[] = [[side * 0.36, 0.02], elbow, between(elbow, [x, y], 0.62)];
    pen.line(look.ink, 0.235, ...sleeve);
    pen.line(look.ink, 0.165, elbow, [x, y]);
    pen.line(skin, 0.11, elbow, [x, y]);
    pen.line(top, 0.18, ...sleeve);
    pen.ball(skin, x, y, 0.085, 0.085, 0, 0.03);
    for (const k of [-1, 0, 1]) pen.line(skin, 0.05, [x, y], [x + k * 0.055 - side * 0.02, y - 0.1]);
  });
  pen.form(top, (c) => {
    c.moveTo(-0.5, 0.02);
    c.bezierCurveTo(-0.52, -0.2, -0.2, -0.17, 0, -0.17);
    c.bezierCurveTo(0.2, -0.17, 0.52, -0.2, 0.5, 0.02);
    c.bezierCurveTo(0.46, 0.27, 0.2, 0.26, 0, 0.26);
    c.bezierCurveTo(-0.2, 0.26, -0.46, 0.27, -0.5, 0.02);
  }, 0.045);
  if (pen.pixel > 40) {
    if (kind % 3 === 0) for (const x of [-0.36, -0.24, 0.24, 0.36]) pen.line(trim, 0.04, [x, -0.12], [x, 0.2]);
    else if (kind % 3 === 1) for (const [x, y] of [[-0.37, 0], [-0.27, 0.13], [0.37, 0], [0.27, 0.13], [0, 0.2]]) pen.disc(trim, x, y, 0.035);
    else pen.curve(trim, 0.05, [[-0.4, 0.1], [0, 0.2], [0.4, 0.1]]);
  }
  const style = kind % 7;
  if (style === 1) pen.form(hair, (c) => c.roundRect(-0.24, -0.08, 0.48, 0.42, 0.18), 0.04);
  if (style === 2) pen.ball(hair, 0, 0.23, 0.12, 0.11);
  pen.ball(skin, 0, -0.29, 0.045, 0.05, 0, 0.03);
  pen.ball(skin, 0, -0.06, 0.225, 0.235, 0, 0.045);
  for (const side of [-1, 1]) pen.disc(tones.toned(tones.red, 0.7), side * 0.12, -0.2, 0.04, 0.025);
  if (style === 3) {
    // Straw hat
    pen.ball(hat, 0, -0.03, 0.36, 0.36, 0, 0.045);
    pen.ball(light(look, hat, 0.25), 0, -0.02, 0.2, 0.2, 0, 0.04);
    pen.arc(trim, 0.05, 0, -0.02, 0.22, 0, TAU);
  } else if (style === 4) {
    // Curls
    for (let i = 0; i < 9; i++) pen.ball(hair, Math.cos(i * 0.698 + 0.35) * 0.18, 0.03 + Math.sin(i * 0.698 + 0.35) * 0.17, 0.1, 0.1, 0, 0.04);
    pen.disc(hair, 0, 0.02, 0.2);
  } else if (style === 5) {
    // Hair only at the back
    pen.form(hair, (c) => {
      c.arc(0, -0.05, 0.235, -0.1, Math.PI + 0.1);
      c.quadraticCurveTo(0, 0.12, 0.23, -0.07);
    }, 0.035);
    pen.arc(light(look, skin, 0.6), 0.025, -0.02, -0.08, 0.12, -2.6, -1.6);
  } else {
    pen.form(hair, (c) => {
      c.moveTo(-0.215, -0.13);
      c.bezierCurveTo(-0.3, 0.1, -0.16, 0.22, 0, 0.22);
      c.bezierCurveTo(0.16, 0.22, 0.3, 0.1, 0.215, -0.13);
      c.quadraticCurveTo(0.1, -0.22, 0.03, -0.17);
      c.quadraticCurveTo(-0.12, -0.24, -0.215, -0.13);
    }, 0.04);
    pen.curve(light(look, hair, 0.3), 0.022, [[0.03, -0.17], [0.02, 0], [0.04, 0.15]]);
    if (style === 6) for (const side of [-1, 1]) pen.ball(hat, side * 0.21, 0.08, 0.07, 0.05, side, 0.03);
  }
}

interface Guest {
  skin: string;
  hair: string;
  top: string;
  trim: string;
  hat: string;
  kind: number;
}

// ── Orders from above, one unit wide ─────────

const ORDERS: readonly ((pen: Pen, c: Tones, a: string, b: string) => void)[] = [
  // Coffee
  (pen, c, a) => {
    pen.ball(c.pale, 0, 0, 0.5);
    pen.line(a, 0.13, [0.26, 0.1], [0.46, 0.2]);
    pen.ball(a, 0, 0, 0.35);
    pen.ball(c.toned(c.gold, 0.34), 0, 0, 0.26, 0.26, 0, 0);
    heart(pen, c.pale, 0, 0.02, 0.34, 0);
    pen.line(c.grey, 0.05, [-0.42, 0.18], [-0.2, 0.42]);
    pen.disc(c.grey, -0.44, 0.15, 0.08, 0.055, 0.8);
  },
  // Slice of cake
  (pen, c, a) => {
    pen.ball(a, 0, 0, 0.5);
    pen.arc(c.pale, 0.035, 0, 0, 0.42, 0, TAU);
    pen.poly(c.pale, [[-0.3, 0.12], [0.26, -0.24], [0.3, 0.22]]);
    pen.poly(c.toned(c.red, 0.72), [[-0.3, 0.05], [0.26, -0.3], [0.3, 0.14]]);
    pen.ball(c.red, 0.15, -0.05, 0.09, 0.09, 0, 0.025);
    pen.line(c.grey, 0.05, [-0.16, 0.36], [0.24, 0.34]);
  },
  // Tea with lemon
  (pen, c, a) => {
    pen.ball(a, 0, 0, 0.48);
    pen.line(c.pale, 0.13, [-0.25, 0.12], [-0.45, 0.22]);
    pen.ball(c.pale, 0, 0, 0.35);
    pen.ball(c.toned(c.gold, 0.62), 0, 0, 0.27, 0.27, 0, 0);
    pen.ball(c.toned(c.gold, 0.9), 0.06, -0.04, 0.15, 0.15, 0, 0.02);
    for (let i = 0; i < 6; i++) pen.line(c.gold, 0.022, [0.06, -0.04], [0.06 + Math.cos(i * 1.05) * 0.12, -0.04 + Math.sin(i * 1.05) * 0.12]);
  },
  // Croissant
  (pen, c, a) => {
    pen.ball(c.pale, 0, 0, 0.5);
    pen.arc(a, 0.05, 0, 0, 0.42, 0, TAU);
    pen.form(c.toned(c.gold, 0.6), (g) => {
      g.moveTo(-0.36, 0.18);
      g.bezierCurveTo(-0.36, -0.36, 0.36, -0.36, 0.36, 0.18);
      g.quadraticCurveTo(0.24, 0.02, 0.12, 0.02);
      g.quadraticCurveTo(0, -0.02, -0.12, 0.02);
      g.quadraticCurveTo(-0.24, 0.02, -0.36, 0.18);
    });
    for (const [x, y, x2, y2] of [[-0.24, -0.12, -0.2, 0.06], [-0.09, -0.21, -0.07, 0.01], [0.09, -0.21, 0.07, 0.01], [0.24, -0.12, 0.2, 0.06]]) pen.line(c.toned(c.gold, 0.4), 0.035, [x, y], [x2, y2]);
  },
  // Doughnut
  (pen, c, a) => {
    pen.ball(a, 0, 0, 0.47);
    pen.ball(c.toned(c.gold, 0.62), 0, 0, 0.35);
    pen.blob(c.toned(c.red, 0.72), Array.from({ length: 12 }, (_, i): Dot => [Math.cos(i * 0.5236) * (0.29 + (i % 2) * 0.035), Math.sin(i * 0.5236) * (0.29 + (i % 2) * 0.035)]), 0.02);
    pen.ball(a, 0, 0, 0.1);
    for (let i = 0; i < 9; i++) pen.line([c.pale, c.blue, c.gold][i % 3], 0.035, [Math.cos(i * 0.7) * 0.2, Math.sin(i * 0.7) * 0.2], [Math.cos(i * 0.7 + 0.18) * 0.22, Math.sin(i * 0.7 + 0.18) * 0.22]);
  },
  // Juice with a straw
  (pen, c, a, b) => {
    pen.ball(c.toned(c.blue, 0.86), 0, 0, 0.36);
    pen.ball(c.toned(c.gold, 0.7), 0, 0, 0.28, 0.28, 0, 0);
    for (const [x, y] of [[-0.09, 0.08], [0.06, 0.12]]) pen.box(c.pale, x - 0.06, y - 0.06, 0.12, 0.12, 0.03, 0.02);
    pen.line(c.ink, 0.12, [0.02, -0.06], [0.36, -0.42]);
    pen.line(b, 0.075, [0.02, -0.06], [0.36, -0.42]);
  },
  // Phone
  (pen, c, a, b) => {
    pen.box(c.ink, -0.24, -0.44, 0.48, 0.88, 0.09, 0.03);
    pen.flat(c.toned(b, 0.76), -0.19, -0.35, 0.38, 0.66, 0.03);
    heart(pen, c.red, 0, -0.08, 0.32, 0);
    for (const y of [0.12, 0.2]) pen.line(c.pale, 0.045, [-0.12, y], [0.12, y]);
  },
];

const CENTRES: readonly ((pen: Pen, c: Tones, a: string, b: string) => void)[] = [
  // Flowers
  (pen, c, a, b) => {
    pen.ball(a, 0, 0, 0.2);
    for (let i = 0; i < 5; i++) {
      const [x, y] = [Math.cos(i * 1.257 + 0.4) * 0.27, Math.sin(i * 1.257 + 0.4) * 0.27];
      pen.disc(c.green, x * 1.5, y * 1.5, 0.16, 0.075, i * 1.257 + 0.4);
      for (let k = 0; k < 5; k++) pen.ball(i % 2 ? b : c.pale, x + Math.cos(k * 1.257) * 0.09, y + Math.sin(k * 1.257) * 0.09, 0.075, 0.075, 0, 0.018);
      pen.disc(c.gold, x, y, 0.055);
    }
  },
  // Teapot
  (pen, c, a, b) => {
    pen.arc(c.ink, 0.15, -0.36, 0, 0.17, Math.PI * 0.4, Math.PI * 1.6);
    pen.arc(a, 0.09, -0.36, 0, 0.17, Math.PI * 0.4, Math.PI * 1.6);
    pen.poly(a, [[0.26, -0.1], [0.58, -0.05], [0.58, 0.05], [0.26, 0.1]]);
    pen.ball(a, 0, 0, 0.36);
    for (let i = 0; i < 7; i++) pen.disc(b, Math.cos(i * 0.9) * 0.28, Math.sin(i * 0.9) * 0.28, 0.04);
    pen.ball(light(pen.look, a, 0.35), 0, 0, 0.19);
    pen.ball(b, 0, 0, 0.07);
  },
  // Whole cake, one slice gone
  (pen, c, a, b) => {
    pen.ball(a, 0, 0, 0.56);
    pen.form(c.pale, (g) => {
      g.moveTo(0, 0);
      g.arc(0, 0, 0.44, 0.2, TAU - 0.55);
      g.closePath();
    });
    pen.form(c.toned(b, 0.74), (g) => {
      g.moveTo(-0.03, -0.01);
      g.arc(-0.03, -0.01, 0.31, 0.2, TAU - 0.55);
      g.closePath();
    }, 0);
    for (let i = 0; i < 8; i++) pen.ball(c.red, Math.cos(i * 0.68 + 0.55) * 0.36, Math.sin(i * 0.68 + 0.55) * 0.36, 0.06, 0.06, 0, 0.018);
  },
];

// ── Balloons ─────────

type Mood = 'calm' | 'keen' | 'loud' | 'dreamy' | 'cold' | 'sly' | 'stiff';

/** Outline of a balloon about (0, 0); `w` and `h` are half its size. */
function traceBalloon(ctx: Ctx, mood: Mood, w: number, h: number, phase: number) {
  if (mood === 'loud') {
    const n = 17;
    for (let i = 0; i < n * 2; i++) {
      const a = (i / (n * 2)) * TAU + phase;
      const r = i % 2 ? 0.98 : 1.2 + 0.13 * Math.sin(i * 2.7 + phase * 5);
      ctx.lineTo(Math.cos(a) * w * r, Math.sin(a) * h * r);
    }
  } else if (mood === 'dreamy') {
    const n = 11;
    for (let i = 0; i < n; i++) {
      const [a, b] = [(i / n) * TAU + phase, ((i + 1) / n) * TAU + phase];
      if (i === 0) ctx.moveTo(Math.cos(a) * w, Math.sin(a) * h);
      ctx.bezierCurveTo(Math.cos(a) * w * 1.3, Math.sin(a) * h * 1.3, Math.cos(b) * w * 1.3, Math.sin(b) * h * 1.3, Math.cos(b) * w, Math.sin(b) * h);
    }
  } else if (mood === 'cold') {
    ctx.moveTo(-w * 1.02, h * 0.62);
    ctx.bezierCurveTo(-w * 1.12, -h * 0.4, -w * 0.9, -h * 1.02, -w * 0.3, -h);
    ctx.lineTo(w * 0.3, -h);
    ctx.bezierCurveTo(w * 0.9, -h * 1.02, w * 1.12, -h * 0.4, w * 1.02, h * 0.62);
    const n = 7;
    for (let i = 0; i < n; i++) {
      const [a, b] = [mix(1.02, -1.02, i / n) * w, mix(1.02, -1.02, (i + 1) / n) * w];
      const drop = h * (1.02 + 0.3 * mod(Math.sin(i * 3.1 + phase * 4), 1));
      ctx.quadraticCurveTo(mix(a, b, 0.4), h * 0.9, (a + b) / 2, drop);
      ctx.quadraticCurveTo(mix(a, b, 0.6), h * 0.9, b, h * 0.78);
    }
    ctx.closePath();
    return;
  } else if (mood === 'stiff') ctx.roundRect(-w, -h, w * 2, h * 2, h * 0.16);
  else if (mood === 'keen') ctx.roundRect(-w * 1.02, -h, w * 2.04, h * 2, h * 0.62);
  else {
    const n = 28;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU;
      const r = mood === 'sly' ? 1 + 0.045 * Math.sin(a * 7 + phase) : 1.02;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      ctx.lineTo(Math.sign(c) * Math.abs(c) ** 0.86 * w * r, Math.sign(s) * Math.abs(s) ** 0.86 * h * r);
    }
  }
  ctx.closePath();
}

interface Balloon {
  x: number;
  y: number;
  w: number;
  h: number;
  mood: Mood;
  /** The speaker */
  to: Dot;
  fill: string;
  phase: number;
  picture: Picture;
  size: number;
}

function drawBalloon(pen: Pen, tones: Tones, { x, y, w, h, mood, to, fill, phase, picture, size }: Balloon) {
  const { ctx, look, pixel } = pen;
  const [dx, dy] = [to[0] - x, to[1] - y];
  const far = Math.hypot(dx, dy) || 1;
  const [ux, uy] = [dx / far, dy / far];
  const edge = 1 / Math.hypot(ux / w, uy / h);
  const root: Dot = [x + ux * edge * 0.66, y + uy * edge * 0.66];
  const base = Math.min(w, h) * (mood === 'loud' ? 0.3 : 0.22);
  const bend = far * 0.16 * (phase < 3 ? 1 : -1);
  const middle: Dot = [mix(root[0], to[0], 0.55) - uy * bend, mix(root[1], to[1], 0.55) + ux * bend];
  const bubbles = [[0.6, 0.2], [0.79, 0.13], [0.93, 0.08]] as const;
  const shape = (c: Ctx) => {
    c.save();
    c.translate(x, y);
    traceBalloon(c, mood, w, h, phase);
    c.restore();
  };
  const tail = (c: Ctx) => {
    if (mood === 'dreamy') {
      for (const [t, r] of bubbles) {
        const [bx, by] = between([x + ux * h, y + uy * h], to, t);
        c.moveTo(bx + r * h, by);
        c.ellipse(bx, by, r * h, r * h * 0.85, 0, 0, TAU);
      }
      return;
    }
    if (mood === 'loud') {
      // A lightning tail
      const kink = between(root, to, 0.55);
      c.moveTo(root[0] - uy * base, root[1] + ux * base);
      c.lineTo(kink[0] - uy * base * 0.1, kink[1] + ux * base * 0.1);
      c.lineTo(kink[0] - uy * base * 0.75, kink[1] + ux * base * 0.75);
      c.lineTo(...to);
      c.lineTo(kink[0] + uy * base * 0.45, kink[1] - ux * base * 0.45);
      c.lineTo(kink[0] + uy * base * 0.05, kink[1] - ux * base * 0.05);
      c.lineTo(root[0] + uy * base, root[1] - ux * base);
      c.closePath();
      return;
    }
    c.moveTo(root[0] - uy * base, root[1] + ux * base);
    c.quadraticCurveTo(middle[0] - uy * base * 0.4, middle[1] + ux * base * 0.4, ...to);
    c.quadraticCurveTo(middle[0] + uy * base * 0.4, middle[1] - ux * base * 0.4, root[0] + uy * base, root[1] - ux * base);
    c.closePath();
  };
  ctx.save();
  ctx.translate(0.011, 0.015);
  ctx.fillStyle = withAlpha(look.ink, 0.28);
  for (const part of [shape, tail]) {
    ctx.beginPath();
    part(ctx);
    ctx.fill();
  }
  ctx.restore();
  ctx.lineJoin = mood === 'loud' ? 'miter' : 'round';
  ctx.strokeStyle = look.ink;
  ctx.lineWidth = Math.max(mood === 'loud' ? 0.0125 : 0.0095, 1.8 / pixel);
  for (const part of [shape, tail]) {
    ctx.beginPath();
    part(ctx);
    ctx.stroke();
  }
  ctx.fillStyle = fill;
  for (const part of [shape, tail]) {
    ctx.beginPath();
    part(ctx);
    ctx.fill();
  }
  if (mood === 'sly') {
    // A dashed seam: spoken behind the hand
    ctx.save();
    ctx.translate(x, y);
    ctx.setLineDash([0.012, 0.01]);
    ctx.lineWidth = Math.max(0.0045, 0.8 / pixel);
    ctx.beginPath();
    traceBalloon(ctx, mood, w * 0.9, h * 0.88, phase);
    ctx.stroke();
    ctx.restore();
  }
  pen.at(x, y, size, (inside) => picture(inside, tones), 0, false, 0.05);
}

// scheme-mode: background colour tints the floor, balloons take the lightest colour, tables and guests take turns through the palette
export const cafeChatterTables: PatternGenerator = {
  name: 'cafe-chatter-tables',
  displayName: 'Cafe Chatter Tables',
  description:
    'Cafe tables from above, set with cups, cakes, hands and phones, under speech balloons full of pictures that answer and interrupt each other: a cat, a bigger cat, a lion; a tent, a house, a castle. Conversation, comic, coffee break.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tableSize = getParam(options, paramDefs, 'tableSize');
    const chatter = getParam(options, paramDefs, 'chatter');
    const orders = getParam(options, paramDefs, 'orders');
    const unit = Math.min(width, height) / getParam(options, paramDefs, 'granularity');

    const look = lookOf(bg, fgColors);
    const { ink, pale, brights, night, single, warm } = look;
    const tones = tonesOf(look);
    const { toned, red, gold, green, blue, violet, grey } = tones;
    const place = forkPlaces(rand);
    const [shiftX, shiftY, firstTopic, firstColour, floorRoll] = rolls(place(0), 5);
    const visible = pictureTest({ width, height }, { unit });
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.03);

    // ── Floor: tiles laid on their corners
    const floorHue = single ? brights[0] : [green, blue, red][Math.floor(floorRoll * 3)];
    const floor = (level: number) => toned(lerpColor(floorHue, bg, 0.25), level);
    const [plain, dark, line] = night ? [floor(0.24), floor(0.17), floor(0.1)] : [floor(0.7), floor(0.62), floor(0.52)];
    ctx.fillStyle = plain;
    ctx.fillRect(-halfX - 0.1, -halfY - 0.1, halfX * 2 + 0.2, halfY * 2 + 0.2);
    const TILE = 0.105;
    ctx.fillStyle = dark;
    ctx.beginPath();
    for (let j = Math.floor(-halfY / TILE - shiftY) - 1; (j + shiftY - 1) * TILE < halfY; j++) {
      for (let i = Math.floor(-halfX / TILE - shiftX) - 1; (i + shiftX - 1) * TILE < halfX; i++) {
        const [x, y] = [(i + shiftX) * TILE, (j + shiftY) * TILE];
        ctx.moveTo(x - TILE / 2, y);
        ctx.lineTo(x, y - TILE / 2);
        ctx.lineTo(x + TILE / 2, y);
        ctx.lineTo(x, y + TILE / 2);
        ctx.closePath();
      }
    }
    ctx.fill();
    ctx.fillStyle = line;
    ctx.beginPath();
    for (let j = Math.floor(-halfY / TILE - shiftY) - 1; (j + shiftY - 1) * TILE < halfY; j++) {
      for (let i = Math.floor(-halfX / TILE - shiftX) - 1; (i + shiftX - 1) * TILE < halfX; i++) {
        const [x, y] = [(i + shiftX + 0.5) * TILE, (j + shiftY) * TILE];
        const r = TILE * 0.11;
        ctx.moveTo(x - r, y);
        ctx.lineTo(x, y - r);
        ctx.lineTo(x + r, y);
        ctx.lineTo(x, y + r);
        ctx.closePath();
      }
    }
    ctx.fill();

    const [COL, ROW] = [0.84, 0.63];
    const R = 0.135 * tableSize;
    const GUEST = 0.175 * tableSize;
    const colours = single ? [toned(red, night ? 0.6 : 0.24), toned(red, night ? 0.42 : 0.46), pale] : [red, gold, blue, green, violet];
    const paint = (i: number) => colours[mod(i, colours.length)];
    const skins = warm ? look.skins : [toned(gold, 0.86), toned(gold, 0.6), toned(gold, 0.74)];
    const shade = (x: number, y: number, rx: number, ry = rx) => {
      ctx.fillStyle = withAlpha(ink, night ? 0.42 : 0.24);
      ctx.beginPath();
      ctx.ellipse(x + 0.014, y + 0.018, rx, ry, 0, 0, TAU);
      ctx.fill();
    };

    interface Table {
      i: number;
      j: number;
      x: number;
      y: number;
      roll: number[];
    }
    const tables: Table[] = [];
    for (let j = Math.floor(-halfY / ROW) - 2; (j - 1) * ROW < halfY + ROW; j++) {
      for (let i = Math.floor(-halfX / COL) - 2; (i - 1) * COL < halfX + COL; i++) {
        const roll = rolls(place(1, i, j), 10);
        const [x, y] = [(i + shiftX + mod(j, 2) * 0.5) * COL + (roll[0] - 0.5) * 0.05, (j + shiftY + (mod(i, 2) ? 0.09 : -0.09)) * ROW + (roll[1] - 0.5) * 0.05];
        if (visible(x, y, 0.72)) tables.push({ i, j, x, y, roll });
      }
    }

    // ── Between the tables: waiters, plants, dogs and pigeons
    for (const { i, j, x, y, roll } of tables) {
      const [kind, tint, a, b, turn] = rolls(place(2, i, j), 5);
      const [px, py] = [x + COL * 0.5 + (a - 0.5) * 0.05, y + (b - 0.5) * 0.05 - 0.02];
      if (kind < 0.34) {
        // A waiter hurries by with a tray
        const way = (turn < 0.5 ? 0 : Math.PI) + (turn - 0.5) * 0.5;
        shade(px, py, 0.065, 0.045);
        pen.at(px, py + (turn < 0.5 ? 0.05 : -0.05), 0.15 * tableSize, (waiter) => {
          const who = guestOf(place(3, i, j), ink);
          for (const [fx, fy] of [[-0.13, 0.42], [0.14, 0.2]]) waiter.ball(ink, fx, fy, 0.075, 0.16, 0, 0.02);
          drawGuest(waiter, { ...who, top: pale, trim: ink, kind: 7 * Math.floor(tint * 3) + 2 }, [[-0.4, 0.3], [0.26, -0.5]], undefined, tones);
          waiter.at(0.12, -0.72, 1, (tray) => {
            tray.ball(grey, 0, 0, 0.44, 0.44, 0, 0.045);
            tray.ball(light(look, grey, 0.5), 0, 0, 0.37, 0.37, 0, 0);
            const load = 1 + Math.floor(orders * 3.4);
            [[-0.14, -0.12], [0.16, -0.08], [0.0, 0.17], [-0.2, 0.13]].slice(0, load).forEach(([ox, oy], k) => tray.at(ox, oy, 0.3, (cup) => ORDERS[[0, 5, 1, 2][k]](cup, tones, paint(i + k), paint(i + k + 1)), k, false, 0.07));
          });
        }, way);
      } else if (kind < 0.52) {
        shade(px, py, 0.07);
        pen.at(px, py, 0.15, (plant) => {
          for (let k = 0; k < 9; k++) {
            const w = k * 0.698 + tint * 3;
            plant.at(Math.cos(w) * 0.32, Math.sin(w) * 0.32, 1, (leaf) => {
              leaf.form(k % 2 ? green : toned(green, 0.62), (c) => {
                c.moveTo(-0.3, 0);
                c.quadraticCurveTo(0, -0.24, 0.32, 0);
                c.quadraticCurveTo(0, 0.24, -0.3, 0);
              }, 0.035);
              leaf.line(toned(green, 0.3), 0.025, [-0.25, 0], [0.22, 0]);
            }, w);
          }
          plant.ball(toned(green, 0.6), 0, 0, 0.12, 0.12, 0, 0.03);
        });
      } else if (kind < 0.7) {
        // A dog waits for crumbs
        shade(px, py, 0.075, 0.045);
        pen.at(px, py, 0.15, (dog) => {
          const coat = [toned(gold, 0.62), pale, toned(gold, 0.36)][Math.floor(tint * 3)];
          const spot = contrastingColor(coat, [toned(gold, 0.36), pale, ink], 1.4);
          dog.curve(ink, 0.13, [[-0.42, 0], [-0.58, 0.08], [-0.68, -0.04]]);
          dog.curve(coat, 0.07, [[-0.42, 0], [-0.58, 0.08], [-0.68, -0.04]]);
          for (const [lx, ly] of [[-0.3, -0.2], [-0.3, 0.2], [0.22, -0.2], [0.22, 0.2]]) dog.ball(coat, lx, ly, 0.1, 0.06, ly);
          dog.ball(coat, -0.06, 0, 0.42, 0.2, 0, 0.04);
          dog.disc(spot, -0.2, -0.05, 0.13, 0.1);
          dog.ball(coat, 0.4, 0, 0.18, 0.16, 0, 0.04);
          dog.ball(coat, 0.55, 0, 0.1, 0.085, 0, 0.035);
          dog.disc(ink, 0.63, 0, 0.035, 0.045);
          for (const side of [-1, 1]) dog.ball(spot, 0.32, side * 0.16, 0.11, 0.055, side * 0.4, 0.035);
        }, turn * TAU);
      } else {
        for (let k = 0; k < 3; k++) {
          const [u, v, w] = rolls(place(4, i, j, k), 3);
          const [bx, by] = [px + (u - 0.5) * 0.2, py + (v - 0.5) * 0.16];
          shade(bx, by, 0.02, 0.012);
          pen.at(bx, by, 0.062, (bird) => {
            bird.poly(toned(blue, 0.5), [[-0.3, -0.08], [-0.62, -0.14], [-0.62, 0.14], [-0.3, 0.08]]);
            bird.ball(toned(blue, 0.68), 0, 0, 0.36, 0.2, 0, 0.05);
            for (const side of [-1, 1]) bird.line(toned(blue, 0.34), 0.05, [-0.24, side * 0.1], [0.08, side * 0.13]);
            bird.ball(toned(green, 0.44), 0.36, 0, 0.13, 0.12, 0, 0.05);
            bird.facet(gold, [0.47, -0.05], [0.62, 0], [0.47, 0.05]);
          }, w * TAU);
        }
        for (let k = 0; k < 7; k++) pen.disc(pale, px + Math.sin(k * 2.4 + roll[2] * 9) * 0.09, py + Math.cos(k * 1.9 + roll[3] * 9) * 0.07, 0.004);
      }
    }

    // ── Things set down beside a table
    for (const { i, j, x, y, roll } of tables) {
      const [kind, tint, turn] = rolls(place(8, i, j), 3);
      const flip = roll[7] < 0.5 ? 1 : -1;
      const [px, py] = [x - flip * (R + 0.075), y + R + 0.045];
      const [a, b] = [paint(i + j + 1), paint(i + j + 3)];
      shade(px, py, 0.05, 0.035);
      pen.at(px, py, 0.13, (thing) => {
        if (kind < 0.3) {
          // Handbag
          thing.arc(ink, 0.13, 0, -0.16, 0.2, Math.PI, TAU);
          thing.arc(b, 0.07, 0, -0.16, 0.2, Math.PI, TAU);
          thing.form(a, (c) => c.roundRect(-0.36, -0.2, 0.72, 0.5, 0.14), 0.045);
          thing.line(b, 0.05, [-0.32, -0.02], [0.32, -0.02]);
          thing.ball(gold, 0, 0, 0.07, 0.07, 0, 0.03);
        } else if (kind < 0.55) {
          // Umbrella, opened to dry
          for (let k = 0; k < 8; k++) {
            const [u, v] = [k * 0.7854, (k + 1) * 0.7854];
            thing.form(k % 2 ? a : pale, (c) => {
              c.moveTo(0, 0);
              c.lineTo(Math.cos(u) * 0.52, Math.sin(u) * 0.52);
              c.quadraticCurveTo(Math.cos((u + v) / 2) * 0.42, Math.sin((u + v) / 2) * 0.42, Math.cos(v) * 0.52, Math.sin(v) * 0.52);
              c.closePath();
            }, 0.04);
          }
          thing.ball(ink, 0, 0, 0.05, 0.05, 0, 0);
        } else if (kind < 0.8) {
          // Skateboard
          for (const u of [-0.3, 0.3]) for (const v of [-0.18, 0.18]) thing.ball(pale, u, v, 0.07, 0.05, 0, 0.035);
          thing.form(a, (c) => c.roundRect(-0.56, -0.16, 1.12, 0.32, 0.16), 0.045);
          thing.line(b, 0.06, [-0.4, 0], [0.4, 0]);
        } else {
          // Backpack
          thing.form(a, (c) => c.roundRect(-0.3, -0.36, 0.6, 0.72, 0.2), 0.045);
          thing.form(b, (c) => c.roundRect(-0.2, 0.02, 0.4, 0.26, 0.08), 0.04);
          thing.arc(ink, 0.05, 0, -0.36, 0.09, Math.PI, TAU);
          thing.line(ink, 0.035, [-0.2, -0.12], [0.2, -0.12]);
        }
      }, (turn - 0.5) * 1.4 + tint * 0.3);
    }

    // ── Guests and tables
    const seatOf = (roll: number[]): [number, number, number] => [Math.PI + 0.12 + (roll[2] - 0.5) * 0.3, -0.12 + (roll[3] - 0.5) * 0.3, Math.PI / 2 + (roll[4] - 0.5) * 0.5];
    for (const { i, j, x, y, roll } of tables) {
      const at = Math.floor(firstColour * 9) + i * 2 + j;
      const seats = seatOf(roll);
      seats.forEach((a) => shade(x + Math.cos(a) * (R + 0.09 * tableSize), y + Math.sin(a) * (R + 0.09 * tableSize), 0.08 * tableSize));
      shade(x, y, R * 1.05);
      const guests = seats.map((a, k) => ({ a, who: guestOf(place(5, i, j, k), plain), hands: rolls(place(6, i, j, k), 4) }));
      const top = roll[5];
      const cloth = paint(at);
      // Table top
      const square = top > 0.8;
      if (square) {
        pen.at(x, y, R * 2, (table) => {
          table.box(toned(gold, 0.46), -0.45, -0.45, 0.9, 0.9, 0.06, 0.02);
          for (const u of [-0.27, -0.09, 0.09, 0.27]) table.line(toned(gold, 0.32), 0.014, [u, -0.44], [u, 0.44]);
        }, 0.785 + (roll[6] - 0.5) * 0.3);
      } else {
        pen.ball(top < 0.3 ? pale : cloth, x, y, R, R, 0, 0.006);
        pen.clip((c) => c.arc(x, y, R * 0.985, 0, TAU), () => {
          if (top < 0.3) {
            // Marble
            pen.disc(cloth, x, y, R);
            pen.disc(toned(grey, 0.92), x, y, R * 0.9);
            for (let k = 0; k < 4; k++) pen.curve(toned(grey, 0.76), 0.003, [[x - R, y - R * 0.6 + k * R * 0.5], [x - R * 0.3, y - R * 0.3 + k * R * 0.36], [x + R * 0.2, y - R * 0.6 + k * R * 0.5], [x + R, y - R * 0.4 + k * R * 0.4]]);
          } else if (top < 0.6) {
            // Gingham
            const soft = contrastingColor(cloth, [pale, ink], 1.3);
            pen.disc(soft, x, y, R);
            ctx.fillStyle = withAlpha(cloth, 0.55);
            for (let k = -5; k < 6; k++) {
              const step = R * 0.36;
              ctx.fillRect(x + k * step, y - R, step / 2, R * 2);
              ctx.fillRect(x - R, y + k * step, R * 2, step / 2);
            }
          } else {
            const trim = contrastingColor(cloth, [pale, ink], 1.5);
            pen.arc(trim, 0.006, x, y, R * 0.88, 0, TAU);
            for (let k = 0; k < 18; k++) pen.disc(trim, x + Math.cos(k * 0.349) * R * 0.77, y + Math.sin(k * 0.349) * R * 0.77, 0.0035);
          }
        });
      }
      // What was ordered
      const item = (kind: number, px: number, py: number, s: number, turn: number, k: number, list = ORDERS) => {
        shade(px - 0.008, py - 0.01, s * 0.46);
        pen.at(px, py, s, (thing) => list[kind](thing, tones, paint(at + 1 + k), paint(at + 2 + k)), turn, false, 0.045);
      };
      const small = 0.088 * tableSize;
      if (roll[7] < orders) item(Math.floor(roll[8] * CENTRES.length), x, y - R * 0.2, 0.115 * tableSize, roll[9] * 6, 0, CENTRES);
      guests.forEach(({ a, hands }, k) => {
        const spot = (turn: number, r: number): Dot => [x + Math.cos(a + turn) * R * r, y + Math.sin(a + turn) * R * r];
        item(Math.floor(hands[0] * 6), ...spot(0.38, 0.66), small, a, k);
        if (hands[1] < orders * 0.85) item(mod(Math.floor(hands[0] * 6) + 2 + Math.floor(hands[2] * 3), 7), ...spot(-0.42, 0.68), small * 0.9, a + 1.4 + hands[3] * 0.4, k + 1);
      });
      guests.forEach(({ a, who, hands }, k) => {
        const d = R + GUEST * 0.52;
        const wave = hands[3] < 0.4;
        pen.at(x + Math.cos(a) * d, y + Math.sin(a) * d, GUEST, (guest) => drawGuest(guest, who, [[-0.32, -0.66], wave ? [0.62, -0.56] : [0.3, -0.62]], paint(at + k + 2), tones), a - Math.PI / 2, false, 0.045);
      });
    }

    // ── Talk: three pictures on one topic, each louder than the last
    const loudness: Mood[][] = [['calm', 'keen', 'loud'], ['sly', 'calm', 'loud'], ['calm', 'dreamy', 'keen'], ['stiff', 'cold', 'loud'], ['keen', 'calm', 'dreamy']];
    for (let k = 0; k < 3; k++) {
      for (const { i, j, x, y, roll } of tables) {
        const [chance, dx, dy, tint, phase] = rolls(place(7, i, j, k), 5);
        if (k !== Math.floor(roll[6] * 3) && chance > chatter) continue;
        const topic = TOPICS[mod(Math.floor(firstTopic * 15) + i * 4 + j * 7 + Math.floor(j / 2), TOPICS.length)];
        const moods = loudness[mod(i * 2 + j * 3 + Math.floor(firstTopic * 5), loudness.length)];
        const a = seatOf(roll)[k];
        const d = R + GUEST * 0.58;
        const [hx, hy] = [x + Math.cos(a) * d, y + Math.sin(a) * d];
        const half = [0.078, 0.095, 0.116][k] * (0.9 + chatter * 0.12);
        const flip = roll[7] < 0.5 ? 1 : -1;
        const spot: Dot = [
          [x - 0.2 + (dx - 0.5) * 0.05, y - 0.255 + (dy - 0.5) * 0.04],
          [x + 0.13 + (dx - 0.5) * 0.05, y - 0.28 + (dy - 0.5) * 0.05],
          [x + flip * (0.265 + dx * 0.03), y + 0.265 + (dy - 0.5) * 0.04],
        ][k] as unknown as Dot;
        const far = Math.hypot(spot[0] - hx, spot[1] - hy) || 1;
        const reach = GUEST * 0.24;
        const mood = moods[k];
        drawBalloon(pen, tones, {
          x: spot[0],
          y: spot[1],
          w: half * 1.22,
          h: half,
          mood,
          to: [hx + ((spot[0] - hx) / far) * reach, hy + ((spot[1] - hy) / far) * reach],
          fill: mood === 'loud' && tint < 0.7 ? toned(gold, 0.9) : mood === 'cold' ? toned(blue, 0.92) : tint < 0.16 ? toned(red, 0.88) : pale,
          phase: phase * TAU,
          picture: topic[k],
          size: half * (mood === 'dreamy' ? 1.75 : 1.62),
        });
      }
    }
    ctx.restore();

    function guestOf(roll: Rand, ground: string): Guest {
      const [a, b, c, d, e] = rolls(roll, 5);
      const skin = pick(skins, a);
      const top = contrastingColor(skin, [pick(withoutColor(colours, ground), b), pick(colours, c), pale, ink], 1.4);
      return {
        skin,
        hair: contrastingColor(skin, [pick(look.hairs, d), ink, pale], 1.4),
        top,
        trim: contrastingColor(top, [pale, ink], 1.4),
        hat: contrastingColor(top, [toned(gold, 0.84), pick(colours, c), pale], 1.3),
        kind: Math.floor(e * 84),
      };
    }
  },
};
