import { createContext, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { soundService } from "../utils/soundService";

type Toggle = (options?: { quiet?: boolean }) => void;
const SoundContext = createContext<{
  soundEnabled: boolean; toggleSound: Toggle;
  hapticsEnabled: boolean; toggleHaptics: Toggle;
  reducedMotion: boolean; toggleReducedMotion: Toggle;
}>({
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
    soundEnabled, toggleSound: ({ quiet } = {}) => {
      soundService.setEnabled(!soundEnabled);
      setSoundEnabled(!soundEnabled);
      if (!quiet) soundService.play("toggle");
    },
    hapticsEnabled, toggleHaptics: ({ quiet } = {}) => {
      soundService.setHaptics(!hapticsEnabled);
      setHapticsEnabled(!hapticsEnabled);
      if (!quiet) soundService.play("toggle");
    },
    reducedMotion, toggleReducedMotion: ({ quiet } = {}) => {
      setReducedMotion(!reducedMotion);
      if (!quiet) soundService.play("toggle");
    },
  }}>{children}</SoundContext.Provider>;
}

export const useSound = () => useContext(SoundContext);
