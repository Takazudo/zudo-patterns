import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'crabSize', label: 'Crab Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'houses', label: 'Houses (shells to found things)', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'beach', label: 'Beach (bare to full)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

/** Add a smooth line through the points to the current path. */
function through(ctx: Ctx, points: readonly Dot[], closed = false) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** A pen for things drawn about their own origin. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly ink: string,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.018,
  ) {}
  /** A filled shape with a dark rim of its own colour. */
  form(color: string, trace: (ctx: Ctx) => void, rim = this.rim) {
    const { ctx } = this;
    ctx.beginPath();
    trace(ctx);
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2 * Math.max(rim, 0.7 / this.pixel);
    ctx.strokeStyle = lerpColor(color, this.ink, 0.74);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fill();
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => through(ctx, points, true), rim);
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
  flat(color: string, trace: (ctx: Ctx) => void) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx);
    this.ctx.fill();
  }
  patch(color: string, points: readonly Dot[]) {
    this.flat(color, (ctx) => through(ctx, points, true));
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.flat(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU));
  }
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    through(ctx, points);
    ctx.stroke();
  }
  /** A round line with a dark rim: legs, arms, tails. */
  limb(color: string, width: number, ...points: Dot[]) {
    this.line(lerpColor(color, this.ink, 0.74), width + 2 * Math.max(this.rim, 0.7 / this.pixel), ...points);
    this.line(color, width, ...points);
  }
}

const mod = (value: number, by: number) => ((value % by) + by) % by;

interface Look {
  ink: string;
  pale: string;
  gold: string;
  rose: string;
  blue: string;
  green: string;
  sand: string;
  brights: string[];
  crabs: string[];
}

// ── Homes: base on y = 0.5, about 1.4 wide and 1.5 high, the door to the right ──

type Home = (pen: Pen, look: Look, main: string, trim: string) => void;

const shine = (color: string, look: Look, by = 0.45) => lerpColor(color, look.pale, by);
const shade = (color: string, look: Look, by = 0.3) => lerpColor(color, look.ink, by);

const turban: Home = (pen, look, main, trim) => {
  pen.blob(main, [[0.62, 0.42], [0.1, 0.52], [-0.5, 0.34], [-0.76, -0.12], [-0.5, -0.62], [0, -0.78], [0.44, -0.56], [0.62, -0.1]]);
  const swirl = Array.from({ length: 44 }, (_, i): Dot => {
    const t = i / 43;
    const a = -0.35 - t * TAU * 1.9;
    const r = 0.6 * (1 - t) ** 0.85;
    return [-0.1 + t * -0.02 + Math.cos(a) * r, -0.14 + Math.sin(a) * r * 0.94];
  });
  pen.line(trim, 0.15, ...swirl);
  pen.line(shade(main, look, 0.6), 0.035, ...swirl);
  pen.line(shine(main, look), 0.05, [-0.6, -0.2], [-0.46, -0.52], [-0.14, -0.68]);
};

const tower: Home = (pen, look, main, trim) => {
  const steps = 6;
  for (let i = steps - 1; i >= 0; i--) {
    const t = i / steps;
    const [x, y] = [mix(0.1, -0.52, t), mix(0.16, -0.92, t)];
    const r = mix(0.5, 0.08, t);
    pen.ball(i % 2 ? trim : main, x, y, r, r * 0.52, -0.42);
    pen.line(shine(i % 2 ? trim : main, look), 0.03, [x - r * 0.7, y + r * 0.06], [x - r * 0.3, y - r * 0.3], [x + r * 0.16, y - r * 0.46]);
  }
};

const murex: Home = (pen, look, main, trim) => {
  for (const [x, y, r] of [[-0.7, -0.4, -2.6], [-0.44, -0.84, -2.1], [0.02, -1, -1.5], [0.44, -0.8, -1], [-0.8, 0.06, 3.1], [-0.68, 0.42, 2.5]]) {
    const [cx, cy] = [Math.cos(r), Math.sin(r)];
    pen.poly(trim, [[x - cy * 0.13 - cx * 0.24, y + cx * 0.13 - cy * 0.24], [x + cx * 0.12, y + cy * 0.12], [x + cy * 0.13 - cx * 0.24, y - cx * 0.13 - cy * 0.24]]);
  }
  pen.blob(main, [[0.6, 0.4], [0, 0.5], [-0.52, 0.32], [-0.66, -0.1], [-0.42, -0.56], [0, -0.72], [0.4, -0.52], [0.6, -0.1]]);
  for (const k of [0.8, 0.52, 0.26]) pen.line(trim, 0.09, ...Array.from({ length: 12 }, (_, i): Dot => [-0.1 + Math.cos(2.3 + i * 0.36) * 0.58 * k, -0.12 + Math.sin(2.3 + i * 0.36) * 0.54 * k]));
  pen.disc(shade(main, look), -0.1, -0.1, 0.07);
};

const teacup: Home = (pen, look, main, trim) => {
  pen.line(shade(main, look, 0.74), 0.17, [-0.46, -0.5], [-0.84, -0.42], [-0.78, 0.02], [-0.42, 0.08]);
  pen.line(main, 0.1, [-0.46, -0.5], [-0.84, -0.42], [-0.78, 0.02], [-0.42, 0.08]);
  pen.form(main, (c) => c.ellipse(0, 0.46, 0.34, 0.1, 0, 0, TAU));
  pen.blob(main, [[-0.58, -0.68], [0.58, -0.68], [0.54, -0.1], [0.32, 0.38], [-0.32, 0.38], [-0.54, -0.1]]);
  pen.ball(shade(main, look, 0.45), 0, -0.68, 0.57, 0.14);
  pen.disc(lerpColor(look.gold, look.ink, 0.42), 0, -0.65, 0.46, 0.09);
  for (let i = -2; i <= 2; i++) {
    pen.disc(trim, i * 0.22, -0.2 + Math.abs(i) * -0.02, 0.085);
    pen.disc(look.gold, i * 0.22, -0.2 + Math.abs(i) * -0.02, 0.035);
  }
  pen.line(trim, 0.05, [-0.46, 0.08], [0, 0.16], [0.46, 0.08]);
};

