import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createRandom,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkRand,
  nearestHue,
  tossLayout,
  traceClosedPath,
  withoutColor,
  type Point,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'creatureSize', label: 'Creature Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crowding', label: 'Crowding', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'clarity', label: 'Clarity', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

/** Colours of one creature in one field, and the pen for its size. */
interface Paint {
  /** Clear body colour, and the same a little denser. */
  body: string;
  dense: string;
  line: string;
  /** Inner parts. */
  core: string;
  food: string;
  spot: string;
  glint: string;
  /** Line width of an outline, in the creature's own unit. */
  pen: number;
  /** The thinnest line that still shows. */
  hair: number;
  /** Small creatures leave out their finest parts. */
  fine: boolean;
  /** Tiny or blurred ones do not even cut their inner parts at the outline. */
  simple: boolean;
}

function dots(ctx: Ctx, color: string, list: readonly (readonly [number, number, number])[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [x, y, r] of list) {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.fill();
}

function stroke(ctx: Ctx, color: string, width: number, trace: () => void) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace();
  ctx.stroke();
}

function shape(ctx: Ctx, fill: string, trace: () => void) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  trace();
  ctx.fill();
}

/** Clear body: filled, inner parts drawn inside it, then outlined. */
function jelly(ctx: Ctx, paint: Paint, trace: () => void, inside: () => void) {
  shape(ctx, paint.body, trace);
  if (paint.simple) inside();
  else {
    ctx.save();
    ctx.beginPath();
    trace();
    ctx.clip();
    inside();
    ctx.restore();
  }
  stroke(ctx, paint.line, paint.pen, trace);
}

const closed = (ctx: Ctx, points: readonly Point[]) => () => traceClosedPath(ctx, points);
const points = (list: readonly Dot[]): Point[] => list.map(([x, y]) => ({ x, y }));

/** Fine hairs that stand on a closed outline and lean along it. */
function cilia(ctx: Ctx, paint: Paint, outline: readonly Point[], length: number, spacing: number, lean = 0.35) {
  if (!paint.fine) return;
  const count = outline.length;
  stroke(ctx, paint.line, paint.hair, () => {
    for (let i = 0; i < count; i++) {
      const [p0, p1, p2, p3] = [-1, 0, 1, 2].map((k) => outline[(i + k + count) % count]);
      const steps = Math.max(1, Math.round(Math.hypot(p2.x - p1.x, p2.y - p1.y) / spacing));
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        const u = 1 - t;
        const [c1x, c1y, c2x, c2y] = [p1.x + (p2.x - p0.x) / 6, p1.y + (p2.y - p0.y) / 6, p2.x - (p3.x - p1.x) / 6, p2.y - (p3.y - p1.y) / 6];
        const x = u * u * u * p1.x + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * p2.x;
        const y = u * u * u * p1.y + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * p2.y;
        const tx = u * u * (c1x - p1.x) + 2 * u * t * (c2x - c1x) + t * t * (p2.x - c2x);
        const ty = u * u * (c1y - p1.y) + 2 * u * t * (c2y - c1y) + t * t * (p2.y - c2y);
        const size = Math.hypot(tx, ty) || 1;
        const [nx, ny] = [ty / size, -tx / size];
        const wave = lean + 0.35 * Math.sin((i + t) * 5);
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + nx * length * 0.6, y + ny * length * 0.6, x + nx * length - (tx / size) * length * wave, y + ny * length - (ty / size) * length * wave);
      }
    }
  });
}

// ── Creatures, each inside a circle of radius 1. ────────────────────────────

type Creature = (ctx: Ctx, paint: Paint, rand: Rand) => void;

const slipperAnimal: Creature = (ctx, paint, rand) => {
  const outline = points([[-0.94, 0.02], [-0.72, -0.24], [-0.3, -0.33], [0.2, -0.36], [0.64, -0.3], [0.92, -0.08], [0.86, 0.17], [0.5, 0.31], [0.1, 0.24], [-0.34, 0.3], [-0.76, 0.22]]);
  cilia(ctx, paint, outline, 0.1, 0.05);
  jelly(ctx, paint, closed(ctx, outline), () => {
    dots(ctx, paint.dense, [[-0.55, 0, 0.3], [0.5, 0, 0.34]]);
    dots(ctx, paint.food, Array.from({ length: 9 }, () => [mix(-0.75, 0.75, rand()), mix(-0.2, 0.2, rand()), mix(0.03, 0.07, rand())] as const));
    for (const x of [-0.6, 0.6]) {
      stroke(ctx, paint.glint, Math.max(paint.hair, 0.022), () => {
        for (let i = 0; i < 7; i++) {
          const a = (i / 7) * TAU;
          ctx.moveTo(x, -0.02);
          ctx.lineTo(x + Math.cos(a) * 0.14, -0.02 + Math.sin(a) * 0.13);
        }
      });
      dots(ctx, paint.glint, [[x, -0.02, 0.06]]);
    }
    shape(ctx, paint.core, () => ctx.ellipse(0.02, -0.06, 0.23, 0.12, 0.35, 0, TAU));
    dots(ctx, paint.spot, [[0.22, 0.08, 0.05]]);
    stroke(ctx, paint.line, paint.pen, () => {
      ctx.moveTo(0.62, 0.3);
      ctx.bezierCurveTo(0.44, 0.06, 0.2, 0.2, -0.08, 0.14);
    });
  });
};

const ballColony: Creature = (ctx, paint, rand) => {
  const circle = () => ctx.arc(0, 0, 0.95, 0, TAU);
  jelly(ctx, paint, circle, () => {
    const babies = Array.from({ length: 5 }, (_, i) => {
      const a = (i / 5) * TAU + rand() * 0.7;
      const d = 0.38 + rand() * 0.16;
      return [Math.cos(a) * d, Math.sin(a) * d, 0.17 + rand() * 0.12] as const;
    });
    const spin = rand() * TAU;
    const count = paint.fine ? 230 : 70;
    dots(
      ctx,
      paint.core,
      Array.from({ length: count }, (_, i) => {
        const z = 1 - (i + 0.5) / count;
        const r = Math.sqrt(1 - z * z);
        const a = spin + i * 2.39996;
        return [Math.cos(a) * r * 0.93, Math.sin(a) * r * 0.93, (paint.fine ? 0.018 : 0.036) * (0.7 + z * 0.6)] as const;
      }),
    );
    for (const [x, y, r] of babies) {
      dots(ctx, paint.core, [[x, y, r]]);
      dots(ctx, paint.food, Array.from({ length: paint.fine ? 22 : 7 }, (_, i) => {
        const d = Math.sqrt((i + 0.5) / (paint.fine ? 22 : 7)) * r * 0.86;
        return [x + Math.cos(i * 2.4) * d, y + Math.sin(i * 2.4) * d, r * (paint.fine ? 0.09 : 0.16)] as const;
      }));
    }
  });
  stroke(ctx, paint.glint, paint.pen * 1.4, () => ctx.arc(0, 0, 0.84, -2.5, -1.8));
};

