import { Injectable, signal, inject, effect } from '@angular/core';
import { P2pService } from './p2p.service';

@Injectable({
  providedIn: 'root'
})
export class AudioService {
  private p2pService = inject(P2pService);
  private audioCtx: AudioContext | null = null;

  // Question-specific audio player state
  private currentAudioUrl: string | null = null;
  private audioStart = 0;
  private audioEnd = 10;
  private audioSpeed = 1.0;
  private audioPitch = 0;
  questionAudioPlaying = signal<boolean>(false);
  isPopoverOpen = signal<boolean>(false);
  isRebindingKey = signal<boolean>(false);

  // Web Audio Nodes for Altered Playback
  private decodedBuffer: AudioBuffer | null = null;
  private sourceNode: AudioBufferSourceNode | null = null;
  private jungleNode: any = null;
  private gainNode: GainNode | null = null;
  
  // Web Audio Nodes for Solution Playback (Unaltered)
  private solutionSourceNode: AudioBufferSourceNode | null = null;
  private solutionGainNode: GainNode | null = null;

  private playStartTime = 0;
  private elapsedOffset = 0; // Offset in seconds from audioStart
  private isCurrentlyPlaying = false;
  private isSolutionPlaying = false;
  private manualStop = false;

  private ttsAudio: HTMLAudioElement | null = null;

  // Local settings signals
  volume = signal<number>(0.5);
  muted = signal<boolean>(false);
  ttsEnabled = signal<boolean>(false);
  buzzerKey = signal<string>('Space');

  // Tracking state to avoid duplicate triggers
  private lastBuzzedId: string | null = null;
  private lastResultId: string | null = null;
  private lastPhase: string = 'LOBBY';
  private lastTimerSeconds: number | null = null;
  private lastQuestionBuzzedId: string | null = null;
  private lastAudioPlayingState = false;
  private hasFinishedPlaying = false;
  private lastTtsQuestionKey: string | null = null;
  private ttsGeneration = 0;

  constructor() {
    // Load settings from localStorage
    const savedVol = localStorage.getItem('jeopardy_audio_volume');
    const savedMute = localStorage.getItem('jeopardy_audio_muted');
    const savedTts = localStorage.getItem('jeopardy_audio_tts');
    const savedBuzzerKey = localStorage.getItem('jeopardy_hotkey_buzzer');

    if (savedVol !== null) {
      const parsed = parseFloat(savedVol);
      if (Number.isFinite(parsed)) {
        this.volume.set(Math.max(0, Math.min(1, parsed)));
      }
    }
    if (savedMute !== null) {
      this.muted.set(savedMute === 'true');
    }
    if (savedTts !== null) {
      this.ttsEnabled.set(savedTts === 'true');
    }
    if (savedBuzzerKey !== null) {
      this.buzzerKey.set(savedBuzzerKey);
    }

    // Persist volume settings changes
    effect(() => {
      localStorage.setItem('jeopardy_audio_volume', this.volume().toString());
    });
    effect(() => {
      localStorage.setItem('jeopardy_audio_muted', this.muted().toString());
    });
    effect(() => {
      localStorage.setItem('jeopardy_audio_tts', this.ttsEnabled().toString());
    });
    effect(() => {
      localStorage.setItem('jeopardy_hotkey_buzzer', this.buzzerKey());
    });

    // Reset lastTtsQuestionKey if TTS is toggled on to allow speaking current question
    effect(() => {
      if (this.ttsEnabled()) {
        this.lastTtsQuestionKey = null;
      }
    });

    // Update active question audio volume/mute settings
    effect(() => {
      const finalVolume = this.muted() ? 0 : Math.max(0, Math.min(1, this.volume()));
      if (this.gainNode) {
        this.gainNode.gain.setValueAtTime(finalVolume, this.getAudioContext().currentTime);
      }
      if (this.solutionGainNode) {
        this.solutionGainNode.gain.setValueAtTime(finalVolume, this.getAudioContext().currentTime);
      }
      if (this.ttsAudio) {
        this.ttsAudio.volume = finalVolume;
      }
    });

    // Auto-unlock AudioContext on first click, touch, or keypress (Safari / mobile / Firefox compatibility)
    const unlock = () => {
      try {
        if (this.audioCtx && this.audioCtx.state === 'suspended') {
          this.audioCtx.resume().catch(() => {});
        } else {
          this.getAudioContext();
        }
      } catch (e) {
        console.warn('AudioContext unlock failed:', e);
      }
      window.removeEventListener('click', unlock, { capture: true });
      window.removeEventListener('keydown', unlock, { capture: true });
      window.removeEventListener('touchstart', unlock, { capture: true });
    };
    window.addEventListener('click', unlock, { capture: true, passive: true });
    window.addEventListener('keydown', unlock, { capture: true, passive: true });
    window.addEventListener('touchstart', unlock, { capture: true, passive: true });

    // Reactive listener to trigger sounds based on game state changes
    effect(() => {
      const state = this.p2pService.gameState();
      const tts = this.ttsEnabled();
      const isMuted = this.muted();

      // Stop speaking if TTS is disabled or muted
      if (!tts || isMuted) {
        this.stopSpeaking();
      }

      if (!state) return;

      // 1. Buzzer Trigger
      if (state.buzzedPlayerId && state.buzzedPlayerId !== this.lastBuzzedId) {
        this.playBuzzer();
      }
      this.lastBuzzedId = state.buzzedPlayerId;

      // 2. Correct / Incorrect Result Trigger
      if (state.lastAnswerResult) {
        const resultKey = `${state.lastAnswerResult.playerName}-${state.lastAnswerResult.value}-${state.lastAnswerResult.correct}`;
        if (resultKey !== this.lastResultId) {
          if (state.lastAnswerResult.correct) {
            this.playCorrect();
          } else {
            this.playIncorrect();
          }
        }
        this.lastResultId = resultKey;
      } else {
        this.lastResultId = null;
      }

      // 3. Phase Transition Trigger
      if (state.phase !== this.lastPhase) {
        if (this.lastPhase === 'LOBBY' && state.phase === 'BOARD') {
          this.playGameStart();
        } else if (state.phase === 'SUMMARY') {
          this.playGameEnd();
        } else if (state.phase === 'QUESTION' || state.phase === 'BOARD') {
          this.playTransition();
        }
      }
      this.lastPhase = state.phase;

      // 4. Timer Countdown Tick Trigger
      if (state.timerSeconds !== null && state.timerSeconds !== this.lastTimerSeconds) {
        if (this.lastTimerSeconds !== null && state.timerSeconds < this.lastTimerSeconds && state.timerSeconds >= 0) {
          // Play a tick for every second during countdown, but make it higher pitch on final 3 seconds
          this.playTick(state.timerSeconds <= 3);
        }
      }
      this.lastTimerSeconds = state.timerSeconds;

      // 5. Custom Audio Question Playback
      const activeQ = state.activeQuestion;
      if (state.phase === 'QUESTION' && activeQ && activeQ.audio) {
        if (this.currentAudioUrl !== activeQ.audio) {
          this.setupQuestionAudio(activeQ.audio, activeQ.audioStart, activeQ.audioEnd, activeQ.audioSpeed, activeQ.audioPitch);
          this.lastQuestionBuzzedId = state.buzzedPlayerId;
          this.hasFinishedPlaying = false;
        }

        // Reset offset if the buzzed player changed (meaning someone new buzzed)
        if (state.buzzedPlayerId !== this.lastQuestionBuzzedId) {
          if (state.buzzedPlayerId !== null) {
            // Someone buzzed (or initial turn started) - reset offset to play from beginning!
            this.elapsedOffset = 0;
            this.hasFinishedPlaying = false;
          }
          this.lastQuestionBuzzedId = state.buzzedPlayerId;
        }

        // Reset finished flag if host manually toggled audioPlaying to true
        if (!!state.audioPlaying && !this.lastAudioPlayingState) {
          this.hasFinishedPlaying = false;
        }
        this.lastAudioPlayingState = !!state.audioPlaying;

        const showAnswer = state.showAnswer;

        try {
          if (showAnswer) {
            this.playSolutionAudio();
          } else if (!state.audioPlaying || this.hasFinishedPlaying) {
            this.pauseQuestionAudio();
          } else {
            this.playQuestionAudio();
          }
        } catch (e) {
          console.warn('Question audio state update failed:', e);
        }
      } else {
        this.stopQuestionAudio();
        this.lastQuestionBuzzedId = null;
        this.lastAudioPlayingState = false;
        this.hasFinishedPlaying = false;
      }

      // 6. Text-to-Speech (TTS) Question Playback
      const questionKey = activeQ ? `${activeQ.categoryIndex}-${activeQ.questionIndex}` : null;
      const shouldSpeak = tts && 
                          !isMuted && 
                          state.phase === 'QUESTION' && 
                          !state.showAnswer && 
                          state.buzzedPlayerId === null &&
                          activeQ &&
                          activeQ.text &&
                          activeQ.text.trim() !== '';

      if (shouldSpeak) {
        if (questionKey !== this.lastTtsQuestionKey) {
          this.speakQuestion(activeQ.text);
          this.lastTtsQuestionKey = questionKey;
        }
      } else {
        this.stopSpeaking();
        if (state.phase !== 'QUESTION') {
          this.lastTtsQuestionKey = null;
        }
      }
    });
  }

