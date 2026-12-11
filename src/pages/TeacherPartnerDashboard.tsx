import React, { useState, useEffect, useMemo, useCallback } from "react";
import {
  Users,
  Copy,
  Check,
  QrCode,
  Wallet,
  Clock,
  CheckCircle2,
  AlertTriangle,
  Download,
  RefreshCw,
  Send,
  GraduationCap,
  ShieldCheck,
  ArrowRight,
  Share2,
  HelpCircle,
  Activity,
  BarChart3,
  Calendar,
  Sparkles,
} from "lucide-react";
import {
  getMyPartnerDashboardApi,
  registerTeacherPartnerApi,
  requestTeacherPayoutApi,
  type PartnerDashboardResponse,
} from "../services/partnershipService.ts";
import { generateQrSvgString } from "../utils/qrCode.ts";

export interface TeacherPartnerDashboardProps {
  onBackToApp?: () => void;
}

const STATUS_LABELS: Record<string, { label: string; nextAction: string; className: string }> = {
  pending: {
    label: "چاوەڕوانی پەسەندکردن",
    nextAction: "داواکارییەکەت لەژێر پێداچوونەوەی ئادمیندایە. دوای پەسەندکردن، کۆدی بانگهێشتەکەت کارا دەبێت.",
    className: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800",
  },
  approved: {
    label: "پەسەندکراو و چالاک",
    nextAction: "هەژمارەکەت چالاکە! بەستەر یان کۆدی QR لەگەڵ قوتابیان هاوبەش بکە بۆ تۆمارکردنی داهات.",
    className: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800",
  },
  rejected: {
    label: "ڕەتکراوەتەوە",
    nextAction: "داواکارییەکەت پەسەند نەکراوە. هۆکارەکەی لە خوارەوە ببینە یان پەیوەندی بە بەڕێوەبەرایەتی زانا بکە.",
    className: "bg-red-50 text-red-700 border-red-200 dark:bg-red-950/50 dark:text-red-300 dark:border-red-800",
  },
  suspended: {
    label: "ڕاگیراوە",
    nextAction: "هەژماری هاوبەشەکەت بە شێوەی کاتی ڕاگیراوە. بۆ چالاککردنەوە پەیوەندی بە ئادمین بکە.",
    className: "bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700",
  },
};

const PAYOUT_STATUS_META: Record<string, { label: string; desc: string; badge: string }> = {
  requested: {
    label: "داواکراو",
    desc: "چاوەڕوانی پێداچوونەوەی ئادمینە",
    badge: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  },
  approved: {
    label: "پەسەندکراو",
    desc: "ئادمین پەسەندی کردووە و لە قۆناغی ناردندایە",
    badge: "bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300",
  },
  paid: {
    label: "پارەدراو",
    desc: "پارەکە بە تەواوی نێردراوە",
    badge: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  },
  rejected: {
    label: "ڕەتکراوە",
    desc: "ڕەتکراوەتەوە و کۆمیشنەکان گەڕێندراونەتەوە بۆ باڵانسی ئامادە",
    badge: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  },
};

const COMMISSION_STATUS_LABELS: Record<string, string> = {
  pending: "چاوەڕوان (١٤ ڕۆژ)",
  payable: "ئامادە (Payable)",
  paid: "پارەدراو",
  reversed: "گەڕێندراوە",
  none: "بێ کۆمیشن",
};

const AUDIT_EVENT_LABELS: Record<string, string> = {
  commission_released: "ئازادکردنی کۆمیشن بۆ باڵانسی ئامادە",
  payout_requested: "داواکاری پارەدان تۆمارکرا",
  payout_approved: "داواکاری پارەدان پەسەندکرا",
  payout_rejected: "داواکاری پارەدان ڕەتکرایەوە",
  payout_paid: "پارەدان بە سەرکەوتوویی جێبەجێ کرا",
  commission_reversed: "کۆمیشن پێچەوانە کرایەوە (Refund)",
  partner_status_changed: "گۆڕینی دۆخی هاوبەشی مامۆستا",
};

export function formatIqdAmount(amount: number): string {
  return `${Math.trunc(amount || 0).toLocaleString("en-US")} IQD`;
}

