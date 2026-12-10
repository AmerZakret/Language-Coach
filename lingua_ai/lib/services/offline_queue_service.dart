import 'data_timeline.dart';
import '../core/config/client_protocol.dart';
import 'client_compatibility.dart';
import 'dart:async';
import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'progress_api_service.dart';
import 'flashcard_api_service.dart';
import 'auth_service.dart';
import 'api_response.dart';
import 'progress_cache.dart';
import 'progress_epoch.dart';
import 'sync_storage.dart';
import '../core/localization/target_language.dart';
import 'sync_retry_policy.dart';
import 'package:http/http.dart' as http;

class OfflineQueueAction {
  bool get reconciliationRequired => ['timeline', 'provenance'].contains(lastErrorCategory);
  final String? dataTimelineId;
  TimelineProvenance get timelineProvenance => dataTimelineId == null
      ? TimelineProvenance.legacyUnverified
      : TimelineProvenance.verified;
  final int? clientProtocolRevision;
  final String id;
  final String type;
  final String ownerNamespace;
  final Map<String, dynamic> payload;
  final DateTime createdAt;
  final int schemaVersion;
  final int attemptCount;
  final DateTime? lastAttemptAt;
  final DateTime? nextAttemptAt;
  final String? lastErrorCategory;
  final String? lastErrorCode;
  final int? lastErrorStatus;
  final DateTime? failedAt;
  final DateTime? reconciledAt;
  final int? acknowledgedEpoch;
  OfflineQueueAction({
    this.dataTimelineId,
    this.clientProtocolRevision,
    required this.id,
    required this.type,
    required this.ownerNamespace,
    required this.payload,
    required this.createdAt,
    this.schemaVersion = 1,
    this.attemptCount = 0,
    this.lastAttemptAt,
    this.nextAttemptAt,
    this.lastErrorCategory,
    this.lastErrorCode,
    this.lastErrorStatus,
    this.failedAt,
    this.reconciledAt,
    this.acknowledgedEpoch,
  });
  Map<String, dynamic> toJson() => {
        if (dataTimelineId != null) 'dataTimelineId': dataTimelineId,
        if (clientProtocolRevision != null)
          'clientProtocolRevision': clientProtocolRevision,
        'id': id,
        'type': type,
        'ownerNamespace': ownerNamespace,
        'payload': payload,
        'createdAt': createdAt.toUtc().toIso8601String(),
        if (attemptCount > 0) 'attemptCount': attemptCount,
        if (lastAttemptAt != null)
          'lastAttemptAt': lastAttemptAt!.toUtc().toIso8601String(),
        if (nextAttemptAt != null)
          'nextAttemptAt': nextAttemptAt!.toUtc().toIso8601String(),
        if (lastErrorCategory != null) 'lastErrorCategory': lastErrorCategory,
        if (lastErrorCode != null) 'lastErrorCode': lastErrorCode,
        if (lastErrorStatus != null) 'lastErrorStatus': lastErrorStatus,
        if (failedAt != null) 'failedAt': failedAt!.toUtc().toIso8601String(),
        if (reconciledAt != null)
          'reconciledAt': reconciledAt!.toUtc().toIso8601String(),
        if (acknowledgedEpoch != null) 'acknowledgedEpoch': acknowledgedEpoch,
        'schemaVersion': schemaVersion,
      };
  factory OfflineQueueAction.fromJson(Map<String, dynamic> json) {
    if (json['dataTimelineId'] != null &&
        !DataTimeline.valid(json['dataTimelineId'])) {
      throw const FormatException('Malformed timeline provenance');
    }
    if (json['schemaVersion'] != 1 ||
        json['ownerNamespace'] is! String ||
        (json['ownerNamespace'] as String).isEmpty) {
      throw const FormatException(
        'Queue action has no supported ownership schema',
      );
    }
    for (final key in [
      'lastAttemptAt',
      'nextAttemptAt',
      'failedAt',
      'reconciledAt',
    ]) {
      final value = json[key];
      if (value != null &&
          (value is! String || DateTime.tryParse(value) == null)) {
        throw const FormatException('Malformed queue retry metadata');
      }
    }
    if (json['clientProtocolRevision'] != null &&
        (json['clientProtocolRevision'] is! int ||
            json['clientProtocolRevision'] < 0 ||
            json['clientProtocolRevision'] > 999999)) {
      throw const FormatException('Malformed queue protocol metadata');
    }
    if (json['id'] is! String ||
        (json['id'] as String).isEmpty ||
        json['type'] is! String ||
        (json['type'] as String).isEmpty ||
        (json['attemptCount'] != null &&
            (json['attemptCount'] is! int || json['attemptCount'] < 0)) ||
        (json['acknowledgedEpoch'] != null &&
            !ProgressEpoch.valid(json['acknowledgedEpoch']))) {
      throw const FormatException('Malformed queue action metadata');
    }
    return OfflineQueueAction(
      dataTimelineId: json['dataTimelineId'] as String?,
      clientProtocolRevision: json['clientProtocolRevision'] as int?,
      id: json['id'] as String,
      type: json['type'] as String,
      ownerNamespace: json['ownerNamespace'] as String,
      payload: Map<String, dynamic>.from(json['payload']),
      createdAt: DateTime.parse(json['createdAt'] as String),
      attemptCount: json['attemptCount'] as int? ?? 0,
      lastAttemptAt: DateTime.tryParse(json['lastAttemptAt'] as String? ?? ''),
      nextAttemptAt: DateTime.tryParse(json['nextAttemptAt'] as String? ?? ''),
      lastErrorCategory: json['lastErrorCategory'] as String?,
      lastErrorCode: json['lastErrorCode'] as String?,
      lastErrorStatus: json['lastErrorStatus'] as int?,
      failedAt: DateTime.tryParse(json['failedAt'] as String? ?? ''),
      reconciledAt: DateTime.tryParse(json['reconciledAt'] as String? ?? ''),
      acknowledgedEpoch: json['acknowledgedEpoch'] as int?,
    );
  }
  OfflineQueueAction withPayload(Map<String, dynamic> value) =>
      OfflineQueueAction(
        dataTimelineId: dataTimelineId,
        clientProtocolRevision: clientProtocolRevision,
        id: id,
        type: type,
        ownerNamespace: ownerNamespace,
        payload: value,
        createdAt: createdAt,
        schemaVersion: schemaVersion,
        attemptCount: attemptCount,
        lastAttemptAt: lastAttemptAt,
        nextAttemptAt: nextAttemptAt,
        lastErrorCategory: lastErrorCategory,
        lastErrorCode: lastErrorCode,
        lastErrorStatus: lastErrorStatus,
        failedAt: failedAt,
        reconciledAt: reconciledAt,
        acknowledgedEpoch: acknowledgedEpoch,
      );
  OfflineQueueAction withRetry({
    required int attempts,
    required DateTime attemptedAt,
    DateTime? nextAt,
    String? category,
    String? code,
    int? status,
    DateTime? failed,
  }) =>
      OfflineQueueAction(
        dataTimelineId: dataTimelineId,
        clientProtocolRevision: clientProtocolRevision,
        id: id,
        type: type,
        ownerNamespace: ownerNamespace,
        payload: payload,
        createdAt: createdAt,
        schemaVersion: schemaVersion,
        attemptCount: attempts,
        lastAttemptAt: attemptedAt,
        nextAttemptAt: nextAt,
        lastErrorCategory: category,
        lastErrorCode: code,
        lastErrorStatus: status,
        failedAt: failed,
        reconciledAt: reconciledAt,
        acknowledgedEpoch: acknowledgedEpoch,
      );

