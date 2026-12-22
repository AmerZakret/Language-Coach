import { TARGET_LANGUAGE_NAMES } from "../../utils/targetLanguage";
import { profileInitials } from "../../utils/profileIdentity";

export const communityLanguages = Object.values(TARGET_LANGUAGE_NAMES);
export const communityApiOrigin = import.meta.env.VITE_API_URL || "http://localhost:3000";

// Same rule as the header and Profile avatar: first and last word initials.
export const initials = (name?: string) => profileInitials(name) || "•";
