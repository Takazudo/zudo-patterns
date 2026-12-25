import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stairSize', label: 'Stair Size', min: 0.7, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'impossible', label: 'Impossible (a little to a lot)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'walkers', label: 'Walkers', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
const C = Math.cos(Math.PI / 6);
/** Side of one building block, as a share of the canvas's short side. */
const BLOCK = 0.17;
/** Distance between two impossible buildings, in blocks. */
const HERO_X = 6.6;
const HERO_Y = 5;
type Ctx = CanvasRenderingContext2D;
type Vec = readonly [number, number, number];
/** Colours of the faces that look along +x (right), +y (left) and +z (up). */
type Tones = readonly [string, string, string];

const mod = (value: number, by: number) => ((value % by) + by) % by;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const project = (x: number, y: number, z: number): [number, number] => [(x - y) * C, (x + y) / 2 - z];

interface Look {
  bg: string;
  ink: string;
  pale: string;
  water: string;
  leaf: string;
  glow: string;
  /** Blocks are large enough for shutters, glazing bars and floor tiles. */
  fine: boolean;
  brights: string[];
  skins: string[];
  town: Tones[];
  heroes: Tones[];
}

/**
 * Draws solids seen from one corner. A turn by 120 degrees swaps the three axes
 * and nothing else, so the same house can be drawn with any of the three
 * directions as its up. The light does not turn: `tones` belong to the picture.
 */
class Solid {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    readonly tones: Tones,
    readonly turn = 0,
    readonly mirror = false,
  ) {}

  tone(axis: number): string {
    const own = this.mirror && axis < 2 ? 1 - axis : axis;
    return this.tones[(own + this.turn) % 3];
  }

  poly(color: string, points: readonly Vec[]) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const point of points) ctx.lineTo(...project(...point));
    ctx.closePath();
    ctx.fill();
  }

  box(x: number, y: number, z: number, w: number, d: number, h: number) {
    this.poly(this.tone(2), [[x, y, z + h], [x + w, y, z + h], [x + w, y + d, z + h], [x, y + d, z + h]]);
    this.poly(this.tone(0), [[x + w, y, z], [x + w, y + d, z], [x + w, y + d, z + h], [x + w, y, z + h]]);
    this.poly(this.tone(1), [[x, y + d, z], [x + w, y + d, z], [x + w, y + d, z + h], [x, y + d, z + h]]);
  }

  /**
   * Draw flat on a wall: u goes to the right, v goes up, in blocks. `side` 0 is
   * the wall that looks along +x, 1 the one that looks along +y. `into` is the
   * way into the wall along u; along v it is always 1.
   */
  wall(side: 0 | 1, x: number, y: number, z: number, draw: (into: number) => void) {
    const { ctx } = this;
    const [px, py] = project(x, y, z);
    ctx.save();
    ctx.transform(C, side === 0 ? -0.5 : 0.5, 0, -1, px, py);
    draw(side === 0 ? -1 : 1);
    ctx.restore();
  }

  /** Draw flat on the ground. Straight down is (1, 1) there. */
  ground(x: number, y: number, z: number, draw: () => void) {
    const { ctx } = this;
    const [px, py] = project(x, y, z);
    ctx.save();
    ctx.transform(C, 0.5, -C, 0.5, px, py);
    draw();
    ctx.restore();
  }
}

// ── On the walls ────────────────────────────────────────────────────────────

/** An opening with a visible thickness of the wall, seen from above. */
function opening(solid: Solid, side: 0 | 1, into: number, shape: () => void, foot: readonly [number, number, number], depth: number, inside: string) {
  const { ctx } = solid;
  const [left, right, base] = foot;
  ctx.save();
  ctx.beginPath();
  shape();
  ctx.clip();
  ctx.fillStyle = solid.tone(1 - side);
  ctx.fillRect(left - 1, base - 1, right - left + 2, 3);
  ctx.save();
  ctx.translate(into * depth, depth);
  ctx.fillStyle = inside;
  ctx.beginPath();
  shape();
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = solid.tone(2);
  ctx.beginPath();
  ctx.moveTo(left, base);
  ctx.lineTo(right, base);
  ctx.lineTo(right + into * depth, base + depth);
  ctx.lineTo(left + into * depth, base + depth);
  ctx.fill();
  ctx.restore();
}

function archShape(ctx: Ctx, u: number, v: number, w: number, h: number) {
  ctx.moveTo(u, v);
  ctx.lineTo(u + w, v);
  ctx.lineTo(u + w, v + h - w / 2);
  ctx.arc(u + w / 2, v + h - w / 2, w / 2, 0, Math.PI);
  ctx.closePath();
}

function arch(solid: Solid, side: 0 | 1, into: number, u: number, v: number, w: number, h: number, inside: string) {
  opening(solid, side, into, () => archShape(solid.ctx, u, v, w, h), [u, u + w, v], w * 0.32, inside);
}

