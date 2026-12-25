import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'plateSize', label: 'Plate Size', min: 0.8, max: 1.12, step: 0.02, defaultValue: 1 },
  { type: 'slider', key: 'dotSize', label: 'Dot Size', min: 0.7, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'contrast', label: 'Contrast (secret to clear)', min: 0.35, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const lightness = (color: string) => contrastRatio(color, '#000000');

// ── Animals as signed distances ─────────────────────────────────────────────

/** Distance to a shape's edge, negative inside. */
type Shape = (x: number, y: number) => number;

function bar(x1: number, y1: number, r1: number, x2: number, y2: number, r2: number): Shape {
  const [dx, dy] = [x2 - x1, y2 - y1];
  const square = dx * dx + dy * dy || 1e-9;
  return (x, y) => {
    const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / square));
    return Math.hypot(x - x1 - dx * t, y - y1 - dy * t) - mix(r1, r2, t);
  };
}
function egg(cx: number, cy: number, rx: number, ry: number, turn = 0): Shape {
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  return (x, y) => {
    const [dx, dy] = [x - cx, y - cy];
    return (Math.hypot((dx * cos + dy * sin) / rx, (dy * cos - dx * sin) / ry) - 1) * Math.min(rx, ry);
  };
}
const chain = (...points: [number, number, number][]): Shape[] => points.slice(1).map((to, i) => bar(...points[i], ...to));
const both = (build: (side: number) => Shape | Shape[]): Shape[] => [-1, 1].flatMap((side) => build(side));
const nearest = (shapes: readonly Shape[], x: number, y: number) => {
  let best = Infinity;
  for (const shape of shapes) best = Math.min(best, shape(x, y));
  return best;
};

interface Animal {
  body: Shape[];
  /** Belly, mane or spots in a second tone */
  mark?: Shape[];
  /** `[x, y, radius]` */
  eyes: [number, number, number][];
}

