import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  createRandom,
  darken,
  getLogicalParam,
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHsl,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, type Point, type Rand, traceClosedPath, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'rows', label: 'Rows', min: 4, max: 10, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'bloomSize', label: 'Bloom Size', min: 0.5, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stemBend', label: 'Stem Bend', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.6 }),
];

const TAU = Math.PI * 2;

interface Inks {
  petal: string;
  back: string;
  heart: string;
  stem: string;
  line: string;
}

function placeRandom(seed: number, a: number, b: number): Rand {
  const random = createRandom((seed ^ Math.imul(a + 4099, 0x9e3779b1) ^ Math.imul(b + 8209, 0x85ebca6b)) | 0);
  random();
  return random;
}

/** Palette colours sorted by how close their hue is to `hue`. Dull colours go last. */
function byHue(colors: readonly string[], hue: number): string[] {
  const score = (color: string) => {
    const { h, s } = rgbToHsl(...hexToRgb(color));
    const distance = Math.abs(((h - hue + 540) % 360) - 180);
    return distance + (s < 15 ? 150 : 0);
  };
  return [...colors].sort((a, b) => score(a) - score(b));
}

/** A wide petal with a crumpled rim, from the flower's middle towards `angle` (0 is up). */
function crumpledPetal(ctx: CanvasRenderingContext2D, random: Rand, angle: number, length: number, spread: number) {
  const points: Point[] = [{ x: 0, y: 0 }];
  const steps = 9;
  for (let i = 0; i <= steps; i++) {
    const side = (i / steps) * 2 - 1;
    const reach = length * (0.72 + 0.28 * Math.sqrt(1 - side * side * 0.92)) * (0.95 + random() * 0.1);
    const turn = angle + side * spread;
    points.push({ x: Math.sin(turn) * reach, y: -Math.cos(turn) * reach });
  }
  ctx.beginPath();
  traceClosedPath(ctx, points);
}

function paint(ctx: CanvasRenderingContext2D, fill: string, line: string, width: number) {
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = line;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.stroke();
}

/** An open poppy seen from the front, radius 1. */
function drawOpen(ctx: CanvasRenderingContext2D, random: Rand, inks: Inks, detailed: boolean) {
  const turn = (random() - 0.5) * 0.9;
  ctx.save();
  ctx.scale(1, 0.86);
  for (const [angle, color] of [[Math.PI / 2, inks.back], [-Math.PI / 2, inks.back], [0, inks.petal], [Math.PI, inks.petal]] as const) {
    crumpledPetal(ctx, random, turn + angle, 1.04, 0.98);
    paint(ctx, color, inks.line, 0.05);
  }
  const spots = 14;
  const phase = random() * TAU;
  ctx.fillStyle = inks.heart;
  if (detailed) {
    // Dark blotches at the petal bases, then a ring of stamens.
    for (let i = 0; i < 4; i++) {
      ctx.save();
      ctx.rotate(turn + (i * Math.PI) / 2);
      ctx.beginPath();
      ctx.moveTo(-0.1, 0);
      ctx.quadraticCurveTo(-0.24, -0.44, 0, -0.5);
      ctx.quadraticCurveTo(0.24, -0.44, 0.1, 0);
      ctx.fill();
      ctx.restore();
    }
    ctx.beginPath();
    for (let i = 0; i < spots; i++) {
      const angle = phase + (i / spots) * TAU;
      const reach = i % 2 ? 0.44 : 0.36;
      ctx.moveTo(Math.cos(angle) * reach + 0.035, Math.sin(angle) * reach);
      ctx.arc(Math.cos(angle) * reach, Math.sin(angle) * reach, 0.035, 0, TAU);
    }
    ctx.fill();
  }
  ctx.beginPath();
  ctx.arc(0, 0, detailed ? 0.24 : 0.3, 0, TAU);
  ctx.fill();
  if (detailed) {
    ctx.fillStyle = inks.stem;
    ctx.beginPath();
    ctx.arc(0, 0, 0.15, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = inks.heart;
    ctx.lineWidth = 0.03;
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const angle = (i / 4) * Math.PI;
      ctx.moveTo(Math.cos(angle) * 0.12, Math.sin(angle) * 0.12);
      ctx.lineTo(-Math.cos(angle) * 0.12, -Math.sin(angle) * 0.12);
    }
    ctx.stroke();
  }
  ctx.restore();
}

