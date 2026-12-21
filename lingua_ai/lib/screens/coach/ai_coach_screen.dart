import 'dart:async';
import 'package:flutter/services.dart';
import '../../widgets/safety_actions.dart';
import '../../services/data_timeline.dart';
import 'package:flutter/material.dart';
import '../../widgets/lugani_learning.dart';
import '../../core/theme/app_theme.dart';
import '../../core/routes/app_routes.dart';
import '../../widgets/bottom_nav_bar.dart';
import '../../core/localization/language_service.dart';
import '../../services/auth_service.dart';
import '../../services/api_response.dart';
import '../../services/ai_coach_api_service.dart';
import '../../core/localization/target_language_service.dart';
import '../../services/theme_service.dart';
import '../../services/connectivity_service.dart';
import '../../services/practice_drafts.dart';
import '../../services/practice_availability.dart';
import '../../services/sound_service.dart';
import '../../services/flashcard_service.dart';
import '../../core/localization/target_language.dart';
import '../../core/theme/lugani_motion.dart';
import '../../core/theme/lugani_tokens.dart';
import '../flashcards/vocabulary_editor.dart';
import '../flashcards/vocabulary_widgets.dart';
import 'tutor_content.dart';

class AiCoachScreen extends StatefulWidget {
  const AiCoachScreen({super.key});

  @override
  State<AiCoachScreen> createState() => _AiCoachScreenState();
}

class _AiCoachScreenState extends State<AiCoachScreen> {
  static final _drafts = PracticeDrafts<String>();
  late String _draftLanguage;
  final TextEditingController _messageController = TextEditingController();
  final ScrollController _scrollController = ScrollController();
  final FocusNode _composerFocus = FocusNode();
  final VocabularySpeech _speech = VocabularySpeech();
  final _saved = <({String word, String translation, bool pending})>[];
  final _messageKeys = <int, GlobalKey>{};
  late bool _offline;
  bool _nearLatest = true;
  final AiCoachApiService _apiService = AiCoachApiService();

  late SessionSnapshot _visibleSession;
  String? _recoveryMessage;
  bool _isLoading = false;
  bool _isHistoryLoading = true;
  int _historyRequestRevision = 0;
  final List<Map<String, dynamic>> _messages = [];

  int _timelineRevision = DataTimeline().revision;
  void _onDataTimelineChanged() {
    if (_timelineRevision == DataTimeline().revision) return;
    _timelineRevision = DataTimeline().revision;
    _historyBoundary(preserveDraft: true);
  }

  @override
  void initState() {
    super.initState();
    TargetLanguageService().addListener(_historyBoundary);
    _visibleSession = AuthService().captureSession();
    AuthService().addListener(_onSessionChanged);
    DataTimeline().addListener(_onDataTimelineChanged);
    _offline = ConnectivityService().isOffline;
    ConnectivityService().addListener(_onConnectivityChanged);
    _scrollController.addListener(_updateScroll);
    _loadHistory();
    _checkAvailability();
    _messageController.addListener(_saveDraft);
  }

