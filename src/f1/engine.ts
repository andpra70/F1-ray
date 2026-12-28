import { F1ArcadeAudio } from './audio';
import {
  F1Game,
  GameEvent,
  GameMode,
  GameSnapshot,
  GearMode,
  GearValue,
  RivalCar,
} from './game';
import { FRAGMENT_SHADER_SOURCE, VERTEX_SHADER_SOURCE } from './shaders';
import { TrackId, TrackProp, sampleTrackAt, wrapS } from './tracks';

export type CameraMode = 'chase' | 'bumper' | 'cockpit';

export interface SteerIndicatorState {
  active: boolean;
  originX: number;
  originY: number;
  dx: number;
  steer: number; // -1..1
}

export interface EngineCallbacks {
  onSnapshot?: (snapshot: GameSnapshot) => void;
  onMutedChange?: (muted: boolean) => void;
  onCameraModeChange?: (mode: CameraMode) => void;
  onTiltChange?: (enabled: boolean) => void;
  onSteerIndicator?: (state: SteerIndicatorState) => void;
  onError?: (message: string) => void;
  onContextLost?: (lost: boolean) => void;
}

interface Uniforms {
  resolution: WebGLUniformLocation | null;
  time: WebGLUniformLocation | null;
  speed: WebGLUniformLocation | null;
  playerS: WebGLUniformLocation | null;
  playerX: WebGLUniformLocation | null;
  playerSteer: WebGLUniformLocation | null;
  playerLean: WebGLUniformLocation | null;
  wheelPhase: WebGLUniformLocation | null;
  exhaustFlame: WebGLUniformLocation | null;
  brakeGlow: WebGLUniformLocation | null;
  crashProgress: WebGLUniformLocation | null;
  invulnBlink: WebGLUniformLocation | null;
  slipstream: WebGLUniformLocation | null;
  camHeight: WebGLUniformLocation | null;
  camBack: WebGLUniformLocation | null;
  camOffsetX: WebGLUniformLocation | null;
  camPitch: WebGLUniformLocation | null;
  camRoll: WebGLUniformLocation | null;
  focalLength: WebGLUniformLocation | null;
  cameraMode: WebGLUniformLocation | null;
  roadHalfWidth: WebGLUniformLocation | null;
  totalLength: WebGLUniformLocation | null;
  startLights: WebGLUniformLocation | null;
  gantryRelZ: WebGLUniformLocation | null;

  themeId: WebGLUniformLocation | null;
  skyZenith: WebGLUniformLocation | null;
  skyHorizon: WebGLUniformLocation | null;
  sunDir: WebGLUniformLocation | null;
  sunColor: WebGLUniformLocation | null;
  fogColor: WebGLUniformLocation | null;
  fogDensity: WebGLUniformLocation | null;
  grassA: WebGLUniformLocation | null;
  grassB: WebGLUniformLocation | null;
  asphaltBase: WebGLUniformLocation | null;
  curbA: WebGLUniformLocation | null;
  curbB: WebGLUniformLocation | null;
  mountainColor: WebGLUniformLocation | null;
  wetness: WebGLUniformLocation | null;

  trackTex: WebGLUniformLocation | null;
  carCount: WebGLUniformLocation | null;
  carPos: WebGLUniformLocation | null;
  carColor: WebGLUniformLocation | null;
  carAccent: WebGLUniformLocation | null;
  carHit: WebGLUniformLocation | null;
  propCount: WebGLUniformLocation | null;
  propA: WebGLUniformLocation | null;
  propB: WebGLUniformLocation | null;
}

