import { Route, Routes } from 'react-router-dom';
import { ProtectedRoute } from '@/components/auth/ProtectedRoute';
import { AppShell } from '@/components/layout/AppShell';
import LoginPage from '@/features/auth/LoginPage';
import HomePage from '@/features/home/HomePage';
import ClassMode from '@/features/class-mode/ClassMode';
import LibraryPage from '@/features/library/LibraryPage';
import ExpressionDetailPage from '@/features/library/ExpressionDetailPage';
import GrammarPracticePage from '@/features/library/GrammarPracticePage';
import RandomPracticePage from '@/features/practice/RandomPracticePage';
import PracticeHomePage from '@/features/practice/PracticeHomePage';
import PracticeSetupPage from '@/features/practice/PracticeSetupPage';
import PracticeSessionPage from '@/features/practice/PracticeSessionPage';
import ConversationPromptPage from '@/features/practice/ConversationPromptPage';
import PracticeStatsPage from '@/features/practice/PracticeStatsPage';
import PracticeHistoryPage from '@/features/practice/PracticeHistoryPage';
import VocabularyListPage from '@/features/vocabulary/VocabularyListPage';
import VocabularyDetailPage from '@/features/vocabulary/VocabularyDetailPage';
import MorePage from '@/features/more/MorePage';
import TodayPractice from '@/features/today/TodayPractice';
import DashboardPage from '@/features/dashboard/DashboardPage';
import PasteSavePage from '@/features/paste-save/PasteSavePage';
import AiBatchAddPage from '@/features/ai-batch/AiBatchAddPage';
import SyncStatusPage from '@/features/sync-status/SyncStatusPage';
import TodayReview from '@/features/review/TodayReview';
import AiChatPlaceholder from '@/features/ai-chat/AiChatPlaceholder';
import SettingsPage from '@/features/settings/SettingsPage';
import AdminPromptsPage from '@/features/admin/AdminPromptsPage';
import RoleplayLayout from '@/features/roleplay/RoleplayLayout';
import DialoguesPage from '@/features/roleplay/pages/DialoguesPage';
import ExpressionsPage from '@/features/roleplay/pages/ExpressionsPage';
import ListenPage from '@/features/roleplay/pages/ListenPage';
import VariantsPage from '@/features/roleplay/pages/VariantsPage';
import VocabPage from '@/features/roleplay/pages/VocabPage';
import RoleplayPage from '@/features/roleplay/pages/RoleplayPage';
import PromptPage from '@/features/roleplay/pages/PromptPage';
import ErrorsPage from '@/features/roleplay/pages/ErrorsPage';
import ProgressPage from '@/features/roleplay/pages/ProgressPage';
import ShadowingHomePage from '@/features/shadowing/ShadowingHomePage';
import ShadowingStudyPage from '@/features/shadowing/ShadowingStudyPage';

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        path="/*"
        element={
          <ProtectedRoute>
            <AppShell>
              <Routes>
                <Route path="/" element={<HomePage />} />
                <Route path="/class-mode" element={<ClassMode />} />
                <Route path="/library" element={<LibraryPage />} />
                <Route path="/expression/:id" element={<ExpressionDetailPage />} />
                <Route path="/expression/:id/practice" element={<GrammarPracticePage />} />
                <Route path="/practice" element={<PracticeHomePage />} />
                <Route path="/practice/random" element={<RandomPracticePage />} />
                <Route path="/practice/new" element={<PracticeSetupPage />} />
                <Route path="/practice/session/:id" element={<PracticeSessionPage />} />
                <Route path="/practice/conversation" element={<ConversationPromptPage />} />
                <Route path="/practice/stats" element={<PracticeStatsPage />} />
                <Route path="/practice/history" element={<PracticeHistoryPage />} />
                <Route path="/vocabulary" element={<VocabularyListPage />} />
                <Route path="/vocabulary/:lemmaId" element={<VocabularyDetailPage />} />
                <Route path="/more" element={<MorePage />} />
                <Route path="/today" element={<TodayPractice />} />
                <Route path="/dashboard" element={<DashboardPage />} />
                <Route path="/paste-save" element={<PasteSavePage />} />
                <Route path="/ai-batch" element={<AiBatchAddPage />} />
                <Route path="/sync-status" element={<SyncStatusPage />} />
                <Route path="/review" element={<TodayReview />} />
                <Route path="/ai-chat" element={<AiChatPlaceholder />} />
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="/admin/prompts" element={<AdminPromptsPage />} />
                <Route path="/shadowing" element={<ShadowingHomePage />} />
                <Route path="/shadowing/:id" element={<ShadowingStudyPage />} />
                <Route path="/roleplay" element={<RoleplayLayout />}>
                  <Route index element={<DialoguesPage />} />
                  <Route path="expressions" element={<ExpressionsPage />} />
                  <Route path="listen" element={<ListenPage />} />
                  <Route path="variants" element={<VariantsPage />} />
                  <Route path="vocab" element={<VocabPage />} />
                  <Route path="play" element={<RoleplayPage />} />
                  <Route path="prompt" element={<PromptPage />} />
                  <Route path="exam" element={<RoleplayPage key="exam" exam />} />
                  <Route path="errors" element={<ErrorsPage />} />
                  <Route path="progress" element={<ProgressPage />} />
                </Route>
              </Routes>
            </AppShell>
          </ProtectedRoute>
        }
      />
    </Routes>
  );
}
