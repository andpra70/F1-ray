import {
  ROAD_HALF_WIDTH,
  TrackData,
  TrackId,
  TRACK_ORDER,
  getMiniMapPosition,
  getTrackData,
  sampleTrackAt,
  wrapS,
} from './tracks';

export type GameMode = 'qualify' | 'race';
export type GearMode = 'auto' | 'manual';
export type GearValue = 'LO' | 'HI';

export type GamePhase =
  | 'title'
  | 'countdown'
  | 'qualifying'
  | 'qualified'
  | 'didNotQualify'
  | 'racing'
  | 'paused'
  | 'finish'
  | 'gameOver';

export interface RivalCar {
  id: number;
  name: string;
  /** RGB 0..1 primary livery color */
  color: [number, number, number];
  /** RGB 0..1 secondary stripe/wing color */
  accent: [number, number, number];
  /** Track arc-length position (meters from start) */
  s: number;
  /** Lateral offset from road center (meters) */
  x: number;
  /** Target lateral lane offset */
  targetX: number;
  laneTimer: number;
  /** Speed in km/h */
  speed: number;
  /** Base cruising speed factor */
  skill: number;
  /** Visual wheel phase */
  wheelPhase: number;
  /** Visual steering/body lean */
  lean: number;
  /** Whether already counted as passed this frame */
  wasAhead: boolean;
  /** Brief flash/swerve when clipped */
  hitTimer: number;
  /** Distance progressed in total race (for accurate position calculation) */
  totalProgress: number;
}

export interface BannerState {
  text: string;
  subtext?: string;
  tone: 'amber' | 'red' | 'green' | 'cyan' | 'white';
}

export interface MiniMapDot {
  x: number;
  y: number;
  isPlayer: boolean;
  color: string;
}

export interface GameSnapshot {
  phase: GamePhase;
  mode: GameMode;
  trackId: TrackId;
  trackName: string;
  level: number;
  score: number;
  highScore: number;
  timeLeft: number;
  speed: number; // km/h (0..360)
  rpm: number; // 0..1
  gear: GearValue;
  gearMode: GearMode;
  lap: number;
  totalLaps: number;
  position: number; // 1..8
  qualifyPosition: number | null;
  lastLapTime: number | null;
  bestLapTime: number | null;
  carsPassed: number;
  isOffTrack: boolean;
  isSlipstream: boolean;
  isSkidding: boolean;
  isBraking: boolean;
  crashing: boolean;
  autoAccel: boolean;
  banner: BannerState | null;
  countdownStep: number; // 3, 2, 1, 0 (GO), -1 (none)
  miniMapDots: MiniMapDot[];
  playerMiniPos: { x: number; y: number };
  finishReason: 'win' | 'championship' | 'timeUp' | null;
  finishBonus: number;
  canNextLevel: boolean;
}

export type GameEvent =
  | { type: 'countdownBeep'; isGo: boolean }
  | { type: 'gearShift'; gear: GearValue }
  | { type: 'overtake' }
  | { type: 'checkpoint'; isFinalLap: boolean }
  | { type: 'crash' }
  | { type: 'qualifyPass'; pole: boolean }
  | { type: 'qualifyFail' }
  | { type: 'raceFinish'; position: number }
  | { type: 'gameOver' }
  | { type: 'trackChanged'; trackId: TrackId };

const HIGH_SCORE_KEY = 'f1_atari_ray_highscore_v1';
const BEST_LAP_PREFIX = 'f1_atari_ray_bestlap_v1_';

