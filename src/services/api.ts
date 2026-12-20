import axios, { AxiosError } from 'axios';
import type {
  AdminDashboardData,
  AdminGuestActivity,
  AdminRoleSummary,
  AlertRecord,
  ApiErrorInfo,
  AuditLogRecord,
  AuditVerificationReport,
  AuthUser,
  BatteryHealthEntry,
  DashboardAnalytics,
  DashboardSummary,
  DatabaseHealthResponse,
  DatasetImageRecord,
  DatasetRecord,
  GuestScanResponse,
  HealthResponse,
  InspectionResponse,
  ModelVersionRecord,
  ReadinessResponse,
  ReportRecord,
  SopDefinitionRecord,
  StationInfo,
  SystemStatusResponse,
  TrainingJobRecord,
  TrainingMetricPoint,
  UserDashboardData,
  UserInspectionItem,
  UserPhotoRecord,
  UserRole,
  UserScanResponse,
  VerificationHistoryRecord,
  WorkerDeviceRecord,
  WorkersStatusResponse,
} from '../types/battguard';

function normalizeApiBaseUrl(raw?: string): string {
  if (!raw || !/^https?:\/\//i.test(raw.trim())) {
    // Only fall back to localhost during local Vite development.
    return import.meta.env.PROD ? '' : 'http://localhost:8000/api';
  }
  const clean = raw.trim().replace(/\/+$/, '');
  return clean.endsWith('/api') ? clean : `${clean}/api`;
}

let runtimeApiBaseUrl: string = normalizeApiBaseUrl(import.meta.env.VITE_API_BASE_URL as string | undefined);

export function getApiBaseUrl(): string {
  return runtimeApiBaseUrl;
}

export function getBackendOriginUrl(): string {
  return runtimeApiBaseUrl.replace(/\/api$/, '');
}

export function setApiBaseUrl(url: string): void {
  const trimmed = url.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error('API URL must begin with http:// or https://');
  }
  runtimeApiBaseUrl = normalizeApiBaseUrl(trimmed);
  apiClient.defaults.baseURL = runtimeApiBaseUrl;
}

export function getWsBaseUrl(): string {
  const envWs = import.meta.env.VITE_WS_BASE_URL as string | undefined;
  if (envWs && /^wss?:\/\//i.test(envWs)) {
    return envWs.replace(/\/+$/, '');
  }
  const origin = getBackendOriginUrl();
  return origin ? origin.replace(/^http/i, 'ws') : '';
}

// Keep access token strictly in JS memory (never localStorage / sessionStorage)
let inMemoryAccessToken: string | null = null;
let sessionExpiredHandler: (() => void) | null = null;

export function setAccessToken(token: string | null): void {
  inMemoryAccessToken = token;
}

export function getAccessToken(): string | null {
  return inMemoryAccessToken;
}

export function onSessionExpired(handler: (() => void) | null): void {
  sessionExpiredHandler = handler;
}

export const apiClient = axios.create({
  baseURL: runtimeApiBaseUrl,
  timeout: 25000,
  withCredentials: true,
  headers: {
    'X-Requested-With': 'BattGuardEdgeSPA',
  },
});

// Request interceptor: attach current Bearer token & ensure latest base URL
apiClient.interceptors.request.use((config) => {
  if (!runtimeApiBaseUrl) {
    return Promise.reject(
      new Error(
        'API URL NOT CONFIGURED — Set VITE_API_BASE_URL (e.g. https://battguard-edge-api.onrender.com/api) in your Render Static Site environment variables and redeploy.'
      )
    );
  }
  config.baseURL = runtimeApiBaseUrl;
  if (inMemoryAccessToken) {
    config.headers.Authorization = `Bearer ${inMemoryAccessToken}`;
  }
  return config;
});

// Response interceptor: automatic 401 session expiry handling without swallowing errors
apiClient.interceptors.response.use(
  (response) => response,
  (error: AxiosError) => {
    const status = error.response?.status;
    const reqUrl = error.config?.url ?? '';
    const isAuthAttempt =
      reqUrl.includes('/auth/login') ||
      reqUrl.includes('/auth/admin-login') ||
      reqUrl.includes('/auth/register') ||
      reqUrl.includes('/auth/refresh') ||
      reqUrl.includes('/auth/bootstrap');
    if (status === 401 && inMemoryAccessToken && !isAuthAttempt) {
      inMemoryAccessToken = null;
      sessionExpiredHandler?.();
    }
    return Promise.reject(error);
  }
);

