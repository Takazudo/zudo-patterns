// =============================================================================
//   destijl-block-slide — De Stijl blocks sliding row by row (animated)
//   Art Movements & Retro family, batch basic-190 (epic pgen#2960)
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. patternFragCoord()
//   gives pixel-space coordinates after the pattern-param transform.
//
//   NO TIME MATH — motion comes from host-resolved u_slidePhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output byte-matches CPU
//   generate(): same per-row alternating slide, same floor() cell indices, same
//   hard separator-line test, same per-cell color index.

uniform float u_cell;        // cell size px (BASE_CELL / granularity)
uniform float u_lineWidth;   // separator line thickness px
uniform float u_slidePhase;  // host-resolved horizontal slide (pixels)

void main() {
  vec2 fragCoord = patternFragCoord();

  float ri = floor(fragCoord.y / u_cell);
  // Per-row alternating slide direction (seed-independent). mod()-based parity
  // matches the CPU `ri % 2` for negative rows under transforms too.
  float parity = mod(mod(ri, 2.0) + 2.0, 2.0);
  float dir = parity < 0.5 ? 1.0 : -1.0;
  float rowShift = u_slidePhase * dir;

  float sx = fragCoord.x + rowShift;
  float ci = floor(sx / u_cell);

  float halfLine = u_lineWidth * 0.5;

  float inX = sx - ci * u_cell;
  float inY = fragCoord.y - ri * u_cell;
  bool onLine = inX < halfLine || inX > u_cell - halfLine ||
                inY < halfLine || inY > u_cell - halfLine;

  int colorIdx = int(mod(mod(ci * 5.0 + ri * 3.0, 7.0) + 7.0, 7.0)) + 1;
  colorIdx = clamp(colorIdx, 1, PALETTE_SIZE - 1);

  vec3 line = paletteRGB(0);

  // §u_modActive gate: hard line test on both branches (crisp De Stijl lines);
  // static branch byte-matches CPU generate().
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = onLine ? line : paletteRGB(colorIdx);
  } else {
    rgb = onLine ? line : paletteRGB(colorIdx);
  }

  outColor = vec4(rgb, 1.0);
}
