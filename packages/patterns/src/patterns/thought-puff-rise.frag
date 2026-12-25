// =============================================================================
//   thought-puff-rise — outlined thought puffs rising and fading (animated)
//   Fukidashi family, animated batch #9 (pgen#3235) / epic pgen#3226
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. helpers2 provides voronoiF1F2() (Worley F1/F2 + cell hash).
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive (0.0/1.0 — gates the static byte-match branch).
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_risePhase uniform.
//
//   VISUAL:
//     A Worley F1/F2 field is sampled per pixel. The thin band where F2 − F1 is
//     small draws a puff rim; interiors and exteriors stay the base color so
//     each puff is open. u_risePhase scrolls the lattice upward; each puff's rim
//     color steps with its vertical band so puffs change tint as they rise.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate(). Both use
//     the same Worley field, edge metric, integer rim-index math, and hard rim
//     threshold — no mix() in the static branch.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   thought-puff-rise.ts). Listed in the same order as buildUniforms() returns.

// Puff density across the shorter axis (granularity folded JS-side:
// u_puffScale = puffScale * granularity). Higher = more puffs.
uniform float u_puffScale;

// Rim band width: a pixel is on the puff outline when (F2 − F1) < u_rimWidth.
uniform float u_rimWidth;

// Already-modulated vertical rise offset (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate() at risePhase=0. The
// shader contains NO time math.
uniform float u_risePhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Normalise by the shorter axis so puffs stay round at any aspect ratio
  // (guards the pgen#1467 empty-canvas class of bug at 1280x600 AND 400x400).
  float minDim = min(u_resolution.x, u_resolution.y);
  float uvx = fragCoord.x / minDim;
  float uvy = fragCoord.y / minDim;

  // Worley lattice coordinate; subtract u_risePhase from Y so the field scrolls
  // upward. Seed-INDEPENDENT on both paths (u_seed omitted) so the CPU static
  // output is byte-matchable against this u_modActive==0.0 branch.
  vec2 wp = vec2(uvx * u_puffScale, uvy * u_puffScale - u_risePhase);

  vec3 w = voronoiF1F2(wp);
  float f1 = w.x;
  float f2 = w.y;
  float cellHash = w.z;

  float edge = f2 - f1;

  // Rim index steps with the vertical band (mirrors CPU integer math exactly):
  //   rimIdx = int(cellHash*7) + ((cellBandY % 7)+7)%7 + 1;
  //   rimIdx = ((rimIdx-1) % 7 + 7) % 7 + 1;   // wrap into [1,7]
  int cellBandY = int(floor(wp.y));
  int rimIdx = int(cellHash * 7.0) + ((cellBandY % 7) + 7) % 7 + 1;
  rimIdx = ((rimIdx - 1) % 7 + 7) % 7 + 1;
  rimIdx = clamp(rimIdx, 1, PALETTE_SIZE - 1);

  vec3 base = paletteRGB(0);
  vec3 rim = paletteRGB(rimIdx);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard rim threshold, must match CPU generate() exactly.
    rgb = (edge < u_rimWidth) ? rim : base;
  } else {
    // Animated branch — soft rim falloff for a gently fading outline as puffs
    // rise. smoothstep softens the band edge; interiors stay open.
    float rimAmt = 1.0 - smoothstep(0.0, u_rimWidth, edge);
    rgb = mix(base, rim, rimAmt);
  }

  outColor = vec4(rgb, 1.0);
}