function windowHole(solid: Solid, side: 0 | 1, into: number, u: number, v: number, w: number, h: number, lit: string, shutters: string | null) {
  const { ctx, look } = solid;
  if (shutters && look.fine) {
    ctx.fillStyle = shutters;
    ctx.fillRect(u - w * 0.5, v, w * 0.4, h);
    ctx.fillRect(u + w * 1.1, v, w * 0.4, h);
  }
  opening(solid, side, into, () => ctx.rect(u, v, w, h), [u, u + w, v], w * 0.2, lit);
  if (!look.fine) return;
  ctx.strokeStyle = shutters ?? look.ink;
  ctx.lineWidth = 0.014;
  ctx.beginPath();
  ctx.moveTo(u + w / 2 + into * w * 0.2, v + w * 0.2);
  ctx.lineTo(u + w / 2 + into * w * 0.2, v + h);
  ctx.stroke();
}

function door(solid: Solid, side: 0 | 1, into: number, u: number, v: number, w: number, h: number, color: string, ajar: boolean) {
  const { ctx, look } = solid;
  ctx.fillStyle = solid.tone(2);
  ctx.beginPath();
  archShape(ctx, u - w * 0.14, v, w * 1.28, h + w * 0.14);
  ctx.fill();
  arch(solid, side, into, u, v, w, h, ajar ? look.glow : color);
  if (ajar) return;
  ctx.fillStyle = look.glow;
  ctx.beginPath();
  ctx.arc(u + w * (into > 0 ? 0.78 : 0.4), v + h * 0.45, w * 0.07, 0, TAU);
  ctx.fill();
}

function decorateWall(solid: Solid, side: 0 | 1, x: number, y: number, z: number, size: number, random: Rand) {
  const { look } = solid;
  const [kind, tint, lit, shut, extra] = Array.from({ length: 5 }, random);
  const face = solid.tone(side);
  const dark = contrastingColor(face, [lerpColor(face, look.ink, 0.72), look.ink, look.pale], 1.7);
  const color = contrastingColor(face, [pick(look.brights, tint), look.pale, look.ink], 1.5);
  const light = (roll: number) => (roll < 0.45 ? contrastingColor(face, [look.glow, look.pale], 1.25) : dark);
  // Walls are drawn from the lower left corner as seen from outside.
  const start: Vec = side === 0 ? [x, y + size, z] : [x, y, z];
  solid.wall(side, ...start, (into) => {
    const { ctx } = solid;
    ctx.scale(size, size);
    if (kind < 0.3) {
      // Arcade
      const count = size > 1 ? 3 : 2;
      const w = 0.78 / count;
      for (let i = 0; i < count; i++) arch(solid, side, into, 0.11 + i * (w + (0.78 - count * w * 0.8) / (count - 1) - w * 0.2), 0.08, w * 0.8, 0.74, dark);
      ctx.fillStyle = solid.tone(2);
      ctx.fillRect(0, 0.88, 1, 0.035);
    } else if (kind < 0.55) {
      door(solid, side, into, extra < 0.5 ? 0.16 : 0.52, 0, 0.3, 0.6, color, lit < 0.35);
      windowHole(solid, side, into, extra < 0.5 ? 0.64 : 0.2, 0.4, 0.16, 0.24, light(shut), size > 1 ? color : null);
    } else if (kind < 0.78) {
      for (const [i, u] of [0.2, 0.64].entries()) {
        for (const [j, v] of (size > 1 ? [0.14, 0.58] : [0.38]).entries()) windowHole(solid, side, into, u, v, 0.16, 0.27, light((lit + i * 0.37 + j * 0.53) % 1), shut < 0.6 ? color : null);
      }
    } else {
      arch(solid, side, into, 0.24, 0, 0.52, 0.8, dark);
      if (size > 1) {
        ctx.fillStyle = color;
        for (const u of [0.06, 0.84]) ctx.fillRect(u, 0.34, 0.1, 0.36);
      }
    }
  });
}

// ── On the floors ───────────────────────────────────────────────────────────

/** Steps that climb away from the viewer, towards -y. */
function stairs(solid: Solid, x: number, y: number, z: number, w: number, size: number, steps: number) {
  const s = size / steps;
  for (let i = steps - 1; i >= 0; i--) {
    const [near, top] = [y + size - i * s, z + (i + 1) * s];
    solid.poly(solid.tone(2), [[x, near - s, top], [x + w, near - s, top], [x + w, near, top], [x, near, top]]);
    solid.poly(solid.tone(1), [[x, near, top - s], [x + w, near, top - s], [x + w, near, top], [x, near, top]]);
  }
  const side: Vec[] = [[x + w, y, z]];
  for (let i = steps - 1; i >= 0; i--) side.push([x + w, y + size - (i + 1) * s, z + (i + 1) * s], [x + w, y + size - i * s, z + (i + 1) * s]);
  side.push([x + w, y + size, z]);
  solid.poly(solid.tone(0), side);
}

