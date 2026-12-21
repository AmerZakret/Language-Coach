import { TARGET_LANGUAGE_NAMES } from "../../utils/targetLanguage";

export const communityLanguages = Object.values(TARGET_LANGUAGE_NAMES);
export const communityApiOrigin = import.meta.env.VITE_API_URL || "http://localhost:3000";

export const initials = (name?: string) =>
  Array.from((name || "").trim()).slice(0, 2).join("").toLocaleUpperCase() || "•";
