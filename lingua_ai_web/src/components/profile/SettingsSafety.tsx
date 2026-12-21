import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useAuth } from "../../context/AuthContext";
import { useLanguage } from "../../context/LanguageContext";
import { useNetwork } from "../../context/NetworkContext";
import { useProgress } from "../../context/ProgressContext";
import { listBlocks, setBlocked } from "../../api/betaApi";
import { dataTimeline } from "../../utils/dataTimeline";
import { getFailedOfflineActions, getOfflineQueue, subscribeOfflineQueue } from "../../utils/offlineQueue";
import { backendReachability } from "../../utils/backendReachability";
import { playFeedback } from "../../utils/soundService";
import { Button } from "../ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "../ui/dialog";
import { FeedbackMessage } from "../../design/motion-boundary";
import { profileCopy } from "./profileCopy";

type Capture = () => () => boolean;

export function SignOut({ capture, guest = false }: { capture: Capture; guest?: boolean }) {
  const { logout } = useAuth();
  const { t, language } = useLanguage();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  return <Dialog open={open} onOpenChange={next => {
    if (submitting.current) return;
    setError(false);
    setOpen(next);
  }}>
    <DialogTrigger asChild><Button variant="outline">{guest ? profileCopy(language, "signInChoices") : t("logout")}</Button></DialogTrigger>
    <DialogContent open={open} className="personal-dialog">
      <DialogTitle>{profileCopy(language, "logoutTitle")}</DialogTitle>
      <DialogDescription>{t("logout_confirm")}</DialogDescription>
      {error && <FeedbackMessage tone="error" className="personal-error">{t("logout_unconfirmed")}</FeedbackMessage>}
      <div className="personal-actions">
        <DialogClose asChild><Button variant="outline" disabled={busy}>{t("cancel")}</Button></DialogClose>
        <Button variant="danger" disabled={busy} onClick={async () => {
          const current = capture();
          if (submitting.current || !current()) return;
          submitting.current = true;
          setBusy(true);
          setError(false);
          try { await logout(); }
          catch { if (current()) setError(true); }
          finally {
            submitting.current = false;
            if (current()) setBusy(false);
          }
        }}>{t(busy ? "loading" : "logout")}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}

type Block = { id: string; name: string };

