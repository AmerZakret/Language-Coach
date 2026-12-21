import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import '../../widgets/lugani_learning.dart';

import '../../core/localization/language_service.dart';
import '../../core/theme/app_theme.dart';
import '../../core/theme/lugani_motion.dart';
import '../../models/community_post.dart';
import '../../services/auth_service.dart';
import '../../services/connectivity_service.dart';
import '../../widgets/lesson_text.dart';
import 'community_post_tile.dart';

const communityLanguages = ['English', 'German', 'Spanish', 'French', 'Arabic'];

class CommunityComposer extends StatefulWidget {
  const CommunityComposer({
    super.key,
    this.post,
    this.starter,
    this.pickOnOpen = false,
    required this.language,
    required this.session,
    required this.scope,
    required this.isCurrent,
    required this.onSubmit,
  });

  final CommunityPost? post;
  final String? starter;
  final bool pickOnOpen;
  final String language;
  final SessionSnapshot session;
  final Listenable scope;
  final bool Function() isCurrent;
  final Future<void> Function(
    String text,
    String language,
    XFile? image,
    bool remove,
  )
  onSubmit;

  @override
  State<CommunityComposer> createState() => _CommunityComposerState();
}

class _CommunityComposerState extends State<CommunityComposer> {
  final _picker = ImagePicker();
  late final _text = TextEditingController(
    text: widget.post?.text ?? widget.starter ?? '',
  );
  late String _language = widget.language;
  XFile? _file;
  Uint8List? _preview;
  String? _error;
  bool _remove = false, _picking = false, _busy = false, _confirming = false;

