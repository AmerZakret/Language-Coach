import 'dart:async';
import 'package:flutter/material.dart';
import '../../core/theme/app_theme.dart';
import '../../services/auth_service.dart';
import '../../services/beta_api.dart';
import '../../widgets/safety_actions.dart';
import 'personal_copy.dart';

class SettingsBlockedUsers extends StatefulWidget {
  const SettingsBlockedUsers({super.key});

  @override
  State<SettingsBlockedUsers> createState() => _SettingsBlockedUsersState();
}

class _SettingsBlockedUsersState extends State<SettingsBlockedUsers> {
  late final SessionSnapshot _session;
  List<Map<String, dynamic>>? _items;
  bool _failed = false;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _session = AuthService().captureSession();
    unawaited(_load());
  }

  Future<void> _load() async {
    try {
      final items = await BetaApi.blocks();
      if (mounted && _session.isDataCurrent) setState(() => _items = items);
    } catch (_) {
      if (mounted && _session.isDataCurrent) setState(() => _failed = true);
    }
  }

  Future<void> _unblock(String id) async {
    if (_busy || !_session.isDataCurrent) return;
    setState(() => _busy = true);
    try {
      if (!await confirmSafetyAction(
            context,
            'unblock_user',
            'unblock_confirm',
          ) ||
          !mounted ||
          !_session.isDataCurrent) {
        return;
      }
      await BetaApi.block(id, false);
      if (!mounted || !_session.isDataCurrent) return;
      setState(
        () => _items = _items?.where((item) => item['id'] != id).toList(),
      );
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(personalText('unblock_saved'))));
    } catch (_) {
      if (mounted && _session.isDataCurrent) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(personalText('safety_request_failed'))),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final items = _items;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Semantics(
          header: true,
          child: Text(
            personalText('blocked_users'),
            style: AppTheme.editorial(17),
          ),
        ),
        const SizedBox(height: 6),
        if (_failed) ...[
          Text(personalText('safety_request_failed')),
          OutlinedButton(
            onPressed: () {
              setState(() => _failed = false);
              unawaited(_load());
            },
            child: Text(personalText('retry')),
          ),
        ] else if (items == null)
          Text(personalText('lesson_loading'))
        else if (items.isEmpty)
          Text(personalText('no_blocked_users'))
        else
          for (final item in items)
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(item['name'] as String),
              subtitle: Align(
                alignment: AlignmentDirectional.centerStart,
                child: TextButton(
                  onPressed: _busy
                      ? null
                      : () => _unblock(item['id'] as String),
                  child: Text(personalText('unblock_user')),
                ),
              ),
            ),
      ],
    );
  }
}
