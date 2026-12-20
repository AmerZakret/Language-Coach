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
    _loadHistory(preserveDraft: true);
  }

  @override
  void initState() {
    super.initState();
    TargetLanguageService().addListener(_loadHistory);
    _visibleSession = AuthService().captureSession();
    AuthService().addListener(_onSessionChanged);
    DataTimeline().addListener(_onDataTimelineChanged);
    ConnectivityService().addListener(_onConnectivityChanged);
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
    if (phrase is LuganiPhrase && phrase.language == TargetLanguageService().currentLanguage &&
        _visibleSession.isCurrent && _messageController.text.trim().isEmpty) {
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
    _loadHistory();
    _checkAvailability();
  }

  void _onConnectivityChanged() {
    if (!ConnectivityService().isOffline) {
      _loadHistory(preserveDraft: true);
      _checkAvailability();
    }
  }

  bool _sendingDisabled = false;
  PracticeAvailability? _availability;
  int _availabilityRequest = 0;

  Future<void> _checkAvailability() async {
    final request = ++_availabilityRequest;
    final session = AuthService().captureSession();
    setState(() { _availability = null; _sendingDisabled = false; });
    final value = await PracticeAvailability.check();
    if (mounted && request == _availabilityRequest && session.isDataCurrent) {
      setState(() => _availability = value);
    }
  }

  @override
  void dispose() {
    TargetLanguageService().removeListener(_loadHistory);
    AuthService().removeListener(_onSessionChanged);
    DataTimeline().removeListener(_onDataTimelineChanged);
    ConnectivityService().removeListener(_onConnectivityChanged);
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
    return () => mounted && session.isDataCurrent && revision == _historyRequestRevision &&
        language == languages.currentLanguage && languageRevision == languages.languageVersion;
  }

  Future<void> _loadHistory({bool preserveDraft = false, bool retryPendingSend = false}) async {
    if (!mounted) return;
    final requestRevision = ++_historyRequestRevision;
    if (!preserveDraft) {
      _draftLanguage = TargetLanguageService().currentLanguage;
      _messageController.text = _drafts.read(_draftLanguage) ?? '';
    }
    if (AuthService().token.isEmpty) {
      setState(() { _messages.clear(); _isHistoryLoading = false; _isLoading = false; });
      return;
    }
    final session = AuthService().captureSession();
    final languages = TargetLanguageService();
    final targetLanguage = languages.currentLanguage;
    final languageRevision = languages.languageVersion;
    bool isCurrent() =>
        mounted && session.isDataCurrent &&
        requestRevision == _historyRequestRevision &&
        languageRevision == languages.languageVersion &&
        targetLanguage == languages.currentLanguage;

    setState(() {
      _isHistoryLoading = true;
      _isLoading = false;
      _messages.clear();
    });

    try {
      var recoveryPending = false;
      final history = await _apiService.getHistory(
        targetLanguage: targetLanguage,
        retryPendingSend: retryPendingSend,
        onRecoveryIssue: () { recoveryPending = true; },
      );

      if (isCurrent()) {
        setState(() {
          for (var msg in history) {
            _messages.add({
              '_id': msg['_id'],
              'text': msg['message'] ?? '',
              'isBot': msg['role'] == 'assistant',
            });
          }
          _isHistoryLoading = false;
          _recoveryMessage = recoveryPending ? 'A previous action is awaiting confirmation or needs recovery. Saved work is preserved; refresh to recover.' : null;
        });
        _scrollToBottom();
      }
    } catch (e) {
      if (isCurrent()) {
        setState(() {
          _isHistoryLoading = false;
          _recoveryMessage = 'Could not confirm a previous action. Saved work is preserved; refresh to recover or update the client if required.';
        });
      }
    }
  }

  void _scrollToBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scrollController.hasClients) {
        _scrollController.animateTo(
          _scrollController.position.maxScrollExtent,
          duration: const Duration(milliseconds: 300),
          curve: Curves.easeOut,
        );
      }
    });
  }

  Future<void> _sendMessage() async {
    final text = _messageController.text.trim();
    if (text.isEmpty || _isLoading || _isHistoryLoading || AuthService().token.isEmpty ||
        _sendingDisabled || _availability?.available != true || text.length > 500 || ConnectivityService().isOffline) {
      return;
    }
    final session = AuthService().captureSession();
    final isCurrent = _captureHistory();
    final targetLanguageCode = TargetLanguageService().currentLanguage;
    final languageRevision = TargetLanguageService().languageVersion;
    final historyRevision = _historyRequestRevision;

    setState(() => _isLoading = true);
    String? pendingId;
    try {
      final language = LanguageService().currentLanguage;
      final operationId = await _apiService.prepareMessage(
          message: text, language: language, targetLanguage: targetLanguageCode);
      if (!isCurrent()) return;
      setState(() {
        _messages.removeWhere((item) => item['_id'] == 'pending:$operationId');
        _messages.add({'_id': 'pending:$operationId', 'text': text, 'isBot': false});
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
      _messageController.clear();
      setState(() {
        _messages.removeWhere((message) => message['_id'] == pendingId);
        final user = response['userMessage'] as Map?;
        final assistant = response['assistantMessage'] as Map?;
        for (final entry in [
          {'_id': user?['_id'], 'text': user?['message'] ?? text, 'isBot': false},
          {'_id': assistant?['_id'], 'text': assistant?['message'] ?? response['reply'] ?? 'No reply received.',
            'isBot': true, 'correction': response['correction']},
        ]) {
          final index = entry['_id'] == null ? -1 : _messages.indexWhere((existing) => existing['_id'] == entry['_id']);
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
      final sameLanguage = targetLanguageCode == TargetLanguageService().currentLanguage &&
          languageRevision == TargetLanguageService().languageVersion;
      final ownInvalidation = e is ApiException && e.sessionInvalidated &&
          _historyRequestRevision == historyRevision + 1;
      if (mounted && sameLanguage && canHandleApiError(session, e) && (isCurrent() || ownInvalidation)) {
        if (isCurrent()) {
          if (pendingId != null && e is ApiException && (e.statusCode == 429 || e.code == 'FEATURE_DISABLED')) {
            setState(() => _messages.removeWhere((message) => message['_id'] == pendingId));
          }
          _messageController.text = text;
        }
        if (e is ApiException && e.statusCode == 429 && isCurrent()) {
          setState(() => _recoveryMessage = LanguageService().getString('practice_rate_limited'));
          return;
        }
        if (e is ApiException && e.code == 'FEATURE_DISABLED') {
          setState(() => _sendingDisabled = true);
          _messageController.text = text;
          return;
        }
        if (session.isDataCurrent && _messages.isNotEmpty) {
          setState(() => _recoveryMessage = 'Could not confirm this message. Saved action is preserved; refresh to recover before sending a different message.');
          _messageController.text = text;
        }
        final errorMsg = e.toString().replaceAll('Exception: ', '');
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(errorMsg),
            backgroundColor: Colors.redAccent,
            behavior: SnackBarBehavior.floating,
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
          ),
        );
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
    if (AuthService().token.isEmpty || _isLoading || _isHistoryLoading) return;

    final confirm = await showDialog<bool>(
      context: context,
      builder: (context) {
        return AlertDialog(
          backgroundColor: AppTheme.surfaceColor,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
          title: Text(
            lang.getString('delete_post_title'),
            style: TextStyle(color: AppTheme.textPrimaryColor, fontWeight: FontWeight.w900),
          ),
          content: Text(
            lang.getString('delete_post_warning'),
            style: TextStyle(color: AppTheme.textSecondaryColor),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: Text(lang.getString('cancel'), style: const TextStyle(color: Colors.grey)),
            ),
            FilledButton(
              style: FilledButton.styleFrom(backgroundColor: AppTheme.destructive, foregroundColor: Colors.white),
              onPressed: () => Navigator.pop(context, true),
              child: Text(lang.getString('delete')),
            ),
          ],
        );
      },
    );

    if (confirm == true && isCurrent()) {
      setState(() => _isLoading = true);
      try {
        await _apiService.clearHistory(
          targetLanguage: targetLanguage,
          intentContext: languageRevision,
        );
        if (!isCurrent()) return;
        final history = await _apiService.getHistory(targetLanguage: targetLanguage);
        if (!isCurrent()) return;
        setState(() {
          _messages.clear();
          for (final msg in history) {
            _messages.add({'_id': msg['_id'], 'text': msg['message'] ?? '', 'isBot': msg['role'] == 'assistant'});
          }
        });
      } catch (e) {
        if (isCurrent()) {
          setState(() => _recoveryMessage = 'Could not confirm the clear. The original operation is saved; refresh to recover.');
        }
      } finally {
        if (isCurrent()) {
          setState(() => _isLoading = false);
        }
      }
    }
  }

  List<String> _getStarterPrompts(LanguageService lang, TargetLanguageService targetLang) {
    final targetLangName = targetLang.getLanguageName(targetLang.currentLanguage);
    if (lang.currentLanguage == 'tr') {
      return [
        'Alışveriş kalıpları pratiği yapmama yardım et',
        'Bir restoranda yemek siparişi verme pratiği yapalım',
        'Kendimi resmi olarak nasıl tanıtırım?',
        '$targetLangName dilindeki geçmiş zaman kurallarını açıkla',
      ];
    } else {
      return [
        'Help me practice shopping phrases',
        "Let's practice ordering food at a restaurant",
        'How do I introduce myself formally?',
        'Explain past tense rules in $targetLangName',
      ];
    }
  }

  Widget _buildOfflineScreen(LanguageService lang) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32.0),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          crossAxisAlignment: CrossAxisAlignment.center,
          children: [
            Container(
              padding: const EdgeInsets.all(24),
              decoration: BoxDecoration(
                color: Colors.orange.withValues(alpha: 0.1),
                shape: BoxShape.circle,
              ),
              child: const Icon(
                Icons.wifi_off_rounded,
                size: 64,
                color: Colors.orangeAccent,
              ),
            ),
            const SizedBox(height: 24),
            Text(
              lang.getString('offline_mode'),
              style: TextStyle(
                fontSize: 20,
                fontWeight: FontWeight.w900,
                color: AppTheme.textPrimaryColor,
              ),
            ),
            const SizedBox(height: 12),
            Text(
              lang.getString('offline_coach_desc'),
              textAlign: TextAlign.center,
              style: TextStyle(
                fontSize: 14,
                height: 1.5,
                color: AppTheme.textSecondaryColor,
              ),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: Listenable.merge([
        LanguageService(),
        TargetLanguageService(),
        ThemeService(),
        ConnectivityService()
      ]),
      builder: (context, child) {
        final lang = LanguageService();
        final targetLang = TargetLanguageService();
        final isOffline = ConnectivityService().isOffline;

        return Scaffold(
          appBar: AppBar(
            title: Column(
              children: [
                Text(lang.getString('ai_chat'), style: const TextStyle(fontWeight: FontWeight.w900)),
                const SizedBox(height: 2),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                  decoration: BoxDecoration(
                    color: AppTheme.primaryLight,
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: Text(
                    '${lang.getString('practicing')}: ${targetLang.getLanguageName(targetLang.currentLanguage)}',
                    style: TextStyle(fontSize: 11, color: AppTheme.action, fontWeight: FontWeight.w800),
                  ),
                ),
              ],
            ),
            centerTitle: true,
            actions: [
              IconButton(
                tooltip: lang.getString('delete'),
                icon: Icon(Icons.delete_sweep_rounded, color: AppTheme.error),
                onPressed: (isOffline || _messages.isEmpty) ? null : _clearChat,
              ),
              IconButton(
                tooltip: lang.getString('profile'),
                icon: const Icon(Icons.person_outline),
                onPressed: () => Navigator.pushNamed(context, AppRoutes.profile),
              ),
            ],
          ),
          bottomSheet: _recoveryMessage == null ? null : MaterialBanner(
        content: Text(_recoveryMessage!), actions: [
          TextButton(onPressed: () => _loadHistory(preserveDraft: true, retryPendingSend: true), child: Text(lang.getString('ai_retry_action'))),
        ],
      ),
      body: SafeArea(
            child: isOffline && _messages.isEmpty
                ? _buildOfflineScreen(lang)
                : Column(
                    children: [
                      if (_sendingDisabled || _availability?.available != true || isOffline)
                        Padding(
                          padding: const EdgeInsets.fromLTRB(18, 10, 18, 4),
                          child: Semantics(liveRegion: true, child: Text(
                            lang.getString(isOffline ? 'offline_coach_desc' : _availability == null ? 'loading' : 'chat_sending_disabled'),
                            style: TextStyle(color: AppTheme.warning),
                          )),
                        ),
                      if (!isOffline && (_availability?.available == false || _sendingDisabled))
                        TextButton(onPressed: _checkAvailability, child: Text(lang.getString('retry'))),
                      Padding(padding: const EdgeInsets.symmetric(horizontal: 18),
                        child: Text('${lang.getString('ai_practice_privacy')} ${lang.getString('ai_history_privacy')}')),
                      Expanded(
                        child: _isHistoryLoading 
                            ? const Center(child: CircularProgressIndicator())
                    : _messages.isEmpty 
                      ? SingleChildScrollView(
                          child: Padding(
                            padding: const EdgeInsets.symmetric(vertical: 40.0),
                            child: Column(
                              mainAxisAlignment: MainAxisAlignment.center,
                              children: [
                                Container(
                                  padding: const EdgeInsets.all(12),
                                  decoration: BoxDecoration(
                                    color: AppTheme.primaryLight,
                                    shape: BoxShape.circle,
                                  ),
                                  child: Image.asset(
                                    'assets/images/ai-coach-icon.png',
                                    width: 64,
                                    height: 64,
                                    fit: BoxFit.contain,
                                  ),
                                ),
                                const SizedBox(height: 24),
                                Text(
                                  lang.getString('start_practicing'),
                                  style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800, color: AppTheme.textPrimaryColor),
                                ),
                                const SizedBox(height: 24),
                                Padding(
                                  padding: const EdgeInsets.symmetric(horizontal: 24),
                                  child: Column(
                                    children: _getStarterPrompts(lang, targetLang).map((prompt) {
                                      return GestureDetector(
                                        onTap: () {
                                          _messageController.text = prompt;
                                          _sendMessage();
                                        },
                                        child: Container(
                                          width: double.infinity,
                                          margin: const EdgeInsets.only(bottom: 12),
                                          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
                                          decoration: BoxDecoration(
                                            color: AppTheme.surfaceColor,
                                            borderRadius: BorderRadius.circular(16),
                                            border: Border.all(
                                              color: ThemeService().isDarkMode
                                                  ? Colors.white.withValues(alpha: 0.08)
                                                  : Colors.grey.shade200,
                                            ),
                                            boxShadow: [
                                              BoxShadow(
                                                color: Colors.black.withValues(alpha: 0.02),
                                                blurRadius: 10,
                                                offset: const Offset(0, 4),
                                              ),
                                            ],
                                          ),
                                          child: Row(
                                            children: [
                                              const Icon(
                                                Icons.chat_bubble_outline_rounded,
                                                size: 16,
                                                color: AppTheme.primaryColor,
                                              ),
                                              const SizedBox(width: 12),
                                              Expanded(
                                                child: Text(
                                                  prompt,
                                                  style: TextStyle(
                                                    fontSize: 13,
                                                    fontWeight: FontWeight.w600,
                                                    color: AppTheme.textPrimaryColor,
                                                  ),
                                                ),
                                              ),
                                              const Icon(
                                                Icons.arrow_forward_ios_rounded,
                                                size: 12,
                                                color: Colors.grey,
                                              ),
                                            ],
                                          ),
                                        ),
                                      );
                                    }).toList(),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        )
                      : ListView.builder(
                          controller: _scrollController,
                          padding: const EdgeInsets.all(24),
                          itemCount: _messages.length,
                          itemBuilder: (context, index) {
                            final msg = _messages[index];
                            return Padding(
                              padding: const EdgeInsets.only(bottom: 16),
                              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                                _buildMessage(
                                  text: msg['text'] as String,
                                  isBot: msg['isBot'] as bool,
                                  correction: msg['correction'] as String?,
                                ),
                                if (msg['isBot'] == true && msg['_id'] is String)
                                  TextButton(onPressed: () => openContentReport(context, 'chat', msg['_id'] as String),
                                    child: Text(LanguageService().getString('report_content'))),
                              ]),
                            );
                          },
                        ),
                ),
                if (_isLoading)
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: 12.0),
                    child: CircularProgressIndicator(strokeWidth: 2),
                  ),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 16),
                  decoration: BoxDecoration(
                    color: AppTheme.surfaceColor,
                    boxShadow: [
                      BoxShadow(
                        color: Colors.black.withValues(alpha: ThemeService().isDarkMode ? 0.2 : 0.05),
                        blurRadius: 20,
                        offset: const Offset(0, -4),
                      ),
                    ],
                    border: Border(
                      top: BorderSide(
                        color: ThemeService().isDarkMode ? Colors.white.withValues(alpha: 0.08) : Colors.grey.shade100,
                      ),
                    ),
                  ),
                  child: Row(
                    children: [
                      Expanded(
                        child: Container(
                          decoration: BoxDecoration(
                            color: AppTheme.backgroundColor,
                            borderRadius: BorderRadius.circular(24),
                          ),
                          child: TextField(
                            controller: _messageController,
                            maxLength: 500,
                            enabled: !_isHistoryLoading && !_isLoading,
                            style: TextStyle(color: AppTheme.textPrimary),
                            decoration: InputDecoration(
                              hintText: lang.getString('type_message'),
                              hintStyle: TextStyle(color: AppTheme.textSecondary),
                              border: InputBorder.none,
                              contentPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(width: 12),
                      IconButton.filled(
                        tooltip: lang.getString('send_message'),
                        onPressed: (_isLoading || _isHistoryLoading || _sendingDisabled || _availability?.available != true || isOffline)
                          ? null : _sendMessage,
                        icon: const Icon(Icons.send_rounded, size: 22),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
          bottomNavigationBar: const BottomNavBar(currentIndex: 3),
        );
      },
    );
  }

  Widget _buildMessage({required String text, required bool isBot, String? correction}) {
    return Align(
      alignment: isBot ? Alignment.centerLeft : Alignment.centerRight,
      child: Column(
        crossAxisAlignment: isBot ? CrossAxisAlignment.start : CrossAxisAlignment.end,
        children: [
          Container(
            constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.75),
            padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
            decoration: BoxDecoration(
              gradient: isBot ? null : AppTheme.primaryGradient,
              color: isBot ? AppTheme.surfaceColor : null,
              borderRadius: BorderRadius.circular(20).copyWith(
                bottomLeft: isBot ? const Radius.circular(4) : const Radius.circular(20),
                bottomRight: !isBot ? const Radius.circular(4) : const Radius.circular(20),
              ),
              boxShadow: [
                BoxShadow(color: Colors.black.withValues(alpha: 0.03), blurRadius: 10, offset: const Offset(0, 4)),
              ],
              border: isBot ? Border.all(color: ThemeService().isDarkMode ? Colors.white.withValues(alpha: 0.08) : Colors.grey.shade100) : null,
            ),
            child: Text(
              text,
              style: TextStyle(
                color: isBot ? AppTheme.textPrimaryColor : Colors.white,
                fontSize: 15,
                fontWeight: FontWeight.w500,
              ),
            ),
          ),
          if (correction != null && correction.isNotEmpty && correction.trim().toLowerCase() != text.trim().toLowerCase())
            Container(
              margin: const EdgeInsets.only(top: 8),
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
              decoration: BoxDecoration(
                color: const Color(0xFFD1FAE5),
                borderRadius: BorderRadius.circular(10),
              ),
              child: Text(
                correction,
                style: const TextStyle(color: Colors.green, fontSize: 13, fontWeight: FontWeight.w700),
              ),
            ),
        ],
      ),
    );
  }
}
