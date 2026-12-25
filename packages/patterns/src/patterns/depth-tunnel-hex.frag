// =============================================================================
//   depth-tunnel-hex — pseudo-3D hexagonal tunnel (animated)
//   GLSL Animated Patterns epic pgen#2637, batch-30 sub pgen#2638
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_depthScroll.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate()
//     pixel-for-pixel. Same polar mapping, same hard floor() bucketing (no
//     mix() in the static branch), same radius darkening.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   depth-tunnel-hex.ts). Uniform list MUST match buildUniforms()'s return.

// Depth scale = BASE_K * granularity.
uniform float u_depthK;

// Already-modulated longitudinal scroll offset. Neutral = 0 → static output
// matching CPU generate() at depthScroll=0. The shader contains NO time math.
uniform float u_depthScroll;

// Structural sliders (seedRandomize:false, not modulatable), threaded identically
// to generate(). Defaults (8.0 / 2.2) reproduce the old constants.
uniform float u_angularSegments;
uniform float u_wallDarken;

const float DT_TWO_PI = 6.28318530717958647692;
const float DT_RADIUS_FLOOR = 0.0025;
const float DT_HEX_COS = 0.5;
const float DT_HEX_SIN = 0.8660254037844386;

// Hexagonal cross-section radius metric (max abs projection over 3 axes 60°
// apart). Mirrors radiusMetric() in the .ts.
float radiusMetric(vec2 p) {
  float a0 = abs(p.x);
  float a1 = abs(p.x * DT_HEX_COS + p.y * DT_HEX_SIN);
  float a2 = abs(p.x * -DT_HEX_COS + p.y * DT_HEX_SIN);
  return max(a0, max(a1, a2));
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float rm = max(radiusMetric(p), DT_RADIUS_FLOOR);
  float angle = atan(p.y, p.x);

  float depth = u_depthK / rm + u_depthScroll;
  float ang01 = angle / DT_TWO_PI + 0.5;
  float band = depth + floor(ang01 * u_angularSegments);
  float bucketF = floor(band);

  float dark = 1.0 / (1.0 + rm * u_wallDarken);

  // §6 u_modActive gate: static = hard floor() (byte-stable vs CPU);
  // modulated = smooth mix between adjacent palette buckets.
  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb * dark, 1.0);
}
