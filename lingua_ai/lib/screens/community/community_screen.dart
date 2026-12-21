import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_tts/flutter_tts.dart';
import '../../widgets/lugani_learning.dart';

import '../../core/localization/language_service.dart';
import '../../core/localization/target_language.dart';
import '../../core/localization/target_language_service.dart';
import '../../core/routes/app_routes.dart';
import '../../core/theme/app_theme.dart';
import '../../core/theme/lugani_motion.dart';
import '../../widgets/lesson_text.dart';
import '../../models/community_post.dart';
import '../../services/auth_service.dart';
import '../../services/beta_api.dart';
import '../../services/community_service.dart';
import '../../services/connectivity_service.dart';
import '../../services/data_timeline.dart';
import '../../services/flashcard_service.dart';
import '../../services/sound_service.dart';
import '../../services/theme_service.dart';
import '../../widgets/bottom_nav_bar.dart';
import '../../widgets/safety_actions.dart';
import '../flashcards/vocabulary_editor.dart';
import 'community_composer.dart';
import 'community_post_tile.dart';

class CommunityScreen extends StatefulWidget {
  const CommunityScreen({super.key});

  @override
  State<CommunityScreen> createState() => _CommunityScreenState();
}

class _CommunityScreenState extends State<CommunityScreen> {
  final _service = CommunityService();
  final _search = TextEditingController();
  final _speaker = FlutterTts();
  final _reactions = <(int, String)>{};
  final _deletions = <(int, String)>{};
  late SessionSnapshot _session;
  late final _scope = Listenable.merge([
    AuthService(),
    DataTimeline(),
    ConnectivityService(),
    TargetLanguageService(),
    LanguageService(),
    ThemeService(),
  ]);
  List<CommunityPost> _posts = [];
  String? _cursor;
  String _filter = 'All';
  bool _loading = true, _more = false, _error = false, _blocking = false;
  int _generation = 0, _feedRevision = 0;

  bool get _authorized =>
      _session.ownerNamespace != 'local_guest' &&
      AuthService().token.isNotEmpty;
  bool get _online => !ConnectivityService().isOffline;

  bool Function() _captureView() {
    final session = _session;
    final generation = _generation;
    return () =>
        mounted &&
        session.isDataCurrent &&
        generation == _generation &&
        _authorized;
  }

  @override
  void initState() {
    super.initState();
    _session = AuthService().captureSession();
    AuthService().addListener(_onSession);
    DataTimeline().addListener(_onSession);
    ConnectivityService().addListener(_onNetwork);
    _load();
  }

  void _onSession() {
    if (_session.isDataCurrent || !mounted) return;
    _session = AuthService().captureSession();
    _generation++;
    _search.clear();
    unawaited(_stopSpeaking());
    _load();
  }

  void _onNetwork() => _load();

  Future<void> _stopSpeaking() async {
    try {
      await _speaker.stop();
    } catch (_) {
      /* Speech is optional. */
    }
  }

  @override
  void dispose() {
    AuthService().removeListener(_onSession);
    DataTimeline().removeListener(_onSession);
    ConnectivityService().removeListener(_onNetwork);
    _search.dispose();
    unawaited(_stopSpeaking());
    super.dispose();
  }

  Future<void> _load({bool clear = true}) async {
    final current = _captureView();
    final revision = ++_feedRevision;
    bool active() => current() && revision == _feedRevision;
    setState(() {
      if (clear || !_online) _posts = [];
      _cursor = null;
      _loading = _authorized && _online;
      _more = false;
      _error = false;
    });
    if (!_authorized || !_online || !active()) return;
    try {
      final page = await _service.fetchPage(
        language: _filter,
        isCurrent: active,
        onRecoveryIssue: () {
          if (active()) {
            _notify(
              communityText(
                'A previous post still needs confirmation.',
                'Önceki bir gönderinin onaylanması gerekiyor.',
              ),
            );
          }
        },
      );
      if (active()) {
        setState(() {
          _posts = page.items;
          _cursor = page.nextCursor;
          _loading = false;
        });
      }
    } catch (_) {
      if (active()) {
        setState(() {
          _posts = [];
          _loading = false;
          _error = true;
        });
      }
    }
  }

