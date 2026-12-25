import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'glyphCount',
    label: 'Glyph Count',
    type: 'slider',
    min: 2,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    key: 'bandCount',
    label: 'Band Count',
    type: 'slider',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

// scheme-mode: semantic
export const chromosomeSpread: PatternGenerator = {
  name: 'chromosome-spread',
  displayName: 'Chromosome Spread',
  description: 'A karyotype spread of banded chromosomes scattered at random tilts, each X-shaped body striped with light and dark G-bands as on a cytogenetics plate.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const glyphCount = Math.max(2, Math.round(getParam(options, paramDefs, 'glyphCount') / granularity));
    const bandCount = Math.max(3, Math.round(getParam(options, paramDefs, 'bandCount')));

    const minDim = Math.min(width, height);
    const armLen = (minDim / Math.sqrt(glyphCount)) * 0.32;
    const armW = armLen * 0.22;

    for (let i = 0; i < glyphCount; i++) {
      const cx = rand() * width;
      const cy = rand() * height;
      const rotation = rand() * Math.PI;
      const colorIdx = Math.floor(rand() * fgColors.length);
      const color = fgColors[colorIdx % fgColors.length];
      const darkBand = darken(color, 0.35);
      const lightBand = lighten(color, 0.25);

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rotation);

      // Draw two arms of the X chromosome (one arm = two elongated ovals crossing at center)
      // Arm 1: vertical (along Y)
      // Arm 2: diagonal at ~30 degrees from vertical to form X shape
      const arms = [0, Math.PI / 2]; // draw two perpendicular bars = + shape rotated

      for (const armAngle of arms) {
        ctx.save();
        ctx.rotate(armAngle);

        // Draw the chromatid bar (tall rectangle with rounded ends)
        const barH = armLen * 2;
        const barW = armW;
        const rnd = barW * 0.45;

        // Create clipping path for this arm
        ctx.save();
        ctx.beginPath();
        roundedRect(ctx, -barW / 2, -barH / 2, barW, barH, rnd);
        ctx.clip();

        // Fill base color
        ctx.fillStyle = color;
        ctx.fillRect(-barW / 2, -barH / 2, barW, barH);

        // Draw G-bands (alternating dark/light horizontal stripes)
        for (let b = 0; b < bandCount; b++) {
          const bandFrac = b / bandCount;
          const bandY = -barH / 2 + bandFrac * barH;
          const bandH2 = barH / bandCount;
          const isDark = b % 2 === 0;
          ctx.fillStyle = isDark ? darkBand : lightBand;
          ctx.globalAlpha = 0.65;
          ctx.fillRect(-barW / 2, bandY, barW, bandH2);
        }
        ctx.globalAlpha = 1;

        ctx.restore(); // remove clip

        // Draw the outline
        ctx.strokeStyle = darkBand;
        ctx.lineWidth = Math.max(0.3, barW * 0.06);
        ctx.beginPath();
        roundedRect(ctx, -barW / 2, -barH / 2, barW, barH, rnd);
        ctx.stroke();

        ctx.restore();
      }

      // Draw centromere pinch at the center
      ctx.fillStyle = darkBand;
      ctx.beginPath();
      ctx.ellipse(0, 0, armW * 0.4, armW * 0.4, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }
  },
};

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  r = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}
