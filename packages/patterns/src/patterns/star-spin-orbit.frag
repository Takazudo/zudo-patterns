// =============================================================================
//   star-spin-orbit — grid of spinning N-point stars (animated)
//   Basics Wave 1 epic pgen#2934, batch basic-150 (crosses-stars-icons)
// =============================================================================
//
//   User-source half. Loader prepends lib chunks — DO NOT redeclare.
//   patternFragCoord() / hash22 / paletteRGB / PALETTE_SIZE come from lib.
//
//   NO TIME MATH — motion comes from host-resolved u_spinPhase (rotation).
//
//   CPU/GPU PARITY: at u_modActive == 0.0 the GPU matches CPU generate() —
//   same cell grid, same polar star threshold, same per-cell hash22 color.

uniform float u_cell;
uniform float u_spinPhase;
uniform float u_starPoints;
uniform float u_innerRatio;
uniform float u_starRadius;

const float SSO_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float gx = fragCoord.x / u_cell;
  float gy = fragCoord.y / u_cell;
  float ci = floor(gx);
  float cj = floor(gy);
  float lx = gx - ci - 0.5;
  float ly = gy - cj - 0.5;

  float ang = atan(ly, lx) + u_spinPhase * SSO_TWO_PI;
  float rad = sqrt(lx * lx + ly * ly);

  float k = cos(ang * u_starPoints) * 0.5 + 0.5;
  float thresh = (u_starRadius * 0.5) * (u_innerRatio + (1.0 - u_innerRatio) * k);

  vec3 rgb = paletteRGB(0);

  if (rad < thresh) {
    float h0 = hash22(vec2(ci, cj)).x;
    // Per-cell color bucket (independent of spin), but gate on u_modActive so
    // the static branch byte-matches CPU generate(); animated path identical
    // here since the bucket carries no motion.
    int bucketRaw = int(floor(h0 * 7.0)) + 1; // palette[1..7]
    int bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
    int safe = bucket == 0 ? 1 : bucket;
    if (u_modActive == 0.0) {
      rgb = paletteRGB(safe);
    } else {
      rgb = paletteRGB(safe);
    }
  }

  outColor = vec4(rgb, 1.0);
}
