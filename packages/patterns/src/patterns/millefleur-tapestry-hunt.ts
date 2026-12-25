import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, nearestHue, tossLayout, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'animalSize', label: 'Animal Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'flowers', label: 'Flowers', min: 0.35, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'weave', label: 'Weave', min: 0.2, max: 1, step: 0.05, defaultValue: 0.55 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Trace = () => void;

interface Tone {
  mid: string;
  light: string;
  deep: string;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

function paint(ctx: Ctx, color: string, draw: Trace) {
  ctx.fillStyle = color;
  ctx.beginPath();
  draw();
  ctx.fill();
}

function stroke(ctx: Ctx, color: string, width: number, draw: Trace) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  draw();
  ctx.stroke();
}

function clipped(ctx: Ctx, outline: Trace, draw: Trace) {
  ctx.save();
  ctx.beginPath();
  outline();
  ctx.clip();
  draw();
  ctx.restore();
}

/** Filled shape with a gap line around it, so neighbours of one colour stay apart. */
function cut(ctx: Ctx, color: string, gap: string, draw: Trace, width = 0.045) {
  stroke(ctx, gap, width, draw);
  paint(ctx, color, draw);
}

function disc(ctx: Ctx, color: string, x: number, y: number, r: number) {
  paint(ctx, color, () => ctx.arc(x, y, r, 0, TAU));
}

/** [x, y], or [x, y, 1] for a sharp corner. */
type Knot = readonly [number, number, 1?];

/** Closed curve through the knots. Curves break at corners. */
function spline(ctx: Ctx, knots: readonly Knot[]) {
  const count = knots.length;
  ctx.moveTo(knots[0][0], knots[0][1]);
  for (let i = 0; i < count; i++) {
    const [a, b] = [knots[i], knots[(i + 1) % count]];
    const [before, after] = [knots[(i - 1 + count) % count], knots[(i + 2) % count]];
    const [ax, ay] = a[2] ? [(b[0] - a[0]) / 3, (b[1] - a[1]) / 3] : [(b[0] - before[0]) / 6, (b[1] - before[1]) / 6];
    const [bx, by] = b[2] ? [(b[0] - a[0]) / 3, (b[1] - a[1]) / 3] : [(after[0] - a[0]) / 6, (after[1] - a[1]) / 6];
    ctx.bezierCurveTo(a[0] + ax, a[1] + ay, b[0] - bx, b[1] - by, b[0], b[1]);
  }
  ctx.closePath();
}
/**
 * One of `kinds` numbers for every motif, so that close neighbours differ. A motif
 * looks only at its neighbours, so the layout has to reach past the canvas.
 */
function spreadKinds(items: readonly { x: number; y: number; r: number; roll: number; order: number }[], kinds: number): number[] {
  const wish = items.map(({ roll }) => Math.min(kinds - 1, Math.floor(roll * kinds)));
  return items.map((item, i) => {
    const near = items.flatMap((other, j) =>
      j !== i && Math.hypot(other.x - item.x, other.y - item.y) < (item.r + other.r) * 1.75 ? [j] : [],
    );
    if (!near.some((j) => wish[j] === wish[i] && items[j].order < item.order)) return wish[i];
    const taken = new Set(near.map((j) => wish[j]));
    for (let step = 1; step < kinds; step++) {
      const next = (wish[i] + step) % kinds;
      if (!taken.has(next)) return next;
    }
    return wish[i];
  });
}

type Knots = readonly Knot[];
/** x, y and the thickness there. */
type Joint = readonly [number, number, number];

/** A leg, tail or branch: a soft tube through the joints. */
function limb(ctx: Ctx, joints: readonly Joint[]) {
  const [left, right]: Knot[][] = [[], []];
  joints.forEach(([x, y, w], i) => {
    const [px, py] = joints[Math.max(0, i - 1)];
    const [nx, ny] = joints[Math.min(joints.length - 1, i + 1)];
    const length = Math.hypot(nx - px, ny - py) || 1;
    const [ox, oy] = [(-(ny - py) / length) * w * 0.5, ((nx - px) / length) * w * 0.5];
    const end = i === joints.length - 1;
    left.push(end ? [x + ox, y + oy, 1] : [x + ox, y + oy]);
    right.push(end ? [x - ox, y - oy, 1] : [x - ox, y - oy]);
  });
  spline(ctx, [...left, ...right.reverse()]);
}

// ── Plants, each a whole tuft in a box from -1 to 1 with its roots at the bottom ──

interface Bed {
  ctx: Ctx;
  /** Pixels in one unit. */
  px: number;
  leaf: Tone;
  stem: string;
  bloom: Tone;
  heart: Tone;
  /** Size of the flower heads. */
  open: number;
}

const blade = (ctx: Ctx, x: number, y: number, length: number, width: number, angle: number, bow = 0) => {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const at = (along: number, across: number): [number, number] => [x + cos * along * length - sin * across, y + sin * along * length + cos * across];
  ctx.moveTo(x, y);
  ctx.quadraticCurveTo(...at(0.5, width + bow), ...at(1, 0));
  ctx.quadraticCurveTo(...at(0.5, -width + bow), x, y);
};

function stems({ ctx, stem, px }: Bed, ends: readonly (readonly [number, number, number?])[], from = 0.86) {
  stroke(ctx, stem, Math.max(0.07, 0.9 / px), () => {
    for (const [x, y, bow = 0] of ends) {
      ctx.moveTo(x * 0.08, from);
      ctx.quadraticCurveTo(x * 0.3 + bow, mix(from, y, 0.55), x, y);
    }
  });
}

/** Leaves close to the ground, spread like a fan, and a clod of earth with roots. */
function rosette({ ctx, leaf, px, stem }: Bed, count: number, length: number, width: number) {
  if (px > 13) {
    stroke(ctx, stem, 0.045, () => {
      for (const x of [-0.16, 0, 0.15]) {
        ctx.moveTo(x * 0.3, 0.84);
        ctx.lineTo(x, 1.02 - Math.abs(x) * 0.5);
      }
    });
  }
  for (const [tint, odd] of [[leaf.deep, 0], [leaf.mid, 1]] as const) {
    paint(ctx, tint, () => {
      for (let i = 0; i < count; i++) {
        if (i % 2 !== odd) continue;
        const t = count === 1 ? 0.5 : i / (count - 1);
        blade(ctx, 0, 0.88, length * (1 - 0.24 * Math.sin(t * Math.PI)), width, mix(-Math.PI + 0.12, -0.12, t));
      }
    });
  }
}

const petals = (ctx: Ctx, x: number, y: number, r: number, count: number, width: number, turn = 0) => {
  for (let i = 0; i < count; i++) {
    const angle = turn + (i / count) * TAU;
    ctx.moveTo(x, y);
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    ctx.ellipse(x + cos * r * 0.58, y + sin * r * 0.58, r * 0.44, r * width, angle, 0, TAU);
  }
};

type Plant = (bed: Bed) => void;

const daisy: Plant = (bed) => {
  const { ctx, bloom, heart, open, px } = bed;
  const heads = [[-0.52, -0.3, 0.32], [0.04, -0.62, 0.38], [0.56, -0.16, 0.3]] as const;
  stems(bed, heads);
  rosette(bed, 7, 0.74, 0.12);
  for (const [x, y, r] of heads) {
    paint(ctx, bloom.mid, () => petals(ctx, x, y, r * open, px > 12 ? 9 : 6, px > 12 ? 0.16 : 0.26, x));
    disc(ctx, heart.mid, x, y, r * open * 0.3);
  }
};

const pinks: Plant = (bed) => {
  const { ctx, bloom, open, px, leaf } = bed;
  const heads = [[-0.6, -0.26, -0.6], [-0.06, -0.52, 0], [0.54, -0.34, 0.55]] as const;
  stems(bed, heads.map(([x, y]) => [x, y]));
  rosette(bed, 8, 0.7, 0.06);
  for (const [x, y, turn] of heads) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    const r = 0.44 * open;
    paint(ctx, bloom.mid, () => {
      ctx.moveTo(0, 0.06);
      for (let i = 0; i <= 8; i++) {
        const angle = -Math.PI / 2 + (i / 8 - 0.5) * 2.3;
        const reach = i % 2 ? r * 0.78 : r;
        ctx.lineTo(Math.cos(angle) * reach, Math.sin(angle) * reach);
      }
      ctx.closePath();
    });
    if (px > 14) stroke(ctx, bloom.deep, 0.04, () => { for (const t of [-0.5, 0, 0.5]) { ctx.moveTo(t * 0.1, -0.02); ctx.lineTo(Math.sin(t) * r * 0.66, -Math.cos(t) * r * 0.66); } });
    paint(ctx, leaf.mid, () => ctx.ellipse(0, 0.06, 0.08, 0.15, 0, 0, TAU));
    ctx.restore();
  }
};

