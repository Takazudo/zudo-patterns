import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'patchSize', label: 'Patch Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'patches', label: 'Patches and Pins', min: 0.45, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'fading', label: 'Fading (raw to worn)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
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
const mirrored = (right: Knots): Knots => [
  ...right,
  ...right.filter(([x]) => x !== 0).reverse().map(([x, y, sharp]): Knot => (sharp ? [-x, y, 1] : [-x, y])),
];
const ringKnots = (rx: number, ry = rx, count = 10): Knots =>
  Array.from({ length: count }, (_, i): Knot => [Math.sin((i / count) * TAU) * rx, -Math.cos((i / count) * TAU) * ry]);

/** Evenly spread points on a closed curve with the direction there. */
function along(knots: Knots, spacing: number): { x: number; y: number; turn: number }[] {
  const count = knots.length;
  const dense: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    const [p0, p1, p2, p3] = [-1, 0, 1, 2].map((d) => knots[(i + d + count) % count]);
    const m1 = p1[2] ? [p2[0] - p1[0], p2[1] - p1[1]] : [(p2[0] - p0[0]) / 2, (p2[1] - p0[1]) / 2];
    const m2 = p2[2] ? [p2[0] - p1[0], p2[1] - p1[1]] : [(p3[0] - p1[0]) / 2, (p3[1] - p1[1]) / 2];
    for (let s = 0; s < 12; s++) {
      const t = s / 12;
      const [a, b, c, d] = [2 * t ** 3 - 3 * t * t + 1, t ** 3 - 2 * t * t + t, -2 * t ** 3 + 3 * t * t, t ** 3 - t * t];
      dense.push([a * p1[0] + b * m1[0] + c * p2[0] + d * m2[0], a * p1[1] + b * m1[1] + c * p2[1] + d * m2[1]]);
    }
  }
  const lengths = dense.map(([x, y], i) => Math.hypot(dense[(i + 1) % dense.length][0] - x, dense[(i + 1) % dense.length][1] - y));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  const step = total / Math.max(6, Math.round(total / spacing));
  const result: { x: number; y: number; turn: number }[] = [];
  let next = 0;
  let walked = 0;
  for (let i = 0; i < dense.length; i++) {
    const [a, b] = [dense[i], dense[(i + 1) % dense.length]];
    while (next < walked + lengths[i] && next < total - step * 0.5) {
      const t = (next - walked) / lengths[i];
      result.push({ x: mix(a[0], b[0], t), y: mix(a[1], b[1], t), turn: Math.atan2(b[1] - a[1], b[0] - a[0]) });
      next += step;
    }
    walked += lengths[i];
  }
  return result;
}

/** Colours of one patch. One length unit is the patch's radius. */
interface Art {
  ctx: Ctx;
  px: number;
  ground: Tone;
  /** Colours that show on the ground, all different where the palette allows it. */
  a: Tone;
  b: Tone;
  c: Tone;
  green: Tone;
  /** Darkest and palest line colours. */
  dark: string;
  light: string;
}

/** A sewn area: flat colour with threads running across it. */
function sewn({ ctx, px }: Art, knots: Knots, tone: Tone, angle = 0.6, edge = true) {
  const outline = () => spline(ctx, knots);
  paint(ctx, tone.mid, outline);
  if (px > 34) {
    const [xs, ys] = [knots.map(([x]) => x), knots.map(([, y]) => y)];
    const [cx, cy] = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    const reach = Math.hypot(Math.max(...xs) - cx, Math.max(...ys) - cy) * 1.1;
    const gauge = Math.max(0.034, 2.6 / px);
    clipped(ctx, outline, () => {
      ctx.translate(cx, cy);
      ctx.rotate(angle);
      ctx.globalAlpha = 0.34;
      stroke(ctx, tone.deep, gauge * 0.32, () => {
        for (let i = -Math.ceil(reach / gauge); i * gauge < reach; i++) {
          ctx.moveTo(i * gauge, -reach);
          ctx.lineTo(i * gauge, reach);
        }
      });
    });
  }
  if (edge) stroke(ctx, tone.deep, Math.max(0.018, 0.8 / px), outline);
}

const line = (art: Art, color: string, width: number, draw: Trace) => stroke(art.ctx, color, Math.max(width, 1 / art.px), draw);

// ── Pictures on the patches, inside a circle of radius 0.8 ──────────────────

const tiger = (art: Art) => {
  const { ctx, a, dark, light, b } = art;
  const pelt = a;
  const white: Tone = { mid: light, light, deep: lerpColor(light, dark, 0.3) };
  for (const s of [-1, 1]) {
    sewn(art, ringKnots(0.2).map(([x, y]): Knot => [x + s * 0.47, y - 0.5]), pelt);
    disc(ctx, dark, s * 0.47, -0.49, 0.1);
  }
  sewn(art, mirrored([[0, -0.62], [0.32, -0.6], [0.56, -0.38], [0.62, -0.06], [0.76, 0.16, 1], [0.6, 0.2, 1], [0.66, 0.4, 1], [0.46, 0.44, 1], [0.34, 0.66], [0, 0.76]]), pelt, 0);
  // Pale brows, cheeks and muzzle
  for (const s of [-1, 1]) {
    paint(ctx, light, () => spline(ctx, [[s * 0.14, -0.2, 1], [s * 0.2, -0.36], [s * 0.4, -0.34], [s * 0.46, -0.2, 1]]));
    paint(ctx, light, () => spline(ctx, [[s * 0.4, 0.1], [s * 0.7, 0.17, 1], [s * 0.55, 0.22, 1], [s * 0.62, 0.38, 1], [s * 0.4, 0.4], [s * 0.3, 0.2]]));
  }
  // Open mouth
  paint(ctx, dark, () => spline(ctx, mirrored([[0, 0.2], [0.26, 0.24], [0.32, 0.42], [0.24, 0.64], [0, 0.7]])));
  paint(ctx, b.mid, () => spline(ctx, mirrored([[0, 0.5], [0.12, 0.46], [0.17, 0.56], [0, 0.68]])));
  for (const s of [-1, 1]) {
    paint(ctx, light, () => spline(ctx, [[s * 0.1, 0.28, 1], [s * 0.24, 0.28, 1], [s * 0.17, 0.48, 1]]));
    paint(ctx, light, () => spline(ctx, [[s * 0.13, 0.64, 1], [s * 0.23, 0.6, 1], [s * 0.18, 0.48, 1]]));
  }
  sewn(art, mirrored([[0, 0.02], [0.16, 0.0], [0.34, 0.12], [0.32, 0.28], [0.16, 0.34], [0, 0.26]]), white, 0.3);
  paint(ctx, b.mid, () => spline(ctx, [[-0.14, -0.04, 1], [0, -0.07], [0.14, -0.04, 1], [0.05, 0.09], [0, 0.11, 1], [-0.05, 0.09]]));
  line(art, dark, 0.03, () => {
    ctx.moveTo(0, 0.11);
    ctx.lineTo(0, 0.26);
    for (const s of [-1, 1]) {
      ctx.moveTo(s * 0.09, -0.08);
      ctx.quadraticCurveTo(s * 0.11, -0.3, s * 0.08, -0.36);
    }
  });
  // Eyes
  for (const s of [-1, 1]) {
    paint(ctx, dark, () => spline(ctx, [[s * 0.12, -0.08, 1], [s * 0.24, -0.23], [s * 0.42, -0.22, 1], [s * 0.34, -0.09]]));
    disc(ctx, art.c.mid, s * 0.27, -0.155, 0.06);
    disc(ctx, dark, s * 0.265, -0.15, 0.028);
  }
  // Stripes
  paint(ctx, dark, () => {
    for (const s of [-1, 1]) {
      for (const wedge of [
        [[0.03, -0.58, 1], [0.1, -0.5], [0.05, -0.4, 1]], [[0.14, -0.6, 1], [0.28, -0.48], [0.15, -0.42, 1]], [[0.3, -0.58, 1], [0.42, -0.42], [0.28, -0.4, 1]],
        [[0.62, -0.12, 1], [0.5, -0.12], [0.42, -0.04, 1], [0.52, -0.04]], [[0.68, 0.06, 1], [0.54, 0.02], [0.42, 0.06, 1], [0.54, 0.09]], [[0.52, 0.5, 1], [0.42, 0.44], [0.38, 0.5, 1]], [[0.4, 0.64, 1], [0.34, 0.54], [0.3, 0.62, 1]],
      ] as [number, number, 1?][][]) spline(ctx, wedge.map(([x, y, sharp]): Knot => (sharp ? [x * s, y, 1] : [x * s, y])));
    }
  });
};

