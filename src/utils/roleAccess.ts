import { AppUser, Business, CanonicalUserRole, Employee, GlobalSettings, Investment, Investor, MarketWatchlistItem } from "../types";

export interface RawAppData {
  businesses: Business[];
  investors: Investor[];
  investments: Investment[];
  users: AppUser[];
  employees: Employee[];
  settings: GlobalSettings | null;
}

export interface IsolatedAppData extends RawAppData {}

export function normalizeUserRole(user: AppUser | null | undefined): CanonicalUserRole | null {
  if (!user) return null;
  const rawId = String(user.id || "").trim().toLowerCase();
  const rawUserId = String(user.userId || "").trim().toLowerCase();
  const rawRole = String(user.role || "").trim().toUpperCase();

  // Admin login, RMAS... accounts, or Admin/CEO/Employee roles ALWAYS resolve to ADMIN.
  if (
    rawId === "admin" ||
    rawUserId === "admin" ||
    rawId.startsWith("rmas") ||
    rawUserId.startsWith("rmas") ||
    rawRole === "ADMIN" ||
    rawRole === "CEO" ||
    rawRole === "EMPLOYEE"
  ) {
    return "ADMIN";
  }

  // Strictly assign BUSINESS_OWNER / INVESTOR only to IFSC-authenticated or explicitly linked entity accounts.
  if (rawId.startsWith("biz_") || rawId.startsWith("inv_")) {
    if (rawRole === "BUSINESS_OWNER") return "BUSINESS_OWNER";
    if (rawRole === "INVESTOR") return "INVESTOR";
    return rawId.startsWith("biz_") ? "BUSINESS_OWNER" : "INVESTOR";
  }

  const hasLinkedBiz = getLinkedBusinessKeys(user).length > 0;
  const hasLinkedInv = getLinkedInvestorKeys(user).length > 0;
  if (rawRole === "BUSINESS_OWNER" && hasLinkedBiz) {
    return "BUSINESS_OWNER";
  }
  if (rawRole === "INVESTOR" && hasLinkedInv) {
    return "INVESTOR";
  }

  // Any other record from the Admin users collection defaults to ADMIN, NEVER INVESTOR.
  return "ADMIN";
}

export function normalizeAdminAccountUser(user: AppUser): AppUser {
  const rawRole = String(user.role || "").trim().toUpperCase();
  const safeRole: AppUser["role"] =
    rawRole === "CEO" || rawRole === "EMPLOYEE" ? (rawRole as AppUser["role"]) : "ADMIN";
  return {
    ...user,
    role: safeRole,
  };
}

export function isAdminUser(user: AppUser | null | undefined): boolean {
  return normalizeUserRole(user) === "ADMIN";
}

export function isBusinessOwnerUser(user: AppUser | null | undefined): boolean {
  return normalizeUserRole(user) === "BUSINESS_OWNER";
}

export function isInvestorUser(user: AppUser | null | undefined): boolean {
  return normalizeUserRole(user) === "INVESTOR";
}

export function getUserIdentifiers(user: AppUser | null | undefined): string[] {
  if (!user) return [];
  const ids = [user.id, user.uid, user.userId].filter(
    (value): value is string => typeof value === "string" && value.trim().length > 0
  );
  return Array.from(new Set(ids));
}

export function getLinkedBusinessKeys(user: AppUser | null | undefined): string[] {
  if (!user) return [];
  const keys = [
    user.linkedBusinessId,
    user.linkedBusinessCode,
    ...(Array.isArray(user.linkedBusinessIds) ? user.linkedBusinessIds : []),
  ].filter((value): value is string => typeof value === "string" && value.trim().length > 0);
  return Array.from(new Set(keys));
}

export function getLinkedInvestorKeys(user: AppUser | null | undefined): string[] {
  if (!user) return [];
  const keys = [
    user.linkedInvestorId,
    user.linkedInvestorCode,
    ...(Array.isArray(user.linkedInvestorIds) ? user.linkedInvestorIds : []),
  ].filter((value): value is string => typeof value === "string" && value.trim().length > 0);
  return Array.from(new Set(keys));
}

export function hasDualRoleAccess(user: AppUser | null | undefined): boolean {
  if (!user || isAdminUser(user)) return false;
  return getLinkedBusinessKeys(user).length > 0 && getLinkedInvestorKeys(user).length > 0;
}

