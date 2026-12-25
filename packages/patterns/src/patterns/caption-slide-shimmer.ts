/**
 * caption-slide-shimmer — caption boxes shimmering / sliding.
 *
 * Fukidashi family, animated pop/bounce batch #7 / pgen#3233 (epic pgen#3226).
 *
 * Stacked rows of wide rounded caption bars with OPEN interiors (only the box
 * outline is painted). A diagonal shimmer highlight slides across the bars: the
 * slide phase shifts the highlight band so a glint travels over the captions.
 * The outline ink color is picked per-row from the palette; when the shimmer
 * band passes a row's stroke brightens.
 *
 * Motion comes entirely from the host-resolved `slidePhase` param — the shader
 * and generate() contain NO time math. At slidePhase=0 (neutral) the CPU
 * generate() output matches the GPU u_modActive==0.0 branch. The static stroke
 * blend is done in normalized [0,1] space (mirroring paletteRGB + mix) and then
 * converted to 8-bit with the same round(clamp(v,0,1)*255) the GPU framebuffer
 * uses, and every intermediate is run through Math.fround in shader order, so
 * the static fallback byte-matches the GPU static branch.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';
import { hash21 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'caption-slide-shimmer';
const PI = 3.14159265358979323846;

const paramDefs: ParamDef[] = [
  // Base caption row height in pixels (before granularity fold).
  {
    type: 'slider',
    key: 'rowHeight',
    label: 'Caption Height',
    min: 50,
    max: 200,
    step: 10,
    defaultValue: 100,
  },
  // Caption bar half-height as a fraction of the row half-size.
  {
    type: 'slider',
    key: 'barHeight',
    label: 'Bar Thickness',
    min: 0.3,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.62,
  },
  // Outline ring half-thickness as a fraction of the bar extent.
  {
    type: 'slider',
    key: 'outline',
    label: 'Outline Width',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.16,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Slide phase in radians. Host pre-resolves modulation into this value. The
  // shader contains NO time math. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'slidePhase',
    label: 'Slide Phase',
    min: -6.28318530717958647692,
    max: 6.28318530717958647692,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps slidePhase over one full 2π cycle per 4s loop. The
 * integer rate guarantees a seamless loop; depth 2π = the shimmer band travels
 * exactly one full period across each row per loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  slidePhase: {
    paramKey: 'slidePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [6.28318530717958647692],
  },
};

// scheme-mode: semantic — palette[0] is the open background, palette[1..7] ink.
export const captionSlideShimmer: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Caption Slide Shimmer',
  description:
    'Stacked rows of wide outlined caption boxes with a glint of light that slides across them — empty interiors leave room for caption text or a photo strip behind.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel arithmetic, one hash call, no loops / fbm.
  perfScore: {
    reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 2.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./caption-slide-shimmer.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — the dispatcher passes rand:()=>0.
      // Higher granularity → shorter rows (more captions).
      const granularity = getParam(options, paramDefs, 'granularity');
      const rowHeight = getParam(options, paramDefs, 'rowHeight');
      const barHeight = getParam(options, paramDefs, 'barHeight');
      const outline = getParam(options, paramDefs, 'outline');
      const slidePhase = getParam(options, paramDefs, 'slidePhase');

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_row: rowHeight / granularity, // granularity folded here
        u_barHeight: barHeight,
        u_outline: outline,
        u_slidePhase: slidePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    // Granularity — lint scans this body for 'granularity'.
    const granularity = getParam(options, paramDefs, 'granularity');
    const row = fr(getParam(options, paramDefs, 'rowHeight') / granularity);
    const barHeight = fr(getParam(options, paramDefs, 'barHeight'));
    const outline = fr(getParam(options, paramDefs, 'outline'));

    // Motion param: read straight from params (default 0). At slidePhase=0 this
    // is the static frame matching the GPU u_modActive==0.0 branch.
    const slidePhase = fr(getParam(options, paramDefs, 'slidePhase'));

    // Palette in normalized [0,1] floats (mirrors paletteRGB in the shader).
    const paletteSize = 8;
    const colors255: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors255.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const colorsN: [number, number, number][] = colors255.map(
      ([r, g, b]) => [fr(r / 255), fr(g / 255), fr(b / 255)] as [number, number, number],
    );
    const [bn0r, bn0g, bn0b] = colorsN[0];

    const colW = fr(row * 2.0);
    const inner = fr(1.0 - outline);

    // GPU framebuffer 8-bit conversion: round(clamp(v,0,1)*255).
    const to8 = (v: number): number => {
      const c = v < 0 ? 0 : v > 1 ? 1 : v;
      return Math.round(fr(c * 255));
    };

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // Row index + local Y (constant across the scanline).
      const rowFv = fr(y / row);
      const rowId = Math.floor(rowFv);
      const localY = fr(fr(fr(rowFv - Math.floor(rowFv)) * 2.0) - 1.0);
      const dy = fr(Math.abs(localY) / barHeight);

      // Per-row ink color (palette[1..7]).
      const rowHash = hash21(rowId, 7);
      let baseIdx = Math.floor(fr(rowHash * 7)) + 1;
      if (baseIdx < 1) baseIdx = 1;
      if (baseIdx > paletteSize - 1) baseIdx = paletteSize - 1;
      const [inr, ing, inb] = colorsN[baseIdx];

      for (let x = 0; x < width; x++) {
        const colFv = fr(x / colW);
        const localX = fr(fr(fr(colFv - Math.floor(colFv)) * 2.0) - 1.0);

        // Capsule SDF (wide rounded box). Mirror shader float order.
        const dx = fr(fr(Math.max(fr(Math.abs(localX) - 0.7), 0.0)) / 0.3);
        const radial = Math.max(dx, dy);

        // Sliding shimmer band.
        const diag = fr(localX + fr(rowId * 0.5));
        const shimmer = fr(
          0.5 + fr(0.5 * fr(Math.cos(fr(fr(diag * PI) - slidePhase)))),
        );

        const onRing = radial <= 1.0 && radial >= inner;

        const idx = (y * width + x) * 4;
        if (onRing) {
          // Static stroke: glint swaps to a half-white blend of the ink.
          const glint = shimmer >= 0.75;
          let sr = inr;
          let sg = ing;
          let sb = inb;
          if (glint) {
            // mix(ink, vec3(1.0), 0.5) per channel, in normalized space.
            sr = fr(inr + fr(fr(1.0 - inr) * 0.5));
            sg = fr(ing + fr(fr(1.0 - ing) * 0.5));
            sb = fr(inb + fr(fr(1.0 - inb) * 0.5));
          }
          data[idx] = to8(sr);
          data[idx + 1] = to8(sg);
          data[idx + 2] = to8(sb);
        } else {
          data[idx] = to8(bn0r);
          data[idx + 1] = to8(bn0g);
          data[idx + 2] = to8(bn0b);
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
