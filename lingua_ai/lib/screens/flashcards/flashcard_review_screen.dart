import '../../services/data_timeline.dart';
import '../../services/auth_service.dart';
import 'dart:async';
import '../../core/localization/target_language.dart';
import '../../widgets/lesson_text.dart';
import 'package:flutter/material.dart';
import '../../core/theme/app_theme.dart';
import '../../core/localization/language_service.dart';
import '../../core/localization/target_language_service.dart';
import '../../models/flashcard.dart';
import '../../services/flashcard_service.dart';
import '../../services/theme_service.dart';
import 'package:flutter_tts/flutter_tts.dart';

class FlashcardReviewScreen extends StatefulWidget {
  const FlashcardReviewScreen({super.key});

  @override
  State<FlashcardReviewScreen> createState() => _FlashcardReviewScreenState();
}

class _FlashcardReviewScreenState extends State<FlashcardReviewScreen> {
  final _session = AuthService().captureSession();
  final _languageVersion = TargetLanguageService().languageVersion;
  bool get _contextCurrent => _session.isDataCurrent &&
      _languageVersion == TargetLanguageService().languageVersion;
  void _onContextChanged() {
    if (_contextCurrent || !mounted) return;
    _slideshowTimer?.cancel();
    setState(() {});
  }
  bool _reviewing = false;
  bool _reviewFailed = false;
  bool _pendingRating = false;
  
  int _currentIndex = 0;
  bool _isFlipped = false;
  bool _isDone = false;
  
  final List<int> _results = [];
  final Set<String> _ratedIds = {};
  List<Flashcard> _dueCards = [];
  List<Flashcard> _originalCards = [];

  // Play/Shuffle/Star/Hint states
  bool _isPlaying = false;
  bool _isShuffled = false;
  Timer? _slideshowTimer;
  final Set<String> _starredCardIds = {};
  bool _hintVisible = false;
  final FlutterTts _flutterTts = FlutterTts();

  @override
  void initState() {
    super.initState();
    DataTimeline().addListener(_onContextChanged);
    AuthService().addListener(_onContextChanged);
    TargetLanguageService().addListener(_onContextChanged);

    // Get due cards from service
    _dueCards = List.from(FlashcardService().dueCards);
    _originalCards = List.from(FlashcardService().dueCards);
  }

  @override
  void dispose() {
    DataTimeline().removeListener(_onContextChanged);
    AuthService().removeListener(_onContextChanged);
    TargetLanguageService().removeListener(_onContextChanged);
    _slideshowTimer?.cancel();
    super.dispose();
  }

  Future<void> _speak(String text, String langCode) async {
    try {
      await _flutterTts.setLanguage(langCode);
      await _flutterTts.setPitch(1.0);
      await _flutterTts.setSpeechRate(0.5);
      await _flutterTts.speak(text);
    } catch (e) {
      debugPrint('Error using TTS: $e');
    }
  }

  void _toggleCard() {
    if (!_reviewing) setState(() => _isFlipped = !_isFlipped);
  }

  Future<void> _handleScore(int score) async {
    if (!_contextCurrent || !mounted || _reviewing || _isDone || !_isFlipped) return;
    final currentCard = _dueCards[_currentIndex];
    if (_ratedIds.contains(currentCard.id)) return;
    setState(() {
      _reviewing = true;
      _reviewFailed = false;
    });
    try {
      final saved = await FlashcardService().reviewCard(currentCard, score);
      if (!_contextCurrent || !mounted) return;
      _pendingRating |= !saved;
      _results.add(score);
      _ratedIds.add(currentCard.id);
      final next = _dueCards.indexWhere((card) => !_ratedIds.contains(card.id), _currentIndex + 1);
      final remaining = next == -1
          ? _dueCards.indexWhere((card) => !_ratedIds.contains(card.id))
          : next;
      if (remaining == -1) {
        _stopSlideshow();
        setState(() => _isDone = true);
      } else {
        setState(() {
          _currentIndex = remaining;
          _isFlipped = false;
          _hintVisible = false;
        });
      }
    } catch (_) {
      if (!_contextCurrent || !mounted) return;
      _stopSlideshow();
      setState(() => _reviewFailed = true);
    } finally {
      if (mounted && _contextCurrent) setState(() => _reviewing = false);
    }
  }

