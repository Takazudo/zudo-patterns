import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, nearestHue, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'horseSize', label: 'Horse Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'canopy', label: 'Canopy', min: 0.6, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ornament', label: 'Ornament', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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
type Knots = readonly Knot[];
/** x, y and the thickness there. */
type Joint = readonly [number, number, number];

/** A leg, tail or lock: a soft tube through the joints. */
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

// ── Mounts, about two units tall, looking to the right ──────────────────────

interface Mount {
  ctx: Ctx;
  /** Pixels in one unit. */
  px: number;
  gap: string;
  coat: Tone;
  mane: Tone;
  cloth: Tone;
  trim: Tone;
  gold: Tone;
  dark: string;
  light: string;
  /** 0 to 1: how richly the mount is dressed. */
  rich: number;
}

const edged = ({ ctx, px, gap }: Mount, color: string, shape: Trace, width = 0.07) => cut(ctx, color, gap, shape, Math.max(width, 2.2 / px));

const jewel = ({ ctx, px, gold, light }: Mount, tone: Tone, x: number, y: number, r: number) => {
  if (r * px < 1) return;
  disc(ctx, gold.mid, x, y, r * 1.35);
  disc(ctx, tone.mid, x, y, r * 0.95);
  if (r * px > 4) disc(ctx, light, x - r * 0.3, y - r * 0.32, r * 0.3);
};

const rose = ({ ctx, px }: Mount, tone: Tone, leaf: Tone, x: number, y: number, r: number) => {
  paint(ctx, leaf.mid, () => { for (const s of [-1, 1]) ctx.ellipse(x + s * r * 0.9, y + r * 0.5, r * 0.6, r * 0.3, s * 0.6, 0, TAU); });
  disc(ctx, tone.mid, x, y, r);
  if (r * px < 4) return;
  stroke(ctx, tone.deep, r * 0.2, () => { ctx.arc(x, y, r * 0.55, 0.4, 3.6); ctx.moveTo(x + r * 0.2, y); ctx.arc(x, y, r * 0.2, 0, 4.4); });
};

const HOOF = 0.46;
const leg = (mount: Mount, joints: readonly Joint[], color: string, hoof: string) => {
  edged(mount, color, () => limb(mount.ctx, joints));
  const [[ax, ay], [bx, by, w]] = [joints[joints.length - 2], joints[joints.length - 1]];
  paint(mount.ctx, hoof, () => limb(mount.ctx, [[mix(ax, bx, HOOF), mix(ay, by, HOOF), w * 0.92], [bx, by, w * 1.14]]));
};

/** Far fore, far hind, near fore, near hind. */
type Pose = readonly [readonly Joint[], readonly Joint[], readonly Joint[], readonly Joint[]];

const JUMP: Pose = [
  [[0.6, 0, 0.24], [0.86, 0.1, 0.16], [1.14, -0.02, 0.11], [1.16, 0.24, 0.075], [1.25, 0.31, 0.13]],
  [[-0.4, 0, 0.3], [-0.44, 0.3, 0.2], [-0.74, 0.44, 0.11], [-0.86, 0.7, 0.08], [-0.97, 0.75, 0.13]],
  [[0.5, 0.02, 0.28], [0.7, 0.27, 0.18], [1.0, 0.25, 0.115], [0.94, 0.52, 0.08], [1.01, 0.62, 0.14]],
  [[-0.54, -0.04, 0.42], [-0.68, 0.24, 0.26], [-1.0, 0.32, 0.13], [-1.18, 0.58, 0.085], [-1.29, 0.65, 0.14]],
];
const GALLOP: Pose = [
  [[0.6, 0, 0.24], [0.9, 0.02, 0.16], [1.2, -0.04, 0.11], [1.44, 0.04, 0.075], [1.55, 0.0, 0.13]],
  [[-0.4, 0, 0.3], [-0.62, 0.28, 0.2], [-0.94, 0.32, 0.11], [-1.14, 0.56, 0.08], [-1.25, 0.6, 0.13]],
  [[0.5, 0.02, 0.28], [0.82, 0.18, 0.18], [1.12, 0.2, 0.115], [1.34, 0.37, 0.08], [1.46, 0.37, 0.14]],
  [[-0.54, -0.04, 0.42], [-0.84, 0.16, 0.26], [-1.13, 0.14, 0.13], [-1.38, 0.36, 0.085], [-1.49, 0.38, 0.14]],
];
const PRANCE: Pose = [
  [[0.6, 0, 0.24], [0.86, 0.12, 0.16], [1.12, 0.04, 0.11], [1.06, 0.31, 0.075], [1.13, 0.4, 0.13]],
  [[-0.4, 0, 0.3], [-0.2, 0.32, 0.2], [-0.42, 0.62, 0.11], [-0.32, 0.9, 0.08], [-0.24, 1.02, 0.14]],
  [[0.5, 0.02, 0.28], [0.52, 0.36, 0.18], [0.58, 0.64, 0.115], [0.54, 0.92, 0.08], [0.6, 1.02, 0.14]],
  [[-0.54, -0.04, 0.42], [-0.46, 0.3, 0.26], [-0.72, 0.6, 0.13], [-0.64, 0.9, 0.085], [-0.56, 1.02, 0.14]],
];

