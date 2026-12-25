import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, tossLayout } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'markSize', label: 'Mark Size', type: 'slider', min: 0.95, max: 1.25, step: 0.05, defaultValue: 1 },
  { key: 'weight', label: 'Weight', type: 'slider', min: 0.18, max: 0.3, step: 0.01, defaultValue: 0.25 },
  {
    key: 'mix',
    label: 'Marks',
    type: 'select',
    options: [
      { value: 0, label: 'Everything' },
      { value: 1, label: 'Quotes and commas' },
      { value: 2, label: 'Questions and shouts' },
      { value: 3, label: 'Brackets and ampersands' },
    ],
    defaultValue: 0,
  },
  granularityParam({ min: 0.9 }),
];

type Ctx = CanvasRenderingContext2D;
const TAU = Math.PI * 2;

/** Paint for one mark: the main colour, and an accent for its dot or second half. */
interface Ink {
  main: string;
  accent: string;
}

/** Draws inside a circle of radius 1 around the origin. `w` is the stroke width. */
type Mark = (ctx: Ctx, w: number, ink: Ink) => void;

function stroke(ctx: Ctx, color: string, w: number, trace: () => void): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = w;
  ctx.beginPath();
  trace();
  ctx.stroke();
}

function dot(ctx: Ctx, color: string, x: number, y: number, r: number): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

/** A ball with a tail that curls down to the left. `turn` = -1 gives an opening quote. */
function commaShape(ctx: Ctx, color: string, x: number, y: number, r: number, turn = 1): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(turn * r, turn * r);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-1, 0);
  ctx.arc(0, 0, 1, Math.PI, TAU);
  ctx.bezierCurveTo(1, 1.25, 0.25, 2.2, -0.85, 2.55);
  ctx.bezierCurveTo(-1.05, 2.6, -1.15, 2.3, -0.95, 2.18);
  ctx.bezierCurveTo(-0.45, 1.85, -0.15, 1.45, -0.12, 0.98);
  ctx.bezierCurveTo(-0.65, 0.95, -1, 0.5, -1, 0);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** A tapered shout, wide at the top. */
function shoutStem(ctx: Ctx, color: string, x: number, w: number): void {
  const top = w * 0.78;
  const foot = w * 0.36;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, -0.95 + top, top, Math.PI, TAU);
  ctx.lineTo(x + foot, 0.22);
  ctx.arc(x, 0.22, foot, 0, Math.PI);
  ctx.closePath();
  ctx.fill();
}

function questionHook(ctx: Ctx, color: string, x: number, w: number): void {
  const r = 0.46;
  const top = -0.95 + r + w / 2;
  stroke(ctx, color, w, () => {
    ctx.arc(x, top, r, Math.PI * 1.02, Math.PI * 2.28);
    ctx.quadraticCurveTo(x, top + r * 1.05, x, 0.26);
  });
}