const tin: Home = (pen, look, main, trim) => {
  const metal = lerpColor(look.pale, look.ink, 0.2);
  pen.form(metal, (c) => {
    c.ellipse(0, 0.4, 0.52, 0.13, 0, 0, Math.PI);
    c.lineTo(-0.52, -0.62);
    c.lineTo(0.52, -0.62);
    c.closePath();
  });
  pen.flat(main, (c) => {
    c.ellipse(0, 0.24, 0.52, 0.13, 0, 0, Math.PI);
    c.ellipse(0, -0.44, 0.52, 0.13, 0, Math.PI, 0, true);
    c.closePath();
  });
  pen.ball(shade(metal, look, 0.5), 0, -0.62, 0.52, 0.13);
  pen.form(metal, (c) => c.ellipse(-0.36, -0.88, 0.42, 0.14, -0.9, 0, TAU));
  pen.patch(trim, [[-0.36, -0.08], [-0.1, -0.26], [0.16, -0.16], [0.38, -0.3], [0.34, -0.06], [0.38, 0.18], [0.16, 0.04], [-0.1, 0.12]]);
  pen.disc(look.ink, -0.18, -0.1, 0.035);
  pen.line(shine(metal, look, 0.7), 0.05, [-0.42, -0.36], [-0.42, 0.3]);
};

const boot: Home = (pen, look, main, trim) => {
  pen.blob(main, [[-0.56, -0.86], [0.06, -0.92], [0.1, -0.3], [0.44, -0.12], [0.74, 0.12], [0.72, 0.38], [0, 0.4], [-0.54, 0.38], [-0.6, -0.2]]);
  pen.form(shade(main, look, 0.6), (c) => c.roundRect(-0.6, 0.34, 1.36, 0.15, 0.05));
  pen.ball(shade(main, look, 0.5), -0.25, -0.88, 0.31, 0.1, -0.08);
  pen.patch(shade(main, look, 0.22), [[0.5, -0.04], [0.74, 0.12], [0.72, 0.36], [0.44, 0.36], [0.4, 0.12]]);
  for (let i = 0; i < 4; i++) {
    pen.line(trim, 0.055, [-0.1 + i * 0.05, -0.66 + i * 0.17], [0.14 + i * 0.05, -0.6 + i * 0.17]);
    pen.line(trim, 0.055, [0.12 + i * 0.05, -0.68 + i * 0.17], [-0.08 + i * 0.05, -0.56 + i * 0.17]);
  }
  pen.line(trim, 0.05, [0.02, -0.7], [0.28, -0.86], [0.24, -0.66], [0.06, -0.66], [-0.16, -0.84], [-0.2, -0.64], [0.02, -0.68]);
  pen.ball(look.gold, -0.4, 0.06, 0.13, 0.13, 0.4);
  for (const side of [-1, 1]) pen.line(shade(look.gold, look, 0.5), 0.03, [-0.4 + side * 0.09, 0.06 - side * 0.06], [-0.4 + side * 0.03, 0.06 - side * 0.02]);
};

const globe: Home = (pen, look, main, trim) => {
  const air = lerpColor(look.blue, look.pale, 0.66);
  pen.ball(air, 0, -0.26, 0.62);
  pen.disc(look.pale, 0, 0.08, 0.5, 0.2);
  pen.poly(shade(look.green, look, 0.1), [[-0.36, 0.04], [-0.16, -0.5], [0.04, 0.04]], 0.01);
  pen.poly(shade(look.green, look, 0.1), [[-0.3, -0.2], [-0.16, -0.62], [-0.02, -0.2]], 0.01);
  pen.form(trim, (c) => c.rect(0.08, -0.2, 0.26, 0.26), 0.01);
  pen.poly(look.pale, [[0.02, -0.18], [0.21, -0.38], [0.4, -0.18]], 0.012);
  for (const [x, y] of [[-0.42, -0.42], [0.1, -0.66], [0.36, -0.5], [-0.24, -0.74], [0.24, -0.46], [-0.5, -0.16], [0.5, -0.2]]) pen.disc(look.pale, x, y, 0.04);
  pen.line(look.pale, 0.05, [-0.5, -0.36], [-0.4, -0.58], [-0.24, -0.72]);
  pen.poly(main, [[-0.46, 0.22], [0.46, 0.22], [0.58, 0.5], [-0.58, 0.5]]);
  pen.line(trim, 0.05, [-0.48, 0.38], [0.48, 0.38]);
};

const castle: Home = (pen, look, main, trim) => {
  const wall = lerpColor(main, look.sand, 0.55);
  for (const [x, top, w] of [[-0.5, -0.5, 0.34], [0.5, -0.4, 0.32]]) {
    pen.form(wall, (c) => c.rect(x - w / 2, top, w, 0.98 - top - 0.48));
    pen.poly(trim, [[x - w * 0.72, top], [x, top - 0.42], [x + w * 0.72, top]]);
  }
  pen.form(shine(wall, look, 0.12), (c) => {
    c.moveTo(-0.32, 0.5);
    for (let i = 0; i < 4; i++) {
      c.lineTo(-0.32 + i * 0.183, -0.62);
      c.lineTo(-0.22 + i * 0.183, -0.62);
      c.lineTo(-0.22 + i * 0.183, -0.5);
      if (i < 3) c.lineTo(-0.137 + i * 0.183, -0.5);
    }
    c.lineTo(0.33, 0.5);
    c.closePath();
  });
  pen.line(shade(wall, look, 0.7), 0.035, [0, -0.62], [0, -1.02]);
  pen.poly(trim, [[0.02, -1.02], [0.34, -0.92], [0.02, -0.8]]);
  for (const [x, y] of [[-0.5, -0.24], [0.5, -0.14], [-0.13, -0.26], [0.13, -0.26]]) pen.flat(shade(wall, look, 0.72), (c) => c.roundRect(x - 0.05, y - 0.09, 0.1, 0.18, 0.05));
  for (const [x, y] of [[-0.18, 0.1], [0.1, 0.02], [-0.56, 0.16], [0.02, 0.28], [0.52, 0.2]]) pen.line(shade(wall, look, 0.22), 0.03, [x, y], [x + 0.13, y]);
};

