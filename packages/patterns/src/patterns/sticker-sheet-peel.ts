import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { darken, getParam, getStaticParamKeys, lighten, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, tossLayout } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stickerSize', label: 'Sticker Size', min: 0.5, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'borderWidth', label: 'Border Width', min: 0.3, max: 2, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'peelAmount', label: 'Peel Amount', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;

interface Inks {
  main: string;
  second: string;
  detail: string;
}
interface Sticker {
  /** Adds the die-cut outline to the current path. It fits a circle of radius 0.85. */
  outline(ctx: CanvasRenderingContext2D): void;
  /** Details on top of the outline, which is already filled with `main`. */
  art(ctx: CanvasRenderingContext2D, inks: Inks): void;
}

function disc(ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
}

function fillWith(ctx: CanvasRenderingContext2D, color: string, trace: () => void) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace();
  ctx.fill();
}

function strokeWith(ctx: CanvasRenderingContext2D, color: string, width: number, trace: () => void) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace();
  ctx.stroke();
}

function polar(ctx: CanvasRenderingContext2D, count: number, radius: (i: number) => number) {
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * TAU - Math.PI / 2;
    const x = Math.cos(angle) * radius(i);
    const y = Math.sin(angle) * radius(i);
    if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  }
  ctx.closePath();
}

function heart(ctx: CanvasRenderingContext2D, s: number) {
  ctx.moveTo(0, 0.78 * s);
  ctx.bezierCurveTo(-1.15 * s, 0.05 * s, -0.85 * s, -0.8 * s, -0.4 * s, -0.7 * s);
  ctx.bezierCurveTo(-0.18 * s, -0.68 * s, -0.05 * s, -0.5 * s, 0, -0.34 * s);
  ctx.bezierCurveTo(0.05 * s, -0.5 * s, 0.18 * s, -0.68 * s, 0.4 * s, -0.7 * s);
  ctx.bezierCurveTo(0.85 * s, -0.8 * s, 1.15 * s, 0.05 * s, 0, 0.78 * s);
  ctx.closePath();
}

function face(ctx: CanvasRenderingContext2D, color: string, y: number, s: number) {
  fillWith(ctx, color, () => {
    disc(ctx, -0.22 * s, y, 0.06 * s, 0.09 * s);
    disc(ctx, 0.22 * s, y, 0.06 * s, 0.09 * s);
  });
  strokeWith(ctx, color, 0.055 * s, () => ctx.arc(0, y + 0.06 * s, 0.17 * s, 0.25, Math.PI - 0.25));
}

