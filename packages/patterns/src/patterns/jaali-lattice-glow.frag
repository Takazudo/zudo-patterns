// =============================================================================
//   jaali-lattice-glow — pierced Mughal jaali lattice glowing color (animated)
//   Cultural Patterns +20 Wave 5, family indian-sea
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   prepends standard lib chunks (precision, uniforms, transform, hash, noise2d,
//   fbm, palette, helpers2) — DO NOT redeclare. The `transform` chunk provides
//   patternFragCoord() for pixel-space coordinates.
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_glowPhase.
//   The host runs resolveModulatedParams BEFORE buildUniforms, so u_glowPhase
//   already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same pierced lattice, same hard floor() bucket,
//   no mix() in the static branch.

uniform float u_cells;        // BASE_CELLS * granularity
uniform float u_glowPhase;    // host-resolved diagonal glow phase (neutral 0)
uniform float u_apertureSize; // aperture radius fraction of cell half-size
uniform float u_latticeBar;   // lattice bar thickness fraction of cell half-size
uniform float u_colorRate;    // palette bands per cell

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 uv = (fragCoord / shortEdge) * u_cells;

  float cxIdx = floor(uv.x);
  float cyIdx = floor(uv.y);
  float fx = uv.x - cxIdx;
  float fy = uv.y - cyIdx;

  float lx = fx - 0.5;
  float ly = fy - 0.5;
  float dCircle = sqrt(lx * lx + ly * ly);
  float dStar = (abs(lx) + abs(ly)) * 0.70710678;
  float dAperture = min(dCircle, dStar);

  bool insideAperture =
    dAperture <= u_apertureSize && dAperture >= u_latticeBar * 0.5;

  vec3 rgb;
  if (insideAperture) {
    float bandF = floor((cxIdx + cyIdx) * u_colorRate + u_glowPhase);
    if (u_modActive == 0.0) {
      int bucket = int(mod(bandF, float(PALETTE_SIZE)));
      bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
      rgb = paletteRGB(bucket);
    } else {
      int i0 = int(mod(bandF, float(PALETTE_SIZE)));
      int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
      i0 = clamp(i0, 0, PALETTE_SIZE - 1);
      i1 = clamp(i1, 0, PALETTE_SIZE - 1);
      rgb = mix(paletteRGB(i0), paletteRGB(i1),
                fract((cxIdx + cyIdx) * u_colorRate + u_glowPhase));
    }
  } else {
    rgb = paletteRGB(0);
  }

  outColor = vec4(rgb, 1.0);
}
