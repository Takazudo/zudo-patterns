import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createRandom, getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { blobPoints, contrastingColor, forkRand, traceClosedPath, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'catSize', label: 'Cat Size', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'poseMix', label: 'Pose Mix (curled to stretched)', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'coatMarks', label: 'Coat Marks', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.6 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Pose = 'curled' | 'loaf' | 'stretched' | 'yarn';
type Coat = 'plain' | 'tabby' | 'patched' | 'tuxedo' | 'pointed';

/** Circles that cover each pose, in the pose's own units. Used to fit cats together. */
const FOOTPRINT: Record<Pose, readonly (readonly [number, number, number])[]> = {
  curled: [[0, 0, 1.03]],
  loaf: [[-0.5, -0.12, 0.7], [0.12, 0.02, 0.68], [0.55, 0.1, 0.62]],
  stretched: [[-1.5, 0.02, 0.55], [-0.75, 0, 0.56], [0, 0, 0.52], [0.7, 0.02, 0.52], [1.4, 0.16, 0.42], [1.95, 0.24, 0.24], [-2.05, 0.3, 0.2]],
  yarn: [[0, 0, 1.05]],
};

interface Sleeper {
  pose: Pose;
  x: number;
  y: number;
  scale: number;
  rotation: number;
  flip: 1 | -1;
  rand: Rand;
}

/**
 * Fit cats of all sizes together on a tile that repeats in both directions.
 * The tile is wider than a normal canvas, so repeats only show when zoomed out.
 */
function packSleepers(rand: Rand, tile: number, catSize: number, poseMix: number): Sleeper[] {
  const random = forkRand(rand);
  const placed: { sleeper: Sleeper; circles: { x: number; y: number; r: number }[] }[] = [];
  const circlesOf = (s: Sleeper, scale: number) =>
    FOOTPRINT[s.pose].map(([cx, cy, r]) => {
      const lx = cx * s.flip * scale;
      const ly = cy * scale;
      return {
        x: s.x + lx * Math.cos(s.rotation) - ly * Math.sin(s.rotation),
        y: s.y + lx * Math.sin(s.rotation) + ly * Math.cos(s.rotation),
        r: r * scale,
      };
    });
  const wrap = (d: number) => d - tile * Math.round(d / tile);
  const fits = (circles: { x: number; y: number; r: number }[], self: number) =>
    placed.every(
      (other, index) =>
        index === self ||
        other.circles.every((b) =>
          circles.every((a) => Math.hypot(wrap(a.x - b.x), wrap(a.y - b.y)) >= a.r + b.r + 0.006),
        ),
    );
  const tiers = [
    { size: 0.165, tries: 420 },
    { size: 0.115, tries: 700 },
    { size: 0.072, tries: 1000 },
    { size: 0.032, tries: 230 },
  ];
  tiers.forEach(({ size, tries }, tier) => {
    for (let i = 0; i < tries; i++) {
      const posePick = random();
      const x = random() * tile;
      const y = random() * tile;
      const turn = random() * 2 - 1;
      const flip = random() < 0.5 ? 1 : -1;
      const itemSeed = Math.floor(random() * 4294967296);
      // Long cats are hardest to fit, so they go in first.
      const stretchedShare = poseMix * (tier === 0 && i < 60 ? 1.5 : 0.45);
      const pose: Pose =
        tier === 3 ? 'yarn' : posePick < stretchedShare ? 'stretched' : posePick < stretchedShare + (1 - stretchedShare) * (0.25 + poseMix * 0.4) ? 'loaf' : 'curled';
      const sleeper: Sleeper = {
        pose,
        x,
        y,
        scale: size * catSize * (pose === 'stretched' ? 0.76 : 1),
        rotation: turn * (pose === 'curled' ? 1.3 : pose === 'loaf' ? 0.42 : pose === 'yarn' ? Math.PI : 0.75),
        flip,
        rand: createRandom(itemSeed),
      };
      const circles = circlesOf(sleeper, sleeper.scale);
      if (fits(circles, -1)) placed.push({ sleeper, circles });
    }
  });
  // Let every cat spread out until it touches a neighbour.
  placed.forEach((entry, index) => {
    for (let step = 0; step < 6; step++) {
      const scale = entry.sleeper.scale * 1.05;
      const circles = circlesOf(entry.sleeper, scale);
      if (!fits(circles, index)) break;
      entry.sleeper.scale = scale;
      entry.circles = circles;
    }
  });
  return placed.map((entry) => entry.sleeper);
}

interface Fur {
  base: string;
  mark: string;
  /** Closed eyes, whiskers, seams. */
  line: string;
  inner: string;
  gap: string;
  coat: Coat;
  marks: number;
  rand: Rand;
}

function fillWithGap(ctx: Ctx, color: string, gap: string, trace: () => void): void {
  trace();
  ctx.strokeStyle = gap;
  ctx.lineWidth = 0.11;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fill();
}

/** With background-coloured marks, keep a rim of fur so the outline stays closed. Call while clipped. */
function keepRim(ctx: Ctx, fur: Fur, trace: () => void, width: number): void {
  if (fur.mark !== fur.gap || fur.marks <= 0) return;
  trace();
  ctx.strokeStyle = fur.base;
  ctx.lineWidth = width;
  ctx.stroke();
}

/** Tapered stripe from the edge of the fur towards the middle. */
function stripe(ctx: Ctx, x: number, y: number, angle: number, length: number, width: number): void {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  ctx.moveTo(x - dy * width, y + dx * width);
  ctx.quadraticCurveTo(x + dx * length * 0.6 - dy * width, y + dy * length * 0.6 + dx * width, x + dx * length, y + dy * length);
  ctx.quadraticCurveTo(x + dx * length * 0.6 + dy * width * 0.4, y + dy * length * 0.6 - dx * width * 0.4, x + dy * width, y - dx * width);
  ctx.closePath();
}

function drawHead(ctx: Ctx, fur: Fur, x: number, y: number, r: number, tilt: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(tilt);
  ctx.scale(r, r);
  const outline = () => {
    ctx.beginPath();
    ctx.moveTo(-0.98, 0.12);
    ctx.quadraticCurveTo(-1.02, -0.2, -0.93, -0.42);
    ctx.quadraticCurveTo(-0.98, -0.85, -0.86, -1.16);
    ctx.quadraticCurveTo(-0.52, -1.02, -0.32, -0.76);
    ctx.quadraticCurveTo(0, -0.84, 0.32, -0.76);
    ctx.quadraticCurveTo(0.52, -1.02, 0.86, -1.16);
    ctx.quadraticCurveTo(0.98, -0.85, 0.93, -0.42);
    ctx.quadraticCurveTo(1.02, -0.2, 0.98, 0.12);
    ctx.bezierCurveTo(0.9, 0.62, 0.45, 0.78, 0, 0.78);
    ctx.bezierCurveTo(-0.45, 0.78, -0.9, 0.62, -0.98, 0.12);
    ctx.closePath();
  };
  outline();
  ctx.strokeStyle = fur.gap;
  ctx.lineWidth = 0.2;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.fillStyle = fur.base;
  ctx.fill();

  ctx.save();
  ctx.clip();
  const side = fur.rand() < 0.5 ? -1 : 1;
  ctx.fillStyle = fur.mark;
  ctx.beginPath();
  if (fur.marks > 0) {
    if (fur.coat === 'tabby') {
      stripe(ctx, 0, -0.85, Math.PI / 2, 0.55, 0.1);
      stripe(ctx, -0.3, -0.84, Math.PI / 2 - 0.1, 0.4, 0.08);
      stripe(ctx, 0.3, -0.84, Math.PI / 2 + 0.1, 0.4, 0.08);
      stripe(ctx, -1.05, 0.12, 0.1, 0.38, 0.07);
      stripe(ctx, 1.05, 0.12, Math.PI - 0.1, 0.38, 0.07);
    } else if (fur.coat === 'patched') {
      ctx.ellipse(side * 0.62, -0.62, 0.62, 0.72, side * 0.4, 0, TAU);
    } else if (fur.coat === 'tuxedo') {
      ctx.moveTo(0, -0.45);
      ctx.bezierCurveTo(0.12, 0, 0.62, 0.1, 0.6, 0.9);
      ctx.lineTo(-0.6, 0.9);
      ctx.bezierCurveTo(-0.62, 0.1, -0.12, 0, 0, -0.45);
    } else if (fur.coat === 'pointed') {
      ctx.ellipse(0, 0.32, 0.5, 0.46, 0, 0, TAU);
      ctx.rect(-1.1, -1.3, 0.62, 0.68);
      ctx.rect(0.48, -1.3, 0.62, 0.68);
    }
  }
  ctx.fill();
  keepRim(ctx, fur, outline, 0.2);
  ctx.restore();

  if (fur.coat !== 'pointed' || fur.marks === 0) {
    ctx.fillStyle = fur.inner;
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(s * 0.77, -0.92);
      ctx.quadraticCurveTo(s * 0.86, -0.7, s * 0.8, -0.5);
      ctx.quadraticCurveTo(s * 0.62, -0.62, s * 0.5, -0.72);
      ctx.closePath();
      ctx.fill();
    }
  }

  const covered = fur.marks > 0 && (fur.coat === 'tuxedo' || fur.coat === 'pointed');
  const muzzleLine = covered ? contrastingColor(fur.mark, [fur.gap, fur.base], 2.4) : fur.line;
  ctx.lineCap = 'round';
  ctx.lineWidth = 0.1;
  ctx.strokeStyle = fur.line;
  ctx.beginPath();
  for (const s of [-1, 1]) {
    ctx.moveTo(s * 0.7, -0.06);
    ctx.quadraticCurveTo(s * 0.5, 0.18, s * 0.28, -0.02);
  }
  ctx.stroke();
  ctx.fillStyle = muzzleLine;
  ctx.beginPath();
  ctx.moveTo(-0.12, 0.2);
  ctx.lineTo(0.12, 0.2);
  ctx.lineTo(0, 0.33);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = muzzleLine;
  ctx.lineWidth = 0.065;
  ctx.beginPath();
  ctx.moveTo(-0.22, 0.42);
  ctx.quadraticCurveTo(-0.08, 0.52, 0, 0.32);
  ctx.quadraticCurveTo(0.08, 0.52, 0.22, 0.42);
  ctx.stroke();
  ctx.restore();
}