export function TeacherPartnerDashboard({ onBackToApp }: TeacherPartnerDashboardProps) {
  const [data, setData] = useState<PartnerDashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [shareFeedback, setShareFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  // Registration form
  const [displayName, setDisplayName] = useState("");
  const [invitedName, setInvitedName] = useState("");
  const [isInvited, setIsInvited] = useState(false);
  const [phone, setPhone] = useState("");
  const [schoolName, setSchoolName] = useState("");
  const [subjectSpecialty, setSubjectSpecialty] = useState("");
  const [submittingReg, setSubmittingReg] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("invite") === "1") {
      setIsInvited(true);
    }
    const rawName = (params.get("name") || "").trim().slice(0, 80);
    if (rawName) {
      setInvitedName(rawName);
      setDisplayName((prev) => (prev.trim() ? prev : rawName));
    }
  }, []);

  // Payout form
  const [payoutAmount, setPayoutAmount] = useState("");
  const [payoutNotes, setPayoutNotes] = useState("");
  const [requestingPayout, setRequestingPayout] = useState(false);
  const [payoutFeedback, setPayoutFeedback] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await getMyPartnerDashboardApi();
      setData(res);
    } catch (err: unknown) {
      setError((err as Error)?.message || "نەتوانرا زانیارییەکان باربکرێت.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const partner = data?.partner;
  const qrSvg = useMemo(() => {
    if (!partner?.referral_link) return "";
    return generateQrSvgString(partner.referral_link, 176);
  }, [partner?.referral_link]);

  const handleCopy = async (text: string, which: "code" | "link") => {
    setShareFeedback(null);
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(text);
      } else {
        throw new Error("Clipboard unavailable");
      }
      if (which === "code") {
        setCopiedCode(true);
        setTimeout(() => setCopiedCode(false), 2000);
        setShareFeedback({ type: "ok", text: "کۆدی بانگهێشت کۆپی کرا." });
      } else {
        setCopiedLink(true);
        setTimeout(() => setCopiedLink(false), 2000);
        setShareFeedback({ type: "ok", text: "بەستەری بانگهێشت کۆپی کرا." });
      }
    } catch {
      setShareFeedback({ type: "err", text: "نەتوانرا کۆپی بکرێت؛ تکایە بە دەستی کۆپی بکە." });
    }
  };

  const handleNativeShare = async () => {
    if (!partner) return;
    setShareFeedback(null);
    const shareText = `لە پلاتفۆرمی زانا تۆمار ببە بە بەکارهێنانی کۆدی بانگهێشت: ${partner.referral_code}`;
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: "بانگهێشتنامەی زانا",
          text: shareText,
          url: partner.referral_link,
        });
        setShareFeedback({ type: "ok", text: "بەستەرەکە بە سەرکەوتوویی هاوبەش کرا." });
        return;
      } catch (err: unknown) {
        if ((err as Error)?.name === "AbortError") return;
      }
    }
    await handleCopy(partner.referral_link, "link");
  };

  const handleDownloadQr = () => {
    if (!qrSvg || !partner) return;
    try {
      const blob = new Blob([qrSvg], { type: "image/svg+xml;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `zana-referral-${partner.referral_code}.svg`;
      a.click();
      URL.revokeObjectURL(url);
      setShareFeedback({ type: "ok", text: "وێنەی QR کۆد داگیرا." });
    } catch {
      setShareFeedback({ type: "err", text: "نەتوانرا وێنەی QR دابگیرێت." });
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingReg(true);
    setError(null);
    try {
      await registerTeacherPartnerApi({
        displayName,
        phone: phone || undefined,
        schoolName: schoolName || undefined,
        subjectSpecialty: subjectSpecialty || undefined,
      });
      await loadDashboard();
    } catch (err: unknown) {
      setError((err as Error)?.message || "تۆمارکردن سەرکەوتوو نەبوو.");
    } finally {
      setSubmittingReg(false);
    }
  };

  const handleRequestPayout = async (e: React.FormEvent) => {
    e.preventDefault();
    setRequestingPayout(true);
    setPayoutFeedback(null);
    setError(null);
    try {
      const parsed = payoutAmount.trim() ? parseInt(payoutAmount.trim(), 10) : undefined;
      await requestTeacherPayoutApi(parsed, payoutNotes || undefined);
      setPayoutFeedback("داواکاری پارەدان بە سەرکەوتوویی تۆمارکرا و باڵانسەکە تەرخان کرا.");
      setPayoutAmount("");
      setPayoutNotes("");
      await loadDashboard();
    } catch (err: unknown) {
      setError((err as Error)?.message || "داواکاری پارەدان سەرکەوتوو نەبوو.");
    } finally {
      setRequestingPayout(false);
    }
  };

  if (loading) {
    return (
      <div className="max-w-5xl mx-auto p-6 flex items-center justify-center min-h-[50vh]" dir="rtl" role="status">
        <div className="flex items-center gap-3 text-slate-600 dark:text-slate-300">
          <RefreshCw className="w-5 h-5 animate-spin text-indigo-600" />
          <span>بارکردنی پانێڵی هاوبەشی مامۆستایان...</span>
        </div>
      </div>
    );
  }

  const minThreshold = data?.minPayoutThreshold ?? 25000;
  const availableBalance = Number(partner?.available_balance ?? 0);
  const thresholdProgressPct = Math.min(100, Math.round((availableBalance / minThreshold) * 100));
  const remainingToThreshold = Math.max(0, minThreshold - availableBalance);

  return (
    <div className="max-w-6xl mx-auto p-4 sm:p-6 space-y-6 overflow-x-hidden" dir="rtl">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <GraduationCap className="w-7 h-7 text-indigo-600 shrink-0" />
            بەرنامەی هاوبەشی مامۆستایانی زانا
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
            بانگهێشتکردنی قوتابیان، بەدواداچوونی داهات و داواکردنی پارەدان بە شێوەی شەفاف
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadDashboard()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 focus-visible:ring-2 focus-visible:ring-indigo-500"
            aria-label="نوێکردنەوەی داتا"
          >
            <RefreshCw className="w-4 h-4" />
            نوێکردنەوە
          </button>
          {onBackToApp && (
            <button
              type="button"
              onClick={onBackToApp}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <ArrowRight className="w-4 h-4" />
              گەڕانەوە بۆ زانا
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-sm flex items-center gap-2" role="alert">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {!data?.registered || !partner ? (
        /* ONBOARDING / APPLICATION VIEW */
        <div className="space-y-6">
          {/* Warm Welcome Hero Banner */}
          <div className="rounded-2xl bg-gradient-to-l from-indigo-600 via-indigo-700 to-slate-900 text-white p-5 sm:p-7 shadow-md space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1.5">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/15 text-xs font-semibold">
                  <Sparkles className="w-3.5 h-3.5" />
                  {isInvited ? "بانگهێشتنامەی فەرمی بۆ مامۆستایان" : "بەرنامەی هاوبەشی مامۆستایان"}
                </span>
                <h2 className="text-lg sm:text-2xl font-extrabold">
                  {invitedName
                    ? `بەخێربێیت مامۆستا ${invitedName} بەڕێز بۆ بەرنامەی هاوبەشی زانا!`
                    : "بەخێربێیت مامۆستای بەڕێز بۆ بەرنامەی هاوبەشی زانا!"}
                </h2>
                <p className="text-xs sm:text-sm text-indigo-100 max-w-2xl leading-relaxed">
                  بەشداری بکە لە گەیاندنی فێربوونی زیرەک بە قوتابیان و بە شێوەیەکی شەفاف پشکی داهات وەرگرە لە هەموو بەشداریکردنێکی قوتابییەکانت.
                </p>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1 text-xs">
              <div className="rounded-xl bg-white/10 backdrop-blur-sm px-3.5 py-2.5 border border-white/15">
                <div className="font-bold">١. خۆت تۆمار بکە</div>
                <div className="text-indigo-100 mt-0.5">فۆڕمی خوارەوە پڕبکەرەوە لە کەمتر لە ١ خولەک</div>
              </div>
              <div className="rounded-xl bg-white/10 backdrop-blur-sm px-3.5 py-2.5 border border-white/15">
                <div className="font-bold">٢. کۆد و لینک وەرگرە</div>
                <div className="text-indigo-100 mt-0.5">دوای پەسەندکردنی ئادمین، کۆدی تایبەتت کارا دەبێت</div>
              </div>
              <div className="rounded-xl bg-white/10 backdrop-blur-sm px-3.5 py-2.5 border border-white/15">
                <div className="font-bold">٣. داهاتی شەفاف</div>
                <div className="text-indigo-100 mt-0.5">بەدواداچوونی قوتابییەکان و داواکردنی پارەدان لە پانێڵەکەت</div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
          <form
            onSubmit={handleRegister}
            className="lg:col-span-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 shadow-sm space-y-4"
          >
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                تۆمارکردن وەک مامۆستای هاوبەش
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                دوای ناردنی داواکاری، تیمی ئادمین پێداچوونەوەی بۆ دەکات و کۆدی بانگهێشتەکەت کارا دەکات.
              </p>
            </div>
            <div>
              <label htmlFor="tp-display-name" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                ناوی تەواوی مامۆستا *
              </label>
              <input
                id="tp-display-name"
                type="text"
                required
                minLength={2}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="نموونە: م. کاروان ئەحمەد"
                className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-sm focus-visible:ring-2 focus-visible:ring-indigo-500"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="tp-phone" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  ژمارەی مۆبایل
                </label>
                <input
                  id="tp-phone"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="0750XXXXXXX"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-sm focus-visible:ring-2 focus-visible:ring-indigo-500"
                />
              </div>
              <div>
                <label htmlFor="tp-subject" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  پسپۆڕی بابەت
                </label>
                <input
                  id="tp-subject"
                  type="text"
                  value={subjectSpecialty}
                  onChange={(e) => setSubjectSpecialty(e.target.value)}
                  placeholder="نموونە: کیمیا / بیرکاری"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-sm focus-visible:ring-2 focus-visible:ring-indigo-500"
                />
              </div>
            </div>
            <div>
              <label htmlFor="tp-school" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                قوتابخانە یان پەیمانگە
              </label>
              <input
                id="tp-school"
                type="text"
                value={schoolName}
                onChange={(e) => setSchoolName(e.target.value)}
                placeholder="ناوی قوتابخانە یان پەیمانگە"
                className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-sm focus-visible:ring-2 focus-visible:ring-indigo-500"
              />
            </div>
            <button
              type="submit"
              disabled={submittingReg}
              className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-medium text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60 focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <Send className="w-4 h-4" />
              {submittingReg ? "ناردنی داواکاری..." : "ناردنی داواکاری هاوبەشی"}
            </button>
          </form>

          <div className="lg:col-span-2 bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
            <h3 className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-emerald-600" />
              یاسا و داهاتی بەرنامەی هاوبەشی
            </h3>
            <div className="space-y-3 text-sm text-slate-600 dark:text-slate-300">
              <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="font-semibold text-slate-900 dark:text-white">بەشداریکردنی مانگانە (15,000 IQD)</div>
                <div className="text-emerald-600 dark:text-emerald-400 font-bold mt-1 tabular-nums">
                  پشکی مامۆستا: 5,000 IQD
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="font-semibold text-slate-900 dark:text-white">بەشداریکردنی ساڵانە (95,000 IQD)</div>
                <div className="text-emerald-600 dark:text-emerald-400 font-bold mt-1 tabular-nums">
                  پشکی مامۆستا: 30,000 IQD
                </div>
              </div>
              <ul className="list-disc list-inside space-y-2 text-xs text-slate-600 dark:text-slate-400 pt-1">
                <li><strong>ماوەی پاراستن:</strong> هەر کۆمیشنێک بۆ ماوەی ١٤ ڕۆژ لە دۆخی چاوەڕوانیدا دەپارێزرێت پێش ئەوەی ئامادە بێت بۆ ڕاکێشان.</li>
                <li><strong>کەمترین بڕی پارەدان:</strong> 25,000 IQD.</li>
                <li><strong>پەسەندکردن:</strong> هەموو داواکارییەکانی هاوبەشی و پارەدان پێویستیان بە پەسەندکردنی ئادمین هەیە.</li>
              </ul>
            </div>
          </div>
        </div>
        </div>
      ) : (
        <>
          {/* A. PARTNERSHIP OVERVIEW & REFERRAL SHARING */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 shadow-sm space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">دۆخی هاوبەشی مامۆستا</div>
                  <div className="text-lg font-bold text-slate-900 dark:text-white mt-0.5">
                    {partner.display_name}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5 mt-1 tabular-nums">
                    <Calendar className="w-3.5 h-3.5" />
                    بەرواری تۆمارکردن: {new Date(partner.created_at).toLocaleDateString("en-GB")}
                  </div>
                </div>
                <span
                  className={`px-3 py-1 rounded-full text-xs font-semibold border ${
                    STATUS_LABELS[partner.status]?.className || ""
                  }`}
                >
                  {STATUS_LABELS[partner.status]?.label || partner.status}
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300 space-y-1">
                <div className="font-semibold">هەنگاوی داهاتوو:</div>
                <div>{STATUS_LABELS[partner.status]?.nextAction}</div>
                {partner.rejection_reason && (partner.status === "rejected" || partner.status === "suspended") && (
                  <div className="text-red-600 dark:text-red-400 font-medium pt-1">
                    هۆکار: {partner.rejection_reason}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <div className="text-xs text-slate-500 dark:text-slate-400">کۆدی بانگهێشت</div>
                  <div className="flex items-center justify-between gap-2 mt-1.5">
                    <code className="text-base font-bold tracking-wider text-indigo-600 dark:text-indigo-400">
                      {partner.referral_code}
                    </code>
                    <button
                      type="button"
                      onClick={() => void handleCopy(partner.referral_code, "code")}
                      className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 focus-visible:ring-2 focus-visible:ring-indigo-500"
                      aria-label="کۆپیکردنی کۆدی بانگهێشت"
                    >
                      {copiedCode ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4 text-slate-600 dark:text-slate-300" />}
                    </button>
                  </div>
                </div>

                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <div className="text-xs text-slate-500 dark:text-slate-400">بەستەری بانگهێشت</div>
                  <div className="flex items-center justify-between gap-2 mt-1.5">
                    <span className="text-xs font-mono text-slate-700 dark:text-slate-300 truncate" dir="ltr">
                      {partner.referral_link}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleCopy(partner.referral_link, "link")}
                        className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 focus-visible:ring-2 focus-visible:ring-indigo-500"
                        aria-label="کۆپیکردنی بەستەر"
                      >
                        {copiedLink ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4 text-slate-600 dark:text-slate-300" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleNativeShare()}
                        className="p-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white focus-visible:ring-2 focus-visible:ring-indigo-500"
                        aria-label="هاوبەشکردنی بەستەر"
                      >
                        <Share2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {shareFeedback && (
                <div
                  className={`p-2.5 rounded-lg text-xs ${
                    shareFeedback.type === "ok"
                      ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
                      : "bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300"
                  }`}
                >
                  {shareFeedback.text}
                </div>
              )}

              {/* How students use the referral code */}
              <div className="p-3.5 rounded-xl bg-indigo-50/50 dark:bg-indigo-950/20 border border-indigo-100 dark:border-indigo-900/50 text-xs text-slate-700 dark:text-slate-300 space-y-1">
                <div className="font-bold text-indigo-900 dark:text-indigo-300 flex items-center gap-1.5">
                  <HelpCircle className="w-3.5 h-3.5" />
                  چۆنیەتی بەکارهێنانی کۆد لەلایەن قوتابیانەوە:
                </div>
                <p>
                  قوتابی دەتوانێت بەستەرەکەت بکاتەوە یان کۆدەکە لە کاتی خۆتۆمارکردن یان لە بەشی پرۆفایل (پێش یەکەم پارەدان) بنووسێت.
                  یەکەم کۆدی دروست دەچەسپێت و هەر قوتابییەک تەنها بە یەک مامۆستاوە دەبەسترێتەوە.
                </p>
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 shadow-sm flex flex-col items-center justify-center text-center gap-3">
              <div className="text-sm font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                <QrCode className="w-4 h-4 text-indigo-600" />
                QR کۆدی بانگهێشت
              </div>
              <div
                className="p-2 bg-white rounded-xl border border-slate-200"
                dangerouslySetInnerHTML={{ __html: qrSvg }}
                aria-label="QR کۆدی بەستەری بانگهێشتی مامۆستا"
              />
              <button
                type="button"
                onClick={handleDownloadQr}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline focus-visible:ring-2 focus-visible:ring-indigo-500 rounded"
              >
                <Download className="w-3.5 h-3.5" />
                داگرتنی وێنەی QR (SVG)
              </button>
            </div>
          </div>

          {/* B. FINANCIAL OVERVIEW */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Wallet className="w-5 h-5 text-emerald-600" />
                پوختەی دارایی و باڵانسەکان
              </h2>
              <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                کەمترین بڕ بۆ پارەدان: {formatIqdAmount(minThreshold)}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="p-4 rounded-xl bg-amber-50/50 dark:bg-amber-950/20 border border-amber-200/70 dark:border-amber-900/50">
                <div className="text-xs text-amber-800 dark:text-amber-300 font-medium">کۆمیشنی چاوەڕوان (Pending)</div>
                <div className="text-xl font-bold text-amber-700 dark:text-amber-400 mt-1 tabular-nums">
                  {formatIqdAmount(partner.pending_balance)}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  بۆ ماوەی ١٤ ڕۆژ دوای پارەدانی قوتابی لەم بەشەدا دەپارێزرێت.
                </p>
              </div>
              <div className="p-4 rounded-xl bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-200/70 dark:border-emerald-900/50">
                <div className="text-xs text-emerald-800 dark:text-emerald-300 font-medium">باڵانسی ئامادە (Available)</div>
                <div className="text-xl font-bold text-emerald-700 dark:text-emerald-400 mt-1 tabular-nums">
                  {formatIqdAmount(partner.available_balance)}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  دوای تێپەڕبوونی ١٤ ڕۆژ، ئامادەیە بۆ داواکردنی پارەدان.
                </p>
              </div>
              <div className="p-4 rounded-xl bg-indigo-50/50 dark:bg-indigo-950/20 border border-indigo-200/70 dark:border-indigo-900/50">
                <div className="text-xs text-indigo-800 dark:text-indigo-300 font-medium">باڵانسی تەرخانکراو (Reserved)</div>
                <div className="text-xl font-bold text-indigo-700 dark:text-indigo-400 mt-1 tabular-nums">
                  {formatIqdAmount(partner.reserved_balance || 0)}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  بۆ داواکاری پارەدانی ئێستات تەرخان کراوە تا ئادمین دەینێرێت.
                </p>
              </div>
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <div className="text-xs text-slate-700 dark:text-slate-300 font-medium">کۆی پارەدراو (Paid)</div>
                <div className="text-xl font-bold text-slate-900 dark:text-white mt-1 tabular-nums">
                  {formatIqdAmount(partner.paid_balance)}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                  کۆی ئەو بڕانەی تا ئێستا بۆت خەرج کراون.
                </p>
              </div>
            </div>

            {/* Minimum Payout Progress */}
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  بەرەو کەمترین بڕی پارەدان ({formatIqdAmount(minThreshold)})
                </span>
                <span className="tabular-nums font-bold text-indigo-600 dark:text-indigo-400">
                  {thresholdProgressPct}%
                </span>
              </div>
              <div className="w-full h-2.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-indigo-600 transition-all duration-300"
                  style={{ width: `${thresholdProgressPct}%` }}
                />
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {remainingToThreshold === 0
                  ? "باڵانسی ئامادەکراوت گەیشتووەتە کەمترین بڕ و دەتوانیت داوای پارەدان بکەیت."
                  : `تەنها ${formatIqdAmount(remainingToThreshold)} ماوە بۆ گەیشتن بە کەمترین بڕی پارەدان.`}
              </div>
            </div>
          </div>

          {/* C. REFERRAL PERFORMANCE */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 shadow-sm space-y-4">
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <BarChart3 className="w-5 h-5 text-indigo-600" />
              ئەدای بانگهێشتکردن (داتای ڕاستەقینە)
            </h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <div className="text-[11px] text-slate-500">کۆی قوتابیان</div>
                <div className="text-xl font-bold text-slate-900 dark:text-white mt-1 tabular-nums">
                  {data.performance?.totalStudents ?? partner.total_students}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <div className="text-[11px] text-slate-500">قوتابیانی چالاک</div>
                <div className="text-xl font-bold text-emerald-600 dark:text-emerald-400 mt-1 tabular-nums">
                  {data.performance?.activeStudents ?? partner.active_students}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <div className="text-[11px] text-slate-500">بەشداریکردنی چاوەڕوان</div>
                <div className="text-xl font-bold text-amber-600 dark:text-amber-400 mt-1 tabular-nums">
                  {data.performance?.pendingSubscriptions ?? 0}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <div className="text-[11px] text-slate-500">پلانی مانگانە</div>
                <div className="text-xl font-bold text-indigo-600 dark:text-indigo-400 mt-1 tabular-nums">
                  {data.performance?.monthlyCount ?? 0}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <div className="text-[11px] text-slate-500">پلانی ساڵانە</div>
                <div className="text-xl font-bold text-indigo-600 dark:text-indigo-400 mt-1 tabular-nums">
                  {data.performance?.annualCount ?? 0}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                <div className="text-[11px] text-slate-500">کۆی کۆمیشن</div>
                <div className="text-base font-bold text-slate-900 dark:text-white mt-1 tabular-nums">
                  {formatIqdAmount(data.performance?.totalEarnedCommission ?? partner.total_commission)}
                </div>
              </div>
            </div>
          </div>

          {/* Payout Request Form */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  داواکردنی پارەدان
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  پارەدان بە شێوەی دەستی لەلایەن ئادمینەوە دەنێردرێت دوای پەسەندکردن.
                </p>
              </div>
              <span
                className={`px-3 py-1 rounded-full text-xs font-semibold ${
                  data.eligibleForPayout
                    ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
                    : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                {data.eligibleForPayout ? "شایستەی پارەدانە" : "هێشتا نەگەیشتووەتە کەمترین بڕ"}
              </span>
            </div>
            {payoutFeedback && (
              <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs">
                {payoutFeedback}
              </div>
            )}
            <form onSubmit={handleRequestPayout} className="flex flex-col sm:flex-row sm:items-end gap-3">
              <div className="w-full sm:w-48">
                <label htmlFor="payout-amount" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  بڕ (IQD)
                </label>
                <input
                  id="payout-amount"
                  type="number"
                  min={minThreshold}
                  step={5000}
                  value={payoutAmount}
                  onChange={(e) => setPayoutAmount(e.target.value)}
                  placeholder={String(Math.max(minThreshold, availableBalance))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm tabular-nums"
                />
              </div>
              <div className="flex-1">
                <label htmlFor="payout-notes" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  تێبینی (ژمارەی FastPay / FIB)
                </label>
                <input
                  id="payout-notes"
                  type="text"
                  value={payoutNotes}
                  onChange={(e) => setPayoutNotes(e.target.value)}
                  placeholder="ژمارەی جزدانی فاستپەی یان FIB بنووسە"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>
              <button
                type="submit"
                disabled={requestingPayout || !data.eligibleForPayout}
                className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                {requestingPayout ? "ناردن..." : "داواکردنی پارەدان"}
              </button>
            </form>
          </div>

          {/* D. REFERRED STUDENTS */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 shadow-sm">
            <h2 className="text-base font-bold text-slate-900 dark:text-white mb-4 flex items-center gap-2">
              <Users className="w-5 h-5 text-indigo-600" />
              قوتابیانی بانگهێشتکراو ({data.students?.length || 0})
            </h2>
            {!data.students || data.students.length === 0 ? (
              <p className="text-sm text-slate-500 dark:text-slate-400">
                هێشتا هیچ قوتابییەک بە کۆدی تۆ تۆمار نەکراوە. بەستەرەکەت هاوبەش بکە بۆ دەستپێکردن.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-right">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 px-3 font-medium">قوتابی</th>
                      <th className="py-2.5 px-3 font-medium">مۆبایل (پارێزراو)</th>
                      <th className="py-2.5 px-3 font-medium">بەروار</th>
                      <th className="py-2.5 px-3 font-medium">پلان</th>
                      <th className="py-2.5 px-3 font-medium">دۆخی بەشداریکردن</th>
                      <th className="py-2.5 px-3 font-medium">دۆخی کۆمیشن</th>
                      <th className="py-2.5 px-3 font-medium">کۆمیشن</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {data.students.map((s) => (
                      <tr key={s.studentId}>
                        <td className="py-3 px-3 font-medium text-slate-900 dark:text-white">
                          {s.displayName}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs text-slate-600 dark:text-slate-300" dir="ltr">
                          {s.maskedPhone}
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-500 tabular-nums">
                          {new Date(s.registeredAt).toLocaleDateString("en-GB")}
                        </td>
                        <td className="py-3 px-3 text-xs">
                          {s.planType === "yearly" || s.planType === "annual"
                            ? "ساڵانە"
                            : s.planType === "monthly"
                            ? "مانگانە"
                            : "ئەزموونی"}
                        </td>
                        <td className="py-3 px-3 text-xs">
                          <span
                            className={`px-2 py-0.5 rounded-full font-medium ${
                              s.subscriptionStatus === "active"
                                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
                                : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                            }`}
                          >
                            {s.subscriptionStatus === "active" ? "چالاک" : s.subscriptionStatus}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-600 dark:text-slate-300">
                          {COMMISSION_STATUS_LABELS[s.commissionStatus || "none"] || s.commissionStatus}
                        </td>
                        <td className="py-3 px-3 font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                          {formatIqdAmount(s.teacherCommission)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* E. PAYOUT HISTORY & REAL ACTIVITY TIMELINE */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 shadow-sm">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-4 flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                مێژووی پارەدانەکان (Payout History)
              </h2>
              {!data.payouts || data.payouts.length === 0 ? (
                <p className="text-sm text-slate-500">هیچ داواکاری پارەدانێک تۆمار نەکراوە.</p>
              ) : (
                <div className="space-y-3">
                  {data.payouts.map((p) => {
                    const meta = PAYOUT_STATUS_META[p.status] || {
                      label: p.status,
                      desc: "",
                      badge: "bg-slate-100 text-slate-700",
                    };
                    return (
                      <div
                        key={p.id}
                        className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-100 dark:border-slate-800 text-xs space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="font-bold text-slate-900 dark:text-white tabular-nums">
                            {formatIqdAmount(p.amount)} ({p.accounting_month})
                          </div>
                          <span className={`px-2.5 py-0.5 rounded-full font-semibold ${meta.badge}`}>
                            {meta.label}
                          </span>
                        </div>
                        {meta.desc && <div className="text-[11px] text-slate-500 dark:text-slate-400">{meta.desc}</div>}
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                          <div>داواکردن: {new Date(p.requested_at).toLocaleDateString("en-GB")}</div>
                          {p.processed_at && <div>پەسەندکردن/پێداچوونەوە: {new Date(p.processed_at).toLocaleDateString("en-GB")}</div>}
                          {p.paid_at && <div>پارەدان: {new Date(p.paid_at).toLocaleDateString("en-GB")}</div>}
                        </div>
                        {p.transaction_reference && (
                          <div className="text-[11px] text-slate-600 dark:text-slate-300 font-mono">
                            Ref: {p.transaction_reference}
                          </div>
                        )}
                        {p.status === "rejected" && p.notes && (
                          <div className="text-[11px] text-red-600 dark:text-red-400">
                            هۆکاری ڕەتکردنەوە: {p.notes}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 shadow-sm">
              <h2 className="text-base font-bold text-slate-900 dark:text-white mb-4 flex items-center gap-2">
                <Activity className="w-5 h-5 text-indigo-600" />
                تۆماری چالاکییەکان (Activity Timeline)
              </h2>
              {(!data.recentActivity || data.recentActivity.length === 0) &&
              (!data.recentCommissions || data.recentCommissions.length === 0) ? (
                <p className="text-sm text-slate-500">هیچ چالاکییەکی تۆمارکراو نییە.</p>
              ) : (
                <div className="space-y-3">
                  {(data.recentActivity && data.recentActivity.length > 0
                    ? data.recentActivity.map((act) => ({
                        id: act.id,
                        title: AUDIT_EVENT_LABELS[act.event_type] || act.event_type,
                        subtitle:
                          act.previous_status || act.new_status
                            ? `${act.previous_status || "—"} → ${act.new_status || "—"}`
                            : act.actor_role,
                        timestamp: act.created_at,
                      }))
                    : (data.recentCommissions || []).slice(0, 10).map((c) => ({
                        id: c.id,
                        title: `${c.plan_type === "annual" ? "پلانی ساڵانە" : "پلانی مانگانە"} — ${formatIqdAmount(c.teacher_commission)}`,
                        subtitle: `دۆخ: ${COMMISSION_STATUS_LABELS[c.status] || c.status}`,
                        timestamp: c.created_at,
                      }))
                  ).map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-100 dark:border-slate-800 text-xs"
                    >
                      <div>
                        <div className="font-semibold text-slate-900 dark:text-white">{item.title}</div>
                        <div className="text-slate-500 mt-0.5">{item.subtitle}</div>
                      </div>
                      <span className="text-[11px] text-slate-400 tabular-nums shrink-0">
                        <Clock className="w-3 h-3 inline ml-1" />
                        {new Date(item.timestamp).toLocaleDateString("en-GB")}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
