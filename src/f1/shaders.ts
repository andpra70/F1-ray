export const VERTEX_SHADER_SOURCE = `#version 300 es
in vec2 a_position;
out vec2 v_uv;
void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

export const FRAGMENT_SHADER_SOURCE = `#version 300 es
precision highp float;

out vec4 fragColor;
in vec2 v_uv;

uniform vec2 u_resolution;
uniform float u_time;
uniform float u_speed;          // km/h
uniform float u_playerS;        // meters along track
uniform float u_playerX;        // lateral offset on road
uniform float u_playerSteer;    // -1..1
uniform float u_playerLean;     // visual body roll
uniform float u_wheelPhase;     // wheel spin angle
uniform float u_exhaustFlame;   // 0..1 turbo exhaust glow
uniform float u_brakeGlow;      // 0..1 brake light boost
uniform float u_crashProgress;  // 0..1 explosion progression
uniform float u_invulnBlink;    // 0 or 1 blink hide
uniform float u_slipstream;     // 0..1 draft wind lines
uniform float u_camHeight;      // camera height above ground
uniform float u_camBack;        // distance behind player car
uniform float u_camOffsetX;     // camera lateral offset relative to player
uniform float u_camPitch;       // camera look pitch
uniform float u_camRoll;        // camera banking roll
uniform float u_focalLength;    // FOV control (smaller = wider = faster!)
uniform int u_cameraMode;       // 0 = chase, 1 = low bumper, 2 = cockpit
uniform float u_roadHalfWidth;
uniform float u_totalLength;
uniform int u_startLights;      // 0=off, 1..3=red count, 4=green go
uniform float u_gantryRelZ;     // relative z of start gantry ahead of camera (or large negative)

// Track theme uniforms
uniform int u_themeId;          // 0=fuji, 1=test, 2=suzuka, 3=seaside
uniform vec3 u_skyZenith;
uniform vec3 u_skyHorizon;
uniform vec3 u_sunDir;
uniform vec3 u_sunColor;
uniform vec3 u_fogColor;
uniform float u_fogDensity;
uniform vec3 u_grassA;
uniform vec3 u_grassB;
uniform vec3 u_asphaltBase;
uniform vec3 u_curbA;
uniform vec3 u_curbB;
uniform vec3 u_mountainColor;
uniform float u_wetness;

// Pre-sampled curved track lookahead texture (48x1 RGBA32F = 288m ahead!)
// x = cumulative centerline X offset, y = elevation Y relative to camera base, z = curvature, w = slope
uniform sampler2D u_trackTex;

// Up to 7 visible rival cars (sorted nearest to farthest)
// pos: (relX from center, relZ forward from camera, wheelPhase, lean)
uniform int u_carCount;
uniform vec4 u_carPos[7];
uniform vec3 u_carColor[7];
uniform vec3 u_carAccent[7];
uniform float u_carHit[7];

// Up to 20 visible roadside props & puddles ahead of camera
// propA: (centerX offset, relZ forward, type, variant)
// propB: (scale, height, unused, unused)
uniform int u_propCount;
uniform vec4 u_propA[20];
uniform vec4 u_propB[20];

const float TRACK_STEP = 6.0;
const float MAX_DIST = 275.0;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise(p);
    p *= 2.03;
    a *= 0.5;
  }
  return v;
}

vec4 sampleTrack(float z) {
  float f = clamp(z / TRACK_STEP, 0.0, 46.999);
  int i0 = int(floor(f));
  int i1 = i0 + 1;
  float t = fract(f);
  vec4 a = texelFetch(u_trackTex, ivec2(i0, 0), 0);
  vec4 b = texelFetch(u_trackTex, ivec2(i1, 0), 0);
  return mix(a, b, t);
}

// Fast analytical ray-box returning (tNear, tFar) and normal via slab method
bool hitBox(vec3 ro, vec3 rd, vec3 center, vec3 halfSize, out float tHit, out vec3 normal) {
  vec3 m = 1.0 / (rd + vec3(1e-6) * step(abs(rd), vec3(1e-6)));
  vec3 n = m * (ro - center);
  vec3 k = abs(m) * halfSize;
  vec3 t1 = -n - k;
  vec3 t2 = -n + k;
  float tN = max(max(t1.x, t1.y), t1.z);
  float tF = min(min(t2.x, t2.y), t2.z);
  if (tN > tF || tF < 0.0) return false;
  tHit = tN > 0.0 ? tN : tF;
  if (tHit < 0.0) return false;
  vec3 p = ro + rd * tHit - center;
  vec3 ap = abs(p) / halfSize;
  if (ap.x > ap.y && ap.x > ap.z) normal = vec3(sign(p.x), 0.0, 0.0);
  else if (ap.y > ap.z) normal = vec3(0.0, sign(p.y), 0.0);
  else normal = vec3(0.0, 0.0, sign(p.z));
  return true;
}

// Fast analytical ray-ellipsoid (for helmet, wheels, rounded nose)
bool hitSphere(vec3 ro, vec3 rd, vec3 center, float radius, out float tHit, out vec3 normal) {
  vec3 oc = ro - center;
  float b = dot(oc, rd);
  float c = dot(oc, oc) - radius * radius;
  float h = b * b - c;
  if (h < 0.0) return false;
  tHit = -b - sqrt(h);
  if (tHit < 0.0) return false;
  normal = normalize(ro + rd * tHit - center);
  return true;
}

