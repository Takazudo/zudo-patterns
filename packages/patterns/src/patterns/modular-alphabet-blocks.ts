import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createRandom, getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'blockSize', label: 'Block Size', type: 'slider', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { key: 'moduleGap', label: 'Module Gap', type: 'slider', min: 0, max: 0.25, step: 0.01, defaultValue: 0.07 },
  { key: 'fillMix', label: 'Filled Blocks', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.8 }),
];

type Ctx = CanvasRenderingContext2D;

/**
 * Letters on a unit grid, five modules tall.
 * `#` square · `a b c d` quarter circle, round at the top left, top right, bottom right, bottom left ·
 * `1 2 3 4` triangle with that same corner cut off · `.` nothing
 */
const LETTERS: string[][] = [
  ['1#2', '#.#', '###', '#.#', '#.#'], // A
  ['##b', '#.#', '##<', '#.#', '##c'], // B
  ['a##', '#..', '#..', '#..', 'd##'], // C
  ['##b', '#.#', '#.#', '#.#', '##c'], // D
  ['a##', '#..', '##b', '#..', 'd##'], // E
  ['a##', '#..', '##3', '#..', '#..'], // F
  ['a##', '#..', '#.#', '#.#', 'd##'], // G
  ['#.#', '#.#', '##b', '#.#', '#.#'], // H
  ['..#', '..#', '..#', '#.#', 'd#c'], // J
  ['#.#', '#1c', '##.', '#2b', '#.#'], // K
  ['#..', '#..', '#..', '#.1', 'd##'], // L
  ['#2.1#', '#####', '#4#3#', '#...#', '#...#'], // M
  ['#2.#', '##2#', '#4##', '#.4#', '#..#'], // N
  ['a#b', '#.#', '#.#', '#.#', 'd#c'], // O
  ['##b', '#.#', '##c', '#..', '#..'], // P
  ['a##b', '#..#', '#..#', '#.2#', 'd##2'], // Q
  ['##b', '#.#', '##c', '#2.', '#42'], // R
  ['a##', '#..', 'd#b', '..#', '##c'], // S
  ['###', '4#3', '.#.', '.#.', '.#.'], // T
  ['#.#', '#.#', '#.#', '#.#', 'd#c'], // U
  ['#.#', '#.#', '#.#', '#.#', '4#3'], // V
  ['#...#', '#...#', '#1#2#', '#####', '43.43'], // W
  ['#.#', '4#3', '.#.', '1#2', '#.#'], // X
  ['#.#', '#.#', 'd#c', '.#.', '.#.'], // Y
  ['####', '..13', '.13.', '13..', '####'], // Z
];
const ROWS = 5;

/** Trace one module in the unit square at (x, y). */
function traceModule(ctx: Ctx, code: string, x: number, y: number, inset: number): void {
  const x0 = x + inset;
  const y0 = y + inset;
  const x1 = x + 1 - inset;
  const y1 = y + 1 - inset;
  const size = x1 - x0;
  const quarter = (cx: number, cy: number, from: number) => {
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, size, (from * Math.PI) / 2, ((from + 1) * Math.PI) / 2);
    ctx.closePath();
  };
  const triangle = (...points: number[]) => {
    ctx.moveTo(points[0], points[1]);
    ctx.lineTo(points[2], points[3]);
    ctx.lineTo(points[4], points[5]);
    ctx.closePath();
  };
  switch (code) {
    case '#': ctx.rect(x0, y0, size, size); break;
    case 'a': quarter(x1, y1, 2); break;
    case 'b': quarter(x0, y1, 3); break;
    case 'c': quarter(x0, y0, 0); break;
    case 'd': quarter(x1, y0, 1); break;
    case '1': triangle(x1, y0, x1, y1, x0, y1); break;
    case '2': triangle(x0, y0, x1, y1, x0, y1); break;
    case '3': triangle(x0, y0, x1, y0, x0, y1); break;
    case '4': triangle(x0, y0, x1, y0, x1, y1); break;
    case '<': // half circle, round to the right
      ctx.moveTo(x0, y0);
      ctx.arc(x0, (y0 + y1) / 2, size / 2, -Math.PI / 2, Math.PI / 2);
      ctx.closePath();
      break;
  }
}

interface Block {
  x: number;
  y: number;
  size: number;
  random: Rand;
}