const bells: Plant = (bed) => {
  const { ctx, bloom, open, px, stem } = bed;
  rosette(bed, 5, 0.8, 0.1);
  const heads = [[-0.42, 0.06, 0.22], [0.46, -0.1, 0.21], [-0.38, -0.36, 0.2], [0.42, -0.5, 0.18], [0.02, -0.72, 0.17]] as const;
  stroke(ctx, stem, Math.max(0.07, 0.9 / px), () => {
    ctx.moveTo(0, 0.86);
    ctx.lineTo(0, -0.7);
    for (const [x, y, r] of heads) {
      ctx.moveTo(0, y + 0.06);
      ctx.quadraticCurveTo(x * 0.7, y - r * 1.5, x, y - r);
    }
  });
  for (const [x, y, size] of heads) {
    const r = size * open;
    paint(ctx, bloom.mid, () => {
      ctx.moveTo(x, y - r);
      ctx.bezierCurveTo(x + r * 0.9, y - r, x + r * 0.5, y + r * 0.5, x + r * 1.1, y + r);
      ctx.lineTo(x + r * 0.4, y + r * 0.72);
      ctx.lineTo(x, y + r * 1.2);
      ctx.lineTo(x - r * 0.4, y + r * 0.72);
      ctx.lineTo(x - r * 1.1, y + r);
      ctx.bezierCurveTo(x - r * 0.5, y + r * 0.5, x - r * 0.9, y - r, x, y - r);
    });
  }
};

const strawberry: Plant = (bed) => {
  const { ctx, bloom, heart, leaf, open, px } = bed;
  const sprays = [[-0.62, 0.02], [0.62, 0.0], [0, -0.42]] as const;
  stems(bed, [...sprays, [-0.42, -0.56, 0.1], [0.44, -0.6, -0.1]]);
  for (const [x, y] of sprays) {
    paint(ctx, y < -0.1 ? leaf.mid : leaf.deep, () => {
      for (const turn of [-1.15, 0, 1.15]) blade(ctx, x, y + 0.12, 0.44, 0.22, -Math.PI / 2 + turn + x * 0.5);
    });
    if (px > 14) stroke(ctx, leaf.light, 0.028, () => { for (const turn of [-1.15, 0, 1.15]) { ctx.moveTo(x, y + 0.1); ctx.lineTo(x + Math.sin(turn + x * 0.5) * 0.3, y + 0.12 - Math.cos(turn + x * 0.5) * 0.3); } });
  }
  for (const [x, y] of [[-0.26, 0.42], [0.3, 0.46], [0.02, 0.24]]) {
    const r = 0.17 * open;
    paint(ctx, bloom.mid, () => spline(ctx, [[x - r, y - r * 0.5], [x, y - r * 0.8], [x + r, y - r * 0.5], [x, y + r * 1.3, 1]]));
    paint(ctx, leaf.light, () => { for (const turn of [-0.7, 0, 0.7]) blade(ctx, x, y - r * 0.9, r * 0.9, r * 0.2, Math.PI / 2 + turn); });
  }
  for (const [x, y] of [[-0.42, -0.62], [0.44, -0.66]]) {
    paint(ctx, heart.light, () => petals(ctx, x, y, 0.24 * open, 5, 0.34, x));
    disc(ctx, heart.deep, x, y, 0.07);
  }
};

const iris: Plant = (bed) => {
  const { ctx, bloom, heart, leaf, open } = bed;
  stems(bed, [[-0.02, -0.4], [0.5, -0.06]]);
  paint(ctx, leaf.deep, () => { for (const [turn, length] of [[-0.62, 1.1], [0.5, 1.2], [0.95, 0.8]]) blade(ctx, 0, 0.92, length, 0.12, -Math.PI / 2 + turn); });
  paint(ctx, leaf.mid, () => { for (const [turn, length] of [[-0.3, 1.36], [0.2, 1.3], [-1, 0.8]]) blade(ctx, 0, 0.92, length, 0.12, -Math.PI / 2 + turn); });
  for (const [x, y, size] of [[-0.02, -0.5, 1], [0.52, -0.1, 0.62]]) {
    const r = 0.5 * open * size;
    paint(ctx, bloom.mid, () => {
      spline(ctx, [[x, y, 1], [x - r * 0.42, y - r * 0.5], [x, y - r * 1.05, 1], [x + r * 0.42, y - r * 0.5]]);
      for (const s of [-1, 1]) spline(ctx, [[x, y, 1], [x + s * r * 0.5, y - r * 0.3], [x + s * r * 0.98, y + r * 0.1], [x + s * r * 0.8, y + r * 0.62, 1], [x + s * r * 0.42, y + r * 0.3]]);
    });
    paint(ctx, bloom.light, () => spline(ctx, [[x, y - r * 0.1, 1], [x - r * 0.28, y + r * 0.34], [x, y + r * 0.86, 1], [x + r * 0.28, y + r * 0.34]]));
    disc(ctx, heart.mid, x, y + r * 0.02, r * 0.14);
  }
};

const daffodil: Plant = (bed) => {
  const { ctx, bloom, heart, leaf, open } = bed;
  const heads = [[-0.42, -0.42, 0.42], [0.4, -0.6, 0.4]] as const;
  stems(bed, heads);
  paint(ctx, leaf.mid, () => { for (const [turn, length] of [[-1.05, 0.86], [-0.5, 1.02], [0.08, 1.1], [0.62, 0.96], [1.1, 0.8]]) blade(ctx, 0, 0.92, length, 0.075, -Math.PI / 2 + turn, turn * 0.08); });
  for (const [x, y, r] of heads) {
    paint(ctx, bloom.light, () => { for (let i = 0; i < 6; i++) blade(ctx, x, y, r * open, r * 0.3, (i / 6) * TAU + x); });
    disc(ctx, heart.mid, x, y, r * open * 0.4);
    disc(ctx, heart.deep, x, y, r * open * 0.2);
  }
};

const campion: Plant = (bed) => {
  const { ctx, bloom, heart, open } = bed;
  const heads = [[-0.6, -0.06, 0.27], [-0.24, -0.58, 0.3], [0.34, -0.66, 0.27], [0.58, -0.12, 0.29], [0.02, -0.12, 0.26]] as const;
  stems(bed, heads);
  rosette(bed, 6, 0.66, 0.17);
  for (const [x, y, r] of heads) {
    paint(ctx, bloom.mid, () => petals(ctx, x, y, r * open, 5, 0.36, x * 3));
    disc(ctx, heart.light, x, y, r * open * 0.26);
  }
};

const thistle: Plant = (bed) => {
  const { ctx, bloom, leaf, open } = bed;
  stems(bed, [[-0.5, -0.24], [0.06, -0.5], [0.52, -0.02]]);
  for (const s of [-1, 1]) {
    paint(ctx, s < 0 ? leaf.mid : leaf.deep, () =>
      spline(ctx, ([[0, 0.9, 1], [0.24, 0.66, 1], [0.2, 0.44, 1], [0.42, 0.58, 1], [0.5, 0.32, 1], [0.6, 0.54, 1], [0.86, 0.5, 1], [0.66, 0.68, 1], [0.7, 0.86, 1], [0.46, 0.78, 1], [0.36, 0.94, 1]] as Knots).map(([x, y]): Knot => [x * s, y, 1])),
    );
  }
  for (const [x, y, size] of [[-0.5, -0.24, 0.8], [0.06, -0.5, 1], [0.52, -0.02, 0.74]]) {
    const r = 0.3 * size * open;
    paint(ctx, bloom.mid, () => { for (let i = 0; i < 7; i++) blade(ctx, x, y - r * 0.2, r * 1.6, r * 0.18, -Math.PI / 2 + (i / 6 - 0.5) * 1.7); });
    paint(ctx, leaf.light, () => spline(ctx, [[x - r * 0.62, y - r * 0.3, 1], [x, y - r * 0.45], [x + r * 0.62, y - r * 0.3, 1], [x + r * 0.55, y + r * 0.5], [x, y + r * 0.72], [x - r * 0.55, y + r * 0.5]]));
  }
};

