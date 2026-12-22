import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useLanguage } from "../../context/LanguageContext";
import { luganiMotion, settled, useLuganiMotion } from "../../design/motion";
import { heatmapWeeks } from "../../utils/progressInsights";
import type { ActivityIndex, HeatCell } from "../../utils/progressInsights";

const CELL = 14;
const GAP = 3;

export function ActivityHeatmap({ index, languageName }: { index: ActivityIndex; languageName: string }) {
  const { t, language } = useLanguage();
  const reduced = useLuganiMotion();
  const locale = language === "tr" ? "tr-TR" : "en-US";
  const number = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  const holder = useRef<HTMLDivElement>(null);
  const [weeks, setWeeks] = useState(26);
  useLayoutEffect(() => {
    const node = holder.current;
    if (!node) return;
    // Wide screens show up to a year; phones keep a readable quarter and scroll.
    const measure = () => setWeeks(Math.max(13, Math.min(53, Math.floor((node.clientWidth - 34) / (CELL + GAP)))));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const grid = useMemo(() => heatmapWeeks(index, weeks), [index, weeks]);
  const cells = grid.flat();
  const todayIndex = Math.max(0, cells.findIndex(cell => cell.today));
  const [focus, setFocus] = useState<number>();
  const [shown, setShown] = useState<number>();
  const position = focus ?? todayIndex;
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // Keep the newest weeks in view on narrow screens.
    const node = scroller.current;
    if (node) node.scrollLeft = node.scrollWidth;
  }, [weeks]);

  const describe = (cell: HeatCell) => {
    const date = cell.date.toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    if (cell.future) return `${date}: ${t("pg_future")}`;
    const parts = [
      cell.lessons === null ? null : cell.lessons ? `${number.format(cell.lessons)} ${t(cell.lessons === 1 ? "pg_unit_lesson" : "pg_unit_lessons")}` : null,
      cell.reviews === null ? null : cell.reviews ? `${number.format(cell.reviews)} ${t(cell.reviews === 1 ? "pg_unit_review" : "pg_unit_reviews")}` : null,
    ].filter(Boolean);
    return `${date}${cell.today ? ` (${t("today")})` : ""}: ${parts.length ? parts.join(", ") : t("pg_no_record")}`;
  };

  function keys(event: KeyboardEvent<HTMLDivElement>) {
    const move = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }[event.key];
    if (move === undefined && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? todayIndex
      : Math.max(0, Math.min(cells.length - 1, position + move!));
    setFocus(next);
    setShown(next);
    holder.current?.querySelector<HTMLButtonElement>(`[data-cell="${next}"]`)?.focus();
  }

  const months = grid.map((week, column) => {
    const first = week.find(cell => cell.date.getDate() === 1);
    // The first column is labelled only when no month starts right after it.
    const lead = column === 0 && !grid.slice(1, 3).some(next => next.some(cell => cell.date.getDate() === 1));
    const cell = first ?? (lead ? week[0] : undefined);
    return cell ? { column, label: cell.date.toLocaleDateString(locale, { month: "short" }) } : null;
  }).filter((month): month is { column: number; label: string } => month !== null);
  const weekdays = [0, 2, 4].map(day => new Date(2024, 0, 1 + day).toLocaleDateString(locale, { weekday: "short" }));
  const detail = shown === undefined ? undefined : cells[shown];

  return <section className="lugani-progress-card lugani-heatmap-card" aria-labelledby="heatmap-title">
    <header className="lugani-progress-card-head">
      <div>
        <h2 id="heatmap-title">{t("pg_heatmap")}</h2>
        <p className="lugani-muted">{t("pg_heatmap_note").replace("{language}", languageName)}</p>
      </div>
      <div className="lugani-heat-legend" aria-label={`${t("pg_less")} – ${t("pg_more")}`}>
        <span>{t("pg_less")}</span>
        {[0, 1, 2, 3, 4].map(level => <i key={level} data-level={level} aria-hidden="true" />)}
        <span>{t("pg_more")}</span>
      </div>
    </header>
    {(index.lessons === null || index.reviews === null) && <p className="lugani-progress-note">
      {t(index.lessons === null ? "pg_lessons_unavailable" : "pg_reviews_unavailable")}</p>}
    <div ref={holder} className="lugani-heatmap" dir="ltr">
      <div ref={scroller} className="lugani-heatmap-scroll">
        <div className="lugani-heatmap-months" style={{ gridTemplateColumns: `repeat(${weeks}, ${CELL}px)` }} aria-hidden="true">
          {months.map(month => <span key={month.column} style={{ gridColumn: month.column + 1 }}>{month.label}</span>)}
        </div>
        <div className="lugani-heatmap-body">
          <div className="lugani-heatmap-days" aria-hidden="true">
            {weekdays.map(day => <span key={day}>{day}</span>)}
          </div>
          <div className="lugani-heatmap-grid" role="group" aria-label={t("pg_heatmap")} onKeyDown={keys}
            style={{ gridTemplateColumns: `repeat(${weeks}, ${CELL}px)` }}>
            {cells.map((cell, n) => <button key={cell.key} type="button" data-cell={n} data-level={cell.level}
              data-today={cell.today || undefined} data-future={cell.future || undefined}
              tabIndex={n === position ? 0 : -1} aria-label={describe(cell)} aria-pressed={shown === n}
              style={{ gridColumn: Math.floor(n / 7) + 1, gridRow: (n % 7) + 1 }}
              onFocus={() => setFocus(n)} onClick={() => setShown(shown === n ? undefined : n)}
              onMouseEnter={() => setShown(n)} />)}
          </div>
        </div>
      </div>
    </div>
    <div className="lugani-heat-detail" aria-live="polite">
      <AnimatePresence mode="wait" initial={false}>
        <motion.p key={detail?.key ?? "hint"} initial={reduced ? false : { opacity: 0, y: 3 }} animate={{ opacity: 1, y: 0 }}
          exit={reduced ? undefined : { opacity: 0 }} transition={reduced ? settled : luganiMotion.hover}>
          {detail ? describe(detail) : describe(cells[todayIndex])}
        </motion.p>
      </AnimatePresence>
    </div>
  </section>;
}
