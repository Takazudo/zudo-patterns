// =============================================================================
//   sparkle-drift-veil — drifting veil of twinkling sparkles (animated)
//   Basics Wave 1 epic pgen#2934, batch basic-150 (crosses-stars-icons)
// =============================================================================
//
//   User-source half. Loader prepends lib chunks — DO NOT redeclare.
//   patternFragCoord() / hash22 / paletteRGB / PALETTE_SIZE come from lib.
//
//   NO TIME MATH — motion comes from host-resolved u_driftPhase.
//
//   CPU/GPU PARITY: at u_modActive == 0.0 the GPU matches CPU generate() —
//   same cell grid, same canonical hash22 scatter, same hard floor() twinkle.

uniform float u_cell;
uniform float u_driftPhase;
uniform float u_sparkleRadius;
uniform float u_sparkleDensity;
uniform float u_twinkleLevels;

void main() {
  vec2 fragCoord = patternFragCoord();

  float gx = fragCoord.x / u_cell;
  float gy = fragCoord.y / u_cell - u_driftPhase;
  float ci = floor(gx);
  float cj = floor(gy);
  float lx = gx - ci;
  float ly = gy - cj;

  vec2 h = hash22(vec2(ci, cj));
  vec2 h2 = hash22(vec2(ci + 17.0, cj + 91.0));
  float hd = h2.x;
  float ht = h2.y;

  vec3 rgb = paletteRGB(0);

  if (hd < u_sparkleDensity) {
    float dx = lx - h.x;
    float dy = ly - h.y;
    float dist = sqrt(dx * dx + dy * dy);
    if (dist < u_sparkleRadius) {
      if (u_modActive == 0.0) {
        // Static branch — hard floor() bucket, must match CPU generate().
        int levelRaw = int(floor(ht * u_twinkleLevels));
        int bucket = ((((levelRaw % PALETTE_SIZE) + 1) % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
        int safe = bucket == 0 ? 1 : bucket;
        rgb = paletteRGB(safe);
      } else {
        // Animated branch — smooth mix between adjacent twinkle buckets.
        float lf = ht * u_twinkleLevels;
        int l0 = int(floor(lf));
        int b0 = ((((l0 % PALETTE_SIZE) + 1) % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
        int b1 = (((((l0 + 1) % PALETTE_SIZE) + 1) % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
        int s0 = b0 == 0 ? 1 : b0;
        int s1 = b1 == 0 ? 1 : b1;
        rgb = mix(paletteRGB(s0), paletteRGB(s1), fract(lf));
      }
    }
  }

  outColor = vec4(rgb, 1.0);
}