function saddle(mount: Mount, x: number, y: number, tilt: number) {
  const { ctx, px, cloth, trim, gold, rich, light } = mount;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(tilt);
  // Cloth with a scalloped hem, then the seat
  const drape = () => {
    ctx.moveTo(-0.33, -0.12);
    ctx.quadraticCurveTo(0, -0.02, 0.29, -0.09);
    ctx.lineTo(0.31, 0.3);
    for (let i = 0; i < 4; i++) {
      const from = 0.31 - i * 0.165;
      ctx.quadraticCurveTo(from - 0.0825, 0.46, from - 0.165, 0.3);
    }
    ctx.closePath();
  };
  edged(mount, cloth.mid, drape, 0.05);
  if (px > 26) {
    stroke(ctx, gold.mid, 0.032, () => {
      ctx.moveTo(0.27, -0.02);
      ctx.lineTo(0.26, 0.27);
      for (let i = 0; i < 4; i++) {
        const from = 0.26 - i * 0.142;
        ctx.quadraticCurveTo(from - 0.071, 0.38, from - 0.142, 0.27);
      }
      ctx.lineTo(-0.3, -0.02);
    });
  }
  if (rich > 0.35) for (let i = 0; i < 4; i++) jewel(mount, trim, 0.2275 - i * 0.165, 0.44, 0.032);
  if (rich > 0.55) {
    jewel(mount, trim, -0.02, 0.16, 0.062);
    if (px > 40) for (const [dx, dy] of [[-0.13, 0.16], [0.09, 0.16], [-0.02, 0.05], [-0.02, 0.27]]) disc(ctx, light, dx, dy, 0.02);
  }
  edged(mount, trim.mid, () => spline(ctx, [[-0.36, -0.08], [-0.44, -0.32], [-0.3, -0.3], [-0.16, -0.15], [0.08, -0.15], [0.2, -0.32], [0.3, -0.3], [0.26, -0.06], [0.14, 0.02], [-0.16, 0.03]]), 0.045);
  if (px > 30) stroke(ctx, trim.light, 0.024, () => { ctx.moveTo(-0.34, -0.24); ctx.quadraticCurveTo(-0.16, -0.06, 0.08, -0.08); ctx.quadraticCurveTo(0.18, -0.12, 0.24, -0.25); });
  ctx.restore();
}

/** Ostrich feathers on the head. */
function plume(mount: Mount, x: number, y: number, tone: Tone) {
  const { ctx, gold, rich } = mount;
  const feathers = rich > 0.6 ? [[-0.75, 0.42], [-0.32, 0.52], [0.12, 0.42]] : [[-0.35, 0.46]];
  feathers.forEach(([lean, length], i) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(lean);
    const feather = () => spline(ctx, [[0, 0, 1], [-0.09, -length * 0.4], [-0.09, -length * 0.8], [-0.02, -length], [-0.16, -length * 1.02], [-0.23, -length * 0.82], [-0.12, -length * 1.16], [0.07, -length * 1.02], [0.1, -length * 0.6]]);
    edged(mount, i % 2 ? tone.mid : tone.light, feather, 0.035);
    ctx.restore();
  });
  jewel(mount, mount.trim, x, y, 0.05);
  if (rich <= 0.35) disc(ctx, gold.mid, x, y, 0.05);
}

const HORSE: Knots = [[0.7, -1.02], [0.88, -0.99], [1.04, -0.8], [1.17, -0.58], [1.13, -0.45], [1.0, -0.46], [0.88, -0.6], [0.77, -0.56], [0.78, -0.3], [0.76, -0.02], [0.57, 0.17], [0.16, 0.2], [-0.24, 0.12], [-0.52, 0.18], [-0.78, 0.0], [-0.77, -0.28], [-0.46, -0.41], [-0.08, -0.28], [0.18, -0.33], [0.34, -0.64], [0.5, -0.92]];