// Detailed multi-part raytraced Formula 1 car in car-local space
// Car faces +Z (tail is at -Z, front wing is at +Z, road surface at y = 0)
bool traceF1Car(
  vec3 ro,
  vec3 rd,
  vec3 bodyColor,
  vec3 accentColor,
  float wheelSpin,
  float steerAng,
  float brakeBoost,
  float flameAmp,
  float maxT,
  out float bestT,
  out vec3 bestN,
  out vec3 bestAlbedo,
  out float bestMetal,
  out float bestEmissive
) {
  // Fast bounding sphere early rejection
  vec3 oc = ro - vec3(0.0, 0.55, 0.0);
  float b = dot(oc, rd);
  float c = dot(oc, oc) - 7.8;
  if (b * b - c < 0.0 || (-b - sqrt(max(0.0, b * b - c))) > maxT) return false;

  bestT = maxT;
  bool hit = false;
  bestMetal = 0.2;
  bestEmissive = 0.0;
  bestAlbedo = bodyColor;
  bestN = vec3(0.0, 1.0, 0.0);

  float t;
  vec3 n;

  // 1. Main low-slung sculpted monocoque chassis & floor tray
  if (hitBox(ro, rd, vec3(0.0, 0.34, 0.02), vec3(0.62, 0.19, 1.68), t, n) && t < bestT) {
    bestT = t; bestN = n; hit = true;
    vec3 lp = ro + rd * t;
    float stripe = smoothstep(0.18, 0.14, abs(lp.x));
    float sidePod = smoothstep(0.42, 0.5, abs(lp.x)) * step(abs(lp.z), 0.72);
    bestAlbedo = mix(bodyColor, accentColor, max(stripe * 0.9, sidePod * 0.65));
    // Crisp dark diffuser undercut on rear face
    if (n.z < -0.5 && lp.y < 0.28) bestAlbedo = vec3(0.05, 0.055, 0.065);
    // Iconic rear number/livery panel
    if (n.z < -0.5 && lp.y > 0.3 && abs(lp.x) < 0.34) bestAlbedo = mix(bestAlbedo, accentColor, 0.7);
    bestMetal = 0.65; bestEmissive = 0.0;
  }

  // 2. Sculpted upper engine cover / airbox intake behind driver
  if (hitBox(ro, rd, vec3(0.0, 0.68, -0.58), vec3(0.28, 0.2, 0.72), t, n) && t < bestT) {
    bestT = t; bestN = n; hit = true;
    vec3 lp = ro + rd * t;
    bestAlbedo = mix(bodyColor, accentColor, smoothstep(0.12, 0.08, abs(lp.x)));
    if (n.z > 0.5) bestAlbedo = vec3(0.04, 0.04, 0.05); // dark intake hole
    bestMetal = 0.75; bestEmissive = 0.0;
  }

  // 3. Tapered front nose cone
  if (hitBox(ro, rd, vec3(0.0, 0.27, 1.55), vec3(0.28, 0.13, 0.52), t, n) && t < bestT) {
    bestT = t; bestN = n; hit = true;
    bestAlbedo = mix(bodyColor, accentColor, 0.35);
    bestMetal = 0.7; bestEmissive = 0.0;
  }

  // 4. Sidepods with radiator intakes
  for (int i = -1; i <= 1; i += 2) {
    float sx = float(i) * 0.66;
    if (hitBox(ro, rd, vec3(sx, 0.33, -0.15), vec3(0.22, 0.17, 0.85), t, n) && t < bestT) {
      bestT = t; bestN = n; hit = true;
      bestAlbedo = n.z > 0.5 ? vec3(0.04, 0.045, 0.05) : mix(bodyColor, accentColor, 0.28);
      bestMetal = 0.72; bestEmissive = 0.0;
    }
  }

  // 5. High iconic F1 Rear Wing + endplates + twin struts
  if (hitBox(ro, rd, vec3(0.0, 0.94, -1.58), vec3(0.92, 0.045, 0.24), t, n) && t < bestT) {
    bestT = t; bestN = n; hit = true;
    bestAlbedo = accentColor;
    bestMetal = 0.82; bestEmissive = 0.0;
  }
  for (int i = -1; i <= 1; i += 2) {
    float wx = float(i) * 0.92;
    if (hitBox(ro, rd, vec3(wx, 0.84, -1.58), vec3(0.03, 0.24, 0.28), t, n) && t < bestT) {
      bestT = t; bestN = n; hit = true;
      bestAlbedo = bodyColor;
      bestMetal = 0.78; bestEmissive = 0.0;
    }
    if (hitBox(ro, rd, vec3(float(i) * 0.2, 0.66, -1.48), vec3(0.035, 0.26, 0.08), t, n) && t < bestT) {
      bestT = t; bestN = n; hit = true;
      bestAlbedo = vec3(0.14, 0.15, 0.18);
      bestMetal = 0.85; bestEmissive = 0.0;
    }
  }

  // 6. Wide swept Front Wing
  if (hitBox(ro, rd, vec3(0.0, 0.14, 1.98), vec3(0.96, 0.035, 0.18), t, n) && t < bestT) {
    bestT = t; bestN = n; hit = true;
    bestAlbedo = accentColor;
    bestMetal = 0.75; bestEmissive = 0.0;
  }

  // 7. Driver helmet + dark glossy visor
  if (hitSphere(ro, rd, vec3(0.0, 0.74, 0.06), 0.22, t, n) && t < bestT) {
    bestT = t; bestN = n; hit = true;
    vec3 lp = ro + rd * t - vec3(0.0, 0.74, 0.06);
    float visor = step(0.05, lp.z) * step(-0.04, lp.y) * step(lp.y, 0.1);
    bestAlbedo = visor > 0.5 ? vec3(0.04, 0.06, 0.1) : vec3(0.97, 0.96, 0.92);
    bestMetal = visor > 0.5 ? 0.96 : 0.6;
    bestEmissive = 0.0;
  }

  // 8. Rear glowing LED rain/brake light (iconic bright red center beacon!)
  if (hitBox(ro, rd, vec3(0.0, 0.36, -1.68), vec3(0.12, 0.075, 0.04), t, n) && t < bestT) {
    bestT = t; bestN = n; hit = true;
    float pulse = 0.85 + 0.15 * sin(u_time * 14.0);
    float intensity = mix(1.4, 3.2, brakeBoost) * pulse;
    bestAlbedo = vec3(1.0, 0.1, 0.06);
    bestMetal = 0.1;
    bestEmissive = intensity;
  }

  // 9. Twin exhaust pipes + flickering turbo flame bursts!
  for (int i = -1; i <= 1; i += 2) {
    float ex = float(i) * 0.26;
    if (hitBox(ro, rd, vec3(ex, 0.34, -1.7), vec3(0.065, 0.055, 0.07), t, n) && t < bestT) {
      bestT = t; bestN = n; hit = true;
      bestAlbedo = vec3(0.35, 0.36, 0.4);
      bestMetal = 0.92;
      bestEmissive = 0.0;
    }
    if (flameAmp > 0.05) {
      float fLen = (0.16 + 0.22 * flameAmp) * (0.75 + 0.25 * sin(u_time * 55.0 + float(i) * 2.1));
      if (hitSphere(ro, rd, vec3(ex, 0.34, -1.78 - fLen * 0.5), 0.065 + 0.04 * flameAmp, t, n) && t < bestT) {
        bestT = t; bestN = n; hit = true;
        bestAlbedo = mix(vec3(0.25, 0.55, 1.0), vec3(1.0, 0.65, 0.18), 0.55 + 0.45 * sin(u_time * 70.0));
        bestMetal = 0.0;
        bestEmissive = 2.6 * flameAmp;
      }
    }
  }

  // 10. Four wide racing slick tires (rear extra wide, front slightly narrower & steerable!)
  vec3 wheelCenters[4];
  wheelCenters[0] = vec3(-0.98, 0.36, -1.28); // Rear Left
  wheelCenters[1] = vec3( 0.98, 0.36, -1.28); // Rear Right
  wheelCenters[2] = vec3(-0.9,  0.32,  1.22); // Front Left
  wheelCenters[3] = vec3( 0.9,  0.32,  1.22); // Front Right

  for (int i = 0; i < 4; i++) {
    bool isRear = i < 2;
    vec3 halfSz = isRear ? vec3(0.26, 0.36, 0.4) : vec3(0.2, 0.32, 0.34);
    vec3 wro = ro - wheelCenters[i];
    vec3 wrd = rd;
    // Physically turn front wheels with steer input!
    if (!isRear && abs(steerAng) > 0.01) {
      float cs = cos(-steerAng * 0.35);
      float sn = sin(-steerAng * 0.35);
      wro.xz = mat2(cs, -sn, sn, cs) * wro.xz;
      wrd.xz = mat2(cs, -sn, sn, cs) * wrd.xz;
    }
    if (hitBox(wro, wrd, vec3(0.0), halfSz, t, n) && t < bestT) {
      bestT = t;
      vec3 wn = n;
      if (!isRear && abs(steerAng) > 0.01) {
        float cs = cos(steerAng * 0.35);
        float sn = sin(steerAng * 0.35);
        wn.xz = mat2(cs, -sn, sn, cs) * wn.xz;
      }
      bestN = wn;
      hit = true;
      vec3 lp = wro + wrd * t;
      // Tire rubber tread + spinning sheen streaks
      float angle = atan(lp.y, lp.z) + wheelSpin;
      float tread = 0.04 + 0.025 * sin(angle * 12.0);
      bestAlbedo = vec3(tread, tread, tread * 1.08);
      // Outer metallic alloy rim hubcap
      if (abs(n.x) > 0.5) {
        float r2 = dot(lp.yz, lp.yz);
        if (r2 < (isRear ? 0.045 : 0.036)) {
          bestAlbedo = vec3(0.84, 0.86, 0.9);
          bestMetal = 0.92;
        } else {
          bestMetal = 0.14;
        }
      } else {
        bestMetal = 0.12;
      }
      bestEmissive = 0.0;
    }
  }

  return hit;
}

