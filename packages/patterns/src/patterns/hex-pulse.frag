// =============================================================================
//   hex-pulse — travelling hex-grid wave
//   GLSL Animated Patterns epic pgen#2522, Wave 4 / pgen#2537
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//     u_modActive (0.0/1.0 — gates the static byte-match branch, see §6)
//   u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_wavePhase uniform. The
//     host (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms,
//     so u_wavePhase already holds the per-frame value. Never use u_timeSec.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match the CPU generate()
//     output pixel-for-pixel. Both paths bucket the wave with floor() into
//     u_waveLevels discrete brightness levels and use the same hex-center math,
//     direction, frequency, and per-cell color index. The field is
//     seed-independent on both paths. The modulated branch (u_modActive==1.0)
//     may smooth the brightness for nicer animation.
//
//   Visual: a clean honeycomb of hex cells; a travelling wave (phase by
//     cell-center · direction) brightens and grows each hex as the front passes.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in hex-pulse.ts;
//   list MUST match the .ts return order).

// Hex circumradius in pixels after granularity fold (= BASE_HEX_RADIUS / granularity).
uniform float u_hexRadius;

// Wave spatial frequency: radians of wave phase per pixel along the direction.
uniform float u_waveFreq;

// Number of discrete brightness buckets (matches WAVE_LEVELS in the .ts).
uniform float u_waveLevels;

// Travel direction of the wave front (normalized in the .ts as DIR_X/DIR_Y).
uniform vec2 u_waveDir;

// Already-modulated travelling-wave phase (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate() at wavePhase=0. NO time math.
uniform float u_wavePhase;

// Granularity Root Point — per-axis phase offset that anchors the hex lattice about
// the canvas CENTER (= centeredGridOrigin per axis, computed JS-side in buildUniforms).
// Subtracted from fragCoord before the hex math so growing granularity (smaller hexes)
// stays rooted at the center, not the top-left. At granularity=1 it matches the CPU
// generate() shift float-for-float (identity-at-1, byte-matches the static branch).
uniform vec2 u_hexOrigin;

// Pointy-top hex center: return the center pixel of the hex cell containing p.
// CPU twin: hexCenter() in hex-pulse.ts — kept identical for byte-match.
vec2 hexCenter(vec2 p, float radius) {
  float w = sqrt(3.0) * radius;   // horizontal column step
  float h = 1.5 * radius;         // vertical row step

  vec2 best = vec2(0.0);
  float bestD = 1.0e20;
  for (int dr = 0; dr <= 1; dr++) {
    float row = floor(p.y / h + 0.5) - float(dr);
    float cy = row * h;
    // Odd rows offset by half a column.
    float xOff = (mod(row, 2.0) == 0.0) ? 0.0 : w * 0.5;
    float col = floor((p.x - xOff) / w + 0.5);
    float cx = col * w + xOff;
    vec2 c = vec2(cx, cy);
    vec2 d = p - c;
    float dd = dot(d, d);
    if (dd < bestD) {
      bestD = dd;
      best = c;
    }
  }
  return best;
}

void main() {
  // Pixel-space coordinate after the layer's pattern-param transform.
  // Shift into the lattice frame so the hex grid is anchored about the canvas
  // CENTER (granularity root point) — mirrors the (x−ox, y−oy) shift in generate().
  vec2 fragCoord = patternFragCoord() - u_hexOrigin;

  vec2 center = hexCenter(fragCoord, u_hexRadius);

  // Normalized distance from the hex center (radius units) — honeycomb gap.
  float dist = length(fragCoord - center) / u_hexRadius;

  // Travelling wave: phase along the direction at the cell center.
  float proj = dot(center, u_waveDir);
  float waveRaw = 0.5 + 0.5 * cos(proj * u_waveFreq - u_wavePhase); // [0,1]

  // Cell-stable color index from integer cell coords (seed-independent).
  float w = sqrt(3.0) * u_hexRadius;
  float h = 1.5 * u_hexRadius;
  float ci = floor(center.x / w + 0.5);
  float ri = floor(center.y / h + 0.5);
  float idxF = mod(mod(ri * 7.0 + ci * 3.0, 7.0) + 7.0, 7.0) + 1.0; // 1..7
  int colorIdx = clamp(int(idxF), 1, PALETTE_SIZE - 1);

  vec3 bg = paletteRGB(0);
  vec3 fg = paletteRGB(colorIdx);

  // §6 u_modActive gate: static output hard-buckets the wave with floor() so the
  // GPU render is byte-identical to CPU generate(); modulated output smooths it.
  float bright;
  if (u_modActive == 0.0) {
    float level = min(u_waveLevels - 1.0, floor(waveRaw * u_waveLevels));
    bright = (level + 1.0) / u_waveLevels; // (0,1]
  } else {
    bright = clamp(waveRaw + 1.0 / u_waveLevels, 1.0 / u_waveLevels, 1.0);
  }

  // Wave-scaled hex fill: the lit hex grows with brightness.
  float fillRadius = 0.55 + 0.42 * bright; // [0.55, 0.97]

  vec3 rgb;
  if (dist <= fillRadius) {
    rgb = mix(bg, fg, bright);
  } else {
    rgb = bg;
  }

  outColor = vec4(rgb, 1.0);
}
