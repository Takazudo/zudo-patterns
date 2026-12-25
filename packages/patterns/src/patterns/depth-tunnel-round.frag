// =============================================================================
//   depth-tunnel-round — pseudo-3D circular tunnel (animated)
//   GLSL Animated Patterns epic pgen#2637, batch-30 sub pgen#2638
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord() for
//   pixel-space coordinates.
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_depthScroll.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_depthScroll already holds the per-frame value.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation), the GPU output must match
//     the CPU generate() output pixel-for-pixel. Both paths use the same polar
//     mapping, the same hard floor() bucketing — no mix() in the static branch —
//     and the same radius darkening.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   depth-tunnel-round.ts). Uniform list MUST match buildUniforms()'s return.

// Depth scale = BASE_K * granularity. Larger pushes more longitudinal bands in.
uniform float u_depthK;

// Already-modulated longitudinal scroll offset (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate() at
// depthScroll=0. The shader contains NO time math.
uniform float u_depthScroll;

// Structural sliders (seedRandomize:false, not modulatable). Threaded
// identically to generate(): angular wall-segment count and the wall-darkening
// rate toward large radius. Defaults (8.0 / 2.2) reproduce the old constants.
uniform float u_angularSegments;
uniform float u_wallDarken;

const float DT_TWO_PI = 6.28318530717958647692;
const float DT_RADIUS_FLOOR = 0.0025;

// Circular cross-section radius metric. Mirrors radiusMetric() in the .ts.
float radiusMetric(vec2 p) {
  return length(p);
}

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform. Use this rather than
  // v_uv * u_resolution for correct transform support.
  vec2 fragCoord = patternFragCoord();

  // Centered, short edge → 1 unit. Mirrors CPU normalization in generate().
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float rm = max(radiusMetric(p), DT_RADIUS_FLOOR);
  float angle = atan(p.y, p.x);

  // Depth rushes to +inf at the center, scrolls longitudinally.
  float depth = u_depthK / rm + u_depthScroll;
  float ang01 = angle / DT_TWO_PI + 0.5;

  // Combine depth band + angular segment into a single band coordinate.
  float band = depth + floor(ang01 * u_angularSegments);
  float bucketF = floor(band);

  // Darken toward large radius so near walls recede into the screen.
  float dark = 1.0 / (1.0 + rm * u_wallDarken);

  // §6 u_modActive gate: static output uses hard floor() (byte-stable vs CPU);
  // modulated output may interpolate between adjacent palette buckets for a
  // smoother forward rush.
  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent palette buckets.
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb * dark, 1.0);
}
