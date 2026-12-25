// =============================================================================
//   parallax-confetti — confetti shards in parallax depth (animated)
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
//     composite the same fixed LAYER_COUNT shard-grid layers back-to-front
//     with identical rotated-rect / fog math; the static branch has no smoothing.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in the .ts).

// Nearest-layer confetti grid cell size in px (= BASE_CELL / granularity).
uniform float u_baseCell;

// Already-modulated scroll offset in px. Neutral = 0 → static. NO time math.
uniform float u_scroll;

// Structural sliders (seedRandomize:false, not modulatable). Threaded
// identically to generate(): shard size multiplier and depth spread. Defaults
// (1.0 / 0.75) reproduce the old constants.
uniform float u_shardScale;
uniform float u_depthSpread;

const int PC_LAYER_COUNT = 5;

float pcDepth(int layer) {
  return 1.0 - (float(layer) / float(PC_LAYER_COUNT)) * u_depthSpread;
}

float pcHash(float x, float y) {
  float s = sin(x * 91.7 + y * 47.3) * 43758.5453123;
  return s - floor(s);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float px = fragCoord.x;
  float py = fragCoord.y;

  vec3 bg = paletteRGB(0);
  vec3 col = bg;

  for (int li = PC_LAYER_COUNT - 1; li >= 0; li--) {
    float depth = pcDepth(li);
    float cell = u_baseCell * depth;
    float sx = u_scroll * depth;
    float lx = px + sx * 0.5;
    float ly = py + sx;

    float cx = floor(lx / cell);
    float cy = floor(ly / cell);
    float h0 = pcHash(cx + float(li) * 31.0, cy + float(li) * 19.0);
    float jx = (pcHash(cx + 5.0, cy) - 0.5) * cell * 0.5;
    float jy = (pcHash(cx, cy + 9.0) - 0.5) * cell * 0.5;
    float ccx = (cx + 0.5) * cell + jx;
    float ccy = (cy + 0.5) * cell + jy;
    float hw = cell * (0.10 + 0.10 * h0) * u_shardScale;
    float hh = cell * (0.04 + 0.05 * h0) * u_shardScale;
    float ang = h0 * 6.28318530717958647692;
    float ca = cos(ang);
    float sa = sin(ang);
    float dx = lx - ccx;
    float dy = ly - ccy;
    float rx = dx * ca + dy * sa;
    float ry = -dx * sa + dy * ca;

    float fog = depth;
    int ci = 1 + (int(floor(h0 * 7.0)) - (int(floor(h0 * 7.0)) / (PALETTE_SIZE - 1)) * (PALETTE_SIZE - 1));
    vec3 c = paletteRGB(ci);
    vec3 layerCol = mix(bg, c, fog);

    // §6 u_modActive gate: static branch uses a hard rect test (byte-stable vs
    // CPU); modulated branch antialiases the shard edge for smoother motion.
    if (u_modActive == 0.0) {
      if (abs(rx) < hw && abs(ry) < hh) {
        col = layerCol;
      }
    } else {
      float ax = 1.0 - smoothstep(hw - 1.0, hw + 1.0, abs(rx));
      float ay = 1.0 - smoothstep(hh - 1.0, hh + 1.0, abs(ry));
      col = mix(col, layerCol, ax * ay);
    }
  }

  outColor = vec4(col, 1.0);
}
