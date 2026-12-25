// =============================================================================
//   sine-mesh — vibrating wireframe net (GLSL Animated Patterns epic pgen#2522, Wave 4)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette) — DO NOT redeclare.
//   The `transform` chunk provides patternFragCoord() for pixel-space coordinates.
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_dispPhase uniform. The host
//     (use-gpu-canvas) runs resolveModulatedParams BEFORE calling buildUniforms,
//     so u_dispPhase already holds the per-frame value. Never reference u_timeSec.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation) the GPU output must match
//     the CPU generate() output. Both paths compute the same displaced-line
//     distance and select the same hard-bucketed palette color (no mix()).
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in sine-mesh.ts).
//   Uniform list MUST match the return value of buildUniforms().

// Grid spacing in pixels after granularity fold (= BASE_CELL_PX / granularity).
uniform float u_cell;

// Displacement amplitude in pixels (DISP_AMP_PX * amplitude). How far the mesh
// lines vibrate from their rest grid positions.
uniform float u_dispAmp;

// Line half-thickness in pixels. A pixel is "on" a line when its distance to the
// nearest displaced line is <= this value.
uniform float u_lineHalf;

// Already-modulated displacement phase (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate() at dispPhase=0. The
// shader contains NO time math.
uniform float u_dispPhase;

// Grid phase offsets for center-root anchoring — see pattern-spec §"Granularity Root Point".
// Mirrors centeredGridOrigin(width, height, u_cell) on the CPU. The grid origin is shifted
// so the grid line nearest the canvas center is pinned there as granularity changes.
uniform float u_ox;
uniform float u_oy;

const int FG_COUNT = 7;

// Horizontal displacement applied to vertical-line positions at a given y.
// Layered sines travelling along y, phase-shifted by u_dispPhase. Mirrors dispX().
float dispX(float y) {
  return u_dispAmp *
    (sin(y / u_cell + u_dispPhase) * 0.6 +
     sin(y / (u_cell * 0.5) - u_dispPhase * 1.3) * 0.4);
}

// Vertical displacement applied to horizontal-line positions at a given x.
// Mirrors dispY().
float dispY(float x) {
  return u_dispAmp *
    (sin(x / u_cell - u_dispPhase) * 0.6 +
     sin(x / (u_cell * 0.5) + u_dispPhase * 1.3) * 0.4);
}

// Positive-modulo line index into [0, FG_COUNT), matching the CPU
// ((idx % n) + n) % n bucketing. Returns palette index in [1, 7].
int lineColorIdx(float lineNearest) {
  float n = float(FG_COUNT);
  // mod() in GLSL already returns a non-negative result for positive n.
  // Round (floor(+0.5)) before int() so float error near an integer boundary
  // (e.g. 2.9999998) does not truncate down — mirrors the CPU integer modulo.
  int bucket = int(floor(mod(lineNearest, n) + 0.5));
  bucket = clamp(bucket, 0, FG_COUNT - 1);
  return bucket + 1; // palette[1..7]
}

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates after
  // applying the layer's pattern-param transform. Use this rather than
  // v_uv * u_resolution for correct transform support.
  vec2 fragCoord = patternFragCoord();
  float x = fragCoord.x - u_ox;
  float y = fragCoord.y - u_oy;

  // Nearest displaced vertical line. Mirrors CPU: vx = x - dispX(y);
  // nearest = round(vx / cell); dist = |vx - nearest*cell|.
  float vx = x - dispX(y);
  float vNearest = floor(vx / u_cell + 0.5); // round()
  float vDist = abs(vx - vNearest * u_cell);

  // Nearest displaced horizontal line.
  float hy = y - dispY(x);
  float hNearest = floor(hy / u_cell + 0.5); // round()
  float hDist = abs(hy - hNearest * u_cell);

  bool onV = vDist <= u_lineHalf;
  bool onH = hDist <= u_lineHalf;

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (onV || onH) {
    // Vertical lines take precedence where both overlap (mesh joints) — mirrors CPU.
    float lineNearest = onV ? vNearest : hNearest;

    // §6 u_modActive gate: static output uses the same hard bucketing as the CPU
    // generate() (byte-stable). The animated branch may anti-alias the line edge
    // for smoother motion, but the COLOR selection stays identical.
    int colorIdx = lineColorIdx(lineNearest);
    vec3 fg = paletteRGB(colorIdx);

    if (u_modActive == 0.0) {
      // Static branch — hard line membership, must match CPU generate() exactly.
      rgb = fg;
    } else {
      // Animated branch — soften the line edge with a smooth coverage factor so
      // the vibrating mesh does not shimmer. Color bucket is unchanged.
      float dist = onV ? vDist : hDist;
      float aa = 0.75;
      float cov = 1.0 - smoothstep(u_lineHalf - aa, u_lineHalf + aa, dist);
      rgb = mix(bg, fg, cov);
    }
  }

  outColor = vec4(rgb, 1.0);
}