const STICKERS: readonly Sticker[] = [
  {
    // Star
    outline: (ctx) => polar(ctx, 10, (i) => (i % 2 ? 0.44 : 0.88)),
    art: (ctx, inks) => face(ctx, inks.detail, -0.02, 1),
  },
  {
    // Heart
    outline: (ctx) => heart(ctx, 1),
    art: (ctx, inks) => {
      strokeWith(ctx, inks.detail, 0.1, () => ctx.arc(-0.36, -0.26, 0.26, Math.PI * 1.02, Math.PI * 1.5));
    },
  },
  {
    // Daisy
    outline: (ctx) => {
      for (let i = 0; i < 8; i++) {
        const angle = (i / 8) * TAU;
        disc(ctx, Math.cos(angle) * 0.52, Math.sin(angle) * 0.52, 0.34, 0.215, angle);
      }
      disc(ctx, 0, 0, 0.4);
    },
    art: (ctx, inks) => {
      fillWith(ctx, inks.detail, () => disc(ctx, 0, 0, 0.27));
      face(ctx, inks.main, -0.05, 0.62);
    },
  },
  {
    // Cloud
    outline: (ctx) => {
      disc(ctx, -0.46, 0.14, 0.36);
      disc(ctx, 0.48, 0.16, 0.34);
      disc(ctx, -0.12, -0.18, 0.44);
      disc(ctx, 0.28, -0.08, 0.36);
      ctx.rect(-0.46, 0, 0.94, 0.5);
    },
    art: (ctx, inks) => face(ctx, inks.detail, 0.08, 1),
  },
  {
    // Lightning bolt
    outline: (ctx) => {
      ctx.moveTo(0.18, -0.9);
      for (const [x, y] of [[-0.48, 0.12], [-0.06, 0.12], [-0.24, 0.9], [0.5, -0.2], [0.08, -0.2], [0.42, -0.9]]) ctx.lineTo(x, y);
      ctx.closePath();
    },
    art: (ctx, inks) => {
      strokeWith(ctx, inks.detail, 0.07, () => {
        ctx.moveTo(0.16, -0.72);
        ctx.lineTo(-0.24, -0.08);
      });
    },
  },
  {
    // Strawberry
    outline: (ctx) => {
      ctx.moveTo(0, 0.86);
      ctx.bezierCurveTo(-0.5, 0.7, -0.95, -0.1, -0.6, -0.45);
      ctx.bezierCurveTo(-0.4, -0.66, -0.15, -0.56, 0, -0.52);
      ctx.bezierCurveTo(0.15, -0.56, 0.4, -0.66, 0.6, -0.45);
      ctx.bezierCurveTo(0.95, -0.1, 0.5, 0.7, 0, 0.86);
      ctx.closePath();
      ctx.rect(-0.07, -0.85, 0.14, 0.4);
    },
    art: (ctx, inks) => {
      fillWith(ctx, inks.second, () => {
        ctx.moveTo(-0.62, -0.5);
        for (const [x, y] of [[-0.36, -0.22], [-0.22, -0.4], [0, -0.1], [0.22, -0.4], [0.36, -0.22], [0.62, -0.5], [0.07, -0.62], [0.07, -0.85], [-0.07, -0.85], [-0.07, -0.62]]) ctx.lineTo(x, y);
        ctx.closePath();
      });
      fillWith(ctx, inks.detail, () => {
        for (const [x, y] of [[-0.42, 0.02], [0.42, 0.02], [-0.2, 0.2], [0.2, 0.2], [0, 0.42], [-0.32, 0.42], [0.32, 0.42], [0, 0.66]]) disc(ctx, x, y, 0.035, 0.06);
      });
    },
  },
  {
    // Rainbow
    outline: (ctx) => {
      ctx.moveTo(-0.86, 0.5);
      ctx.arc(0, 0.38, 0.86, Math.PI, 0);
      ctx.lineTo(0.86, 0.5);
      ctx.lineTo(0.3, 0.5);
      ctx.lineTo(0.3, 0.38);
      ctx.arc(0, 0.38, 0.3, 0, Math.PI, true);
      ctx.lineTo(-0.3, 0.5);
      ctx.closePath();
    },
    art: (ctx, inks) => {
      for (const [radius, color] of [[0.68, inks.detail], [0.48, inks.second]] as const) {
        ctx.lineCap = 'butt';
        ctx.strokeStyle = color;
        ctx.lineWidth = 0.11;
        ctx.beginPath();
        ctx.moveTo(-radius, 0.5);
        ctx.arc(0, 0.38, radius, Math.PI, 0);
        ctx.lineTo(radius, 0.5);
        ctx.stroke();
      }
    },
  },
  {
    // Planet
    outline: (ctx) => {
      disc(ctx, 0, 0, 0.56);
      disc(ctx, 0, 0, 0.92, 0.25, -0.35);
    },
    art: (ctx, inks) => {
      fillWith(ctx, inks.detail, () => disc(ctx, 0, 0, 0.92, 0.25, -0.35));
      fillWith(ctx, inks.main, () => disc(ctx, 0, 0, 0.7, 0.14, -0.35));
      fillWith(ctx, inks.main, () => {
        ctx.arc(0, 0, 0.56, Math.PI - 0.35, TAU - 0.35);
        ctx.closePath();
      });
      fillWith(ctx, inks.second, () => {
        disc(ctx, -0.18, -0.3, 0.1);
        disc(ctx, 0.12, -0.38, 0.06);
      });
    },
  },
  {
    // Speech bubble
    outline: (ctx) => {
      disc(ctx, 0, -0.12, 0.84, 0.6);
      ctx.moveTo(-0.5, 0.2);
      ctx.lineTo(-0.56, 0.84);
      ctx.lineTo(0.02, 0.4);
      ctx.closePath();
    },
    art: (ctx, inks) => {
      fillWith(ctx, inks.detail, () => {
        for (const x of [-0.36, 0, 0.36]) disc(ctx, x, -0.12, 0.1);
      });
    },
  },
  {
    // Prize badge
    outline: (ctx) => polar(ctx, 48, (i) => 0.78 + 0.08 * Math.cos((i / 4) * TAU)),
    art: (ctx, inks) => {
      fillWith(ctx, inks.detail, () => disc(ctx, 0, 0, 0.56));
      fillWith(ctx, inks.main, () => polar(ctx, 10, (i) => (i % 2 ? 0.2 : 0.44)));
    },
  },
];

