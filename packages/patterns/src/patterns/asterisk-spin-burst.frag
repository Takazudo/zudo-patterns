// =============================================================================
//   asterisk-spin-burst — grid of spinning asterisks (animated)
//   Basics Wave 1 epic pgen#2934, batch basic-150 (crosses-stars-icons)
// =============================================================================
//
//   User-source half. Loader prepends lib chunks — DO NOT redeclare.
//   patternFragCoord() / hash22 / paletteRGB / PALETTE_SIZE come from lib.
//
//   NO TIME MATH — motion comes from host-resolved u_spinPhase (rotation).
//
//   CPU/GPU PARITY: at u_modActive == 0.0 the GPU matches CPU generate() —
//   same cell grid, same angular spoke fold, same per-cell hash22 color.

uniform float u_cell;
uniform float u_spinPhase;
uniform float u_spokes;
uniform float u_spokeWidth;
uniform float u_spokeRadius;

const float ASB_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float gx = fragCoord.x / u_cell;
  float gy = fragCoord.y / u_cell;
  float ci = floor(gx);
  float cj = floor(gy);
  float lx = gx - ci - 0.5;
  float ly = gy - cj - 0.5;

  float rad = sqrt(lx * lx + ly * ly);
  float ang = atan(ly, lx) + u_spinPhase * ASB_TWO_PI;
  float sectorAng = ASB_TWO_PI / u_spokes;
  float folded = mod(mod(ang, sectorAng) + sectorAng, sectorAng) - sectorAng * 0.5;
  bool onSpoke = abs(folded) < u_spokeWidth && rad < u_spokeRadius * 0.5;

  vec3 rgb = paletteRGB(0);

  if (onSpoke) {
    float h0 = hash22(vec2(ci, cj)).x;
    int bucketRaw = int(floor(h0 * 7.0)) + 1; // palette[1..7]
    int bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
    int safe = bucket == 0 ? 1 : bucket;
    if (u_modActive == 0.0) {
      // Static branch — per-cell color, must match CPU generate().
      rgb = paletteRGB(safe);
    } else {
      // Animated branch — color carries no motion here (motion is rotation).
      rgb = paletteRGB(safe);
    }
  }

  outColor = vec4(rgb, 1.0);
}
