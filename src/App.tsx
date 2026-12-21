/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from './context/AuthContext';
import { StationProvider } from './context/StationContext';
import { ToastProvider } from './context/ToastContext';
import { RequireAdmin, RequireAuth } from './components/ProtectedRoute';
import { AdminLayout } from './layouts/AdminLayout';
import { PublicLayout } from './layouts/PublicLayout';
import { UserLayout } from './layouts/UserLayout';

// Public & Auth Pages
import { AdminLoginPage } from './pages/AdminLoginPage';
import { CommonScanPage } from './pages/CommonScanPage';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage';
import { HomePage } from './pages/HomePage';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { ResetPasswordPage } from './pages/ResetPasswordPage';
import { SystemHealthPage } from './pages/SystemHealthPage';

// User Portal Pages
import { UserAnalyticsPage } from './pages/UserAnalyticsPage';
import { UserBatteryHealthPage } from './pages/UserBatteryHealthPage';
import { UserDashboardPage } from './pages/UserDashboardPage';
import { UserInspectionsPage } from './pages/UserInspectionsPage';
import { UserLiveScanPage } from './pages/UserLiveScanPage';
import { UserPhotosPage } from './pages/UserPhotosPage';
import { UserProfilePage } from './pages/UserProfilePage';
import { UserReportsPage } from './pages/UserReportsPage';
import { UserSettingsPage } from './pages/UserSettingsPage';

// Admin Portal Pages
import { AdminAlertsPage } from './pages/AdminAlertsPage';
import { AdminDashboardPage } from './pages/AdminDashboardPage';
import { AdminGuestsPage } from './pages/AdminGuestsPage';
import { AdminInspectionsPage } from './pages/AdminInspectionsPage';
import { AdminRolesPage } from './pages/AdminRolesPage';
import { AdminStationsPage } from './pages/AdminStationsPage';
import { AdminUsersPage } from './pages/AdminUsersPage';
import { AuditTraceabilityPage } from './pages/AuditTraceabilityPage';
import { DatasetManagementPage } from './pages/DatasetManagementPage';
import { LiveInspectionPage } from './pages/LiveInspectionPage';
import { ModelEvaluationPage } from './pages/ModelEvaluationPage';
import { ModelManagementPage } from './pages/ModelManagementPage';
import { ModelTrainingPage } from './pages/ModelTrainingPage';
import { SopWorkflowPage } from './pages/SopWorkflowPage';
import { SystemSettingsPage } from './pages/SystemSettingsPage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10000,
      refetchOnWindowFocus: false,
    },
  },
});

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <AuthProvider>
          <StationProvider>
            <BrowserRouter>
              <Routes>
                {/* Public Guest & Authentication Routes */}
                <Route element={<PublicLayout />}>
                  <Route path="/" element={<HomePage />} />
                  <Route path="/public/scan" element={<CommonScanPage />} />
                  <Route path="/ai-inspection" element={<CommonScanPage />} />
                  <Route path="/scan" element={<Navigate to="/public/scan" replace />} />
                  <Route path="/health" element={<SystemHealthPage />} />
                  <Route path="/login" element={<LoginPage />} />
                  <Route path="/register" element={<RegisterPage />} />
                  <Route path="/forgot-password" element={<ForgotPasswordPage />} />
                  <Route path="/reset-password" element={<ResetPasswordPage />} />
                  <Route path="/admin/login" element={<AdminLoginPage />} />
                </Route>

                {/* Registered User Portal (Personal Ownership Enforced) */}
                <Route
                  path="/user"
                  element={
                    <RequireAuth>
                      <UserLayout />
                    </RequireAuth>
                  }
                >
                  <Route index element={<Navigate to="/user/dashboard" replace />} />
                  <Route path="dashboard" element={<UserDashboardPage />} />
                  <Route path="live-scan" element={<UserLiveScanPage />} />
                  <Route path="upload-scan" element={<CommonScanPage />} />
                  <Route path="scan" element={<Navigate to="/user/upload-scan" replace />} />
                  <Route path="ai-inspection" element={<Navigate to="/user/upload-scan" replace />} />
                  <Route path="inspections" element={<UserInspectionsPage />} />
                  <Route path="photos" element={<UserPhotosPage />} />
                  <Route path="battery-health" element={<UserBatteryHealthPage />} />
                  <Route path="analytics" element={<UserAnalyticsPage />} />
                  <Route path="reports" element={<UserReportsPage />} />
                  <Route path="profile" element={<UserProfilePage />} />
                  <Route path="settings" element={<UserSettingsPage />} />
                </Route>

              {/* Administrator Portal (Strict Admin RBAC Enforced) */}
              <Route
                path="/admin"
                element={
                  <RequireAdmin>
                    <AdminLayout />
                  </RequireAdmin>
                }
              >
                <Route index element={<Navigate to="/admin/dashboard" replace />} />
                <Route path="dashboard" element={<AdminDashboardPage />} />
                <Route path="users" element={<AdminUsersPage />} />
                <Route path="guests" element={<AdminGuestsPage />} />
                <Route path="inspections" element={<AdminInspectionsPage />} />
                <Route path="live" element={<LiveInspectionPage />} />
                <Route path="datasets" element={<DatasetManagementPage />} />
                <Route path="training" element={<ModelTrainingPage />} />
                <Route path="evaluation" element={<ModelEvaluationPage />} />
                <Route path="models" element={<ModelManagementPage />} />
                <Route path="sop" element={<SopWorkflowPage />} />
                <Route path="alerts" element={<AdminAlertsPage />} />
                <Route path="audit" element={<AuditTraceabilityPage />} />
                <Route path="stations" element={<AdminStationsPage />} />
                <Route path="health" element={<SystemHealthPage />} />
                <Route path="roles" element={<AdminRolesPage />} />
                <Route path="api-docs" element={<Navigate to="/admin/health" replace />} />
                <Route path="settings" element={<SystemSettingsPage />} />
              </Route>

              {/* Legacy route redirects */}
              <Route path="/inspection" element={<Navigate to="/public/scan" replace />} />
              <Route path="/training" element={<Navigate to="/admin/training" replace />} />
              <Route path="/datasets" element={<Navigate to="/admin/datasets" replace />} />
              <Route path="/verification" element={<Navigate to="/admin/inspections" replace />} />
              <Route path="/sop" element={<Navigate to="/admin/sop" replace />} />
              <Route path="/evaluation" element={<Navigate to="/admin/evaluation" replace />} />
              <Route path="/models" element={<Navigate to="/admin/models" replace />} />
              <Route path="/history" element={<Navigate to="/user/inspections" replace />} />
              <Route path="/audit" element={<Navigate to="/admin/audit" replace />} />
              <Route path="/users" element={<Navigate to="/admin/users" replace />} />
              <Route path="/api-docs" element={<Navigate to="/admin/health" replace />} />
              <Route path="/settings" element={<Navigate to="/user/settings" replace />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </BrowserRouter>
        </StationProvider>
      </AuthProvider>
    </ToastProvider>
  </QueryClientProvider>
  );
}
