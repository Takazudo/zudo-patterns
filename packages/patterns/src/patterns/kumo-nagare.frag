// =============================================================================
//   kumo-nagare — Japanese drifting clouds (kumo 雲) scrolling sideways
//   (animated)
//   Batch F: Sky, Water & Snow — japanese-manga (pgen#3033)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts (incl. hash, noise2d, fbm) — DO NOT redeclare.
//   patternFragCoord() comes from the transform chunk. u_timeSec is available
//   but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_drift (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() — same fbm
//   cloud field (CPU mirrors lib iqint1/hash22/simplex/fbm), same hard floor()
//   bucketing, no mix() in the static branch.

// Horizontal cloud-scroll phase (host-resolved).
uniform float u_drift;
// Cloud field scale (cloudScale * granularity folded host-side).
uniform float u_cloudScale;
// Puffiness — vertical contrast of the cloud height field.
uniform float u_puffiness;

void main() {
  vec2 fragCoord = patternFragCoord();

  float minDim = max(min(u_resolution.x, u_resolution.y), 1.0);
  float nx = (fragCoord.x / minDim) * u_cloudScale + u_drift;
  float ny = (fragCoord.y / minDim) * u_cloudScale;

  // Cloud height field: 5-octave fbm scrolled horizontally by u_drift.
  float h = fbm(vec2(nx, ny), 5) * u_puffiness;
  float bucketF = floor(h * float(PALETTE_SIZE));

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(h * float(PALETTE_SIZE)));
  }

  outColor = vec4(rgb, 1.0);
}
