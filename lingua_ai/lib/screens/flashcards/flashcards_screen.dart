import 'dart:async';

import 'package:flutter/material.dart';
import '../../core/localization/language_service.dart';
import '../../core/localization/target_language.dart';
import '../../core/localization/target_language_service.dart';
import '../../core/routes/app_routes.dart';
import '../../core/theme/app_theme.dart';
import '../../models/flashcard.dart';
import '../../services/auth_service.dart';
import '../../services/connectivity_service.dart';
import '../../services/data_timeline.dart';
import '../../services/flashcard_service.dart';
import '../../services/offline_queue_service.dart';
import '../../services/sound_service.dart';
import '../../widgets/lugani_learning.dart';
import 'flashcard_review_screen.dart';
import 'vocabulary_editor.dart';
import 'vocabulary_widgets.dart';

class FlashcardsScreen extends StatefulWidget {
  const FlashcardsScreen({super.key});

  @override
  State<FlashcardsScreen> createState() => _FlashcardsScreenState();
}

enum _WordFilter { all, due, starred }

class _FlashcardsScreenState extends State<FlashcardsScreen> {
  final _service = FlashcardService();
  final _speech = VocabularySpeech();
  final _search = TextEditingController();
  final _review = VocabularyReviewDraft();
  Set<String> get _starred => _review.starred;
  late SessionSnapshot _session;
  late int _languageVersion;
  StreamSubscription<void>? _queueChanges;
  int _queueRevision = 0;
  int _loadRevision = 0;
  bool _loading = true;
  bool _checkedRoute = false;
  bool _alphabetical = false;
  String? _errorMessage;
  String _query = '';
  _WordFilter _filter = _WordFilter.all;
  int _pending = 0;
  int _failed = 0;

  bool get _current =>
      _session.isDataCurrent &&
      _languageVersion == TargetLanguageService().languageVersion;

