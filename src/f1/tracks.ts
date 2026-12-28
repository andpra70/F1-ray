export type TrackId = 'fuji' | 'test' | 'suzuka' | 'seaside';

export interface TrackSegmentDef {
  /** Length of segment in meters */
  length: number;
  /** Curvature: positive = right turn, negative = left turn (rad per 100m scaled) */
  curve: number;
  /** Elevation delta slope (height gain over segment in meters) */
  hill: number;
}

export interface TrackProp {
  /** Distance along track (meters) */
  s: number;
  /** Lateral offset from road center (meters; > 0 right, < 0 left) */
  x: number;
  /**
   * Prop type:
   * 0 = billboard (Atari / Pole / Fuji / GP / Turbo / Namco)
   * 1 = chevron curve sign (points toward turn)
   * 2 = tree / lamp / palm depending on theme
   * 3 = puddle / oil slick on road
   */
  type: 0 | 1 | 2 | 3;
  /** Variant index (e.g. billboard graphic 0..5, chevron dir +1/-1, puddle size) */
  variant: number;
  /** Scale multiplier */
  scale: number;
}

export interface TrackTheme {
  id: number; // 0=fuji, 1=test, 2=suzuka, 3=seaside
  skyZenith: [number, number, number];
  skyHorizon: [number, number, number];
  sunDir: [number, number, number];
  sunColor: [number, number, number];
  fogColor: [number, number, number];
  fogDensity: number;
  grassA: [number, number, number];
  grassB: [number, number, number];
  asphaltBase: [number, number, number];
  curbA: [number, number, number];
  curbB: [number, number, number];
  mountainColor: [number, number, number];
  accentHex: string;
  wetness: number; // 0..1 overall road specular reflection intensity
  isOcean: boolean;
  isNight: boolean;
}

export interface MiniMapPoint {
  x: number;
  y: number;
}

export interface TrackSample {
  curve: number;
  slope: number;
  y: number;
}

export interface TrackData {
  id: TrackId;
  level: number;
  name: string;
  subtitle: string;
  totalLength: number; // meters
  roadHalfWidth: number;
  qualifyTime: number; // seconds to complete 1 qualifying lap
  raceStartTime: number; // initial seconds for lap 1 in Grand Prix
  lapBonusTime: number; // seconds added on crossing start/finish in GP
  laps: number;
  rivalBaseSpeed: number; // km/h scale factor
  theme: TrackTheme;
  segments: TrackSegmentDef[];
  /** Uniformly sampled track every SAMPLE_STEP meters for fast O(1) lookup */
  sampleStep: number;
  samples: TrackSample[];
  props: TrackProp[];
  /** Normalized 2D circuit points (0..100 SVG space) for the mini-map */
  miniMap: MiniMapPoint[];
  /** Arc-length fractions (0..1) corresponding to miniMap points */
  miniMapLength: number;
  /** Precomputed cumulative heading angle at each sample for smooth mini-map dot */
  headingAtSample: number[];
}

export const SAMPLE_STEP = 8; // 8m per sample
export const ROAD_HALF_WIDTH = 7.2; // wide authentic Pole Position arcade tarmac

const TRACK_DEFINITIONS: Record<
  TrackId,
  {
    level: number;
    name: string;
    subtitle: string;
    qualifyTime: number;
    raceStartTime: number;
    lapBonusTime: number;
    laps: number;
    rivalBaseSpeed: number;
    theme: TrackTheme;
    segments: TrackSegmentDef[];
    seed: number;
  }