  Future<void> _loadMore() async {
    final cursor = _cursor;
    if (cursor == null || _loading || _more || !_online) return;
    final current = _captureView();
    final revision = _feedRevision;
    bool active() => current() && revision == _feedRevision;
    if (!active()) return;
    setState(() => _more = true);
    try {
      final page = await _service.fetchPage(
        language: _filter,
        cursor: cursor,
        isCurrent: active,
      );
      if (active()) {
        setState(() {
          _posts = {
            for (final post in [..._posts, ...page.items]) post.id: post,
          }.values.toList();
          _cursor = page.nextCursor == cursor ? null : page.nextCursor;
        });
      }
    } catch (_) {
      if (active()) _notify(LanguageService().getString('error_loading_posts'));
    } finally {
      if (active()) setState(() => _more = false);
    }
  }

  void _notify(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(
      context,
    ).showSnackBar(SnackBar(content: Text(message)));
  }

  Future<void> _compose({
    CommunityPost? post,
    String? starter,
    bool image = false,
  }) async {
    final current = _captureView();
    final identity = _session;
    if (!current() ||
        !_online ||
        (post != null && post.userId != identity.userId)) {
      return;
    }
    final result = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      isDismissible: false,
      enableDrag: false,
      showDragHandle: true,
      builder: (_) => CommunityComposer(
        post: post,
        starter: starter,
        pickOnOpen: image,
        language: TargetLanguage.name(TargetLanguageService().currentLanguage),
        session: identity,
        scope: _scope,
        isCurrent: current,
        onSubmit: (text, language, file, remove) async {
          if (!current() || !_online) {
            throw StateError('Community scope changed');
          }
          if (post == null) {
            await _service.createPost(
              acceptedRules: true,
              learningLanguage: language,
              text: text,
              imagePath: file?.path,
              imageName: file?.name,
              expectedSession: identity,
              isCurrent: current,
            );
          } else {
            await _service.updatePost(
              acceptedRules: true,
              expectedRevision: post.revision,
              postId: post.id,
              text: text,
              newImagePath: file?.path,
              newImageName: file?.name,
              removeImage: remove ? true : null,
              expectedSession: identity,
              isCurrent: current,
            );
          }
        },
      ),
    );
    if (!current() || result != true) return;
    unawaited(SoundService().feedback(LuganiFeedback.confirm));
    _notify(
      post == null
          ? LanguageService().getString('post_shared_success')
          : communityText('Post updated.', 'Gönderi güncellendi.'),
    );
    await _load(clear: false);
  }

  CommunityPost _reaction(CommunityPost post, bool liked, int count) =>
      CommunityPost(
        revision: post.revision,
        id: post.id,
        userId: post.userId,
        userName: post.userName,
        learningLanguage: post.learningLanguage,
        text: post.text,
        imageUrl: post.imageUrl,
        likes: post.likes,
        likesCount: count,
        likedByMe: liked,
        createdAt: post.createdAt,
        updatedAt: post.updatedAt,
      );

  Future<void> _toggleLike(CommunityPost post) async {
    final current = _captureView();
    final identity = _session;
    final operation = (_generation, post.id);
    if (!current() || !_online || !_reactions.add(operation)) return;
    final liked = !post.likedByMe;
    _feedRevision++;
    setState(() {
      _more = false;
      _posts = [
        for (final item in _posts)
          item.id == post.id
              ? _reaction(
                  item,
                  liked,
                  (item.likesCount + (liked ? 1 : -1)).clamp(
                    0,
                    item.likesCount + 1,
                  ),
                )
              : item,
      ];
    });
    try {
      final response = await _service.toggleLike(
        postId: post.id,
        liked: liked,
        expectedSession: identity,
        isCurrent: current,
      );
      if (current()) {
        setState(
          () => _posts = [
            for (final item in _posts)
              item.id == post.id
                  ? _reaction(
                      item,
                      response['likedByMe'] as bool,
                      response['likesCount'] as int,
                    )
                  : item,
          ],
        );
      }
    } catch (_) {
      if (!current()) return;
      setState(
        () => _posts = [
          for (final item in _posts) item.id == post.id ? post : item,
        ],
      );
      _notify(LanguageService().getString('failed_update_like'));
      unawaited(_load(clear: false));
    } finally {
      _reactions.remove(operation);
      if (current()) setState(() {});
    }
  }

  Future<void> _delete(CommunityPost post) async {
    final current = _captureView();
    final session = _session;
    if (!current() || !_online || post.userId != session.userId) return;
    final operation = (_generation, post.id);
    if (!_deletions.add(operation)) return;
    try {
      if (!await confirmSafetyAction(
            context,
            'delete_post_title',
            'delete_post_warning',
          ) ||
          !current() ||
          !_online) {
        return;
      }
      await _service.deletePost(
        postId: post.id,
        expectedRevision: post.revision,
        learningLanguage: post.learningLanguage,
        expectedSession: session,
        isCurrent: current,
      );
      if (!current()) return;
      setState(() => _posts.removeWhere((item) => item.id == post.id));
      _notify(LanguageService().getString('post_deleted_success'));
      await _load(clear: false);
    } catch (_) {
      if (current()) {
        _notify(
          communityText(
            'Deletion could not be confirmed. Check the refreshed feed before retrying.',
            'Silme onaylanamadı. Tekrar denemeden önce güncel akışı kontrol et.',
          ),
        );
        await _load(clear: false);
      }
    } finally {
      _deletions.remove(operation);
    }
  }

  Future<void> _changeBlock(String id, bool blocked) async {
    final current = _captureView();
    if (_blocking || !current() || !_online) return;
    _blocking = true;
    final lang = LanguageService();
    try {
      if (!await confirmSafetyAction(
            context,
            blocked ? 'block_user' : 'unblock_user',
            blocked ? 'block_confirm' : 'unblock_confirm',
          ) ||
          !current() ||
          !_online) {
        return;
      }
      await BetaApi.block(id, blocked);
      if (!current()) return;
      if (blocked) {
        setState(() => _posts.removeWhere((post) => post.userId == id));
      }
      _notify(lang.getString(blocked ? 'block_saved' : 'unblock_saved'));
      await _load(clear: false);
    } catch (_) {
      if (current()) _notify(lang.getString('safety_request_failed'));
    } finally {
      _blocking = false;
    }
  }

  Future<void> _showBlocks() async {
    final current = _captureView();
    final lang = LanguageService();
    if (!current() || !_online) return;
    try {
      final blocks = await BetaApi.blocks();
      if (!mounted || !current()) return;
      final selected = await showDialog<String>(
        context: context,
        builder: (_) => ListenableBuilder(
          listenable: _scope,
          builder: (dialog, _) => !current()
              ? const SizedBox.shrink()
              : AlertDialog(
                  title: Text(lang.getString('blocked_users')),
                  content: SizedBox(
                    width: 320,
                    child: ListView(
                      shrinkWrap: true,
                      children: [
                        if (blocks.isEmpty)
                          Text(lang.getString('no_blocked_users')),
                        for (final block in blocks)
                          ListTile(
                            title: Text(block['name'] as String),
                            trailing: TextButton(
                              onPressed: () =>
                                  Navigator.pop(dialog, block['id'] as String),
                              child: Text(lang.getString('unblock_user')),
                            ),
                          ),
                      ],
                    ),
                  ),
                  actions: [
                    TextButton(
                      onPressed: () => Navigator.pop(dialog),
                      child: Text(communityText('Done', 'Tamam')),
                    ),
                  ],
                ),
        ),
      );
      if (selected != null && current()) await _changeBlock(selected, false);
    } catch (_) {
      if (current()) _notify(lang.getString('safety_request_failed'));
    }
  }

  Future<void> _listen(String value, String language) async {
    final current = _captureView();
    try {
      await _stopSpeaking();
      if (!current()) return;
      await _speaker.setLanguage(TargetLanguage.ttsLocale(language));
      if (current()) await _speaker.speak(value);
    } catch (_) {
      if (current()) {
        _notify(
          communityText(
            'Pronunciation is unavailable.',
            'Sesli okuma kullanılamıyor.',
          ),
        );
      }
    }
  }

  Future<void> _selectPhrase(CommunityPost post, String selection) async {
    final current = _captureView();
    final target = TargetLanguageService().currentLanguage;
    if (!current()) return;
    bool wordCurrent() =>
        current() && TargetLanguageService().currentLanguage == target;
    final sameLanguage =
        target == TargetLanguage.tryCode(post.learningLanguage);
    final text = await showDialog<String>(
      context: context,
      builder: (_) => ListenableBuilder(
        listenable: _scope,
        builder: (dialog, _) => !wordCurrent()
            ? const SizedBox.shrink()
            : _CommunityPhraseDialog(
                selection: selection,
                allowSave: sameLanguage,
                onListen: (phrase) => _listen(phrase, post.learningLanguage),
              ),
      ),
    );
    if (!mounted || text == null || !wordCurrent() || !sameLanguage) return;
    final service = FlashcardService();
    bool pending = false;
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      isDismissible: false,
      enableDrag: false,
      builder: (_) => VocabularyEditor(
        phrase: (
          text: text,
          translation: '',
          locale: TargetLanguage.ttsLocale(target),
          language: target,
        ),
        scope: _scope,
        isCurrent: wordCurrent,
        onSave: (word, translation, example, note) async {
          if (!wordCurrent() ||
              service.allCards.any((item) => item.targetWord == word)) {
            throw StateError('Word already saved');
          }
          await service.createFlashcard(
            word,
            translation,
            exampleSentence: example,
            note: note,
          );
          if (!wordCurrent()) return;
          final card = service.allCards
              .where(
                (card) =>
                    card.targetWord == word &&
                    card.turkishTranslation == translation,
              )
              .firstOrNull;
          if (card == null) throw StateError('Word confirmation pending');
          pending = card.id.startsWith('local_');
        },
      ),
    );
    if (saved != true || !wordCurrent()) return;
    unawaited(SoundService().feedback(LuganiFeedback.confirm));
    _notify(
      pending
          ? LanguageService().getString('flashcards_sync_pending')
          : communityText('Word saved.', 'Kelime kaydedildi.'),
    );
  }

  Future<void> _postAction(CommunityPost post, CommunityAction action) async {
    if (!_captureView()()) return;
    switch (action) {
      case CommunityAction.copy:
        await Clipboard.setData(ClipboardData(text: post.text ?? ''));
      case CommunityAction.phrase:
        await _selectPhrase(post, '');
      case CommunityAction.edit:
        await _compose(post: post);
      case CommunityAction.delete:
        await _delete(post);
      case CommunityAction.report:
        if (_online) await openContentReport(context, 'post', post.id);
      case CommunityAction.reportAuthor:
        if (_online) await openContentReport(context, 'author', post.id);
      case CommunityAction.block:
        await _changeBlock(post.userId, true);
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: _scope,
    builder: (context, _) {
      final lang = LanguageService();
      final authorized = _authorized && _session.isDataCurrent;
      final interact = authorized && _online;
      final query = _search.text.trim().toLowerCase();
      final posts = !interact
          ? <CommunityPost>[]
          : query.isEmpty
          ? _posts
          : _posts
                .where(
                  (post) =>
                      (post.text ?? '').toLowerCase().contains(query) ||
                      post.userName.toLowerCase().contains(query),
                )
                .toList();
      return Scaffold(
        backgroundColor: AppTheme.backgroundColor,
        appBar: AppBar(
          title: Text(
            lang.getString('community'),
            style: AppTheme.editorial(24),
          ),
          backgroundColor: AppTheme.backgroundColor,
          actions: [
            if (interact)
              IconButton(
                tooltip: lang.getString('blocked_users'),
                onPressed: _showBlocks,
                icon: const Icon(Icons.shield_outlined),
              ),
            IconButton(
              tooltip: lang.getString('profile'),
              icon: const LuganiIcon('user'),
              onPressed: () => Navigator.pushNamed(context, AppRoutes.profile),
            ),
          ],
        ),
        bottomNavigationBar: const BottomNavBar(currentIndex: 4),
        body: SafeArea(
          bottom: false,
          child: Align(
            alignment: Alignment.topCenter,
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 700),
              child: RefreshIndicator(
                onRefresh: _load,
                child: CustomScrollView(
                  physics: const AlwaysScrollableScrollPhysics(),
                  slivers: [
                    SliverPadding(
                      padding: const EdgeInsetsDirectional.fromSTEB(
                        16,
                        5,
                        16,
                        13,
                      ),
                      sliver: SliverToBoxAdapter(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            Text(
                              communityText(
                                'Share what you’re learning. Practice with other learners.',
                                'Öğrendiklerini paylaş. Diğer öğrencilerle pratik yap.',
                              ),
                              style: TextStyle(
                                color: AppTheme.textSecondary,
                                fontSize: 13,
                              ),
                            ),
                            const SizedBox(height: 9),
                            SingleChildScrollView(
                              scrollDirection: Axis.horizontal,
                              child: Row(
                                children: [
                                  for (final language in [
                                    'All',
                                    ...communityLanguages,
                                  ])
                                    Padding(
                                      padding: const EdgeInsetsDirectional.only(
                                        end: 5,
                                      ),
                                      child: ChoiceChip(
                                        label: Text(
                                          communityLanguage(language),
                                        ),
                                        selected: language == _filter,
                                        showCheckmark: false,
                                        selectedColor: AppTheme.primaryLight,
                                        side: BorderSide(
                                          color: language == _filter
                                              ? AppTheme.action
                                              : AppTheme.divider,
                                        ),
                                        backgroundColor: AppTheme.surfaceColor,
                                        labelStyle: TextStyle(
                                          color: language == _filter
                                              ? AppTheme.action
                                              : AppTheme.textSecondary,
                                          fontWeight: FontWeight.w700,
                                        ),
                                        onSelected: (selected) {
                                          if (!selected ||
                                              _filter == language) {
                                            return;
                                          }
                                          _generation++;
                                          _filter = language;
                                          _search.clear();
                                          unawaited(_load());
                                        },
                                      ),
                                    ),
                                ],
                              ),
                            ),
                            if (interact) ...[
                              const SizedBox(height: 4),
                              TextField(
                                controller: _search,
                                onChanged: (_) => setState(() {}),
                                textInputAction: TextInputAction.search,
                                decoration: InputDecoration(
                                  hintText: communityText(
                                    'Search loaded posts',
                                    'Yüklenen gönderileri ara',
                                  ),
                                  prefixIcon: const Icon(
                                    Icons.search,
                                    size: 18,
                                  ),
                                  isDense: true,
                                  suffixIcon: query.isEmpty
                                      ? null
                                      : IconButton(
                                          tooltip: communityText(
                                            'Clear search',
                                            'Aramayı temizle',
                                          ),
                                          onPressed: () =>
                                              setState(_search.clear),
                                          icon: const LuganiIcon('x', size: 18),
                                        ),
                                ),
                              ),
                              const SizedBox(height: 10),
                              DecoratedBox(
                                decoration: BoxDecoration(
                                  color: AppTheme.surfaceColor,
                                  borderRadius: BorderRadius.circular(15),
                                  border: Border.all(color: AppTheme.divider),
                                ),
                                child: Padding(
                                  padding: const EdgeInsetsDirectional.fromSTEB(
                                    10,
                                    3,
                                    5,
                                    3,
                                  ),
                                  child: Row(
                                    children: [
                                      CommunityAvatar(
                                        AuthService().currentUserName,
                                      ),
                                      const SizedBox(width: 4),
                                      Expanded(
                                        child: TextButton(
                                          onPressed: _compose,
                                          style: TextButton.styleFrom(
                                            alignment: AlignmentDirectional
                                                .centerStart,
                                          ),
                                          child: Text(
                                            communityText(
                                              'Create post',
                                              'Gönderi oluştur',
                                            ),
                                          ),
                                        ),
                                      ),
                                      IconButton(
                                        tooltip: communityText(
                                          'Start an image post',
                                          'Görselli gönderi oluştur',
                                        ),
                                        onPressed: () => _compose(image: true),
                                        icon: const Icon(Icons.image_outlined),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                              const SizedBox(height: 6),
                              Align(
                                alignment: AlignmentDirectional.centerStart,
                                child: TextButton.icon(
                                  onPressed: () => _compose(
                                    starter: communityText(
                                      'A place I love is…',
                                      'Sevdiğim bir yer…',
                                    ),
                                  ),
                                  icon: const LuganiIcon(
                                    'pencil-line',
                                    size: 17,
                                  ),
                                  label: Text(
                                    communityText(
                                      'Writing prompt: describe a place you love',
                                      'Yazma önerisi: sevdiğin bir yeri anlat',
                                    ),
                                  ),
                                ),
                              ),
                            ],
                          ],
                        ),
                      ),
                    ),
                    if (!_online ||
                        !authorized ||
                        _loading ||
                        _error ||
                        posts.isEmpty)
                      SliverToBoxAdapter(
                        child: Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 18),
                          child: AnimatedSwitcher(
                            duration: LuganiMotion.duration(
                              context,
                              LuganiMotion.component,
                            ),
                            child: !_online
                                ? _state(
                                    'offline',
                                    Icons.wifi_off_outlined,
                                    communityText(
                                      'Reconnect to view the feed.',
                                      'Akışı görmek için yeniden bağlan.',
                                    ),
                                  )
                                : !authorized
                                ? _state(
                                    'guest',
                                    Icons.groups_outlined,
                                    communityText(
                                      'Sign in to use Community',
                                      'Topluluğu kullanmak için giriş yap',
                                    ),
                                    button: communityText(
                                      'Sign in',
                                      'Giriş yap',
                                    ),
                                    action: () => Navigator.pushNamed(
                                      context,
                                      AppRoutes.login,
                                    ),
                                  )
                                : _loading
                                ? _state(
                                    'loading',
                                    Icons.chat_bubble_outline,
                                    communityText(
                                      'Loading posts…',
                                      'Gönderiler yükleniyor…',
                                    ),
                                    progress: true,
                                  )
                                : _error
                                ? _state(
                                    'error',
                                    Icons.error_outline,
                                    lang.getString('error_loading_posts'),
                                    button: communityText(
                                      'Try again',
                                      'Tekrar dene',
                                    ),
                                    action: _load,
                                  )
                                : _state(
                                    'empty',
                                    Icons.chat_bubble_outline,
                                    query.isNotEmpty
                                        ? communityText(
                                            'No matches in loaded posts',
                                            'Yüklenen gönderilerde eşleşme yok',
                                          )
                                        : _filter == 'All'
                                        ? lang.getString('no_posts_yet')
                                        : communityText(
                                            'No posts in this language yet',
                                            'Bu dilde henüz gönderi yok',
                                          ),
                                  ),
                          ),
                        ),
                      )
                    else
                      SliverPadding(
                        padding: const EdgeInsets.symmetric(horizontal: 16),
                        sliver: SliverList.builder(
                          itemCount: posts.length,
                          itemBuilder: (context, index) {
                            final post = posts[index];
                            final first = index == 0;
                            final last = index == posts.length - 1;
                            return DecoratedBox(
                              key: ValueKey((post.id, _generation)),
                              decoration: BoxDecoration(
                                color: AppTheme.surfaceColor,
                                borderRadius: BorderRadius.vertical(
                                  top: first
                                      ? const Radius.circular(16)
                                      : Radius.zero,
                                  bottom: last
                                      ? const Radius.circular(16)
                                      : Radius.zero,
                                ),
                              ),
                              child: Column(
                                children: [
                                  if (!first)
                                    Divider(height: 1, color: AppTheme.divider),
                                  CommunityPostTile(
                                    key: ValueKey(post.id),
                                    post: post,
                                    session: _session,
                                    canInteract: interact,
                                    own: post.userId == _session.userId,
                                    reacting: _reactions.contains((
                                      _generation,
                                      post.id,
                                    )),
                                    onLike: () => _toggleLike(post),
                                    onAction: (action) =>
                                        _postAction(post, action),
                                    onPhrase: (text) =>
                                        _selectPhrase(post, text),
                                  ),
                                ],
                              ),
                            );
                          },
                        ),
                      ),
                    if (_cursor != null && interact)
                      SliverToBoxAdapter(
                        child: Center(
                          child: Padding(
                            padding: const EdgeInsets.all(12),
                            child: OutlinedButton(
                              onPressed: _more ? null : _loadMore,
                              child: Text(
                                _more
                                    ? communityText(
                                        'Loading posts…',
                                        'Gönderiler yükleniyor…',
                                      )
                                    : lang.getString('community_load_more'),
                              ),
                            ),
                          ),
                        ),
                      ),
                    const SliverToBoxAdapter(child: SizedBox(height: 20)),
                  ],
                ),
              ),
            ),
          ),
        ),
      );
    },
  );

  Widget _state(
    String key,
    IconData icon,
    String message, {
    String? button,
    VoidCallback? action,
    bool progress = false,
  }) => Padding(
    key: ValueKey(key),
    padding: const EdgeInsets.symmetric(vertical: 26, horizontal: 9),
    child: Column(
      children: [
        if (progress)
          const LinearProgressIndicator()
        else
          Icon(icon, color: AppTheme.action, size: 32),
        const SizedBox(height: 12),
        Text(
          message,
          textAlign: TextAlign.center,
          style: AppTheme.editorial(17),
        ),
        if (button != null && action != null)
          Padding(
            padding: const EdgeInsets.only(top: 10),
            child: OutlinedButton(onPressed: action, child: Text(button)),
          ),
      ],
    ),
  );
}