const ANIMALS: readonly Animal[] = [
  // Giraffe
  {
    body: [
      bar(0.06, 0.06, 0.2, 0.5, 0.2, 0.19), bar(0.02, 0.02, 0.16, -0.26, -0.58, 0.095), bar(-0.26, -0.66, 0.12, -0.56, -0.54, 0.075),
      bar(-0.22, -0.72, 0.035, -0.18, -0.9, 0.04), bar(-0.32, -0.74, 0.035, -0.33, -0.92, 0.04), bar(-0.16, -0.66, 0.05, 0.0, -0.74, 0.035),
      bar(-0.06, 0.2, 0.08, -0.14, 0.86, 0.055), bar(0.12, 0.26, 0.075, 0.12, 0.86, 0.055), bar(0.46, 0.3, 0.09, 0.42, 0.86, 0.055), bar(0.62, 0.24, 0.08, 0.66, 0.86, 0.055),
      ...chain([0.66, 0.12, 0.03], [0.8, 0.28, 0.03], [0.8, 0.46, 0.05]),
    ],
    mark: [egg(0.02, 0.08, 0.075, 0.09), egg(0.24, 0.06, 0.08, 0.08), egg(0.16, 0.24, 0.07, 0.06), egg(0.4, 0.22, 0.09, 0.08), egg(0.58, 0.14, 0.07, 0.07), egg(-0.09, -0.16, 0.06, 0.07), egg(-0.16, -0.38, 0.055, 0.06)],
    eyes: [[-0.34, -0.68, 0.034]],
  },
  // Fox
  {
    body: [
      bar(0.0, 0.1, 0.19, 0.12, 0.56, 0.29), egg(-0.12, -0.26, 0.27, 0.21), bar(-0.22, -0.22, 0.13, -0.56, -0.12, 0.045),
      bar(-0.22, -0.38, 0.1, -0.3, -0.72, 0.02), bar(0.02, -0.4, 0.1, 0.08, -0.74, 0.02),
      bar(-0.1, 0.3, 0.1, -0.16, 0.82, 0.075), bar(-0.14, 0.84, 0.055, -0.26, 0.85, 0.05), bar(0.1, 0.8, 0.075, 0.3, 0.82, 0.07),
      ...chain([0.36, 0.74, 0.11], [0.68, 0.66, 0.19], [0.8, 0.32, 0.17], [0.74, 0.0, 0.03]),
    ],
    mark: [...chain([0.82, 0.24, 0.14], [0.74, 0.0, 0.04]), bar(-0.12, 0.08, 0.09, -0.12, 0.42, 0.07), bar(-0.34, -0.12, 0.06, -0.54, -0.1, 0.05)],
    eyes: [[-0.22, -0.28, 0.038]],
  },
  // Penguin
  {
    body: [
      egg(0, 0.14, 0.41, 0.62), egg(0, -0.5, 0.27, 0.27), bar(-0.2, -0.52, 0.08, -0.46, -0.46, 0.025),
      ...both((s) => bar(s * 0.3, -0.16, 0.12, s * 0.6, 0.36, 0.055)), ...both((s) => bar(s * 0.14, 0.78, 0.08, s * 0.3, 0.84, 0.065)),
    ],
    mark: [egg(-0.04, 0.22, 0.27, 0.46), egg(-0.08, -0.44, 0.13, 0.12)],
    eyes: [[-0.1, -0.54, 0.04]],
  },
  // Seahorse
  {
    body: [
      egg(-0.04, -0.52, 0.21, 0.19), bar(-0.16, -0.5, 0.1, -0.54, -0.4, 0.055), bar(0.02, -0.66, 0.07, 0.0, -0.9, 0.03), bar(0.1, -0.62, 0.06, 0.2, -0.82, 0.03),
      ...chain([0.06, -0.48, 0.17], [0.18, -0.2, 0.2], [0.06, 0.14, 0.25], [-0.06, 0.42, 0.16], [-0.02, 0.68, 0.11], [0.18, 0.82, 0.085], [0.38, 0.7, 0.07], [0.36, 0.5, 0.055], [0.22, 0.52, 0.045]),
      egg(0.4, -0.02, 0.15, 0.22, 0.3),
    ],
    mark: [-0.12, 0.04, 0.2, 0.36].map((y) => bar(-0.18, y, 0.03, 0.14, y - 0.04, 0.035)),
    eyes: [[-0.1, -0.55, 0.04]],
  },
  // Crab
  {
    body: [
      egg(0, 0.18, 0.5, 0.34),
      ...both((s) => [
        ...chain([s * 0.42, 0.06, 0.09], [s * 0.68, -0.1, 0.09], [s * 0.6, -0.34, 0.1]), bar(s * 0.58, -0.38, 0.14, s * 0.36, -0.66, 0.045), bar(s * 0.64, -0.38, 0.14, s * 0.8, -0.68, 0.045),
        ...chain([s * 0.44, 0.24, 0.06], [s * 0.72, 0.16, 0.05], [s * 0.86, 0.36, 0.035]), ...chain([s * 0.4, 0.36, 0.06], [s * 0.66, 0.42, 0.05], [s * 0.74, 0.64, 0.035]), ...chain([s * 0.28, 0.44, 0.06], [s * 0.44, 0.62, 0.05], [s * 0.46, 0.8, 0.035]),
        bar(s * 0.16, -0.08, 0.045, s * 0.18, -0.28, 0.075),
      ]),
    ],
    mark: [egg(0, 0.1, 0.2, 0.1), ...both((s) => egg(s * 0.28, 0.24, 0.08, 0.08))],
    eyes: [[-0.18, -0.29, 0.04], [0.18, -0.29, 0.04]],
  },
  // Camel
  {
    body: [
      bar(-0.16, 0.1, 0.23, 0.44, 0.1, 0.24), egg(-0.1, -0.18, 0.18, 0.26), egg(0.34, -0.18, 0.18, 0.26),
      ...chain([-0.34, 0.1, 0.16], [-0.6, 0.02, 0.12], [-0.62, -0.32, 0.095]), bar(-0.6, -0.4, 0.12, -0.84, -0.32, 0.08), bar(-0.52, -0.46, 0.04, -0.46, -0.58, 0.03),
      bar(-0.26, 0.24, 0.1, -0.3, 0.84, 0.065), bar(-0.08, 0.26, 0.08, -0.06, 0.84, 0.065), bar(0.34, 0.26, 0.09, 0.32, 0.84, 0.065), bar(0.56, 0.2, 0.11, 0.58, 0.84, 0.065),
      ...chain([0.66, 0.02, 0.035], [0.78, 0.2, 0.03], [0.78, 0.36, 0.05]),
    ],
    mark: [egg(-0.1, -0.3, 0.14, 0.13), egg(0.34, -0.3, 0.14, 0.13)],
    eyes: [[-0.66, -0.42, 0.034]],
  },
  // Squirrel
  {
    body: [
      bar(-0.08, 0.5, 0.27, -0.14, 0.08, 0.19), egg(-0.24, -0.2, 0.24, 0.2), bar(-0.16, -0.34, 0.075, -0.1, -0.58, 0.02), bar(-0.3, -0.34, 0.065, -0.34, -0.56, 0.02), egg(-0.44, -0.14, 0.08, 0.07),
      ...chain([0.1, 0.72, 0.12], [0.5, 0.62, 0.21], [0.58, 0.18, 0.25], [0.42, -0.3, 0.24], [0.6, -0.62, 0.16], [0.82, -0.52, 0.09]),
      bar(-0.26, 0.2, 0.075, -0.5, 0.14, 0.06), bar(-0.16, 0.78, 0.09, -0.46, 0.82, 0.06),
    ],
    mark: [egg(-0.58, 0.1, 0.1, 0.13), egg(-0.18, 0.42, 0.13, 0.24)],
    eyes: [[-0.3, -0.23, 0.036]],
  },
  // Flamingo
  {
    body: [
      egg(0.16, -0.06, 0.38, 0.23, 0.18), bar(0.4, 0.04, 0.12, 0.72, 0.18, 0.04),
      ...chain([-0.1, -0.02, 0.13], [-0.4, -0.02, 0.085], [-0.48, -0.26, 0.075], [-0.3, -0.48, 0.07], [-0.22, -0.7, 0.075], [-0.38, -0.82, 0.11]),
      ...chain([-0.46, -0.8, 0.075], [-0.64, -0.7, 0.06], [-0.64, -0.54, 0.025]),
      bar(0.1, 0.12, 0.045, 0.08, 0.86, 0.04), bar(0.08, 0.87, 0.045, -0.12, 0.9, 0.03), ...chain([0.24, 0.12, 0.045], [0.46, 0.44, 0.045], [0.14, 0.52, 0.035]),
    ],
    mark: [bar(0.12, -0.02, 0.1, 0.5, 0.1, 0.05), bar(-0.62, -0.66, 0.05, -0.64, -0.54, 0.03)],
    eyes: [[-0.4, -0.84, 0.034]],
  },
  // Gecko
  {
    body: [
      egg(-0.48, -0.54, 0.24, 0.17, 0.8), ...chain([-0.4, -0.44, 0.13], [-0.12, -0.14, 0.2], [0.14, 0.14, 0.18], [0.4, 0.34, 0.12], [0.68, 0.26, 0.085], [0.8, 0.0, 0.06], [0.66, -0.2, 0.05], [0.5, -0.14, 0.035]),
      ...chain([-0.2, -0.28, 0.07], [-0.06, -0.56, 0.06], [0.18, -0.62, 0.1]), ...chain([-0.26, -0.12, 0.07], [-0.56, -0.04, 0.06], [-0.66, 0.2, 0.1]),
      ...chain([0.12, 0.26, 0.07], [-0.12, 0.44, 0.06], [-0.1, 0.72, 0.1]), ...chain([0.26, 0.16, 0.07], [0.36, -0.1, 0.055], [0.3, -0.26, 0.08]), bar(0.2, 0.3, 0.07, 0.36, 0.6, 0.06), egg(0.4, 0.72, 0.1, 0.1),
    ],
    mark: [egg(-0.24, -0.26, 0.06, 0.06), egg(-0.06, -0.06, 0.07, 0.07), egg(0.12, 0.14, 0.065, 0.065), egg(0.32, 0.29, 0.05, 0.05), egg(0.64, 0.27, 0.045, 0.045)],
    eyes: [[-0.62, -0.5, 0.036], [-0.44, -0.67, 0.036]],
  },
  // Long-necked dinosaur
  {
    body: [
      egg(0.12, 0.2, 0.46, 0.3), ...chain([-0.16, 0.14, 0.2], [-0.42, -0.22, 0.13], [-0.46, -0.58, 0.1]), bar(-0.46, -0.64, 0.13, -0.7, -0.56, 0.085), ...chain([0.4, 0.2, 0.2], [0.7, 0.36, 0.1], [0.92, 0.18, 0.03]),
      bar(-0.12, 0.3, 0.12, -0.14, 0.8, 0.09), bar(0.08, 0.36, 0.1, 0.08, 0.8, 0.09), bar(0.3, 0.34, 0.12, 0.32, 0.8, 0.09), bar(0.46, 0.3, 0.1, 0.52, 0.78, 0.085),
    ],
    mark: [egg(-0.02, 0.06, 0.09, 0.07), egg(0.2, 0.02, 0.09, 0.07), egg(0.4, 0.12, 0.08, 0.06), egg(-0.3, -0.12, 0.06, 0.07)],
    eyes: [[-0.52, -0.67, 0.034]],
  },
  // Stag
  {
    body: [
      bar(-0.06, 0.14, 0.19, 0.42, 0.14, 0.19), bar(-0.12, 0.06, 0.16, -0.32, -0.22, 0.11), bar(-0.34, -0.3, 0.12, -0.62, -0.18, 0.065), bar(-0.22, -0.32, 0.05, -0.04, -0.38, 0.03),
      ...chain([-0.28, -0.4, 0.04], [-0.1, -0.6, 0.04], [-0.12, -0.88, 0.03]), bar(-0.12, -0.6, 0.035, 0.1, -0.74, 0.03), bar(-0.1, -0.7, 0.03, 0.04, -0.92, 0.025),
      ...chain([-0.38, -0.4, 0.04], [-0.56, -0.6, 0.04], [-0.5, -0.88, 0.03]), bar(-0.54, -0.6, 0.035, -0.76, -0.68, 0.03), bar(-0.54, -0.7, 0.03, -0.7, -0.88, 0.025),
      bar(-0.16, 0.26, 0.07, -0.2, 0.86, 0.045), bar(0.02, 0.26, 0.06, 0.04, 0.86, 0.045), bar(0.38, 0.26, 0.08, 0.32, 0.86, 0.045), bar(0.54, 0.2, 0.09, 0.58, 0.86, 0.045), bar(0.58, 0.02, 0.05, 0.7, -0.06, 0.04),
    ],
    mark: [egg(0.08, 0.06, 0.05, 0.05), egg(0.28, 0.02, 0.05, 0.05), egg(0.46, 0.08, 0.05, 0.05), egg(0.18, 0.18, 0.05, 0.05), egg(0.38, 0.2, 0.05, 0.05)],
    eyes: [[-0.4, -0.32, 0.034]],
  },
  // Dolphin
  {
    body: [
      ...chain([-0.6, 0.14, 0.1], [-0.4, -0.12, 0.21], [0.04, -0.24, 0.26], [0.42, 0.0, 0.17], [0.64, 0.36, 0.07]), bar(-0.58, 0.14, 0.09, -0.86, 0.26, 0.045), bar(0.02, -0.4, 0.14, 0.26, -0.76, 0.025),
      ...chain([0.64, 0.36, 0.06], [0.84, 0.44, 0.07], [0.92, 0.62, 0.025]), ...chain([0.64, 0.36, 0.06], [0.52, 0.58, 0.07], [0.32, 0.64, 0.025]), bar(-0.16, 0.0, 0.1, -0.06, 0.38, 0.035),
    ],
    mark: [...chain([-0.56, 0.2, 0.05], [-0.3, 0.02, 0.08], [0.06, -0.04, 0.09], [0.34, 0.12, 0.06])],
    eyes: [[-0.48, -0.02, 0.036]],
  },
  // Mouse
  {
    body: [
      egg(0.14, 0.34, 0.46, 0.34), bar(-0.14, 0.3, 0.25, -0.62, 0.42, 0.07), egg(-0.14, -0.06, 0.23, 0.23), egg(-0.4, 0.0, 0.15, 0.17),
      ...chain([0.52, 0.54, 0.07], [0.82, 0.56, 0.05], [0.86, 0.2, 0.045], [0.66, -0.04, 0.04], [0.74, -0.26, 0.03]), bar(-0.12, 0.62, 0.06, -0.24, 0.7, 0.05), bar(0.2, 0.66, 0.07, 0.4, 0.7, 0.06),
    ],
    mark: [egg(-0.14, -0.05, 0.14, 0.14), egg(-0.64, 0.42, 0.06, 0.06)],
    eyes: [[-0.42, 0.3, 0.04]],
  },
];