export function parseApiError(error: unknown): ApiErrorInfo {
  if (axios.isAxiosError(error)) {
    const ax = error as AxiosError<{ detail?: string; message?: string }>;
    if (!ax.response) {
      const base = getApiBaseUrl();
      return {
        status: null,
        isNetworkError: true,
        message: base
          ? `BACKEND DISCONNECTED — Cannot reach ${base}. Verify FastAPI is running on Render and CORS (FRONTEND_ORIGIN) allows this origin.`
          : 'API URL NOT CONFIGURED — Set VITE_API_BASE_URL in the Render Static Site environment settings and redeploy.',
      };
    }
    const detail = ax.response.data?.detail ?? ax.response.data?.message ?? ax.message;
    return {
      status: ax.response.status,
      isNetworkError: false,
      message: typeof detail === 'string' ? detail : `HTTP ${ax.response.status} error`,
    };
  }
  return {
    status: null,
    isNetworkError: false,
    message: error instanceof Error ? error.message : 'Unexpected API error',
  };
}

export const api = {
  // System Health & Readiness (canonical /api/* prefix so VITE_API_BASE_URL always matches)
  health: async () => (await apiClient.get<HealthResponse>('/health')).data,
  dbHealth: async () => {
    const res = await apiClient.get<DatabaseHealthResponse>('/health/db', {
      validateStatus: (status) => status === 200 || status === 503,
    });
    return res.data;
  },
  ready: async () => {
    const res = await apiClient.get<ReadinessResponse>('/ready', {
      validateStatus: (status) => status === 200 || status === 503,
    });
    return res.data;
  },
  apiHealth: async () => (await apiClient.get<HealthResponse>('/health')).data,
  apiReady: async () => {
    const res = await apiClient.get<ReadinessResponse>('/ready', {
      validateStatus: (status) => status === 200 || status === 503,
    });
    return res.data;
  },
  systemStatus: async () => (await apiClient.get<SystemStatusResponse>('/system/status')).data,
  workersStatus: async () => (await apiClient.get<WorkersStatusResponse>('/workers/status')).data,

  // Auth
  authStatus: async () =>
    (
      await apiClient.get<{
        bootstrap_required: boolean;
        admin_configured?: boolean;
        self_registration_enabled: boolean;
        admin_mfa_required?: boolean;
      }>('/auth/status')
    ).data,
  register: async (payload: {
    full_name: string;
    email: string;
    password: string;
    confirm_password: string;
    organization?: string;
    employee_id?: string;
    accept_terms: boolean;
  }) => (await apiClient.post<{ message: string; user: AuthUser }>('/auth/register', payload)).data,
  bootstrapAdmin: async (payload: { email: string; full_name: string; operator_code: string; password: string }) =>
    (await apiClient.post<{ access_token: string; user: AuthUser }>('/auth/bootstrap', payload)).data,
  login: async (email: string, password: string, remember_me = false) =>
    (await apiClient.post<{ access_token: string; user: AuthUser }>('/auth/login', { email, password, remember_me }))
      .data,
  adminLogin: async (email: string, password: string, mfa_code?: string, remember_me = false) =>
    (
      await apiClient.post<{ access_token: string; user: AuthUser }>('/auth/admin-login', {
        email,
        password,
        mfa_code: mfa_code || undefined,
        remember_me,
      })
    ).data,
  refreshSession: async () =>
    (await apiClient.post<{ access_token: string; user: AuthUser }>('/auth/refresh')).data,
  forgotPassword: async (email: string) =>
    (
      await apiClient.post<{ message: string; smtp_configured: boolean; email_dispatched: boolean }>(
        '/auth/forgot-password',
        { email }
      )
    ).data,
  resetPassword: async (payload: { token: string; new_password: string; confirm_password: string }) =>
    (await apiClient.post<{ message: string }>('/auth/reset-password', payload)).data,
  logout: async () => (await apiClient.post('/auth/logout')).data,
  me: async () => (await apiClient.get<AuthUser>('/auth/me')).data,
  mfaSetup: async () => (await apiClient.post<{ secret: string; otpauth_uri: string }>('/auth/mfa/setup')).data,
  mfaEnable: async (code: string) => (await apiClient.post<{ mfa_enabled: boolean }>('/auth/mfa/enable', { code })).data,

  // Public Guest Scanning (temporary processing only)
  publicScan: async (formData: FormData) =>
    (
      await apiClient.post<GuestScanResponse>('/public/scan', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: 60000,
      })
    ).data,
  publicDiscard: async (guest_claim_token: string) =>
    (await apiClient.post<{ discarded: boolean }>('/public/discard', { guest_claim_token })).data,

  // User Portal (strict personal ownership)
  userDashboard: async () => (await apiClient.get<UserDashboardData>('/user/dashboard')).data,
  userProfile: async () => (await apiClient.get<AuthUser>('/user/profile')).data,
  updateUserProfile: async (payload: { full_name: string; organization?: string; employee_id?: string }) =>
    (await apiClient.put<AuthUser>('/user/profile', payload)).data,
  userScan: async (formData: FormData) =>
    (
      await apiClient.post<UserScanResponse>('/user/scan', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: 60000,
      })
    ).data,
  claimGuestScan: async (payload: { guest_claim_token: string; battery_serial?: string; confirm_save: boolean }) =>
    (await apiClient.post<UserScanResponse>('/user/claim-guest-scan', payload)).data,
  userInspections: async (params?: { page?: number; page_size?: number }) =>
    (
      await apiClient.get<{ items: UserInspectionItem[]; total: number; page: number; page_size: number }>(
        '/user/inspections',
        { params }
      )
    ).data,
  userInspection: async (id: string) => (await apiClient.get<UserInspectionItem>(`/user/inspections/${id}`)).data,
  userPhotos: async () => (await apiClient.get<UserPhotoRecord[]>('/user/photos')).data,
  userPhotoBlob: async (photoId: string) =>
    (await apiClient.get<Blob>(`/user/photos/${photoId}/file`, { responseType: 'blob' })).data,
  deleteUserPhoto: async (photoId: string) => (await apiClient.delete(`/user/photos/${photoId}`)).data,
  userBatteryHealth: async () => (await apiClient.get<BatteryHealthEntry[]>('/user/battery-health')).data,
  addBatteryHealth: async (payload: {
    battery_serial: string;
    voltage_v?: number | null;
    temperature_c?: number | null;
    capacity_mah?: number | null;
    soc_pct?: number | null;
    soh_pct?: number | null;
    measurement_source: string;
    notes?: string;
  }) => (await apiClient.post<BatteryHealthEntry>('/user/battery-health', payload)).data,
  userReports: async () => (await apiClient.get<ReportRecord[]>('/user/reports')).data,
  downloadReportBlob: async (reportId: string) =>
    (await apiClient.get<Blob>(`/user/reports/${reportId}/download`, { responseType: 'blob' })).data,

  // Admin Portal (strict Administrator RBAC)
  adminDashboard: async () => (await apiClient.get<AdminDashboardData>('/admin/dashboard')).data,
  adminUsers: async (search?: string) =>
    (await apiClient.get<AuthUser[]>('/admin/users', { params: search ? { search } : undefined })).data,
  adminUpdateUserStatus: async (id: string, is_active: boolean) =>
    (await apiClient.patch<AuthUser>(`/admin/users/${id}/status`, { is_active })).data,
  adminUpdateUserRole: async (id: string, role: UserRole) =>
    (await apiClient.patch<AuthUser>(`/admin/users/${id}/role`, { role })).data,
  adminGuests: async () => (await apiClient.get<AdminGuestActivity[]>('/admin/guests')).data,
  adminInspections: async (params?: { page?: number; page_size?: number }) =>
    (
      await apiClient.get<{ items: UserInspectionItem[]; total: number; page: number; page_size: number }>(
        '/admin/inspections',
        { params }
      )
    ).data,
  adminAnalytics: async () =>
    (
      await apiClient.get<{
        daily_inspections: { date: string; passed: number; failed: number; hold: number }[];
        total_inspections: number;
        guest_scans_total: number;
      }>('/admin/analytics')
    ).data,
  adminAuditLogs: async (params?: { page?: number; page_size?: number }) =>
    (await apiClient.get<{ items: AuditLogRecord[]; total: number }>('/admin/audit-logs', { params })).data,
  adminRoles: async () => (await apiClient.get<AdminRoleSummary[]>('/admin/roles')).data,
  adminWorkers: async () => (await apiClient.get<WorkerDeviceRecord[]>('/admin/workers')).data,

  // Stations
  listStations: async () => (await apiClient.get<StationInfo[]>('/stations')).data,

  // Dashboard
  dashboardSummary: async () => (await apiClient.get<DashboardSummary>('/dashboard/summary')).data,
  dashboardAnalytics: async (days = 14) =>
    (await apiClient.get<DashboardAnalytics>('/dashboard/analytics', { params: { days } })).data,

  // Datasets
  listDatasets: async () => (await apiClient.get<DatasetRecord[]>('/datasets')).data,
  getDataset: async (id: string) =>
    (await apiClient.get<{ dataset: DatasetRecord; images: DatasetImageRecord[] }>(`/datasets/${id}`)).data,
  validateDataset: async (id: string) =>
    (await apiClient.post<DatasetRecord>(`/datasets/${id}/validate`)).data,
  uploadDataset: async (formData: FormData) =>
    (
      await apiClient.post<DatasetRecord>('/datasets/upload', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: 120000,
      })
    ).data,
  deleteDataset: async (id: string) => (await apiClient.delete(`/datasets/${id}`)).data,

  // Training
  listTrainingJobs: async () => (await apiClient.get<TrainingJobRecord[]>('/training/jobs')).data,
  getTrainingJob: async (id: string) =>
    (
      await apiClient.get<{ job: TrainingJobRecord; metrics: TrainingMetricPoint[]; logs: string[] }>(
        `/training/jobs/${id}`
      )
    ).data,
  startTraining: async (payload: {
    dataset_id: string;
    architecture: string;
    model_size: string;
    epochs: number;
    batch_size: number;
    image_size: number;
    learning_rate: number;
    device: string;
  }) => (await apiClient.post<TrainingJobRecord>('/training/start', payload)).data,
  cancelTraining: async (id: string) =>
    (await apiClient.post<TrainingJobRecord>(`/training/jobs/${id}/cancel`)).data,

  // Models
  listModels: async () => (await apiClient.get<ModelVersionRecord[]>('/models')).data,
  evaluateModel: async (id: string) =>
    (await apiClient.post<ModelVersionRecord>(`/models/${id}/evaluate`)).data,
  exportModelOnnx: async (id: string) =>
    (await apiClient.post<ModelVersionRecord>(`/models/${id}/export-onnx`)).data,
  activateModel: async (id: string) =>
    (await apiClient.post<ModelVersionRecord>(`/models/${id}/activate`)).data,
  rollbackModel: async (id: string) =>
    (await apiClient.post<ModelVersionRecord>(`/models/${id}/rollback`)).data,

  // Inspection & Verification
  inspectImage: async (formData: FormData) =>
    (
      await apiClient.post<InspectionResponse>('/inspection/image', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: 60000,
      })
    ).data,
  startInspectionSession: async (payload: { battery_serial: string; station_code?: string }) =>
    (await apiClient.post<{ session_id: string; battery_serial: string; status: string }>('/inspection/start', payload))
      .data,
  stopInspectionSession: async (payload: { session_id: string }) =>
    (await apiClient.post<{ session_id: string; status: string }>('/inspection/stop', payload)).data,
  listInspections: async (params: { search?: string; status?: string; page?: number; page_size?: number }) =>
    (
      await apiClient.get<{ items: VerificationHistoryRecord[]; total: number; page: number; page_size: number }>(
        '/inspections',
        { params }
      )
    ).data,
  listVerificationHistory: async (params: { search?: string; status?: string; page?: number; page_size?: number }) =>
    (
      await apiClient.get<{ items: VerificationHistoryRecord[]; total: number; page: number; page_size: number }>(
        '/inspections',
        { params }
      )
    ).data,

  // SOP
  listSops: async () => (await apiClient.get<SopDefinitionRecord[]>('/sop')).data,
  getSop: async (id: string, batterySerial?: string) =>
    (
      await apiClient.get<SopDefinitionRecord>(`/sop/${id}`, {
        params: batterySerial ? { battery_serial: batterySerial } : undefined,
      })
    ).data,
  verifySopStep: async (payload: {
    sop_id: string;
    step_number: number;
    battery_serial: string;
    inspection_id?: string;
    override_reason?: string;
  }) => (await apiClient.post<{ status: string; audit_hash: string }>('/sop/verify-step', payload)).data,

  // Alerts
  listAlerts: async () => (await apiClient.get<AlertRecord[]>('/alerts')).data,
  acknowledgeAlert: async (id: string) =>
    (await apiClient.post<AlertRecord>(`/alerts/${id}/acknowledge`)).data,

  // Audit
  listAuditLogs: async (params: { serial?: string; operator?: string; page?: number; page_size?: number }) =>
    (await apiClient.get<{ items: AuditLogRecord[]; total: number }>('/audit', { params })).data,
  verifyAuditChain: async () => (await apiClient.post<AuditVerificationReport>('/audit/verify')).data,

  // Users
  listUsers: async () => (await apiClient.get<AuthUser[]>('/users')).data,
  createUser: async (payload: {
    email: string;
    full_name: string;
    operator_code: string;
    role: UserRole;
    password: string;
  }) => (await apiClient.post<AuthUser>('/users', payload)).data,
  updateUserRole: async (id: string, role: UserRole) =>
    (await apiClient.patch<AuthUser>(`/users/${id}`, { role })).data,
  toggleUserActive: async (id: string, is_active: boolean) =>
    (await apiClient.patch<AuthUser>(`/users/${id}`, { is_active })).data,
};
