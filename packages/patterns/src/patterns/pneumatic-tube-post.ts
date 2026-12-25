import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, hasWarmth, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tubeSize', label: 'Tube Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'junctions', label: 'Junctions', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'deliveries', label: 'Deliveries', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const mod = (value: number, by: number) => ((value % by) + by) % by;
const lightness = (color: string) => contrastRatio(color, '#000000');

// The unit of length is the inner height of a room.
const ROOM = 1.4;
const FLOOR = 1.1;
/** Rooms in shorter picture sides */
const UNIT = 0.355;
const TUBE = 0.17;
/** From the middle of a room to the tube over the desk, and to the one through the floor */
const LANE = 0.44;
const DESK = 0.27;

interface Look {
  ink: string;
  pale: string;
  night: boolean;
  /** At least three entries */
  brights: string[];
  bg: string;
  edge: string;
  glass: string;
  shine: string;
  slab: string;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
  const single = new Set(fgColors).size === 1;
  const strong = withoutColor(withoutColor(fgColors, ink), pale);
  const source = single ? [0.3, 0.55, 0.14].map((by) => lerpColor(night ? pale : ink, night ? ink : pale, by)) : strong;
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    ink,
    pale,
    night,
    brights: Array.from({ length: Math.max(3, source.length) }, (_, i) => source[i % source.length]),
    bg,
    edge: night ? lerpColor(ink, pale, 0.78) : lerpColor(ink, pale, 0.12),
    glass: night ? pale : lerpColor(pale, '#ffffff', 0.55),
    shine: night ? pale : '#ffffff',
    slab: night ? lerpColor(ink, pale, 0.12) : lerpColor(ink, pale, 0.1),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8a573a', '#e5ae86'] : tones([0.88, 0.7, 0.8]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#a8622f'] : tones([0.1, 0.28, 0.04]),
  };
}

class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit */
    readonly pixel: number,
  ) {}
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, flip = 1, turn = 0) {
    const { ctx, look, pixel } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(size * flip, size);
    draw(new Pen(ctx, look, pixel * size));
    ctx.restore();
  }
  get rim() {
    return Math.max(0.011, 1.1 / this.pixel);
  }
  form(color: string, trace: (ctx: Ctx) => void, rim = true) {
    const { ctx, look } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim) {
      ctx.lineJoin = ctx.lineCap = 'round';
      ctx.lineWidth = this.rim * 2;
      ctx.strokeStyle = lerpColor(color, look.ink, 0.82);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, rim = true, turn = 0) {
    this.form(color, (c) => c.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  box(color: string, x: number, y: number, w: number, h: number, round = 0, rim = true) {
    this.form(color, (c) => (round ? c.roundRect(x, y, w, h, round) : c.rect(x, y, w, h)), rim);
  }
  poly(color: string, points: readonly Dot[], rim = true) {
    this.form(color, (c) => {
      for (const point of points) c.lineTo(...point);
      c.closePath();
    }, rim);
  }
  /** Three points make one bow, more points stay straight */
  line(color: string, width: number, points: readonly Dot[], rim = false) {
    const { ctx, look, pixel } = this;
    ctx.lineCap = ctx.lineJoin = 'round';
    for (const outer of rim ? [true, false] : [false]) {
      ctx.strokeStyle = outer ? lerpColor(color, look.ink, 0.82) : color;
      ctx.lineWidth = Math.max(width, 0.9 / pixel) + (outer ? this.rim * 2 : 0);
      ctx.beginPath();
      if (points.length === 3) {
        ctx.moveTo(...points[0]);
        ctx.quadraticCurveTo(...points[1], ...points[2]);
      } else for (const point of points) ctx.lineTo(...point);
      ctx.stroke();
    }
  }
}

// ── What travels, drawn in a window from -1 to 1 ────────────────────────────

const kittenFace = (p: Pen, coat: string) => {
  p.form(coat, (c) => {
    c.moveTo(-0.72, -0.1);
    c.lineTo(-0.74, -0.86);
    c.lineTo(-0.28, -0.52);
    c.lineTo(0.28, -0.52);
    c.lineTo(0.74, -0.86);
    c.lineTo(0.72, -0.1);
    c.bezierCurveTo(0.86, 0.92, -0.86, 0.92, -0.72, -0.1);
  });
  for (const x of [-0.32, 0.32]) {
    p.ball(p.look.pale, x, 0.02, 0.2, 0.23, false);
    p.ball(p.look.ink, x + 0.03, 0.04, 0.11, 0.18, false);
  }
  p.poly(p.look.ink, [[-0.1, 0.32], [0.1, 0.32], [0, 0.45]], false);
  for (const x of [-1, 1]) p.line(p.look.ink, 0.05, [[x * 0.42, 0.38], [x * 0.92, 0.3]]);
};

const ITEMS: readonly ((p: Pen, a: string, b: string) => void)[] = [
  // Letter with a seal
  (p, a, b) => {
    p.box(p.look.pale, -0.86, -0.58, 1.72, 1.16);
    p.line(p.look.ink, 0.09, [[-0.86, -0.56], [0, 0.14], [0.86, -0.56], [0.86, -0.56]]);
    p.ball(a, 0, 0.14, 0.24, 0.24, false);
    p.ball(b, 0, 0.14, 0.09, 0.09, false);
  },
  (p, a) => kittenFace(p, a),
  // Sandwich
  (p, a, b) => {
    const crust = lerpColor(b, p.look.pale, 0.62);
    p.poly(crust, [[-0.88, 0.62], [0.88, 0.62], [0.88, 0.34], [-0.88, 0.34]]);
    p.form(a, (c) => {
      c.moveTo(-0.94, 0.3);
      for (let i = 0; i < 5; i++) c.quadraticCurveTo(-0.76 + i * 0.376, 0.52, -0.564 + i * 0.376, 0.26);
      c.lineTo(0.9, 0.02);
      c.lineTo(-0.9, 0.02);
      c.closePath();
    });
    p.box(b, -0.86, -0.12, 1.72, 0.2);
    p.form(crust, (c) => {
      c.moveTo(-0.88, -0.12);
      c.bezierCurveTo(-0.9, -0.82, 0.9, -0.82, 0.88, -0.12);
      c.closePath();
    });
    for (const [x, y] of [[-0.4, -0.38], [0, -0.48], [0.4, -0.36]]) p.ball(p.look.ink, x, y, 0.07, 0.045, false);
  },
  // Birthday cake
  (p, a, b) => {
    p.box(b, -0.78, 0.02, 1.56, 0.66, 0.06);
    p.form(p.look.pale, (c) => {
      c.moveTo(-0.78, -0.14);
      c.lineTo(0.78, -0.14);
      c.lineTo(0.78, 0.2);
      for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.6 - i * 0.39, 0.5, 0.39 - i * 0.39, 0.2);
      c.closePath();
    });
    for (const x of [-0.42, 0, 0.42]) {
      p.line(a, 0.13, [[x, -0.18], [x, -0.52]], true);
      p.ball(lerpColor(b, p.look.pale, 0.5), x, -0.74, 0.09, 0.14);
    }
  },
  // Parcel with a bow
  (p, a, b) => {
    p.box(a, -0.74, -0.34, 1.48, 0.98);
    p.box(b, -0.14, -0.34, 0.28, 0.98, 0, false);
    p.box(b, -0.74, 0.04, 1.48, 0.22, 0, false);
    for (const x of [-1, 1]) p.ball(b, x * 0.27, -0.52, 0.27, 0.16, true, x * -0.5);
  },
  // Love letter
  (p, a) => {
    p.form(a, (c) => {
      c.moveTo(0, 0.74);
      c.bezierCurveTo(-1.2, -0.1, -0.76, -0.84, -0.3, -0.7);
      c.quadraticCurveTo(-0.06, -0.62, 0, -0.36);
      c.quadraticCurveTo(0.06, -0.62, 0.3, -0.7);
      c.bezierCurveTo(0.76, -0.84, 1.2, -0.1, 0, 0.74);
    });
  },
  // Apple
  (p, a, b) => {
    p.ball(a, 0, 0.12, 0.66, 0.62);
    p.line(p.look.ink, 0.12, [[0, -0.42], [0.04, -0.6], [0.14, -0.82]]);
    p.ball(b, 0.36, -0.62, 0.26, 0.13, true, -0.4);
    p.ball(p.look.pale, -0.28, -0.1, 0.12, 0.18, false, 0.4);
  },
  // Goldfish in a bowl
  (p, a, b) => {
    p.ball(lerpColor(p.look.pale, b, 0.28), 0, 0.06, 0.82, 0.7);
    p.box(p.look.pale, -0.46, -0.76, 0.92, 0.16);
    p.poly(a, [[0.2, 0.1], [0.6, -0.16], [0.56, 0.36]]);
    p.ball(a, -0.12, 0.1, 0.42, 0.25);
    p.ball(p.look.ink, -0.34, 0.04, 0.07, 0.07, false);
  },
  // Teapot
  (p, a, b) => {
    p.line(a, 0.14, [[0.56, -0.18], [1.02, 0.02], [0.54, 0.38]], true);
    p.line(a, 0.18, [[-0.5, 0.26], [-0.8, 0.1], [-0.88, -0.26]], true);
    p.ball(a, 0, 0.14, 0.62, 0.5);
    p.ball(b, 0, -0.34, 0.32, 0.1);
    p.ball(b, 0, -0.52, 0.1);
  },
  // Flower in a pot
  (p, a, b) => {
    p.line(p.look.ink, 0.1, [[0, 0.3], [0, -0.2]]);
    for (let i = 0; i < 5; i++) p.ball(a, Math.cos(i * 1.257 - 1.57) * 0.28, -0.36 + Math.sin(i * 1.257 - 1.57) * 0.28, 0.2);
    p.ball(p.look.pale, 0, -0.36, 0.15, 0.15, false);
    p.poly(b, [[-0.36, 0.2], [0.36, 0.2], [0.26, 0.76], [-0.26, 0.76]]);
  },
];