  @override
  void initState() {
    super.initState();
    _session = AuthService().captureSession();
    _languageVersion = TargetLanguageService().languageVersion;
    DataTimeline().addListener(_scopeChanged);
    AuthService().addListener(_scopeChanged);
    TargetLanguageService().addListener(_scopeChanged);
    _queueChanges = OfflineQueueService().changes.listen((_) => _readQueue());
    unawaited(_readQueue());
    unawaited(_refresh());
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_checkedRoute) return;
    _checkedRoute = true;
    final phrase = ModalRoute.of(context)?.settings.arguments;
    if (phrase is! LuganiPhrase) return;
    final current = _captureContext();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (current() &&
          phrase.language == TargetLanguageService().currentLanguage) {
        unawaited(_edit(phrase: phrase));
      }
    });
  }

  bool Function() _captureContext() {
    final session = _session;
    final language = _languageVersion;
    return () =>
        mounted &&
        session.isDataCurrent &&
        TargetLanguageService().languageVersion == language;
  }

  void _scopeChanged() {
    if (!mounted || _current) return;
    unawaited(_speech.stop());
    _session = AuthService().captureSession();
    _languageVersion = TargetLanguageService().languageVersion;
    _search.clear();
    setState(() {
      _query = '';
      _filter = _WordFilter.all;
      _review.clear();
      _pending = 0;
      _failed = 0;
    });
    unawaited(_refresh());
    unawaited(_readQueue());
  }

  @override
  void dispose() {
    DataTimeline().removeListener(_scopeChanged);
    AuthService().removeListener(_scopeChanged);
    TargetLanguageService().removeListener(_scopeChanged);
    unawaited(_queueChanges?.cancel());
    unawaited(_speech.stop());
    _search.dispose();
    super.dispose();
  }

  Future<void> _readQueue() async {
    final current = _captureContext();
    final revision = ++_queueRevision;
    final queue = OfflineQueueService();
    try {
      final pending = await queue.getQueue();
      final failed = await queue.getFailedActions();
      if (!current() || revision != _queueRevision) return;
      setState(() {
        _pending = pending
            .where((item) => item.type.endsWith('flashcard'))
            .length;
        _failed = failed
            .where((item) => item.type.endsWith('flashcard'))
            .length;
      });
    } catch (_) {
      if (current() && revision == _queueRevision) setState(() => _failed = -1);
    }
  }

  Future<void> _refresh() async {
    final current = _captureContext();
    final revision = ++_loadRevision;
    setState(() {
      _loading = true;
      _errorMessage = null;
    });
    try {
      await _service.reloadFlashcards(waitForRemote: true);
    } catch (_) {
      if (current() && revision == _loadRevision) {
        _errorMessage = vocabText(
          'Could not refresh your words.',
          'Kelimelerin yenilenemedi.',
        );
      }
    } finally {
      if (current() && revision == _loadRevision) {
        setState(() => _loading = false);
      }
    }
  }

  void _speak(String text, String locale) {
    final current = _captureContext();
    unawaited(
      _speech.speak(text, locale, () {
        if (current()) showVocabularyAudioError(context);
      }),
    );
  }

  Future<void> _reviewDue() async {
    final current = _captureContext();
    await _speech.stop();
    if (!mounted || !current()) return;
    await Navigator.pushNamed(
      context,
      AppRoutes.flashcardsReview,
      arguments: _review,
    );
    if (current()) await _refresh();
  }

  Future<void> _edit({Flashcard? card, LuganiPhrase? phrase}) async {
    final current = _captureContext();
    await _speech.stop();
    if (!mounted || !current()) return;
    final saved = await showModalBottomSheet<bool>(
      context: context,
      useSafeArea: true,
      isScrollControlled: true,
      isDismissible: false,
      enableDrag: false,
      builder: (_) => VocabularyEditor(
        card: card,
        phrase: phrase,
        isCurrent: current,
        scope: Listenable.merge([
          AuthService(),
          DataTimeline(),
          TargetLanguageService(),
        ]),
        onSave: (word, translation, example, note) => card == null
            ? _service.createFlashcard(
                word,
                translation,
                exampleSentence: example,
                note: note,
              )
            : _service.updateFlashcard(
                card.id,
                word,
                translation,
                exampleSentence: example,
                note: note,
              ),
      ),
    );
    if (!current() || saved != true) return;
    unawaited(SoundService().feedback(LuganiFeedback.confirm));
    _notify(
      LanguageService().getString(
        card == null ? 'flashcard_added_success' : 'flashcard_updated_success',
      ),
    );
  }

  void _notify(String message) {
    ScaffoldMessenger.of(
      context,
    ).showSnackBar(SnackBar(content: Text(message)));
  }

  Future<bool> _remove(Flashcard card) async {
    final current = _captureContext();
    final lang = LanguageService();
    final confirm = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: Text(lang.getString('delete_flashcard_title')),
        content: Text(lang.getString('confirm_delete_card')),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialog, false),
            child: Text(lang.getString('cancel')),
          ),
          FilledButton(
            style: FilledButton.styleFrom(
              backgroundColor: AppTheme.destructive,
              foregroundColor: Theme.of(dialog).colorScheme.onError,
            ),
            onPressed: () => Navigator.pop(dialog, true),
            child: Text(lang.getString('delete')),
          ),
        ],
      ),
    );
    if (confirm != true || !current()) return false;
    try {
      await _service.deleteFlashcard(card.id);
      if (!current()) return false;
      setState(() => _starred.remove(card.id));
      _notify(lang.getString('flashcard_deleted_success'));
      return true;
    } catch (_) {
      if (current()) _notify(lang.getString('failed_delete_card'));
      return false;
    }
  }

  void _toggleStar(String id) {
    unawaited(SoundService().feedback(LuganiFeedback.toggle));
    setState(() {
      if (!_starred.remove(id)) _starred.add(id);
    });
  }

  Future<void> _showDetails(String id) async {
    final current = _captureContext();
    await _speech.stop();
    if (!mounted || !current()) return;
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (route) => _WordDetails(
          id: id,
          current: current,
          starred: _starred,
          onStar: () => _toggleStar(id),
          onEdit: (card) => _edit(card: card),
          onDelete: _remove,
          onSpeak: _speak,
        ),
      ),
    );
    await _speech.stop();
  }

  String _filterName(_WordFilter filter) => switch (filter) {
    _WordFilter.all => vocabText('All words', 'Tüm kelimeler'),
    _WordFilter.due => vocabText('Due for review', 'Tekrar zamanı'),
    _WordFilter.starred => vocabText('Starred', 'Yıldızlılar'),
  };

  Future<void> _showFilters() async {
    final current = _captureContext();
    final choice = await showModalBottomSheet<(_WordFilter, bool)>(
      context: context,
      useSafeArea: true,
      showDragHandle: true,
      builder: (_) => _VocabularyFilters(
        filter: _filter,
        alphabetical: _alphabetical,
        nameOf: _filterName,
      ),
    );
    if (current() && choice != null) {
      setState(() {
        _filter = choice.$1;
        _alphabetical = choice.$2;
      });
    }
  }

  bool _matches(Flashcard card) {
    final query = _query.trim();
    return query.isEmpty ||
        card.targetWord.toLowerCase().contains(query.toLowerCase()) ||
        _turkishLower(card.turkishTranslation).contains(_turkishLower(query)) ||
        (card.nativeTranslation ?? '').toLowerCase().contains(
          query.toLowerCase(),
        );
  }

  String _turkishLower(String text) =>
      text.replaceAll('I', 'ı').replaceAll('İ', 'i').toLowerCase();

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Listenable.merge([
      LanguageService(),
      _service,
      ConnectivityService(),
    ]),
    builder: (context, _) {
      final lang = LanguageService();
      final target = TargetLanguageService();
      final all = _current ? _service.allCards : <Flashcard>[];
      final due = _current
          ? _service.dueCards.map((card) => card.id).toSet()
          : <String>{};
      final words = all
          .where(
            (card) =>
                _matches(card) &&
                switch (_filter) {
                  _WordFilter.all => true,
                  _WordFilter.due => due.contains(card.id),
                  _WordFilter.starred => _starred.contains(card.id),
                },
          )
          .toList();
      if (_alphabetical) {
        words.sort(
          (a, b) =>
              a.targetWord.toLowerCase().compareTo(b.targetWord.toLowerCase()),
        );
      }
      final loadError =
          _errorMessage ??
          (_service.syncFailed
              ? vocabText(
                  'Could not refresh your words.',
                  'Kelimelerin yenilenemedi.',
                )
              : null);
      return Scaffold(
        appBar: AppBar(
          title: Text(
            lang.getString('flashcards'),
            style: AppTheme.editorial(22),
          ),
          actions: [
            TextButton(
              onPressed: _current ? () => _edit() : null,
              child: Text(vocabText('Add word', 'Kelime ekle')),
            ),
            const SizedBox(width: 6),
          ],
        ),
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 850),
              child: RefreshIndicator(
                onRefresh: _refresh,
                child: CustomScrollView(
                  keyboardDismissBehavior:
                      ScrollViewKeyboardDismissBehavior.onDrag,
                  physics: const AlwaysScrollableScrollPhysics(),
                  slivers: [
                    SliverPadding(
                      padding: const EdgeInsets.fromLTRB(16, 5, 16, 12),
                      sliver: SliverList.list(
                        children: [
                          Row(
                            children: [
                              LuganiIcon(
                                'globe',
                                size: 17,
                                color: AppTheme.textSecondary,
                              ),
                              const SizedBox(width: 8),
                              Flexible(
                                child: Text(
                                  target.getLanguageName(
                                    target.currentLanguage,
                                  ),
                                  style: TextStyle(
                                    color: AppTheme.textSecondary,
                                  ),
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 14),
                          if (_loading && all.isEmpty)
                            const LinearProgressIndicator()
                          else
                            _feature(
                              due.length,
                              all.isEmpty,
                              loadError != null,
                            ),
                          if (ConnectivityService().isOffline &&
                              _session.ownerNamespace != 'local_guest')
                            Padding(
                              padding: const EdgeInsets.only(top: 12),
                              child: VocabularyNotice(
                                vocabText(
                                  'Offline. Your saved words are available on this device.',
                                  'Çevrimdışı. Kayıtlı kelimelerin bu cihazda kullanılabilir.',
                                ),
                              ),
                            ),
                          if (_failed != 0 || _pending > 0)
                            Padding(
                              padding: const EdgeInsets.only(top: 12),
                              child: VocabularyNotice(
                                lang.getString(
                                  _failed != 0
                                      ? 'flashcards_sync_failed'
                                      : 'flashcards_sync_pending',
                                ),
                                error: _failed != 0,
                              ),
                            ),
                          if (loadError != null && all.isNotEmpty)
                            Padding(
                              padding: const EdgeInsets.only(top: 12),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  VocabularyNotice(loadError, error: true),
                                  TextButton(
                                    onPressed: _refresh,
                                    child: Text(lang.getString('try_again')),
                                  ),
                                ],
                              ),
                            ),
                          if (loadError == null || all.isNotEmpty) ...[
                            const SizedBox(height: 23),
                            Text(
                              '${vocabText('Saved words', 'Kayıtlı kelimeler')} · ${all.length}',
                              style: AppTheme.editorial(20),
                            ),
                            const SizedBox(height: 10),
                            Row(
                              children: [
                                Expanded(
                                  child: TextField(
                                    controller: _search,
                                    onChanged: (value) =>
                                        setState(() => _query = value),
                                    decoration: InputDecoration(
                                      labelText: vocabText(
                                        'Search words',
                                        'Kelime ara',
                                      ),
                                      suffixIcon: _query.isEmpty
                                          ? null
                                          : IconButton(
                                              tooltip: vocabText(
                                                'Clear search',
                                                'Aramay? temizle',
                                              ),
                                              onPressed: () {
                                                _search.clear();
                                                setState(() => _query = '');
                                              },
                                              icon: const LuganiIcon(
                                                'x',
                                                size: 17,
                                              ),
                                            ),
                                    ),
                                  ),
                                ),
                                const SizedBox(width: 9),
                                OutlinedButton(
                                  onPressed: _showFilters,
                                  child: Text(
                                    vocabText('Filters', 'Filtreler'),
                                  ),
                                ),
                              ],
                            ),
                            if (_filter != _WordFilter.all)
                              Wrap(
                                children: [
                                  InputChip(
                                    label: Text(_filterName(_filter)),
                                    onDeleted: () => setState(
                                      () => _filter = _WordFilter.all,
                                    ),
                                  ),
                                  if (_filter == _WordFilter.starred)
                                    Padding(
                                      padding: const EdgeInsets.symmetric(
                                        vertical: 8,
                                      ),
                                      child: Text(
                                        vocabText(
                                          'Stars stay available while this workspace is open.',
                                          'Yıldızlar bu alan açıkken kullanılabilir.',
                                        ),
                                      ),
                                    ),
                                ],
                              ),
                          ],
                        ],
                      ),
                    ),
                    if (words.isEmpty &&
                        !_loading &&
                        (loadError == null || all.isNotEmpty))
                      SliverPadding(
                        padding: const EdgeInsets.fromLTRB(16, 0, 16, 26),
                        sliver: SliverToBoxAdapter(
                          child: VocabularyPanel(
                            child: Column(
                              children: [
                                const LuganiIcon('book-open'),
                                const SizedBox(height: 8),
                                Text(
                                  all.isEmpty
                                      ? vocabText(
                                          'No saved words yet',
                                          'Henüz kayıtlı kelime yok',
                                        )
                                      : vocabText(
                                          'No matching words',
                                          'Eşleşen kelime yok',
                                        ),
                                  style: AppTheme.editorial(18),
                                  textAlign: TextAlign.center,
                                ),
                              ],
                            ),
                          ),
                        ),
                      )
                    else
                      SliverPadding(
                        padding: const EdgeInsets.fromLTRB(16, 0, 16, 28),
                        sliver: SliverList.separated(
                          itemCount: words.length,
                          separatorBuilder: (_, index) =>
                              const Divider(height: 1),
                          itemBuilder: (context, index) {
                            final card = words[index];
                            return ListTile(
                              contentPadding: const EdgeInsetsDirectional.only(
                                start: 4,
                              ),
                              title: VocabularyText(
                                card.targetWord,
                                style: AppTheme.editorial(17),
                              ),
                              subtitle: VocabularyText(
                                card.turkishTranslation,
                                style: TextStyle(color: AppTheme.textSecondary),
                              ),
                              onTap: () => _showDetails(card.id),
                              trailing: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  if (due.contains(card.id))
                                    Tooltip(
                                      message: _filterName(_WordFilter.due),
                                      child: LuganiIcon(
                                        'lightning',
                                        size: 17,
                                        color: AppTheme.warning,
                                      ),
                                    ),
                                  IconButton(
                                    tooltip: lang.getString('listen'),
                                    onPressed: () => _speak(
                                      card.targetWord,
                                      TargetLanguage.ttsLocale(
                                        target.currentLanguage,
                                      ),
                                    ),
                                    icon: const LuganiIcon(
                                      'speaker-high',
                                      size: 20,
                                    ),
                                  ),
                                  IconButton(
                                    tooltip: vocabText(
                                      'Star word',
                                      'Kelimeyi yıldızla',
                                    ),
                                    isSelected: _starred.contains(card.id),
                                    onPressed: () => _toggleStar(card.id),
                                    icon: const LuganiIcon(
                                      'bookmark-simple',
                                      size: 20,
                                    ),
                                    selectedIcon: LuganiIcon(
                                      'bookmark-simple',
                                      size: 20,
                                      color: AppTheme.action,
                                    ),
                                  ),
                                ],
                              ),
                            );
                          },
                        ),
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

  Widget _feature(int due, bool empty, bool failed) {
    final colors = AppTheme.skill('cards');
    return VocabularyPanel(
      color: colors.surface,
      child: LayoutBuilder(
        builder: (context, constraints) {
          final compact = constraints.maxWidth < 330;
          return Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      _filterName(_WordFilter.due),
                      style: TextStyle(
                        fontSize: 12,
                        color: colors.ink,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    const SizedBox(height: 7),
                    Text(
                      due > 0
                          ? vocabText(
                              due == 1 ? '1 word ready' : '$due words ready',
                              '$due kelime hazır',
                            )
                          : failed
                          ? vocabText('Could not refresh', 'Yenilenemedi')
                          : empty
                          ? vocabText(
                              'Build your first review',
                              'İlk tekrarına hazırlan',
                            )
                          : vocabText(
                              'You’re all caught up',
                              'Tekrarların tamam',
                            ),
                      style: AppTheme.editorial(23),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      due > 0
                          ? vocabText(
                              'Recall the meaning, then rate how well you remembered it.',
                              'Anlamı hatırla, sonra ne kadar iyi hatırladığını değerlendir.',
                            )
                          : failed
                          ? vocabText(
                              'Try again to load your saved words.',
                              'Kayıtlı kelimelerini yüklemek için tekrar dene.',
                            )
                          : empty
                          ? vocabText(
                              'Save a word you want to remember.',
                              'Hatırlamak istediğin bir kelimeyi kaydet.',
                            )
                          : LanguageService().getString('no_cards_due'),
                      style: TextStyle(
                        fontSize: 13,
                        color: AppTheme.textSecondary,
                        height: 1.45,
                      ),
                    ),
                    const SizedBox(height: 12),
                    if (due > 0)
                      FilledButton.icon(
                        onPressed: _failed < 0 ? null : _reviewDue,
                        icon: const LuganiIcon('play', size: 17),
                        label: Text(
                          _review.hasCards
                              ? vocabText('Continue review', 'Tekrara devam et')
                              : vocabText('Start review', 'Tekrarı başlat'),
                        ),
                      )
                    else if (failed)
                      OutlinedButton(
                        onPressed: _refresh,
                        child: Text(LanguageService().getString('try_again')),
                      )
                    else if (empty)
                      OutlinedButton(
                        onPressed: () => _edit(),
                        child: Text(vocabText('Add word', 'Kelime ekle')),
                      ),
                  ],
                ),
              ),
              SizedBox(
                width: compact ? 78 : 130,
                child: const LuganiArt('flashcards'),
              ),
            ],
          );
        },
      ),
    );
  }
}