  /**
   * Speak a given text using Google Translate TTS (primary) or Web Speech API (fallback)
   */
  private speakQuestion(text: string) {
    this.stopSpeaking();
    
    if (!text || text.trim() === '') return;
    
    const generation = ++this.ttsGeneration;
    const finalVolume = this.muted() ? 0 : Math.max(0, Math.min(1, this.volume()));
    if (finalVolume <= 0) return;
    
    // Primary: Google Translate TTS via our backend proxy (bypasses all CORS/ORB/Referrer issues)
    try {
      const url = `/api/tts?text=${encodeURIComponent(text)}`;
      const audio = new Audio(url);
      
      let fallbackTriggered = false;
      const triggerFallback = (err: any) => {
        if (fallbackTriggered || this.ttsGeneration !== generation) return;
        fallbackTriggered = true;
        console.warn("Proxy Google Translate TTS failed, falling back to native SpeechSynthesis:", err);
        this.speakNativeFallback(text, finalVolume);
      };
      
      audio.onerror = (e) => {
        triggerFallback(e);
      };
      
      audio.volume = finalVolume;
      this.ttsAudio = audio;
      
      audio.play().catch(err => {
        triggerFallback(err);
      });
    } catch (e) {
      if (this.ttsGeneration !== generation) return;
      console.warn("Failed to initialize proxy TTS audio, trying native fallback:", e);
      this.speakNativeFallback(text, finalVolume);
    }
  }

  /**
   * Fallback: Speak text using the browser's native Web Speech API
   */
  private speakNativeFallback(text: string, volume: number) {
    if (!('speechSynthesis' in window)) return;
    
    try {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'de-DE';
      utterance.volume = Math.max(0, Math.min(1, volume));
      
      const voices = window.speechSynthesis.getVoices();
      const deVoice = voices.find(v => v.lang.startsWith('de') || v.lang.includes('DE'));
      if (deVoice) {
        utterance.voice = deVoice;
      }
      
      window.speechSynthesis.speak(utterance);
    } catch (e) {
      console.error("Native SpeechSynthesis fallback failed:", e);
    }
  }

