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
import '../../core/routes/app_routes.dart';
import '../../core/theme/lugani_motion.dart';
import '../../core/theme/lugani_tokens.dart';
import '../../widgets/lugani_learning.dart';
import '../../models/flashcard.dart';
import '../../models/pronunciation_assessment_result.dart';

class PronunciationPracticeScreen extends StatefulWidget {
  const PronunciationPracticeScreen({super.key});

  @override
  State<PronunciationPracticeScreen> createState() =>
      _PronunciationPracticeScreenState();
}

class _PronunciationPracticeScreenState
    extends State<PronunciationPracticeScreen>
    with WidgetsBindingObserver {
  final FlutterTts _flutterTts = FlutterTts();
  final AudioRecorder _audioRecorder = AudioRecorder();
  AudioPlayer? _recordingPlayer;
  final PronunciationService _pronunciationService = PronunciationService();

  // State Variables
  String _sourceType = 'manual';
  String _targetText = '';
  String _nativeTranslation = '';

  List<Flashcard> _flashcards = [];
  String? _playback;
  Timer? _referenceTimeout;
  StreamSubscription<void>? _playbackComplete;
  final Stopwatch _clock = Stopwatch();
  Timer? _clockTicker;
  int _seconds = 0;
  bool _exitOpen = false;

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
    _flutterTts.setCompletionHandler(() => _finishPlayback('reference'));
    _flutterTts.setErrorHandler(
      (_) => _finishPlayback('reference', failed: true),
    );
    _setDailyPhrase();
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
    if (state == AppLifecycleState.hidden ||
        state == AppLifecycleState.paused ||
        state == AppLifecycleState.detached) {
      if (_isStarting || _isRecording || _isStopping) {
        setState(() {
          _discardRecording();
          _errorMessage = 'studio_interrupted';
        });
      } else if (_playback != null) {
        _stopPlayback();
      }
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
          await _playbackComplete?.cancel();
          await _recordingPlayer?.dispose();
        } finally {
          try {
            await _flutterTts.stop();
          } finally {
            SoundService().endMedia(_mediaFocus);
          }
        }
      }
    });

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
    if (_scopeSession.isDataCurrent &&
        _scopeLanguage == TargetLanguageService().languageVersion) {
      return;
    }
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
    _clockTicker?.cancel();
    _clock.stop();
    _seconds = 0;
    _referenceTimeout?.cancel();
    _playback = null;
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
          try {
            if (take != null) await take.discard();
          } finally {
            if (kIsWeb && path != null) revokePronunciationBlob(path);
            SoundService().endMedia(_mediaFocus);
          }
        }
      }
    });
  }

  void _setDailyPhrase() {
    final phrase = luganiDailyPhrase(
      TargetLanguageService().currentLanguage,
      'microphone',
    );
    _targetText = phrase.text;
    _nativeTranslation = phrase.translation;
    _sourceType = 'manual';
  }

  void _resetAssessment() {
    setState(() {
      _discardRecording();
      _setDailyPhrase();
    });
  }

  void _finishPlayback(String kind, {bool failed = false}) {
    if (!mounted || _playback != kind) return;
    _referenceTimeout?.cancel();
    SoundService().endMedia(_mediaFocus);
    setState(() {
      _playback = null;
      if (failed) {
        _errorMessage = kind == 'reference'
            ? 'studio_reference_error'
            : 'play_recording_failed';
      }
    });
  }

  void _stopPlayback() {
    _referenceTimeout?.cancel();
    setState(() => _playback = null);
    _runAudio(() async {
      try {
        await _flutterTts.stop();
        await _recordingPlayer?.stop();
      } finally {
        SoundService().endMedia(_mediaFocus);
      }
    });
  }

  void _speak({bool slow = false}) {
    if (_busy || ConnectivityService().isOffline) return;
    if (_playback != null) {
      final wasReference = _playback == 'reference';
      _stopPlayback();
      if (wasReference) return;
    }
    final generation = _generation;
    final text = _targetText;
    final locale = TargetLanguage.ttsLocale(
      TargetLanguageService().currentLanguage,
    );
    bool current() =>
        mounted &&
        generation == _generation &&
        _scopeSession.isDataCurrent &&
        _playback == 'reference';
    setState(() {
      _playback = 'reference';
      _errorMessage = null;
    });
    _runAudio(() async {
      try {
        if (!current()) return;
        await SoundService().beginMedia(_mediaFocus);
        await _flutterTts.setLanguage(locale);
        await _flutterTts.setSpeechRate(slow ? 0.32 : 0.46);
        if (!current()) return;
        _referenceTimeout = Timer(const Duration(seconds: 45), () {
          if (!current()) return;
          _stopPlayback();
          setState(() => _errorMessage = 'studio_reference_error');
        });
        await _flutterTts.speak(text);
      } catch (_) {
        if (current()) _finishPlayback('reference', failed: true);
      }
    });
  }

  void _startRecording() {
    if (_availability?.available != true ||
        _assessmentDisabled ||
        _isStarting ||
        _isRecording ||
        ConnectivityService().isOffline) {
      return;
    }
    setState(() {
      _discardRecording();
      _isStarting = true;
    });
    final generation = _generation;
    bool current() =>
        mounted && generation == _generation && _scopeSession.isDataCurrent;
    _runAudio(() async {
      PronunciationTake? take;
      try {
        if (!current()) return;
        await SoundService().beginMedia(_mediaFocus);
        if (!current()) return;
        final permitted = kIsWeb
            ? await _audioRecorder.hasPermission()
            : (await Permission.microphone.request()).isGranted;
        if (!current()) return;
        if (!permitted) {
          setState(() => _errorMessage = 'mic_permission_denied');
          return;
        }
        if (!kIsWeb) take = await PronunciationTake.create();
        if (!current()) return;
        await _audioRecorder.start(
          const RecordConfig(
            encoder: kIsWeb ? AudioEncoder.opus : AudioEncoder.aacLc,
            bitRate: 128000,
            sampleRate: 16000,
            numChannels: 1,
          ),
          path: take?.path ?? '',
        );
        _recorderActive = true;
        if (!current()) return;
        setState(() {
          _take = take;
          take = null;
          _isRecording = true;
        });
        _clock
          ..reset()
          ..start();
        _clockTicker = Timer.periodic(const Duration(milliseconds: 250), (_) {
          if (current() && _clock.elapsed.inSeconds != _seconds) {
            setState(() => _seconds = _clock.elapsed.inSeconds);
          }
        });
        _recordingTimer = Timer(const Duration(seconds: 20), _stopRecording);
      } catch (_) {
        if (current()) setState(() => _errorMessage = 'mic_not_supported');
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
          if (current()) {
            setState(() => _isStarting = false);
            if (!_isRecording) {
              SoundService().endMedia(_mediaFocus);
              unawaited(SoundService().feedback(LuganiFeedback.notification));
            }
          }
        }
      }
    });
  }

  void _stopRecording() {
    if (!_isRecording || _isStopping) return;
    setState(() => _isStopping = true);
    _clockTicker?.cancel();
    _clock.stop();
    _recordingTimer?.cancel();
    final generation = _generation;
    final take = _take;
    bool current() =>
        mounted && generation == _generation && _scopeSession.isDataCurrent;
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
            ? await File(recording).length()
            : null;
        if (!current()) return;
        if (path == null ||
            recording == null ||
            (length != null && (length == 0 || length > 10 * 1024 * 1024))) {
          throw const FormatException('Invalid recording');
        }
        setState(() {
          _recordPath = recording;
          _seconds = _clock.elapsed.inSeconds.clamp(0, 20);
        });
        SoundService().endMedia(_mediaFocus);
        unawaited(SoundService().feedback(LuganiFeedback.tap));
        blob = null;
      } catch (_) {
        if (current()) {
          setState(() {
            _discardRecording();
            _errorMessage = 'studio_failed';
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
    if (_recordPath == null ||
        _targetText.trim().isEmpty ||
        _isAssessing ||
        _assessmentDisabled ||
        _availability?.available != true ||
        ConnectivityService().isOffline) {
      return;
    }
    if (_playback != null) _stopPlayback();
    final session = AuthService().captureSession();
    final version = TargetLanguageService().languageVersion;
    final recording = _recordPath;
    final generation = _generation;
    bool stillCurrent() =>
        mounted &&
        session.isDataCurrent &&
        version == TargetLanguageService().languageVersion &&
        generation == _generation &&
        recording == _recordPath;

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
        nativeTranslation: _nativeTranslation.isNotEmpty
            ? _nativeTranslation
            : null,
        nativeLanguage: 'tr',
        sourceType: _sourceType,
      );

      if (stillCurrent()) {
        setState(() => _result = assessment);
        unawaited(
          SoundService().feedback(
            assessment.recognizedText.trim().isEmpty
                ? LuganiFeedback.notification
                : LuganiFeedback.confirm,
          ),
        );
      }
    } catch (e) {
      if (stillCurrent()) {
        setState(() {
          _assessmentDisabled =
              e is ApiException &&
              (e.code == 'FEATURE_DISABLED' || e.statusCode == 503);
          _errorMessage = _assessmentDisabled
              ? 'pronunciation_feedback_disabled'
              : e is ApiException && e.statusCode == 429
              ? 'practice_rate_limited'
              : 'studio_failed';
        });
      }
    } finally {
      if (stillCurrent()) setState(() => _isAssessing = false);
    }
  }

  bool get _collecting => _isRecording || _isStarting || _isStopping;
  bool get _busy => _collecting || _isAssessing;
  bool get _unsaved => _collecting || (_recordPath != null && _result == null);

  void _playRecording() {
    final path = _recordPath;
    if (path == null || _busy) return;
    if (_playback != null) {
      final wasTake = _playback == 'take';
      _stopPlayback();
      if (wasTake) return;
    }
    final generation = _generation;
    setState(() {
      _playback = 'take';
      _errorMessage = null;
    });
    _runAudio(() async {
      if (!mounted ||
          generation != _generation ||
          !_scopeSession.isDataCurrent ||
          _playback != 'take') {
        return;
      }
      try {
        await SoundService().beginMedia(_mediaFocus);
        if (!mounted || generation != _generation || _playback != 'take') {
          return;
        }
        final player = _recordingPlayer ??= AudioPlayer();
        _playbackComplete ??= player.onPlayerComplete.listen(
          (_) => _finishPlayback('take'),
        );
        await player.play(kIsWeb ? UrlSource(path) : DeviceFileSource(path));
      } catch (_) {
        if (generation == _generation) _finishPlayback('take', failed: true);
      }
    });
  }

  Future<void> _requestExit({bool toPractice = false}) async {
    if (_exitOpen) return;
    final navigator = Navigator.of(context);
    if (_unsaved) {
      final t = LanguageService().getString;
      _exitOpen = true;
      final leave = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: Text(t('studio_confirm_leave')),
          content: Text(t('studio_leave_body')),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: Text(t('studio_stay')),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(context, true),
              child: Text(t('studio_leave')),
            ),
          ],
        ),
      );
      _exitOpen = false;
      if (!mounted || leave != true) return;
    }
    setState(_discardRecording);
    final fromPractice =
        ModalRoute.of(context)?.settings.arguments == AppRoutes.practice;
    if (navigator.canPop() && (!toPractice || fromPractice)) {
      navigator.pop();
    } else {
      unawaited(navigator.pushReplacementNamed(AppRoutes.practice));
    }
  }

  Future<void> _choosePhrase() async {
    if (_playback != null) _stopPlayback();
    final session = _scopeSession;
    final language = _scopeLanguage;
    final phrase =
        await showDialog<({String text, String translation, String source})>(
          context: context,
          builder: (context) => _PhraseDialog(
            text: _targetText,
            translation: _nativeTranslation,
            source: _sourceType,
            flashcards: _flashcards,
            targetDirection: _direction,
          ),
        );
    if (phrase == null ||
        !mounted ||
        !session.isDataCurrent ||
        language != _scopeLanguage) {
      return;
    }
    if (phrase.text == _targetText &&
        phrase.translation == _nativeTranslation &&
        phrase.source == _sourceType) {
      return;
    }
    setState(() {
      _discardRecording();
      _targetText = phrase.text;
      _nativeTranslation = phrase.translation;
      _sourceType = phrase.source;
    });
  }

  static final _compactOutline = OutlinedButton.styleFrom(
    minimumSize: const Size(0, LuganiTokens.target),
    padding: const EdgeInsets.symmetric(horizontal: 12),
  );

  TextDirection get _direction =>
      TargetLanguageService().currentLanguage == 'ar'
      ? TextDirection.rtl
      : TextDirection.ltr;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: LanguageService(),
    builder: (context, _) {
      final t = LanguageService().getString;
      final offline = ConnectivityService().isOffline;
      final canRecord =
          !offline && _availability?.available == true && !_assessmentDisabled;
      final result = _result;
      final translation =
          TargetLanguageService().currentLanguage != 'en' ||
              LanguageService().currentLanguage == 'tr' ||
              _targetText !=
                  luganiDailyPhrase(
                    TargetLanguageService().currentLanguage,
                    'microphone',
                  ).text
          ? _nativeTranslation
          : '';
      final status = switch ((
        _isRecording,
        _isStarting,
        _isAssessing,
        _playback,
        _recordPath != null,
      )) {
        (true, _, _, _, _) => ('studio_recording', 'studio_recording_hint'),
        (_, true, _, _, _) => ('studio_permission', 'studio_private_hint'),
        (_, _, true, _, _) => ('studio_processing', 'studio_processing_hint'),
        (_, _, _, 'reference', _) => ('studio_listening', 'studio_ready_hint'),
        (_, _, _, 'take', _) => ('studio_playing', 'studio_recorded_hint'),
        (_, _, _, _, true) => ('studio_recorded', 'studio_recorded_hint'),
        _ => ('studio_ready', 'studio_ready_hint'),
      };

      return PopScope<void>(
        canPop: !_unsaved,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop) unawaited(_requestExit());
        },
        child: Scaffold(
          appBar: AppBar(
            automaticallyImplyLeading: false,
            leading: IconButton(
              tooltip: t('studio_return'),
              onPressed: () => _requestExit(),
              icon: const LuganiIcon('caret-left', directional: true),
            ),
            title: Text(t('practice_feature'), style: AppTheme.editorial(22)),
          ),
          body: SafeArea(
            top: false,
            child: Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 720),
                child: ListView(
                  keyboardDismissBehavior:
                      ScrollViewKeyboardDismissBehavior.onDrag,
                  padding: const EdgeInsets.fromLTRB(14, 4, 14, 24),
                  children: [
                    ClipRRect(
                      borderRadius: BorderRadius.circular(
                        LuganiTokens.panelRadius,
                      ),
                      child: DecoratedBox(
                        decoration: BoxDecoration(
                          color: AppTheme.surfaceColor,
                          border: Border.all(color: AppTheme.divider),
                          borderRadius: BorderRadius.circular(
                            LuganiTokens.panelRadius,
                          ),
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            Padding(
                              padding: const EdgeInsets.fromLTRB(
                                16,
                                18,
                                16,
                                15,
                              ),
                              child: Column(
                                children: [
                                  Text(
                                    t('studio_prompt'),
                                    style: TextStyle(
                                      color: AppTheme.action,
                                      fontWeight: FontWeight.w800,
                                    ),
                                  ),
                                  const SizedBox(height: 7),
                                  Text(
                                    _targetText,
                                    textDirection: _direction,
                                    textAlign: TextAlign.center,
                                    style: AppTheme.editorial(29),
                                  ),
                                  if (translation.isNotEmpty) ...[
                                    const SizedBox(height: 5),
                                    Text(
                                      translation,
                                      textAlign: TextAlign.center,
                                      style: TextStyle(
                                        color: AppTheme.textSecondary,
                                      ),
                                    ),
                                  ],
                                  const SizedBox(height: 12),
                                  Wrap(
                                    alignment: WrapAlignment.center,
                                    spacing: 7,
                                    runSpacing: 2,
                                    children: [
                                      OutlinedButton.icon(
                                        style: _compactOutline,
                                        onPressed: _busy || offline
                                            ? null
                                            : _speak,
                                        icon: LuganiIcon(
                                          _playback == 'reference'
                                              ? 'x'
                                              : 'speaker-high',
                                          size: 17,
                                        ),
                                        label: Text(
                                          t(
                                            _playback == 'reference'
                                                ? 'stop'
                                                : 'studio_reference',
                                          ),
                                        ),
                                      ),
                                      OutlinedButton(
                                        style: _compactOutline,
                                        onPressed:
                                            _busy ||
                                                offline ||
                                                _playback == 'reference'
                                            ? null
                                            : () => _speak(slow: true),
                                        child: Text(t('studio_slow')),
                                      ),
                                      TextButton.icon(
                                        onPressed: _busy ? null : _choosePhrase,
                                        icon: const LuganiIcon(
                                          'pencil-line',
                                          size: 17,
                                        ),
                                        label: Text(t('studio_edit')),
                                      ),
                                    ],
                                  ),
                                ],
                              ),
                            ),
                            if (result == null) ...[
                              Divider(height: 1, color: AppTheme.divider),
                              Padding(
                                padding: const EdgeInsets.fromLTRB(
                                  12,
                                  14,
                                  12,
                                  18,
                                ),
                                child: Column(
                                  children: [
                                    _StudioDial(
                                      recording: _isRecording,
                                      hasTake: _recordPath != null,
                                      processing: _isAssessing,
                                      label: t(
                                        _isRecording
                                            ? 'studio_stop'
                                            : 'studio_record',
                                      ),
                                      onPressed: _isRecording && !_isStopping
                                          ? _stopRecording
                                          : !_busy &&
                                                canRecord &&
                                                _recordPath == null
                                          ? _startRecording
                                          : null,
                                    ),
                                    const SizedBox(height: 6),
                                    AnimatedSwitcher(
                                      duration: LuganiMotion.duration(
                                        context,
                                        LuganiMotion.component,
                                      ),
                                      child: Semantics(
                                        key: ValueKey(status.$1),
                                        liveRegion: true,
                                        child: Column(
                                          children: [
                                            Text(
                                              t(status.$1),
                                              textAlign: TextAlign.center,
                                              style: AppTheme.editorial(20),
                                            ),
                                            const SizedBox(height: 2),
                                            Text(
                                              t(status.$2),
                                              textAlign: TextAlign.center,
                                              style: TextStyle(
                                                color: AppTheme.textSecondary,
                                                fontSize: 13,
                                              ),
                                            ),
                                          ],
                                        ),
                                      ),
                                    ),
                                    if (_isRecording || _recordPath != null)
                                      Padding(
                                        padding: const EdgeInsets.only(top: 6),
                                        child: Text(
                                          '0:${_seconds.toString().padLeft(2, '0')}${_isRecording ? ' / 0:20' : ''}',
                                          textDirection: TextDirection.ltr,
                                          style: TextStyle(
                                            color: AppTheme.action,
                                            fontWeight: FontWeight.w800,
                                          ),
                                        ),
                                      ),
                                    if (_isStarting || _isRecording)
                                      TextButton(
                                        onPressed: () =>
                                            setState(_discardRecording),
                                        child: Text(t('studio_cancel')),
                                      ),
                                    if (_recordPath != null) ...[
                                      const SizedBox(height: 8),
                                      Wrap(
                                        alignment: WrapAlignment.center,
                                        spacing: 7,
                                        runSpacing: 3,
                                        children: [
                                          OutlinedButton(
                                            style: _compactOutline,
                                            onPressed: _busy
                                                ? null
                                                : _playRecording,
                                            child: Text(
                                              t(
                                                _playback == 'take'
                                                    ? 'stop'
                                                    : 'studio_replay',
                                              ),
                                            ),
                                          ),
                                          OutlinedButton(
                                            style: _compactOutline,
                                            onPressed: _busy
                                                ? null
                                                : _retryTake,
                                            child: Text(t('studio_try')),
                                          ),
                                          FilledButton(
                                            onPressed: canRecord && !_busy
                                                ? _submitForAssessment
                                                : null,
                                            child: Text(t('studio_analyze')),
                                          ),
                                        ],
                                      ),
                                    ],
                                  ],
                                ),
                              ),
                            ],
                            if (offline)
                              _StudioNotice(message: t('offline_only_desc'))
                            else if (!canRecord)
                              _StudioNotice(
                                message: t(
                                  _availability == null
                                      ? 'loading'
                                      : 'pronunciation_feedback_disabled',
                                ),
                                retry: _availability == null
                                    ? null
                                    : _checkAvailability,
                              ),
                            if (_errorMessage case final message?)
                              _StudioNotice(message: t(message)),
                          ],
                        ),
                      ),
                    ),
                    if (result != null) ...[
                      const SizedBox(height: 12),
                      LuganiEntrance(
                        duration: LuganiMotion.celebration,
                        child: _buildResult(result, t),
                      ),
                    ],
                    const SizedBox(height: 5),
                    ExpansionTile(
                      tilePadding: const EdgeInsets.symmetric(horizontal: 7),
                      title: Text(
                        t('studio_privacy'),
                        style: const TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                      expansionAnimationStyle: AnimationStyle(
                        duration: LuganiMotion.duration(
                          context,
                          LuganiMotion.disclosure,
                        ),
                      ),
                      childrenPadding: const EdgeInsets.all(8),
                      children: [
                        Text(
                          "${t('studio_local')}. ${t('pronunciation_privacy')} ${_availability?.externalFeedback == true ? t('pronunciation_external_feedback') : ''}",
                          style: TextStyle(
                            color: AppTheme.textSecondary,
                            fontSize: 12,
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      );
    },
  );

  void _retryTake() {
    setState(_discardRecording);
    unawaited(SoundService().feedback(LuganiFeedback.select));
  }

  Widget _buildResult(
    PronunciationAssessmentResult result,
    String Function(String) t,
  ) {
    final hasSpeech = result.recognizedText.trim().isNotEmpty;
    final title = t(hasSpeech ? 'studio_finished' : 'no_speech_recognized');
    final simulated = result.provider == 'simulation';
    const simulationLabel = 'Simulated feedback · Development fixture';
    return Card(
      margin: EdgeInsets.zero,
      child: Padding(
        padding: const EdgeInsets.all(15),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                if (hasSpeech) ...[
                  Semantics(
                    label:
                        '${t('transcript_match')} ${result.pronunciationScore}%',
                    excludeSemantics: true,
                    child: SizedBox.square(
                      dimension: 64,
                      child: Stack(
                        fit: StackFit.expand,
                        children: [
                          TweenAnimationBuilder<double>(
                            tween: Tween(
                              begin: 0,
                              end: (result.pronunciationScore / 100)
                                  .clamp(0, 1)
                                  .toDouble(),
                            ),
                            duration: LuganiMotion.duration(
                              context,
                              LuganiMotion.celebration,
                            ),
                            builder: (context, value, _) =>
                                CircularProgressIndicator(
                                  value: value,
                                  strokeWidth: 5,
                                  strokeCap: StrokeCap.round,
                                  color: AppTheme.success,
                                  backgroundColor: LuganiTokens.of(
                                    context,
                                  ).track,
                                ),
                          ),
                          Center(
                            child: Text(
                              '${result.pronunciationScore}%',
                              style: AppTheme.editorial(17),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(width: 13),
                ],
                Expanded(
                  child: Semantics(
                    liveRegion: true,
                    header: true,
                    container: true,
                    label: simulated ? '$title. $simulationLabel' : title,
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(title, style: AppTheme.editorial(22)),
                        if (hasSpeech)
                          Text(
                            t('transcript_match'),
                            style: TextStyle(color: AppTheme.textSecondary),
                          ),
                        Text(
                          "${t('studio_take_duration')} 0:${_seconds.toString().padLeft(2, '0')}",
                          style: TextStyle(color: AppTheme.textSecondary),
                        ),
                        if (simulated) const Text(simulationLabel),
                      ],
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 11),
            for (final (label, value) in [
              ('studio_expected', result.targetText),
              ('studio_recognized', hasSpeech ? result.recognizedText : '—'),
            ])
              Container(
                margin: const EdgeInsets.only(bottom: 6),
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  color: AppTheme.backgroundColor,
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(
                      t(label),
                      style: TextStyle(
                        color: AppTheme.textSecondary,
                        fontSize: 12,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    Text(value, textDirection: _direction),
                  ],
                ),
              ),
            if (result.aiFeedback.trim().isNotEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 5),
                child: Text(result.aiFeedback),
              ),
            Wrap(
              spacing: 7,
              runSpacing: 3,
              children: [
                OutlinedButton(
                  style: _compactOutline,
                  onPressed: _playRecording,
                  child: Text(
                    t(_playback == 'take' ? 'stop' : 'studio_replay'),
                  ),
                ),
                OutlinedButton(
                  style: _compactOutline,
                  onPressed: _retryTake,
                  child: Text(t('studio_try')),
                ),
                FilledButton(
                  onPressed: () => _requestExit(toPractice: true),
                  child: Text(t('studio_return')),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _StudioNotice extends StatelessWidget {
  const _StudioNotice({required this.message, this.retry});
  final String message;
  final VoidCallback? retry;

  @override
  Widget build(BuildContext context) => Semantics(
    liveRegion: true,
    child: ColoredBox(
      color: AppTheme.warningSurface,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 7),
        child: Row(
          children: [
            LuganiIcon('microphone', size: 17, color: AppTheme.warning),
            const SizedBox(width: 8),
            Expanded(
              child: Text(message, style: const TextStyle(fontSize: 13)),
            ),
            if (retry != null)
              TextButton(
                onPressed: retry,
                child: Text(LanguageService().getString('retry')),
              ),
          ],
        ),
      ),
    ),
  );
}

class _StudioDial extends StatefulWidget {
  const _StudioDial({
    required this.recording,
    required this.hasTake,
    required this.processing,
    required this.label,
    required this.onPressed,
  });
  final bool recording, hasTake, processing;
  final String label;
  final VoidCallback? onPressed;

  @override
  State<_StudioDial> createState() => _StudioDialState();
}

class _StudioDialState extends State<_StudioDial>
    with SingleTickerProviderStateMixin {
  late final AnimationController _ring = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1800),
  );

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _syncAnimation();
  }

  @override
  void didUpdateWidget(covariant _StudioDial oldWidget) {
    super.didUpdateWidget(oldWidget);
    _syncAnimation();
  }

  void _syncAnimation() {
    if (widget.recording &&
        TickerMode.valuesOf(context).enabled &&
        !MediaQuery.disableAnimationsOf(context)) {
      if (!_ring.isAnimating) _ring.repeat(reverse: true);
    } else {
      _ring.reset();
    }
  }

  @override
  void dispose() {
    _ring.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final accent = widget.recording ? AppTheme.error : AppTheme.action;
    return SizedBox.square(
      dimension: 130,
      child: Stack(
        alignment: Alignment.center,
        children: [
          CustomPaint(
            size: const Size.square(130),
            painter: _StudioRings(_ring, accent, widget.processing),
          ),
          AnimatedContainer(
            duration: LuganiMotion.duration(context, LuganiMotion.component),
            width: 82,
            height: 82,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: widget.recording
                  ? AppTheme.errorSurface
                  : widget.onPressed != null
                  ? AppTheme.actionFill
                  : LuganiTokens.of(context).hero,
            ),
            child: IconButton(
              tooltip: widget.label,
              onPressed: widget.onPressed,
              icon: widget.recording
                  ? Container(
                      width: 23,
                      height: 23,
                      decoration: BoxDecoration(
                        color: AppTheme.error,
                        borderRadius: BorderRadius.circular(4),
                      ),
                    )
                  : LuganiIcon(
                      widget.hasTake ? 'speaker-high' : 'microphone',
                      size: 34,
                      color: widget.onPressed != null ? AppTheme.ink : accent,
                    ),
            ),
          ),
        ],
      ),
    );
  }
}

class _StudioRings extends CustomPainter {
  _StudioRings(this.animation, this.color, this.processing)
    : super(repaint: animation);
  final Animation<double> animation;
  final Color color;
  final bool processing;

  @override
  void paint(Canvas canvas, Size size) {
    final center = size.center(Offset.zero);
    final spread = Curves.easeInOut.transform(animation.value) * 5;
    final paint = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1;
    canvas.drawCircle(
      center,
      48 + spread,
      paint..color = color.withValues(alpha: .43),
    );
    canvas.drawCircle(
      center,
      58 + spread,
      paint..color = color.withValues(alpha: .23),
    );
    if (processing) {
      canvas.drawArc(
        Rect.fromCircle(center: center, radius: 58),
        -1.57,
        1.57,
        false,
        paint
          ..color = color
          ..strokeWidth = 2,
      );
    }
  }

  @override
  bool shouldRepaint(covariant _StudioRings oldDelegate) =>
      oldDelegate.color != color ||
      oldDelegate.processing != processing ||
      oldDelegate.animation != animation;
}

class _PhraseDialog extends StatefulWidget {
  const _PhraseDialog({
    required this.text,
    required this.translation,
    required this.source,
    required this.flashcards,
    required this.targetDirection,
  });
  final String text, translation, source;
  final List<Flashcard> flashcards;
  final TextDirection targetDirection;

  @override
  State<_PhraseDialog> createState() => _PhraseDialogState();
}

class _PhraseDialogState extends State<_PhraseDialog> {
  late final _text = TextEditingController(text: widget.text);
  late final _translation = TextEditingController(text: widget.translation);
  late String _source = widget.source;

  @override
  void dispose() {
    _text.dispose();
    _translation.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final t = LanguageService().getString;
    return AlertDialog(
      scrollable: true,
      title: Text(t('studio_edit')),
      content: SizedBox(
        width: 430,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(t('studio_edit_hint')),
            const SizedBox(height: 12),
            TextField(
              controller: _text,
              textDirection: widget.targetDirection,
              decoration: InputDecoration(labelText: t('target_sentence')),
              maxLength: 1000,
              maxLines: 3,
              onChanged: (_) => setState(() => _source = 'manual'),
            ),
            TextField(
              controller: _translation,
              maxLength: 1000,
              decoration: InputDecoration(labelText: t('translation_optional')),
            ),
            const SizedBox(height: 7),
            if (widget.flashcards.isEmpty)
              Text(
                t('no_flashcards_available'),
                style: TextStyle(color: AppTheme.textSecondary, fontSize: 13),
              )
            else
              DropdownButtonFormField<Flashcard>(
                isExpanded: true,
                decoration: InputDecoration(labelText: t('flashcards')),
                hint: Text(
                  t('select_flashcard_word'),
                  overflow: TextOverflow.ellipsis,
                ),
                items: widget.flashcards
                    .map(
                      (card) => DropdownMenuItem(
                        value: card,
                        child: Text(
                          card.targetWord,
                          textDirection: widget.targetDirection,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    )
                    .toList(),
                onChanged: (card) {
                  if (card == null) return;
                  setState(() {
                    _text.text = card.targetWord;
                    _translation.text = card.turkishTranslation;
                    _source = 'flashcard';
                  });
                },
              ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: Text(t('cancel')),
        ),
        FilledButton(
          onPressed: _text.text.trim().isEmpty
              ? null
              : () => Navigator.pop(context, (
                  text: _text.text.trim(),
                  translation: _translation.text.trim(),
                  source: _source,
                )),
          child: Text(t('studio_finish_edit')),
        ),
      ],
    );
  }
}
