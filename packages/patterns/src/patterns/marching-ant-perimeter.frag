// =============================================================================
//   marching-ant-perimeter — crawling dashed rows (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_crawlPhase.
//
//   CPU/GPU PARITY: u_modActive == 0.0 mirrors CPU generate(): same row band,
//   same centred line test, same dash duty test, same hard fg/bg pick.
//
//   Uniform list MUST match buildUniforms() in marching-ant-perimeter.ts 1:1.

uniform float u_rowCount;       // dashed-row count = rowCount * granularity
uniform float u_dashPeriods;    // dash+gap cells across the width
uniform float u_dashDuty;       // ink fraction of each dash period
uniform float u_lineThickness;  // line thickness as fraction of row height
uniform float u_crawlPhase;     // host-resolved dash crawl, neutral = 0

void main() {
  vec2 fragCoord = patternFragCoord();
  float u = fragCoord.x / u_resolution.x;
  // v: 0 at top, 1 at bottom (flip GL bottom-left origin to match CPU).
  float v = 1.0 - (fragCoord.y / u_resolution.y);

  float rowCoord = v * u_rowCount;
  float rowIndex = floor(rowCoord);
  float within = rowCoord - rowIndex;

  // Each row carries one of the 7 fg colours, cycling down the canvas.
  int fgIdx = int(mod(rowIndex, float(PALETTE_SIZE - 1))) + 1;
  fgIdx = clamp(fgIdx, 1, PALETTE_SIZE - 1);

  bool onLine = abs(within - 0.5) < u_lineThickness * 0.5;

  float dashCoord = u * u_dashPeriods + u_crawlPhase;
  float dashFrac = dashCoord - floor(dashCoord);
  bool onDash = dashFrac < u_dashDuty;

  vec3 bg = paletteRGB(0);
  vec3 fg = paletteRGB(fgIdx);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard ink/gap pick, must match CPU generate() exactly.
    rgb = (onLine && onDash) ? fg : bg;
  } else {
    // Animated branch — soft dash edges for a less stroboscopic crawl.
    float edge = u_dashDuty;
    float dashMask = smoothstep(edge, edge - 0.08, dashFrac);
    float lineMask = onLine ? 1.0 : 0.0;
    rgb = mix(bg, fg, dashMask * lineMask);
  }

  outColor = vec4(rgb, 1.0);
}
