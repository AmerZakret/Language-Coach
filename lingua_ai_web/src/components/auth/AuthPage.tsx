import { RecoveryRequest } from '../AccountSafety';
import React, { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { login as apiLogin, register as apiRegister } from "../../api/authApi";
import { useLanguage } from "../../context/LanguageContext";
import { getUserProgressKey } from "../../utils/userKey";
import { useSessionGuard } from "../../utils/useSessionGuard";
import { luganiMotion, settled, useLuganiMotion } from "../../design/motion";
import { FeedbackMessage } from "../../design/motion-boundary";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Separator } from "../ui/separator";
import { LuganiIcon } from "../common/LuganiIcon";
import { EntryHeader } from "../welcome/EntryChrome";
import { WelcomeArt } from "../welcome/WelcomeArt";
import { clearSignOutEntry, markNewAccountLanguage, readOnboardingDraft, safeDestination, setPendingDestination, writeOnboardingDraft } from "../welcome/entry";
import { welcomeCopy } from "../welcome/welcomeCopy";
import type { WelcomeCopyKey } from "../welcome/welcomeCopy";
import { authErrorKey, validateAuthInput } from "./authValidation";
import type { Field, FieldErrors } from "./authValidation";

interface AuthPageProps {
  initialMode: "login" | "register";
}

function EyeGlyph({ open }: { open: boolean }) {
  return <svg className="entry-glyph" viewBox="0 0 256 256" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="16" strokeLinecap="round" strokeLinejoin="round">
    <path d="M128 56 C48 56 16 128 16 128 C16 128 48 200 128 200 C208 200 240 128 240 128 C240 128 208 56 128 56 Z" />
    <circle cx="128" cy="128" r="40" />
    {!open && <path d="M48 40 L208 216" />}
  </svg>;
}

