import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cordWidth', label: 'Cord Width', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tangle', label: 'Tangle (loose to hopeless)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'devices', label: 'Devices per Tangle', min: 2, max: 5, step: 1, defaultValue: 4 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Distance between two tangles, in shares of the canvas's short side. */
const PITCH = 0.93;
const ROW = 0.8;
/** Devices and plugs lie on this circle round their tangle. */
const RING = 0.352;
const DEVICE = 0.1;
const CORD = 0.0165;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mod = (value: number, by: number) => ((value % by) + by) % by;

interface Look {
  bg: string;
  ink: string;
  pale: string;
  metal: string;
  gold: string;
  fur: string;
  blush: string;
  brights: string[];
  /** Pixels per unit */
  unit: number;
}

const tone = (look: Look, color: string, mix: number) => (mix < 0 ? lerpColor(color, look.ink, -mix) : lerpColor(color, look.pale, mix));

// ── Shapes ──────────────────────────────────────────────────────────────────

/** A pen for things drawn in a box from -1 to 1. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
  ) {}
  /** A filled shape with a dark rim round it. */
  form(color: string, trace: (ctx: Ctx) => void, rim = 0.07) {
    const { ctx, look, pixel } = this;
    ctx.beginPath();
    trace(ctx);
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(rim, 1.2 / pixel);
    ctx.strokeStyle = tone(look, color, -0.72);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fill();
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[], rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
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
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  arc(color: string, width: number, x: number, y: number, r: number, from: number, to: number) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = width;
    this.ctx.lineCap = 'round';
    this.ctx.beginPath();
    this.ctx.arc(x, y, r, from, to);
    this.ctx.stroke();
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
  blob(color: string, points: readonly Dot[], rim?: number) {
    const n = points.length;
    this.form(
      color,
      (ctx) => {
        ctx.moveTo(...points[0]);
        for (let i = 0; i < n; i++) {
          const [a, b, c, d] = [points[(i + n - 1) % n], points[i], points[(i + 1) % n], points[(i + 2) % n]];
          ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
        }
        ctx.closePath();
      },
      rim,
    );
  }
}

// ── Devices ─────────────────────────────────────────────────────────────────

interface Device {
  /** Where the cord leaves; it always leaves downwards. */
  port: Dot;
  draw: (pen: Pen, color: string, second: string, roll: number) => void;
}

const headphones: Device = {
  port: [-0.62, 0.66],
  draw(pen, color, second, roll) {
    const { look } = pen;
    pen.arc(tone(look, color, -0.72), 0.36, 0, -0.02, 0.72, Math.PI * 0.98, Math.PI * 2.02);
    pen.arc(color, 0.24, 0, -0.02, 0.72, Math.PI * 0.98, Math.PI * 2.02);
    pen.arc(tone(look, color, 0.5), 0.07, 0, -0.02, 0.77, Math.PI * 1.12, Math.PI * 1.55);
    pen.arc(tone(look, second, -0.1), 0.1, 0, -0.02, 0.58, Math.PI * 1.2, Math.PI * 1.8);
    for (const side of [-1, 1]) {
      pen.box(tone(look, second, -0.3), side * 0.52 - 0.13, -0.02, 0.26, 0.62, 0.12);
      pen.box(color, side * 0.74 - 0.2, -0.08, 0.4, 0.74, 0.18);
      pen.flat(tone(look, color, 0.45), side * 0.74 - 0.13, 0.0, 0.08, 0.46, 0.04);
      pen.ball(second, side * 0.76, 0.3, 0.11, 0.19, 0, 0.05);
    }
    if (roll < 0.4) {
      // A headset with a microphone on a stalk
      pen.curve(tone(look, second, -0.6), 0.1, [0.74, 0.56], [0.7, 0.95], [0.4, 0.98], [0.12, 0.86]);
      pen.ball(tone(look, second, -0.35), 0.08, 0.84, 0.13, 0.1);
    }
  },
};

const earbuds: Device = {
  port: [0, 0.74],
  draw(pen, color, second) {
    const { look } = pen;
    for (const side of [-1, 1]) {
      const [x, y] = [side * 0.52, side < 0 ? -0.55 : -0.42];
      pen.curve(tone(look, color, -0.72), 0.16, [x, y + 0.4], [x, y + 0.85], [0, 0.0], [0, 0.6]);
      pen.curve(color, 0.09, [x, y + 0.4], [x, y + 0.85], [0, 0.0], [0, 0.6]);
      pen.box(color, x - 0.1, y - 0.02, 0.2, 0.5, 0.1);
      pen.ball(tone(look, look.metal, 0.3), x - side * 0.27, y - 0.1, 0.13, 0.2, side * 0.25);
      pen.ball(color, x, y - 0.06, 0.27, 0.3, side * 0.3);
      pen.disc(tone(look, color, 0.55), x - 0.09, y - 0.16, 0.09, 0.06, -0.5);
      pen.disc(second, x, y - 0.03, 0.1);
    }
    pen.box(second, -0.12, 0.5, 0.24, 0.26, 0.08);
  },
};

