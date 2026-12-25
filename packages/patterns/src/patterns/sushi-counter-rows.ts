import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createRandom,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHsl,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, type Rand, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pieceSize', label: 'Piece Size', min: 0.7, max: 1.15, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'varietyMix', label: 'Variety', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'rowGap', label: 'Row Gap', min: 0, max: 1, step: 0.05, defaultValue: 0.3 },
  granularityParam({ min: 0.6 }),
];

const TAU = Math.PI * 2;
/** Outline width, in piece units. A nigiri is about 2 wide and 1 high. */
const INK = 0.055;
type Ctx = CanvasRenderingContext2D;

interface Look {
  rice: string;
  nori: string;
  line: string;
  toppings: readonly string[];
  green: string;
}

/** The palette colour closest to leaf green, so greenery reads as greenery where the palette allows it. */
function greenest(colors: readonly string[]): string {
  const distance = (color: string) => {
    const { h, s } = rgbToHsl(...hexToRgb(color));
    return Math.abs(h - 125) + (s < 15 ? 180 : 0);
  };
  return colors.reduce((best, color) => (distance(color) < distance(best) ? color : best));
}

/** The colour that shows best on `base`, for stripes and grains. */
const on = (look: Look, base: string, ...preferred: string[]) =>
  contrastingColor(base, [...preferred, look.rice, look.nori, look.line], 1.6);

function paint(ctx: Ctx, fill: string, line: string, trace: () => void): void {
  ctx.beginPath();
  trace();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = line;
  ctx.lineWidth = INK;
  ctx.lineJoin = 'round';
  ctx.stroke();
}

function strokes(ctx: Ctx, color: string, width: number, trace: () => void): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.beginPath();
  trace();
  ctx.stroke();
}

/** Lumpy block of rice standing on y = 0. */
function drawRice(ctx: Ctx, look: Look, rand: Rand, half: number, height: number): void {
  const random = forkRand(rand);
  const lumps = 7;
  paint(ctx, look.rice, look.line, () => {
    ctx.moveTo(-half * 0.94, -height);
    ctx.bezierCurveTo(-half * 1.08, -height * 0.7, -half * 1.08, -height * 0.25, -half * 0.95, -0.05);
    let x = -half * 0.95;
    for (let i = 0; i < lumps; i++) {
      const next = -half * 0.95 + ((i + 1) / lumps) * half * 1.9;
      ctx.quadraticCurveTo((x + next) / 2, 0.05 + random() * 0.05, next, -0.05);
      x = next;
    }
    ctx.bezierCurveTo(half * 1.08, -height * 0.25, half * 1.08, -height * 0.7, half * 0.94, -height);
    ctx.closePath();
  });
  strokes(ctx, on(look, look.rice, look.line), 0.03, () => {
    for (let i = 0; i < 7; i++) {
      const x = -half * 0.8 + ((i + random() * 0.7) / 7) * half * 1.7;
      const y = -height * (0.16 + random() * 0.32);
      const angle = random() * Math.PI;
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(angle) * 0.07, y + Math.sin(angle) * 0.05);
    }
  });
}

function noriBelt(ctx: Ctx, look: Look, x: number, top: number, bottom: number, width: number): void {
  paint(ctx, look.nori, look.line, () => {
    ctx.moveTo(x - width / 2, top);
    ctx.quadraticCurveTo(x, top - 0.04, x + width / 2, top);
    ctx.quadraticCurveTo(x + width * 0.58, (top + bottom) / 2, x + width / 2, bottom);
    ctx.quadraticCurveTo(x, bottom + 0.05, x - width / 2, bottom);
    ctx.quadraticCurveTo(x - width * 0.42, (top + bottom) / 2, x - width / 2, top);
    ctx.closePath();
  });
}

type Fish = 'salmon' | 'tuna' | 'shrimp' | 'squid' | 'eel';