const comma: Mark = (ctx, w, ink) => commaShape(ctx, ink.main, 0.14, -0.4, 0.28 + w);
const closeQuotes: Mark = (ctx, w, ink) => {
  const r = 0.17 + w * 0.8;
  commaShape(ctx, ink.main, -0.42, -0.26, r);
  commaShape(ctx, ink.accent, 0.52, -0.26, r);
};
const openQuotes: Mark = (ctx, w, ink) => {
  const r = 0.17 + w * 0.8;
  commaShape(ctx, ink.accent, -0.52, 0.26, r, -1);
  commaShape(ctx, ink.main, 0.42, 0.26, r, -1);
};
const semicolon: Mark = (ctx, w, ink) => {
  const r = 0.12 + w * 0.8;
  dot(ctx, ink.accent, 0.06, -0.62, r);
  commaShape(ctx, ink.main, 0.06, 0.18, r);
};
const colon: Mark = (ctx, w, ink) => {
  const r = 0.14 + w * 0.9;
  dot(ctx, ink.main, 0, -0.48, r);
  dot(ctx, ink.accent, 0, 0.48, r);
};
const question: Mark = (ctx, w, ink) => {
  questionHook(ctx, ink.main, 0, w * 1.35);
  dot(ctx, ink.accent, 0, 0.76, w * 0.85);
};
const shout: Mark = (ctx, w, ink) => {
  shoutStem(ctx, ink.main, 0, w * 1.15);
  dot(ctx, ink.accent, 0, 0.72, w * 0.95);
};
const doubleShout: Mark = (ctx, w, ink) => {
  for (const [x, tilt, color] of [[-0.3, -0.14, ink.main], [0.3, 0.14, ink.accent]] as const) {
    ctx.save();
    ctx.translate(x, 0);
    ctx.rotate(tilt);
    shoutStem(ctx, color, 0, w * 0.95);
    dot(ctx, color, 0, 0.7, w * 0.82);
    ctx.restore();
  }
};
const ampersand: Mark = (ctx, w, ink) =>
  stroke(ctx, ink.main, w * 1.12, () => {
    ctx.moveTo(0.68, 0.8);
    ctx.lineTo(-0.3, -0.3);
    ctx.bezierCurveTo(-0.62, -0.68, -0.4, -0.86, -0.06, -0.86);
    ctx.bezierCurveTo(0.32, -0.86, 0.44, -0.42, 0.06, -0.18);
    ctx.lineTo(-0.36, 0.08);
    ctx.bezierCurveTo(-0.86, 0.42, -0.6, 0.84, -0.14, 0.84);
    ctx.bezierCurveTo(0.34, 0.84, 0.58, 0.46, 0.66, 0.02);
  });
const squareBrackets: Mark = (ctx, w, ink) => {
  for (const [side, color] of [[-1, ink.main], [1, ink.accent]] as const) {
    stroke(ctx, color, w * 1.1, () => {
      ctx.moveTo(side * 0.2, -0.78);
      ctx.lineTo(side * 0.56, -0.78);
      ctx.lineTo(side * 0.56, 0.78);
      ctx.lineTo(side * 0.2, 0.78);
    });
  }
};
const roundBrackets: Mark = (ctx, w, ink) => {
  for (const [side, color] of [[-1, ink.main], [1, ink.accent]] as const) {
    stroke(ctx, color, w * 1.15, () => {
      ctx.moveTo(side * 0.26, -0.84);
      ctx.quadraticCurveTo(side * 0.88, 0, side * 0.26, 0.84);
    });
  }
};
const curlyBrackets: Mark = (ctx, w, ink) => {
  for (const [side, color] of [[-1, ink.main], [1, ink.accent]] as const) {
    stroke(ctx, color, w * 0.92, () => {
      ctx.moveTo(side * 0.16, -0.84);
      ctx.bezierCurveTo(side * 0.6, -0.84, side * 0.4, -0.55, side * 0.44, -0.3);
      ctx.quadraticCurveTo(side * 0.48, -0.02, side * 0.78, 0);
      ctx.quadraticCurveTo(side * 0.48, 0.02, side * 0.44, 0.3);
      ctx.bezierCurveTo(side * 0.4, 0.55, side * 0.6, 0.84, side * 0.16, 0.84);
    });
  }
};
const asterisk: Mark = (ctx, w, ink) => {
  stroke(ctx, ink.main, w * 1.25, () => {
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * TAU - Math.PI / 2;
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a) * 0.72, Math.sin(a) * 0.72);
    }
  });
  dot(ctx, ink.accent, 0, 0, w * 0.55);
};
const hash: Mark = (ctx, w, ink) => {
  stroke(ctx, ink.main, w, () => {
    for (const x of [-0.28, 0.28]) {
      ctx.moveTo(x + 0.13, -0.78);
      ctx.lineTo(x - 0.13, 0.78);
    }
  });
  stroke(ctx, ink.accent, w, () => {
    for (const y of [-0.27, 0.27]) {
      ctx.moveTo(-0.72, y);
      ctx.lineTo(0.72, y);
    }
  });
};
const ellipsis: Mark = (ctx, w, ink) => {
  const r = 0.1 + w * 0.75;
  dot(ctx, ink.main, -0.66, 0, r);
  dot(ctx, ink.accent, 0, 0, r);
  dot(ctx, ink.main, 0.66, 0, r);
};
const fullStop: Mark = (ctx, w, ink) => dot(ctx, ink.main, 0, 0, 0.3 + w);
const dash: Mark = (ctx, w, ink) =>
  stroke(ctx, ink.main, w * 1.5, () => {
    ctx.moveTo(-0.6, 0.12);
    ctx.bezierCurveTo(-0.3, -0.42, 0.3, 0.42, 0.6, -0.12);
  });