const microphone: Device = {
  port: [0, 0.92],
  draw(pen, color, second) {
    const { ctx, look } = pen;
    pen.form(color, (c) => {
      c.moveTo(-0.3, -0.25);
      c.lineTo(0.3, -0.25);
      c.lineTo(0.19, 0.86);
      c.quadraticCurveTo(0, 0.98, -0.19, 0.86);
      c.closePath();
    });
    pen.flat(tone(look, color, 0.45), -0.17, -0.12, 0.09, 0.8, 0.04);
    pen.box(second, -0.07, 0.05, 0.14, 0.26, 0.05, 0.05);
    const mesh = look.metal;
    pen.ball(mesh, 0, -0.55, 0.42);
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, -0.55, 0.42, 0, TAU);
    ctx.clip();
    if (pen.pixel > 26) {
      for (let i = -4; i <= 4; i++) {
        pen.line(tone(look, mesh, -0.36), 0.03, [i * 0.13 - 0.4, -1.0], [i * 0.13 + 0.4, -0.1]);
        pen.line(tone(look, mesh, -0.36), 0.03, [i * 0.13 + 0.4, -1.0], [i * 0.13 - 0.4, -0.1]);
      }
    }
    ctx.restore();
    pen.disc(withAlpha(look.pale, 0.75), -0.16, -0.7, 0.12, 0.08, -0.6);
    pen.box(tone(look, second, -0.2), -0.36, -0.29, 0.72, 0.15, 0.06);
  },
};

const player: Device = {
  port: [0, 0.92],
  draw(pen, color, second, roll) {
    const { look } = pen;
    pen.box(color, -0.54, -0.92, 1.08, 1.8, 0.2);
    pen.flat(tone(look, color, 0.4), -0.46, -0.84, 0.1, 1.6, 0.05);
    pen.box(tone(look, look.ink, 0.06), -0.38, -0.76, 0.76, 0.66, 0.06, 0.05);
    // The screen shows how loud it is
    for (let i = 0; i < 6; i++) {
      const h = 0.1 + mod(i * 0.37 + roll * 3, 1) * 0.36;
      pen.flat(contrastingColor(look.ink, [i % 2 ? second : look.gold, look.pale], 1.6), -0.31 + i * 0.107, -0.18 - h, 0.075, h, 0.02);
    }
    // A volume slider and three round keys
    pen.flat(tone(look, color, -0.35), -0.34, 0.12, 0.68, 0.07, 0.035);
    pen.ball(look.pale, -0.2 + mod(roll * 7, 1) * 0.4, 0.155, 0.09, 0.09, 0, 0.04);
    for (const side of [-1, 1]) pen.ball(tone(look, look.pale, -0.06), side * 0.33, 0.56, 0.12, 0.12, 0, 0.04);
    pen.ball(contrastingColor(color, [second, look.gold, look.pale], 1.6), 0, 0.54, 0.18, 0.18, 0, 0.05);
    if (pen.pixel > 30) pen.form(look.ink, (c) => {
      c.moveTo(-0.055, 0.45);
      c.lineTo(0.095, 0.54);
      c.lineTo(-0.055, 0.63);
      c.closePath();
    }, 0);
  },
};

const gamepad: Device = {
  port: [0, 0.52],
  draw(pen, color, second) {
    const { look } = pen;
    // It lies on its head, with the cord towards the tangle.
    pen.blob(color, [[-0.62, 0.42], [0, 0.34], [0.62, 0.42], [0.94, 0.02], [0.98, -0.56], [0.72, -0.72], [0.4, -0.3], [0, -0.24], [-0.4, -0.3], [-0.72, -0.72], [-0.98, -0.56], [-0.94, 0.02]]);
    pen.box(tone(look, color, -0.3), -0.14, 0.3, 0.28, 0.2, 0.05);
    pen.disc(tone(look, color, 0.42), -0.72, -0.4, 0.09, 0.22, 0.25);
    const dark = tone(look, look.ink, 0.08);
    pen.flat(dark, 0.36, 0.0, 0.42, 0.15, 0.04);
    pen.flat(dark, 0.495, -0.135, 0.15, 0.42, 0.04);
    for (const [i, [x, y]] of ([[-0.57, 0.24], [-0.57, -0.08], [-0.41, 0.08], [-0.73, 0.08]] as const).entries()) pen.ball(i % 2 ? second : look.gold, x, y, 0.075, 0.075, 0, 0.04);
    for (const side of [-1, 1]) {
      pen.ball(dark, side * 0.2, -0.06, 0.14);
      pen.disc(tone(look, dark, 0.35), side * 0.2 - 0.03, -0.09, 0.07);
    }
  },
};

const loudspeaker: Device = {
  port: [0, 0.94],
  draw(pen, color, second) {
    const { look } = pen;
    pen.box(color, -0.68, -0.92, 1.36, 1.82, 0.14);
    pen.flat(tone(look, color, 0.42), -0.58, -0.83, 0.1, 1.62, 0.05);
    for (const [y, r] of [[0.28, 0.46], [-0.52, 0.25]] as const) {
      pen.ball(tone(look, look.ink, 0.1), 0.02, y, r);
      pen.ball(second, 0.02, y, r * 0.72, r * 0.72, 0, 0.03);
      pen.disc(tone(look, second, -0.4), 0.02, y, r * 0.34);
      pen.arc(tone(look, second, 0.6), r * 0.1, 0.02, y, r * 0.55, Math.PI * 1.05, Math.PI * 1.5);
    }
  },
};