/** Slice of fish draped over a block of rice. */
function drawNigiri(ctx: Ctx, look: Look, rand: Rand, fish: Fish, color: string): void {
  const random = forkRand(rand);
  if (fish === 'shrimp') ctx.translate(-0.13, 0);
  drawRice(ctx, look, rand, 0.84, 0.62);
  const detail = on(look, color);
  if (fish === 'shrimp') {
    // Tail fan, behind the body.
    for (const [angle, reach] of [[-0.62, 0.38], [-0.12, 0.42]]) {
      paint(ctx, color, look.line, () => {
        const x = 0.88;
        const y = -0.52;
        const tip = [x + Math.cos(angle) * reach, y + Math.sin(angle) * reach] as const;
        ctx.moveTo(x - 0.08, y + 0.05);
        ctx.quadraticCurveTo(x + 0.08, y - 0.12 + angle * 0.15, tip[0], tip[1] - 0.06);
        ctx.quadraticCurveTo(tip[0] + 0.05, tip[1] + 0.06, tip[0] - 0.04, tip[1] + 0.12);
        ctx.quadraticCurveTo(x + 0.1, y + 0.12, x - 0.08, y + 0.05);
      });
    }
  }
  const slab = () => {
    ctx.moveTo(-1.0, -0.36);
    ctx.bezierCurveTo(-1.06, -0.74, -0.72, -1.0, -0.2, -1.03);
    ctx.bezierCurveTo(0.3, -1.06, 0.82, -0.94, 0.99, -0.5);
    ctx.bezierCurveTo(1.04, -0.36, 0.92, -0.3, 0.76, -0.4);
    ctx.bezierCurveTo(0.4, -0.56, 0.1, -0.5, -0.26, -0.44);
    ctx.bezierCurveTo(-0.58, -0.38, -0.7, -0.2, -0.9, -0.2);
    ctx.bezierCurveTo(-0.98, -0.2, -1.0, -0.28, -1.0, -0.36);
    ctx.closePath();
  };
  paint(ctx, color, look.line, slab);
  ctx.save();
  ctx.beginPath();
  slab();
  ctx.clip();
  if (fish === 'salmon') {
    strokes(ctx, detail, 0.06, () => {
      for (let i = 0; i < 6; i++) {
        const x = -0.86 + i * 0.32 + random() * 0.04;
        ctx.moveTo(x + 0.24, -1.1);
        ctx.quadraticCurveTo(x + 0.18, -0.68, x - 0.12, -0.2);
      }
    });
  } else if (fish === 'tuna') {
    strokes(ctx, detail, 0.028, () => {
      for (let i = 0; i < 3; i++) {
        const x = -0.6 + i * 0.42 + random() * 0.12;
        ctx.moveTo(x, -0.82 + random() * 0.05);
        ctx.quadraticCurveTo(x + 0.2, -0.9, x + 0.36, -0.82);
      }
    });
  } else if (fish === 'shrimp') {
    strokes(ctx, detail, 0.09, () => {
      for (let i = 0; i < 5; i++) {
        const x = -0.72 + i * 0.36;
        ctx.moveTo(x + 0.05, -1.1);
        ctx.quadraticCurveTo(x - 0.1, -0.7, x + 0.05, -0.25);
      }
    });
  } else if (fish === 'squid') {
    strokes(ctx, detail, 0.026, () => {
      for (let i = 0; i < 11; i++) {
        const x = -1.2 + i * 0.22;
        ctx.moveTo(x, -1.1);
        ctx.lineTo(x + 0.5, -0.2);
        ctx.moveTo(x + 0.5, -1.1);
        ctx.lineTo(x, -0.2);
      }
    });
  } else {
    strokes(ctx, detail, 0.035, () => {
      ctx.moveTo(-0.92, -0.52);
      ctx.bezierCurveTo(-0.4, -0.86, 0.3, -0.84, 0.94, -0.54);
      for (let i = 0; i < 8; i++) {
        const x = -0.72 + i * 0.2;
        const y = -0.62 - 0.14 * Math.sin(((x + 0.9) / 1.8) * Math.PI);
        ctx.moveTo(x, y);
        ctx.lineTo(x - 0.07, y - 0.13);
        ctx.moveTo(x, y);
        ctx.lineTo(x - 0.07, y + 0.12);
      }
    });
  }
  ctx.restore();
  if (fish === 'eel') noriBelt(ctx, look, 0.02, -1.03, 0.0, 0.3);
}

