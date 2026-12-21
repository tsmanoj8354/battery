export type UserRole =
  | 'Administrator'
  | 'AI Engineer'
  | 'Quality Inspector'
  | 'Technician'
  | 'Auditor'
  | 'User';

export interface AuthUser {
  id: string;
  email: string;
  full_name: string;
  operator_code: string;
  organization?: string | null;
  employee_id?: string | null;
  role: UserRole;
  permissions: string[];
  is_active: boolean;
  mfa_enabled?: boolean;
  last_login_at?: string | null;
  created_at: string;
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  service: string;
  version: string;
  environment?: string;
  timestamp: string;
}

export interface DatabaseConfigStatus {
  configured: boolean;
  source_env?: 'noen_db' | 'DATABASE_URL' | 'unset';
  secret_presence?: {
    noen_db: 'PRESENT' | 'MISSING';
    DATABASE_URL: 'PRESENT' | 'MISSING';
    effective_config: 'PRESENT' | 'MISSING';
  };
  scheme: string;
  is_neon: boolean;
  ssl_enforced: boolean;
  points_to_localhost: boolean;
}

export interface DatabaseHealthResponse {
  connected: boolean;
  status: 'connected' | 'disconnected';
  migration_status: string;
  core_tables: Record<string, boolean>;
  missing_tables: string[];
  total_tables: number;
  error: string | null;
  database_config: DatabaseConfigStatus;
}

export interface ReadinessResponse {
  ready: boolean;
  database: 'connected' | 'disconnected';
  migration_status?: string;
  core_tables?: Record<string, boolean>;
  missing_tables?: string[];
  total_tables?: number;
  database_config?: DatabaseConfigStatus;
  redis: 'connected' | 'disconnected' | 'not_configured';
  celery_worker: 'connected' | 'unknown' | 'disconnected' | 'not_configured';
  yolo_model_loaded: boolean;
  ai_model_status?: 'ready' | 'not_configured' | 'error';
  ai_model_label?: string;
  active_model_version: string | null;
  groq_vision_configured?: boolean;
  groq_vision_accessible?: boolean;
  groq_vision_model?: string | null;
  onnx_runtime_available: boolean;
  ultralytics_available?: boolean;
  cuda_available: boolean;
  storage_writable: boolean;
  cors_origins_configured?: number;
  details: string[];
}

export interface SystemStatusResponse {
  timestamp: string;
  api_label: string;
  database_label: string;
  ai_model_label: string;
  ai_model_status?: 'ready' | 'not_configured' | 'error';
  ai_model_detail?: string;
  ai_worker_label: string;
  guest_storage_label: string;
  database_connected: boolean;
  migration_status?: string;
  core_tables?: Record<string, boolean>;
  missing_tables?: string[];
  total_tables?: number;
  database_config?: DatabaseConfigStatus;
  ai_model_ready: boolean;
  active_model_version: string | null;
  groq_vision_configured?: boolean;
  groq_vision_accessible?: boolean;
  groq_vision_model?: string | null;
  onnx_runtime_available?: boolean;
  ultralytics_available?: boolean;
  ai_worker_online: boolean;
  workers_online_count: number;
  workers_total_count: number;
  guest_storage_ready: boolean;
  guest_temp_retention_minutes: number;
  guest_expired_cleaned: number;
  guest_sessions_cleaned?: number;
  guest_active_temp_files?: number;
  worker_token_configured: boolean;
  cors_origins_configured?: number;
  redis_status?: 'configured' | 'not_configured';
  details: string[];
}

export interface WorkersStatusResponse {
  status_label: string;
  online_count: number;
  total_count: number;
  workers: WorkerDeviceRecord[];
  database_error?: boolean;
}

export interface StationInfo {
  id: string;
  code: string;
  name: string;
  line: string;
  is_active: boolean;
}

export interface DashboardSummary {
  total_assemblies: number;
  successful_assemblies: number;
  failed_assemblies: number;
  hold_assemblies: number;
  components_detected: number;
  active_model_version: string | null;
  model_available: boolean;
  average_inspection_ms: number | null;
  open_alerts: number;
  audit_record_count: number;
}

