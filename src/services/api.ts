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
  GroqBatteryAnalysisResult,
  GroqVisionStatusResponse,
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
  let trimmed = (raw || '').trim();
  if (!trimmed) {
    // Same-origin Node.js Express API mounted on the managed Vite/production server
    return '/api';
  }
  // If user configured a bare domain in Render (e.g. battguard-edge-api.onrender.com), default to HTTPS
  if (!/^https?:\/\//i.test(trimmed) && !trimmed.startsWith('/')) {
    if (/^[a-z0-9.-]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(trimmed)) {
      trimmed = `https://${trimmed}`;
    } else {
      trimmed = `/${trimmed}`;
    }
  }
  // Strip trailing slashes and collapse accidental duplicate /api segments
  let clean = trimmed.replace(/\/+$/, '');
  while (/\/api\/api$/i.test(clean)) {
    clean = clean.replace(/\/api$/i, '');
  }
  // Never leave a localhost/127.0.0.1 API URL active when running on a deployed public host
  if (typeof window !== 'undefined') {
    const pageHost = window.location.hostname.toLowerCase();
    const isPageLocal = pageHost === 'localhost' || pageHost === '127.0.0.1' || pageHost === '::1';
    if (!isPageLocal && /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[?::1\]?)(:\d+)?(\/|$)/i.test(clean)) {
      return '/api';
    }
  }
  return /\/api$/i.test(clean) ? clean : `${clean}/api`;
}

let runtimeApiBaseUrl: string = normalizeApiBaseUrl(import.meta.env.VITE_API_BASE_URL as string | undefined);

export function getApiBaseUrl(): string {
  return runtimeApiBaseUrl;
}

export function getBackendOriginUrl(): string {
  if (runtimeApiBaseUrl.startsWith('/')) {
    return typeof window !== 'undefined' ? window.location.origin : '';
  }
  return runtimeApiBaseUrl.replace(/\/api$/, '');
}

export function setApiBaseUrl(url: string): void {
  const trimmed = url.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(trimmed) && !trimmed.startsWith('/')) {
    throw new Error('API URL must begin with http://, https://, or /');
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
  timeout: 45000,
  withCredentials: true,
  headers: {
    'X-Requested-With': 'BattGuardEdgeSPA',
  },
});

