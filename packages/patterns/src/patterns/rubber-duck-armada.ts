import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  enterVisibleFrame,
  forkPlaces,
  hasWarmth,
  nearestHue,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'duckSize', label: 'Duck Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'costumes', label: 'Costumes', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'foam', label: 'Foam', min: 0.3, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** Height of a duck in the front row, as a share of the canvas's short side. */
const DUCK = 0.33;

interface Look {
  bg: string;
  ink: string;
  pale: string;
  gold: string;
  red: string;
  blue: string;
  metal: string;
  brights: string[];
}

const deep = (look: Look, color: string, by = 0.3) => lerpColor(color, look.ink, by);
const light = (look: Look, color: string, by = 0.35) => lerpColor(color, look.pale, by);

/** A smooth closed line through the points. */
function traceBlob(ctx: Ctx, points: readonly Dot[]) {
  const n = points.length;
  ctx.moveTo(...points[0]);
  for (let i = 0; i < n; i++) {
    const [a, b, c, d] = [points[(i + n - 1) % n], points[i], points[(i + 1) % n], points[(i + 2) % n]];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  ctx.closePath();
}

/** A pen for things drawn about their own origin. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
  ) {}
  form(color: string, trace: (ctx: Ctx) => void, rim = 0.05) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(rim, 1.3 / pixel);
    ctx.strokeStyle = deep(look, color, 0.74);
    ctx.stroke();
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
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    this.ctx.roundRect(x, y, w, h, r);
    this.ctx.fill();
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    this.ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
    this.ctx.fill();
  }
  facet(color: string, ...points: Dot[]) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const point of points) ctx.lineTo(...point);
    ctx.fill();
  }
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const point of points) ctx.lineTo(...point);
    ctx.stroke();
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceBlob(ctx, points), rim);
  }
  curve(color: string, width: number, a: Dot, b: Dot, c: Dot, d: Dot) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(...a);
    ctx.bezierCurveTo(...b, ...c, ...d);
    ctx.stroke();
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x, y, r, from, to);
    ctx.stroke();
  }
}

// ── Costumes. The head is a circle of radius 0.25 about (0, 0), looking right. ─

type Costume = (pen: Pen, color: string, second: string) => void;

const captain: Costume = (pen, _color, second) => {
  const { look } = pen;
  const navy = deep(look, look.blue, 0.35);
  pen.blob(look.pale, [[-0.3, -0.2], [-0.33, -0.36], [-0.08, -0.45], [0.2, -0.42], [0.3, -0.28], [0.22, -0.16]], 0.045);
  pen.poly(navy, [[-0.25, -0.2], [0.23, -0.2], [0.24, -0.1], [-0.25, -0.1]], 0.04);
  pen.form(look.ink, (ctx) => {
    ctx.moveTo(0.05, -0.12);
    ctx.quadraticCurveTo(0.3, -0.16, 0.4, -0.04);
    ctx.quadraticCurveTo(0.22, -0.06, 0.05, -0.06);
    ctx.closePath();
  }, 0.03);
  pen.ball(look.gold, 0.1, -0.27, 0.055, 0.055, 0, 0.03);
  pen.line(second, 0.025, [-0.24, -0.15], [0.22, -0.15]);
};

const pirate: Costume = (pen, color) => {
  const { look } = pen;
  const felt = look.ink;
  pen.form(felt, (ctx) => {
    ctx.moveTo(-0.42, -0.14);
    ctx.quadraticCurveTo(-0.3, -0.52, 0.0, -0.5);
    ctx.quadraticCurveTo(0.3, -0.52, 0.42, -0.14);
    ctx.quadraticCurveTo(0.0, -0.3, -0.42, -0.14);
  }, 0.05);
  pen.curve(look.gold, 0.035, [-0.36, -0.19], [-0.15, -0.31], [0.15, -0.31], [0.36, -0.19]);
  pen.disc(look.pale, 0, -0.39, 0.055, 0.05);
  for (const side of [-1, 1]) pen.line(look.pale, 0.025, [-side * 0.09, -0.36], [side * 0.09, -0.28]);
  pen.line(look.ink, 0.035, [-0.23, -0.08], [0.24, 0.02]);
  pen.disc(look.ink, 0.1, -0.035, 0.075, 0.07);
  pen.line(color, 0.05, [-0.24, -0.1], [-0.36, 0.0]);
};

const diver: Costume = (pen, color) => {
  const { look } = pen;
  pen.line(look.ink, 0.05, [-0.24, -0.06], [0.02, -0.06]);
  pen.curve(deep(look, color, 0.7), 0.1, [0.02, 0.18], [-0.16, 0.22], [-0.16, 0.0], [-0.13, -0.5]);
  pen.curve(color, 0.06, [0.02, 0.18], [-0.16, 0.22], [-0.16, 0.0], [-0.13, -0.5]);
  pen.line(look.pale, 0.06, [-0.133, -0.43], [-0.13, -0.5]);
  pen.box(color, -0.02, -0.17, 0.27, 0.23, 0.08, 0.04);
  pen.flat(lerpColor(look.blue, look.pale, 0.72), 0.02, -0.13, 0.19, 0.15, 0.05);
  pen.disc(look.ink, 0.11, -0.05, 0.03, 0.04);
  pen.line(look.pale, 0.02, [0.05, -0.02], [0.1, -0.11]);
};

const queen: Costume = (pen, color, second) => {
  const { look } = pen;
  pen.poly(look.gold, [[-0.21, -0.16], [-0.27, -0.44], [-0.12, -0.3], [0, -0.5], [0.12, -0.3], [0.27, -0.44], [0.21, -0.16]], 0.045);
  for (const [x, y] of [[-0.27, -0.45], [0, -0.51], [0.27, -0.45]]) pen.ball(color, x, y, 0.04, 0.04, 0, 0.025);
  pen.disc(second, 0, -0.24, 0.04);
  for (const x of [-0.12, 0.12]) pen.disc(look.pale, x, -0.22, 0.025);
  for (let i = 0; i < 6; i++) pen.ball(look.pale, -0.2 + i * 0.075, 0.235 + Math.sin((i / 5) * Math.PI) * 0.055, 0.038, 0.038, 0, 0.02);
};

const chef: Costume = (pen, color) => {
  const { look } = pen;
  pen.form(look.pale, (ctx) => {
    ctx.moveTo(-0.17, -0.16);
    ctx.lineTo(-0.19, -0.33);
    ctx.bezierCurveTo(-0.42, -0.36, -0.34, -0.62, -0.15, -0.56);
    ctx.bezierCurveTo(-0.08, -0.72, 0.14, -0.7, 0.15, -0.56);
    ctx.bezierCurveTo(0.36, -0.6, 0.38, -0.36, 0.19, -0.33);
    ctx.lineTo(0.17, -0.16);
    ctx.closePath();
  }, 0.045);
  for (const x of [-0.08, 0.03]) pen.line(deep(look, look.pale, 0.22), 0.02, [x, -0.34], [x - 0.02, -0.48]);
  pen.form(color, (ctx) => {
    ctx.moveTo(-0.17, 0.2);
    ctx.quadraticCurveTo(0.02, 0.33, 0.2, 0.18);
    ctx.lineTo(0.12, 0.38);
    ctx.lineTo(0.02, 0.29);
    ctx.closePath();
  }, 0.035);
};

const wizard: Costume = (pen, color) => {
  const { look } = pen;
  const cloth = deep(look, color, 0.2);
  pen.form(cloth, (ctx) => {
    ctx.moveTo(-0.2, -0.16);
    ctx.quadraticCurveTo(-0.1, -0.5, -0.22, -0.72);
    ctx.quadraticCurveTo(0.08, -0.62, 0.2, -0.16);
    ctx.closePath();
  }, 0.045);
  pen.ball(cloth, 0, -0.16, 0.4, 0.065, 0, 0.045);
  for (const [x, y, r] of [[-0.02, -0.3, 0.045], [-0.05, -0.5, 0.035], [0.1, -0.24, 0.028]]) {
    pen.facet(look.gold, ...Array.from({ length: 10 }, (_, i) => [x + Math.sin((i / 10) * TAU) * r * (i % 2 ? 0.45 : 1.15), y - Math.cos((i / 10) * TAU) * r * (i % 2 ? 0.45 : 1.15)] as const));
  }
};

const knight: Costume = (pen, color) => {
  const { look } = pen;
  pen.curve(deep(look, color, 0.7), 0.13, [0.0, -0.3], [-0.05, -0.56], [-0.3, -0.52], [-0.38, -0.3]);
  pen.curve(color, 0.085, [0.0, -0.3], [-0.05, -0.56], [-0.3, -0.52], [-0.38, -0.3]);
  pen.form(look.metal, (ctx) => {
    ctx.moveTo(-0.28, 0.14);
    ctx.bezierCurveTo(-0.34, -0.38, 0.28, -0.4, 0.28, -0.06);
    ctx.lineTo(0.05, -0.06);
    ctx.lineTo(0.02, 0.14);
    ctx.closePath();
  }, 0.045);
  pen.line(look.ink, 0.03, [0.07, -0.14], [0.24, -0.14]);
  pen.curve(look.pale, 0.03, [-0.2, 0.02], [-0.2, -0.16], [-0.12, -0.22], [-0.04, -0.24]);
  pen.disc(look.gold, -0.06, 0.0, 0.035);
};

const gentleman: Costume = (pen, color) => {
  const { look } = pen;
  pen.box(look.ink, -0.17, -0.6, 0.34, 0.42, 0.03, 0.04);
  pen.flat(color, -0.17, -0.3, 0.34, 0.075);
  pen.box(look.ink, -0.32, -0.21, 0.64, 0.055, 0.025, 0.035);
  pen.flat(lerpColor(look.ink, look.pale, 0.35), -0.12, -0.56, 0.05, 0.24, 0.02);
  pen.arc(look.gold, 0.03, 0.12, -0.03, 0.085, 0, TAU);
  pen.curve(look.gold, 0.015, [0.05, 0.03], [0.0, 0.12], [0.06, 0.2], [-0.04, 0.3]);
  for (const side of [-1, 1]) pen.poly(color, [[0.04, 0.27], [0.04 + side * 0.13, 0.2], [0.04 + side * 0.13, 0.34]], 0.03);
};

const cowboy: Costume = (pen, color, second) => {
  const { look } = pen;
  const felt = deep(look, color, 0.16);
  pen.form(felt, (ctx) => {
    ctx.moveTo(-0.17, -0.16);
    ctx.bezierCurveTo(-0.22, -0.5, -0.1, -0.5, -0.02, -0.42);
    ctx.bezierCurveTo(0.08, -0.5, 0.2, -0.46, 0.17, -0.16);
    ctx.closePath();
  }, 0.045);
  pen.flat(second, -0.17, -0.25, 0.34, 0.055);
  pen.form(felt, (ctx) => {
    ctx.moveTo(-0.44, -0.27);
    ctx.quadraticCurveTo(-0.3, -0.1, 0, -0.11);
    ctx.quadraticCurveTo(0.3, -0.1, 0.44, -0.27);
    ctx.quadraticCurveTo(0.3, -0.2, 0, -0.2);
    ctx.quadraticCurveTo(-0.3, -0.2, -0.44, -0.27);
  }, 0.045);
  pen.poly(second, [[-0.18, 0.18], [0.2, 0.16], [-0.02, 0.4]], 0.035);
  for (const [x, y] of [[-0.05, 0.24], [0.06, 0.22], [-0.01, 0.31]]) pen.disc(look.pale, x, y, 0.018);
};

const party: Costume = (pen, color, second) => {
  const { look } = pen;
  pen.poly(color, [[-0.18, -0.16], [0.02, -0.6], [0.2, -0.17]], 0.045);
  pen.line(second, 0.05, [-0.1, -0.33], [0.13, -0.33]);
  pen.line(look.pale, 0.05, [-0.15, -0.21], [0.17, -0.21]);
  pen.ball(look.pale, 0.02, -0.61, 0.065, 0.065, 0, 0.035);
  pen.line(look.ink, 0.02, [0.2, 0.09], [0.42, 0.16]);
};

const sailor: Costume = (pen, color) => {
  const { look } = pen;
  pen.curve(look.ink, 0.04, [-0.2, -0.16], [-0.32, -0.12], [-0.34, 0.0], [-0.42, 0.04]);
  pen.blob(look.pale, [[-0.2, -0.2], [-0.24, -0.34], [0, -0.42], [0.24, -0.34], [0.2, -0.2]], 0.045);
  pen.box(look.pale, -0.24, -0.25, 0.48, 0.12, 0.05, 0.04);
  pen.line(color, 0.028, [-0.2, -0.19], [0.2, -0.19]);
  pen.form(color, (ctx) => {
    ctx.moveTo(-0.24, 0.16);
    ctx.quadraticCurveTo(0, 0.3, 0.2, 0.17);
    ctx.lineTo(0.07, 0.42);
    ctx.lineTo(-0.02, 0.3);
    ctx.closePath();
  }, 0.035);
};

const beanie: Costume = (pen, color, second) => {
  const { look } = pen;
  pen.form(color, (ctx) => {
    ctx.moveTo(-0.26, -0.1);
    ctx.bezierCurveTo(-0.28, -0.48, 0.24, -0.48, 0.24, -0.13);
    ctx.closePath();
  }, 0.045);
  for (const x of [-0.13, -0.02, 0.09]) pen.line(deep(look, color, 0.25), 0.022, [x, -0.19], [x * 0.8, -0.34]);
  pen.box(second, -0.28, -0.18, 0.55, 0.11, 0.05, 0.04);
  pen.ball(second, -0.01, -0.43, 0.085, 0.085, 0, 0.04);
};

const strawHat: Costume = (pen, color, second) => {
  const { look } = pen;
  const straw = light(look, look.gold, 0.5);
  pen.form(straw, (ctx) => ctx.ellipse(0, -0.24, 0.2, 0.18, 0, Math.PI, 0), 0.045);
  pen.ball(straw, 0, -0.17, 0.43, 0.075, -0.05, 0.045);
  pen.curve(color, 0.06, [-0.19, -0.24], [-0.1, -0.21], [0.1, -0.21], [0.19, -0.25]);
  for (let i = 0; i < 5; i++) pen.disc(second, 0.17 + Math.cos((i / 5) * TAU) * 0.05, -0.26 + Math.sin((i / 5) * TAU) * 0.05, 0.035);
  pen.disc(look.gold, 0.17, -0.26, 0.028);
};

const spaceman: Costume = (pen, color) => {
  const { look } = pen;
  const { ctx } = pen;
  ctx.fillStyle = withAlpha(look.pale, 0.24);
  ctx.beginPath();
  ctx.arc(0.06, -0.02, 0.37, 0, TAU);
  ctx.fill();
  pen.arc(look.pale, 0.04, 0.06, -0.02, 0.37, 0, TAU);
  pen.arc(look.pale, 0.045, 0.06, -0.02, 0.28, Math.PI * 1.08, Math.PI * 1.4);
  pen.box(look.metal, -0.22, 0.24, 0.5, 0.1, 0.04, 0.04);
  pen.disc(color, 0.02, 0.29, 0.03);
  pen.line(look.metal, 0.03, [-0.17, -0.3], [-0.26, -0.48]);
  pen.ball(color, -0.26, -0.5, 0.045, 0.045, 0, 0.025);
};

const jester: Costume = (pen, color, second) => {
  const { look } = pen;
  for (const [side, tint] of [[-1, color], [1, second]] as const) {
    pen.form(tint, (ctx) => {
      ctx.moveTo(0, -0.42);
      ctx.bezierCurveTo(side * 0.2, -0.6, side * 0.48, -0.5, side * 0.44, -0.18);
      ctx.bezierCurveTo(side * 0.36, -0.32, side * 0.26, -0.28, side * 0.23, -0.13);
      ctx.lineTo(0, -0.15);
      ctx.closePath();
    }, 0.045);
    pen.ball(look.gold, side * 0.44, -0.16, 0.05, 0.05, 0, 0.03);
  }
  for (let i = 0; i < 5; i++) pen.poly(i % 2 ? color : second, [[-0.24 + i * 0.09, 0.16], [-0.15 + i * 0.09, 0.18], [-0.2 + i * 0.09, 0.33]], 0.025);
};

const flowers: Costume = (pen, color, second) => {
  const { look } = pen;
  pen.curve(deep(look, nearestHue(look.brights, 130), 0.1), 0.05, [-0.24, -0.12], [-0.12, -0.24], [0.12, -0.24], [0.23, -0.12]);
  for (const [i, [x, y]] of ([[-0.2, -0.17], [-0.07, -0.25], [0.08, -0.25], [0.2, -0.16]] as const).entries()) {
    const tint = i % 2 ? second : color;
    for (let k = 0; k < 5; k++) pen.disc(tint, x + Math.cos((k / 5) * TAU) * 0.05, y + Math.sin((k / 5) * TAU) * 0.05, 0.04);
    pen.disc(i % 2 ? look.pale : look.gold, x, y, 0.028);
  }
};

const headphones: Costume = (pen, color, second) => {
  const { look } = pen;
  pen.arc(deep(look, color, 0.7), 0.09, 0, 0, 0.29, Math.PI * 1.05, Math.PI * 1.8);
  pen.arc(color, 0.055, 0, 0, 0.29, Math.PI * 1.05, Math.PI * 1.8);
  pen.box(second, -0.17, -0.1, 0.16, 0.22, 0.07, 0.04);
  pen.flat(light(look, second, 0.5), -0.14, -0.06, 0.04, 0.14, 0.02);
};

const pilot: Costume = (pen, color, second) => {
  const { look } = pen;
  const leather = deep(look, color, 0.36);
  pen.form(leather, (ctx) => {
    ctx.moveTo(-0.18, 0.22);
    ctx.bezierCurveTo(-0.38, -0.12, -0.24, -0.33, 0.02, -0.31);
    ctx.bezierCurveTo(0.16, -0.3, 0.22, -0.2, 0.23, -0.12);
    ctx.lineTo(0.0, -0.1);
    ctx.quadraticCurveTo(-0.1, 0.04, -0.04, 0.2);
    ctx.closePath();
  }, 0.045);
  for (const x of [0.0, 0.17]) {
    pen.ball(look.pale, x, -0.22, 0.09, 0.075, 0, 0.045);
    pen.line(lerpColor(look.blue, look.pale, 0.4), 0.025, [x - 0.03, -0.2], [x + 0.02, -0.25]);
  }
  pen.line(deep(look, second, 0.7), 0.13, [-0.18, 0.24], [0.14, 0.26]);
  pen.line(second, 0.09, [-0.18, 0.24], [0.14, 0.26]);
  pen.curve(deep(look, second, 0.7), 0.12, [-0.16, 0.25], [-0.36, 0.2], [-0.4, 0.32], [-0.6, 0.2]);
  pen.curve(second, 0.08, [-0.16, 0.25], [-0.36, 0.2], [-0.4, 0.32], [-0.6, 0.2]);
};

const showerCap: Costume = (pen, color, second) => {
  const { look } = pen;
  pen.blob(color, [[-0.24, -0.08], [-0.36, -0.28], [-0.14, -0.47], [0.12, -0.45], [0.27, -0.27], [0.21, -0.12]], 0.045);
  for (const [x, y] of [[-0.18, -0.26], [0, -0.35], [0.12, -0.22], [-0.05, -0.2]]) pen.disc(second, x, y, 0.035);
  for (let i = 0; i < 7; i++) pen.ball(look.pale, -0.25 + i * 0.08, -0.08 - Math.sin((i / 6) * Math.PI) * 0.05, 0.045, 0.045, 0, 0.025);
};

const hero: Costume = (pen, color) => {
  const { look } = pen;
  pen.form(color, (ctx) => {
    ctx.moveTo(-0.25, -0.02);
    ctx.quadraticCurveTo(0.0, -0.16, 0.25, -0.08);
    ctx.quadraticCurveTo(0.24, 0.06, 0.1, 0.06);
    ctx.quadraticCurveTo(-0.06, 0.02, -0.25, 0.07);
    ctx.closePath();
  }, 0.035);
  pen.disc(look.pale, 0.11, -0.03, 0.05, 0.045);
  pen.disc(look.ink, 0.12, -0.03, 0.026, 0.035);
  pen.poly(color, [[-0.24, 0.02], [-0.42, -0.06], [-0.4, 0.1]], 0.03);
};

const COSTUMES: readonly Costume[] = [
  captain, pirate, queen, diver, chef, wizard, cowboy, gentleman, knight, sailor, party, spaceman, pilot,
  strawHat, jester, beanie, flowers, headphones, showerCap, hero,
];

// ── The fleet. Things float at (0, 0) and look right. ───────────────────────

const HEAD: Dot = [0.17, -0.67];

/** Everything above the water; the ring in front of it is drawn later. */
function drawDuck(pen: Pen, body: string, costume: Costume | undefined, color: string, second: string) {
  const { ctx, look, pixel } = pen;
  const shade = deep(look, body, 0.22);
  const shine = light(look, body, 0.8);
  const beak = body === look.red ? look.gold : contrastRatio(look.red, body) < 1.25 ? look.gold : lerpColor(look.red, look.gold, 0.35);
  const rim = 0.05;
  if (costume === hero) {
    pen.form(color, (c) => {
      c.moveTo(0.1, -0.45);
      c.bezierCurveTo(-0.3, -0.62, -0.7, -0.72, -0.86, -0.5);
      c.bezierCurveTo(-0.7, -0.44, -0.72, -0.3, -0.62, -0.18);
      c.lineTo(0.0, -0.2);
      c.closePath();
    }, rim);
  }
  const hull = (c: Ctx) => {
    c.moveTo(0.42, -0.2);
    c.bezierCurveTo(0.48, -0.42, 0.32, -0.5, 0.14, -0.5);
    c.bezierCurveTo(-0.08, -0.46, -0.2, -0.36, -0.34, -0.4);
    c.bezierCurveTo(-0.42, -0.42, -0.46, -0.56, -0.56, -0.56);
    c.bezierCurveTo(-0.64, -0.54, -0.62, -0.1, -0.44, 0.08);
    c.bezierCurveTo(-0.2, 0.24, 0.28, 0.22, 0.42, -0.2);
  };
  pen.form(body, hull, rim);
  if (pixel > 26) {
    ctx.save();
    ctx.beginPath();
    hull(ctx);
    ctx.clip();
    ctx.fillStyle = shade;
    ctx.beginPath();
    ctx.moveTo(-0.7, -0.22);
    ctx.bezierCurveTo(-0.3, 0.12, 0.24, 0.06, 0.5, -0.3);
    ctx.lineTo(0.6, 0.3);
    ctx.lineTo(-0.7, 0.3);
    ctx.fill();
    ctx.restore();
    // Wing
    pen.form(light(look, body, 0.14), (c) => {
      c.moveTo(0.08, -0.32);
      c.bezierCurveTo(0.02, -0.08, -0.26, -0.06, -0.42, -0.3);
      c.bezierCurveTo(-0.3, -0.27, -0.24, -0.34, -0.16, -0.37);
      c.bezierCurveTo(-0.06, -0.41, 0.04, -0.4, 0.08, -0.32);
    }, rim * 0.7);
    pen.line(shine, 0.035, [0.31, -0.33], [0.29, -0.4]);
    pen.disc(shine, -0.5, -0.43, 0.025, 0.055, -0.2);
  }
  ctx.save();
  ctx.translate(...HEAD);
  // Open beak
  pen.form(deep(look, beak, 0.24), (c) => {
    c.moveTo(0.16, 0.05);
    c.quadraticCurveTo(0.32, 0.17, 0.42, 0.1);
    c.lineTo(0.22, 0.02);
    c.closePath();
  }, rim * 0.8);
  pen.ball(body, 0, 0, 0.255, 0.245, 0, rim);
  if (pixel > 26) {
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(0, 0, 0.255, 0.245, 0, 0, TAU);
    ctx.clip();
    ctx.fillStyle = shade;
    ctx.beginPath();
    ctx.rect(-0.4, -0.4, 0.8, 0.8);
    ctx.ellipse(-0.01, -0.06, 0.28, 0.25, 0, 0, TAU);
    ctx.fill('evenodd');
    ctx.restore();
  }
  pen.form(beak, (c) => {
    c.moveTo(0.18, -0.06);
    c.quadraticCurveTo(0.3, -0.05, 0.44, 0.02);
    c.quadraticCurveTo(0.46, 0.08, 0.38, 0.085);
    c.quadraticCurveTo(0.26, 0.1, 0.16, 0.05);
    c.closePath();
  }, rim * 0.8);
  pen.disc(look.pale, 0.105, -0.045, 0.062, 0.07);
  pen.disc(look.ink, 0.12, -0.04, 0.043, 0.052);
  if (pixel > 26) {
    pen.disc(look.pale, 0.134, -0.06, 0.015);
    pen.disc(shine, -0.1, -0.13, 0.05, 0.035, -0.7);
  }
  if (costume && pixel > 14) costume(pen, color, second);
  ctx.restore();
}

function drawPaperBoat(pen: Pen, color: string, second: string) {
  const { look } = pen;
  const paper = lerpColor(look.pale, color, 0.12);
  pen.poly(deep(look, paper, 0.14), [[-0.02, -0.24], [0.0, -0.86], [0.3, -0.24]], 0.045);
  pen.poly(paper, [[-0.32, -0.24], [0.0, -0.86], [0.04, -0.24]], 0.045);
  pen.poly(paper, [[-0.68, -0.4], [-0.3, -0.24], [0.3, -0.24], [0.68, -0.4], [0.4, 0.16], [-0.4, 0.16]], 0.045);
  pen.facet(deep(look, paper, 0.16), [0.04, -0.24], [0.3, -0.24], [0.66, -0.39], [0.4, 0.16], [0.1, 0.16]);
  pen.line(color, 0.06, [-0.52, -0.2], [0.52, -0.2]);
  pen.line(look.ink, 0.03, [0.0, -0.84], [0.0, -1.12]);
  pen.poly(second, [[0.01, -1.12], [0.26, -1.03], [0.01, -0.95]], 0.03);
}

/** A bar of soap as an island with a nail brush for a palm grove and one small duck on the beach. */
function drawSoapIsland(pen: Pen, color: string, second: string, duck: string) {
  const { ctx, look } = pen;
  const soap = light(look, color, 0.35);
  pen.box(soap, -0.85, -0.42, 1.7, 0.6, 0.26, 0.05);
  pen.flat(light(look, soap, 0.55), -0.72, -0.36, 1.44, 0.17, 0.085);
  pen.flat(deep(look, soap, 0.18), -0.5, -0.12, 0.9, 0.09, 0.045);
  // Palm
  pen.curve(deep(look, look.gold, 0.7), 0.12, [-0.42, -0.36], [-0.4, -0.6], [-0.46, -0.76], [-0.34, -0.98]);
  pen.curve(deep(look, look.gold, 0.25), 0.075, [-0.42, -0.36], [-0.4, -0.6], [-0.46, -0.76], [-0.34, -0.98]);
  const leaf = nearestHue(look.brights, 130);
  for (const [dx, dy] of [[-0.42, 0.12], [-0.3, -0.2], [0.02, -0.32], [0.34, -0.14], [0.4, 0.16]]) {
    pen.form(leaf, (c) => {
      c.moveTo(-0.34, -0.98);
      c.quadraticCurveTo(-0.34 + dx * 0.6, -0.98 + dy * 0.4 - 0.18, -0.34 + dx, -0.98 + dy);
      c.quadraticCurveTo(-0.34 + dx * 0.5, -0.98 + dy * 0.5 - 0.02, -0.34, -0.98);
    }, 0.04);
  }
  ctx.save();
  ctx.translate(0.3, -0.38);
  ctx.scale(0.5, 0.5);
  drawDuck(new Pen(ctx, look, pen.pixel * 0.5), duck, strawHat, second, color);
  ctx.restore();
}

/** Tap on the wall. The water leaves at (0, 0) and the pipe comes from the right. */
function drawTap(pen: Pen, color: string) {
  const { look } = pen;
  const { metal } = look;
  const pipe = (width: number, tint: string) => {
    const { ctx } = pen;
    ctx.strokeStyle = tint;
    ctx.lineWidth = width;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -0.16);
    ctx.bezierCurveTo(0, -0.5, 0.2, -0.55, 0.45, -0.52);
    ctx.lineTo(0.95, -0.52);
    ctx.stroke();
  };
  pen.box(metal, 0.86, -0.82, 0.16, 0.6, 0.05, 0.045);
  pipe(0.335, deep(look, metal, 0.75));
  pipe(0.25, metal);
  pen.curve(look.pale, 0.05, [-0.06, -0.12], [-0.06, -0.48], [0.18, -0.62], [0.45, -0.59]);
  pen.line(look.pale, 0.05, [0.45, -0.59], [0.8, -0.59]);
  pen.box(metal, -0.18, -0.1, 0.36, 0.12, 0.04, 0.045);
  pen.box(metal, 0.44, -0.84, 0.17, 0.24, 0.03, 0.04);
  for (const x of [0.3, 0.75]) pen.ball(color, x, -0.9, 0.1, 0.1, 0, 0.04);
  pen.box(color, 0.3, -0.96, 0.45, 0.12, 0.05, 0.04);
  pen.ball(look.pale, 0.525, -0.94, 0.08, 0.06, 0, 0.035);
}

