// =============================================================================
//   sparkle-twinkle — kira-kira sparkles twinkling on/off (emanata accent)
//   Fukidashi family, animated batch #10 / pgen#3236 (epic pgen#3226)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord(); the
//   `hash` chunk provides hash21()/hash22().
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive (0.0/1.0 — gates the static byte-match branch)
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_twinklePhase uniform. The
//     host (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms,
//     so u_twinklePhase already holds the per-frame value.
//
//   VISUAL:
//     A lattice of cells, each hosting a four-point sparkle ("kira") glyph at a
//     hash-jittered point. Each sparkle twinkles on/off on its own phase. The
//     field is intentionally seed-INDEPENDENT (u_seed omitted on BOTH paths) so
//     the CPU static output visually matches this u_modActive==0.0 branch (quantized mix; may differ ±1/255 at bucket edges).
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate(). Both use
//     the same lattice, glyph metric, twinkle envelope, and hard floor() step
//     bucketing — no mix() smoothing in the static branch.

// Sparkle lattice density (granularity folded JS-side: scale * granularity).
uniform float u_sparkleScale;

// Pre-granularity scale — anchors the granularity zoom about the canvas center.
// At granularity=1, u_sparkleScale == u_baseSparkleScale (identity-at-1).
uniform float u_baseSparkleScale;

// Sparkle glyph radius as a fraction of cell size.
uniform float u_sparkleSize;

// Already-modulated twinkle phase in radians (host-resolved). Neutral = 0.
uniform float u_twinklePhase;

const float ST_TWO_PI = 6.28318530717958647692;

// Four-point sparkle coverage at local offset (dx,dy) for glyph radius r.
float sparkleGlyph(float dx, float dy, float r) {
  float ax = abs(dx);
  float ay = abs(dy);
  float armX = ax * 3.0 + ay;   // horizontal arm: thin in y
  float armY = ay * 3.0 + ax;   // vertical arm: thin in x
  float d = min(armX, armY);
  float t = d / r;
  float cov = 1.0 - t;
  return max(cov, 0.0);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;

  // ── Granularity Root Point — scale about the canvas CENTER ────────────────
  // Mirrors centeredCoord() in generators/_setup.ts float-for-float so the
  // u_modActive==0.0 static branch visually matches the CPU twin (quantized mix; not bit-exact).
  vec2 c = (0.5 * u_resolution) / minDim;
  vec2 wp = (uv - c) * u_sparkleScale + c * u_baseSparkleScale;

  vec2 cellId = floor(wp);
  vec2 f = wp - cellId;

  // Hash-jittered sparkle center inside the cell (0.15..0.85).
  vec2 j = hash22(cellId);
  float cx = 0.15 + j.x * 0.7;
  float cy = 0.15 + j.y * 0.7;
  float cellHash = hash21(cellId);

  // Per-cell twinkle envelope, phase offset by the cell hash.
  float twArg = u_twinklePhase + cellHash * ST_TWO_PI;
  float tw = 0.5 + 0.5 * sin(twArg);
  float twinkle = tw * tw;

  // Glyph coverage at this pixel.
  float dx = f.x - cx;
  float dy = f.y - cy;
  float cov = sparkleGlyph(dx, dy, u_sparkleSize);

  // Bright color per cell from its hash (palette[1..7]).
  int brightIdx = int(cellHash * 7.0) + 1;
  brightIdx = clamp(brightIdx, 1, PALETTE_SIZE - 1);
  vec3 base = paletteRGB(0);
  vec3 bright = paletteRGB(brightIdx);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard floor() step bucketing, must match CPU generate().
    float litRaw = cov * twinkle;
    float steps = 4.0;
    float litLevel = floor(litRaw * steps) / steps;
    rgb = mix(base, bright, litLevel);
  } else {
    // Animated branch — smooth coverage + twinkle for a glowing flicker.
    float litLevel = cov * twinkle;
    rgb = mix(base, bright, litLevel);
  }

  outColor = vec4(rgb, 1.0);
}
