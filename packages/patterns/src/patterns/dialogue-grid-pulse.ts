/**
 * dialogue-grid-pulse — rounded dialogue boxes pulsing in a traveling wave (animated GLSL pattern)
 *
 * Fukidashi family, animated batch #6 (pgen#3232) — epic pgen#3226.
 *
 * A grid of outlined rounded dialogue boxes with OPEN (background) interiors so
 * a photo or caption shows through. Each box scales by 1 + amp*sin(pulseArg),
 * where pulseArg is offset by the cell's lattice position — so a swell ripples
 * diagonally across the grid as the host-resolved `pulsePhase` advances. The
 * shader contains NO time math (default 0 ⇒ static output matching the CPU
 * u_modActive==0.0 branch).
 *
 * Byte-parity: the field is seed-INDEPENDENT and all CPU arithmetic runs through
 * Math.fround in the SAME order the .frag evaluates it (including the rounded-box
 * SDF), so the static fallback agrees with the GPU static branch.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'dialogue-grid-pulse';
const PALETTE_SIZE = 8;
const TWO_PI = 6.28318530717958647692;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Box Spacing',
    min: 80,
    max: 340,
    step: 4,
    defaultValue: 160,
  },
  // Box half-extent as a fraction of the half-cell.
  {
    type: 'slider',
    key: 'boxSize',
    label: 'Box Size',
    min: 0.4,
    max: 0.92,
    step: 0.01,
    defaultValue: 0.7,
  },
  // Corner radius in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'corner',
    label: 'Corner Radius',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  // Outline thickness in pixels.
  {
    type: 'slider',
    key: 'stroke',
    label: 'Outline Weight',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  // Pulse amplitude (fraction of size swing).
  {
    type: 'slider',
    key: 'amp',
    label: 'Pulse Amount',
    min: 0.02,
    max: 0.2,
    step: 0.005,
    defaultValue: 0.08,
  },
  // Spatial frequency of the traveling wave across the lattice.
  {
    type: 'slider',
    key: 'waveScale',
    label: 'Wave Scale',
    min: 0.1,
    max: 3,
    step: 0.05,
    defaultValue: 1.1,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Pulse phase in radians. Host pre-resolves modulation here before calling
  // buildUniforms / generate(). Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: -6.28318530717958647692,
    max: 6.28318530717958647692,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps pulsePhase over one full 2π cycle per 4s loop. The
 * integer rate returns the LFO to its start value at the loop boundary so the
 * traveling wave is seamless (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: semantic — palette[0] is the open interior/background, 1..7 ink.
export const dialogueGridPulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Dialogue Grid Pulse',
  description:
    'A grid of outlined rounded dialogue boxes with open interiors, swelling in a wave that ripples diagonally across the panel.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': one rounded-box SDF + a hard threshold per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./dialogue-grid-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const boxSize = getParam(options, paramDefs, 'boxSize');
      const corner = getParam(options, paramDefs, 'corner');
      const stroke = getParam(options, paramDefs, 'stroke');
      const amp = getParam(options, paramDefs, 'amp');
      const waveScale = getParam(options, paramDefs, 'waveScale');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');

      // Same fold order as generate(): cell + corner shrink as granularity grows.
      const cell = Math.fround(cellSize / granularity);
      const cornerPx = Math.fround(corner / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_cell: cell,
        u_boxSize: boxSize,
        u_corner: cornerPx,
        u_stroke: stroke,
        u_amp: amp,
        u_waveScale: waveScale,
        u_pulsePhase: pulsePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    // Granularity — lint (zoom-must-be-honoured) scans this body for it.
    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const boxSize = getParam(options, paramDefs, 'boxSize');
    const corner = getParam(options, paramDefs, 'corner');
    const stroke = getParam(options, paramDefs, 'stroke');
    const amp = getParam(options, paramDefs, 'amp');
    const waveScale = getParam(options, paramDefs, 'waveScale');
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');

    const cell = fr(cellSize / granularity);
    const cornerPx = fr(corner / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    const half = fr(cell * 0.5);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const fyc = fr(y);
      for (let x = 0; x < width; x++) {
        const fxc = fr(x);

        const cellIdX = Math.floor(fr(fxc / cell));
        const cellIdY = Math.floor(fr(fyc / cell));
        const inX = fr(fxc - fr(cellIdX * cell));
        const inY = fr(fyc - fr(cellIdY * cell));

        // Traveling wave pulse for this cell.
        const wavePos = fr(fr(fr(cellIdX * 0.6) + fr(cellIdY * 0.4)) * waveScale);
        const pulseArg = fr(pulsePhase + wavePos);
        const pulse = fr(1.0 + fr(amp * fr(Math.sin(pulseArg))));

        // Rounded-box SDF (mirrors the .frag float order exactly).
        const b = fr(fr(boxSize * half) * pulse);
        const cr = fr(cornerPx * pulse);
        const px = fr(inX - half);
        const py = fr(inY - half);
        const qx = fr(fr(Math.abs(px)) - fr(b - cr));
        const qy = fr(fr(Math.abs(py)) - fr(b - cr));
        const mqx = Math.max(qx, 0.0);
        const mqy = Math.max(qy, 0.0);
        const outer = fr(Math.sqrt(fr(fr(mqx * mqx) + fr(mqy * mqy))));
        const inner = Math.min(Math.max(qx, qy), 0.0);
        const boxDist = fr(fr(outer + inner) - cr);

        // Per-cell ink color (seed-free, mirrors the shader bucketing).
        const h = fr(Math.abs(fr(fr(cellIdX * 0.41) + fr(cellIdY * 0.58))));
        let idx = (Math.floor(fr(h * 7)) % 7) + 1;
        if (idx < 1) idx = 1;
        if (idx > PALETTE_SIZE - 1) idx = PALETTE_SIZE - 1;
        const [inkR, inkG, inkB] = colors[idx];

        const ringDist = Math.abs(boxDist);

        let r = bgR;
        let g = bgG;
        let bb = bgB;
        if (ringDist < stroke) {
          r = inkR;
          g = inkG;
          bb = inkB;
        }

        const o = (y * width + x) * 4;
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = bb;
        data[o + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
