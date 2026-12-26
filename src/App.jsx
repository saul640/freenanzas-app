import { lazy, Suspense } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import Onboarding from './components/Onboarding';
const Dashboard = lazy(() => import('./components/Dashboard'));
const AddTransaction = lazy(() => import('./components/AddTransaction'));
const QuickAddTransaction = lazy(() => import('./components/QuickAddTransaction'));
const CsvImport = lazy(() => import('./components/CsvImport'));
const BudgetsGoals = lazy(() => import('./components/BudgetsGoals'));
const Transactions = lazy(() => import('./components/Transactions'));
const ExpenseDetail = lazy(() => import('./components/ExpenseDetail'));
const Profile = lazy(() => import('./components/Profile'));
const RecurringExpenses = lazy(() => import('./components/RecurringExpenses'));
const MonthlyBudget = lazy(() => import('./components/MonthlyBudget'));
const CreditCards = lazy(() => import('./components/CreditCards'));
const AIAdvisor = lazy(() => import('./components/AIAdvisor'));
const FinancialPlan = lazy(() => import('./components/FinancialPlan'));
const Loans = lazy(() => import('./components/Loans'));
const AuthAction = lazy(() => import('./components/AuthAction'));
const LegalPage = lazy(() => import('./components/LegalPage'));
const SecurityPrivacy = lazy(() => import('./components/SecurityPrivacy'));
import { AuthProvider } from './contexts/AuthContextProvider';
import PrivateRoute from './components/PrivateRoute';

function App() {
  return (
    <AuthProvider>
      <Router>
        <div className="min-h-screen bg-background-light dark:bg-background-dark text-text-main dark:text-gray-100 transition-all duration-500 ease-in-out font-display">
          <main className="max-w-md mx-auto bg-surface-light dark:bg-surface-dark min-h-screen shadow-soft relative overflow-hidden transition-all duration-500 ease-in-out">
            <Suspense fallback={<div role="status" className="p-10 text-center">Cargando…</div>}>
            <Routes>
              <Route path="/" element={<PrivateRoute><Dashboard /></PrivateRoute>} />
              <Route path="/onboarding" element={<Onboarding />} />
              <Route path="/auth/action" element={<AuthAction />} />
              <Route path="/privacy" element={<LegalPage policyKey="privacy" />} />
              <Route path="/terms" element={<LegalPage policyKey="terms" />} />
              <Route path="/data-deletion" element={<LegalPage policyKey="dataDeletion" />} />
              <Route path="/ai-financial-notice" element={<LegalPage policyKey="aiNotice" />} />
              <Route path="/refunds-cancellation" element={<LegalPage policyKey="refunds" />} />
              <Route path="/add" element={<PrivateRoute><QuickAddTransaction /></PrivateRoute>} />
              <Route path="/add-advanced" element={<PrivateRoute><AddTransaction /></PrivateRoute>} />
              <Route path="/add/:txId" element={<PrivateRoute><AddTransaction /></PrivateRoute>} />
              <Route path="/budgets" element={<PrivateRoute><BudgetsGoals /></PrivateRoute>} />
              <Route path="/transactions" element={<PrivateRoute><Transactions /></PrivateRoute>} />
              <Route path="/transactions/import" element={<PrivateRoute><CsvImport /></PrivateRoute>} />
              <Route path="/expenses" element={<PrivateRoute><ExpenseDetail /></PrivateRoute>} />
              <Route path="/profile" element={<PrivateRoute><Profile /></PrivateRoute>} />
              <Route path="/security-privacy" element={<PrivateRoute><SecurityPrivacy /></PrivateRoute>} />
              <Route path="/recurring" element={<PrivateRoute><RecurringExpenses /></PrivateRoute>} />
              <Route path="/plan" element={<PrivateRoute><FinancialPlan /></PrivateRoute>} />
              <Route path="/budget" element={<PrivateRoute><MonthlyBudget /></PrivateRoute>} />
              <Route path="/cards" element={<PrivateRoute><CreditCards /></PrivateRoute>} />
              <Route path="/advisor" element={<PrivateRoute><AIAdvisor /></PrivateRoute>} />
              <Route path="/loans" element={<PrivateRoute><Loans /></PrivateRoute>} />
              <Route path="*" element={<Navigate replace to="/" />} />
            </Routes>
            </Suspense>
          </main>
        </div>
      </Router>
    </AuthProvider>
  );
}

export default App;
