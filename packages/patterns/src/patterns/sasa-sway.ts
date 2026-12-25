/**
 * sasa-sway.ts — Japanese bamboo leaves (笹 sasa) — clusters of short pointed
 * blades radiating from a node, rustling in the wind (animated GLSL pattern).
 *
 * Cultural Patterns — japanese-manga Batch B: Leaves & Grasses (pgen#3029).
 *
 * Sasa (笹) is dwarf bamboo: each node sprouts a fan of short, sharply pointed
 * leaf-blades that radiate outward. A host-resolved `sway` phase wobbles every
 * blade's angle (a wind rustle). Distinct from yanagi-sway: sasa = compact
 * radiating spears that rustle in place, NOT long hanging strands. The shader
 * contains NO time math — `sway` is host-resolved per frame; default 0 = static.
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

const PATTERN_NAME = 'sasa-sway';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const BLADES = 6; // spears per cluster node

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'sway',
    label: 'Sway',
    min: -1,
    max: 1,
    step: 0.001,
    defaultValue: 0,
  },
  // ── Structural sliders (not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cluster Spacing',
    min: 50,
    max: 240,
    step: 1,
    defaultValue: 120,
  },
  {
    type: 'slider',
    key: 'bladeWidth',
    label: 'Blade Sharpness',
    min: 0.04,
    max: 0.3,
    step: 0.005,
    defaultValue: 0.12,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 rocks `sway` back and forth once per 4s loop, rustling the
 * blades. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  sway: {
    paramKey: 'sway',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

function hash21(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

// scheme-mode: indexed — blades colored from palette[1..7], bg = palette[0]
export const sasaSway: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Sasa Sway',
  description: 'Clusters of short pointed bamboo-leaf blades rustling in the wind',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': per-pixel cluster lookup + short fixed blade loop, no fbm.
  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1.6, composite_4_p75_ms: 2.8 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./sasa-sway.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const sway = getParam(options, paramDefs, 'sway');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const bladeWidth = getParam(options, paramDefs, 'bladeWidth');
      return {
        u_sway: sway,
        u_cellSize: cellSize / granularity,
        u_bladeWidth: bladeWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize') / granularity;
    const bladeWidth = getParam(options, paramDefs, 'bladeWidth');
    const sway = getParam(options, paramDefs, 'sway');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const cell = Math.max(cellSize, 8);
    const reach = cell * 0.46; // blade length

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const cx = Math.floor(x / cell);
        const cy = Math.floor(y / cell);
        const h = hash21(cx, cy);
        // Cluster node jittered within the cell.
        const nodeX = (cx + 0.3 + 0.4 * hash21(cx + 7.1, cy)) * cell;
        const nodeY = (cy + 0.3 + 0.4 * hash21(cx, cy + 5.3)) * cell;
        const dx = x - nodeX;
        const dy = y - nodeY;
        const dist = Math.sqrt(dx * dx + dy * dy);

        let inside = false;
        if (dist <= reach && dist > 0.0001) {
          const ang = Math.atan2(dy, dx);
          const baseRot = h * TWO_PI;
          for (let b = 0; b < BLADES; b++) {
            // Blade direction; sway wobbles each blade's angle (wind rustle).
            const bladeAng =
              baseRot + (b / BLADES) * TWO_PI + sway * 0.4 * Math.sin(b * 1.7 + baseRot);
            let da = ang - bladeAng;
            // Wrap to [-PI, PI].
            da = da - TWO_PI * Math.floor((da + Math.PI) / TWO_PI);
            // Pointed blade: allowed half-width tapers to 0 at the tip.
            const taper = 1 - dist / reach;
            if (Math.abs(da) < bladeWidth * taper) {
              inside = true;
              break;
            }
          }
        }

        const idx = (y * width + x) * 4;
        if (inside) {
          const bucket = 1 + (Math.floor(h * (PALETTE_SIZE - 1)) % (PALETTE_SIZE - 1));
          const [cr, cg, cb] = colors[bucket];
          data[idx] = cr;
          data[idx + 1] = cg;
          data[idx + 2] = cb;
        } else {
          const [br, bg, bb] = colors[0];
          data[idx] = br;
          data[idx + 1] = bg;
          data[idx + 2] = bb;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