  /**
   * Stop any active speech synthesis or audio playback
   */
  private stopSpeaking() {
    this.ttsGeneration++;
    if (this.ttsAudio) {
      this.ttsAudio.onerror = null;
      this.ttsAudio.pause();
      this.ttsAudio = null;
    }
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  /**
   * Play a test text-to-speech message to verify settings
   */
  testTts() {
    this.speakQuestion("Das Vorlese-Feature ist aktiv und bereit.");
  }

  /**
   * Translate internal keydown event code to human-readable German button text
   */
  getHumanReadableKey(code: string): string {
    if (!code) return 'Keine';
    if (code === 'Space') return 'Leertaste';
    if (code === 'Enter') return 'Enter';
    if (code === 'Escape') return 'Esc';
    if (code === 'Backspace') return 'Rücktaste';
    if (code.startsWith('Key')) return code.slice(3);
    if (code.startsWith('Digit')) return code.slice(5);
    return code;
  }

  /**
   * Lazy-initialize AudioContext to comply with browser gesture policies
   */
  private getAudioContext(): AudioContext {
    if (!this.audioCtx) {
      this.audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
    }
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume();
    }
    return this.audioCtx;
  }

  /**
   * Create gain node mapping to volume and mute preferences
   */
  private createVolumeNode(ctx: AudioContext, duration: number): GainNode {
    const gainNode = ctx.createGain();
    const finalVolume = this.muted() ? 0 : this.volume();
    gainNode.gain.setValueAtTime(finalVolume, ctx.currentTime);
    return gainNode;
  }

  /**
   * Sound effect 1: Buzzer Sound (Sawtooth wave with rapid decay)
   */
  playBuzzer() {
    try {
      const ctx = this.getAudioContext();
      const now = ctx.currentTime;
      
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const gainNode = this.createVolumeNode(ctx, 0.5);

      osc1.type = 'sawtooth';
      osc1.frequency.setValueAtTime(130, now);
      osc1.frequency.linearRampToValueAtTime(110, now + 0.5);

      osc2.type = 'sawtooth';
      osc2.frequency.setValueAtTime(133, now); // slightly detuned for physical buzzer vibration effect
      osc2.frequency.linearRampToValueAtTime(113, now + 0.5);

      gainNode.gain.setValueAtTime(this.muted() ? 0 : this.volume() * 0.35, now);
      gainNode.gain.exponentialRampToValueAtTime(0.001, now + 0.5);

      // Low-pass filter to make the buzzer sound punchy but not harsh
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(750, now);

      osc1.connect(filter);
      osc2.connect(filter);
      filter.connect(gainNode);
      gainNode.connect(ctx.destination);

      osc1.start(now);
      osc2.start(now);
      osc1.stop(now + 0.5);
      osc2.stop(now + 0.5);
    } catch (e) {
      console.warn('Failed to play buzzer sound:', e);
    }
  }

