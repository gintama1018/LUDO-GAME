import { useSettingsStore } from '../stores/useSettingsStore';

type SoundEffect = 'roll' | 'hop' | 'capture' | 'win' | 'alert';

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') {
    void audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(
  ctx: AudioContext,
  freq: number,
  durationSec: number,
  type: OscillatorType,
  gainPeak: number,
  startOffsetSec = 0,
): void {
  const now = ctx.currentTime + startOffsetSec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  gain.gain.setValueAtTime(0.001, now);
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.001, now + durationSec);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + durationSec + 0.02);
}

export function triggerFeedback(effect: SoundEffect): void {
  const { soundEnabled, vibrationEnabled } = useSettingsStore.getState();

  if (vibrationEnabled && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      if (effect === 'roll') navigator.vibrate(15);
      else if (effect === 'capture') navigator.vibrate(40);
      else if (effect === 'win') navigator.vibrate([50, 60, 90]);
      else if (effect === 'alert') navigator.vibrate(25);
    } catch {
      // Ignore vibration blocks on unsupported browsers.
    }
  }

  if (!soundEnabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    if (effect === 'roll') {
      playTone(ctx, 280, 0.06, 'triangle', 0.08, 0);
      playTone(ctx, 360, 0.06, 'triangle', 0.07, 0.05);
      playTone(ctx, 480, 0.08, 'sine', 0.08, 0.1);
    } else if (effect === 'hop') {
      playTone(ctx, 520, 0.06, 'sine', 0.06, 0);
    } else if (effect === 'capture') {
      playTone(ctx, 640, 0.09, 'sawtooth', 0.07, 0);
      playTone(ctx, 240, 0.16, 'triangle', 0.09, 0.07);
    } else if (effect === 'win') {
      playTone(ctx, 523.25, 0.14, 'triangle', 0.09, 0);
      playTone(ctx, 659.25, 0.14, 'triangle', 0.09, 0.11);
      playTone(ctx, 783.99, 0.18, 'triangle', 0.1, 0.22);
      playTone(ctx, 1046.5, 0.32, 'sine', 0.11, 0.34);
    } else if (effect === 'alert') {
      playTone(ctx, 400, 0.09, 'sine', 0.05, 0);
    }
  } catch {
    // Ignore AudioContext playback errors before user gesture.
  }
}
