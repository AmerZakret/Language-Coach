import '../../core/localization/language_service.dart';

String personalText(String key) {
  final pair = _strings[key];
  final lang = LanguageService();
  return pair == null
      ? lang.getString(key)
      : pair[lang.currentLanguage == 'tr' ? 1 : 0];
}

const _strings = <String, List<String>>{
  'edit_profile': ['Edit profile', 'Profili düzenle'],
  'display_name': ['Display name', 'Görünen ad'],
  'edit_hint': [
    'Your display name appears alongside your Community posts.',
    'Görünen adın Topluluk gönderilerinin yanında yer alır.',
  ],
  'invalid_name': [
    'Enter a name with 1–100 characters.',
    '1–100 karakter arasında bir ad gir.',
  ],
  'discard_title': [
    'Discard unsaved changes?',
    'Kaydedilmemiş değişiklikler silinsin mi?',
  ],
  'discard_body': [
    'Your current display name will stay the same.',
    'Geçerli görünen adın aynı kalacak.',
  ],
  'discard': ['Discard changes', 'Değişiklikleri sil'],
  'keep_editing': ['Keep editing', 'Düzenlemeye devam et'],
  'profile_saved': ['Profile saved.', 'Profil kaydedildi.'],
  'profile_failed': [
    'Could not save your profile. Try again.',
    'Profilin kaydedilemedi. Tekrar dene.',
  ],
  'guest_learner': ['Guest learner', 'Misafir öğrenci'],
  'guest_help': [
    'Guest progress is stored on this device. Sign in or create an account to use account features.',
    'Misafir ilerlemesi bu cihazda saklanır. Hesap özellikleri için oturum aç veya hesap oluştur.',
  ],
  'sign_in_choices': [
    'Sign in or create an account',
    'Oturum aç veya hesap oluştur',
  ],
  'settings_search': ['Search settings', 'Ayarlarda ara'],
  'settings_none': [
    'No settings match your search.',
    'Aramana uygun ayar bulunamadı.',
  ],
  'feedback': ['Sound & haptics', 'Ses ve dokunsal geri bildirim'],
  'accessibility': ['Accessibility', 'Erişilebilirlik'],
  'data_sync': ['Data & sync', 'Veri ve eşitleme'],
  'about_lugani': ['About Lugani', 'Lugani hakkında'],
  'device_settings': [
    'These preferences apply on this device.',
    'Bu tercihler bu cihazda geçerlidir.',
  ],
  'theme_light': ['Light', 'Açık'],
  'theme_dark': ['Dark', 'Koyu'],
  'theme_system': ['System', 'Sistem'],
  'theme': ['Theme', 'Tema'],
  'preview_sounds': ['Preview sounds', 'Sesleri önizle'],
  'preview_correct': ['Correct answer', 'Doğru yanıt'],
  'preview_wrong': ['Incorrect answer', 'Yanlış yanıt'],
  'preview_complete': ['Lesson completion', 'Ders tamamlama'],
  'haptics_unavailable': [
    'Haptic feedback is unavailable on this platform.',
    'Bu platformda dokunsal geri bildirim kullanılamıyor.',
  ],
  'accessibility_help': [
    'Lugani also follows your system’s reduced-motion preference.',
    'Lugani, sisteminin hareketi azaltma tercihini de izler.',
  ],
  'connection': ['Server connection', 'Sunucu bağlantısı'],
  'connected': ['Connected', 'Bağlı'],
  'connection_offline': ['Offline', 'Çevrimdışı'],
  'queued_changes': ['Queued changes', 'Sıradaki değişiklikler'],
  'review_changes': [
    'Changes that need review',
    'İncelenmesi gereken değişiklikler',
  ],
  'sync_help': [
    'Queued learning changes stay saved on this device and are retried when the server is reachable.',
    'Sıradaki öğrenme değişiklikleri bu cihazda saklanır ve sunucuya erişildiğinde yeniden denenir.',
  ],
  'build_label': ['Build', 'Derleme'],
  'licenses': ['Open-source licenses', 'Açık kaynak lisansları'],
};