const bulb: Home = (pen, look) => {
  const glass = lerpColor(look.gold, look.pale, 0.5);
  pen.disc(lerpColor(look.sand, look.gold, 0.4), 0, -0.36, 0.78);
  pen.blob(glass, [[-0.2, 0.2], [-0.32, -0.02], [-0.56, -0.3], [-0.46, -0.74], [0, -0.94], [0.46, -0.74], [0.56, -0.3], [0.32, -0.02], [0.2, 0.2]]);
  pen.line(shade(look.gold, look, 0.4), 0.04, [-0.08, 0.16], [-0.18, -0.36], [-0.06, -0.2], [0, -0.4], [0.06, -0.2], [0.18, -0.36], [0.08, 0.16]);
  pen.line(look.pale, 0.07, [-0.38, -0.4], [-0.32, -0.62], [-0.14, -0.78]);
  const metal = lerpColor(look.ink, look.pale, 0.5);
  for (let i = 0; i < 3; i++) pen.form(i % 2 ? shade(metal, look, 0.2) : metal, (c) => c.roundRect(-0.25 + i * 0.02, 0.18 + i * 0.1, 0.5 - i * 0.04, 0.11, 0.05));
};

const teapot: Home = (pen, look, main, trim) => {
  pen.line(shade(main, look, 0.74), 0.17, [-0.5, -0.4], [-0.92, -0.36], [-0.84, 0.18], [-0.46, 0.22]);
  pen.line(main, 0.1, [-0.5, -0.4], [-0.92, -0.36], [-0.84, 0.18], [-0.46, 0.22]);
  pen.blob(main, [[0.36, -0.14], [0.7, -0.3], [0.8, -0.6], [0.96, -0.6], [0.88, -0.14], [0.5, 0.24]]);
  pen.blob(main, [[-0.36, 0.48], [-0.66, 0.1], [-0.52, -0.38], [0, -0.56], [0.52, -0.38], [0.66, 0.1], [0.36, 0.48]]);
  pen.blob(trim, [[-0.36, -0.46], [-0.2, -0.64], [0.2, -0.64], [0.36, -0.46], [0, -0.38]]);
  pen.ball(trim, 0, -0.74, 0.1);
  for (const [x, y] of [[-0.34, -0.06], [0.02, 0.02], [0.36, -0.06], [-0.18, 0.28], [0.22, 0.28]]) pen.disc(shine(main, look, 0.6), x, y, 0.075);
  pen.line(shine(main, look, 0.6), 0.05, [-0.5, -0.16], [-0.38, -0.32]);
};

const pot: Home = (pen, look, main, trim) => {
  const clay = lerpColor(look.rose, look.gold, 0.45);
  const leaf = shade(look.green, look, 0.08);
  pen.blob(leaf, [[-0.16, -0.3], [-0.24, -0.7], [-0.12, -1], [0.12, -1], [0.24, -0.7], [0.16, -0.3]]);
  pen.blob(leaf, [[0.16, -0.46], [0.36, -0.5], [0.36, -0.78], [0.5, -0.78], [0.5, -0.38], [0.18, -0.32]]);
  for (const [x, y] of [[-0.08, -0.86], [0.06, -0.72], [-0.1, -0.56], [0.08, -0.48], [0.43, -0.6]]) pen.line(look.pale, 0.03, [x - 0.03, y - 0.03], [x + 0.03, y + 0.03]);
  for (let i = 0; i < 5; i++) pen.ball(trim, Math.cos((i / 5) * TAU) * 0.09, -1.04 + Math.sin((i / 5) * TAU) * 0.07, 0.075, 0.06, 0, 0.01);
  pen.disc(look.gold, 0, -1.04, 0.055);
  pen.poly(clay, [[-0.5, -0.12], [0.5, -0.12], [0.36, 0.5], [-0.36, 0.5]]);
  pen.form(shine(clay, look, 0.12), (c) => c.roundRect(-0.6, -0.36, 1.2, 0.28, 0.05));
  pen.line(main, 0.07, [-0.42, 0.14], [-0.28, 0.04], [-0.14, 0.18], [0, 0.04], [0.14, 0.18], [0.28, 0.04], [0.42, 0.14]);
};

const birdhouse: Home = (pen, look, main, trim) => {
  pen.form(main, (c) => c.rect(-0.46, -0.4, 0.92, 0.9));
  for (const x of [-0.16, 0.15]) pen.line(shade(main, look, 0.24), 0.03, [x, -0.38], [x, 0.48]);
  pen.poly(main, [[-0.46, -0.4], [0, -0.84], [0.46, -0.4]], 0);
  pen.line(shade(trim, look, 0.74), 0.22, [-0.66, -0.3], [0, -0.92], [0.66, -0.3]);
  pen.poly(trim, [[-0.74, -0.32], [0, -1.02], [0.74, -0.32], [0.6, -0.2], [0, -0.78], [-0.6, -0.2]]);
  pen.disc(shade(main, look, 0.76), 0, -0.24, 0.17);
  pen.limb(look.gold, 0.05, [0.0, 0.04], [0.0, 0.05]);
  pen.disc(look.pale, 0, -0.2, 0.1);
  pen.disc(look.ink, 0.03, -0.22, 0.035);
};

const jar: Home = (pen, look, main, trim) => {
  const glass = lerpColor(look.blue, look.pale, 0.72);
  pen.form(glass, (c) => c.roundRect(-0.5, -0.56, 1, 1.06, 0.18));
  const sweets = [main, trim, look.gold, look.rose, look.green];
  for (let i = 0; i < 17; i++) {
    const row = Math.floor(i / 4);
    pen.ball(sweets[(i * 3 + row) % sweets.length], -0.35 + (i % 4) * 0.225 + (row % 2) * 0.06, 0.38 - row * 0.19, 0.1, 0.1, 0, 0.01);
  }
  pen.line(look.pale, 0.07, [-0.4, -0.38], [-0.4, 0.1]);
  pen.form(main, (c) => c.roundRect(-0.46, -0.82, 0.92, 0.26, 0.06));
  for (const x of [-0.24, 0, 0.24]) pen.line(shade(main, look, 0.4), 0.035, [x, -0.78], [x, -0.62]);
};

