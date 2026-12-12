/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect, useLayoutEffect, useRef } from"react";
import { collection, doc, getDoc, getDocs, limit, query, where } from "firebase/firestore";
import { db } from "./utils/firebase";
import { AppProvider } from "./utils/AppContext";
import { useKeyboardShortcuts } from "./hooks/useKeyboardShortcuts";
import { AppUser, View } from"./types";
import { getDefaultViewForRole, hasDualRoleAccess, isAdminUser, isViewAllowedForRole, normalizeAdminAccountUser, normalizeUserRole } from "./utils/roleAccess";
import { clearRoleSession, getSavedRoleSession, saveRoleSession } from "./utils/authLogin";
import TopNav from"./components/TopNav";
import BusinessSidebar from"./components/BusinessSidebar";
import MobileBottomNav from"./components/MobileBottomNav";
import Dashboard from"./pages/Dashboard";
import DataAnalysis from"./pages/DataAnalysis";
import Businesses from"./pages/Businesses";
import Investors from"./pages/Investors";
import Investments from"./pages/Investments";
import Banking from"./pages/Banking";
import AdminPage from"./pages/AdminPage";
import InvestorChat from "./pages/InvestorChat";
import { Menu, X, WifiOff, Sun, Moon, Laptop } from"lucide-react";
import { useTheme } from"./utils/ThemeContext";
import { Logo } from "./components/Logo";
import Login from "./components/Login";

import { useAppContext } from"./utils/AppContext";
import { MOCK_BUSINESSES } from"./utils/mockData";
import {
  MarketSimulationProvider,
  useMarketSimulation,
} from"./utils/MarketSimulationContext";

function GlobalMarketAlerts() {
  const { marketState, removeAlert } = useMarketSimulation();
  if (marketState.alerts.length === 0) return null;
  return (
    <div className="fixed top-2 md:p-4 right-4 z-[100] flex flex-col gap-2 pointer-events-none">
      {marketState.alerts.map((alert) => (
        <div
          key={alert.id}
          className={`pointer-events-auto flex items-start gap-1.5 md:p-3 p-2 md:p-4 rounded-sm border w-80 translate-x-0 transition-transform ${
            alert.type ==="shock"
              ?"bg-red-900/90 text-[#DF514C] dark:text-[#E25F5B]-50 border-red-700/50 backdrop-blur-md"
              :"bg-emerald-900/90 text-emerald-50 border-emerald-700/50 backdrop-blur-md"
          }`}
        >
          <div className="flex-1 text-sm font-medium leading-snug">
            {alert.message}
          </div>
          <button
            onClick={() => removeAlert(alert.id)}
            className="text-kite-text/50 hover:text-kite-text shrink-0 p-1"
          >
            <X className="w-3 md:w-4 h-3 md:h-4" />
          </button>
        </div>
      ))}
    </div>
  );
}

function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(navigator.onLine);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  return isOnline;
}

function ThemeToggleButton() {
  const { theme, setTheme } = useTheme();

  const cycleTheme = () => {
    if (theme ==="light") setTheme("dark");
    else if (theme ==="dark") setTheme("system");
    else setTheme("light");
  };

  return (
    <button className="font-medium hover:text-kite-blue transition-colors" onClick={cycleTheme} > {theme ==="light" ? ( <Sun className="w-5 h-5" /> ) : theme ==="dark" ? ( <Moon className="w-5 h-5" /> ) : ( <Laptop className="w-5 h-5" /> )} </button>
  );
}

