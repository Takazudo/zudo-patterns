// =============================================================================
//   curl-flow — divergence-free curl-noise flow field (painterly streaks)
//   GLSL Animated Patterns epic pgen#2522, sub pgen#2527
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2)
//   — DO NOT redeclare them. The `transform` chunk provides patternFragCoord();
//   `helpers2` provides curlNoise(), valueNoise(), rot2(), hsv2rgb(), etc.
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//     u_modActive (0.0/1.0 — gates palette smoothing, see §6 of authoring guide)
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_flowPhase uniform. The
//     host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_flowPhase already holds the per-frame value.
//     Never reference u_timeSec for motion.
//
//   VISUAL
//     A divergence-free curl-noise field is sampled at each pixel. We advect a
//     sample coordinate along the field for a few fixed steps, accumulating the
//     net flow direction. The streak shade is the flow direction (angle) mapped
//     to a palette bucket; flow speed modulates brightness, giving painterly
//     filaments. u_flowPhase offsets the curl-noise domain so the streaks flow.
//
//   CPU/GPU PARITY
//     When u_modActive == 0.0 (no active modulation), the GPU output mirrors the
//     CPU generate() output: hard floor() bucketing of the flow angle into the
//     palette (no mix()). When u_modActive == 1.0 the angle bucket is smoothed
//     via mix() between adjacent palette entries for fluid color transitions.

// Spatial frequency of the curl-noise field (cells across the canvas) after the
// granularity fold (= baseScale * granularity). Higher → finer filaments.
uniform float u_flowScale;

// PRE-granularity flow scale — anchors the granularity zoom about the canvas
// center (Granularity Root Point). At granularity=1 u_flowScale == u_baseFlowScale
// and the recenter term vanishes (identity-at-1, byte-matches CPU generate()).
uniform float u_baseFlowScale;

// Advection step length in field-space units. Larger → longer, smoother streaks.
uniform float u_stepLen;

// Already-modulated flow phase (resolveModulatedParams ran host-side). Offsets
// the curl-noise sampling domain so the field — and thus the streaks — flow.
// Neutral = 0 → static output matching CPU generate() at flowPhase=0. The
// shader contains NO time math.
uniform float u_flowPhase;

const float CF_PI = 3.14159265358979323846;
const float CF_TWO_PI = 6.28318530717958647692;
const int   CF_STEPS = 6;

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform. Use this rather than
  // v_uv * u_resolution for correct transform support.
  vec2 fragCoord = patternFragCoord();

  // Normalize to a square-ish field space so streaks keep proportion across
  // aspect ratios (divide both axes by the smaller dimension).
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 fieldUV = fragCoord / minDim;

  // Phase offsets the domain along a fixed diagonal so the whole field
  // translates as phase grows. The field is intentionally seed-INDEPENDENT so
  // the GPU static branch (u_modActive==0.0) is byte-matchable against the CPU
  // generate() (authoring guide §6) — neither path can share u_seed exactly, so
  // we omit it from both. Per-composition variety comes from the palette.
  vec2 phaseOff = vec2(u_flowPhase, u_flowPhase * 0.5);

  // Advect a sample point along the curl field for a few steps, accumulating
  // the net displacement so the shade reflects the integrated flow direction.
  // Anchor the granularity scale about the canvas center (Granularity Root Point):
  // recenter fieldUV by c, scale, then add back c * u_baseFlowScale. The recenter
  // term is (granularity−1)-shaped — at granularity=1 wp == fieldUV*u_flowScale
  // exactly. MUST mirror centeredCoord() in _setup.ts float-for-float.
  vec2 c = (0.5 * u_resolution) / minDim;        // canvas-center in field-uv space
  vec2 p = (fieldUV - c) * u_flowScale + c * u_baseFlowScale + phaseOff;
  vec2 acc = vec2(0.0);
  for (int i = 0; i < CF_STEPS; i++) {
    vec2 v = curlNoise(p);
    acc += v;
    p += v * u_stepLen;
  }

  // Net flow direction → angle in [0, 1); speed → brightness weight.
  float speed = length(acc) / float(CF_STEPS);
  float angle = atan(acc.y, acc.x);            // (-PI, PI]
  float aNorm = angle / CF_TWO_PI + 0.5;       // [0, 1)
  // Filament brightness: faster, more-aligned flow reads brighter.
  float bright = clamp(speed * 1.4, 0.0, 1.0);

  // Map the angle onto the palette. f is the continuous palette coordinate.
  float f = aNorm * float(PALETTE_SIZE);
  float bucketF = floor(f);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, mirrors CPU generate() floor() bucketing.
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent palette buckets for fluid
    // color transitions as the streaks flow.
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(f));
  }

  // Shade by flow speed: blend toward the background where flow is slack so the
  // bright filaments stand out against calmer regions (painterly streaks).
  vec3 bg = paletteRGB(0);
  rgb = mix(bg, rgb, 0.35 + 0.65 * bright);

  outColor = vec4(rgb, 1.0);
}
