import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  collection,
  deleteDoc,
  doc,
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
  Clock,
  Info,
  LogOut,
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
import { ChatMessage, ChatRoom, Investor } from "../types";
import ImageCropModal from "../components/ImageCropModal";
import { useMobileBackNavigation } from "../hooks/useMobileBackNavigation";
import { triggerSelectionHaptic } from "../utils/haptics";
import {
  FIVE_HOURS_MS,
  MUTUAL_SEEN_GRACE_MS,
  buildDmRoomId,
  computeUnreadRoomCount,
  formatChatTime,
  formatRemainingTtl,
  isRoomUnreadForUser,
  partitionMessagesByExpiry,
  shouldAutoClearDmHistory,
} from "../utils/chatHelpers";

interface InvestorChatProps {
  isActive?: boolean;
}

type ListFilter = "all" | "direct" | "groups";

function InvestorAvatar({
  name,
  photoUrl,
  isGroup = false,
  sizeClass = "w-10 h-10",
  textClass = "text-xs",
}: {
  name?: string;
  photoUrl?: string;
  isGroup?: boolean;
  sizeClass?: string;
  textClass?: string;
}) {
  const initials = useMemo(() => {
    const clean = (name || (isGroup ? "GP" : "IN")).trim();
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return clean.slice(0, 2).toUpperCase() || "IN";
  }, [name, isGroup]);

  return (
    <div
      className={`${sizeClass} rounded-full shrink-0 overflow-hidden flex items-center justify-center font-semibold border border-[#ECEFF3] dark:border-[#2F3336] ${
        isGroup
          ? "bg-[#EEF4FF] dark:bg-[#1D2B3A] text-[#387DFF] dark:text-[#1D9BF0]"
          : "bg-[#F4F5F7] dark:bg-[#1D1F23] text-[#111827] dark:text-[#E7E9EA]"
      } ${textClass}`}
    >
      {photoUrl ? (
        <img src={photoUrl} alt={name || "Avatar"} className="w-full h-full object-cover" />
      ) : isGroup ? (
        <Users className="w-[46%] h-[46%]" />
      ) : (
        <span>{initials}</span>
      )}
    </div>
  );
}

