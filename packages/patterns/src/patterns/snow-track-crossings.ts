import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'printSize', label: 'Print Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'trails', label: 'Kinds of Trails', min: 2, max: 6, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'freshness', label: 'Freshness (snowed over to crisp)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Walker = 'boot' | 'hare' | 'deer' | 'fox' | 'crow' | 'mouse';

/** Adds up to one print: filled shapes and strokes in the current colours, walking up, half its length is 1. */
type Shape = (ctx: Ctx, side: number) => void;

interface Print {
  shape: Shape;
  /** Forward and sideways from the trail's middle line, and half the print's length. */
  along: number;
  across: number;
  size: number;
  /** Angle away from the walking direction */
  turn: number;
  side: number;
}

interface Gait {
  /** Length of one repeat of the prints */
  stride: number;
  /** Distance between two trails of this walker */
  apart: number;
  prints: (random: Rand) => Print[];
}

const ellipse = (ctx: Ctx, x: number, y: number, rx: number, ry: number, turn = 0) => {
  ctx.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
};

const bootShape: Shape = (ctx, side) => {
  ctx.beginPath();
  // The inner edge of the sole is straighter than the outer one.
  const [inner, outer] = [-side, side];
  ctx.moveTo(inner * 0.27, 0.16);
  ctx.bezierCurveTo(inner * 0.3, -0.2, inner * 0.42, -0.62, inner * 0.28, -0.88);
  ctx.bezierCurveTo(inner * 0.14, -1.06, outer * 0.2, -1.04, outer * 0.34, -0.8);
  ctx.bezierCurveTo(outer * 0.52, -0.46, outer * 0.4, -0.14, outer * 0.28, 0.16);
  ctx.quadraticCurveTo(0, 0.24, inner * 0.27, 0.16);
  ctx.moveTo(-0.27, 0.36);
  ctx.quadraticCurveTo(0, 0.44, 0.27, 0.36);
  ctx.bezierCurveTo(0.34, 0.7, 0.3, 1, 0, 1);
  ctx.bezierCurveTo(-0.3, 1, -0.34, 0.7, -0.27, 0.36);
  ctx.fill();
};

const bootTread: Shape = (ctx, side) => {
  ctx.lineWidth = 0.075;
  ctx.beginPath();
  for (const y of [-0.74, -0.52, -0.3, -0.08]) {
    const half = y < -0.7 ? 0.15 : 0.24;
    ctx.moveTo(side * 0.04 - half, y + 0.06);
    ctx.lineTo(side * 0.04, y - 0.05);
    ctx.lineTo(side * 0.04 + half, y + 0.06);
  }
  for (const y of [0.57, 0.77]) {
    ctx.moveTo(-0.16, y);
    ctx.lineTo(0.16, y);
  }
  ctx.stroke();
};

const pawShape: Shape = (ctx) => {
  ctx.beginPath();
  ctx.moveTo(0, 0.02);
  ctx.bezierCurveTo(0.3, 0.02, 0.62, 0.44, 0.44, 0.74);
  ctx.bezierCurveTo(0.3, 0.92, 0.16, 0.74, 0, 0.74);
  ctx.bezierCurveTo(-0.16, 0.74, -0.3, 0.92, -0.44, 0.74);
  ctx.bezierCurveTo(-0.62, 0.44, -0.3, 0.02, 0, 0.02);
  for (const side of [-1, 1]) {
    ellipse(ctx, side * 0.23, -0.46, 0.185, 0.29, side * 0.08);
    ellipse(ctx, side * 0.6, -0.02, 0.16, 0.26, side * 0.42);
  }
  ctx.fill();
};

const clawShape: Shape = (ctx) => {
  ctx.beginPath();
  for (const side of [-1, 1]) {
    ellipse(ctx, side * 0.27, -0.92, 0.05, 0.11, side * 0.1);
    ellipse(ctx, side * 0.78, -0.42, 0.05, 0.1, side * 0.5);
  }
  ctx.fill();
};

const hoofShape: Shape = (ctx) => {
  ctx.beginPath();
  for (const side of [-1, 1]) {
    ctx.moveTo(side * 0.13, -0.98);
    ctx.bezierCurveTo(side * 0.52, -0.6, side * 0.6, 0.1, side * 0.46, 0.44);
    ctx.bezierCurveTo(side * 0.36, 0.64, side * 0.14, 0.6, side * 0.1, 0.36);
    ctx.bezierCurveTo(side * 0.08, 0, side * 0.2, -0.5, side * 0.13, -0.98);
    ellipse(ctx, side * 0.34, 0.9, 0.12, 0.15, side * -0.3);
  }
  ctx.fill();
};

