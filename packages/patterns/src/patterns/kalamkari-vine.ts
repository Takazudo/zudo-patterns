import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'vineRows',
    label: 'Vine Rows',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'waveAmp',
    label: 'Wave Amplitude',
    min: 0.1,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.45,
  },
  {
    type: 'slider',
    key: 'leafEvery',
    label: 'Leaf Spacing',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.16,
  },
  {
    type: 'slider',
    key: 'leafSize',
    label: 'Leaf Size',
    min: 0.2,
    max: 1.2,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

/**
 * Kalamkari Vine — Andhra block-print: undulating horizontal vines with
 * teardrop leaves budding alternately along the curve. Hand-drawn organic
 * meander of pen-and-dye Kalamkari botanical borders.
 */
// scheme-mode: semantic — vine + leaf colors from fg pool
export const kalamkariVine: PatternGenerator = {
  name: 'kalamkari-vine',
  displayName: 'Kalamkari Vine',
  description: 'Undulating vines with alternating teardrop leaves along the curve',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const vineRows = getParam(options, paramDefs, 'vineRows');
    const waveAmp = getParam(options, paramDefs, 'waveAmp');
    const leafEvery = getParam(options, paramDefs, 'leafEvery');
    const leafSize = getParam(options, paramDefs, 'leafSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const rowCount = Math.max(1, Math.round(vineRows / granularity));
    const rowH = height / rowCount;
    const amp = rowH * waveAmp;
    const step = width * leafEvery;
    const period = rowH * 2.2;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let r = -1; r <= rowCount; r++) {
      const baseY = r * rowH + rowH / 2;
      const phase = rand() * Math.PI * 2;
      const vineColor = fgColors[(r + fgColors.length) % fgColors.length];
      const leafColor = fgColors[(r + 1 + fgColors.length) % fgColors.length];

      // Vine stroke
      ctx.strokeStyle = vineColor;
      ctx.lineWidth = Math.max(1, rowH * 0.06);
      ctx.beginPath();
      for (let x = -step; x <= width + step; x += 4) {
        const y = baseY + Math.sin((x / period) * Math.PI * 2 + phase) * amp;
        if (x === -step) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Leaves along the vine
      let side = 1;
      for (let x = 0; x <= width + step; x += step) {
        const y = baseY + Math.sin((x / period) * Math.PI * 2 + phase) * amp;
        const slope = Math.cos((x / period) * Math.PI * 2 + phase);
        const ang = Math.atan2(slope * amp * (Math.PI * 2 / period), 1) + (side > 0 ? -Math.PI / 2 : Math.PI / 2);
        const ls = rowH * 0.4 * leafSize;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(ang);
        ctx.fillStyle = withAlpha(leafColor, 0.9);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(ls * 0.6, -ls * 0.5, 0, -ls);
        ctx.quadraticCurveTo(-ls * 0.6, -ls * 0.5, 0, 0);
        ctx.fill();
        ctx.strokeStyle = vineColor;
        ctx.lineWidth = Math.max(0.5, ls * 0.06);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(0, -ls);
        ctx.stroke();
        ctx.restore();
        side = -side;
      }
    }
  },
};
