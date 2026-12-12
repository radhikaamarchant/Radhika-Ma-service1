import { ChatMessage, ChatRoom, Investor, InvestorPresence } from "../types";

export const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
export const MUTUAL_SEEN_GRACE_MS = 12000;
export const PRESENCE_HEARTBEAT_MS = 90000;
export const PRESENCE_STALE_MS = 3 * 60 * 1000;

export function isInvestorOnline(
  presence: Partial<InvestorPresence> | undefined | null,
  nowMs: number = Date.now(),
): boolean {
  if (!presence || !presence.isOnline || !presence.lastActiveMs) return false;
  return nowMs - presence.lastActiveMs <= PRESENCE_STALE_MS;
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

export function isMessageExpired(
  msg: Pick<ChatMessage, "expiresAtMs">,
  nowMs: number = Date.now(),
  roomType: "dm" | "group" = "dm",
): boolean {
  // Group chats are persistent — no auto-expiry; users delete manually
  if (roomType === "group") return false;
  if (!msg.expiresAtMs || msg.expiresAtMs <= 0) return false;
  return msg.expiresAtMs <= nowMs;
}

export function partitionMessagesByExpiry(
  messages: ChatMessage[],
  nowMs: number = Date.now(),
  roomType: "dm" | "group" = "dm",
): { active: ChatMessage[]; expired: ChatMessage[] } {
  if (roomType === "group") {
    return { active: messages, expired: [] };
  }
  const active: ChatMessage[] = [];
  const expired: ChatMessage[] = [];
  for (const msg of messages) {
    if (isMessageExpired(msg, nowMs, roomType)) {
      expired.push(msg);
    } else {
      active.push(msg);
    }
  }
  return { active, expired };
}

/**
 * Returns true when a 1-on-1 DM room has active messages from BOTH participants
 * and EVERY active message has been seen by BOTH participants.
 * Never triggers for group chats.
 */
export function shouldAutoClearDmHistory(
  room: Pick<ChatRoom, "type" | "memberIds"> | null | undefined,
  activeMessages: ChatMessage[],
): boolean {
  if (!room || room.type !== "dm") return false;
  if (!Array.isArray(room.memberIds) || room.memberIds.length !== 2) return false;
  if (activeMessages.length === 0) return false;

  const [memberA, memberB] = room.memberIds;
  if (!memberA || !memberB || memberA === memberB) return false;

  let hasMemberASent = false;
  let hasMemberBSent = false;

  for (const msg of activeMessages) {
    if (msg.senderId === memberA) hasMemberASent = true;
    if (msg.senderId === memberB) hasMemberBSent = true;

    const seen = Array.isArray(msg.seenBy) ? msg.seenBy : [];
    const seenByA = seen.includes(memberA) || msg.senderId === memberA;
    const seenByB = seen.includes(memberB) || msg.senderId === memberB;
    if (!seenByA || !seenByB) {
      return false;
    }
  }

  return hasMemberASent && hasMemberBSent;
}

export function formatRemainingTtl(expiresAtMs?: number, nowMs: number = Date.now()): string {
  if (!expiresAtMs || expiresAtMs <= 0) return "";
  const diff = Math.max(0, expiresAtMs - nowMs);
  if (diff <= 0) return "Expired";
  const totalMinutes = Math.ceil(diff / 60000);
  if (totalMinutes < 60) {
    return `${totalMinutes}m left`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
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
  nowMs: number = Date.now(),
): boolean {
  if (!myId || !room.lastMessageText || !room.lastMessageAtMs) return false;
  if (room.type !== "group" && room.lastMessageExpiresAtMs && room.lastMessageExpiresAtMs <= nowMs) {
    return false;
  }
  if (room.lastMessageSenderId === myId) return false;
  const seen = Array.isArray(room.lastMessageSeenBy) ? room.lastMessageSeenBy : [];
  return !seen.includes(myId);
}

export function computeUnreadRoomCount(
  rooms: ChatRoom[],
  myId: string,
  nowMs: number = Date.now(),
): number {
  if (!myId) return 0;
  let count = 0;
  for (const room of rooms) {
    if (isRoomUnreadForUser(room, myId, nowMs)) count += 1;
  }
  return count;
}
