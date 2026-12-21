export type FeedbackEvent = "tap" | "select" | "toggle" | "confirm" | "correct" | "incorrect" |
  "progress" | "lessonComplete" | "achievement" | "levelUp" | "streak" | "notification";

const feedback: Record<FeedbackEvent, { sound: string; haptic: number; strength: number }> = {
  tap: { sound: "click", haptic: 8, strength: 0 },
  select: { sound: "click", haptic: 10, strength: 0 },
  toggle: { sound: "click", haptic: 10, strength: 0 },
  confirm: { sound: "correct", haptic: 15, strength: 1 },
  correct: { sound: "correct", haptic: 15, strength: 1 },
  incorrect: { sound: "wrong", haptic: 18, strength: 1 },
  progress: { sound: "click", haptic: 10, strength: 0 },
  lessonComplete: { sound: "completion", haptic: 22, strength: 2 },
  achievement: { sound: "achievement", haptic: 26, strength: 2 },
  levelUp: { sound: "achievement", haptic: 26, strength: 2 },
  streak: { sound: "completion", haptic: 22, strength: 2 },
  notification: { sound: "wrong", haptic: 13, strength: 1 },
};

function preference(key: string, fallback: boolean) {
  try {
    const stored = globalThis.localStorage?.getItem(key);
    return stored == null ? fallback : stored === "true";
  } catch { return fallback; }
}

class SoundService {
  private audio?: HTMLAudioElement;
  private enabled = preference("sound_enabled", true);
  private haptics = preference("lugani_haptics", false);
  private readonly media = new Set<symbol>();
  private previous?: FeedbackEvent;
  private previousTime = -Infinity;

  setEnabled(enabled: boolean) {
    this.enabled = enabled;
    if (!enabled) this.stop();
  }

  setHaptics(enabled: boolean) {
    this.haptics = enabled;
    if (!enabled) this.vibrate(0);
  }

  stop() { this.audio?.pause(); }

  suspendForMedia() {
    const owner = Symbol();
    this.media.add(owner);
    this.stop();
    if (this.haptics) this.vibrate(0);
    return () => { this.media.delete(owner); };
  }

  private vibrate(length: number) {
    try { navigator.vibrate?.(length); } catch { /* Hardware support is optional. */ }
  }

  play(event: FeedbackEvent, { haptic = true } = {}) {
    if (!this.enabled && !this.haptics) return;
    if (this.media.size || window.speechSynthesis?.speaking || window.speechSynthesis?.pending) return;
    const now = performance.now();
    const next = feedback[event];
    const last = this.previous ? feedback[this.previous] : undefined;
    const elapsed = now - this.previousTime;
    if (last && ((elapsed < 90 && (event === this.previous || next.strength <= last.strength)) ||
      (elapsed < 480 && last.strength === 2 && next.strength === 2))) return;

    this.previousTime = now;
    this.previous = event;
    if (this.haptics && haptic) this.vibrate(next.haptic);
    if (!this.enabled) return;
    try {
      this.stop();
      const audio = this.audio ??= new Audio();
      const src = new URL(`/sounds/${next.sound}.wav`, window.location.href).href;
      if (audio.src !== src) audio.src = src;
      else audio.currentTime = 0;
      audio.volume = next.strength === 0 ? .26 : .48;
      void audio.play()?.catch(() => {});
    } catch { /* Audio may be unavailable in restricted browsers. */ }
  }

  playCorrect() { this.play("correct"); }
  playWrong() { this.play("incorrect"); }
  playClick() { this.play("tap"); }
}

export const soundService = new SoundService();
export const playFeedback = (event: FeedbackEvent) => soundService.play(event);
export const stopFeedback = () => soundService.stop();
export const suspendFeedback = () => soundService.suspendForMedia();
