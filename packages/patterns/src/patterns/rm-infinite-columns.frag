// =============================================================================
//   rm-infinite-columns — raymarched domain-repeated pillar flythrough (animated)
//   GLSL Animated Patterns epic pgen#2522, batch 39 (raymarch SDF showcase)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. helpers2 provides rot2()/smin(). transform provides
//   patternFragCoord().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_flyPhase.
//
//   TRUE SINGLE-PASS SPHERE TRACING:
//     Per-pixel ray; CAPPED march (RM_STEPS const int); SDF = infinite grid of
//     vertical pillars via domain repetition (mod into one period cell). The
//     camera flies forward along Z by u_flyPhase. 6-tap normal; Lambert +
//     specular + rim, palette-tinted. Background = palette[0].
//
//   CPU/GPU PARITY:
//     u_modActive == 0.0 → raw shade matching CPU generate() (same march, same
//     domain-repeat at flyPhase=0).
//
//   Pattern-specific uniforms (bound by buildUniforms() in rm-infinite-columns.ts).

// Domain repetition period (cell size) = base period / granularity (folded
// host-side). granularity = repetition period knob.
uniform float u_period;

// Already-modulated flythrough phase along Z (world units). Neutral = 0 →
// static output matching CPU generate() at flyPhase=0.
uniform float u_flyPhase;

// Structural sliders (seedRandomize:false, not modulatable). Threaded
// identically to generate(): pillar half-width and corner-rounding, each as a
// fraction of the period. Defaults (0.18 / 0.06) reproduce the old constants.
uniform float u_columnWidth;
uniform float u_columnRound;

const int RM_STEPS = 48;
const float RM_MAXDIST = 24.0;
const float RM_SURF = 0.001;

// 2D distance to a rounded square cross-section (the pillar), extruded in Y.
float sdColumn(vec3 p, float period, float columnWidth, float columnRound) {
  // Repeat in X and Z; columns are infinite in Y.
  vec2 cell = vec2(period);
  vec2 q = mod(p.xz + 0.5 * cell, cell) - 0.5 * cell;
  float r = columnWidth * period;     // pillar half-width
  vec2 d = abs(q) - vec2(r);
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - columnRound * period;
}

float sceneSDF(vec3 p, float period, float phase, float columnWidth, float columnRound) {
  // Fly forward: shift the world along Z by the phase (camera moves into +Z).
  vec3 q = vec3(p.x, p.y, p.z + phase);
  return sdColumn(q, period, columnWidth, columnRound);
}

vec3 calcNormal(vec3 p, float period, float phase, float columnWidth, float columnRound) {
  vec2 e = vec2(0.0008, 0.0);
  return normalize(vec3(
    sceneSDF(p + e.xyy, period, phase, columnWidth, columnRound) - sceneSDF(p - e.xyy, period, phase, columnWidth, columnRound),
    sceneSDF(p + e.yxy, period, phase, columnWidth, columnRound) - sceneSDF(p - e.yxy, period, phase, columnWidth, columnRound),
    sceneSDF(p + e.yyx, period, phase, columnWidth, columnRound) - sceneSDF(p - e.yyx, period, phase, columnWidth, columnRound)
  ));
}

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 uv = (fragCoord - u_resolution * 0.5) / min(u_resolution.x, u_resolution.y);

  // Camera sits off-center so columns stream past, looking down -Z.
  vec3 ro = vec3(0.25 * u_period, 0.15 * u_period, 4.0);
  vec3 rd = normalize(vec3(uv, -1.5));

  float t = 0.0;
  float hit = 0.0;
  for (int i = 0; i < RM_STEPS; i++) {
    vec3 p = ro + rd * t;
    float d = sceneSDF(p, u_period, u_flyPhase, u_columnWidth, u_columnRound);
    if (d < RM_SURF) { hit = 1.0; break; }
    t += d;
    if (t > RM_MAXDIST) break;
  }

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (hit > 0.5) {
    vec3 p = ro + rd * t;
    vec3 n = calcNormal(p, u_period, u_flyPhase, u_columnWidth, u_columnRound);
    vec3 lightDir = normalize(vec3(0.6, 0.8, 0.5));
    float diff = max(dot(n, lightDir), 0.0);
    vec3 viewDir = normalize(ro - p);
    vec3 halfV = normalize(lightDir + viewDir);
    float spec = pow(max(dot(n, halfV), 0.0), 32.0);
    float rim = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);
    // Distance fog toward the background so far columns fade out.
    float fog = clamp(t / RM_MAXDIST, 0.0, 1.0);

    vec3 baseCol = paletteRGB(2);
    vec3 specCol = paletteRGB(4);
    vec3 rimCol = paletteRGB(1);
    vec3 shaded = baseCol * (0.18 + 0.82 * diff) + specCol * spec + rimCol * rim * 0.6;
    shaded = mix(shaded, bg, fog);

    if (u_modActive == 0.0) {
      rgb = shaded;
    } else {
      float edge = clamp(1.0 - t / RM_MAXDIST, 0.0, 1.0);
      rgb = mix(bg, shaded, smoothstep(0.0, 0.05, edge));
    }
  }

  outColor = vec4(rgb, 1.0);
}