export function isOwnedBusiness(
  business: Partial<Business> | null | undefined,
  user: AppUser | null | undefined
): boolean {
  if (!business || !user) return false;
  if (isAdminUser(user)) return true;
  if (!isBusinessOwnerUser(user)) return false;

  const userIds = getUserIdentifiers(user);
  const linkedKeys = getLinkedBusinessKeys(user).map((k) => k.trim());

  if (business.ownerUserId && userIds.includes(business.ownerUserId)) return true;
  if (business.ownerUid && userIds.includes(business.ownerUid)) return true;
  const candidateKeys = [
    business.id,
    business.businessId,
    (business as any).code,
  ]
    .filter((v) => v !== null && v !== undefined && String(v).trim().length > 0)
    .map((v) => String(v).trim());

  return candidateKeys.some((k) => linkedKeys.includes(k));
}

export function isOwnedInvestor(
  investor: Partial<Investor> | null | undefined,
  user: AppUser | null | undefined
): boolean {
  if (!investor || !user) return false;
  if (isAdminUser(user)) return true;
  if (!isInvestorUser(user)) return false;

  const userIds = getUserIdentifiers(user);
  const linkedKeys = getLinkedInvestorKeys(user).map((k) => k.trim());

  if (investor.ownerUserId && userIds.includes(investor.ownerUserId)) return true;
  if (investor.ownerUid && userIds.includes(investor.ownerUid)) return true;
  const candidateKeys = [
    investor.id,
    investor.investorId,
    (investor as any).code,
  ]
    .filter((v) => v !== null && v !== undefined && String(v).trim().length > 0)
    .map((v) => String(v).trim());

  return candidateKeys.some((k) => linkedKeys.includes(k));
}

export function getOwnedBusinessIds(
  user: AppUser | null | undefined,
  businesses: Business[]
): string[] {
  if (!user) return [];
  const matched = businesses
    .filter((b) => isOwnedBusiness(b, user))
    .flatMap((b) => [b.id, b.businessId, (b as any).code]);
  const direct = user.linkedBusinessId ? [user.linkedBusinessId] : [];
  const code = user.linkedBusinessCode ? [user.linkedBusinessCode] : [];
  const multi = Array.isArray(user.linkedBusinessIds) ? user.linkedBusinessIds : [];
  return Array.from(
    new Set(
      [...matched, ...direct, ...code, ...multi]
        .filter((v) => v !== null && v !== undefined && String(v).trim().length > 0)
        .map((v) => String(v).trim())
    )
  );
}

export function getOwnedInvestorIds(
  user: AppUser | null | undefined,
  investors: Investor[]
): string[] {
  if (!user) return [];
  const matched = investors
    .filter((i) => isOwnedInvestor(i, user))
    .flatMap((i) => [i.id, i.investorId, (i as any).code]);
  const direct = user.linkedInvestorId ? [user.linkedInvestorId] : [];
  const code = user.linkedInvestorCode ? [user.linkedInvestorCode] : [];
  const multi = Array.isArray(user.linkedInvestorIds) ? user.linkedInvestorIds : [];
  return Array.from(
    new Set(
      [...matched, ...direct, ...code, ...multi]
        .filter((v) => v !== null && v !== undefined && String(v).trim().length > 0)
        .map((v) => String(v).trim())
    )
  );
}

export function sanitizeBusinessForInvestor(business: Business): Business {
  return {
    id: business.id,
    businessId: business.businessId,
    name: business.name,
    shortName: business.shortName,
    ownerName: "",
    photoUrl: business.photoUrl,
    authorityType: business.authorityType,
    registrationDate: business.registrationDate,
    fundingRequired: 0,
    interestRate: business.interestRate,
    registrationCommissionPaid: 0,
    taxPaid: 0,
    status: business.status,
    investmentType: business.investmentType,
    triggerAmount: business.triggerAmount,
    triggerMinQuantity: business.triggerMinQuantity,
    triggerMaxQuantity: business.triggerMaxQuantity,
    increaseMarket: business.increaseMarket,
    downMarket: business.downMarket,
    profitLimitMode: business.profitLimitMode,
    profitLimitPercentage: business.profitLimitPercentage,
  };
}

export function sanitizeInvestmentForBusinessOwner(investment: Investment): Investment {
  const { investorOwnerUserId, investorOwnerUid, ...rest } = investment;
  return rest;
}

