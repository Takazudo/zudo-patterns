// =============================================================================
//   parallax-ribbons — translucent wavy ribbons in parallax depth (animated)
//   GLSL Animated Patterns epic pgen#2637, batch 37 sub pgen#2646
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_scroll.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate(). Both
//     composite the same fixed LAYER_COUNT sine-ribbon layers back-to-front
//     with identical alpha math. The animated branch may soften edges further.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in the .ts).

// Nearest-ribbon undulation wavelength in px (= BASE_WAVELEN / granularity).
uniform float u_waveLen;

// Already-modulated scroll offset in px. Neutral = 0 → static. NO time math.
uniform float u_scroll;

// Structural sliders (seedRandomize:false, not modulatable). Threaded
// identically to generate(): undulation amplitude (fraction of height) and
// depth spread. Defaults (0.18 / 0.78) reproduce the old constants.
uniform float u_waveAmplitude;
uniform float u_depthSpread;

const int PR_LAYER_COUNT = 6;
const float PR_TWO_PI = 6.28318530717958647692;

float prDepth(int layer) {
  return 1.0 - (float(layer) / float(PR_LAYER_COUNT)) * u_depthSpread;
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float px = fragCoord.x;
  float py = fragCoord.y;
  float H = u_resolution.y;

  vec3 col = paletteRGB(0);

  for (int li = PR_LAYER_COUNT - 1; li >= 0; li--) {
    float depth = prDepth(li);
    float sx = u_scroll * depth;
    float k = PR_TWO_PI / u_waveLen;
    float amp = H * u_waveAmplitude * depth;
    float baseY = H * (0.15 + 0.7 * (float(li) / float(PR_LAYER_COUNT - 1)));
    float phase = float(li) * 1.7;
    float centerY = baseY + amp * sin((px + sx) * k + phase);
    float halfT = 18.0 + 26.0 * depth;
    float d = abs(py - centerY);

    int ci = 1 + (li - (li / (PALETTE_SIZE - 1)) * (PALETTE_SIZE - 1));
    vec3 c = paletteRGB(ci);

    // §6 u_modActive gate: static branch mirrors the CPU hard band + linear
    // alpha exactly; the modulated branch adds a smoothstep soft edge.
    if (u_modActive == 0.0) {
      if (d < halfT) {
        float edge = 1.0 - d / halfT;
        float alpha = edge * (0.35 + 0.5 * depth);
        col = mix(col, c, alpha);
      }
    } else {
      float edge = 1.0 - smoothstep(0.0, halfT, d);
      float alpha = edge * (0.35 + 0.5 * depth);
      col = mix(col, c, alpha);
    }
  }

  outColor = vec4(col, 1.0);
}