/** Someone out for a walk. Feet at the origin, one unit tall. */
function walker(solid: Solid, x: number, y: number, z: number, tall: number, random: Rand) {
  const { ctx, look } = solid;
  const [coatRoll, legRoll, skinRoll, face, kind, stride, hat] = Array.from({ length: 7 }, random);
  const floor = solid.tone(2);
  const coat = contrastingColor(floor, [pick(look.brights, coatRoll), pick(look.brights, (coatRoll + 0.37) % 1), pick(look.brights, (coatRoll + 0.71) % 1), look.ink, look.pale], 1.7);
  const legs = contrastingColor(floor, [pick([look.ink, ...look.brights], legRoll), look.ink, look.pale], 2.2);
  const skin = contrastingColor(coat, [pick(look.skins, skinRoll), ...look.skins, look.pale, look.ink], 1.35);
  const top = contrastingColor(skin, [look.ink, look.pale], 1.8);
  solid.ground(x, y, z, () => {
    ctx.fillStyle = withAlpha(look.ink, 0.28);
    ctx.beginPath();
    ctx.ellipse(-tall * 0.08, tall * 0.08, tall * 0.26, tall * 0.13, 0, 0, TAU);
    ctx.fill();
  });
  const [px, py] = project(x, y, z);
  ctx.save();
  ctx.translate(px, py);
  ctx.scale(face < 0.5 ? tall : -tall, tall);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const step = 0.1 + stride * 0.09;
  const line = (color: string, width: number, points: readonly (readonly [number, number])[]) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    for (const point of points) ctx.lineTo(...point);
    ctx.stroke();
  };
  line(legs, 0.1, [[0, -0.4], [-step * 0.3, -0.2], [-step, -0.02]]);
  line(legs, 0.1, [[0, -0.4], [step * 0.8, -0.22], [step * 0.9, 0]]);
  ctx.fillStyle = coat;
  ctx.beginPath();
  ctx.moveTo(-0.07, -0.72);
  ctx.quadraticCurveTo(0.02, -0.79, 0.09, -0.71);
  ctx.lineTo(kind < 0.4 ? 0.2 : 0.12, kind < 0.4 ? -0.24 : -0.36);
  ctx.lineTo(kind < 0.4 ? -0.2 : -0.12, kind < 0.4 ? -0.24 : -0.36);
  ctx.closePath();
  ctx.fill();
  const sleeve = lerpColor(coat, contrastingColor(coat, [look.ink, look.pale], 1.6), 0.3);
  if (kind > 0.72) {
    // Under an umbrella
    line(sleeve, 0.075, [[0.02, -0.66], [0.14, -0.54], [0.2, -0.68]]);
    line(top, 0.025, [[0.2, -0.56], [0.2, -1.24]]);
    ctx.fillStyle = contrastingColor(floor, [pick(look.brights, (coatRoll + 0.4) % 1), look.ink], 1.6);
    ctx.beginPath();
    ctx.moveTo(-0.2, -1.04);
    ctx.quadraticCurveTo(-0.12, -1.36, 0.2, -1.36);
    ctx.quadraticCurveTo(0.52, -1.36, 0.6, -1.04);
    ctx.quadraticCurveTo(0.5, -1.12, 0.4, -1.04);
    ctx.quadraticCurveTo(0.3, -1.12, 0.2, -1.04);
    ctx.quadraticCurveTo(0.1, -1.12, 0, -1.04);
    ctx.quadraticCurveTo(-0.1, -1.12, -0.2, -1.04);
    ctx.fill();
  } else {
    line(sleeve, 0.075, [[0.02, -0.66], [0.13, -0.52], [0.2, -0.44]]);
    if (kind > 0.45) {
      ctx.fillStyle = top;
      ctx.fillRect(0.12, -0.43, 0.17, 0.13);
    }
  }
  ctx.fillStyle = skin;
  ctx.beginPath();
  ctx.arc(0.03, -0.88, 0.105, 0, TAU);
  ctx.fill();
  ctx.fillStyle = hat < 0.5 ? top : contrastingColor(skin, [coat, top], 1.5);
  ctx.beginPath();
  if (hat < 0.5) {
    ctx.arc(0.01, -0.9, 0.125, Math.PI * 0.75, Math.PI * 1.9);
  } else {
    ctx.roundRect(-0.13, -0.98, 0.32, 0.05, 0.02);
    ctx.roundRect(-0.07, -1.12, 0.19, 0.16, 0.03);
  }
  ctx.fill();
  ctx.restore();
}

