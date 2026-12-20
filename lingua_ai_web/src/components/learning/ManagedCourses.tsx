import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { useLanguage } from "../../context/LanguageContext";
import { useNetwork } from "../../context/NetworkContext";
import { useTargetLanguage } from "../../context/TargetLanguageContext";
import { Accordion, AccordionContent, AccordionHeader, AccordionItem, AccordionTrigger } from "../ui/accordion";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "../ui/dialog";
import { Button } from "../ui/button";
import { LuganiIcon } from "../common/LuganiIcon";
import { artUrl } from "../../utils/learningOverview";
import {
  activityUrl, attemptHistory, enrollCourse, formatScore, learningCatalog,
  type Course, type CourseUnit, type HistoryEntry, type Localized,
} from "../../api/learningApi";
import { lessonLanguageCode } from "../../utils/lessonLanguage";
import { getUserProgressKey } from "../../utils/userKey";
import { readTimelineCache, writeTimelineCache } from "../../utils/timelineCache";

function cachedCourses(key: string): Course[] {
  try {
    const data: unknown = JSON.parse(readTimelineCache(key) ?? "null");
    return Array.isArray(data) ? data : [];
  } catch { return []; }
}

export function ManagedCourses() {
  const { user, isGuest, token } = useAuth();
  const { targetLanguage } = useTargetLanguage();
  const { isOffline } = useNetwork();
  const [revision, setRevision] = useState(0);
  const scope = targetLanguage + ":" + revision;
  const cacheKey = JSON.stringify(["learning_catalog_v1", getUserProgressKey(user, isGuest, token), targetLanguage]);
  const [loaded, setLoaded] = useState<{ scope: string; courses: Course[] }>();
  useEffect(() => {
    if (!token || isOffline) return;
    let active = true;
    void learningCatalog(lessonLanguageCode(targetLanguage)).then(courses => {
      if (active && Array.isArray(courses)) {
        setLoaded({ scope, courses });
        try { writeTimelineCache(cacheKey, JSON.stringify(courses)); } catch { /* Browsing still works online. */ }
      }
    }).catch(() => { if (active) setLoaded({ scope, courses: [] }); });
    return () => { active = false; };
  }, [cacheKey, scope, targetLanguage, token, isOffline]);

  if (!token) return null;
  const courses = isOffline ? cachedCourses(cacheKey) : loaded?.scope === scope ? loaded.courses : [];
  return <>{courses.map(course =>
    <ManagedCourse key={course.id} course={course} offline={isOffline} refresh={() => setRevision(n => n + 1)} />)}</>;
}

