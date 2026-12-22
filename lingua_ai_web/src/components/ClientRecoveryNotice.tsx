import { useEffect, useRef, useState } from 'react';
import { useNetwork } from '../context/NetworkContext';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { listOnlineIntents, subscribeOnlineIntents } from '../utils/onlineIntents';
import { recoverOnlineIntents } from '../api/intentRecovery';
import { discardOnlineIntent } from '../utils/onlineIntents';
import { dataTimeline } from '../utils/dataTimeline';
import { discardOfflineAction, getOfflineQueue, getFailedOfflineActions, subscribeOfflineQueue } from '../utils/offlineQueue';
import { Button } from './ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from './ui/dialog';
import { FeedbackMessage } from '../design/motion-boundary';
import { SystemNotice } from './system/SystemNotice';
import { systemCopy, type SystemCopyKey } from './system/systemCopy';

type ReviewItem = { id: string; kind: string; payload: unknown; journal: boolean };
type MessageKey = Extract<SystemCopyKey, 'actionRejected' | 'actionAwaiting' | 'storageRecovery'>;

/**
 * Saved-action recovery and review (WP09 contract): pending evidence is never
 * discarded without an explicit confirmation, and recovery replays only the
 * original saved operations.
 */
export function ClientRecoveryNotice() {
  const { isOffline } = useNetwork();
  const { token, user } = useAuth();
  const { language } = useLanguage();
  const c = (key: SystemCopyKey, values?: Record<string, string>) => systemCopy(language, key, values);
  const [message, setMessage] = useState<MessageKey>();
  const [review, setReview] = useState<ReviewItem[]>([]);
  const [discarding, setDiscarding] = useState<ReviewItem>();
  const [discardFailed, setDiscardFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      if (!token) { if (active) setMessage(undefined); return; }
      try {
        const items = await listOnlineIntents();
        const oldIntents = items.filter(item => dataTimeline.provenance(item) !== 'CURRENT' || ['timeline', 'provenance'].includes(item.category || ''))
          .map(item => ({ id: item.id, kind: item.kind, payload: item.payload, journal: true }));
        const oldActions = [...getOfflineQueue(), ...getFailedOfflineActions()].filter(item => dataTimeline.provenance(item) !== 'CURRENT' || ['timeline', 'provenance'].includes(item.lastErrorCategory || ''))
          .map(item => ({ id: item.id, kind: item.type, payload: item.payload, journal: false }));
        if (active) setReview([...oldIntents, ...oldActions]);
        if (active) setMessage(items.length ? items.some(item => item.state === 'failed') ? 'actionRejected' : 'actionAwaiting' : undefined);
      } catch { if (active) setMessage('storageRecovery'); }
    };
    void refresh();
    const unsubscribe = subscribeOnlineIntents(() => { void refresh(); });
    const unsubscribeQueue = subscribeOfflineQueue(() => { void refresh(); });
    const unsubscribeTimeline = dataTimeline.subscribe(() => { void refresh(); });
    return () => { active = false; unsubscribe(); unsubscribeQueue(); unsubscribeTimeline(); };
  }, [token, user?.id]);

  const discard = async () => {
    if (!discarding || working.current) return;
    working.current = true; setBusy(true); setDiscardFailed(false);
    try {
      if (discarding.journal) await discardOnlineIntent(discarding.id);
      else await discardOfflineAction(discarding.id);
      setDiscarding(undefined);
    } catch { setDiscardFailed(true); }
    finally { working.current = false; setBusy(false); }
  };

  if (!message && !review.length) return null;
  return <SystemNotice actions={<>
    <Button variant="outline" disabled={isOffline} onClick={async () => {
      try { await recoverOnlineIntents('community'); await recoverOnlineIntents('ai', undefined, true); }
      catch { /* The journal and its explicit recovery state remain visible. */ }
    }}>{c('recoverActions')}</Button>
    {isOffline && <small>{c('recoverOffline')}</small>}
  </>}>
    {message && <p>{c(message)}</p>}
    {!!review.length && <p>{c('reviewIntro')}</p>}
    {review.map(item => <details key={item.id}>
      <summary>{c('reviewAction', { kind: item.kind.replaceAll('-', ' ') })}</summary>
      <p className="sr-only">{c('savedDetails')}</p>
      <pre>{JSON.stringify(item.payload, (key, value) => key === 'base64' ? c('savedImage') : value, 2)}</pre>
      <Button variant="danger" onClick={() => { setDiscardFailed(false); setDiscarding(item); }}>{c('discardAction')}</Button>
    </details>)}
    <Dialog open={!!discarding} onOpenChange={open => { if (!open && !working.current) setDiscarding(undefined); }}>
      <DialogContent open={!!discarding} className="system-dialog">
        <DialogTitle>{c('discardTitle')}</DialogTitle>
        <DialogDescription>{c('discardBody')}</DialogDescription>
        {discardFailed && <FeedbackMessage tone="error">{c('discardFailed')}</FeedbackMessage>}
        <div className="system-dialog-actions">
          <DialogClose asChild><Button variant="outline" disabled={busy}>{c('keepAction')}</Button></DialogClose>
          <Button variant="danger" disabled={busy} onClick={() => void discard()}>{c('discardAction')}</Button>
        </div>
      </DialogContent>
    </Dialog>
  </SystemNotice>;
}