// ── Glass tubes ─────────────────────────────────────────────────────────────

/** The middle line of a tube, as many short steps */
type Way = readonly Dot[];

const steps = (count: number, at: (t: number) => Dot): Dot[] => Array.from({ length: count + 1 }, (_, i) => at(i / count));
const swoop = ([x0, y0]: Dot, [x1, y1]: Dot): Way => steps(16, (t) => [mix(x0, x1, t), mix(y0, y1, t * t * (3 - 2 * t))]);

/** Point and direction at a part of the way */
function along(way: Way, part: number, reach: number): { x: number; y: number; turn: number } {
  const lengths = [0];
  for (let i = 1; i < way.length; i++) lengths.push(lengths[i - 1] + Math.hypot(way[i][0] - way[i - 1][0], way[i][1] - way[i - 1][1]));
  const all = lengths[lengths.length - 1];
  const at = (length: number): Dot => {
    const want = Math.min(all, Math.max(0, length));
    let i = 1;
    while (i < way.length - 1 && lengths[i] < want) i++;
    const t = (want - lengths[i - 1]) / (lengths[i] - lengths[i - 1] || 1);
    return [mix(way[i - 1][0], way[i][0], t), mix(way[i - 1][1], way[i][1], t)];
  };
  const [p, q] = [at(part * all - reach), at(part * all + reach)];
  return { x: (p[0] + q[0]) / 2, y: (p[1] + q[1]) / 2, turn: Math.atan2(q[1] - p[1], q[0] - p[0]) };
}

/** The same way, moved to one side */
const beside = (way: Way, by: number): Dot[] =>
  way.map(([x, y], i) => {
    const [p, q] = [way[Math.max(0, i - 1)], way[Math.min(way.length - 1, i + 1)]];
    const long = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    return [x - ((q[1] - p[1]) / long) * by, y + ((q[0] - p[0]) / long) * by];
  });

function stroke(ctx: Ctx, way: Way, color: string, width: number, cap: CanvasLineCap = 'butt') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const point of way) ctx.lineTo(...point);
  ctx.stroke();
}

interface Cargo {
  part: number;
  item: number;
  dye: number;
  /** 1 travels to the end of the way, -1 to its start */
  heading: 1 | -1;
}

interface Tube {
  way: Way;
  cargo?: Cargo;
}

/** Highlights stay on the side the light comes from: above, or at the left */
const lightSide = (way: Way) => {
  const [[x0, y0], [x1, y1]] = [way[0], way[way.length - 1]];
  return Math.abs(x1 - x0) > Math.abs(y1 - y0) ? (x1 > x0 ? -1 : 1) : y1 > y0 ? 1 : -1;
};

function tubeBack({ ctx, look, pixel }: Pen, way: Way, wide: number) {
  const side = lightSide(way);
  // The wall shines through the glass.
  stroke(ctx, way, withAlpha(look.glass, look.night ? 0.3 : 0.6), wide);
  stroke(ctx, beside(way, -side * wide * 0.36), withAlpha(look.night ? look.pale : look.ink, 0.16), wide * 0.26);
  const line = Math.max(0.016, 1.3 / pixel);
  for (const edge of [-0.5, 0.5]) stroke(ctx, beside(way, edge * wide), look.edge, line);
}