  void _startSlideshow() {
    setState(() {
      _isPlaying = true;
    });
    _slideshowTimer = Timer.periodic(const Duration(seconds: 4), (timer) {
      if (!_isFlipped) {
        _toggleCard();
      } else {
        _stopSlideshow();
      }
    });
  }

  void _stopSlideshow() {
    _slideshowTimer?.cancel();
    setState(() {
      _isPlaying = false;
    });
  }

  void _toggleShuffle() {
    setState(() {
      if (_isShuffled) {
        _dueCards = List.from(_originalCards);
        _isShuffled = false;
      } else {
        _dueCards.shuffle();
        _isShuffled = true;
      }
      final next = _dueCards.indexWhere((card) => !_ratedIds.contains(card.id));
      _currentIndex = next < 0 ? 0 : next;
      _isFlipped = false;
      _hintVisible = false;
    });
  }

  void _toggleStar(String cardId) {
    setState(() {
      if (_starredCardIds.contains(cardId)) {
        _starredCardIds.remove(cardId);
      } else {
        _starredCardIds.add(cardId);
      }
    });
  }

  void _goNextCard() {
    if (_currentIndex + 1 < _dueCards.length) {
      setState(() {
        _currentIndex++;
        _isFlipped = false;
        _hintVisible = false;
      });
    }
  }

  void _goPrevCard() {
    if (_currentIndex > 0) {
      setState(() {
        _currentIndex--;
        _isFlipped = false;
        _hintVisible = false;
      });
    }
  }

  String _getHintText(Flashcard card) {
    if (card.note != null && card.note!.isNotEmpty) {
      return 'Note: ${card.note}';
    }
    if (card.turkishTranslation.isNotEmpty) {
      final len = card.turkishTranslation.length;
      final showLen = len > 2 ? 2 : len;
      return 'Starts with: "${card.turkishTranslation.substring(0, showLen)}..."';
    }
    return 'No hint available';
  }

