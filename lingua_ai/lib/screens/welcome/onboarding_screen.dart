import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';

import '../../core/localization/language_service.dart';
import '../../core/localization/target_language.dart';
import '../../core/localization/target_language_service.dart';
import '../../core/routes/app_routes.dart';
import '../../core/theme/app_theme.dart';
import '../../core/theme/lugani_motion.dart';
import '../../models/lesson.dart';
import '../../services/entry_state.dart';
import '../../services/lesson_api_service.dart';
import '../../services/sound_service.dart';
import '../../services/theme_service.dart';
import 'entry_flow.dart';
import 'welcome_art.dart';
import 'welcome_copy.dart';

class OnboardingArguments {
  const OnboardingArguments({required this.path, this.step = OnboardingStep.language, this.language});
  final EntryPath path;
  final OnboardingStep step;
  final String? language;
}

const _languageMeta = <String, (String autonym, String hello, TextDirection direction)>{
  'en': ('English', 'Hello', TextDirection.ltr),
  'de': ('Deutsch', 'Hallo', TextDirection.ltr),
  'es': ('Español', 'Hola', TextDirection.ltr),
  'fr': ('Français', 'Bonjour', TextDirection.ltr),
  'ar': ('العربية', 'مرحبا', TextDirection.rtl),
};
const _turkishNames = {'en': 'İngilizce', 'de': 'Almanca', 'es': 'İspanyolca', 'fr': 'Fransızca', 'ar': 'Arapça'};

String _localizedLanguage(String code) =>
    LanguageService().currentLanguage == 'tr' ? _turkishNames[code]! : TargetLanguage.names[code]!;

/// Guided setup with only the steps the app can honour: learning language,
/// existing feedback preferences, then a real first lesson. Guests asking for
/// the short path only choose a language.
class OnboardingScreen extends StatefulWidget {
  const OnboardingScreen({super.key, this.lessonLoader});
  @visibleForTesting
  final Future<List<Lesson>> Function(String code)? lessonLoader;

  @override
  State<OnboardingScreen> createState() => _OnboardingScreenState();
}

class _OnboardingScreenState extends State<OnboardingScreen> {
  EntryPath _path = EntryPath.setup;
  int _index = 0;
  String? _language;
  bool _busy = false;
  bool _initialized = false;
  String? _error;
  Future<Lesson?>? _firstLesson;
  final _headingFocus = FocusNode(debugLabel: 'onboarding-question');

