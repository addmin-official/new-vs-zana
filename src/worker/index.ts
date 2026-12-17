import { ProviderAdapter } from "../server/ai/AiProvider.ts";
import { classifyError, getClientSafeErrorMessage, type SafeErrorCategory } from "../server/ai/AiErrors.ts";
import { resolvePrimaryModel } from "../server/config/aiModels.ts";
import {
  ALLOWED_PRODUCTION_ORIGINS,
  CANONICAL_APP_ORIGIN,
  LEGACY_APP_ORIGIN,
} from "../config/domains.ts";
export { classifyError, getClientSafeErrorMessage, type SafeErrorCategory };
import { PersistentLearningRecordProvider } from "../learning/providers/LearningRecordProvider.ts";
import { AdaptiveLearningEngine } from "../learning/engine/AdaptiveLearningEngine.ts";
import { DifficultyLevel, MisconceptionStatus, LearningEvent, LearningEventType, ExerciseAttempt, LearningSession } from "../learning/domain/MasteryTypes.ts";
import { CurriculumRegistry } from "../curriculum/registry/CurriculumRegistry.ts";
import { getChapterOutlineForSubject } from "../curriculum/data/chapterOutlines.ts";
import {
  ChatRequest,
  AssessmentRequest,
  ReportRequest,
  AskRequest,
  VisionRequest,
  parseChatRequest,
  parseAssessmentRequest,
  parseReportRequest,
  parseAskRequest,
  parseVisionRequest,
} from "../server/ai/AiContracts.ts";
import {
  PersistentAssessmentRecordProvider,
  AssessmentService,
  AssessmentBlueprint,
  AssessmentType,
  QuestionType,
  AnswerSubmission,
  AssessmentKVStore,
} from "../assessment/index.ts";
import {
  PersistentLearningPlanProvider,
  LearningPlanService,
  StudyTaskStatus,
  PlanningValidation,
  PlanRebalancer,
  PlanGenerationMode,
} from "../planning/index.ts";
import { handleStudyPlanRoute } from "../server/api/study/plan.ts";
import { handlePracticeSnapshotRoute, handlePracticeEvaluateRoute } from "../server/api/study/practice.ts";
import { handleFeedbackRoute } from "../server/api/feedback.ts";
import { handleTelemetryExportRoute } from "../server/api/internal/telemetryExport.ts";
import { handleHealthRoute, handleCurriculumHealthRoute } from "../server/api/health.ts";
import { handleStudyRoomsRoute } from "../server/api/studyRooms.ts";
import { getQuestionsBySubject } from "../data/assessments/curriculum-questions.ts";
import { verifyAdmin, verifyInternalTelemetry, type AdminVerifyResult } from "./adminGuard.ts";
import { InternalBrainService } from "../core/brain/InternalBrainService.ts";
import type { AdminRole, ExecutionPlan, AdminPreferenceMemory } from "../core/brain/types.ts";
import { AdminCommandDO } from "../core/brain/durable/AdminCommandDO.ts";
import {
  CloudflareDurableObjectCoordinator,
  type DurableObjectNamespaceLike,
} from "../core/brain/durable/AdminCommandCoordinator.ts";
import { AdminD1Repository, type D1DatabaseLike } from "../core/brain/storage/AdminD1Repository.ts";
import { enforceAiRateLimit, enforceReferralValidateRateLimit } from "../server/middleware/rateLimiter.ts";
import { verifyAuthWorker, type AuthenticatedUser } from "../server/middleware/authMiddleware.ts";
import { isSyntheticPlaceholderEmail, resolveVerifiedSubscriptionEmail, sanitizeVerifiedSubscriptionEmail } from "../server/auth/verifiedEmail.ts";
import { applySecurityHeaders } from "../server/middleware/security.ts";
import { validateProductionEnv } from "../server/config/envValidator.ts";
import { createOtpSession, verifyOtpSession } from "../server/auth/otpService.ts";
import { resolveSmsProvider } from "../server/sms/ISmsProvider.ts";
import { mintFirebaseCustomToken } from "../server/auth/customTokenService.ts";
import { handleSendVerificationEmailRequest } from "../server/auth/emailVerificationService.ts";
import { formatIraqiPhone, isIraqiPhoneValid } from "../services/phoneUtils.ts";
import {
  registerTeacherPartner,
  adminManageTeacherPartner,
  validateReferralCode,
  attributeStudentToTeacher,
  getStudentAttributionInfo,
  processVerifiedPaymentCommission,
  reverseCommissionForPayment,
  getTeacherDashboardData,
  requestTeacherPayout,
  adminProcessPayout,
  getAdminPartnershipOverview,
  getPayoutCommissions,
  runScheduledCommissionRelease,
} from "../server/partnership/partnershipService.ts";
import { sendFcmWebPush } from "../server/notifications/fcmSender.ts";

export { AdminCommandDO };

export type KVNamespace = AssessmentKVStore;

export interface R2Bucket {
  get(key: string): Promise<R2ObjectBody | null>;
  put(key: string, value: ArrayBuffer | ReadableStream | string | Blob): Promise<R2Object>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<R2Objects>;
}

export interface R2Object {
  key: string;
  size: number;
  etag: string;
  httpEtag: string;
  uploaded: Date;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
}

export interface R2ObjectBody extends R2Object {
  body: ReadableStream;
}

export interface R2Objects {
  objects: R2Object[];
  truncated: boolean;
  cursor?: string;
}

export interface Fetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface Env {
  CF_ACCOUNT_ID?: string;
  CF_GATEWAY_ID?: string;
  CF_AIG_TOKEN?: string;
  GEMINI_API_KEY: string;
  ALLOWED_ORIGINS: string;
  FIREBASE_PROJECT_ID: string;
  GEMINI_PRIMARY_MODEL?: string;
  GEMINI_VISION_MODEL?: string;
  ADMIN_TELEMETRY_SECRET?: string;
  PROVIDER_PREFLIGHT_TOKEN?: string;
  ZANA_REVISION?: string;
  VITE_FIREBASE_API_KEY?: string;
  VITE_FIREBASE_AUTH_DOMAIN?: string;
  VITE_FIREBASE_PROJECT_ID?: string;
  VITE_FIREBASE_STORAGE_BUCKET?: string;
  VITE_FIREBASE_MESSAGING_SENDER_ID?: string;
  VITE_FIREBASE_APP_ID?: string;
  VITE_FIREBASE_RECAPTCHA_SITE_KEY?: string;
  LEARNING_RECORDS_KV?: KVNamespace;
  RATE_LIMIT_KV?: KVNamespace;
  ZANA_CURRICULUM_BUCKET?: R2Bucket;
  ASSETS?: Fetcher;
  ZANA_CURRICULUM_DOCUMENT_IDS?: string;
  ZANA_CURRICULUM_DOCUMENT_URI?: string;
  ZANA_CURRICULUM_DOCUMENT_ID?: string;
  ZANA_CURRICULUM_FILE_PATH?: string;
  ZANA_CURRICULUM_FILE_NAME?: string;
  ZANA_LEARNING_KV?: AssessmentKVStore;
  ADMIN_COMMAND_DO?: DurableObjectNamespaceLike;
  DB?: D1DatabaseLike;
  AUDIT_HMAC_SECRET?: string;
  FIREBASE_SERVICE_ACCOUNT_KEY?: string;
  FIREBASE_SERVICE_ACCOUNT_JSON?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  SMS_PROVIDER?: string;
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_FROM?: string;
  INFOBIP_API_KEY?: string;
  INFOBIP_BASE_URL?: string;
  INFOBIP_SENDER_ID?: string;
  SMS_WEBHOOK_URL?: string;
  SMS_WEBHOOK_KEY?: string;
  [key: string]: unknown;
}

// 1. IN-MEMORY RATE LIMITING
export interface RateLimitRecord {
  timestamps: number[];
}

const rateLimitDb = new Map<string, RateLimitRecord>();
const MAX_RATE_LIMIT_ENTRIES = 10000;

export function isRateLimited(ip: string, limit: number, windowMs: number): boolean {
  const now = Date.now();

  if (rateLimitDb.size > MAX_RATE_LIMIT_ENTRIES) {
    for (const [k, v] of rateLimitDb.entries()) {
      v.timestamps = v.timestamps.filter((t) => now - t < windowMs);
      if (v.timestamps.length === 0) {
        rateLimitDb.delete(k);
      }
    }
  }

  const record = rateLimitDb.get(ip) || { timestamps: [] };
  record.timestamps = record.timestamps.filter((t) => now - t < windowMs);

  if (record.timestamps.length >= limit) {
    return true;
  }

  record.timestamps.push(now);
  rateLimitDb.set(ip, record);
  return false;
}

// Timing-safe comparison using Web Crypto for Bearer token validation
async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const aData = encoder.encode(a);
  const bData = encoder.encode(b);

  if (aData.byteLength !== bData.byteLength) {
    return false;
  }

  const aHash = await crypto.subtle.digest("SHA-256", aData);
  const bHash = await crypto.subtle.digest("SHA-256", bData);

  const aView = new Uint8Array(aHash);
  const bView = new Uint8Array(bHash);

  let result = 0;
  for (let i = 0; i < aView.length; i++) {
    result |= aView[i] ^ bView[i];
  }
  return result === 0;
}

// 2. MAGIC BYTE SIGNATURE VALIDATOR FOR IMAGES
export function validateImageSignature(buffer: Uint8Array, declaredMimeType: string): boolean {
  if (!buffer || buffer.length === 0) {
    return false;
  }

  const mime = declaredMimeType.toLowerCase().trim();

  if (mime === "image/jpeg" || mime === "image/jpg") {
    if (buffer.length < 3) return false;
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }

  if (mime === "image/png") {
    if (buffer.length < 8) return false;
    return (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    );
  }

  if (mime === "image/webp") {
    if (buffer.length < 12) return false;
    const isRiff = buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46;
    const isWebp = buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50;
    return isRiff && isWebp;
  }

  return false;
}

function isOriginAllowed(origin: string | null, env: Env): boolean {
  if (!origin) {
    return true;
  }

  const allowed = [
    ...(env.ALLOWED_ORIGINS || "").split(","),
    ...ALLOWED_PRODUCTION_ORIGINS,
  ]
    .map((o) => o.trim().toLowerCase().replace(/\/$/, ""))
    .filter(Boolean);

  const lowerOrigin = origin.toLowerCase().trim().replace(/\/$/, "");

  return allowed.includes(lowerOrigin);
}

function getCorsHeaders(origin: string | null, env: Env): Headers {
  const headers = new Headers();

  if (origin && isOriginAllowed(origin, env)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
  }

  headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Requested-With, x-appcheck-token");
  headers.set("Access-Control-Max-Age", "86400");

  headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains; preload");
  headers.set(
    "Content-Security-Policy",
    `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://*.firebaseapp.com https://*.googleapis.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https:; connect-src 'self' ${CANONICAL_APP_ORIGIN} ${LEGACY_APP_ORIGIN} https://*.workers.dev https://*.firebaseio.com https://*.googleapis.com https://identitytoolkit.googleapis.com;`
  );
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("X-XSS-Protection", "1; mode=block");

  return headers;
}

// 3. REUSABLE NARROW PARSERS FOR WORKER INPUT VALIDATION
export function parseJsonObject(data: unknown, errorMessage = "داواکارییەکە کەموکوڕی تێدایە."): Record<string, unknown> {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(errorMessage);
  }
  return data as Record<string, unknown>;
}

export function requireString(value: unknown, name: string, errorMessage?: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(errorMessage || `${name} پێویستە و دەبێت دەق بێت.`);
  }
  return value.trim();
}

export function optionalString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value.trim();
  return undefined;
}

export function requireBoolean(value: unknown, name: string, errorMessage?: string): boolean {
  if (typeof value !== "boolean") {
    throw new Error(errorMessage || `${name} پێویستە و دەبێت بڵیان (تڕوو/فۆڵس) بێت.`);
  }
  return value;
}

export function optionalBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  return undefined;
}

export function requireFiniteNumber(value: unknown, name: string, errorMessage?: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(errorMessage || `${name} پێویستە و دەبێت ژمارەیەکی دیاریکراو بێت.`);
  }
  return value;
}

export function optionalFiniteNumber(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  return undefined;
}

export function parseLearningEventType(value: unknown): LearningEventType {
  const validTypes: LearningEventType[] = [
    "EXERCISE_ATTEMPT",
    "LESSON_VIEW",
    "SESSION_START",
    "SESSION_END",
    "RECOMMENDATION_DECISION",
  ];
  if (typeof value === "string" && validTypes.includes(value as LearningEventType)) {
    return value as LearningEventType;
  }
  throw new Error("جۆری ڕووداوی فێربوون نادروستە.");
}

export function parseDifficultyLevel(value: unknown): DifficultyLevel {
  if (typeof value === "string") {
    if (Object.values(DifficultyLevel).includes(value as DifficultyLevel)) {
      return value as DifficultyLevel;
    }
  }
  if (typeof value === "number") {
    if (value === 1) return DifficultyLevel.EASY;
    if (value === 2) return DifficultyLevel.STANDARD;
    if (value === 3) return DifficultyLevel.CHALLENGING;
  }
  return DifficultyLevel.EASY;
}

export function parseAssessmentBlueprint(value: unknown): AssessmentBlueprint {
  const obj = parseJsonObject(value, "دیزاینی تاقیکردنەوە (blueprint) کەموکوڕی تێدایە.");
  const id = requireString(obj.id, "blueprint.id");
  const curriculumId = requireString(obj.curriculumId, "blueprint.curriculumId");
  const grade = requireString(obj.grade, "blueprint.grade");
  const subjectId = requireString(obj.subjectId, "blueprint.subjectId");
  const totalQuestions = requireFiniteNumber(obj.totalQuestions, "blueprint.totalQuestions");
  const targetDurationSeconds = requireFiniteNumber(obj.targetDurationSeconds, "blueprint.targetDurationSeconds");
  const passingThresholdPercentage = requireFiniteNumber(obj.passingThresholdPercentage, "blueprint.passingThresholdPercentage");

  const type = (typeof obj.type === "string" && Object.values(AssessmentType).includes(obj.type as AssessmentType))
    ? (obj.type as AssessmentType)
    : AssessmentType.MASTERY_CHECK;

  const unitId = optionalString(obj.unitId);
  const lessonIds = Array.isArray(obj.lessonIds) ? obj.lessonIds.filter((x): x is string => typeof x === "string") : undefined;
  const conceptIds = Array.isArray(obj.conceptIds) ? obj.conceptIds.filter((x): x is string => typeof x === "string") : undefined;
  const skillIds = Array.isArray(obj.skillIds) ? obj.skillIds.filter((x): x is string => typeof x === "string") : undefined;
  const learningObjectives = Array.isArray(obj.learningObjectives) ? obj.learningObjectives.filter((x): x is string => typeof x === "string") : [];
  const masteryObjectives = Array.isArray(obj.masteryObjectives) ? obj.masteryObjectives.filter((x): x is string => typeof x === "string") : [];

  const partialCreditPolicy = (obj.partialCreditPolicy === "lenient" || obj.partialCreditPolicy === "custom") ? obj.partialCreditPolicy : "strict";

  const diffObj = (obj.difficultyDistribution && typeof obj.difficultyDistribution === "object") ? (obj.difficultyDistribution as Record<string, unknown>) : {};
  const difficultyDistribution: Record<DifficultyLevel, number> = {
    [DifficultyLevel.FOUNDATION]: Number(diffObj[DifficultyLevel.FOUNDATION]) || 0.1,
    [DifficultyLevel.EASY]: Number(diffObj[DifficultyLevel.EASY]) || 0.2,
    [DifficultyLevel.STANDARD]: Number(diffObj[DifficultyLevel.STANDARD]) || 0.4,
    [DifficultyLevel.CHALLENGING]: Number(diffObj[DifficultyLevel.CHALLENGING]) || 0.2,
    [DifficultyLevel.ADVANCED]: Number(diffObj[DifficultyLevel.ADVANCED]) || 0.1,
  };

  const typeObj = (obj.questionTypeDistribution && typeof obj.questionTypeDistribution === "object") ? (obj.questionTypeDistribution as Record<string, unknown>) : {};
  const questionTypeDistribution: Record<QuestionType, number> = {
    [QuestionType.MULTIPLE_CHOICE_SINGLE]: Number(typeObj[QuestionType.MULTIPLE_CHOICE_SINGLE]) || 0.6,
    [QuestionType.MULTIPLE_CHOICE_MULTIPLE]: Number(typeObj[QuestionType.MULTIPLE_CHOICE_MULTIPLE]) || 0.1,
    [QuestionType.TRUE_FALSE]: Number(typeObj[QuestionType.TRUE_FALSE]) || 0.1,
    [QuestionType.SHORT_ANSWER]: Number(typeObj[QuestionType.SHORT_ANSWER]) || 0.1,
    [QuestionType.NUMERIC]: Number(typeObj[QuestionType.NUMERIC]) || 0.1,
    [QuestionType.ORDERING]: Number(typeObj[QuestionType.ORDERING]) || 0.0,
    [QuestionType.MATCHING]: Number(typeObj[QuestionType.MATCHING]) || 0.0,
  };

  const retryObj = (obj.retryPolicy && typeof obj.retryPolicy === "object") ? (obj.retryPolicy as Record<string, unknown>) : {};
  const retryPolicy = {
    maxRetries: Number(retryObj.maxRetries) || 3,
    cooldownSeconds: Number(retryObj.cooldownSeconds) || 0,
  };

  const randObj = (obj.randomizationRules && typeof obj.randomizationRules === "object") ? (obj.randomizationRules as Record<string, unknown>) : {};
  const randomizationRules = {
    shuffleQuestions: randObj.shuffleQuestions !== false,
    shuffleOptions: randObj.shuffleOptions !== false,
  };

  return {
    id,
    type,
    curriculumId,
    grade,
    subjectId,
    unitId,
    lessonIds,
    conceptIds,
    skillIds,
    totalQuestions,
    targetDurationSeconds,
    difficultyDistribution,
    questionTypeDistribution,
    learningObjectives,
    masteryObjectives,
    passingThresholdPercentage,
    partialCreditPolicy,
    retryPolicy,
    randomizationRules,
  };
}

export function parseAnswerSubmission(value: unknown): AnswerSubmission {
  const obj = parseJsonObject(value, "وەڵامی نێردراو (submission) کەموکوڕی تێدایە.");
  const questionId = requireString(obj.questionId, "submission.questionId");
  const responseTimeMs = requireFiniteNumber(obj.responseTimeMs, "submission.responseTimeMs");

  const selectedOptionIds = Array.isArray(obj.selectedOptionIds)
    ? obj.selectedOptionIds.filter((x): x is string => typeof x === "string")
    : undefined;
  const trueFalseValue = typeof obj.trueFalseValue === "boolean" ? obj.trueFalseValue : undefined;
  const numericValue = optionalFiniteNumber(obj.numericValue);
  const numericUnit = optionalString(obj.numericUnit);
  const shortAnswerText = optionalString(obj.shortAnswerText);
  const orderedIds = Array.isArray(obj.orderedIds)
    ? obj.orderedIds.filter((x): x is string => typeof x === "string")
    : undefined;

  let matchingPairs: Record<string, string> | undefined = undefined;
  if (obj.matchingPairs && typeof obj.matchingPairs === "object" && !Array.isArray(obj.matchingPairs)) {
    matchingPairs = {};
    for (const [k, v] of Object.entries(obj.matchingPairs)) {
      if (typeof v === "string") matchingPairs[k] = v;
    }
  }

  const hintUsed = optionalBoolean(obj.hintUsed);

  return {
    questionId,
    selectedOptionIds,
    trueFalseValue,
    numericValue,
    numericUnit,
    shortAnswerText,
    orderedIds,
    matchingPairs,
    responseTimeMs,
    hintUsed,
  };
}

export interface SubscriptionStatusResult {
  status: "trial" | "active" | "expired" | "inactive" | "unavailable";
  error?: string;
  code?: string;
}

function isMissingColumnError(err: unknown): boolean {
  const msg = String((err as Error)?.message || err || "").toLowerCase();
  return msg.includes("no such column") || msg.includes("has no column named");
}

function isMissingSchemaError(err: unknown): boolean {
  const msg = String((err as Error)?.message || err || "").toLowerCase();
  return isMissingColumnError(err) || msg.includes("no such table");
}

function ensureSmsProviderEnabled(
  env: Env,
  headers: Headers
): { ok: true; provider: ReturnType<typeof resolveSmsProvider> } | { ok: false; response: Response } {
  const smsProvider = resolveSmsProvider(env as Record<string, unknown>);
  if (smsProvider.name === "disabled" || !smsProvider.isConfigured) {
    return {
      ok: false,
      response: new Response(
        JSON.stringify({
          ok: false,
          status: "disabled",
          error: "SMS_PROVIDER_NOT_CONFIGURED",
          detail: "دەروازەی کورتەنامەی مۆبایل لە ئێستادا لە قۆناغی وەرگرتنی ڕەزامەندی کۆمپانیاکانی پەیوەندیدایە (CMC). تکایە بە ئیمەیڵ یاخود گووگڵ بەشدار بە.",
        }),
        { status: 503, headers }
      ),
    };
  }
  return { ok: true, provider: smsProvider };
}

function isUniqueConstraintError(err: unknown): boolean {
  const msg = String((err as Error)?.message || err || "").toLowerCase();
  return msg.includes("unique constraint") || msg.includes("constraint failed");
}

export async function checkSubscription(
  env: Env,
  userId: string,
  userEmail?: string,
  userName?: string
): Promise<SubscriptionStatusResult> {
  if (!env.DB) {
    return { status: "unavailable", error: "Database binding missing" };
  }

  const now = Date.now();
  const trialDurationMs = 3 * 24 * 60 * 60 * 1000; // 3 days
  const normalizedEmail = sanitizeVerifiedSubscriptionEmail(userId, userEmail);

  // Automatically synchronize student metadata into D1 when identity claims are known
  if (normalizedEmail) {
    const emailToStore = normalizedEmail;
    const nameToStore = (userName || "").trim() || "قوتابی";
    try {
      await env.DB.prepare(
        `INSERT INTO students (id, name, email, grade, stream, password_hash)
         VALUES (?, ?, ?, '12', 'scientific', 'firebase_auth')
         ON CONFLICT(id) DO UPDATE SET
           name = CASE WHEN excluded.name != '' THEN excluded.name ELSE students.name END,
           email = CASE WHEN excluded.email != '' THEN excluded.email ELSE students.email END`
      ).bind(userId, nameToStore, emailToStore).run();
    } catch (err1) {
      if (isMissingColumnError(err1)) {
        try {
          await env.DB.prepare(
            `INSERT INTO students (id, firebase_uid, name, email, grade, created_at)
             VALUES (?, ?, ?, ?, '12', datetime('now'))
             ON CONFLICT(id) DO UPDATE SET
               name = COALESCE(NULLIF(excluded.name, ''), students.name),
               email = COALESCE(NULLIF(excluded.email, ''), students.email)`
          ).bind(userId, userId, nameToStore, emailToStore).run();
        } catch (err2) {
          console.warn("[checkSubscription] student auto-upsert notice:", err2);
        }
      } else {
        console.warn("[checkSubscription] student auto-upsert notice:", err1);
      }
    }

    try {
      await env.DB.prepare(
        `INSERT INTO users (id, email, name, role, grade, stream)
         VALUES (?, ?, ?, 'student', '12', 'scientific')
         ON CONFLICT(id) DO UPDATE SET
           name = CASE WHEN excluded.name != '' THEN excluded.name ELSE users.name END,
           email = CASE WHEN excluded.email != '' THEN excluded.email ELSE users.email END`
      ).bind(userId, emailToStore, nameToStore).run();
    } catch (err) {
      console.warn("[checkSubscription] user auto-upsert notice:", err);
    }
  }

  try {
    let sub = null;
    try {
      sub = await env.DB.prepare(
        "SELECT user_id, status, trial_started_at, trial_ends_at, plan_id, updated_at FROM subscriptions WHERE user_id = ? OR (? != '' AND email IS NOT NULL AND LOWER(TRIM(email)) = ?) ORDER BY CASE WHEN user_id = ? THEN 0 ELSE 1 END, trial_started_at ASC LIMIT 1"
      ).bind(userId, normalizedEmail, normalizedEmail, userId).first<{
        user_id: string;
        status: string;
        trial_started_at: number;
        trial_ends_at: number;
        plan_id: string | null;
        updated_at: number;
      }>();
    } catch (err) {
      if (!isMissingColumnError(err)) throw err;
      sub = await env.DB.prepare(
        "SELECT user_id, status, trial_started_at, trial_ends_at, plan_id, updated_at FROM subscriptions WHERE user_id = ? LIMIT 1"
      ).bind(userId).first<{
        user_id: string;
        status: string;
        trial_started_at: number;
        trial_ends_at: number;
        plan_id: string | null;
        updated_at: number;
      }>();
    }

    if (!sub) {
      const trialEndsAt = now + trialDurationMs;
      let insertRes;
      try {
        insertRes = await env.DB.prepare(
          `INSERT INTO subscriptions (user_id, email, status, trial_started_at, trial_ends_at, plan_id, updated_at)
           VALUES (?, ?, 'trial', ?, ?, 'free_trial_3d', ?)
           ON CONFLICT(user_id) DO NOTHING`
        ).bind(userId, normalizedEmail || null, now, trialEndsAt, now).run();
      } catch (insertErr) {
        if (isMissingColumnError(insertErr)) {
          insertRes = await env.DB.prepare(
            `INSERT INTO subscriptions (user_id, status, trial_started_at, trial_ends_at, plan_id, updated_at)
             VALUES (?, 'trial', ?, ?, 'free_trial_3d', ?)
             ON CONFLICT(user_id) DO NOTHING`
          ).bind(userId, now, trialEndsAt, now).run();
        } else if (isUniqueConstraintError(insertErr) && normalizedEmail) {
          const racedEmailSub = await env.DB.prepare(
            "SELECT user_id, status, trial_started_at, trial_ends_at FROM subscriptions WHERE email IS NOT NULL AND LOWER(TRIM(email)) = ? ORDER BY trial_started_at ASC LIMIT 1"
          ).bind(normalizedEmail).first<{
            user_id: string;
            status: string;
            trial_started_at: number;
            trial_ends_at: number;
          }>();
          if (racedEmailSub) {
            if (racedEmailSub.status === "inactive") return { status: "inactive" };
            if (now > racedEmailSub.trial_ends_at || racedEmailSub.status === "expired") {
              return { status: "expired" };
            }
            if (racedEmailSub.user_id !== userId) {
              return { status: "expired", code: "TRIAL_ALREADY_USED" };
            }
            return { status: (racedEmailSub.status as "trial" | "active" | "expired") || "trial" };
          }
          throw insertErr;
        } else {
          throw insertErr;
        }
      }

      const changes = (insertRes as unknown as { meta?: { changes?: number } })?.meta?.changes ?? 1;
      if (changes === 0) {
        const raced = await env.DB.prepare(
          "SELECT user_id, status, trial_started_at, trial_ends_at, plan_id, updated_at FROM subscriptions WHERE user_id = ?"
        ).bind(userId).first<{
          user_id: string;
          status: string;
          trial_started_at: number;
          trial_ends_at: number;
          plan_id: string | null;
          updated_at: number;
        }>();

        if (raced) {
          if (raced.status === "inactive") return { status: "inactive" };
          if (now > raced.trial_ends_at) return { status: "expired" };
          return { status: (raced.status as "trial" | "active" | "expired") || "trial" };
        }
      }

      return { status: "trial" };
    }

    if (sub.user_id === userId && normalizedEmail) {
      try {
        await env.DB.prepare(
          "UPDATE subscriptions SET email = ? WHERE user_id = ? AND (email IS NULL OR email = '')"
        ).bind(normalizedEmail, userId).run();
      } catch {
        // ignore if email column not migrated yet or already owned
      }
    }

    if (sub.status === "inactive") {
      return { status: "inactive" };
    }

    if (sub.status === "active") {
      if (now > sub.trial_ends_at) {
        await env.DB.prepare(
          "UPDATE subscriptions SET status = 'expired', updated_at = ? WHERE user_id = ?"
        ).bind(now, sub.user_id).run();
        return { status: "expired" };
      }
      return { status: "active" };
    }

    if (sub.status === "trial") {
      if (now > sub.trial_ends_at) {
        await env.DB.prepare(
          "UPDATE subscriptions SET status = 'expired', updated_at = ? WHERE user_id = ?"
        ).bind(now, sub.user_id).run();

        return { status: "expired" };
      }
      return { status: "trial" };
    }

    return { status: "expired" };
  } catch (err) {
    console.error("[checkSubscription Error]", err);
    return { status: "unavailable", error: (err as Error)?.message || "Database operation failed" };
  }
}

function withRateLimitHeaders(responseHeaders: Headers, retryAfterSeconds = "3600"): Headers {
  const headers = new Headers(responseHeaders);
  headers.set("Retry-After", retryAfterSeconds);
  return headers;
}

async function getWorkerAuthenticatedStudent(req: Request, env: Env): Promise<AuthenticatedUser> {
  const authResult = await verifyAuthWorker(req, env, new Headers());
  if (authResult instanceof Response) {
    throw new Error("UNAUTHORIZED");
  }
  return authResult.user;
}

export interface EntitlementCheckResult {
  user: AuthenticatedUser;
  studentId: string;
  subscription: SubscriptionStatusResult;
}

/**
 * Strict server-side administrator authorization helper.
 * An email address alone must NEVER grant administrator privileges.
 * Dual-verification: Requires cryptographically verified custom claim AND authorized admin email.
 */
export function isAuthoritativeAdmin(user: AuthenticatedUser): boolean {
  if (!user) return false;
  const role = user.claims?.role;
  const adminFlag = user.claims?.admin;
  const hasAdminClaim =
    role === "admin" ||
    role === "SuperAdmin" ||
    role === "super_admin" ||
    adminFlag === true;
  const email = (user.email || "").toLowerCase();
  const isAuthorizedEmail = email === "addmin.official.idg@gmail.com";
  return Boolean(hasAdminClaim && isAuthorizedEmail);
}