const RIVAL_ROSTER: {
  name: string;
  color: [number, number, number];
  accent: [number, number, number];
  skill: number;
}[] = [
  { name: 'R1', color: [0.98, 0.82, 0.08], accent: [0.12, 0.12, 0.14], skill: 1.03 },
  { name: 'R2', color: [0.06, 0.72, 0.94], accent: [0.97, 0.97, 0.98], skill: 0.99 },
  { name: 'R3', color: [0.1, 0.78, 0.36], accent: [0.98, 0.88, 0.25], skill: 0.96 },
  { name: 'R4', color: [0.18, 0.42, 0.96], accent: [0.98, 0.48, 0.12], skill: 0.93 },
  { name: 'R5', color: [0.96, 0.3, 0.65], accent: [0.97, 0.97, 0.98], skill: 0.9 },
  { name: 'R6', color: [0.85, 0.88, 0.92], accent: [0.94, 0.16, 0.16], skill: 0.87 },
  { name: 'R7', color: [0.96, 0.42, 0.08], accent: [0.14, 0.16, 0.24], skill: 0.84 },
];

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export class F1Game {
  public trackId: TrackId = 'fuji';
  public track: TrackData = getTrackData('fuji');
  public mode: GameMode = 'qualify';
  public gearMode: GearMode = 'auto';
  public autoAccel = true;

  public phase: GamePhase = 'title';
  private pausedFrom: GamePhase = 'racing';

  // Player state
  public playerS = 0; // meters along track (0..totalLength)
  public playerTotalProgress = 0; // cumulative meters
  public playerX = 0; // lateral offset from road center (-halfW..+halfW)
  public speed = 0; // km/h (max ~355 km/h)
  public rpm = 0; // 0..1
  public gear: GearValue = 'LO';
  public steerInput = 0; // -1..1
  public steerVisual = 0; // smoothed -1..1 for front wheels & body lean
  public throttleHeld = false;
  public brakeHeld = false;
  public wheelPhase = 0;
  public playerLean = 0;
  public currentCurve = 0;
  public currentSlope = 0;

  // Juice / feedback states
  public curbRumble = 0; // 0..1
  public skidAmount = 0; // 0..1
  public offTrackAmount = 0; // 0..1
  public slipstream = 0; // 0..1
  public exhaustFlame = 0; // 0..1
  public crashTimer = 0; // > 0 when exploding/respawning
  public crashProgress = 0; // 0..1 explosion progression
  public invulnTimer = 0; // brief post-crash blink
  public impactShake = 0;

  // Timing & scoring
  public time = 0;
  public timeLeft = 58;
  public score = 0;
  public highScore = 0;
  public lap = 1;
  public currentLapElapsed = 0;
  public lastLapTime: number | null = null;
  public bestLapTime: number | null = null;
  public position = 8;
  public qualifyPosition: number | null = null;
  public carsPassed = 0;
  public finishBonus = 0;
  public finishReason: 'win' | 'championship' | 'timeUp' | null = null;

  // Starting light countdown
  public countdownTimer = 0;
  public countdownStep = -1; // 3, 2, 1, 0(GO), -1
  private lastCountdownStep = -1;

  // Transient overlay banner
  private banner: BannerState | null = null;
  private bannerTimer = 0;

  // Start light state for shader: 0=off, 1=3red, 2=2red, 3=1red, 4=green go
  public startLightState = 0;

  // 7 competitive rival F1 cars
  public rivals: RivalCar[] = [];

  private onEvent?: (ev: GameEvent) => void;

  constructor(onEvent?: (ev: GameEvent) => void) {
    this.onEvent = onEvent;
    this.highScore = this.loadHighScore();
    this.bestLapTime = this.loadBestLap(this.trackId);
    this.initAttractRivals();
  }

  private loadHighScore(): number {
    try {
      const raw = localStorage.getItem(HIGH_SCORE_KEY);
      return raw ? Math.max(0, parseInt(raw, 10) || 0) : 0;
    } catch {
      return 0;
    }
  }

  private saveHighScore() {
    if (this.score > this.highScore) {
      this.highScore = Math.floor(this.score);
      try {
        localStorage.setItem(HIGH_SCORE_KEY, String(this.highScore));
      } catch {
        // ignore storage restrictions
      }
    }
  }

  private loadBestLap(id: TrackId): number | null {
    try {
      const raw = localStorage.getItem(BEST_LAP_PREFIX + id);
      const val = raw ? parseFloat(raw) : NaN;
      return Number.isFinite(val) && val > 10 ? val : null;
    } catch {
      return null;
    }
  }

  private saveBestLap(id: TrackId, sec: number) {
    if (this.bestLapTime === null || sec < this.bestLapTime) {
      this.bestLapTime = sec;
      try {
        localStorage.setItem(BEST_LAP_PREFIX + id, sec.toFixed(2));
      } catch {
        // ignore
      }
    }
  }

  public setTrack(id: TrackId) {
    if (this.trackId === id && this.phase === 'title') return;
    this.trackId = id;
    this.track = getTrackData(id);
    this.bestLapTime = this.loadBestLap(id);
    if (this.phase === 'title') {
      this.playerS = 0;
      this.playerX = 0;
      this.speed = 235;
      this.initAttractRivals();
    }
    this.onEvent?.({ type: 'trackChanged', trackId: id });
  }

  public setMode(mode: GameMode) {
    this.mode = mode;
  }

  public setGearMode(mode: GearMode) {
    this.gearMode = mode;
  }

  public toggleAutoAccel(): boolean {
    this.autoAccel = !this.autoAccel;
    return this.autoAccel;
  }

  public shiftGear(target?: GearValue) {
    const next: GearValue = target ?? (this.gear === 'LO' ? 'HI' : 'LO');
    if (next !== this.gear) {
      this.gear = next;
      this.onEvent?.({ type: 'gearShift', gear: next });
      if (this.speed > 95) {
        this.exhaustFlame = 0.85;
      }
    }
  }

  private initAttractRivals() {
    this.rivals = RIVAL_ROSTER.map((r, i) => ({
      id: i,
      name: r.name,
      color: r.color,
      accent: r.accent,
      s: wrapS(35 + i * 32, this.track.totalLength),
      x: ((i % 2 === 0 ? -1 : 1) * (1.8 + (i % 3) * 0.95)),
      targetX: (i % 2 === 0 ? -1 : 1) * 2.1,
      laneTimer: 1.5 + i * 0.6,
      speed: 205 + i * 11,
      skill: r.skill,
      wheelPhase: i * 1.1,
      lean: 0,
      wasAhead: true,
      hitTimer: 0,
      totalProgress: 35 + i * 32,
    }));
  }

  private initRaceRivals(playerStartGridPos: number) {
    // Place rivals authentically in a staggered 2x4 starting grid!
    this.rivals = RIVAL_ROSTER.map((r, i) => {
      const slot = i < playerStartGridPos - 1 ? i + 1 : i + 2; // 1..8 excluding player
      const offsetAhead = (playerStartGridPos - slot) * 14.5;
      const startS = wrapS(offsetAhead, this.track.totalLength);
      const lane = slot % 2 === 1 ? -2.4 : 2.4;
      return {
        id: i,
        name: r.name,
        color: r.color,
        accent: r.accent,
        s: startS,
        x: lane,
        targetX: lane,
        laneTimer: 1.6 + i * 0.45,
        speed: 0,
        skill: r.skill,
        wheelPhase: 0,
        lean: 0,
        wasAhead: slot < playerStartGridPos,
        hitTimer: 0,
        totalProgress: offsetAhead,
      };
    });
  }

  private initQualifyingRivals() {
    // Scattered traffic ahead around the circuit to weave past during Qualifying
    this.rivals = RIVAL_ROSTER.map((r, i) => {
      const dist = 60 + i * (this.track.totalLength / 7.5);
      const lane = (i % 2 === 0 ? -1 : 1) * (1.7 + (i % 3) * 0.8);
      return {
        id: i,
        name: r.name,
        color: r.color,
        accent: r.accent,
        s: wrapS(dist, this.track.totalLength),
        x: lane,
        targetX: lane,
        laneTimer: 2 + i * 0.5,
        speed: 195 + (i % 3) * 18,
        skill: r.skill * 0.88,
        wheelPhase: 0,
        lean: 0,
        wasAhead: true,
        hitTimer: 0,
        totalProgress: dist,
      };
    });
  }

  public startNewGame(trackId?: TrackId, mode?: GameMode) {
    if (trackId) {
      this.trackId = trackId;
      this.track = getTrackData(trackId);
      this.bestLapTime = this.loadBestLap(trackId);
    }
    if (mode) this.mode = mode;

    this.score = 0;
    this.carsPassed = 0;
    this.qualifyPosition = null;
    this.lastLapTime = null;
    this.finishBonus = 0;
    this.finishReason = null;

    if (this.mode === 'qualify') {
      this.startQualifying();
    } else {
      this.startGrandPrix(4); // instant direct race starts P4 for immediate excitement
    }
  }

  public startQualifying() {
    this.phase = 'countdown';
    this.pausedFrom = 'qualifying';
    this.playerS = 0;
    this.playerTotalProgress = 0;
    this.playerX = 0;
    this.speed = 0;
    this.rpm = 0.2;
    this.gear = 'LO';
    this.steerInput = 0;
    this.steerVisual = 0;
    this.playerLean = 0;
    this.crashTimer = 0;
    this.crashProgress = 0;
    this.invulnTimer = 0;
    this.curbRumble = 0;
    this.skidAmount = 0;
    this.offTrackAmount = 0;
    this.slipstream = 0;
    this.lap = 1;
    this.currentLapElapsed = 0;
    this.timeLeft = this.track.qualifyTime;
    this.position = 8;
    this.countdownTimer = 2.8;
    this.countdownStep = 3;
    this.lastCountdownStep = 4;
    this.startLightState = 1;
    this.initQualifyingRivals();
    this.setBanner('QUALIFICHE', `${this.track.name} · Batti ${this.track.qualifyTime}s`, 'cyan', 2.4);
  }

  public startGrandPrix(gridPos: number) {
    this.phase = 'countdown';
    this.pausedFrom = 'racing';
    this.playerS = 0;
    this.playerTotalProgress = 0;
    this.playerX = gridPos % 2 === 1 ? -2.4 : 2.4;
    this.speed = 0;
    this.rpm = 0.22;
    this.gear = 'LO';
    this.steerInput = 0;
    this.steerVisual = 0;
    this.playerLean = 0;
    this.crashTimer = 0;
    this.crashProgress = 0;
    this.invulnTimer = 0;
    this.curbRumble = 0;
    this.skidAmount = 0;
    this.offTrackAmount = 0;
    this.slipstream = 0;
    this.lap = 1;
    this.currentLapElapsed = 0;
    this.timeLeft = this.track.raceStartTime;
    this.position = gridPos;
    this.countdownTimer = 3.0;
    this.countdownStep = 3;
    this.lastCountdownStep = 4;
    this.startLightState = 1;
    this.initRaceRivals(gridPos);
    this.setBanner(
      gridPos === 1 ? 'POLE POSITION!' : `GRIGLIA ${gridPos}°`,
      `${this.track.name} · ${this.track.laps} Giri`,
      gridPos === 1 ? 'amber' : 'white',
      2.4
    );
  }

  public nextLevel() {
    const idx = TRACK_ORDER.indexOf(this.trackId);
    const nextIdx = (idx + 1) % TRACK_ORDER.length;
    const nextTrackId = TRACK_ORDER[nextIdx];
    this.trackId = nextTrackId;
    this.track = getTrackData(nextTrackId);
    this.bestLapTime = this.loadBestLap(nextTrackId);
    if (this.mode === 'qualify') {
      this.startQualifying();
    } else {
      this.startGrandPrix(Math.max(1, this.position));
    }
  }

  public returnToTitle() {
    this.phase = 'title';
    this.banner = null;
    this.startLightState = 0;
    this.countdownStep = -1;
    this.crashTimer = 0;
    this.speed = 235;
    this.initAttractRivals();
  }

  public togglePause() {
    if (this.phase === 'qualifying' || this.phase === 'racing') {
      this.pausedFrom = this.phase;
      this.phase = 'paused';
    } else if (this.phase === 'paused') {
      this.phase = this.pausedFrom;
    }
  }

  private setBanner(
    text: string,
    subtext: string | undefined,
    tone: BannerState['tone'],
    duration: number
  ) {
    this.banner = { text, subtext, tone };
    this.bannerTimer = duration;
  }

  private triggerCrash() {
    if (this.crashTimer > 0 || this.invulnTimer > 0) return;
    this.crashTimer = 1.65;
    this.crashProgress = 0;
    this.speed *= 0.25;
    this.impactShake = 1.0;
    this.skidAmount = 1.0;
    this.exhaustFlame = 0;
    this.onEvent?.({ type: 'crash' });
  }

  private updateAttractMode(dt: number) {
    this.speed = 235 + Math.sin(this.time * 0.65) * 35;
    const metersPerSec = this.speed / 3.6;
    this.playerS = wrapS(this.playerS + metersPerSec * dt, this.track.totalLength);
    this.wheelPhase += metersPerSec * dt * 2.8;

    const sample = sampleTrackAt(this.track, this.playerS);
    this.currentCurve = sample.curve;
    this.currentSlope = sample.slope;

    // Gentle racing line autopilot
    const idealX = clamp(-sample.curve * 3.8 + Math.sin(this.time * 0.5) * 1.1, -4.4, 4.4);
    this.playerX = lerp(this.playerX, idealX, 1 - Math.exp(-2.8 * dt));
    this.steerVisual = lerp(this.steerVisual, sample.curve * 0.7, 1 - Math.exp(-4.0 * dt));
    this.playerLean = lerp(this.playerLean, sample.curve * 0.35, 1 - Math.exp(-5.0 * dt));
    this.gear = this.speed > 175 ? 'HI' : 'LO';
    this.rpm = clamp((this.speed - 120) / 240, 0.25, 0.94);

    // Move demo rivals smoothly ahead so attract mode feels electric!
    for (const r of this.rivals) {
      const targetSpd = 210 + r.skill * 40;
      r.speed = lerp(r.speed, targetSpd, 1 - Math.exp(-2 * dt));
      const rms = r.speed / 3.6;
      r.s = wrapS(r.s + rms * dt, this.track.totalLength);
      r.wheelPhase += rms * dt * 2.8;
      r.laneTimer -= dt;
      if (r.laneTimer <= 0) {
        r.laneTimer = 2.0 + Math.random() * 2.5;
        r.targetX = (Math.random() * 2 - 1) * (ROAD_HALF_WIDTH - 2.4);
      }
      r.x = lerp(r.x, r.targetX, 1 - Math.exp(-1.8 * dt));
      const rSample = sampleTrackAt(this.track, r.s);
      r.lean = lerp(r.lean, rSample.curve * 0.32, 1 - Math.exp(-4 * dt));
    }
  }

  public update(dt: number) {
    this.time += dt;
    this.impactShake *= Math.exp(-8.5 * dt);
    this.exhaustFlame *= Math.exp(-7.5 * dt);

    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) {
        this.banner = null;
      }
    }

    if (this.phase === 'paused') return;

    if (this.phase === 'title') {
      this.updateAttractMode(dt);
      return;
    }

    // Starting-line revving & 3-2-1-GO countdown
    if (this.phase === 'countdown') {
      this.countdownTimer -= dt;
      const step =
        this.countdownTimer > 2.0
          ? 3
          : this.countdownTimer > 1.0
          ? 2
          : this.countdownTimer > 0.0
          ? 1
          : 0;

      if (step !== this.lastCountdownStep) {
        this.lastCountdownStep = step;
        this.countdownStep = step;
        if (step === 3) {
          this.startLightState = 1;
          this.onEvent?.({ type: 'countdownBeep', isGo: false });
        } else if (step === 2) {
          this.startLightState = 2;
          this.onEvent?.({ type: 'countdownBeep', isGo: false });
        } else if (step === 1) {
          this.startLightState = 3;
          this.onEvent?.({ type: 'countdownBeep', isGo: false });
        } else if (step === 0) {
          this.startLightState = 4;
          this.onEvent?.({ type: 'countdownBeep', isGo: true });
          this.setBanner('VIA!', undefined, 'green', 0.9);
          this.phase = this.pausedFrom;
          this.countdownStep = -1;
          // Crisp launch burst!
          this.exhaustFlame = 1.0;
          this.speed = 32;
        }
      }

      // Dramatic revving RPM while sitting on grid
      const revTarget = this.throttleHeld || this.autoAccel ? 0.62 + Math.sin(this.time * 18) * 0.1 : 0.2;
      this.rpm = lerp(this.rpm, revTarget, 1 - Math.exp(-8 * dt));
      this.steerVisual = lerp(this.steerVisual, this.steerInput * 0.65, 1 - Math.exp(-10 * dt));
      return;
    }

    // Post-race/qualifying gentle coast slowdown
    if (
      this.phase === 'qualified' ||
      this.phase === 'didNotQualify' ||
      this.phase === 'finish' ||
      this.phase === 'gameOver'
    ) {
      this.speed = lerp(this.speed, this.phase === 'qualified' || this.phase === 'finish' ? 110 : 0, 1 - Math.exp(-1.5 * dt));
      const ms = this.speed / 3.6;
      this.playerS = wrapS(this.playerS + ms * dt, this.track.totalLength);
      this.wheelPhase += ms * dt * 2.8;
      this.playerX = lerp(this.playerX, 0, 1 - Math.exp(-1.6 * dt));
      this.rpm = clamp(this.speed / 300, 0.1, 0.6);
      this.startLightState = 0;
      for (const r of this.rivals) {
        r.s = wrapS(r.s + (r.speed / 3.6) * dt * 0.5, this.track.totalLength);
      }
      return;
    }

    // Turn off start gantry lights smoothly after crossing away from start line
    if (this.playerS > 80) {
      this.startLightState = 0;
    }

    // --- Active Qualifying / Grand Prix Simulation ---
    const isRace = this.phase === 'racing';

    this.timeLeft -= dt;
    this.currentLapElapsed += dt;

    if (this.invulnTimer > 0) {
      this.invulnTimer = Math.max(0, this.invulnTimer - dt);
    }

    if (this.timeLeft <= 0) {
      this.timeLeft = 0;
      if (this.phase === 'qualifying') {
        this.phase = 'didNotQualify';
        this.finishReason = 'timeUp';
        this.saveHighScore();
        this.setBanner('TEMPO SCADUTO', 'Non qualificato', 'red', 3.5);
        this.onEvent?.({ type: 'qualifyFail' });
      } else {
        this.phase = 'gameOver';
        this.finishReason = 'timeUp';
        this.saveHighScore();
        this.setBanner('GAME OVER', 'Tempo scaduto', 'red', 3.5);
        this.onEvent?.({ type: 'gameOver' });
      }
      return;
    }

    // Handle active crash/explosion sequence
    if (this.crashTimer > 0) {
      this.crashTimer -= dt;
      this.crashProgress = clamp(1 - this.crashTimer / 1.65, 0, 1);
      this.speed = Math.max(0, this.speed - 140 * dt);
      this.playerX = lerp(this.playerX, 0, 1 - Math.exp(-3.5 * dt));
      this.rpm = 0.08;
      if (this.crashTimer <= 0) {
        this.crashTimer = 0;
        this.crashProgress = 0;
        this.invulnTimer = 2.0;
        this.playerX = clamp(this.playerX, -2.5, 2.5);
        this.speed = 65; // snappy recovery so arcade flow stays exciting!
        this.gear = 'LO';
      }
      // Keep rivals moving past during crash
      this.updateRivals(dt, isRace);
      return;
    }

    const prevS = this.playerS;
    const sample = sampleTrackAt(this.track, this.playerS);
    this.currentCurve = sample.curve;
    this.currentSlope = sample.slope;

    const absX = Math.abs(this.playerX);
    const onCurb = absX > ROAD_HALF_WIDTH - 1.1 && absX <= ROAD_HALF_WIDTH + 0.6;
    const isOffTrack = absX > ROAD_HALF_WIDTH + 0.6;

    this.curbRumble = onCurb ? clamp(this.speed / 220, 0.15, 1.0) : 0;
    this.offTrackAmount = isOffTrack ? clamp((absX - ROAD_HALF_WIDTH) / 3.5, 0.2, 1.0) : 0;

    // Puddle / oil slick detection (hydroplane skid + rainbow raytracing!)
    let onOilSlick = false;
    for (const p of this.track.props) {
      if (p.type !== 3) continue;
      let ds = p.s - this.playerS;
      if (ds > this.track.totalLength * 0.5) ds -= this.track.totalLength;
      if (ds < -this.track.totalLength * 0.5) ds += this.track.totalLength;
      if (Math.abs(ds) < p.scale * 1.4 && Math.abs(this.playerX - p.x) < p.scale * 1.1) {
        if (p.variant === 0) {
          onOilSlick = true;
        }
        break;
      }
    }

    // --- Gear & Acceleration Physics (Authentic 1982 Pole Position LO / HI feel!) ---
    if (this.gearMode === 'auto') {
      if (this.gear === 'LO' && this.speed > 176) {
        this.shiftGear('HI');
      } else if (this.gear === 'HI' && this.speed < 142) {
        this.shiftGear('LO');
      }
    }

    const maxLO = 192;
    const maxHI = 342 + (this.slipstream > 0.2 ? 22 : 0);
    const activeMax = this.gear === 'LO' ? maxLO : maxHI;
    const accelerating = (this.autoAccel && !this.brakeHeld) || this.throttleHeld;

    if (this.brakeHeld) {
      this.speed -= 285 * dt;
    } else if (accelerating) {
      const accelRate =
        this.gear === 'LO'
          ? 122 * (1 - clamp(this.speed / 230, 0, 0.55))
          : 78 * (1 - clamp((this.speed - 110) / 285, 0, 0.72));
      this.speed += accelRate * dt;
      if (this.speed > 260 && this.exhaustFlame < 0.2 && Math.random() < 0.25) {
        this.exhaustFlame = 0.55;
      }
    } else {
      this.speed -= 68 * dt;
    }

    // Off-track sand/grass drag & curb scrubbing
    if (isOffTrack) {
      const targetOffMax = 138;
      if (this.speed > targetOffMax) {
        this.speed -= 190 * dt;
      }
    } else if (onCurb && this.speed > 290) {
      this.speed -= 35 * dt;
    }

    // Uphill/downhill subtle physical gravity feel
    this.speed -= sample.slope * 210 * dt;

    // Speed clamp per active gear (in manual mode shifting matters just like original!)
    this.speed = clamp(this.speed, 0, Math.max(activeMax, this.speed - 120 * dt));

    // Authentic RPM needle math
    const targetRpm =
      this.gear === 'LO'
        ? clamp(this.speed / maxLO, 0.14, 1.0)
        : clamp((this.speed - 75) / (maxHI - 75), 0.18, 1.0);
    this.rpm = lerp(this.rpm, targetRpm, 1 - Math.exp(-10 * dt));

    // --- Steering & Centrifugal Cornering Physics (Super smooth & forgiving!) ---
    this.steerVisual = lerp(this.steerVisual, this.steerInput, 1 - Math.exp(-11 * dt));
    const speedNorm = clamp(this.speed / 320, 0.0, 1.0);
    const grip = onOilSlick ? 0.52 : isOffTrack ? 0.72 : 1.0;

    // High-speed responsive steering so mobile feels crisp and effortless
    const steerPower = (9.6 + speedNorm * 6.8) * grip;
    // Centrifugal force pushes outward on curves
    const centrifugal = -sample.curve * Math.pow(this.speed / 195, 1.65) * 6.8;
    // Oil slick hydroplane wiggle
    const oilWiggle = onOilSlick ? Math.sin(this.time * 20) * 6.5 : 0;

    const lateralVel = this.steerVisual * steerPower + centrifugal + oilWiggle;
    this.playerX += lateralVel * dt;

    // Forgiving invisible guardrail barrier (soft bounce instead of frustrating endless grass)
    const hardLimit = ROAD_HALF_WIDTH + 5.2;
    if (this.playerX > hardLimit) {
      this.playerX = hardLimit;
      if (this.speed > 175) {
        this.speed *= 0.85;
        this.impactShake = Math.max(this.impactShake, 0.25);
      }
    } else if (this.playerX < -hardLimit) {
      this.playerX = -hardLimit;
      if (this.speed > 175) {
        this.speed *= 0.85;
        this.impactShake = Math.max(this.impactShake, 0.25);
      }
    }

    // Visual body lean into corners + tire screech intensity
    this.playerLean = lerp(
      this.playerLean,
      this.steerVisual * 0.55 - sample.curve * 0.22 * speedNorm,
      1 - Math.exp(-8 * dt)
    );

    const lateralSlip = Math.abs(sample.curve * speedNorm) + Math.abs(this.steerVisual) * 0.65;
    this.skidAmount = clamp(
      (onOilSlick ? 0.95 : lateralSlip > 0.78 && this.speed > 180 ? (lateralSlip - 0.65) * 1.4 : 0) +
        (this.brakeHeld && this.speed > 120 ? 0.65 : 0),
      0,
      1
    );

    // Advance player along circuit
    const metersPerSec = this.speed / 3.6;
    const ds = metersPerSec * dt;
    this.playerS = wrapS(this.playerS + ds, this.track.totalLength);
    this.playerTotalProgress += ds;
    this.wheelPhase += ds * 2.8;

    // Continuous authentic Pole Position speed-based score ticking
    if (this.speed > 40) {
      this.score += (this.speed * 0.34) * dt;
    }

    // Update rival F1 cars, slipstream, overtaking bonuses & collisions
    this.updateRivals(dt, isRace);

    // Detect roadside billboard collisions on far off-track excursion
    if (absX > ROAD_HALF_WIDTH + 3.8 && this.speed > 135) {
      for (const p of this.track.props) {
        if (p.type !== 0) continue;
        if (Math.abs(p.s - this.playerS) < 3.2 && Math.abs(this.playerX - p.x) < 2.2) {
          this.triggerCrash();
          break;
        }
      }
    }

    // --- Crossing Start/Finish Checkered Gantry ---
    if (prevS > this.track.totalLength * 0.75 && this.playerS < this.track.totalLength * 0.25) {
      const completedLapTime = this.currentLapElapsed;
      this.lastLapTime = completedLapTime;
      this.saveBestLap(this.trackId, completedLapTime);
      this.currentLapElapsed = 0;

      if (this.phase === 'qualifying') {
        // Compute Pole Position 1..8 grid rank based on lap time vs qualify cutoff
        const ratio = completedLapTime / this.track.qualifyTime;
        const gridPos = clamp(Math.ceil((ratio - 0.68) * 20), 1, 8);
        this.qualifyPosition = gridPos;
        this.position = gridPos;
        const bonus = (9 - gridPos) * 500;
        this.score += bonus;
        this.finishBonus = bonus;
        this.saveHighScore();
        this.phase = 'qualified';
        this.onEvent?.({ type: 'qualifyPass', pole: gridPos === 1 });
        this.setBanner(
          gridPos === 1 ? 'POLE POSITION!' : `QUALIFICATO ${gridPos}°`,
          `Tempo ${completedLapTime.toFixed(1)}s · +${bonus} pt`,
          gridPos === 1 ? 'amber' : 'green',
          4.0
        );
      } else if (this.phase === 'racing') {
        this.score += 1000;
        if (this.lap >= this.track.laps) {
          // Grand Prix Complete!
          const posBonus = Math.max(0, (9 - this.position) * 1000);
          const timeBonus = Math.floor(this.timeLeft * 100);
          this.finishBonus = posBonus + timeBonus;
          this.score += this.finishBonus;
          this.saveHighScore();
          this.phase = 'finish';
          this.finishReason =
            this.trackId === TRACK_ORDER[TRACK_ORDER.length - 1]
              ? 'championship'
              : 'win';
          this.onEvent?.({ type: 'raceFinish', position: this.position });
          this.setBanner(
            this.position === 1 ? 'VITTORIA!' : `${this.position}° POSTO`,
            `Bonus +${this.finishBonus} pt`,
            this.position === 1 ? 'amber' : 'cyan',
            4.5
          );
        } else {
          this.lap += 1;
          this.timeLeft += this.track.lapBonusTime;
          const isFinal = this.lap === this.track.laps;
          this.onEvent?.({ type: 'checkpoint', isFinalLap: isFinal });
          this.setBanner(
            isFinal ? 'ULTIMO GIRO!' : `GIRO ${this.lap}/${this.track.laps}`,
            `+${this.track.lapBonusTime}s`,
            isFinal ? 'amber' : 'green',
            2.2
          );
        }
      }
    }
  }

  private updateRivals(dt: number, isRace: boolean) {
    let aheadCount = 0;
    let foundSlipstream = false;

    for (const r of this.rivals) {
      if (r.hitTimer > 0) r.hitTimer = Math.max(0, r.hitTimer - dt);

      // Competitive pace with subtle pack-keeping so races stay wheel-to-wheel
      const baseSpeed = 212 * this.track.rivalBaseSpeed * r.skill;
      let targetSpeed = baseSpeed;

      if (isRace) {
        const diffProgress = this.playerTotalProgress - r.totalProgress;
        if (diffProgress > 140) targetSpeed += 26;
        else if (diffProgress < -180) targetSpeed -= 24;
      }

      const rSample = sampleTrackAt(this.track, r.s);
      // Slight realistic braking for very sharp corners
      targetSpeed -= Math.abs(rSample.curve) * 32;
      r.speed = lerp(r.speed, clamp(targetSpeed, 145, 315), 1 - Math.exp(-2.2 * dt));

      const rMs = r.speed / 3.6;
      r.s = wrapS(r.s + rMs * dt, this.track.totalLength);
      r.totalProgress += rMs * dt;
      r.wheelPhase += rMs * dt * 2.8;

      // Smooth AI lane changes
      r.laneTimer -= dt;
      if (r.laneTimer <= 0) {
        r.laneTimer = 1.6 + Math.random() * 2.8;
        r.targetX = (Math.random() * 2 - 1) * (ROAD_HALF_WIDTH - 2.3);
      }
      r.x = lerp(r.x, r.targetX, 1 - Math.exp(-1.9 * dt));
      r.lean = lerp(r.lean, rSample.curve * 0.34, 1 - Math.exp(-5 * dt));

      // Relative arc-length ahead of player (wrapped)
      let relS = r.s - this.playerS;
      if (relS > this.track.totalLength * 0.5) relS -= this.track.totalLength;
      if (relS < -this.track.totalLength * 0.5) relS += this.track.totalLength;

      // Slipstream draft zone directly behind rival
      if (relS > 7.0 && relS < 28.0 && Math.abs(r.x - this.playerX) < 1.9 && this.speed > 170) {
        foundSlipstream = true;
      }

      // Track overtaking points & Doppler sound
      const isAhead = isRace ? r.totalProgress > this.playerTotalProgress : relS > 0;
      if (isRace && isAhead) aheadCount++;

      if (r.wasAhead && !isAhead && Math.abs(relS) < 35 && this.crashTimer <= 0) {
        this.carsPassed += 1;
        this.score += 100;
        this.onEvent?.({ type: 'overtake' });
      }
      r.wasAhead = isAhead;

      // Car-to-car collision detection (fair forgiving hitbox matching arcade feel)
      if (this.crashTimer <= 0 && this.invulnTimer <= 0 && Math.abs(relS) < 4.4) {
        const dx = this.playerX - r.x;
        if (Math.abs(dx) < 2.25) {
          const speedDelta = Math.abs(this.speed - r.speed);
          if (speedDelta > 85) {
            // High-speed rear/t-bone impact => iconic explosive crash!
            this.triggerCrash();
            r.hitTimer = 0.6;
          } else {
            // Fair wheel-to-wheel rub => lateral bump & sparks
            const push = dx >= 0 ? 1 : -1;
            this.playerX += push * 1.1;
            r.x -= push * 0.65;
            r.hitTimer = 0.35;
            this.speed *= 0.92;
            this.impactShake = Math.max(this.impactShake, 0.32);
          }
        }
      }
    }

    this.slipstream = lerp(this.slipstream, foundSlipstream ? 1 : 0, 1 - Math.exp(-5 * dt));

    if (isRace) {
      this.position = clamp(aheadCount + 1, 1, 8);
    }
  }

  public getSnapshot(): GameSnapshot {
    const playerMiniPos = getMiniMapPosition(this.track, this.playerS);
    const miniMapDots: MiniMapDot[] = this.rivals.map((r) => {
      const p = getMiniMapPosition(this.track, r.s);
      return {
        x: p.x,
        y: p.y,
        isPlayer: false,
        color: `rgb(${Math.round(r.color[0] * 255)}, ${Math.round(r.color[1] * 255)}, ${Math.round(r.color[2] * 255)})`,
      };
    });

    return {
      phase: this.phase,
      mode: this.mode,
      trackId: this.trackId,
      trackName: this.track.name,
      level: this.track.level,
      score: Math.floor(this.score),
      highScore: Math.max(this.highScore, Math.floor(this.score)),
      timeLeft: Math.max(0, this.timeLeft),
      speed: Math.round(this.speed),
      rpm: this.rpm,
      gear: this.gear,
      gearMode: this.gearMode,
      lap: this.lap,
      totalLaps: this.track.laps,
      position: this.position,
      qualifyPosition: this.qualifyPosition,
      lastLapTime: this.lastLapTime,
      bestLapTime: this.bestLapTime,
      carsPassed: this.carsPassed,
      isOffTrack: this.offTrackAmount > 0.1,
      isSlipstream: this.slipstream > 0.3,
      isSkidding: this.skidAmount > 0.35,
      isBraking: this.brakeHeld,
      crashing: this.crashTimer > 0,
      autoAccel: this.autoAccel,
      banner: this.banner,
      countdownStep: this.countdownStep,
      miniMapDots,
      playerMiniPos,
      finishReason: this.finishReason,
      finishBonus: this.finishBonus,
      canNextLevel: this.track.level < TRACK_ORDER.length,
    };
  }
}