  List<OnboardingStep> get _steps => EntryState.steps[_path]!;
  OnboardingStep get _step => _steps[_index];

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_initialized) return;
    _initialized = true;
    final args = ModalRoute.of(context)?.settings.arguments;
    final options = args is OnboardingArguments ? args : const OnboardingArguments(path: EntryPath.setup);
    _path = options.path;
    _language = options.language;
    final requested = _steps.indexOf(options.step);
    // Later steps need a language; otherwise resume where the learner left.
    _index = requested > 0 && _language != null ? requested : 0;
    if (_step == OnboardingStep.ready) _loadLesson();
  }

  @override
  void dispose() {
    _headingFocus.dispose();
    super.dispose();
  }

  void _loadLesson() {
    final code = _language!;
    final load = widget.lessonLoader ?? (code) => LessonApiService().fetchLessons(code);
    _firstLesson = load(code).then(EntryState.firstAvailableLesson, onError: (Object _) => null);
  }

  Future<void> _go(int index) async {
    setState(() {
      _index = index;
      _error = null;
    });
    if (_step == OnboardingStep.ready) setState(_loadLesson);
    await EntryState.writeDraft(OnboardingDraft(step: _step, path: _path, language: _language));
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _headingFocus.requestFocus();
    });
  }

  Future<void> _continue() async {
    if (_step == OnboardingStep.language) {
      if (_language == null) {
        setState(() => _error = welcomeCopy('languageRequired'));
        SemanticsService.sendAnnouncement(View.of(context), _error!, Directionality.of(context));
        return;
      }
      // Device preference only; an account adopts it after registration.
      await TargetLanguageService().setLanguage(_language!);
      if (!mounted) return;
      if (_path == EntryPath.guest) return _enter(null);
    }
    if (_index < _steps.length - 1) await _go(_index + 1);
  }

  void _back() {
    if (_index > 0) {
      _go(_index - 1);
    } else {
      Navigator.maybePop(context);
    }
  }

  Future<void> _enter(Lesson? lesson) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    final started = await GuestEntry.start();
    if (!mounted) return;
    if (!started) {
      setState(() {
        _busy = false;
        _error = welcomeCopy('guestFailed');
      });
      return;
    }
    await EntryState.clearDraft();
    if (!mounted) return;
    final navigator = Navigator.of(context);
    navigator.pushNamedAndRemoveUntil(AppRoutes.home, (_) => false);
    // The lesson screen re-checks eligibility and locks on entry.
    if (lesson != null) navigator.pushNamed(AppRoutes.lesson, arguments: lesson);
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: Listenable.merge([LanguageService(), ThemeService(), SoundService()]),
      builder: (context, _) => PopScope(
        canPop: _index == 0,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop) _back();
        },
        child: Scaffold(
          body: SafeArea(
            child: Column(
              children: [
                EntryHeader(
                  leading: IconButton(
                    tooltip: welcomeCopy(_index == 0 ? 'close' : 'back'),
                    onPressed: _busy ? null : _back,
                    icon: Icon(_index == 0 ? Icons.close_rounded : Icons.arrow_back_rounded),
                  ),
                ),
                if (_steps.length > 1) _progress(context),
                Expanded(
                  child: Center(
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 680),
                      child: AnimatedSwitcher(
                        duration: LuganiMotion.duration(context, const Duration(milliseconds: 300)),
                        switchInCurve: LuganiMotion.curve,
                        transitionBuilder: (child, animation) => FadeTransition(
                          opacity: animation,
                          child: SlideTransition(
                            position: Tween(begin: const Offset(0, .03), end: Offset.zero).animate(animation),
                            child: child,
                          ),
                        ),
                        child: KeyedSubtree(key: ValueKey(_step), child: _stepBody(context)),
                      ),
                    ),
                  ),
                ),
                _footer(context),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _progress(BuildContext context) {
    final label = welcomeCopy('stepOf', {'n': _index + 1, 'total': _steps.length});
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 4, 20, 8),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 680),
          child: Semantics(
            label: label,
            value: '${((_index + 1) / _steps.length * 100).round()}%',
            excludeSemantics: true,
            child: Row(
              children: [
                Expanded(
                  child: TweenAnimationBuilder<double>(
                    tween: Tween(end: (_index + 1) / _steps.length),
                    duration: LuganiMotion.duration(context, const Duration(milliseconds: 320)),
                    curve: LuganiMotion.curve,
                    builder: (context, value, _) => ClipRRect(
                      borderRadius: BorderRadius.circular(8),
                      child: LinearProgressIndicator(value: value, minHeight: 6, color: AppTheme.actionFill),
                    ),
                  ),
                ),
                const SizedBox(width: 12),
                Text(label, style: Theme.of(context).textTheme.labelMedium?.copyWith(color: AppTheme.textSecondary)),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _heading(String title, String body) => Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Focus(
            focusNode: _headingFocus,
            child: Semantics(
              header: true,
              child: Text(title, style: AppTheme.editorial(30).copyWith(height: 1.1)),
            ),
          ),
          const SizedBox(height: 8),
          Text(body, style: TextStyle(color: AppTheme.textSecondary, height: 1.4)),
          const SizedBox(height: 20),
        ],
      );

  Widget _stepBody(BuildContext context) => switch (_step) {
        OnboardingStep.language => _languageStep(context),
        OnboardingStep.feedback => _feedbackStep(context),
        OnboardingStep.ready => _readyStep(context),
      };

  Widget _languageStep(BuildContext context) {
    final width = MediaQuery.sizeOf(context).width;
    return ListView(
      padding: const EdgeInsets.fromLTRB(20, 12, 20, 20),
      children: [
        _heading(
          welcomeCopy(_path == EntryPath.guest ? 'guestPathTitle' : 'languageTitle'),
          welcomeCopy('languageBody'),
        ),
        Semantics(
          container: true,
          label: welcomeCopy('languageTitle'),
          child: Wrap(
            spacing: 12,
            runSpacing: 12,
            children: [
              for (final code in EntryState.learningLanguages)
                SizedBox(
                  width: width >= 620 ? 310 : double.infinity,
                  child: _LanguageCard(
                    code: code,
                    selected: _language == code,
                    onSelected: () {
                      SoundService().feedback(LuganiFeedback.select);
                      setState(() {
                        _language = code;
                        _error = null;
                      });
                    },
                  ),
                ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _feedbackStep(BuildContext context) {
    final sound = SoundService();
    return ListView(
      padding: const EdgeInsets.fromLTRB(20, 12, 20, 20),
      children: [
        _heading(welcomeCopy('feedbackTitle'), welcomeCopy('feedbackBody')),
        _PreferenceTile(
          icon: Icons.volume_up_outlined,
          title: welcomeCopy('soundTitle'),
          body: welcomeCopy('soundBody'),
          value: sound.isSoundEnabled,
          onChanged: (_) => sound.toggleSound(),
        ),
        const SizedBox(height: 12),
        _PreferenceTile(
          icon: Icons.motion_photos_off_outlined,
          title: welcomeCopy('motionTitle'),
          body: welcomeCopy('motionBody'),
          value: sound.reducedMotion,
          onChanged: (_) => sound.toggleReducedMotion(),
        ),
      ],
    );
  }

  Widget _readyStep(BuildContext context) {
    final code = _language!;
    final (autonym, _, direction) = _languageMeta[code]!;
    final secondary = TextStyle(color: AppTheme.textSecondary);
    return ListView(
      padding: const EdgeInsets.fromLTRB(20, 12, 20, 20),
      children: [
        const LuganiEntrance(duration: LuganiMotion.celebration, child: ReadyArt(height: 170)),
        const SizedBox(height: 12),
        _heading(welcomeCopy('readyTitle'), welcomeCopy('readyBody')),
        DecoratedBox(
          decoration: BoxDecoration(
            color: Theme.of(context).colorScheme.surface,
            borderRadius: BorderRadius.circular(18),
            border: Border.all(color: AppTheme.divider),
          ),
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: FutureBuilder<Lesson?>(
              future: _firstLesson,
              builder: (context, snapshot) {
                final lesson = snapshot.data;
                final loading = snapshot.connectionState != ConnectionState.done;
                return Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(welcomeCopy('readyLanguage'), style: secondary),
                    Text(autonym, textDirection: direction, style: AppTheme.editorial(20)),
                    const SizedBox(height: 12),
                    Text(welcomeCopy('readyLesson'), style: secondary),
                    if (loading)
                      const Padding(
                        padding: EdgeInsets.only(top: 6),
                        child: LinearProgressIndicator(minHeight: 3),
                      )
                    else if (lesson != null)
                      Text(
                        '${lesson.title} · ${welcomeCopy('readyMinutes', {'n': lesson.duration})}',
                        style: AppTheme.editorial(18),
                      )
                    else
                      Text(welcomeCopy('readyNoLesson'), style: secondary),
                    const SizedBox(height: 12),
                    Text(welcomeCopy('readyGuestNote'), style: secondary.copyWith(fontSize: 13)),
                  ],
                );
              },
            ),
          ),
        ),
      ],
    );
  }

  Widget _footer(BuildContext context) {
    final children = <Widget>[];
    if (_error != null) {
      children.addAll([EntryMessage(_error!), const SizedBox(height: 10)]);
    }
    switch (_step) {
      case OnboardingStep.language:
        children.add(FilledButton(
          key: const Key('onboarding-continue'),
          onPressed: _busy ? null : _continue,
          style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
          child: Text(welcomeCopy(_busy
              ? 'starting'
              : _path == EntryPath.guest
                  ? 'startLearning'
                  : 'continue')),
        ));
      case OnboardingStep.feedback:
        children.addAll([
          FilledButton(
            key: const Key('onboarding-continue'),
            onPressed: _continue,
            style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
            child: Text(welcomeCopy('continue')),
          ),
          TextButton(onPressed: _continue, child: Text(welcomeCopy('skip'))),
        ]);
      case OnboardingStep.ready:
        children.add(FutureBuilder<Lesson?>(
          future: _firstLesson,
          builder: (context, snapshot) {
            final lesson = snapshot.data;
            final waiting = snapshot.connectionState != ConnectionState.done;
            return Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                FilledButton(
                  key: const Key('onboarding-start'),
                  onPressed: _busy || waiting ? null : () => _enter(lesson),
                  style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
                  child: Text(welcomeCopy(_busy ? 'starting' : lesson != null ? 'startLesson' : 'goHome')),
                ),
              ],
            );
          },
        ));
    }
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 8, 20, 16),
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 680),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: children),
        ),
      ),
    );
  }
}

