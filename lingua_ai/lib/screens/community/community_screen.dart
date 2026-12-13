import '../../services/beta_api.dart';
import '../../widgets/safety_actions.dart';
import '../../services/data_timeline.dart';
import 'dart:io';
import 'dart:typed_data';
import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/material.dart';
import '../../services/backend_http.dart' as http;
import '../../core/routes/app_routes.dart';
import '../../services/community_image_access.dart';
import 'package:image_picker/image_picker.dart';
import '../../core/theme/app_theme.dart';
import '../../core/localization/language_service.dart';
import '../../core/localization/target_language_service.dart';
import '../../services/auth_service.dart';
import '../../services/community_service.dart';
import '../../services/theme_service.dart';
import '../../models/community_post.dart';
import '../../widgets/bottom_nav_bar.dart';
import '../../core/config/api_config.dart';
import '../../services/connectivity_service.dart';

class _CommunityPostImage extends StatefulWidget {
  const _CommunityPostImage({
    super.key,
    required this.reference,
    required this.token,
    required this.onError,
  });

  final String reference;
  final String token;
  final Widget Function() onError;

  @override
  State<_CommunityPostImage> createState() => _CommunityPostImageState();
}

class _CommunityPostImageState extends State<_CommunityPostImage> {
  final _client = http.Client();
  late final Future<Uint8List> _bytes = fetchCommunityImage(
    _client, widget.reference, widget.token,
  ).timeout(const Duration(seconds: 15)).whenComplete(_client.close);

  @override
  void dispose() {
    _client.close();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<Uint8List>(
      future: _bytes,
      builder: (context, snapshot) {
        if (snapshot.hasError) return widget.onError();
        final bytes = snapshot.data;
        if (bytes == null) return const SizedBox.shrink();
        // MemoryImage keys use byte-buffer identity. Another session must fetch
        // its own buffer before a decoded image can be displayed.
        return Image.memory(
          bytes,
          fit: BoxFit.cover,
          width: double.infinity,
          errorBuilder: (_, _, _) => widget.onError(),
        );
      },
    );
  }
}

class CommunityScreen extends StatefulWidget {
  const CommunityScreen({super.key});

  @override
  State<CommunityScreen> createState() => _CommunityScreenState();
}

class _CommunityScreenState extends State<CommunityScreen> {
  final CommunityService _communityService = CommunityService();
  final ImagePicker _picker = ImagePicker();

  List<CommunityPost> _posts = [];
  String? _nextCursor;
  bool _loadingMore = false;
  bool _blocking = false;
  bool _isLoading = true;
  String? _errorMessage;

  // Filter Language
  String _selectedLanguage = 'All';
  final List<String> _languages = ['All', 'English', 'German', 'Spanish', 'French', 'Arabic'];


  // Form controllers
  final TextEditingController _postTextController = TextEditingController();
  String _learningLanguage = 'English';
  XFile? _selectedImage;
  bool _isPosting = false;
  late SessionSnapshot _visibleSession;
  int _queryRevision = 0;
  int _feedRevision = 0;
  final Map<String, int> _reactionRevisions = {};

  bool Function() _captureView() {
    final session = _visibleSession;
    final language = _selectedLanguage;
    final revision = _queryRevision;
    return () => mounted && session.isDataCurrent && revision == _queryRevision &&
        language == _selectedLanguage && session.ownerNamespace != 'local_guest';
  }

  void _onSessionChanged() {
    if (_visibleSession.isCurrent) return;
    if (!mounted) return;
    _visibleSession = AuthService().captureSession();
    _queryRevision++;
    _postTextController.clear();
    setState(() {
      _posts = []; _selectedImage = null; _isPosting = false;
    });
    _loadFeed();
  }

  int _timelineRevision = DataTimeline().revision;
  void _onDataTimelineChanged() {
    if (_timelineRevision == DataTimeline().revision) return;
    _timelineRevision = DataTimeline().revision;
    if (!mounted) return;
    _visibleSession = AuthService().captureSession();
    ++_queryRevision;
    setState(() { _posts = []; _isPosting = false; });
    _loadFeed();
  }

  @override
  void initState() {
    super.initState();
    _visibleSession = AuthService().captureSession();
    AuthService().addListener(_onSessionChanged);
    DataTimeline().addListener(_onDataTimelineChanged);
    ConnectivityService().addListener(_onConnectivityChanged);
    // Default learningLanguage to current targetLanguage
    final targetLangCode = TargetLanguageService().currentLanguage;
    _learningLanguage = TargetLanguageService.toFullName(targetLangCode);
    _loadFeed();
  }