// Raytraced procedural sky, sun, clouds, Mt. Fuji / mesas / twilight skyline / ocean!
vec3 sampleSky(vec3 rd) {
  float h = clamp(rd.y, 0.0, 1.0);
  vec3 sky = mix(u_skyHorizon, u_skyZenith, pow(h, 0.52));

  vec3 sunD = normalize(u_sunDir);
  float sunDot = max(dot(rd, sunD), 0.0);

  // Soft atmospheric sun glow + crisp glowing disc
  sky += u_sunColor * pow(sunDot, 10.0) * 0.38;
  sky += u_sunColor * pow(sunDot, 140.0) * 1.4;
  sky += u_sunColor * smoothstep(0.9985, 0.9994, sunDot) * 2.8;

  // Volumetric-feeling layered clouds with subtle motion
  if (rd.y > 0.02) {
    vec2 cloudUV = rd.xz / (rd.y + 0.22) * 1.2 + vec2(u_time * 0.015 + u_playerS * 0.0002, u_time * 0.006);
    float c1 = fbm(cloudUV * 1.4);
    float c2 = fbm(cloudUV * 2.8 + vec2(3.1, -1.7));
    float cloudMask = smoothstep(0.46, 0.78, c1 * 0.72 + c2 * 0.28) * smoothstep(0.02, 0.24, rd.y);
    vec3 cloudCol = mix(u_skyHorizon * 1.06, u_sunColor * 1.15, pow(sunDot, 2.2) * 0.7 + 0.2);
    if (u_themeId == 2) cloudCol *= 0.45; // moody twilight clouds at Suzuka
    sky = mix(sky, cloudCol, cloudMask * 0.65);
  }

  // Stars on Suzuka twilight sky
  if (u_themeId == 2 && rd.y > 0.12) {
    vec2 starUV = floor(vec2(atan(rd.x, rd.z) * 120.0, rd.y * 120.0));
    float st = hash21(starUV);
    if (st > 0.994) {
      sky += vec3(0.85, 0.92, 1.0) * (st - 0.994) * 180.0 * smoothstep(0.12, 0.4, rd.y);
    }
  }

  // Horizon landmarks (rotate gently with cumulative track curve!)
  float az = atan(rd.x, rd.z) + u_playerS * 0.0008;

  if (u_themeId == 0) {
    // Iconic snow-capped Mount Fuji + highland ridge
    float ridge = 0.055 + 0.025 * sin(az * 7.0) + 0.015 * sin(az * 13.0 + 1.2);
    float fujiDist = abs(sin(az * 0.5 - 0.18));
    float fujiHeight = max(0.0, 0.245 - fujiDist * 0.92);
    float mtn = max(ridge, fujiHeight);
    if (rd.y < mtn && rd.y > -0.02) {
      float isFuji = step(ridge, fujiHeight);
      float snow = smoothstep(0.155, 0.195, rd.y + 0.014 * sin(az * 42.0)) * isFuji;
      vec3 mCol = mix(u_mountainColor, vec3(0.95, 0.97, 1.0), snow);
      // Atmospheric morning blue fade toward base
      mCol = mix(u_fogColor, mCol, smoothstep(0.0, 0.14, rd.y) * 0.72 + 0.28);
      sky = mCol;
    }
  } else if (u_themeId == 1) {
    // Desert red-rock mesas & stepped silhouettes
    float mesa1 = 0.045 + 0.055 * smoothstep(0.35, 0.42, sin(az * 5.0));
    float mesa2 = 0.03 + 0.08 * smoothstep(0.55, 0.62, sin(az * 3.0 + 1.8));
    float mtn = max(mesa1, mesa2) + 0.006 * sin(az * 24.0);
    if (rd.y < mtn && rd.y > -0.02) {
      vec3 mCol = mix(u_mountainColor, u_skyHorizon, 0.28);
      sky = mCol;
    }
  } else if (u_themeId == 2) {
    // Suzuka twilight peaks + glowing city/paddock skyline lights
    float mtn = 0.05 + 0.045 * abs(sin(az * 6.0)) + 0.018 * sin(az * 17.0);
    if (rd.y < mtn && rd.y > -0.02) {
      vec3 mCol = u_mountainColor * 0.85;
      float cityBand = smoothstep(0.028, 0.004, rd.y) * step(0.65, hash21(vec2(floor(az * 140.0), 1.0)));
      mCol += vec3(1.0, 0.76, 0.35) * cityBand * 0.85;
      sky = mCol;
    }
  } else {
    // Seaside coastal islands + sunlit ocean shimmer band
    float isl = 0.055 * smoothstep(0.76, 0.96, sin(az * 4.0 + 0.9)) + 0.012 * sin(az * 22.0);
    if (rd.y < isl && rd.y > 0.0) {
      sky = u_mountainColor * 0.82;
    } else if (rd.y <= 0.0) {
      // Reflected golden ocean sparkle below horizon
      float wave = sin(rd.x * 90.0 + u_time * 3.5) * 0.5 + 0.5;
      vec3 ocean = mix(vec3(0.04, 0.22, 0.42), u_sunColor, pow(sunDot, 16.0) * (0.45 + 0.55 * wave));
      sky = mix(u_skyHorizon * 0.85, ocean, smoothstep(0.0, -0.08, rd.y));
    }
  }

  return sky;
}

