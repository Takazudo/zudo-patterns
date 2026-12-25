import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'pipeWidth',
    label: 'Pipe Width',
    min: 0.1,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.28,
  },
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * pipe-maze-pulse — an orthogonal pipe-maze of straight runs and elbow joints,
 * over which a marching-dash "pulse" current flows along every pipe so discrete
 * blobs of light appear to chase each other through the connected circuit. Unlike
 * a scan band, the energy travels along the pipework itself, hugging every elbow.
 *
 * Motion: the dash offset advances an integer number of dash periods over the 4s
 * loop, so the pulse train re-aligns exactly at t=4s (seamless). The offset is
 * pre-advanced by half a dash period so t=0 already sits mid-flow. rand only
 * builds the fixed pipe layout; the pulse flow is purely time-driven.
 */
// scheme-mode: indexed — resting pipes and the flowing pulse dashes take two fgColors
export const pipeMazePulse: PatternGenerator = {
  name: 'pipe-maze-pulse',
  displayName: 'Pipe Maze Pulse',
  description: 'An orthogonal pipe maze with pulses of light marching along every pipe and hugging each elbow through the connected circuit',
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
    const pipeWidth = getParam(options, paramDefs, 'pipeWidth');
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const restColor = palette[0];
    const pulseColor = palette[palette.length > 1 ? 1 : 0];

    // Granularity scales pipe-grid cell count.
    const cols = Math.max(2, Math.round(7 * granularity));
    const cell = width / cols;
    const rows = Math.ceil(height / cell) + 4;
    const lw = cell * pipeWidth;

    // Dash period and a marching offset that advances integer periods per loop.
    const dash = cell * 0.6;
    const phase = loopPhase(options.timeSec, 4, pulseCycles);
    // Pre-advance half a dash period so t=0 is mid-flow (not a still frame).
    const dashOffset = (phase / (2 * Math.PI)) * dash * 2 + dash;

    // Per-cell fixed pipe kind (structural rand only — never advanced for motion).
    const kinds: number[] = [];
    for (let i = 0; i < cols * rows; i++) kinds.push(Math.floor(rand() * 6));

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const tracePipe = (x: number, y: number, kind: number) => {
      const midX = x + cell / 2;
      const midY = y + cell / 2;
      ctx.beginPath();
      switch (kind) {
        case 0: // straight horizontal
          ctx.moveTo(x, midY);
          ctx.lineTo(x + cell, midY);
          break;
        case 1: // straight vertical
          ctx.moveTo(midX, y);
          ctx.lineTo(midX, y + cell);
          break;
        case 2: // elbow top→right
          ctx.moveTo(midX, y);
          ctx.lineTo(midX, midY);
          ctx.lineTo(x + cell, midY);
          break;
        case 3: // elbow right→bottom
          ctx.moveTo(x + cell, midY);
          ctx.lineTo(midX, midY);
          ctx.lineTo(midX, y + cell);
          break;
        case 4: // elbow bottom→left
          ctx.moveTo(midX, y + cell);
          ctx.lineTo(midX, midY);
          ctx.lineTo(x, midY);
          break;
        default: // elbow left→top
          ctx.moveTo(x, midY);
          ctx.lineTo(midX, midY);
          ctx.lineTo(midX, y);
          break;
      }
      ctx.stroke();
    };

    // Pass 1: the resting pipe network.
    ctx.strokeStyle = lerpColor(bg, restColor, 0.8);
    ctx.lineWidth = lw;
    ctx.setLineDash([]);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols + 4; col++) {
        tracePipe(col * cell, row * cell, kinds[(row % rows) * cols + (col % cols)]);
      }
    }

    // Pass 2: the flowing pulse — marching dashes that hug every elbow.
    ctx.strokeStyle = pulseColor;
    ctx.lineWidth = lw * 0.55;
    ctx.setLineDash([dash * 0.45, dash * 1.55]);
    // Direction alternates per cell so adjacent pipes pulse in counterflow.
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols + 4; col++) {
        ctx.lineDashOffset = (col + row) % 2 === 0 ? -dashOffset : dashOffset;
        tracePipe(col * cell, row * cell, kinds[(row % rows) * cols + (col % cols)]);
      }
    }
    ctx.setLineDash([]);
  },
};
