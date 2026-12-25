import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, hasWarmth, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'burstSize', label: 'Burst Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'devices', label: 'Devices (megaphones only to all kinds)', min: 0.2, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'impact', label: 'Impact (spikes, sparks & flying things)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
const SKIN = ['#f3c9a5', '#dba178', '#b07448', '#74492d'];
type Ctx = CanvasRenderingContext2D;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * Path text with absolute numbers: M, L, Q, C and Z as in SVG, E x y rx ry [turn]
 * for an ellipse, R x y w h [r] for a box, and O or W for a closed or an open
 * curve through the listed points.
 */
function trace(ctx: Ctx, text: string) {
  for (const [, name, rest] of text.matchAll(/([A-Z])([^A-Z]*)/g)) {
    const n = (rest.match(/-?\d*\.?\d+/g) ?? []).map(Number);
    if (name === 'M') ctx.moveTo(n[0], n[1]);
    else if (name === 'L') for (let i = 0; i < n.length; i += 2) ctx.lineTo(n[i], n[i + 1]);
    else if (name === 'Q') for (let i = 0; i < n.length; i += 4) ctx.quadraticCurveTo(n[i], n[i + 1], n[i + 2], n[i + 3]);
    else if (name === 'C') for (let i = 0; i < n.length; i += 6) ctx.bezierCurveTo(n[i], n[i + 1], n[i + 2], n[i + 3], n[i + 4], n[i + 5]);
    else if (name === 'Z') ctx.closePath();
    else if (name === 'R') {
      ctx.moveTo(n[0], n[1]);
      ctx.roundRect(n[0], n[1], n[2], n[3], n[4] ?? 0);
    } else if (name === 'E') {
      const turn = n[4] ?? 0;
      ctx.moveTo(n[0] + Math.cos(turn) * n[2], n[1] + Math.sin(turn) * n[2]);
      ctx.ellipse(n[0], n[1], n[2], n[3], turn, 0, TAU);
    } else {
      const count = n.length / 2;
      const closed = name === 'O';
      const at = (i: number) => (closed ? (i + count) % count : Math.max(0, Math.min(count - 1, i))) * 2;
      ctx.moveTo(n[0], n[1]);
      for (let i = 0; i < (closed ? count : count - 1); i++) {
        const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
        ctx.bezierCurveTo(
          n[b] + (n[c] - n[a]) / 6, n[b + 1] + (n[c + 1] - n[a + 1]) / 6,
          n[c] - (n[d] - n[b]) / 6, n[c + 1] - (n[d + 1] - n[b + 1]) / 6,
          n[c], n[c + 1],
        );
      }
      if (closed) ctx.closePath();
    }
  }
}

/** Draws in a motif's own units: about 100 from its centre to its edge. */
class Pen {
  /** Leave out what would be smaller than a pixel or two */
  readonly plain: boolean;
  private readonly thin: number;

  constructor(readonly ctx: Ctx, pixels: number, readonly gap: string) {
    this.plain = pixels < 0.62;
    this.thin = 1 / pixels;
  }
  fill(color: string, path: string) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.fill();
  }
  line(color: string, width: number, path: string) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = Math.max(width, this.thin);
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.stroke();
  }
  /** A shape with a thin line in the colour behind it, so it stands apart from its neighbours */
  cut(color: string, path: string, width = 3) {
    this.line(this.gap, width, path);
    this.fill(color, path);
  }
  /** A round-ended line with the same kind of gap */
  limb(color: string, width: number, path: string) {
    this.line(this.gap, width + 3, path);
    this.line(color, width, path);
  }
  inside(path: string, draw: () => void) {
    this.ctx.save();
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.clip();
    draw();
    this.ctx.restore();
  }
  at(x: number, y: number, scale: number, turn: number, draw: () => void) {
    this.ctx.save();
    this.ctx.translate(x, y);
    this.ctx.rotate(turn);
    this.ctx.scale(scale, scale);
    draw();
    this.ctx.restore();
  }
}

const starPath = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  const corners = Array.from({ length: points * 2 }, (_, i) => {
    const a = turn + (i / (points * 2)) * TAU;
    const d = i % 2 ? r * inner : r;
    return `${(x + Math.cos(a) * d).toFixed(2)} ${(y + Math.sin(a) * d).toFixed(2)}`;
  });
  return `M${corners[0]}L${corners.slice(1).join(' ')}Z`;
};

// ── Devices. The sound leaves at (0, 0) to the right, the device is about 110 long. ──

interface Paint {
  a: string;
  b: string;
  c: string;
  light: string;
  ink: string;
  skin: string;
}
type Triple = readonly [x: number, y: number, r: number];
interface Device {
  /** Range of directions, in radians below the horizon */
  aim: [number, number];
  /** How far the device itself turns with its direction */
  follow: number;
  /** The burst starts on the front of the device and covers it */
  behind?: boolean;
  /** Circles that cover the device, x, y and radius: other bursts stay off them */
  room: readonly Triple[];
  draw: (pen: Pen, paint: Paint) => void;
}