function tubeFront({ ctx, look }: Pen, way: Way, wide: number) {
  const side = lightSide(way);
  stroke(ctx, beside(way, side * wide * 0.3), withAlpha(look.shine, look.night ? 0.66 : 0.95), wide * 0.13);
  stroke(ctx, beside(way, -side * wide * 0.4), withAlpha(look.shine, look.night ? 0.2 : 0.5), wide * 0.05);
}

function capsule(pen: Pen, way: Way, wide: number, { part, item, dye, heading }: Cargo, bright: (i: number) => string) {
  const { look } = pen;
  const long = wide * 1.62;
  const { x, y, turn } = along(way, part, long * 0.36);
  // Streaks follow the bend behind it.
  if (wide * pen.pixel > 9) {
    for (const [off, from, to] of [[-0.24, 0.42, 1.5], [0.02, 0.5, 2.1], [0.26, 0.42, 1.3]]) {
      const trail = steps(6, (t) => {
        const total = way.reduce((sum, point, i) => (i ? sum + Math.hypot(point[0] - way[i - 1][0], point[1] - way[i - 1][1]) : 0), 0);
        const spot = along(way, Math.min(1, Math.max(0, part - (heading * mix(from, to, t) * long) / total)), 0.004);
        return [spot.x - Math.sin(spot.turn) * off * wide, spot.y + Math.cos(spot.turn) * off * wide];
      });
      stroke(pen.ctx, trail, lerpColor(bright(dye), look.night ? look.ink : look.glass, 0.25), wide * 0.085, 'round');
    }
  }
  const upright = Math.abs(Math.sin(turn)) > 0.72;
  const [a, b] = [bright(dye), bright(dye + 1)];
  pen.at(x, y, wide, (p) => {
    p.box(lerpColor(look.pale, b, 0.1), -0.62, -0.38, 1.24, 0.76, 0.1);
    for (const end of [-1, 1]) {
      p.box(a, end * 0.68 - 0.13, -0.42, 0.26, 0.84, 0.1);
      p.box(lerpColor(a, look.ink, 0.5), end * 0.68 - 0.035, -0.42, 0.07, 0.84, 0, false);
    }
  }, 1, turn);
  // What is inside stays the right way up, but leans with the capsule.
  const lean = upright ? turn - Math.sign(turn) * (Math.PI / 2) : Math.cos(turn) < 0 ? turn - Math.sign(turn) * Math.PI : turn;
  pen.at(x, y, wide * 0.37, (p) => ITEMS[item](p, bright(dye + 2), bright(dye + 1)), 1, lean);
}

/** A ring where two lengths of tube meet */
const collar = (pen: Pen, x: number, y: number, wide: number, color: string, upright: boolean) =>
  pen.at(x, y, wide, (p) => {
    p.box(color, -0.13, -0.62, 0.26, 1.24, 0.06);
    p.line(lerpColor(color, p.look.pale, 0.6), 0.06, [[-0.03, -0.46], [-0.03, 0.0]]);
  }, 1, upright ? Math.PI / 2 : 0);

/** Round valve with a hand wheel */
function valve(pen: Pen, x: number, y: number, wide: number, color: string, wheel: string, turn: number) {
  pen.at(x, y, wide, (p) => {
    p.ball(color, 0, 0, 0.74);
    p.ball(lerpColor(color, p.look.ink, 0.45), 0, 0, 0.54, 0.54, false);
    for (let i = 0; i < 5; i++) {
      const angle = turn + (i / 5) * TAU;
      p.line(wheel, 0.12, [[0, 0], [Math.cos(angle) * 0.42, Math.sin(angle) * 0.42]]);
    }
    const { ctx } = p;
    ctx.beginPath();
    ctx.arc(0, 0, 0.43, 0, TAU);
    ctx.strokeStyle = wheel;
    ctx.lineWidth = 0.13;
    ctx.stroke();
    p.ball(p.look.pale, 0, 0, 0.13, 0.13, false);
  });
}

// ── Clerks ──────────────────────────────────────────────────────────────────

interface Dress {
  suit: string;
  trim: string;
  legs: string;
  skin: string;
  hair: string;
  hat: number;
  /** Which way the hair falls */
  cut: number;
}

function head(p: Pen, x: number, y: number, d: Dress, mood: 'smile' | 'sleep' | 'wow' = 'smile') {
  p.at(x, y, 0.1, (h) => {
    const { ink, pale } = h.look;
    if (d.cut === 1) h.ball(d.hair, 0, 0.28, 1.06, 1.0);
    h.ball(d.skin, 0, 0, 0.92, 1);
    h.form(d.hair, (c) => {
      c.arc(0, -0.1, 0.98, Math.PI * 0.98, TAU * 1.01);
      c.quadraticCurveTo(0.3, -0.62, -0.98, -0.08);
    });
    if (d.cut === 2) h.ball(d.hair, 0, -1.12, 0.42);
    if (d.hat === 1) {
      // Eye shade
      h.form(d.trim, (c) => {
        c.moveTo(-0.98, -0.34);
        c.quadraticCurveTo(0.1, -0.86, 1.0, -0.34);
        c.quadraticCurveTo(0.9, 0.02, 0.1, -0.12);
        c.quadraticCurveTo(-0.7, 0.02, -0.98, -0.34);
      });
    } else if (d.hat === 2) {
      // Porter's cap
      h.box(d.suit, -0.86, -1.36, 1.72, 0.78, 0.2);
      h.box(d.trim, -0.86, -0.8, 1.72, 0.24, 0, false);
      h.form(ink, (c) => c.ellipse(0.24, -0.52, 0.84, 0.16, 0, 0, TAU), false);
    } else if (d.hat === 3) {
      // Baker's hat
      for (const [cx, cy] of [[-0.56, -1.36], [0.56, -1.36], [0, -1.66]]) h.ball(pale, cx, cy, 0.5);
      h.box(pale, -0.72, -1.3, 1.44, 0.72);
      h.ball(pale, 0, -1.4, 0.56, 0.42, false);
    }
    if (mood === 'sleep') {
      for (const ex of [-0.34, 0.34]) h.line(ink, 0.11, [[ex - 0.18, 0.08], [ex, 0.22], [ex + 0.18, 0.08]]);
      h.ball(ink, 0.04, 0.52, 0.1, 0.1, false);
    } else {
      for (const ex of [-0.32, 0.36]) h.ball(ink, ex, 0.06, 0.12, 0.15, false);
      if (mood === 'wow') h.ball(ink, 0.04, 0.52, 0.15, 0.19, false);
      else h.line(ink, 0.11, [[-0.3, 0.46], [0.02, 0.68], [0.36, 0.44]]);
    }
    if (d.cut === 3) {
      for (const ex of [-0.32, 0.36]) {
        h.ctx.beginPath();
        h.ctx.arc(ex, 0.06, 0.28, 0, TAU);
        h.ctx.strokeStyle = ink;
        h.ctx.lineWidth = 0.09;
        h.ctx.stroke();
      }
    }
  });
}

