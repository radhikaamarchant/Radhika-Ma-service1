import { collection, doc, getDoc, getDocs, limit, query, where } from "firebase/firestore";
import { db } from "./firebase";
import { AppUser, Business, Investor } from "../types";
import { chunkArray, normalizeAdminAccountUser } from "./roleAccess";

const ROLE_SESSION_STORAGE_KEY = "loggedInRoleSession";

export type LoginResolution =
  | { kind: "admin"; userId: "admin"; requiresAppCode: true }
  | { kind: "user_account"; user: AppUser; userId: string; requiresAppCode: boolean }
  | { kind: "business_owner"; user: AppUser; userId: string; requiresAppCode: false }
  | { kind: "investor"; user: AppUser; userId: string; requiresAppCode: false }
  | { kind: "invalid" };

export function saveRoleSession(user: AppUser | null | undefined) {
  if (!user) return;
  try {
    const isEntitySession =
      typeof user.id === "string" &&
      (user.id.startsWith("biz_") || user.id.startsWith("inv_")) &&
      (user.role === "BUSINESS_OWNER" || user.role === "INVESTOR");
    if (isEntitySession) {
      localStorage.setItem(ROLE_SESSION_STORAGE_KEY, JSON.stringify(user));
    } else {
      localStorage.removeItem(ROLE_SESSION_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function getSavedRoleSession(): AppUser | null {
  try {
    const raw = localStorage.getItem(ROLE_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AppUser;
    if (
      parsed &&
      typeof parsed.id === "string" &&
      (parsed.id.startsWith("biz_") || parsed.id.startsWith("inv_")) &&
      (parsed.role === "BUSINESS_OWNER" || parsed.role === "INVESTOR")
    ) {
      return parsed;
    }
    localStorage.removeItem(ROLE_SESSION_STORAGE_KEY);
    return null;
  } catch {
    return null;
  }
}

export function clearRoleSession() {
  try {
    localStorage.removeItem("loggedInUserId");
    localStorage.removeItem("lastLoginTime");
    localStorage.removeItem(ROLE_SESSION_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

function normalizeTrimmedString(val: unknown): string {
  if (val === null || val === undefined) return "";
  return String(val).trim();
}

function buildIdVariants(cleanId: string): (string | number)[] {
  const trimmed = cleanId.trim();
  if (!trimmed) return [];
  const noHash = trimmed.replace(/^#+/, "").trim();
  const upper = noHash.toUpperCase();
  const lower = noHash.toLowerCase();
  const variants = new Set<string | number>([trimmed, noHash, upper, lower]);

  if (/^\d+$/.test(noHash)) {
    const numVal = Number(noHash);
    if (Number.isSafeInteger(numVal)) {
      variants.add(numVal);
    }
    variants.add(`INV${noHash}`);
    variants.add(`inv${noHash}`);
    variants.add(`INV-${noHash}`);
    variants.add(`BIZ${noHash}`);
    variants.add(`BUS${noHash}`);
  } else {
    const strippedPrefix = upper.replace(/^(INV|BIZ|BUS)[-_]?/, "");
    if (strippedPrefix && strippedPrefix !== upper && /^\d+$/.test(strippedPrefix)) {
      variants.add(strippedPrefix);
      const numVal = Number(strippedPrefix);
      if (Number.isSafeInteger(numVal)) {
        variants.add(numVal);
      }
    }
  }

  return Array.from(variants).filter((v) => v !== "");
}

function matchesEnteredId(docId: string, data: Record<string, any>, cleanId: string): boolean {
  const trimmedInput = cleanId.trim();
  if (!trimmedInput) return false;
  const noHashInput = trimmedInput.replace(/^#+/, "").trim();
  const upperInput = noHashInput.toUpperCase();
  const isDigitsInput = /^\d+$/.test(noHashInput);
  const numericInput = isDigitsInput ? Number(noHashInput) : null;

  const candidateFields = [
    docId,
    data?.id,
    data?.investorId,
    data?.businessId,
    data?.code,
  ];

  for (const rawField of candidateFields) {
    if (rawField === null || rawField === undefined) continue;
    const fieldStr = String(rawField).trim();
    if (!fieldStr) continue;
    const fieldNoHash = fieldStr.replace(/^#+/, "").trim();
    const fieldUpper = fieldNoHash.toUpperCase();

    if (fieldStr === trimmedInput || fieldNoHash === noHashInput || fieldUpper === upperInput) {
      return true;
    }

    if (numericInput !== null) {
      if (typeof rawField === "number" && rawField === numericInput) {
        return true;
      }
      if (/^\d+$/.test(fieldNoHash) && Number(fieldNoHash) === numericInput) {
        return true;
      }
      if (
        fieldUpper === `INV${noHashInput}` ||
        fieldUpper === `INV-${noHashInput}` ||
        fieldUpper === `BIZ${noHashInput}` ||
        fieldUpper === `BUS${noHashInput}`
      ) {
        return true;
      }
    } else {
      const strippedInputDigits = upperInput.replace(/^(INV|BIZ|BUS)[-_]?/, "");
      if (
        strippedInputDigits &&
        /^\d+$/.test(strippedInputDigits) &&
        /^\d+$/.test(fieldNoHash) &&
        Number(fieldNoHash) === Number(strippedInputDigits)
      ) {
        return true;
      }
    }
  }

  return false;
}

function matchesEnteredIfsc(data: Record<string, any>, upperIfsc: string): boolean {
  if (!upperIfsc) return false;
  const candidateIfscs = [
    data?.ifsc,
    data?.ifscCode,
    data?.bankIfsc,
    data?.bankDetails?.ifsc,
    data?.bankDetails?.ifscCode,
    data?.bankDetails?.bankIfsc,
  ];

  return candidateIfscs.some((val) => {
    if (val === null || val === undefined) return false;
    const normalized = String(val).trim().toUpperCase();
    return normalized.length > 0 && normalized === upperIfsc;
  });
}

function extractNormalizedIfscs(data: Record<string, any>): string[] {
  const candidates = [
    data?.ifsc,
    data?.ifscCode,
    data?.bankIfsc,
    data?.bankDetails?.ifsc,
    data?.bankDetails?.ifscCode,
    data?.bankDetails?.bankIfsc,
  ];
  return Array.from(
    new Set(
      candidates
        .filter((v) => v !== null && v !== undefined)
        .map((v) => String(v).trim().toUpperCase())
        .filter(Boolean)
    )
  );
}

function normalizeAccountNo(val: unknown): string {
  if (val === null || val === undefined) return "";
  return String(val).replace(/[\s-]+/g, "").trim().toUpperCase();
}

function normalizePersonName(val: unknown): string {
  if (val === null || val === undefined) return "";
  return String(val).replace(/\s+/g, " ").trim().toUpperCase();
}

function extractNormalizedAccounts(data: Record<string, any>): string[] {
  const candidates = [data?.accountNumber, data?.bankDetails?.accountNumber];
  return Array.from(
    new Set(candidates.map(normalizeAccountNo).filter(Boolean))
  );
}

async function findLinkedPeerProfile(params: {
  peerCollection: "investors" | "businesses";
  sourceData: Record<string, any>;
  sourceRole: "BUSINESS_OWNER" | "INVESTOR";
}): Promise<{
  linkedId: string;
  linkedIds: string[];
  linkedCode: string;
} | null> {
  const { peerCollection, sourceData, sourceRole } = params;
  const sourceIfscs = extractNormalizedIfscs(sourceData);
  if (sourceIfscs.length === 0) return null;

  const sourceAccounts = extractNormalizedAccounts(sourceData);
  const sourceNames = Array.from(
    new Set(
      (sourceRole === "BUSINESS_OWNER"
        ? [sourceData?.ownerName, sourceData?.bankDetails?.accountHolderName]
        : [sourceData?.name, sourceData?.bankDetails?.accountHolderName]
      )
        .map(normalizePersonName)
        .filter(Boolean)
    )
  );

  try {
    const peerSnap = await getDocs(query(collection(db, peerCollection), limit(1000)));
    for (const d of peerSnap.docs) {
      const peer = d.data() as Record<string, any>;
      const peerIfscs = extractNormalizedIfscs(peer);
      const sharesIfsc = sourceIfscs.some((code) => peerIfscs.includes(code));
      if (!sharesIfsc) continue;

      const peerAccounts = extractNormalizedAccounts(peer);
      const sharesAccount =
        sourceAccounts.length > 0 &&
        peerAccounts.length > 0 &&
        sourceAccounts.some((acc) => peerAccounts.includes(acc));

      const peerNames = Array.from(
        new Set(
          (peerCollection === "investors"
            ? [peer?.name, peer?.bankDetails?.accountHolderName]
            : [peer?.ownerName, peer?.bankDetails?.accountHolderName]
          )
            .map(normalizePersonName)
            .filter(Boolean)
        )
      );
      const sharesName =
        sourceNames.length > 0 &&
        peerNames.length > 0 &&
        sourceNames.some((n) => peerNames.includes(n));

      if (sharesAccount || sharesName) {
        const peerCode =
          normalizeTrimmedString(
            peerCollection === "investors" ? peer.investorId : peer.businessId
          ) ||
          normalizeTrimmedString(peer.code) ||
          d.id;
        const linkedIds = Array.from(
          new Set([d.id, normalizeTrimmedString(peer.id), peerCode].filter(Boolean))
        );
        return {
          linkedId: d.id,
          linkedIds,
          linkedCode: peerCode,
        };
      }
    }
  } catch (err) {
    console.warn(`Auto-link ${peerCollection} check failed:`, err);
  }

  return null;
}

async function findMatchingInFirestoreCollection<T extends Record<string, any>>(params: {
  collectionName: "businesses" | "investors";
  primaryCodeField: "businessId" | "investorId";
  cleanId: string;
  upperIfsc: string;
}): Promise<{ docId: string; data: T } | null> {
  const { collectionName, primaryCodeField, cleanId, upperIfsc } = params;
  if (!cleanId || !upperIfsc) return null;

  const variants = buildIdVariants(cleanId);
  const fieldsToQuery = [primaryCodeField, "id", "code"];
  const candidates = new Map<string, { docId: string; data: T }>();

  // 1. Targeted Firestore queries across primary ID field, id, and code (both string and numeric variants)
  const variantChunks = chunkArray(variants, 10);
  for (const field of fieldsToQuery) {
    for (const chunk of variantChunks) {
      if (chunk.length === 0) continue;
      try {
        const snap = await getDocs(
          query(collection(db, collectionName), where(field, "in", chunk), limit(20))
        );
        snap.docs.forEach((d) => {
          const raw = d.data() as T;
          candidates.set(d.id, {
            docId: d.id,
            data: { ...raw, id: normalizeTrimmedString(raw.id) || d.id },
          });
        });
      } catch (err) {
        console.warn(`${collectionName} ${field} lookup failed:`, err);
      }
    }
  }

  // 2. Direct Firestore document ID lookup
  const stringDocIds = Array.from(
    new Set(variants.filter((v): v is string => typeof v === "string" && !v.includes("/")))
  );
  for (const docIdCandidate of stringDocIds.slice(0, 4)) {
    try {
      const directDoc = await getDoc(doc(db, collectionName, docIdCandidate));
      if (directDoc.exists()) {
        const raw = directDoc.data() as T;
        candidates.set(directDoc.id, {
          docId: directDoc.id,
          data: { ...raw, id: normalizeTrimmedString(raw.id) || directDoc.id },
        });
      }
    } catch {
      // Ignore direct doc miss
    }
  }

  for (const entry of candidates.values()) {
    if (
      matchesEnteredId(entry.docId, entry.data, cleanId) &&
      matchesEnteredIfsc(entry.data, upperIfsc)
    ) {
      return entry;
    }
  }

  // 3. Direct Firestore collection fallback check (handles trimmed whitespace, mixed-case IDs, or non-standard prefixes)
  try {
    const fallbackSnap = await getDocs(query(collection(db, collectionName), limit(1000)));
    for (const d of fallbackSnap.docs) {
      const raw = d.data() as T;
      if (matchesEnteredId(d.id, raw, cleanId) && matchesEnteredIfsc(raw, upperIfsc)) {
        return {
          docId: d.id,
          data: { ...raw, id: normalizeTrimmedString(raw.id) || d.id },
        };
      }
    }
  } catch (err) {
    console.warn(`${collectionName} collection scan failed:`, err);
  }

  return null;
}

export async function authenticatePortalLogin(params: {
  identifier: string;
  secret: string;
  users: AppUser[];
}): Promise<LoginResolution> {
  const cleanId = (params.identifier || "").trim();
  const rawSecret = params.secret || "";
  const upperIfsc = rawSecret.trim().toUpperCase();

  if (!cleanId || !upperIfsc) {
    return { kind: "invalid" };
  }

  // 1. Preserve exact existing Admin login (100% untouched)
  if (cleanId === "admin" && rawSecret === "admin") {
    return { kind: "admin", userId: "admin", requiresAppCode: true };
  }

  // 2. Preserve existing user-collection account login (always ADMIN/CEO/EMPLOYEE, never INVESTOR)
  const lowerCleanId = cleanId.toLowerCase();
  const matchesAdminUserDoc = (u: AppUser) => {
    const uid = String(u.userId || "").trim().toLowerCase();
    const email = String(u.email || "").trim().toLowerCase();
    const docId = String(u.id || "").trim().toLowerCase();
    return (
      (uid === lowerCleanId || email === lowerCleanId || docId === lowerCleanId) &&
      u.password === rawSecret
    );
  };

  let matchedUser = params.users.find(matchesAdminUserDoc);
  if (!matchedUser) {
    try {
      const usersSnap = await getDocs(query(collection(db, "users"), limit(500)));
      for (const d of usersSnap.docs) {
        const raw = d.data() as AppUser;
        const candidate: AppUser = { ...raw, id: normalizeTrimmedString(raw.id) || d.id };
        if (matchesAdminUserDoc(candidate)) {
          matchedUser = candidate;
          break;
        }
      }
    } catch (err) {
      console.warn("Users collection lookup failed:", err);
    }
  }

  if (matchedUser) {
    const normalizedAdmin = normalizeAdminAccountUser(matchedUser);
    return {
      kind: "user_account",
      user: normalizedAdmin,
      userId: normalizedAdmin.id || normalizedAdmin.userId || cleanId,
      requiresAppCode: true,
    };
  }

  // 3. Business Owner login: Direct Firestore check (ID Number + Bank IFSC Code)
  const matchedBusiness = await findMatchingInFirestoreCollection<Business>({
    collectionName: "businesses",
    primaryCodeField: "businessId",
    cleanId,
    upperIfsc,
  });
  if (matchedBusiness) {
    const biz = matchedBusiness.data;
    const bizCode =
      normalizeTrimmedString(biz.businessId) ||
      normalizeTrimmedString((biz as any).code) ||
      matchedBusiness.docId;
    const linkedIds = Array.from(
      new Set([matchedBusiness.docId, normalizeTrimmedString(biz.id), bizCode].filter(Boolean))
    );
    const peerInvestor = await findLinkedPeerProfile({
      peerCollection: "investors",
      sourceData: biz,
      sourceRole: "BUSINESS_OWNER",
    });

    const bizUser: AppUser = {
      id: `biz_${matchedBusiness.docId}`,
      userId: bizCode,
      name: biz.ownerName || biz.name || bizCode,
      shortName: biz.shortName,
      photoUrl: biz.photoUrl,
      email: "",
      role: "BUSINESS_OWNER",
      linkedBusinessId: matchedBusiness.docId,
      linkedBusinessIds: linkedIds,
      linkedBusinessCode: bizCode,
      ...(peerInvestor
        ? {
            linkedInvestorId: peerInvestor.linkedId,
            linkedInvestorIds: peerInvestor.linkedIds,
            linkedInvestorCode: peerInvestor.linkedCode,
          }
        : {}),
      isActive: true,
    };
    return {
      kind: "business_owner",
      user: bizUser,
      userId: bizUser.id,
      requiresAppCode: false,
    };
  }

  // 4. Investor login: Direct Firestore check (ID Number + Bank IFSC Code)
  const matchedInvestor = await findMatchingInFirestoreCollection<Investor>({
    collectionName: "investors",
    primaryCodeField: "investorId",
    cleanId,
    upperIfsc,
  });
  if (matchedInvestor) {
    const inv = matchedInvestor.data;
    const invCode =
      normalizeTrimmedString(inv.investorId) ||
      normalizeTrimmedString((inv as any).code) ||
      matchedInvestor.docId;
    const linkedIds = Array.from(
      new Set([matchedInvestor.docId, normalizeTrimmedString(inv.id), invCode].filter(Boolean))
    );
    const peerBusiness = await findLinkedPeerProfile({
      peerCollection: "businesses",
      sourceData: inv,
      sourceRole: "INVESTOR",
    });
    const invUser: AppUser = {
      id: `inv_${matchedInvestor.docId}`,
      userId: invCode,
      name: inv.name || invCode,
      shortName: inv.shortName,
      photoUrl: inv.photoUrl,
      email: "",
      role: "INVESTOR",
      linkedInvestorId: matchedInvestor.docId,
      linkedInvestorIds: linkedIds,
      linkedInvestorCode: invCode,
      ...(peerBusiness
        ? {
            linkedBusinessId: peerBusiness.linkedId,
            linkedBusinessIds: peerBusiness.linkedIds,
            linkedBusinessCode: peerBusiness.linkedCode,
          }
        : {}),
      isActive: true,
    };
    return {
      kind: "investor",
      user: invUser,
      userId: invUser.id,
      requiresAppCode: false,
    };
  }

  return { kind: "invalid" };
}

export async function verifySecondaryAccount(params: {
  targetRole: "INVESTOR" | "BUSINESS_OWNER";
  identifier: string;
  ifsc: string;
}): Promise<
  | {
      matched: true;
      targetRole: "INVESTOR" | "BUSINESS_OWNER";
      linkedId: string;
      linkedIds: string[];
      linkedCode: string;
      displayName: string;
    }
  | { matched: false }
> {
  const cleanId = (params.identifier || "").trim();
  const upperIfsc = (params.ifsc || "").trim().toUpperCase();
  if (!cleanId || !upperIfsc) return { matched: false };

  if (params.targetRole === "INVESTOR") {
    const found = await findMatchingInFirestoreCollection<Investor>({
      collectionName: "investors",
      primaryCodeField: "investorId",
      cleanId,
      upperIfsc,
    });
    if (!found) return { matched: false };
    const inv = found.data;
    const invCode =
      normalizeTrimmedString(inv.investorId) ||
      normalizeTrimmedString((inv as any).code) ||
      found.docId;
    const linkedIds = Array.from(
      new Set([found.docId, normalizeTrimmedString(inv.id), invCode].filter(Boolean))
    );
    return {
      matched: true,
      targetRole: "INVESTOR",
      linkedId: found.docId,
      linkedIds,
      linkedCode: invCode,
      displayName: inv.name || invCode,
    };
  }

  const found = await findMatchingInFirestoreCollection<Business>({
    collectionName: "businesses",
    primaryCodeField: "businessId",
    cleanId,
    upperIfsc,
  });
  if (!found) return { matched: false };
  const biz = found.data;
  const bizCode =
    normalizeTrimmedString(biz.businessId) ||
    normalizeTrimmedString((biz as any).code) ||
    found.docId;
  const linkedIds = Array.from(
    new Set([found.docId, normalizeTrimmedString(biz.id), bizCode].filter(Boolean))
  );
  return {
    matched: true,
    targetRole: "BUSINESS_OWNER",
    linkedId: found.docId,
    linkedIds,
    linkedCode: bizCode,
    displayName: biz.name || biz.ownerName || bizCode,
  };
}
