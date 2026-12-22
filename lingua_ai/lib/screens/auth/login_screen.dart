import '../../services/beta_api.dart';
import '../../widgets/safety_actions.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../../core/routes/app_routes.dart';
import '../../widgets/lugani_auth_form.dart';
import '../../core/localization/language_service.dart';
import '../../services/auth_service.dart';
import '../../services/auth_api_service.dart';
import '../../services/progress_service.dart';
import '../../services/entry_state.dart';
import '../welcome/entry_flow.dart';
import '../welcome/welcome_copy.dart';
import '../welcome/welcome_screen.dart';

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key, this.returnTo});

  /// The protected route that showed this screen, if any. Used once, only
  /// when it is a trusted internal workspace route; otherwise Home.
  final RouteSettings? returnTo;

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final TextEditingController _emailController = TextEditingController();
  final TextEditingController _passwordController = TextEditingController();
  final _emailFocus = FocusNode();
  final _passwordFocus = FocusNode();
  final AuthApiService _apiService = AuthApiService();
  bool _isLoading = false;
  Map<String, String> _fieldErrors = const {};

  String? _error;

  void _showError(String message) => setState(() => _error = message);

  Future<void> _handleLogin() async {
    if (_isLoading) return;
    final auth = AuthService();
    var session = auth.captureSession();

    final email = _emailController.text.trim();
    // Passwords are sent exactly as typed; only the email is normalised.
    final password = _passwordController.text;

    final errors = validateAuthInput(AuthMode.login, email: email, password: password);
    setState(() {
      _fieldErrors = errors;
      _error = errors.isEmpty ? null : welcomeCopy('fixFields');
    });
    if (errors.isNotEmpty) {
      (errors.containsKey('email') ? _emailFocus : _passwordFocus).requestFocus();
      return;
    }

    setState(() => _isLoading = true);

    try {
      final response = await _apiService.login(email, password);
      if (!mounted || !session.isDataCurrent) return;

      final userData = response['user'] as Map<String, dynamic>;
      // Update session with backend data
      final save = auth.setBackendSession(
        name: userData['name'] as String,
        email: userData['email'] as String,
        token: response['access_token'] as String,
        id: userData['id'] as String,
        targetLanguage: userData['targetLanguage'],
      );
      session = auth.captureSession();
      await save;
      if (!mounted || !session.isDataCurrent) return;
      await EntryState.clearDraft();

      // Sync progress from backend
      await ProgressService().syncWithBackend();

      if (mounted && session.isDataCurrent) {
        TextInput.finishAutofillContext();
        final target = EntryState.safeReturn(widget.returnTo?.name, widget.returnTo?.arguments);
        // The destination's own guard re-checks the new session on build.
        Navigator.pushNamedAndRemoveUntil(
          context,
          target?.name ?? AppRoutes.home,
          (route) => false,
          arguments: target?.arguments,
        );
      }
    } catch (e) {
      if (mounted && session.isDataCurrent) {
        _showError(welcomeCopy(authErrorKey(AuthMode.login, e)));
      }
    } finally {
      if (mounted && session.isDataCurrent) {
        setState(() => _isLoading = false);
      }
    }
  }

  Future<void> _requestRecovery() async {
    final lang = LanguageService();
    final email = _emailController.text.trim();
    if (!email.contains('@')) {
      setState(() => _fieldErrors = {'email': 'emailInvalid'});
      _emailFocus.requestFocus();
      return;
    }
    final session = AuthService().captureSession();
    if (!await confirmSafetyAction(context, 'recovery_submit', 'recovery_help') ||
        !mounted || !session.isCurrent) {
      return;
    }
    setState(() => _isLoading = true);
    try {
      final reference = await BetaApi.recovery(email);
      if (mounted && session.isCurrent) {
        await showDialog<void>(
          context: context,
          builder: (dialog) => AlertDialog(
            title: Text(lang.getString('recovery_reference')),
            content: SelectableText(reference),
            actions: [TextButton(onPressed: () => Navigator.pop(dialog), child: Text(lang.getString('done')))],
          ),
        );
      }
    } catch (_) {
      if (mounted && session.isCurrent) _showError(lang.getString('safety_request_failed'));
    } finally {
      if (mounted) setState(() => _isLoading = false);
    }
  }

  @override
  void dispose() {
    _emailController.dispose();
    _passwordController.dispose();
    _emailFocus.dispose();
    _passwordFocus.dispose();
    super.dispose();
  }

  String? _fieldError(String name) {
    final key = _fieldErrors[name];
    return key == null ? null : welcomeCopy(key);
  }

  @override
  Widget build(BuildContext context) {
    final lang = LanguageService();
    return LuganiAuthForm(
      title: welcomeCopy('loginTitle'),
      subtitle: welcomeCopy('loginBody'),
      error: _error,
      fields: [
        LuganiAuthField(
          controller: _emailController,
          focusNode: _emailFocus,
          label: welcomeCopy('email'),
          hint: AutofillHints.username,
          email: true,
          errorText: _fieldError('email'),
        ),
        LuganiAuthField(
          controller: _passwordController,
          focusNode: _passwordFocus,
          label: welcomeCopy('password'),
          hint: AutofillHints.password,
          password: true,
          onSubmit: _handleLogin,
          errorText: _fieldError('password'),
        ),
      ],
      actions: [
        FilledButton(
          key: const Key('auth-submit'),
          onPressed: _isLoading ? null : _handleLogin,
          style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
          child: Text(welcomeCopy(_isLoading ? 'signingIn' : 'signIn')),
        ),
        const SizedBox(height: 8),
        TextButton(
          onPressed: _isLoading ? null : () => Navigator.pushReplacementNamed(context, AppRoutes.register),
          child: Text('${welcomeCopy('noAccount')} ${welcomeCopy('createAccount')}', textAlign: TextAlign.center),
        ),
        const Divider(height: 28),
        OutlinedButton(
          key: const Key('auth-guest'),
          onPressed: _isLoading ? null : () => WelcomeScreen.begin(context, EntryPath.guest),
          style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(48)),
          child: Text(welcomeCopy('continueGuest')),
        ),
        const SizedBox(height: 8),
        // Existing support-mediated recovery; no self-service reset exists.
        TextButton(
          onPressed: _isLoading ? null : _requestRecovery,
          child: Text(lang.getString('recovery_request'), textAlign: TextAlign.center),
        ),
      ],
    );
  }
}
