import { useAuth } from '../context/AuthContext';
import { getUserProgressKey } from '../utils/userKey';
import { useSessionGuard } from '../utils/useSessionGuard';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from './ui/dialog';
import { useEffect, useRef, useState } from 'react';
import { useLanguage } from '../context/LanguageContext';
import { deletionStatus, requestDeletion, requestRecovery } from '../api/betaApi';

export function RecoveryRequest({ email }: { email: string }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  return <div className="space-y-2">
    <button type="button" className="btn-secondary" onClick={() => setOpen(!open)} aria-expanded={open}>
      {t('recovery_request')}
    </button>
    {open && <>
      <p>{t('recovery_help')}</p>
      <button type="button" className="btn-primary" disabled={busy || !email.includes('@')} onClick={async () => {
        setBusy(true);
        try { setReference(t('recovery_reference') + ' ' + (await requestRecovery(email)).reference); }
        catch { setReference(t('safety_request_failed')); }
        finally { setBusy(false); }
      }}>{t('recovery_submit')}</button>
    </>}
    {reference && <p role="status">{reference}</p>}
  </div>;
}

export function AccountDeletion({ guest }: { guest: boolean }) {
  const { t } = useLanguage();
  const { user, token, isGuest } = useAuth();
  const capture = useSessionGuard(getUserProgressKey(user, isGuest, token));
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const submitting = useRef(false);

  useEffect(() => {
    const current = capture();
    let active = true;
    void deletionStatus().then(result => {
      if (active && current() && result.status === 'pending') setPending(true);
    }).catch(() => {});
    return () => { active = false; };
  }, [capture]);

  if (pending) return <p role="status">{t('deletion_pending')}</p>;
  return <Dialog open={open} onOpenChange={next => {
    if (submitting.current) return;
    setOpen(next);
    setPassword('');
    setError(false);
  }}>
    <DialogTrigger asChild><Button variant="outline">{t('deletion_request')}</Button></DialogTrigger>
    <DialogContent open={open} className="personal-dialog">
      <DialogTitle>{t('deletion_request')}</DialogTitle>
      <DialogDescription>{t(guest ? 'guest_deletion_disclosure' : 'deletion_disclosure')}</DialogDescription>
      <form className="personal-form" aria-busy={busy} onSubmit={async event => {
        event.preventDefault();
        const current = capture();
        if (submitting.current || !current() || (!guest && !password)) return;
        submitting.current = true;
        setBusy(true);
        setError(false);
        try {
          if ((await requestDeletion(guest ? undefined : password)).status !== 'pending') throw new Error('Unacknowledged request');
          if (current()) { setOpen(false); setPending(true); }
        } catch { if (current()) setError(true); }
        finally {
          submitting.current = false;
          if (current()) { setPassword(''); setBusy(false); }
        }
      }}>
        {!guest && <label className="personal-setting-field">{t('password')}
          <Input type="password" required autoComplete="current-password" readOnly={busy}
            maxLength={128} value={password} onChange={event => setPassword(event.target.value)} />
        </label>}
        {error && <p role="alert" className="personal-error">{t('safety_request_failed')}</p>}
        <div className="personal-actions">
          <DialogClose asChild><Button variant="outline" disabled={busy}>{t('cancel')}</Button></DialogClose>
          <Button type="submit" variant="danger" disabled={busy || (!guest && !password)}>{t(busy ? 'loading' : 'deletion_submit')}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}
