import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cells',
    label: 'Grid Cells',
    min: 4,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'dotScale',
    label: 'Dot Size',
    min: 0.2,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.4,
  },
  granularityParam(),
];

/**
 * scintillation-pulse — a scintillating/Hermann grid: light bars cross over a
 * dark field with bright dots sitting on each intersection. A radial brightness
 * wave travels outward from the centre, so the dots flash on and off in
 * concentric rings, exaggerating the phantom-spot scintillation.
 *
 * Motion: the radial wave travels outward one full cycle over 4s, so the pulse
 * train lands identically at t=0 and t=4s — seamless.
 */
// scheme-mode: contrast — bright grid bars over a dark fg field, dots pulse
export const scintillationPulse: PatternGenerator = {
  name: 'scintillation-pulse',
  displayName: 'Scintillation Pulse',
  description: 'A Hermann-style grid of light bars whose intersection dots flash on and off in outward-travelling rings, amplifying the phantom dark-spot scintillation',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height, rand } = options;
    const cells = Math.round(getParam(options, paramDefs, 'cells'));
    const dotScale = getParam(options, paramDefs, 'dotScale');
    const granularity = getParam(options, paramDefs, 'granularity');

    const phase = loopPhase(options.timeSec, 4, 1);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // Structural-only colour selection for field/bars/dots.
    const base = Math.floor(rand() * palette.length);
    const field = palette[base % palette.length];
    const bars = palette[(base + 3) % palette.length];
    const dotBright = palette[(base + 1) % palette.length];

    // Dark field underneath the grid so the bright bars read as a Hermann grid.
    ctx.fillStyle = field;
    ctx.fillRect(0, 0, width, height);

    // granularity scales how many grid divisions fit — finer granularity packs
    // more, thinner bars.
    const n = Math.max(2, Math.round(cells * granularity));
    const cw = width / n;
    const ch = height / n;
    const barW = Math.max(1, cw * 0.18);
    const barH = Math.max(1, ch * 0.18);

    ctx.fillStyle = bars;
    for (let i = 0; i <= n; i++) {
      ctx.fillRect(i * cw - barW / 2, 0, barW, height);
      ctx.fillRect(0, i * ch - barH / 2, width, barH);
    }

    const cx = width / 2;
    const cy = height / 2;
    const maxD = Math.hypot(width, height) / 2;
    const dotR = Math.min(cw, ch) * dotScale * 0.5;

    for (let iy = 0; iy <= n; iy++) {
      for (let ix = 0; ix <= n; ix++) {
        const px = ix * cw;
        const py = iy * ch;
        const dist = Math.hypot(px - cx, py - cy) / maxD;
        // Outward-travelling radial pulse: brightness rises and falls per ring.
        const puls = Math.sin(dist * Math.PI * 3 - phase) * 0.5 + 0.5;
        ctx.fillStyle = lerpColor(bars, dotBright, puls);
        ctx.beginPath();
        ctx.arc(px, py, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
