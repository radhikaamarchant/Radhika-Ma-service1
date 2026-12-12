import { ChatMessage, ChatRoom, Investor, InvestorPresence } from "../types";

export const ONLINE_OFFLINE_GRACE_MS = 30 * 1000;
export const PRESENCE_HEARTBEAT_MS = 120000;
export const PRESENCE_STALE_MS = 3 * 60 * 1000;
export const TYPING_TTL_MS = 7000;

export function isInvestorOnline(
  presence: Partial<InvestorPresence> | undefined | null,
  nowMs: number = Date.now(),
): boolean {
  if (!presence || !presence.lastActiveMs) return false;
  if (presence.isOnline === true) {
    return nowMs - presence.lastActiveMs <= PRESENCE_STALE_MS;
  }
  // Keep green Online indicator visible for 30s after the user closes/leaves
  return nowMs - presence.lastActiveMs <= ONLINE_OFFLINE_GRACE_MS;
}

export function formatLastSeen(
  lastActiveMs?: number,
  nowMs: number = Date.now(),
): string {
  if (!lastActiveMs || lastActiveMs <= 0) return "";
  const diffMs = Math.max(0, nowMs - lastActiveMs);
  if (diffMs < 60 * 1000) return "Last seen just now";
  const diffMins = Math.floor(diffMs / 60000);
  if (diffMins < 60) return `Last seen ${diffMins}m ago`;

  try {
    const target = new Date(lastActiveMs);
    const current = new Date(nowMs);
    const timeStr = target.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });

    const isSameDay =
      target.getFullYear() === current.getFullYear() &&
      target.getMonth() === current.getMonth() &&
      target.getDate() === current.getDate();
    if (isSameDay) return `Last seen today, ${timeStr}`;

    const yesterday = new Date(current);
    yesterday.setDate(current.getDate() - 1);
    const isYesterday =
      target.getFullYear() === yesterday.getFullYear() &&
      target.getMonth() === yesterday.getMonth() &&
      target.getDate() === yesterday.getDate();
    if (isYesterday) return `Last seen yesterday, ${timeStr}`;

    const dateStr = target.toLocaleDateString("en-IN", {
      day: "2-digit",
      month: "short",
    });
    return `Last seen ${dateStr}, ${timeStr}`;
  } catch {
    return "";
  }
}

export function getActiveTypingMembers(
  room: Pick<ChatRoom, "typingByMember"> | null | undefined,
  myId: string,
  nowMs: number = Date.now(),
): Array<{ id: string; name: string; untilMs: number }> {
  const map = room?.typingByMember;
  if (!map || typeof map !== "object") return [];
  const active: Array<{ id: string; name: string; untilMs: number }> = [];
  for (const [memberId, info] of Object.entries(map)) {
    if (!memberId || memberId === myId || !info) continue;
    const untilMs = Number(info.untilMs || 0);
    if (untilMs > nowMs) {
      active.push({
        id: memberId,
        name: String(info.name || "Investor").trim() || "Investor",
        untilMs,
      });
    }
  }
  return active;
}

/**
 * Extracts a standalone slash-ID command such as `/482910`, `/id 482910`, `/id:482910`, or `/#482910`.
 */
