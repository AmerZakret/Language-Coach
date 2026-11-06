import type { ChatSendInput } from './chat.repositories';
export const CHAT_OWNER = 'aaaaaaaaaaaaaaaaaaaaaaaa';
export const CHAT_OTHER = 'bbbbbbbbbbbbbbbbbbbbbbbb';
export const CHAT_NOW = new Date('2025-06-07T08:09:10.123Z');
export const CHAT_TIMELINE = '11111111-1111-4111-8111-111111111111';
export const syntheticReply = (
  message: string,
  language: string,
  target: string,
) =>
  Promise.resolve({
    reply: `${target}: ${message}`,
    correction: `${language}: corrected`,
  });
export interface ChatContractAdapter {
  send(owner: string, input: ChatSendInput, key: string): Promise<unknown>;
  clear(owner: string, language: string, key: string): Promise<unknown>;
  history(owner: string, language?: string): Promise<unknown>;
  barrier(owner: string, language: string): Promise<unknown>;
}
export function normalizeChatContract(value: unknown) {
  const plain: unknown = JSON.parse(JSON.stringify(value));
  const ids = new Map<string, string>();
  const visit = (v: unknown, key = ''): unknown => {
    if (Array.isArray(v)) return v.map((x) => visit(x));
    if (v && typeof v === 'object')
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => [k, visit(x, k)]),
      );
    if (key === '_id' && typeof v === 'string') {
      if (!/^[0-9a-f]{24}$/.test(v)) throw Error('Invalid synthetic ObjectId');
      if (!ids.has(v)) ids.set(v, 'generated-' + (ids.size + 1));
      return ids.get(v);
    }
    return v;
  };
  return visit(plain);
}
export async function chatContract(a: ChatContractAdapter) {
  const input: ChatSendInput = {
    message: 'hello \\ \0 world',
    language: 'tr',
    targetLanguage: 'English',
  };
  const r: Record<string, unknown> = {};
  r.first = await a.send(CHAT_OWNER, input, 'send');
  r.replayAlias = await a.send(
    CHAT_OWNER,
    { ...input, targetLanguage: 'en' },
    'send',
  );
  r.history = await a.history(CHAT_OWNER);
  r.clear = await a.clear(CHAT_OWNER, 'English', 'clear');
  r.frozenAfterClear = await a.send(CHAT_OWNER, input, 'send');
  r.empty = await a.history(CHAT_OWNER);
  r.later = await a.send(CHAT_OWNER, { ...input, message: 'later' }, 'later');
  r.oldClear = await a.clear(CHAT_OWNER, 'en', 'clear');
  r.otherLanguage = await a.send(
    CHAT_OWNER,
    { ...input, targetLanguage: 'de' },
    'german',
  );
  r.otherOwner = await a.send(CHAT_OTHER, input, 'send');
  r.final = await a.history(CHAT_OWNER, 'en');
  r.german = await a.history(CHAT_OWNER, 'de');
  r.other = await a.history(CHAT_OTHER, 'en');
  r.barrier = await a.barrier(CHAT_OWNER, 'en');
  r.otherBarrier = await a.barrier(CHAT_OTHER, 'en');
  return normalizeChatContract(r);
}
