import 'data_timeline.dart';
import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'auth_service.dart';
import 'progress_api_service.dart';
import '../core/localization/target_language_service.dart';
import 'connectivity_service.dart';
import 'offline_queue_service.dart';
import 'progress_cache.dart';
import 'xp_level.dart';
import 'progress_epoch.dart';
import '../core/localization/target_language.dart';

class ProgressService extends ChangeNotifier {
  static final ProgressService _instance = ProgressService._internal();
  factory ProgressService() => _instance;
  ProgressService._internal();

  late SharedPreferences _prefs;
  final ProgressApiService _apiService = ProgressApiService();

  int _resetRevision = 0;
  int _requestRevision = 0;
  int _totalXp = 0;
  int _streak = 0;
  Set<String> _completedLessonIds = {};
  List<double> _weeklyActivity = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
  Map<String, int> _lessonScores = {};
  bool _cacheAvailable = false;
  Map<String, DateTime>? _completionDates;

  int? get todayCompletionCount {
    final dates = _completionDates;
    if (dates == null) return null;
    final today = DateTime.now();
    return dates.values.where((value) {
      final local = value.toLocal();
      return local.year == today.year && local.month == today.month && local.day == today.day;
    }).length;
  }
  /// Server completion dates for the current owner and language, or null when
  /// any completion lacks a date (the Progress screen then shows no history).
  Map<String, DateTime>? get completionDates {
    final dates = _completionDates;
    return dates == null ? null : Map.unmodifiable(dates);
  }

  Map<String, int> get lessonScores => Map.unmodifiable(_lessonScores);
  bool get hasAcknowledgedProgress => _cacheAvailable;

  int get totalXp => _totalXp;
  int get streak => _streak;
  int get completedLessonsCount => _completedLessonIds.length;
  Set<String> get completedLessonIds => _completedLessonIds;
  List<double> get weeklyActivity => _weeklyActivity;

  bool Function() _captureContext() {
    final reset = _resetRevision;
    final session = AuthService().captureSession();
    final language = TargetLanguageService().currentLanguage;
    final version = TargetLanguageService().languageVersion;
    return () =>
        reset == _resetRevision &&
        session.isDataCurrent &&
        TargetLanguageService().currentLanguage == language &&
        TargetLanguageService().languageVersion == version;
  }

  String get currentLevel => getLevelFromXp(_totalXp);

  static String getLevelFromXp(int xp) => XpLevels.levelFromXp(xp);

  // Scopes keys by authenticated identity (or local guest) and target language.
  String _getScopedKey(String suffix) {
    final auth = AuthService();
    final targetLang = TargetLanguageService();

    final userPart = auth.localStorageNamespace;

    // Language part
    String langPart = targetLang.currentLanguage;

    return 'progress_${userPart}_${langPart}_$suffix';
  }

  Future<void> init() async {
    _prefs = await SharedPreferences.getInstance();
    await reloadProgress();
    ConnectivityService().addListener(_onConnectivityChanged);
    AuthService().addListener(_onAuthChanged);
    DataTimeline().addListener(_onTimelineChanged);
  }

  void _onConnectivityChanged() {
    if (ConnectivityService().isOnline) {
      syncWithBackend();
    }
  }

  int _timelineRevision = -1;
  void _onTimelineChanged() {
    if (_timelineRevision == DataTimeline().revision) return;
    _timelineRevision = DataTimeline().revision;
    ++_requestRevision;
    reloadProgress();
  }

  void _onAuthChanged() {
    reloadProgress();
  }

  @override
  void dispose() {
    ConnectivityService().removeListener(_onConnectivityChanged);
    AuthService().removeListener(_onAuthChanged);
    DataTimeline().removeListener(_onTimelineChanged);
    super.dispose();
  }

