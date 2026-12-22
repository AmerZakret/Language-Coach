import 'package:flutter/material.dart';

import '../../core/routes/app_routes.dart';
import '../../core/theme/app_theme.dart';
import '../../core/theme/lugani_motion.dart';
import '../../services/auth_service.dart';
import '../../services/entry_state.dart';
import '../../services/offline_queue_service.dart';
import 'entry_flow.dart';
import 'welcome_copy.dart';

/// Optional, dismissible invitation shown to guests after a finished lesson.
/// It never registers automatically and never promises a progress transfer:
/// no guest-to-account conversion contract exists. Leaving the guest session
/// uses the existing revoke-and-logout path, after explicit confirmation, and
/// is refused while guest work is still waiting to sync.
class AccountInvitation extends StatefulWidget {
  const AccountInvitation({super.key, this.pendingCount});
  @visibleForTesting
  final Future<int> Function()? pendingCount;

  @override
  State<AccountInvitation> createState() => _AccountInvitationState();
}

class _AccountInvitationState extends State<AccountInvitation> {
  bool? _visible;
  bool _leaving = false;

  String get _owner => AuthService().localStorageNamespace;

  @override
  void initState() {
    super.initState();
    final auth = AuthService();
    if (!auth.isGuest) {
      _visible = false;
      return;
    }
    EntryState.invitationDismissed(_owner).then((dismissed) {
      if (mounted) setState(() => _visible = !dismissed);
    });
  }

  Future<int> _pending() async {
    if (widget.pendingCount != null) return widget.pendingCount!();
    try {
      final queue = OfflineQueueService();
      return (await queue.getQueue()).length + (await queue.getFailedActions()).length;
    } catch (_) {
      return 1; // Unreadable pending state is treated as pending.
    }
  }

  Future<void> _dismiss() async {
    await EntryState.dismissInvitation(_owner);
    if (mounted) setState(() => _visible = false);
  }

  Future<void> _leave(String route) async {
    if (_leaving) return;
    final pending = await _pending();
    if (!mounted) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: Text(welcomeCopy('leaveGuestTitle')),
        // Readable measure on wide screens, matching other Lugani dialogs.
        content: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 420),
          child: Text(welcomeCopy(pending > 0 ? 'leavePending' : 'leaveGuestBody')),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialog, false), child: Text(welcomeCopy('stayGuest'))),
          if (pending == 0)
            FilledButton(
              key: const Key('invite-confirm-leave'),
              onPressed: () => Navigator.pop(dialog, true),
              child: Text(welcomeCopy(route == AppRoutes.register ? 'leaveConfirmRegister' : 'leaveConfirmSignIn')),
            ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    setState(() => _leaving = true);
    final navigator = Navigator.of(context);
    final messenger = ScaffoldMessenger.of(context);
    try {
      if (await AuthService().revokeAndLogout() && navigator.mounted) {
        navigator.pushNamedAndRemoveUntil(route, (_) => false);
        return;
      }
    } catch (_) {
      messenger.showSnackBar(SnackBar(content: Text(welcomeCopy('leaveFailed'))));
    }
    if (mounted) setState(() => _leaving = false);
  }

  @override
  Widget build(BuildContext context) {
    final visible = _visible == true;
    return LuganiSizeChange(
      duration: LuganiMotion.disclosure,
      child: !visible
          ? const SizedBox(width: double.infinity)
          : Padding(
              padding: const EdgeInsets.only(top: 18),
              child: Semantics(
                container: true,
                label: welcomeCopy('inviteTitle'),
                child: Container(
                  key: const Key('account-invitation'),
                  padding: const EdgeInsets.all(18),
                  decoration: BoxDecoration(
                    color: Theme.of(context).colorScheme.surface,
                    borderRadius: BorderRadius.circular(18),
                    border: Border.all(color: AppTheme.divider),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Text(welcomeCopy('inviteTitle'), style: AppTheme.editorial(20)),
                      const SizedBox(height: 6),
                      Text(welcomeCopy('inviteBody'), style: TextStyle(color: AppTheme.textSecondary, height: 1.4)),
                      const SizedBox(height: 14),
                      Wrap(
                        spacing: 8,
                        runSpacing: 8,
                        children: [
                          OutlinedButton(
                            onPressed: _leaving ? null : () => _leave(AppRoutes.register),
                            child: Text(welcomeCopy('createAccount')),
                          ),
                          TextButton(
                            onPressed: _leaving ? null : () => _leave(AppRoutes.login),
                            child: Text(welcomeCopy('signIn')),
                          ),
                          TextButton(
                            key: const Key('invite-dismiss'),
                            onPressed: _leaving ? null : _dismiss,
                            child: Text(welcomeCopy('inviteDismiss')),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            ),
    );
  }
}