const arm = (p: Pen, d: Dress, points: readonly [Dot, Dot, Dot]) => {
  p.line(d.suit, 0.062, points, true);
  p.ball(d.skin, points[2][0], points[2][1], 0.036);
};
const chest = (p: Pen, d: Dress, y: number) => {
  p.form(d.suit, (c) => c.roundRect(-0.115, y, 0.23, 0.32, [0.09, 0.09, 0.02, 0.02]));
  p.poly(p.look.pale, [[-0.045, y + 0.002], [0.045, y + 0.002], [0, y + 0.1]], false);
  p.poly(d.trim, [[-0.012, y + 0.03], [0.012, y + 0.03], [0.024, y + 0.13], [0, y + 0.16], [-0.024, y + 0.13]], false);
};

/** Someone behind the desk; the desk hides everything below. The tube mouth is at +x. */
const SITTERS: readonly ((p: Pen, d: Dress, a: string, b: string) => void)[] = [
  // Reads a letter
  (p, d) => {
    chest(p, d, -0.41);
    head(p, 0, -0.5, d);
    p.box(p.look.pale, 0.03, -0.42, 0.15, 0.13);
    for (const y of [-0.39, -0.36, -0.33]) p.line(p.look.ink, 0.007, [[0.055, y], [0.155, y]]);
    arm(p, d, [[0.1, -0.36], [0.2, -0.28], [0.18, -0.34]]);
    arm(p, d, [[-0.1, -0.36], [-0.12, -0.26], [0.03, -0.31]]);
  },
  // Reaches for the next capsule
  (p, d) => {
    chest(p, d, -0.41);
    head(p, -0.01, -0.51, d, 'wow');
    arm(p, d, [[0.1, -0.37], [0.18, -0.36], [0.2, -0.47]]);
    arm(p, d, [[-0.1, -0.37], [-0.2, -0.4], [-0.19, -0.53]]);
  },
  // Asleep on a pile of letters
  (p, d, a, b) => {
    p.ball(d.suit, -0.08, -0.31, 0.16, 0.1);
    for (const [i, y] of [-0.285, -0.312].entries()) p.box(i ? p.look.pale : lerpColor(p.look.pale, b, 0.3), -0.07 + i * 0.015, y - 0.014, 0.22, 0.026);
    p.at(0.05, -0.4, 1, (h) => head(h, 0, 0, d, 'sleep'), 1, 0.42);
    arm(p, d, [[-0.18, -0.33], [-0.12, -0.24], [0.02, -0.3]]);
    p.ball(lerpColor(p.look.pale, a, 0.25), 0.19, -0.5, 0.032);
    p.ball(lerpColor(p.look.pale, a, 0.25), 0.14, -0.45, 0.016);
  },
  // On the telephone
  (p, d, a) => {
    chest(p, d, -0.41);
    head(p, 0, -0.5, d);
    arm(p, d, [[-0.1, -0.37], [-0.24, -0.38], [-0.12, -0.46]]);
    p.line(a, 0.035, [[-0.12, -0.56], [-0.15, -0.5], [-0.09, -0.44]], true);
    arm(p, d, [[0.1, -0.37], [0.18, -0.26], [0.08, -0.29]]);
    p.poly(a, [[0.1, -0.27], [0.24, -0.27], [0.21, -0.33], [0.13, -0.33]]);
  },
  // Rings a hand bell
  (p, d, a) => {
    chest(p, d, -0.41);
    head(p, 0.01, -0.5, d);
    arm(p, d, [[0.1, -0.37], [0.16, -0.28], [0.04, -0.3]]);
    arm(p, d, [[-0.1, -0.37], [-0.22, -0.36], [-0.21, -0.48]]);
    p.poly(a, [[-0.23, -0.52], [-0.19, -0.52], [-0.155, -0.61], [-0.265, -0.61]]);
  },
];

/** Someone on foot; feet at (0, 0), about 0.62 tall */
const WALKERS: readonly ((p: Pen, d: Dress, a: string, b: string) => void)[] = [
  // Carries a tower of parcels
  (p, d, a, b) => {
    p.line(d.legs, 0.07, [[-0.03, -0.24], [-0.1, -0.14], [-0.16, -0.03]], true);
    p.line(d.legs, 0.07, [[0.03, -0.24], [0.1, -0.16], [0.1, -0.02]], true);
    for (const x of [-0.17, 0.12]) p.ball(p.look.ink, x, -0.015, 0.045, 0.02, false);
    chest(p, d, -0.5);
    head(p, -0.02, -0.59, d, 'wow');
    p.box(a, 0.07, -0.42, 0.2, 0.13);
    p.box(p.look.pale, 0.09, -0.52, 0.15, 0.1);
    p.box(b, 0.1, -0.6, 0.11, 0.08);
    for (const [y, h, c] of [[-0.42, 0.13, b], [-0.52, 0.1, a], [-0.6, 0.08, p.look.pale]] as const) p.box(c, 0.155, y, 0.022, h, 0, false);
    arm(p, d, [[-0.09, -0.45], [-0.04, -0.27], [0.12, -0.28]]);
  },
  // Pushes a cart full of letters
  (p, d, a, b) => {
    p.line(d.legs, 0.07, [[-0.14, -0.24], [-0.22, -0.14], [-0.28, -0.03]], true);
    p.line(d.legs, 0.07, [[-0.09, -0.24], [-0.02, -0.16], [-0.06, -0.02]], true);
    for (const x of [-0.29, -0.04]) p.ball(p.look.ink, x, -0.015, 0.045, 0.02, false);
    p.at(-0.12, 0, 1, (h) => {
      chest(h, d, -0.5);
      head(h, 0.02, -0.59, d);
    }, 1, 0.08);
    for (const [x, y, turn] of [[0.09, -0.33, -0.3], [0.2, -0.35, 0.25], [0.15, -0.38, 0.05]]) p.at(x, y, 0.08, (h) => ITEMS[0](h, a, b), 1, turn);
    p.poly(a, [[0.0, -0.32], [0.3, -0.32], [0.26, -0.08], [0.04, -0.08]]);
    p.line(b, 0.03, [[0.02, -0.21], [0.28, -0.21]]);
    for (const x of [0.07, 0.23]) p.ball(p.look.ink, x, -0.035, 0.034, 0.034, false);
    arm(p, d, [[-0.07, -0.44], [0.0, -0.32], [0.03, -0.34]]);
  },
  // On a ladder with a spanner
  (p, d, a) => {
    for (const x of [-0.1, 0.1]) p.line(a, 0.024, [[x * 1.3, 0], [x, -0.62]], true);
    for (let i = 0; i < 6; i++) p.line(a, 0.02, [[-0.12, -0.06 - i * 0.1], [0.12, -0.06 - i * 0.1]], true);
    p.at(0, -0.1, 0.92, (h) => {
      for (const x of [-0.05, 0.05]) {
        h.line(d.legs, 0.07, [[x, -0.24], [x * 1.7, -0.14], [x * 1.1, -0.07]], true);
        h.ball(h.look.ink, x * 1.1, -0.055, 0.04, 0.022, false);
      }
      chest(h, d, -0.5);
      head(h, 0.02, -0.59, d);
      arm(h, d, [[0.1, -0.44], [0.22, -0.46], [0.2, -0.62]]);
      arm(h, d, [[-0.1, -0.44], [-0.19, -0.34], [-0.1, -0.3]]);
    });
  },
];

