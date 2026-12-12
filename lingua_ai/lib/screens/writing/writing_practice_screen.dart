import '../../widgets/safety_actions.dart';
import 'dart:math';
import 'package:flutter/material.dart';
import '../../core/theme/app_theme.dart';
import '../../core/localization/language_service.dart';
import '../../core/localization/target_language_service.dart';
import '../../services/writing_api_service.dart';
import '../../services/auth_service.dart';
import '../../services/api_response.dart';
import '../../services/theme_service.dart';
import '../../services/connectivity_service.dart';
import '../../services/practice_drafts.dart';
import '../../services/practice_availability.dart';
import '../../services/data_timeline.dart';

class WritingPracticeScreen extends StatefulWidget {
  const WritingPracticeScreen({super.key});

  @override
  State<WritingPracticeScreen> createState() => _WritingPracticeScreenState();
}

class _WritingPracticeScreenState extends State<WritingPracticeScreen> {
  static final _drafts = PracticeDrafts<({String text, String? topic})>();
  late SessionSnapshot _draftSession;
  late String _draftLanguage;
  final TextEditingController _writingController = TextEditingController();
  final WritingApiService _apiService = WritingApiService();
  final Random _random = Random();

  String? _currentTopic;
  bool _isLoading = false;
  WritingFeedback? _feedback;

  // predefined topics per target language in English
  static const Map<String, List<String>> _topicsEn = {
    'en': [
      'Write about your daily routine.',
      'Describe your family.',
      'Write about your favorite food.',
      'Describe your last trip.',
      'Write about your hobbies.',
    ],
    'de': [
      'Write about your daily routine in German.',
      'Introduce yourself in German.',
      'Describe your family in German.',
    ],
    'es': [
      'Write about your daily routine in Spanish.',
      'Introduce yourself in Spanish.',
      'Describe your favorite food in Spanish.',
    ],
    'fr': [
      'Introduce yourself in French.',
      'Describe your school in French.',
      'Write about your hobbies in French.',
    ],
    'ar': [
      'Introduce yourself in Arabic.',
      'Write about your family in Arabic.',
      'Describe your day in Arabic.',
    ],
  };

  // predefined topics per target language in Turkish
  static const Map<String, List<String>> _topicsTr = {
    'en': [
      'Günlük rutininiz hakkında yazın.',
      'Ailenizi tanıtın.',
      'En sevdiğiniz yemek hakkında yazın.',
      'Son seyahatinizi anlatın.',
      'Hobileriniz hakkında yazın.',
    ],
    'de': [
      'Almanca dilinde günlük rutininiz hakkında yazın.',
      'Almanca dilinde kendinizi tanıtın.',
      'Almanca dilinde ailenizi anlatın.',
    ],
    'es': [
      'İspanyolca dilinde günlük rutininiz hakkında yazın.',
      'İspanyolca dilinde kendinizi tanıtın.',
      'İspanyolca dilinde en sevdiğiniz yemek hakkında yazın.',
    ],
    'fr': [
      'Fransızca dilinde kendinizi tanıtın.',
      'Fransızca dilinde okulunuzu anlatın.',
      'Fransızca dilinde hobileriniz hakkında yazın.',
    ],
    'ar': [
      'Arapça dilinde kendinizi tanıtın.',
      'Arapça dilinde ailenizi anlatın.',
      'Arapça dilinde gününüzü anlatın.',
    ],
  };

  String? _getLocalizedTopic(String interfaceLang, String targetLang, String? currentTopic) {
    if (currentTopic == null) return null;
    final listEn = _topicsEn[targetLang] ?? _topicsEn['en']!;
    final index = listEn.indexOf(currentTopic);
    if (index != -1) {
      if (interfaceLang == 'tr') {
        final listTr = _topicsTr[targetLang] ?? _topicsTr['en']!;
        return listTr[index];
      }
    }
    return currentTopic;
  }

  void _suggestTopic() {
    final targetLang = TargetLanguageService().currentLanguage;
    final list = _topicsEn[targetLang] ?? _topicsEn['en']!;
    setState(() {
      _currentTopic = list[_random.nextInt(list.length)];
      _feedback = null;
    });
    _saveDraft();
  }

