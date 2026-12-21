import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ImagePlus } from "lucide-react";
import type { CommunityPost } from "../../api/communityApi";
import type { TargetLanguage } from "../../types/language";
import { CommunityImage } from "../CommunityImage";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../ui/dialog";
import { communityApiOrigin, communityLanguages } from "./communityPresentation";

const formats = ["image/jpeg", "image/png", "image/webp"];
const starters = [
  ["Ask a question", "Soru sor", "Can someone explain the difference between…", "Birisi aralarındaki farkı açıklayabilir mi…"],
  ["Writing feedback", "Yazma geri bildirimi", "Could someone help me improve this sentence?\n\n", "Bu cümleyi geliştirmeme yardım edebilir misiniz?\n\n"],
  ["Share a tip", "İpucu paylaş", "Today I learned…", "Bugün öğrendim ki…"],
];

function FilePreview({ image, label }: { image: File; label: string }) {
  const preview = useRef<HTMLImageElement>(null);
  const [failed, setFailed] = useState<File>();
  useEffect(() => {
    const node = preview.current;
    if (!node) return;
    const src = URL.createObjectURL(image);
    node.src = src;
    return () => {
      node.removeAttribute("src");
      URL.revokeObjectURL(src);
    };
  }, [image]);
  if (failed === image) return <p role="status">{label}</p>;
  return <img ref={preview} className="community-preview" alt={label} onError={() => setFailed(image)} />;
}

export function CommunityComposer({ t, copy, token, post, text, onText, image, onImage, language, onLanguage,
  busy, offline, notice, onClose, onSubmit, restoreFocus }: {
  t: (key: string) => string;
  copy: (en: string, tr: string) => string;
  token: string | null;
  post: CommunityPost | null;
  text: string;
  onText: (value: string) => void;
  image: File | null;
  onImage: (file: File | null) => void;
  language: TargetLanguage;
  onLanguage: (value: TargetLanguage) => void;
  busy: boolean;
  offline: boolean;
  notice: string;
  onClose: () => void;
  onSubmit: (event: FormEvent, file?: File, remove?: boolean) => Promise<boolean>;
  restoreFocus: () => void;
}) {
  const [replacement, setReplacement] = useState<File>();
  const [remove, setRemove] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [message, setMessage] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const textField = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(false);
  const file = post ? replacement : image;
  const existing = !remove && !file ? post?.imageUrl : undefined;
  const changed = post ? text !== (post.text || "") || !!replacement || remove : !!(text || image);
  const tryClose = () => {
    if (busy || sending.current) return;
    if (changed) setDiscard(true);
    else onClose();
  };
  return <Dialog open onOpenChange={open => { if (!open) tryClose(); }}>
    <DialogContent open className="community-dialog"
      onCloseAutoFocus={event => { event.preventDefault(); restoreFocus(); }}>
      <DialogTitle>{discard ? copy("Discard this draft?", "Taslak silinsin mi?") :
        post ? copy("Edit post", "Gönderiyi düzenle") : copy("Create post", "Gönderi oluştur")}</DialogTitle>
      <DialogDescription>{discard ? copy("Your unsaved changes will be lost.", "Kaydedilmemiş değişikliklerin silinecek.") :
        copy("Your post is visible to signed-in community members.", "Gönderini oturum açmış topluluk üyeleri görebilir.")}</DialogDescription>
      {discard ? <div className="community-dialog-actions">
        <Button variant="outline" onClick={() => { setDiscard(false); requestAnimationFrame(() => textField.current?.focus()); }}>
          {copy("Keep editing", "Düzenlemeye devam et")}</Button>
        <Button variant="danger" onClick={() => {
          if (!post) { onText(""); onImage(null); }
          onClose();
        }}>{copy("Discard draft", "Taslağı sil")}</Button>
      </div> : <form className="community-form" onSubmit={async event => {
        event.preventDefault();
        if (busy || offline || sending.current || !(text.trim() || file || existing)) return;
        sending.current = true;
        setMessage("");
        try {
          if (await onSubmit(event, replacement, remove)) onClose();
        } finally { sending.current = false; }
      }}>
        {!post && <div className="community-starters" aria-label={copy("Writing starters", "Yazma önerileri")}>
          {starters.map(([en, tr, english, turkish]) => <Button variant="plain" key={en} disabled={busy || !!text.trim()}
              onClick={() => { onText(copy(english, turkish)); textField.current?.focus(); }}>{copy(en, tr)}</Button>)}
        </div>}
        <label>{copy("Post text", "Gönderi metni")}
          <textarea ref={textField} className="community-field" dir="auto" rows={5} value={text} maxLength={1000} disabled={busy}
            onChange={event => onText(event.target.value)}
            placeholder={copy("Share a question, an idea, or something you learned…", "Bir soru, fikir veya öğrendiğin bir şeyi paylaş…")} />
        </label>
        {!post && <label>{copy("Post language", "Gönderi dili")}
          <select className="community-field" value={language} disabled={busy} onChange={event => onLanguage(event.target.value as TargetLanguage)}>
            {communityLanguages.map(item => <option key={item} value={item}>{t("lang_" + item.toLowerCase())}</option>)}
          </select>
        </label>}
        {file && <FilePreview image={file} label={copy("Selected image preview", "Seçilen görselin önizlemesi")} />}
        {existing && <CommunityImage src={existing} token={token} baseUrl={communityApiOrigin} t={copy} />}
        <input hidden ref={input} type="file" accept={formats.join(",")} onChange={event => {
          const selected = event.target.files?.[0];
          event.target.value = "";
          if (!selected) return;
          if (!formats.includes(selected.type) || !selected.size || selected.size > 5 * 1024 * 1024) {
            setMessage(copy("Choose a JPEG, PNG, or WebP image up to 5 MB.", "En fazla 5 MB boyutunda JPEG, PNG veya WebP seç."));
            return;
          }
          setMessage("");
          if (post) { setReplacement(selected); setRemove(false); }
          else onImage(selected);
        }} />
        <div className="community-dialog-actions community-media-actions">
          <Button variant="outline" disabled={busy || offline} onClick={() => input.current?.click()}><ImagePlus size={18} />
            {file || existing ? copy("Replace image", "Görseli değiştir") : t("add_image")}</Button>
          {(file || existing) && <Button variant="plain" className="community-text-button" disabled={busy} onClick={() => {
            if (post) { setReplacement(undefined); setRemove(!replacement); } else onImage(null);
          }}>{copy("Remove image", "Görseli kaldır")}</Button>}
        </div>
        <details className="community-guidelines"><summary>{copy("Community guidelines", "Topluluk kuralları")}</summary><p>{t("community_rules")}</p></details>
        {(message || notice || offline) && <p role="status" className="community-notice">{message || notice ||
          copy("Reconnect to publish. Your draft is still here.", "Paylaşmak için yeniden bağlan. Taslağın duruyor.")}</p>}
        <div className="community-dialog-actions">
          <Button variant="outline" disabled={busy} onClick={tryClose}>{t("cancel")}</Button>
          <Button type="submit" disabled={busy || offline || !(text.trim() || file || existing)}>
            {busy ? (post ? copy("Saving…", "Kaydediliyor…") : t("posting")) : post ? t("save") : t("post_btn")}
          </Button>
        </div>
      </form>}
    </DialogContent>
  </Dialog>;
}
