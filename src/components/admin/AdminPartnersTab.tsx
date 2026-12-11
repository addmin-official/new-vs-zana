import React, { useState, useEffect, useMemo, useCallback } from "react";
import {
  CheckCircle2,
  XCircle,
  PauseCircle,
  RefreshCw,
  Users,
  Wallet,
  RotateCcw,
  AlertTriangle,
  Clock,
  ShieldCheck,
  Eye,
  FileText,
  Search,
  X,
  MessageCircle,
  Copy,
  ExternalLink,
} from "lucide-react";
import {
  getAdminPartnershipOverviewApi,
  getAdminPayoutCommissionsApi,
  adminManagePartnerApi,
  adminReverseCommissionApi,
  adminProcessPayoutApi,
  type PartnerProfile,
  type CommissionLedgerEntry,
  type TeacherPayoutEntry,
  type AdminPartnershipSummary,
  type ScheduledJobRunEntry,
  type PartnershipAuditEntry,
} from "../../services/partnershipService.ts";

function formatIqd(amount: number): string {
  return `${Math.trunc(amount || 0).toLocaleString("en-US")} IQD`;
}

export type PartnerFilterStatus = "all" | "pending" | "approved" | "suspended" | "rejected";

const DIGIT_MAP: Record<string, string> = {
  "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4",
  "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
  "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4",
  "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
};

export function normalizeIraqWhatsAppNumber(rawPhone: string): string | null {
  const normalized = rawPhone
    .replace(/[٠-٩۰-۹]/g, (d) => DIGIT_MAP[d] ?? d)
    .replace(/[^\d+]/g, "");
  let digits = normalized.replace(/^\+/, "");
  if (digits.startsWith("00964")) digits = digits.slice(2);
  if (digits.startsWith("07") && digits.length === 11) {
    digits = `964${digits.slice(1)}`;
  } else if (digits.startsWith("7") && digits.length === 10) {
    digits = `964${digits}`;
  }
  if (!/^9647\d{9}$/.test(digits)) return null;
  return digits;
}

export function buildTeacherInviteUrl(origin: string, teacherName?: string): string {
  const cleanOrigin = (origin || "https://zana-ai.tech").replace(/\/+$/, "");
  const params = new URLSearchParams({ invite: "1" });
  const cleanName = (teacherName || "").trim();
  if (cleanName) {
    params.set("name", cleanName.slice(0, 80));
  }
  return `${cleanOrigin}/partner?${params.toString()}`;
}

export function buildTeacherInviteMessage(options: {
  teacherName?: string;
  inviteUrl: string;
}): string {
  const cleanName = (options.teacherName || "").trim();
  const greeting = cleanName ? `سڵاو مامۆستا ${cleanName} بەڕێز،` : "سڵاو مامۆستای بەڕێز،";
  return [
    greeting,
    "",
    "بە خۆشحاڵییەوە بانگهێشتت دەکەین بۆ بەشداریکردن لە «بەرنامەی هاوبەشی مامۆستایانی زانا (ZANA AI)» — پلاتفۆرمی فێربوونی زیرەکی تایبەت بە قوتابیانی هەرێمی کوردستان.",
    "",
    "📌 تایبەتمەندی و یاساکانی بەشداریکردن:",
    "• بەشداریکردنی مانگانە (15,000 IQD): پشکی مامۆستا 5,000 IQD",
    "• بەشداریکردنی ساڵانە (95,000 IQD): پشکی مامۆستا 30,000 IQD",
    "• دوای پەسەندکردنی داواکارییەکەت، کۆد و لینکی بانگهێشتی تایبەت بە خۆت وەردەگریت.",
    "• هەموو داهات و کۆمیشنەکان بە شەفافی لە پانێڵی تایبەتی خۆتدا دەبینرێن (ماوەی پاراستنی ١٤ ڕۆژ و کەمترین بڕی پارەدان 25,000 IQD).",
    "",
    "بۆ خۆتۆمارکردن و بینینی تەواوی یاساکان، کرتە لەم لینکەی خوارەوە بکە:",
    options.inviteUrl,
    "",
    "لەگەڵ ڕێزدا،",
    "تیمی زانا • ZANA Academy",
  ].join("\n");
}

