import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Fan Columns',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'ribs',
    label: 'Fan Ribs',
    min: 5,
    max: 11,
    step: 1,
    defaultValue: 7,
  },
  granularityParam(),
];

/**
 * ougi-fan-sway — a field of ougi (folding fans), the auspicious "expanding
 * future" motif. Each fan opens and closes slightly and rocks as if fanned by
 * hand, its ribs spreading and gathering.
 *
 * Motion: the fan's half-spread angle and tilt are driven by `sin(phase)`
 * (single cycle over 4s), so the sway at t=0 returns at t=4s — seamless.
 */
// scheme-mode: indexed — fan leaves from fgColors, ribs an accent
export const ougiFanSway: PatternGenerator = {
  name: 'ougi-fan-sway',
  displayName: 'Ougi Fan Sway',
  description: 'A field of folding ougi fans that open, close and rock as if fanned by hand, their ribs spreading and gathering in a gentle sway',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const cols = Math.round(getParam(options, paramDefs, 'cols'));
    const ribs = Math.round(getParam(options, paramDefs, 'ribs'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cellW = width / cols;
    const rows = Math.max(2, Math.floor((height / cellW) * granularity));
    const cellH = height / rows;
    const accent = palette[palette.length > 1 ? 1 : 0];

    const phase = loopPhase(options.timeSec, 4, 1);

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        // Pivot at the bottom of the cell (fan hinge).
        const px = (c + 0.5) * cellW;
        const py = (r + 0.85) * cellH;
        const rad = Math.min(cellW, cellH) * 0.82;
        const off = r * 0.8 + c * 1.1;
        // Spread oscillates; whole fan rocks about the hinge.
        const spread = (Math.PI / 3) * (0.7 + 0.3 * (0.5 + 0.5 * Math.sin(phase + off)));
        const tilt = Math.sin(phase + off) * 0.22;
        const a0 = -Math.PI / 2 - spread + tilt;
        const a1 = -Math.PI / 2 + spread + tilt;

        // Fan leaf (filled wedge).
        ctx.fillStyle = lerpColor(palette[(r + c) % palette.length], bg, 0.12);
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.arc(px, py, rad, a0, a1);
        ctx.closePath();
        ctx.fill();

        // Ribs.
        ctx.strokeStyle = lerpColor(accent, bg, 0.15);
        ctx.lineWidth = Math.max(0.8, rad * 0.025);
        ctx.lineCap = 'round';
        for (let k = 0; k <= ribs; k++) {
          const a = a0 + (k / ribs) * (a1 - a0);
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(px + Math.cos(a) * rad, py + Math.sin(a) * rad);
          ctx.stroke();
        }

        // Pivot rivet.
        ctx.fillStyle = lerpColor(accent, bg, 0.3);
        ctx.beginPath();
        ctx.arc(px, py, rad * 0.06, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