const boatDiatom: Creature = (ctx, paint, rand) => {
  const wide = 0.24 + rand() * 0.08;
  const outline = () => {
    ctx.moveTo(-0.98, 0);
    ctx.bezierCurveTo(-0.5, -wide * 1.28, 0.5, -wide * 1.28, 0.98, 0);
    ctx.bezierCurveTo(0.5, wide * 1.28, -0.5, wide * 1.28, -0.98, 0);
  };
  jelly(ctx, paint, outline, () => {
    for (const side of [-1, 1]) shape(ctx, paint.food, () => ctx.roundRect(-0.6, side > 0 ? wide * 0.28 : -wide * 0.78, 1.2, wide * 0.5, wide * 0.25));
    stroke(ctx, paint.line, Math.max(paint.hair, 0.012), () => {
      const count = paint.fine ? 30 : 11;
      for (let i = 1; i < count; i++) {
        const x = (i / count) * 1.9 - 0.95;
        const inner = Math.abs(x) < 0.09 ? wide * 0.6 : wide * 0.16;
        for (const side of [-1, 1]) {
          ctx.moveTo(x, side * inner);
          ctx.lineTo(x * 0.97, side * wide);
        }
      }
    });
    stroke(ctx, paint.line, paint.pen, () => {
      ctx.moveTo(-0.92, 0);
      ctx.lineTo(-0.07, 0);
      ctx.moveTo(0.07, 0);
      ctx.lineTo(0.92, 0);
    });
    dots(ctx, paint.core, [[0, 0, 0.075]]);
  });
  stroke(ctx, paint.glint, paint.pen, () => {
    ctx.moveTo(-0.62, -wide * 0.62);
    ctx.quadraticCurveTo(-0.3, -wide * 0.95, 0.05, -wide * 0.98);
  });
};

const wheelDiatom: Creature = (ctx, paint, rand) => {
  const rays = 10 + Math.floor(rand() * 7);
  jelly(ctx, paint, () => ctx.arc(0, 0, 0.94, 0, TAU), () => {
    for (let i = 0; i < rays; i++) {
      const [a, b] = [(i / rays) * TAU, ((i + 0.5) / rays) * TAU];
      shape(ctx, i % 2 ? paint.food : paint.dense, () => {
        ctx.moveTo(Math.cos(a) * 0.3, Math.sin(a) * 0.3);
        ctx.arc(0, 0, 0.78, a, b + 0.02);
        ctx.arc(0, 0, 0.3, b, a, true);
      });
    }
    stroke(ctx, paint.line, Math.max(paint.hair, 0.014), () => {
      for (const r of [0.3, 0.78]) {
        ctx.moveTo(r, 0);
        ctx.arc(0, 0, r, 0, TAU);
      }
      const teeth = paint.fine ? 60 : 24;
      for (let i = 0; i < teeth; i++) {
        const a = (i / teeth) * TAU;
        ctx.moveTo(Math.cos(a) * 0.82, Math.sin(a) * 0.82);
        ctx.lineTo(Math.cos(a) * 0.94, Math.sin(a) * 0.94);
      }
    });
    if (paint.fine) {
      const list: [number, number, number][] = [];
      for (let ring = 0; ring < 4; ring++) for (let i = 0; i < rays * 2; i++) {
        const a = ((i + 0.5) / rays / 2) * TAU;
        list.push([Math.cos(a) * (0.4 + ring * 0.1), Math.sin(a) * (0.4 + ring * 0.1), 0.014 + ring * 0.004]);
      }
      dots(ctx, paint.line, list);
    }
    dots(ctx, paint.core, [[0, 0, 0.17]]);
    dots(ctx, paint.glint, [[-0.05, -0.05, 0.05]]);
  });
};

const triangleDiatom: Creature = (ctx, paint) => {
  const corner = (i: number, r: number): Dot => [Math.cos((i / 3) * TAU - Math.PI / 2) * r, Math.sin((i / 3) * TAU - Math.PI / 2) * r];
  const outline = (scale: number) => () => {
    const start = corner(0, 0.94 * scale);
    ctx.moveTo(...start);
    for (let i = 0; i < 3; i++) {
      const [mx, my] = corner(i + 0.5, 0.62 * scale);
      const [ax, ay] = corner(i + 0.12, 0.96 * scale);
      const [bx, by] = corner(i + 0.88, 0.96 * scale);
      const [ex, ey] = corner(i + 1, 0.94 * scale);
      ctx.quadraticCurveTo(ax, ay, mx * 0.9 + ax * 0.1, my * 0.9 + ay * 0.1);
      ctx.quadraticCurveTo(bx, by, ex, ey);
    }
  };
  jelly(ctx, paint, outline(1), () => {
    shape(ctx, paint.dense, outline(0.74));
    const list: [number, number, number][] = [];
    const step = paint.fine ? 0.13 : 0.24;
    for (let row = -7; row <= 7; row++) for (let col = -7; col <= 7; col++) {
      list.push([(col + (row & 1) * 0.5) * step, row * step * 0.87, step * 0.27]);
    }
    dots(ctx, paint.food, list);
  });
  dots(ctx, paint.core, [0, 1, 2].map((i) => [...corner(i, 0.72), 0.1] as const));
};

const starColony: Creature = (ctx, paint, rand) => {
  const arms = 7 + Math.floor(rand() * 3);
  for (let i = 0; i < arms; i++) {
    ctx.save();
    ctx.rotate((i / arms) * TAU + (rand() - 0.5) * 0.14);
    const rod = () => {
      ctx.moveTo(0.08, -0.05);
      ctx.quadraticCurveTo(0.2, -0.035, 0.84, -0.03);
      ctx.arc(0.89, 0, 0.065, -2.4, 2.4);
      ctx.lineTo(0.84, 0.03);
      ctx.quadraticCurveTo(0.2, 0.035, 0.08, 0.05);
      ctx.closePath();
    };
    shape(ctx, paint.dense, rod);
    dots(ctx, paint.food, [[0.3, 0, 0.034], [0.45, 0, 0.034], [0.6, 0, 0.034]]);
    stroke(ctx, paint.line, paint.pen, rod);
    ctx.restore();
  }
  dots(ctx, paint.core, [[0, 0, 0.09]]);
};