// Crisp retro procedural 80s arcade billboard artwork (zero blurry bitmaps!)
vec3 billboardGraphic(vec2 uv, int variant) {
  // Border frame
  float border = step(0.06, uv.x) * step(uv.x, 0.94) * step(0.1, uv.y) * step(uv.y, 0.9);
  if (border < 0.5) return vec3(0.92, 0.93, 0.95);

  if (variant == 0) {
    // Classic red/white racing stripe ATARI-style sign
    vec3 col = vec3(0.86, 0.1, 0.12);
    float bar = smoothstep(0.03, 0.01, abs(uv.x - 0.5))
      + smoothstep(0.03, 0.01, abs(uv.x - 0.5 - (0.5 - uv.y) * 0.32)) * step(uv.y, 0.82)
      + smoothstep(0.03, 0.01, abs(uv.x - 0.5 + (0.5 - uv.y) * 0.32)) * step(uv.y, 0.82);
    col = mix(col, vec3(0.98, 0.98, 0.96), clamp(bar, 0.0, 1.0));
    return col;
  } else if (variant == 1) {
    // Golden POLE chevron banner
    vec3 col = vec3(0.08, 0.14, 0.34);
    float stripe = step(0.45, fract((uv.x * 2.5 - uv.y * 0.6)));
    col = mix(col, vec3(0.98, 0.78, 0.1), stripe * step(0.26, uv.y) * step(uv.y, 0.74));
    return col;
  } else if (variant == 2) {
    // Checkered flag racing board
    vec2 g = floor(uv * vec2(8.0, 4.0));
    float chk = mod(g.x + g.y, 2.0);
    return mix(vec3(0.06, 0.07, 0.09), vec3(0.96, 0.96, 0.94), chk);
  } else if (variant == 3) {
    // Cyan/amber TURBO stripes
    vec3 col = vec3(0.04, 0.42, 0.68);
    float s1 = step(0.35, uv.y) * step(uv.y, 0.52);
    float s2 = step(0.56, uv.y) * step(uv.y, 0.7);
    col = mix(col, vec3(0.1, 0.92, 0.96), s1);
    col = mix(col, vec3(0.98, 0.6, 0.1), s2);
    return col;
  } else if (variant == 4) {
    // Fuji white/red rising stripes
    vec3 col = vec3(0.96, 0.96, 0.95);
    float sun = smoothstep(0.27, 0.25, length((uv - vec2(0.5, 0.52)) * vec2(1.9, 1.0)));
    col = mix(col, vec3(0.9, 0.12, 0.16), sun);
    return col;
  } else {
    // Emerald GP82 twin band
    vec3 col = vec3(0.06, 0.5, 0.28);
    float band = step(0.38, uv.y) * step(uv.y, 0.62);
    col = mix(col, vec3(0.98, 0.94, 0.85), band);
    float slash = step(0.45, uv.x) * step(uv.x, 0.55);
    col = mix(col, vec3(0.96, 0.66, 0.08), slash * band);
    return col;
  }
}

