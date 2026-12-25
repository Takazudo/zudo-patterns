import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, tossLayout, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'flowerSize', label: 'Flower Size', min: 0.8, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'petalCount', label: 'Petals', min: 5, max: 10, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'echo', label: 'Echo Rings', min: 1, max: 4, step: 1, defaultValue: 2 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type PetalShape = 'round' | 'lobe' | 'notched';

/** Petals inside a circle of radius 1. `plump` below 1 leaves a gap between neighbours. */
function tracePetals(ctx: Ctx, count: number, shape: PetalShape, scale: number, plump: number, turn: number): void {
  const half = (Math.PI / count) * plump;
  for (let i = 0; i < count; i++) {
    const a = turn + (i / count) * TAU;
    const at = (angle: number, r: number) => [Math.cos(a + angle) * r * scale, Math.sin(a + angle) * r * scale] as const;
    if (shape === 'lobe') {
      // A round lobe that touches the edges of its slice.
      const lobe = (Math.sin(half) / (1 + Math.sin(half))) * scale;
      const [x, y] = [Math.cos(a) * (scale - lobe), Math.sin(a) * (scale - lobe)];
      const lean = Math.PI / 2 + half;
      ctx.moveTo(0, 0);
      ctx.arc(x, y, lobe, a - lean, a + lean);
      ctx.closePath();
      continue;
    }
    const wide = Math.min(half * 1.06, 0.72);
    ctx.moveTo(...at(0, 0.02));
    ctx.bezierCurveTo(...at(-wide * 0.9, 0.3), ...at(-wide, 0.52), ...at(-wide * 0.98, 0.72));
    if (shape === 'notched') {
      ctx.bezierCurveTo(...at(-wide * 0.96, 0.98), ...at(-wide * 0.3, 1.1), ...at(0, 0.88));
      ctx.bezierCurveTo(...at(wide * 0.3, 1.1), ...at(wide * 0.96, 0.98), ...at(wide * 0.98, 0.72));
    } else {
      ctx.bezierCurveTo(...at(-wide * 0.94, 0.94), ...at(-wide * 0.45, 1.005), ...at(0, 1.005));
      ctx.bezierCurveTo(...at(wide * 0.45, 1.005), ...at(wide * 0.94, 0.94), ...at(wide * 0.98, 0.72));
    }
    ctx.bezierCurveTo(...at(wide, 0.52), ...at(wide * 0.9, 0.3), ...at(0, 0.02));
    ctx.closePath();
  }
}

interface Bloom {
  r: number;
  petals: number;
  shape: PetalShape;
  turn: number;
  echoes: number;
  /** Colours from the middle outwards: button, heart, inner petal, petal, then the echoes. */
  colors: readonly string[];
  ink: string;
  rand: Rand;
}

function drawBloom(ctx: Ctx, bloom: Bloom): void {
  const { r, petals, shape, turn, echoes, colors, ink } = bloom;
  const [button, heart, inner, petal, ...echoColors] = colors;
  const [heartRoll, veinRoll] = [bloom.rand(), bloom.rand()];
  const line = Math.max(r * 0.05, Math.min(1, r * 0.09));
  // Small flowers keep to petals and a heart, so they stay clear.
  const plain = r < 32;
  const step = (r * (0.14 + 0.045 * echoes)) / (echoes + 0.5);
  const reach = r - step * echoes - line;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // Echoes are the same outline, each drawn a step further out.
  const band = (color: string, out: number) => {
    ctx.beginPath();
    tracePetals(ctx, petals, shape, reach, 1, turn);
    ctx.strokeStyle = color;
    ctx.lineWidth = out * 2;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fill();
  };
  band(ink, step * echoes + line);
  for (let i = echoes; i > 0; i--) band(echoColors[(i - 1) % echoColors.length], step * i);
  band(ink, line * 0.6);

  ctx.beginPath();
  tracePetals(ctx, petals, shape, reach, 0.9, turn);
  ctx.fillStyle = petal;
  ctx.fill();
  if (inner !== petal && !plain) {
    ctx.beginPath();
    tracePetals(ctx, petals, shape === 'notched' ? 'round' : shape, reach * 0.72, 0.52, turn);
    ctx.fillStyle = inner;
    ctx.fill();
  }

  const core = reach * (0.3 + heartRoll * 0.1);
  for (const [color, size] of [[ink, core + line * 0.9], [heart, core], [ink, core * 0.66 + line * 0.35], [button, core * 0.66 - line * 0.35]] as const) {
    ctx.beginPath();
    ctx.arc(0, 0, size, 0, TAU);
    ctx.fillStyle = color;
    ctx.fill();
  }
  if (veinRoll < 0.5 && !plain) {
    ctx.beginPath();
    ctx.arc(0, 0, core * 0.24, 0, TAU);
    ctx.fillStyle = ink;
    ctx.fill();
  }
}

