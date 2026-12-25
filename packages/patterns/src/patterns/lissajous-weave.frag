// =============================================================================
//   lissajous-weave — woven Lissajous curves (GLSL Animated Patterns pgen#2549)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord() for
//   pixel-space coordinates.
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_weavePhase.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_weavePhase already holds the per-frame value.
//     At u_weavePhase=0 (neutral) the output matches CPU generate() at phase=0.
//
//   VISUAL: several Lissajous curves x=sin(a·t+δ), y=sin(b·t) at distinct
//   integer frequency ratios drawn over one another as distance-to-curve glow
//   lines, each colored from the palette → a tartan / woven lattice. The
//   weavePhase animates the per-curve phase offset δ so the curves breathe.
//
//   STATIC vs ANIMATED: both branches use the same CPU-mirrored curve geometry.
//   The animated branch only widens the glow slightly for a softer breath.

// Number of layered Lissajous curves (count). Integer-valued.
uniform float u_ribbons;
// Max integer frequency ratio cap (selects which a:b pairs are usable).
uniform float u_maxRatio;
// Canvas-style full line width in pixels (after granularity fold).
uniform float u_lineWidth;
// Amplitude as a fraction of the half-frame, folded with granularity (scale).
uniform float u_ampScale;
// Per-curve uniform opacity for the glow contribution.
uniform float u_ribbonAlpha;
// Already-modulated weave phase (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate() at weavePhase=0. The
// shader contains NO time math.
uniform float u_weavePhase;

const float TWO_PI = 6.28318530717958647692;
const int MAX_RIBBONS = 6;
// Curve sampling resolution for distance-to-curve estimation.
const int CURVE_STEPS = 240;

// Twelve canonical small-integer ratio pairs (mirrors RATIO_PAIRS in the .ts).
const int NUM_PAIRS = 12;
vec2 ratioPair(int i) {
  if (i == 0) return vec2(1.0, 2.0);
  if (i == 1) return vec2(2.0, 3.0);
  if (i == 2) return vec2(3.0, 4.0);
  if (i == 3) return vec2(3.0, 2.0);
  if (i == 4) return vec2(4.0, 3.0);
  if (i == 5) return vec2(5.0, 4.0);
  if (i == 6) return vec2(3.0, 5.0);
  if (i == 7) return vec2(4.0, 5.0);
  if (i == 8) return vec2(5.0, 6.0);
  if (i == 9) return vec2(2.0, 1.0);
  if (i == 10) return vec2(1.0, 3.0);
  return vec2(5.0, 3.0);
}

float segmentDistance(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float denom = max(dot(ba, ba), 1e-6);
  float h = clamp(dot(pa, ba) / denom, 0.0, 1.0);
  return length(pa - ba * h);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 center = u_resolution * 0.5;

  // Curve amplitude in pixels — granularity folded into u_ampScale host-side.
  vec2 amp = u_resolution * 0.5 * u_ampScale;

  vec3 rgb = paletteRGB(0); // background

  int ribbons = int(u_ribbons + 0.5);
  ribbons = clamp(ribbons, 1, MAX_RIBBONS);

  for (int ri = 0; ri < MAX_RIBBONS; ri++) {
    if (ri >= ribbons) break;

    // Exact mirror of resolveLissajousRibbonGeometry() in the CPU fallback.
    int maxR = int(u_maxRatio + 0.5);
    int usableCount = 0;
    for (int k = 0; k < NUM_PAIRS; k++) {
      vec2 p = ratioPair(k);
      if (p.x <= float(maxR) && p.y <= float(maxR)) usableCount++;
    }
    if (usableCount < 2) usableCount = NUM_PAIRS;

    int target = (ri * 13 + maxR + ribbons) % usableCount;
    vec2 pair = ratioPair(0);
    int seen = 0;
    for (int k = 0; k < NUM_PAIRS; k++) {
      vec2 p = ratioPair(k);
      bool ok = (usableCount == NUM_PAIRS) ? true
                : (p.x <= float(maxR) && p.y <= float(maxR));
      if (ok) {
        if (seen == target) { pair = p; }
        seen++;
      }
    }

    float a = pair.x;
    float b = pair.y;
    float phaseTurns = mod(
      (float(ri) + 1.0) * 0.61803398875
        + float(maxR) * 0.137
        + float(ribbons) * 0.071,
      1.0
    );
    float delta = phaseTurns * TWO_PI + u_weavePhase;

    // Distance to sampled SEGMENTS, not sample points. Point distance made a
    // large/high-frequency curve appear as isolated dots and short arcs when
    // adjacent samples were tens of pixels apart (notably mac-gpu-b).
    float minD = 1e9;
    vec2 prev = center + amp * vec2(sin(delta), 0.0);
    for (int s = 1; s <= CURVE_STEPS; s++) {
      float t = (float(s) / float(CURVE_STEPS)) * TWO_PI;
      vec2 cp = center + amp * vec2(sin(a * t + delta), sin(b * t));
      float d = segmentDistance(fragCoord, prev, cp);
      minD = min(minD, d);
      prev = cp;
    }

    // Per-curve color: ri maps to fg palette index (ri mod 7) + 1 — mirrors the
    // CPU generate(), which strokes curve ri with fgColors[ri % 7].
    int idx = int(mod(float(ri), 7.0)) + 1;
    idx = clamp(idx, 1, PALETTE_SIZE - 1);
    vec3 curveColor = paletteRGB(idx);

    // §6 u_modActive gate: the STATIC branch (u_modActive==0.0) uses the plain
    // line half-width so it corresponds to the CPU generate() static frame.
    // The ANIMATED branch widens the glow slightly for a softer breathing look
    // — an animation-only allowance (the two branches genuinely differ).
    float hw;
    if (u_modActive == 0.0) {
      hw = max(0.3, u_lineWidth * 0.5);
    } else {
      hw = max(0.3, u_lineWidth * 0.5) * 1.35;
    }
    // Canvas strokes are opaque through the nominal half-width and only
    // anti-alias at the boundary. Fading from the centerline to `hw` made the
    // threshold-visible GPU ribbon roughly half as wide as Canvas2D; narrow
    // ribbons consequently became dotted on Apple GPUs. Center the coverage
    // ramp on the actual stroke boundary and use screen-space derivatives so
    // subpixel curves retain continuous coverage at every backing scale.
    float aa = max(fwidth(minD), 0.5);
    float glow = 1.0 - smoothstep(hw - aa, hw + aa, minD);

    rgb = mix(rgb, curveColor, glow * u_ribbonAlpha);
  }

  outColor = vec4(rgb, 1.0);
}
