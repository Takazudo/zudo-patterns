import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'rows',
    label: 'Rows',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'cols',
    label: 'Columns',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'fishLength',
    label: 'Fish Length',
    min: 0.4,
    max: 1.1,
    step: 0.05,
    defaultValue: 0.8,
  },
  {
    type: 'slider',
    key: 'hatchLines',
    label: 'Body Hatch Lines',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

/**
 * Madhubani Fish — Mithila folk motif: rows of stylized fish (an auspicious
 * symbol) drawn as a pointed-oval body with a forked tail, an eye dot, and
 * cross-hatch line-fill, alternating swim direction per column.
 */
// scheme-mode: semantic — fish body / hatch colors from fg pool
export const madhubaniFish: PatternGenerator = {
  name: 'madhubani-fish',
  displayName: 'Madhubani Fish',
  description: 'Rows of stylized fish with forked tails and hatched bodies',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const rowsP = getParam(options, paramDefs, 'rows');
    const colsP = getParam(options, paramDefs, 'cols');
    const fishLength = getParam(options, paramDefs, 'fishLength');
    const hatchLines = getParam(options, paramDefs, 'hatchLines');
    const granularity = getParam(options, paramDefs, 'granularity');

    const rows = Math.max(1, Math.round(rowsP / granularity));
    const cols = Math.max(1, Math.round(colsP / granularity));
    const cw = width / cols;
    const ch = height / rows;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    for (let r = -1; r <= rows; r++) {
      for (let c = -1; c <= cols; c++) {
        const cx = c * cw + cw / 2;
        const cy = r * ch + ch / 2;
        const facing = (r + c) % 2 === 0 ? 1 : -1;
        const wobble = (rand() - 0.5) * ch * 0.2;
        if (cx < -cw || cx > width + cw || cy < -ch || cy > height + ch) continue;

        const bodyColor = fgColors[((r * 2 + c) % fgColors.length + fgColors.length) % fgColors.length];
        const hatchColor = fgColors[((r * 2 + c + 1) % fgColors.length + fgColors.length) % fgColors.length];

        const L = cw * 0.5 * fishLength;
        const H = ch * 0.32 * fishLength;
        ctx.save();
        ctx.translate(cx, cy + wobble);
        ctx.scale(facing, 1);

        // Body: pointed oval (two opposing quadratics).
        ctx.beginPath();
        ctx.moveTo(-L, 0);
        ctx.quadraticCurveTo(0, -H, L, 0);
        ctx.quadraticCurveTo(0, H, -L, 0);
        ctx.closePath();
        ctx.fillStyle = withAlpha(bodyColor, 0.85);
        ctx.fill();
        ctx.strokeStyle = hatchColor;
        ctx.lineWidth = Math.max(0.8, H * 0.12);
        ctx.stroke();

        // Forked tail
        ctx.beginPath();
        ctx.moveTo(-L, 0);
        ctx.lineTo(-L - H * 1.1, -H * 0.8);
        ctx.moveTo(-L, 0);
        ctx.lineTo(-L - H * 1.1, H * 0.8);
        ctx.stroke();

        // Hatch fill (clipped to body)
        ctx.save();
        ctx.clip();
        ctx.lineWidth = Math.max(0.5, H * 0.08);
        const n = Math.max(2, Math.round(hatchLines));
        for (let i = 1; i < n; i++) {
          const x = -L + (2 * L * i) / n;
          ctx.beginPath();
          ctx.moveTo(x, -H);
          ctx.lineTo(x, H);
          ctx.stroke();
        }
        ctx.restore();

        // Eye
        ctx.fillStyle = hatchColor;
        ctx.beginPath();
        ctx.arc(L * 0.55, -H * 0.15, Math.max(1, H * 0.16), 0, Math.PI * 2);
        ctx.fill();

        ctx.restore();
      }
    }
  },
};
