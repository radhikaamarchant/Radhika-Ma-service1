import { createContext, useContext, useEffect, useState, useRef, useCallback, useMemo, ReactNode } from "react";
import { collection, doc, setDoc, updateDoc, deleteDoc, serverTimestamp, onSnapshot, query, where, getDoc, getDocs, getDocsFromCache, getCountFromServer, Timestamp, limit } from "firebase/firestore";
import { db, auth } from "./firebase";
import { Business, Investor, Investment, GlobalSettings, AppUser, Employee, CanonicalUserRole, MarketWatchlistItem } from "../types";
import { getCurrentMarketPrice } from "./marketSimulator";
import {
  canMutateForRole,
  chunkArray,
  getLinkedBusinessKeys,
  getLinkedInvestorKeys,
  getOwnedBusinessIds,
  getOwnedInvestorIds,
  getUserIdentifiers,
  isolateAppDataForRole,
  normalizeAdminAccountUser,
  normalizeUserRole,
  sanitizeBusinessForInvestor,
  sanitizeBusinessForWatchlist,
  sanitizeInvestorForTransferDirectory,
} from "./roleAccess";
import { saveRoleSession } from "./authLogin";

export interface AppState {
  usersLoaded: boolean;
  businesses: Business[];
  investors: Investor[];
  transferRecipients: Investor[];
  investments: Investment[];
  marketWatchlist: MarketWatchlistItem[];
  users: AppUser[];
  employees: Employee[];
  settings: GlobalSettings | null;
  loading: boolean;
  error?: string;
  currentUser: AppUser | null;
}

type Action =
  | { type: "ADD_BUSINESS"; payload: Business }
  | { type: "UPDATE_BUSINESS_STATUS"; payload: { id: string; status: Business["status"] } }
  | { type: "UPDATE_BUSINESS"; payload: Business }
  | { type: "DELETE_BUSINESS"; payload: string }
  | { type: "ADD_INVESTOR"; payload: Investor }
  | { type: "UPDATE_INVESTOR"; payload: Investor }
  | {
      type: "TRANSFER_INVESTOR_FUNDS";
      payload: {
        senderId: string;
        recipientId: string;
        amount: number;
        note?: string;
        utr: string;
        date: string;
      };
    }
  | { type: "DELETE_INVESTOR"; payload: string }
  | { type: "ADD_USER"; payload: AppUser }
  | { type: "UPDATE_USER"; payload: AppUser }
  | { type: "DELETE_USER"; payload: string }
  | { type: "ADD_INVESTMENT"; payload: Investment }
  | { type: "UPDATE_INVESTMENT"; payload: Investment }
  | { type: "DELETE_INVESTMENT"; payload: string }
  | { type: "UPDATE_SETTINGS"; payload: GlobalSettings }
  | { type: "SET_CURRENT_USER"; payload: AppUser | null }
  | { type: "SWITCH_ROLE_MODE"; payload: "BUSINESS_OWNER" | "INVESTOR" }
  | {
      type: "LINK_SECONDARY_ROLE";
      payload: {
        targetRole: "BUSINESS_OWNER" | "INVESTOR";
        linkedId: string;
        linkedIds: string[];
        linkedCode: string;
        switchImmediately?: boolean;
      };
    }
  | { type: "CLEAR_ERROR" }
  | { type: "ADD_EMPLOYEE"; payload: Employee }
  | { type: "UPDATE_EMPLOYEE"; payload: Employee }
  | { type: "DELETE_EMPLOYEE"; payload: string };

const AppContext = createContext<
  | {
      state: AppState;
      role: CanonicalUserRole | null;
      dispatch: (action: Action) => Promise<void>;
    }
  | undefined
>(undefined);

const applyChanges = <T extends { id?: string }>(currentList: T[], changes: any[]): T[] => {
  if (changes.length === 0) return currentList;
  if (currentList.length === 0) {
    return changes
      .filter((c) => c.type !== "removed")
      .map((c) => {
        const data = c.doc.data() as T;
        return { ...data, id: (data as any).id || c.doc.id };
      });
  }

  const map = new Map<string, T>();
  currentList.forEach((item) => {
    const id = (item as any).id || (item as any).uid;
    if (id) map.set(id, item);
  });

  let hasChanges = false;
  for (const change of changes) {
    const data = change.doc.data() as T;
    const id = (data as any).id || change.doc.id;
    if (change.type === "added" || change.type === "modified") {
      const existing = map.get(id);
      const itemWithId = { ...data, id };
      if (!existing) {
        map.set(id, itemWithId);
        hasChanges = true;
      } else if (JSON.stringify(existing) !== JSON.stringify(itemWithId)) {
        map.set(id, itemWithId);
        hasChanges = true;
      }
    } else if (change.type === "removed") {
      if (map.has(id)) {
        map.delete(id);
        hasChanges = true;
      }
    }
  }
  return hasChanges ? Array.from(map.values()) : currentList;
};

const AGGREGATION_CACHE_TTL_MS = 30 * 60 * 1000;

let cachedInvDirectory: { fetchedAt: number; list: Investor[] } | null = null;
let cachedInvAggregation: { fetchedAt: number; map: Map<string, Investment[]> } | null = null;

function isQuotaError(err: any): boolean {
  const code = String(err?.code || "").toLowerCase();
  const msg = String(err?.message || "").toLowerCase();
  return code === "resource-exhausted" || msg.includes("quota exceeded");
}

function getQuotaErrorMessage(err: any): string {
  if (err?.code === "permission-denied") return "Access restricted for this role.";
  if (isQuotaError(err)) {
    return "Firestore daily free-tier quota exceeded (resets at midnight Pacific). Using cached data where available.";
  }
  return "Database connection limited. Please retry later.";
}

const mergeBuckets = <T extends { id?: string }>(buckets: Map<string, Map<string, T>>): T[] => {
  const merged = new Map<string, T>();
  buckets.forEach((bucket) => {
    bucket.forEach((item, id) => {
      merged.set(id, item);
    });
  });
  return Array.from(merged.values());
};