  bool _checkedRoute = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_checkedRoute) return;
    _checkedRoute = true;
    final phrase = ModalRoute.of(context)?.settings.arguments;
    if (phrase is LuganiPhrase &&
        phrase.language == TargetLanguageService().currentLanguage &&
        _visibleSession.isCurrent &&
        _messageController.text.trim().isEmpty) {
      _messageController.text = phrase.text;
    }
  }

  void _saveDraft() {
    if (_visibleSession.isCurrent) {
      _drafts.write(_draftLanguage, _messageController.text);
    }
  }

  void _onSessionChanged() {
    if (_visibleSession.isCurrent) return;
    _sendingDisabled = false;
    _visibleSession = AuthService().captureSession();
    _historyBoundary();
    _checkAvailability();
  }

  void _historyBoundary({bool preserveDraft = false}) {
    unawaited(_speech.stop());
    _saved.clear();
    _messageKeys.clear();
    _nearLatest = true;
    _recoveryMessage = null;
    _loadHistory(preserveDraft: preserveDraft);
  }

  void _onConnectivityChanged() {
    final offline = ConnectivityService().isOffline;
    if (_offline == offline) return;
    _offline = offline;
    if (!offline) {
      _loadHistory(preserveDraft: true, preserveMessages: true);
      _checkAvailability();
    }
  }

  bool _sendingDisabled = false;
  PracticeAvailability? _availability;
  int _availabilityRequest = 0;

  Future<void> _checkAvailability() async {
    final request = ++_availabilityRequest;
    final session = AuthService().captureSession();
    setState(() {
      _availability = null;
      _sendingDisabled = false;
    });
    final value = await PracticeAvailability.check();
    if (mounted && request == _availabilityRequest && session.isDataCurrent) {
      setState(() => _availability = value);
    }
  }

  @override
  void dispose() {
    TargetLanguageService().removeListener(_historyBoundary);
    AuthService().removeListener(_onSessionChanged);
    DataTimeline().removeListener(_onDataTimelineChanged);
    ConnectivityService().removeListener(_onConnectivityChanged);
    unawaited(_speech.stop());
    _composerFocus.dispose();
    _messageController.dispose();
    _scrollController.dispose();
    super.dispose();
  }

  bool Function() _captureHistory() {
    final session = AuthService().captureSession();
    final languages = TargetLanguageService();
    final language = languages.currentLanguage;
    final languageRevision = languages.languageVersion;
    final revision = _historyRequestRevision;
    return () =>
        mounted &&
        session.isDataCurrent &&
        revision == _historyRequestRevision &&
        language == languages.currentLanguage &&
        languageRevision == languages.languageVersion;
  }

  Future<void> _loadHistory({
    bool preserveDraft = false,
    bool retryPendingSend = false,
    bool preserveMessages = false,
  }) async {
    if (!mounted) return;
    final requestRevision = ++_historyRequestRevision;
    if (!preserveDraft) {
      _draftLanguage = TargetLanguageService().currentLanguage;
      _messageController.text = _drafts.read(_draftLanguage) ?? '';
    }
    if (AuthService().token.isEmpty) {
      setState(() {
        _messages.clear();
        _isHistoryLoading = false;
        _isLoading = false;
      });
      return;
    }
    final session = AuthService().captureSession();
    final languages = TargetLanguageService();
    final targetLanguage = languages.currentLanguage;
    final languageRevision = languages.languageVersion;
    bool isCurrent() =>
        mounted &&
        session.isDataCurrent &&
        requestRevision == _historyRequestRevision &&
        languageRevision == languages.languageVersion &&
        targetLanguage == languages.currentLanguage;

    setState(() {
      _isHistoryLoading = !ConnectivityService().isOffline;
      _isLoading = false;
      if (!preserveMessages) _messages.clear();
    });

    if (ConnectivityService().isOffline) return;
    try {
      var recoveryPending = false;
      final history = await _apiService.getHistory(
        targetLanguage: targetLanguage,
        retryPendingSend: retryPendingSend,
        onRecoveryIssue: () {
          recoveryPending = true;
        },
      );

      if (isCurrent()) {
        setState(() {
          final corrections = {
            for (final message in _messages)
              if (message['_id'] != null && message['correction'] != null)
                message['_id']: message['correction'],
          };
          _messages
            ..clear()
            ..addAll(
              history.map(
                (item) =>
                    _fromHistory(item, corrections[item['_id']] as String?),
              ),
            );
          _isHistoryLoading = false;
          _recoveryMessage = recoveryPending
              ? 'A previous action is awaiting confirmation or needs recovery. Saved work is preserved; refresh to recover.'
              : null;
        });
        _scrollToBottom();
      }
    } catch (e) {
      if (isCurrent()) {
        setState(() {
          _isHistoryLoading = false;
          _recoveryMessage =
              'Could not confirm a previous action. Saved work is preserved; refresh to recover or update the client if required.';
        });
      }
    }
  }

  Map<String, dynamic> _fromHistory(Map item, [String? correction]) => {
    '_id': item['_id'],
    'text': item['message'] is String ? item['message'] : '',
    'isBot': item['role'] == 'assistant',
    'createdAt': item['createdAt'],
    if (correction != null) 'correction': correction,
  };

  void _updateScroll() {
    if (!_scrollController.hasClients) return;
    final latest = _scrollController.position.extentAfter < 80;
    if (latest != _nearLatest) setState(() => _nearLatest = latest);
  }

  void _scrollToBottom({bool force = false}) {
    if (!_nearLatest && !force) return;
    final current = _captureHistory();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!current() ||
          !_scrollController.hasClients ||
          (!_nearLatest && !force)) {
        return;
      }
      final position = _scrollController.position;
      if (!force || MediaQuery.disableAnimationsOf(context)) {
        position.jumpTo(position.maxScrollExtent);
      } else {
        position.animateTo(
          position.maxScrollExtent,
          duration: LuganiMotion.component,
          curve: LuganiMotion.curve,
        );
      }
    });
  }

  Future<void> _sendMessage() async {
    final submittedDraft = _messageController.text;
    final text = submittedDraft.trim();
    if (text.isEmpty ||
        _isLoading ||
        _isHistoryLoading ||
        AuthService().token.isEmpty ||
        _sendingDisabled ||
        _availability?.available != true ||
        text.length > 500 ||
        ConnectivityService().isOffline) {
      return;
    }
    final session = AuthService().captureSession();
    final isCurrent = _captureHistory();
    final targetLanguageCode = TargetLanguageService().currentLanguage;
    final languageRevision = TargetLanguageService().languageVersion;
    final historyRevision = _historyRequestRevision;

    unawaited(_speech.stop());
    setState(() => _isLoading = true);
    String? pendingId;
    try {
      final language = LanguageService().currentLanguage;
      final operationId = await _apiService.prepareMessage(
        message: text,
        language: language,
        targetLanguage: targetLanguageCode,
      );
      if (!isCurrent()) return;
      setState(() {
        _messages.removeWhere((item) => item['_id'] == 'pending:$operationId');
        _messages.add({
          '_id': 'pending:$operationId',
          'text': text,
          'isBot': false,
        });
      });
      pendingId = 'pending:$operationId';
      _scrollToBottom();

      final response = await _apiService.sendMessage(
        message: text,
        language: language,
        targetLanguage: targetLanguageCode,
        intentContext: languageRevision,
        operationId: operationId,
      );

      if (!isCurrent()) return;
      final assistant = response['assistantMessage'] as Map?;
      final reply = assistant?['message'] ?? response['reply'];
      if (reply is! String || reply.trim().isEmpty) {
        setState(
          () => _recoveryMessage = vocabText(
            'The reply could not be displayed. Refresh the conversation.',
            'Yanıt görüntülenemedi. Sohbeti yenile.',
          ),
        );
        return;
      }
      if (_messageController.text == submittedDraft) _messageController.clear();
      unawaited(SoundService().feedback(LuganiFeedback.confirm));
      setState(() {
        _recoveryMessage = null;
        _messages.removeWhere((message) => message['_id'] == pendingId);
        final user = response['userMessage'] as Map?;
        final original = user?['message'] as String? ?? text;
        final suggested = response['correction'];
        final correction =
            suggested is String &&
                suggested.trim().isNotEmpty &&
                suggested.trim().toLowerCase() != original.trim().toLowerCase()
            ? suggested.trim()
            : null;
        for (final entry in [
          {
            '_id': user?['_id'],
            'text': original,
            'isBot': false,
            'correction': correction,
            'createdAt': user?['createdAt'],
          },
          {
            '_id': assistant?['_id'],
            'text': reply,
            'isBot': true,
            'createdAt': assistant?['createdAt'],
          },
        ]) {
          final index = entry['_id'] == null
              ? -1
              : _messages.indexWhere(
                  (existing) => existing['_id'] == entry['_id'],
                );
          if (index == -1) {
            _messages.add(entry);
          } else {
            _messages[index] = entry;
          }
        }
      });
    } catch (e) {
      // A current-token 401 may explain the immediate logout, but may never
      // roll back another session/language's messages or a newer history load.
      final sameLanguage =
          targetLanguageCode == TargetLanguageService().currentLanguage &&
          languageRevision == TargetLanguageService().languageVersion;
      final ownInvalidation =
          e is ApiException &&
          e.sessionInvalidated &&
          _historyRequestRevision == historyRevision + 1;
      if (mounted &&
          sameLanguage &&
          canHandleApiError(session, e) &&
          (isCurrent() || ownInvalidation)) {
        if (isCurrent()) {
          if (pendingId != null &&
              e is ApiException &&
              (e.statusCode == 429 || e.code == 'FEATURE_DISABLED')) {
            setState(
              () => _messages.removeWhere(
                (message) => message['_id'] == pendingId,
              ),
            );
          }
        }
        if (e is ApiException && e.statusCode == 429 && isCurrent()) {
          setState(
            () => _recoveryMessage = LanguageService().getString(
              'practice_rate_limited',
            ),
          );
          return;
        }
        if (e is ApiException && e.code == 'FEATURE_DISABLED') {
          setState(() => _sendingDisabled = true);
          return;
        }
        if (session.isDataCurrent && _messages.isNotEmpty) {
          setState(
            () => _recoveryMessage =
                'Could not confirm this message. Saved action is preserved; refresh to recover before sending a different message.',
          );
        }
        if (ownInvalidation) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(
                vocabText(
                  'Your session has expired. Please sign in again.',
                  'Oturumun sona erdi. Lütfen yeniden giriş yap.',
                ),
              ),
            ),
          );
        }
      }
    } finally {
      if (isCurrent()) {
        setState(() {
          _isLoading = false;
        });
        _scrollToBottom();
      }
    }
  }

  Future<void> _clearChat() async {
    final lang = LanguageService();
    final isCurrent = _captureHistory();
    final targetLanguage = TargetLanguageService().currentLanguage;
    final languageRevision = TargetLanguageService().languageVersion;
    if (AuthService().token.isEmpty ||
        _isLoading ||
        _isHistoryLoading ||
        _offline) {
      return;
    }

    final confirm = await showDialog<bool>(
      context: context,
      builder: (context) {
        return AlertDialog(
          backgroundColor: AppTheme.surfaceColor,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(24),
          ),
          title: Text(
            vocabText('Clear conversation?', 'Sohbet silinsin mi?'),
            style: TextStyle(
              color: AppTheme.textPrimaryColor,
              fontWeight: FontWeight.w900,
            ),
          ),
          content: Text(
            vocabText(
              'Delete all saved messages in this learning language?',
              'Bu dildeki tüm kayıtlı mesajlar silinsin mi?',
            ),
            style: TextStyle(color: AppTheme.textSecondaryColor),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: Text(
                lang.getString('cancel'),
                style: TextStyle(color: AppTheme.textSecondary),
              ),
            ),
            FilledButton(
              style: FilledButton.styleFrom(
                backgroundColor: AppTheme.destructive,
                foregroundColor: Theme.of(context).colorScheme.onError,
              ),
              onPressed: () => Navigator.pop(context, true),
              child: Text(lang.getString('delete')),
            ),
          ],
        );
      },
    );

    if (confirm == true &&
        isCurrent() &&
        !_isLoading &&
        !_isHistoryLoading &&
        !_offline) {
      unawaited(_speech.stop());
      setState(() => _isHistoryLoading = true);
      try {
        await _apiService.clearHistory(
          targetLanguage: targetLanguage,
          intentContext: languageRevision,
        );
        if (!isCurrent()) return;
        final history = await _apiService.getHistory(
          targetLanguage: targetLanguage,
        );
        if (!isCurrent()) return;
        setState(() {
          _recoveryMessage = null;
          _messageKeys.clear();
          _messages
            ..clear()
            ..addAll(history.whereType<Map>().map(_fromHistory));
        });
      } catch (e) {
        if (isCurrent()) {
          setState(
            () => _recoveryMessage =
                'Could not confirm the clear. The original operation is saved; refresh to recover.',
          );
        }
      } finally {
        if (isCurrent()) {
          setState(() => _isHistoryLoading = false);
        }
      }
    }
  }

  String get _target => TargetLanguageService().currentLanguage;
  String get _learningLanguage =>
      TargetLanguageService().getLanguageName(_target);
  Listenable get _scope => Listenable.merge([
    AuthService(),
    DataTimeline(),
    TargetLanguageService(),
  ]);
  String get _historyTitle =>
      vocabText('Conversation history', 'Sohbet geçmişi');
  String get _learningTitle => vocabText('Learning notes', 'Öğrenme notları');
  String get _wordToolsTitle => vocabText('Word tools', 'Kelime araçları');

  bool Function() _captureScope() {
    final session = AuthService().captureSession();
    final revision = TargetLanguageService().languageVersion;
    return () =>
        mounted &&
        session.isDataCurrent &&
        revision == TargetLanguageService().languageVersion;
  }

  void _prepare(String value) {
    if (value.length > 500) return;
    _messageController.value = TextEditingValue(
      text: value,
      selection: TextSelection.collapsed(offset: value.length),
    );
    _composerFocus.requestFocus();
    unawaited(SoundService().feedback(LuganiFeedback.select));
  }

  void _speak(String text) {
    final current = _captureScope();
    unawaited(
      _speech.speak(text, TargetLanguage.ttsLocale(_target), () {
        if (current()) showVocabularyAudioError(context);
      }),
    );
  }

  Future<void> _saveWord(String text) async {
    final current = _captureScope();
    _composerFocus.unfocus();
    final selection = text.characters.take(100).join();
    final target = _target;
    ({String word, String translation, bool pending})? added;
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      isDismissible: false,
      enableDrag: false,
      builder: (_) => VocabularyEditor(
        phrase: (
          text: selection,
          translation: '',
          locale: TargetLanguage.ttsLocale(target),
          language: target,
        ),
        isCurrent: current,
        scope: _scope,
        onSave: (word, translation, example, note) async {
          final service = FlashcardService();
          if (service.allCards.any((item) => item.targetWord == word)) {
            throw StateError('Word already saved');
          }
          await service.createFlashcard(
            word,
            translation,
            exampleSentence: example,
            note: note,
          );
          if (!current()) return;
          final card = service.allCards
              .where(
                (item) =>
                    item.targetWord == word &&
                    item.turkishTranslation == translation,
              )
              .firstOrNull;
          if (card == null) throw StateError('Word save was not confirmed');
          added = (
            word: word,
            translation: translation,
            pending:
                AuthService().localStorageNamespace != 'local_guest' &&
                card.id.startsWith('local_'),
          );
        },
      ),
    );
    if (!mounted || !current() || saved != true || added == null) return;
    final word = added!;
    setState(() {
      _saved.removeWhere((item) => item.word == word.word);
      _saved.add(word);
    });
    unawaited(SoundService().feedback(LuganiFeedback.confirm));
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(
          LanguageService().getString(
            word.pending
                ? 'flashcards_sync_pending'
                : 'flashcard_added_success',
          ),
        ),
      ),
    );
  }

  Future<void> _wordTools([String text = '']) async {
    final current = _captureScope();
    _composerFocus.unfocus();
    final result = await showModalBottomSheet<(String, String)>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _TutorWordsSheet(
        initial: text,
        scope: _scope,
        current: current,
        speak: _speak,
      ),
    );
    unawaited(_speech.stop());
    if (!current() || result == null) return;
    final (action, phrase) = result;
    if (action == 'save') {
      await _saveWord(phrase);
    } else {
      final question = action == 'translate'
          ? vocabText('Translate this phrase', 'Bu ifadeyi çevir')
          : vocabText(
              'Explain this phrase in context',
              'Bu ifadeyi bağlamıyla açıkla',
            );
      _prepare('$question “$phrase”');
    }
  }

  void _jumpTo(int index) {
    final item = _messageKeys[index]?.currentContext;
    if (item == null) return;
    Scrollable.ensureVisible(
      item,
      alignment: .16,
      duration: LuganiMotion.duration(context, LuganiMotion.component),
    );
  }

  Future<void> _openPanel({required bool learning}) async {
    final current = _captureScope();
    _composerFocus.unfocus();
    var query = '';
    final history = List<Map<String, dynamic>>.of(_messages);
    final words = List.of(_saved);
    final result = await showModalBottomSheet<Object>(
      context: context,
      useSafeArea: true,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (sheet) => StatefulBuilder(
        builder: (sheet, setPanel) => ListenableBuilder(
          listenable: _scope,
          builder: (context, _) => SafeArea(
            child: ConstrainedBox(
              constraints: BoxConstraints(
                maxHeight: MediaQuery.sizeOf(context).height * .68,
              ),
              child: ListView(
                shrinkWrap: true,
                padding: EdgeInsets.fromLTRB(
                  18,
                  0,
                  18,
                  20 + MediaQuery.viewInsetsOf(context).bottom,
                ),
                children: [
                  if (current()) ...[
                    Text(
                      learning ? _learningTitle : _historyTitle,
                      style: AppTheme.editorial(23),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      learning
                          ? vocabText('From this visit', 'Bu oturumdan')
                          : _learningLanguage,
                    ),
                    const SizedBox(height: 12),
                    if (!learning) ...[
                      TextField(
                        onChanged: (value) =>
                            setPanel(() => query = value.trim().toLowerCase()),
                        decoration: InputDecoration(
                          labelText: vocabText('Find a message', 'Mesaj bul'),
                        ),
                      ),
                      const SizedBox(height: 8),
                    ],
                    for (var index = 0; index < history.length; index++)
                      if (learning
                          ? history[index]['correction'] is String
                          : history[index]['isBot'] == false &&
                                !(history[index]['_id'] as String? ?? '')
                                    .startsWith('pending:') &&
                                (history[index]['text'] as String)
                                    .toLowerCase()
                                    .contains(query))
                        ListTile(
                          contentPadding: EdgeInsets.zero,
                          title: VocabularyText(
                            (learning
                                    ? history[index]['correction']
                                    : history[index]['text'])
                                as String,
                          ),
                          subtitle: _dateLabel(
                            context,
                            history[index]['createdAt'],
                          ),
                          onTap: () => Navigator.pop(sheet, index),
                        ),
                    if (learning &&
                        words.isEmpty &&
                        !history.any(
                          (message) => message['correction'] is String,
                        ))
                      Text(
                        vocabText(
                          'Corrections and words you save will appear here.',
                          'Düzeltmeler ve kaydettiğin kelimeler burada görünecek.',
                        ),
                      ),
                    if (learning && words.isNotEmpty) ...[
                      Text(
                        vocabText('Vocabulary', 'Kelimeler'),
                        style: AppTheme.editorial(18),
                      ),
                      for (final word in words)
                        ListTile(
                          contentPadding: EdgeInsets.zero,
                          title: VocabularyText(word.word),
                          subtitle: VocabularyText(
                            word.pending
                                ? '${word.translation}\n${LanguageService().getString('flashcards_sync_pending')}'
                                : word.translation,
                          ),
                          trailing: IconButton(
                            tooltip: vocabText('Listen', 'Dinle'),
                            onPressed: () => _speak(word.word),
                            icon: const LuganiIcon('speaker-high'),
                          ),
                        ),
                    ],
                    if (!learning &&
                        !history.any(
                          (message) =>
                              message['isBot'] == false &&
                              (message['text'] as String)
                                  .toLowerCase()
                                  .contains(query),
                        ))
                      Padding(
                        padding: const EdgeInsets.symmetric(vertical: 12),
                        child: Text(
                          query.isEmpty
                              ? vocabText(
                                  'Your messages will appear here.',
                                  'Mesajların burada görünecek.',
                                )
                              : vocabText(
                                  'No matching messages.',
                                  'Eşleşen mesaj yok.',
                                ),
                        ),
                      ),
                    if (!learning)
                      Wrap(
                        spacing: 8,
                        runSpacing: 7,
                        children: [
                          if (history.isNotEmpty)
                            OutlinedButton(
                              onPressed:
                                  _offline || _isLoading || _isHistoryLoading
                                  ? null
                                  : () => Navigator.pop(sheet, 'clear'),
                              child: Text(
                                vocabText('Clear history', 'Geçmişi sil'),
                              ),
                            ),
                          OutlinedButton(
                            onPressed: () => Navigator.pop(sheet, 'profile'),
                            child: Text(LanguageService().getString('profile')),
                          ),
                        ],
                      ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
    unawaited(_speech.stop());
    if (!mounted || !current()) return;
    if (result is int) _jumpTo(result);
    if (result == 'clear') await _clearChat();
    if (result == 'profile' && mounted) {
      await Navigator.pushNamed(context, AppRoutes.profile);
    }
  }

  Widget? _dateLabel(BuildContext context, dynamic raw) {
    final date = raw is String ? DateTime.tryParse(raw)?.toLocal() : null;
    return date == null
        ? null
        : Text(MaterialLocalizations.of(context).formatShortDate(date));
  }

  Widget _welcome() {
    final prompts = [
      (
        'chat-circle-dots',
        vocabText('Casual conversation', 'Günlük sohbet'),
        vocabText(
          'Let’s have a casual conversation in $_learningLanguage.',
          '$_learningLanguage dilinde günlük bir sohbet yapalım.',
        ),
      ),
      (
        'pencil-line',
        vocabText('Check my grammar', 'Dil bilgimi kontrol et'),
        vocabText(
          'Help me practice grammar in $_learningLanguage. Ask me to write a sentence first.',
          '$_learningLanguage dil bilgisi pratiği yapalım. Önce bir cümle yazmamı iste.',
        ),
      ),
      (
        'flame',
        vocabText('Order a coffee', 'Kahve sipariş et'),
        vocabText(
          'Let’s roleplay ordering a coffee in $_learningLanguage. You can play the barista.',
          '$_learningLanguage dilinde kahve siparişi verelim. Barista rolünü üstlen.',
        ),
      ),
      (
        'user',
        vocabText('Practice an interview', 'İş görüşmesi yap'),
        vocabText(
          'Let’s practice a job interview in $_learningLanguage. Ask me one question at a time.',
          '$_learningLanguage dilinde iş görüşmesi pratiği yapalım. Her seferinde bir soru sor.',
        ),
      ),
    ];
    return LuganiEntrance(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 65,
            height: 65,
            decoration: BoxDecoration(
              color: AppTheme.primaryLight,
              borderRadius: BorderRadius.circular(LuganiTokens.panelRadius),
            ),
            alignment: Alignment.center,
            child: const TutorMark(size: 42),
          ),
          const SizedBox(height: 12),
          Text(
            vocabText(
              'Let’s practice $_learningLanguage.',
              '$_learningLanguage pratiği yapalım.',
            ),
            textAlign: TextAlign.center,
            style: AppTheme.editorial(25),
          ),
          const SizedBox(height: 8),
          Text(
            vocabText(
              'Start a conversation or ask for help with something you’d like to say.',
              'Sohbet başlat veya söylemek istediğin bir şey için yardım iste.',
            ),
            textAlign: TextAlign.center,
            style: TextStyle(color: AppTheme.textSecondary),
          ),
          const SizedBox(height: 12),
          Wrap(
            spacing: 6,
            runSpacing: 5,
            alignment: WrapAlignment.center,
            children: [
              for (final (icon, title, prompt) in prompts)
                OutlinedButton.icon(
                  onPressed: () => _prepare(prompt),
                  icon: LuganiIcon(icon, size: 16, color: AppTheme.action),
                  label: Text(title),
                ),
            ],
          ),
          TextButton.icon(
            onPressed: () =>
                Navigator.pushNamed(context, AppRoutes.pronunciationPractice),
            icon: const LuganiIcon('microphone', size: 16),
            label: Text(
              vocabText('Open Speaking Studio', 'Konuşma stüdyosunu aç'),
            ),
          ),
        ],
      ),
    );
  }

  Widget _message(Map<String, dynamic> data, int index) {
    final assistant = data['isBot'] == true;
    final text = data['text'] as String;
    final id = data['_id'] as String?;
    final correction = data['correction'] as String?;
    final lang = LanguageService();
    final content = Column(
      crossAxisAlignment: assistant
          ? CrossAxisAlignment.start
          : CrossAxisAlignment.end,
      children: [
        if (assistant)
          TutorText(text, fromTutor: true, onWordTools: _wordTools)
        else
          Container(
            constraints: const BoxConstraints(maxWidth: 480),
            padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 10),
            decoration: BoxDecoration(
              color: LuganiTokens.of(context).sidebar,
              border: Border.all(color: AppTheme.divider),
              borderRadius: const BorderRadiusDirectional.only(
                topStart: Radius.circular(16),
                topEnd: Radius.circular(16),
                bottomStart: Radius.circular(16),
                bottomEnd: Radius.circular(5),
              ),
            ),
            child: TutorText(text, fromTutor: false, onWordTools: _wordTools),
          ),
        if (id?.startsWith('pending:') ?? false)
          Text(
            lang.getString('ai_pending_message'),
            style: TextStyle(fontSize: 12, color: AppTheme.warning),
          ),
        if (correction != null)
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: TutorCorrection(
              original: text,
              suggestion: correction,
              onListen: () => _speak(correction),
              onExplain: correction.length > 430
                  ? null
                  : () => _prepare(
                      vocabText(
                        'Explain this correction: “$correction”',
                        'Bu düzeltmeyi açıkla: “$correction”',
                      ),
                    ),
            ),
          ),
        Wrap(
          spacing: 2,
          children: [
            TextButton.icon(
              onPressed: _wordTools,
              icon: const LuganiIcon('bookmark-simple', size: 15),
              label: Text(_wordToolsTitle),
            ),
            if (assistant)
              IconButton(
                tooltip: lang.getString('listen'),
                icon: const LuganiIcon('speaker-high', size: 18),
                onPressed: () => _speak(text),
              )
            else if (text.length < 435)
              TextButton(
                onPressed: () => _prepare(
                  vocabText(
                    'Could you correct this sentence? “$text”',
                    'Bu cümleyi düzeltebilir misin? “$text”',
                  ),
                ),
                child: Text(vocabText('Ask for correction', 'Düzeltme iste')),
              ),
            if (assistant && id != null)
              TextButton(
                onPressed: () => openContentReport(context, 'chat', id),
                child: Text(lang.getString('report_content')),
              ),
          ],
        ),
      ],
    );
    return Padding(
      key: _messageKeys.putIfAbsent(index, GlobalKey.new),
      padding: const EdgeInsets.only(bottom: 13),
      child: assistant
          ? Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Padding(
                  padding: EdgeInsets.only(top: 2),
                  child: TutorMark(size: 23),
                ),
                const SizedBox(width: 9),
                Expanded(child: content),
              ],
            )
          : Align(alignment: AlignmentDirectional.centerEnd, child: content),
    );
  }

  Widget _transcript() {
    if (_isHistoryLoading && _messages.isEmpty) {
      return const Center(child: CircularProgressIndicator());
    }
    if (_messages.isEmpty && !_isLoading) {
      return Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
          child: _welcome(),
        ),
      );
    }
    return Stack(
      children: [
        SingleChildScrollView(
          controller: _scrollController,
          keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 15),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              for (var index = 0; index < _messages.length; index++)
                _message(_messages[index], index),
              if (_isLoading)
                Semantics(
                  liveRegion: true,
                  child: LuganiEntrance(
                    child: Row(
                      children: [
                        const TutorMark(size: 23),
                        const SizedBox(width: 10),
                        Text(
                          vocabText('Lugani is thinking…', 'Lugani düşünüyor…'),
                          style: TextStyle(color: AppTheme.textSecondary),
                        ),
                      ],
                    ),
                  ),
                ),
            ],
          ),
        ),
        if (!_nearLatest)
          PositionedDirectional(
            bottom: 5,
            end: 12,
            child: FilledButton.tonalIcon(
              onPressed: () => _scrollToBottom(force: true),
              icon: const LuganiIcon('caret-down', size: 16),
              label: Text(vocabText('Jump to latest', 'En yeni mesaja git')),
            ),
          ),
      ],
    );
  }

  Widget _composer(LanguageService lang) {
    final unavailable =
        _sendingDisabled ||
        _availability?.available != true ||
        _offline ||
        AuthService().token.isEmpty;
    return Padding(
      padding: const EdgeInsets.fromLTRB(14, 3, 14, 6),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (_recoveryMessage != null)
            Semantics(
              liveRegion: true,
              child: Wrap(
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  Text(
                    _recoveryMessage!,
                    style: TextStyle(color: AppTheme.warning),
                  ),
                  if (!_offline)
                    TextButton(
                      onPressed: _isLoading || _isHistoryLoading
                          ? null
                          : () => _loadHistory(
                              preserveDraft: true,
                              preserveMessages: true,
                              retryPendingSend: true,
                            ),
                      child: Text(lang.getString('ai_retry_action')),
                    ),
                ],
              ),
            )
          else if (unavailable)
            Semantics(
              liveRegion: true,
              child: Wrap(
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  Text(
                    lang.getString(
                      _offline
                          ? 'offline_coach_desc'
                          : _availability == null
                          ? 'loading'
                          : 'chat_sending_disabled',
                    ),
                    style: TextStyle(color: AppTheme.warning),
                  ),
                  if (!_offline &&
                      (_availability?.available == false || _sendingDisabled))
                    TextButton(
                      onPressed: _checkAvailability,
                      child: Text(lang.getString('retry')),
                    ),
                ],
              ),
            ),
          VocabularyPanel(
            padding: const EdgeInsetsDirectional.fromSTEB(10, 3, 4, 3),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                Expanded(
                  child: TextField(
                    controller: _messageController,
                    focusNode: _composerFocus,
                    minLines: 1,
                    maxLines: 5,
                    maxLength: 500,
                    textInputAction: TextInputAction.newline,
                    decoration: InputDecoration(
                      labelText: vocabText(
                        'Message Lugani',
                        'Lugani’ye mesaj yaz',
                      ),
                      counterText: '',
                      filled: false,
                      border: InputBorder.none,
                      enabledBorder: InputBorder.none,
                      focusedBorder: InputBorder.none,
                    ),
                  ),
                ),
                ValueListenableBuilder(
                  valueListenable: _messageController,
                  builder: (context, value, _) => IconButton.filled(
                    tooltip: lang.getString('send_message'),
                    style: IconButton.styleFrom(
                      backgroundColor: AppTheme.actionFill,
                      foregroundColor: AppTheme.ink,
                      disabledBackgroundColor: LuganiTokens.of(context).track,
                      disabledForegroundColor: AppTheme.textSecondary,
                    ),
                    onPressed:
                        unavailable ||
                            _isLoading ||
                            _isHistoryLoading ||
                            value.text.trim().isEmpty ||
                            value.text.length > 500
                        ? null
                        : _sendMessage,
                    icon: const LuganiIcon(
                      'arrow-right',
                      directional: true,
                      size: 20,
                    ),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 4),
          Text(
            "${lang.getString('ai_practice_privacy')} ${lang.getString('ai_history_privacy')}",
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 11, color: AppTheme.textSecondary),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Listenable.merge([
      LanguageService(),
      ThemeService(),
      ConnectivityService(),
    ]),
    builder: (context, _) {
      final lang = LanguageService();
      final keyboard = MediaQuery.viewInsetsOf(context).bottom > 0;
      return Scaffold(
        appBar: AppBar(
          title: Row(
            children: [
              const TutorMark(size: 27),
              const SizedBox(width: 8),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      vocabText('Lugani tutor', 'Lugani eğitmeni'),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTheme.editorial(20),
                    ),
                    Text(
                      _learningLanguage,
                      style: TextStyle(
                        fontSize: 12,
                        color: AppTheme.textSecondary,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          actions: [
            IconButton(
              tooltip: _historyTitle,
              icon: const LuganiIcon('chat-circle-dots'),
              onPressed: () => _openPanel(learning: false),
            ),
            IconButton(
              tooltip: _learningTitle,
              icon: const LuganiIcon('bookmark-simple'),
              onPressed: () => _openPanel(learning: true),
            ),
            const SizedBox(width: 3),
          ],
        ),
        body: SafeArea(
          top: false,
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 710),
              child: Column(
                children: [
                  Expanded(child: _transcript()),
                  _composer(lang),
                ],
              ),
            ),
          ),
        ),
        bottomNavigationBar: keyboard
            ? null
            : const BottomNavBar(currentIndex: 3),
      );
    },
  );
}

