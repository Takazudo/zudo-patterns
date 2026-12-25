import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Granularity control (B-type): scales plank count about the canvas center.
  {
    key: 'granularity',
    label: 'Granularity',
    type: 'slider',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
  // Horizon position (fraction of height): the far end of the deck.
  {
    key: 'horizon',
    label: 'Horizon',
    type: 'slider',
    min: 0.05,
    max: 0.7,
    step: 0.01,
    defaultValue: 0.26,
  },
  // Number of cross planks running across the deck, receding into distance.
  {
    key: 'plankCount',
    label: 'Planks',
    type: 'slider',
    min: 6,
    max: 48,
    step: 1,
    defaultValue: 22,
  },
  // Foreshorten strength — near planks tall, far planks compressed.
  {
    key: 'foreshorten',
    label: 'Foreshorten',
    type: 'slider',
    min: 1,
    max: 6,
    step: 0.1,
    defaultValue: 3.2,
  },
  // Gap between planks (board seam) as a fraction of plank height.
  {
    key: 'seam',
    label: 'Plank Seam',
    type: 'slider',
    min: 0,
    max: 0.3,
    step: 0.02,
    defaultValue: 0.1,
    advanced: true,
  },
  // Grain wobble strength — per-plank brightness jitter to read as wood grain.
  {
    key: 'grain',
    label: 'Grain',
    type: 'slider',
    min: 0,
    max: 0.3,
    step: 0.02,
    defaultValue: 0.12,
    advanced: true,
  },
];

/**
 * Tilted Deck — a plank deck/walkway tilted into the distance: rows of wide
 * boards run across the deck and recede toward a horizon, the deck narrowing
 * as it goes back (one-point perspective trapezoid). Near planks are tall and
 * wide, far planks compress into a thin band at the horizon. Per-plank grain
 * jitter + depth shading sell the wood. Drawn far-to-near.
 */
// scheme-mode: semantic — bg sky + plank colors from fg pool, depth+grain shaded
export const tiltedDeck: PatternGenerator = {
  name: 'tilted-deck',
  displayName: 'Tilted Deck',
  description: 'A plank deck tilted and receding into the distance',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const horizonFrac = getParam(options, paramDefs, 'horizon');
    const basePlanks = Math.max(2, Math.round(getParam(options, paramDefs, 'plankCount')));
    const foreshorten = getParam(options, paramDefs, 'foreshorten');
    const seam = getParam(options, paramDefs, 'seam');
    const grain = getParam(options, paramDefs, 'grain');

    // Granularity scales the plank count; deck is centered on canvas mid-X so it
    // grows symmetrically about center.
    const plankCount = Math.max(2, Math.round(basePlanks * granularity));

    const horizonY = height * horizonFrac;
    const floorDepth = height - horizonY;
    const centerX = width / 2;

    // Two plank tones alternate for board variation.
    const tone0 = fgColors[0 % fgColors.length];
    const tone1 = fgColors[1 % fgColors.length];

    // Pre-roll per-plank grain jitter (deterministic) — unconditional rand().
    const grainJitter: number[] = [];
    for (let i = 0; i < plankCount; i++) {
      grainJitter.push((rand() * 2 - 1) * grain);
    }

    const rowY = (i: number): number => {
      const t = i / plankCount;
      return horizonY + Math.pow(t, foreshorten) * floorDepth;
    };

    // Deck half-width as a function of depth (0 far .. 1 near).
    const halfWidthAt = (depth: number): number => (width / 2) * (0.12 + 0.88 * depth);

    // Far horizon edge of the deck.
    ctx.fillStyle = darken(tone0, 0.4);
    ctx.fillRect(0, Math.max(0, horizonY - 1), width, 2);

    // Draw far-to-near.
    for (let p = 0; p < plankCount; p++) {
      const yTop = rowY(p);
      const yBot = rowY(p + 1);
      const rowH = yBot - yTop;
      if (rowH <= 0) continue;

      const depthTop = (yTop - horizonY) / floorDepth;
      const depthBot = (yBot - horizonY) / floorDepth;
      const hwTop = halfWidthAt(depthTop);
      const hwBot = halfWidthAt(depthBot);

      const seamPx = rowH * seam;
      const yT = yTop + seamPx / 2;
      const yB = yBot - seamPx / 2;

      const base = p % 2 === 0 ? tone0 : tone1;
      // Depth lightening + grain jitter folded into one brightness offset.
      const light = depthBot * 0.28 + grainJitter[p];
      ctx.fillStyle = light >= 0 ? lighten(base, Math.min(0.6, light)) : darken(base, Math.min(0.6, -light));

      ctx.beginPath();
      ctx.moveTo(centerX - hwTop, yT);
      ctx.lineTo(centerX + hwTop, yT);
      ctx.lineTo(centerX + hwBot, yB);
      ctx.lineTo(centerX - hwBot, yB);
      ctx.closePath();
      ctx.fill();
    }

    // Side rails to frame the tilted deck — two long converging edges.
    ctx.strokeStyle = darken(tone1, 0.45);
    ctx.lineWidth = Math.max(1, width / 200);
    const nearHW = halfWidthAt(1);
    const farHW = halfWidthAt(0);
    ctx.beginPath();
    ctx.moveTo(centerX - nearHW, height);
    ctx.lineTo(centerX - farHW, horizonY);
    ctx.moveTo(centerX + nearHW, height);
    ctx.lineTo(centerX + farHW, horizonY);
    ctx.stroke();
  },
};
