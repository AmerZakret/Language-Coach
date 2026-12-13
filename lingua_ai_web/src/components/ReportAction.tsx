import { useState } from 'react';
import { useLanguage } from '../context/LanguageContext';
import { reportContent } from '../api/betaApi';

export function ReportAction({ kind, target }: { kind: 'post' | 'author' | 'chat' | 'writing'; target: string }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('other');
  const [explanation, setExplanation] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  return <div className="space-y-2">
    <button type="button" className="btn-secondary text-xs" aria-expanded={open}
      onClick={() => setOpen(!open)}>{t(kind === 'author' ? 'report_author' : 'report_content')}</button>
    {open && <form className="space-y-2" onSubmit={async event => {
      event.preventDefault();
      if (busy) return;
      setBusy(true);
      setStatus('');
      try {
        if (!(await reportContent(kind, target, reason, explanation.trim() || undefined)).submitted) throw new Error('Unacknowledged report');
        setOpen(false);
        setExplanation('');
        setStatus(t('report_received'));
      } catch { setStatus(t('safety_request_failed')); }
      finally { setBusy(false); }
    }}>
      {(kind === 'chat' || kind === 'writing') && <p className="text-sm">{t('private_report_disclosure')}</p>}
      <label className="block">{t('report_reason')}
        <select className="form-input" value={reason} onChange={event => setReason(event.target.value)}>
          {['harassment', 'hate', 'sexual', 'violence', 'spam', 'other'].map(value =>
            <option key={value} value={value}>{t('report_reason_' + value)}</option>)}
        </select>
      </label>
      <label className="block">{t('report_explanation')}
        <textarea className="form-textarea" maxLength={500} rows={2} value={explanation}
          onChange={event => setExplanation(event.target.value)} />
      </label>
      <button className="btn-primary" disabled={busy} type="submit">{t('report_submit')}</button>
    </form>}
    {status && <p role="status" className="text-sm">{status}</p>}
  </div>;
}