// Evaluate all roadside 3D props (billboards, curve chevrons, trees, lamps, gantry)
// Used for BOTH primary camera rays AND secondary wet-asphalt reflection rays!
vec4 tracePropsAndGantry(vec3 ro, vec3 rd, float maxT) {
  float bestT = maxT;
  vec3 bestCol = vec3(0.0);
  bool hit = false;
  vec3 sunD = normalize(u_sunDir);

  // --- Classic Start/Finish Checkered Gantry ---
  if (u_gantryRelZ > 0.5 && u_gantryRelZ < maxT) {
    vec4 gtr = sampleTrack(u_gantryRelZ);
    float gx = gtr.x;
    float gy = gtr.y;
    float t;
    vec3 n;
    // Main checkered banner overhead
    vec3 bCenter = vec3(gx, gy + 5.8, u_gantryRelZ);
    if (hitBox(ro, rd, bCenter, vec3(u_roadHalfWidth + 1.4, 0.85, 0.32), t, n) && t < bestT) {
      bestT = t; hit = true;
      vec3 hp = ro + rd * t - bCenter;
      vec2 buv = vec2((hp.x + u_roadHalfWidth + 1.4) / ((u_roadHalfWidth + 1.4) * 2.0), (hp.y + 0.85) / 1.7);
      // Iconic black & white checkered banner + glowing starting lights!
      vec2 chk = floor(buv * vec2(18.0, 4.0));
      vec3 c = mix(vec3(0.06, 0.07, 0.09), vec3(0.97, 0.97, 0.95), mod(chk.x + chk.y, 2.0));
      if (buv.y > 0.62 && buv.x > 0.12 && buv.x < 0.88) c = vec3(0.88, 0.12, 0.14);
      // Center Christmas-tree starting lights housing
      if (abs(hp.x) < 2.9 && abs(hp.y) < 0.65 && n.z < -0.5) {
        c = vec3(0.05, 0.05, 0.06);
        for (int li = 0; li < 4; li++) {
          float lx = -1.95 + float(li) * 1.3;
          float d = length(vec2(hp.x - lx, hp.y));
          if (d < 0.34) {
            bool isGreen = (li == 3);
            bool lit = isGreen ? (u_startLights == 4) : (u_startLights >= (li + 1) && u_startLights < 4);
            c = lit
              ? (isGreen ? vec3(0.25, 2.4, 0.55) : vec3(2.8, 0.25, 0.18))
              : (isGreen ? vec3(0.05, 0.16, 0.06) : vec3(0.2, 0.04, 0.04));
          }
        }
      }
      float diff = max(dot(n, sunD), 0.35);
      bestCol = c * diff;
    }
    // Left & right metallic gantry pillars
    for (int side = -1; side <= 1; side += 2) {
      vec3 pCenter = vec3(gx + float(side) * (u_roadHalfWidth + 1.45), gy + 3.1, u_gantryRelZ);
      if (hitBox(ro, rd, pCenter, vec3(0.28, 3.1, 0.28), t, n) && t < bestT) {
        bestT = t; hit = true;
        float diff = max(dot(n, sunD), 0.3);
        bestCol = vec3(0.75, 0.78, 0.82) * diff;
      }
    }
  }

  // --- Sorted Roadside Props (Billboards, Chevrons, Trees/Lamps) ---
  for (int i = 0; i < 20; i++) {
    if (i >= u_propCount) break;
    vec4 pa = u_propA[i];
    vec4 pb = u_propB[i];
    int pType = int(pa.z + 0.5);
    if (pType == 3) continue; // puddles handled on ground pass

    float pz = pa.y;
    if (pz <= 0.5 || pz > bestT + 6.0) continue;

    vec4 tr = sampleTrack(pz);
    float px = tr.x + pa.x;
    float py = tr.y;
    float sc = pb.x;
    float t;
    vec3 n;

    if (pType == 0) {
      // Classic Arcade Billboard
      vec3 boardC = vec3(px, py + 1.9 * sc, pz);
      if (hitBox(ro, rd, boardC, vec3(2.25 * sc, 0.95 * sc, 0.16), t, n) && t < bestT) {
        bestT = t; hit = true;
        vec3 hp = ro + rd * t - boardC;
        vec2 uv = vec2(hp.x / (4.5 * sc) + 0.5, hp.y / (1.9 * sc) + 0.5);
        vec3 art = abs(n.z) > 0.5 ? billboardGraphic(uv, int(pa.w + 0.5)) : vec3(0.5, 0.52, 0.55);
        float diff = max(dot(n, sunD), 0.42);
        if (u_themeId == 2) diff = max(diff, 0.72); // illuminated billboards at night!
        bestCol = art * diff;
      }
      // Support posts
      vec3 postC = vec3(px, py + 0.55 * sc, pz);
      if (hitBox(ro, rd, postC, vec3(0.14, 0.65 * sc, 0.14), t, n) && t < bestT) {
        bestT = t; hit = true;
        bestCol = vec3(0.28, 0.3, 0.34) * max(dot(n, sunD), 0.35);
      }
    } else if (pType == 1) {
      // Iconic Curve Chevron Warning Arrow Sign (>>> / <<<)
      vec3 signC = vec3(px, py + 1.45, pz);
      if (hitBox(ro, rd, signC, vec3(0.85, 0.85, 0.12), t, n) && t < bestT) {
        bestT = t; hit = true;
        vec3 hp = ro + rd * t - signC;
        vec2 uv = hp.xy / 1.7 + 0.5;
        float dir = pa.w; // +1 right, -1 left
        float arrowX = dir > 0.0 ? uv.x : (1.0 - uv.x);
        float chev = abs(arrowX - 0.5 - (0.5 - abs(uv.y - 0.5)) * 0.7);
        vec3 col = chev < 0.18 ? vec3(0.98, 0.82, 0.08) : vec3(0.08, 0.08, 0.1);
        float border = step(0.07, uv.x) * step(uv.x, 0.93) * step(0.07, uv.y) * step(uv.y, 0.93);
        if (border < 0.5) col = vec3(0.95, 0.18, 0.12);
        // Subtle glow at night for clear curve reading
        float glow = u_themeId == 2 ? 1.25 : 0.92;
        bestCol = col * glow;
      }
    } else if (pType == 2) {
      if (u_themeId == 2) {
        // Suzuka glowing stadium floodlight pole
        vec3 poleC = vec3(px, py + 3.8 * sc, pz);
        if (hitBox(ro, rd, poleC, vec3(0.14, 3.8 * sc, 0.14), t, n) && t < bestT) {
          bestT = t; hit = true;
          bestCol = vec3(0.22, 0.24, 0.28);
        }
        vec3 lampC = vec3(px - sign(pa.x) * 0.6, py + 7.5 * sc, pz);
        if (hitSphere(ro, rd, lampC, 0.52 * sc, t, n) && t < bestT) {
          bestT = t; hit = true;
          bestCol = vec3(2.8, 2.5, 2.0);
        }
      } else {
        // Stylized pine/palm tree silhouette with sunlit shading
        vec3 trunkC = vec3(px, py + 1.3 * sc, pz);
        if (hitBox(ro, rd, trunkC, vec3(0.22 * sc, 1.3 * sc, 0.22 * sc), t, n) && t < bestT) {
          bestT = t; hit = true;
          bestCol = vec3(0.28, 0.18, 0.11) * max(dot(n, sunD), 0.35);
        }
        vec3 crownC = vec3(px, py + 3.1 * sc, pz);
        if (hitSphere(ro, rd, crownC, 1.45 * sc, t, n) && t < bestT) {
          bestT = t; hit = true;
          float diff = max(dot(n, sunD), 0.32);
          vec3 leaf = u_themeId == 1
            ? vec3(0.45, 0.48, 0.22)
            : u_themeId == 3
            ? vec3(0.12, 0.48, 0.2)
            : vec3(0.08, 0.36, 0.16);
          bestCol = leaf * (diff + 0.15 * max(n.y, 0.0));
        }
      }
    }
  }

  return hit ? vec4(bestCol, bestT) : vec4(0.0, 0.0, 0.0, -1.0);
}

// Compute real shadow cast on the road surface by F1 cars & overhead gantry
float computeRoadShadow(vec3 worldPos, float zTrack) {
  float shadow = 1.0;
  vec3 sunD = normalize(u_sunDir);
  vec4 tr = sampleTrack(zTrack);

  // Overhead gantry shadow band
  if (abs(zTrack - u_gantryRelZ) < 1.8 && abs(worldPos.x - tr.x) < u_roadHalfWidth + 1.6) {
    shadow *= 0.48;
  }

  // Contact + directional soft shadow beneath each rival car
  for (int i = 0; i < 7; i++) {
    if (i >= u_carCount) break;
    vec4 cp = u_carPos[i];
    vec4 ctr = sampleTrack(cp.y);
    float dx = (worldPos.x - (ctr.x + cp.x)) + sunD.x * 0.45;
    float dz = (zTrack - cp.y) + sunD.z * 0.45;
    float el = length(vec2(dx / 1.35, dz / 2.2));
    float carSh = smoothstep(0.65, 1.15, el);
    shadow = min(shadow, mix(0.28, 1.0, carSh));
  }

  // Player car soft contact shadow
  float pz = u_camBack;
  vec4 ptr = sampleTrack(pz);
  float pdx = (worldPos.x - (ptr.x + u_playerX)) + sunD.x * 0.3;
  float pdz = (zTrack - pz) + sunD.z * 0.3;
  float pel = length(vec2(pdx / 1.38, pdz / 2.25));
  shadow = min(shadow, mix(0.24, 1.0, smoothstep(0.65, 1.18, pel)));

  return shadow;
}

