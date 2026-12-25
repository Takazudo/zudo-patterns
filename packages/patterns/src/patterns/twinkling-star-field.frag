// =============================================================================
//   twinkling-star-field — grid of twinkling stars (animated)
//   Basics Wave 1 epic pgen#2934, batch basic-150 (crosses-stars-icons)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The loader prepends
//   standard lib chunks (precision, uniforms, transform, hash, noise2d, fbm,
//   palette, helpers2) — DO NOT redeclare. patternFragCoord() (transform chunk)
//   gives pixel-space coords; hash22 / paletteRGB / PALETTE_SIZE come from lib.
//
//   NO TIME MATH — motion comes from host-resolved u_twinklePhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() — same cell grid, same canonical hash22, same hard floor()
//   bucketing, no mix() in the static branch.

uniform float u_cell;          // px per cell = BASE_CELL / granularity
uniform float u_twinklePhase;  // host-resolved twinkle scroll, neutral 0
uniform float u_starSharpness;
uniform float u_starRadius;
uniform float u_twinkleLevels;

void main() {
  vec2 fragCoord = patternFragCoord();

  float gx = fragCoord.x / u_cell;
  float gy = fragCoord.y / u_cell;
  float ci = floor(gx);
  float cj = floor(gy);
  float lx = gx - ci - 0.5;
  float ly = gy - cj - 0.5;

  // Per-cell hash (canonical lib hash22). Channel 0 = twinkle offset.
  float h0 = hash22(vec2(ci, cj)).x;

  // 4-point star distance metric (sharpened super-ellipse).
  float ax = abs(lx);
  float ay = abs(ly);
  float d = pow(pow(ax, u_starSharpness) + pow(ay, u_starSharpness), 1.0 / u_starSharpness);

  vec3 rgb = paletteRGB(0); // background

  if (d < u_starRadius * 0.5) {
    float t = h0 + u_twinklePhase;
    float frac = t - floor(t);
    if (u_modActive == 0.0) {
      // Static branch — hard floor() bucket, must match CPU generate().
      int levelRaw = int(floor(frac * u_twinkleLevels));
      int bucketRaw = (levelRaw - (levelRaw / PALETTE_SIZE) * PALETTE_SIZE) + 1;
      int bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
      int safe = bucket == 0 ? 1 : bucket;
      rgb = paletteRGB(safe);
    } else {
      // Animated branch — smooth mix between adjacent twinkle buckets.
      float lf = frac * u_twinkleLevels;
      int l0 = int(floor(lf));
      int b0 = ((((l0 % PALETTE_SIZE) + 1) % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
      int b1 = (((((l0 + 1) % PALETTE_SIZE) + 1) % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
      int s0 = b0 == 0 ? 1 : b0;
      int s1 = b1 == 0 ? 1 : b1;
      rgb = mix(paletteRGB(s0), paletteRGB(s1), fract(lf));
    }
  }

  outColor = vec4(rgb, 1.0);
}
