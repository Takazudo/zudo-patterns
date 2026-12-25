// =============================================================================
//   sebka-diaper-scroll — sebka diaper-net lozenge field scrolling (animated)
//   Cultural Patterns +20 Wave 5, batch basic-180, sub pgen#2993 (islamic-arabesque)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms (from lib/uniforms.glsl): u_resolution, u_seed,
//     u_palette[24], v_uv, outColor, u_modActive. u_timeSec is available but
//     MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_scrollOffset. The host runs
//   resolveModulatedParams BEFORE buildUniforms, so it already holds the
//   per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel (same sheared lattice, same hard floor() bucket).

uniform float u_netK;          // netDensity * granularity
uniform float u_scrollOffset;  // host-resolved scroll (neutral 0)
uniform float u_lozengeShear;  // rhombus slant
uniform float u_netBands;      // concentric diaper rings per cell

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 uv = (fragCoord - u_resolution * 0.5) / shortEdge;

  // Sheared lattice + scroll along the shear axis.
  float sx = (uv.x + uv.y * u_lozengeShear) * u_netK + u_scrollOffset;
  float sy = (uv.y - uv.x * u_lozengeShear) * u_netK + u_scrollOffset;

  // Rhombus edge-distance metric within the cell.
  float fx = abs(sx - floor(sx) - 0.5);
  float fy = abs(sy - floor(sy) - 0.5);
  float lozenge = fx + fy;

  // Concentric diaper-ring band index.
  float bucketF = floor(lozenge * u_netBands * 2.0);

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(lozenge * u_netBands * 2.0));
  }

  outColor = vec4(rgb, 1.0);
}