  /**
   * Sound effect 2: Correct answer chime (Ascending major chord chimes)
   */
  playCorrect() {
    try {
      const ctx = this.getAudioContext();
      const now = ctx.currentTime;
      const baseVol = this.muted() ? 0 : this.volume() * 0.25;

      const playNote = (freq: number, startOffset: number, duration: number) => {
        const osc = ctx.createOscillator();
        const gainNode = ctx.createGain();

        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + startOffset);

        gainNode.gain.setValueAtTime(0, now + startOffset);
        gainNode.gain.linearRampToValueAtTime(baseVol, now + startOffset + 0.05);
        gainNode.gain.exponentialRampToValueAtTime(0.001, now + startOffset + duration);

        osc.connect(gainNode);
        gainNode.connect(ctx.destination);

        osc.start(now + startOffset);
        osc.stop(now + startOffset + duration);
      };

      // C-E-G-C ascending major chord chimes
      playNote(523.25, 0.0, 0.45);      // C5
      playNote(659.25, 0.08, 0.45);     // E5
      playNote(783.99, 0.16, 0.45);     // G5
      playNote(1046.50, 0.24, 0.65);    // C6
    } catch (e) {
      console.warn('Failed to play correct chime:', e);
    }
  }

  /**
   * Sound effect 3: Incorrect answer buzzer (Dissonant descending tones)
   */
  playIncorrect() {
    try {
      const ctx = this.getAudioContext();
      const now = ctx.currentTime;
      const baseVol = this.muted() ? 0 : this.volume() * 0.3;

      const playTone = (freqStart: number, freqEnd: number, detune: number) => {
        const osc = ctx.createOscillator();
        const gainNode = ctx.createGain();

        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(freqStart + detune, now);
        osc.frequency.linearRampToValueAtTime(freqEnd + detune, now + 0.5);

        gainNode.gain.setValueAtTime(baseVol, now);
        gainNode.gain.exponentialRampToValueAtTime(0.001, now + 0.5);

        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(800, now);

        osc.connect(filter);
        filter.connect(gainNode);
        gainNode.connect(ctx.destination);

        osc.start(now);
        osc.stop(now + 0.5);
      };

      // Two detuned low tones played simultaneously for a retro game failure feel
      playTone(160, 110, 0);
      playTone(160, 110, 4); // Slightly detuned by 4Hz
    } catch (e) {
      console.warn('Failed to play incorrect sound:', e);
    }
  }

  /**
   * Sound effect 4: Countdown Tick (Short high-pitched sine click)
   */
  playTick(isFinalSeconds = false) {
    try {
      const ctx = this.getAudioContext();
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gainNode = this.createVolumeNode(ctx, 0.05);

      osc.type = 'sine';
      // Final 3 seconds have a higher pitch to sound warning/tense
      osc.frequency.setValueAtTime(isFinalSeconds ? 1200 : 800, now);

      gainNode.gain.setValueAtTime(this.muted() ? 0 : this.volume() * 0.1, now);
      gainNode.gain.exponentialRampToValueAtTime(0.001, now + 0.05);

      osc.connect(gainNode);
      gainNode.connect(ctx.destination);

      osc.start(now);
      osc.stop(now + 0.05);
    } catch (e) {
      console.warn('Failed to play tick sound:', e);
    }
  }

  /**
   * Sound effect 5: Phase Transition Sound (Whoosh/sweep synth effect)
   */
  playTransition() {
    try {
      const ctx = this.getAudioContext();
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gainNode = this.createVolumeNode(ctx, 0.4);

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(220, now); // A3
      osc.frequency.exponentialRampToValueAtTime(523.25, now + 0.4); // C5 sweep

      gainNode.gain.setValueAtTime(0, now);
      gainNode.gain.linearRampToValueAtTime(this.muted() ? 0 : this.volume() * 0.2, now + 0.08);
      gainNode.gain.exponentialRampToValueAtTime(0.001, now + 0.4);

      osc.connect(gainNode);
      gainNode.connect(ctx.destination);

      osc.start(now);
      osc.stop(now + 0.4);
    } catch (e) {
      console.warn('Failed to play transition sound:', e);
    }
  }

  /**
   * Question audio playback helper methods
   */
  private async decodeBase64Audio(base64: string): Promise<AudioBuffer> {
    const ctx = this.getAudioContext();
    const parts = base64.split(',');
    const base64Data = parts.length > 1 ? parts[1] : parts[0];
    if (!base64Data) {
      throw new Error('Invalid base64 audio payload');
    }
    const binaryStr = window.atob(base64Data);
    const len = binaryStr.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryStr.charCodeAt(i);
    }
    return await ctx.decodeAudioData(bytes.buffer);
  }

  async setupQuestionAudio(base64Url: string, start?: number, end?: number, speed?: number, pitch?: number) {
    this.stopQuestionAudio();
    this.currentAudioUrl = base64Url;
    this.audioStart = start !== undefined && Number.isFinite(start) ? Math.max(0, start) : 0;
    this.audioEnd = end !== undefined && Number.isFinite(end) ? Math.max(this.audioStart, end) : this.audioStart + 10;
    this.audioSpeed = speed !== undefined && Number.isFinite(speed) && speed > 0 ? Math.max(0.5, Math.min(2.0, speed)) : 1.0;
    this.audioPitch = pitch !== undefined && Number.isFinite(pitch) ? Math.max(-12, Math.min(12, pitch)) : 0;

    try {
      const buffer = await this.decodeBase64Audio(base64Url);
      if (this.currentAudioUrl === base64Url) {
        this.decodedBuffer = buffer;

        // Auto-start playback if game is still in the correct phase and audioPlaying is true
        const state = this.p2pService.gameState();
        if (state && state.phase === 'QUESTION' && state.activeQuestion?.audio === base64Url) {
          const showAnswer = state.showAnswer;

          if (showAnswer) {
            this.playSolutionAudio();
          } else if (!state.audioPlaying || this.hasFinishedPlaying) {
            this.pauseQuestionAudio();
          } else {
            this.playQuestionAudio();
          }
        }
      }
    } catch (e) {
      console.warn('Failed to decode question audio buffer:', e);
    }
  }

  playQuestionAudio() {
    if (!this.decodedBuffer) return;
    if (this.isCurrentlyPlaying || this.isSolutionPlaying) return;

    const durationLimit = Math.max(0, Math.min(this.audioEnd, this.decodedBuffer.duration) - this.audioStart);
    if (durationLimit <= 0.05) {
      this.questionAudioPlaying.set(false);
      this.hasFinishedPlaying = true;
      return;
    }

    if (this.elapsedOffset >= durationLimit - 0.02) {
      this.elapsedOffset = 0;
    }

    const remainingBufferDuration = Math.max(0.05, durationLimit - this.elapsedOffset);
    const safeSpeed = Math.max(0.5, Math.min(2.0, this.audioSpeed || 1.0));
    const realTimeDuration = remainingBufferDuration / safeSpeed;

    this.isCurrentlyPlaying = true;
    this.questionAudioPlaying.set(true);
    this.manualStop = false;

    const ctx = this.getAudioContext();
    this.playStartTime = ctx.currentTime;

    // 1. Source Node
    this.sourceNode = ctx.createBufferSource();
    this.sourceNode.buffer = this.decodedBuffer;
    this.sourceNode.playbackRate.value = safeSpeed;

    // 2. Volume Gain Node
    this.gainNode = ctx.createGain();
    const finalVolume = this.muted() ? 0 : Math.max(0, Math.min(1, this.volume()));
    this.gainNode.gain.setValueAtTime(finalVolume, ctx.currentTime);

    // 3. Pitch Shifter Node (Jungle)
    this.jungleNode = new Jungle(ctx);
    
    // Connect nodes: source -> jungle -> gain -> destination
    this.sourceNode.connect(this.jungleNode.input);
    this.jungleNode.output.connect(this.gainNode);
    this.gainNode.connect(ctx.destination);

    // Apply Pitch shift compensation for playbackRate
    const speedPitchShift = 12 * Math.log2(safeSpeed);
    const targetTranspose = this.audioPitch - speedPitchShift;
    this.jungleNode.setPitchTranspose(targetTranspose);

    // Start playback (3rd parameter is real-time seconds in Web Audio API)
    const startPositionInFile = this.audioStart + this.elapsedOffset;
    this.sourceNode.start(0, startPositionInFile, realTimeDuration);

    this.sourceNode.onended = () => {
      if (!this.manualStop) {
        this.questionAudioPlaying.set(false);
        this.isCurrentlyPlaying = false;
        this.elapsedOffset = 0;
        this.hasFinishedPlaying = true;
      }
    };
  }

  pauseQuestionAudio() {
    if (!this.isCurrentlyPlaying) return;
    this.manualStop = true;

    const ctx = this.getAudioContext();
    const playedSeconds = (ctx.currentTime - this.playStartTime) * this.audioSpeed;
    this.elapsedOffset += playedSeconds;

    this.stopQuestionAudioPlayback();
  }

  playSolutionAudio() {
    if (!this.decodedBuffer) return;
    if (this.isSolutionPlaying) return;

    this.stopQuestionAudioPlayback();
    this.stopSolutionAudioPlayback();

    this.isSolutionPlaying = true;
    this.questionAudioPlaying.set(true);

    const ctx = this.getAudioContext();
    this.solutionSourceNode = ctx.createBufferSource();
    this.solutionSourceNode.buffer = this.decodedBuffer;
    this.solutionSourceNode.playbackRate.value = 1.0; // Unmodified speed

    this.solutionGainNode = ctx.createGain();
    const finalVolume = this.muted() ? 0 : this.volume();
    this.solutionGainNode.gain.setValueAtTime(finalVolume, ctx.currentTime);

    // Bypasses pitch shifter to play original unmodified sound
    this.solutionSourceNode.connect(this.solutionGainNode);
    this.solutionGainNode.connect(ctx.destination);

    const playDuration = this.audioEnd - this.audioStart;
    this.solutionSourceNode.start(0, this.audioStart, playDuration);

    this.solutionSourceNode.onended = () => {
      this.questionAudioPlaying.set(false);
      this.isSolutionPlaying = false;
    };
  }

  stopQuestionAudio() {
    this.stopQuestionAudioPlayback();
    this.stopSolutionAudioPlayback();
    this.currentAudioUrl = null;
    this.decodedBuffer = null;
    this.elapsedOffset = 0;
    this.questionAudioPlaying.set(false);
  }

  private stopQuestionAudioPlayback() {
    this.manualStop = true;
    if (this.sourceNode) {
      try {
        this.sourceNode.onended = null;
        this.sourceNode.stop();
      } catch (e) {}
      this.sourceNode = null;
    }
    if (this.jungleNode) {
      this.jungleNode.disconnect();
      this.jungleNode = null;
    }
    this.gainNode = null;
    this.isCurrentlyPlaying = false;
    this.questionAudioPlaying.set(false);
  }

  private stopSolutionAudioPlayback() {
    if (this.solutionSourceNode) {
      try {
        this.solutionSourceNode.onended = null;
        this.solutionSourceNode.stop();
      } catch (e) {}
      this.solutionSourceNode = null;
    }
    this.solutionGainNode = null;
    this.isSolutionPlaying = false;
  }

  // Preview properties
  private previewSourceNode: AudioBufferSourceNode | null = null;
  private previewJungleNode: any = null;
  private previewGainNode: GainNode | null = null;
  private isPreviewPlaying = false;

  async playPreview(base64Url: string, start: number, end: number, speed: number, pitch: number, onEndedCallback: () => void) {
    this.stopPreview();
    this.isPreviewPlaying = true;

    try {
      const buffer = await this.decodeBase64Audio(base64Url);
      if (!this.isPreviewPlaying) return; // stopped while decoding

      const safeSpeed = Math.max(0.5, Math.min(2.0, speed || 1.0));
      const safeStart = Math.max(0, start);
      const bufferDuration = Math.max(0.05, Math.min(end, buffer.duration) - safeStart);
      const realTimeDuration = bufferDuration / safeSpeed;

      const ctx = this.getAudioContext();
      this.previewSourceNode = ctx.createBufferSource();
      this.previewSourceNode.buffer = buffer;
      this.previewSourceNode.playbackRate.value = safeSpeed;

      this.previewGainNode = ctx.createGain();
      this.previewGainNode.gain.setValueAtTime(0.5, ctx.currentTime); // default preview volume

      this.previewJungleNode = new Jungle(ctx);

      this.previewSourceNode.connect(this.previewJungleNode.input);
      this.previewJungleNode.output.connect(this.previewGainNode);
      this.previewGainNode.connect(ctx.destination);

      const speedPitchShift = 12 * Math.log2(safeSpeed);
      const targetTranspose = pitch - speedPitchShift;
      this.previewJungleNode.setPitchTranspose(targetTranspose);

      this.previewSourceNode.start(0, safeStart, realTimeDuration);

      this.previewSourceNode.onended = () => {
        this.isPreviewPlaying = false;
        onEndedCallback();
      };
    } catch (e) {
      console.warn('Preview playback failed:', e);
      this.isPreviewPlaying = false;
      onEndedCallback();
    }
  }

  stopPreview() {
    this.isPreviewPlaying = false;
    if (this.previewSourceNode) {
      try {
        this.previewSourceNode.onended = null;
        this.previewSourceNode.stop();
        this.previewSourceNode.disconnect();
      } catch (e) {}
      this.previewSourceNode = null;
    }
    if (this.previewJungleNode) {
      this.previewJungleNode.disconnect();
      this.previewJungleNode = null;
    }
    if (this.previewGainNode) {
      try { this.previewGainNode.disconnect(); } catch (e) {}
      this.previewGainNode = null;
    }
  }

  /**
   * Sound effect 6: Game Start Fanfare (Triumphant ascending arpeggio with retro synth warmth)
   */
  playGameStart() {
    try {
      const baseVol = this.muted() ? 0 : this.volume() * 0.22;
      if (baseVol <= 0.001) return;

      const ctx = this.getAudioContext();
      const now = ctx.currentTime;

      const notes = [
        { freq: 196.00, time: 0.0, dur: 0.22 },   // G3
        { freq: 261.63, time: 0.08, dur: 0.22 },  // C4
        { freq: 329.63, time: 0.16, dur: 0.22 },  // E4
        { freq: 392.00, time: 0.24, dur: 0.22 },  // G4
        { freq: 523.25, time: 0.32, dur: 0.9 }    // C5 (final soft root tone)
      ];

      const harmonies = [
        { freq: 261.63, time: 0.32, dur: 0.9 },   // C4
        { freq: 329.63, time: 0.32, dur: 0.9 },   // E4
        { freq: 392.00, time: 0.32, dur: 0.9 }    // G4
      ];

      const playFanfareNote = (freq: number, startOffset: number, duration: number, isFinal = false) => {
        const osc = ctx.createOscillator();
        const gainNode = ctx.createGain();
        const peakVol = Math.max(0.002, baseVol * (isFinal ? 0.75 : 1.0));
        const attackEnd = Math.min(0.04, duration * 0.25);
        const holdEnd = Math.max(attackEnd + 0.02, duration - 0.12);

        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + startOffset);

        gainNode.gain.setValueAtTime(0.0001, now + startOffset);
        gainNode.gain.linearRampToValueAtTime(peakVol, now + startOffset + attackEnd);
        gainNode.gain.setValueAtTime(peakVol, now + startOffset + holdEnd);
        gainNode.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);

        osc.connect(gainNode);
        gainNode.connect(ctx.destination);

        osc.start(now + startOffset);
        osc.stop(now + startOffset + duration + 0.02);
      };

      notes.forEach((n, idx) => {
        playFanfareNote(n.freq, n.time, n.dur, idx === notes.length - 1);
      });

      harmonies.forEach((h) => {
        playFanfareNote(h.freq, h.time, h.dur, true);
      });
    } catch (e) {
      console.warn('Failed to play game start fanfare:', e);
    }
  }

  /**
   * Sound effect 7: Game End Victory Fanfare (Celebratory chord progression with retro wave warmth)
   */
  playGameEnd() {
    try {
      const baseVol = this.muted() ? 0 : this.volume() * 0.18;
      if (baseVol <= 0.001) return;

      const ctx = this.getAudioContext();
      const now = ctx.currentTime;

      const playChord = (freqs: number[], timeOffset: number, duration: number) => {
        freqs.forEach((freq) => {
          const osc = ctx.createOscillator();
          const gainNode = ctx.createGain();

          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, now + timeOffset);

          gainNode.gain.setValueAtTime(0.0001, now + timeOffset);
          gainNode.gain.linearRampToValueAtTime(baseVol, now + timeOffset + 0.05);
          gainNode.gain.exponentialRampToValueAtTime(0.0001, now + timeOffset + duration);

          osc.connect(gainNode);
          gainNode.connect(ctx.destination);

          osc.start(now + timeOffset);
          osc.stop(now + timeOffset + duration + 0.02);
        });
      };

      // Celebratory chord cadence:
      // 1. C4 Major: C4 (261.63), E4 (329.63), G4 (392.00), C5 (523.25)
      playChord([261.63, 329.63, 392.00, 523.25], 0.0, 0.45);

      // 2. F4 Major: F4 (349.23), A4 (440.00), C5 (523.25), F5 (698.46)
      playChord([349.23, 440.00, 523.25, 698.46], 0.35, 0.45);

      // 3. G4 Major: G4 (392.00), B4 (493.88), D5 (587.33), G5 (783.99)
      playChord([392.00, 493.88, 587.33, 783.99], 0.7, 0.45);

      // 4. C5 Major (Resolving and sustained): C4 (261.63), G4 (392.00), C5 (523.25), E5 (659.25), G5 (783.99)
      playChord([261.63, 392.00, 523.25, 659.25, 783.99], 1.05, 1.6);

    } catch (e) {
      console.warn('Failed to play game end fanfare:', e);
    }
  }

  /**
   * Auction Sound 1: Crisp ascending coin/bid chime when a new bid is placed
   */
  playBidSound() {
    try {
      const baseVol = this.muted() ? 0 : this.volume() * 0.22;
      if (baseVol <= 0.001) return;

      const ctx = this.getAudioContext();
      const now = ctx.currentTime;

      const notes = [
        { freq: 783.99, offset: 0.0, dur: 0.09 }, // G5
        { freq: 1046.50, offset: 0.06, dur: 0.14 } // C6
      ];

      for (const n of notes) {
        const osc = ctx.createOscillator();
        const gainNode = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(n.freq, now + n.offset);

        gainNode.gain.setValueAtTime(0.0001, now + n.offset);
        gainNode.gain.linearRampToValueAtTime(baseVol, now + n.offset + 0.01);
        gainNode.gain.exponentialRampToValueAtTime(0.0001, now + n.offset + n.dur);

        osc.connect(gainNode);
        gainNode.connect(ctx.destination);
        osc.start(now + n.offset);
        osc.stop(now + n.offset + n.dur + 0.01);
      }
    } catch (e) {
      console.warn('Failed to play bid sound:', e);
    }
  }

  /**
   * Auction Sound 2: Dramatic ascending auctioneer call ("Zum Ersten!", "Zum Zweiten!", "Zum Dritten!")
   */
  playCountdownCallSound(stage: 1 | 2 | 3) {
    try {
      const baseVol = this.muted() ? 0 : this.volume() * 0.26;
      if (baseVol <= 0.001) return;

      const ctx = this.getAudioContext();
      const now = ctx.currentTime;

      const freqsByStage: Record<1 | 2 | 3, number[]> = {
        1: [440.00],           // A4 - "Zum Ersten!"
        2: [554.37],           // C#5 - "Zum Zweiten!"
        3: [659.25, 880.00]    // E5 -> A5 double-ring - "Zum Dritten!"
      };
      const notes = freqsByStage[stage] || [440.00];

      notes.forEach((freq, idx) => {
        const offset = idx * 0.09;
        const dur = stage === 3 && idx === 1 ? 0.34 : 0.22;
        const osc = ctx.createOscillator();
        const gainNode = ctx.createGain();

        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + offset);

        gainNode.gain.setValueAtTime(0.0001, now + offset);
        gainNode.gain.linearRampToValueAtTime(baseVol, now + offset + 0.015);
        gainNode.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur);

        osc.connect(gainNode);
        gainNode.connect(ctx.destination);
        osc.start(now + offset);
        osc.stop(now + offset + dur + 0.02);
      });
    } catch (e) {
      console.warn('Failed to play countdown call sound:', e);
    }
  }

  /**
   * Auction Sound 3: Wooden gavel double-knock ("Zuschlag!")
   */
  playGavelSound() {
    try {
      const baseVol = this.muted() ? 0 : this.volume() * 0.38;
      if (baseVol <= 0.001) return;

      const ctx = this.getAudioContext();
      const now = ctx.currentTime;

      const playKnock = (offset: number, startFreq: number, endFreq: number) => {
        const osc = ctx.createOscillator();
        const gainNode = ctx.createGain();
        const filter = ctx.createBiquadFilter();

        osc.type = 'triangle';
        osc.frequency.setValueAtTime(startFreq, now + offset);
        osc.frequency.exponentialRampToValueAtTime(endFreq, now + offset + 0.08);

        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(900, now + offset);

        gainNode.gain.setValueAtTime(baseVol, now + offset);
        gainNode.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.12);

        osc.connect(filter);
        filter.connect(gainNode);
        gainNode.connect(ctx.destination);

        osc.start(now + offset);
        osc.stop(now + offset + 0.13);
      };

      // Double wooden gavel strike
      playKnock(0.0, 210, 62);
      playKnock(0.13, 240, 68);
    } catch (e) {
      console.warn('Failed to play gavel sound:', e);
    }
  }

  /**
   * Auction Sound 4: Profit vs. loss reveal stinger at AUCTION_REVEAL
   */
  playProfitRevealSound(isProfit: boolean) {
    try {
      const baseVol = this.muted() ? 0 : this.volume() * 0.24;
      if (baseVol <= 0.001) return;

      const ctx = this.getAudioContext();
      const now = ctx.currentTime;

      if (isProfit) {
        const notes = [
          { freq: 523.25, offset: 0.0, dur: 0.22 },  // C5
          { freq: 659.25, offset: 0.07, dur: 0.22 }, // E5
          { freq: 783.99, offset: 0.14, dur: 0.25 }, // G5
          { freq: 1046.50, offset: 0.21, dur: 0.48 } // C6
        ];
        for (const n of notes) {
          const osc = ctx.createOscillator();
          const gainNode = ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(n.freq, now + n.offset);

          gainNode.gain.setValueAtTime(0.0001, now + n.offset);
          gainNode.gain.linearRampToValueAtTime(baseVol, now + n.offset + 0.02);
          gainNode.gain.exponentialRampToValueAtTime(0.0001, now + n.offset + n.dur);

          osc.connect(gainNode);
          gainNode.connect(ctx.destination);
          osc.start(now + n.offset);
          osc.stop(now + n.offset + n.dur + 0.02);
        }
      } else {
        const notes = [
          { freq: 329.63, offset: 0.0, dur: 0.22 },  // E4
          { freq: 277.18, offset: 0.16, dur: 0.38 }  // C#4 descending minor feel
        ];
        for (const n of notes) {
          const osc = ctx.createOscillator();
          const gainNode = ctx.createGain();
          const filter = ctx.createBiquadFilter();

          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(n.freq, now + n.offset);
          osc.frequency.linearRampToValueAtTime(n.freq * 0.9, now + n.offset + n.dur);

          filter.type = 'lowpass';
          filter.frequency.setValueAtTime(750, now + n.offset);

          gainNode.gain.setValueAtTime(baseVol * 0.85, now + n.offset);
          gainNode.gain.exponentialRampToValueAtTime(0.0001, now + n.offset + n.dur);

          osc.connect(filter);
          filter.connect(gainNode);
          gainNode.connect(ctx.destination);
          osc.start(now + n.offset);
          osc.stop(now + n.offset + n.dur + 0.02);
        }
      }
    } catch (e) {
      console.warn('Failed to play profit reveal sound:', e);
    }
  }
}