  // Resets in-memory state and reloads from SharedPreferences for current user/language
  Future<void> reloadProgress() async {
    final isCurrent = _captureContext();
    final scopedKeys = {
      for (final suffix in [
        'totalXp',
        'streak',
        'completedLessonIds',
        'weeklyActivity'
      ])
        suffix: _getScopedKey(suffix),
    };
    // 1. Reset in-memory state
    _totalXp = 0;
    _streak = 0;
    _completedLessonIds = {};
    _lessonScores = {};
    _cacheAvailable = false;
    _completionDates = null;
    _weeklyActivity = [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];

    // 2. Load from scoped keys
    final legacyUserPart = AuthService().legacyRegisteredStorageNamespace;
    if (legacyUserPart != null) {
      final lang = TargetLanguageService().currentLanguage;
      for (final suffix in [
        'totalXp',
        'streak',
        'completedLessonIds',
        'weeklyActivity'
      ]) {
        if (!isCurrent()) return;
        final key = scopedKeys[suffix]!;
        final legacyKey = 'progress_${legacyUserPart}_${lang}_$suffix';
        if (!_prefs.containsKey(key)) {
          final value = _prefs.get(legacyKey);
          if (value is int) await _prefs.setInt(key, value);
          if (value is List<String>) await _prefs.setStringList(key, value);
        }
        // Retiring the old key prevents a later reset from restoring old data.
        if (!isCurrent()) return;
        if (_prefs.containsKey(key)) await _prefs.remove(legacyKey);
      }
    }
    // Another auth/language listener may have reloaded while migration yielded.
    if (!isCurrent()) return;
    await _refreshDisplay(isCurrent);
    if (!isCurrent()) return;
    final auth = AuthService();
    if (auth.token.isNotEmpty && ConnectivityService().isOnline) {
      syncWithBackend();
    }
  }

  Future<void> _refreshDisplay(bool Function() isCurrent) async {
    final owner = AuthService().localStorageNamespace;
    final language = TargetLanguageService().currentLanguage;
    await OfflineQueueService().preparePendingProgress(owner);
    if (!isCurrent()) return;
    final actions = await OfflineQueueService().getProgressActions();
    if (!isCurrent()) return;
    final base = ProgressSnapshot.read(_prefs, owner, language);
    final epoch = ProgressEpoch.read(_prefs, owner);
    final current = base.overlay(
        actions
            .where((a) =>
                DataTimeline().matchesCache(a.dataTimelineId) &&
                a.ownerNamespace == owner &&
                a.type == 'complete-lesson' &&
                a.payload['_lessonLanguageBound'] == true &&
                TargetLanguage.tryCode(a.payload['targetLanguage']) ==
                    language &&
                ProgressEpoch.valid(epoch) &&
                a.payload['progressEpoch'] == epoch)
            .map((a) => a.payload),
        reset: actions.any((a) =>
            DataTimeline().matchesCache(a.dataTimelineId) &&
            a.ownerNamespace == owner &&
            a.type == 'reset-progress' &&
            ProgressEpoch.valid(epoch) &&
            a.payload['expectedEpoch'] == epoch));
    _totalXp = current.totalXp;
    _streak = current.streak;
    _completedLessonIds = current.lessonIds;
    _weeklyActivity = current.activity;
    _lessonScores = current.lessonScores;
    _cacheAvailable = base.available;
    _completionDates = current.completionDates;
    notifyListeners();
  }

  Future<void> syncWithBackend() async {
    final auth = AuthService();
    final contextCurrent = _captureContext();
    final request = ++_requestRevision;
    bool isCurrent() => contextCurrent() && request == _requestRevision;
    final owner = auth.localStorageNamespace;
    final language = TargetLanguageService().currentLanguage;
    if (auth.token.isEmpty) return;
    final userId = auth.currentUserId.isNotEmpty
        ? auth.currentUserId
        : auth.currentUserEmail;
    final queue = OfflineQueueService();
    try {
      await queue.processQueue(userId, waitForActive: true);
      if (!isCurrent()) return;
      final revision = await queue.progressRevision(owner);
      if (!isCurrent()) return;
      final response = await _apiService.getProgress(userId, language);
      if (!isCurrent()) return;
      await queue.saveServerProgress(
          owner, language, revision, ProgressSnapshot.fromServer(response),
          isCurrent: isCurrent);
      if (!isCurrent()) return;
    } catch (e) {
      if (!isCurrent()) return;
      debugPrint('Progress sync failed: $e');
    }
    await _refreshDisplay(isCurrent);
  }

