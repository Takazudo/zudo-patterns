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
  blobPoints,
  contrastingColor,
  forkPlaces,
  nearestHue,
  pictureTest,
  traceClosedPath,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'eggSize', label: 'Egg Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'speckle', label: 'Speckles', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'nests', label: 'Nests', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Side of one compartment, as a share of the canvas's short side. */
const CELL = 0.29;
/** Breadth and height of one block of trays, in compartments. */
const [BLOCK_W, BLOCK_H] = [4, 3];
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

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

const oval = (ctx: Ctx, fill: string, x: number, y: number, rx: number, ry: number, turn = 0) =>
  shape(ctx, fill, () => ctx.ellipse(x, y, rx, ry, turn, 0, TAU));

// ── Eggs ────────────────────────────────────────────────────────────────────

interface Egg {
  base: string;
  /** Marks that lie deep in the shell, and marks on top. */
  faint: string;
  mark: string;
  second: string;
  kind: number;
  /** Half the breadth of an egg that is 1 high to each side. */
  wide: number;
  /** How much one end is thicker than the other. */
  point: number;
  seed: number;
}

/** Half breadth at height `y`; the thick end is at y = 1. */
const breadth = (egg: Egg, y: number) => egg.wide * Math.sqrt(Math.max(0, 1 - y * y)) * (1 + egg.point * y);

