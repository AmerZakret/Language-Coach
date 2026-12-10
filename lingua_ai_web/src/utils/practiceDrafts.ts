import { getOfflineQueueSession } from "./queueSession";

export function practiceDrafts<T>() {
  const drafts = new Map<string, T>();
  let sessionKey: string | undefined;

  function current() {
    const { ownerNamespace, revision } = getOfflineQueueSession();
    const nextSession = JSON.stringify([ownerNamespace, revision]);
    if (nextSession !== sessionKey) {
      drafts.clear();
      sessionKey = nextSession;
    }
    return drafts;
  }

  return {
    read: (language: string) => current().get(language),
    write: (language: string, draft: T) => current().set(language, draft),
  };
}
