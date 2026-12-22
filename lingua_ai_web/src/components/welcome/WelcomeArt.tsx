import { useEffect, useState } from "react";
import type { JSX } from "react";
import { AnimatePresence, motion } from "motion/react";
import { luganiMotion, settled, useLuganiMotion } from "../../design/motion";
import { useLanguage } from "../../context/LanguageContext";
import { welcomeCopy } from "./welcomeCopy";
import { SCENE_INTERVAL_MS } from "./entry";
import type { WelcomeCopyKey } from "./welcomeCopy";

/*
 * Original Lugani flat-vector scenes. Every fill is a theme token from
 * lugani-welcome.css so light and dark artwork are tuned separately rather
 * than inverted. Object-level drift uses CSS so it can be paused globally.
 */

function Spark({ x, y, s = 1, className = "w-spark" }: { x: number; y: number; s?: number; className?: string }) {
  return <path className={className} transform={`translate(${x} ${y}) scale(${s})`}
    d="M0 -11 C1.6 -3.2 3.2 -1.6 11 0 C3.2 1.6 1.6 3.2 0 11 C-1.6 3.2 -3.2 1.6 -11 0 C-3.2 -1.6 -1.6 -3.2 0 -11 Z" />;
}

function CafeScene() {
  return <>
    <ellipse className="w-shadow" cx="200" cy="280" rx="150" ry="13" />
    <rect className="w-wood" x="62" y="246" width="276" height="16" rx="8" />
    <g className="w-drift w-drift-slow">
      <rect className="w-paper" x="44" y="58" width="132" height="62" rx="22" />
      <path className="w-paper" d="M82 116 L74 140 L104 118 Z" />
      <text className="w-word" x="66" y="98">café</text>
      <circle className="w-orange" cx="156" cy="90" r="6" />
    </g>
    <g className="w-drift w-drift-alt">
      <rect className="w-blue-soft" x="244" y="40" width="112" height="52" rx="21" />
      <path className="w-blue-soft" d="M318 88 L330 108 L302 90 Z" />
      <circle className="w-blue" cx="278" cy="66" r="6" /><circle className="w-blue" cx="300" cy="66" r="6" /><circle className="w-blue" cx="322" cy="66" r="6" />
    </g>
    <g className="w-steam">
      <path className="w-steam-line" d="M184 150 C172 138 196 128 184 112" />
      <path className="w-steam-line" d="M210 146 C198 134 222 124 210 108" />
    </g>
    <ellipse className="w-paper" cx="198" cy="244" rx="78" ry="9" />
    <path className="w-orange" d="M146 166 H250 V198 C250 222 232 240 208 240 H188 C164 240 146 222 146 198 Z" />
    <path className="w-orange-line" d="M250 176 C276 176 276 214 248 214" />
    <ellipse className="w-coffee" cx="198" cy="167" rx="52" ry="8" />
    <path className="w-cream" d="M188 166 C188 160 198 160 198 166 C198 160 208 160 208 166 C208 172 198 175 198 175 C198 175 188 172 188 166 Z" />
    <g transform="rotate(7 312 206)"><g className="w-drift w-drift-slow">
      <rect className="w-paper" x="282" y="168" width="60" height="74" rx="10" />
      <rect className="w-sage" x="294" y="182" width="36" height="7" rx="3.5" />
      <rect className="w-line-fill" x="294" y="198" width="28" height="6" rx="3" />
      <rect className="w-line-fill" x="294" y="212" width="34" height="6" rx="3" />
      <rect className="w-line-fill" x="294" y="226" width="22" height="6" rx="3" />
    </g></g>
    <path className="w-sage" d="M78 246 C74 218 86 200 102 196 C104 214 98 232 84 246 Z" />
    <path className="w-sage-deep" d="M92 246 C96 226 110 214 126 214 C122 230 110 242 96 246 Z" />
    <Spark x={118} y={168} s={0.9} />
    <Spark x={354} y={140} s={0.7} />
  </>;
}