export function filterPartnersList(
  partners: PartnerProfile[],
  searchQuery: string,
  statusFilter: PartnerFilterStatus
): PartnerProfile[] {
  const q = searchQuery.trim().toLowerCase();
  return partners.filter((p) => {
    if (statusFilter !== "all" && p.status !== statusFilter) return false;
    if (!q) return true;
    return (
      p.display_name.toLowerCase().includes(q) ||
      p.referral_code.toLowerCase().includes(q) ||
      p.status.toLowerCase().includes(q) ||
      (p.school_name || "").toLowerCase().includes(q)
    );
  });
}

export function AdminPartnersTab() {
  const [partners, setPartners] = useState<PartnerProfile[]>([]);
  const [ledger, setLedger] = useState<CommissionLedgerEntry[]>([]);
  const [payouts, setPayouts] = useState<TeacherPayoutEntry[]>([]);
  const [summary, setSummary] = useState<AdminPartnershipSummary | null>(null);
  const [scheduledStatus, setScheduledStatus] = useState<{
    lastRun: ScheduledJobRunEntry | null;
    lastSuccessfulRun: ScheduledJobRunEntry | null;
  } | null>(null);
  const [auditLogs, setAuditLogs] = useState<PartnershipAuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [txRefs, setTxRefs] = useState<Record<string, string>>({});
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});
  const [inspectedPayoutId, setInspectedPayoutId] = useState<string | null>(null);
  const [inspectedCommissions, setInspectedCommissions] = useState<CommissionLedgerEntry[]>([]);

  // PATCH 003: Search, Filter, Partner Detail & Confirmation
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<PartnerFilterStatus>("all");
  const [selectedPartner, setSelectedPartner] = useState<PartnerProfile | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<{
    label: string;
    onConfirm: () => Promise<void>;
  } | null>(null);

  // WhatsApp Teacher Invite State
  const [inviteTeacherName, setInviteTeacherName] = useState("");
  const [invitePhone, setInvitePhone] = useState("");
  const [inviteCopied, setInviteCopied] = useState(false);

  const inviteOrigin =
    typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "https://zana-ai.tech";
  const inviteUrl = useMemo(
    () => buildTeacherInviteUrl(inviteOrigin, inviteTeacherName),
    [inviteOrigin, inviteTeacherName]
  );
  const inviteMessage = useMemo(
    () => buildTeacherInviteMessage({ teacherName: inviteTeacherName, inviteUrl }),
    [inviteTeacherName, inviteUrl]
  );
  const normalizedWhatsAppPhone = useMemo(
    () => normalizeIraqWhatsAppNumber(invitePhone),
    [invitePhone]
  );

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getAdminPartnershipOverviewApi();
      setPartners(res.partners || []);
      setLedger(res.ledger || []);
      setPayouts(res.payouts || []);
      setSummary(res.summary || null);
      setScheduledStatus(res.scheduledStatus || null);
      setAuditLogs(res.auditLogs || []);
    } catch (err: unknown) {
      setError((err as Error)?.message || "هەڵە لە بارکردنی داتای هاوبەشان.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const filteredPartners = useMemo(
    () => filterPartnersList(partners, searchQuery, statusFilter),
    [partners, searchQuery, statusFilter]
  );

  const pendingPartners = useMemo(
    () => partners.filter((p) => p.status === "pending"),
    [partners]
  );

  const handlePartnerAction = async (
    teacherId: string,
    action: "approve" | "reject" | "suspend" | "reactivate"
  ) => {
    setBusyId(teacherId);
    setError(null);
    setSuccessMsg(null);
    try {
      await adminManagePartnerApi(teacherId, action);
      setSuccessMsg("بڕیارەکە بە سەرکەوتوویی جێبەجێ کرا.");
      await loadOverview();
    } catch (err: unknown) {
      setError((err as Error)?.message || "کردارەکە سەرکەوتوو نەبوو.");
    } finally {
      setBusyId(null);
    }
  };

  const handleReverseCommission = async (paymentId: string) => {
    setBusyId(paymentId);
    setError(null);
    setSuccessMsg(null);
    try {
      await adminReverseCommissionApi(paymentId, "Refund / Chargeback reversal by Admin");
      setSuccessMsg("کۆمیشنەکە بە سەرکەوتوویی پێچەوانە کرایەوە.");
      await loadOverview();
    } catch (err: unknown) {
      setError((err as Error)?.message || "پێچەوانەکردنەوە سەرکەوتوو نەبوو.");
    } finally {
      setBusyId(null);
    }
  };

  const handlePayoutAction = async (
    payoutId: string,
    action: "approve" | "paid" | "reject"
  ) => {
    setBusyId(payoutId);
    setError(null);
    setSuccessMsg(null);
    try {
      await adminProcessPayoutApi(payoutId, action, txRefs[payoutId], rejectReasons[payoutId]);
      setSuccessMsg("دۆخی پارەدانەکە بە سەرکەوتوویی نوێکرایەوە.");
      await loadOverview();
    } catch (err: unknown) {
      setError((err as Error)?.message || "پرۆسێسکردنی پارەدان سەرکەوتوو نەبوو.");
    } finally {
      setBusyId(null);
    }
  };

  const handleInspectPayout = async (payoutId: string) => {
    if (inspectedPayoutId === payoutId) {
      setInspectedPayoutId(null);
      setInspectedCommissions([]);
      return;
    }
    try {
      const res = await getAdminPayoutCommissionsApi(payoutId);
      setInspectedPayoutId(payoutId);
      setInspectedCommissions(res.commissions || []);
    } catch (err: unknown) {
      setError((err as Error)?.message || "نەتوانرا کۆمیشنەکان باربکرێت.");
    }
  };

  return (
    <div className="space-y-6" dir="rtl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-100 flex items-center gap-2">
            <Users className="w-5 h-5 text-indigo-400" />
            بەڕێوەبردنی هاوبەشانی مامۆستا و ئۆپەراسیۆنی پارەدان
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            چاودێری دارایی، ئازادکردنی خۆکاری ١٤ ڕۆژە، تەرخانکردنی پارەدان و تۆماری وردبینی (Audit)
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href="/partner"
            target="_blank"
            rel="noopener noreferrer"
            className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            پانێڵی مامۆستایان (/partner)
          </a>
          <button
            type="button"
            onClick={() => void loadOverview()}
            disabled={loading}
            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            نوێکردنەوە
          </button>
        </div>
      </div>

      {/* WhatsApp Teacher Invite Card */}
      <div className="bg-slate-900 border border-emerald-500/30 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-bold text-white flex items-center gap-2">
              <MessageCircle className="w-4 h-4 text-emerald-400" />
              بانگهێشتی مامۆستا لە ڕێگەی واتساپەوە
            </h4>
            <p className="text-[11px] text-slate-400 mt-0.5">
              نامەی بانگهێشت بە شێوەی ئۆتۆماتیک ئامادە دەکرێت و مامۆستا دەبات بۆ پەڕەی خۆتۆمارکردن و بینینی یاساکانی بەشداری کردن.
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-full bg-emerald-950/70 border border-emerald-700/50 text-[11px] text-emerald-300 font-semibold">
            WhatsApp Template
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label htmlFor="admin-invite-name" className="block text-xs text-slate-300 mb-1">
              ناوی مامۆستا (دڵخواز)
            </label>
            <input
              id="admin-invite-name"
              type="text"
              value={inviteTeacherName}
              onChange={(e) => setInviteTeacherName(e.target.value)}
              placeholder="نموونە: کاروان ئەحمەد"
              className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-xs"
            />
          </div>
          <div>
            <label htmlFor="admin-invite-phone" className="block text-xs text-slate-300 mb-1">
              ژمارەی واتساپی مامۆستا *
            </label>
            <input
              id="admin-invite-phone"
              type="tel"
              dir="ltr"
              value={invitePhone}
              onChange={(e) => setInvitePhone(e.target.value)}
              placeholder="0750XXXXXXX"
              className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-xs font-mono"
            />
            {invitePhone.trim() && !normalizedWhatsAppPhone && (
              <p className="text-[11px] text-amber-400 mt-1">
                تکایە ژمارەیەکی دروستی عێراق بنووسە (وەک 0750XXXXXXX یان +964750XXXXXXX)
              </p>
            )}
          </div>
        </div>

        <div>
          <label htmlFor="admin-invite-preview" className="block text-xs text-slate-400 mb-1">
            پێشبینینی نامەی بانگهێشت:
          </label>
          <textarea
            id="admin-invite-preview"
            readOnly
            rows={7}
            value={inviteMessage}
            className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-200 text-xs leading-relaxed resize-y"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={!normalizedWhatsAppPhone}
            onClick={() => {
              if (!normalizedWhatsAppPhone) return;
              const waUrl = `https://wa.me/${normalizedWhatsAppPhone}?text=${encodeURIComponent(inviteMessage)}`;
              window.open(waUrl, "_blank", "noopener,noreferrer");
              setSuccessMsg(`نامەی بانگهێشت بۆ واتساپ (${normalizedWhatsAppPhone}) ئامادە کرا.`);
            }}
            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <MessageCircle className="w-4 h-4" />
            ناردن لە واتساپ
          </button>
          <button
            type="button"
            onClick={() => {
              if (typeof navigator !== "undefined" && navigator.clipboard) {
                void navigator.clipboard.writeText(inviteMessage);
                setInviteCopied(true);
                setTimeout(() => setInviteCopied(false), 2500);
              }
            }}
            className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" />
            {inviteCopied ? "کۆپی کرا ✓" : "کۆپیکردنی نامەکە"}
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-950/60 border border-red-800 text-red-300 text-xs flex items-center gap-2" role="alert">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {successMsg && (
        <div className="p-3 rounded-xl bg-emerald-950/60 border border-emerald-800 text-emerald-300 text-xs flex items-center justify-between">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {successMsg}
          </span>
          <button type="button" onClick={() => setSuccessMsg(null)} aria-label="داخستن">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Confirmation Banner */}
      {pendingConfirm && (
        <div className="p-4 rounded-xl bg-amber-950/70 border border-amber-700 text-amber-200 text-xs flex flex-wrap items-center justify-between gap-3">
          <span className="font-semibold">{pendingConfirm.label}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const fn = pendingConfirm.onConfirm;
                setPendingConfirm(null);
                void fn();
              }}
              className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-bold"
            >
              دڵنیام، جێبەجێی بکە
            </button>
            <button
              type="button"
              onClick={() => setPendingConfirm(null)}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
            >
              پاشگەزبوونەوە
            </button>
          </div>
        </div>
      )}

      {/* Operations Financial Summary */}
      {summary && (
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
            <div className="text-[11px] text-slate-400">چاوەڕوان (Pending)</div>
            <div className="text-sm font-bold text-amber-400 mt-1 tabular-nums">{formatIqd(summary.totalPending)}</div>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
            <div className="text-[11px] text-slate-400">ئامادە (Payable)</div>
            <div className="text-sm font-bold text-emerald-400 mt-1 tabular-nums">{formatIqd(summary.totalPayable)}</div>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
            <div className="text-[11px] text-slate-400">تەرخانکراو (Reserved)</div>
            <div className="text-sm font-bold text-indigo-400 mt-1 tabular-nums">{formatIqd(summary.totalReserved)}</div>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
            <div className="text-[11px] text-slate-400">پارەدراو (Paid)</div>
            <div className="text-sm font-bold text-slate-100 mt-1 tabular-nums">{formatIqd(summary.totalPaid)}</div>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
            <div className="text-[11px] text-slate-400">داواکاری نوێ</div>
            <div className="text-sm font-bold text-amber-300 mt-1 tabular-nums">{summary.outstandingRequestsCount}</div>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
            <div className="text-[11px] text-slate-400">پەسەندکراو (چاوەڕێی ناردن)</div>
            <div className="text-sm font-bold text-indigo-300 mt-1 tabular-nums">{summary.approvedAwaitingExecutionCount}</div>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-3">
            <div className="text-[11px] text-slate-400">ڕەتکراوە</div>
            <div className="text-sm font-bold text-rose-400 mt-1 tabular-nums">{summary.rejectedPayoutsCount}</div>
          </div>
        </div>
      )}

      {/* Scheduled Cron Processing Status */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4 text-xs">
        <div className="flex items-center gap-2.5">
          <Clock className="w-4 h-4 text-indigo-400" />
          <div>
            <span className="font-bold text-slate-100">خشتەی خۆکاری ئازادکردنی کۆمیشن (Cron: 0 * * * *)</span>
            <div className="text-slate-400 mt-0.5">
              دوایین جێبەجێکردن:{" "}
              {scheduledStatus?.lastRun
                ? `${scheduledStatus.lastRun.status} (${scheduledStatus.lastRun.released_count}/${scheduledStatus.lastRun.processed_count} ئازادکرا) — ${new Date(scheduledStatus.lastRun.started_at).toLocaleString("en-GB")}`
                : "هێشتا کارپێنەکراوە"}
            </div>
          </div>
        </div>
        <div className="text-slate-400 tabular-nums">
          دوایین سەرکەوتوو:{" "}
          {scheduledStatus?.lastSuccessfulRun?.completed_at
            ? new Date(scheduledStatus.lastSuccessfulRun.completed_at).toLocaleString("en-GB")
            : "—"}
        </div>
      </div>

      {/* Pending Applications */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
        <h3 className="text-sm font-bold text-amber-400">
          داواکارییە چاوەڕوانکراوەکان ({pendingPartners.length})
        </h3>
        {pendingPartners.length === 0 ? (
          <p className="text-xs text-slate-500">هیچ داواکارییەکی نوێ نییە.</p>
        ) : (
          <div className="space-y-2.5">
            {pendingPartners.map((p) => (
              <div
                key={p.id}
                className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl bg-slate-950 border border-slate-800"
              >
                <div>
                  <div className="text-sm font-bold text-slate-100">{p.display_name}</div>
                  <div className="text-xs text-slate-400 mt-0.5">
                    کۆد: <span className="font-mono text-indigo-400">{p.referral_code}</span>
                    {p.school_name ? ` • ${p.school_name}` : ""}
                    {p.subject_specialty ? ` • ${p.subject_specialty}` : ""}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busyId === p.id}
                    onClick={() =>
                      setPendingConfirm({
                        label: `دڵنیایت لە پەسەندکردنی مامۆستا (${p.display_name})؟`,
                        onConfirm: () => handlePartnerAction(p.id, "approve"),
                      })
                    }
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium inline-flex items-center gap-1"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    پەسەندکردن
                  </button>
                  <button
                    type="button"
                    disabled={busyId === p.id}
                    onClick={() =>
                      setPendingConfirm({
                        label: `دڵنیایت لە ڕەتکردنەوەی داواکاری (${p.display_name})؟`,
                        onConfirm: () => handlePartnerAction(p.id, "reject"),
                      })
                    }
                    className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-medium inline-flex items-center gap-1"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    ڕەتکردنەوە
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* All Teacher Partners with Search & Filter */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-bold text-slate-100">
            تۆماری مامۆستایانی هاوبەش ({filteredPartners.length} / {partners.length})
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="گەڕان بە ناو یان کۆد..."
                aria-label="گەڕان بە ناو یان کۆدی مامۆستا"
                className="pr-8 pl-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-100 placeholder:text-slate-500 w-48"
              />
            </div>
            {(["all", "pending", "approved", "suspended", "rejected"] as PartnerFilterStatus[]).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition ${
                  statusFilter === st
                    ? "bg-indigo-600 text-white"
                    : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                }`}
              >
                {st === "all"
                  ? "هەموو"
                  : st === "pending"
                  ? "چاوەڕوان"
                  : st === "approved"
                  ? "چالاک"
                  : st === "suspended"
                  ? "ڕاگیراو"
                  : "ڕەتکراوە"}
              </button>
            ))}
          </div>
        </div>

        {filteredPartners.length === 0 ? (
          <p className="text-xs text-slate-500 py-4 text-center">هیچ مامۆستایەک بەم فلتەرە نەدۆزرایەوە.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2 px-2">مامۆستا</th>
                  <th className="py-2 px-2">کۆد</th>
                  <th className="py-2 px-2">دۆخ</th>
                  <th className="py-2 px-2">قوتابیان</th>
                  <th className="py-2 px-2">چاوەڕوان</th>
                  <th className="py-2 px-2">ئامادە (Payable)</th>
                  <th className="py-2 px-2">تەرخانکراو</th>
                  <th className="py-2 px-2">پارەدراو</th>
                  <th className="py-2 px-2">کردار</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {filteredPartners.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2.5 px-2 font-medium text-slate-100">
                      <button
                        type="button"
                        onClick={() => setSelectedPartner(selectedPartner?.id === p.id ? null : p)}
                        className="hover:text-indigo-400 underline-offset-2 hover:underline text-right"
                      >
                        {p.display_name}
                      </button>
                    </td>
                    <td className="py-2.5 px-2 font-mono text-indigo-400">{p.referral_code}</td>
                    <td className="py-2.5 px-2">{p.status}</td>
                    <td className="py-2.5 px-2 tabular-nums">
                      {p.active_students} / {p.total_students}
                    </td>
                    <td className="py-2.5 px-2 text-amber-400 tabular-nums">{formatIqd(p.pending_balance)}</td>
                    <td className="py-2.5 px-2 text-emerald-400 font-bold tabular-nums">{formatIqd(p.available_balance)}</td>
                    <td className="py-2.5 px-2 text-indigo-400 tabular-nums">{formatIqd(p.reserved_balance || 0)}</td>
                    <td className="py-2.5 px-2 text-slate-300 tabular-nums">{formatIqd(p.paid_balance)}</td>
                    <td className="py-2.5 px-2">
                      {p.status === "approved" ? (
                        <button
                          type="button"
                          disabled={busyId === p.id}
                          onClick={() =>
                            setPendingConfirm({
                              label: `دڵنیایت لە ڕاگرتنی هەژماری (${p.display_name})؟`,
                              onConfirm: () => handlePartnerAction(p.id, "suspend"),
                            })
                          }
                          className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-amber-300 inline-flex items-center gap-1"
                        >
                          <PauseCircle className="w-3 h-3" />
                          ڕاگرتن
                        </button>
                      ) : p.status === "suspended" ? (
                        <button
                          type="button"
                          disabled={busyId === p.id}
                          onClick={() =>
                            setPendingConfirm({
                              label: `دڵنیایت لە چالاککردنەوەی (${p.display_name})؟`,
                              onConfirm: () => handlePartnerAction(p.id, "reactivate"),
                            })
                          }
                          className="px-2.5 py-1 rounded bg-emerald-800 hover:bg-emerald-700 text-emerald-200"
                        >
                          چالاککردنەوە
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Selected Partner Detail View */}
        {selectedPartner && (
          <div className="p-4 rounded-xl bg-slate-950 border border-indigo-800/60 text-xs space-y-2">
            <div className="flex items-center justify-between">
              <div className="font-bold text-indigo-300">وردەکاری هاوبەش: {selectedPartner.display_name}</div>
              <button type="button" onClick={() => setSelectedPartner(null)} aria-label="داخستنی وردەکاری">
                <X className="w-4 h-4 text-slate-400" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-slate-300">
              <div>کۆد: <span className="font-mono text-indigo-400">{selectedPartner.referral_code}</span></div>
              <div>قوتابخانە: {selectedPartner.school_name || "—"}</div>
              <div>پسپۆڕی: {selectedPartner.subject_specialty || "—"}</div>
              <div>مۆبایل: <span dir="ltr">{selectedPartner.phone || "—"}</span></div>
              <div>تۆمارکردن: {new Date(selectedPartner.created_at).toLocaleDateString("en-GB")}</div>
              <div>کۆی کۆمیشن: {formatIqd(selectedPartner.total_commission)}</div>
            </div>
          </div>
        )}
      </div>

      {/* Payout Eligibility & Processing */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
        <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
          <Wallet className="w-4 h-4 text-emerald-400" />
          داواکارییەکانی پارەدان (کەمترین بڕ: 25,000 IQD)
        </h3>
        {payouts.length === 0 ? (
          <p className="text-xs text-slate-500">هیچ داواکاری پارەدانێک نییە.</p>
        ) : (
          <div className="space-y-3">
            {payouts.map((po) => (
              <div
                key={po.id}
                className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 text-xs space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="font-bold text-slate-100 tabular-nums">
                      {po.teacher_name || po.teacher_id} — {formatIqd(po.amount)}
                    </div>
                    <div className="text-slate-400 mt-0.5 tabular-nums">
                      مانگ: {po.accounting_month} • دۆخ:{" "}
                      <span className="text-indigo-300 font-semibold">{po.status}</span>
                      {po.transaction_reference ? ` • Ref: ${po.transaction_reference}` : ""}
                      {po.notes ? ` • ${po.notes}` : ""}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleInspectPayout(po.id)}
                      className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 inline-flex items-center gap-1"
                    >
                      <Eye className="w-3 h-3" />
                      کۆمیشنەکان
                    </button>
                    {po.status === "requested" && (
                      <button
                        type="button"
                        disabled={busyId === po.id}
                        onClick={() =>
                          setPendingConfirm({
                            label: `دڵنیایت لە پەسەندکردنی داواکاری پارەدان (${formatIqd(po.amount)})؟`,
                            onConfirm: () => handlePayoutAction(po.id, "approve"),
                          })
                        }
                        className="px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white"
                      >
                        پەسەندکردن (Approve)
                      </button>
                    )}
                    {po.status === "approved" && (
                      <>
                        <input
                          type="text"
                          placeholder="Transaction Ref..."
                          value={txRefs[po.id] || ""}
                          onChange={(e) => setTxRefs((prev) => ({ ...prev, [po.id]: e.target.value }))}
                          className="px-2.5 py-1 rounded bg-slate-900 border border-slate-700 text-slate-100 text-xs w-36"
                        />
                        <button
                          type="button"
                          disabled={busyId === po.id}
                          onClick={() =>
                            setPendingConfirm({
                              label: `دڵنیایت کە پارەکە (${formatIqd(po.amount)}) بە دەستی نێردراوە؟`,
                              onConfirm: () => handlePayoutAction(po.id, "paid"),
                            })
                          }
                          className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white inline-flex items-center gap-1"
                        >
                          <ShieldCheck className="w-3 h-3" />
                          پارەدرا (Mark Paid)
                        </button>
                      </>
                    )}
                    {(po.status === "requested" || po.status === "approved") && (
                      <>
                        <input
                          type="text"
                          placeholder="هۆکاری ڕەتکردنەوە..."
                          value={rejectReasons[po.id] || ""}
                          onChange={(e) => setRejectReasons((prev) => ({ ...prev, [po.id]: e.target.value }))}
                          className="px-2.5 py-1 rounded bg-slate-900 border border-slate-700 text-slate-100 text-xs w-36"
                        />
                        <button
                          type="button"
                          disabled={busyId === po.id}
                          onClick={() =>
                            setPendingConfirm({
                              label: `دڵنیایت لە ڕەتکردنەوەی ئەم پارەدانە (${formatIqd(po.amount)})؟`,
                              onConfirm: () => handlePayoutAction(po.id, "reject"),
                            })
                          }
                          className="px-2.5 py-1 rounded bg-red-600 hover:bg-red-500 text-white"
                        >
                          ڕەتکردنەوە
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {inspectedPayoutId === po.id && (
                  <div className="p-3 rounded-lg bg-slate-900 border border-slate-800 space-y-1.5">
                    <div className="text-[11px] font-bold text-slate-300">
                      کۆمیشنە تەرخانکراوەکانی ئەم پارەدانە ({inspectedCommissions.length})
                    </div>
                    {inspectedCommissions.length === 0 ? (
                      <div className="text-[11px] text-slate-500">هیچ کۆمیشنێکی تەرخانکراو نییە.</div>
                    ) : (
                      inspectedCommissions.map((c) => (
                        <div key={c.id} className="flex justify-between text-[11px] text-slate-400 tabular-nums">
                          <span className="font-mono">{c.id} ({c.plan_type})</span>
                          <span>{formatIqd(c.teacher_commission)} — {c.status}</span>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Commission Ledger Overview */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
        <h3 className="text-sm font-bold text-slate-100">
          تۆماری کۆمیشن (Commission Ledger — {ledger.length})
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="py-2 px-2">مامۆستا</th>
                <th className="py-2 px-2">پلان</th>
                <th className="py-2 px-2">کۆی پارە</th>
                <th className="py-2 px-2">کۆمیشن</th>
                <th className="py-2 px-2">پشکی زانا</th>
                <th className="py-2 px-2">دۆخ</th>
                <th className="py-2 px-2">کردار</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {ledger.map((item) => (
                <tr key={item.id}>
                  <td className="py-2 px-2 text-slate-200">{item.teacher_name || item.teacher_id}</td>
                  <td className="py-2 px-2">{item.plan_type}</td>
                  <td className="py-2 px-2 tabular-nums">{formatIqd(item.gross_amount)}</td>
                  <td className="py-2 px-2 text-emerald-400 font-bold tabular-nums">{formatIqd(item.teacher_commission)}</td>
                  <td className="py-2 px-2 text-indigo-300 tabular-nums">{formatIqd(item.platform_revenue)}</td>
                  <td className="py-2 px-2">
                    {item.status}
                    {item.payout_id ? " (reserved)" : ""}
                  </td>
                  <td className="py-2 px-2">
                    {(item.status === "pending" || item.status === "payable") && (
                      <button
                        type="button"
                        disabled={busyId === item.payment_id}
                        onClick={() =>
                          setPendingConfirm({
                            label: `دڵنیایت لە پێچەوانەکردنەوەی کۆمیشنی (${formatIqd(item.teacher_commission)})؟`,
                            onConfirm: () => handleReverseCommission(item.payment_id),
                          })
                        }
                        className="px-2 py-1 rounded bg-red-950/70 hover:bg-red-900 text-red-300 inline-flex items-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" />
                        پێچەوانەکردنەوە
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Recent Audit Events */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
        <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
          <FileText className="w-4 h-4 text-indigo-400" />
          تۆماری وردبینی دارایی (Recent Audit Events — {auditLogs.length})
        </h3>
        {auditLogs.length === 0 ? (
          <p className="text-xs text-slate-500">هیچ ڕووداوێکی وردبینی تۆمار نەکراوە.</p>
        ) : (
          <div className="space-y-2 max-h-80 overflow-y-auto">
            {auditLogs.map((a) => (
              <div
                key={a.id}
                className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px]"
              >
                <div>
                  <span className="font-mono font-bold text-indigo-400">{a.event_type}</span>
                  <span className="text-slate-400 mx-1.5">•</span>
                  <span className="text-slate-300">
                    {a.actor_role}:{a.actor_id || "system"}
                  </span>
                  {(a.previous_status || a.new_status) && (
                    <span className="text-slate-400 mr-2">
                      ({a.previous_status || "—"} → {a.new_status || "—"})
                    </span>
                  )}
                </div>
                <span className="text-slate-500 tabular-nums">
                  {new Date(a.created_at).toLocaleString("en-GB")}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
