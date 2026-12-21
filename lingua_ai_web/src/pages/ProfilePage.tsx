import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { motion } from "motion/react";
import { useAuth } from "../context/AuthContext";
import { useLanguage } from "../context/LanguageContext";
import { useProgress } from "../context/ProgressContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { useTheme } from "../context/ThemeContext";
import { useProgressData } from "../components/progress/useProgressData";
import { useProgressMilestones } from "../components/progress/useProgressMilestones";
import { MilestonePreview } from "../components/progress/ProgressAchievements";
import { ProfileIdentity } from "../components/common/ProfileIdentity";
import { LuganiIcon } from "../components/common/LuganiIcon";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { EditProfile } from "../components/profile/EditProfile";
import { profileCopy } from "../components/profile/profileCopy";
import { luganiMotion, settled, useLuganiMotion } from "../design/motion";
import { getLevelFromXp } from "../utils/levelUtils";
import { getUserProgressKey } from "../utils/userKey";
import "../lugani-personal.css";

export function ProfilePage() {
  const { user, isGuest, token } = useAuth();
  return <PersonalProfile key={getUserProgressKey(user, isGuest, token)} />;
}

function PersonalProfile() {
  const { user, isGuest, token } = useAuth();
  const { t, language } = useLanguage();
  const { targetLanguage } = useTargetLanguage();
  const { progress } = useProgress();
  const { isDark } = useTheme();
  const { cards, courses } = useProgressData();
  const { statuses } = useProgressMilestones(progress, cards, courses);
  const [saved, setSaved] = useState(false);
  const reduced = useLuganiMotion();
  const navigate = useNavigate();
  const name = !isGuest && user?.name && !user.name.includes("@") ? user.name : undefined;
  const languageName = t("lang_" + targetLanguage.toLowerCase());
  const level = progress.available ? getLevelFromXp(progress.totalXp) : null;
  const number = new Intl.NumberFormat(language);
  const stats = [
    ["flame", "day_streak", progress.available ? progress.streak : null],
    ["lightning", "total_xp", progress.available ? progress.totalXp : null],
    ["book-open", "pg_lessons_done", progress.available || progress.completedLessonIds.length ? progress.completedLessonIds.length : null],
    ["cards", "pg_saved_words", cards.status === "ready" ? cards.data.length : null],
  ] as const;

  return <section className="lugani-personal" aria-label={t("profile")}>
    <motion.div initial={reduced ? false : { opacity: .8, y: 6 }} animate={{ opacity: 1, y: 0 }}
      transition={reduced ? settled : luganiMotion.page}>
      <Card className="personal-identity">
        <div className="personal-cover" aria-hidden="true">
          <span className="personal-cover-mark"><img src={`/assets/lugani/emblem${isDark ? "-dark" : ""}.svg`} alt="" /></span>
          <span className="personal-cover-orbit" />
          <svg className="personal-cover-art" viewBox="0 0 252 120" focusable="false">
            <path fill="var(--l-speaking-bg)" d="M29 58Q61 38 95 58V104Q61 88 29 106ZM95 58Q128 38 161 58V106Q128 88 95 104Z" />
            <path fill="none" stroke="var(--l-speaking)" strokeWidth="3" strokeLinecap="round"
              d="M29 58Q61 38 95 58Q128 38 161 58V106Q128 88 95 104Q61 88 29 106ZM95 58V104M41 69Q60 62 80 69M41 81Q60 74 80 81M108 70Q127 62 147 69M108 82Q127 74 147 81" />
            <path fill="var(--l-action-fill)" d="M142 16H194Q203 16 203 25V48Q203 57 194 57H176L163 69V57H142Q133 57 133 48V25Q133 16 142 16Z" />
            <path stroke="var(--l-on-action)" strokeWidth="3.5" strokeLinecap="round" d="M149 32H186M149 43H174" />
            <path fill="var(--l-chat)" d="M209 74L244 63L225 99L222 83Z" />
            <circle fill="var(--l-success)" cx="110" cy="27" r="4" />
            <circle fill="var(--l-action)" cx="52" cy="26" r="3" />
            <path stroke="var(--l-success)" strokeWidth="3" strokeLinecap="round" d="M181 88V102M174 95H188" />
          </svg>
        </div>
        <div className="personal-bio">
          <div className="personal-portrait"><ProfileIdentity name={name} /></div>
          <div className="personal-name">
            <h1 dir="auto">{name ?? (isGuest ? profileCopy(language, "guest") : t("profile"))}</h1>
            <div className="personal-details">
              <Link to="/settings?section=learning" title={t("target_language")} aria-label={`${t("target_language")}: ${languageName}`}>
                <LuganiIcon name="globe" />{languageName}
              </Link>
              {level && <span><LuganiIcon name="lightning" />{t(level.toLowerCase().replace("-", "_"))}</span>}
            </div>
          </div>
          <div className="personal-actions">
            {!isGuest && token && <EditProfile name={user?.name ?? ""} onSaved={() => setSaved(true)} />}
            <Button asChild variant="outline"><Link to="/settings"><LuganiIcon name="gear" />{t("settings")}</Link></Button>
          </div>
          {saved && <p className="personal-saved" role="status">{t("settings_saved")}</p>}
          {isGuest && <p className="personal-guest">{profileCopy(language, "guestHelp")}</p>}
        </div>
      </Card>
    </motion.div>
    <section className="personal-summary" aria-labelledby="personal-summary">
      <header className="personal-section-head">
        <h2 id="personal-summary">{profileCopy(language, "summary")}</h2>
        <Button asChild variant="plain" className="lugani-text-link"><Link to="/progress">
          {t("pg_view")}<LuganiIcon name="arrow-right" className="lugani-directional" />
        </Link></Button>
      </header>
      <dl className="personal-stats">
        {stats.map(([icon, label, value]) => <div key={label}>
          <LuganiIcon name={icon} />
          <dt>{t(label)}</dt>
          <dd>{value === null ? <small>{t("pg_unavailable")}</small> : number.format(value)}</dd>
        </div>)}
      </dl>
    </section>
    <MilestonePreview statuses={statuses} onViewAll={() => navigate("/progress?tab=achievements")} />
  </section>;
}
