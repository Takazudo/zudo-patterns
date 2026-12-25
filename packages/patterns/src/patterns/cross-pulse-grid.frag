// =============================================================================
//   cross-pulse-grid — grid of pulsing cross glyphs (animated)
//   Basics Wave 1 epic pgen#2934, batch basic-150 (crosses-stars-icons)
// =============================================================================
//
//   User-source half. Loader prepends lib chunks (precision, uniforms,
//   transform, hash, noise2d, fbm, palette, helpers2) — DO NOT redeclare.
//   patternFragCoord() / paletteRGB / PALETTE_SIZE come from lib.
//
//   NO TIME MATH — motion comes from host-resolved u_pulsePhase.
//
//   CPU/GPU PARITY: at u_modActive == 0.0 the GPU matches CPU generate() —
//   same cell grid, same cross mask, same hard floor() wave bucketing.

uniform float u_cell;
uniform float u_pulsePhase;
uniform float u_armThickness;
uniform float u_armLength;
uniform float u_pulseLevels;

const float CPG_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float gx = fragCoord.x / u_cell;
  float gy = fragCoord.y / u_cell;
  float ci = floor(gx);
  float cj = floor(gy);
  float lx = gx - ci - 0.5;
  float ly = gy - cj - 0.5;

  float ax = abs(lx);
  float ay = abs(ly);
  bool inH = ay < u_armThickness * 0.5 && ax < u_armLength * 0.5;
  bool inV = ax < u_armThickness * 0.5 && ay < u_armLength * 0.5;

  vec3 rgb = paletteRGB(0);

  if (inH || inV) {
    float wave = 0.5 + 0.5 * cos((ci + cj) * 0.7 - u_pulsePhase * CPG_TWO_PI);
    if (u_modActive == 0.0) {
      // Static branch — hard floor() bucket, must match CPU generate().
      int levelRaw = int(min(u_pulseLevels - 1.0, floor(wave * u_pulseLevels)));
      int bucket = (((levelRaw + 1) % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
      int safe = bucket == 0 ? 1 : bucket;
      rgb = paletteRGB(safe);
    } else {
      // Animated branch — smooth mix between adjacent wave buckets.
      float lf = wave * u_pulseLevels;
      int l0 = int(floor(lf));
      int b0 = ((((l0 + 1) % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE);
      int b1 = ((((l0 + 2) % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE);
      int s0 = b0 == 0 ? 1 : b0;
      int s1 = b1 == 0 ? 1 : b1;
      rgb = mix(paletteRGB(s0), paletteRGB(s1), fract(lf));
    }
  }

  outColor = vec4(rgb, 1.0);
}