/** A poppy seen from the side, like a bowl. The stem joins at (0, 0.5). */
function drawBowl(ctx: CanvasRenderingContext2D, random: Rand, inks: Inks) {
  ctx.save();
  ctx.translate(0, 0.5);
  crumpledPetal(ctx, random, 0, 1.3, 0.62);
  paint(ctx, inks.back, inks.line, 0.05);
  for (const side of [-1, 1]) {
    crumpledPetal(ctx, random, side * 0.66, 1.26, 0.6);
    paint(ctx, inks.petal, inks.line, 0.05);
  }
  ctx.fillStyle = inks.heart;
  ctx.beginPath();
  ctx.ellipse(0, -0.04, 0.2, 0.12, 0, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** A closed bud that nods on a hooked stem. The stem arrives at (0, 0). */
function drawBud(ctx: CanvasRenderingContext2D, side: number, inks: Inks) {
  ctx.strokeStyle = inks.stem;
  ctx.lineWidth = 0.1;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(0, -0.5, side * 0.5, -0.55, side * 0.55, -0.15);
  ctx.stroke();
  ctx.save();
  ctx.translate(side * 0.56, 0.12);
  ctx.rotate(-side * 0.12);
  ctx.beginPath();
  ctx.ellipse(0, 0, 0.25, 0.4, 0, 0, TAU);
  paint(ctx, inks.stem, inks.line, 0.05);
  ctx.fillStyle = inks.petal;
  ctx.beginPath();
  ctx.ellipse(0, 0.06, 0.08, 0.33, 0, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** A seed head with its flat crown. The stem arrives at (0, 0.3). */
function drawSeedHead(ctx: CanvasRenderingContext2D, inks: Inks) {
  ctx.beginPath();
  ctx.moveTo(-0.07, 0.34);
  ctx.bezierCurveTo(-0.44, 0.2, -0.38, -0.3, -0.2, -0.36);
  ctx.lineTo(0.2, -0.36);
  ctx.bezierCurveTo(0.38, -0.3, 0.44, 0.2, 0.07, 0.34);
  ctx.closePath();
  paint(ctx, inks.stem, inks.line, 0.05);
  ctx.beginPath();
  ctx.moveTo(-0.36, -0.36);
  for (const [x, y] of [[-0.3, -0.5], [-0.15, -0.44], [0, -0.54], [0.15, -0.44], [0.3, -0.5], [0.36, -0.36]]) ctx.lineTo(x, y);
  ctx.closePath();
  paint(ctx, inks.stem, inks.line, 0.05);
}

// scheme-mode: semantic — blooms in the reddest foregrounds, fields and stems in the greenest, sky in bg
export const poppyFieldLayers: PatternGenerator = {
  name: 'poppy-field-layers',
  displayName: 'Poppy Field Layers',
  description:
    'A field of overlapping poppies in depth rows, tiny on the horizon and large and cropped in front, with crumpled petals, dark hearts, nodding buds and seed heads',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const rows = getParam(options, paramDefs, 'rows');
    const bloomSize = getParam(options, paramDefs, 'bloomSize');
    const stemBend = getParam(options, paramDefs, 'stemBend');
    // The horizon and the front row belong to the frame, so an expanded render
    // draws the same frame in its middle and grows the scene outwards.
    const granularity = getLogicalParam(options, paramDefs, 'granularity');
    const oversample = getOversampleScale(options);
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const seed = Math.floor(rand() * 4294967296);

    const frameHeight = height / oversample;
    const top = (height - frameHeight) / 2;
    // The field keeps its depth, so blooms shrink more slowly than the zoom or the rows drift apart.
    const zoom = Math.pow(granularity, 0.75);
    const unit = Math.min(width / oversample, frameHeight) / zoom;
    const greens = byHue(fgColors, 125);
    const green = greens[0];
    const reds = byHue(withoutColor(fgColors, green), 8);
    const petals = [reds[0], reds[0], reds[Math.min(1, reds.length - 1)], reds[Math.min(2, reds.length - 1)]];
    // With one foreground colour the field has to stay pale, or the flowers sink into it.
    const richest = fgColors.length > 1 ? 0.72 : 0.34;
    const rowCount = Math.max(3, Math.round(rows * Math.pow(zoom, 0.8)));
    const horizon = top + frameHeight * 0.2;

    const swell = frameHeight * 0.022;
    const sizeAt = (depth: number) => unit * bloomSize * (0.024 + 0.148 * Math.pow(depth, 1.35));
    const lineAt = (depth: number) => horizon + frameHeight * 0.74 * Math.pow(depth, 1.25) + sizeAt(depth) * 1.1;

    for (let row = 0; row < rowCount; row++) {
      const depth = row / (rowCount - 1);
      const size = sizeAt(depth);
      const line = lineAt(depth);
      // Stems run on until the next field covers them.
      const rooted = row < rowCount - 1 ? lineAt((row + 1) / (rowCount - 1)) + swell * 1.7 : height + size;
      const field = lerpColor(bg, green, 0.2 + (richest - 0.2) * (0.15 + depth * 0.85));
      const rowRandom = placeRandom(seed, row, 9000);
      const roll = [rowRandom() * TAU, rowRandom() * TAU];
      const groundAt = (x: number) => {
        const s = (x - width / 2) / frameHeight;
        return line + (Math.sin(s * 2.1 + roll[0]) + 0.5 * Math.sin(s * 4.7 + roll[1])) * swell;
      };

      // The field, with grass along its upper edge.
      ctx.fillStyle = field;
      ctx.beginPath();
      ctx.moveTo(-10, height + 10);
      const blade = Math.max(2, size * 0.24);
      const blades = Math.ceil(width / 2 / blade) + 2;
      for (let i = -blades; i <= blades; i++) {
        const random = placeRandom(seed, i, 100 + row);
        const x = width / 2 + i * blade;
        const y = groundAt(x);
        ctx.lineTo(x, y);
        ctx.lineTo(x + blade * (0.2 + random() * 0.6), y - size * (0.15 + random() * 0.5));
      }
      ctx.lineTo(width + 10, height + 10);
      ctx.closePath();
      ctx.fill();

      const spacing = size * 1.75;
      const count = Math.ceil(width / 2 / spacing) + 2;
      const stem = contrastingColor(field, [darken(green, 0.72), lerpColor(green, bg, 0.5), green, bg], 1.3);
      const detailed = size > 9;
      // Every other flower first, so neighbours overlap both ways.
      for (const pass of [0, 1]) {
        for (let i = -count; i <= count; i++) {
          if ((i & 1) !== pass) continue;
          const random = placeRandom(seed, i, 5000 + row);
          const x = width / 2 + (i + (random() - 0.5) * 0.7) * spacing;
          const scale = size * (0.78 + random() * 0.4);
          const y = groundAt(x) - size * (0.55 + random() * 1.35);
          const lean = random() * 2 - 1;
          const bend = lean * stemBend * size * 1.7;
          const form = random();
          const color = petals[Math.floor(random() * petals.length)];
          const inks: Inks = {
            petal: color,
            back: darken(color, 0.84),
            heart: contrastingColor(color, [darken(color, 0.22), bg], 2),
            stem,
            line: lerpColor(bg, color, 0.12),
          };
          const foot = Math.max(rooted, y + size);

          ctx.strokeStyle = stem;
          ctx.lineCap = 'round';
          ctx.lineWidth = Math.max(0.7, size * 0.075);
          ctx.beginPath();
          ctx.moveTo(x + bend, foot);
          ctx.quadraticCurveTo(x + bend * 0.15, y + (foot - y) * 0.45, x, y + scale * 0.3);
          ctx.stroke();

          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(-lean * stemBend * 0.45);
          ctx.scale(scale, scale);
          if (form < 0.56) drawOpen(ctx, random, inks, detailed);
          else if (form < 0.8) drawBowl(ctx, random, inks);
          else {
            ctx.translate(0, 0.32);
            if (form < 0.91) drawBud(ctx, lean < 0 ? -1 : 1, inks);
            else drawSeedHead(ctx, inks);
          }
          ctx.restore();
        }
      }
    }
  },
};
