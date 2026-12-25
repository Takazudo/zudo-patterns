// =============================================================================
//   ribbon-bands — flowing horizontal silk ribbon bands
//   GLSL Animated Patterns epic pgen#2522 (sub pgen#2555)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord() for
//   pixel-space coordinates; `fbm` provides fbm(); `palette` provides
//   paletteRGB() and PALETTE_SIZE.
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//     u_modActive (0.0/1.0 — gates band-edge smoothing, see §6 of authoring guide)
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_flowPhase uniform.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_flowPhase already holds the per-frame value.
//     Never reference u_timeSec for motion.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation) the GPU output mirrors the
//     CPU generate() bucketing exactly (hard floor() pick of the owning band).
//     fbm() differs slightly across backends (documented DELTA in fbm.glsl) but
//     the band-assignment + shading strategy is identical, and the static branch
//     uses a hard floor() owner pick with no cross-band mix().
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   ribbon-bands.ts). Uniform list MUST match the return value of buildUniforms().

// Number of ribbon bands stacked vertically (bandCount * granularity).
uniform float u_bandCount;

// Undulation amplitude as a fraction of one band height — how far each ribbon's
// centre line ripples up/down.
uniform float u_undulation;

// fbm contribution to the undulation (silk-like irregular ripple), in band-heights.
uniform float u_silkiness;

// Already-modulated flow phase in radians (resolveModulatedParams ran host-side).
// Neutral = 0 → static output. The shader contains NO time math. Higher values
// stream the undulation sideways so the ribbons flow.
uniform float u_flowPhase;

const float PI = 3.14159265358979323846;

// Vertical centre offset (in band-heights) of band `bi` at horizontal coord `u`.
// Offset sine + fbm so adjacent ribbons ripple out of phase like flowing silk.
// u_flowPhase streams the whole undulation sideways.
float bandOffset(float bi, float u) {
  float perBand = bi * 1.7; // per-band phase stagger
  float wave = sin(u * 6.2831853 * 1.5 + perBand + u_flowPhase) * u_undulation;
  // fbm() is already ~zero-mean in [-1, 1] — used directly (no recenter) for a
  // symmetric silk-like flutter. Mirrors bandOffset() in ribbon-bands.ts.
  float silk = fbm(vec2(u * 2.5 + u_flowPhase * 0.15, bi * 0.5 + 3.7), 4.0) * u_silkiness;
  return wave + silk;
}

// Soft per-band shading: brightest at the ribbon centre line, darkening toward
// its top/bottom edge so each band reads as a rounded 3D silk ribbon.
float bandShade(float distBands) {
  // distBands in band-heights from the centre line; |distBands| < 0.5 inside band.
  float edge = clamp(1.0 - abs(distBands) * 2.0, 0.0, 1.0); // 1 centre → 0 edge
  return 0.45 + 0.55 * edge * edge; // soft falloff, never fully black
}

void main() {
  // Pixel-space coordinate after the layer's pattern-param transform.
  vec2 fragCoord = patternFragCoord();

  float u = fragCoord.x / u_resolution.x;          // 0..1 across width
  float v = 1.0 - (fragCoord.y / u_resolution.y);  // 0 top → 1 bottom (flip GL y)

  // Vertical position measured in band-heights from the top.
  float bandPos = v * u_bandCount;

  // Nearest band index, then refine by checking the owning band's undulated
  // centre. The undulation shifts each band's centre, so the visual owner is the
  // band whose undulated centre is closest to this pixel.
  float nearest = floor(bandPos);
  float bestDist = 1e9;
  float owner = nearest;
  for (int k = -1; k <= 1; k++) {
    float bi = nearest + float(k);
    float centre = bi + 0.5 + bandOffset(bi, u);   // undulated centre, band units
    float d = bandPos - centre;                    // signed distance, band units
    if (abs(d) < abs(bestDist)) { bestDist = d; owner = bi; }
  }

  float shade = bandShade(bestDist);

  vec3 rgb;
  // §6 u_modActive gate: static output uses a hard floor() owner pick (mirrors
  // CPU generate()); modulated output may mix() across the band seam for a
  // smoother flowing blend.
  if (u_modActive == 0.0) {
    int idx = int(mod(owner, float(PALETTE_SIZE - 1)));
    idx = clamp(idx, 0, PALETTE_SIZE - 2) + 1; // fg colours 1..7
    rgb = paletteRGB(idx) * shade;
  } else {
    // Blend toward the neighbouring band across the seam (within 0.5 of edge).
    float seam = clamp((abs(bestDist) - 0.25) / 0.25, 0.0, 1.0);
    float dir = bestDist >= 0.0 ? 1.0 : -1.0;
    int i0 = int(mod(owner, float(PALETTE_SIZE - 1)));
    int i1 = int(mod(owner + dir, float(PALETTE_SIZE - 1)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 2) + 1;
    i1 = clamp(i1, 0, PALETTE_SIZE - 2) + 1;
    rgb = mix(paletteRGB(i0), paletteRGB(i1), seam) * shade;
  }

  outColor = vec4(rgb, 1.0);
}
