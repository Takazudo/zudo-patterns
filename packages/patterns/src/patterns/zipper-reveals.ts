import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, pictureTest, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'toothSize', label: 'Tooth Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'openness', label: 'Openness', min: 0.35, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'lining', label: 'Lining Print (small to bold)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.65 },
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
interface Spot {
  x: number;
  y: number;
}

/** Shortest side of the picture holds this much of the plane at granularity 1. */
const PITCH = 0.49;

// ── Linings ─────────────────────────────────────────────────────────────────

type Print = (ctx: Ctx, size: number, half: Spot, a: Tone, b: Tone, ground: string) => void;

/** Calls `draw` for a staggered grid that covers a box around (0, 0). */
function grid(half: Spot, dx: number, dy: number, draw: (x: number, y: number, i: number, row: number) => void) {
  const [cols, rows] = [Math.ceil(half.x / dx) + 1, Math.ceil(half.y / dy) + 1];
  for (let row = -rows; row <= rows; row++) {
    for (let i = -cols; i <= cols; i++) draw((i + (Math.abs(row) % 2) * 0.5) * dx, row * dy, i, row);
  }
}

const dots: Print = (ctx, s, half, a, b) => {
  for (const [parity, tone] of [[0, a], [1, b]] as const) {
    paint(ctx, tone.mid, () =>
      grid(half, s * 0.1, s * 0.075, (x, y, i, row) => {
        if (Math.abs(i + Math.floor(row / 2)) % 2 !== parity) return;
        ctx.moveTo(x + s * 0.027, y);
        ctx.arc(x, y, s * 0.027, 0, TAU);
      }));
  }
};

const stripes: Print = (ctx, s, half, a, b) => {
  const step = s * 0.075;
  const reach = half.x + half.y;
  for (const [parity, tone] of [[0, a], [1, b]] as const) {
    paint(ctx, tone.mid, () => {
      for (let i = -Math.ceil(reach / step); i * step < reach; i++) {
        if (Math.abs(i) % 2 !== parity) continue;
        const x = i * step;
        const w = step * (parity ? 0.24 : 0.5);
        ctx.moveTo(x - half.y, -half.y);
        ctx.lineTo(x - half.y + w, -half.y);
        ctx.lineTo(x + half.y + w, half.y);
        ctx.lineTo(x + half.y, half.y);
        ctx.closePath();
      }
    });
  }
};

const flowers: Print = (ctx, s, half, a, b, ground) => {
  grid(half, s * 0.15, s * 0.115, (x, y, i, row) => {
    const tone = Math.abs(i + row) % 2 ? a : b;
    const r = s * 0.026;
    paint(ctx, tone.mid, () => {
      for (let k = 0; k < 5; k++) {
        const t = (k / 5) * TAU + row;
        ctx.moveTo(x + Math.cos(t) * r * 1.25 + r, y + Math.sin(t) * r * 1.25);
        ctx.arc(x + Math.cos(t) * r * 1.25, y + Math.sin(t) * r * 1.25, r, 0, TAU);
      }
    });
    disc(ctx, ground, x, y, r * 0.72);
    paint(ctx, (tone === a ? b : a).deep, () => ctx.ellipse(x + s * 0.066, y + s * 0.03, r * 0.9, r * 0.42, 0.6, 0, TAU));
  });
};

const checks: Print = (ctx, s, half, a, b) => {
  const step = s * 0.085;
  const [cols, rows] = [Math.ceil(half.x / step), Math.ceil(half.y / step)];
  ctx.globalAlpha = 0.55;
  paint(ctx, a.mid, () => {
    for (let i = -cols; i <= cols; i++) ctx.rect((i - 0.25) * step, -half.y - step, step * 0.5, half.y * 2 + step * 2);
  });
  paint(ctx, a.mid, () => {
    for (let row = -rows; row <= rows; row++) ctx.rect(-half.x - step, (row - 0.25) * step, half.x * 2 + step * 2, step * 0.5);
  });
  ctx.globalAlpha = 1;
  paint(ctx, b.mid, () => {
    for (let i = -cols; i <= cols; i++) {
      for (let row = -rows; row <= rows; row++) {
        if (Math.abs(i + row) % 2) continue;
        ctx.moveTo((i + 0.5) * step + step * 0.12, (row + 0.5) * step);
        ctx.arc((i + 0.5) * step, (row + 0.5) * step, step * 0.12, 0, TAU);
      }
    }
  });
};

