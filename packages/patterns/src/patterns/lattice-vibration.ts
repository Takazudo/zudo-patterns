/**
 * lattice-vibration.ts — a crystal lattice of nodes that vibrate in place
 * (animated GLSL pattern).
 *
 * Science & Diagrams family, batch basic-192 (epic pgen#2960).
 *
 * Tiles the canvas into a square lattice. Each node is drawn as a dot whose
 * position is displaced by a small sinusoidal offset; the displacement
 * magnitude/phase is driven by the modulatable `vibePhase` carrier, so the
 * whole lattice shimmers like atoms vibrating about their sites. The shader
 * contains NO time math — `vibePhase` is host-resolved per frame.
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

const PATTERN_NAME = 'lattice-vibration';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved vibration phase. Default 0 = static.
  {
    type: 'slider',
    key: 'vibePhase',
    label: 'Vibration Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Lattice nodes across the short edge.
  {
    type: 'slider',
    key: 'nodes',
    label: 'Nodes',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  // Vibration amplitude (fraction of a cell).
  {
    type: 'slider',
    key: 'amplitude',
    label: 'Amplitude',
    min: 0,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.22,
  },
  // Node dot radius (fraction of a cell).
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.18,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  vibePhase: {
    paramKey: 'vibePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1], // one full vibration cycle per loop → seamless shimmer
  },
};

// scheme-mode: indexed — lattice nodes cycle through palette[0..7]
export const latticeVibration: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Lattice Vibration',
  description: 'Crystal lattice of nodes vibrating about their sites',
  paramDefs,
  defaultModulations,

  // Tier 'low': two sin() displacements + a distance check per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  gpu: {
    loadFragSource: () => import('./lattice-vibration.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const vibePhase = getParam(options, paramDefs, 'vibePhase');
      const nodes = getParam(options, paramDefs, 'nodes');
      const amplitude = getParam(options, paramDefs, 'amplitude');
      const dotRadius = getParam(options, paramDefs, 'dotRadius');
      return {
        u_nodes: Math.fround(nodes * granularity),
        u_vibePhase: vibePhase,
        u_amplitude: amplitude,
        u_dotRadius: dotRadius,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const vibePhase = getParam(options, paramDefs, 'vibePhase');
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const dotRadius = getParam(options, paramDefs, 'dotRadius');
    const nodes = Math.fround(getParam(options, paramDefs, 'nodes') * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = Math.fround((y / shortEdge) * nodes);
      for (let x = 0; x < width; x++) {
        const ux = Math.fround((x / shortEdge) * nodes);

        const cellX = Math.floor(ux);
        const cellY = Math.floor(uy);
        // Local coords centered in cell: [-0.5, 0.5].
        const lx = Math.fround(Math.fround(ux - cellX) - 0.5);
        const ly = Math.fround(Math.fround(uy - cellY) - 0.5);

        // Per-node displacement: sin of node index + vibePhase. Each node has a
        // distinct base offset so they don't all move in lockstep.
        const dx = Math.fround(
          Math.sin(Math.fround(Math.fround(vibePhase * TWO_PI) + Math.fround(cellX * 1.3))) *
            amplitude,
        );
        const dy = Math.fround(
          Math.cos(Math.fround(Math.fround(vibePhase * TWO_PI) + Math.fround(cellY * 1.7))) *
            amplitude,
        );

        // Distance from the (displaced) node center.
        const ddx = Math.fround(lx - dx);
        const ddy = Math.fround(ly - dy);
        const dist = Math.fround(Math.sqrt(Math.fround(ddx * ddx) + Math.fround(ddy * ddy)));
        const onNode = dist < dotRadius ? 1 : 0;

        // Bucket: node color cycles per cell (palette[2..7]); else background.
        let bucket = 0;
        if (onNode) {
          bucket = (((cellX + cellY) % 6 + 6) % 6) + 2;
        }
        const cr = colors[bucket][0];
        const cg = colors[bucket][1];
        const cb = colors[bucket][2];
        const idx = (y * width + x) * 4;
        data[idx] = cr;
        data[idx + 1] = cg;
        data[idx + 2] = cb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