function pottedTree(solid: Solid, x: number, y: number, z: number, tall: number, random: Rand) {
  const { ctx, look } = solid;
  const [kind, tint] = [random(), random()];
  const floor = solid.tone(2);
  const leaf = contrastingColor(floor, [look.leaf, look.ink, look.pale], 1.5);
  const dark = lerpColor(leaf, look.ink, 0.35);
  const [px, py] = project(x, y, z);
  ctx.save();
  ctx.translate(px, py);
  ctx.scale(tall, tall);
  ctx.fillStyle = withAlpha(look.ink, 0.25);
  ctx.beginPath();
  ctx.ellipse(-0.08, 0.02, 0.3, 0.13, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = dark;
  ctx.fillRect(-0.035, -0.5, 0.07, 0.3);
  for (const [paint, shift] of [[dark, 0], [leaf, -0.05]] as const) {
    ctx.fillStyle = paint;
    ctx.beginPath();
    if (kind < 0.5) ctx.arc(shift, -0.72 + shift * 0.6, 0.3 + shift * 0.6, 0, TAU);
    else {
      ctx.moveTo(shift * 0.6, -1.25);
      ctx.quadraticCurveTo(0.34 + shift * 3, -0.6, 0.22 + shift * 3, -0.36);
      ctx.quadraticCurveTo(0, -0.26, -0.22, -0.36);
      ctx.quadraticCurveTo(-0.32, -0.6, shift * 0.6, -1.25);
    }
    ctx.fill();
  }
  ctx.fillStyle = contrastingColor(floor, [pick(look.brights, tint), look.ink, look.pale], 1.5);
  ctx.beginPath();
  ctx.moveTo(-0.17, -0.24);
  ctx.lineTo(0.17, -0.24);
  ctx.lineTo(0.12, 0.03);
  ctx.quadraticCurveTo(0, 0.08, -0.12, 0.03);
  ctx.fill();
  ctx.restore();
}

/** A door in the floor, open, with light and a ladder below. */
function trapdoor(solid: Solid, x: number, y: number, z: number, size: number, tint: number) {
  const { ctx, look } = solid;
  const floor = solid.tone(2);
  const color = contrastingColor(floor, [pick(look.brights, tint), look.ink, look.pale], 1.6);
  const [a, b, w, d] = [x + size * 0.3, y + size * 0.26, size * 0.44, size * 0.5];
  solid.ground(a, b, z, () => {
    ctx.fillStyle = lerpColor(color, floor, 0.3);
    ctx.fillRect(-0.04 * size, -0.04 * size, w + 0.08 * size, d + 0.08 * size);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, w, d);
    ctx.clip();
    ctx.fillStyle = contrastingColor(floor, [look.glow, look.pale, look.ink], 1.3);
    ctx.fillRect(0, 0, w, d);
    const deep = size * 0.16;
    ctx.fillStyle = solid.tone(1);
    ctx.beginPath();
    for (const [u, v] of [[0, 0], [w, 0], [w + deep, deep], [deep, deep]]) ctx.lineTo(u, v);
    ctx.fill();
    ctx.fillStyle = solid.tone(0);
    ctx.beginPath();
    for (const [u, v] of [[0, 0], [0, d], [deep, d + deep], [deep, deep]]) ctx.lineTo(u, v);
    ctx.fill();
    ctx.restore();
  });
  // The leaf stands up along the far edge.
  solid.poly(color, [[a, b, z], [a, b + d, z], [a - size * 0.12, b + d, z + size * 0.42], [a - size * 0.12, b, z + size * 0.42]]);
  solid.poly(lerpColor(color, look.ink, 0.35), [[a - size * 0.04, b + d * 0.62, z + size * 0.14], [a - size * 0.04, b + d * 0.86, z + size * 0.14], [a - size * 0.06, b + d * 0.86, z + size * 0.2], [a - size * 0.06, b + d * 0.62, z + size * 0.2]]);
}

function decorateFloor(solid: Solid, x: number, y: number, z: number, size: number, random: Rand) {
  const { ctx } = solid;
  const [kind, tint, spot] = [random(), random(), random()];
  if (kind < 0.24) trapdoor(solid, x, y, z, size, tint);
  else if (kind < 0.6) {
    const tile = lerpColor(solid.tone(2), solid.tone(1), 0.34);
    if (solid.look.fine) solid.ground(x, y, z, () => {
      ctx.fillStyle = tile;
      ctx.beginPath();
      const n = size > 1 ? 6 : 4;
      for (let i = 0; i < n * n; i++) if ((i + Math.floor(i / n)) % 2 === 0) ctx.rect(((i % n) * size) / n, (Math.floor(i / n) * size) / n, size / n, size / n);
      ctx.fill();
    });
    pottedTree(solid, x + size * (0.24 + spot * 0.16), y + size * 0.3, z, 0.46 * Math.sqrt(size), random);
  } else if (kind < 0.8) {
    pottedTree(solid, x + size * 0.22, y + size * 0.72, z, 0.4 * Math.sqrt(size), random);
    pottedTree(solid, x + size * 0.76, y + size * 0.2, z, 0.4 * Math.sqrt(size), random);
  }
}

/** A paper boat on the stream. The stream runs along x where it climbs a wall. */
function boat(solid: Solid, climbing: boolean, color: string) {
  const { look } = solid;
  const at = (along: number, across: number, up: number): Vec => (climbing ? [0.5 + along, 0.5 + across, up] : [0.5 + across, 0.5 + along, up]);
  const hull = contrastingColor(look.water, [look.pale, look.ink], 1.6);
  solid.poly(lerpColor(hull, look.ink, 0.3), [at(-0.34, 0, 0.16), at(-0.2, 0, 0), at(0.2, 0, 0), at(0.34, 0, 0.16), at(0, -0.12, 0.13)]);
  solid.poly(contrastingColor(look.water, [color, look.pale], 1.4), [at(-0.17, 0, 0.12), at(0, 0, 0.44), at(0.17, 0, 0.12)]);
  solid.poly(hull, [at(-0.34, 0, 0.16), at(-0.2, 0.05, 0), at(0.2, 0.05, 0), at(0.34, 0, 0.16), at(0, 0.12, 0.1)]);
}