// ── Rooms. x runs from the middle, +x is the side of the desk; the floor is at 0. ──

const shelfOf = (p: Pen, x: number, y: number, w: number, color: string) => p.box(color, x - w / 2, y, w, 0.022);

const BACKS: readonly ((p: Pen, a: string, b: string, c: string, rolls: readonly number[]) => void)[] = [
  // Window over the roofs, and a cabinet
  (p, a, b, _c, rolls) => {
    const { look } = p;
    const sky = look.night ? lerpColor(look.ink, b, 0.3) : lerpColor(look.pale, b, 0.18);
    p.box(sky, -0.16, -0.62, 0.42, 0.34);
    p.ball(look.night ? look.pale : a, mix(-0.08, 0.18, rolls[0]), -0.53, 0.034, 0.034, false);
    for (let i = 0; i < 5; i++) {
      const tall = 0.06 + 0.12 * mod(rolls[1] * 7 + i * 0.37, 1);
      p.box(lerpColor(look.ink, sky, 0.45), -0.15 + i * 0.08, -0.285 - tall, 0.075, tall, 0, false);
    }
    p.line(look.pale, 0.022, [[0.05, -0.62], [0.05, -0.28]], true);
    p.box(look.pale, -0.19, -0.29, 0.48, 0.03);
  },
  // Pigeonholes full of post
  (p, a, b, c, rolls) => {
    const { look } = p;
    p.box(a, -0.26, -0.64, 0.68, 0.38);
    for (let j = 0; j < 3; j++) {
      for (let i = 0; i < 6; i++) {
        const [x, y] = [-0.245 + i * 0.111, -0.625 + j * 0.122];
        p.box(lerpColor(a, look.ink, 0.6), x, y, 0.095, 0.105, 0, false);
        const roll = mod(rolls[0] * 13 + i * 0.41 + j * 0.73, 1);
        if (roll < 0.75) p.box(roll < 0.4 ? look.pale : roll < 0.6 ? b : c, x + 0.012, y + 0.05 - roll * 0.03, 0.07, 0.055 + roll * 0.03, 0, false);
      }
    }
  },
  // Shelf with cakes
  (p, a, b, c) => {
    for (const y of [-0.42, -0.62]) shelfOf(p, 0.08, y + 0.06, 0.62, p.look.pale);
    for (let i = 0; i < 4; i++) p.at(-0.14 + i * 0.15, -0.41 - (i % 2) * 0.0, 0.066, (h) => ITEMS[i % 2 ? 3 : 2](h, i % 2 ? a : b, i % 2 ? c : a));
    for (let i = 0; i < 4; i++) p.at(-0.14 + i * 0.15, -0.6, 0.056, (h) => ITEMS[i % 2 ? 6 : 8](h, i % 2 ? c : a, b));
  },
  // Shelf with kittens
  (p, a, b, c, rolls) => {
    shelfOf(p, 0.08, -0.36, 0.64, p.look.pale);
    for (let i = 0; i < 3; i++) {
      const coat = [a, p.look.ink, c][mod(i + Math.floor(rolls[0] * 3), 3)];
      const x = -0.12 + i * 0.21;
      p.line(coat, 0.03, [[x + 0.04, -0.38], [x + 0.11, -0.36], [x + 0.1, -0.44]], true);
      p.ball(coat, x, -0.4, 0.06, 0.05);
      p.at(x, -0.5, 0.075, (h) => kittenFace(h, lerpColor(coat, p.look.pale, 0.14)));
    }
    p.at(0.42, -0.58, 0.05, (h) => ITEMS[5](h, b, a));
  },
  // Control panel with dials
  (p, a, b, c, rolls) => {
    const { look } = p;
    p.box(a, -0.24, -0.63, 0.64, 0.36, 0.03);
    for (let i = 0; i < 3; i++) {
      const x = -0.12 + i * 0.2;
      p.ball(look.pale, x, -0.53, 0.068);
      const angle = -2.6 + mod(rolls[0] * 5 + i * 0.37, 1) * 2;
      p.line(look.ink, 0.016, [[x, -0.53], [x + Math.cos(angle) * 0.05, -0.53 + Math.sin(angle) * 0.05]]);
      p.line(look.ink, 0.022, [[x, -0.36], [x + (i % 2 ? 0.03 : -0.03), -0.42]]);
      p.ball(i % 2 ? b : c, x + (i % 2 ? 0.03 : -0.03), -0.43, 0.024);
    }
  },
  // Portrait and certificates
  (p, a, b, c, rolls) => {
    const { look } = p;
    p.box(a, -0.06, -0.64, 0.24, 0.3);
    p.box(lerpColor(look.pale, b, 0.35), -0.03, -0.61, 0.18, 0.24, 0, false);
    p.at(0.06, -0.47, 0.07, (h) => (rolls[0] < 0.5 ? kittenFace(h, c) : ITEMS[1](h, look.ink, b)));
    for (const [x, y] of [[0.33, -0.55], [-0.2, -0.5]]) {
      p.box(look.pale, x - 0.06, y - 0.05, 0.12, 0.1);
      p.ball(b, x + 0.025, y + 0.02, 0.016, 0.016, false);
      p.line(look.ink, 0.008, [[x - 0.04, y - 0.02], [x + 0.03, y - 0.02]]);
    }
  },
];

