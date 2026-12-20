import { createContext, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { soundService } from "../utils/soundService";

const SoundContext = createContext({
  soundEnabled: true, toggleSound: () => {},
  hapticsEnabled: false, toggleHaptics: () => {},
  reducedMotion: false, toggleReducedMotion: () => {},
});

export function SoundProvider({ children }: { children: ReactNode }) {
  const [soundEnabled, setSoundEnabled] = useState(() => localStorage.getItem("sound_enabled") !== "false");
  const [hapticsEnabled, setHapticsEnabled] = useState(() => localStorage.getItem("lugani_haptics") === "true");
  const [reducedMotion, setReducedMotion] = useState(() => localStorage.getItem("lugani_reduced_motion") === "true");

  useEffect(() => {
    localStorage.setItem("sound_enabled", String(soundEnabled));
    soundService.setEnabled(soundEnabled);
  }, [soundEnabled]);
  useEffect(() => {
    localStorage.setItem("lugani_haptics", String(hapticsEnabled));
    soundService.setHaptics(hapticsEnabled);
  }, [hapticsEnabled]);
  useEffect(() => {
    localStorage.setItem("lugani_reduced_motion", String(reducedMotion));
    document.documentElement.dataset.reducedMotion = String(reducedMotion);
  }, [reducedMotion]);

  return <SoundContext.Provider value={{
    soundEnabled, toggleSound: () => {
      soundService.setEnabled(!soundEnabled);
      setSoundEnabled(!soundEnabled);
      soundService.play("toggle");
    },
    hapticsEnabled, toggleHaptics: () => {
      soundService.setHaptics(!hapticsEnabled);
      setHapticsEnabled(!hapticsEnabled);
      soundService.play("toggle");
    },
    reducedMotion, toggleReducedMotion: () => {
      setReducedMotion(!reducedMotion);
      soundService.play("toggle");
    },
  }}>{children}</SoundContext.Provider>;
}

export const useSound = () => useContext(SoundContext);
