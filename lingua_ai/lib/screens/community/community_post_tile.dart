import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../../widgets/lugani_learning.dart';

import '../../core/config/api_config.dart';
import '../../core/localization/language_service.dart';
import '../../core/theme/app_theme.dart';
import '../../core/theme/lugani_motion.dart';
import '../../core/theme/lugani_tokens.dart';
import '../../models/community_post.dart';
import '../../services/auth_service.dart';
import '../../services/backend_http.dart' as http;
import '../../services/community_image_access.dart';
import '../../services/data_timeline.dart';
import '../../widgets/lesson_text.dart';
import '../../widgets/profile_identity.dart';

String communityText(String en, String tr) =>
    LanguageService().currentLanguage == 'tr' ? tr : en;

String communityLanguage(String value) => value == 'All'
    ? LanguageService().getString('all_languages')
    : const ['English', 'German', 'Spanish', 'French', 'Arabic'].contains(value)
    ? LanguageService().getString('lang_${value.toLowerCase()}')
    : value;

class CommunityAvatar extends StatelessWidget {
  const CommunityAvatar(this.name, {super.key});
  final String name;

  @override
  Widget build(BuildContext context) {
    final initials = profileInitials(name);
    return ExcludeSemantics(
      child: CircleAvatar(
        radius: 18,
        backgroundColor: AppTheme.primaryLight,
        foregroundColor: AppTheme.action,
        child: Text(
          initials.isEmpty ? '•' : initials,
          style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w800),
        ),
      ),
    );
  }
}

enum CommunityAction { copy, phrase, edit, delete, report, reportAuthor, block }

class CommunityPostTile extends StatefulWidget {
  const CommunityPostTile({
    super.key,
    required this.post,
    required this.session,
    required this.canInteract,
    required this.own,
    required this.reacting,
    required this.onLike,
    required this.onAction,
    required this.onPhrase,
  });

  final CommunityPost post;
  final SessionSnapshot session;
  final bool canInteract, own, reacting;
  final VoidCallback onLike;
  final ValueChanged<CommunityAction> onAction;
  final ValueChanged<String> onPhrase;

  @override
  State<CommunityPostTile> createState() => _CommunityPostTileState();
}

class _CommunityPostTileState extends State<CommunityPostTile> {
  bool _expanded = false;

  String _time(String value) {
    final date = DateTime.tryParse(value)?.toLocal();
    if (date == null) return '';
    final lang = LanguageService();
    final elapsed = DateTime.now().difference(date);
    if (elapsed.inMinutes < 1) return lang.getString('just_now');
    if (elapsed.inHours < 1) {
      return lang
          .getString('m_ago')
          .replaceAll('{num}', '${elapsed.inMinutes}');
    }
    if (elapsed.inDays < 1) {
      return lang.getString('h_ago').replaceAll('{num}', '${elapsed.inHours}');
    }
    if (elapsed.inDays < 7) {
      return lang.getString('d_ago').replaceAll('{num}', '${elapsed.inDays}');
    }
    return MaterialLocalizations.of(context).formatShortDate(date);
  }