  OfflineQueueAction withReceipt(DateTime at, int epoch) => OfflineQueueAction(
        dataTimelineId: dataTimelineId,
        clientProtocolRevision: clientProtocolRevision,
        id: id,
        type: type,
        ownerNamespace: ownerNamespace,
        payload: payload,
        createdAt: createdAt,
        schemaVersion: schemaVersion,
        attemptCount: attemptCount,
        lastAttemptAt: lastAttemptAt,
        nextAttemptAt: nextAttemptAt,
        lastErrorCategory: lastErrorCategory,
        lastErrorCode: lastErrorCode,
        lastErrorStatus: lastErrorStatus,
        failedAt: failedAt,
        reconciledAt: at,
        acknowledgedEpoch: epoch,
      );
}

class _QueueState {
  List<OfflineQueueAction> actions;
  final Map<String, String> tempIds;
  // A dispatched create cannot safely be compacted as unsent, including after
  // a restart or an ambiguous network failure. Later mutations stay dependent.
  final Set<String> startedCreates;
  String progressRevision;
  List<OfflineQueueAction> failedActions;
  String? readDataTimelineId;
  final Map<String, String> tempIdTimelines = {};
  int? progressEpoch;
  final Map<String, dynamic> progressCheckpoints = {};
  _QueueState(
    this.actions,
    this.tempIds,
    this.startedCreates, [
    this.progressRevision = '',
    List<OfflineQueueAction>? failedActions,
  ]) : failedActions = failedActions ?? [];
}

class OfflineQueueService {
  static const _legacyKey = 'linguaai_offline_queue';
  static const _quarantineKey = 'linguaai_offline_queue_legacy_unowned';
  String _storageKey(String owner) =>
      '${_legacyKey}_${Uri.encodeComponent(owner)}';
  static final OfflineQueueService _instance = OfflineQueueService._internal();
  factory OfflineQueueService() => _instance;
  OfflineQueueService._internal()
      : _progressApi = ProgressApiService(),
        _flashcardApi = FlashcardApiService(),
        _now = DateTime.now,
        _timeout = replayTimeout;
  @visibleForTesting
  OfflineQueueService.forTesting({
    required ProgressApiService progressApi,
    required FlashcardApiService flashcardApi,
    DateTime Function()? now,
    Duration timeout = replayTimeout,
  })  : _progressApi = progressApi,
        _flashcardApi = flashcardApi,
        _now = now ?? DateTime.now,
        _timeout = timeout;
  final ProgressApiService _progressApi;
  final FlashcardApiService _flashcardApi;
  final DateTime Function() _now;
  final Duration _timeout;
  static final StreamController<void> _changes =
      StreamController<void>.broadcast();
  Stream<void> get changes => _changes.stream;

  // Serialize record mutations across instances in this isolate, without
  // holding the write lock during HTTP. New appends can proceed during a drain.
  static final Map<String, Future<void>> _writeTails = {};
  static final Set<String> _drainingOwners = {};
  static final Map<String, Completer<void>> _drainWaiters = {};
  static int _actionSequence = 0;
  String createOperationId() =>
      'action_${DateTime.now().microsecondsSinceEpoch}_${_actionSequence++}';
  Future<T> _locked<T>(String owner, Future<T> Function() work) async {
    final previous = _writeTails[owner] ?? Future<void>.value();
    final released = Completer<void>();
    _writeTails[owner] = released.future;
    await previous;
    try {
      return await work();
    } finally {
      released.complete();
      if (identical(_writeTails[owner], released.future)) {
        _writeTails.remove(owner);
      }
    }
  }

  Future<void> _preserveEvidence(String snapshot) =>
      _locked('legacy_unowned', () async {
        final storage = SyncStorage.backend;
        final previous = await storage.read('legacy_unowned');
        final snapshots = List<String>.from(previous?['snapshots'] ?? []);
        if (!snapshots.contains(snapshot)) {
          snapshots.add(snapshot);
          await storage.write('legacy_unowned', {
            'schemaVersion': 1,
            'ownerNamespace': 'legacy_unowned',
            'snapshots': snapshots,
          });
        }
      });

  Future<void> _quarantineLegacy(SharedPreferences prefs) async {
    if (!SyncStorage.backend.durable) {
      final legacy = prefs.get(_legacyKey);
      if (legacy == null) return;
      final snapshot = json.encode(legacy);
      final quarantine = prefs.getStringList(_quarantineKey) ?? [];
      if (!quarantine.contains(snapshot)) {
        quarantine.add(snapshot);
        if (!await prefs.setStringList(_quarantineKey, quarantine)) {
          throw StateError('Could not preserve the legacy queue');
        }
      }
      if (json.encode(prefs.get(_legacyKey)) == snapshot) {
        await prefs.remove(_legacyKey);
      }
      return;
    }
    for (final snapshot in prefs.getStringList(_quarantineKey) ?? <String>[]) {
      await _preserveEvidence(snapshot);
    }
    final raw = prefs.get(_legacyKey);
    if (raw != null) {
      await _preserveEvidence(jsonEncode(raw));
      if (jsonEncode(prefs.get(_legacyKey)) == jsonEncode(raw)) {
        await prefs.remove(_legacyKey);
      }
    }
    // Existing quarantine remains a harmless diagnostic projection in prefs.
  }

