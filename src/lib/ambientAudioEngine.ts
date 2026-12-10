/**
 * 100% Offline Procedural Ambient Documentary Music & Micro-SFX Engine (Web Audio API, 0 KB MP3)
 * - Generates a warm, ultra-gentle cinematic documentary pad (soft harmonic sine/triangle chord
 *   filtered through a 620Hz warm lowpass filter).
 * - Normal gain: 0.07; automatically ducks smoothly to 0.04 whenever the teacher speaks;
 *   fades cleanly to 0 on Pause or Modal Close.
 * - Soft, crisp transition micro-SFX (~150ms filtered chime/whoosh) on step switches.
 */

class AmbientDocumentaryAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private padGain: GainNode | null = null;
  private filter: BiquadFilterNode | null = null;
  private oscs: OscillatorNode[] = [];
  private lfo: OscillatorNode | null = null;
  private running = false;
  private speakingDucked = false;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public start(isSpeakingNow = false): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.speakingDucked = isSpeakingNow;

    if (this.running && this.masterGain) {
      const target = isSpeakingNow ? 0.04 : 0.07;
      try {
        this.masterGain.gain.cancelScheduledValues(ctx.currentTime);
        this.masterGain.gain.setTargetAtTime(target, ctx.currentTime, 0.25);
      } catch {
        // non-fatal
      }
      return;
    }

    try {
      const master = ctx.createGain();
      master.gain.setValueAtTime(0.0001, ctx.currentTime);
      master.connect(ctx.destination);

      const lowpass = ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.setValueAtTime(580, ctx.currentTime);
      lowpass.Q.setValueAtTime(0.7, ctx.currentTime);
      lowpass.connect(master);

      const pad = ctx.createGain();
      pad.gain.setValueAtTime(0.32, ctx.currentTime);
      pad.connect(lowpass);

      // Gentle breathing LFO on filter cutoff for organic documentary warmth
      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(0.11, ctx.currentTime);
      lfoGain.gain.setValueAtTime(110, ctx.currentTime);
      lfo.connect(lfoGain);
      lfoGain.connect(lowpass.frequency);
      lfo.start();

      // Warm Cmaj9 ambient documentary chord (C3, G3, B3, D4) — super gentle & non-distracting
      const freqs: Array<{ hz: number; type: OscillatorType; detune: number; vol: number }> = [
        { hz: 130.81, type: 'sine', detune: -3, vol: 0.42 },
        { hz: 196.0, type: 'sine', detune: 2, vol: 0.28 },
        { hz: 246.94, type: 'triangle', detune: -2, vol: 0.14 },
        { hz: 293.66, type: 'sine', detune: 4, vol: 0.16 },
      ];

      const oscs: OscillatorNode[] = [];
      for (const spec of freqs) {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = spec.type;
        osc.frequency.setValueAtTime(spec.hz, ctx.currentTime);
        osc.detune.setValueAtTime(spec.detune, ctx.currentTime);
        g.gain.setValueAtTime(spec.vol, ctx.currentTime);
        osc.connect(g);
        g.connect(pad);
        osc.start();
        oscs.push(osc);
      }

      const target = isSpeakingNow ? 0.04 : 0.07;
      master.gain.setTargetAtTime(target, ctx.currentTime + 0.05, 0.55);

      this.masterGain = master;
      this.padGain = pad;
      this.filter = lowpass;
      this.oscs = oscs;
      this.lfo = lfo;
      this.running = true;
    } catch {
      // AudioContext blocked or unsupported — fail silently
    }
  }

  public setTeacherSpeaking(speaking: boolean): void {
    this.speakingDucked = speaking;
    if (!this.running || !this.ctx || !this.masterGain) return;
    try {
      const target = speaking ? 0.04 : 0.07;
      this.masterGain.gain.cancelScheduledValues(this.ctx.currentTime);
      this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.22);
    } catch {
      // non-fatal
    }
  }

  public pause(): void {
    if (!this.running || !this.ctx || !this.masterGain) return;
    try {
      this.masterGain.gain.cancelScheduledValues(this.ctx.currentTime);
      this.masterGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.14);
    } catch {
      // non-fatal
    }
  }

  public resume(): void {
    if (!this.running) {
      this.start(this.speakingDucked);
      return;
    }
    if (!this.ctx || !this.masterGain) return;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    try {
      const target = this.speakingDucked ? 0.04 : 0.07;
      this.masterGain.gain.cancelScheduledValues(this.ctx.currentTime);
      this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.22);
    } catch {
      // non-fatal
    }
  }

  public stop(): void {
    if (!this.running) return;
    const ctx = this.ctx;
    const master = this.masterGain;
    const oscs = this.oscs;
    const lfo = this.lfo;

    this.running = false;
    this.oscs = [];
    this.lfo = null;
    this.masterGain = null;
    this.padGain = null;
    this.filter = null;

    if (ctx && master) {
      try {
        master.gain.cancelScheduledValues(ctx.currentTime);
        master.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.08);
        window.setTimeout(() => {
          oscs.forEach((o) => {
            try {
              o.stop();
              o.disconnect();
            } catch {
              // ignore
            }
          });
          try {
            lfo?.stop();
            lfo?.disconnect();
            master.disconnect();
          } catch {
            // ignore
          }
        }, 280);
      } catch {
        // ignore
      }
    }
  }

  /**
   * Subtle crisp documentary step-transition pop/chime (~150ms, 0 KB).
   */
  public playStepTransitionSfx(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const filter = ctx.createBiquadFilter();

      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(1400, now);
      filter.frequency.exponentialRampToValueAtTime(520, now + 0.16);

      osc.type = 'sine';
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(780, now + 0.11);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.042, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now);
      osc.stop(now + 0.18);
    } catch {
      // non-fatal
    }
  }
}

export const ambientAudioEngine = new AmbientDocumentaryAudioEngine();
