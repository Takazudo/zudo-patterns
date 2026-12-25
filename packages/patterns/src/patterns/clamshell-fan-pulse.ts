/**
 * clamshell-fan-pulse — radiating clamshell fan ribs with a radial pulse (animated)
 *
 * Basics Wave 1, batch basic-148 (waves-scallops), epic pgen#2934.
 *
 * A grid of clamshell cells; within each cell the pixel's polar angle/radius
 * about the cell base draws a fan of angular ribs (scallop fluting). A radial
 * pulse ring expands outward from each shell base, driven by the host-resolved
 * `pulsePhase` param (default 0). Rib colour and pulse band are hard floor()
 * buckets so CPU generate() byte-matches the GPU u_modActive==0.0 branch. No
 * time math in the shader.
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

const PATTERN_NAME = 'clamshell-fan-pulse';
const PALETTE_SIZE = 8;

const BASE_CELL = 110;
const PI = Math.PI;

const paramDefs: ParamDef[] = [
  // Motion carrier — radial pulse phase (pixels of outward travel); host-resolved.
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: -512,
    max: 512,
    step: 0.5,
    defaultValue: 0,
  },
  // Structural — number of angular fan ribs per shell.
  {
    type: 'slider',
    key: 'fanRibs',
    label: 'Fan Ribs',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  // Structural — radial pulse band width (pixels).
  {
    type: 'slider',
    key: 'pulseBand',
    label: 'Pulse Band',
    min: 10,
    max: 80,
    step: 1,
    defaultValue: 32,
  },
  // Structural — pulse darkening depth (0 = none).
  {
    type: 'slider',
    key: 'pulseDepth',
    label: 'Pulse Depth',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.45,
  },
  granularityParam(),
];

/** Sawtooth LFO ramps the pulse outward one full cell radius per 4s loop. */
const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [BASE_CELL],
  },
};

// scheme-mode: indexed — fan ribs pick palette[1..7]; bg = palette[0]
export const clamshellFanPulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Clamshell Fan Pulse',
  description: 'Radiating clamshell fan ribs with an outward pulsing ring',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': cell map + atan2 + two floor() buckets per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.9, composite_4_p75_ms: 1.7 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./clamshell-fan-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
      const fanRibs = getParam(options, paramDefs, 'fanRibs');
      const pulseBand = getParam(options, paramDefs, 'pulseBand');
      const pulseDepth = getParam(options, paramDefs, 'pulseDepth');

      return {
        u_cell: BASE_CELL / granularity, // granularity folded here
        u_pulsePhase: pulsePhase,
        u_fanRibs: fanRibs,
        u_pulseBand: pulseBand,
        u_pulseDepth: pulseDepth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = BASE_CELL / granularity;
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
    const fanRibs = getParam(options, paramDefs, 'fanRibs');
    const pulseBand = getParam(options, paramDefs, 'pulseBand');
    const pulseDepth = getParam(options, paramDefs, 'pulseDepth');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Cell coords. Shell base sits at the bottom-center of each cell.
        const ci = Math.floor(x / cell);
        const ri = Math.floor(y / cell);
        const baseX = ci * cell + cell * 0.5;
        const baseY = ri * cell + cell; // bottom edge of the cell
        const dx = x - baseX;
        const dy = baseY - y; // up is positive
        const radius = Math.sqrt(dx * dx + dy * dy);

        // Only the upper semicircle (the open clamshell fan) is drawn.
        let r: number;
        let g: number;
        let b: number;
        if (dy >= 0 && radius <= cell) {
          // Angle 0..π across the fan.
          const ang = Math.atan2(dy, dx); // (0,π)
          const ribRaw = Math.floor((ang / PI) * fanRibs);
          const rib = ((ribRaw % (PALETTE_SIZE - 1)) + (PALETTE_SIZE - 1)) % (PALETTE_SIZE - 1);
          const colorIdx = 1 + ((rib + ci + ri) % (PALETTE_SIZE - 1));

          // Radial pulse: darken pixels near the travelling ring radius.
          const ringR = ((radius - pulsePhase) % pulseBand + pulseBand) % pulseBand;
          const within = ringR < pulseBand * 0.5;
          const pulse = within ? pulseDepth * (1 - ringR / (pulseBand * 0.5)) : 0;
          const shade = 1 - pulse;

          const [fr, fg, fb] = colors[colorIdx];
          r = Math.round(fr * shade);
          g = Math.round(fg * shade);
          b = Math.round(fb * shade);
        } else {
          r = bg[0];
          g = bg[1];
          b = bg[2];
        }

        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