const PLANTS: readonly Plant[] = [daisy, bells, pinks, iris, strawberry, campion, daffodil, thistle];

// ── Beasts, birds and trees ─────────────────────────────────────────────────

interface Cloth {
  ctx: Ctx;
  px: number;
  ground: string;
  coat: Tone;
  mane: Tone;
  trim: Tone;
  dark: string;
  leaf: Tone;
  fruit: Tone;
}

/** Round places that plants keep clear of: x, y, radius. */
type Clear = readonly (readonly [number, number, number])[];

interface Figure {
  /** Radius of the circle around the figure, in its own units. */
  reach: number;
  clear: Clear;
  draw: (cloth: Cloth) => void;
}

/** Weaver's shading: teeth of the darker yarn that reach in from one side. */
function teeth(ctx: Ctx, color: string, x: number, top: number, bottom: number, reach: number, pitch: number) {
  paint(ctx, color, () => {
    let i = 0;
    for (let y = top; y < bottom; y += pitch, i++) {
      const swell = Math.sin(((y - top) / (bottom - top)) * Math.PI) ** 0.6;
      const tip = reach * swell * (i % 2 ? 0.62 : 1);
      ctx.moveTo(x, y);
      ctx.lineTo(x + tip, y + pitch / 2);
      ctx.lineTo(x, y + pitch);
    }
  });
}

function body({ ctx, px, ground, coat }: Cloth, outline: Trace, shade?: Trace) {
  stroke(ctx, ground, Math.max(0.1, 3 / px), outline);
  paint(ctx, coat.mid, outline);
  if (shade && px > 24) clipped(ctx, outline, shade);
}

const legs = (cloth: Cloth, list: readonly (readonly Joint[])[], tint: string, hoof?: string) => {
  const { ctx, px, ground } = cloth;
  for (const joints of list) {
    stroke(ctx, ground, Math.max(0.06, 2 / px), () => limb(ctx, joints));
    paint(ctx, tint, () => limb(ctx, joints));
    if (!hoof || px < 24) continue;
    const [[ax, ay], [bx, by, w]] = [joints[joints.length - 2], joints[joints.length - 1]];
    paint(ctx, hoof, () => limb(ctx, [[mix(ax, bx, 0.45), mix(ay, by, 0.45), w * 0.86], [bx, by, w * 1.08]]));
  }
};

const eye = ({ ctx, dark, px }: Cloth, x: number, y: number, r = 0.035) => {
  if (px > 18) disc(ctx, dark, x, y, Math.max(r, 0.7 / px));
};

const HORSE_HEAD: Knots = [[0.86, -1.1], [1.0, -1.02], [1.12, -0.84], [1.24, -0.68], [1.22, -0.56], [1.09, -0.55], [0.97, -0.68], [0.87, -0.64]];

const horn = ({ ctx, px, trim, ground }: Cloth, x: number, y: number) => {
  const spike = () => { ctx.moveTo(x - 0.05, y - 0.02); ctx.lineTo(x + 0.44, y - 0.72); ctx.lineTo(x + 0.045, y + 0.05); ctx.closePath(); };
  stroke(ctx, ground, Math.max(0.05, 2 / px), spike);
  paint(ctx, trim.light, spike);
  if (px > 40) stroke(ctx, trim.deep, 0.014, () => { for (const t of [0.12, 0.26, 0.4, 0.54, 0.68]) { ctx.moveTo(x + t * 0.44 - 0.05 * (1 - t), y - t * 0.72 - 0.01); ctx.lineTo(x + t * 0.44 + 0.055 * (1 - t), y - t * 0.72 + 0.045 * (1 - t) - 0.035); } });
};

/** Curling locks down the neck. */
const locks = ({ ctx, mane, px, ground }: Cloth, from: readonly [number, number], to: readonly [number, number], count: number, size: number) => {
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const [x, y] = [mix(from[0], to[0], t) - Math.sin(t * Math.PI) * 0.03, mix(from[1], to[1], t)];
    const lock = () => spline(ctx, [[x + 0.06, y - 0.05, 1], [x - size * 0.5, y - size * 0.1], [x - size * 0.72, y + size * 0.62], [x - size * 1.12, y + size * 0.96, 1], [x - size * 0.36, y + size * 0.96], [x + 0.03, y + size * 0.34]]);
    if (px > 30) stroke(ctx, ground, 0.024, lock);
    paint(ctx, i % 2 ? mane.mid : mane.light, lock);
  }
};

const unicorn: Figure = {
  reach: 1.42,
  clear: [[0.86, -0.86, 0.46], [0.3, -0.1, 0.58], [-0.4, 0, 0.6], [-0.95, 0.1, 0.36], [0.0, 0.66, 0.42], [-0.5, 0.74, 0.34], [0.62, 0.62, 0.42], [1.2, -1.45, 0.24]],
  draw: (cloth) => {
    const { ctx, coat, mane, trim, dark, px } = cloth;
    legs(cloth, [
      [[-0.38, 0.0, 0.3], [-0.22, 0.32, 0.18], [-0.42, 0.6, 0.095], [-0.34, 0.88, 0.065], [-0.28, 1.0, 0.11]],
      [[0.6, 0.0, 0.24], [0.8, 0.18, 0.14], [1.06, 0.22, 0.095], [1.02, 0.48, 0.06], [1.1, 0.58, 0.1]],
    ], coat.deep, trim.deep);
    const tail: readonly Joint[] = [[-0.7, -0.18, 0.08], [-0.94, -0.26, 0.12], [-1.08, 0.0, 0.17], [-1.0, 0.34, 0.15], [-1.16, 0.62, 0.01]];
    stroke(ctx, cloth.ground, Math.max(0.06, 2 / px), () => limb(ctx, tail));
    paint(ctx, mane.mid, () => limb(ctx, tail));
    legs(cloth, [
      [[-0.54, -0.04, 0.36], [-0.46, 0.28, 0.23], [-0.7, 0.58, 0.105], [-0.64, 0.88, 0.07], [-0.58, 1.0, 0.115]],
      [[0.52, 0.0, 0.26], [0.52, 0.3, 0.16], [0.55, 0.58, 0.1], [0.53, 0.88, 0.065], [0.57, 1.0, 0.11]],
    ], coat.mid, trim.mid);
    body(cloth, () => spline(ctx, [...HORSE_HEAD, [0.83, -0.38], [0.78, -0.08], [0.6, 0.14], [0.2, 0.2], [-0.25, 0.11], [-0.5, 0.17], [-0.75, -0.04], [-0.68, -0.32], [-0.36, -0.36], [0.0, -0.27], [0.28, -0.35], [0.46, -0.7], [0.66, -1.0]]), () => {
      teeth(ctx, coat.deep, -0.8, -0.34, 0.2, 0.36, 0.06);
      teeth(ctx, coat.deep, 0.86, -0.5, 0.18, -0.2, 0.06);
      stroke(ctx, coat.deep, 0.026, () => { ctx.moveTo(0.34, 0.12); ctx.quadraticCurveTo(0.3, -0.12, 0.42, -0.26); ctx.moveTo(-0.3, 0.1); ctx.quadraticCurveTo(-0.24, -0.12, -0.36, -0.26); });
    });
    horn(cloth, 0.95, -1.06);
    paint(ctx, coat.mid, () => blade(ctx, 0.84, -1.05, 0.26, 0.07, -1.9));
    locks(cloth, [0.86, -1.08], [0.3, -0.36], 6, 0.24);
    paint(ctx, mane.mid, () => blade(ctx, 1.1, -0.55, 0.2, 0.05, 1.9));
    eye(cloth, 1.0, -0.86);
    if (px > 30) stroke(ctx, trim.mid, 0.06, () => { ctx.moveTo(0.6, -0.42); ctx.quadraticCurveTo(0.74, -0.36, 0.83, -0.42); });
  },
};