const megaphone: Device = {
  aim: [-0.75, 0.45],
  follow: 1,
  room: [[-26, 0, 38], [-76, 0, 24], [-60, 40, 26], [-84, 84, 22], [-110, 114, 18]],
  draw: (pen, { a, b, c, light, ink, skin }) => {
    // Arm, grip and fingers
    pen.limb(b, 27, 'M-64 58Q-78 92 -112 118');
    pen.cut(light, 'M-78 50L-48 58L-52 71L-83 62Z');
    pen.cut(skin, 'O-74 48 -72 30 -60 22 -42 26 -40 44 -48 58 -66 58');
    pen.cut(ink, 'M-62 8L-60 30L-44 30L-42 10Z');
    for (const y of [22, 30.5, 39, 47]) pen.cut(skin, `R${-68 + (y - 22) * 0.12} ${y} ${30 - (y - 22) * 0.2} 9.4 4.6`, 2.4);
    pen.cut(c, 'R-90 -13 24 26 5');
    pen.cut(ink, 'R-96 -8 8 16 3');
    const cone = 'M-6 -42L-68 -15L-68 15L-6 42Z';
    pen.cut(a, cone);
    pen.inside(cone, () => {
      pen.fill(light, 'M-34 -40L-20 -46L-20 46L-34 40Z');
      pen.fill(lerpColor(a, ink, 0.25), 'M-70 6L0 22L0 50L-70 24Z');
      pen.fill(lerpColor(light, ink, 0.2), 'M-34 14L-20 17L-20 46L-34 40Z');
    });
    pen.cut(light, 'E-4 0 11 44');
    pen.fill(ink, 'E-2 0 7 36');
    pen.fill(c, 'E-6 0 5 13');
  },
};

const trumpet: Device = {
  aim: [-0.7, 0.4],
  follow: 1,
  room: [[-22, 0, 34], [-64, 4, 32], [-104, 6, 28], [-142, 0, 12]],
  draw: (pen, { a, b, light, ink }) => {
    const shade = lerpColor(a, ink, 0.28);
    pen.limb(shade, 7, 'M-104 26L-52 26C-38 26 -38 0 -52 0M-104 26C-120 26 -120 0 -104 0');
    for (const x of [-88, -76, -64]) {
      pen.cut(light, `R${x - 2.4} -26 5 16 1`, 2.4);
      pen.cut(b, `R${x - 5} -31 10 6 3`, 2.4);
      pen.cut(a, `R${x - 5} -15 10 46 4`);
    }
    pen.limb(a, 7, 'M-134 0L-56 0');
    pen.cut(light, 'M-150 -7L-140 -4L-140 4L-150 7Q-154 0 -150 -7Z');
    const bell = 'M-60 -5C-36 -6 -14 -12 -3 -38L-3 38C-14 12 -36 6 -60 5Z';
    pen.cut(a, bell);
    pen.inside(bell, () => pen.fill(light, 'M-54 -4C-34 -5 -18 -10 -8 -28L-10 -14C-20 -4 -36 -1 -54 -1Z'));
    pen.cut(light, 'E-2 0 8 40');
    pen.fill(ink, 'E-0.6 0 5 33');
  },
};

const horn: Device = {
  aim: [-0.35, 0.2],
  follow: 1,
  room: [[-26, 0, 42], [-80, 0, 24], [-61, 44, 16], [-61, 84, 14], [-61, 122, 14]],
  draw: (pen, { a, b, c, light, ink }) => {
    pen.cut(ink, 'R-66 6 10 130 2');
    pen.line(ink, 5, 'M-61 44L-36 14');
    pen.cut(c, 'R-98 -17 34 34 8');
    pen.fill(ink, 'R-92 -9 4 18 2M0 0R-84 -9 4 18 2M0 0R-76 -9 4 18 2');
    const bell = 'M-66 -13C-40 -16 -20 -24 -5 -46L-5 46C-20 24 -40 16 -66 13Z';
    pen.cut(a, bell);
    pen.inside(bell, () => {
      pen.fill(lerpColor(a, ink, 0.25), 'M-70 4C-40 8 -20 16 0 34L0 60L-70 30Z');
      pen.fill(b, 'M-44 -40L-34 -40L-34 40L-44 40Z');
    });
    pen.cut(light, 'E-3 0 12 48');
    pen.cut(b, 'E-1.4 0 8 39', 2);
    pen.fill(ink, 'E0 0 4.6 26');
  },
};