function ManagedCourse({ course, offline, refresh }: { course: Course; offline: boolean; refresh: () => void }) {
  const { t, language } = useLanguage();
  const display = (value: Localized) => language === "tr" ? value.tr ?? value.en : value.en;
  const [open, setOpen] = useState<string[]>(() => [course.next?.unitId ?? course.units[0]?.id].filter(Boolean));
  const [skipUnit, setSkipUnit] = useState<CourseUnit>();
  const [history, setHistory] = useState<HistoryEntry[]>();
  const [historyMore, setHistoryMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const gate = useRef(false);

  async function run(operation: () => Promise<void>) {
    if (offline || gate.current) return;
    gate.current = true;
    setError(false);
    setBusy(true);
    try { await operation(); } catch { setError(true); }
    finally { gate.current = false; setBusy(false); }
  }

  function historyPage(before?: string) {
    void run(async () => {
      const entries = await attemptHistory(course.id, before);
      setHistory(previous => before ? [...previous ?? [], ...entries] : entries);
      setHistoryMore(entries.length === 30);
    });
  }

  return <section className="lugani-managed-course">
    <div className="lugani-managed-heading">
      <div><h2 dir="auto">{display(course.title)}</h2>{course.passed && <p>{t("learning_course_passed")}</p>}</div>
      {course.canEnroll && <Button disabled={offline || busy} onClick={() => void run(async () => {
        await enrollCourse(course.id);
        refresh();
      })}>{t("learning_enroll")}</Button>}
      {course.enrolled && <Button variant="outline" disabled={offline || busy} onClick={() => history ? setHistory(undefined) : historyPage()}>
        {t("learning_history")}
      </Button>}
    </div>
    {!course.enrolled && !course.canEnroll && <p>{t("learning_enrollment_required")}</p>}
    {offline && <p role="status">{t("learning_online")}</p>}
    {error && <p role="alert">{t("learning_failed")}</p>}
    {history && <div className="lugani-managed-history">
      {history.length === 0 ? <p>{t("learning_no_attempts")}</p> :
        <ul>{history.map(item => {
          const unit = course.units.find(unit => unit.id === item.unitId);
          const lesson = unit?.lessons.find(lesson => lesson.id === item.activityId);
          return <li key={item.id}><bdi>{lesson ? display(lesson.title) : t("learning_" + item.kind)}</bdi>
            {" · "}{formatScore(item.result.basisPoints)}{" · "}{t(item.result.passed ? "learning_passed" : "learning_try_again")}</li>;
        })}</ul>}
      {historyMore && <Button variant="outline" disabled={busy || offline} onClick={() => historyPage(history.at(-1)?.id)}>
        {t("learning_more")}
      </Button>}
    </div>}
    <Accordion type="multiple" value={open} onValueChange={setOpen} className="lugani-units"
      dir={document.documentElement.dir === "rtl" ? "rtl" : "ltr"}>
      {course.units.map((unit, index) => <AccordionItem key={unit.id} value={unit.id} className="lugani-unit"
        data-state={unit.passedVia ? "done" : unit.available ? "active" : "locked"} data-open={open.includes(unit.id)}>
        <AccordionHeader asChild><h3 className="lugani-unit-heading"><AccordionTrigger className="lugani-unit-toggle">
          <img src={artUrl(unit.passedVia ? "trophy" : unit.illustration)} alt="" />
          <span className="lugani-unit-copy"><span className="lugani-unit-number">{t("unit_number").replace("{number}", String(index + 1))}</span>
            <strong dir="auto">{display(unit.title)}</strong></span>
          <span className="lugani-unit-status">
            <span>{unit.completedCount} / {unit.lessons.length}</span>
            {unit.passedVia && <span>{t(unit.passedVia === "skip" ? "learning_assessed" : "learning_passed")}</span>}
            {!unit.available && <span><LuganiIcon name="lock-simple" />{t("locked")}</span>}
          </span>
          <LuganiIcon name="caret-down" className="lugani-unit-caret" />
        </AccordionTrigger></h3></AccordionHeader>
        <AccordionContent open={open.includes(unit.id)}>
          <div className="lugani-unit-rows">
            <p dir="auto">{display(unit.description)}</p>
            {!!unit.missingUnits.length && <p className="lugani-lock-note">{t("learning_requires")}{" "}
              {course.units.filter(item => unit.missingUnits.includes(item.id)).map(item => display(item.title)).join(", ")}
            </p>}
            <ol className="lugani-path">{unit.lessons.map(lesson =>
              <li key={lesson.id} data-done={lesson.passed} data-current={course.next?.lessonId === lesson.id}>
                <div className="lugani-path-node"><LuganiIcon name={lesson.passed ? "check" : lesson.available ? "book-open" : "lock-simple"} /></div>
                <div className="lugani-path-row">
                  <div><strong dir="auto">{display(lesson.title)}</strong>
                    <p className="lugani-muted">{t(lesson.required ? "learning_required" : "learning_optional")}
                      {lesson.bestBasisPoints !== null && " · " + t("learning_best") + " " + formatScore(lesson.bestBasisPoints)}</p>
                    {lesson.progress && <p className="lugani-muted">{t("learning_answered").replace("{answered}", String(lesson.progress.answered)).replace("{total}", String(lesson.progress.total))}</p>}
                    {!!lesson.missingLessons.length && <p className="lugani-muted">{t("learning_requires")}{" "}
                      {unit.lessons.filter(item => lesson.missingLessons.includes(item.id)).map(item => display(item.title)).join(", ")}
                    </p>}
                  </div>
                  {lesson.available && !offline && <Button variant="outline" asChild><Link to={activityUrl(course.id, unit.id, "lesson", lesson.id)}>
                    {t(lesson.inProgress ? "continue" : lesson.passed ? "review" : "start")}
                  </Link></Button>}
                </div>
              </li>
            )}</ol>
            <div className="lugani-managed-actions">
              {unit.checkpoint.available && !offline
                ? <Button asChild><Link to={activityUrl(course.id, unit.id, "checkpoint")}>
                    {t("learning_checkpoint")}{unit.checkpoint.progress && ` · ${unit.checkpoint.progress.answered}/${unit.checkpoint.progress.total}`}
                  </Link></Button>
                : unit.available && !unit.checkpoint.available && <p>{t("learning_checkpoint_remaining").replace("{count}", String(unit.missingRequired.length))}</p>}
              {unit.skip?.available && !offline && <Dialog open={skipUnit?.id === unit.id} onOpenChange={value => setSkipUnit(value ? unit : undefined)}>
                <DialogTrigger asChild><Button variant="outline">
                  {t("learning_skip")}{unit.skip.progress && ` · ${unit.skip.progress.answered}/${unit.skip.progress.total}`}
                </Button></DialogTrigger>
                <DialogContent open={skipUnit?.id === unit.id}>
                  <DialogTitle>{t("learning_skip")}</DialogTitle>
                  <DialogDescription>{t("learning_skip_consequences")}</DialogDescription>
                  <div className="lugani-managed-actions">
                    <DialogClose asChild><Button variant="outline">{t("cancel")}</Button></DialogClose>
                    <Button asChild><Link to={activityUrl(course.id, unit.id, "skip")}>{t("start")}</Link></Button>
                  </div>
                </DialogContent>
              </Dialog>}
            </div>
          </div>
        </AccordionContent>
      </AccordionItem>)}
    </Accordion>
  </section>;
}
