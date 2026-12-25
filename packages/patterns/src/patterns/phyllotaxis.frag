// =============================================================================
//   phyllotaxis — golden-angle sunflower-seed spiral as a nearest-seed field
//   GLSL Animated Patterns epic pgen#2522, Wave 4 / pgen#2542
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_indexPhase.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_indexPhase already holds the per-frame value. Adding
//     it to every seed's golden-angle term rotates the spiral / drifts seeds.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation), the GPU output must match
//     the CPU generate() output: a hard nearest-seed dot test (dist <= radius →
//     seed color by ring index, else background). When u_modActive == 1.0 the
//     shader anti-aliases the dot edge with smoothstep for smoother animation.

// Spiral spacing constant `c` (r = c*sqrt(i)) as a fraction of min(w,h), after
// the granularity fold (= spacing / granularity).
uniform float u_spacing;

// Dot radius as a fraction of the local seed half-spacing.
uniform float u_dotScale;

// Already-modulated golden-angle phase offset (resolveModulatedParams ran
// host-side). Neutral = 0 → static spiral matching CPU generate() at
// indexPhase=0. The shader contains NO time math.
uniform float u_indexPhase;

// Golden angle (137.50776°) and seed count — must match phyllotaxis.ts.
const float GOLDEN_ANGLE = 2.39996322972865332;
const int   SEED_COUNT = 256;

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform.
  vec2 fragCoord = patternFragCoord();

  float minDim = min(u_resolution.x, u_resolution.y);
  float spacingPx = u_spacing * minDim;
  vec2 center = u_resolution * 0.5;

  // Dot radius in pixels: dotScale × half the inter-seed gap (≈ spacingPx*0.5).
  // Mirrors the CPU generate() formula exactly.
  float dotRadius = u_dotScale * spacingPx * 0.5;

  // ── Nearest-seed scan ──────────────────────────────────────────────────────
  // Bounded loop over the phyllotaxis seeds; keep the nearest one. This mirrors
  // the CPU nearestSeed() helper so the static branch is byte-comparable.
  int bestIndex = 0;
  float bestDist = 1.0e20;
  for (int i = 0; i < SEED_COUNT; i++) {
    float r = spacingPx * sqrt(float(i));
    float theta = float(i) * GOLDEN_ANGLE + u_indexPhase;
    vec2 seed = center + r * vec2(cos(theta), sin(theta));
    float d = distance(fragCoord, seed);
    if (d < bestDist) {
      bestDist = d;
      bestIndex = i;
    }
  }

  // Ring-index color: cycle through the 7 foreground colors (palette[1..7]).
  int colorIdx = (bestIndex - (bestIndex / 7) * 7) + 1; // (i % 7) + 1
  vec3 fg = paletteRGB(colorIdx);
  vec3 bg = paletteRGB(0);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard dot test, must match CPU generate() exactly.
    rgb = (bestDist <= dotRadius) ? fg : bg;
  } else {
    // Animated branch — anti-alias the dot edge for smoother motion.
    float aa = max(1.0, spacingPx * 0.04);
    float alpha = 1.0 - smoothstep(dotRadius - aa, dotRadius + aa, bestDist);
    rgb = mix(bg, fg, alpha);
  }

  outColor = vec4(rgb, 1.0);
}
