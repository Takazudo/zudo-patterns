// =============================================================================
//   hue-cycle-wash — stepped palette hue-cycling wash (animated)
//   Foundations Basics Wave 1, batch basic-141 (epic pgen#2934)
// =============================================================================
//
//   User-source half. Lib chunks are prepended — DO NOT redeclare.
//   patternFragCoord() gives pixel-space coords after the pattern-param transform.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_cyclePhase.
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU matches CPU generate() —
//   same coarse grid, same hard floor() palette bucketing.

uniform float u_cyclePhase;     // host-resolved index offset (neutral 0 = static)
uniform float u_gridDivisions;  // coarse grid divisions across the short edge
uniform float u_cycleSlope;     // palette-index advance per diagonal step
uniform float u_granularity;    // B-type zoom — folds into the cell scale

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float cells = u_gridDivisions / u_granularity;

  float gx = floor((fragCoord.x / shortEdge) * cells);
  float gy = floor((fragCoord.y / shortEdge) * cells);

  // Diagonal index plus host-resolved phase, hard bucket.
  float sel = (gx + gy) * u_cycleSlope + u_cyclePhase;
  float bucketF = floor(sel);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent palette buckets.
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(sel));
  }

  outColor = vec4(rgb, 1.0);
}