const rose = (art: Art) => {
  const { ctx, a, green } = art;
  line(art, green.mid, 0.07, () => {
    ctx.moveTo(0.02, 0.1);
    ctx.bezierCurveTo(0.1, 0.4, 0.0, 0.6, -0.06, 0.76);
  });
  for (const [x, y, turn, long] of [[0.04, 0.5, -0.5, 0.56], [0.02, 0.56, -2.7, 0.56], [0.06, 0.24, 0.1, 0.5]]) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    sewn(art, [[0, 0, 1], [long * 0.3, -0.15], [long * 0.7, -0.12], [long, 0, 1], [long * 0.7, 0.12], [long * 0.3, 0.15]], green, 1);
    line(art, green.deep, 0.022, () => {
      ctx.moveTo(0, 0);
      ctx.lineTo(long * 0.9, 0);
    });
    ctx.restore();
  }
  const [x, y] = [0, -0.2];
  const at = (knots: Knots) => knots.map(([kx, ky, sharp]): Knot => (sharp ? [kx + x, ky + y, 1] : [kx + x, ky + y]));
  sewn(art, at([[-0.5, -0.12], [-0.3, -0.42], [0, -0.46], [0.32, -0.42], [0.5, -0.12], [0.46, 0.22], [0.2, 0.42], [0, 0.44], [-0.22, 0.42], [-0.48, 0.22]]), a, 0.2);
  const lightPetal: Tone = { mid: lerpColor(a.mid, a.light, 0.45), light: a.light, deep: a.deep };
  sewn(art, at([[-0.52, -0.08, 1], [-0.3, 0.06], [-0.08, 0.3], [-0.02, 0.45, 1], [-0.34, 0.4], [-0.5, 0.2]]), lightPetal, 0.9);
  sewn(art, at([[0.52, -0.08, 1], [0.3, 0.06], [0.08, 0.3], [0.02, 0.45, 1], [0.34, 0.4], [0.5, 0.2]]), lightPetal, -0.9);
  sewn(art, at([[-0.34, -0.2, 1], [-0.24, 0.12], [0, 0.32], [0.24, 0.12], [0.34, -0.2, 1], [0.1, -0.08], [-0.12, -0.08]]), a, 0);
  sewn(art, at([[-0.3, -0.24], [0, -0.4], [0.3, -0.24], [0.2, -0.06], [0, 0.0], [-0.2, -0.06]]), { mid: a.deep, light: a.mid, deep: lerpColor(a.deep, art.dark, 0.4) }, 0.4);
  line(art, a.light, 0.034, () => {
    ctx.moveTo(-0.2 + x, -0.2 + y);
    ctx.bezierCurveTo(-0.1 + x, -0.34 + y, 0.2 + x, -0.34 + y, 0.18 + x, -0.18 + y);
    ctx.bezierCurveTo(0.16 + x, -0.06 + y, -0.08 + x, -0.08 + y, -0.05 + x, -0.18 + y);
    ctx.bezierCurveTo(-0.03 + x, -0.24 + y, 0.08 + x, -0.24 + y, 0.06 + x, -0.17 + y);
  });
};

const star = (x: number, y: number, r: number, turn = 0, points = 5, inner = 0.44): Knots =>
  Array.from({ length: points * 2 }, (_, i): Knot => {
    const a = (i / (points * 2)) * TAU - Math.PI / 2 + turn;
    const d = i % 2 ? r * inner : r;
    return [x + Math.cos(a) * d, y + Math.sin(a) * d, 1];
  });

const comet = (art: Art) => {
  const { ctx, a, b, c } = art;
  const bands: [Tone, number, number][] = [[a, -0.3, 0.32], [b, -0.1, 0.2], [c, 0.1, 0.1]];
  for (const [tone, , spread] of bands) {
    sewn(art, [[0.34, 0.1, 1], [0.1, 0.1 - spread * 0.7], [-0.36, -0.26 - spread * 1.1], [-0.74, -0.4 - spread * 0.6, 1], [-0.56, -0.24 - spread * 0.1], [-0.72, -0.12 + spread * 0.2, 1], [-0.46, 0.0 + spread * 0.4], [-0.52, 0.2 + spread * 0.8, 1], [-0.1, 0.24 + spread * 0.7], [0.24, 0.42, 1]], tone, 1.0);
  }
  sewn(art, star(0.36, 0.26, 0.42, 0.24), a, 0.3);
  sewn(art, star(0.36, 0.26, 0.22, 0.24), { mid: art.light, light: art.light, deep: a.deep }, 0.3);
  for (const [x, y, r] of [[0.5, -0.4, 0.12], [0.14, -0.6, 0.08], [-0.3, 0.6, 0.1], [0.7, -0.12, 0.05], [-0.6, 0.44, 0.05]]) {
    paint(ctx, c.mid, () => spline(ctx, star(x, y, r, 0, 4, 0.36)));
  }
};

