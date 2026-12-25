import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, tossLayout, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tapeWidth', label: 'Tape Width', min: 0.5, max: 1.8, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'count', label: 'Count', min: 18, max: 60, step: 2, defaultValue: 28 },
  { type: 'slider', key: 'printMix', label: 'Print Mix', min: 0, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const PRINTS = 7;

function traceTape(ctx: CanvasRenderingContext2D, length: number, width: number, teeth: number) {
  const x = length / 2;
  const bite = (width / teeth) * 0.75;
  ctx.beginPath();
  ctx.moveTo(-x, -width / 2);
  ctx.lineTo(x, -width / 2);
  for (let i = 0; i < teeth; i++) {
    ctx.lineTo(x - bite, -width / 2 + ((i + 0.5) / teeth) * width);
    ctx.lineTo(x, -width / 2 + ((i + 1) / teeth) * width);
  }
  ctx.lineTo(-x, width / 2);
  for (let i = teeth - 1; i >= 0; i--) {
    ctx.lineTo(-x + bite, -width / 2 + ((i + 0.5) / teeth) * width);
    ctx.lineTo(-x, -width / 2 + (i / teeth) * width);
  }
  ctx.closePath();
}

/** Fill the clipped tape with one small repeating print. */
function drawPrint(ctx: CanvasRenderingContext2D, kind: number, length: number, width: number, coarse: number) {
  const x0 = -length / 2;
  const x1 = length / 2;
  const y0 = -width / 2;
  ctx.beginPath();
  if (kind === 0) {
    const step = width * 0.34 * coarse;
    for (let x = x0 - width; x < x1; x += step) {
      ctx.moveTo(x, -y0);
      ctx.lineTo(x + step * 0.45, -y0);
      ctx.lineTo(x + step * 0.45 + width * 0.8, y0);
      ctx.lineTo(x + width * 0.8, y0);
      ctx.closePath();
    }
  } else if (kind === 1) {
    const step = width * 0.3 * coarse;
    const radius = step * 0.26;
    for (let row = 0, y = y0 + step * 0.4; y < -y0 + radius; y += step * 0.72, row++) {
      for (let x = x0 + (row % 2) * step * 0.5; x < x1 + radius; x += step) {
        ctx.moveTo(x + radius, y);
        ctx.arc(x, y, radius, 0, Math.PI * 2);
      }
    }
  } else if (kind === 2) {
    const step = width / (coarse > 1.1 ? 3 : 4);
    for (let col = 0, x = x0; x < x1; x += step, col++) {
      for (let row = col % 2; row * step < width; row += 2) ctx.rect(x, y0 + row * step, step, step);
    }
  } else if (kind === 3) {
    for (const [from, size] of [[0.12, 0.1], [0.34, 0.32], [0.78, 0.1]]) ctx.rect(x0, y0 + from * width, length, size * width);
  } else if (kind === 4) {
    const step = width * 0.42 * coarse;
    for (let x = x0; x < x1; x += step) ctx.rect(x, y0, step * 0.42, width);
  } else if (kind === 5) {
    const step = width * 0.5 * coarse;
    for (let x = x0; x < x1; x += step) {
      ctx.moveTo(x, -y0);
      ctx.lineTo(x + step / 2, y0 + width * 0.25);
      ctx.lineTo(x + step, -y0);
      ctx.closePath();
    }
  } else {
    const step = width * 0.4 * coarse;
    const arm = step * 0.28;
    for (let row = 0, y = y0 + width * 0.2; y < -y0; y += width * 0.3, row++) {
      for (let x = x0 + (row % 2) * step * 0.5; x < x1; x += step) {
        ctx.rect(x - arm, y - arm * 0.3, arm * 2, arm * 0.6);
        ctx.rect(x - arm * 0.3, y - arm, arm * 0.6, arm * 2);
      }
    }
  }
  ctx.fill();
}

// scheme-mode: semantic — tapes take all foregrounds, prints use bg or another colour that stands out
export const washiTapeCollage: PatternGenerator = {
  name: 'washi-tape-collage',
  displayName: 'Washi Tape Collage',
  description:
    'Translucent pieces of decorative washi masking tape with zigzag cut ends and tiny stripe, dot, check and triangle prints, stuck down in crossing scrapbook clusters',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const tapeWidth = getParam(options, paramDefs, 'tapeWidth');
    const count = getParam(options, paramDefs, 'count');
    const printMix = getParam(options, paramDefs, 'printMix');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const unit = Math.min(width, height) / granularity;
    const size = Math.sqrt(28 / count);
    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.004,
      tiers: [
        { radius: 0.29 * size, jitter: 0.15 },
        { radius: 0.14 * size, jitter: 0.2 },
        { radius: 0.055 * size, jitter: 0.25, fill: 0.45 },
      ],
    });

    const drawTape = (random: Rand, x: number, y: number, angle: number, length: number, thickness: number, colorIndex: number) => {
      const color = fgColors[colorIndex % fgColors.length];
      const printed = random() < printMix;
      const kind = Math.floor(random() * PRINTS);
      const coarse = 0.85 + random() * 0.5;
      const other = fgColors[Math.floor(random() * fgColors.length)];
      const ink = contrastingColor(color, random() < 0.7 ? [bg, other] : [other, bg], 1.7);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      traceTape(ctx, length, thickness, Math.max(4, Math.round(thickness / (unit * 0.018))));
      ctx.fillStyle = withAlpha(color, 0.84);
      ctx.fill();
      if (printed) {
        ctx.clip();
        ctx.fillStyle = withAlpha(ink, 0.8);
        drawPrint(ctx, kind, length, thickness, coarse);
      }
      ctx.restore();
    };

    for (const { x, y, r, rotation, tier, rand: random } of items) {
      const colorIndex = Math.floor(random() * fgColors.length);
      const thickness = unit * tapeWidth * size * [0.115, 0.095, 0.07][tier] * (0.8 + random() * 0.45);
      if (tier > 0) {
        drawTape(random, x, y, rotation, r * 2.1, thickness, colorIndex);
        continue;
      }
      // Hero clusters: two or three long pieces that cross or lie side by side.
      const pieces = random() < 0.45 ? 3 : 2;
      const crossing = random() < 0.6;
      for (let i = 0; i < pieces; i++) {
        const place = i - (pieces - 1) / 2;
        const angle = rotation + (crossing ? place * (0.85 + random() * 0.4) : place * 0.12 * (random() + 0.4));
        const slide = (random() - 0.5) * r * 0.5;
        const apart = crossing ? (random() - 0.5) * r * 0.3 : place * thickness * 1.18;
        drawTape(
          random,
          x + Math.cos(angle) * slide - Math.sin(rotation) * apart,
          y + Math.sin(angle) * slide + Math.cos(rotation) * apart,
          angle,
          r * (1.5 + random() * 0.55),
          thickness * (0.75 + random() * 0.4),
          colorIndex + i * 2 + 1,
        );
      }
    }
  },
};
