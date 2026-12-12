import React, { useState, useMemo, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import {
  X,
  Search,
  CheckCircle2,
  ChevronRight,
  ChevronDown,
  ShieldCheck,
  AlertCircle,
  Copy,
  Check,
  Lock,
  ArrowLeft,
  FileText,
  RotateCcw,
} from "lucide-react";
import { Investor } from "../types";
import { useAppContext } from "../utils/AppContext";
import { formatINR } from "../utils/mockData";
import { getUnifiedBankBalance } from "../utils/bankBalance";
import { useMobileBackNavigation } from "../hooks/useMobileBackNavigation";

interface InvestorTransferModalProps {
  isOpen: boolean;
  onClose: () => void;
  sender: Investor;
  senderBalance: number;
  onViewStatement?: () => void;
}

function roundCurrency(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

function formatInputIndian(raw: string): string {
  if (!raw) return "";
  const [intPart, decPart] = raw.split(".");
  const cleanInt = intPart.replace(/^0+(?=\d)/, "");
  const formattedInt = cleanInt ? Number(cleanInt).toLocaleString("en-IN") : "0";
  return decPart !== undefined ? `${formattedInt}.${decPart}` : formattedInt;
}

function maskAccountNumber(acc?: string): string {
  const digits = String(acc || "").trim();
  if (!digits) return "0000";
  return digits.slice(-4);
}

// Convert numbers to Indian numbering words (Lakhs, Crores, Thousands)
function numberToWordsIndian(num: number): string {
  if (isNaN(num) || num <= 0) return "";
  const units = [
    "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
    "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen",
    "Seventeen", "Eighteen", "Nineteen",
  ];
  const tens = [
    "", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety",
  ];

  function convertTwoDigits(n: number): string {
    if (n < 20) return units[n];
    const unit = n % 10;
    return tens[Math.floor(n / 10)] + (unit ? " " + units[unit] : "");
  }

  function convertThreeDigits(n: number): string {
    const hundred = Math.floor(n / 100);
    const rest = n % 100;
    let res = "";
    if (hundred) res += units[hundred] + " Hundred";
    if (hundred && rest) res += " and ";
    if (rest) res += convertTwoDigits(rest);
    return res;
  }

  const rounded = roundCurrency(num);
  const integerPart = Math.floor(rounded);
  const paisePart = Math.round((rounded - integerPart) * 100);

  if (integerPart === 0 && paisePart === 0) return "Zero Rupees";

  const crore = Math.floor(integerPart / 10000000);
  const lakh = Math.floor((integerPart % 10000000) / 100000);
  const thousand = Math.floor((integerPart % 100000) / 1000);
  const hundred = integerPart % 1000;

  let words = "";
  if (crore) words += convertThreeDigits(crore) + " Crore ";
  if (lakh) words += convertThreeDigits(lakh) + " Lakh ";
  if (thousand) words += convertThreeDigits(thousand) + " Thousand ";
  if (hundred) words += convertThreeDigits(hundred) + " ";

  const rupeesText = words.trim() ? `${words.trim()} Rupees` : "";
  const paiseText = paisePart > 0 ? `${convertTwoDigits(paisePart)} Paise` : "";
  if (rupeesText && paiseText) return `${rupeesText} and ${paiseText} Only`;
  if (paiseText) return `${paiseText} Only`;
  return `${rupeesText} Only`;
}

const QUICK_CHIPS = [1000, 5000, 10000, 25000, 50000, 100000];

export default function InvestorTransferModal({
  isOpen,
  onClose,
  sender,
  senderBalance,
  onViewStatement,
}: InvestorTransferModalProps) {
  const { state, dispatch } = useAppContext();

  const [searchQuery, setSearchQuery] = useState("");
  const [selectedRecipientId, setSelectedRecipientId] = useState<string | null>(null);
  const [amountRaw, setAmountRaw] = useState("");
  const [paymentNote, setPaymentNote] = useState("");
  const [showFullBankDetails, setShowFullBankDetails] = useState(false);

  const [isProcessing, setIsProcessing] = useState(false);
  const [transferError, setTransferError] = useState<string | null>(null);
  const [transferReceipt, setTransferReceipt] = useState<{
    utr: string;
    amount: number;
    sender: Investor;
    recipient: Investor;
    note: string;
    date: string;
    senderRemainingBalance: number;
    recipientUpdatedBalance: number;
  } | null>(null);

  const [copiedUtr, setCopiedUtr] = useState(false);
  const amountInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const isSubmittingRef = useRef(false);

  // Resolve latest sender and recipient from live AppContext state
  const liveSender = useMemo(
    () => state.investors.find((i) => i.id === sender.id) || sender,
    [state.investors, sender]
  );

  const selectedRecipient = useMemo(
    () =>
      selectedRecipientId
        ? state.investors.find((i) => i.id === selectedRecipientId) || null
        : null,
    [state.investors, selectedRecipientId]
  );

  const liveSenderBalance = useMemo(() => {
    const computed = getUnifiedBankBalance(
      liveSender.name,
      state.businesses,
      state.investors,
      state.investments,
      state.settings
    );
    return roundCurrency(Number.isFinite(computed) ? computed : senderBalance);
  }, [liveSender.name, state.businesses, state.investors, state.investments, state.settings, senderBalance]);

  const recipientCurrentBalance = useMemo(() => {
    if (!selectedRecipient) return 0;
    return roundCurrency(
      getUnifiedBankBalance(
        selectedRecipient.name,
        state.businesses,
        state.investors,
        state.investments,
        state.settings
      )
    );
  }, [selectedRecipient, state.businesses, state.investors, state.investments, state.settings]);

  const filteredInvestors = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const otherInvestors = state.investors.filter((i) => i.id !== liveSender.id);

    if (!q) {
      return otherInvestors.slice(0, 8);
    }

    return otherInvestors
      .filter(
        (i) =>
          (i.investorId && i.investorId.toLowerCase().includes(q)) ||
          (i.id && i.id.toLowerCase().includes(q)) ||
          (i.name && i.name.toLowerCase().includes(q)) ||
          (i.bankDetails?.accountHolderName &&
            i.bankDetails.accountHolderName.toLowerCase().includes(q)) ||
          (i.bankDetails?.bankName &&
            i.bankDetails.bankName.toLowerCase().includes(q)) ||
          (i.bankDetails?.accountNumber &&
            String(i.bankDetails.accountNumber).toLowerCase().includes(q))
      )
      .slice(0, 12);
  }, [state.investors, liveSender.id, searchQuery]);

  const parsedAmount = useMemo(() => {
    const n = parseFloat(amountRaw);
    return Number.isFinite(n) ? roundCurrency(n) : 0;
  }, [amountRaw]);

  const maxPayable = useMemo(() => Math.max(0, liveSenderBalance), [liveSenderBalance]);
  const isInsufficient = parsedAmount > maxPayable;
  const isValidAmount = parsedAmount > 0 && !isInsufficient;
  const projectedRemaining = useMemo(
    () => roundCurrency(liveSenderBalance - parsedAmount),
    [liveSenderBalance, parsedAmount]
  );

  // Auto-focus amount input cleanly when a recipient is selected
  useEffect(() => {
    if (isOpen && selectedRecipient && !transferReceipt && !isProcessing) {
      const t = setTimeout(() => {
        amountInputRef.current?.focus();
      }, 60);
      return () => clearTimeout(t);
    }
  }, [isOpen, selectedRecipient, transferReceipt, isProcessing]);

  const handleResetStateOnly = () => {
    setSelectedRecipientId(null);
    setSearchQuery("");
    setAmountRaw("");
    setPaymentNote("");
    setShowFullBankDetails(false);
    setTransferReceipt(null);
    setTransferError(null);
    setCopiedUtr(false);
    isSubmittingRef.current = false;
  };

  const handleClose = () => {
    if (isProcessing) return;
    handleResetStateOnly();
    onClose();
  };

  useMobileBackNavigation(isOpen, handleClose);

  const handleSelectRecipient = (recipient: Investor) => {
    setSelectedRecipientId(recipient.id);
    setShowFullBankDetails(false);
    setTransferError(null);
  };

  const handleAmountChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const stripped = e.target.value.replace(/,/g, "").replace(/[^\d.]/g, "");
    if (stripped === "") {
      setAmountRaw("");
      setTransferError(null);
      return;
    }
    // Allow digits + single decimal point with up to 2 decimal places
    const match = stripped.match(/^(\d*)(?:\.(\d{0,2}))?/);
    if (!match) return;
    const intPart = (match[1] || "").slice(0, 10);
    const decPart = match[2];
    const nextRaw = decPart !== undefined ? `${intPart || "0"}.${decPart}` : intPart;
    setAmountRaw(nextRaw);
    setTransferError(null);
  };

  const handleQuickAmount = (val: number) => {
    if (maxPayable <= 0) return;
    const clamped = roundCurrency(Math.min(val, maxPayable));
    setAmountRaw(String(clamped));
    setTransferError(null);
    amountInputRef.current?.focus();
  };

  const handleMaxAmount = () => {
    if (maxPayable <= 0) return;
    setAmountRaw(String(maxPayable));
    setTransferError(null);
    amountInputRef.current?.focus();
  };

  const handleExecuteTransfer = async () => {
    if (isSubmittingRef.current || isProcessing) return;
    if (!selectedRecipient || !isValidAmount) return;

    isSubmittingRef.current = true;
    setIsProcessing(true);
    setTransferError(null);

    try {
      const cleanAmount = roundCurrency(parsedAmount);
      const freshSender = state.investors.find((i) => i.id === liveSender.id) || liveSender;
      const freshRecipient =
        state.investors.find((i) => i.id === selectedRecipient.id) || selectedRecipient;

      const freshSenderBalance = roundCurrency(
        getUnifiedBankBalance(
          freshSender.name,
          state.businesses,
          state.investors,
          state.investments,
          state.settings
        )
      );

      if (cleanAmount <= 0 || cleanAmount > freshSenderBalance) {
        setTransferError("Available margin changed. Please enter a valid amount within balance.");
        setIsProcessing(false);
        isSubmittingRef.current = false;
        return;
      }

      const freshRecipientBefore = roundCurrency(
        getUnifiedBankBalance(
          freshRecipient.name,
          state.businesses,
          state.investors,
          state.investments,
          state.settings
        )
      );

      const nowIso = new Date().toISOString();
      const utr = `RMUPI${Date.now()}${Math.floor(100 + Math.random() * 900)}`;
      const trimmedNote = paymentNote.trim();
      const noteSuffix = trimmedNote ? ` · Note: ${trimmedNote}` : "";

      const senderFundHistory = [
        ...(freshSender.fundHistory || []),
        {
          id: `tx_out_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          amount: cleanAmount,
          type: "WITHDRAW" as const,
          category: "transfer",
          date: nowIso,
          title: `Paid to ${freshRecipient.name}`,
          description: `Radhika UPI to A/c ${freshRecipient.bankDetails?.accountNumber || freshRecipient.investorId} (${freshRecipient.bankDetails?.bankName || "Bank"})${noteSuffix} · UTR: ${utr}`,
          recipientId: freshRecipient.id,
          recipientInvestorId: freshRecipient.investorId,
          recipientName: freshRecipient.name,
          utr,
        },
      ];

      const recipientFundHistory = [
        ...(freshRecipient.fundHistory || []),
        {
          id: `tx_in_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          amount: cleanAmount,
          type: "ADD" as const,
          category: "transfer",
          date: nowIso,
          title: `Received from ${freshSender.name}`,
          description: `Radhika UPI from ${freshSender.name} (ID: ${freshSender.investorId || freshSender.id})${noteSuffix} · UTR: ${utr}`,
          senderId: freshSender.id,
          senderInvestorId: freshSender.investorId,
          senderName: freshSender.name,
          utr,
        },
      ];

      const updatedSender: Investor = {
        ...freshSender,
        fundHistory: senderFundHistory,
      };

      const updatedRecipient: Investor = {
        ...freshRecipient,
        fundHistory: recipientFundHistory,
      };

      await Promise.all([
        dispatch({ type: "UPDATE_INVESTOR", payload: updatedSender }),
        dispatch({ type: "UPDATE_INVESTOR", payload: updatedRecipient }),
        new Promise((resolve) => setTimeout(resolve, 650)),
      ]);

      setTransferReceipt({
        utr,
        amount: cleanAmount,
        sender: updatedSender,
        recipient: updatedRecipient,
        note: trimmedNote,
        date: nowIso,
        senderRemainingBalance: roundCurrency(freshSenderBalance - cleanAmount),
        recipientUpdatedBalance: roundCurrency(freshRecipientBefore + cleanAmount),
      });
    } catch (err) {
      console.error("Transfer error:", err);
      setTransferError("Unable to complete transfer. Please retry.");
    } finally {
      setIsProcessing(false);
      isSubmittingRef.current = false;
    }
  };

  const copyUtr = (utr: string) => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(utr);
    }
    setCopiedUtr(true);
    setTimeout(() => setCopiedUtr(false), 2000);
  };

  if (!isOpen) return null;

  const formattedDisplayAmount = formatInputIndian(amountRaw);
  const amountSizeClass =
    formattedDisplayAmount.length > 11
      ? "text-[28px] sm:text-[32px]"
      : formattedDisplayAmount.length > 8
      ? "text-[34px] sm:text-[38px]"
      : "text-[42px] sm:text-[48px]";

  return createPortal(
    <div
      className="fixed inset-0 z-[120] bg-black/45 dark:bg-black/75 flex items-end sm:items-center justify-center sm:p-4 overflow-y-auto animate-fade-in"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="cred-modal-shell w-full max-w-[460px] rounded-t-[26px] sm:rounded-[24px] overflow-hidden my-0 sm:my-auto relative">
        {/* Top Subtle Grab Handle on Mobile */}
        <div className="sm:hidden flex justify-center pt-2.5 pb-0.5">
          <div className="w-10 h-1 rounded-full bg-black/15 dark:bg-white/15" />
        </div>

        {/* --- CRED Header --- */}
        <div className="px-5 pt-4 pb-4 border-b cred-hairline flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {selectedRecipient && !transferReceipt && !isProcessing ? (
              <button
                type="button"
                onClick={() => {
                  setSelectedRecipientId(null);
                  setTransferError(null);
                  setTimeout(() => searchInputRef.current?.focus(), 40);
                }}
                aria-label="Back to investor list"
                className="w-10 h-10 -ml-1 rounded-full cred-surface cred-row-interactive flex items-center justify-center cred-text-primary transition-colors shrink-0 cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            ) : (
              <div className="w-10 h-10 rounded-full cred-surface flex items-center justify-center shrink-0">
                <span className="text-[15px] font-bold tracking-tight cred-text-accent">
                  R₹
                </span>
              </div>
            )}

            <div className="min-w-0">
              <h3 className="text-[16px] sm:text-[17px] font-bold tracking-tight cred-text-primary truncate">
                Radhika UPI Payment
              </h3>
              <p className="text-[11px] cred-text-secondary flex items-center gap-1.5 mt-0.5 truncate">
                <Lock className="w-3 h-3 cred-text-accent shrink-0" />
                <span className="truncate">Radhika Marchant End-to-End Encrypted Transaction</span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleClose}
            disabled={isProcessing}
            aria-label="Close payment window"
            className="w-10 h-10 -mr-1.5 rounded-full cred-row-interactive flex items-center justify-center cred-text-secondary transition-colors disabled:opacity-40 shrink-0 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* --- STAGE 3: PROCESSING OVERLAY --- */}
        {isProcessing && selectedRecipient ? (
          <div className="px-6 py-14 flex flex-col items-center justify-center text-center space-y-6 animate-fade-in">
            <div className="relative w-24 h-24 flex items-center justify-center">
              <div className="absolute inset-0 rounded-full border border-[var(--cred-accent-border)] cred-ring-pulse" />
              <div className="w-16 h-16 rounded-full cred-surface flex items-center justify-center">
                <Lock className="w-7 h-7 cred-text-accent" />
              </div>
            </div>
            <div className="space-y-1.5">
              <p className="text-[11px] uppercase tracking-[0.2em] cred-text-accent font-semibold">
                Authenticating Payment
              </p>
              <h2 className="text-[28px] font-bold cred-text-primary tabular-nums">
                ₹{formatINR(parsedAmount).replace("₹", "")}
              </h2>
              <p className="text-[13px] cred-text-secondary">
                Settling to <span className="cred-text-primary font-medium">{selectedRecipient.name}</span>
              </p>
            </div>
            <p className="text-[11px] cred-text-muted">
              Updating Radhika Marchant ledger &amp; generating UTR reference
            </p>
          </div>
        ) : transferReceipt ? (
          /* --- STAGE 4: AUTHENTIC CRED RECEIPT --- */
          <div className="p-5 sm:p-6 space-y-5 max-h-[82vh] overflow-y-auto animate-fade-in">
            <div className="text-center pt-1 pb-2 space-y-2">
              <div className="w-14 h-14 rounded-full cred-emerald-badge flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-8 h-8" />
              </div>

              <p className="text-[11px] font-semibold tracking-[0.18em] cred-text-emerald uppercase pt-1">
                Payment Successful · ટ્રાન્સફર સફળ
              </p>

              <h2 className="text-[36px] sm:text-[40px] font-bold cred-text-primary tracking-tight tabular-nums leading-none">
                ₹{formatINR(transferReceipt.amount).replace("₹", "")}
              </h2>

              <p className="text-[12px] cred-text-accent font-medium">
                {numberToWordsIndian(transferReceipt.amount)}
              </p>

              <p className="text-[11px] cred-text-muted">
                {new Date(transferReceipt.date).toLocaleString("en-IN", {
                  day: "2-digit",
                  month: "short",
                  year: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </p>
            </div>

            {/* Ticket Ledger Sheet */}
            <div className="cred-surface rounded-[18px] p-4 space-y-3 text-[13px]">
              <div className="flex justify-between items-start gap-4 pb-3 border-b cred-hairline">
                <span className="cred-text-secondary">Paid To</span>
                <div className="text-right">
                  <div className="font-semibold cred-text-primary">
                    {transferReceipt.recipient.bankDetails?.accountHolderName ||
                      transferReceipt.recipient.name}
                  </div>
                  <div className="text-[11px] font-mono cred-text-secondary">
                    ID {transferReceipt.recipient.investorId || transferReceipt.recipient.id}
                  </div>
                </div>
              </div>

              <div className="flex justify-between items-center gap-4 pb-3 border-b cred-hairline">
                <span className="cred-text-secondary">Bank Account</span>
                <span className="font-mono text-[12px] cred-text-primary text-right">
                  {transferReceipt.recipient.bankDetails?.bankName || "Bank"} · ••••
                  {maskAccountNumber(transferReceipt.recipient.bankDetails?.accountNumber)}
                </span>
              </div>

              <div className="flex justify-between items-center gap-4 pb-3 border-b cred-hairline">
                <span className="cred-text-secondary">Paid From</span>
                <span className="cred-text-primary font-medium text-right">
                  {transferReceipt.sender.name}
                </span>
              </div>

              <div className="flex justify-between items-center gap-4 pb-3 border-b cred-hairline">
                <span className="cred-text-secondary">UTR Reference</span>
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[12px] cred-text-accent font-medium">
                    {transferReceipt.utr}
                  </span>
                  <button
                    type="button"
                    onClick={() => copyUtr(transferReceipt.utr)}
                    className="p-1.5 rounded-md cred-row-interactive cred-text-accent transition-colors cursor-pointer"
                    title="Copy UTR"
                  >
                    {copiedUtr ? (
                      <Check className="w-3.5 h-3.5 cred-text-emerald" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>

              {transferReceipt.note && (
                <div className="flex justify-between items-center gap-4 pb-3 border-b cred-hairline">
                  <span className="cred-text-secondary">Remark</span>
                  <span className="cred-text-primary text-right truncate max-w-[220px]">
                    {transferReceipt.note}
                  </span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 pt-1">
                <div className="cred-recessed rounded-[12px] p-2.5">
                  <span className="text-[10px] uppercase tracking-wider cred-text-muted block">
                    Sender Remaining
                  </span>
                  <span className="text-[13px] font-mono font-semibold cred-text-primary tabular-nums">
                    ₹{formatINR(transferReceipt.senderRemainingBalance).replace("₹", "")}
                  </span>
                </div>
                <div className="cred-recessed rounded-[12px] p-2.5">
                  <span className="text-[10px] uppercase tracking-wider cred-text-muted block">
                    Recipient Balance
                  </span>
                  <span className="text-[13px] font-mono font-semibold cred-text-emerald tabular-nums">
                    ₹{formatINR(transferReceipt.recipientUpdatedBalance).replace("₹", "")}
                  </span>
                </div>
              </div>
            </div>

            {/* Footer CTAs */}
            <div className="space-y-2.5 pt-1">
              <button
                type="button"
                onClick={handleClose}
                className="cred-cta-primary w-full h-12 rounded-[14px] font-bold text-[14px] tracking-wide cursor-pointer"
              >
                Done
              </button>

              <div className="flex items-center gap-2.5">
                {onViewStatement && (
                  <button
                    type="button"
                    onClick={() => {
                      handleClose();
                      onViewStatement();
                    }}
                    className="cred-cta-secondary flex-1 h-11 rounded-[12px] text-[13px] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5 cred-text-accent" />
                    <span>Bank Statement</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleResetStateOnly}
                  className="cred-cta-secondary flex-1 h-11 rounded-[12px] text-[13px] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5 cred-text-accent" />
                  <span>New Payment</span>
                </button>
              </div>
            </div>
          </div>
        ) : !selectedRecipient ? (
          /* --- STAGE 1: RECIPIENT SELECTION ("PAY TO INVESTOR") --- */
          <div className="p-5 sm:p-6 space-y-4 max-h-[82vh] overflow-y-auto">
            {/* Source Account Strip */}
            <div className="cred-surface rounded-[16px] px-4 py-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <span className="text-[10px] uppercase tracking-[0.14em] cred-text-secondary block">
                  Paying From
                </span>
                <span className="text-[14px] font-semibold cred-text-primary truncate block">
                  {liveSender.name}
                  <span className="cred-text-muted font-mono text-[11px] font-normal ml-1.5">
                    · {liveSender.investorId || liveSender.id}
                  </span>
                </span>
              </div>
              <div className="text-right shrink-0">
                <span className="text-[10px] uppercase tracking-[0.14em] cred-text-secondary block">
                  Available
                </span>
                <span className="text-[15px] font-bold font-mono cred-text-accent tabular-nums">
                  ₹{formatINR(liveSenderBalance).replace("₹", "")}
                </span>
              </div>
            </div>

            {/* Search Recessed Bar */}
            <div className="space-y-2">
              <div className="flex items-center justify-between px-0.5">
                <span className="text-[11px] font-semibold uppercase tracking-[0.14em] cred-text-secondary">
                  Pay To Investor
                </span>
                <span className="text-[11px] cred-text-muted">
                  {filteredInvestors.length} verified
                </span>
              </div>

              <div className="cred-recessed rounded-[14px] px-3.5 h-12 flex items-center gap-2.5 transition-colors">
                <Search className="w-4 h-4 cred-text-secondary shrink-0" />
                <input
                  ref={searchInputRef}
                  type="text"
                  placeholder="Enter Investor ID, name, bank or A/c..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="cred-clean-input w-full text-[14px] font-medium"
                  autoFocus
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    aria-label="Clear search"
                    className="p-1 cred-text-secondary hover:opacity-80 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            {/* Investor List */}
            {filteredInvestors.length > 0 ? (
              <div className="cred-surface rounded-[18px] overflow-hidden divide-y cred-hairline max-h-[320px] overflow-y-auto">
                {filteredInvestors.map((inv) => (
                  <button
                    key={inv.id}
                    type="button"
                    onClick={() => handleSelectRecipient(inv)}
                    className="w-full px-4 py-3.5 flex items-center justify-between gap-3 cred-row-interactive transition-colors text-left cursor-pointer min-h-[60px]"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {inv.photoUrl ? (
                        <img
                          src={inv.photoUrl}
                          alt={inv.name}
                          referrerPolicy="no-referrer"
                          className="w-10 h-10 rounded-full object-cover border border-[var(--cred-avatar-border)] shrink-0"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-full cred-avatar-fallback flex items-center justify-center font-bold text-[14px] shrink-0">
                          {inv.name.charAt(0).toUpperCase()}
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="text-[14px] font-semibold cred-text-primary truncate">
                          {inv.name}
                        </div>
                        <div className="text-[11px] font-mono cred-text-secondary truncate">
                          ID {inv.investorId || inv.id}
                          {inv.bankDetails?.bankName && (
                            <span>
                              {" "}
                              · {inv.bankDetails.bankName} ••
                              {maskAccountNumber(inv.bankDetails.accountNumber)}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <ChevronRight className="w-4 h-4 cred-text-muted shrink-0" />
                  </button>
                ))}
              </div>
            ) : (
              <div className="cred-surface rounded-[18px] py-10 px-4 text-center space-y-1">
                <p className="text-[14px] font-medium cred-text-primary">
                  No investor matched &ldquo;{searchQuery}&rdquo;
                </p>
                <p className="text-[12px] cred-text-muted">
                  Search by 6-digit Investor ID, holder name, or bank name
                </p>
              </div>
            )}
          </div>
        ) : (
          /* --- STAGE 2: CRED HERO AMOUNT & PAY --- */
          <div className="p-5 sm:p-6 space-y-5 max-h-[82vh] overflow-y-auto animate-fade-in">
            {/* Recipient Lockup Card */}
            <div className="cred-surface rounded-[18px] p-4 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  {selectedRecipient.photoUrl ? (
                    <img
                      src={selectedRecipient.photoUrl}
                      alt={selectedRecipient.name}
                      referrerPolicy="no-referrer"
                      className="w-11 h-11 rounded-full object-cover border border-[var(--cred-emerald-border)] shrink-0"
                    />
                  ) : (
                    <div className="w-11 h-11 rounded-full cred-avatar-fallback flex items-center justify-center font-bold text-[15px] shrink-0">
                      {selectedRecipient.name.charAt(0).toUpperCase()}
                    </div>
                  )}

                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[15px] font-bold cred-text-primary truncate">
                        {selectedRecipient.name}
                      </span>
                      <ShieldCheck className="w-4 h-4 cred-text-emerald shrink-0" />
                    </div>
                    <p className="text-[11px] font-mono cred-text-secondary truncate">
                      ID {selectedRecipient.investorId || selectedRecipient.id} ·{" "}
                      {selectedRecipient.bankDetails?.bankName || "Verified Bank"} ••
                      {maskAccountNumber(selectedRecipient.bankDetails?.accountNumber)}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setSelectedRecipientId(null)}
                  className="text-[12px] font-medium cred-text-accent cred-row-interactive px-3 min-h-[40px] flex items-center rounded-lg transition-colors shrink-0 cursor-pointer"
                >
                  Change
                </button>
              </div>

              {/* Expandable Verified Bank Details */}
              <div className="border-t cred-hairline pt-2.5 flex items-center justify-between text-[11px]">
                <span className="cred-text-muted">
                  From{" "}
                  <span className="cred-text-primary font-medium">{liveSender.name}</span>{" "}
                  <span className="font-mono cred-text-accent tabular-nums">
                    (₹{formatINR(liveSenderBalance).replace("₹", "")})
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setShowFullBankDetails((v) => !v)}
                  className="flex items-center gap-1 cred-text-secondary hover:opacity-80 transition-opacity cursor-pointer"
                >
                  <span>Bank details</span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 transition-transform ${
                      showFullBankDetails ? "rotate-180" : ""
                    }`}
                  />
                </button>
              </div>

              {showFullBankDetails && (
                <div className="grid grid-cols-2 gap-3 pt-2 border-t cred-hairline text-[12px] animate-fade-in">
                  <div>
                    <span className="text-[10px] uppercase tracking-wider cred-text-muted block">
                      Holder Name
                    </span>
                    <span className="cred-text-primary font-medium">
                      {selectedRecipient.bankDetails?.accountHolderName ||
                        selectedRecipient.name}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase tracking-wider cred-text-muted block">
                      Bank Name
                    </span>
                    <span className="cred-text-primary font-medium">
                      {selectedRecipient.bankDetails?.bankName || "State Bank of India"}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase tracking-wider cred-text-muted block">
                      Account Number
                    </span>
                    <span className="cred-text-primary font-mono">
                      {selectedRecipient.bankDetails?.accountNumber || "N/A"}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase tracking-wider cred-text-muted block">
                      IFSC Code
                    </span>
                    <span className="cred-text-primary font-mono">
                      {selectedRecipient.bankDetails?.ifscCode || "N/A"}
                    </span>
                  </div>
                  <div className="col-span-2 pt-1 border-t cred-hairline flex justify-between items-center">
                    <span className="text-[10px] uppercase tracking-wider cred-text-muted">
                      Recipient Current Balance
                    </span>
                    <span className="text-[12px] font-mono font-semibold cred-text-emerald tabular-nums">
                      ₹{formatINR(recipientCurrentBalance).replace("₹", "")}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Hero Centered CRED Amount Pad */}
            <div className="cred-recessed rounded-[20px] px-4 py-6 text-center space-y-2.5">
              <span className="text-[10px] font-semibold uppercase tracking-[0.2em] cred-text-secondary block">
                Enter Amount
              </span>

              <div className="flex items-baseline justify-center gap-1.5 px-2">
                <span className="text-[28px] sm:text-[32px] font-semibold cred-text-accent select-none">
                  ₹
                </span>
                <input
                  ref={amountInputRef}
                  type="text"
                  inputMode="decimal"
                  placeholder="0"
                  value={formattedDisplayAmount}
                  onChange={handleAmountChange}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && isValidAmount) {
                      e.preventDefault();
                      handleExecuteTransfer();
                    }
                  }}
                  style={{
                    width: `${Math.max(2, (formattedDisplayAmount || "0").length + 0.8)}ch`,
                    maxWidth: "100%",
                  }}
                  className={`cred-clean-input text-center font-bold tracking-tight tabular-nums leading-none ${amountSizeClass}`}
                />
              </div>

              {/* Indian Words or Balance Hint */}
              {parsedAmount > 0 ? (
                <p
                  className={`text-[12px] font-medium px-2 ${
                    isInsufficient ? "cred-text-danger" : "cred-text-accent"
                  }`}
                >
                  {numberToWordsIndian(parsedAmount)}
                </p>
              ) : (
                <p className="text-[12px] cred-text-muted">
                  Max transferable ₹{formatINR(maxPayable).replace("₹", "")}
                </p>
              )}

              {/* Live Remaining Margin Readout */}
              {parsedAmount > 0 && !isInsufficient && (
                <p className="text-[11px] cred-text-secondary font-mono tabular-nums pt-0.5">
                  Remaining balance after pay: ₹{formatINR(projectedRemaining).replace("₹", "")}
                </p>
              )}

              {/* Optional Payment Note */}
              <div className="pt-2 flex justify-center">
                <div className="w-full max-w-[260px] border-b cred-hairline pb-1.5">
                  <input
                    type="text"
                    maxLength={48}
                    placeholder="Add a note (optional)"
                    value={paymentNote}
                    onChange={(e) => setPaymentNote(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && isValidAmount) {
                        e.preventDefault();
                        handleExecuteTransfer();
                      }
                    }}
                    className="cred-clean-input w-full text-center text-[12px]"
                  />
                </div>
              </div>
            </div>

            {/* Insufficient / Error Alert */}
            {isInsufficient && (
              <div className="cred-danger-banner flex items-center gap-2 px-3.5 py-2.5 rounded-[12px] text-[12px]">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>
                  Insufficient balance. Available margin is ₹
                  {formatINR(liveSenderBalance).replace("₹", "")}.
                </span>
              </div>
            )}

            {transferError && !isInsufficient && (
              <div className="cred-danger-banner flex items-center gap-2 px-3.5 py-2.5 rounded-[12px] text-[12px]">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{transferError}</span>
              </div>
            )}

            {/* Quick Amount Chips */}
            <div className="flex flex-wrap items-center justify-center gap-2">
              {QUICK_CHIPS.map((val) => {
                const isSelected = parsedAmount === val;
                const exceeds = val > maxPayable;
                return (
                  <button
                    key={val}
                    type="button"
                    disabled={exceeds}
                    onClick={() => handleQuickAmount(val)}
                    className={`px-3 py-2 rounded-[10px] text-[11px] font-mono font-semibold tabular-nums cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed ${
                      isSelected ? "cred-chip-active" : "cred-chip"
                    }`}
                  >
                    ₹{formatINR(val).replace("₹", "")}
                  </button>
                );
              })}
              <button
                type="button"
                disabled={maxPayable <= 0}
                onClick={handleMaxAmount}
                className={`px-3 py-2 rounded-[10px] text-[11px] font-semibold cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed ${
                  parsedAmount > 0 && parsedAmount === maxPayable
                    ? "cred-chip-active"
                    : "cred-chip cred-text-accent"
                }`}
              >
                Max
              </button>
            </div>

            {/* Tactile CRED Pay CTA */}
            <div className="pt-1 space-y-2.5">
              <button
                type="button"
                disabled={!isValidAmount || isProcessing}
                onClick={handleExecuteTransfer}
                className="cred-cta-primary w-full h-13 rounded-[14px] font-bold text-[15px] tracking-tight flex items-center justify-center gap-2 cursor-pointer"
              >
                <Lock className="w-4 h-4 opacity-75" />
                <span className="tabular-nums">
                  {parsedAmount > 0
                    ? `Pay ₹${formatINR(parsedAmount).replace("₹", "")}`
                    : "Enter Amount to Pay"}
                </span>
              </button>

              <p className="text-center text-[11px] cred-text-muted">
                Instant settlement to {selectedRecipient.name} · Zero transfer fees
              </p>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