/**
 * Jungle.js pitch shifter helper utilities and classes (Web Audio delay line synthesis)
 */
function createFadeBuffer(context: AudioContext, activeTime: number, fadeTime: number): AudioBuffer {
  const length1 = Math.max(1, Math.round(activeTime * context.sampleRate));
  const length2 = Math.max(0, Math.round((activeTime - 2 * fadeTime) * context.sampleRate));
  const length = Math.max(1, length1 + length2);
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const p = buffer.getChannelData(0);
  const fadeLength = Math.max(1, Math.round(fadeTime * context.sampleRate));
  const fadeIndex1 = fadeLength;
  const fadeIndex2 = length1 - fadeLength;

  for (let i = 0; i < length1; ++i) {
    let value;
    if (i < fadeIndex1) {
      value = Math.sqrt(i / fadeLength);
    } else if (i >= fadeIndex2) {
      value = Math.sqrt(Math.max(0, 1 - (i - fadeIndex2) / fadeLength));
    } else {
      value = 1;
    }
    p[i] = value;
  }

  for (let i = length1; i < length; ++i) {
    p[i] = 0;
  }

  return buffer;
}

function createDelayTimeBuffer(context: AudioContext, activeTime: number, fadeTime: number, shiftUp: boolean): AudioBuffer {
  const length1 = Math.max(1, Math.round(activeTime * context.sampleRate));
  const length2 = Math.max(0, Math.round((activeTime - 2 * fadeTime) * context.sampleRate));
  const length = Math.max(1, length1 + length2);
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const p = buffer.getChannelData(0);

  for (let i = 0; i < length1; ++i) {
    if (shiftUp) {
      p[i] = (length1 - i) / length;
    } else {
      p[i] = i / length1;
    }
  }

  for (let i = length1; i < length; ++i) {
    p[i] = 0;
  }

  return buffer;
}

