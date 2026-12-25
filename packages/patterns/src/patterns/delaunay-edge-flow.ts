/**
 * delaunay-edge-flow — Delaunay-style edge network with flowing light.
 *
 * Cells, Voronoi & Packing animated batch (basic-166, epic pgen#2957).
 *
 * The dual edge network — the F2−F1 cell boundaries (the Delaunay-like edges
 * between feature points) — is lit while interiors stay dark. A travelling wave
 * (cell-id offset + per-cell hash) flows light along the edges, scrolled by the
 * modulatable `flowPhase` param. Dark base (palette[0]), bright edges (1..7).
 *
 * Motion comes entirely from the host-resolved `flowPhase` param — the shader
 * and generate() contain NO time math. At flowPhase=0 (neutral) the CPU
 * generate() output byte-matches the GPU u_modActive==0.0 branch.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';
import { hash21, hash22 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'delaunay-edge-flow';
const TWO_PI = 6.28318530717958647692;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellScale',
    label: 'Cell Density',
    min: 2,
    max: 16,
    step: 0.5,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'edgeWidth',
    label: 'Edge Width',
    min: 0.01,
    max: 0.25,
    step: 0.005,
    defaultValue: 0.08,
  },
  {
    type: 'slider',
    key: 'flowScale',
    label: 'Flow Scale',
    min: 0.1,
    max: 3,
    step: 0.05,
    defaultValue: 0.8,
  },
  // ── Motion carrier ── neutral default 0 = static output.
  {
    type: 'slider',
    key: 'flowPhase',
    label: 'Flow Phase',
    min: -6.28318530717958647692,
    max: 6.28318530717958647692,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  flowPhase: {
    paramKey: 'flowPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

/** GLSL voronoiF1F2(vec2) twin: returns [F1, F2, hash21(F1 cell)]. */
function voronoiF1F2(px: number, py: number): [number, number, number] {
  const baseX = Math.floor(px);
  const baseY = Math.floor(py);
  const fx = Math.fround(px - baseX);
  const fy = Math.fround(py - baseY);

  let f1 = 8.0;
  let f2 = 8.0;
  let f1cx = baseX;
  let f1cy = baseY;

  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cellX = baseX + i;
      const cellY = baseY + j;
      const [hx, hy] = hash22(cellX, cellY);
      const featX = Math.fround(i + hx);
      const featY = Math.fround(j + hy);
      const dx = Math.fround(featX - fx);
      const dy = Math.fround(featY - fy);
      const d = Math.fround(Math.sqrt(Math.fround(dx * dx + dy * dy)));
      if (d < f1) {
        f2 = f1;
        f1 = d;
        f1cx = cellX;
        f1cy = cellY;
      } else if (d < f2) {
        f2 = d;
      }
    }
  }

  return [f1, f2, hash21(f1cx, f1cy)];
}

// scheme-mode: semantic — palette[0] is the dark base, palette[1..7] edges.
export const delaunayEdgeFlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Delaunay Edge Flow',
  description:
    'A web of triangulated edges over a dark field, with light flowing along the lattice like current running through a network of glowing filaments.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 4.5, composite_4_p75_ms: 9.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./delaunay-edge-flow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellScale = getParam(options, paramDefs, 'cellScale');
      const edgeWidth = getParam(options, paramDefs, 'edgeWidth');
      const flowScale = getParam(options, paramDefs, 'flowScale');
      const flowPhase = getParam(options, paramDefs, 'flowPhase');

      return {
        u_cellScale: cellScale * granularity,
        u_baseCellScale: cellScale,
        u_edgeWidth: edgeWidth,
        u_flowScale: flowScale,
        u_flowPhase: flowPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCellScale = getParam(options, paramDefs, 'cellScale');
    const edgeWidth = getParam(options, paramDefs, 'edgeWidth');
    const flowScale = getParam(options, paramDefs, 'flowScale');
    const flowPhase = getParam(options, paramDefs, 'flowPhase');

    const paletteSize = 8;
    const colors: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [br0, bg0, bb0] = colors[0];

    const minDim = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const { wx, wy } = centeredCoord(
          x,
          y,
          width,
          height,
          minDim,
          baseCellScale,
          granularity,
        );

        const [f1, f2, cellHash] = voronoiF1F2(wx, wy);

        const edge = Math.fround(f2 - f1);
        const onEdge = edge < edgeWidth;

        const cellIdX = Math.floor(wx);
        const cellIdY = Math.floor(wy);
        const flowPos = Math.fround(
          Math.fround(cellIdX * 0.6 + cellIdY * 0.4) * flowScale,
        );
        const flowArg = Math.fround(
          flowPhase + flowPos + Math.fround(cellHash * TWO_PI),
        );
        const flow = Math.fround(0.5 + 0.5 * Math.fround(Math.sin(flowArg)));

        const litLevel = onEdge ? flow : 0.0;

        let brightIdx = Math.floor(Math.fround(cellHash * 7)) + 1;
        if (brightIdx < 1) brightIdx = 1;
        if (brightIdx > paletteSize - 1) brightIdx = paletteSize - 1;
        const [brR, brG, brB] = colors[brightIdx];

        const r = Math.round(br0 + (brR - br0) * litLevel);
        const g = Math.round(bg0 + (brG - bg0) * litLevel);
        const b = Math.round(bb0 + (brB - bb0) * litLevel);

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