export function parseSlashIdCommand(rawInput: string): string | null {
  const trimmed = String(rawInput || "").trim();
  if (!trimmed.startsWith("/")) return null;
  const match = trimmed.match(/^\/(?:id\b[\s:=]*)?(?:#|inv[-_]?)?([a-z0-9_-]{2,})$/i);
  if (!match) return null;
  return match[1].trim();
}

/**
 * Extracts all inline `/<id>` or `/id <id>` tokens from a chat message.
 */
export function extractInlineSlashIds(text: string): string[] {
  const raw = String(text || "");
  if (!raw.includes("/")) return [];
  const results = new Set<string>();
  const regex = /(?:^|\s)\/(?:id\b[\s:=]*)?(?:#|inv[-_]?)?(\d{3,10}|[a-z0-9_-]{4,})\b/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw)) !== null) {
    if (match[1]) {
      results.add(match[1].trim());
    }
  }
  return Array.from(results);
}

/**
 * Resolves an investor from a parsed slash token (matches 6-digit investorId, code, or Firestore doc id).
 */
export function findInvestorBySlashToken(
  token: string,
  investors: Investor[],
): Investor | null {
  const clean = String(token || "").trim().toLowerCase();
  if (!clean) return null;
  const stripped = clean.replace(/^(#|inv[-_]?)+/i, "");

  return (
    investors.find((inv) => {
      const code = String(inv.investorId ?? (inv as any).code ?? "").trim().toLowerCase();
      const docId = String(inv.id || "").trim().toLowerCase();
      const strippedCode = code.replace(/^(#|inv[-_]?)+/i, "");
      return (
        code === clean ||
        (stripped && code === stripped) ||
        (stripped && strippedCode === stripped) ||
        docId === clean
      );
    }) || null
  );
}

export function matchesInvestorSearch(inv: Partial<Investor>, rawQuery: string): boolean {
  const slashToken = parseSlashIdCommand(rawQuery);
  const cleanQuery = (slashToken || String(rawQuery || ""))
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
  if (!cleanQuery) return true;

  const strippedCodeQuery = cleanQuery.replace(/^(#|inv[-_]?)+/i, "");
  const fields = [
    inv.name,
    inv.shortName,
    inv.investorId,
    (inv as any).code,
    inv.id,
    inv.bankDetails?.accountHolderName,
    inv.bankDetails?.bankName,
  ]
    .filter((v) => v !== null && v !== undefined)
    .map((v) => String(v).trim().toLowerCase())
    .filter(Boolean);

  if (fields.some((f) => f.includes(cleanQuery))) return true;
  if (strippedCodeQuery && fields.some((f) => f.includes(strippedCodeQuery))) return true;

  const tokens = cleanQuery.split(" ").filter(Boolean);
  if (tokens.length > 1) {
    const combined = fields.join(" ");
    return tokens.every((t) => combined.includes(t));
  }

  return false;
}

export function buildDmRoomId(idA: string, idB: string): string {
  const pair = [String(idA || "").trim(), String(idB || "").trim()].sort();
  return `dm_${pair[0]}__${pair[1]}`;
}

/**
 * Checks whether a member has seen a specific message via either room-level
 * lastReadAtByMember timestamp or legacy per-message seenBy array.
 */
export function hasMemberSeenMessage(
  msg: Pick<ChatMessage, "senderId" | "createdAtMs" | "seenBy">,
  memberId: string,
  room?: Pick<ChatRoom, "lastReadAtByMember"> | null,
): boolean {
  if (!memberId) return false;
  if (msg.senderId === memberId) return true;
  const roomReadAt = Number(room?.lastReadAtByMember?.[memberId] || 0);
  if (roomReadAt > 0 && roomReadAt >= Number(msg.createdAtMs || 0)) {
    return true;
  }
  return Array.isArray(msg.seenBy) && msg.seenBy.includes(memberId);
}

export function formatChatTime(tsMs?: number): string {
  if (!tsMs) return "";
  try {
    return new Date(tsMs).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export function isRoomUnreadForUser(
  room: ChatRoom,
  myId: string,
): boolean {
  if (!myId || !room.lastMessageText || !room.lastMessageAtMs) return false;
  if (room.lastMessageSenderId === myId) return false;
  const roomReadAt = Number(room.lastReadAtByMember?.[myId] || 0);
  if (roomReadAt >= room.lastMessageAtMs) return false;
  const seen = Array.isArray(room.lastMessageSeenBy) ? room.lastMessageSeenBy : [];
  return !seen.includes(myId);
}

export function computeUnreadRoomCount(
  rooms: ChatRoom[],
  myId: string,
): number {
  if (!myId) return 0;
  let count = 0;
  for (const room of rooms) {
    if (isRoomUnreadForUser(room, myId)) count += 1;
  }
  return count;
}