const pointer: Device = {
  port: [0, 0.86],
  draw(pen, color, second) {
    const { look } = pen;
    pen.box(color, -0.5, -0.82, 1, 1.62, [0.5, 0.5, 0.4, 0.4]);
    pen.flat(tone(look, color, 0.42), -0.4, -0.5, 0.1, 0.8, 0.05);
    pen.curve(tone(look, color, -0.55), 0.05, [-0.5, 0.05], [-0.2, -0.08], [0.2, -0.08], [0.5, 0.05]);
    pen.line(tone(look, color, -0.55), 0.05, [0, -0.04], [0, 0.78]);
    pen.box(second, -0.08, 0.2, 0.16, 0.34, 0.08, 0.05);
  },
};

const phone: Device = {
  port: [0, 0.96],
  draw(pen, color, second, roll) {
    const { ctx, look } = pen;
    pen.box(color, -0.5, -0.96, 1, 1.9, 0.16);
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(-0.41, -0.86, 0.82, 1.68, 0.08);
    ctx.clip();
    pen.flat(tone(look, second, 0.35), -0.5, -0.9, 1, 1.8);
    pen.disc(look.gold, 0.12, -0.42, 0.17);
    pen.disc(second, -0.3, 0.75, 0.62, 0.66);
    pen.disc(tone(look, second, -0.3), 0.4, 0.85, 0.5, 0.5);
    // A battery that is nearly empty
    pen.flat(look.pale, -0.22, -0.1, 0.44, 0.24, 0.04);
    pen.flat(look.pale, 0.22, -0.03, 0.05, 0.1, 0.02);
    pen.flat(tone(look, look.ink, 0.1), -0.18, -0.06, 0.05 + roll * 0.09, 0.16, 0.02);
    ctx.restore();
    pen.flat(look.pale, -0.3, -0.78, 0.07, 0.9, 0.03);
  },
};

const DEVICES: readonly Device[] = [headphones, player, earbuds, gamepad, microphone, headphones, loudspeaker, phone, earbuds, pointer];

/** What sits at the other end of a cord. The cord leaves downwards at (0, 1). */
type Plug = (pen: Pen, color: string) => void;

const sleeve = (pen: Pen, color: string) => {
  pen.box(tone(pen.look, color, -0.18), -0.14, 0.66, 0.28, 0.34, 0.08);
  if (pen.pixel > 18) for (const y of [0.76, 0.87]) pen.line(tone(pen.look, color, -0.6), 0.04, [-0.12, y], [0.12, y]);
};
const jack: Plug = (pen, color) => {
  const { look } = pen;
  sleeve(pen, color);
  pen.form(look.gold, (c) => {
    c.moveTo(-0.13, 0.05);
    c.lineTo(-0.13, -0.66);
    c.quadraticCurveTo(-0.17, -0.78, 0, -1);
    c.quadraticCurveTo(0.17, -0.78, 0.13, -0.66);
    c.lineTo(0.13, 0.05);
    c.closePath();
  });
  pen.flat(tone(look, look.gold, 0.6), -0.08, -0.72, 0.06, 0.72, 0.03);
  for (const y of [-0.62, -0.38]) pen.flat(tone(look, look.ink, 0.05), -0.14, y, 0.28, 0.06);
  pen.box(color, -0.25, -0.02, 0.5, 0.74, 0.12);
  pen.flat(tone(look, color, 0.5), -0.16, 0.06, 0.08, 0.56, 0.04);
};
const flatPlug: Plug = (pen, color) => {
  const { look } = pen;
  sleeve(pen, color);
  pen.box(look.metal, -0.27, -0.88, 0.54, 0.8, 0.04);
  pen.flat(tone(look, look.metal, 0.6), -0.21, -0.82, 0.07, 0.68, 0.02);
  for (const x of [-0.13, 0.13]) pen.flat(tone(look, look.ink, 0.1), x - 0.055, -0.66, 0.11, 0.14, 0.02);
  pen.box(color, -0.36, -0.12, 0.72, 0.86, 0.12);
  pen.flat(tone(look, color, 0.5), -0.26, -0.02, 0.09, 0.64, 0.04);
};
const wallPlug: Plug = (pen, color) => {
  const { look } = pen;
  sleeve(pen, color);
  for (const x of [-0.24, 0.24]) {
    pen.box(look.metal, x - 0.075, -0.96, 0.15, 0.74, 0.07);
    pen.flat(tone(look, look.metal, 0.6), x - 0.04, -0.9, 0.05, 0.6, 0.02);
  }
  pen.box(color, -0.5, -0.3, 1, 0.98, [0.12, 0.12, 0.4, 0.4]);
  pen.flat(tone(look, color, 0.5), -0.38, -0.2, 0.1, 0.52, 0.05);
  pen.flat(tone(look, color, -0.35), -0.3, 0.42, 0.6, 0.06, 0.03);
};
const PLUGS: readonly Plug[] = [jack, flatPlug, wallPlug, jack];