  @override
  void initState() {
    super.initState();
    if (widget.pickOnOpen) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _pick();
      });
    }
  }

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Future<void> _pick() async {
    if (_picking ||
        _busy ||
        !widget.isCurrent() ||
        ConnectivityService().isOffline) {
      return;
    }
    setState(() => _picking = true);
    try {
      final file = await _picker.pickImage(source: ImageSource.gallery);
      if (file == null || !mounted || !widget.isCurrent()) return;
      final size = await file.length();
      final extension = file.name.split('.').last.toLowerCase();
      if (!mounted || !widget.isCurrent()) return;
      if (size == 0 ||
          size > 5 * 1024 * 1024 ||
          !const ['jpeg', 'jpg', 'png', 'webp'].contains(extension)) {
        setState(
          () => _error = communityText(
            'Choose a JPEG, PNG, or WebP image up to 5 MB.',
            'En fazla 5 MB boyutunda JPEG, PNG veya WebP seç.',
          ),
        );
        return;
      }
      final bytes = await file.readAsBytes();
      if (!mounted || !widget.isCurrent()) return;
      setState(() {
        _file = file;
        _preview = bytes;
        _remove = false;
        _error = null;
      });
    } catch (_) {
      if (mounted && widget.isCurrent()) {
        setState(
          () => _error = LanguageService().getString('failed_pick_image'),
        );
      }
    } finally {
      if (mounted) setState(() => _picking = false);
    }
  }

  Future<void> _close() async {
    if (_busy || _confirming) return;
    final dirty =
        _text.text != (widget.post?.text ?? '') ||
        _file != null ||
        _remove ||
        _language != widget.language;
    if (dirty && widget.isCurrent()) {
      _confirming = true;
      final discard = await showDialog<bool>(
        context: context,
        builder: (dialog) => AlertDialog(
          title: Text(
            communityText('Discard this draft?', 'Taslak silinsin mi?'),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialog, false),
              child: Text(
                communityText('Keep editing', 'Düzenlemeye devam et'),
              ),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(dialog, true),
              child: Text(communityText('Discard draft', 'Taslağı sil')),
            ),
          ],
        ),
      );
      _confirming = false;
      if (discard != true || !mounted) return;
    }
    Navigator.pop(context);
  }

  bool get _hasImage =>
      _file != null || (!_remove && widget.post?.imageUrl != null);

  Future<void> _save() async {
    final text = _text.text.trim();
    if (_busy ||
        _picking ||
        !widget.isCurrent() ||
        ConnectivityService().isOffline ||
        (text.isEmpty && !_hasImage) ||
        _text.text.length > 1000) {
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    FocusScope.of(context).unfocus();
    try {
      await widget.onSubmit(text, _language, _file, _remove);
      if (mounted && widget.isCurrent()) Navigator.pop(context, true);
    } catch (_) {
      if (mounted && widget.isCurrent()) {
        setState(
          () => _error = widget.post == null
              ? communityText(
                  'Publication could not be confirmed. Your draft is still here. Reconnect or refresh before retrying.',
                  'Gönderi onaylanamadı. Taslağın duruyor. Tekrar denemeden önce yeniden bağlan veya akışı yenile.',
                )
              : communityText(
                  'The edit could not be confirmed. Keep your draft and check the latest post before retrying.',
                  'Düzenleme onaylanamadı. Taslağını sakla ve tekrar denemeden önce son gönderiyi kontrol et.',
                ),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _close();
      },
      child: ListenableBuilder(
        listenable: widget.scope,
        builder: (context, _) {
          if (!widget.isCurrent()) {
            WidgetsBinding.instance.addPostFrameCallback((_) {
              if (context.mounted &&
                  !widget.isCurrent() &&
                  ModalRoute.of(context)?.isCurrent == true) {
                Navigator.pop(context);
              }
            });
            return const SizedBox.shrink();
          }
          final lang = LanguageService();
          final offline = ConnectivityService().isOffline;
          final editing = widget.post != null;
          final preview = _preview;
          final reference = widget.post?.imageUrl;
          return Padding(
            padding: EdgeInsets.only(
              bottom: MediaQuery.viewInsetsOf(context).bottom,
            ),
            child: SafeArea(
              top: false,
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(18, 4, 18, 18),
                child: LuganiEntrance(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              editing
                                  ? communityText(
                                      'Edit post',
                                      'Gönderiyi düzenle',
                                    )
                                  : communityText(
                                      'Create post',
                                      'Gönderi oluştur',
                                    ),
                              style: AppTheme.editorial(23),
                            ),
                          ),
                          IconButton(
                            tooltip: lang.getString('cancel'),
                            onPressed: _busy ? null : _close,
                            icon: const LuganiIcon('x'),
                          ),
                        ],
                      ),
                      Text(
                        communityText(
                          'Your post is visible to signed-in community members.',
                          'Gönderini oturum açmış topluluk üyeleri görebilir.',
                        ),
                        style: TextStyle(color: AppTheme.textSecondary),
                      ),
                      const SizedBox(height: 12),
                      if (!editing)
                        Wrap(
                          spacing: 6,
                          runSpacing: 3,
                          children: [
                            for (final (label, starter) in [
                              (
                                communityText('Ask a question', 'Soru sor'),
                                communityText(
                                  'Can someone explain the difference between…',
                                  'Birisi aralarındaki farkı açıklayabilir mi…',
                                ),
                              ),
                              (
                                communityText(
                                  'Writing feedback',
                                  'Yazma geri bildirimi',
                                ),
                                communityText(
                                  'Could someone help me improve this sentence?\n\n',
                                  'Bu cümleyi geliştirmeme yardım edebilir misiniz?\n\n',
                                ),
                              ),
                              (
                                communityText('Share a tip', 'İpucu paylaş'),
                                communityText(
                                  'Today I learned…',
                                  'Bugün öğrendim ki…',
                                ),
                              ),
                            ])
                              ActionChip(
                                label: Text(label),
                                onPressed: _busy || _text.text.trim().isNotEmpty
                                    ? null
                                    : () {
                                        _text.value = TextEditingValue(
                                          text: starter,
                                          selection: TextSelection.collapsed(
                                            offset: starter.length,
                                          ),
                                        );
                                        setState(() {});
                                      },
                              ),
                          ],
                        ),
                      const SizedBox(height: 8),
                      TextField(
                        controller: _text,
                        enabled: !_busy,
                        maxLength: 1000,
                        minLines: 3,
                        maxLines: 6,
                        textDirection: lessonTextDirection(_text.text),
                        onChanged: (_) => setState(() {}),
                        decoration: InputDecoration(
                          labelText: communityText(
                            'Post text',
                            'Gönderi metni',
                          ),
                          hintText: communityText(
                            'Share a question, an idea, or something you learned…',
                            'Bir soru, fikir veya öğrendiğin bir şeyi paylaş…',
                          ),
                        ),
                      ),
                      if (!editing)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 9),
                          child: DropdownButtonFormField<String>(
                            initialValue: _language,
                            decoration: InputDecoration(
                              labelText: communityText(
                                'Post language',
                                'Gönderi dili',
                              ),
                            ),
                            items: [
                              for (final value in communityLanguages)
                                DropdownMenuItem(
                                  value: value,
                                  child: Text(communityLanguage(value)),
                                ),
                            ],
                            isExpanded: true,
                            onChanged: _busy
                                ? null
                                : (value) {
                                    if (value != null) {
                                      setState(() => _language = value);
                                    }
                                  },
                          ),
                        ),
                      if (preview != null)
                        ConstrainedBox(
                          constraints: const BoxConstraints(maxHeight: 160),
                          child: Image.memory(
                            preview,
                            fit: BoxFit.contain,
                            semanticLabel: communityText(
                              'Selected image preview',
                              'Seçilen görselin önizlemesi',
                            ),
                            errorBuilder: (_, _, _) => Text(
                              communityText(
                                'Image preview unavailable',
                                'Görsel önizlemesi kullanılamıyor',
                              ),
                            ),
                          ),
                        )
                      else if (!_remove && reference != null)
                        CommunityPostImage(
                          reference: reference,
                          session: widget.session,
                        ),
                      Wrap(
                        spacing: 6,
                        children: [
                          OutlinedButton.icon(
                            onPressed: _busy || _picking || offline
                                ? null
                                : _pick,
                            icon: const Icon(Icons.image_outlined, size: 17),
                            label: Text(
                              _hasImage
                                  ? communityText(
                                      'Replace image',
                                      'Görseli değiştir',
                                    )
                                  : lang.getString('add_image'),
                            ),
                          ),
                          if (_hasImage)
                            TextButton(
                              onPressed: _busy || _picking
                                  ? null
                                  : () => setState(() {
                                      _remove =
                                          _file == null && reference != null;
                                      _file = null;
                                      _preview = null;
                                    }),
                              child: Text(lang.getString('remove_image')),
                            ),
                        ],
                      ),
                      ExpansionTile(
                        tilePadding: EdgeInsets.zero,
                        childrenPadding: const EdgeInsets.only(bottom: 8),
                        title: Text(
                          communityText(
                            'Community guidelines',
                            'Topluluk kuralları',
                          ),
                          style: TextStyle(
                            color: AppTheme.textSecondary,
                            fontSize: 13,
                          ),
                        ),
                        children: [Text(lang.getString('community_rules'))],
                      ),
                      if (_error case final error?)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 8),
                          child: Semantics(
                            liveRegion: true,
                            child: Text(error),
                          ),
                        ),
                      if (offline)
                        Text(
                          communityText(
                            'Reconnect to publish. Your draft is still here.',
                            'Paylaşmak için yeniden bağlan. Taslağın duruyor.',
                          ),
                        ),
                      FilledButton(
                        onPressed:
                            _busy ||
                                _picking ||
                                offline ||
                                (_text.text.trim().isEmpty && !_hasImage)
                            ? null
                            : _save,
                        child: Text(
                          _busy
                              ? (editing
                                    ? communityText('Saving…', 'Kaydediliyor…')
                                    : lang.getString('posting'))
                              : lang.getString(editing ? 'save' : 'post'),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}