  void _onConnectivityChanged() {
    if (ConnectivityService().isOffline) {
      _feedRevision++;
      setState(() { _posts = []; _nextCursor = null; _loadingMore = false; _isLoading = false; });
    } else {
      _loadFeed();
    }
  }

  @override
  void dispose() {
    AuthService().removeListener(_onSessionChanged);
    DataTimeline().removeListener(_onDataTimelineChanged);
    ConnectivityService().removeListener(_onConnectivityChanged);
    _postTextController.dispose();
    super.dispose();
  }

  Future<void> _loadFeed() async {
    if (!mounted) return;
    final session = _visibleSession;
    final viewCurrent = _captureView();
    final revision = ++_feedRevision;
    bool isCurrent() => viewCurrent() && revision == _feedRevision;
    setState(() { _isLoading = true; _errorMessage = null; _posts = []; _nextCursor = null; _loadingMore = false; });
    if (session.ownerNamespace == 'local_guest' || AuthService().token.isEmpty) {
      setState(() { _isLoading = false; _errorMessage = 'Sign in to use Community.'; });
      return;
    }
    try {
      final page = await _communityService.fetchPage(
        language: _selectedLanguage, isCurrent: isCurrent,
        onRecoveryIssue: () {
          if (isCurrent()) {
            ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text(
              'A previous post needs confirmation or recovery. Saved action is preserved.')));
          }
        },
      );
      if (!isCurrent()) return;
      setState(() { _posts = page.items; _nextCursor = page.nextCursor; _isLoading = false; });
    } catch (e) {
      if (!isCurrent()) return;
      setState(() {
        _errorMessage = e.toString().replaceAll('Exception: ', '');
        _isLoading = false;
      });
    }
  }

  Future<void> _loadMore() async {
    final cursor = _nextCursor;
    if (cursor == null || _isLoading || _loadingMore || ConnectivityService().isOffline) return;
    final view = _captureView();
    final revision = _feedRevision;
    bool current() => view() && _feedRevision == revision;
    setState(() => _loadingMore = true);
    try {
      final page = await _communityService.fetchPage(language: _selectedLanguage, cursor: cursor, isCurrent: current);
      if (current()) { setState(() {
        _posts = {for (final post in [..._posts, ...page.items]) post.id: post}.values.toList();
        _nextCursor = page.nextCursor;
      }); }
    } catch (_) {
      if (current()) _safetyMessage('could_not_load_posts');
    } finally {
      if (current()) setState(() => _loadingMore = false);
    }
  }

  void _safetyMessage(String key) {
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(LanguageService().getString(key))));
  }

  Future<void> _changeBlock(String id, bool blocked) async {
    if (_blocking) return;
    final view = _captureView();
    if (!await confirmSafetyAction(context, blocked ? 'block_user' : 'unblock_user',
        blocked ? 'block_confirm' : 'unblock_confirm') || !view()) { return; }
    setState(() => _blocking = true);
    try {
      await BetaApi.block(id, blocked);
      if (view()) {
        if (blocked) setState(() => _posts.removeWhere((post) => post.userId == id));
        _safetyMessage(blocked ? 'block_saved' : 'unblock_saved');
        await _loadFeed();
      }
    } catch (_) {
      if (view()) _safetyMessage('safety_request_failed');
    } finally {
      if (mounted) setState(() => _blocking = false);
    }
  }

  Future<void> _showBlocks() async {
    final view = _captureView();
    final lang = LanguageService();
    try {
      final blocks = await BetaApi.blocks();
      if (!mounted || !view()) return;
      await showDialog<void>(context: context, builder: (dialog) => ListenableBuilder(
        listenable: AuthService(), builder: (_, child) => view() ? child! : const SizedBox.shrink(),
        child: AlertDialog(
        title: Text(lang.getString('blocked_users')),
        content: SizedBox(width: 320, child: ListView(shrinkWrap: true, children: [
          if (blocks.isEmpty) Text(lang.getString('no_blocked_users')),
          for (final block in blocks)
            ListTile(title: Text(block['name'] as String), trailing: TextButton(
              onPressed: () {
                Navigator.pop(dialog);
                if (view()) _changeBlock(block['id'] as String, false);
              }, child: Text(lang.getString('unblock_user')))),
        ])),
        actions: [TextButton(onPressed: () => Navigator.pop(dialog), child: Text(lang.getString('done')))],
      )));
    } catch (_) {
      if (view()) _safetyMessage('safety_request_failed');
    }
  }

  Future<void> _pickImage() async {
    final isCurrent = _captureView();
    if (!isCurrent()) return;
    final lang = LanguageService();
    try {
      final picked = await _picker.pickImage(
        source: ImageSource.gallery,
        imageQuality: 85,
      );
      if (picked != null && isCurrent()) {
        setState(() {
          _selectedImage = picked;
        });
      }
    } catch (e) {
      if (!mounted || !isCurrent()) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('${lang.getString('failed_pick_image')}: $e')),
      );
    }
  }

  void _clearImage() {
    setState(() {
      _selectedImage = null;
    });
  }

  Future<void> _createPost(LanguageService lang) async {
    final isCurrent = _captureView();
    final session = _visibleSession;
    if (!isCurrent() || AuthService().token.isEmpty) return;
    final text = _postTextController.text.trim();
    if (text.isEmpty && _selectedImage == null) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(lang.getString('empty_post_error'))),
      );
      return;
    }

    setState(() => _isPosting = true);

    try {
      await _communityService.createPost(
        learningLanguage: _learningLanguage,
        acceptedRules: true,
        text: text.isNotEmpty ? text : null,
        imagePath: _selectedImage?.path,
        expectedSession: session,
        isCurrent: isCurrent,
      );

      if (!isCurrent()) return;
      _postTextController.clear();
      _clearImage();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(lang.getString('post_shared_success'))),
      );
      _loadFeed();
    } catch (e) {
      if (!isCurrent()) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Could not confirm this post. Saved action is preserved; refresh to recover before posting again.')),
      );
    } finally {
      if (isCurrent()) {
        setState(() => _isPosting = false);
      }
    }
  }

  Future<void> _toggleLike(CommunityPost post) async {
    final viewCurrent = _captureView();
    final revision = (_reactionRevisions[post.id] ?? 0) + 1;
    _reactionRevisions[post.id] = revision;
    bool isCurrent() => viewCurrent() && _reactionRevisions[post.id] == revision;
    final session = _visibleSession;
    if (!isCurrent() || AuthService().token.isEmpty) return;
    _feedRevision++;
    final lang = LanguageService();
    if (ConnectivityService().isOffline) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(lang.getString('offline_community_desc')),
          backgroundColor: Colors.orangeAccent,
          behavior: SnackBarBehavior.floating,
        ),
      );
      return;
    }

    final postId = post.id;
    final previouslyLiked = post.likedByMe;
    final previousCount = post.likesCount;

    // Optimistic UI updates
    setState(() {
      final index = _posts.indexWhere((p) => p.id == postId);
      if (index != -1) {
        _posts[index] = CommunityPost(
          revision: post.revision,
          id: post.id,
          userId: post.userId,
          userName: post.userName,
          learningLanguage: post.learningLanguage,
          text: post.text,
          imageUrl: post.imageUrl,
          likes: post.likes,
          likesCount: previouslyLiked ? (previousCount - 1).clamp(0, previousCount) : previousCount + 1,
          likedByMe: !previouslyLiked,
          createdAt: post.createdAt,
          updatedAt: post.updatedAt,
        );
      }
    });

    try {
      await _communityService.toggleLike(postId: postId, liked: !previouslyLiked, expectedSession: session, isCurrent: isCurrent);
      if (isCurrent()) _loadFeed();
    } catch (e) {
      if (!isCurrent()) return;
      // Show the last known state while an authoritative refresh reconciles it.
      _loadFeed();
      setState(() {
        final index = _posts.indexWhere((p) => p.id == postId);
        if (index != -1) {
          _posts[index] = post;
        }
      });
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('${LanguageService().getString('failed_update_like')}: $e')),
      );
    }
  }

  Future<void> _showEditDialog(CommunityPost post, LanguageService lang) async {
    final isCurrent = _captureView();
    final session = _visibleSession;
    if (!isCurrent()) return;
    final editController = TextEditingController(text: post.text);
    bool isSaving = false;

    showDialog(
      context: context,
      builder: (dialogContext) {
        return StatefulBuilder(
          builder: (statefulContext, setDialogState) {
            return AlertDialog(
              backgroundColor: AppTheme.surfaceColor,
              surfaceTintColor: AppTheme.surfaceColor,
              title: Text(
                lang.getString('edit'),
                style: TextStyle(fontWeight: FontWeight.bold, color: AppTheme.textPrimary),
              ),
              content: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(lang.getString('community_rules')),
                  TextField(
                    controller: editController,
                    maxLines: 4,
                    maxLength: 1000,
                    style: TextStyle(color: AppTheme.textPrimary),
                    decoration: InputDecoration(
                      hintText: lang.getString('share_tip'),
                      hintStyle: TextStyle(color: ThemeService().isDarkMode ? Colors.grey.shade500 : Colors.grey.shade400),
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(16),
                        borderSide: BorderSide(color: ThemeService().isDarkMode ? Colors.white.withValues(alpha: 0.15) : Colors.grey.shade200),
                      ),
                      enabledBorder: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(16),
                        borderSide: BorderSide(color: ThemeService().isDarkMode ? Colors.white.withValues(alpha: 0.15) : Colors.grey.shade200),
                      ),
                      filled: true,
                      fillColor: AppTheme.backgroundColor,
                    ),
                  ),
                ],
              ),
              actions: [
                TextButton(
                  onPressed: isSaving ? null : () => Navigator.pop(dialogContext),
                  child: Text(lang.getString('cancel')),
                ),
                ElevatedButton(
                  onPressed: isSaving
                      ? null
                      : () async {
                          if (!isCurrent()) return;
                          final text = editController.text.trim();
                          if (text.isEmpty && (post.imageUrl == null || post.imageUrl!.isEmpty)) return;

                          setDialogState(() => isSaving = true);
                          try {
                            await _communityService.updatePost(
                              acceptedRules: true,
                              expectedRevision: post.revision,
                              postId: post.id,
                              text: text,
                              expectedSession: session,
                              isCurrent: isCurrent,
                            );
                            if (!dialogContext.mounted || !isCurrent()) return;
                            Navigator.pop(dialogContext);
                            _loadFeed();
                          } catch (e) {
                            if (!statefulContext.mounted || !isCurrent()) return;
                            _loadFeed();
                            ScaffoldMessenger.of(statefulContext).showSnackBar(
                              const SnackBar(content: Text('Edit outcome is uncertain or conflicted. Refresh the feed and check the latest revision before retrying.')),
                            );
                          } finally {
                            if (statefulContext.mounted && isCurrent()) setDialogState(() => isSaving = false);
                          }
                        },
                  style: ElevatedButton.styleFrom(
                    backgroundColor: AppTheme.primaryColor,
                    padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                  ),
                  child: isSaving
                      ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                      : Text(lang.getString('save'), style: const TextStyle(color: Colors.white, fontWeight: FontWeight.bold)),
                ),
              ],
            );
          },
        );
      },
    );
  }

  Future<void> _showDeleteDialog(CommunityPost post, LanguageService lang) async {
    final isCurrent = _captureView();
    final session = _visibleSession;
    if (!isCurrent()) return;
    showDialog(
      context: context,
      builder: (dialogContext) {
        return AlertDialog(
          backgroundColor: AppTheme.surfaceColor,
          surfaceTintColor: AppTheme.surfaceColor,
          title: Text(
            lang.getString('delete_post_title'),
            style: TextStyle(fontWeight: FontWeight.bold, color: AppTheme.textPrimary),
          ),
          content: Text(
            lang.getString('confirm_delete'),
            style: TextStyle(color: AppTheme.textSecondary),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: Text(lang.getString('cancel')),
            ),
            ElevatedButton(
              onPressed: () async {
                try {
                  if (!isCurrent()) return;
                  await _communityService.deletePost(postId: post.id, expectedRevision: post.revision, learningLanguage: post.learningLanguage, expectedSession: session, isCurrent: isCurrent);
                  if (!dialogContext.mounted || !isCurrent()) return;
                  Navigator.pop(dialogContext);
                  
                  if (!mounted) return;
                  ScaffoldMessenger.of(context).showSnackBar(
                    SnackBar(content: Text(lang.getString('post_deleted_success'))),
                  );
                  _loadFeed();
                } catch (e) {
                  if (!dialogContext.mounted || !isCurrent()) return;
                  Navigator.pop(dialogContext);
                  
                  if (!mounted) return;
                  _loadFeed();
                  ScaffoldMessenger.of(context).showSnackBar(
                    const SnackBar(content: Text('Deletion could not be confirmed. Check the refreshed feed before retrying.')),
                  );
                }
              },
              style: ElevatedButton.styleFrom(
                backgroundColor: AppTheme.destructive,
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
              ),
              child: Text(lang.getString('delete'), style: const TextStyle(color: Colors.white, fontWeight: FontWeight.bold)),
            ),
          ],
        );
      },
    );
  }

  String _formatTime(String dateStr) {
    try {
      final d = DateTime.parse(dateStr).toLocal();
      final now = DateTime.now();
      final diff = now.difference(d);
      final lang = LanguageService();

      if (diff.inMinutes < 1) return lang.getString('just_now');
      if (diff.inMinutes < 60) return lang.getString('m_ago').replaceAll('{num}', '${diff.inMinutes}');
      if (diff.inHours < 24) return lang.getString('h_ago').replaceAll('{num}', '${diff.inHours}');
      if (diff.inDays < 7) return lang.getString('d_ago').replaceAll('{num}', '${diff.inDays}');

      return '${d.day}/${d.month}/${d.year}';
    } catch (_) {
      return '';
    }
  }

  Widget _buildOfflineBanner(LanguageService lang) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
      color: Colors.orange.withValues(alpha: 0.1),
      child: Row(
        children: [
          const Icon(Icons.wifi_off_rounded, color: Colors.orangeAccent, size: 20),
          const SizedBox(width: 12),
          Expanded(
            child: Text(
              lang.getString('offline_community_desc'),
              style: const TextStyle(
                color: Colors.orangeAccent,
                fontSize: 12,
                fontWeight: FontWeight.bold,
              ),
            ),
          ),
        ],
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
        final auth = AuthService();
        final isOffline = ConnectivityService().isOffline;

        return Scaffold(
          backgroundColor: AppTheme.backgroundColor,
          appBar: AppBar(
            backgroundColor: AppTheme.surfaceColor,
            elevation: 0,
            title: Text(
              lang.getString('community'),
              style: TextStyle(fontWeight: FontWeight.w900, color: AppTheme.textPrimary),
            ),
            actions: [
              IconButton(
                tooltip: lang.getString('profile'),
                icon: const Icon(Icons.person_outline),
                onPressed: () => Navigator.pushNamed(context, AppRoutes.profile),
              ),
            ],
          ),
          body: SafeArea(
            child: Column(
              children: [
                if (isOffline) _buildOfflineBanner(lang),
                // --- 1. Language Filter row ---
                Container(
                  color: AppTheme.surfaceColor,
                  padding: const EdgeInsets.symmetric(vertical: 12),
                  child: SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    physics: const BouncingScrollPhysics(),
                    padding: const EdgeInsets.symmetric(horizontal: 20),
                    child: Row(
                      children: _languages.map((l) {
                        final isSelected = _selectedLanguage == l;
                        return Padding(
                          padding: const EdgeInsets.only(right: 8.0),
                          child: GestureDetector(
                            onTap: () {
                              setState(() {
                                _queryRevision++;
                                _selectedLanguage = l;
                              });
                              _loadFeed();
                            },
                            child: AnimatedContainer(
                              duration: const Duration(milliseconds: 200),
                              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
                              decoration: BoxDecoration(
                                color: isSelected ? AppTheme.primaryColor.withValues(alpha: 0.1) : AppTheme.surfaceColor,
                                borderRadius: BorderRadius.circular(16),
                                border: Border.all(
                                  color: isSelected
                                      ? AppTheme.primaryColor.withValues(alpha: 0.3)
                                      : (ThemeService().isDarkMode
                                          ? Colors.white.withValues(alpha: 0.08)
                                          : Colors.grey.shade200),
                                ),
                              ),
                              child: Text(
                                l == 'All' ? lang.getString('all_languages') : lang.getString('lang_${l.toLowerCase()}'),
                                style: TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.bold,
                                  color: isSelected ? AppTheme.action : AppTheme.textSecondary,
                                ),
                              ),
                            ),
                          ),
                        );
                      }).toList(),
                    ),
                  ),
                ),

                // --- 2. Main scrolling view (Creation Box + Feed List) ---
                Expanded(
                  child: RefreshIndicator(
                    onRefresh: _loadFeed,
                    color: AppTheme.primaryColor,
                    child: CustomScrollView(
                      physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
                      slivers: [
                        // Creation Box
                        SliverToBoxAdapter(
                          child: _buildCreatePostCard(lang),
                        ),

                        if (auth.token.isNotEmpty && !ConnectivityService().isOffline)
                          SliverToBoxAdapter(child: TextButton(onPressed: _showBlocks,
                            child: Text(lang.getString('blocked_users')))),

                        // Feed Items
                        if (_isLoading && _posts.isEmpty)
                          const SliverFillRemaining(
                            child: Center(
                              child: CircularProgressIndicator(color: AppTheme.primaryColor),
                            ),
                          )
                        else if (_errorMessage != null)
                          SliverFillRemaining(
                            child: Center(
                              child: Padding(
                                padding: const EdgeInsets.all(24.0),
                                child: Column(
                                  mainAxisAlignment: MainAxisAlignment.center,
                                  children: [
                                    const Icon(Icons.error_outline_rounded, color: Colors.red, size: 40),
                                    const SizedBox(height: 12),
                                    Text(
                                      _errorMessage!,
                                      textAlign: TextAlign.center,
                                      style: const TextStyle(fontWeight: FontWeight.bold, color: Colors.red),
                                    ),
                                    const SizedBox(height: 16),
                                    ElevatedButton.icon(
                                      onPressed: _loadFeed,
                                      icon: const Icon(Icons.refresh, color: Colors.white),
                                      label: Text(lang.getString('retry'), style: const TextStyle(color: Colors.white)),
                                      style: ElevatedButton.styleFrom(backgroundColor: AppTheme.primaryColor),
                                    )
                                  ],
                                ),
                              ),
                            ),
                          )
                        else if (_posts.isEmpty)
                          SliverFillRemaining(
                            child: Center(
                              child: Column(
                                mainAxisAlignment: MainAxisAlignment.center,
                                children: [
                                  const Icon(Icons.language_rounded, color: Colors.grey, size: 48),
                                  const SizedBox(height: 16),
                                  Text(
                                    lang.getString('no_posts_yet'),
                                    style: TextStyle(fontWeight: FontWeight.bold, color: AppTheme.textSecondary),
                                  ),
                                ],
                              ),
                            ),
                          )
                        else
                          SliverList(
                            delegate: SliverChildListDelegate(
                              [
                                ..._posts.map((post) => _buildPostCard(post, auth, lang)),
                                if (_nextCursor != null) TextButton(onPressed: _loadingMore ? null : _loadMore,
                                  child: Text(lang.getString(_loadingMore ? 'loading' : 'community_load_more'))),
                              ],
                            ),
                          ),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          ),
          bottomNavigationBar: const BottomNavBar(currentIndex: 3),
        );
      },
    );
  }

  Widget _buildCreatePostCard(LanguageService lang) {
    if (ConnectivityService().isOffline || _visibleSession.ownerNamespace == 'local_guest') {
      return const SizedBox.shrink();
    }
    return Container(
      margin: const EdgeInsets.all(20),
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color: AppTheme.surfaceColor,
        borderRadius: BorderRadius.circular(24),
        boxShadow: AppTheme.cardShadow,
        border: Border.all(
          color: ThemeService().isDarkMode
              ? Colors.white.withValues(alpha: 0.08)
              : Colors.grey.shade100,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            lang.getString('what_did_you_learn'),
            style: TextStyle(fontSize: 14, fontWeight: FontWeight.bold, color: AppTheme.textPrimary),
          ),
          const SizedBox(height: 12),

          // Selector for learning language
          DropdownButtonFormField<String>(
            initialValue: _learningLanguage,
            dropdownColor: AppTheme.surfaceColor,
            style: TextStyle(color: AppTheme.textPrimary, fontSize: 14, fontFamily: 'Outfit'),
            decoration: InputDecoration(
              contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(16),
                borderSide: BorderSide(color: ThemeService().isDarkMode ? Colors.white.withValues(alpha: 0.15) : Colors.grey.shade200),
              ),
              enabledBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(16),
                borderSide: BorderSide(color: ThemeService().isDarkMode ? Colors.white.withValues(alpha: 0.15) : Colors.grey.shade200),
              ),
              filled: true,
              fillColor: AppTheme.backgroundColor,
            ),
            items: _languages.where((l) => l != 'All').map((l) {
              return DropdownMenuItem(
                value: l,
                child: Text(lang.getString('lang_${l.toLowerCase()}'), style: TextStyle(color: AppTheme.textPrimary)),
              );
            }).toList(),
            onChanged: (v) {
              if (v != null) {
                setState(() {
                  _learningLanguage = v;
                });
              }
            },
          ),
          const SizedBox(height: 12),

          // Text Field
          TextField(
            controller: _postTextController,
            maxLines: 3,
            maxLength: 1000,
            style: TextStyle(color: AppTheme.textPrimary),
            decoration: InputDecoration(
              hintText: lang.getString('share_tip'),
              hintStyle: TextStyle(color: ThemeService().isDarkMode ? Colors.grey.shade500 : Colors.grey.shade400, fontSize: 13),
              border: OutlineInputBorder(
                borderRadius: BorderRadius.circular(16),
                borderSide: BorderSide(color: ThemeService().isDarkMode ? Colors.white.withValues(alpha: 0.15) : Colors.grey.shade200),
              ),
              enabledBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(16),
                borderSide: BorderSide(color: ThemeService().isDarkMode ? Colors.white.withValues(alpha: 0.15) : Colors.grey.shade200),
              ),
              filled: true,
              fillColor: AppTheme.backgroundColor,
              contentPadding: const EdgeInsets.all(16),
            ),
          ),

          // Image Preview
          if (_selectedImage != null) ...[
            const SizedBox(height: 12),
            Stack(
              children: [
                ClipRRect(
                  borderRadius: BorderRadius.circular(16),
                  child: kIsWeb
                      ? Image.network(
                          _selectedImage!.path,
                          height: 140,
                          width: double.infinity,
                          fit: BoxFit.cover,
                        )
                      : Image.file(
                          File(_selectedImage!.path),
                          height: 140,
                          width: double.infinity,
                          fit: BoxFit.cover,
                        ),
                ),
                Positioned(
                  top: 8,
                  right: 8,
                  child: GestureDetector(
                    onTap: _clearImage,
                    child: Container(
                      padding: const EdgeInsets.all(6),
                      decoration: const BoxDecoration(
                        color: Colors.black54,
                        shape: BoxShape.circle,
                      ),
                      child: const Icon(Icons.close, color: Colors.white, size: 16),
                    ),
                  ),
                ),
              ],
            ),
          ],
          const SizedBox(height: 16),

          Text(lang.getString('community_rules')),
          // Bottom Buttons
          Row(
            children: [
              IconButton.filledTonal(
                onPressed: _pickImage,
                tooltip: lang.getString('add_image'),
                icon: Icon(Icons.image_rounded, color: AppTheme.action),
                style: IconButton.styleFrom(
                  backgroundColor: AppTheme.primaryColor.withValues(alpha: 0.1),
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: ElevatedButton(
                  onPressed: _isPosting ? null : () => _createPost(lang),
                  style: ElevatedButton.styleFrom(
                    padding: const EdgeInsets.symmetric(vertical: 14),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                  ),
                  child: _isPosting
                      ? SizedBox(
                          width: 20,
                          height: 20,
                          child: CircularProgressIndicator(strokeWidth: 2, color: Theme.of(context).colorScheme.onPrimary),
                        )
                      : Text(
                          lang.getString('post'),
                          style: const TextStyle(fontWeight: FontWeight.bold),
                        ),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildPostCard(CommunityPost post, AuthService auth, LanguageService lang) {
    final isOwner = post.userId == auth.currentUserId;
    final hasLiked = post.likedByMe;
    
    // Construct full image URL
    final String? fullImageUrl = post.imageUrl != null
        ? (post.imageUrl!.startsWith('http')
            ? post.imageUrl
            : '${ApiConfig.baseUrl}${post.imageUrl}')
        : null;

    return Container(
      key: ValueKey(post.id),
      margin: const EdgeInsets.symmetric(horizontal: 20, vertical: 8),
      padding: const EdgeInsets.all(20),
      decoration: BoxDecoration(
        color: AppTheme.surfaceColor,
        borderRadius: BorderRadius.circular(24),
        boxShadow: AppTheme.cardShadow,
        border: Border.all(
          color: ThemeService().isDarkMode
              ? Colors.white.withValues(alpha: 0.08)
              : Colors.grey.shade100,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          // Card Header
          Row(
            children: [
              // User avatar circle
              Container(
                width: 40,
                height: 40,
                decoration: const BoxDecoration(
                  color: AppTheme.primaryColor,
                  shape: BoxShape.circle,
                ),
                child: Center(
                  child: Text(
                    post.userName.isNotEmpty ? post.userName.substring(0, 1).toUpperCase() : 'U',
                    style: const TextStyle(color: Colors.white, fontWeight: FontWeight.bold, fontSize: 16),
                  ),
                ),
              ),
              const SizedBox(width: 12),

              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Wrap(
                      crossAxisAlignment: WrapCrossAlignment.center,
                      spacing: 6,
                      runSpacing: 4,
                      children: [
                        Text(
                          post.userName,
                          style: TextStyle(fontWeight: FontWeight.w800, color: AppTheme.textPrimary, fontSize: 14),
                        ),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                          decoration: BoxDecoration(
                            color: AppTheme.primaryColor.withValues(alpha: 0.05),
                            borderRadius: BorderRadius.circular(8),
                            border: Border.all(color: AppTheme.primaryColor.withValues(alpha: 0.15)),
                          ),
                          child: Text(
                            '${lang.getString('learning')} ${lang.getString('lang_${post.learningLanguage.toLowerCase()}')}',
                            style: TextStyle(
                              fontSize: 10,
                              fontWeight: FontWeight.bold,
                              color: AppTheme.action,
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 2),
                    Text(
                      _formatTime(post.createdAt),
                      style: TextStyle(fontSize: 11, color: AppTheme.textSecondary),
                    ),
                  ],
                ),
              ),

              if (!isOwner && !ConnectivityService().isOffline)
                PopupMenuButton<String>(tooltip: lang.getString('community_actions'),
                  onSelected: (value) {
                    if (value == 'report' || value == 'author') {
                      openContentReport(context, value == 'author' ? 'author' : 'post', post.id);
                    } else {
                      _changeBlock(post.userId, true);
                    }
                  },
                  itemBuilder: (_) => [
                    PopupMenuItem(value: 'report', child: Text(lang.getString('report_content'))),
                    PopupMenuItem(value: 'author', child: Text(lang.getString('report_author'))),
                    PopupMenuItem(value: 'block', child: Text(lang.getString('block_user'))),
                  ],
                ),

              // Owner controls
              if (isOwner)
                PopupMenuButton<String>(
                  icon: Icon(Icons.more_vert, color: AppTheme.textSecondary),
                  color: AppTheme.surfaceColor,
                  onSelected: (v) {
                    if (ConnectivityService().isOffline) {
                      ScaffoldMessenger.of(context).showSnackBar(
                        SnackBar(
                          content: Text(lang.getString('offline_community_desc')),
                          backgroundColor: Colors.orangeAccent,
                          behavior: SnackBarBehavior.floating,
                        ),
                      );
                      return;
                    }
                    if (v == 'edit') {
                      _showEditDialog(post, lang);
                    } else if (v == 'delete') {
                      _showDeleteDialog(post, lang);
                    }
                  },
                  itemBuilder: (context) {
                    return [
                      PopupMenuItem(
                        value: 'edit',
                        child: Row(
                          children: [
                            Icon(Icons.edit_rounded, size: 18, color: AppTheme.textSecondary),
                            const SizedBox(width: 8),
                            Text(lang.getString('edit'), style: TextStyle(color: AppTheme.textPrimary)),
                          ],
                        ),
                      ),
                      PopupMenuItem(
                        value: 'delete',
                        child: Row(
                          children: [
                            Icon(Icons.delete_rounded, size: 18, color: AppTheme.error),
                            const SizedBox(width: 8),
                            Text(
                              lang.getString('delete'),
                              style: TextStyle(color: AppTheme.error),
                            ),
                          ],
                        ),
                      ),
                    ];
                  },
                ),
            ],
          ),
          const SizedBox(height: 16),

          // Post Text
          if (post.text != null && post.text!.isNotEmpty)
            Text(
              post.text!,
              style: TextStyle(fontSize: 14, color: AppTheme.textPrimary, height: 1.4),
            ),

          // Post Image
          if (fullImageUrl != null) ...[
            const SizedBox(height: 12),
            ClipRRect(
              borderRadius: BorderRadius.circular(16),
              child: _CommunityPostImage(
                key: ValueKey((fullImageUrl, auth.sessionVersion)),
                reference: fullImageUrl,
                token: auth.token,
                onError: () {
                  return Container(
                    height: 120,
                    decoration: BoxDecoration(
                      color: ThemeService().isDarkMode ? Colors.white10 : Colors.grey.shade100,
                      borderRadius: BorderRadius.circular(16),
                    ),
                    child: Center(
                      child: Icon(Icons.broken_image_rounded, color: ThemeService().isDarkMode ? Colors.white30 : Colors.grey, size: 28),
                    ),
                  );
                },
              ),
            ),
          ],
          const SizedBox(height: 16),

          // Post Actions (Like only)
          Divider(height: 1, color: ThemeService().isDarkMode ? Colors.white.withValues(alpha: 0.08) : const Color(0xFFF1F5F9)),
          const SizedBox(height: 12),
          GestureDetector(
            onTap: () => _toggleLike(post),
            behavior: HitTestBehavior.opaque,
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(
                  hasLiked ? Icons.favorite_rounded : Icons.favorite_outline_rounded,
                  color: hasLiked ? Colors.red : AppTheme.textSecondary,
                  size: 20,
                ),
                const SizedBox(width: 6),
                Text(
                  '${post.likesCount} ${lang.getString('like')}',
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.bold,
                    color: hasLiked ? Colors.red : AppTheme.textSecondary,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