> = {
  // 1. FUJI SPEEDWAY (1982 Pole Position classic — iconic Mt. Fuji & fast flowing bends)
  fuji: {
    level: 1,
    name: 'Fuji',
    subtitle: 'Monte Fuji · Classico',
    qualifyTime: 58,
    raceStartTime: 48,
    lapBonusTime: 30,
    laps: 4,
    rivalBaseSpeed: 1.0,
    seed: 1982,
    theme: {
      id: 0,
      skyZenith: [0.11, 0.34, 0.78],
      skyHorizon: [0.68, 0.84, 0.99],
      sunDir: [-0.36, 0.38, 0.85],
      sunColor: [1.0, 0.94, 0.8],
      fogColor: [0.64, 0.8, 0.96],
      fogDensity: 0.0046,
      grassA: [0.12, 0.44, 0.16],
      grassB: [0.09, 0.35, 0.13],
      asphaltBase: [0.12, 0.13, 0.15],
      curbA: [0.92, 0.12, 0.12],
      curbB: [0.96, 0.96, 0.94],
      mountainColor: [0.22, 0.31, 0.48],
      accentHex: '#ef4444',
      wetness: 0.56,
      isOcean: false,
      isNight: false,
    },
    segments: [
      { length: 240, curve: 0.0, hill: 0.0 },       // Main start/finish straight
      { length: 160, curve: 0.62, hill: 1.4 },      // Turn 1 sweeping right
      { length: 130, curve: 0.35, hill: 0.8 },
      { length: 180, curve: 0.0, hill: -1.6 },      // Short chute
      { length: 160, curve: -0.58, hill: -0.6 },    // Fast left sweep
      { length: 140, curve: 0.0, hill: 1.0 },
      { length: 180, curve: 0.78, hill: 2.0 },      // Hairpin-like right bend
      { length: 130, curve: 0.42, hill: -1.2 },
      { length: 170, curve: 0.0, hill: -0.8 },
      { length: 150, curve: -0.72, hill: 0.5 },     // Left reverse curve
      { length: 140, curve: 0.46, hill: 1.2 },      // S-chicane right
      { length: 160, curve: 0.58, hill: -1.4 },     // Final long right onto straight
      { length: 220, curve: 0.0, hill: 0.0 },       // Final sprint home
    ],
  },

  // 2. TEST TRACK (Pole Position II — blazing high-speed desert sunset oval & bends)
  test: {
    level: 2,
    name: 'Test',
    subtitle: 'Deserto · Alta velocità',
    qualifyTime: 52,
    raceStartTime: 44,
    lapBonusTime: 26,
    laps: 4,
    rivalBaseSpeed: 1.08,
    seed: 1983,
    theme: {
      id: 1,
      skyZenith: [0.22, 0.14, 0.42],
      skyHorizon: [0.98, 0.52, 0.24],
      sunDir: [0.22, 0.21, 0.95],
      sunColor: [1.0, 0.68, 0.34],
      fogColor: [0.88, 0.5, 0.3],
      fogDensity: 0.0044,
      grassA: [0.68, 0.41, 0.22],
      grassB: [0.58, 0.34, 0.18],
      asphaltBase: [0.13, 0.12, 0.14],
      curbA: [0.96, 0.56, 0.08],
      curbB: [0.97, 0.95, 0.9],
      mountainColor: [0.46, 0.22, 0.2],
      accentHex: '#f59e0b',
      wetness: 0.62,
      isOcean: false,
      isNight: false,
    },
    segments: [
      { length: 260, curve: 0.0, hill: 0.0 },
      { length: 240, curve: 0.52, hill: 1.8 },      // Long fast banked right
      { length: 180, curve: 0.48, hill: -1.4 },
      { length: 250, curve: 0.0, hill: -0.6 },      // Blistering back straight
      { length: 170, curve: -0.55, hill: 1.6 },     // Fast left kink
      { length: 210, curve: 0.58, hill: 0.8 },      // High-speed sweeper
      { length: 190, curve: 0.54, hill: -1.8 },     // Sweeper exit downhill
      { length: 180, curve: 0.0, hill: 0.0 },
      { length: 160, curve: 0.44, hill: 0.6 },
      { length: 260, curve: 0.0, hill: 0.0 },
    ],
  },

  // 3. SUZUKA (Pole Position II — technical twilight S-curves & elevation)
  suzuka: {
    level: 3,
    name: 'Suzuka',
    subtitle: 'Notturno · Curve tecniche',
    qualifyTime: 62,
    raceStartTime: 50,
    lapBonusTime: 32,
    laps: 4,
    rivalBaseSpeed: 1.15,
    seed: 2048,
    theme: {
      id: 2,
      skyZenith: [0.03, 0.05, 0.14],
      skyHorizon: [0.16, 0.22, 0.42],
      sunDir: [-0.45, 0.16, 0.88],
      sunColor: [0.95, 0.72, 0.48],
      fogColor: [0.11, 0.16, 0.3],
      fogDensity: 0.0052,
      grassA: [0.05, 0.22, 0.14],
      grassB: [0.04, 0.17, 0.11],
      asphaltBase: [0.09, 0.1, 0.13],
      curbA: [0.06, 0.72, 0.85],
      curbB: [0.96, 0.96, 0.98],
      mountainColor: [0.07, 0.09, 0.18],
      accentHex: '#06b6d4',
      wetness: 0.82, // Rain-slick twilight tarmac for stunning raytracing reflections!
      isOcean: false,
      isNight: true,
    },
    segments: [
      { length: 220, curve: 0.0, hill: 0.0 },
      { length: 130, curve: 0.65, hill: 1.2 },      // Fast right
      { length: 120, curve: -0.78, hill: 1.6 },     // Famous S-curve left
      { length: 120, curve: 0.78, hill: -1.4 },     // Famous S-curve right
      { length: 120, curve: -0.72, hill: -1.0 },    // S-curve left
      { length: 140, curve: 0.0, hill: 0.8 },
      { length: 160, curve: 0.92, hill: 2.4 },      // Steep hairpin right
      { length: 130, curve: -0.45, hill: -2.6 },    // Plunging downhill kink
      { length: 180, curve: 0.0, hill: 0.0 },       // Straightaway
      { length: 150, curve: 0.82, hill: 1.4 },      // Spoon curve
      { length: 140, curve: 0.6, hill: -0.8 },
      { length: 140, curve: -0.85, hill: -0.6 },    // Tight Casio triangle chicane
      { length: 120, curve: 0.76, hill: 0.0 },
      { length: 200, curve: 0.0, hill: 0.0 },
    ],
  },

  // 4. SEASIDE (Pole Position II — golden coastal circuit with sparkling ocean horizon)
  seaside: {
    level: 4,
    name: 'Seaside',
    subtitle: 'Costa · Tramonto sul mare',
    qualifyTime: 60,
    raceStartTime: 48,
    lapBonusTime: 30,
    laps: 4,
    rivalBaseSpeed: 1.22,
    seed: 3104,
    theme: {
      id: 3,
      skyZenith: [0.1, 0.25, 0.56],
      skyHorizon: [0.98, 0.68, 0.48],
      sunDir: [0.32, 0.17, 0.93],
      sunColor: [1.0, 0.84, 0.56],
      fogColor: [0.85, 0.66, 0.56],
      fogDensity: 0.0042,
      grassA: [0.76, 0.66, 0.44],
      grassB: [0.68, 0.58, 0.37],
      asphaltBase: [0.12, 0.13, 0.16],
      curbA: [0.94, 0.24, 0.36],
      curbB: [0.98, 0.98, 0.96],
      mountainColor: [0.24, 0.36, 0.52],
      accentHex: '#f43f5e',
      wetness: 0.74,
      isOcean: true,
      isNight: false,
    },
    segments: [
      { length: 220, curve: 0.0, hill: 0.0 },
      { length: 170, curve: 0.74, hill: 1.2 },      // Harbor bend right
      { length: 130, curve: -0.68, hill: 1.0 },     // Lighthouse chicane
      { length: 190, curve: 0.0, hill: -1.8 },      // Coastal drop
      { length: 180, curve: 0.88, hill: 0.8 },      // Pier hairpin
      { length: 160, curve: 0.45, hill: -1.2 },
      { length: 150, curve: -0.78, hill: 1.6 },     // Cliffside left
      { length: 150, curve: 0.65, hill: 0.4 },
      { length: 160, curve: 0.0, hill: -1.2 },
      { length: 150, curve: -0.82, hill: -0.6 },    // Beach sweeper left
      { length: 160, curve: 0.76, hill: 0.8 },      // Final bay curve
      { length: 210, curve: 0.0, hill: 0.0 },
    ],
  },
};