// ── Dots ────────────────────────────────────────────────────────────────────

interface Dot {
  x: number;
  y: number;
  r: number;
  /** 0 ground, 1 body, 2 mark, 3 eye */
  part: number;
  roll: number;
}

/**
 * Fill the unit disc with dots that never touch. Each one takes the largest size
 * that fits, and gives way a little where the animal's edge runs.
 */
function packDots(random: Rand, animal: Animal, big: number, small: number, gap: number): Dot[] {
  const dots: Dot[] = animal.eyes.map(([x, y, r]) => ({ x, y, r: Math.max(r, small), part: 3, roll: 0 }));
  const cell = big * 2 + gap;
  const size = Math.ceil(2 / cell) + 2;
  const grid: number[][] = Array.from({ length: size * size }, () => []);
  const slot = (v: number) => Math.max(0, Math.min(size - 1, Math.floor((v + 1) / cell) + 1));
  dots.forEach((dot, i) => grid[slot(dot.y) * size + slot(dot.x)].push(i));
  const tries = Math.min(16000, Math.round(14 / (big * small)));
  for (let i = 0; i < tries; i++) {
    const angle = random() * TAU;
    const reach = Math.sqrt(random());
    const [x, y, roll] = [Math.cos(angle) * reach, Math.sin(angle) * reach, random()];
    // Large dots first, so that the small ones fill what is left.
    let r = Math.min(mix(big, small * 1.1, Math.min(1, (i / tries) * 1.5) ** 0.8 * (0.55 + 0.45 * roll)), 0.985 - reach);
    if (r < small) continue;
    const [cx, cy] = [slot(x), slot(y)];
    for (let gy = Math.max(0, cy - 1); gy <= Math.min(size - 1, cy + 1) && r >= small; gy++) {
      for (let gx = Math.max(0, cx - 1); gx <= Math.min(size - 1, cx + 1) && r >= small; gx++) {
        for (const j of grid[gy * size + gx]) {
          const other = dots[j];
          r = Math.min(r, Math.hypot(other.x - x, other.y - y) - other.r - gap);
          if (r < small) break;
        }
      }
    }
    if (r < small) continue;
    const edge = nearest(animal.body, x, y);
    r = Math.min(r, Math.max(small, Math.abs(edge) + small * 0.7));
    const mark = edge < 0 && animal.mark !== undefined && nearest(animal.mark, x, y) < 0;
    grid[cy * size + cx].push(dots.length);
    dots.push({ x, y, r, part: edge >= 0 ? 0 : mark ? 2 : 1, roll });
  }
  return dots;
}

