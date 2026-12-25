import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Terrace count is the granularity control (B-type): more steps = finer contours.
  {
    key: 'terraceCount',
    label: 'Terrace Count',
    type: 'slider',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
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
  // Per-terrace downward drop offset, fraction of canvas height (the step rise).
  {
    key: 'dropOffset',
    label: 'Drop Offset',
    type: 'slider',
    min: 0.03,
    max: 0.14,
    step: 0.005,
    defaultValue: 0.075,
  },
  // Per-terrace darkening step (lower terrace = darker).
  {
    key: 'depthDarken',
    label: 'Depth Darken',
    type: 'slider',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.15,
  },
  // Contour wobble amplitude — the meandering rice-paddy edge.
  {
    key: 'contourWobble',
    label: 'Contour Wobble',
    type: 'slider',
    min: 0.01,
    max: 0.12,
    step: 0.005,
    defaultValue: 0.05,
  },
];

/**
 * Terrace Steps — stepped terrace contours like flooded rice-paddy terraces.
 *
 * Stacked irregular contour bands step downward, each lower terrace dropped and
 * darkened with a thin shadow seam, evoking the cut-paper-relief look of a
 * terraced hillside. Drawn back (highest, darkest) to front (lowest, brightest).
 */
// scheme-mode: semantic — bg + per-depth terrace contour colors (darkened) from fg pool
export const terraceSteps: PatternGenerator = {
  name: 'terrace-steps',
  displayName: 'Terrace Steps',
  description: 'Stepped terrace contours like rice-paddy terraces, each lower band dropped and darkened with a shadow seam for stacked-relief depth',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const terraceCount = Math.max(2, Math.round(getParam(options, paramDefs, 'terraceCount') * granularity));
    const dropOffset = getParam(options, paramDefs, 'dropOffset') * height;
    const depthDarken = getParam(options, paramDefs, 'depthDarken');
    const contourWobble = getParam(options, paramDefs, 'contourWobble') * height;

    const shadowGap = Math.max(1, height * 0.011);

    type Terrace = { color: string; phase: number; freq: number; amp: number; baseY: number };
    const terraces: Terrace[] = [];
    for (let i = 0; i < terraceCount; i++) {
      const color = fgColors[i % fgColors.length];
      const phase = rand() * Math.PI * 2;
      const freq = 1.5 + rand() * 2.5;
      const amp = contourWobble * (0.5 + rand());
      const baseY = -height * 0.05 + i * dropOffset;
      terraces.push({ color, phase, freq, amp, baseY });
    }

    // Draw back (i=0, highest terrace, darkest) to front (i=last, lowest, brightest).
    for (let i = 0; i < terraceCount; i++) {
      const t = terraces[i];
      const depthFactor = (terraceCount - 1 - i) / Math.max(1, terraceCount - 1);

      const seamColor = darken(t.color, Math.min(0.85, depthDarken + depthFactor * depthDarken + 0.24));
      ctx.fillStyle = seamColor;
      drawTerrace(ctx, width, height, t, -shadowGap);

      ctx.fillStyle = darken(t.color, depthFactor * depthDarken);
      drawTerrace(ctx, width, height, t, 0);
    }
  },
};

function drawTerrace(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  t: { phase: number; freq: number; amp: number; baseY: number },
  yShift: number,
): void {
  const steps = Math.max(16, Math.ceil(width / 4));
  ctx.beginPath();
  ctx.moveTo(0, height);
  for (let s = 0; s <= steps; s++) {
    const x = (s / steps) * width;
    const ph = (x / width) * Math.PI * 2 * t.freq + t.phase;
    const y = t.baseY + yShift + Math.sin(ph) * t.amp + Math.sin(ph * 0.37 + t.phase) * t.amp * 0.5;
    ctx.lineTo(x, y);
  }
  ctx.lineTo(width, height);
  ctx.closePath();
  ctx.fill();
}