export function BlockedUsers({ capture }: { capture: Capture }) {
  const { t } = useLanguage();
  const [items, setItems] = useState<Block[]>();
  const [selected, setSelected] = useState<Block>();
  const [revision, retry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [writeError, setWriteError] = useState(false);
  const [notice, setNotice] = useState(false);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  useEffect(() => {
    const current = capture();
    let active = true;
    void listBlocks().then(blocks => {
      if (active && current()) setItems(blocks);
    }).catch(() => {
      if (active && current()) setFailed(true);
    });
    return () => { active = false; };
  }, [capture, revision]);

  return <section className="personal-blocks">
    <h3>{t("blocked_users")}</h3>
    {notice && <FeedbackMessage className="personal-saved">{t("unblock_saved")}</FeedbackMessage>}
    {failed ? <div className="personal-actions">
      <p role="alert">{t("safety_request_failed")}</p>
      <Button variant="outline" onClick={() => { setFailed(false); retry(value => value + 1); }}>{t("retry")}</Button>
    </div> : !items ? <p role="status">{t("loading")}</p>
      : !items.length ? <p>{t("no_blocked_users")}</p>
      : <ul>{items.map(item => <li className="personal-row" key={item.id}>
        <bdi>{item.name}</bdi>
        <Button variant="outline" aria-haspopup="dialog" onClick={() => {
          setSelected(item); setWriteError(false); setNotice(false);
        }}>{t("unblock_user")}</Button>
      </li>)}</ul>}
    <Dialog open={!!selected} onOpenChange={open => { if (!open && !submitting.current) setSelected(undefined); }}>
      <DialogContent open={!!selected} className="personal-dialog">
        <DialogTitle>{t("unblock_user")}</DialogTitle>
        <DialogDescription>{t("unblock_confirm")}</DialogDescription>
        {selected && <p dir="auto">{selected.name}</p>}
        {writeError && <FeedbackMessage tone="error">{t("safety_request_failed")}</FeedbackMessage>}
        <div className="personal-actions">
          <DialogClose asChild><Button variant="outline" disabled={busy}>{t("cancel")}</Button></DialogClose>
          <Button disabled={!selected || busy} onClick={async () => {
            const current = capture();
            if (!selected || submitting.current || !current()) return;
            submitting.current = true;
            setBusy(true);
            setWriteError(false);
            try {
              if ((await setBlocked(selected.id, false)).blocked !== false) throw new Error("Unacknowledged update");
              if (!current()) return;
              setItems(previous => previous?.filter(item => item.id !== selected.id));
              setSelected(undefined);
              setNotice(true);
            } catch {
              if (current()) setWriteError(true);
            } finally {
              submitting.current = false;
              if (current()) setBusy(false);
            }
          }}>{t(busy ? "loading" : "unblock_user")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  </section>;
}

export function DataSettings({ capture }: { capture: Capture }) {
  const { t, language } = useLanguage();
  const { isOffline } = useNetwork();
  const { progress, resetProgress } = useProgress();
  const timeline = useSyncExternalStore(dataTimeline.subscribe, dataTimeline.snapshot);
  const pending = useSyncExternalStore(subscribeOfflineQueue, () => getOfflineQueue().length);
  const failed = useSyncExternalStore(subscribeOfflineQueue, () => getFailedOfflineActions().length);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  const [pendingResetEpoch, setPendingResetEpoch] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const number = new Intl.NumberFormat(language);

  return <>
    <dl className="personal-data">
      <div><dt>{profileCopy(language, "connection")}</dt><dd>{profileCopy(language, isOffline ? "offline" : "online")}</dd></div>
      <div><dt>{profileCopy(language, "pending")}</dt><dd>{number.format(pending)}</dd></div>
      {failed > 0 && <div><dt>{profileCopy(language, "needsReview")}</dt><dd>{number.format(failed)}</dd></div>}
    </dl>
    <p>{profileCopy(language, "syncHelp")}</p>
    {timeline.status === "CHANGED" && <p className="personal-warning" role="status">{profileCopy(language, "recovery")}</p>}
    {isOffline && <Button variant="outline" onClick={() => { void backendReachability.refresh(); }}>{t("retry")}</Button>}
    {pendingResetEpoch !== null && (progress.progressEpoch ?? pendingResetEpoch) === pendingResetEpoch &&
      <p role="status">{t("reset_pending")}</p>}
    <Dialog open={open} onOpenChange={next => {
      if (submitting.current) return;
      setError(false);
      setOpen(next);
    }}>
      <DialogTrigger asChild><Button variant="outline">{t("reset_progress_btn")}</Button></DialogTrigger>
      <DialogContent open={open} className="personal-dialog">
        <DialogTitle>{t("reset_progress_btn")}</DialogTitle>
        <DialogDescription>{t("reset_confirm_msg")}</DialogDescription>
        {error && <FeedbackMessage tone="error">{t("profile_save_failed")}</FeedbackMessage>}
        <div className="personal-actions">
          <DialogClose asChild><Button variant="outline" disabled={busy}>{t("cancel")}</Button></DialogClose>
          <Button variant="danger" disabled={busy} onClick={async () => {
            const current = capture();
            if (submitting.current || !current()) return;
            submitting.current = true;
            setBusy(true);
            setError(false);
            try {
              const status = await resetProgress();
              if (!current() || status === "cancelled") return;
              if (status === "saved") playFeedback("confirm");
              setPendingResetEpoch(previous => current() ? status === "pending" ? progress.progressEpoch ?? 0 : null : previous);
              setOpen(previous => current() ? false : previous);
            } catch {
              if (current()) setError(true);
            } finally {
              submitting.current = false;
              if (current()) setBusy(false);
            }
          }}>{t(busy ? "loading" : "yes_reset_all")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  </>;
}
