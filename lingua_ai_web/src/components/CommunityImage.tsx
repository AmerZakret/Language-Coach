import { useEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import { LuganiIcon } from "./common/LuganiIcon";

/** Bearer stays on the configured API origin; blob URLs are session-local. */
export function CommunityImage({
  src,
  token,
  baseUrl,
  t,
}: {
  src: string;
  token: string | null;
  baseUrl: string;
  t: (en: string, tr: string) => string;
}) {
  const [image, setImage] = useState<{
    source: string;
    base: string;
    ownerToken: string;
    url?: string;
  }>();
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!token) return;
    const context = { source: src, base: baseUrl, ownerToken: token };
    const failed = () => setImage(context);
    let url: URL, base: URL;
    try {
      base = new URL(baseUrl);
      url = new URL(src, base);
    } catch {
      failed();
      return;
    }
    if (
      url.origin !== base.origin ||
      url.username ||
      url.password ||
      !/^\/uploads\/community\/[a-zA-Z0-9.-]+$/.test(url.pathname) ||
      url.search ||
      url.hash
    )
      { failed(); return; }
    const abort = new AbortController();
    const timeout = window.setTimeout(() => { abort.abort(); failed(); }, 15000);
    let blobUrl: string | undefined;
    void (async () => {
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        credentials: "omit",
        signal: abort.signal,
        cache: "no-store",
        redirect: "error",
      });
      if (
        !response.ok ||
        !/^image\/(jpeg|png|webp)$/.test(
          response.headers.get("content-type")?.split(";")[0] || "",
        )
      )
        throw new Error("Invalid image response");
      const reader = response.body?.getReader();
      if (!reader) throw new Error("Missing image content");
      const parts: Uint8Array<ArrayBuffer>[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 5 * 1024 * 1024) {
          await reader.cancel();
          throw new Error("Image exceeded size limit");
        }
        parts.push(value as Uint8Array<ArrayBuffer>);
      }
      if (abort.signal.aborted) return;
      if (!size) throw new Error("Empty image");
      blobUrl = URL.createObjectURL(
        new Blob(parts, { type: response.headers.get("content-type")! }),
      );
      setImage({ ...context, url: blobUrl });
    })().catch(() => { if (!abort.signal.aborted) failed(); }).finally(() => window.clearTimeout(timeout));
    return () => {
      window.clearTimeout(timeout);
      abort.abort();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [src, token, baseUrl, attempt]);
  const result = image?.ownerToken === token && image.source === src && image.base === baseUrl ? image : undefined;
  if (!token) return null;
  const label = t("Attached post image", "Gönderiye eklenen görsel");
  if (!result?.url) return <div className="community-image-status" role="status">
    {result ? <><span>{t("Image unavailable", "Görsel kullanılamıyor")}</span>
      <Button variant="plain" className="community-text-button" onClick={() => { setImage(undefined); setAttempt(value => value + 1); }}>
        {t("Retry image", "Görseli yeniden yükle")}</Button></> : t("Loading image…", "Görsel yükleniyor…")}
  </div>;
  return <>
    <button ref={trigger} className="community-image-frame" type="button" onClick={() => setOpen(true)}
      aria-label={t("View attached image", "Eklenen görseli aç")}>
      <img src={result.url} alt={label} onError={() => { setOpen(false); setImage({ ...result, url: undefined }); }} />
    </button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent open={open} className="community-viewer"
        onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus(); }}>
        <div><DialogTitle>{label}</DialogTitle>
          <Button variant="ghost" aria-label={t("Close image", "Görseli kapat")} onClick={() => setOpen(false)}><LuganiIcon name="x" /></Button></div>
        <DialogDescription className="sr-only">{t("Full image from the post", "Gönderideki tam görsel")}</DialogDescription>
        <img src={result.url} alt={label} />
      </DialogContent>
    </Dialog>
  </>;
}
