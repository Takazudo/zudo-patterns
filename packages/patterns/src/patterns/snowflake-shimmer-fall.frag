// =============================================================================
//   snowflake-shimmer-fall — falling shimmering snowflakes (animated)
//   Basics Wave 1 epic pgen#2934, batch basic-150 (crosses-stars-icons)
// =============================================================================
//
//   User-source half. Loader prepends lib chunks — DO NOT redeclare.
//   patternFragCoord() / hash22 / paletteRGB / PALETTE_SIZE come from lib.
//
//   NO TIME MATH — motion comes from host-resolved u_fallPhase.
//
//   CPU/GPU PARITY: at u_modActive == 0.0 the GPU matches CPU generate() —
//   same cell grid, same 6-arm fold, same hard floor() shimmer bucketing.

uniform float u_cell;
uniform float u_fallPhase;
uniform float u_armThickness;
uniform float u_armLength;
uniform float u_shimmerLevels;

const float SSF_PI = 3.14159265358979323846;

void main() {
  vec2 fragCoord = patternFragCoord();

  float gx = fragCoord.x / u_cell;
  float gy = fragCoord.y / u_cell + u_fallPhase;
  float ci = floor(gx);
  float cj = floor(gy);
  float lx = gx - ci - 0.5;
  float ly = gy - cj - 0.5;

  float ang = atan(ly, lx);
  float rad = sqrt(lx * lx + ly * ly);
  float third = SSF_PI / 3.0;
  float sector = mod(mod(ang, third) + third, third) - SSF_PI / 6.0;
  float across = abs(sin(sector) * rad);
  float along = cos(sector) * rad;
  bool onArm = across < u_armThickness * 0.5 && along < u_armLength * 0.5;

  vec3 rgb = paletteRGB(0);

  if (onArm) {
    float h1 = hash22(vec2(ci, cj)).y;
    float t = h1 + u_fallPhase;
    float frac = t - floor(t);
    if (u_modActive == 0.0) {
      // Static branch — hard floor() bucket, must match CPU generate().
      int levelRaw = int(floor(frac * u_shimmerLevels));
      int bucketRaw = (levelRaw - (levelRaw / PALETTE_SIZE) * PALETTE_SIZE) + 1;
      int bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
      int safe = bucket == 0 ? 1 : bucket;
      rgb = paletteRGB(safe);
    } else {
      // Animated branch — smooth mix between adjacent shimmer buckets.
      float lf = frac * u_shimmerLevels;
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
