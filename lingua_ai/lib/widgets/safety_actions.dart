import 'package:flutter/material.dart';

import '../core/localization/language_service.dart';
import '../services/auth_service.dart';
import '../services/beta_api.dart';

Future<bool> confirmSafetyAction(
  BuildContext context,
  String label,
  String detail,
) async {
  final lang = LanguageService();
  return (await showDialog<bool>(
        context: context,
        builder: (dialog) => AlertDialog(
          title: Text(lang.getString(label)),
          content: Text(lang.getString(detail)),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialog),
              child: Text(lang.getString('cancel')),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(dialog, true),
              child: Text(lang.getString(label)),
            ),
          ],
        ),
      )) ==
      true;
}

Future<void> openContentReport(
  BuildContext context,
  String kind,
  String target,
) {
  final session = AuthService().captureSession();
  return showDialog<void>(
    context: context,
    builder: (_) => _ContentReport(kind, target, session),
  );
}

class _ContentReport extends StatefulWidget {
  const _ContentReport(this.kind, this.target, this.session);
  final String kind;
  final String target;
  final SessionSnapshot session;

  @override
  State<_ContentReport> createState() => _ContentReportState();
}

class _ContentReportState extends State<_ContentReport> {
  final _explanation = TextEditingController();
  String _reason = 'other';
  bool _busy = false;
  bool _submitted = false;
  bool _failed = false;

  @override
  void dispose() {
    _explanation.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final lang = LanguageService();
    return ListenableBuilder(
      listenable: AuthService(),
      builder: (context, _) {
        if (!widget.session.isDataCurrent) return const SizedBox.shrink();
        return AlertDialog(
          title: Text(lang.getString(widget.kind == 'author' ? 'report_author' : 'report_content')),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (_submitted)
                  Text(lang.getString('report_received'))
                else ...[
                  if (widget.kind == 'chat' || widget.kind == 'writing')
                    Text(lang.getString('private_report_disclosure')),
                  DropdownButtonFormField<String>(
                    initialValue: _reason,
                    decoration: InputDecoration(
                      labelText: lang.getString('report_reason'),
                    ),
                    items:
                        [
                              'harassment',
                              'hate',
                              'sexual',
                              'violence',
                              'spam',
                              'other',
                            ]
                            .map(
                              (reason) => DropdownMenuItem(
                                value: reason,
                                child: Text(
                                  lang.getString('report_reason_$reason'),
                                ),
                              ),
                            )
                            .toList(),
                    onChanged: _busy
                        ? null
                        : (value) => setState(() => _reason = value ?? 'other'),
                  ),
                  TextField(
                    controller: _explanation,
                    maxLength: 500,
                    maxLines: 2,
                    decoration: InputDecoration(
                      labelText: lang.getString('report_explanation'),
                    ),
                  ),
                  if (_failed) Text(lang.getString('safety_request_failed')),
                ],
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context),
              child: Text(lang.getString(_submitted ? 'done' : 'cancel')),
            ),
            if (!_submitted)
              FilledButton(
                onPressed: _busy
                    ? null
                    : () async {
                        if (!widget.session.isDataCurrent) return;
                        setState(() {
                          _busy = true;
                          _failed = false;
                        });
                        try {
                          await BetaApi.report(
                            widget.kind,
                            widget.target,
                            _reason,
                            _explanation.text,
                          );
                          if (mounted && widget.session.isDataCurrent) {
                            setState(() => _submitted = true);
                          }
                        } catch (_) {
                          if (mounted && widget.session.isDataCurrent) {
                            setState(() => _failed = true);
                          }
                        } finally {
                          if (mounted) setState(() => _busy = false);
                        }
                      },
                child: Text(lang.getString('report_submit')),
              ),
          ],
        );
      },
    );
  }
}