export function sanitizeInvestorForBusinessOwner(investor: Investor): Investor {
  const { ownerUserId, ownerUid, ...rest } = investor;
  return rest;
}

export function sanitizeBusinessForWatchlist(
  business: Business,
  displayAmount: number,
  includeOwnerName: boolean = false,
  stats?: {
    activeInvestedAmount?: number;
    activeInvestorsCount?: number;
    completedPayoutAmount?: number;
  }
): MarketWatchlistItem {
  return {
    id: business.id,
    businessId: business.businessId,
    name: business.name,
    shortName: business.shortName,
    ...(includeOwnerName ? { ownerName: business.ownerName } : {}),
    photoUrl: business.photoUrl,
    triggerAmount: business.triggerAmount,
    increaseMarket: business.increaseMarket,
    downMarket: business.downMarket,
    interestRate: business.interestRate,
    status: business.status,
    displayAmount,
    fundingRequired: business.fundingRequired,
    registrationDate: business.registrationDate,
    activeInvestedAmount: stats?.activeInvestedAmount ?? 0,
    activeInvestorsCount: stats?.activeInvestorsCount ?? 0,
    completedPayoutAmount: stats?.completedPayoutAmount ?? 0,
  };
}

export function sanitizeInvestmentForInvestor(investment: Investment): Investment {
  const { businessOwnerUserId, businessOwnerUid, ...rest } = investment;
  return rest;
}

export function sanitizeInvestorForTransferDirectory(investor: Investor): Investor {
  const rawInvestorId = investor.investorId ?? (investor as any).code ?? "";
  const cleanInvestorId = String(rawInvestorId).trim();
  const cleanName = String(
    investor.name ||
      investor.shortName ||
      investor.bankDetails?.accountHolderName ||
      (cleanInvestorId ? `Investor ${cleanInvestorId}` : "")
  ).trim();

  return {
    id: String(investor.id || "").trim(),
    investorId: cleanInvestorId,
    name: cleanName,
    shortName: String(investor.shortName || "").trim(),
    photoUrl: investor.photoUrl,
    bio: typeof investor.bio === "string" ? investor.bio : undefined,
    address: investor.address
      ? {
          flatHouse: String(investor.address.flatHouse || ""),
          residentHouseName: String(investor.address.residentHouseName || ""),
          landmark: String(investor.address.landmark || ""),
          city: String(investor.address.city || ""),
          state: String(investor.address.state || ""),
        }
      : undefined,
    totalInvested: 0,
    joinDate: "",
    rmasServiceCharge: 0,
    bankDetails: investor.bankDetails
      ? {
          bankName: String(investor.bankDetails.bankName || ""),
          accountNumber: String(investor.bankDetails.accountNumber || ""),
          ifscCode: String(investor.bankDetails.ifscCode || ""),
          accountHolderName: String(investor.bankDetails.accountHolderName || ""),
        }
      : {
          bankName: "",
          accountNumber: "",
          ifscCode: "",
          accountHolderName: "",
        },
  };
}