const waterBear: Creature = (ctx, paint, rand) => {
  const leg = (x: number, y: number, turn: number, size: number, fill: string) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    ctx.scale(size, size);
    stroke(ctx, paint.line, Math.max(paint.hair, 0.022), () => {
      for (const at of [-0.07, -0.025, 0.025, 0.07]) {
        ctx.moveTo(at, 0.3);
        ctx.quadraticCurveTo(at * 1.7, 0.38, at * 1.5 + 0.045, 0.43);
      }
    });
    const trace = () => {
      ctx.moveTo(-0.15, -0.08);
      ctx.quadraticCurveTo(-0.16, 0.2, -0.09, 0.32);
      ctx.quadraticCurveTo(0, 0.37, 0.09, 0.32);
      ctx.quadraticCurveTo(0.17, 0.16, 0.15, -0.08);
    };
    shape(ctx, fill, trace);
    stroke(ctx, paint.line, paint.pen, trace);
    ctx.restore();
  };
  const swing = rolls(rand, 4).map((roll) => (roll - 0.5) * 0.5);
  [-0.52, -0.16, 0.2, 0.5].forEach((x, i) => leg(x + 0.09, 0.14, swing[i] - 0.1, 0.86, paint.dense));
  const outline = points([[-0.93, 0.08], [-0.84, -0.2], [-0.6, -0.36], [-0.42, -0.36], [-0.2, -0.44], [0.02, -0.4], [0.24, -0.42], [0.42, -0.32], [0.62, -0.28], [0.8, -0.16], [0.95, -0.02], [0.93, 0.1], [0.74, 0.2], [0.5, 0.24], [0.2, 0.3], [-0.2, 0.31], [-0.6, 0.27], [-0.84, 0.22]]);
  jelly(ctx, paint, closed(ctx, outline), () => {
    shape(ctx, paint.dense, () => ctx.ellipse(-0.1, 0.24, 0.8, 0.2, 0, 0, TAU));
    shape(ctx, paint.food, () => {
      ctx.moveTo(0.5, -0.02);
      ctx.bezierCurveTo(0.2, -0.24, -0.35, -0.3, -0.7, -0.04);
      ctx.bezierCurveTo(-0.4, 0.14, 0.2, 0.14, 0.5, -0.02);
    });
    dots(ctx, paint.core, Array.from({ length: 11 }, () => [mix(-0.55, 0.3, rand()), mix(-0.14, 0.04, rand()), mix(0.02, 0.045, rand())] as const));
    stroke(ctx, paint.line, Math.max(paint.hair, 0.018), () => {
      for (const [x, y] of [[-0.42, -0.36], [0.02, -0.4], [0.42, -0.32]]) {
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + 0.08, -0.12, x + 0.01, 0.1);
      }
    });
  });
  stroke(ctx, paint.line, paint.pen, () => {
    ctx.moveTo(0.93, 0.1);
    ctx.quadraticCurveTo(0.86, 0.02, 0.95, -0.02);
  });
  dots(ctx, paint.spot, [[0.7, -0.06, 0.05]]);
  dots(ctx, paint.glint, [[0.715, -0.075, 0.016]]);
  [-0.6, -0.22, 0.14, 0.46].forEach((x, i) => leg(x, 0.2, -swing[i], 1, paint.body));
  stroke(ctx, paint.glint, paint.pen * 1.3, () => {
    ctx.moveTo(-0.34, -0.3);
    ctx.quadraticCurveTo(-0.2, -0.36, -0.08, -0.32);
  });
};

const wheelAnimal: Creature = (ctx, paint, rand) => {
  const sway = (rand() - 0.5) * 0.3;
  const outline = points([[-0.34, -0.5], [-0.2, -0.4], [0, -0.44], [0.2, -0.4], [0.34, -0.5], [0.3, -0.24], [0.36, 0.1], [0.24, 0.44], [0.1, 0.62], [0.08 + sway, 0.86], [-0.08 + sway, 0.86], [-0.1, 0.62], [-0.24, 0.44], [-0.36, 0.1], [-0.3, -0.24]]);
  stroke(ctx, paint.line, paint.pen, () => {
    for (const side of [-1, 1]) {
      ctx.moveTo(sway + side * 0.04, 0.84);
      ctx.lineTo(sway + side * 0.13, 0.98);
    }
  });
  jelly(ctx, paint, closed(ctx, outline), () => {
    shape(ctx, paint.food, () => ctx.ellipse(0, 0.2, 0.2, 0.28, 0, 0, TAU));
    dots(ctx, paint.dense, [[0.1, 0.12, 0.09], [-0.08, 0.3, 0.1]]);
    shape(ctx, paint.core, () => {
      ctx.arc(-0.07, -0.16, 0.09, 0, TAU);
      ctx.arc(0.07, -0.16, 0.09, 0, TAU);
    });
    stroke(ctx, paint.line, Math.max(paint.hair, 0.016), () => {
      for (const y of [0.5, 0.62, 0.74]) {
        ctx.moveTo(-0.3, y);
        ctx.quadraticCurveTo(0, y + 0.05, 0.3, y);
      }
    });
  });
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(side * 0.3, -0.58);
    ctx.rotate(side * 0.3);
    stroke(ctx, paint.line, Math.max(paint.hair, 0.02), () => {
      const hairs = paint.fine ? 22 : 11;
      for (let i = 0; i < hairs; i++) {
        const a = (i / hairs) * TAU;
        ctx.moveTo(Math.cos(a) * 0.27, Math.sin(a) * 0.1);
        ctx.lineTo(Math.cos(a + 0.24) * 0.38, Math.sin(a + 0.24) * 0.19 - 0.04);
      }
    });
    shape(ctx, paint.dense, () => ctx.ellipse(0, 0, 0.28, 0.11, 0, 0, TAU));
    stroke(ctx, paint.line, paint.pen, () => ctx.ellipse(0, 0, 0.28, 0.11, 0, 0, TAU));
    ctx.restore();
  }
  dots(ctx, paint.spot, [[-0.06, -0.33, 0.04], [0.06, -0.33, 0.04]]);
};

