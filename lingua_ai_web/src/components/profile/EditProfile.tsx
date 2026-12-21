import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useBlocker } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { useLanguage } from "../../context/LanguageContext";
import { updateProfile } from "../../api/authApi";
import { useSessionGuard } from "../../utils/useSessionGuard";
import { getUserProgressKey } from "../../utils/userKey";
import { useMediaQuery } from "../../design/motion";
import { FeedbackMessage } from "../../design/motion-boundary";
import { playFeedback } from "../../utils/soundService";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogContent, DialogTitle, DialogTrigger } from "../ui/dialog";
import { Input } from "../ui/input";
import { LuganiIcon } from "../common/LuganiIcon";
import { profileCopy } from "./profileCopy";

export function EditProfile({ name, onSaved }: { name: string; onSaved: () => void }) {
  const { user, isGuest, token, updateUser } = useAuth();
  const { t, language } = useLanguage();
  const capture = useSessionGuard(getUserProgressKey(user, isGuest, token));
  const narrow = useMediaQuery("(max-width: 640px)");
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(name);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const hadConfirmation = useRef(false);
  const dirty = open && value.trim() !== name.trim();
  const blocker = useBlocker(() => (dirty || submitting.current) && capture()());
  const confirming = open && !busy && (confirm || blocker.state === "blocked");

  useLayoutEffect(() => {
    if (confirming) keepButton.current?.focus();
    else if (open && hadConfirmation.current) nameInput.current?.focus();
    hadConfirmation.current = confirming;
  }, [confirming, open]);

  useEffect(() => {
    if (!dirty && !busy) return;
    const current = capture();
    const protect = (event: BeforeUnloadEvent) => {
      if (!current()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [dirty, busy, capture]);

  // An acknowledged save can close the editor while a navigation is waiting.
  // Leave the learner on their saved profile and clear that pending attempt.
  useEffect(() => {
    if (!open && blocker.state === "blocked") blocker.reset();
  }, [open, blocker]);

  function keepEditing() {
    if (blocker.state === "blocked") blocker.reset();
    setConfirm(false);
  }

  function discardEdits() {
    if (blocker.state === "blocked") blocker.proceed();
    setOpen(false);
    setConfirm(false);
  }

  function changeOpen(next: boolean) {
    if (submitting.current) return;
    if (next) {
      setValue(name);
      setError("");
      setConfirm(false);
    } else if (confirming) {
      keepEditing();
      return;
    } else if (dirty) {
      setConfirm(true);
      return;
    }
    setOpen(next);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (submitting.current || confirming || isGuest || !token) return;
    const draft = value.trim();
    if (!draft || draft.length > 100) {
      setError(profileCopy(language, "invalidName"));
      return;
    }
    if (!dirty) { setOpen(false); return; }
    const current = capture();
    if (!current()) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const updated = await updateProfile({ name: draft });
      if (!current() || updated.id !== user?.id) return;
      await updateUser(updated);
      if (!current()) return;
      setOpen(false);
      onSaved();
      playFeedback("confirm");
    } catch {
      if (current()) setError(t("profile_save_failed"));
    } finally {
      submitting.current = false;
      if (current()) setBusy(false);
    }
  }

  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger asChild><Button><LuganiIcon name="pencil-line" />{profileCopy(language, "edit")}</Button></DialogTrigger>
    <DialogContent open={open} presentation={narrow ? "sheet" : "dialog"} className="personal-dialog"
      role={confirming ? "alertdialog" : "dialog"}>
      <DialogTitle>{profileCopy(language, confirming ? "discardTitle" : "edit")}</DialogTitle>
      <DialogDescription>{profileCopy(language, confirming ? "discardHint" : "editHint")}</DialogDescription>
      {confirming ? <div className="personal-actions">
        <Button ref={keepButton} variant="outline" onClick={keepEditing}>{profileCopy(language, "keep")}</Button>
        <Button variant="danger" onClick={discardEdits}>{profileCopy(language, "discard")}</Button>
      </div> : <form onSubmit={save} className="personal-form" aria-busy={busy}>
        <label htmlFor="personal-name-input">{profileCopy(language, "displayName")}</label>
        <Input ref={nameInput} id="personal-name-input" value={value} dir="auto" autoComplete="name"
          required maxLength={100} readOnly={busy}
          aria-describedby={error ? "personal-edit-error" : undefined} aria-invalid={!!error}
          onChange={event => { setValue(event.target.value); setError(""); }} />
        {error && <FeedbackMessage tone="error" className="personal-error"><span id="personal-edit-error">{error}</span></FeedbackMessage>}
        <div className="personal-actions">
          <Button variant="outline" type="button" disabled={busy} onClick={() => changeOpen(false)}>{t("cancel")}</Button>
          <Button type="submit" disabled={busy || !dirty}>{busy ? t("loading") : profileCopy(language, "saveProfile")}</Button>
        </div>
      </form>}
    </DialogContent>
  </Dialog>;
}