/** The unicorn at rest inside a round paling. */
const garden: Figure = {
  reach: 1.5,
  clear: [[-0.8, 0.45, 0.62], [0, 0.4, 0.8], [0.8, 0.45, 0.62], [0.62, -0.62, 0.5], [0, -0.1, 0.6], [1.0, -1.2, 0.26], [-1.1, 0.4, 0.4], [1.1, 0.4, 0.4]],
  draw: (cloth) => {
    const { ctx, coat, mane, trim, dark, px, ground } = cloth;
    const post = (angle: number) => [Math.cos(angle) * 1.34, 0.44 + Math.sin(angle) * 0.46] as const;
    const paling = (from: number, to: number, tint: Tone) => {
      const count = 11;
      const each = (draw: (x: number, y: number) => void) => { for (let i = 0; i <= count; i++) draw(...post(mix(from, to, i / count))); };
      const rail = (lift: number) => () => each((x, y) => (x === post(from)[0] ? ctx.moveTo(x, y - lift) : ctx.lineTo(x, y - lift)));
      for (const lift of [0.12, 0.32]) {
        stroke(ctx, ground, Math.max(0.11, 3 / px), rail(lift));
        stroke(ctx, tint.deep, 0.06, rail(lift));
      }
      const poles = () => each((x, y) => { ctx.moveTo(x, y + 0.02); ctx.lineTo(x, y - 0.46); });
      stroke(ctx, ground, Math.max(0.11, 3 / px), poles);
      stroke(ctx, tint.mid, 0.06, poles);
    };
    paint(ctx, lerpColor(cloth.leaf.deep, ground, 0.45), () => ctx.ellipse(0, 0.44, 1.32, 0.44, 0, 0, TAU));
    paling(-Math.PI, 0, { ...trim, mid: trim.deep, deep: lerpColor(trim.deep, ground, 0.4) });
    ctx.save();
    ctx.translate(-0.08, 0.16);
    const tail: readonly Joint[] = [[-0.76, 0.16, 0.08], [-1.0, 0.1, 0.12], [-1.02, 0.34, 0.14], [-0.8, 0.46, 0.01]];
    stroke(ctx, ground, Math.max(0.06, 2 / px), () => limb(ctx, tail));
    paint(ctx, mane.mid, () => limb(ctx, tail));
    legs(cloth, [[[0.6, 0.16, 0.24], [0.86, 0.3, 0.13], [1.1, 0.28, 0.08], [1.22, 0.4, 0.09]]], coat.deep, trim.deep);
    body(cloth, () => spline(ctx, [...HORSE_HEAD.map(([x, y]): Knot => [x - 0.02, y + 0.1]), [0.84, -0.28], [0.84, 0.04], [0.76, 0.3], [0.4, 0.42], [-0.2, 0.44], [-0.62, 0.44], [-0.84, 0.24], [-0.72, -0.04], [-0.36, -0.14], [0.04, -0.08], [0.28, -0.2], [0.44, -0.58], [0.64, -0.9]]), () => {
      teeth(ctx, coat.deep, -0.9, -0.06, 0.46, 0.34, 0.06);
      teeth(ctx, coat.deep, 0.92, -0.4, 0.3, -0.2, 0.06);
      stroke(ctx, coat.deep, 0.026, () => { ctx.moveTo(-0.24, 0.42); ctx.bezierCurveTo(-0.1, 0.1, -0.5, -0.02, -0.66, 0.14); });
    });
    legs(cloth, [
      [[0.52, 0.2, 0.2], [0.74, 0.42, 0.13], [0.5, 0.52, 0.08], [0.36, 0.5, 0.09]],
      [[-0.3, 0.3, 0.2], [-0.06, 0.44, 0.12], [-0.36, 0.54, 0.08], [-0.52, 0.52, 0.09]],
    ], coat.mid, trim.mid);
    horn(cloth, 0.93, -0.96);
    paint(ctx, coat.mid, () => blade(ctx, 0.82, -0.95, 0.26, 0.07, -1.9));
    locks(cloth, [0.84, -0.98], [0.3, -0.22], 6, 0.24);
    paint(ctx, mane.mid, () => blade(ctx, 1.08, -0.45, 0.2, 0.05, 1.9));
    eye(cloth, 0.98, -0.76);
    ctx.restore();
    paling(Math.PI, 0, trim);
  },
};

const stag: Figure = {
  reach: 1.42,
  clear: [[0.9, -0.62, 0.4], [0.75, -1.12, 0.45], [0.3, -0.06, 0.52], [-0.4, 0.02, 0.56], [-1.0, 0.24, 0.36], [1.1, 0.14, 0.36], [0.2, 0.4, 0.3]],
  draw: (cloth) => {
    const { ctx, coat, trim, dark, px, ground, mane } = cloth;
    ctx.translate(0, 0.24);
    ctx.rotate(-0.1);
    legs(cloth, [
      [[-0.42, 0.0, 0.28], [-0.66, 0.24, 0.17], [-0.92, 0.18, 0.09], [-1.14, 0.44, 0.055], [-1.2, 0.54, 0.09]],
      [[0.6, 0.0, 0.2], [0.86, 0.16, 0.12], [1.12, 0.02, 0.08], [1.3, 0.24, 0.05], [1.4, 0.28, 0.085]],
    ], coat.deep, trim.deep);
    legs(cloth, [
      [[-0.56, -0.04, 0.34], [-0.86, 0.14, 0.2], [-1.12, 0.0, 0.1], [-1.4, 0.2, 0.06], [-1.48, 0.29, 0.095]],
      [[0.5, 0.02, 0.24], [0.72, 0.26, 0.14], [0.98, 0.26, 0.085], [0.94, 0.5, 0.055], [1.02, 0.6, 0.09]],
    ], coat.mid, trim.mid);
    const antlers = () => {
      for (const s of [0, 1]) {
        const x = 0.8 - s * 0.1;
        ctx.moveTo(x, -0.86);
        ctx.bezierCurveTo(x - 0.24, -1.06, x - 0.26 - s * 0.1, -1.4, x + 0.06 - s * 0.3, -1.66);
        for (const [fx, fy, tx, ty] of [[-0.08, -1.0, 0.16, -1.16], [-0.18, -1.2, 0.08, -1.4], [-0.17, -1.4, -0.4, -1.5]]) {
          ctx.moveTo(x + fx - s * 0.05, fy);
          ctx.quadraticCurveTo(x + mix(fx, tx, 0.7) - s * 0.05, mix(fy, ty, 0.3), x + tx - s * 0.1, ty);
        }
      }
    };
    stroke(ctx, ground, Math.max(0.12, 3 / px), antlers);
    stroke(ctx, trim.mid, Math.max(0.055, 1.1 / px), antlers);
    body(cloth, () => spline(ctx, [[0.78, -0.86], [0.96, -0.8], [1.12, -0.64], [1.26, -0.56], [1.26, -0.47], [1.1, -0.44], [0.94, -0.5], [0.84, -0.42], [0.8, -0.16], [0.7, 0.06], [0.5, 0.18], [0.1, 0.16], [-0.3, 0.06], [-0.54, 0.12], [-0.74, -0.06], [-0.84, -0.26, 1], [-0.62, -0.32], [-0.3, -0.33], [0.06, -0.26], [0.36, -0.34], [0.52, -0.56], [0.64, -0.8]]), () => {
      teeth(ctx, coat.deep, -0.86, -0.34, 0.14, 0.34, 0.06);
      teeth(ctx, coat.deep, 0.86, -0.4, 0.18, -0.2, 0.06);
      paint(ctx, mane.light, () => spline(ctx, [[0.62, 0.2], [0.2, 0.1], [-0.2, 0.02], [-0.3, 0.2], [0.3, 0.3]]));
      if (px > 40) paint(ctx, coat.light, () => { for (const [x, y] of [[-0.5, -0.2], [-0.3, -0.22], [-0.38, -0.08], [-0.1, -0.16], [-0.16, -0.02], [0.12, -0.12], [0.3, -0.2]]) { ctx.moveTo(x + 0.03, y); ctx.arc(x, y, 0.03, 0, TAU); } });
    });
    paint(ctx, coat.deep, () => { blade(ctx, 0.74, -0.8, 0.26, 0.07, -2.75); });
    eye(cloth, 0.98, -0.68);
    if (px > 18) disc(ctx, dark, 1.25, -0.53, 0.035);
  },
};

