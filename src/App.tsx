import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Flag,
  Pause,
  Play,
  RotateCcw,
  Smartphone,
  Trophy,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  CameraMode,
  F1RaytraceEngine,
  SteerIndicatorState,
} from './f1/engine';
import { GameMode, GameSnapshot } from './f1/game';
import { getTrackData, TRACK_ORDER, TrackId } from './f1/tracks';

const INITIAL_SNAPSHOT: GameSnapshot = {
  phase: 'title',
  mode: 'qualify',
  trackId: 'fuji',
  trackName: 'Fuji',
  level: 1,
  score: 0,
  highScore: 0,
  timeLeft: 58,
  speed: 235,
  rpm: 0.6,
  gear: 'HI',
  gearMode: 'auto',
  lap: 1,
  totalLaps: 4,
  position: 4,
  qualifyPosition: null,
  lastLapTime: null,
  bestLapTime: null,
  carsPassed: 0,
  isOffTrack: false,
  isSlipstream: false,
  isSkidding: false,
  isBraking: false,
  crashing: false,
  autoAccel: true,
  banner: null,
  countdownStep: -1,
  miniMapDots: [],
  playerMiniPos: { x: 50, y: 50 },
  finishReason: null,
  finishBonus: 0,
  canNextLevel: true,
};

const INITIAL_STEER: SteerIndicatorState = {
  active: false,
  originX: 0,
  originY: 0,
  dx: 0,
  steer: 0,
};

const CAMERA_LABEL: Record<CameraMode, string> = {
  chase: 'Esterna',
  bumper: 'Bassa',
  cockpit: 'Abitacolo',
};

const RPM_SEGMENTS = 12;

