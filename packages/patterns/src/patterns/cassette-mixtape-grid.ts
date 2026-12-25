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
  { type: 'slider', key: 'tapeSize', label: 'Tape Size', min: 14, max: 54, step: 1, defaultValue: 36 },
  { type: 'slider', key: 'labelMix', label: 'Label Variety', min: 0, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'tapeWound', label: 'Tape Played', min: 0, max: 1, step: 0.05, defaultValue: 0.4 },
  granularityParam({ min: 0.6 }),
];

const TAU = Math.PI * 2;
/** A cassette is drawn 100 wide and 63 high around (0, 0). */
const TAPE_W = 100;
const TAPE_H = 63;
const BLOCK = 4;

type Cell = readonly [x: number, y: number, span: number];
/** Ways to fill 4 x 4 places: one or two big cassettes, the rest normal. A span of 0.5 is four small ones. */
const BLOCKS: readonly (readonly Cell[])[] = [
  [[0, 0, 2], [2, 0, 1], [3, 0, 1], [2, 1, 1], [3, 1, 0.5], [0, 2, 1], [1, 2, 1], [0, 3, 0.5], [1, 3, 1], [2, 2, 1], [3, 2, 1], [2, 3, 1], [3, 3, 1]],
  [[0, 0, 1], [1, 0, 2], [3, 0, 1], [0, 1, 0.5], [3, 1, 1], [0, 2, 1], [1, 2, 1], [2, 2, 2], [0, 3, 1], [1, 3, 1]],
  [[0, 0, 1], [1, 0, 1], [2, 0, 1], [3, 0, 0.5], [0, 1, 2], [2, 1, 1], [3, 1, 1], [2, 2, 1], [3, 2, 1], [0, 3, 1], [1, 3, 0.5], [2, 3, 1], [3, 3, 1]],
];

interface Look {
  body: string;
  label: string;
  stripes: readonly string[];
  line: string;
  bg: string;
  reel: string;
  tape: string;
}

