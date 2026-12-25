// =============================================================================
//   kasuri-flicker — Japanese ikat (絣 / kasuri) blurred-edge woven motifs with
//   a flicker shimmer (animated)
//   Batch E: Weaves, Knots & Lattice — japanese-manga (pgen#3032)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_flicker (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   per-thread sin() jitter (pure arithmetic, no hash) and the same hard
//   diamond boundary test, no smoothing in the static branch.

// Flicker shimmer phase (host-resolved per-thread edge-jitter shift).
uniform float u_flicker;
// Motif cell size in px (motif / granularity folded host-side).
uniform float u_motif;
// Edge feather amount (jitter amplitude on the diamond radius).
uniform float u_feather;
// Warp/weft thread count per motif cell.
uniform float u_threads;

const float KF_TWO_PI = 6.28318530717958647692;

// Per-thread jitter — sin of the integer thread index. Mirrors the CPU
// threadJitter() exactly (pure arithmetic) so the static frame byte-matches.
float threadJitter(float threadIdx, float flicker) {
  return 0.5 * sin(threadIdx * 1.7 + flicker * KF_TWO_PI)
       + 0.5 * sin(threadIdx * 3.1 - flicker * KF_TWO_PI * 0.5);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float ms = max(u_motif, 1.0);
  float gx = fragCoord.x / ms;
  float gy = fragCoord.y / ms;
  float ci = floor(gx);
  float cj = floor(gy);
  float lx = gx - ci - 0.5;
  float ly = gy - cj - 0.5;

  // Discrete warp/weft thread index within this cell.
  float warp = floor((lx + 0.5) * u_threads);
  float weft = floor((ly + 0.5) * u_threads);
  // Per-thread feather displaces the diamond boundary, breaking the edge.
  float jit = u_feather * threadJitter(warp + weft * 7.0 + (ci + cj) * 13.0, u_flicker);

  // Diamond (L1) distance; jittered radius gives the dappled ikat edge.
  float dia = abs(lx) + abs(ly);
  float radius = 0.34 + jit;

  // Motif color rotates per cell so the ikat field reads as repeated motifs.
  float fgCount = float(PALETTE_SIZE - 1);
  float bandRaw = ci - cj;
  int motifBucket = int(mod(bandRaw, fgCount)) + 1;
  motifBucket = clamp(motifBucket, 1, PALETTE_SIZE - 1);

  vec3 ground = paletteRGB(0);
  vec3 motifCol = paletteRGB(motifBucket);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard boundary, must match CPU generate() exactly.
    rgb = (dia < radius) ? motifCol : ground;
  } else {
    // Animated branch — soft blurred ikat edge over the feather band.
    float aa = max(u_feather, 0.5 / ms);
    float m = 1.0 - smoothstep(radius - aa, radius + aa, dia);
    rgb = mix(ground, motifCol, m);
  }

  outColor = vec4(rgb, 1.0);
}