const horse = (pose: Pose) => (mount: Mount) => {
  const { ctx, px, coat, mane, trim, gold, dark, light, rich } = mount;
  leg(mount, pose[0], coat.deep, gold.deep);
  leg(mount, pose[1], coat.deep, gold.deep);
  for (const [tint, joints] of [
    [mane.mid, [[-0.72, -0.2, 0.12], [-1.0, -0.42, 0.22], [-1.28, -0.2, 0.27], [-1.3, 0.12, 0.2], [-1.54, 0.3, 0.01]]],
    [mane.light, [[-0.74, -0.16, 0.08], [-1.0, -0.28, 0.12], [-1.16, -0.04, 0.16], [-1.1, 0.26, 0.12], [-1.26, 0.48, 0.01]]],
  ] as const) edged(mount, tint, () => limb(ctx, joints), 0.05);
  leg(mount, pose[2], coat.mid, gold.mid);
  leg(mount, pose[3], coat.mid, gold.mid);
  const outline = () => spline(ctx, HORSE);
  edged(mount, coat.mid, outline);
  clipped(ctx, outline, () => {
    // Shade along the belly and under the jaw
    paint(ctx, coat.deep, () => spline(ctx, [[-0.86, 0.06], [-0.5, 0.05], [-0.2, 0.0], [0.2, 0.09], [0.54, 0.05], [0.7, -0.14], [0.68, -0.5], [0.8, -0.6], [1.0, 0.2], [0.2, 0.4], [-0.8, 0.4]]));
    if (px > 36) {
      stroke(ctx, coat.light, 0.035, () => { ctx.moveTo(-0.68, -0.28); ctx.quadraticCurveTo(-0.5, -0.37, -0.36, -0.31); ctx.moveTo(0.42, -0.64); ctx.quadraticCurveTo(0.52, -0.84, 0.66, -0.92); });
      paint(ctx, coat.light, () => { for (const [x, y] of [[-0.6, -0.14], [-0.5, -0.24], [-0.46, -0.08], [-0.66, -0.02]]) { ctx.moveTo(x + 0.028, y); ctx.arc(x, y, 0.028, 0, TAU); } });
    }
  });
  // Muscles where the legs meet the body
  paint(ctx, coat.mid, () => { ctx.ellipse(-0.54, 0.04, 0.2, 0.15, 0.7, 0, TAU); ctx.moveTo(0.64, 0.04); ctx.ellipse(0.5, 0.04, 0.14, 0.13, 0, 0, TAU); });

  // Harness: breast collar with roses, crupper, girth, bridle
  const strap = (draw: Trace, width = 0.075) => {
    stroke(ctx, trim.mid, width, draw);
    if (px > 40) { ctx.save(); ctx.setLineDash([0, 0.07]); stroke(ctx, gold.light, width * 0.4, draw); ctx.restore(); }
  };
  strap(() => { ctx.moveTo(0.22, -0.3); ctx.quadraticCurveTo(0.44, 0.02, 0.76, -0.06); });
  if (rich > 0.3) strap(() => { ctx.moveTo(-0.32, -0.34); ctx.quadraticCurveTo(-0.52, -0.1, -0.76, -0.14); }, 0.06);
  if (rich > 0.45) for (const [x, y] of [[0.34, -0.14], [0.52, -0.02], [0.7, -0.05]]) rose(mount, mount.cloth, mount.mane, x, y, 0.062);
  if (rich > 0.7) for (const [x, y] of [[-0.42, -0.22], [-0.58, -0.13]]) jewel(mount, trim, x, y + 0.03, 0.04);
  saddle(mount, -0.05, -0.27, 0.03);
  strap(() => { ctx.moveTo(0.76, -0.94); ctx.quadraticCurveTo(0.82, -0.76, 1.0, -0.5); ctx.moveTo(0.94, -0.92); ctx.quadraticCurveTo(0.94, -0.78, 0.84, -0.7); }, 0.05);
  stroke(ctx, trim.mid, Math.max(0.03, 1 / px), () => { ctx.moveTo(1.0, -0.54); ctx.quadraticCurveTo(0.6, -0.24, 0.08, -0.5); });
  if (px > 24) jewel(mount, trim, 1.0, -0.55, 0.036);

  // Mane blown back in rolled locks
  for (let i = 0; i < 6; i++) {
    const t = i / 5;
    const [x, y] = [mix(0.7, 0.24, t) - Math.sin(t * Math.PI) * 0.05, mix(-1.02, -0.4, t)];
    const size = mix(0.3, 0.38, Math.sin(t * Math.PI));
    const lock = () => limb(ctx, [[x + 0.05, y + 0.04, 0.16], [x - size * 0.6, y - size * 0.24, 0.21], [x - size * 1.24, y + size * 0.1, 0.17], [x - size * 1.9, y - size * 0.3, 0.012]]);
    edged(mount, i % 2 ? mane.light : mane.mid, lock, 0.035);
  }
  paint(ctx, coat.mid, () => spline(ctx, [[0.66, -0.98, 1], [0.62, -1.18], [0.68, -1.28, 1], [0.79, -1.14], [0.8, -0.98, 1]]));
  edged(mount, mane.mid, () => spline(ctx, [[0.74, -1.04, 1], [0.92, -1.08], [1.02, -0.88], [0.94, -0.72, 1], [0.9, -0.9], [0.78, -0.96]]), 0.03);
  plume(mount, 0.72, -1.1, rich > 0.5 ? mount.cloth : trim);
  if (px > 16) {
    disc(ctx, light, 0.93, -0.79, 0.056);
    disc(ctx, dark, 0.945, -0.785, 0.038);
    stroke(ctx, dark, Math.max(0.016, 0.6 / px), () => { ctx.moveTo(1.12, -0.56); ctx.lineTo(1.13, -0.58); ctx.moveTo(1.12, -0.48); ctx.quadraticCurveTo(1.06, -0.5, 1.02, -0.54); });
  }
};

