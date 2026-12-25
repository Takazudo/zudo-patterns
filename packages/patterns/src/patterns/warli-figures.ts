import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'figureRows',
    label: 'Figure Rows',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'figureCols',
    label: 'Figures Per Row',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'limbSpread',
    label: 'Limb Spread',
    min: 0.2,
    max: 1.4,
    step: 0.05,
    defaultValue: 0.7,
  },
  granularityParam(),
];

/**
 * Warli Figures — Maharashtra tribal art: rows of triangle-bodied stick
 * figures (two opposed triangles + round head) with outstretched arms and
 * legs, alternating posture per cell as in a Warli dancing-circle frieze.
 */
// scheme-mode: semantic — figure colors from fg pool
export const warliFigures: PatternGenerator = {
  name: 'warli-figures',
  displayName: 'Warli Figures',
  description: 'Rows of triangle-bodied stick figures with outstretched limbs',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const figureRows = getParam(options, paramDefs, 'figureRows');
    const figureCols = getParam(options, paramDefs, 'figureCols');
    const limbSpread = getParam(options, paramDefs, 'limbSpread');
    const granularity = getParam(options, paramDefs, 'granularity');

    const rows = Math.max(1, Math.round(figureRows / granularity));
    const cols = Math.max(1, Math.round(figureCols / granularity));
    const cw = width / cols;
    const ch = height / rows;
    const s = Math.min(cw, ch) * 0.42;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1, s * 0.1);

    for (let r = -1; r <= rows; r++) {
      for (let c = -1; c <= cols; c++) {
        const cx = c * cw + cw / 2;
        const cy = r * ch + ch / 2;
        const up = rand() > 0.5;
        if (cx < -cw || cx > width + cw || cy < -ch || cy > height + ch) continue;

        const color = fgColors[((r + c) % fgColors.length + fgColors.length) % fgColors.length];
        ctx.strokeStyle = color;
        ctx.fillStyle = color;

        const dir = up ? -1 : 1;
        const headR = s * 0.18;
        const bodyTop = cy - s * 0.45;
        const bodyBot = cy + s * 0.05;
        const waist = cy - s * 0.2;

        // Two opposed triangles forming the hourglass body.
        ctx.beginPath();
        ctx.moveTo(cx - s * 0.3, bodyTop);
        ctx.lineTo(cx + s * 0.3, bodyTop);
        ctx.lineTo(cx, waist);
        ctx.closePath();
        ctx.moveTo(cx - s * 0.3, bodyBot);
        ctx.lineTo(cx + s * 0.3, bodyBot);
        ctx.lineTo(cx, waist);
        ctx.closePath();
        ctx.stroke();

        // Head
        ctx.beginPath();
        ctx.arc(cx, bodyTop - headR * 1.1, headR, 0, Math.PI * 2);
        ctx.stroke();

        // Arms
        const armY = waist - s * 0.12;
        ctx.beginPath();
        ctx.moveTo(cx, waist);
        ctx.lineTo(cx - s * limbSpread, armY + dir * s * 0.2);
        ctx.moveTo(cx, waist);
        ctx.lineTo(cx + s * limbSpread, armY + dir * s * 0.2);
        ctx.stroke();

        // Legs
        ctx.beginPath();
        ctx.moveTo(cx, bodyBot);
        ctx.lineTo(cx - s * limbSpread * 0.7, bodyBot + s * 0.45);
        ctx.moveTo(cx, bodyBot);
        ctx.lineTo(cx + s * limbSpread * 0.7, bodyBot + s * 0.45);
        ctx.stroke();
      }
    }
  },
};