// ── Colour ──────────────────────────────────────────────────────────────────

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Farthest from the plate */
  strong: string;
  plate: string;
  table: string;
  night: boolean;
  /** Pairs of colours: ground dots, animal dots */
  pairs: [string, string][];
  /** The pairs differ in brightness only */
  plain: boolean;
  brights: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
  const strong = night ? pale : ink;
  const clear = fgColors.filter((color) => contrastRatio(color, bg) >= 1.5);
  const brights = withoutColor(clear.length > 0 ? clear : fgColors, strong);
  const hue = (color: string) => rgbToHsl(...hexToRgb(color));
  const pairs: { pair: [string, string]; score: number }[] = [];
  for (const a of brights) {
    for (const b of brights) {
      const [one, two] = [hue(a), hue(b)];
      if (one.s < 15 || two.s < 15) continue;
      const turn = Math.abs(one.h - two.h);
      const score = Math.min(turn, 360 - turn);
      if (score > 65) pairs.push({ pair: [a, b], score: score - Math.abs(Math.log(lightness(a) / lightness(b))) * 30 });
    }
  }
  pairs.sort((a, b) => b.score - a.score);
  const plain = pairs.length === 0;
  const plate = night ? lerpColor(bg, pale, 0.06) : lerpColor(bg, pale, 0.5);
  const wood = nearestHue(brights, 28);
  return {
    bg,
    ink,
    pale,
    strong,
    plate,
    table: night ? lerpColor(bg, wood, 0.2) : lerpColor(bg, wood, plain ? 0.34 : 0.42),
    night,
    pairs: plain ? brights.map((color) => [color, strong]) : pairs.slice(0, 8).map(({ pair }) => pair),
    plain,
    brights,
  };
}

