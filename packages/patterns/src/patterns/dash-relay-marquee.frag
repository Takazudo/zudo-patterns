// =============================================================================
//   dash-relay-marquee — travelling dash relay across stacked rows (animated)
//   Stripes & Lines family, animated batch basic-142 (pgen#2938)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended — DO NOT redeclare. `transform` provides patternFragCoord();
//   `palette` provides paletteRGB() and PALETTE_SIZE.
//
//   Standard uniforms: u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_travelPhase.
//
//   CPU/GPU PARITY: u_modActive == 0.0 mirrors CPU generate(): same row band,
//   same per-row stagger offset, same dash duty test, same hard fg/bg pick.
//
//   Uniform list MUST match buildUniforms() in dash-relay-marquee.ts 1:1.

uniform float u_rowCount;     // dashed-row count = rowCount * granularity
uniform float u_dashPeriods;  // dash+gap cells across the width per row
uniform float u_dashDuty;     // ink fraction of each dash period
uniform float u_rowStagger;   // per-row phase offset (relay hand-off)
uniform float u_travelPhase;  // host-resolved dash travel, neutral = 0

void main() {
  vec2 fragCoord = patternFragCoord();
  float u = fragCoord.x / u_resolution.x;
  // v: 0 at top, 1 at bottom (flip GL bottom-left origin to match CPU).
  float v = 1.0 - (fragCoord.y / u_resolution.y);

  float rowCoord = v * u_rowCount;
  float rowIndex = floor(rowCoord);
  float rowOffset = rowIndex * u_rowStagger;

  int fgIdx = int(mod(rowIndex, float(PALETTE_SIZE - 1))) + 1;
  fgIdx = clamp(fgIdx, 1, PALETTE_SIZE - 1);

  float dashCoord = u * u_dashPeriods + u_travelPhase + rowOffset;
  float dashFrac = dashCoord - floor(dashCoord);
  bool onDash = dashFrac < u_dashDuty;

  vec3 bg = paletteRGB(0);
  vec3 fg = paletteRGB(fgIdx);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard ink/gap pick, must match CPU generate() exactly.
    rgb = onDash ? fg : bg;
  } else {
    // Animated branch — soft dash edges for a less stroboscopic travel.
    float mask = smoothstep(u_dashDuty, u_dashDuty - 0.08, dashFrac);
    rgb = mix(bg, fg, mask);
  }

  outColor = vec4(rgb, 1.0);
}
