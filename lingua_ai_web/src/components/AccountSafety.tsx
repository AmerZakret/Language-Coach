import { useEffect, useState } from 'react';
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
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    void deletionStatus().then(result => {
      if (active && result.status === 'pending') setPending(true);
    }).catch(() => {});
    return () => { active = false; };
  }, []);
  if (pending) return <p role="status">{t('deletion_pending')}</p>;
  return <div className="space-y-2">
    <button type="button" className="btn-secondary" aria-expanded={open} onClick={() => {
      setOpen(!open);
      setPassword('');
    }}>{t('deletion_request')}</button>
    {open && <form className="space-y-2" onSubmit={async event => {
      event.preventDefault();
      if (busy) return;
      setBusy(true);
      setError(false);
      try {
        if ((await requestDeletion(guest ? undefined : password)).status !== 'pending') throw new Error('Unacknowledged request');
        setPending(true);
      } catch { setError(true); }
      finally { setPassword(''); setBusy(false); }
    }}>
      <p>{t(guest ? 'guest_deletion_disclosure' : 'deletion_disclosure')}</p>
      {!guest && <label className="block">{t('password')}
        <input className="form-input" type="password" required autoComplete="current-password"
          maxLength={128} value={password} onChange={event => setPassword(event.target.value)} />
      </label>}
      <button type="submit" disabled={busy || (!guest && !password)} className="btn-danger">{t('deletion_submit')}</button>
      {error && <p role="alert">{t('safety_request_failed')}</p>}
    </form>}
  </div>;
}