const trumpetAnimal: Creature = (ctx, paint, rand) => {
  const bend = (rand() - 0.5) * 0.5;
  const outline = () => {
    ctx.moveTo(-0.52, -0.66);
    ctx.bezierCurveTo(-0.36, -0.2, -0.16 + bend, 0.1, -0.05 + bend * 0.6, 0.94);
    ctx.lineTo(0.05 + bend * 0.6, 0.94);
    ctx.bezierCurveTo(0.14 + bend, 0.1, 0.36, -0.2, 0.52, -0.66);
    ctx.quadraticCurveTo(0, -0.5, -0.52, -0.66);
  };
  stroke(ctx, paint.line, Math.max(paint.hair, 0.018), () => {
    const hairs = paint.fine ? 34 : 14;
    for (let i = 0; i < hairs; i++) {
      const a = (i / hairs) * TAU;
      ctx.moveTo(Math.cos(a) * 0.5, -0.68 + Math.sin(a) * 0.13);
      ctx.lineTo(Math.cos(a + 0.12) * 0.63, -0.72 + Math.sin(a + 0.12) * 0.24);
    }
  });
  jelly(ctx, paint, outline, () => {
    stroke(ctx, paint.dense, 0.035, () => {
      for (const x of [-0.34, -0.17, 0, 0.17, 0.34]) {
        ctx.moveTo(x, -0.62);
        ctx.quadraticCurveTo(x * 0.5 + bend * 0.7, 0, bend * 0.6, 0.9);
      }
    });
    dots(ctx, paint.core, Array.from({ length: 6 }, (_, i) => [0.13 - i * 0.012 + bend * (i / 6) * 0.9, -0.4 + i * 0.13, 0.055] as const));
    dots(ctx, paint.food, Array.from({ length: 6 }, () => [mix(-0.26, 0.1, rand()), mix(-0.5, -0.1, rand()), 0.045] as const));
  });
  shape(ctx, paint.dense, () => ctx.ellipse(0, -0.68, 0.52, 0.14, 0, 0, TAU));
  stroke(ctx, paint.line, paint.pen, () => ctx.ellipse(0, -0.68, 0.52, 0.14, 0, 0, TAU));
  stroke(ctx, paint.line, Math.max(paint.hair, 0.02), () => ctx.ellipse(0.12, -0.67, 0.18, 0.05, 0, 0.4, TAU));
};

const bellAnimals: Creature = (ctx, paint, rand) => {
  const heads = 4;
  for (let i = 0; i < heads; i++) {
    const [turnRoll, lengthRoll] = rolls(rand, 2);
    const turn = mix(-0.95, 0.95, i / (heads - 1)) + (turnRoll - 0.5) * 0.2;
    const length = 1.02 + lengthRoll * 0.36;
    ctx.save();
    ctx.translate(0, 0.86);
    ctx.rotate(turn);
    stroke(ctx, paint.line, Math.max(paint.hair, 0.026), () => {
      ctx.moveTo(0, 0);
      const turns = 9;
      for (let k = 1; k <= turns; k++) {
        const y = (-length * k) / turns;
        ctx.quadraticCurveTo((k % 2 ? 1 : -1) * 0.13, y + length / turns / 2, 0, y);
      }
    });
    ctx.translate(0, -length);
    ctx.scale(0.72, 0.72);
    const bell = () => {
      ctx.moveTo(-0.32, -0.42);
      ctx.bezierCurveTo(-0.24, -0.2, -0.36, 0.0, 0, 0.04);
      ctx.bezierCurveTo(0.36, 0, 0.24, -0.2, 0.32, -0.42);
      ctx.quadraticCurveTo(0, -0.32, -0.32, -0.42);
    };
    stroke(ctx, paint.line, Math.max(paint.hair, 0.022), () => {
      for (let k = 0; k <= 8; k++) {
        const x = -0.3 + k * 0.075;
        ctx.moveTo(x, -0.44);
        ctx.lineTo(x * 1.25, -0.6);
      }
    });
    jelly(ctx, paint, bell, () => {
      shape(ctx, paint.core, () => ctx.ellipse(0.02, -0.16, 0.15, 0.055, 0.5, 0, TAU));
      dots(ctx, paint.food, [[-0.13, -0.24, 0.045], [0.15, -0.26, 0.04]]);
    });
    shape(ctx, paint.dense, () => ctx.ellipse(0, -0.43, 0.33, 0.075, 0, 0, TAU));
    stroke(ctx, paint.line, paint.pen, () => ctx.ellipse(0, -0.43, 0.33, 0.075, 0, 0, TAU));
    ctx.restore();
  }
};

const amoeba: Creature = (ctx, paint, rand) => {
  const lobes = 7;
  const spin = rand() * TAU;
  const outline: Point[] = [];
  for (let i = 0; i < lobes; i++) {
    const [longRoll, offRoll] = rolls(rand, 2);
    const long = 0.66 + longRoll * 0.32;
    for (const [at, r] of [[0, 0.42], [0.36, long * 0.86], [0.5, long], [0.64, long * 0.86]]) {
      const a = spin + ((i + at + (offRoll - 0.5) * 0.24) / lobes) * TAU;
      outline.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
    }
  }
  jelly(ctx, paint, closed(ctx, outline), () => {
    dots(ctx, paint.dense, [[0, 0, 0.5]]);
    dots(ctx, paint.food, Array.from({ length: paint.fine ? 26 : 9 }, () => {
      const [a, d, r] = rolls(rand, 3);
      return [Math.cos(a * TAU) * d * 0.6, Math.sin(a * TAU) * d * 0.6, mix(0.018, 0.05, r)] as const;
    }));
  });
  dots(ctx, paint.core, [[0.1, -0.06, 0.17]]);
  dots(ctx, paint.spot, [[0.13, -0.08, 0.06]]);
  dots(ctx, paint.glint, [[-0.2, 0.16, 0.1]]);
};

const greenSpindle: Creature = (ctx, paint, rand) => {
  const wave = (rand() - 0.5) * 0.24;
  stroke(ctx, paint.line, Math.max(paint.hair, 0.024), () => {
    ctx.moveTo(0.58, 0);
    ctx.bezierCurveTo(0.72, -0.24, 0.8, 0.22, 0.98, -0.06);
  });
  const outline = points([[-0.98, wave], [-0.6, -0.1], [-0.2, -0.22 + wave * 0.4], [0.3, -0.22], [0.6, -0.08], [0.58, 0.07], [0.3, 0.2], [-0.2, 0.22 + wave * 0.4], [-0.6, 0.11]]);
  jelly(ctx, paint, closed(ctx, outline), () => {
    for (let i = 0; i < 7; i++) {
      shape(ctx, paint.core, () => ctx.ellipse(-0.56 + i * 0.16, (i % 2 ? 0.07 : -0.07) + wave * 0.3, 0.095, 0.055, 0.6, 0, TAU));
    }
    dots(ctx, paint.glint, [[-0.08, 0.02, 0.06]]);
  });
  dots(ctx, paint.spot, [[0.46, -0.05, 0.06]]);
};