/** Five tones: three for the ground dots and the animal, one for the marks, one for the eye. */
function dotTones(look: Look, [ground, animal]: [string, string], contrast: number): { ground: string[]; animal: string[]; mark: string[]; eye: string } {
  const { plate, strong, plain } = look;
  if (plain) {
    const steps = [0.2, 0.3, 0.4].map((by) => lerpColor(plate, ground, by));
    const deep = lerpColor(lerpColor(plate, ground, 0.55), animal, contrast);
    return {
      ground: steps,
      animal: [deep, lerpColor(deep, plate, 0.07), lerpColor(deep, plate, 0.14)],
      mark: [lerpColor(deep, plate, 0.24), lerpColor(deep, plate, 0.3)],
      eye: lerpColor(plate, ground, 0.1),
    };
  }
  const far = lerpColor(ground, animal, 0.35 + 0.65 * contrast);
  return {
    ground: [lerpColor(ground, plate, 0.12), lerpColor(ground, plate, 0.32), lerpColor(ground, plate, 0.5)],
    animal: [far, lerpColor(far, strong, 0.14 * contrast), lerpColor(far, plate, 0.06)],
    mark: [lerpColor(far, plate, 0.24), lerpColor(far, plate, 0.32)],
    eye: strong,
  };
}

// ── Things on the table ─────────────────────────────────────────────────────

interface Plate {
  x: number;
  y: number;
  r: number;
  animal: Animal;
  flip: number;
  turn: number;
  tones: ReturnType<typeof dotTones>;
  /** The same colours at full contrast, for the view through a lens */
  bold: ReturnType<typeof dotTones>;
  rim: string;
  dots: Dot[];
}

/** Share of a plate's radius that carries dots */
const FIELD = 0.9;

function disc(ctx: Ctx, color: string, x: number, y: number, r: number) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}
function ring(ctx: Ctx, color: string, x: number, y: number, r: number, width: number, from = 0, to = TAU) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(x, y, r, from, to);
  ctx.stroke();
}
const shadowOf = (look: Look) => withAlpha(look.ink, look.night ? 0.55 : 0.24);

function shuffledRing(count: number, random: Rand): number[] {
  const order = Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

function drawTable(ctx: Ctx, look: Look, width: number, height: number, unit: number, random: Rand) {
  const place = forkPlaces(random);
  const board = unit * 0.36;
  const seam = lerpColor(look.table, look.ink, look.night ? 0.5 : 0.3);
  ctx.fillStyle = look.table;
  ctx.fillRect(0, 0, width, height);
  const rows = Math.ceil(height / 2 / board) + 1;
  for (let row = -rows; row <= rows; row++) {
    const top = height / 2 + row * board;
    const roll = place(row);
    ctx.fillStyle = lerpColor(look.table, roll() < 0.5 ? look.ink : look.pale, 0.02 + roll() * 0.05);
    ctx.fillRect(0, top, width, board + 1);
    ctx.strokeStyle = lerpColor(look.table, look.ink, look.night ? 0.24 : 0.12);
    ctx.lineWidth = Math.max(1, unit * 0.0035);
    ctx.beginPath();
    for (let line = 0; line < 5; line++) {
      const [base, sway, slide] = [top + ((line + 0.5 + (roll() - 0.5) * 0.7) / 5) * board, roll() * TAU, 0.6 + roll() * 0.9];
      const step = Math.max(8, unit * 0.05);
      const count = Math.ceil(width / 2 / step) + 1;
      for (let i = -count; i <= count; i++) {
        const y = base + Math.sin((i * step) / (unit * slide) + sway) * board * 0.05;
        if (i === -count) ctx.moveTo(width / 2 + i * step, y);
        else ctx.lineTo(width / 2 + i * step, y);
      }
    }
    ctx.stroke();
    ctx.fillStyle = seam;
    ctx.fillRect(0, top - Math.max(1, unit * 0.003), width, Math.max(1.5, unit * 0.006));
  }
}

/** Fill all dots of one tone at once. */
function paintDots(ctx: Ctx, dots: readonly Dot[], tones: Plate['tones'], scale: number) {
  const batches = new Map<string, Dot[]>();
  for (const dot of dots) {
    const color = dot.part === 3 ? tones.eye : pick([tones.ground, tones.animal, tones.mark][dot.part], dot.roll);
    const batch = batches.get(color);
    if (batch) batch.push(dot);
    else batches.set(color, [dot]);
  }
  for (const [color, batch] of batches) {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const { x, y, r } of batch) {
      ctx.moveTo((x + r) * scale, y * scale);
      ctx.arc(x * scale, y * scale, r * scale, 0, TAU);
    }
    ctx.fill();
  }
}