/** Small stickers between the big ones: dot, star, heart. */
const MINIS: readonly Sticker[] = [
  { outline: (ctx) => disc(ctx, 0, 0, 0.7), art: () => {} },
  { outline: STICKERS[0].outline, art: () => {} },
  { outline: STICKERS[1].outline, art: () => {} },
];

// scheme-mode: semantic — sticker art in all foregrounds, border and peeled back in tints of bg
export const stickerSheetPeel: PatternGenerator = {
  name: 'sticker-sheet-peel',
  displayName: 'Sticker Sheet Peel',
  description:
    'Die-cut vinyl stickers with a thick pale border: stars, hearts, daisies, clouds, planets and strawberries, some with a corner curling up over a soft shadow',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const stickerSize = getParam(options, paramDefs, 'stickerSize');
    const borderWidth = getParam(options, paramDefs, 'borderWidth');
    const peelAmount = getParam(options, paramDefs, 'peelAmount');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const border = lighten(bg, 0.92);
    const cutLine = darken(border, 0.72);
    const shadow = withAlpha('#000000', 0.22);
    const back = darken(border, 0.9);
    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.17 * stickerSize, jitter: 0.12 },
        { radius: 0.105 * stickerSize, jitter: 0.15 },
        { radius: 0.036 * stickerSize, jitter: 0.25, fill: 0.6 },
      ],
    });

    for (const { x, y, r, rotation, tier, rand: random } of items) {
      const pool = tier === 2 ? MINIS : STICKERS;
      const sticker = pool[Math.floor(random() * pool.length)];
      const start = Math.floor(random() * fgColors.length);
      const main = fgColors[start];
      const others = [1, 2, 3, 4].map((step) => fgColors[(start + step) % fgColors.length]);
      const inks: Inks = {
        main,
        detail: contrastingColor(main, [border, ...others, bg], 1.9),
        second: contrastingColor(main, [...others, border, bg], 1.5),
      };
      const tilt = (rotation / Math.PI - 1) * 0.42;
      const peels = random() < 0.62 && tier < 2;
      const corner = Math.floor(random() * 4) * (Math.PI / 2) + Math.PI / 4 + (random() - 0.5) * 0.7;
      const depth = 0.55 + random() * 0.45;
      const rim = borderWidth * (tier === 2 ? 0.17 : 0.115);

      const cutout = (fill: string, extra = 0) => {
        ctx.fillStyle = fill;
        ctx.strokeStyle = fill;
        ctx.lineJoin = 'round';
        ctx.lineWidth = 2 * rim + extra;
        ctx.beginPath();
        sticker.outline(ctx);
        ctx.fill();
        ctx.stroke();
      };
      const drawSticker = () => {
        ctx.save();
        ctx.rotate(-tilt);
        ctx.translate(0.03, 0.055);
        ctx.rotate(tilt);
        cutout(shadow);
        ctx.restore();
        cutout(cutLine, 0.028);
        cutout(border);
        ctx.fillStyle = main;
        ctx.beginPath();
        sticker.outline(ctx);
        ctx.fill();
        sticker.art(ctx, inks);
      };

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(tilt);
      ctx.scale(r * 0.98, r * 0.98);
      if (!peels || peelAmount <= 0) {
        drawSticker();
      } else {
        // Everything past the fold line is mirrored over it and shows the blank back.
        const fold = 0.82 + rim - peelAmount * depth * 0.8;
        ctx.save();
        ctx.rotate(corner);
        ctx.beginPath();
        ctx.rect(-3, -3, 3 + fold, 6);
        ctx.clip();
        ctx.save();
        ctx.rotate(-corner);
        drawSticker();
        ctx.restore();
        const mirrored = (offset: number, fill: string, extra = 0) => {
          ctx.save();
          ctx.translate(2 * fold - offset, offset * 0.4);
          ctx.scale(-1, 1);
          ctx.rotate(-corner);
          cutout(fill, extra);
          ctx.restore();
        };
        mirrored(0.07, shadow);
        mirrored(0, cutLine, 0.028);
        mirrored(0, back);
        ctx.restore();
      }
      ctx.restore();
    }
  },
};