/** A mouse that leans back and pulls with both paws. It looks to the left; its paws are at (-0.52, -0.5). */
function mouse(pen: Pen, scarf: string) {
  const { look } = pen;
  const { fur, blush, ink, pale } = look;
  const pink = lerpColor(blush, pale, 0.35);
  const cream = lerpColor(fur, pale, 0.7);
  pen.curve(tone(look, pink, -0.6), 0.11, [0.34, -0.12], [0.85, 0.06], [0.95, -0.5], [0.72, -0.78]);
  pen.curve(pink, 0.06, [0.34, -0.12], [0.85, 0.06], [0.95, -0.5], [0.72, -0.78]);
  // Feet push against the floor
  pen.ball(pink, -0.2, -0.03, 0.17, 0.06, -0.12, 0.05);
  pen.ball(pink, 0.14, -0.03, 0.17, 0.06, -0.12, 0.05);
  pen.ball(tone(look, fur, -0.12), 0.24, -1.0, 0.19, 0.2, 0.2, 0.05);
  pen.blob(fur, [[-0.12, -0.02], [-0.3, -0.22], [-0.22, -0.52], [-0.04, -0.68], [0.24, -0.66], [0.46, -0.36], [0.44, -0.12], [0.24, -0.02]], 0.055);
  pen.disc(cream, -0.1, -0.26, 0.15, 0.22, 0.2);
  // Head
  pen.blob(fur, [[-0.42, -0.74], [-0.2, -0.98], [0.1, -1.02], [0.28, -0.8], [0.16, -0.6], [-0.14, -0.58], [-0.34, -0.64]], 0.055);
  pen.ball(fur, 0.12, -1.04, 0.22, 0.23, -0.1, 0.055);
  pen.disc(pink, 0.12, -1.03, 0.13, 0.145, -0.1);
  pen.disc(cream, -0.22, -0.66, 0.16, 0.07, 0.15);
  pen.disc(ink, -0.12, -0.83, 0.05, 0.062);
  pen.disc(pale, -0.135, -0.85, 0.018);
  pen.ball(blush, -0.44, -0.73, 0.052, 0.045, 0, 0.03);
  pen.disc(withAlpha(blush, 0.5), -0.05, -0.71, 0.055, 0.04);
  if (pen.pixel > 40) for (const v of [-0.02, 0.05]) pen.line(withAlpha(ink, 0.55), 0.016, [-0.28, -0.69 + v], [-0.5, -0.64 + v * 2.4]);
  pen.form(scarf, (c) => {
    c.moveTo(-0.16, -0.6);
    c.quadraticCurveTo(0.06, -0.48, 0.26, -0.62);
    c.lineTo(0.27, -0.52);
    c.quadraticCurveTo(0.06, -0.38, -0.17, -0.5);
    c.closePath();
  }, 0.045);
  // Both arms on the cord
  for (const y of [-0.46, -0.36]) {
    pen.line(tone(look, fur, -0.7), 0.14, [0.02, y], [-0.42, y - 0.06]);
    pen.line(tone(look, fur, -0.08), 0.09, [0.02, y], [-0.42, y - 0.06]);
    pen.ball(pink, -0.5, y - 0.07, 0.07, 0.06, 0, 0.04);
  }
}

const SMALL: readonly ((pen: Pen, color: string) => void)[] = [
  // Cheese for later
  (pen, color) => {
    const cheese = contrastingColor(pen.look.bg, [pen.look.gold, color], 1.3);
    pen.form(tone(pen.look, cheese, -0.12), (c) => {
      c.moveTo(-0.8, 0.05);
      c.lineTo(0.8, 0.05);
      c.lineTo(0.8, 0.6);
      c.lineTo(-0.8, 0.6);
      c.closePath();
    }, 0.1);
    pen.form(tone(pen.look, cheese, 0.25), (c) => {
      c.moveTo(-0.8, 0.05);
      c.lineTo(0.55, -0.6);
      c.quadraticCurveTo(0.85, -0.35, 0.8, 0.05);
      c.closePath();
    }, 0.1);
    for (const [x, y, r] of [[-0.4, 0.34, 0.13], [0.2, 0.28, 0.1], [0.52, 0.42, 0.09]] as const) pen.disc(tone(pen.look, cheese, -0.45), x, y, r);
  },
  // Battery
  (pen, color) => {
    pen.box(pen.look.metal, 0.66, -0.16, 0.2, 0.32, 0.05, 0.1);
    pen.box(color, -0.86, -0.38, 1.54, 0.76, 0.12, 0.1);
    pen.flat(tone(pen.look, pen.look.ink, 0.1), -0.86, -0.38, 0.62, 0.76, [0.12, 0, 0, 0.12]);
    pen.flat(withAlpha(pen.look.pale, 0.5), -0.76, -0.26, 1.34, 0.13, 0.06);
  },
  // Cord tidied up with a tie
  (pen, color) => {
    for (const [paint, w] of [[tone(pen.look, color, -0.7), 0.24], [color, 0.14]] as const) {
      pen.ctx.strokeStyle = paint;
      pen.ctx.lineWidth = w;
      pen.ctx.beginPath();
      for (const r of [0.8, 0.6, 0.4]) {
        pen.ctx.moveTo(r, 0);
        pen.ctx.ellipse(0, 0, r, r * 0.62, 0, 0, TAU);
      }
      pen.ctx.stroke();
    }
    pen.box(contrastingColor(color, [pen.look.gold, pen.look.pale, pen.look.ink], 1.4), -0.13, -0.66, 0.26, 0.46, 0.06, 0.08);
  },
  // Paper clip
  (pen, color) => {
    for (const [paint, w] of [[tone(pen.look, color, -0.7), 0.22], [tone(pen.look, color, 0.2), 0.12]] as const) {
      pen.ctx.strokeStyle = paint;
      pen.ctx.lineWidth = w;
      pen.ctx.lineCap = 'round';
      pen.ctx.beginPath();
      pen.ctx.moveTo(0.4, -0.34);
      pen.ctx.lineTo(-0.5, -0.34);
      pen.ctx.arc(-0.5, 0, 0.34, -Math.PI / 2, Math.PI / 2, true);
      pen.ctx.lineTo(0.6, 0.34);
      pen.ctx.arc(0.6, 0.08, 0.26, Math.PI / 2, -Math.PI / 2, true);
      pen.ctx.lineTo(-0.3, -0.18);
      pen.ctx.stroke();
    }
  },
];