function drawPlate(ctx: Ctx, look: Look, plate: Plate, screws: boolean) {
  const { x, y, r, rim } = plate;
  disc(ctx, shadowOf(look), x + r * 0.045, y + r * 0.07, r * 1.01);
  disc(ctx, lerpColor(rim, look.ink, 0.35), x, y, r);
  disc(ctx, rim, x - r * 0.006, y - r * 0.01, r * 0.985);
  ring(ctx, lerpColor(rim, look.pale, 0.55), x, y, r * 0.965, Math.max(1, r * 0.012), Math.PI * 0.95, Math.PI * 1.7);
  if (screws) {
    for (let i = 0; i < 4; i++) {
      const angle = plate.turn + (i + 0.5) * (TAU / 4);
      disc(ctx, lerpColor(rim, look.ink, 0.6), x + Math.cos(angle) * r * 0.95, y + Math.sin(angle) * r * 0.95, r * 0.022);
    }
  }
  disc(ctx, look.plate, x, y, r * 0.925);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(plate.turn);
  ctx.scale(plate.flip, 1);
  paintDots(ctx, plate.dots, plate.tones, r * FIELD);
  ctx.restore();
}

/** A plate on its stand, seen from the side: the animal's dots are pegs that stand up. */
function drawPegPlate(ctx: Ctx, look: Look, plate: Plate) {
  const { x, y, r, rim, tones } = plate;
  const squash = 0.7;
  const thick = r * 0.1;
  const rise = r * 0.12;
  const [cos, sin] = [Math.cos(plate.turn), Math.sin(plate.turn)];
  const slab = (color: string, top: number, size: number, drop: number) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(x, top, size, size * squash, 0, Math.PI, 0);
    ctx.lineTo(x + size, top + drop);
    ctx.ellipse(x, top + drop, size, size * squash, 0, 0, Math.PI);
    ctx.closePath();
    ctx.fill();
  };
  const middle = y + r * 0.06;
  slab(shadowOf(look), middle + r * 0.1, r * 1.03, thick);
  slab(lerpColor(rim, look.ink, 0.45), middle, r, thick);
  slab(rim, middle, r, 0);
  slab(look.plate, middle, r * 0.93, 0);
  const seen = plate.dots
    .map((dot) => {
      const lx = dot.x * plate.flip * r * FIELD;
      const ly = dot.y * r * FIELD;
      return { x: x + lx * cos - ly * sin, y: middle + (lx * sin + ly * cos) * squash, r: dot.r * r * FIELD, dot };
    })
    .sort((a, b) => a.y - b.y);
  const colorOf = (dot: Dot) => (dot.part === 3 ? tones.eye : pick([tones.ground, tones.animal, tones.mark][dot.part], dot.roll));
  for (const { x: px, y: py, r: pr, dot } of seen) {
    if (dot.part > 0) continue;
    ctx.fillStyle = colorOf(dot);
    ctx.beginPath();
    ctx.ellipse(px, py, pr, pr * squash, 0, 0, TAU);
    ctx.fill();
  }
  ctx.strokeStyle = withAlpha(look.ink, look.night ? 0.5 : 0.26);
  ctx.lineCap = 'round';
  for (const { x: px, y: py, r: pr, dot } of seen) {
    if (dot.part === 0) continue;
    ctx.lineWidth = pr * 1.7;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px + rise * 0.8, py + rise * 0.22);
    ctx.stroke();
  }
  for (const { x: px, y: py, r: pr, dot } of seen) {
    if (dot.part === 0) continue;
    const top = colorOf(dot);
    ctx.fillStyle = look.plain && !look.night ? lerpColor(top, look.plate, 0.42) : lerpColor(top, look.ink, look.night ? 0.55 : 0.42);
    ctx.beginPath();
    ctx.ellipse(px, py - rise, pr, pr * squash, 0, Math.PI, 0);
    ctx.lineTo(px + pr, py);
    ctx.ellipse(px, py, pr, pr * squash, 0, 0, Math.PI);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = dot.part === 3 ? look.plate : top;
    ctx.beginPath();
    ctx.ellipse(px, py - rise, pr, pr * squash, 0, 0, TAU);
    ctx.fill();
  }
}