const cupcake: Home = (pen, look, main, trim) => {
  pen.poly(trim, [[-0.58, -0.08], [0.58, -0.08], [0.4, 0.5], [-0.4, 0.5]]);
  for (const x of [-0.3, -0.1, 0.1, 0.3]) pen.line(shade(trim, look, 0.35), 0.035, [x * 1.35, -0.04], [x, 0.46]);
  const cream = lerpColor(main, look.pale, 0.5);
  for (const [y, w] of [[-0.12, 0.66], [-0.38, 0.5], [-0.6, 0.32]]) pen.blob(cream, [[-w, y + 0.06], [-w * 0.8, y - 0.14], [0, y - 0.2], [w * 0.8, y - 0.14], [w, y + 0.06], [w * 0.5, y + 0.14], [0, y + 0.08], [-w * 0.5, y + 0.14]]);
  pen.ball(look.rose, 0, -0.86, 0.13);
  pen.line(shade(look.green, look), 0.035, [0.02, -0.96], [0.14, -1.1]);
  for (const [x, y, t] of [[-0.36, -0.2, 0], [0.1, -0.24, 1], [0.4, -0.16, 2], [-0.2, -0.46, 3], [0.22, -0.48, 0], [0.02, -0.68, 2]]) pen.line([look.gold, look.blue, look.rose, look.green][t], 0.05, [x, y], [x + 0.07, y + (t % 2 ? 0.05 : -0.05)]);
};

const lighthouse: Home = (pen, look, main, trim) => {
  const glow = lerpColor(look.gold, look.pale, 0.35);
  for (const side of [-1, 1]) pen.poly(lerpColor(look.sand, glow, 0.55), [[side * 0.12, -0.82], [side * 0.84, -1.04], [side * 0.84, -0.64]], 0);
  pen.poly(look.pale, [[-0.27, -0.62], [0.27, -0.62], [0.44, 0.5], [-0.44, 0.5]]);
  for (const [t, u] of [[0.1, 0.34], [0.58, 0.82]]) {
    const [w0, w1] = [mix(0.27, 0.44, t), mix(0.27, 0.44, u)];
    pen.poly(main, [[-w0, mix(-0.62, 0.5, t)], [w0, mix(-0.62, 0.5, t)], [w1, mix(-0.62, 0.5, u)], [-w1, mix(-0.62, 0.5, u)]], 0);
  }
  pen.form(glow, (c) => c.rect(-0.18, -0.92, 0.36, 0.3));
  pen.form(trim, (c) => c.rect(-0.34, -0.66, 0.68, 0.09));
  pen.blob(trim, [[-0.26, -0.9], [-0.16, -1.06], [0, -1.14], [0.16, -1.06], [0.26, -0.9]]);
  for (const y of [-0.3, 0.12]) pen.flat(shade(main, look, 0.7), (c) => c.roundRect(-0.06, y, 0.12, 0.18, 0.05));
};

const camper: Home = (pen, look, main, trim) => {
  pen.blob(look.pale, [[-0.78, 0.2], [-0.76, -0.4], [-0.5, -0.66], [0.4, -0.66], [0.72, -0.4], [0.8, 0.2]]);
  pen.form(main, (c) => c.roundRect(-0.8, -0.02, 1.6, 0.38, 0.08));
  for (const x of [-0.5, -0.02, 0.46]) pen.form(lerpColor(look.blue, look.pale, 0.55), (c) => c.roundRect(x - 0.19, -0.46, 0.38, 0.32, 0.07));
  pen.patch(trim, [[-0.69, -0.46], [-0.52, -0.46], [-0.6, -0.3], [-0.69, -0.16]]);
  pen.form(trim, (c) => c.roundRect(-0.5, -0.86, 0.72, 0.14, 0.05));
  pen.line(shade(trim, look, 0.6), 0.03, [-0.26, -0.86], [-0.26, -0.72]);
  for (const x of [-0.46, 0.44]) {
    pen.ball(shade(look.ink, look, 0), x, 0.36, 0.18);
    pen.disc(look.pale, x, 0.36, 0.08);
  }
};

const helmet: Home = (pen, look, main) => {
  const brass = lerpColor(look.gold, look.rose, 0.25);
  pen.blob(brass, [[-0.62, 0.5], [-0.7, 0.24], [-0.3, 0.1], [0.3, 0.1], [0.7, 0.24], [0.62, 0.5]]);
  pen.ball(brass, 0, -0.28, 0.58, 0.56);
  for (const x of [-0.46, -0.16, 0.16, 0.46]) pen.ball(shine(brass, look, 0.3), x, 0.34, 0.05, 0.05, 0, 0.01);
  pen.ball(shine(brass, look, 0.25), 0.04, -0.28, 0.36);
  pen.disc(lerpColor(look.blue, look.ink, 0.42), 0.04, -0.28, 0.27);
  for (const k of [-0.1, 0.1]) {
    pen.line(brass, 0.05, [0.04 + k, -0.54], [0.04 + k, -0.02]);
    pen.line(brass, 0.05, [-0.22, -0.28 + k], [0.3, -0.28 + k]);
  }
  pen.line(shine(main, look, 0.7), 0.06, [-0.44, -0.4], [-0.32, -0.62], [-0.1, -0.74]);
  pen.form(shade(brass, look, 0.2), (c) => c.roundRect(-0.12, -0.98, 0.24, 0.16, 0.04));
};

const topHat: Home = (pen, look, main, trim) => {
  const felt = lerpColor(main, look.ink, 0.62);
  pen.blob(felt, [[-0.44, 0.34], [-0.5, -0.3], [-0.56, -0.86], [0.56, -0.86], [0.5, -0.3], [0.44, 0.34]]);
  pen.ball(shine(felt, look, 0.1), 0, -0.86, 0.56, 0.13);
  pen.poly(trim, [[-0.47, 0.06], [0.47, 0.06], [0.45, 0.32], [-0.45, 0.32]]);
  pen.blob(felt, [[-0.84, 0.3], [-0.5, 0.38], [0, 0.42], [0.5, 0.38], [0.84, 0.3], [0.7, 0.5], [0, 0.56], [-0.7, 0.5]]);
  pen.blob(look.gold, [[-0.36, 0.16], [-0.5, -0.24], [-0.44, -0.62], [-0.28, -0.3]]);
  pen.line(shine(felt, look, 0.34), 0.05, [0.34, -0.62], [0.32, -0.2]);
};

