// =============================================================================
//   parallax-starcubes — flying-cube warp-field (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_warpPhase.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate(). Both
//     iterate the same fixed shells × cubes-per-shell, compute cube depth via
//     fract(baseZ - warpPhase), and composite back-to-front with the same
//     perspective/fog math; the static branch has no edge smoothing.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in the .ts).

// Cube density multiplier (= granularity). Scales active cubes per shell.
uniform float u_cubeDensity;

// Already-modulated warp phase (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate(). NO time math.
uniform float u_warpPhase;

// Structural sliders (seedRandomize:false, not modulatable). Threaded
// identically to generate(): perspective strength (screen radius ∝
// perspective/z) and cube growth rate as a cube nears. Defaults (0.18 / 38.0)
// reproduce the old constants.
uniform float u_perspective;
uniform float u_cubeGrowth;

const int PS_LAYER_COUNT = 5;
const int PS_MAX_CUBES = 12;       // CONSTANT unroll bound
const int PS_NOMINAL_CUBES = 6;    // active cubes per shell at granularity = 1
const float PS_TWO_PI = 6.28318530717958647692;

float psFract(float x) { return x - floor(x); }

float psHash11(float n) {
  float s = sin(n * 78.233) * 43758.5453123;
  return s - floor(s);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float px = fragCoord.x;
  float py = fragCoord.y;

  vec3 bg = paletteRGB(0);
  vec3 col = bg;

  float cx0 = u_resolution.x * 0.5;
  float cy0 = u_resolution.y * 0.5;
  float maxR = sqrt(cx0 * cx0 + cy0 * cy0);

  // Active cubes per shell from granularity, clamped to the unroll bound.
  int activeCubes = int(floor(float(PS_NOMINAL_CUBES) * u_cubeDensity + 0.5));
  activeCubes = max(1, min(PS_MAX_CUBES, activeCubes));

  for (int shell = PS_LAYER_COUNT - 1; shell >= 0; shell--) {
    for (int ci = 0; ci < PS_MAX_CUBES; ci++) {
      if (ci >= activeCubes) break;
      float id = float(shell) * 100.0 + float(ci);
      float ang = (float(ci) / float(activeCubes)) * PS_TWO_PI
                  + psHash11(id) * PS_TWO_PI;
      float baseZ = (float(shell) + psHash11(id + 0.5)) / float(PS_LAYER_COUNT);
      float z = psFract(baseZ - u_warpPhase);
      if (z < 0.02) continue;
      float persp = u_perspective / z;
      float sr = persp * maxR;
      if (sr > maxR * 1.3) continue;
      float sx = cx0 + cos(ang) * sr;
      float sy = cy0 + sin(ang) * sr;
      float size = (4.0 + u_cubeGrowth * (1.0 - z)) * 0.5;
      float dx = abs(px - sx);
      float dy = abs(py - sy);

      float fog = 1.0 - z;
      int cci = 1 + (int(id) - (int(id) / (PALETTE_SIZE - 1)) * (PALETTE_SIZE - 1));
      vec3 cc = paletteRGB(cci);
      vec3 layerCol = mix(bg, cc, fog);

      // §6 u_modActive gate: static branch uses a hard square test (byte-stable
      // vs CPU); modulated branch antialiases the cube edge for smoother warp.
      if (u_modActive == 0.0) {
        if (dx < size && dy < size) {
          col = layerCol;
        }
      } else {
        float ax = 1.0 - smoothstep(size - 1.0, size + 1.0, dx);
        float ay = 1.0 - smoothstep(size - 1.0, size + 1.0, dy);
        col = mix(col, layerCol, ax * ay);
      }
    }
  }

  outColor = vec4(col, 1.0);
}
