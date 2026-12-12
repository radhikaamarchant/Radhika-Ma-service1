import { useEffect, useState } from "react";
import { View } from"../types";
import { Bookmark, Gavel, User, Briefcase, Users, MessageCircle } from"lucide-react";
import { useAppContext } from "../utils/AppContext";
import { triggerSelectionHaptic } from "../utils/haptics";

interface MobileBottomNavProps {
  currentView: View;
  onNavigate: (view: View) => void;
}
export default function MobileBottomNav({
  currentView,
  onNavigate,
}: MobileBottomNavProps) {
  // Mobile only requested buttons
  const { state, role } = useAppContext();
  const [unreadChatCount, setUnreadChatCount] = useState(0);

  useEffect(() => {
    const handleUnread = (e: Event) => {
      const detail = (e as CustomEvent<{ count?: number }>).detail;
      setUnreadChatCount(Number(detail?.count || 0));
    };
    window.addEventListener("investorChatUnreadCount", handleUnread);
    return () => window.removeEventListener("investorChatUnreadCount", handleUnread);
  }, []);

  const profileLabel = (state.currentUser?.userId || (state.currentUser?.id === "admin" ? "admin" : "Profile")).toUpperCase();
  const navItems =
    role === "BUSINESS_OWNER"
      ? [
          { id: "businesses" as View, label: "My Business", icon: Gavel },
          { id: "investors" as View, label: "My Investor", icon: Users },
          { id: "admin" as View, label: profileLabel, icon: User },
        ]
      : role === "INVESTOR"
      ? [
          { id: "data-analysis" as View, label: "Analysis", icon: Bookmark },
          { id: "investors" as View, label: "Portfolio", icon: User },
          { id: "investments" as View, label: "Investments", icon: Briefcase },
          { id: "chat" as View, label: "Chat", icon: MessageCircle },
          { id: "admin" as View, label: profileLabel, icon: User },
        ]
      : [
          { id: "data-analysis" as View, label: "Analysis", icon: Bookmark },
          { id: "businesses" as View, label: "Businesses", icon: Gavel },
          { id: "investors" as View, label: "Investors", icon: User },
          { id: "investments" as View, label: "Investments", icon: Briefcase },
          { id: "admin" as View, label: profileLabel, icon: User },
        ];
  return (
    <>
      {""}
      {navItems.map((item) => {
        const Icon = item.icon;
        const isActive = currentView === item.id;
        const showBadge = item.id === "chat" && unreadChatCount > 0;
        const compact = navItems.length >= 6;
        return (
          <button
            key={item.id}
            onClick={() => {
              triggerSelectionHaptic();
              onNavigate(item.id);
            }}
            className={`flex-1 min-w-0 h-full flex flex-col items-center justify-center gap-1 ${isActive ?"text-[#4184F3] dark:text-[#4184F3]" :"text-[#2e2e34] dark:text-[#fafafa] hover:text-[#2e2e34] dark:hover:text-[#fafafa]"}`}
          >
            <div className="relative">
              <Icon
                className={`${compact ? "w-[18px] h-[18px]" : "w-[20px] h-[20px]"} ${isActive ?"text-[#4184F3] dark:text-[#4184F3]" :"text-[#2e2e34] dark:text-[#fafafa]"}`}
                strokeWidth={isActive ? 2 : 1.5}
              />
              {showBadge && (
                <span className="absolute -top-1 -right-1.5 min-w-[14px] h-[14px] px-0.5 rounded-full bg-[#387DFF] dark:bg-[#1D9BF0] text-white text-[9px] font-bold flex items-center justify-center leading-none">
                  {unreadChatCount > 9 ? "9+" : unreadChatCount}
                </span>
              )}
            </div>
            <span
              className={`${compact ? "text-[9px]" : "text-[10px]"} font-medium tracking-wide truncate max-w-full px-0.5 ${isActive ?"text-[#4184F3] dark:text-[#4184F3]" :"text-[#2e2e34] dark:text-[#fafafa]"}`}
            >
              {item.label}
            </span>
          </button>
        );
      })}{""}
    </>
  );
}