const cactus = (art: Art) => {
  const { ctx, a, b, c, green, light } = art;
  sewn(art, ringKnots(0.42).map(([x, y]): Knot => [x + 0.14, y - 0.22]), a, 1.57);
  sewn(art, [[-0.8, 0.44, 1], [-0.4, 0.34], [0.1, 0.42], [0.5, 0.34], [0.8, 0.42, 1], [0.6, 0.72], [0, 0.86], [-0.6, 0.72]], b, 0.1);
  const arm = (path: Trace, width: number) => {
    stroke(ctx, green.deep, width + 0.045, path);
    stroke(ctx, green.mid, width, path);
  };
  arm(() => {
    ctx.moveTo(0, 0.12);
    ctx.lineTo(-0.2, 0.12);
    ctx.quadraticCurveTo(-0.38, 0.12, -0.38, -0.04);
    ctx.lineTo(-0.38, -0.18);
  }, 0.17);
  arm(() => {
    ctx.moveTo(0, 0.24);
    ctx.lineTo(0.2, 0.24);
    ctx.quadraticCurveTo(0.36, 0.24, 0.36, 0.08);
    ctx.lineTo(0.36, -0.06);
  }, 0.16);
  arm(() => {
    ctx.moveTo(0, 0.5);
    ctx.lineTo(0, -0.46);
  }, 0.27);
  stroke(ctx, green.mid, 0.17, () => {
    ctx.moveTo(-0.1, 0.12);
    ctx.lineTo(-0.2, 0.12);
    ctx.moveTo(0.1, 0.24);
    ctx.lineTo(0.2, 0.24);
  });
  line(art, light, 0.022, () => {
    for (const [x, y0, y1] of [[-0.06, -0.44, 0.44], [0.06, -0.44, 0.44]]) {
      for (let y = y0; y < y1; y += 0.13) {
        ctx.moveTo(x, y);
        ctx.lineTo(x, y + 0.05);
      }
    }
    ctx.moveTo(-0.38, -0.16);
    ctx.lineTo(-0.38, -0.08);
    ctx.moveTo(0.36, -0.04);
    ctx.lineTo(0.36, 0.04);
  });
  for (const [x, y] of [[0, -0.61], [-0.38, -0.29], [0.36, -0.16]]) {
    paint(ctx, c.mid, () => {
      for (let i = 0; i < 5; i++) {
        const t = -Math.PI / 2 + (i - 2) * 0.62;
        ctx.moveTo(x, y);
        ctx.ellipse(x + Math.cos(t) * 0.055, y + Math.sin(t) * 0.055, 0.065, 0.034, t, 0, TAU);
      }
    });
  }
  line(art, b.deep, 0.024, () => {
    for (const [x, y] of [[-0.5, 0.56], [0.3, 0.6], [-0.14, 0.7], [0.56, 0.52]]) {
      ctx.moveTo(x - 0.06, y);
      ctx.lineTo(x + 0.06, y);
    }
  });
};

const eye = (art: Art) => {
  const { ctx, a, b, dark, light } = art;
  const white: Tone = { mid: light, light, deep: lerpColor(light, dark, 0.3) };
  for (let i = 0; i < 11; i++) {
    const t = Math.PI * (1.1 + (i / 10) * 0.8);
    const [x, y] = [Math.cos(t), Math.sin(t)];
    line(art, i % 2 ? a.mid : b.mid, 0.06, () => {
      ctx.moveTo(x * 0.62, y * 0.52 + 0.02);
      ctx.lineTo(x * (i % 2 ? 0.76 : 0.82), y * (i % 2 ? 0.68 : 0.8) + 0.02);
    });
  }
  sewn(art, [[-0.72, 0.08, 1], [-0.38, -0.28], [0, -0.38], [0.38, -0.28], [0.72, 0.08, 1], [0.36, 0.34], [0, 0.4], [-0.36, 0.34]], white, 0);
  sewn(art, ringKnots(0.31).map(([x, y]): Knot => [x, y]), a, 0.8);
  disc(ctx, b.mid, 0, 0, 0.21);
  disc(ctx, dark, 0, 0, 0.13);
  disc(ctx, light, -0.09, -0.1, 0.06);
  line(art, dark, 0.06, () => {
    ctx.moveTo(-0.72, 0.08);
    ctx.bezierCurveTo(-0.42, -0.42, 0.42, -0.42, 0.72, 0.08);
  });
  for (const [x, y, s] of [[-0.2, 0.62, 1], [0.24, 0.58, 0.8]]) sewn(art, [[x, y - 0.17 * s, 1], [x + 0.09 * s, y + 0.04 * s], [x, y + 0.12 * s], [x - 0.09 * s, y + 0.04 * s]], b, 0);
};

const snake = (art: Art) => {
  const { ctx, a, b, c, green, dark } = art;
  const body = () => {
    ctx.moveTo(0.3, 0.7);
    ctx.bezierCurveTo(-0.5, 0.76, -0.7, 0.36, -0.2, 0.28);
    ctx.bezierCurveTo(0.3, 0.2, 0.66, 0.16, 0.5, -0.12);
    ctx.bezierCurveTo(0.34, -0.36, -0.3, -0.06, -0.42, -0.3);
    ctx.bezierCurveTo(-0.5, -0.5, -0.2, -0.6, 0.02, -0.52);
  };
  stroke(ctx, a.deep, 0.26, body);
  stroke(ctx, a.mid, 0.215, body);
  ctx.save();
  ctx.setLineDash([0.08, 0.12]);
  ctx.lineCap = 'butt';
  ctx.strokeStyle = b.mid;
  ctx.lineWidth = 0.215;
  ctx.beginPath();
  body();
  ctx.stroke();
  ctx.restore();
  sewn(art, [[-0.06, -0.62], [0.16, -0.68], [0.4, -0.56], [0.44, -0.46], [0.34, -0.38], [0.12, -0.36], [-0.06, -0.42]], a, 0);
  disc(ctx, dark, 0.24, -0.55, 0.04);
  line(art, c.mid, 0.03, () => {
    ctx.moveTo(0.43, -0.47);
    ctx.quadraticCurveTo(0.54, -0.44, 0.58, -0.5);
    ctx.lineTo(0.66, -0.56);
    ctx.moveTo(0.58, -0.5);
    ctx.lineTo(0.67, -0.45);
  });
  for (const [x, y, turn] of [[-0.6, 0.06, -0.6], [0.62, 0.48, 2.2], [-0.62, -0.6, 0.9]]) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    for (const lean of [-0.5, 0.5]) {
      ctx.save();
      ctx.rotate(lean);
      sewn(art, [[0, 0, 1], [0.1, -0.06], [0.24, 0, 1], [0.1, 0.06]], green, 1);
      ctx.restore();
    }
    ctx.restore();
  }
};

