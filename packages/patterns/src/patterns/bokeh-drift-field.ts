/**
 * bokeh-drift-field.ts — drifting soft bokeh dots (animated GLSL pattern)
 *
 * Foundations Basics Wave 1, batch basic-141 (epic pgen#2934).
 *
 * Repeats space into a grid of cells and draws a soft circular bokeh dot in
 * each, colored by a per-cell hash index. A host-resolved phase (`driftPhase`)
 * slides the whole field diagonally so the dots drift across the canvas.
 * Default 0 ⇒ static. The shader contains NO time math.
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

const PATTERN_NAME = 'bokeh-drift-field';
const PALETTE_SIZE = 8;

/** Deterministic per-cell hash in [0,1) — mirrors the .frag hash21. */
function hash21(ix: number, iy: number): number {
  const s = Math.fround(
    Math.sin(Math.fround(Math.fround(ix * 12.9898) + Math.fround(iy * 78.233))) * 43758.5453,
  );
  return Math.fround(s - Math.floor(s));
}

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Bokeh cell divisions across the short edge.
  {
    type: 'slider',
    key: 'cellDivisions',
    label: 'Cell Divisions',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  // Dot radius as a fraction of the cell.
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.35,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — bokeh dots cycle through palette[0..7]
export const bokehDriftField: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Bokeh Drift Field',
  description: 'A field of soft bokeh dots drifting diagonally — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one hash + one length() + a smoothstep per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./bokeh-drift-field.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
      const dotRadius = getParam(options, paramDefs, 'dotRadius');
      return {
        u_driftPhase: driftPhase,
        u_cellDivisions: cellDivisions,
        u_dotRadius: dotRadius,
        u_granularity: granularity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const cellDivisions = getParam(options, paramDefs, 'cellDivisions');
    const dotRadius = getParam(options, paramDefs, 'dotRadius');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const cells = Math.fround(cellDivisions / granularity);
    // Background = palette[0].
    const [bgr, bgg, bgb] = colors[0];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // Drift slides the field diagonally as the phase ramps.
      const fy = Math.fround(Math.fround(Math.fround(y / shortEdge) * cells) + driftPhase);
      const cy = Math.floor(fy);
      const ly = Math.fround(fy - cy);
      for (let x = 0; x < width; x++) {
        const fx = Math.fround(Math.fround(Math.fround(x / shortEdge) * cells) + driftPhase);
        const cx = Math.floor(fx);
        const lx = Math.fround(fx - cx);

        // Distance from the cell center.
        const dx = Math.fround(lx - Math.fround(0.5));
        const dy = Math.fround(ly - Math.fround(0.5));
        const d = Math.fround(Math.sqrt(Math.fround(dx * dx) + Math.fround(dy * dy)));

        // Soft disc mask: 1 inside, fading to 0 at dotRadius.
        const edge0 = Math.fround(dotRadius - Math.fround(0.06));
        const t = Math.fround(
          Math.fround(d - edge0) / Math.fround(Math.fround(dotRadius) - edge0),
        );
        const tc = Math.fround(Math.max(0, Math.min(1, t)));
        // smoothstep(edge0, dotRadius, d) inverted.
        const mask = Math.fround(
          Math.fround(1.0) - Math.fround(Math.fround(tc * tc) * Math.fround(Math.fround(3.0) - Math.fround(2.0 * tc))),
        );

        const h = hash21(cx, cy);
        const bucket = Math.floor(Math.fround(h * Math.fround(PALETTE_SIZE - 1))) + 1;
        const [dr, dg, db] = colors[bucket % PALETTE_SIZE];

        const idx = (y * width + x) * 4;
        data[idx] = Math.fround(bgr + Math.fround(Math.fround(dr - bgr) * mask));
        data[idx + 1] = Math.fround(bgg + Math.fround(Math.fround(dg - bgg) * mask));
        data[idx + 2] = Math.fround(bgb + Math.fround(Math.fround(db - bgb) * mask));
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