const hare = (mount: Mount) => {
  const { ctx, px, coat, mane, trim, dark, light, rich, gold } = mount;
  leg(mount, [[0.46, 0.04, 0.24], [0.78, 0.14, 0.15], [1.08, 0.08, 0.13], [1.3, 0.14, 0.12]], coat.deep, coat.light);
  leg(mount, [[-0.42, 0.06, 0.34], [-0.5, 0.4, 0.22], [-0.9, 0.46, 0.13], [-1.2, 0.62, 0.13]], coat.deep, coat.light);
  edged(mount, light, () => spline(ctx, [[-0.78, -0.12], [-0.9, -0.34], [-1.06, -0.32], [-1.08, -0.12], [-0.96, 0.04], [-0.8, 0.04]]), 0.05);
  const ear = (dx: number, dy: number) => () => spline(ctx, [[0.7 + dx, -0.8, 1], [0.62 + dx, -1.02 + dy], [0.4 + dx, -1.3 + dy], [0.14 + dx, -1.42 + dy], [0.04 + dx, -1.34 + dy], [0.1 + dx, -1.1 + dy], [0.3 + dx, -0.86 + dy], [0.5 + dx, -0.7, 1]]);
  edged(mount, coat.deep, ear(0.17, 0.0), 0.05);
  leg(mount, [[0.42, 0.06, 0.26], [0.72, 0.3, 0.17], [1.02, 0.34, 0.14], [1.2, 0.5, 0.13]], coat.mid, coat.light);
  leg(mount, [[-0.46, 0.0, 0.5], [-0.6, 0.32, 0.3], [-1.02, 0.24, 0.16], [-1.36, 0.38, 0.14]], coat.mid, coat.light);
  const outline = () => spline(ctx, [[0.54, -0.86], [0.76, -0.92], [0.96, -0.8], [1.08, -0.62], [1.1, -0.46], [0.98, -0.34], [0.8, -0.28], [0.72, -0.12], [0.6, 0.12], [0.26, 0.24], [-0.2, 0.2], [-0.56, 0.24], [-0.82, 0.02], [-0.74, -0.3], [-0.4, -0.46], [0.0, -0.36], [0.26, -0.4], [0.42, -0.62]]);
  edged(mount, coat.mid, outline);
  clipped(ctx, outline, () => {
    paint(ctx, coat.deep, () => spline(ctx, [[-0.9, 0.12], [-0.4, 0.06], [0.2, 0.1], [0.6, -0.06], [0.9, 0.2], [0.2, 0.5], [-0.8, 0.5]]));
    paint(ctx, light, () => ctx.ellipse(1.04, -0.4, 0.2, 0.16, -0.2, 0, TAU));
  });
  paint(ctx, coat.mid, () => ctx.ellipse(-0.5, 0.06, 0.24, 0.2, 0.4, 0, TAU));
  edged(mount, coat.mid, ear(0, 0), 0.05);
  if (px > 18) paint(ctx, mane.light, () => spline(ctx, [[0.58, -0.84, 1], [0.5, -1.02], [0.34, -1.22], [0.16, -1.32], [0.18, -1.12], [0.36, -0.9], [0.52, -0.78, 1]]));
  stroke(ctx, trim.mid, 0.12, () => { ctx.moveTo(0.4, -0.46); ctx.quadraticCurveTo(0.56, -0.2, 0.8, -0.26); });
  if (rich > 0.3) {
    // Bow and bell at the throat
    paint(ctx, mount.cloth.mid, () => { for (const s of [-1, 1]) spline(ctx, [[0.72, -0.16, 1], [0.72 + s * 0.24, -0.3], [0.72 + s * 0.26, -0.02]]); });
    jewel(mount, trim, 0.72, -0.14, 0.055);
  }
  if (rich > 0.6) for (const [x, y] of [[-0.42, -0.3], [-0.56, -0.2], [-0.68, -0.08]]) jewel(mount, trim, x, y, 0.036);
  saddle(mount, -0.08, -0.33, 0.06);
  stroke(ctx, gold.mid, Math.max(0.026, 1 / px), () => { ctx.moveTo(0.94, -0.5); ctx.quadraticCurveTo(0.6, -0.3, 0.06, -0.56); });
  if (px > 16) {
    disc(ctx, light, 0.82, -0.66, 0.085);
    disc(ctx, dark, 0.836, -0.655, 0.062);
    disc(ctx, dark, 1.1, -0.57, 0.045);
    if (px > 40) stroke(ctx, dark, 0.014, () => { for (const [y, end] of [[-0.44, -0.5], [-0.41, -0.4], [-0.38, -0.3]]) { ctx.moveTo(1.06, y); ctx.lineTo(1.32, end); } });
  }
};

