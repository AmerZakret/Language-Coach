import { useId, useLayoutEffect, useMemo, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Button } from "../ui/button";
import { useLanguage } from "../../context/LanguageContext";
import { luganiMotion, settled, useLuganiMotion } from "../../design/motion";
import { playFeedback } from "../../utils/soundService";
import { ACTIVITY_RANGES, activitySeries, niceScale } from "../../utils/progressInsights";
import type { ActivityIndex, ActivityMetric, ActivityRange, Bucket } from "../../utils/progressInsights";

const HEIGHT = 196;
const PAD = { top: 12, bottom: 26, start: 30, end: 6 };


// A callback ref (re)attaches the observer whenever the plot mounts, including
// after loading or unavailable states where no plot node exists yet.
function useWidth() {
  const [node, ref] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(640);
  useLayoutEffect(() => {
    if (!node) return;
    const measure = () => setWidth(Math.max(240, Math.round(node.getBoundingClientRect().width)));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  return [ref, width] as const;
}

export function ActivityChart({ index }: { index: ActivityIndex }) {
  const { t, language } = useLanguage();
  const reduced = useLuganiMotion();
  const locale = language === "tr" ? "tr-TR" : "en-US";
  const number = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  const metrics = (["lessons", "reviews"] as const).filter(metric => index[metric] !== null);
  const [metric, setMetric] = useState<ActivityMetric>(metrics[0] ?? "lessons");
  const [range, setRange] = useState<ActivityRange>("30d");
  const [active, setActive] = useState<number>();
  const [ref, width] = useWidth();
  const id = useId();
  const effectiveMetric = index[metric] ? metric : metrics[0];
  const map = effectiveMetric ? index[effectiveMetric] : null;
  const buckets = useMemo(() => map ? activitySeries(map, range) : [], [map, range]);

  const total = buckets.reduce((sum, bucket) => sum + bucket.value, 0);
  const unitFor = (count: number) => t(effectiveMetric === "reviews"
    ? (count === 1 ? "pg_unit_review" : "pg_unit_reviews")
    : (count === 1 ? "pg_unit_lesson" : "pg_unit_lessons"));
  const unit = unitFor(total);
  const best = buckets.reduce<Bucket | undefined>((top, bucket) => !top || bucket.value > top.value ? bucket : top, undefined);
  const scale = niceScale(best?.value ?? 0);
  const monthly = range === "12m";
  const label = (bucket: Bucket, long = false) => bucket.start.toLocaleDateString(locale, monthly
    ? { month: long ? "long" : "short", ...(long ? { year: "numeric" } : {}) }
    : long ? { weekday: "short", day: "numeric", month: "short", year: "numeric" }
      : range === "7d" ? { weekday: "short" } : { day: "numeric", month: "short" });
  const valueText = (bucket: Bucket) => bucket.value ? `${number.format(bucket.value)} ${unitFor(bucket.value)}` : t("pg_no_record");
  const metricName = t(effectiveMetric === "reviews" ? "pg_metric_reviews" : "pg_metric_lessons");
  const rangeName = t(`pg_range_${range}`);
  const summary = total && best
    ? t("pg_chart_summary").replace("{metric}", metricName).replace("{range}", rangeName)
      .replace("{total}", number.format(total)).replace("{best}", `${label(best, true)} (${valueText(best)})`)
    : t("pg_chart_summary_empty").replace("{metric}", metricName).replace("{range}", rangeName);

  const plotWidth = width - PAD.start - PAD.end;
  const plotHeight = HEIGHT - PAD.top - PAD.bottom;
  const slot = buckets.length ? plotWidth / buckets.length : plotWidth;
  const barWidth = Math.max(2, Math.min(28, slot * (buckets.length > 40 ? .72 : .58)));
  const y = (value: number) => PAD.top + plotHeight - (value / scale.top) * plotHeight;
  const ticks = Array.from({ length: Math.round(scale.top / scale.step) + 1 }, (_, n) => n * scale.step);
  const labelEvery = monthly ? (width < 420 ? 2 : 1) : range === "7d" ? 1 : range === "30d" ? (width < 520 ? 7 : 5) : 15;
  // Time runs left to right in every locale; the plot is pinned to dir="ltr".
  const xFor = (position: number) => PAD.start + slot * position + slot / 2;

  function choose(position: number | undefined) {
    if (position === undefined || !buckets.length) return setActive(undefined);
    setActive(Math.max(0, Math.min(buckets.length - 1, position)));
  }
  function pointer(event: PointerEvent<SVGSVGElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - box.left - PAD.start;
    choose(Math.floor(x / slot));
  }
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    const current = active ?? buckets.length - 1;
    const next = event.key === "ArrowRight" ? current + 1 : event.key === "ArrowLeft" ? current - 1
      : event.key === "Home" ? 0 : event.key === "End" ? buckets.length - 1 : event.key === "Escape" ? undefined : NaN;
    if (Number.isNaN(next)) return;
    event.preventDefault();
    choose(next);
  }

  if (!metrics.length) return <section className="lugani-progress-card lugani-activity-card" aria-labelledby={`${id}-title`}>
    <h2 id={`${id}-title`}>{t("pg_activity")}</h2>
    <p className="lugani-progress-note">{t("pg_lessons_unavailable")}</p>
  </section>;

  const selected = active === undefined ? undefined : buckets[active];
  return <section className="lugani-progress-card lugani-activity-card" aria-labelledby={`${id}-title`}>
    <header className="lugani-progress-card-head lugani-activity-head">
      <div>
        <h2 id={`${id}-title`}>{t("pg_activity")}</h2>
        <p className="lugani-activity-total">
          <motion.strong key={`${effectiveMetric}-${range}`} initial={reduced ? false : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }} transition={reduced ? settled : luganiMotion.component}>
            {number.format(total)}</motion.strong>
          <span>{unit} · {rangeName}</span>
        </p>
      </div>
      <div className="lugani-activity-controls">
        {metrics.length > 1 && <div className="lugani-segmented" role="group" aria-label={t("pg_metric")}>
          {metrics.map(item => <Button key={item} variant="plain" aria-pressed={effectiveMetric === item}
            onClick={() => { setMetric(item); setActive(undefined); playFeedback("toggle"); }}>
            {t(item === "reviews" ? "pg_metric_reviews" : "pg_metric_lessons")}</Button>)}
        </div>}
        <div className="lugani-segmented" role="group" aria-label={t("pg_range")}>
          {ACTIVITY_RANGES.map(item => <Button key={item} variant="plain" aria-pressed={range === item}
            onClick={() => { setRange(item); setActive(undefined); playFeedback("toggle"); }}>{t(`pg_range_${item}`)}</Button>)}
        </div>
      </div>
    </header>
    {metrics.length < 2 && <p className="lugani-progress-note">{t(index.reviews ? "pg_lessons_unavailable" : "pg_reviews_unavailable")}</p>}
    <div ref={ref} className="lugani-chart" dir="ltr" tabIndex={0} role="group" aria-roledescription="chart"
      aria-label={summary} aria-describedby={`${id}-table`} onKeyDown={keys} onBlur={() => choose(undefined)}>
      <svg width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} aria-hidden="true"
        onPointerMove={pointer} onPointerDown={pointer} onPointerLeave={event => { if (event.pointerType === "mouse") choose(undefined); }}>
        {ticks.map(tick => <g key={tick} className="lugani-chart-grid">
          <line x1={PAD.start} x2={width - PAD.end} y1={y(tick)} y2={y(tick)} />
          <text x={PAD.start - 8} y={y(tick) + 4} textAnchor="end">{number.format(tick)}</text>
        </g>)}
        <AnimatePresence initial={false} mode="popLayout">
          <motion.g key={`${effectiveMetric}-${range}`} initial={reduced ? false : { opacity: 0 }} animate={{ opacity: 1 }}
            exit={reduced ? undefined : { opacity: 0 }} transition={reduced ? settled : { duration: .32 }}>
            {buckets.map((bucket, position) => {
              const height = Math.max(0, y(0) - y(bucket.value));
              const x = xFor(position) - barWidth / 2;
              return <g key={bucket.key} data-active={position === active} data-today={bucket.today}>
                {position === active && <rect className="lugani-chart-focus" x={xFor(position) - slot / 2} y={PAD.top}
                  width={slot} height={plotHeight} rx={6} />}
                {bucket.value > 0
                  ? <motion.rect className="lugani-chart-bar" x={x} width={barWidth} rx={Math.min(6, barWidth / 2)}
                    initial={reduced ? false : { y: y(0), height: 0 }} animate={{ y: y(bucket.value), height }}
                    transition={reduced ? settled : { duration: .38, ease: [0.22, 0.72, 0.2, 1], delay: Math.min(.2, position * .006) }} />
                  : <rect className="lugani-chart-empty" x={x} y={y(0) - 2} width={barWidth} height={2} rx={1} />}
                {position % labelEvery === (buckets.length - 1) % labelEvery &&
                  <text className="lugani-chart-label" x={xFor(position)} y={HEIGHT - 8} textAnchor="middle">{label(bucket)}</text>}
              </g>;
            })}
          </motion.g>
        </AnimatePresence>
        <line className="lugani-chart-axis" x1={PAD.start} x2={width - PAD.end} y1={y(0)} y2={y(0)} />
      </svg>
      <AnimatePresence>
        {selected && <motion.div className="lugani-chart-tooltip" key="tip" aria-hidden="true"
          style={{ left: Math.min(width - 150, Math.max(0, xFor(active!) - 75)) }}
          initial={reduced ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
          transition={reduced ? settled : luganiMotion.hover}>
          <span>{label(selected, true)}</span><strong>{valueText(selected)}</strong>
        </motion.div>}
      </AnimatePresence>
    </div>
    <p className="sr-only" aria-live="polite">{selected ? `${label(selected, true)}: ${valueText(selected)}` : ""}</p>
    {total === 0 && <p className="lugani-progress-note">{t("pg_period_empty")}</p>}
    <div className="sr-only"><table id={`${id}-table`}>
      <caption>{summary}</caption>
      <tbody>{buckets.filter(bucket => bucket.value > 0).map(bucket =>
        <tr key={bucket.key}><th scope="row">{label(bucket, true)}</th><td>{valueText(bucket)}</td></tr>)}</tbody>
    </table></div>
  </section>;
}