  _QueueState _decode(String owner, dynamic raw) {
    if (raw is List<String>) {
      final actions = raw
          .map((value) => OfflineQueueAction.fromJson(jsonDecode(value)))
          .toList();
      if (actions.any((action) => action.ownerNamespace != owner)) {
        throw const FormatException('Queue owner mismatch');
      }
      return _QueueState(actions, {}, {});
    }
    final data = raw is String ? jsonDecode(raw) : raw;
    if (data is! Map ||
        data['schemaVersion'] != 2 ||
        data['ownerNamespace'] != owner) {
      throw const FormatException('Unsupported queue state');
    }
    final state = _QueueState(
      (data['actions'] as List)
          .map((a) => OfflineQueueAction.fromJson(Map<String, dynamic>.from(a)))
          .toList(),
      Map<String, String>.from(data['tempIds']),
      Set<String>.from(data['startedCreates']),
      data['progressRevision'] as String? ?? '',
      (data['failedActions'] as List? ?? [])
          .map((a) => OfflineQueueAction.fromJson(Map<String, dynamic>.from(a)))
          .toList(),
    );
    if ([...state.actions, ...state.failedActions].any(
          (a) =>
              a.ownerNamespace != owner ||
              a.id.isEmpty ||
              a.type.isEmpty ||
              a.attemptCount < 0,
        ) ||
        state.tempIds.values.any(
          (id) => id.isEmpty || id.startsWith('local_'),
        )) {
      throw const FormatException('Invalid queue ownership or metadata');
    }
    if (data['readDataTimelineId'] != null &&
        !DataTimeline.valid(data['readDataTimelineId'])) {
      throw const FormatException('Malformed read timeline');
    }
    state.readDataTimelineId = data['readDataTimelineId'];
    state.tempIdTimelines.addAll(
      Map<String, String>.from(data['tempIdTimelines'] ?? {}),
    );
    if (state.tempIdTimelines.values.any((id) => !DataTimeline.valid(id))) {
      throw const FormatException('Malformed mapping timeline');
    }
    if ([...state.actions, ...state.failedActions].any(
      (a) =>
          a.dataTimelineId == null ||
          (DataTimeline().lastConfirmedDataTimelineId != null &&
              a.dataTimelineId != DataTimeline().lastConfirmedDataTimelineId),
    )) {
      DataTimeline().noteEvidence();
    }
    final epoch = data['progressEpoch'];
    if (epoch != null &&
        (!ProgressEpoch.valid(epoch) || owner == 'local_guest')) {
      throw const FormatException('Invalid durable epoch');
    }
    state.progressEpoch = epoch as int?;
    state.progressCheckpoints.addAll(
      Map<String, dynamic>.from(data['progressCheckpoints'] ?? {}),
    );
    for (final entry in state.progressCheckpoints.entries) {
      if (TargetLanguage.tryCode(entry.key) != entry.key ||
          !ProgressSnapshot.fromCheckpoint(
            Map<String, dynamic>.from(entry.value),
          ).valid ||
          entry.value['progressEpoch'] != epoch) {
        throw const FormatException('Invalid progress checkpoint');
      }
    }
    return state;
  }

  Map<String, dynamic> _encode(String owner, _QueueState state) => {
        'schemaVersion': 2,
        'ownerNamespace': owner,
        'actions': state.actions.map((a) => a.toJson()).toList(),
        'tempIds': state.tempIds,
        'tempIdTimelines': state.tempIdTimelines,
        if (state.readDataTimelineId != null)
          'readDataTimelineId': state.readDataTimelineId,
        'startedCreates': state.startedCreates.toList(),
        'progressRevision': state.progressRevision,
        'failedActions': state.failedActions.map((a) => a.toJson()).toList(),
        if (SyncStorage.backend.durable && state.progressEpoch != null)
          'progressEpoch': state.progressEpoch,
        if (SyncStorage.backend.durable && state.progressCheckpoints.isNotEmpty)
          'progressCheckpoints': state.progressCheckpoints,
      };

  bool _advanceEpoch(_QueueState state, String owner, int epoch) {
    if (owner == 'local_guest' ||
        !ProgressEpoch.valid(epoch) ||
        (state.progressEpoch != null && epoch < state.progressEpoch!)) {
      return false;
    }
    if (state.progressEpoch != epoch) state.progressCheckpoints.clear();
    state.progressEpoch = epoch;
    return true;
  }

  Future<void> _project(String owner, _QueueState state) async {
    if (!DataTimeline().matchesCache(state.readDataTimelineId)) return;
    try {
      final prefs = await SharedPreferences.getInstance();
      if (!DataTimeline().matchesCache(state.readDataTimelineId)) return;
      if (state.progressEpoch != null) {
        if (SyncStorage.backend.durable &&
            ProgressEpoch.read(prefs, owner) != state.progressEpoch) {
          await ProgressSnapshot.resetOwner(prefs, owner);
          if (!DataTimeline().matchesCache(state.readDataTimelineId)) return;
          if (!await prefs.setInt(
            ProgressEpoch.key(owner),
            state.progressEpoch!,
          )) {
            throw StateError('Epoch projection failed');
          }
        } else {
          await ProgressEpoch.acknowledge(
            prefs,
            owner,
            state.progressEpoch!,
            isCurrent: () =>
                DataTimeline().matchesCache(state.readDataTimelineId),
          );
        }
      }
      for (final entry in state.progressCheckpoints.entries) {
        if (!DataTimeline().matchesCache(state.readDataTimelineId)) return;
        await ProgressSnapshot.fromCheckpoint(
          Map<String, dynamic>.from(entry.value),
        ).save(prefs, owner, entry.key);
      }
    } catch (_) {
      if (!SyncStorage.backend.durable) rethrow;
      debugPrint(
        'Sync checkpoint committed; progress cache projection deferred.',
      );
    }
  }

