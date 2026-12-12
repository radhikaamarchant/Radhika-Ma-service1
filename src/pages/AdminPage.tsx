import React, { useState, useRef, useEffect, useCallback } from "react";
import {
  ArrowLeft,
  Upload,
  BadgeCheck,
  X,
  Building2,
  Bell,
  User,
  Info,
  Users,
  Clock,
  Search,
  Lock,
  Settings,
  Percent,
  CheckCircle2,
} from "lucide-react";
import { useTheme } from "../utils/ThemeContext";
import { generateAppCode, getAppCodeRemainingSeconds } from "../utils/totp";
import Cropper from "react-easy-crop";
import { useAppContext } from "../utils/AppContext";
import {
  getUnifiedBankBalance,
  getUnifiedTransactions,
} from "../utils/bankBalance";
import { formatINR } from "../utils/mockData";
import { googleSignIn, auth } from "../utils/firebase";
import { clearRoleSession, verifySecondaryAccount } from "../utils/authLogin";
import { hasDualRoleAccess, isAdminUser, normalizeUserRole } from "../utils/roleAccess";
import { GlobalSettings, View } from "../types";

interface AdminProfile {
  name: string;
  address: string;
  photoUrl: string;
  bankName?: string;
  accountNumber?: string;
  ifscCode?: string;
  branch?: string;
}

type AdminView = "menu" | "funds" | "profile" | "bank" | "statement" | "market" | "tax_payer" | "users" | "show_users" | "settings";

