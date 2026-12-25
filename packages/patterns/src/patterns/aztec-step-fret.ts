import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    // Granularity backing slider (pgen#2112). The locked pgen#2095 row names paramKey
    // `unit`, but this pattern has NO `unit` slider — `unit` is a derived px
    // value (baseUnit = max(w,h)/fretSize/4). The actual zoom-bearing slider is
    // `fretSize`, so the granularity control relabels `fretSize` (A-type fold).
    key: 'fretSize',
    label: 'Fret Size (Granularity)',
    type: 'slider',
    min: 6,
    max: 30,
    step: 1,
    defaultValue: 12,
  },
  {
    key: 'steps',
    label: 'Spiral Steps',
    type: 'slider',
    min: 2,
    max: 5,
    step: 1,
    defaultValue: 3,
    // 'steps' key has no structural substring, but it is a spiral-step COUNT
    // that rebuilds the fret geometry per value → structural (pgen#2185/pgen#2189).
    modulationProfile: 'structural',
  },
  {
    // Spiral arm stroke thickness as a fraction of the step unit.
    // hardcoded-const: was u * 0.7; default keeps today's look.
    key: 'armThickness',
    label: 'Arm Thickness',
    type: 'slider',
    min: 0.3,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.7,
    advanced: true,
  },
];

/**
 * Aztec step-fret (xicalcoliuhqui) — interlocking STEPPED SPIRALS. Each motif
 * is a staircase that turns inward into a hooked spiral, drawn as filled
 * stepped blocks rather than a single continuous meander line, so it reads as
 * stacked stairs/spirals (distinct from the continuous Greek-key meander).
 * Bands alternate orientation (up vs. down) row to row.
 */
// scheme-mode: semantic — banded ground + stepped-spiral motifs from fg pool
export const aztecStepFret: PatternGenerator = {
  name: 'aztec-step-fret',
  displayName: 'Aztec Step Fret',
  description: 'Angular ribbons that climb in little staircase steps and curl into squared-off spirals, locking together in alternating directions like ancient Mesoamerican stonework.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const baseUnit = Math.max(width, height) / getParam(options, paramDefs, 'fretSize') / 4;
    const u = Math.max(2, baseUnit); // single step unit in px (granularity = fretSize)
    const steps = Math.round(getParam(options, paramDefs, 'steps'));
    const armThickness = getParam(options, paramDefs, 'armThickness');

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];

    // motif occupies a square block of side = (steps*2+1) units
    const block = u * (steps * 2 + 1);
    const cols = Math.ceil(width / block) + 3;
    const rows = Math.ceil(height / block) + 3;
    const { ox, oy } = centeredGridOrigin(width, height, block);

    // Draw one stepped-spiral into the block at (bx,by). `flip` mirrors vertically
    // for alternating-orientation bands. Filled stepped blocks -> stairs+hook.
    const drawFret = (bx: number, by: number, color: string, flip: boolean): void => {
      ctx.save();
      ctx.translate(bx, by + (flip ? block : 0));
      if (flip) ctx.scale(1, -1);
      ctx.fillStyle = color;
      const t = Math.max(1, u * armThickness); // stroke thickness of the spiral arm

      // ascending staircase along the bottom: stacked step blocks
      for (let s = 0; s < steps; s++) {
        const x = s * 2 * u;
        const y = block - (s + 1) * 2 * u;
        // horizontal tread + vertical riser forming each stair
        ctx.fillRect(x, block - 2 * u - s * 2 * u, 2 * u + t, t);
        ctx.fillRect(x, y, t, 2 * u);
      }
      // the inward hook (spiral terminus) at top of the staircase
      const hx = steps * 2 * u;
      const hy = block - steps * 2 * u;
      ctx.fillRect(hx, hy, u + t, t);
      ctx.fillRect(hx + u, hy, t, u + t);
      ctx.fillRect(hx, hy + u, u + t, t);
      ctx.restore();
    };

    for (let r = -1; r < rows - 1; r++) {
      const flip = ((r % 2) + 2) % 2 === 1;
      const bandColor = pick(r + 1);
      // banded background stripe behind this row for contrast
      ctx.fillStyle = pick(r);
      ctx.fillRect(0, r * block + oy, width, block);
      for (let c = -1; c < cols - 1; c++) {
        // consume a rand() per cell for subtle color rotation (deterministic).
        // bandColor is the row's background stripe (pick(r)); offset the motif
        // index so it never lands on that same stripe color.
        const cShift = Math.floor(rand() * Math.max(1, fgColors.length - 1)) + 1;
        const motifColor = pick(r + c + 1 + cShift);
        drawFret(c * block + ox, r * block + oy, motifColor, flip);
        void bandColor;
      }
    }
  },
};
