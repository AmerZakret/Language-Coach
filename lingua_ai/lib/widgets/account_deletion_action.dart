import 'package:flutter/material.dart';

import '../core/localization/language_service.dart';
import '../services/auth_service.dart';
import '../services/beta_api.dart';

class AccountDeletionAction extends StatefulWidget {
  const AccountDeletionAction({super.key});

  @override
  State<AccountDeletionAction> createState() => _AccountDeletionActionState();
}

class _AccountDeletionActionState extends State<AccountDeletionAction> {
  bool _pending = false;
  late final SessionSnapshot _session;

  @override
  void initState() {
    super.initState();
    _session = AuthService().captureSession();
    _load();
  }

  Future<void> _load() async {
    try {
      final pending = await BetaApi.deletionPending();
      if (mounted && _session.isDataCurrent && pending) {
        setState(() => _pending = true);
      }
    } catch (_) {
      // The initiation dialog can still be used after connectivity recovers.
    }
  }

  @override
  Widget build(BuildContext context) {
    final lang = LanguageService();
    if (_pending) {
      return Text(
        lang.getString('deletion_pending'),
        semanticsLabel: lang.getString('deletion_pending'),
      );
    }
    return TextButton(
      onPressed: () async {
        if (!_session.isDataCurrent) return;
        final pending = await showDialog<bool>(
          context: context,
          barrierDismissible: false,
          builder: (_) => _DeletionDialog(_session),
        );
        if (mounted && _session.isDataCurrent && pending == true) {
          setState(() => _pending = true);
        }
      },
      child: Text(lang.getString('deletion_request')),
    );
  }
}

class _DeletionDialog extends StatefulWidget {
  const _DeletionDialog(this.session);
  final SessionSnapshot session;

  @override
  State<_DeletionDialog> createState() => _DeletionDialogState();
}

class _DeletionDialogState extends State<_DeletionDialog> {
  final _password = TextEditingController();
  bool _busy = false;
  bool _error = false;

  @override
  void dispose() {
    _password.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final lang = LanguageService();
    return ListenableBuilder(
      listenable: AuthService(),
      builder: (context, _) {
        if (!widget.session.isDataCurrent) return const SizedBox.shrink();
        final guest = AuthService().isGuest;
        return PopScope(
          canPop: !_busy,
          child: AlertDialog(
            title: Text(lang.getString('deletion_request')),
            content: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    lang.getString(
                      guest
                          ? 'guest_deletion_disclosure'
                          : 'deletion_disclosure',
                    ),
                  ),
                  if (!guest)
                    TextField(
                      controller: _password,
                      obscureText: true,
                      autocorrect: false,
                      enableSuggestions: false,
                      autofillHints: const [AutofillHints.password],
                      onChanged: (_) => setState(() => _error = false),
                      maxLength: 128,
                      decoration: InputDecoration(
                        labelText: lang.getString('password'),
                      ),
                    ),
                  if (_error) Text(lang.getString('safety_request_failed')),
                ],
              ),
            ),
            actions: [
              TextButton(
                onPressed: _busy ? null : () => Navigator.pop(context),
                child: Text(lang.getString('cancel')),
              ),
              FilledButton(
                onPressed: _busy || (!guest && _password.text.isEmpty)
                    ? null
                    : () async {
                        if (!widget.session.isDataCurrent ||
                            (!guest && _password.text.isEmpty)) {
                          return;
                        }
                        setState(() {
                          _busy = true;
                          _error = false;
                        });
                        try {
                          await BetaApi.deleteAccount(
                            guest ? null : _password.text,
                          );
                          if (context.mounted && widget.session.isDataCurrent) {
                            Navigator.pop(context, true);
                          }
                        } catch (_) {
                          if (mounted && widget.session.isDataCurrent) {
                            _password.clear();
                            setState(() {
                              _busy = false;
                              _error = true;
                            });
                          }
                        }
                      },
                style: FilledButton.styleFrom(
                  backgroundColor: Theme.of(context).colorScheme.error,
                  foregroundColor: Theme.of(context).colorScheme.onError,
                ),
                child: Text(lang.getString('deletion_submit')),
              ),
            ],
          ),
        );
      },
    );
  }
}