const SHELLS: readonly Home[] = [turban, tower, murex];
const FOUND: readonly Home[] = [teacup, castle, boot, globe, tin, lighthouse, teapot, camper, bulb, cupcake, birdhouse, jar, pot, helmet, topHat];

// ── Crabs, radius 1, facing right, on the ground at y = 0.82 ────────────────

type Mood = 'happy' | 'proud' | 'sleepy' | 'cross' | 'wide';

interface Crab {
  color: string;
  mood: Mood;
  /** Steps of the legs */
  step: number;
  held: number;
  heldColor: string;
}

/** A pincer that points along +x, 1 long */
function drawClaw(pen: Pen, look: Look, color: string, x: number, y: number, size: number, turn: number, open: number) {
  const { ctx } = pen;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size, size);
  const own = new Pen(ctx, look.ink, pen.pixel * size, pen.rim / size);
  own.blob(shade(color, look, 0.12), [[0.24, 0.1], [0.55, 0.3 + open * 0.08], [0.95, 0.22 + open * 0.2], [0.72, 0.42 + open * 0.14], [0.36, 0.42], [0.1, 0.3]]);
  own.blob(color, [[-0.08, 0], [0.06, -0.3], [0.42, -0.42], [0.8, -0.32], [1.02, -0.02 - open * 0.1], [0.7, -0.1], [0.46, 0.02], [0.36, 0.24], [0.1, 0.26]]);
  own.line(shine(color, look, 0.4), 0.07, [0.16, -0.18], [0.4, -0.28], [0.62, -0.26]);
  for (const [dx, dy] of [[0.18, 0.02], [0.3, -0.1]]) own.disc(shine(color, look, 0.5), dx, dy, 0.04);
  ctx.restore();
}

function drawLeg(pen: Pen, color: string, look: Look, ...[a, b, c]: [Dot, Dot, Dot]) {
  pen.limb(color, 0.125, a, [mix(a[0], b[0], 0.55), mix(a[1], b[1], 0.55) - 0.03], b);
  pen.poly(shade(color, look, 0.14), [[b[0] - 0.075, b[1] - 0.01], [b[0] + 0.075, b[1] - 0.01], [c[0] + 0.012, c[1]], [c[0] - 0.012, c[1]]]);
  pen.disc(shine(color, look, 0.4), b[0], b[1] - 0.005, 0.04);
}

function drawCrab(pen: Pen, look: Look, crab: Crab, home: (() => void) | undefined) {
  const { ink, pale } = look;
  const { color, mood, step, held, heldColor } = crab;
  const far = shade(color, look, 0.26);
  const s = step * 0.09;
  drawLeg(pen, far, look, [0.02, 0.44], [-0.36 + s, 0.4], [-0.52 + s, 0.8]);
  drawLeg(pen, far, look, [0.5, 0.44], [0.84 - s, 0.36], [0.98 - s, 0.78]);
  if (home) home();
  else pen.blob(lerpColor(look.rose, pale, 0.55), [[0.2, 0.2], [-0.16, 0.12], [-0.5, 0.2], [-0.66, 0.44], [-0.46, 0.56], [-0.36, 0.42], [-0.1, 0.5], [0.2, 0.62]]);

  drawLeg(pen, color, look, [0.14, 0.52], [-0.12 - s, 0.56], [-0.22 - s, 0.84]);
  drawLeg(pen, color, look, [0.5, 0.52], [0.7 + s, 0.54], [0.8 + s, 0.84]);

  // The small claw stays low, the big one shows the mood
  const raised = mood === 'proud' || mood === 'cross' || held < 0.45;
  pen.limb(far, 0.13, [0.24, 0.4], [0.06, 0.62]);
  // Eyes on stalks
  const tilt = mood === 'sleepy' ? 0.1 : 0;
  const eyes: Dot[] = [[0.24 - tilt, -0.02 + tilt * 1.4], [0.56 + tilt, -0.04 + tilt * 1.6]];
  eyes.forEach((eye, i) => pen.limb(color, 0.085, [i ? 0.46 : 0.3, 0.28], [mix(i ? 0.46 : 0.3, eye[0], 0.6) + (i ? 0.03 : -0.03), 0.14], eye));
  for (const [i, k] of [[0, -1], [1, 1]] as const) pen.line(shade(color, look, 0.3), 0.028, [0.36 + i * 0.08, 0.26], [0.38 + k * 0.14, -0.12], [0.4 + k * 0.42, -0.34 + i * 0.1]);
  pen.blob(color, [[0.02, 0.42], [0.1, 0.24], [0.38, 0.17], [0.66, 0.26], [0.72, 0.44], [0.6, 0.62], [0.36, 0.68], [0.12, 0.62]]);
  pen.disc(shine(color, look, 0.42), 0.38, 0.6, 0.22, 0.07);
  for (const x of [0.17, 0.6]) pen.disc(lerpColor(look.rose, look.ink, 0.1), x, 0.47, 0.055, 0.035);
  const line = contrastingColor(color, [ink, pale], 2.6);
  if (mood === 'cross') pen.line(line, 0.035, [0.3, 0.5], [0.38, 0.45], [0.46, 0.5]);
  else if (mood === 'wide') pen.disc(line, 0.38, 0.47, 0.04, 0.05);
  else pen.line(line, 0.035, [0.27, 0.44], [0.32, 0.485], [0.38, 0.5], [0.44, 0.485], [0.49, 0.44]);
  eyes.forEach(([x, y], i) => {
    const r = mood === 'wide' ? 0.145 : 0.125;
    pen.ball(lerpColor(pale, look.gold, 0.04), x, y, r);
    if (mood === 'sleepy') {
      pen.flat(color, (c) => {
        c.arc(x, y, r, Math.PI, TAU);
        c.ellipse(x, y, r, 0.03, 0, 0, Math.PI);
      });
      pen.line(ink, 0.03, [x - r, y + 0.01], [x, y + 0.045], [x + r, y + 0.01]);
      return;
    }
    pen.disc(ink, x + (mood === 'wide' ? 0 : 0.035), y + 0.01, 0.07, 0.078);
    pen.disc(pale, x + 0.055, y - 0.025, 0.026);
    if (mood === 'cross') pen.line(shade(color, look, 0.6), 0.05, [x - 0.14, y + (i ? -0.05 : -0.16)], [x + 0.14, y + (i ? -0.16 : -0.05)]);
    if (mood === 'proud') pen.flat(color, (c) => {
      c.arc(x, y, r + 0.01, Math.PI * 1.08, Math.PI * 1.92);
      c.closePath();
    });
  });

  if (raised) {
    pen.limb(color, 0.14, [0.62, 0.44], [0.86, 0.36], [0.92, 0.12]);
    if (mood !== 'cross' && held < 0.45) {
      // A treasure to carry home
      if (held < 0.12) {
        pen.line(shade(look.green, look, 0.2), 0.04, [0.98, -0.16], [1.0, -0.48]);
        for (let i = 0; i < 5; i++) pen.disc(heldColor, 1.0 + Math.cos((i / 5) * TAU) * 0.1, -0.54 + Math.sin((i / 5) * TAU) * 0.1, 0.075);
        pen.disc(look.gold, 1.0, -0.54, 0.06);
      } else if (held < 0.24) {
        pen.line(shade(look.ink, look, 0), 0.025, [0.98, -0.16], [0.94, -0.5]);
        pen.blob(heldColor, [[0.94, -0.5], [0.76, -0.72], [0.82, -0.98], [1.02, -1], [1.12, -0.76]]);
        pen.line(shine(heldColor, look, 0.6), 0.05, [0.86, -0.78], [0.9, -0.9]);
      } else if (held < 0.35) {
        pen.line(shade(look.gold, look, 0.5), 0.04, [0.98, -0.12], [0.94, -0.72]);
        pen.poly(heldColor, [[0.94, -0.74], [1.3, -0.62], [0.95, -0.46]]);
      } else {
        pen.line(shade(look.gold, look, 0.4), 0.045, [0.98, -0.12], [1.0, -0.4]);
        pen.ball(heldColor, 1.0, -0.52, 0.14);
        pen.line(shine(heldColor, look, 0.6), 0.04, [0.94, -0.56], [1.0, -0.6], [1.06, -0.52]);
      }
    }
    drawClaw(pen, look, color, 0.92, 0.1, 0.42, -1.45, mood === 'cross' ? 1 : 0.35);
  } else {
    pen.limb(color, 0.14, [0.6, 0.48], [0.8, 0.6]);
    drawClaw(pen, look, color, 0.78, 0.62, 0.38, 0.06, 0.2);
  }
  drawClaw(pen, look, shade(color, look, 0.06), 0.12, 0.62, 0.26, 2.5, 0.2);
}