/** Marks for the body: `edge` gives places on the back where stripes start, pointing inward. */
function markBody(ctx: Ctx, fur: Fur, edge: readonly [number, number, number][], patches: readonly [number, number, number][]): void {
  if (fur.marks <= 0) return;
  ctx.fillStyle = fur.mark;
  ctx.beginPath();
  if (fur.coat === 'tabby') {
    const count = Math.max(2, Math.round(edge.length * (0.35 + 0.65 * fur.marks)));
    for (let i = 0; i < count; i++) {
      const [x, y, angle] = edge[Math.round((i / (count - 1)) * (edge.length - 1))];
      stripe(ctx, x, y, angle, 0.5 + (i % 2) * 0.14, 0.075);
    }
  } else if (fur.coat === 'patched') {
    for (const [x, y, r] of patches) {
      traceClosedPath(ctx, blobPoints(fur.rand, { x, y, rx: r * (0.6 + 0.55 * fur.marks), points: 7, irregularity: 0.25 }));
    }
  }
  ctx.fill();
}

function drawTail(ctx: Ctx, fur: Fur, width: number, trace: () => void, tip: () => void): void {
  ctx.lineCap = 'round';
  for (const [color, extra] of [[fur.gap, 0.11], [fur.marks > 0 && fur.coat === 'pointed' && fur.mark !== fur.gap ? fur.mark : fur.base, 0]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width + extra;
    ctx.beginPath();
    trace();
    ctx.stroke();
  }
  if (fur.marks > 0 && fur.coat !== 'plain') {
    ctx.strokeStyle = fur.mark;
    ctx.lineWidth = width * (fur.mark === fur.gap ? 0.5 : 0.98);
    ctx.beginPath();
    tip();
    ctx.stroke();
  }
}

function drawCurled(ctx: Ctx, fur: Fur): void {
  const outline = () => {
    ctx.beginPath();
    ctx.moveTo(-1, 0.05);
    ctx.bezierCurveTo(-1, -0.6, -0.5, -1, 0.05, -1);
    ctx.bezierCurveTo(0.62, -1, 1.02, -0.52, 1.02, 0.04);
    ctx.bezierCurveTo(1.02, 0.6, 0.6, 0.98, 0, 0.98);
    ctx.bezierCurveTo(-0.6, 0.98, -1, 0.62, -1, 0.05);
    ctx.closePath();
  };
  fillWithGap(ctx, fur.base, fur.gap, outline);
  ctx.save();
  ctx.clip();
  const back = Array.from({ length: 9 }, (_, i): [number, number, number] => {
    const angle = -2.75 + i * 0.36;
    return [Math.cos(angle) * 1.03, Math.sin(angle) * 1.03, angle + Math.PI + 0.25];
  });
  markBody(ctx, fur, back, [[0.35, -0.75, 0.5], [0.95, 0.15, 0.42], [-0.75, -0.45, 0.32]]);
  keepRim(ctx, fur, outline, 0.13);
  ctx.restore();
  // Haunch.
  ctx.strokeStyle = fur.line;
  ctx.lineWidth = 0.055;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0.42, 0.22, 0.46, -2.5, -0.2);
  ctx.stroke();
  drawTail(
    ctx,
    fur,
    0.3,
    () => ctx.arc(0, 0, 0.83, 0.15, 2.05),
    () => ctx.arc(0, 0, 0.83, 1.75, 2.05),
  );
  drawHead(ctx, fur, -0.36, 0.2, 0.5, -0.32);
}