class _LanguageCard extends StatelessWidget {
  const _LanguageCard({required this.code, required this.selected, required this.onSelected});
  final String code;
  final bool selected;
  final VoidCallback onSelected;

  @override
  Widget build(BuildContext context) {
    final (autonym, hello, direction) = _languageMeta[code]!;
    final localized = _localizedLanguage(code);
    final scheme = Theme.of(context).colorScheme;
    final duration = LuganiMotion.duration(context, const Duration(milliseconds: 200));
    return Semantics(
      inMutuallyExclusiveGroup: true,
      checked: selected,
      button: true,
      label: localized == autonym ? autonym : '$autonym, $localized',
      excludeSemantics: true,
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          key: Key('language-$code'),
          onTap: onSelected,
          borderRadius: BorderRadius.circular(18),
          child: AnimatedContainer(
            duration: duration,
            curve: LuganiMotion.curve,
            constraints: const BoxConstraints(minHeight: 76),
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
            decoration: BoxDecoration(
              color: selected ? AppTheme.primaryLight : scheme.surface,
              borderRadius: BorderRadius.circular(18),
              border: Border.all(color: selected ? AppTheme.action : AppTheme.divider, width: selected ? 2 : 1),
            ),
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(autonym, textDirection: direction, style: AppTheme.editorial(20)),
                      if (localized != autonym)
                        Text(localized, style: TextStyle(color: AppTheme.textSecondary)),
                    ],
                  ),
                ),
                Text(hello, textDirection: direction, style: TextStyle(color: AppTheme.textSecondary, fontStyle: FontStyle.italic)),
                const SizedBox(width: 12),
                AnimatedScale(
                  scale: selected ? 1 : .6,
                  duration: duration,
                  curve: Curves.easeOutBack,
                  child: AnimatedOpacity(
                    opacity: selected ? 1 : 0,
                    duration: duration,
                    child: Icon(Icons.check_circle_rounded, color: AppTheme.action),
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

class _PreferenceTile extends StatelessWidget {
  const _PreferenceTile({required this.icon, required this.title, required this.body, required this.value, required this.onChanged});
  final IconData icon;
  final String title;
  final String body;
  final bool value;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) => DecoratedBox(
        decoration: BoxDecoration(
          color: Theme.of(context).colorScheme.surface,
          borderRadius: BorderRadius.circular(18),
          border: Border.all(color: AppTheme.divider),
        ),
        child: SwitchListTile(
          value: value,
          onChanged: onChanged,
          secondary: Icon(icon, color: AppTheme.action),
          title: Text(title, style: const TextStyle(fontWeight: FontWeight.w700)),
          subtitle: Text(body),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
          contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
        ),
      );
}
