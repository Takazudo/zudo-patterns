// =============================================================================
//   rm-torus-knot — raymarched torus tumbling with a p,q twist (animated)
//   GLSL Animated Patterns epic pgen#2522, batch 39 (raymarch SDF showcase)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//   helpers2 provides rot2()/smin().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_spinPhase.
//
//   TRUE SINGLE-PASS SPHERE TRACING:
//     Per-pixel camera ray; CAPPED march (RM_STEPS const int); SDF = a torus
//     with an angle-dependent ring radius (a cheap p,q knot lobing) tumbling on
//     2 axes by u_spinPhase; 6-tap normal; Lambert + specular + rim, palette-
//     tinted. Background = palette[0].
//
//   CPU/GPU PARITY:
//     u_modActive == 0.0 → raw shade matching CPU generate() (same march).
//
//   Pattern-specific uniforms (bound by buildUniforms() in rm-torus-knot.ts).

// Scene scale = base extent * granularity (folded host-side).
uniform float u_scale;

// Already-modulated spin phase in radians. Neutral = 0 → static output.
uniform float u_spinPhase;

// Structural sliders (seedRandomize:false, not modulatable). Threaded
// identically to generate(): torus major/minor radii (× u_scale) and the knot
// lobe winding numbers. Defaults (0.6 / 0.22 / 3 / 2) reproduce the old
// constants.
uniform float u_majorRadius;
uniform float u_minorRadius;
uniform float u_lobeP;
uniform float u_lobeQ;

const int RM_STEPS = 48;
const float RM_MAXDIST = 16.0;
const float RM_SURF = 0.001;

vec3 rotXY(vec3 p, float ax, float ay) {
  float cx = cos(ax), sx = sin(ax);
  p = vec3(p.x, cx * p.y - sx * p.z, sx * p.y + cx * p.z);
  float cy = cos(ay), sy = sin(ay);
  p = vec3(cy * p.x + sy * p.z, p.y, -sy * p.x + cy * p.z);
  return p;
}

// Torus with a lobed minor radius — a cheap knot-like silhouette.
// t.x = major radius, t.y = base minor radius; lobeP/lobeQ wind the lobing.
float sdTorusKnot(vec3 p, vec2 t, float lobeP, float lobeQ) {
  float ang = atan(p.z, p.x);
  // Lobe the tube thickness around the ring -> knot-like bulges.
  float lobe = 0.5 + 0.5 * sin(lobeP * ang) * cos(lobeQ * ang);
  float minorR = t.y * (0.6 + 0.5 * lobe);
  vec2 q = vec2(length(p.xz) - t.x, p.y);
  return length(q) - minorR;
}

float sceneSDF(vec3 p, float scale, float phase, float major, float minor, float lobeP, float lobeQ) {
  vec3 rp = rotXY(p, phase * 0.8, phase);
  return sdTorusKnot(rp, vec2(major * scale, minor * scale), lobeP, lobeQ);
}

vec3 calcNormal(vec3 p, float scale, float phase, float major, float minor, float lobeP, float lobeQ) {
  vec2 e = vec2(0.0008, 0.0);
  return normalize(vec3(
    sceneSDF(p + e.xyy, scale, phase, major, minor, lobeP, lobeQ) - sceneSDF(p - e.xyy, scale, phase, major, minor, lobeP, lobeQ),
    sceneSDF(p + e.yxy, scale, phase, major, minor, lobeP, lobeQ) - sceneSDF(p - e.yxy, scale, phase, major, minor, lobeP, lobeQ),
    sceneSDF(p + e.yyx, scale, phase, major, minor, lobeP, lobeQ) - sceneSDF(p - e.yyx, scale, phase, major, minor, lobeP, lobeQ)
  ));
}

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 uv = (fragCoord - u_resolution * 0.5) / min(u_resolution.x, u_resolution.y);

  vec3 ro = vec3(0.0, 0.0, 3.0);
  vec3 rd = normalize(vec3(uv, -1.5));

  float t = 0.0;
  float hit = 0.0;
  for (int i = 0; i < RM_STEPS; i++) {
    vec3 p = ro + rd * t;
    float d = sceneSDF(p, u_scale, u_spinPhase, u_majorRadius, u_minorRadius, u_lobeP, u_lobeQ);
    if (d < RM_SURF) { hit = 1.0; break; }
    t += d;
    if (t > RM_MAXDIST) break;
  }

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (hit > 0.5) {
    vec3 p = ro + rd * t;
    vec3 n = calcNormal(p, u_scale, u_spinPhase, u_majorRadius, u_minorRadius, u_lobeP, u_lobeQ);
    vec3 lightDir = normalize(vec3(0.6, 0.8, 0.5));
    float diff = max(dot(n, lightDir), 0.0);
    vec3 viewDir = normalize(ro - p);
    vec3 halfV = normalize(lightDir + viewDir);
    float spec = pow(max(dot(n, halfV), 0.0), 32.0);
    float rim = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);

    vec3 baseCol = paletteRGB(2);
    vec3 specCol = paletteRGB(4);
    vec3 rimCol = paletteRGB(6);
    vec3 shaded = baseCol * (0.18 + 0.82 * diff) + specCol * spec + rimCol * rim * 0.6;

    if (u_modActive == 0.0) {
      rgb = shaded;
    } else {
      float edge = clamp(1.0 - t / RM_MAXDIST, 0.0, 1.0);
      rgb = mix(bg, shaded, smoothstep(0.0, 0.05, edge));
    }
  }

  outColor = vec4(rgb, 1.0);
}
