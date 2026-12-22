import { useRef, useState, useSyncExternalStore } from "react";
import { motion } from "motion/react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { useLanguage } from "../../context/LanguageContext";
import { luganiMotion, settled, useLuganiMotion } from "../../design/motion";
import { FeedbackMessage } from "../../design/motion-boundary";
import { getFailedOfflineActions, getOfflineQueue, subscribeOfflineQueue } from "../../utils/offlineQueue";
import { getUserProgressKey } from "../../utils/userKey";
import { useSessionGuard } from "../../utils/useSessionGuard";
import { Button } from "../ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "../ui/dialog";
import { clearSignOutEntry, dismissInvitation, invitationDismissed, setSignOutEntry } from "./entry";
import { welcomeCopy } from "./welcomeCopy";
import type { WelcomeCopyKey } from "./welcomeCopy";

/* Queued and failed work for the current owner; unreadable state counts as pending. */
function usePendingCount() {
  return useSyncExternalStore(subscribeOfflineQueue, () => {
    try { return getOfflineQueue().length + getFailedOfflineActions().length; }
    catch { return 1; }
  }, () => 0);
}

/*
 * Optional, dismissible invitation after a guest finishes a lesson. It never
 * registers, merges, or transfers anything. Choosing an account path explains
 * that guest progress stays with the guest session, then uses the existing
 * confirmed sign-out before opening the requested authentication screen.
 */
export function AccountInvitation() {
  const { user, isGuest, token, logout } = useAuth();
  const { language } = useLanguage();
  const c = (key: WelcomeCopyKey) => welcomeCopy(language, key);
  const owner = getUserProgressKey(user, isGuest, token);
  const capture = useSessionGuard(owner);
  const reduced = useLuganiMotion();
  const navigate = useNavigate();
  const pending = usePendingCount();
  const [hidden, setHidden] = useState(() => invitationDismissed(owner));
  const [target, setTarget] = useState<"/register" | "/login">();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const submitting = useRef(false);

  if (!isGuest || hidden) return null;

  async function leave() {
    const current = capture();
    if (!target || submitting.current || !current() || pending > 0) return;
    submitting.current = true;
    setBusy(true);
    setFailed(false);
    const destination = target;
    setSignOutEntry(destination);
    try {
      await logout();
      navigate(destination, { replace: true });
    } catch {
      clearSignOutEntry();
      if (current()) setFailed(true);
    } finally {
      submitting.current = false;
      if (current()) setBusy(false);
    }
  }

  return <motion.aside className="account-invite" aria-labelledby="account-invite-title"
    initial={reduced ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
    transition={reduced ? settled : { ...luganiMotion.page, delay: 0.25 }}>
    <h2 id="account-invite-title">{c("inviteTitle")}</h2>
    <p>{c("inviteBody")}</p>
    <div className="account-invite-actions">
      <Button variant="outline" onClick={() => setTarget("/register")}>{c("createAccount")}</Button>
      <Button variant="plain" className="account-invite-dismiss" onClick={() => setTarget("/login")}>{c("signIn")}</Button>
      <Button variant="plain" className="account-invite-dismiss" onClick={() => { dismissInvitation(owner); setHidden(true); }}>
        {c("inviteDismiss")}
      </Button>
    </div>
    <Dialog open={!!target} onOpenChange={open => { if (!submitting.current && !open) { setTarget(undefined); setFailed(false); } }}>
      <DialogContent open={!!target} className="entry-dialog">
        <DialogTitle>{c("leaveGuestTitle")}</DialogTitle>
        <DialogDescription>{c(pending > 0 ? "leavePending" : "leaveGuestBody")}</DialogDescription>
        {failed && <FeedbackMessage tone="error">{c("leaveFailed")}</FeedbackMessage>}
        <div className="entry-dialog-actions">
          <DialogClose asChild><Button variant="outline" disabled={busy}>{c("stayGuest")}</Button></DialogClose>
          {pending === 0 && <Button disabled={busy} onClick={() => void leave()}>
            {c(target === "/login" ? "leaveConfirmSignIn" : "leaveConfirmRegister")}
          </Button>}
        </div>
      </DialogContent>
    </Dialog>
  </motion.aside>;
}
