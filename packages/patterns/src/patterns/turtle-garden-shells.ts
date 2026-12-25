import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'turtleSize', label: 'Turtle Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'gardens', label: 'Gardens (young to lush)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'visitors', label: 'Visitors (birds, snails, butterflies)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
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
  grass: string;
  leaf: string;
  water: string;
  soil: string;
  wheat: string;
  sand: string;
  stone: string;
  blooms: string[];
  ground: string;
}

// ── The shell: u runs from tail (-1) to head (1), v from the far side (-1) to the near side (1) ──

const DOME = 0.35;
/** Where a place on the shell shows in the picture, seen from above at a slant */
const onShell = (u: number, v: number): Dot => [u * 0.98, v * 0.72 - DOME * Math.sqrt(Math.max(0, 1 - u * u - v * v))];

const SEAMS = [-0.86, -0.52, -0.175, 0.175, 0.52, 0.86];
const MIDS = [-0.69, -0.35, 0, 0.35, 0.69];
const INNER = 0.86;
const outer = (u: number, side: number): Dot => [u * 1.04, side * Math.sqrt(INNER * INNER - u * u * 1.0816)];

/** Five plates along the middle and four on each side, as on a real shell */
const PLATES: Dot[][] = (() => {
  const plates: Dot[][] = [];
  for (let i = 0; i < 5; i++) {
    const [a, b, m] = [SEAMS[i], SEAMS[i + 1], MIDS[i]];
    if (i === 0) plates.push([[b, -0.2], [b, 0.2], [m, 0.34], outer(m, 1), [-0.825, 0.24], [a, 0], [-0.825, -0.24], outer(m, -1), [m, -0.34]]);
    else if (i === 4) plates.push([[a, 0.2], [a, -0.2], [m, -0.34], outer(m, -1), [0.825, -0.24], [b, 0], [0.825, 0.24], outer(m, 1), [m, 0.34]]);
    else plates.push([[a, -0.2], [m, -0.34], [b, -0.2], [b, 0.2], [m, 0.34], [a, 0.2]]);
  }
  for (const side of [-1, 1]) {
    for (let j = 0; j < 4; j++) {
      const [a, b] = [MIDS[j], MIDS[j + 1]];
      const rim: Dot[] = [0, 0.34, 0.67, 1].map((t) => outer(mix(a, b, t), side));
      plates.push([[a, side * 0.34], [SEAMS[j + 1], side * 0.2], [b, side * 0.34], ...rim.reverse()]);
    }
  }
  return plates;
})();

const centreOf = (plate: readonly Dot[]): Dot => [plate.reduce((sum, p) => sum + p[0], 0) / plate.length, plate.reduce((sum, p) => sum + p[1], 0) / plate.length];

