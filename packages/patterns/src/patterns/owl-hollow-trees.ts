import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'trunkWidth', label: 'Trunk Width', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'owls', label: 'Owls (some to every hollow)', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'barkDetail', label: 'Bark Detail', min: 0.25, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** All sizes are shares of the canvas's short side. */
const NEAR = { step: 0.82, half: 0.195, hollow: 0.62 };
const MIDDLE = { step: 0.82, half: 0.105, hollow: 0.7 };
const FAR = { step: 0.27, half: 0.04 };
const FLIGHT_X = 1.64;
const FLIGHT_Y = 1.36;

type Ctx = CanvasRenderingContext2D;
type Kind = 'horned' | 'barn' | 'tawny' | 'longEared' | 'snowy';
const KINDS: readonly Kind[] = ['horned', 'barn', 'tawny', 'longEared', 'snowy'];
type Mood = 'awake' | 'asleep' | 'wink';

interface Plumage {
  coat: string;
  shade: string;
  chest: string;
  mark: string;
  disc: string;
  iris: string;
  pupil: string;
  shine: string;
  beak: string;
  gap: string;
  gapWidth: number;
}

function cut(ctx: Ctx, fill: string, gap: string, width: number) {
  ctx.lineJoin = 'round';
  ctx.strokeStyle = gap;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.fill();
}

// ── Owls. The body is 1 wide, the face sits about (0, -0.4). ────────────────