export const TRACK_ORDER: TrackId[] = ['fuji', 'test', 'suzuka', 'seaside'];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildTrack(id: TrackId): TrackData {
  const def = TRACK_DEFINITIONS[id];
  const totalLength = def.segments.reduce((sum, s) => sum + s.length, 0);
  const sampleCount = Math.ceil(totalLength / SAMPLE_STEP);

  // Sample curvature and elevation smoothly with rounded transitions
  const rawCurve = new Float32Array(sampleCount);
  const rawSlope = new Float32Array(sampleCount);

  let segStart = 0;
  for (const seg of def.segments) {
    const segEnd = segStart + seg.length;
    const i0 = Math.max(0, Math.floor(segStart / SAMPLE_STEP));
    const i1 = Math.min(sampleCount - 1, Math.floor(segEnd / SAMPLE_STEP));
    const slope = seg.hill / Math.max(1, seg.length);
    for (let i = i0; i <= i1; i++) {
      rawCurve[i] = seg.curve;
      rawSlope[i] = slope;
    }
    segStart = segEnd;
  }

  // Smooth transitions using circular moving average (creates authentic flowing arcade corners!)
  const samples: TrackSample[] = [];
  const win = 5;
  let curY = 0;
  for (let i = 0; i < sampleCount; i++) {
    let cSum = 0;
    let sSum = 0;
    let count = 0;
    for (let k = -win; k <= win; k++) {
      const idx = (i + k + sampleCount) % sampleCount;
      const weight = win + 1 - Math.abs(k);
      cSum += rawCurve[idx] * weight;
      sSum += rawSlope[idx] * weight;
      count += weight;
    }
    const curve = cSum / count;
    const slope = sSum / count;
    samples.push({ curve, slope, y: curY });
    curY += slope * SAMPLE_STEP;
  }

  // Ensure vertical elevation closes cleanly at lap boundary
  const endY = samples[sampleCount - 1].y;
  for (let i = 0; i < sampleCount; i++) {
    const frac = i / sampleCount;
    samples[i].y -= endY * frac;
    if (i > 0) {
      samples[i].slope = (samples[i].y - samples[i - 1].y) / SAMPLE_STEP;
    }
  }
  samples[0].slope = (samples[0].y - samples[sampleCount - 1].y) / SAMPLE_STEP;

  // Build closed 2D mini-map loop by integrating curvature
  const headingAtSample: number[] = new Array(sampleCount).fill(0);
  const pts: { x: number; y: number }[] = [];
  let angle = -Math.PI * 0.5;
  let mx = 0;
  let my = 0;
  const totalCurve = samples.reduce((acc, s) => acc + s.curve * SAMPLE_STEP, 0);
  const curveScale = Math.abs(totalCurve) > 1e-4 ? (Math.PI * 2) / totalCurve : 1;

  for (let i = 0; i < sampleCount; i++) {
    headingAtSample[i] = angle;
    pts.push({ x: mx, y: my });
    angle += samples[i].curve * SAMPLE_STEP * curveScale;
    mx += Math.cos(angle) * SAMPLE_STEP;
    my += Math.sin(angle) * SAMPLE_STEP;
  }

  // Close loop drift gently
  const driftX = mx;
  const driftY = my;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < sampleCount; i++) {
    const frac = i / sampleCount;
    pts[i].x -= driftX * frac;
    pts[i].y -= driftY * frac;
    minX = Math.min(minX, pts[i].x);
    maxX = Math.max(maxX, pts[i].x);
    minY = Math.min(minY, pts[i].y);
    maxY = Math.max(maxY, pts[i].y);
  }

  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const pad = 12;
  const box = 100 - pad * 2;
  const scale = box / Math.max(spanX, spanY);
  const offX = pad + (box - spanX * scale) * 0.5;
  const offY = pad + (box - spanY * scale) * 0.5;

  const miniMap: MiniMapPoint[] = [];
  for (let i = 0; i < sampleCount; i += 2) {
    miniMap.push({
      x: offX + (pts[i].x - minX) * scale,
      y: offY + (pts[i].y - minY) * scale,
    });
  }

  // Procedurally scatter iconic Pole Position billboards, curve chevrons, trees/lamps, and wet puddles
  const rng = mulberry32(def.seed);
  const props: TrackProp[] = [];

  for (let s = 38; s < totalLength - 28; s += 26) {
    const sample = samples[Math.floor(s / SAMPLE_STEP) % sampleCount];
    const absC = Math.abs(sample.curve);

    // Classic curve chevron signs on outside edge of bends
    if (absC > 0.34) {
      const outsideSide = sample.curve > 0 ? -1 : 1; // outside of right turn is left side
      props.push({
        s,
        x: outsideSide * (ROAD_HALF_WIDTH + 2.3),
        type: 1,
        variant: sample.curve > 0 ? 1 : -1,
        scale: 1.0,
      });
    } else if (rng() < 0.55) {
      // Iconic retro arcade billboards flanking straights & gentle turns
      const side = rng() < 0.5 ? -1 : 1;
      props.push({
        s,
        x: side * (ROAD_HALF_WIDTH + 3.6 + rng() * 1.4),
        type: 0,
        variant: Math.floor(rng() * 6),
        scale: 0.95 + rng() * 0.25,
      });
    }

    // Trackside trees / stadium lamps / palm trees in background
    if (rng() < 0.72) {
      const side = rng() < 0.5 ? -1 : 1;
      props.push({
        s: s + rng() * 14,
        x: side * (ROAD_HALF_WIDTH + 7.5 + rng() * 7.5),
        type: 2,
        variant: Math.floor(rng() * 3),
        scale: 0.85 + rng() * 0.45,
      });
    }
    if (rng() < 0.38) {
      const side = rng() < 0.5 ? -1 : 1;
      props.push({
        s: s + rng() * 18,
        x: side * (ROAD_HALF_WIDTH + 10.0 + rng() * 10.0),
        type: 2,
        variant: Math.floor(rng() * 3),
        scale: 0.9 + rng() * 0.5,
      });
    }
  }

  // Wet iridescent oil slicks / puddles (classic Pole Position hazard + raytraced mirror showpieces!)
  const puddleCount = id === 'suzuka' ? 14 : id === 'seaside' ? 11 : 8;
  for (let i = 0; i < puddleCount; i++) {
    const s = 120 + (i / puddleCount) * (totalLength - 220) + (rng() - 0.5) * 40;
    const laneOffset = (rng() * 2 - 1) * (ROAD_HALF_WIDTH - 2.2);
    props.push({
      s: ((s % totalLength) + totalLength) % totalLength,
      x: laneOffset,
      type: 3,
      variant: i % 2, // 0 = oil slick (rainbow sheen + skid), 1 = clear rain mirror puddle
      scale: 1.6 + rng() * 1.1,
    });
  }

  props.sort((a, b) => a.s - b.s);

  return {
    id,
    level: def.level,
    name: def.name,
    subtitle: def.subtitle,
    totalLength,
    roadHalfWidth: ROAD_HALF_WIDTH,
    qualifyTime: def.qualifyTime,
    raceStartTime: def.raceStartTime,
    lapBonusTime: def.lapBonusTime,
    laps: def.laps,
    rivalBaseSpeed: def.rivalBaseSpeed,
    theme: def.theme,
    segments: def.segments,
    sampleStep: SAMPLE_STEP,
    samples,
    props,
    miniMap,
    miniMapLength: miniMap.length,
    headingAtSample,
  };
}

