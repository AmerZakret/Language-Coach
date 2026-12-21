import 'package:flutter/material.dart';
import '../core/theme/app_theme.dart';
import 'lugani_learning.dart';
import '../services/client_compatibility.dart';
import '../services/auth_service.dart';
import '../services/data_timeline.dart';
import '../services/online_intent_service.dart';

class ClientCompatibilityBoundary extends StatelessWidget {
  final Widget child;
  final GlobalKey<NavigatorState>? navigatorKey;
  const ClientCompatibilityBoundary({
    super.key,
    required this.child,
    this.navigatorKey,
  });
  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Listenable.merge([ClientCompatibility(), DataTimeline()]),
    builder: (context, _) => Column(
      children: [
        if (ClientCompatibility().updateRequired)
          const _RecoveryBanner(
            message:
                'Client update or pending-work reconciliation is required. Saved work is preserved; mutations are paused.',
          ),
        if (DataTimeline().recoveryRequired ||
            DataTimeline().hasEvidence ||
            DataTimeline().state == TimelineState.unavailable)
          _RecoveryBanner(
            message:
                'Server history needs reconciliation. Saved actions are preserved. '
                'Actions from another or an unverified history cannot be sent.',
            review: () {
              final dialogContext =
                  navigatorKey?.currentState?.overlay?.context ?? context;
              _review(dialogContext);
            },
          ),
        Expanded(child: child),
      ],
    ),
  );

  Future<void> _review(BuildContext context) async {
    final session = AuthService().captureSession();
    try {
      final items = await OnlineIntentService.list();
      if (!context.mounted || !session.isDataCurrent) return;
      await showDialog<void>(
        context: context,
        builder: (dialog) => AlertDialog(
          title: const Text('Saved online actions'),
          content: SizedBox(
            width: 420,
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Text(
                    'Refresh current server history before re-entering an action. '
                    'Discard removes only the selected local record and sends no request.',
                  ),
                  for (final item in items)
                    ListTile(
                      title: Text('${item['kind']} · ${item['language']}'),
                      subtitle: Text(
                        item['dataTimelineId'] == null
                            ? 'Legacy unverified history'
                            : 'History: ${item['dataTimelineId']}',
                      ),
                      trailing:
                          DataTimeline().canDispatch(item['dataTimelineId'])
                          ? null
                          : TextButton(
                              child: const Text('Discard locally'),
                              onPressed: () async {
                                final confirmed = await showDialog<bool>(
                                  context: dialog,
                                  builder: (confirm) => AlertDialog(
                                    title: const Text(
                                      'Discard saved action locally?',
                                    ),
                                    content: const Text(
                                      'This does not change server history. '
                                      'Any new action requires re-entry and a new operation ID.',
                                    ),
                                    actions: [
                                      TextButton(
                                        onPressed: () =>
                                            Navigator.pop(confirm, false),
                                        child: const Text('Cancel'),
                                      ),
                                      TextButton(
                                        onPressed: () =>
                                            Navigator.pop(confirm, true),
                                        child: const Text('Discard locally'),
                                      ),
                                    ],
                                  ),
                                );
                                if (confirmed != true || !session.isDataCurrent) {
                                  return;
                                }
                                await OnlineIntentService.discardForReconciliation(
                                  item['id'],
                                );
                                if (dialog.mounted) Navigator.pop(dialog);
                              },
                            ),
                    ),
                  if (items.isEmpty)
                    const Text(
                      'No saved AI or Community create actions for this owner. '
                      'Progress, flashcard and other online evidence remains preserved in storage.',
                    ),
                ],
              ),
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialog),
              child: const Text('Close'),
            ),
          ],
        ),
      );
    } catch (_) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Saved actions need storage or session recovery.'),
          ),
        );
      }
    }
  }
}

class _RecoveryBanner extends StatelessWidget {
  const _RecoveryBanner({required this.message, this.review});
  final String message;
  final VoidCallback? review;

  @override
  Widget build(BuildContext context) {
    final ink = AppTheme.warning;
    return Material(
      color: AppTheme.warningSurface,
      child: SafeArea(
        bottom: false,
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxHeight: MediaQuery.sizeOf(context).height * .34,
          ),
          child: SingleChildScrollView(
            padding: const EdgeInsetsDirectional.fromSTEB(16, 10, 16, 8),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Padding(
                  padding: const EdgeInsetsDirectional.only(end: 9, top: 2),
                  child: LuganiIcon('lock-simple', size: 19, color: ink),
                ),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Semantics(
                        liveRegion: true,
                        child: Text(
                          message,
                          textDirection: TextDirection.ltr,
                          style: Theme.of(context).textTheme.bodyMedium
                              ?.copyWith(
                                color: ink,
                                fontWeight: FontWeight.w700,
                              ),
                        ),
                      ),
                      if (review != null)
                        TextButton(
                          style: TextButton.styleFrom(foregroundColor: ink),
                          onPressed: review,
                          child: const Text(
                            'Review saved online actions',
                            textDirection: TextDirection.ltr,
                          ),
                        ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
