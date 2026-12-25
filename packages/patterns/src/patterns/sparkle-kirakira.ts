import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Density of sparkle marks per unit area at granularity 1.
  { type: 'slider', key: 'density', label: 'Sparkle Density', min: 6, max: 40, step: 1, defaultValue: 18 },
  // Base sparkle radius in px.
  { type: 'slider', key: 'starSize', label: 'Sparkle Size', min: 6, max: 28, step: 1, defaultValue: 14 },
  // How many sharp points each four-point twinkle has variance toward (kira accent count).
  { type: 'slider', key: 'spikeSharpness', label: 'Spike Sharpness', min: 0.1, max: 0.45, step: 0.01, defaultValue: 0.22 },
  colorOffsetParam(),
  // Count-based pattern: granularity multiplies the sparkle count by g².
  granularityParam({ label: 'Sparkle Density (Granularity)' }),
];

/**
 * Sparkle Kirakira (キラキラ) — a loose scatter of four-point twinkle "kira"
 * emanata: a long sharp star plus a small companion glint, with the marks
 * thinning toward the middle so a photo or headline can sit in the open space.
 * Drawn small-behind / large-in-front so big sparkles stay legible.
 */
// scheme-mode: semantic — bg + fg-colored twinkle marks
export const sparkleKirakira: PatternGenerator = {
  name: 'sparkle-kirakira',
  displayName: 'Sparkle Kirakira',
  description: 'Scattered four-point twinkle sparkles (kira-kira) framing open space',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const density = getParam(options, paramDefs, 'density');
    const starSize = getParam(options, paramDefs, 'starSize');
    const sharpness = getParam(options, paramDefs, 'spikeSharpness');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    // Count scales with area and granularity² (count-based convention).
    const base = (density * (width + 4) * (height + 4)) / (minDim * minDim);
    const count = Math.max(4, Math.floor(base * granularity * granularity));
    const size = starSize / granularity;

    const cx = width / 2;
    const cy = height / 2;
    const maxDist = Math.sqrt(cx * cx + cy * cy);

    type Spark = { x: number; y: number; r: number; rot: number; color: string };
    const sparks: Spark[] = [];
    for (let i = 0; i < count; i++) {
      const x = rand() * (width + 4) - 2;
      const y = rand() * (height + 4) - 2;
      const v = rand();
      const rot = rand() * Math.PI;
      const colorPick = Math.floor(rand() * fgColors.length);
      // Center-thinning bias: marks near the middle are smaller so open space reads.
      const dist = Math.hypot(x - cx, y - cy) / maxDist;
      const centerFade = 0.35 + 0.65 * dist;
      const r = size * (0.45 + v * 0.9) * centerFade;
      const color = fgColors[(colorPick + colorOffset) % fgColors.length];
      sparks.push({ x, y, r, rot, color });
    }

    // Painter's order: small behind, large in front.
    sparks.sort((a, b) => a.r - b.r);

    const drawTwinkle = (x: number, y: number, r: number, rot: number) => {
      const waist = r * sharpness;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rot);
      ctx.beginPath();
      for (let k = 0; k < 4; k++) {
        const a = (k * Math.PI) / 2;
        const tipX = Math.cos(a) * r;
        const tipY = Math.sin(a) * r;
        const midA = a + Math.PI / 4;
        const waistX = Math.cos(midA) * waist;
        const waistY = Math.sin(midA) * waist;
        if (k === 0) ctx.moveTo(tipX, tipY);
        else ctx.lineTo(tipX, tipY);
        ctx.lineTo(waistX, waistY);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };

    for (const s of sparks) {
      if (s.r <= 0.4) continue;
      ctx.fillStyle = s.color;
      drawTwinkle(s.x, s.y, s.r, s.rot);
      // Small companion glint offset from the main star.
      const gx = s.x + Math.cos(s.rot + 1.2) * s.r * 1.1;
      const gy = s.y + Math.sin(s.rot + 1.2) * s.r * 1.1;
      drawTwinkle(gx, gy, s.r * 0.32, s.rot + 0.6);
    }
  },
};