  Future<_QueueState> _read(String owner) async {
    final prefs = await SharedPreferences.getInstance();
    await _quarantineLegacy(prefs);
    final storage = SyncStorage.backend;
    final stored = await storage.read(owner);
    if (stored != null) {
      late _QueueState state;
      try {
        state = _decode(owner, stored);
      } catch (_) {
        if (storage.durable) throw SyncStorageCorruption();
        rethrow;
      }
      if (!storage.durable) {
        state.progressEpoch = ProgressEpoch.read(prefs, owner);
      }
      if (storage.durable) await _project(owner, state);
      return state;
    }
    final raw = prefs.get(_storageKey(owner));
    _QueueState state;
    try {
      state = raw == null ? _QueueState([], {}, {}) : _decode(owner, raw);
    } catch (_) {
      if (storage.durable) {
        await _preserveEvidence(
          jsonEncode({'sourceKey': _storageKey(owner), 'raw': raw}),
        );
        throw SyncStorageCorruption();
      }
      rethrow;
    }
    final preferenceEpoch = ProgressEpoch.read(prefs, owner);
    if (preferenceEpoch != null && raw == null) {
      // This preference key itself includes timeline provenance. Legacy
      // unscoped epochs are never promoted into a current checkpoint.
      _advanceEpoch(state, owner, preferenceEpoch);
      state.readDataTimelineId = DataTimeline().lastConfirmedDataTimelineId;
    }
    if (storage.durable && (raw != null || state.progressEpoch != null)) {
      // File commit is the migration marker. A crash before preference retirement
      // retries migration; a crash afterward reads the committed owner record.
      await storage.write(owner, _encode(owner, state));
      if (raw != null &&
          jsonEncode(prefs.get(_storageKey(owner))) == jsonEncode(raw)) {
        await prefs.remove(_storageKey(owner));
      }
      await _project(owner, state);
    }
    return state;
  }

  Future<bool> _write(
    String owner,
    _QueueState state, {
    SessionSnapshot? session,
  }) async {
    if ([
      ...state.actions,
      ...state.failedActions,
    ].any((a) => a.ownerNamespace != owner)) {
      throw StateError('Cannot save actions in another owner queue');
    }
    if (session != null && !session.isDataCurrent) return false;
    if (!SyncStorage.backend.durable) await _project(owner, state);
    await SyncStorage.backend.write(owner, _encode(owner, state));
    // Queue/epoch/mapping/removal crossed the durable boundary together. Cache
    // projection is reconstructable and can never undo the committed checkpoint.
    if (SyncStorage.backend.durable) await _project(owner, state);
    _changes.add(null);
    return session == null || session.isDataCurrent;
  }

  Future<List<OfflineQueueAction>> getQueue() {
    final owner = AuthService().localStorageNamespace;
    return _locked(owner, () async => (await _read(owner)).actions);
  }

  Future<List<OfflineQueueAction>> getFailedActions() {
    final owner = AuthService().localStorageNamespace;
    return _locked(owner, () async => (await _read(owner)).failedActions);
  }

  /// Lightweight current-owner diagnostics; no payloads, cleanup or public API.
  Future<Map<String, Object>> storageDiagnostics() {
    final owner = AuthService().localStorageNamespace;
    return _locked(owner, () async {
      final state = await _read(owner);
      return {
        'durable': SyncStorage.backend.durable,
        'active': state.actions.length,
        'failed': state.failedActions.length,
        'mappings': state.tempIds.length,
        'startedCreates': state.startedCreates.length,
        if (state.progressEpoch != null) 'progressEpoch': state.progressEpoch!,
      };
    });
  }

  // No resend or reactivation: only an owner-scoped durable reset receipt can
  // reconcile quarantine. Original action and failure evidence remain stored.
  Future<bool> reconcileFailedReset(String actionId) async {
    final session = AuthService().captureSession();
    final owner = session.ownerNamespace;
    if (!session.isDataCurrent ||
        owner == 'local_guest' ||
        AuthService().token.trim().isEmpty) {
      return false;
    }
    final action = await _locked(owner, () async {
      final state = await _read(owner);
      if (!session.isDataCurrent) return null;
      final matches = state.failedActions.where((a) => a.id == actionId);
      return matches.length == 1 ? matches.single : null;
    });
    if (action == null ||
        action.ownerNamespace != owner ||
        action.type != 'reset-progress' ||
        !DataTimeline().canDispatch(action.dataTimelineId) ||
        !ProgressEpoch.valid(action.payload['expectedEpoch']) ||
        action.payload['expectedEpoch'] >= 9007199254740991) {
      return false;
    }
    final identity = jsonEncode(action.toJson());
    try {
      final result = await DataTimeline.replay(
        action.dataTimelineId,
        () => ClientProtocol.withRecordedRevision(
          action.clientProtocolRevision,
          () => _progressApi.getResetReceipt(
            session.userId,
            expectedEpoch: action.payload['expectedEpoch'] as int,
            operationId: action.id,
          ),
        ),
      );
      if (!session.isDataCurrent ||
          result['userId'] != session.userId ||
          result['operationId'] != action.id ||
          result['expectedEpoch'] != action.payload['expectedEpoch'] ||
          result['progressEpoch'] != action.payload['expectedEpoch'] + 1) {
        return false;
      }
      return await _locked(owner, () async {
        final state = await _read(owner);
        if (!session.isDataCurrent) return false;
        final current = state.failedActions.where((a) => a.id == action.id);
        if (current.length != 1 ||
            jsonEncode(current.single.toJson()) != identity) {
          return false;
        }
        _advanceEpoch(state, owner, result['progressEpoch'] as int);
        if (!session.isDataCurrent) return false;
        state.failedActions = state.failedActions
            .map(
              (a) => a.id == action.id
                  ? a.withReceipt(
                      _now().toUtc(),
                      result['progressEpoch'] as int,
                    )
                  : a,
            )
            .toList();
        state.progressRevision = 'receipt_${action.id}';
        return _write(owner, state, session: session);
      });
    } catch (_) {
      return false;
    }
  }

  Future<List<OfflineQueueAction>> getProgressActions() {
    final owner = AuthService().localStorageNamespace;
    return _locked(owner, () async {
      final state = await _read(owner);
      return state.actions;
    });
  }