const swan = (mount: Mount) => {
  const { ctx, px, coat, trim, gold, dark, rich, cloth, light, mane } = mount;
  const tail = () => spline(ctx, [[-0.6, 0.1, 1], [-1.0, -0.16], [-1.36, -0.46, 1], [-1.18, -0.06], [-1.36, 0.02, 1], [-1.0, 0.24], [-0.6, 0.4, 1]]);
  edged(mount, coat.deep, tail);
  const outline = () => spline(ctx, [[0.62, -1.28], [0.84, -1.3], [0.98, -1.14], [0.92, -1.0], [0.76, -1.02], [0.62, -1.02], [0.54, -0.86], [0.66, -0.6], [0.86, -0.3], [0.86, 0.06], [0.6, 0.4], [0.1, 0.54], [-0.5, 0.48], [-0.88, 0.2], [-0.7, -0.08], [-0.2, -0.16], [0.28, -0.14], [0.46, -0.3], [0.36, -0.6], [0.3, -0.9], [0.4, -1.16]]);
  edged(mount, coat.mid, outline);
  clipped(ctx, outline, () => {
    paint(ctx, coat.deep, () => spline(ctx, [[-0.9, 0.34], [-0.3, 0.3], [0.4, 0.3], [0.8, 0.02], [1.1, 0.4], [0.2, 0.8], [-0.8, 0.8]]));
    if (px > 30) stroke(ctx, coat.deep, 0.03, () => { for (const [x, y] of [[0.52, 0.0], [0.66, -0.1], [0.6, 0.14], [0.74, 0.06], [0.46, 0.2]]) { ctx.moveTo(x - 0.07, y); ctx.quadraticCurveTo(x, y + 0.1, x + 0.07, y); } });
  });
  // Raised wing in three rows of feathers
  for (const [grow, tint] of [[1, coat.light], [0.74, mane.light], [0.48, mane.mid]] as const) {
    const wing = () => {
      ctx.moveTo(0.3, 0.2);
      ctx.bezierCurveTo(0.34, -0.1 * grow, 0.1, -0.5 * grow, -0.4 * grow, -0.86 * grow);
      for (let i = 0; i < 5; i++) {
        const [a, b] = [i / 5, (i + 1) / 5];
        const tip = (t: number): [number, number] => [mix(-0.4, -0.62, t) * grow - Math.sin(t * Math.PI) * 0.36 * grow, mix(-0.86, 0.3, t) * grow];
        const [x1, y1] = tip(b);
        const [mx, my] = tip((a + b) / 2);
        ctx.quadraticCurveTo(mx - 0.2 * grow, my - 0.02, x1 + 0.07 * grow, y1);
      }
      ctx.quadraticCurveTo(-0.1, 0.42, 0.3, 0.2);
      ctx.closePath();
    };
    edged(mount, tint, wing, 0.045);
  }
  stroke(ctx, trim.mid, 0.09, () => { ctx.moveTo(0.38, -0.5); ctx.quadraticCurveTo(0.52, -0.42, 0.7, -0.52); });
  if (rich > 0.4) jewel(mount, cloth, 0.6, -0.42, 0.075);
  if (rich > 0.6) for (const [x, y] of [[0.28, 0.42], [0.0, 0.46], [-0.28, 0.44]]) rose(mount, cloth, mane, x, y, 0.075);
  edged(mount, gold.mid, () => spline(ctx, [[0.94, -1.2, 1], [1.12, -1.1], [1.28, -0.94, 1], [1.08, -0.98], [0.9, -1.02, 1]]), 0.03);
  paint(ctx, dark, () => spline(ctx, [[0.84, -1.2, 1], [0.99, -1.18], [0.96, -1.06], [0.86, -1.1, 1]]));
  if (px > 16) disc(ctx, light, 0.83, -1.17, 0.034);
  if (rich > 0.3) edged(mount, gold.mid, () => { ctx.moveTo(0.52, -1.28); ctx.lineTo(0.46, -1.5); ctx.lineTo(0.58, -1.4); ctx.lineTo(0.66, -1.56); ctx.lineTo(0.74, -1.4); ctx.lineTo(0.86, -1.48); ctx.lineTo(0.8, -1.28); ctx.closePath(); }, 0.03);
};

const RIDE: readonly ((mount: Mount) => void)[] = [horse(JUMP), hare, horse(PRANCE), swan, horse(GALLOP)];

