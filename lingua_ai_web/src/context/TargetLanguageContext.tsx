import { dataTimeline } from '../utils/dataTimeline';
import { targetLanguageName, tryTargetLanguageCode } from '../utils/targetLanguage';
import React, { createContext, useContext, useState, useEffect, useEffectEvent, useRef } from 'react';
import { hasNewAccountLanguage, takeNewAccountLanguage } from '../components/welcome/entry';
import type { TargetLanguage } from '../types/language';
import { useAuth } from './AuthContext';
import { updateProfile } from '../api/authApi';
import { getUserProgressKey } from '../utils/userKey';
import { useSessionGuard } from '../utils/useSessionGuard';

interface TargetLanguageContextType {
  targetLanguage: TargetLanguage;
  setTargetLanguage: (lang: TargetLanguage) => void;
}

const TargetLanguageContext = createContext<TargetLanguageContextType | undefined>(undefined);

export const TargetLanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, token, isGuest, updateUser } = useAuth();
  const captureSession = useSessionGuard(getUserProgressKey(user, isGuest, token));
  const languageRequest = useRef(0);

  const [targetLanguage, setTargetLanguageState] = useState<TargetLanguage>(() => {
    const saved = localStorage.getItem('linguaai_target_language');
    if (saved == null) return 'English'; // Explicit first-use default only.
    return targetLanguageName(saved);
  });

  // Sync state if backend user's targetLanguage changes (e.g. at login/startup)
  useEffect(() => {
    // A just-registered account adopts the device choice below instead.
    if (user && hasNewAccountLanguage(user.id)) return;
    if (user && !isGuest && user.targetLanguage && user.targetLanguage !== targetLanguage) {
      if (!tryTargetLanguageCode(user.targetLanguage)) {
        console.error('Unsupported profile target language');
        return;
      }
      setTargetLanguageState(targetLanguageName(user.targetLanguage));
      localStorage.setItem('linguaai_target_language', targetLanguageName(user.targetLanguage));
    }
  }, [user, isGuest]);

  const setTargetLanguage = async (lang: TargetLanguage) => {
    const isCurrent = captureSession();
    const request = ++languageRequest.current;
    if (!isCurrent()) return;
    let operation: Readonly<{ dataTimelineId: string }> | undefined;
    try { if (user && !isGuest && token) operation = dataTimeline.capture(); }
    catch { console.error('Profile change paused until server data is confirmed.'); return; }
    setTargetLanguageState(lang);
    localStorage.setItem('linguaai_target_language', lang);

    if (user && !isGuest && token) {
      try {
        const updatedUser = await updateProfile({ targetLanguage: lang }, operation);
        if (!isCurrent() || request !== languageRequest.current) return;
        await updateUser({ ...updatedUser, isGuest: false });
      } catch {
        console.error('Failed to sync target language to backend');
      }
    }
  };

  // Once, for an account created on this device after choosing a learning language.
  const adoptNewAccountLanguage = useEffectEvent(() => {
    if (!user || isGuest || !token) return;
    const adopted = takeNewAccountLanguage(user.id);
    if (adopted && adopted !== tryTargetLanguageCode(user.targetLanguage)) void setTargetLanguage(targetLanguageName(adopted));
  });
  const userId = user?.id;
  useEffect(() => {
    // Deferred so the server profile sync above settles first; cancelled on session change.
    const timer = setTimeout(() => adoptNewAccountLanguage(), 0);
    return () => clearTimeout(timer);
  }, [userId, isGuest, token]);

  return (
    <TargetLanguageContext.Provider value={{ targetLanguage, setTargetLanguage }}>
      {children}
    </TargetLanguageContext.Provider>
  );
};

export const useTargetLanguage = () => {
  const context = useContext(TargetLanguageContext);
  if (!context) throw new Error('useTargetLanguage must be used within TargetLanguageProvider');
  return context;
};