// Trace secondary reflection ray over the wet asphalt / puddles
vec3 traceReflection(vec3 hitPos, vec3 rDir) {
  // Base sky reflection (always present!)
  vec3 col = sampleSky(rDir);

  // Reflect roadside billboards, chevrons & start gantry!
  vec4 propHit = tracePropsAndGantry(hitPos, rDir, 140.0);
  if (propHit.w > 0.0) {
    float pFog = 1.0 - exp(-propHit.w * u_fogDensity * 1.1);
    col = mix(propHit.rgb, u_fogColor, clamp(pFog, 0.0, 0.85));
  }

  // Reflect glowing rival cars in the wet asphalt right beneath them!
  for (int i = 0; i < 7; i++) {
    if (i >= u_carCount) break;
    vec4 cp = u_carPos[i];
    if (cp.y < hitPos.z - 4.0 || cp.y > hitPos.z + 90.0) continue;
    vec4 ctr = sampleTrack(cp.y);
    vec3 cWorld = vec3(ctr.x + cp.x, ctr.y, cp.y);
    float ct;
    vec3 cn;
    vec3 calb;
    float cmet;
    float cemi;
    if (traceF1Car(hitPos - cWorld, rDir, u_carColor[i], u_carAccent[i], cp.z, 0.0, 0.0, 0.2, 85.0, ct, cn, calb, cmet, cemi)) {
      if (propHit.w < 0.0 || ct < propHit.w) {
        col = calb * (0.9 + cemi * 0.8);
        break;
      }
    }
  }

  return col;
}

