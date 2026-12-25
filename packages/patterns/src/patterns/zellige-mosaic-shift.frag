// =============================================================================
//   zellige-mosaic-shift — zellige mosaic tile bands shifting (animated)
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
//   NO TIME MATH — motion comes from host-resolved u_mosaicShift. The host runs
//   resolveModulatedParams BEFORE buildUniforms, so it already holds the
//   per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel (same lattice + wedge, same hard floor() bucket).

uniform float u_tileK;       // tileDensity * granularity
uniform float u_mosaicShift; // host-resolved wedge rotation (neutral 0)
uniform float u_wedges;      // tessera wedges per tile
uniform float u_rowSkew;     // alternate-row stagger

const float ZMS_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 uv = (fragCoord - u_resolution * 0.5) / shortEdge;

  // Lattice coords; alternate rows staggered for the zellij interlock.
  float ly = uv.y * u_tileK;
  float row = floor(ly);
  float rowOdd = mod(mod(row, 2.0) + 2.0, 2.0);
  float lx = uv.x * u_tileK + rowOdd * u_rowSkew;

  float col = floor(lx);
  // Local position within the tile, centered.
  float fx = lx - col - 0.5;
  float fy = ly - row - 0.5;

  // Polar wedge index about the tile center.
  float angle = atan(fy, fx);
  float wedge = floor((angle / ZMS_TWO_PI + 0.5) * u_wedges + u_mosaicShift);

  // Combine tile id + wedge so neighbouring tiles differ.
  float band = wedge + col + row;
  float bucketF = band;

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(angle / ZMS_TWO_PI + 0.5));
  }

  outColor = vec4(rgb, 1.0);
}
