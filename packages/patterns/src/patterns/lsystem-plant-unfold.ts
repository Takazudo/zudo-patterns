import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'generations',
    label: 'L-System Generations',
    min: 2,
    max: 5,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'turnAngle',
    label: 'Turn Angle',
    min: 12,
    max: 30,
    step: 1,
    defaultValue: 22,
  },
  {
    type: 'slider',
    key: 'unfoldCycles',
    label: 'Unfold Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

// Classic fractal-plant L-system: F → FF, X → F-[[X]+X]+F[+FX]-X.
const AXIOM = 'X';
const RULES: Record<string, string> = {
  X: 'F-[[X]+X]+F[+FX]-X',
  F: 'FF',
};

function expand(generations: number): string {
  let s = AXIOM;
  for (let g = 0; g < generations; g++) {
    let next = '';
    for (const ch of s) next += RULES[ch] ?? ch;
    s = next;
  }
  return s;
}

/**
 * lsystem-plant-unfold — a Lindenmayer fractal plant that unfurls from a curled
 * sprout: every turn angle relaxes open from zero to its full value, so the
 * tangled bud straightens out into a fern-like frond and re-coils seamlessly.
 *
 * Motion: an unfold factor 0→1→0 over the loop multiplies the turtle's turn
 * angle. At 0 the string draws as a straight stalk; at 1 it is the full fractal.
 * The cosine envelope makes t=0 ≡ t=4s.
 */
// scheme-mode: indexed — turtle bracket-depth selects the next fgColor
export const lsystemPlantUnfold: PatternGenerator = {
  name: 'lsystem-plant-unfold',
  displayName: 'L-System Plant Unfold',
  description: 'A Lindenmayer fractal plant unfurling from a curled sprout, every turn relaxing open until the tangled bud becomes a fern-like frond',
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

    const { width, height } = options;
    const generations = Math.round(getParam(options, paramDefs, 'generations'));
    const turnDeg = getParam(options, paramDefs, 'turnAngle');
    const unfoldCycles = Math.round(getParam(options, paramDefs, 'unfoldCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, unfoldCycles);
    // Cosine envelope 0→1→0 — bud opens then re-coils, seamless at the seam.
    const unfold = (1 - Math.cos(phase)) / 2;
    const turn = ((turnDeg * Math.PI) / 180) * unfold;

    const cmds = expand(generations);
    // Granularity scales the step length (≥1 dimension honoured). granularity now
    // seed-randomizes (pgen#3474) up to 5×; without a cap a large value makes each step
    // longer than the canvas so the frond shoots straight off-screen, leaving only
    // the phase-independent basal stalk in frame → the plant looks frozen. Clamp
    // the framing zoom so the unfolding frond stays within the canvas.
    const framedGranularity = Math.min(granularity, 1.6);
    const step = (Math.min(width, height) / Math.pow(2, generations + 1)) * 2.4 * framedGranularity;

    let x = width / 2;
    let y = height * 0.98;
    let angle = -Math.PI / 2;
    let depth = 0;
    const stack: Array<{ x: number; y: number; angle: number; depth: number }> = [];

    ctx.lineWidth = 1;
    for (const ch of cmds) {
      switch (ch) {
        case 'F': {
          const nx = x + Math.cos(angle) * step;
          const ny = y + Math.sin(angle) * step;
          ctx.strokeStyle = palette[depth % palette.length];
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(nx, ny);
          ctx.stroke();
          x = nx;
          y = ny;
          break;
        }
        case '+':
          angle += turn;
          break;
        case '-':
          angle -= turn;
          break;
        case '[':
          stack.push({ x, y, angle, depth });
          depth++;
          break;
        case ']': {
          const s = stack.pop();
          if (s) {
            x = s.x;
            y = s.y;
            angle = s.angle;
            depth = s.depth;
          }
          break;
        }
        default:
          break;
      }
    }
  },
};