void main() {
  // Normalized screen coords (-1..1) corrected for aspect ratio
  vec2 p = (gl_FragCoord.xy - 0.5 * u_resolution) / min(u_resolution.x, u_resolution.y);

  // Camera banking roll during high-speed cornering
  float cr = cos(u_camRoll);
  float sr = sin(u_camRoll);
  p = mat2(cr, -sr, sr, cr) * p;

  // Build primary camera ray in track-tangent world space
  vec3 ro = vec3(u_playerX + u_camOffsetX, u_camHeight, 0.0);
  if (u_cameraMode == 2) {
    // Low cockpit / helmet view right inside the F1 car
    ro = vec3(u_playerX, u_camHeight, u_camBack - 0.12);
  }
  vec3 rd = normalize(vec3(p.x, p.y - u_camPitch, u_focalLength));

  vec3 sunD = normalize(u_sunDir);
  vec3 color = sampleSky(rd);
  float sceneT = MAX_DIST;
  vec3 scenePos = ro + rd * MAX_DIST;

  // --- 1. Analytical + bisected intersection with curved 3D terrain & road ---
  // Fast march along ray finding crossing where ray.y <= track.y(ray.z)
  if (rd.z > 0.02) {
    float tPrev = 0.2;
    float yPrevDiff = (ro.y + rd.y * tPrev) - sampleTrack(ro.z + rd.z * tPrev).y;
    bool hitGround = false;
    float tHit = 0.0;

    float stepSz = 1.6;
    for (int i = 0; i < 42; i++) {
      float tCur = tPrev + stepSz;
      if (tCur > MAX_DIST) break;
      float zCur = ro.z + rd.z * tCur;
      float yDiff = (ro.y + rd.y * tCur) - sampleTrack(zCur).y;
      if (yDiff <= 0.0 && yPrevDiff > 0.0) {
        // 5-iteration binary search for razor-sharp horizon & hill precision!
        float lo = tPrev;
        float hi = tCur;
        for (int b = 0; b < 5; b++) {
          float mid = 0.5 * (lo + hi);
          float mDiff = (ro.y + rd.y * mid) - sampleTrack(ro.z + rd.z * mid).y;
          if (mDiff > 0.0) lo = mid;
          else hi = mid;
        }
        tHit = 0.5 * (lo + hi);
        hitGround = true;
        break;
      }
      tPrev = tCur;
      yPrevDiff = yDiff;
      stepSz *= 1.075; // adaptive step growth toward horizon
    }

    if (hitGround) {
      sceneT = tHit;
      scenePos = ro + rd * tHit;
      vec4 tr = sampleTrack(scenePos.z);
      float trackS = u_playerS + scenePos.z;
      float lat = scenePos.x - tr.x;
      float absLat = abs(lat);

      // Exact surface normal from real track hill slope
      vec3 N = normalize(vec3(0.0, 1.0, -tr.w));
      float ndv = max(dot(N, -rd), 0.001);
      float fresnel = pow(1.0 - ndv, 4.0);

      // Procedural road, curbs, checkered start line, racing groove & grass/sand/ocean!
      vec3 albedo = u_grassA;
      float roughness = 0.92;
      float reflectivity = 0.03;
      float isOil = 0.0;

      // Striped grass/sand alternating bands create classic Pole Position speed sensation!
      float band = step(0.5, fract(trackS / 18.0));

      if (absLat <= u_roadHalfWidth) {
        // Main asphalt road surface
        float grain = noise(vec2(lat * 2.8, trackS * 1.1));
        albedo = u_asphaltBase * (0.9 + 0.22 * grain);

        // Dark twin rubber racing groove streaks
        float groove = smoothstep(1.3, 0.2, abs(absLat - 2.3));
        albedo = mix(albedo, albedo * 0.72, groove * 0.55);

        // Authentic subtle asphalt longitudinal speed sheen
        roughness = mix(0.46, 0.22, u_wetness * 0.6);
        reflectivity = mix(0.08, 0.52, u_wetness);

        // Dashed white lane divider & crisp edge lines
        float centerDash = smoothstep(0.16, 0.08, absLat) * step(0.45, fract(trackS / 10.0));
        float edgeLine = smoothstep(0.28, 0.14, abs(absLat - (u_roadHalfWidth - 0.55)));
        albedo = mix(albedo, vec3(0.95, 0.95, 0.93), max(centerDash * 0.72, edgeLine * 0.95));

        // Iconic checkered Start/Finish line band right under gantry!
        if (abs(scenePos.z - u_gantryRelZ) < 2.2) {
          vec2 ck = floor(vec2(lat * 1.25, (scenePos.z - u_gantryRelZ) * 1.1));
          albedo = mix(vec3(0.06, 0.06, 0.07), vec3(0.97, 0.97, 0.95), mod(ck.x + ck.y, 2.0));
        }

        // Check raytraced iridescent oil slicks & rainwater mirror puddles!
        for (int i = 0; i < 20; i++) {
          if (i >= u_propCount) break;
          vec4 pa = u_propA[i];
          if (int(pa.z + 0.5) != 3) continue;
          float sc = u_propB[i].x;
          float pdz = scenePos.z - pa.y;
          float pdx = lat - pa.x;
          float d = length(vec2(pdx / (sc * 1.15), pdz / (sc * 1.85)));
          if (d < 1.0) {
            float mask = smoothstep(1.0, 0.58, d);
            reflectivity = mix(reflectivity, 0.92, mask);
            roughness = mix(roughness, 0.04, mask);
            if (pa.w < 0.5) {
              // Iridescent rainbow oil slick sheen
              isOil = max(isOil, mask);
              vec3 oilCol = 0.5 + 0.5 * cos(6.28318 * (d * 1.6 + u_time * 0.18 + vec3(0.0, 0.33, 0.67)));
              albedo = mix(albedo, oilCol * 0.25 + vec3(0.03), mask * 0.75);
            } else {
              // Dark mirror rain puddle
              albedo = mix(albedo, vec3(0.03, 0.04, 0.06), mask * 0.62);
            }
          }
        }
      } else if (absLat <= u_roadHalfWidth + 1.15) {
        // Iconic raised red-and-white / amber-white / cyan-white rumble curbs
        float curbStripe = step(0.5, fract(trackS / 5.2));
        albedo = mix(u_curbA, u_curbB, curbStripe);
        roughness = 0.6;
        reflectivity = 0.16;
      } else if (absLat <= u_roadHalfWidth + 1.75) {
        // Compact gravel/shoulder strip beside metallic guardrail
        albedo = mix(u_grassB * 0.75, vec3(0.45, 0.44, 0.42), 0.55);
      } else if (u_themeId == 3 && lat > u_roadHalfWidth + 14.0) {
        // Sparkling raytraced ocean along the right side of Seaside Course!
        float wave = sin(lat * 0.8 + trackS * 0.15 + u_time * 2.4) * 0.5 + 0.5;
        albedo = mix(vec3(0.02, 0.22, 0.44), vec3(0.04, 0.36, 0.58), wave);
        N = normalize(vec3(sin(trackS * 0.25 + u_time * 2.0) * 0.04, 1.0, cos(lat * 0.35 + u_time * 1.6) * 0.04));
        reflectivity = 0.84;
        roughness = 0.08;
      } else {
        // Classic alternating speed bands across grass / desert sand / beach
        albedo = mix(u_grassA, u_grassB, band);
        float tex = noise(vec2(lat * 0.35, trackS * 0.12));
        albedo *= 0.92 + 0.16 * tex;
      }

      // Guardrail metallic specular sheen right outside curb
      float railDist = abs(absLat - (u_roadHalfWidth + 4.9));
      if (railDist < 0.28) {
        albedo = vec3(0.72, 0.74, 0.78);
        reflectivity = 0.75;
      }

      // Compute directional sun lighting & real soft raytraced shadow
      float shadow = computeRoadShadow(scenePos, scenePos.z);
      float diff = max(dot(N, sunD), 0.0) * shadow;
      float ambient = u_themeId == 2 ? 0.32 : 0.42;

      vec3 col = albedo * (ambient + diff * 0.88 * u_sunColor);

      // Suzuka warm stadium light pools along wet tarmac
      if (u_themeId == 2 && absLat < u_roadHalfWidth + 1.5) {
        float pool = pow(0.5 + 0.5 * cos(trackS * 0.16), 6.0);
        col += vec3(0.45, 0.4, 0.32) * pool * (absLat < u_roadHalfWidth ? 0.55 : 0.25);
      }

      // Secondary raytraced Fresnel reflection pass (true mirrors on puddles & wet road!)
      float reflWeight = clamp(reflectivity * (0.28 + 0.72 * fresnel), 0.0, 0.88);
      if (reflWeight > 0.06 && scenePos.z < 185.0) {
        vec3 rDir = reflect(rd, N);
        vec3 reflCol = traceReflection(scenePos + N * 0.03, rDir);
        col = mix(col, reflCol, reflWeight);
      }

      // Crisp specular sun highlight on wet asphalt
      vec3 halfV = normalize(sunD - rd);
      float specPow = mix(24.0, 180.0, 1.0 - roughness);
      col += u_sunColor * pow(max(dot(N, halfV), 0.0), specPow) * reflectivity * 0.9 * shadow;

      // Subtle iridescent edge sparkle on oil slicks
      if (isOil > 0.05) {
        col += vec3(0.18, 0.24, 0.3) * isOil * fresnel;
      }

      // Exponential atmospheric distance fog
      float fog = 1.0 - exp(-sceneT * u_fogDensity);
      color = mix(col, u_fogColor, clamp(fog, 0.0, 1.0));
    }
  }

  // --- 2. Roadside 3D Props (Billboards, Chevrons, Trees/Lamps, Start Gantry) ---
  vec4 propHit = tracePropsAndGantry(ro, rd, sceneT);
  if (propHit.w > 0.0 && propHit.w < sceneT) {
    sceneT = propHit.w;
    float fog = 1.0 - exp(-sceneT * u_fogDensity);
    color = mix(propHit.rgb, u_fogColor, clamp(fog, 0.0, 1.0));
  }

  // --- 3. Raytraced Rival Formula 1 Cars (depth-sorted nearest to farthest) ---
  for (int i = 0; i < 7; i++) {
    if (i >= u_carCount) break;
    vec4 cp = u_carPos[i];
    if (cp.y < 1.0 || cp.y > sceneT + 5.0) continue;
    vec4 ctr = sampleTrack(cp.y);
    vec3 cPos = vec3(ctr.x + cp.x, ctr.y, cp.y);

    // Subtle yaw alignment with road curvature + cornering roll
    float yaw = -ctr.z * 0.35;
    float roll = cp.w * 0.14;
    vec3 lro = ro - cPos;
    vec3 lrd = rd;
    float cy = cos(-yaw); float sy = sin(-yaw);
    lro.xz = mat2(cy, -sy, sy, cy) * lro.xz;
    lrd.xz = mat2(cy, -sy, sy, cy) * lrd.xz;
    float cr2 = cos(-roll); float sr2 = sin(-roll);
    lro.xy = mat2(cr2, -sr2, sr2, cr2) * lro.xy;
    lrd.xy = mat2(cr2, -sr2, sr2, cr2) * lrd.xy;

    float ct; vec3 cn; vec3 calb; float cmet; float cemi;
    vec3 tint = mix(u_carColor[i], vec3(1.0, 0.95, 0.7), u_carHit[i]);
    if (traceF1Car(lro, lrd, tint, u_carAccent[i], cp.z, -ctr.z * 0.25, 0.0, 0.25, sceneT, ct, cn, calb, cmet, cemi)) {
      sceneT = ct;
      // Rotate normal back to world space
      cn.xy = mat2(cr2, sr2, -sr2, cr2) * cn.xy;
      cn.xz = mat2(cy, sy, -sy, cy) * cn.xz;
      cn = normalize(cn);

      float ndv = max(dot(cn, -rd), 0.001);
      float fr = 0.08 + 0.92 * pow(1.0 - ndv, 4.0);
      float diff = max(dot(cn, sunD), 0.22);
      vec3 halfV = normalize(sunD - rd);
      float spec = pow(max(dot(cn, halfV), 0.0), 64.0) * 1.15;
      vec3 refl = sampleSky(reflect(rd, cn));
      vec3 lit = calb * (diff * u_sunColor * 0.95 + 0.28) + u_sunColor * spec * cmet;
      lit = mix(lit, refl, fr * cmet * 0.65);
      lit += calb * cemi;

      float fog = 1.0 - exp(-sceneT * u_fogDensity);
      color = mix(lit, u_fogColor, clamp(fog, 0.0, 1.0));
    }
  }

  // --- 4. Player's Iconic Red/White 1982 F1 Car (always heroically crisp!) ---
  if (u_cameraMode != 2 && u_invulnBlink < 0.5) {
    vec4 ptr = sampleTrack(u_camBack);
    float bounce = sin(u_time * (22.0 + u_speed * 0.08)) * 0.014 * clamp(u_speed / 260.0, 0.0, 1.0);
    // Crash airborne flip tumble!
    float crashLift = u_crashProgress > 0.0 ? sin(u_crashProgress * 3.14159) * 2.4 : 0.0;
    vec3 pPos = vec3(ptr.x + u_playerX, ptr.y + bounce + crashLift, u_camBack);

    float yaw = -u_playerSteer * 0.16;
    float roll = u_playerLean * 0.14 + u_crashProgress * 2.8;
    vec3 lro = ro - pPos;
    vec3 lrd = rd;
    float cy = cos(-yaw); float sy = sin(-yaw);
    lro.xz = mat2(cy, -sy, sy, cy) * lro.xz;
    lrd.xz = mat2(cy, -sy, sy, cy) * lrd.xz;
    float crp = cos(-roll); float srp = sin(-roll);
    lro.xy = mat2(crp, -srp, srp, crp) * lro.xy;
    lrd.xy = mat2(crp, -srp, srp, crp) * lrd.xy;

    float pt; vec3 pn; vec3 palb; float pmet; float pemi;
    // Iconic 1982 Pole Position Crimson Red & Racing White livery!
    vec3 heroBody = vec3(0.92, 0.11, 0.13);
    vec3 heroAccent = vec3(0.98, 0.97, 0.94);

    if (traceF1Car(lro, lrd, heroBody, heroAccent, u_wheelPhase, u_playerSteer, u_brakeGlow, u_exhaustFlame, sceneT, pt, pn, palb, pmet, pemi)) {
      sceneT = pt;
      pn.xy = mat2(crp, srp, -srp, crp) * pn.xy;
      pn.xz = mat2(cy, sy, -sy, cy) * pn.xz;
      pn = normalize(pn);

      float ndv = max(dot(pn, -rd), 0.001);
      float fr = 0.1 + 0.9 * pow(1.0 - ndv, 3.8);
      float diff = max(dot(pn, sunD), 0.25);
      vec3 halfV = normalize(sunD - rd);
      float spec = pow(max(dot(pn, halfV), 0.0), 82.0) * 1.4;
      vec3 rim = u_skyHorizon * pow(1.0 - ndv, 3.0) * 0.45;
      vec3 refl = sampleSky(reflect(rd, pn));

      vec3 lit = palb * (diff * u_sunColor * 0.95 + 0.3) + u_sunColor * spec * pmet + rim;
      lit = mix(lit, refl, fr * pmet * 0.72);
      lit += palb * pemi;
      color = lit;
    }

    // --- Volumetric Raytraced Fireball Explosion on Crash! ---
    if (u_crashProgress > 0.01 && u_crashProgress < 0.98) {
      float expR = 0.7 + sin(u_crashProgress * 3.14159) * 3.1;
      vec3 expC = pPos + vec3(0.0, 0.85, 0.0);
      vec3 oc = ro - expC;
      float b = dot(oc, rd);
      float c = dot(oc, oc) - expR * expR;
      float h = b * b - c;
      if (h > 0.0) {
        float edge = clamp(sqrt(h) / expR, 0.0, 1.0);
        float noiseE = fbm(vec2(p.x * 4.5 + u_time * 3.0, p.y * 4.5 - u_time * 2.5));
        float density = smoothstep(0.15, 0.85, edge * (0.65 + noiseE * 0.7)) * (1.0 - u_crashProgress * 0.75);
        vec3 fire = mix(vec3(0.12, 0.09, 0.08), vec3(1.0, 0.42, 0.05), smoothstep(0.1, 0.6, edge));
        fire = mix(fire, vec3(2.8, 2.2, 1.1), smoothstep(0.6, 0.95, edge) * (1.0 - u_crashProgress));
        color = mix(color, fire, clamp(density, 0.0, 0.95));
      }
    }
  }

  // --- 5. Visceral High-Speed Peripheral Motion Streaks & Slipstream Wind ---
  float spdFactor = clamp((u_speed - 175.0) / 180.0, 0.0, 1.0);
  if (spdFactor > 0.01) {
    vec2 sp = v_uv - 0.5;
    float rDist = length(sp);
    float angle = atan(sp.y, sp.x);
    float streak = pow(max(0.0, sin(angle * 48.0 + sin(u_time * 18.0) * 0.8)), 16.0);
    float mask = smoothstep(0.28, 0.72, rDist) * streak * spdFactor * (0.22 + u_slipstream * 0.42);
    vec3 streakCol = u_slipstream > 0.2 ? vec3(0.45, 0.92, 1.0) : vec3(1.0, 0.96, 0.88);
    color += streakCol * mask;
  }

  // --- 6. ACES Filmic Tone Mapping + Crisp Arcade Contrast ---
  color = max(color, vec3(0.0));
  color = (color * (2.51 * color + 0.03)) / (color * (2.43 * color + 0.59) + 0.14);
  // Subtle saturation lift for vibrant glossy 80s arcade pop
  float luma = dot(color, vec3(0.299, 0.587, 0.114));
  color = mix(vec3(luma), color, 1.14);
  color = pow(clamp(color, 0.0, 1.0), vec3(1.0 / 2.2));

  // Gentle vignette
  vec2 vig = v_uv - 0.5;
  color *= 1.0 - dot(vig, vig) * 0.24;

  fragColor = vec4(color, 1.0);
}
`;
