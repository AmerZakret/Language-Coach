import '../../core/localization/target_language.dart';
import 'dart:async';
import 'dart:io';
import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/material.dart';
import '../../services/sound_service.dart';
import 'package:audioplayers/audioplayers.dart';
import 'package:flutter_tts/flutter_tts.dart';
import 'package:record/record.dart';
import 'package:permission_handler/permission_handler.dart';
import '../../core/theme/app_theme.dart';
import '../../core/localization/language_service.dart';
import '../../core/localization/target_language_service.dart';
import '../../services/flashcard_service.dart';
import '../../services/api_response.dart';
import '../../services/auth_service.dart';
import '../../services/connectivity_service.dart';
import '../../services/pronunciation_service.dart';
import '../../services/pronunciation_take.dart';
import '../../services/pronunciation_blob.dart'
    if (dart.library.js_interop) '../../services/pronunciation_blob_web.dart';
import '../../services/practice_availability.dart';
import '../../services/data_timeline.dart';
import '../../services/theme_service.dart';
import '../../models/flashcard.dart';
import '../../models/pronunciation_assessment_result.dart';

class PronunciationPracticeScreen extends StatefulWidget {
  const PronunciationPracticeScreen({super.key});

  @override
  State<PronunciationPracticeScreen> createState() => _PronunciationPracticeScreenState();
}

class _PronunciationPracticeScreenState extends State<PronunciationPracticeScreen> with WidgetsBindingObserver {
  final FlutterTts _flutterTts = FlutterTts();
  final AudioRecorder _audioRecorder = AudioRecorder();
  AudioPlayer? _recordingPlayer;
  final PronunciationService _pronunciationService = PronunciationService();
  
  final TextEditingController _targetTextController = TextEditingController();

  // State Variables
  String _sourceType = 'manual'; // 'manual', 'flashcard'
  String _targetText = '';
  String _nativeTranslation = '';
  
  List<Flashcard> _flashcards = [];
  Flashcard? _selectedFlashcard;