const radio: Device = {
  aim: [-0.75, -0.25],
  follow: 0.16,
  behind: true,
  room: [[0, 0, 40], [-45, 0, 44], [-92, 0, 44], [-92, -58, 14]],
  draw: (pen, { a, b, c, light, ink }) => {
    pen.line(ink, 3, 'M-72 -34L-104 -92');
    pen.fill(ink, 'E-104 -92 5 5');
    pen.line(ink, 10, 'M-86 -36L-86 -50Q-86 -56 -80 -56L-6 -56Q0 -56 0 -50L0 -36');
    pen.line(c, 5, 'M-86 -36L-86 -50Q-86 -56 -80 -56L-6 -56Q0 -56 0 -50L0 -36');
    pen.cut(a, 'R-118 -38 152 76 9');
    pen.fill(lerpColor(a, ink, 0.25), 'M-116 24L32 24L32 29Q32 36 25 36L-109 36Q-116 36 -116 29Z');
    pen.cut(light, 'R-62 -28 34 16 2', 2.4);
    pen.line(ink, 1.6, 'M-57 -15L-57 -20M-51 -15L-51 -22M-45 -15L-45 -20M-39 -15L-39 -22M-33 -15L-33 -20');
    pen.line(b, 2.4, 'M-48 -27L-48 -13');
    pen.cut(b, 'R-61 -4 7 9 2M0 0R-51 -4 7 9 2M0 0R-41 -4 7 9 2', 2.4);
    pen.cut(light, 'E-55 18 5 5M0 0E-37 18 5 5', 2.4);
    for (const x of [-90, 0]) {
      pen.cut(light, `E${x} 0 28 28`);
      pen.fill(ink, `E${x} 0 22 22`);
      pen.fill(b, `E${x} 0 16 16`);
      pen.fill(ink, `E${x} 0 8 8`);
    }
  },
};

const gramophone: Device = {
  aim: [-0.55, -0.15],
  follow: 0.5,
  room: [[-16, -5, 44], [-62, -4, 26], [-104, 18, 20], [-92, 76, 32], [-46, 76, 32]],
  draw: (pen, { a, b, c, light, ink }) => {
    pen.cut(b, 'M-112 56L-26 56L-20 96L-118 96Z');
    pen.fill(lerpColor(b, ink, 0.3), 'M-116 84L-22 84L-20 95L-117 95Z');
    pen.cut(c, 'R-122 94 106 9 3');
    pen.cut(ink, 'E-68 52 44 9');
    pen.fill(c, 'E-68 51 14 3');
    pen.line(ink, 5, 'M-24 74L-10 74L-10 86');
    pen.cut(light, 'E-10 88 4 4', 2.4);
    pen.line(ink, 14, 'M-100 50C-124 10 -96 -14 -58 -6');
    pen.line(a, 8, 'M-100 50C-124 10 -96 -14 -58 -6');
    const bell = 'M-70 -13C-44 -18 -22 -26 -10 -50Q6 -52 6 -40Q18 -34 12 -20Q22 -8 12 4Q18 20 6 28Q4 44 -10 42C-22 20 -44 8 -70 3Z';
    pen.cut(a, bell);
    pen.inside(bell, () => {
      pen.line(lerpColor(a, ink, 0.35), 2.6, 'M-70 -9Q-20 -18 6 -42M-70 -6Q-20 -8 14 -20M-70 -4Q-20 -2 14 6M-70 -1Q-20 8 6 32');
    });
    pen.cut(light, 'M-6 -46Q8 -46 5 -34Q14 -28 9 -16Q16 -6 9 4Q14 18 4 24Q4 38 -6 38C-14 18 -14 -26 -6 -46Z', 2.6);
    pen.fill(ink, 'E-3 -4 6 26');
  },
};

const DEVICES: Device[] = [megaphone, trumpet, horn, radio, gramophone];

// ── Things that fly away, about 20 across ───────────────────────────────────