class _TutorWordsSheet extends StatefulWidget {
  const _TutorWordsSheet({
    required this.initial,
    required this.scope,
    required this.current,
    required this.speak,
  });
  final String initial;
  final Listenable scope;
  final bool Function() current;
  final ValueChanged<String> speak;

  @override
  State<_TutorWordsSheet> createState() => _TutorWordsSheetState();
}

class _TutorWordsSheetState extends State<_TutorWordsSheet> {
  late final _controller = TextEditingController(
    text: widget.initial.characters.take(100).join(),
  );
  bool _copied = false;
  bool _copyFailed = false;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: widget.scope,
    builder: (context, _) => SafeArea(
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(
          18,
          0,
          18,
          18 + MediaQuery.viewInsetsOf(context).bottom,
        ),
        child: widget.current()
            ? Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    vocabText('Word tools', 'Kelime araçları'),
                    style: AppTheme.editorial(23),
                  ),
                  const SizedBox(height: 7),
                  Text(
                    vocabText(
                      'Select a short phrase in a message, or enter it below.',
                      'Sohbetten kısa bir ifade seç veya aşağıya yaz.',
                    ),
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: _controller,
                    maxLength: 100,
                    maxLines: 3,
                    minLines: 1,
                    decoration: InputDecoration(
                      labelText: vocabText(
                        'Word or phrase',
                        'Kelime veya ifade',
                      ),
                    ),
                  ),
                  ValueListenableBuilder(
                    valueListenable: _controller,
                    builder: (context, value, _) {
                      final phrase = value.text.trim();
                      final valid = phrase.isNotEmpty && phrase.length <= 100;
                      return Wrap(
                        spacing: 6,
                        runSpacing: 6,
                        children: [
                          OutlinedButton(
                            onPressed: valid
                                ? () async {
                                    try {
                                      await Clipboard.setData(
                                        ClipboardData(text: phrase),
                                      );
                                      if (mounted && widget.current()) {
                                        setState(() {
                                          _copied = true;
                                          _copyFailed = false;
                                        });
                                      }
                                    } catch (_) {
                                      if (mounted && widget.current()) {
                                        setState(() {
                                          _copied = false;
                                          _copyFailed = true;
                                        });
                                      }
                                    }
                                  }
                                : null,
                            child: Text(
                              _copyFailed
                                  ? vocabText('Could not copy', 'Kopyalanamadı')
                                  : _copied
                                  ? vocabText('Copied', 'Kopyalandı')
                                  : vocabText('Copy', 'Kopyala'),
                            ),
                          ),
                          OutlinedButton(
                            onPressed: valid
                                ? () => widget.speak(phrase)
                                : null,
                            child: Text(vocabText('Listen', 'Dinle')),
                          ),
                          OutlinedButton(
                            onPressed: valid
                                ? () => Navigator.pop(context, (
                                    'explain',
                                    phrase,
                                  ))
                                : null,
                            child: Text(
                              vocabText('Ask for meaning', 'Anlamını sor'),
                            ),
                          ),
                          OutlinedButton(
                            onPressed: valid
                                ? () => Navigator.pop(context, (
                                    'translate',
                                    phrase,
                                  ))
                                : null,
                            child: Text(
                              vocabText(
                                'Ask for translation',
                                'Çevirisini sor',
                              ),
                            ),
                          ),
                          FilledButton(
                            onPressed: valid
                                ? () => Navigator.pop(context, ('save', phrase))
                                : null,
                            child: Text(
                              vocabText('Add to vocabulary', 'Kelimelere ekle'),
                            ),
                          ),
                        ],
                      );
                    },
                  ),
                ],
              )
            : const SizedBox.shrink(),
      ),
    ),
  );
}