  late SessionSnapshot _scopeSession;
  late int _scopeLanguage;
  int _generation = 0;
  Future<void> _audioTail = Future.value();
  final _mediaFocus = Object();
  Timer? _recordingTimer;
  bool _recorderActive = false;
  bool _isRecording = false;
  bool _isStarting = false;
  bool _isStopping = false;
  PronunciationTake? _take;
  PracticeAvailability? _availability;
  int _availabilityRequest = 0;
  String? _recordPath;
  bool _isAssessing = false;
  bool _assessmentDisabled = false;
  PronunciationAssessmentResult? _result;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    unawaited(SoundService().beginMedia(_mediaFocus));
    WidgetsBinding.instance.addObserver(this);
    _scopeSession = AuthService().captureSession();
    _scopeLanguage = TargetLanguageService().languageVersion;
    AuthService().addListener(_onContextChanged);
    TargetLanguageService().addListener(_onContextChanged);
    DataTimeline().addListener(_onContextChanged);
    ConnectivityService().addListener(_onConnectivityChanged);
    _loadSources();
    unawaited(_checkAvailability());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused || state == AppLifecycleState.detached) {
      setState(_discardRecording);
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    AuthService().removeListener(_onContextChanged);
    TargetLanguageService().removeListener(_onContextChanged);
    DataTimeline().removeListener(_onContextChanged);
    ConnectivityService().removeListener(_onConnectivityChanged);
    _discardRecording();
    _runAudio(() async {
      try {
        await _audioRecorder.dispose();
      } finally {
        try {
          await _recordingPlayer?.dispose();
        } finally {
          try { await _flutterTts.stop(); }
          finally { SoundService().endMedia(_mediaFocus); }
        }
      }
    });
    _targetTextController.dispose();
    super.dispose();
  }

  void _runAudio(Future<void> Function() operation) {
    _audioTail = _audioTail.then((_) => operation()).catchError((Object _) {
      debugPrint('Pronunciation audio resource operation failed.');
    });
  }

  void _loadSources() {
    _flashcards = FlashcardService().allCards;
  }

  void _onContextChanged() {
    if (_scopeSession.isDataCurrent && _scopeLanguage == TargetLanguageService().languageVersion) return;
    _scopeSession = AuthService().captureSession();
    _scopeLanguage = TargetLanguageService().languageVersion;
    _resetAssessment();
    setState(_loadSources);
    unawaited(_checkAvailability());
  }

  void _onConnectivityChanged() {
    if (ConnectivityService().isOffline) {
      _availabilityRequest++;
      setState(() {
        if (_isRecording || _isStarting) _discardRecording();
        _availability = const PracticeAvailability();
      });
    } else {
      unawaited(_checkAvailability());
    }
  }

  Future<void> _checkAvailability() async {
    final request = ++_availabilityRequest;
    final session = AuthService().captureSession();
    setState(() {
      _availability = null;
      _assessmentDisabled = false;
    });
    final value = await PracticeAvailability.check(pronunciation: true);
    if (mounted && request == _availabilityRequest && session.isDataCurrent) {
      setState(() => _availability = value);
    }
  }

  void _discardRecording() {
    _generation++;
    _recordingTimer?.cancel();
    final take = _take;
    final path = _recordPath;
    _take = null;
    _recordPath = null;
    _isRecording = false;
    _isStarting = false;
    _isStopping = false;
    _isAssessing = false;
    _result = null;
    _errorMessage = null;
    _runAudio(() async {
      try {
        try {
          await _recordingPlayer?.stop();
        } finally {
          await _flutterTts.stop();
        }
      } finally {
        try {
          if (_recorderActive) await _audioRecorder.cancel();
        } finally {
          _recorderActive = false;
          if (take != null) await take.discard();
          if (kIsWeb && path != null) revokePronunciationBlob(path);
        }
      }
    });
  }

  void _resetAssessment() {
    setState(() {
      _discardRecording();
      _targetText = '';
      _nativeTranslation = '';
      _selectedFlashcard = null;
    });
    _targetTextController.clear();
  }

  void _speak() {
    final text = _targetText.trim();
    if (text.isEmpty) return;
    final generation = _generation;
    final ttsCode = TargetLanguage.ttsLocale(TargetLanguageService().currentLanguage);
    bool current() => mounted && generation == _generation && _scopeSession.isDataCurrent;
    _runAudio(() async {
      if (!current()) return;
      await _flutterTts.setLanguage(ttsCode);
      await _flutterTts.setSpeechRate(0.45);
      if (current()) await _flutterTts.speak(text);
    });
  }

  void _startRecording() {
    if (_availability?.available != true || _assessmentDisabled || _isStarting ||
        _isRecording || ConnectivityService().isOffline) {
      return;
    }
    setState(() {
      _discardRecording();
      _isStarting = true;
    });
    final generation = _generation;
    bool current() => mounted && generation == _generation && _scopeSession.isDataCurrent;
    _runAudio(() async {
      PronunciationTake? take;
      try {
        if (!current()) return;
        final permitted = kIsWeb ? await _audioRecorder.hasPermission() :
          (await Permission.microphone.request()).isGranted;
        if (!current()) return;
        if (!permitted) {
          setState(() => _errorMessage = LanguageService().getString('mic_permission_denied'));
          return;
        }
        if (!kIsWeb) take = await PronunciationTake.create();
        if (!current()) return;
        await _audioRecorder.start(
          const RecordConfig(encoder: kIsWeb ? AudioEncoder.opus : AudioEncoder.aacLc,
            bitRate: 128000, sampleRate: 16000, numChannels: 1),
          path: take?.path ?? '',
        );
        _recorderActive = true;
        if (!current()) return;
        setState(() {
          _take = take;
          take = null;
          _isRecording = true;
        });
        _recordingTimer = Timer(const Duration(seconds: 20), _stopRecording);
      } catch (_) {
        if (current()) setState(() => _errorMessage = LanguageService().getString('mic_not_supported'));
      } finally {
        try {
          if (_recorderActive && !current()) {
            await _audioRecorder.cancel();
            _recorderActive = false;
          }
        } finally {
          if (take != null) {
            await take!.discard();
          }
          if (current()) setState(() => _isStarting = false);
        }
      }
    });
  }

  void _stopRecording() {
    if (!_isRecording || _isStopping) return;
    setState(() => _isStopping = true);
    _recordingTimer?.cancel();
    final generation = _generation;
    final take = _take;
    bool current() => mounted && generation == _generation && _scopeSession.isDataCurrent;
    _runAudio(() async {
      if (!current() || !_recorderActive) return;
      String? blob;
      try {
        final path = await _audioRecorder.stop();
        _recorderActive = false;
        if (kIsWeb && path != null && path.startsWith('blob:')) blob = path;
        if (!current()) return;
        final recording = blob ?? take?.path;
        final length = recording != null && !kIsWeb
            ? await File(recording).length() : null;
        if (!current()) return;
        if (path == null || recording == null ||
            (length != null && (length == 0 || length > 10 * 1024 * 1024))) {
          throw const FormatException('Invalid recording');
        }
        setState(() => _recordPath = recording);
        blob = null;
      } catch (_) {
        if (current()) {
          setState(() {
            _discardRecording();
            _errorMessage = LanguageService().getString('failed_pronunciation');
          });
        }
      } finally {
        if (blob != null) revokePronunciationBlob(blob);
        if (current()) {
          setState(() {
            _isRecording = false;
            _isStopping = false;
          });
        }
      }
    });
  }

  Future<void> _submitForAssessment() async {
    if (_recordPath == null || _targetText.trim().isEmpty || _isAssessing ||
        _assessmentDisabled || _availability?.available != true || ConnectivityService().isOffline) {
      return;
    }
    final session = AuthService().captureSession();
    final version = TargetLanguageService().languageVersion;
    final recording = _recordPath;
    final generation = _generation;
    bool stillCurrent() => mounted && session.isDataCurrent &&
        version == TargetLanguageService().languageVersion && generation == _generation && recording == _recordPath;

    setState(() {
      _isAssessing = true;
      _result = null;
      _errorMessage = null;
    });

    final targetLang = TargetLanguageService().currentLanguage;
    final langCode = TargetLanguage.code(targetLang);

    try {
      final assessment = await _pronunciationService.assessPronunciation(
        audioPath: recording!,
        isCurrent: stillCurrent,
        targetText: _targetText,
        targetLanguage: langCode,
        nativeTranslation: _nativeTranslation.isNotEmpty ? _nativeTranslation : null,
        nativeLanguage: 'tr',
        sourceType: _sourceType,
      );

      if (stillCurrent()) setState(() => _result = assessment);
    } catch (e) {
      if (stillCurrent()) {
        setState(() {
          _assessmentDisabled = e is ApiException && (e.code == 'FEATURE_DISABLED' || e.statusCode == 503);
          _errorMessage = _assessmentDisabled ? LanguageService().getString('pronunciation_feedback_disabled')
            : e is ApiException && e.statusCode == 429 ? LanguageService().getString('practice_rate_limited')
            : LanguageService().getString('failed_pronunciation');
        });
      }
    } finally {
      if (stillCurrent()) setState(() => _isAssessing = false);
    }
  }

  void _playRecording() {
    final path = _recordPath;
    final generation = _generation;
    if (path == null || _isRecording) return;
    _runAudio(() async {
      if (!mounted || generation != _generation || !_scopeSession.isDataCurrent) return;
      try {
        final player = _recordingPlayer ??= AudioPlayer();
        await player.play(kIsWeb ? UrlSource(path) : DeviceFileSource(path));
      } catch (_) {
        if (mounted && generation == _generation) {
          setState(() => _errorMessage = LanguageService().getString('play_recording_failed'));
        }
      }
    });
  }

  Color _getResultColor(int score) {
    if (score >= 90) return AppTheme.success;
    if (score >= 70) return AppTheme.warning;
    return AppTheme.error;
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: Listenable.merge([LanguageService(), TargetLanguageService(), ThemeService(), ConnectivityService()]),
      builder: (context, child) {
        final lang = LanguageService();
        final targetLang = TargetLanguageService().currentLanguage;

        return Scaffold(
          backgroundColor: AppTheme.backgroundColor,
          appBar: AppBar(
            backgroundColor: Colors.transparent,
            elevation: 0,
            leading: IconButton(
              icon: Icon(Icons.arrow_back_rounded, color: AppTheme.textPrimaryColor),
              onPressed: () => Navigator.pop(context),
            ),
            title: Text(
              lang.getString('pronunciation_practice'),
              style: TextStyle(fontWeight: FontWeight.w900, color: AppTheme.textPrimaryColor),
            ),
            centerTitle: true,
          ),
          body: SafeArea(
            child: SingleChildScrollView(
              physics: const BouncingScrollPhysics(),
              padding: const EdgeInsets.all(24),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(lang.getString('pronunciation_privacy')),
                  if (_availability?.externalFeedback == true)
                    Text(lang.getString('pronunciation_external_feedback')),
                  if (_availability == null) Text(lang.getString('loading'))
                  else if (_availability?.available != true || _assessmentDisabled)
                    TextButton(onPressed: ConnectivityService().isOffline ? null : _checkAvailability,
                      child: Text('${lang.getString('pronunciation_feedback_disabled')} ${lang.getString('retry')}')),
                  const SizedBox(height: 12),
                  // 1. Source Tab Selector
                  Container(
                    padding: const EdgeInsets.all(6),
                    decoration: BoxDecoration(
                      color: AppTheme.backgroundColor,
                      borderRadius: BorderRadius.circular(16),
                      border: Border.all(
                        color: ThemeService().isDarkMode
                            ? Colors.white.withValues(alpha: 0.08)
                            : Colors.grey.shade100,
                      ),
                    ),
                    child: Row(
                      children: [
                        _buildTabItem('manual', lang.getString('manual_input')),
                        _buildTabItem('flashcard', lang.getString('flashcards')),
                      ],
                    ),
                  ),
                  const SizedBox(height: 24),

                  // 2. Source Options/Input Forms
                  _buildSourceContentPanel(lang, targetLang),
                  const SizedBox(height: 24),

                  // 3. Audio & Assessment Control Section
                  if (_targetText.trim().isNotEmpty) ...[
                    _buildPracticeControlsPanel(lang),
                    const SizedBox(height: 24),
                  ],

                  // 4. Assessment Results
                  if (_isAssessing)
                    _buildLoadingCard()
                  else if (_errorMessage != null)
                    _buildErrorCard()
                  else if (_result != null)
                    _buildResultCard(lang),
                ],
              ),
            ),
          ),
        );
      },
    );
  }

  Widget _buildTabItem(String type, String label) {
    final isSelected = _sourceType == type;
    return Expanded(
      child: GestureDetector(
        onTap: () {
          setState(() {
            _sourceType = type;
          });
          _resetAssessment();
        },
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 200),
          padding: const EdgeInsets.symmetric(vertical: 10),
          decoration: BoxDecoration(
            color: isSelected ? AppTheme.surfaceColor : Colors.transparent,
            borderRadius: BorderRadius.circular(12),
            boxShadow: isSelected ? AppTheme.cardShadow : null,
          ),
          child: Text(
            label,
            textAlign: TextAlign.center,
            style: TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.bold,
              color: isSelected ? AppTheme.action : AppTheme.textSecondaryColor,
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildSourceContentPanel(LanguageService lang, String targetLang) {
    if (_sourceType == 'manual') {
      return Container(
        padding: const EdgeInsets.all(20),
        decoration: BoxDecoration(
          color: AppTheme.surfaceColor,
          borderRadius: BorderRadius.circular(24),
          border: Border.all(
            color: ThemeService().isDarkMode
                ? Colors.white.withValues(alpha: 0.08)
                : Colors.grey.shade100,
          ),
          boxShadow: AppTheme.glassShadow,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              lang.getString('target_sentence').toUpperCase(),
              style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: AppTheme.textSecondaryColor),
            ),
            const SizedBox(height: 8),
            TextField(
              controller: _targetTextController,
              maxLines: 2,
              style: TextStyle(color: AppTheme.textPrimary),
              decoration: InputDecoration(
                hintText: lang.getString('enter_word_sentence').replaceAll('{lang}', TargetLanguageService().getLanguageName(targetLang)),
                hintStyle: TextStyle(color: AppTheme.textSecondary.withValues(alpha: 0.5)),
                border: InputBorder.none,
                fillColor: AppTheme.backgroundColor,
                filled: true,
                contentPadding: const EdgeInsets.all(16),
                enabledBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(16),
                  borderSide: BorderSide(
                    color: ThemeService().isDarkMode
                        ? Colors.white.withValues(alpha: 0.08)
                        : Colors.grey.shade100,
                  ),
                ),
                focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: BorderSide(color: AppTheme.action, width: 2)),
              ),
              onChanged: (v) {
                setState(() {
                  _discardRecording();
                  _targetText = v;
                });
              },
            ),
            const SizedBox(height: 16),
            Text(
              lang.getString('translation_optional').toUpperCase(),
              style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: AppTheme.textSecondaryColor),
            ),
            const SizedBox(height: 8),
            TextField(
              style: TextStyle(color: AppTheme.textPrimary),
              decoration: InputDecoration(
                hintText: lang.getString('translation_optional_placeholder'),
                hintStyle: TextStyle(color: AppTheme.textSecondary.withValues(alpha: 0.5)),
                border: InputBorder.none,
                fillColor: AppTheme.backgroundColor,
                filled: true,
                contentPadding: const EdgeInsets.all(16),
                enabledBorder: OutlineInputBorder(
                  borderRadius: BorderRadius.circular(16),
                  borderSide: BorderSide(
                    color: ThemeService().isDarkMode
                        ? Colors.white.withValues(alpha: 0.08)
                        : Colors.grey.shade100,
                  ),
                ),
                focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(16), borderSide: BorderSide(color: AppTheme.action, width: 2)),
              ),
              onChanged: (v) {
                setState(() {
                  _nativeTranslation = v;
                });
              },
            ),
          ],
        ),
      );
    }

    // Flashcard Selection
    return Container(
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color: AppTheme.surfaceColor,
        borderRadius: BorderRadius.circular(24),
        border: Border.all(
          color: ThemeService().isDarkMode
              ? Colors.white.withValues(alpha: 0.08)
              : Colors.grey.shade100,
        ),
        boxShadow: AppTheme.glassShadow,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            lang.getString('select_flashcard_word').toUpperCase(),
            style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: AppTheme.textSecondaryColor),
          ),
          const SizedBox(height: 8),
          _flashcards.isEmpty
              ? Container(
                  padding: const EdgeInsets.all(16),
                  width: double.infinity,
                  decoration: BoxDecoration(
                    color: AppTheme.backgroundColor,
                    borderRadius: BorderRadius.circular(16),
                  ),
                  child: Text(
                    lang.getString('no_flashcards_available'),
                    style: TextStyle(color: AppTheme.textSecondaryColor, fontSize: 13),
                    textAlign: TextAlign.center,
                  ),
                )
              : Container(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  decoration: BoxDecoration(
                    color: AppTheme.backgroundColor,
                    borderRadius: BorderRadius.circular(16),
                    border: Border.all(
                      color: ThemeService().isDarkMode
                          ? Colors.white.withValues(alpha: 0.08)
                          : Colors.grey.shade100,
                    ),
                  ),
                  child: DropdownButtonHideUnderline(
                    child: DropdownButton<Flashcard>(
                      value: _selectedFlashcard,
                      isExpanded: true,
                      hint: Text(lang.getString('choose_flashcard')),
                      style: TextStyle(color: AppTheme.textPrimary),
                      dropdownColor: AppTheme.surfaceColor,
                      items: _flashcards.map((card) {
                        return DropdownMenuItem(
                          value: card,
                          child: Text('${card.targetWord} (${card.turkishTranslation})'),
                        );
                      }).toList(),
                      onChanged: (card) {
                        setState(() {
                          _discardRecording();
                          _selectedFlashcard = card;
                          _targetText = card?.targetWord ?? '';
                          _nativeTranslation = card?.turkishTranslation ?? '';
                        });
                      },
                    ),
                  ),
                ),
        ],
      ),
    );
  }

  Widget _buildPracticeControlsPanel(LanguageService lang) {
    return Container(
      padding: const EdgeInsets.all(24),
      decoration: BoxDecoration(
        color: AppTheme.surfaceColor,
        borderRadius: BorderRadius.circular(28),
        border: Border.all(
          color: ThemeService().isDarkMode
              ? Colors.white.withValues(alpha: 0.08)
              : Colors.grey.shade100,
        ),
        boxShadow: AppTheme.cardShadow,
      ),
      child: Column(
        children: [
          const Text(
            'PRACTICE PHRASE',
            style: TextStyle(fontSize: 10, fontWeight: FontWeight.w800, color: AppTheme.primaryColor, letterSpacing: 1.2),
          ),
          const SizedBox(height: 12),
          Text(
            '"$_targetText"',
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 22, fontWeight: FontWeight.w900, color: AppTheme.textPrimary, height: 1.3),
          ),
          if (_nativeTranslation.isNotEmpty) ...[
            const SizedBox(height: 4),
            Text(
              '($_nativeTranslation)',
              style: TextStyle(fontSize: 14, color: AppTheme.textSecondary),
            ),
          ],
          const SizedBox(height: 24),
          Wrap(
            alignment: WrapAlignment.center,
            spacing: 16,
            runSpacing: 12,
            children: [
              // Listen Button
              ElevatedButton.icon(
                onPressed: _speak,
                icon: Icon(Icons.volume_up_rounded, color: AppTheme.action, size: 18),
                label: Text(lang.getString('listen'), style: TextStyle(color: AppTheme.textPrimary, fontWeight: FontWeight.bold)),
                style: ElevatedButton.styleFrom(
                  backgroundColor: AppTheme.backgroundColor,
                  elevation: 0,
                  padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 16),
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                  side: BorderSide(
                    color: ThemeService().isDarkMode
                        ? Colors.white.withValues(alpha: 0.08)
                        : Colors.grey.shade100,
                  ),
                ),
              ),

              // Record Button
              if (!_isRecording)
                ElevatedButton.icon(
                  onPressed: _availability?.available == true && !_assessmentDisabled && !_isStarting && !_isAssessing ? _startRecording : null,
                  icon: const Icon(Icons.mic_rounded, size: 18),
                  label: Text(lang.getString('record')),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppTheme.orange,
                    foregroundColor: AppTheme.ink,
                    padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 16),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                  ),
                )
              else
                ElevatedButton.icon(
                  onPressed: _isStopping ? null : _stopRecording,
                  icon: const Icon(Icons.stop_rounded, color: Colors.white, size: 18),
                  label: Text(lang.getString('stop'), style: const TextStyle(color: Colors.white, fontWeight: FontWeight.bold)),
                  style: ElevatedButton.styleFrom(
                    backgroundColor: Colors.red,
                    elevation: 4,
                    shadowColor: Colors.red.withValues(alpha: 0.2),
                    padding: const EdgeInsets.symmetric(horizontal: 24, vertical: 16),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                  ),
                ),
            ],
          ),

          if (_recordPath != null && !_isRecording) ...[
            const SizedBox(height: 24),
            const Divider(height: 1),
            const SizedBox(height: 12),
            OutlinedButton.icon(onPressed: _playRecording, icon: const Icon(Icons.play_arrow),
              label: Text(lang.getString('play_recording'))),
            TextButton(onPressed: () => setState(_discardRecording), child: Text(lang.getString('discard_recording'))),
            const SizedBox(height: 8),
            if (ConnectivityService().isOffline)
              Text(lang.getString('offline_pronunciation_desc'), style: TextStyle(color: AppTheme.warning)),
            if (_assessmentDisabled)
              Text(lang.getString('pronunciation_feedback_disabled'), style: TextStyle(color: AppTheme.warning)),
            FilledButton(
              onPressed: _availability?.available != true || _assessmentDisabled || _isAssessing || ConnectivityService().isOffline
                ? null : _submitForAssessment,
              child: Text(lang.getString('submit_assessment')),
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildLoadingCard() {
    return Container(
      padding: const EdgeInsets.all(32),
      decoration: BoxDecoration(
        color: AppTheme.surfaceColor,
        borderRadius: BorderRadius.circular(24),
        border: Border.all(
          color: ThemeService().isDarkMode
              ? Colors.white.withValues(alpha: 0.08)
              : Colors.grey.shade100,
        ),
      ),
      child: Column(
        children: [
          const CircularProgressIndicator(color: AppTheme.primaryColor),
          const SizedBox(height: 20),
          Text(
            LanguageService().getString('analyzing_speech'),
            style: TextStyle(fontWeight: FontWeight.bold, color: AppTheme.textPrimary),
          ),
        ],
      ),
    );
  }

  Widget _buildErrorCard() {
    return Container(
      padding: const EdgeInsets.all(24),
      decoration: BoxDecoration(
        color: ThemeService().isDarkMode ? const Color(0xFF4A1515) : const Color(0xFFFEF2F2),
        borderRadius: BorderRadius.circular(24),
        border: Border.all(
          color: Colors.red.withValues(alpha: ThemeService().isDarkMode ? 0.4 : 0.2),
        ),
      ),
      child: Column(
        children: [
          const Icon(Icons.error_outline_rounded, color: Colors.red, size: 36),
          const SizedBox(height: 12),
          const Text('Evaluation Error', style: TextStyle(fontWeight: FontWeight.w900, color: Colors.red, fontSize: 16)),
          const SizedBox(height: 8),
          Text(
            _errorMessage ?? 'An error occurred.',
            style: TextStyle(fontSize: 13, color: ThemeService().isDarkMode ? Colors.red.shade200 : Colors.red.shade900, height: 1.4),
            textAlign: TextAlign.center,
          ),
        ],
      ),
    );
  }

  Widget _buildResultCard(LanguageService lang) {
    final resultColor = _getResultColor(_result!.pronunciationScore);
    
    return Container(
      padding: const EdgeInsets.all(24),
      decoration: BoxDecoration(
        color: AppTheme.surfaceColor,
        borderRadius: BorderRadius.circular(28),
        border: Border.all(
          color: ThemeService().isDarkMode
              ? Colors.white.withValues(alpha: 0.08)
              : Colors.grey.shade100,
        ),
        boxShadow: AppTheme.cardShadow,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            lang.getString('transcript_match'),
            style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold, color: Colors.grey.shade400, letterSpacing: 1.5),
            textAlign: TextAlign.center,
          ),
          const SizedBox(height: 20),

          // Score Indicator Ring
          Center(
            child: SizedBox(
              width: 100,
              height: 100,
              child: Stack(
                children: [
                  Positioned.fill(
                    child: CircularProgressIndicator(
                      value: _result!.pronunciationScore / 100,
                      strokeWidth: 8,
                      backgroundColor: AppTheme.backgroundColor,
                      color: resultColor,
                    ),
                  ),
                  Center(
                    child: Column(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        Text(
                          '${_result!.pronunciationScore}',
                          style: TextStyle(fontSize: 24, fontWeight: FontWeight.w900, color: resultColor),
                        ),
                        Text(
                          _result!.result.toUpperCase().replaceAll('_', ' '),
                          style: TextStyle(fontSize: 8, fontWeight: FontWeight.bold, color: Colors.grey.shade500),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 28),

          // Text Comparisons
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: AppTheme.backgroundColor,
              borderRadius: BorderRadius.circular(16),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  'EXPECTED PHRASE',
                  style: TextStyle(fontSize: 9, fontWeight: FontWeight.bold, color: AppTheme.primaryColor, letterSpacing: 1),
                ),
                const SizedBox(height: 4),
                Text(
                  _result!.targetText,
                  style: TextStyle(fontWeight: FontWeight.bold, color: AppTheme.textPrimary),
                ),
              ],
            ),
          ),
          const SizedBox(height: 12),
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: AppTheme.backgroundColor,
              borderRadius: BorderRadius.circular(16),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'TRANSCRIBED PHRASE',
                  style: TextStyle(fontSize: 9, fontWeight: FontWeight.bold, color: resultColor, letterSpacing: 1),
                ),
                const SizedBox(height: 4),
                Text(
                  _result!.recognizedText.isEmpty ? lang.getString('no_speech_recognized') : _result!.recognizedText,
                  style: TextStyle(fontWeight: FontWeight.bold, color: AppTheme.textPrimary),
                ),
              ],
            ),
          ),
          const SizedBox(height: 20),

          // Gemini Feedback
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: AppTheme.primaryColor.withValues(alpha: ThemeService().isDarkMode ? 0.1 : 0.03),
              borderRadius: BorderRadius.circular(16),
              border: Border.all(color: AppTheme.primaryColor.withValues(alpha: ThemeService().isDarkMode ? 0.3 : 0.1)),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Row(
                  children: [
                    Icon(Icons.auto_awesome_rounded, color: AppTheme.primaryColor, size: 14),
                    SizedBox(width: 6),
                    Text(
                      'AI COACHING FEEDBACK',
                      style: TextStyle(fontSize: 10, fontWeight: FontWeight.w900, color: AppTheme.primaryColor, letterSpacing: 0.5),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                Text(
                  _result!.aiFeedback,
                  style: TextStyle(fontSize: 13, height: 1.4, fontWeight: FontWeight.w600, color: AppTheme.textPrimary),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
