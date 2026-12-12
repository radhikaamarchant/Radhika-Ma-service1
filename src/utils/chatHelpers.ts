import { ChatMessage, ChatRoom } from "../types";

export const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
export const MUTUAL_SEEN_GRACE_MS = 12000;

export function buildDmRoomId(idA: string, idB: string): string {
  const pair = [String(idA || "").trim(), String(idB || "").trim()].sort();
  return `dm_${pair[0]}__${pair[1]}`;
}

export function isMessageExpired(
  msg: Pick<ChatMessage, "expiresAtMs">,
  nowMs: number = Date.now(),
): boolean {
  return !msg.expiresAtMs || msg.expiresAtMs <= nowMs;
}

export function partitionMessagesByExpiry(
  messages: ChatMessage[],
  nowMs: number = Date.now(),
): { active: ChatMessage[]; expired: ChatMessage[] } {
  const active: ChatMessage[] = [];
  const expired: ChatMessage[] = [];
  for (const msg of messages) {
    if (isMessageExpired(msg, nowMs)) {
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
 * If User A sent a message and User B has NOT seen it yet, this returns false.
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

export function formatRemainingTtl(expiresAtMs: number, nowMs: number = Date.now()): string {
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
  if (room.lastMessageExpiresAtMs && room.lastMessageExpiresAtMs <= nowMs) return false;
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
