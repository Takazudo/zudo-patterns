// =============================================================================
//   higaki-drift — Japanese cypress-fence weave (檜垣 / higaki) zigzag plaited
//   fence with a diagonal weave drift (animated)
//   Batch E: Weaves, Knots & Lattice — japanese-manga (pgen#3032)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_drift (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   triangle-wave zigzag field, same hard floor() bucketing, no mix() in the
//   static branch.

// Diagonal weave drift phase (host-resolved band slide).
uniform float u_drift;
// Band width in px (band / granularity folded host-side).
uniform float u_band;
// Zigzag steepness (chevron amplitude in band units).
uniform float u_zig;

void main() {
  vec2 fragCoord = patternFragCoord();

  float bw = max(u_band, 1.0);
  float u = fragCoord.x / bw;
  float v = fragCoord.y / bw;

  // Triangle wave on x makes the zigzag chevron of a higaki fence; drift
  // carries the weave along the band axis. mod(u, 2.0) is always >= 0 for
  // bw > 0, matching the CPU positive-modulo idiom.
  float tri = abs(mod(u, 2.0) - 1.0); // 0..1 zigzag
  float coord = v + u_zig * tri + u_drift;
  float bandF = floor(coord);

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bandF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bandF, float(PALETTE_SIZE)));
    int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(coord));
  }

  outColor = vec4(rgb, 1.0);
}
