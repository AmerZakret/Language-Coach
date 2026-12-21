import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ImagePlus, RefreshCw } from "lucide-react";
import { motion } from "motion/react";
import { Link } from "react-router-dom";
import type { CommunityPost } from "../../api/communityApi";
import { reportContent } from "../../api/betaApi";
import type { TargetLanguage } from "../../types/language";
import { targetLanguageTtsLocale, tryTargetLanguageCode } from "../../utils/targetLanguage";
import { playFeedback, stopFeedback } from "../../utils/soundService";
import { luganiMotion, settled, useLuganiMotion } from "../../design/motion";
import { FlashcardsPage } from "../../pages/FlashcardsPage";
import { LuganiIcon } from "../common/LuganiIcon";
import { Avatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { CommunityComposer } from "./CommunityComposer";
import { FeedPost } from "./FeedPost";
import { communityLanguages, initials } from "./communityPresentation";
import "../../lugani-community.css";

type Block = { id: string; name: string };
type Panel =
  | { kind: "create" }
  | { kind: "edit" | "delete"; post: CommunityPost }
  | { kind: "report"; reportKind: "post" | "author"; post: CommunityPost }
  | { kind: "block"; id: string; blocked: boolean }
  | { kind: "blocks" }
  | { kind: "phrase"; post: CommunityPost };

type Props = {
  t: (key: string) => string;
  language: string;
  target: TargetLanguage;
  owner: string;
  user: { id?: string; name?: string } | null;
  token: string | null;
  offline: boolean;
  authorized: boolean;
  filter: string;
  posts: CommunityPost[];
  loading: boolean;
  error: string | null;
  countMore: boolean;
  loadingMore: boolean;
  notice: string;
  text: string;
  image: File | null;
  postLanguage: TargetLanguage;
  posting: boolean;
  editingText: string;
  updating: boolean;
  captureSession: () => () => boolean;
  onFilter: (language: string) => void;
  onRefresh: () => Promise<void>;
  onMore: () => Promise<void>;
  onNotice: (value: string) => void;
  onBlocks: () => Promise<Block[]>;
  onBlock: (id: string, blocked: boolean) => Promise<boolean>;
  onText: (value: string) => void;
  onImage: (image: File | null) => void;
  onPostLanguage: (value: TargetLanguage) => void;
  onCreate: (event: FormEvent) => Promise<boolean>;
  onLike: (id: string) => Promise<void>;
  onEditingText: (value: string) => void;
  onEdit: (post: CommunityPost) => void;
  onUpdate: (id: string, image?: File, remove?: boolean, revision?: number) => Promise<boolean>;
  onDelete: (id: string) => Promise<boolean>;
};

const reasons = ["harassment", "hate", "sexual", "violence", "spam", "other"];

export function CommunityWorkspace(props: Props) {
  const { t, filter, posts, offline, token, authorized } = props;
  const copy = (en: string, tr: string) => props.language === "tr" ? tr : en;
  const languageLabel = (value: string) => value === "All" ? t("all_languages") :
    communityLanguages.includes(value as TargetLanguage) ? t("lang_" + value.toLowerCase()) : value;
  const reduced = useLuganiMotion();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [blocks, setBlocks] = useState<Block[]>();
  const [reason, setReason] = useState("other");
  const [explanation, setExplanation] = useState("");
  const [search, setSearch] = useState("");
  const [phrase, setPhrase] = useState("");
  const [editor, setEditor] = useState<string>();
  const origin = useRef<HTMLElement | null>(null);
  const action = useRef(false);
  const speech = useRef<SpeechSynthesisUtterance | null>(null);
  useEffect(() => () => { if (speech.current) window.speechSynthesis?.cancel(); }, []);

  const selected = search.trim().toLocaleLowerCase(props.language);
  const items = selected ? posts.filter(post => (post.text || "").toLocaleLowerCase(props.language).includes(selected)
    || post.userName.toLocaleLowerCase(props.language).includes(selected)) : posts;
  const canInteract = !!token && !offline;
  const editPost = panel?.kind === "edit" ? panel.post : null;
  const composing = panel?.kind === "create" || !!editPost;
  const title = panel?.kind === "delete" ? t("delete_post_title") :
    panel?.kind === "blocks" ? t("blocked_users") :
    panel?.kind === "block" ? t(panel.blocked ? "block_user" : "unblock_user") :
    panel?.kind === "report" ? t(panel.reportKind === "author" ? "report_author" : "report_content") :
    copy("Save a word or phrase", "Kelime veya ifade kaydet");
  const open = (next: Panel) => {
    if (!canInteract) return;
    origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setMessage("");
    setPanel(next);
  };
  const close = () => { if (!busy && !action.current) setPanel(null); };
  const start = (value?: string) => {
    if (!canInteract) return;
    if (value && !props.text.trim()) props.onText(value);
    if (!props.text && !props.image) props.onPostLanguage(props.target);
    open({ kind: "create" });
  };
  const guardedAction = async (work: () => Promise<boolean>, failed = t("safety_request_failed")) => {
    const current = props.captureSession();
    if (!current() || !canInteract || action.current) return;
    action.current = true;
    setBusy(true);
    setMessage("");
    try {
      if (await work()) {
        if (current()) setPanel(null);
      } else if (current()) setMessage(failed);
    } catch {
      if (current()) setMessage(failed);
    } finally {
      action.current = false;
      if (current()) setBusy(false);
    }
  };
  const showBlocks = async () => {
    const current = props.captureSession();
    if (!current() || !canInteract) return;
    setBlocks(undefined);
    open({ kind: "blocks" });
    try {
      const data = await props.onBlocks();
      if (current()) setBlocks(data);
    } catch {
      if (current()) setMessage(t("safety_request_failed"));
    }
  };
  const copyText = async (value: string) => {
    const current = props.captureSession();
    try {
      await navigator.clipboard.writeText(value);
      if (current()) props.onNotice(copy("Text copied.", "Metin kopyalandı."));
    } catch {
      if (current()) props.onNotice(copy("Select the text to copy it manually.", "Kopyalamak için metni seç."));
    }
  };
  const listen = (text: string, learningLanguage: string) => {
    if (!tryTargetLanguageCode(learningLanguage) || !text.trim() || !window.speechSynthesis ||
        typeof SpeechSynthesisUtterance === "undefined") return;
    stopFeedback();
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = targetLanguageTtsLocale(learningLanguage);
    speech.current = utterance;
    utterance.onend = utterance.onerror = () => { if (speech.current === utterance) speech.current = null; };
    window.speechSynthesis.speak(utterance);
  };

  return <div className="community-workspace">
    <header className="community-heading">
      <div><h1>{t("community")}</h1><p>{copy("Share what you’re learning. Practice with other learners.", "Öğrendiklerini paylaş. Diğer öğrencilerle pratik yap.")}</p></div>
      {canInteract && <Button onClick={() => start()}><LuganiIcon name="pencil-line" />{copy("Create post", "Gönderi oluştur")}</Button>}
    </header>
    <div className="community-columns">
      <section className="community-primary" aria-label={copy("Community feed", "Topluluk akışı")}>
        <div className="community-tools">
          <div className="community-languages" role="group" aria-label={copy("Filter by language", "Dile göre filtrele")}>
            {["All", ...communityLanguages].map(item => <Button variant="plain" key={item} aria-pressed={item === filter}
              onClick={() => props.onFilter(item)}>{languageLabel(item)}</Button>)}
          </div>
          <div className="community-feed-tools">
            <Input type="search" value={search} onChange={event => setSearch(event.target.value)}
              aria-label={copy("Search loaded posts", "Yüklenen gönderileri ara")} placeholder={copy("Search loaded posts", "Yüklenen gönderileri ara")}
              disabled={!authorized || offline} />
            {canInteract && <>
              <Button variant="ghost" aria-label={copy("Refresh feed", "Akışı yenile")} title={copy("Refresh feed", "Akışı yenile")}
                onClick={() => void props.onRefresh()}><RefreshCw size={18} /></Button>
              <Button variant="plain" className="community-text-button" onClick={() => void showBlocks()}>{t("blocked_users")}</Button>
            </>}
          </div>
        </div>
        {canInteract && <><div className="community-compose-entry">
          <Avatar>{initials(props.user?.name)}</Avatar>
          <Button variant="plain" onClick={() => start()} className="community-compose-open">{copy("What are you learning today?", "Bugün ne öğreniyorsun?")}</Button>
          <Button variant="ghost" title={copy("Start an image post", "Görselli gönderi oluştur")}
            aria-label={copy("Start an image post", "Görselli gönderi oluştur")} onClick={() => start()}><ImagePlus size={19} /></Button>
        </div><Button variant="plain" className="community-text-button community-mobile-prompt"
          onClick={() => start(copy("A place I love is…", "Sevdiğim bir yer…"))}>
          <LuganiIcon name="pencil-line" />{copy("Writing prompt: describe a place you love", "Yazma önerisi: sevdiğin bir yeri anlat")}
        </Button></>}
        {!panel && props.notice && <p className="community-notice" role="status">{props.notice}</p>}
        {offline ? <div className="community-state"><LuganiIcon name="globe" /><h2>{t("offline_community_feed")}</h2></div> :
          !authorized ? <div className="community-state"><LuganiIcon name="users-three" />
            <h2>{copy("Sign in to use Community", "Topluluğu kullanmak için giriş yap")}</h2>
            <Button asChild><Link to={props.user ? "/profile" : "/login"}>
              {props.user ? copy("Account options", "Hesap seçenekleri") : copy("Sign in", "Giriş yap")}</Link></Button>
          </div> : props.loading ? <div className="community-state community-feed-skeleton" role="status" aria-label={t("loading_posts")}>
            {[0, 1, 2].map(item => <div key={item}><Skeleton /><Skeleton /><Skeleton /></div>)}
          </div> : props.error ? <div className="community-state"><h2>{props.error}</h2>
            <Button variant="outline" onClick={() => void props.onRefresh()}>{t("retry")}</Button></div> :
            <motion.section className="community-feed" aria-label={copy("Posts", "Gönderiler")} initial={reduced ? false : { opacity: .75 }}
              animate={{ opacity: 1 }} transition={reduced ? settled : luganiMotion.component}>
              {!items.length && <div className="community-state"><LuganiIcon name={selected ? "globe" : "chat-circle-dots"} />
                <h2>{selected ? copy("No matches in loaded posts", "Yüklenen gönderilerde eşleşme yok") :
                  filter === "All" ? t("no_posts_yet") : copy("No posts in this language yet", "Bu dilde henüz gönderi yok")}</h2>
                <Button variant="outline" onClick={() => selected ? setSearch("") : start()}>
                  {selected ? copy("Clear search", "Aramayı temizle") : copy("Create post", "Gönderi oluştur")}</Button></div>}
              {items.map(post => <FeedPost key={post._id} post={post} locale={props.language} t={t} copy={copy} token={token}
                label={languageLabel(post.learningLanguage)} own={post.userId === props.user?.id} onLike={() => props.onLike(post._id)}
                onCopy={value => void copyText(value)} onPhrase={value => {
                  setPhrase(Array.from(value.trim()).slice(0, 100).join(""));
                  open({ kind: "phrase", post });
                }}
                onEdit={() => { props.onEdit(post); open({ kind: "edit", post }); }}
                onDelete={() => open({ kind: "delete", post })}
                onReport={reportKind => { setReason("other"); setExplanation(""); open({ kind: "report", reportKind, post }); }}
                onBlock={() => open({ kind: "block", id: post.userId, blocked: true })} />)}
              {props.countMore && <Button className="community-more" variant="outline" disabled={props.loadingMore}
                onClick={() => void props.onMore()}>{t(props.loadingMore ? "loading" : "community_load_more")}</Button>}
            </motion.section>}
      </section>
      <aside className="community-aside" aria-label={copy("Writing suggestions", "Yazma önerileri")}>
        <div className="community-prompt">
          <span className="community-prompt-icon"><LuganiIcon name="pencil-line" /></span>
          <h2>{copy("A little writing practice", "Biraz yazma pratiği")}</h2>
          <p>{copy("Describe a place you love in three sentences.", "Sevdiğin bir yeri üç cümleyle anlat.")}</p>
          {canInteract && <Button variant="plain" onClick={() => start(copy("A place I love is…", "Sevdiğim bir yer…"))}>
            {copy("Try this prompt", "Bu öneriyi dene")}<LuganiIcon name="arrow-right" /></Button>}
        </div>
        <details className="community-guidelines"><summary>{copy("Community guidelines", "Topluluk kuralları")}</summary>
          <p>{copy("Keep feedback kind and specific. Share only photos and information you have permission to post.",
            "Nazik ve somut geri bildirim ver. Yalnızca paylaşma iznin olan fotoğrafları ve bilgileri paylaş.")}</p></details>
      </aside>
    </div>

    {composing && token && <CommunityComposer t={t} copy={copy} token={token} post={editPost} offline={offline}
      text={editPost ? props.editingText : props.text} onText={editPost ? props.onEditingText : props.onText}
      image={props.image} onImage={props.onImage} language={props.postLanguage} onLanguage={props.onPostLanguage}
      busy={props.posting || props.updating} notice={props.notice} onClose={close}
      restoreFocus={() => origin.current?.focus({ preventScroll: true })}
      onSubmit={(event, image, remove) => editPost ? props.onUpdate(editPost._id, image, remove, editPost.revision ?? 0) : props.onCreate(event)} />}
    <Dialog open={!!panel && !composing && canInteract} onOpenChange={value => { if (!value) close(); }}>
      <DialogContent open={!!panel && !composing && canInteract} className="community-dialog"
        onCloseAutoFocus={event => { event.preventDefault(); origin.current?.focus({ preventScroll: true }); }}>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{panel?.kind === "delete" ? t("delete_post_warning") :
          panel?.kind === "block" ? t(panel.blocked ? "block_confirm" : "unblock_confirm") :
          panel?.kind === "report" ? copy("Moderators review reports privately.", "Moderatörler bildirimleri gizli olarak inceler.") :
          panel?.kind === "phrase" ? copy("Review the phrase before adding it to vocabulary.", "Kelime listene eklemeden önce ifadeyi kontrol et.") :
          copy("Manage accounts whose posts you have hidden.", "Gönderilerini gizlediğin hesapları yönet.")}</DialogDescription>
        {panel?.kind === "delete" && <div className="community-dialog-actions">
          <Button variant="outline" disabled={busy} onClick={close}>{t("cancel")}</Button>
          <Button variant="danger" disabled={busy} onClick={() => void guardedAction(() => props.onDelete(panel.post._id), t("failed_delete_post"))}>{t("delete")}</Button>
        </div>}
        {panel?.kind === "block" && <div className="community-dialog-actions">
          <Button variant="outline" disabled={busy} onClick={close}>{t("cancel")}</Button>
          <Button variant={panel.blocked ? "danger" : "default"} disabled={busy}
            onClick={() => void guardedAction(() => props.onBlock(panel.id, panel.blocked))}>{title}</Button>
        </div>}
        {panel?.kind === "blocks" && <div className="community-form">
          {!blocks && !message ? <p role="status">{t("loading")}</p> : blocks && (blocks.length ?
            blocks.map(block => <div className="community-blocked" key={block.id}><span dir="auto">{block.name}</span>
              <Button variant="outline" onClick={() => setPanel({ kind: "block", id: block.id, blocked: false })}>{t("unblock_user")}</Button>
            </div>) : <p>{t("no_blocked_users")}</p>)}
          <div className="community-dialog-actions"><Button variant="outline" onClick={close}>{copy("Done", "Tamam")}</Button></div>
        </div>}
        {panel?.kind === "report" && <form className="community-form" onSubmit={event => {
          event.preventDefault();
          void guardedAction(async () => {
            const current = props.captureSession();
            const result = await reportContent(panel.reportKind, panel.post._id, reason, explanation.trim() || undefined);
            if (!current() || !result.submitted) return false;
            props.onNotice(t("report_received"));
            return true;
          });
        }}>
          <label>{t("report_reason")}<select className="community-field" value={reason} disabled={busy} onChange={event => setReason(event.target.value)}>
            {reasons.map(value => <option key={value} value={value}>{t("report_reason_" + value)}</option>)}</select></label>
          <label>{t("report_explanation")}<textarea className="community-field" dir="auto" maxLength={500} rows={3}
            value={explanation} disabled={busy} onChange={event => setExplanation(event.target.value)} /></label>
          <div className="community-dialog-actions"><Button variant="outline" disabled={busy} onClick={close}>{t("cancel")}</Button>
            <Button disabled={busy} type="submit">{t("report_submit")}</Button></div>
        </form>}
        {panel?.kind === "phrase" && <form className="community-form" onSubmit={event => {
          event.preventDefault();
          if (phrase.trim() && panel.post.learningLanguage === props.target) {
            setEditor(phrase.trim());
            setPanel(null);
            playFeedback("select");
          }
        }}>
          <label>{copy("Word or phrase", "Kelime veya ifade")}<Input value={phrase} dir="auto" maxLength={100}
            onChange={event => setPhrase(event.target.value)} /></label>
          {panel.post.learningLanguage !== props.target && <p className="community-notice">
            {copy("Switch your learning language to save this phrase in its language.", "Bu ifadeyi kendi dilinde kaydetmek için öğrenme dilini değiştir.")}</p>}
          <div className="community-dialog-actions">
            <Button variant="outline" disabled={!phrase.trim()} onClick={() => void copyText(phrase.trim())}>{copy("Copy", "Kopyala")}</Button>
            <Button variant="outline" disabled={!phrase.trim() || !tryTargetLanguageCode(panel.post.learningLanguage)}
              onClick={() => listen(phrase.trim(), panel.post.learningLanguage)}><LuganiIcon name="speaker-high" />{copy("Listen", "Dinle")}</Button>
            <Button disabled={!phrase.trim() || panel.post.learningLanguage !== props.target} type="submit">{copy("Add to vocabulary", "Kelime listesine ekle")}</Button>
          </div>
        </form>}
        {message && <p role="alert" className="community-notice">{message}</p>}
      </DialogContent>
    </Dialog>
    {editor && token && <FlashcardsPage suggestion={{ flashcardPhrase: editor, targetLanguage: props.target, owner: props.owner }}
      onEditorDone={result => {
        setEditor(undefined);
        if (result) {
          props.onNotice(t(result.pending ? "flashcard_changes_pending" : "flashcard_created"));
          playFeedback("confirm");
        }
        requestAnimationFrame(() => origin.current?.focus({ preventScroll: true }));
      }} />}
  </div>;
}