function TrackMiniMap({
  trackId,
  dots,
  playerPos,
}: {
  trackId: TrackId;
  dots: GameSnapshot['miniMapDots'];
  playerPos: { x: number; y: number };
}) {
  const pathD = useMemo(() => {
    const pts = getTrackData(trackId).miniMap;
    if (pts.length === 0) return '';
    return (
      pts
        .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
        .join(' ') + ' Z'
    );
  }, [trackId]);

  return (
    <svg
      viewBox="0 0 100 100"
      className="w-12 h-12 sm:w-16 sm:h-16 shrink-0"
      aria-label="Mappa del circuito"
    >
      <path
        d={pathD}
        fill="none"
        stroke="rgba(255,255,255,0.22)"
        strokeWidth="6.5"
        strokeLinejoin="round"
      />
      <path
        d={pathD}
        fill="none"
        stroke="rgba(255,255,255,0.72)"
        strokeWidth="2.4"
        strokeLinejoin="round"
      />
      {dots.map((d, i) => (
        <circle
          key={i}
          cx={d.x}
          cy={d.y}
          r="3.2"
          fill={d.color}
          opacity="0.9"
        />
      ))}
      <circle
        cx={playerPos.x}
        cy={playerPos.y}
        r="5.2"
        fill="#facc15"
        stroke="#ef4444"
        strokeWidth="2"
      />
    </svg>
  );
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<F1RaytraceEngine | null>(null);

  const [snapshot, setSnapshot] = useState<GameSnapshot>(INITIAL_SNAPSHOT);
  const [cameraMode, setCameraMode] = useState<CameraMode>('chase');
  const [muted, setMuted] = useState(false);
  const [tiltOn, setTiltOn] = useState(false);
  const [steerUI, setSteerUI] = useState<SteerIndicatorState>(INITIAL_STEER);
  const [error, setError] = useState<string | null>(null);
  const [contextLost, setContextLost] = useState(false);

  const tracks = useMemo(() => TRACK_ORDER.map((id) => getTrackData(id)), []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const engine = new F1RaytraceEngine(canvas, {
      onSnapshot: setSnapshot,
      onMutedChange: setMuted,
      onCameraModeChange: setCameraMode,
      onTiltChange: setTiltOn,
      onSteerIndicator: setSteerUI,
      onError: setError,
      onContextLost: setContextLost,
    });

    engineRef.current = engine;
    engine.init();

    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  const isInSession =
    snapshot.phase === 'countdown' ||
    snapshot.phase === 'qualifying' ||
    snapshot.phase === 'racing' ||
    snapshot.phase === 'paused';

  const isActiveDrive =
    snapshot.phase === 'qualifying' ||
    snapshot.phase === 'racing' ||
    snapshot.phase === 'countdown';

  const lowTime = isActiveDrive && snapshot.timeLeft <= 8.0;
  const activeRpmSegs = Math.round(snapshot.rpm * RPM_SEGMENTS);

  const handleStart = () => {
    engineRef.current?.startGame(snapshot.trackId, snapshot.mode);
  };

  const handleSelectTrack = (id: TrackId) => {
    engineRef.current?.selectTrack(id);
  };

  const handleSelectMode = (mode: GameMode) => {
    engineRef.current?.setMode(mode);
  };

  return (
    <main className="relative w-screen h-screen overflow-hidden bg-[#05070c] touch-none select-none">
      <canvas
        ref={canvasRef}
        className="block w-full h-full touch-none cursor-ew-resize"
        aria-label="Pista Formula 1 Atari in raytracing WebGL2"
      />

      {/* Subtle screen edge glow on off-track, slipstream, or low time */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-10 transition-opacity duration-200"
        style={{
          opacity: snapshot.crashing ? 0.65 : lowTime ? 0.34 : snapshot.isSlipstream ? 0.25 : 0,
          background: snapshot.crashing
            ? 'radial-gradient(circle at center, transparent 42%, rgba(249, 115, 22, 0.72) 100%)'
            : lowTime
            ? 'radial-gradient(circle at center, transparent 56%, rgba(239, 68, 68, 0.58) 100%)'
            : 'radial-gradient(circle at center, transparent 58%, rgba(6, 182, 212, 0.52) 100%)',
        }}
      />

      {/* Minimal translucent thumb steering guide (only visible while touching during race) */}
      {steerUI.active && isActiveDrive && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed z-20"
          style={{
            left: steerUI.originX,
            top: steerUI.originY,
            transform: 'translate(-50%, -50%)',
          }}
        >
          <div className="relative w-32 h-11 rounded-full bg-neutral-950/35 border border-white/25 backdrop-blur-sm">
            <div
              className="absolute top-1/2 left-1/2 w-8 h-8 rounded-full bg-amber-400/90 border border-white/70 shadow-lg"
              style={{
                transform: `translate(calc(-50% + ${steerUI.dx}px), -50%)`,
              }}
            />
          </div>
        </div>
      )}

      {/* Top Arcade HUD Strip (kept compact within 15% mobile sticky cap) */}
      <header className="fixed top-2.5 left-2.5 right-2.5 z-20 flex items-center justify-between gap-2 pointer-events-none">
        {isInSession ? (
          <div className="flex items-center gap-3 sm:gap-5 rounded-xl bg-neutral-950/65 backdrop-blur-md border border-white/10 px-3 sm:px-4 py-1.5 pointer-events-auto">
            <div className="flex flex-col leading-none">
              <span className="text-[10px] font-medium text-neutral-400">
                Tempo
              </span>
              <span
                className={`mt-0.5 font-display tabular-nums text-base sm:text-xl font-bold ${
                  lowTime ? 'text-red-400' : 'text-amber-300'
                }`}
              >
                {snapshot.timeLeft.toFixed(1)}
              </span>
            </div>

            <div className="flex flex-col leading-none">
              <span className="text-[10px] font-medium text-neutral-400">
                Punti
              </span>
              <span className="mt-0.5 font-mono tabular-nums text-sm sm:text-lg font-semibold text-white">
                {snapshot.score}
              </span>
            </div>

            <div className="flex flex-col leading-none">
              <span className="text-[10px] font-medium text-neutral-400">
                Giro
              </span>
              <span className="mt-0.5 font-display tabular-nums text-sm sm:text-lg font-bold text-cyan-300">
                {snapshot.phase === 'qualifying' || (snapshot.phase === 'countdown' && snapshot.mode === 'qualify')
                  ? 'Q'
                  : `${snapshot.lap}/${snapshot.totalLaps}`}
              </span>
            </div>

            <div className="flex flex-col leading-none">
              <span className="text-[10px] font-medium text-neutral-400">
                Pos.
              </span>
              <span className="mt-0.5 font-display tabular-nums text-sm sm:text-lg font-bold text-white">
                {snapshot.position}°
              </span>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2 rounded-xl bg-neutral-950/55 backdrop-blur-md border border-white/10 px-3 py-1.5 pointer-events-auto">
            <span className="font-display text-sm font-bold tracking-wide text-white whitespace-nowrap shrink-0">
              {snapshot.trackName}
            </span>
            <span aria-hidden="true" className="text-white/30">
              ·
            </span>
            <span className="font-mono tabular-nums text-xs text-amber-300 whitespace-nowrap shrink-0">
              Record {snapshot.highScore}
            </span>
          </div>
        )}

        {/* Action controls */}
        <div className="flex items-center gap-0.5 sm:gap-1 rounded-xl bg-neutral-950/65 backdrop-blur-md border border-white/10 p-1 pointer-events-auto">
          <button
            type="button"
            onClick={() => engineRef.current?.cycleCamera()}
            title={`Visuale: ${CAMERA_LABEL[cameraMode]} (C)`}
            aria-label="Cambia visuale"
            className="inline-flex items-center gap-1.5 px-2 h-9 rounded-lg text-xs font-medium text-neutral-100 hover:bg-white/10 transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
          >
            <Camera className="w-4 h-4" />
            <span className="hidden sm:inline">{CAMERA_LABEL[cameraMode]}</span>
          </button>

          {isInSession && (
            <button
              type="button"
              onClick={() => engineRef.current?.toggleTiltSteering()}
              title={tiltOn ? 'Disattiva giroscopio' : 'Attiva sterzo con inclinazione'}
              aria-label="Sterzo giroscopio"
              className={`inline-flex items-center justify-center w-9 h-9 rounded-lg transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                tiltOn
                  ? 'bg-amber-400/25 text-amber-300'
                  : 'text-neutral-200 hover:text-white hover:bg-white/10'
              }`}
            >
              <Smartphone className="w-4 h-4" />
            </button>
          )}

          <button
            type="button"
            onClick={() => engineRef.current?.toggleMute()}
            title={muted ? 'Attiva suoni (M)' : 'Silenzia suoni (M)'}
            aria-label={muted ? 'Attiva suoni' : 'Silenzia suoni'}
            className="inline-flex items-center justify-center w-9 h-9 rounded-lg text-neutral-200 hover:text-white hover:bg-white/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
          >
            {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>

          {(snapshot.phase === 'qualifying' ||
            snapshot.phase === 'racing' ||
            snapshot.phase === 'paused') && (
            <button
              type="button"
              onClick={() => engineRef.current?.togglePause()}
              title={snapshot.phase === 'paused' ? 'Riprendi (P)' : 'Pausa (P)'}
              aria-label={snapshot.phase === 'paused' ? 'Riprendi' : 'Pausa'}
              className="inline-flex items-center justify-center w-9 h-9 rounded-lg text-neutral-200 hover:text-white hover:bg-white/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
            >
              {snapshot.phase === 'paused' ? (
                <Play className="w-4 h-4" />
              ) : (
                <Pause className="w-4 h-4" />
              )}
            </button>
          )}

          {isInSession && (
            <button
              type="button"
              onClick={() => engineRef.current?.returnToTitle()}
              title="Torna al menu"
              aria-label="Torna al menu"
              className="inline-flex items-center justify-center w-9 h-9 rounded-lg text-neutral-200 hover:text-white hover:bg-white/10 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          )}
        </div>
      </header>

      {/* Authentic Pole Position Center Starting Lights Countdown */}
      {snapshot.phase === 'countdown' && snapshot.countdownStep > 0 && (
        <div
          aria-live="assertive"
          className="pointer-events-none fixed inset-x-0 top-24 z-20 flex flex-col items-center gap-2"
        >
          <div className="flex items-center gap-3 rounded-xl bg-neutral-950/75 backdrop-blur-md border border-white/15 px-5 py-2.5">
            {[3, 2, 1].map((step) => {
              const lit = snapshot.countdownStep <= step;
              return (
                <span
                  key={step}
                  className={`w-5 h-5 rounded-full border border-white/20 transition-all duration-150 ${
                    lit
                      ? 'bg-red-500 shadow-[0_0_18px_rgba(239,68,68,0.95)] scale-110'
                      : 'bg-red-950/60'
                  }`}
                />
              );
            })}
            <span className="ml-1 font-display tabular-nums text-2xl font-extrabold text-amber-300">
              {snapshot.countdownStep}
            </span>
          </div>
        </div>
      )}

      {/* Brief Center Arcade Announcement Banner */}
      {snapshot.banner &&
        (snapshot.phase === 'qualifying' ||
          snapshot.phase === 'racing' ||
          snapshot.phase === 'countdown') && (
          <div
            aria-hidden="true"
            className="pointer-events-none fixed inset-x-0 top-20 sm:top-24 z-20 flex flex-col items-center px-4"
          >
            <span
              className={`font-display text-2xl sm:text-4xl font-extrabold tracking-wide drop-shadow-[0_3px_14px_rgba(0,0,0,0.95)] ${
                snapshot.banner.tone === 'amber'
                  ? 'text-amber-300'
                  : snapshot.banner.tone === 'green'
                  ? 'text-emerald-400'
                  : snapshot.banner.tone === 'red'
                  ? 'text-red-400'
                  : snapshot.banner.tone === 'cyan'
                  ? 'text-cyan-300'
                  : 'text-white'
              }`}
            >
              {snapshot.banner.text}
            </span>
            {snapshot.banner.subtext && (
              <span className="mt-0.5 text-xs sm:text-sm font-medium text-neutral-100 drop-shadow-[0_2px_8px_rgba(0,0,0,0.95)]">
                {snapshot.banner.subtext}
              </span>
            )}
          </div>
        )}

      {/* Compact Bottom Telemetry Bar + Easy Mobile Brake / Gear Controls */}
      {isInSession && (
        <footer className="fixed bottom-2.5 left-2.5 right-2.5 z-20 flex items-end justify-between gap-2 pointer-events-none">
          {/* Mini Circuit Map */}
          <div className="rounded-xl bg-neutral-950/60 backdrop-blur-md border border-white/10 p-1.5 sm:p-2">
            <TrackMiniMap
              trackId={snapshot.trackId}
              dots={snapshot.miniMapDots}
              playerPos={snapshot.playerMiniPos}
            />
          </div>

          {/* Speedometer + RPM Bar + Gear + Brake */}
          <div className="flex items-center gap-2 sm:gap-3 rounded-xl bg-neutral-950/65 backdrop-blur-md border border-white/10 px-3 py-2 pointer-events-auto">
            {/* Speed + RPM Tachometer */}
            <div className="flex flex-col items-end min-w-[78px] sm:min-w-[104px]">
              <div className="flex items-baseline gap-1 leading-none">
                <span className="font-display tabular-nums text-2xl sm:text-3xl font-extrabold text-white">
                  {snapshot.speed}
                </span>
                <span className="text-[10px] font-medium text-neutral-400">
                  km/h
                </span>
              </div>
              <div className="mt-1.5 flex items-center gap-0.5" aria-hidden="true">
                {Array.from({ length: RPM_SEGMENTS }).map((_, i) => {
                  const on = i < activeRpmSegs;
                  const segColor =
                    i >= 9
                      ? 'bg-red-500'
                      : i >= 6
                      ? 'bg-amber-400'
                      : 'bg-emerald-400';
                  return (
                    <span
                      key={i}
                      className={`w-1.5 sm:w-2 h-2 rounded-[1px] transition-colors ${
                        on ? segColor : 'bg-white/15'
                      }`}
                    />
                  );
                })}
              </div>
            </div>

            {/* Interactive Gear Button (LO/HI or AUTO toggle) */}
            <button
              type="button"
              onClick={() => engineRef.current?.shiftGear()}
              onDoubleClick={() => engineRef.current?.toggleGearMode()}
              title="Cambia marcia LO/HI (Spazio) · Doppio clic per AUTO"
              aria-label={`Marcia ${snapshot.gear}`}
              className="flex flex-col items-center justify-center min-w-[46px] h-11 px-2 rounded-lg bg-white/10 hover:bg-white/20 active:scale-95 text-white transition-all cursor-pointer"
            >
              <span className="font-display text-sm font-extrabold leading-none text-amber-300">
                {snapshot.gear}
              </span>
              <span className="mt-0.5 text-[9px] font-medium text-neutral-300 leading-none">
                {snapshot.gearMode === 'auto' ? 'Auto' : 'Man.'}
              </span>
            </button>

            {/* Big Forgiving Mobile Brake Button */}
            <button
              type="button"
              onPointerDown={() => engineRef.current?.setBrakeHeld(true)}
              onPointerUp={() => engineRef.current?.setBrakeHeld(false)}
              onPointerLeave={() => engineRef.current?.setBrakeHeld(false)}
              onPointerCancel={() => engineRef.current?.setBrakeHeld(false)}
              aria-label="Freno"
              className={`h-11 px-3.5 rounded-lg text-xs font-semibold tracking-wide transition-all cursor-pointer touch-none ${
                snapshot.isBraking
                  ? 'bg-red-500 text-white scale-95'
                  : 'bg-red-500/25 hover:bg-red-500/35 border border-red-400/40 text-red-100'
              }`}
            >
              Freno
            </button>
          </div>
        </footer>
      )}

      {/* Title Overlay floating cleanly over live raytraced F1 attract mode */}
      {snapshot.phase === 'title' && (
        <div className="fixed inset-0 z-30 flex flex-col items-center justify-end sm:justify-center p-4 sm:p-6 pb-8 pointer-events-none">
          <div className="pointer-events-auto flex flex-col items-center text-center w-full max-w-md rounded-2xl bg-neutral-950/72 backdrop-blur-md border border-white/15 px-6 sm:px-8 py-6 sm:py-7 shadow-2xl space-y-5">
            <div className="space-y-1.5">
              <h1 className="font-display text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
                F1 Atari Ray
              </h1>
              <p className="text-xs sm:text-sm text-neutral-300">
                Arcade classico in raytracing con riflessi, ombre reali e tutti i 4 circuiti.
              </p>
            </div>

            {/* All 4 Classic Tracks Selector (live-switches raytraced backdrop!) */}
            <div className="w-full space-y-2">
              <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-white/5 border border-white/10">
                {tracks.map((t) => {
                  const active = t.id === snapshot.trackId;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => handleSelectTrack(t.id)}
                      className={`py-2 px-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap truncate ${
                        active
                          ? 'bg-amber-400 text-neutral-950 shadow-sm'
                          : 'text-neutral-200 hover:bg-white/10'
                      }`}
                    >
                      {t.name}
                    </button>
                  );
                })}
              </div>
              <p className="text-xs text-neutral-400">
                Livello {snapshot.level} ·{' '}
                {tracks.find((t) => t.id === snapshot.trackId)?.subtitle}
                {snapshot.bestLapTime !== null && (
                  <>
                    {' '}
                    · Miglior giro{' '}
                    <span className="font-mono tabular-nums text-amber-300">
                      {snapshot.bestLapTime.toFixed(1)}s
                    </span>
                  </>
                )}
              </p>
            </div>

            {/* Mode Selector: Qualifying (authentic 1982 flow) or Direct Grand Prix */}
            <div className="grid grid-cols-2 gap-1 w-full p-1 rounded-xl bg-white/5 border border-white/10">
              <button
                type="button"
                onClick={() => handleSelectMode('qualify')}
                className={`py-2 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  snapshot.mode === 'qualify'
                    ? 'bg-white text-neutral-950'
                    : 'text-neutral-300 hover:bg-white/10'
                }`}
              >
                Qualifiche + Gara
              </button>
              <button
                type="button"
                onClick={() => handleSelectMode('race')}
                className={`py-2 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  snapshot.mode === 'race'
                    ? 'bg-white text-neutral-950'
                    : 'text-neutral-300 hover:bg-white/10'
                }`}
              >
                Gara diretta
              </button>
            </div>

            <button
              type="button"
              onClick={handleStart}
              className="inline-flex items-center justify-center gap-2.5 w-full py-3 rounded-xl bg-red-500 hover:bg-red-400 active:scale-[0.99] text-white font-display font-bold text-lg tracking-wide transition-all cursor-pointer shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <Play className="w-5 h-5 fill-current" />
              Gioca
            </button>

            <p className="text-[11px] text-neutral-400">
              Trascina o tocca sinistra/destra per sterzare · Accelerazione automatica
            </p>
          </div>
        </div>
      )}

      {/* Paused Overlay */}
      {snapshot.phase === 'paused' && (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-neutral-950/45 backdrop-blur-[2px] p-6">
          <div className="flex flex-col items-center text-center rounded-2xl bg-neutral-950/85 backdrop-blur-md border border-white/15 px-8 py-6 shadow-2xl space-y-4">
            <h2 className="font-display text-2xl font-bold text-white">Pausa</h2>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => engineRef.current?.togglePause()}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-neutral-950 font-semibold text-sm transition-colors cursor-pointer whitespace-nowrap"
              >
                <Play className="w-4 h-4 fill-current" />
                Riprendi
              </button>
              <button
                type="button"
                onClick={() => engineRef.current?.returnToTitle()}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white font-medium text-sm transition-colors cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-4 h-4" />
                Menu
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Qualified -> Grid Start Overlay */}
      {snapshot.phase === 'qualified' && (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-neutral-950/45 backdrop-blur-[2px] p-6">
          <div className="flex flex-col items-center text-center max-w-sm w-full rounded-2xl bg-neutral-950/86 backdrop-blur-md border border-amber-300/30 px-7 py-7 shadow-2xl space-y-5">
            <div className="space-y-1">
              <h2 className="font-display text-3xl font-extrabold text-amber-300">
                {snapshot.qualifyPosition === 1
                  ? 'Pole Position!'
                  : `Griglia ${snapshot.qualifyPosition}° posto`}
              </h2>
              <p className="text-sm text-neutral-300">
                Tempo{' '}
                <span className="font-mono tabular-nums text-white font-semibold">
                  {snapshot.lastLapTime?.toFixed(2)}s
                </span>{' '}
                · Bonus{' '}
                <span className="font-mono tabular-nums text-amber-300 font-semibold">
                  +{snapshot.finishBonus}
                </span>
              </p>
            </div>
            <button
              type="button"
              onClick={() => engineRef.current?.startRaceFromQualify()}
              className="inline-flex items-center justify-center gap-2 w-full py-3 rounded-xl bg-red-500 hover:bg-red-400 text-white font-display font-bold text-base tracking-wide transition-colors cursor-pointer"
            >
              <Flag className="w-4 h-4" />
              Avvia Gran Premio
            </button>
          </div>
        </div>
      )}

      {/* Did Not Qualify Overlay */}
      {snapshot.phase === 'didNotQualify' && (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-neutral-950/55 backdrop-blur-[2px] p-6">
          <div className="flex flex-col items-center text-center max-w-sm w-full rounded-2xl bg-neutral-950/88 backdrop-blur-md border border-white/15 px-7 py-7 shadow-2xl space-y-5">
            <div className="space-y-1">
              <h2 className="font-display text-2xl font-extrabold text-red-400">
                Non qualificato
              </h2>
              <p className="text-sm text-neutral-300">
                Tempo scaduto su {snapshot.trackName}. Riprova o passa alla gara diretta.
              </p>
            </div>
            <div className="flex flex-col sm:flex-row gap-2.5 w-full">
              <button
                type="button"
                onClick={() => engineRef.current?.retryQualify()}
                className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-neutral-950 font-semibold text-sm transition-colors cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-4 h-4" />
                Riprova
              </button>
              <button
                type="button"
                onClick={() => engineRef.current?.startRaceFromQualify()}
                className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-white/10 hover:bg-white/20 text-white font-semibold text-sm transition-colors cursor-pointer whitespace-nowrap"
              >
                Gara diretta
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Race Finish / Championship / Game Over Overlay */}
      {(snapshot.phase === 'finish' || snapshot.phase === 'gameOver') && (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-neutral-950/55 backdrop-blur-[2px] p-6">
          <div className="flex flex-col items-center text-center max-w-sm w-full rounded-2xl bg-neutral-950/88 backdrop-blur-md border border-white/15 px-7 py-7 shadow-2xl space-y-5">
            <div className="space-y-1.5">
              {snapshot.phase === 'finish' && snapshot.position <= 3 && (
                <Trophy className="w-9 h-9 text-amber-300 mx-auto" />
              )}
              <h2
                className={`font-display text-3xl font-extrabold ${
                  snapshot.phase === 'gameOver'
                    ? 'text-red-400'
                    : snapshot.position === 1
                    ? 'text-amber-300'
                    : 'text-white'
                }`}
              >
                {snapshot.phase === 'gameOver'
                  ? 'Game Over'
                  : snapshot.finishReason === 'championship'
                  ? 'Campione!'
                  : `${snapshot.position}° posto`}
              </h2>
              <p className="text-sm text-neutral-300">
                Punti{' '}
                <span className="font-mono tabular-nums font-semibold text-white">
                  {snapshot.score}
                </span>{' '}
                · Record{' '}
                <span className="font-mono tabular-nums font-semibold text-amber-300">
                  {snapshot.highScore}
                </span>
              </p>
              <p className="text-xs text-neutral-400">
                Sorpassi {snapshot.carsPassed}
                {snapshot.finishBonus > 0 && ` · Bonus +${snapshot.finishBonus}`}
              </p>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5 w-full">
              {snapshot.phase === 'finish' && snapshot.canNextLevel ? (
                <button
                  type="button"
                  onClick={() => engineRef.current?.nextLevel()}
                  className="flex-1 inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-neutral-950 font-display font-bold text-sm transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Flag className="w-4 h-4" />
                  Prossimo circuito
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleStart}
                  className="flex-1 inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-amber-400 hover:bg-amber-300 text-neutral-950 font-display font-bold text-sm transition-colors cursor-pointer whitespace-nowrap"
                >
                  <RotateCcw className="w-4 h-4" />
                  Gioca ancora
                </button>
              )}
              <button
                type="button"
                onClick={() => engineRef.current?.returnToTitle()}
                className="inline-flex items-center justify-center py-3 px-4 rounded-xl bg-white/10 hover:bg-white/20 text-white font-medium text-sm transition-colors cursor-pointer whitespace-nowrap"
              >
                Menu
              </button>
            </div>
          </div>
        </div>
      )}

      {/* WebGL2 error / context lost fallback */}
      {(error || contextLost) && (
        <div
          role="alert"
          className="fixed inset-0 z-40 flex items-center justify-center bg-neutral-950/90 backdrop-blur-sm p-6"
        >
          <div className="max-w-md rounded-xl border border-white/15 bg-neutral-900 p-6 text-center space-y-2">
            <h2 className="text-base font-semibold text-white">
              {contextLost
                ? 'Contesto grafico WebGL2 perso'
                : 'WebGL2 non disponibile'}
            </h2>
            <p className="text-sm text-neutral-300 leading-relaxed">
              {contextLost
                ? 'In attesa del ripristino automatico della scheda grafica.'
                : error}
            </p>
          </div>
        </div>
      )}
    </main>
  );
}