/** A hand lens on a plate. Through it the dots are larger and their colours stronger. */
function drawMagnifier(ctx: Ctx, look: Look, plate: Plate, angle: number) {
  const { x, y, r } = plate;
  const size = r * 0.29;
  const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
  const [cx, cy] = [x + dx * r * 0.6, y + dy * r * 0.6];
  const metal = lerpColor(look.strong, look.night ? look.bg : look.pale, 0.12);
  const grip = withoutColor(look.brights, plate.rim)[0];
  const handle = (color: string, width: number, shift: number, from: number, to: number) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx + dx * from + shift, cy + dy * from + shift * 1.4);
    ctx.lineTo(cx + dx * to + shift, cy + dy * to + shift * 1.4);
    ctx.stroke();
  };
  handle(shadowOf(look), size * 0.24, r * 0.035, size * 1.1, size * 2.5);
  ring(ctx, shadowOf(look), cx + r * 0.035, cy + r * 0.05, size, size * 0.17);
  handle(metal, size * 0.13, 0, size, size * 1.4);
  handle(lerpColor(grip, look.ink, 0.45), size * 0.27, 0, size * 1.42, size * 2.5);
  handle(grip, size * 0.2, 0, size * 1.42, size * 2.48);
  handle(lerpColor(grip, look.pale, 0.55), size * 0.04, -size * 0.045, size * 1.5, size * 2.35);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, size, 0, TAU);
  ctx.clip();
  ctx.fillStyle = look.plate;
  ctx.fillRect(cx - size, cy - size, size * 2, size * 2);
  const zoom = 1.5;
  ctx.translate(cx - (cx - x) * zoom, cy - (cy - y) * zoom);
  ctx.rotate(plate.turn);
  ctx.scale(plate.flip, 1);
  paintDots(ctx, plate.dots, plate.bold, r * FIELD * zoom);
  ctx.restore();
  ring(ctx, withAlpha(look.pale, 0.55), cx, cy, size * 0.8, size * 0.07, Math.PI * 1.08, Math.PI * 1.42);
  ring(ctx, metal, cx, cy, size, size * 0.17);
  ring(ctx, lerpColor(metal, look.night ? look.ink : look.pale, 0.5), cx, cy, size * 1.03, size * 0.035, Math.PI * 0.9, Math.PI * 1.75);
}

/** Tinted glass: the table shows through, and coloured light falls beside it. */
function drawGlass(ctx: Ctx, look: Look, color: string, x: number, y: number, r: number) {
  disc(ctx, withAlpha(color, look.night ? 0.3 : 0.4), x + r * 0.22, y + r * 0.3, r * 0.96);
  disc(ctx, withAlpha(lerpColor(color, look.pale, 0.3), 0.72), x, y, r);
  ring(ctx, withAlpha(look.pale, 0.75), x, y, r * 0.68, Math.max(1, r * 0.09), Math.PI * 1.08, Math.PI * 1.45);
}

/** An optician's trial frame: two round lens holders with a degree scale, bridge and arms. */
function drawSpectacles(ctx: Ctx, look: Look, x: number, y: number, r: number, rotation: number, rolls: readonly number[]) {
  const metal = lerpColor(look.strong, look.night ? look.bg : look.pale, 0.1);
  const shine = lerpColor(metal, look.night ? look.ink : look.pale, 0.55);
  const [left, right] = look.pairs[Math.floor(rolls[3] * look.pairs.length)];
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((rotation / TAU - 0.5) * 1.2);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const arms = (color: string, width: number, shift: number) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    for (const side of [-1, 1]) {
      ctx.moveTo(side * r * 0.96 + shift, -r * 0.1 + shift);
      ctx.quadraticCurveTo(side * r * 1.04 + shift, -r * 0.62 + shift, side * r * 0.36 + shift, -r * 0.66 + shift);
      ctx.quadraticCurveTo(-side * r * 0.2 + shift, -r * 0.68 + shift, -side * r * 0.34 + shift, -r * 0.5 + shift);
    }
    ctx.stroke();
  };
  arms(shadowOf(look), r * 0.07, r * 0.07);
  arms(metal, r * 0.07, 0);
  for (const [side, color] of [[-1, left], [1, right]] as const) {
    const cx = side * r * 0.5;
    drawGlass(ctx, look, color, cx, 0, r * 0.4);
    ring(ctx, metal, cx, 0, r * 0.43, r * 0.13);
    ring(ctx, shine, cx, 0, r * 0.445, r * 0.05);
    ctx.strokeStyle = metal;
    ctx.lineWidth = Math.max(0.8, r * 0.014);
    ctx.lineCap = 'butt';
    ctx.beginPath();
    for (let i = 0; i < 24; i++) {
      const angle = (i / 24) * TAU;
      ctx.moveTo(cx + Math.cos(angle) * r * 0.42, Math.sin(angle) * r * 0.42);
      ctx.lineTo(cx + Math.cos(angle) * r * 0.47, Math.sin(angle) * r * 0.47);
    }
    ctx.stroke();
    disc(ctx, shine, side * r * 0.95, -r * 0.04, r * 0.05);
  }
  ctx.strokeStyle = metal;
  ctx.lineWidth = r * 0.09;
  ctx.beginPath();
  ctx.moveTo(-r * 0.12, -r * 0.12);
  ctx.quadraticCurveTo(0, -r * 0.26, r * 0.12, -r * 0.12);
  ctx.stroke();
  ctx.restore();
}

