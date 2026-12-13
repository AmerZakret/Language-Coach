import apiClient from './apiClient';
import { dataTimeline } from '../utils/dataTimeline';
import { getSessionRequestConfig, isSessionCurrent } from '../utils/queueSession';

async function write<T>(path: string, body?: object, method: 'post' | 'put' | 'delete' = 'post') {
  const scoped = path !== '/auth/recovery';
  const config = scoped ? getSessionRequestConfig() : undefined;
  await dataTimeline.ensureDiscovered();
  if (config && !isSessionCurrent(config.sessionSnapshot)) throw new Error('Session changed');
  const request = { ...dataTimeline.capture(), ...config };
  return (method === 'delete' ? await apiClient.delete<T>(path, request)
    : await apiClient[method]<T>(path, body, request)).data;
}

export const reportContent = (kind: 'post' | 'author' | 'chat' | 'writing', target: string, reason: string, explanation?: string) =>
  write<{ submitted: boolean }>('/beta/reports', { kind, target, reason, explanation });
export const setBlocked = (id: string, blocked: boolean) =>
  write<{ blocked: boolean }>('/beta/blocks/' + encodeURIComponent(id), undefined, blocked ? 'put' : 'delete');
export const listBlocks = async () =>
  (await apiClient.get<{ items: { id: string; name: string }[] }>('/beta/blocks')).data.items;
export const requestRecovery = (email: string) => write<{ reference: string }>('/auth/recovery', { email });
export const requestDeletion = (password?: string) => write<{ status: string }>('/auth/deletion', password === undefined ? { confirmGuestRemoval: true } : { password });
export const deletionStatus = async () =>
  (await apiClient.get<{ status: string }>('/auth/deletion', getSessionRequestConfig())).data;
