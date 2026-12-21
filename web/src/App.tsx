import { lazy, Suspense, useEffect } from 'react';

import { Navigate, Route, Routes } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { auth } from './api';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/Login';
import { BookingsPage } from './pages/Bookings';
import { BookingDetailPage } from './pages/BookingDetail';
import { BookingFormPage } from './pages/BookingForm';
import { CustomersPage } from './pages/Customers';
import { SegmentPage } from './pages/SegmentPage';
import { SchedulingPage } from './pages/Scheduling';
import { CleanerPlanPage } from './pages/CleanerPlan';
import { SchedulingInsightsPage } from './pages/SchedulingInsights';
import { UtilizationPage } from './pages/Utilization';
import { KpiScorecardPage } from './pages/KpiScorecard';
import { KpiChurnComparePage } from './pages/KpiChurnCompare';
import { KpiCohortsPage } from './pages/KpiCohorts';
import { CancellationReasonsPage } from './pages/CancellationReasons';
import { ComplaintsPage } from './pages/Complaints';
import { ComplaintTrackerPage } from './pages/ComplaintTracker';
import { CleanerReportsPage, CleanerReportPage } from './pages/CleanerReports';
import { CleanerReports2Page, CleanerReport2Page } from './pages/CleanerReports2';
import { CustomerInsightsPage } from './pages/CustomerTrends';
import { CustomerProfilePage } from './pages/CustomerProfile';
import { TeamsPage } from './pages/Teams';
import { OrganizationsPage } from './commercial/Organizations';
import { OrganizationPage } from './commercial/OrganizationPage';
import { ProgramsPage } from './commercial/Programs';
import { WorkforcePage } from './commercial/Workforce';
import { ChargesPage } from './pages/Charges';
import { TimeTrackingPage } from './pages/TimeTracking';
import { FeedbackPage } from './pages/Feedback';
import { DispatchPage } from './pages/Dispatch';
import { MarginsPage } from './pages/Margins';

import { QuotesPage, TeamPaymentsPage } from './pages/Lists';
import { QuoteDetailPage } from './pages/QuoteDetail';
import { ApiCatalogPage } from './pages/ApiCatalog';
import { InboxPage } from './pages/Inbox';
import { ScorecardPage } from './pages/Scorecard';
import { ContactPage, InboxSettingsPage, SimulatorPage, SupervisorPage, CleanerRedirectPage } from './pages/SupportPages';
import { ContactsPage } from './pages/Contacts';
import { GoogleReviewsPage } from './pages/GoogleReviews';
import { CallsPage } from './pages/Calls';

// The map library is large, so the Routes page loads on demand.
const RoutesPage = lazy(() => import('./pages/Routes').then((m) => ({ default: m.RoutesPage })));

export function App() {
  const queryClient = useQueryClient();
  const me = useQuery({ queryKey: ['me'], queryFn: auth.me, retry: false });

  // Any 401 from Launch27 means the session is gone: show the login screen.
  useEffect(() => {
    const onLoggedOut = () => queryClient.setQueryData(['me'], null);
    window.addEventListener('l27:logged-out', onLoggedOut);
    return () => window.removeEventListener('l27:logged-out', onLoggedOut);
  }, [queryClient]);

  if (me.isLoading) return <div className="center muted">Loading…</div>;
  if (!me.data) return <LoginPage onLoggedIn={() => me.refetch()} />;

  return (
    <Routes>
      <Route element={<Layout email={me.data.email} />}>
        <Route index element={<Navigate to="/inbox" replace />} />
        <Route path="inbox" element={<InboxPage />} />
        <Route path="inbox/:id" element={<InboxPage />} />
        <Route path="calls" element={<CallsPage />} />
        <Route path="contacts" element={<ContactsPage />} />
        <Route path="contacts/:id" element={<ContactPage />} />
        <Route path="google-reviews" element={<GoogleReviewsPage />} />
        <Route path="supervisor" element={<SupervisorPage />} />
        <Route path="scorecard" element={<ScorecardPage />} />
        <Route path="inbox-simulator" element={<SimulatorPage />} />
        <Route path="inbox-settings" element={<InboxSettingsPage />} />
        <Route path="dispatch" element={<DispatchPage />} />
        <Route
          path="routes"
          element={
            <Suspense fallback={<div className="muted">Loading map…</div>}>
              <RoutesPage />
            </Suspense>
          }
        />
        <Route path="bookings" element={<BookingsPage />} />
        <Route path="bookings/new" element={<BookingFormPage />} />
        <Route path="bookings/:id" element={<BookingDetailPage />} />
        <Route path="bookings/:id/edit" element={<BookingFormPage />} />
        <Route path="customers" element={<CustomersPage />} />
        <Route path="schedule" element={<SchedulingPage />} />
        <Route path="cleaners/:id" element={<CleanerRedirectPage />} />
        <Route path="schedule/cleaner/:id" element={<CleanerPlanPage />} />
        <Route path="customers/trends" element={<Navigate to="/reports/customers" replace />} />
        <Route path="commercial" element={<Navigate to="/commercial/organizations" replace />} />
        <Route path="commercial/organizations" element={<OrganizationsPage />} />
        <Route path="commercial/organizations/:key" element={<OrganizationPage />} />
        <Route path="commercial/programs" element={<ProgramsPage />} />
        <Route path="commercial/workforce" element={<WorkforcePage />} />
        <Route path="reports/customers" element={<CustomerInsightsPage />} />
        <Route path="reports/scheduling" element={<SchedulingInsightsPage />} />
        <Route path="reports/utilization" element={<UtilizationPage />} />
        <Route path="reports/kpi" element={<KpiScorecardPage />} />
        <Route path="reports/kpi/churn-compare" element={<KpiChurnComparePage />} />
        <Route path="reports/kpi/cohorts" element={<KpiCohortsPage />} />
        <Route path="reports/kpi/cancellation-reasons" element={<CancellationReasonsPage />} />
        <Route path="complaints" element={<ComplaintsPage />} />
        <Route path="complaint-tracking" element={<ComplaintTrackerPage />} />
        <Route path="complaint-tracking/:id" element={<ComplaintTrackerPage />} />
        <Route path="reports/headroom" element={<Navigate to="/reports/utilization" replace />} />
        <Route path="reports/cleaners" element={<CleanerReportsPage />} />
        <Route path="reports/cleaners/:id" element={<CleanerReportPage />} />
        <Route path="reports/cleaners-2" element={<CleanerReports2Page />} />
        <Route path="reports/cleaners-2/:id" element={<CleanerReport2Page />} />
        <Route path="customers/segments/:segment" element={<SegmentPage />} />
        <Route path="customers/:id" element={<CustomerProfilePage />} />
        <Route path="teams" element={<TeamsPage />} />
        <Route path="time-tracking" element={<TimeTrackingPage />} />
        <Route path="quotes" element={<QuotesPage />} />
        <Route path="quotes/:id" element={<QuoteDetailPage />} />
        <Route path="charges" element={<ChargesPage />} />
        <Route path="profitability" element={<MarginsPage />} />
        <Route path="team-payments" element={<TeamPaymentsPage />} />
        <Route path="feedback" element={<FeedbackPage />} />
        <Route path="api" element={<ApiCatalogPage />} />
        <Route path="*" element={<div className="muted">Page not found.</div>} />
      </Route>
    </Routes>
  );
}