const plant = (p: Pen, x: number, leaf: string, pot: string) => {
  for (const [dx, dy, turn] of [[-0.09, -0.24, -0.6], [0.09, -0.24, 0.6], [-0.04, -0.31, -0.2], [0.05, -0.3, 0.25]]) p.ball(leaf, x + dx, dy, 0.034, 0.1, true, turn);
  p.poly(pot, [[x - 0.075, -0.14], [x + 0.075, -0.14], [x + 0.05, 0], [x - 0.05, 0]]);
};
const cabinet = (p: Pen, x: number, color: string, knob: string) => {
  p.box(color, x - 0.1, -0.42, 0.2, 0.42);
  for (let i = 0; i < 3; i++) {
    p.line(lerpColor(color, p.look.ink, 0.6), 0.01, [[x - 0.08, -0.29 + i * 0.13], [x + 0.08, -0.29 + i * 0.13]]);
    p.box(knob, x - 0.03, -0.37 + i * 0.13, 0.06, 0.022, 0, false);
  }
};
const sacks = (p: Pen, x: number, cloth: string, tie: string) => {
  for (const [dx, size] of [[-0.08, 0.8], [0.07, 1]]) {
    p.at(x + dx, 0, size, (h) => {
      for (const [lx, ly, turn] of [[-0.03, -0.3, -0.3], [0.04, -0.31, 0.2]]) h.at(lx, ly, 0.055, (q) => ITEMS[0](q, tie, cloth), 1, turn);
      h.form(cloth, (c) => {
        c.moveTo(-0.07, -0.27);
        c.bezierCurveTo(-0.17, -0.18, -0.14, 0, -0.09, 0);
        c.lineTo(0.09, 0);
        c.bezierCurveTo(0.14, 0, 0.17, -0.18, 0.07, -0.27);
        c.closePath();
      });
      h.at(0, -0.12, 0.045, (q) => ITEMS[5](q, tie, tie));
    });
  }
};

const bell = (p: Pen, x: number, y: number, brass: string, ringing: boolean) => {
  p.line(p.look.edge, 0.016, [[x, y - 0.1], [x, y - 0.05]]);
  p.form(brass, (c) => {
    c.moveTo(x - 0.075, y + 0.04);
    c.quadraticCurveTo(x - 0.045, y + 0.02, x - 0.045, y - 0.02);
    c.arc(x, y - 0.02, 0.045, Math.PI, 0);
    c.quadraticCurveTo(x + 0.045, y + 0.02, x + 0.075, y + 0.04);
    c.closePath();
  });
  p.ball(brass, x, y + 0.052, 0.018);
  if (ringing) {
    for (const side of [-1, 1]) {
      for (const r of [0.11, 0.145]) {
        p.line(p.look.edge, 0.012, [[x + side * r * 0.86, y - r * 0.4], [x + side * r * 1.08, y], [x + side * r * 0.86, y + r * 0.4]]);
      }
    }
  }
};

/** Brass trumpet at the end of a tube */
const mouth = (p: Pen, x: number, y: number, wide: number, brass: string) => {
  p.at(x, y, wide, (h) => {
    h.form(brass, (c) => {
      c.moveTo(-0.52, -0.42);
      c.lineTo(0.52, -0.42);
      c.quadraticCurveTo(0.5, -0.06, 0.8, 0.06);
      c.lineTo(-0.8, 0.06);
      c.quadraticCurveTo(-0.5, -0.06, -0.52, -0.42);
    });
    h.ball(lerpColor(brass, h.look.ink, 0.72), 0, 0.06, 0.78, 0.13);
    h.box(lerpColor(brass, h.look.pale, 0.5), -0.6, -0.54, 1.2, 0.18, 0.05);
  });
};

function wallpaper(ctx: Ctx, kind: number, x0: number, x1: number, y: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  if (kind === 0) {
    for (let x = Math.ceil(x0 / 0.1) * 0.1; x < x1 - 0.045; x += 0.1) ctx.rect(x, y - 1, 0.045, 0.87);
  } else if (kind === 1) {
    for (let j = 0; j < 7; j++) {
      for (let x = Math.ceil(x0 / 0.13) * 0.13 + (j % 2) * 0.065 + 0.03; x < x1 - 0.02; x += 0.13) {
        ctx.moveTo(x + 0.017, y - 0.94 + j * 0.125);
        ctx.arc(x, y - 0.94 + j * 0.125, 0.017, 0, TAU);
      }
    }
  } else if (kind === 2) {
    for (let j = 0; j < 7; j++) {
      for (let x = Math.ceil(x0 / 0.14) * 0.14 + 0.07; x < x1 - 0.05; x += 0.14) {
        const cy = y - 0.93 + j * 0.125;
        ctx.moveTo(x, cy - 0.05);
        ctx.lineTo(x + 0.035, cy);
        ctx.lineTo(x, cy + 0.05);
        ctx.lineTo(x - 0.035, cy);
        ctx.closePath();
      }
    }
  } else ctx.rect(x0, y - 0.5, x1 - x0, 0.03);
  ctx.fill();
}

interface Room {
  random: Rand;
  jx: number;
  jy: number;
  ky: number;
  wall: number;
  door: number;
  rolls: readonly number[];
}

