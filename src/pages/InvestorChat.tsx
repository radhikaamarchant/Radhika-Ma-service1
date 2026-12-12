import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  arrayUnion,
} from "firebase/firestore";
import {
  ArrowLeft,
  Camera,
  Check,
  CheckCheck,
  Copy,
  IndianRupee,
  Info,
  LogOut,
  MapPin,
  MessageCircle,
  Plus,
  Search,
  Send,
  Shield,
  ShieldCheck,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { db } from "../utils/firebase";
import { useAppContext } from "../utils/AppContext";
import { ChatMessage, ChatPaymentSlip, ChatRoom, Investor, InvestorPresence } from "../types";
import ImageCropModal from "../components/ImageCropModal";
import InvestorTransferModal from "../components/InvestorTransferModal";
import BioRenderer from "../components/BioRenderer";
import { useMobileBackNavigation } from "../hooks/useMobileBackNavigation";
import { triggerSelectionHaptic } from "../utils/haptics";
import { getUnifiedBankBalance } from "../utils/bankBalance";
import { formatINR } from "../utils/mockData";
import {
  ONLINE_OFFLINE_GRACE_MS,
  PRESENCE_HEARTBEAT_MS,
  PRESENCE_STALE_MS,
  TYPING_TTL_MS,
  buildDmRoomId,
  computeUnreadRoomCount,
  extractInlineSlashIds,
  findInvestorBySlashToken,
  formatChatTime,
  formatLastSeen,
  getActiveTypingMembers,
  hasMemberSeenMessage,
  isInvestorOnline,
  isRoomUnreadForUser,
  matchesInvestorSearch,
  parseSlashIdCommand,
} from "../utils/chatHelpers";

interface InvestorChatProps {
  isActive?: boolean;
}

type ListFilter = "all" | "direct" | "groups";

function InvestorAvatar({
  name,
  photoUrl,
  isGroup = false,
  isOnline = false,
  sizeClass = "w-10 h-10",
  textClass = "text-xs",
  onClick,
  title,
}: {
  name?: string;
  photoUrl?: string;
  isGroup?: boolean;
  isOnline?: boolean;
  sizeClass?: string;
  textClass?: string;
  onClick?: (e: React.MouseEvent) => void;
  title?: string;
}) {
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [photoUrl]);

  const initials = useMemo(() => {
    const clean = (name || (isGroup ? "GP" : "IN")).trim();
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return clean.slice(0, 2).toUpperCase() || "IN";
  }, [name, isGroup]);

  const avatarContent = (
    <>
      <div
        className={`${sizeClass} rounded-full overflow-hidden flex items-center justify-center font-semibold border border-[#ECEFF3] dark:border-[#2F3336] ${
          isGroup
            ? "bg-[#EEF4FF] dark:bg-[#1D2B3A] text-[#387DFF] dark:text-[#1D9BF0]"
            : "bg-[#F4F5F7] dark:bg-[#1D1F23] text-[#111827] dark:text-[#E7E9EA]"
        } ${textClass}`}
      >
        {photoUrl && !imgError ? (
          <img
            src={photoUrl}
            alt={name || "Avatar"}
            referrerPolicy="no-referrer"
            onError={() => setImgError(true)}
            className="w-full h-full object-cover"
          />
        ) : isGroup ? (
          <Users className="w-[46%] h-[46%]" />
        ) : (
          <span>{initials}</span>
        )}
      </div>
      {!isGroup && isOnline && (
        <span
          className="absolute bottom-0 right-0 w-3 h-3 rounded-full bg-emerald-500 ring-2 ring-white dark:ring-[#000000]"
          aria-label="Online"
        />
      )}
    </>
  );

  if (onClick && !isGroup) {
    return (
      <span
        role="button"
        tabIndex={0}
        onClick={(e) => {
          e.stopPropagation();
          onClick(e);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            onClick(e as unknown as React.MouseEvent);
          }
        }}
        title={title || `View ${name || "user"} profile`}
        className="relative shrink-0 rounded-full cursor-pointer transition-transform hover:scale-[1.04] active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#387DFF]"
      >
        {avatarContent}
      </span>
    );
  }

  return <div className="relative shrink-0">{avatarContent}</div>;
}

