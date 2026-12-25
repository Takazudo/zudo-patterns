import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // 'pendulums' key has no structural substring, but it is the COUNT of coupled
  // oscillators that rebuilds the swept figure per value → structural (pgen#2185/pgen#2189).
  { type: 'slider', key: 'pendulums', label: 'Pendulums', min: 2, max: 4, step: 1, defaultValue: 3, modulationProfile: 'structural' },
  { type: 'slider', key: 'damping', label: 'Damping', min: 0.002, max: 0.02, step: 0.001, defaultValue: 0.006 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.6, max: 2.5, step: 0.1, defaultValue: 1.1 },
  // 'layers' key has no structural substring, but it is the COUNT of overlaid
  // figures that rebuilds the composite per value → structural (pgen#2185/pgen#2189).
  { type: 'slider', key: 'layers', label: 'Layers', min: 1, max: 4, step: 1, defaultValue: 2, modulationProfile: 'structural' },
  // Pattern Granularity Refactor (pgen#2109, B-geo M1): replaces the former global
  // options.zoom. Scale > 1 → the swept figure grows past the frame; < 1 → shrinks.
  // migrationFormula: identity (oldZoom → newValue); default 1 = zoom=1.
  granularityParam({ label: 'Scale' }),
  // Trace duration in parametric time units. Default 200 = hardcoded value.
  // Higher = longer tail visible per layer. seedRandomize:false.
  { type: 'slider', key: 'tMax', label: 'Trace Duration', min: 50, max: 500, step: 10, defaultValue: 200, advanced: true },
  // Per-layer frequency detune step. Default 0.012 = hardcoded value.
  // Controls how much successive layers diverge in frequency. seedRandomize:false.
  { type: 'slider', key: 'detuneStep', label: 'Layer Detune', min: 0, max: 0.05, step: 0.001, defaultValue: 0.012, advanced: true },
  // Figure amplitude margin as fraction of half min dimension. Default 0.9.
  { type: 'slider', key: 'ampMargin', label: 'Amplitude Margin', min: 0.3, max: 1.5, step: 0.05, defaultValue: 0.9, advanced: true },
];

/**
 * Harmonograph: each axis is a sum of 2–4 damped sinusoids
 *   x(t) = Σ Aᵢ·sin(fᵢ·t + φᵢ)·e^(−dᵢ·t)
 * tracing the long looping decaying path a multi-pendulum drawing machine
 * would leave. Frequencies/phases derive from the seed; several colored
 * layers with slightly detuned frequencies overlap.
 */
// scheme-mode: semantic — bg + each damped-path layer from fg pool
export const harmonograph: PatternGenerator = {
  name: 'harmonograph',
  displayName: 'Harmonograph',
  description: 'Looping spirograph-like curves traced by swinging pendulums, slowly tightening as the motion fades to a still centre',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const pendulums = getParam(options, paramDefs, 'pendulums');
    const damping = getParam(options, paramDefs, 'damping');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const layers = getParam(options, paramDefs, 'layers');
    const scale = getParam(options, paramDefs, 'granularity');
    const tMax = getParam(options, paramDefs, 'tMax');
    const detuneStep = getParam(options, paramDefs, 'detuneStep');
    const ampMargin = getParam(options, paramDefs, 'ampMargin');

    const cx = width / 2;
    const cy = height / 2;
    // Granularity (pgen#2109) scales the swept figure. Default 1 = zoom=1.
    const amp = (Math.min(width, height) / 2) * ampMargin * scale;

    // Base near-integer frequencies give pleasing closed-ish lobes.
    const baseFreqX: number[] = [];
    const baseFreqY: number[] = [];
    const phaseX: number[] = [];
    const phaseY: number[] = [];
    const ampX: number[] = [];
    const ampY: number[] = [];
    const dampX: number[] = [];
    const dampY: number[] = [];
    for (let p = 0; p < pendulums; p++) {
      baseFreqX.push(1 + Math.floor(rand() * 4) + (rand() - 0.5) * 0.04);
      baseFreqY.push(1 + Math.floor(rand() * 4) + (rand() - 0.5) * 0.04);
      phaseX.push(rand() * Math.PI * 2);
      phaseY.push(rand() * Math.PI * 2);
      ampX.push((0.4 + rand() * 0.6) / pendulums);
      ampY.push((0.4 + rand() * 0.6) / pendulums);
      dampX.push(damping * (0.6 + rand() * 0.8));
      dampY.push(damping * (0.6 + rand() * 0.8));
    }

    const area = width * height;
    const steps = Math.max(800, Math.min(6000, Math.floor(area / 8)));
    const dt = tMax / steps;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.6, lineWidth * Math.sqrt(scale));

    for (let layer = 0; layer < layers; layer++) {
      // Detune each layer slightly so overlapping paths interleave.
      const detune = 1 + (layer - (layers - 1) / 2) * detuneStep;
      const color = fgColors[layer % fgColors.length];
      const alpha = 0.45 + rand() * 0.35;
      ctx.strokeStyle = withAlpha(color, alpha);
      ctx.beginPath();

      for (let i = 0; i <= steps; i++) {
        const t = i * dt;
        let sx = 0;
        let sy = 0;
        for (let p = 0; p < pendulums; p++) {
          sx += ampX[p] * Math.sin(baseFreqX[p] * detune * t + phaseX[p]) * Math.exp(-dampX[p] * t);
          sy += ampY[p] * Math.sin(baseFreqY[p] * detune * t + phaseY[p]) * Math.exp(-dampY[p] * t);
        }
        const x = cx + amp * sx;
        const y = cy + amp * sy;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