function traceEgg(ctx: Ctx, egg: Egg) {
  for (let i = 0; i <= 40; i++) {
    const a = (i / 40) * TAU;
    const y = Math.cos(a);
    const x = egg.wide * Math.sin(a) * (1 + egg.point * y);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

type Marking = (ctx: Ctx, egg: Egg, rand: Rand, amount: number, px: number) => void;

/** A random place on the shell. Higher `crowd` moves it towards the thick end. */
function spot(egg: Egg, rand: Rand, crowd: number): Dot {
  const [a, b] = rolls(rand, 2);
  const y = 1 - 1.96 * a ** crowd;
  return [(b * 2 - 1) * breadth(egg, y) * 0.98, y];
}

function specks(ctx: Ctx, egg: Egg, rand: Rand, color: string, count: number, r0: number, r1: number, crowd: number, px: number) {
  shape(ctx, color, () => {
    for (let i = 0; i < count; i++) {
      const [x, y] = spot(egg, rand, crowd);
      const [size, turn, long] = rolls(rand, 3);
      const r = Math.max(mix(r0, r1, size * size), 0.55 * px);
      ctx.moveTo(x + r, y);
      ctx.ellipse(x, y, r, r * mix(0.55, 1, long), turn < 0.5 ? 0 : 0.8, 0, TAU);
    }
  });
}

function blots(ctx: Ctx, egg: Egg, rand: Rand, color: string, count: number, r0: number, r1: number, crowd: number) {
  shape(ctx, color, () => {
    for (let i = 0; i < count; i++) {
      const [x, y] = spot(egg, rand, crowd);
      const r = mix(r0, r1, rand());
      traceClosedPath(ctx, blobPoints(rand, { x, y, rx: r, ry: r * 0.8, points: 7, irregularity: 0.42 }));
    }
  });
}

/** Lines that wander over the shell like ink. */
function scrawl(ctx: Ctx, egg: Egg, rand: Rand, color: string, count: number, width: number, long: number, wild: number, crowd: number) {
  stroke(ctx, color, width, () => {
    for (let i = 0; i < count; i++) {
      let [x, y] = spot(egg, rand, crowd);
      let heading = rand() * TAU;
      ctx.moveTo(x, y);
      for (let k = 0; k < 9; k++) {
        heading += (rand() - 0.5) * wild;
        const [cx, cy] = [x, y];
        x += Math.cos(heading) * long;
        y += Math.sin(heading) * long;
        ctx.quadraticCurveTo(cx, cy, (cx + x) / 2, (cy + y) / 2);
      }
    }
  });
}

const MARKINGS: readonly Marking[] = [
  // Fine speckles that gather at the thick end.
  (ctx, egg, rand, amount, px) => {
    specks(ctx, egg, rand, egg.faint, 60 * amount, 0.02, 0.06, 1.6, px);
    specks(ctx, egg, rand, egg.mark, 190 * amount, 0.012, 0.045, 2, px);
  },
  // Big blots in two depths.
  (ctx, egg, rand, amount, px) => {
    blots(ctx, egg, rand, egg.faint, 16 * amount, 0.07, 0.16, 1.4);
    blots(ctx, egg, rand, egg.mark, 24 * amount, 0.05, 0.15, 1.8);
    specks(ctx, egg, rand, egg.mark, 40 * amount, 0.012, 0.035, 1.2, px);
  },
  // A wreath around the thick end.
  (ctx, egg, rand, amount, px) => {
    for (const color of [egg.faint, egg.mark]) {
      shape(ctx, color, () => {
        for (let i = 0; i < 46 * amount; i++) {
          const [a, b, c] = rolls(rand, 3);
          const y = 0.52 + (b - 0.5) * 0.26;
          const x = (a * 2 - 1) * breadth(egg, y);
          const r = mix(0.03, 0.085, c);
          ctx.moveTo(x + r, y + (1 - (x / egg.wide) ** 2) * 0.1);
          ctx.ellipse(x, y + (1 - (x / egg.wide) ** 2) * 0.1, r, r * 0.8, 0, 0, TAU);
        }
      });
    }
    specks(ctx, egg, rand, egg.mark, 34 * amount, 0.012, 0.04, 1.1, px);
  },
  // Scribbles like loose handwriting.
  (ctx, egg, rand, amount, px) => {
    scrawl(ctx, egg, rand, egg.faint, 7 * amount, Math.max(0.035, px), 0.13, 2.4, 1.3);
    scrawl(ctx, egg, rand, egg.mark, 13 * amount, Math.max(0.024, px), 0.12, 2.8, 1.5);
    specks(ctx, egg, rand, egg.mark, 22 * amount, 0.02, 0.05, 1.6, px);
  },
  // Streaks from end to end.
  (ctx, egg, rand, amount, px) => {
    for (const [color, count, width] of [[egg.faint, 20, 0.05], [egg.mark, 38, 0.026]] as const) {
      stroke(ctx, color, Math.max(width, px), () => {
        for (let i = 0; i < count * amount; i++) {
          const [x, y] = spot(egg, rand, 1.4);
          const long = mix(0.12, 0.42, rand());
          const s = x / (breadth(egg, y) || 1);
          ctx.moveTo(x, y);
          ctx.quadraticCurveTo(s * breadth(egg, y - long / 2), y - long / 2, s * breadth(egg, Math.max(-0.98, y - long)), Math.max(-0.98, y - long));
        }
      });
    }
  },
  // A plain shell with only a breath of a second colour.
  (ctx, egg, rand, amount, px) => {
    const glow = ctx.createRadialGradient(0, 0.7, 0, 0, 0.7, 1.1);
    glow.addColorStop(0, withAlpha(egg.second, 0.45 * amount));
    glow.addColorStop(1, withAlpha(egg.second, 0));
    ctx.fillStyle = glow;
    ctx.fillRect(-1, -1, 2, 2);
    specks(ctx, egg, rand, egg.faint, 12 * amount, 0.01, 0.025, 1, px);
  },
  // Marble veins.
  (ctx, egg, rand, amount, px) => {
    scrawl(ctx, egg, rand, egg.faint, 14 * amount, Math.max(0.085, px), 0.17, 1.1, 1.1);
    scrawl(ctx, egg, rand, egg.mark, 8 * amount, Math.max(0.02, px), 0.18, 1, 1.1);
  },
  // A dark cap that breaks up into freckles.
  (ctx, egg, rand, amount, px) => {
    shape(ctx, egg.mark, () => traceClosedPath(ctx, blobPoints(rand, { x: 0, y: 1, rx: egg.wide * 1.1, ry: mix(0.24, 0.52, amount), points: 15, irregularity: 0.22 })));
    blots(ctx, egg, rand, egg.mark, 26 * amount, 0.025, 0.08, 2.3);
    specks(ctx, egg, rand, egg.mark, 70 * amount, 0.012, 0.04, 1.7, px);
  },
  // Few round spots, large and calm.
  (ctx, egg, rand, amount, px) => {
    specks(ctx, egg, rand, egg.faint, 14 * amount, 0.07, 0.12, 1.2, px);
    specks(ctx, egg, rand, egg.mark, 26 * amount, 0.05, 0.12, 1.5, px);
  },
  // Commas and hooks, like the signs of an unknown language.
  (ctx, egg, rand, amount, px) => {
    stroke(ctx, egg.mark, Math.max(0.042, px), () => {
      for (let i = 0; i < 26 * amount; i++) {
        const [x, y] = spot(egg, rand, 1.4);
        const [turn, size, open] = rolls(rand, 3);
        const r = mix(0.04, 0.1, size);
        ctx.moveTo(x + Math.cos(turn * TAU) * r, y + Math.sin(turn * TAU) * r);
        ctx.arc(x, y, r, turn * TAU, turn * TAU + mix(1.4, 4.4, open));
      }
    });
    specks(ctx, egg, rand, egg.faint, 30 * amount, 0.02, 0.05, 1.2, px);
  },
  // Dense freckles that almost hide the ground.
  (ctx, egg, rand, amount, px) => {
    specks(ctx, egg, rand, egg.faint, 170 * amount, 0.03, 0.075, 1, px);
    specks(ctx, egg, rand, egg.mark, 200 * amount, 0.014, 0.045, 1.15, px);
  },
  // Washed bands across.
  (ctx, egg, rand, amount, px) => {
    for (let i = 0; i < 5; i++) {
      const [at, thick] = rolls(rand, 2);
      if (i > 5 * amount) continue;
      const y = 0.78 - i * 0.3 + (at - 0.5) * 0.12;
      stroke(ctx, i % 2 ? egg.faint : withAlpha(egg.mark, 0.62), mix(0.05, 0.13, thick), () => {
        ctx.moveTo(-1, y - 0.06);
        ctx.quadraticCurveTo(0, y + 0.18, 1, y - 0.06);
      });
    }
    specks(ctx, egg, rand, egg.mark, 26 * amount, 0.015, 0.045, 1.2, px);
  },
];

interface Tones {
  ink: string;
  shade: string;
  pale: string;
  wood: string;
  woodDark: string;
  woodLight: string;
  brights: string[];
  leaf: string;
  straw: string;
  mud: string;
  paper: string;
  shells: string[];
}

/** One egg with its soft shadow. `turn` is the direction of the thin end, 0 is up. */
function drawEgg(ctx: Ctx, tones: Tones, egg: Egg, x: number, y: number, r: number, turn: number, amount: number, unit: number, shadow = true) {
  const px = 1 / (r * unit);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(r, r);
  const sides = [Math.sin(turn), Math.cos(turn)];
  if (shadow) {
    for (const [grow, alpha] of [[1.16, 0.16], [1.06, 0.22]]) {
      ctx.save();
      ctx.translate(0.09, 0.15);
      ctx.rotate(turn);
      ctx.scale(grow, grow);
      shape(ctx, withAlpha(tones.shade, alpha), () => traceEgg(ctx, egg));
      ctx.restore();
    }
  }
  ctx.save();
  ctx.rotate(turn);
  shape(ctx, egg.base, () => traceEgg(ctx, egg));
  ctx.beginPath();
  traceEgg(ctx, egg);
  ctx.clip();
  if (px < 0.16) MARKINGS[egg.kind](ctx, egg, createRandom(egg.seed), amount * (px > 0.055 ? 0.5 : 1), px);
  ctx.rotate(-turn);
  // Light falls from the upper left, whichever way the egg lies.
  const round = ctx.createRadialGradient(-0.26, -0.34, 0.12, -0.08, -0.1, 1.12);
  round.addColorStop(0, withAlpha(tones.shade, 0));
  round.addColorStop(0.55, withAlpha(tones.shade, 0.06));
  round.addColorStop(1, withAlpha(tones.shade, 0.52));
  ctx.fillStyle = round;
  ctx.fillRect(-1.2, -1.2, 2.4, 2.4);
  ctx.restore();
  oval(ctx, withAlpha(tones.pale, 0.72), -0.25 - 0.12 * Math.abs(sides[0]), -0.36 * Math.max(0.55, Math.abs(sides[1])), 0.13, 0.085, -0.7);
  ctx.restore();
}

// ── What the eggs lie on ────────────────────────────────────────────────────

function cotton(ctx: Ctx, tones: Tones, x: number, y: number, r: number, rand: Rand, ground: string) {
  const puffs = 9;
  const white = contrastingColor(ground, [tones.pale, lerpColor(tones.pale, ground, 0.3)], 1.1);
  const list = Array.from({ length: puffs }, (_, i) => {
    const [a, b] = rolls(rand, 2);
    const turn = ((i + a * 0.6) / puffs) * TAU;
    return [x + Math.cos(turn) * r * 0.76, y + Math.sin(turn) * r * 0.76, r * mix(0.32, 0.5, b)] as const;
  });
  shape(ctx, withAlpha(tones.shade, 0.2), () => {
    for (const [cx, cy, cr] of list) {
      ctx.moveTo(cx + cr * 1.1, cy + cr * 0.16);
      ctx.arc(cx + cr * 0.06, cy + cr * 0.16, cr * 1.04, 0, TAU);
    }
  });
  shape(ctx, white, () => {
    ctx.moveTo(x + r * 0.86, y);
    ctx.arc(x, y, r * 0.86, 0, TAU);
    for (const [cx, cy, cr] of list) {
      ctx.moveTo(cx + cr, cy);
      ctx.arc(cx, cy, cr, 0, TAU);
    }
  });
  stroke(ctx, withAlpha(lerpColor(white, tones.ink, 0.45), 0.55), r * 0.03, () => {
    for (const [i, [cx, cy, cr]] of list.entries()) {
      const a = (i / puffs) * TAU + 2.2;
      ctx.moveTo(cx + Math.cos(a) * cr * 0.62, cy + Math.sin(a) * cr * 0.62);
      ctx.arc(cx, cy, cr * 0.62, a, a + 1.5);
    }
  });
}

/** A small feather that lies along +x, 1 long to each side. */
function plume(ctx: Ctx, color: string, dark: string, line: number) {
  shape(ctx, color, () => {
    ctx.moveTo(-0.62, 0);
    ctx.bezierCurveTo(-0.4, -0.36, 0.4, -0.42, 1, -0.06);
    ctx.bezierCurveTo(0.6, 0.3, -0.2, 0.36, -0.62, 0);
  });
  stroke(ctx, dark, Math.max(0.05, line), () => {
    ctx.moveTo(-1, 0.06);
    ctx.quadraticCurveTo(0, -0.05, 0.92, -0.05);
  });
  stroke(ctx, dark, Math.max(0.03, line), () => {
    for (const at of [-0.2, 0.1, 0.4]) {
      ctx.moveTo(at, -0.03);
      ctx.lineTo(at + 0.22, -0.22);
      ctx.moveTo(at, -0.03);
      ctx.lineTo(at + 0.2, 0.18);
    }
  });
}

// ── Nests, about 1 in radius. Every kind is built in its own way. ───────────

type Build = (ctx: Ctx, tones: Tones, rand: Rand, line: number) => void;

/** Strands that lie around the ring, one over the other. */
function strands(ctx: Ctx, rand: Rand, colors: readonly string[], count: number, width: number, from: number, to: number, stray: number, curve: number) {
  ctx.lineCap = 'round';
  for (let i = 0; i < count; i++) {
    const [a, r, long, lean, tone, w] = rolls(rand, 6);
    const angle = a * TAU;
    const radius = mix(from, to, Math.sqrt(r));
    const half = mix(0.16, 0.42, long);
    const tilt = (lean - 0.5) * stray;
    const at = (t: number, bow: number): Dot => {
      const [px, py] = [Math.cos(angle) * radius, Math.sin(angle) * radius];
      const [tx, ty] = [-Math.sin(angle + tilt), Math.cos(angle + tilt)];
      return [px + tx * t * half + Math.cos(angle) * bow, py + ty * t * half + Math.sin(angle) * bow];
    };
    ctx.strokeStyle = pick(colors, tone);
    ctx.lineWidth = width * mix(0.6, 1.2, w);
    ctx.beginPath();
    ctx.moveTo(...at(-1, -half * curve));
    ctx.quadraticCurveTo(...at(0, half * curve), ...at(1, -half * curve));
    ctx.stroke();
  }
}

const hollow = (ctx: Ctx, tones: Tones, color: string, r = 0.62) => {
  oval(ctx, lerpColor(color, tones.ink, 0.62), 0, 0, r, r);
  oval(ctx, lerpColor(color, tones.ink, 0.36), 0.03, 0.05, r * 0.86, r * 0.84);
};

const NESTS: readonly Build[] = [
  // Crossed twigs.
  (ctx, tones, rand, line) => {
    const tonesOf = [0.55, 0.3, 0.1].map((t) => lerpColor(tones.wood, tones.ink, t));
    oval(ctx, tonesOf[0], 0, 0, 0.9, 0.9);
    hollow(ctx, tones, tones.wood);
    const count = line > 0.03 ? 60 : 120;
    strands(ctx, rand, [tonesOf[0]], count * 0.5, Math.max(0.07, line * 1.4), 0.62, 0.98, 1.3, 0.2);
    strands(ctx, rand, [tonesOf[1], tones.wood, lerpColor(tones.wood, tones.pale, 0.3)], count, Math.max(0.045, line * 1.2), 0.6, 1, 1.1, 0.24);
  },
  // A smooth cup of grass.
  (ctx, tones, rand, line) => {
    oval(ctx, lerpColor(tones.straw, tones.ink, 0.42), 0, 0, 0.92, 0.92);
    hollow(ctx, tones, tones.straw);
    const count = line > 0.03 ? 80 : 190;
    strands(ctx, rand, [lerpColor(tones.straw, tones.ink, 0.35), tones.straw, lerpColor(tones.straw, tones.pale, 0.45), lerpColor(tones.straw, tones.leaf, 0.35)], count, Math.max(0.026, line), 0.56, 0.95, 0.35, 0.42);
    strands(ctx, rand, [lerpColor(tones.straw, tones.pale, 0.3)], 14, Math.max(0.022, line), 0.86, 1.02, 2.4, 0.4);
  },
  // Pellets of mud.
  (ctx, tones, rand, line) => {
    oval(ctx, lerpColor(tones.mud, tones.ink, 0.5), 0, 0, 0.93, 0.93);
    for (const [ring, r, count] of [[0.88, 0.13, 26], [0.75, 0.115, 23], [0.63, 0.1, 21]]) {
      for (let i = 0; i < count; i++) {
        const [a, tone, size] = rolls(rand, 3);
        const angle = ((i + (a - 0.5) * 0.5) / count) * TAU;
        const [x, y] = [Math.cos(angle) * ring, Math.sin(angle) * ring];
        const cr = r * mix(0.8, 1.15, size);
        oval(ctx, lerpColor(tones.mud, tones.ink, 0.45), x + 0.015, y + 0.025, cr, cr * 0.86, angle);
        oval(ctx, lerpColor(tones.mud, tone < 0.5 ? tones.pale : tones.ink, tone < 0.5 ? tone * 0.5 : (tone - 0.5) * 0.4), x, y, cr * 0.9, cr * 0.76, angle);
      }
    }
    hollow(ctx, tones, tones.mud, 0.56);
    strands(ctx, rand, [tones.straw, lerpColor(tones.straw, tones.pale, 0.4)], line > 0.03 ? 16 : 34, Math.max(0.022, line), 0.3, 0.6, 0.7, 0.35);
  },
  // Cushions of moss with lichen.
  (ctx, tones, rand, line) => {
    const base = tones.leaf;
    for (const [ring, r, count, dark] of [[0.84, 0.2, 22, 0.42], [0.74, 0.17, 20, 0.12]]) {
      for (let i = 0; i < count; i++) {
        const [a, tone, size] = rolls(rand, 3);
        const angle = ((i + (a - 0.5) * 0.6) / count) * TAU;
        const cr = r * mix(0.75, 1.1, size);
        shape(ctx, lerpColor(lerpColor(base, tones.ink, dark), tones.straw, tone * 0.35), () =>
          traceClosedPath(ctx, blobPoints(rand, { x: Math.cos(angle) * ring, y: Math.sin(angle) * ring, rx: cr, points: 9, irregularity: 0.22 })),
        );
      }
    }
    if (line < 0.045) {
      strands(ctx, rand, [lerpColor(base, tones.pale, 0.42), lerpColor(base, tones.ink, 0.5)], 150, Math.max(0.018, line * 0.9), 0.62, 0.98, 3, 0.3);
    }
    hollow(ctx, tones, base, 0.6);
    for (let i = 0; i < 15; i++) {
      const [a, b, c] = rolls(rand, 3);
      const [angle, ring] = [a * TAU, mix(0.7, 0.96, b)];
      oval(ctx, c < 0.6 ? tones.pale : tones.brights[0], Math.cos(angle) * ring, Math.sin(angle) * ring, mix(0.025, 0.05, c), mix(0.025, 0.045, c));
    }
  },
  // A soft lining of feathers.
  (ctx, tones, rand, line) => {
    oval(ctx, lerpColor(tones.straw, tones.ink, 0.5), 0, 0, 0.88, 0.88);
    strands(ctx, rand, [lerpColor(tones.straw, tones.ink, 0.3), tones.straw], line > 0.03 ? 40 : 80, Math.max(0.03, line), 0.72, 0.98, 0.7, 0.35);
    hollow(ctx, tones, tones.straw, 0.6);
    const colors = [tones.pale, lerpColor(tones.pale, tones.brights[0], 0.4), lerpColor(tones.pale, tones.ink, 0.28)];
    for (let i = 0; i < 22; i++) {
      const [a, lean, tone, size] = rolls(rand, 4);
      const angle = ((i + a * 0.6) / 22) * TAU;
      const color = pick(colors, tone);
      ctx.save();
      ctx.translate(Math.cos(angle) * 0.7, Math.sin(angle) * 0.7);
      ctx.rotate(angle + Math.PI / 2 + 0.75 + (lean - 0.5) * 0.5);
      ctx.scale(mix(0.2, 0.28, size), mix(0.2, 0.28, size));
      plume(ctx, color, lerpColor(color, tones.ink, 0.38), line * 4);
      ctx.restore();
    }
  },
  // A ring of pebbles and shells on sand.
  (ctx, tones, rand) => {
    const sand = lerpColor(tones.straw, tones.pale, 0.5);
    shape(ctx, lerpColor(sand, tones.ink, 0.18), () => traceClosedPath(ctx, blobPoints(rand, { x: 0, y: 0, rx: 0.98, points: 14, irregularity: 0.07 })));
    oval(ctx, lerpColor(sand, tones.ink, 0.34), 0, 0, 0.6, 0.6);
    oval(ctx, sand, 0.02, 0.04, 0.54, 0.52);
    for (const [ring, count, r] of [[0.84, 21, 0.105], [0.68, 19, 0.088]]) {
      for (let i = 0; i < count; i++) {
        const [a, tone, size, turn] = rolls(rand, 4);
        const angle = ((i + (a - 0.5) * 0.5) / count) * TAU;
        const [x, y] = [Math.cos(angle) * ring, Math.sin(angle) * ring];
        const cr = r * mix(0.8, 1.2, size);
        const stone = tone < 0.3 ? tones.pale : lerpColor(pick([tones.ink, tones.mud, ...tones.brights], tone), tones.pale, 0.45);
        oval(ctx, withAlpha(tones.shade, 0.3), x + 0.015, y + 0.03, cr, cr * 0.8, turn * 3);
        oval(ctx, stone, x, y, cr, cr * 0.78, turn * 3);
        oval(ctx, withAlpha(tones.pale, 0.5), x - cr * 0.25, y - cr * 0.28, cr * 0.34, cr * 0.2, turn);
      }
    }
  },
  // Reeds woven over and under.
  (ctx, tones, _rand, line) => {
    oval(ctx, lerpColor(tones.straw, tones.ink, 0.55), 0, 0, 0.95, 0.95);
    hollow(ctx, tones, tones.straw, 0.58);
    const spokes = 24;
    [0.9, 0.79, 0.68, 0.58].forEach((ring, row) => {
      for (let i = 0; i < spokes; i++) {
        if ((i + row) % 2) continue;
        const a = (i / spokes) * TAU;
        stroke(ctx, lerpColor(tones.straw, tones.ink, 0.35), 0.11, () => ctx.arc(0, 0.012, ring, a, a + (TAU / spokes) * 1.25));
        stroke(ctx, row % 2 ? tones.straw : lerpColor(tones.straw, tones.pale, 0.35), 0.08, () => ctx.arc(0, 0, ring, a, a + (TAU / spokes) * 1.2));
      }
    });
    stroke(ctx, lerpColor(tones.straw, tones.wood, 0.5), Math.max(0.03, line), () => ctx.arc(0, 0, 0.97, 0, TAU));
  },
];

/** A wet chick that looks out of the lower half of its shell. */
function drawChick(ctx: Ctx, tones: Tones, egg: Egg, down: string, x: number, y: number, r: number, face: number, amount: number, unit: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(r * face, r);
  const px = 1 / (r * unit);
  oval(ctx, withAlpha(tones.shade, 0.28), 0.1, 0.5, 0.86, 0.6);
  const dark = lerpColor(down, tones.ink, 0.35);
  // Body, wing stubs and head with ruffled down.
  stroke(ctx, dark, Math.max(0.05, px), () => {
    for (let i = 0; i < 17; i++) {
      const a = Math.PI * (1.02 + (i / 16) * 0.96);
      ctx.moveTo(Math.cos(a) * 0.5, -0.36 + Math.sin(a) * 0.5);
      ctx.lineTo(Math.cos(a + 0.08) * 0.63, -0.36 + Math.sin(a + 0.08) * 0.63);
    }
  });
  oval(ctx, down, 0, 0.16, 0.56, 0.5);
  oval(ctx, down, 0.02, -0.36, 0.54, 0.52);
  oval(ctx, lerpColor(down, tones.pale, 0.45), 0.16, -0.24, 0.32, 0.3);
  const beak = contrastingColor(down, [nearestHue(tones.brights, 28), tones.ink, tones.pale], 1.5);
  shape(ctx, beak, () => {
    ctx.moveTo(0.34, -0.44);
    ctx.lineTo(0.86, -0.38);
    ctx.lineTo(0.36, -0.2);
  });
  shape(ctx, lerpColor(beak, tones.ink, 0.35), () => {
    ctx.moveTo(0.36, -0.26);
    ctx.lineTo(0.72, -0.16);
    ctx.lineTo(0.34, -0.12);
  });
  oval(ctx, tones.ink, 0.13, -0.46, 0.1, 0.115);
  oval(ctx, tones.pale, 0.16, -0.5, 0.035, 0.04);
  // The broken shell in front.
  const teeth = [[-0.8, 0.02], [-0.6, 0.24], [-0.42, 0.04], [-0.2, 0.28], [0.02, 0.08], [0.24, 0.3], [0.44, 0.06], [0.6, 0.24], [0.8, 0.0]] as const;
  const bowl = () => {
    teeth.forEach(([tx, ty], i) => (i === 0 ? ctx.moveTo(tx, ty) : ctx.lineTo(tx, ty)));
    ctx.bezierCurveTo(0.86, 0.66, 0.44, 1.02, 0, 1.02);
    ctx.bezierCurveTo(-0.44, 1.02, -0.86, 0.66, -0.8, 0.02);
  };
  shape(ctx, egg.base, bowl);
  ctx.save();
  ctx.beginPath();
  bowl();
  ctx.clip();
  if (px < 0.1) MARKINGS[egg.kind](ctx, { ...egg, wide: 0.86, point: 0 }, createRandom(egg.seed), amount * 0.7, px);
  const round = ctx.createRadialGradient(-0.3 * face, 0.3, 0.1, 0, 0.4, 0.95);
  round.addColorStop(0.3, withAlpha(tones.shade, 0));
  round.addColorStop(1, withAlpha(tones.shade, 0.45));
  ctx.fillStyle = round;
  ctx.fillRect(-1, -0.2, 2, 1.4);
  ctx.restore();
  stroke(ctx, lerpColor(egg.base, tones.pale, 0.6), Math.max(0.05, px), () => teeth.forEach(([tx, ty], i) => (i === 0 ? ctx.moveTo(tx, ty) : ctx.lineTo(tx, ty))));
  ctx.restore();
}

type Role = 'nest' | 'one' | 'row' | 'four' | 'giant';
interface Tray {
  x: number;
  y: number;
  w: number;
  h: number;
  role: Role;
}
/** Two ways to divide a block of 4 by 3 compartments. Mirrored, they give eight. */
const PLANS: readonly (readonly Tray[])[] = [
  [
    { x: 0, y: 0, w: 2, h: 2, role: 'nest' },
    { x: 2, y: 0, w: 2, h: 1, role: 'row' },
    { x: 2, y: 1, w: 1, h: 1, role: 'one' },
    { x: 3, y: 1, w: 1, h: 2, role: 'giant' },
    { x: 0, y: 2, w: 1, h: 1, role: 'one' },
    { x: 1, y: 2, w: 2, h: 1, role: 'row' },
  ],
  [
    { x: 0, y: 0, w: 1, h: 2, role: 'giant' },
    { x: 1, y: 0, w: 1, h: 1, role: 'one' },
    { x: 2, y: 0, w: 2, h: 2, role: 'nest' },
    { x: 1, y: 1, w: 1, h: 1, role: 'one' },
    { x: 0, y: 2, w: 2, h: 1, role: 'row' },
    { x: 2, y: 2, w: 1, h: 1, role: 'one' },
    { x: 3, y: 2, w: 1, h: 1, role: 'one' },
  ],
];

// scheme-mode: semantic — trays and linings in the foreground colours, egg shells in pale tints of them
export const birdEggCollection: PatternGenerator = {
  name: 'bird-egg-collection',
  displayName: 'Bird Egg Collection',
  description:
    'Speckled, streaked and scribbled bird eggs on cotton in wooden trays, in nests of twigs, moss, mud and feathers, with a hatching chick and a magnifying glass. Natural history, ornithology, spring.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const eggSize = getParam(options, paramDefs, 'eggSize');
    const speckle = getParam(options, paramDefs, 'speckle');
    const nests = getParam(options, paramDefs, 'nests');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.min(width, height) / granularity;

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const brights = withoutColor(withoutColor(fgColors, ink), pale);
    const night = contrastRatio(bg, '#000000') < 4;
    const warm = nearestHue(brights, 32);
    const leaf = nearestHue(brights, 125);
    const straw = lerpColor(nearestHue(brights, 45), pale, 0.18);
    const wood = lerpColor(warm, ink, 0.42);
    const tones: Tones = {
      ink,
      shade: lerpColor(ink, '#000000', 0.45),
      pale,
      wood,
      woodDark: lerpColor(warm, ink, 0.72),
      woodLight: lerpColor(warm, pale, 0.28),
      brights,
      leaf,
      straw,
      mud: lerpColor(lerpColor(warm, ink, 0.38), pale, 0.22),
      paper: lerpColor(pale, straw, 0.16),
      shells: [lerpColor(pale, nearestHue(brights, 195), 0.3), lerpColor(pale, warm, 0.2), pale, lerpColor(pale, leaf, 0.28), lerpColor(pale, nearestHue(brights, 45), 0.32), lerpColor(pale, nearestHue(brights, 285), 0.22), lerpColor(nearestHue(brights, 190), pale, 0.42), lerpColor(warm, pale, 0.42)],
    };

    const place = forkPlaces(rand);
    const [tiltRoll, shiftX, shiftY, deal] = rolls(place(0), 4);
    const angle = (tiltRoll < 0.5 ? -1 : 1) * mix(0.05, 0.13, (tiltRoll * 2) % 1);
    const seen = pictureTest({ width, height }, { unit, angle });
    const gap = 0.012;
    const line = 1.1 / unit;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(angle);
    ctx.scale(unit, unit);
    // The table below the trays.
    const reach = Math.hypot(width, height) / 2 / unit + 0.1;
    ctx.fillStyle = lerpColor(tones.woodDark, bg, night ? 0.35 : 0.0);
    ctx.fillRect(-reach, -reach, reach * 2, reach * 2);

    const layEgg = (roll: number[], kind: number, wideRoll: number): Egg => {
      const base = pick(tones.shells, roll[0]);
      const mark = contrastingColor(base, [lerpColor(pick([warm, ink, wood, nearestHue(brights, 285)], roll[1]), ink, 0.45), ink], 2.6);
      return {
        base,
        faint: lerpColor(base, mark, 0.34),
        mark,
        second: pick(brights, roll[2]),
        kind,
        wide: mix(0.7, 0.8, wideRoll),
        point: mix(0.08, 0.24, roll[3]),
        seed: Math.floor(roll[4] * 4294967296),
      };
    };

    const later: (() => void)[] = [];
    const top: (() => void)[] = [];
    const [blockW, blockH] = [BLOCK_W * CELL, BLOCK_H * CELL];
    const colsOut = Math.ceil(reach / blockW) + 2;
    const rowsOut = Math.ceil(reach / blockH) + 1;
    for (let row = -rowsOut; row <= rowsOut; row++) {
      for (let col = -colsOut; col <= colsOut; col++) {
        const random = place(1, col, row);
        const [planRoll, flipX, flipY] = rolls(random, 3);
        const left = (col - 0.5 + shiftX - 0.5 + (((row % 2) + 2) % 2) * 0.5) * blockW;
        const upper = (row - 0.5 + (shiftY - 0.5) * 0.6) * blockH;
        const plan = PLANS[planRoll < 0.5 ? 0 : 1];
        plan.forEach((tray, index) => {
          const tx = left + (flipX < 0.5 ? tray.x : BLOCK_W - tray.x - tray.w) * CELL + gap;
          const ty = upper + (flipY < 0.5 ? tray.y : BLOCK_H - tray.y - tray.h) * CELL + gap;
          const [w, h] = [tray.w * CELL - gap * 2, tray.h * CELL - gap * 2];
          const [cx, cy] = [tx + w / 2, ty + h / 2];
          if (!seen(cx, cy, Math.hypot(w, h) * 0.62)) return;
          const own = place(2, col, row, index);
          const [liningRoll, woodRoll, softRoll, nestRoll, chickRoll, glassRoll, tagRoll, featherRoll] = rolls(own, 8);
          const nested = tray.role === 'nest' && nestRoll < nests;

          // The tray: outer shadow, frame with light and dark edges, lining.
          const rim = 0.016;
          const colorNo = Math.floor(liningRoll * 97 + col * 3 + row * 2 + index);
          const bright = brights[((colorNo % brights.length) + brights.length) % brights.length];
          const lining = nested ? lerpColor(tones.paper, bright, night ? 0.5 : 0.24) : pick([bright, lerpColor(bright, ink, 0.32), lerpColor(bright, pale, 0.4)], softRoll);
          const frame = contrastingColor(lining, [pick([tones.wood, lerpColor(tones.wood, pale, 0.22), lerpColor(tones.wood, ink, 0.3)], woodRoll), tones.woodLight, tones.woodDark], 1.25);
          shape(ctx, withAlpha(tones.shade, 0.35), () => ctx.roundRect(tx + 0.004, ty + 0.007, w, h, 0.012));
          shape(ctx, frame, () => ctx.roundRect(tx, ty, w, h, 0.011));
          stroke(ctx, lerpColor(frame, pale, 0.42), Math.max(0.003, line), () => {
            ctx.moveTo(tx + 0.004, ty + h - 0.01);
            ctx.lineTo(tx + 0.004, ty + 0.004);
            ctx.lineTo(tx + w - 0.01, ty + 0.004);
          });
          const [ix, iy, iw, ih] = [tx + rim, ty + rim, w - rim * 2, h - rim * 2];
          shape(ctx, lining, () => ctx.rect(ix, iy, iw, ih));
          // Felt gets a faint weave, the inside of the frame throws a shadow.
          if (unit > 230) {
            stroke(ctx, withAlpha(lerpColor(lining, ink, 0.55), 0.22), 0.0022, () => {
              for (let i = 1; i * 0.016 < iw + ih; i++) {
                const at = i * 0.016;
                ctx.moveTo(ix + Math.min(at, iw), iy + Math.max(0, at - iw));
                ctx.lineTo(ix + Math.max(0, at - ih), iy + Math.min(at, ih));
              }
            });
          }
          shape(ctx, withAlpha(tones.shade, 0.34), () => {
            ctx.moveTo(ix, iy);
            ctx.lineTo(ix + iw, iy);
            ctx.lineTo(ix + iw, iy + 0.013);
            ctx.lineTo(ix + 0.013, iy + 0.013);
            ctx.lineTo(ix + 0.013, iy + ih);
            ctx.lineTo(ix, iy + ih);
          });

          const kindNo = Math.floor(deal * 60) + col * 7 + row * 5 + index * 4;
          const kindOf = (step: number) => (((kindNo + step) % MARKINGS.length) + MARKINGS.length) % MARKINGS.length;

          if (nested) {
            later.push(() => {
              const nestR = Math.min(w, h) * 0.53;
              const nestNo = (((Math.floor(deal * 40) + col * 2 + row * 3) % NESTS.length) + NESTS.length) % NESTS.length;
              ctx.save();
              ctx.translate(cx, cy);
              for (const [grow, alpha] of [[1.12, 0.12], [1.05, 0.2]]) oval(ctx, withAlpha(tones.shade, alpha), nestR * 0.05, nestR * 0.1, nestR * grow, nestR * grow);
              ctx.save();
              ctx.scale(nestR, nestR);
              NESTS[nestNo](ctx, tones, own, line / nestR);
              ctx.restore();
              const chick = chickRoll < 0.42;
              const count = chick ? 2 : 3 + Math.floor(chickRoll * 5 - 2.1);
              const roll = rolls(own, 5);
              const egg = layEgg(roll, kindOf(0), roll[3]);
              const eggR = nestR * (chick ? 0.27 : count > 3 ? 0.27 : 0.31) * mix(1, eggSize, 0.75);
              const spin = roll[4] * TAU;
              const jitter = rolls(own, 10);
              for (let i = 0; i < count; i++) {
                const a = chick ? -Math.PI / 2 + (i === 0 ? -1 : 1) * 0.72 : spin + (i / count) * TAU;
                const d = eggR * (count > 3 ? 1.06 : 0.92) * (chick ? 1.06 : 1);
                drawEgg(ctx, tones, { ...egg, seed: egg.seed + i }, Math.cos(a) * d, Math.sin(a) * d, eggR, a - Math.PI / 2 + (jitter[i] - 0.5) * 0.9, speckle, unit);
              }
              if (chick) {
                const downy = contrastingColor(lerpColor(straw, ink, 0.45), [nearestHue(brights, 48), lerpColor(warm, pale, 0.4), pale], 1.5);
                drawChick(ctx, tones, egg, downy, 0, nestR * 0.2, nestR * 0.36 * mix(1, eggSize, 0.5), roll[2] < 0.5 ? 1 : -1, speckle, unit);
              }
              ctx.restore();
            });
          } else {
            const wide = tray.role === 'row';
            const count = wide ? (softRoll < 0.5 && unit > 170 ? 3 : 2) : tray.role === 'nest' ? 4 : 1;
            const size = (tray.role === 'giant' ? 0.182 : tray.role === 'nest' ? 0.112 : wide ? (count === 3 ? 0.098 : 0.112) : 0.108) * eggSize;
            const seat = (i: number): Dot => {
              if (count === 1) return [cx, cy];
              if (count === 4) return [cx + (i % 2 ? 1 : -1) * w * 0.24, cy + (i > 1 ? 1 : -1) * h * 0.24];
              return [cx + ((i + 0.5) / count - 0.5) * iw * 0.96, cy];
            };
            for (let i = 0; i < count; i++) {
              const [x, y] = seat(i);
              const roll = rolls(own, 5);
              const [turnRoll, cottonRoll] = rolls(own, 2);
              const egg = layEgg(roll, kindOf(count === 3 ? 0 : i * 5), turnRoll);
              const lying = tray.role === 'giant' ? 0.12 * (turnRoll - 0.5) : (turnRoll - 0.5) * (wide ? 0.7 : 1.7);
              const r = Math.min(size * (unit > 170 ? 1 : 1.12), tray.role === 'giant' ? Math.min(h * 0.44, w * 0.62) : h * 0.47);
              if (cottonRoll < 0.72 || contrastRatio(egg.base, lining) < 1.35) cotton(ctx, tones, x, y + r * 0.06, r * (tray.role === 'giant' ? 0.7 : 0.96), own, lining);
              drawEgg(ctx, tones, egg, x, y, r, tray.role === 'giant' && w > h ? lying + Math.PI / 2 : lying, speckle, unit);
              if (tray.role === 'one' && glassRoll < 0.13) {
                // A magnifying glass shows the shell much larger.
                top.push(() => {
                  const lens = CELL * 0.47;
                  const swing = tagRoll < 0.5 ? 0.75 : 2.3;
                  const [gx, gy] = [x + 0.012, y - 0.008];
                  const metal = contrastingColor(lining, [straw, pale, ink], 1.5);
                  const [hx, hy] = [Math.cos(swing), Math.sin(swing)];
                  stroke(ctx, withAlpha(tones.shade, 0.25), 0.052, () => {
                    ctx.moveTo(gx + hx * lens * 1.1 + 0.012, gy + hy * lens * 1.1 + 0.022);
                    ctx.lineTo(gx + hx * lens * 2.5 + 0.012, gy + hy * lens * 2.5 + 0.022);
                  });
                  stroke(ctx, metal, 0.022, () => {
                    ctx.moveTo(gx + hx * lens, gy + hy * lens);
                    ctx.lineTo(gx + hx * lens * 1.35, gy + hy * lens * 1.35);
                  });
                  stroke(ctx, tones.woodDark, 0.048, () => {
                    ctx.moveTo(gx + hx * lens * 1.4, gy + hy * lens * 1.4);
                    ctx.lineTo(gx + hx * lens * 2.45, gy + hy * lens * 2.45);
                  });
                  stroke(ctx, lerpColor(tones.woodDark, pale, 0.45), 0.008, () => {
                    ctx.moveTo(gx + hx * lens * 1.45 - 0.01, gy + hy * lens * 1.45 - 0.006);
                    ctx.lineTo(gx + hx * lens * 2.4 - 0.01, gy + hy * lens * 2.4 - 0.006);
                  });
                  oval(ctx, withAlpha(tones.shade, 0.3), gx + 0.01, gy + 0.018, lens * 1.09, lens * 1.09);
                  ctx.save();
                  ctx.beginPath();
                  ctx.arc(gx, gy, lens, 0, TAU);
                  ctx.clip();
                  ctx.fillStyle = lerpColor(lining, pale, 0.35);
                  ctx.fillRect(gx - lens, gy - lens, lens * 2, lens * 2);
                  drawEgg(ctx, tones, egg, gx + 0.02, gy + 0.03, r * 1.85, lying, speckle, unit, false);
                  shape(ctx, withAlpha(pale, 0.2), () => {
                    ctx.moveTo(gx - lens, gy + lens * 0.1);
                    ctx.lineTo(gx + lens * 0.1, gy - lens);
                    ctx.lineTo(gx + lens * 0.5, gy - lens);
                    ctx.lineTo(gx - lens, gy + lens * 0.6);
                  });
                  ctx.restore();
                  stroke(ctx, metal, 0.018, () => ctx.arc(gx, gy, lens * 1.02, 0, TAU));
                  stroke(ctx, lerpColor(metal, ink, 0.55), Math.max(0.004, line), () => ctx.arc(gx, gy, lens * 0.95, 0, TAU));
                });
              }
            }
            // A paper tag with unreadable lines.
            if (tagRoll < 0.5 && tray.role !== 'giant' && glassRoll >= 0.13 && unit > 150) {
              const [bx, by, bw] = [ix + iw * (tagRoll < 0.25 ? 0.05 : 0.95) - (tagRoll < 0.25 ? 0 : 0.07), iy + ih - 0.034, 0.07];
              shape(ctx, withAlpha(tones.shade, 0.25), () => ctx.rect(bx + 0.003, by + 0.004, bw, 0.028));
              shape(ctx, tones.paper, () => ctx.rect(bx, by, bw, 0.028));
              stroke(ctx, lerpColor(tones.paper, ink, 0.6), Math.max(0.0026, line), () => {
                for (const [at, long] of [[0.009, 0.75], [0.019, 0.5]]) {
                  ctx.moveTo(bx + 0.007, by + at);
                  ctx.lineTo(bx + bw * long, by + at);
                }
              });
            }
          }
          if (featherRoll < 0.3) {
            const [fx, fy, spin, tone] = rolls(own, 4);
            top.push(() => {
              const color = pick([pale, ...brights.map((one) => lerpColor(one, pale, 0.25))], tone);
              const [ax, ay] = [tx + (fx < 0.5 ? 0.02 : w - 0.02), ty + (fy < 0.5 ? 0.02 : h - 0.02)];
              for (const under of [true, false]) {
                ctx.save();
                ctx.translate(ax + (under ? 0.005 : 0), ay + (under ? 0.01 : 0));
                ctx.rotate(spin * TAU);
                ctx.scale(0.075, 0.062);
                if (under) plume(ctx, withAlpha(tones.shade, 0.25), withAlpha(tones.shade, 0), 0);
                else plume(ctx, color, lerpColor(color, ink, 0.5), line / 0.07);
                ctx.restore();
              }
            });
          }
        });
      }
    }
    for (const draw of later) draw();
    for (const draw of top) draw();
    ctx.restore();
  },
};
