import { useState } from "react";
import { motion } from "motion/react";
import { Button } from "../ui/button";
import { LuganiIcon } from "../common/LuganiIcon";
import { luganiMotion, settled, useLuganiMotion } from "../../design/motion";

function inlineText(value: string) {
  return value.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/u).map((part, index) => {
    if (part.startsWith("**") && part.endsWith("**")) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`")) return <code key={index}>{part.slice(1, -1)}</code>;
    return part;
  });
}

// The provider's strings can produce only inert text and these local elements.
// Links, images and HTML remain literal text.
export function ChatText({ value, formatted }: { value: string; formatted: boolean }) {
  if (!formatted) return <p dir="auto">{value}</p>;
  const blocks: { type: "paragraph" | "ordered" | "bullets"; lines: string[] }[] = [];
  let current: typeof blocks[number] | undefined;
  for (const line of value.split(/\r?\n/u)) {
    if (!line.trim()) { current = undefined; continue; }
    const list = /^\s*(?:([-+*])|(\d+)\.)\s+(.+)/u.exec(line);
    const type = list?.[1] ? "bullets" : list?.[2] ? "ordered" : "paragraph";
    if (!current || current.type !== type) {
      current = { type, lines: [] };
      blocks.push(current);
    }
    current.lines.push(list?.[3] ?? line);
  }
  return <>{blocks.map(({ type, lines }, index) => {
    if (type === "paragraph") return <p key={index} dir="auto">{inlineText(lines.join("\n"))}</p>;
    const List = type === "ordered" ? "ol" : "ul";
    return <List key={index} dir="auto">{lines.map((line, item) => <li key={item} dir="auto">{inlineText(line)}</li>)}</List>;
  })}</>;
}

function changedWords(original: string, corrected: string) {
  const before = original.split(/(\s+)/u);
  const after = corrected.split(/(\s+)/u);
  let start = 0;
  while (start < Math.min(before.length, after.length) && before[start] === after[start]) start++;
  let end = 0;
  while (end < Math.min(before.length, after.length) - start &&
    before[before.length - end - 1] === after[after.length - end - 1]) end++;
  return {
    prefix: before.slice(0, start).join(""),
    removed: before.slice(start, before.length - end).join(""),
    added: after.slice(start, after.length - end).join(""),
    suffix: before.slice(before.length - end).join(""),
  };
}

export function CorrectionPreview({ original, corrected, title, before, after, listen, explain, canExplain, onListen }: {
  original: string; corrected: string; title: string; before: string; after: string; listen: string;
  explain: () => void; canExplain: boolean; onListen: () => void;
}) {
  const reduced = useLuganiMotion();
  const [open, setOpen] = useState(false);
  const change = changedWords(original, corrected);
  return <section className="tutor-correction">
    <button type="button" onClick={() => setOpen(value => !value)} aria-expanded={open}>
      <LuganiIcon name="pencil-line" />{title}<LuganiIcon name="caret-down" />
    </button>
    {open && <motion.div initial={reduced ? false : { opacity: 0 }} animate={{ opacity: 1 }}
      transition={reduced ? settled : luganiMotion.component}>
      <dl>
        <div><dt>{before}</dt><dd dir="auto">{change.prefix}<del>{change.removed}</del>{change.suffix}</dd></div>
        <div><dt>{after}</dt><dd dir="auto">{change.prefix}<ins>{change.added}</ins>{change.suffix}</dd></div>
      </dl>
      <div className="tutor-message-actions">
        <Button variant="plain" onClick={onListen}><LuganiIcon name="speaker-high" />{listen}</Button>
        {canExplain && <Button variant="plain" onClick={explain}><LuganiIcon name="book-open" />{title === "Suggested correction" ? "Ask why" : "Nedenini sor"}</Button>}
      </div>
    </motion.div>}
  </section>;
}
