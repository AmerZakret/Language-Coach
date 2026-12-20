import { useState } from "react";
import { Link } from "react-router-dom";
import { useLanguage } from "../../context/LanguageContext";
import { useMediaQuery } from "../../design/motion";
import { playFeedback } from "../../utils/soundService";
import { LuganiIcon } from "../common/LuganiIcon";
import { Avatar } from "../ui/avatar";
import { Button } from "../ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogTrigger } from "../ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";

const destinations = [
  { to: "/profile", label: "profile", icon: "user" },
  { to: "/settings", label: "settings", icon: "gear" },
] as const;

export function AccountMenu({ name, quiet }: { name?: string; quiet?: boolean }) {
  const { t } = useLanguage();
  const compact = useMediaQuery("(max-width: 900px)");
  const [open, setOpen] = useState(false);
  const initial = Array.from(name?.trim() ?? "")[0]?.toLocaleUpperCase();
  const label = t("profile_settings_title");
  const trigger = <Button variant="plain" className="lugani-avatar" aria-label={label}>
    <Avatar>{initial || <LuganiIcon name="user" />}</Avatar>
  </Button>;

  function select() {
    if (!quiet) playFeedback("select");
    setOpen(false);
  }

  if (compact) return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild>{trigger}</DialogTrigger>
    <DialogContent open={open} presentation="sheet" aria-describedby={undefined}>
      <div className="lugani-sheet-title">
        <DialogTitle>{label}</DialogTitle>
        <DialogClose asChild><Button variant="ghost" aria-label={t("cancel")}><LuganiIcon name="x" /></Button></DialogClose>
      </div>
      <div className="lugani-sheet-links">
        {destinations.map(item => <Link key={item.to} to={item.to} onClick={select}>
          <LuganiIcon name={item.icon} />{t(item.label)}
        </Link>)}
      </div>
    </DialogContent>
  </Dialog>;

  return <DropdownMenu dir={document.documentElement.dir === "rtl" ? "rtl" : "ltr"} open={open} onOpenChange={setOpen}>
    <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
    <DropdownMenuContent open={open}>
      {destinations.map(item => <DropdownMenuItem key={item.to} asChild onSelect={select}>
        <Link to={item.to}><LuganiIcon name={item.icon} />{t(item.label)}</Link>
      </DropdownMenuItem>)}
    </DropdownMenuContent>
  </DropdownMenu>;
}