// ── Cords ───────────────────────────────────────────────────────────────────

type Weave = 'round' | 'flat' | 'coil' | 'braid';
const WEAVES: readonly Weave[] = ['round', 'flat', 'braid', 'round', 'flat'];

interface Cord {
  points: Dot[];
  /** Distance from the plug along the cord */
  along: number[];
  color: string;
  weave: Weave;
  /** Full width */
  w: number;
}

function cordThrough(stops: readonly Dot[], color: string, weave: Weave, w: number, unit: number): Cord {
  const points: Dot[] = [];
  const n = stops.length;
  for (let i = 0; i < n - 1; i++) {
    const [a, b, c, d] = [stops[Math.max(0, i - 1)], stops[i], stops[i + 1], stops[Math.min(n - 1, i + 2)]];
    const steps = Math.max(5, Math.min(18, Math.ceil((Math.hypot(c[0] - b[0], c[1] - b[1]) * unit) / 9)));
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      const mix = (j: 0 | 1) => 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t * t * t);
      points.push([mix(0), mix(1)]);
    }
  }
  points.push(stops[n - 1]);
  const along = [0];
  for (let i = 1; i < points.length; i++) along.push(along[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
  return { points, along, color, weave, w };
}

/** Points of a cord between two distances. */
function part({ points, along }: Cord, from: number, to: number): Dot[] {
  const at = (s: number, i: number): Dot => {
    const t = (s - along[i - 1]) / (along[i] - along[i - 1] || 1);
    return [points[i - 1][0] + (points[i][0] - points[i - 1][0]) * t, points[i - 1][1] + (points[i][1] - points[i - 1][1]) * t];
  };
  let i = 1;
  while (i < points.length - 1 && along[i] < from) i++;
  const result: Dot[] = [at(Math.max(0, from), i)];
  while (i < points.length - 1 && along[i] < to) result.push(points[i++]);
  result.push(at(Math.min(along[points.length - 1], to), i));
  return result;
}

function drawCord(ctx: Ctx, look: Look, cord: Cord, from: number, to: number) {
  const { color, weave, w } = cord;
  const pixel = w * look.unit;
  const points = part(cord, from, to);
  const stroke = (paint: string, width: number, dx = 0, dy = 0) => {
    ctx.strokeStyle = paint;
    ctx.lineWidth = width;
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const [x, y] of points) ctx.lineTo(x + dx, y + dy);
    ctx.stroke();
  };
  const dark = tone(look, color, -0.7);
  if (weave === 'coil' && pixel > 9) {
    // One slanted turn after another, like the cord of an old telephone
    const pitch = w * 0.4;
    const slant = w * 0.24;
    stroke(tone(look, color, -0.6), w * 0.62);
    const distances = [from];
    for (let k = 1; k < points.length; k++) distances.push(distances[k - 1] + Math.hypot(points[k][0] - points[k - 1][0], points[k][1] - points[k - 1][1]));
    let i = 0;
    for (let k = Math.ceil(from / pitch); k * pitch <= to; k++) {
      const s = k * pitch;
      while (i < points.length - 2 && distances[i + 1] < s) i++;
      const [a, b] = [points[i], points[i + 1]];
      const span = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const [tx, ty] = [(b[0] - a[0]) / span, (b[1] - a[1]) / span];
      const d = s - distances[i];
      const [x, y] = [a[0] + tx * d, a[1] + ty * d];
      const [ux, uy] = [-ty * w * 0.42 + tx * slant, tx * w * 0.42 + ty * slant];
      for (const [paint, width] of [[dark, w * 0.42], [color, w * 0.26]] as const) {
        ctx.strokeStyle = paint;
        ctx.lineWidth = width;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x - ux, y - uy);
        ctx.lineTo(x + ux, y + uy);
        ctx.stroke();
      }
      if (pixel > 13) {
        const lit = uy > 0 || (uy === 0 && ux > 0) ? -1 : 1;
        ctx.strokeStyle = tone(look, color, 0.7);
        ctx.lineWidth = w * 0.1;
        ctx.beginPath();
        ctx.moveTo(x + lit * ux * 0.85, y + lit * uy * 0.85);
        ctx.lineTo(x + lit * ux * 0.2, y + lit * uy * 0.2);
        ctx.stroke();
      }
    }
    return;
  }
  stroke(dark, w);
  const inner = Math.max(w * 0.72, w - 2.6 / look.unit);
  if (weave === 'flat') {
    stroke(color, inner);
    stroke(tone(look, color, 0.55), w * 0.4);
    stroke(color, w * 0.22);
    return;
  }
  stroke(color, inner);
  if (weave === 'braid' && pixel > 6) {
    const thread = contrastingColor(color, [look.pale, look.ink], 1.5);
    ctx.save();
    ctx.setLineDash([w * 0.34, w * 0.34]);
    const [half, shift] = [inner * 0.25, w * 0.34];
    for (const side of [-1, 1]) {
      ctx.lineDashOffset = mod(from + (side > 0 ? shift : 0), w * 0.68);
      ctx.strokeStyle = thread;
      ctx.lineWidth = inner * 0.36;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      for (let i = 0; i < points.length; i++) {
        const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(points.length - 1, i + 1)]];
        const span = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        ctx.lineTo(points[i][0] - ((b[1] - a[1]) / span) * half * side, points[i][1] + ((b[0] - a[0]) / span) * half * side);
      }
      ctx.stroke();
    }
    ctx.restore();
    return;
  }
  if (pixel > 4) stroke(tone(look, color, -0.24), inner * 0.3, w * 0.2, w * 0.24);
  if (pixel > 4) stroke(tone(look, color, 0.62), w * 0.17, -w * 0.12, -w * 0.15);
}