const FLYING: ((pen: Pen, paint: Paint) => void)[] = [
  (pen, { a, light, ink }) => {
    pen.cut(a, 'M-14 2C-10 -8 0 -10 8 -8C12 -14 20 -12 20 -6L26 -4L20 -1C18 8 8 12 -2 10L-20 16L-16 8L-24 6Z', 2.4);
    pen.cut(light, 'M-6 -2C-10 -14 -20 -18 -26 -16C-24 -6 -16 4 -4 6ZM2 -4C2 -16 -4 -24 -10 -26C-14 -16 -8 -4 0 2Z', 2.2);
    pen.fill(ink, 'E14 -6 1.8 1.8');
  },
  (pen, { a, b, ink }) => {
    pen.cut(a, 'M-12 6L-15 -18Q0 -23 15 -18L12 6Z', 2.4);
    pen.fill(b, 'M-13 0L-12.3 6L12.3 6L13 0Q0 4 -13 0Z');
    pen.cut(a, 'O-24 4 -10 5 0 7 10 5 24 4 14 12 0 14 -14 12', 2.4);
    void ink;
  },
  (pen, { a, b, light }) => {
    pen.cut(a, 'M-20 -12L-6 -12C-4 -4 4 0 16 2C24 4 24 12 20 12L-20 12Z', 2.4);
    pen.fill(light, 'M-20 8L21 8L20 12L-20 12Z');
    pen.line(b, 2, 'M-5 -6L1 -9M0 -2L6 -5');
  },
  (pen, { a, b, light }) => {
    pen.line(pen.gap, 7, 'M14 -6C26 -8 24 8 12 6');
    pen.line(a, 3.4, 'M14 -6C26 -8 24 8 12 6');
    pen.cut(a, 'M-16 -10L16 -10C16 6 8 14 0 14C-8 14 -16 6 -16 -10Z', 2.4);
    pen.fill(light, 'M-15.6 -4L15.6 -4L14.6 1L-14.6 1Z');
    pen.fill(b, 'E4 -18 3 4 0.6E-7 -20 2.4 3.4 -0.4');
  },
  (pen, { b }) => pen.cut(b, 'M4 -24L-14 4L-3 4L-8 24L14 -6L2 -6L12 -24Z', 2.6),
  (pen, { a, b }) => {
    let petals = '';
    for (let i = 0; i < 6; i++) petals += `E${(Math.cos((i / 6) * TAU) * 11).toFixed(1)} ${(Math.sin((i / 6) * TAU) * 11).toFixed(1)} 7.4 7.4`;
    pen.line(pen.gap, 2.4, petals);
    pen.fill(a, petals);
    pen.fill(b, 'E0 0 6.4 6.4');
  },
  (pen, { a, light, ink }) => {
    pen.cut(a, 'O-20 0 -8 -11 8 -8 14 0 8 8 -8 11M12 0L24 -11L20 0L24 11Z', 2.4);
    pen.line(light, 2, 'M-4 -8Q2 0 -4 8M4 -6Q8 0 4 6');
    pen.fill(ink, 'E-12 -2 2 2');
  },
  (pen, { a }) => pen.cut(a, starPath(0, 0, 20, 5, 0.46), 2.6),
];

// ── Bursts ──────────────────────────────────────────────────────────────────

interface Burst {
  /** Horn mouth on the canvas, and the direction of the sound */
  x: number;
  y: number;
  angle: number;
  /** Reach in pixels */
  reach: number;
  spikes: { a: number; r: number }[];
}

const SPREAD = 1.36;
/** Length of the spikes at an angle to the sound: widest straight ahead, short beside the horn */
const envelope = (a: number) => 0.34 + 0.66 * Math.pow(Math.max(0, Math.cos(a * 1.04)), 0.6);

function makeBurst(random: Rand, x: number, y: number, angle: number, reach: number, impact: number): Burst {
  const count = 8;
  const spikes: Burst['spikes'] = [];
  for (let i = 0; i <= count * 2; i++) {
    const [turn, long] = [random(), random()];
    const t = (i + (i > 0 && i < count * 2 ? (turn - 0.5) * 0.55 : 0)) / (count * 2);
    const a = (t * 2 - 1) * SPREAD;
    spikes.push({ a, r: envelope(a) * (i % 2 ? 0.9 + long * 0.28 : mix(0.8, 0.6, impact) + long * 0.05) });
  }
  return { x, y, angle, reach, spikes };
}

/** The jagged outline; `size` below 1 gives the rings inside it. */
function traceBurst(ctx: Ctx, { x, y, angle, reach, spikes }: Burst, size: number) {
  const lead = reach * 0.24 * (1 - size);
  const [cx, cy] = [x + Math.cos(angle) * lead, y + Math.sin(angle) * lead];
  ctx.moveTo(cx - Math.cos(angle) * reach * 0.02, cy - Math.sin(angle) * reach * 0.02);
  for (const { a, r } of spikes) ctx.lineTo(cx + Math.cos(angle + a) * reach * r * size, cy + Math.sin(angle + a) * reach * r * size);
  ctx.closePath();
}

// ── Arrangement ─────────────────────────────────────────────────────────────

interface Circle {
  x: number;
  y: number;
  r: number;
}
interface Spot {
  side: number;
  aim: number;
  angle: number;
  mouth: { x: number; y: number };
  /** The circles of the device, on the canvas */
  room: Circle[];
}
interface Placed extends Spot {
  x: number;
  y: number;
  /** Radius of its place in the layout, in pixels */
  r: number;
  tier: number;
  scale: number;
  device: Device;
  /** Reach the burst would like to have, and the reach it gets */
  want: number;
  reach: number;
  turnClass: number;
  tint: number;
  spots: Spot[];
  own: Rand;
}