// ── Things on the beach, radius 1 ───────────────────────────────────────────

function drawFind(pen: Pen, look: Look, kind: number, color: string, other: string) {
  const { pale } = look;
  if (kind < 0.24) {
    // Starfish
    const points: Dot[] = [];
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? 0.42 : 0.95;
      points.push([Math.cos((i / 10) * TAU - Math.PI / 2) * r, Math.sin((i / 10) * TAU - Math.PI / 2) * r]);
    }
    pen.blob(color, points);
    for (let i = 0; i < 5; i++) for (const r of [0.3, 0.55]) pen.disc(shine(color, look, 0.55), Math.cos((i / 5) * TAU - Math.PI / 2) * r, Math.sin((i / 5) * TAU - Math.PI / 2) * r, 0.07);
  } else if (kind < 0.46) {
    // Scallop
    pen.blob(color, [[-0.22, 0.72], [-0.84, 0.0], [-0.6, -0.56], [0, -0.78], [0.6, -0.56], [0.84, 0.0], [0.22, 0.72]]);
    for (const x of [-0.6, -0.3, 0, 0.3, 0.6]) pen.line(shine(color, look, 0.5), 0.08, [x * 0.16, 0.56], [x * 0.98, -0.5 + Math.abs(x) * 0.45]);
    pen.form(shade(color, look, 0.15), (c) => c.roundRect(-0.32, 0.6, 0.64, 0.2, 0.06));
  } else if (kind < 0.62) {
    // Bucket and spade
    pen.line(shade(other, look, 0.5), 0.05, [-0.5, -0.3], [-0.1, -0.86], [0.4, -0.3]);
    pen.poly(color, [[-0.56, -0.32], [0.46, -0.32], [0.3, 0.6], [-0.4, 0.6]]);
    pen.ball(lerpColor(look.sand, look.gold, 0.3), -0.05, -0.32, 0.5, 0.13);
    pen.line(other, 0.14, [-0.48, 0.12], [0.38, 0.12]);
    pen.line(lerpColor(look.gold, look.ink, 0.35), 0.09, [0.72, -0.7], [0.72, 0.16]);
    pen.blob(other, [[0.52, 0.12], [0.92, 0.12], [0.9, 0.6], [0.72, 0.76], [0.54, 0.6]]);
  } else if (kind < 0.8) {
    // Weed
    for (let i = -2; i <= 2; i++) pen.line(i % 2 ? shine(look.green, look, 0.15) : shade(look.green, look, 0.1), 0.17, [i * 0.08, 0.7], [i * 0.2 + 0.1, 0.24], [i * 0.3 - 0.08, -0.22], [i * 0.42, -0.72 + Math.abs(i) * 0.16]);
  } else if (kind < 0.92) {
    for (const [x, y, r] of [[-0.4, 0.2, 0.42], [0.36, 0.3, 0.34], [0.1, -0.34, 0.28]]) {
      pen.ball(lerpColor(look.sand, pick([look.blue, look.ink, look.rose], r + 0.2), 0.36), x, y, r, r * 0.76, 0.3);
      pen.line(shine(look.sand, look, 0.6), 0.06, [x - r * 0.5, y - r * 0.1], [x - r * 0.1, y - r * 0.46]);
    }
  } else {
    // Letter in a bottle
    pen.form(lerpColor(look.green, pale, 0.55), (c) => {
      c.roundRect(-0.9, -0.3, 1.2, 0.6, 0.2);
      c.roundRect(0.2, -0.14, 0.52, 0.28, 0.06);
    });
    pen.form(pale, (c) => c.roundRect(-0.66, -0.16, 0.76, 0.32, 0.04));
    pen.ball(color, -0.28, 0, 0.09);
    pen.form(lerpColor(look.gold, look.ink, 0.3), (c) => c.roundRect(0.68, -0.13, 0.22, 0.26, 0.04));
  }
}

