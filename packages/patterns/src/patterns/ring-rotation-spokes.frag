// =============================================================================
//   ring-rotation-spokes — radial spokes/arc rings spinning about center (animated)
//   Basics Wave 1 — circles-rings batch basic-149 (epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by the loader — DO NOT redeclare. patternFragCoord() comes from
//   the `transform` chunk.
//
//   Standard uniforms available: u_resolution, u_seed, u_palette[24], v_uv,
//   outColor, u_modActive. u_timeSec exists but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_spinPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same polar mapping, same hard floor() spoke +
//   ring bucketing.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   ring-rotation-spokes.ts). Uniform list MUST match buildUniforms()'s return.

// Number of angular spokes around the wheel.
uniform float u_spokeCount;

// Already-modulated rotation phase in turns (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate() at spinPhase=0.
uniform float u_spinPhase;

// Concentric arc ring count across the short half-edge (= ringCount * granularity).
uniform float u_ringScale;

const float RRS_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float halfEdge = shortEdge * 0.5;
  vec2 p = fragCoord - u_resolution * 0.5;

  float r = length(p) / halfEdge;
  float angle = atan(p.y, p.x);

  float ang01 = angle / RRS_TWO_PI + 0.5 - u_spinPhase;
  float spokeIdx = floor(ang01 * u_spokeCount);
  float ringIdx = floor(r * u_ringScale);

  float bucketF = spokeIdx + ringIdx;
  int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  // Adjacent spoke for the animated cross-fade.
  float bucket2F = floor((ang01 + 1.0 / u_spokeCount) * u_spokeCount) + ringIdx;
  int bucket2 = int(mod(bucket2F, float(PALETTE_SIZE)));
  bucket2 = clamp(bucket2, 0, PALETTE_SIZE - 1);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard spoke/ring tile, must match CPU generate() exactly.
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — soft seam between adjacent spokes for a smoother spin.
    float seam = fract(ang01 * u_spokeCount);
    rgb = mix(paletteRGB(bucket), paletteRGB(bucket2), smoothstep(0.85, 1.0, seam));
  }

  outColor = vec4(rgb, 1.0);
}