export function isolateAppDataForRole(
  rawData: RawAppData,
  currentUser: AppUser | null
): IsolatedAppData {
  const role = normalizeUserRole(currentUser);

  // Unauthenticated pre-login state: expose only users list for existing login/auth check & global settings.
  if (!currentUser || !role) {
    return {
      businesses: [],
      investors: [],
      investments: [],
      users: rawData.users,
      employees: [],
      settings: rawData.settings,
    };
  }

  // Admin has unrestricted full access to all collections and fields.
  if (role === "ADMIN") {
    return rawData;
  }

  const userIds = getUserIdentifiers(currentUser);
  const selfUserList = rawData.users.filter((u) => userIds.includes(u.id) || (u.userId ? userIds.includes(u.userId) : false));
  const safeUsers = selfUserList.length > 0 ? selfUserList : [currentUser];

  if (role === "BUSINESS_OWNER") {
    const ownedBusinesses = rawData.businesses.filter((b) => isOwnedBusiness(b, currentUser));
    const ownedBizKeySet = new Set<string>(getLinkedBusinessKeys(currentUser).map((k) => k.trim()));
    ownedBusinesses.forEach((b) => {
      if (b.id) ownedBizKeySet.add(String(b.id).trim());
      if (b.businessId) ownedBizKeySet.add(String(b.businessId).trim());
      if ((b as any).code) ownedBizKeySet.add(String((b as any).code).trim());
    });

    const ownedInvestments = rawData.investments
      .filter(
        (inv) =>
          (inv.businessId !== undefined && inv.businessId !== null && ownedBizKeySet.has(String(inv.businessId).trim())) ||
          (inv.businessOwnerUserId ? userIds.includes(inv.businessOwnerUserId) : false) ||
          (inv.businessOwnerUid ? userIds.includes(inv.businessOwnerUid) : false)
      )
      .map(sanitizeInvestmentForBusinessOwner);

    const referencedInvestorIds = new Set(
      ownedInvestments
        .map((inv) =>
          inv.investorId !== undefined && inv.investorId !== null
            ? String(inv.investorId).trim()
            : ""
        )
        .filter(Boolean)
    );

    const referencedInvestors = rawData.investors
      .filter(
        (i) =>
          referencedInvestorIds.has(String(i.id).trim()) ||
          (i.investorId !== undefined &&
            i.investorId !== null &&
            referencedInvestorIds.has(String(i.investorId).trim())) ||
          ((i as any).code !== undefined &&
            (i as any).code !== null &&
            referencedInvestorIds.has(String((i as any).code).trim()))
      )
      .map(sanitizeInvestorForBusinessOwner);

    return {
      businesses: ownedBusinesses,
      investors: referencedInvestors,
      investments: ownedInvestments,
      users: safeUsers,
      employees: [],
      settings: rawData.settings,
    };
  }

  // INVESTOR role: strictly isolated to own investor profile and own investments.
  const ownedInvestors = rawData.investors.filter((i) => isOwnedInvestor(i, currentUser));
  const ownedInvKeySet = new Set<string>(getLinkedInvestorKeys(currentUser).map((k) => k.trim()));
  ownedInvestors.forEach((i) => {
    if (i.id) ownedInvKeySet.add(String(i.id).trim());
    if (i.investorId) ownedInvKeySet.add(String(i.investorId).trim());
    if ((i as any).code) ownedInvKeySet.add(String((i as any).code).trim());
  });

  const ownedInvestments = rawData.investments
    .filter(
      (inv) =>
        (inv.investorId !== undefined && inv.investorId !== null && ownedInvKeySet.has(String(inv.investorId).trim())) ||
        (inv.investorOwnerUserId ? userIds.includes(inv.investorOwnerUserId) : false) ||
        (inv.investorOwnerUid ? userIds.includes(inv.investorOwnerUid) : false)
    )
    .map(sanitizeInvestmentForInvestor);

  const investedBusinessIds = new Set(
    ownedInvestments
      .map((inv) => (inv.businessId !== undefined && inv.businessId !== null ? String(inv.businessId).trim() : ""))
      .filter(Boolean)
  );
  const sanitizedReferencedBusinesses = rawData.businesses
    .filter(
      (b) =>
        investedBusinessIds.has(String(b.id).trim()) ||
        (b.businessId ? investedBusinessIds.has(String(b.businessId).trim()) : false) ||
        ((b as any).code ? investedBusinessIds.has(String((b as any).code).trim()) : false)
    )
    .map(sanitizeBusinessForInvestor);

  return {
    businesses: sanitizedReferencedBusinesses,
    investors: ownedInvestors,
    investments: ownedInvestments,
    users: safeUsers,
    employees: [],
    settings: rawData.settings,
  };
}