// scheme-mode: semantic — the darkest colour draws the outlines, everything else fills petals and echoes
export const flowerPowerDaisies: PatternGenerator = {
  name: 'flower-power-daisies',
  displayName: 'Flower Power Daisies',
  description:
    'Bold late-1960s flowers packed close: fat round petals, thick outlines, big button centres and layered colour echoes in three sizes, with half-hidden blooms and dots between them. Hippie, retro.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const flowerSize = getParam(options, paramDefs, 'flowerSize');
    const petalCount = Math.round(getParam(options, paramDefs, 'petalCount'));
    const echo = Math.round(getParam(options, paramDefs, 'echo'));
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const unit = Math.min(width, height) / granularity;
    const all = [...new Set([bg, ...fgColors])];
    const ink = all.reduce((best, color) => (contrastRatio(color, '#ffffff') > contrastRatio(best, '#ffffff') ? color : best));
    const paints = all.filter((color) => color !== ink && contrastRatio(color, ink) >= 1.3);
    if (paints.length === 0) paints.push(bg);

    /** Four or more colours in which neighbours differ, as far as the palette allows. */
    const colorsFor = (random: Rand, echoes: number): string[] => {
      const start = Math.floor(random() * paints.length);
      const stride = 1 + Math.floor(random() * Math.max(1, paints.length - 1));
      const picked: string[] = [];
      const pool = [...paints];
      let at = start;
      for (let i = 0; i < 4 + echoes; i++) {
        if (paints.length === 1) {
          // One paint and the ink take turns, with the petals always in paint.
          picked.push(i === 3 || i === 0 ? paints[0] : i < 3 ? ink : (i - 4) % 2 === 0 ? ink : paints[0]);
          continue;
        }
        if (pool.length === 0) pool.push(...paints.filter((color) => color !== picked[picked.length - 1]));
        at = (at + stride) % pool.length;
        picked.push(...pool.splice(at, 1));
      }
      return picked;
    };
    const shapeOf = (roll: number): PetalShape => (roll < 0.5 ? 'round' : roll < 0.8 ? 'lobe' : 'notched');

    // Half-hidden flowers fill the ground.
    const places = forkPlaces(rand);
    const pitch = 0.35 * unit * flowerSize;
    const cols = Math.ceil(width / 2 / pitch) + 1;
    const rows = Math.ceil(height / 2 / (pitch * 0.87)) + 1;
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const random = places(col, row);
        const [dx, dy, turn, shapeRoll, size] = Array.from({ length: 5 }, random);
        ctx.save();
        ctx.translate(
          width / 2 + (col + (row % 2 === 0 ? 0 : 0.5) + (dx - 0.5) * 0.3) * pitch,
          height / 2 + (row * 0.87 + (dy - 0.5) * 0.3) * pitch,
        );
        drawBloom(ctx, {
          r: pitch * (0.52 + size * 0.14),
          petals: Math.max(5, petalCount - 1),
          shape: shapeOf(shapeRoll),
          turn: turn * TAU,
          echoes: 1,
          colors: colorsFor(random, 1),
          ink,
          rand: random,
        });
        ctx.restore();
      }
    }

    const style = forkRand(rand);
    const offset = style();
    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0,
      tiers: [
        { radius: 0.29 * flowerSize, jitter: 0.1 },
        { radius: 0.165 * flowerSize, jitter: 0.12 },
        { radius: 0.044 * flowerSize, jitter: 0.3, fill: 0.36 },
      ],
    });
    // Dots first and heroes last, so the largest flowers are never covered.
    for (const item of [...items].reverse()) {
      if (item.tier === 2 && item.r < 7) continue;
      const random = item.rand;
      const [shapeRoll, countRoll] = [(random() + offset) % 1, random()];
      ctx.save();
      ctx.translate(item.x, item.y);
      if (item.tier === 2) {
        const [color, heart] = colorsFor(random, 0);
        for (const [fill, share] of [[ink, 1], [color, 0.76], [heart, countRoll < 0.6 ? 0.36 : 0]] as const) {
          ctx.beginPath();
          ctx.arc(0, 0, item.r * share, 0, TAU);
          ctx.fillStyle = fill;
          ctx.fill();
        }
      } else {
        const echoes = item.tier === 0 ? echo : Math.max(1, echo - 1);
        drawBloom(ctx, {
          r: item.r * 1.06,
          petals: Math.max(5, petalCount + (item.tier === 0 ? Math.floor(countRoll * 3) - 1 : Math.floor(countRoll * 2) - 1)),
          shape: shapeOf(shapeRoll),
          turn: item.rotation,
          echoes,
          colors: colorsFor(random, echoes),
          ink,
          rand: random,
        });
      }
      ctx.restore();
    }
  },
};
