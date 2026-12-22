import { MotionBoundary } from './design/motion-boundary';
import { AccountDeletion } from './components/AccountSafety';
import { TimelineBoundary } from './components/TimelineBoundary';
import { ClientRecoveryNotice } from './components/ClientRecoveryNotice';
import { ReleaseCompatibilityNotice } from './components/ReleaseCompatibilityNotice';
import { createBrowserRouter, RouterProvider, Routes, Route, Link, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { LanguageProvider, useLanguage } from './context/LanguageContext';
import { TargetLanguageProvider } from './context/TargetLanguageContext';
import { SyncProvider } from './context/SyncContext';
import { ProgressProvider } from './context/ProgressContext';
import { SoundProvider } from './context/SoundContext';
import { ThemeProvider } from './context/ThemeContext';
import { AppLayout } from './components/layout/AppLayout';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { DashboardPage } from './pages/DashboardPage';
import { LessonsPage } from './pages/LessonsPage';
import { LessonQuizPage } from './pages/LessonQuizPage';
import { ManagedAttemptPage } from './pages/ManagedAttemptPage';
import { AiCoachPage } from './pages/AiCoachPage';
import { WritingPracticePage } from './pages/WritingPracticePage';
import { ProfilePage } from './pages/ProfilePage';
import { SettingsPage } from './pages/SettingsPage';
import { FlashcardsPage } from './pages/FlashcardsPage';
import { PronunciationPracticePage } from './pages/PronunciationPracticePage';
import { CommunityPage } from './pages/CommunityPage';
import { ProgressPage } from './pages/ProgressPage';
import { PracticePage } from './pages/PracticePage';
import { PrivacyPage } from './pages/PrivacyPage';
import { WelcomePage } from './pages/WelcomePage';
import { OnboardingPage } from './pages/OnboardingPage';
import { StartupSplash } from './components/welcome/StartupSplash';
import { EntryRedirect } from './components/welcome/EntryRedirect';
import { peekSignOutEntry } from './components/welcome/entry';

function AppRoutes() {
  const { state, pathname, search } = useLocation();
  const { user, loading, token } = useAuth();
  const { t } = useLanguage();

  if (loading) {
    // Identity is verified before any entry or protected screen renders.
    return <StartupSplash />;
  }

  return (
    <Routes>
      <Route path="/account-deletion" element={<main className="lugani-reading lugani-page">
        <h1>{t('deletion_page_title')}</h1>
        <p>{t(user?.isGuest ? 'guest_deletion_disclosure' : 'deletion_disclosure')}</p>
        {token && user && <AccountDeletion key={user.id} guest={!!user.isGuest} />}
        {!user && <Link className="btn-primary" to="/login">{t('sign_in')}</Link>}
        {!user && <p>{t('deletion_profile_path')}</p>}
        {user && !token && <><p>{t('local_guest_deletion_help')}</p><Link to="/profile">{t('profile_settings_title')}</Link></>}
      </main>} />
      <Route path="/welcome" element={!user ? <WelcomePage /> : <EntryRedirect />} />
      <Route path="/onboarding" element={!user ? <OnboardingPage /> : <EntryRedirect />} />
      <Route path="/login" element={!user ? <LoginPage /> : <EntryRedirect />} />
      <Route path="/register" element={!user ? <RegisterPage /> : <EntryRedirect />} />

      {/* New visitors meet the welcome; protected deep links offer sign-in and return afterwards. */}
      <Route path="/" element={user ? <AppLayout /> : pathname === "/"
        ? <Navigate to="/welcome" replace />
        : peekSignOutEntry()
          ? <Navigate to={peekSignOutEntry()!} replace />
          : <Navigate to="/login" replace state={{ from: `${pathname}${search}` }} />}>
        <Route index element={<DashboardPage />} />
        <Route path="lessons" element={<LessonsPage />} />
        <Route path="lessons/:id" element={<LessonQuizPage />} />
        <Route path="lessons/learning/:courseId/:unitId/:kind/:lessonId?" element={<ManagedAttemptPage />} />
        <Route path="practice" element={<PracticePage />} />
        <Route path="writing" element={<WritingPracticePage />} />
        <Route path="ai-coach" element={<AiCoachPage suggestion={state} />} />
        <Route path="flashcards" element={<FlashcardsPage suggestion={state} />} />
        <Route path="pronunciation-practice" element={<PronunciationPracticePage />} />
        <Route path="community" element={<CommunityPage />} />
        <Route path="progress" element={<ProgressPage />} />
        <Route path="profile" element={<ProfilePage />} />
        <Route path="settings" element={<SettingsPage />} />
      </Route>
      
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

import { NetworkProvider } from './context/NetworkContext';

function LearningApp() {
  return (
    <NetworkProvider>
      <ReleaseCompatibilityNotice />
      <AuthProvider>
        <TimelineBoundary>
          <ClientRecoveryNotice />
          <SyncProvider>
            <SoundProvider>
              <MotionBoundary>
                <TargetLanguageProvider>
                  <ProgressProvider>
                    <AppRoutes />
                  </ProgressProvider>
                </TargetLanguageProvider>
              </MotionBoundary>
            </SoundProvider>
          </SyncProvider>
        </TimelineBoundary>
      </AuthProvider>
    </NetworkProvider>
  );
}

// The existing route tree lives under the data router so its forms can block
// same-document navigation through React Router's history integration.
const router = createBrowserRouter([
  { path: '/privacy', element: <PrivacyPage /> },
  { path: '*', element: <LearningApp /> },
]);

export default function App() {
  return (
    <LanguageProvider>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </LanguageProvider>
  );
}
