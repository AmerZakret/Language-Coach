import { ArrowRight, AudioLines, CreditCard, MessageCircle, PenLine } from "lucide-react";
import { Link } from "react-router-dom";
import { useLanguage } from "../context/LanguageContext";

const activities = [
  { path: "/pronunciation-practice", label: "pronunciation_practice", icon: AudioLines },
  { path: "/ai-coach", label: "ai_coach", icon: MessageCircle },
  { path: "/writing", label: "writing_practice", icon: PenLine },
  { path: "/flashcards", label: "flashcards", icon: CreditCard },
];

export function PracticePage() {
  const { t } = useLanguage();
  return (
    <section className="lugani-reading">
      <h1>{t("practice")}</h1>
      <ul className="lugani-rows">
        {activities.map(({ path, label, icon: Icon }) => (
          <li key={path}>
            <Link to={path}><Icon aria-hidden="true" size={22} /><span>{t(label)}</span><ArrowRight aria-hidden="true" size={18} /></Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