/** A loose lens with a grip tab, or a few single dots that fell off a plate. */
function drawLens(ctx: Ctx, look: Look, x: number, y: number, r: number, rotation: number, rolls: readonly number[]) {
  const color = pick(look.brights, rolls[1]);
  if (rolls[0] < 0.3) {
    const other = pick(look.brights, rolls[2]);
    for (const [dx, dy, size, tone] of [[-0.4, -0.2, 0.42, color], [0.42, 0.1, 0.34, other], [-0.08, 0.56, 0.24, color]] as const) {
      const [px, py] = [x + (dx * Math.cos(rotation) - dy * Math.sin(rotation)) * r, y + (dx * Math.sin(rotation) + dy * Math.cos(rotation)) * r];
      disc(ctx, shadowOf(look), px + r * 0.06, py + r * 0.1, r * size);
      disc(ctx, tone, px, py, r * size);
    }
    return;
  }
  const metal = lerpColor(look.strong, look.night ? look.bg : look.pale, 0.1);
  const [dx, dy] = [Math.cos(rotation), Math.sin(rotation)];
  ctx.strokeStyle = metal;
  ctx.lineCap = 'round';
  ctx.lineWidth = r * 0.3;
  ctx.beginPath();
  ctx.moveTo(x + dx * r * 0.8, y + dy * r * 0.8);
  ctx.lineTo(x + dx * r * 1.2, y + dy * r * 1.2);
  ctx.stroke();
  drawGlass(ctx, look, color, x, y, r * 0.8);
  ring(ctx, metal, x, y, r * 0.82, Math.max(1.4, r * 0.16));
}

// scheme-mode: semantic — bg plates or table, two foregrounds of different hue on every plate, the strongest colour for eyes
export const hiddenAnimalDotPlates: PatternGenerator = {
  name: 'hidden-animal-dot-plates',
  displayName: 'Hidden Animal Dot Plates',
  description:
    'Round eye-test plates packed with coloured dots hide a giraffe, a fox, a crab, a penguin or a seahorse, on a table with lenses and spectacle frames. Color vision test, dot art, hidden animals, optical illusion.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const plateSize = getParam(options, paramDefs, 'plateSize');
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const contrast = getParam(options, paramDefs, 'contrast');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const look = lookOf(bg, fgColors);
    const unit = Math.min(width, height) / granularity;

    drawTable(ctx, look, width, height, unit, whole);

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.03,
      tiers: [
        { radius: 0.315, jitter: 0.08 },
        { radius: 0.165, jitter: 0.12 },
        { radius: 0.062, jitter: 0.25, fill: 0.75 },
      ],
    });
    const cast = shuffledRing(ANIMALS.length, whole);
    const pairShift = Math.floor(whole() * 97);
    const later: (() => void)[] = [];
    for (const { x, y, r, tier, rotation, rand: random } of items) {
      const rolls = Array.from({ length: 6 }, random);
      const [ux, uy] = [Math.round((x - width / 2) / unit / 0.36), Math.round((y - height / 2) / unit / 0.36)];
      const place = Math.abs(ux * 5 + uy * 3 + pairShift);
      const pair = look.pairs[place % look.pairs.length];
      if (tier === 0 || (tier === 1 && rolls[0] < 0.55)) {
        const animal = ANIMALS[cast[(place + (tier === 1 ? 6 : 0)) % cast.length]];
        const plate: Plate = {
          x,
          y,
          r: r * plateSize,
          animal,
          flip: rolls[1] < 0.5 ? -1 : 1,
          turn: (rolls[2] - 0.5) * 0.5,
          tones: dotTones(look, pair, contrast),
          bold: dotTones(look, pair, 1),
          rim: pick(look.brights, rolls[3]),
          dots: [],
        };
        const big = Math.max((tier === 0 ? 0.05 : 0.07) * dotSize, 3 / plate.r);
        const small = Math.max((tier === 0 ? 0.0165 : 0.023) * Math.sqrt(dotSize), 1.1 / plate.r);
        plate.dots = packDots(random, animal, big, small, Math.max(0.0045, 0.45 / plate.r));
        const tilted = tier === 0 && place % 5 === 2;
        if (tilted) drawPegPlate(ctx, look, plate);
        else drawPlate(ctx, look, plate, tier === 0 && rolls[4] < 0.3);
        if (tier === 0 && !tilted && rolls[5] < 0.45) later.push(() => drawMagnifier(ctx, look, plate, rolls[4] * TAU));
      } else if (tier === 1) {
        drawSpectacles(ctx, look, x, y, r, rotation, rolls);
      } else {
        drawLens(ctx, look, x, y, r, rotation, rolls);
      }
    }
    for (const draw of later) draw();
  },
};
