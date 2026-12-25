// =============================================================================
//   dream-cloud-float — outlined dream clouds drifting sideways (animated)
//   Fukidashi family, animated batch #9 (pgen#3235) / epic pgen#3226
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord() for
//   pixel-space coordinates; the `helpers2` chunk provides voronoiF1F2()
//   (Worley F1/F2 + cell hash).
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive (0.0/1.0 — gates the static byte-match branch)
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_driftPhase uniform. The
//     host (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms,
//     so u_driftPhase already holds the per-frame value.
//
//   VISUAL:
//     A Worley F1/F2 field is sampled per pixel. The thin band where F2 − F1 is
//     small draws a cloud rim; interiors and exteriors stay the base color so
//     each cloud is open. u_driftPhase scrolls the lattice horizontally.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match the CPU generate()
//     output. Both paths use the same Worley field, the same edge metric, and
//     the same hard rim threshold — no mix() in the static branch.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   dream-cloud-float.ts). Listed in the same order as buildUniforms() returns.

// Cloud density across the shorter axis (granularity folded JS-side:
// u_cloudScale = cloudScale * granularity). Higher = more clouds.
uniform float u_cloudScale;

// Rim band width: a pixel is on the cloud outline when (F2 − F1) < u_rimWidth.
uniform float u_rimWidth;

// Already-modulated horizontal drift offset (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate() at
// driftPhase=0. The shader contains NO time math.
uniform float u_driftPhase;

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform.
  vec2 fragCoord = patternFragCoord();

  // Normalise by the shorter axis so clouds stay round at any aspect ratio
  // (guards the pgen#1467 empty-canvas class of bug at 1280x600 AND 400x400).
  float minDim = min(u_resolution.x, u_resolution.y);
  float uvx = fragCoord.x / minDim;
  float uvy = fragCoord.y / minDim;

  // Worley lattice coordinate, scaled then drifted horizontally. Mirrors the
  // CPU twin float-for-float. The field is intentionally seed-INDEPENDENT on
  // both paths (u_seed omitted) so the CPU generate() static output is
  // byte-matchable against this u_modActive==0.0 branch.
  vec2 wp = vec2(uvx * u_cloudScale + u_driftPhase, uvy * u_cloudScale);

  // F1 distance, F2 distance, and a [0,1) hash of the nearest (F1) cell.
  vec3 w = voronoiF1F2(wp);
  float f1 = w.x;
  float f2 = w.y;
  float cellHash = w.z;

  // Boundary metric: small near cell borders (the cloud rim).
  float edge = f2 - f1;

  // Rim color per cell from its hash (palette[1..7]).
  int rimIdx = int(cellHash * 7.0) + 1;
  rimIdx = clamp(rimIdx, 1, PALETTE_SIZE - 1);
  vec3 base = paletteRGB(0);
  vec3 rim = paletteRGB(rimIdx);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard rim threshold, must match CPU generate() exactly.
    // Inside the rim band → rim color; interior + exterior → open base color.
    rgb = (edge < u_rimWidth) ? rim : base;
  } else {
    // Animated branch — soft rim falloff for a gently glowing outline as the
    // clouds drift. smoothstep softens the band edge; interiors stay open.
    float rimAmt = 1.0 - smoothstep(0.0, u_rimWidth, edge);
    rgb = mix(base, rim, rimAmt);
  }

  outColor = vec4(rgb, 1.0);
}
