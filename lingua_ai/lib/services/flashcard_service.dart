import 'data_timeline.dart';
import 'client_compatibility.dart';
import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'auth_service.dart';
import 'flashcard_api_service.dart';
import 'srs_calculator.dart';
import '../models/flashcard.dart';
import '../core/localization/target_language_service.dart';
import 'connectivity_service.dart';
import 'offline_queue_service.dart';

class FlashcardService extends ChangeNotifier {
  static final FlashcardService _instance = FlashcardService._internal();
  factory FlashcardService() => _instance;
  FlashcardService._internal();

  late SharedPreferences _prefs;
  final FlashcardApiService _apiService = FlashcardApiService();

  List<Flashcard> _cards = [];
  Set<String> _pendingReviewIds = {};
  bool _syncFailed = false;
  bool get syncFailed => _syncFailed;

  bool Function() _captureContext() {
    final session = AuthService().captureSession();
    final language = TargetLanguageService().currentLanguage;
    final version = TargetLanguageService().languageVersion;
    return () => session.isDataCurrent &&
        TargetLanguageService().currentLanguage == language &&
        TargetLanguageService().languageVersion == version;
  }

  List<Flashcard> get allCards {
    final currentLang = TargetLanguageService().currentLanguage;
    final fullName = TargetLanguageService.toFullName(currentLang).toLowerCase();
    final shortName = currentLang.toLowerCase();

    return _cards.where((card) {
      final cardLang = card.targetLanguage.toLowerCase();
      return cardLang == shortName || cardLang == fullName;
    }).toList();
  }

  List<Flashcard> get dueCards {
    final now = DateTime.now();
    return allCards.where((card) =>
        !_pendingReviewIds.contains(card.id) &&
        !card.nextReviewDate.isAfter(now)).toList();
  }

  void _setPendingReviews(Iterable<OfflineQueueAction> actions) {
    _pendingReviewIds = {
        for (final action in actions)
          if (action.type == 'review-flashcard' &&
              DataTimeline().matchesCache(action.dataTimelineId) &&
              action.payload['id'] is String)
            action.payload['id'] as String,
    };
  }

  String _getScopedKey(String suffix) {
    final auth = AuthService();
    final targetLang = TargetLanguageService();

    final userPart = auth.localStorageNamespace;

    String langPart = targetLang.currentLanguage;
    final key = 'flashcards_${userPart}_${langPart}_$suffix';
    return userPart == 'local_guest' ? key : DataTimeline().cacheKey(key);
  }

  Future<void> init() async {
    _prefs = await SharedPreferences.getInstance();
    await reloadFlashcards();
    
    // Set up listener to reload flashcards when authentication state or language changes
    AuthService().addListener(_onAuthChanged);
    DataTimeline().addListener(_onTimelineChanged);
    TargetLanguageService().addListener(_onLanguageChanged);
    ConnectivityService().addListener(_onConnectivityChanged);
  }

  int _timelineRevision = -1;
  void _onTimelineChanged() {
    if (_timelineRevision == DataTimeline().revision) return;
    _timelineRevision = DataTimeline().revision;
    _cards = [];
    notifyListeners();
    reloadFlashcards();
  }

  void _onAuthChanged() {
    reloadFlashcards();
  }

  void _onLanguageChanged() {
    reloadFlashcards();
  }

  void _onConnectivityChanged() {
    if (ConnectivityService().isOnline) {
      syncWithBackend();
    }
  }

  @override
  void dispose() {
    AuthService().removeListener(_onAuthChanged);
    DataTimeline().removeListener(_onTimelineChanged);
    TargetLanguageService().removeListener(_onLanguageChanged);
    ConnectivityService().removeListener(_onConnectivityChanged);
    super.dispose();
  }

