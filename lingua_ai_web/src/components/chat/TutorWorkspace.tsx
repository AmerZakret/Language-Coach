import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { motion } from "motion/react";
import { Link } from "react-router-dom";
import type { ChatMessage } from "../../api/aiCoachApi";
import type { TargetLanguage } from "../../types/language";
import { targetLanguageCode, targetLanguageTtsLocale } from "../../utils/targetLanguage";
import { playFeedback, stopFeedback } from "../../utils/soundService";
import { luganiMotion, settled, useLuganiMotion } from "../../design/motion";
import { LuganiIcon } from "../common/LuganiIcon";
import type { LuganiIconName } from "../common/LuganiIcon";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { ReportAction } from "../ReportAction";
import { FlashcardsPage } from "../../pages/FlashcardsPage";
import { ChatText, CorrectionPreview } from "./TutorText";
import "../../lugani-tutor.css";

export type TutorMessage = ChatMessage & { correction?: string };
type SavedWord = { word: string; translation: string; pending: boolean };
const starters: [LuganiIconName, string, string, string][] = [
  ["chat-circle-dots", "Casual conversation", "Günlük sohbet", "intro"],
  ["pencil-line", "Check my grammar", "Dil bilgimi kontrol et", "grammar"],
  ["flame", "Order a coffee", "Kahve sipariş et", "coffee"],
  ["user", "Practice an interview", "İş görüşmesi yap", "interview"],
];

type Props = {
  t: (key: string) => string;
  language: string;
  target: TargetLanguage;
  owner: string;
  dark: boolean;
  messages: TutorMessage[];
  input: string;
  typing: boolean;
  historyLoading: boolean;
  offline: boolean;
  disabled: boolean;
  availabilityLoading: boolean;
  error: string | null;
  signedIn: boolean;
  captureSession: () => () => boolean;
  onInput: (value: string) => void;
  onSend: (value: string) => Promise<void>;
  onClear: () => Promise<void>;
  onRetry: () => Promise<void>;
  onAvailability: () => void;
};

