import { useEffect, useState } from "react";
import { motion } from "motion/react";
import { Button } from "../components/ui/button";
import { Card, CardLink } from "../components/ui/card";
import { Progress } from "../components/ui/progress";
import { Skeleton } from "../components/ui/skeleton";
import { Tooltip } from "../components/ui/tooltip";
import { luganiMotion, useLuganiMotion } from "../design/motion";
import { Link } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useLanguage } from "../context/LanguageContext";
import { useTargetLanguage } from "../context/TargetLanguageContext";
import { useProgress } from "../context/ProgressContext";
import { loadLessonCatalog } from "../utils/lessonCatalog";
import type { LessonCatalog } from "../utils/lessonCatalog";
import { checkpointProgress } from "../utils/lessonCheckpoint";
import { getUserProgressKey } from "../utils/userKey";
import { artUrl, lessonArt, nextLearningLesson, todayCompletionCount } from "../utils/learningOverview";
import { targetLanguageTtsLocale } from "../utils/targetLanguage";
import { dailyPhrase } from "../utils/dailyPhrase";
import { LuganiIcon } from "../components/common/LuganiIcon";
import { playFeedback, stopFeedback } from "../utils/soundService";

export function DashboardPage() {
  const { user, isGuest, token } = useAuth();
  const { t, language } = useLanguage();
  const { targetLanguage } = useTargetLanguage();
  const { progress } = useProgress();
  const reduced = useLuganiMotion();
  const [catalog, setCatalog] = useState<{ language: string; catalog: LessonCatalog }>();

  useEffect(() => {
    let active = true;
    void loadLessonCatalog(targetLanguage).then(catalog => {
      if (active) setCatalog({ language: targetLanguage, catalog });
    });
    return () => { active = false; };
  }, [targetLanguage]);

  const loaded = catalog?.language === targetLanguage;
  const lessons = loaded ? catalog.catalog.lessons : [];
  const completed = progress.completedLessonIds;
  const owner = getUserProgressKey(user, isGuest, token);
  const { next, resume } = nextLearningLesson(lessons, completed, owner);
  const allComplete = lessons.length > 0 && lessons.every(lesson => completed.includes(lesson.id));
  const status = !loaded ? "loading" : allComplete ? "course_complete" : lessons.length ? "no_unlocked_lessons" : "no_lessons_title";
  const percent = resume ? checkpointProgress(owner, resume) : 0;
  const art = allComplete ? "trophy" : lessonArt(next);
  const today = progress.available ? todayCompletionCount(progress.lessonCompletionDates) : undefined;
  const [phrase, english, turkish] = dailyPhrase(targetLanguage, art);
  const name = !isGuest ? user?.name?.trim().split(/\s+/)[0] : undefined;
  const targetLocale = targetLanguageTtsLocale(targetLanguage);
  const canSpeak = typeof window.speechSynthesis !== "undefined";

  function listen() {
    stopFeedback();
    window.speechSynthesis.cancel();
    const message = new SpeechSynthesisUtterance(phrase);
    message.lang = targetLocale;
    message.rate = .86;
    window.speechSynthesis.speak(message);
  }

  return <section className="lugani-overview lugani-home">
    <div className="lugani-overview-title">
      <h1>{name ? t("home_greeting").replace("{name}", () => name) : t("home")}</h1>
      <p>{t("home_subtitle")}</p>
    </div>
    <div className="lugani-home-grid">
      <div className="lugani-home-lead">
        <Card className="lugani-home-lesson" aria-labelledby="home-lesson-title">
          <div className="lugani-hero-copy">
            {next && <p className="lugani-lesson-meta">{t(resume ? "current_lesson" : "next_lesson")} · {next.duration} {t("min")}</p>}
            <h2 id="home-lesson-title" dir="auto" role={next ? undefined : "status"}>{next?.title ?? t(status)}</h2>
            {loaded && catalog.catalog.offline && <p className="lugani-muted">{t("offline_catalog")}</p>}
            {!loaded && <Skeleton className="lugani-loading-line" />}
            {next && <div className="lugani-progress-line">
              <Progress value={percent} aria-label={t("lesson_progress")} /><span>{percent}%</span>
            </div>}
          </div>
          <motion.img className="lugani-hero-art" src={artUrl(art)} alt=""
            initial={false} whileHover={reduced ? undefined : { y: -3 }}
            transition={luganiMotion.hover} />
          {loaded && <Button asChild><Link onClick={() => playFeedback(next ? "select" : "tap")}
            to={next ? `/lessons/${encodeURIComponent(next.id)}` : "/lessons"}>
            {t(next ? resume ? "continue_lesson" : completed.length === 0 ? "start_first_lesson" : "start_next_lesson" : "lessons")}
            <LuganiIcon name="arrow-right" className="lugani-directional" />
          </Link></Button>}
        </Card>
        <section className="lugani-home-practice" aria-labelledby="quick-practice">
          <h2 id="quick-practice">{t("quick_practice")}</h2>
          <div className="lugani-practice-tiles">
            <CardLink to="/pronunciation-practice" onClick={() => playFeedback("tap")}>
              <img src={artUrl("microphone")} alt="" /><div><strong>{t("practice_speaking")}</strong><span>{t("speaking_caption")}</span></div>
              <LuganiIcon name="arrow-right" className="lugani-directional" />
            </CardLink>
            <CardLink to="/flashcards" onClick={() => playFeedback("tap")}>
              <img src={artUrl("flashcards")} alt="" /><div><strong>{t("review_words")}</strong><span>{t("vocab_caption")}</span></div>
              <LuganiIcon name="arrow-right" className="lugani-directional" />
            </CardLink>
          </div>
        </section>
      </div>
      <div className="lugani-home-aside">
        <section className="lugani-daily" aria-labelledby="daily-goal">
          <div><h2 id="daily-goal"><LuganiIcon name="target" />{t("daily_goal")}</h2>
            {today !== undefined && <strong>{Math.min(today, 1)} / 1</strong>}</div>
          {today !== undefined ? <>
            <Progress max={1} value={Math.min(today, 1)} aria-label={t("daily_goal")} />
            <p>{t(today ? "daily_complete" : "daily_one_lesson")}</p>
          </> : <p>{t("daily_unavailable")}</p>}
        </section>
        <Card className="lugani-phrase" aria-labelledby="phrase-title">
          <div className="lugani-phrase-head">
            <h2 id="phrase-title">{t("phrase_of_day")}</h2>
            <Tooltip label={t("save_phrase")}>
              <Button asChild variant="ghost">
                <Link to="/flashcards" state={{ flashcardPhrase: phrase, translation: turkish, targetLanguage, owner }}
                  aria-label={t("save_phrase")} onClick={() => playFeedback("select")}><LuganiIcon name="bookmark-simple" /></Link>
              </Button>
            </Tooltip>
          </div>
          <blockquote><span aria-hidden="true">“</span><p dir="auto" lang={targetLocale}>{phrase}</p>
            {targetLanguage !== "English" && <small>{language === "tr" ? turkish : english}</small>}
          </blockquote>
          <Button variant="plain" className="lugani-listen" onClick={listen} disabled={!canSpeak}>
            <span className="lugani-listen-icon"><LuganiIcon name="speaker-high" /></span>
            <span className="lugani-wave" aria-hidden="true">{[4, 8, 16, 23, 12, 6, 15, 22, 13, 8, 4].map((height, index) =>
              <i key={index} style={{ blockSize: height }} />)}</span>{t("listen")}
          </Button>
          <Link className="lugani-try-chat" to="/ai-coach" state={{ practicePhrase: phrase, targetLanguage, owner }}>
            {t("try_in_chat")}<LuganiIcon name="arrow-right" className="lugani-directional" />
          </Link>
        </Card>
      </div>
    </div>
  </section>;
}
