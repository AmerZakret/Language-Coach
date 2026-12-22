import { useRef, useState } from "react";
import type { Dispatch, FormEvent, SetStateAction } from "react";
import { LuganiIcon } from "../common/LuganiIcon";
import { Button } from "../ui/button";
import { Card } from "../ui/card";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import type { CardData, CardForm } from "../../pages/FlashcardsPage";
import { FlashcardStudy } from "./FlashcardStudy";
import type { StudySession } from "./FlashcardStudy";
import "../../lugani-vocabulary.css";

const labels = {
  en: {
    library: "Saved words", all: "All words", due: "Due for review", favorites: "Starred",
    browse: "Browse words", search: "Search words or translations", sort: "Sort words",
    searchPlaceholder: "Search saved words", reloadHint: "Try again to load your saved words.",
    ready: "words ready", oneReady: "word ready", ratingPrompt: "How well did you remember it?",
    recent: "Recently added", alphabetical: "Word A to Z", noMatches: "No matching words",
    clear: "Clear search and filters", start: "Start review", resume: "Continue review",
    caughtUp: "You’re all caught up", caughtUpBody: "No words are due right now. Come back when your next review is ready.", firstReview: "Build your first review",
    explain: "Recall the meaning, reveal the answer, and rate how well you remembered it.",
    add: "Add word", edit: "Edit word", details: "Word details", savedOn: "Next review",
    examples: "Examples", mnemonic: "Memory aid", close: "Close", discard: "Discard changes?",
    keepEditing: "Keep editing", discardEdits: "Discard changes", pending: "Changes waiting to sync",
    localStars: "Stars stay available while this workspace is open.", loadFailed: "Could not refresh your vocabulary.",
    card: "Card", reviewed: "cards reviewed", reviewedOne: "card reviewed", prompt: "Recall the meaning",
    answer: "Answer", reveal: "Show answer", front: "Show word", finish: "Back to vocabulary",
    distribution: "Recall ratings", notice: "Your review is saved on this device and waiting to sync.",
    retry: "Refresh words", stay: "Stay in review",
    pause: "Pause this review?", pauseBody: "Continue from this workspace when you’re ready.",
    pauseAction: "Pause review", ratingUnavailable: "This card has already been rated or is awaiting sync.",
  },
  tr: {
    library: "Kayıtlı kelimeler", all: "Tüm kelimeler", due: "Tekrar zamanı", favorites: "Yıldızlılar",
    browse: "Kelimelere göz at", search: "Kelime veya çeviri ara", sort: "Kelimeleri sırala",
    searchPlaceholder: "Kayıtlı kelimeleri ara", reloadHint: "Kayıtlı kelimelerini yüklemek için tekrar dene.",
    ready: "kelime hazır", oneReady: "kelime hazır", ratingPrompt: "Ne kadar iyi hatırladın?",
    recent: "Son eklenenler", alphabetical: "A’dan Z’ye", noMatches: "Eşleşen kelime yok",
    clear: "Aramayı ve filtreleri temizle", start: "Tekrarı başlat", resume: "Tekrara devam et",
    caughtUp: "Tekrarların tamam", caughtUpBody: "Şu anda tekrar zamanı gelen kelime yok. Sıradaki tekrarın hazır olduğunda geri gel.", firstReview: "İlk tekrarına hazırlan",
    explain: "Anlamı hatırla, cevabı aç ve ne kadar iyi hatırladığını değerlendir.",
    add: "Kelime ekle", edit: "Kelimeyi düzenle", details: "Kelime ayrıntıları", savedOn: "Sonraki tekrar",
    examples: "Örnekler", mnemonic: "Hatırlama ipucu", close: "Kapat", discard: "Değişiklikler silinsin mi?",
    keepEditing: "Düzenlemeye devam et", discardEdits: "Değişiklikleri sil", pending: "Değişiklikler eşitleme bekliyor",
    localStars: "Yıldızlar bu çalışma alanı açıkken kullanılabilir.", loadFailed: "Kelimelerin yenilenemedi.",
    card: "Kart", reviewed: "kart tekrarlandı", reviewedOne: "kart tekrarlandı", prompt: "Anlamını hatırla",
    answer: "Cevap", reveal: "Cevabı göster", front: "Kelimeyi göster", finish: "Kelimelere dön",
    distribution: "Hatırlama puanları", notice: "Tekrarın bu cihaza kaydedildi ve eşitleme bekliyor.",
    retry: "Kelimeleri yenile", stay: "Tekrara dön",
    pause: "Tekrara ara verilsin mi?", pauseBody: "Hazır olduğunda bu çalışma alanından devam edebilirsin.",
    pauseAction: "Tekrara ara ver", ratingUnavailable: "Bu kart puanlandı veya eşitleme bekliyor.",
  },
};
export type VocabularyLabels = typeof labels.en;