  void _showError(String message) {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(message),
        backgroundColor: AppTheme.errorColor,
        behavior: SnackBarBehavior.floating,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      ),
    );
  }

  Future<void> _checkWriting() async {
    if (_feedbackDisabled || _availability?.available != true || _isLoading || ConnectivityService().isOffline) return;
    final lang = LanguageService();
    if (_currentTopic == null) {
      _showError(lang.getString('select_topic_error'));
      return;
    }
    final text = _writingController.text.trim();
    if (text.isEmpty) {
      _showError(lang.getString('empty_text_error'));
      return;
    }
    if (text.length < 20 || text.length > 1000) {
      _showError(lang.getString('too_short_error'));
      return;
    }

    setState(() {
      _isLoading = true;
      _feedback = null;
    });

    final session = AuthService().captureSession();
    final targetLanguage = TargetLanguageService().currentLanguage;
    final version = TargetLanguageService().languageVersion;
    final interfaceLanguage = LanguageService().currentLanguage;
    bool current() => mounted && session.isDataCurrent &&
      version == TargetLanguageService().languageVersion && interfaceLanguage == LanguageService().currentLanguage;
    try {
      final feedback = await _apiService.checkWriting(
        topic: _currentTopic!,
        userText: text,
        targetLanguage: targetLanguage,
      );
      if (current()) {
        setState(() {
          _feedback = feedback;
          _isLoading = false;
        });
      }
    } catch (e) {
      if (current()) {
        setState(() => _isLoading = false);
        if (e is ApiException && e.code == 'FEATURE_DISABLED') {
          setState(() => _feedbackDisabled = true);
          _showError(lang.getString('writing_feedback_disabled'));
        } else {
          _showError(e is ApiException && e.statusCode == 429 ? lang.getString('practice_rate_limited') : e.toString());
        }
      }
    } finally {
      if (current()) setState(() => _isLoading = false);
    }
  }

  @override
  void initState() {
    super.initState();
    _draftSession = AuthService().captureSession();
    _restoreDraft();
    TargetLanguageService().addListener(_restoreDraft);
    AuthService().addListener(_onSessionChanged);
    DataTimeline().addListener(_onSessionChanged);
    LanguageService().addListener(_restoreDraft);
    ConnectivityService().addListener(_checkAvailability);
    _checkAvailability();
    _writingController.addListener(_saveDraft);
  }

  void _saveDraft() {
    if (_draftSession.isCurrent) {
      _drafts.write(_draftLanguage, (text: _writingController.text, topic: _currentTopic));
    }
  }

  void _onSessionChanged() {
    if (_draftSession.isDataCurrent) return;
    _draftSession = AuthService().captureSession();
    _restoreDraft();
    _checkAvailability();
  }

  void _restoreDraft() {
    _draftLanguage = TargetLanguageService().currentLanguage;
    final draft = _drafts.read(_draftLanguage);
    _currentTopic = draft?.topic;
    _writingController.text = draft?.text ?? '';
    setState(() {
      _feedback = null;
      _isLoading = false;
    });
  }

  @override
  void dispose() {
    TargetLanguageService().removeListener(_restoreDraft);
    AuthService().removeListener(_onSessionChanged);
    DataTimeline().removeListener(_onSessionChanged);
    LanguageService().removeListener(_restoreDraft);
    ConnectivityService().removeListener(_checkAvailability);
    _writingController.dispose();
    super.dispose();
  }

  bool _feedbackDisabled = false;
  PracticeAvailability? _availability;
  int _availabilityRequest = 0;

  Future<void> _checkAvailability() async {
    final request = ++_availabilityRequest;
    final session = AuthService().captureSession();
    setState(() { _availability = null; _feedbackDisabled = false; });
    final value = ConnectivityService().isOffline ? const PracticeAvailability() : await PracticeAvailability.check();
    if (mounted && request == _availabilityRequest && session.isDataCurrent) {
      setState(() => _availability = value);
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
              lang.getString('offline_writing_desc'),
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
                Text(lang.getString('writing_practice'), style: TextStyle(fontWeight: FontWeight.w900, color: AppTheme.textPrimary)),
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
          ),
          body: SafeArea(
            child: isOffline
                ? _buildOfflineScreen(lang)
                : SingleChildScrollView(
                    physics: const BouncingScrollPhysics(),
                    padding: const EdgeInsets.all(24),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Text(lang.getString('ai_practice_privacy')),
                        Text(lang.getString('writing_guidance')),
                        if (_availability == null) Text(lang.getString('loading'))
                        else if (_feedbackDisabled || _availability?.available != true)
                          TextButton(onPressed: _checkAvailability,
                            child: Text('${lang.getString('writing_feedback_disabled')} ${lang.getString('retry')}')),
                        const SizedBox(height: 16),
                        _buildTopicSection(lang),
                  const SizedBox(height: 24),

                  _buildWritingInput(lang),
                  const SizedBox(height: 24),

                  ElevatedButton(
                    onPressed: _isLoading || _feedbackDisabled || _availability?.available != true ? null : _checkWriting,
                    child: _isLoading 
                      ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2))
                      : Text(lang.getString('check_writing').toUpperCase()),
                  ),

                  if (_feedback != null) ...[
                    if (_feedback!.reportProof case final proof?)
                      TextButton(onPressed: () => openContentReport(context, 'writing', proof),
                        child: Text(lang.getString('report_content'))),
                    const SizedBox(height: 32),
                    _buildScoreCards(lang),
                    const SizedBox(height: 20),
                    _buildCorrectedVersion(lang),
                    const SizedBox(height: 20),
                    _buildFeedbackCard(lang),
                    if (_feedback!.mistakes.isNotEmpty) ...[
                      const SizedBox(height: 20),
                      _buildMistakesCard(lang),
                    ],
                    const SizedBox(height: 32),
                  ],
                ],
              ),
            ),
          ),
        );
      },
    );
  }

  Widget _buildTopicSection(LanguageService lang) {
    final displayTopic = _getLocalizedTopic(
      lang.currentLanguage,
      TargetLanguageService().currentLanguage,
      _currentTopic,
    );
    return Container(
      padding: const EdgeInsets.all(24),
      decoration: BoxDecoration(
        gradient: _currentTopic != null ? AppTheme.premiumGradient : null,
        color: _currentTopic == null ? AppTheme.surfaceColor : null,
        borderRadius: BorderRadius.circular(24),
        boxShadow: _currentTopic != null ? AppTheme.softShadow : AppTheme.cardShadow,
        border: _currentTopic == null
            ? Border.all(
                color: ThemeService().isDarkMode
                    ? Colors.white.withValues(alpha: 0.08)
                    : Colors.grey.shade100,
              )
            : null,
      ),
      child: Column(
        children: [
          if (_currentTopic != null) ...[
            Text(
              lang.getString('your_topic').toUpperCase(),
              style: TextStyle(fontSize: 11, fontWeight: FontWeight.w800, color: Colors.white.withValues(alpha: 0.7), letterSpacing: 1.2),
            ),
            const SizedBox(height: 12),
            Text(
              displayTopic ?? _currentTopic!,
              style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w900, color: Colors.white, height: 1.3),
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 20),
            TextButton.icon(
              onPressed: _suggestTopic,
              icon: const Icon(Icons.refresh_rounded, color: Colors.white, size: 18),
              label: Text(lang.getString('suggest_topic'), style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700)),
              style: TextButton.styleFrom(
                backgroundColor: Colors.white.withValues(alpha: 0.2),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
              ),
            ),
          ] else ...[
            Icon(Icons.lightbulb_outline_rounded, size: 40, color: AppTheme.action),
            const SizedBox(height: 16),
            Text(
              lang.getString('suggest_topic'),
              style: TextStyle(fontSize: 15, color: AppTheme.textSecondaryColor, fontWeight: FontWeight.w600),
            ),
            const SizedBox(height: 16),
            ElevatedButton(
              onPressed: _suggestTopic,
              style: ElevatedButton.styleFrom(padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 12)),
              child: Text(lang.getString('suggest_topic')),
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildWritingInput(LanguageService lang) {
    return Container(
      decoration: BoxDecoration(
        color: AppTheme.surfaceColor,
        borderRadius: BorderRadius.circular(24),
        border: Border.all(
          color: ThemeService().isDarkMode
              ? Colors.white.withValues(alpha: 0.08)
              : Colors.grey.shade100,
        ),
        boxShadow: AppTheme.cardShadow,
      ),
      child: TextField(
        controller: _writingController,
        maxLines: 6,
        maxLength: 1000,
        style: TextStyle(fontSize: 16, color: AppTheme.textPrimaryColor, height: 1.5),
        decoration: InputDecoration(
          hintText: lang.getString('write_answer'),
          hintStyle: TextStyle(color: AppTheme.textSecondaryColor),
          border: InputBorder.none,
          contentPadding: const EdgeInsets.all(20),
        ),
      ),
    );
  }

  Widget _buildScoreCards(LanguageService lang) {
    return Wrap(
      spacing: 12,
      runSpacing: 12,
      children: [
        _buildScorePill(lang.getString('grammar'), _feedback!.grammarScore, Colors.blue),
        _buildScorePill(lang.getString('vocabulary'), _feedback!.vocabularyScore, Colors.orange),
        _buildScorePill(lang.getString('clarity'), _feedback!.clarityScore, AppTheme.secondaryColor),
      ],
    );
  }

  Widget _buildScorePill(String label, double score, Color color) {
    return Container(
      width: 100,
      padding: const EdgeInsets.symmetric(vertical: 20, horizontal: 8),
      decoration: BoxDecoration(
        color: AppTheme.surfaceColor,
        borderRadius: BorderRadius.circular(20),
        boxShadow: AppTheme.cardShadow,
        border: Border.all(
          color: ThemeService().isDarkMode
              ? Colors.white.withValues(alpha: 0.08)
              : Colors.grey.shade100,
        ),
      ),
      child: Column(
        children: [
          Text(
            score.toString().replaceFirst(RegExp(r'\.0$'), ''),
            style: TextStyle(fontSize: 22, fontWeight: FontWeight.w900, color: color),
          ),
          const SizedBox(height: 4),
          Text(
            label,
            style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: AppTheme.textSecondaryColor),
            textAlign: TextAlign.center,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
          ),
        ],
      ),
    );
  }

  Widget _buildCorrectedVersion(LanguageService lang) {
    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color: ThemeService().isDarkMode ? const Color(0xFF0F3A20) : const Color(0xFFF0FDF4),
        borderRadius: BorderRadius.circular(20),
        border: Border.all(
          color: Colors.green.withValues(alpha: ThemeService().isDarkMode ? 0.4 : 0.2),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            lang.getString('corrected_version').toUpperCase(),
            style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w900, color: Colors.green, letterSpacing: 1.1),
          ),
          const SizedBox(height: 12),
          Text(
            _feedback!.correctedVersion,
            style: TextStyle(fontSize: 15, color: AppTheme.textPrimaryColor, height: 1.5, fontWeight: FontWeight.w500),
          ),
        ],
      ),
    );
  }

  Widget _buildFeedbackCard(LanguageService lang) {
    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color: AppTheme.surfaceColor,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(
          color: ThemeService().isDarkMode
              ? Colors.white.withValues(alpha: 0.08)
              : Colors.grey.shade100,
        ),
        boxShadow: AppTheme.cardShadow,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            lang.getString('feedback').toUpperCase(),
            style: TextStyle(fontSize: 11, fontWeight: FontWeight.w900, color: AppTheme.action, letterSpacing: 1.1),
          ),
          const SizedBox(height: 12),
          Text(
            _feedback!.overallFeedback,
            style: TextStyle(fontSize: 15, color: AppTheme.textPrimaryColor, height: 1.5),
          ),
        ],
      ),
    );
  }

  Widget _buildMistakesCard(LanguageService lang) {
    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color: ThemeService().isDarkMode ? const Color(0xFF4A1515) : const Color(0xFFFEF2F2),
        borderRadius: BorderRadius.circular(20),
        border: Border.all(
          color: Colors.red.withValues(alpha: ThemeService().isDarkMode ? 0.4 : 0.2),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            lang.getString('mistakes').toUpperCase(),
            style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w900, color: Colors.red, letterSpacing: 1.1),
          ),
          const SizedBox(height: 12),
          Text(
            _feedback!.mistakes,
            style: TextStyle(fontSize: 15, color: AppTheme.textPrimaryColor, height: 1.5),
          ),
        ],
      ),
    );
  }
}