/** Folded omelette tied to its rice with a strip of nori. */
function drawTamago(ctx: Ctx, look: Look, rand: Rand, color: string): void {
  drawRice(ctx, look, rand, 0.8, 0.5);
  paint(ctx, color, look.line, () => {
    ctx.moveTo(-0.9, -0.98);
    ctx.quadraticCurveTo(0, -1.12, 0.88, -1.0);
    ctx.quadraticCurveTo(1.0, -0.98, 0.98, -0.86);
    ctx.lineTo(0.94, -0.5);
    ctx.quadraticCurveTo(0.93, -0.42, 0.82, -0.42);
    ctx.quadraticCurveTo(0, -0.5, -0.84, -0.4);
    ctx.quadraticCurveTo(-0.95, -0.4, -0.96, -0.5);
    ctx.lineTo(-1.0, -0.86);
    ctx.quadraticCurveTo(-1.01, -0.96, -0.9, -0.98);
    ctx.closePath();
  });
  strokes(ctx, on(look, color), 0.035, () => {
    for (const y of [-0.84, -0.7, -0.56]) {
      ctx.moveTo(-0.86, y + 0.02);
      ctx.quadraticCurveTo(0, y - 0.08, 0.84, y);
    }
  });
  noriBelt(ctx, look, 0.0, -1.06, 0.0, 0.34);
}

/** Standing roll with its cut face turned up. */
function drawMaki(ctx: Ctx, look: Look, rand: Rand, x: number, r: number, fillings: readonly string[], insideOut: boolean): void {
  const random = forkRand(rand);
  const tall = r * 1.15;
  const flat = 0.62;
  const top = -tall - r * flat * 0.55;
  const outer = insideOut ? look.rice : look.nori;
  paint(ctx, outer, look.line, () => {
    ctx.moveTo(x - r, top);
    ctx.lineTo(x - r, -r * flat * 0.6);
    ctx.bezierCurveTo(x - r, r * 0.12, x + r, r * 0.12, x + r, -r * flat * 0.6);
    ctx.lineTo(x + r, top);
    ctx.closePath();
  });
  if (insideOut) {
    // Sesame or roe on the outside.
    ctx.fillStyle = on(look, look.rice, fillings[0]);
    ctx.beginPath();
    for (let i = 0; i < 15; i++) {
      const px = x - r * 0.84 + ((i % 5) + random() * 0.6) * r * 0.37;
      const py = top + r * 0.62 + (Math.floor(i / 5) + random() * 0.4) * r * 0.27 + Math.cos(((px - x) / r) * 1.5) * r * 0.12;
      ctx.moveTo(px + 0.035, py);
      ctx.arc(px, py, 0.035, 0, TAU);
    }
    ctx.fill();
  } else {
    strokes(ctx, on(look, look.nori), 0.03, () => {
      ctx.moveTo(x - r * 0.72, top + r * 0.75);
      ctx.lineTo(x - r * 0.72, -r * 0.34);
      ctx.moveTo(x - r * 0.5, top + r * 0.88);
      ctx.lineTo(x - r * 0.5, -r * 0.5);
    });
  }
  const disc = (scale: number, fill: string, line: string) =>
    paint(ctx, fill, line, () => ctx.ellipse(x, top, r * scale, r * scale * flat, 0, 0, TAU));
  disc(1, insideOut ? look.rice : look.nori, look.line);
  if (insideOut) disc(0.6, look.nori, look.line);
  else disc(0.82, look.rice, look.rice);
  strokes(ctx, on(look, look.rice, look.line), 0.028, () => {
    for (let i = 0; i < 11; i++) {
      const angle = (i / 11) * TAU + random() * 0.3;
      const d = r * (insideOut ? 0.8 : 0.68);
      const px = x + Math.cos(angle) * d;
      const py = top + Math.sin(angle) * d * flat;
      ctx.moveTo(px, py);
      ctx.lineTo(px + Math.cos(angle + 1) * 0.05, py + Math.sin(angle + 1) * 0.04);
    }
  });
  const core = r * (insideOut ? 0.46 : 0.5);
  const line = insideOut ? look.nori : look.line;
  if (fillings.length === 1) {
    paint(ctx, on(look, insideOut ? look.nori : look.rice, fillings[0]), line, () => ctx.ellipse(x, top, core * 0.85, core * 0.85 * flat, 0, 0, TAU));
  } else {
    const turn = random() * TAU;
    fillings.forEach((filling, i) => {
      const angle = turn + (i / fillings.length) * TAU;
      const px = x + Math.cos(angle) * core * 0.5;
      const py = top + Math.sin(angle) * core * 0.5 * flat;
      paint(ctx, on(look, insideOut ? look.nori : look.rice, filling), line, () => ctx.ellipse(px, py, core * 0.46, core * 0.42 * flat + 0.02, angle, 0, TAU));
    });
  }
}