const TRACK_SAMPLES = 48;
const TRACK_STEP = 6.0;
const MAX_CARS = 7;
const MAX_PROPS = 20;
const STEER_DRAG_RANGE = 56; // px for full lock — super easy thumb swipe!

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export class F1RaytraceEngine {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private trackTex: WebGLTexture | null = null;
  private uniforms: Uniforms | null = null;

  public game: F1Game;
  public audio: F1ArcadeAudio;
  private callbacks: EngineCallbacks;

  private cameraMode: CameraMode = 'chase';
  private camRoll = 0;
  private camOffsetX = 0;
  private camPitch = 0.08;
  private focalLength = 1.48;

  // Input state
  private keysDown = new Set<string>();
  private keySteer = 0;
  private pointerActive = false;
  private activeTouchId: number | null = null;
  private pointerOriginX = 0;
  private pointerOriginY = 0;
  private pointerDx = 0;
  private pointerSteer = 0;
  private tiltEnabled = false;
  private tiltSteer = 0;
  private brakeButtonHeld = false;

  // Preallocated GPU uniform buffers
  private trackArr = new Float32Array(TRACK_SAMPLES * 4);
  private carPosArr = new Float32Array(MAX_CARS * 4);
  private carColorArr = new Float32Array(MAX_CARS * 3);
  private carAccentArr = new Float32Array(MAX_CARS * 3);
  private carHitArr = new Float32Array(MAX_CARS);
  private propAArr = new Float32Array(MAX_PROPS * 4);
  private propBArr = new Float32Array(MAX_PROPS * 4);

  private contextLost = false;
  private rafId: number | null = null;
  private lastFrameTime = 0;
  private snapshotTimer = 0;

  constructor(canvas: HTMLCanvasElement, callbacks: EngineCallbacks = {}) {
    this.canvas = canvas;
    this.callbacks = callbacks;
    this.audio = new F1ArcadeAudio();
    this.game = new F1Game((ev) => this.handleGameEvent(ev));
  }

  private handleGameEvent(ev: GameEvent) {
    switch (ev.type) {
      case 'countdownBeep':
        this.audio.playCountdownBeep(ev.isGo);
        this.emitSnapshot();
        break;
      case 'gearShift':
        this.audio.playGearShift(ev.gear);
        break;
      case 'overtake':
        this.audio.playOvertake();
        break;
      case 'checkpoint':
        this.audio.playCheckpoint(ev.isFinalLap);
        this.emitSnapshot();
        break;
      case 'crash':
        this.audio.playCrash();
        this.emitSnapshot();
        break;
      case 'qualifyPass':
        this.audio.playFanfare(ev.pole);
        this.emitSnapshot();
        break;
      case 'qualifyFail':
        this.audio.playGameOver();
        this.emitSnapshot();
        break;
      case 'raceFinish':
        this.audio.playFanfare(ev.position === 1);
        this.emitSnapshot();
        break;
      case 'gameOver':
        this.audio.playGameOver();
        this.emitSnapshot();
        break;
      case 'trackChanged':
        this.emitSnapshot();
        break;
    }
  }

  public init(): boolean {
    const gl = this.canvas.getContext('webgl2', {
      antialias: false,
      powerPreference: 'high-performance',
    });

    if (!gl) {
      this.callbacks.onError?.(
        'WebGL2 non è supportato da questo browser o dispositivo.'
      );
      return false;
    }

    this.gl = gl;
    if (!this.buildResources(gl)) {
      return false;
    }

    this.attachEvents();
    this.resize();
    this.emitSnapshot();

    this.lastFrameTime = performance.now();
    this.loop(this.lastFrameTime);
    return true;
  }

  private compileShader(
    gl: WebGL2RenderingContext,
    type: number,
    src: string
  ): WebGLShader | null {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) || 'Errore compilazione shader';
      console.error(log);
      this.callbacks.onError?.(log);
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  private buildResources(gl: WebGL2RenderingContext): boolean {
    const vs = this.compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
    const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);
    if (!vs || !fs) return false;

    const program = gl.createProgram();
    if (!program) return false;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) || 'Errore link programma WebGL';
      console.error(log);
      this.callbacks.onError?.(log);
      gl.deleteProgram(program);
      return false;
    }
    this.program = program;

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    this.vao = vao;

    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );
    this.vbo = vbo;

    const posLoc = gl.getAttribLocation(program, 'a_position');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    // 48x1 RGBA32F texture for O(1) curved track lookup (always valid in WebGL2 core!)
    const trackTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, trackTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA32F,
      TRACK_SAMPLES,
      1,
      0,
      gl.RGBA,
      gl.FLOAT,
      this.trackArr
    );
    this.trackTex = trackTex;

    this.uniforms = {
      resolution: gl.getUniformLocation(program, 'u_resolution'),
      time: gl.getUniformLocation(program, 'u_time'),
      speed: gl.getUniformLocation(program, 'u_speed'),
      playerS: gl.getUniformLocation(program, 'u_playerS'),
      playerX: gl.getUniformLocation(program, 'u_playerX'),
      playerSteer: gl.getUniformLocation(program, 'u_playerSteer'),
      playerLean: gl.getUniformLocation(program, 'u_playerLean'),
      wheelPhase: gl.getUniformLocation(program, 'u_wheelPhase'),
      exhaustFlame: gl.getUniformLocation(program, 'u_exhaustFlame'),
      brakeGlow: gl.getUniformLocation(program, 'u_brakeGlow'),
      crashProgress: gl.getUniformLocation(program, 'u_crashProgress'),
      invulnBlink: gl.getUniformLocation(program, 'u_invulnBlink'),
      slipstream: gl.getUniformLocation(program, 'u_slipstream'),
      camHeight: gl.getUniformLocation(program, 'u_camHeight'),
      camBack: gl.getUniformLocation(program, 'u_camBack'),
      camOffsetX: gl.getUniformLocation(program, 'u_camOffsetX'),
      camPitch: gl.getUniformLocation(program, 'u_camPitch'),
      camRoll: gl.getUniformLocation(program, 'u_camRoll'),
      focalLength: gl.getUniformLocation(program, 'u_focalLength'),
      cameraMode: gl.getUniformLocation(program, 'u_cameraMode'),
      roadHalfWidth: gl.getUniformLocation(program, 'u_roadHalfWidth'),
      totalLength: gl.getUniformLocation(program, 'u_totalLength'),
      startLights: gl.getUniformLocation(program, 'u_startLights'),
      gantryRelZ: gl.getUniformLocation(program, 'u_gantryRelZ'),

      themeId: gl.getUniformLocation(program, 'u_themeId'),
      skyZenith: gl.getUniformLocation(program, 'u_skyZenith'),
      skyHorizon: gl.getUniformLocation(program, 'u_skyHorizon'),
      sunDir: gl.getUniformLocation(program, 'u_sunDir'),
      sunColor: gl.getUniformLocation(program, 'u_sunColor'),
      fogColor: gl.getUniformLocation(program, 'u_fogColor'),
      fogDensity: gl.getUniformLocation(program, 'u_fogDensity'),
      grassA: gl.getUniformLocation(program, 'u_grassA'),
      grassB: gl.getUniformLocation(program, 'u_grassB'),
      asphaltBase: gl.getUniformLocation(program, 'u_asphaltBase'),
      curbA: gl.getUniformLocation(program, 'u_curbA'),
      curbB: gl.getUniformLocation(program, 'u_curbB'),
      mountainColor: gl.getUniformLocation(program, 'u_mountainColor'),
      wetness: gl.getUniformLocation(program, 'u_wetness'),

      trackTex: gl.getUniformLocation(program, 'u_trackTex'),
      carCount: gl.getUniformLocation(program, 'u_carCount'),
      carPos: gl.getUniformLocation(program, 'u_carPos'),
      carColor: gl.getUniformLocation(program, 'u_carColor'),
      carAccent: gl.getUniformLocation(program, 'u_carAccent'),
      carHit: gl.getUniformLocation(program, 'u_carHit'),
      propCount: gl.getUniformLocation(program, 'u_propCount'),
      propA: gl.getUniformLocation(program, 'u_propA'),
      propB: gl.getUniformLocation(program, 'u_propB'),
    };

    return true;
  }

  // --- Public UI Controls ---
  public startGame(trackId?: TrackId, mode?: GameMode) {
    this.audio.unlock();
    this.game.startNewGame(trackId, mode);
    this.emitSnapshot();
  }

  public selectTrack(trackId: TrackId) {
    this.game.setTrack(trackId);
    this.emitSnapshot();
  }

  public setMode(mode: GameMode) {
    this.game.setMode(mode);
    this.emitSnapshot();
  }

  public startRaceFromQualify() {
    this.audio.unlock();
    this.game.startGrandPrix(this.game.qualifyPosition ?? 4);
    this.emitSnapshot();
  }

  public retryQualify() {
    this.audio.unlock();
    this.game.startQualifying();
    this.emitSnapshot();
  }

  public nextLevel() {
    this.audio.unlock();
    this.game.nextLevel();
    this.emitSnapshot();
  }

  public returnToTitle() {
    this.game.returnToTitle();
    this.emitSnapshot();
  }

  public togglePause() {
    this.game.togglePause();
    this.emitSnapshot();
  }

  public toggleMute(): boolean {
    this.audio.unlock();
    const muted = this.audio.toggleMute();
    this.callbacks.onMutedChange?.(muted);
    return muted;
  }

  public cycleCamera(): CameraMode {
    const order: CameraMode[] = ['chase', 'bumper', 'cockpit'];
    const next = order[(order.indexOf(this.cameraMode) + 1) % order.length];
    this.cameraMode = next;
    this.callbacks.onCameraModeChange?.(next);
    return next;
  }

  public toggleGearMode(): GearMode {
    const next: GearMode = this.game.gearMode === 'auto' ? 'manual' : 'auto';
    this.game.setGearMode(next);
    this.emitSnapshot();
    return next;
  }

  public shiftGear(target?: GearValue) {
    this.audio.unlock();
    if (this.game.gearMode === 'auto') {
      this.game.setGearMode('manual');
    }
    this.game.shiftGear(target);
    this.emitSnapshot();
  }

  public setBrakeHeld(held: boolean) {
    this.audio.unlock();
    this.brakeButtonHeld = held;
  }

  public toggleTiltSteering(): boolean {
    if (!this.tiltEnabled) {
      const doe = DeviceOrientationEvent as unknown as {
        requestPermission?: () => Promise<'granted' | 'denied'>;
      };
      if (typeof doe?.requestPermission === 'function') {
        doe.requestPermission().then((res) => {
          if (res === 'granted') {
            this.tiltEnabled = true;
            this.callbacks.onTiltChange?.(true);
          }
        }).catch(() => {});
        return this.tiltEnabled;
      }
      this.tiltEnabled = true;
    } else {
      this.tiltEnabled = false;
      this.tiltSteer = 0;
    }
    this.callbacks.onTiltChange?.(this.tiltEnabled);
    return this.tiltEnabled;
  }

  public emitSnapshot() {
    this.callbacks.onSnapshot?.(this.game.getSnapshot());
  }

  // --- Super-Easy Mobile Input (Swipe Anywhere OR Tap Left/Right!) ---
  private startPointer(x: number, y: number) {
    this.audio.unlock();
    this.pointerActive = true;
    this.pointerOriginX = x;
    this.pointerOriginY = y;
    this.pointerDx = 0;
    // Instant tap-to-steer on either side of screen even before dragging!
    const side = x < window.innerWidth * 0.5 ? -0.78 : 0.78;
    this.pointerSteer = side;
    this.callbacks.onSteerIndicator?.({
      active: true,
      originX: x,
      originY: y,
      dx: 0,
      steer: side,
    });
  }

  private movePointer(x: number) {
    if (!this.pointerActive) return;
    let dx = x - this.pointerOriginX;

    // Gentle recentering allows lightning-fast chicane reversals without lifting thumb
    const maxTravel = STEER_DRAG_RANGE * 1.45;
    if (Math.abs(dx) > maxTravel) {
      this.pointerOriginX = x - Math.sign(dx) * maxTravel;
      dx = x - this.pointerOriginX;
    }

    this.pointerDx = clamp(dx, -STEER_DRAG_RANGE, STEER_DRAG_RANGE);

    if (Math.abs(dx) < 8) {
      this.pointerSteer = this.pointerOriginX < window.innerWidth * 0.5 ? -0.78 : 0.78;
    } else {
      this.pointerSteer = clamp(dx / STEER_DRAG_RANGE, -1, 1);
    }

    this.callbacks.onSteerIndicator?.({
      active: true,
      originX: this.pointerOriginX,
      originY: this.pointerOriginY,
      dx: this.pointerDx,
      steer: this.pointerSteer,
    });
  }

  private endPointer() {
    if (!this.pointerActive) return;
    this.pointerActive = false;
    this.activeTouchId = null;
    this.pointerDx = 0;
    this.pointerSteer = 0;
    this.callbacks.onSteerIndicator?.({
      active: false,
      originX: 0,
      originY: 0,
      dx: 0,
      steer: 0,
    });
  }

  private onTouchStart = (e: TouchEvent) => {
    if (this.activeTouchId !== null) return;
    if (e.changedTouches.length > 0) {
      const t = e.changedTouches[0];
      this.activeTouchId = t.identifier;
      this.startPointer(t.clientX, t.clientY);
    }
  };

  private onTouchMove = (e: TouchEvent) => {
    if (this.activeTouchId === null) return;
    for (let i = 0; i < e.changedTouches.length; i++) {
      const t = e.changedTouches[i];
      if (t.identifier === this.activeTouchId) {
        this.movePointer(t.clientX);
        break;
      }
    }
  };

  private onTouchEnd = (e: TouchEvent) => {
    if (this.activeTouchId === null) return;
    for (let i = 0; i < e.changedTouches.length; i++) {
      if (e.changedTouches[i].identifier === this.activeTouchId) {
        this.endPointer();
        break;
      }
    }
  };

  private onMouseDown = (e: MouseEvent) => {
    if (e.button === 0) {
      this.startPointer(e.clientX, e.clientY);
    }
  };

  private onMouseMove = (e: MouseEvent) => {
    this.movePointer(e.clientX);
  };

  private onMouseUp = () => {
    this.endPointer();
  };

  private onDeviceOrientation = (e: DeviceOrientationEvent) => {
    if (!this.tiltEnabled || typeof e.gamma !== 'number') return;
    const raw = e.gamma / 24;
    this.tiltSteer = Math.abs(raw) < 0.08 ? 0 : clamp(raw, -1, 1);
  };

  private handleKeyDown = (e: KeyboardEvent) => {
    if (
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight' ||
      e.code === 'Space'
    ) {
      e.preventDefault();
    }

    this.keysDown.add(e.code);

    if (e.code === 'KeyP' && !e.repeat) this.togglePause();
    else if (e.code === 'KeyM' && !e.repeat) this.toggleMute();
    else if (e.code === 'KeyC' && !e.repeat) this.cycleCamera();
    else if (
      (e.code === 'Space' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') &&
      !e.repeat &&
      (this.game.phase === 'racing' || this.game.phase === 'qualifying')
    ) {
      this.shiftGear();
    } else if (
      (e.code === 'Enter' || e.code === 'Space') &&
      (this.game.phase === 'title' || this.game.phase === 'gameOver')
    ) {
      this.startGame();
    }
  };

  private handleKeyUp = (e: KeyboardEvent) => {
    this.keysDown.delete(e.code);
  };

  private handleContextLost = (e: Event) => {
    e.preventDefault();
    this.contextLost = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.callbacks.onContextLost?.(true);
  };

  private handleContextRestored = () => {
    this.contextLost = false;
    if (this.gl && this.buildResources(this.gl)) {
      this.resize();
      this.callbacks.onContextLost?.(false);
      this.lastFrameTime = performance.now();
      this.loop(this.lastFrameTime);
    }
  };

  private resize = () => {
    if (!this.gl) return;
    // Slight cap on DPR keeps real-time raytracing razor crisp & locked at 60fps on mobile
    const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
    const width = Math.max(1, Math.floor(window.innerWidth * dpr));
    const height = Math.max(1, Math.floor(window.innerHeight * dpr));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  };

  private attachEvents() {
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('resize', this.resize);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('deviceorientation', this.onDeviceOrientation, true);

    this.canvas.addEventListener('mousedown', this.onMouseDown);
    this.canvas.addEventListener('touchstart', this.onTouchStart, { passive: true });
    this.canvas.addEventListener('touchmove', this.onTouchMove, { passive: true });
    this.canvas.addEventListener('touchend', this.onTouchEnd);
    this.canvas.addEventListener('touchcancel', this.onTouchEnd);
    this.canvas.addEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.addEventListener('webglcontextrestored', this.handleContextRestored);
  }

  private updateInputs(dt: number) {
    const left = this.keysDown.has('ArrowLeft') || this.keysDown.has('KeyA');
    const right = this.keysDown.has('ArrowRight') || this.keysDown.has('KeyD');
    const targetKey = (right ? 1 : 0) - (left ? 1 : 0);
    this.keySteer = lerp(this.keySteer, targetKey, 1 - Math.exp(-16 * dt));

    let steer = 0;
    if (this.pointerActive) steer = this.pointerSteer;
    else if (Math.abs(targetKey) > 0.01) steer = this.keySteer;
    else if (this.tiltEnabled) steer = this.tiltSteer;
    else steer = this.keySteer;

    this.game.steerInput = clamp(steer, -1, 1);
    this.game.throttleHeld = this.keysDown.has('ArrowUp') || this.keysDown.has('KeyW');
    this.game.brakeHeld =
      this.brakeButtonHeld || this.keysDown.has('ArrowDown') || this.keysDown.has('KeyS');
  }

  private packSceneUniforms(camS: number, camBack: number) {
    const track = this.game.track;
    const baseSample = sampleTrackAt(track, camS);

    // 1. Integrate curved 3D track lookahead (48 * 6m = 288m ahead!)
    let cumX = 0;
    let slopeX = 0;
    for (let i = 0; i < TRACK_SAMPLES; i++) {
      const s = camS + i * TRACK_STEP;
      const samp = sampleTrackAt(track, s);
      this.trackArr[i * 4 + 0] = cumX;
      this.trackArr[i * 4 + 1] = samp.y - baseSample.y;
      this.trackArr[i * 4 + 2] = samp.curve;
      this.trackArr[i * 4 + 3] = samp.slope;

      // Quadratic arc curvature gives silky smooth sweeping arcade turns!
      slopeX += samp.curve * 0.0085 * TRACK_STEP;
      cumX += slopeX * TRACK_STEP;
    }

    // 2. Pack rival cars sorted nearest-to-farthest ahead of camera
    const visibleRivals: {
      relZ: number;
      r: RivalCar;
    }[] = [];

    for (const r of this.game.rivals) {
      let relZ = r.s - camS;
      if (relZ < -track.totalLength * 0.5) relZ += track.totalLength;
      if (relZ > track.totalLength * 0.5) relZ -= track.totalLength;
      if (relZ > 1.5 && relZ < 245) {
        visibleRivals.push({ relZ, r });
      }
    }
    visibleRivals.sort((a, b) => a.relZ - b.relZ);
    const carCount = Math.min(MAX_CARS, visibleRivals.length);

    for (let i = 0; i < carCount; i++) {
      const { relZ, r } = visibleRivals[i];
      this.carPosArr[i * 4 + 0] = r.x;
      this.carPosArr[i * 4 + 1] = relZ;
      this.carPosArr[i * 4 + 2] = r.wheelPhase;
      this.carPosArr[i * 4 + 3] = r.lean;

      this.carColorArr[i * 3 + 0] = r.color[0];
      this.carColorArr[i * 3 + 1] = r.color[1];
      this.carColorArr[i * 3 + 2] = r.color[2];

      this.carAccentArr[i * 3 + 0] = r.accent[0];
      this.carAccentArr[i * 3 + 1] = r.accent[1];
      this.carAccentArr[i * 3 + 2] = r.accent[2];

      this.carHitArr[i] = clamp(r.hitTimer * 2.2, 0, 1);
    }

    // 3. Pack visible roadside props & oil slicks/puddles sorted nearest-to-farthest
    const visibleProps: {
      relZ: number;
      p: TrackProp;
    }[] = [];

    for (const p of track.props) {
      let relZ = p.s - camS;
      if (relZ < -track.totalLength * 0.5) relZ += track.totalLength;
      if (relZ > track.totalLength * 0.5) relZ -= track.totalLength;
      if (relZ > 0.5 && relZ < 240) {
        visibleProps.push({ relZ, p });
      }
    }
    visibleProps.sort((a, b) => a.relZ - b.relZ);
    const propCount = Math.min(MAX_PROPS, visibleProps.length);

    for (let i = 0; i < propCount; i++) {
      const { relZ, p } = visibleProps[i];
      this.propAArr[i * 4 + 0] = p.x;
      this.propAArr[i * 4 + 1] = relZ;
      this.propAArr[i * 4 + 2] = p.type;
      this.propAArr[i * 4 + 3] = p.variant;

      this.propBArr[i * 4 + 0] = p.scale;
      this.propBArr[i * 4 + 1] = 0;
      this.propBArr[i * 4 + 2] = 0;
      this.propBArr[i * 4 + 3] = 0;
    }

    // 4. Relative distance to Start/Finish checkered gantry
    let gantryRelZ = 0 - camS;
    if (gantryRelZ < -track.totalLength * 0.5) gantryRelZ += track.totalLength;
    if (gantryRelZ > track.totalLength * 0.5) gantryRelZ -= track.totalLength;
    if (gantryRelZ < camBack - 1.5 || gantryRelZ > 245) gantryRelZ = -999;

    return { carCount, propCount, gantryRelZ };
  }

  private loop = (now: number) => {
    if (this.contextLost || !this.gl || !this.program || !this.uniforms) return;

    const rawDt = (now - this.lastFrameTime) * 0.001;
    const dt = clamp(rawDt, 0, 0.05);
    this.lastFrameTime = now;

    this.updateInputs(dt);
    this.game.update(dt);

    // Update authentic 1982 arcade engine/screech/wind audio
    const audioPlaying =
      this.game.phase === 'racing' ||
      this.game.phase === 'qualifying' ||
      this.game.phase === 'countdown';
    this.audio.updateTelemetry(
      audioPlaying,
      this.game.rpm,
      this.game.speed,
      this.game.gear,
      this.game.skidAmount,
      this.game.curbRumble,
      this.game.crashTimer > 0
    );

    // Dynamic camera kinematics (FOV widening at high speed + banking roll + curb shake!)
    const speedNorm = clamp(this.game.speed / 340, 0, 1);
    const camBack = this.cameraMode === 'bumper' ? 5.2 : 8.2 + speedNorm * 1.1;
    const targetCamHeight =
      this.cameraMode === 'cockpit'
        ? 1.05
        : this.cameraMode === 'bumper'
        ? 1.75
        : this.game.phase === 'title'
        ? 2.95 + Math.sin(this.game.time * 0.55) * 0.35
        : 2.55 - speedNorm * 0.28;

    const rumbleShake =
      (this.game.curbRumble * 0.065 + this.game.impactShake * 0.28) *
      Math.sin(this.game.time * 68);
    const vibShake = speedNorm > 0.72 ? Math.sin(this.game.time * 48) * 0.012 : 0;

    // Subtle lag offset & banking tilt feel incredible around high-speed curves!
    this.camOffsetX = lerp(
      this.camOffsetX,
      -this.game.steerVisual * 0.85 + this.game.currentCurve * 0.65 * speedNorm,
      1 - Math.exp(-6.5 * dt)
    );
    this.camRoll = lerp(
      this.camRoll,
      -this.game.steerVisual * 0.035 + this.game.currentCurve * 0.045 * speedNorm,
      1 - Math.exp(-5.8 * dt)
    );
    const aspect = this.canvas.width / Math.max(1, this.canvas.height);
    const portraitFovScale = aspect < 1 ? clamp(0.76 + aspect * 0.24, 0.78, 1.0) : 1.0;
    const targetFocal =
      (this.cameraMode === 'cockpit'
        ? lerp(1.42, 1.15, speedNorm)
        : lerp(1.56, 1.18, speedNorm) - this.game.slipstream * 0.08) * portraitFovScale;
    this.focalLength = lerp(this.focalLength, targetFocal, 1 - Math.exp(-5.0 * dt));

    const targetPitch =
      this.cameraMode === 'cockpit'
        ? 0.01 - this.game.currentSlope * 0.6
        : 0.095 - this.game.currentSlope * 0.45;
    this.camPitch = lerp(this.camPitch, targetPitch, 1 - Math.exp(-6.0 * dt));

    const camS = wrapS(this.game.playerS - camBack, this.game.track.totalLength);
    const { carCount, propCount, gantryRelZ } = this.packSceneUniforms(camS, camBack);

    const invulnBlink =
      this.game.invulnTimer > 0 && Math.floor(this.game.time * 14) % 2 === 0 ? 1.0 : 0.0;

    const gl = this.gl;
    const u = this.uniforms;
    const theme = this.game.track.theme;

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    gl.uniform2f(u.resolution, this.canvas.width, this.canvas.height);
    gl.uniform1f(u.time, this.game.time);
    gl.uniform1f(u.speed, this.game.speed);
    gl.uniform1f(u.playerS, camS);
    gl.uniform1f(u.playerX, this.game.playerX);
    gl.uniform1f(u.playerSteer, this.game.steerVisual);
    gl.uniform1f(u.playerLean, this.game.playerLean);
    gl.uniform1f(u.wheelPhase, this.game.wheelPhase);
    gl.uniform1f(u.exhaustFlame, this.game.exhaustFlame);
    gl.uniform1f(u.brakeGlow, this.game.brakeHeld ? 1.0 : 0.0);
    gl.uniform1f(u.crashProgress, this.game.crashProgress);
    gl.uniform1f(u.invulnBlink, invulnBlink);
    gl.uniform1f(u.slipstream, this.game.slipstream);

    gl.uniform1f(u.camHeight, targetCamHeight + rumbleShake + vibShake);
    gl.uniform1f(u.camBack, camBack);
    gl.uniform1f(u.camOffsetX, this.camOffsetX);
    gl.uniform1f(u.camPitch, this.camPitch);
    gl.uniform1f(u.camRoll, this.camRoll);
    gl.uniform1f(u.focalLength, this.focalLength);
    gl.uniform1i(
      u.cameraMode,
      this.cameraMode === 'chase' ? 0 : this.cameraMode === 'bumper' ? 1 : 2
    );
    gl.uniform1f(u.roadHalfWidth, this.game.track.roadHalfWidth);
    gl.uniform1f(u.totalLength, this.game.track.totalLength);
    gl.uniform1i(u.startLights, this.game.startLightState);
    gl.uniform1f(u.gantryRelZ, gantryRelZ);

    gl.uniform1i(u.themeId, theme.id);
    gl.uniform3fv(u.skyZenith, theme.skyZenith);
    gl.uniform3fv(u.skyHorizon, theme.skyHorizon);
    gl.uniform3fv(u.sunDir, theme.sunDir);
    gl.uniform3fv(u.sunColor, theme.sunColor);
    gl.uniform3fv(u.fogColor, theme.fogColor);
    gl.uniform1f(u.fogDensity, theme.fogDensity);
    gl.uniform3fv(u.grassA, theme.grassA);
    gl.uniform3fv(u.grassB, theme.grassB);
    gl.uniform3fv(u.asphaltBase, theme.asphaltBase);
    gl.uniform3fv(u.curbA, theme.curbA);
    gl.uniform3fv(u.curbB, theme.curbB);
    gl.uniform3fv(u.mountainColor, theme.mountainColor);
    gl.uniform1f(u.wetness, theme.wetness);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.trackTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      TRACK_SAMPLES,
      1,
      gl.RGBA,
      gl.FLOAT,
      this.trackArr
    );
    gl.uniform1i(u.trackTex, 0);
    gl.uniform1i(u.carCount, carCount);
    gl.uniform4fv(u.carPos, this.carPosArr);
    gl.uniform3fv(u.carColor, this.carColorArr);
    gl.uniform3fv(u.carAccent, this.carAccentArr);
    gl.uniform1fv(u.carHit, this.carHitArr);

    gl.uniform1i(u.propCount, propCount);
    gl.uniform4fv(u.propA, this.propAArr);
    gl.uniform4fv(u.propB, this.propBArr);

    gl.drawArrays(gl.TRIANGLES, 0, 6);

    this.snapshotTimer += dt;
    if (this.snapshotTimer >= 0.065) {
      this.snapshotTimer = 0;
      this.emitSnapshot();
    }

    this.rafId = requestAnimationFrame(this.loop);
  };

  public destroy() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.audio.destroy();

    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('resize', this.resize);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('deviceorientation', this.onDeviceOrientation, true);

    this.canvas.removeEventListener('mousedown', this.onMouseDown);
    this.canvas.removeEventListener('touchstart', this.onTouchStart);
    this.canvas.removeEventListener('touchmove', this.onTouchMove);
    this.canvas.removeEventListener('touchend', this.onTouchEnd);
    this.canvas.removeEventListener('touchcancel', this.onTouchEnd);
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);

    if (this.gl) {
      if (this.trackTex) this.gl.deleteTexture(this.trackTex);
      if (this.vbo) this.gl.deleteBuffer(this.vbo);
      if (this.vao) this.gl.deleteVertexArray(this.vao);
      if (this.program) this.gl.deleteProgram(this.program);
    }

    this.gl = null;
    this.program = null;
    this.vao = null;
    this.vbo = null;
    this.trackTex = null;
    this.uniforms = null;
  }
}