// scheme-mode: semantic — sand from the background, crabs from the warmest colours, homes and finds from all of them
export const hermitCrabHomes: PatternGenerator = {
  name: 'hermit-crab-homes',
  displayName: 'Hermit Crab Homes',
  description:
    'Hermit crabs move about a beach with their homes on their backs: sea shells, teacups, boots, tins, a snow globe, a castle, a camper van. Some queue to swap, and tracks in the sand tell where they came from. Seaside, moving house.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const crabSize = getParam(options, paramDefs, 'crabSize');
    const houses = getParam(options, paramDefs, 'houses');
    const beach = getParam(options, paramDefs, 'beach');
    // Crabs shrink more slowly than the slider grows, so the homes stay readable. An oversampled canvas keeps their size.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.66 * getOversampleScale(options);
    const unit = Math.min(width, height) / granularity;
    const place = forkPlaces(rand);

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = withoutColor(withoutColor(fgColors, ink), pale);
    const single = new Set([ink, pale, ...strong]).size < 3;
    const brights = single ? [0.32, 0.5, 0.68].map((by) => lerpColor(ink, pale, by)) : strong;
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const gold = nearestHue(brights, 42);
    const rose = nearestHue(withoutColor(brights, gold), 8);
    const blue = nearestHue(brights, 215);
    const green = nearestHue(brights, 140);
    const sand = night ? lerpColor(lerpColor(ink, blue, 0.15), gold, 0.08) : lerpColor(pale, gold, single ? 0.08 : 0.26);
    const seen = (color: string) => (contrastRatio(color, sand) < 1.5 ? lerpColor(color, night ? pale : ink, 0.3) : color);
    const look: Look = {
      ink,
      pale,
      gold,
      rose,
      blue,
      green,
      sand,
      brights,
      crabs: [rose, lerpColor(rose, gold, 0.5), nearestHue(withoutColor(brights, rose), 330), lerpColor(rose, ink, 0.2)].map(seen),
    };

    ctx.fillStyle = sand;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const boxed = (x: number, y: number, size: number, turn: number, flip: boolean, draw: (pen: Pen) => void, rim?: number) => {
      ctx.save();
      ctx.translate(x, y);
      if (flip) ctx.scale(-1, 1);
      ctx.rotate(turn);
      ctx.scale(size, size);
      draw(new Pen(ctx, ink, size * unit, rim));
      ctx.restore();
    };

    // ── Sand: ripples, damp patches and grains
    const grain = lerpColor(sand, night ? pale : ink, 0.2);
    const damp = lerpColor(sand, night ? pale : lerpColor(gold, ink, 0.3), night ? 0.07 : 0.16);
    const ripple = 0.075;
    const [phase] = rolls(place(0), 1);
    ctx.lineCap = 'round';
    ctx.strokeStyle = damp;
    ctx.lineWidth = 0.011;
    for (let row = Math.floor(-halfH / ripple) - 1; row * ripple < halfH + ripple; row++) {
      const cell = 0.36;
      ctx.beginPath();
      for (let col = Math.floor(-halfW / cell) - 1; col * cell < halfW + cell; col++) {
        const [a, b, c] = rolls(place(1, col, row), 3);
        if (c > 0.42 + beach * 0.2) continue;
        const x0 = (col + a * 0.5) * cell;
        const long = cell * mix(0.35, 1, b);
        for (let i = 0; i <= 10; i++) {
          const x = x0 + (i / 10) * long;
          const y = row * ripple + Math.sin(x * 5 + phase * TAU) * 0.03 + Math.sin(x * 21 + row) * 0.006;
          if (i) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
        }
      }
      ctx.stroke();
    }

    const toss = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [{ radius: 0.41, jitter: 0.04, fill: 0.32 }, { radius: 0.176, jitter: 0.1 }, { radius: 0.12, jitter: 0.14 }, { radius: 0.05, jitter: 0.3 }],
    });
    const items = toss.map((item) => ({ ...item, x: (item.x - width / 2) / unit, y: (item.y - height / 2) / unit, r: item.r / unit }));

    // Counted by place, so that neighbours differ and a larger canvas shows the same homes
    const [firstShell, firstFound] = rolls(place(2), 2);
    const homeAt = (list: readonly Home[], first: number, x: number, y: number) => list[mod(Math.floor(first * list.length) + Math.round(x / 0.2) * 4 + Math.round(y / 0.2), list.length)];
    interface Dweller {
      x: number;
      y: number;
      r: number;
      looks: number[];
      home?: Home;
      /** Nobody lives here yet */
      vacant: boolean;
      waits: boolean;
      color: string;
      main: string;
      trim: string;
      flip: boolean;
      lean: number;
    }
    const settle = (own: Rand, spot: { x: number; y: number; r: number }, fixed: { flip?: boolean; bare?: boolean; vacant?: boolean; waits?: boolean } = {}): Dweller => {
      const looks = rolls(own, 16);
      const odd = looks[0] < houses;
      const home = fixed.bare ? undefined : odd ? homeAt(FOUND, firstFound, spot.x, spot.y) : homeAt(SHELLS, firstShell, spot.x, spot.y);
      const color = pick(look.crabs, looks[1]);
      const choices = brights.filter((c) => contrastRatio(c, color) > 1.18 && contrastRatio(c, sand) > 1.2);
      const main = pick(choices.length ? choices : brights, looks[2]);
      const trims = [...brights, pale].filter((c) => contrastRatio(c, main) > 1.5);
      const trim = pick(trims.length ? trims : [pale], looks[3]);
      return { ...spot, looks, home, vacant: false, waits: false, color, main: odd ? main : lerpColor(main, pale, 0.3), trim, flip: looks[4] < 0.5, lean: mix(-0.24, 0.12, looks[5]), ...fixed };
    };
    const crabs = items
      .filter(({ tier }) => tier < 3)
      .flatMap(({ x, y, r, rand: own, tier }): Dweller[] => {
        if (tier > 0) return [settle(own, { x, y, r })];
        // A queue by size: whoever leaves a home frees it for the next in line.
        const way = own() < 0.5 ? 1 : -1;
        const line: [number, number, number][] = [[0.6, -0.5, 0.33], [-0.04, -0.52, 0.32], [-0.64, -0.26, 0.3], [-0.42, 0.36, 0.28], [0.16, 0.5, 0.25], [0.66, 0.4, 0.21]];
        return line.map(([dx, dy, k], i) => settle(own, { x: x + dx * r * way, y: y + dy * r, r: k * r }, { flip: i < 3 ? way < 0 : way > 0, vacant: i === 0, bare: i === 5, waits: i < 5 }));
      });

    // ── Tracks lead back to where each crab came from
    const track = lerpColor(sand, night ? pale : ink, night ? 0.3 : 0.32);
    for (const { x, y, r, looks, flip } of crabs.filter(({ waits }) => !waits)) {
      const way = flip ? 1 : -1;
      const size = r * crabSize;
      const long = mix(0.35, 0.75, looks[6]);
      const curl = (looks[7] - 0.5) * 3.4;
      let [px, py, heading] = [x + way * size * 0.3, y + size * 0.8, way > 0 ? 0 : Math.PI];
      const pace = size * 0.2;
      ctx.fillStyle = track;
      ctx.beginPath();
      const drag: Dot[] = [];
      for (let i = 0; i * pace < long; i++) {
        heading += (curl * pace) / long + Math.sin(i * 0.4 + looks[8] * 9) * 0.05;
        px += Math.cos(heading) * pace;
        py += Math.sin(heading) * pace * 0.8;
        drag.push([px, py]);
        const thin = 1 - (i * pace) / long;
        for (const side of [-1, 1]) {
          const [tx, ty] = [px - Math.sin(heading) * side * size * 0.27, py + Math.cos(heading) * side * size * 0.27];
          const mark = size * 0.05 * (0.45 + thin * 0.55);
          ctx.moveTo(tx + mark, ty);
          ctx.ellipse(tx, ty, mark * 1.5, mark * 0.8, heading + side * 0.7, 0, TAU);
        }
      }
      ctx.fill();
      if (drag.length > 2) {
        ctx.strokeStyle = damp;
        ctx.lineWidth = size * 0.11;
        ctx.beginPath();
        through(ctx, drag);
        ctx.stroke();
      }
    }

    // ── Finds and grains between the crabs
    const cell = 0.052;
    ctx.fillStyle = grain;
    if (cell * unit > 5) {
      ctx.beginPath();
      for (let row = Math.floor(-halfH / cell); row * cell < halfH; row++) {
        for (let col = Math.floor(-halfW / cell); col * cell < halfW; col++) {
          const [a, b, c] = rolls(place(3, col, row), 3);
          if (c > 0.55) continue;
          const [gx, gy, gr] = [(col + a) * cell, (row + b) * cell, Math.max(0.0016 + c * 0.0032, 0.55 / unit)];
          ctx.moveTo(gx + gr, gy);
          ctx.arc(gx, gy, gr, 0, TAU);
        }
      }
      ctx.fill();
    }
    for (const { x, y, r, rotation, rand: own } of items.filter(({ tier }) => tier === 3)) {
      const [seenRoll, kind, a, b] = rolls(own, 4);
      if (seenRoll > beach) continue;
      const upright = kind >= 0.46;
      ctx.fillStyle = damp;
      ctx.beginPath();
      ctx.ellipse(x, y + r * 0.62, r * 0.9, r * 0.24, 0, 0, TAU);
      ctx.fill();
      boxed(x, y, r * 0.92, upright && kind < 0.8 ? (a - 0.5) * 0.4 : rotation, false, (pen) => drawFind(pen, look, kind, seen(pick(brights, a)), seen(pick(brights, b))), 0.035);
    }

    // ── Crabs, nearest last
    const moods: readonly Mood[] = ['happy', 'proud', 'happy', 'sleepy', 'wide', 'cross'];
    const shadow = lerpColor(sand, night ? '#000000' : ink, night ? 0.35 : 0.2);
    for (const { x, y, r, looks, home, vacant, color, main, trim, flip, lean } of [...crabs].sort((a, b) => a.y - b.y)) {
      const size = r * crabSize * 0.98;
      const wide = vacant ? 0.6 : 1;
      ctx.fillStyle = shadow;
      ctx.beginPath();
      ctx.ellipse(x, y + size * 0.8, size * 0.92 * wide, size * 0.14, 0, 0, TAU);
      ctx.fill();
      boxed(
        x,
        y,
        size,
        0,
        flip,
        (pen) => {
          const place = (dx: number, dy: number, scale: number) => {
            if (!home) return;
            ctx.save();
            ctx.translate(dx, dy);
            ctx.rotate(lean);
            ctx.scale(scale, scale);
            home(new Pen(ctx, ink, pen.pixel * scale, 0.02), look, main, trim);
            ctx.restore();
          };
          if (vacant) {
            place(-0.05, 0.28, 1.05);
            // The sign shows a home and a free place in it
            const board = lerpColor(gold, pale, 0.45);
            pen.limb(lerpColor(gold, ink, 0.45), 0.07, [0.82, 0.84], [0.82, 0.2]);
            pen.form(board, (c) => c.roundRect(0.5, -0.24, 0.64, 0.48, 0.05));
            pen.poly(lerpColor(ink, gold, 0.15), [[0.64, 0.14], [0.64, -0.02], [0.82, -0.18], [1, -0.02], [1, 0.14]], 0);
            pen.disc(board, 0.82, 0.03, 0.055);
            return;
          }
          const crab: Crab = { color, mood: pick(moods, looks[9]), step: looks[10] * 2 - 1, held: looks[11], heldColor: seen(pick(brights, looks[12])) };
          drawCrab(pen, look, crab, home && (() => place(-0.2, 0.1, 0.94)));
        },
        0.02,
      );
    }
    ctx.restore();
  },
};