export interface DashboardAnalytics {
  daily_verifications: { date: string; passed: number; failed: number; hold: number }[];
  component_error_distribution: { error_type: string; count: number }[];
  hourly_activity: { hour: string; count: number; passed: number; failed: number }[];
  detection_performance: { date: string; avg_confidence: number; avg_inference_ms: number }[];
}

export interface DatasetRecord {
  id: string;
  name: string;
  version: string;
  description: string | null;
  image_count: number;
  annotated_count: number;
  invalid_count: number;
  duplicate_count: number;
  train_split_pct: number;
  val_split_pct: number;
  test_split_pct: number;
  storage_path: string;
  status: 'ready' | 'validating' | 'invalid' | 'uploading';
  classes: string[];
  validation_issues: string[];
  created_at: string;
}

export interface DatasetImageRecord {
  id: string;
  dataset_id: string;
  filename: string;
  split: 'train' | 'val' | 'test';
  sha256: string;
  annotation_count: number;
  is_valid: boolean;
  validation_errors: string[];
  preview_url: string;
  raw_annotation: string | null;
}

export interface TrainingJobRecord {
  id: string;
  dataset_id: string;
  dataset_version: string;
  architecture: string;
  model_size: string;
  epochs: number;
  current_epoch: number;
  batch_size: number;
  image_size: number;
  learning_rate: number;
  device: string;
  status: 'queued' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
  train_loss: number | null;
  val_loss: number | null;
  precision: number | null;
  recall: number | null;
  f1_score: number | null;
  map50: number | null;
  map50_95: number | null;
  duration_sec: number;
  error_message: string | null;
  artifact_path: string | null;
  created_at: string;
  updated_at: string;
}

export interface TrainingMetricPoint {
  epoch: number;
  train_loss: number | null;
  val_loss: number | null;
  precision: number | null;
  recall: number | null;
  f1_score: number | null;
  map50: number | null;
  map50_95: number | null;
  recorded_at: string;
}

export interface ModelVersionRecord {
  id: string;
  model_name: string;
  version: string;
  architecture: string;
  dataset_version: string;
  artifact_path: string;
  onnx_path: string | null;
  onnx_validated: boolean;
  deployment_status: 'active' | 'validated' | 'staged' | 'archived' | 'failed';
  precision: number | null;
  recall: number | null;
  f1_score: number | null;
  map50: number | null;
  map50_95: number | null;
  file_size_bytes: number | null;
  avg_inference_ms: number | null;
  confusion_matrix: number[][] | null;
  per_class_metrics: { class_name: string; precision: number; recall: number; ap50: number }[] | null;
  training_config: Record<string, unknown> | null;
  created_at: string;
}

export interface DetectionResult {
  id?: string;
  class_id: number;
  class_name: string;
  confidence: number;
  bbox_xyxy: [number, number, number, number]; // normalized 0..1 [x1, y1, x2, y2]
  is_localized?: boolean;
  location?: string | null;
  explanation?: string | null;
  severity?: GroqDefectSeverity | null;
  expected_position: string | null;
  detected_position: string | null;
  orientation_deg: number | null;
  expected_angle_deg: number | null;
  angle_error_deg: number | null;
  verification_status:
    | 'VERIFIED'
    | 'INCORRECT_ORIENTATION'
    | 'MISSING_COMPONENT'
    | 'LOW_CONFIDENCE'
    | 'OUT_OF_ZONE'
    | 'DEFECT_HIGH'
    | 'DEFECT_MEDIUM'
    | 'NEEDS_REVIEW';
}

export interface InspectionResponse {
  id: string;
  battery_serial: string;
  station_id: string | null;
  model_version: string;
  sop_step_number: number | null;
  inference_ms: number;
  aruco_markers_detected: number;
  homography_calibrated: boolean;
  overall_status: 'PASS' | 'FAIL' | 'HOLD';
  polarity_status?: string | null;
  orientation_summary?: string | null;
  image_quality?: GroqImageQuality | null;
  recommendations?: string[];
  detected_components?: string[];
  human_review_required?: boolean;
  human_review_reason?: string | null;
  detections: DetectionResult[];
  audit_hash: string | null;
  created_at: string;
}

