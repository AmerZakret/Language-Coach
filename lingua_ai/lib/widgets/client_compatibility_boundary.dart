import 'package:flutter/material.dart';
import '../core/localization/language_service.dart';
import '../core/localization/system_copy.dart';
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
    listenable: Listenable.merge([ClientCompatibility(), DataTimeline(), LanguageService()]),
    builder: (context, _) => Column(
      children: [
        if (ClientCompatibility().updateRequired)
          _RecoveryBanner(message: systemCopy('updateRequired')),
        if (DataTimeline().recoveryRequired ||
            DataTimeline().hasEvidence ||
            DataTimeline().state == TimelineState.unavailable)
          _RecoveryBanner(
            message: systemCopy('historyReconcile'),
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
          title: Text(systemCopy('savedTitle')),
          content: SizedBox(
            width: 420,
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(systemCopy('savedIntro')),
                  const SizedBox(height: 12),
                  for (final item in items)
                    ListTile(
                      title: Text('${item['kind']} · ${item['language']}'),
                      // Plain-language origin; internal history IDs stay private.
                      subtitle: Text(systemCopy(
                        item['dataTimelineId'] == null
                            ? 'originUnverified'
                            : DataTimeline().canDispatch(item['dataTimelineId'])
                                ? 'originCurrent'
                                : 'originOther',
                      )),
                      trailing:
                          DataTimeline().canDispatch(item['dataTimelineId'])
                          ? null
                          : TextButton(
                              style: TextButton.styleFrom(foregroundColor: AppTheme.error),
                              child: Text(systemCopy('discardAction')),
                              onPressed: () async {
                                final confirmed = await showDialog<bool>(
                                  context: dialog,
                                  builder: (confirm) => AlertDialog(
                                    title: Text(systemCopy('discardTitle')),
                                    content: Text(systemCopy('discardBody')),
                                    actions: [
                                      TextButton(
                                        onPressed: () =>
                                            Navigator.pop(confirm, false),
                                        child: Text(systemCopy('keepAction')),
                                      ),
                                      FilledButton(
                                        style: FilledButton.styleFrom(backgroundColor: AppTheme.destructive),
                                        onPressed: () =>
                                            Navigator.pop(confirm, true),
                                        child: Text(systemCopy('discardAction')),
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
                    Text(systemCopy('noSaved')),
                ],
              ),
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialog),
              child: Text(systemCopy('close')),
            ),
          ],
        ),
      );
    } catch (_) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(systemCopy('storageRecovery'))),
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
                          child: Text(systemCopy('reviewSaved')),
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
