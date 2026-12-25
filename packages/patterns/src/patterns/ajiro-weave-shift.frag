// =============================================================================
//   ajiro-weave-shift — Japanese woven-bamboo (網代 / ajiro) plaited strips
//   with a diagonal weave shimmer (animated)
//   Batch E: Weaves, Knots & Lattice — japanese-manga (pgen#3032)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_shimmer (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   diagonal weave lattice, same hard floor() bucketing, no mix() in the static
//   branch.

// Diagonal weave shimmer phase (host-resolved over/under slide).
uniform float u_shimmer;
// Strip width in px (strip / granularity folded host-side).
uniform float u_strip;

void main() {
  vec2 fragCoord = patternFragCoord();

  float sp = max(u_strip, 1.0);
  // Two diagonal coordinates form the basketry weave lattice.
  float d1 = (fragCoord.x + fragCoord.y) / sp; // diagonal
  float d2 = (fragCoord.x - fragCoord.y) / sp; // anti-diagonal
  float a1 = d1 + u_shimmer;
  float a2 = d2 - u_shimmer;
  float c1 = floor(a1);
  float c2 = floor(a2);
  // Checkerboard parity selects which diagonal strip is "over".
  float over = mod(c1 + c2, 2.0);
  float bandF = (over < 0.5) ? c1 : c2;

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bandF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    float frac = (over < 0.5) ? fract(a1) : fract(a2);
    int i0 = int(mod(bandF, float(PALETTE_SIZE)));
    int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), frac);
  }

  outColor = vec4(rgb, 1.0);
}
