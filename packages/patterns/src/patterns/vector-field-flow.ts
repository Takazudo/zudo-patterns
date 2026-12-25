/**
 * vector-field-flow.ts — quantized vector-field arrows whose flow advances
 * (animated GLSL pattern).
 *
 * Science & Diagrams family, batch basic-192 (epic pgen#2960).
 *
 * Tiles the canvas into a grid of cells. Each cell has a flow angle derived from
 * a smooth sinusoidal field; a dash travels along that angle, with its phase
 * driven by the modulatable `flowPhase` carrier so the whole field appears to
 * stream. The shader contains NO time math — `flowPhase` is host-resolved.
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

const PATTERN_NAME = 'vector-field-flow';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved dash phase. Default 0 = static.
  {
    type: 'slider',
    key: 'flowPhase',
    label: 'Flow Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Number of cells across the short edge.
  {
    type: 'slider',
    key: 'cells',
    label: 'Cells',
    min: 4,
    max: 28,
    step: 1,
    defaultValue: 12,
  },
  // Field swirl frequency (how fast the angle rotates across space).
  {
    type: 'slider',
    key: 'swirl',
    label: 'Swirl',
    min: 0.5,
    max: 5,
    step: 0.1,
    defaultValue: 1.8,
  },
  // Dash thickness (perpendicular half-width within a cell).
  {
    type: 'slider',
    key: 'thickness',
    label: 'Thickness',
    min: 0.04,
    max: 0.35,
    step: 0.01,
    defaultValue: 0.14,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  flowPhase: {
    paramKey: 'flowPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full dash cycle per loop → seamless streaming
  },
};

// scheme-mode: indexed — cells/dashes cycle through palette[0..7]
export const vectorFieldFlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Vector Field Flow',
  description: 'Grid of vector-field dashes streaming along a swirling flow',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of sin()/atan plus a projection per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./vector-field-flow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const flowPhase = getParam(options, paramDefs, 'flowPhase');
      const cells = getParam(options, paramDefs, 'cells');
      const swirl = getParam(options, paramDefs, 'swirl');
      const thickness = getParam(options, paramDefs, 'thickness');
      return {
        u_cells: Math.fround(cells * granularity),
        u_flowPhase: flowPhase,
        u_swirl: swirl,
        u_thickness: thickness,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const flowPhase = getParam(options, paramDefs, 'flowPhase');
    const swirl = getParam(options, paramDefs, 'swirl');
    const thickness = getParam(options, paramDefs, 'thickness');
    const cells = Math.fround(getParam(options, paramDefs, 'cells') * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = Math.fround((y / shortEdge) * cells);
      for (let x = 0; x < width; x++) {
        const ux = Math.fround((x / shortEdge) * cells);

        const cellX = Math.floor(ux);
        const cellY = Math.floor(uy);
        // Local coords centered in cell, range about [-0.5, 0.5].
        const lx = Math.fround(Math.fround(ux - cellX) - 0.5);
        const ly = Math.fround(Math.fround(uy - cellY) - 0.5);

        // Flow angle for this cell — smooth sinusoidal field.
        const fa = Math.fround(
          Math.sin(Math.fround(cellX * Math.fround(swirl * 0.5))) +
            Math.cos(Math.fround(cellY * Math.fround(swirl * 0.5))),
        );
        const angle = Math.fround(fa * Math.PI);
        const ca = Math.fround(Math.cos(angle));
        const sa = Math.fround(Math.sin(angle));

        // Project local point onto the flow direction (along) and normal (perp).
        const along = Math.fround(Math.fround(lx * ca) + Math.fround(ly * sa));
        const perp = Math.fround(Math.fround(-lx * sa) + Math.fround(ly * ca));

        // Dash: travels along the flow with flowPhase. Repeat period 0.5.
        const dashCoord = Math.fround(along + flowPhase);
        const dashU = Math.fround(Math.fround(dashCoord * 2) - Math.floor(Math.fround(dashCoord * 2)));
        const onDash =
          Math.abs(perp) < thickness && dashU < 0.5 ? 1 : 0;

        let bucket = 0;
        if (onDash) {
          // dash color cycles per cell.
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
