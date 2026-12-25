// =============================================================================
//   vaporwave-drift — drifting horizontal neon bands + vertical gradient (animated)
//   Art Movements & Retro family, batch basic-190 (epic pgen#2960)
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. patternFragCoord()
//   gives pixel-space coordinates after the pattern-param transform.
//
//   NO TIME MATH — motion comes from host-resolved u_driftPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output byte-matches CPU
//   generate(): same per-row alternating drift, same floor() band/tile indices,
//   same vertical-gradient palette offset, same hard gap test.

uniform float u_band;        // band height px (BASE_BAND / granularity)
uniform float u_tileWidth;   // drifting tile width px
uniform float u_driftPhase;  // host-resolved horizontal drift (pixels)

void main() {
  vec2 fragCoord = patternFragCoord();

  float ri = floor(fragCoord.y / u_band);
  // Per-row alternating drift direction (seed-independent). mod()-based parity
  // matches CPU `ri % 2` for negative rows under transforms too.
  float parity = mod(mod(ri, 2.0) + 2.0, 2.0);
  float dir = parity < 0.5 ? 1.0 : -1.0;
  float rowShift = u_driftPhase * dir;

  // Palette offset quantized by band row (matches CPU `grad = ri`), so band
  // height (granularity) changes the static look. Byte-matches CPU generate().
  float grad = ri;

  float sx = fragCoord.x + rowShift;
  float ti = floor(sx / u_tileWidth);

  float inTile = sx - ti * u_tileWidth;
  bool onGap = inTile < 2.0 || inTile > u_tileWidth - 2.0;

  int colorIdx = int(mod(mod(ti + grad, 7.0) + 7.0, 7.0)) + 1;
  colorIdx = clamp(colorIdx, 1, PALETTE_SIZE - 1);

  vec3 bg = paletteRGB(0);

  // §u_modActive gate: hard gap test on both branches (crisp neon bands);
  // static branch byte-matches CPU generate().
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = onGap ? bg : paletteRGB(colorIdx);
  } else {
    rgb = onGap ? bg : paletteRGB(colorIdx);
  }

  outColor = vec4(rgb, 1.0);
}