  @override
  Widget build(BuildContext context) {
    final post = widget.post;
    final text = post.text ?? '';
    final lang = LanguageService();
    final hasMore = text.length > 460 || '\n'.allMatches(text).length > 5;
    final like = post.likedByMe;
    return Padding(
      padding: const EdgeInsetsDirectional.fromSTEB(13, 12, 13, 5),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              CommunityAvatar(post.userName),
              const SizedBox(width: 9),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      post.userName,
                      textDirection: lessonTextDirection(post.userName),
                      style: const TextStyle(
                        fontWeight: FontWeight.w800,
                        fontSize: 14,
                      ),
                    ),
                    Text(
                      _time(post.createdAt),
                      style: TextStyle(
                        color: AppTheme.textSecondary,
                        fontSize: 11,
                      ),
                    ),
                  ],
                ),
              ),
              ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 100),
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    color: LuganiTokens.of(context).sidebar,
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 8,
                      vertical: 4,
                    ),
                    child: Text(
                      communityLanguage(post.learningLanguage),
                      style: TextStyle(
                        color: AppTheme.textSecondary,
                        fontSize: 11,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                ),
              ),
              PopupMenuButton<CommunityAction>(
                tooltip: lang.getString('community_actions'),
                icon: const Icon(Icons.more_horiz),
                enabled: widget.canInteract || text.isNotEmpty,
                onSelected: widget.onAction,
                itemBuilder: (_) => [
                  if (text.isNotEmpty)
                    PopupMenuItem(
                      value: CommunityAction.copy,
                      child: Text(
                        communityText(
                          'Copy post text',
                          'Gönderi metnini kopyala',
                        ),
                      ),
                    ),
                  if (widget.canInteract && text.isNotEmpty)
                    PopupMenuItem(
                      value: CommunityAction.phrase,
                      child: Text(
                        communityText('Save a phrase', 'Bir ifade kaydet'),
                      ),
                    ),
                  if (widget.canInteract && widget.own) ...[
                    PopupMenuItem(
                      value: CommunityAction.edit,
                      child: Text(lang.getString('edit')),
                    ),
                    PopupMenuItem(
                      value: CommunityAction.delete,
                      child: Text(lang.getString('delete')),
                    ),
                  ],
                  if (widget.canInteract && !widget.own) ...[
                    PopupMenuItem(
                      value: CommunityAction.report,
                      child: Text(lang.getString('report_content')),
                    ),
                    PopupMenuItem(
                      value: CommunityAction.reportAuthor,
                      child: Text(lang.getString('report_author')),
                    ),
                    PopupMenuItem(
                      value: CommunityAction.block,
                      child: Text(lang.getString('block_user')),
                    ),
                  ],
                ],
              ),
            ],
          ),
          if (text.isNotEmpty) ...[
            const SizedBox(height: 7),
            AnimatedSize(
              duration: LuganiMotion.duration(context, LuganiMotion.disclosure),
              alignment: AlignmentDirectional.topStart,
              child: SelectableText(
                hasMore && !_expanded && text.characters.length > 460
                    ? '${text.characters.take(460)}…'
                    : text,
                maxLines: hasMore && !_expanded ? 6 : null,
                textDirection: lessonTextDirection(text),
                style: const TextStyle(fontSize: 14, height: 1.58),
                contextMenuBuilder: (context, editable) {
                  final value = editable.textEditingValue;
                  final selection = value.selection.isValid
                      ? value.selection.textInside(value.text).trim()
                      : '';
                  return AdaptiveTextSelectionToolbar.buttonItems(
                    anchors: editable.contextMenuAnchors,
                    buttonItems: [
                      ...editable.contextMenuButtonItems,
                      if (widget.canInteract && selection.isNotEmpty)
                        ContextMenuButtonItem(
                          label: communityText(
                            'Use selection',
                            'Seçimi kullan',
                          ),
                          onPressed: () {
                            ContextMenuController.removeAny();
                            widget.onPhrase(selection);
                          },
                        ),
                    ],
                  );
                },
              ),
            ),
            if (hasMore)
              Align(
                alignment: AlignmentDirectional.centerStart,
                child: TextButton(
                  onPressed: () => setState(() => _expanded = !_expanded),
                  child: Text(
                    _expanded
                        ? communityText('Show less', 'Daha az göster')
                        : communityText('Read more', 'Devamını oku'),
                  ),
                ),
              ),
          ],
          if (post.imageUrl case final image?) ...[
            const SizedBox(height: 9),
            CommunityPostImage(
              key: ValueKey((image, widget.session.revision)),
              reference: image,
              session: widget.session,
            ),
          ],
          Align(
            alignment: AlignmentDirectional.centerStart,
            child: Semantics(
              selected: like,
              child: TextButton.icon(
                onPressed: widget.canInteract && !widget.reacting
                    ? widget.onLike
                    : null,
                icon: AnimatedSwitcher(
                  duration: LuganiMotion.duration(context, LuganiMotion.hover),
                  transitionBuilder: (child, animation) =>
                      ScaleTransition(scale: animation, child: child),
                  child: Icon(
                    like ? Icons.favorite : Icons.favorite_border,
                    key: ValueKey(like),
                    size: 19,
                    color: like ? AppTheme.action : AppTheme.textSecondary,
                  ),
                ),
                label: Text(
                  '${post.likesCount}',
                  semanticsLabel: like
                      ? communityText(
                          'Remove like, ${post.likesCount} likes',
                          'Beğeniyi kaldır, ${post.likesCount} beğeni',
                        )
                      : communityText(
                          'Like post, ${post.likesCount} likes',
                          'Gönderiyi beğen, ${post.likesCount} beğeni',
                        ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class CommunityPostImage extends StatefulWidget {
  const CommunityPostImage({
    super.key,
    required this.reference,
    required this.session,
  });
  final String reference;
  final SessionSnapshot session;

  @override
  State<CommunityPostImage> createState() => _CommunityPostImageState();
}

class _CommunityPostImageState extends State<CommunityPostImage> {
  http.Client? _client;
  late Future<Uint8List> _bytes;
  MemoryImage? _provider;

  @override
  void initState() {
    super.initState();
    _load();
  }

  void _load() {
    _provider?.evict();
    _provider = null;
    final client = http.Client();
    _client = client;
    final reference =
        Uri.tryParse(ApiConfig.baseUrl)?.resolve(widget.reference).toString() ??
        '';
    _bytes = fetchCommunityImage(client, reference, AuthService().token)
        .timeout(const Duration(seconds: 15))
        .whenComplete(() {
          if (_client == client) _client = null;
          client.close();
        });
  }

  @override
  void dispose() {
    _client?.close();
    _provider?.evict();
    super.dispose();
  }

  Widget _status({required bool failed}) => SizedBox(
    height: 116,
    child: Center(
      child: failed
          ? TextButton.icon(
              onPressed: () => setState(_load),
              icon: const Icon(Icons.refresh),
              label: Text(
                communityText(
                  'Image unavailable · Retry',
                  'Görsel kullanılamıyor · Tekrar dene',
                ),
              ),
            )
          : Text(communityText('Loading image…', 'Görsel yükleniyor…')),
    ),
  );

  @override
  Widget build(BuildContext context) => ClipRRect(
    borderRadius: BorderRadius.circular(13),
    child: ColoredBox(
      color: LuganiTokens.of(context).sidebar,
      child: FutureBuilder<Uint8List>(
        future: _bytes,
        builder: (context, snapshot) {
          if (!widget.session.isDataCurrent) return const SizedBox.shrink();
          if (snapshot.hasError) return _status(failed: true);
          if (!snapshot.hasData ||
              snapshot.connectionState != ConnectionState.done) {
            return _status(failed: false);
          }
          final provider = _provider ??= MemoryImage(snapshot.data!);
          final label = communityText(
            'Attached post image',
            'Gönderiye eklenen görsel',
          );
          return InkWell(
            onTap: () => showDialog<void>(
              context: context,
              builder: (context) => ListenableBuilder(
                listenable: Listenable.merge([AuthService(), DataTimeline()]),
                builder: (context, _) => !widget.session.isDataCurrent
                    ? const SizedBox.shrink()
                    : Dialog(
                        child: Padding(
                          padding: const EdgeInsets.all(12),
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Row(
                                children: [
                                  Expanded(
                                    child: Text(
                                      label,
                                      style: AppTheme.editorial(18),
                                    ),
                                  ),
                                  IconButton(
                                    tooltip: communityText(
                                      'Close image',
                                      'Görseli kapat',
                                    ),
                                    onPressed: () => Navigator.pop(context),
                                    icon: const LuganiIcon('x'),
                                  ),
                                ],
                              ),
                              ConstrainedBox(
                                constraints: BoxConstraints(
                                  maxHeight:
                                      MediaQuery.sizeOf(context).height * .65,
                                ),
                                child: InteractiveViewer(
                                  child: Image(
                                    image: provider,
                                    fit: BoxFit.contain,
                                    semanticLabel: label,
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
              ),
            ),
            child: Semantics(
              button: true,
              label: communityText('View attached image', 'Eklenen görseli aç'),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxHeight: 390),
                child: Image(
                  image: provider,
                  fit: BoxFit.contain,
                  semanticLabel: label,
                  errorBuilder: (_, _, _) => _status(failed: true),
                ),
              ),
            ),
          );
        },
      ),
    ),
  );
}
