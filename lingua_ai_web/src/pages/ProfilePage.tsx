import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Switch } from "../components/ui/switch";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "../components/ui/dialog";
import { FeedbackMessage } from "../design/motion-boundary";
import { playFeedback } from "../utils/soundService";
import { LuganiIcon } from "../components/common/LuganiIcon";
import { Link } from 'react-router-dom';
import { AccountDeletion } from '../components/AccountSafety';
import { useState, useEffect } from "react";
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

export function ProfilePage({ settings = false }: { settings?: boolean }) {
  const { user, isGuest, logout, updateUser, token } = useAuth();
  const [logoutError, setLogoutError] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const captureSession = useSessionGuard(getUserProgressKey(user, isGuest, token));
  const { language, setLanguage, t } = useLanguage();
  const { targetLanguage, setTargetLanguage } = useTargetLanguage();
  const { progress, resetProgress } = useProgress();
  const { soundEnabled, toggleSound, hapticsEnabled, toggleHaptics, reducedMotion, toggleReducedMotion } = useSound();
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
      playFeedback("confirm");
      setTimeout(() => { if (isCurrent()) setSaved(false); }, 2000);
    } catch {
      if (isCurrent()) {
        setSaveError(true);
        playFeedback("notification");
      }
    }
  };

  return (
    <section className="lugani-reading lugani-profile">
      <h1>{t(settings ? "settings" : "profile_settings_title")}</h1>

      <section className="lugani-settings-section">
        <h2>{t("account_settings")}</h2>
        <p><strong>{userName}</strong>{userEmail && <span className="lugani-muted block">{userEmail}</span>}</p>
        {!isGuest && <form className="space-y-3" onSubmit={event => { event.preventDefault(); void handleSave(); }}>
          <label htmlFor="profile-name">{t("full_name")}</label>
          <Input id="profile-name" name="name" autoComplete="name" value={name}
            onChange={event => setName(event.target.value)} required />
          <Button type="submit">{t("save_settings")}</Button>
          {saved && <FeedbackMessage className="lugani-saved"><LuganiIcon name="check" />{t("settings_saved")}</FeedbackMessage>}
          {saveError && <FeedbackMessage tone="error" className="lugani-form-error rounded-lg p-2">{t("profile_save_failed")}</FeedbackMessage>}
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
          <Switch id="lugani-sound" checked={soundEnabled} onCheckedChange={toggleSound} />{t("sound_effects")}
        </label>
      </section>

      <section className="lugani-settings-section">
        <h2>{t("appearance")}</h2>
        <label className="lugani-setting-check">
          <Switch id="lugani-dark" checked={isDark} onCheckedChange={() => { toggleTheme(); playFeedback("toggle"); }} />{t("dark_mode_setting")}
        </label>
        <label className="lugani-setting-check">
          <Switch id="lugani-haptics" checked={hapticsEnabled} onCheckedChange={toggleHaptics} />{t("haptic_feedback")}
        </label>
        <label className="lugani-setting-check">
          <Switch id="lugani-reduced-motion" checked={reducedMotion} onCheckedChange={toggleReducedMotion} />{t("reduce_motion")}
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
        <Dialog open={resetConfirm} onOpenChange={open => {
          if (resetSaving) return;
          if (open) setResetError(false);
          setResetConfirm(open);
        }}>
          <DialogTrigger asChild><Button variant="outline">{t("reset_progress_btn")}</Button></DialogTrigger>
          <DialogContent open={resetConfirm}>
            <DialogTitle>{t("reset_progress_btn")}</DialogTitle>
            <DialogDescription>{t("reset_confirm_msg")}</DialogDescription>
            {resetError && <p role="alert">{t("profile_save_failed")}</p>}
            <div className="flex flex-wrap gap-2 mt-3">
              <DialogClose asChild><Button variant="outline" disabled={resetSaving}>{t("cancel")}</Button></DialogClose>
              <Button variant="danger" disabled={resetSaving} onClick={async () => {
                const isCurrent = captureSession();
                if (!isCurrent()) return;
                setResetSaving(true);
                setResetError(false);
                try {
                  const status = await resetProgress();
                  if (isCurrent() && status !== 'cancelled') {
                    if (status === "saved") playFeedback("confirm");
                    setResetConfirm(previous => isCurrent() ? false : previous);
                    setPendingResetEpoch(previous => isCurrent()
                      ? status === 'pending' ? (progress.progressEpoch ?? 0) : null
                      : previous);
                  }
                } catch {
                  if (isCurrent()) {
                    setResetError(previous => isCurrent() ? true : previous);
                    playFeedback("notification");
                  }
                } finally {
                  if (isCurrent()) setResetSaving(previous => isCurrent() ? false : previous);
                }
              }}>{t("yes_reset_all")}</Button>
            </div>
          </DialogContent>
        </Dialog>
      </section>
      <Link className="btn-secondary my-3" to="/privacy">{t('privacy_title')}</Link>
      {token && <AccountDeletion key={user?.id} guest={isGuest} />}
      {logoutError && <FeedbackMessage tone="error">{t('logout_unconfirmed')}</FeedbackMessage>}
      <button type="button" disabled={loggingOut} onClick={async () => {
        if (!window.confirm(t('logout_confirm'))) return;
        setLogoutError(false);
        setLoggingOut(true);
        try { await logout(); }
        catch { setLogoutError(true); playFeedback("notification"); }
        finally { setLoggingOut(false); }
      }} className="btn-secondary lugani-logout mt-5"><LuganiIcon name="arrow-right" className="lugani-directional" />{t("logout")}</button>
    </section>
  );
}