  Future<void> reloadFlashcards({bool waitForRemote = false}) async {
    final isCurrent = _captureContext();
    final key = _getScopedKey('list');
    _cards = [];
    _pendingReviewIds = {};
    _syncFailed = false;
    final legacyUserPart = AuthService().legacyRegisteredStorageNamespace;
    if (legacyUserPart != null && AuthService().localStorageNamespace == 'local_guest') {
      final lang = TargetLanguageService().currentLanguage;
      final legacyKey = 'flashcards_${legacyUserPart}_${lang}_list';
      if (!_prefs.containsKey(key)) {
        final legacyJson = _prefs.getString(legacyKey);
        if (legacyJson != null) await _prefs.setString(key, legacyJson);
      }
      if (!isCurrent()) return;
      if (_prefs.containsKey(key)) await _prefs.remove(legacyKey);
    }
    if (!isCurrent()) return;
    final savedJson = _prefs.getString(key);
    if (savedJson != null) {
      try {
        final List decoded = json.decode(savedJson);
        _cards = decoded.map((item) => Flashcard.fromJson(item)).toList();
      } catch (e) {
        debugPrint('Error decoding cached flashcards: $e');
      }
    }
    final auth = AuthService();
    if (auth.localStorageNamespace != 'local_guest' && auth.token.isNotEmpty &&
        ConnectivityService().isOnline) {
      final sync = syncWithBackend();
      if (waitForRemote) await sync;
    } else {
      if (auth.localStorageNamespace != 'local_guest' && auth.token.isNotEmpty) {
        try {
          final actions = await OfflineQueueService().getQueue();
          if (!isCurrent()) return;
          _setPendingReviews(actions);
        } catch (_) {
          // The durable queue continues to own recovery for unreadable work.
        }
      }
      notifyListeners();
    }
  }

  Future<void> _saveLocal() async {
    final isCurrent = _captureContext();
    final key = _getScopedKey('list');
    final serialized = json.encode(_cards.map((c) => c.toJson()).toList());
    if (!await _prefs.setString(key, serialized)) {
      throw StateError('Flashcard cache could not be saved');
    }
    if (isCurrent()) notifyListeners();
  }

  Future<void> syncWithBackend() async {
    final auth = AuthService();
    final isCurrent = _captureContext();
    final language = TargetLanguageService().currentLanguage;
    if (auth.localStorageNamespace == 'local_guest' || auth.token.isEmpty) return;

    final userId = auth.currentUserId.isNotEmpty ? auth.currentUserId : auth.currentUserEmail;

    // 1. Drain the offline queue first
    final drained = await OfflineQueueService().processQueue(userId);
    if (!isCurrent()) return;
    if (!drained) {
      final actions = await OfflineQueueService().getQueue();
      if (!isCurrent()) return;
      _setPendingReviews(actions);
      if (actions.any((a) => DataTimeline().matchesCache(a.dataTimelineId))) return;
    } else {
      _pendingReviewIds = {};
    }
    if (!isCurrent()) return;

    if (ConnectivityService().isOffline) {
      debugPrint('FlashcardService: Offline, skipping backend fetch.');
      return;
    }

    try {
      final backendCards = await _apiService.getAllCards(
        targetLanguage: language,
      );
      if (!isCurrent()) return;
      _cards = backendCards;
      _syncFailed = false;
      await _saveLocal();
    } catch (_) {
      if (!isCurrent()) return;
      _syncFailed = true;
      notifyListeners(); // Ensure UI still refreshes with cached state
    }
  }

