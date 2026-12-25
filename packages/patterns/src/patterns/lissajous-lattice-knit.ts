import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Lissajous frequencies: x = sin(a·t + δ), y = sin(b·t). a/b set the knot lobes.
  { type: 'slider', key: 'freqX', label: 'Frequency X', min: 1, max: 9, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'freqY', label: 'Frequency Y', min: 1, max: 9, step: 1, defaultValue: 4 },
  // Phase shift δ between the two axes (radians ×π).
  { type: 'slider', key: 'phase', label: 'Phase', min: 0, max: 2, step: 0.05, defaultValue: 0.5 },
  // Number of overlaid curves, each phase-drifted to knit a lattice.
  { type: 'slider', key: 'curveCount', label: 'Curves', min: 1, max: 7, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.6, max: 4, step: 0.1, defaultValue: 1.4 },
  // granularity (pgen#2095, B-type) scales the figure extent about the center.
  granularityParam({ label: 'Scale' }),
  colorOffsetParam(),
  { type: 'slider', key: 'baseOpacity', label: 'Base Opacity', min: 0.2, max: 1, step: 0.05, defaultValue: 0.55, advanced: true },
];

/**
 * Lissajous lattice knit — multiple Lissajous figures x=sin(a·t+δ), y=sin(b·t)
 * overlaid with incremental phase drift so their crossings knit a woven lattice.
 */
// scheme-mode: semantic — bg + lissajous curves from fg pool
export const lissajousLatticeKnit: PatternGenerator = {
  name: 'lissajous-lattice-knit',
  displayName: 'Lissajous Lattice Knit',
  description: 'Phase-drifted Lissajous figures woven into an interlaced lattice',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const freqX = getParam(options, paramDefs, 'freqX');
    const freqY = getParam(options, paramDefs, 'freqY');
    const phase = getParam(options, paramDefs, 'phase');
    const curveCount = getParam(options, paramDefs, 'curveCount');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const scale = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const baseOpacity = getParam(options, paramDefs, 'baseOpacity');

    const cx = width / 2;
    const cy = height / 2;
    const ampX = (width / 2) * 0.92 * scale;
    const ampY = (height / 2) * 0.92 * scale;

    const area = width * height;
    const steps = Math.max(400, Math.min(4000, Math.floor(area / 14)));
    const dt = (Math.PI * 2) / steps;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.6, lineWidth * Math.sqrt(scale));

    for (let c = 0; c < curveCount; c++) {
      const drift = (c / curveCount) * Math.PI * 0.5;
      const color = fgColors[(c + colorOffset) % fgColors.length];
      const alpha = Math.min(1, baseOpacity + rand() * 0.3);
      ctx.strokeStyle = withAlpha(color, alpha);
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const t = i * dt;
        const x = cx + ampX * Math.sin(freqX * t + phase * Math.PI + drift);
        const y = cy + ampY * Math.sin(freqY * t + drift);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