export interface SopStepRecord {
  id: string;
  step_number: number;
  title: string;
  description: string;
  expected_component: string;
  expected_angle_deg: number;
  angle_tolerance_deg: number;
  min_confidence: number;
  corrective_action: string;
  status?: 'pending' | 'active' | 'verified' | 'failed' | 'hold' | 'overridden';
  last_result?: string | null;
  verified_at?: string | null;
}

export interface SopDefinitionRecord {
  id: string;
  code: string;
  version: string;
  title: string;
  is_active: boolean;
  steps: SopStepRecord[];
  created_at: string;
}

export interface AlertRecord {
  id: string;
  severity: 'critical' | 'warning' | 'info';
  alert_type: string;
  title: string;
  message: string;
  recommended_action: string;
  battery_serial: string | null;
  station_id: string | null;
  acknowledged: boolean;
  acknowledged_by: string | null;
  created_at: string;
}

export interface VerificationHistoryRecord {
  id: string;
  battery_serial: string;
  operator_id: string;
  station_code: string;
  sop_version: string;
  step_number: number;
  model_version: string;
  overall_status: 'PASS' | 'FAIL' | 'HOLD';
  detections_count: number;
  avg_confidence: number | null;
  inference_ms: number | null;
  exception_reason: string | null;
  created_at: string;
}

export interface AuditLogRecord {
  id: string;
  sequence_number: number;
  battery_serial: string;
  operator_id: string;
  station_id: string;
  sop_version: string;
  assembly_step: string;
  detection_result: string;
  confidence_score: number | null;
  model_version: string;
  keyframe_hash: string;
  previous_hash: string;
  current_hash: string;
  external_anchor_ref: string | null;
  created_at: string;
}

export interface AuditVerificationReport {
  is_valid: boolean;
  checked_records: number;
  broken_at_sequence: number | null;
  message: string;
  verified_at: string;
  storage_note: string;
}

export type ApiErrorCategory =
  | 'backend_unavailable'
  | 'database_unavailable'
  | 'invalid_credentials'
  | 'unauthorized_admin'
  | 'mfa_error'
  | 'validation'
  | 'server_error';

export interface ApiErrorInfo {
  status: number | null;
  message: string;
  isNetworkError: boolean;
  category?: ApiErrorCategory;
  diagnostic?: string;
}

export interface GuestScanResponse {
  guest_mode: true;
  saved_to_account: false;
  guest_session_token: string;
  guest_claim_token: string;
  temp_expires_at: string;
  retention_minutes?: number;
  battery_serial: string | null;
  model_version: string;
  inference_ms: number;
  aruco_markers_detected: number;
  homography_calibrated: boolean;
  polarity_status: string;
  orientation_summary: string;
  overall_status: 'PASS' | 'FAIL' | 'HOLD';
  detections: DetectionResult[];
}

export interface UserScanResponse extends InspectionResponse {
  photo_id: string;
  report_id: string;
  report_number: string;
  polarity_status: string;
  orientation_summary: string;
  saved_to_account: true;
}

export interface UserDashboardData {
  total_scans: number;
  successful_inspections: number;
  failed_inspections: number;
  hold_inspections?: number;
  photos_count: number;
  reports_count: number;
  trends: { date: string; passed: number; failed: number; hold: number }[];
  recent_scans: {
    id: string;
    battery_serial: string | null;
    photo_id?: string | null;
    overall_status: 'PASS' | 'FAIL' | 'HOLD';
    model_version: string | null;
    inference_ms: number;
    detections_count?: number;
    defect_count?: number;
    avg_confidence?: number | null;
    source_mode?: string | null;
    created_at: string;
  }[];
}

export interface UserInspectionItem {
  id: string;
  battery_serial: string | null;
  photo_id: string | null;
  report_id?: string | null;
  model_version: string | null;
  overall_status: 'PASS' | 'FAIL' | 'HOLD';
  polarity_status: string | null;
  orientation_summary: string | null;
  inference_ms: number;
  detections_count?: number;
  defect_count?: number;
  avg_confidence?: number | null;
  source_mode?: string | null;
  detections?: DetectionResult[];
  created_at: string;
}