const TRACK_CACHE: Partial<Record<TrackId, TrackData>> = {};

export function getTrackData(id: TrackId): TrackData {
  if (!TRACK_CACHE[id]) {
    TRACK_CACHE[id] = buildTrack(id);
  }
  return TRACK_CACHE[id]!;
}

export function wrapS(s: number, totalLength: number): number {
  const m = s % totalLength;
  return m < 0 ? m + totalLength : m;
}

export function sampleTrackAt(
  track: TrackData,
  s: number
): { curve: number; slope: number; y: number } {
  const ws = wrapS(s, track.totalLength);
  const f = ws / track.sampleStep;
  const n = track.samples.length;
  const i0 = Math.floor(f) % n;
  const i1 = (i0 + 1) % n;
  const t = f - Math.floor(f);
  const a = track.samples[i0];
  const b = track.samples[i1];
  return {
    curve: a.curve + (b.curve - a.curve) * t,
    slope: a.slope + (b.slope - a.slope) * t,
    y: a.y + (b.y - a.y) * t,
  };
}

export function getMiniMapPosition(
  track: TrackData,
  s: number
): { x: number; y: number } {
  const frac = wrapS(s, track.totalLength) / track.totalLength;
  const f = frac * track.miniMapLength;
  const n = track.miniMapLength;
  const i0 = Math.floor(f) % n;
  const i1 = (i0 + 1) % n;
  const t = f - Math.floor(f);
  const a = track.miniMap[i0];
  const b = track.miniMap[i1];
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  };
}