const waves: Print = (ctx, s, half, a, b) => {
  const step = s * 0.06;
  const long = s * 0.11;
  for (let row = -Math.ceil(half.y / step); row * step < half.y; row++) {
    stroke(ctx, (Math.abs(row) % 2 ? a : b).mid, s * 0.022, () => {
      const from = -Math.ceil(half.x / long) - 1;
      ctx.moveTo(from * long, row * step);
      for (let i = from; i * long < half.x; i++) {
        ctx.bezierCurveTo((i + 0.35) * long, (row - 0.75) * step, (i + 0.65) * long, (row + 0.75) * step, (i + 1) * long, row * step);
      }
    });
  }
};

const confetti: Print = (ctx, s, half, a, b) => {
  grid(half, s * 0.1, s * 0.085, (x, y, i, row) => {
    const pickOne = (((i * 5 + row * 3) % 4) + 4) % 4;
    const tone = pickOne % 2 ? a : b;
    const turn = i * 1.9 + row * 2.3;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    if (pickOne === 0) paint(ctx, tone.mid, () => spline(ctx, [[-0.036 * s, 0.026 * s, 1], [0, -0.036 * s, 1], [0.036 * s, 0.026 * s, 1]]));
    else if (pickOne === 1) stroke(ctx, tone.mid, s * 0.016, () => ctx.arc(0, 0, s * 0.026, 0, Math.PI));
    else if (pickOne === 2) paint(ctx, tone.mid, () => ctx.rect(-0.034 * s, -0.01 * s, 0.068 * s, 0.02 * s));
    else disc(ctx, tone.mid, 0, 0, s * 0.018);
    ctx.restore();
  });
};

const leaves: Print = (ctx, s, half, a, b) => {
  grid(half, s * 0.13, s * 0.08, (x, y, i, row) => {
    const tone = Math.abs(row) % 2 ? a : b;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.abs(i) % 2 ? 0.7 : -0.7);
    paint(ctx, tone.mid, () => spline(ctx, [[-0.052 * s, 0, 1], [0, -0.026 * s], [0.052 * s, 0, 1], [0, 0.026 * s]]));
    stroke(ctx, tone.light, s * 0.006, () => {
      ctx.moveTo(-0.045 * s, 0);
      ctx.lineTo(0.04 * s, 0);
    });
    ctx.restore();
  });
};

const PRINTS: readonly Print[] = [dots, flowers, stripes, waves, checks, leaves, confetti];

// ── Slider ──────────────────────────────────────────────────────────────────

