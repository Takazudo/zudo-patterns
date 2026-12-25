import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'roomSize', label: 'Room Size', min: 0.8, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'roomMix', label: 'Room Mix (kinds of rooms)', min: 3, max: 13, step: 1, defaultValue: 11 },
  { type: 'slider', key: 'furnishing', label: 'Furnishing', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
type Trace = (ctx: Ctx) => void;

const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

// ── Isometric solids ────────────────────────────────────────────────────────
// `a` runs down to the right, `b` down to the left and `z` up, all at the same
// length on the picture. A room is SIDE long on the floor and TALL high.

const SIDE = 10;
const TALL = 6.6;
const WALL = 0.42;
const SLAB = 0.7;
const SLOPE = Math.sqrt(3) / 2;
const at = (a: number, b: number, z: number): Dot => [(a - b) * SLOPE, (a + b) / 2 - z];

/** Colours of the top, the left and the right side of a solid. */
type Tone = readonly [top: string, left: string, right: string];
/** Planes of the walls: on 'A' to the right means `b`, on 'B' it means `a`; on 'floor' the axes are `a` and `b`. */
type Plane = 'A' | 'B' | 'floor';

interface Shades {
  wood: string;
  plank: string;
  metal: string;
  dark: string;
  pale: string;
  green: string;
  leaf: string;
  water: string;
  glass: string;
  gold: string;
  hot: string;
  cloth: string[];
}

class Room {
  constructor(
    readonly ctx: Ctx,
    readonly c: Shades,
    readonly main: string,
    readonly second: string,
    readonly third: string,
    private readonly tones: (color: string) => Tone,
    readonly roll: readonly number[],
    /** Share of the loose things that are there. */
    readonly furnishing: number,
    /** Small parts are worth drawing. */
    readonly fine: boolean,
    private readonly seam: number,
  ) {}

  tone(color: string): Tone {
    return this.tones(color);
  }
  poly(color: string, points: readonly Dot[]) {
    const { ctx, seam } = this;
    ctx.beginPath();
    points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = seam;
    ctx.stroke();
  }
  box(color: string, a0: number, b0: number, z0: number, a1: number, b1: number, z1: number) {
    const [top, left, right] = this.tones(color);
    this.poly(left, [at(a0, b1, z0), at(a1, b1, z0), at(a1, b1, z1), at(a0, b1, z1)]);
    this.poly(right, [at(a1, b0, z0), at(a1, b1, z0), at(a1, b1, z1), at(a1, b0, z1)]);
    this.poly(top, [at(a0, b0, z1), at(a1, b0, z1), at(a1, b1, z1), at(a0, b1, z1)]);
  }
  /** Upright cylinder or cone. */
  can(color: string, a: number, b: number, z0: number, z1: number, r: number, r1 = r) {
    const { ctx } = this;
    const [top, left, right] = this.tones(color);
    const [[x, y0], [, y1]] = [at(a, b, z0), at(a, b, z1)];
    const half = (side: 1 | -1, tint: string) => {
      ctx.fillStyle = tint;
      ctx.beginPath();
      ctx.moveTo(x, y1);
      ctx.lineTo(x + side * r1 * 1.2247, y1);
      ctx.lineTo(x + side * r * 1.2247, y0);
      ctx.ellipse(x, y0, r * 1.2247, r * 0.7071, 0, side > 0 ? 0 : Math.PI, Math.PI / 2, side < 0);
      ctx.closePath();
      ctx.fill();
    };
    half(-1, left);
    half(1, right);
    ctx.fillStyle = top;
    ctx.beginPath();
    ctx.ellipse(x, y1, r1 * 1.2247, r1 * 0.7071, 0, 0, TAU);
    ctx.fill();
  }
  ball(color: string, a: number, b: number, z: number, r: number) {
    const { ctx } = this;
    const [x, y] = at(a, b, z);
    const [top, left, right] = this.tones(color);
    for (const [tint, dx, size] of [[right, 0, 1], [left, -0.12, 0.86], [top, -0.24, 0.55]] as const) {
      ctx.fillStyle = tint;
      ctx.beginPath();
      ctx.arc(x + dx * r * 1.2247, y + dx * r * 1.2247, r * 1.2247 * size, 0, TAU);
      ctx.fill();
    }
  }
  /** Draw in a plane of the room. In 'A' and 'B' the second axis points down, like `-z`. */
  plane(plane: Plane, a: number, b: number, z: number, draw: (ctx: Ctx) => void) {
    const { ctx } = this;
    const [x, y] = at(a, b, z);
    ctx.save();
    ctx.translate(x, y);
    if (plane === 'A') ctx.transform(-SLOPE, 0.5, 0, 1, 0, 0);
    else if (plane === 'B') ctx.transform(SLOPE, 0.5, 0, 1, 0, 0);
    else ctx.transform(SLOPE, 0.5, -SLOPE, 0.5, 0, 0);
    draw(ctx);
    ctx.restore();
  }
  shape(plane: Plane, a: number, b: number, z: number, color: string, trace: Trace) {
    const tint = this.tones(color)[plane === 'floor' ? 0 : plane === 'B' ? 1 : 2];
    this.plane(plane, a, b, z, (ctx) => {
      ctx.fillStyle = tint;
      ctx.beginPath();
      trace(ctx);
      ctx.fill();
    });
  }
  /** A flat rectangle on a wall, `u` along the wall and `z` up. */
  onA(color: string, a: number, b0: number, b1: number, z0: number, z1: number) {
    this.poly(this.tones(color)[2], [at(a, b0, z0), at(a, b1, z0), at(a, b1, z1), at(a, b0, z1)]);
  }
  onB(color: string, b: number, a0: number, a1: number, z0: number, z1: number) {
    this.poly(this.tones(color)[1], [at(a0, b, z0), at(a1, b, z0), at(a1, b, z1), at(a0, b, z1)]);
  }
  onFloor(color: string, z: number, a0: number, a1: number, b0: number, b1: number) {
    this.poly(this.tones(color)[0], [at(a0, b0, z), at(a1, b0, z), at(a1, b1, z), at(a0, b1, z)]);
  }
  line(color: string, width: number, ...points: (readonly [number, number, number])[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, this.seam * 1.2);
    ctx.beginPath();
    points.forEach(([a, b, z], i) => {
      const [x, y] = at(a, b, z);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
    ctx.stroke();
  }
  /** A thing drawn only when the room is furnished enough. */
  extra(from: number, draw: () => void) {
    if (this.furnishing >= from * 1.45) draw();
  }

  // ── Things that several rooms share ──
  plant(a: number, b: number, z: number, size: number, pot: string) {
    const { ctx, c } = this;
    this.can(pot, a, b, z, z + 0.75 * size, 0.36 * size, 0.46 * size);
    this.shape('floor', a, b, z + 0.75 * size, c.dark, disc(0, 0, 0.36 * size));
    const [x, y] = at(a, b, z + 0.8 * size);
    for (let i = 0; i < 9; i++) {
      const lean = -1.25 + ((i * 4) % 9) * 0.3125;
      const long = size * (i % 3 ? 1.75 : 2.25);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(lean);
      ctx.fillStyle = this.tones(i % 2 ? c.green : c.leaf)[i % 3 ? 0 : 1];
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(-0.42 * size, -long * 0.45, -0.3 * size, -long * 0.8, 0, -long);
      ctx.bezierCurveTo(0.3 * size, -long * 0.8, 0.42 * size, -long * 0.45, 0, 0);
      ctx.fill();
      ctx.restore();
    }
  }
  rug(a0: number, a1: number, b0: number, b1: number, color: string, trim: string) {
    this.box(trim, a0, b0, 0, a1, b1, 0.09);
    this.onFloor(color, 0.09, a0 + 0.35, a1 - 0.35, b0 + 0.35, b1 - 0.35);
    if (this.fine) this.onFloor(trim, 0.09, a0 + 0.75, a1 - 0.75, b0 + 0.75, b1 - 0.75);
    if (this.fine) this.onFloor(color, 0.09, a0 + 0.95, a1 - 0.95, b0 + 0.95, b1 - 0.95);
  }
  stool(a: number, b: number, color: string, high = 1.5) {
    for (const [i, j] of [[-0.4, -0.1], [0.1, -0.4], [0.3, 0.3]]) this.line(this.c.dark, 0.13, [a + i * 0.6, b + j * 0.6, high], [a + i, b + j, 0]);
    this.can(color, a, b, high - 0.12, high + 0.18, 0.72);
  }
  lamp(a: number, b: number, z: number, high: number, shade: string) {
    this.can(this.c.dark, a, b, z, z + 0.12, 0.34);
    this.line(this.c.dark, 0.13, [a, b, z], [a, b, z + high]);
    this.can(shade, a, b, z + high - 0.25, z + high + 0.65, 0.68, 0.36);
  }
  books(plane: 'A' | 'B', depth: number, u0: number, u1: number, z: number, high: number, turn: number) {
    let u = u0;
    for (let i = 0; u < u1 - 0.12; i++) {
      const wide = Math.min(u1 - u, 0.2 + ((i * 7 + turn * 3) % 4) * 0.07);
      const tall = high * (0.66 + ((i * 5 + turn) % 4) * 0.1);
      const color = this.c.cloth[wrapIndex(i * 2 + turn + (i % 3), this.c.cloth.length)];
      if ((i + turn) % 9 !== 7) (plane === 'A' ? this.onA(color, depth, u, u + wide * 0.86, z, z + tall) : this.onB(color, depth, u, u + wide * 0.86, z, z + tall));
      u += wide;
    }
  }
  /** Shelves with books against a wall, between `u0` and `u1`. */
  bookcase(plane: 'A' | 'B', u0: number, u1: number, high: number, wood: string) {
    const deep = 1.15;
    if (plane === 'A') this.box(wood, 0, u0, 0, deep, u1, high);
    else this.box(wood, u0, 0, 0, u1, deep, high);
    const levels = Math.round(high / 1.35);
    const step = (high - 0.25) / levels;
    for (let i = 0; i < levels; i++) {
      const [z0, z1] = [0.2 + i * step, 0.05 + (i + 1) * step];
      if (plane === 'A') this.onA(this.c.dark, deep, u0 + 0.16, u1 - 0.16, z0, z1);
      else this.onB(this.c.dark, deep, u0 + 0.16, u1 - 0.16, z0, z1);
      if (this.furnishing > 0.3 + ((i * 3) % levels) * 0.12) this.books(plane, deep, u0 + 0.2, u1 - 0.2, z0, z1 - z0, i * 3 + Math.floor(this.roll[2] * 9));
    }
  }
  /** Window on a wall, with a sky and a sill. */
  window(plane: 'A' | 'B', u0: number, u1: number, z0: number, z1: number, moon = false) {
    const { c } = this;
    const quad = (color: string, a: number, b: number, d: number, e: number) => (plane === 'A' ? this.onA(color, 0, a, b, d, e) : this.onB(color, 0, a, b, d, e));
    quad(c.pale, u0 - 0.22, u1 + 0.22, z0 - 0.22, z1 + 0.22);
    quad(moon ? c.dark : c.glass, u0, u1, z0, z1);
    const [u, z] = [mix(u0, u1, 0.62), mix(z0, z1, 0.62)];
    this.shape(plane, plane === 'A' ? 0 : u, plane === 'A' ? u : 0, z, moon ? c.gold : c.pale, disc(0, 0, 0.42));
    const mid = (u0 + u1) / 2;
    quad(c.pale, mid - 0.07, mid + 0.07, z0, z1);
    quad(c.pale, u0, u1, (z0 + z1) / 2 - 0.07, (z0 + z1) / 2 + 0.07);
    if (plane === 'A') this.box(c.pale, 0, u0 - 0.35, z0 - 0.4, 0.4, u1 + 0.35, z0 - 0.2);
    else this.box(c.pale, u0 - 0.35, 0, z0 - 0.4, u1 + 0.35, 0.4, z0 - 0.2);
  }
  picture(plane: 'A' | 'B', u: number, z: number, wide: number, high: number, turn: number) {
    const { c } = this;
    const quad = (color: string, a: number, b: number, d: number, e: number) => (plane === 'A' ? this.onA(color, 0, a, b, d, e) : this.onB(color, 0, a, b, d, e));
    const colors = [c.cloth[wrapIndex(turn, c.cloth.length)], c.cloth[wrapIndex(turn + 2, c.cloth.length)]];
    quad(c.dark, u, u + wide, z, z + high);
    quad(c.pale, u + 0.13, u + wide - 0.13, z + 0.13, z + high - 0.13);
    quad(colors[0], u + 0.13, u + wide - 0.13, z + 0.13, z + high * 0.42);
    this.shape(plane, plane === 'A' ? 0 : u + wide * 0.55, plane === 'A' ? u + wide * 0.55 : 0, z + high * 0.6, colors[1], disc(0, 0, Math.min(wide, high) * 0.2));
  }
  pet(a: number, b: number, z: number, color: string, kind: number) {
    const { c } = this;
    if (kind < 0.55) {
      // Cat
      this.line(this.tones(color)[2], 0.24, [a - 0.75, b, z + 0.35], [a - 1.15, b, z + 0.6], [a - 1.2, b, z + 1.35]);
      this.box(color, a - 0.8, b - 0.4, z + 0.25, a + 0.55, b + 0.4, z + 1.0);
      for (const [i, j] of [[-0.8, 0.12], [0.27, 0.12], [0.27, -0.4]]) this.box(color, a + i, b + j, z, a + i + 0.28, b + j + 0.28, z + 0.3);
      this.box(color, a + 0.4, b - 0.48, z + 0.75, a + 1.2, b + 0.48, z + 1.55);
      for (const j of [-0.46, 0.18]) this.poly(this.tones(color)[1], [at(a + 1.1, b + j, z + 1.55), at(a + 1.1, b + j + 0.28, z + 1.55), at(a + 1.1, b + j + 0.14, z + 1.98)]);
      if (this.fine) for (const j of [-0.22, 0.2]) this.onA(c.dark, a + 1.2, b + j - 0.07, b + j + 0.07, z + 1.1, z + 1.3);
    } else {
      // Dog
      this.line(this.tones(color)[2], 0.22, [a - 0.8, b, z + 0.95], [a - 1.15, b, z + 1.45]);
      for (const [i, j] of [[-0.85, 0.15], [0.35, 0.15], [0.35, -0.45]]) this.box(color, a + i, b + j, z, a + i + 0.3, b + j + 0.3, z + 0.6);
      this.box(color, a - 0.85, b - 0.45, z + 0.5, a + 0.7, b + 0.45, z + 1.25);
      this.box(c.hot, a + 0.45, b - 0.47, z + 1.0, a + 0.68, b + 0.47, z + 1.3);
      this.box(color, a + 0.5, b - 0.48, z + 1.2, a + 1.25, b + 0.48, z + 2.05);
      this.box(c.pale, a + 1.25, b - 0.24, z + 1.22, a + 1.65, b + 0.24, z + 1.58);
      this.box(c.dark, a + 1.6, b - 0.12, z + 1.46, a + 1.72, b + 0.12, z + 1.62);
      this.box(c.dark, a + 0.6, b + 0.48, z + 1.3, a + 0.95, b + 0.6, z + 1.98);
      if (this.fine) for (const j of [-0.3, 0.28]) this.onA(c.dark, a + 1.26, b + j - 0.07, b + j + 0.07, z + 1.68, z + 1.86);
    }
  }
}

const disc = (x: number, y: number, r: number): Trace => (ctx) => {
  ctx.moveTo(x + r, y);
  ctx.arc(x, y, r, 0, TAU);
};
const path = (...points: Dot[]): Trace => (ctx) => {
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
};

// ── Rooms: from the back to the front ───────────────────────────────────────
// The last fifth of each back wall stays free, because a stair can end there.

type Kind = 'music' | 'greenhouse' | 'bath' | 'workshop' | 'library' | 'kitchen' | 'bedroom' | 'lounge' | 'laundry' | 'arcade' | 'observatory' | 'studio' | 'aquarium';
const KINDS: Kind[] = ['music', 'greenhouse', 'bath', 'workshop', 'library', 'kitchen', 'bedroom', 'arcade', 'observatory', 'aquarium', 'lounge', 'studio', 'laundry'];

type Finish = 'plain' | 'stripes' | 'tiles' | 'panel' | 'glass' | 'dots' | 'night';
type Floor = 'boards' | 'checks' | 'plain';
const FINISH: Record<Kind, readonly [Finish, Floor]> = {
  music: ['panel', 'boards'],
  greenhouse: ['glass', 'plain'],
  bath: ['tiles', 'checks'],
  workshop: ['plain', 'boards'],
  library: ['panel', 'boards'],
  kitchen: ['tiles', 'checks'],
  bedroom: ['stripes', 'boards'],
  lounge: ['stripes', 'boards'],
  laundry: ['dots', 'checks'],
  arcade: ['night', 'plain'],
  observatory: ['night', 'boards'],
  studio: ['plain', 'boards'],
  aquarium: ['panel', 'plain'],
};

const FURNITURE: Record<Kind, (r: Room) => void> = {
  music(r) {
    const { c, main, second, third } = r;
    r.shape('A', 0, 2.1, 4.6, c.dark, disc(0, 0, 0.95));
    r.shape('A', 0, 2.1, 4.6, second, disc(0, 0, 0.36));
    r.extra(0.4, () => r.picture('A', 4.1, 3.5, 1.7, 2.1, 1));
    // Piano
    r.box(c.wood, 1.1, 0, 0, 6.3, 1.5, 3.9);
    r.box(c.wood, 1.1, 1.5, 0, 1.5, 2.4, 1.9);
    r.box(c.wood, 5.9, 1.5, 0, 6.3, 2.4, 1.9);
    r.box(c.pale, 1.5, 1.5, 1.6, 5.9, 2.5, 1.95);
    if (r.fine) for (let i = 0; i < 12; i++) if (i % 7 !== 2 && i % 7 !== 6) r.onFloor(c.dark, 1.96, 1.72 + i * 0.35, 1.9 + i * 0.35, 1.52, 2.1);
    r.onB(c.pale, 1.5, 2.9, 4.5, 2.4, 3.4);
    r.extra(0.55, () => r.lamp(1.8, 0.7, 3.9, 0.7, c.gold));
    r.rug(3.2, 9.2, 4.6, 9.2, second, c.pale);
    r.stool(4.0, 3.7, third, 1.3);
    // Drums
    const drum = (a: number, b: number, z: number, high: number, size: number, color: string) => {
      r.can(c.metal, a, b, z, z + 0.14, size * 1.06);
      r.can(color, a, b, z + 0.14, z + high, size);
      r.can(c.metal, a, b, z + high, z + high + 0.14, size * 1.06);
      r.shape('floor', a, b, z + high + 0.14, c.pale, disc(0, 0, size * 0.92));
    };
    const cymbal = (a: number, b: number, z: number, size: number) => {
      r.line(c.dark, 0.12, [a, b, 0], [a, b, z]);
      r.can(c.gold, a, b, z, z + 0.09, size, size * 0.92);
    };
    r.extra(0.3, () => cymbal(2.6, 5.4, 3.5, 0.95));
    for (let i = 0; i <= 10; i++) r.shape('A', 3.4 + i * 0.13, 6.7, 1.3, i === 10 ? c.metal : main, disc(0, 0, 1.25));
    r.shape('A', 4.72, 6.7, 1.3, c.pale, disc(0, 0, 1.05));
    r.shape('A', 4.73, 6.7, 1.3, third, disc(0, 0, 0.42));
    drum(3.9, 6.1, 2.4, 0.75, 0.62, main);
    drum(3.9, 7.4, 2.4, 0.75, 0.72, main);
    drum(5.5, 8.5, 0.5, 1.4, 0.85, main);
    r.extra(0.5, () => cymbal(3.4, 8.8, 3.2, 0.85));
    // Guitar on a stand
    r.extra(0.45, () => {
      r.shape('B', 8.1, 6.2, 1.25, c.hot, (x) => {
        disc(0, 0, 0.78)(x);
        disc(0, -1.05, 0.56)(x);
        x.rect(-0.5, -1.1, 1.0, 0.8);
      });
      r.shape('B', 8.1, 6.2, 1.25, c.dark, (x) => {
        disc(0, -0.55, 0.26)(x);
        x.rect(-0.1, -3.6, 0.2, 2.9);
        x.rect(-0.2, -4.0, 0.4, 0.6);
        x.rect(-0.3, 0.28, 0.6, 0.13);
      });
    });
  },
  greenhouse(r) {
    const { c, main, second } = r;
    r.box(c.wood, 0.2, 0.6, 1.9, 1.9, 7.0, 2.15);
    for (const b of [0.8, 6.7]) r.box(c.wood, 1.5, b, 0, 1.75, b + 0.2, 1.9);
    r.box(c.wood, 2.4, 0.2, 1.9, 7.0, 1.9, 2.15);
    for (const a of [2.6, 6.7]) r.box(c.wood, a, 1.5, 0, a + 0.2, 1.75, 1.9);
    r.box(c.wood, 0.2, 0.6, 3.9, 0.9, 6.0, 4.08);
    for (let i = 0; i < 4; i++) r.extra(0.25 + i * 0.13, () => r.can([main, second, c.hot, c.gold][i], 0.55, 1.2 + i * 1.35, 4.08, 4.75, 0.3, 0.36));
    for (let i = 0; i < 4; i++) r.extra(0.25 + i * 0.13, () => r.ball(i % 2 ? c.leaf : c.green, 0.55, 1.2 + i * 1.35, 5.1, 0.45));
    r.plant(1.1, 1.3, 2.15, 1.1, second);
    r.extra(0.3, () => r.plant(1.1, 3.2, 2.15, 0.85, c.hot));
    r.extra(0.5, () => r.plant(1.1, 5.0, 2.15, 1.0, main));
    r.extra(0.65, () => r.plant(1.1, 6.4, 2.15, 0.65, second));
    r.extra(0.4, () => r.plant(3.4, 1.05, 2.15, 0.95, main));
    r.plant(5.0, 1.05, 2.15, 1.1, c.hot);
    r.extra(0.55, () => r.plant(6.4, 1.05, 2.15, 0.75, second));
    // Raised bed with vegetables
    r.box(c.plank, 3.6, 3.6, 0, 8.6, 5.8, 0.9);
    r.onFloor(c.dark, 0.91, 3.8, 8.4, 3.8, 5.6);
    for (let i = 0; i < 8; i++) {
      const [a, b] = [4.3 + (i % 4) * 1.15, 4.2 + Math.floor(i / 4) * 0.95];
      r.ball(i % 2 ? c.green : c.leaf, a, b, 1.25, 0.42);
      if (i % 3 !== 1) r.ball(i % 2 ? c.hot : c.gold, a + 0.25, b + 0.2, 1.55, 0.17);
    }
    // Watering can
    r.extra(0.35, () => {
      r.line(c.metal, 0.2, [7.0, 7.6, 0.4], [8.1, 7.6, 1.35]);
      r.can(c.metal, 6.6, 7.6, 0, 1.15, 0.62, 0.54);
      r.line(r.tone(c.metal)[2], 0.17, [6.3, 7.6, 1.1], [6.4, 7.6, 1.75], [6.9, 7.6, 1.75], [7.0, 7.6, 1.1]);
    });
    r.plant(3.2, 7.9, 0, 1.5, second);
  },
  bath(r) {
    const { c, main, second, third } = r;
    // Mirror and sink
    r.shape('A', 0, 5.6, 4.6, c.pale, disc(0, 0, 1.15));
    r.shape('A', 0.01, 5.6, 4.6, c.glass, disc(0, 0, 0.95));
    r.box(second, 0, 4.5, 0, 1.6, 6.8, 2.1);
    r.onA(r.tone(second)[2], 1.6, 5.6, 5.66, 0.2, 1.9);
    r.box(c.pale, 0, 4.3, 2.1, 1.9, 7.0, 2.5);
    r.onFloor(c.glass, 2.51, 0.45, 1.6, 4.8, 6.5);
    r.line(c.metal, 0.18, [0.2, 5.6, 2.5], [0.2, 5.6, 3.1], [0.75, 5.6, 3.1]);
    // Towel and shower
    r.extra(0.3, () => {
      r.box(c.metal, 5.0, 0, 3.9, 7.4, 0.25, 4.05);
      r.box(third, 5.3, 0.1, 2.3, 7.0, 0.4, 4.1);
      r.onB(c.pale, 0.41, 5.3, 7.0, 2.6, 2.85);
    });
    r.line(c.metal, 0.2, [0.3, 1.9, 1.8], [0.3, 1.9, 5.8], [1.5, 1.9, 5.8]);
    r.can(c.metal, 1.6, 1.9, 5.55, 5.75, 0.6, 0.3);
    // Tub with foam and a duck
    for (const [a, b] of [[1.1, 3.3], [6.9, 3.3], [6.9, 0.9]]) r.box(c.gold, a, b, 0, a + 0.4, b + 0.35, 0.4);
    r.box(main, 1.0, 0.7, 0.35, 7.4, 3.7, 2.4);
    r.box(c.pale, 0.85, 0.55, 2.4, 7.55, 3.85, 2.65);
    r.onFloor(c.water, 2.66, 1.3, 7.1, 1.0, 3.4);
    for (let i = 0; i < 9; i++) r.extra(0.2 + i * 0.07, () => r.ball(c.pale, 1.9 + ((i * 0.618) % 1) * 3.4, 1.4 + ((i * 0.38) % 1) * 1.6, 2.8 + (i % 3) * 0.12, 0.32 + (i % 3) * 0.13));
    r.ball(c.gold, 6.1, 2.4, 2.95, 0.42);
    r.ball(c.gold, 6.35, 2.4, 3.5, 0.28);
    r.box(c.hot, 6.6, 2.3, 3.4, 6.85, 2.5, 3.5);
    // Mat, stool and basket
    r.rug(3.0, 6.6, 5.0, 7.4, third, c.pale);
    r.extra(0.5, () => {
      r.can(c.plank, 2.4, 8.4, 0, 1.7, 0.7, 0.85);
      r.ball(second, 2.4, 8.4, 1.75, 0.55);
      r.ball(c.pale, 2.0, 8.6, 1.85, 0.4);
    });
    r.extra(0.4, () => r.plant(8.6, 4.4, 0, 1.0, c.hot));
  },
  workshop(r) {
    const { c, main, second, third } = r;
    // Board with tools
    r.onB(c.plank, 0, 1.2, 7.2, 3.5, 6.1);
    r.shape('B', 2.2, 0, 4.9, c.dark, (x) => {
      x.rect(-0.12, -0.7, 0.24, 1.6);
      x.rect(-0.55, -0.9, 1.1, 0.42);
    });
    r.shape('B', 3.7, 0, 4.8, c.metal, path([-0.55, -0.7], [0.55, -0.7], [0.35, 0.75], [-0.35, 0.55]));
    r.shape('B', 3.7, 0, 4.8, c.hot, (x) => x.rect(-0.6, -1.0, 1.2, 0.36));
    r.shape('B', 5.1, 0, 4.8, c.metal, (x) => {
      x.rect(-0.12, -0.5, 0.24, 1.3);
      disc(0, -0.65, 0.4)(x);
      x.rect(-0.12, -1.2, 0.24, 0.55);
    });
    r.shape('B', 6.3, 0, 4.8, c.gold, path([-0.5, 0.7], [0.5, 0.7], [-0.5, -0.8]));
    // Shelf with tins
    r.box(c.wood, 0, 1.0, 3.5, 1.1, 6.8, 3.72);
    for (let i = 0; i < 6; i++) r.extra(0.2 + i * 0.11, () => (i % 2 ? r.can(c.cloth[i % c.cloth.length], 0.55, 1.6 + i * 0.92, 3.72, 4.6, 0.36) : r.box(c.cloth[i % c.cloth.length], 0.15, 1.3 + i * 0.92, 3.72, 0.9, 2.05 + i * 0.92, 4.5 + (i % 4) * 0.25)));
    // Bench
    r.box(c.wood, 1.3, 0.5, 2.2, 7.2, 2.7, 2.6);
    for (const [a, b] of [[1.4, 2.3], [6.8, 2.3], [6.8, 0.6]]) r.box(c.wood, a, b, 0, a + 0.35, b + 0.35, 2.2);
    r.box(second, 2.4, 1.0, 0, 4.2, 2.3, 1.7);
    if (r.fine) for (const z of [0.5, 1.05]) r.onB(c.pale, 2.31, 3.0, 3.6, z, z + 0.14);
    r.box(c.hot, 5.9, 2.0, 2.6, 6.7, 2.9, 3.1);
    r.box(c.metal, 5.9, 2.9, 2.65, 6.7, 3.1, 3.3);
    r.extra(0.4, () => {
      // A birdhouse in the making
      r.box(c.plank, 2.6, 0.9, 2.6, 3.9, 2.0, 3.6);
      r.poly(r.tone(main)[1], [at(2.4, 2.15, 3.55), at(4.1, 2.15, 3.55), at(3.25, 2.15, 4.4)]);
      r.poly(r.tone(main)[2], [at(4.1, 0.75, 3.55), at(4.1, 2.15, 3.55), at(3.25, 2.15, 4.4), at(3.25, 0.75, 4.4)]);
      r.shape('B', 3.25, 2.01, 3.15, c.dark, disc(0, 0, 0.25));
    });
    // Trestles with a plank
    for (const a of [4.2, 7.6]) {
      r.line(c.dark, 0.22, [a, 5.0, 0], [a, 5.6, 1.7], [a, 6.2, 0]);
    }
    r.box(c.plank, 3.4, 5.2, 1.7, 8.6, 6.1, 1.95);
    r.extra(0.3, () => {
      r.shape('B', 7.0, 5.9, 2.2, c.metal, path([-1.1, -0.5], [0.5, -0.75], [0.5, -0.2], [-1.1, -0.15]));
      r.box(c.hot, 7.4, 5.8, 2.0, 8.2, 6.0, 2.9);
    });
    // Tool chest
    r.box(main, 1.0, 7.4, 0.3, 2.8, 9.2, 2.6);
    for (let i = 0; i < 3; i++) {
      r.onA(r.tone(main)[1], 2.81, 7.55, 9.05, 0.45 + i * 0.7, 1.0 + i * 0.7);
      r.onA(c.pale, 2.82, 8.0, 8.6, 0.7 + i * 0.7, 0.82 + i * 0.7);
    }
    r.extra(0.55, () => r.stool(5.4, 8.2, third));
    if (r.fine) for (let i = 0; i < 9; i++) r.onFloor(c.gold, 0.01, 4 + ((i * 0.618) % 1) * 4.4, 4.2 + ((i * 0.618) % 1) * 4.4, 6.6 + ((i * 0.38) % 1) * 1.6, 6.75 + ((i * 0.38) % 1) * 1.6);
  },
  library(r) {
    const { c, main, second, third } = r;
    r.bookcase('A', 0.0, 7.0, 6.0, c.wood);
    r.bookcase('B', 1.2, 7.1, 6.0, c.wood);
    // Ladder
    r.extra(0.3, () => {
      for (const b of [4.4, 5.4]) r.line(r.tone(c.plank)[0], 0.18, [2.8, b, 0], [1.2, b, 5.6]);
      for (let i = 1; i < 8; i++) r.line(r.tone(c.plank)[1], 0.15, [2.8 - i * 0.2, 4.4, i * 0.7], [2.8 - i * 0.2, 5.4, i * 0.7]);
    });
    r.rug(3.6, 9.2, 3.4, 9.0, second, c.pale);
    // Armchair
    r.box(main, 3.9, 4.2, 0.4, 6.4, 6.9, 1.4);
    r.box(main, 3.9, 4.2, 1.4, 4.6, 6.9, 3.4);
    r.box(main, 4.6, 4.2, 1.4, 6.4, 4.8, 2.2);
    r.box(third, 4.65, 4.85, 1.4, 6.35, 6.25, 1.75);
    r.box(main, 4.6, 6.3, 1.4, 6.4, 6.9, 2.2);
    r.extra(0.25, () => {
      r.can(c.wood, 6.6, 2.7, 0, 1.6, 0.16);
      r.can(c.plank, 6.6, 2.7, 1.6, 1.8, 0.95);
      r.lamp(6.6, 2.7, 1.8, 1.4, c.gold);
    });
    r.extra(0.45, () => {
      [main, c.pale, third, c.hot].forEach((color, i) => r.box(color, 7.0 + (i % 2) * 0.12, 7.2, i * 0.33, 8.5 - (i % 3) * 0.1, 8.3, 0.33 + i * 0.33));
    });
    r.extra(0.6, () => {
      // Globe
      r.can(c.wood, 2.4, 8.5, 0, 0.18, 0.62, 0.5);
      r.line(c.wood, 0.18, [2.4, 8.5, 0.1], [2.4, 8.5, 1.1]);
      r.ball(c.water, 2.4, 8.5, 1.95, 0.82);
      const [x, y] = at(2.4, 8.5, 1.95);
      r.ctx.fillStyle = r.tone(c.green)[0];
      r.ctx.beginPath();
      r.ctx.ellipse(x - 0.25, y - 0.25, 0.42, 0.28, 0.6, 0, TAU);
      r.ctx.ellipse(x + 0.4, y + 0.35, 0.25, 0.36, 0.3, 0, TAU);
      r.ctx.fill();
    });
  },
  kitchen(r) {
    const { c, main, second, third } = r;
    r.window('A', 5.2, 7.0, 3.3, 5.6);
    // Fridge
    r.box(second, 0, 2.6, 0, 2.1, 4.7, 5.0);
    r.onA(r.tone(second)[1], 2.11, 2.7, 4.6, 3.2, 3.32);
    r.onA(c.pale, 2.12, 4.2, 4.4, 1.6, 2.9);
    r.onA(c.pale, 2.12, 4.2, 4.4, 3.6, 4.4);
    // Counter and stove
    r.box(main, 0, 0, 0, 4.3, 2.0, 2.5);
    r.box(c.pale, 0, 0, 2.5, 4.4, 2.15, 2.75);
    if (r.fine) for (const a of [2.5, 3.4]) r.onB(r.tone(main)[2], 2.01, a - 0.04, a + 0.04, 0.2, 2.3);
    r.box(c.metal, 4.4, 0, 0, 6.8, 2.1, 2.75);
    r.onB(c.dark, 2.11, 4.7, 6.5, 0.5, 1.7);
    r.onB(c.gold, 2.12, 5.0, 6.2, 0.7, 1.4);
    if (r.fine) for (let i = 0; i < 4; i++) r.shape('B', 4.85 + i * 0.5, 2.12, 2.3, c.hot, disc(0, 0, 0.13));
    r.onFloor(c.dark, 2.76, 4.6, 6.6, 0.3, 1.9);
    r.can(c.hot, 5.1, 1.1, 2.76, 3.6, 0.55);
    r.shape('floor', 5.1, 1.1, 3.62, third, disc(0, 0, 0.42));
    r.extra(0.35, () => r.can(c.metal, 6.2, 1.1, 2.76, 3.1, 0.42));
    // Hood and cupboards
    r.box(c.metal, 4.6, 0, 4.6, 6.6, 1.5, 4.95);
    r.box(c.metal, 5.2, 0, 4.95, 6.0, 0.9, 6.5);
    r.box(main, 0.9, 0, 4.1, 4.2, 1.1, 5.9);
    if (r.fine) for (const a of [2.0, 3.1]) r.onB(r.tone(main)[2], 1.11, a - 0.04, a + 0.04, 4.2, 5.8);
    r.extra(0.4, () => {
      r.can(c.gold, 2.6, 1.1, 2.75, 3.6, 0.34);
      r.ball(c.hot, 3.4, 1.3, 2.95, 0.24);
      r.ball(c.green, 3.7, 1.0, 2.95, 0.24);
    });
    // Table with stools
    r.stool(5.1, 4.7, third);
    r.extra(0.45, () => r.stool(3.8, 6.6, third));
    r.can(c.wood, 6.3, 6.5, 0, 2.2, 0.26);
    r.can(c.plank, 6.3, 6.5, 2.2, 2.5, 1.75);
    r.can(c.pale, 6.0, 6.2, 2.5, 2.62, 0.72);
    r.ball(c.gold, 5.85, 6.2, 2.85, 0.3);
    r.ball(c.hot, 6.3, 6.35, 2.85, 0.28);
    r.extra(0.55, () => r.can(second, 6.9, 7.2, 2.5, 3.1, 0.24));
    r.extra(0.65, () => r.stool(8.4, 7.4, third));
  },
  bedroom(r) {
    const { c, main, second, third } = r;
    r.window('B', 4.4, 6.8, 2.7, 5.4, true);
    r.extra(0.35, () => r.picture('A', 2.6, 3.9, 2.0, 1.7, 3));
    r.extra(0.45, () => {
      r.box(c.wood, 0.9, 0, 4.0, 3.4, 0.9, 4.2);
      r.books('B', 0.6, 1.1, 2.4, 4.2, 1.0, 2);
      r.ball(c.hot, 2.95, 0.45, 4.55, 0.32);
    });
    r.rug(3.0, 8.6, 5.4, 8.8, second, c.pale);
    // Bed
    r.box(c.wood, 0, 1.6, 0, 0.5, 5.4, 3.2);
    r.box(c.wood, 0.5, 1.7, 0.4, 7.0, 5.3, 1.0);
    r.box(c.pale, 0.55, 1.75, 1.0, 6.9, 5.25, 1.7);
    for (const b of [2.0, 3.65]) r.box(third, 0.7, b, 1.7, 1.9, b + 1.35, 2.15);
    r.box(main, 2.6, 1.65, 0.8, 7.0, 5.36, 1.95);
    r.box(c.pale, 2.3, 1.65, 1.5, 3.0, 5.37, 2.05);
    if (r.fine) for (let i = 0; i < 6; i++) r.onFloor(i % 2 ? c.pale : c.gold, 1.96, 3.7 + Math.floor(i / 2) * 1.1, 4.2 + Math.floor(i / 2) * 1.1, 2.4 + (i % 2) * 1.5, 2.9 + (i % 2) * 1.5);
    r.box(c.wood, 6.9, 1.6, 0, 7.2, 5.4, 1.7);
    // Bedside table with a lamp
    r.box(c.wood, 0.2, 5.8, 0, 1.6, 7.1, 1.6);
    r.shape('A', 1.61, 6.45, 0.95, c.gold, disc(0, 0, 0.14));
    r.lamp(0.9, 6.45, 1.6, 1.3, c.gold);
    r.extra(0.4, () => {
      r.box(third, 4.4, 6.6, 0.09, 5.5, 7.1, 0.4);
      r.box(third, 4.6, 7.4, 0.09, 5.7, 7.9, 0.4);
    });
    r.extra(0.6, () => {
      // Teddy bear on the blanket
      r.ball(c.plank, 5.9, 3.4, 2.4, 0.5);
      r.ball(c.plank, 5.9, 3.4, 3.15, 0.38);
      r.ball(c.plank, 5.9, 3.1, 3.5, 0.15);
      r.ball(c.plank, 5.9, 3.75, 3.5, 0.15);
    });
  },
  lounge(r) {
    const { c, main, second, third } = r;
    // Screen on a low cupboard
    r.box(c.wood, 0, 1.6, 0, 1.5, 6.6, 1.3);
    if (r.fine) for (const b of [3.25, 4.9]) r.onA(c.dark, 1.51, b - 0.04, b + 0.04, 0.15, 1.15);
    r.box(c.dark, 0.5, 2.1, 1.6, 0.8, 6.1, 4.1);
    r.onA(c.water, 0.81, 2.3, 5.9, 1.8, 3.9);
    r.onA(c.green, 0.82, 2.3, 5.9, 1.8, 2.4);
    r.shape('A', 0.83, 5.0, 3.3, c.gold, disc(0, 0, 0.35));
    r.extra(0.3, () => {
      r.picture('B', 2.0, 3.9, 1.7, 2.0, 0);
      r.picture('B', 4.2, 4.3, 2.2, 1.5, 2);
    });
    // Sofa
    r.box(main, 1.7, 0.3, 0.35, 7.0, 3.0, 1.35);
    r.box(main, 1.7, 0.3, 1.35, 7.0, 1.05, 3.2);
    r.box(main, 1.7, 1.05, 1.35, 2.4, 3.0, 2.1);
    for (const a of [2.45, 4.45]) r.box(second, a, 1.1, 1.35, a + 1.9, 2.95, 1.75);
    r.box(main, 6.35, 1.05, 1.35, 7.0, 3.0, 2.1);
    r.extra(0.35, () => {
      r.box(third, 2.6, 1.1, 1.75, 3.7, 1.5, 2.8);
      r.box(c.gold, 5.0, 1.1, 1.75, 6.1, 1.5, 2.8);
    });
    r.rug(3.0, 9.0, 4.1, 9.0, second, c.pale);
    // Table
    for (const [a, b] of [[4.3, 7.3], [7.3, 7.3], [7.3, 5.5]]) r.box(c.wood, a, b, 0.09, a + 0.25, b + 0.25, 1.1);
    r.box(c.plank, 4.1, 5.3, 1.1, 7.7, 7.7, 1.35);
    r.extra(0.3, () => {
      r.can(c.hot, 5.0, 6.1, 1.35, 1.85, 0.27);
      r.box(third, 5.9, 6.0, 1.35, 7.1, 6.9, 1.5);
      r.box(c.pale, 6.0, 6.1, 1.5, 7.0, 6.8, 1.62);
    });
    r.extra(0.45, () => r.lamp(8.4, 1.3, 0, 4.4, c.gold));
    r.extra(0.55, () => r.plant(1.5, 8.6, 0, 1.35, c.hot));
  },
  laundry(r) {
    const { c, main, second, third } = r;
    // Two machines
    for (const [i, a] of [1.4, 4.3].entries()) {
      const body = i ? second : c.pale;
      r.box(body, a, 0, 0, a + 2.6, 2.3, 3.2);
      r.shape('B', a + 1.3, 2.31, 1.35, c.metal, disc(0, 0, 0.98));
      r.shape('B', a + 1.3, 2.32, 1.35, c.dark, disc(0, 0, 0.78));
      r.shape('B', a + 1.3, 2.33, 1.35, i ? c.hot : c.water, (x) => x.arc(0, 0, 0.7, 0.15, Math.PI - 0.35));
      r.shape('B', a + 0.5, 2.31, 2.8, c.hot, disc(0, 0, 0.17));
      r.onB(c.dark, 2.31, a + 1.2, a + 2.2, 2.65, 2.95);
    }
    // Shelf with bottles
    r.box(c.wood, 1.2, 0, 4.5, 7.1, 1.0, 4.7);
    for (let i = 0; i < 6; i++) r.extra(0.2 + i * 0.1, () => {
      r.can(c.cloth[i % c.cloth.length], 1.8 + i * 0.92, 0.5, 4.7, 5.5 + (i % 2) * 0.2, 0.32);
      r.can(c.pale, 1.8 + i * 0.92, 0.5, 5.5 + (i % 2) * 0.2, 5.75 + (i % 2) * 0.2, 0.16);
    });
    // Shirts on a rail
    r.box(c.metal, 0.9, 0.6, 5.0, 1.1, 7.0, 5.15);
    [main, third, c.gold].forEach((color, i) => r.extra(0.2 + i * 0.12, () => {
      r.shape('A', 1.12, 1.6 + i * 2.05, 5.0, color, path([-0.25, 0], [0.25, 0], [0.95, 0.5], [0.72, 1.0], [0.5, 0.85], [0.5, 2.3], [-0.5, 2.3], [-0.5, 0.85], [-0.72, 1.0], [-0.95, 0.5]));
      if (i !== 1) r.shape('A', 1.13, 1.6 + i * 2.05, 5.0, c.pale, (x) => {
        x.rect(-0.5, 1.15, 1.0, 0.18);
        x.rect(-0.5, 1.6, 1.0, 0.18);
      });
    }));
    // Baskets with clothes
    const basket = (a: number, b: number, size: number, color: string) => {
      r.can(c.plank, a, b, 0, 1.3 * size, 0.85 * size, 1.05 * size);
      r.ball(color, a - 0.3 * size, b, 1.35 * size, 0.55 * size);
      r.ball(c.pale, a + 0.3 * size, b - 0.25 * size, 1.45 * size, 0.45 * size);
      r.ball(third, a + 0.2 * size, b + 0.4 * size, 1.35 * size, 0.42 * size);
    };
    basket(3.2, 5.0, 1.05, main);
    r.extra(0.45, () => basket(2.6, 8.2, 0.85, c.hot));
    // Ironing board
    r.line(c.metal, 0.2, [4.9, 6.9, 0], [7.6, 6.9, 2.4]);
    r.line(c.metal, 0.2, [7.6, 6.9, 0], [4.9, 6.9, 2.4]);
    r.box(second, 4.2, 6.2, 2.4, 8.4, 7.6, 2.62);
    r.extra(0.3, () => {
      r.box(c.hot, 6.7, 6.6, 2.62, 7.8, 7.2, 3.0);
      r.box(c.dark, 6.8, 6.8, 3.2, 7.6, 7.0, 3.4);
      r.box(c.dark, 6.8, 6.8, 3.0, 7.0, 7.0, 3.3);
    });
  },
  arcade(r) {
    const { c, main, second, third } = r;
    // A lit star on the wall
    r.extra(0.25, () => {
      for (const [size, color] of [[1.35, c.gold], [0.95, c.dark], [0.7, c.hot]] as const) {
        r.shape('A', 0, 5.7, 4.9, color, path(...Array.from({ length: 10 }, (_, i): Dot => [Math.sin((i / 10) * TAU) * size * (i % 2 ? 0.45 : 1), -Math.cos((i / 10) * TAU) * size * (i % 2 ? 0.45 : 1)])));
      }
    });
    const faces = [main, second, third];
    faces.forEach((color, i) => {
      if (i === 2 && r.furnishing < 0.4) return;
      const a = 0.6 + i * 2.2;
      r.box(color, a, 0, 0, a + 1.8, 1.9, 5.6);
      r.onB(c.gold, 1.91, a + 0.12, a + 1.68, 4.85, 5.45);
      r.onB(c.dark, 1.91, a + 0.15, a + 1.65, 2.9, 4.65);
      const screen = [c.water, c.hot, c.green][i];
      for (const [u, z, w] of [[0.35, 4.1, 0.3], [0.95, 4.2, 0.45], [0.55, 3.55, 0.7], [0.3, 3.1, 0.25], [1.15, 3.15, 0.3]]) r.onB(u > 0.5 && z > 4 ? c.pale : screen, 1.92, a + u, a + u + w, z, z + 0.26);
      r.box(color, a, 1.9, 1.9, a + 1.8, 3.0, 2.5);
      r.line(c.dark, 0.14, [a + 0.5, 2.4, 2.5], [a + 0.5, 2.4, 3.0]);
      r.ball(c.hot, a + 0.5, 2.4, 3.1, 0.2);
      for (const u of [1.05, 1.42]) r.can(c.gold, a + u, 2.45, 2.5, 2.6, 0.15);
      r.onB(c.dark, 1.91, a + 0.55, a + 1.25, 0.5, 1.4);
    });
    // Machine at the other wall
    r.box(second, 0, 2.6, 0, 1.9, 4.5, 5.2);
    r.onA(c.pale, 1.91, 2.75, 4.35, 4.45, 5.05);
    r.onA(c.dark, 1.91, 2.75, 4.35, 2.8, 4.3);
    r.shape('A', 1.92, 3.55, 3.55, c.gold, (x) => {
      x.moveTo(0, 0);
      x.arc(0, 0, 0.5, 0.6, TAU - 0.6);
      x.closePath();
    });
    r.box(second, 1.9, 2.6, 1.8, 2.8, 4.5, 2.35);
    r.ball(c.hot, 2.4, 3.3, 2.65, 0.2);
    if (r.fine) for (let i = 0; i < 16; i++) {
      const [a, b] = [3.6 + ((i * 0.618) % 1) * 5.8, 4.6 + ((i * 0.38 + 0.2) % 1) * 4.8];
      if (i % 2) r.shape('floor', a, b, 0.01, c.cloth[i % c.cloth.length], disc(0, 0, 0.2));
      else r.shape('floor', a, b, 0.01, c.cloth[i % c.cloth.length], path([-0.28, 0.2], [0.28, 0.2], [0, -0.3]));
    }
    r.extra(0.35, () => r.stool(1.8, 7.0, third));
    r.stool(5.1, 5.0, c.hot);
    // Table hockey
    r.extra(0.3, () => {
      r.box(main, 4.4, 6.6, 0.9, 8.6, 8.8, 1.7);
      r.onFloor(c.pale, 1.71, 4.65, 8.35, 6.85, 8.55);
      r.onFloor(c.hot, 1.72, 6.44, 6.56, 6.85, 8.55);
      r.shape('floor', 6.5, 7.7, 1.73, c.water, disc(0, 0, 0.45));
      r.can(c.gold, 5.4, 7.4, 1.72, 1.95, 0.22);
      r.can(c.dark, 7.5, 8.0, 1.72, 1.95, 0.22);
    });
  },
  observatory(r) {
    const { c, main, second, third } = r;
    // Star map
    r.shape('A', 0, 4.0, 3.9, c.gold, disc(0, 0, 2.1));
    r.shape('A', 0, 4.0, 3.9, c.dark, disc(0, 0, 1.9));
    const stars: Dot[] = [[-1.1, -0.7], [-0.4, -1.1], [0.2, -0.4], [1.0, -0.8], [1.2, 0.3], [0.3, 0.7], [-0.7, 0.9], [-1.2, 0.2]];
    r.plane('A', 0, 4.0, 3.9, (x) => {
      x.strokeStyle = c.pale;
      x.lineWidth = 0.07;
      x.beginPath();
      stars.forEach(([u, v], i) => (i === 0 || i === 5 ? x.moveTo(u, v) : x.lineTo(u, v)));
      x.stroke();
    });
    stars.forEach(([u, v], i) => r.shape('A', 0, 4.0, 3.9, i % 3 ? c.pale : c.gold, disc(u, v, 0.15 + (i % 3) * 0.04)));
    // Desk with papers
    r.window('B', 5.0, 7.0, 3.3, 5.6, true);
    r.box(c.wood, 1.2, 0.2, 2.1, 6.8, 2.2, 2.4);
    r.box(c.wood, 1.2, 0.3, 0, 2.8, 2.1, 2.1);
    r.box(c.wood, 6.4, 1.8, 0, 6.75, 2.15, 2.1);
    r.onFloor(c.pale, 2.41, 3.4, 5.0, 0.6, 1.8);
    r.onFloor(c.water, 2.42, 3.7, 4.7, 0.9, 1.5);
    r.extra(0.3, () => {
      r.books('B', 1.0, 1.4, 2.6, 2.4, 1.2, 4);
      r.lamp(5.9, 0.9, 2.4, 1.2, third);
    });
    r.shape('floor', 6.0, 6.4, 0.01, second, disc(0, 0, 2.9));
    r.shape('floor', 6.0, 6.4, 0.02, c.pale, disc(0, 0, 2.5));
    r.shape('floor', 6.0, 6.4, 0.03, second, disc(0, 0, 2.3));
    // Planets on a stand
    r.extra(0.4, () => {
      r.can(c.gold, 2.6, 8.2, 0, 0.2, 0.6, 0.45);
      r.line(c.gold, 0.14, [2.6, 8.2, 0], [2.6, 8.2, 2.6]);
      r.line(c.gold, 0.12, [1.4, 8.2, 2.3], [3.9, 8.2, 2.3]);
      r.ball(c.gold, 2.6, 8.2, 2.7, 0.5);
      r.ball(c.water, 1.4, 8.2, 2.45, 0.3);
      r.ball(c.hot, 3.9, 8.2, 2.45, 0.36);
    });
    // Telescope
    for (const [i, j] of [[-1.3, 0.2], [0.4, -1.2], [1.1, 1.1]]) r.line(r.tone(c.wood)[1], 0.28, [6.0, 6.4, 2.9], [6.0 + i, 6.4 + j, 0]);
    const [x, y] = at(6.0, 6.4, 3.4);
    r.ctx.save();
    r.ctx.translate(x, y);
    r.ctx.rotate(-0.72);
    const tube = (x0: number, x1: number, high: number, color: string) => {
      const [top, left, right] = r.tone(color);
      r.ctx.fillStyle = right;
      r.ctx.fillRect(x0, -high, x1 - x0, high * 2);
      r.ctx.fillStyle = left;
      r.ctx.fillRect(x0, -high, x1 - x0, high * 1.35);
      r.ctx.fillStyle = top;
      r.ctx.fillRect(x0, -high * 0.72, x1 - x0, high * 0.42);
    };
    tube(-2.9, -2.1, 0.24, c.dark);
    tube(-2.2, -0.9, 0.36, c.gold);
    tube(-1.0, 1.9, 0.54, main);
    tube(1.6, 3.0, 0.72, c.pale);
    r.ctx.fillStyle = c.glass;
    r.ctx.beginPath();
    r.ctx.ellipse(3.0, 0, 0.26, 0.72, 0, 0, TAU);
    r.ctx.fill();
    r.ctx.restore();
  },
  studio(r) {
    const { c, main, second, third } = r;
    r.window('B', 1.4, 4.4, 2.9, 5.9);
    r.extra(0.3, () => {
      r.picture('A', 1.0, 3.6, 2.2, 2.2, 0);
      r.picture('A', 3.8, 4.2, 1.5, 1.6, 2);
    });
    r.extra(0.55, () => r.picture('A', 5.8, 3.6, 1.2, 2.2, 4));
    // Canvases that lean on the wall
    for (const [i, color] of [third, main, c.pale].entries()) {
      const a = 5.2 + i * 0.35;
      r.poly(r.tone(c.plank)[0], [at(a, 0.2 + i * 0.35, 2.9 - i * 0.55), at(a + 2.2, 0.2 + i * 0.35, 2.9 - i * 0.55), at(a + 2.2, 0.3 + i * 0.35, 2.9 - i * 0.55), at(a, 0.3 + i * 0.35, 2.9 - i * 0.55)]);
      r.onB(color, 0.6 + i * 0.35, a, a + 2.2, 0, 2.9 - i * 0.55);
    }
    // Table with pots of paint
    r.box(c.wood, 0.3, 2.0, 1.9, 2.4, 6.4, 2.2);
    for (const [a, b] of [[2.0, 2.1], [2.0, 6.0], [0.4, 6.0]]) r.box(c.wood, a, b, 0, a + 0.3, b + 0.3, 1.9);
    for (let i = 0; i < 6; i++) {
      r.extra(0.2 + i * 0.1, () => {
        const [a, b] = [0.9 + (i % 2) * 0.8, 2.6 + i * 0.62];
        r.can(c.metal, a, b, 2.2, 2.85, 0.32);
        r.shape('floor', a, b, 2.86, c.cloth[i % c.cloth.length], disc(0, 0, 0.27));
      });
    }
    // Splashes on the floor
    for (let i = 0; i < 9; i++) {
      const [a, b, size] = [3.2 + ((i * 0.618) % 1) * 5.8, 3.4 + ((i * 0.38 + 0.1) % 1) * 5.8, 0.18 + (i % 4) * 0.12];
      r.shape('floor', a, b, 0.01, c.cloth[i % c.cloth.length], (x) => {
        disc(0, 0, size)(x);
        disc(size * 1.3, size * 0.4, size * 0.42)(x);
        disc(-size * 0.6, size * 1.2, size * 0.32)(x);
      });
    }
    // Easel with a painting
    r.line(c.dark, 0.24, [4.5, 4.1, 0], [5.6, 4.8, 5.4]);
    for (const a of [4.2, 7.0]) r.line(r.tone(c.wood)[0], 0.26, [a, 5.9, 0], [5.6, 5.0, 5.5]);
    r.box(c.wood, 3.8, 5.1, 1.7, 7.4, 5.7, 1.92);
    r.box(c.pale, 3.9, 5.1, 1.92, 7.3, 5.35, 4.7);
    r.onB(c.water, 5.36, 4.1, 7.1, 2.1, 4.5);
    r.onB(second, 5.37, 4.1, 7.1, 2.1, 2.8);
    r.shape('B', 6.2, 5.38, 3.75, c.gold, disc(0, 0, 0.42));
    r.shape('B', 4.1, 5.39, 2.1, main, path([0, 0], [0, -1.4], [0.7, -0.8], [1.3, -1.7], [2.3, 0]));
    r.extra(0.35, () => {
      r.stool(6.2, 7.8, c.hot, 1.8);
    });
    r.extra(0.5, () => {
      r.can(second, 3.4, 8.2, 0, 1.1, 0.5);
      for (const [i, j, color] of [[-0.2, 0, c.hot], [0.1, 0.1, c.gold], [0.2, -0.2, main]] as const) {
        r.line(c.wood, 0.12, [3.4, 8.2, 1.0], [3.4 + i, 8.2 + j, 2.2]);
        r.ball(color, 3.4 + i, 8.2 + j, 2.3, 0.16);
      }
    });
  },
  aquarium(r) {
    const { c, main, second, third } = r;
    // Tank on a stand
    r.box(c.wood, 0.8, 0.4, 0, 7.2, 3.0, 1.5);
    if (r.fine) for (const a of [2.9, 5.0]) r.onB(c.dark, 3.01, a - 0.04, a + 0.04, 0.15, 1.35);
    r.box(c.water, 0.9, 0.5, 1.5, 7.1, 2.9, 5.3);
    r.onFloor(c.pale, 5.31, 1.1, 6.9, 0.7, 2.7);
    r.onFloor(c.water, 5.32, 1.3, 6.7, 0.9, 2.5);
    r.onB(c.gold, 2.91, 0.95, 7.05, 1.5, 2.0);
    r.onA(c.gold, 7.11, 0.55, 2.85, 1.5, 2.0);
    const fish = (u: number, z: number, size: number, color: string, way: number) =>
      r.shape('B', u, 2.93, z, color, (x) => {
        x.ellipse(0, 0, size, size * 0.6, 0, 0, TAU);
        x.moveTo(-way * size * 0.7, 0);
        x.lineTo(-way * size * 1.6, -size * 0.6);
        x.lineTo(-way * size * 1.6, size * 0.6);
        x.closePath();
      });
    const weed = (u: number, high: number, color: string) =>
      r.shape('B', u, 2.92, 1.9, color, (x) => {
        x.moveTo(-0.16, 0);
        x.bezierCurveTo(-0.5, -high * 0.4, 0.3, -high * 0.6, -0.05, -high);
        x.bezierCurveTo(0.6, -high * 0.6, -0.1, -high * 0.4, 0.2, 0);
        x.closePath();
      });
    weed(1.6, 2.4, c.leaf);
    weed(2.1, 1.6, c.green);
    weed(6.4, 2.0, c.leaf);
    r.shape('B', 4.9, 2.92, 1.95, c.hot, (x) => {
      for (const [u, h] of [[-0.45, 0.9], [0, 1.3], [0.45, 0.8]]) x.roundRect(u - 0.13, -h, 0.26, h, 0.13);
    });
    fish(3.1, 4.3, 0.5, c.hot, 1);
    fish(5.4, 3.7, 0.42, c.gold, -1);
    r.extra(0.3, () => fish(4.2, 3.1, 0.34, c.pale, 1));
    r.extra(0.45, () => fish(2.2, 3.4, 0.3, c.gold, -1));
    r.extra(0.6, () => fish(6.2, 4.6, 0.28, c.pale, -1));
    if (r.fine) for (let i = 0; i < 5; i++) r.shape('B', 3.9 + (i % 2) * 0.22, 2.94, 3.6 + i * 0.35, c.pale, disc(0, 0, 0.09));
    // Shelf with bowls
    r.box(c.wood, 0, 3.6, 2.2, 1.3, 6.9, 2.45);
    for (const [i, b] of [4.3, 6.1].entries()) {
      if (i && r.furnishing < 0.4) continue;
      r.ball(c.glass, 0.65, b, 3.05, 0.62);
      r.shape('A', 1.2, b, 3.05, i ? c.gold : c.hot, (x) => {
        x.ellipse(0, 0, 0.24, 0.15, 0, 0, TAU);
        x.moveTo(-0.15, 0);
        x.lineTo(-0.42, -0.18);
        x.lineTo(-0.42, 0.18);
      });
    }
    r.extra(0.35, () => r.picture('A', 4.3, 4.6, 1.8, 1.5, 2));
    // Round bench
    r.shape('floor', 5.9, 6.7, 0.01, second, disc(0, 0, 2.7));
    r.can(main, 5.9, 6.7, 0, 1.2, 1.6);
    r.can(third, 5.9, 6.7, 1.2, 1.5, 1.68);
    r.extra(0.5, () => r.plant(5.9, 6.7, 1.5, 0.9, c.pale));
    r.extra(0.4, () => {
      r.can(c.metal, 2.4, 8.3, 0, 1.0, 0.5, 0.62);
      r.line(c.wood, 0.14, [2.4, 8.3, 0.7], [2.9, 8.3, 2.7]);
      r.shape('B', 2.95, 8.3, 2.95, c.pale, disc(0, 0, 0.45));
    });
  },
};

function drawShell(r: Room, wall: string, floor: string, trim: string, [finish, tiles]: readonly [Finish, Floor], doors: readonly [boolean, boolean], sky: string) {
  const { c } = r;
  const glassy = finish === 'glass';
  // Floor slab
  r.box(trim, -WALL, -WALL, -SLAB, SIDE, SIDE, 0);
  r.onFloor(floor, 0, 0, SIDE, 0, SIDE);
  if (tiles === 'boards') {
    for (let i = 0; i < 10; i++) if (i % 2) r.onFloor(lerpColor(floor, c.dark, 0.07), 0, i, i + 1, 0, SIDE);
    if (r.fine) for (let i = 0; i < 10; i++) r.line(lerpColor(r.tone(floor)[0], c.dark, 0.2), 0.05, [i, ((i * 3.7) % 7) + 1.5, 0], [i + 1, ((i * 3.7) % 7) + 1.5, 0]);
  } else if (tiles === 'checks') {
    for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) if ((i + j) % 2) r.onFloor(lerpColor(floor, wall, 0.55), 0, i * 2, i * 2 + 2, j * 2, j * 2 + 2);
  }
  // Walls: inside, then the cut edges
  const inner = finish === 'night' ? lerpColor(wall, c.dark, 0.62) : wall;
  r.onA(inner, 0, 0, SIDE, 0, TALL);
  r.onB(inner, 0, 0, SIDE, 0, TALL);
  const both = (color: string, u0: number, u1: number, z0: number, z1: number) => {
    r.onA(color, 0, u0, u1, z0, z1);
    r.onB(color, 0, u0, u1, z0, z1);
  };
  if (glassy) {
    for (let i = 0; i < 4; i++) for (const [z0, z1] of [[0.9, 3.5], [3.8, 6.3]]) both(i % 2 ? c.glass : lerpColor(c.glass, c.pale, 0.35), 0.3 + i * 2.45, 2.45 + i * 2.45, z0, z1);
  } else if (finish === 'stripes') {
    for (let i = 0; i < 7; i++) both(lerpColor(wall, c.pale, 0.3), 0.35 + i * 1.43, 1.0 + i * 1.43, 0, TALL);
  } else if (finish === 'tiles') {
    both(lerpColor(wall, c.pale, 0.6), 0, SIDE, 0, 3.6);
    if (r.fine) for (let i = 1; i < 10; i++) both(lerpColor(wall, c.pale, 0.25), i - 0.035, i + 0.035, 0, 3.6);
    if (r.fine) for (const z of [1.2, 2.4]) both(lerpColor(wall, c.pale, 0.25), 0, SIDE, z - 0.035, z + 0.035);
    both(trim, 0, SIDE, 3.6, 3.85);
  } else if (finish === 'panel') {
    both(lerpColor(wall, c.dark, 0.2), 0, SIDE, 0, 2.2);
    both(trim, 0, SIDE, 2.2, 2.42);
  } else if (finish === 'dots') {
    if (r.fine) for (let i = 0; i < 7; i++) for (let j = 0; j < 4; j++) {
      const [u, z] = [0.8 + i * 1.4 + (j % 2) * 0.7, 0.9 + j * 1.6];
      if (u > SIDE - 0.3) continue;
      r.shape('A', 0, u, z, lerpColor(wall, c.pale, 0.5), disc(0, 0, 0.2));
      r.shape('B', u, 0, z, lerpColor(wall, c.pale, 0.5), disc(0, 0, 0.2));
    }
  } else if (finish === 'night' && r.fine) {
    for (let i = 0; i < 12; i++) {
      const [u, z] = [((i * 0.618) % 1) * 9.4 + 0.3, 3 + ((i * 0.38) % 1) * 3.3];
      if (i % 2) r.shape('A', 0, u, z, c.pale, disc(0, 0, 0.09));
      else r.shape('B', u, 0, z, c.pale, disc(0, 0, 0.09));
    }
  }
  if (!glassy) both(trim, 0, SIDE, 0, 0.35);
  // Doorways where a stair comes in
  doors.forEach((open, i) => {
    if (!open) return;
    const quad = (color: string, u0: number, u1: number, z0: number, z1: number) => (i ? r.onB(color, 0, u0, u1, z0, z1) : r.onA(color, 0, u0, u1, z0, z1));
    quad(trim, 7.35, 9.45, 0, 4.6);
    const flat = (u: number, z: number) => (i ? at(u, 0, z) : at(0, u, z));
    r.poly(sky, [flat(7.6, 0), flat(9.2, 0), flat(9.2, 4.35), flat(7.6, 4.35)]);
  });
  const edge = lerpColor(wall, c.pale, 0.55);
  r.poly(r.tone(edge)[0], [at(-WALL, -WALL, TALL), at(SIDE, -WALL, TALL), at(SIDE, 0, TALL), at(0, 0, TALL), at(0, SIDE, TALL), at(-WALL, SIDE, TALL)]);
  r.poly(r.tone(edge)[2], [at(SIDE, -WALL, 0), at(SIDE, 0, 0), at(SIDE, 0, TALL), at(SIDE, -WALL, TALL)]);
  r.poly(r.tone(edge)[1], [at(-WALL, SIDE, 0), at(0, SIDE, 0), at(0, SIDE, TALL), at(-WALL, SIDE, TALL)]);
  // Light from a window falls on the floor
  if (finish !== 'night') {
    r.ctx.fillStyle = withAlpha(c.pale, 0.16);
    r.ctx.beginPath();
    for (const [i, [a, b]] of ([[4.4, 0], [6.8, 0], [9.6, 6.4], [7.2, 6.4]] as Dot[]).entries()) {
      const [x, y] = at(a, b, 0);
      if (i) r.ctx.lineTo(x, y);
      else r.ctx.moveTo(x, y);
    }
    r.ctx.fill();
  }
}

/** Distance between two rooms on the lattice, and the length of one unit of a room. */
const PITCH = 18.8;
const UNIT = 0.0325;

// scheme-mode: semantic — bg as the air, foregrounds as walls, cloth, wood, leaves and water by hue
export const isometricRoomBoxes: PatternGenerator = {
  name: 'isometric-room-boxes',
  displayName: 'Isometric Room Boxes',
  description:
    'Open little rooms like dollhouse boxes in isometric view: a music room, greenhouse, bath, workshop, library, kitchen, bedroom, arcade, observatory, aquarium and painting studio, with furniture, cats and dogs, and stairs between them.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const roomSize = getParam(options, paramDefs, 'roomSize');
    const roomMix = Math.round(getParam(options, paramDefs, 'roomMix'));
    const furnishing = getParam(options, paramDefs, 'furnishing');
    const granularity = getParam(options, paramDefs, 'granularity');

    const scene = rolls(rand, 6);
    const place = forkPlaces(rand);

    // ── Colours ──
    const light = (color: string) => contrastRatio(color, '#000000');
    const seen = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.25);
    const pool = seen.length > 0 ? seen : [contrastingColor(bg, [...fgColors, '#808080'], 1.5)];
    const sorted = [bg, ...pool].sort((p, q) => light(p) - light(q));
    const pale = lerpColor(sorted[sorted.length - 1], '#ffffff', 0.35);
    let dark = lerpColor(sorted[0], '#000000', 0.1);
    for (let i = 0; i < 6 && contrastRatio(dark, pale) < 7; i++) dark = lerpColor(dark, '#000000', 0.25);
    const rich = pool.length > 2;
    const only = pool[0];
    const lively = pool.filter((color) => contrastRatio(color, dark) >= 1.7);
    const base = lively.length > 1 ? lively : pool;
    const hue = (degrees: number, tint: number, without?: string) => (rich ? nearestHue(without ? withoutColor(base, without) : base, degrees) : lerpColor(lerpColor(only, dark, 0.2), pale, tint));
    const cloth = rich ? base : [0.05, 0.25, 0.45, 0.62, 0.78].map((t) => lerpColor(lerpColor(only, dark, 0.2), pale, t));
    const gold = hue(45, 0.72);
    const hot = hue(4, 0.15, gold);
    const green = hue(130, 0.4);
    const water = hue(205, 0.55, green);
    const shades: Shades = {
      wood: lerpColor(rich ? nearestHue(base, 28) : only, dark, 0.5),
      plank: lerpColor(rich ? nearestHue(base, 32) : only, pale, 0.42),
      metal: lerpColor(pale, dark, 0.3),
      dark: lerpColor(dark, pale, 0.06),
      pale,
      green,
      leaf: lerpColor(green, dark, 0.28),
      water: lerpColor(water, pale, 0.12),
      glass: lerpColor(water, pale, 0.68),
      gold,
      hot,
      cloth,
    };
    const tones = new Map<string, Tone>();
    const tone = (color: string): Tone => {
      const known = tones.get(color);
      if (known) return known;
      const made: Tone = [lerpColor(color, pale, 0.12), lerpColor(color, dark, 0.1), lerpColor(color, dark, 0.27)];
      tones.set(color, made);
      return made;
    };
    const swapped = (color: string): Tone => {
      const [top, left, right] = tone(color);
      return [top, right, left];
    };
    /** Walls stay clear of the air around them. */
    const walls = cloth.map((color) => {
      const soft = lerpColor(color, pale, 0.3);
      return contrastRatio(soft, bg) < 1.35 ? lerpColor(color, contrastRatio(color, bg) < 1.35 ? (light(bg) > 5 ? dark : pale) : dark, 0.12) : soft;
    });

    const unit = Math.min(width, height) / granularity;
    const scale = unit * UNIT;
    const px = 1 / scale;
    const [halfW, halfH] = [width / 2 / scale, height / 2 / scale];
    const inPicture = pictureTest({ width, height }, { unit: scale });
    const shift = at((scene[0] - 0.5) * 3 - SIDE / 2, (scene[1] - 0.5) * 3 - SIDE / 2, 2.4);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(scale, scale);
    ctx.translate(shift[0], shift[1]);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const heightOf = (i: number, j: number) => (Math.floor(place(1, i, j)() * 3) - 1) * 1.7;
    const stairs = (i: number, j: number, axis: number) => place(2, i, j, axis)() < 0.4;
    const kindsStart = Math.floor(scene[2] * KINDS.length);
    // Neighbours on every side get another kind of room, however few kinds there are
    const [stepI, stepJ] = roomMix > 7 ? [3, 2] : [1, roomMix < 5 ? 2 : 3];
    const reach = Math.ceil((halfW / SLOPE + halfH * 2) / PITCH) + 2;
    const shadow = lerpColor(bg, dark, light(bg) > 4 ? 0.09 : 0.45);
    for (let sum = -reach * 2; sum <= reach * 2; sum++) {
      for (let i = -reach; i <= reach; i++) {
        const j = sum - i;
        if (Math.abs(j) > reach) continue;
        const [a, b, z] = [i * PITCH, j * PITCH, heightOf(i, j)];
        const [x, y] = at(a + SIDE / 2, b + SIDE / 2, z + 2);
        if (!inPicture(x + shift[0], y + shift[1], 15)) continue;
        const roll = rolls(place(3, i, j), 14);
        const kind = KINDS[wrapIndex(kindsStart + wrapIndex(i * stepI + j * stepJ, roomMix) * 5, KINDS.length)];
        const wallIndex = wrapIndex(i * 2 + j * 3 + Math.floor(scene[3] * 9), walls.length);
        const wall = walls[wallIndex];
        const others = withoutColor(cloth, cloth[wallIndex]);
        const main = others[wrapIndex(Math.floor(roll[1] * others.length), others.length)];
        const second = others[wrapIndex(Math.floor(roll[1] * others.length) + 1 + Math.floor(roll[2] * 2), others.length)];
        const third = others[wrapIndex(Math.floor(roll[1] * others.length) + 3, others.length)];
        const flip = roll[3] < 0.5;
        const doorA = stairs(i - 1, j, 0);
        const doorB = stairs(i, j - 1, 1);

        // A soft shade far below makes the room float
        const drop = [at(a, b, -7), at(a + SIDE, b, -7), at(a + SIDE, b + SIDE, -7), at(a, b + SIDE, -7)];
        ctx.fillStyle = shadow;
        ctx.beginPath();
        drop.forEach(([u, v], n) => (n ? ctx.lineTo(u, v) : ctx.moveTo(u, v)));
        ctx.fill();

        const [cx, cy] = at(a + SIDE / 2, b + SIDE / 2, z);
        const [ox, oy] = at(SIDE / 2, SIDE / 2, 0);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(roomSize * (flip ? -1 : 1), roomSize);
        ctx.translate(-ox, -oy);
        const room = new Room(ctx, shades, main, second, third, flip ? swapped : tone, roll, furnishing, px / roomSize < 0.17, (px / roomSize) * 0.7);
        const woodFloor = lerpColor(shades.plank, pale, 0.12);
        const [finish, tiles] = FINISH[kind];
        const floor = tiles === 'boards' ? woodFloor : tiles === 'checks' ? lerpColor(pale, main, 0.1) : lerpColor(second, pale, finish === 'night' ? 0.05 : 0.5);
        const trim = lerpColor(cloth[wallIndex], dark, 0.42);
        drawShell(room, kind === 'greenhouse' ? lerpColor(shades.green, pale, 0.72) : wall, finish === 'night' ? lerpColor(floor, dark, 0.45) : floor, trim, [finish, tiles], flip ? [doorB, doorA] : [doorA, doorB], bg);
        FURNITURE[kind](room);
        if (roll[4] < 0.72) room.pet(8.0, 8.3 + roll[5] * 0.4, 0, [shades.gold, pale, shades.wood, shades.plank, hot][Math.floor(roll[6] * 5)], roll[7]);
        ctx.restore();

        // Steps that hang in the air on the way to the next room
        const step = new Room(ctx, shades, main, second, third, tone, roll, 1, true, px * 0.7);
        const margin = (SIDE * (1 - roomSize)) / 2;
        for (const axis of [0, 1]) {
          if (!stairs(i, j, axis)) continue;
          const to = axis ? heightOf(i, j + 1) : heightOf(i + 1, j);
          const [from, until] = [SIDE - margin + 0.35, PITCH + margin - 0.6];
          const count = 7;
          const middle = SIDE / 2 + (8.4 - SIDE / 2) * roomSize;
          const color = cloth[wrapIndex(wallIndex + 2, cloth.length)];
          for (let n = 0; n < count; n++) {
            const [p, q] = [mix(from, until, n / count), mix(from, until, (n + 0.72) / count)];
            const level = mix(z, to, (n + 1) / (count + 0.5));
            if (axis) step.box(color, a + middle - 0.85, b + p, level - 0.55, a + middle + 0.85, b + q, level);
            else step.box(color, a + p, b + middle - 0.85, level - 0.55, a + q, b + middle + 0.85, level);
          }
        }
      }
    }
    ctx.restore();
  },
};