const mountain = (art: Art) => {
  const { ctx, a, b, c, green, light } = art;
  clipped(ctx, () => ctx.arc(0, 0, 0.82, 0, TAU), () => {
    paint(ctx, a.mid, () => {
      for (let i = 0; i < 13; i++) {
        const t = Math.PI + (i / 12) * Math.PI;
        ctx.moveTo(0.1, 0);
        ctx.lineTo(0.1 + Math.cos(t - 0.05) * 1.4, Math.sin(t - 0.05) * 1.4);
        ctx.lineTo(0.1 + Math.cos(t + 0.05) * 1.4, Math.sin(t + 0.05) * 1.4);
      }
    });
    sewn(art, ringKnots(0.34).map(([x, y]): Knot => [x + 0.1, y - 0.22]), a, 1.57);
    sewn(art, [[-0.1, 0.5, 1], [0.44, -0.36, 1], [1.1, 0.5, 1]], c, 0.4);
    sewn(art, [[-1.1, 0.5, 1], [-0.32, -0.5, 1], [0.4, 0.5, 1]], b, -0.4);
    paint(ctx, light, () => spline(ctx, [[-0.32, -0.5, 1], [-0.12, -0.22, 1], [-0.24, -0.26, 1], [-0.3, -0.12, 1], [-0.4, -0.24, 1], [-0.54, -0.22, 1]]));
    paint(ctx, light, () => spline(ctx, [[0.44, -0.36, 1], [0.6, -0.14, 1], [0.48, -0.18, 1], [0.4, -0.08, 1], [0.3, -0.13, 1]]));
    sewn(art, [[-1, 0.36, 1], [-0.4, 0.28], [0.2, 0.4], [1, 0.26, 1], [1, 1, 1], [-1, 1, 1]], green, 1.5);
    for (const [x, y, s] of [[-0.46, 0.52, 1], [-0.22, 0.6, 0.8], [0.5, 0.54, 0.9]]) {
      paint(ctx, green.deep, () => {
        for (const lift of [0, 0.13, 0.25]) spline(ctx, [[x - (0.14 - lift * 0.24) * s, y - lift * s, 1], [x, y - (lift + 0.22) * s, 1], [x + (0.14 - lift * 0.24) * s, y - lift * s, 1]]);
      });
    }
  });
};

const cherries = (art: Art) => {
  const { ctx, a, green, light } = art;
  line(art, green.deep, 0.05, () => {
    ctx.moveTo(-0.32, 0.12);
    ctx.quadraticCurveTo(-0.22, -0.3, 0.12, -0.6);
    ctx.moveTo(0.34, 0.2);
    ctx.quadraticCurveTo(0.34, -0.26, 0.12, -0.6);
  });
  sewn(art, [[0.1, -0.58, 1], [-0.1, -0.74], [-0.4, -0.66], [-0.62, -0.42, 1], [-0.36, -0.36], [-0.08, -0.42]], green, 0.8);
  sewn(art, [[0.12, -0.6, 1], [0.32, -0.72], [0.54, -0.6], [0.66, -0.36, 1], [0.42, -0.36], [0.22, -0.44]], green, -0.8);
  for (const [x, y] of [[-0.34, 0.34], [0.34, 0.42]]) {
    sewn(art, [[x, y - 0.25], [x + 0.18, y - 0.3], [x + 0.34, y - 0.06], [x + 0.24, y + 0.24], [x, y + 0.32], [x - 0.24, y + 0.24], [x - 0.34, y - 0.06], [x - 0.18, y - 0.3]], a, 0.5);
    stroke(ctx, light, 0.05, () => ctx.arc(x, y, 0.2, Math.PI * 1.05, Math.PI * 1.4));
  }
};

const flamingHeart = (art: Art) => {
  const { ctx, a, b, c, light } = art;
  sewn(art, [[-0.26, -0.2, 1], [-0.36, -0.5], [-0.24, -0.72, 1], [-0.12, -0.54], [0.02, -0.84, 1], [0.12, -0.56], [0.28, -0.7, 1], [0.34, -0.46], [0.26, -0.2, 1]], b, 0);
  sewn(art, [[-0.14, -0.2, 1], [-0.17, -0.42], [-0.04, -0.6, 1], [0.04, -0.44], [0.14, -0.52, 1], [0.17, -0.34], [0.14, -0.2, 1]], c, 0);
  for (const s of [-1, 1]) {
    line(art, b.mid, 0.05, () => {
      for (const [x0, y0, x1, y1] of [[0.62, -0.1, 0.8, -0.18], [0.6, 0.14, 0.78, 0.18], [0.44, 0.4, 0.6, 0.54], [0.24, 0.6, 0.34, 0.76]]) {
        ctx.moveTo(s * x0, y0);
        ctx.lineTo(s * x1, y1);
      }
    });
  }
  sewn(art, mirrored([[0, -0.16, 1], [0.2, -0.36], [0.5, -0.26], [0.52, 0.06], [0.28, 0.36], [0, 0.64, 1]]), a, 0.5);
  stroke(ctx, light, 0.055, () => {
    ctx.moveTo(-0.38, 0.0);
    ctx.quadraticCurveTo(-0.38, -0.18, -0.24, -0.2);
  });
};

const mushroom = (art: Art) => {
  const { ctx, a, b, green, light, dark } = art;
  const foot: Tone = { mid: light, light, deep: lerpColor(light, dark, 0.3) };
  sewn(art, [[-0.16, -0.06], [0.16, -0.06], [0.16, 0.3], [0.26, 0.62], [0, 0.7], [-0.26, 0.62], [-0.16, 0.3]], foot, 0);
  sewn(art, [[-0.16, 0.06], [0, 0.02], [0.16, 0.06], [0.22, 0.2, 1], [0, 0.18], [-0.22, 0.2, 1]], foot, 0);
  sewn(art, mirrored([[0, -0.7], [0.4, -0.54], [0.66, -0.12], [0.6, 0.02, 1], [0.3, -0.06], [0, -0.08]]), a, 1.57);
  for (const [x, y, r] of [[-0.3, -0.3, 0.1], [0.06, -0.48, 0.11], [0.36, -0.24, 0.09], [0.02, -0.2, 0.065], [-0.08, -0.62, 0.05]]) disc(ctx, light, x, y, r);
  sewn(art, [[-0.7, 0.6, 1], [-0.3, 0.52], [0.2, 0.62], [0.68, 0.54, 1], [0.4, 0.78], [-0.4, 0.8]], green, 0.2);
  for (const s of [-1, 1]) {
    sewn(art, [[s * 0.42, 0.56, 1], [s * 0.4, 0.36], [s * 0.54, 0.3, 1], [s * 0.54, 0.48]], b, 0);
  }
};

const PICTURES = [tiger, rose, comet, cactus, eye, snake, mountain, cherries, flamingHeart, mushroom] as const;
const BADGES: readonly Knots[] = [
  ringKnots(1),
  mirrored([[0, -1.0], [0.5, -0.95], [0.86, -0.86, 1], [0.94, -0.2], [0.72, 0.52], [0, 1.06, 1]]),
  mirrored([[0, -0.98], [0.62, -0.92], [0.92, -0.62], [0.98, 0], [0.92, 0.62], [0.62, 0.92], [0, 0.98]]),
  mirrored([[0, -1.12], [0.3, -0.88], [0.82, -0.5], [1.0, 0], [0.82, 0.5], [0.3, 0.88], [0, 1.12]]),
  ringKnots(1.0, 0.95, 6),
];

