/**
 * Authentic 1982-1983 Atari / Namco Pole Position arcade sound synthesizer
 * Pure Web Audio API — zero external assets required.
 */
export class F1ArcadeAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private muted = false;

  // Continuous engine synth voices
  private engineOsc1: OscillatorNode | null = null;
  private engineOsc2: OscillatorNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;

  // Continuous tire screech / wind rush noise channel
  private noiseBuffer: AudioBuffer | null = null;
  private screechFilter: BiquadFilterNode | null = null;
  private screechGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;

  private active = false;

  public isMuted(): boolean {
    return this.muted;
  }

  public unlock() {
    if (!this.ctx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.42;
      this.masterGain.connect(this.ctx.destination);

      // Build reusable white noise buffer for tire screech, wind, and crash explosion
      const len = this.ctx.sampleRate * 2;
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = buf;

      this.setupContinuousVoices();
    }

    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  private setupContinuousVoices() {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer) return;

    // Classic multi-harmonic analog F1 VCO (sawtooth + triangle fifth)
    this.engineFilter = this.ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 340;
    this.engineFilter.Q.value = 3.2;

    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0.0;

    this.engineOsc1 = this.ctx.createOscillator();
    this.engineOsc1.type = 'sawtooth';
    this.engineOsc1.frequency.value = 55;

    this.engineOsc2 = this.ctx.createOscillator();
    this.engineOsc2.type = 'triangle';
    this.engineOsc2.frequency.value = 110;

    this.engineOsc1.connect(this.engineFilter);
    this.engineOsc2.connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.masterGain);

    this.engineOsc1.start();
    this.engineOsc2.start();

    // Tire screech voice (bandpass noise)
    const screechSrc = this.ctx.createBufferSource();
    screechSrc.buffer = this.noiseBuffer;
    screechSrc.loop = true;

    this.screechFilter = this.ctx.createBiquadFilter();
    this.screechFilter.type = 'bandpass';
    this.screechFilter.frequency.value = 1450;
    this.screechFilter.Q.value = 7.5;

    this.screechGain = this.ctx.createGain();
    this.screechGain.gain.value = 0.0;

    screechSrc.connect(this.screechFilter);
    this.screechFilter.connect(this.screechGain);
    this.screechGain.connect(this.masterGain);
    screechSrc.start();

    // High-speed wind rush voice
    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = this.noiseBuffer;
    windSrc.loop = true;

    this.windFilter = this.ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 580;
    this.windFilter.Q.value = 1.2;

    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0.0;

    windSrc.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.masterGain);
    windSrc.start();

    this.active = true;
  }

  public toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(
        this.muted ? 0 : 0.42,
        this.ctx.currentTime,
        0.04
      );
    }
    return this.muted;
  }

  public updateTelemetry(
    playing: boolean,
    rpm: number,
    speedKmh: number,
    gear: 'LO' | 'HI',
    skidAmount: number,
    curbRumble: number,
    crashing: boolean
  ) {
    if (!this.active || !this.ctx || !this.engineGain || !this.engineOsc1 || !this.engineOsc2 || !this.engineFilter) {
      return;
    }

    const now = this.ctx.currentTime;
    if (!playing || crashing) {
      this.engineGain.gain.setTargetAtTime(0, now, 0.08);
      this.screechGain?.gain.setTargetAtTime(0, now, 0.06);
      this.windGain?.gain.setTargetAtTime(0, now, 0.08);
      return;
    }

    // Authentic 1982 F1 pitch curve: HI gear runs slightly deeper bass growl then screams higher
    const baseHz = gear === 'LO' ? 58 + rpm * 138 : 68 + rpm * 172;
    const rumbleMod = curbRumble > 0.1 ? Math.sin(now * 58) * curbRumble * 12 : 0;

    this.engineOsc1.frequency.setTargetAtTime(baseHz + rumbleMod, now, 0.03);
    this.engineOsc2.frequency.setTargetAtTime((baseHz + rumbleMod) * 1.98, now, 0.03);
    this.engineFilter.frequency.setTargetAtTime(280 + rpm * 950 + curbRumble * 260, now, 0.04);
    this.engineGain.gain.setTargetAtTime(0.08 + rpm * 0.11 + curbRumble * 0.04, now, 0.05);

    // Screeching tires in sharp turns / oil slicks
    const screechTarget = skidAmount * 0.13 + curbRumble * 0.045;
    this.screechGain?.gain.setTargetAtTime(screechTarget, now, 0.04);
    this.screechFilter?.frequency.setTargetAtTime(
      1250 + skidAmount * 520 + (curbRumble > 0.1 ? -750 : 0),
      now,
      0.04
    );

    // Speed rush air roar above 160 km/h
    const windAmt = Math.max(0, (speedKmh - 150) / 210);
    this.windGain?.gain.setTargetAtTime(windAmt * windAmt * 0.11, now, 0.06);
    this.windFilter?.frequency.setTargetAtTime(420 + windAmt * 1100, now, 0.06);
  }

  private playTone(
    freq: number,
    duration: number,
    type: OscillatorType = 'square',
    volume = 0.2,
    delay = 0,
    slideTo?: number
  ) {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const t0 = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + duration);
    }
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(volume, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  /** Classic Pole Position countdown pip / PEEEEP! */
  public playCountdownBeep(isGo: boolean) {
    this.unlock();
    if (isGo) {
      this.playTone(880, 0.55, 'square', 0.24);
      this.playTone(1320, 0.55, 'triangle', 0.18);
    } else {
      this.playTone(440, 0.19, 'square', 0.2);
    }
  }

  /** Crisp LO/HI mechanical gear shift snap */
  public playGearShift(gear: 'LO' | 'HI') {
    this.unlock();
    this.playTone(gear === 'HI' ? 240 : 170, 0.065, 'triangle', 0.18, 0, gear === 'HI' ? 120 : 95);
  }

  /** High-speed rival car Doppler whoosh when passing */
  public playOvertake() {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filt = this.ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.setValueAtTime(1600, now);
    filt.frequency.exponentialRampToValueAtTime(320, now + 0.32);
    filt.Q.value = 3.5;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.22, now + 0.06);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);

    src.connect(filt);
    filt.connect(g);
    g.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.36);

    // Subtle arcade bonus ping
    this.playTone(1046, 0.09, 'square', 0.07, 0.02, 1318);
  }

  /** Authentic checkpoint / new lap chime */
  public playCheckpoint(isFinalLap: boolean) {
    this.unlock();
    const notes = isFinalLap ? [523, 659, 784, 1046, 1318] : [523, 659, 784, 1046];
    notes.forEach((f, i) => {
      this.playTone(f, 0.11, 'square', 0.15, i * 0.07);
    });
  }

  /** Layer-cake 1982 arcade crash explosion! */
  public playCrash() {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;

    // Deep sub punch
    this.playTone(135, 0.52, 'sawtooth', 0.32, 0, 28);

    // Filtered noise detonation roar
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filt = this.ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.setValueAtTime(2200, now);
    filt.frequency.exponentialRampToValueAtTime(110, now + 1.15);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.55, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 1.2);

    src.connect(filt);
    filt.connect(g);
    g.connect(this.masterGain);
    src.start(now);
    src.stop(now + 1.25);
  }

  /** Pole Position fanfare / Victory jingle */
  public playFanfare(grand: boolean) {
    this.unlock();
    const melody = grand
      ? [
          { f: 523, t: 0.0, d: 0.12 },
          { f: 659, t: 0.12, d: 0.12 },
          { f: 784, t: 0.24, d: 0.12 },
          { f: 1046, t: 0.36, d: 0.26 },
          { f: 784, t: 0.64, d: 0.12 },
          { f: 1046, t: 0.76, d: 0.48 },
        ]
      : [
          { f: 440, t: 0.0, d: 0.11 },
          { f: 554, t: 0.11, d: 0.11 },
          { f: 659, t: 0.22, d: 0.11 },
          { f: 880, t: 0.33, d: 0.34 },
        ];

    for (const n of melody) {
      this.playTone(n.f, n.d, 'square', 0.18, n.t);
      this.playTone(n.f * 0.5, n.d, 'triangle', 0.12, n.t);
    }
  }

  public playGameOver() {
    this.unlock();
    const notes = [392, 349, 311, 261];
    notes.forEach((f, i) => {
      this.playTone(f, 0.22, 'sawtooth', 0.14, i * 0.18, f * 0.92);
    });
  }

  public destroy() {
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.active = false;
  }
}