const waterFlea: Creature = (ctx, paint, rand) => {
  const [lift, dip] = rolls(rand, 2);
  const outline = points([[0.5, -0.62], [0.72, -0.46], [0.66, -0.2], [0.52, -0.1], [0.42, 0.18], [0.2, 0.5], [-0.12, 0.66], [-0.44, 0.52], [-0.6, 0.16], [-0.5, -0.24], [-0.2, -0.52], [0.18, -0.68]]);
  stroke(ctx, paint.line, paint.pen * 1.3, () => {
    ctx.moveTo(-0.28, 0.58);
    ctx.quadraticCurveTo(-0.44, 0.78, -0.62, 0.94);
  });
  jelly(ctx, paint, closed(ctx, outline), () => {
    dots(ctx, paint.dense, [[-0.2, 0.06, 0.4]]);
    stroke(ctx, paint.food, 0.12, () => {
      ctx.moveTo(0.52, -0.38);
      ctx.bezierCurveTo(0.1, -0.5, 0.12, 0.1, 0.02, 0.44);
    });
    if (paint.fine) {
      stroke(ctx, paint.line, paint.hair, () => {
        for (let i = -6; i <= 6; i++) {
          ctx.moveTo(-0.7 + i * 0.13, 0.7);
          ctx.lineTo(0.1 + i * 0.13, -0.7);
        }
      });
    }
  });
  dots(ctx, paint.core, [[-0.3, -0.06, 0.12], [-0.36, 0.17, 0.12], [-0.2, 0.33, 0.11], [-0.14, 0.09, 0.11]]);
  stroke(ctx, paint.line, Math.max(paint.hair, 0.03), () => {
    for (let i = 0; i < 4; i++) {
      ctx.moveTo(0.38 - i * 0.06, 0.02 + i * 0.12);
      ctx.quadraticCurveTo(0.6 - i * 0.05, 0.1 + i * 0.13, 0.54 - i * 0.07, 0.26 + i * 0.13);
    }
  });
  for (const [turn, size] of [[-0.75 - lift * 0.35, 1], [-0.2 + dip * 0.3, 0.86]]) {
    ctx.save();
    ctx.translate(0.3, -0.42);
    ctx.rotate(turn);
    ctx.scale(size, size);
    stroke(ctx, paint.line, 0.06, () => {
      ctx.moveTo(0, 0);
      ctx.lineTo(0.24, -0.06);
    });
    for (const side of [-1, 1]) {
      stroke(ctx, paint.line, Math.max(paint.hair, 0.034), () => {
        ctx.moveTo(0.24, -0.06);
        ctx.quadraticCurveTo(0.4, side * 0.07 - 0.06, 0.52, side * 0.13 - 0.06);
      });
      stroke(ctx, paint.line, Math.max(paint.hair, 0.014), () => {
        for (const at of [0.38, 0.45, 0.52]) {
          ctx.moveTo(at, side * (at - 0.24) * 0.46 - 0.06);
          ctx.lineTo(at + 0.2, side * (at - 0.24) * 1.1 - 0.1);
        }
      });
    }
    ctx.restore();
  }
  dots(ctx, paint.spot, [[0.52, -0.43, 0.11]]);
  dots(ctx, paint.glint, [[0.55, -0.47, 0.035]]);
};

const oneEyedSwimmer: Creature = (ctx, paint, rand) => {
  const sway = (rand() - 0.5) * 0.2;
  stroke(ctx, paint.line, Math.max(paint.hair, 0.03), () => {
    for (const side of [-1, 1]) {
      ctx.moveTo(0.52, side * 0.12);
      ctx.bezierCurveTo(0.7, side * 0.5, 0.36, side * 0.86, -0.06, side * 0.92);
      ctx.moveTo(-0.62, side * 0.03);
      ctx.lineTo(-0.98, side * 0.16 + sway);
      ctx.moveTo(-0.62, side * 0.03);
      ctx.lineTo(-0.94, side * 0.3 + sway);
      ctx.moveTo(0.5, side * 0.1);
      ctx.quadraticCurveTo(0.76, side * 0.2, 0.9, side * 0.38);
    }
    if (paint.fine) for (const side of [-1, 1]) for (let i = 0; i < 6; i++) {
      const t = 0.3 + i * 0.12;
      const x = 0.52 * (1 - t) ** 2 + 1.16 * t * (1 - t) - 0.06 * t * t;
      const y = side * (0.12 * (1 - t) ** 2 + 1.4 * t * (1 - t) + 0.92 * t * t);
      ctx.moveTo(x, y);
      ctx.lineTo(x + 0.1, y + side * 0.09);
    }
  });
  for (const side of [-1, 1]) {
    const sac = () => ctx.ellipse(-0.44, side * 0.3, 0.24, 0.13, side * -0.4, 0, TAU);
    shape(ctx, paint.dense, sac);
    dots(ctx, paint.core, [[-0.54, side * 0.35, 0.062], [-0.42, side * 0.25, 0.062], [-0.36, side * 0.34, 0.062], [-0.5, side * 0.22, 0.05], [-0.28, side * 0.24, 0.055]]);
    stroke(ctx, paint.line, Math.max(paint.hair, 0.02), sac);
  }
  const outline = points([[0.68, 0], [0.56, -0.18], [0.26, -0.27], [-0.02, -0.21], [-0.16, -0.11], [-0.64, -0.055], [-0.68, 0], [-0.64, 0.055], [-0.16, 0.11], [-0.02, 0.21], [0.26, 0.27], [0.56, 0.18]]);
  jelly(ctx, paint, closed(ctx, outline), () => {
    shape(ctx, paint.food, () => ctx.ellipse(0.16, 0, 0.36, 0.09, 0, 0, TAU));
    stroke(ctx, paint.line, Math.max(paint.hair, 0.018), () => {
      for (const x of [0.36, 0.2, 0.05, -0.1, -0.24, -0.38, -0.52]) {
        ctx.moveTo(x, -0.28);
        ctx.quadraticCurveTo(x - 0.05, 0, x, 0.28);
      }
    });
  });
  dots(ctx, paint.spot, [[0.55, 0, 0.065]]);
};