  Future<void> createFlashcard(
    String targetWord,
    String turkishTranslation, {
    String? exampleSentence,
    String? note,
  }) async {
    final auth = AuthService();
    if (auth.localStorageNamespace != 'local_guest') ClientCompatibility().ensureMutationAllowed();
    final isCurrent = _captureContext();
    final operationId = OfflineQueueService().createOperationId();
    final userId = auth.currentUserId.isNotEmpty ? auth.currentUserId : auth.currentUserEmail;
    final ownerNamespace = auth.localStorageNamespace;
    final targetLang = TargetLanguageService().currentLanguage;
    final localId = 'local_${DateTime.now().microsecondsSinceEpoch}';

    if (ownerNamespace != 'local_guest' && auth.token.isNotEmpty) {
      await OfflineQueueService().pushAction('create-flashcard', {
        'tempId': localId, 'userId': userId, 'targetWord': targetWord,
        'turkishTranslation': turkishTranslation, 'targetLanguage': targetLang,
        'exampleSentence': exampleSentence, 'note': note,
      }, ownerNamespace: ownerNamespace, operationId: operationId);
      if (!isCurrent()) return;
      await _createLocalCard(userId, targetWord, turkishTranslation, targetLang,
          exampleSentence, note, localId: localId);
      if (ConnectivityService().isOnline) await syncWithBackend();
    } else {
      await _createLocalCard(userId, targetWord, turkishTranslation, targetLang,
          exampleSentence, note, localId: localId);
    }
  }

  Future<void> _createLocalCard(
    String userId,
    String targetWord,
    String turkishTranslation,
    String targetLang,
    String? exampleSentence,
    String? note, {
    String? localId,
  }) async {
    final finalId = localId ?? 'local_${DateTime.now().microsecondsSinceEpoch}';
    final newCard = Flashcard(
      id: finalId,
      userId: userId,
      targetWord: targetWord,
      turkishTranslation: turkishTranslation,
      targetLanguage: targetLang,
      exampleSentence: exampleSentence,
      note: note,
      interval: 0,
      easinessFactor: 2.5,
      nextReviewDate: DateTime.now(),
      reviewCount: 0,
      history: [],
      aiContext: FlashcardAiContext(
        sentences: exampleSentence != null && exampleSentence.isNotEmpty ? [exampleSentence] : ['Local example sentence.'],
        mnemonic: note != null && note.isNotEmpty ? note : 'Local association.',
      ),
    );
    _cards.add(newCard);
    await _saveLocal();
  }

  Future<void> updateFlashcard(
    String cardId,
    String targetWord,
    String turkishTranslation, {
    String? exampleSentence,
    String? note,
  }) async {
    final auth = AuthService();
    if (auth.localStorageNamespace != 'local_guest') ClientCompatibility().ensureMutationAllowed();
    final isCurrent = _captureContext();
    final operationId = OfflineQueueService().createOperationId();
    final isLocal = cardId.startsWith('local_') || auth.localStorageNamespace == 'local_guest' || auth.token.isEmpty;
    final ownerNamespace = auth.localStorageNamespace;
    final targetLang = TargetLanguageService().currentLanguage;
    final payload = <String, dynamic>{
      'id': cardId, 'targetWord': targetWord,
      'turkishTranslation': turkishTranslation, 'targetLanguage': targetLang,
      if (exampleSentence != null) 'exampleSentence': exampleSentence,
      if (note != null) 'note': note,
    };

    if (cardId.startsWith('local_')) {
      final pending = await OfflineQueueService().mutatePendingCard('update-flashcard', payload,
          ownerNamespace: ownerNamespace);
      if (!isCurrent()) return;
      if (pending) {
        await _updateLocalCard(cardId, targetWord, turkishTranslation, targetLang, exampleSentence, note);
        return;
      }
    }

    if (!isLocal) {
      await OfflineQueueService().pushAction('update-flashcard', payload,
          ownerNamespace: ownerNamespace, operationId: operationId);
      if (!isCurrent()) return;
      await _updateLocalCard(cardId, targetWord, turkishTranslation, targetLang, exampleSentence, note);
      if (ConnectivityService().isOnline) await syncWithBackend();
      return;
    }

    // Local update
    await _updateLocalCard(cardId, targetWord, turkishTranslation, targetLang, exampleSentence, note);
  }

  Future<void> _updateLocalCard(
    String cardId,
    String targetWord,
    String turkishTranslation,
    String targetLang,
    String? exampleSentence,
    String? note,
  ) async {
    final index = _cards.indexWhere((c) => c.id == cardId);
    if (index != -1) {
      final oldCard = _cards[index];
      _cards[index] = oldCard.copyWith(
        targetWord: targetWord,
        turkishTranslation: turkishTranslation,
        targetLanguage: targetLang,
        exampleSentence: exampleSentence,
        note: note,
      );
      await _saveLocal();
    }
  }

