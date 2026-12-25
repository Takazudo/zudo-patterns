import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  blobPoints,
  contrastingColor,
  enterVisibleFrame,
  forkPlaces,
  hasWarmth,
  nearestHue,
  tossLayout,
  traceClosedPath,
  withoutColor,
  type Point,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'puddleSize', label: 'Puddle Size', min: 0.85, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'rain', label: 'Rain', min: 0.15, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'leaves', label: 'Fallen Leaves', min: 0.15, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fill();
}

function box(ctx: Ctx, color: string, x: number, y: number, w: number, h: number, r = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function shape(ctx: Ctx, color: string, trace: () => void) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace();
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, trace: () => void) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace();
  ctx.stroke();
}

interface Tones {
  sky: string;
  skyLow: string;
  far: string;
  walls: readonly string[];
  roofs: readonly string[];
  window: string;
  ink: string;
  pale: string;
  sun: string;
  cloud: string;
  leaf: readonly string[];
  /** Line that keeps a figure apart from the street. */
  gap: string;
}

// ── The town, drawn upright: street level on y = 0, roofs near y = -0.8 ─────

function drawHouse(ctx: Ctx, x: number, w: number, h: number, tones: Tones, own: readonly number[]) {
  const wall = pick(tones.walls, own[0]);
  const roof = contrastingColor(wall, [pick(tones.roofs, own[1]), tones.ink, tones.pale], 1.3);
  const style = Math.floor(own[2] * 5);
  const mid = x + w / 2;
  const rise = w * 0.55;
  box(ctx, wall, x, -h, w, h);
  if (style === 0) {
    poly(ctx, roof, [[x - w * 0.06, -h], [mid, -h - rise], [x + w * 1.06, -h]]);
    disc(ctx, tones.window, mid, -h - rise * 0.38, w * 0.09);
  } else if (style === 1) {
    // Stepped gable
    for (let i = 0; i < 4; i++) box(ctx, wall, x + w * 0.125 * i, -h - rise * 0.27 * (i + 1), w * (1 - 0.25 * i), rise * 0.29);
    line(ctx, roof, w * 0.05, () => {
      for (let i = 0; i < 4; i++) {
        ctx.moveTo(x + w * 0.125 * i, -h - rise * 0.27 * i);
        ctx.lineTo(x + w * 0.125 * i, -h - rise * 0.27 * (i + 1));
        ctx.lineTo(x + w * 0.125 * (i + 1), -h - rise * 0.27 * (i + 1));
        ctx.moveTo(x + w * (1 - 0.125 * i), -h - rise * 0.27 * i);
        ctx.lineTo(x + w * (1 - 0.125 * i), -h - rise * 0.27 * (i + 1));
        ctx.lineTo(x + w * (1 - 0.125 * (i + 1)), -h - rise * 0.27 * (i + 1));
      }
    });
    disc(ctx, tones.window, mid, -h - rise * 0.45, w * 0.1);
  } else if (style === 2) {
    // Mansard with two dormers
    poly(ctx, roof, [[x - w * 0.04, -h], [x + w * 0.12, -h - rise * 0.8], [x + w * 0.88, -h - rise * 0.8], [x + w * 1.04, -h]]);
    for (const u of [0.32, 0.68]) box(ctx, tones.window, x + w * u - w * 0.08, -h - rise * 0.52, w * 0.16, rise * 0.4, w * 0.08);
  } else if (style === 3) {
    // Turret
    poly(ctx, roof, [[x - w * 0.1, -h], [mid, -h - rise * 1.7], [x + w * 1.1, -h]]);
    line(ctx, tones.ink, w * 0.05, () => {
      ctx.moveTo(mid, -h - rise * 1.7);
      ctx.lineTo(mid, -h - rise * 2);
    });
  } else {
    box(ctx, roof, x - w * 0.05, -h - w * 0.1, w * 1.1, w * 0.13);
    box(ctx, roof, x + w * 0.62, -h - w * 0.36, w * 0.16, w * 0.3);
  }
  // Windows with frames, one storey after the other
  const cols = w > 0.3 ? 3 : 2;
  const storey = 0.155;
  for (let row = 0; row * storey < h - 0.2; row++) {
    for (let col = 0; col < cols; col++) {
      const cw = w / cols;
      const wx = x + col * cw + cw * 0.24;
      const wy = -h + 0.045 + row * storey;
      const lit = (own[(row * 3 + col + 4) % own.length] * 5.3) % 1 < 0.72;
      box(ctx, lerpColor(wall, tones.pale, 0.6), wx - cw * 0.06, wy - 0.01, cw * 0.64, 0.1);
      box(ctx, lit ? tones.window : lerpColor(tones.ink, tones.sky, 0.25), wx, wy, cw * 0.52, 0.08);
      box(ctx, lerpColor(wall, tones.pale, 0.6), wx + cw * 0.235, wy, cw * 0.05, 0.08);
    }
  }
}

