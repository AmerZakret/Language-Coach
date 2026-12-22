import { useRef, useState } from "react";
import { Ellipsis, Heart } from "lucide-react";
import { motion } from "motion/react";
import type { CommunityPost } from "../../api/communityApi";
import { luganiMotion, settled, useLuganiMotion } from "../../design/motion";
import { CommunityImage } from "../CommunityImage";
import { LuganiIcon } from "../common/LuganiIcon";
import { Avatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { communityApiOrigin, initials } from "./communityPresentation";

function readTime(value: string, locale: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const minutes = Math.max(0, Math.floor((Date.now() - date.getTime()) / 60000));
  if (minutes > 10080) return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(date);
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (minutes < 60) return relative.format(-minutes, "minute");
  return minutes < 1440 ? relative.format(-Math.floor(minutes / 60), "hour") : relative.format(-Math.floor(minutes / 1440), "day");
}

export function FeedPost({ post, locale, t, copy, token, label, own, onLike, onCopy, onPhrase, onEdit, onDelete, onReport, onBlock }: {
  post: CommunityPost; locale: string; t: (key: string) => string; copy: (en: string, tr: string) => string;
  token: string | null; label: string; own: boolean; onLike: () => Promise<void>;
  onCopy: (value: string) => void; onPhrase: (value: string) => void;
  onEdit: () => void; onDelete: () => void; onReport: (kind: "post" | "author") => void; onBlock: () => void;
}) {
  const reduced = useLuganiMotion();
  const [expanded, setExpanded] = useState(false);
  const [menu, setMenu] = useState(false);
  const [pending, setPending] = useState(false);
  const [selection, setSelection] = useState("");
  const textNode = useRef<HTMLParagraphElement>(null);
  const text = post.text || "";
  const excerpt = Array.from(text);
  const long = excerpt.length > 460;
  const captureSelection = () => {
    const selected = window.getSelection();
    if (selected?.anchorNode && selected.focusNode && textNode.current?.contains(selected.anchorNode)
        && textNode.current.contains(selected.focusNode)) setSelection(selected.toString().trim());
    else setSelection("");
  };
  return <article className="community-post">
    <header className="community-post-head">
      <Avatar>{initials(post.userName)}</Avatar>
      <div className="community-post-author">
        <strong dir="auto">{post.userName}</strong>
        <time dateTime={post.createdAt || undefined}>{readTime(post.createdAt, locale)}</time>
      </div>
      <span className="community-language-badge"><LuganiIcon name="globe" />{label}</span>
      <DropdownMenu open={menu} onOpenChange={setMenu}>
        <DropdownMenuTrigger asChild><Button variant="ghost" title={t("community_actions")} aria-label={t("community_actions")}>
          <Ellipsis size={22} /></Button></DropdownMenuTrigger>
        <DropdownMenuContent open={menu} aria-label={t("community_actions")}>
          {text && <DropdownMenuItem onSelect={() => onCopy(text)}>{copy("Copy post text", "Gönderi metnini kopyala")}</DropdownMenuItem>}
          {token && text && <DropdownMenuItem onSelect={() => onPhrase(selection)}>{copy("Save a phrase", "Bir ifade kaydet")}</DropdownMenuItem>}
          {token && (own ? <>
            <DropdownMenuItem onSelect={onEdit}>{t("edit")}</DropdownMenuItem>
            <DropdownMenuItem data-destructive onSelect={onDelete}>{t("delete")}</DropdownMenuItem>
          </> : <>
            <DropdownMenuItem onSelect={() => onReport("post")}>{t("report_content")}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onReport("author")}>{t("report_author")}</DropdownMenuItem>
            <DropdownMenuItem data-destructive onSelect={onBlock}>{t("block_user")}</DropdownMenuItem>
          </>)}
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
    {text && <div className="community-post-copy">
      <motion.p dir="auto" ref={textNode} onPointerUp={captureSelection} onKeyUp={captureSelection} tabIndex={0}
        layout={reduced ? false : "position"} transition={reduced ? settled : luganiMotion.disclosure}>
        {long && !expanded ? excerpt.slice(0, 460).join("") + "…" : text}
      </motion.p>
      {long && <Button variant="plain" className="community-text-button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? copy("Show less", "Daha az göster") : copy("Read more", "Devamını oku")}</Button>}
    </div>}
    {post.imageUrl && <CommunityImage src={post.imageUrl} token={token} baseUrl={communityApiOrigin} t={copy} />}
    <footer className="community-post-actions">
      <Button variant="plain" className="community-reaction" aria-pressed={!!post.likedByMe}
        aria-label={post.likedByMe ? copy("Remove like", "Beğeniyi kaldır") : copy("Like post", "Gönderiyi beğen")} disabled={!token || pending}
        onClick={async () => { setPending(true); try { await onLike(); } finally { setPending(false); } }}>
        <motion.span initial={false} animate={{ scale: post.likedByMe && !reduced ? [1, 1.16, 1] : 1 }}
          transition={reduced ? settled : luganiMotion.component}><Heart size={19} fill={post.likedByMe ? "currentColor" : "none"} /></motion.span>
        <span>{post.likesCount}</span>
      </Button>
      {!!selection && token && <Button variant="plain" className="community-text-button" onPointerDown={event => event.preventDefault()}
        onClick={() => onPhrase(selection)}><LuganiIcon name="bookmark-simple" />{copy("Use selection", "Seçimi kullan")}</Button>}
    </footer>
  </article>;
}