interface Meeting {
  s: number;
  other: number;
  over: boolean;
}

/** Every place where cords cross, with one of them over the other, in turn along each cord. */
function crossings(cords: readonly Cord[]): Meeting[][] {
  const found: { a: number; sa: number; b: number; sb: number; over: number }[] = [];
  for (let a = 0; a < cords.length; a++) {
    for (let b = a; b < cords.length; b++) {
      const [one, two] = [cords[a], cords[b]];
      for (let i = 1; i < one.points.length; i++) {
        const [p, q] = [one.points[i - 1], one.points[i]];
        const [minX, maxX] = p[0] < q[0] ? [p[0], q[0]] : [q[0], p[0]];
        const [minY, maxY] = p[1] < q[1] ? [p[1], q[1]] : [q[1], p[1]];
        for (let j = a === b ? i + 2 : 1; j < two.points.length; j++) {
          const [r, s] = [two.points[j - 1], two.points[j]];
          if ((r[0] < minX && s[0] < minX) || (r[0] > maxX && s[0] > maxX) || (r[1] < minY && s[1] < minY) || (r[1] > maxY && s[1] > maxY)) continue;
          const [ax, ay, bx, by] = [q[0] - p[0], q[1] - p[1], s[0] - r[0], s[1] - r[1]];
          const cross = ax * by - ay * bx;
          if (Math.abs(cross) < 1e-12) continue;
          const t = ((r[0] - p[0]) * by - (r[1] - p[1]) * bx) / cross;
          const u = ((r[0] - p[0]) * ay - (r[1] - p[1]) * ax) / cross;
          if (t < 0 || t >= 1 || u < 0 || u >= 1) continue;
          found.push({ a, sa: one.along[i - 1] + t * (one.along[i] - one.along[i - 1]), b, sb: two.along[j - 1] + u * (two.along[j] - two.along[j - 1]), over: 0 });
        }
      }
    }
  }
  return cords.map((_, index) => {
    const visits = found.flatMap((meeting) => [
      ...(meeting.a === index ? [{ s: meeting.sa, meeting, way: 1, other: meeting.b }] : []),
      ...(meeting.b === index ? [{ s: meeting.sb, meeting, way: -1, other: meeting.a }] : []),
    ]);
    visits.sort((a, b) => a.s - b.s);
    let last = index % 2 ? 1 : -1;
    const near = cords[index].w * 7;
    const before: Meeting[] = [];
    return visits.map(({ s, meeting, way, other }) => {
      if (meeting.over === 0) {
        // Where two cords run side by side for a while, one stays on top.
        const same = other === index ? undefined : before.find((visit) => visit.other === other && s - visit.s < near);
        meeting.over = (same ? (same.over ? 1 : -1) : -last) * way;
      }
      const over = meeting.over === way;
      last = over ? 1 : -1;
      const visit = { s, other, over };
      before.unshift(visit);
      return visit;
    });
  });
}