const delayTimeConst = 0.100;
const fadeTimeConst = 0.050;
const bufferTimeConst = 0.100;

class Jungle {
  context: AudioContext;
  input: GainNode;
  output: GainNode;
  shiftDownBuffer: AudioBuffer;
  shiftUpBuffer: AudioBuffer;
  mod1: AudioBufferSourceNode;
  mod2: AudioBufferSourceNode;
  mod3: AudioBufferSourceNode;
  mod4: AudioBufferSourceNode;
  mod1Gain: GainNode;
  mod2Gain: GainNode;
  mod3Gain: GainNode;
  mod4Gain: GainNode;
  modGain1: GainNode;
  modGain2: GainNode;
  delay1: DelayNode;
  delay2: DelayNode;
  fade1: AudioBufferSourceNode;
  fade2: AudioBufferSourceNode;
  mix1: GainNode;
  mix2: GainNode;

  constructor(context: AudioContext) {
    this.context = context;
    this.input = context.createGain();
    this.output = context.createGain();

    this.mod1 = context.createBufferSource();
    this.mod2 = context.createBufferSource();
    this.mod3 = context.createBufferSource();
    this.mod4 = context.createBufferSource();
    this.shiftDownBuffer = createDelayTimeBuffer(context, bufferTimeConst, fadeTimeConst, false);
    this.shiftUpBuffer = createDelayTimeBuffer(context, bufferTimeConst, fadeTimeConst, true);
    this.mod1.buffer = this.shiftDownBuffer;
    this.mod2.buffer = this.shiftDownBuffer;
    this.mod3.buffer = this.shiftUpBuffer;
    this.mod4.buffer = this.shiftUpBuffer;
    this.mod1.loop = true;
    this.mod2.loop = true;
    this.mod3.loop = true;
    this.mod4.loop = true;

    this.mod1Gain = context.createGain();
    this.mod2Gain = context.createGain();
    this.mod3Gain = context.createGain();
    this.mod3Gain.gain.value = 0;
    this.mod4Gain = context.createGain();
    this.mod4Gain.gain.value = 0;

    this.mod1.connect(this.mod1Gain);
    this.mod2.connect(this.mod2Gain);
    this.mod3.connect(this.mod3Gain);
    this.mod4.connect(this.mod4Gain);

    this.modGain1 = context.createGain();
    this.modGain2 = context.createGain();

    this.delay1 = context.createDelay();
    this.delay2 = context.createDelay();
    this.mod1Gain.connect(this.modGain1);
    this.mod2Gain.connect(this.modGain2);
    this.mod3Gain.connect(this.modGain1);
    this.mod4Gain.connect(this.modGain2);
    this.modGain1.connect(this.delay1.delayTime);
    this.modGain2.connect(this.delay2.delayTime);

    this.fade1 = context.createBufferSource();
    this.fade2 = context.createBufferSource();
    const fadeBuffer = createFadeBuffer(context, bufferTimeConst, fadeTimeConst);
    this.fade1.buffer = fadeBuffer;
    this.fade2.buffer = fadeBuffer;
    this.fade1.loop = true;
    this.fade2.loop = true;

    this.mix1 = context.createGain();
    this.mix2 = context.createGain();
    this.mix1.gain.value = 0;
    this.mix2.gain.value = 0;

    this.fade1.connect(this.mix1.gain);
    this.fade2.connect(this.mix2.gain);

    this.input.connect(this.delay1);
    this.input.connect(this.delay2);
    this.delay1.connect(this.mix1);
    this.delay2.connect(this.mix2);
    this.mix1.connect(this.output);
    this.mix2.connect(this.output);

    const t = context.currentTime + 0.050;
    const t2 = t + bufferTimeConst - fadeTimeConst;
    this.mod1.start(t);
    this.mod2.start(t2);
    this.mod3.start(t);
    this.mod4.start(t2);
    this.fade1.start(t);
    this.fade2.start(t2);

    this.setDelay(delayTimeConst);
  }

