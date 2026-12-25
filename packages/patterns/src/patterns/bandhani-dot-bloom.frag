// =============================================================================
//   bandhani-dot-bloom — concentric tie-dye dot rings rippling outward (animated)
//   Cultural Patterns +20 Wave 5, family indian-sea, batch basic-184 (pgen#2997)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_bloomPhase.
//   The host runs resolveModulatedParams BEFORE buildUniforms, so u_bloomPhase
//   already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same polar lattice, same hard floor() bucket,
//   no mix() in the static branch.

uniform float u_ringFreq;       // BASE_RING_FREQ * granularity
uniform float u_bloomPhase;     // host-resolved outward bloom phase (neutral 0)
uniform float u_spokes;         // angular spoke count
uniform float u_dotSize;        // dot radius fraction of cell half-size
uniform float u_ringColorRate;  // palette bands per ring

const float BDB_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float radius = length(p);
  float angle = atan(p.y, p.x);

  float ringF = radius * u_ringFreq;
  float ringIdx = floor(ringF);
  float ang01 = angle / BDB_TWO_PI + 0.5;
  float spokeF = ang01 * u_spokes;

  float ringFrac = ringF - ringIdx - 0.5;
  float spokeFrac = spokeF - floor(spokeF) - 0.5;
  float dd = sqrt(ringFrac * ringFrac + spokeFrac * spokeFrac);

  vec3 rgb;
  if (dd <= u_dotSize * 0.5) {
    float bandF = floor(ringIdx * u_ringColorRate + u_bloomPhase);
    if (u_modActive == 0.0) {
      int bucket = int(mod(bandF, float(PALETTE_SIZE)));
      bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
      rgb = paletteRGB(bucket);
    } else {
      int i0 = int(mod(bandF, float(PALETTE_SIZE)));
      int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
      i0 = clamp(i0, 0, PALETTE_SIZE - 1);
      i1 = clamp(i1, 0, PALETTE_SIZE - 1);
      rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(ringIdx * u_ringColorRate + u_bloomPhase));
    }
  } else {
    rgb = paletteRGB(0);
  }

  outColor = vec4(rgb, 1.0);
}
