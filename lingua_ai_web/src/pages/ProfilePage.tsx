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
      <button onClick={onToggle} className="w-full flex items-center justify-between px-4 py-3 rounded-xl transition-all" style={{ background: "var(--l-input-bg)", border: open ? "1px solid color-mix(in srgb, var(--l-action) 40%, transparent)" : "1px solid var(--l-border)", color: "var(--l-text)", fontSize: "14px" }}>
        {value}
        <ChevronDown size={14} color="var(--l-muted)" style={{ transform: open ? "rotate(180deg)" : "rotate(0)", transition: "transform 0.2s" }} />
      </button>
      {open && (
        <div className="absolute top-full left-0 right-0 mt-1 rounded-xl overflow-hidden z-10 animate-fade-in" style={{ background: "var(--l-surface2)", border: "1px solid var(--l-border)", boxShadow: "0 16px 40px rgba(0,0,0,0.2)" }}>
          {options.map((opt) => (
            <button key={opt.value} onClick={() => onSelect(opt.value)} className="w-full text-left px-4 py-2.5 transition-colors flex items-center justify-between" style={{ color: opt.label === value ? "var(--l-action-text)" : "var(--l-text2)", fontSize: "13px", background: opt.label === value ? "color-mix(in srgb, var(--l-action) 8%, transparent)" : "transparent" }}
              onMouseEnter={(e) => { if (opt.label !== value) (e.currentTarget as HTMLButtonElement).style.background = "var(--l-card-hover)"; }}
              onMouseLeave={(e) => { if (opt.label !== value) (e.currentTarget as HTMLButtonElement).style.background = "transparent"; }}
            >
              {opt.label} {opt.label === value && <Check size={13} color="var(--l-action-text)" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div className="p-6 max-w-2xl mx-auto space-y-6 animate-fade-in" style={{ background: "var(--l-bg)", minHeight: "100vh" }}>
      <div>
        <h1 style={{ color: "var(--l-text)", fontWeight: 800, fontSize: "26px", letterSpacing: "-0.02em" }}>{t('profile_settings_title')}</h1>
        <p style={{ fontSize: "14px", color: "var(--l-muted)", marginTop: "4px" }}>{t('manage_account')}</p>
      </div>

      {/* User info */}
      <div className="p-6 rounded-2xl" style={{ background: "linear-gradient(135deg, color-mix(in srgb, var(--l-action) 10%, transparent), color-mix(in srgb, var(--l-action) 7%, transparent))", border: "1px solid color-mix(in srgb, var(--l-action) 20%, transparent)" }}>
        <div className="flex items-center gap-4">
          <div className="w-16 h-16 rounded-2xl flex items-center justify-center" style={{ background: "var(--l-action)", boxShadow: "0 0 24px color-mix(in srgb, var(--l-action) 40%, transparent)", color: "white" }}>
            <UserIcon size={28} />
          </div>
          <div>
            <div style={{ fontSize: "20px", fontWeight: 800, color: "var(--l-text)" }}>{userName}</div>
            <div style={{ fontSize: "13px", color: "var(--l-muted)" }}>{userEmail}</div>
            <div className="flex items-center gap-2 mt-2 flex-wrap">
              <div className="px-2 py-0.5 rounded-md" style={{ background: "color-mix(in srgb, var(--l-highlight) 15%, transparent)", border: "1px solid color-mix(in srgb, var(--l-highlight) 20%, transparent)" }}>
                <span style={{ fontSize: "11px", fontWeight: 700, color: "var(--l-highlight-text)" }}>{t('level')}: {t(currentLevel.toLowerCase().replace('-', '_'))}</span>
              </div>
              <div className="px-2 py-0.5 rounded-md" style={{ background: "color-mix(in srgb, var(--l-action) 15%, transparent)", border: "1px solid color-mix(in srgb, var(--l-action) 20%, transparent)" }}>
                <span style={{ fontSize: "11px", fontWeight: 700, color: "var(--l-action-text)" }}>{progress.totalXp} XP</span>
              </div>
              <div className="px-2 py-0.5 rounded-md" style={{ background: "color-mix(in srgb, var(--l-negative) 12%, transparent)", border: "1px solid color-mix(in srgb, var(--l-negative) 20%, transparent)" }}>
                <span style={{ fontSize: "11px", fontWeight: 700, color: "var(--l-negative)" }}>{progress.streak} {t('day_streak')} 🔥</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Settings */}
      <div className="p-6 rounded-2xl space-y-6" style={{ background: "var(--l-surface)", border: "1px solid var(--l-border)" }}>
        <h3 style={{ fontSize: "15px", fontWeight: 700, color: "var(--l-text)" }}>{t('learning_settings')}</h3>

        <div>
          <label className="flex items-center gap-2 mb-2" style={{ fontSize: "13px", fontWeight: 600, color: "var(--l-text2)" }}>
            <UserIcon size={14} color="var(--l-muted)" /> {t('full_name')}
          </label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="form-input w-full"
            placeholder={t('name')}
            disabled={isGuest}
          />
        </div>

        <div>
          <label className="flex items-center gap-2 mb-2" style={{ fontSize: "13px", fontWeight: 600, color: "var(--l-text2)" }}>
            <Globe size={14} color="var(--l-muted)" /> {t('interface_language')}
          </label>
          <Dropdown open={iOpen} onToggle={() => { setIOpen(!iOpen); setTOpen(false); }} value={currentInterfaceLabel} options={INTERFACE_LANGS} onSelect={(v) => { setLanguage(v as any); setIOpen(false); }} />
        </div>

        <div>
          <label className="flex items-center gap-2 mb-2" style={{ fontSize: "13px", fontWeight: 600, color: "var(--l-text2)" }}>
            <Globe size={14} color="var(--l-muted)" /> {t('target_language')}
          </label>
          <Dropdown open={tOpen} onToggle={() => { setTOpen(!tOpen); setIOpen(false); }} value={t('lang_' + targetLanguage.toLowerCase())} options={TARGET_LANGS.map(l => ({value: l, label: t('lang_' + l.toLowerCase())}))} onSelect={(v) => { setTargetLanguage(v as TargetLanguage); setTOpen(false); }} />
        </div>

        {/* Sound toggle */}
        <div className="flex items-center justify-between py-3" style={{ borderTop: "1px solid var(--l-border)" }}>
          <div className="flex items-center gap-3">
            <Volume2 size={16} color="var(--l-muted)" />
            <div>
              <div style={{ fontSize: "13px", fontWeight: 600, color: "var(--l-text)" }}>{t('sound_effects')}</div>
              <div style={{ fontSize: "11px", color: "var(--l-muted)" }}>{t('sound_desc')}</div>
            </div>
          </div>
          <button onClick={() => toggleSound()} className="w-12 h-6 rounded-full transition-all duration-300 relative" style={{ background: soundEnabled ? "var(--l-action-text)" : "var(--l-surface3)", boxShadow: soundEnabled ? "0 0 12px color-mix(in srgb, var(--l-action) 40%, transparent)" : "none" }}>
            <div className="absolute top-0.5 w-5 h-5 rounded-full transition-all duration-300" style={{ background: "white", left: soundEnabled ? "calc(100% - 22px)" : "2px", boxShadow: "0 2px 4px rgba(0,0,0,0.2)" }} />
          </button>
        </div>

        <button
          onClick={handleSave}
          className={saved ? "flex items-center gap-2 px-6 py-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-500 font-bold transition-all text-sm" : "btn-primary"}
        >
          {saved ? <><Check size={16} />{t('settings_saved')}</> : t('save_settings')}
        </button>
      </div>

      {/* Danger zone */}
      <div className="p-6 rounded-2xl" style={{ background: "color-mix(in srgb, var(--l-negative) 6%, transparent)", border: "1px solid color-mix(in srgb, var(--l-negative) 15%, transparent)" }}>
        <div className="flex items-center gap-2 mb-4"><AlertTriangle size={15} color="var(--l-negative)" /><span style={{ fontSize: "14px", fontWeight: 700, color: "var(--l-negative)" }}>{t('danger_zone')}</span></div>
        {!resetConfirm ? (
          <div className="flex items-center justify-between">
            <div>
              <div style={{ fontSize: "13px", fontWeight: 600, color: "var(--l-text)" }}>{t('reset_language_progress')}</div>
              <div style={{ fontSize: "12px", color: "var(--l-muted)" }}>{t('reset_lang_desc')}</div>
            </div>
            <button onClick={() => setResetConfirm(true)} className="btn-danger py-2 px-4 text-xs">{t('reset_progress_btn')}</button>
          </div>
        ) : (
          <div className="p-4 rounded-xl" style={{ background: "color-mix(in srgb, var(--l-negative) 10%, transparent)", border: "1px solid color-mix(in srgb, var(--l-negative) 25%, transparent)", animation: "fade-in 0.2s ease-out" }}>
            <p style={{ fontSize: "13px", color: "var(--l-negative)", marginBottom: "12px" }}>{t('reset_confirm_msg').replace('{lang}', t('lang_' + targetLanguage.toLowerCase()))}</p>
            <div className="flex gap-3">
              <button onClick={() => setResetConfirm(false)} className="btn-secondary py-2 px-4 text-xs">{t('cancel')}</button>
              <button onClick={async () => {
                const isCurrent = captureSession();
                if (!isCurrent()) return;
                await resetProgress();
                if (isCurrent()) setResetConfirm(previous => isCurrent() ? false : previous);
              }} className="btn-danger py-2 px-4 text-xs">{t('yes_reset_all')}</button>
            </div>
          </div>
        )}
      </div>

      <button
        onClick={logout}
        className="flex items-center gap-2 px-5 py-3 rounded-xl transition-all duration-200 border border-[var(--l-border)] bg-[var(--l-surface)] text-[var(--l-text2)] hover:text-red-500 hover:border-red-500/30 hover:bg-red-500/10 font-bold text-sm"
      >
        <LogOut size={16} /> {t('logout')}
      </button>
    </div>
  );
}