const notchedDisc: Creature = (ctx, paint) => {
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.scale(1, side);
    const half = () => {
      ctx.moveTo(-0.1, -0.03);
      const lobes = 5;
      for (let i = 0; i < lobes; i++) {
        const a = Math.PI * (1.03 + (i / lobes) * 0.94);
        const b = Math.PI * (1.03 + ((i + 1) / lobes) * 0.94);
        const middle = (a + b) / 2;
        const at = (angle: number, r: number): Dot => [Math.cos(angle) * r, Math.sin(angle) * r];
        ctx.lineTo(...at(a + 0.05, 0.93));
        ctx.quadraticCurveTo(...at(middle - 0.05, 1.03), ...at(middle - 0.03, 0.9));
        ctx.lineTo(...at(middle, 0.78));
        ctx.lineTo(...at(middle + 0.03, 0.9));
        ctx.quadraticCurveTo(...at(middle + 0.05, 1.03), ...at(b - 0.05, 0.93));
        ctx.lineTo(...at(b, i === lobes - 1 ? 0.9 : 0.5));
      }
      ctx.lineTo(0.1, -0.03);
      ctx.closePath();
    };
    jelly(ctx, paint, half, () => {
      shape(ctx, paint.core, () => ctx.arc(0, 0, 0.62, Math.PI, TAU));
      stroke(ctx, paint.core, 0.12, () => {
        for (let i = 0; i < 10; i++) {
          const a = Math.PI * (1.03 + ((i + 0.5) / 10) * 0.94);
          ctx.moveTo(0, 0);
          ctx.lineTo(Math.cos(a) * 0.82, Math.sin(a) * 0.82);
        }
      });
      dots(ctx, paint.food, [[-0.34, -0.2, 0.06], [0, -0.3, 0.06], [0.34, -0.2, 0.06], [-0.17, -0.48, 0.05], [0.2, -0.47, 0.05]]);
    });
    ctx.restore();
  }
  dots(ctx, paint.glint, [[0, 0, 0.1]]);
};

const greenCrescent: Creature = (ctx, paint) => {
  const outline = () => {
    ctx.moveTo(-0.96, 0.3);
    ctx.bezierCurveTo(-0.6, -0.5, 0.6, -0.5, 0.96, 0.3);
    ctx.bezierCurveTo(0.5, -0.06, -0.5, -0.06, -0.96, 0.3);
  };
  jelly(ctx, paint, outline, () => {
    stroke(ctx, paint.core, 0.15, () => {
      for (const side of [-1, 1]) {
        ctx.moveTo(side * 0.08, -0.18);
        ctx.quadraticCurveTo(side * 0.5, -0.17, side * 0.8, 0.14);
      }
    });
    dots(ctx, paint.food, [-0.6, -0.42, -0.24, 0.24, 0.42, 0.6].map((x) => [x, -0.18 + x * x * 0.42, 0.034] as const));
    dots(ctx, paint.spot, [[-0.88, 0.2, 0.03], [0.88, 0.2, 0.03]]);
  });
};

const armedPolyp: Creature = (ctx, paint, rand) => {
  const arms = 6;
  for (let i = 0; i < arms; i++) {
    const [bendRoll, longRoll] = rolls(rand, 2);
    const a = -Math.PI / 2 + ((i / (arms - 1)) * 2 - 1) * 1.25;
    const long = 0.62 + longRoll * 0.24;
    const [x, y] = [Math.cos(a) * long, -0.16 + Math.sin(a) * long];
    const bend = (bendRoll - 0.5) * 0.7;
    const path = () => {
      ctx.moveTo(Math.cos(a) * 0.1, -0.12 + Math.sin(a) * 0.1);
      ctx.bezierCurveTo(Math.cos(a) * 0.4 - Math.sin(a) * bend, -0.16 + Math.sin(a) * 0.4 + Math.cos(a) * bend, x + Math.sin(a) * bend * 0.6, y - Math.cos(a) * bend * 0.6, x, y);
    };
    stroke(ctx, paint.line, 0.085 + paint.pen * 1.5, path);
    stroke(ctx, paint.food, 0.085, path);
  }
  const outline = points([[-0.17, -0.2], [0, -0.28], [0.17, -0.2], [0.14, 0.2], [0.11, 0.6], [0.2, 0.92], [0, 0.98], [-0.2, 0.92], [-0.11, 0.6], [-0.14, 0.2]]);
  jelly(ctx, paint, closed(ctx, outline), () => {
    stroke(ctx, paint.food, 0.1, () => {
      ctx.moveTo(0, -0.1);
      ctx.lineTo(0, 0.8);
    });
    dots(ctx, paint.core, [[0, 0.06, 0.05], [0.01, 0.26, 0.05], [-0.01, 0.46, 0.045]]);
  });
  dots(ctx, paint.spot, [[0, -0.2, 0.05]]);
};

const HEROES: readonly Creature[] = [waterBear, waterFlea, ballColony, slipperAnimal, trumpetAnimal, wheelAnimal, oneEyedSwimmer, bellAnimals];
const GUESTS: readonly Creature[] = [
  wheelDiatom,
  slipperAnimal,
  notchedDisc,
  boatDiatom,
  wheelAnimal,
  amoeba,
  starColony,
  ballColony,
  greenCrescent,
  armedPolyp,
  triangleDiatom,
  greenSpindle,
];
const SMALL: readonly Creature[] = [boatDiatom, greenSpindle, wheelDiatom, greenCrescent, triangleDiatom, starColony, notchedDisc];
/** Plants are green where the palette allows it, glass shells are golden, animals clear. */
const HUES = new Map<Creature, number>([
  [ballColony, 130],
  [notchedDisc, 130],
  [greenCrescent, 110],
  [greenSpindle, 130],
  [armedPolyp, 130],
  [boatDiatom, 42],
  [wheelDiatom, 42],
  [triangleDiatom, 35],
  [starColony, 42],
]);

interface Field {
  light: string;
  edge: string;
  dark: boolean;
}