  Future<void> deleteFlashcard(String cardId) async {
    final auth = AuthService();
    if (auth.localStorageNamespace != 'local_guest') ClientCompatibility().ensureMutationAllowed();
    final isCurrent = _captureContext();
    final operationId = OfflineQueueService().createOperationId();
    final ownerNamespace = auth.localStorageNamespace;
    final isLocal = cardId.startsWith('local_') || ownerNamespace == 'local_guest' || auth.token.isEmpty;

    if (cardId.startsWith('local_')) {
      final pending = await OfflineQueueService().mutatePendingCard('delete-flashcard',
        {'id': cardId}, ownerNamespace: ownerNamespace);
      if (!isCurrent()) return;
      if (pending) { await _deleteLocalCard(cardId); return; }
    }

    if (!isLocal) {
      await OfflineQueueService().pushAction('delete-flashcard', {'id': cardId},
          ownerNamespace: ownerNamespace, operationId: operationId);
      if (!isCurrent()) return;
      await _deleteLocalCard(cardId);
      if (ConnectivityService().isOnline) await syncWithBackend();
      return;
    }

    // Local delete
    await _deleteLocalCard(cardId);
  }

  Future<void> _deleteLocalCard(String cardId) async {
    _cards.removeWhere((c) => c.id == cardId);
    await _saveLocal();
  }

  Future<bool> reviewCard(Flashcard card, int score) async {
    final auth = AuthService();
    if (auth.localStorageNamespace != 'local_guest') ClientCompatibility().ensureMutationAllowed();
    final isCurrent = _captureContext();
    final operationId = OfflineQueueService().createOperationId();
    final ownerNamespace = auth.localStorageNamespace;
    final isLocal = card.id.startsWith('local_') || ownerNamespace == 'local_guest' || auth.token.isEmpty;
    final payload = {
      'id': card.id,
      'score': score,
      'expectedRevision': card.reviewRevision,
    };

    if (card.id.startsWith('local_')) {
      final pending = await OfflineQueueService().mutatePendingCard('review-flashcard',
        payload, ownerNamespace: ownerNamespace);
      if (!isCurrent()) return false;
      if (pending) {
        _pendingReviewIds.add(card.id);
        await _reviewLocalCard(card, score);
        return false;
      }
    }

    if (!isLocal) {
      final queue = OfflineQueueService();
      await queue.pushAction('review-flashcard', {...payload, 'schedulingState': card.toJson()},
          ownerNamespace: ownerNamespace, operationId: operationId);
      if (!isCurrent()) return false;
      _pendingReviewIds.add(card.id);
      await _reviewLocalCard(card, score);
      if (ConnectivityService().isOnline) await syncWithBackend();
      if (!isCurrent()) return false;
      if ((await queue.getFailedActions()).any((action) => action.id == operationId)) {
        throw StateError('Flashcard review was rejected');
      }
      return !(await queue.getQueue()).any((action) => action.id == operationId);
    }

    // Local review calculation
    await _reviewLocalCard(card, score);
    return true;
  }

  Future<void> _reviewLocalCard(Flashcard card, int score) async {
    final srsResult = SrsCalculator.calculate(card.easinessFactor, card.interval, score);
    final historyItem = FlashcardHistory(date: DateTime.now(), score: score);
    final updatedCard = card.copyWith(
      interval: srsResult.newInterval,
      easinessFactor: srsResult.newEf,
      nextReviewDate: srsResult.nextReviewDate,
      reviewCount: card.reviewCount + 1,
      history: [...card.history, historyItem],
    );

    final index = _cards.indexWhere((c) => c.id == card.id);
    if (index != -1) {
      _cards[index] = updatedCard;
    } else {
      _cards.add(updatedCard);
    }
    await _saveLocal();
  }
}
