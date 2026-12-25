import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createRandom,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'creatureSize', label: 'Creature Size', min: 10, max: 36, step: 1, defaultValue: 26 },
  { type: 'slider', key: 'gridCells', label: 'Pixels per Creature', min: 9, max: 19, step: 2, defaultValue: 13 },
  { type: 'slider', key: 'symmetryBreaks', label: 'Waves & Winks', min: 0, max: 1, step: 0.05, defaultValue: 0.4 },
  granularityParam({ min: 0.6 }),
];

function placeRandom(seed: number, a: number, b: number): Rand {
  let hash = seed ^ Math.imul(a + 1031, 0x9e3779b1) ^ Math.imul(b + 2039, 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
  return createRandom((hash ^ (hash >>> 13)) >>> 0);
}

const EMPTY = 0;
const BODY = 1;
const MARK = 2;
const EYE = 3;
const PUPIL = 4;

/**
 * Grow one creature on an odd-sized grid. The left half is made up and mirrored,
 * then a raised arm, a wink or a flag may break the symmetry.
 */
function growCreature(n: number, breaks: number, rand: Rand): Uint8Array {
  const grid = new Uint8Array(n * n);
  const half = (n - 1) / 2;
  const set = (x: number, y: number, value: number) => {
    if (x >= 0 && x < n && y >= 0 && y < n) grid[y * n + x] = value;
  };
  /** `dx` counts outwards from the middle column. */
  const both = (dx: number, y: number, value: number) => {
    set(half - dx, y, value);
    set(half + dx, y, value);
  };
  const rolls = Array.from({ length: 14 }, rand);
  const [outline, wide, hornRoll, legRoll, eyeRoll, markRoll, armRoll, breakRoll, breakKind, sideRoll, mouthRoll, tallRoll] = rolls;
  const bumps = Array.from({ length: n }, rand);

  // Body: a readable silhouette first, uneven by one pixel at most.
  const top = Math.round(n * (0.17 + tallRoll * 0.1));
  const bottom = Math.round(n * 0.84);
  const reach = Math.round(half * (0.68 + wide * 0.2));
  const widthAt = (y: number) => {
    const t = (y - top) / (bottom - top - 1);
    let share: number;
    if (outline < 0.25) share = Math.sqrt(Math.max(0, 1 - (1 - Math.min(1, t * 1.7)) ** 2)); // dome
    else if (outline < 0.5) share = Math.sin((0.18 + 0.68 * t) * Math.PI) ** 0.6; // egg
    else if (outline < 0.75) share = t < 0.5 ? 1 : 0.68; // big head
    else share = 0.6 + 0.4 * t; // pear
    return Math.max(1, Math.round(reach * share + (bumps[y] < 0.18 && t > 0.55 ? 1 : 0)));
  };
  for (let y = top; y < bottom; y++) for (let dx = 0; dx <= widthAt(y); dx++) both(dx, y, BODY);

  // Horns, antennae, ears or a crest
  const crown = Math.max(1, Math.round(widthAt(top) * 0.7));
  if (hornRoll < 0.3) {
    for (let i = 1; i <= top; i++) both(crown + (i > top / 2 ? 1 : 0), top - i, i === top ? MARK : BODY);
  } else if (hornRoll < 0.55) {
    both(crown, top - 1, BODY);
    both(crown + 1, top - 1, BODY);
    both(crown + 1, top - 2, BODY);
  } else if (hornRoll < 0.78) {
    for (let dx = 0; dx <= crown; dx += 2) both(dx, top - 1, MARK);
    both(0, top - 2, MARK);
  } else {
    both(0, top - 1, BODY);
    both(0, top - 2, MARK);
  }

  // Legs
  const stand = widthAt(bottom - 1);
  for (let y = bottom; y < n; y++) {
    if (legRoll < 0.4) {
      both(Math.max(1, stand - 1), y, BODY);
      if (y === n - 1) both(Math.max(2, stand), y, BODY);
    } else if (legRoll < 0.72) {
      both(stand, y, BODY);
      both(Math.max(0, stand - 1), y, BODY);
      both(0, y, BODY);
    } else {
      both(Math.max(1, Math.floor(stand / 2)), y, BODY);
      if (y > bottom) both(Math.max(1, Math.floor(stand / 2)) + 1, y, BODY);
    }
  }

  const size = Math.max(2, Math.round(n * 0.21));
  const single = eyeRoll < 0.22;
  const eyeY = Math.round(top + (bottom - top) * 0.17);
  const mouthY = eyeY + size + (single ? 2 : 1);

  // Belly markings, always below the mouth
  const belly = Math.max(mouthY + 1, Math.round(top + (bottom - top) * 0.72));
  for (let y = belly; y < bottom; y++) {
    for (let dx = 0; dx < widthAt(y); dx++) {
      // A pale belly, one stripe, or a spot on each side
      const marked = markRoll < 0.45 ? dx <= widthAt(y) - 2 : markRoll < 0.7 ? y === belly : dx === widthAt(y) - 1;
      if (marked) both(dx, y, MARK);
    }
  }

  // Eyes: big enough to be a face at small sizes.
  const wink = breakRoll < breaks && breakKind < 0.4;
  const side = sideRoll < 0.5 ? -1 : 1;
  if (single) {
    // One big eye in the middle
    const around = Math.ceil(size / 2);
    for (let y = 0; y < size + 1; y++) for (let dx = 0; dx <= around; dx++) both(dx, eyeY + y, wink && y < size - 1 ? BODY : EYE);
    for (let y = 1; y < size; y++) if (!wink || y === size - 1) for (let dx = 0; dx < around - 1; dx++) both(dx, eyeY + y, PUPIL);
  } else {
    const inner = Math.max(1, Math.min(widthAt(eyeY + 1) - size, 1 + Math.floor(eyeRoll * 1.9)));
    // The head has to frame both eyes, or they read as holes in the outline.
    for (let y = eyeY - 1; y <= eyeY + size; y++) {
      const frame = inner + size - (y < eyeY ? 1 : 0);
      for (let dx = 0; dx <= frame; dx++) both(dx, y, BODY);
    }
    for (const eye of [-1, 1]) {
      const closed = wink && eye === side;
      for (let y = 0; y < size; y++) {
        for (let dx = 0; dx < size; dx++) {
          const x = half + eye * (inner + dx);
          if (closed) {
            if (y === size - 1) set(x, eyeY + y, PUPIL);
          } else {
            // Column inside the eye, counted from the left on both sides
            const col = eye > 0 ? dx : size - 1 - dx;
            const dots = Math.max(1, size - 2);
            const inPupil = col >= 1 && col <= dots && y >= 1 && y <= dots;
            set(x, eyeY + y, inPupil ? PUPIL : EYE);
          }
        }
      }
    }
  }
  if (mouthY < bottom) {
    const smile = mouthRoll < 0.4 ? 0 : 1;
    for (let dx = 0; dx <= smile; dx++) both(dx, mouthY, PUPIL);
    if (mouthRoll > 0.7) both(2, mouthY - 1, PUPIL);
  }

  // Arms, one of them raised and maybe carrying a flag when the symmetry breaks.
  const armY = Math.min(bottom - 2, eyeY + size + 1);
  const shoulder = widthAt(armY) + 1;
  const breaksArm = breakRoll < breaks && breakKind >= 0.4;
  for (const arm of [-1, 1]) {
    if (armRoll > 0.82 && !(breaksArm && arm === side)) continue;
    const up = breaksArm && arm === side;
    const lift = up ? -1 : armRoll < 0.4 ? 1 : 0;
    set(half + arm * shoulder, armY, BODY);
    set(half + arm * (shoulder + 1), armY + lift, BODY);
    if (up) {
      const hand = shoulder + 1;
      set(half + arm * hand, armY - 2, BODY);
      if (breakKind > 0.7) {
        for (let y = armY - 3; y >= Math.max(0, armY - 6); y--) set(half + arm * hand, y, PUPIL);
        for (const [dx, dy] of [[-1, 6], [-2, 6], [-1, 5], [-2, 5]]) set(half + arm * (hand + dx), Math.max(0, armY - dy), MARK);
      }
    } else if (lift === 1) {
      set(half + arm * (shoulder + 1), armY + 2, BODY);
    }
  }
  return grid;
}

// scheme-mode: semantic — bg screen, foreground colours for creatures
export const pixelCreatureParade: PatternGenerator = {
  name: 'pixel-creature-parade',
  displayName: 'Pixel Creature Parade',
  description:
    'Friendly 8-bit monsters marching in rows, each grown from a mirrored pixel grid with eyes, horns, legs and belly marks. Some wink, wave or carry a flag. Cute retro arcade style pixel art.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const creatureSize = getParam(options, paramDefs, 'creatureSize') / 100;
    const n = getParam(options, paramDefs, 'gridCells');
    const symmetryBreaks = getParam(options, paramDefs, 'symmetryBreaks');
    const granularity = getParam(options, paramDefs, 'granularity');
    const seed = Math.floor(rand() * 4294967296);

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.5);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const size = (creatureSize * Math.min(width, height)) / granularity;
    const pixel = size / n;
    const ground = lerpColor(bg, ink, 0.3);

    /** Blocks meet without seams because both edges are rounded the same way. */
    const block = (left: number, top: number, px: number, x: number, y: number, w = 1) => {
      const x0 = Math.round(left + x * px);
      const y0 = Math.round(top + y * px);
      ctx.fillRect(x0, y0, Math.max(1, Math.round(left + (x + w) * px) - x0), Math.max(1, Math.round(top + (y + 1) * px) - y0));
    };

    const drawCreature = (cx: number, foot: number, px: number, random: Rand) => {
      const [bodyRoll, markRoll] = [random(), random()];
      const body = pool[Math.floor(bodyRoll * pool.length)];
      const marks = pool.filter((color) => color !== body && contrastRatio(color, body) >= 1.45);
      const mark = marks.length > 0 ? marks[Math.floor(markRoll * marks.length)] : lerpColor(bg, body, 0.5);
      const eye = contrastingColor(body, [lightOf(bg, ink), darkOf(bg, ink)], 1.9);
      const pupil = contrastingColor(eye, [body === ink || eye === bg ? body : ink, ink, bg], 2.2);
      const colors = [bg, body, mark, eye, pupil];
      const grid = growCreature(n, symmetryBreaks, random);
      const left = cx - (n * px) / 2;
      const top = foot - n * px;
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; ) {
          const value = grid[y * n + x];
          let run = 1;
          while (x + run < n && grid[y * n + x + run] === value) run++;
          if (value !== EMPTY) {
            // The mouth is cut into the body, so it needs contrast with the body, not with the eye.
            const onBody = value === PUPIL && contrastRatio(pupil, body) < 1.3;
            ctx.fillStyle = onBody && !nextToEye(grid, n, x, y) ? eye : colors[value];
            block(left, top, px, x, y, run);
          }
          x += run;
        }
      }
    };

    // Rows of walkers. Every row is one parade: big ones, normal ones and little ones on one ground line.
    const rowGap = size * 1.3;
    const start = placeRandom(seed, 0, 0);
    const phase = (start() - 0.5) * rowGap;
    const rows = Math.ceil(height / 2 / rowGap) + 2;
    for (let row = -rows; row <= rows; row++) {
      const foot = Math.round(height / 2 + phase + row * rowGap);
      if (foot < -pixel * 6 || foot > height + size * 1.6) continue;
      // Ground: broken lines of pixels
      const patches = Math.ceil(width / 2 / (pixel * 5)) + 1;
      for (let i = -patches; i <= patches; i++) {
        const patch = placeRandom(seed, i, row * 4 + 1);
        const [on, long, low] = [patch(), patch(), patch()];
        ctx.fillStyle = ground;
        if (on < 0.8) block(width / 2 + i * pixel * 5, foot, pixel, 0, 0, 2 + Math.floor(long * 3));
        if (low < 0.22) block(width / 2 + i * pixel * 5, foot, pixel, 1, 2, 1 + Math.floor(long * 3));
      }
      for (const direction of [1, -1]) {
        let x = width / 2 + (placeRandom(seed, row, 1)() - 0.5) * size;
        for (let i = 0; Math.abs(x - width / 2) < width / 2 + size * 2; i++) {
          const spot = placeRandom(seed, direction * (i + 1), row * 4 + 2);
          const [sizeRoll, gapRoll, skyRoll, skyKind] = [spot(), spot(), spot(), spot()];
          const px = pixel * (sizeRoll < 0.2 ? 0.46 : sizeRoll < 0.42 ? 0.7 : sizeRoll < 0.85 ? 0.95 : 1.12);
          const w = n * px;
          const cx = x + direction * (w / 2);
          const own = createRandom(Math.floor(spot() * 4294967296));
          drawCreature(cx, foot, px, own);
          // Pixel stars and hearts float over the small ones.
          if (px < pixel * 0.8 && skyRoll < 0.85) {
            ctx.fillStyle = pool[Math.floor(skyKind * 89) % pool.length];
            const shape = skyKind < 0.5 ? STAR : HEART;
            const dot = pixel * 0.8;
            for (const [dx, dy] of shape) block(cx - dot * 2.5, foot - w - dot * 6.4, dot, dx, dy);
          }
          x += direction * (w + size * (0.16 + gapRoll * 0.16));
        }
      }
    }
  },
};

const STAR = [[2, 0], [2, 1], [0, 2], [1, 2], [3, 2], [4, 2], [2, 3], [2, 4]] as const;
const HEART = [
  [1, 0], [3, 0], [0, 1], [1, 1], [2, 1], [3, 1], [4, 1], [0, 2], [1, 2], [2, 2], [3, 2], [4, 2], [1, 3], [2, 3], [3, 3], [2, 4],
] as const;

function nextToEye(grid: Uint8Array, n: number, x: number, y: number): boolean {
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const [px, py] = [x + dx, y + dy];
    if (px >= 0 && px < n && py >= 0 && py < n && grid[py * n + px] === EYE) return true;
  }
  return false;
}

function lightOf(a: string, b: string): string {
  return contrastRatio(a, '#000000') > contrastRatio(b, '#000000') ? a : b;
}

function darkOf(a: string, b: string): string {
  return lightOf(a, b) === a ? b : a;
}