interface MarkSet {
  hero: Mark[];
  support: Mark[];
  filler: Mark[];
}
const MIXES: MarkSet[] = [
  {
    hero: [ampersand, question, closeQuotes, curlyBrackets, comma, question, ampersand, openQuotes, shout, squareBrackets],
    support: [comma, semicolon, shout, asterisk, roundBrackets, closeQuotes, hash, question, colon, doubleShout, openQuotes],
    filler: [fullStop, asterisk, dash, colon, comma, fullStop],
  },
  {
    hero: [closeQuotes, openQuotes, comma],
    support: [comma, semicolon, openQuotes, closeQuotes, colon],
    filler: [fullStop, comma, colon],
  },
  {
    hero: [question, shout, question, doubleShout],
    support: [shout, question, doubleShout, asterisk, ellipsis],
    filler: [fullStop, asterisk, ellipsis],
  },
  {
    hero: [ampersand, curlyBrackets, squareBrackets, roundBrackets],
    support: [ampersand, roundBrackets, squareBrackets, curlyBrackets, hash, asterisk],
    filler: [fullStop, asterisk, dash],
  },
];

// scheme-mode: semantic — each mark takes a shuffled foreground and a second one for its dot
export const punctuationParade: PatternGenerator = {
  name: 'punctuation-parade',
  displayName: 'Punctuation Parade',
  description:
    'Oversized commas, quotation marks, question and exclamation marks, ampersands and brackets tossed about in chunky two-tone shapes for writing, editorial and quote backgrounds',
  paramDefs,
  generate(ctx: Ctx, options: PatternOptions) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const markSize = getParam(options, paramDefs, 'markSize');
    const weight = getParam(options, paramDefs, 'weight');
    const mix = MIXES[getParam(options, paramDefs, 'mix')];
    const granularity = getParam(options, paramDefs, 'granularity');

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.205, jitter: 0.15, fill: 0.95 },
        { radius: 0.115, jitter: 0.18, fill: 1 },
        { radius: 0.036, jitter: 0.25, fill: 0.32 },
      ],
    });
    // Marks reach the edge of their own circle, so growing past it would make them touch.
    const scale = Math.min(1, 0.92 * markSize) + Math.max(0, 0.92 * markSize - 1) * 0.5;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const item of items) {
      const { rand: own } = item;
      const set = [mix.hero, mix.support, mix.filler][item.tier];
      const mark = set[Math.floor(own() * set.length)];
      const first = Math.floor(own() * fgColors.length);
      const main = fgColors[first];
      const others = [...fgColors.slice(first + 1), ...fgColors.slice(0, first)];
      const accent = others.length === 0 ? main : contrastingColor(bg, others, 1.5);
      ctx.save();
      ctx.translate(item.x, item.y);
      ctx.rotate((own() - 0.5) * (item.tier === 0 ? 0.8 : 1.3));
      ctx.scale(item.r * scale, item.r * scale);
      mark(ctx, weight, { main, accent });
      ctx.restore();
    }
  },
};
