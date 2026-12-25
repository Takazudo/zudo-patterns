// =============================================================================
//   guilloche-flow — interwoven guilloche ribbons flowing sideways (animated)
//   Cultural Patterns +20 Wave 5, classical-heritage family, sub pgen#3001
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   prepends standard lib chunks — DO NOT redeclare. The `transform` chunk
//   provides patternFragCoord() for pixel-space coordinates.
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_flow.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate()
//     pixel-for-pixel. Both paths use the same ribbon argument, the same nearer-
//     ribbon distance, and the same hard floor() bucketing — no mix() in the
//     static branch.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   guilloche-flow.ts). Uniform list MUST match buildUniforms()'s return.

// Ribbon rows down the canvas = 4 * granularity.
uniform float u_rows;

// Already-modulated horizontal flow phase (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate() at flow=0.
// NO time math.
uniform float u_flow;

// Structural sliders (seedRandomize:false, not modulatable): wave count across
// the width and the ribbon amplitude.
uniform float u_waves;
uniform float u_amplitude;

const float GF_TWO_PI = 6.28318530717958647692;
const float GF_PI = 3.14159265358979323846;

// Distance from normalized y to the nearer of two interlaced sine ribbons.
// Mirrors ribbonDistance() in the .ts.
float ribbonDistance(float nx, float ny, float waves, float amplitude, float flow) {
  float arg = nx * waves * GF_TWO_PI + flow * GF_TWO_PI;
  float yA = 0.5 + amplitude * sin(arg);
  float yB = 0.5 + amplitude * sin(arg + GF_PI);
  return min(abs(ny - yA), abs(ny - yB));
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);

  float rowF = (fragCoord.y / shortEdge) * u_rows;
  float ny = rowF - floor(rowF);
  float nx = fragCoord.x / u_resolution.x;

  float dist = ribbonDistance(nx, ny, u_waves, u_amplitude, u_flow);
  float band = floor(dist * 16.0) + floor(rowF);
  float bucketF = band;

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(dist * 16.0));
  }

  outColor = vec4(rgb, 1.0);
}