/** Battleship roll: a nori wall filled with roe or sea urchin. */
function drawGunkan(ctx: Ctx, look: Look, rand: Rand, color: string, roe: boolean): void {
  const random = forkRand(rand);
  const half = 0.74;
  // Filling heaped behind and above the wall.
  if (roe) {
    const shine = on(look, color);
    for (let row = 0; row < 3; row++) {
      const count = 5 + row;
      for (let i = 0; i < count; i++) {
        const x = ((i + 0.5) / count - 0.5) * half * (1.5 + row * 0.18) + (random() - 0.5) * 0.04;
        const y = -1.0 + row * 0.13 - Math.cos((x / half) * 1.3) * 0.1;
        paint(ctx, color, look.line, () => ctx.arc(x, y, 0.125, 0, TAU));
        ctx.fillStyle = shine;
        ctx.beginPath();
        ctx.arc(x - 0.04, y - 0.04, 0.03, 0, TAU);
        ctx.fill();
      }
    }
  } else {
    for (let i = 0; i < 4; i++) {
      const x = -0.48 + i * 0.32;
      const lean = (random() - 0.5) * 0.3;
      paint(ctx, color, look.line, () => ctx.ellipse(x, -0.92 - (i % 2) * 0.07, 0.25, 0.19, 0.5 + lean, 0, TAU));
      strokes(ctx, on(look, color), 0.026, () => {
        for (let j = -1; j <= 1; j++) {
          ctx.moveTo(x - 0.1 + j * 0.07, -0.98 + j * 0.05);
          ctx.lineTo(x + 0.05 + j * 0.07, -0.93 + j * 0.05);
        }
      });
    }
  }
  paint(ctx, look.nori, look.line, () => {
    ctx.moveTo(-half * 1.06, -0.72);
    ctx.bezierCurveTo(-half * 0.6, -0.56, half * 0.6, -0.56, half * 1.06, -0.72);
    ctx.lineTo(half, -0.08);
    ctx.bezierCurveTo(half * 0.6, 0.07, -half * 0.6, 0.07, -half, -0.08);
    ctx.closePath();
  });
  strokes(ctx, on(look, look.nori), 0.03, () => {
    ctx.moveTo(half * 0.62, -0.52);
    ctx.lineTo(half * 0.58, -0.14);
    ctx.moveTo(half * 0.8, -0.56);
    ctx.lineTo(half * 0.76, -0.3);
  });
  // Cucumber slice tucked in at one end.
  if (random() < 0.6) {
    paint(ctx, look.green, look.line, () => ctx.ellipse(-0.5, -0.9, 0.17, 0.24, -0.35, 0, TAU));
    strokes(ctx, on(look, look.green), 0.03, () => ctx.ellipse(-0.5, -0.9, 0.09, 0.15, -0.35, 0, TAU));
  }
}