// Request interceptor: attach current Bearer token & ensure latest base URL
apiClient.interceptors.request.use((config) => {
  if (!runtimeApiBaseUrl) {
    return Promise.reject(new Error('API base URL is not configured. Check VITE_API_BASE_URL and try again.'));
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

const INTERNAL_ERROR_PATTERN =
  /(\bSELECT\s+.+\s+FROM\b|\bINSERT\s+INTO\b|\bUPDATE\s+\w+\s+SET\b|\bDELETE\s+FROM\b|ECONN|ENOTFOUND|ETIMEDOUT|PostgreSQL|psycopg|\bpg_|stack\s*trace|noen_db|DATABASE_URL|SECRET_KEY|localhost|127\.0\.0\.1|:\d{4}\/|\/app\/|SyntaxError|TypeError|ReferenceError)/i;

function classifyApiError(status: number | undefined, raw: unknown): ApiErrorInfo['category'] {
  const detail = typeof raw === 'string' ? raw.trim() : '';
  if (status === undefined) return 'backend_unavailable';
  if (status === 503 && /database|noen_db|DATABASE_URL|postgresql|neon|disconnected/i.test(detail)) {
    return 'database_unavailable';
  }
  if (/mfa|authenticator|verification code|6-digit/i.test(detail) && (status === 401 || status === 403 || status === 400)) {
    return 'mfa_error';
  }
  if (status === 401) return 'invalid_credentials';
  if (status === 403) return 'unauthorized_admin';
  if (status === 400 || status === 409 || status === 422) return 'validation';
  if (status >= 500) return 'server_error';
  return 'server_error';
}

function sanitizeErrorDetail(status: number | undefined, raw: unknown): string {
  const detail = typeof raw === 'string' ? raw.trim() : '';

  if (status === 429) {
    if (/groq|rate limit|try again in/i.test(detail) && detail.length <= 240 && !INTERNAL_ERROR_PATTERN.test(detail)) {
      return detail;
    }
    return 'Too many requests. Please wait a moment and try again.';
  }
  if (status === 503) {
    if (/database|noen_db|DATABASE_URL|postgresql|neon/i.test(detail)) {
      return 'Database unavailable. Check Neon PostgreSQL connectivity and retry.';
    }
    if (/GROQ_API_KEY|groq|vision model/i.test(detail) && detail.length <= 220 && !INTERNAL_ERROR_PATTERN.test(detail)) {
      return detail;
    }
    if (/inference service disconnected/i.test(detail)) {
      return 'Inference service disconnected. Please verify the AI inference server.';
    }
    if (/model not found/i.test(detail)) {
      return 'Configured AI model file was not found on the server.';
    }
    if (/model not configured|no yolo\/onnx model|no trained/i.test(detail)) {
      return 'MODEL NOT CONFIGURED — No active AI defect detection model is loaded yet.';
    }
    if (/model|scan|yolo|onnx|weights|inference/i.test(detail)) {
      return 'Inspection scanning is currently unavailable. Please try again later.';
    }
    return 'Service temporarily unavailable. Please try again.';
  }
  if (status === 502 || status === 504) {
    if (/groq|GROQ_API_KEY|vision/i.test(detail) && detail.length <= 220 && !INTERNAL_ERROR_PATTERN.test(detail)) {
      return detail;
    }
    return 'Backend gateway timed out or restarted. Please try again.';
  }
  if (status !== undefined && status >= 500) {
    if (detail && !detail.includes('\n') && detail.length <= 220 && !INTERNAL_ERROR_PATTERN.test(detail)) {
      return detail;
    }
    return 'Server error while processing request. Please try again.';
  }
  if (
    !detail ||
    detail.includes('\n') ||
    detail.length > 220 ||
    INTERNAL_ERROR_PATTERN.test(detail) ||
    /^Request failed with status code/i.test(detail)
  ) {
    if (status === 401) return 'Invalid credentials or session expired. Please sign in again.';
    if (status === 403) return 'You do not have permission to perform this action.';
    if (status === 404) return 'Requested record was not found.';
    return 'Unable to complete request. Please try again.';
  }
  return detail;
}

export function parseApiError(error: unknown): ApiErrorInfo {
  if (axios.isAxiosError(error)) {
    const ax = error as AxiosError<{ detail?: string; message?: string }>;
    const endpoint = ax.config?.url || '';
    const method = (ax.config?.method || 'GET').toUpperCase();
    const safeEndpointPath = endpoint.startsWith('/') ? `/api${endpoint}` : endpoint;
    const target = `${method} ${safeEndpointPath}`;
    if (!ax.response) {
      const isTimeout = ax.code === 'ECONNABORTED' || /timeout/i.test(ax.message || '');
      return {
        status: null,
        isNetworkError: true,
        category: 'backend_unavailable',
        message: isTimeout
          ? 'Backend request timed out. The server may be starting up — click Retry to try again.'
          : 'Cannot reach the backend API. Check server health, VITE_API_BASE_URL, and CORS settings, then click Retry.',
        diagnostic: `${isTimeout ? 'TIMEOUT' : ax.code || 'NETWORK_ERROR'} · ${target}`,
      };
    }
    const rawDetail = ax.response.data?.detail ?? ax.response.data?.message ?? ax.message;
    return {
      status: ax.response.status,
      isNetworkError: false,
      category: classifyApiError(ax.response.status, rawDetail),
      message: sanitizeErrorDetail(ax.response.status, rawDetail),
      diagnostic: `HTTP ${ax.response.status} · ${target}`,
    };
  }
  const msg = error instanceof Error ? error.message : '';
  return {
    status: null,
    isNetworkError: false,
    category: 'server_error',
    message:
      !msg || INTERNAL_ERROR_PATTERN.test(msg)
        ? 'Something went wrong. Please try again.'
        : msg,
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
        database_connected?: boolean;
        bootstrap_required: boolean;
        first_run_claim_available?: boolean;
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
  bootstrapAdminSetupMfa: async (email: string) =>
    (
      await apiClient.post<{ secret: string; otpauth_uri: string; enrollment_token: string }>(
        '/auth/bootstrap/setup-mfa',
        { email }
      )
    ).data,
  bootstrapAdmin: async (payload: {
    email: string;
    full_name: string;
    operator_code?: string;
    password: string;
    enrollment_token?: string;
    mfa_code?: string;
  }) => (await apiClient.post<{ access_token: string; user: AuthUser }>('/auth/bootstrap', payload)).data,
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

  // Groq Vision Battery Inspection & PDF Reports
  groqAiStatus: async (probe = true) =>
    (await apiClient.get<GroqVisionStatusResponse>('/ai/vision-status', { params: { probe: String(probe) } })).data,
  groqAiModels: async () =>
    (
      await apiClient.get<{ ok: boolean; models: string[]; selected_model: string | null; detail: string }>('/ai/models')
    ).data,
  analyzeBatteryWithGroq: async (formData: FormData) =>
    (
      await apiClient.post<GroqBatteryAnalysisResult>('/ai/analyze-battery', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: 65000,
      })
    ).data,
  downloadGroqReportPdf: async (params: {
    analysis: GroqBatteryAnalysisResult;
    imageBlob?: Blob | null;
    imageFilename?: string | null;
  }) => {
    const fd = new FormData();
    fd.append('analysis', JSON.stringify(params.analysis));
    if (params.imageBlob) {
      fd.append('file', params.imageBlob, params.imageFilename || 'battery-image.png');
    }
    return (
      await apiClient.post<Blob>('/ai/report-pdf', fd, {
        headers: { 'Content-Type': 'multipart/form-data' },
        responseType: 'blob',
        timeout: 30000,
      })
    ).data;
  },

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
  userInspections: async (params?: { search?: string; status?: string; page?: number; page_size?: number }) =>
    (
      await apiClient.get<{ items: UserInspectionItem[]; total: number; page: number; page_size: number }>(
        '/user/inspections',
        { params }
      )
    ).data,
  userInspection: async (id: string) => (await apiClient.get<UserInspectionItem>(`/user/inspections/${id}`)).data,
  userPhotos: async () => (await apiClient.get<UserPhotoRecord[]>('/user/photos')).data,
  uploadUserPhoto: async (formData: FormData) =>
    (
      await apiClient.post<UserPhotoRecord>('/user/photos', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: 60000,
      })
    ).data,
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
  adminInspections: async (params?: { search?: string; status?: string; page?: number; page_size?: number }) =>
    (
      await apiClient.get<{ items: UserInspectionItem[]; total: number; page: number; page_size: number }>(
        '/admin/inspections',
        { params }
      )
    ).data,
  adminInspection: async (id: string) =>
    (await apiClient.get<UserInspectionItem>(`/admin/inspections/${id}`)).data,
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
