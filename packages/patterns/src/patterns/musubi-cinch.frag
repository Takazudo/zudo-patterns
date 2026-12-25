// =============================================================================
//   musubi-cinch — Japanese decorative-knot (結び / musubi) lattice with a
//   cinch pulse (animated)
//   Batch E: Weaves, Knots & Lattice — japanese-manga (pgen#3032)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_cinch (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   cell-local crossing-cord distance test, same hard threshold, no smoothing in
//   the static branch.

// Cinch pulse phase (host-resolved cord-thickness pulse).
uniform float u_cinch;
// Knot cell spacing in px (cell / granularity folded host-side).
uniform float u_cell;
// Base cord half-width as a fraction of the cell.
uniform float u_cord;

const float MC_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float cs = max(u_cell, 1.0);
  // Cinch pulses the effective cord half-width between 0.4x..1.6x.
  float pulse = 1.0 + 0.6 * sin(u_cinch * MC_TWO_PI);
  float halfCord = u_cord * pulse;

  float gx = fragCoord.x / cs;
  float gy = fragCoord.y / cs;
  float ci = floor(gx);
  float cj = floor(gy);
  float lx = gx - ci - 0.5;
  float ly = gy - cj - 0.5;

  // Two crossing cord lobes (the knot): distance to each diagonal line.
  float da = abs(lx + ly);
  float db = abs(lx - ly);

  // Cord color rotates per cell so knots read distinct (PALETTE_SIZE-1 fg slots).
  float fgCount = float(PALETTE_SIZE - 1);
  float bandRaw = ci + cj + 1.0;
  int cordBucket = int(mod(bandRaw, fgCount)) + 1;
  cordBucket = clamp(cordBucket, 1, PALETTE_SIZE - 1);

  vec3 ground = paletteRGB(0);
  vec3 cordCol = paletteRGB(cordBucket);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard threshold, must match CPU generate() exactly.
    bool onCord = (da < halfCord) || (db < halfCord);
    rgb = onCord ? cordCol : ground;
  } else {
    // Animated branch — soft anti-aliased cord edge for smoother pulsing.
    float aa = 0.5 / cs;
    float mA = 1.0 - smoothstep(halfCord - aa, halfCord + aa, da);
    float mB = 1.0 - smoothstep(halfCord - aa, halfCord + aa, db);
    float m = max(mA, mB);
    rgb = mix(ground, cordCol, m);
  }

  outColor = vec4(rgb, 1.0);
}
