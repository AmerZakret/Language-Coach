import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import '../../core/localization/language_service.dart';
import '../../core/localization/target_language.dart';
import '../../core/localization/target_language_service.dart';
import '../../core/theme/app_theme.dart';
import '../../core/theme/lugani_motion.dart';
import '../../models/flashcard.dart';
import '../../services/auth_service.dart';
import '../../services/data_timeline.dart';
import '../../services/flashcard_service.dart';
import '../../services/offline_queue_service.dart';
import '../../services/sound_service.dart';
import '../../widgets/lugani_learning.dart';
import 'vocabulary_widgets.dart';

/// A paused review belongs to the vocabulary route which opened it.
class VocabularyReviewDraft {
  final starred = <String>{};
  final ratings = <String, int>{};
  final pending = <String>{};
  List<String> cardIds = [];
  String? currentId;

  bool get hasCards => cardIds.isNotEmpty;

  void clear() {
    starred.clear();
    clearSession();
  }

  void clearSession() {
    cardIds = [];
    currentId = null;
    ratings.clear();
    pending.clear();
  }
}

int vocabularySwipeDirection(double distance, TextDirection direction) {
  if (distance.abs() < 68) return 0;
  return (distance < 0) == (direction == TextDirection.ltr) ? 1 : -1;
}

class FlashcardReviewScreen extends StatefulWidget {
  const FlashcardReviewScreen({super.key});

  @override
  State<FlashcardReviewScreen> createState() => _FlashcardReviewScreenState();
}