export default function InvestorChat({ isActive = true }: InvestorChatProps) {
  const { state } = useAppContext();

  const myInvestor = useMemo<Investor | null>(() => {
    if (state.investors && state.investors.length > 0) {
      return state.investors[0];
    }
    const linkedId = state.currentUser?.linkedInvestorId;
    if (linkedId) {
      const found = state.transferRecipients.find((r) => r.id === linkedId);
      if (found) return found;
    }
    return null;
  }, [state.investors, state.transferRecipients, state.currentUser]);

  const myId = myInvestor?.id || "";
  const myName = myInvestor?.name || state.currentUser?.name || "Investor";
  const myCode = myInvestor?.investorId || state.currentUser?.userId || "";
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
    return state.transferRecipients
      .filter((inv) => inv.id && inv.id !== myId)
      .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  }, [state.transferRecipients, myId]);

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
  const [mutualCountdownSec, setMutualCountdownSec] = useState<number | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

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
  const markingSeenIdsRef = useRef<Set<string>>(new Set());

  // Live clock every 15s for accurate 5-hour countdown & auto-expiry
  useEffect(() => {
    const id = setInterval(() => {
      setNowMs(Date.now());
    }, 15000);
    return () => clearInterval(id);
  }, []);

  // Toggle mobile body class so global Mobile Header hides when thread is open
  useEffect(() => {
    const isThreadOpen = Boolean(isActive && activeRoomId);
    document.body.classList.toggle("chat-thread-open", isThreadOpen);
    return () => {
      document.body.classList.remove("chat-thread-open");
    };
  }, [isActive, activeRoomId]);

  const handleCloseThread = useCallback(() => {
    setShowGroupInfo(false);
    setActiveRoomId(null);
  }, []);

  useMobileBackNavigation(Boolean(isActive && activeRoomId && !showGroupInfo && !showCreateGroup), handleCloseThread);
  useMobileBackNavigation(Boolean(isActive && showCreateGroup && !cropSourceUrl), () => setShowCreateGroup(false));
  useMobileBackNavigation(Boolean(isActive && showGroupInfo && !cropSourceUrl), () => setShowGroupInfo(false));

  // Subscribe to all chat rooms that include current investor
  useEffect(() => {
    if (!myId) {
      setRooms([]);
      setRoomsLoaded(true);
      return;
    }

    const qRooms = query(
      collection(db, "investorChats"),
      where("memberIds", "array-contains", myId),
      limit(100),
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

  // If the active room was deleted (e.g. group deleted by admin or member removed), close cleanly
  const activeRoom = useMemo(
    () => rooms.find((r) => r.id === activeRoomId) || null,
    [rooms, activeRoomId],
  );

  useEffect(() => {
    if (roomsLoaded && activeRoomId && !activeRoom) {
      setActiveRoomId(null);
      setShowGroupInfo(false);
      setRawMessages([]);
    }
  }, [roomsLoaded, activeRoomId, activeRoom]);

  // Emit live unread room count to MobileBottomNav & TopNav
  useEffect(() => {
    const count = computeUnreadRoomCount(rooms, myId, nowMs);
    window.dispatchEvent(new CustomEvent("investorChatUnreadCount", { detail: { count } }));
  }, [rooms, myId, nowMs]);

  // Batch delete specified messages (or all messages in a room) and reset room snippet when empty
  const deleteMessagesBatch = useCallback(
    async (roomId: string, messagesToDelete: ChatMessage[], resetRoomPreview: boolean) => {
      if (!roomId || (messagesToDelete.length === 0 && !resetRoomPreview)) return;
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
      } catch (err) {
        console.warn("Chat cleanup error:", err);
      } finally {
        purgingRoomRef.current.delete(lockKey);
      }
    },
    [],
  );

  // Subscribe to messages for the currently open thread ONLY
  useEffect(() => {
    if (!activeRoomId) {
      setRawMessages([]);
      setMessagesLoaded(false);
      markingSeenIdsRef.current.clear();
      return;
    }

    setMessagesLoaded(false);
    markingSeenIdsRef.current.clear();

    const qMessages = query(
      collection(db, "investorChats", activeRoomId, "messages"),
      orderBy("createdAtMs", "asc"),
      limit(150),
    );

    const unsubscribe = onSnapshot(
      qMessages,
      (snapshot) => {
        const msgs: ChatMessage[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data() as ChatMessage;
          msgs.push({ ...data, id: data.id || docSnap.id });
        });
        setRawMessages(msgs);
        setMessagesLoaded(true);
      },
      (err) => {
        console.warn("Messages listener warning:", err);
        setMessagesLoaded(true);
      },
    );

    return () => unsubscribe();
  }, [activeRoomId]);

  const { active: activeMessages, expired: expiredMessages } = useMemo(
    () => partitionMessagesByExpiry(rawMessages, nowMs),
    [rawMessages, nowMs],
  );

  // Auto-purge 5-hour expired messages from Firestore immediately
  useEffect(() => {
    if (!activeRoomId || !messagesLoaded || expiredMessages.length === 0) return;
    const resetPreview = activeMessages.length === 0;
    deleteMessagesBatch(activeRoomId, expiredMessages, resetPreview);
  }, [activeRoomId, messagesLoaded, expiredMessages, activeMessages.length, deleteMessagesBatch]);

  // Also clear stale expired preview on room card if its lastMessageExpiresAtMs <= nowMs
  useEffect(() => {
    rooms.forEach((room) => {
      if (
        room.lastMessageText &&
        room.lastMessageExpiresAtMs &&
        room.lastMessageExpiresAtMs <= nowMs
      ) {
        // Opportunistically clean expired room preview and messages in background
        const lockKey = `${room.id}:room-ttl`;
        if (purgingRoomRef.current.has(lockKey)) return;
        purgingRoomRef.current.add(lockKey);
        (async () => {
          try {
            const snap = await getDocs(
              query(collection(db, "investorChats", room.id, "messages"), limit(200)),
            );
            const expiredDocs: ChatMessage[] = [];
            let hasActive = false;
            snap.forEach((d) => {
              const data = d.data() as ChatMessage;
              const msg = { ...data, id: data.id || d.id };
              if (!msg.expiresAtMs || msg.expiresAtMs <= nowMs) {
                expiredDocs.push(msg);
              } else {
                hasActive = true;
              }
            });
            await deleteMessagesBatch(room.id, expiredDocs, !hasActive);
          } catch (e) {
            // Silent ignore for quota/transient
          } finally {
            purgingRoomRef.current.delete(lockKey);
          }
        })();
      }
    });
  }, [rooms, nowMs, deleteMessagesBatch]);

  // Mark unseen active messages as seen ONLY while Chat view is active & visible
  useEffect(() => {
    if (!isActive || !activeRoomId || !myId || !messagesLoaded) return;

    const markVisibleMessagesSeen = async () => {
      if (document.visibilityState !== "visible") return;

      const unseen = activeMessages.filter(
        (m) =>
          m.senderId !== myId &&
          !(Array.isArray(m.seenBy) && m.seenBy.includes(myId)) &&
          !markingSeenIdsRef.current.has(m.id),
      );

      const roomNeedsSeen =
        activeRoom &&
        activeRoom.lastMessageText &&
        activeRoom.lastMessageSenderId !== myId &&
        !(Array.isArray(activeRoom.lastMessageSeenBy) && activeRoom.lastMessageSeenBy.includes(myId));

      if (unseen.length === 0 && !roomNeedsSeen) return;

      unseen.forEach((m) => markingSeenIdsRef.current.add(m.id));
      try {
        const batch = writeBatch(db);
        unseen.slice(0, 100).forEach((m) => {
          batch.update(doc(db, "investorChats", activeRoomId, "messages", m.id), {
            seenBy: arrayUnion(myId),
          });
        });
        if (roomNeedsSeen) {
          batch.update(doc(db, "investorChats", activeRoomId), {
            lastMessageSeenBy: arrayUnion(myId),
          });
        }
        await batch.commit();
      } catch (err) {
        unseen.forEach((m) => markingSeenIdsRef.current.delete(m.id));
        console.warn("Seen update error:", err);
      }
    };

    markVisibleMessagesSeen();
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        markVisibleMessagesSeen();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [isActive, activeRoomId, activeRoom, myId, messagesLoaded, activeMessages]);

  // Auto-delete DM chat history when BOTH participants have sent messages AND BOTH have seen ALL messages
  const mutualSeenReady = useMemo(
    () => shouldAutoClearDmHistory(activeRoom, activeMessages),
    [activeRoom, activeMessages],
  );

  // Track latest mutual-seen snapshot in refs so switching chats or closing thread immediately clears completed history
  const mutualFlushRef = useRef<{
    ready: boolean;
    roomId: string | null;
    messages: ChatMessage[];
  }>({ ready: false, roomId: null, messages: [] });

  mutualFlushRef.current = {
    ready: mutualSeenReady,
    roomId: activeRoomId,
    messages: activeMessages,
  };

  useEffect(() => {
    const prevRoomId = activeRoomId;
    return () => {
      if (
        prevRoomId &&
        mutualFlushRef.current.roomId === prevRoomId &&
        mutualFlushRef.current.ready &&
        mutualFlushRef.current.messages.length > 0
      ) {
        deleteMessagesBatch(prevRoomId, mutualFlushRef.current.messages, true);
      }
    };
  }, [activeRoomId, deleteMessagesBatch]);

  // Also clear immediately if user switches away from the Chat tab while mutualSeenReady is true
  useEffect(() => {
    if (!isActive && mutualSeenReady && activeRoomId && activeMessages.length > 0) {
      deleteMessagesBatch(activeRoomId, activeMessages, true);
    }
  }, [isActive, mutualSeenReady, activeRoomId, activeMessages, deleteMessagesBatch]);

  // Live 12-second grace countdown if both stay inside the DM after both have chatted & seen
  useEffect(() => {
    if (!mutualSeenReady || !activeRoomId || !isActive) {
      setMutualCountdownSec(null);
      return;
    }
    const startSec = Math.ceil(MUTUAL_SEEN_GRACE_MS / 1000);
    setMutualCountdownSec(startSec);

    const startedAt = Date.now();
    const tick = setInterval(() => {
      const elapsed = Date.now() - startedAt;
      const remaining = Math.max(0, Math.ceil((MUTUAL_SEEN_GRACE_MS - elapsed) / 1000));
      setMutualCountdownSec(remaining);
      if (remaining <= 0) {
        clearInterval(tick);
        deleteMessagesBatch(activeRoomId, activeMessages, true);
      }
    }, 500);

    return () => clearInterval(tick);
  }, [mutualSeenReady, activeRoomId, isActive, activeMessages, deleteMessagesBatch]);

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
      };
    },
    [myId, investorById],
  );

  // Open or create deterministic 1-on-1 DM room with another investor
  const handleOpenDmWithInvestor = async (peer: Investor) => {
    if (!myId || !peer.id || peer.id === myId) return;
    triggerSelectionHaptic();
    const roomId = buildDmRoomId(myId, peer.id);
    const existing = rooms.find((r) => r.id === roomId);
    setActiveRoomId(roomId);
    setShowGroupInfo(false);

    if (!existing) {
      const now = Date.now();
      const newRoom: ChatRoom = {
        id: roomId,
        type: "dm",
        memberIds: [myId, peer.id].sort(),
        createdBy: myId,
        lastMessageText: "",
        lastMessageSenderId: "",
        lastMessageSenderName: "",
        lastMessageAtMs: 0,
        lastMessageExpiresAtMs: 0,
        lastMessageSeenBy: [],
        createdAtMs: now,
        updatedAtMs: now,
      };
      try {
        await setDoc(doc(db, "investorChats", roomId), newRoom, { merge: true });
      } catch (err) {
        console.warn("Could not initialize DM room:", err);
      }
    }
    setTimeout(() => composerInputRef.current?.focus(), 60);
  };

  // Send message inside active thread
  const handleSendMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const cleanText = draftText.trim();
    if (!cleanText || !activeRoomId || !myId || isSending) return;

    setIsSending(true);
    setDraftText("");
    const now = Date.now();
    const msgId = `msg_${now}_${Math.random().toString(36).slice(2, 8)}`;

    const messagePayload: ChatMessage = {
      id: msgId,
      roomId: activeRoomId,
      senderId: myId,
      senderCode: myCode,
      senderName: myName,
      senderPhotoUrl: myPhotoUrl,
      text: cleanText,
      createdAtMs: now,
      expiresAtMs: now + FIVE_HOURS_MS,
      seenBy: [myId],
    };

    try {
      const batch = writeBatch(db);
      batch.set(doc(db, "investorChats", activeRoomId, "messages", msgId), messagePayload);
      batch.update(doc(db, "investorChats", activeRoomId), {
        lastMessageText: cleanText,
        lastMessageSenderId: myId,
        lastMessageSenderName: myName,
        lastMessageAtMs: now,
        lastMessageExpiresAtMs: now + FIVE_HOURS_MS,
        lastMessageSeenBy: [myId],
        updatedAtMs: now,
      });
      await batch.commit();
      triggerSelectionHaptic();
    } catch (err) {
      console.error("Failed to send message:", err);
      setDraftText(cleanText);
      showTempNotice("Could not send message. Please try again.");
    } finally {
      setIsSending(false);
    }
  };

  // Clear mutual seen manually
  const handleManualClearHistory = async () => {
    if (!activeRoomId || activeMessages.length === 0) return;
    triggerSelectionHaptic();
    await deleteMessagesBatch(activeRoomId, activeMessages, true);
    showTempNotice("Chat history cleared.");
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
    if (id === myId) return; // Creator stays admin on creation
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

  const handleToggleGroupAdminRole = async (memberId: string) => {
    if (!activeRoom || activeRoom.type !== "group" || !isGroupAdmin) return;
    const currentAdmins = activeRoom.adminIds && activeRoom.adminIds.length > 0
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
          query(collection(db, "investorChats", activeRoom.id, "messages"), limit(200)),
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

  const existingDmPeerIds = useMemo(() => {
    const set = new Set<string>();
    rooms.forEach((r) => {
      if (r.type === "dm") {
        const peerId = r.memberIds.find((id) => id !== myId);
        if (peerId) set.add(peerId);
      }
    });
    return set;
  }, [rooms, myId]);

  const filteredRooms = useMemo(() => {
    return rooms.filter((room) => {
      if (filterTab === "direct" && room.type !== "dm") return false;
      if (filterTab === "groups" && room.type !== "group") return false;
      if (!normalizedSearch) return true;
      const disp = getRoomDisplay(room);
      return (
        disp.title.toLowerCase().includes(normalizedSearch) ||
        disp.code.toLowerCase().includes(normalizedSearch) ||
        (room.lastMessageText || "").toLowerCase().includes(normalizedSearch)
      );
    });
  }, [rooms, filterTab, normalizedSearch, getRoomDisplay]);

  const directoryPeers = useMemo(() => {
    if (filterTab === "groups") return [];
    return peerInvestors.filter((inv) => {
      // When searching, show all matching investors; otherwise show peers not already in active rooms list
      if (!normalizedSearch && existingDmPeerIds.has(inv.id)) return false;
      if (!normalizedSearch) return true;
      return (
        (inv.name || "").toLowerCase().includes(normalizedSearch) ||
        (inv.investorId || "").toLowerCase().includes(normalizedSearch)
      );
    });
  }, [peerInvestors, filterTab, normalizedSearch, existingDmPeerIds]);

  const activeRoomDisplay = useMemo(
    () => (activeRoom ? getRoomDisplay(activeRoom) : null),
    [activeRoom, getRoomDisplay],
  );

  // If current DM room isn't in `rooms` snapshot yet (just clicked a new peer), derive display from peer list
  const fallbackDmPeer = useMemo(() => {
    if (activeRoom || !activeRoomId || !activeRoomId.startsWith("dm_") || !myId) return null;
    const raw = activeRoomId.slice(3).split("__");
    const peerId = raw.find((id) => id !== myId) || "";
    return investorById.get(peerId) || null;
  }, [activeRoom, activeRoomId, myId, investorById]);

  const headerInfo = activeRoomDisplay || (fallbackDmPeer
    ? {
        title: fallbackDmPeer.name,
        subtitle: `ID: ${fallbackDmPeer.investorId}`,
        photoUrl: fallbackDmPeer.photoUrl || "",
        code: fallbackDmPeer.investorId,
        isGroup: false,
      }
    : null);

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
        {/* LEFT PANE: Chat List + Investor Directory */}
        <section
          className={`${
            activeRoomId ? "hidden md:flex" : "flex"
          } w-full md:w-[330px] lg:w-[360px] shrink-0 flex-col border-r border-[#ECEFF3] dark:border-[#2F3336] bg-white dark:bg-[#000000] min-h-0`}
        >
          {/* List Header */}
          <div className="px-4 pt-3 pb-2.5 border-b border-[#ECEFF3] dark:border-[#2F3336] shrink-0">
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <div>
                <h1 className="text-[16px] font-semibold tracking-tight text-[#111827] dark:text-white">
                  Investor Chat
                </h1>
                <p className="text-[11px] text-[#6B7280] dark:text-[#71767B] flex items-center gap-1 mt-0.5">
                  <Clock className="w-3 h-3 shrink-0" />
                  <span>5h auto-expire · Clears on mutual seen</span>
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

            {/* Search Input */}
            <div className="relative flex items-center bg-[#F4F5F7] dark:bg-[#16181C] border border-[#E5E7EB] dark:border-[#2F3336] rounded-md px-3 min-h-[40px]">
              <Search className="w-4 h-4 text-[#6B7280] dark:text-[#71767B] shrink-0 mr-2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search investors, ID or groups..."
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

          {/* Scrollable Chats & Peer Investors */}
          <div className="flex-1 overflow-y-auto divide-y divide-[#F1F3F6] dark:divide-[#1F2225]">
            {filteredRooms.length > 0 && (
              <div>
                <div className="px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#6B7280] dark:text-[#71767B] bg-[#F9FAFB] dark:bg-[#0B0C0E]">
                  Active Conversations ({filteredRooms.length})
                </div>
                {filteredRooms.map((room) => {
                  const disp = getRoomDisplay(room);
                  const unread = isRoomUnreadForUser(room, myId, nowMs);
                  const isSelected = activeRoomId === room.id;
                  const snippetValid =
                    room.lastMessageText &&
                    (!room.lastMessageExpiresAtMs || room.lastMessageExpiresAtMs > nowMs);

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
                        sizeClass="w-11 h-11"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[14px] font-medium truncate text-[#111827] dark:text-white">
                            {disp.title}
                          </span>
                          <span className="text-[11px] tabular-nums text-[#6B7280] dark:text-[#71767B] shrink-0">
                            {snippetValid && room.lastMessageAtMs
                              ? formatChatTime(room.lastMessageAtMs)
                              : disp.code}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 mt-0.5">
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
                              ? `${room.memberIds.length} members · No active history`
                              : "No active history · Tap to message"}
                          </p>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {snippetValid && room.lastMessageExpiresAtMs && (
                              <span className="text-[10px] tabular-nums text-[#9CA3AF] dark:text-[#71767B]">
                                {formatRemainingTtl(room.lastMessageExpiresAtMs, nowMs)}
                              </span>
                            )}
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
            )}

            {/* Peer Investors Directory */}
            {directoryPeers.length > 0 && (
              <div>
                <div className="px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#6B7280] dark:text-[#71767B] bg-[#F9FAFB] dark:bg-[#0B0C0E]">
                  Verified Investors ({directoryPeers.length})
                </div>
                {directoryPeers.map((peer) => (
                  <button
                    key={peer.id}
                    type="button"
                    onClick={() => handleOpenDmWithInvestor(peer)}
                    className="w-full text-left px-4 py-3 min-h-[60px] flex items-center gap-3 hover:bg-[#F8F9FA] dark:hover:bg-[#0D0F12] transition-colors border-b border-[#F1F3F6] dark:border-[#1D1F23]"
                  >
                    <InvestorAvatar
                      name={peer.name}
                      photoUrl={peer.photoUrl}
                      sizeClass="w-10 h-10"
                    />
                    <div className="flex-1 min-w-0">
                      <p className="text-[14px] font-medium truncate text-[#111827] dark:text-white">
                        {peer.name}
                      </p>
                      <p className="text-[11px] text-[#6B7280] dark:text-[#71767B] truncate">
                        Investor ID: {peer.investorId}
                      </p>
                    </div>
                    <span className="text-[12px] font-medium text-[#387DFF] dark:text-[#1D9BF0] shrink-0">
                      Chat
                    </span>
                  </button>
                ))}
              </div>
            )}

            {roomsLoaded && filteredRooms.length === 0 && directoryPeers.length === 0 && (
              <div className="px-6 py-12 text-center">
                <MessageCircle className="w-8 h-8 mx-auto mb-2.5 text-[#9CA3AF] dark:text-[#52565B]" />
                <p className="text-[14px] font-medium text-[#374151] dark:text-[#E7E9EA]">
                  {filterTab === "groups" ? "No groups yet" : "No investors match your search"}
                </p>
                <p className="text-[12px] text-[#6B7280] dark:text-[#71767B] mt-1">
                  {filterTab === "groups"
                    ? "Create a group to collaborate with multiple investors."
                    : "Try clearing the search box or create a new group chat."}
                </p>
              </div>
            )}
          </div>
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
              <div
                className="flex items-center justify-between gap-2 px-3 md:px-5 pb-3 pt-[max(12px,env(safe-area-inset-top))] md:pt-3 bg-white dark:bg-[#000000] border-b border-[#ECEFF3] dark:border-[#2F3336] shrink-0"
              >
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
                      sizeClass="w-10 h-10"
                    />
                    <div className="min-w-0">
                      <h2 className="text-[15px] font-semibold truncate text-[#111827] dark:text-white leading-tight">
                        {headerInfo.title}
                      </h2>
                      <p className="text-[11px] text-[#6B7280] dark:text-[#71767B] truncate mt-0.5">
                        {headerInfo.isGroup
                          ? `${activeRoom?.memberIds.length || 1} members · 5h history`
                          : `${headerInfo.subtitle} · 5h ephemeral`}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {activeMessages.length > 0 && activeRoom?.type === "dm" && mutualSeenReady && (
                    <button
                      type="button"
                      onClick={handleManualClearHistory}
                      className="min-h-[36px] px-2.5 py-1 rounded-md border border-[#E5E7EB] dark:border-[#2F3336] text-[11px] font-medium text-[#DC2626] dark:text-[#F87171] hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
                    >
                      Clear now
                    </button>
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

              {/* Ephemeral & Mutual-Seen Policy Banner */}
              {statusNotice ? (
                <div className="px-4 py-2 bg-[#EEF4FF] dark:bg-[#16202A] border-b border-[#DBEAFE] dark:border-[#253341] text-[12px] font-medium text-[#1D4ED8] dark:text-[#1D9BF0] flex items-center justify-center shrink-0">
                  {statusNotice}
                </div>
              ) : mutualSeenReady && mutualCountdownSec !== null ? (
                <div className="px-4 py-2 bg-[#FFFBEB] dark:bg-[#1F1A10] border-b border-[#FDE68A] dark:border-[#3D3115] text-[12px] font-medium text-[#92400E] dark:text-[#FBBF24] flex items-center justify-center gap-2 shrink-0">
                  <Clock className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    Seen by both investors · Auto-clearing in {mutualCountdownSec}s
                  </span>
                </div>
              ) : (
                <div className="px-4 py-1.5 bg-[#F4F5F7] dark:bg-[#0D0F12] border-b border-[#ECEFF3] dark:border-[#1D1F23] text-[11px] text-[#6B7280] dark:text-[#71767B] flex items-center justify-center gap-1.5 shrink-0">
                  <Clock className="w-3 h-3 shrink-0" />
                  <span>
                    {headerInfo.isGroup
                      ? "Group messages auto-delete 5 hours after sending"
                      : "Stays up to 5h if unseen · Deletes automatically once both reply & view"}
                  </span>
                </div>
              )}

              {/* Messages Feed */}
              <div className="flex-1 overflow-y-auto px-3 md:px-6 py-4 space-y-2.5 min-h-0">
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
                      {headerInfo.isGroup
                        ? "Send a message to start collaborating. Every message stays for 5 hours before auto-clearing."
                        : "Messages remain visible for 5 hours if unread, and auto-clear after both investors reply and see the thread."}
                    </p>
                  </div>
                ) : (
                  activeMessages.map((msg) => {
                    const isMine = msg.senderId === myId;
                    const seenList = Array.isArray(msg.seenBy) ? msg.seenBy : [];
                    const isSeenByOther = seenList.some((id) => id !== myId);
                    const senderProfile = investorById.get(msg.senderId);
                    const senderDisplayName = senderProfile?.name || msg.senderName || "Investor";

                    return (
                      <div
                        key={msg.id}
                        className={`flex flex-col ${isMine ? "items-end" : "items-start"}`}
                      >
                        {!isMine && headerInfo.isGroup && (
                          <span className="text-[11px] font-medium text-[#6B7280] dark:text-[#71767B] ml-1 mb-0.5">
                            {senderDisplayName}
                            {activeRoom?.adminIds?.includes(msg.senderId) ? " · Admin" : ""}
                          </span>
                        )}
                        <div
                          className={`max-w-[82%] md:max-w-[68%] rounded-2xl px-3.5 py-2.5 text-[14px] leading-relaxed shadow-2xs ${
                            isMine
                              ? "bg-[#387DFF] dark:bg-[#1D9BF0] text-white rounded-br-sm"
                              : "bg-white dark:bg-[#16181C] text-[#111827] dark:text-[#E7E9EA] border border-[#E5E7EB] dark:border-[#2F3336] rounded-bl-sm"
                          }`}
                        >
                          <p className="whitespace-pre-wrap break-words">{msg.text}</p>
                          <div
                            className={`flex items-center justify-end gap-1.5 mt-1 text-[10px] tabular-nums ${
                              isMine ? "text-white/80" : "text-[#6B7280] dark:text-[#71767B]"
                            }`}
                          >
                            <span>{formatRemainingTtl(msg.expiresAtMs, nowMs)}</span>
                            <span>·</span>
                            <span>{formatChatTime(msg.createdAtMs)}</span>
                            {isMine && (
                              isSeenByOther ? (
                                <CheckCheck className="w-3.5 h-3.5 text-white" />
                              ) : (
                                <Check className="w-3.5 h-3.5 text-white/75" />
                              )
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Message Composer */}
              <form
                onSubmit={handleSendMessage}
                className="px-3 md:px-5 py-2.5 bg-white dark:bg-[#000000] border-t border-[#ECEFF3] dark:border-[#2F3336] flex items-center gap-2 shrink-0"
              >
                <div className="flex-1 flex items-center bg-[#F4F5F7] dark:bg-[#16181C] border border-[#E5E7EB] dark:border-[#2F3336] rounded-full px-4 min-h-[44px]">
                  <input
                    ref={composerInputRef}
                    type="text"
                    value={draftText}
                    onChange={(e) => setDraftText(e.target.value)}
                    placeholder={`Message ${headerInfo.title}...`}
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
                Chat privately with any verified investor or create group rooms with dedicated admins. Unread chats stay up to 5 hours, and completed chats clear automatically.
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
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-[12px] font-medium text-[#374151] dark:text-[#9CA3AF]">
                    Add Investors & Choose Admins ({selectedMemberIds.length} selected)
                  </label>
                  <span className="text-[11px] text-[#6B7280] dark:text-[#71767B]">
                    You are Admin by default
                  </span>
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
                  {peerInvestors
                    .filter((inv) => {
                      const q = groupMemberSearch.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        (inv.name || "").toLowerCase().includes(q) ||
                        (inv.investorId || "").toLowerCase().includes(q)
                      );
                    })
                    .map((inv) => {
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
                              sizeClass="w-8 h-8"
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

                  {showAddMembersPanel && (
                    <div className="mb-3 p-2.5 rounded-lg bg-[#F9FAFB] dark:bg-[#0D0F12] border border-[#ECEFF3] dark:border-[#2F3336] space-y-2">
                      <div className="bg-white dark:bg-[#000000] border border-[#E5E7EB] dark:border-[#2F3336] rounded-md px-2.5 min-h-[36px] flex items-center">
                        <Search className="w-3.5 h-3.5 text-[#6B7280] dark:text-[#71767B] mr-2" />
                        <input
                          type="text"
                          value={addMemberSearch}
                          onChange={(e) => setAddMemberSearch(e.target.value)}
                          placeholder="Search verified investor to add..."
                          className="w-full bg-transparent text-[12px] text-[#111827] dark:text-white outline-none border-none p-0"
                        />
                      </div>
                      <div className="max-h-40 overflow-y-auto divide-y divide-[#F1F3F6] dark:divide-[#202327]">
                        {peerInvestors
                          .filter((inv) => !activeRoom.memberIds.includes(inv.id))
                          .filter((inv) => {
                            const q = addMemberSearch.trim().toLowerCase();
                            if (!q) return true;
                            return (
                              (inv.name || "").toLowerCase().includes(q) ||
                              (inv.investorId || "").toLowerCase().includes(q)
                            );
                          })
                          .map((inv) => (
                            <div
                              key={inv.id}
                              className="py-2 flex items-center justify-between gap-2"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <InvestorAvatar
                                  name={inv.name}
                                  photoUrl={inv.photoUrl}
                                  sizeClass="w-7 h-7"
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
                  )}
                </div>
              )}

              {/* Current Members & Admin Assignments */}
              <div className="border border-[#ECEFF3] dark:border-[#2F3336] rounded-lg divide-y divide-[#F1F3F6] dark:divide-[#202327]">
                {activeRoom.memberIds.map((memberId) => {
                  const inv = investorById.get(memberId);
                  const memberName = memberId === myId ? `${myName} (You)` : inv?.name || "Investor";
                  const memberCode = inv?.investorId || (memberId === myId ? myCode : "");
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
                          sizeClass="w-9 h-9"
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
                          {memberCode && (
                            <p className="text-[11px] text-[#6B7280] dark:text-[#71767B]">
                              ID: {memberCode}
                            </p>
                          )}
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

              {/* Leave / Delete Group Footer Actions */}
              <div className="pt-1 pb-[env(safe-area-inset-bottom)] flex flex-col gap-2">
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
    </div>
  );
}