export function AuthPage({ initialMode }: AuthPageProps) {
  const mode = initialMode;
  const [showPassword, setShowPassword] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<WelcomeCopyKey>();
  const [loading, setLoading] = useState(false);
  const submitting = useRef(false);
  const reduced = useLuganiMotion();

  const navigate = useNavigate();
  const location = useLocation();
  const from = safeDestination((location.state as { from?: unknown } | null)?.from);
  const { login, user, isGuest, token } = useAuth();
  const captureSession = useSessionGuard(getUserProgressKey(user, isGuest, token));
  const { language } = useLanguage();
  const c = (key: WelcomeCopyKey) => welcomeCopy(language, key);
  const register = mode === "register";
  useEffect(() => { clearSignOutEntry(); }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting.current) return;
    const isCurrent = captureSession();
    if (!isCurrent()) return;
    const found = validateAuthInput(mode, { name, email, password });
    setErrors(found);
    setError(undefined);
    if (Object.keys(found).length) {
      const first = (["name", "email", "password"] as Field[]).find(field => found[field]);
      document.getElementById(`auth-${first}`)?.focus();
      return;
    }
    submitting.current = true;
    setLoading(true);

    try {
      const data = register ? await apiRegister(name.trim(), email.trim(), password) : await apiLogin(email.trim(), password);
      if (!isCurrent()) return;
      // Only an account created here adopts the learning language chosen before registering.
      if (register) markNewAccountLanguage(data.user.id);
      setPendingDestination(from);
      await login(data.user, data.access_token);
      navigate(from, { replace: true });
    } catch (err) {
      if (!isCurrent()) return;
      setError(authErrorKey(mode, err));
    } finally {
      submitting.current = false;
      if (isCurrent()) setLoading(false);
    }
  };

  const handleGuest = () => {
    if (loading) return;
    const draft = readOnboardingDraft();
    const next = draft?.path === "guest" ? draft : { step: "language" as const, path: "guest" as const, language: draft?.language };
    writeOnboardingDraft(next);
    navigate(`/onboarding?step=${next.step}`);
  };

  const describe = (field: Field, extra?: string) => [errors[field] ? `auth-${field}-error` : undefined, extra].filter(Boolean).join(" ") || undefined;
  const fieldError = (field: Field) => errors[field] && <p id={`auth-${field}-error`} className="auth-field-error">{c(errors[field]!)}</p>;

  return (
    <main className="auth" aria-labelledby="auth-title">
      <EntryHeader />
      <div className="auth-layout">
        <aside className="auth-stage" aria-hidden="false"><WelcomeArt /></aside>
        <motion.section className="auth-panel" key={mode}
          initial={reduced ? false : { opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}
          transition={reduced ? settled : luganiMotion.page}>
          <h1 id="auth-title">{c(register ? "registerTitle" : "loginTitle")}</h1>
          <p className="auth-lede">{c(register ? "registerBody" : "loginBody")}</p>
          <form onSubmit={handleSubmit} className="auth-form" noValidate aria-busy={loading}>
            {register && (
              <div className="auth-field" data-invalid={!!errors.name}>
                <Label htmlFor="auth-name">{c("displayName")}</Label>
                <Input id="auth-name" name="name" autoComplete="name" type="text" value={name} maxLength={100}
                  aria-invalid={!!errors.name} aria-describedby={describe("name")} dir="auto"
                  onChange={e => { setName(e.target.value); if (errors.name) setErrors({ ...errors, name: undefined }); }} required />
                {fieldError("name")}
              </div>
            )}
            <div className="auth-field" data-invalid={!!errors.email}>
              <Label htmlFor="auth-email">{c("email")}</Label>
              <Input id="auth-email" name="email" autoComplete={register ? "email" : "username"} type="email" inputMode="email"
                autoCapitalize="none" spellCheck={false} value={email} maxLength={254} dir="ltr"
                aria-invalid={!!errors.email} aria-describedby={describe("email")}
                onChange={e => { setEmail(e.target.value); if (errors.email) setErrors({ ...errors, email: undefined }); }} required />
              {fieldError("email")}
            </div>
            <div className="auth-field" data-invalid={!!errors.password}>
              <Label htmlFor="auth-password">{c("password")}</Label>
              <div className="auth-password">
                <Input id="auth-password" name="password" autoComplete={register ? "new-password" : "current-password"}
                  type={showPassword ? "text" : "password"} value={password} maxLength={128} dir="ltr"
                  autoCapitalize="none" spellCheck={false}
                  aria-invalid={!!errors.password} aria-describedby={describe("password", register ? "auth-password-rule" : undefined)}
                  onChange={e => { setPassword(e.target.value); if (errors.password) setErrors({ ...errors, password: undefined }); }} required />
                <button type="button" className="auth-reveal" onClick={() => setShowPassword(!showPassword)}
                  aria-pressed={showPassword} aria-controls="auth-password"
                  aria-label={c(showPassword ? "hidePassword" : "showPassword")}>
                  <EyeGlyph open={!showPassword} />
                </button>
              </div>
              {register && <p id="auth-password-rule" className="auth-hint">{c("passwordRule")}</p>}
              {fieldError("password")}
            </div>
            {error && <FeedbackMessage tone="error" className="auth-error">{c(error)}</FeedbackMessage>}
            <Button type="submit" disabled={loading} className="auth-submit">
              {c(loading ? (register ? "creating" : "signingIn") : register ? "createAccount" : "signIn")}
              {!loading && <LuganiIcon name="arrow-right" className="entry-directional" />}
            </Button>
          </form>
          {!register && <div className="auth-recovery"><RecoveryRequest email={email} /></div>}
          <p className="auth-switch">
            {c(register ? "hasAccount" : "noAccount")}{" "}
            <Link to={register ? "/login" : "/register"} state={location.state} replace>{c(register ? "signIn" : "createAccount")}</Link>
          </p>
          <Separator label={c("orDivider")} />
          <Button variant="outline" disabled={loading} onClick={handleGuest} className="auth-guest">{c("continueGuest")}</Button>
          <p className="auth-legal"><Link to="/privacy">{c("privacy")}</Link></p>
        </motion.section>
      </div>
    </main>
  );
}
