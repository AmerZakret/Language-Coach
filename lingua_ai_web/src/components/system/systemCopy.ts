import type { InterfaceLanguage } from "../../types/language";

/** English and Turkish copy for system, sync and recovery notices. */
const copy = {
  updateRequired: ["An app update or a pending-work check is needed. Changes are paused until then.", "Bir uygulama güncellemesi veya bekleyen işlerin kontrolü gerekiyor. O zamana kadar değişiklikler duraklatıldı."],
  newBuild: ["A newer version of Lugani is available.", "Lugani'nin daha yeni bir sürümü mevcut."],
  workPreserved: ["Your saved work and account data are kept.", "Kaydedilen çalışmaların ve hesap verilerin korunur."],
  reload: ["Reload Lugani", "Lugani'yi yeniden yükle"],
  version: ["Version {id}", "Sürüm {id}"],
  restored: ["Server data was restored. Some pending actions were made before the restore and need a review.", "Sunucu verileri geri yüklendi. Bekleyen bazı işlemler geri yüklemeden önce yapıldı ve gözden geçirilmesi gerekiyor."],
  refreshState: ["Refresh", "Yenile"],
  confirmingAccount: ["Confirming your current account data. Pending actions stay saved.", "Güncel hesap verilerin doğrulanıyor. Bekleyen işlemler kayıtlı kalır."],
  confirmingServer: ["Checking server data…", "Sunucu verileri kontrol ediliyor…"],
  connectToConfirm: ["Connect to confirm your current account data. Your session and pending actions stay saved.", "Güncel hesap verilerini doğrulamak için bağlan. Oturumun ve bekleyen işlemlerin kayıtlı kalır."],
  maintenance: ["Lugani is recovering or under maintenance. Pending actions are kept.", "Lugani kurtarılıyor veya bakımda. Bekleyen işlemler korunur."],
  checkAgain: ["Check again", "Tekrar kontrol et"],
  actionRejected: ["A saved action was rejected or conflicted. Check the latest history or feed before trying again. Its details are kept.", "Kaydedilen bir işlem reddedildi veya çakıştı. Tekrar denemeden önce güncel geçmişi veya akışı kontrol et. Ayrıntıları korunur."],
  actionAwaiting: ["A previous action is waiting for confirmation. Recovery uses the original saved action; nothing is lost.", "Önceki bir işlem onay bekliyor. Kurtarma, kaydedilen asıl işlemi kullanır; hiçbir şey kaybolmaz."],
  storageRecovery: ["Saved actions need recovery. Existing details are kept.", "Kaydedilen işlemlerin kurtarılması gerekiyor. Mevcut ayrıntılar korunur."],
  reviewIntro: ["Some saved actions were made before server data was restored, or their origin can't be confirmed. Review your current data, then repeat any action you still want.", "Bazı kayıtlı işlemler sunucu verileri geri yüklenmeden önce yapıldı veya kaynakları doğrulanamıyor. Güncel verilerini gözden geçir, sonra hâlâ istediğin işlemi yeniden yap."],
  reviewAction: ["Review saved action: {kind}", "Kayıtlı işlemi incele: {kind}"],
  savedDetails: ["Saved details", "Kayıtlı ayrıntılar"],
  savedImage: ["[saved image]", "[kayıtlı görsel]"],
  discardAction: ["Discard this action", "Bu işlemi sil"],
  discardTitle: ["Discard this saved action?", "Bu kayıtlı işlem silinsin mi?"],
  discardBody: ["This removes the selected action and its saved details from this device. It can't be undone.", "Seçilen işlem ve kayıtlı ayrıntıları bu cihazdan kaldırılır. Bu işlem geri alınamaz."],
  keepAction: ["Keep it", "Sakla"],
  discardFailed: ["The action couldn't be discarded. It is still saved.", "İşlem silinemedi. Hâlâ kayıtlı."],
  recoverActions: ["Recover saved actions", "Kayıtlı işlemleri kurtar"],
  recoverOffline: ["Connect to recover saved actions.", "Kayıtlı işlemleri kurtarmak için bağlan."],
} as const;

export type SystemCopyKey = keyof typeof copy;

export function systemCopy(language: InterfaceLanguage, key: SystemCopyKey, values: Record<string, string | number> = {}) {
  let text: string = copy[key][language === "tr" ? 1 : 0];
  for (const [name, value] of Object.entries(values)) text = text.replaceAll(`{${name}}`, String(value));
  return text;
}

export const systemCopyKeys = Object.keys(copy) as SystemCopyKey[];