// scheme-mode: semantic — each cord, its plug and its device share one foreground colour
export const headphoneCordTangle: PatternGenerator = {
  name: 'headphone-cord-tangle',
  displayName: 'Headphone Cord Tangle',
  description:
    'Headphones, earbuds, music players, game pads and their plugs hang on round, flat, braided and coiled cords that have knotted into glorious tangles, while a small mouse pulls at a loop to undo them. Cable mess, audio, wires, knots, chaos.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cordWidth = getParam(options, paramDefs, 'cordWidth');
    const tangle = getParam(options, paramDefs, 'tangle');
    const count = Math.round(getParam(options, paramDefs, 'devices'));
    const unit = Math.min(width, height) / getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
    const single = strong.length === 0 || (strong.length === 1 && fgColors.length === 1);
    const brights = single ? [0.3, 0.68, 0.48].map((by) => lerpColor(ink, pale, contrastRatio(bg, ink) < 2 ? by + 0.16 : by)) : strong;
    const warm = hasWarmth(fgColors);
    const look: Look = {
      bg,
      ink,
      pale,
      metal: lerpColor(ink, pale, 0.74),
      gold: single ? brights[1] : nearestHue(brights, 45),
      fur: warm ? '#a3968f' : lerpColor(ink, pale, 0.56),
      blush: warm ? '#e08a86' : lerpColor(nearestHue(brights, 350), pale, 0.3),
      brights,
      unit,
    };
    const place = forkPlaces(rand);
    const visible = pictureTest({ width, height }, { unit });
    const [shiftX, shiftY, firstColour, firstDevice, firstPlug] = rolls(place(0), 5);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    // Carpet: rows of small stitches
    const stitch = 0.052;
    ctx.strokeStyle = lerpColor(bg, contrastRatio(bg, ink) > 3 ? ink : pale, 0.065);
    ctx.lineWidth = 0.005;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let j = -Math.ceil(halfY / stitch); j <= halfY / stitch + 1; j++) {
      for (let i = -Math.ceil(halfX / stitch) - 1; i <= halfX / stitch + 1; i++) {
        const [x, y] = [(i + mod(j, 2) * 0.5) * stitch, j * stitch];
        const lean = mod(j, 2) ? 0.007 : -0.007;
        ctx.moveTo(x - lean, y - 0.008);
        ctx.lineTo(x + lean, y + 0.008);
      }
    }
    ctx.stroke();

    const inBox = (x: number, y: number, size: number, turn: number, draw: (pen: Pen) => void, mirror = false) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(mirror ? -size : size, size);
      draw(new Pen(ctx, look, size * unit));
      ctx.restore();
    };

    const [cols, rows] = [Math.ceil(halfX / PITCH) + 1, Math.ceil(halfY / ROW) + 1];
    for (let gy = -rows; gy <= rows; gy++) {
      for (let gx = -cols; gx <= cols; gx++) {
        const X = (gx + shiftX + mod(gy, 2) * 0.5) * PITCH;
        const Y = (gy + shiftY) * ROW;

        // Small things in the gaps between three tangles
        for (const [k, dy] of [ROW / 3, (ROW * 2) / 3].entries()) {
          const [x, y] = [X + PITCH / 2 - (k === 0 ? 0 : PITCH / 2), Y + dy];
          if (!visible(x, y, 0.07)) continue;
          const [kind, tint, turn] = rolls(place(3, gx, gy, k), 3);
          inBox(x, y, 0.05, (turn - 0.5) * 1.6, (pen) => pick(SMALL, kind)(pen, pick(brights, tint)));
        }

        if (!visible(X, Y, 0.48)) continue;
        const random = place(1, gx, gy);
        const [side, tilt, first, coiled] = rolls(random, 4);
        // The mouse stands to the left or right; devices and plugs share the rest of the circle.
        const mouseAt = (side < 0.5 ? 0 : Math.PI) + (tilt - 0.5) * 0.5;
        const slots = count * 2 + 1;
        const slotAt = (i: number) => mouseAt + ((i + 1) / slots) * TAU;
        const mouseX = X + Math.cos(mouseAt) * RING * 0.96;
        const mouseY = Y + Math.sin(mouseAt) * RING * 0.96 + 0.075;
        const mouseSize = 0.155;
        const paws: Dot = [mouseX + (side < 0.5 ? -0.5 : 0.5) * mouseSize, mouseY - 0.48 * mouseSize];

        const ends: (() => void)[] = [];
        const cords: Cord[] = [];
        for (let i = 0; i < count; i++) {
          const stream = place(2, gx, gy, i);
          const [lean, lean2, size, extra, weave, plugKind, spin] = rolls(stream, 7);
          const color = brights[mod(Math.floor(firstColour * 29) + gx * 2 + gy * 3 + i, brights.length)];
          const seconds = withoutColor(brights, color);
          const second = seconds[mod(i + gx, seconds.length)];
          const device = DEVICES[mod(Math.floor(firstDevice * DEVICES.length) + gx * 4 + gy * 7 + i * 3, DEVICES.length)];
          const plug = PLUGS[mod(Math.floor(firstPlug * PLUGS.length) + gx + i + Math.floor(plugKind * 2), PLUGS.length)];

          // Device and plug of one cord lie far apart.
          const from = slotAt(i * 2);
          const to = slotAt(mod(i * 2 + 1 + 2 * Math.floor(count / 2), count * 2));
          const setDown = (angle: number, jitter: number, reach: number, port: Dot, scale: number) => {
            const [x, y] = [X + Math.cos(angle) * reach, Y + Math.sin(angle) * reach];
            const turn = angle + Math.PI / 2 + jitter;
            const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
            const at: Dot = [x + (port[0] * cos - port[1] * sin) * scale, y + (port[0] * sin + port[1] * cos) * scale];
            const next: Dot = [at[0] - sin * 0.05, at[1] + cos * 0.05];
            return { x, y, turn, at, next };
          };
          const deviceSize = DEVICE * (0.94 + size * 0.12) * (count > 4 ? 0.86 : 1);
          const D = setDown(from, (lean - 0.5) * 0.7, RING, device.port, deviceSize);
          const plugSize = 0.062;
          const P = setDown(to, (lean2 - 0.5) * 1.1, RING - 0.012, [0, 0.96], plugSize);

          // Through the tangle in wide swings
          const loops = Math.max(1, Math.round(1 + tangle * 6 - extra * 1.2));
          const start = Math.atan2(D.next[1] - Y, D.next[0] - X);
          const goal = Math.atan2(P.next[1] - Y, P.next[0] - X);
          const spinWay = spin < 0.5 ? 1 : -1;
          const turnBy = (mod((goal - start) * spinWay, TAU) + TAU * Math.max(1, Math.round(loops * 0.36))) / (loops + 1);
          // Each cord swings round a centre of its own, so cords cross instead of running side by side.
          const drift = ((i + first) / count) * TAU;
          const [ownX, ownY] = [X + Math.cos(drift) * 0.045, Y + Math.sin(drift) * 0.045];
          const middle: Dot[] = Array.from({ length: loops }, (_, k) => {
            const [a, b] = rolls(stream, 2);
            const angle = start + spinWay * turnBy * (k + 1) + (a - 0.5) * 0.8;
            const r = ((k + i) % 2 ? 0.05 + b * 0.07 : 0.15 + b * 0.055) * (0.82 + tangle * 0.3);
            return [ownX + Math.cos(angle) * r, ownY + Math.sin(angle) * r];
          });
          if (i === Math.floor(first * count)) middle.splice(Math.ceil(loops / 2), 0, paws);
          const kind = i === Math.floor(coiled * count) ? 'coil' : WEAVES[mod(Math.floor(weave * 1.5) + i + gx + gy * 2, WEAVES.length)];
          const w = CORD * cordWidth * (kind === 'coil' ? 1.9 : kind === 'flat' ? 1.35 : kind === 'braid' ? 1.15 : 1);
          cords.push(cordThrough([D.at, D.next, ...middle, P.next, P.at], color, kind, Math.max(w, 1.6 / unit), unit));
          ends.push(() => {
            inBox(D.x, D.y, deviceSize, D.turn, (pen) => device.draw(pen, color, second, spin));
            inBox(P.x, P.y, plugSize, P.turn, (pen) => plug(pen, color));
          });
        }

        // Shadow on the carpet
        ctx.strokeStyle = withAlpha(ink, 0.2);
        ctx.lineJoin = 'round';
        for (const { points, w } of cords) {
          ctx.lineWidth = w;
          ctx.beginPath();
          for (const [x, y] of points) ctx.lineTo(x + 0.006, y + 0.01);
          ctx.stroke();
        }
        const meetings = crossings(cords);
        const lay = (over: boolean) => {
          for (const [index, own] of meetings.entries()) {
            const cord = cords[index];
            const end = cord.along[cord.along.length - 1];
            if (own.length === 0 && !over) drawCord(ctx, look, cord, 0, end);
            for (const [k, meeting] of own.entries()) {
              if (meeting.over !== over) continue;
              const from = k === 0 ? 0 : (own[k - 1].s + meeting.s) / 2;
              const to = k === own.length - 1 ? end : (own[k + 1].s + meeting.s) / 2;
              const bleed = 0.4 / unit;
              drawCord(ctx, look, cord, Math.max(0, from - bleed), Math.min(end, to + bleed));
            }
          }
        };
        lay(false);
        // Shadow of each upper cord on the lower one
        ctx.strokeStyle = withAlpha(ink, 0.34);
        ctx.lineCap = 'butt';
        for (const [index, own] of meetings.entries()) {
          const cord = cords[index];
          for (const { s, other, over } of own) {
            if (!over) continue;
            const reach = cords[other].w * 0.62;
            ctx.lineWidth = cord.w * 1.06;
            ctx.beginPath();
            for (const [x, y] of part(cord, s - reach, s + reach)) ctx.lineTo(x + cord.w * 0.2, y + cord.w * 0.3);
            ctx.stroke();
          }
        }
        lay(true);
        for (const draw of ends) draw();
        inBox(mouseX, mouseY, mouseSize, 0, (pen) => mouse(pen, brights[mod(gx + gy, brights.length)]), side >= 0.5);
      }
    }
    ctx.restore();
  },
};