function drawWasabi(ctx: Ctx, look: Look, x: number): void {
  paint(ctx, look.green, look.line, () => {
    ctx.moveTo(x - 0.24, 0);
    ctx.bezierCurveTo(x - 0.28, -0.2, x - 0.1, -0.2, x - 0.06, -0.34);
    ctx.quadraticCurveTo(x + 0.02, -0.44, x + 0.07, -0.32);
    ctx.bezierCurveTo(x + 0.1, -0.2, x + 0.28, -0.18, x + 0.24, 0);
    ctx.closePath();
  });
  strokes(ctx, on(look, look.green), 0.026, () => {
    ctx.moveTo(x - 0.1, -0.13);
    ctx.quadraticCurveTo(x, -0.09, x + 0.1, -0.14);
  });
}

function drawGinger(ctx: Ctx, look: Look, color: string, x: number): void {
  for (const [dx, dy, r] of [[-0.14, -0.13, 0.16], [0.15, -0.13, 0.16], [0, -0.26, 0.17]]) {
    paint(ctx, color, look.line, () => ctx.ellipse(x + dx, dy, r, r * 0.8, dx, 0, TAU));
    strokes(ctx, on(look, color), 0.024, () => ctx.ellipse(x + dx, dy, r * 0.5, r * 0.36, dx, 0.4, 3.6));
  }
}

/** Zigzag grass divider. */
function drawGrass(ctx: Ctx, look: Look, x: number): void {
  paint(ctx, look.green, look.line, () => {
    ctx.moveTo(x - 0.24, 0);
    for (const [dx, y] of [[-0.25, -0.5], [-0.15, -0.3], [-0.08, -0.66], [0, -0.34], [0.08, -0.72], [0.15, -0.3], [0.25, -0.52], [0.24, 0]]) {
      ctx.lineTo(x + dx, y);
    }
    ctx.closePath();
  });
}