  Future<bool> completeLesson(String lessonId, int xpReward,
      {required String lessonLanguage, int score = 100}) async {
    final auth = AuthService();
    final session = auth.captureSession();
    final reset = _resetRevision;
    bool isCurrent() => session.isDataCurrent && reset == _resetRevision;
    final owner = auth.localStorageNamespace;
    final language = TargetLanguage.code(lessonLanguage);
    final lessonContext = _captureContext();
    if (language != TargetLanguageService().currentLanguage) {
      throw ArgumentError('Lesson language does not match the selected language');
    }
    final queue = OfflineQueueService();
    if (!ProgressSnapshot.validScore(score)) {
      throw ArgumentError.value(score, 'score');
    }
    final base = ProgressSnapshot.read(_prefs, owner, language);
    final knownScore = base.lessonScores[lessonId];
    // Persisted backend state may be stale (including a remote reset). Let the
    // authoritative max-score/deduplication path decide all backend retakes.
    if (auth.token.isEmpty &&
        base.available &&
        knownScore != null &&
        score <= knownScore) {
      return true;
    }
    String? operationId;
    if (auth.token.isNotEmpty) {
      final epoch = await queue.epochForNewProgress(owner);
      if (!isCurrent() || !lessonContext()) return false;
      operationId = queue.createOperationId();
      // Persist the score, reward and language before the first request. The
      // queue supplies the same operation ID on every ambiguous retry.
      await queue.pushAction(
          'complete-lesson',
          {
            'lessonId': lessonId,
            'score': score,
            'progressEpoch': epoch,
            'xpReward': xpReward,
            'targetLanguage': language,
            '_lessonLanguageBound': true,
          },
          ownerNamespace: owner, operationId: operationId);
    } else {
      await queue.modifyLocalProgress(
          owner,
          language,
          (base) => base.overlay([
                {'lessonId': lessonId, 'xpReward': xpReward, 'score': score}
              ], local: true));
    }
    if (!isCurrent()) return false;
    await _refreshDisplay(_captureContext());
    if (isCurrent() &&
        auth.token.isNotEmpty &&
        ConnectivityService().isOnline) {
      await syncWithBackend();
    }
    if (!isCurrent()) return false;
    if (operationId != null &&
        (await queue.getFailedActions()).any((action) => action.id == operationId)) {
      throw StateError('Lesson completion was rejected');
    }
    return operationId == null ||
        !(await queue.getQueue()).any((action) => action.id == operationId);
  }

  bool isLessonCompleted(String lessonId) {
    return _completedLessonIds.contains(lessonId);
  }

  Future<bool> resetProgress() async {
    ++_resetRevision;
    ++_requestRevision;
    final isCurrent = _captureContext();
    final auth = AuthService();
    final owner = auth.localStorageNamespace;
    final queue = OfflineQueueService();
    String? operationId;
    if (auth.token.isNotEmpty) {
      final epoch = await queue.epochForNewProgress(owner, forReset: true);
      if (!isCurrent()) return false;
      operationId = queue.createOperationId();
      await queue.pushAction(
          'reset-progress',
          {
            'expectedEpoch': epoch,
            'legacyOwnerNamespace': auth.legacyRegisteredStorageNamespace,
          },
          ownerNamespace: owner, operationId: operationId);
    } else {
      await ProgressSnapshot.resetOwner(_prefs, owner);
      final legacyOwner = auth.legacyRegisteredStorageNamespace;
      if (legacyOwner != null) {
        await ProgressSnapshot.resetOwner(_prefs, legacyOwner);
      }
    }
    if (!isCurrent()) return false;
    await _refreshDisplay(isCurrent);
    if (isCurrent() &&
        auth.token.isNotEmpty &&
        ConnectivityService().isOnline) {
      await syncWithBackend();
    }
    if (!isCurrent()) return false;
    if (operationId != null &&
        (await queue.getFailedActions()).any((action) => action.id == operationId)) {
      throw StateError('Progress reset was rejected');
    }
    return operationId == null ||
        !(await queue.getQueue()).any((action) => action.id == operationId);
  }
}