const longFoot: Shape = (ctx) => {
  ctx.beginPath();
  ctx.moveTo(0, -1);
  ctx.bezierCurveTo(0.42, -1, 0.42, -0.3, 0.3, 0.2);
  ctx.bezierCurveTo(0.26, 0.6, 0.24, 1, 0, 1);
  ctx.bezierCurveTo(-0.24, 1, -0.26, 0.6, -0.3, 0.2);
  ctx.bezierCurveTo(-0.42, -0.3, -0.42, -1, 0, -1);
  ctx.fill();
};

const roundFoot: Shape = (ctx) => {
  ctx.beginPath();
  ellipse(ctx, 0, 0, 0.68, 1);
  ctx.fill();
};

const birdFoot: Shape = (ctx) => {
  ctx.lineWidth = 0.23;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-0.7, -0.62);
  ctx.quadraticCurveTo(-0.3, -0.24, 0, 0.12);
  ctx.quadraticCurveTo(0.3, -0.24, 0.7, -0.62);
  ctx.moveTo(0, -0.95);
  ctx.lineTo(0, 0.9);
  ctx.stroke();
};

/** Two feet in turn: right, then left. */
const inTurn = (shape: Shape, step: number, across: number, size: number, turn: number): Print[] =>
  [1, -1].map((side, i) => ({ shape, along: step * (i + 0.5), across: across * side, size, turn: turn * side, side }));

const GAITS: Record<Walker, Gait> = {
  boot: { stride: 0.36, apart: 1.8, prints: () => inTurn(bootShape, 0.18, 0.042, 0.069, 0.13) },
  // Hares land their long hind feet side by side in front of the two small front feet.
  hare: {
    stride: 0.33,
    apart: 1.6,
   
    prints: (random) => {
      const skew = (random() - 0.5) * 0.02;
      return [
        { shape: longFoot, along: 0.21 + skew, across: 0.037, size: 0.048, turn: 0.1, side: 1 },
        { shape: longFoot, along: 0.21 - skew, across: -0.037, size: 0.048, turn: -0.1, side: -1 },
        { shape: roundFoot, along: 0.108, across: 0.011, size: 0.021, turn: 0, side: 1 },
        { shape: roundFoot, along: 0.05, across: -0.009, size: 0.021, turn: 0, side: -1 },
      ];
    },
  },
  deer: { stride: 0.28, apart: 1.7, prints: () => inTurn(hoofShape, 0.14, 0.029, 0.047, 0.14) },
  // Foxes trot in one straight line, hind paw in the print of the front paw.
  fox: { stride: 0.22, apart: 1.5, prints: () => inTurn(pawShape, 0.11, 0.01, 0.041, 0.03) },
  crow: { stride: 0.15, apart: 1.4, prints: () => inTurn(birdFoot, 0.075, 0.019, 0.032, -0.16) },
  mouse: {
    stride: 0.062,
    apart: 1.3,
   
    prints: () =>
      [1, -1].flatMap((side) => [
        { shape: roundFoot, along: 0.04, across: 0.0135 * side, size: 0.0085, turn: 0.2 * side, side },
        { shape: roundFoot, along: 0.02, across: 0.008 * side, size: 0.0055, turn: 0, side },
      ]),
  },
};
const WALKERS = Object.keys(GAITS) as Walker[];
const COLOR_ORDER: readonly Walker[] = ['boot', 'crow', 'deer', 'mouse', 'hare', 'fox'];

interface Trail {
  walker: Walker;
  /** Direction of the lines */
  angle: number;
  offset: number;
  wave: (t: number, line: number) => number;
}

interface Tones {
  lit: string;
  mid: string;
  dark: string;
}

/** Press one print into the snow. The light comes from the upper left. */
function press(ctx: Ctx, x: number, y: number, angle: number, print: Print, size: number, tones: Tones, depth: number) {
  const step = size * 0.13 * depth;
  const passes: [string, number, Shape][] = [
    [tones.lit, step * 1.7, print.shape],
    [tones.dark, -step * 0.35, print.shape],
    [tones.mid, step * 0.65, print.shape],
  ];
  if (depth > 0.55 && print.shape === bootShape) passes.push([tones.dark, step * 0.65, bootTread]);
  if (depth > 0.4 && print.shape === pawShape) passes.push([tones.dark, 0, clawShape]);
  for (const [color, shift, shape] of passes) {
    ctx.save();
    ctx.translate(x + shift * 0.7, y + shift);
    ctx.rotate(angle);
    ctx.scale(size, size);
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    shape(ctx, print.side);
    ctx.restore();
  }
}