class _CommunityPhraseDialog extends StatefulWidget {
  const _CommunityPhraseDialog({
    required this.selection,
    required this.allowSave,
    required this.onListen,
  });
  final String selection;
  final bool allowSave;
  final ValueChanged<String> onListen;

  @override
  State<_CommunityPhraseDialog> createState() => _CommunityPhraseDialogState();
}

class _CommunityPhraseDialogState extends State<_CommunityPhraseDialog> {
  late final _text = TextEditingController(
    text: widget.selection.trim().characters.take(100).join(),
  );

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final value = _text.text.trim();
    return AlertDialog(
      scrollable: true,
      title: Text(
        communityText('Save a word or phrase', 'Kelime veya ifade kaydet'),
      ),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          TextField(
            controller: _text,
            maxLength: 100,
            textDirection: lessonTextDirection(_text.text),
            decoration: InputDecoration(
              labelText: communityText('Word or phrase', 'Kelime veya ifade'),
            ),
            onChanged: (_) => setState(() {}),
          ),
          if (!widget.allowSave)
            Text(
              communityText(
                'Switch your learning language to save this phrase in its language.',
                'Bu ifadeyi kendi dilinde kaydetmek için öğrenme dilini değiştir.',
              ),
            ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(context),
          child: Text(LanguageService().getString('cancel')),
        ),
        TextButton(
          onPressed: value.isEmpty
              ? null
              : () => Clipboard.setData(ClipboardData(text: value)),
          child: Text(communityText('Copy', 'Kopyala')),
        ),
        TextButton(
          onPressed: value.isEmpty ? null : () => widget.onListen(value),
          child: Text(communityText('Listen', 'Dinle')),
        ),
        FilledButton(
          onPressed: value.isEmpty || !widget.allowSave
              ? null
              : () => Navigator.pop(context, value),
          child: Text(
            communityText('Add to vocabulary', 'Kelime listesine ekle'),
          ),
        ),
      ],
    );
  }
}
