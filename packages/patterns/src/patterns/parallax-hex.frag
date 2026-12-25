// =============================================================================
//   parallax-hex — depth-fogged hex honeycomb parallax layers (animated)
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
//     composite the same fixed LAYER_COUNT hex-grid layers back-to-front with
//     identical hex/lit/fog math; the static branch adds no smoothing.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in the .ts).

// Nearest-layer hex size (center-to-corner, px) = BASE_HEX / granularity.
uniform float u_baseHex;

// Already-modulated scroll offset in px. Neutral = 0 → static. NO time math.
uniform float u_scroll;

// Structural sliders (seedRandomize:false, not modulatable). Threaded
// identically to generate(): lit-cell fraction and depth spread. Defaults
// (0.55 / 0.75) reproduce the old constants.
uniform float u_litFraction;
uniform float u_depthSpread;

const int PH_LAYER_COUNT = 5;

float phDepth(int layer) {
  return 1.0 - (float(layer) / float(PH_LAYER_COUNT)) * u_depthSpread;
}

float phHash(float x, float y) {
  float s = sin(x * 269.5 + y * 183.3) * 43758.5453123;
  return s - floor(s);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float px = fragCoord.x;
  float py = fragCoord.y;

  vec3 bg = paletteRGB(0);
  vec3 col = bg;

  for (int li = PH_LAYER_COUNT - 1; li >= 0; li--) {
    float depth = phDepth(li);
    float size = u_baseHex * depth;
    float sx = u_scroll * depth;
    float lx = px + sx;
    float ly = py - sx * 0.3;

    // Hex grid (pointy-top offset rows). Mirrors CPU hexInfo() term-for-term.
    float w = size * 1.7320508075688772; // sqrt(3)
    float h = size * 1.5;
    float row = floor(ly / h + 0.5);              // round(ly/h)
    float xOff = (mod(row, 2.0) == 0.0) ? 0.0 : w * 0.5;
    float col2 = floor((lx - xOff) / w + 0.5);    // round((lx-xOff)/w)
    float ccx = col2 * w + xOff;
    float ccy = row * h;
    float dx = lx - ccx;
    float dy = ly - ccy;
    float hd = sqrt(dx * dx + dy * dy) / size;

    float lit = phHash(col2 + float(li) * 17.0, row + float(li) * 5.0);
    float fog = depth;
    int ci = 1 + (li - (li / (PALETTE_SIZE - 1)) * (PALETTE_SIZE - 1));
    vec3 c = paletteRGB(ci);
    float edge = (hd > 0.6) ? 1.0 : 0.55;
    float w2 = fog * edge;
    vec3 layerCol = mix(bg, c, w2);

    // §6 u_modActive gate: static branch uses hard step (byte-stable vs CPU);
    // modulated branch antialiases the hex edge for smoother motion.
    if (u_modActive == 0.0) {
      if (lit < u_litFraction && hd < 0.92) {
        col = layerCol;
      }
    } else {
      float inHex = (lit < u_litFraction) ? (1.0 - smoothstep(0.9, 0.94, hd)) : 0.0;
      col = mix(col, layerCol, inHex);
    }
  }

  outColor = vec4(col, 1.0);
}