function drawLoaf(ctx: Ctx, fur: Fur): void {
  const outline = () => {
    ctx.beginPath();
    ctx.moveTo(-1.0, 0.36);
    ctx.bezierCurveTo(-1.08, -0.28, -0.7, -0.62, -0.1, -0.64);
    ctx.bezierCurveTo(0.62, -0.68, 1.14, -0.4, 1.16, 0.2);
    ctx.bezierCurveTo(1.18, 0.58, 1.02, 0.7, 0.7, 0.7);
    ctx.lineTo(-0.66, 0.7);
    ctx.bezierCurveTo(-0.92, 0.7, -0.98, 0.6, -1.0, 0.36);
    ctx.closePath();
  };
  fillWithGap(ctx, fur.base, fur.gap, outline);
  ctx.save();
  ctx.clip();
  const back = Array.from({ length: 7 }, (_, i): [number, number, number] => {
    const t = i / 6;
    return [0.02 + t * 1.1, -0.72 + t * t * 0.62, Math.PI / 2 + 0.12 + t * 0.7];
  });
  markBody(ctx, fur, back, [[0.35, -0.5, 0.42], [1.05, 0.15, 0.4], [-0.75, 0.55, 0.34]]);
  if (fur.coat === 'tuxedo' && fur.marks > 0) {
    ctx.fillStyle = fur.mark;
    ctx.beginPath();
    ctx.ellipse(-0.52, 0.55, 0.4, 0.5, 0, 0, TAU);
    ctx.fill();
  }
  keepRim(ctx, fur, outline, 0.13);
  ctx.restore();
  ctx.strokeStyle = fur.line;
  ctx.lineWidth = 0.055;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0.66, 0.42, 0.42, -2.7, -0.75);
  ctx.stroke();
  drawTail(
    ctx,
    fur,
    0.22,
    () => {
      ctx.moveTo(1.02, 0.42);
      ctx.bezierCurveTo(0.95, 0.66, 0.5, 0.62, 0.02, 0.62);
    },
    () => {
      ctx.moveTo(0.2, 0.62);
      ctx.lineTo(0.02, 0.62);
    },
  );
  drawHead(ctx, fur, -0.5, -0.12, 0.56, -0.06);
}

