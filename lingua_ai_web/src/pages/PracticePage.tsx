import { Link } from "react-router-dom";
import { LuganiIcon } from "../components/common/LuganiIcon";
import type { LuganiIconName } from "../components/common/LuganiIcon";
import { Button } from "../components/ui/button";
import { Card, CardLink } from "../components/ui/card";
import { useLanguage } from "../context/LanguageContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { dailyPhrase } from "../utils/dailyPhrase";
import { playFeedback } from "../utils/soundService";
import { targetLanguageCode } from "../utils/targetLanguage";
import "../lugani-practice.css";

const studio = "/pronunciation-practice";
const activities: { path: string; label: string; description: string; icon: LuganiIconName; skill: string }[] = [
  { path: studio, label: "pronunciation_practice", description: "practice_voice_body", icon: "microphone", skill: "speaking" },
  { path: "/ai-coach", label: "ai_coach", description: "practice_coach_body", icon: "chat-circle-dots", skill: "chat" },
  { path: "/writing", label: "writing_practice", description: "practice_writing_body", icon: "pencil-line", skill: "writing" },
  { path: "/flashcards", label: "flashcards", description: "practice_cards_body", icon: "cards", skill: "cards" },
];

export function PracticePage() {
  const { t, language } = useLanguage();
  const { targetLanguage } = useTargetLanguage();
  const code = targetLanguageCode(targetLanguage);
  const [phrase, english, turkish] = dailyPhrase(targetLanguage, "microphone");
  const translation = language === "tr" ? turkish : english;
  return (
    <section className="practice-hub">
      <header className="practice-heading">
        <div><h1>{t("practice")}</h1><p>{t("practice_intro")}</p></div>
        <span className="practice-language"><LuganiIcon name="globe" />{new Intl.DisplayNames([language], { type: "language" }).of(code)}</span>
      </header>
      <div className="practice-composition">
        <Card className="practice-feature">
          <div className="practice-feature-copy">
            <span className="practice-kicker"><LuganiIcon name="microphone" />{t("pronunciation_practice")}</span>
            <h2>{t("practice_feature")}</h2>
            <p>{t("practice_feature_body")}</p>
            <Button asChild><Link to={studio} onClick={() => playFeedback("select")}>{t("practice_start")}<LuganiIcon className="practice-directional" name="arrow-right" /></Link></Button>
          </div>
          <img alt="" src="/assets/lugani/art/microphone.webp" />
        </Card>
        <Card className="practice-daily">
          <span className="practice-kicker"><LuganiIcon name="chat-circle-dots" />{t("practice_daily")}</span>
          <blockquote lang={code} dir={code === "ar" ? "rtl" : "ltr"}>{phrase}</blockquote>
          {translation !== phrase && code !== "en" && <p dir="auto">{translation}</p>}
          {language === "tr" && code === "en" && <p dir="auto">{turkish}</p>}
        </Card>
        <section className="practice-modes" aria-labelledby="practice-modes-title">
          <h2 id="practice-modes-title">{t("practice_modes")}</h2>
          <div className="practice-mode-list">
            {activities.map(({ path, label, description, icon, skill }) => (
              <CardLink key={path} to={path} className="practice-mode" data-skill={skill} onClick={() => playFeedback("select")}>
                <span className="practice-mode-icon"><LuganiIcon name={icon} /></span>
                <span><strong>{t(label)}</strong><span>{t(description)}</span></span>
                <LuganiIcon className="practice-directional" name="arrow-right" />
              </CardLink>
            ))}
          </div>
        </section>
        <aside className="practice-tip">
          <span className="practice-tip-icon"><LuganiIcon name="speaker-high" /></span>
          <div><h2>{t("practice_tip_title")}</h2><p>{t("practice_tip_body")}</p></div>
        </aside>
      </div>
    </section>
  );
}
