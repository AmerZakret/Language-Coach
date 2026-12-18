import { useState, useEffect } from "react";
import { Globe, Volume2, AlertTriangle, LogOut, Check, ChevronDown, User as UserIcon } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useLanguage } from "../context/LanguageContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { useProgress } from "../context/ProgressContext";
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
  const captureSession = useSessionGuard(getUserProgressKey(user, isGuest, token));
  const { language, setLanguage, t } = useLanguage();
  const { targetLanguage, setTargetLanguage } = useTargetLanguage();
  const { progress, resetProgress } = useProgress();
  const { soundEnabled, toggleSound } = useSound();

  const [name, setName] = useState(user?.name || "");
  const [saved, setSaved] = useState(false);
  const [resetConfirm, setResetConfirm] = useState(false);
  const [iOpen, setIOpen] = useState(false);
  const [tOpen, setTOpen] = useState(false);

  useEffect(() => {
    if (user?.name) {
      setName(user.name);
    }
  }, [user]);

  const currentLevel = getLevelFromXp(progress.totalXp);
  const userName = user?.name || (isGuest ? 'Guest User' : 'User');
  const userEmail = user?.email || 'guest@linguaai.com';

  const handleSave = async () => {
    const isCurrent = captureSession();
    if (!isCurrent()) return;
    try {
      if (name.trim() && name !== user?.name && !isGuest && token) {
        const updatedUser = await updateProfile({ name });
        if (!isCurrent()) return;
        await updateUser(updatedUser);
      }
      if (!isCurrent()) return;
      setSaved(true);
      setTimeout(() => { if (isCurrent()) setSaved(false); }, 2000);
    } catch (e) {
      console.error("Failed to update profile name", e);
    }
  };

  const currentInterfaceLabel = INTERFACE_LANGS.find(l => l.value === language)?.label || "English";

  const Dropdown = ({ open, onToggle, value, options, onSelect }: { open: boolean; onToggle: () => void; value: string; options: {value: string, label: string}[]; onSelect: (v: string) => void }) => (
    <div className="relative">
      <button onClick={onToggle} className={`ui-select${open ? " is-open" : ""}`} aria-expanded={open}>
        {value}
        <ChevronDown size={16} className="ui-select__chev" />
      </button>
      {open && (
        <div className="ui-menu ui-slide-down" role="listbox">
          {options.map((opt) => (
            <button key={opt.value} onClick={() => onSelect(opt.value)} role="option" aria-selected={opt.label === value} className={`ui-menu__item${opt.label === value ? " is-selected" : ""}`}>
              {opt.label} {opt.label === value && <Check size={15} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div className="page page--narrow" style={{ maxWidth: 760 }}>
      <header className="page-head ui-rise">
        <h1>{t('profile_settings_title')}</h1>
        <p className="ui-lede">{t('manage_account')}</p>
      </header>

      {/* Identity card */}
      <section className="profile-id ui-sticker ui-rise" style={{ ["--i" as string]: 1 }}>
        <div className="profile-id__avatar"><UserIcon size={30} strokeWidth={2.2} /></div>
        <div className="min-w-0 flex-1">
          <div className="profile-id__name">{userName}</div>
          <div className="profile-id__email">{userEmail}</div>
          <div className="flex items-center gap-2 mt-3 flex-wrap">
            <span className="profile-id__chip">{t('level')}: {t(currentLevel.toLowerCase().replace('-', '_'))}</span>
            <span className="profile-id__chip ui-number">{progress.totalXp} XP</span>
            <span className="profile-id__chip">{progress.streak} {t('day_streak')} 🔥</span>
          </div>
        </div>
      </section>

      {/* Settings */}
      <section className="ui-card space-y-5 ui-rise" style={{ ["--i" as string]: 2 }}>
        <h2 className="ui-title">{t('learning_settings')}</h2>

        <div>
          <label className="profile-label" htmlFor="profile-name">
            <UserIcon size={15} /> {t('full_name')}
          </label>
          <input
            id="profile-name"
            autoComplete="name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="form-input w-full"
            placeholder={t('name')}
            disabled={isGuest}
          />
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <label className="profile-label">
              <Globe size={15} /> {t('interface_language')}
            </label>
            <Dropdown open={iOpen} onToggle={() => { setIOpen(!iOpen); setTOpen(false); }} value={currentInterfaceLabel} options={INTERFACE_LANGS} onSelect={(v) => { setLanguage(v as any); setIOpen(false); }} />
          </div>

          <div>
            <label className="profile-label">
              <Globe size={15} /> {t('target_language')}
            </label>
            <Dropdown open={tOpen} onToggle={() => { setTOpen(!tOpen); setIOpen(false); }} value={t('lang_' + targetLanguage.toLowerCase())} options={TARGET_LANGS.map(l => ({value: l, label: t('lang_' + l.toLowerCase())}))} onSelect={(v) => { setTargetLanguage(v as TargetLanguage); setTOpen(false); }} />
          </div>
        </div>

        {/* Sound toggle */}
        <div className="profile-row">
          <div className="flex items-center gap-3">
            <span className="ui-icon-tile"><Volume2 size={17} /></span>
            <div>
              <div className="font-bold text-[0.92rem] text-[var(--l-text)]">{t('sound_effects')}</div>
              <div className="ui-meta">{t('sound_desc')}</div>
            </div>
          </div>
          <button onClick={() => toggleSound()} className={`ui-switch${soundEnabled ? " is-on" : ""}`} role="switch" aria-checked={soundEnabled} aria-label={t('sound_effects')}>
            <span className="ui-switch__thumb" />
          </button>
        </div>

        <button
          onClick={handleSave}
          className={saved ? "btn-secondary profile-saved" : "btn-primary"}
        >
          {saved ? <><Check size={17} className="ui-pop" />{t('settings_saved')}</> : t('save_settings')}
        </button>
      </section>

      {/* Danger zone */}
      <section className="profile-danger ui-rise" style={{ ["--i" as string]: 3 }}>
        <div className="flex items-center gap-2 mb-4"><AlertTriangle size={17} /><span className="ui-title" style={{ color: "inherit" }}>{t('danger_zone')}</span></div>
        {!resetConfirm ? (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="font-bold text-[0.92rem] text-[var(--l-text)]">{t('reset_language_progress')}</div>
              <div className="ui-meta">{t('reset_lang_desc')}</div>
            </div>
            <button onClick={() => setResetConfirm(true)} className="btn-danger">{t('reset_progress_btn')}</button>
          </div>
        ) : (
          <div className="profile-danger__confirm ui-slide-down">
            <p className="font-semibold text-[var(--l-negative)] mb-3">{t('reset_confirm_msg').replace('{lang}', t('lang_' + targetLanguage.toLowerCase()))}</p>
            <div className="flex flex-wrap gap-3">
              <button onClick={() => setResetConfirm(false)} className="btn-secondary">{t('cancel')}</button>
              <button onClick={async () => {
                const isCurrent = captureSession();
                if (!isCurrent()) return;
                await resetProgress();
                if (isCurrent()) setResetConfirm(previous => isCurrent() ? false : previous);
              }} className="btn-danger">{t('yes_reset_all')}</button>
            </div>
          </div>
        )}
      </section>

      <button
        onClick={logout}
        className="btn-secondary profile-logout self-start"
      >
        <LogOut size={17} /> {t('logout')}
      </button>
    </div>
  );
}