function drawLamp(ctx: Ctx, x: number, h: number, tones: Tones) {
  disc(ctx, withAlpha(tones.window, 0.28), x, -h, 0.15);
  line(ctx, tones.ink, 0.03, () => {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, -h + 0.06);
    ctx.moveTo(x - 0.05, -h + 0.06);
    ctx.lineTo(x + 0.05, -h + 0.06);
  });
  poly(ctx, tones.window, [[x - 0.045, -h + 0.05], [x - 0.065, -h - 0.06], [x + 0.065, -h - 0.06], [x + 0.045, -h + 0.05]]);
  poly(ctx, tones.ink, [[x - 0.085, -h - 0.055], [x, -h - 0.13], [x + 0.085, -h - 0.055]]);
}

function drawTree(ctx: Ctx, x: number, h: number, tones: Tones, own: readonly number[]) {
  const color = contrastingColor(tones.sky, [pick(tones.leaf, own[19]), ...tones.leaf, tones.ink], 1.25);
  const light = lerpColor(color, tones.pale, 0.28);
  const crown: readonly (readonly [number, number, number])[] = [[-0.24, -0.56, 0.15], [0.25, -0.58, 0.15], [-0.13, -0.76, 0.17], [0.14, -0.78, 0.17], [0, -0.62, 0.18], [0.01, -0.92, 0.12]];
  for (const [dx, dy, r] of crown) disc(ctx, color, x + dx * h, dy * h, r * h);
  line(ctx, tones.ink, h * 0.07, () => {
    ctx.moveTo(x, 0);
    ctx.quadraticCurveTo(x + h * 0.03, -h * 0.25, x, -h * 0.5);
  });
  line(ctx, tones.ink, h * 0.032, () => {
    for (const [dx, dy, from] of [[-0.24, -0.58, 0.32], [0.26, -0.6, 0.36], [-0.12, -0.8, 0.46], [0.13, -0.84, 0.48]]) {
      ctx.moveTo(x, -h * from);
      ctx.quadraticCurveTo(x + dx * h * 0.3, (dy * 0.7 - from * 0.3) * h, x + dx * h, dy * h);
    }
  });
  for (const [dx, dy, r] of [[-0.29, -0.62, 0.055], [-0.16, -0.86, 0.06], [0.07, -0.7, 0.055], [0.2, -0.86, 0.06], [0.31, -0.62, 0.05], [-0.06, -0.6, 0.045]]) disc(ctx, light, x + dx * h, dy * h, r * h);
}