const hound: Figure = {
  reach: 1.34,
  clear: [[0.9, -0.34, 0.38], [0.36, -0.04, 0.46], [-0.4, -0.06, 0.46], [-1.0, 0.16, 0.36], [1.02, 0.3, 0.36], [-0.95, -0.5, 0.26]],
  draw: (cloth) => {
    const { ctx, coat, trim, dark, px, ground, mane } = cloth;
    const tail: readonly Joint[] = [[-0.64, -0.2, 0.09], [-0.92, -0.32, 0.065], [-1.08, -0.56, 0.05], [-0.96, -0.74, 0.012]];
    legs(cloth, [
      [[-0.42, 0.0, 0.24], [-0.62, 0.2, 0.13], [-0.84, 0.16, 0.07], [-1.0, 0.42, 0.05], [-0.92, 0.5, 0.075]],
      [[0.56, 0.06, 0.18], [0.82, 0.22, 0.1], [1.04, 0.42, 0.065], [1.22, 0.44, 0.075]],
    ], coat.deep);
    stroke(ctx, ground, Math.max(0.06, 2 / px), () => limb(ctx, tail));
    paint(ctx, coat.mid, () => limb(ctx, tail));
    legs(cloth, [
      [[-0.54, -0.06, 0.32], [-0.84, 0.1, 0.17], [-1.06, 0.0, 0.08], [-1.32, 0.22, 0.055], [-1.28, 0.31, 0.08]],
      [[0.48, 0.06, 0.2], [0.8, 0.12, 0.11], [1.06, 0.16, 0.07], [1.26, 0.1, 0.075]],
    ], coat.mid);
    body(cloth, () => spline(ctx, [[0.7, -0.6], [0.88, -0.6], [1.02, -0.5], [1.26, -0.42], [1.28, -0.34], [1.04, -0.3], [0.9, -0.26], [0.8, -0.06], [0.66, 0.2], [0.4, 0.28], [0.08, 0.08], [-0.3, 0.0], [-0.56, 0.08], [-0.74, -0.1], [-0.6, -0.3], [-0.2, -0.32], [0.2, -0.28], [0.44, -0.36], [0.56, -0.5]]), () => {
      teeth(ctx, coat.deep, -0.8, -0.3, 0.1, 0.3, 0.055);
      teeth(ctx, coat.deep, 0.84, -0.24, 0.26, -0.2, 0.055);
      paint(ctx, mane.mid, () => { ctx.ellipse(-0.04, -0.24, 0.24, 0.15, 0.1, 0, TAU); ctx.moveTo(-0.3, -0.08); ctx.ellipse(-0.56, -0.1, 0.15, 0.13, 0.5, 0, TAU); });
      if (px > 34) stroke(ctx, coat.deep, 0.02, () => { for (const x of [0.2, 0.3, 0.4]) { ctx.moveTo(x, -0.06); ctx.quadraticCurveTo(x + 0.05, 0.08, x + 0.02, 0.2); } });
    });
    stroke(ctx, trim.mid, 0.085, () => { ctx.moveTo(0.6, -0.36); ctx.quadraticCurveTo(0.7, -0.24, 0.84, -0.24); });
    if (px > 30) disc(ctx, trim.light, 0.8, -0.17, 0.045);
    paint(ctx, mane.mid, () => spline(ctx, [[0.8, -0.58, 1], [0.62, -0.58], [0.48, -0.42], [0.56, -0.32], [0.72, -0.42]]));
    eye(cloth, 0.94, -0.46);
    if (px > 18) disc(ctx, dark, 1.27, -0.38, 0.04);
  },
};

const lion: Figure = {
  reach: 1.4,
  clear: [[0.78, -0.5, 0.52], [0.2, -0.04, 0.5], [-0.45, 0.0, 0.5], [-1.0, -0.2, 0.34], [-1.0, -0.72, 0.26], [0.5, 0.62, 0.44], [-0.5, 0.62, 0.42], [1.1, 0.2, 0.28], [0.0, 0.6, 0.3]],
  draw: (cloth) => {
    const { ctx, coat, trim, dark, px, ground, mane } = cloth;
    const tail: readonly Joint[] = [[-0.66, -0.2, 0.1], [-0.96, -0.1, 0.07], [-1.12, -0.36, 0.06], [-0.92, -0.62, 0.055], [-0.98, -0.84, 0.05]];
    legs(cloth, [
      [[-0.36, 0.0, 0.32], [-0.2, 0.36, 0.2], [-0.34, 0.66, 0.13], [-0.26, 0.88, 0.12], [-0.08, 0.92, 0.13]],
      [[0.62, 0.0, 0.26], [0.88, 0.16, 0.17], [1.08, 0.08, 0.13], [1.28, 0.2, 0.15]],
    ], coat.deep);
    stroke(ctx, ground, Math.max(0.06, 2 / px), () => limb(ctx, tail));
    paint(ctx, coat.mid, () => limb(ctx, tail));
    const tuft = () => spline(ctx, [[-0.98, -0.76, 1], [-1.14, -0.88], [-1.08, -1.12, 1], [-0.98, -0.98, 1], [-0.86, -1.1, 1], [-0.84, -0.88]]);
    cut(ctx, mane.mid, ground, tuft, 0.05);
    legs(cloth, [
      [[-0.54, -0.04, 0.4], [-0.5, 0.32, 0.26], [-0.72, 0.62, 0.14], [-0.66, 0.88, 0.12], [-0.46, 0.92, 0.14]],
      [[0.46, 0.0, 0.32], [0.44, 0.34, 0.2], [0.46, 0.64, 0.15], [0.44, 0.88, 0.13], [0.64, 0.92, 0.14]],
    ], coat.mid);
    body(cloth, () => spline(ctx, [[0.6, -0.46], [0.86, -0.1], [0.7, 0.16], [0.2, 0.2], [-0.24, 0.08], [-0.54, 0.16], [-0.78, -0.04], [-0.68, -0.32], [-0.3, -0.36], [0.2, -0.36]]), () => {
      teeth(ctx, coat.deep, -0.82, -0.32, 0.18, 0.36, 0.06);
      stroke(ctx, coat.deep, 0.026, () => { ctx.moveTo(-0.28, 0.08); ctx.quadraticCurveTo(-0.22, -0.14, -0.36, -0.26); });
    });
    // Mane of rolled locks, then the face
    for (const [radius, count, tint] of [[0.44, 11, mane.mid], [0.3, 9, mane.light]] as const) {
      for (let i = 0; i < count; i++) {
        const angle = (i / count) * TAU + radius * 5;
        const [x, y] = [0.72 + Math.cos(angle) * radius * 0.62, -0.44 + Math.sin(angle) * radius * 0.72];
        const lock = () => ctx.ellipse(x, y, radius * 0.46, radius * 0.3, angle + 0.5, 0, TAU);
        if (px > 24) stroke(ctx, ground, 0.03, lock);
        paint(ctx, tint, lock);
      }
    }
    disc(ctx, mane.mid, 0.72, -0.44, 0.22);
    const face = () => spline(ctx, [[0.66, -0.68], [0.86, -0.72], [1.02, -0.6], [1.18, -0.5], [1.2, -0.36], [1.08, -0.24], [0.86, -0.2], [0.7, -0.34]]);
    cut(ctx, coat.mid, ground, face, 0.04);
    paint(ctx, coat.mid, () => ctx.ellipse(0.7, -0.68, 0.09, 0.11, -0.5, 0, TAU));
    paint(ctx, mane.mid, () => ctx.ellipse(0.7, -0.67, 0.045, 0.06, -0.5, 0, TAU));
    eye(cloth, 0.94, -0.52, 0.04);
    if (px > 18) {
      paint(ctx, dark, () => ctx.ellipse(1.18, -0.46, 0.05, 0.04, 0.4, 0, TAU));
      stroke(ctx, dark, 0.022, () => { ctx.moveTo(1.16, -0.4); ctx.quadraticCurveTo(1.1, -0.32, 0.98, -0.34); });
    }
    if (px > 30) stroke(ctx, trim.mid, 0.024, () => { for (const [x, y] of [[0.52, 0.9], [0.6, 0.9], [-0.58, 0.9], [-0.5, 0.9]]) { ctx.moveTo(x, y); ctx.lineTo(x + 0.02, y + 0.07); } });
  },
};