function drawStretched(ctx: Ctx, fur: Fur): void {
  const limb = (points: readonly [number, number][], width: number) => {
    const trace = () => {
      ctx.beginPath();
      ctx.moveTo(...points[0]);
      ctx.quadraticCurveTo(...points[1], ...points[2]);
      ctx.stroke();
    };
    ctx.lineCap = 'round';
    ctx.strokeStyle = fur.gap;
    ctx.lineWidth = width + 0.11;
    trace();
    ctx.strokeStyle = fur.base;
    ctx.lineWidth = width;
    trace();
    if (fur.marks > 0 && (fur.coat === 'tuxedo' || fur.coat === 'pointed')) {
      const [mx, my] = points[1];
      const [x, y] = points[2];
      ctx.strokeStyle = fur.mark;
      ctx.lineWidth = width * (fur.mark === fur.gap ? 0.5 : 1);
      ctx.beginPath();
      ctx.moveTo(x + (mx - x) * 0.22, y + (my - y) * 0.22);
      ctx.lineTo(x, y);
      ctx.stroke();
    }
  };
  drawTail(
    ctx,
    fur,
    0.2,
    () => {
      ctx.moveTo(1.02, -0.12);
      ctx.bezierCurveTo(1.6, -0.4, 1.55, 0.05, 2.05, -0.12);
    },
    () => {
      ctx.moveTo(1.88, -0.07);
      ctx.lineTo(2.05, -0.12);
    },
  );
  limb([[0.9, 0.14], [1.4, 0.2], [2.0, 0.3]], 0.22);
  limb([[-0.85, 0.2], [-1.4, 0.5], [-2.05, 0.38]], 0.22);
  const outline = () => {
    ctx.beginPath();
    ctx.moveTo(-1.3, 0);
    ctx.bezierCurveTo(-1.25, -0.42, -0.8, -0.5, -0.3, -0.42);
    ctx.bezierCurveTo(0.2, -0.36, 0.5, -0.56, 0.95, -0.46);
    ctx.bezierCurveTo(1.36, -0.34, 1.4, 0.24, 1.0, 0.42);
    ctx.bezierCurveTo(0.6, 0.52, 0.2, 0.36, -0.3, 0.42);
    ctx.bezierCurveTo(-0.8, 0.5, -1.28, 0.46, -1.3, 0);
    ctx.closePath();
  };
  fillWithGap(ctx, fur.base, fur.gap, outline);
  ctx.save();
  ctx.clip();
  const back = Array.from({ length: 9 }, (_, i): [number, number, number] => [-0.9 + i * 0.25, -0.55, Math.PI / 2 + 0.18]);
  markBody(ctx, fur, back, [[-0.45, -0.35, 0.38], [0.95, -0.2, 0.42], [0.3, 0.4, 0.26]]);
  if (fur.coat === 'tuxedo' && fur.marks > 0) {
    ctx.fillStyle = fur.mark;
    ctx.beginPath();
    ctx.ellipse(-0.35, 0.5, 0.95, 0.24, 0, 0, TAU);
    ctx.fill();
  }
  keepRim(ctx, fur, outline, 0.13);
  ctx.restore();
  limb([[0.72, 0.22], [1.15, 0.42], [1.72, 0.44]], 0.22);
  ctx.strokeStyle = fur.line;
  ctx.lineWidth = 0.055;
  ctx.beginPath();
  ctx.arc(0.8, 0.08, 0.36, -2.6, -0.5);
  ctx.stroke();
  drawHead(ctx, fur, -1.42, 0.0, 0.5, -0.22);
}