function SpeakingScene() {
  const bars = [18, 34, 52, 30, 64, 40, 22];
  return <>
    <ellipse className="w-shadow" cx="200" cy="280" rx="130" ry="12" />
    <g className="w-wave">
      {bars.map((h, i) => <rect key={`l${i}`} className="w-wave-bar w-orange" style={{ animationDelay: `${i * 90}ms` }}
        x={56 + i * 13} y={150 - h / 2} width="7" height={h} rx="3.5" />)}
      {bars.map((_, i) => <rect key={`r${i}`} className="w-wave-bar w-orange" style={{ animationDelay: `${(6 - i) * 90}ms` }}
        x={264 + i * 13} y={150 - bars[6 - i] / 2} width="7" height={bars[6 - i]} rx="3.5" />)}
    </g>
    <path className="w-ink-line" d="M146 140 C146 172 170 196 200 196 C230 196 254 172 254 140" />
    <rect className="w-ink" x="194" y="196" width="12" height="40" rx="4" />
    <rect className="w-ink" x="158" y="234" width="84" height="14" rx="7" />
    <rect className="w-lavender" x="166" y="64" width="68" height="112" rx="34" />
    <path className="w-lavender-line" d="M180 98 H220 M180 118 H220 M180 138 H220" />
    <rect className="w-lavender-deep" x="166" y="150" width="68" height="10" />
    <g className="w-drift w-drift-alt">
      <path className="w-blue-line" d="M286 104 C286 66 350 66 350 104" />
      <rect className="w-blue" x="276" y="96" width="20" height="34" rx="10" />
      <rect className="w-blue" x="340" y="96" width="20" height="34" rx="10" />
    </g>
    <g className="w-drift w-drift-slow">
      <rect className="w-paper" x="36" y="40" width="104" height="50" rx="20" />
      <path className="w-paper" d="M66 86 L58 106 L86 88 Z" />
      <rect className="w-line-fill" x="54" y="58" width="48" height="7" rx="3.5" />
      <rect className="w-orange-soft" x="54" y="71" width="68" height="7" rx="3.5" />
    </g>
    <Spark x={110} y={214} s={0.8} />
    <Spark x={318} y={214} s={0.6} className="w-spark w-spark-blue" />
  </>;
}

function VocabularyScene() {
  return <>
    <ellipse className="w-shadow" cx="200" cy="282" rx="150" ry="12" />
    <g transform="rotate(-9 168 78)"><g className="w-drift w-drift-slow">
      <rect className="w-sage-soft" x="116" y="42" width="104" height="70" rx="14" />
      <text className="w-word w-word-sage" x="138" y="86">hola</text>
    </g></g>
    <g transform="rotate(8 248 92)"><g className="w-drift w-drift-alt">
      <rect className="w-apricot" x="196" y="56" width="104" height="70" rx="14" />
      <text className="w-word w-word-orange" x="216" y="100">merci</text>
    </g></g>
    <path className="w-paper" d="M74 148 C120 136 166 140 198 156 V268 C166 252 120 248 74 260 Z" />
    <path className="w-paper-shade" d="M202 156 C234 140 280 136 326 148 V260 C280 248 234 252 202 268 Z" />
    <rect className="w-ink" x="197" y="154" width="6" height="116" rx="3" />
    <path className="w-line-stroke" d="M96 172 C126 166 154 167 178 176 M96 192 C126 186 154 187 178 196 M96 212 C120 207 140 207 160 213" />
    <path className="w-line-stroke" d="M222 176 C246 167 274 166 304 172 M222 196 C246 187 274 186 304 192 M222 216 C246 207 268 206 290 211" />
    <path className="w-orange" d="M282 146 V196 L272 186 L262 196 V150 Z" />
    <g transform="rotate(-38 330 214)"><g className="w-drift w-drift-slow">
      <rect className="w-amber" x="286" y="206" width="76" height="16" rx="3" />
      <rect className="w-lavender" x="356" y="206" width="14" height="16" rx="4" />
      <path className="w-wood" d="M286 206 L266 214 L286 222 Z" />
      <path className="w-ink" d="M272 211.5 L266 214 L272 216.5 Z" />
    </g></g>
    <Spark x={88} y={108} s={0.85} />
    <Spark x={340} y={60} s={0.6} className="w-spark w-spark-blue" />
  </>;
}

function JourneyScene() {
  return <>
    <ellipse className="w-shadow" cx="200" cy="282" rx="140" ry="12" />
    <path className="w-route" d="M64 250 C110 236 120 196 164 210 C208 224 230 186 262 178 C300 168 320 120 344 92" />
    <g className="w-drift w-drift-alt">
      <path className="w-paper" d="M318 66 L378 44 L356 104 L344 82 Z" />
      <path className="w-paper-shade" d="M344 82 L378 44 L332 76 Z" />
    </g>
    <circle className="w-blue-soft" cx="200" cy="148" r="74" />
    <path className="w-sage" d="M154 98 C176 88 196 96 194 114 C192 130 170 128 164 144 C158 160 138 152 136 136 C134 120 140 104 154 98 Z" />
    <path className="w-sage" d="M214 152 C236 144 262 152 258 176 C254 196 230 206 216 194 C204 184 200 158 214 152 Z" />
    <path className="w-sage" d="M222 92 C236 88 248 96 244 108 C238 118 222 112 222 92 Z" />
    <ellipse className="w-blue-line-thin" cx="200" cy="148" rx="30" ry="74" />
    <path className="w-blue-line-thin" d="M126 148 H274" />
    <path className="w-ink-line" d="M118 150 C118 196 154 232 200 232 C246 232 282 196 282 150" />
    <rect className="w-ink" x="194" y="232" width="12" height="16" rx="3" />
    <rect className="w-ink" x="166" y="246" width="68" height="12" rx="6" />
    <g className="w-drift w-drift-slow">
      <path className="w-paper" d="M40 206 L74 196 L106 208 L106 266 L74 254 L40 266 Z" />
      <path className="w-apricot" d="M74 196 L106 208 L106 266 L74 254 Z" />
      <path className="w-route w-route-small" d="M50 248 C62 230 82 238 96 220" />
    </g>
    <circle className="w-orange" cx="164" cy="210" r="8" />
    <circle className="w-orange" cx="262" cy="178" r="8" />
    <Spark x={110} y={70} s={0.75} />
  </>;
}