/** Split the endless plane into super cells, each cut into one of a few block layouts. */
function layOutBlocks(seed: number, reachX: number, reachY: number, cell: number): Block[] {
  const blocks: Block[] = [];
  // [x, y, size] in cells of a 3 by 3 super cell: one hero, some middle blocks, some small ones.
  const heroPlaces = [[0, 0], [1, 0], [0, 1], [1, 1]];
  const superSize = cell * 3;
  const cols = Math.ceil(reachX / superSize) + 1;
  const rows = Math.ceil(reachY / superSize) + 1;
  for (let sy = -rows; sy < rows; sy++) {
    for (let sx = -cols; sx < cols; sx++) {
      const random = createRandom((seed ^ Math.imul(sx + 4096, 0x9e3779b1) ^ Math.imul(sy + 4096, 0x85ebca6b)) >>> 0);
      // Shift every other column of super cells, so no straight seam runs through the picture.
      const top = sy * superSize + (((sx % 3) + 3) % 3) * cell - cell;
      const left = sx * superSize - cell * 1.5;
      const [hx, hy] = heroPlaces[Math.floor(random() * 4)];
      const add = (x: number, y: number, size: number) => {
        const own = createRandom(Math.floor(random() * 4294967296));
        blocks.push({ x: left + x * cell, y: top + y * cell, size: size * cell, random: own });
      };
      add(hx, hy, 2);
      for (let y = 0; y < 3; y++) {
        for (let x = 0; x < 3; x++) {
          const split = random() < 0.3;
          if (x >= hx && x < hx + 2 && y >= hy && y < hy + 2) continue;
          if (split) for (const [dx, dy] of [[0, 0], [0.5, 0], [0, 0.5], [0.5, 0.5]]) add(x + dx, y + dy, 0.5);
          else add(x, y, 1);
        }
      }
    }
  }
  return blocks.filter(
    (b) => b.x < reachX && b.x + b.size > -reachX && b.y < reachY && b.y + b.size > -reachY,
  );
}

// scheme-mode: semantic — blocks and letters use shuffled foregrounds, open blocks show the background
export const modularAlphabetBlocks: PatternGenerator = {
  name: 'modular-alphabet-blocks',
  displayName: 'Modular Alphabet Blocks',
  description:
    'Alphabet blocks whose letters are built only from squares, quarter circles and triangles on a unit grid, stacked in three sizes like toy bricks or a modular typeface',
  paramDefs,
  generate(ctx: Ctx, options: PatternOptions) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const blockSize = getParam(options, paramDefs, 'blockSize');
    const moduleGap = getParam(options, paramDefs, 'moduleGap');
    const fillMix = getParam(options, paramDefs, 'fillMix');
    const granularity = getParam(options, paramDefs, 'granularity');

    const seed = Math.floor(forkRand(rand)() * 4294967296);
    const unit = (Math.min(width, height) / granularity) * blockSize;
    const cell = 0.3;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    for (const block of layOutBlocks(seed, width / 2 / unit, height / 2 / unit, cell)) {
      const { random, size } = block;
      const letter = LETTERS[Math.floor(random() * LETTERS.length)];
      const first = Math.floor(random() * fgColors.length);
      const rotated = [...fgColors.slice(first), ...fgColors.slice(0, first)];
      // The middle block is always filled, so the lowest granularity never lands on bare background.
      const isMiddle = block.x <= 0 && block.x + size > 0 && block.y <= 0 && block.y + size > 0;
      const filled = random() < fillMix || isMiddle;
      const accentKind = Math.floor(random() * 3);
      const ground = filled ? rotated[0] : bg;
      const main = contrastingColor(ground, [...rotated.slice(1), ...(filled ? [bg] : [rotated[0]])], 2.4);
      const accent = contrastingColor(
        ground,
        [...rotated.slice(1).filter((color) => color !== main), main],
        2,
      );
      const margin = cell * 0.035;
      if (filled) {
        ctx.fillStyle = ground;
        ctx.fillRect(block.x + margin, block.y + margin, size - margin * 2, size - margin * 2);
      }
      const module = (size - margin * 2) / (ROWS + 1.3);
      const cols = letter[0].length;
      const stretch = cols > 4 ? 1 : 1.12;
      ctx.save();
      ctx.translate(block.x + size / 2, block.y + size / 2);
      ctx.scale(module * stretch, module);
      ctx.translate(-cols / 2, -ROWS / 2);
      // Curves, slopes or one row take the second colour, so the building bricks stay visible.
      const isAccent = (code: string, row: number) =>
        accentKind === 0 ? /[abcd<]/.test(code) : accentKind === 1 ? /[1234]/.test(code) : row === 2;
      for (const second of [false, true]) {
        ctx.fillStyle = second ? accent : main;
        ctx.beginPath();
        letter.forEach((line, row) =>
          [...line].forEach((code, col) => {
            if (isAccent(code, row) === second) traceModule(ctx, code, col, row, moduleGap / 2);
          }),
        );
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