  String? _cardId(Map<String, dynamic> payload) =>
      (payload['cardId'] ?? payload['id'])?.toString();
  bool _dependent(String type) => [
        'update-flashcard',
        'delete-flashcard',
        'review-flashcard',
      ].contains(type);
  Map<String, dynamic> _resolve(
    _QueueState state,
    String type,
    Map<String, dynamic> payload,
  ) {
    final value = Map<String, dynamic>.from(payload);
    if (_dependent(type)) {
      final id = _cardId(value);
      final mapped = state.tempIdTimelines[id] ==
              DataTimeline().lastConfirmedDataTimelineId
          ? state.tempIds[id]
          : null;
      if (mapped != null) {
        if (value.containsKey('cardId')) value['cardId'] = mapped;
        if (value.containsKey('id')) value['id'] = mapped;
      }
    }
    return value;
  }

  void _append(
    _QueueState state,
    String owner,
    String type,
    Map<String, dynamic> payload, {
    required String dataTimelineId,
    String? operationId,
    bool dispatched = false,
  }) {
    if ((type == 'reset-progress' || type == 'complete-lesson') &&
        operationId != null &&
        state.failedActions.any((a) => a.id == operationId)) {
      throw StateError(
        'A quarantined progress operation cannot be reactivated',
      );
    }
    if (state.actions.any((a) => a.id == operationId) ||
        state.failedActions.any((a) => a.id == operationId)) {
      throw const TimelineRecoveryRequired();
    }
    bool same(OfflineQueueAction a) => a.dataTimelineId == dataTimelineId;
    if (type == 'reset-progress') {
      state.actions.removeWhere(
        (a) =>
            same(a) &&
            (a.type == 'complete-lesson' || a.type == 'reset-progress'),
      );
    }
    final originalId = _cardId(payload);
    if (type == 'delete-flashcard' &&
        state.failedActions.any(
          (a) =>
              same(a) &&
              a.type == 'create-flashcard' &&
              a.payload['tempId'] == originalId,
        )) {
      state.failedActions.removeWhere(
        (a) =>
            (same(a) &&
                a.type == 'create-flashcard' &&
                a.payload['tempId'] == originalId) ||
            (same(a) && _dependent(a.type) && _cardId(a.payload) == originalId),
      );
      state.actions.removeWhere(
        (a) =>
            same(a) && _dependent(a.type) && _cardId(a.payload) == originalId,
      );
      return;
    }
    final creates = state.actions
        .where(
          (a) =>
              same(a) &&
              a.type == 'create-flashcard' &&
              a.payload['tempId'] == originalId,
        )
        .toList();
    if (_dependent(type) &&
        originalId != null &&
        creates.isNotEmpty &&
        !state.startedCreates.contains(creates.first.id)) {
      final create = creates.first;
      if (type == 'delete-flashcard') {
        state.actions.removeWhere(
          (a) =>
              a.id == create.id ||
              (same(a) &&
                  _dependent(a.type) &&
                  _cardId(a.payload) == originalId),
        );
        return;
      }
      if (type == 'update-flashcard') {
        // Migrated Phase 4A queues may already contain separate edits. Fold
        // their fields in order before the latest edit so no earlier field is
        // lost when those actions are replaced by the compacted create.
        final fields = <String, dynamic>{};
        for (final action in state.actions) {
          if (same(action) &&
              action.type == 'update-flashcard' &&
              _cardId(action.payload) == originalId) {
            fields.addAll(action.payload);
          }
        }
        fields
          ..addAll(payload)
          ..remove('id')
          ..remove('cardId')
          ..remove('tempId')
          ..remove('userId');
        state.actions = state.actions
            .where(
              (a) => !(same(a) &&
                  a.type == 'update-flashcard' &&
                  _cardId(a.payload) == originalId),
            )
            .map(
              (a) => a.id == create.id
                  ? a.withPayload({...a.payload, ...fields})
                  : a,
            )
            .toList();
        return;
      }
    }
    final action = OfflineQueueAction(
      dataTimelineId: dataTimelineId,
      clientProtocolRevision: ClientProtocol.revision,
      id: operationId ?? createOperationId(),
      type: type,
      ownerNamespace: owner,
      payload: _resolve(state, type, payload),
      createdAt: DateTime.now().toUtc(),
    );
    state.actions.add(action);
    if (type == 'complete-lesson' || type == 'reset-progress') {
      state.progressRevision = action.id;
    }
    if (type == 'create-flashcard' && dispatched) {
      state.startedCreates.add(action.id);
    }
  }

  Future<void> pushAction(
    String type,
    Map<String, dynamic> payload, {
    required String ownerNamespace,
    String? operationId,
    bool dispatched = false,
  }) {
    final session = AuthService().captureSession();
    if (session.ownerNamespace != ownerNamespace) {
      throw const TimelineRecoveryRequired();
    }
    final timeline = DataTimeline().captureNewWork();
    final frozen = Map<String, dynamic>.from(jsonDecode(jsonEncode(payload)));
    return _locked(ownerNamespace, () async {
      final state = await _read(ownerNamespace);
      _append(
        state,
        ownerNamespace,
        type,
        frozen,
        dataTimelineId: timeline,
        operationId: operationId,
        dispatched: dispatched,
      );
      await _write(ownerNamespace, state);
    });
  }

  Future<void> preparePendingProgress(String owner) => _locked(owner, () async {
        final state = await _read(owner);
        final prefs = await SharedPreferences.getInstance();
        var changed = false;
        state.actions = state.actions.map((action) {
          if (!DataTimeline().matchesCache(action.dataTimelineId) ||
              action.ownerNamespace != owner ||
              action.type != 'complete-lesson' ||
              action.payload['_lessonLanguageBound'] == true) {
            return action;
          }
          final matches = <Map<String, dynamic>>[];
          const names = {
            'en': 'English',
            'de': 'German',
            'es': 'Spanish',
            'fr': 'French',
            'ar': 'Arabic',
          };
          for (final entry in names.entries) {
            Map<String, dynamic>? lesson;
            for (final language in [entry.key, entry.value]) {
              try {
                final rows = jsonDecode(
                  prefs.getString(
                        DataTimeline().cacheKey('lessons_cache_$language'),
                      ) ??
                      '[]',
                );
                if (rows is List) {
                  for (final row in rows) {
                    if (row is Map &&
                        row['id'] == action.payload['lessonId'] &&
                        (row['targetLanguage'] == null ||
                            TargetLanguage.tryCode(row['targetLanguage']) ==
                                entry.key)) {
                      lesson = Map<String, dynamic>.from(row);
                    }
                  }
                }
              } catch (_) {
                /* Unusable catalog stays untouched. */
              }
            }
            if (lesson != null ||
                ProgressSnapshot.read(
                  prefs,
                  owner,
                  entry.key,
                ).lessonIds.contains(action.payload['lessonId'])) {
              matches.add({
                'targetLanguage': entry.key,
                '_lessonLanguageBound': true,
                if (lesson?['xpReward'] is int) 'xpReward': lesson!['xpReward'],
              });
            }
          }
          if (matches.length != 1) return action;
          if (matches.single.entries.every(
            (entry) => action.payload[entry.key] == entry.value,
          )) {
            return action;
          }
          changed = true;
          return action.withPayload({...action.payload, ...matches.single});
        }).toList();
        if (changed) {
          state.progressRevision = 'migration_${createOperationId()}';
          await _write(owner, state);
        }
      });