const hareSitting: Figure = {
  reach: 1.12,
  clear: [[0.0, 0.3, 0.62], [0.3, -0.3, 0.42], [0.06, -0.82, 0.3], [-0.4, 0.5, 0.4]],
  draw: (cloth) => {
    const { ctx, coat, mane, px, ground, dark } = cloth;
    ctx.translate(-0.06, 0.1);
    const ear = (shift: number, turn: number) => () => spline(ctx, [[0.34 + shift, -0.42, 1], [0.14 + shift + turn, -0.72], [0.1 + shift + turn * 2, -1.1], [0.2 + shift + turn * 2, -1.12], [0.36 + shift + turn, -0.8], [0.48 + shift, -0.44, 1]]);
    paint(ctx, coat.deep, ear(0.06, 0.12));
    disc(ctx, mane.light, -0.66, 0.5, 0.15);
    body(cloth, () => spline(ctx, [[0.3, -0.5], [0.52, -0.5], [0.72, -0.34], [0.78, -0.2], [0.62, -0.08], [0.46, -0.04], [0.48, 0.2], [0.44, 0.5], [0.58, 0.76, 1], [0.24, 0.78, 1], [0.18, 0.58], [-0.02, 0.66], [-0.02, 0.78, 1], [-0.42, 0.78], [-0.66, 0.62], [-0.66, 0.24], [-0.4, -0.06], [-0.04, -0.2], [0.14, -0.32]]), () => {
      teeth(ctx, coat.deep, -0.72, 0.0, 0.76, 0.34, 0.07);
      paint(ctx, mane.light, () => spline(ctx, [[0.5, -0.02], [0.54, 0.4], [0.36, 0.44], [0.32, 0.1]]));
      stroke(ctx, coat.deep, 0.035, () => { ctx.moveTo(-0.08, 0.7); ctx.bezierCurveTo(0.12, 0.3, -0.24, 0.12, -0.44, 0.34); });
    });
    stroke(ctx, ground, Math.max(0.05, 1.6 / px), ear(0, 0));
    paint(ctx, coat.mid, ear(0, 0));
    if (px > 24) stroke(ctx, coat.deep, 0.05, () => { ctx.moveTo(0.34, -0.54); ctx.quadraticCurveTo(0.2, -0.76, 0.17, -0.98); });
    eye(cloth, 0.5, -0.32, 0.045);
    if (px > 18) disc(ctx, dark, 0.76, -0.24, 0.035);
  },
};

const hareRunning: Figure = {
  reach: 1.16,
  clear: [[0.66, -0.2, 0.36], [0.1, 0.0, 0.46], [-0.5, 0.04, 0.44], [0.16, -0.5, 0.28], [0.9, 0.34, 0.26], [-0.96, 0.36, 0.26]],
  draw: (cloth) => {
    const { ctx, coat, mane, dark, px } = cloth;
    legs(cloth, [
      [[-0.4, 0.06, 0.26], [-0.6, 0.26, 0.15], [-0.86, 0.3, 0.09], [-1.12, 0.46, 0.08]],
      [[0.4, 0.1, 0.15], [0.66, 0.26, 0.09], [0.94, 0.4, 0.07]],
    ], coat.deep);
    disc(ctx, mane.light, -0.76, -0.04, 0.12);
    legs(cloth, [
      [[-0.46, 0.02, 0.36], [-0.74, 0.18, 0.18], [-0.98, 0.12, 0.1], [-1.2, 0.26, 0.08]],
      [[0.38, 0.08, 0.17], [0.7, 0.14, 0.1], [1.02, 0.22, 0.07]],
    ], coat.mid);
    paint(ctx, coat.deep, () => spline(ctx, [[0.6, -0.4, 1], [0.36, -0.68], [0.04, -0.8], [0.02, -0.7], [0.28, -0.46], [0.54, -0.3, 1]]));
    body(cloth, () => spline(ctx, [[0.56, -0.44], [0.76, -0.42], [0.94, -0.26], [0.98, -0.16], [0.82, -0.06], [0.62, 0.02], [0.44, 0.22], [0.1, 0.22], [-0.3, 0.2], [-0.6, 0.2], [-0.76, -0.02], [-0.58, -0.24], [-0.16, -0.28], [0.2, -0.2], [0.4, -0.3]]), () => {
      teeth(ctx, coat.deep, -0.84, -0.22, 0.24, 0.34, 0.06);
      paint(ctx, mane.light, () => ctx.ellipse(0.12, 0.26, 0.42, 0.12, -0.04, 0, TAU));
    });
    paint(ctx, coat.mid, () => spline(ctx, [[0.62, -0.38, 1], [0.34, -0.52], [0.0, -0.54], [0.0, -0.44], [0.3, -0.34], [0.58, -0.28, 1]]));
    if (px > 24) stroke(ctx, coat.deep, 0.03, () => { ctx.moveTo(0.52, -0.36); ctx.quadraticCurveTo(0.3, -0.46, 0.08, -0.48); });
    eye(cloth, 0.74, -0.26, 0.045);
    if (px > 18) disc(ctx, dark, 0.97, -0.2, 0.035);
  },
};

const pheasant: Figure = {
  reach: 1.24,
  clear: [[0.5, -0.4, 0.34], [0.16, 0.06, 0.46], [-0.5, 0.0, 0.34], [-0.96, -0.18, 0.28], [0.12, 0.6, 0.3]],
  draw: (cloth) => {
    const { ctx, coat, mane, trim, px, ground, dark, fruit } = cloth;
    const tail = () => spline(ctx, [[-0.2, -0.04, 1], [-0.7, -0.22], [-1.24, -0.5, 1], [-0.86, -0.08], [-1.18, -0.06, 1], [-0.66, 0.14], [-0.2, 0.24, 1]]);
    stroke(ctx, ground, Math.max(0.08, 2.4 / px), tail);
    paint(ctx, mane.mid, tail);
    if (px > 26) clipped(ctx, tail, () => stroke(ctx, mane.deep, 0.05, () => { for (let i = 0; i < 9; i++) { ctx.moveTo(-0.32 - i * 0.11, -0.6); ctx.lineTo(-0.26 - i * 0.11, 0.3); } }));
    stroke(ctx, trim.mid, Math.max(0.05, 1 / px), () => { for (const x of [0.08, 0.28]) { ctx.moveTo(x, 0.4); ctx.lineTo(x + 0.02, 0.84); ctx.lineTo(x + 0.18, 0.86); ctx.moveTo(x + 0.02, 0.84); ctx.lineTo(x - 0.12, 0.88); } });
    body(cloth, () => spline(ctx, [[0.52, -0.72], [0.66, -0.62], [0.68, -0.5], [0.6, -0.36], [0.62, -0.1], [0.56, 0.22], [0.26, 0.46], [-0.1, 0.4], [-0.36, 0.18], [-0.3, -0.04], [0.06, -0.14], [0.32, -0.3], [0.4, -0.54]]), () => {
      if (px > 26) stroke(ctx, coat.deep, 0.03, () => { for (const [x, y] of [[0.44, -0.04], [0.34, 0.12], [0.5, 0.14], [0.2, 0.26], [0.38, 0.28], [0.02, 0.32]]) { ctx.moveTo(x - 0.07, y); ctx.quadraticCurveTo(x, y + 0.09, x + 0.07, y); } });
    });
    const wing = () => spline(ctx, [[0.3, -0.12, 1], [-0.02, -0.1], [-0.46, 0.14, 1], [-0.1, 0.24], [0.2, 0.18]]);
    paint(ctx, trim.mid, wing);
    if (px > 26) stroke(ctx, trim.deep, 0.03, () => { for (const k of [0, 0.07, 0.14]) { ctx.moveTo(0.14, 0.0 + k); ctx.lineTo(-0.28 + k, 0.1 + k * 0.6); } });
    stroke(ctx, ground, 0.05, () => { ctx.moveTo(0.38, -0.4); ctx.quadraticCurveTo(0.5, -0.32, 0.62, -0.38); });
    disc(ctx, fruit.mid, 0.56, -0.58, 0.085);
    paint(ctx, trim.light, () => { ctx.moveTo(0.66, -0.64); ctx.lineTo(0.86, -0.53); ctx.lineTo(0.66, -0.5); ctx.closePath(); });
    paint(ctx, mane.mid, () => blade(ctx, 0.48, -0.7, 0.24, 0.05, -2.5));
    if (px > 18) disc(ctx, dark, 0.57, -0.59, 0.032);
  },
};