class _VocabularyFilters extends StatefulWidget {
  const _VocabularyFilters({
    required this.filter,
    required this.alphabetical,
    required this.nameOf,
  });
  final _WordFilter filter;
  final bool alphabetical;
  final String Function(_WordFilter) nameOf;

  @override
  State<_VocabularyFilters> createState() => _VocabularyFiltersState();
}

class _VocabularyFiltersState extends State<_VocabularyFilters> {
  late _WordFilter _filter = widget.filter;
  late bool _alphabetical = widget.alphabetical;

  @override
  Widget build(BuildContext context) => SafeArea(
    child: SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(20, 0, 20, 20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            vocabText('Filter and sort', 'Filtrele ve sırala'),
            style: AppTheme.editorial(22),
          ),
          const SizedBox(height: 12),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (final filter in _WordFilter.values)
                ChoiceChip(
                  label: Text(widget.nameOf(filter)),
                  selected: _filter == filter,
                  onSelected: (_) => setState(() => _filter = filter),
                ),
            ],
          ),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(vocabText('Alphabetical order', 'Alfabetik sıra')),
            value: _alphabetical,
            onChanged: (value) => setState(() => _alphabetical = value),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, (_filter, _alphabetical)),
            child: Text(vocabText('Show words', 'Kelimeleri göster')),
          ),
        ],
      ),
    ),
  );
}