export default function AdminPage({ onNavigate }: { onNavigate?: (view: View) => void } = {}) {
  const { state, role, dispatch } = useAppContext();
  const effectiveRole = role || normalizeUserRole(state.currentUser);
  const [showAppCode, setShowAppCode] = useState(false);
  const [appCode, setAppCode] = useState("");
  const [appCodeSeconds, setAppCodeSeconds] = useState(0);

  const [linkIdInput, setLinkIdInput] = useState("");
  const [linkIfscInput, setLinkIfscInput] = useState("");
  const [linkLoading, setLinkLoading] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [linkSuccess, setLinkSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (showAppCode) {
      const updateCode = () => {
        setAppCode(generateAppCode(state.currentUser?.userId || ""));
        setAppCodeSeconds(getAppCodeRemainingSeconds());
      };
      updateCode();
      const interval = setInterval(updateCode, 1000);
      return () => clearInterval(interval);
    }
  }, [showAppCode, state.currentUser]);

  const [profile, setProfile] = useState<AdminProfile>(() => {
    const saved = localStorage.getItem("adminProfile");




    return saved
      ? JSON.parse(saved)
      : { name: "Radhika Marchant", address: "", photoUrl: "" };
  });

  const [showAddUser, setShowAddUser] = useState(false);
  const [newUser, setNewUser] = useState({ name: "", email: "", password: "", role: "ADMIN" });
  const [currentView, setCurrentView] = useState<AdminView>("menu");
  const [userSearchTerm, setUserSearchTerm] = useState("");
  const [statementSearchTerm, setStatementSearchTerm] = useState("");
  const [showNotifications, setShowNotifications] = useState(false);
  const [googleUser, setGoogleUser] = useState(auth.currentUser && !auth.currentUser.isAnonymous ? auth.currentUser : null);
  const { theme, setTheme } = useTheme();

  const [touchStart, setTouchStart] = useState<number | null>(null);
  const [touchEnd, setTouchEnd] = useState<number | null>(null);

  const onTouchStart = (e: React.TouchEvent) => {
    setTouchEnd(null);
    setTouchStart(e.targetTouches[0].clientX);
  };

  const onTouchMove = (e: React.TouchEvent) => {
    setTouchEnd(e.targetTouches[0].clientX);
  };

  const onTouchEndEvent = () => {
    if (!touchStart || !touchEnd) return;
    const distance = touchStart - touchEnd;
    const isRightSwipe = distance < -50;
    
    if (isRightSwipe && currentView === "settings") {
      setCurrentView("menu");
    }
  };

  useEffect(() => {
    const unsub = auth.onAuthStateChanged(user => {
      setGoogleUser(user && !user.isAnonymous ? user : null);
    });
    return unsub;
  }, []);

  const [formData, setFormData] = useState(profile);
  const [viewPhotoUrl, setViewPhotoUrl] = useState<string | null>(null);
  const daysOfWeek = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
  const defaultDay = { isOpen: true, openTime: "09:15", closeTime: "15:30" };
  const initialDays = daysOfWeek.reduce((acc: any, day: string) => {
      acc[day] = state.settings?.marketTiming?.days?.[day] || { ...defaultDay };
      return acc;
  }, {});

  const [taxPayerConfig, setTaxPayerConfig] = useState({
    enabled: state.settings?.inactivityTax?.enabled || false,
    durationType: state.settings?.inactivityTax?.durationType || "hours",
    hourlyAmount: state.settings?.inactivityTax?.hourlyAmount || 0,
    hoursThreshold: state.settings?.inactivityTax?.hoursThreshold || 1,
    dailyAmount: state.settings?.inactivityTax?.dailyAmount || 0,
    daysThreshold: state.settings?.inactivityTax?.daysThreshold || 1
  });

  const [marketTiming, setMarketTiming] = useState<any>({
    openTime: state.settings?.marketTiming?.openTime || "09:15",
    closeTime: state.settings?.marketTiming?.closeTime || "15:30",
    days: initialDays
  });

  useEffect(() => {
    if (state.settings?.inactivityTax) {
      setTaxPayerConfig({
        enabled: state.settings.inactivityTax.enabled || false,
        durationType: state.settings.inactivityTax.durationType || "hours",
        hourlyAmount: state.settings.inactivityTax.hourlyAmount || 0,
        hoursThreshold: state.settings.inactivityTax.hoursThreshold || 1,
        dailyAmount: state.settings.inactivityTax.dailyAmount || 0,
        daysThreshold: state.settings.inactivityTax.daysThreshold || 1,
      });
    }
  }, [state.settings?.inactivityTax]);

  useEffect(() => {
    if (state.settings?.marketTiming) {
      const updatedDays = daysOfWeek.reduce((acc: any, day: string) => {
          acc[day] = state.settings?.marketTiming?.days?.[day] || { ...defaultDay };
          return acc;
      }, {});
      setMarketTiming({
         openTime: state.settings.marketTiming.openTime || "09:15",
         closeTime: state.settings.marketTiming.closeTime || "15:30",
         days: updatedDays
      });
    }
  }, [state.settings?.marketTiming]);

  const baseSettings: GlobalSettings = state.settings || {
    newBusinessRegistration: { type: "amount", value: 0 },
    newInvestorRegistration: { type: "amount", value: 0 },
    investmentCommission: { type: "percentage", value: 0 },
    profitCommission: { type: "percentage", value: 0 },
    tax: { type: "percentage", value: 0 },
  };

  const handleSaveTaxPayer = () => {
    const updatedSettings: GlobalSettings = {
      ...baseSettings,
      inactivityTax: {
        ...baseSettings.inactivityTax,
        ...taxPayerConfig,
      } as any,
    };
    dispatch({ type: "UPDATE_SETTINGS", payload: updatedSettings });
    setCurrentView("menu");
  };

  const handleSaveMarketTiming = () => {
    const updatedSettings: GlobalSettings = {
      ...baseSettings,
      marketTiming,
    };
    dispatch({ type: "UPDATE_SETTINGS", payload: updatedSettings });
    setCurrentView("menu");
  };

  const [imageSrc, setImageSrc] = useState<string | null>(null);
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [croppedAreaPixels, setCroppedAreaPixels] = useState(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setFormData(profile);
  }, [profile]);

  const handleSave = async () => {
    localStorage.setItem("adminProfile", JSON.stringify(formData));
    setProfile(formData);
    setCurrentView("menu");
    window.dispatchEvent(new Event("adminProfileUpdated"));
  };

  const onCropComplete = useCallback(
    (croppedArea: any, croppedAreaPixels: any) => {
      setCroppedAreaPixels(croppedAreaPixels);
    },
    [],
  );

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const reader = new FileReader();
      reader.addEventListener("load", () =>
        setImageSrc(reader.result?.toString() || null),
      );
      reader.readAsDataURL(e.target.files[0]);
    }
  };


  const generateUserId = () => {
    let maxId = 108; // start from RMAS109
    state.users.forEach(u => {
      if (u.userId && u.userId.startsWith("RMAS")) {
        const num = parseInt(u.userId.replace("RMAS", ""), 10);
        if (!isNaN(num) && num > maxId) {
          maxId = num;
        }
      }
    });
    return "RMAS" + (maxId + 1);
  };

  const handleAddUser = async (e: React.FormEvent) => {
    e.preventDefault();
    const generatedId = generateUserId();
    const selectedRole =
      newUser.role === "CEO" || newUser.role === "EMPLOYEE" ? newUser.role : "ADMIN";
    try {
      await dispatch({
        type: "ADD_USER",
        payload: {
          id: generatedId,
          userId: generatedId,
          name: newUser.name,
          email: newUser.email,
          password: newUser.password,
          role: selectedRole as any,
        }
      });
      setShowAddUser(false);
      setNewUser({ name: "", email: "", password: "", role: "ADMIN" });
    } catch (err) {
      console.error(err);
      alert("Error adding user");
    }
  };

  const handleDeleteUser = async (id: string) => {
    if (confirm("Delete this user?")) {
      await dispatch({ type: "DELETE_USER", payload: id });
    }
  };


  const createCroppedImage = async () => {
    if (!imageSrc || !croppedAreaPixels) return;
    const image = new Image();
    image.src = imageSrc;
    await new Promise((resolve) => (image.onload = resolve));
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    // Scale down if too large
    // @ts-ignore
    const maxSize = 400;
    // @ts-ignore
    let targetWidth = croppedAreaPixels.width;
    // @ts-ignore
    let targetHeight = croppedAreaPixels.height;
    if (targetWidth > maxSize || targetHeight > maxSize) {
      const ratio = Math.min(maxSize / targetWidth, maxSize / targetHeight);
      targetWidth *= ratio;
      targetHeight *= ratio;
    }
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    ctx.drawImage(
      image,
      // @ts-ignore
      croppedAreaPixels.x,
      // @ts-ignore
      croppedAreaPixels.y,
      // @ts-ignore
      croppedAreaPixels.width,
      // @ts-ignore
      croppedAreaPixels.height,
      0,
      0,
      targetWidth,
      targetHeight,
    );
    const base64Image = canvas.toDataURL("image/jpeg", 0.7);
    
    if (state.currentUser) {
      dispatch({ type: "UPDATE_USER", payload: { ...state.currentUser, photoUrl: base64Image } });
    }
    
    // Save photo immediately
    const updatedProfile = { ...formData, photoUrl: base64Image };
    setFormData(updatedProfile);
    localStorage.setItem("adminProfile", JSON.stringify(updatedProfile));
    setProfile(updatedProfile);
    window.dispatchEvent(new Event("adminProfileUpdated"));
    
    setImageSrc(null);
  };

  const unifiedBalance = getUnifiedBankBalance(
    profile.name,
    state.businesses,
    state.investors,
    state.investments,
    state.settings,
  );

  const bankTransactions = getUnifiedTransactions(
    profile.name,
    state.businesses,
    state.investors,
    state.investments,
    state.settings,
  );

  const calculateFees = () => {
    let regOwnerFees = 0;
    state.businesses.forEach(b => {
      if (b.id !== "admin_business") {
        regOwnerFees += (b.registrationCommissionPaid || 0) + (b.taxPaid || 0);
      }
    });

    let investorFees = 0;
    state.investors.forEach(i => {
      if (i.id !== "admin_investor") {
        investorFees += (i.rmasServiceCharge || 0);
      }
    });

    let authorities = 0;
    let investmentsCommission = 0;
        let brokerage = 0;
    let hpgTax = 0;
    
    state.investments.forEach(inv => {
      investmentsCommission += (inv.adminCommissionBusiness || 0) + (inv.adminCommissionInvestor || 0);
      
      if (inv.status === "completed" && inv.payoutDetails) {
        authorities += (inv.payoutDetails.rmasSubsidyPays || 0);
        brokerage += (inv.payoutDetails.rmasCommission || 0);
        hpgTax += (inv.payoutDetails.happyIncomeTax || 0);
      }
    });
    
    try {
      const bidsComms = JSON.parse(localStorage.getItem("bids_commissions") || "[]");
      bidsComms.forEach((c: any) => {
         brokerage += (c.amount || 0);
      });
    } catch(e) {}

    return {
      regOwnerFees,
      investorFees,
      authorities,
      investmentsCommission,
      brokerage,
      hpgTax
    };
  };

  const fees = calculateFees();

  if (effectiveRole && effectiveRole !== "ADMIN") {
    const accountName = state.currentUser?.name || state.currentUser?.userId || "User";
    const accountId = state.currentUser?.userId || state.currentUser?.id || "";
    const roleLabel = effectiveRole === "BUSINESS_OWNER" ? "Business Owner Account" : "Investor Account";
    const isDualRole = hasDualRoleAccess(state.currentUser);
    const linkedBizCode =
      state.currentUser?.linkedBusinessCode || state.currentUser?.linkedBusinessId || "";
    const linkedInvCode =
      state.currentUser?.linkedInvestorCode || state.currentUser?.linkedInvestorId || "";
    const targetLinkRole: "INVESTOR" | "BUSINESS_OWNER" =
      effectiveRole === "BUSINESS_OWNER" ? "INVESTOR" : "BUSINESS_OWNER";

    const handleLinkSecondary = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!linkIdInput.trim() || !linkIfscInput.trim()) {
        setLinkError(
          `Please enter your ${targetLinkRole === "INVESTOR" ? "Investor" : "Business"} ID and Bank IFSC Code`
        );
        return;
      }
      setLinkLoading(true);
      setLinkError(null);
      setLinkSuccess(null);
      try {
        const res = await verifySecondaryAccount({
          targetRole: targetLinkRole,
          identifier: linkIdInput,
          ifsc: linkIfscInput,
        });
        if (!res.matched) {
          setLinkError(
            `Invalid ${targetLinkRole === "INVESTOR" ? "Investor" : "Business"} ID or Bank IFSC Code`
          );
          return;
        }
        await dispatch({
          type: "LINK_SECONDARY_ROLE",
          payload: {
            targetRole: res.targetRole,
            linkedId: res.linkedId,
            linkedIds: res.linkedIds,
            linkedCode: res.linkedCode,
            switchImmediately: false,
          },
        });
        setLinkIdInput("");
        setLinkIfscInput("");
        setLinkSuccess(
          `${res.targetRole === "INVESTOR" ? "Investor" : "Business"} account (${res.linkedCode}) linked. You can now switch anytime.`
        );
      } catch {
        setLinkError("Unable to verify account right now. Please try again.");
      } finally {
        setLinkLoading(false);
      }
    };

    const initials = (() => {
      const parts = accountName.trim().split(" ");
      if (parts.length > 1 && parts[1].length > 0) {
        return (parts[0][0] + parts[1][0]).toUpperCase();
      }
      return accountName.substring(0, 2).toUpperCase();
    })();

    return (
      <div className="bg-[#F8F9FA] dark:bg-kite-bg dark:md:bg-[#000000] min-h-full flex flex-col font-sans w-full">
        <div className="w-full flex-1 bg-[#F8F9FA] dark:bg-kite-bg dark:md:bg-[#000000]">
          <div className="px-5 pt-6 pb-2">
            <h1 className="text-[26px] md:text-[28px] font-bold text-kite-text mb-6">
              Account
            </h1>
            <p className="text-[15px] md:text-[16px] text-kite-text mb-2 tracking-wide flex items-center gap-1.5">
              {accountName} <BadgeCheck className="w-[18px] h-[18px] text-kite-blue" />
            </p>
          </div>

          <div className="px-5 pb-6">
            <div className="bg-white dark:bg-kite-surface rounded-md shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none p-5 relative">
              <div className="flex justify-between items-center">
                <div>
                  <h2 className="text-[16px] md:text-[18px] font-bold text-kite-text uppercase tracking-wide">
                    {accountId}
                  </h2>
                  <p className="text-[13px] md:text-[14px] text-kite-text-light mt-0.5 tracking-wide">
                    {roleLabel}
                  </p>
                </div>
                <div className="w-[68px] h-[68px] rounded-full bg-[#E8F0FE] dark:bg-kite-blue/20 text-kite-blue flex items-center justify-center overflow-hidden shrink-0 ml-4">
                  {state.currentUser?.photoUrl ? (
                    <img src={state.currentUser.photoUrl} alt="Profile" className="w-full h-full object-cover" />
                  ) : (
                    <span className="text-[24px] font-normal">{initials}</span>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="bg-white dark:bg-kite-surface pt-2 pb-8 min-h-[45vh]">
            {isDualRole ? (
              <div className="border-b border-kite-border-soft">
                <div className="px-5 py-4 flex items-center justify-between">
                  <div>
                    <h3 className="text-[14px] md:text-[15px] font-medium text-kite-text">
                      Switch Workspace
                    </h3>
                    <p className="text-[12px] text-kite-text-light mt-0.5">
                      Handle both Business Owner and Investor accounts in one place
                    </p>
                  </div>
                </div>
                <div className="px-5 pb-4 grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      if (effectiveRole !== "BUSINESS_OWNER") {
                        dispatch({ type: "SWITCH_ROLE_MODE", payload: "BUSINESS_OWNER" });
                      }
                      if (onNavigate) onNavigate("businesses");
                    }}
                    className={`p-3 rounded-sm border text-left transition-all ${
                      effectiveRole === "BUSINESS_OWNER"
                        ? "border-kite-blue bg-kite-blue/10 text-kite-blue"
                        : "border-kite-border hover:border-kite-blue/60 text-kite-text"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[13px] font-semibold flex items-center gap-1.5">
                        <Building2 className="w-4 h-4" /> Business Owner
                      </span>
                      {effectiveRole === "BUSINESS_OWNER" && (
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                      )}
                    </div>
                    <p className="text-[11px] font-mono opacity-80 mt-1 truncate">
                      ID: {linkedBizCode}
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (effectiveRole !== "INVESTOR") {
                        dispatch({ type: "SWITCH_ROLE_MODE", payload: "INVESTOR" });
                      }
                      if (onNavigate) onNavigate("investors");
                    }}
                    className={`p-3 rounded-sm border text-left transition-all ${
                      effectiveRole === "INVESTOR"
                        ? "border-kite-blue bg-kite-blue/10 text-kite-blue"
                        : "border-kite-border hover:border-kite-blue/60 text-kite-text"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[13px] font-semibold flex items-center gap-1.5">
                        <Users className="w-4 h-4" /> Investor
                      </span>
                      {effectiveRole === "INVESTOR" && (
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                      )}
                    </div>
                    <p className="text-[11px] font-mono opacity-80 mt-1 truncate">
                      ID: {linkedInvCode}
                    </p>
                  </button>
                </div>
                {linkSuccess && (
                  <p className="px-5 pb-3 text-[12px] text-[#4CAF50] font-medium">
                    {linkSuccess}
                  </p>
                )}
              </div>
            ) : (
              <div className="border-b border-kite-border-soft">
                <div className="px-5 pt-4 pb-2">
                  <h3 className="text-[14px] md:text-[15px] font-medium text-kite-text">
                    {effectiveRole === "BUSINESS_OWNER"
                      ? "Handle Personal Investor Account"
                      : "Handle Business Owner Account"}
                  </h3>
                  <p className="text-[12px] text-kite-text-light mt-0.5">
                    {effectiveRole === "BUSINESS_OWNER"
                      ? "Link your Investor ID & Bank IFSC to manage both Business & Investor from one login."
                      : "Link your Business ID & Bank IFSC to manage both Investor & Business from one login."}
                  </p>
                </div>
                <form onSubmit={handleLinkSecondary} className="px-5 pb-5 pt-2 space-y-3 max-w-md">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input
                      type="text"
                      value={linkIdInput}
                      onChange={(e) => {
                        setLinkIdInput(e.target.value);
                        if (linkError) setLinkError(null);
                      }}
                      placeholder={
                        effectiveRole === "BUSINESS_OWNER"
                          ? "Investor ID (e.g. 949207)"
                          : "Business ID"
                      }
                      className="w-full px-3 py-2 text-[13px] rounded-sm border border-kite-border bg-white dark:bg-kite-bg text-kite-text focus:outline-none focus:border-kite-blue"
                    />
                    <input
                      type="text"
                      value={linkIfscInput}
                      onChange={(e) => {
                        setLinkIfscInput(e.target.value.toUpperCase());
                        if (linkError) setLinkError(null);
                      }}
                      placeholder="Bank IFSC Code"
                      className="w-full px-3 py-2 text-[13px] rounded-sm border border-kite-border bg-white dark:bg-kite-bg text-kite-text uppercase focus:outline-none focus:border-kite-blue"
                    />
                  </div>
                  {linkError && (
                    <p className="text-[12px] text-[#DF514C] dark:text-[#E25F5B] font-medium">
                      {linkError}
                    </p>
                  )}
                  <button
                    type="submit"
                    disabled={linkLoading}
                    className="px-4 py-2 text-[13px] font-medium rounded-sm bg-kite-blue text-white hover:opacity-95 disabled:opacity-60 transition-opacity"
                  >
                    {linkLoading
                      ? "Verifying..."
                      : effectiveRole === "BUSINESS_OWNER"
                      ? "Link Investor Account"
                      : "Link Business Account"}
                  </button>
                </form>
              </div>
            )}

            <div className="px-5 py-4 border-b border-kite-border-soft">
              <h3 className="text-[14px] md:text-[15px] font-medium text-kite-text">Session</h3>
            </div>
            <div className="flex flex-col">
              <div className="flex items-center justify-between px-5 py-4 border-b border-kite-border-soft">
                <span className="text-[15px] md:text-[16px] font-normal text-kite-text">ID Number</span>
                <span className="text-[14px] font-mono text-kite-text-light">{accountId}</span>
              </div>
              <div className="flex items-center justify-between px-5 py-4 border-b border-kite-border-soft">
                <span className="text-[15px] md:text-[16px] font-normal text-kite-text">Access Role</span>
                <span className="text-[14px] text-kite-text-light">
                  {effectiveRole === "BUSINESS_OWNER" ? "Business Owner" : "Investor"}
                </span>
              </div>
              <button
                onClick={() => {
                  clearRoleSession();
                  dispatch({ type: "SET_CURRENT_USER", payload: null });
                }}
                className="flex items-center justify-between px-5 py-4 border-b border-kite-border-soft hover:bg-red-50 dark:hover:bg-red-900/10 transition-colors group w-full text-left"
              >
                <span className="text-[15px] md:text-[16px] font-normal text-[#DF514C] dark:text-[#E25F5B]">Log out</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-[#F8F9FA] dark:bg-kite-bg dark:md:bg-[#000000] min-h-full flex flex-col font-sans w-full">
      <div className="w-full flex-1 bg-[#F8F9FA] dark:bg-kite-bg dark:md:bg-[#000000] pb-0 md:pb-0">
        
        {currentView === "menu" && (
          <div className="animate-fade-in">
            <div className="px-5 pt-6 pb-2">
              <div className="flex justify-between items-start mb-6">
                <h1 className="text-[26px] md:text-[28px] font-bold text-kite-text">
                  Account
                </h1>
                <div className="relative">
                  <button 
                    onClick={() => setShowNotifications(!showNotifications)}
                    className="relative p-1 rounded-full hover:bg-gray-200 dark:md:hover:bg-[#000000] transition-colors focus:outline-none"
                  >
                    <Bell className="w-5 h-5 text-kite-text-light" />
                    {state.error && localStorage.getItem("hideErrorBanner") !== "true" && (
                      <span className="absolute top-0 right-0 w-2 h-2 bg-red-500 rounded-full border border-white dark:border-kite-bg"></span>
                    )}
                  </button>
                  {showNotifications && (
                    <div className="absolute right-0 mt-2 w-72 bg-white dark:bg-kite-surface rounded-md shadow-[0_4px_16px_rgba(0,0,0,0.12)] border border-kite-border z-[100] p-4 text-left">
                      {state.error && localStorage.getItem("hideErrorBanner") !== "true" ? (
                        <div className="flex flex-col gap-2">
                           <div className="flex justify-between items-start gap-2">
                             <span className="text-[#DF514C] dark:text-[#E25F5B] text-[13px] font-medium leading-snug">{state.error}</span>
                             <button 
                               onClick={() => {
                                 localStorage.setItem("hideErrorBanner", "true");
                                 dispatch({ type: "CLEAR_ERROR" } as any);
                                 setShowNotifications(false);
                               }} 
                               className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 flex-shrink-0"
                             >
                               <X className="w-4 h-4" />
                             </button>
                           </div>
                        </div>
                      ) : (
                        <p className="text-[13px] text-kite-text-light text-center py-4">No new notifications</p>
                      )}
                    </div>
                  )}
                </div>
              </div>
              <p className="text-[15px] md:text-[16px] text-kite-text mb-2 tracking-wide flex items-center gap-1.5">
                {state.currentUser?.name || profile.name} <BadgeCheck className="w-[18px] h-[18px] text-kite-blue " />
              </p>
            </div>
            
            <div className="px-5 pb-6">
               <div className="bg-white dark:bg-kite-surface rounded-md shadow-[0_2px_12px_rgba(0,0,0,0.06)] dark:shadow-none p-5 relative">
                  <div className="flex justify-between items-center">
                     <div>
                       <h2 className="text-[16px] md:text-[18px] font-bold text-kite-text uppercase tracking-wide">
    {state.currentUser && state.currentUser.userId ? state.currentUser.userId : "RMAS OFFICIAL"}
  </h2>
                       <p className="text-[13px] md:text-[14px] text-kite-text-light mt-0.5 tracking-wide">{state.currentUser?.email || "radhikaamarchant@gmail.com"}</p>
                     </div>
                     <div className="relative shrink-0 ml-4 group">
                       <div 
                         className="w-[72px] h-[72px] md:w-[76px] md:h-[76px] rounded-full bg-[#E8F0FE] dark:bg-kite-blue/20 text-kite-blue flex items-center justify-center overflow-hidden relative cursor-pointer"
                         onClick={() => {
                           const p = state.currentUser?.photoUrl || profile.photoUrl;
                           if (p) {
                             setViewPhotoUrl(p);
                           } else {
                             fileInputRef.current?.click();
                           }
                         }}
                       >
                         {(state.currentUser?.photoUrl || profile.photoUrl) ? (
                           <img src={state.currentUser?.photoUrl || profile.photoUrl} alt="Profile" className="w-full h-full object-cover" />
                         ) : (
                           <span className="text-[26px] font-normal">
                             {(() => {
                               const name = state.currentUser?.name || profile.name || "";
                               const parts = name.trim().split(" ");
                               if (parts.length > 1 && parts[1].length > 0) {
                                 return (parts[0][0] + parts[1][0]).toUpperCase();
                               }
                               return name.substring(0, 2).toUpperCase();
                             })()}
                           </span>
                         )}
                       </div>
                       <button 
                         onClick={() => fileInputRef.current?.click()}
                         className="absolute bottom-0 right-0 w-[26px] h-[26px] md:w-[28px] md:h-[28px] bg-white dark:bg-kite-surface border border-gray-200 dark:border-kite-border-soft rounded-full flex items-center justify-center shadow-sm cursor-pointer hover:bg-gray-50 z-10 text-kite-blue"
                       >
                         <Upload className="w-3.5 h-3.5" />
                       </button>
                     </div>
                     <input type="file" ref={fileInputRef} onChange={handleFileChange} className="hidden" accept="image/*" />
                  </div>
               </div>
            </div>
            
            <div className="bg-white dark:bg-kite-surface pt-4 pb-8 min-h-[50vh]">
               <div className="px-5 py-4 border-b border-kite-border-soft">
                 <h3 className="text-[14px] md:text-[15px] font-medium text-kite-text">Account</h3>
               </div>
               <div className="flex flex-col">
                 <button onClick={() => setCurrentView("funds")} className="flex items-center justify-between px-5 py-4 border-b border-kite-border-soft hover:bg-gray-50 dark:md:hover:bg-[#000000] transition-colors group w-full text-left">
                    <span className="text-[15px] md:text-[16px] font-normal text-kite-text">Funds</span>
                    <span className="text-[18px] text-kite-text-light font-serif mr-1">₹</span>
                 </button>
                 
                 <button onClick={() => setShowAppCode(true)} className="flex items-center justify-between px-5 py-4 border-b border-kite-border-soft hover:bg-gray-50 dark:md:hover:bg-[#000000] transition-colors group w-full text-left">
                    <span className="text-[15px] md:text-[16px] font-normal text-kite-text">App Code</span>
                    <Lock className="w-4 h-4 text-kite-text-light mr-1" />
                 </button>
                 <button onClick={() => setCurrentView("profile")} className="flex items-center justify-between px-5 py-4 border-b border-kite-border-soft hover:bg-gray-50 dark:md:hover:bg-[#000000] transition-colors group w-full text-left">
                    <span className="text-[15px] md:text-[16px] font-normal text-kite-text">Profile</span>
                    <User className="w-4 h-4 text-kite-text-light mr-1" />
                 </button>
                 <button onClick={() => setCurrentView("settings")} className="md:hidden flex items-center justify-between px-5 py-4 border-b border-kite-border-soft hover:bg-gray-50 dark:hover:bg-[#000000] transition-colors group w-full text-left">
                    <span className="text-[15px] font-normal text-kite-text">Setting</span>
                    <Settings className="w-4 h-4 text-kite-text-light mr-1" />
                 </button>
                 <button onClick={() => setCurrentView("show_users")} className="hidden md:flex items-center justify-between px-5 py-4 border-b border-kite-border-soft hover:bg-gray-50 dark:md:hover:bg-[#000000] transition-colors group w-full text-left">
                    <span className="text-[15px] md:text-[16px] font-normal text-kite-text">Show User Details</span>
                    <Users className="w-4 h-4 text-kite-text-light mr-1" />
                 </button>
                 {isAdminUser(state.currentUser) && (
                 <button onClick={() => setCurrentView("users")} className="flex items-center justify-between px-5 py-4 border-b border-kite-border-soft hover:bg-gray-50 dark:md:hover:bg-[#000000] transition-colors group w-full text-left">
                    <span className="text-[15px] md:text-[16px] font-normal text-kite-text">Users</span>
                    <Users className="w-4 h-4 text-kite-text-light mr-1" />
                 </button>
                 )}
                 <button onClick={() => setCurrentView("bank")} className="flex items-center justify-between px-5 py-4 border-b border-kite-border-soft hover:bg-gray-50 dark:md:hover:bg-[#000000] transition-colors group w-full text-left">
                    <span className="text-[15px] md:text-[16px] font-normal text-kite-text">Bank details</span>
                    <Building2 className="w-4 h-4 text-kite-text-light mr-1" />
                 </button>
                 <button onClick={() => setCurrentView("market")} className="flex items-center justify-between px-5 py-4 border-b border-kite-border-soft hover:bg-gray-50 dark:md:hover:bg-[#000000] transition-colors group w-full text-left">
                    <span className="text-[15px] md:text-[16px] font-normal text-kite-text">Market Time</span>
                    <Clock className="w-4 h-4 text-kite-text-light mr-1" />
                 </button>
                 <button onClick={() => setCurrentView("tax_payer")} className="flex items-center justify-between px-5 py-4 border-b border-kite-border-soft hover:bg-gray-50 dark:md:hover:bg-[#000000] transition-colors group w-full text-left">
                    <span className="text-[15px] md:text-[16px] font-normal text-kite-text">Tax Payer</span>
                    <Percent className="w-4 h-4 text-kite-text-light mr-1" />
                 </button>

                 <button onClick={() => { clearRoleSession(); dispatch({ type: "SET_CURRENT_USER", payload: null }); }} className="flex items-center justify-between px-5 py-4 border-b border-kite-border-soft hover:bg-red-50 dark:hover:bg-red-900/10 transition-colors group w-full text-left">
                    <span className="text-[15px] md:text-[16px] font-normal text-[#DF514C] dark:text-[#E25F5B]">Log out</span>
                 </button>

               </div>
            </div>
          </div>
        )}

        {currentView === "funds" && (
          <div className="bg-[#F8F9FA] dark:bg-kite-bg dark:md:bg-[#000000] min-h-full flex flex-col animate-fade-in relative -mx-0">
            <div className="bg-white dark:bg-kite-surface flex items-center px-4 py-4 md:py-5 border-b border-kite-border-soft sticky top-0 z-10">
              <button onClick={() => setCurrentView("menu")} className="mr-4 text-kite-text p-1 flex items-center justify-center">
                <ArrowLeft className="w-5 h-5" />
              </button>
              <h1 className="text-[18px] md:text-[20px] font-medium text-kite-text">Funds</h1>
            </div>

            <div className="p-4 md:p-5 flex-1">
              <div className="bg-white dark:bg-kite-surface rounded shadow-sm border border-kite-border p-5 mb-6 text-center">
                <p className="text-[12px] md:text-[13px] text-kite-text-light font-normal mb-2 flex items-center justify-center gap-1.5">
                  Available margin (Cash + Collateral) <Info className="w-3.5 h-3.5 text-kite-blue " />
                </p>
                <p className="text-[28px] md:text-[32px] font-medium text-kite-blue  tracking-wide mb-4">
                  {unifiedBalance >= 0 ? "" : "-"}₹{formatINR(Math.abs(unifiedBalance)).replace("₹", "")}
                </p>
                <button 
                  onClick={() => setCurrentView("statement")}
                  className="flex items-center justify-center gap-1.5 text-[13px] md:text-[14px] text-kite-blue  font-normal mx-auto"
                >
                  <span className="w-2.5 h-2.5 border-2 border-kite-blue rounded-full inline-block"></span>
                  View statement
                </button>
              </div>

              <div className="bg-white dark:bg-kite-surface border-t border-kite-border-soft mt-2 pb-0">
                <div className="flex justify-between items-center py-3 md:py-4 px-4 border-b border-kite-border-soft">
                  <span className="text-[13px] md:text-[14px] text-kite-text font-normal">Opening balance</span>
                  <span className="text-[13px] md:text-[14px] text-kite-text font-mono">30,00,00,000.00</span>
                </div>
                <div className="flex justify-between items-center py-3 md:py-4 px-4 border-b border-kite-border-soft">
                  <span className="text-[13px] md:text-[14px] text-kite-text font-normal">Reg owner fees</span>
                  <span className="text-[13px] md:text-[14px] text-kite-text font-mono">{formatINR(fees.regOwnerFees).replace("₹", "")}</span>
                </div>
                <div className="flex justify-between items-center py-3 md:py-4 px-4 border-b border-kite-border-soft">
                  <span className="text-[13px] md:text-[14px] text-kite-text font-normal">Investor fees</span>
                  <span className="text-[13px] md:text-[14px] text-kite-text font-mono">{formatINR(fees.investorFees).replace("₹", "")}</span>
                </div>
                <div className="flex justify-between items-center py-3 md:py-4 px-4 border-b border-kite-border-soft">
                  <span className="text-[13px] md:text-[14px] text-kite-text font-normal">Authorities</span>
                  <span className="text-[13px] md:text-[14px] text-kite-text font-mono">{formatINR(fees.authorities).replace("₹", "")}</span>
                </div>
                <div className="flex justify-between items-center py-3 md:py-4 px-4 border-b border-kite-border-soft">
                  <span className="text-[13px] md:text-[14px] text-kite-text font-normal">Investments</span>
                  <span className="text-[13px] md:text-[14px] text-kite-text font-mono">{formatINR(fees.investmentsCommission).replace("₹", "")}</span>
                </div>
                <div className="flex justify-between items-center py-3 md:py-4 px-4 border-b border-kite-border-soft">
                  <span className="text-[13px] md:text-[14px] text-kite-text font-normal">Brokerage</span>
                  <span className="text-[13px] md:text-[14px] text-kite-text font-mono">{formatINR(fees.brokerage).replace("₹", "")}</span>
                </div>
                <div className="flex justify-between items-center py-3 md:py-4 px-4 border-b border-kite-border-soft">
                  <span className="text-[13px] md:text-[14px] text-kite-text font-normal">HPG Tax</span>
                  <span className="text-[13px] md:text-[14px] text-kite-text font-mono">{formatINR(fees.hpgTax).replace("₹", "")}</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {currentView === "profile" && (
          <div className="bg-white dark:bg-kite-surface flex-1 min-h-full animate-fade-in relative pb-0">
            <div className="px-4 py-4 flex items-center border-b border-kite-border-soft sticky top-0 z-10 bg-white dark:bg-kite-surface">
              <button onClick={() => { setCurrentView("menu"); setFormData(profile); }} className="mr-4 text-kite-text p-1 flex items-center justify-center">
                <ArrowLeft className="w-5 h-5" />
              </button>
              <h1 className="text-[18px] md:text-[20px] font-medium text-kite-text">Profile Details</h1>
            </div>
            
            <div className="p-5 md:p-6 space-y-6">
              <div>
                <label className="block text-[12px] md:text-[13px] font-medium uppercase tracking-wider text-kite-text-light mb-1">
                  Full Name
                </label>
                <input
                  type="text"
                  className="w-full border-b border-kite-border py-2 bg-transparent text-[14px] md:text-[15px] font-normal text-kite-text focus:border-kite-blue outline-none transition-colors"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                />
              </div>
              <div>
                <label className="block text-[12px] md:text-[13px] font-medium uppercase tracking-wider text-kite-text-light mb-1">
                  Office / Home Address
                </label>
                <textarea
                  className="w-full border-b border-kite-border py-2 bg-transparent text-[14px] md:text-[15px] font-normal text-kite-text focus:border-kite-blue outline-none transition-colors resize-none h-20"
                  value={formData.address}
                  onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                />
              </div>
              
              <div className="pt-4">
                <button onClick={handleSave} className="w-full bg-kite-blue text-white py-3 rounded font-normal text-[14px] md:text-[15px] hover:opacity-90 transition-colors">
                  Save Changes
                </button>
              </div>
            </div>
          </div>
        )}

        
        {currentView === "users" && (
          <div className="bg-white dark:bg-kite-surface flex-1 min-h-full animate-fade-in relative pb-0">
            <div className="px-4 py-4 flex items-center justify-between border-b border-kite-border-soft sticky top-0 z-10 bg-white dark:bg-kite-surface">
              <div className="flex items-center">
                <button onClick={() => setCurrentView("menu")} className="mr-4 text-kite-text p-1 flex items-center justify-center">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <h1 className="text-[18px] md:text-[20px] font-medium text-kite-text">Manage Users</h1>
              </div>
              <button onClick={() => setShowAddUser(true)} className="bg-kite-blue text-white px-4 py-1.5 rounded-[3px] text-[13px] font-medium">
                Add User
              </button>
            </div>
            
            <div className="p-4 md:p-6 overflow-x-auto">
              {state.users.length === 0 ? (
                <div className="text-center py-10 text-kite-text-light text-[14px]">No users added yet.</div>
              ) : (
                <table className="w-full min-w-[600px] text-left border-collapse">
                  <thead>
                    <tr className="border-b border-kite-border-soft text-[11px] uppercase text-kite-text-light tracking-wider">
                      <th className="pb-2 font-normal">User ID</th>
                      <th className="pb-2 font-normal">Name</th>
                      <th className="pb-2 font-normal">Email</th>
                      <th className="pb-2 font-normal">Password</th>
                      <th className="pb-2 font-normal">Role</th>
                      <th className="pb-2 font-normal text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.users.slice().sort((a,b) => {
                       const anum = parseInt((a.userId||"").replace("RMAS",""))||0;
                       const bnum = parseInt((b.userId||"").replace("RMAS",""))||0;
                       return bnum - anum;
                    }).map((user) => (
                      <tr key={user.id} className="border-b border-kite-border-soft hover:bg-gray-50 dark:md:hover:bg-[#000000]">
                        <td className="py-3 text-[13px] text-kite-text">{user.userId || user.id}</td>
                        <td className="py-3 text-[13px] text-kite-text">{user.name}</td>
                        <td className="py-3 text-[13px] text-kite-text">{user.email}</td>
                        <td className="py-3 text-[13px] text-kite-text font-mono">{user.password || 'N/A'}</td>
                        <td className="py-3 text-[13px] text-kite-text">{user.role}</td>
                        <td className="py-3 text-right">
                           <button onClick={() => handleDeleteUser(user.id)} className="text-[#DF514C] dark:text-[#E25F5B] hover:text-[#DF514C] dark:text-[#E25F5B] text-[13px]">Delete</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            {/* Add User Modal */}
            {showAddUser && (
              <div className="fixed inset-0 bg-black/50 z-[100] flex items-center justify-center p-4">
                <div className="bg-white dark:bg-kite-surface w-full max-w-md rounded-md shadow-lg overflow-hidden animate-fade-in">
                  <div className="px-5 py-4 border-b border-kite-border-soft flex justify-between items-center">
                    <h2 className="text-[16px] font-medium text-kite-text">Add New User</h2>
                    <button onClick={() => setShowAddUser(false)} className="text-kite-text-light hover:text-kite-text">
                      <X className="w-5 h-5" />
                    </button>
                  </div>
                  <form onSubmit={handleAddUser} className="p-5 space-y-4">
                    <div>
                      <label className="block text-[12px] text-kite-text-light mb-1 uppercase tracking-wider">Name</label>
                      <input type="text" required className="w-full border border-kite-border-soft rounded px-3 py-2 text-[14px] bg-transparent text-kite-text focus:border-kite-blue outline-none" 
                        value={newUser.name} onChange={(e) => setNewUser({...newUser, name: e.target.value})} />
                    </div>
                    <div>
                      <label className="block text-[12px] text-kite-text-light mb-1 uppercase tracking-wider">Email (Optional)</label>
                      <input type="email" className="w-full border border-kite-border-soft rounded px-3 py-2 text-[14px] bg-transparent text-kite-text focus:border-kite-blue outline-none" 
                        value={newUser.email} onChange={(e) => setNewUser({...newUser, email: e.target.value})} />
                    </div>
                    <div>
                      <label className="block text-[12px] text-kite-text-light mb-1 uppercase tracking-wider">Password</label>
                      <input type="text" required className="w-full border border-kite-border-soft rounded px-3 py-2 text-[14px] bg-transparent text-kite-text focus:border-kite-blue outline-none" 
                        value={newUser.password} onChange={(e) => setNewUser({...newUser, password: e.target.value})} />
                    </div>
                    <div>
                      <label className="block text-[12px] text-kite-text-light mb-1 uppercase tracking-wider">Role</label>
                      <select className="w-full border border-kite-border-soft rounded px-3 py-2 text-[14px] bg-transparent text-kite-text focus:border-kite-blue outline-none"
                        value={newUser.role} onChange={(e) => setNewUser({...newUser, role: e.target.value})}>
                        <option value="ADMIN">Admin</option>
                        <option value="CEO">Admin (CEO)</option>
                        <option value="EMPLOYEE">Employee</option>
                      </select>
                    </div>
                    <div className="pt-4 flex justify-end gap-3">
                      <button type="button" onClick={() => setShowAddUser(false)} className="px-4 py-2 text-[14px] text-kite-text border border-kite-border-soft rounded">Cancel</button>
                      <button type="submit" className="px-4 py-2 text-[14px] bg-kite-blue text-white rounded hover:bg-opacity-90">Add User</button>
                    </div>
                  </form>
                </div>
              </div>
            )}
          </div>
        )}


        {currentView === "bank" && (
          <div className="bg-white dark:bg-kite-surface flex-1 min-h-full animate-fade-in relative pb-0">
            <div className="px-4 py-4 flex items-center border-b border-kite-border-soft sticky top-0 z-10 bg-white dark:bg-kite-surface">
              <button onClick={() => { setCurrentView("menu"); setFormData(profile); }} className="mr-4 text-kite-text p-1 flex items-center justify-center">
                <ArrowLeft className="w-5 h-5" />
              </button>
              <h1 className="text-[18px] md:text-[20px] font-medium text-kite-text">Bank details</h1>
            </div>
            
            <div className="p-5 md:p-6 space-y-6">
              <div>
                <label className="block text-[12px] md:text-[13px] font-medium uppercase tracking-wider text-kite-text-light mb-1">
                  Bank Name
                </label>
                <input
                  type="text"
                  className="w-full border-b border-kite-border py-2 bg-transparent text-[14px] md:text-[15px] font-normal text-kite-text focus:border-kite-blue outline-none transition-colors"
                  value={formData.bankName || ""}
                  onChange={(e) => setFormData({ ...formData, bankName: e.target.value })}
                />
              </div>
              <div>
                <label className="block text-[12px] md:text-[13px] font-medium uppercase tracking-wider text-kite-text-light mb-1">
                  Account Number
                </label>
                <input
                  type="text"
                  className="w-full border-b border-kite-border py-2 bg-transparent text-[14px] md:text-[15px] font-mono text-kite-text focus:border-kite-blue outline-none transition-colors"
                  value={formData.accountNumber || ""}
                  onChange={(e) => setFormData({ ...formData, accountNumber: e.target.value })}
                />
              </div>
              <div>
                <label className="block text-[12px] md:text-[13px] font-medium uppercase tracking-wider text-kite-text-light mb-1">
                  IFSC Code
                </label>
                <input
                  type="text"
                  className="w-full border-b border-kite-border py-2 bg-transparent text-[14px] md:text-[15px] font-mono uppercase text-kite-text focus:border-kite-blue outline-none transition-colors"
                  value={formData.ifscCode || ""}
                  onChange={(e) => setFormData({ ...formData, ifscCode: e.target.value.toUpperCase() })}
                />
              </div>
              <div>
                <label className="block text-[12px] md:text-[13px] font-medium uppercase tracking-wider text-kite-text-light mb-1">
                  Branch
                </label>
                <input
                  type="text"
                  className="w-full border-b border-kite-border py-2 bg-transparent text-[14px] md:text-[15px] font-normal text-kite-text focus:border-kite-blue outline-none transition-colors"
                  value={formData.branch || ""}
                  onChange={(e) => setFormData({ ...formData, branch: e.target.value })}
                />
              </div>
              
              <div className="pt-4">
                <button onClick={handleSave} className="w-full bg-kite-blue text-white py-3 rounded font-normal text-[14px] md:text-[15px] hover:opacity-90 transition-colors">
                  Save Bank Details
                </button>
              </div>
            </div>
          </div>
        )}

        {currentView === "show_users" && (
          <div className="bg-white dark:bg-kite-surface flex-1 min-h-full animate-fade-in relative pb-0 hidden md:block">
            <div className="px-4 py-4 flex flex-col gap-4 border-b border-kite-border-soft sticky top-0 z-10 bg-white dark:bg-kite-surface">
              <div className="flex items-center">
                <button onClick={() => setCurrentView("menu")} className="mr-4 text-kite-text p-1 flex items-center justify-center">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <h1 className="text-[18px] md:text-[20px] font-medium text-kite-text">User Details</h1>
              </div>
              <div className="relative">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-kite-text-light" />
                <input
                  type="text"
                  placeholder="Search users..."
                  value={userSearchTerm}
                  onChange={(e) => setUserSearchTerm(e.target.value)}
                  className="w-full pl-9 pr-4 py-2 bg-[#F8F9FA] dark:bg-kite-bg dark:md:bg-[#000000] border border-kite-border rounded text-[14px] text-kite-text focus:outline-none focus:border-kite-blue transition-colors"
                />
              </div>
            </div>
            
            <div className="p-4 md:p-6 overflow-x-auto">
              <table className="w-full min-w-[800px] text-left border-collapse">
                <thead>
                  <tr className="border-b border-kite-border-soft text-[11px] uppercase text-kite-text-light tracking-wider">
                    <th className="pb-3 px-4 font-normal">ID</th>
                    <th className="pb-3 px-4 font-normal">Name</th>
                    <th className="pb-3 px-4 font-normal">Email ID</th>
                    <th className="pb-3 px-4 font-normal">Password</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-kite-border-soft">
                  {state.users
                    .filter(u => u.id !== "admin" && !u.id.startsWith("biz_") && !u.id.startsWith("inv_") && (
                      (u.name || "").toLowerCase().includes(userSearchTerm.toLowerCase()) ||
                      (u.userId || "").toLowerCase().includes(userSearchTerm.toLowerCase()) ||
                      (u.email || "").toLowerCase().includes(userSearchTerm.toLowerCase())
                    ))
                    .map((u, i) => (
                      <tr key={u.id || i} className="hover:bg-gray-50 dark:md:hover:bg-[#000000] transition-colors">
                        <td className="py-3 px-4 text-[14px] font-medium text-kite-text">{u.userId}</td>
                        <td className="py-3 px-4 text-[14px] text-kite-text">{u.name}</td>
                        <td className="py-3 px-4 text-[14px] text-kite-text">{u.email || '-'}</td>
                        <td className="py-3 px-4 text-[14px] font-mono text-kite-text-light">{u.password}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
              {state.users.filter(u => u.id !== "admin" && !u.id.startsWith("biz_") && !u.id.startsWith("inv_")).length === 0 && (
                <div className="text-center py-10 text-kite-text-light text-[14px]">No users signed up yet.</div>
              )}
            </div>
          </div>
        )}


        {currentView === "tax_payer" && (
          <div className="bg-white dark:bg-kite-surface flex-1 min-h-full animate-fade-in relative pb-0">
            <div className="px-4 py-4 flex items-center border-b border-kite-border-soft sticky top-0 z-10 bg-white dark:bg-kite-surface">
              <button onClick={() => setCurrentView("menu")} className="mr-4 text-kite-text p-1 flex items-center justify-center">
                <ArrowLeft className="w-5 h-5" />
              </button>
              <h1 className="text-[18px] md:text-[20px] font-medium text-kite-text">Tax Payer Settings, Percent</h1>
            </div>
            
            <div className="p-5 md:p-6 space-y-6">
              <div className="space-y-4">
                <div className="flex items-center justify-between border-b border-kite-border-soft pb-4">
                  <div>
                    <h3 className="text-[15px] font-medium text-kite-text">Enable Tax Payer</h3>
                    <p className="text-[12px] text-kite-text-light">Automatically charge inactive investors</p>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input type="checkbox" className="sr-only peer" checked={taxPayerConfig.enabled} onChange={(e) => setTaxPayerConfig({...taxPayerConfig, enabled: e.target.checked})} />
                    <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer dark:bg-gray-700 peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-gray-600 peer-checked:bg-kite-blue"></div>
                  </label>
                </div>

                <div className="space-y-4">
                  <h3 className="text-[15px] font-medium text-kite-text">Duration Type</h3>
                  <div className="flex gap-4">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input type="radio" name="durationType" value="hours" checked={taxPayerConfig.durationType === "hours"} onChange={() => setTaxPayerConfig({...taxPayerConfig, durationType: "hours"})} className="text-kite-blue focus:ring-kite-blue" />
                      <span className="text-[14px] text-kite-text">Hours</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input type="radio" name="durationType" value="days" checked={taxPayerConfig.durationType === "days"} onChange={() => setTaxPayerConfig({...taxPayerConfig, durationType: "days"})} className="text-kite-blue focus:ring-kite-blue" />
                      <span className="text-[14px] text-kite-text">Days</span>
                    </label>
                  </div>
                </div>

                {taxPayerConfig.durationType === "hours" ? (
                  <div className="space-y-4 border border-kite-border p-4 rounded bg-gray-50 dark:bg-kite-bg">
                    <div>
                      <label className="block text-[12px] font-medium mb-1 text-kite-text-light">Hours Threshold</label>
                      <input type="number" min="1" value={taxPayerConfig.hoursThreshold} onChange={(e) => setTaxPayerConfig({...taxPayerConfig, hoursThreshold: Number(e.target.value)})} className="w-full border border-kite-border rounded px-3 py-2 bg-white dark:bg-kite-surface text-[14px] text-kite-text outline-none focus:border-kite-blue" />
                    </div>
                    <div>
                      <label className="block text-[12px] font-medium mb-1 text-kite-text-light">Charge Amount (₹)</label>
                      <input type="text" value={taxPayerConfig.hourlyAmount ? Number(String(taxPayerConfig.hourlyAmount).replace(/,/g, '')).toLocaleString('en-IN') : ''} onChange={(e) => {
                          const val = e.target.value.replace(/,/g, '');
                          if (!isNaN(Number(val)) && val.trim() !== '') {
                            setTaxPayerConfig({...taxPayerConfig, hourlyAmount: Number(val)});
                          } else if (val === '') {
                            setTaxPayerConfig({...taxPayerConfig, hourlyAmount: 0});
                          }
                      }} placeholder="e.g. 500" className="w-full border border-kite-border rounded px-3 py-2 bg-white dark:bg-kite-surface text-[14px] text-kite-text outline-none focus:border-kite-blue" />
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4 border border-kite-border p-4 rounded bg-gray-50 dark:bg-kite-bg">
                    <div>
                      <label className="block text-[12px] font-medium mb-1 text-kite-text-light">Days Threshold</label>
                      <input type="number" min="1" value={taxPayerConfig.daysThreshold} onChange={(e) => setTaxPayerConfig({...taxPayerConfig, daysThreshold: Number(e.target.value)})} className="w-full border border-kite-border rounded px-3 py-2 bg-white dark:bg-kite-surface text-[14px] text-kite-text outline-none focus:border-kite-blue" />
                    </div>
                    <div>
                      <label className="block text-[12px] font-medium mb-1 text-kite-text-light">Charge Amount (₹)</label>
                      <input type="text" value={taxPayerConfig.dailyAmount ? Number(String(taxPayerConfig.dailyAmount).replace(/,/g, '')).toLocaleString('en-IN') : ''} onChange={(e) => {
                          const val = e.target.value.replace(/,/g, '');
                          if (!isNaN(Number(val)) && val.trim() !== '') {
                            setTaxPayerConfig({...taxPayerConfig, dailyAmount: Number(val)});
                          } else if (val === '') {
                            setTaxPayerConfig({...taxPayerConfig, dailyAmount: 0});
                          }
                      }} placeholder="e.g. 1000" className="w-full border border-kite-border rounded px-3 py-2 bg-white dark:bg-kite-surface text-[14px] text-kite-text outline-none focus:border-kite-blue" />
                    </div>
                  </div>
                )}
              </div>
              
              <div className="pt-4">
                <button onClick={handleSaveTaxPayer} className="w-full bg-kite-blue text-white py-3 rounded font-normal text-[14px] md:text-[15px] hover:opacity-90 active:scale-[0.98] transition-all">
                  Save Tax Payer Settings
                </button>
              </div>
            </div>
          </div>
        )}

        {currentView === "market" && (
          <div className="bg-white dark:bg-kite-surface flex-1 min-h-full animate-fade-in relative pb-0">
            <div className="px-4 py-4 flex items-center border-b border-kite-border-soft sticky top-0 z-10 bg-white dark:bg-kite-surface">
              <button onClick={() => setCurrentView("menu")} className="mr-4 text-kite-text p-1 flex items-center justify-center">
                <ArrowLeft className="w-5 h-5" />
              </button>
              <h1 className="text-[18px] md:text-[20px] font-medium text-kite-text">Market Timing</h1>
            </div>
            
            <div className="p-5 md:p-6 space-y-6">
              <div className="space-y-4">
                {['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].map(day => (
                   <div key={day} className="flex flex-col md:flex-row items-start md:items-center justify-between border-b border-kite-border py-3 gap-2">
                      <div className="flex items-center space-x-3 w-32">
                         <input type="checkbox" checked={marketTiming.days[day].isOpen} onChange={(e) => {
                             setMarketTiming((prev: any) => ({
                               ...prev,
                               days: { ...prev.days, [day]: { ...prev.days[day], isOpen: e.target.checked } }
                             }));
                         }} className="w-4 h-4 text-kite-blue border-kite-border rounded focus:ring-kite-blue focus:ring-1" />
                         <span className="text-[14px] text-kite-text font-medium capitalize">{day}</span>
                      </div>
                      <div className="flex items-center space-x-2 flex-1 w-full md:w-auto">
                         <div className="flex-1">
                             <input type="time" disabled={!marketTiming.days[day].isOpen}
                                value={marketTiming.days[day].openTime} 
                                onChange={(e) => setMarketTiming((prev: any) => ({
                                   ...prev,
                                   days: { ...prev.days, [day]: { ...prev.days[day], openTime: e.target.value } }
                                }))}
                                className="w-full border-b border-kite-border py-1 bg-transparent text-[14px] font-normal text-kite-text focus:border-kite-blue outline-none transition-colors disabled:opacity-50" />
                         </div>
                         <span className="text-kite-text-light text-[12px]">to</span>
                         <div className="flex-1">
                             <input type="time" disabled={!marketTiming.days[day].isOpen}
                                value={marketTiming.days[day].closeTime} 
                                onChange={(e) => setMarketTiming((prev: any) => ({
                                   ...prev,
                                   days: { ...prev.days, [day]: { ...prev.days[day], closeTime: e.target.value } }
                                }))}
                                className="w-full border-b border-kite-border py-1 bg-transparent text-[14px] font-normal text-kite-text focus:border-kite-blue outline-none transition-colors disabled:opacity-50" />
                         </div>
                      </div>
                   </div>
                ))}
              </div>
              
              <div className="pt-4">
                <button onClick={handleSaveMarketTiming} className="w-full bg-kite-blue text-white py-3 rounded font-normal text-[14px] md:text-[15px] hover:opacity-90 transition-colors">
                  Save Market Time
                </button>
              </div>
            </div>
          </div>
        )}

        {currentView === "statement" && (
          <div className="bg-white dark:bg-kite-surface flex-1 animate-fade-in relative pb-0 min-h-full">
            <div className="px-4 py-4 flex flex-col md:flex-row md:items-center justify-between border-b border-kite-border-soft sticky top-0 z-10 bg-white dark:bg-kite-surface gap-3">
              <div className="flex items-center">
                <button onClick={() => setCurrentView("funds")} className="mr-4 text-kite-text p-1 flex items-center justify-center">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <h1 className="text-[18px] md:text-[20px] font-medium text-kite-text">Financial Statement</h1>
              </div>
              <div className="flex items-center gap-2 w-full md:w-auto">
                <div className="relative w-full">
                  <Search className="w-4 h-4 text-kite-text-light absolute left-3 top-1/2 transform -translate-y-1/2" />
                  <input
                    type="text"
                    placeholder="Search statement..."
                    className="pl-9 pr-4 py-1.5 border border-kite-border-soft rounded text-[13px] text-kite-text outline-none focus:border-kite-blue w-full md:w-64 bg-transparent"
                    value={statementSearchTerm}
                    onChange={(e) => setStatementSearchTerm(e.target.value)}
                  />
                </div>
              </div>
            </div>

            <div className="p-4 md:p-6">
              {bankTransactions.length > 0 ? (
                <div className="border border-kite-border rounded overflow-hidden">
                  <table className="w-full text-left text-[13px] md:text-[14px] text-kite-text">
                    <thead className="bg-[#F8F9FA] dark:bg-kite-bg dark:md:bg-[#000000] border-b border-kite-border">
                      <tr>
                        <th className="py-3 px-4 font-normal text-kite-text-light text-[12px] uppercase tracking-wider">Date</th>
                        <th className="py-3 px-4 font-normal text-kite-text-light text-[12px] uppercase tracking-wider">User List</th>
                        <th className="py-3 px-4 text-right font-normal text-kite-text-light text-[12px] uppercase tracking-wider">Debit(-₹)</th>
                        <th className="py-3 px-4 text-right font-normal text-kite-text-light text-[12px] uppercase tracking-wider">Credit(+₹)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-kite-border-soft">
                      {bankTransactions.filter(tx => 
                        tx.title.toLowerCase().includes(statementSearchTerm.toLowerCase()) || 
                        tx.description.toLowerCase().includes(statementSearchTerm.toLowerCase()) ||
                        tx.amount.toString().includes(statementSearchTerm) ||
                        new Date(tx.date).toLocaleDateString("en-IN", {
                          day: "2-digit",
                          month: "short",
                          year: "numeric",
                        }).toLowerCase().includes(statementSearchTerm.toLowerCase())
                      ).map((tx) => (
                        <tr key={tx.id} className="hover:bg-gray-50 dark:md:hover:bg-[#000000] border-b border-kite-border-soft">
                          <td className="py-3 px-4 text-[12px] text-kite-text-light whitespace-nowrap align-middle">
                            {new Date(tx.date).toLocaleDateString("en-IN", {
                              day: "2-digit",
                              month: "short",
                              year: "numeric",
                            })}
                          </td>
                          <td className="py-3 px-4 align-middle">
                             <div className="flex items-center gap-2">
                               <span className="text-[13px] md:text-[14px] font-medium text-kite-text whitespace-nowrap">{tx.title}</span>
                               <span className="text-[12px] text-kite-text-light truncate max-w-[200px] md:max-w-md hidden sm:inline-block">- {tx.description}</span>
                             </div>
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-[13px] md:text-[14px] align-middle whitespace-nowrap text-[#DF514C] dark:text-[#E25F5B]">
                            {tx.type === "DEBIT" ? `₹${formatINR(tx.amount).replace("₹", "")}` : "-"}
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-[13px] md:text-[14px] align-middle whitespace-nowrap text-[#4CAF50] dark:text-[#5B9A5D]">
                            {tx.type === "CREDIT" ? `₹${formatINR(tx.amount).replace("₹", "")}` : "-"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="py-12 text-center text-kite-text-light text-[13px] md:text-[14px] border border-kite-border-soft rounded bg-[#F8F9FA] dark:bg-kite-bg dark:md:bg-[#000000]">
                  No transactions recorded yet.
                </div>
              )}
            </div>
          </div>
        )}

        {currentView === "settings" && (
          <div 
            className="bg-[#F8F9FA] dark:bg-kite-bg flex-1 animate-fade-in relative pb-0 min-h-full md:hidden block"
            onTouchStart={onTouchStart}
            onTouchMove={onTouchMove}
            onTouchEnd={onTouchEndEvent}
          >
            <div className="px-4 py-4 flex items-center border-b border-kite-border-soft sticky top-0 z-10 bg-white dark:bg-kite-surface">
              <button onClick={() => setCurrentView("menu")} className="mr-4 text-kite-text p-1 flex items-center justify-center">
                <ArrowLeft className="w-5 h-5" />
              </button>
              <h1 className="text-[18px] font-medium text-kite-text">Settings, Percent</h1>
            </div>

            <div className="pt-2">
               <div className="px-5 py-3 border-b border-kite-border-soft bg-white dark:bg-kite-surface">
                 <span className="text-[13px] text-kite-blue font-medium uppercase tracking-wider">Theme</span>
               </div>
               <div className="bg-white dark:bg-kite-surface">
                 <button onClick={() => setTheme("light")} className="flex items-center justify-between px-5 py-4 border-b border-kite-border-soft active:bg-gray-50 dark:active:bg-[#000000] w-full text-left">
                    <span className="text-[15px] font-normal text-kite-text">Default</span>
                    {theme === "light" && <BadgeCheck className="w-4 h-4 text-kite-blue" />}
                 </button>
                  <button onClick={() => setTheme("dark")} className="flex items-center justify-between px-5 py-4 border-b border-kite-border-soft active:bg-gray-50 dark:active:bg-[#000000] w-full text-left">
                     <span className="text-[15px] font-normal text-kite-text">Dark</span>
                     {theme === "dark" && <BadgeCheck className="w-4 h-4 text-kite-blue" />}
                  </button>
                </div>
             </div>
           </div>
         )}

      </div>

      {/* Image Cropper Modal */}
      {imageSrc && (
        <div className="fixed inset-0 z-[100] bg-black/50 dark:bg-black/70 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-kite-surface rounded w-full max-w-2xl overflow-hidden flex flex-col h-[80vh]">
            <div className="p-4 border-b border-kite-border-soft flex justify-between items-center">
              <h3 className="font-medium text-[15px] md:text-[16px] text-kite-text">
                Crop Photo
              </h3>
              <button
                onClick={() => setImageSrc(null)}
                className="p-1 hover:bg-gray-100 dark:md:hover:bg-[#000000] rounded-full text-kite-text-light"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 relative bg-gray-900">
              <Cropper
                image={imageSrc}
                crop={crop}
                zoom={zoom}
                aspect={1}
                cropShape="round"
                showGrid={false}
                onCropChange={setCrop}
                onCropComplete={onCropComplete}
                onZoomChange={setZoom}
              />
            </div>
            <div className="p-5 md:p-6 bg-white dark:bg-kite-surface border-t border-kite-border-soft">
              <div className="mb-6 flex items-center space-x-4">
                <span className="text-[13px] md:text-[14px] font-medium text-kite-text-light">
                  Zoom
                </span>
                <input
                  type="range"
                  value={zoom}
                  min={1}
                  max={3}
                  step={0.1}
                  onChange={(e) => setZoom(Number(e.target.value))}
                  className="w-full h-1 bg-gray-200 dark:bg-gray-700 rounded-lg appearance-none cursor-pointer"
                />
              </div>
              <div className="flex justify-end space-x-3">
                <button
                  onClick={() => setImageSrc(null)}
                  className="px-5 py-2 text-[13px] md:text-[14px] font-normal text-kite-text hover:bg-gray-50 dark:md:hover:bg-[#000000] border border-kite-border rounded"
                >
                  Cancel
                </button>
                <button
                  onClick={createCroppedImage}
                  className="px-5 py-2 text-[13px] md:text-[14px] font-normal text-white bg-kite-blue hover:opacity-90 rounded shadow-sm"
                >
                  Save Photo
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {showAppCode && (
        <div className="fixed inset-0 z-[200] flex items-end justify-center bg-black/40 animate-fade-in" onClick={() => setShowAppCode(false)}>
          <div className="bg-white dark:bg-kite-surface w-full max-w-md rounded-t-2xl p-6 pb-12 flex flex-col items-center" onClick={e => e.stopPropagation()}>
            <h2 className="text-[20px] font-semibold text-kite-text mb-2">App Code</h2>
            <p className="text-[14px] text-kite-text-light mb-8">Enter this code to login to Kite web</p>
            <div className="text-[32px] font-medium tracking-[0.5em] text-kite-text mb-6">
              {appCode}
            </div>
            <div className="w-full bg-gray-200 dark:bg-gray-700 h-0.5 mb-4 relative">
              <div 
                className="absolute top-0 left-0 h-full bg-kite-blue transition-all duration-1000 ease-linear" 
                style={{ width: `${(appCodeSeconds / 30) * 100}%` }}
              ></div>
            </div>
            <p className="text-[13px] text-kite-text-light">
              Changes in <span className="text-kite-blue">{appCodeSeconds}s</span>
            </p>
          </div>
        </div>
      )}

      {viewPhotoUrl && (
        <div 
          className="fixed inset-0 z-[300] bg-black/90 flex flex-col items-center justify-center p-4 animate-fade-in"
          onClick={() => setViewPhotoUrl(null)}
        >
          <div className="absolute top-4 right-4 p-2 bg-black/50 text-white rounded-full cursor-pointer hover:bg-black/70 transition-colors z-10" onClick={() => setViewPhotoUrl(null)}>
            <X className="w-6 h-6" />
          </div>
          <img 
            src={viewPhotoUrl} 
            alt="Profile View" 
            className="max-w-full max-h-full object-contain select-none" 
            onClick={e => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
}
