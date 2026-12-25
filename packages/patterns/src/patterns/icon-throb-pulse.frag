// =============================================================================
//   icon-throb-pulse — grid of throbbing rounded-square icons (animated)
//   Basics Wave 1 epic pgen#2934, batch basic-150 (crosses-stars-icons)
// =============================================================================
//
//   User-source half. Loader prepends lib chunks — DO NOT redeclare.
//   patternFragCoord() / hash22 / paletteRGB / PALETTE_SIZE come from lib.
//
//   NO TIME MATH — motion comes from host-resolved u_throbPhase (size pulse).
//
//   CPU/GPU PARITY: at u_modActive == 0.0 the GPU matches CPU generate() —
//   same cell grid, same rounded-square metric, same per-cell hash22 color.

uniform float u_cell;
uniform float u_throbPhase;
uniform float u_iconSize;
uniform float u_throbAmount;
uniform float u_cornerRound;

const float ITP_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float gx = fragCoord.x / u_cell;
  float gy = fragCoord.y / u_cell;
  float ci = floor(gx);
  float cj = floor(gy);
  float lx = gx - ci - 0.5;
  float ly = gy - cj - 0.5;

  vec2 hh = hash22(vec2(ci, cj));
  float throb = cos((u_throbPhase + hh.x) * ITP_TWO_PI);
  float halfIcon = u_iconSize * 0.5 + u_throbAmount * 0.5 * throb;

  float ax = abs(lx);
  float ay = abs(ly);
  float cheb = max(ax, ay);
  float eucl = sqrt(ax * ax + ay * ay);
  float d = cheb * (1.0 - u_cornerRound) + eucl * u_cornerRound;

  vec3 rgb = paletteRGB(0);

  if (d < halfIcon) {
    int bucketRaw = int(floor(hh.y * 7.0)) + 1; // palette[1..7]
    int bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
    int safe = bucket == 0 ? 1 : bucket;
    if (u_modActive == 0.0) {
      // Static branch — per-cell color, must match CPU generate().
      rgb = paletteRGB(safe);
    } else {
      // Animated branch — color carries no motion (motion is the size throb).
      rgb = paletteRGB(safe);
    }
  }

  outColor = vec4(rgb, 1.0);
}