/** Zip slider at (0, 0). The open side is +x; the puller hangs towards -x. One length unit is half its body. */
function drawSlider(ctx: Ctx, px: number, metal: Tone, tab: Tone, gap: string, ink: string, kind: number, swing: number) {
  ctx.save();
  ctx.globalAlpha = 0.26;
  ctx.translate(0.1, 0.16);
  paint(ctx, ink, () => spline(ctx, [[-0.95, -0.42], [0.5, -0.86], [0.95, -0.7], [0.62, 0], [0.95, 0.7], [0.5, 0.86], [-0.95, 0.42]]));
  ctx.restore();
  const body: Knot[] = [[-1.0, 0], [-0.88, -0.46], [-0.1, -0.68], [0.66, -0.9], [0.98, -0.7], [0.9, -0.3], [0.8, 0], [0.9, 0.3], [0.98, 0.7], [0.66, 0.9], [-0.1, 0.68], [-0.88, 0.46]];
  cut(ctx, metal.mid, gap, () => spline(ctx, body), 0.12);
  clipped(ctx, () => spline(ctx, body), () => {
    ctx.globalAlpha = 0.6;
    stroke(ctx, metal.deep, 0.34, () => {
      ctx.moveTo(-0.9, 0.52);
      ctx.quadraticCurveTo(0, 0.72, 0.9, 1.0);
    });
    ctx.globalAlpha = 1;
    stroke(ctx, metal.light, 0.1, () => {
      ctx.moveTo(-0.8, -0.32);
      ctx.quadraticCurveTo(0.1, -0.5, 0.82, -0.8);
    });
  });
  // Puller
  ctx.save();
  ctx.translate(-0.12, 0);
  ctx.rotate(Math.PI + swing);
  const shade = (draw: Trace) => {
    ctx.save();
    ctx.globalAlpha = 0.24;
    ctx.translate(-0.08, -0.16);
    paint(ctx, ink, draw);
    ctx.restore();
  };
  if (kind < 0.24) {
    // Long bar with a slot
    const bar = () => ctx.roundRect(0.1, -0.36, 2.3, 0.72, 0.32);
    shade(bar);
    cut(ctx, tab.mid, gap, bar, 0.1);
    paint(ctx, tab.deep, () => ctx.roundRect(1.62, -0.15, 0.52, 0.3, 0.15));
    stroke(ctx, tab.light, 0.08, () => {
      ctx.moveTo(0.5, 0.2);
      ctx.lineTo(1.4, 0.2);
    });
  } else if (kind < 0.46) {
    // Ring
    stroke(ctx, gap, 0.5, () => ctx.arc(1.25, 0, 0.78, 0, TAU));
    stroke(ctx, tab.mid, 0.34, () => ctx.arc(1.25, 0, 0.78, 0, TAU));
    stroke(ctx, tab.light, 0.08, () => ctx.arc(1.25, 0, 0.82, 0.5, 2.1));
    cut(ctx, metal.mid, gap, () => ctx.roundRect(0, -0.16, 0.62, 0.32, 0.14), 0.09);
  } else if (kind < 0.68) {
    // Drop
    const drop: Knot[] = [[0.2, -0.12, 1], [1.2, -0.42], [1.95, -0.56], [2.5, 0], [1.95, 0.56], [1.2, 0.42], [0.2, 0.12, 1]];
    shade(() => spline(ctx, drop));
    cut(ctx, tab.mid, gap, () => spline(ctx, drop), 0.1);
    disc(ctx, tab.deep, 1.9, 0, 0.24);
    stroke(ctx, tab.light, 0.08, () => {
      ctx.moveTo(0.8, 0.16);
      ctx.quadraticCurveTo(1.4, 0.34, 1.8, 0.4);
    });
  } else {
    // Tassel
    const cord = () => {
      ctx.moveTo(0.1, 0);
      ctx.quadraticCurveTo(0.5, swing * 0.4, 1.0, 0);
    };
    stroke(ctx, gap, 0.3, cord);
    stroke(ctx, tab.deep, 0.18, cord);
    const skirt: Knot[] = [[1.2, -0.2, 1], [1.9, -0.36], [2.7, -0.56, 1], [2.8, 0], [2.7, 0.56, 1], [1.9, 0.36], [1.2, 0.2, 1]];
    shade(() => spline(ctx, skirt));
    cut(ctx, tab.mid, gap, () => spline(ctx, skirt), 0.1);
    if (px > 7) {
      stroke(ctx, tab.deep, 0.06, () => {
        for (let i = -2; i <= 2; i++) {
          ctx.moveTo(1.5, i * 0.07);
          ctx.lineTo(2.68, i * 0.19);
        }
      });
    }
    cut(ctx, tab.light, gap, () => ctx.arc(1.12, 0, 0.27, 0, TAU), 0.09);
  }
  ctx.restore();
  // Bridge that holds the puller
  cut(ctx, metal.light, gap, () => ctx.roundRect(-0.42, -0.17, 0.78, 0.34, 0.16), 0.08);
}

interface Opening {
  from: number;
  to: number;
  half: number;
  rolls: number[];
}

