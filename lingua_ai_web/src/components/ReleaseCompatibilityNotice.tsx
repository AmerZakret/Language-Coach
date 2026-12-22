import { useEffect, useSyncExternalStore } from 'react';
import { releaseCompatibility } from '../utils/releaseCompatibility';
import { WEB_BUILD_ID } from '../utils/clientProtocol';
import { useLanguage } from '../context/LanguageContext';
import { Button } from './ui/button';
import { SystemNotice } from './system/SystemNotice';
import { systemCopy } from './system/systemCopy';

export function ReleaseCompatibilityNotice() {
  const state = useSyncExternalStore(releaseCompatibility.subscribe, releaseCompatibility.snapshot);
  const { language } = useLanguage();
  useEffect(() => { releaseCompatibility.start(); return () => releaseCompatibility.stop(); }, []);
  if (!state.updateRequired && !state.newBuildAvailable) return null;
  const c = (key: Parameters<typeof systemCopy>[1], values?: Record<string, string>) => systemCopy(language, key, values);
  // Mutations are paused only when an update is required; that case interrupts.
  return <SystemNotice tone={state.updateRequired ? 'warning' : 'info'} urgent={state.updateRequired}
    actions={<Button variant={state.updateRequired ? 'default' : 'outline'} onClick={() => window.location.reload()}>{c('reload')}</Button>}>
    <p>{c(state.updateRequired ? 'updateRequired' : 'newBuild')} {c('workPreserved')}</p>
    <small>{c('version', { id: WEB_BUILD_ID })}</small>
  </SystemNotice>;
}