class _FlashcardReviewScreenState extends State<FlashcardReviewScreen>
    with SingleTickerProviderStateMixin {
  final _session = AuthService().captureSession();
  final _languageVersion = TargetLanguageService().languageVersion;
  final _speech = VocabularySpeech();
  late final _flip = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 380),
  );
  late VocabularyReviewDraft _draft;
  late List<Flashcard> _cards;
  late List<Flashcard> _original;
  final _ratings = <String, int>{};
  final _pending = <String>{};
  Set<String> _starred = {};
  StreamSubscription<void>? _queueChanges;
  Timer? _slideshow;
  int _queueRevision = 0;
  int _index = 0;
  bool _loaded = false;
  bool _reviewing = false;
  bool _failed = false;
  bool _done = false;
  bool _answer = false;
  bool _hint = false;
  bool _shuffled = false;
  bool _closing = false;
  double _drag = 0;

  bool get _current =>
      _session.isDataCurrent &&
      _languageVersion == TargetLanguageService().languageVersion;
  bool get _reduced =>
      MediaQuery.disableAnimationsOf(context) || SoundService().reducedMotion;
  bool get _busy => _reviewing || _flip.isAnimating;
  Flashcard get _card => _cards[_index];

  @override
  void initState() {
    super.initState();
    DataTimeline().addListener(_scopeChanged);
    AuthService().addListener(_scopeChanged);
    TargetLanguageService().addListener(_scopeChanged);
    _queueChanges = OfflineQueueService().changes.listen(
      (_) => _refreshPending(),
    );
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_loaded) return;
    _loaded = true;
    final argument = ModalRoute.of(context)?.settings.arguments;
    _draft = argument is VocabularyReviewDraft
        ? argument
        : VocabularyReviewDraft();
    _starred = _draft.starred;
    final due = FlashcardService().dueCards;
    final byId = {for (final card in due) card.id: card};
    if (_draft.hasCards) {
      final all = {
        for (final card in FlashcardService().allCards) card.id: card,
      };
      _cards = [
        for (final id in _draft.cardIds)
          if (byId.containsKey(id))
            byId[id]!
          else if (_draft.ratings.containsKey(id) && all.containsKey(id))
            all[id]!,
      ];
      final ids = _cards.map((card) => card.id).toSet();
      _ratings.addEntries(
        _draft.ratings.entries.where((entry) => ids.contains(entry.key)),
      );
      _pending.addAll(_draft.pending.where(ids.contains));
      final savedIndex = _cards.indexWhere(
        (card) => card.id == _draft.currentId,
      );
      final nextIndex = _cards.indexWhere(
        (card) => !_ratings.containsKey(card.id),
      );
      if (nextIndex < 0) {
        _cards = due;
        _ratings.clear();
        _pending.clear();
      } else {
        _index = savedIndex < 0 ? nextIndex : savedIndex;
      }
    } else {
      _cards = due;
    }
    _original = List.of(_cards);
    unawaited(_refreshPending());
  }

  void _scopeChanged() {
    if (_current || !mounted) return;
    _slideshow?.cancel();
    unawaited(_speech.stop());
    setState(() {});
  }

  void _remember() {
    if (!_loaded || !_current) return;
    if (_done || _cards.isEmpty) {
      _draft.clearSession();
      return;
    }
    _draft.cardIds = _cards.map((card) => card.id).toList();
    _draft.currentId = _card.id;
    _draft.ratings
      ..clear()
      ..addAll(_ratings);
    _draft.pending
      ..clear()
      ..addAll(_pending);
  }

  @override
  void dispose() {
    _remember();
    DataTimeline().removeListener(_scopeChanged);
    AuthService().removeListener(_scopeChanged);
    TargetLanguageService().removeListener(_scopeChanged);
    _slideshow?.cancel();
    unawaited(_queueChanges?.cancel());
    unawaited(_speech.stop());
    _flip.dispose();
    super.dispose();
  }

  Future<void> _refreshPending() async {
    if (_pending.isEmpty) return;
    final revision = ++_queueRevision;
    try {
      final queue = OfflineQueueService();
      final pending = await queue.getQueue();
      final failed = await queue.getFailedActions();
      if (!mounted || !_current || revision != _queueRevision) return;
      String? cardId(OfflineQueueAction item) {
        final id = item.payload['id'] ?? item.payload['cardId'];
        return item.type == 'review-flashcard' && id is String ? id : null;
      }

      final failedIds = failed.map(cardId).whereType<String>().toSet();
      final pendingIds = pending.map(cardId).whereType<String>().toSet();
      setState(() {
        _failed |= _pending.any(failedIds.contains);
        _pending.retainAll(pendingIds);
      });
    } catch (_) {
      // Keep the pending indicator when the queue cannot be read.
    }
  }

  void _speak(String text, String language) {
    unawaited(
      _speech.speak(text, language, () {
        if (mounted && _current) showVocabularyAudioError(context);
      }),
    );
  }

  Future<void> _reveal() async {
    if (_busy || !_current) return;
    final answer = !_answer;
    unawaited(SoundService().feedback(LuganiFeedback.toggle));
    setState(() => _answer = answer);
    if (_reduced) {
      _flip.value = answer ? 1 : 0;
      return;
    }
    try {
      await _flip.animateTo(answer ? 1 : 0, curve: LuganiMotion.curve).orCancel;
      if (mounted && _current) setState(() {});
    } on TickerCanceled {
      // The review was closed during its transition.
    }
  }

  Future<void> _rate(int score) async {
    if (!_current ||
        _busy ||
        _done ||
        !_answer ||
        _ratings.containsKey(_card.id)) {
      return;
    }
    final card = _card;
    setState(() {
      _reviewing = true;
      _failed = false;
    });
    unawaited(_speech.stop());
    try {
      final saved = await FlashcardService().reviewCard(card, score);
      if (!mounted || !_current) return;
      setState(() {
        if (!saved) _pending.add(card.id);
        _ratings[card.id] = score;
        final next = _cards.indexWhere(
          (candidate) => !_ratings.containsKey(candidate.id),
          _index + 1,
        );
        final remaining = next < 0
            ? _cards.indexWhere(
                (candidate) => !_ratings.containsKey(candidate.id),
              )
            : next;
        if (remaining < 0) {
          _done = true;
          _slideshow?.cancel();
        } else {
          _index = remaining;
          _resetFace();
        }
      });
      unawaited(
        SoundService().feedback(
          _done ? LuganiFeedback.progress : LuganiFeedback.select,
        ),
      );
      unawaited(_refreshPending());
    } catch (_) {
      if (!mounted || !_current) return;
      _slideshow?.cancel();
      setState(() => _failed = true);
    } finally {
      if (mounted && _current) setState(() => _reviewing = false);
    }
  }

  void _resetFace() {
    _answer = false;
    _hint = false;
    _flip.value = 0;
  }

  void _move(int delta) {
    final next = _index + delta;
    if (_busy || next < 0 || next >= _cards.length) return;
    unawaited(_speech.stop());
    unawaited(SoundService().feedback(LuganiFeedback.select));
    setState(() {
      _index = next;
      _resetFace();
    });
  }

  void _shuffle() {
    if (_busy) return;
    unawaited(_speech.stop());
    setState(() {
      _shuffled = !_shuffled;
      _cards = List.of(_original);
      if (_shuffled) _cards.shuffle();
      final next = _cards.indexWhere((card) => !_ratings.containsKey(card.id));
      _index = next < 0 ? 0 : next;
      _resetFace();
    });
  }

  void _toggleSlideshow() {
    if (_busy) return;
    setState(() {
      if (_slideshow?.isActive ?? false) {
        _slideshow?.cancel();
      } else {
        _slideshow = Timer.periodic(const Duration(seconds: 4), (_) {
          if (!_answer) {
            unawaited(_reveal());
          } else {
            _slideshow?.cancel();
            if (mounted) setState(() {});
          }
        });
      }
    });
  }

  Future<void> _exit() async {
    if (_reviewing || _closing) return;
    if (_done || !_current || _cards.isEmpty) {
      Navigator.pop(context);
      return;
    }
    _closing = true;
    _slideshow?.cancel();
    unawaited(_speech.stop());
    final leave = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: Text(
          vocabText('Pause this review?', 'Tekrara ara verilsin mi?'),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialog, false),
            child: Text(vocabText('Stay in review', 'Tekrara dön')),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialog, true),
            child: Text(vocabText('Pause review', 'Tekrara ara ver')),
          ),
        ],
      ),
    );
    _closing = false;
    if (!mounted) return;
    if (leave == true) {
      _remember();
      Navigator.pop(context);
    } else {
      setState(() {});
    }
  }

  String _hintFor(Flashcard card) {
    if (card.note?.isNotEmpty ?? false) return card.note!;
    final prefix = card.turkishTranslation.characters.take(2).join();
    return vocabText('Starts with “$prefix…”', '“$prefix…” ile başlıyor');
  }

  void _dragEnded([DragEndDetails? _]) {
    final move = vocabularySwipeDirection(_drag, Directionality.of(context));
    setState(() => _drag = 0);
    if (move != 0) _move(move);
  }

  Widget _studyCard(LanguageService lang) {
    final card = _card;
    final direction = Directionality.of(context);
    return TweenAnimationBuilder<double>(
      tween: Tween(end: _drag),
      duration: _drag != 0 || _reduced ? Duration.zero : LuganiMotion.component,
      builder: (context, offset, child) => Transform.translate(
        offset: Offset(offset * .22, 0),
        child: Transform.rotate(
          angle: _reduced ? 0 : offset * .0008,
          child: child,
        ),
      ),
      child: GestureDetector(
        onHorizontalDragUpdate: _busy
            ? null
            : (details) {
                final delta = (_drag + details.delta.dx)
                    .clamp(-96.0, 96.0)
                    .toDouble();
                final towardsNext =
                    (delta < 0) == (direction == TextDirection.ltr);
                if ((towardsNext && _index == _cards.length - 1) ||
                    (!towardsNext && _index == 0)) {
                  setState(() => _drag = 0);
                } else {
                  setState(() => _drag = delta);
                }
              },
        onHorizontalDragEnd: _busy ? null : _dragEnded,
        onHorizontalDragCancel: () => setState(() => _drag = 0),
        child: AnimatedBuilder(
          animation: _flip,
          builder: (context, _) {
            final angle = _flip.value * math.pi;
            final back = _reduced ? _answer : angle >= math.pi / 2;
            final face = _face(card, lang, back);
            final visibleFace = IgnorePointer(
              ignoring: _flip.isAnimating,
              child: ExcludeSemantics(
                excluding: _flip.isAnimating || (back && !_answer),
                child: face,
              ),
            );
            return Transform(
              alignment: Alignment.center,
              transform: Matrix4.identity()
                ..setEntry(3, 2, .001)
                ..rotateY(_reduced ? 0 : angle - (back ? math.pi : 0)),
              child: visibleFace,
            );
          },
        ),
      ),
    );
  }

  Widget _face(Flashcard card, LanguageService lang, bool back) {
    final starred = _starred.contains(card.id);
    final preview = _drag != 0
        ? ((_drag < 0) == (Directionality.of(context) == TextDirection.ltr)
              ? 'next_card'
              : 'previous_card')
        : null;
    return GestureDetector(
      onTap: _busy ? null : _reveal,
      excludeFromSemantics: true,
      child: VocabularyPanel(
        elevated: true,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 244),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      preview != null
                          ? lang.getString(preview)
                          : back
                          ? vocabText('Answer', 'Cevap')
                          : vocabText('Recall the meaning', 'Anlamını hatırla'),
                      style: TextStyle(
                        color: AppTheme.textSecondary,
                        fontWeight: FontWeight.w700,
                        fontSize: 13,
                      ),
                    ),
                  ),
                  IconButton(
                    tooltip: lang.getString(
                      back ? 'listen_translation' : 'listen',
                    ),
                    onPressed: () => _speak(
                      back ? card.turkishTranslation : card.targetWord,
                      back
                          ? 'tr-TR'
                          : TargetLanguage.ttsLocale(card.targetLanguage),
                    ),
                    icon: const LuganiIcon('speaker-high'),
                  ),
                  IconButton(
                    tooltip: vocabText('Star word', 'Kelimeyi yıldızla'),
                    isSelected: starred,
                    onPressed: () {
                      unawaited(SoundService().feedback(LuganiFeedback.toggle));
                      setState(() {
                        if (!_starred.remove(card.id)) _starred.add(card.id);
                      });
                    },
                    icon: const LuganiIcon('bookmark-simple'),
                    selectedIcon: LuganiIcon(
                      'bookmark-simple',
                      color: AppTheme.action,
                    ),
                  ),
                ],
              ),
              Padding(
                padding: const EdgeInsets.symmetric(
                  vertical: 12,
                  horizontal: 4,
                ),
                child: Column(
                  children: [
                    Semantics(
                      header: true,
                      liveRegion: back,
                      child: VocabularyText(
                        back ? card.turkishTranslation : card.targetWord,
                        style: AppTheme.editorial(34),
                        center: true,
                      ),
                    ),
                    if (back) ...[
                      if (card.nativeTranslation != null &&
                          card.nativeTranslation != card.turkishTranslation)
                        _cardLine(card.nativeTranslation!),
                      if (card.exampleSentence?.isNotEmpty ?? false)
                        _cardLine(card.exampleSentence!),
                      if (card.note?.isNotEmpty ?? false) _cardLine(card.note!),
                    ] else if (_hint)
                      _cardLine(_hintFor(card)),
                  ],
                ),
              ),
              Wrap(
                alignment: WrapAlignment.center,
                spacing: 7,
                runSpacing: 5,
                children: [
                  if (back)
                    OutlinedButton(
                      onPressed: _busy ? null : _reveal,
                      child: Text(lang.getString('hide_translation')),
                    )
                  else
                    FilledButton(
                      onPressed: _busy ? null : _reveal,
                      child: Text(lang.getString('reveal_translation')),
                    ),
                  if (!back)
                    TextButton(
                      onPressed: () => setState(() => _hint = !_hint),
                      child: Text(lang.getString('get_hint')),
                    ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _cardLine(String line) => Padding(
    padding: const EdgeInsets.only(top: 8),
    child: VocabularyText(
      line,
      center: true,
      style: TextStyle(color: AppTheme.textSecondary, height: 1.4),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final lang = LanguageService();
    final canStudy = _current && _cards.isNotEmpty && !_done;
    return PopScope(
      canPop: !_reviewing && !canStudy,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _exit();
      },
      child: Scaffold(
        appBar: AppBar(
          leading: IconButton(
            tooltip: vocabText('Close review', 'Tekrarı kapat'),
            onPressed: _reviewing ? null : _exit,
            icon: const LuganiIcon('x'),
          ),
          title: Text(
            lang.getString('flashcards'),
            style: AppTheme.editorial(21),
          ),
          actions: [
            if (canStudy)
              Padding(
                padding: const EdgeInsetsDirectional.only(end: 17),
                child: Center(child: Text('${_index + 1} / ${_cards.length}')),
              ),
          ],
        ),
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 650),
              child: ListView(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
                children: [
                  if (!_current)
                    VocabularyNotice(
                      vocabText(
                        'Your account or language changed. Return to your vocabulary to start again.',
                        'Hesabın veya dilin değişti. Tekrar başlamak için kelimelerine dön.',
                      ),
                      error: true,
                    )
                  else if (_cards.isEmpty)
                    VocabularyPanel(
                      child: Column(
                        children: [
                          const LuganiArt('flashcards', height: 112),
                          Text(
                            vocabText(
                              'You’re all caught up',
                              'Tekrarların tamam',
                            ),
                            style: AppTheme.editorial(23),
                          ),
                          const SizedBox(height: 10),
                          Text(
                            lang.getString('no_cards_due'),
                            textAlign: TextAlign.center,
                          ),
                          const SizedBox(height: 14),
                          FilledButton(
                            onPressed: _exit,
                            child: Text(
                              vocabText('Back to vocabulary', 'Kelimelere dön'),
                            ),
                          ),
                        ],
                      ),
                    )
                  else ...[
                    LuganiProgress(
                      _ratings.length / _cards.length,
                      vocabText('Review progress', 'Tekrar ilerlemesi'),
                    ),
                    const SizedBox(height: 14),
                    if (_failed)
                      VocabularyNotice(
                        lang.getString('review_failed'),
                        error: true,
                      ),
                    if (_done)
                      _results(lang)
                    else ...[
                      AnimatedSwitcher(
                        duration: _reduced
                            ? Duration.zero
                            : LuganiMotion.component,
                        layoutBuilder: (current, previous) =>
                            current ?? const SizedBox.shrink(),
                        child: KeyedSubtree(
                          key: ValueKey(_card.id),
                          child: _studyCard(lang),
                        ),
                      ),
                      if (_answer &&
                          !_flip.isAnimating &&
                          !_ratings.containsKey(_card.id))
                        _ratingPanel(lang),
                      if (_reviewing)
                        const Padding(
                          padding: EdgeInsets.only(top: 10),
                          child: LinearProgressIndicator(),
                        ),
                      const SizedBox(height: 12),
                      Row(
                        children: [
                          IconButton.outlined(
                            tooltip: lang.getString('previous_card'),
                            icon: const LuganiIcon(
                              'caret-left',
                              directional: true,
                            ),
                            onPressed: _busy || _index == 0
                                ? null
                                : () => _move(-1),
                          ),
                          Expanded(
                            child: Text(
                              '${lang.getString('study_remaining')} ${_cards.length - _ratings.length}',
                              textAlign: TextAlign.center,
                              style: TextStyle(
                                color: AppTheme.textSecondary,
                                fontSize: 13,
                              ),
                            ),
                          ),
                          IconButton.outlined(
                            tooltip: lang.getString('next_card'),
                            icon: const LuganiIcon(
                              'arrow-right',
                              directional: true,
                            ),
                            onPressed: _busy || _index + 1 >= _cards.length
                                ? null
                                : () => _move(1),
                          ),
                        ],
                      ),
                      Wrap(
                        alignment: WrapAlignment.center,
                        spacing: 4,
                        children: [
                          TextButton(
                            onPressed: _busy ? null : _shuffle,
                            child: Text(
                              _shuffled
                                  ? vocabText(
                                      'Restore order',
                                      'Sırayı geri yükle',
                                    )
                                  : lang.getString('shuffle_deck'),
                            ),
                          ),
                          TextButton(
                            onPressed: _busy ? null : _toggleSlideshow,
                            child: Text(
                              lang.getString(
                                (_slideshow?.isActive ?? false)
                                    ? 'pause_slideshow'
                                    : 'play_slideshow',
                              ),
                            ),
                          ),
                        ],
                      ),
                    ],
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _ratingPanel(LanguageService lang) {
    final colors = [
      (AppTheme.error, AppTheme.errorSurface),
      (AppTheme.warning, AppTheme.warningSurface),
      (AppTheme.success, AppTheme.successSurface),
    ];
    return Padding(
      padding: const EdgeInsets.only(top: 14),
      child: LayoutBuilder(
        builder: (context, constraints) {
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                lang.getString('review_rating'),
                style: AppTheme.editorial(18),
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 8),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  for (var score = 0; score < 6; score++)
                    SizedBox(
                      width: (constraints.maxWidth - 12) / 3,
                      child: OutlinedButton(
                        onPressed: _reviewing ? null : () => _rate(score),
                        style: OutlinedButton.styleFrom(
                          foregroundColor: colors[score ~/ 2].$1,
                          backgroundColor: colors[score ~/ 2].$2,
                          padding: const EdgeInsets.symmetric(
                            vertical: 7,
                            horizontal: 3,
                          ),
                        ),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              '$score',
                              style: const TextStyle(
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                            Text(
                              lang.getString('review_rating_$score'),
                              textAlign: TextAlign.center,
                              style: const TextStyle(fontSize: 12),
                            ),
                          ],
                        ),
                      ),
                    ),
                ],
              ),
            ],
          );
        },
      ),
    );
  }

  Widget _results(LanguageService lang) => LuganiEntrance(
    duration: _reduced ? Duration.zero : LuganiMotion.celebration,
    child: VocabularyPanel(
      child: Column(
        children: [
          const LuganiArt('trophy', height: 117),
          const SizedBox(height: 12),
          Text(
            lang.getString('review_session_finished'),
            style: AppTheme.editorial(25),
            textAlign: TextAlign.center,
          ),
          const SizedBox(height: 8),
          Text(
            vocabText(
              _ratings.length == 1
                  ? '1 card reviewed'
                  : '${_ratings.length} cards reviewed',
              '${_ratings.length} kart tekrarlandı',
            ),
          ),
          if (_pending.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 12),
              child: VocabularyNotice(lang.getString('review_pending')),
            ),
          const SizedBox(height: 16),
          Wrap(
            alignment: WrapAlignment.center,
            spacing: 8,
            runSpacing: 8,
            children: [
              for (var score = 0; score < 6; score++)
                Chip(
                  label: Text(
                    '${lang.getString('review_rating_$score')} · ${_ratings.values.where((value) => value == score).length}',
                  ),
                ),
            ],
          ),
          const SizedBox(height: 16),
          FilledButton(
            onPressed: _exit,
            child: Text(vocabText('Back to vocabulary', 'Kelimelere dön')),
          ),
        ],
      ),
    ),
  );
}
