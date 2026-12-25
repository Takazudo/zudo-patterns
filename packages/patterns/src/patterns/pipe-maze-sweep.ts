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
    key: 'sweepCycles',
    label: 'Sweep Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * pipe-maze-sweep — an orthogonal pipe-maze of straight horizontal/vertical
 * segments and elbow joints, lit by a vertical scan band that sweeps top-to-
 * bottom, energizing whatever pipework it crosses so the circuit lights up in
 * rolling horizontal slices.
 *
 * Motion: the scan band's vertical position advances integer full passes over
 * the 4s loop, wrapping from bottom to top at t=4s (seamless). Brightness is a
 * smooth function of each pixel-row's distance to the band. rand only builds the
 * fixed pipe layout; the sweep is time-driven, never PRNG-driven.
 */
// scheme-mode: indexed — resting pipes and the energized crest take two fgColors
export const pipeMazeSweep: PatternGenerator = {
  name: 'pipe-maze-sweep',
  displayName: 'Pipe Maze Sweep',
  description: 'An orthogonal pipe maze lit by a vertical scan band that sweeps down, energizing the circuit in rolling horizontal slices',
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
    const sweepCycles = Math.round(getParam(options, paramDefs, 'sweepCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const restColor = palette[0];
    const crestColor = palette[palette.length > 1 ? 1 : 0];

    // Granularity scales pipe-grid cell count.
    const cols = Math.max(2, Math.round(7 * granularity));
    const cell = width / cols;
    const rows = Math.ceil(height / cell) + 4;
    const lw = cell * pipeWidth;

    // Vertical scan band position advances integer passes per loop (seamless).
    const phase = loopPhase(options.timeSec, 4, sweepCycles);
    const bandY = ((phase / (2 * Math.PI)) % 1) * (height + cell * 2) - cell;
    const bandSpan = height * 0.22;

    // Per-row colour by distance from the scan band.
    const colorForY = (y: number) => {
      let d = Math.abs(y - bandY);
      d = Math.min(d, Math.abs(y - (bandY + height + cell * 2)));
      d = Math.min(d, Math.abs(y - (bandY - height - cell * 2)));
      const glow = Math.max(0, 1 - d / bandSpan);
      return lerpColor(restColor, crestColor, glow * glow);
    };

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = lw;

    // Each cell carries a fixed pipe shape (structural rand only): one of four
    // elbow joints or a straight run, connecting cell-edge midpoints.
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols + 4; col++) {
        const x = col * cell;
        const y = row * cell;
        const midX = x + cell / 2;
        const midY = y + cell / 2;
        ctx.strokeStyle = colorForY(midY);
        const kind = Math.floor(rand() * 6);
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
      }
    }
  },
};