/** Patch with a thick whipped border. */
function drawPatch(art: Art, border: Tone, badge: Knots, picture: (art: Art) => void, shade: string, turn: number) {
  const { ctx, px, ground } = art;
  const outline = () => spline(ctx, badge);
  ctx.save();
  ctx.globalAlpha = 0.3;
  ctx.rotate(-turn);
  ctx.translate(0.035, 0.075);
  ctx.rotate(turn);
  stroke(ctx, shade, 0.17, outline);
  paint(ctx, shade, outline);
  ctx.restore();
  sewn(art, badge, ground, 0.8, false);
  picture(art);
  const width = Math.max(0.15, 4 / px);
  stroke(ctx, border.deep, width + 0.03, outline);
  stroke(ctx, border.mid, width, outline);
  if (px > 26) {
    const step = Math.max(0.05, 3.4 / px);
    const ticks = along(badge, step);
    for (const [color, wide, from, to] of [[border.deep, 0.3, -0.5, 0.5], [border.light, 0.36, -0.3, 0.12]] as const) {
      stroke(ctx, color, step * wide, () => {
        for (const { x, y, turn: way } of ticks) {
          const [nx, ny] = [Math.cos(way + 1.75) * width, Math.sin(way + 1.75) * width];
          const shift = color === border.light ? step * 0.5 : 0;
          ctx.moveTo(x + nx * from + Math.cos(way) * shift, y + ny * from + Math.sin(way) * shift);
          ctx.lineTo(x + nx * to + Math.cos(way) * shift, y + ny * to + Math.sin(way) * shift);
        }
      });
    }
  }
}

// ── Enamel pins ─────────────────────────────────────────────────────────────

const PINS: readonly { knots: Knots; inner?: (ctx: Ctx, metal: Tone, other: Tone) => void }[] = [
  { knots: [[0.2, -1, 1], [-0.62, 0.14, 1], [-0.06, 0.12, 1], [-0.24, 1, 1], [0.62, -0.22, 1], [0.06, -0.2, 1]] },
  { knots: [[0.36, -0.94, 1], [-0.34, -0.8], [-0.86, 0], [-0.34, 0.8], [0.36, 0.94, 1], [-0.06, 0.46], [-0.2, 0], [-0.06, -0.46]] },
  {
    knots: mirrored([[0, -0.36], [0.28, -0.44], [0.62, -0.9, 1], [0.84, -0.1], [0.66, 0.54], [0, 0.82]]),
    inner: (ctx, metal) => {
      for (const s of [-1, 1]) disc(ctx, metal.mid, s * 0.34, 0.02, 0.13);
      stroke(ctx, metal.mid, 0.08, () => {
        ctx.moveTo(-0.16, 0.4);
        ctx.quadraticCurveTo(-0.06, 0.5, 0, 0.36);
        ctx.quadraticCurveTo(0.06, 0.5, 0.16, 0.4);
        for (const s of [-1, 1]) {
          ctx.moveTo(s * 0.44, 0.3);
          ctx.lineTo(s * 0.74, 0.22);
        }
      });
    },
  },
  {
    knots: [[-0.5, -0.66, 1], [0.5, -0.66, 1], [0.96, -0.14, 1], [0, 0.92, 1], [-0.96, -0.14, 1]],
    inner: (ctx, metal) => stroke(ctx, metal.mid, 0.08, () => {
      ctx.moveTo(-0.92, -0.14);
      ctx.lineTo(0.92, -0.14);
      ctx.moveTo(-0.44, -0.62);
      ctx.lineTo(-0.3, -0.14);
      ctx.lineTo(0, 0.86);
      ctx.lineTo(0.3, -0.14);
      ctx.lineTo(0.44, -0.62);
      ctx.moveTo(-0.3, -0.14);
      ctx.lineTo(0, -0.62);
      ctx.lineTo(0.3, -0.14);
    }),
  },
  {
    knots: [[0.02, -1, 1], [0.34, -0.44], [0.72, 0.12], [0.5, 0.76], [0, 0.96], [-0.5, 0.76], [-0.7, 0.16], [-0.42, -0.3, 1], [-0.16, 0.0, 1]],
    inner: (ctx, _metal, other) => paint(ctx, other.mid, () => spline(ctx, [[0.02, -0.16, 1], [0.32, 0.34], [0.22, 0.7], [0, 0.78], [-0.24, 0.7], [-0.3, 0.38]])),
  },
  {
    knots: Array.from({ length: 12 }, (_, i): Knot => (i % 2 ? [Math.cos((i / 12) * TAU) * 0.94, Math.sin((i / 12) * TAU) * 0.94] : [Math.cos((i / 12) * TAU) * 0.6, Math.sin((i / 12) * TAU) * 0.6, 1])),
    inner: (ctx, metal, other) => {
      disc(ctx, metal.mid, 0, 0, 0.36);
      disc(ctx, other.mid, 0, 0, 0.28);
    },
  },
  {
    knots: [[0, -1, 1], [0.5, -0.46], [0.56, 0.2], [0.06, 0.7, 1], [0.06, 1, 1], [-0.06, 1, 1], [-0.06, 0.7, 1], [-0.56, 0.2], [-0.5, -0.46]],
    inner: (ctx, metal) => stroke(ctx, metal.mid, 0.075, () => {
      ctx.moveTo(0, 0.7);
      ctx.lineTo(0, -0.7);
      for (const y of [0.34, -0.02, -0.36]) {
        ctx.moveTo(-0.34, y - 0.2);
        ctx.lineTo(0, y);
        ctx.lineTo(0.34, y - 0.2);
      }
    }),
  },
];

