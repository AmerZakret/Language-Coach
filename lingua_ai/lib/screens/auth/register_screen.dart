import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../../core/routes/app_routes.dart';
import '../../widgets/lugani_auth_form.dart';
import '../../core/localization/language_service.dart';
import '../../services/auth_service.dart';
import '../../services/auth_api_service.dart';
import '../../services/progress_service.dart';
import '../../core/localization/target_language.dart';
import '../../core/localization/target_language_service.dart';
import '../../services/entry_state.dart';
import '../welcome/entry_flow.dart';
import '../welcome/welcome_copy.dart';

class RegisterScreen extends StatefulWidget {
  const RegisterScreen({super.key});

  @override
  State<RegisterScreen> createState() => _RegisterScreenState();
}

class _RegisterScreenState extends State<RegisterScreen> {
  final TextEditingController _nameController = TextEditingController();
  final TextEditingController _emailController = TextEditingController();
  final TextEditingController _passwordController = TextEditingController();
  final TextEditingController _confirmPasswordController =
      TextEditingController();
  final _focus = {for (final name in ['name', 'email', 'password', 'confirm']) name: FocusNode()};
  final AuthApiService _apiService = AuthApiService();
  bool _isLoading = false;
  Map<String, String> _fieldErrors = const {};

  String? _error;

  void _showError(String message) => setState(() => _error = message);

  Future<void> _handleRegister() async {
    if (_isLoading) return;
    final auth = AuthService();
    var session = auth.captureSession();

    final name = _nameController.text.trim();
    final email = _emailController.text.trim();
    // Passwords are sent exactly as typed; only name and email are trimmed.
    final password = _passwordController.text;
    final confirmPassword = _confirmPasswordController.text;

    final errors = validateAuthInput(AuthMode.register, name: name, email: email, password: password);
    if (!errors.containsKey('password') && password != confirmPassword) errors['confirm'] = 'mismatch';
    setState(() {
      _fieldErrors = errors;
      _error = errors.isEmpty ? null : welcomeCopy('fixFields');
    });
    if (errors.isNotEmpty) {
      _focus[['name', 'email', 'password', 'confirm'].firstWhere(errors.containsKey)]!.requestFocus();
      return;
    }

    setState(() => _isLoading = true);
    // The learning language chosen during onboarding on this device, if any.
    final chosenLanguage = await EntryState.storedLearningLanguage();

    try {
      final response = await _apiService.register(name, email, password);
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

      // Only a brand-new account adopts the device choice, through the
      // existing profile update; an existing account is never changed here.
      if (chosenLanguage != null &&
          chosenLanguage != TargetLanguage.tryCode(userData['targetLanguage'] as String?)) {
        try {
          await TargetLanguageService().setLanguage(chosenLanguage);
        } catch (_) {
          // The account keeps its server language; it can be changed in Settings.
        }
        if (!mounted || !session.isDataCurrent) return;
      }

      // Sync progress
      await ProgressService().syncWithBackend();

      if (mounted && session.isDataCurrent) {
        TextInput.finishAutofillContext();
        Navigator.pushNamedAndRemoveUntil(
          context,
          AppRoutes.home,
          (route) => false,
        );
      }
    } catch (e) {
      if (mounted && session.isDataCurrent) {
        _showError(welcomeCopy(authErrorKey(AuthMode.register, e)));
      }
    } finally {
      if (mounted && session.isDataCurrent) {
        setState(() => _isLoading = false);
      }
    }
  }

  @override
  void dispose() {
    _nameController.dispose();
    _emailController.dispose();
    _passwordController.dispose();
    _confirmPasswordController.dispose();
    for (final node in _focus.values) {
      node.dispose();
    }
    super.dispose();
  }

  String? _fieldError(String name) {
    final key = _fieldErrors[name];
    if (key == null) return null;
    return key == 'mismatch' ? LanguageService().getString('password_match_error') : welcomeCopy(key);
  }

  @override
  Widget build(BuildContext context) {
    final lang = LanguageService();
    return LuganiAuthForm(
      title: welcomeCopy('registerTitle'),
      subtitle: welcomeCopy('registerBody'),
      error: _error,
      showBack: true,
      fields: [
        LuganiAuthField(
          controller: _nameController,
          focusNode: _focus['name'],
          label: welcomeCopy('displayName'),
          hint: AutofillHints.name,
          errorText: _fieldError('name'),
        ),
        LuganiAuthField(
          controller: _emailController,
          focusNode: _focus['email'],
          label: welcomeCopy('email'),
          hint: AutofillHints.username,
          email: true,
          errorText: _fieldError('email'),
        ),
        LuganiAuthField(
          controller: _passwordController,
          focusNode: _focus['password'],
          label: welcomeCopy('password'),
          hint: AutofillHints.newPassword,
          password: true,
          errorText: _fieldError('password'),
          helperText: welcomeCopy('passwordRule'),
        ),
        LuganiAuthField(
          controller: _confirmPasswordController,
          focusNode: _focus['confirm'],
          label: lang.getString('confirm_password'),
          hint: AutofillHints.newPassword,
          password: true,
          onSubmit: _handleRegister,
          errorText: _fieldError('confirm'),
        ),
      ],
      actions: [
        FilledButton(
          key: const Key('auth-submit'),
          onPressed: _isLoading ? null : _handleRegister,
          style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
          child: Text(welcomeCopy(_isLoading ? 'creating' : 'createAccount')),
        ),
        const SizedBox(height: 8),
        TextButton(
          onPressed: _isLoading ? null : () => Navigator.pushReplacementNamed(context, AppRoutes.login),
          child: Text('${welcomeCopy('hasAccount')} ${welcomeCopy('signIn')}', textAlign: TextAlign.center),
        ),
      ],
    );
  }
}
