// =============================================================================
//   shibori-ripple — Japanese tie-dye ripple (shibori 絞り) with concentric
//   ripple motion (animated)
//   Batch F: Sky, Water & Snow — japanese-manga (pgen#3033)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_ripple (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   knot lattice, same crinkled radius, same hard floor() bucketing, no mix()
//   in the static branch.
//
//   Crinkled concentric rings radiate from a lattice of bound knot points; the
//   ring radius is perturbed by an angular cosine to crimp the rings (tie-dye).

// Radial ripple phase shifting the ring bands (host-resolved).
uniform float u_ripple;
// Knot lattice spacing in px (knotSpacing / granularity folded host-side).
uniform float u_knotSpacing;
// Ring band width in px (ringWidth / granularity folded host-side).
uniform float u_ringWidth;
// Crinkle amplitude of the ring radius (fraction of a ring width).
uniform float u_crinkle;
// Number of angular crimps per ring.
uniform float u_crimps;

void main() {
  vec2 fragCoord = patternFragCoord();

  float ks = max(u_knotSpacing, 1.0);
  float rw = max(u_ringWidth, 1.0);

  // Cell-centre knot for this lattice cell.
  float knotX = (floor(fragCoord.x / ks) + 0.5) * ks;
  float knotY = (floor(fragCoord.y / ks) + 0.5) * ks;
  float dx = fragCoord.x - knotX;
  float dy = fragCoord.y - knotY;
  float dist = sqrt(dx * dx + dy * dy);
  float ang = atan(dy, dx);

  // Crinkled radius: ring distance perturbed by an angular cosine (crimped
  // tie-dye look).
  float crinkleR = dist + u_crinkle * rw * cos(u_crimps * ang);
  // Ring band index, shifted radially by the ripple phase (breathing bloom).
  float f = crinkleR / rw + u_ripple;
  float bucketF = floor(f);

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(f));
  }

  outColor = vec4(rgb, 1.0);
}
