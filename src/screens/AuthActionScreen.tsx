import { useEffect, useState } from "react";
import {
  GraduationCap,
  CheckCircle2,
  AlertCircle,
  Loader2,
  MailCheck,
  ArrowRight,
  LogIn,
} from "lucide-react";
import {
  getCurrentUser,
  waitForAuthReady,
  inspectEmailActionCode,
  verifyEmailActionCode,
  refreshCurrentUserEmailVerification,
  getErrorMessage,
} from "../services/authService.ts";

export interface AuthActionScreenProps {
  onNavigateToLogin: () => void;
  onNavigateToRegister: () => void;
  onVerificationComplete?: () => void;
}

type ActionPhase =
  | "checking"
  | "ready"
  | "applying"
  | "verified"
  | "already-verified"
  | "error"
  | "continue-check";

export function AuthActionScreen({
  onNavigateToLogin,
  onNavigateToRegister,
  onVerificationComplete,
}: AuthActionScreenProps) {
  const [phase, setPhase] = useState<ActionPhase>("checking");
  const [targetEmail, setTargetEmail] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [oobCode, setOobCode] = useState<string>("");
  const [mode, setMode] = useState<string>("");
  const [isUserVerified, setIsUserVerified] = useState(false);
  const [returnTo, setReturnTo] = useState<"/register" | "/login" | null>(null);

  useEffect(() => {
    let cancelled = false;

    const init = async () => {
      if (typeof window === "undefined") return;
      const params = new URLSearchParams(window.location.search);
      const urlMode = (params.get("mode") || "").trim();
      const urlCode = (params.get("oobCode") || "").trim();
      const rawReturnTo = (params.get("returnTo") || "").trim().replace(/\/+$/, "");
      if (rawReturnTo === "/register" || rawReturnTo === "/login") {
        setReturnTo(rawReturnTo);
      }
      setMode(urlMode);
      setOobCode(urlCode);

      // Hydrate persisted Firebase user first so page refreshes work reliably
      const readyUser = await waitForAuthReady();
      if (cancelled) return;

      if (urlMode === "verifyEmail" && urlCode) {
        try {
          const info = await inspectEmailActionCode(urlCode);
          if (cancelled) return;
          setTargetEmail(info.data?.email || null);
          setPhase("ready");
        } catch (err: unknown) {
          if (cancelled) return;
          const current = readyUser || getCurrentUser();
          if (current && !current.isAnonymous) {
            try {
              const verified = await refreshCurrentUserEmailVerification(current.uid);
              if (cancelled) return;
              if (verified) {
                setTargetEmail(current.email || null);
                setIsUserVerified(true);
                setPhase("already-verified");
                return;
              }
            } catch {
              // Fall through to error display
            }
          }
          setErrorMessage(getErrorMessage(err));
          setPhase("error");
        }
        return;
      }

      if (urlMode && urlMode !== "verifyEmail") {
        setErrorMessage("جۆری کردار پشتگیری ناکرێت. (Unsupported verification mode)");
        setPhase("error");
        return;
      }

      // Direct /auth/action navigation or redirect without oobCode
      const current = readyUser || getCurrentUser();
      if (current && !current.isAnonymous) {
        try {
          const verified = await refreshCurrentUserEmailVerification(current.uid);
          if (cancelled) return;
          setTargetEmail(current.email || null);
          if (verified) {
            setIsUserVerified(true);
            setPhase("verified");
            return;
          }
        } catch {
          // Fall through to continue-check
        }
      }
      if (!cancelled) {
        setPhase("continue-check");
      }
    };

    void init();
    return () => {
      cancelled = true;
    };
  }, []);

  // Automatically return to the requesting screen (/register or /login) after verification succeeds
  useEffect(() => {
    if (phase !== "verified" && phase !== "already-verified") return;
    if (!returnTo) return;
    const timer = setTimeout(() => {
      if (returnTo === "/register") {
        onNavigateToRegister();
      } else {
        onNavigateToLogin();
      }
    }, 1500);
    return () => clearTimeout(timer);
  }, [phase, returnTo, onNavigateToRegister, onNavigateToLogin]);

  const handleConfirmVerification = async () => {
    if (!oobCode || phase === "applying") return;
    setPhase("applying");
    setErrorMessage(null);
    try {
      const result = await verifyEmailActionCode(oobCode);
      const activeUser = await waitForAuthReady();
      setIsUserVerified(Boolean(activeUser?.emailVerified));
      setPhase(result.status === "already-verified" ? "already-verified" : "verified");
    } catch (err: unknown) {
      setErrorMessage(getErrorMessage(err));
      setPhase("error");
    }
  };

  return (
    <div
      dir="rtl"
      className="min-h-screen bg-slate-950 flex flex-col items-center justify-center p-4 sm:p-6 font-sans relative overflow-hidden"
    >
      <div className="absolute top-1/4 -right-32 w-96 h-96 bg-indigo-600/20 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-1/4 -left-32 w-96 h-96 bg-blue-600/15 rounded-full blur-3xl pointer-events-none" />

      <div className="w-full max-w-md bg-slate-900/90 backdrop-blur-xl border border-slate-800 rounded-3xl shadow-2xl p-6 sm:p-8 space-y-6 z-10 text-right">
        <div className="flex flex-col items-center text-center space-y-2">
          <div className="w-14 h-14 bg-indigo-600 rounded-2xl flex items-center justify-center text-white shadow-lg shadow-indigo-500/25">
            <GraduationCap className="w-8 h-8" />
          </div>
          <h1 className="text-2xl font-black text-white">پشتڕاستکردنەوەی ئیمەیڵ</h1>
          <p className="text-xs text-slate-400">ZANA Email Verification</p>
        </div>

        {phase === "checking" && (
          <div className="flex flex-col items-center justify-center py-8 space-y-3 text-slate-300 text-center">
            <Loader2 className="w-8 h-8 animate-spin text-indigo-400" />
            <p className="text-sm font-semibold">پشکنینی لینکی پشتڕاستکردنەوە...</p>
            <p className="text-xs text-slate-400" dir="ltr">Checking verification link...</p>
          </div>
        )}

        {(phase === "ready" || phase === "applying") && (
          <div className="space-y-5">
            <div className="p-4 rounded-2xl bg-indigo-500/10 border border-indigo-500/30 text-indigo-200 space-y-1.5">
              <div className="flex items-center gap-2 font-bold text-sm">
                <MailCheck className="w-5 h-5 text-indigo-400 shrink-0" />
                <span>لینکەکە دروستە و ئامادەی پشتڕاستکردنەوەیە</span>
              </div>
              {targetEmail && (
                <p className="text-xs text-indigo-200/90 leading-relaxed">
                  ئیمەیڵ:{" "}
                  <span dir="ltr" className="font-mono font-bold text-white">
                    {targetEmail}
                  </span>
                </p>
              )}
              <p className="text-xs text-slate-300 leading-relaxed">
                بۆ تەواوکردنی پشتڕاستکردنەوەی هەژمارەکەت، کرتە لە دوگمەی خوارەوە بکە.
              </p>
              <p className="text-[11px] text-slate-400" dir="ltr">
                Click below to confirm and verify your email address.
              </p>
            </div>

            <button
              type="button"
              onClick={handleConfirmVerification}
              disabled={phase === "applying"}
              className="w-full min-h-[48px] py-3.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-sm shadow-lg shadow-indigo-600/25 flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-60"
            >
              {phase === "applying" ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>پشتڕاست دەکرێتەوە... (Verifying...)</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  <span>پشتڕاستکردنەوەی ئیمەیڵەکەم</span>
                </>
              )}
            </button>
          </div>
        )}

        {(phase === "verified" || phase === "already-verified") && (
          <div className="space-y-5">
            <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 space-y-2">
              <div className="flex items-center gap-2 font-bold text-sm text-emerald-300">
                <CheckCircle2 className="w-5 h-5 shrink-0" />
                <span>
                  {phase === "already-verified"
                    ? "ئیمەیڵەکەت پێشتر پشتڕاست کراوەتەوە!"
                    : "ئیمەیڵەکەت بە سەرکەوتوویی پشتڕاست کرایەوە! 🎉"}
                </span>
              </div>
              {targetEmail && (
                <p className="text-xs text-emerald-200/90">
                  هەژمار:{" "}
                  <span dir="ltr" className="font-mono font-bold text-white">
                    {targetEmail}
                  </span>
                </p>
              )}
              <p className="text-xs text-slate-300 leading-relaxed">
                {returnTo === "/register"
                  ? "ئێستا دەگەڕێیتەوە بۆ تەواوکردنی تۆمارکردن..."
                  : returnTo === "/login"
                    ? "ئێستا دەگەڕێیتەوە بۆ چوونەژوورەوە..."
                    : "ئێستا دەتوانیت بچیتە ژوورەوە یان هەنگاوەکانی تۆمارکردن تەواو بکەیت."}
              </p>
              <p className="text-[11px] text-emerald-300/80" dir="ltr">
                {returnTo
                  ? "Email verified! Returning you to the previous screen..."
                  : phase === "already-verified"
                    ? "Your email address is already verified. You can sign in now."
                    : "Email verified successfully. You may now sign in to ZANA."}
              </p>
            </div>

            <div className="space-y-2.5">
              {returnTo === "/register" && (
                <button
                  type="button"
                  onClick={onNavigateToRegister}
                  className="w-full min-h-[48px] py-3.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm flex items-center justify-center gap-2 transition cursor-pointer"
                >
                  <ArrowRight className="w-4 h-4" />
                  <span>گەڕانەوە بۆ تەواوکردنی تۆمارکردن</span>
                </button>
              )}
              {!returnTo && onVerificationComplete && isUserVerified && (
                <button
                  type="button"
                  onClick={onVerificationComplete}
                  className="w-full min-h-[48px] py-3.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm flex items-center justify-center gap-2 transition cursor-pointer"
                >
                  <ArrowRight className="w-4 h-4" />
                  <span>بەردەوامبوون بۆ زانا</span>
                </button>
              )}
              <button
                type="button"
                onClick={onNavigateToLogin}
                className="w-full min-h-[48px] py-3.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-sm flex items-center justify-center gap-2 transition cursor-pointer"
              >
                <LogIn className="w-4 h-4" />
                <span>{returnTo === "/login" ? "گەڕانەوە بۆ چوونەژوورەوە" : "چوونەژوورەوە"}</span>
              </button>
            </div>
          </div>
        )}

        {phase === "continue-check" && (
          <div className="space-y-5">
            <div className="p-4 rounded-2xl bg-slate-800/80 border border-slate-700 text-slate-200 space-y-2">
              <p className="text-sm font-bold">پشکنینی دۆخی ئیمەیڵ</p>
              <p className="text-xs text-slate-300 leading-relaxed">
                {mode && mode !== "verifyEmail"
                  ? "ئەم کردارە لەم پەڕەیەدا پشتگیری ناکرێت. تکایە بچۆ ژوورەوە."
                  : "ئەگەر ئیمەیڵەکەت پشتڕاست کردووەتەوە، دەتوانیت ئێستا بچیتە ژوورەوە یان تۆمارکردن تەواو بکەیت."}
              </p>
              <p className="text-[11px] text-slate-400" dir="ltr">
                If you verified your email, sign in to continue.
              </p>
            </div>
            <div className="space-y-2.5">
              <button
                type="button"
                onClick={onNavigateToLogin}
                className="w-full min-h-[48px] py-3.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-sm flex items-center justify-center gap-2 transition cursor-pointer"
              >
                <LogIn className="w-4 h-4" />
                <span>چوونەژوورەوە</span>
              </button>
              <button
                type="button"
                onClick={onNavigateToRegister}
                className="w-full min-h-[44px] py-3 px-4 rounded-xl border border-slate-700 hover:bg-slate-800 text-slate-300 font-bold text-xs flex items-center justify-center gap-2 transition cursor-pointer"
              >
                <span>گەڕانەوە بۆ تۆمارکردن</span>
              </button>
            </div>
          </div>
        )}

        {phase === "error" && (
          <div className="space-y-5">
            <div
              role="alert"
              className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-200 space-y-2"
            >
              <div className="flex items-center gap-2 font-bold text-sm text-rose-300">
                <AlertCircle className="w-5 h-5 shrink-0" />
                <span>پشتڕاستکردنەوەی ئیمەیڵ سەرکەوتوو نەبوو</span>
              </div>
              <p className="text-xs text-rose-200/90 leading-relaxed">
                {errorMessage ||
                  "لینکی پشتڕاستکردنەوە بەسەرچووە یان پێشتر بەکارهێنراوە. تکایە بچۆ ژوورەوە و داوای لینکێکی نوێ بکە."}
              </p>
              <p className="text-[11px] text-rose-300/80" dir="ltr">
                This verification link is invalid, expired, or already used. Please sign in to request a new link.
              </p>
            </div>

            <div className="space-y-2.5">
              <button
                type="button"
                onClick={onNavigateToLogin}
                className="w-full min-h-[48px] py-3.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-sm flex items-center justify-center gap-2 transition cursor-pointer"
              >
                <LogIn className="w-4 h-4" />
                <span>چوونەژوورەوە و داواکردنی لینکی نوێ</span>
              </button>
              <button
                type="button"
                onClick={onNavigateToRegister}
                className="w-full min-h-[44px] py-3 px-4 rounded-xl border border-slate-700 hover:bg-slate-800 text-slate-300 font-bold text-xs flex items-center justify-center gap-2 transition cursor-pointer"
              >
                <span>گەڕانەوە بۆ تۆمارکردن</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default AuthActionScreen;