/** How far a burst from this spot can go before it runs into a circle, if that is less than `least` */
function reachTo({ mouth, angle }: Spot, circle: Circle, least = Infinity): number {
  const [dx, dy] = [circle.x - mouth.x, circle.y - mouth.y];
  const far = Math.sqrt(dx * dx + dy * dy);
  if (far <= circle.r) return 0;
  if (far - circle.r * 0.9 >= least * 1.06) return least;
  const turn = Math.abs(((Math.atan2(dy, dx) - angle + Math.PI * 5) % TAU) - Math.PI);
  const nearest = Math.max(0, turn - Math.asin(circle.r / far));
  return nearest > SPREAD ? least : Math.min(least, (far - circle.r * 0.9) / (envelope(nearest) * 1.06));
}
function reachPast(spot: Spot, circles: readonly Circle[], least = Infinity): number {
  for (const circle of circles) least = reachTo(spot, circle, least);
  return least;
}

/** How deep two devices sit in one another, in pixels */
function clash(p: readonly Circle[], q: readonly Circle[]): number {
  let deep = 0;
  for (const a of p) {
    for (const b of q) {
      const [dx, dy, both] = [a.x - b.x, a.y - b.y, a.r + b.r - deep];
      if (both > 0 && dx * dx + dy * dy < both * both) deep = a.r + b.r - Math.sqrt(dx * dx + dy * dy);
    }
  }
  return deep;
}
const isNear = (p: Circle, q: Circle, far: number) => (p.x - q.x) ** 2 + (p.y - q.y) ** 2 < ((p.r + q.r) * far) ** 2;
/** The bright middle of a burst */
const heart = ({ mouth, angle }: Spot, reach: number): Circle => ({ x: mouth.x + Math.cos(angle) * reach * 0.5, y: mouth.y + Math.sin(angle) * reach * 0.5, r: reach * 0.38 });

/**
 * Large shouts first, each turned to where it has room, then small ones in the
 * space that is left. No burst reaches the device of another shout.
 */
function arrangeShouts(rand: Rand, { width, height, unit, burstSize, kinds, shift }: { width: number; height: number; unit: number; burstSize: number; kinds: number; shift: number }): Placed[] {
  const placed: Placed[] = [];

  const place = (tier: number, radius: number, around: number) => {
    // Neighbours outside the picture take part, so a larger canvas shows the same arrangement
    const margin = unit * around;
    const [wide, tall] = [width + margin * 2, height + margin * 2];
    const fixed = [...placed];
    const items = tossLayout(rand, {
      width: wide,
      height: tall,
      granularity: Math.min(wide, tall) / unit,
      gap: 0,
      tiers: [{ radius, jitter: 0.1 }],
      accept: (x, y, r) => {
        const spot = { x: x - margin, y: y - margin, r: r * 0.7 };
        const inner = { ...spot, r: r * 0.55 };
        return fixed.every((other) => !isNear(spot, other, 2.6) || (clash([spot], other.room) <= 0 && reachTo(other, inner) > other.reach));
      },
    });
    const fresh = items.map((item): Placed => {
      const [x, y, r] = [item.x - margin, item.y - margin, item.r];
      const [aimRoll, sideRoll, turnRoll, tint] = Array.from({ length: 4 }, item.rand);
      const cell = radius * 2;
      const [col, row] = [Math.floor((x - width / 2) / unit / cell), Math.floor((y - height / 2) / unit / cell)];
      const device = DEVICES[(((col + row * 2 + tier + shift) % kinds) + kinds) % kinds];
      const scale = (r / 100) * 0.86;
      const spots = Array.from({ length: 10 }, (_, i): Spot => {
        const side = i % 2 === (sideRoll < 0.5 ? 0 : 1) ? 1 : -1;
        const aim = mix(device.aim[0], device.aim[1], ((i >> 1) / 5 + aimRoll) % 1);
        const angle = side > 0 ? aim : Math.PI - aim;
        const lift = device === horn || device === gramophone ? r * 0.3 : 0;
        const mouth = { x: x - Math.cos(angle) * r * 0.24, y: y - Math.sin(angle) * r * 0.24 - lift };
        const [cos, sin] = [Math.cos(aim * device.follow) * scale, Math.sin(aim * device.follow) * scale];
        // The first stretch of the burst belongs to the device: it shows where the sound comes from
        const start = { x: mouth.x + Math.cos(angle) * scale * 34, y: mouth.y + Math.sin(angle) * scale * 34, r: scale * 30 };
        return { side, aim, angle, mouth, room: [...device.room.map(([u, v, w]) => ({ x: mouth.x + side * (u * cos - v * sin), y: mouth.y + u * sin + v * cos, r: w * scale })), start] };
      });
      return { ...spots[0], x, y, r, tier, scale, device, want: r * 1.56 * burstSize, reach: 0, turnClass: Math.floor(turnRoll * 2), tint, spots, own: forkRand(item.rand) };
    });

    const neighbours = fresh.map((shout) => [...fixed, ...fresh].filter((other) => other !== shout && isNear(shout, other, 1.95)));
    // Neighbours take turns, so two of them rarely make way for each other at once
    for (const turn of [0, 1, 0, 1]) {
      const choices = fresh.map((shout, i) => {
        if (shout.turnClass !== turn) return undefined;
        let best = { cost: Infinity, spot: shout.spots[0] };
        shout.spots.forEach((spot, k) => {
          let [cost, free] = [k * 0.012, shout.want];
          for (const other of neighbours[i]) {
            cost += (Math.max(0, clash(spot.room, other.room)) / shout.scale) * 0.05;
            free = reachPast(spot, other.room, free);
            const theirs = other.reach || other.want;
            cost += (1 - reachPast(other, spot.room, theirs) / theirs) * 1.6;
            if (tier > 0) cost += (clash([heart(spot, shout.want)], [heart(other, theirs)]) / shout.r) * 0.7;
          }
          cost += (1 - free / shout.want) * 2;
          if (cost < best.cost) best = { cost, spot };
        });
        return best.spot;
      });
      choices.forEach((spot, i) => spot && Object.assign(fresh[i], spot));
    }

    // Whoever still stands in the way goes, the later one of two
    const order = new Map(fresh.map((shout, i) => [shout, i]));
    const stay = fresh.filter((shout, i) =>
      neighbours[i].every((other) => {
        const rank = order.get(other) ?? -1;
        if (rank < 0 && reachPast(other, shout.room) < other.reach) return false;
        const cramped = clash(shout.room, other.room) > shout.scale * 9 || reachPast(shout, other.room) < shout.want * 0.5;
        return !cramped || (rank >= 0 && (other.r < shout.r || (other.r === shout.r && rank > i)));
      }),
    );
    const everyone = [...fixed, ...stay];
    for (const shout of stay) {
      shout.reach = shout.want;
      for (const other of everyone) if (other !== shout && isNear(shout, other, 2.6)) shout.reach = reachPast(shout, other.room, shout.reach);
    }
    placed.push(...stay.filter((shout) => shout.reach > shout.want * 0.45));
  };
  place(0, 0.28, 2.6);
  place(1, 0.165, 1.9);
  place(2, 0.14, 1.4);
  place(3, 0.115, 1);
  return placed;
}