// ── The impossible buildings ────────────────────────────────────────────────

/**
 * Three beams at right angles to each other that still close to a triangle. The
 * three visible sides are the same L, turned by 120 degrees.
 */
function impossibleTriangle(solid: Solid, n: number, t: number, walkers: (count: number) => boolean, random: Rand) {
  const { ctx, look } = solid;
  const L: readonly (readonly [number, number])[] = [[0, 0], [n + 1, 0], [n + 1, n], [n, n - 1], [n, 1], [0, 1]];
  const place = (axis: number, a: number, b: number): Vec => {
    const at: Vec = axis === 2 ? [a, b, 1] : axis === 0 ? [n + 1, a, b] : [n + b, n + 1, a];
    return [(at[0] - n * 0.5) * t, (at[1] - n * 0.5) * t, at[2] * t];
  };
  for (const pass of [0, 1]) {
    for (let axis = 0; axis < 3; axis++) {
      const points = L.map(([a, b]) => place(axis, a, b));
      if (pass === 1) {
        solid.poly(solid.tone(axis), points);
        continue;
      }
      ctx.strokeStyle = look.ink;
      ctx.lineWidth = 0.1;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (const point of points) ctx.lineTo(...project(...point));
      ctx.closePath();
      ctx.stroke();
    }
  }
  // Every beam has windows for one direction of down, and people for another.
  const lights = [random(), random(), random(), random(), random(), random()];
  for (let k = 0; k < n - 1; k++) {
    const dark = (axis: number) => contrastingColor(solid.tone(axis), [lerpColor(solid.tone(axis), look.ink, 0.7), look.pale], 1.7);
    const glow = (axis: number) => contrastingColor(solid.tone(axis), [look.glow, look.pale, look.ink], 1.3);
    const [rx, ry, rz] = place(0, k + 1.9, 0.14);
    solid.wall(0, rx, ry, rz, (into) => {
      ctx.scale(t, t);
      arch(solid, 0, into, 0, 0, 0.5, 0.66, dark(0));
    });
    const [lx, ly, lz] = place(1, k + 1.2, 0.26);
    solid.wall(1, lx, ly, lz, (into) => {
      ctx.scale(t, t);
      windowHole(solid, 1, into, 0, 0, 0.4, 0.52, lights[k % 6] < 0.55 ? glow(1) : dark(1), null);
    });
  }
  for (let axis = 0; axis < 3; axis++) {
    const turned = new Solid(ctx, look, solid.tones, (solid.turn + axis + 1) % 3, false);
    for (const [i, [a, b]] of ([[n * 0.42, 0.5], [n + 0.5, n * 0.5]] as const).entries()) {
      const roll = random();
      const own = random;
      const at = place(axis, a, b);
      if (!walkers(roll + i * 0.1)) {
        for (let q = 0; q < 7; q++) own();
        continue;
      }
      const [px, py] = project(...at);
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(((axis + 1) % 3) * (TAU / 3));
      walker(turned, 0, 0, 0, 0.4, own);
      ctx.restore();
    }
  }
}