function drawPin(ctx: Ctx, px: number, index: number, enamel: Tone, other: Tone, metal: Tone, shade: string) {
  const { knots, inner } = PINS[index % PINS.length];
  const outline = () => spline(ctx, knots);
  ctx.save();
  ctx.globalAlpha = 0.32;
  ctx.translate(0.07, 0.15);
  stroke(ctx, shade, 0.26, outline);
  paint(ctx, shade, outline);
  ctx.restore();
  stroke(ctx, metal.deep, 0.3, outline);
  stroke(ctx, metal.mid, Math.max(0.2, 2.4 / px), outline);
  paint(ctx, enamel.mid, outline);
  if (px > 9) inner?.(ctx, metal, other);
  clipped(ctx, outline, () => {
    ctx.globalAlpha = 0.5;
    stroke(ctx, enamel.light, 0.14, () => {
      ctx.moveTo(-0.9, 0.1);
      ctx.lineTo(0.1, -0.9);
    });
  });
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

// scheme-mode: semantic — one palette colour for the denim, bg as the palest or darkest patch cloth, the rest for patches
export const denimPatchJacket: PatternGenerator = {
  name: 'denim-patch-jacket',
  displayName: 'Denim Patch Jacket',
  description:
    'Close look at a denim jacket covered with sewn patches and enamel pins: a tiger, a rose, a comet, a cactus and an eye over twill lines, faded folds, double seams, pockets, rivets and buttons.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const patchSize = getParam(options, paramDefs, 'patchSize');
    const patchShare = getParam(options, paramDefs, 'patches');
    const fading = getParam(options, paramDefs, 'fading');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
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
    const chroma = (color: string) => Math.max(...hexToRgb(color)) - Math.min(...hexToRgb(color));

    // ── Dye, thread and metal
    const roll = whole();
    const strong = pool.filter((color) => chroma(color) > 40);
    const dyeColor = roll < 0.8 ? nearestHue(strong.length ? strong : pool, 215) : pick(pool, (roll - 0.8) / 0.2);
    const dye = night ? lerpColor(dyeColor, bg, 0.3) : dyeColor;
    const denim = contrastRatio(dye, ink) < 1.5 ? lerpColor(dye, pale, 0.2) : dye;
    const [raw, worn] = [lerpColor(denim, ink, 0.34), lerpColor(denim, pale, 0.42)];
    const gold = nearestHue(pool, 38);
    const thread = contrastingColor(denim, [gold, pale, ink], 1.7);
    const steel = lerpColor(pool.reduce((best, color) => (chroma(color) < chroma(best) ? color : best)), pale, 0.35);
    const metalBase = contrastRatio(gold, denim) >= 1.7 && whole() < 0.6 ? gold : contrastingColor(denim, [steel, pale, ink], 1.7);
    const metal: Tone = { mid: metalBase, light: lerpColor(metalBase, pale, 0.6), deep: lerpColor(metalBase, ink, 0.45) };
    const shade = lerpColor(ink, denim, 0.12);

    const unit = Math.min(width, height) / granularity;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [slideX, slideY] = [whole(), whole()];

    // ── Panels between the long seams: chest, buttons, chest, side
    const PANELS = [0.72, 0.17, 0.72, 0.46];
    const lap = PANELS.reduce((sum, value) => sum + value, 0);
    const tall = 1.12;
    interface Panel {
      id: number;
      kind: number;
      left: number;
      wide: number;
    }
    const panels: Panel[] = [];
    for (let i = Math.floor(-halfX / lap - slideX) - 1; (i + slideX) * lap < halfX + lap; i++) {
      let left = (i + slideX) * lap;
      PANELS.forEach((wide, kind) => {
        if (left < halfX + 0.1 && left + wide > -halfX - 0.1) panels.push({ id: i * 4 + kind, kind, left, wide });
        left += wide;
      });
    }
    const bendOf = (id: number) => {
      const own = places(0, Math.floor(id / 4), id & 3);
      const [p, q] = [own() * TAU, own() * TAU];
      const size = (id & 3) === 1 || (id & 3) === 2 ? 0.004 : 0.02;
      return (y: number) => Math.sin(y * 1.9 + p) * size + Math.sin(y * 4.1 + q) * size * 0.25;
    };
    const firstStep = Math.floor((-halfY - 0.1) / 0.06);
    const down = Array.from({ length: Math.ceil((halfY + 0.1) / 0.06) - firstStep + 1 }, (_, i) => (firstStep + i) * 0.06);
    const seamPath = (panel: Panel, dx: number) => () => {
      const bend = bendOf(panel.id);
      down.forEach((y, i) => (i ? ctx.lineTo(panel.left + bend(y) + dx, y) : ctx.moveTo(panel.left + bend(y) + dx, y)));
    };

    ctx.fillStyle = denim;
    ctx.fillRect(-halfX, -halfY, halfX * 2, halfY * 2);
    const fine = 1 / unit;
    for (const panel of panels) {
      const own = places(1, Math.floor(panel.id / 4), panel.id & 3);
      const wash = (own() - 0.5) * 0.3;
      const [bend, next] = [bendOf(panel.id), bendOf(panel.id + 1)];
      paint(ctx, wash < 0 ? lerpColor(denim, raw, -wash * 1.4) : lerpColor(denim, worn, wash * (0.5 + fading)), () => {
        down.forEach((y) => ctx.lineTo(panel.left + bend(y), y));
        [...down].reverse().forEach((y) => ctx.lineTo(panel.left + panel.wide + next(y), y));
        ctx.closePath();
      });
    }

    // Worn places: soft light areas that belong to the plane
    ctx.save();
    for (let i = Math.floor(-halfX / 0.5) - 1; i * 0.5 < halfX + 0.5; i++) {
      for (let j = Math.floor(-halfY / 0.5) - 1; j * 0.5 < halfY + 0.5; j++) {
        const own = places(2, i, j);
        const [x, y, rx, ry, lean, dark] = [(i + own()) * 0.5, (j + own()) * 0.5, 0.16 + own() * 0.2, 0.1 + own() * 0.14, own() * 3, own()];
        const isDark = dark < 0.3;
        const [r, g, b] = hexToRgb(isDark ? raw : worn);
        const alpha = isDark ? 0.4 : 0.1 + 0.62 * fading;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(lean);
        ctx.scale(1, ry / rx);
        const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
        glow.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${alpha})`);
        glow.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
        ctx.fillStyle = glow;
        ctx.fillRect(-rx, -rx, rx * 2, rx * 2);
        ctx.restore();
      }
    }
    ctx.restore();

    // Twill: steep fine lines over the whole cloth, light beside dark
    const pace = Math.max(0.0085, 4 / unit);
    const lean = 0.55;
    const twill = (color: string, shift: number, wide: number, alpha: number) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      stroke(ctx, color, wide, () => {
        const reach = halfX + halfY * lean;
        for (let i = Math.floor(-reach / pace); i * pace < reach; i++) {
          const x = i * pace + shift;
          ctx.moveTo(x + halfY * lean, -halfY);
          ctx.lineTo(x - halfY * lean, halfY);
        }
      });
      ctx.restore();
    };
    twill(raw, 0, Math.max(pace * 0.36, fine), 0.42);
    twill(worn, pace * 0.45, Math.max(pace * 0.2, fine * 0.8), 0.16 + 0.3 * fading);
    // Slubs: threads that run thicker for a while
    ctx.save();
    ctx.globalAlpha = 0.2 + 0.3 * fading;
    stroke(ctx, worn, Math.max(0.0035, fine), () => {
      for (let i = Math.floor(-halfX / 0.09); i * 0.09 < halfX; i++) {
        for (let j = Math.floor(-halfY / 0.17) - 1; j * 0.17 < halfY; j++) {
          const own = places(3, i, j);
          const [x, y, long] = [(i + own()) * 0.09, (j + own()) * 0.17, 0.03 + own() * 0.1];
          ctx.moveTo(x, y);
          ctx.lineTo(x, y + long);
        }
      }
    });
    ctx.restore();

    // ── Seams
    const stitch = (path: Trace, wide = 0.0075, from = 0) => {
      ctx.save();
      const [dash, space] = [Math.max(0.021, 5 * fine), Math.max(0.0115, 3.4 * fine)];
      ctx.setLineDash([dash, space]);
      ctx.lineDashOffset = ((from % (dash + space)) + dash + space) % (dash + space);
      ctx.globalAlpha = 0.4;
      ctx.translate(0.0025, 0.004);
      stroke(ctx, shade, Math.max(wide, 1.3 * fine), path);
      ctx.translate(-0.0025, -0.004);
      ctx.globalAlpha = 1;
      stroke(ctx, thread, Math.max(wide, 1.3 * fine), path);
      ctx.restore();
    };
    /** Light and dark puckers where the thread pulls the cloth in. */
    const pucker = (at: (t: number) => [number, number], count: number, own: Rand) => {
      for (const [color, alpha, shift] of [[worn, 0.3 + 0.6 * fading, 0], [raw, 0.55, 0.5]] as const) {
        ctx.save();
        ctx.globalAlpha = alpha;
        paint(ctx, color, () => {
          for (let i = 0; i < count; i++) {
            const [x, y] = at((i + shift + own() * 0.3) / count);
            const size = 0.011 + own() * 0.01;
            ctx.moveTo(x + size, y);
            ctx.ellipse(x, y, size, size * 0.42, -0.6, 0, TAU);
          }
        });
        ctx.restore();
      }
    };
    for (const panel of panels) {
      const bend = bendOf(panel.id);
      ctx.save();
      ctx.globalAlpha = 0.55;
      stroke(ctx, raw, 0.02, seamPath(panel, 0.004));
      ctx.restore();
      const from = Math.floor((-halfY - 0.1) / 0.6);
      for (let j = from; j * 0.6 < halfY + 0.1; j++) {
        pucker((t) => [panel.left + bend((j + t) * 0.6) + 0.024, (j + t) * 0.6], 16, places(4, panel.id, j));
      }
      stroke(ctx, shade, Math.max(0.005, 1.2 * fine), seamPath(panel, 0));
      stroke(ctx, worn, Math.max(0.004, fine), seamPath(panel, 0.007));
      stitch(seamPath(panel, 0.018), 0.0075, down[0]);
      stitch(seamPath(panel, 0.04), 0.0075, down[0]);
    }

    const button = (x: number, y: number, r: number) => {
      ctx.save();
      ctx.globalAlpha = 0.4;
      disc(ctx, shade, x + r * 0.14, y + r * 0.26, r * 1.06);
      ctx.restore();
      disc(ctx, metal.deep, x, y, r);
      disc(ctx, metal.mid, x - r * 0.03, y - r * 0.05, r * 0.92);
      if (r * unit < 5) return;
      stroke(ctx, metal.deep, r * 0.1, () => ctx.arc(x, y, r * 0.62, 0, TAU));
      stroke(ctx, metal.light, r * 0.1, () => ctx.arc(x, y, r * 0.8, Math.PI * 1.02, Math.PI * 1.55));
      paint(ctx, metal.deep, () => {
        for (let i = 0; i < 6; i++) {
          const t = (i / 6) * TAU;
          ctx.moveTo(x, y);
          ctx.ellipse(x + Math.cos(t) * r * 0.27, y + Math.sin(t) * r * 0.27, r * 0.2, r * 0.09, t, 0, TAU);
        }
      });
    };
    const rivet = (x: number, y: number) => {
      disc(ctx, metal.deep, x + 0.001, y + 0.003, Math.max(0.0115, 2.2 * fine));
      disc(ctx, metal.mid, x, y, Math.max(0.0095, 1.8 * fine));
      disc(ctx, metal.light, x - 0.003, y - 0.003, Math.max(0.0035, 0.7 * fine));
    };

    for (const panel of panels) {
      const middle = panel.left + panel.wide / 2;
      if (panel.kind === 1) {
        const gap = 0.29;
        for (let j = Math.floor((-halfY - 0.1) / gap - slideY); (j + slideY) * gap < halfY + 0.1; j++) {
          const y = (j + slideY) * gap;
          ctx.save();
          ctx.globalAlpha = 0.6;
          stroke(ctx, thread, 0.014, () => {
            ctx.moveTo(middle - 0.04, y);
            ctx.lineTo(middle + 0.052, y);
          });
          ctx.restore();
          button(middle + 0.008, y, 0.031);
        }
        continue;
      }
      for (let j = Math.floor(-halfY / tall - slideY) - 1; (j + slideY) * tall < halfY + tall; j++) {
        const own = places(5, panel.id, j);
        const top = (j + slideY + (panel.kind === 3 ? 0.42 : 0) + (own() - 0.5) * 0.04) * tall;
        const [bend, next] = [bendOf(panel.id), bendOf(panel.id + 1)];
        const dip = panel.kind === 3 ? 0.02 : 0.09;
        const yoke = (dy: number) => () => {
          ctx.moveTo(panel.left + bend(top) + 0.05, top + dy);
          ctx.quadraticCurveTo(middle - 0.1, top + dy + dip * 0.35, middle, top + dy + dip);
          ctx.quadraticCurveTo(middle + 0.1, top + dy + dip * 0.35, panel.left + panel.wide + next(top), top + dy);
        };
        if (top < halfY + 0.1 && top > -halfY - 0.3) {
          ctx.save();
          ctx.globalAlpha = 0.5;
          stroke(ctx, raw, 0.02, yoke(0.004));
          ctx.restore();
          const at = (t: number): [number, number] => {
            const s = Math.abs(t * 2 - 1);
            return [mix(panel.left + 0.05, panel.left + panel.wide, t), top + 0.024 + dip * (1 - s) ** 1.6];
          };
          pucker(at, Math.round(panel.wide * 26), own);
          stroke(ctx, shade, Math.max(0.005, 1.2 * fine), yoke(0));
          stroke(ctx, worn, Math.max(0.004, fine), yoke(0.007));
          stitch(yoke(0.018));
          stitch(yoke(0.04));
        }
        if (panel.kind === 3) continue;

        // Chest pocket with a pointed flap
        const [w, h] = [0.19, 0.43];
        const [x, y] = [middle + 0.012, top + 0.2];
        if (y > halfY + 0.1 || y + h + 0.1 < -halfY) continue;
        const bag: Knots = [[x - w, y, 1], [x + w, y, 1], [x + w * 0.94, y + h * 0.8, 1], [x, y + h, 1], [x - w * 0.94, y + h * 0.8, 1]];
        const flap: Knots = [[x - w - 0.012, y - 0.012, 1], [x + w + 0.012, y - 0.012, 1], [x + w + 0.008, y + 0.085, 1], [x, y + 0.155, 1], [x - w - 0.008, y + 0.085, 1]];
        const inset = (knots: Knots, d: number, cx: number, cy: number): Knots =>
          knots.map(([kx, ky]): Knot => [kx - Math.sign(kx - cx) * d, ky - Math.sign(ky - cy) * d, 1]);
        ctx.save();
        ctx.globalAlpha = 0.35;
        ctx.translate(0.008, 0.014);
        paint(ctx, shade, () => spline(ctx, bag));
        ctx.restore();
        ctx.save();
        ctx.globalAlpha = 0.5;
        paint(ctx, lerpColor(denim, worn, 0.2 + 0.4 * fading), () => spline(ctx, bag));
        ctx.restore();
        stroke(ctx, shade, Math.max(0.005, 1.1 * fine), () => spline(ctx, bag));
        stitch(() => spline(ctx, inset(bag, 0.014, x, y + h * 0.4)));
        stitch(() => spline(ctx, inset(bag, 0.032, x, y + h * 0.4)));
        ctx.save();
        ctx.globalAlpha = 0.42;
        ctx.translate(0.004, 0.018);
        paint(ctx, shade, () => spline(ctx, flap));
        ctx.restore();
        paint(ctx, lerpColor(denim, worn, 0.3 * fading), () => spline(ctx, flap));
        clipped(ctx, () => spline(ctx, flap), () => {
          twill(raw, 0, Math.max(pace * 0.36, fine), 0.42);
          ctx.globalAlpha = 0.35 + 0.55 * fading;
          stroke(ctx, worn, 0.012, () => {
            ctx.moveTo(x - w, y + 0.085);
            ctx.lineTo(x, y + 0.15);
            ctx.lineTo(x + w, y + 0.085);
          });
        });
        stroke(ctx, shade, Math.max(0.005, 1.1 * fine), () => spline(ctx, flap));
        stitch(() => spline(ctx, inset(flap, 0.014, x, y + 0.05)));
        stitch(() => spline(ctx, inset(flap, 0.03, x, y + 0.05)));
        button(x, y + 0.095, 0.027);
        for (const side of [-1, 1]) rivet(x + side * (w - 0.004), y + 0.004);
      }
    }
    ctx.restore();

    // ── Patches and pins
    // Laid out past the canvas too: the picture on a patch depends on its neighbours.
    const margin = 0.5 * unit;
    const [spanX, spanY] = [width + margin * 2, height + margin * 2];
    const laid = tossLayout(rand, {
      width: spanX,
      height: spanY,
      granularity: Math.min(spanX, spanY) / unit,
      gap: 0.03,
      tiers: [
        { radius: 0.186 * patchSize, jitter: 0.08 },
        { radius: 0.112 * patchSize, jitter: 0.1 },
        ...(unit > 200 ? [{ radius: 0.036 * (0.5 + 0.5 * patchSize), jitter: 0.12, fill: 0.8 }] : []),
      ],
    }).map((item) => ({ ...item, x: item.x - margin, y: item.y - margin, rolls: Array.from({ length: 9 }, item.rand) }));
    const sewnOn = laid
      .filter(({ tier, rolls }) => tier < 2 && rolls[0] <= 0.35 + patchShare * 0.65)
      .map((item) => ({ x: item.x, y: item.y, r: item.r, roll: item.rolls[1], order: item.rolls[8], item }));
    const kinds = spreadKinds(sewnOn, PICTURES.length);
    const pictures = new Map(sewnOn.map(({ item }, i) => [item, kinds[i]]));
    const items = laid.filter(({ x, y, r }) => x > -r * 1.4 && x < width + r * 1.4 && y > -r * 1.4 && y < height + r * 1.4);
    const grounds = [...tones, { mid: bg, light: lerpColor(bg, pale, 0.3), deep: lerpColor(bg, night ? pale : ink, 0.25) }];
    if (contrastRatio(pale, bg) > 1.5) grounds.push({ mid: pale, light: pale, deep: lerpColor(pale, ink, 0.25) });
    for (const item of items) {
      const { x, y, r, rotation, tier } = item;
      const [chance, kind, badge, a, b, c, d, e] = item.rolls;
      const index = pictures.get(item) ?? 0;
      if (tier === 2 ? chance > patchShare * 0.8 : !pictures.has(item)) continue;
      ctx.save();
      ctx.translate(x, y);
      if (tier === 2) {
        ctx.rotate((rotation / TAU - 0.5) * 0.9);
        const size = r * 0.92;
        ctx.scale(size, size);
        const list = tones.filter(({ mid }) => contrastRatio(mid, denim) >= 1.3);
        const enamel = pick(list.length ? list : tones, a);
        drawPin(ctx, size, Math.floor(kind * PINS.length), enamel, pick(tones, b), metal, shade);
        ctx.restore();
        continue;
      }
      const turn = (rotation / TAU - 0.5) * 0.62;
      ctx.rotate(turn);
      const size = r * 0.9;
      ctx.scale(size, size);
      const fits = grounds.filter(({ mid }) => contrastRatio(mid, denim) >= 1.35);
      const ground = pick(fits.length ? fits : grounds, a);
      const shows = tones.filter(({ mid }) => contrastRatio(mid, ground.mid) >= 1.45);
      const base = shows.length ? shows : [tone(contrastingColor(ground.mid, [pale, ink, bg], 2))];
      const from = Math.floor(b * base.length);
      const inks = [...base.slice(from), ...base.slice(0, from)];
      while (inks.length < 3) {
        const mixed = lerpColor(inks[0].mid, ground.mid, 0.2 + inks.length * 0.14);
        inks.push({ mid: mixed, light: lerpColor(mixed, pale, 0.4), deep: lerpColor(mixed, ink, 0.3) });
      }
      const leafColor = nearestHue(base.map(({ mid }) => mid), 130);
      const leaf = base.find(({ mid }) => mid === leafColor) ?? base[0];
      const flowers = inks.filter((candidate) => candidate !== leaf);
      const [first, second, third] = flowers.length >= 3 ? flowers : inks;
      const borders = tones.filter(({ mid }) => contrastRatio(mid, ground.mid) >= 1.3 && contrastRatio(mid, denim) >= 1.3);
      const border = borders.length ? pick(borders, c) : tone(contrastingColor(ground.mid, [pale, ink], 1.6));
      const round = index === 6 ? 0 : Math.floor(badge * BADGES.length);
      // Warm fur for the tiger where the palette has it
      const warmth = nearestHue(inks.map(({ mid }) => mid), 28);
      const fur = d < 0.75 ? (inks.find(({ mid }) => mid === warmth) ?? first) : first;
      const others = [second, third, first].filter((candidate) => candidate !== fur);
      const art: Art = {
        ctx,
        px: size,
        ground,
        a: index === 0 ? fur : first,
        b: index === 0 ? others[0] : second,
        c: index === 0 ? (e < 0.5 ? others[1] ?? others[0] : leaf) : third,
        green: leaf,
        dark: contrastRatio(ink, first.mid) >= 1.6 ? ink : lerpColor(ink, '#000000', 0.5),
        light: contrastRatio(pale, first.mid) >= 1.25 ? pale : first.light,
      };
      drawPatch(art, border, BADGES[round], PICTURES[index], shade, turn);
      ctx.restore();
    }
  },
};
