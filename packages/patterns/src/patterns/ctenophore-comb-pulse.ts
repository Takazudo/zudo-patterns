import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import {
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { hash33 } from '@takazudo/zudo-patterns-sdk/gpu-parity';
import { granularityParam, setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

type Rgb = [number, number, number];

const PATTERN_NAME = 'ctenophore-comb-pulse';
const TWO_PI = Math.PI * 2;
const HOST_PHASE_DEPTH = Math.PI;
const CARRIER_LIMIT = 6.2832;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bodyCount',
    label: 'Body Count',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'combRows',
    label: 'Comb Rows',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'flashWidth',
    label: 'Flash Width',
    min: 0.04,
    max: 0.28,
    step: 0.01,
    defaultValue: 0.12,
  },
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: -CARRIER_LIMIT,
    max: CARRIER_LIMIT,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam({ label: 'Body Granularity' }),
];

const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    // A bipolar sawtooth spans two depth units over one host loop. A half-turn
    // depth therefore traverses exactly one full 2π oral-to-aboral chase;
    // a 2π depth would traverse twice and alias the .25/.75 audit phases.
    depths: [HOST_PHASE_DEPTH],
  },
};

function fract(value: number): number {
  return value - Math.floor(value);
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge0 === edge1) return value < edge0 ? 0 : 1;
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function mixRgb(a: Rgb, b: Rgb, amount: number): Rgb {
  const t = clamp01(amount);
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

/**
 * Stable body variation shared with the GLSL
 * `hash33(vec3(index, salt, layoutSeed)).x` call. The integer hash mirror is
 * float32/uint32 exact across CPU and GPU;
 * the former sine hash amplified tiny JS-vs-GLSL precision differences into
 * unrelated oval silhouettes. Seed still changes this cyclic pattern through
 * the foreground shuffle, while the physical comb structure remains a valid
 * backend-comparison target.
 */
export function ctenophorePaletteLayoutSeed(rgb: Rgb): number {
  return Math.floor(rgb[0] / 16) * 256
    + Math.floor(rgb[1] / 16) * 16
    + Math.floor(rgb[2] / 16);
}

export function ctenophoreBodyHash(
  index: number,
  salt: number,
  layoutSeed: number,
): number {
  return hash33(index, salt, layoutSeed)[0];
}

function wrapPhase(value: number): number {
  const wrapped = value - Math.floor(value / TWO_PI) * TWO_PI;
  return Math.abs(wrapped) < 1e-12 || Math.abs(wrapped - TWO_PI) < 1e-12 ? 0 : wrapped;
}

function cyclicDistance(a: number, b: number): number {
  return Math.abs(fract(a - b + 0.5) - 0.5);
}

/**
 * Ctenophore Comb Pulse — six translucent bodies keep a stable membrane while
 * a narrow band advances from oral to aboral pole along segmented meridional
 * comb rows. Row and body offsets turn that band into a chase; phase never
 * changes the oval silhouette or globally rotates its palette.
 */
// scheme-mode: cyclic — two narrow flash slots chase over stable membrane/rib slots
export const ctenophoreCombPulse: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Ctenophore Comb Pulse',
  description:
    'Narrow two-color flashes chase directionally down segmented comb rows on six translucent oval bodies while each membrane and rib cage remains stationary.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Measured by pgen#4987 at 960x540 with 30 warmup + 120 sampled frames;
  // conservative max across the default and frozen non-default states.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./ctenophore-comb-pulse.frag?raw')
      .then((module) => module.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const bodyCount = getParam(options, paramDefs, 'bodyCount');
      const oversampleScale = getOversampleScale(options);
      const logicalWidth = options.width / oversampleScale;
      const logicalHeight = options.height / oversampleScale;
      const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
      return {
        // bodyCount is a total 2D element count, so count-based empirical MUL
        // compensation uses g² rather than a one-dimensional frequency fold.
        u_bodyCount: Math.max(1, Math.round(bodyCount * granularity * granularity)),
        u_combRows: Math.max(1, Math.round(getParam(options, paramDefs, 'combRows'))),
        u_flashWidth: getParam(options, paramDefs, 'flashWidth'),
        u_pulsePhase: getParam(options, paramDefs, 'pulsePhase'),
        u_logicalResolution: [logicalWidth, logicalHeight],
        u_logicalOffset: [
          (options.width - logicalWidth) * 0.5,
          (options.height - logicalHeight) * 0.5,
        ],
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);
    const colors = [hexToRgb(bg) as [number, number, number], ...fg];
    // The cyclic palette shuffle is already replayed exactly by the viewer GPU
    // lane. Deriving a compact integer from its first foreground gives both
    // backends the same seed-caused structural variation without attempting to
    // equate unrelated CPU-PRNG and GPU-u_seed scalar domains.
    const layoutSeed = ctenophorePaletteLayoutSeed(colors[1]);

    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const offsetX = (width - logicalWidth) * 0.5;
    const offsetY = (height - logicalHeight) * 0.5;
    const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
    const bodyCount = Math.max(
      1,
      Math.round(
        getParam(options, paramDefs, 'bodyCount')
          * granularity
          * granularity,
      ),
    );
    const combRows = Math.max(1, Math.round(getParam(options, paramDefs, 'combRows')));
    const flashWidth = getParam(options, paramDefs, 'flashWidth');
    const phaseTurn = wrapPhase(getParam(options, paramDefs, 'pulsePhase')) / TWO_PI;
    const aspect = logicalWidth / Math.max(1, logicalHeight);
    const columns = Math.max(1, Math.ceil(Math.sqrt(bodyCount * aspect)));
    const rows = Math.max(1, Math.ceil(bodyCount / columns));
    const cellWidth = logicalWidth / columns;
    const cellHeight = logicalHeight / rows;
    const image = ctx.createImageData(width, height);
    const data = image.data;

    for (let y = 0; y < height; y++) {
      const logicalY = y + 0.5 - offsetY;
      const row = Math.floor(logicalY / cellHeight);
      for (let x = 0; x < width; x++) {
        const logicalX = x + 0.5 - offsetX;
        const column = Math.floor(logicalX / cellWidth);
        const bodyIndex = row * columns + column;
        let color = colors[0];

        if (
          column >= 0 && column < columns
          && row >= 0 && row < rows
          && bodyIndex >= 0 && bodyIndex < bodyCount
        ) {
          const localX = (logicalX - (column + 0.5) * cellWidth) / (cellWidth * 0.5);
          const localY = (logicalY - (row + 0.5) * cellHeight) / (cellHeight * 0.5);
          const radiusX = 0.54 + ctenophoreBodyHash(bodyIndex, 1, layoutSeed) * 0.055;
          const radiusY = 0.78 + ctenophoreBodyHash(bodyIndex, 2, layoutSeed) * 0.075;
          const normalizedY = localY / radiusY;
          const ellipse = Math.hypot(localX / radiusX, normalizedY);
          const bodyMask = 1 - smoothstep(0.97, 1.04, ellipse);

          if (bodyMask > 0) {
            // Simulated translucency keeps the output opaque while allowing the
            // substrate to dominate the fixed membrane color.
            const innerHaze = bodyMask * (0.18 + 0.11 * clamp01(1 - ellipse));
            color = mixRgb(colors[0], colors[1], innerHaze);
            const rim = (1 - smoothstep(0.018, 0.072, Math.abs(ellipse - 1))) * bodyMask;
            color = mixRgb(color, colors[2], rim * 0.62);

            if (Math.abs(normalizedY) <= 1) {
              const envelope = Math.sqrt(Math.max(0, 1 - normalizedY * normalizedY))
                * radiusX;
              const along = (normalizedY + 1) * 0.5;
              const localPixelWidth = 2 / Math.max(1, cellWidth);
              const rowHalfWidth = Math.max(0.012, localPixelWidth * 0.55);

              for (let comb = 0; comb < combRows; comb++) {
                const rowFraction = (comb + 0.5) / combRows;
                const rowPosition = -0.82 + rowFraction * 1.64;
                const curveX = rowPosition * envelope;
                const distance = Math.abs(localX - curveX);
                const toothCoordinate = along * 13 + comb * 0.31;
                const toothDistance = Math.abs(fract(toothCoordinate) - 0.5);
                const toothMask = 1 - smoothstep(0.28, 0.44, toothDistance);
                const ribMask = (
                  1 - smoothstep(rowHalfWidth, rowHalfWidth * 2.2, distance)
                ) * bodyMask;
                const plateMask = (
                  1 - smoothstep(rowHalfWidth * 1.1, rowHalfWidth * 3.5, distance)
                ) * toothMask * bodyMask;
                const centeredRow = combRows <= 1
                  ? 0
                  : comb / (combRows - 1) - 0.5;
                // Increasing phase always increases the oral-to-aboral `along`
                // coordinate until the seamless wrap at one full turn.
                const flashCenter = fract(
                  0.18
                    + phaseTurn
                    + centeredRow * 0.14
                    + fract(bodyIndex * 0.37) * 0.08,
                );
                const flash = 1 - smoothstep(
                  flashWidth * 0.45,
                  flashWidth,
                  cyclicDistance(along, flashCenter),
                );
                color = mixRgb(color, colors[3], ribMask * 0.44);
                const flashColor = colors[4 + ((comb + bodyIndex) % 2)];
                color = mixRgb(color, flashColor, plateMask * (0.18 + flash * 0.82));
              }
            }
          }
        }

        const index = (y * width + x) * 4;
        data[index] = clampByte(color[0]);
        data[index + 1] = clampByte(color[1]);
        data[index + 2] = clampByte(color[2]);
        data[index + 3] = 255;
      }
    }

    ctx.putImageData(image, 0, 0);
  },
};
