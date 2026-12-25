// =============================================================================
//   parallax-dots — depth-layered parallax dot field (animated)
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
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_scroll already holds the per-frame value.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate(). Both
//     paths composite the same fixed LAYER_COUNT depth layers back-to-front
//     with the same grid/dot/jitter math; the static branch adds no smoothing.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in the .ts).

// Nearest-layer dot-grid cell size in px (= BASE_CELL / granularity).
uniform float u_baseCell;

// Already-modulated scroll offset in px (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate(). NO time math here.
uniform float u_scroll;

// Structural sliders (seedRandomize:false, not modulatable). Threaded
// identically to generate(): dot radius as a fraction of cell size, and the
// depth spread between nearest and farthest layer. Defaults (0.32 / 0.75)
// reproduce the old constants.
uniform float u_dotRadius;
uniform float u_depthSpread;

const int PD_LAYER_COUNT = 5;

// Depth ∈ (1-spread, 1]: layer 0 nearest, last farthest. Mirrors CPU layerDepth().
float pdDepth(int layer) {
  return 1.0 - (float(layer) / float(PD_LAYER_COUNT)) * u_depthSpread;
}

// Match the CPU sin-based hash exactly for byte parity in the static branch.
float pdHash(float x, float y) {
  float s = sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - floor(s);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float px = fragCoord.x;
  float py = fragCoord.y;

  vec3 bg = paletteRGB(0);
  vec3 col = bg;

  // Composite back-to-front: farthest first, nearest last.
  for (int li = PD_LAYER_COUNT - 1; li >= 0; li--) {
    float depth = pdDepth(li);
    float cell = u_baseCell * depth;
    float dotR = cell * u_dotRadius;
    float sx = u_scroll * depth;

    float lx = px + sx;
    float ly = py - sx * 0.4;

    float cx = floor(lx / cell);
    float cy = floor(ly / cell);
    float jx = (pdHash(cx + float(li) * 13.0, cy) - 0.5) * cell * 0.4;
    float jy = (pdHash(cx, cy + float(li) * 7.0) - 0.5) * cell * 0.4;
    float ccx = (cx + 0.5) * cell + jx;
    float ccy = (cy + 0.5) * cell + jy;
    float dx = lx - ccx;
    float dy = ly - ccy;
    float dist = sqrt(dx * dx + dy * dy);

    float fog = depth;
    int ci = 1 + (li - (li / (PALETTE_SIZE - 1)) * (PALETTE_SIZE - 1));
    vec3 c = paletteRGB(ci);
    vec3 layerCol = mix(bg, c, fog);

    // §6 u_modActive gate: static branch uses a hard step (byte-stable vs CPU);
    // modulated branch may antialias the dot edge for smoother motion.
    if (u_modActive == 0.0) {
      if (dist < dotR) {
        col = layerCol;
      }
    } else {
      float a = 1.0 - smoothstep(dotR - 1.5, dotR + 1.5, dist);
      col = mix(col, layerCol, a);
    }
  }

  outColor = vec4(col, 1.0);
}
