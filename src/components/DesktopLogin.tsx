import React, { useEffect, useState } from 'react';
import { collection, doc, getDoc, getDocs, limit, query, where } from 'firebase/firestore';
import { db } from '../utils/firebase';
import { useAppContext } from '../utils/AppContext';
import { Logo } from './Logo';
import { generateAppCode } from '../utils/totp';
import { Loader2 } from 'lucide-react';

import { authenticatePortalLogin } from '../utils/authLogin';
import { isAdminUser, normalizeAdminAccountUser } from '../utils/roleAccess';
import { AppUser } from '../types';

export const DesktopLogin = ({ onLogin }: { onLogin: (userId: string, resolvedUser?: AppUser) => void }) => {
  const { state } = useAppContext();
  const savedUserId = localStorage.getItem("loggedInUserId");
  const isSaved2FAEligible = Boolean(
    savedUserId && !savedUserId.startsWith("biz_") && !savedUserId.startsWith("inv_")
  );
  const [step, setStep] = useState(isSaved2FAEligible ? 'code' : 'userid_password');
  
  const [userId, setUserId] = useState(isSaved2FAEligible && savedUserId ? savedUserId : "");
  const [pendingUser, setPendingUser] = useState<AppUser | null>(null);
  const [password, setPassword] = useState("");
  const [showAdminPasswordField, setShowAdminPasswordField] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);

  const trimmedUserId = userId.trim();
  const needsPasswordInput =
    showAdminPasswordField ||
    trimmedUserId.toLowerCase() === "admin" ||
    /^rmas/i.test(trimmedUserId) ||
    trimmedUserId.includes("@");

  const findAdminCollectionUser = (identifier: string): AppUser | undefined => {
    const clean = identifier.trim().toLowerCase();
    if (!clean) return undefined;
    const found = state.users.find(
      (u) =>
        String(u.id || "").trim().toLowerCase() === clean ||
        String(u.userId || "").trim().toLowerCase() === clean
    );
    return found ? normalizeAdminAccountUser(found) : undefined;
  };

  const fetchSingleUserDoc = async (identifier: string): Promise<AppUser | null> => {
    const clean = identifier.trim();
    if (!clean || clean.toLowerCase() === "admin") return null;
    try {
      const directSnap = await getDoc(doc(db, "users", clean));
      if (directSnap.exists()) {
        const raw = directSnap.data() as AppUser;
        return normalizeAdminAccountUser({ ...raw, id: raw.id || directSnap.id });
      }
      const qUser = query(
        collection(db, "users"),
        where("userId", "in", Array.from(new Set([clean, clean.toUpperCase()]))),
        limit(1)
      );
      const snap = await getDocs(qUser);
      if (!snap.empty) {
        const d = snap.docs[0];
        const raw = d.data() as AppUser;
        return normalizeAdminAccountUser({ ...raw, id: raw.id || d.id });
      }
    } catch (err) {
      console.warn("2FA user lookup warning:", err);
    }
    return null;
  };

  useEffect(() => {
    if (
      step !== 'code' ||
      !isSaved2FAEligible ||
      !savedUserId ||
      savedUserId.trim().toLowerCase() === "admin" ||
      pendingUser
    ) {
      return;
    }
    const existing = findAdminCollectionUser(savedUserId);
    if (existing) {
      setPendingUser(existing);
      return;
    }
    let cancelled = false;
    fetchSingleUserDoc(savedUserId).then((fetched) => {
      if (!cancelled && fetched) {
        setPendingUser(fetched);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [step, isSaved2FAEligible, savedUserId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setIsLoading(true);
    
    try {
      if (step === 'userid_password') {
        const result = await authenticatePortalLogin({
          identifier: userId,
          secret: needsPasswordInput ? password : "",
          users: state.users,
        });

        if (result.kind === "requires_password") {
          setShowAdminPasswordField(true);
          setError("Please enter password for this Admin account");
          return;
        }

        if (result.kind === "admin") {
          setPendingUser(null);
          setUserId("admin");
          setStep('code');
          return;
        }

        if (result.kind === "user_account") {
          const normalizedUser = normalizeAdminAccountUser(result.user);
          if (result.requiresAppCode) {
            setPendingUser(normalizedUser);
            setUserId(normalizedUser.userId || result.userId);
            setStep('code');
          } else {
            onLogin(result.userId, normalizedUser);
          }
          return;
        }

        if (result.kind === "business_owner" || result.kind === "investor") {
          onLogin(result.userId, result.user);
          return;
        }

        setError(needsPasswordInput ? "Invalid User ID or Password" : "Invalid ID Number");
      } else if (step === 'code') {
         if (userId.trim().toLowerCase() === "admin") {
           const expectedCode = generateAppCode("admin");
           if (code === expectedCode) {
             onLogin("admin");
             return;
           } else {
             setError("Invalid App Code");
             return;
           }
         }
         const user =
           pendingUser ||
           findAdminCollectionUser(userId) ||
           (await fetchSingleUserDoc(userId));
         if (user) {
           const normalizedUser = normalizeAdminAccountUser(user);
           setPendingUser(normalizedUser);
           const expectedCode = generateAppCode(normalizedUser.userId || normalizedUser.id || userId);
           if (code === expectedCode) {
             onLogin(normalizedUser.id || normalizedUser.userId || userId, normalizedUser);
           } else {
             setError("Invalid App Code");
           }
         } else {
           setStep('userid_password');
         }
      }
    } catch (err) {
      console.error("Login error:", err);
      setError("Unable to verify login. Please try again.");
    } finally {
      setIsLoading(false);
    }
  };

  let user = pendingUser || findAdminCollectionUser(userId);
  let adminProfile = null;
  if (userId.trim().toLowerCase() === "admin" || isAdminUser(user)) {
     try {
       const saved = localStorage.getItem("adminProfile");
       if (saved) adminProfile = JSON.parse(saved);
     } catch (e) {}
  }
  
  const displayPhotoUrl = adminProfile?.photoUrl || user?.photoUrl;
  const displayName = adminProfile?.name || user?.name || "DEMOUSER";
  
  let initials = displayName.substring(0, 2).toUpperCase();
  const parts = displayName.trim().split(" ");
  if (parts.length > 1 && parts[1].length > 0) {
     initials = (parts[0][0] + parts[1][0]).toUpperCase();
  }

  return (
    <div className="min-h-screen bg-[#111111] flex flex-col items-center justify-center font-sans text-white">
      <div className="w-full max-w-[400px] bg-[#000000] p-10 rounded shadow-2xl relative border border-white/5">
        
        {step === 'userid_password' ? (
          <div className="animate-fade-in">
             <div className="flex flex-col items-center mb-8">
               <Logo className="scale-125 mb-4" forceWhiteText={true} />
               <h2 className="text-xl font-medium mt-4 text-[#dddddd]">Login to Kite</h2>
             </div>
             <form onSubmit={handleSubmit} className="space-y-6">
               <div>
                 <label className="block text-xs text-[#999999] mb-1">ID Number / User ID</label>
                 <input 
                   type="text" 
                   placeholder="Enter Investor / Business ID or User ID"
                   className="w-full bg-transparent border-b border-[#444444] py-2 focus:border-[#DF514C] dark:border-[#E25F5B] focus:outline-none transition-colors text-white placeholder:text-[#555555]"
                   value={userId}
                   onChange={e => {
                     setUserId(e.target.value);
                     setError("");
                     if (showAdminPasswordField && !e.target.value.trim()) {
                       setShowAdminPasswordField(false);
                       setPassword("");
                     }
                   }}
                   required
                   autoFocus
                 />
               </div>
               {needsPasswordInput && (
                 <div>
                   <label className="block text-xs text-[#999999] mb-1">Password</label>
                   <input 
                     type="password" 
                     className="w-full bg-transparent border-b border-[#444444] py-2 focus:border-[#DF514C] dark:border-[#E25F5B] focus:outline-none transition-colors text-white"
                     value={password}
                     onChange={e => { setPassword(e.target.value); setError(""); }}
                     required
                   />
                 </div>
               )}
               <button type="submit" disabled={isLoading} className="w-full bg-[#FF5722] hover:bg-[#FF5722] text-white font-medium py-3 rounded transition-colors mt-4 flex justify-center items-center disabled:opacity-100 disabled:pointer-events-none">
                 {isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : "Login"}
               </button>
               {error && <div role="alert" className="text-[#DF514C] dark:text-[#E25F5B] text-sm font-medium text-center mt-2">{error}</div>}
               <div className="mt-6 text-center space-y-2">
                 {!needsPasswordInput && (
                   <div>
                     <button
                       type="button"
                       onClick={() => {
                         setShowAdminPasswordField(true);
                         setError("");
                       }}
                       className="text-[#999999] text-[12px] hover:text-white cursor-pointer"
                     >
                       Admin login with password?
                     </button>
                   </div>
                 )}
                 <span className="block text-[#999999] text-[13px] hover:text-white cursor-pointer">Forgot user ID or password?</span>
               </div>
             </form>
          </div>
        ) : (
          <div className="animate-fade-in flex flex-col items-center">
             {displayPhotoUrl ? (
               <img src={displayPhotoUrl} alt="Profile" className="w-20 h-20 rounded-full object-cover mb-4 shadow-md" />
             ) : (
               <div className="w-20 h-20 rounded-full bg-gray-200 text-gray-800 flex items-center justify-center text-3xl font-normal mb-4 shadow-md">
                 {initials}
               </div>
             )}
             <h2 className="text-xl font-medium mb-1">{user?.userId || userId}</h2>
             <button type="button" onClick={() => { setStep('userid_password'); setPassword(""); }} className="text-[#4184f3] text-[13px] hover:underline mb-8">
               Change user
             </button>
             
             <form onSubmit={handleSubmit} className="w-full space-y-6">
               <div className="relative border border-[#444444] rounded flex items-center bg-[#000000] overflow-hidden">
                  <div className="px-4 py-3 border-r border-[#444444] text-[#999999] bg-[#000000]">
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"></rect><line x1="12" y1="18" x2="12.01" y2="18"></line></svg>
                  </div>
                  <div className="flex-1 relative pt-2">
                     <label className="absolute top-1 left-4 px-1 text-[10px] text-[#999999] bg-[#000000]">App Code</label>
                     <input 
                       type="text"
                       className="w-full bg-transparent pb-2 pt-3 px-4 focus:outline-none tracking-[0.5em] text-center text-white text-lg font-mono"
                       placeholder="••••••"
                       maxLength={6}
                       value={code}
                       onChange={e => setCode(e.target.value.replace(/[^0-9]/g, ''))}
                       required
                       autoFocus
                     />
                  </div>
               </div>
               <p className="text-[#999999] text-[13px] text-center px-2">
                 Open the Kite mobile app on your phone to generate the 2FA App Code. <span className="text-[#4184f3] cursor-pointer hover:underline">Need help?</span>
               </p>
               {error && <div className="text-[#DF514C] dark:text-[#E25F5B] text-sm text-center">{error}</div>}
               <button type="submit" disabled={isLoading} className="w-full bg-[#FF5722] hover:bg-[#FF5722] text-white font-medium py-3.5 rounded transition-colors tracking-wide mt-2 flex justify-center items-center disabled:opacity-100 disabled:pointer-events-none">
                 {isLoading ? <Loader2 className="w-5 h-5 animate-spin" /> : "Continue"}
               </button>
             </form>
             <button onClick={() => { setStep('userid_password'); setPassword(""); }} className="mt-8 text-[#999999] text-[13px] hover:text-white transition-colors">
               Problem with Mobile App Code?
             </button>
          </div>
        )}
      </div>
      
      <div className="flex flex-col items-center mt-12 text-[#666666] px-4">
        <div className="flex items-center justify-center space-x-1.5 mb-2 opacity-50 grayscale">
          <span className="font-semibold text-[#999999] text-[13px] tracking-wide uppercase">RADHIKA</span>
        </div>
        <div className="text-[11px] space-y-2 text-center max-w-2xl font-medium text-[#666666]">
          <p className="mb-6 hover:text-white cursor-pointer transition-colors text-[13px]">Don't have an account? Sign up for free!</p>
          <p className="leading-relaxed">
            Radhika Broking Limited Member of ABDL, HPG, GVT - SAKSHI BANK Reg no RADHIKA0000038655, RMAS - HPG no. IN-RM-56-2026
          </p>
          <p className="pt-2 text-[#555]">v3.0.0</p>
        </div>
      </div>
    </div>
  );
};