// ── Things lying in the snow. Each fits a circle with radius 1. ──────────────

interface Finds {
  twig: string;
  green: string;
  berry: string;
  leaf: string;
  cone: string;
  glint: string;
}

function drawFind(ctx: Ctx, random: Rand, finds: Finds, flat: string | undefined) {
  const kind = random();
  const paint = (color: string) => flat ?? color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const bend = (random() - 0.5) * 0.3;
  if (kind < 0.36) {
    // Rowan twig with a bunch of berries
    ctx.strokeStyle = paint(finds.twig);
    ctx.lineWidth = 0.085;
    ctx.beginPath();
    ctx.moveTo(-0.95, 0.3);
    ctx.quadraticCurveTo(-0.3, bend, 0.34, -0.1);
    ctx.moveTo(-0.4, 0.09 + bend * 0.4);
    ctx.lineTo(-0.2, 0.5);
    ctx.moveTo(-0.1, bend * 0.5);
    ctx.lineTo(-0.02, -0.46);
    ctx.stroke();
    for (const [x, y, turn] of [[-0.2, 0.5, 0.9], [-0.02, -0.46, -1.1], [-0.62, 0.16, -2.4]]) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.fillStyle = paint(finds.green);
      ctx.beginPath();
      ctx.moveTo(-0.04, 0);
      ctx.quadraticCurveTo(0.2, -0.24, 0.52, 0);
      ctx.quadraticCurveTo(0.2, 0.24, -0.04, 0);
      ctx.fill();
      ctx.restore();
    }
    for (const [x, y] of [[0.36, -0.36], [0.68, -0.28], [0.3, -0.02], [0.84, 0.02], [0.4, 0.28], [0.7, 0.32], [0.57, 0]]) {
      ctx.fillStyle = paint(finds.berry);
      ctx.beginPath();
      ctx.arc(x, y, 0.185, 0, TAU);
      ctx.fill();
      if (flat) continue;
      ctx.fillStyle = finds.glint;
      ctx.beginPath();
      ctx.arc(x - 0.06, y - 0.07, 0.045, 0, TAU);
      ctx.fill();
    }
  } else if (kind < 0.68) {
    // Fir sprig
    const spine = (t: number) => [-0.95 + t * 1.85, 0.22 - t * 0.34 + Math.sin(t * Math.PI) * bend];
    ctx.strokeStyle = paint(finds.green);
    ctx.lineWidth = 0.09;
    ctx.beginPath();
    for (let i = 0; i < 12; i++) {
      const t = 0.14 + (i / 11) * 0.84;
      const [x, y] = spine(t);
      const reach = 0.46 * (0.55 + 0.6 * Math.sin(0.5 + t * 2.3)) * (t > 0.9 ? 0.6 : 1);
      for (const side of [-1, 1]) {
        ctx.moveTo(x, y);
        ctx.lineTo(x + reach * 0.85, y + side * reach * 0.86);
      }
    }
    ctx.stroke();
    ctx.strokeStyle = paint(finds.twig);
    ctx.lineWidth = 0.08;
    ctx.beginPath();
    for (let i = 0; i <= 8; i++) {
      const [x, y] = spine(i / 8);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  } else if (kind < 0.86) {
    // Oak leaf
    ctx.fillStyle = paint(finds.leaf);
    ctx.beginPath();
    ctx.moveTo(-0.62, 0);
    const lobes = [[-0.42, 0.26], [-0.02, 0.4], [0.4, 0.32]];
    for (const [x, reach] of lobes) {
      ctx.bezierCurveTo(x - 0.2, -reach * 1.5, x + 0.2, -reach * 1.5, x + 0.18, -reach * 0.42);
    }
    ctx.bezierCurveTo(0.85, -0.3, 0.98, -0.1, 0.92, 0);
    ctx.bezierCurveTo(0.98, 0.1, 0.85, 0.3, 0.58, 0.13);
    for (const [x, reach] of [...lobes].reverse()) {
      ctx.bezierCurveTo(x + 0.2, reach * 1.5, x - 0.2, reach * 1.5, x - 0.22, reach * 0.42);
    }
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = paint(finds.twig);
    ctx.lineWidth = 0.055;
    ctx.beginPath();
    ctx.moveTo(-0.98, 0.06);
    ctx.quadraticCurveTo(-0.5, -0.04, 0.72, 0);
    for (const x of [-0.3, 0.06, 0.4]) {
      ctx.moveTo(x - 0.1, 0);
      ctx.lineTo(x + 0.06, -0.24);
      ctx.moveTo(x - 0.1, 0);
      ctx.lineTo(x + 0.06, 0.24);
    }
    ctx.stroke();
  } else {
    // Fir cone: overlapping scales, the tip last
    const rows = [[-0.62, 0.3, 3], [-0.36, 0.42, 4], [-0.08, 0.42, 4], [0.2, 0.34, 3], [0.46, 0.2, 2], [0.68, 0, 1]];
    ctx.lineWidth = 0.05;
    ctx.fillStyle = paint(finds.cone);
    ctx.strokeStyle = paint(finds.glint);
    ctx.beginPath();
    ctx.ellipse(-0.6, 0, 0.36, 0.44, 0, 0, TAU);
    ctx.fill();
    for (const [x, half, count] of rows) {
      for (let i = 0; i < count; i++) {
        const y = count === 1 ? 0 : -half + (i / (count - 1)) * half * 2;
        ctx.beginPath();
        ctx.moveTo(x - 0.22, y - 0.15);
        ctx.quadraticCurveTo(x + 0.12, y - 0.2, x + 0.27, y);
        ctx.quadraticCurveTo(x + 0.12, y + 0.2, x - 0.22, y + 0.15);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }
  }
}

// scheme-mode: semantic — bg snow, one foreground per trail pressed in tints, natural hues for twigs and berries
export const snowTrackCrossings: PatternGenerator = {
  name: 'snow-track-crossings',
  displayName: 'Snow Track Crossings',
  description:
    'Fresh snow from above, crossed by trails of boots, hare, deer, fox, crow and mouse, each with its true gait, among soft drifts, fir twigs and red berries. Winter footprints.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const printSize = getParam(options, paramDefs, 'printSize');
    const kinds = getParam(options, paramDefs, 'trails');
    const freshness = getParam(options, paramDefs, 'freshness');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const place = forkPlaces(rand);

    const unit = Math.min(width, height) / granularity;
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const cool = nearestHue(withoutColor(pool, ink), 215);
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const white = lerpColor(bg, '#ffffff', night ? 0.24 : 0.92);
    const shade = lerpColor(bg, cool, night ? 0.13 : 0.075);
    const deepShade = lerpColor(bg, cool, night ? 0.24 : 0.16);

    // ── Trails: every walker crosses the plane along its own set of lines
    const spin = whole() * TAU;
    const order = [...WALKERS].map((walker) => ({ walker, rank: whole() - (walker === 'mouse' ? 0 : 0.45) })).sort((a, b) => a.rank - b.rank);
    const trails: Trail[] = order.map(({ walker }, i) => {
      const [a, b, c] = [whole() * TAU, whole() * TAU, whole()];
      const reach = 0.1 + c * 0.08;
      return {
        walker,
        // The golden angle keeps any number of directions well apart.
        angle: spin + i * 2.39996 + (whole() - 0.5) * 0.3,
        offset: (whole() - 0.5) * 0.62,
        wave: (t, line) => Math.sin(t * 2.1 + a + line * 1.7) * reach + Math.sin(t * 4.6 + b + line) * 0.022,
      };
    });
    const active = trails.slice(0, kinds);
    const reach = Math.hypot(width, height) / 2 / unit + 0.3;
    // Where a print is only a few pixels long it gets a stronger tone and a little more size.
    const tiny = Math.max(0, Math.min(1, (320 - unit) / 180));

    /** Distance from a place (relative to the centre, in units) to the nearest trail of one walker. */
    const away = ({ walker, angle, offset, wave }: Trail, x: number, y: number) => {
      const [c, s] = [Math.cos(angle), Math.sin(angle)];
      const [t, v] = [x * c + y * s, -x * s + y * c];
      const { apart } = GAITS[walker];
      const near = Math.round((v - offset) / apart);
      return Math.min(...[near - 1, near, near + 1].map((line) => Math.abs(v - offset - line * apart - wave(t, line))));
    };

    // ── Drifts and glints
    ctx.save();
    const drifts = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.02,
      tiers: [
        { radius: 0.3, jitter: 0.25, fill: 0.75 },
        { radius: 0.12, jitter: 0.25, fill: 0.5 },
      ],
    });
    const wind = whole() * 0.5 - 0.25;
    for (const { x, y, r, rand: random } of drifts) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(wind + (random() - 0.5) * 0.3);
      ctx.scale(r * 1.15, r);
      const [crest, tail] = [0.26 + random() * 0.18, random() * 0.16];
      const drift = (depth: number, color: string) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(-1, 0.12);
        ctx.bezierCurveTo(-0.6, -crest, 0.1, -crest * 1.3, 0.42, -0.06);
        ctx.quadraticCurveTo(0.62, 0.1, 1, tail);
        ctx.bezierCurveTo(0.6, tail + 0.1 * depth, 0.44, 0.02 + 0.26 * depth, 0.16, -crest * 0.66 + 0.5 * depth);
        ctx.bezierCurveTo(-0.1, -crest * 0.9 + 0.44 * depth, -0.6, 0.04 + 0.12 * depth, -1, 0.12);
        ctx.fill();
      };
      ctx.save();
      ctx.translate(0, -0.035);
      drift(0.5, white);
      ctx.restore();
      drift(1, shade);
      drift(0.42, deepShade);
      ctx.restore();
    }
    const glints = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.05,
      tiers: tiny > 0.4 ? [] : [{ radius: 0.015, jitter: 0.35, fill: 0.16 }],
      accept: (x, y) => active.every((trail) => away(trail, (x - width / 2) / unit, (y - height / 2) / unit) > 0.09),
    });
    ctx.fillStyle = lerpColor(bg, cool, 0.42);
    ctx.beginPath();
    for (const { x, y, r } of glints) {
      for (let i = 0; i < 8; i++) {
        const angle = (i / 8) * TAU;
        const d = i % 2 ? r * 0.24 : r;
        if (i === 0) ctx.moveTo(x + d, y);
        else ctx.lineTo(x + Math.cos(angle) * d, y + Math.sin(angle) * d);
      }
      ctx.closePath();
    }
    ctx.fill();

    // ── Twigs, berries, leaves and cones on clean snow
    const clear = pool.filter((color) => contrastRatio(color, bg) >= (night ? 2.3 : 1.6));
    const natural = withoutColor(clear.length > 1 ? clear : pool, ink);
    const finds: Finds = {
      twig: ink,
      green: nearestHue(natural, 130),
      berry: nearestHue(natural, 2),
      leaf: nearestHue(natural, 34),
      cone: lerpColor(nearestHue(natural, 24), ink, 0.45),
      glint: contrastingColor(nearestHue(natural, 2), [bg, ink], 1.3),
    };
    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.12,
      tiers: [
        { radius: 0.105, jitter: 0.15, fill: 0.7 },
        { radius: 0.055, jitter: 0.2, fill: 0.3 },
      ],
      accept: (x, y, r) =>
        trails.every((trail) => away(trail, (x - width / 2) / unit, (y - height / 2) / unit) > r / unit + (trail.walker === 'boot' ? 0.075 : 0.045)),
    });
    for (const { x, y, r, rotation, rand: random } of items) {
      const seed = Math.floor(random() * 4294967296);
      for (const flat of [lerpColor(bg, night ? '#000000' : cool, night ? 0.5 : 0.3), undefined]) {
        ctx.save();
        const shift = flat ? r * 0.13 : 0;
        ctx.translate(x + shift * 0.7, y + shift);
        ctx.rotate(rotation);
        ctx.scale(r, r);
        drawFind(ctx, place(9, seed), finds, flat);
        ctx.restore();
      }
    }

    // ── Prints
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const importance = (walker: Walker) => WALKERS.indexOf(walker);
    // Heavy and thin prints need the strongest colours, wide ones can take a paler one.
    const byContrast = [...new Set(clear.length > 1 ? clear : pool)].sort((a, b) => contrastRatio(b, bg) - contrastRatio(a, bg));
    const split = Math.ceil(byContrast.length / 2);
    const rotate = (colors: string[], by: number) => colors.map((_, i) => colors[(i + by) % colors.length]);
    const turn = Math.floor(whole() * 60);
    const hues = [...rotate(byContrast.slice(0, split), turn), ...rotate(byContrast.slice(split), turn)];
    const inks = trails.map(({ walker }) => hues[COLOR_ORDER.indexOf(walker) % hues.length]);
    const rows = active
      .map((trail, i) => ({ trail, color: inks[i], index: i }))
      .sort((a, b) => importance(a.trail.walker) - importance(b.trail.walker));
    // Bigger walkers come first. A smaller one leaves out a step that would land in a print already there.
    const CELL = 0.16;
    const taken = new Map<string, { x: number; y: number; r: number }[]>();
    const isFree = (x: number, y: number, r: number) => {
      const [cx, cy] = [Math.floor(x / CELL), Math.floor(y / CELL)];
      for (let gy = cy - 1; gy <= cy + 1; gy++) {
        for (let gx = cx - 1; gx <= cx + 1; gx++) {
          for (const other of taken.get(`${gx},${gy}`) ?? []) {
            if (Math.hypot(other.x - x, other.y - y) < other.r + r) return false;
          }
        }
      }
      return true;
    };
    for (const { trail, color, index } of rows) {
      const { walker, angle, offset, wave } = trail;
      const gait = GAITS[walker];
      const [c, s] = [Math.cos(angle), Math.sin(angle)];
      const steps: { x: number; y: number; r: number }[] = [];
      const depth = Math.max(0.2, freshness - (index % 3) * 0.08);
      const strength = 0.4 + 0.2 * tiny + (0.6 - 0.2 * tiny) * depth;
      const tones: Tones = night
        ? {
            lit: lerpColor(bg, lerpColor(color, '#ffffff', 0.35), strength),
            mid: lerpColor(bg, color, (0.78 + 0.22 * tiny) * strength),
            dark: lerpColor(bg, '#000000', 0.6 * strength),
          }
        : {
            lit: white,
            mid: lerpColor(bg, color, (0.8 + 0.2 * tiny) * strength),
            dark: lerpColor(bg, lerpColor(color, ink, 0.5), strength),
          };
      for (let line = Math.floor((-reach - offset) / gait.apart); line <= (reach - offset) / gait.apart + 1; line++) {
        const own = place(1, importance(walker), line);
        const direction = own() < 0.5 ? 1 : -1;
        const start = own() * gait.stride;
        const at = (t: number, across: number) => {
          const v = offset + line * gait.apart + wave(t, line);
          const slope = Math.atan(wave(t + 0.01, line) - wave(t - 0.01, line)) * 50;
          const lean = Math.atan(slope / 50 / 0.02);
          const [px, py] = [t - Math.sin(lean) * across, v + Math.cos(lean) * across];
          return { x: px * c - py * s, y: px * s + py * c, lean };
        };
        if (walker === 'mouse') {
          // The tail leaves a fine line between the feet.
          ctx.strokeStyle = tones.mid;
          ctx.lineWidth = 0.0032 * printSize;
          ctx.lineCap = 'round';
          ctx.beginPath();
          for (let i = Math.floor(-reach / 0.02); i <= reach / 0.02; i++) {
            const { x, y } = at(i * 0.02, Math.sin(i * 0.9) * 0.0022);
            if (i % 5 === 4) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
        for (let i = Math.floor((-reach - start) / gait.stride) - 1; i <= (reach - start) / gait.stride + 1; i++) {
          const random = place(2, importance(walker), line, i);
          for (const print of gait.prints(random)) {
            const jitter = (random() - 0.5) * 0.06;
            const t = i * gait.stride + start + direction * print.along;
            const { x, y, lean } = at(t, direction * print.across);
            const size = print.size * printSize * (1 + 0.3 * tiny);
            const margin = 0.5;
            if (Math.abs(x) > width / 2 / unit + margin || Math.abs(y) > height / 2 / unit + margin) continue;
            if (!isFree(x, y, size * 0.85)) continue;
            steps.push({ x, y, r: size * 0.85 });
            const facing = angle + lean + (direction > 0 ? Math.PI / 2 : -Math.PI / 2) + print.turn + jitter;
            press(ctx, x, y, facing, print, size, tones, depth);
          }
        }
      }
      for (const step of steps) {
        const key = `${Math.floor(step.x / CELL)},${Math.floor(step.y / CELL)}`;
        const cell = taken.get(key);
        if (cell) cell.push(step);
        else taken.set(key, [step]);
      }
    }
    ctx.restore();
  },
};