  Future<int> epochForNewProgress(
    String owner, {
    bool forReset = false,
  }) =>
      _locked(owner, () async {
        final state = await _read(owner);
        if (!DataTimeline().matchesCache(state.readDataTimelineId)) {
          throw const TimelineRecoveryRequired();
        }
        final epoch = state.progressEpoch;
        if (!forReset &&
            state.actions.any(
              (a) =>
                  DataTimeline().matchesCache(a.dataTimelineId) &&
                  a.type == 'reset-progress',
            )) {
          throw StateError(
            'Wait for progress reset acknowledgement before submitting new progress',
          );
        }
        if (epoch == null) {
          throw StateError(
            'Connect to acknowledge server progress before submitting progress',
          );
        }
        return epoch;
      });

  Future<String> progressRevision(String owner) =>
      _locked(owner, () async => (await _read(owner)).progressRevision);

  Future<bool> saveServerProgress(
    String owner,
    String language,
    String revision,
    ProgressSnapshot progress, {
    bool Function()? isCurrent,
  }) =>
      _locked(owner, () async {
        final state = await _read(owner);
        if (state.readDataTimelineId !=
            DataTimeline().lastConfirmedDataTimelineId) {
          state.progressEpoch = null;
          state.progressCheckpoints.clear();
        }
        if (state.progressRevision != revision ||
            isCurrent?.call() == false ||
            !progress.valid ||
            !ProgressEpoch.valid(progress.progressEpoch) ||
            !_advanceEpoch(state, owner, progress.progressEpoch!)) {
          return false;
        }
        state.readDataTimelineId = DataTimeline().captureNewWork();
        state.progressCheckpoints[language] = progress.toCheckpoint();
        if (isCurrent?.call() == false) return false;
        await _write(owner, state);
        return isCurrent?.call() ?? true;
      });

  Future<void> modifyLocalProgress(
    String owner,
    String language,
    ProgressSnapshot Function(ProgressSnapshot) update,
  ) =>
      _locked(owner, () async {
        final prefs = await SharedPreferences.getInstance();
        await update(
          ProgressSnapshot.read(prefs, owner, language),
        ).save(prefs, owner, language);
      });

  /// A local ID is backend-pending only if its owner has a create or mapping.
  /// Permanently local cards must never become backend writes.
  Future<bool> mutatePendingCard(String type, Map<String, dynamic> payload,
      {required String ownerNamespace}) {
    final session = AuthService().captureSession();
    if (session.ownerNamespace != ownerNamespace) {
      throw const TimelineRecoveryRequired();
    }
    if (ownerNamespace == 'local_guest') return Future.value(false);
    final timeline = DataTimeline().captureNewWork();
    final frozen = Map<String, dynamic>.from(jsonDecode(jsonEncode(payload)));
    return _locked(ownerNamespace, () async {
      final state = await _read(ownerNamespace);
      if (!session.isDataCurrent) throw const TimelineRecoveryRequired();
      final id = _cardId(frozen);
      if (state.tempIds.containsKey(id) &&
          state.tempIdTimelines[id] != timeline) {
        throw const TimelineRecoveryRequired();
      }
      if (!state.tempIds.containsKey(id) &&
          ![...state.actions, ...state.failedActions].any((a) =>
              a.type == 'create-flashcard' && a.payload['tempId'] == id)) {
        return false;
      }
      if ([
        ...state.actions,
        ...state.failedActions
      ].any((a) => a.payload['tempId'] == id && a.dataTimelineId != timeline)) {
        throw const TimelineRecoveryRequired();
      }
      _append(state, ownerNamespace, type, frozen, dataTimelineId: timeline);
      await _write(ownerNamespace, state);
      return true;
    });
  }