function MainLayout() {
  const { state, role, dispatch } = useAppContext();
  const effectiveRole = role || normalizeUserRole(state.currentUser);
  const isDualRole = hasDualRoleAccess(state.currentUser);
  const [currentView, setCurrentView] = useState<View>(() => {
    const isMob = typeof window !== 'undefined' && window.innerWidth < 768;
    return getDefaultViewForRole(effectiveRole, isMob);
  });

  useEffect(() => {
    const isMob = typeof window !== 'undefined' && window.innerWidth < 768;
    if (!isViewAllowedForRole(currentView, effectiveRole)) {
      setCurrentView(getDefaultViewForRole(effectiveRole, isMob));
    }
  }, [effectiveRole, currentView]);

  useEffect(() => {
    const handleMobileTradeNavigate = () => {
      if (isViewAllowedForRole("investments", effectiveRole)) {
        setCurrentView("investments");
      }
    };
    window.addEventListener("mobileNavigateToInvestments", handleMobileTradeNavigate);
    return () => window.removeEventListener("mobileNavigateToInvestments", handleMobileTradeNavigate);
  }, [effectiveRole]);

  const { isDark } = useTheme();

  useEffect(() => {
    document.body.setAttribute("data-current-view", currentView);
  }, [currentView]);

  // Keep mobile root background and theme-color strictly synced with solid header color to prevent iOS 27 top blur sampling mismatch
  useEffect(() => {
    const syncMobileTopColor = () => {
      if (window.innerWidth > 768) return;
      const topColor = isDark
        ? "#000000"
        : currentView === "businesses" || currentView === "investors"
        ? "#ececed"
        : "#FFFFFF";
      document.documentElement.style.backgroundColor = topColor;
      document.body.style.backgroundColor = topColor;
      const meta =
        document.getElementById("app-theme-color") ||
        document.querySelector('meta[name="theme-color"]');
      if (meta) {
        meta.setAttribute("content", topColor);
      }
    };

    syncMobileTopColor();
    window.addEventListener("resize", syncMobileTopColor);
    return () => window.removeEventListener("resize", syncMobileTopColor);
  }, [currentView, isDark]);

  // Keyboard Shortcuts Mapping
  useKeyboardShortcuts({
    'ctrl+s': () => {
      console.log('Saved data (Placeholder for Ctrl+S)');
    },
    'ctrl+k': () => {
      console.log('Open search (Placeholder for Ctrl+K)');
    },
    'shift+enter': () => {
      console.log('Performed Shift+Enter action');
    }
  });

  // Scroll preservation for main tabs
  const scrollPositions = useRef<{ [key: string]: number }>({});
  const mainRef = useRef<HTMLElement | null>(null);

  const handleNavigate = (newView: View) => {
    if (!isViewAllowedForRole(newView, effectiveRole)) return;
    if (!mainRef.current) mainRef.current = document.querySelector("main");
    if (mainRef.current) {
      scrollPositions.current[currentView] = mainRef.current.scrollTop;
    }
    setCurrentView(newView);
  };

  useLayoutEffect(() => {
    if (!mainRef.current) mainRef.current = document.querySelector("main");
    if (mainRef.current) {
      mainRef.current.scrollTop = scrollPositions.current[currentView] || 0;
    }
  }, [currentView]);

  // Removed one-time migration to prevent unintended repeated Firestore writes and reads on mount.

  const renderView = () => {
    switch (currentView) {
      case"dashboard":
        return <Dashboard />;
      case"data-analysis":
        return <DataAnalysis onNavigate={handleNavigate} />;
      case"businesses":
        return <Businesses />;
      case"investors":
        return <Investors />;
      case"investments":
        return <Investments />;
      case"banking":
        return <Banking />;
      case"chat":
        return <InvestorChat isActive={currentView === "chat"} />;
      case"admin":
        return <AdminPage />;
      default:
        return <Dashboard />;
    }
  };

  return (
    <div className="mobile-app-shell h-screen bg-white dark:bg-[#000000] text-kite-text flex flex-col overflow-hidden font-sans">
      <div className="w-full h-full flex flex-col bg-white dark:bg-kite-bg dark:md:bg-[#000000] relative overflow-hidden">
        <TopNav currentView={currentView} onNavigate={handleNavigate} />

        {/* Solid top safe-area shield for iPhone 16 / iOS 27 to prevent top progressive blur */}
        <div
          className="md:hidden fixed top-0 left-0 right-0 z-[45] pointer-events-none ios-top-blur-shield"
          aria-hidden="true"
        />

        {/* Mobile Header - 100% Solid Opaque (No Blur) */}
        <header
          className={`md:hidden flex items-center justify-between px-4 pb-3 border-b shrink-0 z-40 fixed top-0 left-0 right-0 mobile-header-safe ${
            currentView === "businesses" || currentView === "investors"
              ? "bg-[#ececed] dark:bg-[#000000] border-transparent dark:border-transparent"
              : currentView === "data-analysis"
              ? "bg-white dark:bg-[#000000] border-kite-border-soft dark:border-transparent"
              : "bg-white dark:bg-[#000000] border-kite-border-soft dark:border-kite-border-soft"
          }`}
        >
          <div
            className="flex flex-col cursor-pointer"
            onClick={() => handleNavigate("admin")}
          >
            <Logo />
          </div>

          <div className="flex items-center gap-2.5">
            {isDualRole && (
              <div className="flex items-center p-0.5 rounded-sm border border-kite-border bg-white/80 dark:bg-kite-surface">
                <button
                  type="button"
                  onClick={() => {
                    if (effectiveRole !== "BUSINESS_OWNER") {
                      dispatch({ type: "SWITCH_ROLE_MODE", payload: "BUSINESS_OWNER" });
                      setCurrentView("businesses");
                    }
                  }}
                  className={`px-2 py-0.5 text-[11px] font-medium rounded-[2px] transition-colors ${
                    effectiveRole === "BUSINESS_OWNER"
                      ? "bg-kite-blue text-white"
                      : "text-kite-text-light"
                  }`}
                >
                  Business
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (effectiveRole !== "INVESTOR") {
                      dispatch({ type: "SWITCH_ROLE_MODE", payload: "INVESTOR" });
                      setCurrentView("investors");
                    }
                  }}
                  className={`px-2 py-0.5 text-[11px] font-medium rounded-[2px] transition-colors ${
                    effectiveRole === "INVESTOR"
                      ? "bg-kite-blue text-white"
                      : "text-kite-text-light"
                  }`}
                >
                  Investor
                </button>
              </div>
            )}
            <ThemeToggleButton />
          </div>
        </header>

        {/* Spacer outside scroll container so scrolling content never passes behind the top bar or iPhone 16 Dynamic Island */}
        <div
          className="md:hidden flex items-center justify-between px-4 pb-3 opacity-0 pointer-events-none shrink-0 mobile-header-safe"
          aria-hidden="true"
        >
          <div className="flex flex-col">
            <Logo />
          </div>
          <div className="w-5 h-5"></div>
        </div>

        <div className="flex-1 flex overflow-hidden relative">
          {/* Desktop Sidebar (Marketwatch - Admin, Business Owner & Investor) */}
          {(effectiveRole === "ADMIN" || effectiveRole === "BUSINESS_OWNER" || effectiveRole === "INVESTOR") && (
            <div className="hidden md:flex flex-col bg-white dark:bg-kite-bg shrink-0 w-[320px] lg:w-[410px] max-w-[45vw] border-r border-kite-border z-[100] sidebar-container">
              <BusinessSidebar />
            </div>
          )}

          {/* Main Content */}
          <main className="flex-1 w-full min-w-0 overflow-y-auto overflow-x-hidden flex flex-col bg-white dark:bg-kite-bg text-kite-text relative main-container">
            <div className={currentView === "chat" ? "w-full h-full p-0" : "w-full px-0 py-0 pb-20 md:px-0 md:py-0 md:pb-8 lg:px-0 lg:py-0"}>
              {effectiveRole === "ADMIN" && (
                <div
                  style={{ display: currentView === "dashboard" ? "block" : "none" }}
                >
                  <Dashboard />
                </div>
              )}
              {(effectiveRole === "ADMIN" || effectiveRole === "INVESTOR") && (
                <div
                  key={`da_${effectiveRole || "guest"}`}
                  style={{
                    display: currentView === "data-analysis" ? "block" : "none",
                  }}
                >
                  <DataAnalysis onNavigate={handleNavigate} />
                </div>
              )}
              {(effectiveRole === "ADMIN" || effectiveRole === "BUSINESS_OWNER") && (
                <div
                  key={`biz_${effectiveRole || "guest"}`}
                  style={{ display: currentView ==="businesses" ?"block" :"none" }}
                >
                  <Businesses />
                </div>
              )}
              {(effectiveRole === "ADMIN" || effectiveRole === "BUSINESS_OWNER" || effectiveRole === "INVESTOR") && (
                <div
                  key={`inv_${effectiveRole || "guest"}`}
                  style={{ display: currentView ==="investors" ?"block" :"none" }}
                >
                  <Investors />
                </div>
              )}
              {(effectiveRole === "ADMIN" || effectiveRole === "INVESTOR") && (
                <div
                  key={`invmt_${effectiveRole || "guest"}`}
                  style={{
                    display: currentView ==="investments" ?"block" :"none",
                  }}
                >
                  <Investments />
                </div>
              )}
              {effectiveRole === "ADMIN" && (
                <div
                  style={{ display: currentView === "banking" ? "block" : "none" }}
                >
                  <Banking />
                </div>
              )}
              {effectiveRole === "INVESTOR" && (
                <div
                  key={`chat_${effectiveRole || "guest"}`}
                  style={{ display: currentView === "chat" ? "block" : "none" }}
                >
                  <InvestorChat isActive={currentView === "chat"} />
                </div>
              )}
              <div
                key={`admin_${effectiveRole || "guest"}`}
                style={{ display: currentView ==="admin" ?"block" :"none" }}
              >
                <AdminPage onNavigate={handleNavigate} />
              </div>
            </div>
          </main>
        </div>
      </div>

      {/* Mobile Bottom Navigation */}
      <div className="md:hidden fixed bottom-0 left-0 w-full h-[calc(56px+env(safe-area-inset-bottom))] pb-[env(safe-area-inset-bottom)] bg-white dark:bg-kite-bg border-t border-kite-border flex justify-between items-center z-[100] shadow-[0_-2px_10px_rgba(0,0,0,0.02)] footer-nav">
        <MobileBottomNav
          currentView={currentView}
          onNavigate={handleNavigate}
        />
      </div>
    </div>
  );
}