/** A person of height 1 who stands on the origin. */
function drawChild(ctx: Ctx, look: { coat: string; boots: string; canopy: string; canopy2: string; hop: boolean; skin: string }, tones: Tones) {
  const { coat, boots, canopy, canopy2, hop, skin } = look;
  const { gap, ink, pale } = tones;
  const outlined = (color: string, trace: () => void) => {
    ctx.beginPath();
    trace();
    ctx.closePath();
    ctx.strokeStyle = gap;
    ctx.lineWidth = 0.035;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fill();
  };
  const spread = hop ? 0.14 : 0.075;
  // Legs and rubber boots
  for (const side of [-1, 1]) {
    const lift = hop ? (side > 0 ? 0.07 : 0.03) : 0;
    ctx.save();
    ctx.translate(side * spread, -lift);
    if (hop) ctx.rotate(side * -0.28);
    outlined(ink, () => ctx.rect(-0.034, -0.32, 0.068, 0.16));
    outlined(boots, () => {
      ctx.moveTo(-0.055, -0.21);
      ctx.lineTo(0.055, -0.21);
      ctx.lineTo(0.052, -0.09);
      ctx.quadraticCurveTo(side * 0.06 + 0.06, -0.075, side * 0.06 + 0.06, -0.012);
      ctx.lineTo(side * 0.06 - 0.06, -0.012);
      ctx.quadraticCurveTo(side * 0.06 - 0.06, -0.075, -0.052, -0.09);
    });
    box(ctx, lerpColor(boots, pale, 0.5), -0.055, -0.21, 0.11, 0.026);
    box(ctx, ink, side * 0.06 - 0.066, -0.022, 0.132, 0.026, 0.008);
    ctx.restore();
  }
  if (!hop) {
    // Umbrella
    line(ctx, gap, 0.05, () => {
      ctx.moveTo(0.18, -0.4);
      ctx.lineTo(0.13, -1.18);
    });
    line(ctx, ink, 0.02, () => {
      ctx.moveTo(0.18, -0.4);
      ctx.lineTo(0.13, -1.2);
    });
    ctx.save();
    ctx.translate(0.13, -0.92);
    ctx.rotate(0.07);
    const rim = [-0.44, -0.27, -0.09, 0.09, 0.27, 0.44];
    const dome = () => {
      ctx.moveTo(-0.44, 0.03);
      ctx.bezierCurveTo(-0.4, -0.2, -0.18, -0.29, 0, -0.29);
      ctx.bezierCurveTo(0.18, -0.29, 0.4, -0.2, 0.44, 0.03);
      for (let i = 4; i >= 0; i--) ctx.quadraticCurveTo((rim[i] + rim[i + 1]) / 2, -0.05, rim[i], 0.03);
    };
    outlined(canopy, dome);
    ctx.save();
    ctx.beginPath();
    dome();
    ctx.clip();
    for (const i of [1, 3]) {
      shape(ctx, canopy2, () => {
        ctx.moveTo(0, -0.3);
        ctx.quadraticCurveTo(rim[i] * 0.95, -0.2, rim[i], 0.06);
        ctx.lineTo(rim[i + 1], 0.06);
        ctx.quadraticCurveTo(rim[i + 1] * 0.95, -0.2, 0, -0.3);
      });
    }
    ctx.restore();
    ctx.restore();
  }
  // Coat
  const shade = lerpColor(coat, ink, 0.22);
  outlined(coat, () => {
    ctx.moveTo(-0.1, -0.64);
    ctx.quadraticCurveTo(-0.17, -0.46, -0.215, -0.25);
    ctx.quadraticCurveTo(0, -0.21, 0.215, -0.25);
    ctx.quadraticCurveTo(0.17, -0.46, 0.1, -0.64);
  });
  poly(ctx, shade, [[0.06, -0.62], [0.1, -0.64], [0.212, -0.25], [0.1, -0.235]]);
  line(ctx, shade, 0.014, () => {
    ctx.moveTo(0, -0.6);
    ctx.lineTo(0, -0.23);
  });
  for (const y of [-0.54, -0.45, -0.36]) disc(ctx, lerpColor(coat, pale, 0.65), 0.035, y, 0.014);
  // Arms
  const arms: readonly Dot[][] = hop ? [[[-0.11, -0.58], [-0.34, -0.72]], [[0.11, -0.58], [0.34, -0.74]]] : [[[-0.12, -0.58], [-0.2, -0.38]], [[0.1, -0.56], [0.175, -0.44]]];
  for (const [[ax, ay], [bx, by]] of arms) {
    const bend = () => {
      ctx.moveTo(ax, ay);
      ctx.quadraticCurveTo((ax + bx) / 2 + (hop ? 0 : Math.sign(ax) * 0.05), (ay + by) / 2 + (hop ? 0.05 : 0), bx, by);
    };
    line(ctx, gap, 0.105, bend);
    line(ctx, coat, 0.075, bend);
    disc(ctx, skin, bx + Math.sign(bx) * 0.015, by + (hop ? -0.02 : 0.02), 0.032);
  }
  // Head in a rain hat
  disc(ctx, gap, 0, -0.735, 0.135);
  disc(ctx, skin, 0, -0.735, 0.115);
  outlined(coat, () => {
    ctx.moveTo(-0.17, -0.745);
    ctx.bezierCurveTo(-0.13, -0.8, -0.13, -0.91, 0, -0.915);
    ctx.bezierCurveTo(0.13, -0.91, 0.13, -0.8, 0.17, -0.745);
    ctx.quadraticCurveTo(0, -0.83, -0.17, -0.745);
  });
  const face = contrastingColor(skin, [ink, pale], 1.8);
  for (const x of [-0.04, 0.04]) disc(ctx, face, x, -0.725, 0.0125, 0.016);
  line(ctx, face, 0.011, () => ctx.arc(0, -0.7, 0.032, 0.15 * Math.PI, 0.85 * Math.PI));
}