const heron: Figure = {
  reach: 1.2,
  clear: [[0.24, -0.7, 0.34], [0.1, -0.2, 0.3], [-0.1, 0.12, 0.46], [-0.6, 0.2, 0.3], [0.0, 0.74, 0.3], [0.7, -0.76, 0.22]],
  draw: (cloth) => {
    const { ctx, coat, mane, trim, px, dark } = cloth;
    stroke(ctx, trim.mid, Math.max(0.045, 1 / px), () => { ctx.moveTo(-0.02, 0.36); ctx.lineTo(0.02, 1.0); ctx.lineTo(0.18, 1.02); ctx.moveTo(0.14, 0.34); ctx.lineTo(0.3, 0.6); ctx.lineTo(0.14, 0.78); });
    body(cloth, () => spline(ctx, [[0.24, -1.0], [0.42, -0.98], [0.5, -0.86], [0.38, -0.76], [0.24, -0.72], [0.18, -0.54], [0.3, -0.3], [0.38, -0.02], [0.26, 0.28], [-0.04, 0.42], [-0.4, 0.4], [-0.92, 0.46, 1], [-0.62, 0.16], [-0.28, -0.08], [0.06, -0.12], [0.12, -0.26], [0.02, -0.5], [0.06, -0.82]]), () => {
      teeth(ctx, coat.deep, 0.42, -0.1, 0.4, -0.2, 0.06);
    });
    const wing = () => spline(ctx, [[0.14, -0.02, 1], [-0.2, 0.0], [-0.54, 0.18], [-0.98, 0.54, 1], [-0.5, 0.42], [-0.14, 0.32], [0.12, 0.2]]);
    paint(ctx, mane.mid, wing);
    if (px > 26) stroke(ctx, mane.deep, 0.03, () => { for (const k of [0, 0.09, 0.18]) { ctx.moveTo(0.0, 0.06 + k); ctx.quadraticCurveTo(-0.3, 0.1 + k, -0.64 + k, 0.3 + k * 0.6); } });
    paint(ctx, trim.mid, () => { ctx.moveTo(0.46, -0.96); ctx.lineTo(0.98, -0.78); ctx.lineTo(0.46, -0.82); ctx.closePath(); });
    paint(ctx, mane.mid, () => { blade(ctx, 0.36, -0.98, 0.52, 0.05, 2.75, 0.04); });
    eye(cloth, 0.38, -0.9);
  },
};

const tree = (fruits: 'orange' | 'pomegranate'): Figure => ({
  reach: 1.12,
  clear: [[0, -0.36, 0.72], [0, 0.6, 0.36]],
  draw: ({ ctx, px, trim, leaf, fruit, ground, mane }) => {
    const trunk = (joints: readonly Joint[]) => () => limb(ctx, joints);
    const wood: readonly (readonly Joint[])[] = [
      [[-0.04, 1.0, 0.24], [0.02, 0.66, 0.11], [-0.03, 0.3, 0.1], [0.02, -0.2, 0.09]],
      [[0.0, 0.42, 0.08], [-0.24, 0.12, 0.07], [-0.34, -0.12, 0.05]],
      [[0.0, 0.36, 0.08], [0.26, 0.1, 0.07], [0.32, -0.14, 0.05]],
    ];
    for (const joints of wood) paint(ctx, trim.deep, trunk(joints));
    const crown: Knots = fruits === 'orange'
      ? [[0, -1.06], [0.4, -0.94], [0.68, -0.62], [0.72, -0.24], [0.48, 0.06], [0.0, 0.14], [-0.48, 0.06], [-0.72, -0.24], [-0.68, -0.62], [-0.4, -0.94]]
      : [[0, -1.08], [0.26, -0.98], [0.34, -0.76], [0.62, -0.66], [0.74, -0.36], [0.56, -0.12], [0.24, -0.14], [0, 0.04], [-0.24, -0.14], [-0.56, -0.12], [-0.74, -0.36], [-0.62, -0.66], [-0.34, -0.76], [-0.26, -0.98]];
    stroke(ctx, ground, Math.max(0.08, 2.4 / px), () => spline(ctx, crown));
    paint(ctx, leaf.deep, () => spline(ctx, crown));
    // Leaves in rows, all pointing out from the middle
    const rows = px > 40 ? 4 : px > 20 ? 3 : 2;
    for (let row = rows; row >= 1; row--) {
      const count = row * 5 + 3;
      paint(ctx, row % 2 ? leaf.mid : leaf.light, () => {
        for (let i = 0; i < count; i++) {
          const angle = (i / count) * TAU + row * 0.4;
          const reach = (row / (rows + 0.4)) * 0.74;
          const squeeze = fruits === 'orange' ? 1 : 1 + 0.09 * Math.cos(angle * 4 + Math.PI);
          blade(ctx, Math.cos(angle) * reach * 0.94 * squeeze, -0.46 + Math.sin(angle) * reach * 0.8 * squeeze, 0.21, 0.08, angle + (i % 2 ? 0.5 : -0.5));
        }
      });
    }
    for (const [x, y] of [[0.02, -0.82], [-0.38, -0.68], [0.4, -0.64], [-0.16, -0.46], [0.22, -0.34], [-0.48, -0.3], [0.54, -0.28], [-0.12, -0.08]]) {
      const r = fruits === 'orange' ? 0.105 : 0.115;
      disc(ctx, ground, x, y, r + Math.max(0.03, 1 / px));
      disc(ctx, fruit.mid, x, y, r);
      if (px < 24) continue;
      if (fruits === 'orange') disc(ctx, fruit.light, x - 0.03, y - 0.035, r * 0.4);
      else {
        paint(ctx, fruit.mid, () => { ctx.moveTo(x - 0.05, y - r * 0.8); ctx.lineTo(x - 0.07, y - r * 1.5); ctx.lineTo(x, y - r * 1.15); ctx.lineTo(x + 0.07, y - r * 1.5); ctx.lineTo(x + 0.05, y - r * 0.8); });
        paint(ctx, mane.light, () => blade(ctx, x - 0.01, y - 0.07, 0.15, 0.045, 1.5));
      }
    }
  },
});

const LARGE: readonly Figure[] = [unicorn, stag, hound, garden, lion];
const SMALL: readonly Figure[] = [tree('orange'), hareSitting, pheasant, hareRunning, tree('pomegranate'), heron];