function drawFace(ctx: Ctx, p: Plumage, kind: Kind, mood: Mood, look: number) {
  const { coat, shade, disc, iris, pupil, shine, beak } = p;
  const eyes = kind === 'barn' ? 0.17 : 0.215;
  const eyeY = kind === 'barn' ? -0.4 : -0.42;
  ctx.fillStyle = disc;
  ctx.beginPath();
  if (kind === 'barn') {
    // Heart-shaped face
    ctx.moveTo(0, -0.06);
    ctx.bezierCurveTo(-0.36, -0.14, -0.5, -0.4, -0.38, -0.6);
    ctx.bezierCurveTo(-0.28, -0.76, -0.08, -0.74, 0, -0.58);
    ctx.bezierCurveTo(0.08, -0.74, 0.28, -0.76, 0.38, -0.6);
    ctx.bezierCurveTo(0.5, -0.4, 0.36, -0.14, 0, -0.06);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = shade;
    ctx.lineWidth = 0.03;
    ctx.stroke();
  } else {
    for (const side of [-1, 1]) {
      ctx.moveTo(side * eyes + 0.235, eyeY);
      ctx.ellipse(side * eyes, eyeY, 0.235, 0.25, 0, 0, TAU);
    }
    ctx.fill();
    // Fine rays around the eyes
    ctx.strokeStyle = lerpColor(disc, shade, 0.55);
    ctx.lineWidth = 0.018;
    ctx.beginPath();
    for (const side of [-1, 1]) {
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * TAU;
        ctx.moveTo(side * eyes + Math.cos(a) * 0.175, eyeY + Math.sin(a) * 0.185);
        ctx.lineTo(side * eyes + Math.cos(a) * 0.222, eyeY + Math.sin(a) * 0.236);
      }
    }
    ctx.stroke();
  }
  for (const side of [-1, 1]) {
    const [x, y] = [side * eyes, eyeY];
    if (mood === 'asleep' || (mood === 'wink' && side === 1)) {
      ctx.strokeStyle = contrastingColor(disc, [pupil, coat, shade], 2);
      ctx.lineWidth = 0.04;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(x, y - 0.05, 0.12, 0.12 * Math.PI, 0.88 * Math.PI);
      for (const a of [0.28, 0.5, 0.72]) {
        ctx.moveTo(x + Math.cos(a * Math.PI) * 0.12, y - 0.05 + Math.sin(a * Math.PI) * 0.12);
        ctx.lineTo(x + Math.cos(a * Math.PI) * 0.165, y - 0.05 + Math.sin(a * Math.PI) * 0.165);
      }
      ctx.stroke();
      continue;
    }
    const outer = kind === 'barn' ? 0.1 : 0.155;
    ctx.fillStyle = kind === 'barn' ? pupil : iris;
    ctx.strokeStyle = pupil;
    ctx.lineWidth = 0.03;
    ctx.beginPath();
    ctx.arc(x, y, outer, 0, TAU);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = pupil;
    ctx.beginPath();
    ctx.arc(x + look * 0.035, y + 0.008, kind === 'barn' ? outer : 0.092, 0, TAU);
    ctx.fill();
    ctx.fillStyle = shine;
    ctx.beginPath();
    ctx.arc(x + look * 0.035 - 0.032, y - 0.035, 0.03, 0, TAU);
    ctx.fill();
  }
  if (kind === 'horned' || kind === 'longEared') {
    // Brow that runs down between the eyes
    ctx.fillStyle = coat;
    ctx.beginPath();
    ctx.moveTo(0, -0.24);
    ctx.quadraticCurveTo(-0.05, -0.52, -0.44, -0.64);
    ctx.quadraticCurveTo(-0.14, -0.82, 0, -0.72);
    ctx.quadraticCurveTo(0.14, -0.82, 0.44, -0.64);
    ctx.quadraticCurveTo(0.05, -0.52, 0, -0.24);
    ctx.fill();
  } else if (kind !== 'barn') {
    // Round eyebrows and a few forehead feathers give a mild face
    ctx.strokeStyle = shade;
    ctx.lineCap = 'round';
    ctx.lineWidth = 0.035;
    ctx.beginPath();
    for (const [x, y] of [[0, -0.7], [-0.1, -0.74], [0.1, -0.74], [0, -0.78], [-0.2, -0.75], [0.2, -0.75]]) {
      ctx.moveTo(x, y - 0.02);
      ctx.lineTo(x, y + 0.02);
    }
    ctx.stroke();
  }
  ctx.fillStyle = beak;
  ctx.strokeStyle = disc;
  ctx.lineWidth = 0.02;
  ctx.beginPath();
  ctx.moveTo(0, -0.38);
  ctx.quadraticCurveTo(0.085, -0.32, 0.05, -0.24);
  ctx.quadraticCurveTo(0.02, -0.17, 0, -0.14);
  ctx.quadraticCurveTo(-0.02, -0.17, -0.05, -0.24);
  ctx.quadraticCurveTo(-0.085, -0.32, 0, -0.38);
  ctx.stroke();
  ctx.fill();
}

function traceHead(ctx: Ctx, kind: Kind) {
  ctx.moveTo(-0.52, -0.2);
  ctx.bezierCurveTo(-0.55, -0.38, -0.52, -0.52, -0.46, -0.62);
  if (kind === 'horned') {
    ctx.quadraticCurveTo(-0.52, -0.86, -0.5, -1.06);
    ctx.quadraticCurveTo(-0.28, -0.96, -0.16, -0.82);
    ctx.lineTo(0.16, -0.82);
    ctx.quadraticCurveTo(0.28, -0.96, 0.5, -1.06);
    ctx.quadraticCurveTo(0.52, -0.86, 0.46, -0.62);
  } else if (kind === 'longEared') {
    ctx.quadraticCurveTo(-0.34, -0.78, -0.3, -1.22);
    ctx.quadraticCurveTo(-0.12, -1.04, -0.07, -0.8);
    ctx.lineTo(0.07, -0.8);
    ctx.quadraticCurveTo(0.12, -1.04, 0.3, -1.22);
    ctx.quadraticCurveTo(0.34, -0.78, 0.46, -0.62);
  } else {
    ctx.bezierCurveTo(-0.32, -0.88, 0.32, -0.88, 0.46, -0.62);
  }
  ctx.bezierCurveTo(0.52, -0.52, 0.55, -0.38, 0.52, -0.2);
}