export interface UserPhotoRecord {
  id: string;
  inspection_id: string | null;
  battery_serial: string | null;
  original_filename: string;
  content_type: string;
  file_size_bytes: number;
  sha256: string;
  created_at: string;
}

export interface BatteryHealthEntry {
  id: string;
  battery_serial: string;
  voltage_v: number | null;
  temperature_c: number | null;
  capacity_mah: number | null;
  soc_pct: number | null;
  soh_pct: number | null;
  measurement_source: string;
  notes: string | null;
  measured_at: string;
}

export interface ReportRecord {
  id: string;
  inspection_id: string;
  battery_serial?: string | null;
  photo_id?: string | null;
  report_number: string;
  title: string;
  overall_status: 'PASS' | 'FAIL' | 'HOLD';
  file_size_bytes: number;
  sha256: string;
  created_at: string;
}

export interface AdminDashboardData {
  total_users: number;
  active_users: number;
  guest_sessions: number;
  total_inspections: number;
  passed_inspections?: number;
  failed_inspections?: number;
  total_datasets: number;
  training_jobs: number;
  models_count: number;
  open_alerts: number;
  audit_logs: number;
  active_model_version: string | null;
  model_loaded: boolean;
}

export interface AdminGuestActivity {
  id: string;
  scans_count: number;
  temp_files_cleaned: boolean;
  last_scan_at: string | null;
  expires_at: string;
  created_at: string;
}

export interface AdminRoleSummary {
  id: string;
  name: string;
  description: string | null;
  permissions: string[];
  total_system_permissions: number;
}

export interface WorkerDeviceRecord {
  id: string;
  device_code: string;
  name: string;
  device_type: string;
  status: string;
  capabilities: Record<string, unknown>;
  last_heartbeat_at: string | null;
}

export type GroqInspectionStatus = 'POTENTIALLY_OK' | 'DEFECT_SUSPECTED' | 'NEEDS_REVIEW';
export type GroqComponentStatus = 'OK' | 'DEFECT' | 'NEEDS_REVIEW';
export type GroqDefectSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'UNKNOWN';
export type GroqImageQuality = 'GOOD' | 'POOR';

export interface GroqBoundingBox {
  x: number; // normalized 0..1 left
  y: number; // normalized 0..1 top
  width: number; // normalized 0..1 width
  height: number; // normalized 0..1 height
}

export interface GroqLocalizedComponent {
  name: string;
  confidence: number | null; // 0..1 or null if not honestly justified
  status: GroqComponentStatus;
  defect_description: string | null;
  bounding_box: GroqBoundingBox | null;
}

export interface GroqDetectedDefect {
  name: string;
  location: string;
  explanation: string;
  severity: GroqDefectSeverity;
  bbox_xyxy?: [number, number, number, number] | null;
  bounding_box?: GroqBoundingBox | null;
}

export interface GroqBatteryAnalysisResult {
  analysis_id: string;
  provider: 'groq';
  model: string;
  verified_models: string[];
  analyzed_at: string;
  battery_serial: string | null;
  inspection_status: GroqInspectionStatus;
  overall_status?: GroqComponentStatus;
  needs_review?: boolean;
  components?: GroqLocalizedComponent[];
  defects?: GroqDetectedDefect[];
  localization_note?: string;
  inspection_summary: string;
  detected_components: string[];
  detected_defects: GroqDetectedDefect[];
  recommendations: string[];
  confidence: number | null;
  image_quality: GroqImageQuality;
  human_review_required: boolean;
  human_review_reason: string;
  inference_ms?: number;
  saved_to_account?: boolean;
  inspection_id?: string;
  report_id?: string;
  photo_id?: string;
  report_pdf_url?: string;
}

export interface GroqVisionStatusResponse {
  configured: boolean;
  provider: 'groq';
  api_endpoint: string;
  models_endpoint: string;
  accessible: boolean;
  selected_model: string | null;
  available_vision_models: string[];
  detail: string;
}