export function canMutateForRole(
  currentUser: AppUser | null,
  actionType: string,
  payload: any,
  rawData: RawAppData
): boolean {
  if (actionType === "SET_CURRENT_USER" || actionType === "CLEAR_ERROR") {
    return true;
  }

  // Allow public signup ADD_USER for RMAS accounts when currentUser is null
  if (!currentUser) {
    if (actionType === "ADD_USER" && payload) {
      const targetId = String(payload.userId || payload.id || "").trim().toUpperCase();
      return targetId.startsWith("RMAS");
    }
    return false;
  }

  const role = normalizeUserRole(currentUser);
  if (role === "ADMIN") return true;

  const userIds = getUserIdentifiers(currentUser);

  if (role === "BUSINESS_OWNER" || role === "INVESTOR") {
    if (actionType === "SWITCH_ROLE_MODE") {
      if (payload === "BUSINESS_OWNER") {
        return getLinkedBusinessKeys(currentUser).length > 0;
      }
      if (payload === "INVESTOR") {
        return getLinkedInvestorKeys(currentUser).length > 0;
      }
      return false;
    }
    if (actionType === "LINK_SECONDARY_ROLE") {
      return Boolean(
        payload &&
          (payload.targetRole === "INVESTOR" || payload.targetRole === "BUSINESS_OWNER") &&
          typeof payload.linkedId === "string" &&
          payload.linkedId.trim().length > 0
      );
    }
  }

  if (role === "BUSINESS_OWNER") {
    switch (actionType) {
      case "UPDATE_BUSINESS": {
        const target = rawData.businesses.find((b) => b.id === payload?.id);
        return Boolean(target && isOwnedBusiness(target, currentUser));
      }
      case "UPDATE_USER":
        return (
          payload &&
          userIds.includes(payload.id) &&
          payload.role === currentUser.role
        );
      default:
        return false;
    }
  }

  if (role === "INVESTOR") {
    const ownedInvIds = new Set(
      getOwnedInvestorIds(currentUser, rawData.investors).map((id) => id.trim())
    );
    const isOwnInvestorId = (invId: unknown): boolean => {
      if (invId === null || invId === undefined) return false;
      const key = String(invId).trim();
      return key.length > 0 && ownedInvIds.has(key);
    };

    switch (actionType) {
      case "ADD_INVESTMENT": {
        return Boolean(
          payload &&
            payload.businessId &&
            isOwnInvestorId(payload.investorId) &&
            Number(payload.amount) > 0
        );
      }
      case "UPDATE_INVESTMENT": {
        const existing = rawData.investments.find((i) => i.id === payload?.id);
        if (!existing) return false;
        const ownsExisting =
          isOwnInvestorId(existing.investorId) ||
          (existing.investorOwnerUserId ? userIds.includes(existing.investorOwnerUserId) : false) ||
          (existing.investorOwnerUid ? userIds.includes(existing.investorOwnerUid) : false);
        return Boolean(
          ownsExisting &&
            String(payload.investorId).trim() === String(existing.investorId).trim()
        );
      }
      case "UPDATE_INVESTOR": {
        const target = rawData.investors.find((i) => i.id === payload?.id);
        return Boolean(target && isOwnedInvestor(target, currentUser));
      }
      case "TRANSFER_INVESTOR_FUNDS": {
        const senderTarget = rawData.investors.find((i) => i.id === payload?.senderId);
        const ownsSender = Boolean(
          senderTarget &&
            (isOwnedInvestor(senderTarget, currentUser) || isOwnInvestorId(senderTarget.id) || isOwnInvestorId(senderTarget.investorId))
        );
        return Boolean(
          payload &&
            ownsSender &&
            typeof payload.recipientId === "string" &&
            payload.recipientId.trim().length > 0 &&
            payload.recipientId !== payload.senderId &&
            Number(payload.amount) > 0
        );
      }
      case "UPDATE_USER":
        return (
          payload &&
          userIds.includes(payload.id) &&
          payload.role === currentUser.role
        );
      default:
        return false;
    }
  }

  return false;
}

export function chunkArray<T>(items: T[], size: number): T[][] {
  if (size <= 0) return [items];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export type PortalView = "dashboard" | "data-analysis" | "businesses" | "investors" | "investments" | "banking" | "chat" | "admin";

export function getAllowedViewsForRole(role: CanonicalUserRole | null): PortalView[] {
  if (role === "BUSINESS_OWNER") {
    return ["businesses", "investors", "admin"];
  }
  if (role === "INVESTOR") {
    return ["data-analysis", "investors", "investments", "chat", "admin"];
  }
  // ADMIN keeps full access to all views except investor-only chat
  return ["dashboard", "data-analysis", "businesses", "investors", "investments", "banking", "admin"];
}

export function getDefaultViewForRole(
  role: CanonicalUserRole | null,
  isMobile: boolean
): PortalView {
  if (role === "BUSINESS_OWNER") {
    return "businesses";
  }
  if (role === "INVESTOR") {
    return isMobile ? "data-analysis" : "investors";
  }
  return isMobile ? "data-analysis" : "dashboard";
}

export function isViewAllowedForRole(
  view: PortalView,
  role: CanonicalUserRole | null
): boolean {
  return getAllowedViewsForRole(role).includes(view);
}

