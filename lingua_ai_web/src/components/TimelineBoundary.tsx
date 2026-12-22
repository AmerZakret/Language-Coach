import { Fragment, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { dataTimeline } from '../utils/dataTimeline';
import { useAuth } from '../context/AuthContext';
import { fetchMe } from '../api/authApi';
import { readStoredSession } from '../utils/authSessionStorage';
import { useLanguage } from '../context/LanguageContext';
import { Button } from './ui/button';
import { SystemNotice } from './system/SystemNotice';
import { systemCopy, type SystemCopyKey } from './system/systemCopy';

export function TimelineBoundary({ children }: { children: React.ReactNode }) {
  const state = useSyncExternalStore(dataTimeline.subscribe, dataTimeline.snapshot);
  const { token, updateUser } = useAuth();
  const { language } = useLanguage();
  const profileCurrent = !token || (state.lastConfirmed !== undefined && readStoredSession().profileDataTimelineId === state.lastConfirmed);
  const updateUserRef = useRef(updateUser);
  useEffect(() => { updateUserRef.current = updateUser; }, [updateUser]);
  const [refreshed, setRefreshed] = useState<string>();
  useEffect(() => { dataTimeline.start(); return () => dataTimeline.stop(); }, []);
  useEffect(() => {
    if ((state.status !== 'CHANGED' && profileCurrent) || state.writeState === 'UNAVAILABLE') return;
    let active = true;
    const context = dataTimeline.context();
    void (async () => {
      try {
        if (token && !profileCurrent) {
          const user = await fetchMe();
          if (!active || !dataTimeline.isContext(context)) return;
          await updateUserRef.current(user);
        }
        if (active && dataTimeline.isContext(context)) setRefreshed(state.lastConfirmed);
      } catch { /* Keep stale profile and all dependent mutation surfaces hidden. */ }
    })();
    return () => { active = false; };
  }, [state.status, state.lastConfirmed, state.writeState, token, profileCurrent]);
  const c = (key: SystemCopyKey) => systemCopy(language, key);
  if (state.status === 'CHANGED') return <SystemNotice urgent actions={<Button variant="outline" onClick={() => {
      if (refreshed === state.lastConfirmed) dataTimeline.resumeAfterRefresh(state.lastConfirmed);
      else void dataTimeline.refresh();
    }}>{c('refreshState')}</Button>}>
    <p>{c('restored')}</p>
    {refreshed !== state.lastConfirmed && <p>{c('confirmingAccount')}</p>}
  </SystemNotice>;
  if (state.status === 'UNKNOWN' && navigator.onLine !== false) return <p role="status" className="system-status-line">
    <span className="system-pulse" aria-hidden="true" />{c('confirmingServer')}</p>;
  if (!profileCurrent) return <SystemNotice actions={<Button variant="outline" onClick={() => { void dataTimeline.refresh(); }}>{c('refreshState')}</Button>}>
    <p>{c('connectToConfirm')}</p>
  </SystemNotice>;
  return <Fragment key={state.revision}>
    {(state.writeState !== 'OPEN' || state.status === 'UNAVAILABLE') && <SystemNotice
      actions={<Button variant="outline" onClick={() => { void dataTimeline.refresh(); }}>{c('checkAgain')}</Button>}>
      <p>{c('maintenance')}</p>
    </SystemNotice>}
    {children}
  </Fragment>;
}