function drawLeaf(ctx: Ctx, x: number, y: number, r: number, turn: number, kind: number, color: string, vein: string) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(1, 0.72);
  ctx.rotate(turn);
  ctx.scale(r, r);
  shape(ctx, color, () => {
    if (kind < 0.4) {
      // Maple
      const lobes: Dot[] = [[0, -1], [0.18, -0.52], [0.62, -0.72], [0.5, -0.32], [1, -0.12], [0.5, 0.12], [0.6, 0.5], [0.1, 0.34], [0, 0.4]];
      for (const [px, py] of lobes) ctx.lineTo(px, py);
      for (const [px, py] of [...lobes].reverse()) ctx.lineTo(-px, py);
    } else if (kind < 0.7) {
      ctx.moveTo(0, -1);
      ctx.bezierCurveTo(0.62, -0.5, 0.5, 0.35, 0, 0.6);
      ctx.bezierCurveTo(-0.5, 0.35, -0.62, -0.5, 0, -1);
    } else {
      // Ginkgo
      ctx.moveTo(0, 0.5);
      ctx.quadraticCurveTo(-0.3, 0, -0.98, -0.2);
      ctx.quadraticCurveTo(-0.72, -0.92, -0.1, -0.86);
      ctx.lineTo(0, -0.5);
      ctx.lineTo(0.1, -0.86);
      ctx.quadraticCurveTo(0.72, -0.92, 0.98, -0.2);
      ctx.quadraticCurveTo(0.3, 0, 0, 0.5);
    }
  });
  line(ctx, vein, 0.1, () => {
    ctx.moveTo(0, -0.55);
    ctx.lineTo(0, 0.95);
  });
  ctx.restore();
}

function drawPaperBoat(ctx: Ctx, x: number, y: number, s: number, light: string, shade: string, dark: string) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  for (const [flip, alpha] of [[-0.8, 0.45], [1, 1]] as const) {
    ctx.save();
    ctx.scale(1, flip);
    ctx.globalAlpha = alpha;
    poly(ctx, shade, [[-0.3, -0.36], [0, -0.92], [0.3, -0.36]]);
    poly(ctx, light, [[0, -0.92], [0.3, -0.36], [0, -0.3]]);
    poly(ctx, light, [[-0.95, -0.5], [0, -0.38], [0.95, -0.5], [0.55, 0], [-0.55, 0]]);
    poly(ctx, shade, [[0, -0.38], [0.95, -0.5], [0.55, 0]]);
    line(ctx, dark, 0.035, () => {
      ctx.moveTo(-0.95, -0.5);
      ctx.lineTo(0, -0.38);
      ctx.lineTo(0.95, -0.5);
    });
    ctx.restore();
  }
  ctx.restore();
}

interface Puddle {
  x: number;
  y: number;
  /** Half width and half height. */
  rx: number;
  ry: number;
  tier: number;
  outline: Point[];
  own: number[];
}