  Future<bool> processQueue(String userId, {bool waitForActive = false}) async {
    if (ClientCompatibility().updateRequired) return false;
    // Every entry point (including screens) must discover before any replay.
    try {
      await DataTimeline().ensureFresh();
    } catch (_) {
      return false;
    }
    final auth = AuthService();
    final session = auth.captureSession();
    final owner = session.ownerNamespace;
    if (waitForActive && _drainWaiters.containsKey(owner)) {
      await _drainWaiters[owner]!.future;
      if (!session.isDataCurrent) return false;
      return processQueue(userId, waitForActive: true);
    }
    if (owner == 'local_guest' ||
        auth.token.trim().isEmpty ||
        userId != session.userId ||
        userId.isEmpty ||
        !_drainingOwners.add(owner)) {
      return false;
    }
    final released = Completer<void>();
    _drainWaiters[owner] = released;
    var hadFailure = false;
    try {
      late List<OfflineQueueAction> batch;
      try {
        batch = await _locked(owner, () async => (await _read(owner)).actions);
      } on FormatException {
        // Preserve the existing web/preferences drain refusal. Native corruption
        // has a separate explicit recovery diagnostic and must propagate.
        if (SyncStorage.backend.durable) rethrow;
        return false;
      }
      if (!session.isDataCurrent ||
          batch.any((a) => a.ownerNamespace != owner)) {
        return false;
      }
      for (final scheduled in batch) {
        if (!session.isDataCurrent) return false;
        if (scheduled.reconciliationRequired || !DataTimeline().canDispatch(scheduled.dataTimelineId) ||
            scheduled.clientProtocolRevision != 2) {
          DataTimeline().noteEvidence();
          hadFailure = true;
          continue; // Preserve old evidence; new-lineage work may proceed.
        }
        final action = await _locked(owner, () async {
          final state = await _read(owner);
          if (!session.isDataCurrent) return null;
          final found =
              state.actions.where((a) => a.id == scheduled.id).toList();
          if (found.isEmpty) return null; // Cancelled before dispatch.
          if (found.single.nextAttemptAt?.isAfter(_now()) == true) return null;
          final replayPayload = _resolve(
            state,
            found.single.type,
            found.single.payload,
          );
          // Freeze the new wire contract before first dispatch. Previously
          // attempted updates retain their old shape for existing receipts.
          if (found.single.type == 'update-flashcard' &&
              found.single.attemptCount == 0) {
            replayPayload['_mutationContract'] = 2;
          }
          if ((found.single.type == 'update-flashcard' ||
                  found.single.type == 'create-flashcard') &&
              found.single.attemptCount == 0) {
            replayPayload['_languageContract'] = 1;
          }
          final current = found.single.withPayload(replayPayload).withRetry(
                attempts: found.single.attemptCount + 1,
                attemptedAt: _now().toUtc(),
              );
          if (current.ownerNamespace != owner) {
            throw StateError('Queue owner mismatch');
          }
          if (current.type == 'create-flashcard' &&
              current.payload['tempId'] != null) {
            state.startedCreates.add(current.id);
          }
          state.actions = state.actions
              .map((a) => a.id == current.id ? current : a)
              .toList();
          if (!await _write(owner, state, session: session)) return null;
          return current;
        });
        if (!session.isDataCurrent) return false;
        if (action == null) {
          final remaining = await getQueue();
          if (remaining.any((a) => a.id == scheduled.id)) {
            return false; // Backoff holds FIFO.
          }
          continue;
        }
        String? serverId;
        Map<String, dynamic>? completion;
        Map<String, dynamic>? resetResult;
        final replayClient = http.Client();
        try {
          final payload = action.payload;
          final cardId = _cardId(payload);
          if (_dependent(action.type) &&
              (cardId == null || cardId.startsWith('local_'))) {
            throw const InvalidQueuedPayload();
          }
          if (!session.isDataCurrent) return false;
          await DataTimeline.replay(
            action.dataTimelineId,
            () => ClientProtocol.withRecordedRevision(
              action.clientProtocolRevision,
              () => withDeferredUnauthorizedInvalidation(
                () => http.runWithClient(() async {
                  switch (action.type) {
                    case 'reset-progress':
                      if (!ProgressEpoch.valid(payload['expectedEpoch']) ||
                          payload['expectedEpoch'] >= 9007199254740991) {
                        throw InvalidQueuedPayload(
                          payload.containsKey('expectedEpoch')
                              ? 'INVALID_PROGRESS_EPOCH'
                              : 'MISSING_PROGRESS_EPOCH',
                        );
                      }
                      resetResult = await _progressApi.resetProgress(
                        userId,
                        expectedEpoch: payload['expectedEpoch'] as int,
                        operationId: action.id,
                      );
                      if (resetResult?['progressEpoch'] !=
                          payload['expectedEpoch'] + 1) {
                        throw const InvalidQueuedPayload();
                      }
                      break;
                    case 'complete-lesson':
                      if (payload['score'] is! int) {
                        throw const InvalidQueuedPayload();
                      }
                      if (!ProgressEpoch.valid(payload['progressEpoch'])) {
                        throw InvalidQueuedPayload(
                          payload.containsKey('progressEpoch')
                              ? 'INVALID_PROGRESS_EPOCH'
                              : 'MISSING_PROGRESS_EPOCH',
                        );
                      }
                      final languageBound = payload['_lessonLanguageBound'] == true;
                      final recordedLanguage = payload['targetLanguage'];
                      final lessonLanguage = recordedLanguage is String
                          ? TargetLanguage.tryCode(recordedLanguage) : null;
                      if (languageBound && lessonLanguage == null) {
                        throw const InvalidQueuedPayload();
                      }
                      completion = await _progressApi.completeLesson(
                        userId,
                        payload['lessonId'].toString(),
                        payload['score'] as int,
                        progressEpoch: payload['progressEpoch'] as int,
                        targetLanguage: languageBound ? lessonLanguage : null,
                        operationId: action.id,
                      );
                      if (completion?['data']?['progressEpoch'] !=
                          payload['progressEpoch']) {
                        throw const InvalidQueuedPayload();
                      }
                      final data = completion?['data'];
                      if ((data?['newTotalXp'] != null &&
                              !ProgressEpoch.valid(data['newTotalXp'])) ||
                          (data?['score'] != null &&
                              !ProgressSnapshot.validScore(data['score']))) {
                        throw const FormatException(
                          'Invalid completion acknowledgement',
                        );
                      }
                      break;
                    case 'create-flashcard':
                      final card = await _flashcardApi.createFlashcard(
                        payload['targetWord'].toString(),
                        payload['turkishTranslation'].toString(),
                        payload['targetLanguage'].toString(),
                        nativeLanguage: payload['nativeLanguage']?.toString(),
                        nativeTranslation:
                            payload['nativeTranslation']?.toString(),
                        exampleSentence: payload['exampleSentence']?.toString(),
                        note: payload['note']?.toString(),
                        operationId: action.id,
                        preserveLegacyLanguage:
                            payload['_languageContract'] != 1,
                      );
                      serverId = card.id;
                      if (payload['tempId'] != null &&
                          (serverId!.isEmpty ||
                              serverId!.startsWith('local_'))) {
                        throw StateError(
                          'Create response has no server card ID',
                        );
                      }
                      break;
                    case 'update-flashcard':
                      final legacy = payload['_mutationContract'] != 2;
                      String? optional(String field) {
                        final value = payload[field]?.toString();
                        return legacy && value == '' ? null : value;
                      }
                      await _flashcardApi.updateFlashcard(
                        cardId!,
                        payload['targetWord']?.toString(),
                        payload['turkishTranslation']?.toString(),
                        targetLanguage: payload['targetLanguage']?.toString(),
                        nativeLanguage: legacy
                            ? null
                            : payload['nativeLanguage']?.toString(),
                        nativeTranslation: legacy
                            ? null
                            : payload['nativeTranslation']?.toString(),
                        exampleSentence: optional('exampleSentence'),
                        note: optional('note'),
                        operationId: action.id,
                        preserveLegacyLanguage:
                            payload['_languageContract'] != 1,
                      );
                      break;
                    case 'delete-flashcard':
                      await _flashcardApi.deleteFlashcard(
                        cardId!,
                        operationId: action.id,
                      );
                      break;
                    case 'review-flashcard':
                      await _flashcardApi.reviewCard(
                        cardId!,
                        payload['score'] as int? ?? 4,
                        operationId: action.id,
                        expectedRevision: payload['expectedRevision'] as int?,
                      );
                      break;
                    default:
                      throw const InvalidQueuedPayload();
                  }
                }, () => replayClient),
              ),
            ),
          ).timeout(_timeout);
        } catch (e) {
          if (!session.isDataCurrent || e is TimelineRecoveryRequired && e.statusCode == null) {
            return false;
          }
          final failure = SyncFailure.classify(e);
          if (failure.category == 'compatibility') {
            ClientCompatibility().requireUpdate();
            return false;
          }
          await _locked(owner, () async {
            final state = await _read(owner);
            if (!session.isDataCurrent) return;
            final found = state.actions.where((a) => a.id == action.id);
            if (found.isEmpty) return; // Reset/cancellation won during HTTP.
            final current = found.single;
            final retryAfterMs = e is TimelineRecoveryRequired ? e.retryAfterMs ?? 0
                : e is ApiException ? e.retryAfterMs ?? 0 : 0;
            final baseDelayMs = retryDelay(current.attemptCount).inMilliseconds;
            final failed = current.withRetry(
              attempts: current.attemptCount,
              attemptedAt: current.lastAttemptAt!,
              category: failure.category,
              code: failure.code,
              status: failure.statusCode,
              failed: failure.terminal ? _now().toUtc() : null,
              nextAt: failure.terminal
                  ? null
                  : _now().toUtc().add(Duration(milliseconds: baseDelayMs < retryAfterMs ? retryAfterMs : baseDelayMs)),
            );
            if (failure.terminal) {
              bool blocked(OfflineQueueAction a) =>
                  a.id == action.id ||
                  (action.type == 'create-flashcard' &&
                      action.payload['tempId'] != null &&
                      _dependent(a.type) &&
                      _cardId(a.payload) == action.payload['tempId']);
              state.failedActions.addAll(
                state.actions.where(blocked).map(
                      (a) => a.id == action.id
                          ? failed
                          : a.withRetry(
                              attempts: a.attemptCount,
                              attemptedAt: _now().toUtc(),
                              category: 'dependency',
                              failed: _now().toUtc(),
                            ),
                    ),
              );
              state.actions.removeWhere(blocked);
              if (action.type == 'complete-lesson' ||
                  action.type == 'reset-progress') {
                state.progressRevision = 'failed_${action.id}';
              }
            } else {
              state.actions = state.actions
                  .map((a) => a.id == action.id ? failed : a)
                  .toList();
            }
            await _write(owner, state, session: session);
          });
          if (failure.category == 'authentication' && session.isDataCurrent) {
            AuthService().invalidateSession(session);
          }
          hadFailure = true;
          if (!failure.terminal) {
            return false; // Preserve FIFO across transient failure.
          }
          continue;
        } finally {
          replayClient.close();
        }
        if (!session.isDataCurrent) return false;
        final acknowledged = await _locked(owner, () async {
          final state = await _read(owner);
          if (!session.isDataCurrent) return false;
          final prefs = await SharedPreferences.getInstance();
          if (!session.isDataCurrent) return false;
          if (state.actions.any((a) => a.id == action.id) &&
              action.type == 'complete-lesson') {
            final result = completion?['data'];
            final language = TargetLanguage.tryCode(
              result?['targetLanguage'] ??
                  (action.payload['_lessonLanguageBound'] == true
                      ? action.payload['targetLanguage']
                      : null),
            );
            if (language != null &&
                result?['newTotalXp'] is int &&
                _advanceEpoch(state, owner, result['progressEpoch'] as int)) {
              if (!session.isDataCurrent) return false;
              final base = ProgressSnapshot.read(prefs, owner, language);
              final checkpoint = ProgressSnapshot(
                totalXp: result['newTotalXp'] as int,
                progressEpoch: result['progressEpoch'] as int,
                lessonScores: {
                  ...base.lessonScores,
                  if (ProgressSnapshot.validScore(result['score']))
                    action.payload['lessonId'].toString():
                        result['score'] as int,
                },
                streak: base.streak,
                lessonIds: {
                  ...base.lessonIds,
                  action.payload['lessonId'].toString(),
                },
                activity: base.activity,
              ).toCheckpoint();
              state.readDataTimelineId = action.dataTimelineId;
              state.progressCheckpoints[language] = checkpoint;
            }
            state.progressRevision = 'ack_${action.id}';
          }
          if (action.type == 'reset-progress') {
            state.readDataTimelineId = action.dataTimelineId;
            _advanceEpoch(state, owner, resetResult!['progressEpoch'] as int);
            if (!session.isDataCurrent) return false;
            final legacyOwner =
                action.payload['legacyOwnerNamespace'] as String?;
            if (legacyOwner != null) {
              await ProgressSnapshot.resetOwner(prefs, legacyOwner);
            }
            state.progressRevision = 'ack_${action.id}';
          }
          final tempId = action.payload['tempId']?.toString();
          if (action.type == 'create-flashcard' && tempId != null) {
            state.tempIds[tempId] = serverId!;
            state.tempIdTimelines[tempId] = action.dataTimelineId!;
          }
          // Commit mapping, all dependent rewrites, and removal together using
          // the current record, including appends made during the HTTP request.
          state.actions = state.actions
              .where((a) => a.id != action.id)
              .map(
                (a) => a.dataTimelineId == action.dataTimelineId
                    ? a.withPayload(_resolve(state, a.type, a.payload))
                    : a,
              )
              .toList();
          state.startedCreates.remove(action.id);
          return _write(owner, state, session: session);
        });
        if (!acknowledged) return false;
      }
      return !hadFailure && session.isDataCurrent;
    } finally {
      _drainingOwners.remove(owner);
      _drainWaiters.remove(owner);
      released.complete();
    }
  }
}