/** A flight of stairs that climbs all the way round a roof and arrives where it began. */
function endlessStairs(solid: Solid, t: number, walkers: (count: number) => boolean, random: Rand) {
  const { ctx, look } = solid;
  const [mx, nx, my, ny] = [6, 3, 6, 3];
  const total = mx + nx + my + ny;
  const h = (mx - nx) / total;
  const tiles: { x: number; y: number; z: number; flight: number }[] = [];
  let [x, y] = [0, 0];
  for (const [flight, [dx, dy, count]] of [[1, 0, mx], [0, 1, my], [-1, 0, nx], [0, -1, ny]].entries()) {
    for (let i = 0; i < count; i++) {
      tiles.push({ x, y, z: tiles.length * h, flight });
      x += dx;
      y += dy;
    }
  }
  const base = tiles[mx + my].z - 2.9;
  const [ox, oy] = [mx * 0.5 + 0.5, my * 0.5 + 0.5];
  const at = (px: number, py: number, pz: number): Vec => [(px - ox) * t, (py - oy) * t, (pz - 1.2) * t];
  const front = tiles[mx + my];
  const leftEnd = tiles[mx + my + nx];
  const people = tiles.map(() => random());
  // Far to near as the eye takes it: the back corner first, the front corner last.
  const order = tiles.map((tile, i) => ({ ...tile, i })).sort((a, b) => a.x * (a.flight >= 2 ? my / (my - 1) : 1) + a.y - (b.x * (b.flight >= 2 ? my / (my - 1) : 1) + b.y));
  const court = [0, 1, 2].map((axis) => lerpColor(solid.tone(axis), look.ink, 0.5));
  const shade = lerpColor(solid.tone(2), solid.tone(0), 0.45);
  ctx.strokeStyle = look.ink;
  ctx.lineWidth = 0.1;
  ctx.lineJoin = 'round';
  for (const pass of ['outline', 'solid']) {
    if (pass === 'solid') solid.poly(lerpColor(court[0], look.ink, 0.35), tiles.map((tile) => at(tile.x + 0.5, tile.y + 0.5, tile.z)));
    for (const { x: tx, y: ty, z, flight, i } of order) {
      const outer = flight === 1 || flight === 2 || i === mx + my + nx;
      const low = outer ? base : Math.max(base, z - 3);
      const faces: [string, Vec[]][] = [
        [outer && flight === 1 ? solid.tone(0) : court[0], [at(tx + 1, ty - 0.03, low), at(tx + 1, ty + 1, low), at(tx + 1, ty + 1, z), at(tx + 1, ty - 0.03, z)]],
        [outer && flight !== 1 ? solid.tone(1) : court[1], [at(tx - 0.03, ty + 1, low), at(tx + 1, ty + 1, low), at(tx + 1, ty + 1, z), at(tx - 0.03, ty + 1, z)]],
        [solid.tone(2), [at(tx, ty, z), at(tx + 1, ty, z), at(tx + 1, ty + 1, z), at(tx, ty + 1, z)]],
      ];
      if (flight === 2) faces.splice(1, 0, [solid.tone(0), [at(tx + 1, ty, z - h * 1.1), at(tx + 1, ty + 1, z - h * 1.1), at(tx + 1, ty + 1, z), at(tx + 1, ty, z)]]);
      if (flight === 3) faces.splice(2, 0, [solid.tone(1), [at(tx, ty + 1, z - h * 1.1), at(tx + 1, ty + 1, z - h * 1.1), at(tx + 1, ty + 1, z), at(tx, ty + 1, z)]]);
      if (i === mx + my) faces.splice(1, 1, [solid.tone(0), [at(tx + 1, ty - 0.03, low), at(tx + 1, ty + 1, low), at(tx + 1, ty + 1, z), at(tx + 1, ty - 0.03, z)]], [solid.tone(1), [at(tx - 0.03, ty + 1, low), at(tx + 1, ty + 1, low), at(tx + 1, ty + 1, z), at(tx - 0.03, ty + 1, z)]]);
      for (const [color, points] of faces) {
        solid.poly(pass === 'solid' ? color : look.ink, points);
        if (pass === 'outline' && (outer || points === faces[faces.length - 1][1])) {
          ctx.closePath();
          ctx.stroke();
        }
      }
      if (pass === 'outline') continue;
      // The next step towards the viewer is higher, so its shadow marks the edge.
      if (flight === 0) solid.poly(shade, [at(tx + 0.8, ty, z), at(tx + 1, ty, z), at(tx + 1, ty + 1, z), at(tx + 0.8, ty + 1, z)]);
      if (flight === 1) solid.poly(shade, [at(tx, ty + 0.8, z), at(tx + 1, ty + 0.8, z), at(tx + 1, ty + 1, z), at(tx, ty + 1, z)]);
      if (i % 3 === 1 && walkers(people[i])) walker(solid, ...at(tx + 0.5, ty + 0.5, z), 0.36, random);
      else for (let q = 0; q < 7; q++) random();
    }
  }
  const dark = (axis: number) => contrastingColor(solid.tone(axis), [lerpColor(solid.tone(axis), look.ink, 0.7), look.pale], 1.7);
  solid.wall(0, ...at(front.x + 1, front.y + 1, base), (into) => {
    ctx.scale(t, t);
    for (let k = 0; k < 4; k++) arch(solid, 0, into, 0.45 + k * 1.62, 0, 1.05, 1.5, dark(0));
  });
  solid.wall(1, ...at(leftEnd.x, leftEnd.y + 1, base), (into) => {
    ctx.scale(t, t);
    for (let k = 0; k < 3; k++) windowHole(solid, 1, into, 0.55 + k * 1.2, 0.7, 0.55, 0.85, k === 1 ? contrastingColor(solid.tone(1), [look.glow, look.pale], 1.3) : dark(1), null);
  });
}