// scheme-mode: semantic — bg, the strongest palette colour as ink, the rest for bursts and devices
export const megaphoneShoutBursts: PatternGenerator = {
  name: 'megaphone-shout-bursts',
  displayName: 'Megaphone Shout Bursts',
  description:
    'Megaphones, trumpets, radios, gramophones and loudspeakers blast giant jagged comic bursts that crash into one another, with bold ink outlines, rays, print dots, sparks and flying hats, shoes and birds. Loud announcement and sale energy.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const burstSize = getParam(options, paramDefs, 'burstSize');
    const devices = getParam(options, paramDefs, 'devices');
    const impact = getParam(options, paramDefs, 'impact');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);

    const strongest = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const darkPaper = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const [light, ink] = darkPaper ? [strongest, bg] : [bg, strongest];
    const colors = [...new Set(withoutColor(fgColors, strongest).filter((color) => contrastRatio(color, bg) >= 1.4))];
    for (const t of [0.42, 0.7, 0.24]) if (colors.length < 3) colors.push(lerpColor(strongest, bg, t));
    const warm = hasWarmth(fgColors);

    const short = Math.min(width, height);
    const unit = Math.hypot(short / granularity, 190) * 0.96;
    const shift = Math.floor(whole() * 97);

    // ── Print dots on the paper, in soft patches
    const step = Math.max(7, unit * 0.026);
    const patch = Array.from({ length: 3 }, () => ({ a: whole() * TAU, f: 1.4 + whole() * 1.6, p: whole() * TAU }));
    ctx.fillStyle = lerpColor(bg, colors[shift % colors.length], darkPaper ? 0.3 : 0.32);
    ctx.beginPath();
    const [nx, ny] = [Math.ceil(width / step / 2) + 1, Math.ceil(height / step / 2) + 1];
    for (let j = -ny; j <= ny; j++) {
      for (let i = -nx; i <= nx; i++) {
        const [px, py] = [(i + (Math.abs(j) % 2) * 0.5) * step, j * step * 0.87];
        const wave = patch.reduce((sum, { a, f, p }) => sum + Math.sin(((px * Math.cos(a) + py * Math.sin(a)) / unit) * f * 2.4 + p), 0) / 3;
        const r = step * 0.46 * Math.min(1, Math.max(0, wave * 1.3 + 0.32));
        if (r < 0.6) continue;
        ctx.moveTo(width / 2 + px + r, height / 2 + py);
        ctx.arc(width / 2 + px, height / 2 + py, r, 0, TAU);
      }
    }
    ctx.fill();

    const kinds = Math.max(1, Math.round(devices * DEVICES.length));
    const placed = arrangeShouts(rand, { width, height, unit, burstSize, kinds, shift });
    const large = placed.filter(({ tier }) => tier === 0);
    const tintOf = ({ tint }: Placed) => Math.floor(tint * colors.length);
    const shouts = placed.map((shout) => {
      const { device, tier, side, aim, angle, scale, mouth, reach, room, own } = shout;
      const [depth, skinRoll] = [own(), own()];
      let start = tintOf(shout);
      if (tier > 0) {
        // A small burst never has the colours of a large one beside or behind it
        const behind = large.filter((other) => isNear(shout, other, 1.5)).map(tintOf);
        for (let i = 0; i < colors.length && behind.includes(start); i++) start = (start + 1) % colors.length;
      }
      const turned = colors.map((_, i) => colors[(i + start) % colors.length]);
      const burst = makeBurst(own, mouth.x, mouth.y, angle, reach, impact);
      const paint: Paint = {
        a: turned[1 % turned.length],
        b: turned[2 % turned.length],
        c: turned[0],
        light,
        ink,
        skin: warm ? SKIN[Math.floor(skinRoll * SKIN.length)] : lerpColor(light, ink, 0.12 + skinRoll * 0.3),
      };
      return { device, side, aim, scale, burst, turned, depth: depth + tier, paint, own, r: scale * 100, room };
    });
    type Shout = (typeof shouts)[number];

    const drawDevice = ({ device, side, aim, scale, burst, paint }: Shout) => {
      ctx.save();
      ctx.translate(burst.x, burst.y);
      ctx.scale(scale * side, scale);
      ctx.rotate(aim * device.follow);
      device.draw(new Pen(ctx, scale, ink), paint);
      ctx.restore();
    };

    const line = (r: number, share: number) => Math.max(1.3, r * share);
    const drawBurst = ({ burst, turned, r }: Shout) => {
      const { x, y, angle, reach } = burst;
      const [outer, core] = [turned[0], contrastingColor(turned[0], [...turned.slice(3), ...turned.slice(1), light], 1.35)];
      const rim = contrastingColor(outer, [light, ink], 1.5);
      const layer = (size: number, fill: string, stroke: string, w: number) => {
        ctx.beginPath();
        traceBurst(ctx, burst, size);
        ctx.lineJoin = 'miter';
        ctx.miterLimit = 6;
        ctx.strokeStyle = stroke;
        ctx.lineWidth = w;
        ctx.stroke();
        ctx.fillStyle = fill;
        ctx.fill();
      };
      // The outermost ring is paper: it breaks whatever lies behind
      layer(1, bg, bg, line(r, 0.17));
      layer(1, outer, ink, line(r, 0.085));
      ctx.save();
      ctx.beginPath();
      traceBurst(ctx, burst, 1);
      ctx.clip();
      const deep = lerpColor(outer, ink, 0.3);
      ctx.fillStyle = deep;
      const dots = Math.max(5, r * 0.062);
      const span = Math.ceil((reach * 1.2) / dots);
      ctx.beginPath();
      for (let j = -span; j <= span; j++) {
        for (let i = -span; i <= span; i++) {
          const [px, py] = [(i + (Math.abs(j) % 2) * 0.5) * dots, j * dots * 0.87];
          const far = Math.hypot(px, py) / reach;
          const size = dots * 0.62 * Math.min(1, (far - 0.42) * 1.7);
          if (size < 0.5 || far > 1.15) continue;
          ctx.moveTo(x + px + size, y + py);
          ctx.arc(x + px, y + py, size, 0, TAU);
        }
      }
      ctx.fill();
      ctx.restore();
      layer(0.79, rim, ink, line(r, 0.05));
      layer(0.67, core, ink, line(r, 0.035));
      // Rays from the horn
      ctx.save();
      ctx.beginPath();
      traceBurst(ctx, burst, 0.67);
      ctx.clip();
      ctx.fillStyle = contrastingColor(core, [light, ...turned.slice(1), ink].filter((color) => color !== core), 1.3);
      ctx.beginPath();
      burst.spikes.forEach(({ a, r: long }, i) => {
        const half = 0.028 + (long % 0.1) * 0.32;
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(angle + a - half) * reach, y + Math.sin(angle + a - half) * reach);
        ctx.lineTo(x + Math.cos(angle + a + half) * reach, y + Math.sin(angle + a + half) * reach);
      });
      ctx.fill();
      ctx.restore();
    };

    shouts.sort((p, q) => p.depth - q.depth);
    for (const shout of shouts) {
      if (shout.device.behind) drawDevice(shout);
      drawBurst(shout);
    }

    const clear = (x: number, y: number, r: number) => shouts.every(({ room }) => clash([{ x, y, r }], room) <= 0);

    // ── Crash marks where two bursts meet
    const core = ({ burst }: Shout) => ({
      x: burst.x + Math.cos(burst.angle) * burst.reach * 0.52,
      y: burst.y + Math.sin(burst.angle) * burst.reach * 0.52,
      r: burst.reach * 0.5,
    });
    shouts.forEach((front, i) => {
      let crashed = front.r < unit * 0.2;
      for (let j = 0; j < i; j++) {
        const back = shouts[j];
        const [p, q] = [core(front), core(back)];
        const gap = Math.hypot(q.x - p.x, q.y - p.y);
        if (crashed || gap > (p.r + q.r) * 0.96 || gap < p.r * 0.3) continue;
        crashed = true;
        const t = p.r / (p.r + q.r);
        const [cx, cy] = [mix(p.x, q.x, t), mix(p.y, q.y, t)];
        if (!clear(cx, cy, Math.min(p.r, q.r) * 0.5)) continue;
        const out = Math.atan2(q.y - p.y, q.x - p.x);
        const size = Math.min(p.r, q.r) * (0.24 + impact * 0.42);
        const random = forkRand(createSparkSeed(front.burst, back.burst));
        ctx.lineJoin = 'miter';
        // Splinters of the broken burst
        for (let k = 0; k < (size < 24 ? 0 : 2 + Math.round(impact * 5)); k++) {
          const [a, d, s, spin] = [out + (random() - 0.5) * 3.4, size * (1 + random() * 0.7), size * (0.16 + random() * 0.16), random() * TAU];
          const [sx, sy] = [cx + Math.cos(a) * d, cy + Math.sin(a) * d];
          ctx.beginPath();
          for (let c = 0; c < 3; c++) ctx.lineTo(sx + Math.cos(spin + c * 2.1) * s * (c ? 0.6 : 1.5), sy + Math.sin(spin + c * 2.1) * s * (c ? 0.6 : 1.5));
          ctx.closePath();
          ctx.strokeStyle = ink;
          ctx.lineWidth = line(size, 0.1);
          ctx.stroke();
          ctx.fillStyle = [back.turned[0], light, front.turned[0]][k % 3];
          ctx.fill();
        }
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(size / 100, size / 100);
        ctx.rotate(out);
        const pen = new Pen(ctx, size / 100, ink);
        const flash = (r: number) => {
          let path = '';
          for (let k = 0; k < 16; k++) {
            const a = (k / 16) * TAU;
            const d = r * (k % 2 ? 0.46 : 0.8 + ((k * 37) % 11) / 26);
            path += `${k ? 'L' : 'M'}${(Math.cos(a) * d * 0.8).toFixed(1)} ${(Math.sin(a) * d * 1.25).toFixed(1)}`;
          }
          return `${path}Z`;
        };
        pen.cut(light, flash(100), 12);
        pen.cut(contrastingColor(light, [front.turned[1 % front.turned.length], back.turned[1 % back.turned.length], ink], 1.6), flash(58), 5);
        ctx.restore();
      }
    });

    for (const shout of shouts) if (!shout.device.behind) drawDevice(shout);

    // ── Small things blown away
    for (const { burst, own, turned, paint, r } of shouts) {
      for (let k = 0; k < 5; k++) {
        const [chance, kind, off, far, spin] = Array.from({ length: 5 }, own);
        if (chance > impact * 0.85) continue;
        const a = burst.angle + (off - 0.5) * 2.1;
        const d = burst.reach * (0.98 + far * 0.42) * (0.5 + 0.5 * Math.cos(a - burst.angle));
        const scale = (r / 100) * (0.5 + chance * 0.55);
        const [fx, fy] = [burst.x + Math.cos(a) * d, burst.y + Math.sin(a) * d];
        if (scale < 0.42 || !clear(fx, fy, scale * 24)) continue;
        ctx.save();
        ctx.translate(fx, fy);
        ctx.scale(scale, scale);
        const pen = new Pen(ctx, scale, ink);
        ctx.save();
        ctx.rotate(a);
        pen.line(contrastingColor(bg, [darkPaper ? light : ink], 1.5), 2.6, 'M-32 -9L-52 -13M-32 0L-60 0M-32 9L-52 13');
        ctx.restore();
        ctx.rotate((spin - 0.5) * 1.6);
        FLYING[Math.floor(kind * FLYING.length)](pen, { ...paint, a: turned[(k + 1) % turned.length], b: turned[(k + 2) % turned.length] });
        ctx.restore();
      }
    }
  },
};

/** A stream that belongs to a pair of bursts, wherever they sit on the canvas. */
function createSparkSeed(p: Burst, q: Burst): Rand {
  const value = Math.abs(Math.sin(p.spikes[3].r * 91.7 + q.spikes[5].r * 57.3) * 43758.5453) % 1;
  return () => value;
}