  setDelay(delayTime: number) {
    this.modGain1.gain.setTargetAtTime(0.5 * delayTime, this.context.currentTime, 0.010);
    this.modGain2.gain.setTargetAtTime(0.5 * delayTime, this.context.currentTime, 0.010);
  }

  setPitchOffset(mult: number) {
    if (mult > 0) {
      this.mod1Gain.gain.value = 0;
      this.mod2Gain.gain.value = 0;
      this.mod3Gain.gain.value = 1;
      this.mod4Gain.gain.value = 1;
    } else {
      this.mod1Gain.gain.value = 1;
      this.mod2Gain.gain.value = 1;
      this.mod3Gain.gain.value = 0;
      this.mod4Gain.gain.value = 0;
    }
    this.setDelay(delayTimeConst * Math.abs(mult));
  }

  mapPitchFromSemitone(semitones: number): number {
    return semitones / 12;
  }

  setPitchTranspose(semitones: number) {
    const pitchOffset = this.mapPitchFromSemitone(semitones);
    this.setPitchOffset(pitchOffset);
  }

  disconnect() {
    try { this.mod1.stop(); } catch (e) {}
    try { this.mod2.stop(); } catch (e) {}
    try { this.mod3.stop(); } catch (e) {}
    try { this.mod4.stop(); } catch (e) {}
    try { this.fade1.stop(); } catch (e) {}
    try { this.fade2.stop(); } catch (e) {}

    try { this.input.disconnect(); } catch (e) {}
    try { this.output.disconnect(); } catch (e) {}
  }

}
