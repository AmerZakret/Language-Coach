import { RecoveryRequest } from '../AccountSafety';
import React, { useState } from "react";
import { Eye, EyeOff, ArrowRight, Sparkles } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { login as apiLogin, register as apiRegister } from "../../api/authApi";
import { useLanguage } from "../../context/LanguageContext";
import { Brand } from "../common/Brand";
import { getUserProgressKey } from "../../utils/userKey";
import { useSessionGuard } from "../../utils/useSessionGuard";

interface AuthPageProps {
  initialMode: "login" | "register";
}

export function AuthPage({ initialMode }: AuthPageProps) {
  const [mode, setMode] = useState<"login" | "register">(initialMode);
  const [showPassword, setShowPassword] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const navigate = useNavigate();
  const { login, loginAsGuest, user, isGuest, token } = useAuth();
  const captureSession = useSessionGuard(getUserProgressKey(user, isGuest, token));
  const { t } = useLanguage();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const isCurrent = captureSession();
    if (!isCurrent()) return;
    setError("");
    setLoading(true);

    try {
      let data;
      if (mode === "login") {
        data = await apiLogin(email, password);
      } else {
        data = await apiRegister(name, email, password);
      }
      if (!isCurrent()) return;
      await login(data.user, data.access_token);
      navigate("/");
    } catch (err: any) {
      if (!isCurrent()) return;
      let errorMessage = mode === "login" ? t("login_failed") : t("registration_failed");
      if (err.response?.data?.message) {
        errorMessage = Array.isArray(err.response.data.message)
          ? err.response.data.message.join(", ")
          : err.response.data.message;
      }
      setError(errorMessage);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  };

  const handleGuest = async () => {
    if (loading) return;
    const current = captureSession();
    setLoading(true);
    try {
      await loginAsGuest();
      navigate("/");
    } catch {
      if (current()) setError(t("safety_request_failed"));
    } finally {
      if (current()) setLoading(false);
    }
  };

  return (
    <main className="lugani-auth">
      <div className="lugani-auth-layout">
        <div className="lugani-auth-brand"><Brand animate /></div>
        <section className="lugani-auth-panel">
          <h1>{t(mode === "login" ? "sign_in" : "create_account")}</h1>
          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === "register" && (
              <div>
                <label htmlFor="auth-name">{t("full_name")}</label>
                <input id="auth-name" name="name" autoComplete="name" type="text" value={name}
                  onChange={e => setName(e.target.value)} required className="form-input mt-1" />
              </div>
            )}
            <div>
              <label htmlFor="auth-email">{t("email")}</label>
              <input id="auth-email" name="email" autoComplete="username" type="email" value={email}
                onChange={e => setEmail(e.target.value)} required className="form-input mt-1" />
            </div>
            <div>
              <label htmlFor="auth-password">{t("password")}</label>
              <div className="relative mt-1">
                <input id="auth-password" name="password" autoComplete={mode === "login" ? "current-password" : "new-password"}
                  type={showPassword ? "text" : "password"} value={password}
                  onChange={e => setPassword(e.target.value)} required className="form-input pr-14" />
                <button type="button" onClick={() => setShowPassword(!showPassword)}
                  className="absolute end-0 top-0 flex min-w-11 min-h-11 items-center justify-center"
                  aria-label={t(showPassword ? "hide_password" : "show_password")}>
                  {showPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
                </button>
              </div>
            </div>
            <button type="submit" disabled={loading} className="w-full btn-primary">
              {t(loading ? "please_wait" : mode === "login" ? "sign_in" : "create_account")}
              {!loading && <ArrowRight size={17} aria-hidden="true" />}
            </button>
          </form>
          <button disabled={loading} onClick={handleGuest} type="button" className="w-full btn-secondary mt-3">
            <Sparkles size={17} aria-hidden="true" />{t("continue_as_guest")}
          </button>
          <button className="lugani-auth-switch" type="button" onClick={() => {
            setError("");
            setMode(mode === "login" ? "register" : "login");
          }}>
            {t(mode === "login" ? "sign_up_action" : "sign_in_action")}
          </button>
          {mode === "login" && <RecoveryRequest email={email} />}
          <Link className="lugani-auth-switch" to="/privacy">{t('privacy_title')}</Link>
          {error && <p className="lugani-form-error rounded-lg p-3 mt-3" role="alert">{error}</p>}
        </section>
      </div>
    </main>
  );
}
