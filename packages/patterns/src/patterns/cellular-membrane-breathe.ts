/**
 * cellular-membrane-breathe — glowing cell membranes that breathe in and out.
 *
 * Cells, Voronoi & Packing animated batch (basic-166, epic pgen#2957).
 *
 * Only the membrane — the F2−F1 boundary between neighbouring Worley cells — is
 * lit; cell interiors stay dark. Each membrane's glow brightness breathes with
 * the modulatable `breathePhase` param plus a per-cell hash, so the web of
 * membranes swells and fades like living tissue. Dark base (palette[0]), bright
 * membranes (palette[1..7]).
 *
 * Motion comes entirely from the host-resolved `breathePhase` param — the
 * shader and generate() contain NO time math. At breathePhase=0 (neutral) the
 * CPU generate() output byte-matches the GPU u_modActive==0.0 branch.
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

const PATTERN_NAME = 'cellular-membrane-breathe';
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
    key: 'membrane',
    label: 'Membrane Width',
    min: 0.01,
    max: 0.25,
    step: 0.005,
    defaultValue: 0.08,
  },
  // ── Motion carrier ── neutral default 0 = static output.
  {
    type: 'slider',
    key: 'breathePhase',
    label: 'Breathe Phase',
    min: -6.28318530717958647692,
    max: 6.28318530717958647692,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  breathePhase: {
    paramKey: 'breathePhase',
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

// scheme-mode: semantic — palette[0] is the dark base, palette[1..7] membranes.
export const cellularMembraneBreathe: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Cellular Membrane Breathe',
  description:
    'A web of glowing cell-membrane walls over a dark field, the walls brightening and dimming as if a living tissue were slowly breathing.',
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
    loadFragSource: () => import('./cellular-membrane-breathe.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellScale = getParam(options, paramDefs, 'cellScale');
      const membrane = getParam(options, paramDefs, 'membrane');
      const breathePhase = getParam(options, paramDefs, 'breathePhase');

      return {
        u_cellScale: cellScale * granularity,
        u_baseCellScale: cellScale,
        u_membrane: membrane,
        u_breathePhase: breathePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCellScale = getParam(options, paramDefs, 'cellScale');
    const membrane = getParam(options, paramDefs, 'membrane');
    const breathePhase = getParam(options, paramDefs, 'breathePhase');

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
        const onMembrane = edge < membrane;

        const breatheArg = Math.fround(
          breathePhase + Math.fround(cellHash * TWO_PI),
        );
        const breathe = Math.fround(
          0.5 + 0.5 * Math.fround(Math.sin(breatheArg)),
        );

        const litLevel = onMembrane ? breathe : 0.0;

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