function placeRandom(seed: number, a: number, b: number): Rand {
  let hash = seed ^ Math.imul(a + 1021, 0x9e3779b1) ^ Math.imul(b + 2029, 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
  return createRandom((hash ^ (hash >>> 13)) >>> 0);
}

function traceBox(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function disc(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

/** A line of handwriting: joined loops of uneven height that stop where a word would. */
function scribble(ctx: CanvasRenderingContext2D, x: number, y: number, length: number, size: number, rand: Rand) {
  ctx.beginPath();
  let at = x;
  while (at < x + length) {
    const word = 3 + Math.floor(rand() * 5);
    ctx.moveTo(at, y);
    for (let i = 0; i < word && at < x + length; i++) {
      const tall = size * (rand() < 0.25 ? 1.7 : 0.8 + rand() * 0.3);
      ctx.bezierCurveTo(at + size * 0.7, y - tall * 0.3, at + size * 0.75, y - tall, at + size * 0.35, y - tall);
      ctx.bezierCurveTo(at, y - tall, at + size * 0.2, y + size * 0.1, at + size * 0.85, y);
      at += size * 0.85;
    }
    at += size * 0.8;
  }
  ctx.stroke();
}

function drawLabelArt(ctx: CanvasRenderingContext2D, style: number, look: Look) {
  const { stripes } = look;
  const color = (i: number) => stripes[i % stripes.length];
  const [x, y, w, h] = [-42, -26, 84, 40];
  if (style === 0) {
    // Three bands running past the reels
    for (let i = 0; i < 3; i++) {
      ctx.fillStyle = color(i);
      ctx.fillRect(x, y + 17 + i * 6, w, 4.6);
    }
  } else if (style === 1) {
    ctx.fillStyle = color(0);
    ctx.fillRect(x, y + 13, w, h);
  } else if (style === 2) {
    // Slanted bars
    for (let i = 0; i < 4; i++) {
      ctx.fillStyle = color(i);
      ctx.beginPath();
      ctx.moveTo(18 + i * 7, y);
      ctx.lineTo(23 + i * 7, y);
      ctx.lineTo(3 + i * 7, y + h);
      ctx.lineTo(-2 + i * 7, y + h);
      ctx.fill();
    }
  } else if (style === 3) {
    // A sun rising behind the window
    for (let i = 0; i < 4; i++) disc(ctx, 0, y + h, 38 - i * 7.5, i % 2 === 0 ? color(i / 2) : look.label);
  } else if (style === 4) {
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 12; col++) {
        if ((row + col) % 2 === 0) disc(ctx, x + 3.5 + col * 7, y + 18 + row * 8, 2.1, color(row));
      }
    }
  } else {
    // Zigzag
    ctx.strokeStyle = color(0);
    ctx.lineWidth = 3.4;
    ctx.lineJoin = 'miter';
    for (let row = 0; row < 2; row++) {
      ctx.strokeStyle = color(row);
      ctx.beginPath();
      for (let i = 0; i <= 14; i++) ctx.lineTo(x - 2 + i * 6.4, y + 21 + row * 8 + (i % 2) * 6);
      ctx.stroke();
    }
  }
}

const LABEL_STYLES = 6;

function drawCassette(ctx: CanvasRenderingContext2D, look: Look, style: number, played: number, rand: Rand) {
  const { body, label, line, bg, reel, tape } = look;
  const spin = [rand() * TAU, rand() * TAU];
  const sideB = rand() < 0.4;
  traceBox(ctx, -TAPE_W / 2, -TAPE_H / 2, TAPE_W, TAPE_H, 5);
  ctx.fillStyle = body;
  ctx.fill();

  // Label with a written title
  ctx.save();
  traceBox(ctx, -42, -26, 84, 40, 3);
  ctx.fillStyle = label;
  ctx.fill();
  ctx.clip();
  drawLabelArt(ctx, style, look);
  ctx.restore();
  // A paper strip keeps the title readable on every label.
  traceBox(ctx, -38, -23.5, 76, 11, 1.5);
  ctx.fillStyle = label;
  ctx.fill();
  ctx.strokeStyle = line;
  ctx.lineWidth = 1.3;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  scribble(ctx, -24, -15.6, 34 + rand() * 20, 3.6, rand);
  // Side A or side B, drawn as strokes
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  if (sideB) {
    ctx.moveTo(-35, -14.5);
    ctx.lineTo(-35, -21.5);
    ctx.bezierCurveTo(-30, -21.8, -30, -18, -35, -18.2);
    ctx.bezierCurveTo(-29, -18.4, -29, -14.2, -35, -14.5);
  } else {
    ctx.moveTo(-36, -14.5);
    ctx.lineTo(-33.2, -21.5);
    ctx.lineTo(-30.4, -14.5);
    ctx.moveTo(-35, -17);
    ctx.lineTo(-31.4, -17);
  }
  ctx.stroke();

  // Window with two reels. The wound tape moves from the left hub to the right one.
  traceBox(ctx, -30, -9.5, 60, 19, 9.5);
  ctx.fillStyle = body;
  ctx.fill();
  ctx.save();
  traceBox(ctx, -11, -6.5, 22, 13, 1.5);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.clip();
  // Equal amounts of tape cover equal areas, whichever hub they are on.
  const [hub, full] = [7, 25];
  const radius = (share: number) => Math.sqrt(hub * hub + (full * full - hub * hub) * share);
  disc(ctx, -20, 0, radius(1 - played), tape);
  disc(ctx, 20, 0, radius(played), tape);
  ctx.restore();
  for (const [side, turn] of [[-1, spin[0]], [1, spin[1]]] as const) {
    disc(ctx, side * 20, 0, 7.2, reel);
    disc(ctx, side * 20, 0, 4.4, body);
    ctx.strokeStyle = reel;
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const angle = turn + (i / 6) * TAU;
      ctx.moveTo(side * 20 + Math.cos(angle) * 5, Math.sin(angle) * 5);
      ctx.lineTo(side * 20 + Math.cos(angle) * 2.9, Math.sin(angle) * 2.9);
    }
    ctx.stroke();
  }

  // The thick edge with its holes, and five screws
  ctx.beginPath();
  ctx.moveTo(-33, TAPE_H / 2);
  ctx.lineTo(-29, 17);
  ctx.lineTo(29, 17);
  ctx.lineTo(33, TAPE_H / 2);
  ctx.closePath();
  ctx.strokeStyle = label;
  ctx.lineWidth = 1.4;
  ctx.stroke();
  for (const [x, r] of [[-21, 2], [21, 2], [-11, 1.5], [11, 1.5]]) disc(ctx, x, 25.5, r, bg);
  for (const [x, y] of [[-46, -27.5], [46, -27.5], [-46, 27.5], [46, 27.5], [0, 22.5]]) {
    disc(ctx, x, y, 1.75, label);
    ctx.strokeStyle = body;
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(x - 1.1, y - 0.8);
    ctx.lineTo(x + 1.1, y + 0.8);
    ctx.stroke();
  }
}