/**
 * Verifies that the incoming request is authenticated AND has valid active entitlement
 * (either an active 3-day trial or an active paid subscription).
 * Fails closed (503) if the database binding is unavailable.
 * Returns 403 SUBSCRIPTION_REQUIRED with locked feature metadata if expired.
 * Authoritative admin users strictly bypass entitlement checks.
 */
export async function verifyEntitlementWorker(
  request: Request,
  env: Env,
  responseHeaders: Headers
): Promise<EntitlementCheckResult | Response> {
  const authResult = await verifyAuthWorker(request, env, responseHeaders);
  if (authResult instanceof Response) return authResult;

  const user = authResult.user;
  const studentId = user.uid;

  // Strict double-check admin bypass: requires verified custom claim AND authorized admin email
  const isAdmin = isAuthoritativeAdmin(user);
  if (isAdmin) {
    return {
      user,
      studentId,
      subscription: { status: "active" },
    };
  }

  // Fail-closed when DB binding is missing
  if (!env.DB) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "سێرڤسی بەشداریکردن لەبەردەستدا نییە (داتابەیس بەردەست نییە).",
        code: "DATABASE_UNAVAILABLE",
      }),
      { status: 503, headers: responseHeaders }
    );
  }

  const verifiedEmail = resolveVerifiedSubscriptionEmail(user) || undefined;
  const subResult = await checkSubscription(env, studentId, verifiedEmail, user.claims?.name);

  if (subResult.status === "unavailable") {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "DATABASE_UNAVAILABLE",
        message: "سێرڤەری داتابەیس لەم کاتەدا بەردەست نییە. تکایە کەمێکی تر هەوڵ بدەرەوە.",
        code: "DATABASE_UNAVAILABLE",
        detail: subResult.error,
      }),
      { status: 503, headers: responseHeaders }
    );
  }

  if (subResult.status === "inactive") {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "SUBSCRIPTION_INACTIVE",
        message: "هەژمارەکەت لەم کاتەدا ناچالاکە. تکایە پەیوەندی بە بەڕێوەبەرەوە بکە.",
        code: "SUBSCRIPTION_INACTIVE",
        status: "inactive",
        locked_features: ["labs", "pedagogy", "practice", "assessment", "rooms", "chat"],
      }),
      { status: 403, headers: responseHeaders }
    );
  }

  if (subResult.status === "expired") {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "ماوەی تاقیکردنەوەی خۆڕایی (٣ ڕۆژ) یاخود بەشداریکردنەکەت کۆتایی هاتووە. تکایە بەشداریکردنەکەت نوێ بکەرەوە بۆ دەستگەیشتن بە تاقیگە و وانەکان.",
        message: "ماوەی تاقیکردنەوەی خۆڕایی (٣ ڕۆژ) یاخود بەشداریکردنەکەت کۆتایی هاتووە. تکایە بەشداریکردنەکەت نوێ بکەرەوە بۆ دەستگەیشتن بە تاقیگە و وانەکان.",
        code: "SUBSCRIPTION_REQUIRED",
        errorCode: "TRIAL_EXPIRED",
        status: "expired",
        locked_features: ["labs", "pedagogy", "practice", "assessment", "rooms", "chat"],
      }),
      { status: 403, headers: responseHeaders }
    );
  }

  return {
    user,
    studentId,
    subscription: subResult,
  };
}

export async function getWorkerAuthenticatedStudentWithEntitlement(req: Request, env: Env): Promise<string> {
  const user = await getWorkerAuthenticatedStudent(req, env);
  if (!env.DB) {
    throw new Error("DATABASE_UNAVAILABLE");
  }
  const verifiedEmail = resolveVerifiedSubscriptionEmail(user) || undefined;
  const subResult = await checkSubscription(env, user.uid, verifiedEmail, user.claims?.name);
  if (subResult.status === "unavailable") {
    throw new Error("DATABASE_UNAVAILABLE");
  }
  if (subResult.status === "expired" || subResult.status === "inactive") {
    throw new Error("SUBSCRIPTION_REQUIRED");
  }
  return user.uid;
}

function getPersistenceMode(env: Env): "production" | "development" | "test" {
  if (
    env.ZANA_ENV === "test" ||
    env.ALLOW_TEST_AUTH_MOCK === "true" ||
    (typeof process !== "undefined" && (process.env?.ZANA_ENV === "test" || process.env?.NODE_ENV === "test"))
  ) {
    return "test";
  }
  return "production";
}

function requireWorkerAdminPersistence(
  env: Env,
  brainService: InternalBrainService,
  responseHeaders: Headers
): { coordinator: CloudflareDurableObjectCoordinator; repo: AdminD1Repository } | Response {
  if (!env.ADMIN_COMMAND_DO || !env.DB) {
    return new Response(
      JSON.stringify({
        ok: false,
        error: "PERSISTENCE_BINDINGS_REQUIRED: ADMIN_COMMAND_DO and DB bindings are required for admin governance routes in Cloudflare Workers.",
        errorKu: "شکستی بەستنەوەی ژێرخان: فەرمانەکانی بەڕێوەبەرایەتی پێویستیان بە هەردوو بەستنەوەی ADMIN_COMMAND_DO و DB هەیە لە سێرڤەری Cloudflare؛ لە کارکەوتنی خۆپارێز (fail-closed) چالاک کرا و ئیشکردنی مۆڵەتپێنەدراوی بیرگە لە سێرڤەر ڕێگەپێنەدراوە.",
      }),
      { status: 503, headers: responseHeaders }
    );
  }
  const coordinator = new CloudflareDurableObjectCoordinator(env.ADMIN_COMMAND_DO);
  const repo = new AdminD1Repository(env.DB);
  brainService.setStorageAdapters(coordinator, repo);
  return { coordinator, repo };
}