// scheme-mode: semantic — bg is one of the cloths, the others, tapes, linings and metal come from fgColors
export const zipperReveals: PatternGenerator = {
  name: 'zipper-reveals',
  displayName: 'Zipper Reveals',
  description:
    'Big zippers curve across coloured cloth and stand partly open: interlocked metal teeth, sliders with pullers and tassels, and bright linings with dots, stripes, flowers and checks in every gap.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const toothSize = getParam(options, paramDefs, 'toothSize');
    const openness = getParam(options, paramDefs, 'openness');
    const liningScale = getParam(options, paramDefs, 'lining');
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
    const chroma = (color: string) => Math.max(...hexToRgb(color)) - Math.min(...hexToRgb(color));
    const greyest = pool.reduce((best, color) => (chroma(color) < chroma(best) ? color : best));
    const bgTone: Tone = { mid: bg, light: lerpColor(bg, pale, 0.4), deep: lerpColor(bg, contrastRatio(bg, ink) < 1.6 ? pale : ink, 0.24) };
    const cloths = pool.length < 4 ? [bgTone, tones[0], ...tones.slice(2, 3), tones[1]] : [...tones, bgTone];
    const paleTone: Tone = { mid: pale, light: pale, deep: lerpColor(pale, ink, 0.32) };

    const unit = Math.min(width, height) / granularity;
    const angle = (whole() < 0.5 ? -1 : 1) * (0.3 + whole() * 0.85);
    const [cos, sin] = [Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle))];
    const [reachU, reachV] = [(cos * width + sin * height) / 2 / unit, (sin * width + cos * height) / 2 / unit];
    const shows = pictureTest({ width, height }, { unit, angle });
    const [sway, phase, start, firstCloth] = [0.05 + whole() * 0.03, whole() * TAU, whole(), Math.floor(whole() * cloths.length)];

    // A tooth never gets smaller than a few pixels: a small zipper has fewer teeth instead.
    const tooth = Math.max(0.033 * toothSize, 6 / unit);
    const reach = tooth * 0.62;
    const tapeWide = Math.max(0.04, tooth * 1.35);
    const body = Math.max(0.05 * (0.55 + 0.45 * toothSize), tooth * 1.5);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(angle);
    ctx.scale(unit, unit);

    /** Middle line of a zipper, shared bend plus its own. */
    const lines = new Map<number, (u: number) => number>();
    const lineOf = (k: number) => {
      const known = lines.get(k);
      if (known) return known;
      const own = places(0, k);
      const [jitter, a, b, f] = [own() - 0.5, own() * TAU, own() * TAU, 2.2 + own() * 0.8];
      const line = (u: number) =>
        (k + start - 0.5 + jitter * 0.16) * PITCH + Math.sin(u * 1.5 + phase) * sway * 1.5 + Math.sin(u * f + a) * sway * 0.6 + Math.sin(u * 5.1 + b) * sway * 0.12;
      lines.set(k, line);
      return line;
    };
    const openingsOf = (k: number): Opening[] => {
      const long = 1.32;
      const shift = places(1, k)() * long;
      const list: Opening[] = [];
      for (let i = Math.floor((-reachU - shift) / long) - 1; i * long + shift < reachU + long; i++) {
        const rolls = Array.from({ length: 12 }, places(2, k, i));
        const length = (0.62 + 0.3 * rolls[0]) * (0.66 + 0.44 * openness);
        const from = i * long + shift + rolls[1] * (long - length - 0.3) + 0.15;
        list.push({ from, to: from + length, half: PITCH * (0.2 + 0.05 * rolls[2]) * (0.3 + 0.95 * openness), rolls });
      }
      return list;
    };
    const lens = ({ from, to, half }: Opening, u: number) => {
      const t = (u - from) / (to - from);
      return t <= 0 || t >= 1 ? 0 : half * Math.sin(Math.PI * t) ** 1.2 * (1 + 0.14 * Math.sin(TAU * t));
    };

    const [firstK, lastK] = [Math.floor(-reachV / PITCH) - 2, Math.ceil(reachV / PITCH) + 2];
    const step = Math.max(0.018, 2.5 / unit);
    const [firstU, lastU] = [Math.floor(-reachU / step) - 3, Math.ceil(reachU / step) + 3];

    // ── Cloth between the zippers
    for (let k = firstK; k <= lastK; k++) {
      const [upper, lower] = [lineOf(k), lineOf(k + 1)];
      const cloth = cloths[(((k + firstCloth) % cloths.length) + cloths.length) % cloths.length];
      const random = places(3, k);
      const weave = Math.floor(random() * 4);
      const panel = () => {
        for (let i = firstU; i <= lastU; i++) ctx.lineTo(i * step, upper(i * step) - 0.01);
        for (let i = lastU; i >= firstU; i--) ctx.lineTo(i * step, lower(i * step) + 0.01);
        ctx.closePath();
      };
      paint(ctx, cloth.mid, panel);
      const between = (u: number, t: number) => mix(upper(u), lower(u), t);
      const subtle = lerpColor(cloth.mid, cloth.deep, 0.32);
      ctx.save();
      ctx.beginPath();
      panel();
      ctx.clip();
      // A few long folds, and short ones where the cloth is pulled open
      const fold = (color: string, u0: number, t0: number, u1: number, t1: number, wide: number) => {
        const middle = (u0 + u1) / 2;
        if (!shows(middle, between(middle, (t0 + t1) / 2), Math.abs(u1 - u0) / 2 + 0.1)) return;
        paint(ctx, color, () => {
          for (const side of [-1, 1]) {
            for (let i = 0; i <= 12; i++) {
              const s = side < 0 ? i / 12 : 1 - i / 12;
              const u = mix(u0, u1, s);
              ctx.lineTo(u, between(u, mix(t0, t1, s * s)) + side * wide * Math.sin(Math.PI * Math.min(1, 0.1 + s * 0.9)) ** 0.8);
            }
          }
          ctx.closePath();
        });
      };
      for (let i = Math.floor(-reachU / 0.9) - 1; i * 0.9 < reachU + 0.9; i++) {
        const own = places(4, k, i);
        const [at, t0, long, bend] = [(i + own()) * 0.9, 0.36 + own() * 0.28, 0.5 + own() * 0.5, own() - 0.5];
        fold(own() < 0.5 ? subtle : lerpColor(cloth.mid, cloth.light, 0.4), at, t0, at + long, t0 + bend * 0.16, 0.009);
      }
      for (const [side, list] of [[1, openingsOf(k)], [-1, openingsOf(k + 1)]] as const) {
        for (const { from, to, half, rolls } of list) {
          const edge = (u: number) => (tapeWide + 0.05 + lens({ from, to, half, rolls }, u)) / PITCH;
          for (let i = 0; i < 4; i++) {
            for (const end of [0, 1]) {
              const u0 = end ? to - 0.02 - i * 0.05 : from + 0.02 + i * 0.05;
              const t0 = edge(u0) + 0.01;
              const long = (0.13 + 0.07 * ((i * 3 + end) % 4)) * (end ? 1 : -1);
              const t1 = t0 + 0.07 + 0.06 * i;
              fold(i % 2 ? lerpColor(cloth.mid, cloth.light, 0.35) : lerpColor(cloth.mid, cloth.deep, 0.24), u0, side > 0 ? t0 : 1 - t0, u0 + long, side > 0 ? t1 : 1 - t1, 0.009);
            }
          }
        }
      }
      const fine = Math.max(1, 0.0035 * unit) / unit;
      if (unit > 170 && weave < 3) {
        stroke(ctx, subtle, fine, () => {
          if (weave === 0) {
            // Corduroy
            const rows = Math.max(5, Math.round((PITCH * unit) / 13));
            for (let row = 1; row < rows; row++) {
              const from = Math.floor(firstU / 3) * 3;
              for (let i = from; i <= lastU; i += 3) {
                const u = i * step;
                if (i === from) ctx.moveTo(u, between(u, row / rows));
                else ctx.lineTo(u, between(u, row / rows));
              }
            }
          } else {
            // Twill, or quilted diamonds
            const pace = weave === 1 ? 0.03 : 0.13;
            for (const lean of weave === 1 ? [0.16] : [0.26, -0.26]) {
              for (let i = Math.floor((-reachU - 0.4) / pace); i * pace < reachU + 0.4; i++) {
                const u = i * pace;
                if (!shows(u, between(u, 0.5), PITCH)) continue;
                ctx.moveTo(u - lean, between(u - lean, 0));
                ctx.lineTo(u, between(u, 0.5));
                ctx.lineTo(u + lean, between(u + lean, 1));
              }
            }
          }
        });
      }
      ctx.restore();
    }

    // ── Zippers
    for (let k = firstK; k <= lastK; k++) {
      const line = lineOf(k);
      const openings = openingsOf(k);
      const look = places(5, k);
      const [tapeRoll, metalRoll, tabRoll] = [look(), look(), look()];
      const clothAt = (i: number) => cloths[(((i + firstCloth) % cloths.length) + cloths.length) % cloths.length].mid;
      const beside = [clothAt(k - 1), clothAt(k)];
      const apart = (list: readonly Tone[], from: readonly string[], ratio: number) =>
        list.filter(({ mid }) => from.every((color) => contrastRatio(mid, color) >= ratio));
      const all = [...tones, paleTone, tone(ink)];
      const tapes = [apart(all, beside, 1.5), apart(all, beside, 1.22), all].find((list) => list.length > 0) ?? all;
      const tape = pick(tapes, tapeRoll);
      const steel = tone(lerpColor(greyest, bg, 0.25));
      const brass = tone(nearestHue(pool, 44));
      const metals = apart([metalRoll < 0.5 ? steel : brass, metalRoll < 0.5 ? brass : steel, paleTone, tone(ink)], [tape.mid], 1.7);
      const metal = metals[0] ?? tone(contrastingColor(tape.mid, [pale, ink], 2));
      const tab = pick(apart(all, [metal.mid], 1.25).length ? apart(all, [metal.mid], 1.25) : all, tabRoll);
      const wideAt = (u: number) => openings.reduce((sum, opening) => sum + lens(opening, u), 0);
      const at = (u: number, side: number, away: number): Spot => {
        const slope = (line(u + 0.004) - line(u - 0.004)) / 0.008;
        const long = Math.hypot(1, slope);
        const off = side * (wideAt(u) + away);
        return { x: u - (slope / long) * off, y: line(u) + off / long };
      };
      const run = (side: number, away: number, from = firstU, to = lastU) => {
        for (let i = from; i <= to; i++) {
          const { x, y } = at(i * step, side, away);
          if (i === from) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
      };
      const back = (side: number, away: number, from = firstU, to = lastU) => {
        for (let i = to; i >= from; i--) {
          const { x, y } = at(i * step, side, away);
          ctx.lineTo(x, y);
        }
      };

      // Raised edge of the cloth beside the tape
      for (const side of [-1, 1]) {
        const cloth = cloths[(((k + (side < 0 ? -1 : 0) + firstCloth) % cloths.length) + cloths.length) % cloths.length];
        stroke(ctx, lerpColor(cloth.mid, cloth.light, 0.75), 0.02, () => run(side, tapeWide + 0.026));
        stroke(ctx, cloth.deep, Math.max(0.006, 1 / unit), () => run(side, tapeWide + 0.012));
        if (unit > 200) {
          stroke(ctx, contrastingColor(cloth.mid, [tape.mid, cloth.deep, pale], 1.6), Math.max(0.005, 1.1 / unit), () => {
            for (let i = Math.floor((firstU * step) / 0.031); i * 0.031 < lastU * step; i++) {
              const [from, to] = [at(i * 0.031, side, tapeWide + 0.038), at(i * 0.031 + 0.015, side, tapeWide + 0.038)];
              ctx.moveTo(from.x, from.y);
              ctx.lineTo(to.x, to.y);
            }
          });
        }
      }
      paint(ctx, tape.mid, () => {
        run(-1, tapeWide);
        back(1, tapeWide);
        ctx.closePath();
      });
      for (const side of [-1, 1]) stroke(ctx, tape.deep, Math.max(0.005, 0.9 / unit), () => run(side, tapeWide * 0.62));

      // Linings in the gaps
      for (const opening of openings) {
        const { from, to, half, rolls } = opening;
        const mid = { x: (from + to) / 2, y: line((from + to) / 2) };
        if (!shows(mid.x, mid.y, (to - from) / 2 + half)) continue;
        const [first, last] = [Math.floor(from / step), Math.ceil(to / step)];
        const hole = () => {
          run(-1, 0, first, last);
          back(1, 0, first, last);
          ctx.closePath();
        };
        const grounds = apart([paleTone, ...tones, bgTone], [tape.mid], 1.4);
        const ground = pick(grounds.length ? grounds : all, rolls[3] < 0.4 ? 0 : rolls[4]);
        const inks = apart([...tones, paleTone, bgTone], [ground.mid], 1.5);
        const [a, b] = [pick(inks.length ? inks : [tone(contrastingColor(ground.mid, [ink, pale], 2))], rolls[5]), pick(inks.length ? inks : [ground], rolls[6])];
        const index = (((k * 3 + Math.round(from / 1.32) * 2 + Math.floor(start * 7)) % PRINTS.length) + PRINTS.length) % PRINTS.length;
        paint(ctx, ground.mid, hole);
        ctx.save();
        ctx.beginPath();
        hole();
        ctx.clip();
        ctx.save();
        ctx.translate(mid.x, mid.y);
        ctx.rotate(Math.atan(line(mid.x + 0.01) - line(mid.x - 0.01)) + 0.25);
        PRINTS[index](ctx, Math.max(0.3 + liningScale * 0.72, 52 / unit), { x: (to - from) * 0.56, y: (to - from) * 0.3 + half }, a, a === b ? { ...b, mid: lerpColor(b.mid, ground.mid, 0.4) } : b, ground.mid);
        ctx.restore();
        // The cloth throws a shadow on the lining, and the lining sinks towards the middle
        ctx.globalAlpha = 0.16;
        for (const wide of [0.11, 0.06]) {
          stroke(ctx, ink, wide, () => run(-1, 0, first, last));
          stroke(ctx, ink, wide * 0.6, () => run(1, 0, first, last));
        }
        ctx.restore();
      }

      // Teeth: each side has its own row, half a step apart
      const head = tooth * 0.285;
      for (const [color, dx, dy, grow] of [[ink, 0.1, 0.16, 1], [metal.deep, 0, 0, 1], [metal.mid, -0.03, -0.09, 0.82], [metal.light, -0.05, -0.16, 0.3]] as const) {
        if (grow === 0.3 && tooth * unit < 9) continue;
        ctx.save();
        if (color === ink && dx > 0) ctx.globalAlpha = 0.3;
        ctx.fillStyle = color;
        ctx.beginPath();
        for (const side of [-1, 1]) {
          for (let i = Math.floor(-reachU / tooth) - 1; i * tooth < reachU + tooth; i++) {
            const u = (i + (side > 0 ? 0.5 : 0)) * tooth;
            const root = at(u, side, reach * 0.9);
            if (!shows(root.x, root.y, tooth * 2)) continue;
            const [before, after] = [at(u - 0.006, side, 0), at(u + 0.006, side, 0)];
            const long = Math.hypot(after.x - before.x, after.y - before.y) || 1;
            const [tx, ty] = [(after.x - before.x) / long, (after.y - before.y) / long];
            const [nx, ny] = [ty * side, -tx * side];
            const p = (along: number, out: number): [number, number] => [
              root.x + tx * along * grow + nx * out + dx * tooth,
              root.y + ty * along * grow + ny * out + dy * tooth,
            ];
            const tip = reach * 1.85 * (grow < 1 ? 0.96 : 1);
            const foot = reach * (grow < 1 ? 0.06 : -0.12);
            ctx.moveTo(...p(-head * 0.8, foot));
            ctx.lineTo(...p(-head * 0.72, tip * 0.5));
            ctx.quadraticCurveTo(...p(-head * 1.25, tip * 0.98), ...p(-head * 0.5, tip));
            ctx.lineTo(...p(head * 0.5, tip));
            ctx.quadraticCurveTo(...p(head * 1.25, tip * 0.98), ...p(head * 0.72, tip * 0.5));
            ctx.lineTo(...p(head * 0.8, foot));
            ctx.closePath();
          }
        }
        ctx.fill();
        ctx.restore();
      }

      // A slider at both ends of every gap
      for (const { from, to, rolls } of openings) {
        for (const [u, facing, kind, swing] of [[from, 1, rolls[7], rolls[8]], [to, -1, rolls[9], rolls[10]]] as const) {
          const spot = { x: u + facing * 0.012, y: line(u) };
          if (!shows(spot.x, spot.y, body * 4)) continue;
          ctx.save();
          ctx.translate(spot.x, spot.y);
          ctx.rotate(Math.atan((line(u + 0.01) - line(u - 0.01)) / 0.02) + (facing < 0 ? Math.PI : 0));
          ctx.scale(body, body);
          drawSlider(ctx, body * unit, metal, tab, bg, ink, kind, (swing - 0.5) * 1.5);
          ctx.restore();
        }
      }
    }
    ctx.restore();
  },
};
