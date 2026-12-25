// =============================================================================
//   lattice-iso — animated beaded 3D-lattice iso-slice
//   GLSL Animated Patterns epic pgen#2637, batch 35 sub pgen#2644
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   prepends standard lib chunks (precision, uniforms, transform, hash,
//   noise2d, fbm, helpers2, palette) — DO NOT redeclare. The `transform` chunk
//   provides patternFragCoord().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_slicePhase.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate() exactly.
//     Same distance-field math + clamp-on-normalized floor() bucketing (the
//     value is normalized to [0,1] so clamp — not mod — is the wrap strategy).

// Lattice density = surfaceFreq * granularity (folded JS-side).
uniform float u_freq;

// Already-modulated z-slice position in slider units. Neutral = 0 → static
// output matching CPU generate() at slicePhase=0. The shader contains NO time
// math. (Scaled by u_freq below to share field space with x,y.)
uniform float u_slicePhase;

// Lattice spacing in field-space units; z-slice period = this spacing.
const float SPACING = 1.0;
// Half cube-cell diagonal — max distance to nearest lattice point.
const float MAX_DIST = 0.86602540378443864676; // sqrt(3)/2 * SPACING

// Wrap into [-0.5, 0.5) — matches CPU wrapHalf(v) = v - floor(v + 0.5).
float wrapHalf(float v) {
  return v - floor(v + 0.5);
}

// Normalized [0,1] distance to nearest 3D lattice point. Mirrors the .ts.
float latticeField(vec3 p) {
  float dx = wrapHalf(p.x / SPACING) * SPACING;
  float dy = wrapHalf(p.y / SPACING) * SPACING;
  float dz = wrapHalf(p.z / SPACING) * SPACING;
  float d = sqrt(dx * dx + dy * dy + dz * dz);
  return min(d / MAX_DIST, 1.0);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 n = (fragCoord - u_resolution * 0.5) / shortEdge * u_freq;

  // z-slice scaled into the same field space as x,y.
  float pz = u_slicePhase * u_freq;
  float field = latticeField(vec3(n, pz));

  float f = field * float(PALETTE_SIZE);
  float bucketF = floor(f);

  // §6 u_modActive gate: static branch uses hard floor()+clamp (byte-stable vs
  // CPU; value is normalized so clamp is the wrap strategy, not mod); modulated
  // branch may interpolate between adjacent distance shells.
  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = clamp(int(bucketF), 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = clamp(int(bucketF), 0, PALETTE_SIZE - 1);
    int i1 = clamp(int(bucketF) + 1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(f));
  }

  outColor = vec4(rgb, 1.0);
}