export function ReadyArt() {
  return <svg className="welcome-art-svg" viewBox="0 0 400 300" aria-hidden="true" focusable="false">
    <ellipse className="w-shadow" cx="200" cy="268" rx="150" ry="12" />
    <path className="w-sage-soft" d="M40 262 C90 196 160 174 220 186 C280 198 330 222 360 262 Z" />
    <path className="w-route" d="M82 258 C120 236 150 226 176 214 C196 204 208 176 238 156" />
    <circle className="w-orange" cx="120" cy="240" r="8" />
    <circle className="w-orange" cx="176" cy="214" r="8" />
    <rect className="w-ink" x="236" y="70" width="8" height="122" rx="4" />
    <path className="w-orange w-flag" d="M244 76 C270 66 290 90 318 80 V128 C290 138 270 114 244 124 Z" />
    <ellipse className="w-ink" cx="240" cy="192" rx="18" ry="5" />
    <Spark x={110} y={110} s={1} />
    <Spark x={330} y={170} s={0.8} className="w-spark w-spark-blue" />
    <Spark x={170} y={74} s={0.6} />
  </svg>;
}

const WELCOME_SCENES: { id: string; label: WelcomeCopyKey; Scene: () => JSX.Element }[] = [
  { id: "cafe", label: "scene1", Scene: CafeScene },
  { id: "speaking", label: "scene2", Scene: SpeakingScene },
  { id: "vocabulary", label: "scene3", Scene: VocabularyScene },
  { id: "journey", label: "scene4", Scene: JourneyScene },
];

function useDocumentVisible() {
  const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState !== "hidden");
  useEffect(() => {
    const update = () => setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return visible;
}

/** Rotating illustration stage with an accessible pause control and scene picker. */
export function WelcomeArt() {
  const reduced = useLuganiMotion();
  const { language } = useLanguage();
  const visible = useDocumentVisible();
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const running = !reduced && !paused && visible;

  useEffect(() => {
    if (!running) return;
    const timer = window.setTimeout(() => setIndex(i => (i + 1) % WELCOME_SCENES.length), SCENE_INTERVAL_MS);
    return () => window.clearTimeout(timer);
  }, [running, index]);

  const scene = WELCOME_SCENES[index]!;
  const label = welcomeCopy(language, scene.label);
  return <figure className="welcome-art" data-animating={running} aria-roledescription="carousel" aria-label={welcomeCopy(language, "artLabel")}>
    <div className="welcome-art-frame">
      <AnimatePresence initial={false} mode="popLayout">
        <motion.svg key={scene.id} className="welcome-art-svg" viewBox="0 0 400 300" role="img" aria-label={label}
          initial={reduced ? false : { opacity: 0, x: 18, scale: 0.985 }} animate={{ opacity: 1, x: 0, scale: 1 }}
          exit={reduced ? { opacity: 0, transition: settled } : { opacity: 0, x: -18, scale: 0.985 }}
          transition={reduced ? settled : { duration: 0.6, ease: luganiMotion.page.ease }}>
          <scene.Scene />
        </motion.svg>
      </AnimatePresence>
    </div>
    <figcaption className="welcome-art-caption">
      <span aria-live={running ? "off" : "polite"}>{label}</span>
      <span className="welcome-art-controls">
        {WELCOME_SCENES.map((item, i) => <button key={item.id} type="button" className="welcome-dot" aria-current={i === index ? "true" : undefined}
          aria-label={welcomeCopy(language, "showScene", { n: i + 1, total: WELCOME_SCENES.length })}
          onClick={() => setIndex(i)}><span /></button>)}
        {!reduced && <button type="button" className="welcome-pause" aria-pressed={paused}
          aria-label={welcomeCopy(language, paused ? "playArt" : "pauseArt")} onClick={() => setPaused(p => !p)}>
          {paused
            ? <svg viewBox="0 0 256 256" aria-hidden="true"><path d="M80 48 L208 128 L80 208 Z" /></svg>
            : <svg viewBox="0 0 256 256" aria-hidden="true"><rect x="64" y="48" width="44" height="160" rx="12" /><rect x="148" y="48" width="44" height="160" rx="12" /></svg>}
        </button>}
      </span>
    </figcaption>
  </figure>;
}