class _WordDetails extends StatefulWidget {
  const _WordDetails({
    required this.id,
    required this.current,
    required this.starred,
    required this.onStar,
    required this.onEdit,
    required this.onDelete,
    required this.onSpeak,
  });
  final String id;
  final bool Function() current;
  final Set<String> starred;
  final VoidCallback onStar;
  final Future<void> Function(Flashcard) onEdit;
  final Future<bool> Function(Flashcard) onDelete;
  final void Function(String, String) onSpeak;

  @override
  State<_WordDetails> createState() => _WordDetailsState();
}

class _WordDetailsState extends State<_WordDetails> {
  bool _deleting = false;

  Future<void> _delete(Flashcard card) async {
    if (_deleting) return;
    setState(() => _deleting = true);
    final done = await widget.onDelete(card);
    if (!mounted) return;
    if (done) {
      Navigator.pop(context);
    } else {
      setState(() => _deleting = false);
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Listenable.merge([
      FlashcardService(),
      AuthService(),
      TargetLanguageService(),
      DataTimeline(),
    ]),
    builder: (context, _) {
      final lang = LanguageService();
      final card = widget.current()
          ? FlashcardService().allCards
                .where((item) => item.id == widget.id)
                .firstOrNull
          : null;
      final examples = <String>{
        if (card?.exampleSentence?.isNotEmpty ?? false) card!.exampleSentence!,
        ...?card?.aiContext.sentences,
      };
      return Scaffold(
        appBar: AppBar(
          title: Text(
            vocabText('Word details', 'Kelime ayrıntıları'),
            style: AppTheme.editorial(21),
          ),
        ),
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 620),
              child: card == null
                  ? Center(
                      child: Text(
                        vocabText(
                          'This word is unavailable.',
                          'Bu kelime kullanılamıyor.',
                        ),
                      ),
                    )
                  : ListView(
                      padding: const EdgeInsets.all(18),
                      children: [
                        Row(
                          children: [
                            Expanded(
                              child: VocabularyText(
                                card.targetWord,
                                style: AppTheme.editorial(32),
                              ),
                            ),
                            IconButton(
                              tooltip: lang.getString('listen'),
                              icon: const LuganiIcon('speaker-high'),
                              onPressed: () => widget.onSpeak(
                                card.targetWord,
                                TargetLanguage.ttsLocale(card.targetLanguage),
                              ),
                            ),
                            IconButton(
                              tooltip: vocabText(
                                'Star word',
                                'Kelimeyi yıldızla',
                              ),
                              isSelected: widget.starred.contains(card.id),
                              icon: const LuganiIcon('bookmark-simple'),
                              selectedIcon: LuganiIcon(
                                'bookmark-simple',
                                color: AppTheme.action,
                              ),
                              onPressed: () {
                                widget.onStar();
                                setState(() {});
                              },
                            ),
                          ],
                        ),
                        const SizedBox(height: 12),
                        VocabularyPanel(
                          color: AppTheme.skill('cards').surface,
                          child: Row(
                            children: [
                              Expanded(
                                child:
                                    _group(vocabText('Translation', 'Çeviri'), [
                                      card.turkishTranslation,
                                      if (card.nativeTranslation != null &&
                                          card.nativeTranslation !=
                                              card.turkishTranslation)
                                        card.nativeTranslation!,
                                    ]),
                              ),
                              IconButton(
                                tooltip: lang.getString('listen_translation'),
                                icon: const LuganiIcon('speaker-high'),
                                onPressed: () => widget.onSpeak(
                                  card.turkishTranslation,
                                  'tr-TR',
                                ),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(height: 18),
                        if (examples.isNotEmpty)
                          _group(vocabText('Examples', 'Örnekler'), examples),
                        if (card.note?.isNotEmpty ?? false)
                          _group(vocabText('Personal note', 'Kişisel not'), [
                            card.note!,
                          ]),
                        if (card.aiContext.mnemonic.isNotEmpty)
                          _group(vocabText('Memory aid', 'Hatırlama ipucu'), [
                            card.aiContext.mnemonic,
                          ]),
                        _group(vocabText('Review', 'Tekrar'), [
                          '${vocabText('Next review', 'Sonraki tekrar')} · ${MaterialLocalizations.of(context).formatMediumDate(card.nextReviewDate.toLocal())}',
                          '${vocabText('Reviews', 'Tekrar sayısı')} · ${card.reviewCount}',
                        ]),
                        Wrap(
                          spacing: 10,
                          runSpacing: 8,
                          children: [
                            OutlinedButton.icon(
                              onPressed: _deleting
                                  ? null
                                  : () => widget.onEdit(card),
                              icon: const LuganiIcon('pencil-line', size: 18),
                              label: Text(
                                vocabText('Edit word', 'Kelimeyi düzenle'),
                              ),
                            ),
                            TextButton(
                              onPressed: _deleting ? null : () => _delete(card),
                              style: TextButton.styleFrom(
                                foregroundColor: AppTheme.error,
                              ),
                              child: Text(lang.getString('delete')),
                            ),
                          ],
                        ),
                      ],
                    ),
            ),
          ),
        ),
      );
    },
  );

  Widget _group(String title, Iterable<String> lines) => Padding(
    padding: const EdgeInsets.only(bottom: 10),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(title, style: AppTheme.editorial(17)),
        for (final line in lines)
          Padding(
            padding: const EdgeInsets.only(top: 5),
            child: VocabularyText(line),
          ),
      ],
    ),
  );
}