// scheme-mode: semantic — each building has one foreground colour in three tones, people use the rest
export const impossibleStaircaseTown: PatternGenerator = {
  name: 'impossible-staircase-town',
  displayName: 'Impossible Staircase Town',
  description:
    'An isometric town of stairs, arches and terraces where up and down do not fit together: people walk on walls, a stream climbs the houses, doors open in the floor and a staircase never ends. Optical illusion, impossible architecture, endless stairs.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stairSize = getParam(options, paramDefs, 'stairSize');
    const impossible = getParam(options, paramDefs, 'impossible');
    const crowd = getParam(options, paramDefs, 'walkers');
    const granularity = getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const colours = withoutColor(withoutColor(fgColors, ink), pale);
    const water = nearestHue(colours, 210);
    const paper = contrastRatio(bg, '#000000') > 6 ? bg : pale;
    const tones = (color: string, calm: number): Tones => {
      // One colour has to do: keep three steps between it and the darkest tone.
      if (contrastRatio(color, paper) < 1.25) return [calm > 0.64 ? ink : lerpColor(paper, ink, 0.62 - calm * 0.2), lerpColor(paper, ink, 0.34 - calm * 0.16), paper];
      const own = lerpColor(color, paper, calm);
      const deep = lerpColor(color, ink, 0.5);
      return [lerpColor(own, deep, 0.4), lerpColor(own, deep, 0.08), lerpColor(own, paper, 0.62)];
    };
    const [first, second = first, third = second] = colours;
    const look: Look = {
      bg,
      ink,
      pale,
      water,
      leaf: nearestHue(colours, 135),
      glow: nearestHue(colours, 45),
      fine: (Math.min(width, height) * BLOCK) / granularity > 34,
      brights: colours,
      skins: hasWarmth(fgColors) ? ['#f1c9a5', '#c98d62', '#8a5a3c'] : [lerpColor(first, pale, 0.7), lerpColor(first, pale, 0.45)],
      town: [tones(first, 0.62), tones(second, 0.62), [...tones(third, 0.66).slice(0, 2), paper] as unknown as Tones],
      heroes: colours.map((color) => tones(color, 0)),
    };

    const unit = (Math.min(width, height) * BLOCK) / granularity;
    const place = forkPlaces(rand);
    const visible = pictureTest({ width, height }, { unit });
    const roll = (...at: number[]) => place(...at)();

    // The town is a pile of blocks without overhangs, seen along its diagonal: a
    // pile of big blocks first, then single blocks set into corners or taken away.
    const memo = new Map<string, boolean>();
    const remember = (key: string, solve: () => boolean) => {
      let known = memo.get(key);
      if (known === undefined) {
        known = solve();
        memo.set(key, known);
      }
      return known;
    };
    const added = (x: number, y: number, z: number) => roll(1, x, y, z) < 0.34;
    const big = (x: number, y: number, z: number): boolean => {
      const level = x + y + z;
      if (level > 0) return false;
      if (level < -1) return true;
      if (level === 0) return added(x, y, z);
      return roll(2, x, y, z) > 0.3 || added(x + 1, y, z) || added(x, y + 1, z) || added(x, y, z + 1);
    };
    const coarse = (x: number, y: number, z: number) => remember(`${x},${y},${z}`, () => big(Math.floor(x / 2), Math.floor(y / 2), Math.floor(z / 2)));
    const filled = (x: number, y: number, z: number): boolean =>
      remember(`f${x},${y},${z}`, () => {
        if (coarse(x, y, z)) {
          const corner = !coarse(x + 1, y, z) && !coarse(x, y + 1, z) && !coarse(x, y, z + 1);
          return !(corner && roll(3, x, y, z) < 0.34);
        }
        const nook = coarse(x - 1, y, z) && coarse(x, y - 1, z) && coarse(x, y, z - 1);
        return nook && roll(3, x, y, z) < 0.4;
      });

    const steps = Math.round(6 / stairSize);
    const stairWidth = 0.5 + 0.12 * stairSize;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    const reachX = width / 2 / unit / C + 3;
    const reachY = height / unit + 5;
    interface Job {
      level: number;
      draw: () => void;
    }
    const later: Job[] = [];
    const isStream = (x: number) => mod(x, 11) === Math.floor(roll(4) * 11);

    const face = (axis: number, x: number, y: number, z: number, townTones: Tones) => {
      // The corner of the face from which its two sides run along +.
      const corner: Vec = [x + (axis === 0 ? 1 : 0), y + (axis === 1 ? 1 : 0), z + (axis === 2 ? 1 : 0)];
      const sides: Vec[] = axis === 0 ? [[0, 1, 0], [0, 0, 1]] : axis === 1 ? [[0, 0, 1], [1, 0, 0]] : [[1, 0, 0], [0, 1, 0]];
      const add = (p: Vec, q: Vec, k: number): Vec => [p[0] + q[0] * k, p[1] + q[1] * k, p[2] + q[2] * k];
      const flat = new Solid(ctx, look, townTones);
      ctx.strokeStyle = flat.tone(axis);
      ctx.lineWidth = 0.012;
      ctx.lineJoin = 'round';
      flat.poly(flat.tone(axis), [corner, add(corner, sides[0], 1), add(add(corner, sides[0], 1), sides[1], 1), add(corner, sides[1], 1)]);
      ctx.stroke();

      const random = place(5, x * 3 + axis, y, z);
      const [strange, which, busy, person, kind] = Array.from({ length: 5 }, random);
      // One stream follows a row of blocks over floors and walls alike.
      if (axis !== 0 && isStream(x)) {
        const wet = contrastingColor(flat.tone(axis), [look.water, look.ink, look.pale], 1.3);
        const across = axis === 1 ? sides[1] : sides[0];
        const along = axis === 1 ? sides[0] : sides[1];
        const strip = (from: number, to: number, a: number, b: number, color: string) =>
          flat.poly(color, [add(add(corner, across, from), along, a), add(add(corner, across, to), along, a), add(add(corner, across, to), along, b), add(add(corner, across, from), along, b)]);
        strip(0.2, 0.8, -0.01, 1.01, lerpColor(flat.tone(axis), look.pale, 0.55));
        strip(0.27, 0.8, -0.01, 1.01, lerpColor(wet, look.ink, 0.4));
        strip(0.27, 0.73, -0.01, 1.01, wet);
        const foam = lerpColor(wet, look.pale, 0.7);
        if (strange < 0.3) {
          later.push({
            level: x + y + z,
            draw: () => {
              ctx.save();
              ctx.translate(...project(...corner));
              ctx.rotate(axis === 1 ? (2 * TAU) / 3 : 0);
              boat(new Solid(ctx, look, townTones, axis === 1 ? 2 : 0), axis === 1, pick(look.brights, which));
              ctx.restore();
            },
          });
        }
        for (let i = 0; i < 4; i++) {
          const [u, v, long] = [random(), random(), random()];
          strip(0.31 + u * 0.36, 0.335 + u * 0.36, v * 0.7, v * 0.7 + 0.14 + long * 0.2, foam);
        }
        return;
      }

      const turn = strange < impossible * 0.9 ? Math.min(2, Math.floor(which * 3)) : 0;
      const local = mod(axis - turn, 3);
      const solid = new Solid(ctx, look, townTones, turn);
      // In a turned house the picture's axes change places; the corner of the face stays.
      const [px, py] = project(...corner);
      const enter = () => {
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(turn * (TAU / 3));
      };
      if (local !== 2) {
        if (busy > 0.86) return;
        enter();
        decorateWall(solid, local as 0 | 1, 0, 0, 0, 1, random);
        ctx.restore();
        return;
      }
      // Which blocks stand around the free space above this floor, in the house's own axes.
      const world = (a: number, b: number): boolean => {
        const offset: [number, number, number] = [0, 0, 0];
        offset[mod(turn, 3)] += a;
        offset[mod(1 + turn, 3)] += b;
        offset[axis] += 1;
        return filled(x + offset[0], y + offset[1], z + offset[2]);
      };
      const [behindX, behindY] = [world(-1, 0), world(0, -1)];
      const level = x + y + z;
      later.push({
        level,
        draw: () => {
          enter();
          const flight = behindY || behindX;
          if (flight && kind < 0.8) {
            const mirror = !behindY;
            const own = new Solid(ctx, look, townTones, turn, mirror);
            ctx.scale(mirror ? -1 : 1, 1);
            const w = (mirror ? behindY : behindX) && busy < 0.45 ? 1 : stairWidth;
            stairs(own, 0, 0, 0, w, 1, steps);
            if (person < crowd * 0.75) {
              const i = 1 + Math.floor(which * (steps - 2));
              walker(own, w * 0.5, 1 - (i + 0.5) / steps, (i + 1) / steps, 0.36, random);
            }
          } else {
            decorateFloor(solid, 0, 0, 0, 1, random);
            if (person < crowd * 0.8) walker(solid, 0.78, 0.8, 0, 0.38, random);
          }
          ctx.restore();
        },
      });
    };

    for (let i = -Math.ceil(reachX) - 1; i <= reachX + 1; i++) {
      for (let j = -Math.ceil(reachY) - 1; j <= reachY + 1; j++) {
        if (mod(i + j, 2) !== 0) continue;
        const [a, b] = [(i + j) / 2, (j - i) / 2];
        const [px, py] = project(a, b, 0);
        if (!visible(px, py, 1.6)) continue;
        for (let k = Math.floor((-7 - a - b) / 3); a + b + 3 * k <= 4; k++) {
          const [x, y, z] = [a + k, b + k, k];
          if (!filled(x, y, z)) continue;
          const own = look.town[Math.floor(roll(6, Math.floor(x / 2), Math.floor(y / 2), Math.floor(z / 2)) * look.town.length)];
          if (!filled(x + 1, y, z)) face(0, x, y, z, own);
          if (!filled(x, y + 1, z)) face(1, x, y, z, own);
          if (!filled(x, y, z + 1)) face(2, x, y, z, own);
        }
      }
    }
    later.sort((a, b) => a.level - b.level);
    for (const { draw } of later) draw();

    // Impossible buildings stand in front.
    const [shiftX, shiftY] = [roll(7) - 0.5, roll(8) - 0.5];
    const cols = Math.ceil(width / 2 / unit / HERO_X) + 1;
    const rows = Math.ceil(height / 2 / unit / HERO_Y) + 1;
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const random = place(9, col, row);
        const [there, kind, tint, flip, jx, jy] = Array.from({ length: 6 }, random);
        if (there > 0.35 + impossible * 0.6) continue;
        const x = (col + mod(row, 2) * 0.5 + shiftX + (jx - 0.5) * 0.3) * HERO_X;
        const y = (row + shiftY + (jy - 0.5) * 0.16) * HERO_Y;
        if (!visible(x, y, 3)) continue;
        const heroTones = look.heroes[Math.floor((tint * 0.4 + mod(col + row * 2, 5) * 0.2) * look.heroes.length) % look.heroes.length];
        const solid = new Solid(ctx, look, heroTones, 0, flip < 0.5);
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(flip < 0.5 ? -1 : 1, 1);
        const walks = (value: number) => value < crowd;
        if (kind < 0.5) impossibleTriangle(solid, 4, 0.62, walks, random);
        else endlessStairs(solid, 0.46, walks, random);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
