import 'dart:async';
import 'package:flutter/material.dart';
import '../../services/auth_service.dart';
import '../../services/sound_service.dart';
import '../../services/user_api_service.dart';
import 'personal_copy.dart';

class EditProfileScreen extends StatefulWidget {
  const EditProfileScreen({super.key});

  @override
  State<EditProfileScreen> createState() => _EditProfileScreenState();
}

class _EditProfileScreenState extends State<EditProfileScreen> {
  final _auth = AuthService();
  final _form = GlobalKey<FormState>();
  late final SessionSnapshot _session;
  late final _original = _auth.currentUserName.trim();
  late final _controller = TextEditingController(text: _original);
  bool _saving = false;
  bool _failed = false;
  bool _canClose = false;

  bool get _dirty => _controller.text.trim() != _original;

  @override
  void initState() {
    super.initState();
    // Capture the owner and the original value before the first frame.
    _session = _auth.captureSession();
    _controller.addListener(_draftChanged);
  }

  void _draftChanged() => setState(() => _failed = false);

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  Future<void> _cancel() async {
    if (_saving) return;
    final discard =
        !_dirty ||
        !_session.isCurrent ||
        await showDialog<bool>(
              context: context,
              builder: (dialog) => AlertDialog(
                title: Text(personalText('discard_title')),
                content: Text(personalText('discard_body')),
                actions: [
                  TextButton(
                    onPressed: () => Navigator.pop(dialog, false),
                    child: Text(personalText('keep_editing')),
                  ),
                  FilledButton(
                    onPressed: () => Navigator.pop(dialog, true),
                    child: Text(personalText('discard')),
                  ),
                ],
              ),
            ) ==
            true;
    if (discard && mounted) _close(false);
  }

  void _close(bool saved) {
    setState(() => _canClose = true);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && ModalRoute.of(context)?.isCurrent == true) {
        Navigator.pop(context, saved);
      }
    });
  }

  Future<void> _save() async {
    if (_saving ||
        !_dirty ||
        !_session.isDataCurrent ||
        _auth.isGuest ||
        _auth.token.isEmpty ||
        _form.currentState?.validate() != true) {
      return;
    }
    final name = _controller.text.trim();
    setState(() {
      _saving = true;
      _failed = false;
    });
    try {
      final user = await UserApiService().updateProfile(name: name);
      if (!mounted ||
          !_session.isDataCurrent ||
          user['id'] != _session.userId) {
        return;
      }
      _auth.updateName(user['name'] as String);
      unawaited(SoundService().feedback(LuganiFeedback.confirm));
      _close(true);
    } catch (_) {
      if (mounted && _session.isDataCurrent) setState(() => _failed = true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: _auth,
    builder: (context, _) {
      final authorized =
          _session.isDataCurrent && !_auth.isGuest && _auth.token.isNotEmpty;
      return PopScope(
        canPop: _canClose || (!_saving && (!_dirty || !authorized)),
        onPopInvokedWithResult: (popped, _) {
          if (!popped) unawaited(_cancel());
        },
        child: Scaffold(
          appBar: AppBar(title: Text(personalText('edit_profile'))),
          body: SafeArea(
            top: false,
            child: authorized
                ? Align(
                    alignment: Alignment.topCenter,
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 560),
                      child: Form(
                        key: _form,
                        child: ListView(
                          padding: const EdgeInsets.all(20),
                          children: [
                            Text(personalText('edit_hint')),
                            const SizedBox(height: 18),
                            TextFormField(
                              controller: _controller,
                              readOnly: _saving,
                              textCapitalization: TextCapitalization.words,
                              autofillHints: const [AutofillHints.name],
                              textInputAction: TextInputAction.done,
                              maxLength: 100,
                              decoration: InputDecoration(
                                labelText: personalText('display_name'),
                              ),
                              validator: (text) {
                                final value = text?.trim() ?? '';
                                return value.isEmpty || value.length > 100
                                    ? personalText('invalid_name')
                                    : null;
                              },
                              onFieldSubmitted: (_) => unawaited(_save()),
                            ),
                            if (_failed)
                              Semantics(
                                liveRegion: true,
                                child: Text(
                                  personalText('profile_failed'),
                                  style: TextStyle(
                                    color: Theme.of(context).colorScheme.error,
                                  ),
                                ),
                              ),
                            const SizedBox(height: 12),
                            Wrap(
                              spacing: 8,
                              runSpacing: 8,
                              children: [
                                OutlinedButton(
                                  onPressed: _saving ? null : _cancel,
                                  child: Text(personalText('cancel')),
                                ),
                                FilledButton(
                                  onPressed: _saving || !_dirty ? null : _save,
                                  child: Text(
                                    personalText(
                                      _saving ? 'lesson_loading' : 'save',
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ],
                        ),
                      ),
                    ),
                  )
                : Center(child: Text(personalText('sign_in'))),
          ),
        ),
      );
    },
  );
}