function chestMarks(ctx: Ctx, kind: Kind, mark: string, top: number, bottom: number) {
  ctx.strokeStyle = mark;
  ctx.fillStyle = mark;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  const step = 0.125;
  for (let row = 0; top + row * step < bottom; row++) {
    const y = top + row * step;
    if (kind === 'horned') {
      ctx.moveTo(-0.3, y);
      ctx.quadraticCurveTo(0, y + 0.07, 0.3, y);
      continue;
    }
    for (let i = -3; i <= 3; i++) {
      const x = (i + (row % 2) * 0.5) * 0.135;
      if (Math.abs(x) > 0.34) continue;
      if (kind === 'tawny') {
        ctx.moveTo(x - 0.045, y - 0.03);
        ctx.lineTo(x, y + 0.03);
        ctx.lineTo(x + 0.045, y - 0.03);
      } else if (kind === 'longEared') {
        ctx.moveTo(x, y - 0.035);
        ctx.lineTo(x, y + 0.035);
      } else if (kind === 'snowy') {
        ctx.moveTo(x - 0.06, y - 0.02);
        ctx.quadraticCurveTo(x, y + 0.07, x + 0.06, y - 0.02);
      } else {
        ctx.moveTo(x + 0.021, y);
        ctx.arc(x, y, 0.021, 0, TAU);
      }
    }
  }
  if (kind === 'barn') ctx.fill();
  else {
    ctx.lineWidth = kind === 'horned' ? 0.042 : 0.032;
    ctx.stroke();
  }
}

/** Sitting owl. `bottom` is where its body ends. */
function drawOwl(ctx: Ctx, p: Plumage, kind: Kind, mood: Mood, look: number, bottom: number) {
  const { coat, shade, chest, mark, gap, gapWidth } = p;
  ctx.beginPath();
  traceHead(ctx, kind);
  ctx.bezierCurveTo(0.6, 0.1, 0.58, bottom * 0.7, 0.34, bottom);
  ctx.lineTo(-0.34, bottom);
  ctx.bezierCurveTo(-0.58, bottom * 0.7, -0.6, 0.1, -0.52, -0.2);
  ctx.closePath();
  cut(ctx, coat, gap, gapWidth * 2);
  ctx.beginPath();
  ctx.ellipse(0, bottom * 0.52, 0.36, bottom * 0.6, 0, 0, TAU);
  ctx.fillStyle = chest;
  ctx.fill();
  ctx.save();
  ctx.clip();
  chestMarks(ctx, kind, mark, -0.02, bottom * 1.05);
  ctx.restore();
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(side * 0.53, -0.12);
    ctx.bezierCurveTo(side * 0.64, 0.2, side * 0.58, bottom * 0.8, side * 0.34, bottom * 1.02);
    ctx.bezierCurveTo(side * 0.34, bottom * 0.6, side * 0.42, 0.1, side * 0.53, -0.12);
    ctx.closePath();
    ctx.fillStyle = shade;
    ctx.fill();
  }
  if (kind === 'horned' || kind === 'longEared') {
    ctx.fillStyle = shade;
    ctx.beginPath();
    for (const side of [-1, 1]) {
      if (kind === 'horned') {
        ctx.moveTo(side * 0.44, -0.96);
        ctx.quadraticCurveTo(side * 0.3, -0.88, side * 0.26, -0.78);
        ctx.lineTo(side * 0.42, -0.7);
      } else {
        ctx.moveTo(side * 0.26, -1.08);
        ctx.quadraticCurveTo(side * 0.16, -0.98, side * 0.14, -0.8);
        ctx.lineTo(side * 0.27, -0.78);
      }
      ctx.closePath();
    }
    ctx.fill();
  }
  drawFace(ctx, p, kind, mood, look);
}