export default function App() {
  const isOnline = useOnlineStatus();

  if (!isOnline) {
    return (
      <div className="min-h-screen bg-kite-red/10 flex items-center justify-center font-sans text-kite-text p-4">
        <div className="bg-white dark:bg-kite-surface p-2 md:p-4 md:p-8 rounded-sm md:rounded max-w-md w-full text-center border-t-8 border-red-500">
          <WifiOff className="w-10 h-10 md:w-16 md:h-16 mx-auto text-[#DF514C] dark:text-[#E25F5B] mb-3 md:mb-6" />
          <h1 className="text-xs md:text-base font-medium text-kite-text mb-4 tracking-tight">
            No Internet Connection
          </h1>
          <p className="text-kite-text-light font-medium mb-4 md:mb-8">
            This system requires an active WiFi or internet connection to
            function. Please reconnect to access the module.
          </p>
          <div className="flex items-center justify-center space-x-2 text-sm font-medium text-[#DF514C] dark:text-[#E25F5B] bg-kite-red/10 py-3 rounded-sm">
            <span className="w-2 h-2 rounded-full bg-kite-red animate-pulse"></span>
            <span>Waiting for connection...</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <AppProvider>
      <MarketSimulationProvider>
        <AuthWrapper />
      </MarketSimulationProvider>
    </AppProvider>
  );
}

function AuthWrapper() {
  const { state, dispatch } = useAppContext();
  const [isChecking, setIsChecking] = useState(true);

  useEffect(() => {
    // Immediate check for saved ID to avoid flicker if possible
    const savedUserId = localStorage.getItem("loggedInUserId");
    const lastLoginTime = localStorage.getItem("lastLoginTime");
    const isDesktop = window.innerWidth >= 768;
    const now = Date.now();
    const twentyFourHours = 24 * 60 * 60 * 1000;
    
    if (!savedUserId) {
      clearRoleSession();
      return;
    }

    if (savedUserId === "admin" && !state.currentUser) {
       if (isDesktop && (!lastLoginTime || now - parseInt(lastLoginTime) > twentyFourHours)) {
          // Do not auto-login
       } else {
          dispatch({ type: "SET_CURRENT_USER", payload: { id: "admin", userId: "admin", name: "Admin", email: "admin@app", role: "CEO" } as any });
       }
    } else if (!state.currentUser) {
      const savedRoleSession = getSavedRoleSession();
      if (savedRoleSession && savedRoleSession.id === savedUserId) {
        dispatch({ type: "SET_CURRENT_USER", payload: savedRoleSession });
      }
    }
  }, []);


  // Inactivity Tax Processor (Admin-only global job)
  useEffect(() => {
    if (state.loading || !state.usersLoaded || !state.settings?.inactivityTax?.enabled || !isAdminUser(state.currentUser)) return;

    const interval = setInterval(() => {
      const now = Date.now();
      const taxConfig = state.settings.inactivityTax;
      if (!taxConfig || !taxConfig.enabled) return;

      const durationMs = taxConfig.durationType === "hours" 
        ? taxConfig.hoursThreshold * 60 * 60 * 1000 
        : taxConfig.daysThreshold * 24 * 60 * 60 * 1000;
        
      const taxAmount = taxConfig.durationType === "hours" 
        ? taxConfig.hourlyAmount 
        : taxConfig.dailyAmount;

      if (taxAmount <= 0) return;

      let taxApplied = false;
      const nextLastProcessedMap: Record<string, number> = {
        ...(taxConfig.lastProcessedMap || {}),
      };

      state.investors.forEach(investor => {
        // Find if investor has any active investments
        const hasActiveInvestments = state.investments.some(inv => inv.investorId === investor.id && inv.status === 'active');
        
        if (!hasActiveInvestments) {
          // Check last processed
          const lastProcessed =
            nextLastProcessedMap[investor.id] ||
            (investor as any).createdAt ||
            investor.joinDate ||
            now;
          if (now - lastProcessed >= durationMs) {
            // Apply tax
            taxApplied = true;
            
            // Deduct from investor
            const taxDeduction = {
              id: Date.now().toString() + "-" + investor.id,
              date: new Date().toISOString(),
              amount: taxAmount,
              type: "WITHDRAW",
              title: "Inactivity Tax",
              description: `Inactivity tax applied for ${taxConfig.durationType === "hours" ? taxConfig.hoursThreshold + " hours" : taxConfig.daysThreshold + " days"}`,
              category: "tax"
            };

            const updatedInvestor = {
              ...investor,
              fundHistory: [...(investor.fundHistory || []), taxDeduction]
            };
            dispatch({ type: "UPDATE_INVESTOR", payload: updatedInvestor });

            nextLastProcessedMap[investor.id] = now;
          }
        } else if (!nextLastProcessedMap[investor.id]) {
          // Initialize timestamp once so investors with active investments get a full window when they withdraw
          nextLastProcessedMap[investor.id] = now;
          taxApplied = true;
        }
      });

      if (taxApplied && state.settings) {
        dispatch({
          type: "UPDATE_SETTINGS",
          payload: {
            ...state.settings,
            inactivityTax: {
              ...taxConfig,
              lastProcessedMap: nextLastProcessedMap,
            },
          },
        });
      }

    }, 60000); // Check every minute

    return () => clearInterval(interval);
  }, [state.loading, state.usersLoaded, state.settings?.inactivityTax, state.investors, state.investments, dispatch]);

  useEffect(() => {
    if (state.loading || !state.usersLoaded) return;
    let cancelled = false;

    const resolveSession = async () => {
      const savedUserId = localStorage.getItem("loggedInUserId");
      const lastLoginTime = localStorage.getItem("lastLoginTime");
      const savedRoleSession = getSavedRoleSession();

      if (!savedUserId) {
        clearRoleSession();
        if (!cancelled) setIsChecking(false);
        return;
      }

      if (savedRoleSession && savedRoleSession.id === savedUserId) {
        if (!state.currentUser || state.currentUser.id !== savedRoleSession.id) {
          dispatch({ type: "SET_CURRENT_USER", payload: savedRoleSession });
        }
        if (!cancelled) setIsChecking(false);
        return;
      }

      if (savedUserId !== "admin") {
        const cleanSavedId = savedUserId.trim().toLowerCase();
        let user = state.users.find(
          (u) =>
            String(u.id || "").trim().toLowerCase() === cleanSavedId ||
            String(u.userId || "").trim().toLowerCase() === cleanSavedId
        );

        // Fetch only the single saved user document if state.users was not preloaded
        if (!user && !savedUserId.startsWith("biz_") && !savedUserId.startsWith("inv_")) {
          if (state.currentUser && (state.currentUser.id === savedUserId || state.currentUser.userId === savedUserId)) {
            user = state.currentUser;
          } else {
            try {
              const directSnap = await getDoc(doc(db, "users", savedUserId.trim()));
              if (directSnap.exists()) {
                const raw = directSnap.data() as AppUser;
                user = { ...raw, id: raw.id || directSnap.id };
              } else {
                const upperId = savedUserId.trim().toUpperCase();
                const qUser = query(
                  collection(db, "users"),
                  where("userId", "in", Array.from(new Set([savedUserId.trim(), upperId]))),
                  limit(1)
                );
                const snap = await getDocs(qUser);
                if (!snap.empty) {
                  const d = snap.docs[0];
                  const raw = d.data() as AppUser;
                  user = { ...raw, id: raw.id || d.id };
                }
              }
            } catch (err) {
              console.warn("Saved user session lookup failed:", err);
            }
          }
        }

        if (cancelled) return;

        if (user) {
          const normalizedUser = normalizeAdminAccountUser(user);
          const isDesktop = window.innerWidth >= 768;
          const now = Date.now();
          const twentyFourHours = 24 * 60 * 60 * 1000;

          if (
            isDesktop &&
            (!lastLoginTime || now - parseInt(lastLoginTime) > twentyFourHours) &&
            isAdminUser(normalizedUser)
          ) {
            // Needs 2FA. Do not auto login. Let Login page handle it.
          } else if (!state.currentUser || state.currentUser.id !== normalizedUser.id) {
            dispatch({ type: "SET_CURRENT_USER", payload: normalizedUser });
          }
        } else {
          clearRoleSession();
          if (state.currentUser && state.currentUser.id !== "admin") {
            dispatch({ type: "SET_CURRENT_USER", payload: null });
          }
        }
      } else {
        const isDesktop = window.innerWidth >= 768;
        const now = Date.now();
        const twentyFourHours = 24 * 60 * 60 * 1000;
        if (isDesktop && (!lastLoginTime || now - parseInt(lastLoginTime) > twentyFourHours)) {
          if (state.currentUser) {
            dispatch({ type: "SET_CURRENT_USER", payload: null });
          }
        }
      }

      if (!cancelled) setIsChecking(false);
    };

    resolveSession();

    return () => {
      cancelled = true;
    };
  }, [state.loading, state.usersLoaded, state.users]);

  const handleLogin = (userId: string, resolvedUser?: AppUser) => {
    localStorage.setItem("loggedInUserId", userId);
    localStorage.setItem("lastLoginTime", Date.now().toString());
    if (userId === "admin") {
      try { localStorage.removeItem("loggedInRoleSession"); } catch {}
      dispatch({ type: "SET_CURRENT_USER", payload: { id: "admin", userId: "admin", name: "Admin", email: "admin@app", role: "CEO" } as any });
    } else if (userId.startsWith("biz_") || userId.startsWith("inv_")) {
      if (resolvedUser) {
        saveRoleSession(resolvedUser);
        dispatch({ type: "SET_CURRENT_USER", payload: resolvedUser });
      }
    } else {
      try { localStorage.removeItem("loggedInRoleSession"); } catch {}
      const cleanId = userId.trim().toLowerCase();
      const matched =
        resolvedUser ||
        state.users.find(
          u =>
            String(u.id || "").trim().toLowerCase() === cleanId ||
            String(u.userId || "").trim().toLowerCase() === cleanId
        );
      if (matched) {
        dispatch({ type: "SET_CURRENT_USER", payload: normalizeAdminAccountUser(matched) });
      }
    }
  };

  if (state.loading || isChecking) {
    return (
      <div className="fixed inset-0 flex h-full w-full items-center justify-center bg-white dark:bg-kite-bg z-50">
        <div className="flex flex-col items-center justify-center gap-6 md:gap-8">
          <div className="flex items-center gap-3 md:gap-5">
            <img 
              src="/logo.svg" 
              alt="Radhika" 
              className="w-14 h-14 md:w-20 md:h-20 object-contain drop-shadow-sm"
            />
            <h1 className="text-3xl md:text-5xl font-semibold tracking-tight text-black dark:text-white">
              Radhika
            </h1>
          </div>
          
          {/* Mobile Progress Bar (hidden on md) */}
          <div className="md:hidden w-40 h-[2px] bg-gray-100 dark:bg-gray-800 rounded overflow-hidden">
            <div className="h-full bg-kite-blue w-full origin-left animate-progress-indeterminate"></div>
          </div>

          {/* Desktop Dots (hidden on sm) */}
          <div className="hidden md:flex items-center justify-center space-x-2.5">
            <div className="w-2.5 h-2.5 bg-kite-text dark:bg-kite-text-light rounded-full animate-dot-1"></div>
            <div className="w-2.5 h-2.5 bg-kite-text dark:bg-kite-text-light rounded-full animate-dot-2"></div>
            <div className="w-2.5 h-2.5 bg-kite-text dark:bg-kite-text-light rounded-full animate-dot-3"></div>
          </div>
        </div>
      </div>
    );
  }

  if (!state.currentUser) {
    return <Login onLogin={handleLogin} />;
  }

  return <MainLayout />;
}