export default function InvestorChat({ isActive = true }: InvestorChatProps) {
  const { state } = useAppContext();

  const myInvestor = useMemo<Investor | null>(() => {
    if (state.investors && state.investors.length > 0) {
      return state.investors[0];
    }
    const linkedId = state.currentUser?.linkedInvestorId;
    const linkedCode = state.currentUser?.linkedInvestorCode;
    if (linkedId || linkedCode) {
      const found = state.transferRecipients.find(
        (r) =>
          (linkedId && r.id === linkedId) ||
          (linkedCode && String(r.investorId || "") === String(linkedCode)),
      );
      if (found) return found;
    }
    return null;
  }, [state.investors, state.transferRecipients, state.currentUser]);

  const myId = myInvestor?.id || "";
  const myName = myInvestor?.name || state.currentUser?.name || "Investor";
  const myCode = String(myInvestor?.investorId || state.currentUser?.userId || "");
  const myPhotoUrl = myInvestor?.photoUrl || state.currentUser?.photoUrl || "";

  // Map all known investors by ID for fast lookups (DMs + Group member names/avatars)
  const investorById = useMemo(() => {
    const map = new Map<string, Investor>();
    state.transferRecipients.forEach((inv) => {
      if (inv.id) map.set(inv.id, inv);
    });
    state.investors.forEach((inv) => {
      if (inv.id) map.set(inv.id, inv);
    });
    return map;
  }, [state.transferRecipients, state.investors]);

  const peerInvestors = useMemo(() => {
    const seen = new Set<string>();
    const list: Investor[] = [];
    const sourcePool =
      state.transferRecipients.length > 0 ? state.transferRecipients : state.investors;
    for (const inv of sourcePool) {
      if (!inv?.id || inv.id === myId || seen.has(inv.id)) continue;
      seen.add(inv.id);
      list.push(inv);
    }
    return list.sort((a, b) =>
      String(a.name || a.shortName || a.investorId || "").localeCompare(
        String(b.name || b.shortName || b.investorId || ""),
      ),
    );
  }, [state.transferRecipients, state.investors, myId]);

  const [rooms, setRooms] = useState<ChatRoom[]>([]);
  const [roomsLoaded, setRoomsLoaded] = useState(false);
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [rawMessages, setRawMessages] = useState<ChatMessage[]>([]);
  const [messagesLoaded, setMessagesLoaded] = useState(false);

  const [filterTab, setFilterTab] = useState<ListFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [draftText, setDraftText] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [presenceMap, setPresenceMap] = useState<Record<string, InvestorPresence>>({});
  const [activePeerPresence, setActivePeerPresence] = useState<InvestorPresence | null>(null);
  const [confirmClearChat, setConfirmClearChat] = useState(false);
  const [expandedSeenMsgId, setExpandedSeenMsgId] = useState<string | null>(null);

  // /pay Modal & Payment Slip State
  const [showPayModal, setShowPayModal] = useState(false);
  const [payRecipientId, setPayRecipientId] = useState<string | null>(null);
  const [payTargetRoomId, setPayTargetRoomId] = useState<string | null>(null);
  const [copiedSlipUtr, setCopiedSlipUtr] = useState<string | null>(null);

  // User Profile Modal State (triggered on clicking any user image outside or inside chat)
  const [profileModalInvestorId, setProfileModalInvestorId] = useState<string | null>(null);
  const [profileOverrides, setProfileOverrides] = useState<Record<string, Partial<Investor>>>({});
  const fetchedProfileDetailsRef = useRef<Set<string>>(new Set());

  // Floating + Verified Investors Directory Modal
  const [showNewChatDirectory, setShowNewChatDirectory] = useState(false);
  const [directorySearch, setDirectorySearch] = useState("");

  // Create Group Modal State
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [groupNameInput, setGroupNameInput] = useState("");
  const [groupDescInput, setGroupDescInput] = useState("");
  const [groupPhotoInput, setGroupPhotoInput] = useState<string>("");
  const [groupMemberSearch, setGroupMemberSearch] = useState("");
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>([]);
  const [selectedAdminIds, setSelectedAdminIds] = useState<string[]>([]);
  const [isCreatingGroup, setIsCreatingGroup] = useState(false);
  const [groupFormError, setGroupFormError] = useState<string | null>(null);

  // Group Info / Admin Settings Modal State
  const [showGroupInfo, setShowGroupInfo] = useState(false);
  const [isEditingGroupInfo, setIsEditingGroupInfo] = useState(false);
  const [editGroupName, setEditGroupName] = useState("");
  const [editGroupDesc, setEditGroupDesc] = useState("");
  const [editGroupPhoto, setEditGroupPhoto] = useState("");
  const [addMemberSearch, setAddMemberSearch] = useState("");
  const [showAddMembersPanel, setShowAddMembersPanel] = useState(false);
  const [isSavingGroupUpdate, setIsSavingGroupUpdate] = useState(false);
  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState(false);

  // Shared Image Cropper State
  const [cropSourceUrl, setCropSourceUrl] = useState<string | null>(null);
  const [cropTargetMode, setCropTargetMode] = useState<"create" | "edit">("create");
  const createPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const editPhotoInputRef = useRef<HTMLInputElement | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const composerInputRef = useRef<HTMLInputElement | null>(null);
  const purgingRoomRef = useRef<Set<string>>(new Set());
  const lastRoomSeenWriteRef = useRef<{ roomId: string; readMs: number; ts: number }>({
    roomId: "",
    readMs: 0,
    ts: 0,
  });
  const lastTypingWriteRef = useRef<{ roomId: string; untilMs: number; sentAtMs: number }>({
    roomId: "",
    untilMs: 0,
    sentAtMs: 0,
  });
  const typingClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seenErrorCooldownRef = useRef<number>(0);
  const quotaErrorCooldownRef = useRef<number>(0);
  const lastPresenceWriteRef = useRef<{ online: boolean; ts: number }>({ online: false, ts: 0 });
  const lastPresenceFetchMsRef = useRef<number>(0);

  // Refresh investor directory delta whenever Chat or Directory opens so newly joined investors appear immediately
  useEffect(() => {
    if (!isActive || !myId) return;
    window.dispatchEvent(new Event("refreshInvestorDirectory"));
  }, [isActive, myId, showNewChatDirectory, showCreateGroup]);

  // Live clock every 30s ONLY while Chat tab is open for 5-hour DM countdown & presence freshness
  useEffect(() => {
    if (!isActive) return;
    setNowMs(Date.now());
    const id = setInterval(() => {
      setNowMs(Date.now());
    }, 30000);
    return () => clearInterval(id);
  }, [isActive]);

  // Low-write online presence publisher (ONLY active while Chat tab is open, max 1 write / 3 min)
  useEffect(() => {
    if (!myId || !isActive) return;

    const presenceRef = doc(db, "investorPresence", myId);
    const publishPresence = async (online: boolean) => {
      const now = Date.now();
      if (now < quotaErrorCooldownRef.current) return;
      if (online && lastPresenceWriteRef.current.online && now - lastPresenceWriteRef.current.ts < PRESENCE_HEARTBEAT_MS) {
        return;
      }
      if (!online && !lastPresenceWriteRef.current.online) {
        return;
      }
      lastPresenceWriteRef.current = { online, ts: now };
      try {
        await setDoc(
          presenceRef,
          {
            id: myId,
            investorId: myCode,
            isOnline: online,
            lastActiveMs: now,
          },
          { merge: true },
        );
      } catch (err: any) {
        if (err?.code === "resource-exhausted") {
          quotaErrorCooldownRef.current = Date.now() + 120000;
        }
      }
    };

    if (document.visibilityState === "visible") {
      publishPresence(true);
    }

    const heartbeat = setInterval(() => {
      if (document.visibilityState === "visible") {
        publishPresence(true);
      }
    }, PRESENCE_HEARTBEAT_MS);

    const handleVisibilityChange = () => {
      publishPresence(document.visibilityState === "visible");
    };
    const handlePageHide = () => {
      publishPresence(false);
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("beforeunload", handlePageHide);

    return () => {
      clearInterval(heartbeat);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("beforeunload", handlePageHide);
      publishPresence(false);
    };
  }, [myId, myCode, isActive]);

  // Low-read presence fetcher: queries recently active users (includes 30s offline grace window)
  const fetchOnlinePresence = useCallback(
    async (force = false) => {
      if (!myId || Date.now() < quotaErrorCooldownRef.current) return;
      const now = Date.now();
      if (!force && now - lastPresenceFetchMsRef.current < 45000) return;
      lastPresenceFetchMsRef.current = now;

      try {
        const qOnline = query(
          collection(db, "investorPresence"),
          where("lastActiveMs", ">=", now - PRESENCE_STALE_MS),
          limit(200),
        );
        const snap = await getDocs(qOnline);
        const next: Record<string, InvestorPresence> = {};
        snap.forEach((d) => {
          const data = d.data() as InvestorPresence;
          const id = String(data.id || d.id).trim();
          if (id) next[id] = { ...data, id };
        });
        setPresenceMap((prev) => {
          const merged: Record<string, InvestorPresence> = { ...next };
          // Preserve active DM peer's latest presence doc even if last seen is older
          if (activePeerPresence?.id && !merged[activePeerPresence.id]) {
            merged[activePeerPresence.id] = activePeerPresence;
          }
          // Preserve any offline peers just seen in prev if still fresh for Last seen
          for (const [k, v] of Object.entries(prev) as [string, InvestorPresence][]) {
            if (!merged[k] && v) merged[k] = v;
          }
          return merged;
        });
      } catch (err: any) {
        if (err?.code === "resource-exhausted") {
          quotaErrorCooldownRef.current = Date.now() + 120000;
        }
      }
    },
    [myId, activePeerPresence],
  );

  useEffect(() => {
    if (!myId || !isActive) return;
    fetchOnlinePresence(false);
    const id = setInterval(() => {
      if (document.visibilityState === "visible") {
        fetchOnlinePresence(false);
      }
    }, 60000);
    return () => clearInterval(id);
  }, [myId, isActive, fetchOnlinePresence]);

  useEffect(() => {
    if (isActive && (showNewChatDirectory || showCreateGroup)) {
      fetchOnlinePresence(false);
    }
  }, [isActive, showNewChatDirectory, showCreateGroup, fetchOnlinePresence]);

  // Smart timer to immediately flip Online -> Last seen once the 30s offline grace expires
  useEffect(() => {
    if (!isActive) return;
    let earliestFlipMs = Infinity;
    const checkGrace = (p?: InvestorPresence | null) => {
      if (!p || p.isOnline || !p.lastActiveMs) return;
      const expiresAt = p.lastActiveMs + ONLINE_OFFLINE_GRACE_MS;
      if (expiresAt > nowMs && expiresAt < earliestFlipMs) {
        earliestFlipMs = expiresAt;
      }
    };
    checkGrace(activePeerPresence);
    Object.values(presenceMap).forEach(checkGrace);
    if (!Number.isFinite(earliestFlipMs)) return;

    const delay = Math.max(200, earliestFlipMs - nowMs + 150);
    const timer = setTimeout(() => {
      setNowMs(Date.now());
    }, delay);
    return () => clearTimeout(timer);
  }, [isActive, presenceMap, activePeerPresence, nowMs]);

  const isPeerOnline = useCallback(
    (peerId?: string | null) => {
      if (!peerId) return false;
      const p =
        activePeerPresence && activePeerPresence.id === peerId
          ? activePeerPresence
          : presenceMap[peerId];
      return isInvestorOnline(p, nowMs);
    },
    [presenceMap, activePeerPresence, nowMs],
  );

  // Toggle mobile body class so global Mobile Header hides when thread is open
  useEffect(() => {
    const isThreadOpen = Boolean(isActive && activeRoomId);
    document.body.classList.toggle("chat-thread-open", isThreadOpen);
    return () => {
      document.body.classList.remove("chat-thread-open");
    };
  }, [isActive, activeRoomId]);

  useEffect(() => {
    setConfirmClearChat(false);
  }, [activeRoomId]);

  const handleCloseThread = useCallback(() => {
    setShowGroupInfo(false);
    setActiveRoomId(null);
  }, []);

  useMobileBackNavigation(
    Boolean(isActive && activeRoomId && !showGroupInfo && !showCreateGroup && !showNewChatDirectory && !showPayModal && !profileModalInvestorId),
    handleCloseThread,
  );
  useMobileBackNavigation(Boolean(isActive && profileModalInvestorId), () => setProfileModalInvestorId(null));
  useMobileBackNavigation(Boolean(isActive && showCreateGroup && !cropSourceUrl), () => setShowCreateGroup(false));
  useMobileBackNavigation(Boolean(isActive && showGroupInfo && !cropSourceUrl), () => setShowGroupInfo(false));
  useMobileBackNavigation(Boolean(isActive && showNewChatDirectory), () => setShowNewChatDirectory(false));

  // Subscribe to all chat rooms that include current investor (instant real-time unread, messages & typing delivery)
  useEffect(() => {
    if (!myId) {
      setRooms([]);
      setRoomsLoaded(true);
      return;
    }

    const qRooms = query(
      collection(db, "investorChats"),
      where("memberIds", "array-contains", myId),
    );

    const unsubscribe = onSnapshot(
      qRooms,
      (snapshot) => {
        const list: ChatRoom[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data() as ChatRoom;
          list.push({ ...data, id: data.id || docSnap.id });
        });
        list.sort((a, b) => (b.updatedAtMs || b.createdAtMs || 0) - (a.updatedAtMs || a.createdAtMs || 0));
        setRooms(list);
        setRoomsLoaded(true);
      },
      (err) => {
        console.warn("Investor chat rooms listener warning:", err);
        setRoomsLoaded(true);
      },
    );

    return () => unsubscribe();
  }, [myId]);

  const activeRoom = useMemo(
    () => (activeRoomId ? rooms.find((r) => r.id === activeRoomId) || null : null),
    [rooms, activeRoomId],
  );

  // Auto-expire remote typing indicators client-side when their TTL elapses
  useEffect(() => {
    if (!myId || rooms.length === 0) return;
    let earliestUntil = Infinity;
    for (const room of rooms) {
      const typers = getActiveTypingMembers(room, myId, nowMs);
      for (const t of typers) {
        if (t.untilMs > nowMs && t.untilMs < earliestUntil) {
          earliestUntil = t.untilMs;
        }
      }
    }
    if (!Number.isFinite(earliestUntil)) return;
    const delay = Math.max(200, earliestUntil - nowMs + 120);
    const timer = setTimeout(() => {
      setNowMs(Date.now());
    }, delay);
    return () => clearTimeout(timer);
  }, [rooms, myId, nowMs]);

  // If the active group/room was deleted by an admin or member removed, close cleanly
  useEffect(() => {
    if (roomsLoaded && activeRoomId && !activeRoomId.startsWith("dm_") && !activeRoom) {
      setActiveRoomId(null);
      setShowGroupInfo(false);
      setRawMessages([]);
    }
  }, [roomsLoaded, activeRoomId, activeRoom]);

  // Emit live unread room count to MobileBottomNav & TopNav
  useEffect(() => {
    const roomUnread = computeUnreadRoomCount(rooms, myId);
    window.dispatchEvent(
      new CustomEvent("investorChatUnreadCount", { detail: { count: roomUnread } }),
    );
  }, [rooms, myId]);

  // Batch delete specified messages (or all messages in a room) and reset room snippet cleanly
  const deleteMessagesBatch = useCallback(
    async (roomId: string, messagesToDelete: ChatMessage[], resetRoomPreview: boolean) => {
      if (!roomId || (messagesToDelete.length === 0 && !resetRoomPreview)) return;
      if (Date.now() < quotaErrorCooldownRef.current) return;
      const lockKey = `${roomId}:${resetRoomPreview ? "full" : "expired"}`;
      if (purgingRoomRef.current.has(lockKey)) return;
      purgingRoomRef.current.add(lockKey);

      try {
        const chunkSize = 400;
        for (let i = 0; i < messagesToDelete.length; i += chunkSize) {
          const chunk = messagesToDelete.slice(i, i + chunkSize);
          const batch = writeBatch(db);
          chunk.forEach((m) => {
            batch.delete(doc(db, "investorChats", roomId, "messages", m.id));
          });
          if (resetRoomPreview && i + chunkSize >= messagesToDelete.length) {
            batch.update(doc(db, "investorChats", roomId), {
              lastMessageText: "",
              lastMessageSenderId: "",
              lastMessageSenderName: "",
              lastMessageAtMs: 0,
              lastMessageExpiresAtMs: 0,
              lastMessageSeenBy: [],
              updatedAtMs: Date.now(),
            });
          }
          await batch.commit();
        }
        if (messagesToDelete.length === 0 && resetRoomPreview) {
          await updateDoc(doc(db, "investorChats", roomId), {
            lastMessageText: "",
            lastMessageSenderId: "",
            lastMessageSenderName: "",
            lastMessageAtMs: 0,
            lastMessageExpiresAtMs: 0,
            lastMessageSeenBy: [],
            updatedAtMs: Date.now(),
          });
        }
      } catch (err: any) {
        if (err?.code === "resource-exhausted") {
          quotaErrorCooldownRef.current = Date.now() + 120000;
        }
        console.warn("Chat cleanup error:", err);
      } finally {
        purgingRoomRef.current.delete(lockKey);
      }
    },
    [],
  );

  // Subscribe to NEWEST messages in the active thread (desc + limit(100) reversed -> new messages NEVER cut off!)
  useEffect(() => {
    if (!isActive || !activeRoomId) {
      setRawMessages([]);
      setMessagesLoaded(false);
      return;
    }

    setMessagesLoaded(false);

    const qMessages = query(
      collection(db, "investorChats", activeRoomId, "messages"),
      orderBy("createdAtMs", "desc"),
      limit(100),
    );

    const unsubscribe = onSnapshot(
      qMessages,
      (snapshot) => {
        const msgs: ChatMessage[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data() as ChatMessage;
          msgs.push({ ...data, id: data.id || docSnap.id });
        });
        msgs.reverse();
        setRawMessages(msgs);
        setMessagesLoaded(true);
      },
      (err) => {
        console.warn("Messages listener warning:", err);
        setMessagesLoaded(true);
      },
    );

    return () => unsubscribe();
  }, [isActive, activeRoomId]);

  // Messages remain saved permanently until manually deleted by the user
  const activeMessages = rawMessages;

  // Ultra-low-write read receipt: 1 SINGLE room updateDoc instead of N message updates!
  useEffect(() => {
    if (!isActive || !activeRoomId || !myId || !messagesLoaded || !activeRoom) return;

    const markThreadReadOnce = async () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() < seenErrorCooldownRef.current || Date.now() < quotaErrorCooldownRef.current) return;

      const latestIncomingMs = activeMessages.reduce((max, m) => {
        if (m.senderId !== myId && m.createdAtMs > max) return m.createdAtMs;
        return max;
      }, 0);

      const currentRoomReadMs = Number(activeRoom.lastReadAtByMember?.[myId] || 0);
      const needsTimestampBump = latestIncomingMs > currentRoomReadMs;
      const roomNeedsSeen =
        Boolean(activeRoom.lastMessageText) &&
        activeRoom.lastMessageSenderId !== myId &&
        !(Array.isArray(activeRoom.lastMessageSeenBy) && activeRoom.lastMessageSeenBy.includes(myId));

      if (!needsTimestampBump && !roomNeedsSeen) return;

      const targetReadMs = Math.max(latestIncomingMs, activeRoom.lastMessageAtMs || 0, Date.now());
      const lastWritten = lastRoomSeenWriteRef.current;
      if (
        lastWritten.roomId === activeRoomId &&
        lastWritten.readMs >= latestIncomingMs &&
        Date.now() - lastWritten.ts < 3000
      ) {
        return;
      }

      lastRoomSeenWriteRef.current = { roomId: activeRoomId, readMs: targetReadMs, ts: Date.now() };
      try {
        await updateDoc(doc(db, "investorChats", activeRoomId), {
          [`lastReadAtByMember.${myId}`]: targetReadMs,
          ...(roomNeedsSeen ? { lastMessageSeenBy: arrayUnion(myId) } : {}),
        });
      } catch (err: any) {
        seenErrorCooldownRef.current = Date.now() + 60000;
        if (err?.code === "resource-exhausted") {
          quotaErrorCooldownRef.current = Date.now() + 120000;
        }
      }
    };

    markThreadReadOnce();
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        markThreadReadOnce();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [isActive, activeRoomId, activeRoom, myId, messagesLoaded, activeMessages]);

  // Auto-scroll to bottom when messages arrive
  useEffect(() => {
    if (isActive && activeRoomId && messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [isActive, activeRoomId, activeMessages.length]);

  const showTempNotice = useCallback((msg: string) => {
    setStatusNotice(msg);
    setTimeout(() => {
      setStatusNotice((prev) => (prev === msg ? null : prev));
    }, 3200);
  }, []);

  // Resolve display info for any room
  const getRoomDisplay = useCallback(
    (room: ChatRoom) => {
      if (room.type === "group") {
        return {
          title: room.name || "Investor Group",
          subtitle: room.description || `${room.memberIds.length} members`,
          photoUrl: room.photoUrl || "",
          code: `${room.memberIds.length} members`,
          isGroup: true,
          peerId: "",
          isOnline: false,
        };
      }
      const peerId = room.memberIds.find((id) => id !== myId) || "";
      const peer = investorById.get(peerId);
      return {
        title: peer?.name || "Investor",
        subtitle: peer?.investorId ? `ID: ${peer.investorId}` : "Verified Investor",
        photoUrl: peer?.photoUrl || "",
        code: peer?.investorId || "",
        isGroup: false,
        peerId,
        isOnline: isPeerOnline(peerId),
      };
    },
    [myId, investorById, isPeerOnline],
  );

  // Throttled typing publisher / clearer (max ~1 write per 4.5s, never per keystroke)
  const clearTypingStatus = useCallback(
    async (roomId: string | null) => {
      if (typingClearTimerRef.current) {
        clearTimeout(typingClearTimerRef.current);
        typingClearTimerRef.current = null;
      }
      if (!roomId || !myId) return;
      const prev = lastTypingWriteRef.current;
      if (prev.roomId !== roomId || prev.untilMs <= Date.now()) {
        return;
      }
      lastTypingWriteRef.current = { roomId: "", untilMs: 0, sentAtMs: 0 };
      if (Date.now() < quotaErrorCooldownRef.current) return;
      try {
        await updateDoc(doc(db, "investorChats", roomId), {
          [`typingByMember.${myId}`]: deleteField(),
        });
      } catch (err: any) {
        if (err?.code === "resource-exhausted") {
          quotaErrorCooldownRef.current = Date.now() + 120000;
        }
      }
    },
    [myId],
  );

  const handleDraftChange = useCallback(
    (nextVal: string) => {
      setDraftText(nextVal);
      if (!activeRoomId || !myId || !activeRoom) return;

      if (!nextVal.trim()) {
        clearTypingStatus(activeRoomId);
        return;
      }

      if (typingClearTimerRef.current) {
        clearTimeout(typingClearTimerRef.current);
      }
      typingClearTimerRef.current = setTimeout(() => {
        clearTypingStatus(activeRoomId);
      }, 3500);

      const now = Date.now();
      if (now < quotaErrorCooldownRef.current) return;
      const prev = lastTypingWriteRef.current;
      const shouldWrite =
        prev.roomId !== activeRoomId ||
        prev.untilMs <= now ||
        now - prev.sentAtMs >= 4500;
      if (!shouldWrite) return;

      const untilMs = now + TYPING_TTL_MS;
      lastTypingWriteRef.current = { roomId: activeRoomId, untilMs, sentAtMs: now };
      updateDoc(doc(db, "investorChats", activeRoomId), {
        [`typingByMember.${myId}`]: {
          name: myName,
          untilMs,
        },
      }).catch((err: any) => {
        if (err?.code === "resource-exhausted") {
          quotaErrorCooldownRef.current = Date.now() + 120000;
        }
      });
    },
    [activeRoomId, activeRoom, myId, myName, clearTypingStatus],
  );

  // Clear typing status on thread switch or chat tab hide
  useEffect(() => {
    const prevRoomId = activeRoomId;
    return () => {
      if (prevRoomId) {
        clearTypingStatus(prevRoomId);
      }
    };
  }, [activeRoomId, clearTypingStatus]);

  useEffect(() => {
    if (!isActive && activeRoomId) {
      clearTypingStatus(activeRoomId);
    }
  }, [isActive, activeRoomId, clearTypingStatus]);

  // Open User Profile Popup when clicking any user's avatar outside or inside chat
  const handleOpenUserProfile = useCallback(
    async (
      targetUserId?: string | null,
      fallbackMeta?: { name?: string; investorId?: string; photoUrl?: string },
    ) => {
      const cleanId = String(targetUserId || "").trim();
      if (!cleanId) return;
      triggerSelectionHaptic();

      const existing = investorById.get(cleanId);
      if (fallbackMeta) {
        setProfileOverrides((prev) => ({
          ...prev,
          [cleanId]: {
            ...prev[cleanId],
            id: cleanId,
            name: existing?.name || fallbackMeta.name || prev[cleanId]?.name || "Investor",
            investorId:
              existing?.investorId || fallbackMeta.investorId || prev[cleanId]?.investorId || "",
            photoUrl: existing?.photoUrl || fallbackMeta.photoUrl || prev[cleanId]?.photoUrl || "",
          },
        }));
      }
      setProfileModalInvestorId(cleanId);

      // On-demand single-doc fetch ONLY if cached investor lacks bio & address and hasn't been fetched this session
      const hasBioOrAddress = Boolean(
        existing?.bio !== undefined ||
          existing?.address !== undefined ||
          profileOverrides[cleanId]?.bio !== undefined ||
          profileOverrides[cleanId]?.address !== undefined,
      );
      if (!hasBioOrAddress && !fetchedProfileDetailsRef.current.has(cleanId) && Date.now() >= quotaErrorCooldownRef.current) {
        fetchedProfileDetailsRef.current.add(cleanId);
        try {
          const snap = await getDoc(doc(db, "investors", cleanId));
          if (snap.exists()) {
            const data = snap.data() as Investor;
            setProfileOverrides((prev) => ({
              ...prev,
              [cleanId]: {
                ...prev[cleanId],
                id: cleanId,
                name: data.name || prev[cleanId]?.name,
                shortName: data.shortName,
                investorId: data.investorId || prev[cleanId]?.investorId,
                photoUrl: data.photoUrl || prev[cleanId]?.photoUrl,
                bio: data.bio || "",
                address: data.address,
              },
            }));
          }
        } catch (err: any) {
          if (err?.code === "resource-exhausted") {
            quotaErrorCooldownRef.current = Date.now() + 120000;
          }
        }
      }
    },
    [investorById, profileOverrides],
  );

  // Open DM locally without wasting a Firestore write until the first message is sent
  const handleOpenDmWithInvestor = (peer: Investor) => {
    if (!myId || !peer.id || peer.id === myId) return;
    triggerSelectionHaptic();
    const roomId = buildDmRoomId(myId, peer.id);
    setActiveRoomId(roomId);
    setShowGroupInfo(false);
    setTimeout(() => composerInputRef.current?.focus(), 60);
  };

  // Send message atomically using batch.set(..., { merge: true }) so first DM & replies deliver instantaneously
  const deliverChatMessage = useCallback(
    async ({
      roomId,
      text,
      paymentSlip,
      roomExistsHint,
    }: {
      roomId: string;
      text: string;
      paymentSlip?: ChatPaymentSlip;
      roomExistsHint?: boolean;
    }) => {
      if (!roomId || !myId) return;
      const now = Date.now();
      const targetRoomObj = rooms.find((r) => r.id === roomId) || null;
      const isGroup = targetRoomObj
        ? targetRoomObj.type === "group"
        : !roomId.startsWith("dm_");
      const msgId = `msg_${now}_${Math.random().toString(36).slice(2, 8)}`;

      const dmMemberIds =
        !isGroup && roomId.startsWith("dm_")
          ? Array.from(new Set(roomId.slice(3).split("__").filter(Boolean))).sort()
          : targetRoomObj?.memberIds || [myId];

      const messagePayload: ChatMessage = {
        id: msgId,
        roomId,
        senderId: myId,
        senderCode: myCode,
        senderName: myName,
        senderPhotoUrl: myPhotoUrl,
        text,
        ...(paymentSlip ? { paymentSlip } : {}),
        createdAtMs: now,
        expiresAtMs: 0,
        seenBy: [myId],
      };

      const roomUpdatePayload: Record<string, any> = {
        lastMessageText: text,
        lastMessageSenderId: myId,
        lastMessageSenderName: myName,
        lastMessageAtMs: now,
        lastMessageExpiresAtMs: 0,
        lastMessageSeenBy: [myId],
        [`lastReadAtByMember.${myId}`]: now,
        updatedAtMs: now,
      };

      const hasRoom = Boolean(targetRoomObj || roomExistsHint);
      if (hasRoom) {
        roomUpdatePayload[`typingByMember.${myId}`] = deleteField();
      } else {
        roomUpdatePayload.id = roomId;
        roomUpdatePayload.type = isGroup ? "group" : "dm";
        roomUpdatePayload.memberIds = dmMemberIds;
        roomUpdatePayload.createdBy = myId;
        roomUpdatePayload.createdAtMs = now;
      }

      if (typingClearTimerRef.current) {
        clearTimeout(typingClearTimerRef.current);
        typingClearTimerRef.current = null;
      }
      lastTypingWriteRef.current = { roomId: "", untilMs: 0, sentAtMs: 0 };

      const batch = writeBatch(db);
      batch.set(doc(db, "investorChats", roomId, "messages", msgId), messagePayload);
      batch.set(doc(db, "investorChats", roomId), roomUpdatePayload, { merge: true });
      await batch.commit();
    },
    [myId, myCode, myName, myPhotoUrl, rooms],
  );

  // Open Radhika UPI Transfer modal with pre-selected recipient
  const openPayFromChat = useCallback(
    (recipientId?: string | null) => {
      if (!myInvestor || !activeRoomId) {
        showTempNotice("Investor account required to initiate payment.");
        return;
      }
      triggerSelectionHaptic();
      setDraftText("");
      clearTypingStatus(activeRoomId);
      setPayRecipientId(recipientId || null);
      setPayTargetRoomId(activeRoomId);
      setShowPayModal(true);
    },
    [myInvestor, activeRoomId, clearTypingStatus, showTempNotice],
  );

  const handleSendMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const cleanText = draftText.trim();
    if (!cleanText || !activeRoomId || !myId || isSending) return;

    // /pay command inside chat immediately launches transfer modal with chat peer auto-selected
    if (/^\/p(?:ay)?$/i.test(cleanText)) {
      const targetPeer =
        activeRoom?.type !== "group"
          ? activeRoom?.memberIds.find((id) => id !== myId) ||
            (activeRoomId.startsWith("dm_")
              ? activeRoomId.slice(3).split("__").find((id) => id !== myId) || null
              : null)
          : null;
      openPayFromChat(targetPeer);
      return;
    }

    setIsSending(true);
    setDraftText("");
    try {
      await deliverChatMessage({
        roomId: activeRoomId,
        text: cleanText,
        roomExistsHint: Boolean(activeRoom),
      });
      triggerSelectionHaptic();
    } catch (err: any) {
      console.error("Failed to send message:", err);
      if (err?.code === "resource-exhausted") {
        quotaErrorCooldownRef.current = Date.now() + 120000;
      }
      setDraftText(cleanText);
      showTempNotice("Could not send message. Please try again.");
    } finally {
      setIsSending(false);
    }
  };

  // Manually delete a single message (and keep room snippet synced with previous message if needed)
  const handleDeleteSingleMessage = async (msg: ChatMessage) => {
    if (!activeRoomId || !myId) return;
    const isAdmin =
      activeRoom?.type === "group" &&
      ((activeRoom.adminIds || []).includes(myId) || activeRoom.createdBy === myId);
    if (msg.senderId !== myId && !isAdmin) return;

    triggerSelectionHaptic();
    try {
      await deleteDoc(doc(db, "investorChats", activeRoomId, "messages", msg.id));
      const remaining = activeMessages.filter((m) => m.id !== msg.id);
      const isDeletingLast = activeMessages[activeMessages.length - 1]?.id === msg.id;
      if (isDeletingLast) {
        const nextLatest = remaining[remaining.length - 1];
        await updateDoc(doc(db, "investorChats", activeRoomId), nextLatest
          ? {
              lastMessageText: nextLatest.text,
              lastMessageSenderId: nextLatest.senderId,
              lastMessageSenderName: nextLatest.senderName,
              lastMessageAtMs: nextLatest.createdAtMs,
              lastMessageExpiresAtMs: 0,
              lastMessageSeenBy: nextLatest.seenBy || [nextLatest.senderId],
              updatedAtMs: Date.now(),
            }
          : {
              lastMessageText: "",
              lastMessageSenderId: "",
              lastMessageSenderName: "",
              lastMessageAtMs: 0,
              lastMessageExpiresAtMs: 0,
              lastMessageSeenBy: [],
              updatedAtMs: Date.now(),
            });
      }
      showTempNotice("Message deleted.");
    } catch (err) {
      console.warn("Delete message error:", err);
      showTempNotice("Could not delete message.");
    }
  };

  // Manually clear all chat history in active thread (available for both DMs and Groups)
  const handleManualClearHistory = async () => {
    if (!activeRoomId) return;
    triggerSelectionHaptic();
    setConfirmClearChat(false);
    try {
      const snap = await getDocs(
        query(collection(db, "investorChats", activeRoomId, "messages"), limit(500)),
      );
      const allMsgs: ChatMessage[] = [];
      snap.forEach((d) => {
        const data = d.data() as ChatMessage;
        allMsgs.push({ ...data, id: data.id || d.id });
      });
      await deleteMessagesBatch(activeRoomId, allMsgs, true);
      showTempNotice("Chat history cleared.");
    } catch (err) {
      console.warn("Clear chat history error:", err);
      showTempNotice("Failed to clear chat.");
    }
  };

  // Image file picker for Group creation or Group edit -> opens ImageCropModal
  const handlePhotoFileChange = (
    e: React.ChangeEvent<HTMLInputElement>,
    mode: "create" | "edit",
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setCropTargetMode(mode);
        setCropSourceUrl(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const openCreateGroupModal = () => {
    triggerSelectionHaptic();
    setGroupNameInput("");
    setGroupDescInput("");
    setGroupPhotoInput("");
    setGroupMemberSearch("");
    setSelectedMemberIds([]);
    setSelectedAdminIds(myId ? [myId] : []);
    setGroupFormError(null);
    setShowCreateGroup(true);
  };

  const toggleCreateMember = (id: string) => {
    setSelectedMemberIds((prev) => {
      const exists = prev.includes(id);
      if (exists) {
        setSelectedAdminIds((admins) => admins.filter((a) => a !== id));
        return prev.filter((item) => item !== id);
      }
      return [...prev, id];
    });
  };

  const toggleCreateAdmin = (id: string) => {
    if (id === myId) return;
    setSelectedAdminIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!myId) return;
    const cleanName = groupNameInput.trim();
    if (!cleanName) {
      setGroupFormError("Please enter a group name.");
      return;
    }
    if (selectedMemberIds.length === 0) {
      setGroupFormError("Please select at least 1 investor to add.");
      return;
    }

    setIsCreatingGroup(true);
    setGroupFormError(null);
    const now = Date.now();
    const roomId = `grp_${now}_${Math.random().toString(36).slice(2, 7)}`;
    const finalMembers = Array.from(new Set([myId, ...selectedMemberIds]));
    const finalAdmins = Array.from(
      new Set([myId, ...selectedAdminIds.filter((id) => finalMembers.includes(id))]),
    );

    const newGroup: ChatRoom = {
      id: roomId,
      type: "group",
      memberIds: finalMembers,
      adminIds: finalAdmins,
      createdBy: myId,
      name: cleanName,
      description: groupDescInput.trim(),
      photoUrl: groupPhotoInput,
      lastMessageText: "",
      lastMessageSenderId: "",
      lastMessageSenderName: "",
      lastMessageAtMs: 0,
      lastMessageExpiresAtMs: 0,
      lastMessageSeenBy: [],
      lastReadAtByMember: { [myId]: now },
      createdAtMs: now,
      updatedAtMs: now,
    };

    try {
      await setDoc(doc(db, "investorChats", roomId), newGroup);
      triggerSelectionHaptic();
      setShowCreateGroup(false);
      setActiveRoomId(roomId);
      setShowGroupInfo(false);
    } catch (err) {
      console.error("Failed to create group:", err);
      setGroupFormError("Unable to create group. Please try again.");
    } finally {
      setIsCreatingGroup(false);
    }
  };

  // Group Admin Management Actions
  const openGroupInfoModal = () => {
    if (!activeRoom || activeRoom.type !== "group") return;
    triggerSelectionHaptic();
    setEditGroupName(activeRoom.name || "");
    setEditGroupDesc(activeRoom.description || "");
    setEditGroupPhoto(activeRoom.photoUrl || "");
    setIsEditingGroupInfo(false);
    setShowAddMembersPanel(false);
    setAddMemberSearch("");
    setConfirmDeleteGroup(false);
    setShowGroupInfo(true);
  };

  const isGroupAdmin = useMemo(() => {
    if (!activeRoom || activeRoom.type !== "group" || !myId) return false;
    const admins = activeRoom.adminIds || [];
    return admins.includes(myId) || activeRoom.createdBy === myId;
  }, [activeRoom, myId]);

  const handleSaveGroupEdits = async () => {
    if (!activeRoom || activeRoom.type !== "group" || !isGroupAdmin) return;
    const cleanName = editGroupName.trim();
    if (!cleanName) return;

    setIsSavingGroupUpdate(true);
    try {
      await updateDoc(doc(db, "investorChats", activeRoom.id), {
        name: cleanName,
        description: editGroupDesc.trim(),
        photoUrl: editGroupPhoto,
        updatedAtMs: Date.now(),
      });
      triggerSelectionHaptic();
      setIsEditingGroupInfo(false);
      showTempNotice("Group details updated.");
    } catch (err) {
      console.error("Update group error:", err);
      showTempNotice("Failed to update group.");
    } finally {
      setIsSavingGroupUpdate(false);
    }
  };

  const handleAddMemberToGroup = async (investorId: string) => {
    if (!activeRoom || activeRoom.type !== "group" || !isGroupAdmin) return;
    if (activeRoom.memberIds.includes(investorId)) return;
    try {
      await updateDoc(doc(db, "investorChats", activeRoom.id), {
        memberIds: arrayUnion(investorId),
        updatedAtMs: Date.now(),
      });
      triggerSelectionHaptic();
    } catch (err) {
      console.warn("Add member failed:", err);
    }
  };

  const handleAddAllMembersToGroup = async (investorIds: string[]) => {
    if (!activeRoom || activeRoom.type !== "group" || !isGroupAdmin || investorIds.length === 0) {
      return;
    }
    const existingSet = new Set(activeRoom.memberIds);
    const toAdd = investorIds.filter((id) => id && !existingSet.has(id));
    if (toAdd.length === 0) return;
    try {
      await updateDoc(doc(db, "investorChats", activeRoom.id), {
        memberIds: arrayUnion(...toAdd),
        updatedAtMs: Date.now(),
      });
      triggerSelectionHaptic();
      showTempNotice(`Added ${toAdd.length} investors to group.`);
    } catch (err) {
      console.warn("Add all members failed:", err);
      showTempNotice("Failed to add all investors.");
    }
  };

  const handleToggleGroupAdminRole = async (memberId: string) => {
    if (!activeRoom || activeRoom.type !== "group" || !isGroupAdmin) return;
    const currentAdmins =
      activeRoom.adminIds && activeRoom.adminIds.length > 0
        ? activeRoom.adminIds
        : [activeRoom.createdBy];
    const isMemberCurrentlyAdmin = currentAdmins.includes(memberId);

    if (isMemberCurrentlyAdmin && currentAdmins.length <= 1) {
      showTempNotice("At least 1 group admin is required.");
      return;
    }

    const nextAdmins = isMemberCurrentlyAdmin
      ? currentAdmins.filter((id) => id !== memberId)
      : [...currentAdmins, memberId];

    try {
      await updateDoc(doc(db, "investorChats", activeRoom.id), {
        adminIds: nextAdmins,
        updatedAtMs: Date.now(),
      });
      triggerSelectionHaptic();
    } catch (err) {
      console.warn("Role update failed:", err);
    }
  };

  const handleRemoveGroupMember = async (memberId: string) => {
    if (!activeRoom || activeRoom.type !== "group" || !isGroupAdmin || memberId === myId) return;
    const nextMembers = activeRoom.memberIds.filter((id) => id !== memberId);
    const currentAdmins = activeRoom.adminIds || [activeRoom.createdBy];
    let nextAdmins = currentAdmins.filter((id) => id !== memberId);
    if (nextAdmins.length === 0 && nextMembers.length > 0) {
      nextAdmins = [nextMembers[0]];
    }
    try {
      await updateDoc(doc(db, "investorChats", activeRoom.id), {
        memberIds: nextMembers,
        adminIds: nextAdmins,
        updatedAtMs: Date.now(),
      });
      triggerSelectionHaptic();
    } catch (err) {
      console.warn("Remove member failed:", err);
    }
  };

  const handleLeaveGroup = async () => {
    if (!activeRoom || activeRoom.type !== "group" || !myId) return;
    const nextMembers = activeRoom.memberIds.filter((id) => id !== myId);
    try {
      if (nextMembers.length === 0) {
        const snap = await getDocs(
          query(collection(db, "investorChats", activeRoom.id, "messages"), limit(250)),
        );
        const batch = writeBatch(db);
        snap.forEach((d) => batch.delete(d.ref));
        batch.delete(doc(db, "investorChats", activeRoom.id));
        await batch.commit();
      } else {
        const currentAdmins = activeRoom.adminIds || [activeRoom.createdBy];
        let nextAdmins = currentAdmins.filter((id) => id !== myId);
        if (nextAdmins.length === 0) {
          nextAdmins = [nextMembers[0]];
        }
        await updateDoc(doc(db, "investorChats", activeRoom.id), {
          memberIds: nextMembers,
          adminIds: nextAdmins,
          updatedAtMs: Date.now(),
        });
      }
      setShowGroupInfo(false);
      setActiveRoomId(null);
      triggerSelectionHaptic();
    } catch (err) {
      console.warn("Leave group failed:", err);
    }
  };

  const handleDeleteGroup = async () => {
    if (!activeRoom || activeRoom.type !== "group" || !isGroupAdmin) return;
    try {
      const snap = await getDocs(
        query(collection(db, "investorChats", activeRoom.id, "messages"), limit(250)),
      );
      const batch = writeBatch(db);
      snap.forEach((d) => batch.delete(d.ref));
      batch.delete(doc(db, "investorChats", activeRoom.id));
      await batch.commit();
      setShowGroupInfo(false);
      setActiveRoomId(null);
      triggerSelectionHaptic();
      showTempNotice("Group deleted.");
    } catch (err) {
      console.error("Delete group failed:", err);
      showTempNotice("Failed to delete group.");
    }
  };

  // Filter rooms & directory investors
  const normalizedSearch = searchQuery.trim().toLowerCase();

  const filteredRooms = useMemo(() => {
    return rooms.filter((room) => {
      if (filterTab === "direct" && room.type !== "dm") return false;
      if (filterTab === "groups" && room.type !== "group") return false;
      if (!normalizedSearch) return true;
      const disp = getRoomDisplay(room);
      if (
        String(disp.title || "").toLowerCase().includes(normalizedSearch) ||
        String(disp.code || "").toLowerCase().includes(normalizedSearch) ||
        String(room.description || "").toLowerCase().includes(normalizedSearch) ||
        String(room.lastMessageText || "").toLowerCase().includes(normalizedSearch)
      ) {
        return true;
      }
      return room.memberIds.some((memberId) => {
        if (memberId === myId) return false;
        const memberInv = investorById.get(memberId);
        return memberInv ? matchesInvestorSearch(memberInv, searchQuery) : false;
      });
    });
  }, [rooms, filterTab, normalizedSearch, searchQuery, getRoomDisplay, myId, investorById]);

  const modalDirectorySearchSlashToken = useMemo(
    () => parseSlashIdCommand(directorySearch),
    [directorySearch],
  );
  const modalDirectorySlashInvestor = useMemo(
    () =>
      modalDirectorySearchSlashToken
        ? findInvestorBySlashToken(modalDirectorySearchSlashToken, peerInvestors)
        : null,
    [modalDirectorySearchSlashToken, peerInvestors],
  );

  const modalDirectoryPeers = useMemo(() => {
    return peerInvestors.filter((inv) => matchesInvestorSearch(inv, directorySearch));
  }, [peerInvestors, directorySearch]);

  const activeRoomDisplay = useMemo(
    () => (activeRoom ? getRoomDisplay(activeRoom) : null),
    [activeRoom, getRoomDisplay],
  );

  // Derive header display when opening a brand new DM before Firestore snapshot catches up
  const fallbackDmPeer = useMemo(() => {
    if (activeRoom || !activeRoomId || !activeRoomId.startsWith("dm_") || !myId) return null;
    const raw = activeRoomId.slice(3).split("__");
    const peerId = raw.find((id) => id !== myId) || "";
    return investorById.get(peerId) || null;
  }, [activeRoom, activeRoomId, myId, investorById]);

  const headerInfo =
    activeRoomDisplay ||
    (fallbackDmPeer
      ? {
          title: fallbackDmPeer.name,
          subtitle: `ID: ${fallbackDmPeer.investorId}`,
          photoUrl: fallbackDmPeer.photoUrl || "",
          code: fallbackDmPeer.investorId,
          isGroup: false,
          peerId: fallbackDmPeer.id,
          isOnline: isPeerOnline(fallbackDmPeer.id),
        }
      : null);

  // Subscribe to SINGLE presence doc ONLY for currently open DM peer (live 30s flip + Last seen)
  const activeDmPeerId = headerInfo && !headerInfo.isGroup ? headerInfo.peerId : "";
  useEffect(() => {
    if (!isActive || !activeDmPeerId || !myId) {
      setActivePeerPresence(null);
      return;
    }
    const unsub = onSnapshot(
      doc(db, "investorPresence", activeDmPeerId),
      (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data() as InvestorPresence;
          const normalized: InvestorPresence = { ...data, id: data.id || docSnap.id };
          setActivePeerPresence(normalized);
          setPresenceMap((prev) => ({ ...prev, [activeDmPeerId]: normalized }));
        } else {
          setActivePeerPresence(null);
        }
      },
      () => {
        setActivePeerPresence(null);
      },
    );
    return () => unsub();
  }, [isActive, activeDmPeerId, myId]);

  const activeDmPeerLastSeenText = useMemo(() => {
    if (!activeDmPeerId || headerInfo?.isOnline) return "";
    const p =
      activePeerPresence && activePeerPresence.id === activeDmPeerId
        ? activePeerPresence
        : presenceMap[activeDmPeerId];
    return p?.lastActiveMs ? formatLastSeen(p.lastActiveMs, nowMs) : "";
  }, [activeDmPeerId, headerInfo?.isOnline, activePeerPresence, presenceMap, nowMs]);

  const activeTypingMembers = useMemo(
    () => getActiveTypingMembers(activeRoom, myId, nowMs),
    [activeRoom, myId, nowMs],
  );

  const mySenderBalance = useMemo(() => {
    if (!myInvestor) return 0;
    return getUnifiedBankBalance(
      myInvestor.name,
      state.businesses,
      state.investors,
      state.investments,
      state.settings,
    );
  }, [myInvestor, state.businesses, state.investors, state.investments, state.settings]);

  // /id and /pay quick-command detection
  const searchSlashToken = useMemo(() => parseSlashIdCommand(searchQuery), [searchQuery]);
  const searchSlashInvestor = useMemo(
    () => (searchSlashToken ? findInvestorBySlashToken(searchSlashToken, peerInvestors) : null),
    [searchSlashToken, peerInvestors],
  );

  const isPaySlashCommand = useMemo(
    () => /^\/p(?:ay)?(?:\b|\s|$)/i.test(draftText.trim()),
    [draftText],
  );

  const payCommandMatches = useMemo(() => {
    if (!isPaySlashCommand) return [];
    const queryStr = draftText.trim().replace(/^\/p(?:ay)?[\s:=]*/i, "").trim();
    if (!queryStr) {
      if (headerInfo?.isGroup && activeRoom?.memberIds) {
        const groupPeers = activeRoom.memberIds
          .filter((id) => id !== myId)
          .map((id) => investorById.get(id))
          .filter((inv): inv is Investor => Boolean(inv));
        return (groupPeers.length > 0 ? groupPeers : peerInvestors).slice(0, 6);
      }
      return peerInvestors.slice(0, 6);
    }
    return peerInvestors.filter((inv) => matchesInvestorSearch(inv, queryStr)).slice(0, 6);
  }, [isPaySlashCommand, draftText, headerInfo?.isGroup, activeRoom?.memberIds, myId, investorById, peerInvestors]);

  const composerSlashToken = useMemo(() => parseSlashIdCommand(draftText), [draftText]);
  const composerSlashMatches = useMemo(() => {
    const trimmed = draftText.trim();
    if (!trimmed.startsWith("/") || isPaySlashCommand) return [];
    if (composerSlashToken) {
      const exact = findInvestorBySlashToken(composerSlashToken, peerInvestors);
      if (exact) return [exact];
      return peerInvestors.filter((inv) => matchesInvestorSearch(inv, composerSlashToken)).slice(0, 5);
    }
    const partial = trimmed.replace(/^\/(?:id[\s:=]*)?/i, "").trim();
    if (!partial) return peerInvestors.slice(0, 5);
    return peerInvestors.filter((inv) => matchesInvestorSearch(inv, partial)).slice(0, 5);
  }, [draftText, isPaySlashCommand, composerSlashToken, peerInvestors]);

  // Filtered peer list for Create Group Modal + Select All helpers
  const filteredCreatePeers = useMemo(
    () => peerInvestors.filter((inv) => matchesInvestorSearch(inv, groupMemberSearch)),
    [peerInvestors, groupMemberSearch],
  );
  const areAllFilteredCreateSelected = useMemo(
    () =>
      filteredCreatePeers.length > 0 &&
      filteredCreatePeers.every((inv) => selectedMemberIds.includes(inv.id)),
    [filteredCreatePeers, selectedMemberIds],
  );
  const handleToggleSelectAllCreate = () => {
    if (filteredCreatePeers.length === 0) return;
    triggerSelectionHaptic();
    const visibleIds = filteredCreatePeers.map((i) => i.id);
    if (areAllFilteredCreateSelected) {
      const visibleSet = new Set(visibleIds);
      setSelectedMemberIds((prev) => prev.filter((id) => !visibleSet.has(id)));
      setSelectedAdminIds((prev) => prev.filter((id) => id === myId || !visibleSet.has(id)));
    } else {
      setSelectedMemberIds((prev) => Array.from(new Set([...prev, ...visibleIds])));
    }
  };

  if (!myId) {
    return (
      <div className="flex items-center justify-center h-[60vh] px-6 text-center text-kite-text-light">
        <div>
          <MessageCircle className="w-10 h-10 mx-auto mb-3 opacity-40" />
          <p className="text-sm font-medium">Sign in with your Investor account to use Investor Chat.</p>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`w-full flex flex-col bg-white dark:bg-[#000000] text-[#111827] dark:text-[#E7E9EA] ${
        activeRoomId
          ? "h-[calc(100dvh-56px-env(safe-area-inset-bottom))] md:h-[calc(100vh-55px)]"
          : "h-[calc(100dvh-114px-env(safe-area-inset-top)-env(safe-area-inset-bottom))] md:h-[calc(100vh-55px)]"
      }`}
    >
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* LEFT PANE: Chat List + Bottom-Right + Directory FAB */}
        <section
          className={`${
            activeRoomId ? "hidden md:flex" : "flex"
          } relative w-full md:w-[340px] lg:w-[370px] shrink-0 flex-col border-r border-[#ECEFF3] dark:border-[#2F3336] bg-white dark:bg-[#000000] min-h-0`}
        >
          {/* List Header */}
          <div className="px-4 pt-3 pb-2.5 border-b border-[#ECEFF3] dark:border-[#2F3336] shrink-0">
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <div>
                <h1 className="text-[16px] font-semibold tracking-tight text-[#111827] dark:text-white">
                  Investor Chat
                </h1>
                <p className="text-[11px] text-[#6B7280] dark:text-[#71767B] mt-0.5">
                  Direct &amp; Group Chats · Saved until deleted
                </p>
              </div>
              <button
                type="button"
                onClick={openCreateGroupModal}
                className="min-h-[38px] px-3 py-1.5 rounded-md bg-[#387DFF] hover:bg-[#2F6CE5] dark:bg-[#1D9BF0] dark:hover:bg-[#1A8CD8] text-white text-[12px] font-medium flex items-center gap-1.5 transition-colors shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>New Group</span>
              </button>
            </div>

            {/* Search Conversations (Also supports /id 123456 quick DM jump) */}
            <div className="relative flex items-center bg-[#F4F5F7] dark:bg-[#16181C] border border-[#E5E7EB] dark:border-[#2F3336] rounded-md px-3 min-h-[40px]">
              <Search className="w-4 h-4 text-[#6B7280] dark:text-[#71767B] shrink-0 mr-2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && searchSlashInvestor) {
                    e.preventDefault();
                    handleOpenDmWithInvestor(searchSlashInvestor);
                    setSearchQuery("");
                  }
                }}
                placeholder="Search chats or /id 123456..."
                className="w-full bg-transparent text-[13px] text-[#111827] dark:text-[#E7E9EA] placeholder-[#9CA3AF] dark:placeholder-[#71767B] outline-none border-none p-0"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="text-[#6B7280] dark:text-[#71767B] p-1"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {searchSlashInvestor && (
              <button
                type="button"
                onClick={() => {
                  handleOpenDmWithInvestor(searchSlashInvestor);
                  setSearchQuery("");
                }}
                className="w-full mt-2 px-3 py-2 rounded-md bg-[#EEF4FF] dark:bg-[#16202A] border border-[#BFDBFE] dark:border-[#253341] flex items-center justify-between gap-2 text-left"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <InvestorAvatar
                    name={searchSlashInvestor.name}
                    photoUrl={searchSlashInvestor.photoUrl}
                    isOnline={isPeerOnline(searchSlashInvestor.id)}
                    sizeClass="w-8 h-8"
                    onClick={() => handleOpenUserProfile(searchSlashInvestor.id, searchSlashInvestor)}
                  />
                  <div className="min-w-0">
                    <p className="text-[12px] font-semibold truncate text-[#1E3A8A] dark:text-white">
                      {searchSlashInvestor.name}
                    </p>
                    <p className="text-[11px] text-[#3B82F6] dark:text-[#1D9BF0]">
                      Direct DM · ID: {searchSlashInvestor.investorId}
                    </p>
                  </div>
                </div>
                <span className="text-[11px] font-semibold text-[#387DFF] dark:text-[#1D9BF0] shrink-0">
                  Message →
                </span>
              </button>
            )}

            {/* Segmented Filter Tabs */}
            <div className="grid grid-cols-3 gap-1 mt-2.5 p-0.5 rounded-md bg-[#F4F5F7] dark:bg-[#16181C] border border-[#E5E7EB] dark:border-[#2F3336]">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "direct", label: "Direct" },
                  { id: "groups", label: "Groups" },
                ] as { id: ListFilter; label: string }[]
              ).map((tab) => {
                const selected = filterTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilterTab(tab.id)}
                    className={`py-1.5 rounded-[4px] text-[12px] font-medium transition-colors ${
                      selected
                        ? "bg-white dark:bg-[#000000] text-[#111827] dark:text-white shadow-xs"
                        : "text-[#6B7280] dark:text-[#71767B] hover:text-[#111827] dark:hover:text-[#E7E9EA]"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Scrollable Chats List */}
          <div className="flex-1 overflow-y-auto pb-24 divide-y divide-[#F1F3F6] dark:divide-[#1F2225]">
            {filteredRooms.length > 0 ? (
              <div>
                <div className="px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#6B7280] dark:text-[#71767B] bg-[#F9FAFB] dark:bg-[#0B0C0E]">
                  Conversations ({filteredRooms.length})
                </div>
                {filteredRooms.map((room) => {
                  const disp = getRoomDisplay(room);
                  const unread = isRoomUnreadForUser(room, myId);
                  const isSelected = activeRoomId === room.id;
                  const roomTypers = getActiveTypingMembers(room, myId, nowMs);
                  const snippetValid = Boolean(room.lastMessageText);

                  return (
                    <button
                      key={room.id}
                      type="button"
                      onClick={() => {
                        triggerSelectionHaptic();
                        setActiveRoomId(room.id);
                        setShowGroupInfo(false);
                      }}
                      className={`w-full text-left px-4 py-3 min-h-[64px] flex items-center gap-3 transition-colors border-b border-[#F1F3F6] dark:border-[#1D1F23] ${
                        isSelected
                          ? "bg-[#EFF6FF] dark:bg-[#161E27]"
                          : "hover:bg-[#F8F9FA] dark:hover:bg-[#0D0F12]"
                      }`}
                    >
                      <InvestorAvatar
                        name={disp.title}
                        photoUrl={disp.photoUrl}
                        isGroup={disp.isGroup}
                        isOnline={disp.isOnline}
                        sizeClass="w-11 h-11"
                        onClick={
                          !disp.isGroup && disp.peerId
                            ? () =>
                                handleOpenUserProfile(disp.peerId, {
                                  name: disp.title,
                                  investorId: disp.code,
                                  photoUrl: disp.photoUrl,
                                })
                            : undefined
                        }
                      />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-[14px] font-medium truncate text-[#111827] dark:text-white">
                              {disp.title}
                            </span>
                            {!disp.isGroup && disp.isOnline && (
                              <span className="text-[10px] font-medium text-emerald-600 dark:text-emerald-400 shrink-0">
                                Online
                              </span>
                            )}
                          </div>
                          <span className="text-[11px] tabular-nums text-[#6B7280] dark:text-[#71767B] shrink-0">
                            {snippetValid && room.lastMessageAtMs
                              ? formatChatTime(room.lastMessageAtMs)
                              : disp.code}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 mt-0.5">
                          {roomTypers.length > 0 ? (
                            <p className="text-[12px] font-medium text-emerald-600 dark:text-emerald-400 truncate">
                              {room.type === "group"
                                ? roomTypers.length === 1
                                  ? `${roomTypers[0].name.split(" ")[0]} is typing...`
                                  : `${roomTypers.length} people typing...`
                                : "typing..."}
                            </p>
                          ) : (
                            <p
                              className={`text-[12px] truncate ${
                                unread
                                  ? "font-semibold text-[#111827] dark:text-white"
                                  : "text-[#6B7280] dark:text-[#71767B]"
                              }`}
                            >
                              {snippetValid
                                ? room.type === "group" && room.lastMessageSenderName
                                  ? `${
                                      room.lastMessageSenderId === myId
                                        ? "You"
                                        : room.lastMessageSenderName.split(" ")[0]
                                    }: ${room.lastMessageText}`
                                  : room.lastMessageSenderId === myId
                                  ? `You: ${room.lastMessageText}`
                                  : room.lastMessageText
                                : room.type === "group"
                                ? `${room.memberIds.length} members · No messages yet`
                                : "Tap to send a message"}
                            </p>
                          )}
                          <div className="flex items-center gap-1.5 shrink-0">
                            {unread && (
                              <span className="w-2.5 h-2.5 rounded-full bg-[#387DFF] dark:bg-[#1D9BF0]" />
                            )}
                          </div>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : roomsLoaded ? (
              <div className="px-6 py-12 text-center">
                <MessageCircle className="w-8 h-8 mx-auto mb-2.5 text-[#9CA3AF] dark:text-[#52565B]" />
                <p className="text-[14px] font-medium text-[#374151] dark:text-[#E7E9EA]">
                  {searchQuery.trim()
                    ? "No matching conversations"
                    : filterTab === "direct"
                    ? "No direct chats yet"
                    : filterTab === "groups"
                    ? "No groups yet"
                    : "No chats yet"}
                </p>
                <p className="text-[12px] text-[#6B7280] dark:text-[#71767B] mt-1">
                  Tap the + button below to search all {peerInvestors.length} verified investors and start a chat.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    triggerSelectionHaptic();
                    setDirectorySearch(searchQuery);
                    setShowNewChatDirectory(true);
                  }}
                  className="mt-3.5 min-h-[38px] px-4 py-1.5 rounded-md bg-[#387DFF] dark:bg-[#1D9BF0] text-white text-[12px] font-medium inline-flex items-center gap-1.5"
                >
                  <Search className="w-3.5 h-3.5" />
                  <span>Search Verified Investors</span>
                </button>
              </div>
            ) : null}
          </div>

          {/* Floating Bottom-Right + Button -> Opens Verified Investors Directory Search Modal */}
          <button
            type="button"
            onClick={() => {
              triggerSelectionHaptic();
              setDirectorySearch("");
              setShowNewChatDirectory(true);
            }}
            className="absolute bottom-4 right-4 z-20 w-14 h-14 rounded-full bg-[#387DFF] hover:bg-[#2F6CE5] dark:bg-[#1D9BF0] dark:hover:bg-[#1A8CD8] text-white shadow-lg flex items-center justify-center transition-transform active:scale-95"
            aria-label={`Search ${peerInvestors.length} verified investors to message`}
            title={`New Chat · ${peerInvestors.length} Verified Investors`}
          >
            <Plus className="w-6 h-6" />
          </button>
        </section>

        {/* RIGHT PANE: Conversation Thread */}
        <section
          className={`${
            activeRoomId ? "flex" : "hidden md:flex"
          } flex-1 flex-col min-w-0 min-h-0 bg-[#F8F9FA] dark:bg-[#000000] relative`}
        >
          {activeRoomId && headerInfo ? (
            <>
              {/* Thread Header (handles iPhone Dynamic Island top safe-area when mobile-header-safe is hidden) */}
              <div className="flex items-center justify-between gap-2 px-3 md:px-5 pb-3 pt-[max(12px,env(safe-area-inset-top))] md:pt-3 bg-white dark:bg-[#000000] border-b border-[#ECEFF3] dark:border-[#2F3336] shrink-0">
                <div className="flex items-center gap-2.5 min-w-0">
                  <button
                    type="button"
                    onClick={handleCloseThread}
                    className="md:hidden w-10 h-10 -ml-1 rounded-full flex items-center justify-center text-[#111827] dark:text-white hover:bg-[#F4F5F7] dark:hover:bg-[#16181C] shrink-0"
                    aria-label="Back to chats"
                  >
                    <ArrowLeft className="w-5 h-5" />
                  </button>
                  <div
                    onClick={headerInfo.isGroup ? openGroupInfoModal : undefined}
                    className={`flex items-center gap-2.5 min-w-0 ${
                      headerInfo.isGroup ? "cursor-pointer" : ""
                    }`}
                  >
                    <InvestorAvatar
                      name={headerInfo.title}
                      photoUrl={headerInfo.photoUrl}
                      isGroup={headerInfo.isGroup}
                      isOnline={headerInfo.isOnline}
                      sizeClass="w-10 h-10"
                      onClick={
                        !headerInfo.isGroup && headerInfo.peerId
                          ? () =>
                              handleOpenUserProfile(headerInfo.peerId, {
                                name: headerInfo.title,
                                investorId: headerInfo.code,
                                photoUrl: headerInfo.photoUrl,
                              })
                          : undefined
                      }
                    />
                    <div className="min-w-0">
                      <h2 className="text-[15px] font-semibold truncate text-[#111827] dark:text-white leading-tight">
                        {headerInfo.title}
                      </h2>
                      <p className="text-[11px] text-[#6B7280] dark:text-[#71767B] truncate mt-0.5 flex items-center gap-1.5">
                        {headerInfo.isGroup ? (
                          activeTypingMembers.length > 0 ? (
                            <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                              {activeTypingMembers.length === 1
                                ? `${activeTypingMembers[0].name.split(" ")[0]} is typing...`
                                : `${activeTypingMembers.length} people typing...`}
                            </span>
                          ) : (
                            <span>{activeRoom?.memberIds.length || 1} members · Saved until deleted</span>
                          )
                        ) : (
                          <>
                            <span>{headerInfo.subtitle}</span>
                            {activeTypingMembers.length > 0 ? (
                              <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                                · typing...
                              </span>
                            ) : headerInfo.isOnline ? (
                              <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                                · Online
                              </span>
                            ) : activeDmPeerLastSeenText ? (
                              <span>· {activeDmPeerLastSeenText}</span>
                            ) : null}
                          </>
                        )}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {activeMessages.length > 0 && (
                    confirmClearChat ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setConfirmClearChat(false)}
                          className="min-h-[34px] px-2 py-1 rounded border border-[#E5E7EB] dark:border-[#2F3336] text-[11px] font-medium text-[#6B7280] dark:text-[#9CA3AF]"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={handleManualClearHistory}
                          className="min-h-[34px] px-2.5 py-1 rounded bg-[#DC2626] text-white text-[11px] font-medium"
                        >
                          Confirm Clear
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmClearChat(true)}
                        className="min-h-[36px] px-2.5 py-1 rounded-md border border-[#E5E7EB] dark:border-[#2F3336] text-[11px] font-medium text-[#DC2626] dark:text-[#F87171] hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors flex items-center gap-1"
                        title="Manually clear chat history"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Clear Chat</span>
                      </button>
                    )
                  )}
                  {headerInfo.isGroup && (
                    <button
                      type="button"
                      onClick={openGroupInfoModal}
                      className="w-10 h-10 rounded-full flex items-center justify-center text-[#374151] dark:text-[#E7E9EA] hover:bg-[#F4F5F7] dark:hover:bg-[#16181C] transition-colors"
                      aria-label="Group info and settings"
                      title="Group Info & Admins"
                    >
                      <Info className="w-5 h-5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Temporary Action Notice Banner */}
              {statusNotice && (
                <div className="px-4 py-2 bg-[#EEF4FF] dark:bg-[#16202A] border-b border-[#DBEAFE] dark:border-[#253341] text-[12px] font-medium text-[#1D4ED8] dark:text-[#1D9BF0] flex items-center justify-center shrink-0">
                  {statusNotice}
                </div>
              )}

              {/* Messages Feed */}
              <div className="flex-1 overflow-y-auto px-3 md:px-6 py-4 space-y-3 min-h-0">
                {!messagesLoaded ? (
                  <div className="flex items-center justify-center h-full text-[13px] text-[#6B7280] dark:text-[#71767B]">
                    Loading conversation...
                  </div>
                ) : activeMessages.length === 0 ? (
                  <div className="flex flex-col items-center justify-center h-full text-center px-6">
                    <div className="w-12 h-12 rounded-full bg-[#EEF4FF] dark:bg-[#16202A] text-[#387DFF] dark:text-[#1D9BF0] flex items-center justify-center mb-3">
                      <MessageCircle className="w-6 h-6" />
                    </div>
                    <p className="text-[14px] font-semibold text-[#111827] dark:text-white">
                      {headerInfo.isGroup ? `Welcome to ${headerInfo.title}` : `Chat with ${headerInfo.title}`}
                    </p>
                    <p className="text-[12px] text-[#6B7280] dark:text-[#71767B] max-w-sm mt-1 leading-relaxed">
                      Messages stay saved until you delete them manually. Type <span className="font-semibold">/id</span> to share contacts or <span className="font-semibold">/pay</span> to transfer funds with a payment slip.
                    </p>
                  </div>
                ) : (
                  activeMessages.map((msg) => {
                    const isMine = msg.senderId === myId;
                    const isSeenByOther = headerInfo.isGroup
                      ? (activeRoom?.memberIds || []).some(
                          (mid) => mid !== myId && hasMemberSeenMessage(msg, mid, activeRoom),
                        )
                      : Boolean(
                          headerInfo.peerId &&
                            hasMemberSeenMessage(msg, headerInfo.peerId, activeRoom),
                        );

                    const senderProfile = investorById.get(msg.senderId);
                    const senderDisplayName = senderProfile?.name || msg.senderName || "Investor";
                    const senderPhoto = senderProfile?.photoUrl || msg.senderPhotoUrl || "";
                    const canDeleteMsg = isMine || (headerInfo.isGroup && isGroupAdmin);

                    // Resolve viewers for Group seen-by avatar strip using single-write room map + legacy seenBy
                    const seenViewerIds = headerInfo.isGroup
                      ? Array.from(
                          new Set(
                            (activeRoom?.memberIds || []).filter(
                              (id) =>
                                id &&
                                id !== msg.senderId &&
                                hasMemberSeenMessage(msg, id, activeRoom),
                            ),
                          ),
                        )
                      : [];
                    const seenViewers = seenViewerIds.map((vid) => {
                      if (vid === myId) {
                        return { id: myId, name: myName, photoUrl: myPhotoUrl };
                      }
                      const found = investorById.get(vid);
                      return {
                        id: vid,
                        name: found?.name || "Investor",
                        photoUrl: found?.photoUrl || "",
                      };
                    });
                    const isExpandedSeen = expandedSeenMsgId === msg.id;

                    // Resolve any `/123456` or `/id 123456` contact cards inside this message
                    const slashIds = extractInlineSlashIds(msg.text);
                    const contactCards = slashIds
                      .map((token) => findInvestorBySlashToken(token, peerInvestors))
                      .filter((inv, idx, arr): inv is Investor =>
                        Boolean(inv && arr.findIndex((x) => x?.id === inv.id) === idx),
                      );

                    return (
                      <div
                        key={msg.id}
                        className={`flex flex-col ${isMine ? "items-end" : "items-start"}`}
                      >
                        <div
                          className={`flex items-end gap-2 max-w-full ${
                            isMine ? "flex-row-reverse" : "flex-row"
                          }`}
                        >
                          {!isMine && headerInfo.isGroup && (
                            <InvestorAvatar
                              name={senderDisplayName}
                              photoUrl={senderPhoto}
                              isOnline={isPeerOnline(msg.senderId)}
                              sizeClass="w-8 h-8"
                              textClass="text-[10px]"
                              onClick={() =>
                                handleOpenUserProfile(msg.senderId, {
                                  name: senderDisplayName,
                                  investorId: msg.senderCode,
                                  photoUrl: senderPhoto,
                                })
                              }
                            />
                          )}

                          <div
                            className={`flex flex-col ${
                              isMine ? "items-end" : "items-start"
                            } max-w-[82%] md:max-w-[68%]`}
                          >
                            {!isMine && headerInfo.isGroup && (
                              <span className="text-[11px] font-medium text-[#6B7280] dark:text-[#71767B] ml-1 mb-0.5">
                                {senderDisplayName}
                                {activeRoom?.adminIds?.includes(msg.senderId) ? " · Admin" : ""}
                              </span>
                            )}
                            <div
                              className={`w-full rounded-2xl px-3.5 py-2.5 text-[14px] leading-relaxed shadow-2xs ${
                                isMine
                                  ? "bg-[#387DFF] dark:bg-[#1D9BF0] text-white rounded-br-sm"
                                  : "bg-white dark:bg-[#16181C] text-[#111827] dark:text-[#E7E9EA] border border-[#E5E7EB] dark:border-[#2F3336] rounded-bl-sm"
                              }`}
                            >
                              {msg.paymentSlip ? (
                                <div
                                  className={`rounded-xl p-3 border ${
                                    isMine
                                      ? "bg-white/15 border-white/25 text-white"
                                      : "bg-[#F8FAFC] dark:bg-[#0D0F12] border-[#E2E8F0] dark:border-[#2F3336] text-[#111827] dark:text-[#E7E9EA]"
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-current/15">
                                    <div className="flex items-center gap-1.5">
                                      <ShieldCheck
                                        className={`w-4 h-4 shrink-0 ${
                                          isMine
                                            ? "text-emerald-200"
                                            : "text-emerald-600 dark:text-emerald-400"
                                        }`}
                                      />
                                      <span className="text-[11px] font-bold uppercase tracking-wider">
                                        Payment Slip
                                      </span>
                                    </div>
                                    <span
                                      className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                                        isMine
                                          ? "bg-emerald-400/25 text-white"
                                          : "bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300"
                                      }`}
                                    >
                                      PAID
                                    </span>
                                  </div>

                                  <div className="py-2.5">
                                    <p className="text-[22px] font-bold tracking-tight tabular-nums leading-none">
                                      ₹{formatINR(msg.paymentSlip.amount).replace("₹", "")}
                                    </p>
                                    <p
                                      className={`text-[11px] mt-1 ${
                                        isMine ? "text-white/80" : "text-[#6B7280] dark:text-[#9CA3AF]"
                                      }`}
                                    >
                                      {new Date(msg.paymentSlip.dateIso).toLocaleString("en-IN", {
                                        day: "2-digit",
                                        month: "short",
                                        year: "numeric",
                                        hour: "2-digit",
                                        minute: "2-digit",
                                      })}
                                    </p>
                                  </div>

                                  <div
                                    className={`space-y-1.5 pt-2 border-t border-current/15 text-[11px] ${
                                      isMine ? "text-white/90" : "text-[#374151] dark:text-[#D1D5DB]"
                                    }`}
                                  >
                                    <div className="flex items-center justify-between gap-3">
                                      <span className={isMine ? "text-white/70" : "text-[#6B7280] dark:text-[#9CA3AF]"}>
                                        Paid To
                                      </span>
                                      <span className="font-semibold text-right truncate">
                                        {msg.paymentSlip.recipientName}
                                        {msg.paymentSlip.recipientCode ? ` (${msg.paymentSlip.recipientCode})` : ""}
                                      </span>
                                    </div>
                                    <div className="flex items-center justify-between gap-3">
                                      <span className={isMine ? "text-white/70" : "text-[#6B7280] dark:text-[#9CA3AF]"}>
                                        Paid From
                                      </span>
                                      <span className="font-medium text-right truncate">
                                        {msg.paymentSlip.senderName}
                                        {msg.paymentSlip.senderCode ? ` (${msg.paymentSlip.senderCode})` : ""}
                                      </span>
                                    </div>
                                    {msg.paymentSlip.bankName && (
                                      <div className="flex items-center justify-between gap-3">
                                        <span className={isMine ? "text-white/70" : "text-[#6B7280] dark:text-[#9CA3AF]"}>
                                          Bank
                                        </span>
                                        <span className="font-mono text-right truncate">
                                          {msg.paymentSlip.bankName}
                                          {msg.paymentSlip.accountLast4 ? ` ••${msg.paymentSlip.accountLast4}` : ""}
                                        </span>
                                      </div>
                                    )}
                                    <div className="flex items-center justify-between gap-3">
                                      <span className={isMine ? "text-white/70" : "text-[#6B7280] dark:text-[#9CA3AF]"}>
                                        UTR
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          if (navigator.clipboard) {
                                            navigator.clipboard.writeText(msg.paymentSlip!.utr);
                                          }
                                          setCopiedSlipUtr(msg.paymentSlip!.utr);
                                          setTimeout(() => setCopiedSlipUtr((prev) => (prev === msg.paymentSlip!.utr ? null : prev)), 2000);
                                        }}
                                        className="inline-flex items-center gap-1 font-mono font-semibold hover:opacity-80 cursor-pointer"
                                        title="Copy UTR"
                                      >
                                        <span>{msg.paymentSlip.utr}</span>
                                        {copiedSlipUtr === msg.paymentSlip.utr ? (
                                          <Check className="w-3 h-3" />
                                        ) : (
                                          <Copy className="w-3 h-3 opacity-75" />
                                        )}
                                      </button>
                                    </div>
                                    {msg.paymentSlip.note && (
                                      <div className="flex items-center justify-between gap-3">
                                        <span className={isMine ? "text-white/70" : "text-[#6B7280] dark:text-[#9CA3AF]"}>
                                          Note
                                        </span>
                                        <span className="text-right truncate max-w-[180px]">
                                          {msg.paymentSlip.note}
                                        </span>
                                      </div>
                                    )}
                                  </div>
                                </div>
                              ) : (
                                <p className="whitespace-pre-wrap break-words">{msg.text}</p>
                              )}

                              {contactCards.length > 0 && (
                                <div className="mt-2 space-y-1.5">
                                  {contactCards.map((targetInv) => {
                                    const online = isPeerOnline(targetInv.id);
                                    return (
                                      <button
                                        key={targetInv.id}
                                        type="button"
                                        onClick={() => handleOpenDmWithInvestor(targetInv)}
                                        className={`w-full text-left rounded-xl px-2.5 py-2 flex items-center justify-between gap-2.5 border transition-colors ${
                                          isMine
                                            ? "bg-white/15 hover:bg-white/25 border-white/25 text-white"
                                            : "bg-[#F4F5F7] hover:bg-[#EAECEF] dark:bg-[#0D0F12] dark:hover:bg-[#1C2026] border-[#E5E7EB] dark:border-[#2F3336] text-[#111827] dark:text-white"
                                        }`}
                                      >
                                        <div className="flex items-center gap-2 min-w-0">
                                          <InvestorAvatar
                                            name={targetInv.name}
                                            photoUrl={targetInv.photoUrl}
                                            isOnline={online}
                                            sizeClass="w-8 h-8"
                                            onClick={() => handleOpenUserProfile(targetInv.id, targetInv)}
                                          />
                                          <div className="min-w-0">
                                            <p className="text-[12px] font-semibold truncate">
                                              {targetInv.name}
                                            </p>
                                            <p
                                              className={`text-[10px] truncate ${
                                                isMine
                                                  ? "text-white/85"
                                                  : "text-[#6B7280] dark:text-[#71767B]"
                                              }`}
                                            >
                                              ID: {targetInv.investorId}
                                              {online ? " · Online" : ""}
                                            </p>
                                          </div>
                                        </div>
                                        <span
                                          className={`text-[11px] font-semibold shrink-0 ${
                                            isMine
                                              ? "text-white"
                                              : "text-[#387DFF] dark:text-[#1D9BF0]"
                                          }`}
                                        >
                                          Direct Msg →
                                        </span>
                                      </button>
                                    );
                                  })}
                                </div>
                              )}

                              <div
                                className={`flex items-center justify-end gap-1.5 mt-1 text-[10px] tabular-nums ${
                                  isMine ? "text-white/80" : "text-[#6B7280] dark:text-[#71767B]"
                                }`}
                              >
                                <span>{formatChatTime(msg.createdAtMs)}</span>
                                {isMine && (
                                  isSeenByOther ? (
                                    <CheckCheck className="w-3.5 h-3.5 text-white" />
                                  ) : (
                                    <Check className="w-3.5 h-3.5 text-white/75" />
                                  )
                                )}
                                {canDeleteMsg && (
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteSingleMessage(msg)}
                                    className={`ml-0.5 p-0.5 rounded hover:opacity-100 opacity-75 ${
                                      isMine
                                        ? "text-white"
                                        : "text-[#6B7280] dark:text-[#9CA3AF] hover:text-[#DC2626] dark:hover:text-[#F87171]"
                                    }`}
                                    aria-label="Delete message"
                                    title="Delete message"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* Group Seen-By Avatars Strip Directly Under Message */}
                        {headerInfo.isGroup && seenViewers.length > 0 && (
                          <div
                            className={`mt-1 flex flex-col ${
                              isMine ? "items-end pr-0.5" : "items-start pl-10"
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedSeenMsgId((prev) => (prev === msg.id ? null : msg.id))
                              }
                              className="flex items-center gap-1.5 text-[10px] text-[#6B7280] dark:text-[#71767B] hover:text-[#111827] dark:hover:text-white transition-colors"
                              title={`Seen by ${seenViewers.map((v) => v.name).join(", ")}`}
                            >
                              <div className="flex items-center -space-x-1.5">
                                {seenViewers.slice(0, 6).map((viewer) => (
                                  <div
                                    key={viewer.id}
                                    className="rounded-full ring-1 ring-white dark:ring-[#000000]"
                                  >
                                    <InvestorAvatar
                                      name={viewer.name}
                                      photoUrl={viewer.photoUrl}
                                      sizeClass="w-4 h-4"
                                      textClass="text-[7px]"
                                    />
                                  </div>
                                ))}
                              </div>
                              <span className="tabular-nums">
                                {seenViewers.length > 6
                                  ? `+${seenViewers.length - 6} · Seen by ${seenViewers.length}`
                                  : `Seen by ${seenViewers.length}`}
                              </span>
                            </button>
                            {isExpandedSeen && (
                              <div className="mt-1.5 flex flex-wrap gap-1.5 max-w-[280px]">
                                {seenViewers.map((v) => (
                                  <button
                                    key={v.id}
                                    type="button"
                                    onClick={() =>
                                      handleOpenUserProfile(v.id, {
                                        name: v.name,
                                        photoUrl: v.photoUrl,
                                      })
                                    }
                                    className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-white dark:bg-[#16181C] border border-[#E5E7EB] dark:border-[#2F3336] text-[10px] text-[#374151] dark:text-[#E7E9EA] hover:border-[#387DFF] transition-colors cursor-pointer"
                                  >
                                    <InvestorAvatar
                                      name={v.name}
                                      photoUrl={v.photoUrl}
                                      sizeClass="w-4 h-4"
                                      textClass="text-[7px]"
                                    />
                                    <span>{v.name}</span>
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
                {activeTypingMembers.length > 0 && (
                  <div className="flex items-center gap-2 pt-1">
                    <div className="inline-flex items-center gap-2 rounded-2xl rounded-bl-sm px-3.5 py-2 bg-white dark:bg-[#16181C] border border-[#E5E7EB] dark:border-[#2F3336] text-[12px] text-[#6B7280] dark:text-[#9CA3AF]">
                      <span className="flex items-center gap-1">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-bounce [animation-delay:0ms]" />
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-bounce [animation-delay:150ms]" />
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-bounce [animation-delay:300ms]" />
                      </span>
                      <span>
                        {headerInfo.isGroup
                          ? activeTypingMembers.length === 1
                            ? `${activeTypingMembers[0].name.split(" ")[0]} is typing...`
                            : `${activeTypingMembers.length} investors typing...`
                          : `${headerInfo.title.split(" ")[0]} is typing...`}
                      </span>
                    </div>
                  </div>
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* /pay Command & /id Quick Contact Popup Bar */}
              {draftText.trim().startsWith("/") && (
                <div className="px-3 md:px-5 py-2 bg-[#F9FAFB] dark:bg-[#0D0F12] border-t border-[#ECEFF3] dark:border-[#2F3336] shrink-0">
                  {isPaySlashCommand ? (
                    <div className="space-y-1.5 max-h-48 overflow-y-auto">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                        Quick Pay · Send Funds &amp; Payment Slip in Chat
                      </p>
                      {!headerInfo.isGroup && headerInfo.peerId && (
                        <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900">
                          <div className="flex items-center gap-2 min-w-0">
                            <InvestorAvatar
                              name={headerInfo.title}
                              photoUrl={headerInfo.photoUrl}
                              isOnline={headerInfo.isOnline}
                              sizeClass="w-8 h-8"
                              onClick={() =>
                                handleOpenUserProfile(headerInfo.peerId, {
                                  name: headerInfo.title,
                                  investorId: headerInfo.code,
                                  photoUrl: headerInfo.photoUrl,
                                })
                              }
                            />
                            <div className="min-w-0">
                              <p className="text-[13px] font-semibold truncate text-[#111827] dark:text-white">
                                Pay {headerInfo.title}
                              </p>
                              <p className="text-[11px] text-[#6B7280] dark:text-[#9CA3AF] truncate">
                                ID: {headerInfo.code} · Slip sent automatically in this chat
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => openPayFromChat(headerInfo.peerId)}
                            className="px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold shrink-0 cursor-pointer"
                          >
                            Pay Now →
                          </button>
                        </div>
                      )}
                      {(headerInfo.isGroup || payCommandMatches.length > 0) &&
                        payCommandMatches
                          .filter((m) => headerInfo.isGroup || m.id !== headerInfo.peerId)
                          .slice(0, headerInfo.isGroup ? 5 : 3)
                          .map((inv) => {
                            const online = isPeerOnline(inv.id);
                            return (
                              <div
                                key={inv.id}
                                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#16181C] border border-[#E5E7EB] dark:border-[#2F3336]"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <InvestorAvatar
                                    name={inv.name}
                                    photoUrl={inv.photoUrl}
                                    isOnline={online}
                                    sizeClass="w-8 h-8"
                                    onClick={() => handleOpenUserProfile(inv.id, inv)}
                                  />
                                  <div className="min-w-0">
                                    <p className="text-[13px] font-medium truncate text-[#111827] dark:text-white">
                                      {inv.name}
                                    </p>
                                    <p className="text-[11px] text-[#6B7280] dark:text-[#71767B] truncate">
                                      ID: {inv.investorId}
                                      {online ? " · Online" : ""}
                                    </p>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => openPayFromChat(inv.id)}
                                  className="px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-medium shrink-0 cursor-pointer"
                                >
                                  Pay →
                                </button>
                              </div>
                            );
                          })}
                    </div>
                  ) : composerSlashMatches.length > 0 ? (
                    <div className="space-y-1.5 max-h-40 overflow-y-auto">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-[#6B7280] dark:text-[#71767B]">
                        Quick Contact · Tap to Direct Message or type /pay to send money
                      </p>
                      {composerSlashMatches.map((matchInv) => {
                        const online = isPeerOnline(matchInv.id);
                        return (
                          <div
                            key={matchInv.id}
                            className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#16181C] border border-[#E5E7EB] dark:border-[#2F3336]"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <InvestorAvatar
                                name={matchInv.name}
                                photoUrl={matchInv.photoUrl}
                                isOnline={online}
                                sizeClass="w-8 h-8"
                                onClick={() => handleOpenUserProfile(matchInv.id, matchInv)}
                              />
                              <div className="min-w-0">
                                <p className="text-[13px] font-medium truncate text-[#111827] dark:text-white">
                                  {matchInv.name}
                                </p>
                                <p className="text-[11px] text-[#6B7280] dark:text-[#71767B] truncate">
                                  ID: {matchInv.investorId}
                                  {online ? " · Online" : ""}
                                </p>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setDraftText("");
                                clearTypingStatus(activeRoomId);
                                handleOpenDmWithInvestor(matchInv);
                              }}
                              className="px-3 py-1.5 rounded-md bg-[#387DFF] hover:bg-[#2F6CE5] dark:bg-[#1D9BF0] text-white text-[11px] font-medium shrink-0"
                            >
                              Direct Msg →
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-[11px] text-[#6B7280] dark:text-[#71767B]">
                      Type <span className="font-semibold">/pay</span> to pay an investor with slip, or{" "}
                      <span className="font-semibold">/id 123456</span> to share contact.
                    </p>
                  )}
                </div>
              )}

              {/* Message Composer */}
              <form
                onSubmit={handleSendMessage}
                className="px-3 md:px-5 py-2.5 bg-white dark:bg-[#000000] border-t border-[#ECEFF3] dark:border-[#2F3336] flex items-center gap-2 shrink-0"
              >
                {myInvestor && (
                  <button
                    type="button"
                    onClick={() =>
                      openPayFromChat(
                        !headerInfo.isGroup && headerInfo.peerId ? headerInfo.peerId : null,
                      )
                    }
                    className="h-11 px-3 rounded-full bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/50 dark:hover:bg-emerald-900/60 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-[12px] font-semibold flex items-center gap-1 transition-colors shrink-0 cursor-pointer"
                    title="Send payment & chat slip (/pay)"
                    aria-label="Pay investor"
                  >
                    <IndianRupee className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Pay</span>
                  </button>
                )}
                <div className="flex-1 flex items-center bg-[#F4F5F7] dark:bg-[#16181C] border border-[#E5E7EB] dark:border-[#2F3336] rounded-full px-4 min-h-[44px]">
                  <input
                    ref={composerInputRef}
                    type="text"
                    value={draftText}
                    onChange={(e) => handleDraftChange(e.target.value)}
                    placeholder={`Message ${headerInfo.title} or /pay, /id...`}
                    maxLength={1200}
                    className="w-full bg-transparent text-[14px] text-[#111827] dark:text-[#E7E9EA] placeholder-[#9CA3AF] dark:placeholder-[#71767B] outline-none border-none p-0"
                  />
                </div>
                <button
                  type="submit"
                  disabled={!draftText.trim() || isSending}
                  className="w-11 h-11 rounded-full bg-[#387DFF] hover:bg-[#2F6CE5] dark:bg-[#1D9BF0] dark:hover:bg-[#1A8CD8] disabled:bg-[#D1D5DB] dark:disabled:bg-[#2F3336] text-white flex items-center justify-center transition-colors shrink-0"
                  aria-label="Send message"
                >
                  <Send className="w-4 h-4" />
                </button>
              </form>
            </>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-center px-8">
              <div className="w-14 h-14 rounded-full bg-[#EEF4FF] dark:bg-[#16181C] text-[#387DFF] dark:text-[#1D9BF0] flex items-center justify-center mb-4 border border-[#DBEAFE] dark:border-[#2F3336]">
                <MessageCircle className="w-7 h-7" />
              </div>
              <h2 className="text-[17px] font-semibold text-[#111827] dark:text-white">
                Select an Investor or Group
              </h2>
              <p className="text-[13px] text-[#6B7280] dark:text-[#71767B] max-w-md mt-1.5 leading-relaxed">
                Chat privately with any verified investor, type /pay to transfer money with an instant payment slip, or create group rooms. Messages remain saved until you delete them manually.
              </p>
              <button
                type="button"
                onClick={openCreateGroupModal}
                className="mt-5 min-h-[42px] px-4 py-2 rounded-md bg-[#387DFF] hover:bg-[#2F6CE5] dark:bg-[#1D9BF0] dark:hover:bg-[#1A8CD8] text-white text-[13px] font-medium flex items-center gap-2 transition-colors"
              >
                <Plus className="w-4 h-4" />
                <span>Create Investor Group</span>
              </button>
            </div>
          )}
        </section>
      </div>

      {/* CREATE GROUP MODAL */}
      {showCreateGroup && (
        <div className="fixed inset-0 z-[130] bg-black/50 flex items-end md:items-center justify-center p-0 md:p-4">
          <div className="w-full md:max-w-lg max-h-[92dvh] bg-white dark:bg-[#16181C] border border-[#ECEFF3] dark:border-[#2F3336] rounded-t-2xl md:rounded-xl flex flex-col overflow-hidden shadow-2xl">
            <div className="px-4 py-3.5 border-b border-[#ECEFF3] dark:border-[#2F3336] flex items-center justify-between shrink-0">
              <h3 className="text-[16px] font-semibold text-[#111827] dark:text-white">
                Create Investor Group
              </h3>
              <button
                type="button"
                onClick={() => setShowCreateGroup(false)}
                className="w-9 h-9 rounded-full flex items-center justify-center text-[#6B7280] dark:text-[#71767B] hover:bg-[#F4F5F7] dark:hover:bg-[#202327]"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateGroup} className="flex-1 overflow-y-auto p-4 space-y-4">
              {/* Group Photo Upload */}
              <div className="flex items-center gap-4">
                <div className="relative">
                  <InvestorAvatar
                    name={groupNameInput || "GP"}
                    photoUrl={groupPhotoInput}
                    isGroup
                    sizeClass="w-16 h-16"
                    textClass="text-lg"
                  />
                  <button
                    type="button"
                    onClick={() => createPhotoInputRef.current?.click()}
                    className="absolute -bottom-1 -right-1 w-7 h-7 rounded-full bg-[#387DFF] dark:bg-[#1D9BF0] text-white flex items-center justify-center border-2 border-white dark:border-[#16181C]"
                    aria-label="Upload group image"
                  >
                    <Camera className="w-3.5 h-3.5" />
                  </button>
                  <input
                    ref={createPhotoInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => handlePhotoFileChange(e, "create")}
                  />
                </div>
                <div className="flex-1">
                  <p className="text-[13px] font-medium text-[#111827] dark:text-white">
                    Group Photo
                  </p>
                  <div className="flex items-center gap-3 mt-1">
                    <button
                      type="button"
                      onClick={() => createPhotoInputRef.current?.click()}
                      className="text-[12px] font-medium text-[#387DFF] dark:text-[#1D9BF0]"
                    >
                      {groupPhotoInput ? "Change photo" : "Upload photo"}
                    </button>
                    {groupPhotoInput && (
                      <button
                        type="button"
                        onClick={() => setGroupPhotoInput("")}
                        className="text-[12px] font-medium text-[#DC2626] dark:text-[#F87171]"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Name */}
              <div>
                <label className="block text-[12px] font-medium text-[#374151] dark:text-[#9CA3AF] mb-1">
                  Group Name *
                </label>
                <div className="bg-[#F4F5F7] dark:bg-[#0D0F12] border border-[#E5E7EB] dark:border-[#2F3336] rounded-md px-3 min-h-[42px] flex items-center">
                  <input
                    type="text"
                    value={groupNameInput}
                    onChange={(e) => setGroupNameInput(e.target.value)}
                    placeholder="e.g. Growth Equity Syndicate"
                    maxLength={60}
                    className="w-full bg-transparent text-[14px] text-[#111827] dark:text-white placeholder-[#9CA3AF] dark:placeholder-[#71767B] outline-none border-none p-0"
                  />
                </div>
              </div>

              {/* Description */}
              <div>
                <label className="block text-[12px] font-medium text-[#374151] dark:text-[#9CA3AF] mb-1">
                  Description
                </label>
                <div className="bg-[#F4F5F7] dark:bg-[#0D0F12] border border-[#E5E7EB] dark:border-[#2F3336] rounded-md px-3 py-2">
                  <textarea
                    rows={2}
                    value={groupDescInput}
                    onChange={(e) => setGroupDescInput(e.target.value)}
                    placeholder="What is this group for?"
                    maxLength={200}
                    className="w-full bg-transparent text-[13px] text-[#111827] dark:text-white placeholder-[#9CA3AF] dark:placeholder-[#71767B] outline-none border-none p-0 resize-none"
                  />
                </div>
              </div>

              {/* Select Members & Assign Admins */}
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label className="text-[12px] font-medium text-[#374151] dark:text-[#9CA3AF]">
                    Add Investors & Admins ({selectedMemberIds.length} selected)
                  </label>
                  {filteredCreatePeers.length > 0 && (
                    <button
                      type="button"
                      onClick={handleToggleSelectAllCreate}
                      className="text-[12px] font-semibold text-[#387DFF] dark:text-[#1D9BF0] shrink-0"
                    >
                      {areAllFilteredCreateSelected
                        ? "Deselect All"
                        : `Select All (${filteredCreatePeers.length})`}
                    </button>
                  )}
                </div>

                <div className="bg-[#F4F5F7] dark:bg-[#0D0F12] border border-[#E5E7EB] dark:border-[#2F3336] rounded-md px-3 min-h-[38px] flex items-center mb-2">
                  <Search className="w-3.5 h-3.5 text-[#6B7280] dark:text-[#71767B] mr-2" />
                  <input
                    type="text"
                    value={groupMemberSearch}
                    onChange={(e) => setGroupMemberSearch(e.target.value)}
                    placeholder="Filter investors by name or ID..."
                    className="w-full bg-transparent text-[13px] text-[#111827] dark:text-white placeholder-[#9CA3AF] dark:placeholder-[#71767B] outline-none border-none p-0"
                  />
                </div>

                <div className="max-h-56 overflow-y-auto border border-[#ECEFF3] dark:border-[#2F3336] rounded-md divide-y divide-[#F1F3F6] dark:divide-[#202327]">
                  {filteredCreatePeers.map((inv) => {
                    const isAdded = selectedMemberIds.includes(inv.id);
                    const isAdmin = selectedAdminIds.includes(inv.id);
                    return (
                      <div
                        key={inv.id}
                        className="px-3 py-2.5 flex items-center justify-between gap-2 bg-white dark:bg-[#000000]"
                      >
                        <button
                          type="button"
                          onClick={() => toggleCreateMember(inv.id)}
                          className="flex-1 flex items-center gap-2.5 text-left min-w-0"
                        >
                          <div
                            className={`w-5 h-5 rounded border flex items-center justify-center shrink-0 ${
                              isAdded
                                ? "bg-[#387DFF] border-[#387DFF] dark:bg-[#1D9BF0] dark:border-[#1D9BF0] text-white"
                                : "border-[#D1D5DB] dark:border-[#4B5563]"
                            }`}
                          >
                            {isAdded && <Check className="w-3.5 h-3.5" />}
                          </div>
                          <InvestorAvatar
                            name={inv.name}
                            photoUrl={inv.photoUrl}
                            isOnline={isPeerOnline(inv.id)}
                            sizeClass="w-8 h-8"
                            onClick={() => handleOpenUserProfile(inv.id, inv)}
                          />
                          <div className="min-w-0">
                            <p className="text-[13px] font-medium truncate text-[#111827] dark:text-white">
                              {inv.name}
                            </p>
                            <p className="text-[11px] text-[#6B7280] dark:text-[#71767B]">
                              ID: {inv.investorId}
                            </p>
                          </div>
                        </button>

                        {isAdded && (
                          <button
                            type="button"
                            onClick={() => toggleCreateAdmin(inv.id)}
                            className={`px-2.5 py-1 rounded text-[11px] font-medium border flex items-center gap-1 shrink-0 transition-colors ${
                              isAdmin
                                ? "bg-[#EEF4FF] dark:bg-[#16202A] border-[#387DFF] dark:border-[#1D9BF0] text-[#387DFF] dark:text-[#1D9BF0]"
                                : "border-[#E5E7EB] dark:border-[#2F3336] text-[#6B7280] dark:text-[#71767B]"
                            }`}
                          >
                            {isAdmin ? (
                              <>
                                <ShieldCheck className="w-3 h-3" />
                                <span>Admin</span>
                              </>
                            ) : (
                              <>
                                <Shield className="w-3 h-3" />
                                <span>Make Admin</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {groupFormError && (
                <p className="text-[12px] font-medium text-[#DC2626] dark:text-[#F87171]">
                  {groupFormError}
                </p>
              )}

              <div className="pt-2 pb-[env(safe-area-inset-bottom)] flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateGroup(false)}
                  className="min-h-[42px] px-4 py-2 rounded-md border border-[#E5E7EB] dark:border-[#2F3336] text-[13px] font-medium text-[#374151] dark:text-[#E7E9EA]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isCreatingGroup}
                  className="min-h-[42px] px-5 py-2 rounded-md bg-[#387DFF] hover:bg-[#2F6CE5] dark:bg-[#1D9BF0] dark:hover:bg-[#1A8CD8] disabled:opacity-60 text-white text-[13px] font-medium"
                >
                  {isCreatingGroup ? "Creating..." : "Create Group"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* GROUP INFO & ADMIN MANAGEMENT MODAL */}
      {showGroupInfo && activeRoom && activeRoom.type === "group" && (
        <div className="fixed inset-0 z-[130] bg-black/50 flex items-end md:items-center justify-center p-0 md:p-4">
          <div className="w-full md:max-w-lg max-h-[92dvh] bg-white dark:bg-[#16181C] border border-[#ECEFF3] dark:border-[#2F3336] rounded-t-2xl md:rounded-xl flex flex-col overflow-hidden shadow-2xl">
            <div className="px-4 py-3.5 border-b border-[#ECEFF3] dark:border-[#2F3336] flex items-center justify-between shrink-0">
              <h3 className="text-[16px] font-semibold text-[#111827] dark:text-white">
                Group Info & Admins
              </h3>
              <button
                type="button"
                onClick={() => setShowGroupInfo(false)}
                className="w-9 h-9 rounded-full flex items-center justify-center text-[#6B7280] dark:text-[#71767B] hover:bg-[#F4F5F7] dark:hover:bg-[#202327]"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-5">
              {/* Header Identity / Edit Group */}
              {isEditingGroupInfo && isGroupAdmin ? (
                <div className="space-y-3 p-3.5 rounded-lg bg-[#F9FAFB] dark:bg-[#0D0F12] border border-[#ECEFF3] dark:border-[#2F3336]">
                  <div className="flex items-center gap-3.5">
                    <div className="relative">
                      <InvestorAvatar
                        name={editGroupName || activeRoom.name}
                        photoUrl={editGroupPhoto}
                        isGroup
                        sizeClass="w-16 h-16"
                        textClass="text-lg"
                      />
                      <button
                        type="button"
                        onClick={() => editPhotoInputRef.current?.click()}
                        className="absolute -bottom-1 -right-1 w-7 h-7 rounded-full bg-[#387DFF] dark:bg-[#1D9BF0] text-white flex items-center justify-center border-2 border-white dark:border-[#0D0F12]"
                        aria-label="Change group image"
                      >
                        <Camera className="w-3.5 h-3.5" />
                      </button>
                      <input
                        ref={editPhotoInputRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => handlePhotoFileChange(e, "edit")}
                      />
                    </div>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => editPhotoInputRef.current?.click()}
                        className="text-[12px] font-medium text-[#387DFF] dark:text-[#1D9BF0]"
                      >
                        Change Image
                      </button>
                      {editGroupPhoto && (
                        <button
                          type="button"
                          onClick={() => setEditGroupPhoto("")}
                          className="text-[12px] font-medium text-[#DC2626] dark:text-[#F87171]"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-[#6B7280] dark:text-[#9CA3AF] mb-1">
                      Group Name
                    </label>
                    <div className="bg-white dark:bg-[#000000] border border-[#E5E7EB] dark:border-[#2F3336] rounded-md px-3 min-h-[40px] flex items-center">
                      <input
                        type="text"
                        value={editGroupName}
                        onChange={(e) => setEditGroupName(e.target.value)}
                        maxLength={60}
                        className="w-full bg-transparent text-[14px] text-[#111827] dark:text-white outline-none border-none p-0"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-[#6B7280] dark:text-[#9CA3AF] mb-1">
                      Description
                    </label>
                    <div className="bg-white dark:bg-[#000000] border border-[#E5E7EB] dark:border-[#2F3336] rounded-md px-3 py-2">
                      <textarea
                        rows={2}
                        value={editGroupDesc}
                        onChange={(e) => setEditGroupDesc(e.target.value)}
                        maxLength={200}
                        className="w-full bg-transparent text-[13px] text-[#111827] dark:text-white outline-none border-none p-0 resize-none"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setIsEditingGroupInfo(false)}
                      className="px-3 py-1.5 rounded-md border border-[#E5E7EB] dark:border-[#2F3336] text-[12px] font-medium text-[#374151] dark:text-[#E7E9EA]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={isSavingGroupUpdate || !editGroupName.trim()}
                      onClick={handleSaveGroupEdits}
                      className="px-4 py-1.5 rounded-md bg-[#387DFF] dark:bg-[#1D9BF0] text-white text-[12px] font-medium disabled:opacity-60"
                    >
                      {isSavingGroupUpdate ? "Saving..." : "Save Details"}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <InvestorAvatar
                      name={activeRoom.name}
                      photoUrl={activeRoom.photoUrl}
                      isGroup
                      sizeClass="w-16 h-16"
                      textClass="text-lg"
                    />
                    <div className="min-w-0">
                      <h4 className="text-[17px] font-semibold text-[#111827] dark:text-white truncate">
                        {activeRoom.name}
                      </h4>
                      <p className="text-[12px] text-[#6B7280] dark:text-[#71767B] mt-0.5">
                        {activeRoom.description || "No group description added"}
                      </p>
                      <p className="text-[11px] text-[#6B7280] dark:text-[#71767B] mt-1">
                        {activeRoom.memberIds.length} members · {(activeRoom.adminIds || [activeRoom.createdBy]).length} admin(s)
                      </p>
                    </div>
                  </div>
                  {isGroupAdmin && (
                    <button
                      type="button"
                      onClick={() => setIsEditingGroupInfo(true)}
                      className="px-3 py-1.5 rounded-md border border-[#E5E7EB] dark:border-[#2F3336] text-[12px] font-medium text-[#387DFF] dark:text-[#1D9BF0] shrink-0"
                    >
                      Edit
                    </button>
                  )}
                </div>
              )}

              {/* Add Investors Section (Admins only) */}
              {isGroupAdmin && (
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[12px] font-semibold uppercase tracking-wider text-[#6B7280] dark:text-[#71767B]">
                      Members ({activeRoom.memberIds.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAddMembersPanel((v) => !v)}
                      className="text-[12px] font-medium text-[#387DFF] dark:text-[#1D9BF0] flex items-center gap-1"
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      <span>{showAddMembersPanel ? "Done Adding" : "Add Investors"}</span>
                    </button>
                  </div>

                  {showAddMembersPanel && (() => {
                    const addableFiltered = peerInvestors
                      .filter((inv) => !activeRoom.memberIds.includes(inv.id))
                      .filter((inv) => matchesInvestorSearch(inv, addMemberSearch));
                    return (
                      <div className="mb-3 p-2.5 rounded-lg bg-[#F9FAFB] dark:bg-[#0D0F12] border border-[#ECEFF3] dark:border-[#2F3336] space-y-2">
                        <div className="flex items-center gap-2">
                          <div className="flex-1 bg-white dark:bg-[#000000] border border-[#E5E7EB] dark:border-[#2F3336] rounded-md px-2.5 min-h-[36px] flex items-center">
                            <Search className="w-3.5 h-3.5 text-[#6B7280] dark:text-[#71767B] mr-2" />
                            <input
                              type="text"
                              value={addMemberSearch}
                              onChange={(e) => setAddMemberSearch(e.target.value)}
                              placeholder="Search verified investor to add..."
                              className="w-full bg-transparent text-[12px] text-[#111827] dark:text-white outline-none border-none p-0"
                            />
                          </div>
                          {addableFiltered.length > 0 && (
                            <button
                              type="button"
                              onClick={() => handleAddAllMembersToGroup(addableFiltered.map((i) => i.id))}
                              className="min-h-[36px] px-2.5 py-1 rounded-md bg-[#387DFF] dark:bg-[#1D9BF0] text-white text-[11px] font-semibold shrink-0"
                            >
                              Add All ({addableFiltered.length})
                            </button>
                          )}
                        </div>
                        <div className="max-h-40 overflow-y-auto divide-y divide-[#F1F3F6] dark:divide-[#202327]">
                          {addableFiltered.map((inv) => (
                            <div
                              key={inv.id}
                              className="py-2 flex items-center justify-between gap-2"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <InvestorAvatar
                                  name={inv.name}
                                  photoUrl={inv.photoUrl}
                                  isOnline={isPeerOnline(inv.id)}
                                  sizeClass="w-7 h-7"
                                  onClick={() => handleOpenUserProfile(inv.id, inv)}
                                />
                                <div className="min-w-0">
                                  <p className="text-[12px] font-medium truncate text-[#111827] dark:text-white">
                                    {inv.name}
                                  </p>
                                  <p className="text-[10px] text-[#6B7280] dark:text-[#71767B]">
                                    ID: {inv.investorId}
                                  </p>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleAddMemberToGroup(inv.id)}
                                className="px-2.5 py-1 rounded bg-[#387DFF] dark:bg-[#1D9BF0] text-white text-[11px] font-medium shrink-0"
                              >
                                Add
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}

              {/* Current Members & Admin Assignments */}
              <div className="border border-[#ECEFF3] dark:border-[#2F3336] rounded-lg divide-y divide-[#F1F3F6] dark:divide-[#202327]">
                {activeRoom.memberIds.map((memberId) => {
                  const inv = investorById.get(memberId);
                  const memberName = memberId === myId ? `${myName} (You)` : inv?.name || "Investor";
                  const memberCode = inv?.investorId || (memberId === myId ? myCode : "");
                  const online = memberId === myId ? true : isPeerOnline(memberId);
                  const isMemberAdmin = (
                    activeRoom.adminIds && activeRoom.adminIds.length > 0
                      ? activeRoom.adminIds
                      : [activeRoom.createdBy]
                  ).includes(memberId);

                  return (
                    <div
                      key={memberId}
                      className="px-3 py-2.5 flex items-center justify-between gap-2 bg-white dark:bg-[#000000]"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <InvestorAvatar
                          name={inv?.name || memberName}
                          photoUrl={memberId === myId ? myPhotoUrl : inv?.photoUrl}
                          isOnline={online}
                          sizeClass="w-9 h-9"
                          onClick={() =>
                            handleOpenUserProfile(memberId, {
                              name: inv?.name || memberName.replace(" (You)", ""),
                              investorId: memberCode,
                              photoUrl: memberId === myId ? myPhotoUrl : inv?.photoUrl,
                            })
                          }
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <p className="text-[13px] font-medium truncate text-[#111827] dark:text-white">
                              {memberName}
                            </p>
                            {isMemberAdmin && (
                              <span className="text-[10px] font-semibold text-[#387DFF] dark:text-[#1D9BF0]">
                                Admin
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-[#6B7280] dark:text-[#71767B]">
                            {memberCode ? `ID: ${memberCode}` : ""}
                            {online ? `${memberCode ? " · " : ""}Online` : ""}
                          </p>
                        </div>
                      </div>

                      {isGroupAdmin && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleToggleGroupAdminRole(memberId)}
                            className={`px-2 py-1 rounded border text-[11px] font-medium ${
                              isMemberAdmin
                                ? "border-[#E5E7EB] dark:border-[#2F3336] text-[#6B7280] dark:text-[#71767B]"
                                : "border-[#387DFF] dark:border-[#1D9BF0] text-[#387DFF] dark:text-[#1D9BF0]"
                            }`}
                          >
                            {isMemberAdmin ? "Remove Admin" : "Make Admin"}
                          </button>
                          {memberId !== myId && (
                            <button
                              type="button"
                              onClick={() => handleRemoveGroupMember(memberId)}
                              className="w-8 h-8 rounded flex items-center justify-center text-[#DC2626] dark:text-[#F87171] hover:bg-red-50 dark:hover:bg-red-950/30"
                              aria-label="Remove member"
                              title="Remove from group"
                            >
                              <UserMinus className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Leave / Clear / Delete Group Footer Actions */}
              <div className="pt-1 pb-[env(safe-area-inset-bottom)] flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowGroupInfo(false);
                    setConfirmClearChat(true);
                  }}
                  className="w-full min-h-[42px] px-4 py-2 rounded-md border border-[#E5E7EB] dark:border-[#2F3336] text-[13px] font-medium text-[#374151] dark:text-[#E7E9EA] flex items-center justify-center gap-2 hover:bg-[#F9FAFB] dark:hover:bg-[#1C2026]"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Clear All Group Chat Messages</span>
                </button>
                <button
                  type="button"
                  onClick={handleLeaveGroup}
                  className="w-full min-h-[42px] px-4 py-2 rounded-md border border-[#E5E7EB] dark:border-[#2F3336] text-[13px] font-medium text-[#DC2626] dark:text-[#F87171] flex items-center justify-center gap-2 hover:bg-red-50 dark:hover:bg-red-950/20"
                >
                  <LogOut className="w-4 h-4" />
                  <span>Leave Group</span>
                </button>

                {isGroupAdmin && (
                  confirmDeleteGroup ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteGroup(false)}
                        className="flex-1 min-h-[40px] rounded-md border border-[#E5E7EB] dark:border-[#2F3336] text-[12px] font-medium"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleDeleteGroup}
                        className="flex-1 min-h-[40px] rounded-md bg-[#DC2626] text-white text-[12px] font-medium"
                      >
                        Confirm Delete Group
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteGroup(true)}
                      className="w-full min-h-[42px] px-4 py-2 rounded-md bg-red-50 dark:bg-red-950/30 text-[13px] font-medium text-[#DC2626] dark:text-[#F87171] flex items-center justify-center gap-2"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>Delete Group Permanently</span>
                    </button>
                  )
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* NEW CHAT / VERIFIED INVESTORS DIRECTORY MODAL (Opened via Bottom-Right + Button) */}
      {showNewChatDirectory && (
        <div className="fixed inset-0 z-[130] bg-black/50 flex items-end md:items-center justify-center p-0 md:p-4">
          <div className="w-full md:max-w-lg max-h-[90dvh] bg-white dark:bg-[#16181C] border border-[#ECEFF3] dark:border-[#2F3336] rounded-t-2xl md:rounded-xl flex flex-col overflow-hidden shadow-2xl">
            <div className="px-4 py-3.5 border-b border-[#ECEFF3] dark:border-[#2F3336] flex items-center justify-between shrink-0">
              <div>
                <h3 className="text-[16px] font-semibold text-[#111827] dark:text-white">
                  New Chat · Verified Investors
                </h3>
                <p className="text-[11px] text-[#6B7280] dark:text-[#71767B] tabular-nums">
                  {peerInvestors.length} verified investors available
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowNewChatDirectory(false)}
                className="w-9 h-9 rounded-full flex items-center justify-center text-[#6B7280] dark:text-[#71767B] hover:bg-[#F4F5F7] dark:hover:bg-[#202327]"
                aria-label="Close directory"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3.5 border-b border-[#ECEFF3] dark:border-[#2F3336] space-y-2.5 shrink-0">
              <div className="relative flex items-center bg-[#F4F5F7] dark:bg-[#0D0F12] border border-[#E5E7EB] dark:border-[#2F3336] rounded-md px-3 min-h-[42px]">
                <Search className="w-4 h-4 text-[#6B7280] dark:text-[#71767B] shrink-0 mr-2" />
                <input
                  type="text"
                  value={directorySearch}
                  onChange={(e) => setDirectorySearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && modalDirectorySlashInvestor) {
                      e.preventDefault();
                      setShowNewChatDirectory(false);
                      handleOpenDmWithInvestor(modalDirectorySlashInvestor);
                    }
                  }}
                  placeholder="Search investor name, ID or /id 123456..."
                  autoFocus
                  className="w-full bg-transparent text-[13px] text-[#111827] dark:text-[#E7E9EA] placeholder-[#9CA3AF] dark:placeholder-[#71767B] outline-none border-none p-0"
                />
                {directorySearch && (
                  <button
                    type="button"
                    onClick={() => setDirectorySearch("")}
                    className="text-[#6B7280] dark:text-[#71767B] p-1"
                    aria-label="Clear directory search"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {modalDirectorySlashInvestor && (
                <button
                  type="button"
                  onClick={() => {
                    setShowNewChatDirectory(false);
                    handleOpenDmWithInvestor(modalDirectorySlashInvestor);
                  }}
                  className="w-full px-3 py-2 rounded-md bg-[#EEF4FF] dark:bg-[#16202A] border border-[#BFDBFE] dark:border-[#253341] flex items-center justify-between gap-2 text-left"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <InvestorAvatar
                      name={modalDirectorySlashInvestor.name}
                      photoUrl={modalDirectorySlashInvestor.photoUrl}
                      isOnline={isPeerOnline(modalDirectorySlashInvestor.id)}
                      sizeClass="w-8 h-8"
                      onClick={() =>
                        handleOpenUserProfile(
                          modalDirectorySlashInvestor.id,
                          modalDirectorySlashInvestor,
                        )
                      }
                    />
                    <div className="min-w-0">
                      <p className="text-[12px] font-semibold truncate text-[#1E3A8A] dark:text-white">
                        {modalDirectorySlashInvestor.name}
                      </p>
                      <p className="text-[11px] text-[#3B82F6] dark:text-[#1D9BF0]">
                        Instant Match · ID: {modalDirectorySlashInvestor.investorId}
                      </p>
                    </div>
                  </div>
                  <span className="text-[11px] font-semibold text-[#387DFF] dark:text-[#1D9BF0] shrink-0">
                    Message →
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setShowNewChatDirectory(false);
                  openCreateGroupModal();
                }}
                className="w-full min-h-[42px] px-3 py-2 rounded-md bg-[#F9FAFB] hover:bg-[#F3F4F6] dark:bg-[#0D0F12] dark:hover:bg-[#1C2026] border border-[#E5E7EB] dark:border-[#2F3336] flex items-center justify-between text-left transition-colors"
              >
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-full bg-[#EEF4FF] dark:bg-[#1D2B3A] text-[#387DFF] dark:text-[#1D9BF0] flex items-center justify-center">
                    <Users className="w-4 h-4" />
                  </div>
                  <span className="text-[13px] font-medium text-[#111827] dark:text-white">
                    Create New Investor Group
                  </span>
                </div>
                <Plus className="w-4 h-4 text-[#387DFF] dark:text-[#1D9BF0]" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)] divide-y divide-[#F1F3F6] dark:divide-[#202327]">
              {modalDirectoryPeers.length === 0 ? (
                <div className="px-6 py-12 text-center">
                  <Search className="w-8 h-8 mx-auto mb-2 text-[#9CA3AF] dark:text-[#52565B]" />
                  <p className="text-[13px] font-medium text-[#374151] dark:text-[#E7E9EA]">
                    No verified investors match "{directorySearch}"
                  </p>
                </div>
              ) : (
                modalDirectoryPeers.map((peer) => {
                  const online = isPeerOnline(peer.id);
                  return (
                    <button
                      key={peer.id}
                      type="button"
                      onClick={() => {
                        setShowNewChatDirectory(false);
                        handleOpenDmWithInvestor(peer);
                      }}
                      className="w-full text-left px-4 py-3 min-h-[60px] flex items-center gap-3 hover:bg-[#F8F9FA] dark:hover:bg-[#0D0F12] transition-colors"
                    >
                      <InvestorAvatar
                        name={peer.name}
                        photoUrl={peer.photoUrl}
                        isOnline={online}
                        sizeClass="w-10 h-10"
                        onClick={() => handleOpenUserProfile(peer.id, peer)}
                      />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                          <p className="text-[14px] font-medium truncate text-[#111827] dark:text-white">
                            {peer.name}
                          </p>
                          {online && (
                            <span className="text-[10px] font-medium text-emerald-600 dark:text-emerald-400 shrink-0">
                              Online
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-[#6B7280] dark:text-[#71767B] truncate tabular-nums">
                          Investor ID: {peer.investorId}
                        </p>
                      </div>
                      <span className="text-[12px] font-medium text-[#387DFF] dark:text-[#1D9BF0] shrink-0">
                        Chat →
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* GROUP IMAGE CROPPER */}
      {cropSourceUrl && (
        <ImageCropModal
          imageUrl={cropSourceUrl}
          onClose={() => setCropSourceUrl(null)}
          onCrop={(croppedBase64) => {
            if (cropTargetMode === "create") {
              setGroupPhotoInput(croppedBase64);
            } else {
              setEditGroupPhoto(croppedBase64);
            }
            setCropSourceUrl(null);
          }}
        />
      )}

      {/* /pay INVESTOR TRANSFER MODAL WITH AUTO PAYMENT SLIP IN CHAT */}
      {myInvestor && (
        <InvestorTransferModal
          isOpen={showPayModal}
          onClose={() => {
            setShowPayModal(false);
            setPayRecipientId(null);
            setPayTargetRoomId(null);
          }}
          sender={myInvestor}
          senderBalance={mySenderBalance}
          initialRecipientId={payRecipientId}
          onTransferComplete={async (receipt) => {
            const targetRoomId =
              payTargetRoomId && !payTargetRoomId.startsWith("dm_")
                ? payTargetRoomId
                : buildDmRoomId(myId, receipt.recipient.id);
            const acctNum = String(receipt.recipient.bankDetails?.accountNumber || "").trim();
            const slip: ChatPaymentSlip = {
              utr: receipt.utr,
              amount: receipt.amount,
              senderId: receipt.sender.id,
              senderCode: receipt.sender.investorId,
              senderName: receipt.sender.name,
              recipientId: receipt.recipient.id,
              recipientCode: receipt.recipient.investorId,
              recipientName: receipt.recipient.name,
              bankName: receipt.recipient.bankDetails?.bankName || "",
              accountLast4: acctNum ? acctNum.slice(-4) : "",
              note: receipt.note || "",
              dateIso: receipt.date,
            };
            const summaryAmount = formatINR(receipt.amount);
            await deliverChatMessage({
              roomId: targetRoomId,
              text: `Payment Slip · ${summaryAmount} paid to ${receipt.recipient.name}`,
              paymentSlip: slip,
            });
            showTempNotice(`Payment slip (${summaryAmount}) sent to chat.`);
          }}
        />
      )}

      {/* USER PROFILE POPUP MODAL (Centered Image + Name, Left-Aligned Bio + Address) */}
      {profileModalInvestorId && (() => {
        const baseProfile = investorById.get(profileModalInvestorId);
        const overrideProfile = profileOverrides[profileModalInvestorId];
        const profileName =
          overrideProfile?.name ||
          baseProfile?.name ||
          (profileModalInvestorId === myId ? myName : "Investor");
        const profileCode =
          overrideProfile?.investorId ||
          baseProfile?.investorId ||
          (profileModalInvestorId === myId ? myCode : "");
        const profilePhoto =
          overrideProfile?.photoUrl ||
          baseProfile?.photoUrl ||
          (profileModalInvestorId === myId ? myPhotoUrl : "");
        const profileBio =
          overrideProfile?.bio !== undefined
            ? overrideProfile.bio
            : baseProfile?.bio || "";
        const profileAddress = overrideProfile?.address || baseProfile?.address;
        const hasAddress = Boolean(
          profileAddress &&
            (profileAddress.flatHouse ||
              profileAddress.residentHouseName ||
              profileAddress.landmark ||
              profileAddress.city ||
              profileAddress.state),
        );
        const profilePresence =
          activePeerPresence && activePeerPresence.id === profileModalInvestorId
            ? activePeerPresence
            : presenceMap[profileModalInvestorId];
        const profileOnline =
          profileModalInvestorId === myId
            ? true
            : isInvestorOnline(profilePresence, nowMs);
        const profileLastSeen =
          !profileOnline && profilePresence?.lastActiveMs
            ? formatLastSeen(profilePresence.lastActiveMs, nowMs)
            : "";

        return (
          <div
            className="fixed inset-0 z-[150] bg-black/55 flex items-center justify-center p-4 animate-fade-in"
            onClick={() => setProfileModalInvestorId(null)}
          >
            <div
              className="relative w-full max-w-sm bg-white dark:bg-[#16181C] border border-[#ECEFF3] dark:border-[#2F3336] rounded-2xl shadow-2xl overflow-hidden animate-scale-in max-h-[88dvh] flex flex-col"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => setProfileModalInvestorId(null)}
                className="absolute top-3 right-3 z-10 w-8 h-8 rounded-full flex items-center justify-center text-[#6B7280] dark:text-[#9CA3AF] hover:bg-[#F4F5F7] dark:hover:bg-[#202327] transition-colors cursor-pointer"
                aria-label="Close profile"
              >
                <X className="w-4 h-4" />
              </button>

              <div className="p-5 sm:p-6 overflow-y-auto">
                {/* CENTERED: Profile Image -> Name Below */}
                <div className="flex flex-col items-center text-center pt-1">
                  <InvestorAvatar
                    name={profileName}
                    photoUrl={profilePhoto}
                    isOnline={profileOnline}
                    sizeClass="w-24 h-24"
                    textClass="text-2xl"
                  />
                  <h3 className="mt-3 text-[18px] font-bold text-[#111827] dark:text-white leading-snug">
                    {profileName}
                  </h3>
                  <div className="mt-1 flex items-center justify-center gap-1.5 text-[11px] text-[#6B7280] dark:text-[#71767B] tabular-nums">
                    {profileCode && <span>ID: {profileCode}</span>}
                    {profileOnline ? (
                      <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                        {profileCode ? "· " : ""}Online
                      </span>
                    ) : profileLastSeen ? (
                      <span>{profileCode ? "· " : ""}{profileLastSeen}</span>
                    ) : null}
                  </div>
                </div>

                {/* LEFT SIDE: Bio -> Address Below */}
                <div className="mt-5 pt-4 border-t border-[#ECEFF3] dark:border-[#2F3336] text-left space-y-4">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-[#6B7280] dark:text-[#71767B] mb-1">
                      Bio
                    </p>
                    {profileBio.trim() ? (
                      <p className="text-[13.5px] text-[#111827] dark:text-[#E7E9EA] whitespace-pre-wrap leading-relaxed">
                        <BioRenderer bio={profileBio} />
                      </p>
                    ) : (
                      <p className="text-[13px] text-[#9CA3AF] dark:text-[#6B7280]">
                        No bio added yet.
                      </p>
                    )}
                  </div>

                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-[#6B7280] dark:text-[#71767B] mb-1 flex items-center gap-1">
                      <MapPin className="w-3 h-3" />
                      <span>Address</span>
                    </p>
                    {hasAddress && profileAddress ? (
                      <div className="text-[13px] text-[#111827] dark:text-[#E7E9EA] space-y-0.5 leading-relaxed">
                        {profileAddress.flatHouse && <p>{profileAddress.flatHouse}</p>}
                        {profileAddress.residentHouseName && <p>{profileAddress.residentHouseName}</p>}
                        {profileAddress.landmark && <p>{profileAddress.landmark}</p>}
                        {(profileAddress.city || profileAddress.state) && (
                          <p>
                            {profileAddress.city}
                            {profileAddress.city && profileAddress.state ? ", " : ""}
                            {profileAddress.state}
                          </p>
                        )}
                      </div>
                    ) : (
                      <p className="text-[13px] text-[#9CA3AF] dark:text-[#6B7280]">
                        No address added yet.
                      </p>
                    )}
                  </div>
                </div>
              </div>

              {/* Quick Actions for Other Investors */}
              {profileModalInvestorId !== myId && (
                <div className="px-5 pb-4 pt-3 border-t border-[#ECEFF3] dark:border-[#2F3336] flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      const targetInv = baseProfile || ({
                        id: profileModalInvestorId,
                        name: profileName,
                        investorId: profileCode,
                        photoUrl: profilePhoto,
                      } as Investor);
                      setProfileModalInvestorId(null);
                      setShowNewChatDirectory(false);
                      setShowGroupInfo(false);
                      handleOpenDmWithInvestor(targetInv);
                    }}
                    className="flex-1 min-h-[40px] rounded-lg bg-[#387DFF] hover:bg-[#2F6CE5] dark:bg-[#1D9BF0] dark:hover:bg-[#1A8CD8] text-white text-[13px] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <MessageCircle className="w-4 h-4" />
                    <span>Message</span>
                  </button>
                  {myInvestor && (
                    <button
                      type="button"
                      onClick={() => {
                        const targetId = profileModalInvestorId;
                        setProfileModalInvestorId(null);
                        setShowNewChatDirectory(false);
                        setShowGroupInfo(false);
                        setPayRecipientId(targetId);
                        setPayTargetRoomId(buildDmRoomId(myId, targetId));
                        setShowPayModal(true);
                      }}
                      className="min-h-[40px] px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[13px] font-medium flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <IndianRupee className="w-4 h-4" />
                      <span>Pay</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
}
