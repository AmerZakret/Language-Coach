import type { WelcomeCopyKey } from "../welcome/welcomeCopy";

export type Field = "name" | "email" | "password";
export type FieldErrors = Partial<Record<Field, WelcomeCopyKey>>;
// Mirrors backend LoginDto/RegisterDto limits; the server remains authoritative.
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateAuthInput(mode: "login" | "register", values: { name: string; email: string; password: string }): FieldErrors {
  const errors: FieldErrors = {};
  if (mode === "register") {
    if (!values.name.trim()) errors.name = "nameRequired";
    else if (values.name.length > 100) errors.name = "nameTooLong";
  }
  if (values.email.trim().length > 254 || !EMAIL_SHAPE.test(values.email.trim())) errors.email = "emailInvalid";
  if (!values.password) errors.password = "passwordRequired";
  else if (values.password.length > 128) errors.password = "passwordLong";
  else if (mode === "register" && values.password.length < 6) errors.password = "passwordShort";
  return errors;
}

/** Maps transport/backend failures onto fixed copy. Raw server text is never shown. */
export function authErrorKey(mode: "login" | "register", error: unknown): WelcomeCopyKey {
  const failure = error as { response?: { status?: number; data?: { message?: unknown } }; message?: unknown } | null;
  const status = failure?.response?.status;
  if (!failure?.response) {
    return typeof failure?.message === "string" && /session changed/i.test(failure.message) ? "sessionChanged" : "network";
  }
  if (status === 429) return "rateLimited";
  if (status === 401) return mode === "login" ? "invalidCredentials" : "server";
  if (status === 409 && mode === "register") return "emailTaken";
  if (status === 400) {
    const message = JSON.stringify(failure.response?.data?.message ?? "");
    return mode === "register" && /reserved/i.test(message) ? "emailReserved" : mode === "login" ? "invalidCredentials" : "fixFields";
  }
  return "server";
}