  Widget _studyCard(Flashcard card, String targetLang, LanguageService lang) {
    final isStarred = _starredCardIds.contains(card.id);
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppTheme.surfaceColor,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: AppTheme.divider),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Wrap(
            alignment: WrapAlignment.end,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              TextButton.icon(
                onPressed: () => setState(() => _hintVisible = !_hintVisible),
                icon: const Icon(Icons.lightbulb_outline),
                label: Text(lang.getString('get_hint')),
              ),
              IconButton(
                tooltip: lang.getString('listen'),
                onPressed: () => _speak(card.targetWord, TargetLanguage.ttsLocale(targetLang)),
                icon: const Icon(Icons.volume_up_outlined),
              ),
              IconButton(
                tooltip: lang.getString('star_card'),
                isSelected: isStarred,
                onPressed: () => _toggleStar(card.id),
                icon: const Icon(Icons.star_outline),
                selectedIcon: const Icon(Icons.star),
              ),
            ],
          ),
          const SizedBox(height: 16),
          Semantics(header: true, child: Text(
            card.targetWord, style: AppTheme.editorial(34), textAlign: TextAlign.center,
            textDirection: lessonTextDirection(card.targetWord),
          )),
          if (_hintVisible)
            Padding(padding: const EdgeInsets.all(10), child: Text(
              _getHintText(card), textAlign: TextAlign.center, style: TextStyle(color: AppTheme.warning),
            )),
          if (_isFlipped) ...[
            const SizedBox(height: 14),
            const Divider(),
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: Semantics(liveRegion: true, child: Text(card.turkishTranslation,
                style: AppTheme.editorial(24), textDirection: lessonTextDirection(card.turkishTranslation))),
              trailing: IconButton(
                tooltip: lang.getString('listen_translation'),
                onPressed: () => _speak(card.turkishTranslation, 'tr-TR'),
                icon: const Icon(Icons.volume_up_outlined),
              ),
            ),
            if (card.exampleSentence?.isNotEmpty ?? false) Text(card.exampleSentence!),
            if (card.note?.isNotEmpty ?? false) Text(card.note!, style: TextStyle(color: AppTheme.textSecondary)),
          ],
          const SizedBox(height: 16),
          if (_isFlipped)
            OutlinedButton(onPressed: _reviewing ? null : _toggleCard,
              child: Text(lang.getString('hide_translation')))
          else
            FilledButton(onPressed: _toggleCard,
              child: Text(lang.getString('reveal_translation'))),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (!_contextCurrent) {
      return Scaffold(appBar: AppBar(title: const Text('Refresh required')),
        body: const Center(child: Padding(padding: EdgeInsets.all(24), child: Text(
          'The account, language or server history changed. Return and refresh before starting a new session.'))));
    }

    return ListenableBuilder(
      listenable: Listenable.merge([LanguageService(), TargetLanguageService(), ThemeService()]),
      builder: (context, child) {
        final lang = LanguageService();
        final targetLang = TargetLanguageService();

        if (_dueCards.isEmpty) {
          return Scaffold(
            body: SafeArea(
              child: Padding(
                padding: const EdgeInsets.all(32),
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  crossAxisAlignment: CrossAxisAlignment.center,
                  children: [
                    Container(
                      width: 80,
                      height: 80,
                      decoration: const BoxDecoration(
                        color: AppTheme.primaryColor,
                        shape: BoxShape.circle,
                      ),
                      child: const Icon(
                        Icons.auto_awesome_rounded,
                        color: Colors.white,
                        size: 36,
                      ),
                    ),
                    const SizedBox(height: 32),
                    Text(
                      lang.getString('all_caught_up'),
                      style: TextStyle(
                        fontSize: 26,
                        fontWeight: FontWeight.w900,
                        color: AppTheme.textPrimary,
                      ),
                      textAlign: TextAlign.center,
                    ),
                    const SizedBox(height: 12),
                    Text(
                      lang.getString('no_cards_due'),
                      style: TextStyle(
                        fontSize: 15,
                        color: AppTheme.textSecondary,
                        fontWeight: FontWeight.w500,
                        height: 1.5,
                      ),
                      textAlign: TextAlign.center,
                    ),
                    const SizedBox(height: 40),
                    SizedBox(
                      width: double.infinity,
                      height: 56,
                      child: ElevatedButton(
                        onPressed: () => Navigator.pop(context),
                        child: Text(
                          lang.getString('back_to_dashboard'),
                          style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          );
        }

        if (_isDone) {
          final avgScore = _results.isEmpty ? 0.0 : _results.reduce((a, b) => a + b) / _results.length;

          return Scaffold(
            body: SafeArea(
              child: Padding(
                padding: const EdgeInsets.all(32),
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  crossAxisAlignment: CrossAxisAlignment.center,
                  children: [
                    Container(
                      width: 80,
                      height: 80,
                      decoration: BoxDecoration(
                        gradient: LinearGradient(
                          colors: [AppTheme.accentColor, Colors.teal.shade400],
                        ),
                        shape: BoxShape.circle,
                      ),
                      child: const Icon(Icons.check_rounded, color: Colors.white, size: 40),
                    ),
                    const SizedBox(height: 32),
                    Text(
                      lang.getString('review_session_finished'),
                      style: TextStyle(fontSize: 28, fontWeight: FontWeight.w900, color: AppTheme.textPrimary),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      "${lang.getString('study_remaining')} ${_dueCards.length - _ratedIds.length}",
                      style: TextStyle(fontSize: 15, color: AppTheme.textSecondary, fontWeight: FontWeight.w600),
                    ),
                    if (_pendingRating)
                      Semantics(liveRegion: true, child: Text(lang.getString('review_pending'))),
                    const SizedBox(height: 32),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 32, vertical: 24),
                      decoration: BoxDecoration(
                        color: AppTheme.accentColor.withValues(alpha: ThemeService().isDarkMode ? 0.15 : 0.1),
                        border: Border.all(color: AppTheme.accentColor.withValues(alpha: ThemeService().isDarkMode ? 0.3 : 0.2)),
                        borderRadius: BorderRadius.circular(24),
                      ),
                      child: Column(
                        children: [
                          Text(
                            '${avgScore.toStringAsFixed(1)} / 5',
                            style: const TextStyle(fontSize: 36, fontWeight: FontWeight.w900, color: AppTheme.accentColor),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            lang.getString('review_session_average'),
                            style: TextStyle(fontSize: 12, color: AppTheme.textSecondary, fontWeight: FontWeight.w700),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 48),
                    SizedBox(
                      width: double.infinity,
                      height: 56,
                      child: ElevatedButton(
                        onPressed: () => Navigator.pop(context),
                        child: Text(
                          lang.getString('back_to_dashboard'),
                          style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          );
        }

        final card = _dueCards[_currentIndex];
        final progressVal = _ratedIds.length / _dueCards.length;

        return Scaffold(
          appBar: AppBar(
            title: Column(
              children: [
                Text(
                  lang.getString('flashcards'),
                  style: TextStyle(fontWeight: FontWeight.w900, fontSize: 20, color: AppTheme.textPrimary),
                ),
                Text(
                  "${lang.getString('study_remaining')} ${_dueCards.length - _ratedIds.length}",
                  style: TextStyle(fontSize: 11, color: AppTheme.textSecondary, fontWeight: FontWeight.w600),
                ),
              ],
            ),
            iconTheme: IconThemeData(color: AppTheme.textPrimary),
          ),
          body: SafeArea(
            top: false,
            child: Align(
              alignment: Alignment.topCenter,
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 600),
                child: ListView(
                  padding: const EdgeInsets.all(16),
                  children: [
                    LinearProgressIndicator(value: progressVal),
                    const SizedBox(height: 13),
                    _studyCard(card, targetLang.currentLanguage, lang),
                    if (_isFlipped && !_ratedIds.contains(card.id)) _buildRatingPanel(lang),
                    if (_reviewFailed)
                      Semantics(liveRegion: true, child: Text(lang.getString('review_failed'),
                        style: TextStyle(color: AppTheme.error))),
                    if (_reviewing) const LinearProgressIndicator(),
                    Wrap(
                      alignment: WrapAlignment.spaceBetween,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        IconButton(
                          tooltip: lang.getString('shuffle_deck'),
                          icon: Icon(_isShuffled ? Icons.shuffle_on : Icons.shuffle),
                          onPressed: _reviewing ? null : _toggleShuffle,
                        ),
                        IconButton(
                          tooltip: lang.getString(_isPlaying ? 'pause_slideshow' : 'play_slideshow'),
                          icon: Icon(_isPlaying ? Icons.pause : Icons.play_arrow),
                          onPressed: _reviewing ? null : _isPlaying ? _stopSlideshow : _startSlideshow,
                        ),
                        IconButton(
                          tooltip: lang.getString('previous_card'),
                          icon: const Icon(Icons.arrow_back),
                          onPressed: _reviewing || _currentIndex == 0 ? null : _goPrevCard,
                        ),
                        Text('${_currentIndex + 1} / ${_dueCards.length}'),
                        IconButton(
                          tooltip: lang.getString('next_card'),
                          icon: const Icon(Icons.arrow_forward),
                          onPressed: _reviewing || _currentIndex + 1 >= _dueCards.length ? null : _goNextCard,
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
  }

  Widget _buildRatingPanel(LanguageService lang) {
    return Padding(
      padding: const EdgeInsets.only(top: 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(lang.getString('review_rating'), style: AppTheme.editorial(19)),
          const SizedBox(height: 8),
          Wrap(
            spacing: 7, runSpacing: 7,
            children: [
              for (var i = 0; i < 6; i++)
                OutlinedButton(
                  onPressed: _reviewing ? null : () => _handleScore(i),
                  child: Text('$i ${lang.getString('review_rating_$i')}'),
                ),
            ],
          ),
        ],
      ),
    );
  }
}