/** Owl in flight, seen from the front. Its wings reach from -1.9 to 1.9. */
function drawFlight(ctx: Ctx, p: Plumage, kind: Kind) {
  const { coat, shade, chest, beak, gap, gapWidth } = p;
  // Tail
  ctx.beginPath();
  ctx.moveTo(-0.16, 0.5);
  ctx.lineTo(-0.34, 1.02);
  ctx.quadraticCurveTo(-0.22, 1.1, -0.12, 1.04);
  ctx.quadraticCurveTo(0, 1.14, 0.12, 1.04);
  ctx.quadraticCurveTo(0.22, 1.1, 0.34, 1.02);
  ctx.lineTo(0.16, 0.5);
  ctx.closePath();
  cut(ctx, shade, gap, gapWidth * 2);
  for (const side of [-1, 1]) {
    // Long feathers fan out from the wrist, shorter ones lie over them
    const fan = (scale: number, from: number, to: number, count: number, long: number, short: number, wide: number) => {
      for (let i = 0; i < count; i++) {
        const t = i / (count - 1);
        const angle = from + (to - from) * t;
        const length = (long + (short - long) * t ** 0.8) * scale;
        const [ox, oy] = [0.86 - 0.62 * t, -0.52 + 0.4 * t];
        const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
        const point = (along: number, across: number) => [side * (ox + cos * along - sin * across), oy + sin * along + cos * across] as const;
        const w = wide * scale;
        const [a, b, c, d, e] = [point(0, -w * 0.6), point(length * 0.86, -w), point(length * 1.06, 0), point(length * 0.86, w), point(0, w * 0.6)];
        ctx.beginPath();
        ctx.moveTo(...a);
        ctx.lineTo(...b);
        ctx.quadraticCurveTo(...c, ...d);
        ctx.lineTo(...e);
        ctx.closePath();
        cut(ctx, i % 2 ? shade : lerpColor(shade, coat, 0.4), gap, gapWidth * 0.8);
        const [f, g] = [point(length * 0.6, -w * 0.86), point(length * 0.6, w * 0.86)];
        ctx.strokeStyle = chest;
        ctx.lineWidth = 0.045;
        ctx.beginPath();
        ctx.moveTo(...f);
        ctx.lineTo(...g);
        ctx.stroke();
      }
    };
    fan(1, -0.28, 1.5, 9, 1.06, 0.66, 0.1);
    ctx.beginPath();
    ctx.moveTo(side * 0.16, -0.3);
    ctx.bezierCurveTo(side * 0.44, -0.44, side * 0.62, -0.84, side * 1.0, -0.8);
    ctx.bezierCurveTo(side * 1.3, -0.76, side * 1.42, -0.62, side * 1.36, -0.5);
    for (const [x, y] of [[1.2, -0.24], [1.0, -0.04], [0.78, 0.1], [0.54, 0.18], [0.2, 0.2]]) {
      ctx.quadraticCurveTo(side * (x + 0.2), y + 0.02, side * x, y);
    }
    ctx.closePath();
    cut(ctx, coat, gap, gapWidth);
    ctx.strokeStyle = chest;
    ctx.lineWidth = 0.04;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (const [x, y] of [[0.46, -0.36], [0.68, -0.44], [0.92, -0.56], [0.58, -0.18], [0.8, -0.26], [1.04, -0.38], [0.44, -0.02], [0.7, -0.04]]) {
      ctx.moveTo(side * (x - 0.06), y);
      ctx.quadraticCurveTo(side * x, y + 0.08, side * (x + 0.06), y - 0.02);
    }
    ctx.stroke();
  }
  // Feet
  ctx.strokeStyle = beak;
  ctx.lineWidth = 0.05;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const side of [-1, 1]) {
    for (const toe of [-0.07, 0, 0.07]) {
      ctx.moveTo(side * 0.14, 0.62);
      ctx.lineTo(side * 0.16 + toe, 0.78);
    }
  }
  ctx.stroke();
  ctx.save();
  ctx.scale(0.76, 0.76);
  drawOwl(ctx, p, kind, 'awake', 0, 0.86);
  ctx.restore();
}