export function AppProvider({ children }: { children: ReactNode }) {
  const [rawState, setRawState] = useState<AppState>({
    businesses: [],
    investors: [],
    transferRecipients: [],
    investments: [],
    marketWatchlist: [],
    users: [],
    employees: [],
    settings: null,
    loading: true,
    usersLoaded: false,
    currentUser: null,
  });
  const [ownerWatchlist, setOwnerWatchlist] = useState<MarketWatchlistItem[]>([]);
  const [investorCatalog, setInvestorCatalog] = useState<Business[]>([]);
  const [investorTransferDirectory, setInvestorTransferDirectory] = useState<Investor[]>([]);

  const rawStateRef = useRef(rawState);
  rawStateRef.current = rawState;

  const currentRole = useMemo(
    () => normalizeUserRole(rawState.currentUser),
    [rawState.currentUser]
  );

  // 1. Lightweight base listener: global settings doc ONLY (never scan full users collection before login!)
  useEffect(() => {
    let isMounted = true;

    const handleBaseError = (error: any) => {
      console.warn("Firestore error:", error?.message || error);
      if (isMounted) {
        setRawState((s) => ({
          ...s,
          loading: false,
          usersLoaded: true,
          error: getQuotaErrorMessage(error),
        }));
      }
    };

    // Unblock login immediately without downloading the full users collection
    setRawState((s) =>
      s.usersLoaded && (!s.loading || s.currentUser)
        ? s
        : { ...s, usersLoaded: true, loading: s.currentUser ? s.loading : false }
    );

    const unsubSettings = onSnapshot(
      doc(db, "settings", "global"),
      (docSnap) => {
        if (!isMounted) return;
        if (docSnap.exists()) {
          const data = docSnap.data() as GlobalSettings;
          setRawState((s) => {
            if (JSON.stringify(s.settings) !== JSON.stringify(data)) {
              return { ...s, settings: data };
            }
            return s;
          });
        }
      },
      handleBaseError
    );

    return () => {
      isMounted = false;
      unsubSettings();
    };
  }, []);

  // Keep currentUser metadata in sync with Firestore users without clobbering dual-role Firestore sessions
  useEffect(() => {
    const cu = rawState.currentUser;
    if (!cu || cu.id === "admin" || cu.userId === "admin") return;
    if (cu.id.startsWith("biz_") || cu.id.startsWith("inv_")) return;
    const matched = rawState.users.find((u) => u.id === cu.id || u.userId === cu.userId);
    if (matched) {
      const normalizedMatched = normalizeAdminAccountUser(matched);
      const merged: AppUser = {
        ...normalizedMatched,
        linkedBusinessId: normalizedMatched.linkedBusinessId || cu.linkedBusinessId,
        linkedBusinessIds:
          normalizedMatched.linkedBusinessIds && normalizedMatched.linkedBusinessIds.length > 0
            ? normalizedMatched.linkedBusinessIds
            : cu.linkedBusinessIds,
        linkedBusinessCode: normalizedMatched.linkedBusinessCode || cu.linkedBusinessCode,
        linkedInvestorId: normalizedMatched.linkedInvestorId || cu.linkedInvestorId,
        linkedInvestorIds:
          normalizedMatched.linkedInvestorIds && normalizedMatched.linkedInvestorIds.length > 0
            ? normalizedMatched.linkedInvestorIds
            : cu.linkedInvestorIds,
        linkedInvestorCode: normalizedMatched.linkedInvestorCode || cu.linkedInvestorCode,
      };
      if (JSON.stringify(merged) !== JSON.stringify(cu)) {
        setRawState((s) => ({ ...s, currentUser: merged }));
      }
    }
  }, [rawState.users, rawState.currentUser]);

  // Stable key representing the active user's role and ownership links
  const scopeKey = useMemo(() => {
    const cu = rawState.currentUser;
    if (!cu) return "GUEST";
    return JSON.stringify({
      role: currentRole,
      ids: getUserIdentifiers(cu),
      bizKeys: getLinkedBusinessKeys(cu),
      invKeys: getLinkedInvestorKeys(cu),
    });
  }, [rawState.currentUser, currentRole]);

  // 2. Role-scoped primary collection listeners
  useEffect(() => {
    let isMounted = true;
    const cu = rawStateRef.current.currentUser;
    const role = normalizeUserRole(cu);

    const handleScopedError = (error: any) => {
      console.warn("Firestore scoped listener error:", error?.message || error);
      if (isMounted) {
        setRawState((s) => ({
          ...s,
          loading: false,
          error: getQuotaErrorMessage(error),
        }));
      }
    };

    if (!cu || !role) {
      setRawState((s) => ({
        ...s,
        businesses: [],
        investors: [],
        investments: [],
        employees: [],
        users: [],
        loading: s.usersLoaded ? false : s.loading,
      }));
      return;
    }

    // ADMIN: Bounded access to all collections (with explicit query limits)
    if (role === "ADMIN") {
      const unsubUsers = onSnapshot(
        query(collection(db, "users"), limit(500)),
        (snap) => {
          if (!isMounted) return;
          setRawState((s) => {
            const newUsers = applyChanges(s.users, snap.docChanges());
            if (s.users !== newUsers) {
              return { ...s, users: newUsers };
            }
            return s;
          });
        },
        handleScopedError
      );

      const unsubBusinesses = onSnapshot(
        query(collection(db, "businesses"), limit(500)),
        (snap) => {
          if (!isMounted) return;
          setRawState((s) => {
            const newBusinesses = applyChanges(s.businesses, snap.docChanges());
            if (s.businesses !== newBusinesses || s.loading !== false) {
              return { ...s, businesses: newBusinesses, loading: false };
            }
            return s;
          });
        },
        handleScopedError
      );

      const unsubInvestors = onSnapshot(
        collection(db, "investors"),
        (snap) => {
          if (!isMounted) return;
          setRawState((s) => {
            const newInvestors = applyChanges(s.investors, snap.docChanges());
            if (s.investors !== newInvestors || s.loading !== false) {
              return { ...s, investors: newInvestors, loading: false };
            }
            return s;
          });
        },
        handleScopedError
      );

      const unsubInvestments = onSnapshot(
        query(collection(db, "investments"), limit(2500)),
        (snap) => {
          if (!isMounted) return;
          setRawState((s) => {
            const newInvestments = applyChanges(s.investments, snap.docChanges());
            if (s.investments !== newInvestments || s.loading !== false) {
              return { ...s, investments: newInvestments, loading: false };
            }
            return s;
          });
        },
        handleScopedError
      );

      const unsubEmployees = onSnapshot(
        query(collection(db, "employees"), limit(500)),
        (snap) => {
          if (!isMounted) return;
          setRawState((s) => {
            const newEmployees = applyChanges(s.employees || [], snap.docChanges());
            if (s.employees !== newEmployees) {
              return { ...s, employees: newEmployees };
            }
            return s;
          });
        },
        handleScopedError
      );

      return () => {
        isMounted = false;
        unsubUsers();
        unsubBusinesses();
        unsubInvestors();
        unsubInvestments();
        unsubEmployees();
      };
    }

    // BUSINESS_OWNER: Only own businesses (single doc listener when linkedBusinessId known, fallback only if missing)
    if (role === "BUSINESS_OWNER") {
      const unsubs: (() => void)[] = [];
      const bizBuckets = new Map<string, Map<string, Business>>();
      const userIds = getUserIdentifiers(cu);
      const hasFirebaseUid = Boolean(cu.uid || auth.currentUser?.uid);
      const linkedBizIds = Array.from(
        new Set(
          [cu.linkedBusinessId, ...(Array.isArray(cu.linkedBusinessIds) ? cu.linkedBusinessIds : [])].filter(
            (v): v is string => typeof v === "string" && v.trim().length > 0
          )
        )
      );

      setRawState((s) => ({
        ...s,
        businesses: [],
        investors: [],
        investments: [],
        employees: [],
      }));

      const syncBusinesses = () => {
        if (!isMounted) return;
        const merged = mergeBuckets(bizBuckets);
        setRawState((s) => ({ ...s, businesses: merged, loading: false }));
      };

      const attachBizQuery = (key: string, q: any) => {
        unsubs.push(
          onSnapshot(
            q,
            (snap: any) => {
              const bucket = new Map<string, Business>();
              snap.docs.forEach((d: any) => {
                const data = d.data() as Business;
                const id = data.id || d.id;
                bucket.set(id, { ...data, id });
              });
              bizBuckets.set(key, bucket);
              syncBusinesses();
            },
            handleScopedError
          )
        );
      };

      let fallbackAttached = false;
      const attachBizFallbacks = () => {
        if (fallbackAttached || !isMounted) return;
        fallbackAttached = true;

        if (userIds.length > 0) {
          const nonSyntheticUserIds = userIds.filter((id) => !id.startsWith("biz_") && !id.startsWith("inv_"));
          chunkArray(nonSyntheticUserIds, 10).forEach((chunk, idx) => {
            if (chunk.length > 0) {
              attachBizQuery(
                `ownerUserId_${idx}`,
                query(collection(db, "businesses"), where("ownerUserId", "in", chunk))
              );
              if (hasFirebaseUid) {
                attachBizQuery(
                  `ownerUid_${idx}`,
                  query(collection(db, "businesses"), where("ownerUid", "in", chunk))
                );
              }
            }
          });
        }

        if (linkedBizIds.length > 0) {
          chunkArray(linkedBizIds, 10).forEach((chunk, idx) => {
            attachBizQuery(
              `bizIdField_${idx}`,
              query(collection(db, "businesses"), where("id", "in", chunk))
            );
          });
        }

        if (cu.linkedBusinessCode) {
          const cleanCode = cu.linkedBusinessCode.trim();
          const codeValues: (string | number)[] = [cleanCode];
          if (/^\d+$/.test(cleanCode)) {
            const num = Number(cleanCode);
            if (Number.isSafeInteger(num)) codeValues.push(num);
          }
          attachBizQuery(
            `bizCode_${cleanCode}`,
            query(collection(db, "businesses"), where("businessId", "in", codeValues))
          );
        }
      };

      if (cu.linkedBusinessId) {
        const directId = cu.linkedBusinessId.trim();
        unsubs.push(
          onSnapshot(
            doc(db, "businesses", directId),
            (docSnap) => {
              const bucket = new Map<string, Business>();
              if (docSnap.exists()) {
                const data = docSnap.data() as Business;
                const id = data.id || docSnap.id;
                bucket.set(id, { ...data, id });
              } else {
                attachBizFallbacks();
              }
              bizBuckets.set(`doc_${directId}`, bucket);
              syncBusinesses();
            },
            handleScopedError
          )
        );
      } else {
        attachBizFallbacks();
      }

      if (unsubs.length === 0) {
        setRawState((s) => ({ ...s, loading: false }));
      }

      return () => {
        isMounted = false;
        unsubs.forEach((u) => u());
      };
    }

    // INVESTOR: Only own investor profile(s) (single doc listener when linkedInvestorId known, fallback only if missing)
    if (role === "INVESTOR") {
      const unsubs: (() => void)[] = [];
      const invBuckets = new Map<string, Map<string, Investor>>();
      const userIds = getUserIdentifiers(cu);
      const hasFirebaseUid = Boolean(cu.uid || auth.currentUser?.uid);
      const linkedInvIds = Array.from(
        new Set(
          [cu.linkedInvestorId, ...(Array.isArray(cu.linkedInvestorIds) ? cu.linkedInvestorIds : [])].filter(
            (v): v is string => typeof v === "string" && v.trim().length > 0
          )
        )
      );

      setRawState((s) => ({
        ...s,
        businesses: [],
        investors: [],
        investments: [],
        employees: [],
      }));

      const syncInvestors = () => {
        if (!isMounted) return;
        const merged = mergeBuckets(invBuckets);
        setRawState((s) => ({ ...s, investors: merged, loading: false }));
      };

      const attachInvQuery = (key: string, q: any) => {
        unsubs.push(
          onSnapshot(
            q,
            (snap: any) => {
              const bucket = new Map<string, Investor>();
              snap.docs.forEach((d: any) => {
                const data = d.data() as Investor;
                const id = data.id || d.id;
                bucket.set(id, { ...data, id });
              });
              invBuckets.set(key, bucket);
              syncInvestors();
            },
            handleScopedError
          )
        );
      };

      let fallbackAttached = false;
      const attachInvFallbacks = () => {
        if (fallbackAttached || !isMounted) return;
        fallbackAttached = true;

        if (userIds.length > 0) {
          const nonSyntheticUserIds = userIds.filter((id) => !id.startsWith("biz_") && !id.startsWith("inv_"));
          chunkArray(nonSyntheticUserIds, 10).forEach((chunk, idx) => {
            if (chunk.length > 0) {
              attachInvQuery(
                `ownerUserId_${idx}`,
                query(collection(db, "investors"), where("ownerUserId", "in", chunk))
              );
              if (hasFirebaseUid) {
                attachInvQuery(
                  `ownerUid_${idx}`,
                  query(collection(db, "investors"), where("ownerUid", "in", chunk))
                );
              }
            }
          });
        }

        if (linkedInvIds.length > 0) {
          chunkArray(linkedInvIds, 10).forEach((chunk, idx) => {
            attachInvQuery(
              `invIdField_${idx}`,
              query(collection(db, "investors"), where("id", "in", chunk))
            );
          });
        }

        if (cu.linkedInvestorCode) {
          const cleanCode = cu.linkedInvestorCode.trim();
          const codeValues: (string | number)[] = [cleanCode];
          if (/^\d+$/.test(cleanCode)) {
            const num = Number(cleanCode);
            if (Number.isSafeInteger(num)) codeValues.push(num);
          }
          attachInvQuery(
            `invCode_${cleanCode}`,
            query(collection(db, "investors"), where("investorId", "in", codeValues))
          );
        }
      };

      if (cu.linkedInvestorId) {
        const directId = cu.linkedInvestorId.trim();
        unsubs.push(
          onSnapshot(
            doc(db, "investors", directId),
            (docSnap) => {
              const bucket = new Map<string, Investor>();
              if (docSnap.exists()) {
                const data = docSnap.data() as Investor;
                const id = data.id || docSnap.id;
                bucket.set(id, { ...data, id });
              } else {
                attachInvFallbacks();
              }
              invBuckets.set(`doc_${directId}`, bucket);
              syncInvestors();
            },
            handleScopedError
          )
        );
      } else {
        attachInvFallbacks();
      }

      if (unsubs.length === 0) {
        setRawState((s) => ({ ...s, loading: false }));
      }

      return () => {
        isMounted = false;
        unsubs.forEach((u) => u());
      };
    }

    return () => {
      isMounted = false;
    };
  }, [scopeKey]);

  // 3. Role-scoped dependent listeners for BUSINESS_OWNER investments
  const ownedBusinessIdsKey = useMemo(() => {
    if (currentRole !== "BUSINESS_OWNER" || !rawState.currentUser) return "";
    return getOwnedBusinessIds(rawState.currentUser, rawState.businesses).sort().join("|");
  }, [currentRole, rawState.currentUser, rawState.businesses]);

  useEffect(() => {
    if (currentRole !== "BUSINESS_OWNER" || !rawState.currentUser) return;
    let isMounted = true;
    const unsubs: (() => void)[] = [];
    const invmtBuckets = new Map<string, Map<string, Investment>>();
    const userIds = getUserIdentifiers(rawState.currentUser);
    const bizIds = ownedBusinessIdsKey ? ownedBusinessIdsKey.split("|").filter(Boolean) : [];

    const syncInvestments = () => {
      if (!isMounted) return;
      const merged = mergeBuckets(invmtBuckets);
      setRawState((s) => ({ ...s, investments: merged }));
    };

    const attachQuery = (key: string, q: any) => {
      unsubs.push(
        onSnapshot(
          q,
          (snap: any) => {
            const bucket = new Map<string, Investment>();
            snap.docs.forEach((d: any) => {
              const data = d.data() as Investment;
              const id = data.id || d.id;
              bucket.set(id, { ...data, id });
            });
            invmtBuckets.set(key, bucket);
            syncInvestments();
          },
          (err) => console.warn("Scoped business investments error:", err?.message || err)
        )
      );
    };

    const bizQueryValues: (string | number)[] = Array.from(
      new Set(
        bizIds.flatMap((id) => {
          const trimmed = id.trim();
          if (/^\d+$/.test(trimmed)) {
            const num = Number(trimmed);
            return Number.isSafeInteger(num) ? [trimmed, num] : [trimmed];
          }
          return [trimmed];
        })
      )
    );

    chunkArray(bizQueryValues, 10).forEach((chunk, idx) => {
      if (chunk.length > 0) {
        attachQuery(`biz_${idx}`, query(collection(db, "investments"), where("businessId", "in", chunk)));
      }
    });

    const bizOwnerCheckIds = userIds.filter((id) => !id.startsWith("biz_") && !id.startsWith("inv_") && !bizIds.includes(id));
    if (bizOwnerCheckIds.length > 0) {
      chunkArray(bizOwnerCheckIds, 10).forEach((chunk, idx) => {
        attachQuery(
          `bizOwner_${idx}`,
          query(collection(db, "investments"), where("businessOwnerUserId", "in", chunk))
        );
        if (rawState.currentUser?.uid || auth.currentUser?.uid) {
          attachQuery(
            `bizOwnerUid_${idx}`,
            query(collection(db, "investments"), where("businessOwnerUid", "in", chunk))
          );
        }
      });
    }

    if (unsubs.length === 0) {
      setRawState((s) => (s.investments.length ? { ...s, investments: [] } : s));
    }

    return () => {
      isMounted = false;
      unsubs.forEach((u) => u());
    };
  }, [currentRole, ownedBusinessIdsKey, scopeKey]);

  // 4. Role-scoped dependent listeners for INVESTOR investments
  const ownedInvestorIdsKey = useMemo(() => {
    if (currentRole !== "INVESTOR" || !rawState.currentUser) return "";
    return getOwnedInvestorIds(rawState.currentUser, rawState.investors).sort().join("|");
  }, [currentRole, rawState.currentUser, rawState.investors]);

  useEffect(() => {
    if (currentRole !== "INVESTOR" || !rawState.currentUser) return;
    let isMounted = true;
    const unsubs: (() => void)[] = [];
    const invmtBuckets = new Map<string, Map<string, Investment>>();
    const userIds = getUserIdentifiers(rawState.currentUser);
    const invIds = ownedInvestorIdsKey ? ownedInvestorIdsKey.split("|").filter(Boolean) : [];

    const syncInvestments = () => {
      if (!isMounted) return;
      const merged = mergeBuckets(invmtBuckets);
      setRawState((s) => ({ ...s, investments: merged }));
    };

    const attachQuery = (key: string, q: any) => {
      unsubs.push(
        onSnapshot(
          q,
          (snap: any) => {
            const bucket = new Map<string, Investment>();
            snap.docs.forEach((d: any) => {
              const data = d.data() as Investment;
              const id = data.id || d.id;
              bucket.set(id, { ...data, id });
            });
            invmtBuckets.set(key, bucket);
            syncInvestments();
          },
          (err) => console.warn("Scoped investor investments error:", err?.message || err)
        )
      );
    };

    const invQueryValues: (string | number)[] = Array.from(
      new Set(
        invIds.flatMap((id) => {
          const trimmed = id.trim();
          if (/^\d+$/.test(trimmed)) {
            const num = Number(trimmed);
            return Number.isSafeInteger(num) ? [trimmed, num] : [trimmed];
          }
          return [trimmed];
        })
      )
    );

    chunkArray(invQueryValues, 10).forEach((chunk, idx) => {
      if (chunk.length > 0) {
        attachQuery(`inv_${idx}`, query(collection(db, "investments"), where("investorId", "in", chunk)));
      }
    });

    const invOwnerCheckIds = userIds.filter((id) => !id.startsWith("biz_") && !id.startsWith("inv_") && !invIds.includes(id));
    if (invOwnerCheckIds.length > 0) {
      chunkArray(invOwnerCheckIds, 10).forEach((chunk, idx) => {
        attachQuery(
          `invOwner_${idx}`,
          query(collection(db, "investments"), where("investorOwnerUserId", "in", chunk))
        );
        if (rawState.currentUser?.uid || auth.currentUser?.uid) {
          attachQuery(
            `invOwnerUid_${idx}`,
            query(collection(db, "investments"), where("investorOwnerUid", "in", chunk))
          );
        }
      });
    }

    if (unsubs.length === 0) {
      setRawState((s) => (s.investments.length ? { ...s, investments: [] } : s));
    }

    return () => {
      isMounted = false;
      unsubs.forEach((u) => u());
    };
  }, [currentRole, ownedInvestorIdsKey, scopeKey]);

  // 5. INVESTOR targeted business metadata listeners ONLY for businesses referenced by their own investments
  const investorReferencedBusinessIdsKey = useMemo(() => {
    if (currentRole !== "INVESTOR") return "";
    const uniqueBizIds = Array.from(
      new Set(rawState.investments.map((inv) => inv.businessId).filter(Boolean))
    ).sort();
    return uniqueBizIds.join("|");
  }, [currentRole, rawState.investments]);

  useEffect(() => {
    if (currentRole !== "INVESTOR") return;
    let isMounted = true;
    const bizIds = investorReferencedBusinessIdsKey
      ? investorReferencedBusinessIdsKey.split("|").filter(Boolean)
      : [];

    if (bizIds.length === 0) {
      setRawState((s) => (s.businesses.length ? { ...s, businesses: [] } : s));
      return;
    }

    const bizMap = new Map<string, Business>();
    const unsubs = bizIds.map((bizId) =>
      onSnapshot(
        doc(db, "businesses", bizId),
        (docSnap) => {
          if (!isMounted) return;
          if (docSnap.exists()) {
            const data = docSnap.data() as Business;
            bizMap.set(bizId, { ...data, id: data.id || docSnap.id });
          } else {
            bizMap.delete(bizId);
          }
          setRawState((s) => ({ ...s, businesses: Array.from(bizMap.values()) }));
        },
        (err) => console.warn("Scoped referenced business error:", err?.message || err)
      )
    );

    return () => {
      isMounted = false;
      unsubs.forEach((u) => u());
    };
  }, [currentRole, investorReferencedBusinessIdsKey]);

  // 6. BUSINESS_OWNER targeted investor listeners ONLY for investors referenced by their own business investments
  const businessReferencedInvestorIdsKey = useMemo(() => {
    if (currentRole !== "BUSINESS_OWNER") return "";
    const uniqueInvIds = Array.from(
      new Set(
        rawState.investments
          .map((inv) =>
            inv.investorId !== undefined && inv.investorId !== null
              ? String(inv.investorId).trim()
              : ""
          )
          .filter(Boolean)
      )
    ).sort();
    return uniqueInvIds.join("|");
  }, [currentRole, rawState.investments]);

  useEffect(() => {
    if (currentRole !== "BUSINESS_OWNER" || !rawState.currentUser) return;
    let isMounted = true;
    const cu = rawStateRef.current.currentUser;
    const invIds = businessReferencedInvestorIdsKey
      ? businessReferencedInvestorIdsKey.split("|").filter(Boolean)
      : [];

    if (invIds.length === 0) {
      setRawState((s) => (s.investors.length ? { ...s, investors: [] } : s));
      return;
    }

    const invBuckets = new Map<string, Map<string, Investor>>();
    const deltaMap = new Map<string, number>();
    const unsubs: (() => void)[] = [];

    const syncInvestors = () => {
      if (!isMounted) return;
      const merged = mergeBuckets(invBuckets).map((inv) => {
        const keyId = String(inv.id || "").trim();
        const keyCode =
          inv.investorId !== undefined && inv.investorId !== null
            ? String(inv.investorId).trim()
            : "";
        const extDelta =
          (deltaMap.get(keyId) || 0) +
          (keyCode && keyCode !== keyId ? deltaMap.get(keyCode) || 0 : 0);
        return { ...inv, _externalBalanceDelta: extDelta } as Investor;
      });
      setRawState((s) => ({ ...s, investors: merged }));
    };

    const attachInvQuery = (key: string, q: any) => {
      unsubs.push(
        onSnapshot(
          q,
          (snap: any) => {
            const bucket = new Map<string, Investor>();
            snap.docs.forEach((d: any) => {
              const data = d.data() as Investor;
              const id = data.id || d.id;
              bucket.set(id, { ...data, id });
            });
            invBuckets.set(key, bucket);
            syncInvestors();
          },
          (err) => console.warn("Scoped business investor error:", err?.message || err)
        )
      );
    };

    const invQueryValues: (string | number)[] = Array.from(
      new Set(
        invIds.flatMap((id) => {
          const trimmed = id.trim();
          if (/^\d+$/.test(trimmed)) {
            const num = Number(trimmed);
            return Number.isSafeInteger(num) ? [trimmed, num] : [trimmed];
          }
          return [trimmed];
        })
      )
    );

    chunkArray(invQueryValues, 10).forEach((chunk, idx) => {
      attachInvQuery(
        `invIdField_${idx}`,
        query(collection(db, "investors"), where("id", "in", chunk))
      );
      attachInvQuery(
        `invCodeField_${idx}`,
        query(collection(db, "investors"), where("investorId", "in", chunk))
      );
    });

    // Calculate net external investment delta per referenced investor for accurate available fund display
    // without exposing external companies or their investments in state.
    const ownedBizKeySet = new Set<string>(
      (ownedBusinessIdsKey ? ownedBusinessIdsKey.split("|").filter(Boolean) : []).map((k) =>
        k.trim()
      )
    );
    const userIds = getUserIdentifiers(cu);
    const ownedInvestmentIdSet = new Set(rawStateRef.current.investments.map((i) => i.id));

    (async () => {
      try {
        const seenDocIds = new Set<string>();
        const nextDeltaMap = new Map<string, number>();
        for (const chunk of chunkArray(invQueryValues, 10)) {
          if (!isMounted || chunk.length === 0) continue;
          const snap = await getDocs(
            query(collection(db, "investments"), where("investorId", "in", chunk), limit(500))
          );
          snap.docs.forEach((d) => {
            if (seenDocIds.has(d.id)) return;
            seenDocIds.add(d.id);
            const data = d.data() as Investment;
            const docId = data.id || d.id;
            const bizIdStr =
              data.businessId !== undefined && data.businessId !== null
                ? String(data.businessId).trim()
                : "";
            const isOwned =
              ownedInvestmentIdSet.has(docId) ||
              (bizIdStr && ownedBizKeySet.has(bizIdStr)) ||
              (data.businessOwnerUserId ? userIds.includes(data.businessOwnerUserId) : false) ||
              (data.businessOwnerUid ? userIds.includes(data.businessOwnerUid) : false);
            if (isOwned) return;

            const amt = Number(data.amount || 0);
            let docDelta = -amt;
            if (data.status === "completed" && data.payoutDetails) {
              docDelta += Number(data.payoutDetails.totalCredited || 0);
            }
            const invKey = String(data.investorId || "").trim();
            if (invKey) {
              nextDeltaMap.set(invKey, (nextDeltaMap.get(invKey) || 0) + docDelta);
            }
          });
        }
        if (isMounted) {
          deltaMap.clear();
          nextDeltaMap.forEach((val, key) => deltaMap.set(key, val));
          syncInvestors();
        }
      } catch (err) {
        console.warn("External investor balance delta error:", err);
      }
    })();

    return () => {
      isMounted = false;
      unsubs.forEach((u) => u());
    };
  }, [currentRole, businessReferencedInvestorIdsKey, ownedBusinessIdsKey, scopeKey]);

  // 7. BUSINESS_OWNER & INVESTOR sanitized Market Watchlist listener (plus sanitized market catalog for INVESTOR trading/analysis)
  useEffect(() => {
    if ((currentRole !== "BUSINESS_OWNER" && currentRole !== "INVESTOR") || !rawState.currentUser) {
      setOwnerWatchlist((prev) => (prev.length ? [] : prev));
      setInvestorCatalog((prev) => (prev.length ? [] : prev));
      return;
    }

    let isMounted = true;
    let latestBusinesses: Business[] = [];
    let minimalInvByBiz = new Map<string, Investment[]>();

    const syncWatchlist = () => {
      if (!isMounted) return;
      const sanitized = latestBusinesses.map((b) => {
        const bizInvs = minimalInvByBiz.get(b.id) || [];
        const price = getCurrentMarketPrice(b, bizInvs);
        let activeInvestedAmount = 0;
        let activeInvestorsCount = 0;
        let completedPayoutAmount = 0;
        for (const inv of bizInvs) {
          if (inv.status === "active") {
            activeInvestedAmount += Number(inv.amount || 0);
            activeInvestorsCount += 1;
          } else if (inv.status === "completed") {
            completedPayoutAmount += Number(inv.amount || 0);
          }
        }
        return sanitizeBusinessForWatchlist(b, price, false, {
          activeInvestedAmount,
          activeInvestorsCount,
          completedPayoutAmount,
        });
      });
      setOwnerWatchlist(sanitized);
      if (currentRole === "INVESTOR") {
        setInvestorCatalog(latestBusinesses.map(sanitizeBusinessForInvestor));
      } else {
        setInvestorCatalog((prev) => (prev.length ? [] : prev));
      }
    };

    const unsubBiz = onSnapshot(
      query(collection(db, "businesses"), limit(250)),
      (snap) => {
        if (!isMounted) return;
        latestBusinesses = snap.docs.map((d) => {
          const data = d.data() as Business;
          return { ...data, id: data.id || d.id };
        });
        syncWatchlist();
      },
      (err) => console.warn("Watchlist businesses listener error:", err?.message || err)
    );

    (async () => {
      try {
        const now = Date.now();
        if (cachedInvAggregation && now - cachedInvAggregation.fetchedAt < AGGREGATION_CACHE_TTL_MS) {
          minimalInvByBiz = cachedInvAggregation.map;
          syncWatchlist();
          return;
        }

        const aggQuery = query(collection(db, "investments"), limit(1000));
        let invSnap: any = null;
        const lastTs = Number(localStorage.getItem("radhika_inv_agg_ts") || 0);
        if (now - lastTs < AGGREGATION_CACHE_TTL_MS) {
          try {
            const cached = await getDocsFromCache(aggQuery);
            if (!cached.empty) invSnap = cached;
          } catch {}
        }
        if (!invSnap) {
          invSnap = await getDocs(aggQuery);
          try {
            localStorage.setItem("radhika_inv_agg_ts", String(Date.now()));
          } catch {}
        }

        if (!isMounted) return;
        const grouped = new Map<string, Investment[]>();
        invSnap.docs.forEach((d: any) => {
          const data = d.data() as Investment;
          if (!data.businessId) return;
          const minimal = {
            id: data.id || d.id,
            businessId: data.businessId,
            investorId: "",
            amount: Number(data.amount || 0),
            quantity: data.quantity,
            timePeriodMonths: 12,
            interestRate: 0,
            startDate: "",
            endDate: "",
            adminCommissionInvestor: 0,
            adminCommissionBusiness: 0,
            status: data.status,
          } as Investment;
          const arr = grouped.get(data.businessId);
          if (arr) arr.push(minimal);
          else grouped.set(data.businessId, [minimal]);
        });
        cachedInvAggregation = { fetchedAt: Date.now(), map: grouped };
        minimalInvByBiz = grouped;
        syncWatchlist();
      } catch (err) {
        console.warn("Watchlist price aggregation error:", err);
      }
    })();

    return () => {
      isMounted = false;
      unsubBiz();
    };
  }, [currentRole, scopeKey]);

  // 8. INVESTOR unlimited peer directory for Radhika UPI & Chat (cached + incremental updatedAt delta sync: ALL new & old investors with minimal reads)
  const [directoryRefreshTick, setDirectoryRefreshTick] = useState(0);
  const lastDirCheckMsRef = useRef<number>(0);

  useEffect(() => {
    const onRefreshDirectory = () => {
      const now = Date.now();
      if (now - lastDirCheckMsRef.current < 15000) return;
      setDirectoryRefreshTick((t) => t + 1);
    };
    window.addEventListener("refreshInvestorDirectory", onRefreshDirectory);
    return () => window.removeEventListener("refreshInvestorDirectory", onRefreshDirectory);
  }, []);

  useEffect(() => {
    if (currentRole !== "INVESTOR" || !rawState.currentUser) {
      setInvestorTransferDirectory((prev) => (prev.length ? [] : prev));
      return;
    }

    let isMounted = true;
    const now = Date.now();

    const toSanitizedList = (docs: any[]): Investor[] => {
      const seenIds = new Set<string>();
      const sanitized: Investor[] = [];
      docs.forEach((d: any) => {
        const data = d.data() as Investor;
        const resolvedId = String(data.id || d.id).trim();
        if (!resolvedId || seenIds.has(resolvedId)) return;
        seenIds.add(resolvedId);
        sanitized.push(sanitizeInvestorForTransferDirectory({ ...data, id: resolvedId }));
      });
      return sanitized;
    };

    (async () => {
      try {
        lastDirCheckMsRef.current = now;
        const dirCol = collection(db, "investors");

        // 1) Instant zero-read paint from local IndexedDB cache or memory
        if (cachedInvDirectory && cachedInvDirectory.list.length > 0) {
          setInvestorTransferDirectory(cachedInvDirectory.list);
        }

        const cachedSnap = await getDocsFromCache(dirCol).catch(() => null);
        if (cachedSnap && !cachedSnap.empty && isMounted) {
          const cachedList = toSanitizedList(cachedSnap.docs);
          if (cachedList.length > 0) {
            cachedInvDirectory = { fetchedAt: now, list: cachedList };
            setInvestorTransferDirectory(cachedList);
          }
        }

        // Skip frequent server checks within 60s unless cache is empty
        const lastSyncMs = Number(localStorage.getItem("radhika_inv_dir_sync_ms") || 0);
        if (cachedSnap && !cachedSnap.empty && lastSyncMs > 0 && now - lastSyncMs < 60000) {
          return;
        }

        // 2) Full unlimited fetch ONLY if cache is empty or server investor count differs (catches additions/deletions)
        let needFullSync = !cachedSnap || cachedSnap.empty || lastSyncMs <= 0;
        if (!needFullSync) {
          try {
            const countSnap = await getCountFromServer(dirCol);
            const serverCount = countSnap.data().count;
            if (serverCount !== cachedSnap!.size) {
              needFullSync = true;
            }
          } catch {
            // If count check fails offline, proceed with delta query
          }
        }

        if (needFullSync) {
          const fullSnap = await getDocs(dirCol);
          if (!isMounted) return;
          const allInvestors = toSanitizedList(fullSnap.docs);
          cachedInvDirectory = { fetchedAt: Date.now(), list: allInvestors };
          setInvestorTransferDirectory(allInvestors);
          try {
            localStorage.setItem("radhika_inv_dir_sync_ms", String(Date.now() - 5000));
          } catch {}
          return;
        }

        // 3) Lightweight incremental delta query (reads ONLY newly joined/updated investors since lastSyncMs)
        const deltaSnap = await getDocs(
          query(dirCol, where("updatedAt", ">", Timestamp.fromMillis(lastSyncMs))),
        );
        if (!isMounted) return;

        try {
          localStorage.setItem("radhika_inv_dir_sync_ms", String(Date.now() - 5000));
        } catch {}

        if (!deltaSnap.empty) {
          const updatedCacheSnap = await getDocsFromCache(dirCol).catch(() => null);
          const mergedMap = new Map<string, Investor>();
          (updatedCacheSnap && !updatedCacheSnap.empty
            ? toSanitizedList(updatedCacheSnap.docs)
            : cachedInvDirectory?.list || []
          ).forEach((inv) => {
            if (inv.id) mergedMap.set(inv.id, inv);
          });
          toSanitizedList(deltaSnap.docs).forEach((inv) => {
            if (inv.id) mergedMap.set(inv.id, inv);
          });
          const mergedList = Array.from(mergedMap.values());
          cachedInvDirectory = { fetchedAt: Date.now(), list: mergedList };
          setInvestorTransferDirectory(mergedList);
        }
      } catch (err: any) {
        console.warn("Investor directory sync warning:", err?.message || err);
        if (isMounted && isQuotaError(err)) {
          setRawState((s) => ({ ...s, error: getQuotaErrorMessage(err) }));
        }
      }
    })();

    return () => {
      isMounted = false;
    };
  }, [currentRole, scopeKey, directoryRefreshTick]);

  const dispatch = useCallback(async (action: Action) => {
    const cu = rawStateRef.current.currentUser;
    const payload = "payload" in action ? action.payload : undefined;

    if (!canMutateForRole(cu, action.type, payload, rawStateRef.current)) {
      console.warn(`Blocked unauthorized action "${action.type}" for role ${normalizeUserRole(cu) || "GUEST"}`);
      return;
    }

    const cleanObj = (obj: any): any => {
      if (obj === null || typeof obj !== "object") {
        if (typeof obj === "number" && Number.isNaN(obj)) return 0;
        return obj;
      }
      if (Array.isArray(obj)) return obj.map(cleanObj);
      return Object.fromEntries(
        Object.entries(obj)
          .filter(([_, v]) => v !== undefined)
          .map(([k, v]) => [k, cleanObj(v)])
      );
    };

    if (action.type === "TRANSFER_INVESTOR_FUNDS") {
      const { senderId, recipientId, amount, note, utr, date } = action.payload;
      const cleanAmount = Math.round((Number(amount) + Number.EPSILON) * 100) / 100;
      if (!senderId || !recipientId || senderId === recipientId || !(cleanAmount > 0)) {
        return;
      }

      const rawSender = rawStateRef.current.investors.find((i) => i.id === senderId);
      if (!rawSender) return;

      let rawRecipient = rawStateRef.current.investors.find((i) => i.id === recipientId);
      if (!rawRecipient) {
        try {
          const recSnap = await getDoc(doc(db, "investors", recipientId));
          if (recSnap.exists()) {
            const recData = recSnap.data() as Investor;
            rawRecipient = { ...recData, id: recData.id || recSnap.id };
          }
        } catch (err) {
          console.warn("Unable to load recipient record before transfer:", err);
        }
      }
      if (!rawRecipient) return;

      const trimmedNote = (note || "").trim();
      const noteSuffix = trimmedNote ? ` · Note: ${trimmedNote}` : "";
      const nowIso = date || new Date().toISOString();

      const senderFundHistory = [
        ...(rawSender.fundHistory || []),
        {
          id: `tx_out_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          amount: cleanAmount,
          type: "WITHDRAW" as const,
          category: "transfer",
          date: nowIso,
          title: `Paid to ${rawRecipient.name}`,
          description: `Radhika UPI to A/c ${rawRecipient.bankDetails?.accountNumber || rawRecipient.investorId} (${rawRecipient.bankDetails?.bankName || "Bank"})${noteSuffix} · UTR: ${utr}`,
          recipientId: rawRecipient.id,
          recipientInvestorId: rawRecipient.investorId,
          recipientName: rawRecipient.name,
          utr,
        },
      ];

      const recipientFundHistory = [
        ...(rawRecipient.fundHistory || []),
        {
          id: `tx_in_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          amount: cleanAmount,
          type: "ADD" as const,
          category: "transfer",
          date: nowIso,
          title: `Received from ${rawSender.name}`,
          description: `Radhika UPI from ${rawSender.name} (ID: ${rawSender.investorId || rawSender.id})${noteSuffix} · UTR: ${utr}`,
          senderId: rawSender.id,
          senderInvestorId: rawSender.investorId,
          senderName: rawSender.name,
          utr,
        },
      ];

      const updatedSender: Investor = {
        ...rawSender,
        fundHistory: senderFundHistory,
      };
      const updatedRecipient: Investor = {
        ...rawRecipient,
        fundHistory: recipientFundHistory,
      };

      setRawState((prevState) => ({
        ...prevState,
        investors: prevState.investors.map((i) =>
          i.id === updatedSender.id
            ? updatedSender
            : i.id === updatedRecipient.id
            ? updatedRecipient
            : i
        ),
      }));

      try {
        await Promise.all([
          setDoc(
            doc(db, "investors", updatedSender.id),
            cleanObj({ ...updatedSender, updatedAt: serverTimestamp() }),
            { merge: true }
          ),
          setDoc(
            doc(db, "investors", updatedRecipient.id),
            cleanObj({ fundHistory: recipientFundHistory, updatedAt: serverTimestamp() }),
            { merge: true }
          ),
        ]);
      } catch (err) {
        console.warn("Error persisting transfer to Firebase:", err);
      }
      return;
    }

    // Enrich ownership metadata on writes and preserve admin-protected fields for non-admin roles
    let effectiveAction: Action = action;
    if (action.type === "ADD_BUSINESS" || action.type === "UPDATE_BUSINESS") {
      const biz = action.payload;
      const existingBiz = rawStateRef.current.businesses.find((b) => b.id === biz.id);
      const isBizRole = isBusinessOwner(cu);
      const safeBiz: Business =
        isBizRole && action.type === "UPDATE_BUSINESS" && existingBiz
          ? {
              ...biz,
              id: existingBiz.id,
              businessId: existingBiz.businessId,
              ownerUserId: existingBiz.ownerUserId,
              ownerUid: existingBiz.ownerUid,
            }
          : biz;
      const shouldAttachOwner =
        isBizRole && !safeBiz.ownerUserId && !safeBiz.ownerUid;
      if (shouldAttachOwner && cu) {
        effectiveAction = {
          ...action,
          payload: {
            ...safeBiz,
            ownerUserId: safeBiz.ownerUserId || cu.id || cu.userId,
            ownerUid: safeBiz.ownerUid || cu.uid || auth.currentUser?.uid,
          },
        };
      } else if (safeBiz !== biz) {
        effectiveAction = {
          ...action,
          payload: safeBiz,
        };
      }
    } else if (action.type === "ADD_INVESTOR" || action.type === "UPDATE_INVESTOR") {
      const inv = action.payload;
      const existingInv = rawStateRef.current.investors.find((i) => i.id === inv.id);
      const isInvRole = normalizeUserRole(cu) === "INVESTOR";
      const safeInv: Investor =
        isInvRole && action.type === "UPDATE_INVESTOR" && existingInv
          ? {
              ...existingInv,
              name: typeof inv.name === "string" && inv.name.trim() ? inv.name : existingInv.name,
              shortName: inv.shortName ?? existingInv.shortName,
              bio: inv.bio,
              address: inv.address,
              photoUrl: inv.photoUrl,
              bankDetails: inv.bankDetails ?? existingInv.bankDetails,
              fundHistory: Array.isArray(inv.fundHistory) ? inv.fundHistory : existingInv.fundHistory,
            }
          : inv;
      const shouldAttachOwner =
        isInvRole && !safeInv.ownerUserId && !safeInv.ownerUid;
      if (shouldAttachOwner && cu) {
        effectiveAction = {
          ...action,
          payload: {
            ...safeInv,
            ownerUserId: safeInv.ownerUserId || cu.id || cu.userId,
            ownerUid: safeInv.ownerUid || cu.uid || auth.currentUser?.uid,
          },
        };
      } else if (safeInv !== inv) {
        effectiveAction = {
          ...action,
          payload: safeInv,
        };
      }
    } else if (action.type === "ADD_INVESTMENT" || action.type === "UPDATE_INVESTMENT") {
      const invmt = action.payload;
      const biz = rawStateRef.current.businesses.find((b) => b.id === invmt.businessId);
      const inv = rawStateRef.current.investors.find((i) => i.id === invmt.investorId);
      effectiveAction = {
        ...action,
        payload: {
          ...invmt,
          businessOwnerUserId: invmt.businessOwnerUserId || biz?.ownerUserId,
          businessOwnerUid: invmt.businessOwnerUid || biz?.ownerUid,
          investorOwnerUserId:
            invmt.investorOwnerUserId ||
            inv?.ownerUserId ||
            (normalizeUserRole(cu) === "INVESTOR" ? cu?.id || cu?.userId : undefined),
          investorOwnerUid:
            invmt.investorOwnerUid ||
            inv?.ownerUid ||
            (normalizeUserRole(cu) === "INVESTOR" ? cu?.uid || auth.currentUser?.uid : undefined),
        },
      };
    }

    // Pre-compute updated AppUser for dual-role workspace switching / linking
    let updatedDualUser: AppUser | null = null;
    if (action.type === "SWITCH_ROLE_MODE" && cu) {
      const targetRole = action.payload;
      updatedDualUser = {
        ...cu,
        role: targetRole,
        userId:
          targetRole === "BUSINESS_OWNER"
            ? cu.linkedBusinessCode || cu.linkedBusinessId || cu.userId
            : cu.linkedInvestorCode || cu.linkedInvestorId || cu.userId,
      };
      saveRoleSession(updatedDualUser);
    } else if (action.type === "LINK_SECONDARY_ROLE" && cu) {
      const { targetRole, linkedId, linkedIds, linkedCode, switchImmediately } = action.payload;
      const mergedUser: AppUser =
        targetRole === "INVESTOR"
          ? {
              ...cu,
              linkedInvestorId: linkedId,
              linkedInvestorIds: linkedIds,
              linkedInvestorCode: linkedCode,
            }
          : {
              ...cu,
              linkedBusinessId: linkedId,
              linkedBusinessIds: linkedIds,
              linkedBusinessCode: linkedCode,
            };
      updatedDualUser = switchImmediately
        ? {
            ...mergedUser,
            role: targetRole,
            userId: linkedCode || linkedId || mergedUser.userId,
          }
        : mergedUser;
      saveRoleSession(updatedDualUser);
    }

    // Optimistic Update so the app doesn't freeze/stop if Firebase is down
    setRawState((prevState) => {
      let newState = { ...prevState };
      switch (effectiveAction.type) {
        case "ADD_BUSINESS":
          newState.businesses = [...newState.businesses, effectiveAction.payload];
          break;
        case "UPDATE_BUSINESS_STATUS":
          newState.businesses = newState.businesses.map((b) =>
            b.id === effectiveAction.payload.id
              ? { ...b, status: effectiveAction.payload.status }
              : b
          );
          break;
        case "UPDATE_BUSINESS":
          newState.businesses = newState.businesses.map((b) =>
            b.id === effectiveAction.payload.id ? effectiveAction.payload : b
          );
          break;
        case "DELETE_BUSINESS":
          newState.businesses = newState.businesses.filter((b) => b.id !== effectiveAction.payload);
          newState.investments = newState.investments.filter(
            (i) => i.businessId !== effectiveAction.payload
          );
          break;
        case "ADD_INVESTOR":
          newState.investors = [...newState.investors, effectiveAction.payload];
          break;
        case "UPDATE_INVESTOR":
          newState.investors = newState.investors.map((i) =>
            i.id === effectiveAction.payload.id ? effectiveAction.payload : i
          );
          break;
        case "DELETE_INVESTOR":
          newState.investors = newState.investors.filter((i) => i.id !== effectiveAction.payload);
          newState.investments = newState.investments.filter(
            (i) => i.investorId !== effectiveAction.payload
          );
          break;
        case "ADD_INVESTMENT":
          newState.investments = [...newState.investments, effectiveAction.payload];
          break;
        case "UPDATE_INVESTMENT":
          newState.investments = newState.investments.map((i) =>
            i.id === effectiveAction.payload.id ? effectiveAction.payload : i
          );
          break;
        case "DELETE_INVESTMENT":
          newState.investments = newState.investments.filter((i) => i.id !== effectiveAction.payload);
          break;
        case "ADD_USER":
          if (!newState.users.find((u) => u.id === effectiveAction.payload.id)) {
            newState.users = [...newState.users, effectiveAction.payload];
          }
          break;
        case "UPDATE_USER":
          newState.users = newState.users.map((u) =>
            u.id === effectiveAction.payload.id ? effectiveAction.payload : u
          );
          break;
        case "DELETE_USER":
          newState.users = newState.users.filter((u) => u.id !== effectiveAction.payload);
          break;
        case "ADD_EMPLOYEE":
          newState.employees = [...(newState.employees || []), effectiveAction.payload];
          break;
        case "UPDATE_EMPLOYEE":
          newState.employees = (newState.employees || []).map((e) =>
            e.id === effectiveAction.payload.id ? effectiveAction.payload : e
          );
          break;
        case "DELETE_EMPLOYEE":
          newState.employees = (newState.employees || []).filter(
            (e) => e.id !== effectiveAction.payload
          );
          break;
        case "UPDATE_SETTINGS":
          newState.settings = effectiveAction.payload;
          break;
        case "SET_CURRENT_USER":
          newState.currentUser = effectiveAction.payload;
          break;
        case "SWITCH_ROLE_MODE":
        case "LINK_SECONDARY_ROLE":
          if (updatedDualUser) {
            newState.currentUser = updatedDualUser;
          }
          break;
        case "CLEAR_ERROR":
          newState.error = undefined;
          break;
      }
      return newState;
    });

    try {
      const payloadWithTimestamp =
        "payload" in effectiveAction &&
        effectiveAction.payload &&
        typeof effectiveAction.payload === "object"
          ? cleanObj({ ...effectiveAction.payload, updatedAt: serverTimestamp() })
          : "payload" in effectiveAction
          ? effectiveAction.payload
          : undefined;

      switch (effectiveAction.type) {
        case "ADD_BUSINESS":
          await setDoc(doc(db, "businesses", effectiveAction.payload.id), payloadWithTimestamp);
          break;
        case "UPDATE_BUSINESS_STATUS":
          await updateDoc(doc(db, "businesses", effectiveAction.payload.id), {
            status: effectiveAction.payload.status,
            updatedAt: serverTimestamp(),
          });
          break;
        case "UPDATE_BUSINESS":
          await setDoc(doc(db, "businesses", effectiveAction.payload.id), payloadWithTimestamp);
          break;
        case "DELETE_BUSINESS": {
          const bizInvestments = rawStateRef.current.investments.filter(
            (i) => i.businessId === effectiveAction.payload
          );
          await Promise.all(bizInvestments.map((inv) => deleteDoc(doc(db, "investments", inv.id))));
          await deleteDoc(doc(db, "businesses", effectiveAction.payload));
          break;
        }
        case "ADD_INVESTOR": {
          await setDoc(doc(db, "investors", effectiveAction.payload.id), payloadWithTimestamp);
          const sanitized = sanitizeInvestorForTransferDirectory(effectiveAction.payload);
          setInvestorTransferDirectory((prev) => {
            if (!prev.length && !cachedInvDirectory) return prev;
            const next = [...prev.filter((i) => i.id !== sanitized.id), sanitized];
            cachedInvDirectory = { fetchedAt: Date.now(), list: next };
            return next;
          });
          break;
        }
        case "UPDATE_INVESTOR": {
          await setDoc(doc(db, "investors", effectiveAction.payload.id), payloadWithTimestamp, { merge: true });
          const sanitized = sanitizeInvestorForTransferDirectory(effectiveAction.payload);
          setInvestorTransferDirectory((prev) => {
            if (!prev.length && !cachedInvDirectory) return prev;
            const exists = prev.some((i) => i.id === sanitized.id);
            const next = exists
              ? prev.map((i) => (i.id === sanitized.id ? sanitized : i))
              : [...prev, sanitized];
            cachedInvDirectory = { fetchedAt: Date.now(), list: next };
            return next;
          });
          break;
        }
        case "DELETE_INVESTOR": {
          const invInvestments = rawStateRef.current.investments.filter(
            (i) => i.investorId === effectiveAction.payload
          );
          await Promise.all(invInvestments.map((inv) => deleteDoc(doc(db, "investments", inv.id))));
          await deleteDoc(doc(db, "investors", effectiveAction.payload));
          setInvestorTransferDirectory((prev) => {
            if (!prev.length && !cachedInvDirectory) return prev;
            const next = prev.filter((i) => i.id !== effectiveAction.payload);
            cachedInvDirectory = { fetchedAt: Date.now(), list: next };
            return next;
          });
          break;
        }
        case "ADD_INVESTMENT":
          await setDoc(doc(db, "investments", effectiveAction.payload.id), payloadWithTimestamp);
          break;
        case "UPDATE_INVESTMENT":
          await setDoc(doc(db, "investments", effectiveAction.payload.id), payloadWithTimestamp);
          break;
        case "DELETE_INVESTMENT":
          await deleteDoc(doc(db, "investments", effectiveAction.payload));
          break;
        case "ADD_USER":
        case "UPDATE_USER":
          await setDoc(
            doc(db, "users", effectiveAction.payload.id),
            cleanObj({ ...effectiveAction.payload, updatedAt: serverTimestamp() })
          );
          break;
        case "DELETE_USER":
          await deleteDoc(doc(db, "users", effectiveAction.payload));
          break;
        case "ADD_EMPLOYEE":
          await setDoc(doc(db, "employees", effectiveAction.payload.id), payloadWithTimestamp);
          break;
        case "UPDATE_EMPLOYEE":
          await setDoc(doc(db, "employees", effectiveAction.payload.id), payloadWithTimestamp);
          break;
        case "DELETE_EMPLOYEE":
          await deleteDoc(doc(db, "employees", effectiveAction.payload));
          break;
        case "UPDATE_SETTINGS":
          await setDoc(doc(db, "settings", "global"), payloadWithTimestamp);
          break;
        case "SET_CURRENT_USER":
        case "SWITCH_ROLE_MODE":
          break;
        case "LINK_SECONDARY_ROLE":
          if (
            updatedDualUser &&
            !updatedDualUser.id.startsWith("biz_") &&
            !updatedDualUser.id.startsWith("inv_") &&
            updatedDualUser.id !== "admin"
          ) {
            await setDoc(
              doc(db, "users", updatedDualUser.id),
              cleanObj({ ...updatedDualUser, updatedAt: serverTimestamp() })
            );
          }
          break;
      }
    } catch (err) {
      console.warn("Error dispatching action to Firebase (might be quota exceeded):", err);
    }
  }, []);

  const isolatedData = useMemo(
    () =>
      isolateAppDataForRole(
        {
          businesses: rawState.businesses,
          investors: rawState.investors,
          investments: rawState.investments,
          users: rawState.users,
          employees: rawState.employees,
          settings: rawState.settings,
        },
        rawState.currentUser
      ),
    [
      rawState.businesses,
      rawState.investors,
      rawState.investments,
      rawState.users,
      rawState.employees,
      rawState.settings,
      rawState.currentUser,
    ]
  );

  const marketWatchlist = useMemo<MarketWatchlistItem[]>(() => {
    if (currentRole === "ADMIN") {
      const statsByBiz = new Map<
        string,
        { activeInvestedAmount: number; activeInvestorsCount: number; completedPayoutAmount: number }
      >();
      for (const inv of isolatedData.investments) {
        if (!inv.businessId) continue;
        const cur = statsByBiz.get(inv.businessId) || {
          activeInvestedAmount: 0,
          activeInvestorsCount: 0,
          completedPayoutAmount: 0,
        };
        if (inv.status === "active") {
          cur.activeInvestedAmount += Number(inv.amount || 0);
          cur.activeInvestorsCount += 1;
        } else if (inv.status === "completed") {
          cur.completedPayoutAmount += Number(inv.amount || 0);
        }
        statsByBiz.set(inv.businessId, cur);
      }
      return isolatedData.businesses.map((b) =>
        sanitizeBusinessForWatchlist(
          b,
          getCurrentMarketPrice(b, isolatedData.investments),
          true,
          statsByBiz.get(b.id)
        )
      );
    }
    if (currentRole === "BUSINESS_OWNER") {
      const ownedById = new Map<string, Business>(
        isolatedData.businesses.map((b) => [b.id, b])
      );
      return ownerWatchlist.map((item) => {
        const owned = ownedById.get(item.id);
        if (owned) {
          return sanitizeBusinessForWatchlist(
            owned,
            getCurrentMarketPrice(owned, isolatedData.investments),
            false,
            {
              activeInvestedAmount: item.activeInvestedAmount,
              activeInvestorsCount: item.activeInvestorsCount,
              completedPayoutAmount: item.completedPayoutAmount,
            }
          );
        }
        return item;
      });
    }
    if (currentRole === "INVESTOR") {
      return ownerWatchlist;
    }
    return [];
  }, [currentRole, isolatedData.businesses, isolatedData.investments, ownerWatchlist]);

  const exposedBusinesses = useMemo<Business[]>(() => {
    if (currentRole !== "INVESTOR") {
      return isolatedData.businesses;
    }
    const mergedMap = new Map<string, Business>();
    investorCatalog.forEach((b) => mergedMap.set(b.id, b));
    isolatedData.businesses.forEach((b) => mergedMap.set(b.id, b));
    return Array.from(mergedMap.values());
  }, [currentRole, investorCatalog, isolatedData.businesses]);

  const exposedTransferRecipients = useMemo<Investor[]>(() => {
    if (currentRole === "ADMIN" || currentRole === "BUSINESS_OWNER") {
      return isolatedData.investors;
    }
    if (currentRole === "INVESTOR") {
      return investorTransferDirectory;
    }
    return [];
  }, [currentRole, isolatedData.investors, investorTransferDirectory]);

  const state = useMemo<AppState>(
    () => ({
      ...rawState,
      ...isolatedData,
      businesses: exposedBusinesses,
      transferRecipients: exposedTransferRecipients,
      marketWatchlist,
    }),
    [rawState, isolatedData, exposedBusinesses, exposedTransferRecipients, marketWatchlist]
  );

  const contextValue = useMemo(
    () => ({ state, role: currentRole, dispatch }),
    [state, currentRole, dispatch]
  );

  return <AppContext.Provider value={contextValue}>{children}</AppContext.Provider>;
}

function isBusinessOwner(user: AppUser | null): boolean {
  return normalizeUserRole(user) === "BUSINESS_OWNER";
}

export function useAppContext() {
  const context = useContext(AppContext);
  if (context === undefined) {
    throw new Error("useAppContext must be used within an AppProvider");
  }
  return context;
}