export function TutorWorkspace(props: Props) {
  const { t, messages, input, typing, historyLoading, target, error, offline } = props;
  const reduced = useLuganiMotion();
  const locale = props.language === "tr" ? "tr" : "en";
  const code = targetLanguageCode(target);
  const language = new Intl.DisplayNames([locale], { type: "language" }).of(code) ?? code;
  const copy = (english: string, turkish: string) => locale === "tr" ? turkish : english;
  const mark = `/assets/lugani/emblem${props.dark ? "-dark" : ""}.svg`;
  const [sheet, setSheet] = useState<"history" | "learning" | "words" | "clear" | null>(null);
  const [phrase, setPhrase] = useState("");
  const [editor, setEditor] = useState<string | null>(null);
  const [words, setWords] = useState<SavedWord[]>([]);
  const [search, setSearch] = useState("");
  const [notice, setNotice] = useState("");
  const [latest, setLatest] = useState(false);
  const [newMessage, setNewMessage] = useState<string>();
  const transcript = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const pinned = useRef(true);
  const selected = useRef<{ id: string; text: string } | null>(null);
  const clearGuard = useRef<() => boolean>(() => false);
  const returnFocus = useRef<HTMLElement | null>(null);
  const onScreen = useRef(true);
  const availabilityBlocked = props.disabled || offline || !props.signedIn;
  const corrections = messages.flatMap((item, index) =>
    item.correction ? [{ index, original: item.message, corrected: item.correction }] : []);
  const scrollToLatest = (smooth = false) => {
    const view = transcript.current;
    if (!view) return;
    if (smooth && !reduced) view.scrollTo({ top: view.scrollHeight, behavior: "smooth" });
    else view.scrollTop = view.scrollHeight;
    pinned.current = true;
    setLatest(false);
  };

  useLayoutEffect(() => {
    const view = transcript.current;
    if (view && pinned.current) view.scrollTop = view.scrollHeight;
  }, [messages, typing, historyLoading, input]);

  useLayoutEffect(() => {
    const field = composer.current;
    if (!field) return;
    field.style.blockSize = "auto";
    field.style.blockSize = `${field.scrollHeight}px`;
  }, [input]);

  useEffect(() => {
    onScreen.current = true;
    const onSelection = () => {
      const selection = window.getSelection();
      const anchor = selection?.anchorNode?.parentElement?.closest<HTMLElement>("[data-tutor-text]");
      const focus = selection?.focusNode?.parentElement?.closest("[data-tutor-text]");
      const value = selection?.toString().trim();
      if (anchor && anchor === focus && transcript.current?.contains(anchor) && value) {
        selected.current = { id: anchor.dataset.tutorText ?? "", text: value };
      } else if (selection && !selection.isCollapsed) selected.current = null;
    };
    document.addEventListener("selectionchange", onSelection);
    return () => {
      onScreen.current = false;
      document.removeEventListener("selectionchange", onSelection);
      window.speechSynthesis?.cancel();
    };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(""), 3600);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  const open = (next: typeof sheet) => {
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSheet(next);
  };
  const afterEditor = useCallback((word?: SavedWord) => {
    setEditor(null);
    if (!word) return;
    setWords(previous => [...previous.filter(item => item.word !== word.word), word]);
    setNotice(t(word.pending ? "flashcard_changes_pending" : "flashcard_created"));
  }, [t]);
  const speak = (value: string) => {
    if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === "undefined") {
      setNotice(copy("Pronunciation is unavailable.", "Sesli okuma kullanılamıyor."));
      return;
    }
    stopFeedback();
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(value);
    utterance.lang = targetLanguageTtsLocale(target);
    utterance.onerror = event => {
      if (onScreen.current && !["canceled", "interrupted"].includes(event.error)) {
        setNotice(copy("Pronunciation is unavailable.", "Sesli okuma kullanılamıyor."));
      }
    };
    window.speechSynthesis.speak(utterance);
  };
  const copyText = async (value: string) => {
    const current = props.captureSession();
    try {
      await navigator.clipboard.writeText(value);
      if (current()) setNotice(copy("Copied", "Kopyalandı"));
    } catch {
      if (current()) setNotice(copy("Could not copy. Use your device’s text selection.", "Kopyalanamadı. Cihazının metin seçimini kullan."));
    }
  };
  const prepare = (value: string) => {
    if (value.length > 500) return;
    props.onInput(value);
    playFeedback("select");
    setSheet(null);
    requestAnimationFrame(() => composer.current?.focus());
  };
  const submission = (event?: FormEvent) => {
    event?.preventDefault();
    if (!input.trim() || input.length > 500 || typing || historyLoading || availabilityBlocked) return;
    if (pinned.current) scrollToLatest();
    setNewMessage(input.trim());
    void props.onSend(input.trim());
  };
  const composerKeys = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      if (!event.repeat) submission();
    }
  };
  const jump = (index: number) => {
    setSheet(null);
    window.setTimeout(() => {
      const message = transcript.current?.querySelector<HTMLElement>(`[data-tutor-index="${index}"]`);
      if (!message) return;
      pinned.current = false;
      message.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
      message.focus({ preventScroll: true });
    }, reduced ? 0 : 240);
  };
  const history = messages.flatMap((message, index) =>
    message.role === "user" && !message._id?.startsWith("pending:") &&
    message.message.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()) ? [{ index, message }] : []);
  const promptText = (id: string) => ({
    intro: copy(`Let's have a casual conversation in ${language}.`, `${language} dilinde günlük bir sohbet yapalım.`),
    grammar: copy(`Help me practice grammar in ${language}. Ask me to write a sentence first.`, `${language} dil bilgisi pratiği yapalım. Önce bir cümle yazmamı iste.`),
    coffee: copy(`Let's roleplay ordering a coffee in ${language}. You can play the barista.`, `${language} dilinde kahve siparişi verelim. Barista rolünü üstlen.`),
    interview: copy(`Let's practice a job interview in ${language}. Ask me one question at a time.`, `${language} dilinde iş görüşmesi pratiği yapalım. Her seferinde bir soru sor.`),
  })[id] ?? "";
  const explain = copy("Explain this phrase in context", "Bu ifadeyi bağlamıyla açıkla");
  const translate = copy("Translate this phrase", "Bu ifadeyi çevir");
  const wordsTitle = copy("Word tools", "Kelime araçları");
  const listTitle = copy("Conversation history", "Sohbet geçmişi");
  const learningTitle = copy("Learning notes", "Öğrenme notları");

  return <section className="tutor" aria-label={copy("Lugani tutor", "Lugani eğitmeni")}>
    <header className="tutor-header">
      <div><h1>{copy("Lugani tutor", "Lugani eğitmeni")}</h1>
        <p><LuganiIcon name="globe" />{language}</p></div>
      <div className="tutor-header-tools">
        <Button variant="ghost" title={listTitle} aria-label={listTitle} onClick={() => open("history")}><LuganiIcon name="chat-circle-dots" /></Button>
        <Button variant="ghost" title={learningTitle} aria-label={learningTitle} onClick={() => open("learning")}><LuganiIcon name="bookmark-simple" /></Button>
      </div>
    </header>
    <div className="tutor-body">
      <div className="tutor-transcript" ref={transcript} tabIndex={0} aria-label={copy("Conversation messages", "Sohbet mesajları")}
        onScroll={event => {
          const view = event.currentTarget;
          pinned.current = view.scrollHeight - view.scrollTop - view.clientHeight < 80;
          setLatest(!pinned.current && messages.length > 0);
        }}>
        <div className={messages.length || historyLoading || typing ? "tutor-reading" : "tutor-reading tutor-empty"}>
          {historyLoading && !messages.length && <div className="tutor-skeleton" role="status" aria-label={t("loading")}>
            <Skeleton /><Skeleton /><Skeleton />
          </div>}
          {!historyLoading && !messages.length && !typing && <motion.div className="tutor-welcome"
            initial={reduced ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
            transition={reduced ? settled : luganiMotion.page}>
            <div className="tutor-emblem"><img src={mark} alt="Lugani" /></div>
            <h2>{copy(`Let’s practice ${language}.`, `${language} pratiği yapalım.`)}</h2>
            <p>{copy("Start a conversation or ask for help with something you’d like to say.", "Sohbet başlat veya söylemek istediğin bir şey için yardım iste.")}</p>
            <div className="tutor-starters">
              {starters.map(([icon, english, turkish, id]) => <Button key={id} variant="outline" onClick={() => prepare(promptText(id))}>
                <LuganiIcon name={icon} />{copy(english, turkish)}
              </Button>)}
            </div>
            <Button asChild variant="plain"><Link className="tutor-speaking-link" to="/pronunciation-practice">
              <LuganiIcon name="microphone" />{copy("Open Speaking Studio", "Konuşma stüdyosunu aç")}
            </Link></Button>
          </motion.div>}
          {messages.map((item, index) => {
            const assistant = item.role === "assistant";
            const id = item._id ?? `turn-${index}`;
            const entering = !assistant && item.message === newMessage && index >= messages.length - 2;
            return <motion.article key={id} className={`tutor-message ${assistant ? "tutor-reply" : "tutor-learner"}`}
              data-tutor-index={index} tabIndex={-1} aria-label={assistant ? "Lugani" : copy("Your message", "Mesajın")}
              initial={reduced || !entering ? false : { opacity: .5, y: 6 }}
              animate={{ opacity: 1, y: 0 }} transition={reduced ? settled : luganiMotion.component}>
              {assistant && <img className="tutor-reply-mark" src={mark} alt="" />}
              <div className="tutor-message-content">
                <div className="tutor-message-text" data-tutor-text={id}>
                  <ChatText value={item.message} formatted={assistant} />
                </div>
                {item._id?.startsWith("pending:") && <p className="tutor-pending">{t("ai_pending_message")}</p>}
                {item.correction && <CorrectionPreview original={item.message} corrected={item.correction}
                  title={copy("Suggested correction", "Önerilen düzeltme")} before={copy("You wrote", "Yazdığın")}
                  after={copy("Suggestion", "Öneri")} explain={() => prepare(`${explain}: “${item.correction}”`)}
                  canExplain={item.correction.length + explain.length < 494} onListen={() => speak(item.correction!)} listen={t("listen")} />}
                <div className="tutor-message-actions">
                  <Button variant="plain" onClick={() => {
                    setPhrase(selected.current?.id === id ? selected.current.text.slice(0, 100) : "");
                    open("words");
                  }}><LuganiIcon name="bookmark-simple" />{wordsTitle}</Button>
                  {assistant ? <Button variant="plain" onClick={() => speak(item.message)}>
                    <LuganiIcon name="speaker-high" />{t("listen")}</Button>
                    : item.message.length < 435 && <Button variant="plain" onClick={() => prepare(copy(
                      `Could you correct this sentence? “${item.message}”`, `Bu cümleyi düzeltebilir misin? “${item.message}”`))}>
                      <LuganiIcon name="pencil-line" />{copy("Ask for correction", "Düzeltme iste")}
                    </Button>}
                  {assistant && item._id && <ReportAction kind="chat" target={item._id} />}
                </div>
              </div>
            </motion.article>;
          })}
          {typing && <motion.div className="tutor-thinking" role="status" aria-live="polite"
            initial={reduced ? false : { opacity: 0 }} animate={{ opacity: 1 }}>
            <motion.img src={mark} alt="" animate={reduced ? undefined : { opacity: [.55, 1, .55] }}
              transition={{ duration: 1.6, repeat: Infinity }} />
            {copy("Lugani is thinking…", "Lugani düşünüyor…")}
          </motion.div>}
        </div>
      </div>
      {latest && <Button className="tutor-jump" variant="outline" onClick={() => scrollToLatest(true)}>
        <LuganiIcon name="caret-down" />{copy("Jump to latest", "En yeni mesaja git")}
      </Button>}
    </div>

    <div className="tutor-footer">
      <div className="tutor-compose">
        {notice && <p className="tutor-status" role="status">{notice}</p>}
        {error ? <div className="tutor-notice" role="alert">{error}
          <Button variant="plain" onClick={() => void props.onRetry()} disabled={offline || typing || historyLoading}>{t("ai_retry_action")}</Button>
        </div> : availabilityBlocked && <div className="tutor-notice" role="status">
          {offline ? t("chat_offline") : props.availabilityLoading ? t("loading") : t("chat_sending_disabled")}
          {!offline && props.signedIn && !props.availabilityLoading &&
            <Button variant="plain" onClick={props.onAvailability}>{t("retry")}</Button>}
        </div>}
        <form className="tutor-composer" onSubmit={submission}>
          <textarea ref={composer} rows={1} dir="auto" value={input} maxLength={500}
            onKeyDown={composerKeys} onChange={event => props.onInput(event.target.value)}
            aria-label={t("type_message")} placeholder={copy("Message Lugani…", "Lugani’ye mesaj yaz…")} />
          <Button type="submit" aria-label={t("send")} title={t("send")}
            disabled={typing || historyLoading || !input.trim() || availabilityBlocked}>
            <LuganiIcon name="arrow-right" />
          </Button>
        </form>
        <p className="tutor-privacy">{t("ai_practice_privacy")} {t("ai_history_privacy")}</p>
      </div>
    </div>

    <Dialog open={!!sheet} onOpenChange={next => { if (!next) setSheet(null); }}>
      <DialogContent open={!!sheet} presentation={sheet === "clear" ? "dialog" : "sheet"}
        className={`tutor-dialog ${sheet !== "clear" ? "tutor-panel" : ""}`}
        role={sheet === "clear" ? "alertdialog" : undefined}
        onCloseAutoFocus={event => { event.preventDefault(); returnFocus.current?.focus(); }}>
        {sheet === "history" && <>
          <DialogTitle>{listTitle}</DialogTitle>
          <DialogDescription>{language}</DialogDescription>
          <Input type="search" value={search} onChange={event => setSearch(event.target.value)}
            placeholder={copy("Find a message", "Mesaj bul")} aria-label={copy("Find a message", "Mesaj bul")} />
          {history.length > 0 ? <ul className="tutor-history">
            {history.map(({ index, message }) => <li key={message._id ?? index}>
              <button type="button" onClick={() => jump(index)}>
                <span dir="auto">{message.message}</span>
                {message.createdAt && Number.isFinite(Date.parse(message.createdAt)) && <time dateTime={message.createdAt}>
                  {new Date(message.createdAt).toLocaleDateString(locale, { month: "short", day: "numeric" })}
                </time>}
              </button>
            </li>)}
          </ul> : <p>{search ? copy("No matching messages.", "Eşleşen mesaj yok.") : copy("Your messages will appear here.", "Mesajların burada görünecek.")}</p>}
          {messages.length > 0 && <Button variant="outline" disabled={offline || typing || historyLoading} onClick={() => {
            clearGuard.current = props.captureSession();
            setSheet("clear");
          }}>{t("clear_chat")}</Button>}
        </>}
        {sheet === "clear" && <>
          <DialogTitle>{t("clear_chat")}</DialogTitle>
          <DialogDescription>{copy(`Delete your ${language} conversation history? This applies to all saved messages in this language.`,
            `${language} sohbet geçmişin silinsin mi? Bu işlem bu dildeki tüm kayıtlı mesajları siler.`)}</DialogDescription>
          <div className="tutor-dialog-actions">
            <Button variant="outline" onClick={() => setSheet("history")}>{t("cancel")}</Button>
            <Button variant="danger" disabled={offline || typing || historyLoading} onClick={() => {
              setSheet(null);
              if (clearGuard.current()) void props.onClear();
            }}>{t("delete")}</Button>
          </div>
        </>}
        {sheet === "learning" && <>
          <DialogTitle>{learningTitle}</DialogTitle>
          <DialogDescription>{copy("From this visit", "Bu oturumdan")}</DialogDescription>
          {!corrections.length && !words.length && <p>{copy("Corrections and words you save will appear here.", "Düzeltmeler ve kaydettiğin kelimeler burada görünecek.")}</p>}
          {corrections.length > 0 && <section>
            <h3>{copy("Corrections", "Düzeltmeler")}</h3>
            <ul className="tutor-history">{corrections.map(({ index, corrected }) => <li key={index}>
              <button type="button" onClick={() => jump(index)} dir="auto">{corrected}</button>
            </li>)}</ul>
          </section>}
          {words.length > 0 && <section><h3>{copy("Vocabulary", "Kelimeler")}</h3>
            <ul className="tutor-saved">{words.map(word => <li key={word.word}>
              <div><strong dir="auto">{word.word}</strong><span dir="auto">{word.translation}</span>
                {word.pending && <small>{t("flashcard_changes_pending")}</small>}</div>
              <Button variant="ghost" aria-label={t("listen")} onClick={() => speak(word.word)}><LuganiIcon name="speaker-high" /></Button>
            </li>)}</ul>
          </section>}
        </>}
        {sheet === "words" && <>
          <DialogTitle>{wordsTitle}</DialogTitle>
          <DialogDescription>{copy("Select a short phrase in a message, or enter it below.", "Sohbetten kısa bir ifade seç veya aşağıya yaz.")}</DialogDescription>
          <Input dir="auto" value={phrase} maxLength={100} aria-label={copy("Word or phrase", "Kelime veya ifade")}
            onChange={event => setPhrase(event.target.value)} />
          <div className="tutor-dialog-actions">
            <Button variant="outline" disabled={!phrase.trim()} onClick={() => void copyText(phrase.trim())}>{copy("Copy", "Kopyala")}</Button>
            <Button variant="outline" disabled={!phrase.trim()} onClick={() => speak(phrase.trim())}>{t("listen")}</Button>
            <Button variant="outline" disabled={!phrase.trim()} onClick={() => prepare(`${explain}: “${phrase.trim()}”`)}>{copy("Ask for meaning", "Anlamını sor")}</Button>
            <Button variant="outline" disabled={!phrase.trim()} onClick={() => prepare(`${translate}: “${phrase.trim()}”`)}>{copy("Ask for translation", "Çevirisini sor")}</Button>
            <Button disabled={!phrase.trim()} onClick={() => { setSheet(null); setEditor(phrase.trim()); }}>
              <LuganiIcon name="cards" />{copy("Add to vocabulary", "Kelimelere ekle")}
            </Button>
          </div>
          {notice && <p role="status">{notice}</p>}
        </>}
        {sheet && sheet !== "clear" && <Button variant="ghost" className="tutor-panel-close"
          aria-label={copy("Close panel", "Paneli kapat")} onClick={() => setSheet(null)}><LuganiIcon name="x" /></Button>}
      </DialogContent>
    </Dialog>
    {editor && <FlashcardsPage suggestion={{ flashcardPhrase: editor, targetLanguage: target, owner: props.owner }} onEditorDone={afterEditor} />}
  </section>;
}