const within = (plate: readonly Dot[], u: number, v: number) => {
  let inside = false;
  for (let i = 0, j = plate.length - 1; i < plate.length; j = i++) {
    const [a, b] = [plate[i], plate[j]];
    if (a[1] > v !== b[1] > v && u < ((b[0] - a[0]) * (v - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
};

/** Outline of a plate in the picture. The long edges bend with the dome. */
function tracePlate(ctx: Ctx, plate: readonly Dot[], grow = 1) {
  const [cu, cv] = centreOf(plate);
  plate.forEach((from, i) => {
    const to = plate[(i + 1) % plate.length];
    for (let k = 0; k < 4; k++) {
      const [u, v] = [mix(from[0], to[0], k / 4), mix(from[1], to[1], k / 4)];
      ctx.lineTo(...onShell(mix(cu, u, grow), mix(cv, v, grow)));
    }
  });
  ctx.closePath();
}

// ── Gardens ─────────────────────────────────────────────────────────────────

/** A plot on one plate. Things that stand up go through `stand`, which sorts them from far to near. */
interface Plot {
  pen: Pen;
  look: Look;
  centre: Dot;
  /** 0 for sprouts, 1 for a lush garden */
  lush: number;
  rand: Rand;
  /** Calls back for each place of a grid on the plate */
  each: (du: number, dv: number, inset: number, visit: (u: number, v: number, col: number, row: number) => void) => void;
  stand: (u: number, v: number, size: number, draw: (pen: Pen) => void) => void;
  /** A line across the plate, bent with the shell */
  along: (color: string, width: number, v: number) => void;
}

interface Garden {
  floor: (look: Look) => string;
  plant: (plot: Plot) => void;
}

const drawTree = (pen: Pen, look: Look, crown: string, fruit?: string) => {
  pen.limb(lerpColor(look.soil, look.ink, 0.1), 0.16, [0, 0], [0, -0.7]);
  pen.blob(crown, [[-0.56, -0.66], [-0.6, -1.06], [-0.26, -1.44], [0.2, -1.46], [0.58, -1.12], [0.54, -0.68], [0, -0.54]]);
  pen.patch(lerpColor(crown, look.pale, 0.24), [[-0.42, -1.06], [-0.18, -1.34], [0.14, -1.34], [-0.1, -1.1]]);
  if (fruit) for (const [x, y] of [[-0.3, -0.84], [0.06, -0.98], [0.32, -0.8], [0.26, -1.18], [-0.12, -0.72]]) pen.disc(fruit, x, y, 0.1);
};

const drawPine = (pen: Pen, look: Look) => {
  pen.limb(look.soil, 0.13, [0, 0], [0, -0.5]);
  for (const [y, w] of [[-0.3, 0.52], [-0.74, 0.42], [-1.14, 0.3]]) pen.poly(lerpColor(look.leaf, look.ink, 0.12), [[-w, y], [0, y - 0.66], [w, y]]);
};

const GARDENS: Record<string, Garden> = {
  rice: {
    floor: (look) => look.water,
    plant: ({ look, each, stand, along, centre, lush }) => {
      for (let k = -2; k <= 2; k++) along(lerpColor(look.water, look.pale, 0.55), 0.012, centre[1] + k * 0.088 + 0.03);
      each(0.082, 0.088, 0.8, (u, v) =>
        stand(u, v, mix(0.05, 0.085, lush), (p) => {
          for (const x of [-0.5, 0, 0.5]) p.line(lerpColor(look.leaf, look.grass, 0.5 + x * 0.6), 0.24, [0, 0], [x * 0.7, -0.6], [x * 1.1, -1.15 + Math.abs(x) * 0.4]);
        }),
      );
    },
  },
  tulips: {
    floor: (look) => lerpColor(look.grass, look.soil, 0.2),
    plant: ({ look, each, stand, lush, rand }) => {
      const shift = Math.floor(rand() * 3);
      each(0.092, 0.1, 0.82, (u, v, _col, row) =>
        stand(u, v, mix(0.06, 0.1, lush), (p) => {
          const color = look.blooms[(((row + shift) % look.blooms.length) + look.blooms.length) % look.blooms.length];
          p.line(look.leaf, 0.16, [0, 0], [0, -0.7]);
          p.line(look.leaf, 0.2, [0, -0.02], [0.3, -0.3], [0.36, -0.56]);
          p.blob(color, [[0, -0.6], [-0.36, -0.78], [-0.38, -1.24], [-0.16, -1.06], [0, -1.3], [0.16, -1.06], [0.38, -1.24], [0.36, -0.78]], 0.07);
        }),
      );
    },
  },
  pond: {
    floor: (look) => lerpColor(look.water, look.ink, 0.12),
    plant: ({ pen, look, each, stand, centre: [cu, cv] }) => {
      each(0.15, 0.14, 0.78, (u, v, col, row) => {
        const [x, y] = onShell(u, v);
        if ((col + row) % 2 === 0) {
          pen.disc(look.grass, x, y, 0.05, 0.032);
          if (row % 2 === 0) pen.disc(look.blooms[0], x + 0.01, y - 0.014, 0.022, 0.02);
        } else pen.line(lerpColor(look.water, look.pale, 0.6), 0.012, [x - 0.04, y], [x, y - 0.008], [x + 0.04, y]);
      });
      stand(cu, cv + 0.02, 0.115, (p) => {
        p.blob(look.pale, [[-0.7, -0.5], [-0.3, -0.34], [0.2, -0.42], [0.66, -0.3], [0.5, 0], [-0.4, 0.02]]);
        p.ball(look.pale, 0.44, -0.72, 0.28);
        p.poly(look.gold, [[0.66, -0.8], [1.02, -0.66], [0.66, -0.58]]);
        p.disc(look.ink, 0.5, -0.78, 0.06);
      });
    },
  },
  tea: {
    floor: (look) => lerpColor(look.leaf, look.soil, 0.35),
    plant: ({ look, each, stand, lush }) =>
      each(0.075, 0.118, 0.8, (u, v) =>
        stand(u, v, mix(0.045, 0.066, lush), (p) => {
          p.blob(lerpColor(look.leaf, look.grass, 0.25), [[-0.9, 0.1], [-0.84, -0.6], [-0.3, -1], [0.3, -1], [0.84, -0.6], [0.9, 0.1]], 0.08);
          p.disc(lerpColor(look.grass, look.pale, 0.3), -0.2, -0.68, 0.34, 0.18);
        }),
      ),
  },
  temple: {
    floor: (look) => lerpColor(look.sand, look.grass, 0.35),
    plant: ({ look, stand, centre: [cu, cv], lush }) => {
      stand(cu, cv + 0.05, 0.19, (p) => {
        const wall = lerpColor(look.pale, look.gold, 0.12);
        p.form(look.stone, (c) => c.rect(-0.72, -0.14, 1.44, 0.18));
        p.form(wall, (c) => c.rect(-0.5, -0.56, 1, 0.44));
        p.form(lerpColor(look.rose, look.ink, 0.4), (c) => c.rect(-0.13, -0.48, 0.26, 0.36), 0);
        for (const x of [-0.42, 0.42]) p.line(look.rose, 0.09, [x, -0.54], [x, -0.14]);
        for (const [y, w] of [[-0.5, 0.92], [-0.9, 0.7]]) {
          p.blob(lerpColor(look.rose, look.ink, 0.12), [[-w, y - 0.06], [-w * 0.6, y - 0.16], [-w * 0.3, y - 0.34], [w * 0.3, y - 0.34], [w * 0.6, y - 0.16], [w, y - 0.06], [w * 0.5, y + 0.02], [-w * 0.5, y + 0.02]]);
          if (y === -0.5) p.form(wall, (c) => c.rect(-0.32, -0.98, 0.64, 0.16), 0.01);
        }
        p.limb(look.gold, 0.06, [0, -1.24], [0, -1.44]);
      });
      for (const side of [-1, 1]) stand(cu + side * 0.13, cv + 0.02 + side * 0.03, mix(0.05, 0.08, lush), (p) => drawPine(p, look));
    },
  },
  pitch: {
    floor: (look) => look.grass,
    plant: ({ pen, look, stand, along, centre: [cu, cv] }) => {
      for (let k = -2; k <= 2; k += 2) along(lerpColor(look.grass, look.pale, 0.16), 0.055, cv + k * 0.055);
      const chalk = lerpColor(look.pale, look.grass, 0.05);
      const mark = (...points: Dot[]) => pen.line(chalk, 0.012, ...points.map(([u, v]) => onShell(cu + u, cv + v)));
      const [w, h] = [0.125, 0.115];
      for (const s of [-1, 1]) {
        mark([-w, s * h], [0, s * h], [w, s * h]);
        mark([s * w, -h], [s * w, 0], [s * w, h]);
        mark([s * w, -0.05], [s * (w - 0.045), -0.05], [s * (w - 0.045), 0.05], [s * w, 0.05]);
      }
      mark([0, -h], [0, 0], [0, h]);
      const [x, y] = onShell(cu, cv);
      pen.ctx.beginPath();
      pen.ctx.ellipse(x, y, 0.04, 0.028, 0, 0, TAU);
      pen.ctx.stroke();
      for (const s of [-1, 1]) stand(cu + s * w, cv + 0.03, 0.055, (p) => {
        p.line(chalk, 0.16, [-0.1 * s, 0], [-0.1 * s, -0.8], [-0.1 * s, -0.82], [s * 0.3, -1.3], [s * 0.3, -0.5]);
      });
      [[-0.055, -0.045, 0], [0.05, 0.03, 1], [-0.03, 0.06, 1], [0.07, -0.05, 0]].forEach(([u, v, team]) =>
        stand(cu + u, cv + v, 0.05, (p) => {
          p.limb(look.ink, 0.16, [-0.1, 0], [0, -0.4], [0.14, -0.04]);
          p.limb(look.blooms[team % look.blooms.length], 0.36, [0, -0.5], [0, -0.74]);
          p.ball(lerpColor(look.rose, look.pale, 0.5), 0, -1.1, 0.2);
        }),
      );
      stand(cu + 0.01, cv + 0.005, 0.018, (p) => p.ball(look.pale, 0, -0.6, 0.6, 0.6, 0, 0.16));
    },
  },
  orchard: {
    floor: (look) => lerpColor(look.grass, look.pale, 0.12),
    plant: ({ look, each, stand, lush, rand }) => {
      const fruit = look.blooms[Math.floor(rand() * look.blooms.length)];
      each(0.15, 0.14, 0.72, (u, v, col, row) => stand(u + (row % 2) * 0.04, v, mix(0.06, 0.1, lush), (p) => drawTree(p, look, lerpColor(look.leaf, look.grass, ((col % 2) + 2) % 2 ? 0.5 : 0.15), fruit)));
    },
  },
  vegetables: {
    floor: (look) => look.soil,
    plant: ({ look, each, stand, along, centre: [cu, cv], lush }) => {
      for (let k = -2; k <= 2; k++) along(lerpColor(look.soil, look.ink, 0.28), 0.02, cv + k * 0.1 + 0.05);
      each(0.09, 0.1, 0.8, (u, v, _col, row) => {
        if (Math.abs(u - cu) < 0.05 && Math.abs(v - cv) < 0.05) return;
        stand(u, v, mix(0.036, 0.055, lush), (p) => {
          if (row % 2) {
            p.ball(lerpColor(look.grass, look.pale, 0.3), 0, -0.4, 0.8, 0.62, 0, 0.08);
            p.disc(lerpColor(look.grass, look.pale, 0.62), 0, -0.52, 0.42, 0.34);
          } else {
            p.poly(look.gold, [[-0.4, -0.2], [0.4, -0.2], [0, 0.6]], 0.08);
            for (const x of [-0.4, 0, 0.4]) p.line(look.grass, 0.24, [0, -0.2], [x, -1.1 + Math.abs(x)]);
          }
        });
      });
      stand(cu, cv + 0.03, 0.105, (p) => {
        p.limb(lerpColor(look.soil, look.gold, 0.4), 0.1, [0, 0], [0, -1]);
        p.limb(look.blooms[1 % look.blooms.length], 0.26, [-0.56, -0.74], [0.56, -0.74]);
        p.poly(look.blooms[1 % look.blooms.length], [[-0.26, -0.8], [0.26, -0.8], [0.34, -0.22], [-0.34, -0.22]]);
        p.ball(lerpColor(look.gold, look.pale, 0.5), 0, -1.08, 0.24);
        p.poly(look.gold, [[-0.5, -1.18], [0, -1.6], [0.5, -1.18]]);
      });
    },
  },
  wheat: {
    floor: (look) => lerpColor(look.wheat, look.soil, 0.2),
    plant: ({ look, each, stand, lush, centre: [cu, cv] }) => {
      each(0.06, 0.07, 0.82, (u, v) => {
        if (Math.hypot(u - cu, (v - cv) * 1.3) < 0.09) return;
        stand(u, v, mix(0.05, 0.09, lush), (p) => {
          p.line(lerpColor(look.wheat, look.soil, 0.4), 0.14, [0, 0], [0.04, -0.7]);
          p.disc(lerpColor(look.wheat, look.pale, 0.3), 0.06, -0.95, 0.16, 0.4, 0.12);
        });
      });
      stand(cu, cv + 0.02, 0.07, (p) => {
        p.ball(look.wheat, 0, -0.6, 0.86, 0.72);
        p.line(lerpColor(look.wheat, look.ink, 0.45), 0.08, ...Array.from({ length: 16 }, (_, i): Dot => [Math.cos(i * 0.8) * 0.045 * i, -0.6 + Math.sin(i * 0.8) * 0.038 * i]));
      });
    },
  },
  zen: {
    floor: (look) => look.sand,
    plant: ({ pen, look, stand, centre: [cu, cv], along, lush }) => {
      const rake = lerpColor(look.sand, look.ink, 0.22);
      for (let k = -4; k <= 4; k++) along(rake, 0.008, cv + k * 0.05);
      const [x, y] = onShell(cu - 0.04, cv);
      for (const k of [3, 2, 1]) {
        pen.disc(k % 2 ? look.sand : rake, x, y, 0.045 + k * 0.024, 0.03 + k * 0.016);
        pen.disc(look.sand, x, y, 0.037 + k * 0.024, 0.024 + k * 0.016);
      }
      stand(cu - 0.04, cv + 0.02, 0.07, (p) => p.blob(look.stone, [[-0.8, 0], [-0.6, -0.7], [0, -0.96], [0.5, -0.6], [0.8, 0]]));
      stand(cu + 0.1, cv - 0.02, mix(0.07, 0.11, lush), (p) => {
        p.limb(look.soil, 0.13, [0, 0], [0.24, -0.4], [-0.06, -0.8]);
        for (const [px, py, r] of [[-0.3, -0.62, 0.38], [0.4, -0.78, 0.34], [-0.04, -1.12, 0.42]]) p.ball(lerpColor(look.leaf, look.ink, 0.08), px, py, r, r * 0.52);
      });
    },
  },
  cottage: {
    floor: (look) => lerpColor(look.grass, look.gold, 0.12),
    plant: ({ pen, look, stand, centre: [cu, cv], lush }) => {
      const [x, y] = onShell(cu - 0.02, cv + 0.02);
      pen.line(lerpColor(look.sand, look.pale, 0.2), 0.035, [x, y], [x + 0.03, y + 0.05], [x - 0.02, y + 0.12]);
      stand(cu - 0.03, cv + 0.02, 0.16, (p) => {
        p.form(lerpColor(look.rose, look.ink, 0.25), (c) => c.rect(0.26, -1.16, 0.18, 0.44));
        p.form(look.pale, (c) => c.rect(-0.54, -0.62, 1.08, 0.64));
        p.poly(look.blooms[0], [[-0.74, -0.58], [-0.42, -1.12], [0.42, -1.12], [0.74, -0.58]]);
        p.form(look.soil, (c) => c.roundRect(-0.12, -0.44, 0.26, 0.44, 0.1), 0.01);
        for (const wx of [-0.36, 0.34]) p.form(lerpColor(look.gold, look.pale, 0.4), (c) => c.rect(wx - 0.1, -0.44, 0.2, 0.2), 0.02);
      });
      stand(cu + 0.14, cv + 0.02, mix(0.06, 0.1, lush), (p) => drawTree(p, look, look.leaf));
    },
  },
  windmill: {
    floor: (look) => look.grass,
    plant: ({ look, stand, each, centre: [cu, cv], lush }) => {
      each(0.1, 0.12, 0.8, (u, v, col) => {
        if (Math.abs(u - cu) < 0.07) return;
        stand(u, v, mix(0.045, 0.07, lush), (p) => {
          p.line(look.leaf, 0.18, [0, 0], [0, -0.6]);
          p.ball(look.blooms[((col % 2) + 2) % 2 % look.blooms.length], 0, -0.8, 0.36, 0.34, 0, 0.08);
        });
      });
      stand(cu, cv + 0.04, 0.18, (p) => {
        p.poly(look.pale, [[-0.36, 0], [-0.24, -0.92], [0.24, -0.92], [0.36, 0]]);
        p.blob(look.blooms[1 % look.blooms.length], [[-0.3, -0.88], [-0.18, -1.14], [0, -1.24], [0.18, -1.14], [0.3, -0.88]]);
        p.form(look.soil, (c) => c.roundRect(-0.1, -0.32, 0.2, 0.32, 0.08), 0.01);
        for (let i = 0; i < 4; i++) {
          const a = 0.4 + (i / 4) * TAU;
          const [cx, cy] = [Math.cos(a), Math.sin(a)];
          p.poly(lerpColor(look.gold, look.pale, 0.55), [[cx * 0.14, -0.96 + cy * 0.14], [cx * 0.8, -0.96 + cy * 0.8], [cx * 0.8 - cy * 0.24, -0.96 + cy * 0.8 + cx * 0.24], [cx * 0.2 - cy * 0.2, -0.96 + cy * 0.2 + cx * 0.2]], 0.014);
        }
        p.ball(look.soil, 0, -0.96, 0.08);
      });
    },
  },
  sunflowers: {
    floor: (look) => lerpColor(look.leaf, look.grass, 0.5),
    plant: ({ look, each, stand, lush }) =>
      each(0.11, 0.115, 0.78, (u, v) =>
        stand(u, v, mix(0.07, 0.115, lush), (p) => {
          p.line(lerpColor(look.leaf, look.pale, 0.12), 0.13, [0, 0], [0, -0.9]);
          p.line(lerpColor(look.leaf, look.pale, 0.2), 0.18, [0, -0.3], [0.34, -0.5]);
          p.form(look.gold, (c) => {
            for (let i = 0; i < 16; i++) {
              const r = i % 2 ? 0.34 : 0.54;
              c.lineTo(Math.cos((i / 16) * TAU) * r, -1.05 + Math.sin((i / 16) * TAU) * r);
            }
            c.closePath();
          }, 0.05);
          p.disc(look.soil, 0, -1.05, 0.23);
        }),
      ),
  },
  greenhouse: {
    floor: (look) => lerpColor(look.soil, look.grass, 0.4),
    plant: ({ look, stand, each, centre: [cu, cv], lush }) => {
      each(0.085, 0.24, 0.8, (u, v) => {
        if (Math.abs(v - cv) < 0.05) return;
        stand(u, v, mix(0.04, 0.06, lush), (p) => p.ball(look.grass, 0, -0.5, 0.7, 0.6, 0, 0.08));
      });
      stand(cu, cv + 0.05, 0.17, (p) => {
        const glass = lerpColor(look.water, look.pale, 0.45);
        for (const x of [-0.42, -0.1, 0.26]) p.ball(look.leaf, x, -0.3, 0.2, 0.24);
        p.form(glass, (c) => {
          c.moveTo(-0.78, 0);
          c.lineTo(-0.78, -0.56);
          c.lineTo(0, -1);
          c.lineTo(0.78, -0.56);
          c.lineTo(0.78, 0);
          c.closePath();
        });
        for (const [x, tone] of [[-0.46, look.blooms[0]], [-0.1, look.gold], [0.3, look.blooms[1 % look.blooms.length]]] as const) {
          p.line(look.leaf, 0.09, [x, 0], [x, -0.34]);
          p.disc(tone, x, -0.42, 0.13);
        }
        for (const x of [-0.39, 0, 0.39]) p.line(look.pale, 0.04, [x, 0], [x, -0.98 + Math.abs(x) * 0.56]);
        p.line(look.pale, 0.04, [-0.78, -0.56], [0.78, -0.56]);
      });
    },
  },
  meadow: {
    floor: (look) => lerpColor(look.grass, look.pale, 0.2),
    plant: ({ look, each, stand, rand }) =>
      each(0.15, 0.13, 0.74, (u, v, col, row) => {
        const roll = rand();
        if ((col + row) % 2) stand(u, v, 0.045, (p) => { for (const x of [-0.5, 0, 0.5]) p.line(look.leaf, 0.24, [0, 0], [x, -0.9]); });
        else stand(u, v, 0.085, (p) => {
          // Sheep
          const s = roll < 0.5 ? 1 : -1;
          for (const x of [-0.3, 0.26]) p.line(look.ink, 0.13, [x, -0.2], [x, 0]);
          p.blob(look.pale, [[-0.62, -0.42], [-0.44, -0.84], [0, -0.96], [0.46, -0.84], [0.62, -0.42], [0.3, -0.16], [-0.3, -0.16]]);
          p.ball(lerpColor(look.ink, look.pale, 0.16), s * 0.62, -0.6, 0.2, 0.26);
        });
      }),
  },
};
const GARDEN_LIST = [GARDENS.rice, GARDENS.temple, GARDENS.tulips, GARDENS.pond, GARDENS.pitch, GARDENS.tea, GARDENS.windmill, GARDENS.wheat, GARDENS.orchard, GARDENS.zen, GARDENS.sunflowers, GARDENS.cottage, GARDENS.vegetables, GARDENS.greenhouse, GARDENS.meadow];

// ── Turtles: the shell has radius 1 and its middle at (0, 0); facing right ──

interface Turtle {
  skin: string;
  shell: string;
  step: number;
  mood: number;
  firstGarden: number;
  lush: number;
  visitors: number;
  rand: Rand;
}

function drawSnail(pen: Pen, look: Look, color: string) {
  const body = lerpColor(look.gold, look.pale, 0.5);
  for (const x of [0.62, 0.86]) pen.limb(body, 0.07, [0.62, -0.3], [x + 0.06, -0.86]);
  pen.blob(body, [[-0.9, 0], [-0.4, -0.24], [0.3, -0.28], [0.62, -0.56], [0.94, -0.44], [0.92, -0.06], [0.7, 0.02]]);
  pen.ball(color, -0.12, -0.56, 0.52);
  pen.line(lerpColor(color, look.ink, 0.5), 0.1, ...Array.from({ length: 14 }, (_, i): Dot => [-0.12 + Math.cos(i * 0.7) * 0.032 * i, -0.56 + Math.sin(i * 0.7) * 0.032 * i]));
  for (const x of [0.68, 0.92]) pen.disc(look.ink, x, -0.88, 0.09);
}

function drawBird(pen: Pen, look: Look, color: string, flying: boolean) {
  const beak = lerpColor(look.gold, look.pale, 0.1);
  if (!flying) for (const x of [-0.1, 0.16]) pen.line(look.ink, 0.07, [x, -0.2], [x, 0]);
  pen.poly(color, [[-0.5, -0.46], [-1.1, -0.74], [-0.96, -0.36], [-0.5, -0.3]]);
  pen.poly(beak, [[0.72, -0.92], [1.08, -0.78], [0.7, -0.68]]);
  pen.blob(color, [[-0.7, -0.4], [-0.3, -0.66], [0.2, -1.06], [0.62, -1.12], [0.82, -0.8], [0.6, -0.4], [0.16, -0.12], [-0.36, -0.16]]);
  pen.patch(lerpColor(color, look.pale, 0.6), [[0.6, -0.56], [0.5, -0.32], [0.12, -0.18], [-0.1, -0.2], [0.28, -0.46]]);
  if (flying) pen.blob(lerpColor(color, look.ink, 0.2), [[0.1, -0.7], [-0.2, -1.4], [-0.72, -1.8], [-0.66, -1.2], [-0.36, -0.6]]);
  else pen.patch(lerpColor(color, look.ink, 0.25), [[0.16, -0.72], [-0.2, -0.62], [-0.66, -0.36], [-0.1, -0.34]]);
  pen.disc(look.ink, 0.54, -0.86, 0.075);
}

function drawTurtle(pen: Pen, look: Look, turtle: Turtle) {
  const { ctx } = pen;
  const { skin, shell, step, mood, lush, rand } = turtle;
  const { ink, pale } = look;
  const limb = (x: number, y: number, dx: number, far: boolean) => {
    const color = far ? lerpColor(skin, ink, 0.22) : skin;
    pen.blob(color, [[x - 0.17, y - 0.24], [x + 0.17, y - 0.24], [x + 0.2 + dx, y + 0.06], [x + 0.24 + dx, y + 0.22], [x - 0.02 + dx, y + 0.27], [x - 0.2 + dx, y + 0.2]]);
    for (const k of [-0.1, 0.03, 0.15]) pen.disc(lerpColor(color, pale, 0.65), x + k + dx, y + 0.225, 0.035, 0.028);
    for (const [sx, sy] of [[-0.05, 0.0], [0.08, 0.05], [0.0, 0.12]]) pen.disc(lerpColor(color, ink, 0.18), x + sx + dx * 0.6, y + sy, 0.03);
  };
  // Far legs, tail, neck and head come out from under the shell
  limb(0.82, 0.12, 0.1 - step * 0.1, true);
  limb(-0.82, 0.16, -0.04 + step * 0.1, true);
  pen.blob(skin, [[-0.86, 0.12], [-1.24, 0.3], [-1.2, 0.36], [-0.8, 0.34]]);
  pen.limb(skin, 0.27, [0.8, 0.18], [1.04, 0.12], [1.2, -0.08]);
  // The head is drawn a little smaller, about the end of the neck.
  ctx.save();
  ctx.translate(1.2, -0.08);
  ctx.scale(0.9, 0.9);
  ctx.translate(-1.28, 0.1);
  pen.blob(skin, [[1.06, -0.18], [1.14, -0.42], [1.4, -0.5], [1.64, -0.38], [1.72, -0.16], [1.58, 0.02], [1.32, 0.06], [1.12, 0.0]]);
  for (const [x, y, r] of [[1.2, -0.34, 0.04], [1.3, -0.42, 0.03], [1.16, -0.2, 0.03]]) pen.disc(lerpColor(skin, ink, 0.2), x, y, r);
  pen.disc(lerpColor(look.rose, skin, 0.25), 1.36, -0.06, 0.06, 0.04);
  const line = contrastingColor(skin, [ink, pale], 2.4);
  pen.line(line, 0.024, [1.42, -0.07], [1.52, -0.04], [1.62, -0.07], [1.68, -0.13]);
  const [ex, ey] = [1.46, -0.24];
  if (mood < 0.3) pen.line(line, 0.028, [ex - 0.075, ey], [ex, ey + 0.045], [ex + 0.075, ey]);
  else {
    pen.ball(pale, ex, ey, 0.092, 0.1, 0, 0.014);
    pen.disc(ink, ex + 0.02, ey + 0.01, 0.058, 0.066);
    pen.disc(pale, ex + 0.04, ey - 0.02, 0.02);
    if (mood < 0.65) {
      pen.flat(lerpColor(skin, ink, 0.1), (c) => {
        c.ellipse(ex, ey, 0.1, 0.106, 0, Math.PI, TAU);
        c.closePath();
      });
      pen.line(line, 0.018, [ex - 0.1, ey], [ex + 0.1, ey]);
    }
  }
  ctx.restore();

  // Rim: twenty-four plates like a low hedge around the garden
  const ring = (r: number, from: number, to: number, steps: number): Dot[] => Array.from({ length: steps + 1 }, (_, i) => onShell(Math.cos(mix(from, to, i / steps)) * r, Math.sin(mix(from, to, i / steps)) * r));
  pen.form(lerpColor(shell, ink, 0.34), (c) => {
    for (const [x, y] of ring(1, 0, TAU, 48)) c.lineTo(x, y + 0.075);
    c.closePath();
  });
  pen.form(lerpColor(shell, ink, 0.42), (c) => {
    for (const p of ring(1, 0, TAU, 48)) c.lineTo(...p);
    c.closePath();
  });
  for (let i = 0; i < 24; i++) {
    const [a, b] = [((i + 0.04) / 24) * TAU, ((i + 0.96) / 24) * TAU];
    const tone = i % 2 ? shell : lerpColor(shell, pale, 0.26);
    pen.flat(tone, (c) => {
      for (const p of ring(0.985, a, b, 4)) c.lineTo(...p);
      for (const p of ring(0.875, b, a, 4)) c.lineTo(...p);
      c.closePath();
    });
  }

  // Plots
  const standing: { y: number; paint: () => void }[] = [];
  const coarse = pen.pixel < 95 ? 1.45 : pen.pixel < 150 ? 1.15 : 1;
  PLATES.forEach((plate, index) => {
    const garden = GARDEN_LIST[(turtle.firstGarden + index * 4) % GARDEN_LIST.length];
    const centre = centreOf(plate);
    const own = forkPlaces(rand)(index);
    const floor = lerpColor(garden.floor(look), ink, Math.max(0, centre[1]) * 0.14);
    pen.form(floor, (c) => tracePlate(c, plate, 0.95), 0.012);
    ctx.save();
    ctx.beginPath();
    tracePlate(ctx, plate, 0.945);
    ctx.clip();
    const plot: Plot = {
      pen,
      look,
      centre,
      lush,
      rand: own,
      each: (du0, dv0, inset, visit) => {
        const [du, dv] = [du0 * coarse, dv0 * coarse];
        for (let row = -4; row <= 4; row++) {
          for (let col = -5; col <= 5; col++) {
            const [u, v] = [centre[0] + (col + (row % 2) * 0.25) * du, centre[1] + row * dv];
            if (within(plate, centre[0] + (u - centre[0]) / inset, centre[1] + (v - centre[1]) / inset)) visit(u, v, col, row);
          }
        }
      },
      stand: (u, v, size, draw) => {
        const [x, y] = onShell(u, v);
        const scale = size * (coarse > 1 ? 1.32 : 1.2);
        standing.push({
          y,
          paint: () => {
            ctx.save();
            ctx.translate(x, y);
            // Things stand square to the dome
            ctx.rotate(u * 0.42);
            ctx.scale(scale, scale);
            pen.disc(lerpColor(garden.floor(look), ink, 0.42), 0.3, 0.02, 0.62, 0.17);
            draw(new Pen(ctx, ink, pen.pixel * scale, 0.045));
            ctx.restore();
          },
        });
      },
      along: (color, width, v) => {
        const points: Dot[] = [];
        for (let u = centre[0] - 0.4; u <= centre[0] + 0.41; u += 0.1) if (u * u + v * v < 0.98) points.push(onShell(u, v));
        if (points.length > 1) pen.line(color, width, ...points);
      },
    };
    garden.plant(plot);
    ctx.restore();
  });
  standing.sort((a, b) => a.y - b.y);
  for (const { paint } of standing) paint();

  // Near legs, then whoever travels along
  limb(0.6, 0.69, 0.06 + step * 0.12, false);
  limb(-0.56, 0.71, -0.06 - step * 0.12, false);
  const guests = rolls(rand, 8);
  const guest = (u: number, v: number, size: number, flip: boolean, draw: (pen: Pen) => void) => {
    const [x, y] = onShell(u, v);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(flip ? -size : size, size);
    draw(new Pen(ctx, ink, pen.pixel * size, 0.05));
    ctx.restore();
  };
  if (guests[0] < turtle.visitors) guest(mix(-0.7, 0.1, guests[1]), 0.88, 0.17, false, (p) => drawSnail(p, look, pick(look.blooms, guests[2])));
  if (guests[3] < turtle.visitors) {
    // A bird rides on the head
    ctx.save();
    ctx.translate(1.28, -0.42);
    ctx.scale(guests[4] < 0.5 ? -0.17 : 0.17, 0.17);
    drawBird(new Pen(ctx, ink, pen.pixel * 0.17, 0.05), look, pick(look.blooms, guests[5]), false);
    ctx.restore();
  }
  if (guests[6] < turtle.visitors) guest(-0.88, -0.2, 0.16, guests[7] < 0.5, (p) => drawBird(p, look, pick(look.blooms, guests[7]), false));
}

// scheme-mode: semantic — grass, water, soil and grain each take the nearest hue, flowers and roofs the rest
export const turtleGardenShells: PatternGenerator = {
  name: 'turtle-garden-shells',
  displayName: 'Turtle Garden Shells',
  description:
    'Slow turtles carry gardens on their shells: every plate is a plot with rice, tulips, a pond, tea bushes, a small temple, a football pitch or a windmill. Birds and snails travel along. Farm fields, tortoise, island, spring.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const turtleSize = getParam(options, paramDefs, 'turtleSize');
    const gardens = getParam(options, paramDefs, 'gardens');
    const visitors = getParam(options, paramDefs, 'visitors');
    // Turtles shrink more slowly than the slider grows, so the plots stay readable. An oversampled canvas keeps their size.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.62 * getOversampleScale(options);
    const unit = Math.min(width, height) / granularity;
    const place = forkPlaces(rand);

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = withoutColor(withoutColor(fgColors, ink), pale);
    const single = new Set([ink, pale, ...strong]).size < 3;
    const brights = single ? [0.3, 0.46, 0.62, 0.78].map((by) => lerpColor(ink, pale, by)) : strong;
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const green = single ? brights[1] : nearestHue(brights, 135);
    const gold = single ? brights[3] : nearestHue(withoutColor(brights, green), 45);
    const rose = single ? brights[0] : nearestHue(withoutColor(withoutColor(brights, green), gold), 8);
    const blue = single ? brights[2] : nearestHue(withoutColor(brights, green), 210);
    const ground = night ? lerpColor(ink, green, 0.1) : lerpColor(pale, green, 0.12);
    const blooms = withoutColor(withoutColor(brights, green), blue);
    const look: Look = {
      ink,
      pale,
      gold,
      rose,
      grass: lerpColor(green, pale, 0.26),
      leaf: lerpColor(green, ink, 0.14),
      water: lerpColor(blue, pale, 0.5),
      soil: lerpColor(lerpColor(rose, gold, 0.4), ink, 0.45),
      wheat: lerpColor(gold, pale, 0.2),
      sand: lerpColor(pale, gold, 0.24),
      stone: lerpColor(ink, pale, 0.58),
      blooms: blooms.length > 1 ? blooms : [rose, gold],
      ground,
    };
    const seen = (color: string) => (contrastRatio(color, ground) < 1.5 ? lerpColor(color, night ? pale : ink, 0.3) : color);
    const skins = (single ? [0.5, 0.62] : []).map((by) => lerpColor(ink, pale, by));
    if (!single) skins.push(...[lerpColor(green, gold, 0.45), lerpColor(green, pale, 0.22), lerpColor(blue, green, 0.5), lerpColor(gold, rose, 0.2), lerpColor(green, blue, 0.25)].map((c) => seen(lerpColor(c, pale, 0.08))));
    const shells = single ? [0.14, 0.24].map((by) => seen(lerpColor(ink, pale, by))) : [lerpColor(rose, gold, 0.5), lerpColor(gold, ink, 0.25), lerpColor(rose, ink, 0.3), lerpColor(blue, ink, 0.25)].map(seen);

    ctx.fillStyle = ground;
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

    // ── Ground: soft hills, grass and small stones
    const blade = lerpColor(ground, green, night ? 0.45 : 0.5);
    const cell = 0.085;
    for (let row = Math.floor(-halfH / cell) - 1; row * cell < halfH + cell; row++) {
      for (let col = Math.floor(-halfW / cell) - 1; col * cell < halfW + cell; col++) {
        const [a, b, c, d] = rolls(place(1, col, row), 4);
        if (c > 0.5) continue;
        const [x, y] = [(col + a) * cell, (row + b) * cell];
        const r = mix(0.008, 0.017, d);
        if (r * unit < 2.2) continue;
        if (c < 0.36) {
          ctx.strokeStyle = blade;
          ctx.lineWidth = r * 0.24;
          ctx.lineCap = 'round';
          ctx.beginPath();
          for (const k of [-0.7, 0, 0.7]) {
            ctx.moveTo(x, y);
            ctx.quadraticCurveTo(x + k * r * 0.3, y - r * 0.7, x + k * r, y - r * (1.3 - Math.abs(k) * 0.4));
          }
          ctx.stroke();
        } else {
          ctx.fillStyle = lerpColor(ground, pick(look.blooms, d), 0.6);
          ctx.beginPath();
          for (let i = 0; i < 5; i++) {
            const [px, py] = [x + Math.cos((i / 5) * TAU) * r * 0.5, y + Math.sin((i / 5) * TAU) * r * 0.5];
            ctx.moveTo(px + r * 0.4, py);
            ctx.arc(px, py, r * 0.4, 0, TAU);
          }
          ctx.fill();
          ctx.fillStyle = lerpColor(ground, gold, 0.8);
          ctx.beginPath();
          ctx.arc(x, y, r * 0.32, 0, TAU);
          ctx.fill();
        }
      }
    }

    // Turtles are wide and low, so the places are tossed in a taller plane and pressed flat.
    const [grid, press] = [1000, 1.34];
    const [tossW, tossH] = [2 * halfW * grid, 2 * halfH * grid * press];
    const items = tossLayout(rand, {
      width: tossW,
      height: tossH,
      granularity: Math.min(tossW, tossH) / grid,
      gap: 0.012,
      tiers: [{ radius: 0.33, jitter: 0.06 }, { radius: 0.19, jitter: 0.12 }, { radius: 0.058, jitter: 0.25, fill: 0.9 }],
    }).map((item) => ({ ...item, x: (item.x - tossW / 2) / grid, y: (item.y - tossH / 2) / grid / press, r: item.r / grid }));
    const [firstGarden, firstSkin] = rolls(place(0), 2);
    const shadow = lerpColor(ground, night ? '#000000' : ink, night ? 0.4 : 0.22);
    items
      // Counted by place, so that neighbours differ and a larger canvas shows the same turtles
      .map((item) => ({ ...item, index: mod(Math.round(item.x / 0.33) * 3 + Math.round(item.y / 0.3) * 4, 420) }))
      .sort((a, b) => a.y - b.y)
      .forEach(({ x, y, r, tier, index, rand: own }) => {
        const [flipRoll, turnRoll, step, mood, tone, kind, second] = rolls(own, 7);
        if (tier < 2) {
          const size = r * 0.79 * turtleSize;
          const flip = flipRoll < 0.5;
          boxed(x + (flip ? 1 : -1) * size * 0.16, y + size * 0.02, size, (turnRoll - 0.5) * 0.3, flip, (pen) => {
            pen.disc(shadow, 0.06, 0.8, 1.2, 0.27);
            drawTurtle(pen, look, {
              skin: skins[(Math.floor(firstSkin * skins.length) + index) % skins.length],
              shell: pick(shells, tone),
              step: step * 2 - 1,
              mood,
              firstGarden: Math.floor(firstGarden * GARDEN_LIST.length) + index * 7,
              lush: gardens,
              visitors,
              rand: own,
            });
          }, 0.016);
        } else if (kind > visitors) {
          // A mushroom or a stone keeps the place
          boxed(x, y + r * 0.3, r * 0.5, 0, flipRoll < 0.5, (pen) => {
            if (second < 0.6) {
              pen.limb(pale, 0.26, [0, 0.5], [0, -0.1]);
              pen.blob(seen(pick(look.blooms, tone)), [[-0.76, 0.02], [-0.56, -0.56], [0, -0.82], [0.56, -0.56], [0.76, 0.02], [0, 0.14]]);
              for (const [dx, dy] of [[-0.3, -0.28], [0.1, -0.52], [0.36, -0.2]]) pen.disc(pale, dx, dy, 0.11);
            } else pen.blob(look.stone, [[-0.8, 0.5], [-0.66, -0.1], [-0.1, -0.4], [0.5, -0.16], [0.8, 0.5]]);
          }, 0.04);
        } else if (kind < visitors * 0.4) boxed(x, y + r * 0.4, r * 0.72, (turnRoll - 0.5) * 0.3, flipRoll < 0.5, (pen) => drawSnail(pen, look, seen(pick(look.blooms, tone))), 0.045);
        else if (kind < visitors * 0.72) boxed(x, y + r * 0.5, r * 0.72, (turnRoll - 0.6) * 0.5, flipRoll < 0.5, (pen) => drawBird(pen, look, seen(pick(look.blooms, tone)), second < 0.6), 0.045);
        else boxed(x, y, r * 0.62, (turnRoll - 0.5) * 1.4, false, (pen) => {
          const wing = seen(pick(look.blooms, tone));
          for (const s of [-1, 1]) {
            pen.blob(wing, [[0, -0.06], [s * 0.36, -0.76], [s * 0.92, -0.8], [s * 0.86, -0.16], [s * 0.3, 0.06]]);
            pen.blob(lerpColor(wing, pale, 0.4), [[0, 0.02], [s * 0.6, 0.04], [s * 0.66, 0.52], [s * 0.3, 0.68]]);
            pen.disc(pale, s * 0.64, -0.5, 0.11);
          }
          pen.line(ink, 0.13, [0, -0.36], [0, 0.44]);
        }, 0.04);
      });
    ctx.restore();
  },
};