// scheme-mode: semantic — bg around the eyepieces, clear bodies tinted with the foreground colours
export const pondLifeMicroscope: PatternGenerator = {
  name: 'pond-life-microscope',
  displayName: 'Pond Life Microscope',
  description:
    'A drop of pond water in the round field of a microscope: slipper animals, a water bear, water fleas, green ball colonies, glassy diatoms and hair algae. Microbes, plankton, biology, science.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const creatureSize = getParam(options, paramDefs, 'creatureSize');
    const crowding = getParam(options, paramDefs, 'crowding');
    const clarity = getParam(options, paramDefs, 'clarity');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.min(width, height) / granularity;

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = lerpColor(byLight[0], '#ffffff', 0.35);
    const ink = byLight[byLight.length - 1];
    const bright = withoutColor(withoutColor(fgColors, ink), byLight[0]);
    const night = contrastRatio(bg, '#000000') < 4;
    const rim = lerpColor(ink, '#000000', night ? 0.35 : 0.2);

    const fieldLook = (roll: number, tint: string): Field => {
      const dark = night ? roll < 0.72 : roll < 0.22;
      return dark
        ? { dark, light: lerpColor(ink, tint, 0.3), edge: lerpColor(ink, tint, 0.1) }
        : { dark, light: lerpColor(pale, tint, 0.06), edge: lerpColor(pale, tint, 0.34) };
    };

    const paintFor = (field: Field, color: string, second: string, r: number): Paint => {
      const ground = field.light;
      const px = r * unit;
      const strong = contrastingColor(ground, [color, lerpColor(color, field.dark ? pale : ink, 0.4), field.dark ? pale : ink], 2.1);
      const veil = mix(0.5, 1, clarity);
      const line = lerpColor(strong, field.dark ? pale : ink, field.dark ? 0.42 : 0.5);
      return {
        body: withAlpha(lerpColor(strong, pale, field.dark ? 0.1 : 0.35), field.dark ? 0.32 : 0.42),
        dense: withAlpha(strong, 0.3),
        line: withAlpha(line, mix(0.55, 1, clarity)),
        core: withAlpha(strong, 0.92 * veil),
        food: withAlpha(contrastingColor(ground, [second, strong], 1.5), 0.72 * veil),
        spot: contrastingColor(ground, [nearestHue(bright, 8), field.dark ? pale : ink], 2),
        glint: withAlpha(pale, 0.85),
        pen: Math.max(1.1 / px, 0.026),
        hair: Math.max(0.75 / px, 0.011),
        fine: px > 30,
        simple: px < 16,
      };
    };

    // One large field always lies near the middle, the others fill the plane around it.
    const first = forkRand(rand);
    const [firstX, firstY, firstR] = rolls(first, 3);
    const main = { x: (firstX - 0.5) * 0.9, y: (firstY - 0.5) * 0.26, r: mix(0.49, 0.56, firstR) };
    const gap = 0.022;
    const others = tossLayout(rand, {
      width,
      height,
      granularity,
      gap,
      tiers: [
        { radius: 0.46, jitter: 0.15 },
        { radius: 0.19, jitter: 0.25 },
        { radius: 0.1, jitter: 0.2 },
        { radius: 0.05, jitter: 0.25 },
      ],
      accept: (x, y, r) => Math.hypot((x - width / 2) / unit - main.x, (y - height / 2) / unit - main.y) > r / unit + main.r + gap,
    });
    const fields = [
      { x: width / 2 + main.x * unit, y: height / 2 + main.y * unit, r: main.r * unit, tier: 0, rand: first },
      ...others,
    ];
    // Where fields get small, their creatures are fewer and larger.
    const small = Math.max(0, Math.min(1, (330 - unit) / 180));
    const swell = 1 + small * 0.55;

    for (const item of fields) {
      const { tier, rand: random } = item;
      const R = item.r / unit;
      const [lookRoll, tintRoll, strandRoll] = rolls(random, 3);
      const tint = pick([nearestHue(bright, 130), nearestHue(bright, 200), nearestHue(bright, 45), nearestHue(bright, 285)], tintRoll);
      const field = fieldLook(lookRoll, tint);
      const seed = Math.floor(random() * 4294967296);
      const edge = tier === 0 ? 0.045 : R * 0.13;
      const inner = R - edge;
      ctx.save();
      ctx.translate(item.x, item.y);
      ctx.scale(unit, unit);

      // The dark rim of the eyepiece.
      ctx.fillStyle = rim;
      ctx.beginPath();
      ctx.arc(0, 0, R, 0, TAU);
      ctx.fill();
      stroke(ctx, lerpColor(rim, pale, night ? 0.35 : 0.24), Math.max(1.2 / unit, edge * 0.12), () => ctx.arc(0, 0, R - edge * 0.3, 0, TAU));
      ctx.beginPath();
      ctx.arc(0, 0, inner, 0, TAU);
      ctx.clip();
      const glow = ctx.createRadialGradient(-inner * 0.15, -inner * 0.18, inner * 0.1, 0, 0, inner);
      glow.addColorStop(0, field.light);
      glow.addColorStop(0.72, lerpColor(field.light, field.edge, 0.6));
      glow.addColorStop(0.93, field.edge);
      glow.addColorStop(1, lerpColor(field.edge, rim, 0.75));
      ctx.fillStyle = glow;
      ctx.fillRect(-inner, -inner, inner * 2, inner * 2);

      const own = createRandom(seed);
      const place = (creature: Creature, x: number, y: number, r: number, turn: number, blur: number, stream: number) => {
        const colorRoll = createRandom(stream);
        const hue = HUES.get(creature);
        // Blurred red spots would look like wounds, so what is out of focus stays green, blue or yellow.
        const color = blur > 0 ? pick([130, 200, 45].map((own) => nearestHue(bright, own)), colorRoll()) : hue === undefined ? pick(bright, colorRoll()) : nearestHue(bright, hue);
        const paint = paintFor(field, color, pick(bright, colorRoll()), r);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(turn);
        ctx.scale(r, r);
        if (blur > 0) {
          // Many faint copies side by side look like a body out of focus.
          const clear = withAlpha(color, 0);
          const soft = { ...paint, fine: false, simple: true, line: clear, glint: clear, body: withAlpha(color, 0.8), dense: withAlpha(color, 0.8) };
          const copies = small > 0.3 ? 5 : 14;
          for (let i = 0; i < copies; i++) {
            ctx.save();
            ctx.globalAlpha = 0.55 / copies;
            ctx.translate(Math.cos(i * 2.4) * blur * Math.sqrt(i / copies), Math.sin(i * 2.4) * blur * Math.sqrt(i / copies));
            creature(ctx, soft, createRandom(stream + 1));
            ctx.restore();
          }
        } else {
          creature(ctx, paint, createRandom(stream + 1));
        }
        ctx.restore();
      };

      // Out of focus, behind everything.
      const speck = R * unit < 45;
      const haze = speck ? 0 : tier === 0 ? 9 : tier === 1 ? 2 : 0;
      for (let i = 0; i < haze; i++) {
        const [a, d, size, turn, kind, stream] = rolls(own, 6);
        if (i / haze > (0.4 + crowding * 0.6) * (1 - small * 0.6)) continue;
        const r = R * mix(0.13, 0.26, size);
        const reach = Math.sqrt(d) * inner;
        place(pick(GUESTS, kind), Math.cos(a * TAU) * reach, Math.sin(a * TAU) * reach, r, turn * TAU, mix(0.26, 0.12, clarity), Math.floor(stream * 1e9));
      }

      // Hair algae cross the whole field.
      const strands = tier === 0 ? (small > 0.5 ? 2 : 3) : tier === 1 && strandRoll < 0.35 ? 1 : 0;
      const algae = paintFor(field, nearestHue(bright, 130), nearestHue(bright, 100), 0.1);
      const tilt = own() * TAU;
      const blocks: { x: number; y: number; r: number }[] = [];
      for (let i = 0; i < 3; i++) {
        const [off, bend, thick, shift] = rolls(own, 4);
        if (i >= strands) continue;
        const w = (tier === 0 ? 0.03 : 0.022) * mix(0.85, 1.25, thick) * mix(0.9, 1.15, creatureSize - 0.75);
        const side = (tier === 0 ? [0.5, 0.66, -0.72][i] : 0.5) * inner + (off - 0.5) * inner * 0.16;
        const turn = tilt + (i === 2 ? 0.5 : i * 0.14);
        const swing = (bend - 0.5) * inner * 0.7;
        const spine = (t: number): Dot => [t * inner * 1.05, side + swing * (1 - t * t) + Math.sin(t * 3 + shift * 6) * inner * 0.06];
        ctx.save();
        ctx.rotate(turn);
        const rail = (offset: number, from = -1) => {
          for (let k = 0; k <= 24; k++) {
            const [x, y] = spine(from + (k / 24) * (1 - from));
            if (k === 0) ctx.moveTo(x, y + offset);
            else ctx.lineTo(x, y + offset);
          }
        };
        stroke(ctx, algae.body, w * 2, () => rail(0));
        const turns = Math.round((inner * 2.1) / (w * 3.2));
        stroke(ctx, algae.core, w * 0.42, () => {
          for (let k = 0; k <= turns * 8; k++) {
            const [x, y] = spine((k / (turns * 8)) * 2 - 1);
            const wave = Math.sin((k / 8) * TAU + shift * 5) * w * 0.68;
            if (k === 0) ctx.moveTo(x, y + wave);
            else ctx.lineTo(x, y + wave);
          }
        });
        stroke(ctx, algae.line, Math.max(1 / unit, w * 0.12), () => {
          rail(-w);
          rail(w);
          for (let k = 1; k < turns / 2; k++) {
            const [x, y] = spine((k / (turns / 2)) * 2 - 1);
            ctx.moveTo(x, y - w);
            ctx.lineTo(x, y + w);
          }
        });
        const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
        for (let k = 0; k <= 16; k++) {
          const [x, y] = spine(k / 8 - 1);
          blocks.push({ x: x * cos - y * sin, y: x * sin + y * cos, r: w * 1.1 });
        }
        ctx.restore();
      }

      // Creatures in focus, largest first.
      const taken = [...blocks];
      const bag = Math.floor(own() * 97);
      const tiers = [
        { list: HEROES, r: 0.185, tries: 26, most: 3, spare: 0.74 },
        { list: GUESTS, r: 0.098, tries: 90, most: 15, spare: 0.72 },
        { list: SMALL, r: 0.043, tries: 130, most: 30, spare: 0.8 },
      ];
      const solo = tier === 1 ? [{ list: tierTwoList(bag), r: inner * 0.56, tries: 8, most: 1, spare: 0.55 }, { ...tiers[2], r: 0.036, tries: 40, most: 6 }] : [{ list: SMALL, r: inner * 0.72, tries: 1, most: 1, spare: 0.2 }];
      (tier === 0 ? tiers : solo).forEach((group, g) => {
        let count = 0;
        const most = g === 0 ? Math.max(1, Math.round(group.most * mix(0.5, 1, crowding))) : Math.round(group.most * crowding);
        for (let i = 0; i < group.tries; i++) {
          const [a, d, size, turn, stream] = rolls(own, 5);
          const r = group.r * mix(0.86, 1.16, size) * (tier === 0 ? creatureSize * (g === 0 ? 1 + small * 0.25 : swell) : mix(0.85, 1.1, (creatureSize - 0.75) / 0.6));
          const reach = Math.sqrt(d) * Math.max(0, inner - r * (g === 0 ? 0.92 : 0.7)) * (tier === 0 ? 1 : g === 0 ? 0.25 : 1);
          const [x, y] = [Math.cos(a * TAU) * reach, Math.sin(a * TAU) * reach];
          if (count >= Math.round(most * (1 - small * 0.45)) || (r * unit < 7 && tier < 2 && g > 0)) continue;
          if (taken.some((one) => Math.hypot(one.x - x, one.y - y) < one.r + r * group.spare)) continue;
          taken.push({ x, y, r: r * group.spare });
          const creature = group.list[(bag + count * 5 + g * 3) % group.list.length];
          const upright = creature === waterBear || creature === trumpetAnimal || creature === bellAnimals;
          place(creature, x, y, r, upright ? (turn - 0.5) * 1.5 : turn * TAU, 0, Math.floor(stream * 1e9));
          count++;
        }
      });

      // One soft shape in front of the plane of focus, then air bubbles and grains.
      if (tier === 0) {
        const [a, size, turn, kind, stream] = rolls(own, 5);
        place(pick(GUESTS, kind), Math.cos(a * TAU) * inner * 0.86, Math.sin(a * TAU) * inner * 0.86, 0.2 * mix(0.8, 1.2, size), turn * TAU, mix(0.3, 0.16, clarity), Math.floor(stream * 1e9));
      }
      const grain: [number, number, number][] = [];
      for (let i = 0; i < 70; i++) {
        const [a, d, size] = rolls(own, 3);
        const r = mix(0.0022, 0.0062, size * size);
        const reach = Math.sqrt(d) * inner * 0.96;
        const [x, y] = [Math.cos(a * TAU) * reach, Math.sin(a * TAU) * reach];
        if (speck || i > 70 * crowding * (tier === 0 ? 1 : 0.4) * (1 - small * 0.7) || r * unit < 0.7 || taken.some((one) => Math.hypot(one.x - x, one.y - y) < one.r + 0.006)) continue;
        grain.push([x, y, r]);
      }
      dots(ctx, withAlpha(field.dark ? pale : ink, 0.45), grain);
      // The rim throws a shadow on the glass.
      stroke(ctx, withAlpha(rim, 0.28), edge * 0.8, () => ctx.arc(edge * 0.2, edge * 0.24, inner, 0, TAU));
      ctx.restore();
    }
  },
};

/** A small field shows one animal, and never the same one twice in a row. */
function tierTwoList(bag: number): readonly Creature[] {
  const list = [...HEROES, ...GUESTS.slice(0, 7)];
  return [list[bag % list.length]];
}