// scheme-mode: semantic — water from the bluest colour, ducks mostly from the yellowest, tiles from the background
export const rubberDuckArmada: PatternGenerator = {
  name: 'rubber-duck-armada',
  displayName: 'Rubber Duck Armada',
  description:
    'A fleet of glossy rubber ducks sails over foaming bath waves, dressed as captains, pirates, divers, queens, wizards and chefs, between paper boats, soap islands and bubbles, while a bathroom tap pours like a waterfall. Bath toys, funny, summer.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const duckSize = getParam(options, paramDefs, 'duckSize');
    const costumes = getParam(options, paramDefs, 'costumes');
    const foam = getParam(options, paramDefs, 'foam');
    const granularity = getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
    const single = strong.length === 0 || (strong.length === 1 && fgColors.length === 1);
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const brights = single ? [0.3, 0.7, 0.5].map((by) => lerpColor(ink, pale, by)) : strong;
    const warm = hasWarmth(fgColors) && !single;
    const blue = single ? brights[0] : nearestHue(brights, 210);
    const dry = withoutColor(brights, blue);
    const look: Look = {
      bg,
      ink,
      pale,
      gold: single ? brights[1] : nearestHue(dry, 46),
      red: single ? brights[2] : nearestHue(dry, 10),
      blue,
      metal: lerpColor(ink, pale, 0.72),
      brights,
    };
    const yellow = single ? lerpColor(ink, pale, 0.86) : warm ? lerpColor(look.gold, pale, night ? 0.1 : 0.06) : light(look, look.gold, 0.2);
    const place = forkPlaces(rand);
    const [firstCostume, firstColour, tapAt, tapFlip, firstSwell, tileRoll] = rolls(place(0), 6);

    const { width: W, height: H } = enterVisibleFrame(ctx, options);
    // Ducks shrink more slowly than the slider grows, so a big fleet stays a fleet and not a texture.
    const unit = Math.min(W, H) / granularity ** 0.72;
    const [spillX, spillY] = [(options.width - W) / 2, (options.height - H) / 2];
    ctx.scale(unit, unit);
    const [width, height] = [W / unit, H / unit];
    const [left, right, bottom] = [-spillX / unit, (W + spillX) / unit, (H + spillY) / unit];
    const horizon = Math.min(height * 0.27, 0.42);
    const boxed = (x: number, y: number, size: number, turn: number, mirror: boolean, draw: (pen: Pen) => void) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(mirror ? -size : size, size);
      draw(new Pen(ctx, look, size * unit));
      ctx.restore();
    };

    // ── Tiled wall
    const wallDye = contrastingColor(bg, [pick(dry, tileRoll), ink], 1.4);
    const tile = 0.115;
    const wall = lerpColor(bg, wallDye, night ? 0.16 : 0.13);
    ctx.fillStyle = lerpColor(wall, night ? ink : pale, night ? 0.4 : 0.6);
    ctx.fillRect(left, -spillY / unit, right - left, horizon + spillY / unit + 0.1);
    for (let j = 0; horizon - (j + 1) * tile > -spillY / unit - tile; j++) {
      for (let i = Math.floor((left - width / 2) / tile) - 1; i * tile + width / 2 < right; i++) {
        const [roll] = rolls(place(1, i, j), 1);
        const [x, y] = [width / 2 + (i + (j % 2) * 0.5) * tile, horizon - (j + 1) * tile];
        ctx.fillStyle = j === 1 ? lerpColor(bg, i % 2 ? blue : wallDye, night ? 0.42 : 0.4) : lerpColor(wall, roll < 0.5 ? wallDye : pale, roll * 0.14);
        ctx.beginPath();
        ctx.roundRect(x + 0.004, y + 0.004, tile - 0.008, tile - 0.008, 0.012);
        ctx.fill();
      }
    }

    // ── Rows of waves, planned from the front row up, so a row keeps its fleet when more rows fit behind it
    const nearOf = (y: number) => Math.max(0, Math.min(1, (y - horizon) / Math.max(0.2, height - horizon)));
    const sizeAt = (near: number) => mix(0.3, 1, near) * DUCK * duckSize;
    const rowsAt: { y: number; near: number }[] = [];
    for (let y = height * 1.0 - 0.1; y > horizon - 0.02; y -= mix(0.085, 0.235, nearOf(y))) rowsAt.push({ y, near: nearOf(y) });
    rowsAt.reverse();
    const count = rowsAt.length;
    const water = (near: number, row: number) => {
      const base = night ? lerpColor(ink, blue, mix(0.34, 0.68, near)) : lerpColor(bg, single ? ink : blue, mix(0.42, 0.82, near));
      return lerpColor(base, row % 2 ? pale : ink, 0.07);
    };
    ctx.fillStyle = water(0, 0);
    ctx.fillRect(left, horizon, right - left, bottom - horizon);

    // Taps pour on one of the rows in the back
    const pour = count - Math.max(2, Math.round(count * 0.66));
    const tapGap = 1.9;
    const taps: number[] = [];
    const tapSize = Math.min(0.24, horizon * 0.86);
    for (let k = -Math.ceil(width / tapGap); k <= Math.ceil(width / tapGap); k++) {
      const x = width / 2 + (k + (tapAt - 0.5) * 0.7) * tapGap;
      if (x > left - 0.4 && x < right + 0.4) taps.push(x);
    }
    const [tapY, mirror] = [horizon * 0.9, tapFlip < 0.5];

    const white = lerpColor(pale, blue, 0.06);
    for (const [index, { y: base, near }] of rowsAt.entries()) {
      const row = count - index;
      const own = rolls(place(2, row), 6);
      const size = sizeAt(near);
      const long = mix(0.3, 0.72, near) * (0.85 + own[0] * 0.3);
      const high = mix(0.022, 0.07, near) * (0.7 + own[1] * 0.6);
      const phase = own[2] + firstSwell;
      /** Crests are sharper than the troughs between them. */
      const crest = (x: number) => {
        const t = Math.abs(Math.sin(((x - width / 2) / long + phase) * Math.PI));
        const u = Math.sin((x - width / 2) / long / 1.7 + own[3] * TAU);
        return base - high * (1 - t ** 0.75) * (1 + 0.35 * u) - high * 0.3 * u;
      };
      const color = water(near, row);
      const step = Math.max(0.012, 2.5 / unit);
      const edge: Dot[] = [];
      for (let i = Math.floor((left - width / 2) / step) - 1; width / 2 + i * step < right + step; i++) edge.push([width / 2 + i * step, crest(width / 2 + i * step)]);
      const fillBelow = (tint: string, drop: number) => {
        ctx.fillStyle = tint;
        ctx.beginPath();
        ctx.moveTo(left - step, bottom);
        for (const [x, y] of edge) ctx.lineTo(x, y + drop);
        ctx.lineTo(right + step, bottom);
        ctx.fill();
      };
      const thick = mix(0.008, 0.026, near) * (0.5 + foam);
      fillBelow(deep(look, color, 0.42), -Math.max(0.004, 1.2 / unit));
      fillBelow(white, 0);
      // Lower edge of the foam hangs in lobes, longer near the crests.
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(left - step, bottom);
      const lobe = mix(0.028, 0.075, near);
      for (const [x, y] of edge) {
        const lift = Math.max(0, base - y) / (high * 1.5);
        const wave = Math.abs(Math.sin(((x - width / 2) / lobe + own[4]) * Math.PI)) ** 0.6;
        ctx.lineTo(x, y + thick * (0.5 + lift * 1.6) * (0.35 + wave));
      }
      ctx.lineTo(right + step, bottom);
      ctx.fill();
      // Long light strokes on the back of the wave
      ctx.strokeStyle = lerpColor(color, pale, 0.3);
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(mix(0.003, 0.008, near), 1 / unit);
      ctx.beginPath();
      const dash = long * 0.5;
      for (let i = Math.floor((left - width / 2) / dash) - 1; width / 2 + i * dash < right; i++) {
        const [a, b, c, d] = rolls(place(3, row, i), 4);
        const [x, y] = [width / 2 + (i + a) * dash, base + thick * 2.2 + mix(0.02, 0.11, near) * (0.3 + b)];
        const run = dash * (0.25 + c * 0.45);
        if (d > 0.75) continue;
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + run / 2, y - run * 0.12, x + run, y);
      }
      ctx.stroke();

      if (index === pour) {
        for (const x of taps) {
          const [w, top] = [tapSize * 0.27, tapY];
          const foot = base + mix(0.03, 0.09, near);
          ctx.fillStyle = lerpColor(blue, pale, 0.55);
          ctx.beginPath();
          ctx.moveTo(x - w / 2, top);
          ctx.quadraticCurveTo(x - w * 0.42, mix(top, foot, 0.5), x - w * 0.75, foot);
          ctx.lineTo(x + w * 0.75, foot);
          ctx.quadraticCurveTo(x + w * 0.42, mix(top, foot, 0.5), x + w / 2, top);
          ctx.fill();
          ctx.strokeStyle = white;
          ctx.lineWidth = w * 0.13;
          ctx.beginPath();
          for (const [dx, from, to] of [[-0.24, 0.05, 0.6], [0.02, 0.2, 0.9], [0.26, 0, 0.45]]) {
            ctx.moveTo(x + dx * w, mix(top, foot, from));
            ctx.lineTo(x + dx * w * 1.15, mix(top, foot, to));
          }
          ctx.stroke();
          for (const [tint, drop, grow] of [[lerpColor(blue, pale, 0.45), 0.014, 1.12], [white, 0, 1]] as const) {
            ctx.fillStyle = tint;
            ctx.beginPath();
            for (let i = 0; i < 9; i++) {
              const [a, b] = rolls(place(4, i), 2);
              const px = x + (i / 8 - 0.5) * w * 3.6;
              const r = w * (0.3 + a * 0.28) * grow * (0.6 + foam * 0.6);
              ctx.moveTo(px + r, foot + b * 0.012 + drop);
              ctx.arc(px, foot + b * 0.012 + drop, r, 0, TAU);
            }
            ctx.fill();
          }
          boxed(x, tapY, tapSize, 0, mirror, (pen) => drawTap(pen, look.red));
        }
      }

      // ── The fleet on this wave
      const pitch = size * 1.5;
      const shift = own[5];
      for (let i = Math.floor((left - width / 2) / pitch - shift) - 1; width / 2 + (i + shift) * pitch < right + pitch; i++) {
        const [dx, dy, grow, kindRoll, bodyRoll, dress, tint, face, fizz] = rolls(place(5, row, i), 9);
        const x = width / 2 + (i + shift + (dx - 0.5) * 0.24) * pitch;
        if (index >= pour - 1 && index <= pour && taps.some((tap) => Math.abs(tap - x) < tapSize * 0.8)) continue;
        const s = size * (0.8 + grow * 0.32);
        const y = crest(x) + mix(0.035, 0.1, near) + (dy - 0.5) * 0.02;
        const tilt = Math.atan2(crest(x + 0.03) - crest(x - 0.03), 0.06) * 0.55;
        const color2 = pick(dry, tint);
        const second = pick(withoutColor(dry, color2), fizz);
        const special = mod(i * 3 + row * 4 + Math.floor(firstColour * 11), 11);
        const boat = special === 0;
        const island = special === 6 && near > 0.12;
        const ry = s * 0.13;
        const rx = s * (island ? 0.98 : boat ? 0.52 : 0.56);
        const dark = lerpColor(color, ink, 0.35);
        // Shade and ring behind
        ctx.fillStyle = dark;
        ctx.beginPath();
        ctx.ellipse(x, y, rx * 1.02, ry, 0, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = white;
        ctx.lineWidth = Math.max(s * 0.035, 1 / unit);
        ctx.beginPath();
        ctx.ellipse(x, y, rx * 1.12, ry * 1.25, 0, 0, TAU);
        ctx.stroke();
        // Only what is above the water line shows.
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(x - rx * 2.4, y);
        ctx.lineTo(x - rx, y);
        ctx.ellipse(x, y, rx, ry, 0, Math.PI, 0, true);
        ctx.lineTo(x + rx * 2.4, y);
        ctx.lineTo(x + rx * 2.4, y - s * 2.4);
        ctx.lineTo(x - rx * 2.4, y - s * 2.4);
        ctx.clip();
        const fleetWay = mod(row, 5) === 3 ? face < 0.75 : face < 0.16;
        const body = bodyRoll < 0.72 ? yellow : bodyRoll < 0.86 ? light(look, color2, 0.12) : lerpColor(pale, look.gold, 0.12);
        const dressed = dress < costumes;
        const costume = COSTUMES[mod(Math.floor(firstCostume * COSTUMES.length) + i * 7 + row * 3 + Math.floor(kindRoll * 2), COSTUMES.length)];
        boxed(x, y, s, tilt, fleetWay, (pen) => {
          if (boat) drawPaperBoat(pen, color2, second);
          else if (island) drawSoapIsland(pen, look.red === color2 ? second : color2, second, yellow);
          else drawDuck(pen, body, dressed ? costume : undefined, color2 === body ? second : color2, second);
        });
        ctx.restore();
        // Ring in front
        ctx.strokeStyle = white;
        ctx.lineWidth = Math.max(s * 0.045, 1.2 / unit);
        ctx.beginPath();
        ctx.ellipse(x, y, rx * 1.04, ry * 1.1, 0, 0.06 * Math.PI, 0.94 * Math.PI);
        ctx.stroke();
        if (island || fizz < foam * 0.5) {
          ctx.fillStyle = white;
          ctx.beginPath();
          for (let k = 0; k < 6; k++) {
            const a = Math.PI * (0.12 + k * 0.13 + dx * 0.1);
            const r = s * (0.035 + mod(k * 0.37 + fizz, 1) * 0.06);
            const [px, py] = [x + Math.cos(a) * rx * 1.08, y + Math.sin(a) * ry * 1.2];
            ctx.moveTo(px + r, py);
            ctx.arc(px, py, r, 0, TAU);
          }
          ctx.fill();
        }
      }
    }

    // ── Bubbles over everything
    const cell = 0.34;
    for (let j = Math.floor(-spillY / unit / cell); j * cell < bottom; j++) {
      for (let i = Math.floor((left - width / 2) / cell) - 1; width / 2 + i * cell < right; i++) {
        const [a, b, c, chance] = rolls(place(6, i, j), 4);
        if (chance > 0.18 + foam * 0.3) continue;
        const r = 0.011 + c * c * 0.034;
        const [x, y] = [width / 2 + (i + a) * cell, (j + b) * cell];
        if (r * unit < 2.5) continue;
        ctx.fillStyle = withAlpha(pale, 0.2);
        ctx.strokeStyle = withAlpha(night ? pale : lerpColor(pale, blue, y < horizon ? 0.5 : 0.1), 0.85);
        ctx.lineWidth = Math.max(0.0035, 1 / unit);
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.fill();
        ctx.stroke();
        ctx.strokeStyle = pale;
        ctx.lineWidth = r * 0.2;
        ctx.beginPath();
        ctx.arc(x, y, r * 0.62, Math.PI * 1.08, Math.PI * 1.42);
        ctx.stroke();
      }
    }
    ctx.restore();
  },
};