// scheme-mode: semantic — a dark ground from bg or the deepest palette colours, beasts in the palest, flowers from fgColors
export const millefleurTapestryHunt: PatternGenerator = {
  name: 'millefleur-tapestry-hunt',
  displayName: 'Millefleur Tapestry Hunt',
  description:
    'A medieval millefleur tapestry: on a dark woven ground full of small flowering plants, a unicorn, a stag, hounds, hares, birds and little orange trees stand in profile, softened by a fine horizontal weave.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const animalSize = getParam(options, paramDefs, 'animalSize');
    const flowers = getParam(options, paramDefs, 'flowers');
    const weave = getParam(options, paramDefs, 'weave');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.min(width, height) / granularity;
    const plantRand = forkRand(rand);
    const groundRoll = rand();

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.4);
    const pool = [...new Set(withoutColor(visible.length ? visible : fgColors, bg))];
    const tone = (color: string): Tone => {
      const dark = contrastRatio(color, ink) < 1.6;
      const mid = dark ? lerpColor(color, pale, 0.12) : color;
      return { mid, light: lerpColor(mid, pale, 0.4), deep: lerpColor(mid, ink, dark ? 0.6 : 0.36) };
    };
    const dyes = pool.length < 4 ? pool.flatMap((color) => [color, lerpColor(color, bg, 0.34), lerpColor(color, bg, 0.62)]) : pool;
    const tones = dyes.map(tone);
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const deepColors = [...new Set([ink, ...pool])].filter((color) => contrastRatio(color, pale) >= 4.6);
    const grounds = night ? [bg] : deepColors.length ? deepColors : [ink];
    const ground = night ? bg : lerpColor(pick(grounds, groundRoll), ink, 0.3);
    if (ground !== bg) {
      ctx.fillStyle = ground;
      ctx.fillRect(0, 0, width, height);
    }
    const yarn = (color: string): Tone => ({ mid: color, light: lerpColor(color, pale, 0.45), deep: lerpColor(color, ground, 0.38) });
    const lively = [...new Set([...pool, pale])].map((color) => (contrastRatio(color, ground) < 1.9 ? lerpColor(color, pale, 0.34) : color)).filter((color) => contrastRatio(color, ground) >= 1.6);
    const seen = lively.length ? lively : [contrastingColor(ground, [pale, ink], 2)];
    const greenColor = nearestHue(seen, 130);
    const green = yarn(lerpColor(greenColor, ground, 0.12));
    const blooms = withoutColor(seen, greenColor).map(yarn);
    const paleYarn = yarn(contrastRatio(pale, ground) >= 2 ? pale : contrastingColor(ground, [pale, ink], 3));
    const warmList = withoutColor(seen, greenColor);
    const gold = yarn(nearestHue(warmList, 44));
    const russet = yarn(lerpColor(nearestHue(warmList, 22), pale, 0.16));
    const orange = yarn(nearestHue(warmList, 14));
    const sky = yarn(nearestHue(warmList, 215));

    // ── Beasts and trees, laid out past the canvas too, since plants make room for them
    const margin = 1.8 * unit;
    const [spanX, spanY] = [width + margin * 2, height + margin * 2];
    const laid = tossLayout(rand, {
      width: spanX,
      height: spanY,
      granularity: Math.min(spanX, spanY) / unit,
      gap: 0.02,
      tiers: [
        { radius: 0.245 * animalSize, jitter: 0.06 },
        { radius: 0.13 * animalSize, jitter: 0.08 },
      ],
    }).map((item) => ({ ...item, x: item.x - margin, y: item.y - margin, rolls: Array.from({ length: 5 }, item.rand) }));
    const kinds = [LARGE, SMALL].map((list, tier) => {
      const own = laid.filter((item) => item.tier === tier);
      const spread = (kind: (i: number) => number) =>
        spreadKinds(own.map(({ x, y, r, rolls }, i) => ({ x, y, r: r * 1.25, roll: kind(i), order: rolls[4] })), list.length);
      // Twice, since a swap can bring two of a kind together
      const first = spread((i) => own[i].rolls[0]);
      const chosen = spread((i) => (first[i] + 0.5) / list.length);
      return new Map(own.map((item, i) => [item, list[chosen[i]]]));
    });
    const figures = laid.map((item) => {
      const figure = kinds[item.tier].get(item) ?? unicorn;
      return { ...item, figure, scale: item.r / figure.reach, side: item.rolls[1] < 0.5 ? -1 : 1 };
    });
    const bucket = Math.max(unit * 0.3, 8);
    const taken = new Map<string, [number, number, number][]>();
    for (const { x, y, figure, scale, side } of figures) {
      for (const [cx, cy, cr] of figure.clear) {
        const spot: [number, number, number] = [x + cx * scale * side, y + cy * scale, cr * scale];
        const key = `${Math.floor(spot[0] / bucket)},${Math.floor(spot[1] / bucket)}`;
        const list = taken.get(key);
        if (list) list.push(spot);
        else taken.set(key, [spot]);
      }
    }
    const isFree = (x: number, y: number, r: number) => {
      const [bx, by] = [Math.floor(x / bucket), Math.floor(y / bucket)];
      for (let j = by - 1; j <= by + 1; j++) {
        for (let i = bx - 1; i <= bx + 1; i++) {
          for (const [cx, cy, cr] of taken.get(`${i},${j}`) ?? []) if (Math.hypot(cx - x, cy - y) < cr + r * 0.72) return false;
        }
      }
      return true;
    };

    // ── A thousand flowers
    const open = mix(0.72, 1.18, flowers);
    const beds = tossLayout(plantRand, {
      width, height, granularity, gap: 0.004, accept: isFree,
      tiers: [
        { radius: 0.056, jitter: 0.12 },
        { radius: 0.037, jitter: 0.15 },
        ...(unit > 92 ? [{ radius: 0.013, jitter: 0.3 }] : []),
      ],
    });
    for (const { x, y, r, tier, rand: own } of beds) {
      const [kind, tint, center, lean, side, chance] = [own(), own(), own(), own(), own(), own()];
      if (chance > (tier === 0 ? 0.62 : 0.25) + flowers * 0.75 || r < 1.2) continue;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate((lean - 0.5) * 0.36);
      ctx.scale(side < 0.5 ? -r : r, r);
      const bloom = pick(blooms, tint);
      if (tier === 2) {
        if (kind < 0.5) paint(ctx, green.deep, () => { for (const turn of [-0.7, 0, 0.7]) blade(ctx, 0, 0.7, 1.4, 0.26, -Math.PI / 2 + turn); });
        else paint(ctx, bloom.deep, () => petals(ctx, 0, 0, 0.8, 4, 0.36, kind * 9));
      } else if (r < 3.4) {
        paint(ctx, green.mid, () => ctx.ellipse(0, 0.55, 0.7, 0.36, 0, 0, TAU));
        paint(ctx, bloom.mid, () => { for (const [dx, dy] of [[-0.5, -0.2], [0.1, -0.6], [0.56, -0.1]]) { ctx.moveTo(dx + 0.34, dy); ctx.arc(dx, dy, 0.34, 0, TAU); } });
      } else {
        const others = blooms.filter((candidate) => candidate !== bloom);
        const heart = others.length ? (center < 0.5 && gold !== bloom ? gold : pick(others, center)) : paleYarn;
        PLANTS[Math.floor(kind * PLANTS.length)]({ ctx, px: r, leaf: green, stem: lerpColor(green.mid, ground, 0.16), bloom, heart, open });
      }
      ctx.restore();
    }

    // ── The hunt
    for (const { x, y, r, rolls, figure, scale, side } of figures) {
      if (x < -r * 1.3 || x > width + r * 1.3 || y < -r * 1.3 || y > height + r * 1.3) continue;
      const light = figure === unicorn || figure === garden;
      const coats = figure === stag || figure === lion ? [russet, gold] : figure === hound ? [paleYarn, sky, paleYarn] : figure === heron ? [paleYarn, sky] : figure === pheasant ? [sky, orange, gold] : [paleYarn, russet, gold];
      const plain = coats.filter(({ mid }) => contrastRatio(mid, ground) >= 2.7);
      const coat = light || !plain.length ? paleYarn : pick(plain, rolls[2]);
      const against = (list: readonly Tone[]) => list.find(({ mid }) => contrastRatio(mid, coat.mid) >= 1.35) ?? { mid: coat.deep, light: coat.light, deep: lerpColor(coat.deep, ground, 0.4) };
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(scale * side, scale);
      figure.draw({
        ctx, px: scale, ground, coat, leaf: green, fruit: orange,
        mane: light ? against([gold, sky, russet]) : figure === stag ? paleYarn : against([russet, paleYarn, sky]),
        trim: figure === stag ? (coat === gold ? paleYarn : gold) : against([gold, orange, paleYarn]),
        dark: contrastingColor(coat.mid, [ground, ink, pale], 2),
      });
      ctx.restore();
    }

    // ── Ribs of the weave: a dark groove and a lit thread, level all the way across
    const pitch = Math.max(unit * mix(0.0052, 0.0098, weave), 2.6);
    const rows = Math.ceil(height / 2 / pitch) + 1;
    const groove = (offset: number, share: number) => () => {
      for (let j = -rows; j <= rows; j++) ctx.rect(0, height / 2 + (j + offset) * pitch, width, pitch * share);
    };
    ctx.globalAlpha = mix(0.08, 0.42, weave);
    paint(ctx, ground, groove(0, 0.36));
    ctx.globalAlpha = mix(0.02, 0.09, weave);
    paint(ctx, pale, groove(0.5, 0.3));
    ctx.globalAlpha = 1;
  },
};