// scheme-mode: semantic — bg tints the street, the puddles hold the foreground colours
export const puddleReflections: PatternGenerator = {
  name: 'puddle-reflections',
  displayName: 'Puddle Reflections',
  description:
    'A cobbled street after the rain: puddles mirror gabled houses, street lamps, trees and the sky upside down, with rain rings, fallen leaves, paper boats and children in rubber boots at the edge. Autumn, rainy day, city.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const puddleSize = getParam(options, paramDefs, 'puddleSize');
    const rain = getParam(options, paramDefs, 'rain');
    const leaves = getParam(options, paramDefs, 'leaves');
    // Softened, so that the finest setting still shows the little scenes and not specks.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.65;
    const { width, height } = enterVisibleFrame(ctx, options);
    const unit = Math.min(width, height) / granularity;
    const place = forkPlaces(rand);
    const [cx, cy] = [width / 2, height / 2];

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = withoutColor(withoutColor(byLight, ink), pale);
    const colors = found.some((color) => color !== pale) ? found : [0.25, 0.42, 0.6].map((t) => lerpColor(ink, pale, t));
    const dark = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const cool = nearestHue(colors, 215);
    const warm = nearestHue(colors, 40);
    const stone = dark ? lerpColor(bg, lerpColor(pale, cool, 0.5), 0.17) : lerpColor(bg, lerpColor(ink, cool, 0.25), 0.24);
    const joint = dark ? lerpColor(bg, ink, 0.4) : lerpColor(stone, ink, 0.2);
    const stones = [-0.07, -0.03, 0, 0.045, 0.1].map((t) => lerpColor(stone, t < 0 ? ink : pale, Math.abs(t) * (dark ? 0.7 : 1.3)));
    let sky = lerpColor(cool, pale, dark ? 0.32 : 0.36);
    for (let i = 0; i < 6 && contrastRatio(sky, stone) < 1.5; i++) sky = dark ? lerpColor(sky, pale, 0.2) : lerpColor(sky, lerpColor(cool, ink, 0.2), 0.25);
    const lamp = lerpColor(nearestHue(colors, 46), pale, 0.3);
    const walls = colors.filter((color) => contrastRatio(color, sky) >= 1.18);
    const tones: Tones = {
      sky,
      skyLow: lerpColor(sky, warm, 0.32),
      far: lerpColor(sky, lerpColor(ink, cool, 0.4), 0.3),
      walls: [...(walls.length > 0 ? walls : colors), lerpColor(pale, sky, 0.12)],
      roofs: [lerpColor(ink, cool, 0.2), ...colors.map((color) => lerpColor(color, ink, 0.35))],
      window: contrastRatio(lamp, sky) > 1.05 ? lamp : pale,
      ink,
      pale,
      sun: lerpColor(warm, pale, 0.45),
      cloud: lerpColor(sky, pale, 0.6),
      leaf: [20, 45, 5].map((hue) => nearestHue(colors, hue)).map((color) => (contrastRatio(color, stone) < 1.12 ? lerpColor(color, ink, 0.22) : color)),
      gap: dark ? lerpColor(bg, ink, 0.3) : lerpColor(stone, pale, 0.55),
    };

    // ── Cobbles, laid in rows; they stay calm so that the mirrors lead ──
    ctx.fillStyle = joint;
    ctx.fillRect(0, 0, width, height);
    const cell = Math.max(unit * 0.056, 15);
    const course = cell * 0.62;
    const [rowReach, colReach] = [Math.ceil(cy / course) + 1, Math.ceil(cx / cell) + 2];
    const paths: { x: number; y: number; w: number; h: number }[][] = stones.map(() => []);
    for (let row = -rowReach; row <= rowReach; row++) {
      for (let col = -colReach; col <= colReach; col++) {
        const [tone, a, b, c] = rolls(place(1, row, col), 4);
        const y = cy + row * course + Math.sin((col * cell) / unit * 1.6 + row * 0.05) * unit * 0.018;
        const x = cx + (col + (((row % 2) + 2) % 2) * 0.5) * cell + (a - 0.5) * cell * 0.1;
        paths[Math.floor(tone * stones.length)].push({ x, y, w: cell * mix(0.84, 0.95, b), h: course * mix(0.8, 0.92, c) });
      }
    }
    paths.forEach((list, i) => {
      ctx.fillStyle = stones[i];
      ctx.beginPath();
      for (const { x, y, w, h } of list) ctx.roundRect(x - w / 2, y - h / 2, w, h, h * 0.42);
      ctx.fill();
    });

    // ── Puddles ──
    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.03,
      tiers: [
        { radius: 0.3, jitter: 0.12, fill: 1 },
        { radius: 0.115, jitter: 0.25, fill: 0.7 },
        { radius: 0.042, jitter: 0.3, fill: 0.4 },
      ],
    });
    const puddles: Puddle[] = items.map(({ x, y, r, tier, rand: random }) => {
      const own = rolls(random, 40);
      const rx = r * mix(1.06, 1.22, own[0]) * puddleSize;
      const ry = rx * mix(0.56, 0.66, own[1]);
      const outline = blobPoints(random, { x: 0, y: 0, rx, ry, points: tier === 0 ? 11 : 8, irregularity: 0.17 });
      return { x, y, rx, ry, tier, outline, own };
    });
    puddles.sort((a, b) => a.y - b.y);

    const lookFor = (own: readonly number[]) => {
      const coat = contrastingColor(stone, [pick([warm, nearestHue(colors, 5), warm], own[20]), ...colors, pale], 1.35);
      const rest = colors.filter((color) => color !== coat);
      const canopy = contrastingColor(stone, [pick(rest.length > 0 ? rest : colors, own[21]), ...rest, pale, ink], 1.3);
      return {
        coat,
        boots: contrastingColor(stone, [pick(rest.length > 0 ? rest : colors, own[22]), nearestHue(colors, 5), ink, pale], 1.4),
        canopy,
        canopy2: contrastingColor(canopy, [pale, ink], 1.3),
        hop: own[23] < 0.36,
        skin: hasWarmth([bg, ...fgColors]) ? pick(['#f3cfae', '#c98d62', '#8a5a3c'], own[19]) : lerpColor(pale, stone, 0.12),
      };
    };
    /** Where somebody stands: on the far edge, or in the air above the middle. */
    const childOf = ({ x, y, rx, ry, tier, own }: Puddle) => {
      if (tier !== 0 || own[24] > 0.62 || rx < 34) return undefined;
      const look = lookFor(own);
      const side = own[25] < 0.5 ? -1 : 1;
      const tall = (rx * 0.74) / puddleSize ** 0.6;
      return look.hop ? { look, tall, x: x + side * rx * 0.3, y: y - ry * 0.12, floor: y + ry * 0.08 } : { look, tall, x: x + side * rx * 0.5, y: y - ry * 0.68, floor: y - ry * 0.68 };
    };

    /** The picture in the water: sky below, the town hanging from the far edge. */
    const paintMirror = (puddle: Puddle, detail: boolean) => {
      const { rx, ry, own } = puddle;
      const glow = ctx.createLinearGradient(0, -ry, 0, ry * 1.1);
      glow.addColorStop(0, tones.skyLow);
      glow.addColorStop(0.55, tones.sky);
      glow.addColorStop(1, lerpColor(tones.sky, cool, 0.35));
      ctx.fillStyle = glow;
      ctx.fillRect(-rx * 1.4, -ry * 1.5, rx * 2.8, ry * 3);
      if (!detail) {
        disc(ctx, tones.cloud, rx * 0.2, ry * 0.2, rx * 0.4, ry * 0.12);
        return;
      }
      ctx.save();
      const s = (ry * 2) / 1.2;
      ctx.translate(0, -ry * 1.12);
      ctx.scale(s, -s * 1.12);
      const half = (rx * 1.3) / s;
      const sunX = mix(-0.5, 0.5, own[2]) * half;
      disc(ctx, withAlpha(tones.sun, 0.4), sunX, -0.98, 0.15);
      disc(ctx, tones.sun, sunX, -0.98, 0.1);
      for (const i of [0, 1, 2]) {
        const [x, y, w] = [mix(-0.9, 0.9, own[3 + i]) * half, -mix(0.88, 1.08, own[6 + i]), mix(0.16, 0.3, own[9 + i])];
        box(ctx, tones.cloud, x - w, y, w * 2, 0.045, 0.022);
        box(ctx, tones.cloud, x - w * 0.5, y - 0.032, w * 1.1, 0.045, 0.022);
      }
      // Pale roofs behind, then the houses.
      let at = -half;
      for (let i = 0; at < half && i < 14; i++) {
        const w = mix(0.16, 0.28, own[(i + 11) % own.length]);
        const h = mix(0.5, 0.78, own[(i * 3 + 5) % own.length]);
        poly(ctx, tones.far, [[at, 0], [at, -h], [at + w / 2, -h - w * 0.5], [at + w, -h], [at + w, 0]]);
        at += w;
      }
      at = -half - own[12] * 0.2;
      for (let i = 0; at < half && i < 14; i++) {
        const w = mix(0.22, 0.36, own[(i * 5 + 13) % own.length]);
        const h = mix(0.36, 0.66, own[(i * 7 + 2) % own.length]);
        drawHouse(ctx, at, w, h, tones, own.slice(i + 5, i + 20));
        at += w + (own[(i + 17) % own.length] < 0.25 ? 0.14 : 0.012);
      }
      drawTree(ctx, mix(0.12, 0.62, own[14]) * half * (own[15] < 0.5 ? -1 : 1), 0.74, tones, own);
      drawLamp(ctx, mix(0.1, 0.55, own[16]) * half * (own[15] < 0.5 ? 1 : -1), 0.52, tones);
      ctx.restore();
      const child = childOf(puddle);
      if (child) {
        ctx.save();
        ctx.translate(child.x - puddle.x, 2 * child.floor - child.y - puddle.y);
        ctx.scale(child.tall, -child.tall * 0.92);
        drawChild(ctx, child.look, { ...tones, gap: withAlpha(tones.ink, 0.25) });
        ctx.restore();
      }
    };

    const splash = Math.max(1, unit * 0.0032);
    for (const puddle of puddles) {
      const { x, y, rx, ry, tier, outline, own } = puddle;
      if (rx < 9 || x + rx * 1.5 < 0 || x - rx * 1.5 > width || y + ry * 1.6 < 0 || y - ry * 1.6 > height) continue;
      const trace = (grow: number) => {
        ctx.beginPath();
        traceClosedPath(ctx, outline.map((point) => ({ x: point.x * grow, y: point.y * grow })));
      };
      ctx.save();
      ctx.translate(x, y);
      // Wet stones around it, then a shallow edge through which they still show.
      const wet = lerpColor(joint, ink, 0.35);
      for (const [grow, alpha] of [[1.17, 0.14], [1.11, 0.22], [1.055, 0.34]]) {
        ctx.fillStyle = withAlpha(wet, alpha);
        trace(grow);
        ctx.fill();
      }
      ctx.fillStyle = withAlpha(tones.sky, 0.45);
      trace(1);
      ctx.fill();
      ctx.save();
      trace(0.95);
      ctx.clip();
      const detail = tier < 2 && rx > 16;
      paintMirror(puddle, detail);

      // Rings bend the picture a little.
      const rings = Math.round(mix(1, 5.4, rain) * [1, 0.45, 0.2][tier]);
      for (let i = 0; i < rings && rx > 12; i++) {
        const [px, py] = [mix(-0.72, 0.72, (own[26 + i] * 3.3) % 1) * rx, mix(-0.55, 0.68, (own[27 + i] * 5.1) % 1) * ry];
        const big = unit * mix(0.045, 0.095, own[28 + i]) * [1, 0.7, 0.4][tier];
        for (const [outer, inner, stretch] of [[1, 0.72, 1.07], [0.46, 0.24, 0.93]]) {
          ctx.save();
          ctx.beginPath();
          ctx.ellipse(px, py, big * outer, big * outer * 0.42, 0, 0, TAU);
          ctx.ellipse(px, py, big * inner, big * inner * 0.42, 0, 0, TAU);
          ctx.clip('evenodd');
          ctx.translate(px, py);
          ctx.scale(stretch, stretch);
          ctx.translate(-px, -py + big * 0.06);
          if (detail && tier === 0) paintMirror(puddle, true);
          ctx.fillStyle = withAlpha(pale, 0.16);
          ctx.fillRect(px - big * 1.2, py - big, big * 2.4, big * 2);
          ctx.restore();
          line(ctx, withAlpha(pale, 0.85), splash, () => ctx.ellipse(px, py, big * outer, big * outer * 0.42, 0, 0, TAU));
          line(ctx, withAlpha(ink, 0.28), splash, () => ctx.ellipse(px, py + splash * 1.2, big * outer, big * outer * 0.42, 0, 0.1 * Math.PI, 0.9 * Math.PI));
        }
        line(ctx, pale, splash * 1.3, () => {
          for (const dx of [-0.16, 0, 0.16]) {
            ctx.moveTo(px + dx * big * 0.5, py);
            ctx.lineTo(px + dx * big * 1.1, py - big * (dx === 0 ? 0.34 : 0.22));
          }
        });
      }
      // Glints near the front edge
      line(ctx, withAlpha(pale, 0.6), splash * 1.4, () => {
        for (const [i, v] of [[30, 0.7], [31, 0.8], [32, 0.58]]) {
          const gx = mix(-0.5, 0.4, own[i]) * rx;
          ctx.moveTo(gx, v * ry);
          ctx.lineTo(gx + rx * 0.16, v * ry);
        }
      });
      ctx.restore();
      line(ctx, withAlpha(pale, 0.55), Math.max(1, unit * 0.003), () => traceClosedPath(ctx, outline.map((point) => ({ x: point.x * 0.965, y: point.y * 0.965 }))));
      if (tier === 1 && own[33] < 0.45 && rx > 22) {
        drawPaperBoat(ctx, mix(-0.3, 0.3, own[34]) * rx, ry * 0.32, rx * 0.26, pale, lerpColor(pale, cool, 0.28), lerpColor(cool, ink, 0.4));
      }
      ctx.restore();
    }

    // ── Leaves, on the stones and on the water ──
    const fallen = tossLayout(rand, { width, height, granularity, gap: 0.012, tiers: [{ radius: 0.026, jitter: 0.35, fill: 0.62 }] });
    for (const { x, y, r, rotation, rand: random } of fallen) {
      const [there, tone, kind] = rolls(random, 3);
      if (there > leaves || r < 3.4) continue;
      const color = contrastingColor(stone, [pick(tones.leaf, tone), ...tones.leaf, warm, lerpColor(warm, ink, 0.4)], 1.1);
      drawLeaf(ctx, x + r * 0.12, y + r * 0.16, r, rotation, kind, withAlpha(ink, 0.28), withAlpha(ink, 0));
      drawLeaf(ctx, x, y, r, rotation, kind, color, lerpColor(color, ink, 0.35));
    }

    // ── Children ──
    for (const puddle of puddles) {
      const child = childOf(puddle);
      if (!child) continue;
      const { x, y, tall, look } = child;
      if (look.hop) {
        line(ctx, pale, splash * 1.5, () => {
          for (let i = 0; i < 9; i++) {
            const angle = mix(-0.92, -0.08, i / 8) * Math.PI;
            const [from, to] = [tall * 0.2, tall * mix(0.27, 0.36, puddle.own[(i * 3) % 40])];
            ctx.moveTo(x + Math.cos(angle) * from * 1.25, child.floor + Math.sin(angle) * from * 0.5);
            ctx.lineTo(x + Math.cos(angle) * to * 1.25, child.floor + Math.sin(angle) * to * 0.7);
          }
        });
      }
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(tall, tall);
      drawChild(ctx, look, tones);
      ctx.restore();
    }

    // ── Rain ──
    const lane = unit * 0.085;
    const [lanes, drops] = [Math.ceil(cx / lane) + 3, Math.ceil(cy / (unit * 0.2)) + 1];
    line(ctx, withAlpha(dark ? pale : lerpColor(pale, cool, 0.12), dark ? 0.4 : 0.75), Math.max(1, unit * 0.0032), () => {
      for (let row = -drops; row <= drops; row++) {
        for (let i = -lanes; i <= lanes; i++) {
          const [there, a, b, c] = rolls(place(2, i, row), 4);
          if (there > rain * 0.62) continue;
          const [px, py] = [cx + (i + a) * lane, cy + (row + b) * unit * 0.2];
          const long = unit * mix(0.03, 0.075, c);
          ctx.moveTo(px, py);
          ctx.lineTo(px - long * 0.24, py + long);
        }
      }
    });
    ctx.restore();
  },
};