type Filter = "all" | "due" | "favorites";
const filters: Filter[] = ["all", "due", "favorites"];
type Props = {
  t: (key: string) => string;
  language: string;
  target: string;
  loading: boolean;
  loadFailed: boolean;
  cards: CardData[];
  due: Set<string>;
  starred: Record<string, boolean>;
  onStar: (id: string) => void;
  onSpeak: (text: string, translation?: boolean) => void;
  onStopSpeech: () => void;
  error: string | null;
  success: string | null;
  onClearError: () => void;
  onRefresh: () => void;
  failedReviews: number;
  reviewNotice: string | null;
  pendingChanges: number;
  detail?: CardData;
  onDetail: (id: string | null) => void;
  onAdd: () => void;
  onEdit: (card: CardData) => void;
  deleteId: string | null;
  onDelete: (id: string | null) => void;
  onConfirmDelete: (id: string) => Promise<void>;
  modal: "add" | "edit" | null;
  editorOnly?: boolean;
  loadingEditor?: boolean;
  form: CardForm;
  setForm: Dispatch<SetStateAction<CardForm>>;
  writing: boolean;
  dirty: boolean;
  onCloseForm: () => void;
  onSave: (event: FormEvent) => Promise<void>;
  onStart: () => void;
  paused: boolean;
  study?: StudySession;
};

const fields = [
  { name: "targetWord", label: "target_word", required: true, length: 100 },
  { name: "turkishTranslation", label: "turkish_translation_label", required: true, length: 200 },
  { name: "exampleSentence", label: "example_sentence_optional", required: false, length: 500 },
  { name: "note", label: "note_optional", required: false, length: 500 },
] as const;