// scheme-mode: semantic — bg + all fgColors from palette
export const sushiCounterRows: PatternGenerator = {
  name: 'sushi-counter-rows',
  displayName: 'Sushi Counter Rows',
  description:
    'Rows of sushi lined up on wooden counters: nigiri with salmon, tuna, shrimp and eel, maki rolls, gunkan with roe, tamago, wasabi and ginger. Japanese food illustration.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const pieceSize = getParam(options, paramDefs, 'pieceSize');
    const varietyMix = getParam(options, paramDefs, 'varietyMix');
    const rowGap = getParam(options, paramDefs, 'rowGap');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Rice has to be the lightest colour and nori the darkest, on any palette.
    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const rice = byLight[0];
    const nori = byLight[byLight.length - 1];
    const line = contrastRatio(rice, bg) > contrastRatio(nori, bg) ? rice : nori;
    const colored = fgColors.filter((color) => color !== rice && color !== nori);
    const toppings = colored.length > 0 ? colored : [contrastingColor(rice, [nori])];
    const green = greenest(toppings);
    const look: Look = { rice, nori, line, toppings, green };
    const fishColors = withoutColor(toppings, green);

    const unit = Math.min(width, height) / granularity;
    const scene = forkRand(rand);
    const seed = Math.floor(rand() * 4294967296);
    const rowKinds = [0.135, 0.088, 0.108];
    const roomFor = (piece: number) => piece * (1.5 + rowGap * 1.1);
    const cycle = rowKinds.reduce((sum, piece) => sum + roomFor(piece), 0);
    const shift = scene() * cycle;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    const cycles = Math.ceil(reachY / cycle) + 2;

    const drawCell = (random: Rand) => {
      const kindPick = random();
      const colorPick = random();
      const secondPick = random();
      const thirdPick = random();
      const sidePick = random();
      const pieceRand = forkRand(random);
      const pick = (value: number) => fishColors[Math.floor(value * fishColors.length)];
      const color = pick(colorPick);
      const nigiriShare = 1 - varietyMix * 0.62;
      if (kindPick < nigiriShare) {
        const fishes: Fish[] = ['salmon', 'tuna', 'shrimp', 'eel', 'squid'];
        const range = 1 + varietyMix * (fishes.length - 1);
        drawNigiri(ctx, look, pieceRand, fishes[Math.min(fishes.length - 1, Math.floor(secondPick * range))], color);
        return;
      }
      const rest = (kindPick - nigiriShare) / (1 - nigiriShare);
      const side = sidePick < 0.5 ? 1 : -1;
      const garnish = (x: number) => {
        if (thirdPick < 0.36) drawWasabi(ctx, look, x);
        else if (thirdPick < 0.7) drawGinger(ctx, look, pick(secondPick), x);
        else drawGrass(ctx, look, x);
      };
      if (rest < 0.3) {
        drawMaki(ctx, look, pieceRand, 0.52, 0.47, [color], false);
        drawMaki(ctx, look, pieceRand, -0.5, 0.47, [color], false);
      } else if (rest < 0.55) {
        const insideOut = secondPick < 0.5;
        garnish(side * 0.86);
        drawMaki(ctx, look, pieceRand, -side * 0.26, 0.66, [color, look.green, pick(thirdPick)], insideOut);
      } else if (rest < 0.8) {
        garnish(side * 0.92);
        ctx.translate(-side * 0.24, 0);
        drawGunkan(ctx, look, pieceRand, color, secondPick < 0.6);
      } else {
        drawTamago(ctx, look, pieceRand, color);
      }
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    for (let turn = -cycles; turn <= cycles; turn++) {
      let bottom = turn * cycle - shift;
      rowKinds.forEach((piece, kind) => {
        bottom += roomFor(piece);
        const y = bottom - piece * 0.24;
        if (y - piece * 1.4 > reachY || bottom < -reachY) return;
        const rowIndex = turn * rowKinds.length + kind;
        const rowRandom = createRandom(seed ^ Math.imul(rowIndex + 4099, 73856093));
        const offset = rowRandom();
        const wood = fgColors[Math.floor(rowRandom() * fgColors.length)];

        // Counter plank with a little wood grain.
        const plank = piece * 0.24;
        ctx.fillStyle = lerpColor(bg, wood, 0.32);
        ctx.fillRect(-reachX - 0.1, y - piece * 0.07, reachX * 2 + 0.2, plank);
        ctx.strokeStyle = line;
        ctx.lineWidth = piece * 0.045;
        ctx.beginPath();
        ctx.moveTo(-reachX - 0.1, y - piece * 0.07);
        ctx.lineTo(reachX + 0.1, y - piece * 0.07);
        ctx.moveTo(-reachX - 0.1, y - piece * 0.07 + plank);
        ctx.lineTo(reachX + 0.1, y - piece * 0.07 + plank);
        ctx.stroke();

        const pitch = piece * 2.45;
        const cols = Math.ceil(reachX / pitch) + 2;
        ctx.lineWidth = piece * 0.028;
        ctx.lineCap = 'round';
        for (let col = -cols; col <= cols; col++) {
          const random = createRandom(seed ^ Math.imul(rowIndex + 4099, 73856093) ^ Math.imul(col + 8209, 19349663));
          const x = (col + offset + (random() - 0.5) * 0.06) * pitch;
          const grain = random();
          const grainLength = random();
          ctx.strokeStyle = line;
          ctx.lineWidth = piece * 0.028;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(x + (grain - 0.5) * pitch, y + piece * (0.03 + grain * 0.06));
          ctx.lineTo(x + (grain - 0.5) * pitch + piece * (0.3 + grainLength * 0.7), y + piece * (0.03 + grain * 0.06));
          ctx.stroke();
          const tilt = (random() - 0.5) * 0.05;
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(tilt);
          ctx.scale(piece * pieceSize, piece * pieceSize);
          drawCell(random);
          ctx.restore();
        }
      });
    }
    ctx.restore();
  },
};
