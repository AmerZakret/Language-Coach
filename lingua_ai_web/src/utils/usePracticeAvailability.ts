import { useEffect, useState } from 'react';
import apiClient from '../api/apiClient';
import { useAuth } from '../context/AuthContext';
import { useNetwork } from '../context/NetworkContext';

type Practice = 'ai-coach' | 'pronunciation';
type Availability = { available: boolean; externalFeedback?: boolean };

export function usePracticeAvailability(practice: Practice) {
  const { token } = useAuth();
  const { isOffline } = useNetwork();
  const [state, setState] = useState<{ token: string; attempt: number; value: Availability } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!token || isOffline) return;
    const controller = new AbortController();
    const finish = (value: Availability) => {
      if (!controller.signal.aborted) setState({ token, attempt, value });
    };
    void apiClient.get<Availability>(`/${practice}/availability`, { signal: controller.signal, timeout: 5000 })
      .then(({ data }) => finish({ available: data?.available === true, externalFeedback: data?.externalFeedback === true }))
      .catch(() => finish({ available: false }));
    return () => controller.abort();
  }, [attempt, isOffline, practice, token]);
  const availability = !token || isOffline ? { available: false } :
    state?.token === token && state.attempt === attempt ? state.value : null;
  return { availability, refresh: () => setAttempt(previous => previous + 1) };
}
