// =============================================================================
//   tama-glow — Japanese linked-jewels (玉 / tama) rows of beads/orbs with a
//   glow pulse (animated)
//   Batch E: Weaves, Knots & Lattice — japanese-manga (pgen#3032)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_glow (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   cell-local radial ring bucketing, same hard floor(), no mix() in the static
//   branch.

// Glow pulse phase (host-resolved ring-offset push).
uniform float u_glow;
// Bead cell spacing in px (bead / granularity folded host-side).
uniform float u_bead;
// Number of glow rings per bead.
uniform float u_rings;

void main() {
  vec2 fragCoord = patternFragCoord();

  float bs = max(u_bead, 1.0);
  float radius = 0.46; // bead radius in cell units

  float gx = fragCoord.x / bs;
  float gy = fragCoord.y / bs;
  float lx = gx - floor(gx) - 0.5;
  float ly = gy - floor(gy) - 0.5;
  float dist = sqrt(lx * lx + ly * ly);

  float fgCount = float(PALETTE_SIZE - 1);

  vec3 rgb;
  if (dist > radius) {
    rgb = paletteRGB(0); // ground between beads
  } else {
    // Map radial distance to a glow ring; glow pushes rings outward.
    float r = (dist / radius) * u_rings - u_glow;
    float ringF = floor(r);
    if (u_modActive == 0.0) {
      // Static branch — hard bucket, must match CPU generate() exactly.
      int bucket = int(mod(ringF, fgCount)) + 1;
      bucket = clamp(bucket, 1, PALETTE_SIZE - 1);
      rgb = paletteRGB(bucket);
    } else {
      // Animated branch — smooth mix between adjacent ring buckets.
      int i0 = int(mod(ringF, fgCount)) + 1;
      int i1 = int(mod(ringF + 1.0, fgCount)) + 1;
      i0 = clamp(i0, 1, PALETTE_SIZE - 1);
      i1 = clamp(i1, 1, PALETTE_SIZE - 1);
      rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(r));
    }
  }

  outColor = vec4(rgb, 1.0);
}