export function VocabularyWorkspace(props: Props) {
  const { t, cards, due, language, target, starred, study, modal, detail, deleteId, writing } = props;
  const copy = language === "tr" ? labels.tr : labels.en;
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState("recent");
  const [limit, setLimit] = useState(40);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const learningLanguage = new Intl.DisplayNames([language], { type: "language" }).of(target);
  const number = new Intl.NumberFormat(language);
  const normalized = (value: string, locale: string) => value.normalize("NFC").toLocaleLowerCase(locale);
  const search = query.trim();
  const failedEmpty = props.loadFailed && cards.length === 0;
  const visible = cards.filter(card =>
    (filter !== "due" || due.has(card._id)) && (filter !== "favorites" || starred[card._id])
    && (!search || normalized(card.targetWord, target).includes(normalized(search, target))
      || normalized(card.turkishTranslation, "tr").includes(normalized(search, "tr"))
      || normalized(card.nativeTranslation ?? "", language).includes(normalized(search, language))));
  if (sort === "alphabetical") visible.sort((a, b) => a.targetWord.localeCompare(b.targetWord, target));
  else visible.sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));

  const closeDetail = () => {
    props.onStopSpeech();
    props.onDetail(null);
  };
  const closeForm = () => {
    if (writing) return;
    if (props.dirty) setConfirmDiscard(true);
    else props.onCloseForm();
  };
  const clear = () => {
    setQuery("");
    setFilter("all");
    setLimit(40);
    searchRef.current?.focus();
  };
  const notices = <>
    {props.error && <div className="vocab-notice" role="alert">
      <span>{props.error}</span>
      <Button variant="ghost" aria-label={copy.close} onClick={props.onClearError}><LuganiIcon name="x" /></Button>
    </div>}
    {props.reviewNotice && <div className="vocab-notice" role="alert">
      <span>{props.reviewNotice}</span>
      <Button variant="outline" onClick={props.onRefresh}>{copy.retry}</Button>
    </div>}
    {props.success && <p className="vocab-notice vocab-success" role="status">{props.success}</p>}
  </>;

  const editor = <Dialog open={!!modal} onOpenChange={open => { if (!open) closeForm(); }}>
      <DialogContent open={!!modal} className="vocab-form" onEscapeKeyDown={event => { event.preventDefault(); closeForm(); }}
        onInteractOutside={event => event.preventDefault()}>
        <div className="vocab-dialog-head"><DialogTitle>{modal === "edit" ? copy.edit : copy.add}</DialogTitle>
          <Button variant="ghost" aria-label={copy.close} disabled={writing} onClick={closeForm}><LuganiIcon name="x" /></Button>
        </div>
        <DialogDescription>{learningLanguage}</DialogDescription>
        {confirmDiscard ? <div role="alert">
          <h3>{copy.discard}</h3>
          <div className="vocab-dialog-actions">
            <Button variant="outline" onClick={() => setConfirmDiscard(false)}>{copy.keepEditing}</Button>
            <Button variant="danger" onClick={() => { setConfirmDiscard(false); props.onCloseForm(); }}>{copy.discardEdits}</Button>
          </div>
        </div> : <form onSubmit={props.onSave}>
          {fields.map(({ name, label, required, length }) => {
            const field = { id: `vocab-${name}`, value: props.form[name], maxLength: length, required, dir: "auto", disabled: writing,
              onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
                props.setForm(previous => ({ ...previous, [name]: event.target.value })) };
            return <label key={name} htmlFor={field.id}>{t(label)}
              {name === "exampleSentence" || name === "note" ? <textarea className="form-textarea" rows={2} {...field} /> : <Input {...field} />}
            </label>;
          })}
          {notices}
          <div className="vocab-dialog-actions">
            <Button variant="outline" disabled={writing} onClick={closeForm}>{t("cancel")}</Button>
            <Button type="submit" disabled={writing || props.loadingEditor}>{t("save_card")}</Button>
          </div>
        </form>}
      </DialogContent>
    </Dialog>;
  if (props.editorOnly) return editor;

  return <div className="vocab">
    <header className="vocab-title">
      <div><h1 ref={headingRef} tabIndex={-1}>{t("flashcards")}</h1>
        <p><LuganiIcon name="globe" />{learningLanguage}</p></div>
      <Button onClick={props.onAdd} disabled={props.loading}>{copy.add}</Button>
    </header>
    {!modal && !deleteId && !study && notices}
    {props.loading ? <div className="vocab-loading" role="status" aria-label={t("loading_vocab")}>
      <Skeleton /><Skeleton /><Skeleton />
    </div> : <>
      <Card className="vocab-feature">
        <div className="vocab-feature-copy">
          <p className="vocab-kicker"><LuganiIcon name="cards" />{copy.due}</p>
          <h2>{due.size ? `${number.format(due.size)} ${due.size === 1 ? copy.oneReady : copy.ready}`
            : props.loadFailed ? copy.loadFailed : cards.length ? copy.caughtUp : copy.firstReview}</h2>
          <p>{due.size ? copy.explain : props.loadFailed ? copy.reloadHint : cards.length ? copy.caughtUpBody : t("no_cards_desc")}</p>
          {due.size ? <Button disabled={props.failedReviews < 0} onClick={props.onStart}>
            <LuganiIcon name="play" />{props.paused ? copy.resume : copy.start}
          </Button> : <Button variant="outline" onClick={props.loadFailed ? props.onRefresh : cards.length ? () => searchRef.current?.focus() : props.onAdd}>
            {props.loadFailed ? copy.retry : cards.length ? copy.browse : copy.add}
          </Button>}
        </div>
        <img alt="" src="/assets/lugani/art/flashcards.webp" />
      </Card>

      {!failedEmpty && <section className="vocab-library" aria-labelledby="vocab-library-heading">
        <header><h2 id="vocab-library-heading">{copy.library}</h2><span>{number.format(cards.length)}</span>
          {props.pendingChanges > 0 && <span role="status">{copy.pending}</span>}
        </header>
        <div className="vocab-library-controls">
          <Input ref={searchRef} aria-label={copy.search} placeholder={copy.searchPlaceholder} type="search" dir="auto"
            value={query} onChange={event => { setQuery(event.target.value); setLimit(40); }} />
          <select aria-label={copy.sort} value={sort} onChange={event => { setSort(event.target.value); setLimit(40); }}>
            <option value="recent">{copy.recent}</option><option value="alphabetical">{copy.alphabetical}</option>
          </select>
        </div>
        <div className="vocab-filters" aria-label={copy.library} role="group">
          {filters.map(item => <Button key={item} variant="outline" aria-pressed={filter === item}
            onClick={() => { setFilter(item); setLimit(40); }}>{copy[item]}</Button>)}
        </div>
        {filter === "favorites" && <p className="vocab-local-note">{copy.localStars}</p>}
        {visible.length ? <ul className="vocab-rows">
          {visible.slice(0, limit).map(card => <li key={card._id}>
            <button className="vocab-word" onClick={() => props.onDetail(card._id)}>
              <span className="vocab-word-icon"><LuganiIcon name="cards" /></span>
              <span><strong lang={target} dir="auto">{card.targetWord}</strong>
                <span lang="tr" dir="auto">{card.turkishTranslation}</span></span>
            </button>
            {due.has(card._id) && <span className="vocab-due">{t("due_now")}</span>}
            <Button variant="ghost" aria-label={`${t("listen")}: ${card.targetWord}`} onClick={() => props.onSpeak(card.targetWord)}>
              <LuganiIcon name="speaker-high" />
            </Button>
            <Button variant="ghost" aria-label={`${copy.favorites}: ${card.targetWord}`}
              aria-pressed={!!starred[card._id]} onClick={() => props.onStar(card._id)}>
              <LuganiIcon name="bookmark-simple" />
            </Button>
          </li>)}
        </ul> : <div className="vocab-empty" role="status">
          <LuganiIcon name="book-open" />
          <h3>{cards.length ? copy.noMatches : t("no_cards_title")}</h3>
          {cards.length > 0 && <Button variant="outline" onClick={clear}>{copy.clear}</Button>}
        </div>}
        {visible.length > limit && <Button variant="outline" onClick={() => setLimit(previous => previous + 40)}>
          {t("load_more")}
        </Button>}
      </section>}
    </>}

    <Dialog open={!!detail && !modal && !deleteId} onOpenChange={open => { if (!open) closeDetail(); }}>
      {detail && <DialogContent open={!modal && !deleteId} presentation="sheet" className="vocab-details">
        <div className="vocab-dialog-head"><DialogDescription>{copy.details}</DialogDescription>
          <Button variant="ghost" aria-label={copy.close} onClick={closeDetail}><LuganiIcon name="x" /></Button></div>
        <DialogTitle lang={target} dir="auto">{detail.targetWord}</DialogTitle>
        <div className="vocab-detail-tools">
          <Button variant="outline" onClick={() => props.onSpeak(detail.targetWord)}><LuganiIcon name="speaker-high" />{t("listen")}</Button>
          <Button variant="ghost" aria-label={copy.favorites} aria-pressed={!!starred[detail._id]} onClick={() => props.onStar(detail._id)}>
            <LuganiIcon name="bookmark-simple" /></Button>
        </div>
        <div className="vocab-meaning"><div><h3>{t("translation_label")}</h3>
          <p dir="auto" lang="tr">{detail.turkishTranslation}</p>
          {detail.nativeTranslation && detail.nativeTranslation !== detail.turkishTranslation && <p dir="auto">{detail.nativeTranslation}</p>}
        </div><Button variant="ghost" aria-label={t("listen_translation")} onClick={() => props.onSpeak(detail.turkishTranslation, true)}>
          <LuganiIcon name="speaker-high" /></Button></div>
        <dl className="vocab-detail-data">
          {(detail.exampleSentence || !!detail.aiContext?.sentences?.length) && <div><dt>{copy.examples}</dt>
            {[...new Set([detail.exampleSentence, ...(detail.aiContext?.sentences ?? [])])].filter(Boolean)
              .map(example => <dd key={example} lang={target} dir="auto">{example}</dd>)}</div>}
          {detail.note && <div><dt>{t("note_label")}</dt><dd dir="auto">{detail.note}</dd></div>}
          {detail.aiContext?.mnemonic && <div><dt>{copy.mnemonic}</dt><dd dir="auto">{detail.aiContext.mnemonic}</dd></div>}
          <div><dt>{copy.savedOn}</dt><dd>{due.has(detail._id) ? t("due_now") : Number.isFinite(Date.parse(detail.nextReviewDate))
            ? new Date(detail.nextReviewDate).toLocaleDateString(language) : "—"}</dd></div>
          <div><dt>{t("reviews")}</dt><dd>{number.format(detail.reviewCount || 0)}</dd></div>
        </dl>
        <div className="vocab-dialog-actions">
          <Button variant="outline" onClick={() => { props.onStopSpeech(); props.onEdit(detail); }}>
            <LuganiIcon name="pencil-line" />{copy.edit}
          </Button>
          <Button variant="danger" onClick={() => { props.onStopSpeech(); props.onClearError(); props.onDelete(detail._id); }}>{t("delete")}</Button>
        </div>
      </DialogContent>}
    </Dialog>

    {editor}

    <Dialog open={!!deleteId} onOpenChange={open => { if (!open && !writing) props.onDelete(null); }}>
      <DialogContent open={!!deleteId} role="alertdialog" className="vocab-form" onInteractOutside={event => event.preventDefault()}>
        <DialogTitle>{t("delete_flashcard_title")}</DialogTitle>
        <DialogDescription>{t("delete_flashcard_warning")}</DialogDescription>
        {notices}
        <div className="vocab-dialog-actions">
          <Button variant="outline" disabled={writing} onClick={() => props.onDelete(null)}>{t("cancel")}</Button>
          <Button variant="danger" disabled={writing} onClick={() => { if (deleteId) void props.onConfirmDelete(deleteId); }}>{t("delete")}</Button>
        </div>
      </DialogContent>
    </Dialog>
    {study && <FlashcardStudy session={study} copy={copy} t={t} target={target} starred={starred}
      onStar={props.onStar} onSpeak={props.onSpeak} onExitFocus={() => headingRef.current?.focus()} notices={notices} />}
  </div>;
}
