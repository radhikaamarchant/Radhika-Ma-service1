import { collection, doc, getDoc, getDocs, limit, query, where } from "firebase/firestore";
import { db } from "./firebase";
import { AppUser, Business, Investor } from "../types";
import { chunkArray, normalizeAdminAccountUser } from "./roleAccess";

const ROLE_SESSION_STORAGE_KEY = "loggedInRoleSession";

export type LoginResolution =
  | { kind: "admin"; userId: "admin"; requiresAppCode: true }
  | { kind: "requires_password"; userId: string }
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

function buildPrimaryLookupValues(cleanId: string): {
  noHash: string;
  upper: string;
  stripped: string;
  values: (string | number)[];
  invOnly: boolean;
  bizOnly: boolean;
} {
  const trimmed = cleanId.trim();
  const noHash = trimmed.replace(/^#+/, "").trim();
  const upper = noHash.toUpperCase();
  const invOnly = /^INV[-_]?\d+/i.test(upper);
  const bizOnly = /^(BIZ|BUS)[-_]?\d+/i.test(upper);
  const stripped = upper.replace(/^(INV|BIZ|BUS)[-_]?/, "");

  const set = new Set<string | number>();
  if (noHash) set.add(noHash);
  if (stripped) set.add(stripped);
  if (/^\d+$/.test(stripped)) {
    const numVal = Number(stripped);
    if (Number.isSafeInteger(numVal)) {
      set.add(numVal);
    }
  }
  if (!invOnly && !bizOnly && upper !== noHash) {
    set.add(upper);
  }

  return {
    noHash,
    upper,
    stripped,
    values: Array.from(set),
    invOnly,
    bizOnly,
  };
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

  if (sourceAccounts.length === 0 && sourceNames.length === 0) return null;

  try {
    // Single targeted query on canonical bankDetails.ifscCode field (max 10 docs, never multi-field scan)
    const snap = await getDocs(
      query(
        collection(db, peerCollection),
        where("bankDetails.ifscCode", "in", sourceIfscs.slice(0, 10)),
        limit(10)
      )
    );

    for (const d of snap.docs) {
      const peer = d.data() as Record<string, any>;
      const peerIfscs = extractNormalizedIfscs(peer);
      if (!sourceIfscs.some((code) => peerIfscs.includes(code))) continue;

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
    console.warn(`Auto-link ${peerCollection} check warning:`, err);
  }

  return null;
}

async function querySingleMatchByField<T extends Record<string, any>>(
  collectionName: "businesses" | "investors",
  fieldName: string,
  values: (string | number)[],
  cleanId: string
): Promise<{ docId: string; data: T } | null> {
  if (values.length === 0) return null;
  for (const chunk of chunkArray(values, 10)) {
    try {
      const snap = await getDocs(
        query(collection(db, collectionName), where(fieldName, "in", chunk), limit(3))
      );
      for (const d of snap.docs) {
        const raw = d.data() as T;
        if (matchesEnteredId(d.id, raw, cleanId)) {
          return {
            docId: d.id,
            data: { ...raw, id: normalizeTrimmedString(raw.id) || d.id },
          };
        }
      }
    } catch {
      // Ignore transient query failure
    }
  }
  return null;
}

async function getDirectDocMatch<T extends Record<string, any>>(
  collectionName: "businesses" | "investors",
  docIdCandidate: string,
  cleanId: string
): Promise<{ docId: string; data: T } | null> {
  if (!docIdCandidate || docIdCandidate.includes("/")) return null;
  try {
    const snap = await getDoc(doc(db, collectionName, docIdCandidate));
    if (snap.exists()) {
      const raw = snap.data() as T;
      if (matchesEnteredId(snap.id, raw, cleanId)) {
        return {
          docId: snap.id,
          data: { ...raw, id: normalizeTrimmedString(raw.id) || snap.id },
        };
      }
    }
  } catch {
    // Ignore transient read error
  }
  return null;
}

async function findEntityByIdOnly<T extends Record<string, any>>(params: {
  collectionName: "businesses" | "investors";
  primaryCodeField: "businessId" | "investorId";
  cleanId: string;
}): Promise<{ docId: string; data: T } | null> {
  const { collectionName, primaryCodeField, cleanId } = params;
  const { noHash, values } = buildPrimaryLookupValues(cleanId);
  if (values.length === 0) return null;

  // Fast Round 1: single targeted indexed query on investorId / businessId
  const primaryHit = await querySingleMatchByField<T>(
    collectionName,
    primaryCodeField,
    values,
    cleanId
  );
  if (primaryHit) return primaryHit;

  // Fallback Round 2 (targeted only — NEVER scans entire collection): doc ID or legacy code
  const [docHit, codeHit] = await Promise.all([
    getDirectDocMatch<T>(collectionName, noHash, cleanId),
    querySingleMatchByField<T>(collectionName, "code", values, cleanId),
  ]);
  return docHit || codeHit || null;
}

async function lookupAdminUserDoc(
  cleanId: string,
  inMemoryUsers: AppUser[]
): Promise<AppUser | null> {
  const lowerCleanId = cleanId.toLowerCase();
  const matchesId = (u: AppUser) => {
    const uid = String(u.userId || "").trim().toLowerCase();
    const email = String(u.email || "").trim().toLowerCase();
    const docId = String(u.id || "").trim().toLowerCase();
    return uid === lowerCleanId || email === lowerCleanId || docId === lowerCleanId;
  };

  const memMatch = inMemoryUsers.find(matchesId);
  if (memMatch) return memMatch;

  const userIdVariants = Array.from(new Set([cleanId, cleanId.toUpperCase(), lowerCleanId]));
  const emailVariants = cleanId.includes("@")
    ? Array.from(new Set([cleanId, lowerCleanId]))
    : [];

  const tasks: Promise<AppUser | null>[] = [
    (async () => {
      if (cleanId.includes("/")) return null;
      const snap = await getDoc(doc(db, "users", cleanId));
      if (!snap.exists()) return null;
      const raw = snap.data() as AppUser;
      const candidate = { ...raw, id: normalizeTrimmedString(raw.id) || snap.id };
      return matchesId(candidate) ? candidate : null;
    })(),
    (async () => {
      const snap = await getDocs(
        query(collection(db, "users"), where("userId", "in", userIdVariants), limit(2))
      );
      for (const d of snap.docs) {
        const raw = d.data() as AppUser;
        const candidate = { ...raw, id: normalizeTrimmedString(raw.id) || d.id };
        if (matchesId(candidate)) return candidate;
      }
      return null;
    })(),
  ];

  if (emailVariants.length > 0) {
    tasks.push(
      (async () => {
        const snap = await getDocs(
          query(collection(db, "users"), where("email", "in", emailVariants), limit(2))
        );
        for (const d of snap.docs) {
          const raw = d.data() as AppUser;
          const candidate = { ...raw, id: normalizeTrimmedString(raw.id) || d.id };
          if (matchesId(candidate)) return candidate;
        }
        return null;
      })()
    );
  }

  try {
    const results = await Promise.all(tasks);
    return results.find(Boolean) || null;
  } catch (err) {
    console.warn("Users targeted lookup failed:", err);
    return null;
  }
}

async function buildBusinessResolution(matchedBusiness: {
  docId: string;
  data: Business;
}): Promise<LoginResolution> {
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

async function buildInvestorResolution(matchedInvestor: {
  docId: string;
  data: Investor;
}): Promise<LoginResolution> {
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

export async function authenticatePortalLogin(params: {
  identifier: string;
  secret?: string;
  users: AppUser[];
}): Promise<LoginResolution> {
  const cleanId = (params.identifier || "").trim();
  const rawSecret = params.secret || "";

  if (!cleanId) {
    return { kind: "invalid" };
  }

  // 1. Built-in Admin login (0 Firestore reads)
  if (cleanId.toLowerCase() === "admin") {
    if (!rawSecret) {
      return { kind: "requires_password", userId: "admin" };
    }
    if (cleanId === "admin" && rawSecret === "admin") {
      return { kind: "admin", userId: "admin", requiresAppCode: true };
    }
    return { kind: "invalid" };
  }

  const looksLikeAdminAccount = /^rmas/i.test(cleanId) || cleanId.includes("@");

  // 2. Admin/Staff accounts (checked first only if identifier looks like RMAS/email or password provided)
  if (looksLikeAdminAccount || rawSecret.length > 0) {
    const matchedUser = await lookupAdminUserDoc(cleanId, params.users);
    if (matchedUser) {
      if (!rawSecret) {
        return {
          kind: "requires_password",
          userId: matchedUser.userId || matchedUser.id || cleanId,
        };
      }
      if (matchedUser.password === rawSecret) {
        const normalizedAdmin = normalizeAdminAccountUser(matchedUser);
        return {
          kind: "user_account",
          user: normalizedAdmin,
          userId: normalizedAdmin.id || normalizedAdmin.userId || cleanId,
          requiresAppCode: true,
        };
      }
      return { kind: "invalid" };
    }
    if (looksLikeAdminAccount) {
      return { kind: "invalid" };
    }
  }

  // 3. Fast Parallel ID-Only Lookup for Investor & Business Owner (NO IFSC required!)
  const { noHash, values, invOnly, bizOnly } = buildPrimaryLookupValues(cleanId);
  if (values.length === 0) {
    return { kind: "invalid" };
  }

  // Round 1: Parallel targeted `limit(1)` query on `investors.investorId` & `businesses.businessId`
  const [primaryInv, primaryBiz] = await Promise.all([
    bizOnly
      ? Promise.resolve(null)
      : querySingleMatchByField<Investor>("investors", "investorId", values, cleanId),
    invOnly
      ? Promise.resolve(null)
      : querySingleMatchByField<Business>("businesses", "businessId", values, cleanId),
  ]);

  if (primaryInv) {
    return buildInvestorResolution(primaryInv);
  }
  if (primaryBiz) {
    return buildBusinessResolution(primaryBiz);
  }

  // Round 2: Targeted parallel fallback for doc ID, legacy `code` field, or custom Admin userId (NEVER full-collection scan)
  const [fallbackInvDoc, fallbackBizDoc, fallbackInvCode, fallbackBizCode, fallbackAdminUser] =
    await Promise.all([
      bizOnly
        ? Promise.resolve(null)
        : getDirectDocMatch<Investor>("investors", noHash, cleanId),
      invOnly
        ? Promise.resolve(null)
        : getDirectDocMatch<Business>("businesses", noHash, cleanId),
      bizOnly
        ? Promise.resolve(null)
        : querySingleMatchByField<Investor>("investors", "code", values, cleanId),
      invOnly
        ? Promise.resolve(null)
        : querySingleMatchByField<Business>("businesses", "code", values, cleanId),
      !looksLikeAdminAccount && !rawSecret
        ? lookupAdminUserDoc(cleanId, params.users)
        : Promise.resolve(null),
    ]);

  const matchedInvestor = fallbackInvDoc || fallbackInvCode;
  if (matchedInvestor) {
    return buildInvestorResolution(matchedInvestor);
  }

  const matchedBusiness = fallbackBizDoc || fallbackBizCode;
  if (matchedBusiness) {
    return buildBusinessResolution(matchedBusiness);
  }

  if (fallbackAdminUser) {
    return {
      kind: "requires_password",
      userId: fallbackAdminUser.userId || fallbackAdminUser.id || cleanId,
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
    const found = await findEntityByIdOnly<Investor>({
      collectionName: "investors",
      primaryCodeField: "investorId",
      cleanId,
    });
    if (!found || !matchesEnteredIfsc(found.data, upperIfsc)) {
      return { matched: false };
    }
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

  const found = await findEntityByIdOnly<Business>({
    collectionName: "businesses",
    primaryCodeField: "businessId",
    cleanId,
  });
  if (!found || !matchesEnteredIfsc(found.data, upperIfsc)) {
    return { matched: false };
  }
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
