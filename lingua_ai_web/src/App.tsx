import { MotionBoundary } from './design/motion-boundary';
import { AccountDeletion } from './components/AccountSafety';
import { TimelineBoundary } from './components/TimelineBoundary';
import { ClientRecoveryNotice } from './components/ClientRecoveryNotice';
import { ReleaseCompatibilityNotice } from './components/ReleaseCompatibilityNotice';
import { BrowserRouter as Router, Routes, Route, Link, Navigate, useLocation } from 'react-router-dom';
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
import { FlashcardsPage } from './pages/FlashcardsPage';
import { PronunciationPracticePage } from './pages/PronunciationPracticePage';
import { CommunityPage } from './pages/CommunityPage';
import { PracticePage } from './pages/PracticePage';
import { PrivacyPage } from './pages/PrivacyPage';

function AppRoutes() {
  const { state } = useLocation();
  const { user, loading, token } = useAuth();
  const { t } = useLanguage();

  if (loading) {
    return <div className="loading-screen" role="status" aria-label={t("loading")}><div className="spinner"></div></div>;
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
      <Route path="/login" element={!user ? <LoginPage /> : <Navigate to="/" replace />} />
      <Route path="/register" element={!user ? <RegisterPage /> : <Navigate to="/" replace />} />
      
      <Route path="/" element={user ? <AppLayout /> : <Navigate to="/login" replace />}>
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
        <Route path="profile" element={<ProfilePage />} />
        <Route path="settings" element={<ProfilePage settings />} />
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

export default function App() {
  return (
    <LanguageProvider>
      <ThemeProvider>
        <Router>
          <Routes>
            <Route path="/privacy" element={<PrivacyPage />} />
            <Route path="*" element={<LearningApp />} />
          </Routes>
        </Router>
      </ThemeProvider>
    </LanguageProvider>
  );
}