// scheme-mode: semantic — bg behind the ride, the palest and darkest colours for lamps and eyes, paint from fgColors
export const carouselHorses: PatternGenerator = {
  name: 'carousel-horses',
  displayName: 'Carousel Horses',
  description:
    'A fairground carousel in full swing: painted horses with saddles, plumes and flowing manes gallop on twisted golden poles beside a hare and a swan, under a scalloped canopy with mirrors and light bulbs.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const horseSize = getParam(options, paramDefs, 'horseSize');
    const canopy = getParam(options, paramDefs, 'canopy');
    const ornament = getParam(options, paramDefs, 'ornament');
    const granularity = getParam(options, paramDefs, 'granularity');
    const places = forkPlaces(rand);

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
    const goldColor = nearestHue(pool, 42);
    const gold = tone(goldColor);
    const shade = night ? lerpColor(ink, '#000000', 0.4) : ink;
    const paleTone: Tone = { mid: pale, light: lerpColor(pale, '#ffffff', 0.5), deep: lerpColor(pale, ink, 0.24) };
    const inkTone: Tone = { mid: lerpColor(ink, pale, 0.08), light: lerpColor(ink, pale, 0.4), deep: lerpColor(ink, '#000000', 0.3) };
    const coats = [...(contrastRatio(pale, bg) >= 1.35 ? [paleTone, paleTone] : []), ...tones, ...(contrastRatio(ink, bg) >= 1.6 ? [inkTone] : [])];
    const apart = (list: readonly Tone[], bases: readonly string[], ratio: number) => {
      const found = list.filter(({ mid }) => bases.every((base) => contrastRatio(mid, base) >= ratio));
      return found.length ? found : [tone(contrastingColor(bases[0], [pale, ink, bg], 2))];
    };

    const { width, height } = enterVisibleFrame(ctx, options);
    const unit = Math.min(width, height) / granularity;
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.clip();
    const decks = Math.max(1, Math.round(height / unit));
    const tall = height / decks;
    const hair = Math.max(1, unit * 0.003);

    for (let deck = 0; deck < decks; deck++) {
      const own = places(1, deck);
      const top = deck * tall;
      const roll = Array.from({ length: 12 }, own);
      /** Rounding of the ride: 0 in the middle of the picture, 1 at its sides. */
      const bow = (x: number) => ((x - width / 2) / (width / 2)) ** 2;
      const curve = Math.min(0.05 * unit, width * 0.03);
      const roof = Math.max(0.155 * unit, Math.min(0.235 * unit, tall - 0.7 * unit)) * canopy;
      const base = Math.max(0.1 * unit, Math.min(0.15 * unit, tall * 0.16));
      const floorY = top + tall - base;
      const eaves = (x: number) => top + roof + curve * bow(x);
      const deckEdge = (x: number) => floorY - curve * bow(x);
      const [paintA, paintB] = [pick(tones, roll[0]), pick(apart(tones, [pick(tones, roll[0]).mid], 1.25), roll[1])];
      const third = pick(apart(tones, [paintA.mid], 1.2), roll[2]);

      ctx.save();
      ctx.beginPath();
      ctx.rect(0, top, width, tall + 1);
      ctx.clip();

      // ── The drum in the middle: arched mirrors, kept quiet
      const quiet = (color: string, share: number) => lerpColor(bg, color, share);
      const farFloor = floorY - 0.085 * unit;
      const archStep = 0.36 * unit;
      const shift = roll[3];
      const wall = quiet(paintA.mid, night ? 0.2 : 0.16);
      paint(ctx, wall, () => ctx.rect(0, top, width, farFloor - top));
      for (let i = Math.floor(-width / 2 / archStep) - 1; i <= width / 2 / archStep + 1; i++) {
        const x = width / 2 + (i + shift) * archStep;
        const [w, springY] = [archStep * 0.34, eaves(x) + 0.2 * unit];
        const arch = (grow: number) => () => {
          ctx.moveTo(x - w * grow, farFloor);
          ctx.lineTo(x - w * grow, springY);
          ctx.arc(x, springY, w * grow, Math.PI, 0);
          ctx.lineTo(x + w * grow, farFloor);
          ctx.closePath();
        };
        paint(ctx, quiet(gold.mid, night ? 0.36 : 0.34), arch(1.1));
        paint(ctx, quiet(pale, night ? 0.16 : 0.6), arch(0.96));
        clipped(ctx, arch(0.96), () =>
          paint(ctx, quiet(pale, night ? 0.24 : 0.95), () => {
            for (const [offset, band] of [[-0.5, 0.5], [0.5, 0.18]]) {
              ctx.moveTo(x + (offset - 1.6) * w, farFloor);
              ctx.lineTo(x + (offset + 0.9) * w, springY - w);
              ctx.lineTo(x + (offset + band + 0.9) * w, springY - w);
              ctx.lineTo(x + (offset + band - 1.6) * w, farFloor);
              ctx.closePath();
            }
          }),
        );
        const pillar = x + archStep / 2;
        paint(ctx, quiet(paintA.mid, 0.42), () => ctx.rect(pillar - w * 0.13, top, w * 0.26, farFloor - top));
      }

      // ── Floor boards
      const boards = quiet(gold.mid, night ? 0.42 : 0.5);
      const edge = (offset: number, back = false) => {
        for (let k = 0; k <= 24; k++) {
          const x = ((back ? 24 - k : k) / 24) * width;
          if (k || back) ctx.lineTo(x, deckEdge(x) + offset);
          else ctx.moveTo(x, deckEdge(x) + offset);
        }
      };
      paint(ctx, boards, () => { edge(-0.115 * unit); edge(0.01 * unit, true); ctx.closePath(); });
      stroke(ctx, lerpColor(boards, shade, 0.3), hair, () => {
        for (let i = -40; i <= 40; i++) {
          const [near, far] = [width / 2 + i * 0.13 * unit, width / 2 + i * 0.112 * unit];
          if (Math.abs(near - width / 2) > width * 0.6) continue;
          ctx.moveTo(far, deckEdge(far) - 0.115 * unit);
          ctx.lineTo(near, deckEdge(near) + 0.01 * unit);
        }
      });

      const pole = (x: number, from: number, to: number, w: number, a: string, b: string, line: string) => {
        stroke(ctx, line, w * 1.5, () => { ctx.moveTo(x, from); ctx.lineTo(x, to); });
        paint(ctx, a, () => ctx.rect(x - w / 2, from, w, to - from));
        if (w < 2.4) return;
        clipped(ctx, () => ctx.rect(x - w / 2, from, w, to - from), () =>
          paint(ctx, b, () => {
            const pitch = w * 2.1;
            for (let y = from - pitch; y < to + pitch; y += pitch) {
              ctx.moveTo(x - w / 2, y + w * 0.9);
              ctx.lineTo(x + w / 2, y);
              ctx.lineTo(x + w / 2, y + w * 0.8);
              ctx.lineTo(x - w / 2, y + w * 1.7);
              ctx.closePath();
            }
          }),
        );
      };

      // ── Two rings of mounts: the far one goes the other way
      const heading = roll[4] < 0.5 ? 1 : -1;
      const order = RIDE.map((draw) => ({ draw, key: own() })).sort((p, q) => p.key - q.key);
      const lowest = floorY - curve;
      const ceiling = top + roof * 1.26;
      const zone = lowest - ceiling;
      const nearSize = Math.min(0.192 * unit, zone * 0.39) * horseSize;
      const middle = lowest - nearSize * 1.02 - Math.max(0, zone - nearSize * 2.5) * 0.5;
      for (const ring of [0, 1]) {
        const near = ring === 1;
        const size = near ? nearSize : nearSize * 0.66;
        const step = nearSize * 3.02;
        const phase = roll[5] + (near ? 0 : 0.42 + roll[6] * 0.16);
        const fade = (color: string) => (near ? color : lerpColor(color, wall, night ? 0.5 : 0.46));
        const dim = ({ mid, light, deep }: Tone): Tone => ({ mid: fade(mid), light: fade(light), deep: fade(deep) });
        const last = Math.ceil(width / 2 / step) + 1;
        for (let i = -last; i <= last; i++) {
          const x = width / 2 + (i + phase - 0.5) * step;
          if (x < -size * 1.8 || x > width + size * 1.8) continue;
          const dress = places(2, deck, ring, i);
          const slot = (((i + ring * 2) % RIDE.length) + RIDE.length) % RIDE.length;
          const { draw } = order[slot];
          const wave = Math.sin((i * 0.37 + phase) * TAU);
          const y = near ? middle + wave * size * 0.24 : middle - nearSize * 0.24 - wave * size * 0.22;
          const coat = pick(coats, (((dress() + i * 0.381966) % 1) + 1) % 1);
          const trims = apart(tones, [coat.mid], 1.3);
          const cloth = pick(trims, dress());
          const trim = pick(apart([...tones, paleTone], [coat.mid, cloth.mid], 1.25), dress());
          const mane = pick(apart([...tones, paleTone, inkTone], [coat.mid, near ? bg : coat.mid], 1.35), dress());
          pole(x - size * 0.05 * heading, top, near ? deckEdge(x) - 0.012 * unit : farFloor + 0.01 * unit, size * (near ? 0.13 : 0.12), fade(gold.mid), fade(contrastRatio(gold.mid, pale) >= 1.3 ? lerpColor(gold.light, pale, 0.4) : gold.deep), fade(bg));
          if (near) {
            ctx.globalAlpha = 0.25;
            paint(ctx, shade, () => ctx.ellipse(x, deckEdge(x) - 0.03 * unit, size * 0.8, size * 0.1, 0, 0, TAU));
            ctx.globalAlpha = 1;
          }
          ctx.save();
          ctx.translate(x, y);
          ctx.scale(size * heading * (near ? 1 : -1), size);
          ctx.rotate(near ? -0.07 * Math.cos((i * 0.37 + phase) * TAU) : 0);
          draw({
            ctx, px: size, gap: near ? bg : wall, rich: near ? ornament : Math.min(0.5, ornament),
            coat: dim(coat), mane: dim(mane), cloth: dim(cloth), trim: dim(trim), gold: dim(gold),
            dark: fade(contrastRatio(ink, coat.mid) >= 1.5 ? ink : inkTone.deep), light: fade(contrastRatio(pale, coat.mid) >= 1.2 ? pale : coat.deep),
          });
          ctx.restore();
          // The pole comes out in front of the saddle
          const knob = y - size * 0.6;
          pole(x - size * 0.05 * heading, top, knob, size * (near ? 0.13 : 0.12), fade(gold.mid), fade(contrastRatio(gold.mid, pale) >= 1.3 ? lerpColor(gold.light, pale, 0.4) : gold.deep), fade(bg));
          disc(ctx, fade(gold.deep), x - size * 0.05 * heading, knob, size * 0.12);
          disc(ctx, fade(gold.light), x - size * 0.05 * heading, knob, size * 0.075);
        }
      }

      // ── Bulbs
      const bulbs = (line: (x: number) => number, r: number, spacing: number) => {
        if (r < 1) return;
        const count = Math.ceil(width / 2 / spacing) + 1;
        for (let i = -count; i <= count; i++) {
          const x = width / 2 + (i + 0.5) * spacing;
          const y = line(x);
          disc(ctx, shade, x, y, r * 1.45);
          disc(ctx, gold.mid, x, y, r * 1.2);
          disc(ctx, pale, x, y, r * 0.86);
        }
      };

      // ── Platform skirt
      const skirtTop = (x: number) => deckEdge(x) + 0.006 * unit;
      paint(ctx, paintA.mid, () => { edge(0.006 * unit); ctx.lineTo(width, top + tall + 2); ctx.lineTo(0, top + tall + 2); ctx.closePath(); });
      const swagStep = 0.24 * unit;
      for (let i = Math.floor(-width / 2 / swagStep) - 1; i <= width / 2 / swagStep + 1; i++) {
        const x = width / 2 + i * swagStep;
        const y = skirtTop(x) + base * 0.3;
        paint(ctx, paintB.mid, () => { ctx.moveTo(x - swagStep * 0.46, y); ctx.quadraticCurveTo(x, y + base * 0.94, x + swagStep * 0.46, y); ctx.quadraticCurveTo(x, y + base * 0.26, x - swagStep * 0.46, y); });
        stroke(ctx, gold.mid, Math.max(hair * 1.2, 0.006 * unit), () => { ctx.moveTo(x - swagStep * 0.46, y); ctx.quadraticCurveTo(x, y + base * 0.94, x + swagStep * 0.46, y); });
        disc(ctx, gold.mid, x + swagStep * 0.5, y, 0.02 * unit);
        disc(ctx, third.mid, x + swagStep * 0.5, y, 0.012 * unit);
      }
      stroke(ctx, gold.deep, 0.034 * unit, () => edge(0.012 * unit));
      stroke(ctx, gold.mid, 0.024 * unit, () => edge(0.008 * unit));
      if (ornament > 0.4) bulbs((x) => deckEdge(x) + 0.01 * unit, 0.0085 * unit, 0.075 * unit);

      // ── Canopy: striped cloth, mirrored board, scallops
      const board = roof * 0.4;
      const boardTop = (x: number) => eaves(x) - board - roof * 0.14;
      const stripe = 0.17 * unit;
      const strip = (upper: (x: number) => number, lower: (x: number) => number) => () => {
        for (let k = 0; k <= 24; k++) { const x = (k / 24) * width; if (k) ctx.lineTo(x, upper(x)); else ctx.moveTo(x, upper(x)); }
        for (let k = 24; k >= 0; k--) { const x = (k / 24) * width; ctx.lineTo(x, lower(x)); }
        ctx.closePath();
      };
      paint(ctx, paintA.mid, strip(() => top - 2, (x) => boardTop(x) + 2));
      paint(ctx, contrastRatio(paleTone.mid, paintA.mid) >= 1.3 ? paleTone.mid : paintB.mid, () => {
        for (let i = Math.floor(-width / stripe) - 2; i <= width / stripe + 2; i += 2) {
          const [x0, x1] = [width / 2 + i * stripe, width / 2 + (i + 1) * stripe];
          const lean = (x: number) => width / 2 + (x - width / 2) * 0.72;
          ctx.moveTo(lean(x0), top - 2);
          ctx.lineTo(lean(x1), top - 2);
          ctx.lineTo(x1, boardTop(x1) + 2);
          ctx.lineTo(x0, boardTop(x0) + 2);
          ctx.closePath();
        }
      });
      // Scallops hang below the board
      const scallop = 0.125 * unit;
      const lobes = Math.ceil(width / 2 / scallop) + 1;
      for (const pass of [0, 1]) {
        for (let i = -lobes; i <= lobes; i++) {
          const x = width / 2 + (i + (pass ? 0 : 0.5)) * scallop;
          const y = eaves(x) - roof * 0.15;
          const drop = roof * (pass ? 0.27 : 0.35);
          const lobe = () => { ctx.moveTo(x - scallop / 2, y - 2); ctx.lineTo(x - scallop / 2, y + drop * 0.3); ctx.bezierCurveTo(x - scallop / 2, y + drop, x - scallop * 0.18, y + drop * 1.1, x, y + drop * 1.26); ctx.bezierCurveTo(x + scallop * 0.18, y + drop * 1.1, x + scallop / 2, y + drop, x + scallop / 2, y + drop * 0.3); ctx.lineTo(x + scallop / 2, y - 2); ctx.closePath(); };
          const color = pass ? (i % 2 ? paintA.mid : contrastRatio(paleTone.mid, paintA.mid) >= 1.3 ? paleTone.mid : paintB.mid) : third.deep;
          stroke(ctx, pass ? gold.mid : gold.deep, Math.max(hair * 2, 0.011 * unit), lobe);
          paint(ctx, color, lobe);
          if (pass && ornament > 0.3 && unit > 150) {
            disc(ctx, gold.mid, x, y + drop * 1.36, 0.011 * unit);
            disc(ctx, i % 2 ? paleTone.mid : third.mid, x, y + drop * 0.62, 0.014 * unit * mix(0.7, 1.3, ornament));
          }
        }
      }
      paint(ctx, third.mid, strip(boardTop, (x) => eaves(x) - roof * 0.12));
      const panel = 0.3 * unit;
      for (let i = Math.floor(-width / 2 / panel) - 1; i <= width / 2 / panel + 1; i++) {
        const x = width / 2 + (i + roll[7]) * panel;
        const y = boardTop(x) + board * 0.5;
        const h = board * 0.36;
        disc(ctx, gold.deep, x, y, h * 1.22);
        disc(ctx, gold.mid, x, y, h * 1.1);
        const glass = () => ctx.arc(x, y, h * 0.86, 0, TAU);
        paint(ctx, lerpColor(third.mid, pale, 0.45), glass);
        clipped(ctx, glass, () => paint(ctx, paleTone.mid, () => { ctx.moveTo(x - h, y + h * 0.4); ctx.lineTo(x + h * 0.4, y - h); ctx.lineTo(x + h, y - h); ctx.lineTo(x - h * 0.6, y + h); ctx.closePath(); }));
        // Scrolls between the mirrors
        const mid = x + panel / 2;
        const my = boardTop(mid) + board * 0.5;
        const curl = () => { for (const s of [-1, 1]) { ctx.moveTo(mid, my + h * 0.5); ctx.bezierCurveTo(mid + s * h * 0.8, my + h * 0.7, mid + s * h * 1.5, my + h * 0.1, mid + s * h * 1.1, my - h * 0.4); ctx.bezierCurveTo(mid + s * h * 0.8, my - h * 0.7, mid + s * h * 0.5, my - h * 0.2, mid + s * h * 0.8, my); } };
        if (ornament > 0.45) stroke(ctx, gold.mid, Math.max(hair, h * 0.17), curl);
        if (h * 0.34 > 1.5) {
          disc(ctx, gold.mid, mid, my, h * 0.42);
          disc(ctx, paintA.mid, mid, my, h * 0.28);
        }
      }
      const rail = (line: (x: number) => number, w: number, color: string) => stroke(ctx, color, w, () => { for (let k = 0; k <= 24; k++) { const x = (k / 24) * width; if (k) ctx.lineTo(x, line(x)); else ctx.moveTo(x, line(x)); } });
      for (const line of [boardTop, (x: number) => eaves(x) - roof * 0.12]) {
        rail(line, 0.026 * unit, gold.deep);
        rail(line, 0.018 * unit, gold.mid);
      }
      const spacing = 0.075 * unit * mix(1.5, 0.9, ornament);
      bulbs(boardTop, 0.0095 * unit, spacing);
      bulbs((x) => eaves(x) - roof * 0.12, 0.0095 * unit, spacing);
      ctx.restore();
    }
    ctx.restore();
  },
};