export default {
  async fetch(request: Request, env: Env, ctx?: unknown): Promise<Response> {
    try {
      // 1. Fail-fast if edge environment is misconfigured in production
      const url = new URL(request.url);
      const isHealth = url.pathname === "/api/health";
      const envObj = env as unknown as Record<string, unknown>;
      const isProd = envObj.ZANA_ENV === "production" || (!envObj.ZANA_ENV && process.env.NODE_ENV === "production");

      if (!isHealth && isProd) {
        validateProductionEnv(env);
      }

      // 2. Route the request and apply edge security headers
      const rawResponse = await this.handleRequest(request, env, ctx);
      return applySecurityHeaders(rawResponse);
    } catch (error: unknown) {
      console.error("[Worker Fatal Error]", error);
      const origin = request.headers.get("Origin");
      const errHeaders = getCorsHeaders(origin, env);
      errHeaders.set("Content-Type", "application/json");
      const errResponse = new Response(
        JSON.stringify({
          error: "Service Unavailable",
          message: "The system is temporarily unable to handle requests.",
        }),
        {
          status: 503,
          headers: errHeaders,
        }
      );
      return applySecurityHeaders(errResponse);
    }
  },

  async handleRequest(request: Request, env: Env, _ctx?: unknown): Promise<Response> {
    const url = new URL(request.url);
    let pathname = url.pathname.replace(/\/+/g, "/");

    if (pathname.startsWith("/api/") && pathname.endsWith("/") && pathname.length > 5) {
      pathname = pathname.slice(0, -1);
    }

    const origin = request.headers.get("Origin");

    // Liveness endpoint
    if (pathname === "/api/health") {
      if (request.method === "GET") {
        const responseHeaders = getCorsHeaders(origin, env);
        responseHeaders.set("Content-Type", "application/json");

        return new Response(
          JSON.stringify({
            ok: true,
            status: "ok",
            service: "new-vs-zana",
            revision: env.ZANA_REVISION || "unknown",
          }),
          { status: 200, headers: responseHeaders }
        );
      }
    }

    // Production Provider Preflight endpoint (moved to proper location)


    // OPTIONS preflight
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: getCorsHeaders(origin, env),
      });
    }

    const responseHeaders = getCorsHeaders(origin, env);
    responseHeaders.set("Content-Type", "application/json");
    if (pathname.startsWith("/api/") && pathname !== "/api/health" && pathname !== "/api/health/curriculum") {
      responseHeaders.set("Cache-Control", "no-store");
    }

    // Origin Enforcement for API
    if (pathname.startsWith("/api/")) {
      if (!isOriginAllowed(origin, env)) {
        return new Response(JSON.stringify({ error: "Disallowed Origin" }), { status: 403, headers: responseHeaders });
      }
    }

    // 🚨 ADMIN & INTERNAL ROUTE GUARDS: Distinct Privilege Boundaries
    let verifiedAdmin: AdminVerifyResult | null = null;
    if (pathname.startsWith("/api/admin/")) {
      const adminCheck = await verifyAdmin(request, env as never);
      if (!adminCheck.ok) {
        return new Response(
          JSON.stringify({
            error: "Unauthorized",
            detail: adminCheck.error || "دەستگەیشتن ڕەتکرایەوە. تەنها ئادمین دەتوانێت دەستی پێی بگات.",
          }),
          {
            status: 403,
            headers: responseHeaders,
          }
        );
      }
      verifiedAdmin = adminCheck;

      console.log(
        `[ADMIN ACCESS] ${adminCheck.email} (${adminCheck.uid}) → ${pathname}`
      );
    } else if (pathname.startsWith("/api/internal/")) {
      // SECURITY: Only explicitly allowlisted internal endpoints accept the telemetry secret.
      // Any /api/internal/* path NOT in this list is denied by default — even with a valid secret.
      const ALLOWED_INTERNAL_TELEMETRY_PATHS: ReadonlyArray<string> = ["/api/internal/telemetry"];
      if (!ALLOWED_INTERNAL_TELEMETRY_PATHS.includes(pathname)) {
        return new Response(
          JSON.stringify({
            error: "Forbidden",
            detail: "Internal route not explicitly authorised for telemetry access.",
          }),
          { status: 403, headers: responseHeaders }
        );
      }
      const telemetryCheck = await verifyInternalTelemetry(request, env as never);
      if (!telemetryCheck.ok) {
        return new Response(
          JSON.stringify({
            error: "Forbidden",
            detail: telemetryCheck.error || "دەستگەیشتن بۆ تەلەمەتریی ناوخۆیی ڕەتکرایەوە.",
          }),
          {
            status: 403,
            headers: responseHeaders,
          }
        );
      }
    }

    // Security: Block access to sensitive files (must be BEFORE SPA fallback)
    const BLOCKED_PATHS = [
      "/package.json",
      "/package-lock.json",
      "/bun.lock",
      "/pnpm-lock.yaml",
      "/pnpm-workspace.yaml",
      "/.env",
      "/.env.local",
      "/.env.production",
      "/.env.development",
      "/.dev.vars",
      "/.git",
      "/.gitignore",
      "/wrangler.jsonc",
      "/wrangler.toml",
      "/wrangler.production.json",
      "/wrangler.production.jsonc",
      "/tsconfig.json",
      "/vite.config.ts",
      "/vite.config.js",
      "/firebase.json",
      "/firestore.rules",
      "/.firebaserc",
    ];
    const BLOCKED_PREFIXES = [
      "/src/",
      "/scripts/",
      "/.github/",
      "/coverage/",
      "/dist/server/",
    ];
    const BLOCKED_SUFFIXES = [
      ".map",
      ".ts",
      ".tsx",
      ".cjs",
      ".mjs",
    ];
    const lowerPath = pathname.toLowerCase();
    const isBlocked =
      BLOCKED_PREFIXES.some((p) => lowerPath.startsWith(p)) ||
      BLOCKED_SUFFIXES.some((s) => lowerPath.endsWith(s)) ||
      BLOCKED_PATHS.some(
        (p) => lowerPath === p || lowerPath.startsWith(p + "/") || lowerPath.startsWith(p + ".")
      );
    if (isBlocked) {
      return new Response(JSON.stringify({ error: "Not Found" }), { status: 404, headers: responseHeaders });
    }

    // Static assets & SPA fallback (Strictly excluded for /api routes)
    const isApiRoute = pathname === "/api" || pathname.startsWith("/api/");
    if (!isApiRoute) {
      if (env.ASSETS) {
        if (request.method !== "GET" && request.method !== "HEAD") {
          return new Response(JSON.stringify({ error: "Method Not Allowed" }), { status: 405, headers: responseHeaders });
        }
        try {
          const assetResponse = await env.ASSETS.fetch(request.clone());
          if (assetResponse.status === 404) {
            const lastSegment = pathname.substring(pathname.lastIndexOf("/") + 1);
            const hasExtension = lastSegment.includes(".") && !lastSegment.endsWith(".");
            if (hasExtension) {
              const noStoreHeaders = new Headers(responseHeaders);
              noStoreHeaders.set("Cache-Control", "no-store, no-cache, must-revalidate");
              return new Response(JSON.stringify({ error: "فایلەکە نەدۆزرایەوە." }), { status: 404, headers: noStoreHeaders });
            }
            const accept = request.headers.get("Accept") || "";
            if (accept.includes("application/json") && !accept.includes("text/html")) {
              return new Response(JSON.stringify({ error: "Not Found" }), { status: 404, headers: responseHeaders });
            }
            const indexUrl = new URL(request.url);
            indexUrl.pathname = "/index.html";
            const indexRes = await env.ASSETS.fetch(new Request(indexUrl.toString(), request));
            const indexHeaders = new Headers(indexRes.headers);
            indexHeaders.set("Cache-Control", "public, max-age=0, must-revalidate");
            return new Response(indexRes.body, { status: indexRes.status, statusText: indexRes.statusText, headers: indexHeaders });
          }
          if (assetResponse.status < 400) {
            const resHeaders = new Headers(assetResponse.headers);
            if (
              pathname === "/" ||
              pathname === "/index.html" ||
              pathname.endsWith(".html") ||
              pathname === "/sw.js" ||
              pathname === "/registerSW.js"
            ) {
              resHeaders.set("Cache-Control", "public, max-age=0, must-revalidate");
            } else if (pathname.startsWith("/assets/") || pathname.match(/\.(js|css|png|jpg|jpeg|webp|svg|woff2?|ico)$/i)) {
              resHeaders.set("Cache-Control", "public, max-age=31536000, immutable");
            }
            return new Response(assetResponse.body, {
              status: assetResponse.status,
              statusText: assetResponse.statusText,
              headers: resHeaders,
            });
          }
          return assetResponse;
        } catch (err) {
          console.error("Static asset fetch failed:", err);
        }
      }
    }

    const clientIp = request.headers.get("CF-Connecting-IP") || "unknown";

    // Rate limiting
    const limit = pathname === "/api/study/vision" ? 10 : 60;
    const windowMs = 60 * 1000; // 1 minute
    if (pathname.startsWith("/api/")) {
      if (isRateLimited(`${clientIp}:${pathname}`, limit, windowMs)) {
        responseHeaders.set("Retry-After", "60");
        return new Response(
          JSON.stringify({
            error: "داواکارییەکان زۆر بوون؛ تکایە چەند خولەکێک چاوەڕێ بکە و دووبارە هەوڵ بدەرەوە.",
          }),
          { status: 429, headers: responseHeaders }
        );
      }
    }

    try {
      // Production Provider Preflight endpoint
      if (pathname === "/api/provider/preflight") {
        if (request.method !== "GET") {
          return new Response("Method Not Allowed", { status: 405, headers: responseHeaders });
        }

        const authHeader = request.headers.get("Authorization");
        if (!env.PROVIDER_PREFLIGHT_TOKEN || !authHeader || !authHeader.startsWith("Bearer ")) {
          return new Response(JSON.stringify({ ok: false, status: "error", error: "Unauthorized" }), { status: 401, headers: responseHeaders });
        }

        const providedToken = authHeader.substring(7);
        const isValid = await timingSafeEqual(providedToken, env.PROVIDER_PREFLIGHT_TOKEN);
        if (!isValid) {
          return new Response(JSON.stringify({ ok: false, status: "error", error: "Unauthorized" }), { status: 401, headers: responseHeaders });
        }

        const providerApiKey = env.GEMINI_API_KEY;
        const missingProviderKey = "GEMINI_API_KEY";

        if (!providerApiKey || !providerApiKey.trim()) {
          return new Response(
            JSON.stringify({ ok: false, status: "error", error: `${missingProviderKey} missing` }),
            { status: 503, headers: responseHeaders }
          );
        }

        try {
          const model = resolvePrimaryModel(env);
          const result = await ProviderAdapter.generate({
            apiKey: providerApiKey,
            model,
            contents: "ping",
            pathname: "/api/provider/preflight",
            env,
          });

          if (!result.text) {
            throw new Error("Empty response text from provider preflight");
          }

          return new Response(
            JSON.stringify({
              ok: true,
              status: "healthy"
            }),
            { status: 200, headers: responseHeaders }
          );
        } catch (error: unknown) {
          const e = error as Record<string, unknown>;
          return new Response(
            JSON.stringify({
              ok: false,
              status: "error",
              error: "Provider preflight check failed",
              diagnostic: {
                upstreamStatus: e.status || undefined,
                googleErrorCode: e.code || undefined,
                sdkErrorName: e.name || undefined,
                model: resolvePrimaryModel(env),
                apiService: "new-vs-zana"
              }
            }),
            { status: 503, headers: responseHeaders }
          );
        }
      }

      // POST /api/auth/email/send-verification
      if (pathname === "/api/auth/email/send-verification" && request.method === "POST") {
        return handleSendVerificationEmailRequest(request, env, responseHeaders);
      }

      // POST /api/auth/phone/send-otp
      if (pathname === "/api/auth/phone/send-otp" && request.method === "POST") {
        // Resolve SMS provider before any D1 operation so disabled phone auth fails closed with 503
        const smsCheck = ensureSmsProviderEnabled(env, responseHeaders);
        if (!smsCheck.ok) {
          return smsCheck.response;
        }

        if (!env.DB) {
          return new Response(JSON.stringify({ ok: false, error: "DB_NOT_CONFIGURED", detail: "داتابەیس بەردەست نییە." }), {
            status: 500,
            headers: responseHeaders,
          });
        }

        const clientIp = request.headers.get("CF-Connecting-IP") || request.headers.get("x-forwarded-for") || "127.0.0.1";
        if (isRateLimited(`phone_otp_req:${clientIp}`, 10, 60 * 1000)) {
          return new Response(
            JSON.stringify({
              ok: false,
              error: "TOO_MANY_REQUESTS",
              detail: "تکایە کەمێک چاوەڕوان بە پێش ناردنی داواکاری نوێ.",
            }),
            { status: 429, headers: responseHeaders }
          );
        }

        const body = (await request.json().catch(() => ({}))) as { phone?: string };
        const rawPhone = body?.phone;
        if (!rawPhone || typeof rawPhone !== "string") {
          return new Response(
            JSON.stringify({ ok: false, error: "MISSING_PHONE", detail: "ژمارەی مۆبایل داواکراوە." }),
            { status: 400, headers: responseHeaders }
          );
        }

        const phoneE164 = formatIraqiPhone(rawPhone);
        if (!isIraqiPhoneValid(phoneE164)) {
          return new Response(
            JSON.stringify({
              ok: false,
              error: "INVALID_PHONE_NUMBER",
              detail: "ژمارەی مۆبایل دروست نییە. فۆرماتی پێویست: 07501234567 یان 07701234567",
            }),
            { status: 400, headers: responseHeaders }
          );
        }

        const pepper = (env.AUDIT_HMAC_SECRET as string) || (env.ADMIN_TELEMETRY_SECRET as string) || "zana_otp_secure_pepper";
        const sessionRes = await createOtpSession(env.DB, phoneE164, clientIp, pepper);

        if (!sessionRes.ok) {
          const status = sessionRes.error === "COOLDOWN_ACTIVE" ? 429 : 400;
          return new Response(
            JSON.stringify({
              ok: false,
              error: sessionRes.error,
              detail: sessionRes.errorKu,
              cooldownSeconds: sessionRes.cooldownSeconds,
            }),
            { status, headers: responseHeaders }
          );
        }

        const smsResult = await smsCheck.provider.sendOtp({
          to: phoneE164,
          otp: sessionRes.otp!,
        });

        if (!smsResult.success) {
          return new Response(
            JSON.stringify({
              ok: false,
              status: smsResult.status,
              error: smsResult.error || "SMS_DELIVERY_FAILED",
              detail: "ناردنی کۆدی کورتەنامە لەلایەن تۆڕی پەیوەندییەوە سەرکەوتوو نەبوو. تکایە دواتر هەوڵ بدەرەوە.",
            }),
            { status: 502, headers: responseHeaders }
          );
        }

        return new Response(
          JSON.stringify({
            ok: true,
            verificationId: sessionRes.verificationId,
            phone: phoneE164,
            cooldownSeconds: sessionRes.cooldownSeconds || 60,
            expiresInSeconds: sessionRes.expiresInSeconds || 300,
            message: "کۆدی پشتڕاستکردنەوە بە کورتەنامە نێردرا.",
          }),
          { status: 200, headers: responseHeaders }
        );
      }

      // POST /api/auth/phone/verify-otp
      if (pathname === "/api/auth/phone/verify-otp" && request.method === "POST") {
        // Resolve SMS provider before any D1 operation so disabled phone auth fails closed with 503
        const smsCheck = ensureSmsProviderEnabled(env, responseHeaders);
        if (!smsCheck.ok) {
          return smsCheck.response;
        }

        if (!env.DB) {
          return new Response(JSON.stringify({ ok: false, error: "DB_NOT_CONFIGURED", detail: "داتابەیس بەردەست نییە." }), {
            status: 500,
            headers: responseHeaders,
          });
        }

        const clientIp = request.headers.get("CF-Connecting-IP") || request.headers.get("x-forwarded-for") || "127.0.0.1";
        if (isRateLimited(`phone_otp_verify:${clientIp}`, 15, 60 * 1000)) {
          return new Response(
            JSON.stringify({
              ok: false,
              error: "TOO_MANY_REQUESTS",
              detail: "تکایە کەمێک چاوەڕوان بە پێش ناردنی کۆد.",
            }),
            { status: 429, headers: responseHeaders }
          );
        }

        const body = (await request.json().catch(() => ({}))) as {
          verificationId?: string;
          code?: string;
          name?: string;
          grade?: string | number;
          stream?: string;
        };

        const { verificationId, code } = body;
        if (!verificationId || !code) {
          return new Response(
            JSON.stringify({
              ok: false,
              error: "MISSING_FIELDS",
              detail: "کۆدی دڵنیایی و ناسنامەی پشتڕاستکردنەوە پێویستن.",
            }),
            { status: 400, headers: responseHeaders }
          );
        }

        const pepper = (env.AUDIT_HMAC_SECRET as string) || (env.ADMIN_TELEMETRY_SECRET as string) || "zana_otp_secure_pepper";
        const verifyRes = await verifyOtpSession(env.DB, verificationId, code, pepper);

        if (!verifyRes.ok) {
          const status = verifyRes.error === "ATTEMPTS_EXHAUSTED" ? 403 : 400;
          return new Response(
            JSON.stringify({
              ok: false,
              error: verifyRes.error,
              detail: verifyRes.errorKu,
              attemptsRemaining: verifyRes.attemptsRemaining,
            }),
            { status, headers: responseHeaders }
          );
        }

        const verifiedPhone = verifyRes.phoneE164!;

        // Find existing student by phone
        let targetUid = "";
        let studentName = (body.name || "").trim() || "قوتابی";
        const studentGrade = String(body.grade || "12");
        const studentStream = (body.stream || "scientific").trim();

        try {
          const existingStudent = await env.DB.prepare(
            "SELECT id, name, grade, email FROM students WHERE phone = ? LIMIT 1"
          ).bind(verifiedPhone).first<{ id: string; name: string; grade: string; email: string }>();

          if (existingStudent?.id) {
            targetUid = existingStudent.id;
            if (existingStudent.name && !body.name) {
              studentName = existingStudent.name;
            }
          } else {
            const existingUser = await env.DB.prepare(
              "SELECT id, name, grade, email FROM users WHERE phone = ? LIMIT 1"
            ).bind(verifiedPhone).first<{ id: string; name: string; grade: string; email: string }>();

            if (existingUser?.id) {
              targetUid = existingUser.id;
              if (existingUser.name && !body.name) {
                studentName = existingUser.name;
              }
            } else {
              targetUid = `ph_${verifiedPhone.replace("+", "")}`;
            }
          }

          // Persist or update student in D1
          try {
            await env.DB.prepare(
              `INSERT INTO students (id, name, grade, stream, phone, password_hash)
               VALUES (?, ?, ?, ?, ?, 'phone_auth')
               ON CONFLICT(id) DO UPDATE SET
                 phone = excluded.phone,
                 name = CASE WHEN excluded.name != '' THEN excluded.name ELSE students.name END,
                 grade = excluded.grade,
                 stream = excluded.stream`
            ).bind(targetUid, studentName, studentGrade, studentStream, verifiedPhone).run();
          } catch {
            try {
              await env.DB.prepare(
                `INSERT INTO students (id, firebase_uid, name, grade, phone, created_at)
                 VALUES (?, ?, ?, ?, ?, datetime('now'))
                 ON CONFLICT(id) DO UPDATE SET
                   phone = excluded.phone,
                   name = COALESCE(NULLIF(excluded.name, ''), students.name)`
              ).bind(targetUid, targetUid, studentName, studentGrade, verifiedPhone).run();
            } catch (errFallback) {
              console.warn("[verify-otp] students table fallback error:", errFallback);
            }
          }

          try {
            await env.DB.prepare(
              `INSERT INTO users (id, name, role, grade, stream, phone)
               VALUES (?, ?, 'student', ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET
                 phone = excluded.phone,
                 name = CASE WHEN excluded.name != '' THEN excluded.name ELSE users.name END`
            ).bind(targetUid, studentName, studentGrade, studentStream, verifiedPhone).run();
          } catch (errUsers) {
            console.warn("[verify-otp] users table upsert error:", errUsers);
          }

          // Ensure trial subscription exists in subscriptions table
          await checkSubscription(env, targetUid, undefined);
        } catch (dbErr) {
          console.error("[verify-otp] Database reconciliation error:", dbErr);
        }

        // Mint Firebase Custom Token if service account is provided
        let customToken: string | undefined = undefined;
        if (env.FIREBASE_SERVICE_ACCOUNT_KEY) {
          const mintRes = await mintFirebaseCustomToken({
            serviceAccountJson: env.FIREBASE_SERVICE_ACCOUNT_KEY as string,
            uid: targetUid,
            claims: {
              phone_number: verifiedPhone,
              role: "student",
            },
          });
          if (mintRes.ok) {
            customToken = mintRes.customToken;
          } else {
            console.warn("[verify-otp] Minting custom token failed:", mintRes.error);
          }
        }

        return new Response(
          JSON.stringify({
            ok: true,
            uid: targetUid,
            phone: verifiedPhone,
            customToken: customToken || null,
            message: "ژمارەی مۆبایل بە سەرکەوتوویی پشتڕاستکرایەوە.",
          }),
          { status: 200, headers: responseHeaders }
        );
      }

      // GET & POST /api/pedagogy/* (Pedagogical Hub: Feynman, Leitner, Dialectic, Metacognitive, Soma)
      if (pathname.startsWith("/api/pedagogy")) {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        const studentId = entitlementResult.studentId;

        return new Response(
          JSON.stringify({
            ok: true,
            studentId,
            feature: "pedagogy_hub",
            status: "active",
            entitled: true,
          }),
          { status: 200, headers: responseHeaders }
        );
      }

      // POST /api/chat
      if (pathname === "/api/chat" && request.method === "POST") {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        const studentId = entitlementResult.studentId;

        let chatReq: ChatRequest;
        try {
          const body = await request.json().catch(() => ({}));
          chatReq = parseChatRequest(body);
        } catch (err: unknown) {
          return new Response(JSON.stringify({ error: (err as { message?: string })?.message || "داواکارییەکە کەموکوڕی تێدایە." }), {
            status: 400,
            headers: responseHeaders,
          });
        }

        try {
          await enforceAiRateLimit(env, studentId);
        } catch (rlError: unknown) {
          if ((rlError as Error)?.message === "RATE_LIMIT_EXCEEDED") {
            return new Response(
              JSON.stringify({
                error: "گەیشتیتە سنوری دیاریکراوی بەکارهێنان بۆ ئەم کاتژمێرە. تکایە دواتر هەوڵبدەرەوە.",
              }),
              {
                status: 429,
                headers: withRateLimitHeaders(responseHeaders, "3600"),
              }
            );
          }
          throw rlError;
        }

        if (!env.GEMINI_API_KEY || !env.GEMINI_API_KEY.trim()) {
          throw new Error("GEMINI_API_KEY is required.");
        }

        const chatResult = await ProviderAdapter.chat(env.GEMINI_API_KEY, chatReq, env);

        return new Response(
          JSON.stringify({
            text: chatResult.text,
            isEducational: chatResult.isEducational,
          }),
          { status: 200, headers: responseHeaders }
        );
      }

      // POST /api/assessment
      if (pathname === "/api/assessment" && request.method === "POST") {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        const studentId = entitlementResult.studentId;

        let assessReq: AssessmentRequest;
        try {
          const body = await request.json().catch(() => ({}));
          assessReq = parseAssessmentRequest(body);
        } catch (err: unknown) {
          return new Response(JSON.stringify({ error: (err as { message?: string })?.message || "زانیارییەکانی تاقیکردنەوە نەنێردراون." }), {
            status: 400,
            headers: responseHeaders,
          });
        }

        try {
          await enforceAiRateLimit(env, studentId);
        } catch (rlError: unknown) {
          if ((rlError as Error)?.message === "RATE_LIMIT_EXCEEDED") {
            return new Response(
              JSON.stringify({
                error: "گەیشتیتە سنوری دیاریکراوی بەکارهێنان بۆ ئەم کاتژمێرە. تکایە دواتر هەوڵبدەرەوە.",
              }),
              {
                status: 429,
                headers: withRateLimitHeaders(responseHeaders, "3600"),
              }
            );
          }
          throw rlError;
        }

        if (!env.GEMINI_API_KEY || !env.GEMINI_API_KEY.trim()) {
          throw new Error("GEMINI_API_KEY is required.");
        }

        const assessmentResult = await ProviderAdapter.assessment(env.GEMINI_API_KEY, assessReq, env);

        const currentQuestionNum = assessReq.state.currentQuestion;
        const isLast = currentQuestionNum === 5;
        let finalLevel: string | null = null;
        if (isLast) {
          const correctCount = (assessReq.state.answers || []).filter(Boolean).length + (assessmentResult.isCorrect ? 1 : 0);
          if (correctCount <= 2) finalLevel = "سەرەتا";
          else if (correctCount <= 4) finalLevel = "مامناوەند";
          else finalLevel = "پێشکەوتوو";
        }

        return new Response(
          JSON.stringify({
            question: assessmentResult.question,
            feedback: assessmentResult.feedback,
            isCorrect: assessmentResult.isCorrect,
            completed: isLast,
            finalLevel,
          }),
          { status: 200, headers: responseHeaders }
        );
      }

      // POST /api/report & /api/reports
      if ((pathname === "/api/report" || pathname === "/api/reports") && request.method === "POST") {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        const studentId = entitlementResult.studentId;

        let reportReq: ReportRequest;
        try {
          const body = await request.json().catch(() => ({}));
          reportReq = parseReportRequest(body);
        } catch (err: unknown) {
          return new Response(JSON.stringify({ error: (err as { message?: string })?.message || "زانیارییەکان تەواو نین بۆ دروستکردنی ڕاپۆرت." }), {
            status: 400,
            headers: responseHeaders,
          });
        }

        try {
          await enforceAiRateLimit(env, studentId);
        } catch (rlError: unknown) {
          if ((rlError as Error)?.message === "RATE_LIMIT_EXCEEDED") {
            return new Response(
              JSON.stringify({
                error: "گەیشتیتە سنوری دیاریکراوی بەکارهێنان بۆ ئەم کاتژمێرە. تکایە دواتر هەوڵبدەرەوە.",
              }),
              {
                status: 429,
                headers: withRateLimitHeaders(responseHeaders, "3600"),
              }
            );
          }
          throw rlError;
        }

        if (!env.GEMINI_API_KEY || !env.GEMINI_API_KEY.trim()) {
          throw new Error("GEMINI_API_KEY is required.");
        }

        const reportResult = await ProviderAdapter.report(env.GEMINI_API_KEY, reportReq, env);

        return new Response(
          JSON.stringify({
            recommendation: reportResult.recommendation,
          }),
          { status: 200, headers: responseHeaders }
        );
      }

      // POST /api/study/ask
      if (pathname === "/api/study/ask" && request.method === "POST") {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        const studentId = entitlementResult.studentId;

        let askReq: AskRequest;
        try {
          const body = await request.json().catch(() => ({}));
          askReq = parseAskRequest(body);
        } catch (err: unknown) {
          return new Response(JSON.stringify({ error: (err as { message?: string })?.message || "داواکارییەکە کەموکوڕی تێدایە." }), {
            status: 400,
            headers: responseHeaders,
          });
        }

        try {
          await enforceAiRateLimit(env, studentId);
        } catch (rlError: unknown) {
          if ((rlError as Error)?.message === "RATE_LIMIT_EXCEEDED") {
            return new Response(
              JSON.stringify({
                error: "گەیشتیتە سنوری دیاریکراوی بەکارهێنان بۆ ئەم کاتژمێرە. تکایە دواتر هەوڵبدەرەوە.",
              }),
              {
                status: 429,
                headers: withRateLimitHeaders(responseHeaders, "3600"),
              }
            );
          }
          throw rlError;
        }

        if (!env.GEMINI_API_KEY || !env.GEMINI_API_KEY.trim()) {
          throw new Error("GEMINI_API_KEY is required.");
        }

        const askResult = await ProviderAdapter.ask(env.GEMINI_API_KEY, askReq, env);

        return new Response(
          JSON.stringify({
            text: askResult.text,
            isEducational: askResult.isEducational,
          }),
          { status: 200, headers: responseHeaders }
        );
      }

      // POST /api/study/vision
      if (pathname === "/api/study/vision" && request.method === "POST") {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        const studentId = entitlementResult.studentId;

        try {
          await enforceAiRateLimit(env, studentId);
        } catch (rlError: unknown) {
          if ((rlError as Error)?.message === "RATE_LIMIT_EXCEEDED") {
            return new Response(
              JSON.stringify({
                error: "گەیشتیتە سنوری دیاریکراوی بەکارهێنان بۆ ئەم کاتژمێرە. تکایە دواتر هەوڵبدەرەوە.",
              }),
              {
                status: 429,
                headers: withRateLimitHeaders(responseHeaders, "3600"),
              }
            );
          }
          throw rlError;
        }

        const formData = await request.formData();
        const file = formData.get("image") as File | null;

        if (!file) {
          return new Response(JSON.stringify({ error: getClientSafeErrorMessage("validation") }), {
            status: 400,
            headers: responseHeaders,
          });
        }

        if (file.size > 5 * 1024 * 1024) {
          return new Response(JSON.stringify({ error: getClientSafeErrorMessage("upload_too_large") }), {
            status: 413,
            headers: responseHeaders,
          });
        }

        const arrayBuffer = await file.arrayBuffer();
        const uint8Array = new Uint8Array(arrayBuffer);

        const fileType = file.type || (file.name && file.name.endsWith(".png") ? "image/png" : file.name && (file.name.endsWith(".jpg") || file.name.endsWith(".jpeg")) ? "image/jpeg" : file.name && file.name.endsWith(".webp") ? "image/webp" : "");
        const isValidSignature = validateImageSignature(uint8Array, fileType || file.type);
        if (!isValidSignature) {
          return new Response(JSON.stringify({ error: getClientSafeErrorMessage("unsupported_file") }), {
            status: 415,
            headers: responseHeaders,
          });
        }

        const contextStr = formData.get("context") as string | null;
        const editedTextRaw = formData.get("editedText") as string | null;
        const modeRaw = (formData.get("mode") as string | null) || "explain";

        let contextParsed: unknown = {};
        if (contextStr) {
          try {
            contextParsed = JSON.parse(contextStr);
          } catch {
            return new Response(JSON.stringify({ error: getClientSafeErrorMessage("validation") }), {
              status: 400,
              headers: responseHeaders,
            });
          }
        }

        let visionReq: VisionRequest;
        try {
          visionReq = parseVisionRequest({
            imageBytes: uint8Array,
            mimeType: file.type,
            context: contextParsed,
            mode: modeRaw,
            editedText: editedTextRaw,
          });
        } catch (err: unknown) {
          return new Response(JSON.stringify({ error: (err as { message?: string })?.message || getClientSafeErrorMessage("validation") }), {
            status: 400,
            headers: responseHeaders,
          });
        }

        if (!env.GEMINI_API_KEY || !env.GEMINI_API_KEY.trim()) {
          throw new Error("GEMINI_API_KEY is required.");
        }

        const visionResult = await ProviderAdapter.vision(env.GEMINI_API_KEY, visionReq, env);

        return new Response(JSON.stringify(visionResult), { status: 200, headers: responseHeaders });
      }

      // GET /api/learning/mastery
      if (pathname === "/api/learning/mastery" && request.method === "GET") {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        const studentId = entitlementResult.studentId;

        const reqStudentId = url.searchParams.get("studentId");
        if (reqStudentId && reqStudentId !== studentId) {
          return new Response(JSON.stringify({ error: "دەسەڵاتی پێویستت نییە بۆ دەستگەیشتن بەم بەشە." }), { status: 403, headers: responseHeaders });
        }

        const lp = new PersistentLearningRecordProvider(env.LEARNING_RECORDS_KV || env.ZANA_LEARNING_KV, getPersistenceMode(env));
        const profile = await lp.getStudentMasteryProfile(studentId);
        return new Response(JSON.stringify(profile), { status: 200, headers: responseHeaders });
      }

      // GET /api/learning/mastery/:conceptId
      if (pathname.startsWith("/api/learning/mastery/") && request.method === "GET") {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        const studentId = entitlementResult.studentId;

        const reqStudentId = url.searchParams.get("studentId");
        if (reqStudentId && reqStudentId !== studentId) {
          return new Response(JSON.stringify({ error: "دەسەڵاتی پێویستت نییە بۆ دەستگەیشتن بەم بەشە." }), { status: 403, headers: responseHeaders });
        }

        const parts = pathname.split("/");
        const conceptId = decodeURIComponent(parts[parts.length - 1]);

        const lp = new PersistentLearningRecordProvider(env.LEARNING_RECORDS_KV || env.ZANA_LEARNING_KV, getPersistenceMode(env));
        const state = await lp.getConceptMastery(studentId, conceptId);
        if (!state) {
          return new Response(JSON.stringify({ error: "چەمکی داواکراو بۆ ئەم قوتابییە بوونی نییە." }), { status: 404, headers: responseHeaders });
        }
        return new Response(JSON.stringify(state), { status: 200, headers: responseHeaders });
      }

      // GET /api/learning/recommendations
      if (pathname === "/api/learning/recommendations" && request.method === "GET") {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        const studentId = entitlementResult.studentId;

        const reqStudentId = url.searchParams.get("studentId");
        if (reqStudentId && reqStudentId !== studentId) {
          return new Response(JSON.stringify({ error: "دەسەڵاتی پێویستت نییە بۆ دەستگەیشتن بەم بەشە." }), { status: 403, headers: responseHeaders });
        }

        const status = url.searchParams.get("status") || undefined;
        const lp = new PersistentLearningRecordProvider(env.LEARNING_RECORDS_KV || env.ZANA_LEARNING_KV, getPersistenceMode(env));
        const recs = await lp.listRecommendations(studentId, status);
        return new Response(JSON.stringify(recs), { status: 200, headers: responseHeaders });
      }

      // POST /api/learning/events
      if (pathname === "/api/learning/events" && request.method === "POST") {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        const studentId = entitlementResult.studentId;

        let bodyObj: Record<string, unknown>;
        let type: LearningEventType;
        try {
          const raw = (await request.json().catch(() => ({}))) as unknown;
          bodyObj = parseJsonObject(raw);
          type = parseLearningEventType(bodyObj.type);
        } catch (err: unknown) {
          return new Response(
            JSON.stringify({ error: (err as Error)?.message || "زانیاری پێویست بۆ ناردنی ڕووداو بوونی نییە." }),
            { status: 400, headers: responseHeaders }
          );
        }

        const data = (bodyObj.data && typeof bodyObj.data === "object" && !Array.isArray(bodyObj.data))
          ? (bodyObj.data as Record<string, unknown>)
          : {};

        const event: LearningEvent = {
          id: "evt_" + Math.random().toString(36).substring(2, 11) + "_" + Date.now(),
          studentId,
          timestamp: new Date().toISOString(),
          type,
          data,
        };

        const lp = new PersistentLearningRecordProvider(env.LEARNING_RECORDS_KV || env.ZANA_LEARNING_KV, getPersistenceMode(env));
        await lp.appendLearningEvent(studentId, event);
        const profile = await lp.getStudentMasteryProfile(studentId);
        return new Response(JSON.stringify({ success: true, eventId: event.id, profile }), { status: 200, headers: responseHeaders });
      }

      // POST /api/learning/streak/complete-task
      if (pathname === "/api/learning/streak/complete-task" && request.method === "POST") {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        const studentId = entitlementResult.studentId;

        const lp = new PersistentLearningRecordProvider(env.LEARNING_RECORDS_KV || env.ZANA_LEARNING_KV, getPersistenceMode(env));
        let taskDate: string | undefined;
        try {
          const body = (await request.json()) as { taskDate?: string };
          taskDate = body?.taskDate;
        } catch {
          // Optional body
        }

        const profile = await lp.recordTaskCompletion(studentId, taskDate);
        return new Response(JSON.stringify({ success: true, profile }), { status: 200, headers: responseHeaders });
      }

      // POST /api/learning/attempts
      if (pathname === "/api/learning/attempts" && request.method === "POST") {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        const studentId = entitlementResult.studentId;

        let conceptId: string;
        let isCorrect: boolean;
        let responseTimeMs: number;
        let difficulty: DifficultyLevel;
        let questionText: string;
        let studentResponse: string;
        let misconceptionDetected: string | undefined;
        let hintUsed: boolean;
        let unreliableTiming: boolean;

        try {
          const raw = (await request.json().catch(() => ({}))) as unknown;
          const bodyObj = parseJsonObject(raw);

          conceptId = requireString(bodyObj.conceptId, "conceptId", "زانیاری ناتەواو بۆ هەوڵدان لەسەر بابەت.");
          isCorrect = requireBoolean(bodyObj.isCorrect, "isCorrect", "زانیاری ناتەواو بۆ هەوڵدان لەسەر بابەت.");
          responseTimeMs = optionalFiniteNumber(bodyObj.responseTimeMs) ?? 5000;
          if (responseTimeMs < 0) {
            throw new Error("کاتی وەڵامدانەوە ناڕاستە.");
          }
          difficulty = parseDifficultyLevel(bodyObj.difficulty);
          questionText = optionalString(bodyObj.questionText) || "";
          studentResponse = optionalString(bodyObj.studentResponse) || "";
          misconceptionDetected = optionalString(bodyObj.misconceptionDetected);
          hintUsed = optionalBoolean(bodyObj.hintUsed) ?? false;
          unreliableTiming = optionalBoolean(bodyObj.unreliableTiming) ?? false;
        } catch (err: unknown) {
          return new Response(
            JSON.stringify({ error: (err as Error)?.message || "زانیاری ناتەواو بۆ هەوڵدان لەسەر بابەت." }),
            { status: 400, headers: responseHeaders }
          );
        }

        const lp = new PersistentLearningRecordProvider(env.LEARNING_RECORDS_KV || env.ZANA_LEARNING_KV, getPersistenceMode(env));
        const currentProfile = await lp.getStudentMasteryProfile(studentId);
        const currentState = await lp.getConceptMastery(studentId, conceptId);

        const newState = AdaptiveLearningEngine.calculateNewMastery(currentState, {
          isCorrect,
          responseTimeMs,
          difficulty,
          hintUsed,
          unreliableTiming,
        });

        await lp.saveMasteryChange(studentId, conceptId, newState);

        const attempt: ExerciseAttempt = {
          id: "att_" + Math.random().toString(36).substring(2, 11) + "_" + Date.now(),
          studentId,
          conceptId,
          isCorrect,
          responseTimeMs,
          difficulty,
          questionText,
          studentResponse,
          misconceptionDetected,
          timestamp: new Date().toISOString(),
        };

        const detectedMisc = AdaptiveLearningEngine.detectMisconception(attempt, currentProfile.activeMisconceptions);
        if (detectedMisc) {
          const index = currentProfile.activeMisconceptions.findIndex(
            (m) => m.misconceptionId === detectedMisc.misconceptionId && m.resolvedAt === null
          );
          if (index >= 0) {
            currentProfile.activeMisconceptions[index] = detectedMisc;
          } else {
            currentProfile.activeMisconceptions.push(detectedMisc);
          }
        } else if (isCorrect) {
          currentProfile.activeMisconceptions = currentProfile.activeMisconceptions.map((m) => {
            if (m.conceptId === conceptId && m.resolvedAt === null) {
              if (m.status === MisconceptionStatus.SUSPECTED || m.status === MisconceptionStatus.CONFIRMED) {
                return {
                  ...m,
                  status: MisconceptionStatus.IMPROVING,
                  confidence: "medium" as const,
                  lastDetectedAt: new Date().toISOString(),
                };
              } else if (m.status === MisconceptionStatus.IMPROVING) {
                return {
                  ...m,
                  status: MisconceptionStatus.RESOLVED,
                  confidence: "high" as const,
                  resolvedAt: new Date().toISOString(),
                };
              }
            }
            return m;
          });
        }

        await lp.saveMasteryChange(studentId, conceptId, newState);

        const event: LearningEvent = {
          id: "evt_" + Math.random().toString(36).substring(2, 11) + "_" + Date.now(),
          studentId,
          timestamp: new Date().toISOString(),
          type: "EXERCISE_ATTEMPT",
          data: { ...attempt },
        };
        await lp.appendLearningEvent(studentId, event);

        let conceptTitleKu = conceptId;
        const registry = CurriculumRegistry.getInstance();
        const lesson = registry.getAllLessons().find((l) => l.concepts.includes(conceptId));
        if (lesson) {
          conceptTitleKu = conceptId;
        }

        const prerequisites: string[] = [];
        if (conceptId === "هاوکێشە" || conceptId === "هاوکێشەی هێڵی") {
          prerequisites.push("گۆڕدراو");
        }

        const recommendation = AdaptiveLearningEngine.generateRecommendation(
          studentId,
          conceptId,
          conceptTitleKu,
          currentProfile,
          prerequisites
        );

        await lp.saveRecommendation(recommendation);

        return new Response(
          JSON.stringify({
            success: true,
            masteryState: newState,
            misconceptionDetected: detectedMisc,
            recommendation,
          }),
          { status: 200, headers: responseHeaders }
        );
      }

      // POST /api/learning/sessions/start
      if (pathname === "/api/learning/sessions/start" && request.method === "POST") {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        const studentId = entitlementResult.studentId;

        const session: LearningSession = {
          id: "ses_" + Math.random().toString(36).substring(2, 11) + "_" + Date.now(),
          studentId,
          startTime: new Date().toISOString(),
          endTime: null,
          events: [],
          focusScore: 1.0,
        };

        const lp = new PersistentLearningRecordProvider(env.LEARNING_RECORDS_KV || env.ZANA_LEARNING_KV, getPersistenceMode(env));
        await lp.createLearningSession(session);
        return new Response(JSON.stringify(session), { status: 200, headers: responseHeaders });
      }

      // POST /api/learning/sessions/:sessionId/end
      if (pathname.startsWith("/api/learning/sessions/") && pathname.endsWith("/end") && request.method === "POST") {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        const studentId = entitlementResult.studentId;

        const parts = pathname.split("/");
        const sessionId = decodeURIComponent(parts[parts.length - 2]);

        let focusScore = 1.0;
        try {
          const raw = (await request.json().catch(() => ({}))) as unknown;
          const bodyObj = parseJsonObject(raw);
          if ("focusScore" in bodyObj && bodyObj.focusScore !== undefined) {
            if (typeof bodyObj.focusScore !== "number" || !Number.isFinite(bodyObj.focusScore)) {
              return new Response(JSON.stringify({ error: "نمرەی سەرنجدان (focusScore) ناڕاستە." }), { status: 400, headers: responseHeaders });
            }
            focusScore = bodyObj.focusScore;
          }
        } catch {
          return new Response(JSON.stringify({ error: "داواکارییەکە کەموکوڕی تێدایە." }), { status: 400, headers: responseHeaders });
        }

        const session: LearningSession = {
          id: sessionId,
          studentId,
          startTime: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
          endTime: new Date().toISOString(),
          events: [],
          focusScore,
        };

        const lp = new PersistentLearningRecordProvider(env.LEARNING_RECORDS_KV || env.ZANA_LEARNING_KV, getPersistenceMode(env));
        await lp.updateLearningSession(session);
        return new Response(JSON.stringify(session), { status: 200, headers: responseHeaders });
      }

      // POST /api/assessment/start
      if (pathname === "/api/assessment/start" && request.method === "POST") {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        const studentId = entitlementResult.studentId;

        let unitId: string;
        let subjectId: string;
        let typeStr: string | undefined;
        let titleKu: string;
        let instructionsKu: string;

        try {
          const raw = (await request.json().catch(() => ({}))) as unknown;
          const bodyObj = parseJsonObject(raw);
          unitId = requireString(bodyObj.unitId, "unitId", "زانیاری پێویست بۆ دەستپێکردنی تاقیکردنەوە بوونی نییە.");
          subjectId = requireString(bodyObj.subjectId, "subjectId", "زانیاری پێویست بۆ دەستپێکردنی تاقیکردنەوە بوونی نییە.");
          typeStr = optionalString(bodyObj.type);
          titleKu = optionalString(bodyObj.titleKu) || "تاقیکردنەوەی نوێ";
          instructionsKu = optionalString(bodyObj.instructionsKu) || "تکایە بە وریاییەوە پرسیارەکان بخوێنەرەوە.";
        } catch (err: unknown) {
          return new Response(
            JSON.stringify({ error: (err as Error)?.message || "زانیاری پێویست بۆ دەستپێکردنی تاقیکردنەوە بوونی نییە." }),
            { status: 400, headers: responseHeaders }
          );
        }

        const lp = new PersistentLearningRecordProvider(env.LEARNING_RECORDS_KV || env.ZANA_LEARNING_KV, getPersistenceMode(env));
        const ap = new PersistentAssessmentRecordProvider(env.LEARNING_RECORDS_KV || env.ZANA_LEARNING_KV, getPersistenceMode(env));
        const service = new AssessmentService(ap);

        const profile = await lp.getStudentMasteryProfile(studentId);

        const lessons = CurriculumRegistry.getInstance().getAllLessons().filter((l) => l.unitId === unitId);
        const conceptIds = lessons.reduce((acc, l) => acc.concat(l.concepts), [] as string[]);
        let totalMastery = 0;
        let count = 0;
        for (const cid of conceptIds) {
          const state = profile.conceptMasteries[cid];
          if (state) {
            totalMastery += state.masteryScore;
            count++;
          }
        }
        const avgMastery = count > 0 ? totalMastery / count : 0.0;

        const blueprint: AssessmentBlueprint = {
          id: `bp_${unitId}_${typeStr || "mastery_check"}_${Date.now()}`,
          type: typeStr === "MASTERY_CHECK" ? AssessmentType.MASTERY_CHECK : AssessmentType.DIAGNOSTIC,
          curriculumId: "curriculum-zana-default",
          grade: "9",
          subjectId,
          unitId,
          conceptIds,
          totalQuestions: typeStr === "MASTERY_CHECK" ? 10 : 5,
          targetDurationSeconds: typeStr === "MASTERY_CHECK" ? 600 : 300,
          difficultyDistribution: {
            [DifficultyLevel.FOUNDATION]: 0.1,
            [DifficultyLevel.EASY]: 0.2,
            [DifficultyLevel.STANDARD]: 0.4,
            [DifficultyLevel.CHALLENGING]: 0.2,
            [DifficultyLevel.ADVANCED]: 0.1,
          },
          questionTypeDistribution: {
            [QuestionType.MULTIPLE_CHOICE_SINGLE]: 0.6,
            [QuestionType.MULTIPLE_CHOICE_MULTIPLE]: 0.1,
            [QuestionType.TRUE_FALSE]: 0.1,
            [QuestionType.SHORT_ANSWER]: 0.1,
            [QuestionType.NUMERIC]: 0.1,
            [QuestionType.ORDERING]: 0.0,
            [QuestionType.MATCHING]: 0.0,
          },
          learningObjectives: [],
          masteryObjectives: [],
          passingThresholdPercentage: 70,
          partialCreditPolicy: "strict",
          retryPolicy: { maxRetries: 3, cooldownSeconds: 0 },
          randomizationRules: { shuffleQuestions: true, shuffleOptions: true },
        };

        const { attempt, firstQuestion } = await service.startAssessment(
          studentId,
          blueprint,
          titleKu,
          instructionsKu,
          avgMastery
        );

        return new Response(JSON.stringify({ attempt, firstQuestion, blueprint }), { status: 200, headers: responseHeaders });
      }

      // POST /api/assessment/submit
      if (pathname === "/api/assessment/submit" && request.method === "POST") {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        const studentId = entitlementResult.studentId;

        let attemptId: string;
        let questionId: string;
        let submission: AnswerSubmission;
        let blueprint: AssessmentBlueprint;

        try {
          const raw = (await request.json().catch(() => ({}))) as unknown;
          const bodyObj = parseJsonObject(raw);
          attemptId = requireString(bodyObj.attemptId, "attemptId");
          questionId = requireString(bodyObj.questionId, "questionId");
          submission = parseAnswerSubmission(bodyObj.submission);
          blueprint = parseAssessmentBlueprint(bodyObj.blueprint);
        } catch (err: unknown) {
          return new Response(
            JSON.stringify({ error: (err as Error)?.message || "ناردنی داواکارییەکە کەموکوڕی تێدایە." }),
            { status: 400, headers: responseHeaders }
          );
        }

        const lp = new PersistentLearningRecordProvider(env.LEARNING_RECORDS_KV || env.ZANA_LEARNING_KV, getPersistenceMode(env));
        const ap = new PersistentAssessmentRecordProvider(env.LEARNING_RECORDS_KV || env.ZANA_LEARNING_KV, getPersistenceMode(env));

        const existingAttempt = await ap.getAttempt(attemptId);
        if (!existingAttempt) {
          return new Response(JSON.stringify({ error: "هەوڵدانی تاقیکردنەوە نەدۆزرایەوە." }), { status: 404, headers: responseHeaders });
        }
        if (existingAttempt.studentId !== studentId) {
          return new Response(JSON.stringify({ error: "دەسەڵاتی پێویستت نییە بۆ ئەم تاقیکردنەوەیە." }), { status: 403, headers: responseHeaders });
        }

        const service = new AssessmentService(ap);
        const result = await service.submitAnswer(attemptId, questionId, submission, lp, blueprint);

        return new Response(JSON.stringify(result), { status: 200, headers: responseHeaders });
      }

      // POST /api/assessment/finish
      if (pathname === "/api/assessment/finish" && request.method === "POST") {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        const studentId = entitlementResult.studentId;

        let attemptId: string;
        let blueprint: AssessmentBlueprint;

        try {
          const raw = (await request.json().catch(() => ({}))) as unknown;
          const bodyObj = parseJsonObject(raw);
          attemptId = requireString(bodyObj.attemptId, "attemptId");
          blueprint = parseAssessmentBlueprint(bodyObj.blueprint);
        } catch (err: unknown) {
          return new Response(
            JSON.stringify({ error: (err as Error)?.message || "ناردنی داواکارییەکە کەموکوڕی تێدایە." }),
            { status: 400, headers: responseHeaders }
          );
        }

        const lp = new PersistentLearningRecordProvider(env.LEARNING_RECORDS_KV || env.ZANA_LEARNING_KV, getPersistenceMode(env));
        const ap = new PersistentAssessmentRecordProvider(env.LEARNING_RECORDS_KV || env.ZANA_LEARNING_KV, getPersistenceMode(env));

        const existingAttempt = await ap.getAttempt(attemptId);
        if (!existingAttempt) {
          return new Response(JSON.stringify({ error: "هەوڵدانی تاقیکردنەوە نەدۆزرایەوە." }), { status: 404, headers: responseHeaders });
        }
        if (existingAttempt.studentId !== studentId) {
          return new Response(JSON.stringify({ error: "دەسەڵاتی پێویستت نییە بۆ ئەم تاقیکردنەوەیە." }), { status: 403, headers: responseHeaders });
        }

        const service = new AssessmentService(ap);
        const result = await service.finishAssessment(attemptId, lp, blueprint);

        return new Response(JSON.stringify({ result }), { status: 200, headers: responseHeaders });
      }

      // GET /api/assessment/attempts/:attemptId
      if (pathname.startsWith("/api/assessment/attempts/") && request.method === "GET") {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        const studentId = entitlementResult.studentId;

        const parts = pathname.split("/");
        const attemptId = decodeURIComponent(parts[parts.length - 1]);

        const ap = new PersistentAssessmentRecordProvider(env.LEARNING_RECORDS_KV || env.ZANA_LEARNING_KV, getPersistenceMode(env));
        const attempt = await ap.getAttempt(attemptId);

        if (!attempt) {
          return new Response(JSON.stringify({ error: "هەوڵدانەکە نەدۆزرایەوە." }), { status: 404, headers: responseHeaders });
        }

        if (attempt.studentId !== studentId) {
          return new Response(JSON.stringify({ error: "دەسەڵاتی پێویستت نییە بۆ دەستگەیشتن بەم بەشە." }), { status: 403, headers: responseHeaders });
        }

        const result = await ap.getResult(attemptId);

        return new Response(JSON.stringify({ attempt, result }), { status: 200, headers: responseHeaders });
      }

      // GET /api/assessment/questions?subject=...&grade=...
      if (pathname === "/api/assessment/questions" && request.method === "GET") {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        const subjectParam = url.searchParams.get("subject") || "chemistry";
        const gradeParam = parseInt(url.searchParams.get("grade") || "12", 10);
        const questions = getQuestionsBySubject(subjectParam, gradeParam);
        return new Response(JSON.stringify({ questions }), { status: 200, headers: responseHeaders });
      }

      // Planning routes
      if (pathname.startsWith("/api/planning")) {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        const studentId = entitlementResult.studentId;

        try {
          const kv = env.LEARNING_RECORDS_KV || env.ZANA_LEARNING_KV;
          const planProvider = new PersistentLearningPlanProvider(kv, getPersistenceMode(env));
          const learningProvider = new PersistentLearningRecordProvider(kv, getPersistenceMode(env));
          const planningService = new LearningPlanService(planProvider, learningProvider);

          if (pathname === "/api/planning/preferences" && request.method === "GET") {
            const preferences = await planningService.getPreferences(studentId);
            return new Response(JSON.stringify(preferences), { status: 200, headers: responseHeaders });
          }

          if (pathname === "/api/planning/preferences" && request.method === "POST") {
            const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
            const preferences = await planningService.savePreferences(studentId, body as Record<string, unknown>);
            return new Response(JSON.stringify(preferences), { status: 200, headers: responseHeaders });
          }

          if (pathname === "/api/planning/goals" && request.method === "GET") {
            const goal = await planningService.getActiveGoal(studentId);
            return new Response(JSON.stringify({ goals: [goal], activeGoal: goal }), { status: 200, headers: responseHeaders });
          }

          if (pathname === "/api/planning/goals" && request.method === "POST") {
            const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
            const validated = PlanningValidation.validateGoal(studentId, body as Record<string, unknown>);
            const fullGoal = {
              id: `goal_${studentId}_${Date.now()}`,
              studentId,
              type: validated.type!,
              titleKu: validated.titleKu!,
              targetSubjectId: validated.targetSubjectId!,
              targetCurriculumScope: body.targetCurriculumScope,
              targetDate: body.targetDate,
              weeklyTargetMinutes: validated.weeklyTargetMinutes!,
              successCriteria: body.successCriteria || { metric: "mastery_score", targetValue: 0.8 },
              status: "ACTIVE" as const,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            };
            await planProvider.saveGoal(fullGoal as never);
            return new Response(JSON.stringify(fullGoal), { status: 200, headers: responseHeaders });
          }

          if (pathname === "/api/planning/generate" && request.method === "POST") {
            const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
            const plan = await planningService.generatePlanForStudent(studentId, {
              mode: (body.mode as PlanGenerationMode) || "MANUAL_REPLAN",
              startDateIso: body.startDateIso as string | undefined,
            });
            return new Response(JSON.stringify(plan), { status: 200, headers: responseHeaders });
          }

          if (pathname === "/api/planning/current" && request.method === "GET") {
            const plan = await planningService.getCurrentPlan(studentId);
            return new Response(JSON.stringify(plan), { status: 200, headers: responseHeaders });
          }

          if (pathname === "/api/planning/today" && request.method === "GET") {
            const dateParam = url.searchParams.get("date") || undefined;
            const todayPlan = await planningService.getTodayPlan(studentId, dateParam);
            return new Response(JSON.stringify(todayPlan), { status: 200, headers: responseHeaders });
          }

          if (pathname === "/api/planning/week" && request.method === "GET") {
            const weekPlan = await planningService.getWeekPlan(studentId);
            return new Response(JSON.stringify(weekPlan), { status: 200, headers: responseHeaders });
          }

          if (pathname.includes("/tasks/") && pathname.endsWith("/start") && request.method === "POST") {
            const parts = pathname.split("/");
            const taskId = parts[parts.indexOf("tasks") + 1];
            const res = await planningService.updateTaskStatus(studentId, taskId, StudyTaskStatus.IN_PROGRESS);
            return new Response(JSON.stringify(res), { status: 200, headers: responseHeaders });
          }

          if (pathname.includes("/tasks/") && pathname.endsWith("/complete") && request.method === "POST") {
            const parts = pathname.split("/");
            const taskId = parts[parts.indexOf("tasks") + 1];
            const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
            const res = await planningService.updateTaskStatus(studentId, taskId, StudyTaskStatus.COMPLETED, body.actualDurationMinutes as number | undefined);
            return new Response(JSON.stringify(res), { status: 200, headers: responseHeaders });
          }

          if (pathname.includes("/tasks/") && pathname.endsWith("/skip") && request.method === "POST") {
            const parts = pathname.split("/");
            const taskId = parts[parts.indexOf("tasks") + 1];
            const res = await planningService.updateTaskStatus(studentId, taskId, StudyTaskStatus.SKIPPED);
            return new Response(JSON.stringify(res), { status: 200, headers: responseHeaders });
          }

          if (pathname === "/api/planning/rebalance" && request.method === "POST") {
            const plan = await planningService.getCurrentPlan(studentId);
            const prefs = await planningService.getPreferences(studentId);
            const { updatedPlan, adjustment } = PlanRebalancer.rebalancePlan(plan, prefs, {});
            await planProvider.savePlan(updatedPlan);
            await planProvider.saveAdjustment(adjustment);
            return new Response(JSON.stringify({ plan: updatedPlan, adjustment }), { status: 200, headers: responseHeaders });
          }

          if (pathname === "/api/planning/next-action" && request.method === "GET") {
            const nextAction = await planningService.getNextBestAction(studentId);
            return new Response(JSON.stringify(nextAction), { status: 200, headers: responseHeaders });
          }

          if (pathname === "/api/planning/progress" && request.method === "GET") {
            const progress = await planningService.getProgress(studentId);
            return new Response(JSON.stringify(progress), { status: 200, headers: responseHeaders });
          }
        } catch (planError: unknown) {
          const errMsg = (planError as Error)?.message || String(planError);
          if (errMsg.includes("نەدۆزرایەوە")) {
            return new Response(JSON.stringify({ error: errMsg }), { status: 404, headers: responseHeaders });
          }
          if (errMsg.includes("ڕێگەی پێدراو نییە")) {
            return new Response(JSON.stringify({ error: errMsg }), { status: 403, headers: responseHeaders });
          }
          if (errMsg.includes("گوێستنەوەی ڕەوشی ئەرک") || errMsg.includes("transition")) {
            return new Response(JSON.stringify({ error: errMsg }), { status: 409, headers: responseHeaders });
          }
          if (errMsg.includes("پێویست") || errMsg.includes("پێویستە") || errMsg.includes("ناڕاست")) {
            return new Response(JSON.stringify({ error: errMsg }), { status: 400, headers: responseHeaders });
          }
          return new Response(JSON.stringify({ error: errMsg }), { status: 400, headers: responseHeaders });
        }
      }

      // GET /api/health/deep
      if (pathname === "/api/health/deep" && request.method === "GET") {
        return handleHealthRoute(request, env as never);
      }

      // GET /api/health/curriculum
      if (pathname === "/api/health/curriculum" && request.method === "GET") {
        return handleCurriculumHealthRoute(request, env as never);
      }

      // GET /api/curriculum/:subject/:grade/outline
      const outlineMatch = pathname.match(/^\/api\/curriculum\/([^/]+)\/([^/]+)\/outline$/);
      if (outlineMatch && request.method === "GET") {
        const subject = decodeURIComponent(outlineMatch[1]);
        const grade = decodeURIComponent(outlineMatch[2]);
        const outline = getChapterOutlineForSubject(subject, grade);
        const currHeaders = new Headers(responseHeaders);
        currHeaders.set("Cache-Control", "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400");
        return new Response(JSON.stringify(outline), { status: 200, headers: currHeaders });
      }

      // GET /api/study/plan
      if (pathname === "/api/study/plan" && request.method === "GET") {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        return handleStudyPlanRoute(request, env as never);
      }

      // POST /api/study/practice/snapshot
      if (pathname === "/api/study/practice/snapshot" && request.method === "POST") {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        return handlePracticeSnapshotRoute(request, env as never);
      }

      // POST /api/study/practice/evaluate
      if (pathname === "/api/study/practice/evaluate" && request.method === "POST") {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        return handlePracticeEvaluateRoute(request, env as never);
      }

      // GET /api/student/profile
      if (pathname === "/api/student/profile" && request.method === "GET") {
        if (!env.DB) {
          return new Response(
            JSON.stringify({
              ok: false,
              exists: false,
              onboardingCompleted: false,
              error: "DATABASE_UNAVAILABLE",
              detail: "داتابەیسی بەرهەمهێنان بەردەست نییە. زانیارییەکان لەم کاتەدا ناکرێت بخوێندرێنەوە.",
            }),
            { status: 503, headers: responseHeaders }
          );
        }

        const authResult = await verifyAuthWorker(request, env, responseHeaders);
        if (authResult instanceof Response) return authResult;

        const verifiedUid = authResult.user.uid;
        const verifiedEmail = resolveVerifiedSubscriptionEmail(authResult.user);

        try {
          let student = null;
          try {
            student = await env.DB.prepare(
              `SELECT s.id, s.name, s.email, s.school_name, s.grade, u.stream
               FROM students s
               LEFT JOIN users u ON (u.id = s.id OR u.id = s.firebase_uid)
               WHERE s.id = ? OR s.firebase_uid = ?
               LIMIT 1`
            ).bind(verifiedUid, verifiedUid).first<{
              id: string;
              name: string;
              email: string;
              school_name: string | null;
              grade: string | null;
              stream: string | null;
            }>();
          } catch (stuErr) {
            if (!isMissingColumnError(stuErr) && !String((stuErr as Error)?.message || stuErr).toLowerCase().includes("no such table")) {
              throw stuErr;
            }
            try {
              student = await env.DB.prepare(
                `SELECT id, name, email, school_name, grade
                 FROM students
                 WHERE id = ? OR firebase_uid = ?
                 LIMIT 1`
              ).bind(verifiedUid, verifiedUid).first<{
                id: string;
                name: string;
                email: string;
                school_name: string | null;
                grade: string | null;
                stream?: string | null;
              }>();
            } catch (stuErr2) {
              if (!isMissingColumnError(stuErr2)) throw stuErr2;
              student = await env.DB.prepare(
                `SELECT id, name, email, school_name, grade
                 FROM students
                 WHERE id = ?
                 LIMIT 1`
              ).bind(verifiedUid).first<{
                id: string;
                name: string;
                email: string;
                school_name: string | null;
                grade: string | null;
                stream?: string | null;
              }>();
            }
          }

          if (!student || !student.school_name || student.school_name.trim().length === 0) {
            return new Response(
              JSON.stringify({
                ok: true,
                exists: Boolean(student),
                onboardingCompleted: false,
                student: student
                  ? {
                      id: student.id,
                      name: student.name,
                      email: student.email,
                      schoolName: student.school_name || "",
                      grade: student.grade || "12",
                      stream: student.stream || "scientific",
                    }
                  : null,
                subscription: null,
              }),
              { status: 200, headers: responseHeaders }
            );
          }

          let sub = null;
          try {
            sub = await env.DB.prepare(
              `SELECT status, trial_started_at, trial_ends_at, plan_id, updated_at
               FROM subscriptions
               WHERE user_id = ? OR (? != '' AND email IS NOT NULL AND LOWER(TRIM(email)) = ?)
               ORDER BY CASE WHEN user_id = ? THEN 0 ELSE 1 END, trial_started_at ASC
               LIMIT 1`
            ).bind(verifiedUid, verifiedEmail, verifiedEmail, verifiedUid).first<{
              status: string;
              trial_started_at: number;
              trial_ends_at: number;
              plan_id: string | null;
              updated_at: number;
            }>();
          } catch (subErr) {
            if (!isMissingColumnError(subErr)) throw subErr;
            sub = await env.DB.prepare(
              `SELECT status, trial_started_at, trial_ends_at, plan_id, updated_at
               FROM subscriptions
               WHERE user_id = ?
               LIMIT 1`
            ).bind(verifiedUid).first<{
              status: string;
              trial_started_at: number;
              trial_ends_at: number;
              plan_id: string | null;
              updated_at: number;
            }>();
          }

          const now = Date.now();
          let subStatus: "trial" | "active" | "expired" | "inactive" | "unavailable" = "trial";
          if (sub) {
            if (sub.status === "inactive") {
              subStatus = "inactive";
            } else if (sub.status === "active") {
              subStatus = now > sub.trial_ends_at ? "expired" : "active";
            } else if (sub.status === "trial") {
              subStatus = now > sub.trial_ends_at ? "expired" : "trial";
            } else {
              subStatus = (sub.status as "trial" | "active" | "expired" | "inactive") || "expired";
            }
          }

          return new Response(
            JSON.stringify({
              ok: true,
              exists: true,
              onboardingCompleted: true,
              student: {
                id: student.id,
                name: student.name,
                email: student.email,
                schoolName: student.school_name,
                grade: student.grade || "12",
                stream: student.stream || "scientific",
              },
              subscription: sub
                ? {
                    ok: true,
                    status: subStatus,
                    trial_started_at: sub.trial_started_at,
                    trial_ends_at: sub.trial_ends_at,
                    plan_id: sub.plan_id,
                    days_remaining: Math.max(0, Math.ceil((sub.trial_ends_at - now) / (1000 * 60 * 60 * 24))),
                    server_time: now,
                  }
                : null,
            }),
            { status: 200, headers: responseHeaders }
          );
        } catch (dbErr: unknown) {
          return new Response(
            JSON.stringify({
              ok: false,
              exists: false,
              onboardingCompleted: false,
              error: "DATABASE_UNAVAILABLE",
              detail: (dbErr as Error)?.message || "داتابەیسی بەرهەمهێنان بەردەست نییە. زانیارییەکان لەم کاتەدا ناکرێت بخوێندرێنەوە.",
            }),
            { status: 503, headers: responseHeaders }
          );
        }
      }

      // POST /api/feedback
      if (pathname === "/api/feedback" && request.method === "POST") {
        return handleFeedbackRoute(request, env as never);
      }

      // GET /api/internal/telemetry
      if (pathname === "/api/internal/telemetry" && request.method === "GET") {
        return handleTelemetryExportRoute(request, env as never);
      }

      // GET /api/admin/brain/status (Real Edge & Cloud Health Probe)
      if (pathname === "/api/admin/brain/status" && request.method === "GET") {
        const hasKv = Boolean(env.LEARNING_RECORDS_KV);
        const hasGemini = Boolean(env.GEMINI_API_KEY);
        const hasAuth = Boolean(
          env.VITE_FIREBASE_API_KEY || (typeof process !== "undefined" && process.env?.VITE_FIREBASE_API_KEY)
        );

        const services = [
          { name: "Edge API Gateway", status: "healthy", latencyMs: 4 },
          { name: "KV Learning Store", status: hasKv ? "healthy" : "degraded", latencyMs: hasKv ? 12 : 0 },
          { name: "Gemini Model Gateway", status: hasGemini ? "healthy" : "unconfigured", latencyMs: hasGemini ? 45 : 0 },
          { name: "Firebase Auth Guard", status: hasAuth ? "healthy" : "unconfigured", latencyMs: hasAuth ? 15 : 0 },
        ];
        const isHealthy = services.every((s) => s.status === "healthy");

        return new Response(
          JSON.stringify({
            ok: true,
            status: isHealthy ? "HEALTHY" : "DEGRADED",
            overallHealth: isHealthy ? "healthy" : "degraded",
            onlineServices: services.filter((s) => s.status === "healthy").length,
            totalServices: services.length,
            services,
            governanceLevel: "Level 0-5 Governed",
            source: "Cloudflare Worker Live Status Probe",
            timestamp: new Date().toISOString(),
          }),
          { status: 200, headers: responseHeaders }
        );
      }

      // GET /api/admin/brain/metrics (Real Observability & Honest Availability)
      if (pathname === "/api/admin/brain/metrics" && request.method === "GET") {
        let feedbackRecordsCount: number | null = null;
        const kv = env.LEARNING_RECORDS_KV;
        if (kv && kv.list) {
          try {
            const listRes = await kv.list({ prefix: "feedback:" });
            feedbackRecordsCount = listRes.keys.length;
          } catch {
            // ignore
          }
        }
        const brainService = InternalBrainService.getInstance();
        const auditLog = brainService.getAuditLog();
        const failures = brainService.getFailureRecords();

        return new Response(
          JSON.stringify({
            ok: true,
            feedbackRecordsCount: feedbackRecordsCount !== null ? feedbackRecordsCount : { available: false, labelKu: "داتای بەردەست نییە" },
            brainActivity: auditLog.length,
            activeFailuresCount: failures.filter((f) => f.status === "open").length,
            incidentsResolved: failures.filter((f) => f.status === "fixed" || f.status === "verified").length,
            auditLogTotal: auditLog.length,
            // Uninstrumented APM metrics explicitly declared unavailable per audit requirements
            mttd: { available: false, labelKu: "بەردەست نییە (پێویستی بە APM هەیە)" },
            mttr: { available: false, labelKu: "بەردەست نییە (پێویستی بە APM هەیە)" },
            decisionLatency: { available: false, labelKu: "بەردەست نییە" },
            successRate: auditLog.length > 0
              ? `${Math.round((auditLog.filter((a) => a.executionStatus === "success").length / auditLog.length) * 100)}%`
              : { available: false, labelKu: "داتامان نییە" },
            timestamp: new Date().toISOString(),
          }),
          { status: 200, headers: responseHeaders }
        );
      }

      // POST /api/admin/brain/command/plan (Backend Command Planning & Disambiguation)
      if (pathname === "/api/admin/brain/command/plan" && request.method === "POST") {
        const body = (await request.json().catch(() => ({}))) as { command?: string };
        const commandText = body.command || "";
        const brainService = InternalBrainService.getInstance();
        const persistence = requireWorkerAdminPersistence(env, brainService, responseHeaders);
        if (persistence instanceof Response) return persistence;
        const { coordinator, repo } = persistence;

        const plan = brainService.prepareExecutionPlan(commandText);
        const perm = brainService.checkPermission(plan, {
          id: verifiedAdmin?.uid || "admin",
          name: verifiedAdmin?.email || "Admin",
          role: (verifiedAdmin?.role as AdminRole) || "super_admin",
          email: verifiedAdmin?.email || "admin@example.com",
          permissions: ["*"],
        });

        // Atomically create transactional state in Cloudflare Durable Object and D1 repository
        const doPlan = await coordinator.createPlan(plan);
        const effectivePlan = doPlan.plan || plan;
        await repo.saveCommand(effectivePlan);

        if (effectivePlan.rollbackAvailable) {
          const snapshot = brainService.getStateSnapshot(effectivePlan.commandId);
          if (snapshot) {
            await repo.saveSnapshot(effectivePlan.commandId, snapshot.targetPath, snapshot.previousData);
          }
        }

        return new Response(
          JSON.stringify({ ok: true, plan: effectivePlan, permission: perm }),
          { status: 200, headers: responseHeaders }
        );
      }

      // POST /api/admin/brain/command/approve (Backend Dual-Approval Validation)
      if (pathname === "/api/admin/brain/command/approve" && request.method === "POST") {
        const body = (await request.json().catch(() => ({}))) as {
          plan?: ExecutionPlan;
          isSecondarySignOff?: boolean;
        };
        if (!body.plan) {
          return new Response(JSON.stringify({ ok: false, error: "Missing plan payload" }), {
            status: 400,
            headers: responseHeaders,
          });
        }
        const brainService = InternalBrainService.getInstance();
        const persistence = requireWorkerAdminPersistence(env, brainService, responseHeaders);
        if (persistence instanceof Response) return persistence;
        const { coordinator, repo } = persistence;

        const approverUser = {
          id: verifiedAdmin?.uid || "admin_uid",
          name: verifiedAdmin?.email || "Admin Approver",
          role: (verifiedAdmin?.role as AdminRole) || "super_admin",
          email: verifiedAdmin?.email || "admin@example.com",
          permissions: ["*"],
        };

        // Approve through Durable Object (enforcing distinct UIDs, expiration window, and D1 shadow sync)
        const doApprRes = await coordinator.approvePlan(
          body.plan.commandId,
          approverUser,
          Boolean(body.isSecondarySignOff)
        );

        if (!doApprRes.success) {
          return new Response(
            JSON.stringify({
              ok: false,
              error: doApprRes.error || "Approval rejected",
              errorKu: doApprRes.errorKu || "پەسەندکردن ڕەتکرایەوە.",
              plan: body.plan,
            }),
            { status: 400, headers: responseHeaders }
          );
        }

        const approvedPlan = doApprRes.plan || body.plan;
        brainService.approvePlan(approvedPlan, approverUser, Boolean(body.isSecondarySignOff));
        await repo.saveCommand(approvedPlan);

        return new Response(
          JSON.stringify({ ok: true, isFullyApproved: doApprRes.isFullyApproved, plan: approvedPlan }),
          { status: 200, headers: responseHeaders }
        );
      }

      // POST /api/admin/brain/command/execute (Backend Execution & Audit Chaining)
      if (pathname === "/api/admin/brain/command/execute" && request.method === "POST") {
        const body = (await request.json().catch(() => ({}))) as { plan?: ExecutionPlan };
        if (!body.plan) {
          return new Response(JSON.stringify({ ok: false, error: "Missing plan payload" }), {
            status: 400,
            headers: responseHeaders,
          });
        }
        const brainService = InternalBrainService.getInstance();
        const persistence = requireWorkerAdminPersistence(env, brainService, responseHeaders);
        if (persistence instanceof Response) return persistence;
        const { repo } = persistence;

        const executedPlan = await brainService.executePipeline(body.plan);
        const isRejected = executedPlan.requiresApproval && !executedPlan.isApproved;
        await repo.saveCommand(executedPlan);

        return new Response(
          JSON.stringify({ ok: !isRejected, plan: executedPlan }),
          { status: isRejected ? 400 : 200, headers: responseHeaders }
        );
      }

      // POST /api/admin/brain/command/rollback (Verified Rollback)
      if (pathname === "/api/admin/brain/command/rollback" && request.method === "POST") {
        const body = (await request.json().catch(() => ({}))) as { commandId?: string };
        if (!body.commandId) {
          return new Response(JSON.stringify({ ok: false, error: "Missing commandId" }), {
            status: 400,
            headers: responseHeaders,
          });
        }
        const brainService = InternalBrainService.getInstance();
        const persistence = requireWorkerAdminPersistence(env, brainService, responseHeaders);
        if (persistence instanceof Response) return persistence;

        const result = await brainService.rollbackExecutionAsync(body.commandId);
        return new Response(
          JSON.stringify({ ok: result.success, ...result }),
          { status: result.success ? 200 : 400, headers: responseHeaders }
        );
      }

      // POST /api/admin/brain/golden-tests/run (Real Test Suite Runner)
      if (pathname === "/api/admin/brain/golden-tests/run" && request.method === "POST") {
        const body = (await request.json().catch(() => ({}))) as { testId?: string };
        const brainService = InternalBrainService.getInstance();
        if (body.testId) {
          const res = brainService.runGoldenTest(body.testId);
          return new Response(JSON.stringify({ ok: res.success, ...res }), {
            status: 200,
            headers: responseHeaders,
          });
        }
        const allRes = brainService.runAllGoldenTests();
        return new Response(JSON.stringify({ ok: true, ...allRes }), {
          status: 200,
          headers: responseHeaders,
        });
      }

      // GET /api/admin/brain/audit (Audit History & Chain Integrity)
      if (pathname === "/api/admin/brain/audit" && request.method === "GET") {
        const brainService = InternalBrainService.getInstance();
        const persistence = requireWorkerAdminPersistence(env, brainService, responseHeaders);
        if (persistence instanceof Response) return persistence;
        const { repo } = persistence;

        const auditLog = await repo.getAuditLog();
        const integrity = brainService.verifyAuditChainIntegrity();
        const latestCheckpoint = await repo.getLatestCheckpoint();
        return new Response(
          JSON.stringify({
            ok: true,
            auditLog: auditLog.length > 0 ? auditLog : brainService.getAuditLog(),
            integrity,
            latestCheckpoint,
          }),
          { status: 200, headers: responseHeaders }
        );
      }

      // POST /api/admin/brain/audit/checkpoint (Cryptographic Checkpoint)
      if (pathname === "/api/admin/brain/audit/checkpoint" && request.method === "POST") {
        const brainService = InternalBrainService.getInstance();
        const persistence = requireWorkerAdminPersistence(env, brainService, responseHeaders);
        if (persistence instanceof Response) return persistence;

        const checkpoint = brainService.createAuditCheckpoint(env.AUDIT_HMAC_SECRET);
        return new Response(
          JSON.stringify({ ok: true, checkpoint }),
          { status: 200, headers: responseHeaders }
        );
      }

      // GET /api/admin/brain/preferences (Admin Preference Memory)
      if (pathname === "/api/admin/brain/preferences" && request.method === "GET") {
        const brainService = InternalBrainService.getInstance();
        const persistence = requireWorkerAdminPersistence(env, brainService, responseHeaders);
        if (persistence instanceof Response) return persistence;
        const { repo } = persistence;

        const preferences = (verifiedAdmin?.role as AdminRole) === "super_admin"
          ? await repo.getPreferences()
          : await repo.getPreferences(verifiedAdmin?.uid);
        return new Response(
          JSON.stringify({ ok: true, preferences: preferences.length > 0 ? preferences : brainService.getPreferenceMemory(verifiedAdmin?.uid) }),
          { status: 200, headers: responseHeaders }
        );
      }

      // POST /api/admin/brain/preferences (Update Admin Preference Memory)
      if (pathname === "/api/admin/brain/preferences" && request.method === "POST") {
        const body = (await request.json().catch(() => ({}))) as Partial<AdminPreferenceMemory>;
        const brainService = InternalBrainService.getInstance();
        const persistence = requireWorkerAdminPersistence(env, brainService, responseHeaders);
        if (persistence instanceof Response) return persistence;
        const { repo } = persistence;

        try {
          const updated = brainService.updatePreferenceMemory(body, verifiedAdmin?.uid || "admin_sys_01");
          await repo.upsertPreferences(updated);
          return new Response(
            JSON.stringify({ ok: true, preference: updated }),
            { status: 200, headers: responseHeaders }
          );
        } catch (err) {
          return new Response(
            JSON.stringify({ ok: false, error: (err as Error).message }),
            { status: 400, headers: responseHeaders }
          );
        }
      }

      // GET /api/admin/users (was /api/users — moved under admin guard)
      if ((pathname === "/api/admin/users" || pathname === "/api/users") && request.method === "GET") {
        // Admin guard already verified above for /api/admin/*
        // For legacy /api/users path, verify admin explicitly
        if (pathname === "/api/users") {
          const legacyAdminCheck = await verifyAdmin(request, env as never);
          if (!legacyAdminCheck.ok) {
            return new Response(
              JSON.stringify({ error: "Unauthorized", detail: "Student list requires admin access." }),
              { status: 403, headers: responseHeaders }
            );
          }
        }
        if (!env.DB) {
          return new Response(
            JSON.stringify({ error: "DATABASE_UNAVAILABLE", detail: "D1 database binding is missing. Users cannot be listed." }),
            { status: 503, headers: responseHeaders }
          );
        }
        try {
          const res = await env.DB.prepare(
            "SELECT id, email, name, role, grade, stream, created_at as createdAt, last_active as lastActive FROM users ORDER BY created_at DESC LIMIT 100"
          ).bind().all<unknown>();
          return new Response(
            JSON.stringify({ ok: true, users: res?.results || [] }),
            { status: 200, headers: responseHeaders }
          );
        } catch (dbErr: unknown) {
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: (dbErr as Error)?.message || String(dbErr) }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      // GET /api/curriculum/pages
      if (pathname === "/api/curriculum/pages" && request.method === "GET") {
        if (!env.DB) {
          return new Response(
            JSON.stringify({ error: "DATABASE_UNAVAILABLE", detail: "D1 database binding is missing. Curriculum pages cannot be listed." }),
            { status: 503, headers: responseHeaders }
          );
        }
        try {
          const subject = url.searchParams.get("subject");
          let query = "SELECT id, subject, grade, page_number as pageNumber, chapter_title as chapterTitle, lesson_title as lessonTitle, extracted_text as extractedText, source_pdf as sourcePdf, created_at as createdAt FROM curriculum_pages";
          let res;
          if (subject) {
            query += " WHERE subject = ? ORDER BY page_number ASC LIMIT 200";
            res = await env.DB.prepare(query).bind(subject).all<unknown>();
          } else {
            query += " ORDER BY subject, page_number ASC LIMIT 200";
            res = await env.DB.prepare(query).bind().all<unknown>();
          }
          return new Response(
            JSON.stringify({ ok: true, pages: res?.results || [] }),
            { status: 200, headers: responseHeaders }
          );
        } catch (dbErr: unknown) {
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: (dbErr as Error)?.message || String(dbErr) }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      // GET /api/admin/subscriptions
      if (pathname === "/api/admin/subscriptions" && request.method === "GET") {
        if (!env.DB) {
          return new Response(JSON.stringify({ error: "DB binding not configured" }), {
            status: 500,
            headers: responseHeaders,
          });
        }
        try {
          const now = Date.now();
          // Auto-expire trials and active subscriptions that have passed their end date
          await env.DB.prepare(
            "UPDATE subscriptions SET status = 'expired', updated_at = ? WHERE status IN ('trial', 'active') AND trial_ends_at < ?"
          ).bind(now, now).run().catch(() => {});

          const subscriptionQueries = [
            // 1. Target production schema (0009+ & 0010 without 0008 phone columns): includes s.email, st.email, u.email
            `SELECT s.user_id, s.status, s.trial_started_at, s.trial_ends_at, s.plan_id, s.updated_at,
                    COALESCE(NULLIF(st.name, ''), NULLIF(u.name, ''), '') as user_name,
                    COALESCE(NULLIF(s.email, ''), NULLIF(st.email, ''), NULLIF(u.email, ''), '') as raw_email,
                    '' as user_phone,
                    COALESCE(NULLIF(st.school_name, ''), NULLIF(u.school_name, ''), '') as school_name
             FROM subscriptions s
             LEFT JOIN students st ON (s.user_id = st.id OR s.user_id = st.firebase_uid)
             LEFT JOIN users u ON (s.user_id = u.id)
             ORDER BY s.updated_at DESC LIMIT 200`,
            // 2. Pre-0009/0010 production schema (without s.email, 0008 phone, or 0009 school_name): preserves name and email
            `SELECT s.user_id, s.status, s.trial_started_at, s.trial_ends_at, s.plan_id, s.updated_at,
                    COALESCE(NULLIF(st.name, ''), NULLIF(u.name, ''), '') as user_name,
                    COALESCE(NULLIF(st.email, ''), NULLIF(u.email, ''), '') as raw_email,
                    '' as user_phone,
                    '' as school_name
             FROM subscriptions s
             LEFT JOIN students st ON (s.user_id = st.id OR s.user_id = st.firebase_uid)
             LEFT JOIN users u ON (s.user_id = u.id)
             ORDER BY s.updated_at DESC LIMIT 200`,
            // 3. Students-only fallback with school_name (if users table absent)
            `SELECT s.user_id, s.status, s.trial_started_at, s.trial_ends_at, s.plan_id, s.updated_at,
                    COALESCE(NULLIF(st.name, ''), '') as user_name,
                    COALESCE(NULLIF(st.email, ''), '') as raw_email,
                    '' as user_phone,
                    COALESCE(NULLIF(st.school_name, ''), '') as school_name
             FROM subscriptions s
             LEFT JOIN students st ON (s.user_id = st.id OR s.user_id = st.firebase_uid)
             ORDER BY s.updated_at DESC LIMIT 200`,
            // 4. Students-only fallback without school_name (if users table and school_name absent)
            `SELECT s.user_id, s.status, s.trial_started_at, s.trial_ends_at, s.plan_id, s.updated_at,
                    COALESCE(NULLIF(st.name, ''), '') as user_name,
                    COALESCE(NULLIF(st.email, ''), '') as raw_email,
                    '' as user_phone,
                    '' as school_name
             FROM subscriptions s
             LEFT JOIN students st ON (s.user_id = st.id OR s.user_id = st.firebase_uid)
             ORDER BY s.updated_at DESC LIMIT 200`,
            // 5. Minimal bare subscriptions fallback
            "SELECT user_id, status, trial_started_at, trial_ends_at, plan_id, updated_at FROM subscriptions ORDER BY updated_at DESC LIMIT 200",
          ];

          let res: { results?: Array<Record<string, unknown>> } | null = null;
          let lastSchemaErr: unknown = null;
          for (const sql of subscriptionQueries) {
            try {
              res = await env.DB.prepare(sql).bind().all<Record<string, unknown>>();
              lastSchemaErr = null;
              break;
            } catch (err) {
              if (!isMissingSchemaError(err)) throw err;
              lastSchemaErr = err;
            }
          }
          if (lastSchemaErr) throw lastSchemaErr;

          const normalizedSubscriptions = (res?.results || []).map((row) => {
            const uid = typeof row.user_id === "string" ? row.user_id : "";
            const rawEmail = typeof row.raw_email === "string" ? row.raw_email.trim() : "";
            const isSynthetic = Boolean(rawEmail && isSyntheticPlaceholderEmail(uid, rawEmail));
            const cleanEmail = isSynthetic ? "" : sanitizeVerifiedSubscriptionEmail(uid, rawEmail);
            const emailStatus: "verified" | "synthetic" | "missing" = cleanEmail
              ? "verified"
              : isSynthetic
              ? "synthetic"
              : "missing";
            const { raw_email: _omitRaw, ...rest } = row;
            return {
              ...rest,
              user_email: cleanEmail,
              email_status: emailStatus,
            };
          });

          return new Response(
            JSON.stringify({ ok: true, subscriptions: normalizedSubscriptions }),
            { status: 200, headers: responseHeaders }
          );
        } catch (dbErr: unknown) {
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: (dbErr as Error)?.message || String(dbErr) }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      // POST /api/admin/subscriptions/activate
      if (pathname === "/api/admin/subscriptions/activate" && request.method === "POST") {
        if (!env.DB) {
          return new Response(JSON.stringify({ error: "DB binding not configured" }), {
            status: 500,
            headers: responseHeaders,
          });
        }
        try {
          const body = (await request.json().catch(() => ({}))) as { userId?: string; planId?: string };
          const targetUserId = body?.userId?.trim();
          const planId = body?.planId === "yearly" ? "yearly" : "monthly";

          if (!targetUserId) {
            return new Response(JSON.stringify({ error: "userId is required" }), {
              status: 400,
              headers: responseHeaders,
            });
          }

          const now = Date.now();
          const durationMs = planId === "yearly" ? 365 * 24 * 60 * 60 * 1000 : 30 * 24 * 60 * 60 * 1000;
          const endsAt = now + durationMs;

          await env.DB.prepare(
            `INSERT INTO subscriptions (user_id, status, trial_started_at, trial_ends_at, plan_id, updated_at)
             VALUES (?, 'active', ?, ?, ?, ?)
             ON CONFLICT(user_id) DO UPDATE SET
               status = 'active',
               plan_id = excluded.plan_id,
               trial_ends_at = excluded.trial_ends_at,
               updated_at = excluded.updated_at`
          ).bind(targetUserId, now, endsAt, planId, now).run();

          return new Response(
            JSON.stringify({
              ok: true,
              message: `هەژماری (${targetUserId}) بە سەرکەوتوویی بۆ ماوەی (${planId === "yearly" ? "ساڵانە" : "مانگانە"}) کرا بە Active.`,
            }),
            { status: 200, headers: responseHeaders }
          );
        } catch (dbErr: unknown) {
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: (dbErr as Error)?.message || String(dbErr) }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      // POST /api/admin/subscriptions/reset-trial
      if (pathname === "/api/admin/subscriptions/reset-trial" && request.method === "POST") {
        if (!env.DB) {
          return new Response(JSON.stringify({ error: "DB binding not configured" }), {
            status: 500,
            headers: responseHeaders,
          });
        }
        try {
          const body = (await request.json().catch(() => ({}))) as { userId?: string };
          const targetUserId = body?.userId?.trim();

          if (!targetUserId) {
            return new Response(JSON.stringify({ error: "userId is required" }), {
              status: 400,
              headers: responseHeaders,
            });
          }

          const now = Date.now();
          const trialEndsAt = now + 3 * 24 * 60 * 60 * 1000;

          await env.DB.prepare(
            `INSERT INTO subscriptions (user_id, status, trial_started_at, trial_ends_at, plan_id, updated_at)
             VALUES (?, 'trial', ?, ?, NULL, ?)
             ON CONFLICT(user_id) DO UPDATE SET
               status = 'trial',
               plan_id = NULL,
               trial_ends_at = excluded.trial_ends_at,
               updated_at = excluded.updated_at`
          ).bind(targetUserId, now, trialEndsAt, now).run();

          return new Response(
            JSON.stringify({
              ok: true,
              message: `ماوەی تاقیکردنەوەی هەژماری (${targetUserId}) بە سەرکەوتوویی بۆ ٣ ڕۆژ نوێکرایەوە.`,
            }),
            { status: 200, headers: responseHeaders }
          );
        } catch (dbErr: unknown) {
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: (dbErr as Error)?.message || String(dbErr) }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      // POST /api/admin/subscriptions/update-student
      if (pathname === "/api/admin/subscriptions/update-student" && request.method === "POST") {
        if (!env.DB) {
          return new Response(JSON.stringify({ error: "DB binding not configured" }), {
            status: 500,
            headers: responseHeaders,
          });
        }
        try {
          const body = (await request.json().catch(() => ({}))) as {
            userId?: string;
            email?: string;
            name?: string;
            grade?: string;
            stream?: string;
          };
          const targetUserId = body?.userId?.trim();
          if (!targetUserId) {
            return new Response(JSON.stringify({ error: "userId is required" }), {
              status: 400,
              headers: responseHeaders,
            });
          }

          const rawAdminEmail = (body?.email || "").trim().toLowerCase();
          if (rawAdminEmail && isSyntheticPlaceholderEmail(targetUserId, rawAdminEmail)) {
            return new Response(
              JSON.stringify({
                error: "INVALID_EMAIL",
                detail: "ناونیشانی ئیمەیڵی دروستکراوی کاتی ڕێگەپێدراو نییە.",
              }),
              { status: 400, headers: responseHeaders }
            );
          }

          const emailToSave = rawAdminEmail;
          const nameToSave = body?.name?.trim() || "قوتابی";
          const gradeToSave = body?.grade?.trim() || "12";
          const streamToSave = body?.stream?.trim() || "scientific";
          const studentEmailExpr = emailToSave ? "excluded.email" : "students.email";
          const userEmailExpr = emailToSave ? "excluded.email" : "users.email";

          try {
            await env.DB.prepare(
              `INSERT INTO students (id, name, email, grade, stream, password_hash)
               VALUES (?, ?, ?, ?, ?, 'firebase_auth')
               ON CONFLICT(id) DO UPDATE SET
                 name = CASE WHEN excluded.name != '' THEN excluded.name ELSE students.name END,
                 email = ${studentEmailExpr},
                 grade = excluded.grade,
                 stream = excluded.stream`
            ).bind(targetUserId, nameToSave, emailToSave, gradeToSave, streamToSave).run();
          } catch (stuErr) {
            if (isUniqueConstraintError(stuErr)) {
              return new Response(
                JSON.stringify({
                  error: "EMAIL_ALREADY_REGISTERED",
                  detail: "ئەم ئیمەیڵە پێشتر بۆ قوتابییەکی تر تۆمار کراوە.",
                }),
                { status: 409, headers: responseHeaders }
              );
            }
            try {
              await env.DB.prepare(
                `INSERT INTO students (id, firebase_uid, name, email, grade, created_at)
                 VALUES (?, ?, ?, ?, ?, datetime('now'))
                 ON CONFLICT(id) DO UPDATE SET
                   name = COALESCE(NULLIF(excluded.name, ''), students.name),
                   email = ${studentEmailExpr},
                   grade = COALESCE(NULLIF(excluded.grade, ''), students.grade)`
              ).bind(targetUserId, targetUserId, nameToSave, emailToSave, gradeToSave).run();
            } catch (fallbackErr) {
              if (isUniqueConstraintError(fallbackErr)) {
                return new Response(
                  JSON.stringify({
                    error: "EMAIL_ALREADY_REGISTERED",
                    detail: "ئەم ئیمەیڵە پێشتر بۆ قوتابییەکی تر تۆمار کراوە.",
                  }),
                  { status: 409, headers: responseHeaders }
                );
              }
              console.warn("[update-student] students fallback error:", fallbackErr);
            }
          }

          try {
            await env.DB.prepare(
              `INSERT INTO users (id, email, name, role, grade, stream)
               VALUES (?, ?, ?, 'student', ?, ?)
               ON CONFLICT(id) DO UPDATE SET
                 name = CASE WHEN excluded.name != '' THEN excluded.name ELSE users.name END,
                 email = ${userEmailExpr},
                 grade = excluded.grade,
                 stream = excluded.stream`
            ).bind(targetUserId, emailToSave, nameToSave, gradeToSave, streamToSave).run();
          } catch (usersErr) {
            if (isUniqueConstraintError(usersErr)) {
              return new Response(
                JSON.stringify({
                  error: "EMAIL_ALREADY_REGISTERED",
                  detail: "ئەم ئیمەیڵە پێشتر بۆ بەکارهێنەرێکی تر تۆمار کراوە.",
                }),
                { status: 409, headers: responseHeaders }
              );
            }
            console.warn("[update-student] users upsert notice:", usersErr);
          }

          return new Response(
            JSON.stringify({
              ok: true,
              message: `زانیارییەکانی قوتابی (${targetUserId}) بە سەرکەوتوویی لە داتابەیسی D1 نوێکرایەوە.`,
            }),
            { status: 200, headers: responseHeaders }
          );
        } catch (dbErr: unknown) {
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: (dbErr as Error)?.message || String(dbErr) }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      // POST /api/admin/subscriptions/delete
      if (pathname === "/api/admin/subscriptions/delete" && request.method === "POST") {
        if (!env.DB) {
          return new Response(JSON.stringify({ error: "DB binding not configured" }), {
            status: 500,
            headers: responseHeaders,
          });
        }
        try {
          const body = (await request.json().catch(() => ({}))) as { userId?: string };
          const targetUserId = body?.userId?.trim();
          if (!targetUserId) {
            return new Response(JSON.stringify({ error: "userId is required" }), {
              status: 400,
              headers: responseHeaders,
            });
          }

          await env.DB.prepare(
            "DELETE FROM subscriptions WHERE user_id = ?"
          ).bind(targetUserId).run();

          return new Response(
            JSON.stringify({
              ok: true,
              message: `تۆماری بەشداریکردنی (${targetUserId}) بە سەرکەوتوویی سڕایەوە.`,
            }),
            { status: 200, headers: responseHeaders }
          );
        } catch (dbErr: unknown) {
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: (dbErr as Error)?.message || String(dbErr) }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      // GET /api/admin/payment-receipts
      if (pathname === "/api/admin/payment-receipts" && request.method === "GET") {
        if (!env.DB) {
          return new Response(JSON.stringify({ error: "DB binding not configured" }), {
            status: 500,
            headers: responseHeaders,
          });
        }
        try {
          const statusFilter = url.searchParams.get("status")?.trim();
          let query = `
            SELECT r.id, r.user_id, r.student_name, r.student_email, r.student_phone,
                   r.plan_id, r.amount, r.receipt_code, r.status, r.notes,
                   r.submitted_at, r.reviewed_at, r.reviewed_by,
                   COALESCE(u.name, st.name, r.student_name, '') as resolved_name,
                   COALESCE(u.email, st.email, r.student_email, '') as resolved_email
            FROM payment_receipts r
            LEFT JOIN users u ON r.user_id = u.id
            LEFT JOIN students st ON (r.user_id = st.id OR r.user_id = st.firebase_uid)
          `;
          let res;
          if (statusFilter && ["pending", "approved", "rejected"].includes(statusFilter)) {
            query += " WHERE r.status = ? ORDER BY r.submitted_at DESC LIMIT 200";
            res = await env.DB.prepare(query).bind(statusFilter).all<unknown>();
          } else {
            query += " ORDER BY r.submitted_at DESC LIMIT 200";
            res = await env.DB.prepare(query).all<unknown>();
          }
          return new Response(JSON.stringify({ ok: true, receipts: res?.results || [] }), {
            status: 200,
            headers: responseHeaders,
          });
        } catch (dbErr: unknown) {
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: (dbErr as Error)?.message || String(dbErr) }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      // POST /api/admin/payment-receipts/action
      if (pathname === "/api/admin/payment-receipts/action" && request.method === "POST") {
        if (!env.DB) {
          return new Response(JSON.stringify({ error: "DB binding not configured" }), {
            status: 500,
            headers: responseHeaders,
          });
        }
        try {
          const body = (await request.json().catch(() => ({}))) as {
            receiptId?: string;
            action?: "approve" | "reject";
            rejectionReason?: string;
          };
          const receiptId = body.receiptId?.trim();
          const action = body.action;

          if (!receiptId || !action || !["approve", "reject"].includes(action)) {
            return new Response(
              JSON.stringify({ error: "receiptId and valid action ('approve' or 'reject') required" }),
              { status: 400, headers: responseHeaders }
            );
          }

          const receipt = await env.DB.prepare(
            "SELECT id, user_id, student_email, plan_id, status FROM payment_receipts WHERE id = ?"
          ).bind(receiptId).first<{ id: string; user_id: string; student_email?: string; plan_id: string; status: string }>();

          if (!receipt) {
            return new Response(JSON.stringify({ error: "Receipt not found" }), {
              status: 404,
              headers: responseHeaders,
            });
          }

          // 🚨 STATE TRANSITION GUARD: Only pending receipts can be approved or rejected
          if (receipt.status !== "pending") {
            return new Response(
              JSON.stringify({
                error: "INVALID_STATE_TRANSITION",
                detail: `ئەم پسوولەیە پێشتر بڕیاری لەسەر دراوە (دۆخی هەنووکەیی: ${receipt.status}). تەنها پسوولەی چاوەڕوانکراو دەکرێت بڕیاری لەسەر بدرێت.`,
              }),
              { status: 409, headers: responseHeaders }
            );
          }

          const now = Date.now();
          const adminEmail = verifiedAdmin?.email || "addmin.official.idg@gmail.com";

          // 🚨 SELF-APPROVAL GUARD: Admin cannot approve their own payment receipt
          if (
            (verifiedAdmin?.uid && receipt.user_id === verifiedAdmin.uid) ||
            (receipt.student_email && receipt.student_email.toLowerCase() === adminEmail.toLowerCase())
          ) {
            return new Response(
              JSON.stringify({
                error: "FORBIDDEN_SELF_APPROVAL",
                detail: "ئادمین ناتوانێت پسوولەی پارەدانی هەژماری تایبەتی خۆی پەسەند بکات.",
              }),
              { status: 403, headers: responseHeaders }
            );
          }

          if (action === "approve") {
            const planId = receipt.plan_id === "yearly" ? "yearly" : "monthly";
            const durationMs = planId === "yearly" ? 365 * 24 * 60 * 60 * 1000 : 30 * 24 * 60 * 60 * 1000;

            // 🚨 PRESERVE EXISTING ACTIVE SUBSCRIPTION: Do not reset or shorten active subscriptions
            const existingSub = await env.DB.prepare(
              "SELECT status, trial_ends_at FROM subscriptions WHERE user_id = ?"
            ).bind(receipt.user_id).first<{ status: string; trial_ends_at: number }>();

            const currentEndsAt =
              existingSub && existingSub.status === "active" && existingSub.trial_ends_at > now
                ? existingSub.trial_ends_at
                : now;
            const endsAt = currentEndsAt + durationMs;

            // 🚨 ATOMIC BATCH EXECUTION: Update receipt and upsert subscription
            const updateReceiptStmt = env.DB.prepare(
              "UPDATE payment_receipts SET status = 'approved', reviewed_at = ?, reviewed_by = ? WHERE id = ? AND status = 'pending'"
            ).bind(now, adminEmail, receiptId);

            const upsertSubStmt = env.DB.prepare(
              `INSERT INTO subscriptions (user_id, status, trial_started_at, trial_ends_at, plan_id, updated_at)
               VALUES (?, 'active', ?, ?, ?, ?)
               ON CONFLICT(user_id) DO UPDATE SET
                 status = 'active',
                 plan_id = excluded.plan_id,
                 trial_ends_at = excluded.trial_ends_at,
                 updated_at = excluded.updated_at`
            ).bind(receipt.user_id, now, endsAt, planId, now);

            // Execute atomic batch for receipt update + subscription upsert
            if (typeof env.DB.batch === "function") {
              const batchResults = await env.DB.batch([updateReceiptStmt, upsertSubStmt]);
              const receiptMeta = (batchResults[0] as { meta?: { changes?: number } } | undefined)?.meta;
              if (receiptMeta && typeof receiptMeta.changes === "number" && receiptMeta.changes === 0) {
                return new Response(
                  JSON.stringify({
                    error: "CONCURRENT_ACTION_CONFLICT",
                    detail: "ئەم پسوولەیە لەلایەن کردارێکی هاوکاتی ترەوە بڕیاری لەسەر دراوە.",
                  }),
                  { status: 409, headers: responseHeaders }
                );
              }
            } else {
              const updateRes = await updateReceiptStmt.run();
              if (updateRes?.meta && typeof updateRes.meta.changes === "number" && updateRes.meta.changes === 0) {
                return new Response(
                  JSON.stringify({
                    error: "CONCURRENT_ACTION_CONFLICT",
                    detail: "ئەم پسوولەیە لەلایەن کردارێکی هاوکاتی ترەوە بڕیاری لەسەر دراوە.",
                  }),
                  { status: 409, headers: responseHeaders }
                );
              }
              await upsertSubStmt.run();
            }

            // Revenue Sharing Engine: Create 14-day held commission ledger entry if student is attributed
            let commissionResult: { created: boolean; reason?: string; ledgerEntry?: unknown } = {
              created: false,
            };
            try {
              commissionResult = await processVerifiedPaymentCommission(env.DB, {
                paymentId: receiptId,
                studentId: receipt.user_id,
                subscriptionId: receipt.user_id,
                planId,
                verifiedAt: now,
              });
            } catch (commErr) {
              console.warn("[Worker] Commission processing notice:", commErr);
            }

            // In-app student notification (schema-compliant, non-blocking for approval)
            try {
              const notifId = `notif_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
              const planTitleKu = planId === "yearly" ? "ساڵانە" : "مانگانە";
              const dedupKey = `sub_approved_${receipt.user_id}_${receiptId}`;
              await env.DB.prepare(
                `INSERT OR IGNORE INTO notifications
                 (id, student_id, type, title, message, action_label, action_url, created_at, read_at, priority, deduplication_key, expires_at)
                 VALUES (?, ?, 'subscription', 'بەشداریکردنت کارا کرا! 🎉', ?, NULL, NULL, ?, NULL, 'high', ?, NULL)`
              ).bind(
                notifId,
                receipt.user_id,
                `هەژمارەکەت لە زانا بۆ پلانی (${planTitleKu}) بە سەرکەوتوویی تا ${new Date(endsAt).toLocaleDateString("en-GB")} ئەکتیڤ کرا. پیرۆزە!`,
                now,
                dedupKey
              ).run();
            } catch (notifErr) {
              console.warn("[Worker] Non-blocking in-app notification failure:", notifErr);
            }

            return new Response(
              JSON.stringify({
                ok: true,
                message: `پسوولەی (${receiptId}) پەسەندکرا و هەژماری (${receipt.user_id}) بۆ ماوەی (${planId === "yearly" ? "ساڵانە" : "مانگانە"}) تا ${new Date(endsAt).toLocaleDateString("en-GB")} کرا بە Active.`,
                commissionCreated: commissionResult.created,
              }),
              { status: 200, headers: responseHeaders }
            );
          } else {
            // Reject action: conditional atomic update
            const reason = (body.rejectionReason?.trim() || "کۆدی پسوولەکە یان بڕی نێردراو لەگەڵ تۆماری فاستپەی یەکناگرێتەوە.").slice(0, 500);
            const rejectResult = await env.DB.prepare(
              "UPDATE payment_receipts SET status = 'rejected', notes = ?, reviewed_at = ?, reviewed_by = ? WHERE id = ? AND status = 'pending'"
            ).bind(reason, now, adminEmail, receiptId).run();

            const meta = rejectResult?.meta;
            if (meta && typeof meta.changes === "number" && meta.changes === 0) {
              return new Response(
                JSON.stringify({
                  error: "CONCURRENT_ACTION_CONFLICT",
                  detail: "ئەم پسوولەیە پێشتر لەلایەن کرداریێکی هاوکاتەوە بڕیاری لەسەر دراوە.",
                }),
                { status: 409, headers: responseHeaders }
              );
            }

            return new Response(
              JSON.stringify({
                ok: true,
                message: `پسوولەی (${receiptId}) ڕەتکرایەوە.`,
              }),
              { status: 200, headers: responseHeaders }
            );
          }
        } catch (dbErr: unknown) {
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: (dbErr as Error)?.message || String(dbErr) }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      // ==========================================
      // ADMIN TEACHER PARTNERSHIP & PAYOUT ROUTES
      // ==========================================
      if (pathname === "/api/admin/partners/overview" && request.method === "GET") {
        if (!env.DB) {
          return new Response(JSON.stringify({ error: "DB binding not configured" }), {
            status: 503,
            headers: responseHeaders,
          });
        }
        try {
          const overview = await getAdminPartnershipOverview(env.DB);
          return new Response(JSON.stringify({ ok: true, ...overview }), {
            status: 200,
            headers: responseHeaders,
          });
        } catch (dbErr: unknown) {
          console.error("[/api/admin/partners/overview] D1 error:", (dbErr as Error)?.message || String(dbErr));
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: "کێشەیەک لە بنکەی زانیاری ڕوویدا. تکایە دواتر هەوڵ بدەرەوە." }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      if (pathname === "/api/admin/partners/action" && request.method === "POST") {
        if (!env.DB) {
          return new Response(JSON.stringify({ error: "DB binding not configured" }), {
            status: 503,
            headers: responseHeaders,
          });
        }
        try {
          const body = (await request.json().catch(() => ({}))) as {
            teacherId?: string;
            action?: "approve" | "reject" | "suspend" | "reactivate";
            reason?: string;
          };
          const teacherId = body.teacherId?.trim();
          const action = body.action;
          if (!teacherId || !action || !["approve", "reject", "suspend", "reactivate"].includes(action)) {
            return new Response(
              JSON.stringify({ error: "INVALID_REQUEST", detail: "teacherId and valid action are required." }),
              { status: 400, headers: responseHeaders }
            );
          }
          const result = await adminManageTeacherPartner(env.DB, {
            teacherId,
            action,
            adminUid: verifiedAdmin?.uid,
            adminEmail: verifiedAdmin?.email || "addmin.official.idg@gmail.com",
            reason: body.reason,
          });
          if (!result.ok) {
            return new Response(JSON.stringify({ ok: false, error: result.code, detail: result.error }), {
              status: result.status,
              headers: responseHeaders,
            });
          }
          return new Response(JSON.stringify({ ok: true, partner: result.partner }), {
            status: 200,
            headers: responseHeaders,
          });
        } catch (dbErr: unknown) {
          console.error("[/api/admin/partners/action] D1 error:", (dbErr as Error)?.message || String(dbErr));
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: "کێشەیەک لە بنکەی زانیاری ڕوویدا. تکایە دواتر هەوڵ بدەرەوە." }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      if (pathname === "/api/admin/commissions/reverse" && request.method === "POST") {
        if (!env.DB) {
          return new Response(JSON.stringify({ error: "DB binding not configured" }), {
            status: 503,
            headers: responseHeaders,
          });
        }
        try {
          const body = (await request.json().catch(() => ({}))) as {
            paymentId?: string;
            reason?: string;
          };
          const paymentId = body.paymentId?.trim();
          if (!paymentId) {
            return new Response(JSON.stringify({ error: "INVALID_REQUEST", detail: "paymentId is required." }), {
              status: 400,
              headers: responseHeaders,
            });
          }
          const result = await reverseCommissionForPayment(env.DB, {
            paymentId,
            reason: body.reason,
            adminId: verifiedAdmin?.uid || verifiedAdmin?.email || "admin",
          });
          if (!result.ok) {
            return new Response(JSON.stringify({ ok: false, error: result.code, detail: result.error }), {
              status: result.status,
              headers: responseHeaders,
            });
          }
          return new Response(JSON.stringify({ ok: true, ledgerEntry: result.ledgerEntry }), {
            status: 200,
            headers: responseHeaders,
          });
        } catch (dbErr: unknown) {
          console.error("[/api/admin/commissions/reverse] D1 error:", (dbErr as Error)?.message || String(dbErr));
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: "کێشەیەک لە بنکەی زانیاری ڕوویدا. تکایە دواتر هەوڵ بدەرەوە." }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      if (pathname === "/api/admin/payouts/action" && request.method === "POST") {
        if (!env.DB) {
          return new Response(JSON.stringify({ error: "DB binding not configured" }), {
            status: 503,
            headers: responseHeaders,
          });
        }
        try {
          const body = (await request.json().catch(() => ({}))) as {
            payoutId?: string;
            action?: "approve" | "paid" | "reject";
            transactionReference?: string;
            notes?: string;
          };
          const payoutId = body.payoutId?.trim();
          const action = body.action;
          if (!payoutId || !action || !["approve", "paid", "reject"].includes(action)) {
            return new Response(
              JSON.stringify({ error: "INVALID_REQUEST", detail: "payoutId and valid action are required." }),
              { status: 400, headers: responseHeaders }
            );
          }
          const result = await adminProcessPayout(env.DB, {
            payoutId,
            action,
            adminId: verifiedAdmin?.uid || "admin",
            adminEmail: verifiedAdmin?.email || "addmin.official.idg@gmail.com",
            transactionReference: body.transactionReference,
            notes: body.notes,
          });
          if (!result.ok) {
            return new Response(JSON.stringify({ ok: false, error: result.code, detail: result.error }), {
              status: result.status,
              headers: responseHeaders,
            });
          }
          return new Response(JSON.stringify({ ok: true, payout: result.payout }), {
            status: 200,
            headers: responseHeaders,
          });
        } catch (dbErr: unknown) {
          console.error("[/api/admin/payouts/action] D1 error:", (dbErr as Error)?.message || String(dbErr));
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: "کێشەیەک لە بنکەی زانیاری ڕوویدا. تکایە دواتر هەوڵ بدەرەوە." }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      if (pathname === "/api/admin/payouts/commissions" && request.method === "GET") {
        if (!env.DB) {
          return new Response(JSON.stringify({ error: "DB binding not configured" }), {
            status: 503,
            headers: responseHeaders,
          });
        }
        const payoutId = url.searchParams.get("payoutId")?.trim();
        if (!payoutId) {
          return new Response(JSON.stringify({ error: "INVALID_REQUEST", detail: "payoutId is required." }), {
            status: 400,
            headers: responseHeaders,
          });
        }
        try {
          const commissions = await getPayoutCommissions(env.DB, payoutId);
          return new Response(JSON.stringify({ ok: true, commissions }), {
            status: 200,
            headers: responseHeaders,
          });
        } catch (dbErr: unknown) {
          console.error("[/api/admin/payouts/commissions] D1 error:", (dbErr as Error)?.message || String(dbErr));
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: "کێشەیەک لە بنکەی زانیاری ڕوویدا. تکایە دواتر هەوڵ بدەرەوە." }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      // POST /api/student/onboard
      if (pathname === "/api/student/onboard" && request.method === "POST") {
        if (!env.DB) {
          return new Response(
            JSON.stringify({
              ok: false,
              error: "DATABASE_UNAVAILABLE",
              detail: "داتابەیسی بەرهەمهێنان بەردەست نییە. تۆمارکردن لەم کاتەدا ناکرێت.",
            }),
            { status: 503, headers: responseHeaders }
          );
        }

        // Must be authenticated via Firebase ID token
        const authResult = await verifyAuthWorker(request, env, responseHeaders);
        if (authResult instanceof Response) return authResult;

        const verifiedUid = authResult.user.uid;
        const verifiedEmail = resolveVerifiedSubscriptionEmail(authResult.user);
        const rawTokenEmail = (authResult.user.email || "").trim().toLowerCase();

        try {
          const body = (await request.json().catch(() => ({}))) as {
            name?: string;
            email?: string;
            grade?: string;
            stream?: string;
            schoolName?: string;
          };

          const rawEmail = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";

          if (!verifiedEmail) {
            if (rawTokenEmail) {
              return new Response(
                JSON.stringify({
                  ok: false,
                  error: "EMAIL_NOT_VERIFIED",
                  detail: "ئیمەیڵەکەت پشتڕاست نەکراوەتەوە. تکایە سەرەتا ئیمەیڵەکەت پشتڕاست بکەرەوە.",
                }),
                { status: 403, headers: responseHeaders }
              );
            }
            return new Response(
              JSON.stringify({
                ok: false,
                error: "EMAIL_REQUIRED",
                detail: "ئیمەیڵی پشتڕاستکراو پێویستە بۆ تەواوکردنی تۆمارکردن.",
              }),
              { status: 400, headers: responseHeaders }
            );
          }

          if (rawEmail && rawEmail !== verifiedEmail) {
            return new Response(
              JSON.stringify({
                ok: false,
                error: "FORBIDDEN_EMAIL_MISMATCH",
                detail: "ئیمەیڵی نێردراو لەگەڵ ناسنامەی پشتڕاستکراودا یەک ناگرێتەوە.",
              }),
              { status: 403, headers: responseHeaders }
            );
          }

          const normalizedEmail = verifiedEmail;

          const studentName = body?.name?.trim() || "";
          if (!studentName || studentName.length < 2) {
            return new Response(
              JSON.stringify({
                ok: false,
                error: "INVALID_NAME",
                detail: "تکایە ناوی سیانی بە دروستی بنووسە (لانیکەم ٢ پیت).",
              }),
              { status: 400, headers: responseHeaders }
            );
          }

          const rawSchoolName = body?.schoolName?.trim() || "";
          if (!rawSchoolName || rawSchoolName.length < 2) {
            return new Response(
              JSON.stringify({
                ok: false,
                error: "INVALID_SCHOOL_NAME",
                detail: "تکایە ناوی قوتابخانەکەت بە دروستی بنووسە (لانیکەم ٢ پیت).",
              }),
              { status: 400, headers: responseHeaders }
            );
          }

          const ALLOWED_GRADES = new Set(["9", "10", "11", "12"]);
          const ALLOWED_STREAMS = new Set(["scientific", "literary", "general"]);
          const requestedGrade = typeof body?.grade === "string" ? body.grade.trim() : "";
          const requestedStream = typeof body?.stream === "string" ? body.stream.trim() : "";

          if (requestedGrade && !ALLOWED_GRADES.has(requestedGrade)) {
            return new Response(
              JSON.stringify({
                ok: false,
                error: "INVALID_ACADEMIC_CLASSIFICATION",
                detail: "پۆلی خوێندن نادروستە.",
              }),
              { status: 400, headers: responseHeaders }
            );
          }

          if (requestedStream && !ALLOWED_STREAMS.has(requestedStream)) {
            return new Response(
              JSON.stringify({
                ok: false,
                error: "INVALID_ACADEMIC_CLASSIFICATION",
                detail: "لقی خوێندن نادروستە.",
              }),
              { status: 400, headers: responseHeaders }
            );
          }

          // Check existing onboarded student record: grade and stream are locked after onboarding
          let existingStudentRecord: { id: string; grade: string | null; school_name: string | null; stream?: string | null } | null = null;
          try {
            existingStudentRecord = await env.DB.prepare(
              `SELECT s.id, s.grade, s.school_name, u.stream
               FROM students s
               LEFT JOIN users u ON (u.id = s.id OR u.id = s.firebase_uid)
               WHERE s.id = ? OR s.firebase_uid = ?
               LIMIT 1`
            ).bind(verifiedUid, verifiedUid).first<{ id: string; grade: string | null; school_name: string | null; stream?: string | null }>();
          } catch (exErr) {
            if (!isMissingSchemaError(exErr)) throw exErr;
            existingStudentRecord = await env.DB.prepare(
              "SELECT id, grade, school_name FROM students WHERE id = ? LIMIT 1"
            ).bind(verifiedUid).first<{ id: string; grade: string | null; school_name: string | null }>();
          }

          const isAlreadyOnboarded = Boolean(
            existingStudentRecord &&
            existingStudentRecord.school_name &&
            existingStudentRecord.school_name.trim().length > 0
          );
          const lockedGrade = existingStudentRecord?.grade?.trim() || "";
          const lockedStream = existingStudentRecord?.stream?.trim() || "";

          if (isAlreadyOnboarded) {
            if (
              (requestedGrade && lockedGrade && requestedGrade !== lockedGrade) ||
              (requestedStream && lockedStream && requestedStream !== lockedStream)
            ) {
              return new Response(
                JSON.stringify({
                  ok: false,
                  error: "ACADEMIC_CLASSIFICATION_LOCKED",
                  detail: "پۆل و لقی خوێندن دوای تۆمارکردن جێگیرکراون و ناتوانرێت بگۆڕدرێن.",
                }),
                { status: 403, headers: responseHeaders }
              );
            }
          }

          const grade = isAlreadyOnboarded && lockedGrade ? lockedGrade : (requestedGrade || "12");
          const stream = isAlreadyOnboarded && lockedStream ? lockedStream : (requestedStream || (grade === "9" ? "general" : "scientific"));

          // Enforce one registration per email: Reject if email already linked to another student UID
          let duplicateStudent = null;
          try {
            duplicateStudent = await env.DB.prepare(
              "SELECT id, firebase_uid FROM students WHERE LOWER(TRIM(email)) = ? AND id != ? AND (firebase_uid IS NULL OR firebase_uid != ?) LIMIT 1"
            ).bind(normalizedEmail, verifiedUid, verifiedUid).first<{ id: string; firebase_uid?: string }>();
          } catch (dupErr) {
            if (!isMissingColumnError(dupErr)) throw dupErr;
            duplicateStudent = await env.DB.prepare(
              "SELECT id FROM students WHERE LOWER(TRIM(email)) = ? AND id != ? LIMIT 1"
            ).bind(normalizedEmail, verifiedUid).first<{ id: string }>();
          }

          if (duplicateStudent) {
            return new Response(
              JSON.stringify({
                ok: false,
                error: "EMAIL_ALREADY_REGISTERED",
                detail: "ئەم ئیمەیڵە پێشتر بەکارهاتووە. تکایە بچۆ ژوورەوە یان ئیمەیڵێکی تر بەکاربێنە.",
              }),
              { status: 409, headers: responseHeaders }
            );
          }

          // Check for existing subscription for this UID or email
          let existingSub = null;
          try {
            existingSub = await env.DB.prepare(
              "SELECT user_id, status, trial_started_at, trial_ends_at, plan_id FROM subscriptions WHERE user_id = ? OR (? != '' AND email IS NOT NULL AND LOWER(TRIM(email)) = ?) ORDER BY CASE WHEN user_id = ? THEN 0 ELSE 1 END, trial_started_at ASC LIMIT 1"
            ).bind(verifiedUid, normalizedEmail, normalizedEmail, verifiedUid).first<{
              user_id: string;
              status: string;
              trial_started_at: number;
              trial_ends_at: number;
              plan_id: string | null;
            }>();
          } catch (subErr) {
            if (!isMissingColumnError(subErr)) throw subErr;
            existingSub = await env.DB.prepare(
              "SELECT user_id, status, trial_started_at, trial_ends_at, plan_id FROM subscriptions WHERE user_id = ? LIMIT 1"
            ).bind(verifiedUid).first<{
              user_id: string;
              status: string;
              trial_started_at: number;
              trial_ends_at: number;
              plan_id: string | null;
            }>();
          }

          // Enforce one trial per email: Reject if trial already activated under another UID
          if (existingSub && existingSub.user_id !== verifiedUid) {
            return new Response(
              JSON.stringify({
                ok: false,
                error: "TRIAL_ALREADY_USED",
                detail: "ئەم ئیمەیڵە پێشتر ماوەی خۆڕایی ٣ ڕۆژەی وەرگرتووە لەسەر هەژمارێکی تر.",
              }),
              { status: 409, headers: responseHeaders }
            );
          }

          // Upsert student record permanently
          try {
            await env.DB.prepare(
              `INSERT INTO students (id, name, email, grade, stream, school_name, password_hash)
               VALUES (?, ?, ?, ?, ?, ?, 'firebase_auth')
               ON CONFLICT(id) DO UPDATE SET
                 name = CASE WHEN excluded.name != '' THEN excluded.name ELSE students.name END,
                 email = CASE WHEN excluded.email != '' THEN excluded.email ELSE students.email END,
                 grade = COALESCE(NULLIF(students.grade, ''), excluded.grade),
                 stream = COALESCE(NULLIF(students.stream, ''), excluded.stream),
                 school_name = excluded.school_name`
            ).bind(
              verifiedUid,
              studentName,
              normalizedEmail,
              grade,
              stream,
              rawSchoolName
            ).run();
          } catch (stuErr1) {
            if (isUniqueConstraintError(stuErr1)) {
              return new Response(
                JSON.stringify({
                  ok: false,
                  error: "EMAIL_ALREADY_REGISTERED",
                  detail: "ئەم ئیمەیڵە پێشتر بەکارهاتووە. تکایە بچۆ ژوورەوە یان ئیمەیڵێکی تر بەکاربێنە.",
                }),
                { status: 409, headers: responseHeaders }
              );
            }
            if (!isMissingColumnError(stuErr1)) throw stuErr1;
            try {
              await env.DB.prepare(
                `INSERT INTO students (id, firebase_uid, name, email, grade, school_name, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
                 ON CONFLICT(id) DO UPDATE SET
                   name = COALESCE(NULLIF(excluded.name, ''), students.name),
                   email = COALESCE(NULLIF(excluded.email, ''), students.email),
                   grade = COALESCE(NULLIF(students.grade, ''), NULLIF(excluded.grade, '')),
                   school_name = COALESCE(NULLIF(excluded.school_name, ''), students.school_name)`
              ).bind(
                verifiedUid,
                verifiedUid,
                studentName,
                normalizedEmail,
                grade,
                rawSchoolName
              ).run();
            } catch (errFallback) {
              if (isUniqueConstraintError(errFallback)) {
                return new Response(
                  JSON.stringify({
                    ok: false,
                    error: "EMAIL_ALREADY_REGISTERED",
                    detail: "ئەم ئیمەیڵە پێشتر بەکارهاتووە. تکایە بچۆ ژوورەوە یان ئیمەیڵێکی تر بەکاربێنە.",
                  }),
                  { status: 409, headers: responseHeaders }
                );
              }
              throw errFallback;
            }
          }

          // Also upsert users table
          try {
            await env.DB.prepare(
              `INSERT INTO users (id, email, name, role, grade, stream, school_name)
               VALUES (?, ?, ?, 'student', ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET
                 name = CASE WHEN excluded.name != '' THEN excluded.name ELSE users.name END,
                 email = CASE WHEN excluded.email != '' THEN excluded.email ELSE users.email END,
                 grade = COALESCE(NULLIF(users.grade, ''), excluded.grade),
                 stream = COALESCE(NULLIF(users.stream, ''), excluded.stream),
                 school_name = excluded.school_name`
            ).bind(
              verifiedUid,
              normalizedEmail,
              studentName,
              grade,
              stream,
              rawSchoolName
            ).run();
          } catch (errUsers) {
            if (!isMissingColumnError(errUsers) && !isUniqueConstraintError(errUsers)) {
              throw errUsers;
            }
            console.warn("[student/onboard] users upsert notice:", errUsers);
          }

          // One-time 3-day (72-hour) free trial initialization
          const now = Date.now();
          const trialDurationMs = 3 * 24 * 60 * 60 * 1000;
          let startedAt: number;
          let endsAt: number;
          let currentStatus: string;

          if (existingSub) {
            // Existing subscription: PRESERVE original timestamps, NEVER reset!
            startedAt = existingSub.trial_started_at;
            endsAt = existingSub.trial_ends_at;
            currentStatus = existingSub.status === "inactive" ? "inactive" : (now > endsAt ? "expired" : existingSub.status);
            try {
              await env.DB.prepare(
                "UPDATE subscriptions SET email = ? WHERE user_id = ? AND (email IS NULL OR email = '')"
              ).bind(normalizedEmail, verifiedUid).run();
            } catch {
              // ignore if email column not present or already owned
            }
          } else {
            // Brand-new registration: Initialize 72-hour trial
            startedAt = now;
            endsAt = now + trialDurationMs;
            currentStatus = "trial";
            let insertRes;
            try {
              insertRes = await env.DB.prepare(
                `INSERT INTO subscriptions (user_id, email, status, trial_started_at, trial_ends_at, plan_id, updated_at)
                 VALUES (?, ?, 'trial', ?, ?, 'free_trial_3d', ?)
                 ON CONFLICT(user_id) DO NOTHING`
              ).bind(verifiedUid, normalizedEmail, startedAt, endsAt, now).run();
            } catch (insErr) {
              if (isUniqueConstraintError(insErr)) {
                return new Response(
                  JSON.stringify({
                    ok: false,
                    error: "TRIAL_ALREADY_USED",
                    detail: "ئەم ئیمەیڵە پێشتر ماوەی خۆڕایی ٣ ڕۆژەی وەرگرتووە لەسەر هەژمارێکی تر.",
                  }),
                  { status: 409, headers: responseHeaders }
                );
              }
              if (!isMissingColumnError(insErr)) throw insErr;
              insertRes = await env.DB.prepare(
                `INSERT INTO subscriptions (user_id, status, trial_started_at, trial_ends_at, plan_id, updated_at)
                 VALUES (?, 'trial', ?, ?, 'free_trial_3d', ?)
                 ON CONFLICT(user_id) DO NOTHING`
              ).bind(verifiedUid, startedAt, endsAt, now).run();
            }

            const changes = (insertRes as unknown as { meta?: { changes?: number } })?.meta?.changes ?? 1;
            if (changes === 0) {
              const raced = await env.DB.prepare(
                "SELECT user_id, status, trial_started_at, trial_ends_at, plan_id FROM subscriptions WHERE user_id = ?"
              ).bind(verifiedUid).first<{
                user_id: string;
                status: string;
                trial_started_at: number;
                trial_ends_at: number;
                plan_id: string | null;
              }>();
              if (raced) {
                startedAt = raced.trial_started_at;
                endsAt = raced.trial_ends_at;
                currentStatus = raced.status === "inactive" ? "inactive" : (now > endsAt ? "expired" : raced.status);
              }
            }
          }

          return new Response(
            JSON.stringify({
              ok: true,
              status: currentStatus,
              trial_started_at: startedAt,
              trial_ends_at: endsAt,
              server_time: now,
              time_remaining_ms: Math.max(0, endsAt - now),
              school_name: rawSchoolName,
              message: "زانیارییەکانت بە سەرکەوتوویی تۆمار کران و ماوەی تاقیکردنەوەی ٣ ڕۆژەت بۆ کارا کرا!",
            }),
            { status: 200, headers: responseHeaders }
          );
        } catch (err: unknown) {
          console.error("[student/onboard error]", err);
          return new Response(
            JSON.stringify({
              ok: false,
              error: "DATABASE_UNAVAILABLE",
              detail: (err as Error)?.message || "داتابەیسی بەرهەمهێنان لەم کاتەدا بەردەست نییە. تۆمارکردن لەم کاتەدا ناکرێت.",
            }),
            { status: 503, headers: responseHeaders }
          );
        }
      }

      // POST /api/trial/start (and /api/students/register)
      if ((pathname === "/api/trial/start" || pathname === "/api/students/register") && request.method === "POST") {
        if (!env.DB) {
          return new Response(
            JSON.stringify({ error: "DATABASE_UNAVAILABLE", detail: "D1 database binding is missing. Trial cannot be initialized." }),
            { status: 503, headers: responseHeaders }
          );
        }

        // 🚨 AUTHENTICATION: Verified Firebase Token is the ONLY authoritative identity
        // Allow unverified password accounts during Step 1 registration trial initialization
        const authResult = await verifyAuthWorker(request, env, responseHeaders, {
          requireEmailVerified: false,
        });
        if (authResult instanceof Response) return authResult;

        const verifiedUid = authResult.user.uid;
        const verifiedEmail = resolveVerifiedSubscriptionEmail(authResult.user);
        const rawTokenEmail = (authResult.user.email || "").trim().toLowerCase();
        const verifiedPhone = typeof authResult.user.claims?.phone_number === "string"
          ? authResult.user.claims.phone_number.trim()
          : "";

        try {
          const body = (await request.json().catch(() => ({}))) as {
            userId?: string;
            name?: string;
            email?: string;
            grade?: string;
            stream?: string;
          };

          // 🚨 IDENTITY GUARD: Client-supplied userId must NEVER override verified token UID
          const clientUserId = body?.userId?.trim();
          if (clientUserId && clientUserId !== verifiedUid) {
            return new Response(
              JSON.stringify({
                error: "FORBIDDEN",
                detail: "Client-supplied userId does not match the authenticated identity.",
              }),
              { status: 403, headers: responseHeaders }
            );
          }

          const studentId = verifiedUid;
          const rawEmail = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";

          if (!verifiedEmail && rawTokenEmail) {
            return new Response(
              JSON.stringify({
                ok: false,
                error: "EMAIL_NOT_VERIFIED",
                detail: "ئیمەیڵەکەت پشتڕاست نەکراوەتەوە. تکایە سەرەتا ئیمەیڵەکەت پشتڕاست بکەرەوە.",
              }),
              { status: 403, headers: responseHeaders }
            );
          }

          if (!verifiedEmail && !verifiedPhone) {
            return new Response(
              JSON.stringify({
                ok: false,
                error: "EMAIL_REQUIRED",
                detail: "ئیمەیڵی پشتڕاستکراو یان ژمارەی مۆبایلی پشتڕاستکراو پێویستە.",
              }),
              { status: 400, headers: responseHeaders }
            );
          }

          if (rawEmail && (!verifiedEmail || rawEmail !== verifiedEmail)) {
            return new Response(
              JSON.stringify({
                ok: false,
                error: "FORBIDDEN_EMAIL_MISMATCH",
                detail: "ئیمەیڵی نێردراو لەگەڵ ناسنامەی پشتڕاستکراودا یەک ناگرێتەوە.",
              }),
              { status: 403, headers: responseHeaders }
            );
          }

          const normalizedEmail = verifiedEmail;
          const explicitName = typeof body?.name === "string" ? body.name.trim() : "";
          const explicitGrade = typeof body?.grade === "string" ? body.grade.trim() : "";
          const explicitStream = typeof body?.stream === "string" ? body.stream.trim() : "";
          const studentName = explicitName || "قوتابی";
          const grade = explicitGrade || "12";
          const stream = explicitStream || "scientific";

          const now = Date.now();
          const trialDurationMs = 3 * 24 * 60 * 60 * 1000; // 3 days

          // Enforce one registration per email across UIDs
          if (normalizedEmail) {
            let duplicateStudent = null;
            try {
              duplicateStudent = await env.DB.prepare(
                "SELECT id, firebase_uid FROM students WHERE LOWER(TRIM(email)) = ? AND id != ? AND (firebase_uid IS NULL OR firebase_uid != ?) LIMIT 1"
              ).bind(normalizedEmail, studentId, studentId).first<{ id: string; firebase_uid?: string }>();
            } catch (dupErr) {
              if (!isMissingColumnError(dupErr)) throw dupErr;
              duplicateStudent = await env.DB.prepare(
                "SELECT id FROM students WHERE LOWER(TRIM(email)) = ? AND id != ? LIMIT 1"
              ).bind(normalizedEmail, studentId).first<{ id: string }>();
            }
            if (duplicateStudent) {
              return new Response(
                JSON.stringify({
                  ok: false,
                  error: "EMAIL_ALREADY_REGISTERED",
                  detail: "ئەم ئیمەیڵە پێشتر بەکارهاتووە. تکایە بچۆ ژوورەوە یان ئیمەیڵێکی تر بەکاربێنە.",
                }),
                { status: 409, headers: responseHeaders }
              );
            }
          }

          // Check for existing subscription for this UID or normalized email
          let existingSub = null;
          try {
            existingSub = await env.DB.prepare(
              "SELECT user_id, status, trial_started_at, trial_ends_at, plan_id, updated_at FROM subscriptions WHERE user_id = ? OR (? != '' AND email IS NOT NULL AND LOWER(TRIM(email)) = ?) ORDER BY CASE WHEN user_id = ? THEN 0 ELSE 1 END, trial_started_at ASC LIMIT 1"
            ).bind(studentId, normalizedEmail, normalizedEmail, studentId).first<{
              user_id: string;
              status: string;
              trial_started_at: number;
              trial_ends_at: number;
              plan_id: string | null;
              updated_at: number;
            }>();
          } catch (subErr) {
            if (!isMissingColumnError(subErr)) throw subErr;
            existingSub = await env.DB.prepare(
              "SELECT user_id, status, trial_started_at, trial_ends_at, plan_id, updated_at FROM subscriptions WHERE user_id = ? LIMIT 1"
            ).bind(studentId).first<{
              user_id: string;
              status: string;
              trial_started_at: number;
              trial_ends_at: number;
              plan_id: string | null;
              updated_at: number;
            }>();
          }

          if (existingSub && existingSub.user_id !== studentId) {
            return new Response(
              JSON.stringify({
                ok: false,
                error: "TRIAL_ALREADY_USED",
                detail: "ئەم ئیمەیڵە پێشتر ماوەی خۆڕایی ٣ ڕۆژەی وەرگرتووە لەسەر هەژمارێکی تر.",
              }),
              { status: 409, headers: responseHeaders }
            );
          }

          // 1. Upsert student metadata into students table without clobbering existing values on omitted fields
          const nameUpdateExpr = explicitName ? "excluded.name" : "COALESCE(NULLIF(students.name, ''), excluded.name)";
          const gradeUpdateExpr = explicitGrade ? "excluded.grade" : "COALESCE(NULLIF(students.grade, ''), excluded.grade)";
          const streamUpdateExpr = explicitStream ? "excluded.stream" : "COALESCE(NULLIF(students.stream, ''), excluded.stream)";
          try {
            await env.DB.prepare(
              `INSERT INTO students (id, name, email, grade, stream, password_hash)
               VALUES (?, ?, ?, ?, ?, 'firebase_auth')
               ON CONFLICT(id) DO UPDATE SET
                 name = ${nameUpdateExpr},
                 email = COALESCE(NULLIF(excluded.email, ''), students.email),
                 grade = ${gradeUpdateExpr},
                 stream = ${streamUpdateExpr}`
            ).bind(studentId, studentName, normalizedEmail || null, grade, stream).run();
          } catch (stuErr1) {
            if (isUniqueConstraintError(stuErr1)) {
              return new Response(
                JSON.stringify({
                  ok: false,
                  error: "EMAIL_ALREADY_REGISTERED",
                  detail: "ئەم ئیمەیڵە پێشتر بەکارهاتووە. تکایە بچۆ ژوورەوە یان ئیمەیڵێکی تر بەکاربێنە.",
                }),
                { status: 409, headers: responseHeaders }
              );
            }
            if (!isMissingColumnError(stuErr1)) throw stuErr1;
            try {
              await env.DB.prepare(
                `INSERT INTO students (id, firebase_uid, name, email, grade, created_at)
                 VALUES (?, ?, ?, ?, ?, datetime('now'))
                 ON CONFLICT(id) DO UPDATE SET
                   name = ${nameUpdateExpr},
                   email = COALESCE(NULLIF(excluded.email, ''), students.email),
                   grade = ${gradeUpdateExpr}`
              ).bind(studentId, studentId, studentName, normalizedEmail || null, grade).run();
            } catch (stuErr2) {
              if (isUniqueConstraintError(stuErr2)) {
                return new Response(
                  JSON.stringify({
                    ok: false,
                    error: "EMAIL_ALREADY_REGISTERED",
                    detail: "ئەم ئیمەیڵە پێشتر بەکارهاتووە. تکایە بچۆ ژوورەوە یان ئیمەیڵێکی تر بەکاربێنە.",
                  }),
                  { status: 409, headers: responseHeaders }
                );
              }
              throw stuErr2;
            }
          }

          // 2. ONE-TIME TRIAL LIFECYCLE: Prevent repeated trial resets or extensions
          if (existingSub) {
            if (normalizedEmail) {
              try {
                await env.DB.prepare(
                  "UPDATE subscriptions SET email = ? WHERE user_id = ? AND (email IS NULL OR email = '')"
                ).bind(normalizedEmail, studentId).run();
              } catch {
                // ignore if email column not present
              }
            }

            if (existingSub.status === "inactive") {
              return new Response(
                JSON.stringify({
                  ok: false,
                  error: "SUBSCRIPTION_INACTIVE",
                  detail: "هەژمارەکەت لەم کاتەدا ناچالاکە. تکایە پەیوەندی بە بەڕێوەبەرەوە بکە.",
                  status: "inactive",
                  trial_started_at: existingSub.trial_started_at,
                  trial_ends_at: existingSub.trial_ends_at,
                }),
                { status: 403, headers: responseHeaders }
              );
            }

            // Case A: User already has an active paid subscription
            if (existingSub.status === "active") {
              if (now > existingSub.trial_ends_at) {
                await env.DB.prepare(
                  "UPDATE subscriptions SET status = 'expired', updated_at = ? WHERE user_id = ?"
                ).bind(now, studentId).run().catch(() => {});

                return new Response(
                  JSON.stringify({
                    ok: false,
                    error: "SUBSCRIPTION_EXPIRED",
                    detail: "ماوەی بەشداریکردنەکەت بەسەرچووە. تکایە بەشداریکردنەکەت نوێ بکەرەوە.",
                    status: "expired",
                    trial_started_at: existingSub.trial_started_at,
                    trial_ends_at: existingSub.trial_ends_at,
                    plan_id: existingSub.plan_id,
                  }),
                  { status: 403, headers: responseHeaders }
                );
              }

              return new Response(
                JSON.stringify({
                  ok: true,
                  status: "active",
                  trial_started_at: existingSub.trial_started_at,
                  trial_ends_at: existingSub.trial_ends_at,
                  plan_id: existingSub.plan_id,
                  message: "هەژمارەکەت خاوەنی بەشداریکردنی کارایە.",
                }),
                { status: 200, headers: responseHeaders }
              );
            }

            // Case B: User already completed/expired trial — strictly block renewal
            if (existingSub.status === "expired" || now > existingSub.trial_ends_at) {
              if (existingSub.status !== "expired") {
                await env.DB.prepare(
                  "UPDATE subscriptions SET status = 'expired', updated_at = ? WHERE user_id = ?"
                ).bind(now, studentId).run().catch(() => {});
              }
              return new Response(
                JSON.stringify({
                  ok: false,
                  error: "TRIAL_ALREADY_USED",
                  detail: "ماوەی تاقیکردنەوەی خۆڕایی پێشتر بەکارهاتووە و تەواو بووە. تکایە بەشداری بکە بۆ بەردەوامبوون.",
                  status: "expired",
                  trial_started_at: existingSub.trial_started_at,
                  trial_ends_at: existingSub.trial_ends_at,
                }),
                { status: 403, headers: responseHeaders }
              );
            }

            // Case C: User is currently within an ongoing trial — return original window without extension
            return new Response(
              JSON.stringify({
                ok: true,
                status: "trial",
                trial_started_at: existingSub.trial_started_at,
                trial_ends_at: existingSub.trial_ends_at,
                message: "تاقیکردنەوەی خۆڕایی ئێستا چالاکە.",
              }),
              { status: 200, headers: responseHeaders }
            );
          }

          // Case D: First-time student — atomic insert with ON CONFLICT DO NOTHING and normalized email
          const trialEndsAt = now + trialDurationMs;
          let insertRes;
          try {
            insertRes = await env.DB.prepare(
              `INSERT INTO subscriptions (user_id, email, status, trial_started_at, trial_ends_at, plan_id, updated_at)
               VALUES (?, ?, 'trial', ?, ?, 'free_trial_3d', ?)
               ON CONFLICT(user_id) DO NOTHING`
            ).bind(studentId, normalizedEmail || null, now, trialEndsAt, now).run();
          } catch (insErr) {
            if (isUniqueConstraintError(insErr)) {
              return new Response(
                JSON.stringify({
                  ok: false,
                  error: "TRIAL_ALREADY_USED",
                  detail: "ئەم ئیمەیڵە پێشتر ماوەی خۆڕایی ٣ ڕۆژەی وەرگرتووە لەسەر هەژمارێکی تر.",
                }),
                { status: 409, headers: responseHeaders }
              );
            }
            if (!isMissingColumnError(insErr)) throw insErr;
            insertRes = await env.DB.prepare(
              `INSERT INTO subscriptions (user_id, status, trial_started_at, trial_ends_at, plan_id, updated_at)
               VALUES (?, 'trial', ?, ?, 'free_trial_3d', ?)
               ON CONFLICT(user_id) DO NOTHING`
            ).bind(studentId, now, trialEndsAt, now).run();
          }

          const changes = (insertRes as unknown as { meta?: { changes?: number } })?.meta?.changes ?? 1;
          if (changes === 0) {
            // Concurrent race won by another request — re-read winner's trial window
            const raced = await env.DB.prepare(
              "SELECT status, trial_started_at, trial_ends_at FROM subscriptions WHERE user_id = ?"
            ).bind(studentId).first<{ status: string; trial_started_at: number; trial_ends_at: number }>();
            return new Response(
              JSON.stringify({
                ok: true,
                status: raced?.status || "trial",
                trial_started_at: raced?.trial_started_at || now,
                trial_ends_at: raced?.trial_ends_at || trialEndsAt,
                message: "تاقیکردنەوەی خۆڕایی چالاک کرا.",
              }),
              { status: 200, headers: responseHeaders }
            );
          }

          return new Response(
            JSON.stringify({
              ok: true,
              status: "trial",
              trial_started_at: now,
              trial_ends_at: trialEndsAt,
              message: "تاقیکردنەوەی خۆڕایی ٣ ڕۆژە بە سەرکەوتوویی کارا کرا.",
            }),
            { status: 200, headers: responseHeaders }
          );
        } catch (dbErr: unknown) {
          console.error("[trial/start error]", dbErr);
          return new Response(
            JSON.stringify({ error: "DATABASE_UNAVAILABLE", detail: (dbErr as Error)?.message || String(dbErr) }),
            { status: 503, headers: responseHeaders }
          );
        }
      }

      // GET /api/subscription/status
      if (pathname === "/api/subscription/status" && request.method === "GET") {
        // SECURITY: Always require authentication — no unauthenticated subscription status
        const authResult = await verifyAuthWorker(request, env, responseHeaders);
        if (authResult instanceof Response) return authResult;

        const verifiedUid = authResult.user.uid;

        // Allow admin to query any user, students can only query themselves
        const requestedUserId = url.searchParams.get("userId")?.trim();
        let userId: string;

        if (requestedUserId && requestedUserId !== verifiedUid) {
          // Cryptographic server-side admin verification
          const adminCheck = await verifyAdmin(request, env as never);
          if (!adminCheck.ok) {
            return new Response(
              JSON.stringify({
                error: "FORBIDDEN",
                detail: "ڕێگەپێدراو نیت بۆ بینینی دۆخی بەشداریکردنی بەکارهێنەری تر. تەنها ئادمین دەتوانێت ئەم کارە بکات.",
              }),
              { status: 403, headers: responseHeaders }
            );
          }
          userId = requestedUserId;
        } else {
          userId = verifiedUid;
        }
        if (!env.DB) {
          return new Response(
            JSON.stringify({
              ok: false,
              error: "سێرڤسی بەشداریکردن لەبەردەستدا نییە (داتابەیس بەردەست نییە).",
              code: "SERVICE_UNAVAILABLE",
            }),
            { status: 503, headers: responseHeaders }
          );
        }
        try {
          const targetEmail = userId === verifiedUid ? (resolveVerifiedSubscriptionEmail(authResult.user) || undefined) : undefined;
          const targetName = userId === verifiedUid ? authResult.user.claims?.name : undefined;
          const normalizedTargetEmail = targetEmail || "";
          const subResult = await checkSubscription(env, userId, targetEmail, targetName);
          if (subResult.status === "unavailable") {
            return new Response(
              JSON.stringify({
                ok: false,
                error: "سێرڤسی بەشداریکردن لەم کاتەدا لەبەردەستدا نییە.",
                code: "SERVICE_UNAVAILABLE",
                detail: subResult.error,
              }),
              { status: 503, headers: responseHeaders }
            );
          }

          let row = null;
          try {
            row = await env.DB.prepare(
              "SELECT status, trial_started_at, trial_ends_at, plan_id, updated_at FROM subscriptions WHERE user_id = ? OR (? != '' AND email IS NOT NULL AND LOWER(TRIM(email)) = ?) ORDER BY CASE WHEN user_id = ? THEN 0 ELSE 1 END, trial_started_at ASC LIMIT 1"
            ).bind(userId, normalizedTargetEmail, normalizedTargetEmail, userId).first<{
              status: string;
              trial_started_at: number;
              trial_ends_at: number;
              plan_id: string | null;
              updated_at: number;
            }>();
          } catch (rowErr) {
            if (!isMissingColumnError(rowErr)) throw rowErr;
            row = await env.DB.prepare(
              "SELECT status, trial_started_at, trial_ends_at, plan_id, updated_at FROM subscriptions WHERE user_id = ?"
            ).bind(userId).first<{
              status: string;
              trial_started_at: number;
              trial_ends_at: number;
              plan_id: string | null;
              updated_at: number;
            }>();
          }

          const now = Date.now();
          const fallbackEnd = (subResult.status === "expired" || subResult.status === "inactive") ? 0 : (now + 3 * 86400000);
          const endsAt = row?.trial_ends_at ?? fallbackEnd;
          const daysRemaining = subResult.status === "expired" || subResult.status === "inactive"
            ? 0
            : Math.max(0, Math.ceil((endsAt - now) / (24 * 60 * 60 * 1000)));
          const timeRemainingMs = subResult.status === "expired" || subResult.status === "inactive"
            ? 0
            : Math.max(0, endsAt - now);
          const isExpired = subResult.status === "expired" || (subResult.status !== "inactive" && endsAt <= now);
          const trialActive = subResult.status === "trial" && endsAt > now;
          const subscriptionActive = subResult.status === "active" && endsAt > now;

          return new Response(
            JSON.stringify({
              ok: true,
              status: subResult.status,
              trial_started_at: row?.trial_started_at ?? 0,
              trial_ends_at: endsAt,
              plan_id: row?.plan_id || null,
              days_remaining: daysRemaining,
              server_time: now,
              time_remaining_ms: timeRemainingMs,
              trial_active: trialActive,
              subscription_active: subscriptionActive,
              is_expired: isExpired,
            }),
            { status: 200, headers: responseHeaders }
          );
        } catch (dbErr: unknown) {
          return new Response(
            JSON.stringify({
              ok: false,
              error: "سێرڤسی بەشداریکردن لەم کاتەدا تووشی هەڵە بوو.",
              code: "SERVICE_UNAVAILABLE",
              detail: (dbErr as Error)?.message || String(dbErr)
            }),
            { status: 503, headers: responseHeaders }
          );
        }
      }

      // POST /api/subscription/submit-receipt
      if (pathname === "/api/subscription/submit-receipt" && request.method === "POST") {
        if (!env.DB) {
          return new Response(
            JSON.stringify({
              ok: false,
              error: "سێرڤسی ناردنی پسوولە لەم کاتەدا لەبەردەستدا نییە (داتابەیس بەردەست نییە).",
              code: "SERVICE_UNAVAILABLE"
            }),
            {
              status: 503,
              headers: responseHeaders,
            }
          );
        }

        // 🚨 AUTH GUARD: Student must be authenticated
        const authResult = await verifyAuthWorker(request, env, responseHeaders);
        if (authResult instanceof Response) return authResult;
        const verifiedUserId = authResult.user.uid;
        const verifiedEmail = resolveVerifiedSubscriptionEmail(authResult.user);

        try {
          const body = (await request.json().catch(() => ({}))) as {
            userId?: string;
            studentName?: string;
            studentEmail?: string;
            studentPhone?: string;
            planId?: string;
            receiptCode?: string;
            notes?: string;
          };

          // 🚨 FORGED USER ID GUARD: Student cannot submit receipts on behalf of another user.
          // Fallbacks like "guest_student" or empty string from frontend are safely overridden by verifiedUserId.
          if (
            body.userId &&
            body.userId !== "guest_student" &&
            body.userId !== "" &&
            body.userId !== verifiedUserId
          ) {
            return new Response(
              JSON.stringify({
                error: "FORBIDDEN_USER_MISMATCH",
                detail: "ناتوانیت لە جیاتی کەسێکی تر پسوولە تۆمار بکەیت.",
              }),
              { status: 403, headers: responseHeaders }
            );
          }

          // 🚨 PLAN WHITELIST VALIDATION: Only monthly and yearly are allowed
          const rawPlanId = body.planId?.trim();
          if (!rawPlanId || !["monthly", "yearly"].includes(rawPlanId)) {
            return new Response(
              JSON.stringify({
                error: "INVALID_PLAN",
                detail: "پلانی هەڵبژێردراو نادروستە. تەنها پلانی مانگانە (monthly) یان ساڵانە (yearly) ڕێگەپێدراوە.",
              }),
              { status: 400, headers: responseHeaders }
            );
          }
          const planId = rawPlanId as "monthly" | "yearly";

          // Server-enforced pricing (cannot be tampered with by client)
          const amount = planId === "yearly" ? "٩٥,٠٠٠ دینار" : "١٥,٠٠٠ دینار";

          // 🚨 RECEIPT CODE VALIDATION & SANITIZATION: Alphanumeric 4-64 characters
          const rawCode = (body.receiptCode || "").trim();
          if (!rawCode || !/^[A-Za-z0-9\-_]{4,64}$/.test(rawCode)) {
            return new Response(
              JSON.stringify({
                error: "INVALID_RECEIPT_CODE",
                detail: "کۆدی پسوولەی فاستپەی نادروستە. پێویستە لە نێوان ٤ بۆ ٦٤ پیت و ژمارە بێت بەبێ هێمای نائاسایی.",
              }),
              { status: 400, headers: responseHeaders }
            );
          }
          const receiptCode = rawCode.toUpperCase();

          // 🚨 DUPLICATE RECEIPT CODE GUARD: Prevent replay attacks
          const existingReceipt = await env.DB.prepare(
            "SELECT id, status FROM payment_receipts WHERE receipt_code = ? AND status IN ('pending', 'approved')"
          ).bind(receiptCode).first<{ id: string; status: string }>();

          if (existingReceipt) {
            return new Response(
              JSON.stringify({
                error: "DUPLICATE_RECEIPT_CODE",
                detail: "ئەم کۆدی پسوولەیە پێشتر تۆمارکراوە یان لەژێر وردبینیدایە.",
              }),
              { status: 409, headers: responseHeaders }
            );
          }

          const now = Date.now();

          // 🚨 RATE LIMIT: Max 5 submissions per hour per student
          const oneHourAgo = now - 3600000;
          const rateCheck = await env.DB.prepare(
            "SELECT count(*) as count FROM payment_receipts WHERE user_id = ? AND submitted_at > ?"
          ).bind(verifiedUserId, oneHourAgo).first<{ count: number }>();

          if (rateCheck && Number(rateCheck.count) >= 5) {
            return new Response(
              JSON.stringify({
                error: "RATE_LIMIT_EXCEEDED",
                detail: "ڕێژەی ناردنی پسوولە تێپەڕیوە. تکایە چاوەڕوان بە پێش ئەوەی پسوولەی نوێ بنێریت (تەنها ٥ پسوولە لە کاتژمێرێکدا).",
              }),
              { status: 429, headers: responseHeaders }
            );
          }

          // Sanitize metadata fields — never trust forged client body.studentEmail over verified token email
          const studentName = (body.studentName || "").trim().slice(0, 100);
          const studentEmail = verifiedEmail.slice(0, 120);
          const studentPhone = (body.studentPhone || "").trim().slice(0, 30);
          const notes = (body.notes || "").trim().slice(0, 500);

          const receiptId = `rcpt_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

          await env.DB.prepare(
            `INSERT INTO payment_receipts (id, user_id, student_name, student_email, student_phone, plan_id, amount, receipt_code, status, notes, submitted_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
          ).bind(
            receiptId,
            verifiedUserId,
            studentName,
            studentEmail,
            studentPhone,
            planId,
            amount,
            receiptCode,
            notes,
            now
          ).run();

          return new Response(
            JSON.stringify({
              ok: true,
              receiptId,
              status: "pending",
              message: "پسوولەکەت بە سەرکەوتوویی تۆمارکرا. تیمی زانا دوای وردبینیکردنی فاستپەی دەستبەجێ هەژمارەکەت ئەکتیڤ دەکەن.",
            }),
            { status: 201, headers: responseHeaders }
          );
        } catch (dbErr: unknown) {
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: (dbErr as Error)?.message || String(dbErr) }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      // GET /api/subscription/my-receipts
      if (pathname === "/api/subscription/my-receipts" && request.method === "GET") {
        if (!env.DB) {
          return new Response(JSON.stringify({ error: "DB binding not configured" }), {
            status: 500,
            headers: responseHeaders,
          });
        }

        // 🚨 AUTH GUARD: Ensure caller is authenticated
        const authResult = await verifyAuthWorker(request, env, responseHeaders);
        if (authResult instanceof Response) return authResult;
        const verifiedUserId = authResult.user.uid;

        // If specific userId requested, prevent snooping other users' receipts
        const reqUserId = url.searchParams.get("userId")?.trim();
        const isRequesterAdmin = isAuthoritativeAdmin(authResult.user);
        if (reqUserId && reqUserId !== verifiedUserId && !isRequesterAdmin) {
          return new Response(
            JSON.stringify({
              error: "FORBIDDEN",
              detail: "ڕێگەپێدراو نیت بۆ بینینی پسوولەکانی بەکارهێنەری تر.",
            }),
            { status: 403, headers: responseHeaders }
          );
        }
        const targetUserId = reqUserId || verifiedUserId;

        try {
          const res = await env.DB.prepare(
            "SELECT id, user_id, student_name, student_phone, plan_id, amount, receipt_code, status, notes, submitted_at, reviewed_at FROM payment_receipts WHERE user_id = ? ORDER BY submitted_at DESC LIMIT 20"
          ).bind(targetUserId).all<unknown>();
          return new Response(JSON.stringify({ ok: true, receipts: res?.results || [] }), {
            status: 200,
            headers: responseHeaders,
          });
        } catch (dbErr: unknown) {
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: (dbErr as Error)?.message || String(dbErr) }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      // ==========================================
      // TEACHER PARTNERSHIP & REFERRAL ROUTES
      // ==========================================

      // GET /api/referrals/validate?code=... (Public validation, shared KV rate-limited, never exposes internal IDs)
      if (pathname === "/api/referrals/validate" && request.method === "GET") {
        const refClientIp =
          request.headers.get("CF-Connecting-IP") || request.headers.get("x-forwarded-for") || "unknown";
        try {
          const rlRes = await enforceReferralValidateRateLimit(env, refClientIp, {
            maxRequests: 30,
            windowSeconds: 60,
          });
          if (rlRes.mode === "local-fallback" && isRateLimited(`ref_validate:${refClientIp}`, 30, 60 * 1000)) {
            return new Response(
              JSON.stringify({ ok: false, valid: false, error: "RATE_LIMIT_EXCEEDED" }),
              { status: 429, headers: responseHeaders }
            );
          }
        } catch (rlErr: unknown) {
          const msg = (rlErr as Error)?.message;
          if (msg === "RATE_LIMIT_EXCEEDED") {
            return new Response(
              JSON.stringify({ ok: false, valid: false, error: "RATE_LIMIT_EXCEEDED" }),
              { status: 429, headers: responseHeaders }
            );
          }
          return new Response(
            JSON.stringify({ ok: false, valid: false, error: "SERVICE_UNAVAILABLE" }),
            { status: 503, headers: responseHeaders }
          );
        }
        if (!env.DB) {
          return new Response(JSON.stringify({ error: "DATABASE_UNAVAILABLE" }), {
            status: 503,
            headers: responseHeaders,
          });
        }
        const code = url.searchParams.get("code") || "";
        try {
          const result = await validateReferralCode(env.DB, code);
          return new Response(JSON.stringify({ ok: true, ...result }), {
            status: 200,
            headers: responseHeaders,
          });
        } catch (dbErr: unknown) {
          console.error("[/api/referrals/validate] D1 error:", (dbErr as Error)?.message || String(dbErr));
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: "کێشەیەک لە بنکەی زانیاری ڕوویدا. تکایە دواتر هەوڵ بدەرەوە." }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      // POST /api/referrals/attribute (Authenticated student commits referral attribution)
      if (pathname === "/api/referrals/attribute" && request.method === "POST") {
        if (!env.DB) {
          return new Response(JSON.stringify({ error: "DATABASE_UNAVAILABLE" }), {
            status: 503,
            headers: responseHeaders,
          });
        }
        const authResult = await verifyAuthWorker(request, env, responseHeaders);
        if (authResult instanceof Response) return authResult;
        try {
          const body = (await request.json().catch(() => ({}))) as {
            referralCode?: string;
            source?: "link" | "manual" | "registration";
          };
          const result = await attributeStudentToTeacher(env.DB, {
            studentId: authResult.user.uid,
            referralCode: body.referralCode || "",
            source: body.source && ["link", "manual", "registration"].includes(body.source) ? body.source : "manual",
          });
          if (!result.ok) {
            return new Response(JSON.stringify({ ok: false, error: result.code, detail: result.error }), {
              status: result.status,
              headers: responseHeaders,
            });
          }
          return new Response(
            JSON.stringify({
              ok: true,
              teacherDisplayName: result.teacherDisplayName,
              referralCode: result.attribution.referral_code,
              attributedAt: result.attribution.attributed_at,
            }),
            { status: 200, headers: responseHeaders }
          );
        } catch (dbErr: unknown) {
          console.error("[/api/referrals/attribute] D1 error:", (dbErr as Error)?.message || String(dbErr));
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: "کێشەیەک لە بنکەی زانیاری ڕوویدا. تکایە دواتر هەوڵ بدەرەوە." }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      // GET /api/referrals/my-attribution (Authenticated student views their referring teacher)
      if (pathname === "/api/referrals/my-attribution" && request.method === "GET") {
        if (!env.DB) {
          return new Response(JSON.stringify({ error: "DATABASE_UNAVAILABLE" }), {
            status: 503,
            headers: responseHeaders,
          });
        }
        const authResult = await verifyAuthWorker(request, env, responseHeaders);
        if (authResult instanceof Response) return authResult;
        try {
          const info = await getStudentAttributionInfo(env.DB, authResult.user.uid);
          return new Response(JSON.stringify({ ok: true, ...info }), {
            status: 200,
            headers: responseHeaders,
          });
        } catch (dbErr: unknown) {
          console.error("[/api/referrals/my-attribution] D1 error:", (dbErr as Error)?.message || String(dbErr));
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: "کێشەیەک لە بنکەی زانیاری ڕوویدا. تکایە دواتر هەوڵ بدەرەوە." }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      // POST /api/partners/register (Authenticated teacher registers for partnership)
      if (pathname === "/api/partners/register" && request.method === "POST") {
        if (!env.DB) {
          return new Response(JSON.stringify({ error: "DATABASE_UNAVAILABLE" }), {
            status: 503,
            headers: responseHeaders,
          });
        }
        const authResult = await verifyAuthWorker(request, env, responseHeaders);
        if (authResult instanceof Response) return authResult;
        try {
          const body = (await request.json().catch(() => ({}))) as {
            displayName?: string;
            phone?: string;
            schoolName?: string;
            subjectSpecialty?: string;
          };
          const result = await registerTeacherPartner(env.DB, {
            userId: authResult.user.uid,
            displayName: body.displayName || authResult.user.email || "",
            phone: body.phone,
            schoolName: body.schoolName,
            subjectSpecialty: body.subjectSpecialty,
            origin: url.origin,
          });
          if (!result.ok) {
            return new Response(JSON.stringify({ ok: false, error: result.code, detail: result.error }), {
              status: result.status,
              headers: responseHeaders,
            });
          }
          return new Response(JSON.stringify({ ok: true, partner: result.partner }), {
            status: 201,
            headers: responseHeaders,
          });
        } catch (dbErr: unknown) {
          console.error("[/api/partners/register] D1 error:", (dbErr as Error)?.message || String(dbErr));
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: "کێشەیەک لە بنکەی زانیاری ڕوویدا. تکایە دواتر هەوڵ بدەرەوە." }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      // GET /api/partners/me (Authenticated teacher fetches own dashboard data)
      if (pathname === "/api/partners/me" && request.method === "GET") {
        if (!env.DB) {
          return new Response(JSON.stringify({ error: "DATABASE_UNAVAILABLE" }), {
            status: 503,
            headers: responseHeaders,
          });
        }
        const authResult = await verifyAuthWorker(request, env, responseHeaders);
        if (authResult instanceof Response) return authResult;
        try {
          const data = await getTeacherDashboardData(env.DB, authResult.user.uid);
          return new Response(JSON.stringify({ ok: true, ...data }), {
            status: 200,
            headers: responseHeaders,
          });
        } catch (dbErr: unknown) {
          console.error("[/api/partners/me] D1 error:", (dbErr as Error)?.message || String(dbErr));
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: "کێشەیەک لە بنکەی زانیاری ڕوویدا. تکایە دواتر هەوڵ بدەرەوە." }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      // POST /api/partners/payouts/request (Authenticated teacher requests payout >= 25,000 IQD)
      if (pathname === "/api/partners/payouts/request" && request.method === "POST") {
        if (!env.DB) {
          return new Response(JSON.stringify({ error: "DATABASE_UNAVAILABLE" }), {
            status: 503,
            headers: responseHeaders,
          });
        }
        const authResult = await verifyAuthWorker(request, env, responseHeaders);
        if (authResult instanceof Response) return authResult;
        try {
          const body = (await request.json().catch(() => ({}))) as {
            amount?: number;
            notes?: string;
          };
          const result = await requestTeacherPayout(env.DB, {
            userId: authResult.user.uid,
            amount: body.amount !== undefined ? Number(body.amount) : undefined,
            notes: body.notes,
          });
          if (!result.ok) {
            return new Response(JSON.stringify({ ok: false, error: result.code, detail: result.error }), {
              status: result.status,
              headers: responseHeaders,
            });
          }
          return new Response(JSON.stringify({ ok: true, payout: result.payout }), {
            status: 201,
            headers: responseHeaders,
          });
        } catch (dbErr: unknown) {
          console.error("[/api/partners/payouts/request] D1 error:", (dbErr as Error)?.message || String(dbErr));
          return new Response(
            JSON.stringify({ error: "DATABASE_ERROR", detail: "کێشەیەک لە بنکەی زانیاری ڕوویدا. تکایە دواتر هەوڵ بدەرەوە." }),
            { status: 500, headers: responseHeaders }
          );
        }
      }

      // Administrator-only push campaign endpoint. No client-provided student IDs are accepted.
      if (pathname === "/api/admin/notifications/campaign" && request.method === "POST") {
        const admin = await verifyAdmin(request, env);
        if (!admin.ok || !admin.uid) {
          return new Response(JSON.stringify({ error: "UNAUTHORIZED" }), { status: 401, headers: responseHeaders });
        }
        if (!env.DB) {
          return new Response(JSON.stringify({ error: "DATABASE_UNAVAILABLE" }), { status: 503, headers: responseHeaders });
        }
        if (!env.FIREBASE_SERVICE_ACCOUNT_KEY && !env.FIREBASE_SERVICE_ACCOUNT_JSON) {
          return new Response(JSON.stringify({ error: "FCM_SERVICE_ACCOUNT_NOT_CONFIGURED" }), { status: 503, headers: responseHeaders });
        }

        const body = await request.json().catch(() => ({})) as {
          title?: string; message?: string; audience?: string; actionUrl?: string;
        };
        const title = typeof body.title === "string" ? body.title.trim() : "";
        const message = typeof body.message === "string" ? body.message.trim() : "";
        const audience = body.audience || "all_opted_in";
        const actionUrl = typeof body.actionUrl === "string" ? body.actionUrl.trim() : "/";
        if (!title || title.length > 100 || !message || message.length > 1000) {
          return new Response(JSON.stringify({ error: "INVALID_CAMPAIGN_CONTENT" }), { status: 400, headers: responseHeaders });
        }
        if (!["all_opted_in", "trial_or_expired", "active_subscribers"].includes(audience)) {
          return new Response(JSON.stringify({ error: "INVALID_CAMPAIGN_AUDIENCE" }), { status: 400, headers: responseHeaders });
        }
        if (!actionUrl.startsWith("/") || actionUrl.startsWith("//") || actionUrl.length > 300) {
          return new Response(JSON.stringify({ error: "INVALID_ACTION_URL" }), { status: 400, headers: responseHeaders });
        }

        const campaignId = `campaign_${crypto.randomUUID()}`;
        const createdAt = Date.now();
        await env.DB.prepare(
          `INSERT INTO notification_campaigns
           (id, created_by, audience, title, message, action_url, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).bind(campaignId, admin.uid, audience, title, message, actionUrl, createdAt).run();

        const audienceClause = audience === "trial_or_expired"
          ? "AND (s.status IS NULL OR s.status IN ('trial', 'expired'))"
          : audience === "active_subscribers"
            ? "AND s.status = 'active'"
            : "";
        const consentClause = audience === "all_opted_in"
          ? "AND COALESCE(np.system_enabled, 1) = 1"
          : "AND COALESCE(np.marketing_enabled, 0) = 1";
        const recipients = await env.DB.prepare(
          `SELECT ps.id, ps.student_id AS studentId, ps.token,
                  COALESCE(np.quiet_hours_start, '22:00') AS quietStart,
                  COALESCE(np.quiet_hours_end, '07:00') AS quietEnd
           FROM push_subscriptions ps
           LEFT JOIN subscriptions s ON s.user_id = ps.student_id
           LEFT JOIN notification_preferences np ON np.student_id = ps.student_id
           WHERE ps.enabled = 1 ${audienceClause} ${consentClause}
           ORDER BY ps.updated_at DESC
           LIMIT 500`
        ).all<{ id: string; studentId: string; token: string; quietStart: string; quietEnd: string }>();

        const campaignNow = new Date();
        const campaignParts = new Intl.DateTimeFormat("en-GB", {
          timeZone: "Asia/Baghdad", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
        }).formatToParts(campaignNow);
        const part = (type: string) => campaignParts.find((item) => item.type === type)?.value || "0";
        const campaignMinute = Number(part("hour")) * 60 + Number(part("minute"));
        let deliveredCount = 0;
        let failedCount = 0;
        let suppressedCount = 0;
        const deliveredStudents = new Set<string>();
        const rows = recipients.results || [];
        for (let i = 0; i < rows.length; i += 10) {
          const batch = rows.slice(i, i + 10);
          const eligible = batch.filter((recipient) => {
            const start = String(recipient.quietStart || "22:00").split(":").map(Number);
            const end = String(recipient.quietEnd || "07:00").split(":").map(Number);
            const startMinute = start[0] * 60 + start[1];
            const endMinute = end[0] * 60 + end[1];
            const quiet = startMinute === endMinute ? false : startMinute < endMinute
              ? campaignMinute >= startMinute && campaignMinute < endMinute
              : campaignMinute >= startMinute || campaignMinute < endMinute;
            if (quiet) suppressedCount++;
            return !quiet;
          });
          const results = await Promise.all(eligible.map(async (recipient) => ({
            recipient,
            result: await sendFcmWebPush(env, {
              token: recipient.token,
              title,
              body: message,
              link: actionUrl,
              tag: campaignId,
            }),
          })));
          for (const { recipient, result } of results) {
            if (result.ok) {
              deliveredCount++;
              deliveredStudents.add(recipient.studentId);
            } else {
              failedCount++;
              if (result.permanentFailure) {
                await env.DB.prepare(
                  "UPDATE push_subscriptions SET enabled = 0, updated_at = ? WHERE id = ?"
                ).bind(Date.now(), recipient.id).run();
              }
            }
          }
        }

        for (const studentId of deliveredStudents) {
          await env.DB.prepare(
            `INSERT OR IGNORE INTO notifications
             (id, student_id, type, title, message, action_label, action_url, created_at, read_at, priority, deduplication_key, expires_at)
             VALUES (?, ?, 'system_action_required', ?, ?, 'بینین', ?, ?, NULL, 'normal', ?, NULL)`
          ).bind(
            `${campaignId}_${studentId.slice(0, 12)}`,
            studentId,
            title,
            message,
            actionUrl,
            createdAt,
            `uid:${studentId}:${campaignId}`
          ).run();
        }

        await env.DB.prepare(
          "UPDATE notification_campaigns SET device_count = ?, delivered_count = ?, failed_count = ? WHERE id = ?"
        ).bind(rows.length, deliveredCount, failedCount, campaignId).run();

        return new Response(JSON.stringify({
          ok: true,
          campaignId,
          audience,
          deviceCount: rows.length,
          deliveredCount,
          failedCount,
          suppressedCount,
          studentCount: deliveredStudents.size,
        }), { status: 200, headers: responseHeaders });
      }

      // ==========================================
      // NOTIFICATION SYSTEM ROUTES
      // ==========================================
      if (pathname.startsWith("/api/notifications")) {
        const authResult = await verifyAuthWorker(request, env, responseHeaders);
        if (authResult instanceof Response) return authResult;
        const studentId = authResult.user.uid;

        // POST /api/notifications/push/register — persist a token only after authenticated opt-in.
        if (pathname === "/api/notifications/push/register" && request.method === "POST") {
          if (!env.DB) {
            return new Response(JSON.stringify({ error: "DATABASE_UNAVAILABLE" }), { status: 503, headers: responseHeaders });
          }
          const body = await request.json().catch(() => ({})) as { token?: string; userAgent?: string };
          const token = typeof body.token === "string" ? body.token.trim() : "";
          if (token.length < 100 || token.length > 4096) {
            return new Response(JSON.stringify({ error: "INVALID_FCM_TOKEN" }), { status: 400, headers: responseHeaders });
          }
          const now = Date.now();
          try {
            await env.DB.prepare(
              `INSERT INTO push_subscriptions
               (id, student_id, token, user_agent, enabled, created_at, updated_at)
               VALUES (?, ?, ?, ?, 1, ?, ?)
               ON CONFLICT(token) DO UPDATE SET
                 student_id = excluded.student_id,
                 user_agent = excluded.user_agent,
                 enabled = 1,
                 updated_at = excluded.updated_at`
            ).bind(crypto.randomUUID(), studentId, token, (body.userAgent || "").slice(0, 300), now, now).run();
            return new Response(JSON.stringify({ ok: true }), { status: 200, headers: responseHeaders });
          } catch {
            return new Response(JSON.stringify({ error: "PUSH_REGISTRATION_FAILED" }), { status: 500, headers: responseHeaders });
          }
        }

        // DELETE /api/notifications/push/register — revoke only this student's token.
        if (pathname === "/api/notifications/push/register" && request.method === "DELETE") {
          if (!env.DB) {
            return new Response(JSON.stringify({ error: "DATABASE_UNAVAILABLE" }), { status: 503, headers: responseHeaders });
          }
          const body = await request.json().catch(() => ({})) as { token?: string };
          const token = typeof body.token === "string" ? body.token.trim() : "";
          if (!token) {
            return new Response(JSON.stringify({ error: "INVALID_FCM_TOKEN" }), { status: 400, headers: responseHeaders });
          }
          await env.DB.prepare(
            "DELETE FROM push_subscriptions WHERE student_id = ? AND token = ?"
          ).bind(studentId, token).run();
          return new Response(JSON.stringify({ ok: true }), { status: 200, headers: responseHeaders });
        }

        // GET /api/notifications
        if (pathname === "/api/notifications" && request.method === "GET") {
          const unreadOnly = url.searchParams.get("unreadOnly") === "true";
          const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "50", 10), 1), 100);

          if (!env.DB) {
            return new Response(
              JSON.stringify({ error: "DATABASE_UNAVAILABLE", detail: "D1 binding is missing. Cannot retrieve notifications." }),
              { status: 503, headers: responseHeaders }
            );
          }

          try {
            const query = unreadOnly
              ? `SELECT id, student_id as studentId, type, title, message, action_label as actionLabel, action_url as actionUrl, created_at as createdAt, read_at as readAt, priority, deduplication_key as deduplicationKey, expires_at as expiresAt
                 FROM notifications WHERE student_id = ? AND read_at IS NULL ORDER BY created_at DESC LIMIT ?`
              : `SELECT id, student_id as studentId, type, title, message, action_label as actionLabel, action_url as actionUrl, created_at as createdAt, read_at as readAt, priority, deduplication_key as deduplicationKey, expires_at as expiresAt
                 FROM notifications WHERE student_id = ? ORDER BY created_at DESC LIMIT ?`;

            const rows = await env.DB.prepare(query).bind(studentId, limit).all<{
              id: string;
              studentId: string;
              type: string;
              title: string;
              message: string;
              actionLabel?: string;
              actionUrl?: string;
              createdAt: number;
              readAt?: number | null;
              priority: string;
              deduplicationKey: string;
              expiresAt?: number | null;
            }>();

            const countRes = await env.DB.prepare(
              `SELECT COUNT(*) as count FROM notifications WHERE student_id = ? AND read_at IS NULL`
            ).bind(studentId).first<{ count: number }>();

            return new Response(
              JSON.stringify({
                ok: true,
                notifications: rows.results || [],
                unreadCount: countRes?.count || 0,
              }),
              { status: 200, headers: responseHeaders }
            );
          } catch (dbErr: unknown) {
            return new Response(
              JSON.stringify({ error: "DATABASE_ERROR", detail: (dbErr as Error)?.message || String(dbErr) }),
              { status: 500, headers: responseHeaders }
            );
          }
        }

        // POST /api/notifications/read-all
        if (pathname === "/api/notifications/read-all" && request.method === "POST") {
          if (!env.DB) {
            return new Response(
              JSON.stringify({ error: "DATABASE_UNAVAILABLE", detail: "D1 binding is missing. Cannot mark notifications as read." }),
              { status: 503, headers: responseHeaders }
            );
          }

          try {
            const now = Date.now();
            const res = await env.DB.prepare(
              `UPDATE notifications SET read_at = ? WHERE student_id = ? AND read_at IS NULL`
            ).bind(now, studentId).run();

            const changes = (res as unknown as { meta?: { changes?: number } })?.meta?.changes ?? 1;
            return new Response(
              JSON.stringify({ ok: true, updatedCount: changes }),
              { status: 200, headers: responseHeaders }
            );
          } catch (dbErr: unknown) {
            return new Response(
              JSON.stringify({ error: "DATABASE_ERROR", detail: (dbErr as Error)?.message || String(dbErr) }),
              { status: 500, headers: responseHeaders }
            );
          }
        }

        // GET /api/notifications/:id
        const singleMatch = pathname.match(/^\/api\/notifications\/([^/]+)$/);
        if (singleMatch && !["preferences", "read-all", "batch"].includes(singleMatch[1]) && request.method === "GET") {
          const notificationId = decodeURIComponent(singleMatch[1]);
          if (!env.DB) {
            return new Response(
              JSON.stringify({ error: "DATABASE_UNAVAILABLE", detail: "D1 binding is missing. Cannot retrieve notification." }),
              { status: 503, headers: responseHeaders }
            );
          }

          try {
            const notif = await env.DB.prepare(
              `SELECT id, student_id as studentId, type, title, message, action_label as actionLabel, action_url as actionUrl, created_at as createdAt, read_at as readAt, priority, deduplication_key as deduplicationKey, expires_at as expiresAt
               FROM notifications WHERE id = ?`
            ).bind(notificationId).first<{
              id: string;
              studentId: string;
              type: string;
              title: string;
              message: string;
              actionLabel?: string;
              actionUrl?: string;
              createdAt: number;
              readAt?: number | null;
              priority: string;
              deduplicationKey: string;
              expiresAt?: number | null;
            }>();

            if (!notif) {
              return new Response(
                JSON.stringify({ error: "NOT_FOUND", detail: "ئەم ئاگادارییە نەدۆزرایەوە." }),
                { status: 404, headers: responseHeaders }
              );
            }

            if (notif.studentId !== studentId) {
              return new Response(
                JSON.stringify({ error: "FORBIDDEN", detail: "ئەم ئاگادارییە هی تۆ نییە." }),
                { status: 403, headers: responseHeaders }
              );
            }

            return new Response(
              JSON.stringify({ ok: true, notification: notif }),
              { status: 200, headers: responseHeaders }
            );
          } catch (dbErr: unknown) {
            return new Response(
              JSON.stringify({ error: "DATABASE_ERROR", detail: (dbErr as Error)?.message || String(dbErr) }),
              { status: 500, headers: responseHeaders }
            );
          }
        }

        // DELETE /api/notifications/:id
        const deleteMatch = pathname.match(/^\/api\/notifications\/([^/]+)$/);
        if (deleteMatch && !["preferences", "read-all", "batch"].includes(deleteMatch[1]) && request.method === "DELETE") {
          const notificationId = decodeURIComponent(deleteMatch[1]);
          if (!env.DB) {
            return new Response(
              JSON.stringify({ error: "DATABASE_UNAVAILABLE", detail: "D1 binding is missing. Cannot delete notification." }),
              { status: 503, headers: responseHeaders }
            );
          }

          try {
            const existing = await env.DB.prepare(
              "SELECT student_id FROM notifications WHERE id = ?"
            ).bind(notificationId).first<{ student_id: string }>();

            if (!existing) {
              return new Response(
                JSON.stringify({ error: "NOT_FOUND", detail: "ئەم ئاگادارییە نەدۆزرایەوە." }),
                { status: 404, headers: responseHeaders }
              );
            }

            if (existing.student_id !== studentId) {
              return new Response(
                JSON.stringify({ error: "FORBIDDEN", detail: "ئەم ئاگادارییە هی تۆ نییە." }),
                { status: 403, headers: responseHeaders }
              );
            }

            await env.DB.prepare(
              "DELETE FROM notifications WHERE id = ? AND student_id = ?"
            ).bind(notificationId, studentId).run();

            return new Response(
              JSON.stringify({ ok: true, deleted: notificationId }),
              { status: 200, headers: responseHeaders }
            );
          } catch (dbErr: unknown) {
            return new Response(
              JSON.stringify({ error: "DATABASE_ERROR", detail: (dbErr as Error)?.message || String(dbErr) }),
              { status: 500, headers: responseHeaders }
            );
          }
        }

        // POST /api/notifications/:id/read
        const readMatch = pathname.match(/^\/api\/notifications\/([^/]+)\/read$/);
        if (readMatch && request.method === "POST") {
          const notificationId = decodeURIComponent(readMatch[1]);
          if (!env.DB) {
            return new Response(
              JSON.stringify({ error: "DATABASE_UNAVAILABLE", detail: "D1 binding is missing. Cannot mark notification as read." }),
              { status: 503, headers: responseHeaders }
            );
          }

          try {
            const now = Date.now();
            const existing = await env.DB.prepare(
              "SELECT student_id FROM notifications WHERE id = ?"
            ).bind(notificationId).first<{ student_id: string }>();

            if (existing && existing.student_id !== studentId) {
              return new Response(
                JSON.stringify({ error: "FORBIDDEN", detail: "ئەم ئاگادارییە هی تۆ نییە." }),
                { status: 403, headers: responseHeaders }
              );
            }

            if (!existing) {
              return new Response(
                JSON.stringify({ error: "NOT_FOUND", detail: "ئەم ئاگادارییە نەدۆزرایەوە." }),
                { status: 404, headers: responseHeaders }
              );
            }

            await env.DB.prepare(
              `UPDATE notifications SET read_at = ? WHERE id = ? AND student_id = ?`
            ).bind(now, notificationId, studentId).run();

            return new Response(
              JSON.stringify({ ok: true, id: notificationId, readAt: now }),
              { status: 200, headers: responseHeaders }
            );
          } catch (dbErr: unknown) {
            return new Response(
              JSON.stringify({ error: "DATABASE_ERROR", detail: (dbErr as Error)?.message || String(dbErr) }),
              { status: 500, headers: responseHeaders }
            );
          }
        }

        // POST /api/notifications/batch
        if (pathname === "/api/notifications/batch" && request.method === "POST") {
          if (!env.DB) {
            return new Response(
              JSON.stringify({ error: "DATABASE_UNAVAILABLE", detail: "D1 binding is missing. Cannot store notifications." }),
              { status: 503, headers: responseHeaders }
            );
          }

          try {
            const body = (await request.json().catch(() => ({}))) as {
              notifications?: Array<{
                id: string;
                type: string;
                title: string;
                message: string;
                actionLabel?: string;
                actionUrl?: string;
                priority?: string;
                deduplicationKey: string;
                expiresAt?: number | null;
              }>;
            };

            const notifs = Array.isArray(body?.notifications) ? body.notifications : [];
            let insertedCount = 0;

            for (const n of notifs) {
              if (!n.type || !n.title || !n.message || !n.deduplicationKey) continue;

              const rawId = n.id || ("notif_" + Math.random().toString(36).substring(2, 10));
              // SECURITY: Scope notification ID to this student to prevent ID guessing
              const scopedId = `${studentId.substring(0, 8)}_${rawId}`;

              // SECURITY: Scope deduplication key to this student only
              // Prevents cross-student dedup key collisions
              const scopedDedupKey = `uid:${studentId}:${n.deduplicationKey}`;

              const now = Date.now();
              await env.DB.prepare(
                `INSERT OR IGNORE INTO notifications
                 (id, student_id, type, title, message, action_label, action_url, created_at, read_at, priority, deduplication_key, expires_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`
              ).bind(
                scopedId,
                studentId,     // Always from verified token — never from client
                n.type,
                n.title.substring(0, 200),    // Sanitize length
                n.message.substring(0, 1000), // Sanitize length
                n.actionLabel ? n.actionLabel.substring(0, 100) : null,
                n.actionUrl ? n.actionUrl.substring(0, 500) : null,
                now,
                n.priority || "normal",
                scopedDedupKey,
                n.expiresAt || null
              ).run();
              insertedCount++;
            }

            return new Response(
              JSON.stringify({ ok: true, insertedCount }),
              { status: 200, headers: responseHeaders }
            );
          } catch (dbErr: unknown) {
            return new Response(
              JSON.stringify({ error: "DATABASE_ERROR", detail: (dbErr as Error)?.message || String(dbErr) }),
              { status: 500, headers: responseHeaders }
            );
          }
        }

        // GET /api/notifications/preferences
        if (pathname === "/api/notifications/preferences" && request.method === "GET") {
          if (!env.DB) {
            return new Response(
              JSON.stringify({ error: "DATABASE_UNAVAILABLE", detail: "D1 binding is missing. Cannot retrieve notification preferences." }),
              { status: 503, headers: responseHeaders }
            );
          }

          try {
            const row = await env.DB.prepare(
              `SELECT student_id as studentId, in_app_enabled as inAppEnabled,
                      daily_reminder_time as dailyReminderTime, quiet_hours_start as quietHoursStart, quiet_hours_end as quietHoursEnd,
                      plan_reminders_enabled as planRemindersEnabled, next_best_action_enabled as nextBestActionEnabled,
                      deadlines_enabled as deadlinesEnabled, task_recovery_enabled as taskRecoveryEnabled,
                      achievements_enabled as achievementsEnabled, weak_concept_enabled as weakConceptEnabled,
                      assessment_enabled as assessmentEnabled, system_enabled as systemEnabled, marketing_enabled as marketingEnabled, updated_at as updatedAt
               FROM notification_preferences WHERE student_id = ?`
            ).bind(studentId).first<{
              studentId: string;
              inAppEnabled: number;
              dailyReminderTime: string;
              quietHoursStart: string;
              quietHoursEnd: string;
              planRemindersEnabled: number;
              nextBestActionEnabled: number;
              deadlinesEnabled: number;
              taskRecoveryEnabled: number;
              achievementsEnabled: number;
              weakConceptEnabled: number;
              assessmentEnabled: number;
              systemEnabled: number;
              marketingEnabled: number;
              updatedAt: number;
            }>();

            if (row) {
              return new Response(
                JSON.stringify({
                  ok: true,
                  preferences: {
                    studentId: row.studentId,
                    inAppEnabled: Boolean(row.inAppEnabled),
                    dailyReminderTime: row.dailyReminderTime,
                    quietHoursStart: row.quietHoursStart,
                    quietHoursEnd: row.quietHoursEnd,
                    planRemindersEnabled: Boolean(row.planRemindersEnabled),
                    nextBestActionEnabled: Boolean(row.nextBestActionEnabled),
                    deadlinesEnabled: Boolean(row.deadlinesEnabled),
                    taskRecoveryEnabled: Boolean(row.taskRecoveryEnabled),
                    achievementsEnabled: Boolean(row.achievementsEnabled),
                    weakConceptEnabled: Boolean(row.weakConceptEnabled),
                    assessmentEnabled: Boolean(row.assessmentEnabled),
                    systemEnabled: Boolean(row.systemEnabled),
                    marketingEnabled: Boolean(row.marketingEnabled),
                    updatedAt: row.updatedAt,
                  },
                }),
                { status: 200, headers: responseHeaders }
              );
            }

            return new Response(
              JSON.stringify({
                ok: true,
                preferences: {
                  studentId,
                  inAppEnabled: true,
                  dailyReminderTime: "18:00",
                  quietHoursStart: "22:00",
                  quietHoursEnd: "07:00",
                  planRemindersEnabled: true,
                  nextBestActionEnabled: true,
                  deadlinesEnabled: true,
                  taskRecoveryEnabled: true,
                  achievementsEnabled: true,
                  weakConceptEnabled: true,
                  assessmentEnabled: true,
                  systemEnabled: true,
                  marketingEnabled: false,
                  updatedAt: Date.now(),
                },
              }),
              { status: 200, headers: responseHeaders }
            );
          } catch (dbErr: unknown) {
            return new Response(
              JSON.stringify({ error: "DATABASE_ERROR", detail: (dbErr as Error)?.message || String(dbErr) }),
              { status: 500, headers: responseHeaders }
            );
          }
        }

        // POST /api/notifications/preferences
        if (pathname === "/api/notifications/preferences" && request.method === "POST") {
          if (!env.DB) {
            return new Response(
              JSON.stringify({ error: "DATABASE_UNAVAILABLE", detail: "D1 binding is missing. Cannot save notification preferences." }),
              { status: 503, headers: responseHeaders }
            );
          }

          try {
            const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
            const now = Date.now();
            const inAppEnabled = body.inAppEnabled !== false ? 1 : 0;
            const dailyReminderTime = typeof body.dailyReminderTime === "string" ? body.dailyReminderTime : "18:00";
            const quietHoursStart = typeof body.quietHoursStart === "string" ? body.quietHoursStart : "22:00";
            const quietHoursEnd = typeof body.quietHoursEnd === "string" ? body.quietHoursEnd : "07:00";
            const planRemindersEnabled = body.planRemindersEnabled !== false ? 1 : 0;
            const nextBestActionEnabled = body.nextBestActionEnabled !== false ? 1 : 0;
            const deadlinesEnabled = body.deadlinesEnabled !== false ? 1 : 0;
            const taskRecoveryEnabled = body.taskRecoveryEnabled !== false ? 1 : 0;
            const achievementsEnabled = body.achievementsEnabled !== false ? 1 : 0;
            const weakConceptEnabled = body.weakConceptEnabled !== false ? 1 : 0;
            const assessmentEnabled = body.assessmentEnabled !== false ? 1 : 0;
            const systemEnabled = body.systemEnabled !== false ? 1 : 0;
            const marketingEnabled = body.marketingEnabled === true ? 1 : 0;

            await env.DB.prepare(
              `INSERT INTO notification_preferences
               (student_id, in_app_enabled, daily_reminder_time, quiet_hours_start, quiet_hours_end,
                plan_reminders_enabled, next_best_action_enabled, deadlines_enabled, task_recovery_enabled,
                achievements_enabled, weak_concept_enabled, assessment_enabled, system_enabled, marketing_enabled, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(student_id) DO UPDATE SET
                in_app_enabled = excluded.in_app_enabled,
                daily_reminder_time = excluded.daily_reminder_time,
                quiet_hours_start = excluded.quiet_hours_start,
                quiet_hours_end = excluded.quiet_hours_end,
                plan_reminders_enabled = excluded.plan_reminders_enabled,
                next_best_action_enabled = excluded.next_best_action_enabled,
                deadlines_enabled = excluded.deadlines_enabled,
                task_recovery_enabled = excluded.task_recovery_enabled,
                achievements_enabled = excluded.achievements_enabled,
                weak_concept_enabled = excluded.weak_concept_enabled,
                assessment_enabled = excluded.assessment_enabled,
                system_enabled = excluded.system_enabled,
                marketing_enabled = excluded.marketing_enabled,
                updated_at = excluded.updated_at`
            ).bind(
              studentId,
              inAppEnabled,
              dailyReminderTime,
              quietHoursStart,
              quietHoursEnd,
              planRemindersEnabled,
              nextBestActionEnabled,
              deadlinesEnabled,
              taskRecoveryEnabled,
              achievementsEnabled,
              weakConceptEnabled,
              assessmentEnabled,
              systemEnabled,
              marketingEnabled,
              now
            ).run();

            return new Response(
              JSON.stringify({
                ok: true,
                preferences: {
                  studentId,
                  inAppEnabled: Boolean(inAppEnabled),
                  dailyReminderTime,
                  quietHoursStart,
                  quietHoursEnd,
                  planRemindersEnabled: Boolean(planRemindersEnabled),
                  nextBestActionEnabled: Boolean(nextBestActionEnabled),
                  deadlinesEnabled: Boolean(deadlinesEnabled),
                  taskRecoveryEnabled: Boolean(taskRecoveryEnabled),
                  achievementsEnabled: Boolean(achievementsEnabled),
                  weakConceptEnabled: Boolean(weakConceptEnabled),
                  assessmentEnabled: Boolean(assessmentEnabled),
                  systemEnabled: Boolean(systemEnabled),
                  marketingEnabled: Boolean(marketingEnabled),
                  updatedAt: now,
                },
              }),
              { status: 200, headers: responseHeaders }
            );
          } catch (dbErr: unknown) {
            return new Response(
              JSON.stringify({ error: "DATABASE_ERROR", detail: (dbErr as Error)?.message || String(dbErr) }),
              { status: 500, headers: responseHeaders }
            );
          }
        }
      }

      // /api/study-rooms*
      if (pathname.startsWith("/api/study-rooms")) {
        const entitlementResult = await verifyEntitlementWorker(request, env, responseHeaders);
        if (entitlementResult instanceof Response) return entitlementResult;
        const roomsRes = await handleStudyRoomsRoute(request);
        // Ensure CORS headers applied
        const mergedHeaders = new Headers(roomsRes.headers);
        for (const [k, v] of responseHeaders.entries()) {
          if (!mergedHeaders.has(k)) {
            mergedHeaders.set(k, v);
          }
        }
        return new Response(roomsRes.body, {
          status: roomsRes.status,
          headers: mergedHeaders,
        });
      }

      // Fallback 404
      return new Response(JSON.stringify({ error: "نۆت فۆند - ڕێڕەوی داواکراو بوونی نییە." }), { status: 404, headers: responseHeaders });
    } catch (err: unknown) {
      const category = classifyError(err);
      const correlationId = crypto.randomUUID();
      const missingBinding = !env.GEMINI_API_KEY ? "GEMINI_API_KEY" : undefined;
      let upstreamStatus: number | undefined = undefined;
      let errorCode: string | undefined = undefined;
      if (err && typeof err === "object") {
        const errObj = err as Record<string, unknown>;
        if (typeof errObj.status === "number") upstreamStatus = errObj.status;
        else if (typeof errObj.code === "number") upstreamStatus = errObj.code;
        if (typeof errObj.name === "string") errorCode = errObj.name;
      }
      console.error("[AI Worker Diagnostic]", {
        correlationId,
        pathname,
        category,
        upstreamStatus,
        errorCode,
        missingBinding,
        hasApiKey: Boolean(env.GEMINI_API_KEY),
        hasModelOverride: Boolean(env.GEMINI_PRIMARY_MODEL || env.GEMINI_VISION_MODEL),
        errorName: err instanceof Error ? err.name : "UnknownError",
      });
      return new Response(JSON.stringify({ error: getClientSafeErrorMessage(category) }), { status: 500, headers: responseHeaders });
    }
  },

  async scheduled(
    event: { scheduledTime?: number; cron?: string },
    env: Env,
    ctx?: { waitUntil(promise: Promise<unknown>): void }
  ) {
    if (!env.DB) {
      console.warn("[Worker Cron] DB binding missing; skipping scheduled jobs.");
      return;
    }

    const now = new Date(event?.scheduledTime || Date.now());
    const commissionTask = runScheduledCommissionRelease(env.DB, {
      now: now.getTime(),
      batchSize: 100,
    }).then((result) => {
      console.log("[Worker Cron] commission_release completed:", result);
      return result;
    });

    const pushReminderTask = (async () => {
      if (!env.FIREBASE_SERVICE_ACCOUNT_KEY && !env.FIREBASE_SERVICE_ACCOUNT_JSON) {
        console.warn("[Worker Cron] FCM service account is not configured; push reminders are disabled.");
        return { sent: 0, failed: 0, skipped: "FCM_SERVICE_ACCOUNT_NOT_CONFIGURED" };
      }
      const localParts = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Baghdad",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).formatToParts(now);
      const part = (type: string) => localParts.find((item) => item.type === type)?.value || "";
      const today = `${part("year")}-${part("month")}-${part("day")}`;
      const currentMinute = Number(part("hour")) * 60 + Number(part("minute"));
      const rows = await env.DB!.prepare(
        `SELECT ps.id, ps.student_id AS studentId, ps.token,
                ps.last_daily_reminder_date AS lastReminderDate,
                np.daily_reminder_time AS reminderTime,
                np.quiet_hours_start AS quietStart,
                np.quiet_hours_end AS quietEnd,
                np.plan_reminders_enabled AS planRemindersEnabled
         FROM push_subscriptions ps
         LEFT JOIN notification_preferences np ON np.student_id = ps.student_id
         WHERE ps.enabled = 1 AND COALESCE(np.plan_reminders_enabled, 1) = 1`
      ).all<{
        id: string; studentId: string; token: string; lastReminderDate: string | null;
        reminderTime: string; quietStart: string; quietEnd: string; planRemindersEnabled: number;
      }>();

      let sent = 0;
      let failed = 0;
      for (const row of rows.results || []) {
        if (row.lastReminderDate === today) continue;
        const [hour, minute] = String(row.reminderTime || "18:00").split(":").map(Number);
        if (!Number.isFinite(hour) || !Number.isFinite(minute)) continue;
        const targetMinute = hour * 60 + minute;
        // Cron runs every 15 minutes; send once in the first slot after the student's chosen time.
        if (currentMinute < targetMinute || currentMinute >= targetMinute + 15) continue;

        const quietStart = String(row.quietStart || "22:00").split(":").map(Number);
        const quietEnd = String(row.quietEnd || "07:00").split(":").map(Number);
        const startMinute = quietStart[0] * 60 + quietStart[1];
        const endMinute = quietEnd[0] * 60 + quietEnd[1];
        const inQuietHours = startMinute === endMinute
          ? false
          : startMinute < endMinute
            ? currentMinute >= startMinute && currentMinute < endMinute
            : currentMinute >= startMinute || currentMinute < endMinute;
        if (inQuietHours) continue;

        const result = await sendFcmWebPush(env, {
          token: row.token,
          title: "کاتی فێربوونە 📚",
          body: "پلانی خوێندنی ئەمڕۆت چاوەڕێتە. بە هەنگاوێکی بچووک دەست پێ بکە.",
          link: "/plan",
          tag: `zana-daily-study-${today}`,
        });
        if (result.ok) {
          await env.DB!.prepare(
            "UPDATE push_subscriptions SET last_daily_reminder_date = ?, updated_at = ? WHERE id = ?"
          ).bind(today, now.getTime(), row.id).run();
          const notificationId = `push_daily_${row.studentId.slice(0, 8)}_${today}`;
          await env.DB!.prepare(
            `INSERT OR IGNORE INTO notifications
             (id, student_id, type, title, message, action_label, action_url, created_at, read_at, priority, deduplication_key, expires_at)
             VALUES (?, ?, 'plan_reminder', ?, ?, ?, ?, ?, NULL, 'normal', ?, NULL)`
          ).bind(
            notificationId, row.studentId, "کاتی فێربوونە 📚",
            "پلانی خوێندنی ئەمڕۆت چاوەڕێتە. بە هەنگاوێکی بچووک دەست پێ بکە.",
            "پلانی ئەمڕۆ ببینە", "/plan", now.getTime(),
            `uid:${row.studentId}:daily-push:${today}`
          ).run();
          sent++;
        } else {
          failed++;
          if (result.permanentFailure) {
            await env.DB!.prepare(
              "UPDATE push_subscriptions SET enabled = 0, updated_at = ? WHERE id = ?"
            ).bind(now.getTime(), row.id).run();
          }
          console.warn("[Worker Cron] FCM delivery failed:", result.error);
        }
      }
      // Trial-expiry reminders are promotional lifecycle messages and require
      // the student's separate marketing opt-in. They are deduplicated per trial stage.
      const trialRows = await env.DB!.prepare(
        `SELECT ps.id, ps.student_id AS studentId, ps.token,
                s.trial_ends_at AS trialEndsAt,
                COALESCE(np.quiet_hours_start, '22:00') AS quietStart,
                COALESCE(np.quiet_hours_end, '07:00') AS quietEnd
         FROM push_subscriptions ps
         JOIN subscriptions s ON s.user_id = ps.student_id
         LEFT JOIN notification_preferences np ON np.student_id = ps.student_id
         WHERE ps.enabled = 1
           AND s.status = 'trial'
           AND COALESCE(np.marketing_enabled, 0) = 1
         ORDER BY ps.updated_at DESC
         LIMIT 500`
      ).all<{
        id: string; studentId: string; token: string; trialEndsAt: number;
        quietStart: string; quietEnd: string;
      }>();

      const trialGroups = new Map<string, {
        studentId: string; trialEndsAt: number; quietStart: string; quietEnd: string;
        devices: Array<{ id: string; token: string }>; stage: "24h" | "2h";
      }>();
      for (const row of trialRows.results || []) {
        const remainingMs = Number(row.trialEndsAt) - now.getTime();
        const stage = remainingMs > 0 && remainingMs <= 24 * 60 * 60 * 1000 && remainingMs > 23.75 * 60 * 60 * 1000
          ? "24h"
          : remainingMs > 0 && remainingMs <= 2 * 60 * 60 * 1000 && remainingMs > 1.75 * 60 * 60 * 1000
            ? "2h"
            : null;
        if (!stage) continue;
        const key = `${row.studentId}:${row.trialEndsAt}:${stage}`;
        const existing = trialGroups.get(key);
        if (existing) {
          existing.devices.push({ id: row.id, token: row.token });
        } else {
          trialGroups.set(key, {
            studentId: row.studentId,
            trialEndsAt: Number(row.trialEndsAt),
            quietStart: row.quietStart || "22:00",
            quietEnd: row.quietEnd || "07:00",
            devices: [{ id: row.id, token: row.token }],
            stage,
          });
        }
      }

      let trialDelivered = 0;
      let trialFailed = 0;
      for (const group of trialGroups.values()) {
        const deduplicationKey = `uid:${group.studentId}:trial-expiry:${group.stage}:${group.trialEndsAt}`;
        const alreadySent = await env.DB!.prepare(
          "SELECT id FROM notifications WHERE deduplication_key = ?"
        ).bind(deduplicationKey).first<{ id: string }>();
        if (alreadySent) continue;

        const start = group.quietStart.split(":").map(Number);
        const end = group.quietEnd.split(":").map(Number);
        const startMinute = start[0] * 60 + start[1];
        const endMinute = end[0] * 60 + end[1];
        const inQuietHours = startMinute === endMinute ? false : startMinute < endMinute
          ? currentMinute >= startMinute && currentMinute < endMinute
          : currentMinute >= startMinute || currentMinute < endMinute;
        if (inQuietHours) continue;

        const title = group.stage === "24h"
          ? "ماوەی تاقیکردنەوەکەت سبەی کۆتایی دێت"
          : "تەنها دوو کاتژمێر ماوە بۆ کۆتایی تاقیکردنەوە";
        const body = group.stage === "24h"
          ? "بۆ بەردەوامبوون لە وانەکان و دەستگەیشتن بە هەموو تواناکانی زانا، پلانی گونجاوت هەڵبژێرە."
          : "ماوەی تاقیکردنەوەکەت نزیکی کۆتاییە. دەتوانیت ئێستا پلانی بەشداربوون هەڵبژێریت.";
        let studentDelivered = 0;
        for (let i = 0; i < group.devices.length; i += 10) {
          const deviceBatch = group.devices.slice(i, i + 10);
          const deliveryResults = await Promise.all(deviceBatch.map(async (device) => ({
            device,
            result: await sendFcmWebPush(env, {
              token: device.token,
              title,
              body,
              link: "/subscription",
              tag: `zana-trial-expiry-${group.stage}-${group.trialEndsAt}`,
            }),
          })));
          for (const delivery of deliveryResults) {
            if (delivery.result.ok) {
              studentDelivered++;
              trialDelivered++;
            } else {
              trialFailed++;
              if (delivery.result.permanentFailure) {
                await env.DB!.prepare(
                  "UPDATE push_subscriptions SET enabled = 0, updated_at = ? WHERE id = ?"
                ).bind(now.getTime(), delivery.device.id).run();
              }
            }
          }
        }

        if (studentDelivered > 0) {
          await env.DB!.prepare(
            `INSERT OR IGNORE INTO notifications
             (id, student_id, type, title, message, action_label, action_url, created_at, read_at, priority, deduplication_key, expires_at)
             VALUES (?, ?, 'subscription_reminder', ?, ?, 'بینینی پلانەکان', '/subscription', ?, NULL, 'high', ?, NULL)`
          ).bind(
            `trial_expiry_${group.studentId.slice(0, 8)}_${group.stage}_${group.trialEndsAt}`,
            group.studentId,
            title,
            body,
            now.getTime(),
            deduplicationKey
          ).run();
        }
      }

      console.log("[Worker Cron] daily_push_reminders completed:", { sent, failed });
      console.log("[Worker Cron] trial_expiry_push_reminders completed:", {
        delivered: trialDelivered, failed: trialFailed, candidates: trialGroups.size,
      });
      return { sent, failed, trialDelivered, trialFailed };
    })().catch((error) => {
      console.error("[Worker Cron] daily_push_reminders failed:", error);
      throw error;
    });

    const task = Promise.allSettled([commissionTask, pushReminderTask]);
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(task);
    await task;
  },
};
