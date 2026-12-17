import { Link } from 'react-router-dom';
import { AccountDeletion } from '../components/AccountSafety';
import { useState, useEffect } from "react";
import { LogOut, Check } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useLanguage } from "../context/LanguageContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { useProgress } from "../context/ProgressContext";
import { useTheme } from "../context/ThemeContext";
import { useSound } from "../context/SoundContext";
import { getLevelFromXp } from "../utils/levelUtils";
import type { TargetLanguage } from "../types/language";
import { updateProfile } from "../api/authApi";
import { getUserProgressKey } from "../utils/userKey";
import { useSessionGuard } from "../utils/useSessionGuard";

const INTERFACE_LANGS = [
  { value: "en", label: "English" },
  { value: "tr", label: "Türkçe" }
];

const TARGET_LANGS = ["English", "German", "Spanish", "French", "Arabic"];

export function ProfilePage() {
  const { user, isGuest, logout, updateUser, token } = useAuth();
  const [logoutError, setLogoutError] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const captureSession = useSessionGuard(getUserProgressKey(user, isGuest, token));
  const { language, setLanguage, t } = useLanguage();
  const { targetLanguage, setTargetLanguage } = useTargetLanguage();
  const { progress, resetProgress } = useProgress();
  const { soundEnabled, toggleSound } = useSound();
  const { isDark, toggleTheme } = useTheme();

  const [name, setName] = useState(user?.name || "");
  const [saved, setSaved] = useState(false);
  const [resetConfirm, setResetConfirm] = useState(false);
  const [resetError, setResetError] = useState(false);
  const [pendingResetEpoch, setPendingResetEpoch] = useState<number | null>(null);
  const [resetSaving, setResetSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);

  useEffect(() => {
    if (user?.name) {
      setName(user.name);
    }
  }, [user]);

  const currentLevel = getLevelFromXp(progress.totalXp);
  const userName = user?.name || (isGuest ? 'Guest User' : 'User');
  const userEmail = user?.email;

  const handleSave = async () => {
    const isCurrent = captureSession();
    if (!isCurrent()) return;
    setSaveError(false);
    try {
      if (name.trim() && name !== user?.name && !isGuest && token) {
        const updatedUser = await updateProfile({ name });
        if (!isCurrent()) return;
        await updateUser(updatedUser);
      }
      if (!isCurrent()) return;
      setSaved(true);
      setTimeout(() => { if (isCurrent()) setSaved(false); }, 2000);
    } catch {
      if (isCurrent()) setSaveError(true);
    }
  };

  return (
    <section className="lugani-reading lugani-profile">
      <h1>{t("profile_settings_title")}</h1>

      <section className="lugani-settings-section">
        <h2>{t("account_settings")}</h2>
        <p><strong>{userName}</strong>{userEmail && <span className="lugani-muted block">{userEmail}</span>}</p>
        {!isGuest && <form className="space-y-3" onSubmit={event => { event.preventDefault(); void handleSave(); }}>
          <label htmlFor="profile-name">{t("full_name")}</label>
          <input id="profile-name" name="name" autoComplete="name" className="form-input" value={name}
            onChange={event => setName(event.target.value)} required />
          <button className="btn-primary" type="submit">{t("save_settings")}</button>
          {saved && <span className="lugani-saved" role="status"><Check size={17} aria-hidden="true" />{t("settings_saved")}</span>}
          {saveError && <p role="alert" className="lugani-form-error rounded-lg p-2">{t("profile_save_failed")}</p>}
        </form>}
      </section>

      <section className="lugani-settings-section">
        <h2>{t("learning_settings")}</h2>
        <label className="lugani-setting-field">
          <span>{t("interface_language")}</span>
          <select className="form-input" value={language} onChange={event => setLanguage(event.target.value === "tr" ? "tr" : "en")}>
            {INTERFACE_LANGS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="lugani-setting-field">
          <span>{t("target_language")}</span>
          <select className="form-input" value={targetLanguage} onChange={event => setTargetLanguage(event.target.value as TargetLanguage)}>
            {TARGET_LANGS.map(lang => <option key={lang} value={lang}>{t("lang_" + lang.toLowerCase())}</option>)}
          </select>
        </label>
        <label className="lugani-setting-check">
          <input type="checkbox" checked={soundEnabled} onChange={toggleSound} />{t("sound_effects")}
        </label>
      </section>

      <section className="lugani-settings-section">
        <h2>{t("appearance")}</h2>
        <label className="lugani-setting-check">
          <input type="checkbox" checked={isDark} onChange={toggleTheme} />{t("dark_mode_setting")}
        </label>
      </section>

      <section className="lugani-settings-section">
        <h2>{t("progress")}</h2>
        <dl className="lugani-profile-progress">
          <div><dt>{t("level")}</dt><dd>{t(currentLevel.toLowerCase().replace("-", "_"))}</dd></div>
          <div><dt>{t("xp_earned")}</dt><dd>{progress.totalXp}</dd></div>
          {token && progress.available &&
            <div><dt>{t("day_streak")}</dt><dd>{progress.streak}</dd></div>}
          <div><dt>{t("lessons_done")}</dt><dd>{progress.completedLessonIds.length}</dd></div>
        </dl>
        {pendingResetEpoch !== null && (progress.progressEpoch ?? pendingResetEpoch) === pendingResetEpoch &&
          <p role="status">{t("reset_pending")}</p>}
        {!resetConfirm ? (
          <button type="button" onClick={() => { setResetError(false); setResetConfirm(true); }} className="btn-secondary">{t("reset_progress_btn")}</button>
        ) : (
          <div className="lugani-reset-confirm">
            <p>{t("reset_confirm_msg")}</p>
            {resetError && <p role="alert">{t("profile_save_failed")}</p>}
            <div className="flex flex-wrap gap-2 mt-3">
              <button type="button" onClick={() => setResetConfirm(false)} className="btn-secondary">{t("cancel")}</button>
              <button type="button" disabled={resetSaving} onClick={async () => {
                const isCurrent = captureSession();
                if (!isCurrent()) return;
                setResetSaving(true);
                setResetError(false);
                try {
                  const status = await resetProgress();
                  if (isCurrent() && status !== 'cancelled') {
                    setResetConfirm(previous => isCurrent() ? false : previous);
                    setPendingResetEpoch(previous => isCurrent()
                      ? status === 'pending' ? (progress.progressEpoch ?? 0) : null
                      : previous);
                  }
                } catch {
                  if (isCurrent()) setResetError(previous => isCurrent() ? true : previous);
                } finally {
                  if (isCurrent()) setResetSaving(previous => isCurrent() ? false : previous);
                }
              }} className="btn-danger">{t("yes_reset_all")}</button>
            </div>
          </div>
        )}
      </section>
      <Link className="btn-secondary my-3" to="/privacy">{t('privacy_title')}</Link>
      {token && <AccountDeletion key={user?.id} guest={isGuest} />}
      {logoutError && <p role="alert">{t('logout_unconfirmed')}</p>}
      <button type="button" disabled={loggingOut} onClick={async () => {
        if (!window.confirm(t('logout_confirm'))) return;
        setLogoutError(false);
        setLoggingOut(true);
        try { await logout(); }
        catch { setLogoutError(true); }
        finally { setLoggingOut(false); }
      }} className="btn-secondary lugani-logout mt-5"><LogOut size={17} aria-hidden="true" />{t("logout")}</button>
    </section>
  );
}