// scheme-mode: semantic — bg mist and gaps, dark or muted foregrounds for trunks, bright ones for owls and leaves
export const owlHollowTrees: PatternGenerator = {
  name: 'owl-hollow-trees',
  displayName: 'Owl Hollow Trees',
  description:
    'Tall forest trunks with wavy bark and round hollows from which owls look out: horned, barn, tawny, long-eared and snowy owls, some fast asleep, one flying past on wide wings. Woodland night birds.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const trunkWidth = getParam(options, paramDefs, 'trunkWidth');
    const owls = getParam(options, paramDefs, 'owls');
    const barkDetail = getParam(options, paramDefs, 'barkDetail');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    // ── Colours
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= (night ? 2.1 : 1.3));
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const bright = withoutColor(pool, ink);
    const single = new Set(bright).size < 2;
    const woods = [nearestHue(bright, 14), nearestHue(bright, 220), nearestHue(bright, 290), nearestHue(bright, 14)].map((color) =>
      single ? lerpColor(ink, bg, night ? 0.6 : 0.3) : lerpColor(color, night ? bg : ink, night ? 0.5 : 0.52),
    );
    const hole = night ? bg : ink;
    const iris = nearestHue(bright, 48);
    const beak = nearestHue(bright, 30);
    const accents = [nearestHue(bright, 5), iris, nearestHue(bright, 140)];

    const unit = Math.min(width, height) / granularity;
    const halfW = width / 2 / unit;
    const halfH = height / 2 / unit;
    const seen = pictureTest(options, { unit });
    const thin = 1 / unit;

    const plumage = (random: Rand, against: string, r: number): Plumage => {
      const [pick, tone] = [random(), random()];
      const chosen = bright[Math.floor(pick * bright.length)];
      const pale = night ? ink : bg;
      const coat = contrastingColor(against, [chosen, nearestHue(bright, 30), pale], 1.75);
      const dark = night ? bg : ink;
      const chest = lerpColor(coat, pale, tone < 0.5 ? 0.62 : 0.78);
      return {
        coat,
        shade: lerpColor(coat, dark, 0.34),
        chest: contrastingColor(coat, [chest, pale, dark], 1.25),
        mark: lerpColor(coat, dark, 0.2),
        disc: contrastingColor(coat, [lerpColor(coat, pale, 0.85), dark], 1.25),
        iris: contrastingColor(coat, [iris, nearestHue(bright, 14), pale], 1.15),
        pupil: dark,
        shine: pale,
        beak: contrastingColor(lerpColor(coat, pale, 0.85), [beak, dark], 1.4),
        gap: against,
        gapWidth: Math.max(0.03, 1.2 / (r * unit)),
      };
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    const edge = (random: Rand) => {
      const [a, b, c] = [random() * TAU, random() * TAU, random()];
      return (v: number) => Math.sin(v * 2.6 + a) * 0.5 + Math.sin(v * 6.3 + b) * 0.28 + (c - 0.5) * 0.3;
    };
    const traceTrunk = (x: number, half: number, left: (v: number) => number, right: (v: number) => number) => {
      const step = 0.05;
      const count = Math.ceil(halfH / step) + 1;
      ctx.beginPath();
      for (let i = -count; i <= count; i++) ctx.lineTo(x - half * (1 + left(i * step) * 0.11), i * step);
      for (let i = count; i >= -count; i--) ctx.lineTo(x + half * (1 + right(i * step) * 0.11), i * step);
      ctx.closePath();
    };

    // ── Far trunks: plain shapes in the mist
    const farCols = Math.ceil(halfW / FAR.step) + 1;
    for (let i = -farCols; i <= farCols; i++) {
      const random = place(0, i);
      const [dx, wide, tone, stub] = Array.from({ length: 4 }, random);
      const x = (i + (dx - 0.5) * 0.7) * FAR.step;
      const half = FAR.half * (0.6 + wide * 0.8);
      const color = lerpColor(woods[Math.floor(tone * woods.length)], bg, night ? 0.62 : 0.76);
      traceTrunk(x, half, edge(random), edge(random));
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineCap = 'round';
      ctx.lineWidth = half * 0.4;
      ctx.beginPath();
      const rows = Math.ceil(halfH / 0.5) + 1;
      for (let row = -rows; row <= rows; row++) {
        const y = (row + stub) * 0.5;
        const side = row % 2 ? 1 : -1;
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + side * 0.05, y - 0.01, x + side * (0.07 + half), y - 0.08);
      }
      ctx.stroke();
    }

    /** A trunk with bark lines, hollows and what grows on it. */
    const drawTrunk = (layer: number, i: number, plan: typeof NEAR, haze: number) => {
      const random = place(1 + layer, i);
      const [dx, wide, tone, slide] = Array.from({ length: 4 }, random);
      const x = (i + (layer ? 0.5 : 0) + (dx - 0.5) * 0.24) * plan.step;
      const half = plan.half * trunkWidth * (0.88 + wide * 0.26);
      if (Math.abs(x) > halfW + half * 1.3 + 0.35) return;
      const wood = lerpColor(woods[Math.floor(tone * woods.length)], bg, haze);
      const [left, right] = [edge(random), edge(random)];
      const line = lerpColor(wood, contrastingColor(wood, night ? [ink, bg] : [bg, ink], 1.6), 0.3);
      const deep = lerpColor(wood, night ? bg : ink, 0.4);

      const rows = Math.ceil(halfH / plan.hollow) + 1;
      const hollows = Array.from({ length: rows * 2 + 1 }, (_, k) => {
        const row = k - rows;
        const own = place(3 + layer, i, row);
        const [dv, du, size, taken, kind, mood, look, tilt] = Array.from({ length: 8 }, own);
        // An empty hollow is only a knot hole, so it does not compete with the owls.
        const rx = half * (0.66 + size * 0.1) * (taken < owls ? 1 : 0.42);
        return {
          x: x + (du - 0.5) * half * 0.24,
          y: (row + slide + (dv - 0.5) * 0.24) * plan.hollow,
          rx,
          ry: rx * (1.12 + tilt * 0.22) * (taken < owls ? 1 : 1.3),
          taken: taken < owls,
          kind: KINDS[Math.floor(kind * KINDS.length)],
          mood: (mood < 0.62 ? 'awake' : mood < 0.88 ? 'asleep' : 'wink') as Mood,
          look: look < 0.33 ? -1 : look < 0.66 ? 0 : 1,
          tilt,
          random: own,
        };
      });

      // Branches with leaves grow from behind the trunk
      for (const hollow of hollows) {
        const own = place(5 + layer, i, Math.round(hollow.y * 100));
        const [side, long, lift, leaf] = Array.from({ length: 4 }, own);
        const dir = side < 0.5 ? -1 : 1;
        const y = hollow.y + plan.hollow * 0.5;
        const from = x + dir * half * 0.8;
        const length = half * 0.5 + 0.12 + long * 0.12;
        if (!seen(from, y, length * 1.6)) continue;
        const end = { x: from + dir * length, y: y - length * (0.25 + lift * 0.5) };
        ctx.strokeStyle = wood;
        ctx.lineCap = 'round';
        ctx.lineWidth = half * 0.17;
        ctx.beginPath();
        ctx.moveTo(from - dir * half * 0.2, y + 0.02);
        ctx.quadraticCurveTo(from + dir * length * 0.5, y, end.x, end.y);
        ctx.stroke();
        const color = lerpColor(accents[Math.floor(leaf * accents.length)], bg, haze * 0.8);
        const l = 0.095 * (layer ? 0.75 : 1);
        for (let k = 0; k < 5; k++) {
          const t = 0.5 + k * 0.125;
          const px = from + dir * length * t;
          const py = y + (end.y - y) * t * t;
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(Math.atan2(end.y - y, dir * length) + (k === 4 ? 0 : (k % 2 ? 1 : -1) * 0.95));
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.bezierCurveTo(l * 0.3, -l * 0.44, l * 0.7, -l * 0.34, l, 0);
          ctx.bezierCurveTo(l * 0.7, l * 0.34, l * 0.3, l * 0.44, 0, 0);
          ctx.fillStyle = k % 2 ? lerpColor(color, bg, 0.28) : color;
          ctx.fill();
          ctx.strokeStyle = lerpColor(color, contrastingColor(color, [bg, ink], 1.3), 0.6);
          ctx.lineWidth = Math.max(l * 0.05, thin * 0.8);
          ctx.beginPath();
          ctx.moveTo(l * 0.1, 0);
          ctx.lineTo(l * 0.8, 0);
          ctx.stroke();
          ctx.restore();
        }
      }

      traceTrunk(x, half, left, right);
      cut(ctx, wood, bg, Math.max(0.014, thin * 1.5));
      ctx.save();
      traceTrunk(x, half, left, right);
      ctx.clip();
      // Shaded side
      ctx.fillStyle = lerpColor(wood, deep, 0.45);
      ctx.beginPath();
      const reach = Math.ceil(halfH / 0.05) + 1;
      for (let k = -reach; k <= reach; k++) ctx.lineTo(x + half * (0.62 + right(k * 0.05 + 1) * 0.12), k * 0.05);
      ctx.lineTo(x + half * 2, halfH + 0.2);
      ctx.lineTo(x + half * 2, -halfH - 0.2);
      ctx.fill();

      // Bark lines part around each hollow
      const bend = (s: number, v: number) => {
        let u = s * half;
        for (const hollow of hollows) {
          const dv = (v - hollow.y) / (hollow.ry * 1.25);
          if (Math.abs(dv) > 2.4) continue;
          const off = hollow.x - x;
          const push = hollow.rx * 1.12 * Math.exp(-dv * dv * 1.1);
          const d = u - off;
          u = off + (d < 0 ? -1 : 1) * Math.hypot(d, push);
        }
        return x + u;
      };
      const lines = Math.round(3 + barkDetail * 6);
      ctx.strokeStyle = line;
      ctx.lineCap = 'round';
      const segment = 0.034;
      const total = Math.ceil(halfH / segment) + 1;
      for (let k = 0; k < lines; k++) {
        const own = place(7 + layer, i, k);
        const s = ((k + 0.5) / lines) * 2 - 1;
        const [phase, period, thick] = [own() * TAU, 0.22 + own() * 0.2, own()];
        ctx.lineWidth = Math.max(half * (0.02 + thick * 0.03), thin);
        ctx.beginPath();
        let drawing = false;
        for (let m = -total; m <= total; m++) {
          const v = m * segment;
          const on = Math.sin(v / period + phase) > -0.62;
          if (on) {
            const u = bend(s, v) + Math.sin(v * 9 + phase) * half * 0.025;
            if (drawing) ctx.lineTo(u, v);
            else ctx.moveTo(u, v);
          }
          drawing = on;
        }
        ctx.stroke();
      }
      ctx.restore();

      for (const hollow of hollows) {
        const { rx, ry } = hollow;
        if (!seen(hollow.x, hollow.y, ry * 1.5)) continue;
        ctx.save();
        ctx.translate(hollow.x, hollow.y);
        ctx.rotate((hollow.tilt - 0.5) * 0.24);
        const opening = (grow: number) => {
          ctx.beginPath();
          ctx.moveTo(0, -ry * grow);
          ctx.bezierCurveTo(rx * 0.72 * grow, -ry * 0.98 * grow, rx * 1.08 * grow, -ry * 0.4 * grow, rx * grow, ry * 0.16 * grow);
          ctx.bezierCurveTo(rx * 0.92 * grow, ry * 0.8 * grow, rx * 0.5 * grow, ry * grow, 0, ry * grow);
          ctx.bezierCurveTo(-rx * 0.56 * grow, ry * grow, -rx * 0.98 * grow, ry * 0.74 * grow, -rx * grow, ry * 0.1 * grow);
          ctx.bezierCurveTo(-rx * 1.02 * grow, -ry * 0.5 * grow, -rx * 0.66 * grow, -ry * 0.98 * grow, 0, -ry * grow);
          ctx.closePath();
        };
        opening(1.24);
        ctx.fillStyle = deep;
        ctx.fill();
        opening(1.14);
        ctx.fillStyle = line;
        ctx.fill();
        opening(1);
        ctx.fillStyle = hole;
        ctx.fill();
        if (hollow.taken) {
          ctx.save();
          // The owl sits behind the lower rim, but its ears may show over the upper one
          ctx.beginPath();
          ctx.rect(-rx * 2, -ry * 2, rx * 4, ry * 2);
          opening(1);
          ctx.clip();
          const size = rx * 1.52;
          ctx.translate(0, ry * 0.36);
          ctx.scale(size, size);
          const feathers = plumage(hollow.random, hole, size);
          drawOwl(ctx, feathers, hollow.kind, hollow.mood, hollow.look, 1);
          ctx.restore();
        }
        ctx.restore();
      }

      // Shelf fungi
      for (const hollow of hollows) {
        const own = place(9 + layer, i, Math.round(hollow.y * 100));
        const [chance, side, pick, dv] = Array.from({ length: 4 }, own);
        if (chance > 0.55) continue;
        const dir = side < 0.5 ? -1 : 1;
        const color = lerpColor(accents[Math.floor(pick * 2)], bg, haze * 0.8);
        for (let k = 0; k < 3; k++) {
          const y = hollow.y - plan.hollow * (0.42 - dv * 0.08) + k * half * 0.2;
          if (!seen(x + dir * half, y, 0.1)) continue;
          const r = half * (0.24 - k * 0.05);
          const base = x + dir * half * (0.98 + (dir < 0 ? left(y) : right(y)) * 0.1);
          ctx.beginPath();
          ctx.moveTo(base - dir * r * 0.4, y);
          ctx.bezierCurveTo(base - dir * r * 0.2, y - r * 1.1, base + dir * r * 1.3, y - r * 0.8, base + dir * r * 1.3, y);
          ctx.quadraticCurveTo(base + dir * r * 0.4, y + r * 0.28, base - dir * r * 0.4, y);
          ctx.closePath();
          cut(ctx, color, bg, Math.max(0.006, thin));
        }
      }
    };

    const cols = Math.ceil(halfW / NEAR.step) + 2;
    for (let i = -cols; i <= cols; i++) drawTrunk(1, i, MIDDLE, night ? 0.4 : 0.46);
    for (let i = -cols; i <= cols; i++) drawTrunk(0, i, NEAR, 0);

    // ── Owls in flight, in front of everything
    const flightRows = Math.ceil(halfH / FLIGHT_Y) + 1;
    const flightCols = Math.ceil(halfW / FLIGHT_X) + 1;
    for (let row = -flightRows; row <= flightRows; row++) {
      for (let col = -flightCols; col <= flightCols; col++) {
        const random = place(11, row, col);
        const [dx, dy, kind, turn, size] = Array.from({ length: 5 }, random);
        const x = (col + (row % 2 ? 0.5 : 0) + (dx - 0.5) * 0.3 + 0.24) * FLIGHT_X;
        const y = (row + (dy - 0.5) * 0.4 + 0.18) * FLIGHT_Y;
        if (!seen(x, y, 0.36)) continue;
        const r = 0.17 + size * 0.03;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((turn - 0.5) * 0.5);
        ctx.scale(r, r);
        drawFlight(ctx, { ...plumage(random, bg, r), gapWidth: Math.max(0.05, 2 / (r * unit)) }, KINDS[Math.floor(kind * KINDS.length)]);
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