// scheme-mode: semantic — bg and foregrounds tint the walls, foregrounds paint capsules, brass, desks and clothes, the darkest colour draws edges, the lightest is glass
export const pneumaticTubePost: PatternGenerator = {
  name: 'pneumatic-tube-post',
  displayName: 'Pneumatic Tube Post',
  description:
    'An office building cut open, full of glass tubes that run from desk to desk. Capsules with letters, sandwiches, a kitten and a birthday cake race round the bends past valves, bells and busy clerks. Mail room, vacuum post, delivery network.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tubeSize = getParam(options, paramDefs, 'tubeSize');
    const junctions = getParam(options, paramDefs, 'junctions');
    const deliveries = getParam(options, paramDefs, 'deliveries');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const placeRand = forkPlaces(rand);
    const look = lookOf(bg, fgColors);
    const { brights, ink, pale, night } = look;
    const unit = (Math.min(width, height) / granularity) * UNIT;
    const inPicture = pictureTest({ width, height }, { unit });
    const wide = TUBE * tubeSize;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit);
    const [offX, offY] = [whole() * ROOM, whole() * FLOOR];
    const first = Math.floor(whole() * brights.length);
    const bright = (i: number) => brights[mod(first + i, brights.length)];
    const brass = bright(Math.floor(whole() * brights.length));
    const parity = Math.floor(whole() * 2);
    const [halfX, halfY] = [width / unit / 2, height / unit / 2];

    const rooms = new Map<string, Room>();
    const roomAt = (row: number, col: number): Room => {
      const key = `${row},${col}`;
      const known = rooms.get(key);
      if (known) return known;
      const random = placeRand(row, col);
      const side = mod(row + parity, 2) ? 1 : -1;
      const floor = row * FLOOR + offY;
      const room: Room = {
        random,
        jx: col * ROOM + offX + side * LANE + (random() - 0.5) * 0.05,
        jy: floor - 0.81 + (random() - 0.5) * 0.13,
        ky: floor - 0.81 + (random() - 0.5) * 0.13,
        wall: (col + 0.5) * ROOM + offX + (random() - 0.5) * 0.05,
        door: random(),
        rolls: Array.from({ length: 24 }, () => random()),
      };
      rooms.set(key, room);
      return room;
    };

    const [rowFrom, rowTo] = [Math.floor((-halfY - offY) / FLOOR) - 1, Math.ceil((halfY - offY) / FLOOR) + 2];
    const [colFrom, colTo] = [Math.floor((-halfX - offX) / ROOM) - 1, Math.ceil((halfX - offX) / ROOM) + 1];
    const cells: { row: number; col: number; side: number; floor: number; mid: number; room: Room; left: number; right: number }[] = [];
    for (let row = rowFrom; row <= rowTo; row++) {
      for (let col = colFrom; col <= colTo; col++) {
        const [floor, mid] = [row * FLOOR + offY, col * ROOM + offX];
        if (!inPicture(mid, floor - 0.5, 1.1)) continue;
        cells.push({ row, col, side: mod(row + parity, 2) ? 1 : -1, floor, mid, room: roomAt(row, col), left: roomAt(row, col - 1).wall, right: roomAt(row, col).wall });
      }
    }
    const fine = unit > 60;

    // ── Walls, furniture along the walls
    for (const { floor, mid, side, room, left, right } of cells) {
      const { rolls } = room;
      const dye = Math.floor(rolls[0] * brights.length);
      const paper = lerpColor(bg, bright(dye), night ? 0.2 : 0.36);
      ctx.fillStyle = paper;
      ctx.fillRect(left, floor - 1.01, right - left, 1.02);
      if (fine) wallpaper(ctx, Math.floor(rolls[1] * 4), left, right, floor, lerpColor(paper, night ? pale : bright(dye), night ? 0.07 : 0.2));
      ctx.fillStyle = lerpColor(paper, ink, night ? 0.4 : 0.3);
      ctx.fillRect(left, floor - 0.13, right - left, 0.13);
      ctx.fillStyle = lerpColor(paper, pale, night ? 0.25 : 0.6);
      ctx.fillRect(left, floor - 0.145, right - left, 0.022);
      if (fine) {
        const kind = Math.floor(rolls[2] * BACKS.length);
        pen.at(mid, floor, 1, (p) => BACKS[kind](p, bright(dye + 1), bright(dye + 2), bright(dye + 3), [rolls[3], rolls[4]]), side);
      }
    }

    // ── Floors and walls, cut through
    const { slab } = look;
    for (const { floor, room, left, right } of cells) {
      ctx.fillStyle = slab;
      ctx.fillRect(left - 0.05, floor, right - left + 0.1, FLOOR - 1);
      ctx.fillStyle = lerpColor(slab, pale, 0.3);
      ctx.beginPath();
      for (let x = Math.ceil(left / 0.14) * 0.14; x < right; x += 0.14) ctx.rect(x, floor + 0.034, 0.1, 0.032);
      ctx.fill();
      const top = floor - 1.01;
      ctx.fillStyle = slab;
      // Some walls have an open door at the bottom.
      ctx.fillRect(room.wall - 0.03, top, 0.06, room.door < 0.45 ? 0.46 : 1.02);
      if (room.door < 0.45) {
        const frame = lerpColor(pale, brass, 0.3);
        ctx.fillStyle = frame;
        ctx.fillRect(room.wall - 0.045, floor - 0.57, 0.09, 0.035);
      }
    }

    // ── The network
    const tubes: Tube[] = [];
    const fittings: (() => void)[] = [];
    const cargoOf = (rolls: readonly number[], n: number, from: number, to: number): Cargo | undefined => {
      const roll = rolls[n];
      if (roll > 0.04 + 0.96 * deliveries) return undefined;
      const heading = rolls[n + 1] < 0.5 ? 1 : -1;
      return { part: mix(from, to, rolls[n + 2]), item: Math.floor(mod(rolls[n + 1] * 37.7, 1) * ITEMS.length), dye: Math.floor(mod(rolls[n + 2] * 23.3, 1) * brights.length), heading };
    };
    interface Station {
      x: number;
      y: number;
      floor: number;
    }
    const stations: Station[] = [];
    const drops = new Set<string>();
    for (const { row, col, side, floor, room } of cells) {
      const { rolls } = room;
      const below = roomAt(row + 1, col);
      const second = rolls[10] < junctions * 0.85 - 0.1;
      const [j, k]: Dot[] = [[room.jx, room.jy], [below.jx, room.ky]];
      // The long tube under the ceiling
      const [west, east] = side > 0 ? [k, j] : [j, k];
      const inside = swoop(west, east);
      tubes.push({ way: inside, cargo: cargoOf(rolls, 5, 0.3, 0.68) });
      const next = roomAt(row, col + 1);
      const nextWest: Dot = side > 0 ? [roomAt(row + 1, col + 1).jx, next.ky] : [next.jx, next.jy];
      tubes.push({ way: swoop(east, nextWest) });
      const wallY = mix(east[1], nextWest[1], 0.5);
      fittings.push(() => collar(pen, room.wall, wallY, wide, brass, false));
      // Down to the desk
      stations.push({ x: j[0], y: j[1], floor });
      tubes.push({ way: [j, [j[0], floor - 0.46]] });
      const valveColor = bright(Math.floor(rolls[8] * brights.length));
      fittings.push(() => valve(pen, j[0], j[1], wide * 0.94, valveColor, pale, rolls[9] * TAU));
      // A second mouth on the other side of the clerk
      if (second) {
        const at = along(inside, side > 0 ? 0.42 : 0.58, 0.01);
        tubes.push({ way: [[at.x, at.y + wide * 0.5], [at.x, floor - 0.46]] });
        stations.push({ x: at.x, y: at.y, floor });
        fittings.push(() => collar(pen, at.x, at.y + wide * 0.62, wide, brass, true));
      }
      // Through the floor to the next desk
      if (rolls[11] < 0.18 + 0.82 * junctions) {
        drops.add(`${row},${col}`);
        const loop = rolls[12] < 0.55 && !second;
        const out = -side;
        const end: Dot = [below.jx, below.jy];
        const cargo = cargoOf(rolls, 13, 0.2, 0.62);
        if (loop) {
          const r = Math.max(0.16, wide * 0.98);
          const turnY = floor - 0.44;
          // The ring leans towards the middle of the room, where there is more space.
          const ring = (angle: number): Dot => [k[0] - out * (r - r * Math.cos(angle)), turnY + r * Math.sin(angle)];
          const start: Way = [k, ...steps(12, (t) => ring(t * Math.PI))];
          const finish: Way = [...steps(12, (t) => ring(Math.PI + t * Math.PI)), [k[0], floor + 0.02], end];
          tubes.push({ way: start, cargo: cargo && cargo.heading < 0 ? { ...cargo, part: 0.24 } : undefined });
          tubes.push({ way: finish, cargo: cargo && cargo.heading > 0 ? { ...cargo, part: 0.2 } : undefined });
        } else {
          const swing = side * mix(0.06, 0.2, rolls[16]);
          const way = [k, ...steps(18, (t): Dot => [k[0] + swing * Math.sin(t * Math.PI) ** 2, mix(k[1] + 0.12, floor - 0.02, t)]), end];
          tubes.push({ way, cargo });
        }
        fittings.push(() => collar(pen, k[0], floor + (FLOOR - 1) / 2, wide, brass, true));
        fittings.push(() => valve(pen, k[0], k[1], wide * 0.94, brass, pale, rolls[17] * TAU));
      } else fittings.push(() => collar(pen, k[0], k[1], wide, brass, false));
    }

    // Shadows on the wall
    for (const { way } of tubes) stroke(ctx, beside(way, -lightSide(way) * wide * 0.62), withAlpha(ink, night ? 0.4 : 0.18), wide * 0.26);
    for (const { way, cargo } of tubes) {
      tubeBack(pen, way, wide);
      if (cargo) capsule(pen, way, wide, cargo, bright);
      tubeFront(pen, way, wide);
    }
    for (const fit of fittings) fit();

    // ── Desks, clerks, mouths and bells
    const dressOf = (rolls: readonly number[], n: number, kind: number): Dress => {
      const dye = Math.floor(rolls[n] * brights.length);
      return {
        suit: bright(dye),
        trim: bright(dye + 1),
        legs: lerpColor(bright(dye + 2), ink, 0.45),
        skin: pick(look.skins, rolls[n + 1]),
        hair: pick(look.hairs, mod(rolls[n + 1] * 17.3, 1)),
        hat: kind === 2 ? 3 : Math.floor(mod(rolls[n] * 11.9, 1) * 3),
        cut: Math.floor(mod(rolls[n + 1] * 29.1, 1) * 4),
      };
    };
    const size = Math.min(1, wide / TUBE);
    for (const { x, floor } of stations) mouth(pen, x, floor - 0.42, wide * 0.92, brass);
    for (const { row, col, floor, mid, side, room } of cells) {
      const { rolls } = room;
      const dye = Math.floor(rolls[0] * brights.length);
      const kind = Math.floor(rolls[2] * BACKS.length);
      const second = rolls[10] < junctions * 0.85 - 0.1;
      pen.at(mid, floor, 1, (p) => {
        const [a, b, c] = [bright(dye + 1), bright(dye + 2), bright(dye + 3)];
        if (fine) bell(p, 0.6, -0.56, brass, rolls[18] < 0.6);
        p.at(0.19, 0, 1, (h) => pick(SITTERS, rolls[19])(h, dressOf(rolls, 20, kind), a, b));
        // Desk
        const wood = bright(dye + 1 + Math.floor(rolls[22] * 2));
        const [deep, light] = [lerpColor(wood, ink, 0.4), lerpColor(wood, pale, 0.18)];
        const style = Math.floor(mod(rolls[22] * 7.7, 1) * 3);
        if (style === 1) {
          // Table, with someone underneath
          const seated = dressOf(rolls, 20, kind);
          for (const x of [0.13, 0.24]) {
            p.line(seated.legs, 0.07, [[x, -0.12], [x - 0.02, -0.07], [x - 0.02, -0.03]], true);
            p.ball(ink, x - 0.04, -0.015, 0.05, 0.022, false);
          }
          p.box(deep, -0.14, -DESK + 0.02, 0.69, 0.07);
          for (const x of [-0.13, 0.5]) p.box(wood, x, -DESK + 0.02, 0.045, DESK - 0.02);
          if (rolls[4] < 0.55) {
            const coat = lerpColor(c, pale, 0.12);
            p.line(coat, 0.032, [[0.4, -0.03], [0.5, -0.02], [0.47, -0.12]], true);
            p.ball(coat, 0.34, -0.055, 0.1, 0.055);
            p.at(0.26, -0.1, 0.07, (h) => kittenFace(h, coat));
          } else {
            p.poly(c, [[0.31, -0.15], [0.47, -0.15], [0.44, 0], [0.34, 0]]);
            p.ball(pale, 0.36, -0.16, 0.034);
            p.ball(pale, 0.42, -0.155, 0.028);
            p.ball(pale, 0.02, -0.02, 0.026);
          }
        } else {
          p.box(wood, -0.17, -DESK + 0.02, 0.75, DESK - 0.02);
          if (style === 2) {
            for (let i = 0; i < 4; i++) p.box(light, -0.13 + i * 0.178, -0.205, 0.134, 0.16, 0.02, false);
            for (let i = 0; i < 4; i++) p.ball(deep, -0.063 + i * 0.178, -0.125, 0.026, 0.026, false);
          } else {
            for (const x of [-0.13, 0.37]) {
              for (let i = 0; i < 2; i++) {
                p.box(light, x, -0.215 + i * 0.1, 0.17, 0.08, 0, false);
                p.box(deep, x + 0.06, -0.185 + i * 0.1, 0.05, 0.016, 0, false);
              }
            }
            p.box(deep, 0.07, -0.21, 0.27, 0.21, 0, false);
          }
        }
        p.box(lerpColor(wood, pale, 0.4), -0.2, -DESK - 0.012, 0.81, 0.035);
        // What has just come out of the tube
        const drop = (x: number, n: number) => fine && p.at(x, -DESK - 0.075 * size, 0.07 * size, (h) => ITEMS[Math.floor(mod(rolls[n] * 53.3, 1) * ITEMS.length)](h, c, a), side);
        drop(LANE, 3);
        if (second) drop(-0.1, 4);
        else {
          // Desk lamp
          p.line(ink, 0.018, [[-0.12, -DESK], [-0.16, -0.37], [-0.09, -0.44]]);
          p.poly(c, [[-0.14, -0.47], [-0.06, -0.47], [-0.01, -0.4], [-0.17, -0.4]]);
          p.box(ink, -0.16, -DESK - 0.022, 0.08, 0.018, 0, false);
        }
        if (drops.has(`${row},${col}`)) return;
        // Where no tube goes down, there is room for someone on foot.
        const other = dressOf(rolls, 22, 0);
        const walk = rolls[23];
        if (walk < 0.72) p.at(-LANE - 0.05, 0, 0.96, (h) => pick(WALKERS, walk / 0.72)(h, other, a, b));
        else if (walk < 0.82) plant(p, -LANE, a, c);
        else if (walk < 0.91) cabinet(p, -LANE, b, pale);
        else sacks(p, -LANE, lerpColor(pale, a, 0.2), b);
      }, side);
    }
    ctx.restore();
  },
};
