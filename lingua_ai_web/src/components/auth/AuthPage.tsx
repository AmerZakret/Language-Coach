import React, { useState } from "react";
import { Eye, EyeOff, ArrowRight, Sparkles } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { login as apiLogin, register as apiRegister } from "../../api/authApi";
import { useLanguage } from "../../context/LanguageContext";
import logoImg from "../../assets/images/language-learning.png";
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
    await loginAsGuest();
    navigate("/");
  };

  return (
    <div className="auth">
      {/* Visual side: speech bubbles taken from the logo */}
      <aside className="auth-art" aria-hidden="true">
        <div className="auth-art__bubbles">
          <span className="auth-bubble auth-bubble--yellow ui-pop" style={{ ["--i" as string]: 1 }}>Hola</span>
          <span className="auth-bubble auth-bubble--blue ui-pop" style={{ ["--i" as string]: 2 }}>Hello</span>
          <span className="auth-bubble auth-bubble--paper ui-pop" style={{ ["--i" as string]: 3 }}>Merhaba</span>
          <span className="auth-bubble auth-bubble--ink ui-pop" style={{ ["--i" as string]: 4 }}>Hallo</span>
        </div>
      </aside>

      <main className="auth-panel">
        <div className="auth-panel__inner ui-rise">
          {/* Logo */}
          <div className="auth-brand">
            <img src={logoImg} alt="LinguaAI Logo" width={52} height={52} />
            <div>
              <h1 className="auth-brand__word">LinguaAI</h1>
              <p className="ui-meta">{t("your_ai_tutor")}</p>
            </div>
          </div>

          {/* Mode switch */}
          <div className="auth-tabs" role="tablist">
            {(["login", "register"] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                onClick={() => setMode(m)}
                className={`auth-tab${mode === m ? " is-active" : ""}`}
              >
                {m === "login" ? t("sign_in") : t("create_account")}
              </button>
            ))}
          </div>

          {error && (
            <div className="auth-error ui-shake" role="alert">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === "register" && (
              <div className="ui-slide-down">
                <label className="auth-label" htmlFor="auth-name">{t("full_name")}</label>
                <input
                  id="auth-name"
                  autoComplete="name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Alex Johnson"
                  required={mode === "register"}
                  className="form-input mt-1.5"
                />
              </div>
            )}

            <div>
              <label className="auth-label" htmlFor="auth-email">{t("email")}</label>
              <input
                id="auth-email"
                autoComplete="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="alex@example.com"
                required
                className="form-input mt-1.5"
              />
            </div>

            <div>
              <label className="auth-label" htmlFor="auth-password">{t("password")}</label>
              <div className="relative mt-1.5">
                <input
                  id="auth-password"
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  required
                  className="form-input pr-12"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="auth-eye"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full btn-primary auth-submit"
              style={{ opacity: loading ? 0.7 : 1 }}
            >
              {loading ? t("please_wait") : (mode === "login" ? t("sign_in") : t("create_account"))}
              {!loading && <ArrowRight size={17} strokeWidth={2.5} />}
            </button>
          </form>

          <div className="auth-or">
            <span />
            <span className="ui-meta">{t("or")}</span>
            <span />
          </div>

          <button
            onClick={handleGuest}
            type="button"
            className="w-full btn-secondary auth-submit"
          >
            <Sparkles size={16} className="auth-guest-icon" />
            {t("continue_as_guest")}
          </button>

          <p className="auth-switch">
            {mode === "login" ? t("dont_have_account") + " " : t("already_have_account") + " "}
            <button type="button" onClick={() => setMode(mode === "login" ? "register" : "login")}>
              {mode === "login" ? t("sign_up_action") : t("sign_in_action")}
            </button>
          </p>
        </div>
      </main>
    </div>
  );
}
