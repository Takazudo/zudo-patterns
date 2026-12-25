// =============================================================================
//   caption-slide-shimmer — caption boxes shimmering / sliding (animated).
//   Fukidashi family, animated batch #7 / pgen#3233.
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_slidePhase.
//
//   VISUAL:
//     Stacked rows of wide rounded caption bars with OPEN interiors (only the
//     box outline is painted). A diagonal shimmer highlight slides across the
//     bars; the slide phase shifts the highlight band, so a glint travels over
//     the captions. The outline ink color is picked per-row from the palette.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate(): same
//     bar SDF, same shimmer band position, same hard outline + highlight
//     thresholds (no AA in the static branch), same palette bucketing.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   caption-slide-shimmer.ts). Uniform list MUST match buildUniforms()'s return.

// Row height in pixels after granularity fold (= baseRow / granularity).
uniform float u_row;

// Caption bar half-height as a fraction of the row half-size (vertical inset).
uniform float u_barHeight;

// Outline ring half-thickness as a fraction of the bar extent.
uniform float u_outline;

// Already-modulated slide phase (resolveModulatedParams ran host-side). Neutral
// = 0 → static output matching CPU generate(). The shader contains NO time math.
uniform float u_slidePhase;

// π — spelled to full precision so it narrows to the SAME float32 as
// Math.fround(Math.PI) on the CPU side (parity of the shimmer band position).
const float CS_PI = 3.14159265358979323846;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Vertical row index + position within the row, normalized to [-1, 1].
  float rowF = fragCoord.y / u_row;
  float rowId = floor(rowF);
  float localY = fract(rowF) * 2.0 - 1.0;

  // Horizontal coordinate, normalized by the row height so the box corners are
  // round; the bars run the full width with a small left/right gutter cell.
  // Cell the X axis at twice the row width so each bar is a wide capsule.
  float colW = u_row * 2.0;
  float colF = fragCoord.x / colW;
  float localX = fract(colF) * 2.0 - 1.0;

  // Capsule SDF: a wide rounded box. The box spans most of the cell in X and is
  // inset in Y by u_barHeight. radial in [0, ~1] within the box.
  float dx = max(abs(localX) - 0.7, 0.0) / 0.3;
  float dy = abs(localY) / u_barHeight;
  float radial = max(dx, dy);

  // Sliding shimmer: a diagonal highlight band whose center moves with the
  // slide phase. shimmer in [0,1], peaks where the band passes.
  float diag = localX + rowId * 0.5;
  float shimmer = 0.5 + 0.5 * cos(diag * CS_PI - u_slidePhase);

  // Outline ink per row from a hash (palette[1..7]); shimmer brightens it by
  // swapping to a brighter palette slot when the band passes.
  float rowHash = hash21(vec2(rowId, 7.0));
  int baseIdx = int(rowHash * 7.0) + 1;
  baseIdx = clamp(baseIdx, 1, PALETTE_SIZE - 1);
  vec3 base = paletteRGB(0);
  vec3 ink = paletteRGB(baseIdx);

  float inner = 1.0 - u_outline;

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard outline threshold (no AA), must match CPU exactly.
    // The static frame (slidePhase=0) uses the shimmer value only to choose a
    // hard highlight bucket so it stays byte-stable.
    bool onRing = (radial <= 1.0) && (radial >= inner);
    bool glint = shimmer >= 0.75;
    vec3 stroke = glint ? mix(ink, vec3(1.0), 0.5) : ink;
    rgb = onRing ? stroke : base;
  } else {
    // Animated branch — soft AA outline plus a smooth shimmer glow over time.
    float aa = u_outline * 0.5;
    float outer = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, radial);
    float innerMask = smoothstep(inner - aa, inner + aa, radial);
    float ring = outer * innerMask;
    vec3 stroke = mix(ink, mix(ink, vec3(1.0), 0.7), shimmer);
    rgb = mix(base, stroke, ring);
  }

  outColor = vec4(rgb, 1.0);
}
