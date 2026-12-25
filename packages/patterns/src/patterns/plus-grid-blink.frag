// =============================================================================
//   plus-grid-blink — grid of blinking plus signs (animated)
//   Basics Wave 1 epic pgen#2934, batch basic-150 (crosses-stars-icons)
// =============================================================================
//
//   User-source half. Loader prepends lib chunks — DO NOT redeclare.
//   patternFragCoord() / hash22 / paletteRGB / PALETTE_SIZE come from lib.
//
//   NO TIME MATH — motion comes from host-resolved u_blinkPhase.
//
//   CPU/GPU PARITY: at u_modActive == 0.0 the GPU matches CPU generate() —
//   same cell grid, same plus mask, same hard-threshold blink toggle.

uniform float u_cell;
uniform float u_blinkPhase;
uniform float u_armThickness;
uniform float u_armLength;
uniform float u_onFraction;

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
    vec2 hh = hash22(vec2(ci, cj));
    float t = hh.x + u_blinkPhase;
    float ph = t - floor(t);
    int bucketRaw = int(floor(hh.y * 7.0)) + 1; // palette[1..7]
    int bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
    int safe = bucket == 0 ? 1 : bucket;
    if (u_modActive == 0.0) {
      // Static branch — hard threshold blink, must match CPU generate().
      if (ph < u_onFraction) rgb = paletteRGB(safe);
    } else {
      // Animated branch — soft fade near the on/off edge for a smoother blink.
      float lit = 1.0 - smoothstep(u_onFraction - 0.04, u_onFraction + 0.04, ph);
      rgb = mix(paletteRGB(0), paletteRGB(safe), lit);
    }
  }

  outColor = vec4(rgb, 1.0);
}