// scheme-mode: semantic — bg table and windows, foreground colours for shells and labels
export const cassetteMixtapeGrid: PatternGenerator = {
  name: 'cassette-mixtape-grid',
  displayName: 'Cassette Mixtape Grid',
  description:
    'Rows of retro audio cassettes in several sizes, with striped, dotted and sunburst labels, handwritten titles, toothed reels, wound tape and screws. Some lie upside down. An 80s music collection.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const tapeSize = getParam(options, paramDefs, 'tapeSize') / 100;
    const labelMix = getParam(options, paramDefs, 'labelMix');
    const tapeWound = getParam(options, paramDefs, 'tapeWound');
    const granularity = getParam(options, paramDefs, 'granularity');
    const seed = Math.floor(rand() * 4294967296);

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.4);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const cellW = (tapeSize * Math.min(width, height)) / granularity;
    const cellH = cellW * 0.665;
    const start = placeRandom(seed, 0, 0);
    const originX = width / 2 - start() * BLOCK * cellW;
    const originY = height / 2 - start() * BLOCK * cellH;
    const cols = Math.ceil(width / 2 / (BLOCK * cellW)) + 1;
    const rows = Math.ceil(height / 2 / (BLOCK * cellH)) + 1;
    const styles = Math.max(1, Math.round(labelMix * LABEL_STYLES));

    const place = (cx: number, cy: number, w: number, random: Rand) => {
      const [bodyRoll, labelRoll, stripeRoll, styleRoll, playedRoll, flipRoll, turnRoll] = Array.from({ length: 7 }, random);
      if (cx < -w || cx > width + w || cy < -w || cy > height + w) return;
      const body = pool[Math.floor(bodyRoll * pool.length)];
      const papers = [bg, bg, ...pool].filter((color) => contrastRatio(color, body) >= 1.9);
      const label = papers.length > 0 ? papers[Math.floor(labelRoll * papers.length)] : contrastingColor(body, [bg, ink]);
      const paints = pool.filter((color) => color !== label && contrastRatio(color, label) >= 1.45);
      const from = Math.floor(stripeRoll * Math.max(1, paints.length));
      const stripes = paints.length > 1 ? paints.map((_, i) => paints[(from + i) % paints.length]) : [lerpColor(label, body, 0.45), lerpColor(label, body, 0.7)];
      const look: Look = {
        body,
        label,
        stripes,
        line: contrastingColor(label, [ink, body, bg], 3),
        bg,
        reel: contrastingColor(body, [bg, label, ink], 1.9),
        tape: contrastingColor(bg, [ink], 1.5),
      };
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((flipRoll < 0.28 ? Math.PI : 0) + (turnRoll - 0.5) * 0.05);
      ctx.scale(w / TAPE_W, w / TAPE_W);
      const played = Math.max(0, Math.min(1, tapeWound + (playedRoll - 0.5) * 0.35));
      drawCassette(ctx, look, Math.floor(styleRoll * styles), played, random);
      ctx.restore();
    };

    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const random = placeRandom(seed, col, row);
        const cells = BLOCKS[Math.floor(random() * BLOCKS.length)];
        const [mirrorX, mirrorY] = [random() < 0.5, random() < 0.5];
        cells.forEach(([cx, cy, span], index) => {
          const own = placeRandom(seed, col * 32 + index, row * 32 + 11);
          const extent = Math.max(1, span);
          const x = originX + (col * BLOCK + (mirrorX ? BLOCK - cx - extent : cx) + extent / 2) * cellW;
          const y = originY + (row * BLOCK + (mirrorY ? BLOCK - cy - extent : cy) + extent / 2) * cellH;
          if (span >= 1) {
            place(x, y, cellW * (span - 0.1), own);
          } else {
            for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
              place(x + dx * cellW * 0.245, y + dy * cellH * 0.245, cellW * 0.42, createRandom(Math.floor(own() * 4294967296)));
            }
          }
        });
      }
    }
  },
};