function drawYarn(ctx: Ctx, color: string, line: string, rand: Rand): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(0, 0, 0.95, 0, TAU);
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.strokeStyle = line;
  ctx.lineWidth = 0.11;
  ctx.beginPath();
  const turn = rand() * TAU;
  for (const [angle, rows] of [[turn, 3], [turn + 1.9, 2]] as const) {
    for (let i = 0; i < rows; i++) {
      const offset = 0.75 + i * 0.3;
      const cx = Math.cos(angle) * 1.5;
      const cy = Math.sin(angle) * 1.5;
      ctx.moveTo(cx + offset * Math.cos(angle + 2.2), cy + offset * Math.sin(angle + 2.2));
      ctx.arc(cx, cy, offset, angle + 2.2, angle + 4.1);
    }
  }
  ctx.stroke();
  ctx.restore();
}

// scheme-mode: semantic — bg + all fgColors from palette
export const nappingCatLoaves: PatternGenerator = {
  name: 'napping-cat-loaves',
  displayName: 'Napping Cat Loaves',
  description:
    'Sleeping cats curl up, stretch out and sit like loaves, packed snugly together with tabby, patched and tuxedo coats and a few balls of yarn. Cute kittens, pets.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const catSize = getParam(options, paramDefs, 'catSize');
    const poseMix = getParam(options, paramDefs, 'poseMix');
    const coatMarks = getParam(options, paramDefs, 'coatMarks');
    const granularity = getParam(options, paramDefs, 'granularity');

    const unit = Math.min(width, height) / granularity;
    const tile = 2.3;
    const sleepers = packSleepers(rand, tile, catSize, poseMix);

    const drawSleeper = (s: Sleeper) => {
      const random = forkRand(s.rand);
      const base = fgColors[Math.floor(random() * fgColors.length)];
      const others = fgColors.filter((color) => color !== base);
      const start = Math.floor(random() * Math.max(1, others.length));
      const rotated = [...others.slice(start), ...others.slice(0, start)];
      const coatPick = random();
      const markPick = random();
      const furRand = forkRand(random);
      const line = contrastingColor(base, [bg, ...others], 2.2);
      if (s.pose === 'yarn') {
        drawYarn(ctx, base, line, furRand);
        return;
      }
      const coats: Coat[] = ['tabby', 'patched', 'tuxedo', 'pointed', 'tabby', 'patched'];
      const coat = markPick < coatMarks * 1.25 ? coats[Math.floor(coatPick * coats.length)] : 'plain';
      const mark = contrastingColor(base, coat === 'tuxedo' ? [bg, ...rotated] : [...rotated, bg], 1.6);
      const fur: Fur = {
        base,
        mark,
        line,
        inner: contrastingColor(base, [...rotated, bg], 1.5),
        gap: bg,
        coat,
        marks: coatMarks,
        rand: furRand,
      };
      if (s.pose === 'curled') drawCurled(ctx, fur);
      else if (s.pose === 'loaf') drawLoaf(ctx, fur);
      else drawStretched(ctx, fur);
    };

    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    sleepers.forEach((sleeper) => {
      const margin = sleeper.scale * 2.4;
      const itemSeed = Math.floor(sleeper.rand() * 4294967296);
      for (let ty = Math.ceil((-reachY - margin - sleeper.y) / tile); sleeper.y + ty * tile < reachY + margin; ty++) {
        for (let tx = Math.ceil((-reachX - margin - sleeper.x) / tile); sleeper.x + tx * tile < reachX + margin; tx++) {
          ctx.save();
          ctx.translate(sleeper.x + tx * tile, sleeper.y + ty * tile);
          ctx.rotate(sleeper.rotation);
          ctx.scale(sleeper.scale * sleeper.flip, sleeper.scale);
          // Each repeat gets its own coat, so the tile does not show.
          drawSleeper({ ...sleeper, rand: createRandom(itemSeed ^ Math.imul(tx + 512, 73856093) ^ Math.imul(ty + 512, 19349663)) });
          ctx.restore();
        }
      }
    });
    ctx.restore();
  },
};
