import 'language_service.dart';

/// English and Turkish copy for sync, recovery and maintenance surfaces,
/// matching the web `systemCopy` wording.
const _copy = <String, List<String>>{
  'updateRequired': [
    'An app update or a pending-work check is needed. Your saved work is kept; changes are paused.',
    'Bir uygulama güncellemesi veya bekleyen işlerin kontrolü gerekiyor. Kaydedilen çalışmaların korunur; değişiklikler duraklatıldı.',
  ],
  'historyReconcile': [
    'Server history needs a check. Saved actions are kept, but actions from another or unverified history can\'t be sent.',
    'Sunucu geçmişinin kontrol edilmesi gerekiyor. Kayıtlı işlemler korunur, ancak başka veya doğrulanmamış bir geçmişten gelen işlemler gönderilemez.',
  ],
  'reviewSaved': ['Review saved actions', 'Kayıtlı işlemleri incele'],
  'savedTitle': ['Saved actions', 'Kayıtlı işlemler'],
  'savedIntro': [
    'Refresh your current data before repeating an action. Discarding removes only the selected saved copy on this device and sends nothing.',
    'Bir işlemi tekrarlamadan önce güncel verilerini yenile. Silmek yalnızca bu cihazdaki seçili kopyayı kaldırır ve hiçbir şey göndermez.',
  ],
  'originUnverified': ['Origin can\'t be confirmed', 'Kaynağı doğrulanamıyor'],
  'originCurrent': ['Saved for the current server data', 'Güncel sunucu verileri için kaydedildi'],
  'originOther': ['Saved before a server restore', 'Sunucu geri yüklemesinden önce kaydedildi'],
  'discardAction': ['Discard this action', 'Bu işlemi sil'],
  'discardTitle': ['Discard this saved action?', 'Bu kayıtlı işlem silinsin mi?'],
  'discardBody': [
    'This removes the selected action from this device. Server history is not changed, and it can\'t be undone.',
    'Seçilen işlem bu cihazdan kaldırılır. Sunucu geçmişi değişmez ve bu işlem geri alınamaz.',
  ],
  'keepAction': ['Keep it', 'Sakla'],
  'noSaved': [
    'No saved Tutor or Community actions for this account. Other pending progress and vocabulary stay stored.',
    'Bu hesap için kayıtlı Eğitmen veya Topluluk işlemi yok. Diğer bekleyen ilerleme ve kelimeler saklanmaya devam eder.',
  ],
  'close': ['Close', 'Kapat'],
  'storageRecovery': ['Saved actions need recovery. Existing details are kept.', 'Kaydedilen işlemlerin kurtarılması gerekiyor. Mevcut ayrıntılar korunur.'],
};

String systemCopy(String key) {
  final pair = _copy[key];
  if (pair == null) return key;
  return pair[LanguageService().currentLanguage == 'tr' ? 1 : 0];
}

Iterable<String> get systemCopyKeys => _copy.keys;
